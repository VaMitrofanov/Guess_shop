/**
 * Сколько прошло — словами. Две формы на все боты и обе админки: до 27.12.2026
 * таких функций было больше двадцати, и одно и то же ожидание в соседних экранах
 * читалось как «26 ч», «1 дн» и «1 дн 2 ч».
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Точно: «5 мин», «2 ч 14 мин», «3 дн 4 ч». Нулевой хвост не пишем. */
export function spanRu(ms: number): string {
  const min = Math.max(0, Math.round(ms / MINUTE));
  const [big, small, unit, sub] = min < 60 ? [min, 0, "мин", ""]
    : min < 24 * 60 ? [Math.floor(min / 60), min % 60, "ч", "мин"]
      : [Math.floor(min / 1440), Math.floor((min % 1440) / 60), "дн", "ч"];
  return small ? `${big} ${unit} ${small} ${sub}` : `${big} ${unit}`;
}

/** Коротко, одним числом: «5 мин», «26 ч», «3 дн». До двух суток — часами: «1 дн» скрыл бы полсуток. */
export function spanShort(ms: number): string {
  if (ms < HOUR) return `${Math.max(0, Math.floor(ms / MINUTE))} мин`;
  return ms < 2 * DAY ? `${Math.floor(ms / HOUR)} ч` : `${Math.floor(ms / DAY)} дн`;
}
