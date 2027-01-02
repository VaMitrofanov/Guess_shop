/**
 * Ключи точного поиска в базе (27.12.2026).
 *
 * `{ equals, mode: "insensitive" }` в Postgres превращается в ILIKE: индекс не работает, а `_` и `%`
 * в строке значат «любой символ» — ник `anya_2918` нашёл бы и чужого `anyaX2918`. Ников с `_` у нас
 * каждый третий. Поэтому ищем точно: коды в базе всегда в верхнем регистре, а для ников и имён база
 * сама держит столбец `…Lower` (`lower(…)`, вычисляемый) с индексом.
 */

/** Код карты или заказа: `WbCode.code`, `WbOrder.wbCode`. */
export const exactCode = (raw: string): string => raw.trim().toUpperCase();

/** Ник или имя: столбцы `robloxUsernameLower`, `probableNickLower`, `usernameLower`, `nickLower`, `buyerNameLower`. */
export const exactName = (raw: string): string => raw.trim().toLowerCase();
