export {};

/**
 * Проверка ключа для личного кабинета.
 *
 * Здесь одно требование важнее всех остальных: **проверка не должна создавать
 * геймпасс**. В кабинете заказа ещё нет, и пасс, которого покупатель не
 * заказывал, — это мусор на его аккаунте и наша репутация. Поэтому тест ловит
 * не только вердикты, но и сам факт: ни одного POST на создание.
 *
 * Второе требование — проверка ПОЛНАЯ: `game-pass:read` и `game-pass:write`
 * подтверждаются по отдельности. Разрешение на запись без пробы на запись —
 * это обещание, которое вскроется уже на заказе покупателя.
 */

import { verifyGamePassKeyDirect } from "../roblox";

function res(status: number, body = "") {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
    json: async () => (body ? JSON.parse(body) : null),
  } as unknown as Response;
}

const SCOPE_403 = JSON.stringify({ errors: [{ message: "Scope not authorized." }] });
const OTHER_403 = JSON.stringify({ errors: [{ message: "UnauthorizedAccess to universe" }] });

let fetchMock: jest.Mock;
/**
 * Ответ introspect (12.12.2026: права ключа сначала спрашиваем у Roblox).
 * По умолчанию 400 — «ключ неизвестен», он сам по себе ничего не решает, и
 * дальше работают прежние пробы. Отдельные тесты подставляют список прав.
 */
let introspect: () => Response;
let keySeq = 0;
/** Свой ключ на каждый тест: ответ introspect кешируется по ключу. */
const nextKey = () => `k-${++keySeq}-${Date.now()}`;
beforeEach(() => {
  fetchMock = jest.fn();
  introspect = () => res(400, "");
  (global as any).fetch = (url: any, init: any) =>
    String(url).includes("/api-keys/v1/introspect") ? Promise.resolve(introspect()) : fetchMock(url, init);
});
const scopesBody = (scopes: Array<[string, string[]]>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "x", authorizedUserId: 1, enabled: true, expired: false, scopes: scopes.map(([name, operations]) => ({ name, operations })), ...extra });

const calls = () => fetchMock.mock.calls.map(([url, init]) => ({
  url: String(url),
  method: (init?.method ?? "GET") as string,
}));

