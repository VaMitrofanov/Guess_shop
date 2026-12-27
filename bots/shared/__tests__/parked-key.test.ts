jest.mock("../gamepass-autocreate", () => ({
  createPassesByKey: jest.fn(),
  recordAutocreateTrace: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../wb-delivery-crypto", () => ({
  decryptWbSecret: () => "KEY",
  encryptWbSecret: () => "enc",
  wbDeliveryCryptoReady: () => true,
  wbSecretHmac: () => "h",
}));

import { createPassesByKey } from "../gamepass-autocreate";
import { CODE_VIAS } from "../order-contacts";
import { applyKeyToOrder, keyWorthParking, orderTakesParkedKey, parkedPause, runFreshKeyWatch, runParkedKeySweep, PARKED_GAVE_UP } from "../parked-key";
import type { KeyIntrospection } from "../key-introspect";
import type { BuyerMessage } from "../wb-chat-key";

const create = createPassesByKey as jest.Mock;

function fakeDb(order: Record<string, unknown> | null, lastUsedAt = new Date("2026-11-27T00:00:00Z")) {
  const updates: unknown[] = [];
  const db = {
    updates,
    robloxApiKey: {
      findMany: jest.fn().mockResolvedValue([{ id: "k1", robloxUsername: "bfhjkrxdsodh", encryptedValue: "enc", userId: "u1", lastUsedAt, lastResult: "parked:no_universe", user: { tgId: null, vkId: "54694308" } }]),
      update: jest.fn((a) => { updates.push(a); return Promise.resolve(a); }),
    },
    wbOrder: {
      findMany: jest.fn().mockResolvedValue(order ? [order] : []),
      findUnique: jest.fn().mockResolvedValue({ adminNote: null }),
      updateMany: jest.fn((a) => { updates.push(a); return Promise.resolve({ count: 1 }); }),
    },
    orderEvent: { create: jest.fn().mockResolvedValue({}) },
    wbSyncCursor: { upsert: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 1 }), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    wbOrderGamepass: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn(), createMany: jest.fn() },
    $transaction: jest.fn((run: (tx: unknown) => unknown) => run(db)),
  };
  return db;
}
const order = { id: "o1", wbCode: "8L3JCD5", amount: 1200, status: "AWAITING_GAMEPASS", gamepassUrl: null, isDirectOrder: false, paidAt: null, adminNote: null, heldAt: new Date(), heldReason: "плохой отзыв WB (★1)", heldBy: "гейт выкупа", orderSource: "WB_DBS", robloxUsername: null, platform: "VK", createdAt: new Date() };
const deps = () => ({ sendBuyer: jest.fn().mockResolvedValue(undefined), alertAdmins: jest.fn().mockResolvedValue(undefined), orderCard: jest.fn().mockResolvedValue(undefined), now: () => new Date("2026-11-28T00:00:00Z") });

