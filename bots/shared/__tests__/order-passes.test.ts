/** Пассы на заказ: пишем только в тот заказ, каким он был в начале действия (27.12.2026). */
import { liveOrdersOnPasses, passRows, putPassesOnOrder } from "../flows/order-passes";

function fakeDb(over: { moved?: number; bought?: number } = {}) {
  const tx = {
    wbOrder: { updateMany: jest.fn().mockResolvedValue({ count: over.moved ?? 1 }) },
    orderEvent: { create: jest.fn().mockResolvedValue({}) },
    wbOrderGamepass: {
      count: jest.fn().mockResolvedValue(over.bought ?? 0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  return { tx, $transaction: jest.fn((run: (t: typeof tx) => Promise<unknown>) => run(tx)) };
}
const order = { id: "o1", status: "AWAITING_GAMEPASS", gamepassUrl: null, pendingAt: null };
const now = new Date("2026-12-27T10:00:00Z");

it("один пасс: заказ в очередь с журналом, старые части убраны", async () => {
  const db = fakeDb();
  expect(await putPassesOnOrder(db, { order, passes: [{ gamepassId: 111, amount: 1000 }], actor: "bot:key", data: { adminNote: "n" }, now })).toBe(true);
  expect(db.tx.wbOrder.updateMany).toHaveBeenCalledWith({
    where: { id: "o1", status: "AWAITING_GAMEPASS", gamepassUrl: null },
    data: expect.objectContaining({ status: "PENDING", gamepassUrl: "https://www.roblox.com/game-pass/111", adminNote: "n", pendingAt: now }),
  });
  expect(db.tx.orderEvent.create.mock.calls[0][0].data).toMatchObject({ type: "ORDER_STATUS_CHANGED", payload: { to: "PENDING", actor: "bot:key" } });
  // Был набор 500 + 500, стал один пасс: оставшиеся части увели бы выкуп на старые пассы.
  expect(db.tx.wbOrderGamepass.deleteMany).toHaveBeenCalledTimes(1);
  expect(db.tx.wbOrderGamepass.createMany).not.toHaveBeenCalled();
});

it("набор: части по порядку, место в очереди прежнее", async () => {
  const db = fakeDb();
  const queued = new Date("2026-12-20T10:00:00Z");
  await putPassesOnOrder(db, {
    order: { ...order, status: "PENDING", pendingAt: queued, gamepassUrl: "u" }, actor: "admin:A", now,
    passes: [{ gamepassId: "1", amount: 1000 }, { gamepassId: "2", amount: 200 }],
  });
  expect(db.tx.wbOrder.updateMany.mock.calls[0][0].data.pendingAt).toBe(queued);
  expect(db.tx.wbOrderGamepass.createMany.mock.calls[0][0].data).toEqual([
    { orderId: "o1", gamepassId: "1", gamepassUrl: "https://www.roblox.com/game-pass/1", amount: 1000, position: 0 },
    { orderId: "o1", gamepassId: "2", gamepassUrl: "https://www.roblox.com/game-pass/2", amount: 200, position: 1 },
  ]);
});

it("заказ выкупили, пока создавали пассы, — ничего не пишем", async () => {
  const db = fakeDb({ moved: 0 });
  expect(await putPassesOnOrder(db, { order, passes: [{ gamepassId: 1, amount: 1 }], actor: "bot:key" })).toBe(false);
  expect(db.tx.orderEvent.create).not.toHaveBeenCalled();
  expect(db.tx.wbOrderGamepass.deleteMany).not.toHaveBeenCalled();
});

it("часть уже куплена — транзакция откатывается, набор не трогаем", async () => {
  const db = fakeDb({ bought: 1 });
  expect(await putPassesOnOrder(db, { order, passes: [{ gamepassId: 1, amount: 1 }], actor: "admin:A" })).toBe(false);
  expect(db.tx.wbOrderGamepass.deleteMany).not.toHaveBeenCalled();
});

it("неполный набор: пасс в заказ, статус прежний", async () => {
  const db = fakeDb();
  expect(await putPassesOnOrder(db, { order, partial: true, passes: [{ gamepassId: 1, amount: 1000 }], actor: "bot:key" })).toBe(true);
  expect(db.tx.wbOrder.updateMany.mock.calls[0][0].data).toEqual({ gamepassUrl: "https://www.roblox.com/game-pass/1" });
  expect(db.tx.orderEvent.create).not.toHaveBeenCalled();
});

describe("занят ли пасс живым заказом", () => {
  const db = (single: object[] = [], parts: object[] = []) => ({
    wbOrder: { findMany: jest.fn().mockResolvedValue(single) },
    wbOrderGamepass: { findMany: jest.fn().mockResolvedValue(parts) },
  });

  it("находит пасс и на заказе целиком, и частью чужого набора", async () => {
    const busy = await liveOrdersOnPasses(db(
      [{ gamepassId: "1", wbCode: "AAA1111", status: "PENDING" }],
      [{ gamepassId: "2", order: { wbCode: "BBB2222", status: "ERROR" } }],
    ), ["1", "2", "3"]);
    expect(Object.fromEntries(busy)).toEqual({ "1": { wbCode: "AAA1111", status: "PENDING" }, "2": { wbCode: "BBB2222", status: "ERROR" } });
  });

  it("свой заказ и купленные части не считаются; закрытые и тестовые заказы — тоже", async () => {
    const d = db();
    await liveOrdersOnPasses(d, ["1"], "mine");
    const live = { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"] };
    expect(d.wbOrder.findMany.mock.calls[0][0].where).toEqual({ gamepassId: { in: ["1"] }, status: live, isTest: false, id: { not: "mine" } });
    expect(d.wbOrderGamepass.findMany.mock.calls[0][0].where).toEqual({
      gamepassId: { in: ["1"] }, purchasedAt: null, orderId: { not: "mine" }, order: { status: live, isTest: false },
    });
  });

  it("спрашивать не о чем — в базу не ходим", async () => {
    const d = db();
    expect((await liveOrdersOnPasses(d, [])).size).toBe(0);
    expect(d.wbOrder.findMany).not.toHaveBeenCalled();
  });
});

it("строки набора — по порядку выкупа, один пасс дважды — две строки", () => {
  expect(passRows("o1", [{ gamepassId: 7, amount: 1000 }, { gamepassId: "7", amount: 1000 }])).toEqual([
    { orderId: "o1", gamepassId: "7", gamepassUrl: "https://www.roblox.com/game-pass/7", amount: 1000, position: 0 },
    { orderId: "o1", gamepassId: "7", gamepassUrl: "https://www.roblox.com/game-pass/7", amount: 1000, position: 1 },
  ]);
});

it("сбой базы не выдаём за «заказ изменили»", async () => {
  const db = { $transaction: jest.fn().mockRejectedValue(new Error("db down")) };
  await expect(putPassesOnOrder(db, { order, passes: [{ gamepassId: 1, amount: 1 }], actor: "bot:key" })).rejects.toThrow("db down");
});
