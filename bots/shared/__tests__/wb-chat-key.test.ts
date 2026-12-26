jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: () => true }));
jest.mock("../wb-chat-notify", () => ({ notifyBuyerViaWbChat: jest.fn() }));
jest.mock("../notify", () => ({ escapeHtml: (s: string) => s, tgDeliveryOutcome: () => "delivered", tgSend: jest.fn(), vkCanReceive: jest.fn(), vkSend: jest.fn() }));

import { KEY_FORM_URL } from "../key-steps";
import { answerInBuyerBot, applyKeyInChat, botAnswerText, buyerBotChannel, extractChatApiKeys, handleWbChatKey, redirectWbBuyerToBot, wbKeyFailText } from "../wb-chat-key";
import { WB_CHAT_MESSAGE_MAX, wbChatSafeText } from "../wb-gate-link";
import { fitsWbChat } from "../pa-ai-support";
import { fakeKey, seenFromPhoto } from "../testing/fake-key";

const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefGHIJ";

function fakeDb(order: Record<string, unknown> | null) {
  const events = new Map<string, unknown>();
  return {
    wbOrder: { findFirst: jest.fn().mockResolvedValue(order) },
    wbMarketplaceEvent: {
      create: jest.fn(async ({ data }) => { if (events.has(data.idempotencyKey)) throw new Error("P2002"); events.set(data.idempotencyKey, data); return data; }),
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(async ({ where }) => (events.has(where.idempotencyKey) ? { id: "e" } : null)),
    },
  };
}
const order = (over: Record<string, unknown> = {}) => ({
  id: "o1", wbCode: "TM6MZJ3", amount: 1000, status: "AWAITING_GAMEPASS", gamepassUrl: null, isDirectOrder: false, paidAt: null,
  heldAt: null, heldReason: null, heldBy: null, orderSource: "WB_DBS", robloxUsername: "Acmvpo", adminNote: null, platform: "VK",
  createdAt: new Date(), userId: "u1", probableNick: null, user: { tgId: null, vkId: null, robloxUsername: null }, ...over,
});

