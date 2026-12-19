jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: () => true }));
jest.mock("../wb-chat-notify", () => ({ notifyBuyerViaWbChat: jest.fn() }));
jest.mock("../notify", () => ({ escapeHtml: (s: string) => s, tgDeliveryOutcome: () => "delivered", tgSend: jest.fn(), vkCanReceive: jest.fn(), vkSend: jest.fn() }));

import { buyerBotChannel, extractChatApiKeys, handleWbChatKey, redirectWbBuyerToBot } from "../wb-chat-key";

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

  it("одно событие — один разбор", async () => {
    const db = fakeDb(order());
    const deps = { sendWb: jest.fn().mockResolvedValue(true), channel: async () => null, apply: jest.fn().mockResolvedValue({ kind: "failed", error: "bad_key" }), park: jest.fn().mockResolvedValue(false) };
    await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, deps);
    expect(await handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "m1", wbCode: "TM6MZJ3", rawText: KEY }, deps)).toBe("duplicate");
  });

  it("переадресация в бот: в бот раз в 6 ч, в WB — каждый раз", async () => {
    const db = fakeDb(order({ user: { tgId: "5", vkId: null } }));
    const sendWb = jest.fn().mockResolvedValue(true);
    const sendBot = jest.fn().mockResolvedValue(true);
    const deps = { sendWb, sendBot, channel: async () => ({ kind: "tg" as const, id: "5" }), now: () => 1_000 };
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3", reason: "message", quote: "где робуксы" }, deps)).toBe(true);
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3", reason: "message" }, deps)).toBe(true);
    expect(sendBot).toHaveBeenCalledTimes(1);
    expect(sendBot.mock.calls[0][1]).toContain("где робуксы");
    expect(sendWb).toHaveBeenCalledTimes(2);
  });

  it("бота нет — переадресации нет", async () => {
    const db = fakeDb(order());
    expect(await redirectWbBuyerToBot(db, { marketplaceOrderId: "m1", wbCode: "TM6MZJ3", reason: "pass" }, { channel: async () => null })).toBe(false);
  });
});
