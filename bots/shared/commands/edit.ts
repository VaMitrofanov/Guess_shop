/* ─────────────────────────────────────────────────────────────────────────────
   Правка заказа за клиента: номинал, ник, геймпасс, источник, заметка — одной
   записью и с одной строкой в истории. Здесь же перепривязка к другому клиенту.
   ───────────────────────────────────────────────────────────────────────── */

import type { OrderSource, Prisma, PrismaClient } from "@prisma/client";
import { liveOrdersOnPasses, passUrl } from "../flows/order-passes";
import { parseGamepassRef } from "../gamepass-id";
import { PASS_PRICE_TOLERANCE, expectedGamepassPrice } from "../gamepass-plan";
import { directPatchForSource } from "../order-direct";
import { heldRefusal } from "../order-hold";
import { ORDER_NOTE_LIMIT, appendOrderAudit } from "../order-recovery";
import { singlePassRefusal, splitEditRefusal } from "../order-split";
import { EDITABLE_STATUSES, REBINDABLE_STATUSES, inGroup, moveOrder } from "../order-status";
import { directPrice } from "../retail-pricing";
import {
  actorTag, atRbxrubyRefusal, loadOrder, orRace, orderChanged, orderNotFound, refuse, unpaidDirectRefusal,
  type CommandOrder, type CommandResult, type OrderAdmin,
} from "./command";

/** Поля правки как пришли с экрана: чего нет — то не меняем. */
export type OrderEdit = {
  amount?: unknown;
  robloxUsername?: unknown;
  gamepassUrl?: unknown;
  orderSource?: unknown;
  /** Человеческая часть заметки; строки `[МЕТКА …]` остаются. */
  note?: unknown;
  /** Этот пасс уже стоит в другом заказе, и админ об этом знает. */
  force?: boolean;
  /** Цена, которую админ видел и принял, хотя она не под номинал. */
  priceAck?: unknown;
};

const SOURCES: OrderSource[] = ["WB", "WB_DBS", "DIRECT", "MANUAL"];

const day = (now: Date): string => now.toISOString().slice(0, 10);
const text = (raw: unknown): string => String(raw ?? "").trim();

