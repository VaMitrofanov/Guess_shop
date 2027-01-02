/**
 * Разбитый заказ в автовыкупе (29.11.2026, TS8UW6D: 2000 = 1500 + 500). Выкуп первой
 * части выглядел как выкуп всего заказа, а «в работе» — как «2000 R$ · пасс 715».
 * Теперь состояние называет часть, и руками вторую часть не купить, пока она у RBXRUBY.
 */
jest.mock("server-only", () => ({}), { virtual: true });

const events: Array<{ orderId: string; type: string; payload: Record<string, unknown>; createdAt: Date }> = [];
jest.mock("@/lib/prisma", () => ({
  prisma: {
    orderEvent: {
      findMany: jest.fn(async () => events),
      findFirst: jest.fn(async ({ where }: { where: { type?: string; idempotencyKey?: string } }) => [...events].reverse()
        .find((e) => (where.type ? e.type === where.type : e.type === "RBXRUBY_RESULT" && `rbxruby:result:${e.payload.extId}` === where.idempotencyKey)) ?? null),
    },
    wbSyncCursor: { findUnique: jest.fn(async () => ({ metadata: {} })) },
    wbOrder: { findMany: jest.fn(async () => [{ id: "o1", wbCode: "TS8UW6D" }]) },
  },
}));

import { rbxrubyBusyMessage, rbxrubyStates } from "@/lib/rbxruby-buyout";
import { partAmountLabel, partsLabel } from "@/lib/rbxruby-view";

const at = (min: number) => new Date(Date.UTC(2026, 10, 29, 17, min));
const sub = (n: number, min: number) => ({ orderId: "o1", type: "RBXRUBY_SUBMIT", createdAt: at(min), payload: { extId: `rb-TS8UW6D-p${n + 1}`, passPrice: n ? 715 : 2143, partPosition: n, partCount: 2, partAmount: n ? 500 : 1500 } });
const res = (n: number, min: number) => ({ orderId: "o1", type: "RBXRUBY_RESULT", createdAt: at(min), payload: { extId: `rb-TS8UW6D-p${n + 1}`, status: "Completed" } });

beforeEach(() => { events.length = 0; });

describe("разбитый заказ в автовыкупе", () => {
  it("первая часть выкуплена — это «часть 1/2 выкуплена», а не «выкуплен»", async () => {
    events.push(sub(0, 4), res(0, 5));
    expect((await rbxrubyStates(["o1"])).o1).toMatchObject({ state: "done", label: "часть 1/2 выкуплена RBXRUBY" });
  });
  it("вторая часть у RBXRUBY — «в RBXRUBY · часть 2/2», ручной выкуп запрещён с номером части", async () => {
    events.push(sub(0, 4), res(0, 5), sub(1, 6));
    expect((await rbxrubyStates(["o1"])).o1).toMatchObject({ state: "open", label: "в RBXRUBY · часть 2/2", part: "часть 2/2" });
    expect(await rbxrubyBusyMessage("o1")).toMatch(/RBXRUBY \(часть 2\/2\) — руками не покупайте/);
  });
  it("последняя часть выкуплена — «выкуплен RBXRUBY»", async () => {
    events.push(sub(0, 4), res(0, 5), sub(1, 6), res(1, 7));
    expect((await rbxrubyStates(["o1"])).o1).toMatchObject({ state: "done", label: "выкуплен RBXRUBY" });
  });
  it("подписи суммы и прогресса", () => {
    const sp = (v: string | null) => v?.replace(/\u00a0/g, " ") ?? null; // ru-RU ставит неразрывный пробел
    expect(sp(partAmountLabel(2000, { n: 2, of: 2, amount: 500 }))).toBe("часть 2/2 · 500 из 2 000 R$");
    expect(sp(partAmountLabel(2000, null))).toBe("2 000 R$");
    expect(sp(partsLabel({ done: 1, total: 2, doneAmount: 1500 }))).toBe("1/2 ч. выкуплено · 1 500 R$");
    expect(partsLabel({ done: 0, total: 1, doneAmount: 0 })).toBeNull();
  });
});
