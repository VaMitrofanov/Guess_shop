/* eslint-disable @typescript-eslint/no-explicit-any -- bot Prisma mirror intentionally uses the generated client through a shared compatibility boundary */
/**
 * Бонусы и брошенные оплаты на стороне ботов: сгорание бонуса за отзыв и крон, который
 * закрывает неоплаченные заказы. Баланс и возврат льгот — в ядре `bonus-ledger.ts`.
 */

import { PaymentAttemptStatus } from "@prisma/client";
import { BONUS_REASONS, applyBonusDeltaTx, reserveLatePaymentBenefitsTx, revertOrderBenefits } from "./bonus-ledger";
import { db } from "./db";
import { UNPAID_ORDER_STATUSES, moveOrder, planOrderMove, type OrderMoveDb } from "./order-status";
import {
  cancelTbankPaymentSession,
  getTbankPaymentState,
  internalPaymentStatus,
  staleProviderPaymentNeedsCancel,
} from "./tbank-payment";

/**
 * Бонус за отзыв сгорел: баланс и журнал — одной транзакцией. Возвращает, сколько сгорело: 0 — бонус
 * уже потратили или отметку снял другой проход. До 27.12.2026 крон списывал баланс мимо журнала,
 * и у 102 клиентов журнал с балансом не сходился.
 */
export async function expireReviewBonus(userId: string, grantedAt: Date, amount: number): Promise<number> {
  return db.$transaction(async (tx: any) => {
    const claimed = await tx.user.updateMany({
      where: { id: userId, reviewBonusGrantedAt: grantedAt },
      data: { reviewBonusGrantedAt: null, reviewReminderLevel: 0 },
    });
    if (claimed.count !== 1) return 0;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { balance: true } });
    const burned = Math.min(amount, user?.balance ?? 0);
    if (burned > 0) {
      await applyBonusDeltaTx(tx, {
        userId, deltaRobux: -burned, reason: BONUS_REASONS.REVIEW_BONUS_EXPIRED,
        idempotencyKey: `review-bonus-expired:${userId}:${grantedAt.getTime()}`,
        metadata: { grantedAt: grantedAt.toISOString() },
      });
    }
    return burned;
  });
}

/** Заказы, брошенные без оплаты дольше этого срока, отменяются автоматически. */
const STALE_WEB_ORDER_MS = 2 * 60 * 60 * 1000;
const CREATED_PAYMENT_STALE_MS = 2 * 60 * 1000;
const LIVE_ATTEMPT_STATUSES = ["CREATED", "INITIATED", "AUTHORIZED"] as const;

async function reconcileConfirmedAttempt(attemptId: string, providerStatus: string, now: Date) {
  return db.$transaction(async (tx: any) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { id: attemptId },
      include: { order: true },
    });
    if (!attempt || attempt.status === "CONFIRMED") return { reconciled: false, manual: false };
    if (!LIVE_ATTEMPT_STATUSES.includes(attempt.status)) return { reconciled: false, manual: false };

    const transitioned = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { in: [...LIVE_ATTEMPT_STATUSES] } },
      data: { status: "CONFIRMED", finalizedAt: now },
    });
    if (transitioned.count !== 1) return { reconciled: false, manual: false };

    const { reserved: benefitsReserved, revision } = await reserveLatePaymentBenefitsTx(tx, attempt.order, attempt.id);
    await tx.wbOrder.update({
      where: { id: attempt.orderId },
      data: benefitsReserved
        ? {
            status: "PENDING",
            paidAt: now,
            pendingAt: now,
            rejectionReason: null,
            ...(attempt.order.benefitsRevertedAt
              ? { benefitsRevertedAt: null, benefitsRevision: revision }
              : {}),
          }
        : {
            status: "ERROR",
            paidAt: now,
            rejectionReason: "Оплата подтверждена после автоотмены; льготы требуют ручной сверки",
          },
    });
    // Журнал перехода статуса — в той же транзакции (13.12.2026, общий формат moveOrder).
    const statusMove = planOrderMove({
      orderId: attempt.orderId,
      from: attempt.order.status,
      to: benefitsReserved ? "PENDING" : "ERROR",
      actor: "worker:tbank-reconcile",
      reason: benefitsReserved ? "оплата подтверждена сверкой с банком" : "оплата после автоотмены — ручная сверка льгот",
      now,
    });
    if (statusMove.event) await tx.orderEvent.create(statusMove.event);

    const event = await tx.orderEvent.upsert({
      where: { idempotencyKey: `tbank:${attempt.paymentId}:CONFIRMED:${attempt.amountKopecks}` },
      update: {},
      create: {
        orderId: attempt.orderId,
        type: "PAYMENT_CONFIRMED",
        idempotencyKey: `tbank:${attempt.paymentId}:CONFIRMED:${attempt.amountKopecks}`,
        payload: {
          paymentAttemptId: attempt.id,
          provider: "TBANK",
          source: "GET_STATE",
          providerStatus,
          needsReconciliation: !benefitsReserved,
        },
      },
    });
    await tx.outboxMessage.upsert({
      where: { eventId: event.id },
      update: {},
      create: {
        eventId: event.id,
        topic: "payment.confirmed",
        payload: { orderId: attempt.orderId, paymentAttemptId: attempt.id, needsReconciliation: !benefitsReserved },
      },
    });
    return { reconciled: true, manual: !benefitsReserved };
  });
}

