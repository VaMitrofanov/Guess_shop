"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { C } from "./theme";
import { haptic } from "./haptics";
import { toast } from "./Toast";
import BottomSheet from "./BottomSheet";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import {
  LANES, LANE_LABEL, NOMINALS, RATE_PRESETS, RBXRUBY_MODE_LABEL,
  ageLabel, availableAt, fmtUsd, hhmm, nextLine, secondsTo, stockSpark,
  type RbxrubyOverviewView, type RbxrubyOrderView, type RbxrubySettingsView, marketVerdict,
} from "@/lib/rbxruby-view";
import { SECTION_COLORS } from "@/lib/section-colors";

/* 🤖 RBXRUBY в TWA (28.11.2026): живая карточка, лента, настройки шторкой, блок в карточке заказа.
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

function useTween(value: number, ms = 700): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      setShown(a + (value - a) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

export function RbxrubyCard({ token }: { token: string }) {
  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  const [busy, setBusy] = useState(false);
  const [arm, setArm] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [offersOpen, setOffersOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);

  const apply = useCallback((d: RbxrubyOverviewView) => {
    const keys = d.feed.map((f) => `${f.orderId}:${f.at}`);
    if (seen.current) {
      const added = keys.filter((x) => !seen.current!.has(x));
      if (added.length) {
        setFresh(new Set(added));
        const ok = d.feed.find((f) => f.ok && added.includes(`${f.orderId}:${f.at}`));
        if (ok) {
          haptic.notify("success");
          toast(`✓ Выкуплен ${ok.code} · ${num(ok.amount)} R$ · ${fmtUsd(ok.usd)}`, "success");
        }
        setTimeout(() => setFresh(new Set()), 2500);
      }
    }
    seen.current = new Set(keys);
    setData(d);
  }, []);

  const load = useCallback(() => {
    fetch(API, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && apply(d)).catch(() => {});
  }, [token, apply]);
  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [load]);
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(false), 4000);
    return () => clearTimeout(t);
  }, [arm]);

  const todayRobux = useTween(data?.today.robux ?? 0);
  const todayUsd = useTween(data?.today.usd ?? 0);
  const saved = useTween(data?.today.saved ?? 0);

  const setMode = async (mode: "on" | "dry" | "off") => {
    if (mode === "on" && !arm) { haptic.impact("medium"); setArm(true); return; }
    setArm(false);
    haptic.select();
    setBusy(true);
    const r = await post(token, { action: "mode", mode });
    setBusy(false);
    if (r.ok) haptic.notify(mode === "on" ? "success" : "warning");
    toast(r.ok ? `RBXRUBY: ${RBXRUBY_MODE_LABEL[mode]}` : r.error ?? "не получилось");
    if (r.overview) apply(r.overview);
  };

  const saveSettings = async (patch: Partial<RbxrubySettingsView>) => {
    if (!data) return;
    haptic.select();
    const next = { ...data.settings, ...patch };
    setData({ ...data, settings: next });
    const r = await post(token, { action: "settings", settings: next });
    if (!r.ok) toast(r.error ?? "настройки не сохранились");
    if (r.overview) apply(r.overview);
  };

  if (!data || !data.configured) return null;
  const s = data.settings;
  const live = data.mode === "on" && !data.envOff;
  const modeColor = live ? C.green : data.mode === "dry" ? C.yellow : C.textSecondary;
  const left = secondsTo(data.nextTickAt, now);
  const at = availableAt(data.offers, s.maxRate);
  const tag = (t: string) => <span style={{ fontSize: 13, padding: "5px 10px", borderRadius: 999, background: "rgba(255,255,255,0.08)" }}>{t}</span>;

  return (
    <section style={{ background: SECTION_COLORS.rbxruby.bg, border: `1px solid ${SECTION_COLORS.rbxruby.border}`, borderRadius: 16, padding: 16, display: "flex", flexDirection: "column", gap: 12, color: C.textPrimary }}>
      <style>{CSS}</style>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 17, fontWeight: 700, color: SECTION_COLORS.rbxruby.accent }}>RBXRUBY</span>
        {live && <span className="rbx-live" aria-hidden="true" />}
        <span style={{ fontSize: 13, fontWeight: 600, padding: "3px 8px", borderRadius: 999, background: "rgba(255,255,255,0.08)", color: modeColor }}>
          {data.envOff ? "ВЫКЛ" : RBXRUBY_MODE_LABEL[data.mode]}
        </span>
        <button type="button" onClick={() => { haptic.select(); setSheet(true); }}
          style={{ marginLeft: "auto", font: "inherit", fontSize: 15, fontWeight: 600, minHeight: 40, padding: "0 14px", borderRadius: 10, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>
          Настройки
        </button>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {tag(`до ${s.maxRate.toFixed(1)}`)}
        {tag(s.lanes.length === LANES.length ? "все группы" : `${s.lanes.length} групп`)}
        {tag(s.nominals.length ? `${s.nominals.join("/")} R$` : "все номиналы")}
        {tag(`по ${s.perTick} в минуту`)}
      </div>
      {live && <div style={{ fontSize: 14, color: C.textSecondary }}>следующий проход через {left ?? "—"} с</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
        <div><div style={{ fontSize: 14, color: C.textSecondary }}>Сегодня</div><div style={{ fontSize: 20, fontWeight: 800 }}>{num(Math.round(todayRobux))} R$</div></div>
        <div><div style={{ fontSize: 14, color: C.textSecondary }}>Потрачено</div><div style={{ fontSize: 20, fontWeight: 800 }}>${todayUsd.toFixed(2)}</div></div>
        <div><div style={{ fontSize: 14, color: C.green }}>Экономия</div><div style={{ fontSize: 20, fontWeight: 800, color: C.green }}>${saved.toFixed(2)}</div></div>
      </div>
      <div style={{ fontSize: 14, color: C.textSecondary }}>
        Баланс {fmtUsd(data.balance)} · сток ≤{s.maxRate.toFixed(1)}: {k(at.robux)}
        {data.fit ? ` · подходят ${data.fit.fit} из ${data.fit.total}` : ""}
      </div>
      {data.total.completed > 0 && (
        <div style={{ fontSize: 14, color: C.textSecondary }}>
          Всего {data.total.completed} выкупов · {num(data.total.robux)} R$ · {fmtUsd(data.total.usd)}{data.total.avgRate ? ` · курс ${data.total.avgRate}` : ""}
        </div>
      )}

      {/* 🤖 Очередь RBXRUBY (29.11.2026, владелец): отдельно — только те заказы, которые
          RBXRUBY реально выкупит, по порядку; отдельно — «руками»: их он не возьмёт. */}
      {data.audit && (() => {
        const queue = data.audit.rows.filter((r) => r.ok);
        const manual = data.audit.rows.filter((r) => !r.ok);
        const row = (r: (typeof data.audit.rows)[number], i: number, n: number | null) => (
          <div key={r.id} role="button" tabIndex={0} onClick={() => openOrder(r.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(r.code); }}
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderTop: i ? "1px solid rgba(255,255,255,0.06)" : 0, cursor: "pointer" }}>
            <span style={{ width: 28, fontSize: 14, color: C.textTertiary, fontVariantNumeric: "tabular-nums" }}>{n ?? "—"}</span>
            <div style={{ display: "flex", flexDirection: "column", gap: 2, flexGrow: 1, minWidth: 0 }}>
              <span style={{ fontWeight: 600 }}>{r.code} · {num(r.amount)} R$</span>
              <span style={{ fontSize: 14, color: r.ok ? C.textSecondary : C.orange, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.ok ? `${LANE_LABEL[r.lane as keyof typeof LANE_LABEL] ?? r.lane} · ждёт ${ageLabel(r.ageH)} · ${fmtUsd(r.usd)}` : r.why}
              </span>
            </div>
          </div>
        );
        return (
          <>
            <button type="button" onClick={() => { haptic.select(); setAuditOpen((v) => !v); }}
              style={{ font: "inherit", textAlign: "left", minHeight: 44, padding: "10px 12px", borderRadius: 12, border: 0, background: "rgba(48,209,88,0.10)", color: C.textPrimary, display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 15, fontWeight: 700 }}>Очередь RBXRUBY: {queue.length} {auditOpen ? "▾" : "▸"}</span>
              <span style={{ fontSize: 14, color: C.textSecondary }}>{num(data.audit.ready.robux)} R$ · ≈{fmtUsd(data.audit.ready.usd)} по {data.audit.rate} · уйдут сами, как будет продавец · {hhmm(data.audit.at)}</span>
            </button>
            {auditOpen && queue.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", borderRadius: 12, background: "rgba(255,255,255,0.04)" }}>
                {queue.map((r, i) => row(r, i, i + 1))}
              </div>
            )}
            {manual.length > 0 && (
              <details style={{ borderRadius: 12, background: "rgba(255,159,10,0.08)", padding: "10px 12px" }}>
                <summary style={{ fontSize: 15, fontWeight: 700, cursor: "pointer" }}>Руками — RBXRUBY не возьмёт: {manual.length}</summary>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
                  {data.audit.reasons.map((r) => (
                    <div key={r.why} style={{ fontSize: 14, color: C.textSecondary }}><b style={{ color: C.textPrimary }}>{r.count}</b> · {r.why} · {num(r.robux)} R$</div>
                  ))}
                  <div style={{ display: "flex", flexDirection: "column", marginTop: 6 }}>{manual.map((r, i) => row(r, i, null))}</div>
                </div>
              </details>
            )}
          </>
        );
      })()}

      {data.active.map((a) => (
        <div key={a.orderId} role="button" tabIndex={0} onClick={() => openOrder(a.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(a.code); }} style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 12, border: `1px solid ${C.blue}`, cursor: "pointer" }}>
          <span className="rbx-spin" aria-hidden="true" />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <b>{a.code} · {num(a.amount)} R$</b>
            <span style={{ fontSize: 14, color: C.textSecondary }}>ищет продавца с {hhmm(a.at)}</span>
          </div>
        </div>
      ))}
      {data.active.length === 0 && data.next.length > 0 && (
        <div style={{ fontSize: 14, color: C.textSecondary }}>Следующий: {nextLine(data.next[0])}</div>
      )}

      {data.feed.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", borderRadius: 12, background: "rgba(255,255,255,0.04)" }}>
          {data.feed.slice(0, 5).map((f, i) => (
            <div key={`${f.orderId}:${f.at}`} className={fresh.has(`${f.orderId}:${f.at}`) ? "rbx-drop" : undefined} role="button" tabIndex={0} onClick={() => openOrder(f.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(f.code); }}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 12px", borderTop: i ? "1px solid rgba(255,255,255,0.06)" : 0, cursor: "pointer" }}>
              <span className={fresh.has(`${f.orderId}:${f.at}`) ? "rbx-pop" : undefined}
                style={{ width: 28, height: 28, borderRadius: "50%", flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800,
                  background: f.ok ? "rgba(48,209,88,0.18)" : "rgba(255,69,58,0.18)", color: f.ok ? C.green : C.red }}>{f.ok ? "✓" : "!"}</span>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, flexGrow: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{f.code}{f.ext ? ` – ${f.ext}` : ""} · {num(f.amount)} R$</span>
                <span style={{ fontSize: 14, color: C.textSecondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {f.ok ? `${fmtUsd(f.usd)}${f.rate ? ` · ${f.rate}` : ""}${f.seller ? ` · ${f.seller}` : ""}` : f.why}
                </span>
              </div>
              <span style={{ fontSize: 13, color: C.textTertiary }}>{hhmm(f.at)}</span>
            </div>
          ))}
        </div>
      )}

      {data.lastError && <div style={{ fontSize: 14, color: C.red }}>{data.lastError}</div>}
      {!data.envOff && (
        <div style={{ display: "flex", gap: 8 }}>
          {data.mode !== "on" && (
            <button type="button" className={arm ? "rbx-arm" : undefined} style={{ ...btn(true), ...(arm ? { background: C.orange, color: "#111" } : {}) }} disabled={busy} onClick={() => setMode("on")}>
              {arm ? "Ещё раз — включить" : "Включить выкуп"}
            </button>
          )}
          {data.mode !== "dry" && <button type="button" style={btn(false)} disabled={busy} onClick={() => setMode("dry")}>Тест</button>}
          {data.mode !== "off" && <button type="button" style={btn(false, live)} disabled={busy} onClick={() => setMode("off")}>Пауза</button>}
        </div>
      )}

      <BottomSheet open={sheet} onClose={() => setSheet(false)} ariaLabel="Что выкупать через RBXRUBY">
        <div style={{ display: "flex", flexDirection: "column", gap: 18, padding: "4px 16px 24px", color: C.textPrimary }}>
          <div style={{ fontSize: 18, fontWeight: 700 }}>Что выкупать</div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 14, color: C.textSecondary }}>Макс. курс, $ за 1000 R$</span>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button type="button" aria-label="Курс меньше" onClick={() => saveSettings({ maxRate: Math.round((s.maxRate - 0.1) * 10) / 10 })}
                style={{ font: "inherit", fontSize: 22, width: 48, height: 48, borderRadius: 12, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>−</button>
              <span style={{ flexGrow: 1, textAlign: "center", fontSize: 30, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{s.maxRate.toFixed(1)}</span>
              <button type="button" aria-label="Курс больше" onClick={() => saveSettings({ maxRate: Math.round((s.maxRate + 0.1) * 10) / 10 })}
                style={{ font: "inherit", fontSize: 22, width: 48, height: 48, borderRadius: 12, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>+</button>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {RATE_PRESETS.map((v) => (
                <button key={v} type="button" onClick={() => saveSettings({ maxRate: v })}
                  style={{ ...chip(Math.abs(v - s.maxRate) < 0.01), flex: 1, borderRadius: 10 }}>{v}</button>
              ))}
            </div>
            <span style={{ fontSize: 14, color: C.textSecondary }}>
              {at.robux ? `Сейчас ${num(at.robux)} R$, один продавец до ${num(at.maxOne)} · пасс 715 ≤ ${fmtUsd((715 / 1000) * s.maxRate)}` : "По этому курсу продавцов сейчас нет — заказы будут ждать"}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 14, color: C.textSecondary }}>Группы</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {LANES.map((l) => (
                <button key={l} type="button" style={chip(s.lanes.includes(l))}
                  onClick={() => saveSettings({ lanes: s.lanes.includes(l) ? s.lanes.filter((x) => x !== l) : [...s.lanes, l] })}>{LANE_LABEL[l]}</button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 14, color: C.textSecondary }}>Номиналы (ничего не выбрано — все)</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {NOMINALS.map((n) => (
                <button key={n} type="button" style={chip(s.nominals.includes(n))}
                  onClick={() => saveSettings({ nominals: s.nominals.includes(n) ? s.nominals.filter((x) => x !== n) : [...s.nominals, n] })}>{num(n)} R$</button>
              ))}
            </div>
          </div>

          {([
            ["Заказов за раз (раз в минуту)", "perTick", 1, 1, 10],
            ["Тратить в сутки до, $", "dailyUsd", 5, 5, 1000],
            ["Заказы старше, ч (0 — любые)", "minAgeHours", 6, 0, 168],
          ] as const).map(([label, key, step, lo, hi]) => (
            <div key={key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 15, flexGrow: 1 }}>{label}</span>
              <button type="button" aria-label={`${label}: меньше`} onClick={() => saveSettings({ [key]: Math.max(lo, s[key] - step) })}
                style={{ font: "inherit", width: 40, height: 40, borderRadius: 10, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>−</button>
              <b style={{ minWidth: 44, textAlign: "center", fontSize: 18 }}>{s[key]}</b>
              <button type="button" aria-label={`${label}: больше`} onClick={() => saveSettings({ [key]: Math.min(hi, s[key] + step) })}
                style={{ font: "inherit", width: 40, height: 40, borderRadius: 10, border: 0, background: "rgba(255,255,255,0.10)", color: C.textPrimary }}>+</button>
            </div>
          ))}

          <button type="button" onClick={() => { haptic.select(); setOffersOpen((v) => !v); }}
            style={{ font: "inherit", fontSize: 15, fontWeight: 600, minHeight: 44, borderRadius: 12, border: 0, background: "rgba(255,255,255,0.06)", color: C.accent, textAlign: "left", padding: "0 12px" }}>
            {offersOpen ? "Скрыть предложения" : `Предложения · один продавец до ${num(data.maxInstant)} R$`}
          </button>
          {offersOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "56px 1fr 1fr 1fr", gap: "6px 8px", fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
                <span style={{ color: C.textTertiary }}>Курс</span><span style={{ color: C.textTertiary }}>Всего</span>
                <span style={{ color: C.textTertiary }}>Продавцов</span><span style={{ color: C.textTertiary }}>У одного</span>
                {data.offers.map((o) => {
                  const usable = o.rate <= s.maxRate + 1e-9;
                  const color = usable && o.maxOne >= data.minUsefulPass ? C.green : usable ? C.textPrimary : C.textTertiary;
                  return [
                    <span key={`r${o.rate}`} style={{ color, fontWeight: 600 }}>{o.rate}</span>,
                    <span key={`t${o.rate}`} style={{ color }}>{num(o.robux)}</span>,
                    <span key={`s${o.rate}`} style={{ color }}>{o.sellers ?? "—"}</span>,
                    <span key={`m${o.rate}`} style={{ color }}>{num(o.maxOne)}</span>,
                  ];
                })}
              </div>
              {data.history.length > 1 && (
                <svg viewBox="0 0 320 70" width="100%" height="70" role="img" aria-label="График стока RBXRUBY за сутки">
                  <path d={stockSpark(data.history, 320, 66)} fill="none" stroke={C.accent} strokeWidth="2" transform="translate(0,2)" />
                </svg>
              )}
            </div>
          )}
          <div style={{ fontSize: 14, color: C.textTertiary }}>
            Сохраняется сразу, действует со следующего прохода.{s.by ? ` Последним менял ${s.by}.` : ""}
          </div>
        </div>
      </BottomSheet>
    </section>
  );
}

/** Открыть карточку заказа в «Заказах» (TwaApp слушает `twa:open-order`), шторку — закрыть. */
function openOrder(code: string) {
  haptic.select();
  window.dispatchEvent(new Event("rbxruby:close"));
  window.dispatchEvent(new CustomEvent("twa:open-order", { detail: { code } }));
}

/** Экран «Автовыкуп» в нижнем меню (вместо «Доставки», 29.11.2026). */
export function RbxrubyScreen({ token }: { token: string }) {
  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(API, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((x) => { if (alive && x) setData(x); }).catch(() => {});
    load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, [token]);
  if (!data) return <div style={{ padding: 16, color: C.textSecondary }}>Загружаю автовыкуп…</div>;
  if (!data.configured) return <div style={{ padding: 16, color: C.textSecondary }}>RBXRUBY не настроен.</div>;
  return <div style={{ paddingTop: 8 }}><DockSheetTabs token={token} data={data} /></div>;
}

/* ── Шторка пульта: вкладки Обзор · Рынок · Заказы (29.11.2026) ─────────── */

function DockSheetTabs({ token, data }: { token: string; data: RbxrubyOverviewView }) {
  const [tab, setTab] = useState<"overview" | "market" | "orders">("overview");
  const tabs = [["overview", "Обзор и настройки"], ["market", "Рынок"], ["orders", "Заказы RBXRUBY"]] as const;
  const max = Math.max(1, ...data.offers.map((o) => o.robux));
  return (
    <div style={{ padding: "0 12px 20px", display: "flex", flexDirection: "column", gap: 12, color: C.textPrimary }}>
      {data.blocked && (
        <div role="alert" style={{ padding: "10px 12px", borderRadius: 12, background: "rgba(255,69,58,0.14)", color: "#ff8a80", fontSize: 15, fontWeight: 650 }}>
          ⛔ Автовыкуп стоит: {data.blocked}. {/лимит|потолок/.test(data.blocked) ? "Поднимите «Тратить в сутки до» в «Обзоре и настройках»." : "Пополните баланс RBXRUBY."}
        </div>
      )}
      <div style={{ display: "flex", gap: 6, overflowX: "auto" }}>
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => { haptic.select(); setTab(id); }}
            style={{ font: "inherit", fontSize: 14, fontWeight: 600, minHeight: 38, padding: "0 12px", borderRadius: 999, border: 0, whiteSpace: "nowrap",
              background: tab === id ? C.blue : "rgba(255,255,255,0.08)", color: tab === id ? "#fff" : C.textPrimary }}>{label}</button>
        ))}
      </div>
      {tab === "overview" && <RbxrubyCard token={token} />}
      {tab === "market" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {(() => {
            const v = marketVerdict(data);
            return (
              <div style={{ padding: "10px 12px", borderRadius: 12, fontSize: 15, lineHeight: 1.35,
                background: v.ok ? "rgba(48,209,88,0.10)" : "rgba(255,159,10,0.12)", color: v.ok ? C.green : C.orange }}>
                {v.text}
              </div>
            );
          })()}
          <span style={{ fontSize: 14, color: C.textSecondary }}>
            Продавцы по курсу · наш потолок {data.settings.maxRate}. Один пасс выкупает один продавец целиком — важна полоса «за раз», а не «всего».
          </span>
          {data.offers.map((o) => {
            const within = o.rate <= data.settings.maxRate + 1e-9;
            const need = data.waiting?.minPass ?? data.minUsefulPass;
            const fits = within && o.maxOne >= need;
            const scale = Math.max(1, need, ...data.offers.map((x) => x.maxOne));
            return (
              <div key={o.rate} style={{ display: "grid", gridTemplateColumns: "40px 1fr", gap: 10, alignItems: "center", padding: "10px 12px", borderRadius: 12,
                background: within ? "rgba(255,255,255,0.05)" : "transparent", opacity: within ? 1 : 0.55 }}>
                <b style={{ fontSize: 17 }}>{o.rate}</b>
                <span style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <span style={{ position: "relative", height: 10, borderRadius: 5, background: "rgba(255,255,255,0.07)", overflow: "hidden" }}>
                    <span style={{ display: "block", height: 10, borderRadius: 5, width: `${Math.max(3, (o.maxOne / scale) * 100)}%`,
                      background: fits ? C.green : within ? C.orange : "rgba(255,255,255,0.25)", transition: "width .6s ease" }} />
                    <span aria-hidden="true" style={{ position: "absolute", top: -2, bottom: -2, left: `${Math.min(99, (need / scale) * 100)}%`, width: 2, background: "rgba(255,255,255,0.7)" }} />
                  </span>
                  <span style={{ fontSize: 14, color: fits ? C.green : within ? C.textPrimary : C.textTertiary }}>
                    за раз до <b>{num(o.maxOne)} R$</b>
                    <span style={{ color: C.textTertiary }}> · всего {num(o.robux)} у {o.sellers ?? "?"} прод.</span>
                    {!within ? <span style={{ color: C.textTertiary }}> · выше потолка</span> : null}
                  </span>
                </span>
              </div>
            );
          })}
          <span style={{ fontSize: 13, color: C.textTertiary }}>
            Белая черта — {data.waiting?.minPass ? `самый маленький пасс, который ждёт (${num(data.waiting.minPass)} R$)` : `минимальный пасс (${num(data.minUsefulPass)} R$)`}.
            RBXRUBY показывает продавцов только до макс. курса из вашего кабинета у них.
          </span>
          {data.history.length > 1 && (
            <svg viewBox="0 0 320 70" width="100%" height="70" role="img" aria-label="Сток за сутки">
              <path d={stockSpark(data.history, 320, 66)} fill="none" stroke={C.accent} strokeWidth="2" transform="translate(0,2)" />
            </svg>
          )}
        </div>
      )}
      {tab === "orders" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {data.active.map((a) => (
            <div key={a.orderId} role="button" tabIndex={0} onClick={() => openOrder(a.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(a.code); }} style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 14, border: `1px solid ${C.blue}`, cursor: "pointer" }}>
              <span className="rbx-spin" aria-hidden="true" />
              <span style={{ display: "flex", flexDirection: "column" }}><b>{a.code} · {num(a.amount)} R$</b><span style={{ fontSize: 14, color: C.textSecondary }}>ищет продавца с {hhmm(a.at)}</span></span>
            </div>
          ))}
          {data.feed.map((f) => (
            <div key={`${f.orderId}:${f.at}`} role="button" tabIndex={0} onClick={() => openOrder(f.code)} onKeyDown={(e) => { if (e.key === "Enter") openOrder(f.code); }} style={{ padding: 12, borderRadius: 14, background: "rgba(255,255,255,0.05)", display: "flex", flexDirection: "column", gap: 4, cursor: "pointer" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <b style={{ fontFamily: "ui-monospace, monospace" }}>{f.code}{f.ext ? ` – ${f.ext}` : ""}</b>
                <span style={{ color: f.ok ? C.green : C.red, fontSize: 14, fontWeight: 600 }}>{f.ok ? "Доставлен" : "Вернулся"}</span>
              </div>
              <span style={{ fontSize: 14, color: C.textSecondary }}>
                {hhmm(f.at)} · {num(f.amount)} R${f.nick ? ` · @${f.nick}` : ""}{f.ok ? ` · ${fmtUsd(f.usd)}${f.rate ? ` по ${f.rate}` : ""}${f.seller ? ` · ${f.seller}` : ""}` : f.why ? ` · ${f.why}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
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
 * Тонкая полоса над нижним меню на всех экранах: ●, курс, баланс, сегодня, экономия,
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

  if (!data || !data.configured) return null;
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
      <div className={flash ? "rbx-flash" : undefined} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 8px 8px 14px", borderRadius: 16, background: "rgba(28,28,30,0.96)", border: "1px solid rgba(255,255,255,0.1)" }}>
        <button type="button" onClick={() => { haptic.select(); setOpen(true); }} aria-label="Открыть автовыкуп RBXRUBY"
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
      <BottomSheet open={open} onClose={() => setOpen(false)} ariaLabel="Автовыкуп RBXRUBY">
        <DockSheetTabs token={token} data={data} />
      </BottomSheet>
    </div>
  );
}

/* ── «Первым делом»: полоса и кнопка в строке (29.11.2026) ───────────────── */

export const RBX_GLOW_CSS = `
@keyframes rbxGlowT{0%,100%{box-shadow:inset 0 0 0 1px rgba(10,132,255,.35)}50%{box-shadow:inset 0 0 0 1px rgba(10,132,255,.7),0 0 14px rgba(10,132,255,.22)}}
.rbx-glow{background:linear-gradient(90deg,rgba(10,132,255,.13),rgba(10,132,255,.03))!important;animation:rbxGlowT 3.2s ease-in-out infinite;border-radius:14px}
`;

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
      <style>{CSS + RBX_GLOW_CSS}</style>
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
