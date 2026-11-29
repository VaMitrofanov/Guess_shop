"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowRight, ArrowUp, ChevronRight, EyeOff, MessageCircle, MessageSquareWarning,
  Puzzle, RefreshCw, Search, Ticket, Undo2, Zap, type LucideIcon,
} from "lucide-react";
import type { FirstInLine } from "@/types/first-in-line";
import type { PendingCodeOrders } from "@/lib/code-orders-pending";
import { fmtUsd, stockSpark, type RbxrubyOverviewView } from "@/lib/rbxruby-view";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import { HOME_RATES, homeBackground, homeTodo, rateCalc, type HomeStrip } from "@/lib/home-sections";
import { SECTION_COLORS, type SectionId } from "@/lib/section-colors";
import type { FirstFilter } from "@/lib/first-in-line-view";
import { C } from "./theme";
import { haptic } from "./haptics";
import { toast } from "./Toast";

/* ─────────────────────────────────────────────────────────────────────────────
   Главная TWA «Сейчас» — версия 3 мокапа (29.11.2026). Тексты полос —
   `home-sections.ts` (общий с сайтом), цвета — `section-colors.ts`.
   ───────────────────────────────────────────────────────────────────────── */

const API = "/api/twa/rbxruby";
const num = (n: number) => n.toLocaleString("ru-RU");
const ICONS: Record<SectionId, LucideIcon> = {
  rbxruby: Zap, codes: Ticket, direct: ArrowRight, rush: MessageSquareWarning, asks: MessageCircle,
  rebuy: RefreshCw, pinned: ArrowUp, hidden: EyeOff, wbReturns: Undo2, awaitingPass: Puzzle,
};

export default function HomeV3Twa({
  token, first, codes, wbClaims, awaitingPass, onSearch, onOpenWbClaims, onOpenAwaiting, onChanged, renderSection,
}: {
  token: string;
  first: FirstInLine | null;
  codes: PendingCodeOrders | null | undefined;
  wbClaims: number | null;
  awaitingPass: { orders: number; stale: number } | null;
  onSearch: (q: string) => void;
  onOpenWbClaims: () => void;
  onOpenAwaiting: () => void;
  onChanged: () => void;
  renderSection: (open: SectionId, filter: FirstFilter | null) => ReactNode;
}) {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [rbx, setRbx] = useState<RbxrubyOverviewView | null>(null);
  const [open, setOpen] = useState<SectionId | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    let alive = true;
    const load = () => fetch(API, { headers: auth, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((x) => { if (alive && x) setRbx(x); }).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 20_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [auth]);

  const ids = useMemo(() => (first?.rows ?? []).map((r) => r.id), [first]);
  const plan = useRbxrubyPlan(ids, API, auth);
  const input = { first, codes, rbx, buyable: plan.buyable, wbClaims, awaitingPass };
  const todo = homeTodo(input);
  const background = homeBackground(input);

  const tap = (s: HomeStrip) => {
    haptic.select();
    if (s.id === "hidden") { window.dispatchEvent(new Event("rbxruby:open")); return; }
    if (s.id === "wbReturns") { onOpenWbClaims(); return; }
    if (s.id === "awaitingPass") { onOpenAwaiting(); return; }
    setOpen((v) => (v === s.id ? null : s.id));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, color: C.textPrimary }}>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) onSearch(q.trim()); }}
        style={{ display: "flex", alignItems: "center", gap: 8, background: "rgba(255,255,255,0.07)", borderRadius: 12, padding: "0 12px", height: 46 }}>
        <Search size={17} color={C.textSecondary} aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Найти заказ" placeholder="Найти заказ: код, ник, пасс" enterKeyHint="search"
          style={{ background: "transparent", border: 0, color: C.textPrimary, font: "inherit", fontSize: 16, outline: "none", flexGrow: 1, minWidth: 0 }} />
      </form>

      <RbxHeroTwa rbx={rbx} auth={auth} onSaved={setRbx} />

      <section aria-label="Сделать" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Сделать</h2>
        {todo.map((s) => (
          <div key={s.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <StripTwa strip={s} open={open === s.id} onTap={() => tap(s)} plan={plan} onChanged={onChanged} />
            {open === s.id && renderSection(s.id, s.group ?? null)}
          </div>
        ))}
      </section>

      <section aria-label="В фоне" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>В фоне</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
          {background.map((s) => {
            const c = SECTION_COLORS[s.id];
            const Icon = ICONS[s.id];
            return (
              <button key={s.id} type="button" className="twa-press-sm" onClick={() => tap(s)} aria-expanded={open === s.id}
                style={{ display: "flex", flexDirection: "column", gap: 8, textAlign: "left", font: "inherit", color: C.textPrimary, background: c.bg, border: `1px solid ${open === s.id ? c.accent : c.border}`, borderRadius: 18, padding: 14, minHeight: 112 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 30, height: 30, borderRadius: 9, display: "grid", placeItems: "center", background: c.soft, color: c.accent }}><Icon size={16} aria-hidden="true" /></span>
                  <b style={{ fontSize: 22, fontWeight: 800, color: c.accent }}>{s.count ?? "—"}</b>
                </span>
                <b style={{ fontSize: 15, fontWeight: 600 }}>{s.title}</b>
                {s.progress != null && (
                  <span style={{ display: "block", height: 5, borderRadius: 3, background: "rgba(255,255,255,.08)", overflow: "hidden" }}>
                    <span style={{ display: "block", height: "100%", width: `${Math.round(s.progress * 100)}%`, background: c.accent }} />
                  </span>
                )}
                <span style={{ fontSize: 13, color: C.textSecondary }}>{s.line}</span>
              </button>
            );
          })}
        </div>
        {open && background.some((b) => b.id === open) && renderSection(open, background.find((b) => b.id === open)?.group ?? null)}
      </section>
    </div>
  );
}

