/* ─────────────────────────────────────────────────────────────────────────────
   Строгий режим переходов статуса — по решению владельца (13.12.2026, п. 9):
   «не раньше 21.12 и только после недели чистого лога».

   До 21.12.2026 00:00 МСК `moveOrder()` мягкий: неожиданный переход пишется в
   журнал с `unexpected: true`, но проходит. С этой даты режим включается сам,
   если за последние 7 дней в журнале нет ни одного неожиданного перехода и ни
   одного отказа. Проверка — раз в час на процесс (Web и боты считают сами).

   Строгий режим отказывает в неожиданном переходе: статус не пишется, в журнал
   заказа ложится `ORDER_STATUS_REFUSED`, крон TG шлёт админам в «Сделать».
   Отказ сам делает журнал «грязным» — до новой чистой недели режим снова
   мягкий (а в этом процессе — сразу): первый же забытый законный путь не
   остановит выкуп, но и не пройдёт молча.

   Ручные переносы админа (`actor: admin:…`) разрешены всегда. Пачки
   `planOrderMove()` в `$transaction([...])` строгость не проверяют — их
   неожиданный переход пишется с `unexpected: true` и тоже сбрасывает неделю.

   Аварийный выключатель — env `ORDER_STATUS_STRICT`: `off` — всегда мягко,
   `on` — строго без условий (для проверки), иначе — по правилу выше.
   ───────────────────────────────────────────────────────────────────────── */

/** 21.12.2026 00:00 МСК. */
export const STRICT_EARLIEST = new Date("2026-12-20T21:00:00Z");
/** «Неделя чистого лога». */
export const STRICT_CLEAN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Как часто процесс перепроверяет журнал. */
export const STRICT_RECHECK_MS = 60 * 60 * 1000;

export const ORDER_STATUS_REFUSED_EVENT = "ORDER_STATUS_REFUSED";

export type StrictSetting = "auto" | "on" | "off";

export function strictSetting(env: string | undefined = process.env.ORDER_STATUS_STRICT): StrictSetting {
  const v = env?.trim().toLowerCase();
  return v === "on" || v === "off" ? v : "auto";
}

/** Журнал: нужен только поиск. Транзакции и моки без `findFirst` — всегда мягко. */
export type StrictDb = {
  orderEvent: { findFirst?: (args: never) => Promise<unknown> };
};

let cached: { at: number; strict: boolean } | null = null;

/** Для тестов и для отказа: сбросить вывод процесса. */
export function resetStrictCache(next: { at: number; strict: boolean } | null = null): void {
  cached = next;
}

/** Отказ в этом процессе — сразу мягко, до следующей проверки журнала. */
export function noteStrictRefusal(now = new Date()): void {
  cached = { at: now.getTime(), strict: false };
}

/** Есть ли в журнале за окно неожиданный переход или отказ. `null` — не смогли прочитать. */
export async function dirtyLogSince(db: StrictDb, since: Date): Promise<boolean | null> {
  const find = db.orderEvent.findFirst;
  if (typeof find !== "function") return null;
  try {
    const hit = await (find as (args: unknown) => Promise<unknown>).call(db.orderEvent, {
      where: {
        createdAt: { gte: since },
        OR: [
          { type: "ORDER_STATUS_CHANGED", payload: { path: ["unexpected"], equals: true } },
          { type: ORDER_STATUS_REFUSED_EVENT },
        ],
      },
      select: { id: true },
    });
    return Boolean(hit);
  } catch {
    return null;
  }
}

/** Строгий ли сейчас `moveOrder()` (если вызывающий не сказал явно). */
export async function strictModeActive(db: StrictDb, now = new Date()): Promise<boolean> {
  const setting = strictSetting();
  if (setting === "off") return false;
  if (setting === "on") return true;
  if (now.getTime() < STRICT_EARLIEST.getTime()) return false;
  if (cached && now.getTime() - cached.at < STRICT_RECHECK_MS) return cached.strict;
  const dirty = await dirtyLogSince(db, new Date(now.getTime() - STRICT_CLEAN_WINDOW_MS));
  // Не прочитали журнал — мягко и без кэша: строгость только по доказанной чистой неделе.
  if (dirty === null) return false;
  cached = { at: now.getTime(), strict: !dirty };
  return cached.strict;
}
