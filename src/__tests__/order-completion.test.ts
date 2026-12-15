jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/twa-notify", () => ({ notifyOrderCompleted: jest.fn() }));
jest.mock("@/lib/notice-delivery", () => ({ recordCompletedNotice: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: {
  wbOrder: { findUnique: jest.fn(), update: jest.fn() },
  wbSyncCursor: { findMany: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  $transaction: jest.fn(),
} }));

import { prisma } from "@/lib/prisma";
import { deliverCompletion, recoverCompletions } from "@/lib/order-completion";
import { notifyOrderCompleted } from "@/lib/twa-notify";
import { recordCompletedNotice } from "@/lib/notice-delivery";

const completedAt = new Date("2026-12-15T10:00:00Z");
const row = { stream: "web-completed:test", cursor: completedAt.toISOString(), createdAt: completedAt, updatedAt: completedAt };
beforeEach(() => {
  jest.resetAllMocks();
  (prisma.wbOrder.findUnique as jest.Mock).mockResolvedValue({ status: "COMPLETED", completedAt, user: { id: "u" }, amount: 500 });
  (prisma.wbSyncCursor.findMany as jest.Mock).mockResolvedValue([row]);
  (prisma.wbSyncCursor.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
  (notifyOrderCompleted as jest.Mock).mockResolvedValue({ delivered: true, bonusDelivered: true });
});

it("после остановки до отправки только один обработчик получает право доставки", async () => {
  (prisma.wbSyncCursor.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  await Promise.all([recoverCompletions(+completedAt + 90000), deliverCompletion("test", completedAt)]);
  expect(notifyOrderCompleted).toHaveBeenCalledTimes(1);
  expect(recordCompletedNotice).toHaveBeenCalledWith(expect.objectContaining({ completedAt }));
  expect(prisma.wbSyncCursor.deleteMany).toHaveBeenCalledTimes(1);
});

it("устаревшее завершение не отправляет сообщение о новом заказе", async () => {
  await deliverCompletion("test", new Date(+completedAt - 1));
  expect(prisma.wbSyncCursor.updateMany).not.toHaveBeenCalled();
  expect(notifyOrderCompleted).not.toHaveBeenCalled();
});

it("неоднозначную доставку оставляем на ручную сверку без дубля", async () => {
  (prisma.wbSyncCursor.findMany as jest.Mock).mockResolvedValue([{ ...row, lastAttemptAt: completedAt }]);
  (prisma.$transaction as jest.Mock).mockImplementation((run: (tx: typeof prisma) => Promise<void>) => run(prisma));
  await recoverCompletions(+completedAt + 360000);
  expect(notifyOrderCompleted).not.toHaveBeenCalled();
  expect(prisma.wbOrder.update).toHaveBeenCalledWith(expect.objectContaining({
    data: { adminNote: expect.stringContaining("Проверьте чат") },
  }));
});
