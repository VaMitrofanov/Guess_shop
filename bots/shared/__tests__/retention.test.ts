const NOW = new Date("2026-12-27T12:00:00Z").getTime();
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000);

const db = {
  priceQuote: { deleteMany: jest.fn(async () => ({ count: 2 })) },
  emailActionToken: { deleteMany: jest.fn(async () => ({ count: 1 })) },
  orderEvent: { count: jest.fn(async () => 5) },
  backgroundJobRun: { deleteMany: jest.fn(async () => ({ count: 3 })) },
  serviceCallStat: { deleteMany: jest.fn(async () => ({ count: 4 })) },
  wbSyncCursor: { deleteMany: jest.fn(async () => ({ count: 0 })) },
};
jest.mock("../db", () => ({ db }));

import { runRetention } from "../retention";

describe("чистка служебных записей", () => {
  it("убирает журнал задач через 14 дней, замеры сервисов — через 30, разговоры — через сутки, ждущих человека — через неделю", async () => {
    await expect(runRetention(NOW)).resolves.toEqual({
      priceQuotesDeleted: 2, emailTokensDeleted: 1, orderEventsOverdue: 5, jobRunsDeleted: 3,
    });
    expect(db.backgroundJobRun.deleteMany).toHaveBeenCalledWith({ where: { startedAt: { lt: daysAgo(14) } } });
    expect(db.serviceCallStat.deleteMany).toHaveBeenCalledWith({ where: { hour: { lt: daysAgo(30) } } });
    expect(db.wbSyncCursor.deleteMany).toHaveBeenCalledWith({
      where: { stream: { startsWith: "conversation:" }, updatedAt: { lt: daysAgo(1) } },
    });
    expect(db.wbSyncCursor.deleteMany).toHaveBeenCalledWith({
      where: { stream: { startsWith: "handoff:" }, updatedAt: { lt: daysAgo(7) } },
    });
  });

  it("историю заказов только считает и не трогает использованные расчёты цены", async () => {
    await runRetention(NOW);
    expect(db.orderEvent).not.toHaveProperty("deleteMany");
    expect(db.priceQuote.deleteMany).toHaveBeenCalledWith({
      where: { status: { not: "CONSUMED" }, expiresAt: { lt: daysAgo(7) }, webOrder: { is: null } },
    });
  });
});