async function closeUnpaidAttempt(
  attemptId: string,
  nextStatus: PaymentAttemptStatus,
  providerStatus: string,
  now: Date,
) {
  const closed = await db.$transaction(async (tx: any) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { id: attemptId },
      include: { order: true },
    });
    if (!attempt || !LIVE_ATTEMPT_STATUSES.includes(attempt.status)) return null;
    const transitioned = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { in: [...LIVE_ATTEMPT_STATUSES] } },
      data: { status: nextStatus, finalizedAt: now },
    });
    if (transitioned.count !== 1) return null;

    await tx.orderEvent.upsert({
      where: { idempotencyKey: `tbank-reconcile:${attempt.id}:${providerStatus}` },
      update: {},
      create: {
        orderId: attempt.orderId,
        type: `PAYMENT_${nextStatus}`,
        idempotencyKey: `tbank-reconcile:${attempt.id}:${providerStatus}`,
        payload: { paymentAttemptId: attempt.id, provider: "TBANK", source: "GET_STATE", providerStatus },
      },
    });

    if (attempt.order.paidAt) return null;
    const anotherLive = await tx.paymentAttempt.findFirst({
      where: { orderId: attempt.orderId, id: { not: attempt.id }, status: { in: [...LIVE_ATTEMPT_STATUSES] } },
      select: { id: true },
    });
    if (anotherLive) return null;
    const rejected = await tx.wbOrder.updateMany({
      where: {
        id: attempt.orderId,
        paidAt: null,
        status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING", "REJECTED", "ERROR"] },
      },
      data: { status: "REJECTED", rejectionReason: "Оплата не завершена (статус сверён с банком)" },
    });
    if (rejected.count === 1) {
      const statusMove = planOrderMove({
        orderId: attempt.orderId, from: attempt.order.status, to: "REJECTED",
        actor: "worker:tbank-reconcile", reason: "оплата не завершена (сверка с банком)", now,
      });
      if (statusMove.event) await tx.orderEvent.create(statusMove.event);
    }
    return rejected.count === 1 ? attempt.orderId : null;
  });

  if (!closed) return { closed: false, reverted: false };
  const outcome = await revertOrderBenefits(db, closed, "ABANDONED");
  return { closed: true, reverted: outcome.reverted };
}

async function closeOrderWithoutProviderAttempt(orderId: string) {
  const updated = await moveOrder(db as unknown as OrderMoveDb, {
    orderId, from: null, fromAny: UNPAID_ORDER_STATUSES, where: { paidAt: null }, to: "REJECTED",
    actor: "worker:payment-sweep", reason: "оплата не была создана (авто-отмена через 2 ч)",
    data: { rejectionReason: "Оплата не была создана (авто-отмена через 2 ч)" },
  });
  if (updated.count !== 1) return { closed: false, reverted: false };
  const outcome = await revertOrderBenefits(db, orderId, "ABANDONED");
  return { closed: true, reverted: outcome.reverted };
}

