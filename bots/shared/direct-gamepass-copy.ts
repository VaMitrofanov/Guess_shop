/* ─────────────────────────────────────────────────────────────────────────────
   Строка про геймпасс на шаге бонуса прямого заказа — одна на TG и VK. Экраны
   самого геймпасса — `direct-plan.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { needsSplit, neededPassesText, passShortText } from "./gamepass-plan";

/** Шаг бонуса: что изменится в пассе, если взять бонус. */
export function bonusPassLine(totalAmount: number, amount: number, mark?: (text: string) => string): string {
  const without = needsSplit(amount) ? neededPassesText(amount) : passShortText(amount).replace("геймпасс ", "");
  return needsSplit(totalAmount)
    ? `С бонусом нужны ${neededPassesText(totalAmount, mark)} (без бонуса — ${without}).`
    : `С бонусом цена геймпасса — ${passShortText(totalAmount, mark).replace("геймпасс ", "")} (без бонуса — ${without}).`;
}
