/* ─────────────────────────────────────────────────────────────────────────────
   «Выкуплено» и отметка части набора — руками, из админки и из Telegram.
   Автовыкуп закрывает заказ сам (`src/lib/rbxruby-buyout.ts`): у него на руках
   ответ площадки. Очередь сообщения покупателю у них одна (`order-completion.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient } from "@prisma/client";
import { expectedGamepassPrice } from "../gamepass-plan";
import { queueCompletion } from "../order-completion";
import { assertOrderBuyable } from "../order-hold";
import { buildOrderProfitSnapshot } from "../order-profit";
import { appendOrderAudit } from "../order-recovery";
import { describeSplitProgress, nextUnpurchasedPart, purchaseCost, splitIsComplete, type StoredPart } from "../order-split";
import { CLOSABLE_STATUSES, inGroup, planOrderMove } from "../order-status";
import { passUrl } from "../flows/order-passes";
import {
  actorTag, atRbxrubyRefusal, loadOrder, orRace, orderChanged, orderNotFound, refuse, unpaidDirectRefusal,
  type CommandOrder, type CommandResult, type OrderAdmin, type Refusal,
} from "./command";

/** Можно ли закрыть заказ или его часть руками. `null` — можно. */
async function buyoutRefusal(db: PrismaClient, order: CommandOrder): Promise<Refusal | null> {
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return unpaid;
  if (!inGroup(order.status, CLOSABLE_STATUSES)) {
    const why = order.status === "COMPLETED" ? "Заказ уже выкуплен"
      : order.status === "REJECTED" ? "Заказ отменён"
        : "Выкупленным отмечают заказ из очереди или из «Ошибки»";
    return refuse(400, why, order.status);
  }
  // ❄️ Замороженный или спорный заказ: это ошибка нажатия или выкуп в обход заморозки.
  const buyable = await assertOrderBuyable(db, order.id);
  if (buyable.held) return refuse(409, buyable.message, order.status);
  return atRbxrubyRefusal(db, order.id, "buy");
}

/** Условие «заказ тот же, что и в начале, и не заморожен». Не сошлось — Prisma бросит P2025. */
const asSeen = (order: CommandOrder) => ({ id: order.id, status: order.status, updatedAt: order.updatedAt, heldAt: null });

/**
 * Записать «выкуплен»: деньги, все части набора, журнал — разом. `tell` ставит в очередь
 * сообщение покупателю. `false` — заказ успели изменить.
 */
export async function closeBought(
  db: PrismaClient,
  order: CommandOrder,
  input: { by: OrderAdmin; at: Date; reason: string; tell: boolean; data?: Record<string, unknown>; extra?: Record<string, unknown> },
): Promise<boolean> {
  const { at } = input;
  const settings = await db.globalSettings.findUnique({ where: { id: "global" } });
  const gross = purchaseCost(order.amount, order.splitGamepasses);
  const move = planOrderMove({
    orderId: order.id, from: order.status, to: "COMPLETED", actor: actorTag(input.by), reason: input.reason, now: at,
    data: {
      completedAt: at, adminId: input.by.tgId ?? null, purchaseRate: settings?.purchaseRate ?? null,
      // ↑ живёт, пока заказ в очереди: закрытый заказ «первым» не бывает.
      priorityAt: null, priorityBy: null,
      ...buildOrderProfitSnapshot(order, settings ?? {}, gross),
      ...input.data,
    },
    extra: { wbCode: order.wbCode, amount: order.amount, gross, ...input.extra },
  });
  const written = await orRace(db.$transaction(async (tx) => {
    await tx.wbOrder.update({ where: asSeen(order), data: move.data as Prisma.WbOrderUpdateInput });
    await tx.wbOrderGamepass.updateMany({ where: { orderId: order.id, purchasedAt: null }, data: { purchasedAt: at } });
    if (move.event) await tx.orderEvent.create(move.event);
    if (input.tell) await queueCompletion(tx, order, at);
    return true;
  }));
  return Boolean(written);
}

/** «Выкуплено». Сообщение покупателю уже в очереди, отправить его — `deliverCompletion(db, orderId, completedAt)`. */
export async function completeOrder(
  db: PrismaClient,
  input: { orderId: string; by: OrderAdmin; now?: Date },
): Promise<CommandResult<{ order: CommandOrder; completedAt: Date }>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const stop = await buyoutRefusal(db, order);
  if (stop) return stop;
  const completedAt = input.now ?? new Date();
  return await closeBought(db, order, { by: input.by, at: completedAt, reason: "выкуплено вручную", tell: true })
    ? { ok: true, order, completedAt }
    : orderChanged();
}

/**
 * Отметить часть набора выкупленной (или снять отметку). Покупателю ничего не уходит:
 * он получил не весь заказ. Закрывает заказ только `completeOrder`.
 */
export async function markOrderPart(
  db: PrismaClient,
  input: { orderId: string; partId: string; purchased: boolean; by: OrderAdmin; now?: Date },
): Promise<CommandResult<{ parts: StoredPart[]; progress: string; allDone: boolean }>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const part = order.splitGamepasses.find((p) => p.id === input.partId);
  if (!part) return refuse(404, "Часть не найдена");
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return unpaid;
  if (!inGroup(order.status, CLOSABLE_STATUSES)) return orderChanged();
  if (input.purchased) {
    const stop = await buyoutRefusal(db, order);
    if (stop) return stop;
  }

  const now = input.now ?? new Date();
  const price = expectedGamepassPrice(part.amount);
  const mark = { purchasedAt: input.purchased ? now : null, chargedPrice: input.purchased ? part.chargedPrice ?? price : null };
  const parts = order.splitGamepasses.map((p) => (p.id === part.id ? { ...p, ...mark } : p));
  const next = nextUnpurchasedPart(parts);
  const line = `[РАЗБИВКА-РУЧНАЯ ${now.toISOString().slice(0, 10)}] часть ${part.position + 1}: GP ${part.gamepassId} ` +
    (input.purchased ? `отмечена выкупленной (${price} R$ расчётно)` : "снята отметка выкупа");
  // Сначала заказ, потом часть — в том же порядке, что и `completeOrder`: закрытие и
  // снятие отметки не могут победить вместе и не ждут друг друга по кругу.
  const written = await orRace(db.$transaction([
    db.wbOrder.update({
      where: asSeen(order),
      data: {
        updatedAt: new Date(Math.max(now.getTime(), order.updatedAt.getTime() + 1)),
        adminNote: appendOrderAudit(order.adminNote, line),
        ...(next ? { gamepassUrl: passUrl(next.gamepassId) } : {}),
      },
    }),
    db.wbOrderGamepass.update({ where: { id: part.id, orderId: order.id, purchasedAt: part.purchasedAt }, data: mark }),
  ]));
  return written
    ? { ok: true, parts, progress: describeSplitProgress(parts), allDone: splitIsComplete(parts) }
    : orderChanged();
}
