/* ─────────────────────────────────────────────────────────────────────────────
   Шаг клиента переживает выкат (Волна 2 «один сценарий», 14.12.2026).

   Боты держали шаг «ждём ключ» и последнюю просьбу по ключу только в памяти
   процесса. Выкат — почти каждый день — и бот забывал, что человек на шаге
   ключа и о чём его просили: скриншот или «не получается» уходили общим
   маршрутом, повтор просьбы — общим «пришлите ключ».

   Теперь такие карты пишутся сквозь память в базу: строка `WbSyncCursor` на
   человека (`key-step:tg:<id>`) — без новой таблицы и миграции. На старте бот
   поднимает их обратно (`hydrate`), просроченные удаляет.

   Интерфейс — обычный `Map`: роутеры читают его синхронно, как и раньше.
   Запись в базу — фоном и по очереди на одного человека (set → delete не
   переставятся). База недоступна — бот работает на памяти, как до 14.12.
   Ключ Roblox сюда не попадает: только код заказа, номинал, ник и просьба.

   Шаг, который роутер правит «на месте» (`flow.step = "summary"` — мастер
   прямого заказа), `set` не видит: такие правки подбирает `sync()` — бот
   зовёт его раз в несколько секунд и перед остановкой (`saveDurable`).
   ───────────────────────────────────────────────────────────────────────── */

export type DurableDb = {
  wbSyncCursor: {
    upsert(args: {
      where: { stream: string };
      create: { stream: string; metadata: never };
      update: { metadata: never };
    }): Promise<unknown>;
    deleteMany(args: { where: { stream: string | { in: string[] } } }): Promise<unknown>;
    findMany(args: {
      where: { stream: { startsWith: string } };
      select: { stream: true; metadata: true };
    }): Promise<Array<{ stream: string; metadata: unknown }>>;
  };
};

export interface DurableMapOptions<K, V> {
  /** Префикс потока: `key-step:tg` → строки `key-step:tg:<id>`. */
  prefix: string;
  /** Сколько живёт запись после последней правки, мс: на подъёме старше — удаляем. */
  ttlMs: number;
  parseKey(raw: string): K | null;
  /** Форма значения из базы: чужое или битое — null, такую строку удаляем. */
  parseValue(raw: unknown): V | null;
  now?: () => number;
}

/** Сколько записей держим в базе на одну карту — защита от разрастания. */
export const DURABLE_MAP_MAX_ROWS = 5_000;

type Stored = { v: unknown; at: number };

function asStored(raw: unknown): Stored | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as { v?: unknown; at?: unknown };
  return typeof row.at === "number" && Number.isFinite(row.at) && "v" in row ? { v: row.v, at: row.at } : null;
}

export class DurableMap<K extends string | number, V> extends Map<K, V> {
  private db: DurableDb | null = null;
  private readonly queue = new Map<string, Promise<void>>();
  // Повторяем только последнюю операцию по каждому шагу, включая удаление.
  private readonly failed = new Map<string, (db: DurableDb) => Promise<unknown>>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private readonly opts: DurableMapOptions<K, V>;
  /** Что лежит в базе по каждому человеку (JSON) — `sync()` пишет только изменённое. */
  private readonly written = new Map<K, string>();

  constructor(opts: DurableMapOptions<K, V>) {
    super();
    this.opts = opts;
  }

