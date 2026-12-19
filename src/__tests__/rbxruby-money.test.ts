/**
 * 💰 Деньги автовыкупа (29.11.2026, владелец: «чтобы не оставался огромный баланс и
 * выкупалось максимальное количество заказов под баланс, но с соблюдением приоритетов»).
 *
 * Раньше проход вставал на первом пассе, на который не хватало баланса, — и деньги
 * лежали. Теперь дорогой пропускаем, остаток идёт следующим по порядку.
 * Тик гоняем в пробном режиме (dry): та же раскладка денег, без отправки.
 */
jest.mock("server-only", () => ({}), { virtual: true });

const PRICES: Record<string, number> = { "1": 2143, "2": 715, "3": 286, "4": 143 };
const state = { balance: 3, rows: [] as Array<Record<string, unknown>> };

const meta = { mode: "dry", settings: { maxRate: 3, lanes: ["pinned", "rebuy", "direct", "rush", "asks", "queue"], nominals: [], perTick: 5, dailyUsd: 50, minAgeHours: 0, catcher: true } };
jest.mock("@/lib/prisma", () => ({
  prisma: {
    wbSyncCursor: {
      findUnique: jest.fn(async ({ where }: { where: { stream: string } }) =>
        where.stream === "rbxruby" ? { metadata: meta } : { metadata: { at: new Date().toISOString(), ms: 0, rate: 3, total: 0, ready: { count: 0, robux: 0, pass: 0, usd: 0 }, reasons: [], rows: [] } }),
      upsert: jest.fn(async () => ({})),
    },
    orderEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    wbOrder: {
      findMany: jest.fn(async ({ where }: { where: { status?: unknown } }) => (where.status === "PENDING" ? state.rows : [])),
    },
  },
}));
jest.mock("@/lib/first-in-line", () => ({ loadFirstInLine: jest.fn(async () => ({ rows: [] })) }));
jest.mock("@/lib/order-hold", () => ({ assertOrderBuyable: jest.fn(async () => ({ held: false })) }));
jest.mock("@/lib/roblox-bridge", () => ({
  bridgeConfigured: () => true,
  bridgeSearchGamepasses: jest.fn(async () => null),
  bridgeGamepassById: jest.fn(async (id: string) => ({ details: { isActive: true, price: PRICES[id], creatorName: "owner" }, pass: { placeId: 77 } })),
}));
jest.mock("@/lib/rbxruby", () => {
  const actual = jest.requireActual("@/lib/rbxruby");
  return {
    ...actual,
    rbxrubyKey: () => "test",
    rbxrubyBalance: jest.fn(async () => state.balance),
    rbxrubyDetailedStock: jest.fn(async () => [{ rate: 2.9, accountsCount: 3, maxInstantOrder: 3000, totalRobuxAmount: 5000 }]),
    rbxrubyListPasses: jest.fn(async () => ({
      placeId: 77, universeId: 1, robloxUserId: 1, robloxUsername: "owner",
      passes: Object.entries(PRICES).map(([id, price]) => ({ passId: Number(id), name: "p", passPrice: price, robux: price })),
    })),
  };
});

import { fundByPriority, runRbxrubyTick, stopReasonOf } from "@/lib/rbxruby-buyout";

const order = (id: string, code: string, amount: number) => ({
  id, wbCode: code, amount, gamepassId: id, status: "PENDING", createdAt: new Date(Date.now() - 48 * 3600_000),
  flags: null, robloxUsername: "buyer", priorityAt: null, _count: { splitGamepasses: 0 },
});

describe("fundByPriority — деньги по порядку очереди", () => {
  it("дорогой пропускаем, остаток уходит следующим; порядок не меняется", () => {
    const r = fundByPriority([
      { id: "A", amount: 1500, reserve: 6.43 },
      { id: "B", amount: 500, reserve: 2.15 },
      { id: "C", amount: 200, reserve: 0.86 },
      { id: "D", amount: 100, reserve: 0.43 },
    ], 3);
    expect([...r.funded]).toEqual(["B", "D"]);
    expect(r.short.map((x) => x.id)).toEqual(["A", "C"]);
    expect(r.left).toBeCloseTo(0.42, 2);
    expect(r.covers).toEqual({ count: 2, robux: 600, usd: 2.58 });
  });
  it("хватает на всё — ничего не пропускаем", () => {
    const r = fundByPriority([{ id: "A", amount: 500, reserve: 2 }, { id: "B", amount: 500, reserve: 2 }], 10);
    expect(r.short).toEqual([]);
    expect(r.left).toBeCloseTo(6);
  });
  it("баланса нет — никто, остаток 0", () => {
    const r = fundByPriority([{ id: "A", amount: 500, reserve: 2 }], -1);
    expect(r.funded.size).toBe(0);
    expect(r.left).toBe(0);
  });
});

describe("stopReasonOf — «стоит» только когда не ушло ничего", () => {
  it("новый снимок: смотрим на `stopped`, а не на пропуски", () => {
    expect(stopReasonOf({ skipped: [{ code: "A", reason: "баланс $3 < $6.4" }], stopped: null })).toBeNull();
    expect(stopReasonOf({ skipped: [], stopped: "лимит $50 в сутки" })).toBe("лимит $50 в сутки");
  });
  it("снимок до выкатки (без `stopped`) — по пропускам, как раньше", () => {
    expect(stopReasonOf({ skipped: [{ code: "A", reason: "лимит $50 в сутки" }] })).toBe("лимит $50 в сутки");
    expect(stopReasonOf({ skipped: [{ code: "A", reason: "нет продавца ≤ 3 на 715 R$" }] })).toBeNull();
    expect(stopReasonOf(undefined)).toBeNull();
  });
});

describe("тик: дорогой пасс не останавливает проход", () => {
  beforeEach(() => {
    state.rows = [order("1", "AAA1500", 1500), order("2", "BBB500", 500), order("3", "CCC200", 200), order("4", "DDD100", 100)];
  });

  it("баланс $3: 1500 и 200 пропущены по деньгам, 500 и 100 ушли бы — по порядку", async () => {
    state.balance = 3;
    const r = await runRbxrubyTick();
    expect(r.wouldSubmit.map((l) => l.split(" ")[1])).toEqual(["BBB500", "DDD100"]);
    expect(r.skipped.map((x) => x.code)).toEqual(["AAA1500", "CCC200"]);
    expect(r.skipped.every((x) => x.reason.startsWith("баланс $"))).toBe(true);
    expect(r.moneyShort).toBe(2);
    expect(r.stopped).toBeNull();
  });

  it("баланс $0.3: не уходит ничего — тогда «стоит» с причиной", async () => {
    state.balance = 0.3;
    const r = await runRbxrubyTick();
    expect(r.wouldSubmit).toEqual([]);
    expect(r.stopped).toMatch(/^баланс \$0\.3 < \$/);
  });
});
