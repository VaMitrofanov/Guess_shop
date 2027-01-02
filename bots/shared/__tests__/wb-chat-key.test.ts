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

  /* 02.01.2027: 18 ключей от пяти покупателей упёрлись в «заказ не оформлен»,
     двое из них вернули деньги. Ключ создаёт и пассы, и заказ. */
  describe("заказа по коду нет", () => {
    const made = (...prices: number[]) => ({ created: prices.map((priceInRobux, i) => ({ gamePassId: 900 + i, priceInRobux })) });
    const MP = {
      id: "mp1", wbOrderId: "6631572702", cancelledAt: null, claimOpenedAt: null, denominationSnapshot: 1000,
      finalPriceKopecks: 99900, priceKopecks: 99900, wbCodeId: "code1",
      wbCode: { userId: null, status: "AVAILABLE", isUsed: false, robloxNick: null, user: null },
    };
    function setup(over: { mp?: Record<string, unknown> | null; held?: boolean; passes?: unknown; raw?: string; owner?: string | null; race?: boolean; deps?: Record<string, unknown> } = {}) {
      const create = jest.fn(async ({ data }) => {
        if (over.race) throw new Error("Unique constraint failed on the fields: (`wbCode`)");
        return { ...data, id: "new1", userId: "svc", createdAt: new Date() };
      });
      const tx = { wbOrder: { create }, wbOrderGamepass: { createMany: jest.fn() }, wbCode: { update: jest.fn() } };
      const db = {
        ...fakeDb(null), ...{
          wbMarketplaceOrder: { findFirst: jest.fn().mockResolvedValue(over.mp === null ? null : { ...MP, ...over.mp }) },
          orderHold: { findUnique: jest.fn().mockResolvedValue(over.held ? { releasedAt: null } : null) },
          $transaction: jest.fn(async (run: (t: unknown) => unknown) => run(tx)),
        },
      };
      const sendWb = jest.fn().mockResolvedValue(true);
      const alertAdmins = jest.fn().mockResolvedValue(undefined);
      const orderCard = jest.fn().mockResolvedValue(undefined);
      const createPasses = jest.fn().mockResolvedValue(over.passes ?? made(1429));
      const run = () => handleWbChatKey(db, { eventId: "e1", marketplaceOrderId: "mp1", wbCode: "YMS2FSE", rawText: over.raw ?? KEY }, {
        sendWb, alertAdmins, orderCard, createPasses, channel: async () => null,
        ownerOfKey: async () => (over.owner === undefined ? "KeyOwner" : over.owner), ...over.deps,
      });
      return { run, db, tx, create, sendWb, alertAdmins, orderCard, createPasses, said: () => String(sendWb.mock.calls[0][1]) };
    }

    it("пасс и заказ создаём сами: «К выкупу», ник владельца ключа, код погашен, карточка админам", async () => {
      const t = setup();
      expect(await t.run()).toBe("applied");
      expect(t.createPasses.mock.calls[0][0]).toMatchObject({ apiKey: KEY, nick: "KeyOwner", targets: [1429], wbCode: "YMS2FSE" });
      expect(t.create.mock.calls[0][0].data).toMatchObject({ amount: 1000, status: "PENDING", wbCode: "YMS2FSE", robloxUsername: "KeyOwner", gamepassId: "900", orderSource: "WB_DBS", saleAmountKopecks: 99900 });
      expect(t.tx.wbCode.update.mock.calls[0][0].data).toMatchObject({ isUsed: true, status: "CLAIMED" });
      expect(t.orderCard.mock.calls[0][0]).toMatchObject({ id: "new1", gamepassUrl: "https://www.roblox.com/game-pass/900" });
      expect(t.said()).toContain("геймпасс создали сами на аккаунте KeyOwner");
      expect(t.said()).not.toContain("Откройте ссылку");
      expect(t.alertAdmins).not.toHaveBeenCalled();
    });

    it("больше 1500 — набор частями одним заказом", async () => {
      const t = setup({ mp: { denominationSnapshot: 2000 } });
      t.createPasses.mockImplementation(async ({ targets }: { targets: number[] }) => made(...targets));
      expect(await t.run()).toBe("applied");
      const rows = t.tx.wbOrderGamepass.createMany.mock.calls[0][0].data as { amount: number }[];
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(2000);
    });

    it("не хватает прав — говорим, что поправить; заказа нет, код цел, админов не зовём", async () => {
      const t = setup({ passes: { created: [], error: "bad_scope", keyScopes: [] } });
      expect(await t.run()).toBe("key_fault");
      expect(t.said()).toContain("пришлите его сюда ещё раз");
      expect(t.db.$transaction).not.toHaveBeenCalled();
      expect(t.alertAdmins).not.toHaveBeenCalled();
    });

    it.each([
      ["аннулирован", { wbCode: { ...MP.wbCode, status: "REVOKED" } }],
      ["отменён", { cancelledAt: new Date() }],
    ])("код %s — деньги вернулись: ни пасса, ни заказа", async (_label, mp) => {
      const t = setup({ mp });
      expect(await t.run()).toBe("money_back");
      expect(t.createPasses).not.toHaveBeenCalled();
      expect(t.create).not.toHaveBeenCalled();
    });

    it.each([
      ["открыт возврат", { mp: { claimOpenedAt: new Date() } }, "claim_open"],
      ["код заморожен", { held: true }, "code_held"],
      ["владельца ключа не узнали", { owner: null }, "nick_not_found"],
      ["Roblox отказал", { passes: { created: [], error: "roblox_error" } }, "roblox_error"],
    ])("%s — заказ не создаём, решает человек", async (_label, over, error) => {
      const t = setup(over);
      expect(await t.run()).toBe("failed");
      expect(t.create).not.toHaveBeenCalled();
      expect(t.alertAdmins).toHaveBeenCalledTimes(1);
      expect(t.said()).toContain("Передали коллеге");
      expect(t.db.wbMarketplaceEvent.update.mock.calls[0][0].data.payload).toMatchObject({ outcome: "failed", error });
    });

    it.each([
      ["набор не полный", { mp: { denominationSnapshot: 2000 }, passes: { ...made(1429), error: "network" } }],
      ["заказ появился, пока создавали", { race: true }],
    ])("%s — админам номера пассов", async (_label, over) => {
      const t = setup(over);
      expect(await t.run()).toBe("partial");
      expect(t.alertAdmins.mock.calls[0][0]).toBe("partial");
      expect(t.alertAdmins.mock.calls[0][1].lines.join()).toContain("900");
      expect(t.orderCard).not.toHaveBeenCalled();
    });

    it("заказ появился раньше нас — идём обычным путём, второго набора нет", async () => {
      const t = setup({ deps: { apply: jest.fn().mockResolvedValue({ kind: "skipped", why: "served" }) } });
      t.db.wbOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValue(order());
      expect(await t.run()).toBe("has_pass");
      expect(t.createPasses).not.toHaveBeenCalled();
    });

    it("обрезанный ключ — причина сразу; заказа WB нет — прежний ответ", async () => {
      const cut = setup({ raw: `${fakeKey().slice(0, 255)}…` });
      expect(await cut.run()).toBe("key_fault");
      expect(cut.createPasses).not.toHaveBeenCalled();
      const none = setup({ mp: null });
      expect(await none.run()).toBe("not_started");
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
