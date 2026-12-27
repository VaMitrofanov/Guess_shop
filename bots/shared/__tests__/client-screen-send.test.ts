/** @jest-environment node */
/** Экран клиенту вне разговора: куда уходит, чем заменяется, что возвращает. */
const telegramDelivers = jest.fn();
const vkSend = jest.fn();
const vkUploadMessagePhoto = jest.fn();
jest.mock("../telegram-api", () => ({ telegramDelivers: (...args: unknown[]) => telegramDelivers(...args) }));
jest.mock("../notify", () => ({ vkSend: (...args: unknown[]) => vkSend(...args) }));
jest.mock("../vk-photo", () => ({ vkUploadMessagePhoto: (...args: unknown[]) => vkUploadMessagePhoto(...args) }));

import { sendClientScreen, tgScreenMarkup, vkScreenKeyboard } from "../client-screen";
import { FLOW, type FlowScreen } from "../flows/screen";
import { isWbCardCode } from "../order-code";

const screen: FlowScreen = {
  text: "🎁 <b>Готово</b>",
  rows: [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }]],
  support: { label: "💬 Нужна помощь?", reason: "review_rej" },
  picture: "passAccepted",
};
const PNG = new Uint8Array([1, 2, 3]);
const methods = () => telegramDelivers.mock.calls.map(([method]) => method);

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  telegramDelivers.mockResolvedValue(true);
  vkSend.mockResolvedValue(true);
  vkUploadMessagePhoto.mockResolvedValue("photo-1_2");
});
afterEach(() => jest.restoreAllMocks());

it("Telegram доставил — ВК не трогаем: одно событие, одно сообщение", async () => {
  await expect(sendClientScreen({ tgId: "1", vkId: "2" }, screen, { picture: () => PNG })).resolves.toBe("tg");
  expect(methods()).toEqual(["sendPhoto"]);
  expect(vkSend).not.toHaveBeenCalled();
});

it("бот заблокирован в Telegram — тот же экран уходит во ВК, с картинкой и кнопками", async () => {
  telegramDelivers.mockResolvedValue(false);
  await expect(sendClientScreen({ tgId: "1", vkId: "2" }, screen, { picture: () => PNG })).resolves.toBe("vk");
  // Фото не ушло → та же подпись текстом → и только потом ВК.
  expect(methods()).toEqual(["sendPhoto", "sendMessage"]);
  const [to, text, extra] = vkSend.mock.calls[0];
  expect(to).toBe("2");
  expect(text).toContain("🎁 Готово");
  expect(text).not.toContain("<b>");
  expect(extra).toMatchObject({ attachment: "photo-1_2" });
  expect(extra.keyboard).toContain("start_direct");
});

it("картинка потерялась — текст уходит без неё", async () => {
  await expect(sendClientScreen({ tgId: "1" }, screen, { picture: () => { throw new Error("нет файла"); } })).resolves.toBe("tg");
  expect(methods()).toEqual(["sendMessage"]);
});

it("Telegram не принял эффект — отправляем без него", async () => {
  telegramDelivers.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(sendClientScreen({ tgId: "1" }, { text: "Готово" }, { effect: { message_effect_id: "5" } })).resolves.toBe("tg");
  expect(telegramDelivers.mock.calls[0][1]).toHaveProperty("message_effect_id");
  expect(telegramDelivers.mock.calls[1][1]).not.toHaveProperty("message_effect_id");
});

it("никуда не дошло — честное null", async () => {
  telegramDelivers.mockResolvedValue(false);
  vkSend.mockResolvedValue(false);
  await expect(sendClientScreen({ tgId: "1", vkId: "2" }, screen)).resolves.toBeNull();
  await expect(sendClientScreen({}, screen)).resolves.toBeNull();
});

it("«скопировать» — кнопка Telegram, во ВК её нет", () => {
  const copy: FlowScreen = { text: "Реквизиты", rows: [[{ id: "copy", label: "📋 Телефон", copy: "+79990000000" }], [{ id: FLOW.startDirect, label: "💎 Купить" }]] };
  expect(tgScreenMarkup(copy).reply_markup?.inline_keyboard[0]).toEqual([expect.objectContaining({ copy_text: { text: "+79990000000" } })]);
  expect(vkScreenKeyboard(copy)).not.toContain("Телефон");
  // Одни «скопировать» — во ВК клавиатуры нет вовсе: пустую он не принимает.
  expect(vkScreenKeyboard({ text: "Реквизиты", rows: [copy.rows![0]] })).toBeNull();
});

it.each([["ABC1234", true], ["AV-1A2B3C4D", false], ["DIR-12345678", false], ["MN-AB12CD", false], ["", false], [null, false]])(
  "код %s показываем клиенту: %s", (code, shown) => expect(isWbCardCode(code)).toBe(shown),
);
