"use client";

import { C } from "./theme";
import { RobuxRing } from "@/components/wait-ring";
import { buildBuyoutSummary, robuxView, type BuyoutOrderInput } from "@/lib/buyout-summary";

/* ─────────────────────────────────────────────────────────────────────────────
   💎 «Робуксы у клиента» (14.12.2026, карточка с кольцами — вид «Готово»).

   После выкупа в карточке остаётся один вопрос: дошли ли робуксы. Кольцо —
   дни с выкупа (серый пунктир: мяч у Roblox, срочности нет), ответ клиента на
   «пришли ли робуксы?», отзыв, связь и «Следующий шаг» — обычно «ничего».
   Дни видят только админы: клиенту срок Pending не называем (решение 26.10).
   Одна панель на TWA и досье; правило — `robuxView` в `@/lib/buyout-summary`.
   ───────────────────────────────────────────────────────────────────────── */

const TONE_COLOR = { green: C.green, red: C.red, orange: C.orange, neutral: C.textPrimary, muted: C.textSecondary } as const;

export default function RobuxPanel({ order, contact }: {
  order: BuyoutOrderInput;
  /** «Telegram · канал ✓», «ВК»; `null` — писать некуда. */
  contact: string | null;
}) {
  const view = robuxView(order);
  if (!view) return null;
  const review = buildBuyoutSummary(order)?.rows.find((r) => r.key === "review") ?? null;
  const rows: Array<{ label: string; value: string; color: string }> = [
    ...(review ? [{ label: "Отзыв", value: review.value, color: TONE_COLOR[review.tone] }] : []),
    { label: "Связь", value: contact ?? "писать некуда — только чат WB", color: contact ? C.textPrimary : C.orange },
  ];
  const nextBad = view.next.tone === "red";
  return (
    <section data-snap-step="robux" aria-label="Робуксы у клиента" style={{
      margin: "12px 0", borderRadius: 20, padding: 16, display: "flex", flexDirection: "column", gap: 12,
      background: C.card, border: `1px solid ${C.hairline}`, scrollMarginTop: 90,
    }}>
      <strong style={{ fontSize: 17, color: C.textPrimary }}>Робуксы у клиента</strong>
      <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
        <RobuxRing kind={view.ring.kind} text={view.ring.text} size={64} />
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span style={{ fontSize: 15, fontWeight: 650, color: C.textPrimary }}>{view.headline}</span>
          <span style={{ fontSize: 14, color: TONE_COLOR[view.answer.tone] }}>{view.answer.text}</span>
        </div>
      </div>
      {rows.map((r) => (
        <div key={r.label} style={{ display: "grid", gridTemplateColumns: "60px minmax(0, 1fr)", gap: 10, fontSize: 15, paddingTop: 10, borderTop: `1px solid ${C.hairline}` }}>
          <span style={{ fontSize: 14, color: C.textSecondary }}>{r.label}</span>
          <span style={{ color: r.color, overflowWrap: "anywhere" }}>{r.value}</span>
        </div>
      ))}
      <div style={{
        display: "flex", flexDirection: "column", gap: 4, borderRadius: 12, padding: 11,
        background: nextBad ? `${C.red}17` : `${C.green}12`, border: `1px solid ${nextBad ? `${C.red}59` : `${C.green}40`}`,
      }}>
        <span style={{ fontSize: 13, letterSpacing: ".06em", textTransform: "uppercase", color: C.textTertiary, fontWeight: 700 }}>Следующий шаг</span>
        <b style={{ fontSize: 15, color: nextBad ? C.red : C.textPrimary }}>{view.next.title}</b>
        <span style={{ fontSize: 14, color: C.textSecondary, lineHeight: 1.35 }}>{view.next.reason}</span>
      </div>
    </section>
  );
}
