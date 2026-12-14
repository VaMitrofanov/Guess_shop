"use client";

import { useEffect, useState } from "react";
import { ScanSearch } from "lucide-react";
import { C } from "./theme";
import { STEP_DOT, type StepState } from "@/components/wait-ring";
import { ADMIN_TIME_ZONE } from "@/lib/admin-time";
import type { BuyerSnapshot, SnapshotBit, SnapshotRow, SnapshotStep, SnapshotTone } from "../../../../bots/shared/buyer-snapshot";

/* ─────────────────────────────────────────────────────────────────────────────
   🧾 «У клиента сейчас» (13.12.2026, холст «Ревью ботов», страница 3;
   14.12.2026 — карточка с кольцами).

   Ник, игра, пасс, ключ, связь одним блоком, чтобы не собирать их по ленте,
   ключу и контактам. Точка у строки — цвета своей дольки кольца в шапке
   (Код · Ник · Пасс · Выкуп · Робуксы), тап по дольке листает сюда.

   • Коротко (по умолчанию в TWA): одна строка на факт, то, что мешает, —
     красным. Когда мешать нечему и заказ готов, — «✓ всё сходится».
   • Подробнее (сразу в досье сайта): значение, откуда факт и когда, ярлык
     состояния и «История ключа» — попытки и проверки ника.

   Одна панель на TWA и досье: `/api/twa/order-snapshot` принимает и токен
   TWA, и сессию сайта. Правило — ядро `bots/shared/buyer-snapshot.ts`.
   ───────────────────────────────────────────────────────────────────────── */

const TONE: Record<SnapshotTone, string> = {
  ok: C.green,
  warn: C.orange,
  ours: C.accent,
  none: C.textSecondary,
};

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

/** Якорь строки для тапа по дольке: `snapshotAnchor(code)` + `[data-snap-step="nick"]`. */
export const snapshotAnchor = (code: string) => `snap-${code}`;

/** «14:02» сегодня, «13.12 14:02» раньше — по Москве. */
function mskTime(iso: string): string {
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString("ru-RU", { timeZone: ADMIN_TIME_ZONE });
  const time = d.toLocaleTimeString("ru-RU", { timeZone: ADMIN_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
  if (day(d) === day(new Date())) return time;
  return `${d.toLocaleDateString("ru-RU", { timeZone: ADMIN_TIME_ZONE, day: "2-digit", month: "2-digit" })} ${time}`;
}

/** Цвет точки: доля кольца по шагу; у «Связи» шага нет — по её состоянию. */
function dotColor(row: { step: SnapshotStep | null; tone: SnapshotTone }, steps: Partial<Record<SnapshotStep, StepState>> | null | undefined): string | null {
  if (row.step) {
    const state = steps?.[row.step];
    return state ? STEP_DOT[state] : null;
  }
  return row.tone === "ok" ? STEP_DOT.done : row.tone === "warn" ? STEP_DOT.bad : STEP_DOT.todo;
}

function Dot({ color }: { color: string | null }) {
  return <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, background: color ?? "transparent" }} />;
}

function Bits({ bits }: { bits: SnapshotBit[] }) {
  return (
    <>
      {bits.map((b, i) => (
        <span key={`${b.text}-${i}`}>
          {i > 0 && <span style={{ color: C.textTertiary }}> · </span>}
          <span style={b.warn ? { color: C.red, fontWeight: 650 } : undefined}>{b.text}</span>
        </span>
      ))}
    </>
  );
}

