/** «✅ Да, это мой»: заказ встал в очередь — админам та же карточка «ждёт выкупа», что и всегда. */
const mockCard = jest.fn<Promise<number>, unknown[]>(async () => 1);
const mockMove = jest.fn<Promise<{ count: number }>, unknown[]>(async () => ({ count: 1 }));
const mockOrder = {
  id: "o1", wbCode: "ZZF7T5B", amount: 1000, status: "AWAITING_GAMEPASS", probableNick: "anna", platform: "VK",
  orderSource: "WB_DBS", createdAt: new Date("2026-12-25T15:55:00Z"), userId: "u1",
};
jest.mock("../db", () => ({ db: {} }));
jest.mock("../admin", () => ({ sendAdminOrderCard: (...a: unknown[]) => mockCard(...a) }));
jest.mock("../order-status", () => ({ moveOrder: (...a: unknown[]) => mockMove(...a) }));
jest.mock("../ownership", () => ({ assertOwnsOrder: async () => ({ ok: true, entity: mockOrder }) }));
jest.mock("../gamepass-search", () => ({
  searchGamepassesByNick: async () => ({ status: "ok", matches: [{ gamepassId: "1907029789", name: "pass", robux: 1429 }] }),
}));

import { confirmGpWatch } from "../gp-watch-confirm";

const press = () => confirmGpWatch("o1", { platform: "VK", externalId: "7" });

beforeEach(() => jest.clearAllMocks());

it("одна карточка со всеми данными заказа", async () => {
  expect(await press()).toMatchObject({ status: "ok", wbCode: "ZZF7T5B" });
  expect(mockCard).toHaveBeenCalledTimes(1);
  expect(mockCard.mock.calls[0][0]).toMatchObject({
    id: "o1", wbCode: "ZZF7T5B", amount: 1000, platform: "VK", orderSource: "WB_DBS",
    gamepassUrl: "https://www.roblox.com/game-pass/1907029789", creatorName: "anna",
  });
});

it("заказ уже ушёл дальше — вторую карточку не шлём", async () => {
  mockMove.mockResolvedValueOnce({ count: 0 });
  expect(await press()).toEqual({ status: "already" });
  expect(mockCard).not.toHaveBeenCalled();
});

it("карточка не ушла — клиенту всё равно «принято»", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockCard.mockRejectedValueOnce(new Error("Telegram лежит"));
  expect(await press()).toMatchObject({ status: "ok" });
  jest.restoreAllMocks();
});
