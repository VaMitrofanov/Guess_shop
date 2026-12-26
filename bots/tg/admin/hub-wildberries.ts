/**
 * 🟣 Wildberries Hub — admin analytics dashboard.
 *
 * Screens:
 *  - Main hub: today/yesterday, top products, stock alerts, FBS badge
 *  - Stocks & Runway: per-article stock with days-remaining forecast
 *  - Dynamics: this week vs last week with per-day bar chart
 *  - Unit Economics: profit calculator per product
 *  - Reviews: unanswered reviews & questions with inline reply
 *  - FBS: marketplace orders list
 *  - Products: price editing (unchanged from v1)
 *  - Codes: add / download (unchanged from v1)
 *  - Analytics: activation bar chart (unchanged from v1)
 */


import { queueAdminDigest } from "../../shared/admin-digest";
import { sendAdminNotice } from "../../shared/admin-notice";
import { db } from "../../shared/db";
import { escapeHtml } from "../../shared/notify";

import {
  getStocksWithRunway,
  getUnansweredReviews,
  captureNotifyState,
  flushFbsDigest,
  getFbsOrders,
} from "./wb-client";
import { runWbReviewCards } from "../wb-review-cards";

// ── Main Hub ─────────────────────────────────────────────────────────────────

/**
 * Call once at bot startup to begin background WB monitoring (every 15 min).
 *
 * Notification policy:
 *  - FBS orders:   hourly digest — accumulates delta across cycles, sends one
 *                  message per hour. Avoids spam at 100+ orders/day.
 *  - Low stock:    immediate — each newly-critical article fires once.
 *  - Reviews:      immediate — fires once per cycle if count increased.
 */
export function startWbMonitor(intervalMs = 15 * 60 * 1000): void {
  setInterval(async () => {
    try {
      const [fbs, stocks, reviews] = await Promise.all([
        getFbsOrders(),
        getStocksWithRunway(),
        getUnansweredReviews(),
      ]);
      const fbsCount         = fbs?.length ?? 0;
      const reviewCount      = reviews.length;
      const lowStockArticles = (stocks ?? [])
        .filter(s => s.runwayDays < 7 && s.runwayDays > 0)
        .map(s => s.article);

      const prev = captureNotifyState(fbsCount, reviewCount, lowStockArticles);
      if (!prev) return;

      // ── FBS: hourly digest ───────────────────────────────────────────────
      const newFbs    = fbsCount - prev.fbsCount;
      const digestBatch = flushFbsDigest(newFbs);
      if (digestBatch > 0) {
        // Делать нечего — строкой в суточную сводку.
        await queueAdminDigest(db, `🛒 FBS +${digestBatch}, всего в работе ${fbsCount}`);
      }

      // ── Low stock: immediate, one message per newly-critical article ─────
      const newLowStock = lowStockArticles.filter(a => !prev.lowStockArticles.includes(a));
      if (newLowStock.length > 0) {
        await sendAdminNotice({
          marker: "action",
          zone: "СИСТЕМА",
          title: "на складе WB кончается товар",
          lines: newLowStock.map(a => {
            const s = stocks?.find(st => st.article === a);
            return `<code>${escapeHtml(a)}</code> — ${s?.quantity ?? "?"} шт., хватит на ${s?.runwayDays ?? "?"} дн.`;
          }),
        });
      }

      // ── Reviews: immediate, with the content inlined ─────────────────────
      // The admin UI lives in the TWA and the old in-bot «Отзывы» hub is dead,
      // so a "open the Отзывы section" pointer leads nowhere. Instead we render
      // the new review(s) — rating + full text + which product — right in the
      // notification, so the admin sees what was written and the score at a glance.
      // 27.11.2026: отзыв привязывается к заказу по `lastOrderCreatedAt` — это
      // делают карточки плохих отзывов (`wb-review-cards`), здесь — 4–5★ и вопросы.
      const newReviews = reviewCount - prev.reviewCount;
      if (newReviews > 0) {
        // reviews is sorted newest-first → the freshest unanswered are the new ones.
        // ⭐ 1–3★ уходят отдельной карточкой с заказом и ответом (`wb-review-cards`, 27.11.2026).
        const cards = process.env.WB_REVIEW_CARDS !== "off";
        const shown = reviews.slice(0, Math.min(newReviews, 3))
          .filter(r => !(cards && r.kind === "review" && (r.stars ?? 5) <= 3));
        const waits = shown.some(r => r.kind === "question" || (r.stars ?? 5) <= 3);
        const lines = shown.map(r => {
          const what = r.kind === "question" ? "❓ вопрос" : `⭐ <b>${r.stars ?? "—"}/5</b>`;
          const txt = (r.text ?? "").trim();
          return `${what} · ${escapeHtml(r.author)}${r.article ? ` · <code>${escapeHtml(r.article)}</code>` : ""}` +
            (txt ? `\n<blockquote expandable>${escapeHtml(txt.slice(0, 900))}${txt.length > 900 ? "…" : ""}</blockquote>` : " · без текста");
        });
        if (!cards && newReviews > shown.length) lines.push(`<i>…и ещё ${newReviews - shown.length} на WB</i>`);
        // Хороший отзыв — просто новость (🟢, без звука); вопрос или плохая оценка ждут ответа.
        if (shown.length) await sendAdminNotice({
          marker: waits ? "action" : "done",
          zone: "ОТЗЫВ",
          title: shown.length > 1 ? `новых на WB: ${shown.length}` : shown[0].kind === "question" ? "вопрос на WB" : "новый отзыв на WB",
          lines,
        });
      }
      await runWbReviewCards().catch((e: unknown) => console.error("[wb-review-cards]", e instanceof Error ? e.message : e));
    } catch (err) {
      console.error("WB monitor error:", err);
    }
  }, intervalMs);
}

// ── Stocks & Runway ──────────────────────────────────────────────────────────

// ── Dynamics ─────────────────────────────────────────────────────────────────

// ── Realization Report ────────────────────────────────────────────────────────

// ── Advert Hub ────────────────────────────────────────────────────────────────

// ── Unit Economics ────────────────────────────────────────────────────────────

// ── What-if calculator (wbcon-style forecast for any price/denomination) ────────

// ── Reviews & Questions ───────────────────────────────────────────────────────

// ── FBS Orders ───────────────────────────────────────────────────────────────

// ── Products ─────────────────────────────────────────────────────────────────

// ── Price editing ────────────────────────────────────────────────────────────

// ── Add codes — denomination picker ──────────────────────────────────────────

// ── Analytics (activation bar chart) ─────────────────────────────────────────

// ── Recent Orders (legacy) ───────────────────────────────────────────────────

// ── Download unused codes ────────────────────────────────────────────────────

