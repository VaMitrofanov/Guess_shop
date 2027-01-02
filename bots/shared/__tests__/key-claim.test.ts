/**
 * 🔒 Один заказ — один набор пассов (25.12.2026): кнопка «Поправил — проверить»
 * и ежеминутная проверка берут один и тот же ключ почти одновременно.
 */
import { CLAIM_MS, keyAlreadyServed, withKeyClaim } from "../key-claim";

/** `WbSyncCursor` в памяти: условное обновление атомарно, как в Postgres. */
function cursorDb() {
  const rows = new Map<string, { leaseId: string | null; leaseUntil: Date | null }>();
  return {
    rows,
    wbSyncCursor: {
      upsert: async ({ where }: { where: { stream: string } }) => {
        if (!rows.has(where.stream)) rows.set(where.stream, { leaseId: null, leaseUntil: null });
      },
      updateMany: async ({ where, data }: { where: { stream: string }; data: { leaseId: string; leaseUntil: Date } }) => {
        const row = rows.get(where.stream);
        if (!row || (row.leaseUntil && row.leaseUntil >= new Date())) return { count: 0 };
        rows.set(where.stream, data);
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: { stream: string; leaseId: string } }) => {
        if (rows.get(where.stream)?.leaseId === where.leaseId) rows.delete(where.stream);
      },
    },
  };
}

describe("замок на создание пассов", () => {
  it("две попытки разом: работает одна, вторая слышит «занято»", async () => {
    const db = cursorDb();
    let running = 0;
    let max = 0;
    const work = async () => {
      running += 1;
      max = Math.max(max, running);
      await new Promise((r) => setTimeout(r, 10));
      running -= 1;
      return "сделано";
    };
    const got = await Promise.all([withKeyClaim(db, { wbCode: "ABC1234" }, work), withKeyClaim(db, { wbCode: "abc1234 " }, work)]);
    expect(got.map((g) => g.kind).sort()).toEqual(["busy", "done"]);
    expect(max).toBe(1);
    expect(db.rows.size).toBe(0);
  });

  it("попытка упала — замок снят; процесс умер — отпускает по сроку", async () => {
    const db = cursorDb();
    await expect(withKeyClaim(db, { wbCode: "ABC1234" }, async () => { throw new Error("сеть"); })).rejects.toThrow("сеть");
    expect(db.rows.size).toBe(0);
    db.rows.set("key-apply:ABC1234", { leaseId: "умер", leaseUntil: new Date(Date.now() + CLAIM_MS) });
    expect(await withKeyClaim(db, { wbCode: "ABC1234" }, async () => 1)).toEqual({ kind: "busy" });
    db.rows.set("key-apply:ABC1234", { leaseId: "умер", leaseUntil: new Date(Date.now() - 1) });
    expect(await withKeyClaim(db, { wbCode: "ABC1234" }, async () => 1)).toEqual({ kind: "done", value: 1 });
  });

  it("база не ответила или кода нет — ключ клиента всё равно работает", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = { wbSyncCursor: { upsert: async () => { throw new Error("нет связи"); }, updateMany: async () => { throw new Error("нет связи"); } } };
    expect(await withKeyClaim(broken, { wbCode: "ABC1234" }, async () => 1)).toEqual({ kind: "done", value: 1 });
    expect(await withKeyClaim(broken, { wbCode: "" }, async () => 2)).toEqual({ kind: "done", value: 2 });
    warn.mockRestore();
  });
});

describe("пассы по ключу уже есть", () => {
  const db = (order: unknown, key: unknown) => ({
    ...cursorDb(),
    wbOrder: { findFirst: async () => order },
    robloxApiKey: { findFirst: jest.fn<Promise<unknown>, [args: { where: Record<string, unknown> }]>(async () => key) },
  });
  const queued = { id: "o1", status: "PENDING", gamepassUrl: "https://www.roblox.com/game-pass/1" };

  it("заказ в очереди с пассом от этого же ключа — второй набор не создаём", async () => {
    const served = db(queued, { id: "k1" });
    expect(await keyAlreadyServed(served, "ABC1234", "Nick1")).toBe(true);
    expect(served.robloxApiKey.findFirst.mock.calls[0][0].where).toEqual({ lastOrderId: "o1", lastResult: "ok", robloxUsername: "nick1" });
    const work = jest.fn();
    expect(await withKeyClaim(served, { wbCode: "ABC1234", nick: "Nick1" }, work)).toEqual({ kind: "served" });
    expect(work).not.toHaveBeenCalled();
  });

  it("пасс ждём, отказали или ключ был другого аккаунта — создаём", async () => {
    expect(await keyAlreadyServed(db({ ...queued, status: "AWAITING_GAMEPASS" }, { id: "k1" }), "ABC1234", "Nick1")).toBe(false);
    expect(await keyAlreadyServed(db({ ...queued, status: "REJECTED" }, { id: "k1" }), "ABC1234", "Nick1")).toBe(false);
    expect(await keyAlreadyServed(db(queued, null), "ABC1234", "Другой")).toBe(false);
    expect(await keyAlreadyServed(db(null, null), "ABC1234", "Nick1")).toBe(false);
  });
});
