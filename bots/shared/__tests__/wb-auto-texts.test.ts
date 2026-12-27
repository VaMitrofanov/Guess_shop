/**
 * Каждый наш автотекст в чате WB ИИ обязан узнать. Не узнал — решает, что чат
 * ведёт человек, и два часа только предлагает ответ, а покупатель ждёт.
 */
jest.mock("../db", () => ({ db: {} }));

import { autopickupBuyerText } from "../gp-autopickup";
import { heldOrderBuyerHtml } from "../held-order-notice";
import { buildRobuxEtaWbChat } from "../robux-eta";
import { plainText } from "../screen-look";
import { reminderHelp } from "../support-autonomy";
import { courierReplyText } from "../wb-courier-reply";
import { deliveryCodeAckText } from "../wb-auto-receive-signals";
import { redactWbChatText } from "../wb-delivery-crypto";
import {
  wbChatSafeText, wbCodeRecheckMessage, wbCodeRequestMessage, wbCodeRetryMessage, wbGateMessage, wbGateReminderMessage, wbSiblingOwnCodeMessage,
} from "../wb-gate-link";
import { splitBatchText, splitProgressText } from "../wb-chat-gamepass";
import { WB_ANSWERED_IN_BOT_TEXT, WB_PASS_TO_BOT_TEXT, wbKeyFailText, wbKeyTexts } from "../wb-chat-key";
import { wbChatCompletedMessage, wbChatGamepassNudgeMessage, wbChatPendingCheckinMessage } from "../wb-chat-notify";
import { botTextSet, holdingText, isAutoSellerText, isHumanSellerMsg } from "../wb-chat-ai";

const part = { gamepassId: "1", amount: 1500, price: 2143, creator: "kid" };
const rejected = { kind: "rejected", gamepassId: "2", reason: "пасс не выставлен на продажу", toBuyer: true } as never;

const TEXTS: Array<[string, string]> = [
  ["служебная строка WB", "Чат с покупателем по товару 967446616"],
  ["просьба кода доставки", wbCodeRequestMessage()],
  ["ссылка на заказ", wbGateMessage("ABC1234", 1000)],
  ["ссылка с извинением, соседний чат", wbGateMessage("ABC1234", null, undefined, { index: 1, total: 2 }, { late: true, codeFromSibling: true })],
  ["у заказа свой код доставки", wbSiblingOwnCodeMessage()],
  ["у заказа из корзины свой код доставки", wbSiblingOwnCodeMessage({ index: 2, total: 3 })],
  ["WB пока не принимает код", wbCodeRecheckMessage()],
  ["код не подошёл", wbCodeRetryMessage()],
  ["код доставки получили", deliveryCodeAckText()],
  ["курьера не будет", courierReplyText()],
  ...[1, 2, 3].map((n): [string, string] => [`напоминание ${n}: ссылка не открыта`, wbGateReminderMessage("ABC1234", 1200, n)]),
  ...[1, 3].map((n): [string, string] => [`напоминание ${n}: нет пасса`, wbChatGamepassNudgeMessage(1000, "https://robloxbank.ru/wb/ABC1234", n)]),
  ...(["ключ", "пасс"].map((what): [string, string] => [`подсказка в напоминании: ${what}`, reminderHelp({
    recent: [{ channel: "wb_chat", category: "how_to", action: "reply", question: `не получается ${what}`, answer: null }], nick: null, level: 1,
  })!])),
  ["подсказка в напоминании: ник", reminderHelp({ recent: [], nick: null, level: 2 })!],
  ["подсказка в напоминании: сделаем за вас", reminderHelp({ recent: [], nick: "kid", level: 2 })!],
  ["заказ выполнен", wbChatCompletedMessage(1000, "kid")],
  ["сутки после выкупа", wbChatPendingCheckinMessage(1000, "kid")],
  ["где робуксы", buildRobuxEtaWbChat([{ amount: 1000, completedAt: new Date() }])!.text],
  ["набор пассов: принят", splitProgressText(2000, [part])],
  ["набор пассов: отказ и остаток", splitBatchText(2000, [part], [rejected])!],
  ["набор пассов: принят второй", splitBatchText(2000, [part], [{ kind: "partial" } as never])!],
  ["набор пассов: только отказ", splitBatchText(2000, [], [rejected])!],
  ["пасс получили, заказ на проверке", plainText(heldOrderBuyerHtml("плохой отзыв WB", "ABC1234"))],
  ["пасс нашли сами", autopickupBuyerText("ABC1234", "kid", [1429])],
  ["набор нашли сами", autopickupBuyerText("ABC1234", "kid", [2143, 715])],
  ["отсылка в бот с ответом", WB_ANSWERED_IN_BOT_TEXT],
  ["отсылка в бот с пассом", WB_PASS_TO_BOT_TEXT],
  ["ключ: нет ника", wbKeyTexts.noNick()],
  ["ключ: сработал", wbKeyTexts.applied([715], "kid")],
  ["ключ: нет игры", wbKeyFailText("no_universe", "kid", true)],
  ["передали коллеге", holdingText()],
];

it.each(TEXTS)("автотекст «%s» — не человек", (_name, text) => {
  // В базе лежит текст, который вернул WB: без кода заказа, с другими кавычками.
  expect(isAutoSellerText(redactWbChatText(wbChatSafeText(text)))).toBe(true);
});

it.each([
  "Здравствуйте", "да , вы можете использовать их отдельно", "внутри пошаговая инструкция", "Ваш заказ сейчас проверю",
  "https://robloxbank.ru/wb/•••••••", "@RobloxBank_PA", "* Как активировать код ? * 1. Перейди на сайт Roblox.com/redeem",
])("слова оператора «%s» — человек", (text) => expect(isAutoSellerText(text)).toBe(false));

it("ИИ узнаёт свой ответ, хотя WB вернул его без кода и с другими кавычками", () => {
  const reply = 'Код вашего заказа: ABC1234. Откройте вкладку "Sales" и включите продажу.';
  const answer = `Откройте https://robloxbank.ru/wb/ABC1234 и вкладку "Sales", дальше покажем.`;
  const bot = botTextSet([reply, answer]);
  const echo = (text: string) => ({ text: redactWbChatText(wbChatSafeText(text)).replace(/\n/g, "\r\n"), sentAt: new Date(), local: false });
  expect(isHumanSellerMsg(echo(answer), bot)).toBe(false);
  expect(isHumanSellerMsg(echo("Откройте вкладку Sales сами, пожалуйста"), bot)).toBe(true);
});
