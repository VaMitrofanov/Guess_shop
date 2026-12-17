const mockParse = jest.fn();
const mockTool = jest.fn();
jest.mock("@anthropic-ai/sdk", () => jest.fn(() => ({ messages: { parse: mockParse } })));
jest.mock("../../shared/db", () => ({ db: {
  wbOrder: { findUnique: async () => null },
  wbSyncCursor: { findUnique: async () => null },
} }));
jest.mock("../support-ai-tools", () => ({ SUPPORT_TOOLS: [{ name: "attach_gamepass" }], runSupportTool: (...args: unknown[]) => mockTool(...args) }));
jest.mock("../ai-budget", () => ({ aiCanSpend: async () => true, noteAiOk: jest.fn(), noteAiError: jest.fn(), isCreditError: () => false }));
jest.mock("../ai-usage", () => ({ recordUsage: jest.fn() }));
import { decideSupportDirect } from "../support-ai-direct";
const req = { channel: "wb_chat" as const, writableCodes: ["ABC1234"], context: "Заказ", turns: [{ role: "user" as const, text: "Помогите создать пасс" }] };
const out = { action: "escalate", category: "how_to", draft: "", reply: "", summary: "нужна проверка" };
const res = { stop_reason: "end_turn", parsed_output: out, usage: { input_tokens: 1, output_tokens: 1 } };
const key = process.env.ANTHROPIC_API_KEY;
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test";
  mockParse.mockReset();
  mockTool.mockReset().mockResolvedValue("Заказ ABC1234: ждём пасс");
});
afterAll(() => { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; });

test("повторная проверка получает актуальный статус без прав на запись", async () => {
  mockParse.mockResolvedValueOnce(res).mockResolvedValueOnce({ ...res, parsed_output: { ...out, action: "reply", reply: "Откройте инструкцию" } });
  expect(await decideSupportDirect(req)).toMatchObject({ action: "reply" });
  expect(mockTool.mock.calls[0][0]).toBe("order_progress");
  expect(mockParse.mock.calls[1][0].tools).toBeUndefined();
});
test("ошибка второй проверки сохраняет передачу", async () => {
  mockParse.mockResolvedValueOnce(res).mockRejectedValueOnce(new Error("timeout"));
  expect(await decideSupportDirect(req)).toEqual(out);
});
test("после записи сверяет статус, повторного решения с изменениями нет", async () => {
  mockParse.mockResolvedValueOnce({ ...res, stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "attach_gamepass", input: { code: "ABC1234" } }] }).mockResolvedValueOnce(res);
  expect(await decideSupportDirect(req)).toEqual(out);
  expect(mockTool.mock.calls.map(c => c[0])).toEqual(["attach_gamepass", "order_progress"]);
  expect(mockParse).toHaveBeenCalledTimes(2);
});
