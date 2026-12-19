/* ─────────────────────────────────────────────────────────────────────────────
   🎁 После «Робуксы поступили» — одна карточка (15.11.2026): спасибо, бонус за
   отзыв (если ещё не получен и заказ с WB) и «купить ещё напрямую». Раньше —
   короткое «спасибо», а отзыв и прямую покупку человек искал сам.
   ───────────────────────────────────────────────────────────────────────── */

/** Просим отзыв, только когда клиент сам видит робуксы — на балансе или в
 * Pending (13.12.2026, холст пути клиента, этап 10): в момент выкупа просьба
 * об отзыве приносила ★1 «где робуксы». Бонус за отзыв ещё не получен, заказ с WB. */
export function reviewPitchDue(
  user: { reviewBonusGrantedAt: Date | null } | null | undefined,
  wbCode: string | null | undefined,
): boolean {
  return Boolean(user && !user.reviewBonusGrantedAt && wbCode && !String(wbCode).startsWith("DIR-"));
}

/** Строка-просьба об отзыве — одна для «на балансе» и «вижу в Pending». */
export function reviewPitchLine(bonus: number, fmt: "html" | "plain"): string {
  const amount = fmt === "html" ? `<b>+${bonus} R$</b>` : `+${bonus} R$`;
  return `🎁 Оставьте отзыв на Wildberries с текстом и фото — подарим ${amount} к следующей прямой покупке. Пришлите скриншот отзыва сюда.`;
}

export function robuxGotCardText(opts: { reviewPending: boolean; bonus: number; fmt: "html" | "plain" }): string {
  const b = (s: string) => (opts.fmt === "html" ? `<b>${s}</b>` : s);
  return [
    `🙌 ${b("Отлично, робуксы дошли!")} Спасибо, что подтвердили — это очень важно для нас.`,
    ...(opts.reviewPending ? ["", reviewPitchLine(opts.bonus, opts.fmt)] : []),
    "",
    "💎 Захотите ещё — покупка напрямую, без карты WB, по лучшему курсу.",
  ].join("\n");
}
