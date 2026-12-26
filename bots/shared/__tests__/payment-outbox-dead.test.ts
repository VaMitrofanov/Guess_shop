/** Очередь оплат сдалась: увед обязан назвать заказ и причину, а не номер строки в базе. */
const mockNotice = jest.fn<Promise<number>, unknown[]>(async () => 1);
jest.mock("../admin-notice", () => ({ sendAdminNotice: (...a: unknown[]) => mockNotice(...a) }));
jest.mock("../admin", () => ({ sendAdminOrderCard: jest.fn() }));
jest.mock("../worker-heartbeat", () => ({ touchPaymentOutboxHeartbeat: async () => undefined }));

const mockQueue: Record<string, unknown>[] = [];
const mockUpdates: Record<string, unknown>[] = [];
const mockOrder = { wbCode: "WEB-DEADBEEF", amount: 1000, robloxUsername: "Аня <3" };
let mockOrderDown = false;
jest.mock("../db", () => ({
  db: {
    outboxMessage: {
      updateMany: async ({ data }: { data: Record<string, unknown> }) => { mockUpdates.push(data); return { count: 1 }; },
      findFirst: async () => mockQueue[0] ?? null,
      findUnique: async () => mockQueue.shift() ?? null,
    },
    wbOrder: { findUnique: async () => { if (mockOrderDown) throw new Error("db down"); return mockOrder; } },
  },
}));

import type { NoticeArgs } from "../admin-notice";
import { startPaymentOutboxWorker } from "../payment-outbox";
import { noticeText, telegramHtmlErrors } from "../testing/notice";

const run = async (message: Record<string, unknown>) => {
  mockQueue.push({ id: "msg1", payload: { orderId: "o1" }, attempts: 1, ...message });
  startPaymentOutboxWorker({ telegram: { sendMessage: jest.fn() } } as never);
  await jest.advanceTimersByTimeAsync(5_000);
};
const notice = () => noticeText(mockNotice.mock.calls[0] as unknown as NoticeArgs);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockQueue.length = 0;
  mockUpdates.length = 0;
  mockOrderDown = false;
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); });

it("неизвестное сообщение хоронит сразу и зовёт человека — с заказом и кнопкой TWA", async () => {
  await run({ topic: "payment.<b>odd" });
  expect(mockNotice).toHaveBeenCalledTimes(1);
  expect(notice()).toContain("🔴 <b>СИСТЕМА · не доставлено: payment.&lt;b&gt;odd</b>");
  expect(notice()).toContain("<code>WEB-DEADBEEF</code> · <b>1 000 R$</b> · Аня &lt;3");
  expect(notice()).toContain("👉 проверить заказ руками");
  expect(telegramHtmlErrors(notice())).toEqual([]);
  expect(mockNotice.mock.calls[0][1]).toMatchObject({ code: "WEB-DEADBEEF" });
  expect(mockUpdates).toContainEqual(expect.objectContaining({ status: "DEAD" }));
});

it("заказ не прочитался — зовём всё равно", async () => {
  mockOrderDown = true;
  await run({ topic: "payment.odd" });
  expect(notice()).toContain("Сообщение <code>msg1</code>");
});

it("сбой, который ещё повторим, — без уведа", async () => {
  mockOrderDown = true;
  await run({ topic: "payment.confirmed", attempts: 2 });
  expect(mockUpdates).toContainEqual(expect.objectContaining({ status: "PENDING", lastError: "db down" }));
  expect(mockNotice).not.toHaveBeenCalled();
});

it("последняя попытка не удалась — «оплата заказа» словами", async () => {
  mockOrderDown = true;
  await run({ topic: "payment.confirmed", attempts: 8 });
  expect(notice()).toContain("не доставлено: оплата заказа");
  expect(notice()).toContain("Попыток 8 · db down");
});
