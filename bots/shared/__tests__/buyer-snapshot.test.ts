import {
  accountAge,
  buildBuyerSnapshot,
  fitLine,
  loadBuyerSnapshot,
  snapshotForAi,
  snapshotNoticeLine,
  type BuyerSnapshotInput,
} from "../buyer-snapshot";

const now = new Date("2026-12-13T16:00:00Z");
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 13, h, m));

function base(over: Partial<BuyerSnapshotInput> = {}): BuyerSnapshotInput {
  return {
    order: {
      wbCode: "ABC1234", amount: 1000, status: "PENDING",
      robloxUsername: "Player_2014", probableNick: null,
      gamepassId: "2116430301", buyoutErrorCode: null,
      heldAt: null, heldReason: null, completedAt: null,
    },
    parts: [],
    nickEvents: [{ nick: "Player_2014", via: "site-search", robloxKnows: true, passesFound: 0, gamesVisibility: "hidden", at: at(10, 58) }],
    passEvents: [],
    created: [{ gamepassId: "2116430301", price: 1429, universeId: "10784689719", via: "bot-api-key", at: at(11, 3) }],
    key: {
      robloxUsername: "player_2014", state: "active", lastResult: "ok",
      scopes: ["game-pass:write", "universe:write"], introspectedAt: at(11, 2), createdPasses: 1, createdAt: at(11, 2),
    },
    keyOutcomes: [{ via: "tg-bot", result: "ok", createdAt: at(11, 3) }],
    account: { robloxUserId: "4812773", accountCreatedAt: new Date("2024-10-01T00:00:00Z") },
    contact: { tg: true, vk: false, extraContacts: 0, channelSubscribed: true, wbChat: false },
    now,
    ...over,
  };
}