describe("отложенный ключ (8L3JCD5)", () => {
  beforeEach(() => create.mockReset());

  it("откладываем только годный ключ", () => {
    expect(keyWorthParking("no_universe")).toBe(true);
    expect(keyWorthParking("roblox_error")).toBe(true);
    expect(keyWorthParking("bad_key")).toBe(false);
    expect(keyWorthParking("not_authorized")).toBe(false);
    expect(keyWorthParking("nick_not_found")).toBe(false);
    expect(keyWorthParking(undefined)).toBe(false);
  });

  it("автозащита и неоплаченный прямой ключ не берут", () => {
    expect(orderTakesParkedKey({ status: "AWAITING_GAMEPASS", heldBy: "автозащита" })).toBe(false);
    expect(orderTakesParkedKey({ status: "AWAITING_GAMEPASS", isDirectOrder: true, paidAt: null })).toBe(false);
    expect(orderTakesParkedKey({ status: "AWAITING_GAMEPASS", heldBy: "гейт выкупа" })).toBe(true);
    expect(orderTakesParkedKey({ status: "PENDING" })).toBe(false);
  });

  it("деньги за заказ вернулись — ключ ему не нужен, кто бы ни поставил заморозку", async () => {
    const refunded = { ...order, status: "REJECTED", heldBy: "wb-sync", heldReason: "Заказ WB #1 отменён — деньги вернулись покупателю, код аннулирован" };
    expect(orderTakesParkedKey(refunded)).toBe(false);
    expect(orderTakesParkedKey({ ...refunded, heldReason: "Платёж возвращён покупателю" })).toBe(false);
    await runParkedKeySweep(fakeDb(refunded), deps());
    expect(create).not.toHaveBeenCalled();
  });

  it("проходим все ключи, свежие первыми, и заказы, подключённые по коду", async () => {
    create.mockResolvedValue({ created: [], error: "no_universe" });
    const db = fakeDb(order);
    await runParkedKeySweep(db, deps());
    const keys = db.robloxApiKey.findMany.mock.calls[0][0];
    // `take` оставлял за бортом всё, что дальше первых 50: 21 ключ не проверялся ни разу.
    expect(keys).not.toHaveProperty("take");
    expect(keys.orderBy).toEqual({ lastUsedAt: "desc" });
    expect(db.wbOrder.findMany.mock.calls[0][0].where.OR).toEqual([
      { userId: "u1" },
      { contacts: { some: { userId: "u1", removedAt: null, via: { in: CODE_VIAS } } } },
    ]);
  });

  it("в заказе другой ник — ключ не для него; тот же ник другим регистром — для него", async () => {
    create.mockResolvedValue({ created: [], error: "no_universe" });
    await runParkedKeySweep(fakeDb({ ...order, robloxUsername: "SomeoneElse" }), deps());
    expect(create).not.toHaveBeenCalled();
    await runParkedKeySweep(fakeDb({ ...order, robloxUsername: "BFHJkrxdsodh" }), deps());
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("игра появилась — пассы привязаны, заморозка не снята, покупателю текст про проверку", async () => {
    // 1200 по ключу — стандартные пассы 1000 + 200 (владелец 14.12.2026).
    create.mockResolvedValue({ created: [{ gamePassId: 111, priceInRobux: 1429 }, { gamePassId: 112, priceInRobux: 286 }] });
    const db = fakeDb(order);
    const d = deps();
    const r = await runParkedKeySweep(db, d);
    expect(r.applied).toBe(1);
    expect(create.mock.calls[0][0].targets).toEqual([1429, 286]);
    const upd = db.wbOrder.updateMany.mock.calls[0][0];
    expect(upd.data.gamepassUrl).toContain("111");
    expect(db.wbOrderGamepass.createMany).toHaveBeenCalled();
    expect(upd.data).not.toHaveProperty("heldAt");
    const { screen, chat } = d.sendBuyer.mock.calls[0][1] as BuyerMessage;
    expect(chat).toContain("вручную");
    expect(screen.text).toContain("Геймпасс получили и сохранили");
    expect(d.orderCard).toHaveBeenCalled();
  });

  it("игры всё ещё нет — ничего не трогаем и не шумим", async () => {
    create.mockResolvedValue({ created: [], error: "no_universe" });
    const db = fakeDb(order);
    const d = deps();
    await runParkedKeySweep(db, d);
    // Только отметка «пробовали»: ни заказ, ни исход ключа не трогаем.
    expect(db.updates).toEqual([{ where: { id: "k1" }, data: { retriedAt: d.now() } }]);
    expect(d.alertAdmins).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].quiet).toBe(true);
  });

  it("ключ перевыпустили — один алерт владельцу «устарел»", async () => {
    create.mockResolvedValue({ created: [], error: "bad_key" });
    const db = fakeDb(order);
    const d = deps();
    const r = await runParkedKeySweep(db, d);
    expect(r.stale).toBe(1);
    expect(d.alertAdmins.mock.calls[0]).toEqual([expect.objectContaining({ marker: "action", title: "ключ покупателя устарел" }), { code: expect.any(String) }]);
    expect(db.robloxApiKey.update.mock.calls.at(-1)![0].data.lastResult).toBe("stale:bad_key");
  });

  it("ждёт дольше 30 дней — сдаёмся с алертом, без вызова Roblox", async () => {
    const db = fakeDb(order, new Date("2026-10-01T00:00:00Z"));
    const d = deps();
    const r = await runParkedKeySweep(db, d);
    expect(r.expired).toBe(1);
    expect(create).not.toHaveBeenCalled();
    expect(db.robloxApiKey.update.mock.calls[0][0].data.lastResult).toBe(PARKED_GAVE_UP);
  });
});

