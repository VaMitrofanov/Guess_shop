import { readFileSync } from "fs";
import { join } from "path";
import { keyResultData, keyStateOf } from "../roblox-api-key-store";
import { keyScopeList } from "../key-introspect";
import { prismaCreatedUniverseStore } from "../roblox";

describe("состояние ключа отдельным полем (волна 1, 12.12.2026)", () => {
  test("исход → состояние: то же правило, что в миграции", () => {
    expect(keyStateOf("ok")).toBe("active");
    expect(keyStateOf("partial")).toBe("active");
    expect(keyStateOf("verified")).toBe("active");
    expect(keyStateOf("parked:no_universe")).toBe("parked");
    expect(keyStateOf("stale:bad_key")).toBe("dead");
    expect(keyStateOf("replaced")).toBe("replaced");
    expect(keyStateOf("parked_expired")).toBe("gave_up");
    expect(keyStateOf("bad_scope")).toBe("failed");
    expect(keyStateOf(null)).toBeNull();
    expect(keyResultData("stale:key_disabled")).toEqual({ lastResult: "stale:key_disabled", state: "dead" });
  });

  test("миграция заполняет state по тем же правилам", () => {
    const sql = readFileSync(join(__dirname, "../../../prisma/migrations/20261212_key_state_universe_outcomes/migration.sql"), "utf8");
    expect(sql).toContain(`IN ('ok', 'partial', 'verified') THEN 'active'`);
    for (const [result, state] of [["replaced", "replaced"], ["parked_expired", "gave_up"], ["parked:%", "parked"], ["stale:%", "dead"]]) {
      expect(sql).toContain(`'${result}' THEN '${state}'`);
    }
  });

  test("права ключа строками для хранения; без ответа Roblox — null", () => {
    expect(keyScopeList({
      status: "ok", userId: "1",
      scopes: [{ name: "universe", operations: ["write"] }, { name: "game-pass", operations: ["read", "write"] }],
    })).toEqual(["game-pass:read", "game-pass:write", "universe:write"]);
    expect(keyScopeList({ status: "network" })).toBeNull();
  });
});

describe("игра, созданная ключом, — в базе", () => {
  test("ищем свежую по владельцу, пишем без дублей по universeId", async () => {
    const calls: { op: string; args: Record<string, unknown> }[] = [];
    const store = prismaCreatedUniverseStore({
      robloxCreatedUniverse: {
        findFirst: async (args) => { calls.push({ op: "find", args: args as Record<string, unknown> }); return { universeId: "77" }; },
        upsert: async (args) => { calls.push({ op: "upsert", args: args as Record<string, unknown> }); return {}; },
      },
    });
    const since = new Date("2026-12-11T00:00:00Z");
    await expect(store.find("123", since)).resolves.toEqual({ universeId: "77" });
    await store.save({ robloxUserId: "123", universeId: "88", rootPlaceId: 999 });
    expect(calls[0].args.where).toEqual({ robloxUserId: "123", createdAt: { gte: since } });
    expect(calls[1].args).toMatchObject({ where: { universeId: "88" }, create: { robloxUserId: "123", rootPlaceId: "999" }, update: {} });
  });

  test("создание игры сначала спрашивает память и базу, потом Roblox", () => {
    const src = readFileSync(join(__dirname, "../roblox.ts"), "utf8");
    const fn = src.slice(src.indexOf("async function createUniverseByKeyDirect"), src.indexOf("async function resolveOrCreateUniverseDirect"));
    expect(fn.indexOf("findCreatedUniverse(ownerId)")).toBeGreaterThan(-1);
    expect(fn.indexOf("findCreatedUniverse(ownerId)")).toBeLessThan(fn.indexOf("universes/v1/universes/create"));
    expect(fn).toContain("createdUniverseStore?.save(");
  });
});
