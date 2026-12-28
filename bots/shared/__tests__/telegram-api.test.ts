import { telegramCall, telegramDelivers } from "../telegram-api";
import { vkScreenKeyboard } from "../client-screen";
import { payByQrScreen } from "../flows/direct-pay";
import { vkSend, vkSendPhoto } from "../notify";

let fetchMock: jest.SpyInstance;
beforeEach(() => {
  fetchMock = jest.spyOn(global, "fetch");
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  process.env.TG_TOKEN = "1:t";
});
afterEach(() => { delete process.env.VALIDATOR_SOURCE_URL; delete process.env.VALIDATOR_KEY; jest.restoreAllMocks(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sent = (n = 0) => ({ url: String(fetchMock.mock.calls[n][0]), body: JSON.parse(fetchMock.mock.calls[n][1].body), headers: fetchMock.mock.calls[n][1].headers });

describe("Bot API", () => {
  it("мост есть — через него, с ключом и без токена бота; нет — напрямую", async () => {
    fetchMock.mockImplementation(async () => json({ ok: true, result: { message_id: 5 } }));
    await telegramCall("sendMessage", { chat_id: 1, text: "<b>а</b>" });
    expect(sent()).toMatchObject({ url: "https://api.telegram.org/bot1:t/sendMessage", body: { chat_id: 1, text: "<b>а</b>", parse_mode: "HTML" } });

    process.env.VALIDATOR_SOURCE_URL = "http://bridge/";
    process.env.VALIDATOR_KEY = "k";
    await telegramCall("getChat", { chat_id: 1 });
    expect(sent(1)).toEqual({ url: "http://bridge/tg-proxy", body: { method: "getChat", chat_id: 1 }, headers: { "Content-Type": "application/json", "x-validator-key": "k" } });
  });

  it("«чат не найден» мост отдаёт с ok:true — это не доставка", async () => {
    process.env.VALIDATOR_SOURCE_URL = "http://bridge";
    fetchMock.mockResolvedValueOnce(json({ ok: true, delivered: false, warning: "chat_not_found" }));
    expect(await telegramDelivers("sendMessage", { chat_id: 1, text: "а" })).toBe(false);
    fetchMock.mockResolvedValueOnce(json({ ok: true, delivered: true }));
    expect(await telegramDelivers("sendMessage", { chat_id: 1, text: "а" })).toBe(true);
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await telegramDelivers("sendMessage", { chat_id: 1, text: "а" })).toBe(false);
  });
});

describe("ВК", () => {
  it("обрыв — повторяем с тем же random_id: второй раз ВК то же сообщение не доставит", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(json({ response: 77 }));
    expect(await vkSend(5, "привет")).toBe(true);
    const ids = fetchMock.mock.calls.map(([, init]) => new URLSearchParams(init.body).get("random_id"));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("QR во ВКонтакте уходит с теми же кнопками, что в Telegram", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ response: { upload_url: "https://pu.vk.com/up" } }))
      .mockResolvedValueOnce(json({ server: 1, photo: "p", hash: "h" }))
      .mockResolvedValueOnce(json({ response: [{ owner_id: -1, id: 7 }] }))
      .mockResolvedValueOnce(json({ response: 77 }));
    expect(await vkSendPhoto(5, Buffer.from([1]), "QR", vkScreenKeyboard(payByQrScreen({ amount: 500, rublePrice: 470 })))).toBe(true);
    const sent = new URLSearchParams(fetchMock.mock.calls[3][1].body);
    expect(sent.get("attachment")).toBe("photo-1_7");
    expect(sent.get("keyboard")).toMatch(/"command\\":\\"status/);
  });

  it("фото загрузилось, а сообщение ВК не принял — это «не отправлено»", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ response: { upload_url: "https://pu.vk.com/up" } }))
      .mockResolvedValueOnce(json({ server: 1, photo: "p", hash: "h" }))
      .mockResolvedValueOnce(json({ response: [{ owner_id: -1, id: 7 }] }))
      .mockResolvedValueOnce(json({ error: { error_code: 901, error_msg: "Can't send messages for users without permission" } }));
    expect(await vkSendPhoto(5, Buffer.from([1]), "QR")).toBe(false);
    expect(new URLSearchParams(fetchMock.mock.calls[3][1].body).get("attachment")).toBe("photo-1_7");
  });
});
