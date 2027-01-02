/* ─────────────────────────────────────────────────────────────────────────────
   🔄 Карточка «ждёт выкупа»: одна отправка и дальше сама идёт за заказом
   (25.12.2026, владелец: «использовать функции тг… только чтобы функционально»).

   Выкупают в TWA (235 из 235 за 14 дней), а карточка в «Сделать» навсегда
   оставалась 🟠 «ждёт выкупа»: по теме не видно, что ещё купить, а «📋» у
   выкупленного или замороженного заказа звала купить пасс второй раз.

   Раз в минуту TG-бот сверяет карточки с заказами и правит на месте, без звука:
     🟢 выкуплен (когда, кто) · 🟡 заморожен (почему) · 🔵 выкупается ·
     🟡 ждём новый пасс · ⚫️ отклонён (почему) · 🟠 куплено 1 из 2.
   «📋» остаётся только у того, что ещё покупать. Пришёл новый пасс — новая
   карточка, прежняя закрывается. Вернули в очередь — карточка снова 🟠.

   Память — одно событие заказа (миграция ради неё не нужна): где лежит
   сообщение, из чего собрано и что на нём сейчас. Отправляют три процесса (TG,
   ВК, сайт), правит один — TG-бот.
   ───────────────────────────────────────────────────────────────────────── */

import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { buildAdminOrderCardText, orderCardCopies, passIdOf, type AdminOrderCardInput, type OrderCardNow } from "./admin-order-card";
import { adminTargets, chatOfKey, replyToRootFor } from "./admin-route";
import { loadSnapshotNoticeLine } from "./buyer-snapshot";
import { noticeMarkup } from "./notice-buttons";
import { mskDayTime } from "./notify-format";
import { tgEdit, tgMessageId, tgSend } from "./notify";
import { ORDER_AUDIT_TYPE } from "./order-audit";
import { countPreviousOrders } from "./order-loyalty";
import { BUYOUT_QUEUE_STATUSES, ORDER_STATUS_EVENT } from "./order-status";
import { orderCardRoots, recordOrderCardRoot } from "./order-thread";
import { refreshDbsCardByCode } from "./wb-dbs-thread";
import { resolveWbOrderRef } from "./wb-order-source";

/** Карточка, за которой следим, и закрытая (выкуплен, отклонён). */
export const CARD_LIVE_EVENT = "ADMIN_CARD_LIVE";
export const CARD_DONE_EVENT = "ADMIN_CARD_DONE";

/** Telegram: не больше 20 сообщений в минуту на беседу — правкам оставляем половину. */
const EDITS_PER_TICK = 10;
/** Правку не принимают (сообщение удалили) — столько попыток с растущей паузой, и бросаем. */
const GIVE_UP_AFTER = 5;
const RETRY_STEP_MS = 10 * 60_000;

export interface OrderCard extends AdminOrderCardInput {
  id: string;
  /** `WbOrder.orderSource`; не передан — по коду заказа. */
  orderSource?: string | null;
}

/** Что карточке нужно знать о заказе сейчас. */
export interface CardOrder {
  userId: string;
  status: string;
  amount: number;
  gamepassUrl: string | null;
  robloxUsername: string | null;
  heldAt: Date | null;
  heldReason: string | null;
  rejectionReason: string | null;
  rebuyAt: Date | null;
  rebuyReason: string | null;
  completedAt: Date | null;
  splitGamepasses: { gamepassId: string; amount: number; purchasedAt: Date | null }[];
}

const ORDER_SELECT = {
  userId: true, status: true, amount: true, gamepassUrl: true, robloxUsername: true,
  heldAt: true, heldReason: true, rejectionReason: true, rebuyAt: true, rebuyReason: true, completedAt: true,
  splitGamepasses: { orderBy: { position: "asc" }, select: { gamepassId: true, amount: true, purchasedAt: true } },
} satisfies Prisma.WbOrderSelect;

