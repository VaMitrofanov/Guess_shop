import { buildOrderKeyView, keyResultLabel } from "../order-key-view";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "../key-scopes";

const at = (iso: string) => new Date(iso);

describe("блок «Ключ» в карточке заказа (13.12.2026)", () => {
  it("ключа нет и попыток нет — блок пустой", () => {
    expect(buildOrderKeyView({ orderNick: "Kid", key: null, outcomes: [], created: [] }).empty).toBe(true);
  });

  it("чей, права галочками, откуда прислан, что создано, попытки", () => {
    const v = buildOrderKeyView({
      orderNick: "Player_2014",
      key: {
        id: "k1", robloxUsername: "player_2014", state: "active", lastResult: "ok",
        scopes: [GAMEPASS_WRITE, "universe.commerce-product:write"], introspectedAt: at("2026-12-13T11:02:00Z"),
        lastUsedAt: at("2026-12-13T11:03:00Z"), createdAt: at("2026-12-13T10:58:00Z"), createdPasses: 1, lastOrderId: "o1",
      },
      outcomes: [
        { via: "tg-bot", result: "ok", nick: "player_2014", createdAt: at("2026-12-13T11:03:00Z") },
        { via: "tg-bot", result: "scope_wrong_universe", nick: "player_2014", createdAt: at("2026-12-13T10:58:00Z") },
      ],
      created: [{ gamepassId: "2121315781", price: 1429, universeId: "777", via: "bot-api-key", at: at("2026-12-13T11:03:00Z") }],
    });
    expect(v.empty).toBe(false);
    expect(v.owner).toBe("player_2014");
    expect(v.matchesOrderNick).toBe(true);
    expect(v.state).toBe("работает");
    expect(v.rights).toMatchObject({ gamePass: true, universe: false, other: ["universe.commerce-product:write"] });
    expect(v.sent).toMatchObject({ via: "Telegram", saved: true });
    expect(v.created[0]).toMatchObject({ gamepassId: "2121315781", price: 1429, universeId: "777" });
    expect(v.attempts.map((a) => a.result)).toEqual(["создан пасс", "не та строка universe (commerce-product/legacy)"]);
  });

  it("как сделан: по ссылке, вручную, а о старых ключах — ничего", () => {
    const view = (key: Record<string, unknown>) => buildOrderKeyView({
      orderNick: "Kid", outcomes: [], created: [],
      key: {
        id: "k1", robloxUsername: "kid", state: "active", lastResult: "ok", scopes: [GAMEPASS_WRITE, UNIVERSE_WRITE],
        introspectedAt: at("2026-12-25T15:55:00Z"), lastUsedAt: null, createdAt: at("2026-12-25T15:55:00Z"), createdPasses: 1, lastOrderId: "o1", ...key,
      },
    }).how;
    expect(view({ origin: "link" })).toBe("по ссылке");
    expect(view({ origin: "manual" })).toBe("вручную");
    expect(view({ origin: null, createdAt: at("2026-12-13T10:58:00Z") })).toBeNull();
  });

  it("ключ с другого ника — видно сразу", () => {
    const v = buildOrderKeyView({ orderNick: "Kid", key: null, outcomes: [{ via: "site", result: "key_other_account", nick: "Mom", createdAt: at("2026-12-13T10:00:00Z") }], created: [] });
    expect(v.matchesOrderNick).toBe(false);
    expect(v.state).toBe("не сохранён");
    expect(keyResultLabel("bad_scope")).toBe("нет прав game-passes");
    expect(UNIVERSE_WRITE).toBeTruthy();
  });
});
