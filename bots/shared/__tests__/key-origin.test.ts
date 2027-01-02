import { keyOriginOf, keyOriginStats, keyOriginWords, KEY_LINK_SINCE, manualStepsLast, storedKeyOrigin } from "../key-origin";
import { rememberRobloxApiKey, type RobloxApiKeyClient } from "../roblox-api-key-store";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "../key-scopes";

const OURS = [GAMEPASS_WRITE, UNIVERSE_WRITE];
const after = new Date("2026-12-25T15:55:00Z");
const before = new Date("2026-12-25T12:00:00Z");

describe("как сделан ключ: по ссылке или вручную (25.12.2026)", () => {
  it("ровно два наших права — по ссылке: форма ставит их сама", () => {
    expect(keyOriginOf({ scopes: OURS, createdAt: after })).toBe("link");
    expect(keyOriginOf({ scopes: [...OURS].reverse(), createdAt: after })).toBe("link");
  });

  it("не хватает права или есть лишнее — вручную: форма такого не даёт", () => {
    expect(keyOriginOf({ scopes: [GAMEPASS_WRITE], createdAt: after })).toBe("manual");
    expect(keyOriginOf({ scopes: [], createdAt: after })).toBe("manual");
    expect(keyOriginOf({ scopes: [...OURS, "game-pass:read"], createdAt: after })).toBe("manual");
    expect(keyOriginOf({ scopes: [GAMEPASS_WRITE, "universe.commerce-product:write"], createdAt: after })).toBe("manual");
  });

  it("права верные, но последними открывал шаги руками — вручную", () => {
    expect(keyOriginOf({ scopes: OURS, createdAt: after, stages: ["key-field", "key-5", "key-1", "key-form", "key-link"] })).toBe("manual");
    // Вернулся к форме после шагов руками — снова по ссылке.
    expect(keyOriginOf({ scopes: OURS, createdAt: after, stages: ["key-field", "key-form", "key-2", "key-1"] })).toBe("link");
    // Экран со ссылкой и поле ключа — не шаги руками.
    expect(manualStepsLast(["key-field", "key-link"])).toBe(false);
    expect(manualStepsLast([])).toBe(false);
  });

  it("не знаем — молчим: ключ старше ссылки или Roblox не ответил о правах", () => {
    expect(keyOriginOf({ scopes: OURS, createdAt: before })).toBeNull();
    expect(keyOriginOf({ scopes: null, createdAt: after })).toBeNull();
    expect(keyOriginWords(null)).toBeNull();
    expect(keyOriginWords("link")).toBe("по ссылке");
    expect(keyOriginWords("manual")).toBe("вручную");
  });

  it("записанный способ главнее прав: ключ, починенный руками, не станет «по ссылке»", () => {
    expect(storedKeyOrigin({ origin: "manual", scopes: OURS, introspectedAt: after, createdAt: after })).toBe("manual");
    expect(storedKeyOrigin({ origin: null, scopes: OURS, introspectedAt: after, createdAt: after })).toBe("link");
    expect(storedKeyOrigin({ scopes: [], introspectedAt: null, createdAt: after })).toBeNull();
  });

  it("/key_stats: сколько ключей каждым способом и по скольким есть геймпасс", () => {
    expect(keyOriginStats([
      { origin: "link", createdPasses: 1 }, { origin: "link", createdPasses: 2 }, { origin: "manual", createdPasses: 0 }, { origin: null, createdPasses: 3 },
    ])).toEqual(["🔗 По ссылке: 2, геймпасс создан — 2", "✍️ Вручную: 1, геймпасс создан — 0"]);
    expect(keyOriginStats([])).toEqual([]);
  });
});

describe("способ пишется один раз — при первом сохранении ключа", () => {
  const KEY = "Oc567XuPVUmyo8yc0PP27WLic2c3NZcAhUStwG1vt9m8+PhA";
  const env = process.env;
  const client = (row: Record<string, unknown> | null, stages: string[] = []) => {
    const create = jest.fn(async (args: { data: Record<string, unknown> }) => args.data);
    const update = jest.fn(async (args: { data: Record<string, unknown> }) => args.data);
    const findMany = jest.fn<Promise<{ payload: unknown }[]>, [{ where: Record<string, unknown> }]>(async () => stages.map((stage) => ({ payload: { stage } })));
    const db = { robloxApiKey: { findUnique: async () => row, findFirst: async () => null, create, update }, orderEvent: { findMany } };
    return { db: db as unknown as RobloxApiKeyClient, create, update, findMany };
  };
  beforeEach(() => {
    process.env = { ...env, WB_DELIVERY_ENCRYPTION_KEY: "a".repeat(64) };
    jest.useFakeTimers().setSystemTime(after);
  });
  afterEach(() => { process.env = env; jest.useRealTimers(); });

  it("новый ключ по заказу: смотрит шаги этого заказа", async () => {
    const { db, create, findMany } = client(null, ["key-field", "key-4"]);
    await rememberRobloxApiKey(db, { key: KEY, robloxUsername: "kid", orderId: "o1", result: "ok", scopes: OURS });
    expect(create.mock.calls[0][0].data.origin).toBe("manual");
    expect(findMany.mock.calls[0][0].where).toMatchObject({ orderId: "o1", type: "KEY_STEP_VIEWED", createdAt: { gte: KEY_LINK_SINCE } });
  });

  it("ключ без заказа — по одним правам, база шагов не нужна", async () => {
    const { db, create, findMany } = client(null);
    await rememberRobloxApiKey(db, { key: KEY, robloxUsername: "kid", result: "parked:no_order", scopes: OURS });
    expect(create.mock.calls[0][0].data.origin).toBe("link");
    expect(findMany).not.toHaveBeenCalled();
  });

  it("способ уже записан — права поменялись, а он нет", async () => {
    const { db, update } = client({ id: "k1", createdPasses: 0, origin: "manual", createdAt: after });
    await rememberRobloxApiKey(db, { key: KEY, robloxUsername: "kid", result: "ok", scopes: OURS });
    expect(update.mock.calls[0][0].data).not.toHaveProperty("origin");
  });

  it("ключ старше ссылки и ключ без ответа Roblox — способ не пишем", async () => {
    const old = client({ id: "k1", createdPasses: 0, origin: null, createdAt: before });
    await rememberRobloxApiKey(old.db, { key: KEY, robloxUsername: "kid", result: "ok", scopes: OURS });
    expect(old.update.mock.calls[0][0].data).not.toHaveProperty("origin");
    const silent = client(null);
    await rememberRobloxApiKey(silent.db, { key: KEY, robloxUsername: "kid", result: "parked:network" });
    expect(silent.create.mock.calls[0][0].data).not.toHaveProperty("origin");
  });
});
