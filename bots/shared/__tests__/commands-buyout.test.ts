/** Команды заказа: выкуп, отказ, оплата, перенос (28.12.2026). База в памяти, условия и откаты настоящие. */

const sent: { user: unknown; text: string }[] = [];
jest.mock("../client-screen", () => ({
  ...jest.requireActual("../client-screen"),
  sendClientScreen: jest.fn(async (user: { tgId?: string | null; vkId?: string | null }, screen: { text: string }) => {
    sent.push({ user, text: screen.text });
    return user.tgId ? "tg" : user.vkId ? "vk" : null;
  }),
}));

import { completeOrder, markOrderPart } from "../commands/buyout";
import { cancelUnpaidOrder, rejectOrder, tellOrderRejected } from "../commands/close";
import type { OrderAdmin } from "../commands/command";
import { confirmManualPayment } from "../commands/payment";
import { markOrderError, moveOrderTo, rebuyOrder, restoreOrder } from "../commands/place";
import { addOrder, memoryDb, type MemoryDb } from "../testing/memory-db";

const by: OrderAdmin = { role: "admin", name: "@boss", tgId: "7" };
const client = { role: "client", via: "tg", id: "1001" } as const;
const now = new Date("2026-12-28T09:00:00Z");
const UNPAID = { isDirectOrder: true, orderSource: "DIRECT", wbCode: "DIR-TEST0001", paidAt: null };

let mem: MemoryDb;
const order = () => mem.rows("wbOrder")[0];
const journal = () => mem.rows("orderEvent").filter((e) => e.type === "ORDER_STATUS_CHANGED").map((e) => e.payload);
const queued = () => mem.rows("wbSyncCursor").filter((r) => String(r.stream).startsWith("web-completed:"));
/** Набор 1000 + 500 на заказ 1500: две части, ни одна не куплена. */
const addParts = () => {
  mem.put("wbOrderGamepass", { id: "p1", orderId: "o1", gamepassId: "1110000", amount: 1000, position: 0, purchasedAt: null, chargedPrice: null });
  mem.put("wbOrderGamepass", { id: "p2", orderId: "o1", gamepassId: "2220000", amount: 500, position: 1, purchasedAt: null, chargedPrice: null });
};
const atRbxruby = () => mem.put("orderEvent", { orderId: "o1", type: "RBXRUBY_SUBMIT", idempotencyKey: "s1", payload: { extId: "x1" } });

beforeEach(() => { mem = memoryDb(); sent.length = 0; });

