"use client";

import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Shift, type Balance } from "./shift";
import shift from "./shift.module.css";
import type { AdminOverview } from "@/types/admin-overview";
import orderStyles from "../orders/orders.module.css";
import NewOrderDialog from "../orders/new-order-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight, ChevronRight, EyeOff, MessageCircle, MessageSquareWarning,
  Puzzle, RefreshCw, Search, Ticket, Undo2, Zap,
} from "lucide-react";
import { FavoriteIcon, RaiseIcon } from "@/components/icons/order-marks";
import { favoriteCard, favoritesUrl, FAVORITES_HOME_LIMIT, type FavoriteOrderRow } from "@/lib/favorites-view";
import type { FirstInLine } from "@/types/first-in-line";
import type { PendingCodeOrders } from "@/lib/code-orders-pending";
import { fmtUsd, hhmm, RB_BUYNOW, rbxrubyIdle, stockSpark, type RbxrubyOverviewView } from "@/lib/rbxruby-view";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import { useRbxrubyPoll } from "@/lib/use-rbxruby-poll";
import { HOME_RATES, homeBackground, homeTodo, rateCalc, type HomeStrip } from "@/lib/home-sections";
import { SECTION_COLORS, type SectionId } from "@/lib/section-colors";
import type { FirstFilter } from "@/lib/first-in-line-view";
import { cn } from "@/lib/utils";
import styles from "./home-v3.module.css";
import { SpecRing, SplitChip } from "@/components/wait-ring";
import { queueMoney } from "@/lib/queue-money";

/* ─────────────────────────────────────────────────────────────────────────────
   Обзор смены: поиск → сводка очереди → автовыкуп с
   расчётом по цене → «Сделать» (полосы разделов, клик = полный раздел) →
   «В фоне» → «Ещё». Тексты полос — `home-sections.ts` (общий с TWA),
   цвета — `section-colors.ts`.
   ───────────────────────────────────────────────────────────────────────── */

const num = (n: number) => n.toLocaleString("ru-RU");

type SectionIcon = ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>;
/* «Поднять» и «Избранное» — общие значки заказа (`order-marks`), как в «Заказах» и «Автовыкупе». */
const ICONS: Record<SectionId, SectionIcon> = {
  rbxruby: Zap, codes: Ticket, direct: ArrowRight, rush: MessageSquareWarning, asks: MessageCircle,
  rebuy: RefreshCw, pinned: RaiseIcon, hidden: EyeOff, wbReturns: Undo2, awaitingPass: Puzzle, favorites: FavoriteIcon,
};

export type HomeOpen = SectionId | null;

