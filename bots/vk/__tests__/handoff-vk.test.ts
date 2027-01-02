/** Ждущие в диалогах ВК: читаем переписку, видим менеджера, после ответа ИИ возвращаем бота в разговор. */
const mockResume = jest.fn<Promise<void>, unknown[]>(async () => undefined);
jest.mock("../../shared/db", () => ({ db: {} }));
jest.mock("../support-pause", () => ({ resumeSupport: (...a: unknown[]) => mockResume(...a) }));

import type { Handoff } from "../../shared/handoff";
import { OPERATOR_MARK } from "../../shared/pa-desk";
import { vkHandoffs, vkTurns } from "../handoff-vk";

const AT = Date.parse("2026-12-27T12:00:00Z");
const sec = (ms: number) => Math.floor(ms / 1000);
const call = jest.fn();
const send = jest.fn<Promise<number>, unknown[]>(async () => 1);
const io = vkHandoffs({ api: { call, messages: { send } } } as never, 777);
const h = { at: AT } as Handoff;

beforeEach(() => jest.clearAllMocks());

it("переписка — от старого к новому, менеджер помечен, фото без текста видно", () => {
  expect(vkTurns([
    { out: 0, text: "", attachments: [{}] }, { out: 1, text: "Смотрю", admin_author_id: 42 }, { out: 1, text: "Заказ в очереди" }, { out: 0, text: "где заказ?" }, { out: 1, text: "" },
  ])).toEqual([
    { role: "user", text: "где заказ?" }, { role: "assistant", text: "Заказ в очереди" },
    { role: "assistant", text: `${OPERATOR_MARK} Смотрю` }, { role: "user", text: "[фото/файл]" },
  ]);
});

it("человек ответил после вопроса — видим; ответ бота и старый ответ менеджера не в счёт", async () => {
  call.mockResolvedValue({ items: [{ out: 1, date: sec(AT + 60_000), text: "Готово", admin_author_id: 42 }] });
  expect((await io.look("5", h)).answered).toBe("менеджер");
  expect(call).toHaveBeenCalledWith("messages.getHistory", { group_id: 777, peer_id: 5, count: 40 });

  call.mockResolvedValue({ items: [
    { out: 1, date: sec(AT + 60_000), text: "Вопрос передали" }, { out: 1, date: sec(AT - 60_000), text: "Готово", admin_author_id: 42 },
  ] });
  expect((await io.look("5", h)).answered).toBeNull();
});

it("ответ ИИ ушёл — бот снова в разговоре; не ушёл — пауза остаётся", async () => {
  expect(await io.send("5", h, "Заказ в очереди")).toBe(true);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ peer_id: 5, message: "Заказ в очереди" }));
  expect(mockResume).toHaveBeenCalledWith(expect.anything(), 5);

  mockResume.mockClear();
  send.mockRejectedValueOnce(new Error("901"));
  await expect(io.send("5", h, "ещё")).rejects.toThrow("901");
  expect(mockResume).not.toHaveBeenCalled();
});
