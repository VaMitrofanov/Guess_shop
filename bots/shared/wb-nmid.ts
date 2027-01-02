/**
 * Номер карточки WB (nmId) из ответа Wildberries — в базу.
 *
 * Номера давно длиннее int4: у `1000code` это 2401144806. С 27.12.2026 столбцы `nmId` — `double
 * precision` (в Prisma `Float`): целые до 2^53 хранятся точно, а в JS это обычное число. Не целое,
 * отрицательное или пустое в базу не пишем: у заказа 0 (столбец обязательный), у отзыва null.
 */
export function storableNmIdOrNull(n: unknown): number | null {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Для обязательного столбца: номера нет — 0. */
export function storableNmId(n: unknown): number {
  return storableNmIdOrNull(n) ?? 0;
}