describe("«Выкуплено»", () => {
  it("закрывает заказ одной записью: деньги, журнал, сообщение в очереди, «поднять» снято", async () => {
    addOrder(mem, { priorityAt: now, priorityBy: "@boss" });
    expect(await completeOrder(mem.db, { orderId: "o1", by, now })).toMatchObject({ ok: true, completedAt: now });
    expect(order()).toMatchObject({ status: "COMPLETED", completedAt: now, adminId: "7", priorityAt: null, priorityBy: null });
    expect(journal()).toEqual([expect.objectContaining({ from: "PENDING", to: "COMPLETED", actor: "admin:@boss" })]);
    expect(queued()).toEqual([expect.objectContaining({ stream: "web-completed:o1", cursor: now.toISOString() })]);
  });

  it("неоплаченный прямой заказ не закрыть: кнопка в Telegram раньше закрывала", async () => {
    addOrder(mem, UNPAID);
    expect(await completeOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("не оплачен") });
    expect(order().status).toBe("PENDING");
  });

  it.each([
    ["заморожен", { heldAt: now, heldReason: "плохой отзыв" }, 409, "плохой отзыв"],
    ["уже выкуплен", { status: "COMPLETED" }, 400, "уже выкуплен"],
    ["отменён", { status: "REJECTED" }, 400, "отменён"],
    ["ждёт геймпасс", { status: "AWAITING_GAMEPASS" }, 400, "из очереди"],
  ])("%s — отказ словами", async (_, over, status, words) => {
    addOrder(mem, over);
    expect(await completeOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status, error: expect.stringContaining(words) });
    expect(queued()).toEqual([]);
  });

  it("пока заказ выкупает RBXRUBY, руками его не закрыть", async () => {
    addOrder(mem);
    atRbxruby();
    expect(await completeOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("RBXRUBY") });
    mem.put("orderEvent", { orderId: "o1", type: "RBXRUBY_RESULT", idempotencyKey: "rbxruby:result:x1", payload: {} });
    expect(await completeOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: true });
  });

  it("не узнали, у RBXRUBY ли заказ, — не закрываем и говорим именно это", async () => {
    addOrder(mem);
    const broken = new Proxy(mem.db, { get: (db, key) => (key === "orderEvent" ? { findFirst: async () => { throw new Error("база молчит"); } } : Reflect.get(db, key)) });
    expect(await completeOrder(broken, { orderId: "o1", by })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("Не удалось проверить") });
    expect(order().status).toBe("PENDING");
  });

  it("набор: все части отмечены, расход считается по ним, а не от номинала", async () => {
    addOrder(mem, { amount: 1500 });
    addParts();
    expect((await completeOrder(mem.db, { orderId: "o1", by, now })).ok).toBe(true);
    expect(mem.rows("wbOrderGamepass").map((part) => part.purchasedAt)).toEqual([now, now]);
    // 1000 на руки стоит 1429, 500 — 715: вместе 2144, а один пасс на 1500 стоил бы 2143.
    expect(journal()[0]).toMatchObject({ gross: 2144 });
  });

  it("два админа нажали разом: закрыл один, сообщение одно", async () => {
    addOrder(mem);
    const done = await Promise.all([completeOrder(mem.db, { orderId: "o1", by }), completeOrder(mem.db, { orderId: "o1", by: { role: "admin", name: "@second" } })]);
    expect(done.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(done.find((r) => !r.ok)).toMatchObject({ status: 409, error: expect.stringContaining("уже изменили") });
    expect(queued()).toHaveLength(1);
    expect(journal()).toHaveLength(1);
  });

  it("сообщение не встало в очередь — заказ не закрыт", async () => {
    addOrder(mem);
    mem.breakNext("wbSyncCursor");
    await expect(completeOrder(mem.db, { orderId: "o1", by })).rejects.toThrow("сорвалась");
    expect(order()).toMatchObject({ status: "PENDING", completedAt: null });
    expect(journal()).toEqual([]);
  });
});

