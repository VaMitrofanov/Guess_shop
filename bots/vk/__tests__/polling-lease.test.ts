/** Выкатка ВК-бота идёт внахлёст: слушать должна одна копия, и ни одно сообщение не теряется. */
import { InFlight, POLLING_STREAM, PollingLease, stopListening, type LeaseDb } from "../polling-lease";

type Row = { stream: string; leaseId: string | null; leaseUntil: Date | null; cursor: string | null; lastSuccessAt: Date | null };

/** Строка базы с теми же условиями, что пишет код. */
function fakeDb() {
  const row: Row = { stream: POLLING_STREAM, leaseId: null, leaseUntil: null, cursor: null, lastSuccessAt: null };
  let down = false;
  const matches = (where: Record<string, unknown>): boolean => Object.entries(where).every(([key, want]) => {
    if (key === "OR") return (want as Record<string, unknown>[]).some(matches);
    const has = row[key as keyof Row];
    if (want && typeof want === "object" && "lt" in want) return has instanceof Date && has < (want as { lt: Date }).lt;
    return has === want;
  });
  const db: LeaseDb = {
    wbSyncCursor: {
      createMany: async () => { if (down) throw new Error("база не отвечает"); },
      updateMany: async ({ where, data }) => {
        if (down) throw new Error("база не отвечает");
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      findUnique: async () => ({ cursor: row.cursor, lastSuccessAt: row.lastSuccessAt }),
    },
  };
  return { db, row, setDown: (v: boolean) => { down = v; } };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-27T12:00:00Z") });
  for (const method of ["log", "warn"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

/** Копия бота: получила право слушать или ещё ждёт. */
function copy(db: LeaseDb) {
  const lease = new PollingLease(db);
  const state: { ts: number | null | "ждёт" } = { ts: "ждёт" };
  void lease.take().then((ts) => { state.ts = ts; });
  return { lease, state };
}

it("новая копия ждёт, пока старая слушает, и продолжает с её события", async () => {
  const { db } = fakeDb();
  const old = copy(db);
  await jest.advanceTimersByTimeAsync(0);
  expect(old.state.ts).toBeNull(); // первый запуск — с новых сообщений
  let ts = 100;
  old.lease.hold(() => ts, () => { throw new Error("право не терялось"); });

  const fresh = copy(db);
  ts = 140;
  await jest.advanceTimersByTimeAsync(5 * 60_000);
  expect(fresh.state.ts).toBe("ждёт");

  await old.lease.release(145);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(fresh.state.ts).toBe(145);
});

it("старая упала — новая берёт право через 20 секунд и не теряет сообщения", async () => {
  const { db, row } = fakeDb();
  Object.assign(row, { leaseId: "умершая", leaseUntil: new Date(Date.now() + 20_000), cursor: "77", lastSuccessAt: new Date() });
  const fresh = copy(db);
  await jest.advanceTimersByTimeAsync(19_000);
  expect(fresh.state.ts).toBe("ждёт");
  await jest.advanceTimersByTimeAsync(3_000);
  expect(fresh.state.ts).toBe(77);
});

it("ВК никто не слушал больше часа — начинаем с новых сообщений", async () => {
  const { db, row } = fakeDb();
  Object.assign(row, { cursor: "77", lastSuccessAt: new Date(Date.now() - 61 * 60_000) });
  const fresh = copy(db);
  await jest.advanceTimersByTimeAsync(0);
  expect(fresh.state.ts).toBeNull();
});

it("базы нет — новая ждёт её, а та, что слушает, продолжает", async () => {
  const { db, setDown } = fakeDb();
  const old = copy(db);
  await jest.advanceTimersByTimeAsync(0);
  const lost = jest.fn();
  old.lease.hold(() => 5, lost);
  setDown(true);
  const fresh = copy(db);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(lost).not.toHaveBeenCalled();
  expect(fresh.state.ts).toBe("ждёт");
});

it("право забрала другая копия — замолкаем один раз", async () => {
  const { db, row } = fakeDb();
  const old = copy(db);
  await jest.advanceTimersByTimeAsync(0);
  const lost = jest.fn();
  old.lease.hold(() => 5, lost);
  row.leaseId = "другая";
  await jest.advanceTimersByTimeAsync(30_000);
  expect(lost).toHaveBeenCalledTimes(1);
});

it("после остановки ответ на висящий запрос не обрабатываем: событие получит следующая копия", () => {
  const handled: unknown[] = [];
  const transport = {
    ts: 300,
    handler: (update: unknown) => { handled.push(update); },
    subscribe(handler: (update: unknown) => void) { this.handler = handler; },
  };
  const vk = { updates: { pollingTransport: transport, stop: async () => undefined } };
  expect(stopListening(vk as never)).toBe(300);
  transport.handler({ type: "message_new" });
  expect(handled).toEqual([]);
});

it("ждём обработчики, которые vk-io запустил и бросил", async () => {
  const inFlight = new InFlight();
  let answer = () => {};
  const failing = inFlight.track(null, () => Promise.reject(new Error("упал")));
  await expect(failing).rejects.toThrow("упал");
  void inFlight.track(null, () => new Promise<void>((resolve) => { answer = resolve; }));
  let done = false;
  void inFlight.done().then(() => { done = true; });
  await jest.advanceTimersByTimeAsync(1_000);
  expect(done).toBe(false);
  answer();
  await jest.advanceTimersByTimeAsync(0);
  expect(done).toBe(true);
});
