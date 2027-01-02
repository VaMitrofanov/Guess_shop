/** Расход ИИ пишут два процесса — бот и фоновые задачи: ничьё не теряется, лимит у них общий. */
let row: { metadata: unknown } | null = null;
let down = false;
jest.mock("../../shared/db", () => {
  const db = {
    wbSyncCursor: {
      findUnique: async () => { if (down) throw new Error("база не отвечает"); return row; },
      upsert: async ({ create }: { create: { metadata: unknown } }) => { row = { metadata: create.metadata }; },
    },
    $executeRaw: async () => 0,
    $transaction: async (run: (tx: unknown) => unknown) => { if (down) throw new Error("база не отвечает"); return run(db); },
  };
  return { db };
});

import { flushUsage, mskDay, recordUsage, spentTodayUsd } from "../ai-usage";

const SONNET = "claude-sonnet-5-5"; // 100 тыс. токенов ответа = $1
const bucket = (out: number) => ({ calls: 1, in: 0, out, cr: 0, cw: 0 });
const savedOut = () => (row?.metadata as { days: Record<string, Record<string, { out: number }>> }).days[mskDay()][SONNET].out;
/** Другой процесс дописал свои траты прямо в базу. */
const otherSpent = (out: number) => { row = { metadata: { days: { [mskDay()]: { [SONNET]: bucket(out) } } } }; };

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-27T12:00:00Z") });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it("чужие траты прибавляются, свои не считаются дважды ни до, ни после записи", async () => {
  otherSpent(100_000);
  expect(await spentTodayUsd()).toBeCloseTo(1);
  recordUsage(SONNET, 0, 50_000, 0, 0);
  expect(await spentTodayUsd()).toBeCloseTo(1.5);

  await flushUsage();
  expect(savedOut()).toBe(150_000);
  expect(await spentTodayUsd()).toBeCloseTo(1.5);

  // Второй процесс потратил ещё: через минуту лимит это видит.
  otherSpent(250_000);
  expect(await spentTodayUsd()).toBeCloseTo(1.5);
  await jest.advanceTimersByTimeAsync(61_000);
  expect(await spentTodayUsd()).toBeCloseTo(2.5);
});

it("база не ответила — траты ждут следующей записи, а лимит не обнуляется", async () => {
  jest.setSystemTime(new Date("2026-12-28T12:00:00Z"));
  expect(await spentTodayUsd()).toBeCloseTo(0);
  recordUsage(SONNET, 0, 100_000, 0, 0);
  down = true;
  await flushUsage();
  await jest.advanceTimersByTimeAsync(61_000);
  expect(await spentTodayUsd()).toBeCloseTo(1);
  down = false;
  await flushUsage();
  expect(savedOut()).toBe(100_000);
});
