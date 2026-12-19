/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ пришёл, а заказа у клиента нет (12.12.2026).

   Кейс ВК `vk.com/id816434737`: менеджер попросил ключ, клиентка прислала его,
   а бот ответил «нет заказа, который ждёт геймпасс» и выбросил ключ — заказ WB
   к её ВК ещё не был привязан (код она боту не присылала). Менеджер: «бот с ума
   сходит».

   Теперь:
   • ключ сохраняем на клиента как отложенный (`parked:no_order`) — воркер
     применит его сам, как только у клиента появится заказ, ждущий пасс;
   • менеджер на связи → клиенту «ключ получили, менеджер ответит», менеджеру —
     карточка с ником из ключа и самим ключом (владелец 12.12: ключ не секрет);
   • менеджера нет → просим код с карточки WB, ключ второй раз не нужен.

   13.12.2026 (пост «Игру и геймпасс создаём за вас»): ключ без заказа теперь
   присылают и те, кто пришёл из канала, — у них нет ни заказа, ни кода WB.
   • права проверяем сразу (`noOrderKeyCheck`): не хватает строки — говорим
     какой, тем же текстом, что и в заказе (`scopeHelp`), а не на заказе;
   • где взять заказ — код WB или «💎 Купить напрямую» прямо в боте;
   • клиента заводим в базе раньше ключа (бот делает это в обработчике),
     иначе ключ новичка не к кому было сохранить.
   ───────────────────────────────────────────────────────────────────────── */

import { keyCreateVerdict } from "./gamepass-create-messages";
import { scopeHelp } from "./no-place";

/** Причина отложенного ключа, когда заказа ещё нет. */
export const NO_ORDER_PARK_REASON = "no_order";

/** Что показала проверка ключа без заказа (`verifyGamePassKey*` — без создания пасса). */
export type NoOrderKeyCheck =
  /** Права в порядке: пасс по этому ключу создастся. */
  | { kind: "ok" }
  /** Не хватает строки прав — код вердикта для `scopeHelp`. */
  | { kind: "scope"; code: string }
  /** Ключ Roblox не узнал или он выключен. */
  | { kind: "dead"; code: "bad_key" | "key_disabled" }
  /** Проверить не вышло (сеть, мост) — проверим на заказе. */
  | { kind: "unknown" };

const SCOPE_CODES = new Set(["bad_scope", "bad_scope_write", "scope_wrong_universe", "no_universe", "games_hidden"]);

export function noOrderKeyCheck(result: { ok: boolean; error?: string } | null | undefined): NoOrderKeyCheck {
  if (!result || typeof result.ok !== "boolean") return { kind: "unknown" };
  if (result.ok) return { kind: "ok" };
  const code = result.error ?? "";
  if (SCOPE_CODES.has(code)) return { kind: "scope", code };
  if (code === "bad_key" || code === "key_disabled") return { kind: "dead", code };
  return { kind: "unknown" };
}

/**
 * Проверка ключа без заказа — одна на TG и ВК. Ник из ключа не достали (ключ
 * обрезан при копировании, мост молчит) — всё равно проверяем: битый ключ иначе
 * ходил бы по кругу «пришлите ключ ещё раз» (ревью 13.12.2026). `verify` —
 * `verifyGamePassKeyBridgeFirst`: передаём снаружи, чтобы сюда не тянуть клиент
 * Roblox (файл читает и сайт).
 */
export async function checkKeyWithoutOrder(
  key: string,
  nick: string | null,
  verify: (params: { apiKey: string; username?: string }) => Promise<{ ok: boolean; error?: string }>,
): Promise<NoOrderKeyCheck> {
  const result = await verify(nick ? { apiKey: key, username: nick } : { apiKey: key }).catch(() => null);
  return noOrderKeyCheck(result);
}

/** Где взять заказ: код WB или покупка прямо в боте (кнопка меню TG и ВК). */
export const NO_ORDER_WAYS =
  "Заказ с WB — пришлите код с карточки (7 букв и цифр). Купить здесь — кнопка «💎 Купить напрямую» в меню.";

/**
 * Клиенту, когда менеджера нет. `saved` — ключ лёг на клиента, `check` — что
 * сказал Roblox о правах (нет проверки — как раньше, без «права в порядке»).
 */
export function keyNoOrderBuyerText(input: { nick: string | null; saved: boolean; check?: NoOrderKeyCheck }): string {
  const acc = input.nick ? ` (аккаунт ${input.nick})` : "";
  const check = input.check ?? { kind: "unknown" as const };
  if (check.kind === "dead") return `🔑 ${keyCreateVerdict(check.code).text}`;
  if (!input.saved) {
    return `🔑 Ключ получили, но заказ к нему пока не нашли.\n\n${NO_ORDER_WAYS} Потом пришлите ключ ещё раз.`;
  }
  if (check.kind === "scope") {
    const help = scopeHelp(check.code, "вы");
    const gamepassFix = check.code === "bad_scope" || check.code === "bad_scope_write";
    return [
      `🔑 Ключ сохранили${acc}, но в нём не хватает права.`,
      "",
      help.lead,
      ...help.steps.map((step, i) => `${i + 1}. ${step}`),
      // Строка game-pass не та — вторую, universe, клиент часто тоже пропускает:
      // одной фразой, чтобы не ходить по кругу «добавил одно — просим другое».
      ...(gamepassFix ? ["", "И проверьте вторую строку — universe → write: она нужна, чтобы создать игру."] : []),
      "",
      "Ключ заново присылать не нужно: права проверим сами, когда придёт заказ.",
      NO_ORDER_WAYS,
    ].join("\n");
  }
  return [
    `🔑 Ключ сохранили${acc}${check.kind === "ok" ? " — права в порядке" : ""}.`,
    "",
    `Заказ к нему пока не нашли. ${NO_ORDER_WAYS}`,
    "",
    "Игру и геймпасс создадим этим ключом сами — второй раз ключ присылать не нужно.",
  ].join("\n");
}

const esc = (s: string) => s.replace(/[<>&]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"));

/** Менеджеру в «Действия» (HTML Telegram), когда клиента ведёт он. */
export function keyNoOrderAdminText(input: {
  via: "tg-bot" | "vk-bot";
  buyer: string;
  nick: string | null;
  key: string;
  saved: boolean;
}): string {
  return [
    `🔑 <b>Ключ без заказа</b> — ${input.via === "tg-bot" ? "TG" : "ВК"} ${esc(input.buyer)}${input.nick ? ` · аккаунт <code>${esc(input.nick)}</code>` : ""}`,
    "Заказ WB к клиенту не привязан, клиенту бот ответил «ключ получили, менеджер на связи».",
    input.saved
      ? "Ключ сохранён: как только у клиента появится заказ (пришлёт код WB или вы привяжете заказ), пасс создастся сам."
      : "Ключ не сохранён — ник из ключа не узнали. Вставьте его в заказ руками (TWA → «Ключ покупателя»).",
    `Ключ: <code>${esc(input.key.trim())}</code>`,
  ].join("\n");
}
