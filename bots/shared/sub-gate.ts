/* ─────────────────────────────────────────────────────────────────────────────
   Экран подписки — одни слова для TG и VK (13.12.2026, ревью пути клиента).

   Было: «После подписки бот точнее находит геймпассы по нику…» — неправда:
   поиск от подписки не зависит, и родители это чувствовали. Стало: честная
   причина (в канале статус заказа и сообщение, когда робуксы придут) и — если
   ник уже известен со страницы кода — результат проверки аккаунта ДО подписки.
   ───────────────────────────────────────────────────────────────────────── */

import { gateCheckSummary } from "./gamepass-quest";
import { gamepassAutocreateEnabled } from "./gamepass-autocreate-flag";
import { expectedGamepassPrice, planFromOwned, type OwnedPass } from "./gamepass-plan";
import { searchGamepassesByNick } from "./gamepass-search";

/** Зачем подписка — одной строкой, везде одинаково. */
export const SUB_GATE_WHY = "Там статус заказа и сообщение, когда робуксы придут.";

const nf = (n: number): string => n.toLocaleString("ru-RU");

/**
 * Текст экрана подписки после кода. `check`: `"checking"` — проверка идёт
 * (сообщение потом редактируется), строки — итог проверки, `null` — ника нет.
 */
export function subGateOrderText(opts: {
  code: string;
  denomination: number;
  nick?: string | null;
  check?: "checking" | string[] | null;
  channel: "tg" | "vk";
  /** VK: ссылка на сообщество строкой (кнопка-ссылка не всегда видна). */
  groupUrl?: string;
}): string {
  const { code, denomination, nick, check, channel } = opts;
  const vk = channel === "vk";
  const lines = [`📦 Заказ <b>${code}</b> · ${nf(denomination)} R$ — создан`, ""];
  if (check === "checking" && nick) lines.push(`🔎 Проверяем аккаунт <b>${nick}</b>…`, "");
  else if (Array.isArray(check) && check.length > 0) lines.push(...check, "");
  lines.push(
    `⭐ Последний шаг — подпишитесь на ${vk ? "наше сообщество" : "наш канал"} 👇 ${SUB_GATE_WHY}`,
    ...(vk && opts.groupUrl ? ["", opts.groupUrl, ""] : []),
    vk
      ? "Подпишетесь — бот продолжит сам. Не написал — нажмите «✅ Я вступил»."
      : "Подпишетесь — бот продолжит сам. Не написал — нажмите «✅ Я подписался — продолжить».",
  );
  return lines.join("\n");
}

/**
 * Проверка аккаунта для экрана подписки: те же строки, что в карточке
 * «Проверили аккаунт». Пусто — Roblox не ответил: экран обходится без них.
 */
export async function gateCheckLines(nick: string, denomination: number): Promise<string[]> {
  try {
    const outcome = await searchGamepassesByNick(nick, expectedGamepassPrice(denomination));
    if (outcome.status === "user_not_found") {
      return [`🤷 Аккаунта <b>${nick}</b> на Roblox нет — после подписки поправим ник.`];
    }
    const owned: OwnedPass[] = outcome.status === "no_gamepasses"
      ? []
      : outcome.all.map((g) => ({ gamepassId: String(g.gamepassId), name: g.name, price: g.robux, image: g.image ?? null, isForSale: true }));
    return gateCheckSummary({
      nick,
      amount: denomination,
      plan: planFromOwned(denomination, owned),
      owned,
      gamesVisibility: outcome.games?.visibility,
      account: { ...outcome.account, gamesCount: outcome.games?.count ?? null },
      keyEnabled: gamepassAutocreateEnabled(),
    });
  } catch (err) {
    console.warn("[sub-gate] проверка аккаунта не удалась:", err instanceof Error ? err.message : err);
    return [];
  }
}
