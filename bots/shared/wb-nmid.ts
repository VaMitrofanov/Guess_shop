/**
 * Номер карточки WB (nmId), который помещается в нашу базу (12.12.2026).
 *
 * Колонки nmId — `int4`, предел 2 147 483 647. У карточки `1000code`
 * nmId 2401144806: запись такого заказа падала P2020 на каждом проходе синка,
 * и `syncCompleted` не доходил до остальных заказов пачки. Новые карточки WB
 * будут только с бо́льшими номерами. Такой номер в базу не пишем: у заказа
 * nmId = 0 (колонка обязательная), у отзыва и события риска — null. Карточку
 * узнаём по артикулу (`vendorCode`/`article`), как и раньше для `800code`.
 * Полное решение — миграция nmId → BigInt (затрагивает JSON-ответы TWA:
 * bigint не сериализуется), отдельной волной.
 */
export const PG_INT_MAX = 2_147_483_647;

export function fitsPgInt(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= PG_INT_MAX;
}

/** Для обязательной колонки: не влезает — 0. */
export function storableNmId(n: unknown): number {
  return fitsPgInt(n) ? n : 0;
}

/** Для необязательной колонки: не влезает — null. */
export function storableNmIdOrNull(n: unknown): number | null {
  return fitsPgInt(n) ? n : null;
}
