/**
 * Ручной заказ из админки и правило 1500 (27.12.2026).
 *
 * Форма принимала один пасс на любую сумму: прямой заказ с пассом за 2858 R$
 * ложился в «К выкупу» на 2000 одним пассом — его не купить за один раз. Теперь
 * в форму отмечают набор: сумму прямого заказа задают сами пассы, у заказа по
 * коду набор обязан сойтись с номиналом.
 */
jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("next/cache", () => ({ revalidateTag: jest.fn(), unstable_cache: (fn: unknown) => fn }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@/lib/admin-access", () => ({ requireAdmin: jest.fn(async () => ({ via: "web", userId: "u1", displayName: "Вадим" })) }));

/** Живые цены пассов: id → цена; нет в списке — Roblox пасс не отдал. */
let shop: Record<string, number> = {};
jest.mock("@/lib/roblox", () => ({
  ...jest.requireActual("@/lib/roblox"),
  getGamepassDetails: jest.fn(async (id: string) => (shop[id] ? { price: shop[id], isActive: true } : null)),
}));

const orderCreate = jest.fn();
const partsCreate = jest.fn();
const codeUpdate = jest.fn();
let liveOrders: Array<Record<string, unknown>> = [];
let liveParts: Array<Record<string, unknown>> = [];
jest.mock("@/lib/prisma", () => {
  const prisma = {
    wbOrder: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => liveOrders),
      create: (args: { data: Record<string, unknown> }) => { orderCreate(args); return { id: "ord_1", ...args.data }; },
    },
    wbOrderGamepass: { findMany: jest.fn(async () => liveParts), createMany: (args: unknown) => partsCreate(args) },
    wbCode: {
      findUnique: jest.fn(async () => ({ id: "code_1", code: "ABC2345", denomination: 2000, isTest: false, usedAt: null, status: "NEW", user: null })),
      update: (args: unknown) => codeUpdate(args),
    },
    wbMarketplaceOrder: { findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) },
    user: { findUnique: jest.fn(async () => ({ id: "buyer_1", tgId: "77", vkId: null, name: "Боб", username: "bob" })) },
    orderHold: { findUnique: jest.fn(async () => null) },
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

import { NextRequest } from "next/server";
import { POST } from "@/app/api/twa/orders/route";

const post = async (body: Record<string, unknown>) => {
  const res = await POST(new NextRequest("http://localhost/api/twa/orders", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const url = (id: number) => `https://www.roblox.com/game-pass/${id}`;
const createdParts = () => (partsCreate.mock.calls[0]?.[0] as { data: Array<Record<string, unknown>> } | undefined)?.data.map((part) => [part.gamepassId, part.amount]);

beforeEach(() => {
  jest.clearAllMocks();
  shop = { "10001": 2143, "10002": 715, "10003": 1429, "10004": 2858, "10005": 1429 };
  liveOrders = [];
  liveParts = [];
  jest.spyOn(global, "fetch").mockRejectedValue(new Error("зеркало недоступно"));
});
afterEach(() => { jest.restoreAllMocks(); });

describe("прямой заказ руками", () => {
  const direct = (gamepassUrl: string, more: Record<string, unknown> = {}) =>
    post({ action: "create-manual", direct: true, clientUserId: "buyer_1", robloxUsername: "bobik", gamepassUrl, ...more });

  it("набор 2143 + 715 — заказ на 2000 частями 1500 + 500", async () => {
    const { status } = await direct(`${url(10001)} ${url(10002)}`, { confirmedPassPrice: 2858 });
    expect(status).toBe(200);
    expect(orderCreate.mock.calls[0][0].data).toMatchObject({ amount: 2000, status: "PENDING", isDirectOrder: true, gamepassUrl: url(10001) });
    expect(createdParts()).toEqual([["10001", 1500], ["10002", 500]]);
  });

  it("обычный один пасс — как раньше, без частей", async () => {
    expect((await direct(url(10003), { confirmedPassPrice: 1429 })).status).toBe(200);
    expect(orderCreate.mock.calls[0][0].data).toMatchObject({ amount: 1000, gamepassUrl: url(10003) });
    expect(partsCreate).not.toHaveBeenCalled();
  });

  it("один пасс за 2858 — отказ с нужными ценами, заказа нет", async () => {
    const { status, body } = await direct(url(10004), { confirmedPassPrice: 2858 });
    expect(status).toBe(400);
    expect(body.error).toMatch(/1.?500 R\$/);
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it("цена поменялась после проверки — просим найти заново", async () => {
    expect((await direct(`${url(10001)} ${url(10002)}`, { confirmedPassPrice: 2900 })).status).toBe(409);
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it("пасс из набора не читается — отказ называет его номер", async () => {
    const { status, body } = await direct(`${url(10001)} ${url(99999)}`);
    expect(status).toBe(400);
    expect(body.error).toContain("99999");
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it("пасс уже стоит частью другого живого заказа — отказ", async () => {
    liveParts = [{ gamepassId: "10002", order: { id: "o9", wbCode: "ZZZ9999", status: "PENDING", amount: 500 } }];
    const { status, body } = await direct(`${url(10001)} ${url(10002)}`, { confirmedPassPrice: 2858 });
    expect(status).toBe(409);
    expect(body.error).toContain("ZZZ9999");
    expect(orderCreate).not.toHaveBeenCalled();
  });
});

describe("заказ по коду руками", () => {
  const byCode = (gamepassUrl: string) =>
    post({ action: "create-manual", wbCode: "ABC2345", robloxUsername: "bobik", noClient: true, gamepassUrl });

  it("1000 + 1000 закрывают код на 2000", async () => {
    expect((await byCode(`${url(10003)} ${url(10005)}`)).status).toBe(200);
    expect(orderCreate.mock.calls[0][0].data).toMatchObject({ amount: 2000, status: "PENDING", wbCode: "ABC2345" });
    expect(createdParts()).toEqual([["10003", 1000], ["10005", 1000]]);
    expect(codeUpdate).toHaveBeenCalledTimes(1);
  });

  it("один пасс на 2000 — отказ, код не погашен", async () => {
    const { status, body } = await byCode(url(10004));
    expect(status).toBe(400);
    expect(body.error).toMatch(/Заказ создайте без пасса/);
    expect(orderCreate).not.toHaveBeenCalled();
    expect(codeUpdate).not.toHaveBeenCalled();
  });

  it("набор не сходится с номиналом — отказ", async () => {
    expect((await byCode(`${url(10001)} ${url(10003)}`)).status).toBe(400);
    expect(orderCreate).not.toHaveBeenCalled();
  });
});

describe("проверка формы до нажатия (`manual-validate`)", () => {
  it("набор прямого заказа: показывает, на сколько каждая часть", async () => {
    const { body } = await post({ action: "manual-validate", direct: true, gamepassUrl: `${url(10001)} ${url(10002)}` });
    expect(body.gamepass).toEqual({ gamepassId: "10001", set: [1500, 500], refusal: null });
  });

  it("один пасс на сумму больше 1500 — причина видна сразу", async () => {
    const { body } = await post({ action: "manual-validate", direct: true, amount: 2000, gamepassUrl: url(10004) });
    expect(body.gamepass.refusal).toMatch(/Отметьте в списке все пассы набора/);
    expect(body.gamepass.expected).toBeNull();
  });
});
