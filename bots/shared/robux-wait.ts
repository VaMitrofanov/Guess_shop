/** Единый ориентир только после выкупа. Время самой очереди не обещаем. */
export type RobuxWaitVoice = "ty" | "vy";
export const PENDING_TIMING = "По новым правилам Roblox ожидание после выкупа геймпасса может занять до 30 дней из-за дополнительных проверок транзакций.";

/** Только ответ на вопрос о длительности или жалобу после подтверждённого выкупа. */
export function asksPendingTime(text: string): boolean {
  if (/возврат|верните|не тот|ошибк|обман|неверн|(?:pending|ожидании|пендинг)\s*(?:—|:)?\s*(?:0|ноль|пуст)|ни в pending|сколько (?:стоит|робуксов|рублей)|когда (?:выкуп|купите|созда)/iu.test(text)) return false;
  return /сколько (?:ещ[её] )?(?:времени|дней|ждать|идут|длится)|через сколько|когда (?:же )?(?:они |робуксы |мне |уже )?(?:прид|поступ|зачисл|будут|размороз)|как долго|долго|до сих пор|задержк|срок|жду уже|уже (?:жду|недел|\d+\s*(?:дн|день|сут))|\d+\s*(?:дн|день|сут)|недел\p{L}* жду|^когда[?!.\s]*$/iu.test(text.trim());
}

export function pendingTimeSuffix(text: string): string {
  return asksPendingTime(text) ? "\n\n" + PENDING_TIMING : "";
}
export const CODES_SITE = "https://robloxbank.ru/";
export const CODES_BOT = "https://t.me/RobloxBankBot";
export const CODES_WB = [
  { amount: 1000, article: "2401144806" },
  { amount: 800, article: "1447864924" },
].map(item => ({ ...item, url: `https://www.wildberries.ru/catalog/${item.article}/detail.aspx?targetUrl=GP` }));
export const CODES_INTRO = "Если в этот раз ожидание показалось вам слишком долгим из-за дополнительных проверок транзакций со стороны Roblox, рекомендуем в следующий раз воспользоваться кодами для моментального пополнения Robux.";
export const CODES_REDEEM = "После активации кода на roblox.com/redeem Robux поступают сразу, без ожидания зачисления через Game Pass.";

export function codesRecommendation(html = false): string {
  const link = (label: string, url: string) => html ? `<a href="${url}">${label}</a>` : `${label} — ${url}`;
  return [
    CODES_INTRO, "",
    link("Telegram-бот", CODES_BOT) + " (мгновенная доставка при наличии кода)",
    link("Наш сайт", CODES_SITE),
    ...CODES_WB.map(item => link(`Wildberries · ${item.amount} Robux`, item.url)),
    "", CODES_REDEEM,
  ].join("\n");
}

export function robuxWaitText(voice: RobuxWaitVoice): string {
  const acc = voice === "ty" ? "твоём" : "вашем";
  return `Пока сумма в Pending на ${acc} аккаунте, она ожидает зачисления. Это внутренняя механика Roblox, как перевод на проверке в банке.`;
}

export function robuxWaitShort(): string {
  return "После выкупа геймпасса Robux сначала попадают в Pending. Затем Roblox автоматически зачисляет их на баланс.";
}

export function robuxDelaySupportText(question = ""): string {
  return [
    "Геймпасс выкуплен." + pendingTimeSuffix(question),
    "В браузере откройте https://www.roblox.com/transactions на аккаунте владельца пасса. Если сумма есть в Pending Robux, зачисление произойдёт автоматически. Если её нет и на балансе, и в ожидании, напишите нам — проверим выкуп.",
    codesRecommendation(),
  ].join("\n\n");
}

/**
 * 🐢 Почему выкуп идёт медленно (27.11.2026, владелец): «в связи с изменениями
 * правил геймпассов (Roblox что-то меняет у себя) выкупы задерживаются, но мы
 * всё ещё выкупаем, просто медленно». Один текст на вопрос «когда выкупите /
 * долго ещё» по заказу в очереди. Сроков и места в очереди — нет.
 */
export function buyoutDelayText(): string {
  return (
    "Сейчас Roblox меняет правила для геймпассов, и из-за этого выкупы идут медленнее, чем обычно. " +
    "Мы продолжаем выкупать все заказы по очереди — ваш тоже выкупим, просто сейчас на это уходит больше времени. " +
    "Как только выкупим, сразу напишем."
  );
}
