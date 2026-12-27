import "server-only";
import type { Prisma, WbOrder } from "@prisma/client";
import { BUYOUT_QUEUE_STATUSES, inGroup, type OrderMovePlan } from "../../bots/shared/order-status";
import { prisma } from "@/lib/prisma";
import { expectedGamepassPrice } from "@/lib/gamepass-plan";
import { nextUnpurchasedPart, type StoredPart } from "@/lib/order-gamepass-split";
import { notifyOrderCompleted } from "@/lib/twa-notify";
import { recordCompletedNotice } from "@/lib/notice-delivery";

type Version = Pick<WbOrder, "id" | "status" | "updatedAt" | "userId">;
const PREFIX = "web-completed:";
const streamOf = (id: string) => PREFIX + id;
const conflict = (error: unknown) => ["P2025", "P2034", "P2002"].includes((error as { code?: string })?.code ?? "");

// Запись рождается вместе с закрытием. До первой попытки её может подхватить новый процесс.
export function queueCompletion(tx: Prisma.TransactionClient, order: Version, completedAt: Date) {
  return tx.wbSyncCursor.create({ data: {
    stream: streamOf(order.id), cursor: completedAt.toISOString(), metadata: { userId: order.userId },
  } });
}

export async function closeManual(order: Version, move: OrderMovePlan, completedAt: Date) {
  try {
    await prisma.$transaction(async tx => {
      await tx.wbOrder.update({
        where: { id: order.id, status: order.status, updatedAt: order.updatedAt, heldAt: null },
        data: { ...move.data, completedAt },
      });
      await tx.wbOrderGamepass.updateMany({
        where: { orderId: order.id, purchasedAt: null }, data: { purchasedAt: completedAt },
      });
      if (move.event) await tx.orderEvent.create(move.event);
      await queueCompletion(tx, order, completedAt);
    });
    return true;
  } catch (error) {
    if (conflict(error)) return false;
    throw error;
  }
}

export async function markManualPart(order: Version, part: StoredPart, purchasedAt: Date | null) {
  if (!inGroup(order.status, BUYOUT_QUEUE_STATUSES) && order.status !== "ERROR") return null;
  try {
    return await prisma.$transaction(async tx => {
      // Берём версию родителя до изменения части. Закрытие и снятие галочки не могут победить вместе.
      await tx.wbOrder.update({
        where: { id: order.id, status: order.status, updatedAt: order.updatedAt, heldAt: null },
        data: { updatedAt: new Date(Math.max(Date.now(), order.updatedAt.getTime() + 1)) },
      });
      await tx.wbOrderGamepass.update({
        where: { id: part.id, orderId: order.id, purchasedAt: part.purchasedAt },
        data: { purchasedAt, chargedPrice: purchasedAt ? part.chargedPrice ?? expectedGamepassPrice(part.amount) : null },
      });
      const parts = await tx.wbOrderGamepass.findMany({ where: { orderId: order.id }, orderBy: { position: "asc" } });
      const next = nextUnpurchasedPart(parts);
      if (next) await tx.wbOrder.update({
        where: { id: order.id },
        data: { gamepassId: next.gamepassId, gamepassUrl: "https://www.roblox.com/game-pass/" + next.gamepassId },
      });
      return parts;
    });
  } catch (error) {
    if (conflict(error)) return null;
    throw error;
  }
}

export async function completionPending(orderId: string) {
  return !!await prisma.wbSyncCursor.findUnique({ where: { stream: streamOf(orderId) }, select: { stream: true } });
}

export async function deliverCompletion(orderId: string, completedAt: Date) {
  const stream = streamOf(orderId);
  const cursor = completedAt.toISOString();
  const order = await prisma.wbOrder.findUnique({
    where: { id: orderId },
    select: { status: true, completedAt: true, isDirectOrder: true, amount: true, wbCode: true, robloxUsername: true,
      user: { select: { id: true, tgId: true, vkId: true, username: true } } },
  });
  const where = { stream, cursor, lastAttemptAt: null };
  if (order?.status !== "COMPLETED" || order.completedAt?.getTime() !== completedAt.getTime()) {
    await prisma.wbSyncCursor.deleteMany({ where });
    return;
  }
  const claim = await prisma.wbSyncCursor.updateMany({
    where: { ...where, metadata: { path: ["userId"], equals: order.user.id } },
    data: { lastAttemptAt: new Date() },
  });
  if (!claim.count) return;
  const { user } = order;
  const result = await notifyOrderCompleted(user, orderId, order.amount, order.isDirectOrder).catch(error => {
    console.error("[completion] сбой отправки", error);
    return { delivered: false, bonusDelivered: false, kind: "thanks" as const,
      channel: user.tgId ? "tg" as const : user.vkId ? "vk" as const : "none" as const };
  });
  await recordCompletedNotice({
    orderId, wbCode: order.wbCode, amount: order.amount, robloxUsername: order.robloxUsername,
    userDisplay: user.username ? "@" + user.username : user.tgId ?? user.vkId ?? "—", completedAt, result,
  });
  await prisma.wbSyncCursor.deleteMany({ where: { stream, cursor } });
}

// После начала внешней отправки исход неоднозначен. Автоповтор мог бы отправить два сообщения.
export async function recoverCompletions(now = Date.now()) {
  const rows = await prisma.wbSyncCursor.findMany({
    where: { stream: { startsWith: PREFIX }, createdAt: { lt: new Date(now - 60_000) } },
    orderBy: { updatedAt: "asc" }, take: 20,
  });
  for (const row of rows) {
    const orderId = row.stream.slice(PREFIX.length);
    try {
      if (!row.lastAttemptAt && row.cursor) await deliverCompletion(orderId, new Date(row.cursor));
      if (now - (row.lastAttemptAt ?? row.createdAt).getTime() < 300_000) continue;
      await prisma.$transaction(async tx => {
        const removed = await tx.wbSyncCursor.deleteMany({ where: { stream: row.stream, updatedAt: row.updatedAt, lastAttemptAt: row.lastAttemptAt } });
        if (!removed.count) return;
        const order = await tx.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true, updatedAt: true } });
        if (order) await tx.wbOrder.update({
          where: { id: orderId, updatedAt: order.updatedAt },
          data: { adminNote: ((order.adminNote ?? "") + "\n[УВЕД-НЕ-ДОШЛО " + new Date(now).toISOString() + "] Исход доставки неизвестен. Проверьте чат перед повтором.").slice(-2000) },
        });
      });
    } catch (error) { console.error("[completion] сверка", error); }
  }
}

export function startCompletionRecovery() {
  if (process.env.NODE_ENV !== "production") return;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await recoverCompletions(); }
    catch (error) { console.error("[completion] очередь недоступна", error); }
    finally { running = false; }
  }, 60_000);
  timer.unref();
}
