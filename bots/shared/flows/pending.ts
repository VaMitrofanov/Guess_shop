/* ─────────────────────────────────────────────────────────────────────────────
   После выкупа: «готово», «где мои робуксы», «робуксов нет», «поступили» —
   один набор экранов на оба бота и сайт (27.12.2026).

   Каждый покупатель проходит здесь хотя бы раз, и слово Pending для него
   новое. Поэтому сначала главное — робуксы уже у вас, делать ничего не нужно, —
   а куда нажать в Roblox, лежит в свёрнутой цитате и на картинке `pendingRow`.

   Правила владельца: срок сами не называем (26.10.2026), «до 30 дней» — только
   в ответ на вопрос «сколько ждать» (15.12.2026, `pendingTimeSuffix`). Строка
   Pending Robux есть у всех, спрашиваем число в ней (24.10.2026). Проблема —
   только со скриншотом. Отзыв просим после «поступили», а не до.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "../notify";
import {
  etaOrders, fmtDateRu, NO_ROBUX_BUTTON, PENDING_INFO_URL, PHOTO_KIND_BUTTONS, PHOTO_KIND_CMD, ROBLOX_TRANSACTIONS_URL, ROBUX_CONFIRM, selfCheckButtons,
  type RobuxEtaOrder, type SelfCheckContext,
} from "../robux-eta";
import { WB_REVIEW_BUTTON } from "../robux-got-card";
import { codesTip, pendingTimeSuffix, robuxWaitText } from "../robux-wait";
import { nf, stepLines, type ScreenFold } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";

/** В русском Roblox строка называется иначе — называем обе. */
const ROW = "<b>Pending Robux</b> («Ожидание робуксов»)";
const openPage = `Откройте <a href="${ROBLOX_TRANSACTIONS_URL}">roblox.com/transactions</a> в браузере — в приложении Roblox этой страницы нет`;
const confirmLine = `🙏 Появятся на балансе — нажмите <b>«${ROBUX_CONFIRM.label}»</b>. Это очень важно для нас.`;

