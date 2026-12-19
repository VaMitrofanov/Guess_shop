/* ─────────────────────────────────────────────────────────────────────────────
   Кэш сущностей GramJS без утечки (13.12.2026).

   TG-бот падал по памяти примерно раз в 38 часов (`--max-old-space-size=256`).
   Замер живого процесса 13.12: через час после старта в куче лежит Set на
   13 346 строк `[id, hash, username, phone, name]` — кэш сессии GramJS
   (`MemorySession._entities`, telegram 2.26). Каждый ответ Telegram с людьми и
   чатами (диалоги воркера @RobloxBank_PA) кладёт туда НОВЫЕ массивы, а Set
   сравнивает массивы по ссылке — повторы не схлопываются, кэш растёт без конца:
   ~4 МБ в час, к 38-му часу куча упирается в лимит.

   GramJS трогает `_entities` только двумя способами: `add(row)` и перебор
   `for…of` (поиск по id, нику, телефону, имени). Подменяем Set объектом с тем
   же поведением, где на один id хранится одна — последняя — строка.
   ───────────────────────────────────────────────────────────────────────── */

type EntityRow = unknown[];

/** Set-подобный кэш строк сущностей: одна строка на id, свежая заменяет старую. */
export class EntityRowsById implements Iterable<EntityRow> {
  private readonly rows = new Map<string, EntityRow>();

  constructor(initial?: Iterable<EntityRow>) {
    if (initial) for (const row of initial) this.add(row);
  }

  add(row: EntityRow): this {
    if (!Array.isArray(row) || row.length === 0) return this;
    const key = String(row[0]);
    // Новая строка в конец: перебор GramJS находит самую свежую версию последней,
    // но поиск по id и так единственный — порядок важен только для ника/имени.
    this.rows.delete(key);
    this.rows.set(key, row);
    return this;
  }

  has(row: EntityRow): boolean {
    return Array.isArray(row) && this.rows.get(String(row[0])) === row;
  }

  delete(row: EntityRow): boolean {
    if (!this.has(row)) return false;
    return this.rows.delete(String(row[0]));
  }

  clear(): void {
    this.rows.clear();
  }

  get size(): number {
    return this.rows.size;
  }

  [Symbol.iterator](): Iterator<EntityRow> {
    return this.rows.values();
  }

  values(): IterableIterator<EntityRow> {
    return this.rows.values();
  }

  forEach(fn: (row: EntityRow, same: EntityRow, set: this) => void): void {
    for (const row of this.rows.values()) fn(row, row, this);
  }
}

/** Подменить кэш сущностей сессии GramJS (StringSession / MemorySession). */
export function dedupeSessionEntities(session: unknown): void {
  const s = session as { _entities?: Iterable<EntityRow> };
  if (!s || typeof s !== "object") return;
  if (s._entities instanceof EntityRowsById) return;
  s._entities = new EntityRowsById(s._entities ?? []);
}
