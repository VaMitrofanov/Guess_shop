/* ─────────────────────────────────────────────────────────────────────────────
   Проверка формы шага, поднятого из базы (Волна 2, 14.12.2026).

   Шаги клиента пишутся в `WbSyncCursor` (`durable-map.ts`) и на старте бота
   поднимаются обратно. Строка из базы — чужие данные для роутера: битую или
   чужую форму не поднимаем, `DurableMap` такую строку удаляет. Здесь — общие
   проверки для шагов квеста (`quest-steps.ts`) и меню (`menu-steps.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import { MAX_SET_PARTS } from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";

export type Obj = Record<string, unknown>;

/** Сколько пассов аккаунта держим в шаге: больше — чужое или битое. */
export const MAX_OWNED = 1_000;
/** Сколько частей в плане (пассов на заказ). */
export const MAX_PARTS = MAX_SET_PARTS;

export const isObj = (raw: unknown): raw is Obj => Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
export const isWbCode = (raw: unknown): raw is string => typeof raw === "string" && /^[A-Z0-9-]{4,32}$/i.test(raw);
/** Целое больше нуля: номинал, сумма, цена пасса. */
export const isAmount = (raw: unknown): raw is number => typeof raw === "number" && Number.isInteger(raw) && raw > 0;
/** Целое не меньше нуля: бонус, скидка. */
export const isCount = (raw: unknown): raw is number => typeof raw === "number" && Number.isInteger(raw) && raw >= 0;
/** Конечное число не меньше нуля: цена в рублях или R$. */
export const isPrice = (raw: unknown): raw is number => typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
export const isPassId = (raw: unknown): raw is string => typeof raw === "string" && /^\d{1,20}$/.test(raw);
export const isNick = (raw: unknown): raw is string => typeof raw === "string" && raw.trim().length > 0 && raw.length <= 64;
/** Короткая строка: ссылка, название пасса, id платежа. */
export const isShortText = (raw: unknown, max = 300): raw is string => typeof raw === "string" && raw.length > 0 && raw.length <= max;

const VISIBILITY = new Set<GamesVisibility>(["ok", "hidden", "none", "error"]);

/** Видимость игр: знакомое слово, null или «нет поля» (undefined). Иное — битое. */
export function parseVisibility(raw: unknown): { ok: true; value: GamesVisibility | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  return typeof raw === "string" && VISIBILITY.has(raw as GamesVisibility)
    ? { ok: true, value: raw as GamesVisibility }
    : { ok: false };
}

/** Часть плана: пасс с id, ценой и номиналом. */
export function isPart(raw: unknown): boolean {
  return isObj(raw) && isPassId(raw.gamepassId) && isPrice(raw.price) && isAmount(raw.amount);
}

/** Пасс, который создадим: цена и номинал. */
export function isTarget(raw: unknown): boolean {
  return isObj(raw) && isAmount(raw.price) && isAmount(raw.amount);
}

/** Пасс аккаунта: id обязателен, цена — число или пусто (Roblox не всегда её отдаёт). */
export function isOwned(raw: unknown): boolean {
  return isObj(raw) && isPassId(raw.gamepassId) && (raw.price === null || raw.price === undefined || isPrice(raw.price));
}

/** Список частей плана (0…MAX_PARTS), каждая с id, ценой и номиналом. */
export function isPartList(raw: unknown, min = 0): boolean {
  return Array.isArray(raw) && raw.length >= min && raw.length <= MAX_PARTS && raw.every(isPart);
}

/** Пассы аккаунта (0…MAX_OWNED). */
export function isOwnedList(raw: unknown): boolean {
  return Array.isArray(raw) && raw.length <= MAX_OWNED && raw.every(isOwned);
}
