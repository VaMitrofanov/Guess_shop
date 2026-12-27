/* ─────────────────────────────────────────────────────────────────────────────
   Вход на сайт через Telegram-бота: вопрос, итог и отказы (27.12.2026).
   Сам вход — `telegram-web-login.ts`, привязка по ссылке из кабинета — `bot-bind.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { urlButton, type FlowScreen } from "./screen";

/** `approve` — payload кнопки «Да, войти», `url` — вход прямо в браузере Telegram. */
export const loginAskScreen = (o: { approve: string; url: string }): FlowScreen => ({
  text: [
    "🔐 <b>Это вы входите на сайт RobloxBank?</b>",
    "",
    "Нажмите «Да, войти» и вернитесь в браузер — кабинет откроется сам.",
    "",
    "Ссылку прислал кто-то другой? Не нажимайте: так он попадёт в ваш кабинет.",
  ].join("\n"),
  rows: [[{ id: o.approve, label: "✅ Да, войти", tone: "positive" }], [{ ...urlButton("🌐 Открыть кабинет здесь", o.url), tone: "secondary" }]],
});

export const loginDoneScreen = (): FlowScreen => ({
  text: "✅ <b>Готово, вы вошли</b>\n\nВернитесь в браузер — кабинет уже открыт.",
});

export const loginStaleScreen = (): FlowScreen => ({
  text: "🔄 <b>Этот вход уже не действует</b>\n\nНажмите «Telegram» на сайте ещё раз.",
});

export const loginFailedScreen = (): FlowScreen => ({
  text: "⚠️ <b>Не получилось подготовить вход</b>\n\nПопробуйте ещё раз через минуту.",
  support: { label: "💬 Не получается войти", reason: "general" },
});

/** Уже вошёл на сайт другим способом и добавляет Telegram. */
export const linkAskScreen = (url: string): FlowScreen => ({
  text: "🔗 <b>Привязать этот Telegram к вашему кабинету?</b>\n\nСтатус заказов будет приходить сюда. Кнопка действует 5 минут.",
  rows: [[{ ...urlButton("✅ Привязать Telegram", url), tone: "positive" }]],
});

/** Больше пяти «Старт» за минуту. */
export const tooManyTriesScreen = (): FlowScreen => ({
  text: "⏳ <b>Слишком много попыток подряд</b>\n\nПодождите минуту и попробуйте ещё раз.",
  support: { label: "💬 Нужна помощь", reason: "general" },
});
