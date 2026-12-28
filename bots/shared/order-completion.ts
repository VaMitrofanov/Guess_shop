/* ─────────────────────────────────────────────────────────────────────────────
   «Заказ выкуплен» покупателю: очередь и доставка (28.12.2026 — одни на админку,
   кнопку Telegram и RBXRUBY; до этого сайт и бот слали каждый по-своему).

   Строка очереди рождается в той же записи, что и закрытие заказа. Процесс упал до
   отправки — её подхватит сверка (`recoverCompletions`, крутит сайт). Отправка уже
   началась — исход неизвестен: второе сообщение само не уходит, в заметке заказа
   остаётся просьба проверить чат.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient, WbOrder } from "@prisma/client";
import { prepareTgInvite } from "./bot-bind";
import { sendClientScreen, type Addressee, type SendScreenOptions } from "./client-screen";
import { buildCompletedMessages } from "./completed-messages";
import { grantDirectDiscountOnCompletion } from "./direct-discount";
import { tgInviteScreen } from "./flows/second-account";
import { recordCompletedNotice, type CompletedNoticeResult } from "./notice-delivery";
import { tellWatchers } from "./order-watchers";
import { effectExtra } from "./tg-flair";
import { refreshDbsCardByCode } from "./wb-dbs-thread";

/** Откуда брать картинки: у ботов они в образе, у сайта — в `public/brand`. */
export type Pictures = SendScreenOptions["picture"];

const PREFIX = "web-completed:";
const streamOf = (orderId: string) => PREFIX + orderId;

/** Встать в очередь сообщений — той же транзакцией, что закрывает заказ. */
export const queueCompletion = (tx: Prisma.TransactionClient, order: Pick<WbOrder, "id" | "userId">, completedAt: Date) =>
  tx.wbSyncCursor.create({ data: {
    stream: streamOf(order.id), cursor: completedAt.toISOString(), metadata: { userId: order.userId },
  } });

/** Сообщение ещё в пути: повторять рано. */
export const completionPending = async (db: PrismaClient, orderId: string): Promise<boolean> =>
  Boolean(await db.wbSyncCursor.findUnique({ where: { stream: streamOf(orderId) }, select: { stream: true } }));

const WITH_USER = { user: { select: { id: true, tgId: true, vkId: true, username: true } } } satisfies Prisma.WbOrderInclude;
type CompletedOrder = Prisma.WbOrderGetPayload<{ include: typeof WITH_USER }>;

/** Что видно админу, если сообщение не дошло. */
const displayOf = (user: CompletedOrder["user"]): string => (user.username ? `@${user.username}` : user.tgId ?? user.vkId ?? "—");
const channelOf = (user: Addressee): "tg" | "vk" | "none" => (user.tgId ? "tg" : user.vkId ? "vk" : "none");

/**
 * Два сообщения о выкупе. Возвращает исход доставки, и его обязан проверить вызывающий:
 * по 49ANALQ покупательница три дня не знала, что заказ закрыт, потому что отказ
 * Telegram нигде не оставлял следа.
 */
async function tellOrderCompleted(db: PrismaClient, order: CompletedOrder, pictures?: Pictures): Promise<CompletedNoticeResult> {
  const { user } = order;
  const [completedCount, buyer, code] = await Promise.all([
    db.wbOrder.count({ where: { userId: user.id, status: "COMPLETED" } }),
    db.user.findUnique({ where: { id: user.id }, select: { balance: true, reviewBonusGrantedAt: true } }),
    // Кода нет у прямых и ручных заказов: отзыв на WB по ним невозможен.
    db.wbCode.findUnique({ where: { code: order.wbCode }, select: { reviewBonusClaimed: true } }),
  ]);
  const discount = await grantDirectDiscountOnCompletion(db, {
    userId: user.id, orderId: order.id, amount: order.amount, isDirectOrder: order.isDirectOrder,
  }).catch((error) => {
    console.warn("[completion] скидка не начислилась", error);
    return { granted: false as const };
  });
  const messages = buildCompletedMessages({
    isDirectOrder: order.isDirectOrder,
    amount: order.amount,
    completedCount,
    bonusGrantedAt: buyer?.reviewBonusGrantedAt ?? null,
    bonusBalance: buyer?.balance ?? 0,
    codeUnclaimed: code?.reviewBonusClaimed === false,
    discountGranted: discount.granted,
    nick: order.robloxUsername,
  });

  const via = await sendClientScreen(user, messages.done, { effect: effectExtra("party"), picture: pictures });
  const bonusDelivered = (await sendClientScreen(user, messages.more)) !== null;
  // Кто читает нас только во ВКонтакте — раз в 14 дней зовём в Telegram.
  if (via === "vk" && !user.tgId) {
    const url = await prepareTgInvite(db, user.id).catch(() => null);
    if (url) await sendClientScreen(user, tgInviteScreen(url), { picture: pictures }).catch(() => null);
  }
  // Карточка доставки показывает весь заказ целиком: «выкуплен» должен появиться и в ней.
  await refreshDbsCardByCode(db, order.wbCode).catch(() => {});
  await tellWatchers(db, { orderId: order.id }, { kind: "completed" });
  return { delivered: via !== null, bonusDelivered, channel: via ?? channelOf(user) };
}

