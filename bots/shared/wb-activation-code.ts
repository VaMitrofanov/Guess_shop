import crypto from "node:crypto";

/** No I/O/0/1 — the code is read off a screen and typed by hand. */
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const ALPHABET = `${LETTERS}${DIGITS}`;

export const WB_ACTIVATION_CODE_LENGTH = 7;

/** Both bots gate WB codes behind `/^[A-Za-z0-9]{7}$/ && /[A-Za-z]/`, so an
 * all-digit code would be silently ignored in chat even though the site accepts
 * it. Uniform sampling hits that once in 16 384 codes, so the letter is placed
 * explicitly rather than left to chance. */
export function generateWbActivationCode(): string {
  const chars = Array.from(
    { length: WB_ACTIVATION_CODE_LENGTH },
    () => ALPHABET[crypto.randomInt(ALPHABET.length)],
  );
  const letterAt = crypto.randomInt(WB_ACTIVATION_CODE_LENGTH);
  chars[letterAt] = LETTERS[crypto.randomInt(LETTERS.length)];
  return chars.join("");
}

/**
 * Код карты из внешнего ввода: ссылка бота, адрес страницы, текст клиента.
 *
 * Ровно 7 латинских букв и цифр в верхнем регистре, иначе `null` — и в базу с
 * этим не идём. Искать результат нужно точным совпадением (`{ code }`): коды
 * хранятся в верхнем регистре, а точный поиск идёт по уникальному индексу.
 */
export function parseWbActivationCode(raw: unknown): string | null {
  const code = String(raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{7}$/.test(code) ? code : null;
}

/** Mirrors what the site route and both bots will accept. */
export function isDeliverableWbActivationCode(code: string): boolean {
  return new RegExp(`^[A-Za-z0-9]{${WB_ACTIVATION_CODE_LENGTH}}$`).test(code) && /[A-Za-z]/.test(code);
}
