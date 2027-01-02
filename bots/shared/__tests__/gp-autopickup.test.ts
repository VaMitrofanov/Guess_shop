/**
 * Автоподхват пасса (11.12.2026): ник в заказе есть, пасс на аккаунте лежит,
 * а ссылку покупатель так и не прислал (UMFKRCN — 16 дней с готовым пассом).
 */

const mockSearch = jest.fn();
const mockAttach = jest.fn();
const mockCollected = jest.fn();

jest.mock("../gamepass-search", () => ({
  ...jest.requireActual("../gamepass-search"),
  searchGamepassesByNick: (...a: unknown[]) => mockSearch(...a),
}));
// Живая проверка у Roblox и запись — `attachClosingPasses`, её тесты в wb-chat-gamepass.test.ts.
jest.mock("../wb-chat-gamepass", () => ({
  attachClosingPasses: (...a: unknown[]) => mockAttach(...a),
  loadSplitParts: (...a: unknown[]) => mockCollected(...a),
}));

import { autopickupBuyerText, runGpAutopickup } from "../gp-autopickup";
import { plainText } from "../screen-look";
import type { BuyerMessage } from "../wb-chat-key";

const now = new Date("2026-12-11T12:00:00Z");
const order = {
  id: "o1", amount: 2000, status: "AWAITING_GAMEPASS", platform: "TG", orderSource: "WB", wbCode: "UMFKRCN",
  robloxUsername: "opopll89088909", gamepassUrl: null, userId: "u1", createdAt: new Date("2026-12-10T12:00:00Z"),
  heldAt: null, gpWatchLastCheckAt: null, user: { tgId: "5", vkId: null },
};
const gp = (id: number, robux: number) => ({ gamepassId: id, productId: 1, placeId: 2, name: `p${id}`, robux, sellerName: "x", image: "" });
const found = (...all: ReturnType<typeof gp>[]) => mockSearch.mockResolvedValue({ status: "ok", all, matches: [], nonMatches: [] });

function makeDb(over: { busy?: string[]; rows?: unknown[] } = {}) {
  return {
    globalSettings: { findUnique: jest.fn().mockResolvedValue({ gpWatchEnabled: true }) },
    wbOrder: {
      findMany: jest.fn(async (args: { where: { gamepassId?: unknown } }) =>
        args.where.gamepassId && typeof args.where.gamepassId === "object" && "in" in (args.where.gamepassId as object)
          ? (over.busy ?? []).map((g) => ({ gamepassId: g }))
          : over.rows ?? [order]),
      update: jest.fn().mockResolvedValue({}),
    },
    wbOrderGamepass: { findMany: jest.fn().mockResolvedValue([]) },
    orderHold: { findUnique: jest.fn().mockResolvedValue(null) },
  };
}
const deps = () => ({ sendBuyer: jest.fn().mockResolvedValue(true), feed: jest.fn().mockResolvedValue(undefined) });

beforeEach(() => {
  mockSearch.mockReset();
  mockCollected.mockReset().mockResolvedValue([]);
  mockAttach.mockReset().mockImplementation(async (_db, _order, passes: Array<{ price: number }>, nick: string) => ({ nick, prices: passes.map((pass) => pass.price) }));
});

