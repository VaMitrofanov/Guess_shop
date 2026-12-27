/* ─────────────────────────────────────────────────────────────────────────────
   Приём геймпасса — один сценарий на TG и ВК (волна 2, 14.12.2026).

   Что защищается (деньги):
     - код занимается в той же транзакции, что и заказ; чужой код — отказ;
     - прямой заказ (`DIR-…`) код не занимает;
     - тот же пасс на заказе в очереди — повтор без записи (двойные карточки);
     - другой пасс — замена с меткой, журнал перехода «клиент заменил»;
     - выполненный заказ — «уже выполнен», а не «обрабатывается» (CXH5GAP; в ВК
       было «обрабатывается»);
     - разбивка не сходится — ничего не пишется;
     - Roblox недоступен — цена в ответе = цене ЧАСТИ, алерт — через
       маршрутизацию админов (в ВК шёл по ADMIN_IDS мимо неё);
     - больше 1500 на руки одним пассом не принимаем (27.12.2026): просим набор,
       а присланные по одному пассы складываем.
   ───────────────────────────────────────────────────────────────────────── */

jest.mock("../roblox", () => ({ getGamepassDetails: jest.fn(), getGamepassProductInfo: jest.fn(async () => null) }));
jest.mock("../notify", () => ({
  tgSend: jest.fn(async () => ({ ok: true })),
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async () => 1) }));
jest.mock("../admin", () => ({ ROBLOX_NICK_RE: /^[A-Za-z0-9_]{3,20}$/ }));
jest.mock("../wb-order-source", () => ({ resolveWbOrderSource: jest.fn(async () => "WB") }));
jest.mock("../order-status", () => ({ recordOrderMove: jest.fn(async () => undefined) }));
jest.mock("../order-audit", () => ({ auditGamepassSubmitted: jest.fn(async () => undefined) }));
jest.mock("../nick", () => ({ noteProbableNick: jest.fn(async () => undefined) }));
jest.mock("../gamepass-stuck-notice", () => ({ reportGamepassFail: jest.fn(async () => undefined), clearGamepassFails: jest.fn() }));
jest.mock("../direct-plan", () => ({ acceptDirectSelection: jest.fn(async () => ({ ok: true })) }));
jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: () => true }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  commitGamepassOrder,
  commitResultScreen,
  gamepassAcceptedScreen,
  submitGamepass,
  type GamepassSubmitChannel,
} from "../flows/gamepass-submit";
import { flowPlainText, type FlowScreen } from "../flows/screen";
import { targetsToCreate } from "../gamepass-plan";
import { QUEST } from "../gamepass-quest";
import type { StoredQuestPlan } from "../quest-steps";
import { getGamepassDetails } from "../roblox";
import { sendAdminNotice } from "../admin-notice";
import { noticeText } from "../testing/notice";
import { recordOrderMove } from "../order-status";
import { auditGamepassSubmitted } from "../order-audit";

const detailsMock = getGamepassDetails as jest.Mock;
const moveMock = recordOrderMove as jest.Mock;

interface Code { id: string; code: string; userId: string | null; status: string; isUsed: boolean }
interface Order { userId?: string; id: string; wbCode: string; status: string; gamepassUrl: string | null; heldAt?: Date | null; heldReason?: string | null; amount: number; createdAt: Date }

