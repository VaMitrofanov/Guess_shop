import { changeOrderNick, nickChangeToolText } from "../order-nick-change";

function fakeDb(order: Record<string, unknown> | null, updatedCount = 1) {
  const calls: { update?: any; deleted?: any } = {};
  const db = {
    calls,
    wbOrder: {
      findFirst: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn((a) => { calls.update = a; return { count: updatedCount }; }),
    },
    wbOrderGamepass: { deleteMany: jest.fn((a) => { calls.deleted = a; return { count: 1 }; }) },
    orderEvent: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn((run: (tx: unknown) => unknown) => run(db)),
  };
  return db;
}
const base = { id: "o1", wbCode: "JDDR6UB", amount: 1000, robloxUsername: "MheO634", adminNote: null, isDirectOrder: false };
const okSearch = (matches: unknown[] = []) => jest.fn().mockResolvedValue({ status: "ok", nick: "x", expectedPrice: 1429, userId: 1, all: [{ sellerName: "Ler4eg569847" }], matches, nonMatches: [] });

describe("смена ника в заказе", () => {
  it("заказ в очереди: пасс старого ника снимается, заказ снова ждёт пасс", async () => {
    const db = fakeDb({ ...base, status: "PENDING", gamepassUrl: "https://www.roblox.com/game-pass/2075662103", gamepassId: "2075662103" });
    const r = await changeOrderNick(db, { wbCode: "JDDR6UB", nick: "ler4eg569847", actor: "воркер" }, { search: okSearch(), attach: jest.fn() });
    expect(r.kind).toBe("changed");
    expect(db.calls.update.where).toEqual({ id: "o1", status: "PENDING" });
    expect(db.calls.update.data).toMatchObject({ robloxUsername: "Ler4eg569847", status: "AWAITING_GAMEPASS", gamepassUrl: null, gamepassId: null });
    expect(db.calls.deleted.where).toEqual({ orderId: "o1", purchasedAt: null });
    expect(nickChangeToolText(r)).toContain("1429 R$");
  });

  it("на новом нике уже есть пасс нужной цены — ставим его", async () => {
    const db = fakeDb({ ...base, status: "AWAITING_GAMEPASS", gamepassUrl: null, gamepassId: null });
    const attach = jest.fn().mockResolvedValue(true);
    const r = await changeOrderNick(db, { wbCode: "JDDR6UB", nick: "Ler4eg569847", actor: "воркер" }, { search: okSearch([{ gamepassId: 555 }]), attach });
    expect(attach).toHaveBeenCalledWith("o1", "555");
    expect(r).toMatchObject({ kind: "changed", attachedPassId: "555", detached: null });
    expect(db.calls.update.data).not.toHaveProperty("status");
  });

  it("выкупленный и выкупаемый заказ не трогаем — честный ответ", async () => {
    for (const status of ["COMPLETED", "IN_PROGRESS"]) {
      const db = fakeDb({ ...base, status });
      const r = await changeOrderNick(db, { wbCode: "JDDR6UB", nick: "Ler4eg569847", actor: "воркер" }, { search: okSearch() });
      expect(r.kind).toBe("locked");
      expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    }
    expect(nickChangeToolText({ kind: "locked", status: "COMPLETED", nick: "MheO634" })).toContain("перенести их нельзя");
  });

  it("ника нет в Roblox — ничего не пишем", async () => {
    const db = fakeDb({ ...base, status: "PENDING" });
    const r = await changeOrderNick(db, { wbCode: "JDDR6UB", nick: "NoSuch123", actor: "x" }, { search: jest.fn().mockResolvedValue({ status: "user_not_found", nick: "NoSuch123", expectedPrice: 1429 }) });
    expect(r.kind).toBe("not_found");
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
  });

  it("выкуп начался между чтением и записью — смена не прошла", async () => {
    const db = fakeDb({ ...base, status: "PENDING", gamepassUrl: "u", gamepassId: "1" }, 0);
    const r = await changeOrderNick(db, { wbCode: "JDDR6UB", nick: "Ler4eg569847", actor: "x" }, { search: okSearch() });
    expect(r.kind).toBe("raced");
  });
});
