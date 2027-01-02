/* ─────────────────────────────────────────────────────────────────────────────
   Строгий режим переходов — решение владельца 13.12.2026 (п. 9): «не раньше
   21.12 и только после недели чистого лога».

   Что защищается:
     - до 21.12 00:00 МСК — мягко, журнал даже не читаем;
     - после — строго только при чистой неделе (нет `unexpected` и отказов);
     - отказ: статус не пишется, в журнале `ORDER_STATUS_REFUSED`, процесс
       сразу мягкий — следующий такой же ход проходит;
     - ожидаемый переход и ручной перенос админа строгость не касается;
     - нет чтения журнала (транзакция, мок) — мягко;
     - выключатель ORDER_STATUS_STRICT=off|on;
     - крон: отказ → карточка админам, курсор, без повторов.
   ───────────────────────────────────────────────────────────────────────── */

import { moveOrder } from "../order-status";
import {
  ORDER_STATUS_REFUSED_EVENT,
  resetStrictCache,
  STRICT_EARLIEST,
  strictModeActive,
  strictSetting,
} from "../order-status-strict";
import { formatAdminNotice } from "../notify-format";
import { refusedNotice, REFUSED_ALERT_STREAM, sweepRefusedMoves, type RefusedAlertDb } from "../order-status-refused";

const BEFORE = new Date("2026-12-20T20:59:00Z");
const AFTER = new Date("2026-12-21T09:00:00Z");

function fakeDb(input: { dirty?: boolean; readable?: boolean } = {}) {
  const events: { type: string; idempotencyKey: string; payload: Record<string, unknown> }[] = [];
  const updates: unknown[] = [];
  let reads = 0;
  const db = {
    wbOrder: {
      updateMany: async (args: unknown) => { updates.push(args); return { count: 1 }; },
    },
    orderEvent: {
      create: async ({ data }: { data: { type: string; idempotencyKey: string; payload: Record<string, unknown> } }) => { events.push(data); return {}; },
      ...(input.readable === false
        ? {}
        : { findFirst: async () => { reads += 1; return input.dirty ? { id: "e1" } : null; } }),
    },
  };
  return { db, events, updates, reads: () => reads };
}

const UNEXPECTED = { orderId: "o1", from: "COMPLETED", to: "REJECTED", actor: "worker:test" } as const;
const EXPECTED = { orderId: "o1", from: "PENDING", to: "IN_PROGRESS", actor: "worker:test" } as const;