interface LiveCard {
  /** Ключ получателя (`admin-route.ts`) → id сообщения. */
  messages: Record<string, number>;
  card: OrderCard;
  wbOrderId: string | null;
  /** Что сейчас на экране: совпало — править нечего. */
  hash: string;
  fails?: number;
  retryAt?: string;
}

type Db = Pick<PrismaClient, "orderEvent" | "wbOrder" | "wbCode">;

/** Чем заказ отличается от «ждёт выкупа»; `null` — ничем. `who` — кто выкупил. */
export function cardNow(order: CardOrder, card: Pick<OrderCard, "heldReason">, who: string | null = null): OrderCardNow | null {
  const parts = order.splitGamepasses;
  const bought = parts.filter((part) => part.purchasedAt).length;
  switch (order.status) {
    case "COMPLETED":
      return { marker: "done", stage: "closed", title: ["выкуплен", order.completedAt && mskDayTime(order.completedAt), who].filter(Boolean).join(" · ") };
    case "REJECTED":
      return { marker: "cancelled", stage: "closed", title: "отклонён", note: order.rejectionReason };
  }
  // Пасс прислали уже на замороженный заказ — это дело для человека, карточка так и остаётся.
  if (order.heldAt) return card.heldReason ? null : { marker: "waiting", stage: "paused", title: "заморожен" };
  switch (order.status) {
    case "AWAITING_GAMEPASS":
      return { marker: "waiting", stage: "paused", title: "ждём новый пасс" };
    case "IN_PROGRESS":
      return { marker: "progress", stage: "paused", title: "выкупается" };
    case "ERROR":
      return { marker: "action", stage: "paused", title: "ошибка выкупа" };
  }
  if (bought > 0 && bought < parts.length) return { marker: "action", stage: "open", title: `ждёт выкупа · куплено ${bought} из ${parts.length}` };
  if (order.rebuyAt) return { marker: "action", stage: "open", title: "выкупить снова", note: order.rebuyReason };
  return null;
}

/** Текст и кнопки: карточка + заказ, каким он стал. `order: null` — база не ответила, верим карточке. */
function cardView(live: Pick<LiveCard, "card" | "wbOrderId">, order: CardOrder | null, now: OrderCardNow | null) {
  const card: OrderCard = order ? {
    ...live.card,
    amount: order.amount,
    gamepassUrl: order.gamepassUrl ?? "",
    creatorName: order.robloxUsername ?? live.card.creatorName,
    heldReason: order.heldAt ? order.heldReason ?? "причина не указана" : null,
    splitParts: order.splitGamepasses.map((part) => ({ gamepassId: part.gamepassId, amount: part.amount, bought: Boolean(part.purchasedAt) })),
  } : live.card;
  const text = buildAdminOrderCardText(card, { wbOrderId: live.wbOrderId, orderSource: card.orderSource, state: now });
  const buy = now ? now.stage === "open" : !card.heldReason;
  const copies = buy ? orderCardCopies(card) : [];
  // Части — по три в ряд, «Открыть в TWA» — всегда своим рядом.
  const markup = noticeMarkup(card.wbCode, [copies.slice(0, 3), copies.slice(3, 6), copies.slice(6, 9)]);
  return { text, markup, hash: createHash("sha1").update(JSON.stringify([text, markup])).digest("base64url") };
}

/** Повторный ли клиент, кто создал пасс, выбран ли он на сайте — из базы, если вызывающий не сказал. */
async function cardFacts(db: Db, input: OrderCard, order: CardOrder | null) {
  const passId = passIdOf(input.gamepassUrl);
  const [previousOrderCount, viaKey, viaWebOneTap] = await Promise.all([
    input.previousOrderCount ?? (order ? countPreviousOrders(db as never, { userId: order.userId, excludeOrderId: input.id }) : 0),
    // Не со слов клиента, а из событий заказа: за цену и «в продаже» такого пасса отвечаем мы.
    input.viaKey ?? db.orderEvent.count({ where: { orderId: input.id, type: ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED } }).then((n) => n > 0),
    // `selectedGamepassId` пишет только выбор пасса на сайте.
    input.viaWebOneTap ?? db.wbCode.findUnique({ where: { code: input.wbCode }, select: { selectedGamepassId: true } })
      .then((row) => passId !== null && String(row?.selectedGamepassId ?? "") === passId),
  ]);
  return { previousOrderCount, viaKey, viaWebOneTap };
}

