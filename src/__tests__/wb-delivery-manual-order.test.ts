/**
 * «Создать заказ на выкуп вручную» в разделе доставки WB и правило 1500
 * (27.12.2026). До него сюда можно было поставить один пасс на 2000 R$ — форма
 * даже подсказывала цену 2858, а «создать принудительно» обходило любую цену.
 */
jest.mock("server-only", () => ({}), { virtual: true });

/** Карточки Roblox: id → цена, владелец, продажа. */
let shop: Record<string, { price: number; seller?: string; isForSale?: boolean }> = {};
jest.mock("@/lib/roblox-buyout", () => {
  const actual = jest.requireActual("@/lib/roblox-buyout");
  return {
    ...actual,
    resolveGamepass: jest.fn(async (id: string) => {
      const pass = shop[id];
      if (!pass) throw new actual.BuyoutError("Roblox не ответил", 502);
      const seller = pass.seller ?? "bobik_2155";
      return { gamepassId: Number(id), name: `Пасс ${id}`, price: pass.price, basePriceInRobux: pass.price, sellerName: seller, sellerId: seller.length, isForSale: pass.isForSale ?? true };
    }),
  };
});

const orderCreate = jest.fn();
const partsCreate = jest.fn();
const codeUpdate = jest.fn();
const events = jest.fn();
let liveParts: Array<Record<string, unknown>> = [];
jest.mock("@/lib/prisma", () => {
  const card = {
    id: "mp_1", wbOrderId: "5001234567", orderUid: null, isTest: false, chats: [], deliverySecret: null,
    completedAt: new Date(), cancelledAt: null, gateState: "SENT", denominationSnapshot: 2000,
    finalPriceKopecks: 169_000, priceKopecks: 170_000, wbCodeId: "code_1",
    wbCode: { code: "ABC2345", userId: "buyer_1" },
  };
  const prisma = {
    wbMarketplaceOrder: { findUnique: jest.fn(async () => card) },
    wbMarketplaceEvent: { create: (args: unknown) => events(args) },
    wbOrder: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: (args: { data: Record<string, unknown> }) => { orderCreate(args); return { id: "ord_1", ...args.data }; },
    },
    wbOrderGamepass: { findMany: jest.fn(async () => liveParts), createMany: (args: unknown) => partsCreate(args) },
    wbCode: { update: (args: unknown) => codeUpdate(args) },
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

import { performWbDeliveryAction } from "@/lib/wb-delivery-workflow";

const act = (action: string, gamepass: string, more: Record<string, unknown> = {}) =>
  performWbDeliveryAction("Вадим", { action, orderId: "mp_1", gamepass, ...more });
const create = (gamepass: string, more: Record<string, unknown> = {}) => act("create_internal_order", gamepass, more);
const url = (id: number) => `https://www.roblox.com/game-pass/${id}`;

beforeEach(() => {
  jest.clearAllMocks();
  liveParts = [];
  shop = { "10001": { price: 2143 }, "10002": { price: 715 }, "10003": { price: 1429 }, "10004": { price: 2858 }, "10005": { price: 1429 } };
});

describe("проверка пассов до создания", () => {
  it("набор 2143 + 715: каждая часть со своим номиналом, отказа нет", async () => {
    const { preview } = await act("preview_gamepass", `${url(10001)}\n${url(10002)}`);
    expect(preview).toMatchObject({ priceOk: true, refusal: null, denomination: 2000, robloxUsername: "bobik_2155" });
    expect(preview?.passes.map((pass) => [pass.gamepassId, pass.amount])).toEqual([["10001", 1500], ["10002", 500]]);
    expect(preview?.need).toMatch(/2143.*715/);
  });

  it("один пасс за 2858: отказ называет, какие нужны", async () => {
    const { preview } = await act("preview_gamepass", url(10004));
    expect(preview?.priceOk).toBe(false);
    expect(preview?.refusal).toMatch(/2143.*715/);
  });

  it("пассы разных аккаунтов — отказ: робуксы ушли бы разным людям", async () => {
    shop["10002"] = { price: 715, seller: "drugoy_akkaunt" };
    expect((await act("preview_gamepass", `${url(10001)} ${url(10002)}`)).preview?.refusal).toMatch(/разных аккаунтов/);
  });
});

describe("создание заказа", () => {
  it.each([
    ["1500 + 500", [10001, 10002], [1500, 500]],
    ["1000 + 1000", [10003, 10005], [1000, 1000]],
  ])("%s — заказ на 2000 частями, код погашен", async (_name, ids, amounts) => {
    expect(await create(ids.map(url).join(" "))).toMatchObject({ ok: true, internalOrderId: "ord_1" });
    expect(orderCreate.mock.calls[0][0].data).toMatchObject({ amount: 2000, status: "PENDING", orderSource: "WB_DBS", gamepassId: String(ids[0]) });
    const parts = (partsCreate.mock.calls[0][0] as { data: Array<Record<string, unknown>> }).data;
    expect(parts.map((part) => [part.position, part.gamepassId, part.amount])).toEqual(ids.map((id, i) => [i, String(id), amounts[i]]));
    expect(codeUpdate).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("один пасс за 2858 не проходит (принудительно: %s)", async (force) => {
    await expect(create(url(10004), { force })).rejects.toMatchObject({ status: 409, code: "GAMEPASS_REFUSED" });
    expect(orderCreate).not.toHaveBeenCalled();
    expect(codeUpdate).not.toHaveBeenCalled();
  });

  it("набор не на ту сумму принудительно тоже не проходит", async () => {
    await expect(create(`${url(10001)} ${url(10003)}`, { force: true })).rejects.toMatchObject({ code: "GAMEPASS_REFUSED" });
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it("часть набора занята другим живым заказом — отказ, принудительно можно", async () => {
    liveParts = [{ gamepassId: "10002", order: { id: "o9", wbCode: "ZZZ9999", status: "PENDING", amount: 500 } }];
    const set = `${url(10001)} ${url(10002)}`;
    await expect(create(set)).rejects.toMatchObject({ code: "GAMEPASS_DUPLICATE" });
    expect(orderCreate).not.toHaveBeenCalled();
    expect(await create(set, { force: true })).toMatchObject({ ok: true });
  });

  it("пасс снят с продажи — отказ", async () => {
    shop["10002"] = { price: 715, isForSale: false };
    await expect(create(`${url(10001)} ${url(10002)}`)).rejects.toMatchObject({ code: "GAMEPASS_NOT_FOR_SALE" });
  });

  it("Roblox не ответил — пасс не принят на веру", async () => {
    await expect(create(`${url(10001)} ${url(99999)}`)).rejects.toMatchObject({ code: "GAMEPASS_UNRESOLVED" });
    expect(orderCreate).not.toHaveBeenCalled();
  });
});
