import fs from "node:fs";
import path from "node:path";

const mockDetails = jest.fn();
const mockCard = jest.fn();
const mockAttached = jest.fn();
const mockRejected = jest.fn();
const mockAudit = jest.fn();
const mockCreate = jest.fn();
const mockBuyerChat = jest.fn();

jest.mock("../roblox", () => ({ getGamepassDetails: (...a: unknown[]) => mockDetails(...a) }));
jest.mock("../order-card-live", () => ({ deliverOrderCard: (_db: unknown, card: unknown) => mockCard(card) }));
jest.mock("../wb-delivery-admin-notify", () => ({
  notifyDbsChatGamepassAttached: (...a: unknown[]) => mockAttached(...a),
  notifyDbsChatGamepassRejected: (...a: unknown[]) => mockRejected(...a),
}));
jest.mock("../dbs-buyout-order", () => ({ createDbsBuyoutOrder: (...a: unknown[]) => mockCreate(...a) }));
jest.mock("../wb-chat-notify", () => ({ notifyBuyerViaWbChat: (...a: unknown[]) => mockBuyerChat(...a) }));
jest.mock("../order-audit", () => ({
  auditGamepassSubmitted: (...a: unknown[]) => mockAudit(...a),
  ORDER_AUDIT_TYPE: {},
}));

import { attachClosingPasses, attachGamepassFromSupport, findGamepassRefInChatText, tryAttachGamepassFromChat, type ChatGamepassDb } from "../wb-chat-gamepass";

/**
 * Геймпасс, присланный покупателем в чат Wildberries.
 *
 * Покупатель шлёт ссылку туда, где с ним уже разговаривали, — в переписку WB.
 * Раньше это никуда не приводило: оператор видел превью текста, заказ висел.
 * Теперь автоматика собирает им заказ, и вот чего ей делать нельзя:
 *   • верить тексту вместо Roblox;
 *   • брать ник из заказа вместо владельца пасса (робуксы уйдут владельцу);
 *   • трогать замороженный или уже собранный заказ;
 *   • шуметь на числах, которые пассом не оказались.
 */

const ref = { wbOrderId: "123", code: "JS6NQB9" };
const order = {
  id: "ord_1", amount: 500, status: "AWAITING_GAMEPASS", platform: "TG",
  orderSource: "WB_DBS", wbCode: "JS6NQB9", robloxUsername: null,
  gamepassUrl: null, userId: "u1", createdAt: new Date(), heldAt: null,
};

/** Мок Prisma: тесту нужны и вызовы модуля, и `.mock` у самих функций. */
const asDb = (mock: ReturnType<typeof makeDb>) => mock as unknown as ChatGamepassDb;