export default function HomeV3({
  overview, first, codes, awaitingPass, onToast, onChanged, renderSection, more,
}: {
  overview: AdminOverview;
  first: FirstInLine | null;
  codes: PendingCodeOrders | null | undefined;
  awaitingPass: { orders: number; stale: number } | null;
  onToast: (text: string, error?: boolean) => void;
  onChanged: () => void;
  /** Полный раздел под полосами: коды — свой блок, группы — «Приоритет» с фильтром. */
  renderSection: (open: SectionId, filter: FirstFilter | null) => ReactNode;
  /** «Ещё»: подпись → содержимое. */
  more: Array<{ id: string; label: string; node: ReactNode }>;
}) {
  const router = useRouter();
  const [rbx, setRbx] = useState<RbxrubyOverviewView | null>(null);
  const [balance, setBalance] = useState<Balance | null>();
  const [claims, setClaims] = useState<number | null>(null);
  const [open, setOpen] = useState<HomeOpen>(null);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");

  const loadRbx = useCallback(() => fetch("/api/admin/rbxruby", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null)).then((x) => { if (x) setRbx(x); }).catch(() => undefined), []);
  useRbxrubyPoll(loadRbx, 20_000, { idle: rbxrubyIdle(rbx) });
  useEffect(() => {
    let alive = true;
    const loadWb = () => fetch("/api/twa/wb-summary", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((x) => { if (!alive) return; setBalance(x?.wbBalance ?? null); if (x?.openClaims) setClaims(x.openClaims.total); }).catch(() => { if (alive) setBalance(null); });
    void loadWb();
    const wbTimer = window.setInterval(loadWb, 300_000);
    return () => { alive = false; window.clearInterval(wbTimer); };
  }, []);

  const ids = useMemo(() => (first?.rows ?? []).map((r) => r.id), [first]);
  const plan = useRbxrubyPlan(ids, "/api/admin/rbxruby");
  const input = { first, codes, rbx, buyable: plan.buyable, wbClaims: claims, awaitingPass };
  const todo = homeTodo(input);
  const background = homeBackground(input);
  const openStrip = [...todo, ...background].find((s) => s.id === open) ?? null;

  const toggle = (s: HomeStrip) => {
    if (s.id === "hidden") { router.push("/admin/rbxruby"); return; }
    if (s.id === "awaitingPass") { router.push("/admin/orders?slice=AWAITING_LINK"); return; }
    if (s.id === "wbReturns") { setMoreOpen((v) => (v === "wb" ? null : "wb")); return; }
    setOpen((v) => (v === s.id ? null : s.id));
  };

  return (
    <div className={styles.home}>
      <header className={styles.head}>
        <div><h1>Главная</h1><small>{new Date(overview.now).toLocaleDateString("ru-RU",{weekday:"long", day:"numeric", month:"long",timeZone:"Europe/Moscow"})} · МСК</small></div>
        <form className={styles.search} onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/admin/orders?slice=ALL&q=${encodeURIComponent(q.trim())}`); }}>
          <Search size={18} aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Найти заказ" placeholder="Найти заказ: код WB, ник, пасс, DIR-…" />
          {q.trim() ? <button className={shift.find} type="submit">Найти</button> : <kbd>⌘K</kbd>}
        </form>
        <button className={shift.create} type="button" onClick={() => setCreating(true)}>＋ Новый заказ</button>
      </header>
      {creating && <div className={orderStyles.paletteScope}><NewOrderDialog onClose={() => setCreating(false)} onToast={onToast}
        onCreated={code => { setCreating(false); onChanged(); router.push("/admin/orders?slice=ALL&q=" + encodeURIComponent(code)); }} /></div>}
      <Shift codes={codes} openGroup={open} toggleGroup={key => setOpen(prev => prev === key ? null : key)} search={code => router.push("/admin/orders?slice=ALL&q="+encodeURIComponent(code))} renderGroup={key => {
          const strip = todo.find(item => item.id === key);
          if (!strip || open !== key) return null;
          return <div><Strip strip={strip} open={open === key} onToggle={() => toggle(strip)} plan={plan} onToast={onToast} onChanged={onChanged} />
            {open === key && renderSection(key, strip.group ?? null)}
          </div>;
        }} desktop={overview} first={first} rbx={rbx} queue={overview.slices.slices.BUYOUT}
        balance={balance}
        go={target => router.push(target === "AUTO" ? "/admin/rbxruby" : "/admin/orders?slice=" + target)}
        order={(code, id, edit) => router.push(`/admin/orders?slice=ALL&q=${encodeURIComponent(code)}&order=${encodeURIComponent(id)}${edit ? "&edit=1" : ""}`)} />

      <details className={styles.tools}><summary>Инструменты и избранное · Возвраты {claims ?? "—"}</summary>
      {rbx?.configured && <button type="button" className={styles.chip} onClick={()=>window.dispatchEvent(new Event("admin:buyout-panel"))}>Пульт автовыкупа</button>}
      {rbx?.configured && <details>
        <summary style={{ cursor: "pointer", color: "#c8b9ff" }}>Сток и расчёт по курсу</summary>
        <RbxHero rbx={rbx} onSaved={setRbx} onToast={onToast} />
      </details>}

      <Favorites onToast={onToast} />

      <section className={styles.block} aria-label="В фоне">
        <h2>В фоне</h2>
        <div className={styles.bgGrid}>
          {background.map((s) => <BgCard key={s.id} strip={s} active={open === s.id || (s.id === "wbReturns" && moreOpen === "wb")} onClick={() => toggle(s)} />)}
        </div>
        {openStrip && background.some((b) => b.id === openStrip.id) && (
          <div className={styles.section}>{renderSection(openStrip.id, openStrip.group ?? null)}</div>
        )}
      </section>

      <nav className={styles.more} aria-label="Ещё">
        {more.map((m) => (
          <button key={m.id} type="button" className={cn(styles.chip, moreOpen === m.id && styles.chipOn)} aria-expanded={moreOpen === m.id}
            onClick={() => setMoreOpen((v) => (v === m.id ? null : m.id))}>{m.label}</button>
        ))}
      </nav>
      {moreOpen && more.find((m) => m.id === moreOpen)?.node}
      </details>
    </div>
  );
}

function Strip({ strip: s, open, onToggle, plan, onToast, onChanged }: {
  strip: HomeStrip; open: boolean; onToggle: () => void;
  plan: ReturnType<typeof useRbxrubyPlan>;
  onToast: (text: string, error?: boolean) => void; onChanged: () => void;
}) {
  const c = SECTION_COLORS[s.id];
  const Icon = ICONS[s.id];
  const [arm, setArm] = useState(false);
  const ids = s.rbxIds ?? [];
  const busy = ids.some((id) => plan.sending.has(id));
  useEffect(() => { if (!arm) return; const t = setTimeout(() => setArm(false), 4000); return () => clearTimeout(t); }, [arm]);
  const send = async () => {
    if (!arm) { setArm(true); return; }
    setArm(false);
    const r = await plan.buy(ids);
    if (r.error) onToast(`RBXRUBY: ${r.error}`, true);
    else onToast(`RBXRUBY: отправлено ${r.sent}${r.failed.length ? `, не ушло ${r.failed.length}` : ""}`, r.sent === 0);
    onChanged();
  };
  return (
    <div className={cn(styles.strip, s.hot && styles.hot, ids.length > 0 && !busy && RB_BUYNOW)} style={{ background: c.bg, borderColor: s.hot ? c.accent + "66" : c.border }}>
      <button type="button" className={styles.stripMain} onClick={onToggle} aria-expanded={open}>
        <span className={styles.icon} style={{ background: c.soft, color: c.accent }}><Icon size={22} aria-hidden="true" /></span>
        <span className={styles.text}>
          <b>{s.title}</b>
          <span>{s.line}</span>
        </span>
        {/* ⏱ Самый старый в полосе — кольцом (01.12.2026, «кольца везде»). */}
        <SpecRing spec={s.ring} size={52} />
        <span className={styles.count}>
          <b style={{ color: c.accent }}>{s.count ?? "—"}</b>
          <small>{s.unit}</small>
        </span>
      </button>
      {ids.length > 0 && (
        <button type="button" className={styles.action} disabled={busy} onClick={() => void send()}
          style={{ background: arm ? "#ff9f0a" : c.accent, color: c.onAccent }}>
          {busy ? "отправляем…" : arm ? "Точно? Нажмите ещё раз" : `Отдать ${ids.length} в RBXRUBY · ${fmtUsd(plan.sum(ids))}`}
        </button>
      )}
      <button type="button" className={styles.open} onClick={onToggle} aria-expanded={open} style={{ color: c.accent }}>
        {open ? "Свернуть" : "Открыть"} <ChevronRight size={16} aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : undefined }} />
      </button>
    </div>
  );
}

/**
 * ★ «Избранное» (30.11.2026): отмеченные заказы карточками, чтобы не терялись.
 * Нет избранных — блока нет. Звезда на карточке снимает отметку.
 */
function Favorites({ onToast }: { onToast: (text: string, error?: boolean) => void }) {
  const router = useRouter();
  const c = SECTION_COLORS.favorites;
  const [rows, setRows] = useState<FavoriteOrderRow[] | null>(null);
  const [more, setMore] = useState(false);
  const load = useCallback(() => fetch(favoritesUrl("/api/admin/orders"), { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((x: { orders?: FavoriteOrderRow[]; total?: number } | null) => {
      if (!x?.orders) return;
      setRows(x.orders);
      setMore((x.total ?? 0) > x.orders.length);
    })
    .catch(() => undefined), []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(t);
  }, [load]);
  const unstar = async (id: string, code: string) => {
    setRows((list) => list?.filter((r) => r.id !== id) ?? list);
    const res = await fetch("/api/admin/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "toggle-favorite", orderId: id }) }).catch(() => null);
    if (!res?.ok) { onToast(`${code}: не убрался из избранного`, true); void load(); return; }
    onToast(`${code} убран из избранного`);
  };
  if (!rows?.length) return null;
  return (
    <section className={styles.block} aria-label="Избранное">
      <div className={styles.favHead}>
        <h2 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ color: c.accent, display: "inline-flex" }}><FavoriteIcon size={22} on /></span>Избранное</h2>
        <b style={{ color: c.accent }}>{rows.length}{more ? "+" : ""}</b>
        <Link href="/admin/orders?slice=FAVORITES" className={styles.favAll} style={{ color: c.accent }}>Все ›</Link>
      </div>
      <div className={styles.favGrid}>
        {rows.slice(0, FAVORITES_HOME_LIMIT).map((o) => {
          const f = favoriteCard(o);
          return (
            <div key={f.id} className={styles.fav} style={{ background: c.bg, borderColor: c.border }}>
              <button type="button" className={styles.favMain} onClick={() => router.push(`/admin/orders?slice=FAVORITES&order=${encodeURIComponent(f.id)}`)}>
                <span className={styles.favTop}><b className={styles.favCode}>{f.code}</b><b>{num(f.amount)} R$</b></span>
                <span className={styles.favState} style={{ color: f.state.color }}>{f.state.label}</span>
                <span className={styles.favMeta}>{f.nick ? `@${f.nick}` : "ник не указан"}{f.direct ? " · прямой" : ""} · {f.wait.state !== "none" ? <SplitChip split={f.wait} /> : f.age}</span>
                {f.note && <span className={styles.favNote}>{f.note}</span>}
              </button>
              <button type="button" className={styles.favStar} style={{ color: c.accent }} onClick={() => void unstar(f.id, f.code)}
                aria-label={`Убрать ${f.code} из избранного`} title="Убрать из избранного"><FavoriteIcon size={18} on /></button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function BgCard({ strip: s, active, onClick }: { strip: HomeStrip; active: boolean; onClick: () => void }) {
  const c = SECTION_COLORS[s.id];
  const Icon = ICONS[s.id];
  return (
    <button type="button" className={cn(styles.bg, active && styles.bgOn)} onClick={onClick} aria-expanded={active}
      style={{ background: c.bg, borderColor: active ? c.accent : c.border }}>
      <span className={styles.icon} style={{ background: c.soft, color: c.accent, width: 44, height: 44 }}><Icon size={20} aria-hidden="true" /></span>
      <span className={styles.bgBody}>
        <span className={styles.bgTop}><b>{s.title}</b><b style={{ color: c.accent }}>{s.count ?? "—"}</b></span>
        {s.progress != null && <span className={styles.bar}><span style={{ width: `${Math.round(s.progress * 100)}%`, background: c.accent }} /></span>}
        <span className={styles.bgLine}>{s.line}</span>
      </span>
    </button>
  );
}

function RbxHero({ rbx, onSaved, onToast }: { rbx: RbxrubyOverviewView | null; onSaved: (d: RbxrubyOverviewView) => void; onToast: (t: string, e?: boolean) => void }) {
  const c = SECTION_COLORS.rbxruby;
  const current = rbx?.settings.maxRate ?? 3;
  const [rate, setRate] = useState<number | null>(null);
  const shown = rate ?? current;
  const [busy, setBusy] = useState(false);
  if (!rbx || !rbx.configured) return null;
  const calc = rateCalc(rbx, shown);
  const ready = rbx.audit?.ready;
  const live = rbx.mode === "on" && !rbx.envOff;
  const rates = Array.from(new Set([...HOME_RATES, current])).sort((a, b) => a - b);
  const save = async () => {
    setBusy(true);
    const res = await fetch("/api/admin/rbxruby", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "settings", settings: { maxRate: shown } }) })
      .then((r) => r.json()).catch(() => null);
    setBusy(false);
    if (res?.overview) { onSaved(res.overview); setRate(null); onToast(`Потолок курса: ${shown}`); } else onToast("Не сохранилось", true);
  };
  const stockNow = rbx.stockUsable;
  return (
    <section className={styles.hero} style={{ background: c.bg, borderColor: c.border }} aria-label="Автовыкуп">
      <div className={styles.heroGrid}>
        <Link href="/admin/rbxruby" className={styles.heroCell} style={{ borderColor: c.border }}>
          <span className={styles.heroTitle}>
            <span className={styles.icon} style={{ background: c.soft, color: c.accent, width: 40, height: 40 }}><Zap size={20} aria-hidden="true" /></span>
            <b>Автовыкуп RBXRUBY</b>
            <span className={styles.heroGo} style={{ color: c.accent }}>Открыть ›</span>
          </span>
          <span className={styles.heroBig}><b style={{ color: c.accent }}>{ready ? ready.count : "—"}</b><span>из {rbx.audit?.total ?? "—"} можно выкупить</span></span>
          <span className={styles.heroSub}>
            {ready ? queueMoney(ready.pass, ready.robux) : "проверка очереди ещё не прошла"}
            {" · "}{live ? "вкл" : rbx.mode === "dry" ? "тест" : "пауза"}
          </span>
        </Link>
        <Link href="/admin/rbxruby" className={styles.heroCell} style={{ borderColor: c.border }}>
          <span className={styles.heroLabel}>Сток продавцов за сутки</span>
          {rbx.history.length > 1 ? (
            <svg viewBox="0 0 300 64" width="100%" height="64" role="img" aria-label="Сток RBXRUBY за сутки">
              <path d={stockSpark(rbx.history, 300, 60)} fill="none" stroke={c.accent} strokeWidth="2.4" transform="translate(0,2)" />
            </svg>
          ) : <span className={styles.heroSub}>история копится</span>}
          <span className={styles.pill} style={stockNow < (rbx.minUsefulPass ?? 715) ? { background: SECTION_COLORS.codes.soft, color: SECTION_COLORS.codes.accent } : { background: c.soft, color: c.accent }}>
            {stockNow < (rbx.minUsefulPass ?? 715) ? `сейчас ${num(stockNow)} R$ — ждём продавца` : `сейчас ${num(stockNow)} R$ · один до ${num(rbx.maxInstant)}`}
          </span>
        </Link>
        <Link href="/admin/rbxruby" className={styles.heroCell}>
          <span className={styles.heroLabel}>Баланс</span>
          <b className={styles.heroBal}>{fmtUsd(rbx.balance)}</b>
          <span className={styles.bar}><span style={{ width: `${calc.cover}%`, background: c.accent }} /></span>
          <span className={styles.heroSub}>хватит на {calc.cover} % очереди по {shown}{rbx.snapshotAt ? ` · ${hhmm(rbx.snapshotAt)}` : ""}</span>
        </Link>
      </div>
      <div className={styles.calc} style={{ borderColor: c.border }}>
        <span className={styles.heroLabel}>Посчитать по цене</span>
        <div role="group" aria-label="Курс, $ за 1000 R$" className={styles.rates}>
          {rates.map((r) => (
            <button key={r} type="button" aria-pressed={r === shown} onClick={() => setRate(r === current ? null : r)}
              style={r === shown ? { background: c.accent, color: c.onAccent, borderColor: c.accent } : { borderColor: c.border }}>
              {r.toFixed(1).replace(".", ",")}{r === current ? " ·" : ""}
            </button>
          ))}
        </div>
        <span className={styles.calcOut}>
          <span>все {ready?.count ?? 0} — <b>≈ {fmtUsd(calc.usd)}</b></span>
          {shown !== current && <span className={styles.heroSub}>{calc.usd >= rateCalc(rbx, current).usd ? "+" : ""}{fmtUsd(Math.round((calc.usd - rateCalc(rbx, current).usd) * 100) / 100)} к {current}</span>}
          <span className={styles.heroSub}>сток по этой цене: <b>{shown <= current || calc.stock > 0 ? `${num(calc.stock)} R$` : "не видно"}</b></span>
        </span>
        {shown !== current && (
          <button type="button" className={styles.action} disabled={busy} onClick={() => void save()} style={{ background: c.accent, color: c.onAccent }}>
            {busy ? "…" : `Поставить ${shown}`}
          </button>
        )}
      </div>
    </section>
  );
}
