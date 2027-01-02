/* ─────────────────────────────────────────────────────────────────────────────
   ↩ Заявки покупателей на возврат: отметка на заказе и сообщение админам.
   ───────────────────────────────────────────────────────────────────────── */

import { fetchBuyerClaims } from "../wb-delivery-api";
import { wbClaimDate } from "../wb-delivery-contract";
import { type ClaimHoldOutcome, notifyWbBuyerClaim, notifyWbClaimResolved } from "../wb-delivery-admin-notify";
import { holdForProblem, type ProblemHoldResult } from "../order-hold";
import { CLAIM_GONE, CLAIM_PENDING, claimStep, pickClaims } from "../wb-claim-state";
import { identityLinesFor } from "../buyer-identity";
import { escapeHtml } from "../notify";
import { audit, type Db, safeErrorCode, type WbDeliverySyncResult } from "./core";

/** Заморозка по заявке. Ошибка не роняет синк: алерт важнее, а последний
 *  рубеж — `assertOrderBuyable` в пути выкупа — проверит заявку сам. */
async function claimHold(
  db: Db,
  code: string | null,
  kind: "WB_CLAIM",
  reason: string | null,
  refunded: boolean,
  openedAt: Date | null = null,
): Promise<ProblemHoldResult | null> {
  if (!code) return null;
  return holdForProblem(db, { wbCode: code, kind: refunded ? "WB_CLAIM_REFUNDED" : kind, detail: reason, eventAt: openedAt })
    .catch((error) => {
      console.error(`[WbDbsSync] заморозка по заявке ${code} не встала:`, safeErrorCode(error));
      return null;
    });
}

function claimHoldOutcome(hold: ProblemHoldResult | null): ClaimHoldOutcome {
  if (!hold || !hold.ok) return "failed";
  if (hold.alreadyCompleted) return "already_delivered";
  if (hold.flagged) return "flagged";
  if (hold.internalStatus === "IN_PROGRESS") return "held_in_progress";
  if (hold.awaitingOrder) return "held_code";
  return "held";
}

/**
 * Заявки покупателей на возврат → отметка на заказе доставки.
 *
 * Зачем вообще: в статусах DBS возврата не видно. `XKFFJUU` (WB 5722328333)
 * числился `receive/sold`, покупатель уже открыл заявку («заказали подруге, а
 * там надо создавать геймпасс»), а бот продолжал слать «ваши 500 R$ ждут
 * получения» — два напоминания поверх открытого спора.
 *
 * Связь — по `srid`, это тот же `rid`, что у нашей строки доставки. Текст
 * заявки сохраняем: чаще всего это диагноз продукту, а не жалоба на доставку,
 * и читать его стоит целиком.
 */
/* Значения `status` заявки — в `wb-claim-state.ts` (0 — рассматривается,
   1 — отказ, 2 — одобрено; до 01.12.2026 здесь ошибочно считали «2 — решено,
   остальное идёт», и отказ WB не закрывал заявку никогда). */
