/**
 * Unified Roblox nickname → gamepass search for user-facing bots.
 *
 * The previous Phase-A implementation (TG + VK) filtered by `expectedPrice ±2`
 * inside the search and merged "user doesn't exist" with "user has no pass" into
 * the same empty-result error message. That meant a user with a real gamepass
 * priced wrong saw the same dead-end as a user whose place is private — and
 * neither could fix their problem.
 *
 * This module:
 *   1. Resolves the username → account (id, canonical nick, headshot), so we
 *      can detect "no such user on Roblox" separately.
 *   2. Lists every for-sale gamepass across ALL the user's games — public
 *      and closed (place inventory, see `roblox-owned-games.ts`) — with no
 *      price-based filtering.
 *   3. Tags each result with `isPriceMatch` (|robux − expectedPrice| ≤ 2),
 *      so the caller renders the matching/non-matching split.
 *
 * Result is a discriminated union: `user_not_found` / `no_gamepasses` / `ok`.
 * The same shape is used by TG and VK clients — only the rendering differs.
 */

import {
  robloxProfileById,
  searchGamepassesByNickRouted,
  type GamepassSearchResult,
} from "./roblox";
import type { GamesVisibility } from "./roblox-owned-games";
import type { OwnedPass } from "./gamepass-plan";

interface AnnotatedGamepass extends GamepassSearchResult {
  /** `Math.abs(robux − expectedPrice) ≤ PRICE_MATCH_TOLERANCE`. */
  isPriceMatch: boolean;
}

/**
 * Видны ли игры аккаунта; `undefined` — старый мост, различить нельзя.
 * `account` — аватар и дата создания для карточки «Проверили аккаунт» (13.12.2026).
 */
type GamesInfo = {
  games?: { visibility: GamesVisibility; count: number };
  account?: { avatarUrl: string | null; created: string | null };
};

export type GamepassSearchOutcome =
  | { status: "user_not_found"; nick: string;           expectedPrice: number }
  | ({ status: "no_gamepasses";  nick: string;           expectedPrice: number; userId: number } & GamesInfo)
  | ({ status: "ok";             nick: string;           expectedPrice: number; userId: number; all: AnnotatedGamepass[]; matches: AnnotatedGamepass[]; nonMatches: AnnotatedGamepass[] } & GamesInfo);

/** Same ±tolerance we used in Phase A — Roblox rounds prices, this preserves UX. */
const PRICE_MATCH_TOLERANCE = 2;

export async function searchGamepassesByNick(
  nick: string,
  expectedPrice: number,
): Promise<GamepassSearchOutcome> {
  // Routed, not direct: from the Russian host Roblox's API edge is unreachable,
  // and a direct call there answers "user_not_found" for every nick after a
  // ~90 s retry budget. `searchGamepassesByNickRouted` prefers the bridge and
  // only falls back to direct calls where Roblox is actually reachable.
  const { account, gamepasses: raw, games } = await searchGamepassesByNickRouted(nick);
  if (!account) {
    return { status: "user_not_found", nick, expectedPrice };
  }
  const userId = Number(account.id);
  // По нику Roblox не отдаёт дату создания — дочитываем по id (мост, ≤ 4 с).
  const byId = account.created ? null : await robloxProfileById(userId).catch(() => null);
  const accountFacts = {
    avatarUrl: account.avatarUrl ?? byId?.avatarUrl ?? null,
    created: account.created ?? byId?.created ?? null,
  };

  if (raw.length === 0) {
    return { status: "no_gamepasses", nick, expectedPrice, userId, games, account: accountFacts };
  }

  const annotated: AnnotatedGamepass[] = raw
    .filter(g => g.robux > 0)
    .map(g => ({ ...g, isPriceMatch: Math.abs(g.robux - expectedPrice) <= PRICE_MATCH_TOLERANCE }))
    // Best (closest to expected price) first — useful for both price-match and
    // wrong-price branches so the caller can `.slice(0, 5)` and trust the order.
    .sort((a, b) => Math.abs(a.robux - expectedPrice) - Math.abs(b.robux - expectedPrice));

  const matches    = annotated.filter(g =>  g.isPriceMatch);
  const nonMatches = annotated.filter(g => !g.isPriceMatch);

  return { status: "ok", nick, expectedPrice, userId, all: annotated, matches, nonMatches, games, account: accountFacts };
}

/**
 * Пассы аккаунта в том виде, в каком их читает разбор плана (`gamepass-plan.ts`).
 * Поиск отдаёт только продающиеся пассы (мост фильтрует `isForSale !== false`).
 * Одна функция на оба бота (волна 2, 14.12.2026: были две одинаковые копии).
 */
export function ownedFromSearch(
  all: { gamepassId: number | string; name: string; robux: number; image?: string | null }[],
): OwnedPass[] {
  return all.map((g) => ({
    gamepassId: String(g.gamepassId),
    name: g.name,
    price: g.robux,
    image: g.image ?? null,
    isForSale: true,
  }));
}
