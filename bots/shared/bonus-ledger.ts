/* ─────────────────────────────────────────────────────────────────────────────
   Бонусный баланс клиента: одна точка на сайт и ботов (риск №25 в
   docs/ops/security.md). До 28.12.2026 жило двумя зеркалами, и возврат бонуса у
   них разошёлся: бот не различал повторную оплату, и второй возврат по одному
   заказу не проходил.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient, WbOrder, WbOrderStatus } from "@prisma/client";
import { UNPAID_ORDER_STATUSES, inGroup } from "./order-status";

/**
 * Инварианты этой функции:
 *   1. баланс меняется только через `increment` — никаких read-modify-write;
 *   2. каждое движение оставляет строку в `BonusLedger`;
 *   3. ключ идемпотентности обязателен — повтор не удваивает начисление.
 */

export type BonusDeltaInput = {
  userId: string;
  /** Положительная — начисление/возврат, отрицательная — списание. */
  deltaRobux: number;
  reason: string;
  referenceId?: string | null;
  idempotencyKey: string;
  metadata?: Prisma.InputJsonValue;
};

type BonusDeltaResult =
  | { applied: true; balanceAfter: number }
  | { applied: false; reason: "duplicate" | "insufficient" };

type TxClient = Prisma.TransactionClient;

/** Внутренняя реализация: обязана выполняться внутри транзакции. */
export async function applyBonusDeltaTx(
  tx: TxClient,
  input: BonusDeltaInput,
): Promise<BonusDeltaResult> {
  if (!Number.isInteger(input.deltaRobux) || input.deltaRobux === 0) {
    throw new Error(`[bonus-ledger] deltaRobux must be a non-zero integer, got ${input.deltaRobux}`);
  }

  const existing = await tx.bonusLedger.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { balanceAfter: true },
  });
  if (existing) return { applied: false, reason: "duplicate" };

  if (input.deltaRobux < 0) {
    // Списание не должно уводить баланс в минус — проверяем атомарно.
    const guarded = await tx.user.updateMany({
      where: { id: input.userId, balance: { gte: -input.deltaRobux } },
      data: { balance: { increment: input.deltaRobux } },
    });
    if (guarded.count !== 1) return { applied: false, reason: "insufficient" };
  } else {
    await tx.user.update({
      where: { id: input.userId },
      data: { balance: { increment: input.deltaRobux } },
    });
  }

  const after = await tx.user.findUnique({
    where: { id: input.userId },
    select: { balance: true },
  });
  const balanceAfter = after?.balance ?? 0;

  await tx.bonusLedger.create({
    data: {
      userId: input.userId,
      deltaRobux: input.deltaRobux,
      balanceAfter,
      reason: input.reason,
      referenceId: input.referenceId ?? null,
      idempotencyKey: input.idempotencyKey,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    },
  });

  return { applied: true, balanceAfter };
}


export const BONUS_REASONS = {
  WEB_ORDER_REDEMPTION: "WEB_ORDER_REDEMPTION",
  WEB_ORDER_REDEMPTION_REVERSED: "WEB_ORDER_REDEMPTION_REVERSED",
  DIRECT_ORDER_REDEMPTION: "DIRECT_ORDER_REDEMPTION",
  DIRECT_ORDER_REDEMPTION_REVERSED: "DIRECT_ORDER_REDEMPTION_REVERSED",
  REVIEW_BONUS: "REVIEW_BONUS",
  REVIEW_BONUS_EXPIRED: "REVIEW_BONUS_EXPIRED",
} as const;

export function webOrderBonusKey(quoteId: string) {
  return `web-order-bonus:${quoteId}`;
}

export function webOrderBonusRevertKey(quoteId: string) {
  return `web-order-bonus-revert:${quoteId}`;
}

export function webOrderBonusRetryKey(orderId: string, revision: number) {
  return `web-order-bonus-retry:${orderId}:${revision}`;
}

export function webOrderBonusRevisionRevertKey(orderId: string, revision: number) {
  return revision === 0
    ? webOrderBonusRevertKey(orderId)
    : `web-order-bonus-retry-revert:${orderId}:${revision}`;
}

export function directOrderBonusKey(orderId: string) {
  return `direct-order-bonus:${orderId}`;
}

/** Повторная оплата снова бронирует бонус, поэтому и возврат у каждой брони свой. */
export function directOrderBonusRevertKey(orderId: string, revision = 0) {
  return `direct-order-bonus-revert:${orderId}${revision ? `:${revision}` : ""}`;
}

export type BenefitsRevertReason =
  | "PAYMENT_INIT_FAILED" | "BANK_REJECTED" | "ABANDONED" | "CANCELLED_BY_MANAGER" | "CANCELLED_BY_CUSTOMER";

export type BenefitsRevert = {
  reverted: boolean;
  /** Почему не вернули. */
  reason?: "not_found" | "already" | "nothing_to_revert" | "paid";
  bonusRobux: number;
  discountKopecks: number;
};

/** Денег за такой заказ нет: бонус и скидку ещё можно вернуть. */
const REVERTABLE_STATUSES: WbOrderStatus[] = [...UNPAID_ORDER_STATUSES, "REJECTED"];

/**
 * Вернуть бонус и скидку по неоплаченному заказу. Списывают их при создании заказа,
 * до оплаты, а сумму возврата берут из самого заказа. Зовут отмена, отказ банка и
 * крон брошенных оплат, иногда почти одновременно, поэтому первой ставится отметка
 * `benefitsRevertedAt`: из двух вызовов возвращает один.
 */