export async function syncBuyerClaims(db: Db, out: WbDeliverySyncResult, now = new Date()) {
  type SeenClaim = {
    dt: string | undefined; reason: string | undefined; status: number | undefined; statusEx: number | undefined;
    id: string; nmId: number | undefined; orderDt: string | undefined; title: string | undefined; price: number | undefined;
    actions: string[];
  };
  // Заявок по одному заказу бывает несколько (отказ → повтор): копим все, дальше
  // первая даёт момент начала спора, последняя — где он сейчас (`pickClaims`).
  const bySrid = new Map<string, SeenClaim[]>();
  for (const isArchive of [false, true]) {
    for (const claim of await fetchBuyerClaims(isArchive)) {
      if (!claim.srid) continue;
      const list = bySrid.get(claim.srid) ?? [];
      list.push({
        dt: claim.dt,
        reason: claim.user_comment,
        status: claim.status,
        statusEx: claim.status_ex,
        id: claim.id,
        nmId: claim.nm_id,
        orderDt: claim.order_dt,
        title: claim.imt_name,
        price: claim.price,
        actions: claim.actions,
      });
      bySrid.set(claim.srid, list);
    }
  }

  /* Свои: всё, что WB отдал сейчас, плюс наши незакрытые заявки — их WB мог
     уже убрать (отозвана или ушла за окно ~14 дней), и это тоже исход. */
  const orders = await db.wbMarketplaceOrder.findMany({
    where: {
      OR: [
        ...(bySrid.size ? [{ rid: { in: [...bySrid.keys()] } }] : []),
        { claimOpenedAt: { not: null }, claimResolvedAt: null, cancelledAt: null },
      ],
    },
    select: {
      id: true, rid: true, wbOrderId: true, claimOpenedAt: true, claimStatus: true, claimResolvedAt: true,
      cancelledAt: true, denominationSnapshot: true, buyerName: true,
      wbCode: { select: { code: true } },
    },
  });

  for (const order of orders) {
    const picked = order.rid ? pickClaims(bySrid.get(order.rid) ?? []) : null;
    const claim = picked?.last;
    const step = claimStep(order, claim, { now, listsNonEmpty: bySrid.size > 0 });

    if (step.kind === "new" && picked && claim) {
      const openedAt = wbClaimDate(picked.first.dt);
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: {
          claimOpenedAt: openedAt,
          claimReason: (picked.first.reason ?? claim.reason)?.slice(0, 500) ?? null,
          claimStatus: step.status,
          claimResolvedAt: step.decided ? now : null,
        },
      });
      await audit(db, order.id, "BUYER_CLAIM_SEEN", `claim:${order.id}`, {
        openedAt: openedAt.toISOString(),
        reason: picked.first.reason ?? null,
        status: step.status,
        // Что WB разрешает продавцу по свежей заявке — пока не знаем, бывает ли
        // у нерешённой «отклонить» (01.12.2026: у решённых только «вернуть»).
        actions: claim.actions.join(",") || null,
      });
      out.newClaims += 1;
      /* Заявка = деньги могут уйти покупателю. До 24.10.2026 тут был только
         алерт, а заказ оставался в очереди выкупа (JR7HTSW). Сейчас (27.11)
         по нерешённой заявке — пометка, по одобренной — заморозка. Ставим по
         КОДУ: сядет и на заказ, которого ещё нет. */
      const hold = await claimHold(db, order.wbCode?.code ?? null, "WB_CLAIM", claim.reason ?? null, step.refunded, openedAt);
      await notifyWbBuyerClaim({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        reason: claim.reason ?? null,
        hold: claimHoldOutcome(hold),
        search: claimSearchLines({ ...claim, wbOrderId: order.wbOrderId, buyerName: order.buyerName }),
        who: await identityLinesFor(db, order.id).catch(() => [] as string[]),
      }).catch(() => undefined);
      continue;
    }

    /* Исход уже известной заявки. Другого источника нет: статус DBS-заказа
       меняется только в момент возврата денег, а это от полутора суток
       (`XKFFJUU`) до восьми (`BJUM4MN`) после решения. */
    if (step.kind === "decided") {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: step.status, claimResolvedAt: now },
      });
      // Тип события тот же, что и раньше, — у досье на сайте есть подпись; исход — в payload.
      await audit(db, order.id, "BUYER_CLAIM_RESOLVED", `claim-${step.status}:${claim?.id ?? order.id}`, {
        outcome: step.refunded ? "approved" : "rejected",
        status: claim?.status ?? null,
        statusEx: claim?.statusEx ?? null,
      }).catch(() => {});
      /* Одобрение морозит заказ — деньги уходят. Отказ просто закрывает
         заявку: пометку «Возврат открыт» гасит `syncClaimFlags`, заказ
         остаётся в очереди (владелец 27.11: лучше выкупить, чем возвращать).
         Админам — только одобрение («увед = задача»). */
      // Заказ уже отменён WB — деньги ушли раньше, звать некого (AGC77PL).
      if (order.cancelledAt) continue;
      if (step.refunded) {
        await claimHold(db, order.wbCode?.code ?? null, "WB_CLAIM", null, true);
      }
      notifyWbClaimResolved({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        refunded: step.refunded,
      });
      continue;
    }

    if (step.kind === "gone") {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: CLAIM_GONE, claimResolvedAt: now },
      });
      await audit(db, order.id, "BUYER_CLAIM_RESOLVED", `claim-gone:${order.id}:${order.claimOpenedAt?.toISOString() ?? ""}`, {
        outcome: "gone",
        status: order.claimStatus ?? null,
      }).catch(() => {});
      continue;
    }

    if (step.kind === "reopened" && claim) {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: CLAIM_PENDING, claimResolvedAt: null },
      });
      await audit(db, order.id, "BUYER_CLAIM_SEEN", `claim-reopened:${claim.id}`, {
        reopened: true,
        reason: claim.reason ?? null,
      }).catch(() => {});
      // Покупатель подал заново — это снова задача: тот же алерт, что и на первую.
      await notifyWbBuyerClaim({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        reason: claim.reason ?? null,
        hold: "flagged",
        search: claimSearchLines({ ...claim, wbOrderId: order.wbOrderId, buyerName: order.buyerName }),
        who: await identityLinesFor(db, order.id).catch(() => [] as string[]),
      }).catch(() => undefined);
    }
  }
}

/**
 * 🔎 Чем найти заявку в кабинете WB (27.11.2026, владелец: «данные для лёгкого
 * поиска, кто это на WB»). Время заявки WB отдаёт московским без зоны — как есть.
 */
export function claimSearchLines(c: {
  id: string; nmId?: number; orderDt?: string; dt?: string; title?: string; price?: number;
  wbOrderId: string; buyerName: string | null;
}): string[] {
  const msk = (s?: string) => (s ? s.slice(0, 16).replace("T", " ").replace(/^(\d{4})-(\d\d)-(\d\d)/, "$3.$2.$1") + " МСК" : null);
  return [
    `• покупатель: <b>${escapeHtml(c.buyerName ?? "имя не пришло")}</b>`,
    `• заказ WB: <code>${escapeHtml(c.wbOrderId)}</code>${msk(c.orderDt) ? ` · оформлен ${msk(c.orderDt)}` : ""}`,
    c.nmId ? `• артикул: <code>${c.nmId}</code>${c.title ? ` · ${escapeHtml(c.title.slice(0, 60))}` : ""}` : null,
    msk(c.dt) ? `• заявка: ${msk(c.dt)}${typeof c.price === "number" ? ` · ${c.price} ₽` : ""}` : null,
    `• номер заявки: <code>${escapeHtml(c.id)}</code>`,
  ].filter((l): l is string => Boolean(l));
}