export default function BuyerSnapshotPanel({ code, token, defaultDetailed = false, steps, codeLine, ready = false }: {
  code: string;
  token: string;
  /** Сразу подробный вид — досье сайта, места хватает. */
  defaultDetailed?: boolean;
  /** Состояния долек кольца — точки строк того же цвета. */
  steps?: Partial<Record<SnapshotStep, StepState>> | null;
  /** «QK7T2LM · WB» — строка «Код» (TWA; в досье код и так крупно в шапке). */
  codeLine?: string | null;
  /** Заказ готов к выкупу: если мешать нечему — «✓ всё сходится». */
  ready?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<BuyerSnapshot | null>(null);
  const [detailed, setDetailed] = useState(defaultDetailed);

  useEffect(() => {
    let alive = true;
    fetch(`/api/twa/order-snapshot?code=${encodeURIComponent(code)}`, { headers: auth(token), cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setSnapshot(d?.snapshot ?? null); })
      .catch(() => { if (alive) setSnapshot(null); });
    return () => { alive = false; };
  }, [code, token]);

  if (!snapshot) return null;

  const warn = snapshot.problem;
  const allGood = ready && !warn;
  const briefRows: Array<Pick<SnapshotRow, "key" | "label" | "step" | "tone" | "brief">> = [
    ...(codeLine ? [{ key: "code" as const, label: "Код", step: "code" as const, tone: "ok" as const, brief: [{ text: codeLine }] }] : []),
    ...snapshot.rows.filter((r) => r.inBrief),
  ].map((r) => ({ ...r, key: r.key as SnapshotRow["key"] }));

  return (
    <section id={snapshotAnchor(code)} aria-label="У клиента сейчас" style={{
      margin: "12px 0", borderRadius: 20, padding: 16, display: "flex", flexDirection: "column",
      background: warn ? "linear-gradient(180deg, rgba(255,159,10,0.12), rgba(255,159,10,0.04))" : C.card,
      border: `1px solid ${warn ? "rgba(255,159,10,0.32)" : C.hairline}`,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 40 }}>
        <span style={{ width: 36, height: 36, borderRadius: 12, background: warn ? "rgba(255,159,10,0.18)" : "rgba(167,139,250,0.16)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <ScanSearch size={19} color={warn ? C.orange : C.accent} aria-hidden="true" />
        </span>
        <strong style={{ fontSize: 17, color: C.textPrimary, flex: 1, minWidth: 0 }}>
          У клиента сейчас
          {allGood && <span style={{ marginLeft: 8, fontSize: 14, fontWeight: 650, color: C.green, whiteSpace: "nowrap" }}>✓ всё сходится</span>}
        </strong>
        <button type="button" onClick={() => setDetailed((v) => !v)} aria-expanded={detailed}
          style={{ background: "none", border: 0, padding: "8px 0 8px 8px", color: C.accent, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>
          {detailed ? "кратко ‹" : "подробнее ›"}
        </button>
      </div>

      {!detailed && briefRows.map((row, i) => (
        <div key={row.key} data-snap-step={row.step ?? undefined} style={{
          display: "grid", gridTemplateColumns: "8px 52px minmax(0, 1fr)", gap: 10, alignItems: "baseline",
          padding: "9px 0", borderTop: `1px solid ${C.hairline}`, marginTop: i === 0 ? 10 : 0, scrollMarginTop: 90,
        }}>
          <Dot color={dotColor(row, steps)} />
          <span style={{ fontSize: 14, color: C.textSecondary }}>{row.label}</span>
          <span style={{ fontSize: 15, color: C.textPrimary, overflowWrap: "anywhere", lineHeight: 1.35 }}><Bits bits={row.brief} /></span>
        </div>
      ))}

      {/* Подробно: подпись и ярлык — строкой, значение и откуда оно — под ними во
          всю ширину (на телефоне в три колонки значение мялось по слову в строку). */}
      {detailed && snapshot.rows.map((row, i) => (
        <div key={row.key} data-snap-step={row.step ?? undefined} style={{
          display: "flex", flexDirection: "column", gap: 4,
          padding: "10px 0", borderTop: `1px solid ${C.hairline}`, marginTop: i === 0 ? 10 : 0, scrollMarginTop: 90,
        }}>
          <div style={{ display: "grid", gridTemplateColumns: "8px minmax(0, 1fr) auto", gap: 10, alignItems: "center" }}>
            <Dot color={dotColor(row, steps)} />
            <span style={{ fontSize: 14, color: C.textSecondary }}>{row.label}</span>
            <span style={{ fontSize: 14, fontWeight: 650, color: TONE[row.tone], background: `${TONE[row.tone]}1f`, border: `1px solid ${TONE[row.tone]}55`, borderRadius: 999, padding: "3px 10px", whiteSpace: "nowrap" }}>{row.chip}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingLeft: 18, minWidth: 0, overflowWrap: "anywhere" }}>
            <span style={{ fontSize: 15, fontWeight: 600, color: row.value ? C.textPrimary : C.textSecondary }}>{row.value ?? "—"}</span>
            {row.note && <span style={{ fontSize: 14, color: C.textSecondary, lineHeight: 1.35 }}>{row.note}</span>}
          </div>
        </div>
      ))}

      {detailed && snapshot.history.length > 0 && (
        <div style={{ borderTop: `1px solid ${C.hairline}`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 13, letterSpacing: ".06em", textTransform: "uppercase", color: C.textTertiary, fontWeight: 700 }}>История ключа</span>
          {snapshot.history.map((h, i) => (
            <div key={`${h.at}-${i}`} style={{ display: "grid", gridTemplateColumns: "88px minmax(0, 1fr)", gap: 8, fontSize: 14 }}>
              <span style={{ color: C.textTertiary, fontVariantNumeric: "tabular-nums" }}>{mskTime(h.at)}</span>
              <span style={{ color: h.warn ? C.red : C.textPrimary, overflowWrap: "anywhere" }}>{h.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
