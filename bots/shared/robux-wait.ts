/** Единый ориентир только после выкупа. Время самой очереди не обещаем. */
export type RobuxWaitVoice = "ty" | "vy";
export const PENDING_TIMING = "По новым правилам Roblox ожидание после выкупа геймпасса может занять до 30 дней из-за дополнительных проверок транзакций.";

/** Столько дней после выкупа действует этот ориентир. Прошло больше — выкуп надо проверять, а не ждать. */
export const PENDING_DAYS = 30;

/** Речь не о длительности: деньги, ошибка, пустой Pending, цена, сам выкуп. */
const NOT_PENDING_TIME_RE = /возврат|верните|не тот|ошибк|обман|неверн|(?:pending|ожидании|пендинг)\s*(?:—|:)?\s*(?:0|ноль|пуст)|ни в pending|сколько (?:стоит|робуксов|рублей)|когда (?:будет )?(?:выкуп|купите|созда)/iu;
/** Как об этом пишут на деле: примеры — в `codes-upsell.test.ts`. */
const PENDING_TIME_RE = new RegExp([
  "сколько (?:\\p{L}+ ){0,4}(?:времени|дней|ждать|ожидать|идут|идти|ид[её]т|длится)", "через сколько",
  "когда (?:\\p{L}+ ){0,2}(?:прид|поступ|зачисл|буд[еу]т|размороз|дойд|получу)", "как (?:долго|скоро)", "до как\\p{L}* числа",
  "долго", "до сих пор", "так и (?:не|нет)(?!\\p{L})", "задержк", "срок", "жду уже", "уже жду", "(?:просто|дальше|ещ[её]) (?:ждать|ожидать|подождать)",
  "\\d+\\s*(?:дн|день|сут)", "(?:уже|почти|больше|более|вторая|вторую|целы[йю]|целую) (?:недел|месяц)", "(?:недел|месяц)\\p{L}* (?:жду|жд[её]м|прош|идут|уже|как)",
  "^(?:а )?когда[?!.\\s]*$", "^жду[?!.…\\s]*$",
].join("|"), "imu");

/** Только ответ на вопрос о длительности или жалобу после подтверждённого выкупа. */
export function asksPendingTime(text: string): boolean {
  const said = text.replace(/[ \t]+/g, " ").trim();
  return !NOT_PENDING_TIME_RE.test(said) && PENDING_TIME_RE.test(said);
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

/** То же для сообщений бота, где человек уже знает про Pending: коротко и со всеми четырьмя ссылками. */
export function codesTip(html = false): string {
  const link = (label: string, url: string) => html ? `<a href="${url}">${label}</a>` : `${label}: ${url}`;
  const places = [link(html ? "в боте" : "Telegram-бот", CODES_BOT), link(html ? "на сайте" : "Сайт", CODES_SITE), ...CODES_WB.map(item => link(`Wildberries, ${item.amount} R$`, item.url))];
  return ["Код Roblox вводят на roblox.com/redeem, и робуксы сразу на балансе.", html ? `Где взять: ${places.join(" · ")}` : places.join("\n")].join("\n");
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

/** Дольше — ожидание признаём вслух. За неделю до 31.12.2026 девять заказов из десяти выкупили за 26 часов. */
export const LONG_QUEUE_MS = 24 * 3_600_000;

/**
 * «Когда выкупите?» по заказу в очереди. О задержках сами не заговариваем
 * (решение 2026-12-31-no-delay-talk). Сроков и места в очереди — нет.
 */
export function queueWaitText(long = false): string {
  return long
    ? "Ждать дольше суток неприятно, это правда. Заказ на месте, в очереди на выкуп, от вас ничего не нужно. Как выкупим, сразу напишем сюда."
    : "Всё сделано верно: пасс принят, заказ в очереди на выкуп. От вас больше ничего не нужно, как выкупим, сразу напишем сюда.";
}
