import { updateCursorJson, type CursorJsonDb, type CursorTx } from "../cursor-json";

/**
 * Фейковая база с настоящей очерёдностью: транзакции на один поток идут по
 * одной, как под pg_advisory_xact_lock. Проверяем, что правки не теряются.
 */
function lockedDb(initial: Record<string, unknown> | null = null) {
  let metadata: unknown = initial;
  const statements: string[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  const tx: CursorTx = {
    $executeRaw: async (q: TemplateStringsArray, ...v: unknown[]) => { statements.push(q.join("?") + " " + JSON.stringify(v)); return 1; },
    wbSyncCursor: {
      findUnique: async () => (metadata ? { metadata: structuredClone(metadata) } : null),
      upsert: async (args) => { metadata = structuredClone(args.create.metadata as unknown); return {}; },
    },
  };
  const db: CursorJsonDb = {
    $transaction: <T>(fn: (t: CursorTx) => Promise<T>) => {
      const run = chain.then(() => fn(tx));
      chain = run.catch(() => undefined);
      return run;
    },
  };
  return { db, get: () => metadata, statements };
}

describe("JSON потока без потерянных записей (13.12.2026)", () => {
  it("сначала замок на имя потока, потом чтение и запись", async () => {
    const { db, statements, get } = lockedDb({ keep: 1 });
    await updateCursorJson(db, "notice-stats", (m) => ({ ...m, n: 1 }));
    expect(statements[0]).toContain("pg_advisory_xact_lock(hashtext(");
    expect(statements[0]).toContain('"notice-stats"');
    expect(get()).toEqual({ keep: 1, n: 1 });
  });

  it("сто одновременных прибавлений — ни одно не потерялось", async () => {
    const { db, get } = lockedDb();
    await Promise.all(Array.from({ length: 100 }, () =>
      updateCursorJson<{ n?: number }>(db, "s", (m) => ({ ...m, n: (m.n ?? 0) + 1 }))));
    expect(get()).toEqual({ n: 100 });
  });

  it("правка копии без return тоже записывается; строки ещё нет — начинаем с {}", async () => {
    const { db, get } = lockedDb(null);
    await updateCursorJson<{ list?: number[] }>(db, "s", (m) => { (m.list ??= []).push(7); });
    expect(get()).toEqual({ list: [7] });
  });

  it("вернули null — не пишем ничего, и строка не появляется", async () => {
    const empty = lockedDb(null);
    await updateCursorJson(empty.db, "s", () => null);
    expect(empty.get()).toBeNull();
    const full = lockedDb({ keep: 1 });
    await updateCursorJson(full.db, "s", () => null);
    expect(full.get()).toEqual({ keep: 1 });
  });
});
