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

export function reminderHelp(input: { recent: TurnFact[]; nick: string | null; level: number }): string | null {
  const hints = memoryHints(input.recent);
  if (hints.includes("трудности с ключом"))
    return "Не получается с ключом? Проще сделать его заново по готовой форме: всё нужное там уже отмечено. Видите ошибку — пришлите её текст, подскажем.";
  if (hints.includes("трудности с пассом"))
    return "Геймпасс уже создан? Пришлите сюда ссылку на него или номер (Pass ID) — проверим сами и подскажем, если что-то не так.";
  if (input.level > 1 && !input.nick)
    return "Начнём с ника Roblox: он написан в профиле под именем, после знака @. Пришлите его сюда — остальное подскажем.";
  if (input.level > 1 && input.nick)
    return "Не получилось сделать геймпасс самим? Выберите «Сделайте за меня» — хватит телефона, а дальше всё на нас.";
  return null;
}

export function splitFact(parts: { purchasedAt: unknown; amount: number }[]): string {
  if (!parts.length) return "";
  const paid = parts.filter(p => p.purchasedAt);
  return `Отмечено частей ${paid.length} из ${parts.length}, на ${paid.reduce((sum,p) => sum + p.amount, 0)} R$. Не проси повторно покупать или создавать отмеченные части. Только статус COMPLETED подтверждает закрытие заказа.`;
}
