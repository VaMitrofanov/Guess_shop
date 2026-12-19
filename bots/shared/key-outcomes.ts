/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Исходы ключа Roblox — счётчик по причинам (15.11.2026).

   Владелец: «нужен ключ, рабочий на 100 %: единственная причина отказа —
   отсутствие плейса». Проверить это было нечем: успешные ключи лежат в
   `RobloxApiKey`, а отказы не писались нигде, и логи контейнера живут до
   следующего деплоя. Теперь каждый исход создания пасса по ключу (бот TG, ВК,
   сайт, админ) — строка в `RobloxKeyOutcome` (с 12.12.2026). До этого счётчик
   лежал JSON-ом в `WbSyncCursor` stream `key-outcomes` и писался «прочитал →
   изменил → записал»: два процесса одновременно — одна запись терялась.
   Старый JSON заморожен и читается как история (`loadKeyOutcomes`).
   Админ смотрит командой `/key_stats` в боте.

   Сам ключ сюда не попадает никогда — только код исхода, канал и ник.
   ───────────────────────────────────────────────────────────────────────── */

export const KEY_OUTCOMES_STREAM = "key-outcomes";
const KEEP_DAYS = 60;
const KEEP_RECENT = 80;

export type KeyOutcomeVia = "tg-bot" | "vk-bot" | "site" | "admin";

export interface KeyOutcomesState {
  days: Record<string, Record<string, number>>;
  /** `code` — код WB заказа (11.12.2026): исход ключа можно сверить с заказом. */
  recent: { at: string; via: KeyOutcomeVia; result: string; nick: string | null; code?: string | null }[];
}

type OutcomeRow = { via: string; result: string; nick: string | null; code: string | null; createdAt: Date };

type OutcomeWriter = {
  robloxKeyOutcome: { create(args: { data: Omit<OutcomeRow, "createdAt"> }): Promise<unknown> };
};

type OutcomeReader = {
  robloxKeyOutcome: {
    findMany(args: { where: { createdAt: { gte: Date } }; orderBy: { createdAt: "desc" } }): Promise<OutcomeRow[]>;
  };
  wbSyncCursor: { findUnique(args: { where: { stream: string } }): Promise<{ metadata: unknown } | null> };
};

/** Московская дата `YYYY-MM-DD`. */
export function mskDay(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

export function applyKeyOutcome(state: KeyOutcomesState | null | undefined, entry: { via: KeyOutcomeVia; result: string; nick?: string | null; code?: string | null }, now = new Date()): KeyOutcomesState {
  const days = { ...(state?.days ?? {}) };
  const day = mskDay(now);
  const bucket = { ...(days[day] ?? {}) };
  bucket[entry.result] = (bucket[entry.result] ?? 0) + 1;
  days[day] = bucket;
  const keep = Object.keys(days).sort().slice(-KEEP_DAYS);
  const trimmed: KeyOutcomesState["days"] = {};
  for (const key of keep) trimmed[key] = days[key];
  const recent = [{ at: now.toISOString(), via: entry.via, result: entry.result, nick: entry.nick ?? null, ...(entry.code ? { code: entry.code } : {}) }, ...(state?.recent ?? [])].slice(0, KEEP_RECENT);
  return { days: trimmed, recent };
}

/** Записать исход — одна строка, без чтения. Никогда не бросает: учёт не должен ломать выдачу пасса. */
export async function recordKeyOutcome(db: OutcomeWriter, entry: { via: KeyOutcomeVia; result: string; nick?: string | null; code?: string | null }): Promise<void> {
  try {
    await db.robloxKeyOutcome.create({
      data: { via: entry.via, result: entry.result, nick: entry.nick ?? null, code: entry.code ?? null },
    });
  } catch (error) {
    console.warn("[key-outcomes] не записано:", error instanceof Error ? error.message : error);
  }
}

/**
 * Исходы за `days` дней в прежней форме `{ days, recent }`: строки таблицы плюс
 * замороженный JSON до 12.12.2026. Двойного счёта нет — после выката JSON никто
 * не пишет.
 */
export async function loadKeyOutcomes(db: OutcomeReader, days = KEEP_DAYS, now = new Date()): Promise<KeyOutcomesState> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const [rows, legacy] = await Promise.all([
    db.robloxKeyOutcome.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: "desc" } }),
    db.wbSyncCursor.findUnique({ where: { stream: KEY_OUTCOMES_STREAM } }).catch(() => null),
  ]);
  return mergeKeyOutcomes((legacy?.metadata ?? null) as KeyOutcomesState | null, rows);
}

/** Сложить замороженный JSON и строки таблицы (свежие строки — первыми). */
export function mergeKeyOutcomes(legacy: KeyOutcomesState | null, rows: OutcomeRow[]): KeyOutcomesState {
  const daysAcc: KeyOutcomesState["days"] = {};
  for (const [day, bucket] of Object.entries(legacy?.days ?? {})) daysAcc[day] = { ...bucket };
  for (const row of rows) {
    const day = mskDay(row.createdAt);
    const bucket = (daysAcc[day] ??= {});
    bucket[row.result] = (bucket[row.result] ?? 0) + 1;
  }
  const fresh = rows.map((row) => ({
    at: row.createdAt.toISOString(),
    via: row.via as KeyOutcomeVia,
    result: row.result,
    nick: row.nick,
    ...(row.code ? { code: row.code } : {}),
  }));
  return { days: daysAcc, recent: [...fresh, ...(legacy?.recent ?? [])].slice(0, KEEP_RECENT) };
}

/** Сводка за N дней: всего, успехов, отказы по причинам (по убыванию). */
export function summarizeKeyOutcomes(state: KeyOutcomesState | null | undefined, days = 7, now = new Date()): { total: number; ok: number; failures: [string, number][] } {
  const from = mskDay(new Date(now.getTime() - (days - 1) * 86_400_000));
  const sums: Record<string, number> = {};
  for (const [day, bucket] of Object.entries(state?.days ?? {})) {
    if (day < from) continue;
    for (const [result, n] of Object.entries(bucket)) sums[result] = (sums[result] ?? 0) + n;
  }
  const total = Object.values(sums).reduce((a, b) => a + b, 0);
  const ok = sums.ok ?? 0;
  const failures = Object.entries(sums).filter(([result]) => result !== "ok").sort((a, b) => b[1] - a[1]);
  return { total, ok, failures };
}

/* Синк для движка в ботах: `gamepass-autocreate.ts` общий с сайтом и не знает
   про базу ботов — бот подключает запись при старте (`setKeyOutcomeSink`). */
type Sink = (entry: { result: string; nick: string | null; code?: string | null }) => void;
let sink: Sink | null = null;
export function setKeyOutcomeSink(next: Sink | null): void {
  sink = next;
}
export function emitKeyOutcome(entry: { result: string; nick: string | null; code?: string | null }): void {
  try { sink?.(entry); } catch { /* учёт не ломает выдачу */ }
}