/** Prisma в памяти: ровно то, что трогает транзакция приёма пасса. */
function fakeDb(input: { codes?: Code[]; orders?: Order[]; purchased?: number } = {}) {
  const codes = (input.codes ?? []).map((c) => ({ ...c }));
  const orders = (input.orders ?? []).map((o) => ({ ...o }));
  const parts: { orderId: string; gamepassId: string; amount: number }[] = [];
  const writes: string[] = [];
  const client = {
    wbCode: {
      updateMany: async ({ where, data }: { where: { code: string; OR: Record<string, unknown>[] }; data: Partial<Code> }) => {
        const hit = codes.filter((c) => c.code === where.code && where.OR.some((cond) =>
          Object.entries(cond).every(([k, v]) => (c as unknown as Record<string, unknown>)[k] === v)));
        hit.forEach((c) => Object.assign(c, data));
        if (hit.length) writes.push("code.claim");
        return { count: hit.length };
      },
      findFirst: async ({ where }: { where: { code: string } }) => codes.find((c) => c.code === where.code) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Code> }) => {
        const c = codes.find((x) => x.id === where.id)!;
        Object.assign(c, data);
        writes.push("code.update");
        return c;
      },
    },
    wbOrder: {
      // Как Prisma: строка — копия, а не ссылка на хранимую запись.
      findUnique: async ({ where, include }: { where: { wbCode: string }; include?: unknown }) => {
        const o = orders.find((x) => x.wbCode === where.wbCode);
        if (!o) return null;
        // `include` просит только «заказ уже закрыт?»: части и чей это заказ (канал в тестах — id 7).
        return include ? { ...o, splitGamepasses: parts.filter((p) => p.orderId === o.id), user: { tgId: "7", vkId: "7" } } : { ...o };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Order> }) => {
        const o = orders.find((x) => x.id === where.id)!;
        Object.assign(o, data);
        writes.push(`order.update:${data.status}`);
        return o;
      },
      create: async ({ data }: { data: Partial<Order> & { platform: string } }) => {
        const o = { id: `o${orders.length + 1}`, createdAt: new Date(), heldAt: null, ...data } as Order & { platform: string };
        orders.push(o);
        writes.push(`order.create:${data.platform}`);
        return o;
      },
    },
    wbOrderGamepass: {
      count: async () => input.purchased ?? 0,
      deleteMany: async () => { writes.push("parts.delete"); return { count: 0 }; },
      createMany: async ({ data }: { data: { orderId: string; gamepassId: string; amount: number }[] }) => { parts.push(...data); writes.push(`parts.create:${data.length}`); return { count: data.length }; },
    },
    user: {
      update: async () => { writes.push("user.nick"); return {}; },
      findUnique: async () => ({ id: "u1", tgId: null, name: null }),
    },
  };
  // Транзакция: откат = копии до вызова (упало — состояние прежнее).
  const db = {
    ...client,
    $transaction: async <T>(fn: (t: typeof client) => Promise<T>): Promise<T> => {
      const snapC = JSON.stringify(codes);
      const snapO = JSON.stringify(orders);
      const snapW = writes.length;
      try {
        return await fn(client);
      } catch (err) {
        codes.splice(0, codes.length, ...JSON.parse(snapC));
        orders.splice(0, orders.length, ...JSON.parse(snapO));
        writes.splice(snapW);
        throw err;
      }
    },
  };
  return { db: db as never, codes, orders, parts, writes };
}

