/* ─────────────────────────────────────────────────────────────────────────────
   Геймпассы на заказе руками: привязать один, собрать набор, снять набор.
   Пасс по ключу и пасс от клиента ставит та же запись — `putPassesOnOrder`.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { LIVE_PASS_STATUSES, liveOrdersOnPasses, putPassesOnOrder } from "../flows/order-passes";
import { parseGamepassRef } from "../gamepass-id";
import { passPricesText } from "../gamepass-plan";
import { assertOrderBuyable } from "../order-hold";
import { appendOrderAudit } from "../order-recovery";
import {
  SplitError, buildSplitParts, describeSplitProgress, partPriceMatches, singlePassRefusal, splitChargedTotal, splitEditRefusal, type SplitPart,
} from "../order-split";
import { ATTACHABLE_STATUSES, SPLITTABLE_STATUSES, UNPAID_ORDER_STATUSES, inGroup, moveOrder } from "../order-status";
import {
  actorTag, atRbxrubyRefusal, loadOrder, orderChanged, orderNotFound, refuse, unpaidDirectRefusal,
  type CommandOrder, type CommandResult, type OrderAdmin, type Refusal,
} from "./command";

type Input = { orderId: string; by: OrderAdmin; now?: Date };

/** Пасс ставит заказ в очередь выкупа, поэтому неоплаченному, замороженному и отданному в RBXRUBY он закрыт. */
async function passRefusal(db: PrismaClient, order: CommandOrder): Promise<Refusal | null> {
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return unpaid;
  // Смотрим и заморозку на коде: она бывает старше заказа, а крон помечает его не сразу.
  const buyable = await assertOrderBuyable(db, order.id, { allowRejected: true });
  if (buyable.held) return refuse(409, buyable.message, order.status);
  return atRbxrubyRefusal(db, order.id, "change");
}

/** Привязать один геймпасс: заказ встаёт в очередь выкупа. Сказать покупателю — дело канала. */
export async function attachGamepass(db: PrismaClient, input: Input & { gamepass: unknown }): Promise<CommandResult<{ order: CommandOrder }>> {
  const now = input.now ?? new Date();
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const stop = await passRefusal(db, order);
  if (stop) return stop;
  const gamepassId = parseGamepassRef(String(input.gamepass ?? ""));
  if (!gamepassId) return refuse(400, "Нужен ID геймпасса или ссылка на него");
  if (!inGroup(order.status, ATTACHABLE_STATUSES)) return refuse(400, `Нельзя привязать геймпасс к заказу в статусе ${order.status}`, order.status);
  const shape = splitEditRefusal(order.splitGamepasses, { gamepass: true }) ?? singlePassRefusal(order.amount);
  if (shape) return refuse(409, shape);

  const line = `[GP-ATTACH ${now.toISOString().slice(0, 10)} от ${input.by.name}] ${gamepassId}`;
  const put = await putPassesOnOrder(db, {
    order, passes: [{ gamepassId, amount: order.amount }], now,
    data: { adminNote: appendOrderAudit(order.adminNote, line) },
    actor: actorTag(input.by), extra: { wbCode: order.wbCode, why: "attach-gamepass" },
  });
  return put ? { ok: true, order } : orderChanged();
}

/** Карточка пасса у Roblox. `null` — Roblox не ответил. */
export type PassCard = { name: string; price: number; sellerName: string | null; isForSale: boolean };
export type CheckedPart = { gamepassId: string; amount: number; name: string; price: number | null };

/**
 * Собрать набор: у каждой части свой пасс и свой номинал. Каждый пасс сверяем с Roblox:
 * продаётся, стоит под свой номинал, продавец — ник заказа. Roblox промолчал — часть
 * записываем с пометкой «без проверки»: привязка робуксов не тратит.
 */
