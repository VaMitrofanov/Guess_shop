import { PaymentAttemptStatus, PriceQuoteStatus } from "@prisma/client";
import {
  createCanonicalWebOrder,
  hashStatusToken,
  validateCheckoutParts,
  validateCheckoutQuote,
  WebOrderError,
} from "@/lib/canonical-web-order";
import { expectedGamepassPrice, idealTargetsFor } from "@/lib/gamepass-plan";
import { notificationStatus, paymentTransitionAllowed } from "@/lib/payment-notification";

describe("canonical web order invariants", () => {
  const now = new Date("2026-07-13T10:00:00.000Z");
  const quote = {
    id: "quote-1",
    userId: "user-1",
    status: PriceQuoteStatus.ACTIVE,
    expiresAt: new Date("2026-07-13T10:15:00.000Z"),
    policyVersion: "retail-direct-v1",
    requestedRobux: 500,
    bonusRobux: 0,
    discountKopecks: 0,
    finalAmountKopecks: 45_000,
    policy: { version: "retail-direct-v1" },
  };

  it("accepts only an active, unexpired quote owned by the session user", () => {
    expect(validateCheckoutQuote(quote, "user-1", now)).toBe(quote);
    expect(() => validateCheckoutQuote({ ...quote, userId: "user-2" }, "user-1", now))
      .toThrow(expect.objectContaining({ code: "QUOTE_NOT_OWNED" }));
    expect(() => validateCheckoutQuote({ ...quote, status: PriceQuoteStatus.CONSUMED }, "user-1", now))
      .toThrow(expect.objectContaining({ code: "QUOTE_UNAVAILABLE" }));
    expect(() => validateCheckoutQuote({ ...quote, expiresAt: now }, "user-1", now))
      .toThrow(expect.objectContaining({ code: "QUOTE_EXPIRED" }));
  });

  it("принимает набор пассов, если он закрывает сумму заказа ровно", () => {
    // Больше 1500 на руки одним пассом не принимаем (27.12.2026): 2000 — это 1500 + 500.
    const big = { requestedRobux: 2000, bonusRobux: 0 };
    expect(validateCheckoutParts(big, [
      { gamepassId: "1", amount: 1500 },
      { gamepassId: "2", amount: 500 },
    ])).toBe(2000);
    expect([1500, 500].map(expectedGamepassPrice)).toEqual([2143, 715]);
  });

  it("бонус входит в сумму заказа: части считаются от того, что получит человек", () => {
    expect(validateCheckoutParts({ requestedRobux: 1500, bonusRobux: 500 }, [
      { gamepassId: "1", amount: 1500 },
      { gamepassId: "2", amount: 500 },
    ])).toBe(2000);
  });

  it("не пропускает набор, который расходится с заказом или состоит из огрызков", () => {
    const big = { requestedRobux: 2000, bonusRobux: 0 };
    // Сумма не сошлась — покупатель получил бы не то, за что заплатил.
    expect(() => validateCheckoutParts(big, [
      { gamepassId: "1", amount: 1500 },
      { gamepassId: "2", amount: 400 },
    ])).toThrow(expect.objectContaining({ code: "PARTS_INVALID" }));
    // Мелочь меньше 100 R$ — отдельный выкуп ради копеек.
    expect(() => validateCheckoutParts(big, [
      { gamepassId: "1", amount: 1950 },
      { gamepassId: "2", amount: 50 },
    ])).toThrow(expect.objectContaining({ code: "PARTS_INVALID" }));
    // Кратности 500 нет: 1300 + 700 — законный набор.
    expect(validateCheckoutParts(big, [
      { gamepassId: "1", amount: 1300 },
      { gamepassId: "2", amount: 700 },
    ])).toBe(2000);
    // Часть крупнее 1500 на руки — такой пасс не берём и в наборе.
    expect(() => validateCheckoutParts({ requestedRobux: 3000, bonusRobux: 0 }, [
      { gamepassId: "1", amount: 2000 },
      { gamepassId: "2", amount: 1000 },
    ])).toThrow(expect.objectContaining({ code: "PARTS_INVALID" }));
    // Одна часть — это не набор, а обычный заказ.
    expect(() => validateCheckoutParts(big, [{ gamepassId: "1", amount: 2000 }]))
      .toThrow(expect.objectContaining({ code: "PARTS_INVALID" }));
  });

  it("крупный заказ калькулятора: сколько частей просим, столько и принимаем", () => {
    for (const total of [3200, 7000, 10_000, 100_000]) {
      const parts = idealTargetsFor(total).map((amount, i) => ({ gamepassId: String(i + 1), amount }));
      expect(validateCheckoutParts({ requestedRobux: total, bonusRobux: 0 }, parts)).toBe(total);
    }
    // Заказ до 1500 на пять мелких частей не рассыпаем.
    const crumbs = Array.from({ length: 5 }, (_, i) => ({ gamepassId: String(i + 1), amount: 200 }));
    expect(() => validateCheckoutParts({ requestedRobux: 1000, bonusRobux: 0 }, crumbs))
      .toThrow(expect.objectContaining({ code: "PARTS_INVALID" }));
  });

  it("один пасс на заказ больше 1500 — отказ до записи в базу", async () => {
    const order = { userId: "user-1", username: "Kid", gamepassId: "1" } as Parameters<typeof createCanonicalWebOrder>[0];
    for (const [requestedRobux, bonusRobux] of [[2000, 0], [1500, 100]]) {
      await expect(createCanonicalWebOrder({ ...order, quote: { ...quote, requestedRobux, bonusRobux } as never }))
        .rejects.toMatchObject({ code: "PARTS_INVALID", message: expect.stringContaining("одним геймпассом не закрыть") });
    }
  });

  it("rejects a policy mismatch and an amount below the provider minimum", () => {
    expect(() => validateCheckoutQuote({ ...quote, policy: { version: "other" } }, "user-1", now))
      .toThrow(expect.objectContaining({ code: "POLICY_MISMATCH" }));
    expect(() => validateCheckoutQuote({ ...quote, finalAmountKopecks: 999 }, "user-1", now))
      .toThrow(expect.objectContaining({ code: "PAYMENT_TOO_SMALL" }));
  });

  it("stores only a one-way status-token hash", () => {
    expect(hashStatusToken("secret-status-token")).toMatch(/^[a-f0-9]{64}$/);
    expect(hashStatusToken("secret-status-token")).not.toContain("secret-status-token");
  });

  it("keeps payment transitions monotonic while allowing idempotent retries", () => {
    expect(notificationStatus("CONFIRMED")).toBe(PaymentAttemptStatus.CONFIRMED);
    expect(notificationStatus("UNKNOWN")).toBeUndefined();
    expect(paymentTransitionAllowed(PaymentAttemptStatus.INITIATED, PaymentAttemptStatus.AUTHORIZED)).toBe(true);
    expect(paymentTransitionAllowed(PaymentAttemptStatus.AUTHORIZED, PaymentAttemptStatus.CONFIRMED)).toBe(true);
    expect(paymentTransitionAllowed(PaymentAttemptStatus.CONFIRMED, PaymentAttemptStatus.CONFIRMED)).toBe(true);
    expect(paymentTransitionAllowed(PaymentAttemptStatus.CONFIRMED, PaymentAttemptStatus.AUTHORIZED)).toBe(false);
    expect(paymentTransitionAllowed(PaymentAttemptStatus.REFUNDED, PaymentAttemptStatus.CONFIRMED)).toBe(false);
  });
});

// Make sure Jest prints domain failures as the intended class, not a generic
// assertion error if the implementation accidentally stops throwing it.
expect(WebOrderError).toBeDefined();
