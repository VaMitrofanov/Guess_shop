jest.mock("../../shared/db", () => ({
  db: {
    aiSupportLog: { findMany: jest.fn() },
    orderEvent: { findMany: jest.fn() },
    $transaction: jest.fn(),
  },
}));
import { db } from "../../shared/db";
import { dailySupport, rollbackSupport } from "../support-daily";
import type { OperatorExample } from "../../shared/support-ai-learn";

test("успех после ответа, один запуск на день, откат не трогает другие примеры", async () => {
  const now = new Date("2026-12-17T05:00:00Z");
  const old = { question: "Старый вопрос", answer: "Оставить этот пример в библиотеке", by: "оператор", at: "2026-10-01", channel: "tg_pa" };
  let data: { items: OperatorExample[]; blocked: string[]; daily?: { progress: number; added: number }[] } = { items: [old], blocked: [] };
  (db.$transaction as jest.Mock).mockImplementation(fn => fn({
    $executeRaw: async () => 1,
    wbSyncCursor: {
      findUnique: async () => ({ metadata: data }),
      upsert: async (arg: { update: { metadata: typeof data } }) => { data = arg.update.metadata; },
    },
  }));
  (db.aiSupportLog.findMany as jest.Mock).mockResolvedValue([{
    createdAt: new Date("2026-12-16T07:00:00Z"), channel: "wb_chat", action: "reply", orderCode: "ABC1234",
    question: "Где взять ID геймпасса? SECRET", answer: "Нажмите Copy Asset ID", peerKey: "wb:ABC1234",
  }]);
  (db.orderEvent.findMany as jest.Mock).mockResolvedValue([{
    createdAt: new Date("2026-12-16T08:00:00Z"), order: { wbCode: "ABC1234" }, payload: { to: "PENDING" },
  }]);
  await dailySupport(now);
  await dailySupport(now);
  expect(data.items).toHaveLength(2);
  expect(data.daily).toHaveLength(1);
  expect(data.daily?.[0]).toMatchObject({ progress: 1, added: 1 });
  expect(JSON.stringify(data)).not.toMatch(/SECRET|ABC1234/);
  expect(await rollbackSupport("2026-12-16")).toBe(1);
  expect(await rollbackSupport("2026-12-16")).toBe(0);
  expect(data.items).toEqual([old]);
  expect(data.blocked).toHaveLength(1);
});
