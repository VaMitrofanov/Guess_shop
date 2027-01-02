/** Человек молчит 20 минут: закрыть, ответить самим или напомнить. */
import { cursorTable } from "../testing/cursor-table";

const mockTable = cursorTable();
const mockAsk = jest.fn();
const mockSend = jest.fn();
const mockDelete = jest.fn<Promise<void>, unknown[]>(async () => undefined);
const mockLog = jest.fn<Promise<void>, unknown[]>(async () => undefined);
jest.mock("../db", () => ({ db: { ...mockTable.db, user: { findUnique: async () => ({ id: "u1", name: "Анна" }) } } }));
jest.mock("../notify", () => ({
  ...jest.requireActual("../notify"),
  tgSend: (...a: unknown[]) => mockSend(...a), tgDelete: (...a: unknown[]) => mockDelete(...a), tgEdit: jest.fn(async () => true),
}));
jest.mock("../admin-route", () => ({ ...jest.requireActual("../admin-route"), adminTargetsForNotice: async () => [{ key: "-100#1", chatId: "-100", extra: { message_thread_id: 1 }, group: true }] }));
jest.mock("../order-thread", () => ({ orderThreadRoots: async () => null }));
jest.mock("../buyer-conversation-notice", () => ({ noteAdminReply: jest.fn(async () => true) }));
jest.mock("../support-ai-decide", () => ({ askWorker: (...a: unknown[]) => mockAsk(...a) }));
jest.mock("../support-ai-context", () => ({ loadSupportCustomer: async () => ({ context: "Заказ в очереди", codeOrders: [], ownedCodes: ["ABC1234"], orders: [] }) }));
jest.mock("../support-ai-log", () => ({ ...jest.requireActual("../support-ai-log"), aiLogRecord: (...a: unknown[]) => mockLog(...a), recallTurns: async () => [{ role: "assistant", text: "Какой у вас ник?" }] }));

import { closeHandoff, loadHandoff, openHandoff, type Handoff, type HandoffDb } from "../handoff";
import { SILENCE_NOTE, sweepHandoffs, type HandoffIo } from "../handoff-sweep";

const db = mockTable.db as unknown as HandoffDb;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY_TIME = Date.parse("2026-12-27T12:00:00Z"); // 15:00 МСК
const NIGHT = Date.parse("2026-12-27T22:00:00Z"); // 01:00 МСК
const decision = (over: object = {}) => ({ action: "reply", category: "order_status", reply: "Заказ в очереди.", summary: "", draft: "", ...over });
const io = () => ({
  aiOn: jest.fn(async () => true),
  look: jest.fn<ReturnType<HandoffIo["look"]>, [string, Handoff]>(async () => ({ answered: null, turns: null })),
  send: jest.fn(async () => true),
  photo: jest.fn(async () => ({ data: "x", mediaType: "image/png" as const })),
});
const wait = (over: object = {}, at = DAY_TIME) => openHandoff(db, "vk_bot", "5", { question: "где мой заказ?", who: "Анна", topic: "статус заказа", code: "ABC1234", ...over }, at);
const now = () => loadHandoff(db, "vk_bot", "5");
const cards = () => mockSend.mock.calls.map(([, text]) => String(text));

let messageId = 0;
beforeEach(() => {
  jest.clearAllMocks();
  mockTable.table.clear();
  mockAsk.mockResolvedValue(decision());
  mockSend.mockImplementation(async () => ({ ok: true, result: { message_id: ++messageId } }));
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

it("двадцати минут ещё нет — никого не трогаем", async () => {
  await wait();
  const c = io();
  expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 19 * MIN)).toBeNull();
  expect(c.look).not.toHaveBeenCalled();
});

it("человек уже ответил — закрываем и молчим", async () => {
  await wait();
  const c = io();
  c.look.mockResolvedValue({ answered: "менеджер", turns: null });
  expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("ответил человек 1");
  expect(mockAsk).not.toHaveBeenCalled();
  expect(await now()).toBeNull();
});

describe("отвечает ИИ", () => {
  it("по свежей переписке, один раз; ответ — клиенту и в журнал", async () => {
    await wait({ photo: "file1" });
    const c = io();
    c.look.mockResolvedValue({ answered: null, turns: [{ role: "user", text: "где мой заказ?" }, { role: "assistant", text: "Вопрос передали." }] });
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("ответил ИИ 1");
    expect(mockAsk.mock.calls[0][0]).toMatchObject({ channel: "vk_bot", text: "где мой заказ?", notes: [SILENCE_NOTE], writableCodes: ["ABC1234"], image: { data: "x" } });
    expect(mockAsk.mock.calls[0][0].turns.map((t: { text: string }) => t.text)).toEqual(["Вопрос передали.", "где мой заказ?"]);
    expect(c.send).toHaveBeenCalledWith("5", expect.anything(), "Заказ в очереди.");
    expect(mockLog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ channel: "vk_bot", peerKey: "vk:5", action: "reply", summary: "Человек молчал 20 мин — ответил ИИ" }));
    expect(cards()).toEqual([]);
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 40 * MIN)).toBeNull();
    expect(c.send).toHaveBeenCalledTimes(1);
  });

  it("переписку не видно — берёт разговор из журнала", async () => {
    await wait();
    await sweepHandoffs("vk_bot", io(), DAY_TIME + 20 * MIN);
    expect(mockAsk.mock.calls[0][0].turns.map((t: { text: string }) => t.text)).toEqual(["Какой у вас ник?", "где мой заказ?"]);
  });

  it("пока думал, ответил человек — ответ ИИ не уходит", async () => {
    await wait();
    const c = io();
    mockAsk.mockImplementation(async () => { await closeHandoff(db, "vk_bot", "5", { by: "менеджер" }); return decision(); });
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBeNull();
    expect(c.send).not.toHaveBeenCalled();
  });

  it("пока думал, клиент дописал — ответит через минуту уже на всё", async () => {
    await wait();
    const c = io();
    mockAsk.mockImplementationOnce(async () => { await wait({ question: "вот мой ник" }, DAY_TIME + 20 * MIN + 5_000); return decision(); });
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBeNull();
    expect(c.send).not.toHaveBeenCalled();
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 21 * MIN)).toBe("ответил ИИ 1");
    expect(mockAsk.mock.calls[1][0].text).toBe("где мой заказ?\nвот мой ник");
  });

  it("отвечать не на что — закрываем молча", async () => {
    await wait({ question: "спасибо, жду" });
    const c = io();
    mockAsk.mockResolvedValue(decision({ action: "ignore", reply: "" }));
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("ответил ИИ 1");
    expect(c.send).not.toHaveBeenCalled();
    expect(await now()).toBeNull();
    // Ответа не было — на настоящий вопрос после этого ИИ ещё вправе ответить.
    await wait({ question: "а когда купите?" }, DAY_TIME + HOUR);
    expect((await now())?.humanOnly).toBe(false);
  });
});