describe("части набора", () => {
  beforeEach(() => { addOrder(mem, { amount: 1500 }); addParts(); });

  it("куплена первая — следующей покупают вторую, заказ открыт", async () => {
    expect(await markOrderPart(mem.db, { orderId: "o1", partId: "p1", purchased: true, by, now })).toMatchObject({ ok: true, allDone: false });
    expect(order()).toMatchObject({ status: "PENDING", gamepassId: "2220000", adminNote: expect.stringContaining("часть 1: GP 1110000 отмечена выкупленной (1429 R$") });
    expect(mem.rows("wbOrderGamepass")[0]).toMatchObject({ purchasedAt: now, chargedPrice: 1429 });
  });

  it("отметку можно снять, пока заказ не закрыт", async () => {
    await markOrderPart(mem.db, { orderId: "o1", partId: "p1", purchased: true, by });
    expect(await markOrderPart(mem.db, { orderId: "o1", partId: "p1", purchased: false, by })).toMatchObject({ ok: true });
    expect(mem.rows("wbOrderGamepass")[0]).toMatchObject({ purchasedAt: null, chargedPrice: null });
    expect(order().gamepassId).toBe("1110000");
    await completeOrder(mem.db, { orderId: "o1", by });
    expect(await markOrderPart(mem.db, { orderId: "o1", partId: "p1", purchased: false, by })).toMatchObject({ ok: false, status: 409 });
  });

  it("чужая часть — 404", async () => {
    expect(await markOrderPart(mem.db, { orderId: "o1", partId: "p9", purchased: true, by })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("отказ и отмена", () => {
  /** Прямой заказ, на который потратили 100 R$ бонуса и 50 ₽ скидки. */
  const withBenefits = (over = {}) => addOrder(mem, { ...UNPAID, status: "AWAITING_PAYMENT", bonusAppliedRobux: 100, discountAppliedKopecks: 5000, ...over });

  it("«Отклонить» возвращает бонус и скидку той же записью и только раз", async () => {
    withBenefits({ status: "PAYMENT_PENDING" });
    const closed = await rejectOrder(mem.db, { orderId: "o1", by, reason: " не пришёл перевод " });
    expect(closed).toMatchObject({ ok: true, reason: "не пришёл перевод", refund: { bonusRobux: 100, discountKopecks: 5000 } });
    expect(mem.rows("user")[0]).toMatchObject({ balance: 100, rubleDiscount: 50 });
    expect(await rejectOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status: 400, error: "Заказ уже отменён" });
    expect(mem.rows("bonusLedger")).toHaveLength(1);
  });

  it("бонус не вернулся — заказ не отменён", async () => {
    withBenefits();
    mem.breakNext("bonusLedger");
    await expect(rejectOrder(mem.db, { orderId: "o1", by })).rejects.toThrow("сорвалась");
    expect(order()).toMatchObject({ status: "AWAITING_PAYMENT", benefitsRevertedAt: null });
    expect(mem.rows("user")[0]).toMatchObject({ balance: 0, rubleDiscount: 0 });
  });

  it("по оплаченному заказу бонус не возвращается", async () => {
    withBenefits({ status: "PENDING", paidAt: now });
    expect(await rejectOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: true, refund: { bonusRobux: 0, discountKopecks: 0 } });
    expect(mem.rows("user")[0]).toMatchObject({ balance: 0 });
  });

  it("заказ у RBXRUBY не отклонить: робуксы уже могли уйти", async () => {
    addOrder(mem);
    atRbxruby();
    expect(await rejectOrder(mem.db, { orderId: "o1", by, reason: "передумал" })).toMatchObject({ ok: false, status: 409 });
    expect(order().status).toBe("PENDING");
  });

  it.each([[""], [null], ["  "], ["не указана"]])("причина %p — это «без причины»", async (reason) => {
    addOrder(mem);
    expect(await rejectOrder(mem.db, { orderId: "o1", by, reason })).toMatchObject({ ok: true, reason: null });
    expect(order().rejectionReason).toBeNull();
  });

  it.each([["выкуплено", "отклонить"], ["отклонить", "выкуплено"]])("«%s» и «%s» разом: сработало одно", async (first) => {
    addOrder(mem);
    const run = { выкуплено: () => completeOrder(mem.db, { orderId: "o1", by }), отклонить: () => rejectOrder(mem.db, { orderId: "o1", by }) };
    const names = first === "выкуплено" ? (["выкуплено", "отклонить"] as const) : (["отклонить", "выкуплено"] as const);
    const done = await Promise.all(names.map((name) => run[name]()));
    const won = names.filter((_, i) => done[i].ok);
    expect(won).toHaveLength(1);
    expect(order().status).toBe(won[0] === "выкуплено" ? "COMPLETED" : "REJECTED");
    expect(queued()).toHaveLength(won[0] === "выкуплено" ? 1 : 0);
  });

  it("покупатель отменяет свой неоплаченный заказ и получает бонус обратно", async () => {
    withBenefits();
    expect(await cancelUnpaidOrder(mem.db, { orderId: "o1", by: client })).toMatchObject({ ok: true, refund: { bonusRobux: 100, discountKopecks: 5000 } });
    expect(order()).toMatchObject({ status: "REJECTED", rejectionReason: "Отменён покупателем" });
    expect(journal()).toEqual([expect.objectContaining({ actor: "client:tg" })]);
  });

  it.each([
    ["чужой заказ", { via: "tg", id: "9999" }, {}, 403],
    ["тот же номер, но во ВКонтакте", { via: "vk", id: "1001" }, {}, 403],
    ["чек уже прислан", { via: "tg", id: "1001" }, { status: "PAYMENT_PENDING" }, 409],
    ["деньги пришли", { via: "tg", id: "1001" }, { paidAt: now }, 409],
    ["заказ уже в очереди", { via: "tg", id: "1001" }, { status: "PENDING", paidAt: now }, 409],
  ] as const)("%s — покупатель не отменит", async (_, who, over, status) => {
    withBenefits(over);
    const before = order().status;
    expect(await cancelUnpaidOrder(mem.db, { orderId: "o1", by: { role: "client", ...who } })).toMatchObject({ ok: false, status });
    expect(order().status).toBe(before);
  });

  it("слова клиенту: оплаченному «поправьте заказ», неоплаченному прямому «закрыт»", async () => {
    addOrder(mem);
    const wb = await rejectOrder(mem.db, { orderId: "o1", by, reason: "нет цены" });
    if (!wb.ok) throw new Error(wb.error);
    expect(await tellOrderRejected(mem.db, wb)).toBe("tg");
    expect(sent[0].text).toContain("нужно кое-что поправить");
    expect(sent[0].text).toContain("нет цены");

    mem = memoryDb();
    withBenefits();
    const direct = await rejectOrder(mem.db, { orderId: "o1", by });
    if (!direct.ok) throw new Error(direct.error);
    await tellOrderRejected(mem.db, direct);
    expect(sent[1].text).not.toContain("поправить");
  });
});

describe("«Оплата принята»", () => {
  const paying = (over = {}, provider = "MANUAL_TRANSFER") => {
    addOrder(mem, { ...UNPAID, status: "PAYMENT_PENDING", pendingAt: null, ...over });
    mem.put("paymentAttempt", { id: "a1", orderId: "o1", provider, status: "INITIATED" });
  };

  it("геймпасс есть — заказ в очереди, покупателю напишет очередь платежей", async () => {
    paying();
    expect(await confirmManualPayment(mem.db, { orderId: "o1", by, now })).toMatchObject({ ok: true, needsPass: false });
    expect(order()).toMatchObject({ status: "PENDING", paidAt: now, pendingAt: now });
    expect(mem.rows("paymentAttempt")[0]).toMatchObject({ status: "CONFIRMED", finalizedAt: now });
    expect(mem.rows("outboxMessage")).toEqual([expect.objectContaining({ topic: "payment.confirmed" })]);
  });

  it("геймпасса нет — ждём его, говорит об этом бот", async () => {
    paying({ gamepassUrl: null });
    expect(await confirmManualPayment(mem.db, { orderId: "o1", by, now })).toMatchObject({ ok: true, needsPass: true });
    expect(order()).toMatchObject({ status: "AWAITING_GAMEPASS", paidAt: now });
    expect(mem.rows("outboxMessage")).toEqual([]);
  });

  it("два нажатия — одна оплата", async () => {
    paying();
    const done = await Promise.all([confirmManualPayment(mem.db, { orderId: "o1", by }), confirmManualPayment(mem.db, { orderId: "o1", by })]);
    expect(done.filter((r) => r.ok)).toHaveLength(1);
    expect(mem.rows("outboxMessage")).toHaveLength(1);
  });

  it("оплату картой подтверждает банк, а не кнопка", async () => {
    paying({}, "TBANK");
    expect(await confirmManualPayment(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("Эквайринг") });
    expect(order().status).toBe("PAYMENT_PENDING");
  });
});

describe("ошибка, возврат и перенос", () => {
  it("«Ошибка» и обратно к выкупу: геймпасс на месте", async () => {
    addOrder(mem);
    expect(await markOrderError(mem.db, { orderId: "o1", by })).toEqual({ ok: true });
    expect(await restoreOrder(mem.db, { orderId: "o1", by, now })).toEqual({ ok: true });
    expect(order()).toMatchObject({ status: "PENDING", gamepassId: "1110000", pendingAt: now });
  });

  it("«Не дошло»: заказ первый в очереди, части снова не куплены", async () => {
    addOrder(mem, { amount: 1500, status: "COMPLETED", completedAt: now });
    addParts();
    await mem.db.wbOrderGamepass.updateMany({ data: { purchasedAt: now } });
    expect(await rebuyOrder(mem.db, { orderId: "o1", by, reason: "робуксы не пришли", now })).toMatchObject({ ok: true, rebuyReason: "робуксы не пришли" });
    expect(order()).toMatchObject({ status: "PENDING", priorityAt: now, completedAt: null });
    expect(mem.rows("wbOrderGamepass").map((part) => part.purchasedAt)).toEqual([null, null]);
  });

  it("без заметки переноса нет", async () => {
    addOrder(mem);
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "DONE", note: " " })).toMatchObject({ ok: false, status: 400 });
  });

  it("«Готово» закрывает по правилам выкупа, но клиенту не пишет", async () => {
    addOrder(mem, { amount: 1500 });
    addParts();
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "DONE", note: "выкупил вчера", now })).toEqual({ ok: true });
    expect(order()).toMatchObject({ status: "COMPLETED", adminNote: expect.stringContaining("выкупил вчера") });
    expect(mem.rows("wbOrderGamepass").map((part) => part.purchasedAt)).toEqual([now, now]);
    expect(queued()).toEqual([]);
  });

  it("«Отменены» возвращает бонус: раньше перенос его терял", async () => {
    addOrder(mem, { ...UNPAID, status: "AWAITING_PAYMENT", bonusAppliedRobux: 100 });
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "REJECTED", note: "передумал" })).toEqual({ ok: true });
    expect(mem.rows("user")[0]).toMatchObject({ balance: 100 });
  });

  it("«Прямой выкуп» отмечает оплату: иначе заказ с карты запирался как неоплаченный", async () => {
    addOrder(mem);
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "DIRECT", note: "оплатил нам", now })).toEqual({ ok: true });
    expect(order()).toMatchObject({ isDirectOrder: true, orderSource: "DIRECT", paidAt: now });
    expect(await completeOrder(mem.db, { orderId: "o1", by })).toMatchObject({ ok: true });
  });

  it("неоплаченный прямой к выкупу не перенести", async () => {
    addOrder(mem, { ...UNPAID, status: "AWAITING_PAYMENT" });
    for (const target of ["BUYOUT", "DIRECT", "DONE"]) {
      expect(await moveOrderTo(mem.db, { orderId: "o1", by, target, note: "ок" })).toMatchObject({ ok: false, status: 409 });
    }
  });

  it("незнакомый раздел — отказ, даже если имя есть у любого объекта", async () => {
    addOrder(mem);
    for (const target of ["SOMEWHERE", "toString", undefined]) {
      expect(await moveOrderTo(mem.db, { orderId: "o1", by, target, note: "ок" })).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("❄️ замороженный заказ не двигают, но «Избранное» ставят и ему", async () => {
    addOrder(mem, { heldAt: now, heldReason: "спор" });
    for (const run of [markOrderError, restoreOrder]) expect(await run(mem.db, { orderId: "o1", by })).toMatchObject({ ok: false, status: 409 });
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "NEW", note: "ок" })).toMatchObject({ ok: false, status: 409 });
    expect(await moveOrderTo(mem.db, { orderId: "o1", by, target: "FAVORITES", note: "проследить" })).toEqual({ ok: true });
    expect(order()).toMatchObject({ isFavorite: true, status: "PENDING" });
  });
});
