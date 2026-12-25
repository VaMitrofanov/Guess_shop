const mockTranscript = jest.fn();
jest.mock("../pa-desk-worker", () => ({ paChatTranscript: (...a: unknown[]) => mockTranscript(...a) }));

import { OPERATOR_MARK } from "../../shared/pa-desk";
import { managerActiveTg, managerWroteAt, noteManagerWrote } from "../manager-on-line";

const operator = (minutesAgo: number) => ({ role: "assistant", text: `${OPERATOR_MARK} сейчас посмотрю`, at: Date.now() - minutesAgo * 60_000 });

it("менеджер писал за последние три часа — на связи; ответ помним, переписку не перечитываем", async () => {
  mockTranscript.mockResolvedValue([operator(60)]);
  expect(await managerActiveTg(1)).toBe(true);
  expect(await managerActiveTg(1)).toBe(true);
  expect(mockTranscript).toHaveBeenCalledTimes(1);
  mockTranscript.mockResolvedValue([operator(4 * 60), { role: "assistant", text: "Заказ в очереди", at: Date.now() }]);
  expect(await managerActiveTg(2)).toBe(false);
});

it("переписку прочитать не вышло — считаем, что менеджера нет", async () => {
  mockTranscript.mockRejectedValue(new Error("нет сессии"));
  expect(await managerActiveTg(3)).toBe(false);
});

it("менеджер ответил только что — знаем сразу", async () => {
  mockTranscript.mockResolvedValue([]);
  expect(await managerActiveTg(4)).toBe(false);
  expect(managerWroteAt(4)).toBe(0);
  noteManagerWrote(4);
  expect(await managerActiveTg(4)).toBe(true);
  expect(managerWroteAt(4)).toBeGreaterThan(Date.now() - 5_000);
});
