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
       маршрутизацию админов (в ВК шёл по ADMIN_IDS мимо неё).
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
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const client = {
    wbCode: {
      updateMany: async ({ where, data }: { where: { code: { equals: string }; OR: Record<string, unknown>[] }; data: Partial<Code> }) => {
        const hit = codes.filter((c) => eq(c.code, where.code.equals) && where.OR.some((cond) =>
          Object.entries(cond).every(([k, v]) => (c as unknown as Record<string, unknown>)[k] === v)));
        hit.forEach((c) => Object.assign(c, data));
        if (hit.length) writes.push("code.claim");
        return { count: hit.length };
      },
      findFirst: async ({ where }: { where: { code: { equals: string } } }) => codes.find((c) => eq(c.code, where.code.equals)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Code> }) => {
        const c = codes.find((x) => x.id === where.id)!;
        Object.assign(c, data);
        writes.push("code.update");
        return c;
      },
    },
    wbOrder: {
      // Как Prisma: строка — копия, а не ссылка на хранимую запись.
      findUnique: async ({ where }: { where: { wbCode: string } }) => {
        const o = orders.find((x) => x.wbCode === where.wbCode);
        return o ? { ...o } : null;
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
    const f = fakeDb({ codes: [{ id: "c1", code: "abc1234", userId: null, status: "AVAILABLE", isUsed: false }] });
    const r = await commitGamepassOrder(f.db, BASE);
    expect(r.kind).toBe("accepted");
    expect(f.writes).toEqual(["code.claim", "order.create:TG", "user.nick"]);
    expect(f.codes[0]).toMatchObject({ userId: "u1", isUsed: true, status: "CLAIMED" });
    expect(f.orders[0]).toMatchObject({ status: "PENDING", gamepassUrl: PASS });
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
});

describe("экраны ответа", () => {
  it("принят: создатель, цена, код; заморожен — без «просто ждите»", () => {
    const ok = flowPlainText(gamepassAcceptedScreen({ wbCode: "ABC1234", creator: "Kid", price: 715, held: null }).text);
    expect(ok).toContain("👤 Создатель: Kid");
    expect(ok).toContain("Код ВБ: ABC1234");
    expect(ok).not.toContain("<");
    const held = gamepassAcceptedScreen({ wbCode: "ABC1234", creator: "Kid", price: 715, held: "плохой отзыв" });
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
    const ch: GamepassSubmitChannel = {
      platform: "VK",
      via: "vk-bot",
      id: 7,
      checking: async () => async (s) => { shown.push(s); },
      searchOwner: async (owner) => { log.push(`owner:${owner}`); },
      buyerHtml: "vk",
      clearStep: () => { log.push("clear"); },
      afterAccepted: async () => { log.push("after"); },
      ...over,
    };
    return { ch, shown, log };
  }
  const INPUT = { wbCode: "ABC1234", denomination: 2000, passId: "555" };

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

  it("пасс годится частью — разбираем аккаунт владельца", async () => {
    detailsMock.mockResolvedValue({ isActive: true, price: 1429, creatorName: "Kid" });
    const { ch, log } = channel();
    await submitGamepass(fakeDb().db, ch, INPUT);
    expect(log).toEqual(["owner:Kid"]);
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
      checking: async () => async (s) => { shown.push(s); },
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
