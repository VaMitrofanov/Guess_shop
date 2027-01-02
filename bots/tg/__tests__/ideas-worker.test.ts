jest.mock("../../shared/db", () => ({ db: {} }));
jest.mock("../pa-ai", () => ({ loadSettings: jest.fn() }));
jest.mock("@anthropic-ai/sdk", () => jest.fn(), { virtual: true });
jest.mock("@anthropic-ai/sdk/helpers/zod", () => ({ zodOutputFormat: jest.fn() }), { virtual: true });

import { ideaForReply, type Idea } from "../ideas-worker";

const item = (n: number, messageId: number, triageMessageId?: number): Idea =>
  ({ n, at: "2026-11-27T00:00:00Z", from: "@x", text: "t", photo: null, messageId, status: "queued", triageMessageId });

describe("ответ в теме = уточнение к задаче", () => {
  const items = [item(1, 100, 101), item(2, 200, 201)];
  it("по исходному сообщению", () => expect(ideaForReply(items, 200, "ещё")?.n).toBe(2));
  it("по карточке бота", () => expect(ideaForReply(items, 101, "ещё")?.n).toBe(1));
  it("по #N в начале", () => expect(ideaForReply(items, undefined, "#2 и вот ещё")?.n).toBe(2));
  it("иначе — новая запись", () => expect(ideaForReply(items, 999, "новая идея")).toBeNull());
});

describe("доска задач", () => {
  const { boardText } = jest.requireActual("../ideas-worker") as typeof import("../ideas-worker");
  it("разделы и «как сделано»", () => {
    const t = boardText([
      { ...item(1, 1), status: "done", title: "Цены", result: "сделано 20.11" },
      { ...item(2, 2), status: "queued", title: "Курс", question: "откуда?" },
    ]);
    expect(t).toContain("✅ <b>Сделано</b> (1)");
    expect(t).toContain("сделано 20.11");
    expect(t).toContain("#2 Курс · ❓ ждёт ответа");
  });
});

describe("разбор — в сессии, не за токены (13.12.2026)", () => {
  const { ideasApiTriageOn, needsTriageCard, triageCardHtml } = jest.requireActual("../ideas-worker") as typeof import("../ideas-worker");
  it("платный разбор через API выключен по умолчанию", () => {
    expect(ideasApiTriageOn({} as NodeJS.ProcessEnv)).toBe(false);
    expect(ideasApiTriageOn({ IDEAS_AI_TRIAGE: "on" } as NodeJS.ProcessEnv)).toBe(true);
  });
  it("разобранное сессией получает карточку один раз", () => {
    const base = { ...item(3, 300), triagedAt: "2026-12-13T00:00:00Z", triagedBy: "session" as const, title: "Курс" };
    expect(needsTriageCard(base)).toBe(true);
    expect(needsTriageCard({ ...base, triageMessageId: 301 })).toBe(false);
    expect(needsTriageCard({ ...base, triagedBy: "api" })).toBe(false);
  });
  it("карточка экранирует текст", () => {
    expect(triageCardHtml({ n: 4, kind: "bug", title: "a<b", summary: "x", question: null })).toContain("a&lt;b");
  });
});