function makeDb(over: Record<string, unknown> = {}) {
  return {
    wbOrder: {
      findFirst: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
    wbCode: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderHold: { findUnique: jest.fn().mockResolvedValue(null) },
    orderEvent: { create: jest.fn().mockResolvedValue({}) },
    user: { findUnique: jest.fn().mockResolvedValue({ username: "buyer", tgId: "5", vkId: null, name: "Юра" }) },
    ...over,
  };
}

beforeEach(() => {
  mockDetails.mockReset().mockResolvedValue({
    id: "1967540063", name: "715", price: 715, creatorId: 1,
    creatorName: "Alumette277", isActive: true,
  });
  mockCard.mockReset().mockResolvedValue(undefined);
  mockAttached.mockReset();
  mockRejected.mockReset();
  mockAudit.mockReset();
  mockCreate.mockReset().mockResolvedValue({
    id: "new_1", amount: 800, status: "PENDING", platform: "TG", orderSource: "WB_DBS",
    wbCode: "PXGLH7F", userId: "admin", createdAt: new Date(),
  });
  mockBuyerChat.mockReset().mockResolvedValue({ sent: true });
});

describe("findGamepassRefInChatText", () => {
  test("ссылка в любом месте сообщения", () => {
    expect(findGamepassRefInChatText("вот держите https://www.roblox.com/game-pass/1967540063/715 спасибо"))
      .toBe("1967540063");
  });

  test("голый ID отдельным словом", () => {
    expect(findGamepassRefInChatText("мой пасс 1967540063")).toBe("1967540063");
  });

  test("телефон пассом не считается", () => {
    expect(findGamepassRefInChatText("мой номер 79991234567")).toBeNull();
  });

  test("два длинных числа — это догадка, а догадка стоит чужого пасса", () => {
    expect(findGamepassRefInChatText("1967540063 или 1967540064")).toBeNull();
  });

  test("код доставки и номинал не длинные числа и не ловятся", () => {
    expect(findGamepassRefInChatText("код 367516, сумма 500")).toBeNull();
  });

  /* Обе проверки ниже — с ЖИВЫХ данных 07.09.2026: прогон разбора по 738
     сообщениям покупателей нашёл 11 совпадений, из которых одно было чужим. */

  test("служебная строка WB «по товару <nmId>» пассом не считается", () => {
    // WB помечает её то `seller`, то `client` — фильтра по отправителю мало.
    expect(findGamepassRefInChatText("Чат с покупателем по товару 967446616")).toBeNull();
  });

  test("номер нашего товара на WB отсекается и по числу", () => {
    expect(findGamepassRefInChatText("вопрос по 967446616", 967446616)).toBeNull();
    expect(findGamepassRefInChatText("вот пасс 1967540063", 967446616)).toBe("1967540063");
  });

  test("адрес Creator Hub читается ссылкой, а не догадкой по длине числа", () => {
    expect(findGamepassRefInChatText(
      "https://create.roblox.com/dashboard/creations/experiences/10342798258/passes/1966753478/configure",
    )).toBe("1966753478");
  });
});

describe("tryAttachGamepassFromChat", () => {
  test("годный пасс собирает заказ, ник берётся у ВЛАДЕЛЬЦА пасса", async () => {
    const db = makeDb();
    const out = await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "https://www.roblox.com/game-pass/1967540063" });

    expect(out).toMatchObject({ kind: "attached", gamepassId: "1967540063", nick: "Alumette277" });
    const data = db.wbOrder.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "PENDING", robloxUsername: "Alumette277", gamepassId: "1967540063" });
    // Защёлка от гонки: пока ходили в Roblox, заказ могли оформить в боте.
    expect(db.wbOrder.updateMany.mock.calls[0][0].where.status).toBe("AWAITING_GAMEPASS");
    expect(mockAttached).toHaveBeenCalled();
    expect(mockCard).toHaveBeenCalledWith(expect.objectContaining({ viaChat: true, creatorName: "Alumette277" }));
  });

  test("увед называет и заказ, и Pass ID — это и просил владелец", async () => {
    await tryAttachGamepassFromChat(asDb(makeDb()), { ref, wbCode: "JS6NQB9", text: "1967540063" });
    expect(mockAttached).toHaveBeenCalledWith(ref, expect.objectContaining({
      wbCode: "JS6NQB9", gamepassId: "1967540063", nick: "Alumette277", price: 715, amount: 500,
    }));
  });

  test("не та цена — не подставляем, зовём оператора", async () => {
    mockDetails.mockResolvedValue({ id: "1", name: "x", price: 500, creatorId: 1, creatorName: "Alumette277", isActive: true });
    const db = makeDb();
    const out = await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" });
    expect(out.kind).toBe("rejected");
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    expect(mockRejected).toHaveBeenCalled();
  });

  test("пасс не в продаже — не подставляем", async () => {
    mockDetails.mockResolvedValue({ id: "1", name: "x", price: 715, creatorId: 1, creatorName: "Alumette277", isActive: false });
    const db = makeDb();
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("rejected");
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
  });

  test("скрытый плейс не отказ: пасс в продаже и по цене — собираем заказ", async () => {
    // Игру покупателя не видно миру (новый аккаунт получает приватный плейс),
    // но Roblox подтверждает продажу и цену — выкуп у нас ручной, этого хватает.
    mockDetails.mockResolvedValue({
      id: "1967540063", name: "715", price: 715, creatorId: 1,
      creatorName: "Alumette277", isActive: true, isGamePrivate: true,
    });
    const db = makeDb();
    const out = await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" });
    expect(out.kind).toBe("attached");
    expect(db.wbOrder.updateMany).toHaveBeenCalled();
    expect(mockRejected).not.toHaveBeenCalled();
  });

  test("чужой владелец при подтверждённом нике — решает человек, не автоматика", async () => {
    const db = makeDb({
      wbOrder: {
        findFirst: jest.fn().mockResolvedValue({ ...order, robloxUsername: "SomeoneElse" }),
        updateMany: jest.fn(),
      },
    });
    const out = await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" });
    expect(out).toMatchObject({ kind: "rejected" });
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    expect(String(mockRejected.mock.calls[0][1].reason)).toContain("Alumette277");
  });

  test("Roblox не признал число пассом — ни действия, ни шума", async () => {
    mockDetails.mockResolvedValue(null);
    const db = makeDb();
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1234567890" })).kind).toBe("skipped");
    expect(mockRejected).not.toHaveBeenCalled();
    expect(mockAttached).not.toHaveBeenCalled();
  });

  test("Roblox недоступен — вслепую не принимаем", async () => {
    mockDetails.mockResolvedValue({ id: "1", name: "x", price: 0, creatorId: 0, isActive: false, validationSkipped: true });
    const db = makeDb();
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("skipped");
    expect(mockRejected).not.toHaveBeenCalled();
  });

  test("замороженный заказ автоматика не трогает", async () => {
    const db = makeDb({
      wbOrder: { findFirst: jest.fn().mockResolvedValue({ ...order, heldAt: new Date() }), updateMany: jest.fn() },
    });
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("skipped");
    expect(mockDetails).not.toHaveBeenCalled();
  });

  test("заморозка по коду (заказ ещё не помечен) тоже держит", async () => {
    const db = makeDb({ orderHold: { findUnique: jest.fn().mockResolvedValue({ releasedAt: null }) } });
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("skipped");
    expect(mockDetails).not.toHaveBeenCalled();
  });

  test("уже собранный заказ не пересобираем", async () => {
    const db = makeDb({
      wbOrder: { findFirst: jest.fn().mockResolvedValue({ ...order, status: "PENDING" }), updateMany: jest.fn() },
    });
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("skipped");
  });

  test("гонка: заказ оформили, пока мы ходили в Roblox — тихо отступаем", async () => {
    const db = makeDb({
      wbOrder: {
        findFirst: jest.fn().mockResolvedValue(order),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
      },
    });
    expect((await tryAttachGamepassFromChat(asDb(db), { ref, wbCode: "JS6NQB9", text: "1967540063" })).kind).toBe("skipped");
    expect(mockAttached).not.toHaveBeenCalled();
    expect(mockCard).not.toHaveBeenCalled();
  });
});