const confirmButton: FlowButton = { id: ROBUX_CONFIRM.command, label: ROBUX_CONFIRM.label, tone: "positive" };
const noRobuxButton: FlowButton = { id: FLOW.robuxCheck, label: NO_ROBUX_BUTTON, tone: "secondary" };
const lookButton = urlButton("🔍 Посмотреть", ROBLOX_TRANSACTIONS_URL);
const whyButton = urlButton("📖 Почему так", PENDING_INFO_URL);
const directButton: FlowButton = { id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" };

const howToSee = (amount?: number | null): ScreenFold => {
  const need = amount ? nf(amount) : "сумма заказа";
  return {
    title: "🔍 Как увидеть их прямо сейчас",
    lines: stepLines([openPage, `Найдите строку ${ROW}`, `Там <b>${need}</b> или больше — робуксы на месте`]),
    short: `🔍 Проверить: ${ROBLOX_TRANSACTIONS_URL} в браузере → строка Pending Robux («Ожидание робуксов»). Там ${need} или больше — робуксы на месте.`,
  };
};
const whyNotNow: ScreenFold = { title: "⏳ Почему не сразу на баланс", lines: [robuxWaitText("vy")] };
/** Коды — для следующей покупки: робуксы с них приходят сразу. */
export const codesFold: ScreenFold = { title: "⚡ Как в следующий раз без ожидания", lines: codesTip(true).split("\n"), short: `⚡ В следующий раз — без ожидания. ${codesTip()}` };

/** Заказ выкуплен — первое сообщение: факт и что будет дальше. Никакой рекламы. */
export const boughtScreen = (o: { amount?: number | null; nick?: string | null }): FlowScreen => ({
  text: [
    `🎉 <b>${o.amount ? `${nf(o.amount)} R$` : "Робуксы"} уже в Roblox</b>`,
    "",
    `Заказ выкуплен, робуксы пришли на ${o.nick ? `аккаунт <b>${escapeHtml(o.nick)}</b>` : "ваш аккаунт"}. Сейчас они ждут в строке <b>Pending</b>, а потом Roblox сам переведёт их на баланс.`,
    "",
    "С нашей стороны всё сделано, от вас ничего не нужно.",
    "",
    confirmLine,
  ].join("\n"),
  folds: [howToSee(o.amount), whyNotNow],
  picture: "orderDone",
  rows: [[lookButton, whyButton], [confirmButton]],
});

/** «Где мои робуксы?» — заказ выкуплен. `null` — выкупленных за месяц нет, вопрос не сюда. */
export function whereRobuxScreen(ordersIn: RobuxEtaOrder[], now: Date = new Date(), question = ""): FlowScreen | null {
  const orders = etaOrders(ordersIn, now);
  if (orders.length === 0) return null;
  const one = orders.length === 1 ? orders[0] : null;
  return {
    text: [
      `💎 <b>${one ? `${nf(one.amount)} R$` : "Ваши робуксы"} уже в Roblox</b>`,
      "",
      ...(one ? [] : [...orders.map((o) => `• <b>${nf(o.amount)} R$</b> — выкупили ${fmtDateRu(o.completedAt)}`), ""]),
      `${one ? `Выкупили ${fmtDateRu(one.completedAt)}, сейчас они` : "Они"} ждут в строке <b>Pending</b> на вашем аккаунте. С нашей стороны всё сделано: на баланс их переведёт сам Roblox, ускорить это не может никто.${pendingTimeSuffix(question)}`,
      "",
      `Там 0 или меньше суммы заказа? Нажмите <b>«${NO_ROBUX_BUTTON}»</b> — проверим вместе.`,
    ].join("\n"),
    folds: [howToSee(one?.amount), codesFold],
    picture: "pendingRow",
    rows: [[confirmButton], [lookButton, noRobuxButton], [whyButton]],
  };
}

/** Тот же вопрос снова через пару минут: полный ответ читался бы как автоответчик. */
export const whereRobuxAgainScreen = (question = ""): FlowScreen => ({
  text: `⏳ <b>Пока так же: робуксы ждут в Pending</b>\n\nС нашей стороны всё сделано, на баланс их переведёт сам Roblox. Суммы заказа в этой строке нет — нажмите <b>«${NO_ROBUX_BUTTON}»</b>.${pendingTimeSuffix(question)}`,
  rows: [[confirmButton], [lookButton, noRobuxButton]],
});

/** «Робуксов нет» — сначала смотрим вместе: чаще всего открыт другой аккаунт. */
export function checkPendingScreen(c: SelfCheckContext = {}): FlowScreen {
  const answers = selfCheckButtons(c);
  return {
    text: [
      "🔍 <b>Давайте проверим вместе</b>",
      "",
      ...stepLines([
        openPage,
        c.robloxUsername ? `Войдите в аккаунт <b>${escapeHtml(c.robloxUsername)}</b> — робуксы пришли именно на него` : "Войдите в <b>тот аккаунт</b>, на который делали заказ",
        `Найдите строку ${ROW}`,
      ]),
      "",
      "Какое число в этой строке?",
    ].join("\n"),
    picture: "pendingRow",
    rows: [
      [{ id: FLOW.robuxEnough, label: answers.enough, tone: "positive" }],
      [{ id: FLOW.robuxLow, label: answers.low, tone: "secondary" }],
      [{ id: FLOW.robuxWhere, label: answers.notFound, tone: "secondary" }],
    ],
  };
}

/** «Не нахожу эту строку». */
export function wherePendingScreen(c: SelfCheckContext = {}): FlowScreen {
  const answers = selfCheckButtons(c);
  return {
    text: [
      "📍 <b>Покажем, где она</b>",
      "",
      "• Страница открывается только в браузере: Safari, Chrome или Яндексе",
      `• Вверху — аккаунт ${c.robloxUsername ? `<b>${escapeHtml(c.robloxUsername)}</b>` : "вашего заказа"}`,
      "• Вкладка <b>Summary</b>, а под ней таблица: слева <b>Pending Robux</b>, справа число",
      "",
      "Нашли? Какое там число?",
    ].join("\n"),
    rows: [
      [{ id: FLOW.robuxEnough, label: answers.enough, tone: "positive" }],
      [{ id: FLOW.robuxLow, label: answers.low, tone: "secondary" }],
      [lookButton, urlButton("📖 С картинками", PENDING_INFO_URL)],
    ],
  };
}

/** Число на месте — ждать Roblox. Поддержку сюда не зовём и отзыв не просим. */
export const pendingFineScreen = (): FlowScreen => ({
  text: [
    "✅ <b>Всё в порядке: это ваши робуксы</b>",
    "",
    "Они уже на вашем аккаунте. С нашей стороны всё сделано, на баланс их переведёт сам Roblox. Ускорить это не может никто, делать ничего не нужно.",
    "",
    confirmLine,
  ].join("\n"),
  folds: [whyNotNow],
  rows: [[confirmButton], [whyButton]],
});

/** Прочитали скриншот сами: сумма на месте. */
export const screenshotFineScreen = (pending: number): FlowScreen => ({
  text: [
    `✅ <b>Всё в порядке: в Pending ${nf(pending)} R$</b>`,
    "",
    "Посмотрели ваш скриншот: робуксы уже на аккаунте, на баланс их переведёт сам Roblox.",
    "",
    confirmLine,
  ].join("\n"),
  rows: [[confirmButton]],
});

/** В строке меньше заказа — дальше только со скриншотом: «на слово» выкуп не проверить. */
export const screenshotScreen = (c: SelfCheckContext = {}): FlowScreen => ({
  text: [
    "📸 <b>Пришлите скриншот этой страницы</b>",
    "",
    "На нём должно быть видно:",
    `• строку ${ROW} с числом`,
    `• ник${c.robloxUsername ? ` <b>${escapeHtml(c.robloxUsername)}</b>` : ""} вверху справа`,
    "",
    "Менеджер сразу проверит выкуп и ответит здесь. Без скриншота проверить не получится.",
    "",
    "Передумали — напишите «отмена».",
  ].join("\n"),
});

/** Вместо скриншота прислали текст. */
export const screenshotAgainScreen = (): FlowScreen => ({
  text: "📸 <b>Нужен именно скриншот</b>\n\nПришлите его фотографией — по нему менеджер сразу проверит выкуп. Передумали — напишите «отмена».",
});

/** Прислали картинку, а о чём она — неясно. */
export const whatPhotoScreen = (): FlowScreen => ({
  text: "📸 <b>Что на скриншоте?</b>\n\nОтзыв передадим на проверку, а по странице Roblox подскажем, всё ли в порядке.",
  rows: [
    [{ id: PHOTO_KIND_CMD.review, label: PHOTO_KIND_BUTTONS.review, tone: "primary" }],
    [{ id: PHOTO_KIND_CMD.pending, label: PHOTO_KIND_BUTTONS.pending, tone: "primary" }],
  ],
});

/** «Это страница Roblox»: на что смотреть. */
export const pendingPhotoScreen = (): FlowScreen => ({
  text: [
    "💎 <b>Посмотрите на эту строку</b>",
    "",
    `✅ В ${ROW} сумма заказа или больше — всё в порядке: на баланс робуксы переведёт сам Roblox.`,
    "",
    `❌ Там 0 или меньше, и на балансе пусто — нажмите <b>«${NO_ROBUX_BUTTON}»</b>, проверим вместе.`,
  ].join("\n"),
  picture: "pendingRow",
  rows: [[confirmButton], [noRobuxButton]],
});

/** «Робуксы поступили». Отзыв просим ровно здесь и за любую оценку — без бонуса и подсказок, что писать. */
export const robuxGotScreen = (o: { askReview: boolean }): FlowScreen => (o.askReview
  ? {
    text: [
      "🎉 <b>Робуксы на балансе — ура!</b>",
      "",
      "Как прошла покупка? Если хотите, расскажите на Wildberries, что было понятно, а что вызвало трудности: это поможет другим покупателям.",
      "",
      "💬 Профиль WB → <b>Ждут отзыва</b> → ваша покупка.",
    ].join("\n"),
    rows: [[urlButton(WB_REVIEW_BUTTON.label, WB_REVIEW_BUTTON.url)], [directButton]],
  }
  : {
    text: "🎉 <b>Робуксы на балансе — ура!</b>\n\nСпасибо, что подтвердили. Захотите ещё — купите напрямую: без карты WB и по лучшему курсу.",
    rows: [[directButton]],
  });

/** «Где робуксы?», а заказ ещё не выкуплен: строка над карточкой заказа. */
export const notBoughtYetLine = "⏳ <b>Робуксы придут после выкупа, а ваш заказ ещё в работе.</b> Вот где он сейчас 👇";
