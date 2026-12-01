/**
 * ↩ Где сейчас заявка покупателя на возврат WB (01.12.2026).
 *
 * Зачем
 * ─────
 * До 01.12 синк знал о заявке ровно один факт — «когда-то была». Значения
 * `status` мы читали неправильно («1 — на рассмотрении, 2 — решено»), поэтому
 * отказ WB решением не считался, а исчезнувшую из API заявку никто не замечал.
 * Пометка «Возврат открыт» висела месяцами на заказах, по которым деньги давно
 * у нас: 8SVDTAE — 78 дней в «К выкупу», заявка от 13.09, возврата нет.
 *
 * Значения WB (сверено 01.12.2026 на всех 23 заявках архива: у каждой
 * `status: 1` текст отказа — «Пришлось отклонить заявку…» или наш «Ваш код
 * работает…», у каждой `status: 2` — «Одобрили вашу заявку на возврат»):
 *   0 — на рассмотрении, 1 — отказ, 2 — одобрено (деньги уходят покупателю).
 * `status_ex: 5` у одобренных — «товар остаётся у покупателя».
 *
 * Окно API: и активные, и архив отдают заявки примерно за 14 дней. Заявка
 * пропадает и раньше — ATP4ML6 (25.11) исчезла через 6 дней без решения:
 * покупатель её отозвал. Деньги при этом остаются у нас — отмену заказа WB
 * присылает отдельно, её ловит синк статусов.
 */

export const CLAIM_PENDING = 0;
export const CLAIM_REJECTED = 1;
export const CLAIM_APPROVED = 2;
/** Наша отметка, у WB такого значения нет: заявки больше нет ни в активных, ни в архиве. */
export const CLAIM_GONE = -1;

/** Кем погашена пометка, когда её снял сам синк, — по этой подписи её можно открыть снова. */
export const CLAIM_AUTO_ACK = {
  rejected: "WB: отказ по заявке",
  gone: "WB: заявки больше нет",
} as const;

export function isClaimAutoAck(ackBy: string | null | undefined): boolean {
  return ackBy === CLAIM_AUTO_ACK.rejected || ackBy === CLAIM_AUTO_ACK.gone;
}

/** Пропавшую заявку считаем закрытой не сразу: WB иногда отдаёт свежую заявку с задержкой. */
const GONE_AFTER_MS = 60 * 60_000;
/** Старше окна API — пропала бы и без отзыва, даже если списки пришли пустыми. */
const API_WINDOW_MS = 15 * 86_400_000;

/**
 * Из всех заявок по одному заказу: первая — когда начался спор, последняя —
 * где он сейчас. Раньше брали только первую, и отказ → повторная заявка →
 * одобрение (AGC77PL, 24–25.11) терялось: в базе так и остался статус отказа.
 */
export function pickClaims<T extends { dt?: string | null }>(list: T[]): { first: T; last: T } | null {
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => (a.dt ?? "").localeCompare(b.dt ?? ""));
  return { first: sorted[0], last: sorted[sorted.length - 1] };
}

export type ClaimStep =
  | { kind: "none" }
  /** Заявку видим впервые (может прийти уже решённой). */
  | { kind: "new"; status: number | null; decided: boolean; refunded: boolean }
  /** WB вынес решение (или поменял его: отказ → одобрение). */
  | { kind: "decided"; status: typeof CLAIM_REJECTED | typeof CLAIM_APPROVED; refunded: boolean }
  /** Была решена или пропала — и снова на рассмотрении (покупатель подал ещё раз). */
  | { kind: "reopened" }
  /** Заявки больше нет в API — отозвана или ушла за окно. */
  | { kind: "gone" };

export function claimStep(
  stored: { claimOpenedAt: Date | null; claimStatus: number | null; claimResolvedAt: Date | null },
  last: { status?: number | null } | undefined,
  ctx: { now: Date; listsNonEmpty: boolean },
): ClaimStep {
  const status = typeof last?.status === "number" ? last.status : null;
  const decided = status === CLAIM_REJECTED || status === CLAIM_APPROVED;

  if (!stored.claimOpenedAt) {
    if (!last) return { kind: "none" };
    return { kind: "new", status, decided, refunded: status === CLAIM_APPROVED };
  }

  if (!stored.claimResolvedAt) {
    if (last) {
      return decided ? { kind: "decided", status: status as 1 | 2, refunded: status === CLAIM_APPROVED } : { kind: "none" };
    }
    const age = ctx.now.getTime() - stored.claimOpenedAt.getTime();
    // Пустые оба списка при живой свежей заявке — скорее сбой WB, чем отзыв.
    if (age < GONE_AFTER_MS) return { kind: "none" };
    if (!ctx.listsNonEmpty && age < API_WINDOW_MS) return { kind: "none" };
    return { kind: "gone" };
  }

  if (!last) return { kind: "none" };
  if (status === CLAIM_PENDING) return { kind: "reopened" };
  if (decided && status !== stored.claimStatus) {
    return { kind: "decided", status: status as 1 | 2, refunded: status === CLAIM_APPROVED };
  }
  return { kind: "none" };
}

/**
 * Что сделать с пометкой «Возврат открыт» по состоянию заявки.
 *
 * Открыта — пока заявка на рассмотрении или одобрена (деньги уходят — выкупать
 * нельзя). Отказ и пропажа гасят пометку подписью WB; если заявка потом
 * вернулась, такую пометку открываем снова. Погашенную человеком («Просто
 * выкупить», «✓ Договорились») не трогаем никогда.
 */
export function claimFlagAction(
  claim: { claimStatus: number | null; claimResolvedAt: Date | null },
  flag: { ackAt?: string | null; ackBy?: string | null } | undefined,
  /** Заказ уже выкуплен: пометка нужна, только пока заявку ещё можно отклонить
   *  (WPAVGY6, SSN637W — робуксы выданы, деньги вернули). Одобренная — поздно. */
  delivered = false,
): "add" | "ack-rejected" | "ack-gone" | "reopen" | "none" {
  if (delivered && claim.claimResolvedAt && claim.claimStatus === CLAIM_APPROVED) return "none";
  const open = !claim.claimResolvedAt || claim.claimStatus === CLAIM_APPROVED;
  if (open) {
    if (!flag) return "add";
    if (flag.ackAt && isClaimAutoAck(flag.ackBy)) return "reopen";
    return "none";
  }
  if (!flag || flag.ackAt) return "none";
  return claim.claimStatus === CLAIM_GONE ? "ack-gone" : "ack-rejected";
}

/** Заявка по заказу для людей и ИИ: открыта / одобрена / null (нет или закрыта в нашу пользу). */
export function claimState(m: { claimOpenedAt?: Date | null; claimStatus?: number | null; claimResolvedAt?: Date | null } | null | undefined): "open" | "approved" | null {
  if (!m?.claimOpenedAt) return null;
  if (!m.claimResolvedAt) return "open";
  return m.claimStatus === CLAIM_APPROVED ? "approved" : null;
}
