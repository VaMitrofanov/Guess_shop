/* ─────────────────────────────────────────────────────────────────────────────
   «✅ Оплата принята»: админ увидел перевод и подтверждает чек. Оплату картой
   подтверждает банк, руками её не закрыть.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { moveOrder } from "../order-status";
import { actorTag, loadOrder, orRace, orderNotFound, race, refuse, type CommandOrder, type CommandResult, type OrderAdmin } from "./command";

/**
 * Геймпасс уже есть — заказ встаёт в очередь выкупа, и покупателю пишет очередь платежей
 * (`payment.confirmed`). Нет — ждём геймпасс, об этом ему говорит канал: `needsPass`.
 */
export async function confirmManualPayment(
  db: PrismaClient,
  input: { orderId: string; by: OrderAdmin; now?: Date },
): Promise<CommandResult<{ order: CommandOrder; needsPass: boolean }>> {
  const now = input.now ?? new Date();
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  if (order.status !== "PAYMENT_PENDING") return refuse(409, "Оплата уже обработана", order.status);
  const attempt = await db.paymentAttempt.findFirst({ where: { orderId: order.id }, orderBy: { createdAt: "desc" }, select: { id: true, provider: true } });
  if (attempt && attempt.provider !== "MANUAL_TRANSFER") return refuse(409, "Эквайринг подтверждает оплату автоматически", order.status);

  const needsPass = !order.gamepassUrl;
  const confirmed = await orRace(db.$transaction(async (tx) => {
    if (attempt) await tx.paymentAttempt.update({
      where: { id: attempt.id, provider: "MANUAL_TRANSFER", status: "INITIATED" }, data: { status: "CONFIRMED", finalizedAt: now },
    });
    const { moved } = await moveOrder(tx, {
      orderId: order.id, from: order.status, to: needsPass ? "AWAITING_GAMEPASS" : "PENDING", actor: actorTag(input.by), now,
      reason: needsPass ? "оплата подтверждена, ждём пасс" : "оплата подтверждена",
      data: { paidAt: now, ...(needsPass ? {} : { pendingAt: now }) },
    });
    if (!moved) throw race("оплату уже обработал другой админ");
    if (attempt) {
      const event = await tx.orderEvent.create({ data: {
        orderId: order.id, type: "MANUAL_PAYMENT_CONFIRMED", idempotencyKey: `manual-payment-confirmed:${attempt.id}`,
        payload: { paymentAttemptId: attempt.id, adminId: input.by.tgId ?? null },
      } });
      if (!needsPass) await tx.outboxMessage.create({ data: {
        eventId: event.id, topic: "payment.confirmed",
        payload: { orderId: order.id, paymentAttemptId: attempt.id, provider: "MANUAL_TRANSFER" },
      } });
    }
    return true;
  }));
  return confirmed ? { ok: true, order, needsPass } : refuse(409, "Оплата уже обработана");
}