const ENV = process.env.ORDER_STATUS_STRICT;
beforeEach(() => {
  resetStrictCache();
  delete process.env.ORDER_STATUS_STRICT;
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(() => {
  if (ENV === undefined) delete process.env.ORDER_STATUS_STRICT;
  else process.env.ORDER_STATUS_STRICT = ENV;
});

describe("когда строго", () => {
  it("дата — 21.12.2026 00:00 МСК", () => {
    expect(STRICT_EARLIEST.toISOString()).toBe("2026-12-20T21:00:00.000Z");
  });

  it("до даты — мягко, журнал не читаем", async () => {
    const f = fakeDb();
    expect(await strictModeActive(f.db, BEFORE)).toBe(false);
    expect(f.reads()).toBe(0);
  });

  it("после даты: чистая неделя — строго, грязная — мягко", async () => {
    expect(await strictModeActive(fakeDb().db, AFTER)).toBe(true);
    resetStrictCache();
    expect(await strictModeActive(fakeDb({ dirty: true }).db, AFTER)).toBe(false);
  });

  it("вывод живёт час: второй вызов журнал не читает", async () => {
    const f = fakeDb();
    await strictModeActive(f.db, AFTER);
    await strictModeActive(f.db, new Date(AFTER.getTime() + 30 * 60_000));
    expect(f.reads()).toBe(1);
    await strictModeActive(f.db, new Date(AFTER.getTime() + 61 * 60_000));
    expect(f.reads()).toBe(2);
  });

  it("журнал не прочитать (транзакция, мок) — мягко", async () => {
    expect(await strictModeActive(fakeDb({ readable: false }).db, AFTER)).toBe(false);
  });

  it("выключатель: off — всегда мягко, on — строго и до даты", async () => {
    process.env.ORDER_STATUS_STRICT = "off";
    expect(strictSetting()).toBe("off");
    expect(await strictModeActive(fakeDb().db, AFTER)).toBe(false);
    process.env.ORDER_STATUS_STRICT = "ON";
    expect(await strictModeActive(fakeDb({ dirty: true }).db, BEFORE)).toBe(true);
    process.env.ORDER_STATUS_STRICT = "что-то";
    expect(strictSetting()).toBe("auto");
  });
});

describe("moveOrder в строгом режиме", () => {
  it("до даты неожиданный переход проходит с пометкой (как сейчас)", async () => {
    const f = fakeDb();
    const r = await moveOrder(f.db, { ...UNEXPECTED, now: BEFORE });
    expect(r).toMatchObject({ moved: true, unexpected: true });
    expect(f.events[0].payload.unexpected).toBe(true);
  });

  it("после даты: отказ, журнал отказа, процесс сразу мягкий", async () => {
    const f = fakeDb();
    const r = await moveOrder(f.db, { ...UNEXPECTED, now: AFTER });
    expect(r).toEqual({ moved: false, unexpected: true, count: 0 });
    expect(f.updates).toHaveLength(0);
    expect(f.events).toHaveLength(1);
    expect(f.events[0].type).toBe(ORDER_STATUS_REFUSED_EVENT);
    expect(f.events[0].payload).toMatchObject({ from: "COMPLETED", to: "REJECTED", actor: "worker:test" });
    // Первый же забытый законный путь не останавливает выкуп: повтор проходит.
    const again = await moveOrder(f.db, { ...UNEXPECTED, now: new Date(AFTER.getTime() + 60_000) });
    expect(again.moved).toBe(true);
  });

  it("ожидаемый переход журнал не читает и проходит", async () => {
    const f = fakeDb();
    expect((await moveOrder(f.db, { ...EXPECTED, now: AFTER })).moved).toBe(true);
    expect(f.reads()).toBe(0);
  });

  it("ручной перенос админа — в любую сторону и строгость не касается", async () => {
    const f = fakeDb();
    const r = await moveOrder(f.db, { ...UNEXPECTED, actor: "admin:Вадим", now: AFTER });
    expect(r).toMatchObject({ moved: true, unexpected: false });
  });

  it("явный strict: false у вызова — мягко и после даты", async () => {
    const f = fakeDb();
    expect((await moveOrder(f.db, { ...UNEXPECTED, strict: false, now: AFTER })).moved).toBe(true);
  });
});

describe("крон отказов", () => {
  function cronDb(events: { id: string; createdAt: Date; payload: unknown; order: { wbCode: string } | null }[], cursor: string | null) {
    const state = { cursor };
    const db = {
      orderEvent: {
        findMany: async ({ where }: { where: { createdAt: { gt: Date } } }) =>
          events.filter((e) => e.createdAt > where.createdAt.gt).sort((a, b) => +a.createdAt - +b.createdAt),
      },
      wbSyncCursor: {
        findUnique: async () => (state.cursor === null ? null : { cursor: state.cursor }),
        upsert: async ({ where, update }: { where: { stream: string }; update: { cursor: string } }) => {
          expect(where.stream).toBe(REFUSED_ALERT_STREAM);
          state.cursor = update.cursor;
          return {};
        },
      },
    };
    return { db: db as unknown as RefusedAlertDb, state };
  }

  it("новые отказы — карточки; повторный проход ничего не шлёт", async () => {
    const now = new Date("2026-12-21T10:00:00Z");
    const events = [
      { id: "e1", createdAt: new Date("2026-12-21T09:58:00Z"), payload: { from: "COMPLETED", to: "REJECTED", actor: "worker:x" }, order: { wbCode: "ABC1234" } },
    ];
    const { db } = cronDb(events, "2026-12-21T09:00:00.000Z");
    const sent: string[] = [];
    expect(await sweepRefusedMoves(db, async (notice, opts) => { sent.push(formatAdminNotice(notice)); expect(opts.code).toBe("ABC1234"); }, now)).toBe(1);
    expect(sent[0]).toContain("ABC1234");
    expect(sent[0]).toContain("выкуплен → отклонён");
    expect(await sweepRefusedMoves(db, async (notice) => { sent.push(formatAdminNotice(notice)); }, now)).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("первый проход без курсора — только последние сутки", async () => {
    const now = new Date("2026-12-21T10:00:00Z");
    const events = [
      { id: "old", createdAt: new Date("2026-12-19T10:00:00Z"), payload: { to: "PENDING", actor: "a" }, order: null },
    ];
    const { db, state } = cronDb(events, null);
    expect(await sweepRefusedMoves(db, async () => undefined, now)).toBe(0);
    expect(state.cursor).not.toBeNull();
  });

  it("карточка без голых < > (Telegram отклонил бы HTML)", () => {
    const text = formatAdminNotice(refusedNotice({ wbCode: "A<B", from: "PENDING", to: "COMPLETED", actor: "worker:<x>", reason: "a&b" }));
    expect(text).toContain("A&lt;B");
    expect(text).toContain("worker:&lt;x&gt;");
    expect(text).toContain("a&amp;b");
  });
});