/** Записать исход в заметку заказа; человек ничего не получил — разбудить админов. */
const recordOutcome = (db: PrismaClient, order: CompletedOrder, result: CompletedNoticeResult): Promise<void> =>
  recordCompletedNotice(db as never, {
    orderId: order.id, wbCode: order.wbCode, amount: order.amount, robloxUsername: order.robloxUsername,
    userDisplay: displayOf(order.user), completedAt: order.completedAt, result,
  });

/** Отправить сообщение о закрытии `completedAt`. Из двух процессов право отправки получает один. */
export async function deliverCompletion(db: PrismaClient, orderId: string, completedAt: Date, pictures?: Pictures): Promise<void> {
  const stream = streamOf(orderId);
  const cursor = completedAt.toISOString();
  const order = await db.wbOrder.findUnique({ where: { id: orderId }, include: WITH_USER });
  const where = { stream, cursor, lastAttemptAt: null };
  if (order?.status !== "COMPLETED" || order.completedAt?.getTime() !== completedAt.getTime()) {
    await db.wbSyncCursor.deleteMany({ where });
    return;
  }
  const claim = await db.wbSyncCursor.updateMany({
    where: { ...where, metadata: { path: ["userId"], equals: order.user.id } },
    data: { lastAttemptAt: new Date() },
  });
  if (!claim.count) return;
  const result = await tellOrderCompleted(db, order, pictures).catch((error) => {
    console.error("[completion] сбой отправки", error);
    return { delivered: false, bonusDelivered: false, channel: channelOf(order.user) };
  });
  await recordOutcome(db, order, result);
  await db.wbSyncCursor.deleteMany({ where: { stream, cursor } });
}

/** «📨 Повторить уведомление о выкупе»: админ жмёт осознанно, поэтому без очереди. */
export async function resendCompletion(db: PrismaClient, orderId: string, pictures?: Pictures): Promise<CompletedNoticeResult | null> {
  const order = await db.wbOrder.findUnique({ where: { id: orderId }, include: WITH_USER });
  if (order?.status !== "COMPLETED") return null;
  const result = await tellOrderCompleted(db, order, pictures);
  await recordOutcome(db, order, result);
  return result;
}

/** Сверка: дослать то, что не успели, и пометить то, чей исход неизвестен. */
export async function recoverCompletions(db: PrismaClient, pictures?: Pictures, now = Date.now()): Promise<void> {
  const rows = await db.wbSyncCursor.findMany({
    where: { stream: { startsWith: PREFIX }, createdAt: { lt: new Date(now - 60_000) } },
    orderBy: { updatedAt: "asc" }, take: 20,
  });
  for (const row of rows) {
    const orderId = row.stream.slice(PREFIX.length);
    try {
      if (!row.lastAttemptAt && row.cursor) await deliverCompletion(db, orderId, new Date(row.cursor), pictures);
      if (now - (row.lastAttemptAt ?? row.createdAt).getTime() < 300_000) continue;
      await db.$transaction(async (tx) => {
        const removed = await tx.wbSyncCursor.deleteMany({ where: { stream: row.stream, updatedAt: row.updatedAt, lastAttemptAt: row.lastAttemptAt } });
        if (!removed.count) return;
        const order = await tx.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true, updatedAt: true } });
        if (order) await tx.wbOrder.update({
          where: { id: orderId, updatedAt: order.updatedAt },
          data: { adminNote: `${order.adminNote ?? ""}\n[УВЕД-НЕ-ДОШЛО ${new Date(now).toISOString()}] Исход доставки неизвестен. Проверьте чат перед повтором.`.slice(-2000) },
        });
      });
    } catch (error) { console.error("[completion] сверка", error); }
  }
}
