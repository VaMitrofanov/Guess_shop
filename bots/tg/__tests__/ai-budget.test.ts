const rows: Record<string, { metadata: unknown }> = {};
jest.mock("../../shared/db", () => ({
  db: {
    wbSyncCursor: {
      findUnique: jest.fn(async ({ where }: { where: { stream: string } }) => rows[where.stream] ?? null),
      upsert: jest.fn(async ({ where, create }: { where: { stream: string }; create: { metadata: unknown } }) => {
        rows[where.stream] = { metadata: create.metadata };
        return rows[where.stream];
      }),
    },
  },
}));
const sent: string[] = [];
jest.mock("../../shared/admin-route", () => ({ adminTargets: jest.fn(async () => [{ chatId: 1, extra: {} }]) }));
jest.mock("../../shared/notify", () => ({ tgSend: jest.fn(async (_c: unknown, html: string) => { sent.push(html); }) }));

import { aiCanSpend, budgetLevel, isCreditError, noteAiOk, noteCreditError, setAiBudget } from "../ai-budget";
import { mskDay, recordUsage, spentTodayUsd } from "../ai-usage";

describe("дневной лимит ИИ", () => {
  it("пороги 75 % и 100 %", () => {
    expect(budgetLevel(0.5, 2)).toBe(0);
    expect(budgetLevel(1.5, 2)).toBe(75);
    expect(budgetLevel(2, 2)).toBe(100);
    expect(budgetLevel(0, 0)).toBe(100);
  });

  it("пустой баланс узнаём по тексту ошибки Anthropic", () => {
    expect(isCreditError(new Error("400 {\"type\":\"error\",\"error\":{\"message\":\"Your credit balance is too low to access the Anthropic API.\"}}"))).toBe(true);
    expect(isCreditError(new Error("overloaded_error"))).toBe(false);
  });

  it("траты сегодня считаются из записанного и новых вызовов; лимит останавливает и говорит один раз", async () => {
    rows["ai-usage"] = { metadata: { days: { [mskDay()]: { "claude-sonnet-5-5": { calls: 1, in: 0, out: 100_000, cr: 0, cw: 0 } } } } };
    expect(await spentTodayUsd()).toBeCloseTo(1, 5); // 100k выхода Sonnet = $1
    recordUsage("claude-sonnet-5-5", 0, 60_000, 0, 0); // ещё $0.60
    expect(await spentTodayUsd()).toBeCloseTo(1.6, 5);
    await setAiBudget(2);
    sent.length = 0;
    expect(await aiCanSpend()).toBe(true); // 80 % — предупреждение
    expect(await aiCanSpend()).toBe(true);
    recordUsage("claude-sonnet-5-5", 0, 50_000, 0, 0); // $2.10
    expect(await aiCanSpend()).toBe(false);
    expect(await aiCanSpend()).toBe(false);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain("из $2.00");
    expect(sent[1]).toContain("Дневной лимит ИИ исчерпан");
  });

  it("пустой баланс — одно сообщение, пополнили — «снова отвечает»", async () => {
    sent.length = 0;
    await noteCreditError();
    await noteCreditError();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("нет денег");
    await noteAiOk();
    await noteAiOk();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("снова отвечает");
  });
});