function StripTwa({ strip: s, open, onTap, plan, onChanged }: {
  strip: HomeStrip; open: boolean; onTap: () => void; plan: ReturnType<typeof useRbxrubyPlan>; onChanged: () => void;
}) {
  const c = SECTION_COLORS[s.id];
  const Icon = ICONS[s.id];
  const ids = s.rbxIds ?? [];
  const [arm, setArm] = useState(false);
  useEffect(() => { if (!arm) return; const t = setTimeout(() => setArm(false), 4000); return () => clearTimeout(t); }, [arm]);
  const busy = ids.some((id) => plan.sending.has(id));
  const send = async () => {
    if (!arm) { haptic.impact("medium"); setArm(true); return; }
    setArm(false);
    const r = await plan.buy(ids);
    if (r.error) { haptic.notify("error"); toast(`RBXRUBY: ${r.error}`); }
    else { haptic.notify(r.sent ? "success" : "warning"); toast(`RBXRUBY: отправлено ${r.sent}${r.failed.length ? `, не ушло ${r.failed.length}` : ""}`); }
    onChanged();
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: 18, background: s.hot ? "#22161a" : c.bg, border: `1px solid ${s.hot ? c.accent + "55" : c.border}` }}>
      <button type="button" className="twa-press-sm" onClick={onTap} aria-expanded={open}
        style={{ display: "flex", alignItems: "center", gap: 12, background: "none", border: 0, padding: 0, color: C.textPrimary, font: "inherit", textAlign: "left", minHeight: 48 }}>
        <span style={{ width: 42, height: 42, borderRadius: 12, flex: "none", display: "grid", placeItems: "center", background: c.soft, color: c.accent }}><Icon size={20} aria-hidden="true" /></span>
        <span style={{ display: "flex", flexDirection: "column", gap: 2, flexGrow: 1, minWidth: 0 }}>
          <b style={{ fontSize: 18, fontWeight: 700 }}>{s.title}</b>
          <span style={{ fontSize: 14, color: C.textSecondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.line}</span>
        </span>
        <b style={{ fontSize: 24, fontWeight: 800, color: c.accent }}>{s.count ?? "—"}</b>
        <ChevronRight size={18} color={C.textTertiary} aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform .15s" }} />
      </button>
      {ids.length > 0 && (
        <button type="button" className="twa-press" disabled={busy} onClick={() => void send()}
          style={{ height: 44, borderRadius: 12, border: 0, font: "inherit", fontSize: 15, fontWeight: 700, background: arm ? C.orange : c.accent, color: c.onAccent }}>
          {busy ? "отправляем…" : arm ? "Точно? Нажмите ещё раз" : `Отдать ${ids.length} в RBXRUBY · ${fmtUsd(plan.sum(ids))}`}
        </button>
      )}
    </div>
  );
}

