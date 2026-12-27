/* ─────────────────────────────────────────────────────────────────────────────
   JSON-строки WbSyncCursor без потерянных записей (13.12.2026, решение 10).

   Счётчики и списки в `WbSyncCursor.metadata` писали «прочитал → поправил →
   записал». Писателей несколько и они работают одновременно: TG-бот, ВК-бот и
   сайт, а внутри процесса — параллельные обработчики. Второй писатель
   затирал то, что успел дописать первый:
   • библиотека примеров ИИ (`ai-examples`) — её пополняют и TG, и ВК;
   • счётчики уведов (`notice-stats`) — их сбрасывают три процесса;
   • карта «ответ на увед → заказ» (`wb-reply-map`) — уведы уходят пачкой;
   • очередь «Фичи и баги» — новая запись и проход воркера в одну секунду.

   Теперь правка идёт в транзакции под замком на поток:
   `pg_advisory_xact_lock(hashtext(stream))` — второй писатель ждёт первого и
   читает уже его результат. Замок снимается сам с концом транзакции, строки
   может ещё не быть — замок на имя потока работает и тогда.
   ───────────────────────────────────────────────────────────────────────── */

export type CursorMeta = Record<string, unknown>;

export type CursorTx = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  wbSyncCursor: {
    findUnique(args: { where: { stream: string }; select: { metadata: true } }): Promise<{ metadata: unknown } | null>;
    upsert(args: { where: { stream: string }; create: { stream: string; metadata: never }; update: { metadata: never } }): Promise<unknown>;
  };
};

export type CursorJsonDb = {
  $transaction<T>(fn: (tx: CursorTx) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
};

/** Сколько ждать замка и сколько длится правка, мс. Правки — миллисекунды; запас на дальний маршрут РФ → база. */
export const CURSOR_LOCK_WAIT_MS = 10_000;
export const CURSOR_TX_TIMEOUT_MS = 15_000;

function asMeta(value: unknown): CursorMeta {
  return value && typeof value === "object" && !Array.isArray(value) ? structuredClone(value as CursorMeta) : {};
}

/**
 * Поправить JSON потока атомарно. `mutate` получает копию текущего значения
 * и возвращает новое (или правит копию и ничего не возвращает). Значение,
 * которое вернула функция, и записано. Вернула `null` — ничего не пишем: строка
 * остаётся как была, а несуществующая не появляется.
 */
export async function updateCursorJson<T extends CursorMeta = CursorMeta>(
  db: CursorJsonDb,
  stream: string,
  mutate: (current: T) => T | void | null,
): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${stream}))`;
    const row = await tx.wbSyncCursor.findUnique({ where: { stream }, select: { metadata: true } });
    const current = asMeta(row?.metadata) as T;
    const changed = mutate(current);
    if (changed === null) return current;
    const next = (changed ?? current) as T;
    await tx.wbSyncCursor.upsert({
      where: { stream },
      create: { stream, metadata: next as never },
      update: { metadata: next as never },
    });
    return next;
  }, { maxWait: CURSOR_LOCK_WAIT_MS, timeout: CURSOR_TX_TIMEOUT_MS });
}
