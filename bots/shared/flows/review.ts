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