/**
 * Отправить карточку заказа: боты и сайт. Возвращает, сколько получателей её
 * приняли (0 — не дошла никуда).
 */
export async function deliverOrderCard(db: Db, input: OrderCard): Promise<number> {
  const [wbRef, order, cardRoots, snapshotLine] = await Promise.all([
    resolveWbOrderRef(db, input.wbCode),
    readOrNull(() => db.wbOrder.findUnique({ where: { id: input.id }, select: ORDER_SELECT })),
    orderCardRoots(db, input.wbCode),
    // 🧾 «У клиента сейчас» одной строкой (`buyer-snapshot.ts`).
    input.snapshotLine ?? loadSnapshotNoticeLine(db as never, { code: input.wbCode }),
  ]);
  const facts = await readOrNull(() => cardFacts(db, input, order));
  const orderSource = input.orderSource ?? wbRef.source;
  const live = {
    card: {
      ...input, ...facts, orderSource, snapshotLine,
      heldReason: input.heldReason ?? (order?.heldAt ? order.heldReason ?? "причина не указана" : null),
    },
    wbOrderId: wbRef.wbOrderId,
  };
  // Пасс приняли только что: заголовок — как сказал вызывающий, а не статус из базы.
  // Части заказа, которых вызывающий не знал, — уже из базы.
  const view = cardView(live, order, null);

  const roots = { ...cardRoots, ...wbRef.cardMessages };
  const targets = await adminTargets(orderSource === "DIRECT" ? "direct" : "buyout", { loud: true, groupOnly: true });
  const messages: Record<string, number> = {};
  const sent = await Promise.allSettled(targets.map(async (t) => {
    const reply = await tgSend(t.chatId, view.text, { parse_mode: "HTML", ...view.markup, ...replyToRootFor(roots, t), ...t.extra });
    const id = tgMessageId(reply);
    if (id !== null) messages[t.key] = id;
    return (reply as { ok?: boolean })?.ok === true;
  }));

  if (Object.keys(messages).length > 0) {
    await rememberCard(db, input.id, { ...live, messages, hash: view.hash });
    // Дальше всё о заказе приходит ответом на эту карточку.
    await recordOrderCardRoot(db, input.id, messages);
  }
  // Живая карточка DBS обязана догнать заказ: пасс получен.
  if (wbRef.source === "WB_DBS") await refreshDbsCardByCode(db as never, input.wbCode);
  return sent.filter((r) => r.status === "fulfilled" && r.value).length;
}

async function readOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    console.warn("[order-card] чтение заказа:", err instanceof Error ? err.message : err);
    return null;
  }
}

const cardKey = (orderId: string) => `admin-card-live:${orderId}`;
const asJson = (live: LiveCard) => JSON.parse(JSON.stringify(live)) as Prisma.InputJsonObject;

/** Запомнить карточку; прежнюю открытую — закрыть: покупать по ней уже нечего. */
async function rememberCard(db: Db, orderId: string, live: LiveCard): Promise<void> {
  try {
    const idempotencyKey = cardKey(orderId);
    const before = await db.orderEvent.findUnique({ where: { idempotencyKey }, select: { type: true, payload: true } });
    await db.orderEvent.upsert({
      where: { idempotencyKey },
      create: { orderId, type: CARD_LIVE_EVENT, idempotencyKey, payload: asJson(live) },
      update: { type: CARD_LIVE_EVENT, payload: asJson(live) },
    });
    if (before?.type !== CARD_LIVE_EVENT) return;
    const old = before.payload as unknown as LiveCard;
    const samePass = passIdOf(old.card.gamepassUrl) === passIdOf(live.card.gamepassUrl);
    const view = cardView(old, null, { marker: "idle", stage: "closed", title: samePass ? "новая карточка ниже" : "пасс заменён — карточка ниже" });
    await editCard(old.messages, view);
  } catch (err) {
    console.warn("[order-card] карточка не запомнена:", err instanceof Error ? err.message : err);
  }
}