describe("снимок «У клиента сейчас»", () => {
  it("пасс по ключу: шесть строк, фиолетовая игра и пасс, ник подтверждён ключом", () => {
    const s = buildBuyerSnapshot(base());
    expect(s.rows.map((r) => r.key)).toEqual(["nick", "account", "game", "pass", "key", "contact"]);
    const row = (k: string) => s.rows.find((r) => r.key === k)!;
    expect(row("nick")).toMatchObject({ value: "Player_2014", chip: "подтверждён", tone: "ok" });
    expect(row("nick").note).toContain("ввёл на странице кода");
    expect(row("account")).toMatchObject({ chip: "игры скрыты" });
    expect(row("account").value).toContain("id 4812773");
    expect(row("account").value).toContain("2 года");
    expect(row("game")).toMatchObject({ value: "universe 10784689719", chip: "наша", tone: "ours" });
    expect(row("pass")).toMatchObject({ chip: "создан нами", tone: "ours" });
    expect(row("pass").value).toContain("1 429 R$ → 1 000 R$");
    expect(row("key")).toMatchObject({ chip: "2 из 2 прав", tone: "ok" });
    expect(row("key").note).toContain("прислан в Telegram");
    expect(row("contact")).toMatchObject({ value: "Telegram", chip: "на связи" });
    expect(s.line).toBe("Player_2014 ✓ · игра наша · пасс 1 429 наш · ключ 2/2 · TG");
    expect(s.problem).toBe(false);
  });

  it("RPYW7XB: ключ ждёт права universe — оранжевый, причина в строке", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, wbCode: "RPYW7XB", amount: 500, status: "AWAITING_GAMEPASS", robloxUsername: null, probableNick: "Maca3456790", gamepassId: null },
      nickEvents: [],
      created: [],
      key: { robloxUsername: "maca3456790", state: "parked", lastResult: "parked:scope_wrong_universe", scopes: [], introspectedAt: null, createdPasses: 0, createdAt: at(14, 54) },
      keyOutcomes: [{ via: "vk-bot", result: "scope_wrong_universe", createdAt: at(15, 38) }, { via: "vk-bot", result: "scope_wrong_universe", createdAt: at(14, 54) }],
      account: null,
      contact: { tg: false, vk: true, extraContacts: 0, channelSubscribed: null, wbChat: false },
    }));
    const key = s.rows.find((r) => r.key === "key")!;
    expect(key).toMatchObject({ chip: "ждёт права", tone: "warn" });
    expect(key.note).toContain("прислан в ВК");
    expect(key.note).toContain("ждёт: не та строка universe");
    expect(s.line).toBe("Maca3456790 ✓ · пасса нет · ключ: не та строка universe · ВК");
    expect(s.problem).toBe(true);
  });

  it("выкуп встал: пасс оранжевый, «ключа нет» в строке", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, buyoutErrorCode: "REGIONAL_PRICE", status: "ERROR" },
      created: [],
      passEvents: [{ gamepassId: "2116430301", via: "link", price: 715, creatorName: "mrdenis777", at: at(13, 40) }],
      key: null,
      keyOutcomes: [],
    }));
    const pass = s.rows.find((r) => r.key === "pass")!;
    expect(pass).toMatchObject({ chip: "мешает", tone: "warn" });
    expect(pass.note).toContain("прислал ссылкой");
    expect(pass.note).toContain("региональная цена");
    expect(s.line).toContain("пасс 715 — региональная цена");
    expect(s.line).toContain("ключа нет");
    expect(s.problem).toBe(true);
  });

  it("выкуплен: зелёный, без ключа и проблем", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, status: "COMPLETED", completedAt: at(12) },
      created: [],
      passEvents: [{ gamepassId: "2116430301", via: "site-one-tap", price: 1429, creatorName: "Player_2014", at: at(11) }],
      key: null,
      keyOutcomes: [],
    }));
    expect(s.rows.find((r) => r.key === "pass")).toMatchObject({ chip: "выкуплен", tone: "ok" });
    expect(s.rows.find((r) => r.key === "game")).toMatchObject({ chip: "своя", tone: "ok" });
    expect(s.line).toBe("Player_2014 ✓ · своя игра · пасс 1 429 выкуплен · TG");
  });

  it("ключ с другого аккаунта — ник оранжевый", () => {
    const s = buildBuyerSnapshot(base({ key: { ...base().key!, robloxUsername: "brother_acc" } }));
    expect(s.rows.find((r) => r.key === "nick")).toMatchObject({ chip: "ключ с другого", tone: "warn" });
    expect(s.problem).toBe(true);
  });

  it("ничего не знаем — серое, строка короткая, без «undefined»", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, robloxUsername: null, gamepassId: null, status: "AWAITING_GAMEPASS" },
      nickEvents: [], created: [], key: null, keyOutcomes: [], account: null,
      contact: { tg: false, vk: false, extraContacts: 0, channelSubscribed: null, wbChat: true },
    }));
    expect(s.line).toBe("ника нет · пасса нет · чат WB");
    expect(s.line).not.toMatch(/undefined|null/);
    expect(s.rows.every((r) => r.chip.length > 0)).toBe(true);
  });

  it("строка не длиннее 90 знаков: выкидывает связь и игру раньше ника и пасса", () => {
    const line = fitLine([
      { text: "Very_Long_Nickname_20 ✓", keep: 0 },
      { text: "игра наша", keep: 3 },
      { text: "пасс 21 429 — региональная цена у донора, замены нет", keep: 1 },
      { text: "ключ: не та строка universe", keep: 2 },
      { text: "TG+ВК", keep: 4 },
    ], 90);
    expect(line.length).toBeLessThanOrEqual(90);
    expect(line).toContain("Very_Long_Nickname_20");
    expect(line).toContain("пасс 21 429");
    expect(line).not.toContain("TG+ВК");
  });

  it("строка уведа: экранирует ник, помечает проблему", () => {
    const s = buildBuyerSnapshot(base({ order: { ...base().order, robloxUsername: "a<b>" }, key: null, keyOutcomes: [], created: [] }));
    const line = snapshotNoticeLine(s)!;
    expect(line.startsWith("🧾 ")).toBe(true);
    expect(line).toContain("a&lt;b&gt;");
    expect(line.replace(/&lt;|&gt;/g, "")).not.toMatch(/[<>]/);
    const bad = snapshotNoticeLine(buildBuyerSnapshot(base({ order: { ...base().order, buyoutErrorCode: "X", status: "ERROR" } })))!;
    expect(bad.startsWith("🧾 ⚠️ ")).toBe(true);
  });

  it("для ИИ — факты построчно, сам ключ не попадает", () => {
    const text = snapshotForAi(buildBuyerSnapshot(base()))!;
    expect(text).toContain("У КЛИЕНТА СЕЙЧАС");
    expect(text).toContain("Ключ: game-pass:write ✓ · universe:write ✓");
    expect(text).not.toMatch(/encrypted|keyHmac/);
  });

  it("возраст аккаунта по-русски", () => {
    expect(accountAge(new Date("2024-12-01T00:00:00Z"), now)).toBe("2 года");
    expect(accountAge(new Date("2021-12-01T00:00:00Z"), now)).toBe("5 лет");
    expect(accountAge(new Date("2025-12-01T00:00:00Z"), now)).toBe("1 год");
    expect(accountAge(new Date("2026-09-01T00:00:00Z"), now)).toBe("3 мес");
    expect(accountAge(new Date("2026-12-01T00:00:00Z"), now)).toBe("12 дн");
  });
});

