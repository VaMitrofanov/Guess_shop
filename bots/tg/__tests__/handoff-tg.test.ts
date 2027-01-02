/** Кнопки карточек «клиент ждёт ответа» и то, где бот TG смотрит ответ человека. */
import { cursorTable } from "../../shared/testing/cursor-table";

const mockTable = cursorTable();
const mockVkSend = jest.fn<Promise<boolean>, unknown[]>(async () => true);
const mockEdit = jest.fn<Promise<boolean>, unknown[]>(async () => true);
const mockTranscript = jest.fn();
const mockDeliver = jest.fn();
const mockRemember = jest.fn();
jest.mock("../../shared/db", () => ({ db: mockTable.db }));
jest.mock("../../shared/notify", () => ({
  ...jest.requireActual("../../shared/notify"), vkSend: (...a: unknown[]) => mockVkSend(...a), tgEdit: (...a: unknown[]) => mockEdit(...a),
}));
jest.mock("../../shared/buyer-conversation-notice", () => ({ noteAdminReply: jest.fn(async () => true) }));
jest.mock("../../shared/admin", () => ({ ADMIN_IDS: ["111"] }));
jest.mock("../pa-desk-worker", () => ({ paChatTranscript: (...a: unknown[]) => mockTranscript(...a) }));
jest.mock("../pa-ai", () => ({ deliverReply: (...a: unknown[]) => mockDeliver(...a), paAiMode: async () => "on", rememberTurn: jest.fn() }));
jest.mock("../tg-ai", () => ({ rememberTgReply: (...a: unknown[]) => mockRemember(...a) }));

import { handoffButtons, loadHandoff, openHandoff, type Handoff, type HandoffChannel, type HandoffDb } from "../../shared/handoff";
import { OPERATOR_MARK } from "../../shared/pa-desk";
import { registerHandoffActions, tgHandoffs } from "../handoff-tg";
import { noteManagerWrote } from "../manager-on-line";

const db = mockTable.db as unknown as HandoffDb;
const sendMessage = jest.fn<Promise<object>, unknown[]>(async () => ({}));
type Handler = (ctx: unknown) => Promise<unknown>;
const handlers: Array<[RegExp, Handler]> = [];
const bot = { telegram: { sendMessage }, action: (re: RegExp, fn: Handler) => { handlers.push([re, fn]); } } as never;
registerHandoffActions(bot);

/** Нажать кнопку: ответ всплывашкой и что стало с карточкой. */
async function press(data: string, from: { id: number; username?: string } = { id: 111, username: "ivan" }) {
  const ctx = {
    from, match: null as RegExpMatchArray | null, callbackQuery: { data, message: { text: "карточка" } },
    answerCbQuery: jest.fn(async () => true), editMessageText: jest.fn(async () => true), editMessageReplyMarkup: jest.fn(async () => true),
  };
  const [, fn] = handlers.find(([re]) => (ctx.match = data.match(re)))!;
  await fn(ctx);
  return { said: String((ctx.answerCbQuery.mock.calls as unknown[][])[0]?.[0]), ctx };
}
const button = (channel: HandoffChannel, h: Handoff, text: string) =>
  handoffButtons(channel, "5", h).flat().find((b) => b.text.includes(text))!.callback_data!;
const wait = (channel: HandoffChannel, over: object = {}) =>
  openHandoff(db, channel, "5", { question: "где заказ?", who: "Анна", draft: "Уже выкупаем", connId: "c", ...over }, Date.now() - 60_000);

