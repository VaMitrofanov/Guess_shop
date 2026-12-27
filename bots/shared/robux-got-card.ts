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
