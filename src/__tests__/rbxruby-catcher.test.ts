/**
 * 🎯 Ловец курса (29.11.2026, владелец: «пусть выкупает сам, если видит курс ниже 3 —
 * надо выкупать, уведы потом»). Под продавца дешевле 3 уходит всё, что он потянет,
 * сверх «за проход» и мимо групп; пауза и лимиты денег — как у всех.
 */
jest.mock("server-only", () => ({}), { virtual: true });

const PRICES: Record<string, number> = { "1": 715, "2": 715, "3": 286, "4": 1429 };
const amounts: Record<string, number> = { "1": 500, "2": 500, "3": 200, "4": 1000 };
const state = {
  changedPass: false,
  mode: "on" as string,
  settings: { maxRate: 3.5, lanes: [] as string[], nominals: [] as number[], perTick: 1, dailyUsd: 50, minAgeHours: 0, catcher: true, insurance: false },
  hoursWaiting: { "1": 48, "2": 48, "3": 48, "4": 48 } as Record<string, number>,
  stock: [{ rate: 2.9, accountsCount: 2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }],
  created: [] as string[],
  events: [] as Array<{ type: string; payload: Record<string, unknown> }>,
};

jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(async function (this: unknown, run: (tx: unknown) => Promise<unknown>) { return run(this); }),
    $executeRaw: jest.fn(async () => 1),
    adminDigestItem: { create: jest.fn(async () => ({})) },
    wbSyncCursor: {
      findUnique: jest.fn(async ({ where }: { where: { stream: string } }) =>
        where.stream === "rbxruby" ? { metadata: { mode: state.mode, settings: state.settings } } : { metadata: { at: new Date().toISOString(), ms: 0, rate: 3, total: 0, ready: { count: 0, robux: 0, pass: 0, usd: 0 }, reasons: [], rows: [] } }),
      upsert: jest.fn(async () => ({})),
    },
    orderEvent: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: { type: string; payload: Record<string, unknown> } }) => { state.events.push(data); return data; }),
    },
    wbOrder: {
      findMany: jest.fn(async ({ where }: { where: { status?: unknown } }) => (where.status === "PENDING" ? ["1", "2", "3", "4"].map((id) => ({
        id, wbCode: `C${id}`, amount: amounts[id], gamepassId: id, status: "PENDING",
        createdAt: new Date(Date.now() - state.hoursWaiting[id] * 3600_000), flags: null, robloxUsername: "b", priorityAt: null, _count: { splitGamepasses: 0 },
      })) : [])),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(async ({ where: { id } }: { where: { id: string } }) => ({
        adminNote: null, flags: null, updatedAt: new Date(), splitGamepasses: [],
        gamepassId: state.changedPass ? "other" : id, amount: amounts[id],
      })),
      update: jest.fn(async () => ({})),
    },
  },
}));
jest.mock("@/lib/first-in-line", () => ({ loadFirstInLine: jest.fn(async () => ({ rows: [] })) }));
jest.mock("@/lib/order-hold", () => ({ assertOrderBuyable: jest.fn(async () => ({ held: false })) }));
jest.mock("@/lib/order-status-event", () => ({ recordOrderStatusChange: jest.fn(async () => undefined) }));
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
    rbxrubyBalance: jest.fn(async () => 50),
    rbxrubyDetailedStock: jest.fn(async () => state.stock.map((r) => ({ ...r }))),
    rbxrubyListPasses: jest.fn(async () => ({
      placeId: 77, universeId: 1, robloxUserId: 1, robloxUsername: "owner",
      passes: Object.entries(PRICES).map(([id, price]) => ({ passId: Number(id), name: "p", passPrice: price, robux: price })),
    })),
    rbxrubyCreateGamepassOrder: jest.fn(async (input: { orderId: string }) => { state.created.push(input.orderId); return { status: "Queued", orderId: input.orderId }; }),
  };
});

import { runRbxrubyTick } from "@/lib/rbxruby-buyout";

beforeEach(() => { state.created = []; state.events = []; state.changedPass = false; });

describe("ловец курса", () => {
  it("продавец по 2.9: уходит всё, что влезает, сверх «за проход» и мимо выключенных групп", async () => {
    state.mode = "on";
    state.settings = { ...state.settings, lanes: [], perTick: 1, catcher: true };
    const r = await runRbxrubyTick();
    // Группы выключены — обычный проход не взял ничего. Продавец берёт 3000: 715+715+286 влезли,
    // на 1429 осталось 1284 — четвёртый ждёт.
    expect(r.caught).toEqual(["C1", "C2", "C3"]);
    expect(state.created).toEqual(["rb-C1", "rb-C2", "rb-C3"]);
    expect(state.events.filter((e) => e.type === "RBXRUBY_SUBMIT").every((e) => e.payload.actor === "catcher")).toBe(true);
  });

  it("курс 3.0 — не «ниже 3»: ловец молчит, работает обычный проход по правилам", async () => {
    state.mode = "on";
    state.stock = [{ rate: 3, accountsCount: 2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }];
    state.settings = { ...state.settings, lanes: ["pinned", "rebuy", "direct", "rush", "asks", "queue"], perTick: 1, catcher: true };
    const r = await runRbxrubyTick();
    expect(r.caught ?? []).toEqual([]);
    expect(r.submitted).toEqual(["C1"]);
  });

  it("ловец выключен в правилах — только обычный проход", async () => {
    state.mode = "on";
    state.stock = [{ rate: 2.9, accountsCount: 2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }];
    state.settings = { ...state.settings, lanes: ["pinned", "rebuy", "direct", "rush", "asks", "queue"], perTick: 1, catcher: false };
    const r = await runRbxrubyTick();
    expect(r.submitted).toEqual(["C1"]);
    expect(r.caught ?? []).toEqual([]);
  });

  it("смена пасса между подбором и бронью останавливает отправку поставщику", async () => {
    state.mode = "on";
    state.stock = [{ rate: 2.9, accountsCount: 2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }];
    state.settings = { ...state.settings, lanes: [], catcher: true };
    state.changedPass = true;
    await runRbxrubyTick();
    expect(state.created).toEqual([]);
    expect(state.events.some((e) => e.type === "RBXRUBY_SUBMIT")).toBe(false);
  });

  it("страховка: берёт только то, что ждёт дольше суток, даже при курсе для ловца", async () => {
    state.mode = "on";
    state.stock = [{ rate: 2.9, accountsCount: 2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }];
    state.hoursWaiting = { "1": 2, "2": 30, "3": 23, "4": 25 };
    state.settings = { ...state.settings, lanes: ["pinned", "rebuy", "direct", "rush", "asks", "queue"], perTick: 10, catcher: true, insurance: true };
    const r = await runRbxrubyTick();
    expect(r.submitted).toEqual(["C2", "C4"]);
    expect(r.caught ?? []).toEqual([]);

    // Дневной лимит держит и страховку: на второй заказ денег сегодня уже нет.
    state.created = [];
    state.settings = { ...state.settings, dailyUsd: 3 };
    expect((await runRbxrubyTick()).submitted).toEqual(["C2"]);
    state.hoursWaiting = { "1": 48, "2": 48, "3": 48, "4": 48 };
    state.settings = { ...state.settings, dailyUsd: 50, insurance: false };
  });

  it("пауза — ловец тоже стоит", async () => {
    state.mode = "off";
    state.settings = { ...state.settings, catcher: true };
    const r = await runRbxrubyTick();
    expect(r.submitted).toEqual([]);
    expect(state.created).toEqual([]);
  });
});
