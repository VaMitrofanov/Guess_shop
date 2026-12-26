import { PaymentAttemptStatus } from "@prisma/client";

const STATUS_MAP: Record<string, PaymentAttemptStatus | undefined> = {
  AUTHORIZED: PaymentAttemptStatus.AUTHORIZED,
  CONFIRMED: PaymentAttemptStatus.CONFIRMED,
  REJECTED: PaymentAttemptStatus.REJECTED,
  CANCELED: PaymentAttemptStatus.CANCELED,
  REVERSED: PaymentAttemptStatus.CANCELED,
  PARTIAL_REFUNDED: PaymentAttemptStatus.PARTIALLY_REFUNDED,
  REFUNDED: PaymentAttemptStatus.REFUNDED,
};

const ALLOWED: Record<PaymentAttemptStatus, PaymentAttemptStatus[]> = {
  CREATED: ["AUTHORIZED", "CONFIRMED", "REJECTED", "CANCELED", "FAILED"],
  INITIATED: ["AUTHORIZED", "CONFIRMED", "REJECTED", "CANCELED", "FAILED"],
  AUTHORIZED: ["CONFIRMED", "REJECTED", "CANCELED"],
  CONFIRMED: ["PARTIALLY_REFUNDED", "REFUNDED"],
  // Банк подтвердил платёж, который мы считали закрытым: деньги пришли — принимаем.
  REJECTED: ["CONFIRMED"],
  CANCELED: ["CONFIRMED"],
  FAILED: ["CONFIRMED"],
  PARTIALLY_REFUNDED: ["REFUNDED"],
  REFUNDED: [],
};

export function notificationStatus(status: unknown) {
  return typeof status === "string" ? STATUS_MAP[status] : undefined;
}

export function paymentTransitionAllowed(from: PaymentAttemptStatus, to: PaymentAttemptStatus) {
  return from === to || ALLOWED[from].includes(to);
}

/**
 * Что делать с новостью банка о платеже:
 * • `apply` — следующий шаг, записываем;
 * • `late` — этот шаг уже пройден. AUTHORIZED и CONFIRMED банк шлёт почти одновременно, порядок не
 *   обещает, а непринятое повторяет сутки раз в час и месяц раз в день. Отвечаем «принято»;
 * • `early` — возврат по оплате, о которой мы ещё не знаем: пусть банк повторит, оплата в пути.
 */
export function notificationVerdict(from: PaymentAttemptStatus, to: PaymentAttemptStatus): "apply" | "late" | "early" {
  if (paymentTransitionAllowed(from, to)) return "apply";
  const paid = from === "CONFIRMED" || from === "PARTIALLY_REFUNDED" || from === "REFUNDED";
  return isRefundStatus(to) && !paid ? "early" : "late";
}

export function isRefundStatus(status: PaymentAttemptStatus): boolean {
  return status === "PARTIALLY_REFUNDED" || status === "REFUNDED";
}

/** Новость о платеже: уведомление банка или его ответ на наш вопрос (`payment-ask-bank.ts`). */
export type BankNews = {
  providerOrderId: string;
  paymentId: string;
  amountKopecks: number;
  status: PaymentAttemptStatus;
  /** Статус словами банка — часть ключа от повторов, один и тот же для обоих путей. */
  providerStatus: string;
  eventHash: string;
  source: "WEBHOOK" | "GET_STATE";
};

/** Ответ банку: 200 «OK» — принято, 503 — повторите, 409 — чужая сумма или чужой платёж. */
export type BankReply = { status: number; body: string };
export const BANK_OK: BankReply = { status: 200, body: "OK" };

/**
 * A terminal payment state must also remove an unfulfilled order from every
 * buyout queue. In particular, a successful full refund used to leave the
 * order PENDING even though its PaymentAttempt was already REFUNDED.
 */
export function paymentClosesUnfulfilledOrder(
  paymentStatus: PaymentAttemptStatus,
  orderStatus: string,
) {
  return orderStatus !== "COMPLETED"
    && (paymentStatus === "REJECTED" || paymentStatus === "CANCELED" || paymentStatus === "REFUNDED");
}
