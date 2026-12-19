import { lockManualBuyBot, rbxrubyOpenFor, RBXRUBY_BUSY_TEXT } from "../rbxruby-guard";

function db(events: Array<{ type: string; idempotencyKey?: string; payload?: unknown }>) {
  const created: unknown[] = [];
  return {
    created,
    orderEvent: {
      findFirst: jest.fn(async ({ where }) => {
        if (where.type === "RBXRUBY_SUBMIT") return events.find((e) => e.type === "RBXRUBY_SUBMIT") ?? null;
        return events.find((e) => e.idempotencyKey === where.idempotencyKey) ?? null;
      }),
      create: jest.fn(async ({ data }) => { created.push(data); return data; }),
    },
  };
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