/**
 * Крон: перед закрытием брошенного web-заказа обязательно сверяет T-Bank
 * GetState. Живая сессия сначала отменяется через Cancel, а бонус/скидка
 * возвращаются только после терминального ответа банка. Также чинит старые
 * пары `REJECTED + INITIATED`, оставленные прежней реализацией.
 */
export async function sweepStaleWebOrders(now = Date.now(), signal?: AbortSignal): Promise<{
  scanned: number;
  swept: number;
  reverted: number;
  reconciled: number;
  manual: number;
  deferred: number;
}> {
  const cutoff = new Date(now - STALE_WEB_ORDER_MS);
  const stale = await db.wbOrder.findMany({
    where: {
      orderSource: { in: ["SITE", "DIRECT"] },
      publicOrderId: { not: null },
      AND: [{
        OR: [
          { paymentAttempts: { some: { provider: "TBANK" } } },
          { paymentAttempts: { none: {} } },
        ],
      }],
      paidAt: null,
      OR: [
        { status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING"] }, createdAt: { lt: cutoff } },
        {
          status: { in: ["REJECTED", "ERROR"] },
          paymentAttempts: {
            some: {
              status: { in: [...LIVE_ATTEMPT_STATUSES] },
              createdAt: { lt: cutoff },
            },
          },
        },
      ],
    },
    select: {
      id: true,
      status: true,
      paymentAttempts: {
        where: { provider: "TBANK", status: { in: [...LIVE_ATTEMPT_STATUSES] } },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          status: true,
          paymentId: true,
          publicOrderId: true,
          amountKopecks: true,
          createdAt: true,
        },
      },
    },
    take: 200,
  });

  const stats = { scanned: stale.length, swept: 0, reverted: 0, reconciled: 0, manual: 0, deferred: 0 };
  for (const order of stale) {
    if (signal?.aborted) break;
    const attempts = order.paymentAttempts ?? [];
    if (attempts.length === 0) {
      const result = await closeOrderWithoutProviderAttempt(order.id);
      if (result.closed) stats.swept++;
      if (result.reverted) stats.reverted++;
      continue;
    }

    try {
      for (const attempt of attempts) {
        if (attempt.status === "CREATED") {
          if (now - new Date(attempt.createdAt).getTime() <= CREATED_PAYMENT_STALE_MS) {
            stats.deferred++;
            continue;
          }
          const result = await closeUnpaidAttempt(attempt.id, PaymentAttemptStatus.FAILED, "INIT_TIMEOUT", new Date(now));
          if (result.closed) stats.swept++;
          if (result.reverted) stats.reverted++;
          continue;
        }
        if (!attempt.paymentId) {
          stats.deferred++;
          console.error("[StaleWebOrders] live attempt has no PaymentId", { orderId: order.id, attemptId: attempt.id });
          continue;
        }

        let state = await getTbankPaymentState({
          paymentId: attempt.paymentId,
          providerOrderId: attempt.publicOrderId,
          amountKopecks: attempt.amountKopecks,
        });
        if (staleProviderPaymentNeedsCancel(state.status)) {
          state = await cancelTbankPaymentSession(attempt.paymentId);
        }
        const internalStatus = internalPaymentStatus(state.status);
        if (internalStatus === PaymentAttemptStatus.CONFIRMED) {
          const result = await reconcileConfirmedAttempt(attempt.id, state.status, new Date(now));
          if (result.reconciled) stats.reconciled++;
          if (result.manual) stats.manual++;
        } else if (
          internalStatus === PaymentAttemptStatus.REJECTED
          || internalStatus === PaymentAttemptStatus.CANCELED
          || internalStatus === PaymentAttemptStatus.REFUNDED
        ) {
          const result = await closeUnpaidAttempt(attempt.id, internalStatus, state.status, new Date(now));
          if (result.closed) stats.swept++;
          if (result.reverted) stats.reverted++;
        } else {
          stats.deferred++;
        }
      }
    } catch (err: any) {
      console.error("[StaleWebOrders] error:", order.id, err?.message ?? err);
      stats.deferred++;
    }
  }
  return stats;
}
