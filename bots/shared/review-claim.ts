/* ─────────────────────────────────────────────────────────────────────────────
   🎁 Бонус за отзыв: сверка с Wildberries, а не со скриншотом (29.11.2026).

   W34975Z: покупатель нажал «Нужна помощь?», прислал скрин с подписью «Прошло
   2 недели», бот спросил «что на скриншоте?», он ткнул «🎁 Отзыв на WB» — и бот
   ответил «✅ Отзыв получен!», админам ушла карточка «скриншот отзыва». Скрин
   при этом никто не проверял: отзыв принимался по нажатию кнопки.

   Теперь отзыв ищем в самом WB. API отзывов отдаёт автора, текст, фото и время
   заказа автора (`lastOrderCreatedAt`) — по нему гейт уже привязывает отзывы к
   нашим заказам (`attributeFeedbacks`). Итог:
   • отзыв этого заказа есть, ★4–5, с текстом и фото → +100 R$ начисляем сами,
     покупателю и админам — факт;
   • отзыв есть, но без фото/текста или с низкой оценкой → говорим, чего не
     хватает; админам карточка с кнопками;
   • отзыва нет → «пока не видим отзыва на WB»; админам карточка с вердиктом;
   • сверить нечем (заказ не через WB DBS, WB не ответил) → как раньше: админ.
   ───────────────────────────────────────────────────────────────────────── */

/* Без базы ботов, журнала бонусов и уведомлений: модуль берут и TG-бот, и Web
   (для ВК: у ВК-бота нет токена WB и zod). Базу и начисление передаёт вызывающий,
   сообщение покупателю шлёт тот, кто принял скрин. */
import { fetchGateFeedbacks } from "./wb-delivery-api";
import { attributeFeedbacks, normalizeName, reviewOrderTime, REVIEW_ORDER_WINDOW_MS, type WbFeedback } from "./buyout-gate";
import { REVIEW_BONUS_AMOUNT } from "./review-bonus-const";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type WbReviewCheck =
  | { kind: "found"; exact: boolean; stars: number; hasText: boolean; photos: number; date: string | null; text: string }
  | { kind: "none" }
  | { kind: "unknown"; why: string };

const textOf = (f: WbFeedback) => [f.text, f.pros, f.cons].map((t) => (t ?? "").trim()).filter(Boolean).join(" · ");
const photosOf = (f: WbFeedback) => {
  const links = (f as { photoLinks?: unknown }).photoLinks;
  return Array.isArray(links) ? links.length : 0;
};

/** Последняя версия отзыва (правка у WB — новый отзыв со ссылкой на старый). */
function isCurrent(f: WbFeedback, byId: Map<string, WbFeedback>): boolean {
  return !(f.childFeedbackId && byId.has(f.childFeedbackId));
}

/**
 * Есть ли на WB отзыв по этому заказу. `exact` — привязан по времени заказа WB
 * (точно этот покупатель); иначе — совпало имя на том же товаре после заказа.
 */