describe("напоминаем людям", () => {
  it("ИИ не смог — карточка с его черновиком; следующая через час заменяет её", async () => {
    await wait();
    const c = io();
    mockAsk.mockResolvedValue(decision({ action: "escalate", reply: "", draft: "Проверим оплату", category: "refund" }));
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("напомнили 1");
    expect(cards()[0]).toMatch(/клиент ждёт ответа · ВК[\s\S]*ABC1234[\s\S]*где мой заказ\?[\s\S]*Проверим оплату/);
    expect(JSON.stringify(mockSend.mock.calls[0][2])).toMatch(/hoff:send:vk_bot:5:\w+.*hoff:ok:vk_bot:5/);

    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 59 * MIN)).toBeNull();
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + HOUR)).toBe("напомнили 1");
    expect(mockDelete).toHaveBeenCalledWith("-100", messageId - 1);
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect((await now())?.nextAt).toBe(DAY_TIME + 3 * HOUR);
  });

  it.each([
    ["решать должен человек", { humanOnly: true }, true],
    ["ИИ в канале выключен", {}, false],
  ])("%s — ИИ не спрашиваем", async (_name, over, aiOn) => {
    await wait(over);
    const c = io();
    c.aiOn.mockResolvedValue(aiOn);
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("напомнили 1");
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it.each([["модель не ответила", null], ["баланс пуст", "out_of_money"]])("%s — тоже напоминаем", async (_name, answer) => {
    await wait();
    mockAsk.mockResolvedValue(answer);
    expect(await sweepHandoffs("vk_bot", io(), DAY_TIME + 20 * MIN)).toBe("напомнили 1");
  });

  it("ответ до клиента не дошёл — он лежит в карточке черновиком", async () => {
    await wait();
    const c = io();
    c.send.mockRejectedValue(new Error("901"));
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBe("напомнили 1");
    expect(cards()[0]).toContain("Заказ в очереди.");
  });

  it("Telegram не принял карточку — не долбим его каждую минуту", async () => {
    await wait({ humanOnly: true });
    mockSend.mockResolvedValue({});
    await sweepHandoffs("vk_bot", io(), DAY_TIME + 20 * MIN);
    await sweepHandoffs("vk_bot", io(), DAY_TIME + 21 * MIN);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("после трёх суток напоминаний больше нет", async () => {
    await wait({ humanOnly: true });
    for (const h of [1 / 3, 1, 3, 24, 48, 72]) await sweepHandoffs("vk_bot", io(), DAY_TIME + h * HOUR);
    mockSend.mockClear();
    expect(await sweepHandoffs("vk_bot", io(), DAY_TIME + 6 * 24 * HOUR)).toBeNull();
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("переписку прочитать не вышло", () => {
  it("ждём: человек мог уже ответить; через десять минут напоминаем, но сами не пишем", async () => {
    await wait();
    const c = io();
    c.look.mockRejectedValue(new Error("timeout"));
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 20 * MIN)).toBeNull();
    expect(await sweepHandoffs("vk_bot", c, DAY_TIME + 31 * MIN)).toBe("напомнили 1");
    expect(mockAsk).not.toHaveBeenCalled();
  });
});

describe("ночью", () => {
  it("на свежий вопрос ИИ отвечает", async () => {
    await wait({}, NIGHT);
    expect(await sweepHandoffs("vk_bot", io(), NIGHT + 20 * MIN)).toBe("ответил ИИ 1");
  });
  it("людей не будим: напоминание в девять утра", async () => {
    await wait({ humanOnly: true }, NIGHT);
    expect(await sweepHandoffs("vk_bot", io(), NIGHT + 20 * MIN)).toBeNull();
    expect((await now())?.nextAt).toBe(Date.parse("2026-12-28T06:00:00Z"));
    expect(await sweepHandoffs("vk_bot", io(), Date.parse("2026-12-28T06:00:00Z"))).toBe("напомнили 1");
  });
  it("бот лежал, вопросу два часа — ИИ ответит утром, а не в три ночи", async () => {
    await wait({}, NIGHT);
    const c = io();
    expect(await sweepHandoffs("vk_bot", c, NIGHT + 2 * HOUR)).toBeNull();
    expect(await sweepHandoffs("vk_bot", c, Date.parse("2026-12-28T06:00:00Z"))).toBe("ответил ИИ 1");
  });
});
