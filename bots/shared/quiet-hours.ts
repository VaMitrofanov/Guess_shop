const mskHour = (now: number): number => new Date(now + 3 * 3600_000).getUTCHours();

/** 🌙 Тихие часы напоминаний покупателю (15.11.2026): с 22:00 до 9:00 МСК не пишем —
 *  ночные пуши детям — частая причина блокировки бота. Напоминание уйдёт утром. */
export function isBuyerQuietHourMsk(now = Date.now()): boolean {
  const hour = mskHour(now);
  return hour >= 22 || hour < 9;
}

/** Ночь менеджеров (23:00–09:00 МСК): их не дёргаем и «скоро ответим» клиенту не обещаем. */
export function isNightMsk(now: Date | number = Date.now()): boolean {
  const hour = mskHour(+now);
  return hour >= 23 || hour < 9;
}

/** Ближайшие девять утра по Москве — это 06:00 UTC. */
export function nextMorningMsk(now = Date.now()): number {
  const nine = new Date(now).setUTCHours(6, 0, 0, 0);
  return nine > now ? nine : nine + 86_400_000;
}
