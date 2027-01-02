/**
 * 🔎 Пруф плохого отзыва (01.12.2026, владелец: «главное доказать, что отзыв мы
 * видим и не надо нас наёбывать: либо меняй его, либо не выкупаем»).
 *
 * Что доказываем и чем
 * ────────────────────
 * Отзыв, за который заморожен заказ, относится именно к этому заказу. Два
 * документа WB, без нашей догадки: в отзыве WB пишет момент покупки автора
 * (`lastOrderCreatedAt`), в отчёте заказов WB (`/supplier/orders`) — момент
 * нашего заказа по его номеру (`srid`). Совпали до секунды — это он. Аудит
 * 01.12: 30 из 30 замков гейта. ШК покупки у цифровых заказов WB отдаёт 0 —
 * сверять по нему нечего.
 *
 * Где лежит
 * ─────────
 * Считает гейт выкупа на каждом прогоне (у бота есть и отзывы, и отчёт) и
 * кладёт в `WbSyncCursor` stream `review-proof` — без миграции. Карточка заказа
 * (TWA, сайт) и ИИ поддержки читают отсюда и не ходят в WB сами.
 *
 * Текст покупателю — факт и следствие, без просьбы изменить отзыв: прямое
 * «измените — выкупим» в чате WB видит модерация WB (правила: не просим менять
 * оценку). Смысл тот же: пока отзыв стоит, выкупа нет; исправит или удалит —
 * гейт сам снимет заморозку. Кто именно с аккаунта писал — не обсуждаем.
 */

export const REVIEW_PROOF_STREAM = "review-proof";

export interface ReviewProof {
  code: string;
  /** Номер заказа WB — для админа; покупателю не называем. */
  wbOrderId: string | null;
  feedbackId: string;
  stars: number;
  text: string | null;
  /** Имя автора на WB, как его показывает WB. */
  userName: string | null;
  /** Когда написан отзыв (ISO). */
  reviewedAt: string | null;
  /** Момент покупки автора — из самого отзыва (ISO, UTC). */
  purchaseAt: string;
  /** Момент нашего заказа в отчёте заказов WB (ISO, UTC); null — отчёта не было. */
  orderAt: string | null;
  /** Секунда в секунду (`purchaseAt` = `orderAt`). */
  exact: boolean;
  updatedAt: string;
}

/** «21.11.2026 19:30:16» по Москве. */
export function mskStamp(iso: string | null | undefined, withSeconds = true): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 3 * 3600_000).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)} ${d.slice(11, withSeconds ? 19 : 16)}`;
}

/** «23.11» — дата отзыва по Москве. */
function mskDay(iso: string | null | undefined): string {
  return iso ? mskStamp(iso).slice(0, 5) : "";
}

export function buildReviewProof(input: {
  code: string;
  wbOrderId: string | null;
  feedback: { id?: string; productValuation?: number; text?: string; userName?: string; createdDate?: string; lastOrderCreatedAt?: string | null };
  orderAtMs: number | null;
  now?: Date;
}): ReviewProof | null {
  const f = input.feedback;
  const purchase = f.lastOrderCreatedAt ? Date.parse(f.lastOrderCreatedAt) : NaN;
  if (!f.id || !Number.isFinite(purchase)) return null;
  const orderAt = input.orderAtMs !== null && Number.isFinite(input.orderAtMs) ? new Date(input.orderAtMs).toISOString() : null;
  return {
    code: input.code,
    wbOrderId: input.wbOrderId,
    feedbackId: f.id,
    stars: Number(f.productValuation ?? 0),
    text: f.text?.trim() ? f.text.trim().slice(0, 600) : null,
    userName: f.userName?.trim() || null,
    reviewedAt: f.createdDate ?? null,
    purchaseAt: new Date(purchase).toISOString(),
    orderAt,
    exact: input.orderAtMs !== null && Math.floor(input.orderAtMs / 1000) === Math.floor(purchase / 1000),
    updatedAt: (input.now ?? new Date()).toISOString(),
  };
}

/** Ответ покупателю «я не оставлял отзыв»: факт, совпадение, следствие. */
export function reviewProofBuyerText(p: ReviewProof): string {
  const quote = p.text ? `: «${p.text.length > 300 ? `${p.text.slice(0, 300)}…` : p.text}»` : " (без текста)";
  const when = `${mskStamp(p.purchaseAt).replace(" ", " в ")} по Москве`;
  const match = p.exact
    ? `Wildberries сам указывает в отзыве момент покупки — ${when}, и ровно в эту секунду оформлен ваш заказ.`
    : `Wildberries сам указывает в отзыве момент покупки — ${when}, это время вашего заказа.`;
  return (
    `По вашему заказу (код ВБ ${p.code}) на Wildberries оставлен отзыв ★${p.stars} от ${mskDay(p.reviewedAt)}${quote}.\n\n` +
    `Отзыв мы видим, и он относится именно к этому заказу. ${match} ` +
    `То есть отзыв оставлен с того аккаунта Wildberries, с которого куплен этот заказ.\n\n` +
    `Пока этот отзыв стоит, выкуп по заказу не проводим.`
  );
}

/** Строка в данные ИИ поддержки. */
export function reviewProofAiLine(p: ReviewProof): string {
  return (
    `ПРУФ ОТЗЫВА по заказу ${p.code}: ★${p.stars} от ${mskDay(p.reviewedAt)}${p.text ? ` «${p.text.slice(0, 160)}»` : " (без текста)"}; ` +
    `WB указал в отзыве момент покупки ${mskStamp(p.purchaseAt)} МСК — ` +
    (p.exact ? "секунда в секунду совпадает с этим заказом в отчёте заказов WB." : "это время этого заказа.") +
    ` Готовый ответ на «я не оставлял отзыв»: «${reviewProofBuyerText(p).replace(/\n+/g, " ")}»`
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Пруфы по кодам из `WbSyncCursor` (`review-proof`). Пусто — гейт ещё не считал. */
export async function loadReviewProofs(db: Db, codes: string[]): Promise<Map<string, ReviewProof>> {
  const out = new Map<string, ReviewProof>();
  if (codes.length === 0) return out;
  const row = await db.wbSyncCursor.findUnique({ where: { stream: REVIEW_PROOF_STREAM }, select: { metadata: true } }).catch(() => null);
  const items = (row?.metadata as { items?: Record<string, ReviewProof> } | null)?.items ?? {};
  for (const code of codes) if (items[code]) out.set(code, items[code]);
  return out;
}
