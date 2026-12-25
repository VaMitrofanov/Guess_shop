/** Чат @RobloxBank_PA: кто берёт сообщение и когда отвечает ИИ. */
const mockAi = jest.fn();
const mockMode = jest.fn();
const mockKey = jest.fn();
const mockPass = jest.fn();
const mockOffer = jest.fn();
const mockTemplate = jest.fn();
const mockHandled = jest.fn();
const mockEcho = jest.fn();

jest.mock("../../shared/db", () => ({ db: {
  user: { findUnique: jest.fn(async () => ({ id: "u1", username: null })), create: jest.fn(), update: jest.fn() },
  wbOrder: { findMany: jest.fn(async () => []) },
} }));
jest.mock("../pa-ai", () => ({
  handleWithAi: (...a: unknown[]) => mockAi(...a), paAiMode: () => mockMode(), handledDuringHandoff: (...a: unknown[]) => mockHandled(...a),
  operatorReplied: jest.fn(), registerPaAiAdmin: jest.fn(), rememberOperatorTurn: jest.fn(), rememberTurn: jest.fn(),
  takeAccountEcho: (...a: unknown[]) => mockEcho(...a),
}));
jest.mock("../pa-key", () => ({ acceptKeyFromSupport: (...a: unknown[]) => mockKey(...a) }));
jest.mock("../pa-gamepass", () => ({ attachPassFromSupport: (...a: unknown[]) => mockPass(...a) }));
jest.mock("../order-contacts-tg", () => ({
  OPERATOR_LINK_RE: /^\/привязать(?:\s+(.+))?$/, offerFromSupport: (...a: unknown[]) => mockOffer(...a), operatorLinkCommand: jest.fn(), registerOrderContactActions: jest.fn(),
}));
jest.mock("../../shared/pa-business-reply", () => ({ paBotRedirectReply: (...a: unknown[]) => mockTemplate(...a) }));
jest.mock("../pa-desk-worker", () => ({ setPaRatingSender: jest.fn(), paChatTranscript: jest.fn(async () => null) }));
jest.mock("../ai-teacher", () => ({ registerAiTeacher: jest.fn() }));
jest.mock("../support-ai-nick", () => ({ registerNickProposals: jest.fn() }));
jest.mock("../pa-group", () => ({ registerPaGroup: jest.fn() }));
jest.mock("../release-notes", () => ({ registerReleaseNotes: jest.fn() }));
jest.mock("../watch-list", () => ({ registerWatchList: jest.fn() }));
jest.mock("../wb-reply", () => ({ registerWbReply: jest.fn() }));
jest.mock("../wb-review-cards", () => ({ registerWbReviewCards: jest.fn() }));
jest.mock("../ai-judge", () => ({ registerAiJudge: jest.fn() }));
jest.mock("../codes-issue-reply", () => ({ registerCodesIssueReply: jest.fn() }));
jest.mock("../wb-morning-digest", () => ({ registerWbMorningDigest: jest.fn() }));
jest.mock("../notice-stats-report", () => ({ registerNoticeStatsReport: jest.fn() }));

import { AI_DEBOUNCE_MS } from "../../shared/support-ai";
import { flushPaQuestions, needsOwnAnswer, registerPaBusiness } from "../pa-business";

const OWNER = 777;
let chat = 1000;
let middleware: (ctx: unknown, next: () => unknown) => Promise<unknown>;
const callApi = jest.fn(async (method: string): Promise<unknown> => (method === "getBusinessConnection" ? { user: { id: OWNER }, is_enabled: true, rights: { can_reply: true } } : {}));

let messageId = 0;
const update = (from: number, over: object) => middleware({ update: { business_message: {
  business_connection_id: "c", message_id: ++messageId, chat: { id: chat }, from: { id: from, first_name: "Анна" }, ...over,
} } }, () => undefined);
const buyer = (text: string, over: object = {}) => update(chat, { text, ...over });
const account = (text: string, over: object = {}) => update(OWNER, { text, ...over });
/** Дать обработчикам дойти до ожидания серии. */
const settle = () => jest.advanceTimersByTimeAsync(1);
const pause = (ms = AI_DEBOUNCE_MS) => jest.advanceTimersByTimeAsync(ms);
const asked = (n = 0) => (mockAi.mock.calls[n][1] as Array<{ text: string }>).map((q) => q.text);

beforeAll(() => {
  registerPaBusiness({ use: (fn: typeof middleware) => { middleware = fn; }, action: jest.fn(), telegram: { callApi } } as never);
});
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  chat++;
  mockAi.mockResolvedValue(true);
  mockMode.mockResolvedValue("on");
  mockKey.mockResolvedValue(null);
  mockPass.mockResolvedValue(false);
  mockOffer.mockResolvedValue(false);
  mockTemplate.mockReturnValue(null);
  mockEcho.mockReturnValue(false);
});
afterEach(() => jest.useRealTimers());