describe("ключ из чата WB", () => {
  it("достаёт ключ, даже разрезанный на строки", () => {
    expect(extractChatApiKeys(`Вот ключ\n${KEY.slice(0, 30)}\n${KEY.slice(30)}\nспасибо`)[0]).toBe(KEY);
    expect(extractChatApiKeys("Привет, как дела?")).toEqual([]);
  });

  it("ВК без разрешения писать — не канал; TG — канал", async () => {
    expect(await buyerBotChannel({ tgId: null, vkId: "1" }, async () => false)).toBeNull();
    expect(await buyerBotChannel({ tgId: null, vkId: "1" }, async () => null)).toBeNull();
    expect(await buyerBotChannel({ tgId: null, vkId: "1" }, async () => true)).toEqual({ kind: "vk", id: "1" });
    expect(await buyerBotChannel({ tgId: "5", vkId: null })).toEqual({ kind: "tg", id: "5" });
  });

  it("бота нет — создаём пасс сами и отвечаем в WB", async () => {
    const db = fakeDb(order());
    const sendWb = jest.fn().mockResolvedValue(true);
    const apply = jest.fn().mockResolvedValue({ kind: "applied", complete: true, created: [{ gamePassId: 9, priceInRobux: 1429 }], targets: [{ price: 1429, amount: 1000 }], headUrl: "u" });
    const r = await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, { sendWb, apply, channel: async () => null, orderCard: jest.fn().mockResolvedValue(undefined), alertAdmins: jest.fn().mockResolvedValue(undefined) });
    expect(r).toBe("applied");
    expect(apply.mock.calls[0][1]).toMatchObject({ key: KEY, nick: "Acmvpo" });
    expect(sendWb.mock.calls[0][1]).toContain("геймпасс создали сами на аккаунте Acmvpo");
    expect(sendWb.mock.calls[0][1]).not.toContain(KEY);
  });

  it("бот есть — ключ всё равно применяем, итог и в WB, и в бот", async () => {
    const db = fakeDb(order({ user: { tgId: null, vkId: "77", robloxUsername: null } }));
    const sendWb = jest.fn().mockResolvedValue(true);
    const sendBot = jest.fn().mockResolvedValue(true);
    const apply = jest.fn().mockResolvedValue({ kind: "applied", complete: true, created: [{ gamePassId: 9, priceInRobux: 1429 }], targets: [{ price: 1429, amount: 1000 }], headUrl: "u" });
    const r = await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, { sendWb, sendBot, apply, channel: async () => ({ kind: "vk", id: "77" }), orderCard: jest.fn().mockResolvedValue(undefined) });
    expect(r).toBe("applied");
    expect(apply).toHaveBeenCalled();
    expect(sendBot.mock.calls[0][1]).toContain("По ключу из чата Wildberries");
    expect(sendWb.mock.calls[0][1]).not.toMatch(/telegram|вконтакте|\bвк\b|tg/i);
  });

  it("нет игры — ключ откладываем, в WB шаги про игру", async () => {
    const db = fakeDb(order());
    const sendWb = jest.fn().mockResolvedValue(true);
    const park = jest.fn().mockResolvedValue(true);
    const r = await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, {
      sendWb, park, channel: async () => null, apply: jest.fn().mockResolvedValue({ kind: "failed", error: "no_universe" }),
    });
    expect(r).toBe("parked");
    expect(sendWb.mock.calls[0][1]).toContain("universe:write");
  });

  it("не хватает прав: одно сообщение, влезает в лимит WB, про повтор — без противоречий", () => {
    const cases: [string, string[] | null][] = [
      ["no_universe", null], ["games_hidden", null],
      ["scope_wrong_universe", ["game-pass:write", "universe.audience-restriction:write"]],
      ["bad_scope", ["legacy-game-passes:write", "legacy-universes:write"]],
      ["bad_scope_write", ["game-pass:read", "universe.audience-restriction:write"]],
    ];
    for (const [code, scopes] of cases) {
      const saved = wbChatSafeText(wbKeyFailText(code, "kid", true, scopes));
      const lost = wbChatSafeText(wbKeyFailText(code, "kid", false, scopes));
      for (const text of [saved, lost]) {
        expect(text.length).toBeLessThanOrEqual(WB_CHAT_MESSAGE_MAX);
        expect(text).toContain("universe:write");
        // Ссылка доходит целой: чистка текста WB её не режет.
        expect(text).toContain(KEY_FORM_URL);
        expect(text).not.toMatch(/studio|вручную|[<>*`]/i);
      }
      expect(saved).toContain("присылать его заново не нужно");
      expect(lost).toContain("пришлите его сюда ещё раз");
      expect(lost).not.toContain("не нужно");
    }
    // Называем ровно то, что отметил человек.
    expect(wbKeyFailText("scope_wrong_universe", "kid", true, cases[2][1])).toContain("universe.audience-restriction:write");
  });

  it("пасс уже есть или создаётся другой попыткой — это не отказ ключа", async () => {
    const ask = (why: "busy" | "served") => handleWbChatKey(fakeDb(order()), { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, {
      sendWb: jest.fn().mockResolvedValue(true), channel: async () => null, apply: jest.fn().mockResolvedValue({ kind: "skipped", why }),
    });
    expect(await ask("busy")).toBe("busy");
    expect(await ask("served")).toBe("has_pass");
  });

  describe("ключ, присланный как попало", () => {
    const REAL = fakeKey();
    const ask = (rawText: string, over: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) => {
      const sendWb = jest.fn().mockResolvedValue(true);
      const apply = jest.fn().mockResolvedValue({ kind: "failed", error: "bad_key" });
      const run = handleWbChatKey(fakeDb(order(over)), { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText }, {
        sendWb, apply, channel: async () => null, park: jest.fn().mockResolvedValue(false), alertAdmins: jest.fn().mockResolvedValue(undefined), ...deps,
      });
      return { run, sendWb, apply };
    };

    it("слова вокруг — ровно один кандидат, без чужих букв", () => {
      expect(extractChatApiKeys(`Status Active Key ${REAL} Copy`)).toEqual([REAL]);
    });

    it.each([
      ["обрезанный", `${REAL.slice(0, 255)}…`, "не целиком"],
      ["распознанный с картинки", seenFromPhoto(REAL), "с фото или скриншота"],
    ])("%s — причина сразу, Roblox не спрашиваем", async (_label, raw, expected) => {
      const { run, sendWb, apply } = ask(raw);
      expect(await run).toBe("key_fault");
      expect(sendWb.mock.calls[0][1]).toMatch(/^🔑 /);
      expect(sendWb.mock.calls[0][1]).toContain(expected);
      expect(sendWb.mock.calls[0][1]).not.toMatch(/telegram|вконтакте|robloxbank/i);
      expect(apply).not.toHaveBeenCalled();
    });

    it("деньги за заказ вернулись — ключ не применяем", async () => {
      const { run, sendWb, apply } = ask(REAL, { status: "REJECTED", heldAt: new Date(), heldBy: "wb-sync", heldReason: "Заказ WB #1 отменён — деньги вернулись покупателю, код аннулирован" });
      expect(await run).toBe("money_back");
      expect(sendWb.mock.calls[0][1]).toContain("ключ больше не нужен");
      expect(apply).not.toHaveBeenCalled();
    });

    it("ника в заказе нет — берём владельца ключа, а не просим ник", async () => {
      const { run, apply } = ask(REAL, { robloxUsername: null }, { ownerOfKey: async () => "KeyOwner" });
      await run;
      expect(apply.mock.calls[0][1]).toMatchObject({ key: REAL, nick: "KeyOwner" });
      const lost = ask(REAL, { robloxUsername: null }, { ownerOfKey: async () => null });
      expect(await lost.run).toBe("no_nick");
      expect(lost.apply).not.toHaveBeenCalled();
    });
  });

  it("одно ядро на чат WB и поддержку: не сработал и отложить нельзя — карточка с источником", async () => {
    const alertAdmins = jest.fn().mockResolvedValue(undefined);
    const res = await applyKeyInChat(fakeDb(null), { keys: [KEY], nick: "Acmvpo", order: order(), from: "из поддержки", noteTag: "КЛЮЧ-ПОДДЕРЖКА" }, {
      alertAdmins, apply: jest.fn().mockResolvedValue({ kind: "failed", error: "roblox_error" }), park: jest.fn().mockResolvedValue(false),
    });
    expect(res).toMatchObject({ outcome: "failed", error: "roblox_error" });
    expect(alertAdmins.mock.calls[0][0]).toBe("failed");
    expect(alertAdmins.mock.calls[0][1].title).toBe("ключ из поддержки не сработал");
  });

  it("одно событие — один разбор", async () => {
    const db = fakeDb(order());
    const deps = { sendWb: jest.fn().mockResolvedValue(true), channel: async () => null, apply: jest.fn().mockResolvedValue({ kind: "failed", error: "bad_key" }), park: jest.fn().mockResolvedValue(false) };
    await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, deps);
    expect(await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, deps)).toBe("duplicate");
  });

  it("пасс у покупателя с ботом: в бот раз в 6 ч, в WB — каждый раз", async () => {
    const db = fakeDb(order({ user: { tgId: "5", vkId: null } }));
    const sendWb = jest.fn().mockResolvedValue(true);
    const sendBot = jest.fn().mockResolvedValue(true);
    const deps = { sendWb, sendBot, channel: async () => ({ kind: "tg" as const, id: "5" }), now: () => 1_000 };
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3" }, deps)).toBe(true);
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3" }, deps)).toBe(true);
    expect(sendBot).toHaveBeenCalledTimes(1);
    expect(sendWb).toHaveBeenCalledTimes(2);
  });

  it("бота нет — пасс ставим из чата WB", async () => {
    const db = fakeDb(order());
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3" }, { channel: async () => null })).toBe(false);
  });

  describe("ответ на вопрос из чата WB — в боте, один раз на заказ", () => {
    const q = { marketplaceOrderId: "m1", wbCode: "TM6MZJ3", bot: { kind: "tg" as const, id: "5" }, asked: "[прислал скриншот] где робуксы", reply: "Заказ в очереди на выкуп." };
    it("в бот — сам ответ, в чат WB — отсылка без площадок", async () => {
      const db = fakeDb(order());
      const sendWb = jest.fn().mockResolvedValue(true);
      const sendBot = jest.fn().mockResolvedValue(true);
      expect(await answerInBuyerBot(db, q, { sendWb, sendBot })).toBe(true);
      expect(sendBot.mock.calls[0][1]).toMatch(/«где робуксы»[\s\S]*Заказ в очереди на выкуп\./);
      expect(fitsWbChat(sendWb.mock.calls[0][1])).toBe(true);
      // Второй раз на тот же заказ — уже нет: отвечаем там, где человек пишет.
      expect(await answerInBuyerBot(db, q, { sendWb, sendBot })).toBe(false);
      expect(sendBot).toHaveBeenCalledTimes(1);
    });
    it("бот не доставил — в чат WB не пишем, что ответили", async () => {
      const sendWb = jest.fn();
      expect(await answerInBuyerBot(fakeDb(order()), q, { sendWb, sendBot: jest.fn().mockResolvedValue(false) })).toBe(false);
      expect(sendWb).not.toHaveBeenCalled();
    });
    it("скриншот без подписи не цитируем", () => {
      expect(botAnswerText("[прислал скриншот]", "Ответ")).toMatch(/^💬 По вашему сообщению в чате Wildberries:\n\nОтвет/);
    });
  });
});