/* 31.10.2026, PXGLH7F: покупатель без Telegram и VK прислал пасс в чат WB, а
   заказа по коду не было — пасс молча терялся. Теперь бот создаёт заказ сам. */
describe("заказа по коду нет — создаём из чата", () => {
  const mp = {
    id: "mp1", wbOrderId: "6159519276", cancelledAt: null, claimOpenedAt: null,
    denominationSnapshot: 800, finalPriceKopecks: 78700, priceKopecks: 78700, wbCodeId: "code1",
    wbCode: { userId: null, status: "AVAILABLE", isUsed: false },
  };
  const pxRef = { wbOrderId: "6159519276", code: "PXGLH7F" };
  const noOrderDb = (over: Record<string, unknown> = {}, mpOver: Record<string, unknown> = {}) => makeDb({
    wbOrder: {
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    wbMarketplaceOrder: { findFirst: jest.fn().mockResolvedValue({ ...mp, ...mpOver }) },
    $transaction: jest.fn(),
    ...over,
  });
  const pass = { id: "2060358355", name: "На 800 робуксов", price: 1143, creatorId: 4948262834, creatorName: "anya2918", isActive: true };

  test("годный пасс — заказ в «К выкупу» на номинал DBS, ник владельца, ответ покупателю", async () => {
    mockDetails.mockResolvedValue(pass);
    const out = await tryAttachGamepassFromChat(asDb(noOrderDb()), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
    expect(out).toMatchObject({ kind: "attached", gamepassId: "2060358355", nick: "anya2918", wbCode: "PXGLH7F" });
    expect(mockCreate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      activationCode: "PXGLH7F", wbCodeId: "code1", denomination: 800, gamepassId: "2060358355",
      nick: "anya2918", saleAmountKopecks: 78700,
    }));
    expect(mockAttached).toHaveBeenCalledWith(pxRef, expect.objectContaining({ created: true, amount: 800 }));
    expect(mockBuyerChat).toHaveBeenCalledWith(expect.anything(), "PXGLH7F", expect.stringContaining("anya2918"), { skipIfClaimOpen: true });
    expect(mockCard).toHaveBeenCalled();
  });

  test("отмена или открытый возврат — заказ не создаём", async () => {
    mockDetails.mockResolvedValue(pass);
    for (const mpOver of [{ cancelledAt: new Date() }, { claimOpenedAt: new Date() }]) {
      const out = await tryAttachGamepassFromChat(asDb(noOrderDb({}, mpOver)), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
      expect(out.kind).toBe("skipped");
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("статус кода не важен: открыт на сайте, погашен, но заказа нет — создаём (ESVPTWB)", async () => {
    mockDetails.mockResolvedValue(pass);
    for (const wbCode of [{ userId: null, status: "RESERVED", isUsed: false }, { userId: "u7", status: "CLAIMED", isUsed: true }]) {
      mockCreate.mockClear();
      const out = await tryAttachGamepassFromChat(asDb(noOrderDb({}, { wbCode })), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
      expect(out.kind).toBe("attached");
      // Владелец кода известен — заказ привязан к нему, иначе остаётся на служебной учётке.
      expect(mockCreate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ wbCodeUserId: wbCode.userId }));
    }
  });

  test("код аннулирован — деньги вернулись: заказа нет, оператору причина", async () => {
    mockDetails.mockResolvedValue(pass);
    const out = await tryAttachGamepassFromChat(asDb(noOrderDb({}, { wbCode: { userId: null, status: "REVOKED", isUsed: false } })),
      { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
    expect(out.kind).toBe("rejected");
    expect(mockCreate).not.toHaveBeenCalled();
    expect(String(mockRejected.mock.calls[0][1].reason)).toMatch(/аннулирован/);
  });

  test("код заморожен — не создаём, оператору причина", async () => {
    mockDetails.mockResolvedValue(pass);
    const db = noOrderDb({ orderHold: { findUnique: jest.fn().mockResolvedValue({ releasedAt: null }) } });
    const out = await tryAttachGamepassFromChat(asDb(db), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
    expect(out.kind).toBe("rejected");
    expect(mockCreate).not.toHaveBeenCalled();
    expect(String(mockRejected.mock.calls[0][1].reason)).toMatch(/заморожен/);
  });

  test("не та цена или пасс не в продаже — оператору, без заказа", async () => {
    mockDetails.mockResolvedValue({ ...pass, price: 715 });
    expect((await tryAttachGamepassFromChat(asDb(noOrderDb()), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" })).kind).toBe("rejected");
    mockDetails.mockResolvedValue({ ...pass, isActive: false });
    expect((await tryAttachGamepassFromChat(asDb(noOrderDb()), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" })).kind).toBe("rejected");
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("на пасс уже есть живой заказ — второй не создаём", async () => {
    mockDetails.mockResolvedValue(pass);
    const db = noOrderDb({
      wbOrder: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(1) },
    });
    const out = await tryAttachGamepassFromChat(asDb(db), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
    expect(out.kind).toBe("rejected");
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("гонка двух сообщений: уникальный код не дал второй заказ — тихо отступаем", async () => {
    mockDetails.mockResolvedValue(pass);
    mockCreate.mockRejectedValue(new Error("Unique constraint failed on the fields: (`wbCode`)"));
    const out = await tryAttachGamepassFromChat(asDb(noOrderDb()), { ref: pxRef, wbCode: "PXGLH7F", text: "2060358355" });
    expect(out.kind).toBe("skipped");
    expect(mockAttached).not.toHaveBeenCalled();
  });
});

describe("воркер зовёт разбор", () => {
  const sync = fs.readFileSync(path.join(process.cwd(), "bots/shared/wb-sync/chats.ts"), "utf8");

  test("пасс разбирается и после закрытия доставки (31.10.2026)", () => {
    // `completedAt` у DBS — «доставка закрыта»: с ним в условии подстановка
    // не сработала ни разу, потому что пасс всегда приходит после кода.
    const line = sync.slice(sync.indexOf("findGamepassRefsInChatText(rawText, order.nmId).length &&") - 120,
      sync.indexOf("findGamepassRefsInChatText(rawText, order.nmId).length &&") + 80);
    expect(line).not.toContain("completedAt");
  });

  const source = fs.readFileSync(path.join(process.cwd(), "bots/shared/wb-sync/chats.ts"), "utf8");

  test("только на сообщениях покупателя и только когда в тексте что-то есть", () => {
    expect(source).toContain("findGamepassRefsInChatText(rawText, order.nmId).length");
    expect(source).toContain("tryAttachGamepassFromChat");
    // Дешёвый разбор стоит ДО похода в базу за карточкой заказа.
    expect(source.indexOf("findGamepassRefsInChatText(rawText, order.nmId).length"))
      .toBeLessThan(source.indexOf("tryAttachGamepassFromChat(db"));
  });
});

/* 27.12.2026, владелец: «2000 мы не принимаем, а дробим заказы на 1500+500,
   1000 х2 и тд». Один пасс больше 1500 на руки не берём ни в чате WB, ни в
   поддержке: отвечаем, какие пассы нужны, а присланные по одному складываем. */
describe("заказ больше 1500 — только набором", () => {
  const big = { ...order, amount: 2000, wbCode: "A7NT83T" };
  const pass2858 = { id: "1595350420", name: "Pass", price: 2858, creatorId: 1, creatorName: "BOBIK_2155", isActive: true };
  const cursor = () => ({ findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() });

  /** Копилка набора и транзакция в памяти: второе сообщение видит первое. */
  function setDb(over: Record<string, unknown> = {}) {
    const rows = new Map<string, unknown>();
    const db = {
      ...makeDb({
        wbOrder: { findFirst: jest.fn().mockResolvedValue(big), findMany: jest.fn().mockResolvedValue([big]), updateMany: jest.fn().mockResolvedValue({ count: 1 }), count: jest.fn().mockResolvedValue(0) },
        ...over,
      }),
      wbOrderGamepass: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn(), createMany: jest.fn() },
      wbSyncCursor: {
        findUnique: jest.fn(async (args: { where: { stream: string } }) => (rows.has(args.where.stream) ? { metadata: rows.get(args.where.stream) } : null)),
        upsert: jest.fn(async (args: { where: { stream: string }; update: { metadata: unknown } }) => { rows.set(args.where.stream, args.update.metadata); }),
        deleteMany: jest.fn(async (args: { where: { stream: { in: string[] } } }) => { args.where.stream.in.forEach((stream) => rows.delete(stream)); }),
      },
      $transaction: jest.fn(async (run: (tx: unknown) => unknown): Promise<unknown> => run(db)),
      rows,
    };
    return db;
  }
  /** Пассы у Roblox: id → цена, владелец один. */
  const sells = (prices: Record<string, number>, creatorName = "BOBIK_2155") =>
    mockDetails.mockImplementation(async (id: string) => (prices[id] ? { ...pass2858, id, price: prices[id], creatorName } : null));
  const buyerTexts = () => mockBuyerChat.mock.calls.map((call) => String(call[2]));

  test("чат WB: пасс за 2858 к заказу 2000 — не берём, покупателю шаги набора, админам цены", async () => {
    mockDetails.mockResolvedValue(pass2858);
    const db = setDb();
    const out = await tryAttachGamepassFromChat(asDb(db as never), { ref, wbCode: "A7NT83T", text: "1595350420" });
    expect(out.kind).toBe("rejected");
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    expect(mockRejected).toHaveBeenCalledWith(ref, expect.objectContaining({ gamepassId: "1595350420", prices: [2143, 715] }));
    expect(buyerTexts()).toHaveLength(1);
    expect(buyerTexts()[0]).toMatch(/2858 R\$ слишком крупный[\s\S]*2143 R\$[\s\S]*715 R\$/);
    expect(buyerTexts()[0]).not.toMatch(/<[^>]+>/);
  });

  test("поддержка: пасс за 2858 к заказу 2000 — отказ с готовым ответом клиенту", async () => {
    mockDetails.mockResolvedValue(pass2858);
    const db = setDb();
    const out = await attachGamepassFromSupport(db as never, { orderIds: ["ord_1"], gamepassId: "1595350420" });
    expect(out).toMatchObject({ kind: "rejected", toBuyer: true, prices: [2143, 715], buyerText: expect.stringContaining("слишком крупный") });
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
  });

  test("чат WB: 1500 одним сообщением, 500 другим — второй закрывает заказ набором", async () => {
    sells({ "1595350420": 2143, "1595350421": 715 });
    const db = setDb();
    const say = (text: string) => tryAttachGamepassFromChat(asDb(db as never), { ref, wbCode: "A7NT83T", text });
    await say("1595350420");
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    expect(buyerTexts()[0]).toContain("Осталось 500 R$ — пришлите геймпасс за 715 R$");

    expect(await say("вот второй 1595350421")).toMatchObject({ kind: "attached", nick: "BOBIK_2155" });
    expect(db.wbOrderGamepass.createMany.mock.calls[0][0].data.map((part: { gamepassId: string; amount: number }) => [part.gamepassId, part.amount]))
      .toEqual([["1595350420", 1500], ["1595350421", 500]]);
    expect(db.rows.size).toBe(0);
    expect(mockAttached).toHaveBeenCalledWith(ref, expect.objectContaining({ gamepassId: "1595350420 + 1595350421", amount: 2000 }));
    expect(mockCard).toHaveBeenCalledTimes(1);
  });

  test("чат WB: два пасса по 1000 одним сообщением — сразу набор", async () => {
    sells({ "1595350420": 1429, "1595350421": 1429 });
    const db = setDb();
    const out = await tryAttachGamepassFromChat(asDb(db as never), {
      ref, wbCode: "A7NT83T", text: "https://www.roblox.com/game-pass/1595350420 https://www.roblox.com/game-pass/1595350421",
    });
    expect(out.kind).toBe("attached");
    expect(db.wbOrderGamepass.createMany.mock.calls[0][0].data.map((part: { amount: number }) => part.amount)).toEqual([1000, 1000]);
    expect(buyerTexts()).toEqual([expect.stringContaining("1000 + 1000 = 2000 R$")]);
  });

  test("заказа по коду ещё нет — копим под кодом, заказ создаём, когда сумма сошлась", async () => {
    sells({ "1595350420": 2143, "1595350421": 715 });
    const db = setDb({
      wbOrder: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0) },
      wbMarketplaceOrder: { findFirst: jest.fn().mockResolvedValue({
        id: "mp1", wbOrderId: "6159519276", cancelledAt: null, claimOpenedAt: null, denominationSnapshot: 2000,
        finalPriceKopecks: 178700, priceKopecks: 178700, wbCodeId: "code1", wbCode: { userId: null, status: "AVAILABLE", isUsed: false },
      }) },
    });
    const say = (text: string) => tryAttachGamepassFromChat(asDb(db as never), { ref, wbCode: "A7NT83T", text });
    await say("1595350420");
    expect(mockCreate).not.toHaveBeenCalled();
    expect([...db.rows.keys()]).toEqual(["split-collect:code:A7NT83T"]);

    expect((await say("1595350421")).kind).toBe("attached");
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      denomination: 2000, gamepassId: "1595350420", nick: "BOBIK_2155",
      parts: [expect.objectContaining({ amount: 1500 }), expect.objectContaining({ amount: 500 })],
    }));
    expect(db.rows.size).toBe(0);
  });

  describe("набор, найденный на аккаунте (`attachClosingPasses`)", () => {
    const passes = [{ gamepassId: "1595350420", name: "a", price: 2143, amount: 1500 }, { gamepassId: "1595350421", name: "b", price: 715, amount: 500 }];

    test("обе части живы и на этом нике — заказ в выкуп частями", async () => {
      sells({ "1595350420": 2143, "1595350421": 715 });
      const db = setDb();
      expect(await attachClosingPasses(db as never, big, passes, "bobik_2155")).toEqual({ nick: "BOBIK_2155", prices: [2143, 715] });
      expect(db.wbOrderGamepass.createMany).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["сменила владельца", { creatorName: "someone_else" }],
      ["снята с продажи", { isActive: false }],
      ["подорожала", { price: 900 }],
      ["Roblox не ответил", { validationSkipped: true }],
    ])("одна часть %s — не ставим ничего", async (_why, change) => {
      mockDetails.mockImplementation(async (id: string) => ({ ...pass2858, id, ...(id === "1595350421" ? Object.assign({ price: 715 }, change) : { price: 2143 }) }));
      const db = setDb();
      expect(await attachClosingPasses(db as never, big, passes, "BOBIK_2155")).toBeNull();
      expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
    });
  });

  test("часть набора (27.11.2026): 2143 к заказу на 2000 → принята, осталось 500", async () => {
    mockDetails.mockResolvedValue({ ...pass2858, price: 2143 });
    const c = cursor();
    const db = { ...makeDb({ wbOrder: { findMany: jest.fn().mockResolvedValue([big]), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0) } }), wbSyncCursor: c };
    const out = await attachGamepassFromSupport(db as never, { orderIds: ["ord_1"], gamepassId: "1595350420" });
    expect(out).toMatchObject({ kind: "partial", remaining: 500, need: [500] });
    expect(c.upsert).toHaveBeenCalled();
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
  });

  test("чат WB: 1429 к заказу на 2000 → часть 1000, осталось 1000", async () => {
    mockDetails.mockResolvedValue({ ...pass2858, price: 1429 });
    const c = cursor();
    const db = { ...makeDb({ wbOrder: { findFirst: jest.fn().mockResolvedValue(big), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0) } }), wbSyncCursor: c };
    await tryAttachGamepassFromChat(asDb(db as never), { ref, wbCode: "A7NT83T", text: "1595350420" });
    expect(c.upsert).toHaveBeenCalled();
    expect(db.wbOrder.updateMany).not.toHaveBeenCalled();
  });

  test("цена = сумма заказа (забыли 30 %) — не часть, а подсказка про цену", async () => {
    mockDetails.mockResolvedValue({ ...pass2858, price: 2000 });
    const c = cursor();
    const db = { ...makeDb({ wbOrder: { findFirst: jest.fn().mockResolvedValue(big), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(0) } }), wbSyncCursor: c };
    const out = await tryAttachGamepassFromChat(asDb(db as never), { ref, wbCode: "A7NT83T", text: "1595350420" });
    expect(out.kind).toBe("rejected");
    expect(c.upsert).not.toHaveBeenCalled();
  });

  test("1500 — одним пассом", async () => {
    mockDetails.mockResolvedValue({ ...pass2858, price: 2143 });
    const db = makeDb({ wbOrder: { findMany: jest.fn().mockResolvedValue([{ ...big, amount: 1500 }]), updateMany: jest.fn().mockResolvedValue({ count: 1 }), count: jest.fn().mockResolvedValue(0) } });
    const out = await attachGamepassFromSupport(db as never, { orderIds: ["ord_1"], gamepassId: "1595350420" });
    expect(out.kind).toBe("attached");
  });
});