function RbxHeroTwa({ rbx, auth, onSaved }: { rbx: RbxrubyOverviewView | null; auth: Record<string, string>; onSaved: (d: RbxrubyOverviewView) => void }) {
  const c = SECTION_COLORS.rbxruby;
  const current = rbx?.settings.maxRate ?? 3;
  const [rate, setRate] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  if (!rbx || !rbx.configured) return null;
  const shown = rate ?? current;
  const calc = rateCalc(rbx, shown);
  const base = rateCalc(rbx, current);
  const ready = rbx.audit?.ready;
  const rates = Array.from(new Set([...HOME_RATES, current])).sort((a, b) => a - b);
  const openPanel = () => { haptic.select(); window.dispatchEvent(new Event("rbxruby:open")); };
  const save = async () => {
    setBusy(true);
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify({ action: "settings", settings: { maxRate: shown } }) })
      .then((r) => r.json()).catch(() => null);
    setBusy(false);
    if (res?.overview) { haptic.notify("success"); onSaved(res.overview); setRate(null); toast(`Потолок курса: ${shown}`); }
    else { haptic.notify("error"); toast("Не сохранилось"); }
  };
  const lowStock = rbx.stockUsable < (rbx.minUsefulPass ?? 715);
  return (
    <section aria-label="Автовыкуп" style={{ display: "flex", flexDirection: "column", gap: 12, background: c.bg, border: `1px solid ${c.border}`, borderRadius: 22, padding: 16 }}>
      <button type="button" className="twa-press-sm" onClick={openPanel}
        style={{ display: "flex", flexDirection: "column", gap: 10, background: "none", border: 0, padding: 0, color: C.textPrimary, font: "inherit", textAlign: "left" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
          <span style={{ width: 38, height: 38, borderRadius: 11, background: c.soft, color: c.accent, display: "grid", placeItems: "center" }}><Zap size={18} aria-hidden="true" /></span>
          <b style={{ fontSize: 18, fontWeight: 700, flexGrow: 1 }}>Автовыкуп</b>
          <span style={{ fontSize: 14, color: "#9fb8a8" }}>{fmtUsd(rbx.balance)}</span>
          <span style={{ fontSize: 15, fontWeight: 700, color: c.accent }}>Открыть ›</span>
        </span>
        <span style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <b style={{ fontSize: 42, fontWeight: 800, letterSpacing: -1, lineHeight: 1, color: c.accent }}>{ready ? ready.count : "—"}</b>
          <span style={{ color: "#9fb8a8" }}>из {rbx.audit?.total ?? "—"} можно</span>
        </span>
        {rbx.history.length > 1 && (
          <svg viewBox="0 0 300 40" width="100%" height="40" role="img" aria-label="Сток RBXRUBY за сутки">
            <path d={stockSpark(rbx.history, 300, 36)} fill="none" stroke={c.accent} strokeWidth="2.2" transform="translate(0,2)" />
          </svg>
        )}
        <span style={{ fontSize: 14, color: lowStock ? SECTION_COLORS.codes.accent : "#9fb8a8" }}>
          {lowStock ? `стока нет (${num(rbx.stockUsable)} R$) — ждём продавца` : `сток ${num(rbx.stockUsable)} R$ · один до ${num(rbx.maxInstant)}`}
        </span>
      </button>
      <div role="group" aria-label="Посчитать по цене" style={{ display: "grid", gridTemplateColumns: `repeat(${rates.length}, minmax(0, 1fr))`, gap: 6 }}>
        {rates.map((r) => (
          <button key={r} type="button" aria-pressed={r === shown} className="twa-press-sm"
            onClick={() => { haptic.select(); setRate(r === current ? null : r); }}
            style={{ height: 44, borderRadius: 12, font: "inherit", fontWeight: 700, fontSize: 16, ...(r === shown ? { background: c.accent, color: c.onAccent, border: 0 } : { background: "rgba(255,255,255,0.04)", color: "#c9d6cd", border: `1px solid ${c.border}` }) }}>
            {r.toFixed(1).replace(".", ",")}
          </button>
        ))}
      </div>
      <span style={{ fontSize: 15, color: "#c9d6cd" }}>
        все {ready?.count ?? 0} — <b style={{ color: C.textPrimary }}>≈ {fmtUsd(calc.usd)}</b>
        {shown !== current ? ` · ${calc.usd >= base.usd ? "+" : ""}${fmtUsd(Math.round((calc.usd - base.usd) * 100) / 100)} к ${current}` : " · текущий потолок"}
        {` · баланса на ${calc.cover} %`}
      </span>
      {shown !== current && (
        <button type="button" className="twa-press" disabled={busy} onClick={() => void save()}
          style={{ height: 44, borderRadius: 12, border: 0, font: "inherit", fontSize: 15, fontWeight: 700, background: c.accent, color: c.onAccent }}>
          {busy ? "…" : `Поставить потолок ${shown}`}
        </button>
      )}
    </section>
  );
}