export async function splitOrder(
  db: PrismaClient,
  input: Input & { parts: unknown; readCard: (gamepassId: string) => Promise<PassCard | null> },
): Promise<CommandResult<{ order: CommandOrder; parts: CheckedPart[]; unverified: string[] }>> {
  const now = input.now ?? new Date();
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return unpaid;
  if (!inGroup(order.status, SPLITTABLE_STATUSES)) return refuse(400, `Нельзя разбить заказ в статусе ${order.status}`, order.status);
  const busy = await atRbxrubyRefusal(db, order.id, "change");
  if (busy) return busy;
  // Купленную часть не выбросить и не переоценить: робуксы списаны.
  if (order.splitGamepasses.some((part) => part.purchasedAt))
    return refuse(409, `Часть заказа уже выкуплена (${describeSplitProgress(order.splitGamepasses)}). Сначала «Снять разбиение».`);

  let parts: SplitPart[];
  try {
    parts = buildSplitParts(input.parts, order.amount);
  } catch (error) {
    if (error instanceof SplitError) return refuse(400, error.message);
    throw error;
  }

  // Один пасс может стоять в нескольких частях: Roblox о нём спрашиваем один раз.
  const ids = [...new Set(parts.map((part) => part.gamepassId))];
  const cards = new Map(await Promise.all(ids.map(async (id) => [id, await input.readCard(id)] as const)));
  for (const part of parts) {
    const card = cards.get(part.gamepassId);
    if (!card) continue;
    if (!card.isForSale) return refuse(409, `Геймпасс ${part.gamepassId} не выставлен на продажу`);
    const price = partPriceMatches(part, card.price);
    if (!price.ok) return refuse(409, `Геймпасс ${part.gamepassId}: цена ${card.price} R$ вместо ${price.expected} R$ для части на ${part.amount} R$`);
    if (order.robloxUsername && card.sellerName && order.robloxUsername.toLowerCase() !== card.sellerName.toLowerCase())
      return refuse(409, `Геймпасс ${part.gamepassId} принадлежит ${card.sellerName}, а заказ на ${order.robloxUsername}`);
  }
  // Один пасс в двух заказах — гонка: кто выкупит вторым, получит AlreadyOwned.
  const [taken] = await liveOrdersOnPasses(db, ids, order.id, [...LIVE_PASS_STATUSES, ...UNPAID_ORDER_STATUSES]);
  if (taken) return refuse(409, `Геймпасс ${taken[0]} уже привязан к заказу ${taken[1].wbCode}`);

  const checked = parts.map((part): CheckedPart => {
    const card = cards.get(part.gamepassId);
    return { gamepassId: part.gamepassId, amount: part.amount, name: card?.name ?? "?", price: card?.price ?? null };
  });
  const unverified = ids.filter((id) => !cards.get(id));
  const repeats = ids.map((id) => [id, parts.filter((part) => part.gamepassId === id).length] as const).filter(([, count]) => count > 1);
  const line = [
    `[РАЗБИВКА ${now.toISOString().slice(0, 10)}] ${parts.length} ч.: ${checked.map((c) => `${c.gamepassId} (${c.amount} R$ / ${c.price ?? "цена ?"} R$)`).join(", ")}`,
    // Повтор законен, но купить один пасс дважды с одного аккаунта Roblox не даст.
    ...(repeats.length ? [`повторы: ${repeats.map(([id, count]) => `${id} ×${count}`).join(", ")} — каждый с ДРУГОГО аккаунта`] : []),
    ...(unverified.length ? [`БЕЗ ПРОВЕРКИ ${unverified.join(", ")} (Roblox не ответил): сверьте цену и продавца перед покупкой`] : []),
  ].join(" · ");
  const put = await putPassesOnOrder(db, {
    order, passes: parts, now,
    data: { adminNote: appendOrderAudit(order.adminNote, line) },
    actor: actorTag(input.by), extra: { wbCode: order.wbCode, why: "split-set", parts: parts.length },
  });
  return put ? { ok: true, order, parts: checked, unverified } : orderChanged();
}

/**
 * «Снять разбиение». Ничего не куплено — пасс одной части заказ не закроет, и он снова
 * ждёт геймпасс на всю сумму. Что-то уже куплено — заказ не трогаем: там сверка руками.
 */
export async function clearSplit(db: PrismaClient, input: Input): Promise<CommandResult<{ hadPurchased: number; needPass: string | null }>> {
  const now = input.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const parts = order.splitGamepasses;
  if (parts.length === 0) return refuse(400, "У заказа нет разбиения");
  const busy = await atRbxrubyRefusal(db, order.id, "change");
  if (busy) return busy;

  const bought = parts.filter((part) => part.purchasedAt).length;
  const head = parts.find((part) => part.gamepassId === order.gamepassId) ?? parts[0];
  const waitsPass = bought === 0 && inGroup(order.status, ATTACHABLE_STATUSES) && order.status !== "AWAITING_GAMEPASS" && head.amount < order.amount;
  const needPass = waitsPass ? passPricesText(order.amount) : null;
  let adminNote = appendOrderAudit(order.adminNote, `[РАЗБИВКА-СНЯТА ${day}] ` + (bought
    ? `было куплено ${describeSplitProgress(parts)} на ${splitChargedTotal(parts)} R$ — сверьте вручную`
    : "ничего не куплено"));
  if (needPass) adminNote = appendOrderAudit(adminNote, `[ЖДЁМ-ПАСС ${day}] нужно: ${needPass}`);

  const where = { gamepassUrl: order.gamepassUrl };
  const cleared = await db.$transaction(async (tx) => {
    const written = waitsPass
      ? (await moveOrder(tx, {
        orderId: order.id, from: order.status, to: "AWAITING_GAMEPASS", actor: actorTag(input.by), where, now,
        data: { adminNote, gamepassUrl: null, pendingAt: null },
        extra: { wbCode: order.wbCode, why: "clear-split" },
      })).moved
      : (await tx.wbOrder.updateMany({ where: { id: order.id, status: order.status, ...where }, data: { adminNote } })).count === 1;
    if (written) await tx.wbOrderGamepass.deleteMany({ where: { orderId: order.id } });
    return written;
  });
  return cleared ? { ok: true, hadPurchased: bought, needPass } : orderChanged();
}
