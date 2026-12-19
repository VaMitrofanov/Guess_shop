/* ─────────────────────────────────────────────────────────────────────────────
   🔎 Какие права стоят в ключе — спрашиваем у самого Roblox (12.12.2026).

   `POST apis.roblox.com/api-keys/v1/introspect {apiKey}` без авторизации
   отдаёт владельца ключа, список прав и `enabled`/`expired`. Удалённый или
   перевыпущенный ключ — HTTP 400. Проверено 12.12.2026 на прод-ключах.

   Зачем. 11.12 после выкатки 3 из 3 ключей с ошибкой были с правами «рядом»:
   двое выбрали `universe.commerce-product` вместо `universe`, третий —
   прежний набор с `user.inventory-item`. Бот угадывал причину по косвенным
   ответам Roblox. Один ответ шёл как «сбой связи», и бот писал «ключ принят,
   создадим сами». Теперь причину знаем точно и называем её покупателю.

   Права, которые мы просим (решение владельца 12.12.2026): ровно две строки,
   `game-pass → write` и `universe → write`. Ключ покупателя 11.12 с
   ровно этими двумя строками сам создал игру и пасс: `game-pass:read` не нужен.

   Правило безопасности: ответ introspect НИКОГДА не отвергает ключ, который
   сработал бы. «Ключ неизвестен» сам по себе ничего не решает: решает
   настоящий ответ Roblox на создание. Отрицательный вывод делаем, только когда
   Roblox ответил 200 и в списке прав точно нет нужного.
   ───────────────────────────────────────────────────────────────────────── */

import { createHash } from "node:crypto";

export interface KeyScope {
  name: string;
  operations: string[];
}

export type KeyIntrospection =
  | { status: "ok"; userId: string | null; scopes: KeyScope[] }
  /** Ключ есть, но выключен или истёк срок. */
  | { status: "disabled"; userId: string | null; scopes: KeyScope[] }
  /** Roblox такого ключа не знает: удалён, перевыпущен или вставлен не целиком. */
  | { status: "unknown" }
  /** Не дозвонились — ничего не знаем. */
  | { status: "network" };

const INTROSPECT_URL = "https://apis.roblox.com/api-keys/v1/introspect";
const CACHE_MS = 2 * 60_000;
const cache = new Map<string, { at: number; value: KeyIntrospection }>();

function cacheKey(apiKey: string): string {
  return createHash("sha256").update(apiKey.trim()).digest("hex");
}

/** Разбор ответа introspect — отдельно, чтобы закрепить тестом. */
export function parseIntrospection(httpStatus: number, body: unknown): KeyIntrospection {
  if (httpStatus === 400 || httpStatus === 401 || httpStatus === 404) return { status: "unknown" };
  if (httpStatus < 200 || httpStatus >= 300 || !body || typeof body !== "object") return { status: "network" };
  const b = body as { authorizedUserId?: unknown; scopes?: unknown; enabled?: unknown; expired?: unknown };
  const userId = b.authorizedUserId != null && /^\d{1,20}$/.test(String(b.authorizedUserId)) ? String(b.authorizedUserId) : null;
  const scopes: KeyScope[] = Array.isArray(b.scopes)
    ? b.scopes
        .filter((s): s is { name: unknown; operations?: unknown } => Boolean(s) && typeof s === "object")
        .map((s) => ({
          name: String(s.name ?? "").trim(),
          operations: Array.isArray(s.operations) ? s.operations.map((o) => String(o).trim().toLowerCase()) : [],
        }))
        .filter((s) => s.name)
    : [];
  if (b.enabled === false || b.expired === true) return { status: "disabled", userId, scopes };
  return { status: "ok", userId, scopes };
}

/** Спросить Roblox. Ключ не логируется; в кеше лежит только хеш ключа. */
export async function introspectApiKey(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KeyIntrospection> {
  const key = apiKey.trim();
  if (!key) return { status: "unknown" };
  const id = cacheKey(key);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value: KeyIntrospection;
  try {
    const res = await fetchImpl(INTROSPECT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: key }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => null);
    value = parseIntrospection(res.status, body);
  } catch {
    value = { status: "network" };
  }
  // «Не дозвонились» не кешируем: следующий вызов спросит снова.
  if (value.status !== "network") cache.set(id, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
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
  /** Похожие на universe, но не те строки: legacy-universes, universe.commerce-product… */
  wrongUniverse: string[];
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
    summary: scopes.length
      ? scopes.map((s) => `${s.name}:${s.operations.join("+") || "—"}`).join(", ")
      : "прав нет",
  };
}

/** Факты о правах — только когда Roblox точно ответил списком. */
export function factsOf(intro: KeyIntrospection | null | undefined): KeyScopeFacts | null {
  return intro && (intro.status === "ok" || intro.status === "disabled") ? keyScopeFacts(intro.scopes) : null;
}

/**
 * Права ключа строками `имя:операция` (`game-pass:write`) — для хранения в
 * `RobloxApiKey.scopes`. `null` — Roblox списком не ответил, хранить нечего.
 */
export function keyScopeList(intro: KeyIntrospection | null | undefined): string[] | null {
  if (!intro || (intro.status !== "ok" && intro.status !== "disabled")) return null;
  const list = intro.scopes.flatMap((s) => (s.operations.length ? s.operations.map((op) => `${s.name}:${op}`) : [`${s.name}:—`]));
  return [...new Set(list)].sort();
}
