/* ─────────────────────────────────────────────────────────────────────────
   Публичные чтения Roblox — одно место для адресов и разбора ответов.

   Раньше сайт (`src/lib/roblox.ts`) и боты (`bots/shared/roblox.ts`) держали
   свои копии: кто такой ник, профиль по id, аватар, карточка пасса. Фикс в
   одной копии не доезжал до другой — две правды о цене и владельце пасса
   (находка №7 ультра-ревью 12.12.2026).

   Модуль без зависимостей: транспорт приходит снаружи. У ботов — свой `rFetch`
   (30 с × 3 попытки, CSRF), у сайта — короткий (8 с × 3: покупатель ждёт
   ответа на странице). Бюджеты разные намеренно, правила чтения — одни.
   Мост (`VALIDATOR_SOURCE_URL`) — уровнем выше: эти функции и есть то, что
   мост выполняет у себя.
   ───────────────────────────────────────────────────────────────────────── */

import type { JsonGet } from "./roblox-owned-games";

/** Ответ транспорта: `null` — сеть не ответила вовсе. */
type JsonResponse = NonNullable<Awaited<ReturnType<JsonGet>>>;

export type RobloxHttp = {
  getJson: JsonGet;
  postJson: (url: string, body: unknown) => Promise<JsonResponse | null>;
};

export type RobloxUserByName = {
  id: number;
  name: string;
  displayName: string;
  /** Как спросили — Roblox возвращает его в ответе по нику. */
  requestedName: string;
};

export type RobloxUserById = {
  id: number;
  name: string;
  displayName: string;
  description: string | null;
  created: string | null;
};

/** Карточка пасса из `product-info` — единственного живого источника по одному пассу. */
export type GamepassCard = {
  id: string;
  name: string;
  /** У снятого с продажи пасса Roblox отдаёт `PriceInRobux = null` → 0. */
  price: number;
  creatorId: number;
  creatorName?: string;
  isActive: boolean;
};

/** Ник → аккаунт. Забаненных Roblox не отдаёт (`excludeBannedUsers`). */
export async function readUserByName(http: RobloxHttp, username: string): Promise<RobloxUserByName | null> {
  const name = username.trim();
  if (!name) return null;
  const res = await http.postJson("https://users.roblox.com/v1/usernames/users", {
    usernames: [name],
    excludeBannedUsers: true,
  });
  const hit = res?.ok ? res.body?.data?.[0] : null;
  if (!hit?.id) return null;
  const canonical = String(hit.name ?? name);
  return {
    id: Number(hit.id),
    name: canonical,
    displayName: String(hit.displayName ?? canonical),
    requestedName: String(hit.requestedName ?? name),
  };
}

/** id → профиль. Переживает смену ника. */
export async function readUserById(http: RobloxHttp, userId: string | number): Promise<RobloxUserById | null> {
  const id = String(userId).trim();
  if (!/^\d+$/.test(id)) return null;
  const res = await http.getJson(`https://users.roblox.com/v1/users/${id}`);
  const d = res?.ok ? res.body : null;
  if (!d?.id || !d?.name) return null;
  return {
    id: Number(d.id),
    name: String(d.name),
    displayName: String(d.displayName ?? d.name),
    description: typeof d.description === "string" ? d.description : null,
    created: typeof d.created === "string" ? d.created : null,
  };
}

/** Круглый аватар 150×150 для карточки аккаунта. */
export async function readAvatarHeadshot(http: RobloxHttp, userId: string | number): Promise<string | null> {
  const res = await http.getJson(
    `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=true`,
  );
  const url = res?.ok ? res.body?.data?.[0]?.imageUrl : null;
  return typeof url === "string" ? url : null;
}

/** Разбор `product-info`; `null` — ответ не про пасс. */
export function parseGamepassCard(d: unknown, expectedId?: string): GamepassCard | null {
  const body = d as {
    TargetId?: unknown;
    Name?: string;
    PriceInRobux?: number | null;
    IsForSale?: boolean;
    Creator?: { Id?: number; CreatorTargetId?: number; Name?: unknown };
  } | null;
  if (!body?.TargetId || (expectedId && String(body.TargetId) !== expectedId)) return null;
  if (typeof body.IsForSale !== "boolean") return null;
  if (body.IsForSale && (!Number.isSafeInteger(body.PriceInRobux) || Number(body.PriceInRobux) <= 0)) return null;
  return {
    id: String(body.TargetId),
    name: body.Name ?? "Gamepass",
    price: body.PriceInRobux ?? 0,
    creatorId: body.Creator?.Id ?? body.Creator?.CreatorTargetId ?? 0,
    creatorName: typeof body.Creator?.Name === "string" ? body.Creator.Name : undefined,
    isActive: body.IsForSale,
  };
}

/**
 * Карточка пасса по id. Прежние источники мертвы — проверено с прод-хоста
 * 24.08 и ещё раз 12.12.2026: `game-passes/v1/game-passes/<id>` 404,
 * `economy…/details` 404, `catalog/items/details` 403 XSRF, `api.roblox.com`
 * не резолвится. Перебирать их значило ждать три таймаута ради `null`.
 */
export async function readGamepassCard(http: RobloxHttp, gamepassId: string): Promise<GamepassCard | null> {
  if (!/^\d+$/.test(gamepassId)) return null;
  const res = await http.getJson(`https://apis.roblox.com/game-passes/v1/game-passes/${gamepassId}/product-info`);
  return res?.ok ? parseGamepassCard(res.body, gamepassId) : null;
}
