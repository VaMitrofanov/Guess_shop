import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import {
  ACTIVE_ORDER_STATUSES,
  CHANGEABLE_ORDER_STATUSES,
  ORDER_STATUS_EVENT,
  canMoveOrder,
  moveOrder,
  planOrderMove,
  recordOrderMove,
} from "../order-status";
import * as activeOrder from "../active-order";

type Upd = { where: Record<string, unknown>; data: Record<string, unknown> };
type Ev = { data: { payload: Record<string, unknown> } };

function fakeDb(count = 1) {
  const updates: Upd[] = [];
  const events: Ev[] = [];
  return {
    updates,
    events,
    wbOrder: { updateMany: async (args: Upd) => { updates.push(args); return { count }; } },
    orderEvent: { create: async (args: Ev) => { events.push(args); return {}; } },
  };
}

describe("order-status: группы", () => {
  test("active-order читает группы отсюда, а не держит свои", () => {
    expect(activeOrder.ACTIVE_ORDER_STATUSES).toBe(ACTIVE_ORDER_STATUSES);
    expect(activeOrder.CHANGEABLE_ORDER_STATUSES).toBe(CHANGEABLE_ORDER_STATUSES);
  });

  test("после отказа пасс менять можно, после выкупа — нет", () => {
    expect(CHANGEABLE_ORDER_STATUSES).toContain("REJECTED");
    expect(CHANGEABLE_ORDER_STATUSES).not.toContain("COMPLETED");
  });
});

describe("order-status: переходы", () => {
  test("выкупленный заказ сам назад не уходит — только перевыкуп в очередь", () => {
    expect(canMoveOrder("COMPLETED", "PENDING")).toBe(true);
    expect(canMoveOrder("COMPLETED", "AWAITING_GAMEPASS")).toBe(false);
    expect(canMoveOrder("COMPLETED", "AWAITING_GAMEPASS", { manual: true })).toBe(true);
  });

  test("ожидание пасса не закрывается выкупом в обход очереди", () => {
    expect(canMoveOrder("AWAITING_GAMEPASS", "COMPLETED")).toBe(false);
    expect(canMoveOrder("AWAITING_GAMEPASS", "PENDING")).toBe(true);
  });

  test("план: статус в данных, журнал с from/to/actor; админ = ручной перенос", () => {
    const plan = planOrderMove({
      orderId: "o1", from: "COMPLETED", to: "AWAITING_GAMEPASS", actor: "admin:Demid",
      data: { gamepassUrl: null }, extra: { why: "move-to" }, now: new Date("2026-12-12T10:00:00Z"),
    });
    expect(plan.allowed).toBe(true);
    expect(plan.data).toEqual({ gamepassUrl: null, status: "AWAITING_GAMEPASS" });
    expect(plan.event?.data).toMatchObject({
      orderId: "o1",
      type: ORDER_STATUS_EVENT,
      payload: { from: "COMPLETED", to: "AWAITING_GAMEPASS", actor: "admin:Demid", why: "move-to", at: "2026-12-12T10:00:00.000Z" },
    });
    expect(plan.event?.data.payload).not.toHaveProperty("unexpected");
  });

  test("тот же статус — журнал не пишется", () => {
    expect(planOrderMove({ orderId: "o1", from: "PENDING", to: "PENDING", actor: "bot" }).event).toBeNull();
  });

  test("ключи журнала не совпадают даже в одну миллисекунду", () => {
    const now = new Date();
    const a = planOrderMove({ orderId: "o1", from: "PENDING", to: "ERROR", actor: "w", now });
    const b = planOrderMove({ orderId: "o1", from: "PENDING", to: "ERROR", actor: "w", now });
    expect(a.event?.data.idempotencyKey).not.toBe(b.event?.data.idempotencyKey);
  });
});

