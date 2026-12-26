import { lockManualBuyBot, rbxrubyOpenFor, RBXRUBY_BUSY_TEXT } from "../rbxruby-guard";

function db(events: Array<{ type: string; idempotencyKey?: string; payload?: unknown }>) {
  const created: unknown[] = [];
  const client = {
    $executeRaw: jest.fn(),
    wbOrder: { findUnique: jest.fn(async () => ({ status: "PENDING" })) },
    created,
    orderEvent: {
      findFirst: jest.fn(async ({ where }) => {
        if (where.type === "MANUAL_BUY_LOCK") return events.find(e => e.type === where.type) ?? null;
        if (where.type === "RBXRUBY_SUBMIT") return events.find((e) => e.type === "RBXRUBY_SUBMIT") ?? null;
        return events.find((e) => e.idempotencyKey === where.idempotencyKey) ?? null;
      }),
      createMany: jest.fn(async ({ data }) => { created.push(data); return { count: 1 }; }),
    },
  };
  return { ...client, $transaction: (async (fn: (tx: unknown) => unknown) => fn(client)) as never };
}
const SUB = { type: "RBXRUBY_SUBMIT", payload: { extId: "rb-X" } };

describe("бот знает про RBXRUBY (29.11.2026)", () => {
  it("отправка без итога — заказ у RBXRUBY", async () => {
    expect(await rbxrubyOpenFor(db([SUB]), "o1")).toBe(true);
    expect(await rbxrubyOpenFor(db([SUB, { type: "RBXRUBY_RESULT", idempotencyKey: "rbxruby:result:rb-X" }]), "o1")).toBe(false);
    expect(await rbxrubyOpenFor(db([]), "o1")).toBe(false);
  });

  it("у RBXRUBY — отказ без брони; иначе бронь", async () => {
    const busy = db([SUB]);
    expect(await lockManualBuyBot(busy, "o1", "TG 1")).toBe(RBXRUBY_BUSY_TEXT);
    expect(busy.created).toHaveLength(0);
    const free = db([]);
    expect(await lockManualBuyBot(free, "o1", "TG 1")).toBeNull();
    expect(free.created[0]).toMatchObject({ orderId: "o1", type: "MANUAL_BUY_LOCK" });
  });
});

it("одинаковые имена не дают право забрать чужую бронь", async () => {
  const held = db([{ type: "MANUAL_BUY_LOCK", payload: { by: "Иван", owner: "TG 1" } }]);
  expect(await lockManualBuyBot(held, "o", "Иван", "TG 2")).toContain("Иван");
  expect(held.created).toHaveLength(0);
  expect(await lockManualBuyBot(held, "o", "Иван", "TG 1")).toBeNull();
});