export const revertOrderBenefits = (
  db: PrismaClient, orderId: string, reason: BenefitsRevertReason, now = new Date(),
): Promise<BenefitsRevert> => db.$transaction((tx) => revertOrderBenefitsTx(tx, orderId, reason, now));

/** То же внутри чужой транзакции: команда отмены закрывает заказ и возвращает льготы вместе. */
export async function revertOrderBenefitsTx(
  tx: TxClient, orderId: string, reason: BenefitsRevertReason, now = new Date(),
): Promise<BenefitsRevert> {
  const kept = (why: BenefitsRevert["reason"]): BenefitsRevert => ({ reverted: false, reason: why, bonusRobux: 0, discountKopecks: 0 });
  const order = await tx.wbOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true, userId: true, status: true, paidAt: true, priceQuoteId: true, publicOrderId: true, orderSource: true,
      bonusAppliedRobux: true, discountAppliedKopecks: true, benefitsRevision: true,
    },
  });
  if (!order) return kept("not_found");
  if (order.paidAt || !inGroup(order.status, REVERTABLE_STATUSES)) return kept("paid");
  const claimed = await tx.wbOrder.updateMany({
    where: { id: order.id, benefitsRevertedAt: null, paidAt: null },
    data: { benefitsRevertedAt: now },
  });
  if (claimed.count !== 1) return kept("already");

  const bonusRobux = order.bonusAppliedRobux ?? 0;
  const discountKopecks = order.discountAppliedKopecks ?? 0;
  // Возвращать нечего, но отметка стоит: крон не перебирает заказ по кругу.
  if (bonusRobux <= 0 && discountKopecks <= 0) return kept("nothing_to_revert");

  const revision = order.benefitsRevision ?? 0;
  const direct = order.orderSource === "DIRECT";
  const referenceId = order.priceQuoteId ?? order.id;
  if (bonusRobux > 0) {
    await applyBonusDeltaTx(tx, {
      userId: order.userId,
      deltaRobux: bonusRobux,
      reason: direct ? BONUS_REASONS.DIRECT_ORDER_REDEMPTION_REVERSED : BONUS_REASONS.WEB_ORDER_REDEMPTION_REVERSED,
      referenceId,
      idempotencyKey: direct ? directOrderBonusRevertKey(order.id, revision) : webOrderBonusRevisionRevertKey(referenceId, revision),
      metadata: { orderId: order.id, publicOrderId: order.publicOrderId, revertReason: reason },
    });
  }
  if (discountKopecks > 0) {
    await tx.user.update({ where: { id: order.userId }, data: { rubleDiscount: { increment: discountKopecks / 100 } } });
  }
  await tx.orderEvent.create({
    data: {
      orderId: order.id,
      type: "BENEFITS_REVERTED",
      idempotencyKey: `benefits-reverted:${order.id}${revision ? `:${revision}` : ""}`,
      payload: { bonusRobux, discountKopecks, reason },
    },
  });
  return { reverted: true, bonusRobux, discountKopecks };
}

export type LatePaymentOrder = Pick<WbOrder,
  | "id" | "userId" | "orderSource" | "priceQuoteId" | "publicOrderId"
  | "bonusAppliedRobux" | "discountAppliedKopecks" | "benefitsRevertedAt" | "benefitsRevision">;

/**
 * Банк подтвердил оплату после автоотмены, когда бонус и скидка уже вернулись клиенту:
 * списать их снова, одним условием на обе. Не хватает — `reserved: false`: деньги
 * засчитываем, но заказ идёт человеку, а не в очередь выкупа.
 */
export async function reserveLatePaymentBenefitsTx(
  tx: TxClient, order: LatePaymentOrder, paymentAttemptId: string,
): Promise<{ reserved: boolean; revision: number }> {
  if (!order.benefitsRevertedAt) return { reserved: true, revision: order.benefitsRevision };
  const bonusRobux = order.bonusAppliedRobux ?? 0;
  const discountRub = (order.discountAppliedKopecks ?? 0) / 100;
  const revision = order.benefitsRevision + 1;
  if (bonusRobux <= 0 && discountRub <= 0) return { reserved: true, revision };

  const taken = await tx.user.updateMany({
    where: {
      id: order.userId,
      ...(bonusRobux > 0 ? { balance: { gte: bonusRobux } } : {}),
      ...(discountRub > 0 ? { rubleDiscount: { gte: discountRub } } : {}),
    },
    data: {
      ...(bonusRobux > 0 ? { balance: { decrement: bonusRobux } } : {}),
      ...(discountRub > 0 ? { rubleDiscount: { decrement: discountRub } } : {}),
    },
  });
  if (taken.count !== 1) return { reserved: false, revision: order.benefitsRevision };
  if (bonusRobux > 0) {
    const after = await tx.user.findUnique({ where: { id: order.userId }, select: { balance: true } });
    await tx.bonusLedger.create({ data: {
      userId: order.userId,
      deltaRobux: -bonusRobux,
      balanceAfter: after?.balance ?? 0,
      reason: order.orderSource === "DIRECT" ? BONUS_REASONS.DIRECT_ORDER_REDEMPTION : BONUS_REASONS.WEB_ORDER_REDEMPTION,
      referenceId: order.priceQuoteId ?? order.id,
      idempotencyKey: `web-order-bonus-late-payment:${paymentAttemptId}`,
      metadata: { orderId: order.id, publicOrderId: order.publicOrderId, paymentAttemptId, revision },
    } });
  }
  return { reserved: true, revision };
}
