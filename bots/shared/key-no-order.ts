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
     увед с ником из ключа и самим ключом (`keyNoOrderNotice` в `key-notices.ts`;
     владелец 12.12: ключ не секрет);
   • менеджера нет → просим код с карточки WB, ключ второй раз не нужен.

   13.12.2026 (пост «Игру и геймпасс создаём за вас»): ключ без заказа теперь
   присылают и те, кто пришёл из канала, — у них нет ни заказа, ни кода WB.
   • права проверяем сразу (`noOrderKeyCheck`): не хватает строки — говорим
     сразу, а не на заказе; слова клиенту — `flows/key-answers.ts`;
   • где взять заказ — код WB или «💎 Купить напрямую» прямо в боте;
   • клиента заводим в базе раньше ключа (бот делает это в обработчике),
     иначе ключ новичка не к кому было сохранить.
   ───────────────────────────────────────────────────────────────────────── */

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
