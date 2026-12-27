/* ─────────────────────────────────────────────────────────────────────────────
   Короткие ответы: «такого ника нет», «код уже активирован», «заказ закрыт».
   Одни слова на оба бота (27.12.2026): раньше ВК и Telegram писали их сами, и
   человек мог получить «Некорректный способ оплаты».
   ───────────────────────────────────────────────────────────────────────── */

import type { AcceptanceErrorCode } from "../gamepass-acceptance";
import { QUEST } from "../gamepass-quest";
import { escapeHtml } from "../notify";
import { priceSteps, saleSteps } from "../pass-steps";
import { nf, stepLines } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";

const statusButton: FlowButton = { id: FLOW.status, label: "📊 Мой заказ", tone: "positive" };
const nickButton: FlowButton = { id: QUEST.nick, label: "🔎 Ввести ник Roblox", tone: "positive" };

/** Кнопка живёт в чате дольше заказа: аккаунт ещё не смотрели или уже забыли. */
export const nickFirstScreen = (): FlowScreen => ({
  text: "👤 <b>Начнём с ника в Roblox</b>\n\nПришлите его — посмотрим, что уже есть на аккаунте и чего не хватает.",
  rows: [[nickButton]],
});

/** Меняют ник в меню, а такого в Roblox нет. */
export const nickMissingScreen = (nick: string): FlowScreen => ({
  text: `🤷 <b>Ника ${escapeHtml(nick)} в Roblox нет</b>\n\nПроверьте, как он написан: в профиле под именем, после знака @. И пришлите ещё раз.`,
});

/** Менять ник поздно: заказ выкупают или уже выкупили. */
export const nickTooLateScreen = (o: { bought: boolean }): FlowScreen => ({
  text: o.bought
    ? "✅ <b>Этот заказ уже выкуплен</b>\n\nРобуксы ушли на аккаунт, чей геймпасс был в заказе: поменять ник уже нельзя. Это ошибка? Напишите нам — разберёмся."
    : "🛒 <b>Этот заказ уже выкупаем</b>\n\nПоменять ник не успеем. Это ошибка? Напишите нам прямо сейчас — проверим.",
  rows: [[statusButton]],
  support: { label: "💬 Это ошибка", reason: "change_nick_late" },
});

/** Бот споткнулся сам: админам уже ушёл сигнал (`notifyBotError`), человек ни при чём. */
export const botErrorScreen = (): FlowScreen => ({
  text: "😕 <b>Что-то пошло не так</b>\n\nЭто у нас, а не у вас. Попробуйте ещё раз через минуту. Не выйдет — напишите нам, разберёмся.",
  support: { label: "💬 Написать нам", reason: "session_err", hurdle: true },
});

export const nickSavedScreen = (nick: string): FlowScreen => ({
  text: `✅ <b>Запомнили ник: ${escapeHtml(nick)}</b>\n\nПодставим его в следующий заказ.`,
});

/** Создание по ключу выключено, а кнопка осталась в старом сообщении. */
export const keyOffScreen = (o: { direct?: boolean } = {}): FlowScreen => ({
  text: "🛠 <b>Сделать за вас сейчас не получится</b>\n\nСоздайте геймпасс сами — в инструкции каждый шаг с картинкой.",
  rows: [
    [{ ...urlButton("📖 Открыть инструкцию", `https://robloxbank.ru/guide?source=${o.direct ? "direct" : "wb"}`), tone: "positive" }],
    [o.direct ? { id: FLOW.directBack, label: "◀️ Назад", tone: "secondary" } : { id: QUEST.fork, label: "↩️ Другой способ", tone: "secondary" }],
  ],
});

/** Код уже превратился в чей-то заказ, и это не этот человек. */
export const codeUsedScreen = (): FlowScreen => ({
  text: "🎟 <b>Этот код уже активирован</b>\n\nКарта ваша, а заказа вы не делали? Напишите нам — разберёмся.",
  support: { label: "💬 Это моя карта", reason: "code_mine", hurdle: true },
});

/** Открыли свой заказ с другой площадки. */
export const orderHereScreen = (): FlowScreen => ({
  text: "📊 <b>Заказ теперь открыт и здесь</b>\n\nНажмите «Мой заказ» — покажем, на каком он шаге.",
  rows: [[statusButton]],
});

/** Подписались на канал, а кода ещё не присылали. */
export const subThanksScreen = (): FlowScreen => ({
  text: "💛 <b>Спасибо за подписку!</b>\n\nТеперь пришлите код с карты Wildberries — 7 букв и цифр.",
});