/** Заметка заказа: строки программы `[МЕТКА …]` и слова человека живут в одном поле. */
export function splitNote(note: string | null | undefined): { tagged: string[]; human: string[] } {
  const lines = (note ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  return { tagged: lines.filter((line) => line.startsWith("[")), human: lines.filter((line) => !line.startsWith("[")) };
}

/** Заменить слова человека, историю не трогать. */
export const withHumanNote = (note: string | null | undefined, human: string): string | null =>
  [...splitNote(note).tagged, ...(human ? [human] : [])].join("\n").slice(0, ORDER_NOTE_LIMIT) || null;

export type Edited = {
  order: CommandOrder; amount: number; changes: string[]; note: string | null;
  /** Пасса не было, а теперь есть: заказ ушёл в очередь, покупателю об этом говорят. */
  passAdded: boolean;
};

export async function editOrder(
  db: PrismaClient,
  input: { orderId: string; by: OrderAdmin; edit: OrderEdit; now?: Date },
): Promise<CommandResult<Edited>> {
  const { edit } = input;
  const now = input.now ?? new Date();
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return unpaid;
  // Правка замороженного была бы чёрным ходом: поправил пасс — и заказ снова выглядит рабочим.
  if (order.heldAt) return refuse(409, heldRefusal(order.heldReason), order.status);
  if (!inGroup(order.status, EDITABLE_STATUSES)) return refuse(400, "Нельзя редактировать в этом статусе", order.status);
  const busy = await atRbxrubyRefusal(db, order.id, "change");
  if (busy) return busy;

  /* Выкупленный заказ правят задним числом (RVAMP3J: другой пасс прислали уже после
     «Выкуплено»). Это правка записи: статус и номинал те же, по номиналу посчитана
     прибыль. Выкупить на новый пасс — «Не дошло — выкупить снова». */
  const bought = order.status === "COMPLETED";
  const data: Prisma.WbOrderUncheckedUpdateInput = {};
  const changes: string[] = [];
  let amount = order.amount;
  let nextStatus: "PENDING" | "AWAITING_GAMEPASS" | null = null;
  let passId: string | null = null;

  if (edit.amount !== undefined) {
    amount = Number(edit.amount);
    if (!Number.isFinite(amount) || amount < 1) return refuse(400, "Номинал должен быть больше нуля");
    if (amount !== order.amount) {
      if (order.isDirectOrder) return refuse(400, "У прямого заказа номинал привязан к оплате. Меняйте ник или геймпасс.");
      if (bought) return refuse(400, "У выкупленного заказа номинал не правится: по нему посчитана прибыль");
      data.amount = amount;
      changes.push(`номинал ${order.amount}→${amount}`);
    }
  }

  if (edit.robloxUsername !== undefined) {
    const nick = text(edit.robloxUsername).replace(/^@/, "") || null;
    if (nick !== (order.robloxUsername ?? null)) {
      data.robloxUsername = nick;
      changes.push(`ник ${order.robloxUsername ?? "—"}→${nick ?? "—"}`);
    }
  }

  if (edit.gamepassUrl !== undefined) {
    const raw = text(edit.gamepassUrl);
    passId = parseGamepassRef(raw);
    if (raw && !passId) return refuse(400, "Геймпасс: нужна ссылка roblox.com/game-pass/<id> или ID");
    const before = parseGamepassRef(order.gamepassUrl);
    if (passId !== before) {
      const tooBig = passId && !bought ? singlePassRefusal(amount) : null;
      if (tooBig) return refuse(409, tooBig);
      if (passId && !edit.force) {
        const other = (await liveOrdersOnPasses(db, [passId], order.id)).get(passId);
        if (other) return { ...refuse(409, `На этот геймпасс уже есть активный заказ ${other.wbCode}`), existing: other };
      }
      data.gamepassUrl = passId ? passUrl(passId) : null;
      changes.push(passId ? `ГП ${before ?? "—"}→${passId}` : `ГП ${before} снят`);
      // Появился пасс — в очередь, сняли — ждём ссылку. Замена пасса в «Ошибке» статус не трогает.
      if (!bought && !passId) { nextStatus = "AWAITING_GAMEPASS"; data.pendingAt = null; }
      if (!bought && passId && !order.gamepassUrl) { nextStatus = "PENDING"; data.pendingAt = now; data.rejectionReason = null; }
    }
  }

  if (edit.orderSource !== undefined && edit.orderSource !== order.orderSource) {
    const source = SOURCES.find((known) => known === edit.orderSource);
    if (!source) return refuse(400, "Неизвестный источник заказа");
    // Источник и признак «прямой» меняются вместе, иначе фильтр заказ видит, а очередь нет (19.10.2026).
    const direct = directPatchForSource(order, source, { now, actor: input.by.name, directSaleKopecks: directPrice(amount) * 100 });
    Object.assign(data, { orderSource: source }, direct);
    changes.push(`источник ${order.orderSource}→${source}`);
    if (direct.isDirectOrder !== undefined) {
      changes.push(direct.isDirectOrder ? `прямой${direct.paidAt ? ", оплата подтверждена" : ""}` : "больше не прямой");
    }
  }

  let note = order.adminNote;
  if (typeof edit.note === "string") {
    const next = edit.note.trim().slice(0, ORDER_NOTE_LIMIT);
    if (next !== splitNote(note).human.join(" · ")) {
      note = withHumanNote(note, next);
      changes.push(next ? "заметка" : "заметка снята");
    }
  }

  if (changes.length === 0) return refuse(400, "Нет изменений");
  const inParts = splitEditRefusal(order.splitGamepasses, { amount: "amount" in data, gamepass: "gamepassUrl" in data });
  if (inParts) return refuse(409, inParts);

  note = appendOrderAudit(note, `[EDIT ${day(now)} от ${input.by.name}] ${changes.join(", ")}`);
  // Цену не под номинал админ принял осознанно. Гард выкупа это не отменяет: на такой цене он всё равно встанет.
  const seen = Number(edit.priceAck);
  const expected = expectedGamepassPrice(amount);
  if (passId && "gamepassUrl" in data && seen > 0 && Math.abs(seen - expected) > PASS_PRICE_TOLERANCE) {
    note = appendOrderAudit(note, `[ЦЕНА-СТОП ОБОЙДЁН ${day(now)} от ${input.by.name}] пасс ${passId} — ${seen} R$ при ожидаемых ${expected} R$`);
  }
  data.adminNote = note;

  // Пишем в тот заказ, который админ видел: выкупили или сменили пасс — правка устарела.
  const where = { gamepassUrl: order.gamepassUrl };
  const saved = nextStatus
    ? (await moveOrder(db, {
      orderId: order.id, from: order.status, to: nextStatus, actor: actorTag(input.by), data, where, now,
      extra: { wbCode: order.wbCode, why: "edit-order", changes },
    })).moved
    : (await db.wbOrder.updateMany({ where: { id: order.id, status: order.status, ...where }, data })).count === 1;
  return saved
    ? { ok: true, order, amount, changes, note, passAdded: nextStatus === "PENDING" }
    : orderChanged();
}

/** «Перепривязать»: заказ и код карты переходят к другому клиенту вместе. */
export async function rebindOrder(
  db: PrismaClient,
  input: { orderId: string; by: OrderAdmin; targetUserId: string; note?: unknown; now?: Date },
): Promise<CommandResult<{ order: CommandOrder; target: { id: string; tgId: string | null; vkId: string | null }; platform: "TG" | "VK" }>> {
  if (!input.targetUserId) return refuse(400, "Не выбран клиент, к которому привязать");
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  if (!inGroup(order.status, REBINDABLE_STATUSES)) return refuse(400, `Нельзя перепривязать заказ в статусе ${order.status}`, order.status);
  const busy = await atRbxrubyRefusal(db, order.id, "change");
  if (busy) return busy;
  const target = await db.user.findUnique({ where: { id: input.targetUserId }, select: { id: true, tgId: true, vkId: true, username: true } });
  if (!target) return refuse(404, "Пользователь не найден");
  if (target.id === order.userId) return refuse(400, "Заказ уже привязан к этому пользователю");

  const platform = target.tgId ? "TG" : "VK";
  const label = (user: { id: string; username: string | null; tgId: string | null; vkId: string | null }) => user.username || user.tgId || user.vkId || user.id;
  const why = text(input.note);
  const line = `[REBIND ${day(input.now ?? new Date())}] ${order.platform}:${label(order.user)} → ${platform}:${label(target)}${why ? ` (${why})` : ""}`;
  const written = await orRace(db.$transaction([
    db.wbOrder.update({
      where: { id: order.id, status: order.status, userId: order.userId },
      data: { userId: target.id, platform, adminNote: appendOrderAudit(order.adminNote, line) },
    }),
    db.wbCode.updateMany({ where: { code: order.wbCode }, data: { userId: target.id } }),
  ]));
  return written ? { ok: true, order, target, platform } : orderChanged();
}