describe("loadBuyerSnapshot", () => {
  it("собирает снимок из заказа, событий, ключа и исходов", async () => {
    const db = {
      wbOrder: {
        findFirst: jest.fn(async () => ({
          id: "o1", wbCode: "ABC1234", amount: 1000, status: "PENDING", robloxUsername: "Player_2014", probableNick: null,
          gamepassId: "2116430301", buyoutErrorCode: null, heldAt: null, heldReason: null, completedAt: null,
          orderSource: "WB_DBS", userId: "u1",
          user: { tgId: "1", vkId: null, channelSubscribed: true, channelCheckedAt: at(9) },
          splitGamepasses: [], contacts: [{ id: "c1" }],
        })),
      },
      orderEvent: {
        findMany: jest.fn(async () => [
          { type: "AUDIT_GAMEPASS_AUTOCREATED", payload: { gamepassId: 2116430301, price: 1429, universeId: 10784689719, via: "bot-api-key" }, createdAt: at(11, 3) },
          { type: "AUDIT_NICK_ENTERED", payload: { nick: "Player_2014", via: "nick-search", robloxKnows: true, gamesVisibility: "none" }, createdAt: at(10) },
        ]),
      },
      robloxApiKey: { findFirst: jest.fn(async () => base().key) },
      robloxKeyOutcome: { findMany: jest.fn(async () => [{ via: "tg-bot", result: "ok", createdAt: at(11, 3) }]) },
      userRobloxAccount: { findFirst: jest.fn(async () => ({ robloxUserId: "4812773", accountCreatedAt: null })) },
    };
    const s = await loadBuyerSnapshot(db, { code: "abc1234" }, now);
    expect(s).not.toBeNull();
    expect(s!.line).toBe("Player_2014 ✓ · игра наша · пасс 1 429 наш · ключ 2/2 · TG");
    expect(s!.rows.find((r) => r.key === "contact")).toMatchObject({ value: "Telegram · чат WB" });
    expect(s!.rows.find((r) => r.key === "contact")!.note).toContain("+1 контакт");
    expect(s!.rows.find((r) => r.key === "nick")!.note).toContain("ввёл в боте");
    // Ключ ищется сначала по заказу.
    expect((db.robloxApiKey.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({ lastOrderId: "o1" });
  });

  it("нет заказа — null, без лишних запросов", async () => {
    const db = { wbOrder: { findFirst: jest.fn(async () => null) }, orderEvent: { findMany: jest.fn() } };
    expect(await loadBuyerSnapshot(db, { code: "NOPE123" })).toBeNull();
    expect(db.orderEvent.findMany).not.toHaveBeenCalled();
    expect(await loadBuyerSnapshot(db, {})).toBeNull();
  });
});
