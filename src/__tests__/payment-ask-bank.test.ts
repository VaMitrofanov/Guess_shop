/** Вопрос банку вместо ожидания уведомления: редко, тем же путём записи, без закрытия живой формы. */
const state = jest.fn();
const applyOrder = jest.fn();
const applyCode = jest.fn();
const findMany = jest.fn();
jest.mock("@/lib/prisma", () => ({ prisma: { codePayment: { findMany: (...a: unknown[]) => findMany(...a) } } }));
jest.mock("@/lib/payment-apply", () => ({ applyOrderPayment: (...a: unknown[]) => applyOrder(...a) }));
jest.mock("@/lib/codes/webhook", () => ({ CODE_PROVIDER_ORDER_PREFIX: "CODE-", applyCodePayment: (...a: unknown[]) => applyCode(...a) }));
jest.mock("../../bots/shared/tbank-payment", () => ({
  ...jest.requireActual("../../bots/shared/tbank-payment"),
  getTbankPaymentState: (...a: unknown[]) => state(...a),
}));

import { askAboutSilentCodePayments, askBank } from "@/lib/payment-ask-bank";

const NOW = Date.parse("2026-12-27T10:00:00Z");
let n = 0;
const payment = (over: Record<string, unknown> = {}) => {
  n += 1;
  return {
    providerOrderId: `CODE-${n}`, paymentId: `p-${n}`, amountKopecks: 1000, status: "INITIATED" as const,
    createdAt: new Date(NOW - 60_000), ...over,
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  applyCode.mockResolvedValue({ status: 200, body: "OK" });
  applyOrder.mockResolvedValue({ status: 200, body: "OK" });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

it("оплата подтверждена — пишем тем же путём, что и уведомление банка", async () => {
  state.mockResolvedValue({ status: "CONFIRMED" });
  const code = payment();
  expect(await askBank([code], { now: NOW })).toBe(true);
  expect(applyCode).toHaveBeenCalledWith(expect.objectContaining({
    providerOrderId: code.providerOrderId, paymentId: code.paymentId, status: "CONFIRMED", providerStatus: "CONFIRMED", source: "GET_STATE",
  }));
  const pass = payment({ providerOrderId: "WEB-1" });
  await askBank([pass], { now: NOW });
  expect(applyOrder).toHaveBeenCalledTimes(1);
});

it("о платеже минутной давности — не чаще раза в 10 секунд, о суточном — раз в 2,5 часа", async () => {
  state.mockResolvedValue({ status: "FORM_SHOWED" });
  const fresh = payment();
  await askBank([fresh], { now: NOW });
  await askBank([fresh], { now: NOW + 5_000 });
  expect(state).toHaveBeenCalledTimes(1);
  await askBank([fresh], { now: NOW + 11_000 });
  expect(state).toHaveBeenCalledTimes(2);

  const old = payment({ createdAt: new Date(NOW - 24 * 3600_000) });
  await askBank([old], { now: NOW });
  await askBank([old], { now: NOW + 3600_000 });
  expect(state).toHaveBeenCalledTimes(3);
});

it("закрытые платежи и платежи без номера не спрашиваем", async () => {
  await askBank([payment({ status: "CONFIRMED" }), payment({ status: "REJECTED" }), payment({ paymentId: null })], { now: NOW });
  expect(state).not.toHaveBeenCalled();
});

it("карту отклонили, но форма открыта — платёж не закрываем", async () => {
  state.mockResolvedValue({ status: "AUTH_FAIL" });
  expect(await askBank([payment()], { now: NOW })).toBe(false);
  expect(applyCode).not.toHaveBeenCalled();
  state.mockResolvedValue({ status: "DEADLINE_EXPIRED" });
  expect(await askBank([payment()], { now: NOW })).toBe(true);
  expect(applyCode).toHaveBeenCalledWith(expect.objectContaining({ status: "REJECTED", providerStatus: "DEADLINE_EXPIRED" }));
});

it("банк не отвечает — остальных в этот раз не ждём", async () => {
  state.mockRejectedValue(new Error("timeout"));
  expect(await askBank([payment(), payment(), payment()], { now: NOW })).toBe(false);
  expect(state).toHaveBeenCalledTimes(1);
});

it("старые платежи за коды — не больше десяти вопросов за проход", async () => {
  state.mockResolvedValue({ status: "FORM_SHOWED" });
  findMany.mockResolvedValue(Array.from({ length: 30 }, () => payment({ createdAt: new Date(NOW - 3600_000) })));
  await askAboutSilentCodePayments(new Date(NOW));
  expect(state).toHaveBeenCalledTimes(10);
  await askAboutSilentCodePayments(new Date(NOW + 60_000));
  expect(state).toHaveBeenCalledTimes(20);
});
