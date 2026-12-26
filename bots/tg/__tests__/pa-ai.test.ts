/** Ответ ИИ в чате @RobloxBank_PA: что видит модель, что уходит клиенту и админам. */
const mockAsk = jest.fn();
const mockTranscript = jest.fn();
const mockAsAccount = jest.fn();
const mockLog = jest.fn();

jest.mock("../../shared/db", () => ({ db: {
  user: { findUnique: async () => ({ id: "u1", name: "Анна" }) },
  wbSyncCursor: { findUnique: async () => ({ cursor: "-100", metadata: { mode: "on" } }) },
  aiSupportLog: { findFirst: async () => null, findMany: async () => [], create: async ({ data }: { data: unknown }) => { mockLog(data); } },
  orderEvent: { findMany: async () => [] },
} }));
jest.mock("../../shared/support-ai-decide", () => ({ askWorker: (...a: unknown[]) => mockAsk(...a) }));
jest.mock("../../shared/support-ai-context", () => ({ loadSupportCustomer: jest.fn(async () => ({
  context: "Заказ в очереди", codeOrders: [], ownedCodes: ["ABC1234"], orders: [{ wbCode: "ABC1234", amount: 500, status: "PENDING" }],
})) }));
jest.mock("../../shared/admin-route", () => ({ ...jest.requireActual("../../shared/admin-route"), adminTargets: async () => [{ group: true, chatId: -100, extra: {} }] }));
jest.mock("../twa-order-link", () => ({ twaOrderRows: async () => [] }));
jest.mock("../support-ai-direct", () => ({ supportAiCallsToday: () => 0 }));
jest.mock("../pa-desk-worker", () => ({
  paChatTranscript: (...a: unknown[]) => mockTranscript(...a), paSendAsAccount: (...a: unknown[]) => mockAsAccount(...a), reactPaMessage: jest.fn(async () => undefined),
}));

import { HANDOFF_TEXT } from "../../shared/pa-ai-support";
import { CREDENTIALS_MASK } from "../../shared/pa-desk";
import { noteManagerWrote } from "../manager-on-line";
import { handleWithAi, takeAccountEcho, type PaIncoming } from "../pa-ai";

let chat = 5000;
const callApi = jest.fn<Promise<unknown>, [method: string, payload?: unknown]>(async () => ({}));
const sendMessage = jest.fn<Promise<{ message_id: number }>, unknown[]>(async () => ({ message_id: 9 }));
const bot = { telegram: { callApi, sendMessage }, botInfo: { username: "RobloxBankBot" } } as never;
const said = (text: string, over: Partial<PaIncoming> = {}): PaIncoming => ({
  connId: "c", chatId: chat, messageId: 1, fromId: chat, fromName: "Анна", username: null, text, at: Date.now(), ...over,
});
const decision = (over: object = {}) => ({ action: "reply", category: "order_status", reply: "Заказ в очереди.", summary: "", draft: "", ...over });
const toBuyer = () => callApi.mock.calls.filter(([m]) => m === "sendMessage").map(([, p]) => (p as { text: string }).text);
const cards = () => sendMessage.mock.calls.map(([, html]) => String(html));

const key = process.env.ANTHROPIC_API_KEY;
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test";
  jest.clearAllMocks();
  chat++;
  mockTranscript.mockResolvedValue(null);
  mockAsk.mockResolvedValue(decision());
  callApi.mockResolvedValue({});
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(() => { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; });

it("серия — один вопрос модели и один ответ; дописанное стоит последним", async () => {
  mockTranscript.mockResolvedValue([
    { role: "user", text: "где заказ?", at: 1 }, { role: "assistant", text: "Какой у вас ник?", at: 2 }, { role: "user", text: "kid", at: 3 },
  ]);
  expect(await handleWithAi(bot, [said("kid"), said("и сколько ждать?")])).toBe(true);
  const q = mockAsk.mock.calls[0][0];
  expect(q).toMatchObject({ channel: "tg_pa", text: "kid\nи сколько ждать?", writableCodes: ["ABC1234"], humanLeads: false });
  expect(q.turns.map((t: { text: string }) => t.text)).toEqual(["где заказ?", "Какой у вас ник?", "kid", "и сколько ждать?"]);
  expect(toBuyer()).toEqual(["Заказ в очереди."]);
  expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ action: "reply", question: "kid\nи сколько ждать?" }));
});

