import { DurableMap, parseUserIdKey, type DurableDb } from "../durable-map";
import { KEY_STEP_TTL_MS, createKeyAskStore, durableKeyAsks, durableKeySteps, parseKeyStep } from "../key-wait";

type Row = { stream: string; metadata: unknown };

/** База из одной таблицы `WbSyncCursor` в памяти; журнал вызовов — по порядку. */
function fakeDb(rows: Row[] = [], opts: { slowUpsertMs?: number; failUpsert?: boolean } = {}) {
  const table = new Map(rows.map((r) => [r.stream, r.metadata]));
  const log: string[] = [];
  const db = {
    wbSyncCursor: {
      upsert: jest.fn(async (args: { where: { stream: string }; create: { metadata: unknown } }) => {
        if (opts.slowUpsertMs) await new Promise((r) => setTimeout(r, opts.slowUpsertMs));
        if (opts.failUpsert) throw new Error("db down");
        log.push(`upsert ${args.where.stream}`);
        table.set(args.where.stream, args.create.metadata);
      }),
      deleteMany: jest.fn(async (args: { where: { stream: string | { in: string[] } } }) => {
        const list = typeof args.where.stream === "string" ? [args.where.stream] : args.where.stream.in;
        for (const s of list) {
          log.push(`delete ${s}`);
          table.delete(s);
        }
      }),
      findMany: jest.fn(async (args: { where: { stream: { startsWith: string } } }) =>
        [...table.entries()]
          .filter(([stream]) => stream.startsWith(args.where.stream.startsWith))
          .map(([stream, metadata]) => ({ stream, metadata }))),
    },
  };
  return { db: db as unknown as DurableDb & typeof db, table, log };
}

const step = { wbCode: "AYCJDZJ", denomination: 800, nick: "Kid_1" };
const NOW = Date.parse("2026-12-14T12:00:00Z");

describe("DurableMap — шаг клиента переживает выкат", () => {
  it("без базы — обычная память, никаких записей", () => {
    const map = durableKeySteps("tg");
    map.set(1, step);
    expect(map.get(1)).toEqual(step);
    expect(map.delete(1)).toBe(true);
    expect(map.has(1)).toBe(false);
  });

  it("после подключения: set пишет строку на человека, delete её убирает — строго по очереди", async () => {
    const { db, table, log } = fakeDb([], { slowUpsertMs: 15 });
    const map = durableKeySteps("tg").attach(db);
    map.set(42, step);
    map.delete(42); // медленная запись не обгонит удаление
    await map.flush();
    expect(log).toEqual(["upsert key-step:tg:42", "delete key-step:tg:42"]);
    expect(table.size).toBe(0);
  });

  it("удаление того, чего нет в памяти, базу не трогает", async () => {
    const { db } = fakeDb();
    const map = durableKeySteps("tg").attach(db);
    expect(map.delete(7)).toBe(false);
    await map.flush();
    expect(db.wbSyncCursor.deleteMany).not.toHaveBeenCalled();
  });

  it("рестарт: новая карта поднимает шаг из базы, просроченное и битое удаляет", async () => {
    const { db, table } = fakeDb([
      { stream: "key-step:tg:42", metadata: { v: step, at: NOW - 60_000 } },
      { stream: "key-step:tg:43", metadata: { v: step, at: NOW - KEY_STEP_TTL_MS - 1 } }, // просрочен
      { stream: "key-step:tg:44", metadata: { v: { wbCode: "x" }, at: NOW } },              // битый
      { stream: "key-step:tg:abc", metadata: { v: step, at: NOW } },                         // чужой ключ
      { stream: "key-step:vk:42", metadata: { v: step, at: NOW } },                          // другой канал
    ]);
    const map = new DurableMap({ prefix: "key-step:tg", ttlMs: KEY_STEP_TTL_MS, parseKey: parseUserIdKey, parseValue: parseKeyStep, now: () => NOW });
    expect(await map.hydrate(db)).toBe(1);
    expect(map.get(42)).toEqual(step);
    expect([...table.keys()].sort()).toEqual(["key-step:tg:42", "key-step:vk:42"]);
  });

  it("свежее в памяти (успели за секунды старта) подъём не перетирает", async () => {
    const { db } = fakeDb([{ stream: "key-step:tg:42", metadata: { v: step, at: NOW } }]);
    const map = new DurableMap({ prefix: "key-step:tg", ttlMs: KEY_STEP_TTL_MS, parseKey: parseUserIdKey, parseValue: parseKeyStep, now: () => NOW });
    const fresher = { ...step, nick: "Other_2", soft: true };
    map.set(42, fresher);
    await map.hydrate(db);
    expect(map.get(42)).toEqual(fresher);
  });

  it("база упала — шаг остаётся в памяти, бот не падает", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const { db } = fakeDb([], { failUpsert: true });
    const map = durableKeySteps("vk").attach(db);
    map.set(5, step);
    await map.flush();
    expect(map.get(5)).toEqual(step);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("просьба по ключу переживает рестарт: повтор — про то же самое", async () => {
    const { db } = fakeDb();
    const before = durableKeyAsks("tg").attach(db);
    const store = createKeyAskStore(undefined, undefined, before);
    store.remember(42, { title: "Нет права universe", placeHelp: "добавьте universe:write тому же ключу" });
    expect(store.get(42)?.ask).toBe("universe");
    await before.flush();

    const after = durableKeyAsks("tg");
    await after.hydrate(db);
    const restored = createKeyAskStore(undefined, undefined, after);
    expect(restored.get(42)?.ask).toBe("universe");
    expect(restored.get(42)?.title).toBe("Нет права universe");
  });

  it("форма шага: ключ Roblox и мусор не проходят", () => {
    expect(parseKeyStep({ ...step, key: "secret" })).toEqual(step);
    expect(parseKeyStep({ ...step, soft: true })).toEqual({ ...step, soft: true });
    expect(parseKeyStep({ ...step, denomination: -5 })).toBeNull();
    expect(parseKeyStep({ ...step, nick: "" })).toBeNull();
    expect(parseKeyStep(null)).toBeNull();
    expect(parseUserIdKey("123")).toBe(123);
    expect(parseUserIdKey("12a")).toBeNull();
    expect(parseUserIdKey("0")).toBeNull();
  });
});

it("после временного сбоя повторяет запись и удаление", async () => {
  const { db } = fakeDb();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const m = durableKeySteps("tg").attach(db);
    (db.wbSyncCursor.upsert as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    m.set(7, step);
    await m.flush();
    const restored = durableKeySteps("tg");
    expect(await restored.hydrate(db)).toBe(1);
    (db.wbSyncCursor.deleteMany as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    restored.delete(7);
    await restored.flush();
    expect(await durableKeySteps("tg").hydrate(db)).toBe(0);
  } finally { warn.mockRestore(); }
});
