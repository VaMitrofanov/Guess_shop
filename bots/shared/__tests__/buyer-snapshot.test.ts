import {
  accountAge,
  attemptsWord,
  buildBuyerSnapshot,
  fitLine,
  loadBuyerSnapshot,
  loadSnapshotFocusMany,
  snapshotForAi,
  snapshotNoticeLine,
  winningAttempt,
  type BuyerSnapshotInput,
  type SnapshotBit,
} from "../buyer-snapshot";

const briefText = (b: SnapshotBit[]) => b.map((x) => (x.warn ? `!${x.text}` : x.text)).join(" · ");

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
    expect(row("game")).toMatchObject({ value: "universe 10784689719", chip: "пасс наш", tone: "ours" });
    expect(row("pass")).toMatchObject({ chip: "создан нами", tone: "ours" });
    expect(row("pass").value).toContain("1 429 R$ → 1 000 R$");
    expect(row("key")).toMatchObject({ chip: "2 из 2 прав", tone: "ok" });
    expect(row("key").note).toContain("прислан в Telegram");
    expect(row("contact")).toMatchObject({ value: "Telegram", chip: "на связи" });
    // Игру создали не мы (её нет в RobloxCreatedUniverse) — «игра наша» не пишем.
    expect(s.line).toBe("Player_2014 ✓ · пасс 1 429 наш · ключ 2/2 · TG");
    expect(s.problem).toBe(false);
  });

  it("игра, созданная нами ключом: «создали ключом» и «игра наша»", () => {
    const s = buildBuyerSnapshot(base({ createdUniverse: { universeId: "10784689719", createdAt: at(11, 2) } }));
    const game = s.rows.find((r) => r.key === "game")!;
    expect(game).toMatchObject({ chip: "создана нами", tone: "ours", step: "pass" });
    expect(briefText(game.brief)).toBe("создали ключом · 13.12 14:02");
    expect(s.line).toBe("Player_2014 ✓ · игра наша · пасс 1 429 наш · ключ 2/2 · TG");
  });

  it("дольки и короткий вид: строки привязаны к шагам кольца, аккаунт слит с ником", () => {
    const s = buildBuyerSnapshot(base());
    expect(s.rows.map((r) => [r.key, r.step])).toEqual([
      ["nick", "nick"], ["account", "nick"], ["game", "pass"], ["pass", "pass"], ["key", "pass"], ["contact", null],
    ]);
    expect(s.rows.filter((r) => r.inBrief).map((r) => r.key)).toEqual(["nick", "game", "pass", "key", "contact"]);
    const brief = (k: string) => briefText(s.rows.find((r) => r.key === k)!.brief);
    expect(brief("nick")).toBe("Player_2014 · аккаунт 2 года · подтверждён");
    expect(brief("pass")).toBe("1 429 R$ · ключом");
    expect(brief("key")).toBe("2 из 2 прав · сохранён");
    expect(brief("contact")).toBe("Telegram · канал ✓");
    expect(s.focus).toBe("пасс 1 429 наш · ключ 2/2 · TG");
    expect(s.history.map((h) => h.text)).toEqual(["ключ · TG · создан пасс", "ник Player_2014 · игры скрыты"]);
  });

  it("мокап «застрял на ключе»: нет universe:write красным, связь только ВК", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, wbCode: "QK7T2LM", amount: 800, status: "AWAITING_GAMEPASS", robloxUsername: "kira_mur", gamepassId: null },
      nickEvents: [{ nick: "kira_mur", via: "site-search", robloxKnows: true, passesFound: 0, gamesVisibility: "none", at: at(7, 44) }],
      created: [],
      key: { robloxUsername: "kira_mur", state: "parked", lastResult: "ok", scopes: ["game-pass:write"], introspectedAt: at(8, 5), createdPasses: 0, createdAt: at(7, 52) },
      keyOutcomes: [{ via: "vk-bot", result: "no_universe", createdAt: at(8, 5) }, { via: "vk-bot", result: "no_universe", createdAt: at(7, 52) }],
      account: { robloxUserId: "1", accountCreatedAt: new Date("2023-05-01T00:00:00Z") },
      contact: { tg: false, vk: true, extraContacts: 0, channelSubscribed: null, wbChat: false },
    }));
    const brief = (k: string) => briefText(s.rows.find((r) => r.key === k)!.brief);
    expect(brief("key")).toBe("1 из 2 прав · !нет universe:write · сохранён · 2 попытки");
    expect(brief("game")).toBe("нет ни одной · создадим по ключу");
    expect(brief("pass")).toBe("нужен 1 143 R$");
    expect(brief("contact")).toBe("ВК · в TG нет");
    expect(s.focus).toBe("ключ 1/2 — нет universe:write · пасса нет · игр нет · ВК");
    expect(s.history[0]).toMatchObject({ text: "ключ · ВК · нет плейса и права universe", warn: true });
    expect(s.problem).toBe(true);
  });

  it("способ ключа рядом с правами: по ссылке / вручную, и с какой попытки", () => {
    const later = new Date("2026-12-25T15:55:00Z");
    const link = buildBuyerSnapshot(base({ key: { ...base().key!, origin: "link", createdAt: later } }));
    expect(link.line).toBe("Player_2014 ✓ · пасс 1 429 наш · ключ 2/2 по ссылке · TG");
    expect(link.focus).toBe("пасс 1 429 наш · ключ 2/2 по ссылке · TG");
    const row = link.rows.find((r) => r.key === "key")!;
    expect(row.note).toMatch(/^сделан по ссылке · прислан в Telegram/);
    expect(briefText(row.brief)).toBe("2 из 2 прав · по ссылке · сохранён");

    const manual = buildBuyerSnapshot(base({
      key: { ...base().key!, origin: "manual", createdAt: later },
      keyOutcomes: ["ok", "bad_scope", "scope_wrong_universe"].map((result, i) => ({ via: "tg-bot", result, createdAt: at(11, 3 - i) })),
    }));
    expect(manual.line).toBe("Player_2014 ✓ · пасс 1 429 наш · ключ 2/2 вручную · с 3-й попытки · TG");

    const waits = buildBuyerSnapshot(base({
      order: { ...base().order, status: "AWAITING_GAMEPASS", gamepassId: null },
      created: [],
      key: { ...base().key!, origin: "manual", state: "parked", lastResult: "parked:no_universe", scopes: ["game-pass:write"], createdPasses: 0, createdAt: later },
      keyOutcomes: [{ via: "vk-bot", result: "no_universe", createdAt: at(8, 5) }],
    }));
    expect(waits.line).toContain("ключ вручную: нет плейса и права universe");
    expect(waits.focus.startsWith("ключ вручную: нет плейса и права universe")).toBe(true);
  });

  it("с какой попытки сработал ключ: отказы только последнего захода", () => {
    const of = (...results: string[]) => winningAttempt(results.map((result) => ({ result })));
    expect(of("ok")).toBe(1);
    expect(of("ok", "bad_key", "bad_scope")).toBe(3);
    expect(of("ok", "bad_key", "ok", "bad_scope")).toBe(2);
    expect(of("bad_key", "ok")).toBe(1);
    expect(of("bad_key")).toBeNull();
    expect(of()).toBeNull();
  });

  it("строка списка: проблема первой и не выкидывается, даже длинная", () => {
    const s = buildBuyerSnapshot(base({
      order: { ...base().order, robloxUsername: "Very_Long_Nickname_20", buyoutErrorCode: "REGIONAL_PRICE", status: "ERROR" },
      created: [], key: null, keyOutcomes: [],
      contact: { tg: true, vk: true, extraContacts: 0, channelSubscribed: true, wbChat: false },
    }));
    expect(s.focus.startsWith("выкуп встал: региональная цена")).toBe(true);
    expect(s.focus.length).toBeLessThanOrEqual(72);
    expect(s.focus).not.toContain("Very_Long_Nickname_20");
  });

  it("попытки по-русски", () => {
    expect(attemptsWord(1)).toBe("1 попытка");
    expect(attemptsWord(3)).toBe("3 попытки");
    expect(attemptsWord(5)).toBe("5 попыток");
    expect(attemptsWord(12)).toBe("12 попыток");
    expect(attemptsWord(22)).toBe("22 попытки");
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
    expect(s!.line).toBe("Player_2014 ✓ · пасс 1 429 наш · ключ 2/2 · TG");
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

describe("loadBuyerSnapshot — игра, созданная нами", () => {
  it("смотрит RobloxCreatedUniverse по universe из события и пишет «игра наша»", async () => {
    const db = {
      wbOrder: {
        findFirst: jest.fn(async () => ({
          id: "o1", wbCode: "ABC1234", amount: 1000, status: "PENDING", robloxUsername: "Player_2014", probableNick: null,
          gamepassId: "2116430301", buyoutErrorCode: null, heldAt: null, heldReason: null, completedAt: null,
          orderSource: "WB", userId: null, user: { tgId: "1", vkId: null, channelSubscribed: null, channelCheckedAt: null },
          splitGamepasses: [], contacts: [],
        })),
      },
      orderEvent: {
        findMany: jest.fn(async () => [
          { type: "AUDIT_GAMEPASS_AUTOCREATED", payload: { gamepassId: 2116430301, price: 1429, universeId: 10784689719, via: "bot-api-key" }, createdAt: at(11, 3) },
        ]),
      },
      robloxApiKey: { findFirst: jest.fn(async () => base().key) },
      robloxKeyOutcome: { findMany: jest.fn(async () => []) },
      userRobloxAccount: { findFirst: jest.fn(async () => null) },
      robloxCreatedUniverse: { findFirst: jest.fn(async () => ({ universeId: "10784689719", createdAt: at(11, 2) })) },
    };
    const s = await loadBuyerSnapshot(db, { code: "ABC1234" }, now);
    expect(s!.line).toBe("Player_2014 ✓ · игра наша · пасс 1 429 наш · ключ 2/2 · TG");
    expect((db.robloxCreatedUniverse.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({ universeId: { in: ["10784689719"] } });
  });
});

describe("loadSnapshotFocusMany — строки списка одной волной", () => {
  const order = (over: Record<string, unknown> = {}) => ({
    id: "o1", wbCode: "QK7T2LM", amount: 800, status: "AWAITING_GAMEPASS", robloxUsername: "Kira_Mur", probableNick: null,
    gamepassId: null, buyoutErrorCode: null, heldAt: null, heldReason: null, completedAt: null,
    orderSource: "WB", userId: "u1", user: { tgId: null, vkId: "5" }, splitGamepasses: [], ...over,
  });

  it("три запроса на страницу, ключ и исходы раскладываются по заказам", async () => {
    const db = {
      wbOrder: { findMany: jest.fn(async () => [
        { id: "o1", events: [{ type: "AUDIT_NICK_ENTERED", payload: { nick: "Kira_Mur", gamesVisibility: "none", robloxKnows: true }, createdAt: at(7, 44) }] },
        { id: "o2", events: [] },
      ]) },
      robloxApiKey: { findMany: jest.fn(async () => [
        { robloxUsername: "kira_mur", state: "parked", lastResult: "ok", scopes: ["game-pass:write"], introspectedAt: at(8, 5), createdPasses: 0, createdAt: at(7, 52), lastOrderId: null, userId: "u1" },
      ]) },
      $queryRaw: jest.fn(async () => [
        { id: "o1", via: "vk-bot", result: "no_universe", nick: "Kira_Mur", code: null, createdAt: at(8, 5) },
        { id: "o2", via: "tg-bot", result: "bad_key", nick: "someone_else", code: "ZZZ0000", createdAt: at(8, 1) },
      ]),
    };
    const map = await loadSnapshotFocusMany(db, [order(), order({ id: "o2", wbCode: "ZZZ0000", robloxUsername: null, user: { tgId: "9", vkId: null } })] as never, now);
    expect(map.get("o1")).toEqual({ focus: "ключ 1/2 — нет universe:write · пасса нет · игр нет · ВК", problem: true });
    expect(map.get("o2")!.focus).toBe("ключ: ключ не принят · пасса нет · TG");
    expect(db.wbOrder.findMany).toHaveBeenCalledTimes(1);
    expect(db.wbOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ events: expect.objectContaining({ take: 40 }) }),
    }));
    expect(db.robloxApiKey.findMany).toHaveBeenCalledTimes(1);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    const [chunks, rows] = (db.$queryRaw as jest.Mock).mock.calls[0];
    expect(chunks.join("?")).toMatch(/LATERAL[\s\S]*lower\(nick\) = o.nick[\s\S]*LIMIT 12/);
    expect(JSON.parse(rows)).toEqual([
      { id: "o1", code: "QK7T2LM", nick: "kira_mur" },
      { id: "o2", code: "ZZZ0000", nick: null },
    ]);
  });

  it("пустая страница — без запросов; ошибка базы — пустая карта, не исключение", async () => {
    const db = { orderEvent: { findMany: jest.fn(async () => { throw new Error("boom"); }) } };
    expect((await loadSnapshotFocusMany(db, [])).size).toBe(0);
    expect(db.orderEvent.findMany).not.toHaveBeenCalled();
    const map = await loadSnapshotFocusMany({}, [order()] as never);
    expect(map.size).toBe(0);
  });
});