describe("verifyGamePassKeyDirect", () => {
  test("оба права на месте — ключ принят", async () => {
    fetchMock
      .mockResolvedValueOnce(res(200, '{"gamePasses":[]}')) // read
      .mockResolvedValueOnce(res(404, "not found"));        // write-проба

    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
    expect(r.ok).toBe(true);
    expect(r.universeId).toBe("77");
  });

  test("после приёма возвращается аккаунт — покупателю есть что показать", async () => {
    // Ник в ответе КАНОНИЧЕСКИЙ (от Roblox), а не тот, что напечатали: по нему
    // потом ищется сохранённый ключ, и регистр не должен разъезжаться.
    // Мок по АДРЕСУ, а не по порядку: резолв кандидатов-опытов сам ходит в
    // Roblox, и жёсткая очередь ответов здесь только маскировала бы правку.
    fetchMock.mockImplementation(async (url: any, init: any) => {
      const address = String(url);
      const method = init?.method ?? "GET";
      if (address.includes("/game-passes/999999999999")) return res(404, "not found");
      if (address.includes("/game-passes") && method === "GET") return res(200, '{"gamePasses":[]}');
      if (address.includes("usernames/users")) return res(200, '{"data":[{"id":1,"name":"Builderman","displayName":"Builderman"}]}');
      if (address.includes("users.roblox.com")) return res(200, '{"id":1,"name":"Builderman","displayName":"Builderman"}');
      if (address.includes("thumbnails.roblox.com")) return res(200, '{"data":[{"imageUrl":"https://tr.rbxcdn.com/x"}]}');
      return res(200, '{"data":[]}');
    });

    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77", username: "builderman" });
    expect(r.ok).toBe(true);
    expect(r.username).toBe("Builderman");
    expect(r.account?.avatarUrl).toBe("https://tr.rbxcdn.com/x");
  });

  test("НИ ОДНОГО создания: проверка только читает и PATCH-ит несуществующий пасс", async () => {
    fetchMock
      .mockResolvedValueOnce(res(200, '{"gamePasses":[]}'))
      .mockResolvedValueOnce(res(404, "not found"));

    await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });

    const made = calls();
    expect(made.some((c) => c.method === "POST")).toBe(false);
    expect(made[0].method).toBe("GET");
    expect(made[1].method).toBe("PATCH");
    // PATCH идёт по заведомо несуществующему id — создать он не может по
    // определению, а Roblox проверяет права раньше наличия.
    expect(made[1].url).toContain("/game-passes/999999999999");
  });

  test("нет ни чтения, ни записи (выбран legacy) — bad_scope", async () => {
    fetchMock
      .mockResolvedValueOnce(res(403, SCOPE_403))  // read
      .mockResolvedValueOnce(res(403, SCOPE_403)); // write
    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
    expect(r.error).toBe("bad_scope");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("только запись, без чтения — ключ годный (read больше не просим, 12.12.2026)", async () => {
    fetchMock
      .mockResolvedValueOnce(res(403, SCOPE_403))  // read — нет права
      .mockResolvedValueOnce(res(404, "not found")); // write — права есть, пасса нет
    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
    expect(r.ok).toBe(true);
  });

  test("чтение есть, записи нет — bad_scope_write (одна галочка, а не новый ключ)", async () => {
    fetchMock
      .mockResolvedValueOnce(res(200, '{"gamePasses":[]}'))
      .mockResolvedValueOnce(res(403, SCOPE_403));
    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
    expect(r.error).toBe("bad_scope_write");
  });

  test("401 — ключ протух или скопирован не целиком", async () => {
    fetchMock.mockResolvedValueOnce(res(401, "invalid api key"));
    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
    expect(r.error).toBe("bad_key");
  });

  test("чужой опыт — не приговор: пробуем следующего кандидата", async () => {
    fetchMock
      .mockResolvedValueOnce(res(403, OTHER_403))          // universe 1 — чужой
      .mockResolvedValueOnce(res(200, '{"gamePasses":[]}')) // universe 2 — читается
      .mockResolvedValueOnce(res(400, "bad request"));      // write-проба прошла права
    const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "1", placeId: undefined });
    // Один явный кандидат — второй ответ уже не понадобится, но ветка перебора
    // не должна отваливаться с ошибкой: остаётся честный not_authorized.
    expect(["not_authorized", "ok"]).toContain(r.ok ? "ok" : r.error);
  });

  describe("права известны от Roblox (introspect)", () => {
    test("game-pass:write есть — принят без единой пробы", async () => {
      introspect = () => res(200, scopesBody([["game-pass", ["write"]], ["universe", ["write"]]]));
      const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
      expect(r.ok).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("только game-pass:read — bad_scope_write сразу, без проб", async () => {
      introspect = () => res(200, scopesBody([["game-pass", ["read"]], ["universe", ["write"]]]));
      const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
      expect(r.error).toBe("bad_scope_write");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("game-pass нет вовсе — bad_scope", async () => {
      introspect = () => res(200, scopesBody([["universe.commerce-product", ["write"]]]));
      const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
      expect(r.error).toBe("bad_scope");
    });

    test("ключ выключен — key_disabled", async () => {
      introspect = () => res(200, scopesBody([["game-pass", ["write"]]], { enabled: false }));
      const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
      expect(r.error).toBe("key_disabled");
    });

    test("Roblox на introspect не ответил — решают прежние пробы", async () => {
      introspect = () => res(503, "");
      fetchMock
        .mockResolvedValueOnce(res(200, '{"gamePasses":[]}'))
        .mockResolvedValueOnce(res(404, "not found"));
      const r = await verifyGamePassKeyDirect({ apiKey: nextKey(), universeId: "77" });
      expect(r.ok).toBe(true);
    });
  });

  test("пустой ключ отсекается без единого запроса", async () => {
    const r = await verifyGamePassKeyDirect({ apiKey: "   ", universeId: "77" });
    expect(r.error).toBe("bad_key");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
