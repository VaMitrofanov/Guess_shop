/* ─────────────────────────────────────────────────────────────────────────────
   Оплата прямого заказа в ботах: выбор способа, чек, реквизиты, отказы (27.12.2026).

   Один экран — один шаг. Слова «эквайринг», «заявка», «некорректный» остаются у
   нас, а клиент видит «картой или СБП», «заказ» и что сделать дальше. Чужая
   ошибка (сайт не ответил, сеть) человеку не показывается: раньше он получал
   «❌ Payment API HTTP 502».
   ───────────────────────────────────────────────────────────────────────── */

import { BotPaymentApiError, isTerminalBotPaymentError } from "../bot-payment-api";
import { escapeHtml } from "../notify";
import { fmtRub } from "../retail-pricing";
import { nf, stepLines } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";

const site = (): string => (process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru").replace(/\/$/, "");
/** Выбор способа или ввод почты — согласие с офертой; ссылки обязаны стоять рядом. */
const legalLine = (lead: string): string =>
  `${lead}, вы принимаете <a href="${site()}/legal/offer">оферту</a> и <a href="${site()}/legal/policy">политику конфиденциальности</a>.`;
const statusButton: FlowButton = { id: FLOW.status, label: "📊 Статус заказа", tone: "secondary" };
const againButton: FlowButton = { id: FLOW.startDirect, label: "💎 Собрать заново", tone: "positive" };
const paySupport = { label: "💬 Написать нам", reason: "payment" };

/** Три способа. Сайт первым: там всё уже заполнено. */
const methodRows = (intentId: string): FlowButton[][] => [
  [{ id: FLOW.directPaySite(intentId), label: "🌐 Оплатить на сайте", tone: "positive" }],
  [
    { id: FLOW.directPayCard(intentId), label: "💳 Картой или СБП", tone: "primary" },
    { id: FLOW.directPayTransfer(intentId), label: "🏦 Переводом", tone: "secondary" },
  ],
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
  method: "SITE" | "BOT_ACQUIRING" | "MANUAL_TRANSFER";
  amountKopecks: number;
  statusUrl: string;
  paymentUrl?: string | null;
  manual?: { bank: string; recipient: string; phone: string } | null;
}): FlowScreen {
  const amount = fmtRub(o.amountKopecks / 100);
  if (o.method === "MANUAL_TRANSFER" && o.manual) {
    return {
      text: [
        `🏦 <b>Переведите ровно ${amount}</b>`,
        "",
        `Банк: <b>${escapeHtml(o.manual.bank)}</b>`,
        `Получатель: <b>${escapeHtml(o.manual.recipient)}</b>`,
        `Телефон: <code>${escapeHtml(o.manual.phone)}</code>`,
        "",
        "📸 Потом пришлите сюда скриншот чека. Менеджер увидит оплату — и заказ пойдёт в работу.",
      ].join("\n"),
      rows: [
        [
          { id: "copy", label: "📋 Телефон", copy: o.manual.phone },
          { id: "copy", label: "📋 Сумма", copy: String(o.amountKopecks / 100) },
        ],
        [urlButton("📊 Статус заказа", o.statusUrl)],
      ],
    };
  }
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
  if (code === "MANUAL_CHOSEN" || code === "TBANK_CHOSEN") {
    const manual = code === "MANUAL_CHOSEN";
    return {
      text: manual
        ? "🏦 <b>Этот заказ уже ждёт ваш перевод</b>\n\nРеквизиты покажем ещё раз. Хотите заплатить иначе — напишите нам, поменяем."
        : "💳 <b>Оплата картой для этого заказа уже открыта</b>\n\nОткроем её ещё раз. Хотите заплатить иначе — напишите нам, поменяем.",
      rows: [[manual
        ? { id: FLOW.directPayTransfer(o.intentId), label: "🏦 Показать реквизиты", tone: "positive" }
        : { id: FLOW.directPayCard(o.intentId), label: "💳 Открыть оплату", tone: "positive" }]],
      support: paySupport,
    };
  }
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

const sendReceipt = "Пришлите сюда скриншот чека — фотографией";

/** Менеджер прислал QR: подпись под ним. */
export const payByQrScreen = (o: { amount: number; rublePrice: number }): FlowScreen => ({
  text: [
    `💳 <b>Оплата заказа на ${nf(o.amount)} R$</b>`,
    "",
    ...stepLines(["Отсканируйте QR в приложении банка", `Переведите ровно <b>${fmtRub(o.rublePrice)}</b>`, sendReceipt]),
  ].join("\n"),
  rows: [[statusButton]],
});

/** Менеджер прислал реквизиты своими словами. */
export const payByDetailsScreen = (o: { amount: number; details: string }): FlowScreen => ({
  text: [
    `💳 <b>Оплата заказа на ${nf(o.amount)} R$</b>`,
    "",
    `<code>${escapeHtml(o.details.trim())}</code>`,
    "",
    "📸 После перевода пришлите сюда скриншот чека фотографией.",
  ].join("\n"),
  rows: [[statusButton]],
});

/** Менеджер не нашёл оплату по скриншоту. */
export const payNotSeenScreen = (o: { details?: string | null } = {}): FlowScreen => ({
  text: [
    "🔎 <b>Пока не видим вашу оплату</b>",
    "",
    "Пришлите, пожалуйста, чек ещё раз — фотографией, чтобы были видны сумма и время.",
    ...(o.details ? ["", "Реквизиты на всякий случай:", `<code>${escapeHtml(o.details.trim())}</code>`] : []),
  ].join("\n"),
  support: paySupport,
});

/** Прямой заказ или заявку закрыл менеджер. */
export const directClosedScreen = (o: { amount: number }): FlowScreen => ({
  text: `🔄 <b>Заказ на ${nf(o.amount)} R$ отменён</b>\n\nМожно собрать новый. Уже заплатили или это ошибка — напишите нам, разберёмся.`,
  rows: [[againButton]],
  support: paySupport,
});