const BASE = { platform: "TG" as const, userId: "u1", wbCode: "ABC1234", denomination: 500, passId: "555", parts: null, creator: "Kid", price: 715 };
const PASS = "https://www.roblox.com/game-pass/555";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("транзакция приёма пасса", () => {
  it("новый заказ: код занят, заказ «К выкупу» с площадкой, ник и аудит", async () => {
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false }] });
    const r = await commitGamepassOrder(f.db, { ...BASE, wbCode: "abc1234" }); // набрали строчными
    expect(r.kind).toBe("accepted");
    expect(f.writes).toEqual(["code.claim", "order.create:TG", "user.nick"]);
    expect(f.codes[0]).toMatchObject({ userId: "u1", isUsed: true, status: "CLAIMED" });
    expect(f.orders[0]).toMatchObject({ wbCode: "ABC1234", status: "PENDING", gamepassUrl: PASS });
    expect(auditGamepassSubmitted).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gamepassId: "555", creatorName: "Kid", price: 715 }));
    // Нового заказа не было «до» — журналу переходить не из чего.
    expect(moveMock).not.toHaveBeenCalled();
  });

  it("код чужой — отказ, ничего не записано", async () => {
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: "other", status: "CLAIMED", isUsed: true }] });
    expect(await commitGamepassOrder(f.db, BASE)).toEqual({ kind: "claimed" });
    expect(f.orders).toHaveLength(0);
  });

  it("код уже свой (повтор после сбоя) — заказ оформляется", async () => {
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: "u1", status: "CLAIMED", isUsed: true }] });
    expect((await commitGamepassOrder(f.db, BASE)).kind).toBe("accepted");
    expect(f.writes).not.toContain("code.update");
  });

  it("прямой заказ (DIR-) код не занимает", async () => {
    const f = fakeDb({ orders: [{ id: "o1", wbCode: "DIR-XYZ", status: "AWAITING_GAMEPASS", gamepassUrl: null, amount: 500, createdAt: new Date() }] });
    const r = await commitGamepassOrder(f.db, { ...BASE, platform: "VK", wbCode: "DIR-XYZ" });
    expect(r.kind).toBe("accepted");
    expect(f.writes[0]).toBe("order.update:PENDING");
    expect(moveMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ from: "AWAITING_GAMEPASS", to: "PENDING", actor: "client:vk", reason: "клиент прислал геймпасс" }));
  });

  it("тот же пасс на заказе в очереди — повтор без записи", async () => {
    const f = fakeDb({
      codes: [{ id: "c1", code: "ABC1234", userId: "u1", status: "CLAIMED", isUsed: true }],
      orders: [{ id: "o1", wbCode: "ABC1234", status: "PENDING", gamepassUrl: PASS, amount: 500, createdAt: new Date() }],
    });
    const r = await commitGamepassOrder(f.db, BASE);
    expect(r.kind).toBe("duplicate");
    expect(f.writes.filter((w) => w.startsWith("order."))).toEqual([]);
    expect(auditGamepassSubmitted).not.toHaveBeenCalled();
  });

  it("другой пасс на заказе в очереди — замена с прежней ссылкой и журналом", async () => {
    const old = "https://www.roblox.com/game-pass/111";
    const f = fakeDb({
      codes: [{ id: "c1", code: "ABC1234", userId: "u1", status: "CLAIMED", isUsed: true }],
      orders: [{ id: "o1", wbCode: "ABC1234", status: "IN_PROGRESS", gamepassUrl: old, amount: 500, createdAt: new Date() }],
    });
    const r = await commitGamepassOrder(f.db, BASE);
    expect(r).toMatchObject({ kind: "accepted", replacedUrl: old });
    // Один пасс вместо набора — прежние части стёрты.
    expect(f.writes).toContain("parts.delete");
    expect(moveMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ from: "IN_PROGRESS", reason: "клиент заменил геймпасс", actor: "client:tg" }));
  });

  it("заказ выполнен — «уже выполнен», а не «обрабатывается»", async () => {
    const f = fakeDb({
      codes: [{ id: "c1", code: "ABC1234", userId: "u1", status: "CLAIMED", isUsed: true }],
      orders: [{ id: "o1", wbCode: "ABC1234", status: "COMPLETED", gamepassUrl: PASS, amount: 500, createdAt: new Date() }],
    });
    const r = await commitGamepassOrder(f.db, { ...BASE, passId: "999" });
    expect(r).toEqual({ kind: "exists", completed: true });
    expect(flowPlainText(commitResultScreen(r as never).text)).toContain("уже выполнен");
  });

  it("разбивка не сходится — откат, частей нет", async () => {
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false }] });
    const parts = [
      { gamepassId: "555", amount: 300, price: 429 },
      { gamepassId: "556", amount: 100, price: 143 },
    ] as never;
    const r = await commitGamepassOrder(f.db, { ...BASE, parts });
    expect(r.kind).toBe("bad_split");
    expect(f.orders).toHaveLength(0);
    expect(f.parts).toHaveLength(0);
    expect(f.codes[0].userId).toBeNull();
  });

  it("набор сходится — части с позициями", async () => {
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false }] });
    const parts = [
      { gamepassId: "555", amount: 1500, price: 2143 },
      { gamepassId: "556", amount: 500, price: 715 },
    ] as never;
    const r = await commitGamepassOrder(f.db, { ...BASE, denomination: 2000, parts });
    expect(r.kind).toBe("accepted");
    expect(f.parts.map((p) => [p.gamepassId, p.amount])).toEqual([["555", 1500], ["556", 500]]);
  });

  it("больше 1500 одним пассом (и часть крупнее 1500) не записываем", async () => {
    const codes = [{ id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false }];
    const big = [{ gamepassId: "555", amount: 2000, price: 2858 }, { gamepassId: "556", amount: 1000, price: 1429 }] as never;
    for (const input of [{ denomination: 2000, parts: null }, { denomination: 3000, parts: big }]) {
      const f = fakeDb({ codes });
      expect(await commitGamepassOrder(f.db, { ...BASE, ...input })).toMatchObject({ kind: "bad_split" });
      expect(f.writes).toEqual([]);
    }
  });
});

