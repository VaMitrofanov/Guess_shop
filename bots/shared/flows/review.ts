/* ─────────────────────────────────────────────────────────────────────────────
   Ответы про бонус за отзыв — одни на TG и ВК (27.12.2026).

   Без базы и отправки: модуль берёт и сайт (`review-claim.ts` сверяет отзыв с
   Wildberries для обоих ботов).
   ───────────────────────────────────────────────────────────────────────── */

import { REVIEW_BONUS_AMOUNT } from "../review-bonus-const";
import { escapeReviewReason } from "../review-reject";
import { FLOW, type FlowScreen } from "./screen";

/** Отзыв приняли, бонус уже на счёте. */
export const reviewBonusScreen = (expiry: Date): FlowScreen => ({
  text: [
    `🎁 <b>Дарим вам ${REVIEW_BONUS_AMOUNT} R$ за отзыв. Спасибо!</b>`,
    "",
    `Бонус сам добавится к следующей прямой покупке. Действует до <b>${expiry.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Moscow" })}</b>.`,
  ].join("\n"),
  rows: [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }]],
});

const buyRow: FlowScreen["rows"] = [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }]];
const day = (at: Date): string => at.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Moscow" });

/** Отзыв прислали, а заказ ещё не выкуплен. */
export const reviewEarlyScreen = (): FlowScreen => ({
  text: "⏳ <b>Заказ ещё в работе</b>\n\nКак выкупим — сразу напишем.",
  rows: [[{ id: FLOW.status, label: "📊 Мой заказ", tone: "primary" }]],
});

/** Бонус за этот отзыв человек уже получил. */
export function reviewHadBonusScreen(o: { grantedAt?: Date | null; expiresAt?: Date | null; balance?: number } = {}): FlowScreen {
  const left = o.balance && o.balance > 0
    ? `На счёте <b>${o.balance} R$</b>${o.expiresAt ? `, действуют до <b>${day(o.expiresAt)}</b>` : ""}. Сами добавятся к следующей прямой покупке.`
    : "";
  return {
    text: [
      "🎁 <b>Бонус за этот отзыв уже начислен</b>",
      ...(o.grantedAt || left ? ["", [o.grantedAt ? `${REVIEW_BONUS_AMOUNT} R$ пришли ${day(o.grantedAt)}.` : "", left].filter(Boolean).join(" ")] : []),
    ].join("\n"),
    rows: buyRow,
  };
}

/** Прислали скриншот, а выкупленного заказа без отзыва нет. */
export const reviewNothingScreen = (): FlowScreen => ({
  text: "📸 <b>Скриншот получили</b>\n\nВыкупленного заказа, который ждёт отзыва, пока нет. Есть вопрос? Напишите его словами — ответим здесь.",
});

/** Кнопка из старых сообщений. Новых бонусов не обещаем: приглашение ведёт сразу на Wildberries. */
export const reviewHintScreen = (): FlowScreen => ({
  text: "📸 <b>Обещали вам бонус за отзыв?</b>\n\nПришлите скриншот отзыва фотографией — проверим. Просто оставили отзыв — спасибо, присылать ничего не нужно.",
  rows: [[{ id: FLOW.status, label: "📊 Мой заказ", tone: "secondary" }]],
});

/** Скриншот пора прислать заново: прошлый уже не держим. */
export const reviewAgainScreen = (): FlowScreen => ({
  text: "📸 <b>Пришлите скриншот отзыва ещё раз</b>\n\nФотографией, а не файлом.",
});

/** ВК не отдал картинку. */
export const reviewPhotoLostScreen = (): FlowScreen => ({
  text: "📸 <b>Скриншот не открылся</b>\n\nПришлите его ещё раз фотографией. Не получается — напишите сюда словами, поможем.",
});

export const REVIEW_CHECKING_TEXT = "🔎 Проверяем ваш отзыв на Wildberries…";

/** Скриншот смотрит человек: сверить не вышло. */
export const reviewByHandScreen = (): FlowScreen => ({
  text: "📸 <b>Скриншот получили, спасибо!</b>\n\nМенеджер посмотрит его и ответит здесь.",
});

/** Скриншот пришёл от человека, которого у нас нет. */
export const reviewWhoScreen = (): FlowScreen => ({
  text: "📸 <b>Скриншот получили, а заказа здесь пока не видим</b>\n\nПришлите код с карты или ник в Roblox — менеджер найдёт заказ и ответит.",
});

/** Отзыв сверили с Wildberries, но сами бонус не начислили: чего не хватило. */
export function reviewUnpaidText(why: "none" | "text" | "photo" | "both" | "other"): string {
  switch (why) {
    case "none":
      return "📸 <b>Скриншот получили, а отзыва на Wildberries пока не видим</b>\n\nОтзывы там иногда появляются с задержкой — менеджер проверит. Если это вопрос, а не отзыв, напишите его словами.";
    case "text":
    case "photo":
    case "both":
      return `📸 <b>Нашли ваш отзыв, но в нём нет ${why === "text" ? "текста" : why === "photo" ? "фото" : "текста и фото"}</b>\n\nМенеджер посмотрит его и ответит здесь.`;
    case "other":
      return reviewByHandScreen().text;
  }
}

/** Ответ после сверки: слова считает `review-claim.ts`, у ВК — сайт. */
export const reviewAnswerScreen = (text: string, granted: boolean): FlowScreen => ({ text, ...(granted ? { rows: buyRow } : {}) });

/** Скриншот отзыва не подошёл: почему и что прислать. `reason` — словами менеджера. */
export const reviewRejectedScreen = (reason: string): FlowScreen => ({
  text: [
    "📸 <b>Этот скриншот не подошёл</b>",
    "",
    `${escapeReviewReason(reason.trim().replace(/[.\s]+$/, ""))}.`,
    "",
    `Пришлите другой — бонус <b>${REVIEW_BONUS_AMOUNT} R$</b> по-прежнему ждёт вас.`,
  ].join("\n"),
  support: { label: "💬 Нужна помощь?", reason: "review_rej" },
});
