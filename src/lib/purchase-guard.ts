/**
 * Прайс-гард выкупа (PLAN-gp-price-guard, инцидент 2026-07-12): геймпасс
 * покупается ТОЛЬКО по цене, совпадающей с ожидаемой по номиналу заказа.
 * Клиент, поднявший цену пасса после приёма ботом, раньше получал выкуп по
 * live-цене без сверки (TOCTOU) — заказ на 500 закрылся покупкой за 1143.
 *
 * Формула и допуск:
 * expected = ceil(amount / 0.7), допуск ±PRICE_TOL. Для DIR-заказов amount
 * уже включает бонус (totalAmount), для WB/Avito amount = номинал.
 */
import { expectedGamepassPrice } from "../../bots/shared/gamepass-plan";

export const PRICE_TOL = 2;

/**
 * Формула одна на весь проект и живёт в `bots/shared/gamepass-plan.ts`: там же
 * считается, какие пассы просить создать. Разойдясь, гард начал бы отвергать
 * ровно те пассы, которые сам же и заказал.
 */
export { expectedGamepassPrice } from "../../bots/shared/gamepass-plan";

export function checkGamepassPrice(
  amount: number,
  livePrice: number,
  userBasePrice?: number | null,
): { ok: boolean; expected: number } {
  const expected = expectedGamepassPrice(amount);
  // Сверяем цену, которую поставил продавец: региональная скидка покупателя её не меняет.
  const validationPrice = Number.isFinite(userBasePrice) && Number(userBasePrice) > 0
    ? Number(userBasePrice)
    : livePrice;
  return { ok: Math.abs(validationPrice - expected) <= PRICE_TOL, expected };
}

/**
 * Продавец пасса должен совпадать с подтверждённым ником заказа
 * (case-insensitive, как seller-check автовыкупа). Нет данных — не блокируем.
 */
export function sellerMatchesOrder(
  orderNick: string | null | undefined,
  creatorName: string | null | undefined,
): boolean {
  if (!orderNick || !creatorName) return true;
  return orderNick.toLowerCase() === creatorName.toLowerCase();
}