describe("runGpAutopickup", () => {
  test("пасс ровно на сумму (1429 под 1000) — в заказ, покупателю одно сообщение", async () => {
    const small = { ...order, amount: 1000 };
    found(gp(2099939656, 1429), gp(7, 50));
    const d = deps();
    const r = await runGpAutopickup(makeDb({ rows: [small] }), d, now);
    expect(r).toEqual({ checked: 1, attached: 1, sets: 0 });
    expect(mockAttach).toHaveBeenCalledWith(expect.anything(), small, [expect.objectContaining({ gamepassId: "2099939656", price: 1429, amount: 1000 })], "opopll89088909");
    expect(d.sendBuyer).toHaveBeenCalledTimes(1);
    expect(d.sendBuyer).toHaveBeenCalledWith({ tgId: "5", vkId: null }, expect.objectContaining({ chat: expect.stringContaining("1429 R$") }), "UMFKRCN");
  });

  test("один пасс на 2000 (2858 R$) не берём — ждём набор", async () => {
    found(gp(1, 2858));
    const d = deps();
    expect(await runGpAutopickup(makeDb(), d, now)).toEqual({ checked: 1, attached: 0, sets: 0 });
    expect(mockAttach).not.toHaveBeenCalled();
    expect(d.sendBuyer).not.toHaveBeenCalled();
  });

  test("пасс занят другим живым заказом — не берём", async () => {
    found(gp(1, 2143), gp(2, 715));
    const r = await runGpAutopickup(makeDb({ busy: ["1"] }), deps(), now);
    expect(r.sets).toBe(0);
    expect(mockAttach).not.toHaveBeenCalled();
  });

  test.each([
    ["1000 + 1000", [1429, 1429], [1000, 1000], "1429 R$ + 1429 R$"],
    ["1500 + 500", [715, 2143], [1500, 500], "2143 R$ + 715 R$"],
  ])("заказ 2000 — набор из выставленного: %s", async (_name, prices, amounts, words) => {
    found(...prices.map((price, i) => gp(11 + i, price)));
    const d = deps();
    const r = await runGpAutopickup(makeDb(), d, now);
    expect(r).toEqual({ checked: 1, attached: 0, sets: 1 });
    const passes = mockAttach.mock.calls[0][2] as Array<{ gamepassId: string; amount: number }>;
    expect(passes.map((p) => p.amount)).toEqual(amounts);
    expect(new Set(passes.map((p) => p.gamepassId)).size).toBe(2);
    const { screen, chat } = d.sendBuyer.mock.calls[0][1] as BuyerMessage;
    expect(chat).toContain(words);
    // В боте — те же цены, экраном с картинкой.
    expect(plainText(screen.text)).toContain(words.replace(" R$ +", " +"));
    expect(screen.picture).toBe("passAccepted");
  });

  test("поставить не вышло (Roblox или гонка) — покупателю ничего не обещаем", async () => {
    found(gp(11, 1429), gp(12, 1429));
    mockAttach.mockResolvedValue(null);
    const d = deps();
    expect(await runGpAutopickup(makeDb(), d, now)).toEqual({ checked: 1, attached: 0, sets: 0 });
    expect(d.sendBuyer).not.toHaveBeenCalled();
    expect(d.feed).not.toHaveBeenCalled();
  });

  test("набор копит сам покупатель (чат WB) — не вмешиваемся", async () => {
    mockCollected.mockResolvedValue([{ gamepassId: "1", amount: 1500, price: 2143, creator: "x" }]);
    const r = await runGpAutopickup(makeDb(), deps(), now);
    expect(r.checked).toBe(1);
    expect(mockSearch).not.toHaveBeenCalled();
  });

  test("старый заказ проверяется не чаще раза в 2 часа", async () => {
    const old = { ...order, createdAt: new Date("2026-11-20T00:00:00Z"), gpWatchLastCheckAt: new Date("2026-12-11T11:30:00Z") };
    const r = await runGpAutopickup(makeDb({ rows: [old] }), deps(), now);
    expect(r.checked).toBe(0);
  });

  test("выключатель GP-watch выключает и автоподхват", async () => {
    const db = makeDb();
    db.globalSettings.findUnique.mockResolvedValue({ gpWatchEnabled: false });
    expect((await runGpAutopickup(db, deps(), now)).checked).toBe(0);
  });
});

test("текст покупателю — без HTML и без сроков", () => {
  const t = autopickupBuyerText("UMFKRCN", "nick", [2858]);
  expect(t).not.toMatch(/<[^>]+>/);
  expect(t).not.toMatch(/дн|час|минут/);
  expect(t).toContain("присылать ничего не нужно");
});
