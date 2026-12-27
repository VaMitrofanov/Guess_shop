const rows: Record<string, { metadata: unknown }> = {};
jest.mock("../../shared/db", () => {
  const db = {
    wbSyncCursor: {
      findUnique: jest.fn(async ({ where }: { where: { stream: string } }) => rows[where.stream] ?? null),
      upsert: jest.fn(async ({ where, create }: { where: { stream: string }; create: { metadata: unknown } }) => {
        rows[where.stream] = { metadata: create.metadata };
        return rows[where.stream];
      }),
    },
    $executeRaw: async () => 0,
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  return { db };
});
const sent: string[] = [];
jest.mock("../../shared/admin-notice", () => ({ sendAdminNotice: jest.fn(async (...args: Parameters<typeof noticeText>) => {
  sent.push(noticeText(args as never));
  return 1;
}) }));

import { aiCanSpend, budgetLevel, isCreditError, isKeyError, noteAiError, noteAiOk, noteCreditError, noteKeyError, setAiBudget } from "../ai-budget";
import { mskDay, recordUsage, spentTodayUsd } from "../ai-usage";
import { noticeText } from "../../shared/testing/notice";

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
    expect(sent[0]).toMatch(/^🟠/);
    expect(sent[1]).toMatch(/^🔴 <b>ПОДДЕРЖКА · лимит ИИ на сегодня исчерпан: \$2\.10 из \$2\.00/);
  });

  it("об одном и том же говорит один процесс: второй видит, что уже сказано", async () => {
    sent.length = 0;
    // Второй процесс упёрся в пустой баланс первым и записал это в базу.
    rows["ai-budget"] = { metadata: { budgetUsd: 2, outAt: new Date().toISOString(), keyBadAt: null, alerted: [`${mskDay()}:out`] } };
    await noteCreditError();
    expect(sent).toEqual([]);
    // Он же объявил, что баланс пополнен, а у нас в памяти ещё «пусто».
    rows["ai-budget"] = { metadata: { budgetUsd: 2, outAt: null, keyBadAt: null, alerted: [] } };
    await noteAiOk();
    expect(sent).toEqual([]);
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
    expect(sent[1]).toMatch(/^🟢 <b>ПОДДЕРЖКА · ИИ-поддержка снова отвечает/);
  });

  it("ключ отключён (401) — одно сообщение с тем, что сделать; новый ключ — «снова отвечает»", async () => {
    // 12.12.2026: ключ отключили в консоли Anthropic — ИИ молчал 14 часов без единого сигнала.
    const e401 = new Error('401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
    expect(isKeyError(e401)).toBe(true);
    expect(isCreditError(e401)).toBe(false);
    expect(isKeyError(new Error("529 overloaded_error"))).toBe(false);
    sent.length = 0;
    noteAiError(e401);
    await new Promise((r) => setTimeout(r, 0));
    await noteKeyError();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("не принимает ключ");
    expect(sent[0]).toContain("ANTHROPIC_API_KEY");
    await noteAiOk();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("ключ API снова принят");
  });
});