describe("негодный ключ пробуем всё реже", () => {
  const HOUR = 3_600_000;
  const parkedAt = new Date("2026-11-20T00:00:00Z");
  /** Пробовать ли ключ через `age` после отказа, если прошлая попытка была `since` назад. */
  const tried = async (age: number, since: number | null) => {
    create.mockReset();
    create.mockResolvedValue({ created: [], error: "no_universe" });
    const now = new Date(parkedAt.getTime() + age);
    const db = fakeDb(order, parkedAt);
    const [row] = await db.robloxApiKey.findMany();
    db.robloxApiKey.findMany.mockResolvedValue([{ ...row, retriedAt: since === null ? null : new Date(now.getTime() - since) }]);
    await runParkedKeySweep(db, { ...deps(), now: () => now });
    return create.mock.calls.length > 0;
  };

  it("первые сутки — раз в час, до трёх дней — раз в 6 часов, дальше — раз в сутки", async () => {
    expect([parkedPause(2 * HOUR), parkedPause(30 * HOUR), parkedPause(100 * HOUR)]).toEqual([HOUR, 6 * HOUR, 24 * HOUR]);
    expect(await tried(5 * HOUR, HOUR)).toBe(true);
    expect(await tried(30 * HOUR, 5 * HOUR)).toBe(false);
    expect(await tried(30 * HOUR, 6 * HOUR)).toBe(true);
    expect(await tried(100 * HOUR, 23 * HOUR)).toBe(false);
    expect(await tried(100 * HOUR, 24 * HOUR)).toBe(true);
  });

  it("ещё не пробовали или ключ прислали заново — сразу", async () => {
    expect(await tried(100 * HOUR, null)).toBe(true);
    expect(await tried(HOUR / 2, 2 * HOUR)).toBe(true);
  });

  it("процесс останавливают — следующий ключ не начинаем", async () => {
    create.mockReset();
    const abort = new AbortController();
    abort.abort();
    await runParkedKeySweep(fakeDb(order), deps(), abort.signal);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("права поправили — видим сами (25.12.2026)", () => {
  const GP = { name: "game-pass", operations: ["write"] };
  const UNIVERSE = { name: "universe", operations: ["write"] };
  const DOTTED = { name: "universe.audience-restriction", operations: ["write"] };
  const answers = (...scopes: { name: string; operations: string[] }[]): KeyIntrospection => ({ status: "ok", userId: "1", scopes });

  function watch(known: string[], answer: KeyIntrospection, over: Record<string, unknown> = {}) {
    const db = fakeDb({ ...order, heldAt: null, heldReason: null, heldBy: null });
    db.robloxApiKey.findMany.mockResolvedValue([{ id: "k1", robloxUsername: "bfhjkrxdsodh", encryptedValue: "enc", userId: "u1", lastUsedAt: new Date(), lastResult: "parked:scope_wrong_universe", scopes: known, user: { tgId: null, vkId: "54694308" } }]);
    const d = { ...deps(), introspect: jest.fn().mockResolvedValue(answer), ...over };
    return { db, d, run: () => runFreshKeyWatch(db, d as never) };
  }
  beforeEach(() => create.mockReset());

  it("оба права на месте — создаём сразу и пишем клиенту", async () => {
    create.mockResolvedValue({ created: [{ gamePassId: 111, priceInRobux: 1429 }, { gamePassId: 112, priceInRobux: 286 }] });
    const { db, d, run } = watch(["game-pass:write", "universe.audience-restriction:write"], answers(GP, UNIVERSE));
    expect(await run()).toEqual({ checked: 1, applied: 1, nudged: 0 });
    expect(db.wbOrder.updateMany.mock.calls[0][0].data.status).toBe("PENDING");
    expect(d.sendBuyer).toHaveBeenCalledTimes(1);
    const { screen, chat } = d.sendBuyer.mock.calls[0][1] as BuyerMessage;
    expect(chat).toContain("Права ключа на месте");
    expect(screen.text).toContain("Сделали за вас");
  });

  it("поправили не то — один раз говорим, чего ещё не хватает, и запоминаем права", async () => {
    const { db, d, run } = watch(["game-pass:write"], answers(GP, DOTTED));
    expect(await run()).toMatchObject({ applied: 0, nudged: 1 });
    expect(create).not.toHaveBeenCalled();
    const text = (d.sendBuyer.mock.calls[0][1] as BuyerMessage).chat;
    expect(text).toContain("universe.audience-restriction:write");
    expect(text).toContain("universe:write");
    expect(db.robloxApiKey.update.mock.calls[0][0].data.scopes).toEqual(["game-pass:write", "universe.audience-restriction:write"]);
  });

  it("есть ли игра, не проверяли — не утверждаем, что её нет", async () => {
    const { db, d, run } = watch(["user.inventory-item:read"], answers(GP));
    db.robloxApiKey.findMany.mockResolvedValue((await db.robloxApiKey.findMany()).map((row: object) => ({ ...row, lastResult: "parked:bad_scope" })));
    expect(await run()).toMatchObject({ applied: 0, nudged: 1 });
    const text = (d.sendBuyer.mock.calls[0][1] as BuyerMessage).chat;
    expect(text).toContain("право на геймпассы уже есть");
    expect(text).toContain("Не хватает одного права: universe:write");
    expect(text).not.toContain("Игры на аккаунте");
  });

  it("прошёл час после отказа — спрашиваем Roblox раз в пять минут, а не каждую", async () => {
    const { db, d } = watch(["game-pass:write"], answers(GP));
    const start = Date.parse("2026-12-26T12:00:00Z");
    db.robloxApiKey.findMany.mockResolvedValue((await db.robloxApiKey.findMany()).map((row: object) => ({ ...row, id: "k-quiet", lastUsedAt: new Date(start - 2 * 3_600_000) })));
    for (let minute = 0; minute < 10; minute++) await runFreshKeyWatch(db, { ...d, now: () => new Date(start + minute * 60_000) } as never);
    expect(d.introspect).toHaveBeenCalledTimes(2);
  });

  it("права не менялись — молчим и ничего не создаём", async () => {
    const { d, run } = watch(["game-pass:write", "universe.audience-restriction:write"], answers(GP, DOTTED));
    expect(await run()).toEqual({ checked: 1, applied: 0, nudged: 0 });
    expect(d.sendBuyer).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("Roblox не ответил, ключ удалён или прежних прав не знаем — клиенту ничего", async () => {
    for (const [known, answer] of [
      [["game-pass:write"], { status: "network" }],
      [["game-pass:write"], { status: "unknown" }],
      [[], answers(GP, DOTTED)],
    ] as [string[], KeyIntrospection][]) {
      const { d, run } = watch(known, answer);
      expect(await run()).toMatchObject({ applied: 0, nudged: 0 });
      expect(d.sendBuyer).not.toHaveBeenCalled();
    }
  });

  it("клиента ведёт менеджер — не спорим с ним о ключе", async () => {
    const { d, run } = watch(["game-pass:write"], answers(GP, DOTTED), { managerOnLine: async () => true });
    expect(await run()).toMatchObject({ nudged: 0 });
    expect(d.sendBuyer).not.toHaveBeenCalled();
  });

  it("права верные, а пасс не вышел — следующую минуту не долбим", async () => {
    create.mockResolvedValue({ created: [], error: "roblox_error" });
    const { db, d, run } = watch(["game-pass:write"], answers(GP, UNIVERSE));
    await run();
    expect(db.robloxApiKey.update.mock.calls[0][0].data.scopes).toEqual(["game-pass:write", "universe:write"]);
    expect(d.sendBuyer).not.toHaveBeenCalled();
  });
});

describe("пасс поставили, пока ключ ждал очереди", () => {
  it("заказ выкупили, пока Roblox создавал пассы, — в очередь не возвращаем, клиенту не пишем", async () => {
    create.mockReset();
    create.mockResolvedValue({ created: [{ gamePassId: 111, priceInRobux: 1429 }, { gamePassId: 112, priceInRobux: 286 }] });
    const db = fakeDb(order);
    db.wbOrder.updateMany.mockResolvedValue({ count: 0 });
    const d = deps();
    expect(await runParkedKeySweep(db, d)).toMatchObject({ applied: 0 });
    expect(db.wbOrderGamepass.createMany).not.toHaveBeenCalled();
    expect(d.sendBuyer).not.toHaveBeenCalled();
  });

  it("второй набор не создаём", async () => {
    create.mockReset();
    const db = fakeDb(order);
    db.wbOrder.findUnique.mockResolvedValue({ status: "PENDING", gamepassUrl: "u", heldBy: null, heldReason: null });
    expect(await applyKeyToOrder(db, { key: "KEY", nick: "n", order, noteTag: "T" })).toEqual({ kind: "skipped", why: "served" });
    db.wbSyncCursor.updateMany.mockResolvedValue({ count: 0 });
    expect(await applyKeyToOrder(db, { key: "KEY", nick: "n", order, noteTag: "T" })).toEqual({ kind: "skipped", why: "busy" });
    expect(create).not.toHaveBeenCalled();
  });
});