beforeEach(() => {
  jest.clearAllMocks();
  mockTable.table.clear();
  mockTranscript.mockResolvedValue(null);
  mockDeliver.mockResolvedValue({ ok: true, via: "bot" });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("«Отправить» — ответ уходит в свой канал, клиент больше не ждёт", () => {
  it.each<[HandoffChannel, () => unknown[][], unknown[]]>([
    ["tg_bot", () => sendMessage.mock.calls, ["5", "Уже выкупаем"]],
    ["vk_bot", () => mockVkSend.mock.calls, ["5", "Уже выкупаем"]],
    ["tg_pa", () => mockDeliver.mock.calls.map((c) => c.slice(1)), [{ connId: "c", chatId: 5 }, "Уже выкупаем"]],
  ])("%s", async (channel, calls, args) => {
    const h = await wait(channel);
    expect((await press(button(channel, h, "Отправить"))).said).toBe("Отправлено");
    expect(calls()[0]).toEqual(expect.arrayContaining(args));
    expect(await loadHandoff(db, channel, "5")).toBeNull();
  });

  it("клиент дописал — старый ответ не уходит", async () => {
    const old = await wait("vk_bot");
    await wait("vk_bot", { question: "вот код", draft: "Код вижу" });
    expect((await press(button("vk_bot", old, "Отправить"))).said).toContain("ответ устарел");
    expect(mockVkSend).not.toHaveBeenCalled();
  });

  it("не ушло — клиент остаётся ждущим", async () => {
    const h = await wait("tg_bot");
    sendMessage.mockRejectedValueOnce(new Error("bot was blocked"));
    expect((await press(button("tg_bot", h, "Отправить"))).said).toContain("Не ушло");
    expect(await loadHandoff(db, "tg_bot", "5")).not.toBeNull();
  });
});

it("«Сам отвечу» — ИИ не вмешается, следующее напоминание через час, кнопка пропала", async () => {
  const h = await wait("vk_bot");
  const { ctx } = await press(button("vk_bot", h, "Сам отвечу"));
  const now = await loadHandoff(db, "vk_bot", "5");
  expect(now).toMatchObject({ humanOnly: true });
  expect(now!.nextAt).toBeGreaterThan(Date.now() + 59 * 60_000);
  const [text, extra] = ctx.editMessageText.mock.calls[0] as unknown as [string, object];
  expect(text).toContain("Отвечает @ivan");
  expect(JSON.stringify(extra)).toContain("Решено");
  expect(JSON.stringify(extra)).not.toContain("Сам отвечу");
});

it("«Решено» закрывает; второе нажатие и чужой человек — ничего не делают", async () => {
  const h = await wait("tg_pa");
  expect((await press(button("tg_pa", h, "Решено"), { id: 999 })).said).toBe("Только для админов");
  expect(await loadHandoff(db, "tg_pa", "5")).not.toBeNull();
  expect((await press(button("tg_pa", h, "Решено"))).said).toBe("Закрыто");
  expect((await press(button("tg_pa", h, "Решено"))).said).toBe("Клиенту уже ответили");
});

it("кнопка карточки, которая ушла до выкатки, отвечает, а не молчит", async () => {
  expect((await press("paai:send:abc123")).said).toContain("Карточка старая");
});

describe("ответил ли человек", () => {
  const at = Date.parse("2026-12-27T12:00:00Z");
  const h = { at } as Handoff;
  const io = tgHandoffs(bot);

  it("бот TG: менеджер отвечает клиенту бота из @RobloxBank_PA", async () => {
    mockTranscript.mockResolvedValue([{ role: "assistant", text: `${OPERATOR_MARK} сейчас посмотрю`, at: at + 1000 }]);
    expect(await io.tg_bot.look("7", h)).toMatchObject({ answered: "менеджер" });
  });
  it("бот TG: клиент сам написал в поддержку — дальше ждёт там", async () => {
    mockTranscript.mockResolvedValue([{ role: "user", text: "ау", at: at + 1000 }]);
    expect((await io.tg_bot.look("7", h)).answered).toContain("@RobloxBank_PA");
  });
  it("старые реплики и ответы ИИ человеком не считаются", async () => {
    mockTranscript.mockResolvedValue([
      { role: "assistant", text: `${OPERATOR_MARK} было вчера`, at: at - 1000 }, { role: "assistant", text: "Заказ в очереди", at: at + 1000 },
    ]);
    expect(await io.tg_bot.look("7", h)).toEqual({ answered: null, turns: null });
    const pa = await io.tg_pa.look("7", h);
    expect(pa.answered).toBeNull();
    expect(pa.turns).toHaveLength(2);
  });
  it("переписку прочитать не вышло, но бот сам видел менеджера", async () => {
    noteManagerWrote(8);
    expect(await io.tg_pa.look("8", h)).toMatchObject({ answered: "менеджер" });
  });
});