describe("экраны ответа", () => {
  it("принят: создатель, цена, код; заморожен — без «просто ждите»", () => {
    const ok = flowPlainText(gamepassAcceptedScreen({ wbCode: "ABC1234", creator: "Kid", prices: [715], held: null }).text);
    expect(ok).toContain("👤 Создатель: Kid");
    expect(ok).toContain("Ваш геймпасс принят");
    expect(ok).toContain("Цена: 715 R$");
    const set = flowPlainText(gamepassAcceptedScreen({ wbCode: "ABC1234", creator: "Kid", prices: [2143, 715], held: null }).text);
    expect(set).toContain("Ваши геймпассы приняты");
    expect(set).toContain("Цены: 2143 R$ + 715 R$");
    expect(ok).toContain("Код ВБ: ABC1234");
    expect(ok).not.toContain("<");
    const held = gamepassAcceptedScreen({ wbCode: "ABC1234", creator: "Kid", prices: [715], held: "плохой отзыв" });
    expect(held.text).not.toContain("просто ждите");
  });

  it("код чужой — на «вы» и с помощью", () => {
    const s = commitResultScreen({ kind: "claimed" });
    expect(s.text).toContain("Если уверены");
    expect(s.support).toBeDefined();
  });
});

describe("сценарий: проверка пасса", () => {
  function channel(over: Partial<GamepassSubmitChannel> = {}) {
    const shown: FlowScreen[] = [];
    const log: string[] = [];
    let quest: StoredQuestPlan | undefined;
    const ch: GamepassSubmitChannel = {
      platform: "VK",
      via: "vk-bot",
      id: 7,
      checking: async () => async (s) => { shown.push(s); },
      quest: () => quest,
      rememberPlan: (plan) => { quest = plan; },
      searchOwner: async (owner) => { log.push(`owner:${owner}`); },
      buyerHtml: "vk",
      clearStep: () => { log.push("clear"); },
      afterAccepted: async () => { log.push("after"); },
      ...over,
    };
    return { ch, shown, log, quest: () => quest };
  }
  const INPUT = { wbCode: "ABC1234", denomination: 2000, passId: "555" };
  const FREE_CODE = { id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false };
  /** Пассы Roblox: id → цена; владелец один. */
  const sells = (prices: Record<string, number>, creatorName = "Kid") =>
    detailsMock.mockImplementation(async (id: string) => ({ isActive: true, name: `p${id}`, price: prices[id], creatorName }));

  it("Roblox недоступен: цена ЧАСТИ в ответе, алерт — через маршрутизацию админов", async () => {
    detailsMock.mockResolvedValue({ validationSkipped: true, isActive: true, price: 0 });
    const f = fakeDb({ codes: [{ id: "c1", code: "ABC1234", userId: null, status: "AVAILABLE", isUsed: false }] });
    const { ch, shown, log } = channel();
    const parts = [{ gamepassId: "555", amount: 1500, price: 2143 }, { gamepassId: "556", amount: 500, price: 715 }] as never;
    await submitGamepass(f.db, ch, { ...INPUT, parts });
    await new Promise((r) => setImmediate(r));
    expect(flowPlainText(shown[0].text)).toContain("ровно 2143 R$");
    const notice = (sendAdminNotice as jest.Mock).mock.calls[0];
    expect(notice[0]).toMatchObject({ marker: "action", title: "пасс принят без проверки цены" });
    expect(noticeText(notice)).toContain("ВК");
    expect(noticeText(notice)).toContain("должен стоить <b>2143 R$</b>");
    expect(notice[1]).toMatchObject({ code: "ABC1234", rows: [[{ copy_text: { text: "555" } }]] });
    expect(log).toEqual(["clear", "after"]);
  });

  it("пасс годится частью — запоминаем его и разбираем аккаунт владельца", async () => {
    sells({ "555": 1429 });
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, shown, log, quest } = channel();
    await submitGamepass(f.db, ch, INPUT);
    expect(log).toEqual(["owner:Kid"]);
    expect(flowPlainText(shown[0].text)).toContain("закрывает 1000 из 2000 R$");
    expect(quest()?.owned).toMatchObject([{ gamepassId: "555", price: 1429, sent: true }]);
    expect(f.writes).toEqual([]);
  });

  it.each([
    ["1500 + 500", { "555": 2143, "556": 715 }, [["555", 1500], ["556", 500]]],
    ["500 + 1500 — крупный всё равно первым", { "555": 715, "556": 2143 }, [["556", 1500], ["555", 500]]],
    ["1000 + 1000", { "555": 1429, "556": 1429 }, [["556", 1000], ["555", 1000]]],
  ])("пассы двумя сообщениями закрывают заказ на 2000: %s", async (_name, prices, saved) => {
    sells(prices);
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, shown, log } = channel();
    await submitGamepass(f.db, ch, INPUT);
    expect(f.orders).toHaveLength(0);
    await submitGamepass(f.db, ch, { ...INPUT, passId: "556" });
    expect(f.orders).toMatchObject([{ status: "PENDING", amount: 2000 }]);
    expect(f.parts.map((p) => [p.gamepassId, p.amount])).toEqual(saved);
    expect(flowPlainText(shown.at(-1)!.text)).toContain("Ваши геймпассы приняты");
    expect(log.slice(-2)).toEqual(["clear", "after"]);
  });

  it("чужой пасс к присланному раньше не складываем", async () => {
    sells({ "555": 2143 });
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, log } = channel();
    await submitGamepass(f.db, ch, INPUT);
    sells({ "556": 715 }, "Other");
    await submitGamepass(f.db, ch, { ...INPUT, passId: "556" });
    expect(f.orders).toHaveLength(0);
    expect(log).toEqual(["owner:Kid", "owner:Other"]);
  });

  it("пасс за 2858 к заказу на 2000 — не берём: шаги набора и «сделайте за меня»", async () => {
    sells({ "555": 2858 });
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, shown, log, quest } = channel();
    await submitGamepass(f.db, ch, INPUT);
    const text = flowPlainText(shown[0].text);
    expect(text).toContain("Геймпасс за 2858 R$ слишком крупный");
    expect(text).toContain("этому поставьте цену 2143 R$");
    expect(text).toContain("создайте ещё один — за 715 R$");
    expect(text).toContain("Подойдут и два по 1429 R$");
    expect(shown[0].rows?.flat().map((b) => b.id)).toContain(QUEST.key);
    // Кнопке ключа нужен аккаунт и набор — владелец присланного пасса.
    expect(quest()).toMatchObject({ nick: "Kid", denomination: 2000 });
    expect(targetsToCreate(quest()!.plan).map((t) => t.price)).toEqual([2143, 715]);
    expect(f.writes).toEqual([]);
    expect(log).toEqual([]);
  });

  it("Roblox молчит, а заказ больше 1500 — просим прислать ещё раз, а не принимаем вслепую", async () => {
    detailsMock.mockResolvedValue({ validationSkipped: true, isActive: true, price: 0 });
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, shown, log } = channel();
    await submitGamepass(f.db, ch, INPUT);
    expect(flowPlainText(shown[0].text)).toContain("Пришлите ссылку ещё раз через пару минут");
    expect(flowPlainText(shown[0].text)).toContain("за 2143 R$ и за 715 R$");
    expect(f.writes).toEqual([]);
    expect(sendAdminNotice).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("набор уже принят, пасс прислали ещё раз — «уже принят», без похода в Roblox", async () => {
    sells({ "555": 2143, "556": 715 });
    const f = fakeDb({ codes: [FREE_CODE] });
    const { ch, shown } = channel();
    await submitGamepass(f.db, ch, INPUT);
    await submitGamepass(f.db, ch, { ...INPUT, passId: "556" });
    detailsMock.mockClear();
    const before = f.writes.length;
    for (const passId of ["555", "556"]) {
      await submitGamepass(f.db, ch, { ...INPUT, passId });
      expect(flowPlainText(shown.at(-1)!.text)).toContain("уже принят");
    }
    expect(detailsMock).not.toHaveBeenCalled();
    expect(f.writes).toHaveLength(before);
  });

  it("пасса нет на Roblox — помощь сразу, заказ не трогаем", async () => {
    detailsMock.mockResolvedValue(null);
    const f = fakeDb();
    const { ch, shown, log } = channel();
    await submitGamepass(f.db, ch, INPUT);
    expect(shown[0].support?.reason).toBe("pass_not_found");
    expect(f.writes).toHaveLength(0);
    expect(log).toHaveLength(0);
  });
});

