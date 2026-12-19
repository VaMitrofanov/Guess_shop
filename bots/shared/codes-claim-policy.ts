/* ─────────────────────────────────────────────────────────────────────────────
   Обращения по коду — 24 часа (владелец, 14.12.2026).

   Код Roblox — как подарочная карта: Robux получает тот, кто первым ввёл код.
   После того как код стал виден покупателю, мы не можем узнать, кто, когда и
   на какой аккаунт его ввёл. Поэтому обращения «код не работает / уже
   использован» рассматриваем 24 часа с момента получения кода — проверяем и
   решаем по итогам проверки, замену или возврат заранее не обещаем (обмана
   много). Позже 24 часов обращения по коду не рассматриваем. Слова клиенту —
   мягкие, без «не меняем» (владелец, 14.12: «немного пугающе выглядит»).

   Полный текст — оферта, п. 6.5 (`src/app/legal/offer/page.tsx`, якорь
   `#codes-24h`). Здесь — одна константа и одна короткая строка: её мелким
   шрифтом показывают кабинет, страница оплаты, подарок, письмо и чат бота, а
   ИИ поддержки и менеджер видят, открыто ли окно у конкретного заказа.
   ───────────────────────────────────────────────────────────────────────── */

/** Сколько часов после получения кода принимаем вопросы по нему. */
export const CODE_CLAIM_WINDOW_HOURS = 24;
export const CODE_CLAIM_WINDOW_MS = CODE_CLAIM_WINDOW_HOURS * 3_600_000;

/** Пункт оферты с полным правилом. */
export const CODE_CLAIM_OFFER_PATH = "/legal/offer#codes-24h";
export const CODE_CLAIM_OFFER_URL = `https://robloxbank.ru${CODE_CLAIM_OFFER_PATH}`;

/** Правило одной фразой — без ссылки (в письме ссылка ставится отдельно). */
export const CODE_CLAIM_NOTE_SHORT =
  "Если код не активируется, напишите нам в течение 24 часов после получения — проверим и поможем";

/** Одна строка мелким шрифтом рядом с кодом (сайт, письмо, чат). */
export const CODE_CLAIM_NOTE = `${CODE_CLAIM_NOTE_SHORT} (оферта, п. 6.5).`;

/**
 * Когда код впервые стал виден покупателю: открыт в кабинете или в чате бота,
 * открыт получателем подарка или ушёл письмом (в письме код виден сразу; у
 * подарка письмо — открытка без кода). Что раньше. Нет ничего — код ещё не
 * получен, окно не началось.
 */
export function codeReceivedAt(order: {
  deliveryMode?: string | null;
  revealedAt?: Date | null;
  giftOpenedAt?: Date | null;
  emailSentAt?: Date | null;
}): Date | null {
  const moments = [
    order.revealedAt ?? null,
    order.giftOpenedAt ?? null,
    order.deliveryMode === "GIFT" ? null : order.emailSentAt ?? null,
  ].filter((d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()));
  if (!moments.length) return null;
  return new Date(Math.min(...moments.map((d) => d.getTime())));
}

export interface CodeClaimWindow {
  receivedAt: Date | null;
  /** До какого момента принимаем вопросы; null — код ещё не получен. */
  endsAt: Date | null;
  /** Окно открыто (или код ещё не получен — тогда тоже «можно»). */
  open: boolean;
}

export function codeClaimWindow(
  order: Parameters<typeof codeReceivedAt>[0],
  now: Date = new Date(),
): CodeClaimWindow {
  const receivedAt = codeReceivedAt(order);
  if (!receivedAt) return { receivedAt: null, endsAt: null, open: true };
  const endsAt = new Date(receivedAt.getTime() + CODE_CLAIM_WINDOW_MS);
  return { receivedAt, endsAt, open: now.getTime() <= endsAt.getTime() };
}

const MSK = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** «14.12, 18:05 МСК» — для ИИ поддержки и менеджера. */
export function mskShort(date: Date): string {
  return `${MSK.format(date).replace(/\s+/g, " ")} МСК`;
}

/**
 * Строка для ИИ поддержки и менеджера: когда код получен и открыто ли окно
 * 24 часа. Клиенту в таком виде не показывается.
 */
export function codeClaimWindowLine(order: Parameters<typeof codeReceivedAt>[0], now: Date = new Date()): string {
  const w = codeClaimWindow(order, now);
  if (!w.receivedAt || !w.endsAt) return "код покупателю ещё не показан — окно 24 ч не началось";
  const hours = Math.max(0, Math.floor((now.getTime() - w.receivedAt.getTime()) / 3_600_000));
  return w.open
    ? `код получен ${mskShort(w.receivedAt)} (${hours} ч назад) — окно 24 ч открыто до ${mskShort(w.endsAt)}`
    : `код получен ${mskShort(w.receivedAt)} (${hours} ч назад) — окно 24 ч закрыто ${mskShort(w.endsAt)} (оферта, п. 6.5)`;
}