it("три сообщения подряд — один ответ на все", async () => {
  for (const t of ["здравствуйте", "у меня проблема", "робуксы не пришли"]) { await buyer(t); await pause(5_000); }
  expect(mockAi).not.toHaveBeenCalled();
  await pause();
  expect(mockAi).toHaveBeenCalledTimes(1);
  expect(asked()).toEqual(["здравствуйте", "у меня проблема", "робуксы не пришли"]);
});

it("пока ИИ думает, бот свободен; дописанное получает свой ответ после", async () => {
  let done = () => {};
  mockAi.mockImplementationOnce(() => new Promise<boolean>((r) => { done = () => r(true); }));
  await buyer("как сделать пасс?");
  await pause();
  // Обработчик вернулся сразу — ответа ИИ он не ждёт.
  await buyer("и какую цену?");
  await pause();
  expect(mockAi).toHaveBeenCalledTimes(1);
  done();
  await pause();
  expect(mockAi).toHaveBeenCalledTimes(2);
  expect(asked(1)).toEqual(["и какую цену?"]);
});

describe("менеджер в чате", () => {
  it("ответил, пока ИИ ждал конца серии, — ИИ молчит, и ещё десять минут тоже", async () => {
    await buyer("где заказ?");
    await settle();
    await account("Сейчас посмотрю");
    await pause();
    await buyer("жду");
    await pause();
    expect(mockAi).not.toHaveBeenCalled();
    await pause(10 * 60_000);
    await buyer("ну что там?");
    await pause();
    expect(asked()).toEqual(["ну что там?"]);
  });

  it.each([
    ["автоответ Telegram", { is_from_offline: true }, false],
    ["закреп", { pinned_message: {}, text: undefined }, false],
    ["ответ ИИ, ушедший от аккаунта", {}, true],
    ["ответ самого бота", { sender_business_bot: { id: 1 } }, false],
  ])("%s — не менеджер", async (_name, over, echo) => {
    mockEcho.mockReturnValue(echo);
    await buyer("где заказ?");
    await settle();
    await account("Мы ответим позже", over);
    await pause();
    expect(asked()).toEqual(["где заказ?"]);
  });
});

describe("ключ Roblox", () => {
  it("разобрали — ИИ про него и про вступление к нему не отвечает", async () => {
    await buyer("вот мой ключ");
    await settle();
    mockKey.mockResolvedValueOnce("Ключ сработал");
    await buyer("ключ…");
    await pause();
    expect(mockAi).not.toHaveBeenCalled();
    expect(mockHandled).toHaveBeenCalledTimes(1);
  });
  it("вопрос перед ключом ответа ждёт", async () => {
    await buyer("а сколько стоит 500 робуксов?");
    await settle();
    mockKey.mockResolvedValueOnce("Ключ сработал");
    await buyer("ключ…");
    await pause();
    expect(asked()).toEqual(["а сколько стоит 500 робуксов?"]);
  });
});

it("что ответа ждёт, а что лишь вступление", () => {
  for (const t of ["вот ссылка", "мой ник", "готово", "Держите ключ", "спасибо!"]) expect(needsOwnAnswer(t)).toBe(false);
  for (const t of ["где робуксы?", "ник не тот", "ключ не создаётся", "вот так и не пришли робуксы"]) expect(needsOwnAnswer(t)).toBe(true);
});

describe("без ИИ", () => {
  it("ИИ не ответил — шаблон «где заказ»", async () => {
    mockAi.mockResolvedValue(false);
    mockTemplate.mockReturnValue("Заказ в очереди");
    await buyer("где мой заказ?");
    await pause();
    expect(callApi.mock.calls.filter(([method]) => method === "sendMessage")).toEqual([["sendMessage", expect.objectContaining({ chat_id: chat, text: "Заказ в очереди" })]]);
  });
  it("выключен — шаблон сразу, модель не зовём", async () => {
    mockMode.mockResolvedValue("off");
    mockTemplate.mockReturnValue("Заказ в очереди");
    await buyer("где мой заказ?");
    await settle();
    expect(callApi).toHaveBeenCalledWith("sendMessage", expect.anything());
    await pause();
    expect(mockAi).not.toHaveBeenCalled();
  });
});

it("бота останавливают — ждущим отвечаем сразу", async () => {
  await buyer("где заказ?");
  await settle();
  await flushPaQuestions();
  expect(asked()).toEqual(["где заказ?"]);
  await pause();
  expect(mockAi).toHaveBeenCalledTimes(1);
});

it("PA_BUSINESS_REPLY=off — молчим", async () => {
  process.env.PA_BUSINESS_REPLY = "off";
  try {
    await buyer("где заказ?");
    await pause();
    expect(mockAi).not.toHaveBeenCalled();
    expect(mockKey).not.toHaveBeenCalled();
  } finally {
    delete process.env.PA_BUSINESS_REPLY;
  }
});