describe("оба бота — через сценарий, своих копий нет", () => {
  const ROOT = join(__dirname, "../../..");
  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s", (file) => {
    const src = readFileSync(join(ROOT, file), "utf8");
    expect(src).toContain("await submitGamepass(db, {");
    expect(src).not.toContain("РУЧНАЯ ПРОВЕРКА");
    expect(src).not.toContain("Code already claimed");
    expect(src).not.toContain("Разбивка не сходится");
  });
});

describe("те же слова про продажу пасса: боты, чат WB, инструкция", () => {
  const ROOT = join(__dirname, "../../..");
  const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

  it("«не в продаже» — шагами инструкции на сайте (Sales → Item for sale), без «On Sale»", async () => {
    detailsMock.mockResolvedValue({ isActive: false, price: 715, creatorName: "Kid" });
    const shown: FlowScreen[] = [];
    await submitGamepass(fakeDb().db, {
      platform: "TG", via: "tg-bot", id: 1,
      checking: async () => async (s) => { shown.push(s); }, quest: () => undefined, rememberPlan: () => undefined,
      searchOwner: async () => undefined, buyerHtml: "tg", clearStep: () => undefined, afterAccepted: async () => undefined,
    }, { wbCode: "ABC1234", denomination: 500, passId: "555" });
    const text = flowPlainText(shown[0].text);
    expect(text).toContain("«Sales» → включите «Item for sale»");
    expect(text).not.toContain("On Sale");
    const guide = read("src/app/guide/guide-steps.tsx");
    expect(guide).toContain("<b>Sales</b> → <b>Item for sale</b>");
  });

  it("чат WB: закрытая игра — не «выкупить нельзя», причины те же, что у ботов", () => {
    const chat = read("bots/shared/wb-chat-gamepass.ts");
    expect(chat).not.toContain("выкупить нельзя");
    expect(chat).toContain("passNotSoldDetail(details)");
    expect(read("bots/shared/flows/gamepass-submit.ts")).toContain("passNotSoldDetail(info)");
    expect(read("bots/shared/gamepass-acceptance.ts")).not.toContain("«On Sale»");
  });
});