/** Править все копии карточки. `true` — хотя бы одна принята. */
async function editCard(messages: Record<string, number>, view: { text: string; markup: object }): Promise<boolean> {
  const results = await Promise.all(Object.entries(messages).map(([key, id]) => tgEdit(chatOfKey(key), id, view.text, { ...view.markup })));
  return results.some(Boolean);
}

/** «Demid» из `admin:Demid`, «rbxruby» из `worker:rbxruby`. */
async function whoCompleted(db: Db, orderId: string): Promise<string | null> {
  const event = await db.orderEvent.findFirst({
    where: { orderId, type: ORDER_STATUS_EVENT, payload: { path: ["to"], equals: "COMPLETED" } },
    orderBy: { createdAt: "desc" },
    select: { payload: true },
  });
  const actor = (event?.payload as { actor?: unknown } | null)?.actor;
  return typeof actor === "string" ? /^(?:admin|worker):(.+)$/.exec(actor)?.[1] ?? null : null;
}

/** Догнать заказы: зовёт TG-бот раз в минуту. Возвращает, сколько карточек поправлено. */
export async function sweepOrderCards(db: Db, at: Date = new Date()): Promise<number> {
  const rows = await db.orderEvent.findMany({
    where: { OR: [
      { type: CARD_LIVE_EVENT },
      // Закрытая карточка, а заказ вернули в очередь («Не дошло — выкупить снова»).
      { type: CARD_DONE_EVENT, order: { status: { in: BUYOUT_QUEUE_STATUSES } } },
    ] },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { id: true, orderId: true, payload: true, order: { select: ORDER_SELECT } },
  });
  let edited = 0;
  let calls = 0;
  for (const row of rows) {
    if (calls >= EDITS_PER_TICK) break;
    const live = row.payload as unknown as LiveCard;
    if (!live?.card || !Object.keys(live.messages ?? {}).length) continue;
    if (live.retryAt && new Date(live.retryAt) > at) continue;

    const who = row.order.status === "COMPLETED" ? await whoCompleted(db, row.orderId) : null;
    const now = cardNow(row.order, live.card, who);
    let view = cardView(live, row.order, now);
    if (view.hash === live.hash) continue;
    if (now?.stage !== "closed") {
      live.card.snapshotLine = await loadSnapshotNoticeLine(db as never, { code: live.card.wbCode });
      view = cardView(live, row.order, now);
    }

    calls += 1;
    const next: LiveCard = { ...live, hash: view.hash, fails: 0, retryAt: undefined };
    let type = now?.stage === "closed" ? CARD_DONE_EVENT : CARD_LIVE_EVENT;
    if (await editCard(live.messages, view)) {
      edited += 1;
      if (!row.order.heldAt) next.card = { ...live.card, heldReason: null };
    } else {
      next.hash = live.hash;
      next.fails = (live.fails ?? 0) + 1;
      next.retryAt = new Date(at.getTime() + next.fails * RETRY_STEP_MS).toISOString();
      type = CARD_LIVE_EVENT;
      if (next.fails >= GIVE_UP_AFTER) { type = CARD_DONE_EVENT; next.messages = {}; }
    }
    // Условие — карточка та же: пока правили, могла прийти новая (ВК, сайт).
    await db.orderEvent.updateMany({
      where: { id: row.id, payload: { path: ["hash"], equals: live.hash } },
      data: { type, payload: asJson(next) },
    });
  }
  return edited;
}
