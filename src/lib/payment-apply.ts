import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  BANK_OK,
  isRefundStatus,
  notificationVerdict,
  paymentClosesUnfulfilledOrder,
  type BankNews,
  type BankReply,
} from "@/lib/payment-notification";
import { holdForProblem } from "@/lib/order-hold";
import { reserveLatePaymentBenefitsTx, revertWebOrderBenefits } from "@/lib/web-order-benefits";
import { CREATED_ATTEMPT_STALE_MS } from "@/lib/payment-init-retry";
import { retryOnConflict, StaleRowError } from "../../bots/shared/db-errors";
import { moveOrder, type OrderMoveDb } from "../../bots/shared/order-status";

/**
 * Записать новость банка о платеже за геймпасс: статус платежа, статус заказа, событие и сообщение в
 * очередь — одной транзакцией. Зовут уведомление Т-Банка (`/api/webhooks/tinkoff`) и вопрос банку,
 * когда покупатель вернулся со страницы оплаты (`payment-ask-bank.ts`). Столкнулись две записи —
 * перечитываем и повторяем сами, банк об этом не узнаёт.
 */
export async function applyOrderPayment(news: BankNews): Promise<BankReply> {
  try {
    return await retryOnConflict(() => applyOnce(news));
  } catch (error) {
    // Ключ события уже занят: эту же новость записал соседний запрос.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return BANK_OK;
    console.error("[оплата] новость банка не записана", error);
    return { status: 503, body: "temporary processing error" };
  }
}

