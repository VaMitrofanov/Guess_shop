"use client";

import { Supplier } from "@/components/admin/overview/shift";
import { useCallback, useEffect, useRef, useState } from "react";
import { C } from "./theme";
import { haptic } from "./haptics";
import { toast } from "./Toast";
import BottomSheet from "./BottomSheet";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import { useRbxrubyBoard } from "@/lib/use-rbxruby-board";
import { RaiseIcon } from "@/components/icons/order-marks";
import { SERVICE_HEX, SpanRing, TimerRing } from "@/components/wait-ring";
import { rbxrubyTheory } from "@/lib/home-sections";
import {
  LANES, LANE_LABEL, MARKET_SCALE, MARKET_TICKS, NOMINALS, RATE_PRESETS,
  RB_BUYNOW, agoLabel, ageLabel, availableAt, boardFeedMatches, canBuyNowCard, boardFoundCount, boardQuery, filterBoard, biggestNominalFor, boardPlanText, episodeLabel, fmtUsd, hhmm, laneLabel, minutesLabel, partAmountLabel, partsLabel, secondsTo, stockSpark, timesLabel,
  type RbxrubyBoardCardView, type RbxrubyBoardView, type RbxrubyOverviewView, type RbxrubyOrderView, type RbxrubySettingsView,
} from "@/lib/rbxruby-view";

/* 🤖 RBXRUBY в TWA (28.11.2026): раздел «Автовыкуп» (29.11 — «Выкупить сейчас», очередь, рынок,
   лента; правила шторкой), пульт над меню, блок в карточке заказа.
   Подтверждение — вторым нажатием: window.confirm в Telegram WebView молча отвечает «нет». */

