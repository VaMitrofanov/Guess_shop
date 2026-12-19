"use client";

import { useEffect, useState } from "react";
import { Copy, ShieldCheck, Star } from "lucide-react";
import { C } from "./theme";
import { copyText } from "./clipboard";
import { haptic } from "./haptics";
import { toast } from "./Toast";

/* ─────────────────────────────────────────────────────────────────────────────
   🔎 «Отзыв этого покупателя» — пруф в карточке замороженного заказа
   (01.12.2026, владелец: «доказать, что отзыв мы видим, и не надо нас
   наёбывать»).

   Наглядно, в два ряда: момент покупки, который WB сам написал в отзыве, и
   момент нашего заказа в отчёте заказов WB. Совпали до секунды — зелёная
   плашка «= секунда в секунду». Под ними — готовый ответ покупателю
   (`reviewProofBuyerText`): факт, совпадение, «пока отзыв стоит — не
   выкупаем». Данные считает бот (`review-proof.ts`), здесь только показ.
   ───────────────────────────────────────────────────────────────────────── */

interface Proof {
  code: string;
  wbOrderId: string | null;
  feedbackId: string;
  stars: number;
  text: string | null;
  userName: string | null;
  reviewedAt: string | null;
  purchaseAt: string;
  orderAt: string | null;
  exact: boolean;
}

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