async function applyOnce(news: BankNews): Promise<BankReply> {
  const { paymentId, amountKopecks, status: nextStatus, eventHash } = news;
  const attempt = await prisma.paymentAttempt.findUnique({
    where: { publicOrderId: news.providerOrderId },
    include: { order: { select: { id: true, status: true, wbCode: true } } },
  });
  if (!attempt) return { status: 404, body: "payment attempt not found" };
  // Уведомление может обогнать ответ на Init: номер платежа ещё не записан — пусть повторит.
  if (!attempt.paymentId) return { status: 503, body: "payment initialization is not durable yet" };
  if (attempt.paymentId !== paymentId) return { status: 409, body: "payment id mismatch" };
  if (attempt.amountKopecks !== amountKopecks) return { status: 409, body: "amount mismatch" };
  const verdict = notificationVerdict(attempt.status, nextStatus);
  if (verdict === "late") return BANK_OK;
  if (verdict === "early") return { status: 503, body: "payment confirmation is not recorded yet" };

  /** U3: заказ, которому нужно вернуть бонус/скидку после отказа банка. */
  let benefitsToRevert: string | null = null;

  // Multiple legitimate partial refunds share PaymentId/Status/Amount. Their
  // signed raw bodies are the only safe idempotency discriminator available.
  const refundNotification = isRefundStatus(nextStatus);
  if (refundNotification && attempt.rawEventHash === eventHash) return BANK_OK;
  const refundCandidate = refundNotification
    ? await prisma.paymentRefund.findFirst({
        where: { paymentAttemptId: attempt.id, status: { in: ["PENDING", "SUBMITTED", "SUBMIT_UNKNOWN"] } },
        orderBy: { createdAt: "asc" }, select: { id: true },
      })
    : null;
  const eventKey = refundNotification
    ? `tbank:${paymentId}:${news.providerStatus}:${refundCandidate?.id ?? eventHash}`
    : `tbank:${paymentId}:${news.providerStatus}:${amountKopecks}`;
  const duplicate = await prisma.orderEvent.findUnique({ where: { idempotencyKey: eventKey }, select: { id: true } });
  if (duplicate) return BANK_OK;

  await prisma.$transaction(async (tx) => {
    const submittedRefunds = refundNotification
      ? await tx.paymentRefund.findMany({
          where: { paymentAttemptId: attempt.id, status: { in: ["PENDING", "SUBMITTED", "SUBMIT_UNKNOWN"] } },
          orderBy: { createdAt: "asc" },
          ...(nextStatus === "PARTIALLY_REFUNDED" ? { take: 1 } : {}),
          select: { id: true, amountKopecks: true },
        })
      : [];
    const acknowledgedNow = submittedRefunds.reduce((sum, refund) => sum + refund.amountKopecks, 0);
    const refundedAmountKopecks = nextStatus === "REFUNDED"
      ? attempt.amountKopecks
      : Math.min(attempt.amountKopecks, attempt.refundedAmountKopecks + acknowledgedNow);
    const transitioned = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: attempt.status, paymentId, amountKopecks },
      data: {
        status: nextStatus,
        rawEventHash: eventHash,
        ...(refundNotification ? { refundedAmountKopecks } : {}),
        ...(nextStatus === "CONFIRMED" || nextStatus === "REJECTED" || nextStatus === "CANCELED" || nextStatus === "REFUNDED"
          ? { finalizedAt: new Date() }
          : {}),
      },
    });
    if (transitioned.count !== 1) throw new StaleRowError("concurrent payment transition");

    if (submittedRefunds.length > 0) {
      await tx.paymentRefund.updateMany({
        where: { id: { in: submittedRefunds.map((refund) => refund.id) }, status: { in: ["PENDING", "SUBMITTED", "SUBMIT_UNKNOWN"] } },
        data: { status: "CONFIRMED", providerStatus: news.providerStatus },
      });
    }

    let needsBenefitReconciliation = false;
    if (nextStatus === "CONFIRMED") {
      const currentOrder = await tx.wbOrder.findUnique({
        where: { id: attempt.order.id },
        select: {
          id: true,
          userId: true,
          status: true,
          priceQuoteId: true,
          publicOrderId: true,
          bonusAppliedRobux: true,
          discountAppliedKopecks: true,
          benefitsRevertedAt: true,
          benefitsRevision: true,
          orderSource: true,
        },
      });
      if (!currentOrder) throw new Error("payment order disappeared");
      const reservation = await reserveLatePaymentBenefitsTx(tx, currentOrder, attempt.id);
      needsBenefitReconciliation = !reservation.reserved;
      const paidAt = new Date();
      if (currentOrder.status === "COMPLETED") {
        await tx.wbOrder.update({ where: { id: attempt.order.id }, data: { paidAt } });
      } else {
        const moved = await moveOrder(tx as unknown as OrderMoveDb, {
          orderId: attempt.order.id,
          from: currentOrder.status,
          to: reservation.reserved ? "PENDING" : "ERROR",
          actor: "payment:tbank",
          reason: reservation.reserved ? "оплата подтверждена" : "оплата после автоотмены — льготы на ручную сверку",
          data: reservation.reserved
            ? {
                paidAt,
                pendingAt: paidAt,
                rejectionReason: null,
                ...(currentOrder.benefitsRevertedAt
                  ? { benefitsRevertedAt: null, benefitsRevision: reservation.revision }
                  : {}),
              }
            : {
                paidAt,
                rejectionReason: "Оплата подтверждена после автоотмены; льготы требуют ручной сверки",
              },
        });
        if (!moved.moved) throw new StaleRowError("order moved during payment");
      }
    } else if (paymentClosesUnfulfilledOrder(nextStatus, attempt.order.status)) {
      // A late callback from an older provider attempt must not reject an
      // order that already has a newer live attempt. Provider OrderId is
      // unique per retry precisely so both callbacks can be reconciled.
      const anotherLiveAttempt = await tx.paymentAttempt.findFirst({
        where: {
          orderId: attempt.order.id,
          id: { not: attempt.id },
          OR: [
            { status: "CREATED", createdAt: { gt: new Date(Date.now() - CREATED_ATTEMPT_STALE_MS) } },
            { status: { in: ["INITIATED", "AUTHORIZED", "CONFIRMED", "PARTIALLY_REFUNDED"] } },
          ],
        },
        select: { id: true },
      });
      if (!anotherLiveAttempt) {
        const closed = await moveOrder(tx as unknown as OrderMoveDb, {
          orderId: attempt.order.id,
          from: attempt.order.status,
          to: "REJECTED",
          actor: "payment:tbank",
          reason: nextStatus === "REFUNDED" ? "платёж возвращён" : "банк отклонил или отменил платёж",
          data: {
            rejectionReason: nextStatus === "REFUNDED"
              ? "Платёж полностью возвращён"
              : "Платёж отклонён или отменён банком",
          },
        });
        if (!closed.moved) throw new StaleRowError("order moved during payment");
        if (nextStatus === "REJECTED" || nextStatus === "CANCELED") {
          // U3: банк отказал до оплаты — бонус и скидка возвращаются клиенту.
          benefitsToRevert = attempt.order.id;
        }
      }
    }

    const event = await tx.orderEvent.create({
      data: {
        orderId: attempt.order.id,
        type: `PAYMENT_${nextStatus}`,
        idempotencyKey: eventKey,
        payload: {
          paymentAttemptId: attempt.id,
          provider: "TBANK",
          ...(news.source === "GET_STATE" ? { source: news.source } : {}),
          eventHash,
          ...(nextStatus === "CONFIRMED" ? { needsReconciliation: needsBenefitReconciliation } : {}),
        },
      },
    });
    if (nextStatus === "CONFIRMED" || nextStatus === "PARTIALLY_REFUNDED" || nextStatus === "REFUNDED") {
      await tx.outboxMessage.create({
        data: {
          eventId: event.id,
          topic: nextStatus === "CONFIRMED" ? "payment.confirmed" : "payment.refund.recorded",
          payload: {
            orderId: attempt.order.id,
            paymentAttemptId: attempt.id,
            ...(nextStatus === "CONFIRMED" ? { needsReconciliation: needsBenefitReconciliation } : {}),
            ...(refundNotification ? { refundedAmountKopecks, needsReconciliation: submittedRefunds.length === 0 } : {}),
          },
        },
      });
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  // U3: компенсация бонуса/скидки — отдельной транзакцией после того, как
  // отказ платежа зафиксирован. Она идемпотентна, поэтому повторный webhook
  // (T-Bank шлёт их повторно) второго возврата не создаст, а её падение не
  // откатывает уже принятый статус платежа.
  if (benefitsToRevert) {
    try {
      await revertWebOrderBenefits(benefitsToRevert, "BANK_REJECTED");
    } catch (revertError) {
      console.error("[оплата] льготы не вернулись", { orderId: benefitsToRevert, revertError });
    }
  }

  // ❄️ Возврат денег = заказ больше не выкупаем (24.10.2026). Полный возврат
  // ставит REJECTED выше, частичный — не трогает статус вовсе, поэтому без
  // заморозки он остался бы в очереди. Сбой заморозки не валит webhook:
  // `assertOrderBuyable` в пути выкупа увидит полный возврат и сам.
  if (refundNotification) {
    await holdForProblem(prisma, {
      wbCode: attempt.order.wbCode,
      kind: nextStatus === "REFUNDED" ? "PAYMENT_REFUNDED" : "PAYMENT_PARTIAL_REFUND",
    }).catch((holdError) => console.error("[оплата] заморозка после возврата не встала", { orderId: attempt.order.id, holdError }));
  }

  // «OK» — только когда переход, событие и сообщение в очереди записаны.
  return BANK_OK;
}