const API = "/api/twa/rbxruby";
const num = (n: number) => n.toLocaleString("ru-RU");
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".0", "")}k` : String(n));

const CSS = `
@keyframes rbxPulse{0%{box-shadow:0 0 0 0 rgba(48,209,88,.55)}70%{box-shadow:0 0 0 9px rgba(48,209,88,0)}100%{box-shadow:0 0 0 0 rgba(48,209,88,0)}}
@keyframes rbxDrop{0%{opacity:0;transform:translateY(-12px);background:rgba(48,209,88,.28)}60%{opacity:1;transform:none}100%{background:transparent}}
@keyframes rbxPop{0%{transform:scale(.5);opacity:0}60%{transform:scale(1.15);opacity:1}100%{transform:scale(1)}}
@keyframes rbxSpin{to{transform:rotate(360deg)}}
@keyframes rbxArm{0%,100%{filter:brightness(1)}50%{filter:brightness(1.3)}}
.rbx-live{width:9px;height:9px;border-radius:50%;background:${C.green};animation:rbxPulse 1.6s infinite}
.rbx-drop{animation:rbxDrop 1.8s cubic-bezier(.2,.8,.2,1) both}
.rbx-pop{animation:rbxPop .45s cubic-bezier(.2,.8,.2,1) both}
.rbx-spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(10,132,255,.3);border-top-color:${C.blue};animation:rbxSpin .9s linear infinite;flex:none}
.rbx-arm{animation:rbxArm .8s infinite}
@keyframes rbxFlash{0%{box-shadow:0 0 0 0 rgba(48,209,88,.7)}100%{box-shadow:0 0 0 14px rgba(48,209,88,0)}}
.rbx-flash{animation:rbxFlash 1.4s ease-out;border-color:rgba(48,209,88,.7)!important}
`;

async function post(token: string, body: Record<string, unknown>) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, ...(data as { message?: string; error?: string; overview?: RbxrubyOverviewView }) };
}

const btn = (primary: boolean, danger = false): React.CSSProperties => ({
  font: "inherit", fontSize: 15, fontWeight: 600, minHeight: 46, borderRadius: 12, border: 0, flex: 1,
  background: primary ? C.blue : "rgba(255,255,255,0.10)", color: danger ? C.red : primary ? "#fff" : C.textPrimary,
  cursor: "pointer",
});
const chip = (on: boolean): React.CSSProperties => ({
  font: "inherit", fontSize: 15, minHeight: 40, padding: "0 12px", borderRadius: 999,
  border: `1px solid ${on ? C.blue : "rgba(255,255,255,0.16)"}`, background: on ? C.blue : "transparent", color: on ? "#fff" : C.textPrimary,
});

/* ── Правила шторкой (общая для раздела и пульта), 29.11.2026 ─────────────── */

function RulesSheet({ open, onClose, data, save, onDry }: {
  open: boolean; onClose: () => void; data: RbxrubyOverviewView;
  save: (patch: Partial<RbxrubySettingsView>) => void; onDry?: () => void;
}) {
  const s = data.settings;
  const at = availableAt(data.offers, s.maxRate);
  const pick = (patch: Partial<RbxrubySettingsView>) => { haptic.select(); save(patch); };
  return (
    <BottomSheet open={open} onClose={onClose} ariaLabel="Правила автовыкупа">
      <div style={{ display: "flex", flexDirection: "column", gap: 18, padding: "4px 16px 24px", color: C.textPrimary }}>
        <div style={{ fontSize: 18, fontWeight: 700 }}>Правила автовыкупа</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 14, color: C.textSecondary }}>Потолок курса, $ за 1000 R$</span>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button type="button" aria-label="Курс меньше" onClick={() => pick({ maxRate: Math.round((s.maxRate - 0.1) * 10) / 10 })} style={stepBtn}>−</button>
            <span style={{ flexGrow: 1, textAlign: "center", fontSize: 30, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{s.maxRate.toFixed(1)}</span>
            <button type="button" aria-label="Курс больше" onClick={() => pick({ maxRate: Math.round((s.maxRate + 0.1) * 10) / 10 })} style={stepBtn}>+</button>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            {RATE_PRESETS.map((v) => <button key={v} type="button" onClick={() => pick({ maxRate: v })} style={{ ...chip(Math.abs(v - s.maxRate) < 0.01), flex: 1, borderRadius: 10 }}>{v}</button>)}
          </div>
          <span style={{ fontSize: 14, color: C.textSecondary }}>
            {at.robux ? `Сейчас ${num(at.robux)} R$, один продавец до ${num(at.maxOne)}` : "По этому курсу продавцов сейчас нет — заказы будут ждать"}
          </span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 14, color: C.textSecondary }}>Группы</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {LANES.map((l) => <button key={l} type="button" style={chip(s.lanes.includes(l))} onClick={() => pick({ lanes: s.lanes.includes(l) ? s.lanes.filter((x) => x !== l) : [...s.lanes, l] })}>{LANE_LABEL[l]}</button>)}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 14, color: C.textSecondary }}>Номиналы (ничего не выбрано — все)</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {NOMINALS.map((n) => <button key={n} type="button" style={chip(s.nominals.includes(n))} onClick={() => pick({ nominals: s.nominals.includes(n) ? s.nominals.filter((x) => x !== n) : [...s.nominals, n] })}>{num(n)} R$</button>)}
          </div>
        </div>
        {([
          ["Заказов за проход (раз в минуту)", "perTick", 1, 1, 10],
          ["Тратить в сутки до, $", "dailyUsd", 5, 5, 1000],
          ["Заказы старше, ч (0 — любые)", "minAgeHours", 6, 0, 168],
        ] as const).map(([label, key, step, lo, hi]) => (
          <div key={key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 15, flexGrow: 1 }}>{label}</span>
            <button type="button" aria-label={`${label}: меньше`} onClick={() => pick({ [key]: Math.max(lo, s[key] - step) })} style={stepSm}>−</button>
            <b style={{ minWidth: 44, textAlign: "center", fontSize: 18 }}>{s[key]}</b>
            <button type="button" aria-label={`${label}: больше`} onClick={() => pick({ [key]: Math.min(hi, s[key] + step) })} style={stepSm}>+</button>
          </div>
        ))}
        <label style={{ display: "flex", alignItems: "flex-start", gap: 12, fontSize: 15 }}>
          <input type="checkbox" checked={s.catcher !== false} onChange={(e) => pick({ catcher: e.target.checked })} style={{ width: 22, height: 22, accentColor: C.green, flex: "none", marginTop: 1 }} />
          <span>Ловец курса: продавец дешевле 3 — выкупать под него сразу всё, что потянет; итог — в «Уведы»</span>
        </label>
        {onDry && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <button type="button" onClick={() => { haptic.select(); onDry(); }} style={{ ...btn(false), flex: "none" }}>Пробный прогон без денег</button>
            <span style={{ fontSize: 13, color: C.textTertiary }}>Раз в минуту проходит очередь и пишет, что купил бы, — ничего не покупает. Пока включён, автовыкуп не выкупает.</span>
          </div>
        )}
        <div style={{ fontSize: 14, color: C.textTertiary }}>Сохраняется сразу, действует со следующего прохода.{s.by ? ` Последним менял ${s.by}.` : ""}</div>
      </div>
    </BottomSheet>
  );
}

const stepBtn: React.CSSProperties = { font: "inherit", fontSize: 22, width: 48, height: 48, borderRadius: 12, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary };
const stepSm: React.CSSProperties = { font: "inherit", width: 40, height: 40, borderRadius: 10, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary };

/** Открыть карточку заказа в «Заказах» (TwaApp слушает `twa:open-order`), шторку — закрыть. */
function openOrder(code: string) {
  haptic.select();
  window.dispatchEvent(new Event("rbxruby:close"));
  window.dispatchEvent(new CustomEvent("twa:open-order", { detail: { code } }));
}

/** Экран «Автовыкуп» в нижнем меню (вместо «Доставки», 29.11.2026). */
export function RbxrubyScreen({ token }: { token: string }) {
  return <div style={{ paddingTop: 8 }}><RbxrubyBoardTwa token={token} /></div>;
}

/* ── Раздел «Автовыкуп» в TWA (29.11.2026, мокап утверждён) ──────────────────
   Вкладки: Сейчас (ноют + выгодный курс) · Очередь (поднятые → по очереди → ждут →
   руками) · Рынок · Лента. Данные и действия — `useRbxrubyBoard`, как на сайте. */

const LANE_TONE: Record<string, [string, string]> = {
  pinned: ["#bef264", "#26330f"], rebuy: ["#f0abfc", "#3a1640"], direct: ["#9db2ff", "#14254a"],
  rush: ["#fca5a5", "#3d1418"], asks: ["#fde047", "#33290c"], queue: ["#d4d4d8", "rgba(255,255,255,0.08)"],
};
const laneTag = (lane: string): React.CSSProperties => {
  const [c, bg] = LANE_TONE[lane] ?? LANE_TONE.queue;
  return { fontSize: 12, fontWeight: 700, padding: "3px 8px", borderRadius: 999, background: bg, color: c, whiteSpace: "nowrap" };
};
const ageColor = (h: number) => (h >= 24 ? "#ff8a80" : h >= 12 ? "#ffb340" : "#d4d4d8");
const planColor = (c: RbxrubyBoardCardView) => {
  const p = c.plan;
  return p.kind === "ok" ? (!p.funded ? C.orange : p.good ? C.green : C.textPrimary) : p.kind === "wait" ? C.orange : p.kind === "busy" ? "#9db2ff" : "#ff8a80";
};
const funded = (c: RbxrubyBoardCardView | undefined) => Boolean(c && c.plan.kind === "ok" && c.plan.funded);


export function RbxrubyBoardTwa({ token }: { token: string }) {
  const headers = { Authorization: `Bearer ${token}` };
  const b = useRbxrubyBoard({
    api: API, ordersApi: "/api/twa/orders", headers,
    onToast: (text, error) => { haptic.notify(error ? "error" : "success"); toast(text, error ? "error" : "success"); },
  });
  const [tab, setTab] = useState<"now" | "queue" | "market" | "feed">("now");
  const [rules, setRules] = useState(false);
  const [arm, setArm] = useState<string | null>(null);
  /** 🔍 Поиск только по разделу (30.11.2026): «Сейчас», «Очередь», «Лента». */
  const [q, setQ] = useState("");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!arm) return; const t = setTimeout(() => setArm(null), 4000); return () => clearTimeout(t); }, [arm]);
  const confirm = (key: string, run: () => void) => {
    if (arm === key) { setArm(null); haptic.impact("medium"); run(); } else { haptic.impact("light"); setArm(key); }
  };

  const d = b.data;
  const board = d?.board;
  if (!d || !board) return <div style={{ padding: 16, color: C.textSecondary }}>{b.failed ? "Не загрузился автовыкуп — потяните вниз." : "Загружаю автовыкуп…"}</div>;
  if (!d.configured) return <div style={{ padding: 16, color: C.textSecondary }}>RBXRUBY не настроен.</div>;

  const live = d.mode === "on" && !d.envOff;
  const left = secondsTo(d.nextTickAt, now);
  const cards = [...board.pinned, ...board.queue, ...board.waiting, ...board.manual, ...board.hot];
  const byId = new Map(cards.map((c) => [c.id, c]));
  const usdOf = (ids: string[]) => ids.reduce((s, id) => { const c = byId.get(id); return s + (c?.plan.kind === "ok" ? c.plan.usd : 0); }, 0);
  const fire = board.fire.ids.filter((id) => funded(byId.get(id)));
  const goodRate = Math.min(board.goodRate, board.rate);
  const canBuyNow = (c: RbxrubyBoardCardView) => c.plan.kind === "ok" || (c.plan.kind === "wait" && c.plan.alt != null);
  const qn = boardQuery(q);
  const view = filterBoard(board, qn);
  const feed = qn ? d.feed.filter((f) => boardFeedMatches(f, qn)) : d.feed;
  const activeRows = qn ? d.active.filter((a) => boardFeedMatches(a, qn)) : d.active;
  const found = qn ? boardFoundCount(view) : 0;
  const hotBuy = view.hot.filter(canBuyNow);
  const hotRest = view.hot.filter((c) => !canBuyNow(c));
  const spent = Math.max(0, d.settings.dailyUsd - board.budget.dayLeft);
  const send = (ids: string[], rate?: number) => { haptic.impact("medium"); void b.send(ids, rate); };
  const pin = (c: RbxrubyBoardCardView) => { haptic.select(); void b.priority(c.id, !c.priority); };

  return (
    <div style={{ padding: "0 12px 96px", display: "flex", flexDirection: "column", gap: 12, color: C.textPrimary }}>
      <style>{CSS}</style>
      <Supplier data={d} />
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div role="group" aria-label="Режим" style={{ flex: 1, display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 4, padding: 4, borderRadius: 14, background: "rgba(255,255,255,0.06)" }}>
          <button type="button" aria-pressed={live} disabled={d.envOff || b.busy} className={arm === "on" ? "rbx-arm" : undefined}
            onClick={() => (live ? undefined : confirm("on", () => void b.mode("on")))}
            style={{ font: "inherit", minHeight: 44, borderRadius: 10, border: 0, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
              background: arm === "on" ? C.orange : live ? "#173b26" : "transparent", color: arm === "on" ? "#111" : live ? C.green : C.textSecondary }}>
            {live && <span className="rbx-live" aria-hidden="true" />}{arm === "on" ? "Ещё раз" : "Выкупает"}
          </button>
          <button type="button" aria-pressed={!live} disabled={d.envOff || b.busy} onClick={() => { if (live) { haptic.notify("warning"); void b.mode("off"); } }}
            style={{ font: "inherit", minHeight: 44, borderRadius: 10, border: 0, fontWeight: 700, background: !live ? "rgba(255,255,255,0.14)" : "transparent", color: !live ? C.textPrimary : C.textSecondary }}>
            {d.envOff ? "Рубильник" : d.mode === "dry" ? "Пробный" : "Пауза"}
          </button>
        </div>
        {/* ⏱ Служебный «отсчёт» до прохода — голубым (01.12.2026, «кольца везде»). */}
        {live && <TimerRing share={(Math.min(60, left ?? 0) / 60) * 100} text={`${Math.min(59, left ?? 0)}с`} color={SERVICE_HEX} size={44} fontSize={14} label={`до прохода ${Math.min(59, left ?? 0)} с`} />}
        <button type="button" onClick={() => { haptic.select(); setRules(true); }} style={{ font: "inherit", fontSize: 15, fontWeight: 600, minHeight: 44, padding: "0 12px", borderRadius: 12, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>Правила</button>
      </div>

      {d.blocked && <div role="alert" style={{ padding: "10px 12px", borderRadius: 12, background: "rgba(255,69,58,0.14)", color: "#ff8a80", fontSize: 15, fontWeight: 650 }}>⛔ Автовыкуп стоит: {d.blocked}. {/лимит|потолок/.test(d.blocked) ? "Поднимите «Тратить в сутки до» в правилах." : "Пополните баланс RBXRUBY."}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        <div style={statBox}><span style={statLabel}>Сутки</span><b style={{ fontSize: 18 }}>{num(d.today.robux)} R$</b><span style={{ fontSize: 13, color: C.green }}>−{fmtUsd(d.today.saved)}</span></div>
        <div style={statBox}><span style={statLabel}>Лимит</span><b style={{ fontSize: 18 }}>{fmtUsd(spent)}</b>
          <span style={{ height: 4, borderRadius: 2, background: "rgba(255,255,255,0.1)" }}><span style={{ display: "block", height: 4, borderRadius: 2, background: "#64a8ff", width: `${d.settings.dailyUsd ? Math.min(100, (spent / d.settings.dailyUsd) * 100) : 0}%` }} /></span></div>
      </div>

      {(board.budget.covers.count + board.budget.short.length) > 0 && (
        <div style={{ padding: "10px 12px", borderRadius: 14, fontSize: 14, lineHeight: 1.4, display: "flex", flexDirection: "column", gap: 3,
          background: board.budget.short.length ? "rgba(255,159,10,0.10)" : "rgba(100,168,255,0.08)", color: board.budget.short.length ? "#ffc773" : "#b9d4ff" }}>
          <b style={{ color: C.textPrimary }}>{board.budget.limitBy === "day" ? `Лимит на сутки: ${fmtUsd(board.budget.dayLeft)}` : `Баланс ${fmtUsd(board.budget.balance)}`} — хватит на {board.budget.covers.count} из {board.budget.covers.count + board.budget.short.length}</b>
          <span>останется {fmtUsd(board.budget.leftover)}{board.budget.short.length ? ` · на все — ${board.budget.limitBy === "day" ? "поднять лимит" : "пополнить"} на ${fmtUsd(board.budget.needAll)}` : ""}</span>
          {board.budget.nextImportant && <span>важный без денег: {board.budget.nextImportant.code} · {num(board.budget.nextImportant.amount)} R$ — докинуть {fmtUsd(board.budget.nextImportant.lack)}</span>}
        </div>
      )}

      <CalcTwa d={d} />

      <div role="search" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 8, height: 46, padding: "0 12px", borderRadius: 12, background: "rgba(255,255,255,0.07)", color: C.textSecondary }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" aria-label="Поиск по разделу «Автовыкуп»"
            placeholder="Найти здесь: код, ник, номинал"
            style={{ flex: 1, minWidth: 0, background: "transparent", border: 0, outline: "none", color: C.textPrimary, font: "inherit", fontSize: 16 }} />
          {q && <button type="button" onClick={() => { haptic.select(); setQ(""); }} aria-label="Очистить поиск"
            style={{ width: 30, height: 30, borderRadius: 9, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary, font: "inherit" }}>✕</button>}
        </label>
        {qn && <span style={{ fontSize: 13, color: C.textSecondary, paddingLeft: 4 }}>{found ? `нашлось в разделе: ${found}` : "в разделе не нашлось"}{feed.length ? ` · в ленте ${feed.length}` : ""}</span>}
      </div>

      <div role="tablist" aria-label="Разделы автовыкупа" style={{ display: "flex", gap: 6 }}>
        {([["now", "Сейчас"], ["queue", "Очередь"], ["market", "Рынок"], ["feed", "Лента"]] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { haptic.select(); setTab(id); }}
            style={{ flex: 1, font: "inherit", fontSize: 14, fontWeight: 700, minHeight: 40, borderRadius: 999, border: 0,
              background: tab === id ? C.textPrimary : "rgba(255,255,255,0.08)", color: tab === id ? "#000" : C.textPrimary }}>{label}</button>
        ))}
      </div>

      {tab === "now" && (
        <>
          {board.good.count > 0 ? (
            <div style={{ padding: 14, borderRadius: 18, background: "#0f1a14", border: "1px solid #2b6b45", display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <b style={{ fontSize: 17 }}>Выгодный курс: {board.good.count} по ≤ {goodRate}{board.good.best ? ` (лучший ${board.good.best})` : ""}</b>
                <span style={{ fontSize: 13, color: "#a8e6bf" }}>экономия {fmtUsd(board.good.saved)} против {board.savingsBase} · один продавец берёт до {num(d.maxInstant)} R$</span>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {board.good.ids.slice(0, 6).map((id) => { const c = byId.get(id); return c ? (
                  <span key={id} style={{ padding: "5px 9px", borderRadius: 9, background: "rgba(48,209,88,0.12)", fontSize: 14 }}>
                    <b style={{ fontFamily: "ui-monospace, monospace" }}>{c.code}</b> {num(c.amount)}{(c.lane === "rush" || c.lane === "asks") ? <span style={{ color: "#fca5a5", fontWeight: 700 }}> · ноет</span> : null}
                  </span>) : null; })}
                {board.good.count > 6 && <span style={{ fontSize: 14, color: C.textSecondary, alignSelf: "center" }}>ещё {board.good.count - 6}</span>}
              </div>
              <button type="button" disabled={b.sending.size > 0} className={arm === "good" ? "rbx-arm" : undefined}
                onClick={() => confirm("good", () => send(board.good.ids.filter((id) => funded(byId.get(id))), goodRate))}
                style={{ font: "inherit", minHeight: 50, borderRadius: 14, border: 0, fontSize: 17, fontWeight: 800, background: arm === "good" ? C.orange : C.green, color: "#04140a" }}>
                {arm === "good" ? "Ещё раз — отправить" : `Выкупить по ≤ ${goodRate} · ${fmtUsd(board.good.usd)}`}
              </button>
            </div>
          ) : (
            <div style={{ padding: "10px 12px", borderRadius: 14, background: "rgba(255,255,255,0.05)", fontSize: 14, color: C.textSecondary }}>По курсу ≤ {board.goodRate} сейчас ничего не уходит.</div>
          )}
          <label style={{ display: "flex", alignItems: "flex-start", gap: 12, fontSize: 14, color: C.textSecondary }}>
            <input type="checkbox" checked={board.catcher} onChange={(e) => { haptic.select(); void b.settings({ catcher: e.target.checked }); }} style={{ width: 22, height: 22, accentColor: C.green, flex: "none" }} />
            <span><b style={{ color: C.textPrimary }}>Ловец курса</b>: продавец дешевле {board.catchBelow} — выкупать сразу, итог в «Уведы».{board.caughtToday ? ` За сутки поймал ${board.caughtToday}.` : ""}{live ? "" : " Работает при включённом выкупе."}</span>
          </label>

          {/* Крупно — только те, кого можно выкупить через RBXRUBY; остальные — свёрнуто (29.11.2026). */}
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 2 }}>
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Ноют — можно выкупить · {hotBuy.length}</h2>
          </div>
          {hotBuy.length === 0 && <div style={{ fontSize: 15, color: C.textSecondary }}>{qn ? (view.hot.length ? "Среди найденных ноющих через RBXRUBY сейчас не выкупить никого — они ниже." : "Среди ноющих не нашлось.") : board.hot.length ? "Из тех, кто ноет, через RBXRUBY сейчас не выкупить никого — они ниже." : "Сейчас никто не торопит."}</div>}
          {hotBuy.map((c) => <HotCardTwa key={c.id} c={c} ceiling={board.rate} now={now} sending={b.sending.has(c.id)} onBuy={(rate) => send([c.id], rate)} onPin={() => pin(c)} />)}
          {hotRest.length > 0 && (
            <details style={{ borderRadius: 16, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
              <summary style={{ padding: "12px 14px", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>Ещё {hotRest.length} ноют — RBXRUBY сейчас не возьмёт</summary>
              {hotRest.map((c) => (
                <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <button type="button" onClick={() => openOrder(c.code)} style={{ flex: 1, minWidth: 0, font: "inherit", background: "transparent", border: 0, padding: 0, color: C.textPrimary, textAlign: "left", display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <b>{num(c.amount)} R$</b>
                      <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 14 }}>{c.code}</span>
                      <span style={laneTag(c.lane)}>{laneLabel(c.lane)}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: ageColor(c.ageH) }}>{ageLabel(c.ageH)}</span>
                    </span>
                    <span style={{ fontSize: 13, color: planColor(c), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {boardPlanText(c, board.rate)}{partsLabel(c.parts) ? ` · ${partsLabel(c.parts)}` : ""}
                    </span>
                  </button>
                  {c.plan.kind === "busy" ? <span className="rbx-spin" aria-hidden="true" /> : (
                    <button type="button" aria-label={c.priority ? "Опустить" : "Поднять — выкупать первым"} aria-pressed={c.priority} disabled={b.busy} onClick={() => pin(c)}
                      style={{ width: 40, height: 40, borderRadius: 10, border: 0, flex: "none", display: "flex", alignItems: "center", justifyContent: "center",
                        background: c.priority ? "#26330f" : "rgba(255,255,255,0.08)", color: c.priority ? "#bef264" : "#d4d4d8" }}><RaiseIcon size={20} on={c.priority} /></button>
                  )}
                </div>
              ))}
            </details>
          )}

          {board.pinned.length > 0 && (
            <button type="button" onClick={() => { haptic.select(); setTab("queue"); }}
              style={{ font: "inherit", textAlign: "left", padding: "12px 14px", borderRadius: 16, background: "#141a0a", border: "1px solid #33421a", color: C.textPrimary, display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ color: "#bef264" }}><RaiseIcon size={20} on /></span>
              <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                <b>Поднятые · {board.pinned.length}</b>
                <span style={{ fontSize: 14, color: C.textSecondary }}>{board.pinned.slice(0, 3).map((c) => `${c.code} · ${num(c.amount)}`).join(", ")}</span>
              </span>
              <span style={{ color: "#64a8ff", fontWeight: 600 }}>Порядок ›</span>
            </button>
          )}
          {fire.length > 0 && (
            <div style={{ position: "sticky", bottom: 8, zIndex: 3 }}>
              <button type="button" disabled={b.sending.size > 0} className={arm === "fire" ? "rbx-arm" : undefined} onClick={() => confirm("fire", () => send(fire))}
                style={{ width: "100%", font: "inherit", minHeight: 54, borderRadius: 16, border: 0, fontSize: 17, fontWeight: 800, boxShadow: "0 10px 30px rgba(0,0,0,0.5)",
                  background: arm === "fire" ? C.orange : "#1a6be0", color: arm === "fire" ? "#111" : "#fff" }}>
                {b.progress ? `Отправляем ${b.progress.done}/${b.progress.total}…` : arm === "fire" ? "Ещё раз — отправить" : `Выкупить всё горящее · ${fire.length} · ${fmtUsd(usdOf(fire))}`}
              </button>
            </div>
          )}
        </>
      )}

      {tab === "queue" && (
        <>
          {([
            ["Поднятые", view.pinned, "#33421a", "уходят первыми — ↑↓ порядок, «Поднять» ещё раз — снять", true],
            ["Дальше по очереди", view.queue, "rgba(255,255,255,0.08)", `${board.ready.count} уйдут · ≈${fmtUsd(board.ready.usd)}`, false],
            ["Ждут продавца", view.waiting, "rgba(255,159,10,0.3)", `нет продавца ≤ ${board.rate} на весь пасс`, false],
            ["Руками — RBXRUBY не возьмёт", view.manual, "rgba(255,138,128,0.25)", "причина в строке", false],
          ] as const).map(([title, rows, border, sub, pinned]) => (
            <div key={title} style={{ borderRadius: 16, border: `1px solid ${border}`, overflow: "hidden", background: pinned ? "#141a0a" : "rgba(255,255,255,0.03)" }}>
              <div style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 2 }}>
                <b style={{ fontSize: 16 }}>{title} · {rows.length}</b>
                <span style={{ fontSize: 13, color: C.textSecondary }}>{sub}</span>
              </div>
              {rows.length === 0 && <div style={{ padding: "0 12px 12px", fontSize: 14, color: C.textTertiary }}>{pinned ? "Пусто. «Поднять» на заказе во вкладке «Сейчас» или ниже — уйдёт первым." : "Пусто."}</div>}
              {rows.slice(0, 60).map((c, i) => (
                <div key={c.id} className={canBuyNowCard(c) && !b.sending.has(c.id) ? RB_BUYNOW : undefined} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <button type="button" onClick={() => openOrder(c.code)} style={{ flex: 1, minWidth: 0, font: "inherit", background: "transparent", border: 0, padding: 0, color: C.textPrimary, textAlign: "left", display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <b>{num(c.amount)} R$</b>
                      <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 14 }}>{c.code}</span>
                      <span style={laneTag(c.lane)}>{laneLabel(c.lane)}</span>
                    </span>
                    <span style={{ fontSize: 13, color: planColor(c), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      <span style={{ color: ageColor(c.ageH), fontWeight: 700 }}>{ageLabel(c.ageH)}</span> · {boardPlanText(c, board.rate)}{partsLabel(c.parts) ? ` · ${partsLabel(c.parts)}` : ""}
                    </span>
                  </button>
                  {pinned && (
                    <>
                      <button type="button" aria-label="Выше" disabled={i === 0} onClick={() => { haptic.select(); void b.move(c.id, -1); }} style={{ ...stepSm, opacity: i === 0 ? 0.35 : 1 }}>↑</button>
                      <button type="button" aria-label="Ниже" disabled={i === rows.length - 1} onClick={() => { haptic.select(); void b.move(c.id, 1); }} style={{ ...stepSm, opacity: i === rows.length - 1 ? 0.35 : 1 }}>↓</button>
                    </>
                  )}
                  {c.plan.kind !== "busy" && (
                    <button type="button" aria-label={c.priority ? "Опустить" : "Поднять — выкупать первым"} aria-pressed={c.priority} disabled={b.busy} onClick={() => pin(c)}
                      style={{ width: 40, height: 40, borderRadius: 10, border: 0, flex: "none", display: "flex", alignItems: "center", justifyContent: "center",
                        background: c.priority ? "#26330f" : "rgba(255,255,255,0.08)", color: c.priority ? "#bef264" : "#d4d4d8" }}><RaiseIcon size={20} on={c.priority} /></button>
                  )}
                  {b.sending.has(c.id) ? <span className="rbx-spin" aria-hidden="true" />
                    : c.plan.kind === "ok" ? <button type="button" onClick={() => send([c.id])} style={{ font: "inherit", fontSize: 14, fontWeight: 700, minHeight: 40, padding: "0 12px", borderRadius: 10, border: 0, background: "#1a6be0", color: "#fff", flex: "none" }}>{fmtUsd(c.plan.usd)}</button>
                    : c.plan.kind === "wait" && c.plan.alt ? <button type="button" onClick={() => send([c.id], (c.plan as { alt: number }).alt)} style={{ font: "inherit", fontSize: 14, fontWeight: 700, minHeight: 40, padding: "0 10px", borderRadius: 10, border: `1px solid ${C.orange}`, background: "transparent", color: C.orange, flex: "none" }}>{c.plan.alt}</button>
                    : null}
                </div>
              ))}
            </div>
          ))}
        </>
      )}

      {tab === "market" && <MarketTwa d={d} board={board} onRate={(rate) => { haptic.select(); void b.settings({ maxRate: rate }); }} />}

      {tab === "feed" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {activeRows.map((a) => (
            <div key={a.orderId} role="button" tabIndex={0} onClick={() => openOrder(a.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(a.code); }} style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 14, border: `1px solid ${C.blue}`, cursor: "pointer" }}>
              <SpanRing since={a.at} now={now} size={48} />
              <span style={{ display: "flex", flexDirection: "column" }}><b>{a.code} · {partAmountLabel(a.amount, a.part)}</b><span style={{ fontSize: 14, color: C.textSecondary }}>ищет продавца</span></span>
            </div>
          ))}
          {feed.length === 0 && activeRows.length === 0 && <div style={{ fontSize: 15, color: C.textSecondary }}>{qn ? "В ленте не нашлось." : "Пока ничего."}</div>}
          {feed.map((f) => (
            <div key={`${f.orderId}:${f.at}`} role="button" tabIndex={0} onClick={() => openOrder(f.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(f.code); }} style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 14, background: "rgba(255,255,255,0.05)", cursor: "pointer" }}>
              <span style={{ width: 28, height: 28, borderRadius: "50%", flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800,
                background: f.ok ? "rgba(48,209,88,0.18)" : "rgba(255,69,58,0.18)", color: f.ok ? C.green : C.red }}>{f.ok ? "✓" : "↩"}</span>
              <span style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
                <b>{f.code} · {partAmountLabel(f.amount, f.part)}</b>
                <span style={{ fontSize: 13, color: C.textSecondary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {f.ok && f.part && f.part.n < f.part.of ? "часть выкуплена, следующая уйдёт сама · " : ""}{f.ok ? `${fmtUsd(f.usd)}${f.rate ? ` по ${f.rate}` : ""}${f.seller ? ` · ${f.seller}` : ""}` : f.why ?? "вернулся"}
                </span>
              </span>
              <span style={{ fontSize: 13, color: C.textTertiary }}>{hhmm(f.at)}</span>
            </div>
          ))}
        </div>
      )}

      <RulesSheet open={rules} onClose={() => setRules(false)} data={d} save={(p) => void b.settings(p)} onDry={d.mode !== "dry" ? () => void b.mode("dry") : undefined} />
    </div>
  );
}

const statBox: React.CSSProperties = { padding: "10px 12px", borderRadius: 14, background: "rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 3, minWidth: 0 };
const statLabel: React.CSSProperties = { fontSize: 13, color: C.textSecondary };

/** Карточка «ноют» — в «Автовыкупе» и (30.11.2026) в «Ебут мозги»/«Спрашивают» на главной; `tools` — ручные кнопки «Приоритета». */
export function HotCardTwa({ c, ceiling, now, sending, onBuy, onPin, tools }: {
  c: RbxrubyBoardCardView; ceiling: number; now: number; sending: boolean; onBuy: (rate?: number) => void; onPin: () => void;
  tools?: React.ReactNode;
}) {
  const p = c.plan;
  const good = p.kind === "ok" && p.good;
  return (
    <article className={canBuyNowCard(c) && !sending ? RB_BUYNOW : undefined} style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 10,
      border: `1px solid ${good ? "#2b6b45" : c.priority ? "#4a5a22" : c.lane === "rush" ? "#4a2329" : "rgba(255,255,255,0.08)"}` }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <button type="button" onClick={() => openOrder(c.code)} style={{ flex: 1, minWidth: 0, font: "inherit", background: "transparent", border: 0, padding: 0, color: C.textPrimary, textAlign: "left", display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <b style={{ fontSize: 22, letterSpacing: "-.01em" }}>{num(c.amount)} R$</b>
            <span style={laneTag(c.lane)}>{laneLabel(c.lane)}</span>
            {c.priority && <span style={{ ...laneTag("pinned"), display: "inline-flex", alignItems: "center", gap: 4 }}><RaiseIcon size={13} on /> поднят</span>}
          </span>
          <span style={{ fontSize: 14, color: C.textSecondary }}><span style={{ fontFamily: "ui-monospace, monospace", color: C.textPrimary, fontWeight: 600 }}>{c.code}</span>{c.nick ? ` · @${c.nick}` : ""}{c.part ? ` · ${c.part}` : ""}</span>
          {partsLabel(c.parts) && <span style={{ alignSelf: "flex-start", fontSize: 12, fontWeight: 700, padding: "3px 8px", borderRadius: 999, background: "rgba(100,168,255,0.16)", color: "#b9d4ff" }}>{partsLabel(c.parts)}</span>}
        </button>
        <span style={{ fontSize: 17, fontWeight: 800, fontVariantNumeric: "tabular-nums", flex: "none", color: ageColor(c.ageH) }}>{ageLabel(c.ageH)}</span>
      </div>
      {c.rush && (
        <div style={{ padding: "9px 11px", borderRadius: 12, background: "rgba(252,165,165,0.09)", display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 15, overflowWrap: "anywhere" }}>{c.rush.quote ? `«${c.rush.quote}»` : c.rush.via === "status" ? "жмёт «Статус»" : "пишет в поддержку"}</span>
          <span style={{ fontSize: 13, color: C.textSecondary }}>написал {timesLabel(c.rush.count)} · {agoLabel(c.rush.lastAt, now)} назад</span>
        </div>
      )}
      <span style={{ fontSize: 14, fontWeight: 600, color: planColor(c) }}>{boardPlanText(c, ceiling)}</span>
      <div style={{ display: "flex", gap: 8 }}>
        {sending ? <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, color: C.blue, fontSize: 14 }}><span className="rbx-spin" aria-hidden="true" />отправляем…</span>
          : p.kind === "ok" ? <button type="button" onClick={() => onBuy()} style={{ flex: 1, font: "inherit", minHeight: 46, borderRadius: 12, border: 0, fontSize: 16, fontWeight: 800, background: good ? C.green : "#1a6be0", color: good ? "#04140a" : "#fff" }}>Выкупить · {fmtUsd(p.usd)}</button>
          : p.kind === "wait" && p.alt ? <button type="button" onClick={() => onBuy(p.alt!)} style={{ flex: 1, font: "inherit", minHeight: 46, borderRadius: 12, border: `1px solid ${C.orange}`, background: "transparent", fontSize: 15, fontWeight: 800, color: C.orange }}>Купить дороже: {p.alt} · {fmtUsd(p.altUsd)}</button>
          : p.kind === "busy" ? <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, color: "#9db2ff", fontSize: 14 }}><span className="rbx-spin" aria-hidden="true" />{p.why}</span>
          : <button type="button" onClick={() => openOrder(c.code)} style={{ flex: 1, font: "inherit", minHeight: 46, borderRadius: 12, border: 0, fontSize: 15, fontWeight: 700, background: "rgba(255,255,255,0.1)", color: C.textPrimary }}>Открыть заказ</button>}
        {p.kind !== "busy" && (
          <button type="button" aria-label={c.priority ? "Опустить" : "Поднять — выкупать первым"} aria-pressed={c.priority} onClick={onPin}
            style={{ width: 50, minHeight: 46, borderRadius: 12, border: 0, flex: "none", display: "flex", alignItems: "center", justifyContent: "center",
              background: c.priority ? "#26330f" : "rgba(255,255,255,0.1)", color: c.priority ? "#bef264" : "#d4d4d8" }}><RaiseIcon size={20} on={c.priority} /></button>
        )}
      </div>
      {tools && <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.07)" }}>{tools}</div>}
    </article>
  );
}

function MarketTwa({ d, board, onRate }: { d: RbxrubyOverviewView; board: RbxrubyBoardView; onRate: (rate: number) => void }) {
  const top = biggestNominalFor(d.maxInstant);
  const warn = Boolean(d.waiting?.minPass && d.maxInstant < d.waiting.minPass);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ padding: "10px 12px", borderRadius: 12, fontSize: 15, lineHeight: 1.4, background: warn ? "rgba(255,159,10,0.12)" : "rgba(48,209,88,0.10)", color: warn ? "#ffc773" : "#a8e6bf" }}>
        Крупнейший продавец ≤ {board.rate} берёт {num(d.maxInstant)} R$ за раз — {top ? `проходят пассы до ${num(top)} R$` : "не проходит ни один пасс"}.{board.waiting.length ? ` Ждут продавца крупнее: ${board.waiting.length}.` : ""}
      </div>
      <span style={{ fontSize: 13, color: C.textTertiary }}>Нажмите курс — станет потолком. Отметки — пассы 500 / 800 / 1000 / 1500 R$.</span>
      {d.offers.filter((o) => o.rate <= 6).map((o) => {
        const within = o.rate <= board.rate + 1e-9;
        const big = biggestNominalFor(o.maxOne);
        const ceil = Math.abs(o.rate - board.rate) < 1e-9;
        return (
          <div key={o.rate}>
            <button type="button" aria-label={`Сделать потолком курс ${o.rate}`} onClick={() => onRate(o.rate)}
              style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, font: "inherit", textAlign: "left", minHeight: 56, padding: "8px 12px", borderRadius: 14, border: 0,
                background: ceil ? "rgba(100,168,255,0.12)" : "rgba(255,255,255,0.05)", color: C.textPrimary, opacity: within ? 1 : 0.55 }}>
              <span style={{ width: 42, flex: "none", display: "flex", flexDirection: "column", lineHeight: 1.1 }}>
                <b style={{ fontSize: 18, fontVariantNumeric: "tabular-nums" }}>{o.rate}</b>
                {o.rate <= board.goodRate + 1e-9 && <span style={{ fontSize: 11, fontWeight: 700, color: o.rate < board.catchBelow ? C.green : C.textSecondary }}>{o.rate < board.catchBelow ? "ловец" : "выгодно"}</span>}
              </span>
              <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ position: "relative", display: "block", height: 12, borderRadius: 6, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
                  <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 6, transition: "width .6s ease", width: `${Math.max(2, Math.min(100, (o.maxOne / MARKET_SCALE) * 100))}%`,
                    background: !within ? "rgba(255,255,255,0.3)" : o.maxOne >= 715 ? C.green : C.orange }} />
                  {MARKET_TICKS.map((t) => <span key={t.n} style={{ position: "absolute", top: 0, bottom: 0, width: 2, left: `${t.at * 100}%`, background: "rgba(255,255,255,0.5)" }} />)}
                </span>
                <span style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 13, color: C.textSecondary }}>
                  <span>один до <b style={{ color: C.textPrimary }}>{num(o.maxOne)}</b> · {big ? `до ${num(big)} R$` : "мелочь"}</span>
                  <span>{o.sellers ?? "?"} прод. · {num(o.robux)}</span>
                </span>
              </span>
            </button>
            {ceil && <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 700, color: "#64a8ff", padding: "4px 0" }}><span style={{ flex: 1, height: 1, background: "#64a8ff" }} />потолок {board.rate}<span style={{ flex: 1, height: 1, background: "#64a8ff" }} /></div>}
          </div>
        );
      })}

      <div style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 6 }}>
        <b style={{ fontSize: 17, marginBottom: 4 }}>Что можно купить по ≤ {board.rate}</b>
        {board.noms.map((n) => (
          <div key={n.amount} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", borderRadius: 12, fontSize: 15, background: n.rate ? "rgba(255,255,255,0.04)" : "rgba(255,159,10,0.08)" }}>
            <b style={{ width: 76, flex: "none" }}>{num(n.amount)} R$</b>
            <span style={{ flex: 1, fontWeight: 700, color: n.rate ? (n.rate <= board.goodRate ? C.green : C.textPrimary) : C.orange }}>{n.rate ?? (n.alt ? `нет · есть ${n.alt}` : "нет")}</span>
            <b style={{ width: 58, textAlign: "right", flex: "none" }}>{fmtUsd(n.usd)}</b>
            <span style={{ width: 64, textAlign: "right", flex: "none", fontSize: 13, color: C.textSecondary }}>{n.queue ? `${n.queue} в очер.` : "—"}</span>
          </div>
        ))}
      </div>

      {d.history.length > 1 && (
        <div style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 6 }}>
          <b style={{ fontSize: 17 }}>Крупнейший продавец за сутки</b>
          <svg viewBox="0 0 320 70" width="100%" height="70" role="img" aria-label="Сколько брал крупнейший продавец за сутки">
            <path d={stockSparkMax(d.history, 320, 66)} fill="none" stroke={C.green} strokeWidth="2" transform="translate(0,2)" />
          </svg>
          <span style={{ fontSize: 13, color: C.textTertiary }}>пик {num(Math.max(0, ...d.history.map((p) => p.maxInstant)))} R$ — столько брал один продавец ≤ {board.rate}</span>
        </div>
      )}

      <RateStatsTwa d={d} />

      {board.sellers.length > 0 && (
        <div style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 10 }}>
          <b style={{ fontSize: 17 }}>Кто выкупал у нас за сутки</b>
          {board.sellers.map((s, i) => (
            <div key={s.name} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14 }}>
              <span style={{ width: 28, height: 28, borderRadius: "50%", flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 800, color: "#000",
                background: ["#7d9cff", "#f0abfc", "#fde047", C.green][i % 4] }}>{s.name.charAt(0).toUpperCase()}</span>
              <span style={{ flex: 1, minWidth: 0, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.name}</span>
              <span style={{ color: C.textSecondary }}>{s.n} · {num(s.robux)} R${s.rate ? ` · ${s.rate}` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 📐 Расчёт RBXRUBY (30.11.2026): сколько заказов можно отдать и сколько денег по каждому курсу. */
function CalcTwa({ d }: { d: RbxrubyOverviewView }) {
  const t = rbxrubyTheory(d);
  if (!t) return null;
  return (
    <div style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <b style={{ fontSize: 17 }}>Расчёт: через RBXRUBY можно {t.count} из {t.total}</b>
        <span style={{ fontSize: 13, color: C.textSecondary }}>{num(t.robux)} R$ клиентам · пассов на {num(t.pass)} R$ · проверка {hhmm(t.at)}</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6 }}>
        {t.rates.map((r) => (
          <div key={r.rate} style={{ padding: "8px 10px", borderRadius: 12, display: "flex", flexDirection: "column", gap: 1, minWidth: 0,
            background: r.current ? "rgba(100,168,255,0.12)" : "rgba(255,255,255,0.05)", border: `1px solid ${r.current ? "rgba(100,168,255,0.45)" : "transparent"}` }}>
            <span style={{ fontSize: 13, color: C.textSecondary }}>по {String(r.rate).replace(".", ",")}{r.current ? " ·" : ""}</span>
            <b style={{ fontSize: 17, fontVariantNumeric: "tabular-nums" }}>{fmtUsd(r.usd)}</b>
            <span style={{ fontSize: 12, color: r.lack > 0 ? C.orange : C.green, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.lack > 0 ? `+${fmtUsd(r.lack)}` : "хватает"}</span>
          </div>
        ))}
      </div>
      {t.total > t.count && t.reasons.length > 0 && (
        <span style={{ fontSize: 13, color: C.textTertiary }}>Остальные {t.total - t.count} — руками: {t.reasons.map((r) => `${r.why} ${r.count}`).join(" · ")}</span>
      )}
    </div>
  );
}

/** 📈 Курс ниже порога ловца (30.11.2026): сколько раз, сколько минут, выкупы по курсу. */
function RateStatsTwa({ d }: { d: RbxrubyOverviewView }) {
  const r = d.rate;
  const buckets = (d.total.byRate ?? []).filter((b) => b.n > 0);
  if (!r && !buckets.length) return null;
  const since = r ? new Date(r.since).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" }) : "—";
  const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, fontSize: 15, padding: "8px 0", borderTop: "1px solid rgba(255,255,255,0.06)" };
  return (
    <div style={{ padding: 14, borderRadius: 18, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <b style={{ fontSize: 17, flex: 1 }}>Курс ниже {r?.below ?? 3}</b>
        {r?.now && <span style={{ fontSize: 13, fontWeight: 700, padding: "3px 9px", borderRadius: 999, background: "rgba(48,209,88,0.16)", color: C.green }}>сейчас</span>}
      </div>
      <span style={{ fontSize: 13, color: C.textTertiary }}>продавец берёт за раз от {num(r?.minPass ?? 715)} R$ · считаем с {since}</span>
      {r && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6 }}>
          {([["Сегодня", r.today], ["7 дней", r.week], ["Всё время", r.all]] as const).map(([label, p]) => (
            <div key={label} style={{ padding: "9px 10px", borderRadius: 12, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 13, color: C.textSecondary }}>{label}</span>
              <b style={{ fontSize: 18 }}>{timesLabel(p.episodes)}</b>
              <span style={{ fontSize: 13, color: C.textSecondary }}>{p.minutes ? `≈ ${minutesLabel(p.minutes)}` : "0 мин"}{p.low != null ? ` · ${p.low}` : ""}</span>
            </div>
          ))}
        </div>
      )}
      {r && r.recent.slice(0, 5).map((e) => (
        <div key={e.from} style={row}>
          <span style={{ flex: 1, minWidth: 0 }}>{episodeLabel(e)}</span>
          <b style={{ color: C.green }}>{e.best}</b>
          <span style={{ fontSize: 13, color: C.textSecondary }}>до {num(e.maxOne)} R$</span>
        </div>
      ))}
      {buckets.length > 0 && (
        <>
          <span style={{ fontSize: 13, color: C.textTertiary, marginTop: 4 }}>Наши выкупы по курсу · всё время</span>
          {buckets.map((b) => (
            <div key={b.label} style={row}>
              <span style={{ width: 64, flex: "none" }}>{b.label}</span>
              <b style={{ flex: 1 }}>{b.n}</b>
              <span style={{ fontSize: 13, color: C.textSecondary }}>{num(b.robux)} R$ · {fmtUsd(b.usd)}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Линия «сколько брал крупнейший продавец» по точкам истории. */
function stockSparkMax(history: RbxrubyOverviewView["history"], w: number, h: number): string {
  return stockSpark(history.map((p) => ({ ...p, usable: p.maxInstant })), w, h);
}

/* ── Виджет главной и кнопка у прямых (29.11.2026) ───────────────────────── */

/** Главная: карточка «Автовыкуп» — тап открывает шторку пульта (событие `rbxruby:open`). */
export function RbxrubyWidgetTwa({ token }: { token: string }) {
  const [d, setD] = useState<RbxrubyOverviewView | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(API, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((x) => { if (alive && x) setD(x); }).catch(() => {});
    load();
    const t = setInterval(load, 20_000);
    return () => { alive = false; clearInterval(t); };
  }, [token]);
  if (!d || !d.configured) return null;
  const live = d.mode === "on" && !d.envOff;
  return (
    <button type="button" className="twa-press-sm" onClick={() => { haptic.select(); window.dispatchEvent(new Event("rbxruby:open")); }}
      style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", font: "inherit", textAlign: "left", color: C.textPrimary,
        padding: "12px 14px", borderRadius: 18, border: "1px solid #1f5a37", background: "linear-gradient(160deg,#0f2a1c,#111a15)" }}>
      <style>{CSS}</style>
      {live ? <span className="rbx-live" aria-hidden="true" /> : <span style={{ width: 9, height: 9, borderRadius: "50%", background: C.textTertiary }} />}
      <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <b style={{ fontSize: 16 }}>Автовыкуп · {live ? "вкл" : d.mode === "dry" ? "тест" : "пауза"} · до {d.settings.maxRate}</b>
        <span style={{ fontSize: 14, color: "#7fd8a3", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          сегодня {num(d.today.robux)} R$ · −${d.today.saved.toFixed(2)} · {fmtUsd(d.balance)}{d.active.length ? ` · в работе ${d.active.length}` : ""}
        </span>
      </span>
      <span style={{ fontSize: 22, color: "#7fd8a3" }} aria-hidden="true">›</span>
    </button>
  );
}

/** Прямой заказ на главной: «RBXRUBY · $X» под строкой. */
export function RbxrubyDirectTwa({ token, orderId, code, onDone }: { token: string; orderId: string; code: string; onDone: () => void }) {
  const rbx = useRbxrubyPlan([orderId], API, { Authorization: `Bearer ${token}` });
  const row = rbx.plan?.rows[orderId];
  if (!row || (row.usd == null && (!row.why || row.why === "не «К выкупу»"))) return null;
  return (
    <div style={{ padding: "0 0 8px" }}>
      <RbxrubyRowTwa row={row} sending={rbx.sending.has(orderId)} onBuy={async () => {
        const r = await rbx.buy([orderId]);
        haptic.notify(r.sent ? "success" : "error");
        toast(r.error ? `RBXRUBY: ${r.error}` : r.sent ? `RBXRUBY: ${code} отправлен` : `RBXRUBY: ${r.failed[0]?.message ?? "не ушёл"}`, r.sent ? "success" : "error");
        if (r.sent) onDone();
      }} />
    </div>
  );
}

/* ── Пульт над нижним меню (вариант C, 29.11.2026) ──────────────────────── */

/**
 * Пульт в меню «Ещё»: ●, курс, баланс, сегодня, экономия,
 * «в работе», вкл/пауза. Нажатие — шторка с полной карточкой (раздел «Автовыкуп»).
 */
export function RbxrubyDockTwa({ token }: { token: string }) {
  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  const [open, setOpen] = useState(false);
  const [arm, setArm] = useState(false);
  const load = useCallback(() => {
    fetch(API, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  }, [token]);
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(false), 4000);
    return () => clearTimeout(t);
  }, [arm]);
  // Виджет на главной открывает эту же шторку.
  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onClose = () => setOpen(false);
    window.addEventListener("rbxruby:open", onOpen);
    window.addEventListener("rbxruby:close", onClose);
    return () => { window.removeEventListener("rbxruby:open", onOpen); window.removeEventListener("rbxruby:close", onClose); };
  }, []);
  // Вспышка пульта, когда выкупился новый заказ.
  const lastDone = useRef<string | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    const top = data?.feed.find((f) => f.ok);
    const key = top ? `${top.orderId}:${top.at}` : null;
    if (lastDone.current && key && key !== lastDone.current) {
      setFlash(true);
      haptic.notify("success");
      const t = setTimeout(() => setFlash(false), 1600);
      lastDone.current = key;
      return () => clearTimeout(t);
    }
    lastDone.current = key;
  }, [data]);

  if (!open) return null;
  if (!data || !data.configured) return <BottomSheet open={open} onClose={()=>setOpen(false)} ariaLabel="Автовыкуп"><p style={{padding:20}}>Автовыкуп недоступен</p></BottomSheet>;
  const live = data.mode === "on" && !data.envOff;
  const toggle = async () => {
    const mode = live ? "off" : "on";
    if (mode === "on" && !arm) { haptic.impact("medium"); setArm(true); return; }
    setArm(false);
    const r = await post(token, { action: "mode", mode });
    haptic.notify(r.ok ? (mode === "on" ? "success" : "warning") : "error");
    if (r.overview) setData(r.overview);
  };

  return (
    <div style={{ flex: "0 0 auto", padding: "6px 12px 0", position: "relative", zIndex: 21 }}>
      <style>{CSS}</style>
      <BottomSheet open={open} onClose={() => setOpen(false)} ariaLabel="Автовыкуп RBXRUBY">
      <div className={flash ? "rbx-flash" : undefined} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 8px 8px 14px", borderRadius: 16, background: "rgba(28,28,30,0.96)", border: "1px solid rgba(255,255,255,0.1)" }}>
        <button type="button" onClick={() => { haptic.select(); load(); }} aria-label="Обновить автовыкуп RBXRUBY"
          style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, font: "inherit", background: "transparent", border: 0, color: C.textPrimary, textAlign: "left", padding: 0 }}>
          {live ? <span className="rbx-live" aria-hidden="true" /> : <span style={{ width: 9, height: 9, borderRadius: "50%", background: C.textTertiary, flex: "none" }} />}
          <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
            <b style={{ fontSize: 15 }}>RBXRUBY · {live ? "авто" : data.mode === "dry" ? "тест" : "пауза"} · до {data.settings.maxRate}</b>
            <span style={{ fontSize: 13, color: C.textSecondary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {data.active.length ? `в работе ${data.active.length} · ` : ""}{fmtUsd(data.balance)} · сегодня {num(data.today.robux)} R$ · −${data.today.saved.toFixed(2)}
            </span>
          </span>
        </button>
        {!data.envOff && (
          <button type="button" className={arm ? "rbx-arm" : undefined} onClick={() => void toggle()}
            style={{ font: "inherit", fontSize: 15, fontWeight: 700, minHeight: 44, padding: "0 14px", borderRadius: 12, border: 0, flex: "none",
              background: live ? C.red : arm ? C.orange : C.blue, color: arm ? "#111" : "#fff" }}>
            {live ? "Пауза" : arm ? "Ещё раз" : "Вкл"}
          </button>
        )}
      </div>
        <RbxrubyBoardTwa token={token} />
      </BottomSheet>
    </div>
  );
}

/* ── «Первым делом»: полоса и кнопка в строке (29.11.2026) ───────────────── */


export function RbxrubyStripTwa({ plan, total, busy, onRate, onBuy }: {
  plan: import("@/lib/rbxruby-view").RbxrubyPlanView | null;
  total: number;
  busy: boolean;
  onRate: (rate: number) => void;
  onBuy: () => void;
}) {
  if (!plan) return null;
  const chips = plan.rates.filter((r) => r.rate <= 4).slice(0, 5);
  return (
    <div style={{ borderRadius: 14, background: "rgba(10,132,255,0.14)", border: "1px solid rgba(10,132,255,0.4)", padding: 12, display: "flex", flexDirection: "column", gap: 10, margin: "8px 0" }}>
      <style>{CSS}</style>
      <span style={{ fontSize: 14, color: "#9fb4ea" }}>Через RBXRUBY сейчас</span>
      <span style={{ fontSize: 21, fontWeight: 800 }}>{plan.can.count} из {total} · ${plan.can.usd.toFixed(2)}</span>
      <div style={{ display: "flex", gap: 6 }}>
        {chips.map((r) => {
          const on = Math.abs(r.rate - plan.rate) < 0.01;
          return (
            <button key={r.rate} type="button" onClick={() => { haptic.select(); onRate(r.rate); }}
              style={{ flex: 1, font: "inherit", fontSize: 14, fontWeight: 600, minHeight: 40, borderRadius: 10, border: 0,
                background: on ? C.blue : "rgba(255,255,255,0.08)", color: on ? "#fff" : r.maxOne >= 715 ? C.textPrimary : C.textTertiary }}>
              {r.rate}
            </button>
          );
        })}
      </div>
      <button type="button" disabled={busy || plan.can.count === 0} onClick={() => { haptic.impact("medium"); onBuy(); }}
        style={{ font: "inherit", fontSize: 17, fontWeight: 800, minHeight: 52, borderRadius: 14, border: 0,
          background: plan.can.count ? C.blue : "rgba(255,255,255,0.08)", color: plan.can.count ? "#fff" : C.textSecondary }}>
        {busy ? "Отправляем…" : plan.can.count ? `Выкупить ${plan.can.count} · $${plan.can.usd.toFixed(2)}` : `Нет продавца ≤ ${plan.rate}`}
      </button>
      {plan.rates.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 6, borderTop: "1px solid rgba(10,132,255,0.25)" }}>
          <span style={{ fontSize: 14, color: "#9fb4ea" }}>Сейчас на RBXRUBY</span>
          {(() => {
            const rows = plan.rates.filter((r) => r.rate <= 4.5);
            const max = Math.max(...rows.map((r) => r.robux), 1);
            return rows.map((r) => {
              const on = r.rate <= plan.rate + 1e-9;
              const useful = r.maxOne >= 715;
              return (
                <button key={r.rate} type="button" onClick={() => { haptic.select(); onRate(r.rate); }}
                  style={{ display: "grid", gridTemplateColumns: "34px 1fr 64px", gap: 8, alignItems: "center", font: "inherit", fontSize: 14,
                    background: "transparent", border: 0, padding: "4px 0", color: on ? C.textPrimary : C.textSecondary, textAlign: "left" }}>
                  <b>{r.rate}</b>
                  <span style={{ height: 10, borderRadius: 5, background: "rgba(255,255,255,0.07)", overflow: "hidden" }}>
                    <span style={{ display: "block", height: 10, borderRadius: 5, width: `${Math.max(3, (r.robux / max) * 100)}%`,
                      background: useful ? (on ? C.green : C.blue) : "rgba(255,255,255,0.2)" }} />
                  </span>
                  <span style={{ textAlign: "right", color: useful ? C.textPrimary : C.textTertiary }}>{k(r.robux)}</span>
                </button>
              );
            });
          })()}
          <span style={{ fontSize: 13, color: C.textTertiary }}>яркие — один продавец берёт пасс от 715 R$; нажмите курс, чтобы выбрать</span>
        </div>
      )}
    </div>
  );
}

export function RbxrubyRowTwa({ row, sending, onBuy }: {
  row?: import("@/lib/rbxruby-view").RbxrubyPlanView["rows"][string];
  sending: boolean;
  onBuy: () => void;
}) {
  if (!row) return null;
  if (sending) return <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: C.blue, padding: "4px 0" }}><span className="rbx-spin" aria-hidden="true" />ищем продавца…</div>;
  if (row.usd == null) return row.why && row.why !== "не «К выкупу»" ? <div style={{ fontSize: 14, color: C.orange, padding: "2px 0" }}>RBXRUBY: {row.why}</div> : null;
  // Продавец есть, а денег по порядку не хватает (30.11.2026) — отправка упрётся в баланс.
  if (row.funded === false) return <div style={{ fontSize: 14, color: C.orange, padding: "2px 0" }}>RBXRUBY · ${row.usd.toFixed(2)} · нет денег — пополните баланс</div>;
  return (
    <button type="button" onClick={() => { haptic.impact("light"); onBuy(); }}
      style={{ font: "inherit", fontSize: 15, fontWeight: 700, minHeight: 44, borderRadius: 12, border: 0, background: C.blue, color: "#fff", width: "100%" }}>
      RBXRUBY · ${row.usd.toFixed(2)}{row.why ? ` · ${row.why}` : ""}
    </button>
  );
}

export function RbxrubyOrderSection({ token, orderId, orderStatus, onChanged, onState, rebuy }: {
  token: string; orderId: string; orderStatus?: string; onChanged?: () => void;
  /** Заказ возвращён в очередь после выкупа («Выкупить снова») — старый «done» не повод обновлять. */
  rebuy?: boolean;
  /** Состояние RBXRUBY наружу: карточка прячет «Выкуплено», пока RBXRUBY выкупает (DIR-44423C8B). */
  onState?: (state: string | null) => void;
}) {
  const [data, setData] = useState<RbxrubyOrderView | null>(null);
  const prevState = useRef<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [arm, setArm] = useState<false | "send" | "include">(false);
  const load = useCallback(() => {
    fetch(`${API}?orderId=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  }, [orderId, token]);
  useEffect(load, [load]);
  useEffect(() => {
    if (data?.state?.state !== "open") return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [data?.state?.state, load]);
  // Пока заказ в очереди — раз в 15 с: RBXRUBY мог забрать его после открытия карточки.
  useEffect(() => {
    if (orderStatus !== "PENDING" && orderStatus !== "IN_PROGRESS") return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [orderStatus, load]);
  // Выкуп закончился (или карточка открыта из устаревшего списка) — обновить заказ.
  useEffect(() => {
    if (!data) return;
    const st = data.state?.state ?? null;
    onState?.(st);
    const was = prevState.current;
    prevState.current = st;
    const staleList = was === undefined && st === "done" && !rebuy && (orderStatus === "PENDING" || orderStatus === "IN_PROGRESS");
    if (((st === "done" || st === "failed") && was === "open") || staleList) onChanged?.();
  }, [data, onState, onChanged, orderStatus, rebuy]);

  const act = async (action: "send" | "cancel" | "exclude" | "include") => {
    if ((action === "send" || action === "include") && arm !== action) { haptic.impact("medium"); setArm(action); setTimeout(() => setArm(false), 4000); return; }
    setArm(false);
    haptic.select();
    setBusy(true);
    const r = await post(token, { action, orderId });
    setBusy(false);
    if (r.ok) haptic.notify("success");
    toast(`RBXRUBY: ${r.message ?? r.error ?? (r.ok ? "готово" : "ошибка")}`);
    load();
    if (r.ok) onChanged?.();
  };

  if (!data) return null;
  const st = data.state?.state;
  return (
    <div style={{ background: "rgba(255,255,255,0.05)", borderRadius: 14, padding: 14, display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
      <style>{CSS}</style>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 15 }}>
        <b style={{ display: "flex", alignItems: "center", gap: 8 }}>RBXRUBY {st === "open" && <span className="rbx-spin" aria-hidden="true" />}</b>
        {data.state && <span style={{ color: st === "done" ? C.green : st === "failed" ? C.red : C.textSecondary, textAlign: "right" }}>{data.state.label}{data.state.why ? `: ${data.state.why}` : ""}</span>}
      </div>
      {data.timeline.map((t, i) => (
        <div key={i} style={{ display: "flex", gap: 8, fontSize: 14 }}>
          <span style={{ color: C.textTertiary, flexShrink: 0 }}>{hhmm(t.at)}</span>
          <span style={{ color: t.tone === "ok" ? C.green : t.tone === "bad" ? C.red : C.textPrimary }}>{t.text}</span>
        </div>
      ))}
      <div style={{ display: "flex", gap: 8 }}>
        {st !== "open" && st !== "done" && (
          <button type="button" className={arm === "send" ? "rbx-arm" : undefined} style={{ ...btn(true), ...(arm === "send" ? { background: C.orange, color: "#111" } : {}) }} disabled={busy} onClick={() => act("send")}>
            {arm === "send" ? "Не выкуплен руками? Ещё раз" : "В RBXRUBY"}
          </button>
        )}
        {st === "open" && <button type="button" style={btn(false, true)} disabled={busy} onClick={() => act("cancel")}>Отменить у RBXRUBY</button>}
        {st !== "open" && st !== "done" && (st === "excluded"
          ? <button type="button" className={arm === "include" ? "rbx-arm" : undefined} style={{ ...btn(false), ...(arm === "include" ? { background: C.orange, color: "#111" } : {}) }} disabled={busy} onClick={() => act("include")}>{arm === "include" ? "Не выкуплен руками? Ещё раз" : "Снова можно"}</button>
          : <button type="button" style={btn(false)} disabled={busy} onClick={() => act("exclude")}>Не отдавать</button>)}
      </div>
    </div>
  );
}