describe("moveOrder", () => {
  test("пишет статус с условием на текущий и журнал", async () => {
    const db = fakeDb();
    const res = await moveOrder(db, { orderId: "o1", from: "ERROR", to: "PENDING", actor: "admin:A", data: { pendingAt: 1 } });
    expect(res).toEqual({ moved: true, unexpected: false, count: 1 });
    expect(db.updates[0]).toEqual({ where: { id: "o1", status: "ERROR" }, data: { pendingAt: 1, status: "PENDING" } });
    expect(db.events).toHaveLength(1);
  });

  test("статус уже сменили — ничего не пишет и говорит об этом", async () => {
    const db = fakeDb(0);
    const res = await moveOrder(db, { orderId: "o1", from: "ERROR", to: "PENDING", actor: "admin:A" });
    expect(res.moved).toBe(false);
    expect(db.events).toHaveLength(0);
  });

  test("несколько допустимых текущих статусов", async () => {
    const db = fakeDb();
    await moveOrder(db, { orderId: "o1", from: "PENDING", fromAny: ["PENDING", "IN_PROGRESS"], to: "ERROR", actor: "admin:A" });
    expect(db.updates[0].where).toEqual({ id: "o1", status: { in: ["PENDING", "IN_PROGRESS"] } });
  });

  test("неожиданный переход: мягко — пишет и метит, строго — отказ", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const soft = fakeDb();
    const r1 = await moveOrder(soft, { orderId: "o1", from: "AWAITING_GAMEPASS", to: "COMPLETED", actor: "worker:x" });
    expect(r1).toEqual({ moved: true, unexpected: true, count: 1 });
    expect(soft.events[0].data.payload.unexpected).toBe(true);

    const strict = fakeDb();
    const r2 = await moveOrder(strict, { orderId: "o1", from: "AWAITING_GAMEPASS", to: "COMPLETED", actor: "worker:x", strict: true });
    expect(r2).toEqual({ moved: false, unexpected: true, count: 0 });
    expect(strict.updates).toHaveLength(0);
    warn.mockRestore();
  });

  test("сбой журнала не отменяет переход", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const db = { ...fakeDb(), orderEvent: { create: async () => { throw new Error("db"); } } };
    await expect(moveOrder(db, { orderId: "o1", from: null, to: "ERROR", actor: "a" })).resolves.toMatchObject({ moved: true });
    await expect(recordOrderMove(db, { orderId: "o1", from: "PENDING", to: "ERROR", actor: "a" })).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

/**
 * Тест-сторож: новые литеральные списки статусов вне order-status.ts запрещены.
 * Старые лежат в `scripts/status-lists-baseline.json` — число по файлу только падает.
 */
describe("сторож литеральных списков статусов", () => {
  const root = join(__dirname, "../../..");
  const S = "(?:AWAITING_PAYMENT|PAYMENT_PENDING|AWAITING_GAMEPASS|PENDING|IN_PROGRESS|COMPLETED|REJECTED|ERROR)";
  const re = new RegExp(`\\[\\s*"${S}"(?:\\s*,\\s*"${S}")+\\s*,?\\s*\\]`, "g");
  const baseline: Record<string, number> = JSON.parse(
    readFileSync(join(root, "scripts/status-lists-baseline.json"), "utf8"),
  ).files;

  function scan(dir: string, out: Record<string, number>) {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) scan(p, out);
      else if (/\.(ts|tsx)$/.test(name)) {
        const found = readFileSync(p, "utf8").match(re)?.length ?? 0;
        if (found) out[relative(root, p)] = found;
      }
    }
    return out;
  }

  test("ни одного нового списка — группы берём из order-status.ts", () => {
    const now = { ...scan(join(root, "src"), {}), ...scan(join(root, "bots"), {}) };
    delete now["bots/shared/order-status.ts"];
    const grown = Object.entries(now)
      .filter(([file, n]) => n > (baseline[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (было ${baseline[file] ?? 0})`);
    expect(grown).toEqual([]);
  });
});

describe("moveOrder без условия на статус (13.12.2026)", () => {
  it("cas: false — пишет по id, from идёт в журнал", async () => {
    const updates: Array<{ where: Record<string, unknown> }> = [];
    const events: Array<{ data: { payload: Record<string, unknown> } }> = [];
    const db = {
      wbOrder: { updateMany: async (a: { where: Record<string, unknown> }) => { updates.push(a); return { count: 1 }; } },
      orderEvent: { create: async (a: { data: { payload: Record<string, unknown> } }) => { events.push(a); return {}; } },
    };
    const res = await moveOrder(db as never, { orderId: "o9", from: "AWAITING_PAYMENT", to: "PAYMENT_PENDING", actor: "admin:A", cas: false });
    expect(res.moved).toBe(true);
    expect(updates[0].where).toEqual({ id: "o9" });
    expect(events[0].data.payload.from).toBe("AWAITING_PAYMENT");
  });
});
