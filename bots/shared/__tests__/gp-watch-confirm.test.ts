/** «✅ Да, это мой»: заказ встал в очередь — админам та же карточка «ждёт выкупа», что и всегда. */
const mockCard = jest.fn<Promise<number>, unknown[]>(async () => 1);
const mockPut = jest.fn<Promise<boolean>, unknown[]>(async () => true);
const mockSearch = jest.fn();
let mockOrder = {
  id: "o1", wbCode: "ZZF7T5B", amount: 1000, status: "AWAITING_GAMEPASS", probableNick: "anna", platform: "VK",
  orderSource: "WB_DBS", createdAt: new Date("2026-12-25T15:55:00Z"), userId: "u1",
};
jest.mock("../db", () => ({ db: {} }));
jest.mock("../admin", () => ({ sendAdminOrderCard: (...a: unknown[]) => mockCard(...a) }));
jest.mock("../flows/order-passes", () => ({
  ...jest.requireActual("../flows/order-passes"),
  putPassesOnOrder: (...a: unknown[]) => mockPut(...a),
}));
jest.mock("../ownership", () => ({ assertOwnsOrder: async () => ({ ok: true, entity: mockOrder }) }));
jest.mock("../gamepass-search", () => ({
  ...jest.requireActual("../gamepass-search"),
  searchGamepassesByNick: (...a: unknown[]) => mockSearch(...a),
}));

import { confirmGpWatch } from "../gp-watch-confirm";

const press = () => confirmGpWatch("o1", { platform: "VK", externalId: "7" });
const single = mockOrder;
const onAccount = (...prices: number[]) =>
  mockSearch.mockResolvedValue({ status: "ok", all: prices.map((robux, i) => ({ gamepassId: 1907029789 + i, name: "pass", robux })) });

beforeEach(() => { jest.clearAllMocks(); mockOrder = single; onAccount(1429); });

it("одна карточка со всеми данными заказа", async () => {
  expect(await press()).toMatchObject({ status: "ok", wbCode: "ZZF7T5B" });
  expect(mockCard).toHaveBeenCalledTimes(1);
  expect(mockCard.mock.calls[0][0]).toMatchObject({
    id: "o1", wbCode: "ZZF7T5B", amount: 1000, platform: "VK", orderSource: "WB_DBS",
    gamepassUrl: "https://www.roblox.com/game-pass/1907029789", creatorName: "anna",
  });
  expect(mockPut.mock.calls[0][1]).toMatchObject({ actor: "client:gp-watch", passes: [{ gamepassId: "1907029789", amount: 1000 }], data: { robloxUsername: "anna" } });
});

it("заказ на 2000 — ставим оба пасса, о которых спросили", async () => {
  mockOrder = { ...single, amount: 2000 };
  onAccount(715, 2143, 40);
  expect(await press()).toMatchObject({ status: "ok", passes: [{ price: 2143, amount: 1500 }, { price: 715, amount: 500 }] });
  expect(mockPut.mock.calls[0][1]).toMatchObject({ passes: [{ gamepassId: "1907029790", amount: 1500 }, { gamepassId: "1907029789", amount: 500 }] });
  expect(mockCard.mock.calls[0][0]).toMatchObject({ gamepassUrl: "https://www.roblox.com/game-pass/1907029790", userDisplay: "подтвердил найденные пассы" });
});

it("на 2000 остался один крупный пасс (2858) — «пассов уже нет», заказ не трогаем", async () => {
  mockOrder = { ...single, amount: 2000 };
  onAccount(2858);
  expect(await press()).toEqual({ status: "gone" });
  expect(mockPut).not.toHaveBeenCalled();
});

it("заказ уже ушёл дальше — вторую карточку не шлём", async () => {
  mockPut.mockResolvedValueOnce(false);
  expect(await press()).toEqual({ status: "already" });
  expect(mockCard).not.toHaveBeenCalled();
});

it("карточка не ушла — клиенту всё равно «принято»", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockCard.mockRejectedValueOnce(new Error("Telegram лежит"));
  expect(await press()).toMatchObject({ status: "ok" });
  jest.restoreAllMocks();
});