it.each([null, "u1"])("не оживляет аннулированный код владельца %s", async userId => {
  const f = fakeDb({ codes: [{ id: "c", code: BASE.wbCode, userId, status: "REVOKED", isUsed: false }] });
  expect((await commitGamepassOrder(f.db, BASE)).kind).toBe("changed");
  expect(f.writes).toEqual([]);
});
it.each(["AWAITING_PAYMENT", "PAYMENT_PENDING"])("пасс не заменяет оплату %s", async status => {
  const wbCode = "DIR-TEST";
  const f = fakeDb({ orders: [{ id: "o", wbCode, status, amount: 500, gamepassUrl: null, createdAt: new Date() }] });
  expect((await commitGamepassOrder(f.db, { ...BASE, wbCode })).kind).toBe("changed");
  expect(f.writes).toEqual([]);
});

it("не создаёт отсутствующий прямой заказ по коду", async () => {
  const f = fakeDb();
  expect((await commitGamepassOrder(f.db, { ...BASE, wbCode: "DIR-NONE" })).kind).toBe("changed");
  expect(f.writes).toEqual([]);
});
it("не стирает уже купленную часть", async () => {
  const wbCode = "DIR-SPLIT";
  const f = fakeDb({ purchased: 1, orders: [{ id: "o", wbCode, status: "PENDING", amount: 500, gamepassUrl: null, createdAt: new Date() }] });
  expect((await commitGamepassOrder(f.db, { ...BASE, wbCode })).kind).toBe("changed");
  expect(f.writes).toEqual([]);
});

it("не меняет прямой заказ другого клиента", async () => {
  const wbCode = "DIR-OTHER";
  const f = fakeDb({ orders: [{ id: "o", userId: "other", wbCode, status: "AWAITING_GAMEPASS", amount: 500, gamepassUrl: null, createdAt: new Date() }] });
  expect((await commitGamepassOrder(f.db, { ...BASE, wbCode })).kind).toBe("changed");
  expect(f.writes).toEqual([]);
});
