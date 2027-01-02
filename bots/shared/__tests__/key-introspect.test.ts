/**
 * Права ключа — от самого Roblox (introspect, 12.12.2026). Наборы прав — те,
 * что 11–12.12 реально присылали покупатели (без ключей и ников).
 */

import { factsOf, introspectApiKey, parseIntrospection } from "../key-introspect";
import { keyScopeFacts, type KeyScope } from "../key-scopes";

const s = (name: string, ...operations: string[]): KeyScope => ({ name, operations });

describe("разбор ответа introspect", () => {
  it("удалённый/перевыпущенный ключ — unknown, сбой — network", () => {
    expect(parseIntrospection(400, null)).toEqual({ status: "unknown" });
    expect(parseIntrospection(401, {})).toEqual({ status: "unknown" });
    expect(parseIntrospection(503, {})).toEqual({ status: "network" });
    expect(parseIntrospection(200, null)).toEqual({ status: "network" });
  });

  it("список прав, владелец; выключенный или истёкший — disabled", () => {
    const body = { authorizedUserId: 42, enabled: true, expired: false, scopes: [{ name: "game-pass", operations: ["Write"] }] };
    expect(parseIntrospection(200, body)).toEqual({ status: "ok", userId: "42", scopes: [s("game-pass", "write")] });
    expect(parseIntrospection(200, { ...body, enabled: false }).status).toBe("disabled");
    expect(parseIntrospection(200, { ...body, expired: true }).status).toBe("disabled");
  });

  it("факты — только когда Roblox ответил списком", () => {
    expect(factsOf({ status: "unknown" })).toBeNull();
    expect(factsOf({ status: "network" })).toBeNull();
    expect(factsOf({ status: "ok", userId: null, scopes: [] })?.summary).toBe("прав нет");
  });

  it("ключ не уходит никуда, кроме Roblox, а сбой не кешируется", async () => {
    const calls: string[] = [];
    let status = 503;
    const scopes = [{ name: "game-pass", operations: ["write"] }, { name: "universe", operations: ["write"] }];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push(url);
      expect(JSON.parse(String(init.body))).toEqual({ apiKey: "secret-key-1" });
      return { status, json: async () => ({ scopes }) } as unknown as Response;
    }) as unknown as typeof fetch;
    expect((await introspectApiKey(" secret-key-1 ", fake)).status).toBe("network");
    status = 200;
    expect((await introspectApiKey("secret-key-1", fake)).status).toBe("ok");
    expect((await introspectApiKey("secret-key-1", fake)).status).toBe("ok"); // из кеша
    expect(calls).toEqual(Array(2).fill("https://apis.roblox.com/api-keys/v1/introspect"));
  });

  // Человек правит права и сразу жмёт «проверить»: старый список из кеша
  // говорил бы ему «не хватает» ещё две минуты (25.12.2026).
  it("ключ с неполными правами спрашиваем каждый раз", async () => {
    let calls = 0;
    const fake = (async () => {
      calls += 1;
      return { status: 200, json: async () => ({ scopes: [{ name: "game-pass", operations: ["write"] }] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    await introspectApiKey("incomplete-key", fake);
    await introspectApiKey("incomplete-key", fake);
    expect(calls).toBe(2);
  });
});

describe("что не так с правами", () => {
  it("ровно две нужные строки — всё есть (ключ, который 11.12 сам создал игру и пасс)", () => {
    const f = keyScopeFacts([s("game-pass", "write"), s("universe", "write")]);
    expect(f).toMatchObject({ gpWrite: true, universeWrite: true, wrongUniverse: [] });
  });

  it("universe.commerce-product вместо universe — «не та строка» (двое из трёх 11.12)", () => {
    const f = keyScopeFacts([s("game-pass", "write"), s("universe.commerce-product", "write")]);
    expect(f.gpWrite).toBe(true);
    expect(f.universeWrite).toBe(false);
    expect(f.wrongUniverse).toEqual(["universe.commerce-product"]);
    expect(f.summary).toBe("game-pass:write, universe.commerce-product:write");
  });

  it("прежний набор с инвентарём — universe нет, game-pass:write есть", () => {
    const f = keyScopeFacts([s("game-pass", "read", "write"), s("user.inventory-item", "read")]);
    expect(f).toMatchObject({ gpWrite: true, gpRead: true, universeWrite: false, wrongUniverse: [] });
  });

  it("legacy-строки — не те", () => {
    const f = keyScopeFacts([s("legacy-game-passes", "read"), s("legacy-universes", "write")]);
    expect(f).toMatchObject({ gpWrite: false, gpRead: false, gpLegacy: true, universeWrite: false });
    expect(f.wrongUniverse).toEqual(["legacy-universes"]);
  });

  it("только read на пассах — не хватает write", () => {
    expect(keyScopeFacts([s("game-pass", "read")])).toMatchObject({ gpRead: true, gpWrite: false });
  });
});
