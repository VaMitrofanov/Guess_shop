/**
 * Какие права просить у ключа — ОДИН набор для всех (12.12.2026, владелец).
 *
 * «game-pass → write / universe → write, остальное нахуй не нужно». До 12.12
 * набор зависел от проверки ника: игры видны — только game-passes (read и
 * write), скрыты — плюс `user.inventory-item:read`, нет — плюс `universe:write`.
 * Три разных инструкции запутали 3 из 3 клиентов 11.12. Двое выбрали
 * `universe.commerce-product` вместо `universe`, третий — набор с инвентарём,
 * и ни один ключ не сработал.
 *
 * Теперь всем одно и то же:
 *   • game-passes → `game-pass:write` — создать пасс;
 *   • universe → `universe:write` — создать игру, если своей нет или её не видно.
 * `game-pass:read` не нужен: ключ покупателя 11.12 с ровно этими
 * двумя строками сам создал игру и пасс. Видна открытая игра — пасс ставим в
 * неё, лишняя игра на аккаунте не появляется (`resolveOrCreateUniverseDirect`).
 */
import type { GamesVisibility } from "./roblox-owned-games";

/** Права ключа — ровно эти две строки, в этом порядке. */
export const KEY_SCOPES = [
  { system: "game-passes", scope: "game-pass:write" },
  { system: "universe", scope: "universe:write" },
] as const;

/**
 * Единственное место, где написаны строки прав (волна 1, 12.12.2026). Тексты
 * ботов, сайта, ЛК и базы ИИ берут их отсюда — тест `key-scopes-source`
 * не даёт завести новую копию руками.
 */
export const GAMEPASS_WRITE = KEY_SCOPES[0].scope;
export const UNIVERSE_WRITE = KEY_SCOPES[1].scope;
/** Соседняя строка, которую отмечают по ошибке вместо write. */
export const GAMEPASS_READ = "game-pass:read";

/* ── Какие права стоят в ключе ─────────────────────────────────────────── */

export interface KeyScope {
  name: string;
  operations: string[];
}

export interface KeyScopeFacts {
  /** Есть `game-pass:write` — пасс создать можно. */
  gpWrite: boolean;
  /** Есть `game-pass:read` (без write — «отмечена не та строка»). */
  gpRead: boolean;
  /** Выбран `legacy-game-passes` (он не умеет ничего). */
  gpLegacy: boolean;
  /** Есть `universe:write` — игру создать можно. */
  universeWrite: boolean;
  /** Похожие на universe, но не те: legacy-universes, universe.commerce-product… */
  wrongUniverse: string[];
  /**
   * Права с точкой целиком, как на плашке: `universe.audience-restriction:write`.
   * Их отмечают в рамке самого блока universe — блок у ключа уже есть.
   */
  dotted: string[];
  /** Для админа: «game-pass:write, universe:write». */
  summary: string;
}

const isGamePass = (name: string) => /^game-?pass(es)?$/i.test(name);
const isUniverse = (name: string) => /^universes?$/i.test(name);

export function keyScopeFacts(scopes: KeyScope[]): KeyScopeFacts {
  const has = (pred: (n: string) => boolean, op: string) =>
    scopes.some((s) => pred(s.name) && s.operations.includes(op));
  const wrongUniverse = scopes
    .filter((s) => /universe/i.test(s.name) && !isUniverse(s.name))
    .map((s) => s.name);
  return {
    gpWrite: has(isGamePass, "write"),
    gpRead: has(isGamePass, "read"),
    gpLegacy: scopes.some((s) => /^legacy-game-?pass/i.test(s.name)),
    universeWrite: has(isUniverse, "write"),
    wrongUniverse: [...new Set(wrongUniverse)],
    dotted: scopes.filter((s) => /^universe\./i.test(s.name)).flatMap((s) => s.operations.map((op) => `${s.name}:${op}`)),
    summary: scopes.length
      ? scopes.map((s) => `${s.name}:${s.operations.join("+") || "—"}`).join(", ")
      : "прав нет",
  };
}

/** Права из списка `имя:операция` (`keyScopes` исхода, `RobloxApiKey.scopes`). `null` — списка нет. */
export function factsFromList(list: readonly string[] | null | undefined): KeyScopeFacts | null {
  if (!list) return null;
  const byName = new Map<string, string[]>();
  for (const item of list) {
    const i = item.lastIndexOf(":");
    if (i <= 0) continue;
    const op = item.slice(i + 1);
    byName.set(item.slice(0, i), [...(byName.get(item.slice(0, i)) ?? []), ...(op && op !== "—" ? [op] : [])]);
  }
  return keyScopeFacts([...byName].map(([name, operations]) => ({ name, operations })));
}

/** Оба права на месте — чинить нечего. */
export const keyComplete = (facts: Pick<KeyScopeFacts, "gpWrite" | "universeWrite"> | null | undefined): boolean =>
  Boolean(facts?.gpWrite && facts.universeWrite);

/**
 * Второе право ключа. Тип сохранён ради совместимости экранов: ответ теперь
 * всегда один — `universe`.
 */
export type KeyExtraScope = "universe";

export function keyExtraScope(_visibility?: GamesVisibility | null): KeyExtraScope {
  return "universe";
}

/**
 * Одна строка «почему ключ» под результатом проверки ника. Владелец 11.12.2026:
 * «обязательно — ключ можно создать с телефона, прямо из приложения».
 */
export function keyPitch(visibility: GamesVisibility | null | undefined, form: "вы" | "ты"): string {
  const vy = form === "вы";
  const send = vy ? "Пришлёте" : "Пришлёшь";
  const phone = "Ключ делается прямо с телефона, в приложении Roblox";
  if (visibility === "none") {
    return `${send} один ключ из Roblox — создадим ${vy ? "вам" : "тебе"} игру и пасс нужной цены сами. ${phone}: компьютер и Studio не нужны. Пароль не нужен · минута.`;
  }
  return `${send} один ключ из Roblox — создадим пасс нужной цены и поставим в продажу, а если игры не видно — создадим и её. ${phone}. Пароль не нужен · минута.`;
}

/** Короткая помощь при оформлении, когда у покупателя ещё нет пасса. */
export const KEY_FIRST_HELP = `Выберите «Сделайте за меня». С телефона создайте один ключ Roblox с двумя разрешениями: ${KEY_SCOPES[1].system} → write для создания плейса и ${KEY_SCOPES[0].system} → write для создания геймпасса. Пароль не нужен. Если геймпасс уже готов, пришлите его ID или ссылку.`;