  private stream(key: K): string {
    return `${this.opts.prefix}:${String(key)}`;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Правки одного человека — строго по очереди: set → delete не переставятся. */
  private enqueue(stream: string, op: (db: DurableDb) => Promise<unknown>): void {
    const db = this.db;
    if (!db) return;
    this.failed.delete(stream);
    const prev = this.queue.get(stream) ?? Promise.resolve();
    const next = prev
      .then(() => op(db))
      .then(() => undefined, (error: unknown) => {
        if (this.queue.get(stream) === next) {
          this.failed.set(stream, op);
          if (!this.retryTimer) {
            this.retryTimer = setTimeout(() => {
              this.retryTimer = undefined;
              this.retryFailed();
            }, 5000);
            this.retryTimer.unref?.();
          }
        }
        console.warn(`[durable-map] ${this.opts.prefix}: не записано —`, error instanceof Error ? error.message : error);
      });
    this.queue.set(stream, next);
    void next.finally(() => {
      if (this.queue.get(stream) === next) this.queue.delete(stream);
    });
  }

  private retryFailed(): number {
    const count = this.failed.size;
    for (const [stream, op] of this.failed) this.enqueue(stream, op);
    return count;
  }

  override set(key: K, value: V): this {
    super.set(key, value);
    // До `attach` (конструктор Map, тесты без базы) пишем только в память.
    if (this.db) this.persist(key, value);
    return this;
  }

  /** Записать значение в базу снимком: правка после записи в эту строку не попадёт. */
  private persist(key: K, value: V, known?: string): void {
    let json: string;
    try {
      json = known ?? JSON.stringify(value) ?? "null";
    } catch (error) {
      console.warn(`[durable-map] ${this.opts.prefix}: значение не сериализуется —`, error instanceof Error ? error.message : error);
      return;
    }
    this.written.set(key, json);
    const stream = this.stream(key);
    const metadata = { v: JSON.parse(json) as unknown, at: this.now() } as never;
    this.enqueue(stream, (db) => db.wbSyncCursor.upsert({ where: { stream }, create: { stream, metadata }, update: { metadata } }));
  }

  /**
   * Дописать в базу правки «на месте»: значение изменилось после `set` — пишем
   * заново. Возвращает, сколько записей ушло. Без базы — ничего.
   */
  sync(): number {
    if (!this.db) return 0;
    let changed = this.retryFailed();
    for (const [key, value] of super.entries()) {
      let json: string;
      try {
        json = JSON.stringify(value) ?? "null";
      } catch {
        continue;
      }
      if (this.written.get(key) === json) continue;
      this.persist(key, value, json);
      changed += 1;
    }
    return changed;
  }

  override delete(key: K): boolean {
    this.written.delete(key);
    const had = super.delete(key);
    // Нет в памяти — нет и в базе: после подъёма память — главная копия.
    if (had && this.db) {
      const stream = this.stream(key);
      this.enqueue(stream, (db) => db.wbSyncCursor.deleteMany({ where: { stream } }));
    }
    return had;
  }

  /** Подключить базу: дальше каждая правка пишется и туда. */
  attach(db: DurableDb): this {
    this.db = db;
    return this;
  }

  /**
   * Подключить базу и поднять сохранённое. Свежее в памяти (успели записать
   * за секунды старта) не перетираем. Возвращает, сколько записей поднято.
   */
  async hydrate(db: DurableDb): Promise<number> {
    this.attach(db);
    const rows = await db.wbSyncCursor.findMany({
      where: { stream: { startsWith: `${this.opts.prefix}:` } },
      select: { stream: true, metadata: true },
    });
    const now = this.now();
    const stale: string[] = [];
    const fresh: Array<{ key: K; value: V; at: number }> = [];
    for (const row of rows) {
      const key = this.opts.parseKey(row.stream.slice(this.opts.prefix.length + 1));
      const stored = asStored(row.metadata);
      const value = stored ? this.opts.parseValue(stored.v) : null;
      if (key === null || !stored || value === null || now - stored.at > this.opts.ttlMs) {
        stale.push(row.stream);
        continue;
      }
      fresh.push({ key, value, at: stored.at });
    }
    // Свежие первыми; лишнее сверх потолка — в удаление.
    fresh.sort((a, b) => b.at - a.at);
    for (const extra of fresh.splice(DURABLE_MAP_MAX_ROWS)) stale.push(this.stream(extra.key));
    let loaded = 0;
    for (const { key, value } of fresh) {
      if (super.has(key)) continue;
      super.set(key, value);
      this.written.set(key, JSON.stringify(value) ?? "null");
      loaded += 1;
    }
    if (stale.length) {
      await db.wbSyncCursor.deleteMany({ where: { stream: { in: stale } } }).catch((error: unknown) => {
        console.warn(`[durable-map] ${this.opts.prefix}: просроченное не удалено —`, error instanceof Error ? error.message : error);
      });
    }
    return loaded;
  }

  /** Дождаться фоновых записей (тесты и аккуратная остановка). */
  async flush(): Promise<void> {
    await Promise.all([...this.queue.values()]);
    if (this.retryFailed()) await Promise.all([...this.queue.values()]);
  }
}

/** Карта шага с копией в базе — для общих `syncDurable` / `saveDurable`. */
export interface DurableSyncable {
  sync(): number;
  flush(): Promise<void>;
}

/** Подобрать правки «на месте» во всех картах (`sync`). Сколько записей ушло. */
export function syncDurable(maps: ReadonlyArray<DurableSyncable>): number {
  let changed = 0;
  for (const map of maps) changed += map.sync();
  return changed;
}

/**
 * Перед остановкой бота: дописать правки и дождаться записи — но не дольше
 * `timeoutMs`, чтобы выкат не ждал базу.
 */
export async function saveDurable(maps: ReadonlyArray<DurableSyncable>, timeoutMs = 3_000): Promise<void> {
  syncDurable(maps);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(maps.map((map) => map.flush())),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  if (timer) clearTimeout(timer);
}

/** Числовой id человека из хвоста потока (TG и ВК). */
export function parseUserIdKey(raw: string): number | null {
  if (!/^\d{1,20}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
