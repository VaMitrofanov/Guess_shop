/**
 * Автоподхват пасса (11.12.2026): ник в заказе есть, пасс на аккаунте лежит,
 * а ссылку покупатель так и не прислал (UMFKRCN — 16 дней с готовым пассом).
 */

const mockSearch = jest.fn();
const mockDetails = jest.fn();
const mockAttach = jest.fn();
const mockCommit = jest.fn();

jest.mock("../gamepass-search", () => ({ searchGamepassesByNick: (...a: unknown[]) => mockSearch(...a) }));
jest.mock("../roblox", () => ({ getGamepassDetails: (...a: unknown[]) => mockDetails(...a) }));
jest.mock("../wb-chat-gamepass", () => ({
  attachGamepassFromSupport: (...a: unknown[]) => mockAttach(...a),
  commitSplitSet: (...a: unknown[]) => mockCommit(...a),
}));

import { autopickupBuyerText, runGpAutopickup } from "../gp-autopickup";

const now = new Date("2026-12-11T12:00:00Z");
const order = {
  id: "o1", amount: 2000, status: "AWAITING_GAMEPASS", platform: "TG", orderSource: "WB", wbCode: "UMFKRCN",
  robloxUsername: "opopll89088909", gamepassUrl: null, userId: "u1", createdAt: new Date("2026-12-10T12:00:00Z"),
  heldAt: null, gpWatchLastCheckAt: null, user: { tgId: "5", vkId: null },
};
const gp = (id: number, robux: number) => ({ gamepassId: id, productId: 1, placeId: 2, name: `p${id}`, robux, sellerName: "x", image: "" });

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
    wbSyncCursor: { findUnique: jest.fn().mockResolvedValue(null) },
  };
}
const deps = () => ({ sendBuyer: jest.fn().mockResolvedValue(true), feed: jest.fn().mockResolvedValue(undefined) });

beforeEach(() => {
  mockSearch.mockReset();
  mockDetails.mockReset();
  mockAttach.mockReset();
  mockCommit.mockReset();
});

describe("runGpAutopickup", () => {
  test("пасс на всю сумму (2858 под 2000) — в заказ, покупателю одно сообщение", async () => {
    mockSearch.mockResolvedValue({ status: "ok", all: [gp(2099939656, 2858)], matches: [gp(2099939656, 2858)], nonMatches: [] });
    mockAttach.mockResolvedValue({ kind: "attached", nick: "opopll89088909", price: 2858 });
    const d = deps();
    const r = await runGpAutopickup(makeDb(), d, now);
    expect(r).toEqual({ checked: 1, attached: 1, sets: 0 });
    expect(mockAttach).toHaveBeenCalledWith(expect.anything(), { orderIds: ["o1"], gamepassId: "2099939656" });
    expect(d.sendBuyer).toHaveBeenCalledWith({ tgId: "5", vkId: null }, expect.stringContaining("2858 R$"), "UMFKRCN");
  });

  test("пасс занят другим живым заказом — не берём", async () => {
    mockSearch.mockResolvedValue({ status: "ok", all: [gp(1, 2858)], matches: [gp(1, 2858)], nonMatches: [] });
    const r = await runGpAutopickup(makeDb({ busy: ["1"] }), deps(), now);
    expect(r.attached).toBe(0);
    expect(mockAttach).not.toHaveBeenCalled();
  });

  test("два пасса по 1000 на заказ 2000 — набор из выставленного", async () => {
    mockSearch.mockResolvedValue({ status: "ok", all: [gp(11, 1429), gp(12, 1429)], matches: [], nonMatches: [gp(11, 1429), gp(12, 1429)] });
    mockDetails.mockImplementation(async (id: string) => ({ id, price: 1429, isActive: true, creatorName: "opopll89088909" }));
    mockCommit.mockResolvedValue({ gamepassUrl: "u" });
    const d = deps();
    const r = await runGpAutopickup(makeDb(), d, now);
    expect(r.sets).toBe(1);
    const parts = mockCommit.mock.calls[0][2] as Array<{ gamepassId: string; amount: number }>;
    expect(parts.map((p) => p.amount)).toEqual([1000, 1000]);
    expect(new Set(parts.map((p) => p.gamepassId)).size).toBe(2);
    expect(d.sendBuyer.mock.calls[0][1]).toContain("1429 R$ + 1429 R$");
  });

  test("часть набора у Roblox сменила владельца — набор не собираем", async () => {
    mockSearch.mockResolvedValue({ status: "ok", all: [gp(11, 1429), gp(12, 1429)], matches: [], nonMatches: [] });
    mockDetails.mockImplementation(async (id: string) => ({ id, price: 1429, isActive: true, creatorName: id === "12" ? "someone_else" : "opopll89088909" }));
    const r = await runGpAutopickup(makeDb(), deps(), now);
    expect(r.sets).toBe(0);
    expect(mockCommit).not.toHaveBeenCalled();
  });

  test("набор копит сам покупатель (чат WB) — не вмешиваемся", async () => {
    const db = makeDb();
    db.wbSyncCursor.findUnique.mockResolvedValue({ metadata: { parts: [] } });
    const r = await runGpAutopickup(db, deps(), now);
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