/** «21.11.2026» и «19:30:16» по Москве — дата и время отдельно, время крупно. */
function msk(iso: string | null): { day: string; time: string } {
  if (!iso) return { day: "—", time: "—" };
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return { day: "—", time: "—" };
  const d = new Date(t + 3 * 3600_000).toISOString();
  return { day: `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, time: d.slice(11, 19) };
}

function Stars({ n }: { n: number }) {
  const tone = n <= 2 ? C.red : n === 3 ? C.orange : C.yellow;
  return (
    <span aria-label={`${n} из 5`} style={{ display: "inline-flex", gap: 2 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} size={16} aria-hidden="true" color={i <= n ? tone : C.muted} fill={i <= n ? tone : "transparent"} />
      ))}
    </span>
  );
}

function Moment({ label, source, iso, accent }: { label: string; source: string; iso: string | null; accent: string }) {
  const m = msk(iso);
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 14px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: C.textPrimary }}>{label}</span>
        <span style={{ fontSize: 13, color: C.textSecondary }}>{source}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", flexShrink: 0 }}>
        <span style={{ fontSize: 20, fontWeight: 700, color: accent, fontVariantNumeric: "tabular-nums", letterSpacing: 0.3 }}>{m.time}</span>
        <span style={{ fontSize: 13, color: C.textSecondary, fontVariantNumeric: "tabular-nums" }}>{m.day} МСК</span>
      </div>
    </div>
  );
}

export default function ReviewProofPanel({ code, token }: { code: string; token: string }) {
  const [data, setData] = useState<{ proof: Proof | null; buyerText: string | null } | null>(null);
  const [showText, setShowText] = useState(false);
  /** На сайте тостов TWA нет — подтверждение прямо на кнопке. */
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/twa/review-proof?code=${encodeURIComponent(code)}`, { headers: auth(token), cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setData(d ?? { proof: null, buyerText: null }); })
      .catch(() => { if (alive) setData({ proof: null, buyerText: null }); });
    return () => { alive = false; };
  }, [code, token]);

  const p = data?.proof;
  if (!p) return null;
  const match = p.exact ? C.green : C.orange;
  const reviewDay = msk(p.reviewedAt).day;

  function copy(text: string, what: string) {
    copyText(text);
    haptic.notify("success");
    toast(`${what} скопирован`, "success");
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  }

  return (
    <section aria-label="Отзыв этого покупателя на WB" style={{
      margin: "12px 0", borderRadius: 20, padding: 16, display: "flex", flexDirection: "column", gap: 12,
      background: "linear-gradient(180deg, rgba(100,210,255,0.12), rgba(100,210,255,0.04))", border: "1px solid rgba(100,210,255,0.30)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ width: 36, height: 36, borderRadius: 12, background: "rgba(100,210,255,0.18)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <ShieldCheck size={19} color="#64d2ff" aria-hidden="true" />
        </span>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <strong style={{ fontSize: 17, color: C.textPrimary }}>Отзыв этого покупателя на WB</strong>
          <span style={{ fontSize: 14, color: C.textSecondary }}>за него заказ и заморожен</span>
        </div>
      </div>

      {/* Сам отзыв */}
      <div style={{ background: "rgba(0,0,0,0.22)", borderRadius: 14, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Stars n={p.stars} />
          <span style={{ fontSize: 14, color: C.textSecondary }}>{p.userName ?? "без имени"} · {reviewDay}</span>
        </div>
        <span style={{ fontSize: 16, lineHeight: 1.4, color: p.text ? C.textPrimary : C.textSecondary }}>
          {p.text ? `«${p.text}»` : "Без текста — только оценка"}
        </span>
      </div>

      {/* Сверка: два документа WB */}
      <div style={{ borderRadius: 14, border: `1px solid ${C.hairline}`, background: "rgba(255,255,255,0.04)", overflow: "hidden" }}>
        <Moment label="Покупка автора отзыва" source="WB пишет в самом отзыве" iso={p.purchaseAt} accent={C.textPrimary} />
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 14px" }}>
          <span style={{ flex: 1, height: 1, background: C.hairline }} />
          <span style={{ fontSize: 14, fontWeight: 700, color: match, background: `${match}1f`, border: `1px solid ${match}55`, borderRadius: 999, padding: "4px 12px", whiteSpace: "nowrap" }}>
            {p.exact ? "= секунда в секунду" : p.orderAt ? "≈ не до секунды" : "отчёта WB ещё нет"}
          </span>
          <span style={{ flex: 1, height: 1, background: C.hairline }} />
        </div>
        <Moment label={p.wbOrderId ? `Наш заказ WB №${p.wbOrderId}` : "Наш заказ"} source="отчёт заказов WB" iso={p.orderAt} accent={p.exact ? C.green : C.textPrimary} />
      </div>

      <span style={{ fontSize: 14, color: C.textSecondary, lineHeight: 1.4 }}>
        {p.exact
          ? "Два документа WB сходятся до секунды: отзыв оставлен с аккаунта, с которого куплен этот заказ."
          : "Секунда не совпала — такой отзыв заказ не морозит. Проверьте вручную."}
      </span>

      {data?.buyerText && p.exact && (
        <>
          <button type="button" className="twa-press" onClick={() => copy(data.buyerText!, "Ответ")}
            style={{ minHeight: 50, border: 0, borderRadius: 14, background: "#64d2ff", color: "#04202b", fontSize: 16, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
            <Copy size={17} aria-hidden="true" /> {copied === "Ответ" ? "Скопировано ✓" : "Скопировать ответ покупателю"}
          </button>
          <button type="button" onClick={() => setShowText((v) => !v)} aria-expanded={showText}
            style={{ minHeight: 40, border: 0, background: "none", color: C.textSecondary, fontSize: 15 }}>
            {showText ? "Скрыть текст" : "Что получит покупатель"}
          </button>
          {showText && (
            <div style={{ whiteSpace: "pre-wrap", fontSize: 15, lineHeight: 1.45, color: C.textPrimary, background: "rgba(0,0,0,0.22)", borderRadius: 14, padding: "12px 14px" }}>
              {data.buyerText}
            </div>
          )}
        </>
      )}
      <button type="button" onClick={() => copy(p.feedbackId, "ID отзыва")}
        style={{ alignSelf: "flex-start", minHeight: 36, border: 0, background: "none", color: C.textTertiary, fontSize: 14, padding: 0 }}>
        ID отзыва: {p.feedbackId} {copied === "ID отзыва" ? "✓" : "⧉"}
      </button>
    </section>
  );
}
