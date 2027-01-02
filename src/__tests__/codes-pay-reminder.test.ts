/**
 * «Ваш заказ ждёт оплаты» — только тому, кто ничего не купил (27.12.2026): клиент
 * оплатил код на 800, час звал оператора и получил «код на 2 500 ждёт оплаты».
 */
const findMany = jest.fn();
const findFirst = jest.fn();
const updateMany = jest.fn();
const createEvent = jest.fn();
const remind = jest.fn();
jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/prisma", () => ({
  prisma: {
    codeOrder: { findMany: (a: unknown) => findMany(a), findFirst: (a: unknown) => findFirst(a), updateMany: (a: unknown) => updateMany(a) },
    codeOrderEvent: { create: (a: unknown) => createEvent(a) },
  },
}));
jest.mock("@/lib/codes/chat-notify", () => ({ sendCodeToChat: jest.fn(), sendPayReminderToChat: (...a: unknown[]) => remind(...a) }));

import { remindUnpaidCodeOrders } from "@/lib/codes/manual-issue";

const NOW = new Date("2026-12-27T16:18:00Z");
const order = {
  id: "o1", denomination: 2500, finalAmountKopecks: 296_900, channel: "VK", createdVia: "BOT", deliveryMode: "CABINET", recipientEmail: null,
  createdAt: new Date("2026-12-27T15:17:00Z"), creatorUserId: "u1", creator: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  findMany.mockResolvedValue([order]);
  updateMany.mockResolvedValue({ count: 1 });
  createEvent.mockResolvedValue({});
  remind.mockResolvedValue(true);
  process.env.AUTH_SECRET ??= "test-only-000000000000000000000000";
});

it("оплатил другой код после этого заказа или ждёт оплаченный — не напоминаем", async () => {
  findFirst.mockResolvedValue({ id: "o2" });
  expect(await remindUnpaidCodeOrders(NOW)).toBe(0);
  expect(remind).not.toHaveBeenCalled();
  expect(updateMany).not.toHaveBeenCalled();
  expect(findFirst.mock.calls[0][0].where).toEqual({
    creatorUserId: "u1", OR: [{ paidAt: { gte: order.createdAt } }, { status: "PAID", refundedAt: null }],
  });
});

it("ничего не купил — напоминаем один раз", async () => {
  findFirst.mockResolvedValue(null);
  expect(await remindUnpaidCodeOrders(NOW)).toBe(1);
  expect(remind).toHaveBeenCalledTimes(1);
});