/** Чек перевода у нас. */
export const receiptGotScreen = (): FlowScreen => ({
  text: "✅ <b>Чек получили, спасибо!</b>\n\nМенеджер проверит перевод — обычно это до 15 минут. Напишем сюда.",
});

/** Кнопка из старого сообщения: с этим заказом уже ничего не сделать. */
export const orderClosedScreen = (): FlowScreen => ({
  text: "📦 <b>Этот заказ уже закрыт</b>\n\nЧто с вашими заказами сейчас — в «Моём заказе».",
  rows: [[statusButton]],
});

/** Кнопка ведёт к заказу, которого у этого человека нет: чужой или давно закрыт. */
export const orderNotFoundScreen = (): FlowScreen => ({
  text: "🔎 <b>Этого заказа у вас не нашли</b>\n\nОн мог закрыться или открыт в другом вашем аккаунте. Уверены, что он ваш? Напишите нам.",
  rows: [[statusButton]],
  support: { label: "💬 Разобраться с заказом", reason: "order_lost" },
});

/** Ищем геймпассы по нику: сообщение потом превратится в ответ. */
export const searchingText = (nick: string): string => `🔎 Ищем геймпассы у <b>${escapeHtml(nick)}</b>…`;

/** Прямой заказ: ждём геймпасс или ник, а пришло непонятное. */
export const directInputScreen = (): FlowScreen => ({
  text: "🤔 <b>Не получилось разобрать</b>\n\nПришлите ссылку на геймпасс, его номер или другой ник в Roblox. Кнопки выше тоже работают.",
});

/** Прямой заказ: под такой геймпасс сумму не пересчитать. */
export const requoteFailScreen = (): FlowScreen => ({
  text: "🤔 <b>Под этот геймпасс заказ не собрать</b>\n\nПришлите другой — или выберите, чтобы создали мы.",
  rows: [[{ id: FLOW.directBack, label: "↩️ Выбрать другой", tone: "primary" }]],
});

/** Клиент сам отменил неоплаченный прямой заказ. */
export const directRefundedScreen = (o: { amount: number; bonusRobux: number; discountRub: number }): FlowScreen => {
  const back = [
    ...(o.bonusRobux > 0 ? [`бонус <b>${nf(o.bonusRobux)} R$</b>`] : []),
    ...(o.discountRub > 0 ? [`скидку <b>${nf(o.discountRub)} ₽</b>`] : []),
  ];
  return {
    text: [
      `👌 <b>Отменили заказ на ${nf(o.amount)} R$</b>`,
      "",
      `Деньги не списывались.${back.length ? ` Вернули вам ${back.join(" и ")} — пригодятся в следующий раз.` : ""}`,
    ].join("\n"),
    rows: [[{ id: FLOW.startDirect, label: "💎 Собрать новый", tone: "primary" }]],
  };
};

const checkAgain = "Нажмите «Проверить ещё раз»";
/** Перед самой оплатой геймпасс оказался не тем, что проверяли на прошлом шаге. */
export function directPassChangedScreen(refusal: { code: AcceptanceErrorCode; expectedPrice?: number }): FlowScreen {
  const [title, lines]: [string, string[]] =
    refusal.code === "WRONG_PRICE" && refusal.expectedPrice
      ? ["💲 Цена геймпасса изменилась", stepLines([...priceSteps(refusal.expectedPrice).slice(0, 2), checkAgain])]
      : refusal.code === "NOT_FOR_SALE"
        ? ["🔎 Геймпасс сняли с продажи", stepLines([...saleSteps().slice(0, 2), checkAgain])]
        : refusal.code === "MIXED_OWNERS"
          ? ["👥 Геймпассы с разных аккаунтов", ["Робуксы приходят владельцу каждого. Соберите заказ из геймпассов одного аккаунта."]]
          : refusal.code === "ROBLOX_UNAVAILABLE"
            ? ["⏳ Roblox сейчас не отвечает", ["Проверим геймпасс ещё раз через минуту — нажмите кнопку ниже."]]
            : ["🔄 Геймпасс изменился", ["Посмотрим его ещё раз и соберём заказ заново."]];
  return {
    text: [`<b>${title}</b>`, "", ...lines, "", "Деньги не списывались."].join("\n"),
    rows: [
      [{ id: FLOW.directBack, label: "🔄 Проверить ещё раз", tone: "positive" }],
      [{ id: FLOW.directCancel, label: "❌ Отменить", tone: "secondary" }],
    ],
  };
}

/** Прислали файлом: картинку из файла мы не увидим. */
export const photoNotFileScreen = (): FlowScreen => ({
  text: "📸 <b>Пришлите, пожалуйста, фотографией</b>\n\nИз файла картинку не открыть. Выберите снимок в галерее и отправьте обычным фото.",
});
