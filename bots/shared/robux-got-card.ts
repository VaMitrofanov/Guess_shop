/** Только после «Робуксы поступили». Кнопка открывает WB и не включает приём фото. */
export const WB_REVIEW_BUTTON = {
  label: "💬 Написать отзыв на WB",
  url: "https://www.wildberries.ru/lk/discussion/feedback",
} as const;

type ReviewDb = {
  wbCode: {
    findUnique(args: {
      where: { code: string };
      select: { isTest: true; reviewBonusClaimed: true };
    }): Promise<{ isTest: boolean; reviewBonusClaimed: boolean } | null>;
  };
};

/** Проверяем конкретную покупку. Бонус за другой заказ на приглашение не влияет. */
export async function reviewPitchDue(db: ReviewDb, wbCode?: string | null): Promise<boolean> {
  if (!wbCode || /^(DIR|AV|MN)-/i.test(wbCode)) return false;
  const code = await db.wbCode.findUnique({
    where: { code: wbCode },
    select: { isTest: true, reviewBonusClaimed: true },
  }).catch(() => null);
  return !!code && !code.isTest && !code.reviewBonusClaimed;
}

export function robuxGotCardText(opts: { askReview: boolean; fmt: "html" | "plain" }): string {
  const b = (s: string) => opts.fmt === "html" ? `<b>${s}</b>` : s;
  const thanks = `🙌 ${b("Робуксы поступили!")} Спасибо, что подтвердили.`;
  if (!opts.askReview) return `${thanks}\n\n💎 Захотите ещё — покупка напрямую, без карты WB, по лучшему курсу.`;
  return [
    thanks,
    `💜 ${b("Как прошла покупка?")} Если хотите, расскажите на Wildberries, что было понятно, а что вызвало трудности. Это поможет другим покупателям.`,
    "В профиле WB откройте «Ждут отзыва» и выберите свою покупку.",
  ].join("\n\n");
}
