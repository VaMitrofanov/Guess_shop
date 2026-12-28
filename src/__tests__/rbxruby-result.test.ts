jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/order-completion", () => ({ queueCompletion: jest.fn(), deliverCompletion: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: {
  wbOrder: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn(async () => []) },
  orderEvent: { findMany: jest.fn(), findFirst: jest.fn(async () => null), createMany: jest.fn() },
  wbSyncCursor: { findUnique: jest.fn(async () => null) },
  $transaction: jest.fn(),
} }));

import { prisma } from "@/lib/prisma";
import { applyRbxrubyState, lockManualBuy } from "@/lib/rbxruby-buyout";
import { deliverCompletion } from "@/lib/order-completion";

it("ошибка записи части откатывает результат, повтор переводит в очередь только один раз", async () => {
  let saved = false;
  const tx = {
    orderEvent: {
      createMany: jest.fn(() => {
        const count = saved ? 0 : 1;
        saved = true;
        return { count };
      }),
      findUnique: () => ({ payload: { partId: "first" } }),
      create: jest.fn(),
    },
    wbOrderGamepass: {
      update: jest.fn().mockRejectedValueOnce(new Error("write failed")),
      findMany: () => [{ position: 1, gamepassId: "2", purchasedAt: null }],
    },
    wbOrder: { updateMany: jest.fn(() => ({ count: 1 })) },
  };
  (prisma.wbOrder.findUnique as jest.Mock).mockResolvedValue({ status: "IN_PROGRESS", amount: 800, updatedAt: new Date() });
  (prisma.$transaction as jest.Mock).mockImplementation(async (run: (db: typeof tx) => Promise<unknown>) => {
    const before = saved;
    try { return await run(tx); } catch (e) { saved = before; throw e; }
  });
  const apply = () => applyRbxrubyState("o", { orderId: "remote", status: "Completed", rate: 3, robuxAmount: 715 } as Parameters<typeof applyRbxrubyState>[1]);
  await expect(apply()).rejects.toThrow("write failed");
  expect(saved).toBe(false);
  await expect(apply()).resolves.toBe("completed");
  await expect(apply()).resolves.toBe("noop");
  expect(tx.wbOrder.updateMany).toHaveBeenCalledTimes(1);
  expect(tx.wbOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "PENDING", gamepassUrl: "https://www.roblox.com/game-pass/2" }) }));
  expect(deliverCompletion).not.toHaveBeenCalled();
});

it("ошибка чтения или записи не разрешает ручную покупку, повтор брони допустим", async () => {
  (prisma.orderEvent.findFirst as jest.Mock).mockRejectedValueOnce(new Error("read")).mockResolvedValue(null);
  expect(await lockManualBuy("demo", "admin")).toContain("Не удалось проверить");
  expect(prisma.orderEvent.createMany).not.toHaveBeenCalled();
  const findFirst = jest.fn(async ({ where }) => where.type === "MANUAL_BUY_LOCK" ? { payload: { by: "admin" } } : null);
  (prisma.$transaction as jest.Mock).mockImplementation(fn => fn({
    $executeRaw: jest.fn(), orderEvent: { ...prisma.orderEvent, findFirst },
    wbOrder: { findUnique: async () => ({ status: "PENDING" }) },
  }));
  (prisma.orderEvent.createMany as jest.Mock).mockRejectedValueOnce(new Error("write")).mockResolvedValue({ count: 0 });
  expect(await lockManualBuy("demo", "admin")).toContain("Бронь не подтверждена");
  expect(await lockManualBuy("demo", "admin")).toBeNull();
});
