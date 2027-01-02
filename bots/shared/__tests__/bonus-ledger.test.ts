/**
 * Бонусный баланс: журнал, возврат по неоплаченному заказу, поздняя оплата, сгорание
 * (риск №25 в docs/ops/security.md). До 28.12.2026 возврат жил двумя копиями, и по
 * повторно оплаченному заказу второй возврат в боте не проходил.
 */
import { memoryDb, addOrder, type MemoryDb } from "../testing/memory-db";

const mockHolder: { mem?: MemoryDb } = {};
jest.mock("../db", () => ({ get db() { return mockHolder.mem!.db; } }));

import { applyBonusDeltaTx, reserveLatePaymentBenefitsTx, revertOrderBenefits, type LatePaymentOrder } from "../bonus-ledger";
import { expireReviewBonus } from "../order-benefits";

let mem: MemoryDb;
beforeEach(() => { mem = mockHolder.mem = memoryDb(); });
const user = () => mem.rows("user")[0];
const ledger = () => mem.rows("bonusLedger");
const order = () => mem.rows("wbOrder")[0];
const addUser = (over = {}) => mem.put("user", { id: "u1", balance: 0, rubleDiscount: 0, ...over });

describe("журнал бонусов", () => {
  const spend = (balance: number, key = "k1") => {
    if (!mem.rows("user").length) addUser({ balance });
    return applyBonusDeltaTx(mem.db, { userId: "u1", deltaRobux: -100, reason: "X", idempotencyKey: key });
  };

  it("каждое движение оставляет строку с остатком", async () => {
    expect(await spend(300)).toEqual({ applied: true, balanceAfter: 200 });
    expect(user().balance).toBe(200);
    expect(ledger()).toEqual([expect.objectContaining({ deltaRobux: -100, balanceAfter: 200 })]);
  });

  it("повтор с тем же ключом ничего не меняет", async () => {
    await spend(300);
    expect(await spend(300)).toEqual({ applied: false, reason: "duplicate" });
    expect(user().balance).toBe(200);
    expect(ledger()).toHaveLength(1);
  });

  it("в минус не уходит", async () => {
    expect(await spend(50)).toEqual({ applied: false, reason: "insufficient" });
    expect(user().balance).toBe(50);
    expect(ledger()).toHaveLength(0);
  });

  it("нулевое движение — ошибка вызывающего", async () => {
    await expect(applyBonusDeltaTx(mem.db, { userId: "u1", deltaRobux: 0, reason: "X", idempotencyKey: "k" })).rejects.toThrow("non-zero");
  });
});

describe("возврат по неоплаченному заказу", () => {
  const unpaid = (over = {}) => addOrder(mem, { orderSource: "DIRECT", status: "AWAITING_PAYMENT", bonusAppliedRobux: 100, discountAppliedKopecks: 6000, ...over });

  it("бонус и скидка вернулись, заказ отмечен, в истории запись", async () => {
    unpaid();
    expect(await revertOrderBenefits(mem.db, "o1", "CANCELLED_BY_CUSTOMER")).toEqual({ reverted: true, bonusRobux: 100, discountKopecks: 6000 });
    expect(user()).toMatchObject({ balance: 100, rubleDiscount: 60 });
    expect(order().benefitsRevertedAt).toBeInstanceOf(Date);
    expect(ledger()).toEqual([expect.objectContaining({ deltaRobux: 100, reason: "DIRECT_ORDER_REDEMPTION_REVERSED" })]);
    expect(mem.rows("orderEvent")).toEqual([expect.objectContaining({ type: "BENEFITS_REVERTED" })]);
  });

  it("крон и отказ банка разом: вернул один", async () => {
    unpaid({ orderSource: "SITE" });
    const done = await Promise.all([revertOrderBenefits(mem.db, "o1", "ABANDONED"), revertOrderBenefits(mem.db, "o1", "BANK_REJECTED")]);
    expect(done.map((r) => r.reverted).sort()).toEqual([false, true]);
    expect(user().balance).toBe(100);
    expect(ledger()).toHaveLength(1);
  });

  it("повторно оплатил и снова отменил — возвращаем второй раз", async () => {
    unpaid();
    await revertOrderBenefits(mem.db, "o1", "BANK_REJECTED");
    // Повторная оплата снова забрала бонус и сняла отметку: `payment-init-retry.ts`.
    await mem.db.user.update({ where: { id: "u1" }, data: { balance: 0, rubleDiscount: 0 } });
    await mem.db.wbOrder.update({ where: { id: "o1" }, data: { benefitsRevertedAt: null, benefitsRevision: 1 } });
    expect(await revertOrderBenefits(mem.db, "o1", "CANCELLED_BY_CUSTOMER")).toMatchObject({ reverted: true, bonusRobux: 100 });
    expect(user()).toMatchObject({ balance: 100, rubleDiscount: 60 });
    expect(ledger()).toHaveLength(2);
  });

  it.each([
    ["оплачен", { paidAt: new Date() }, "paid"],
    ["уже в очереди выкупа", { status: "PENDING" }, "paid"],
  ])("заказ %s — возвращать нечего", async (_, over, reason) => {
    unpaid(over);
    expect(await revertOrderBenefits(mem.db, "o1", "ABANDONED")).toMatchObject({ reverted: false, reason });
    expect(user()).toMatchObject({ balance: 0 });
  });

  it("без бонуса и скидки заказ просто отмечен: крон не перебирает его по кругу", async () => {
    unpaid({ bonusAppliedRobux: 0, discountAppliedKopecks: 0 });
    expect(await revertOrderBenefits(mem.db, "o1", "ABANDONED")).toMatchObject({ reverted: false, reason: "nothing_to_revert" });
    expect(order().benefitsRevertedAt).toBeInstanceOf(Date);
  });
});

