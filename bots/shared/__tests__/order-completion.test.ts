/** Очередь «заказ выкуплен»: одно сообщение на закрытие, исход записан, неизвестный исход не повторяем. */

const send = jest.fn();
const record = jest.fn();
const watchers = jest.fn();
jest.mock("../client-screen", () => ({ sendClientScreen: (...a: unknown[]) => send(...a) }));
jest.mock("../notice-delivery", () => ({ recordCompletedNotice: (...a: unknown[]) => record(...a) }));
jest.mock("../order-watchers", () => ({ tellWatchers: (...a: unknown[]) => watchers(...a) }));
jest.mock("../wb-dbs-thread", () => ({ refreshDbsCardByCode: jest.fn(async () => undefined) }));
jest.mock("../direct-discount", () => ({ grantDirectDiscountOnCompletion: jest.fn(async () => ({ granted: false })) }));
jest.mock("../bot-bind", () => ({ prepareTgInvite: jest.fn(async () => null) }));

import type { PrismaClient } from "@prisma/client";
import { deliverCompletion, recoverCompletions, resendCompletion } from "../order-completion";

const completedAt = new Date("2026-12-15T10:00:00Z");
const row = { stream: "web-completed:test", cursor: completedAt.toISOString(), createdAt: completedAt, updatedAt: completedAt, lastAttemptAt: null };
const order = {
  id: "test", status: "COMPLETED", completedAt, amount: 500, wbCode: "TESTA01", isDirectOrder: false, robloxUsername: "builder",
  user: { id: "u", tgId: "1001", vkId: null, username: null },
};

const fake = {
  wbOrder: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn(async () => 1) },
  user: { findUnique: jest.fn(async () => ({ balance: 0, reviewBonusGrantedAt: null })) },
  wbCode: { findUnique: jest.fn(async () => ({ reviewBonusClaimed: true })) },
  wbSyncCursor: { findMany: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  $transaction: jest.fn(),
};
const db = fake as unknown as PrismaClient;

beforeEach(() => {
  jest.clearAllMocks();
  fake.wbOrder.findUnique.mockResolvedValue(order);
  fake.wbSyncCursor.findMany.mockResolvedValue([row]);
  fake.wbSyncCursor.updateMany.mockReset().mockResolvedValue({ count: 1 });
  fake.wbSyncCursor.deleteMany.mockResolvedValue({ count: 1 });
  fake.$transaction.mockImplementation((run: (tx: typeof fake) => Promise<void>) => run(fake));
  send.mockResolvedValue("tg");
});

it("сайт и бот взялись разом — право отправки получает один", async () => {
  fake.wbSyncCursor.updateMany.mockReset().mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  await Promise.all([recoverCompletions(db, undefined, +completedAt + 90_000), deliverCompletion(db, "test", completedAt)]);
  expect(send).toHaveBeenCalledTimes(2); // «выкуплено» и второе сообщение — один раз каждое
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(db, expect.objectContaining({ completedAt, result: expect.objectContaining({ delivered: true, channel: "tg" }) }));
  expect(fake.wbSyncCursor.deleteMany).toHaveBeenCalledTimes(1);
});

it("заказ уже закрыт заново — старое сообщение не уходит", async () => {
  await deliverCompletion(db, "test", new Date(+completedAt - 1));
  expect(fake.wbSyncCursor.updateMany).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("Telegram отказал — исход «не доставлено» записан, а не проглочен", async () => {
  send.mockResolvedValue(null);
  await deliverCompletion(db, "test", completedAt);
  expect(record).toHaveBeenCalledWith(db, expect.objectContaining({ result: { delivered: false, bonusDelivered: false, channel: "tg" } }));
});

it("отправка упала — то же самое: след остаётся", async () => {
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  send.mockRejectedValue(new Error("network"));
  await deliverCompletion(db, "test", completedAt);
  expect(record).toHaveBeenCalledWith(db, expect.objectContaining({ result: expect.objectContaining({ delivered: false }) }));
  jest.restoreAllMocks();
});

it("отправка началась и оборвалась — второе сообщение само не уходит, просим проверить чат", async () => {
  fake.wbSyncCursor.findMany.mockResolvedValue([{ ...row, lastAttemptAt: completedAt }]);
  await recoverCompletions(db, undefined, +completedAt + 360_000);
  expect(send).not.toHaveBeenCalled();
  expect(fake.wbOrder.update).toHaveBeenCalledWith(expect.objectContaining({ data: { adminNote: expect.stringContaining("Проверьте чат") } }));
});

it("повтор руками — только по выкупленному", async () => {
  fake.wbOrder.findUnique.mockResolvedValue({ ...order, status: "PENDING" });
  expect(await resendCompletion(db, "test")).toBeNull();
  fake.wbOrder.findUnique.mockResolvedValue(order);
  expect(await resendCompletion(db, "test")).toMatchObject({ delivered: true });
});
