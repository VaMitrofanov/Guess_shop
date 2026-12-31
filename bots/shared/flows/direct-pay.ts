/* ─────────────────────────────────────────────────────────────────────────────
   Оплата прямого заказа в ботах: выбор способа, чек, отказы (27.12.2026). Деньги
   принимает только Т‑Банк (решение 2026-12-31-acquiring-only).

   Один экран — один шаг. Слова «эквайринг», «заявка», «некорректный» остаются у
   нас, а клиент видит «картой или СБП», «заказ» и что сделать дальше. Чужая
   ошибка (сайт не ответил, сеть) человеку не показывается: раньше он получал
   «❌ Payment API HTTP 502».
   ───────────────────────────────────────────────────────────────────────── */

import { BotPaymentApiError, isTerminalBotPaymentError } from "../bot-payment-api";
import { escapeHtml } from "../notify";
import { fmtRub } from "../retail-pricing";
import { nf } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";

const site = (): string => (process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru").replace(/\/$/, "");
/** Выбор способа или ввод почты — согласие с офертой; ссылки обязаны стоять рядом. */
const legalLine = (lead: string): string =>
  `${lead}, вы принимаете <a href="${site()}/legal/offer">оферту</a> и <a href="${site()}/legal/policy">политику конфиденциальности</a>.`;
const statusButton: FlowButton = { id: FLOW.status, label: "📊 Статус заказа", tone: "secondary" };
const againButton: FlowButton = { id: FLOW.startDirect, label: "💎 Собрать заново", tone: "positive" };
const paySupport = { label: "💬 Написать нам", reason: "payment" };

/** Два способа, оба через Т‑Банк. Сайт первым: там всё уже заполнено. */
const methodRows = (intentId: string): FlowButton[][] => [
  [{ id: FLOW.directPaySite(intentId), label: "🌐 Оплатить на сайте", tone: "positive" }],
  [{ id: FLOW.directPayCard(intentId), label: "💳 Картой или СБП", tone: "primary" }],
  [{ id: FLOW.directCancelIntent(intentId), label: "❌ Отменить заказ", tone: "secondary" }],
];

/** Заказ собран — чем платить. `waiting` — он уже был собран раньше и ждёт оплаты. */
export function directPayScreen(o: {
  intentId: string;
  totalAmount: number;
  rublePrice: number;
  nick: string;
  email?: string | null;
  waiting?: boolean;
}): FlowScreen {
  return {
    text: [
      o.waiting ? "⏳ <b>У вас уже есть заказ, он ждёт оплаты</b>" : `💳 <b>Осталось оплатить ${fmtRub(o.rublePrice)}</b>`,
      "",
      `<b>${nf(o.totalAmount)} R$</b> придут на ник <b>${escapeHtml(o.nick)}</b>.${o.waiting ? ` К оплате <b>${fmtRub(o.rublePrice)}</b>. Оплатите его или отмените — и соберём новый.` : " На сайте всё уже заполнено, останется нажать «Оплатить»."}`,
      o.email ? `🧾 Чек придёт на <b>${escapeHtml(o.email)}</b>.` : "🧾 Перед оплатой спросим почту — на неё придёт чек.",
      "",
      legalLine("Выбирая способ"),
    ].join("\n"),
    rows: methodRows(o.intentId),
  };
}

/** Банк подтвердил оплату. `checking` — льготы сверяет человек, в работу заказ уйдёт после него. */
export const paidScreen = (o: { checking: boolean }): FlowScreen => ({
  text: o.checking
    ? "✅ <b>Оплата получена, спасибо!</b>\n\nСверим детали заказа и напишем, когда он уйдёт в работу."
    : "✅ <b>Оплата получена, спасибо!</b>\n\nЗаказ уже в работе. Как выкупим — сразу напишем.",
  rows: [[{ id: FLOW.status, label: "📊 Мой заказ", tone: "primary" }]],
});

/** Банк подтвердил возврат. */
export const refundedScreen = (): FlowScreen => ({
  text: "↩️ <b>Деньги возвращаются на карту</b>\n\nБанк подтвердил возврат. Когда они придут, зависит от вашего банка.",
});

/** Прошлый прямой заказ ещё ждёт денег — второй не начинаем. */
export const unpaidOrderScreen = (o: { amount: number }): FlowScreen => ({
  text: `⏳ <b>Сначала закончим заказ на ${nf(o.amount)} R$</b>\n\nОн ждёт оплаты. Как только она пройдёт, соберём следующий.`,
  rows: [[{ ...statusButton, tone: "primary" }]],
  support: paySupport,
});

/** Почта для чека. `wrong` — прислали не её. */
export const receiptEmailScreen = (o: { wrong?: boolean } = {}): FlowScreen => ({
  text: o.wrong
    ? "🤔 <b>Не похоже на почту</b>\n\nПроверьте адрес и пришлите ещё раз. Например, <code>lisa@mail.ru</code>."
    : ["🧾 <b>Куда прислать чек?</b>", "", "Напишите свою почту — и сразу откроем оплату.", "", legalLine("Продолжая")].join("\n"),
});

/** Способ выбран — чем именно платить. */
export function paymentReadyScreen(o: {
  method: "SITE" | "BOT_ACQUIRING";
  amountKopecks: number;
  statusUrl: string;
  paymentUrl?: string | null;
}): FlowScreen {
  const amount = fmtRub(o.amountKopecks / 100);
  if (o.method === "SITE") {
    return {
      text: `🌐 <b>Заказ ждёт вас на сайте</b>\n\nВсё уже заполнено: проверьте сумму <b>${amount}</b> и нажмите «Оплатить».`,
      rows: [[{ ...urlButton(`💳 Оплатить ${amount}`, o.statusUrl), tone: "positive" }]],
    };
  }
  return {
    text: `💳 <b>К оплате ${amount}</b>\n\nОткроется страница Т‑Банка: заплатите картой или по СБП. Оплату увидим сами, скриншот не нужен.`,
    rows: [
      ...(o.paymentUrl ? [[{ ...urlButton(`🔐 Оплатить ${amount}`, o.paymentUrl), tone: "positive" as const }]] : []),
      [urlButton("📊 Статус заказа", o.statusUrl)],
    ],
  };
}

/**
 * Оплату подготовить не вышло. Причину называем, только если её сказал наш
 * сервер человеческими словами. Чинится повтором — снова способы; не чинится
 * (геймпасс, срок, бонус) — собрать заново, иначе человек ходит по кругу.
 */
export function paymentFailedScreen(error: unknown, o: { intentId: string; afterEmail: boolean }): FlowScreen {
  const code = error instanceof BotPaymentApiError ? error.code : null;
  const reason = code ? escapeHtml((error as BotPaymentApiError).message.trim().replace(/[.\s]+$/, "")) : null;
  const remembered = o.afterEmail ? " Почту запомнили, вводить её заново не нужно." : "";
  if (code === "PAYMENT_OPENING") {
    return {
      text: "⏳ <b>Оплата уже открывается</b>\n\nСсылка придёт сюда следующим сообщением. Не пришла — откройте статус заказа.",
      rows: [[{ ...statusButton, tone: "primary" }]],
    };
  }
  if (isTerminalBotPaymentError(error)) {
    return { text: `🔄 <b>Заказ нужно собрать заново</b>\n\n${reason}.`, rows: [[againButton]] };
  }
  return {
    text: `😕 <b>Оплата сейчас не открылась</b>\n\n${reason ? `${reason}. Выберите другой способ.` : "Деньги не списаны. Попробуйте ещё раз или выберите другой способ."}${remembered}`,
    rows: methodRows(o.intentId),
  };
}

/** Кнопка «Переводом» из старого сообщения: переводы больше не принимаем. */
export const transferClosedScreen = (o: { intentId: string }): FlowScreen => ({
  text: "🏦 <b>Переводом заплатить больше нельзя</b>\n\nЗаплатите на сайте, картой или по СБП. Оплату увидим сами, скриншот не нужен.",
  rows: methodRows(o.intentId),
});

/** Прямой заказ или заявку закрыл менеджер. */
export const directClosedScreen = (o: { amount: number }): FlowScreen => ({
  text: `🔄 <b>Заказ на ${nf(o.amount)} R$ отменён</b>\n\nМожно собрать новый. Уже заплатили или это ошибка — напишите нам, разберёмся.`,
  rows: [[againButton]],
  support: paySupport,
});