export async function checkReviewOnWb(
  orderId: string,
  deps: { db: Db; loadFeedbacks?: typeof fetchGateFeedbacks },
): Promise<WbReviewCheck> {
  const db = deps.db;
  const order = await db.wbOrder.findUnique({ where: { id: orderId }, select: { wbCode: true } });
  if (!order || String(order.wbCode).startsWith("DIR-")) return { kind: "unknown", why: "прямой заказ — отзыва на WB нет" };
  const mo = await db.wbMarketplaceOrder.findFirst({
    where: { wbCode: { code: order.wbCode } },
    select: { nmId: true, buyerName: true, wbCreatedAt: true, firstSeenAt: true },
  });
  if (!mo?.nmId) return { kind: "unknown", why: "заказ не через WB DBS — отзыв не сверить" };

  const loaded = await (deps.loadFeedbacks ?? fetchGateFeedbacks)().catch(() => null);
  if (!loaded) return { kind: "unknown", why: "WB не отдал отзывы" };
  const feedbacks = (loaded.feedbacks as WbFeedback[]).filter((f) => Number(f.productDetails?.nmId ?? f.nmId) === mo.nmId);
  const orderAt = (mo.wbCreatedAt ?? mo.firstSeenAt) as Date;

  // Привязка по времени заказа WB — те же кандидаты, что у гейта (все заказы товара в окне).
  const times = feedbacks.map(reviewOrderTime).filter((t): t is number => t !== null);
  if (times.length) {
    const from = new Date(Math.min(...times) - REVIEW_ORDER_WINDOW_MS.before);
    const to = new Date(Math.max(...times) + REVIEW_ORDER_WINDOW_MS.after);
    const rows = await db.wbMarketplaceOrder.findMany({
      where: { nmId: mo.nmId, OR: [{ wbCreatedAt: { gte: from, lte: to } }, { wbCreatedAt: null, firstSeenAt: { gte: from, lte: to } }] },
      select: { nmId: true, wbCreatedAt: true, firstSeenAt: true, buyerName: true, wbCode: { select: { code: true } } },
      take: 20_000,
    });
    attributeFeedbacks(feedbacks, rows.map((r: { nmId: number | null; wbCreatedAt: Date | null; firstSeenAt: Date; buyerName: string | null; wbCode: { code: string } | null }) => ({
      code: r.wbCode?.code ?? null, nmId: r.nmId ?? null, at: r.wbCreatedAt ?? r.firstSeenAt, buyerName: r.buyerName ?? null,
    })));
  }
  const byId = new Map(feedbacks.filter((f) => f.id).map((f) => [f.id as string, f]));
  const current = feedbacks.filter((f) => isCurrent(f, byId));
  const exact = current.filter((f) => f.orderCodes?.includes(order.wbCode));
  const name = normalizeName(mo.buyerName);
  const byName = name.length >= 2
    ? current.filter((f) => f.orderCodes === undefined && normalizeName(f.userName) === name
      && (!f.createdDate || Date.parse(f.createdDate) >= orderAt.getTime() - 86_400_000))
    : [];
  const pick = (exact.length ? exact : byName)
    .sort((a, b) => Date.parse(b.createdDate ?? "") - Date.parse(a.createdDate ?? ""))[0];
  if (!pick) return { kind: "none" };
  const text = textOf(pick);
  return {
    kind: "found", exact: exact.length > 0, stars: Number(pick.productValuation ?? 0), hasText: text.length >= 3,
    photos: photosOf(pick), date: pick.createdDate ? String(pick.createdDate).slice(0, 10) : null, text,
  };
}

/** Можно ли начислить сами: точно этот заказ, ★4–5, текст и фото. */
export function reviewAutoApprovable(c: WbReviewCheck): boolean {
  return c.kind === "found" && c.exact && c.stars >= 4 && c.hasText && c.photos > 0;
}

/** Строка для карточки админам. */
export function reviewCheckLine(c: WbReviewCheck): string {
  if (c.kind === "unknown") return `WB: не сверить — ${c.why}`;
  if (c.kind === "none") return "WB: ⚠️ отзыва по этому заказу НЕТ — скрин может быть не отзывом";
  const what = [`★${c.stars}`, c.hasText ? "с текстом" : "без текста", c.photos ? `фото ${c.photos}` : "без фото", c.date ?? ""].filter(Boolean).join(", ");
  return `WB: ${c.exact ? "✅ отзыв этого заказа" : "≈ отзыв по имени (тёзка возможен)"} — ${what}${c.text ? ` «${c.text.slice(0, 80)}»` : ""}`;
}

/** Что сказать покупателю, когда сами не начислили. */
export function reviewBuyerText(c: WbReviewCheck): string {
  const tail = "Если это не отзыв, а вопрос — напишите его текстом, ответим здесь.";
  if (c.kind === "none") {
    return `📸 Скриншот получили, но на Wildberries пока не видим вашего отзыва по этому заказу. Если вы его уже оставили — WB иногда публикует отзывы с задержкой, менеджер проверит.\n\n${tail}`;
  }
  if (c.kind === "found" && (!c.hasText || c.photos === 0)) {
    const miss = [!c.hasText ? "текст" : null, c.photos === 0 ? "фото" : null].filter(Boolean).join(" и ");
    return `📸 Нашли ваш отзыв на Wildberries, но в нём нет: ${miss}. Бонус +${REVIEW_BONUS_AMOUNT} R$ — за отзыв с текстом и фото: дополните отзыв в WB и пришлите скриншот ещё раз.`;
  }
  return `✅ Скриншот получили — менеджер проверит отзыв. После одобрения +${REVIEW_BONUS_AMOUNT} R$ появятся на бонусном балансе для следующей прямой покупки.`;
}

/**
 * Начислить бонус за отзыв — одна точка для кнопки админа и автоначисления.
 * Идемпотентно: второй раз за тот же код (или прямой заказ) ничего не делает.
 */
