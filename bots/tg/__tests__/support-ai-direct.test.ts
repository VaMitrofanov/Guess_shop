/** Один ответ модели: чем её зовём, что ей разрешено менять и когда она останавливается. */
const mockParse = jest.fn();
const mockTool = jest.fn();
jest.mock("@anthropic-ai/sdk", () => jest.fn(() => ({ messages: { parse: mockParse } })));
jest.mock("../../shared/db", () => ({ db: {
  wbOrder: { findUnique: async () => null },
  wbSyncCursor: { findUnique: async () => null },
} }));
jest.mock("../support-ai-tools", () => ({
  SUPPORT_TOOLS: [{ name: "order_progress" }, { name: "attach_gamepass" }],
  runSupportTool: (...args: unknown[]) => mockTool(...args),
}));
jest.mock("../ai-budget", () => ({ aiCanSpend: async () => true, noteAiOk: jest.fn(), noteAiError: jest.fn(), isCreditError: () => false }));
jest.mock("../ai-usage", () => ({ recordUsage: jest.fn() }));

import { PA_AI_MODEL } from "../../shared/pa-ai-support";
import { decideSupportDirect } from "../support-ai-direct";

const req = { channel: "wb_chat" as const, writableCodes: ["ABC1234"], context: "Заказ", turns: [{ role: "user" as const, text: "Помогите создать пасс" }] };
const usage = { input_tokens: 1, output_tokens: 1 };
const handover = { action: "escalate", category: "how_to", draft: "", reply: "", summary: "нужна проверка" };
const says = (parsed_output: object) => ({ stop_reason: "end_turn", parsed_output, usage });
const asks = (...names: string[]) => ({
  stop_reason: "tool_use", usage, content: names.map((name, i) => ({ type: "tool_use", id: `t${i}`, name, input: { code: "ABC1234" } })),
});
const sent = (n: number) => mockParse.mock.calls[n][0];

const key = process.env.ANTHROPIC_API_KEY;
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test";
  mockParse.mockReset();
  mockTool.mockReset().mockResolvedValue("Заказ ABC1234: ждём пасс");
  jest.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; });

test("решение модели окончательное: дешёвая модель, один вызов, без сверки другой", async () => {
  mockParse.mockResolvedValue(says(handover));
  expect(await decideSupportDirect(req)).toEqual(handover);
  expect(mockParse).toHaveBeenCalledTimes(1);
  expect(sent(0).model).toBe(PA_AI_MODEL);
  expect(PA_AI_MODEL).toMatch(/haiku/);
});

test("начало запроса одно на все каналы — иначе кэш базы знаний пишется заново", async () => {
  mockParse.mockResolvedValue(says(handover));
  for (const channel of ["wb_chat", "tg_bot", "vk_bot", "tg_pa", "wb_review"] as const) await decideSupportDirect({ ...req, channel });
  const requests = mockParse.mock.calls.map(([r]) => r);
  for (const r of requests) {
    expect(r.tools).toEqual(requests[0].tools);
    expect(r.system[0]).toEqual(requests[0].system[0]);
  }
  expect(requests[0].system[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  // Ответу на отзыв инструменты запрещены, а не убраны из списка.
  expect(requests.map((r) => r.tool_choice?.type)).toEqual([undefined, undefined, undefined, undefined, "none"]);
});

test("за ответ — одно изменение заказа, после него сверка статуса", async () => {
  mockParse.mockResolvedValueOnce(asks("attach_gamepass", "attach_gamepass")).mockResolvedValueOnce(says(handover));
  expect(await decideSupportDirect(req)).toEqual(handover);
  expect(mockTool.mock.calls.map((c) => c[0])).toEqual(["attach_gamepass", "order_progress"]);
  const results = sent(1).messages.at(-1).content;
  expect(results.map((r: { tool_use_id: string }) => r.tool_use_id)).toEqual(["t0", "t1"]);
  expect(results[0].content).toContain("Сверка после действия");
  expect(results[1].content).toContain("Изменение не выполнено");
});

test("заказ не подтверждён — менять нечего, читать можно", async () => {
  mockParse.mockResolvedValueOnce(asks("attach_gamepass", "order_progress")).mockResolvedValueOnce(says(handover));
  await decideSupportDirect({ ...req, writableCodes: [] });
  expect(mockTool.mock.calls.map((c) => c[0])).toEqual(["order_progress"]);
});

test("модель не останавливается — на пятом шаге инструменты закрыты, шестого нет", async () => {
  mockParse.mockResolvedValue(asks("order_progress"));
  expect(await decideSupportDirect(req)).toBeNull();
  expect(mockParse).toHaveBeenCalledTimes(5);
  expect(mockParse.mock.calls.map(([r]) => r.tool_choice?.type)).toEqual([undefined, undefined, undefined, undefined, "none"]);
});

test("модель отказалась отвечать — человеку; сбой сети — нет ответа", async () => {
  mockParse.mockResolvedValueOnce({ stop_reason: "refusal", parsed_output: null, usage });
  expect(await decideSupportDirect(req)).toMatchObject({ action: "escalate" });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockParse.mockRejectedValueOnce(new Error("timeout"));
  expect(await decideSupportDirect(req)).toBeNull();
});
