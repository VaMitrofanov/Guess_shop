/**
 * Общий отправитель уведов (`admin-notice.ts`): тема и звук — по смыслу, ответ —
 * на карточку заказа в той же теме, под текстом — «Открыть в TWA». Маршрут здесь
 * настоящий, подменены только Telegram и база.
 */
const send = jest.fn();
jest.mock("../notify", () => ({ ...jest.requireActual("../notify"), tgSend: (...args: unknown[]) => send(...args) }));

import { sendAdminNotice } from "../admin-notice";
import { registerAdminRouteDb, resetAdminRouteCache } from "../admin-route";

const TOPICS = { action: 10, feed: 11, direct: 12, reviews: 13, system: 15 };
const FEED = "-1001#11";
const ACTION = "-1001#10";

const base = (over: { chatId?: string | null; off?: string[]; dmIds?: string[]; dbsCards?: Record<string, number> | null; card?: Record<string, number> | null } = {}) => ({
  wbSyncCursor: { findUnique: async () => ({
    cursor: over.chatId === undefined ? "-1001" : over.chatId,
    metadata: { topics: TOPICS, adminRouteOff: over.off ?? [], dmIds: over.dmIds ?? [] },
  }) },
  wbMarketplaceOrder: { findFirst: jest.fn(async () => (over.dbsCards ? { wbOrderId: "5674129925", adminCardMessages: over.dbsCards } : null)) },
  orderEvent: { findFirst: jest.fn(async () => (over.card ? { payload: over.card } : null)) },
});
const use = (db: unknown) => { registerAdminRouteDb(db); resetAdminRouteCache(); };

const env = { ids: process.env.ADMIN_IDS, quiet: process.env.ADMIN_QUIET_HOURS };
beforeEach(() => {
  process.env.ADMIN_IDS = "111,222";
  process.env.ADMIN_QUIET_HOURS = "off";
  send.mockReset().mockResolvedValue({ ok: true, result: { message_id: 1 } });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  use(base());
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => { process.env.ADMIN_IDS = env.ids; process.env.ADMIN_QUIET_HOURS = env.quiet; registerAdminRouteDb(null); });

describe("sendAdminNotice", () => {
  it("нужен человек — в «Сделать» со звуком и с кнопкой заказа", async () => {
    await expect(sendAdminNotice({ marker: "action", zone: "ВЫКУП", title: "ключ не сработал" }, { code: "VTJV24S" })).resolves.toBe(1);
    const [chat, text, extra] = send.mock.calls[0];
    expect(chat).toBe("-1001");
    expect(text).toBe("🟠 <b>ВЫКУП · ключ не сработал</b>");
    expect(extra).toEqual({
      parse_mode: "HTML",
      message_thread_id: 10,
      reply_markup: { inline_keyboard: [[{ text: "📱 Открыть в TWA", url: "https://t.me/RobloxBankBot?startapp=VTJV24S", style: "primary" }]] },
    });
  });

  it("делать нечего — тихо в «Ленту»; без кода кнопок нет", async () => {
    await sendAdminNotice({ marker: "progress", zone: "ВЫКУП", title: "пассы созданы" });
    expect(send.mock.calls[0][2]).toEqual({ parse_mode: "HTML", message_thread_id: 11, disable_notification: true });
  });

  it("свои кнопки — над «Открыть в TWA»", async () => {
    await sendAdminNotice({ marker: "action", zone: "ВЫКУП", title: "т" }, { code: "VTJV24S", rows: [[{ text: "📋 555", copy_text: { text: "555" } }]] });
    expect(send.mock.calls[0][2].reply_markup.inline_keyboard.map((row: { text: string }[]) => row[0].text)).toEqual(["📋 555", "📱 Открыть в TWA"]);
  });

  it("отвечает на карточку заказа — ту, что в той же теме", async () => {
    use(base({ dbsCards: { [FEED]: 700 }, card: { [ACTION]: 800 } }));
    await sendAdminNotice({ marker: "action", zone: "DBS", title: "т" }, { code: "VTJV24S" });
    await sendAdminNotice({ marker: "done", zone: "DBS", title: "т" }, { code: "VTJV24S" });
    expect(send.mock.calls.map((c) => c[2].reply_to_message_id)).toEqual([800, 700]);
    expect(send.mock.calls[0][2].allow_sending_without_reply).toBe(true);
  });

  it("тему и звук можно задать явно", async () => {
    await sendAdminNotice({ marker: "waiting", zone: "САЙТ", title: "т" }, { topic: "direct", loud: true });
    expect(send.mock.calls[0][2]).toEqual({ parse_mode: "HTML", message_thread_id: 12 });
  });

  it("беседа не настроена — каждому админу в личку", async () => {
    use(base({ chatId: null }));
    await expect(sendAdminNotice({ marker: "urgent", zone: "СИСТЕМА", title: "т" })).resolves.toBe(2);
    expect(send.mock.calls.map((c) => c[0])).toEqual(["111", "222"]);
  });

  it("тема выключена — не шлём и не падаем", async () => {
    use(base({ off: ["feed"] }));
    await expect(sendAdminNotice({ marker: "done", zone: "WB", title: "т" })).resolves.toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("один получатель отказал или бросил — остальные получают, счёт честный", async () => {
    use(base({ chatId: null }));
    send.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ ok: true });
    await expect(sendAdminNotice({ marker: "action", zone: "WB", title: "т" })).resolves.toBe(1);
    send.mockReset().mockResolvedValue({ ok: false, description: "Forbidden" });
    await expect(sendAdminNotice({ marker: "action", zone: "WB", title: "т" })).resolves.toBe(0);
  });

  it("база лежит — увед всё равно уходит, просто без ветки", async () => {
    const db = base();
    db.wbMarketplaceOrder.findFirst.mockRejectedValue(new Error("down"));
    db.orderEvent.findFirst.mockRejectedValue(new Error("down"));
    use(db);
    await expect(sendAdminNotice({ marker: "action", zone: "WB", title: "т" }, { code: "VTJV24S" })).resolves.toBe(1);
    expect(send.mock.calls[0][2].reply_to_message_id).toBeUndefined();
  });
});