describe("оплата пришла после отмены", () => {
  const late: LatePaymentOrder = {
    id: "o1", userId: "u1", priceQuoteId: "q1", publicOrderId: "RB-1", orderSource: "SITE",
    bonusAppliedRobux: 100, discountAppliedKopecks: 2_500, benefitsRevertedAt: new Date("2026-08-09T10:00:00Z"), benefitsRevision: 0,
  };

  it("вернувшиеся бонус и скидка списаны снова, вместе", async () => {
    addUser({ balance: 350, rubleDiscount: 25 });
    expect(await reserveLatePaymentBenefitsTx(mem.db, late, "a1")).toEqual({ reserved: true, revision: 1 });
    expect(user()).toMatchObject({ balance: 250, rubleDiscount: 0 });
    expect(ledger()).toEqual([expect.objectContaining({ deltaRobux: -100, balanceAfter: 250, reason: "WEB_ORDER_REDEMPTION", idempotencyKey: "web-order-bonus-late-payment:a1" })]);
  });

  it("скидку уже потратил — не списываем ничего, заказ идёт человеку", async () => {
    addUser({ balance: 350, rubleDiscount: 0 });
    expect(await reserveLatePaymentBenefitsTx(mem.db, late, "a1")).toMatchObject({ reserved: false });
    expect(user()).toMatchObject({ balance: 350 });
    expect(ledger()).toHaveLength(0);
  });

  it("бонус не возвращали — клиента не трогаем", async () => {
    addUser({ balance: 350 });
    expect(await reserveLatePaymentBenefitsTx(mem.db, { ...late, benefitsRevertedAt: null }, "a1")).toEqual({ reserved: true, revision: 0 });
    expect(user()).toMatchObject({ balance: 350 });
  });
});

describe("бонус за отзыв сгорел (27.12.2026)", () => {
  const granted = new Date("2026-11-20T10:00:00Z");

  it("баланс и журнал сходятся, отметка снята", async () => {
    addUser({ balance: 250, reviewBonusGrantedAt: granted, reviewReminderLevel: 4 });
    expect(await expireReviewBonus("u1", granted, 100)).toBe(100);
    expect(user()).toMatchObject({ balance: 150, reviewBonusGrantedAt: null, reviewReminderLevel: 0 });
    expect(ledger()).toEqual([expect.objectContaining({ deltaRobux: -100, balanceAfter: 150, reason: "REVIEW_BONUS_EXPIRED" })]);
  });

  it("уже потратил — журнал пуст, сгорел ноль (и клиенту не пишем)", async () => {
    addUser({ reviewBonusGrantedAt: granted });
    expect(await expireReviewBonus("u1", granted, 100)).toBe(0);
    expect(user().reviewBonusGrantedAt).toBeNull();
    expect(ledger()).toHaveLength(0);
  });

  it("два прохода сразу — списываем один раз", async () => {
    addUser({ balance: 200, reviewBonusGrantedAt: granted });
    const burned = await Promise.all([expireReviewBonus("u1", granted, 100), expireReviewBonus("u1", granted, 100)]);
    expect(burned.sort()).toEqual([0, 100]);
    expect(user().balance).toBe(100);
  });
});