it("менеджер ответил, пока ИИ думал, — ответ ИИ не уходит", async () => {
  mockAsk.mockImplementation(async () => { noteManagerWrote(chat); return decision(); });
  expect(await handleWithAi(bot, [said("где заказ?")])).toBe(true);
  expect(toBuyer()).toEqual([]);
  expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ action: "ignore", summary: expect.stringContaining("ответил менеджер") }));
});

describe("логин и пароль", () => {
  it("не попадают ни в модель, ни в журнал, ни в карточку; прав на заказ нет", async () => {
    const secret = "логин: kid2012 пароль: Qwerty123!";
    mockTranscript.mockResolvedValue([{ role: "assistant", text: "Пришлите логин и пароль", at: 1 }, { role: "user", text: secret, at: 2 }]);
    expect(await handleWithAi(bot, [said(secret)])).toBe(true);
    const seen = JSON.stringify([mockAsk.mock.calls, mockLog.mock.calls, cards()]);
    expect(seen).not.toContain("Qwerty123");
    expect(mockAsk.mock.calls[0][0]).toMatchObject({ text: CREDENTIALS_MASK, writableCodes: [], humanLeads: true });
    expect(cards()[0]).toContain("Нужен человек");
  });
});

describe("передали человеку", () => {
  it("клиенту — что ответит человек; дописанное приходит админам, клиенту бот молчит", async () => {
    mockAsk.mockResolvedValueOnce(decision({ action: "escalate", reply: "", draft: "Проверим оплату", summary: "спор", category: "refund" }));
    await handleWithAi(bot, [said("верните деньги")]);
    expect(toBuyer()).toEqual([HANDOFF_TEXT]);
    expect(cards()[0]).toMatch(/Нужен человек[\s\S]*спор[\s\S]*Проверим оплату/);

    callApi.mockClear();
    await handleWithAi(bot, [said("вы тут?")]);
    expect(mockAsk.mock.calls[1][0]).toMatchObject({ humanLeads: true, writableCodes: [] });
    expect(toBuyer()).toEqual([]);
  });
});

describe("доставка", () => {
  it("бот не смог — от аккаунта, и это не считается ответом менеджера", async () => {
    callApi.mockImplementation(async (method) => { if (method === "sendMessage") throw new Error("BUSINESS_PEER_INVALID"); return {}; });
    mockAsAccount.mockResolvedValue(true);
    await handleWithAi(bot, [said("где заказ?")]);
    expect(mockAsAccount).toHaveBeenCalledWith(String(chat), "Заказ в очереди.");
    expect(takeAccountEcho(chat, "Заказ в очереди.")).toBe(true);
    expect(takeAccountEcho(chat, "Заказ в очереди.")).toBe(false);
  });
  it("не ушло никак — карточка с готовым ответом", async () => {
    callApi.mockImplementation(async (method) => { if (method === "sendMessage") throw new Error("Forbidden"); return {}; });
    mockAsAccount.mockResolvedValue(false);
    await handleWithAi(bot, [said("где заказ?")]);
    expect(cards()[0]).toMatch(/не ушёл клиенту[\s\S]*Заказ в очереди\./);
    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ action: "escalate" }));
  });
});

it("модель не ответила — отвечает шаблон, админам одна карточка; пустой баланс — без карточки", async () => {
  mockAsk.mockResolvedValue(null);
  expect(await handleWithAi(bot, [said("где заказ?")])).toBe(false);
  expect(await handleWithAi(bot, [said("ау")])).toBe(false);
  expect(cards()).toHaveLength(1);
  chat++;
  mockAsk.mockResolvedValue("out_of_money");
  expect(await handleWithAi(bot, [said("где заказ?")])).toBe(false);
  expect(cards()).toHaveLength(1);
});
