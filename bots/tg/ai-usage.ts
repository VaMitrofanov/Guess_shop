/* Расход токенов ИИ по дням и моделям (28.11.2026). Раньше токены писались
   только в лог контейнера и пропадали с каждым деплоем — расход было не посчитать.
   Копим в памяти, раз в минуту сливаем в `WbSyncCursor(ai-usage)`. */

import { db } from "../shared/db";
import { updateCursorJson } from "../shared/cursor-json";

const STREAM = "ai-usage";
const MSK = 3 * 3_600_000;

/** $ за 1M токенов: вход / выход (ноябрь 2026). Кэш: чтение 0.1×, запись на час 2× входа. */
export const PRICES: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
};

type Bucket = { calls: number; in: number; out: number; cr: number; cw: number };
type Days = Record<string, Record<string, Bucket>>;

let pending: Days = {};
/** Ушло в базу, но ещё не подтверждено: в счёт дня входит, пока идёт запись. */
let inFlight: Days = {};
let timer: NodeJS.Timeout | null = null;

export const mskDay = (t = Date.now()) => new Date(t + MSK).toISOString().slice(0, 10);

/** Траты за сегодняшний день МСК: база из строки расхода + всё, что записали после её чтения. */
let today = { day: "", base: 0, add: 0, readAt: 0 };
/** Модель зовут два процесса — бот и фоновые задачи: чужие траты видим не позже чем через минуту. */
const REREAD_MS = 60_000;

export function recordUsage(model: string, input: number, output: number, cacheRead: number, cacheWrite: number): void {
  const day = mskDay();
  const b = ((pending[day] ??= {})[model] ??= { calls: 0, in: 0, out: 0, cr: 0, cw: 0 });
  b.calls++; b.in += input; b.out += output; b.cr += cacheRead; b.cw += cacheWrite;
  if (today.day === day) today.add += bucketCost(model, { calls: 1, in: input, out: output, cr: cacheRead, cw: cacheWrite });
  if (!timer) {
    timer = setTimeout(() => { timer = null; void flushUsage(); }, 60_000);
    timer.unref?.();
  }
}

/**
 * Сколько ИИ потратил сегодня (МСК), $ — для дневного лимита (`ai-budget.ts`, 13.12.2026).
 * Раз в минуту читаем записанное всеми процессами, между чтениями прибавляем своё.
 */
export async function spentTodayUsd(): Promise<number> {
  const day = mskDay();
  if (today.day !== day || Date.now() - today.readAt > REREAD_MS) {
    const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => undefined);
    // База не ответила — остаёмся на том, что знаем, а не считаем день пустым.
    if (row === undefined && today.day === day) return today.base + today.add;
    const saved = (((row?.metadata ?? {}) as { days?: Days }).days ?? {})[day] ?? {};
    today = { day, base: dayCost(saved) + dayCost(pending[day]) + dayCost(inFlight[day]), add: 0, readAt: Date.now() };
  }
  return today.base + today.add;
}

const dayCost = (models: Record<string, Bucket> = {}) => Object.entries(models).reduce((s, [m, b]) => s + bucketCost(m, b), 0);

/** Расход одного дня из строки, $ (для `/ai_budget`: «вчера»). */
export async function spentOnDayUsd(day: string): Promise<number> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  return dayCost((((row?.metadata ?? {}) as { days?: Days }).days ?? {})[day]);
}

function addDays(into: Days, from: Days): Days {
  for (const [day, models] of Object.entries(from)) {
    for (const [m, b] of Object.entries(models)) {
      const cur = ((into[day] ??= {})[m] ??= { calls: 0, in: 0, out: 0, cr: 0, cw: 0 });
      cur.calls += b.calls; cur.in += b.in; cur.out += b.out; cur.cr += b.cr; cur.cw += b.cw;
    }
  }
  return into;
}

/** Дописать траты в базу: раз в минуту и перед остановкой. Не вышло — вернутся в следующую запись. */
export async function flushUsage(): Promise<void> {
  if (Object.keys(pending).length === 0) return;
  const add = pending;
  pending = {};
  inFlight = addDays(inFlight, add);
  try {
    await updateCursorJson<{ days?: Days }>(db, STREAM, (meta) => {
      const days = addDays(meta.days ?? {}, add);
      const keep = Object.keys(days).sort().slice(-90);
      return { days: Object.fromEntries(keep.map((d) => [d, days[d]])) };
    });
  } catch (e) {
    pending = addDays(pending, add);
    console.warn("[ai-usage] не записал:", e instanceof Error ? e.message : e);
  } finally {
    inFlight = {};
  }
}

export function bucketCost(model: string, b: Bucket): number {
  const p = PRICES[model] ?? { in: 4, out: 20 };
  return (b.in * p.in + b.out * p.out + b.cr * p.in * 0.1 + b.cw * p.in * 2) / 1_000_000;
}

/** «ИИ вчера: $0.42 (Haiku 31 · $0.05, Sonnet 6 · $0.12, Opus 1 · $0.25)». */
export async function usageLine(day: string): Promise<string> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  const models = (((row?.metadata ?? {}) as { days?: Days }).days ?? {})[day];
  if (!models) return "";
  const parts = Object.entries(models).map(([m, b]) => ({ name: m.replace("claude-", "").replace(/-\d.*$/, ""), calls: b.calls, cost: bucketCost(m, b) }));
  const total = parts.reduce((s, p) => s + p.cost, 0);
  return `💵 ИИ за сутки: $${total.toFixed(2)} (${parts.map((p) => `${p.name} ${p.calls} · $${p.cost.toFixed(2)}`).join(", ")})`;
}
