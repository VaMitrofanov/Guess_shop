import { countCall, flushServiceStats, serviceOf, serviceStatsView } from "../service-stats";

afterEach(() => { delete process.env.VALIDATOR_SOURCE_URL; jest.restoreAllMocks(); });

it("сервис узнаём по адресу, мост — по тому, к кому он ходит", () => {
  process.env.VALIDATOR_SOURCE_URL = "http://10.0.0.1:3000";
  expect([
    "https://api.telegram.org/bot1:x/sendMessage", "http://10.0.0.1:3000/tg-proxy", "http://10.0.0.1:3000/support-ai",
    "http://10.0.0.1:3000/check-pass?id=1", "https://apis.roblox.com/x", "https://sun9-1.userapi.com/p.jpg",
    "https://marketplace-api.wildberries.ru/api/v3", "https://site.ru/api/internal/codes", "https://example.com/", "/api/x",
  ].map(serviceOf)).toEqual([
    "Telegram", "Telegram через мост", "ИИ", "Roblox через мост", "Roblox", "ВКонтакте", "Wildberries", "Наш сайт", "Другое", "Другое",
  ]);
});

it("за час на сервис — одна строка; база не ответила — числа не теряются", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const now = Date.parse("2026-12-27T12:34:00Z");
  countCall("Roblox", 200, true, now);
  countCall("Roblox", 4_000, false, now + 1_000);
  const down = { $executeRaw: jest.fn().mockRejectedValue(new Error("нет базы")) };
  await flushServiceStats(down as never);
  countCall("Roblox", 100, true, now + 2_000);

  const rows: unknown[][] = [];
  const db = { $executeRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => { rows.push(values); } };
  await flushServiceStats(db as never);
  expect(rows).toEqual([[new Date("2026-12-27T12:00:00Z"), "Roblox", 3, 1, 1, 4_300, 4_000]]);
  await flushServiceStats(db as never);
  expect(rows).toHaveLength(1);
});

it("экран «Система»: сбоящий сервис — первым, дальше по числу запросов", async () => {
  const sum = (service: string, calls: number, failed: number, totalMs: number) => ({ service, _sum: { calls, failed, slow: 1, totalMs }, _max: { maxMs: 900 } });
  const groupBy = jest.fn().mockResolvedValue([sum("Telegram", 5_000, 3, 1_000_000), sum("Roblox", 40, 2, 8_000), sum("ВКонтакте", 9_000, 0, 900_000)]);
  const view = await serviceStatsView({ serviceCallStat: { groupBy } } as never, new Date("2026-12-27T12:00:00Z"));
  expect(view.map((row) => [row.service, row.avgMs])).toEqual([["Roblox", 200], ["ВКонтакте", 100], ["Telegram", 200]]);
  expect(groupBy.mock.calls[0][0].where).toEqual({ hour: { gte: new Date("2026-12-26T12:00:00Z") } });
});
