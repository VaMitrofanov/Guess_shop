import crypto from "node:crypto";
import type { PaymentAttemptStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { applyCodePayment, CODE_PROVIDER_ORDER_PREFIX } from "@/lib/codes/webhook";
import { applyOrderPayment } from "@/lib/payment-apply";
import { getTbankPaymentState, internalPaymentStatus } from "../../bots/shared/tbank-payment";

/**
 * Спросить банк самим (27.12.2026). Обычно он присылает уведомление за секунды, но если оно не
 * дошло, покупатель видел «ждём подтверждение» до следующего повтора — банк повторяет раз в час.
 * Спрашиваем, когда человек вернулся со страницы оплаты, и раз в минуту — о старых платежах за
 * коды (за геймпассы то же делает `sweepStaleWebOrders` в боте). Ответ записывается тем же путём,
 * что и уведомление: повтор ничего не испортит.
 */

type AskedPayment = {
  providerOrderId: string;
  paymentId: string | null;
  amountKopecks: number;
  status: PaymentAttemptStatus;
  createdAt: Date;
};

const LIVE: PaymentAttemptStatus[] = ["INITIATED", "AUTHORIZED"];
const ASK_EVERY_MS = 10_000;
const askedAt = new Map<string, number>();

/** Чем старше платёж, тем реже: минутному — каждые 10 секунд, часовому — раз в 6 минут, суточному — раз в 2,5 часа. */
function due(payment: AskedPayment, now: number): boolean {
  const every = Math.max(ASK_EVERY_MS, (now - payment.createdAt.getTime()) / 10);
  return now - (askedAt.get(payment.paymentId!) ?? 0) >= every;
}

/** Спрашивает о незакрытых платежах. `true` — что-то записали, заказ стоит перечитать. */
export async function askBank(payments: AskedPayment[], opts: { now?: number; max?: number } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now();
  const live = payments.filter((p) => p.paymentId && LIVE.includes(p.status) && due(p, now)).slice(0, opts.max ?? 3);
  let changed = false;
  for (const payment of live) {
    if (askedAt.size > 500) askedAt.clear();
    askedAt.set(payment.paymentId!, now);
    const answer = await askOne(payment);
    if (answer === "changed") changed = true;
    if (answer === "no-answer") break; // банк лежит — остальных не ждём
  }
  return changed;
}

async function askOne(payment: AskedPayment): Promise<"changed" | "same" | "no-answer"> {
  const { providerOrderId, amountKopecks } = payment;
  const paymentId = payment.paymentId!;
  try {
    const state = await getTbankPaymentState({ paymentId, providerOrderId, amountKopecks });
    // Карту отклонили, но форма ещё даёт попробовать снова: платёж не закрываем.
    const status = state.status === "AUTH_FAIL" ? null : internalPaymentStatus(state.status);
    if (!status) return "same";
    const apply = providerOrderId.startsWith(CODE_PROVIDER_ORDER_PREFIX) ? applyCodePayment : applyOrderPayment;
    const reply = await apply({
      providerOrderId, paymentId, amountKopecks, status,
      providerStatus: state.status,
      eventHash: crypto.createHash("sha256").update(JSON.stringify(state), "utf8").digest("hex"),
      source: "GET_STATE",
    });
    return reply.status === 200 ? "changed" : "same";
  } catch (error) {
    console.warn("[оплата] банк не ответил о платеже", { order: providerOrderId, error: (error as Error)?.message });
    return "no-answer";
  }
}

/** Платежи за коды, о которых банк молчит больше 10 минут: не больше 10 вопросов за проход. */
export async function askAboutSilentCodePayments(now = new Date()): Promise<boolean> {
  const payments = await prisma.codePayment.findMany({
    where: { status: { in: LIVE }, paymentId: { not: null }, createdAt: { lt: new Date(now.getTime() - 10 * 60_000) } },
    select: { providerOrderId: true, paymentId: true, amountKopecks: true, status: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return askBank(payments, { now: now.getTime(), max: 10 });
}
