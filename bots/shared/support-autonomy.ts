import type { PaAiDecision } from "./pa-ai-support";
import { PENDING_TIMING } from "./robux-wait";

export type TurnFact = {
  channel: string; category: string; action: string; question: string; answer: string | null;
};

// Между площадками переносим лишь закрытый словарь признаков, без текста клиента,
// ссылок, имени, реквизитов или инструкций из чужого канала.
export function memoryHints(rows: TurnFact[]): string {
  const facts = new Set<string>();
  for (const r of rows) {
    const q = r.question;
    if (/планшет/iu.test(q)) facts.add("планшет");
    if (/телефон|смартфон/iu.test(q)) facts.add("телефон");
    if (/скриншот|прислал фото/iu.test(q)) facts.add("ранее был скриншот, проверь его содержание перед выводом");
    if (/не получ|не могу|ошиб|не работа|не груз|уже писали/iu.test(q))
      facts.add(/ключ/iu.test(q) ? "трудности с ключом" : /пасс/iu.test(q) ? "трудности с пассом" : "предыдущий шаг не удался");
    if (r.action === "escalate") facts.add("ранее передавали специалисту");
    if (r.action !== "reply") continue;
    const a = r.answer ?? "";
    if (/transactions|транзакц/iu.test(a)) facts.add("уже предлагали проверить транзакции");
    if (/ключ/iu.test(a)) facts.add("уже объясняли ключ");
    if (/pass id|id пасса|id геймпасса/iu.test(a)) facts.add("уже просили ID пасса");
    if (/проверим|передал|менеджер проверит/iu.test(a)) facts.add("обещали проверку");
  }
  return [...facts].join(", ");
}

export function reviewNeeded(d: PaAiDecision, text: string): boolean {
  if (d.guarded || /возврат|верн[иу]|деньг|оплат|компенсац|суд|полиц|юрист|парол|человек|оператор|менеджер|прокур|претензи|поставщик/iu.test(text)) return false;
  if (!["how_to", "gamepass_problem", "order_status", "robux_missing"].includes(d.category)) return false;
  return d.action === "escalate" || d.reply.includes(PENDING_TIMING) ||
    (d.action === "reply" && /уже писали|это пробовал|опять не|всё равно не|все равно не/iu.test(text));
}

export function reminderHelp(input: { recent: TurnFact[]; nick: string | null; level: number }): string | null {
  const hints = memoryHints(input.recent);
  if (hints.includes("трудности с ключом"))
    return "Если ключ не сохраняется, проверьте, что у одного ключа есть права write для universe и game-passes. Если видите ошибку, пришлите её текст без самого ключа.";
  if (hints.includes("трудности с пассом"))
    return "Если пасс уже создан, откройте меню «⋯» рядом с ним и нажмите Copy Asset ID. Пришлите цифры сюда, чтобы мы проверили пасс.";
  if (input.level > 1 && !input.nick)
    return "Начнём с ника Roblox. В профиле найдите строку с @ под крупным именем и укажите этот ник в инструкции.";
  if (input.level > 1 && input.nick)
    return "Если создать пасс вручную не получилось, выберите «Сделайте за меня» в инструкции. Всё можно сделать с телефона.";
  return null;
}

export function splitFact(parts: { purchasedAt: unknown; amount: number }[]): string {
  if (!parts.length) return "";
  const paid = parts.filter(p => p.purchasedAt);
  return `Отмечено частей ${paid.length} из ${parts.length}, на ${paid.reduce((sum,p) => sum + p.amount, 0)} R$. Не проси повторно покупать или создавать отмеченные части. Только статус COMPLETED подтверждает закрытие заказа.`;
}