/** Начисление через журнал бонусов — у TG-бота и у Web свои (одинаковый ключ `review-bonus:<код>`). */
export type ApplyBonusDelta = (tx: Db, input: { userId: string; deltaRobux: number; reason: string; referenceId?: string | null; idempotencyKey: string; metadata?: Record<string, unknown> }) => Promise<unknown>;

export async function grantReviewBonusTx(
  db: Db, input: { orderId: string; userId: string }, applyBonusDeltaTx: ApplyBonusDelta,
): Promise<{ paid: boolean; wbCode: string | null; expiry: Date | null }> {
  const reviewOrder = await db.wbOrder.findUnique({ where: { id: input.orderId }, select: { wbCode: true } });
  if (!reviewOrder) return { paid: false, wbCode: null, expiry: null };
  const isDirectOrder = String(reviewOrder.wbCode).startsWith("DIR-");
  let paid = false;
  await db.$transaction(async (tx: Db) => {
    if (isDirectOrder) {
      const u = await tx.user.findUnique({ where: { id: input.userId }, select: { reviewBonusGrantedAt: true } });
      if (u?.reviewBonusGrantedAt) return;
    } else {
      const result = await tx.wbCode.updateMany({ where: { code: reviewOrder.wbCode, reviewBonusClaimed: false }, data: { reviewBonusClaimed: true } });
      if (result.count === 0) return;
    }
    await applyBonusDeltaTx(tx, {
      userId: input.userId,
      deltaRobux: REVIEW_BONUS_AMOUNT,
      reason: "REVIEW_BONUS",
      referenceId: input.orderId,
      idempotencyKey: `review-bonus:${reviewOrder.wbCode}`,
      metadata: { orderId: input.orderId, wbCode: reviewOrder.wbCode },
    });
    await tx.user.update({ where: { id: input.userId }, data: { reviewBonusGrantedAt: new Date(), reviewReminderLevel: 0 } });
    paid = true;
  });
  if (!paid) return { paid: false, wbCode: reviewOrder.wbCode, expiry: null };
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 30);
  await db.user.update({ where: { id: input.userId }, data: { bonusExpiresAt: expiry } });
  return { paid: true, wbCode: reviewOrder.wbCode, expiry };
}

export function reviewBonusMessageHtml(expiry: Date): string {
  const expiryStr = expiry.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Moscow" });
  return `🎁 <b>+${REVIEW_BONUS_AMOUNT} R$ зачислено на счёт!</b>\n\nСпасибо за отзыв! Действуют до ${expiryStr}.\n\nИспользуйте на прямой заказ — бонус добавится автоматически.`;
}

export const stripReviewHtml = (s: string) => s.replace(/<[^>]+>/g, "");

/**
 * Скрин отзыва пришёл: сверить с WB и либо начислить сами, либо отдать админу
 * с вердиктом. Возвращает, что сказать покупателю (null — уже сказано сообщением о бонусе)
 * и какую карточку слать админам.
 */
export async function processReviewClaim(input: {
  orderId: string; userId: string;
}, deps: { db: Db; applyBonusDeltaTx: ApplyBonusDelta; check?: typeof checkReviewOnWb }): Promise<{
  check: WbReviewCheck; granted: boolean; buyerText: string | null; bonusHtml: string | null; adminLine: string;
}> {
  const db = deps.db;
  const check = await Promise.race([
    (deps.check ?? checkReviewOnWb)(input.orderId, { db }),
    new Promise<WbReviewCheck>((r) => setTimeout(() => r({ kind: "unknown", why: "WB не ответил вовремя" }), 25_000)),
  ]).catch(() => ({ kind: "unknown", why: "ошибка сверки" }) as WbReviewCheck);
  const line = reviewCheckLine(check);
  if (reviewAutoApprovable(check)) {
    const g = await grantReviewBonusTx(db, input, deps.applyBonusDeltaTx);
    if (g.paid && g.expiry) {
      return {
        check, granted: true, buyerText: null,
        bonusHtml: `✅ Нашли ваш отзыв на Wildberries.\n\n${reviewBonusMessageHtml(g.expiry)}`,
        adminLine: `${line}\n🤖 Бонус +${REVIEW_BONUS_AMOUNT} R$ начислен автоматически`,
      };
    }
    return { check, granted: false, buyerText: "🎁 Бонус за этот отзыв уже начислен ранее.", bonusHtml: null, adminLine: `${line}\n(бонус уже был начислен)` };
  }
  return { check, granted: false, buyerText: reviewBuyerText(check), bonusHtml: null, adminLine: line };
}
