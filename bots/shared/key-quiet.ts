/* ─────────────────────────────────────────────────────────────────────────────
   🤫 Ключ, пока клиента ведёт менеджер (12.12.2026).

   Владелец: «пока я создаю вручную, покупатель пиздит с ботом, и бот его
   убеждает, что он сделал хуёвый ключ». Менеджер пишет «всё норм», а бот на
   тот же ключ отвечает «ключ не принят» — и клиент злится на обоих.

   Правило: ключ бот обрабатывает всегда (иначе он теряется — 8L3JCD5,
   27.11.2026). Получилось — говорит клиенту, как обычно. НЕ получилось —
   клиенту ничего не объясняет, только «ключ получили, менеджер на связи», а
   точную причину и готовый текст для клиента шлёт менеджеру в беседу.

   Кто такой «менеджер на связи»:
   • TG — оператор писал клиенту из @RobloxBank_PA за последние 3 часа (не ИИ,
     не закреп: `transcriptTurns` помечает его реплики `OPERATOR_MARK`);
   • ВК — менеджер писал в диалог сообщества за последние 3 часа (пауза
     с причиной «пишет менеджер», не «клиент позвал человека» и не передача ИИ).
   ───────────────────────────────────────────────────────────────────────── */

import { OPERATOR_MARK, type ChatTurn } from "./pa-desk";

/** Сколько считаем, что менеджер ещё в разговоре. */
export const MANAGER_WINDOW_MS = 3 * 60 * 60 * 1000;

/** Писал ли оператор PA в этом чате за окно. Реплики ИИ и закрепы не в счёт. */
export function operatorWroteRecently(turns: ChatTurn[] | null | undefined, now = Date.now(), windowMs = MANAGER_WINDOW_MS): boolean {
  if (!turns) return false;
  return turns.some((t) => t.role === "assistant" && t.text.startsWith(OPERATOR_MARK) && now - t.at <= windowMs && t.at <= now + 60_000);
}

/** Где клиент прислал ключ: бот TG, бот ВК или чат поддержки @RobloxBank_PA. */
export type KeyVia = "tg-bot" | "vk-bot" | "tg-pa";
export const KEY_VIA_RU: Record<KeyVia, string> = { "tg-bot": "TG", "vk-bot": "ВК", "tg-pa": "поддержка" };

/** Клиенту — вместо отказа по ключу. Без слова «ошибка». */
export function quietKeyBuyerText(platform: "tg" | "vk" | "pa"): string {
  return platform === "tg"
    ? "🔑 Ключ получили. С вами сейчас на связи менеджер — он посмотрит ключ и ответит вам в личных сообщениях."
    : "🔑 Ключ получили. С вами сейчас на связи менеджер — он посмотрит ключ и ответит здесь.";
}

const esc = (s: string) => s.replace(/[<>&]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"));

/** Менеджеру — что не так с ключом и что сказать клиенту (HTML Telegram). */
export function quietKeyAdminText(input: {
  via: KeyVia;
  wbCode?: string | null;
  nick?: string | null;
  buyer?: string | null;
  code?: string | null;
  title: string;
  text: string;
}): string {
  const head = `🤫 <b>Ключ при менеджере не сработал</b>${input.wbCode ? ` — ${esc(input.wbCode)}` : ""}`;
  return [
    head,
    `${KEY_VIA_RU[input.via]}${input.nick ? ` · ник <code>${esc(input.nick)}</code>` : ""}${input.buyer ? ` · ${esc(input.buyer)}` : ""}${input.code ? ` · <code>${esc(input.code)}</code>` : ""}`,
    "",
    `Причина: <b>${esc(input.title)}</b>`,
    "Клиенту бот это НЕ писал (вы на связи) — скажите сами, если нужно:",
    `<blockquote>${esc(input.text)}</blockquote>`,
    `Клиент может прислать исправленный ключ ${input.via === "tg-pa" ? "в тот же чат" : "в бот"} — он сработает сам.`,
  ].join("\n");
}
