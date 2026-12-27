/** Пасс в поддержку: клиенту ответили — строка в сводке; не ответили — увед «решите сами». */
const mockAttach = jest.fn();
const mockNotice = jest.fn<Promise<number>, unknown[]>(async () => 1);
const mockDigest = jest.fn<Promise<void>, unknown[]>(async () => undefined);

jest.mock("../../shared/db", () => ({ db: {
  user: { findUnique: async () => ({ id: "u1" }) },
  wbOrder: { findMany: async () => [{ id: "o1" }] },
  orderContact: { findMany: async () => [] },
} }));
jest.mock("../../shared/wb-chat-gamepass", () => ({
  ...jest.requireActual("../../shared/wb-chat-gamepass"),
  attachGamepassFromSupport: (...a: unknown[]) => mockAttach(...a),
  loadSplitParts: async () => [],
}));
jest.mock("../../shared/admin-notice", () => ({ sendAdminNotice: (...a: unknown[]) => mockNotice(...a) }));
jest.mock("../../shared/admin-digest", () => ({ queueAdminDigest: (...a: unknown[]) => mockDigest(...a) }));
jest.mock("../pa-desk-worker", () => ({ pinPaOrdersNow: jest.fn(async () => undefined) }));

import type { NoticeArgs } from "../../shared/admin-notice";
import { noticeText, telegramHtmlErrors } from "../../shared/testing/notice";
import { attachPassFromSupport } from "../pa-gamepass";

const order = { id: "o1", wbCode: "ZZF7T5B", amount: 1000 };
const api = jest.fn<Promise<object>, unknown[]>(async () => ({}));
const LINK = "https://www.roblox.com/game-pass/1907029789/x";
const say = (text = LINK) => attachPassFromSupport(api, { connId: "c", chatId: 1, messageId: 2, fromId: 3, fromName: "Аня <3", text });
const rejected = (toBuyer: boolean) => ({ kind: "rejected", order, gamepassId: "1907029789", reason: "чужой пасс <x>", prices: [1429], toBuyer });
const notice = () => mockNotice.mock.calls[0] as unknown as NoticeArgs;

beforeEach(() => { jest.clearAllMocks(); jest.spyOn(console, "log").mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

it("причину сказали клиенту — человеку делать нечего", async () => {
  mockAttach.mockResolvedValue(rejected(true));
  expect(await say()).toBe(true);
  expect(api).toHaveBeenCalledWith("sendMessage", expect.anything());
  expect(mockNotice).not.toHaveBeenCalled();
  expect(mockDigest.mock.calls[0][1]).toContain("<code>ZZF7T5B</code> · пасс из поддержки не подошёл");
});

it("заказ больше 1500 — клиенту называем все нужные пассы", async () => {
  mockAttach.mockResolvedValue({ ...rejected(true), order: { ...order, amount: 2000 }, prices: [2143, 715] });
  expect(await say()).toBe(true);
  const sent = api.mock.calls.find((call) => call[0] === "sendMessage")![1] as { text: string };
  expect(sent.text).toContain("Нужны два геймпасса: за <b>2143 R$</b> и за <b>715 R$</b>, выставленные на продажу");
});

it("клиенту не сказали — увед с заказом, клиентом, пассом и кнопкой TWA", async () => {
  mockAttach.mockResolvedValue(rejected(false));
  expect(await say()).toBe(false);
  expect(api).not.toHaveBeenCalledWith("sendMessage", expect.anything());
  expect(noticeText(notice())).toBe([
    "🟠 <b>ПОДДЕРЖКА · пасс из поддержки — решите сами</b>",
    "<code>ZZF7T5B</code> · <b>1 000 R$</b> · Аня &lt;3",
    '🎫 <a href="https://www.roblox.com/game-pass/1907029789">1907029789</a> — чужой пасс &lt;x&gt;',
    "Клиенту не отвечали",
  ].join("\n"));
  expect(notice()[1]).toMatchObject({ code: "ZZF7T5B" });
});

it("подходит к нескольким заказам — выбирает человек", async () => {
  mockAttach.mockResolvedValue({ kind: "skipped", why: "ambiguous" });
  expect(await say()).toBe(false);
  expect(noticeText(notice())).toContain("у клиента несколько заказов на этот номинал, выберите какой");
  expect(telegramHtmlErrors(noticeText(notice()))).toEqual([]);
});

it("Roblox молчит или пасс не наш — без уведа, ответит обычная поддержка", async () => {
  mockAttach.mockResolvedValue({ kind: "skipped", why: "roblox_down" });
  expect(await say()).toBe(false);
  expect(mockNotice).not.toHaveBeenCalled();
  expect(mockDigest).not.toHaveBeenCalled();
});

describe("несколько пассов сразу", () => {
  const two = `${LINK} https://www.roblox.com/game-pass/1907029790/y`;

  it("спорный пасс решает человек, остальное клиенту сказали", async () => {
    mockAttach.mockResolvedValueOnce(rejected(false)).mockResolvedValueOnce(rejected(true));
    await say(two);
    expect(mockNotice).toHaveBeenCalledTimes(1);
    expect(noticeText(notice()).match(/🎫/g)).toHaveLength(1);
  });

  it("заказ собран — о нём скажет карточка выкупа, второй увед не нужен", async () => {
    mockAttach.mockResolvedValue({ kind: "attached", order, gamepassId: "1907029789", price: 1429, nick: "anna" });
    expect(await say(two)).toBe(true);
    expect(mockNotice).not.toHaveBeenCalled();
    expect(mockDigest).not.toHaveBeenCalled();
  });
});
