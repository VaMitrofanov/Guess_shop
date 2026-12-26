/** Новость банка о платеже: опоздавшее принимаем, столкновение повторяем сами, чужое — конфликт (27.12.2026). */
const attemptFind = jest.fn();
const eventFind = jest.fn();
const transaction = jest.fn();
jest.mock("@/lib/prisma", () => ({
  prisma: {
    paymentAttempt: { findUnique: (...a: unknown[]) => attemptFind(...a) },
    orderEvent: { findUnique: (...a: unknown[]) => eventFind(...a) },
    paymentRefund: { findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: (...a: unknown[]) => transaction(...a),
  },
}));
jest.mock("@/lib/order-hold", () => ({ holdForProblem: jest.fn() }));
jest.mock("@/lib/web-order-benefits", () => ({
  reserveLatePaymentBenefitsTx: jest.fn().mockResolvedValue({ reserved: true, revision: 1 }),
  revertWebOrderBenefits: jest.fn(),
}));
jest.mock("@/lib/payment-init-retry", () => ({ CREATED_ATTEMPT_STALE_MS: 1 }));

import { applyOrderPayment } from "@/lib/payment-apply";
import type { BankNews } from "@/lib/payment-notification";

const news = (over: Partial<BankNews> = {}): BankNews => ({
  providerOrderId: "WEB-1", paymentId: "p-1", amountKopecks: 1000, status: "CONFIRMED", providerStatus: "CONFIRMED",
  eventHash: "h", source: "WEBHOOK", ...over,
});
const attempt = (status: string) => ({
  id: "a-1", status, paymentId: "p-1", amountKopecks: 1000, refundedAmountKopecks: 0, rawEventHash: null,
  order: { id: "o-1", status: "PAYMENT_PENDING", wbCode: null },
});

/** Транзакция, где строка платежа меняется с нужной попытки. */
function tx(freeFrom = 1) {
  let run = 0;
  const outbox = jest.fn();
  const event = jest.fn().mockResolvedValue({ id: "e-1" });
  transaction.mockImplementation(async (work: (t: unknown) => Promise<unknown>) => {
    run += 1;
    const free = run >= freeFrom;
    return work({
      paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: free ? 1 : 0 }) },
      wbOrder: {
        findUnique: jest.fn().mockResolvedValue({ id: "o-1", status: "PAYMENT_PENDING", benefitsRevertedAt: null }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn(),
      },
      orderEvent: { create: event },
      outboxMessage: { create: outbox },
    });
  });
  return { outbox, event };
}

beforeEach(() => {
  jest.clearAllMocks();
  eventFind.mockResolvedValue(null);
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("AUTHORIZED после CONFIRMED: «OK» и ни одной записи", async () => {
  attemptFind.mockResolvedValue(attempt("CONFIRMED"));
  expect(await applyOrderPayment(news({ status: "AUTHORIZED", providerStatus: "AUTHORIZED" }))).toEqual({ status: 200, body: "OK" });
  expect(transaction).not.toHaveBeenCalled();
});

it("две записи столкнулись — перечитали и записали сами, банк видит «OK»", async () => {
  attemptFind.mockResolvedValue(attempt("INITIATED"));
  const { outbox } = tx(2);
  expect(await applyOrderPayment(news())).toMatchObject({ status: 200 });
  expect(attemptFind).toHaveBeenCalledTimes(2);
  expect(outbox).toHaveBeenCalledTimes(1);

  transaction.mockReset();
  transaction.mockRejectedValue(Object.assign(new Error("serialization"), { code: "P2034" }));
  expect(await applyOrderPayment(news())).toMatchObject({ status: 503 });
  expect(transaction).toHaveBeenCalledTimes(4);
});

it("чужая сумма и чужой платёж — конфликт, возврат раньше оплаты — «повторите»", async () => {
  attemptFind.mockResolvedValue(attempt("INITIATED"));
  expect(await applyOrderPayment(news({ amountKopecks: 999 }))).toEqual({ status: 409, body: "amount mismatch" });
  expect(await applyOrderPayment(news({ paymentId: "p-2" }))).toEqual({ status: 409, body: "payment id mismatch" });
  expect(await applyOrderPayment(news({ status: "REFUNDED", providerStatus: "REFUNDED" }))).toMatchObject({ status: 503 });
  expect(transaction).not.toHaveBeenCalled();
});

it("повтор уже записанного — «OK» без записи", async () => {
  attemptFind.mockResolvedValue(attempt("CONFIRMED"));
  eventFind.mockResolvedValue({ id: "e-0" });
  expect(await applyOrderPayment(news())).toMatchObject({ status: 200 });
  expect(eventFind.mock.calls[0][0].where.idempotencyKey).toBe("tbank:p-1:CONFIRMED:1000");
  expect(transaction).not.toHaveBeenCalled();
});
