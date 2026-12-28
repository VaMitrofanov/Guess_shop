"use client";

import { Supplier } from "@/components/admin/overview/shift";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useRbxrubyBoard } from "@/lib/use-rbxruby-board";
import {
  MARKET_SCALE, MARKET_TICKS, RB_BUYNOW, agoLabel, boardFeedMatches, canBuyNowCard, boardFoundCount, boardQuery, filterBoard, ageLabel, biggestNominalFor, boardPlanText, episodeLabel, fmtUsd, hhmm, laneLabel, minutesLabel, partAmountLabel, partsLabel, secondsTo, timesLabel,
  type RbxrubyBoardCardView, type RbxrubyBoardView, type RbxrubyOverviewView,
} from "@/lib/rbxruby-view";
import { RbxrubySettingsForm } from "./rbxruby-panel";
import { rbxrubyTheory } from "@/lib/home-sections";
import { RaiseIcon } from "@/components/icons/order-marks";
import st from "./rbxruby-board.module.css";
import { queueMoney } from "@/lib/queue-money";

/*
 * 🤖 Раздел «Автовыкуп» на сайте (29.11.2026, мокап утверждён владельцем).
 * Наверху — «Выкупить сейчас»: кто ноет и что выгодно по курсу; ниже — очередь
 * («Поднятые» в своём порядке → по очереди → ждут продавца → руками), рынок
 * продавцов, деньги, лента. Всё считает сервер (`?view=board`), здесь — показ и кнопки.
 */

const num = (n: number) => n.toLocaleString("ru-RU");
const orderHref = (code: string) => `/admin/orders?q=${encodeURIComponent(code)}`;

const LANE_CLS: Record<string, string> = {
  pinned: st.lanePinned, rebuy: st.laneRebuy, direct: st.laneDirect, rush: st.laneRush, asks: st.laneAsks, queue: st.laneQueue,
};
type Filter = "all" | "hot" | "direct" | number;
const FILTERS: Array<[Filter, string]> = [["all", "Все"], ["hot", "Ноют"], ["direct", "Прямые"], [100, "100"], [200, "200"], [500, "500"], [800, "800"], [1000, "1000"], [1500, "1500"]];

export default function RbxrubyBoard() {
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const b = useRbxrubyBoard({
    api: "/api/admin/rbxruby",
    ordersApi: "/api/admin/orders",
    onToast: (text, error) => setToast({ text, error }),
  });
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [arm, setArm] = useState<string | null>(null);
  const [rules, setRules] = useState(false);
  /** 🔍 Поиск только по разделу (30.11.2026): карточки, очередь, «в работе», лента. */
  const [q, setQ] = useState("");

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (!arm) return; const t = setTimeout(() => setArm(null), 4000); return () => clearTimeout(t); }, [arm]);

  /** Пачки и «включить» — вторым нажатием: window.confirm в части браузеров молча отвечает «нет». */
  const confirm = (key: string, run: () => void) => { if (arm === key) { setArm(null); run(); } else setArm(key); };

  const d = b.data;
  const board = d?.board;
  if (b.failed && !d) return <div className={st.empty}>Не загрузился раздел — обновите страницу.</div>;
  if (!d || !board) return <div className={st.empty}>Загружаю автовыкуп…</div>;
  if (!d.configured) return <div className={st.empty}>RBXRUBY не настроен.</div>;

  const live = d.mode === "on" && !d.envOff;
  const left = secondsTo(d.nextTickAt, now);
  const sendIds = (ids: string[], rate?: number) => { setSel(new Set()); void b.send(ids, rate); };
  const goodRate = Math.min(board.goodRate, board.rate);
  const fireFunded = board.fire.ids.filter((id) => fundedOf(board, id));
  const qn = boardQuery(q);
  const view = filterBoard(board, qn);
  const dv = qn ? { ...d, feed: d.feed.filter((f) => boardFeedMatches(f, qn)), active: d.active.filter((a) => boardFeedMatches(a, qn)) } : d;
  const found = qn ? boardFoundCount(view) : 0;
  const hotBuy = view.hot.filter(canBuyNow);
  const hotRest = view.hot.filter((c) => !canBuyNow(c));

  return (
    <div className={st.board}>
      <Supplier data={d} />
      {toast && <div role="status" className={cn(st.toast, toast.error && st.toastBad)}>{toast.text}</div>}
      {b.progress && <div role="status" className={st.toast}>Отправляем {b.progress.done} / {b.progress.total}…</div>}

      {/* ── Шапка: режим, отсчёт, правила ── */}
      <header className={st.head}>
        <div role="group" aria-label="Режим автовыкупа" className={st.segment}>
          <button type="button" aria-pressed={live} disabled={b.busy || d.envOff}
            className={cn(st.segBtn, live && st.segOn, arm === "on" && st.armed)}
            onClick={() => (live ? undefined : confirm("on", () => void b.mode("on")))}>
            {live && <span className={st.liveDot} aria-hidden="true" />}
            {arm === "on" ? "Ещё раз — включить" : "Выкупает"}
          </button>
          <button type="button" aria-pressed={!live} disabled={b.busy || d.envOff}
            className={cn(st.segBtn, !live && st.segOff)} onClick={() => (live ? void b.mode("off") : undefined)}>
            {d.envOff ? "Выключен рубильником" : d.mode === "dry" ? "Пробный прогон" : "Пауза"}
          </button>
        </div>
        {live && (
          <div className={st.tick}>
            <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="3" />
              <circle cx="18" cy="18" r="15" fill="none" stroke="#4ade80" strokeWidth="3" strokeLinecap="round"
                strokeDasharray="94.2" strokeDashoffset={94.2 * (1 - Math.min(60, left ?? 0) / 60)} transform="rotate(-90 18 18)" />
            </svg>
            <span><b>0:{String(Math.min(59, left ?? 0)).padStart(2, "0")}</b><small>следующий проход · по {d.settings.perTick}</small></span>
          </div>
        )}
        <div className={st.chips}>
          <span className={cn(st.pill, st.pillBlue)}>курс до {board.rate}</span>
          <span className={st.pill}>{d.settings.lanes.length === 6 ? "все группы" : `${d.settings.lanes.length} групп`}</span>
          <span className={st.pill}>{d.settings.nominals.length ? `${d.settings.nominals.join("/")} R$` : "все номиналы"}</span>
          <span className={st.pill}>{d.settings.perTick} за проход</span>
          <span className={st.pill}>до ${d.settings.dailyUsd} в сутки</span>
          {d.settings.insurance && <span className={cn(st.pill, st.pillGreen)}>страховка: старше {Math.max(24, d.settings.minAgeHours)} ч</span>}
          {board.catcher && <span className={cn(st.pill, st.pillGreen)}>ловец &lt; {board.catchBelow}</span>}
        </div>
        <button type="button" className={st.ghostBtn} aria-expanded={rules} onClick={() => setRules((v) => !v)}>{rules ? "Скрыть правила" : "Правила"}</button>
      </header>
      <div className={st.searchRow} role="search">
        <label className={st.search}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
            placeholder="Найти в автовыкупе: код ВБ, ник, номинал, продавец" aria-label="Поиск по разделу «Автовыкуп»" />
          {q && <button type="button" className={st.searchClear} onClick={() => setQ("")} aria-label="Очистить поиск">✕</button>}
        </label>
        {qn && <span className={st.muted}>{found ? `${found} ${plural(found, "заказ", "заказа", "заказов")} в разделе` : "в разделе не нашлось"}{dv.feed.length ? ` · в ленте ${dv.feed.length}` : ""}</span>}
      </div>
      {rules && (
        <section className={st.card} aria-label="Правила автовыкупа">
          <RbxrubySettingsForm data={d} save={(p) => b.settings(p)} onDry={d.mode !== "dry" ? () => void b.mode("dry") : undefined} />
          <span className={st.muted}>Сохраняется сразу, действует со следующего прохода.{d.settings.by ? ` Последним менял ${d.settings.by}.` : ""}</span>
        </section>
      )}
      {d.blocked && <div role="alert" className={st.alert}>⛔ Автовыкуп стоит: {d.blocked}. {/лимит|потолок/.test(d.blocked) ? "Поднимите «Тратить в сутки до» в правилах." : "Пополните баланс RBXRUBY."}</div>}
      {d.lastError && <div className={st.err}>Последняя ошибка: {d.lastError}</div>}

      <Kpis d={d} board={board} />
      <Budget board={board} />
      <Theory d={d} />

      {/* ── ГЛАВНОЕ: выкупить сейчас ── */}
      <section className={st.card} aria-label="Выкупить сейчас">
        <div className={st.cardHead}>
          <div>
            <h2>Выкупить сейчас</h2>
            <span className={st.muted}>Кто ноет и что выгодно по курсу (≤ {board.goodRate}) прямо сейчас</span>
          </div>
          <button type="button" className={cn(st.bigBtn, arm === "fire" && st.armed)} disabled={!fireFunded.length || b.sending.size > 0}
            onClick={() => confirm("fire", () => sendIds(fireFunded))}>
            {arm === "fire" ? "Ещё раз — отправить" : fireFunded.length ? `Выкупить всё горящее · ${fireFunded.length} · ${fmtUsd(sumUsd(board, fireFunded))}` : "Горящих нет"}
          </button>
        </div>

        {board.good.count > 0 ? (
          <div className={st.opp}>
            <span className={st.oppIcon} aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l6 6 4-4 8 8" /><path d="M21 11v6h-6" /></svg>
            </span>
            <div className={st.oppMain}>
              <b>Выгодный курс: {board.good.count} {plural(board.good.count, "заказ", "заказа", "заказов")} по ≤ {goodRate}{board.good.best ? ` (лучший ${board.good.best})` : ""}</b>
              <span>экономия {fmtUsd(board.good.saved)} против курса {board.savingsBase} · один продавец ≤ {board.rate} берёт до {num(d.maxInstant)} R$</span>
              <div className={st.oppChips}>
                {board.good.ids.slice(0, 10).map((id) => {
                  const c = cardOf(board, id);
                  if (!c) return null;
                  return (
                    <span key={id} className={st.oppChip}>
                      <b className={st.code}>{c.code}</b> {num(c.amount)} R$
                      {(c.lane === "rush" || c.lane === "asks") && <em>ноет</em>}
                      <span className={st.okText}>{c.plan.kind === "ok" ? fmtUsd(c.plan.usd) : ""}</span>
                    </span>
                  );
                })}
                {board.good.count > 10 && <span className={st.muted}>ещё {board.good.count - 10}</span>}
              </div>
            </div>
            <button type="button" className={cn(st.greenBtn, arm === "good" && st.armed)} disabled={b.sending.size > 0}
              onClick={() => confirm("good", () => sendIds(board.good.ids.filter((id) => fundedOf(board, id)), goodRate))}>
              {arm === "good" ? "Ещё раз — отправить" : `Выкупить по ≤ ${goodRate} · ${fmtUsd(board.good.usd)}`}
            </button>
          </div>
        ) : (
          <div className={st.note}>По курсу ≤ {board.goodRate} сейчас ничего не уходит: {d.maxInstant ? `один продавец ≤ ${board.rate} берёт до ${num(d.maxInstant)} R$` : "продавцов нет"}.</div>
        )}
        <label className={st.catcher}>
          <input type="checkbox" checked={board.catcher} disabled={d.settings.insurance} onChange={(e) => void b.settings({ catcher: e.target.checked })} />
          <span>
            <b>Ловец курса:</b> продавец дешевле {board.catchBelow} — сразу выкупать под него всё, что потянет (сверх «за проход»), итог — в «Уведы».
            {board.caughtToday ? ` За сутки поймал ${board.caughtToday}.` : ""} {d.settings.insurance ? "Не работает, пока включена страховка." : live ? "" : "Работает, когда автовыкуп включён."}
          </span>
        </label>

        {/* Крупно — только те, кого можно выкупить через RBXRUBY (сразу или «дороже»); остальные
            ноют — свёрнутым списком: здесь их всё равно не выкупить (владелец, 29.11.2026). */}
        <div className={st.sub}>
          <h3>Ноют — можно выкупить · {hotBuy.length}</h3>
          <span className={st.muted}>«Ебут мозги» и «Спрашивают», порядок как в «Приоритете»</span>
        </div>
        {hotBuy.length === 0 && <div className={st.note}>{qn ? (view.hot.length ? "Среди найденных ноющих через RBXRUBY сейчас не выкупить никого — они ниже." : "Среди ноющих не нашлось.") : board.hot.length ? "Из тех, кто ноет, через RBXRUBY сейчас не выкупить никого — они ниже." : "Сейчас никто не торопит."}</div>}
        <div className={st.hotGrid}>
          {hotBuy.map((c) => (
            <HotCard key={c.id} c={c} ceiling={board.rate} now={now} sending={b.sending.has(c.id)} busy={b.busy}
              onBuy={(rate) => sendIds([c.id], rate)} onPin={() => void b.priority(c.id, !c.priority)} />
          ))}
        </div>
        {hotRest.length > 0 && (
          <details className={st.rest}>
            <summary>Ещё {hotRest.length} ноют — RBXRUBY сейчас не возьмёт <span className={st.muted}>{restSummary(hotRest)}</span></summary>
            {hotRest.map((c) => (
              <div key={c.id} className={st.restRow}>
                <b className={st.rowAmount}>{num(c.amount)} R$</b>
                <Link className={st.code} href={orderHref(c.code)}>{c.code}</Link>
                <span className={cn(st.lane, LANE_CLS[c.lane] ?? st.laneQueue)}>{laneLabel(c.lane)}</span>
                <span className={st.rowWho}>ждёт <b className={ageCls(c.ageH)}>{ageLabel(c.ageH)}</b>{c.rush ? ` · писал ${timesLabel(c.rush.count)}, ${agoLabel(c.rush.lastAt, now)} назад` : ""}{partsLabel(c.parts) ? ` · ${partsLabel(c.parts)}` : ""}</span>
                <span className={cn(st.rowPlan, planCls(c))} title={boardPlanText(c, board.rate)}>
                  {c.plan.kind === "busy" && <span className={st.spinner} aria-hidden="true" />} {boardPlanText(c, board.rate)}
                </span>
                {c.plan.kind !== "busy" && (
                  <button type="button" className={cn(st.starBtn, st.starSm, c.priority && st.starOn)} disabled={b.busy} onClick={() => void b.priority(c.id, !c.priority)}
                    aria-pressed={c.priority} aria-label={c.priority ? "Опустить" : "Поднять — выкупать первым"}><RaiseIcon on={c.priority} /></button>
                )}
              </div>
            ))}
          </details>
        )}
      </section>

      <div className={st.columns}>
        <Queue board={view} filter={filter} setFilter={setFilter} sel={sel} setSel={setSel} b={b} arm={arm} confirm={confirm} onSend={sendIds} />
        <div className={st.side}>
          <Active d={dv} now={now} />
          <Market d={d} board={board} onRate={(rate) => void b.settings({ maxRate: rate })} />
          <Noms board={board} />
          <Chart d={d} />
          <RateStats d={d} />
          <Sellers board={board} />
          <Feed d={dv} />
        </div>
      </div>
    </div>
  );
}

/* ── помощники ── */

/** Можно выкупить через RBXRUBY прямо сейчас: продавец есть по потолку или (дороже) выше. */
function canBuyNow(c: RbxrubyBoardCardView): boolean {
  return c.plan.kind === "ok" || (c.plan.kind === "wait" && c.plan.alt != null);
}
/** «2 у RBXRUBY · 3 руками» — сводка свёрнутого списка. */
function restSummary(rows: RbxrubyBoardCardView[]): string {
  const busy = rows.filter((c) => c.plan.kind === "busy").length;
  const manual = rows.filter((c) => c.plan.kind === "manual").length;
  const wait = rows.length - busy - manual;
  return [busy && `${busy} уже выкупаются`, manual && `${manual} руками`, wait && `${wait} ждут продавца`].filter(Boolean).join(" · ");
}

function allCards(board: RbxrubyBoardView): RbxrubyBoardCardView[] {
  return [...board.pinned, ...board.queue, ...board.waiting, ...board.manual, ...board.hot];
}
function cardOf(board: RbxrubyBoardView, id: string) {
  return allCards(board).find((c) => c.id === id) ?? null;
}
function fundedOf(board: RbxrubyBoardView, id: string): boolean {
  const c = cardOf(board, id);
  return Boolean(c && c.plan.kind === "ok" && c.plan.funded);
}
function sumUsd(board: RbxrubyBoardView, ids: string[]): number {
  return ids.reduce((s, id) => { const c = cardOf(board, id); return s + (c?.plan.kind === "ok" ? c.plan.usd : 0); }, 0);
}
function plural(n: number, one: string, few: string, many: string) {
  const m = n % 10, mm = n % 100;
  return m === 1 && mm !== 11 ? one : m >= 2 && m <= 4 && (mm < 12 || mm > 14) ? few : many;
}
function ageCls(h: number) {
  return h >= 24 ? st.ageHot : h >= 12 ? st.ageWarm : st.ageCool;
}
function planCls(c: RbxrubyBoardCardView) {
  const p = c.plan;
  return p.kind === "ok" ? (!p.funded ? st.planWarn : p.good ? st.planGood : st.planOk) : p.kind === "wait" ? st.planWarn : p.kind === "busy" ? st.planBusy : st.planBad;
}


/* ── карточка «ноют» (она же — в «Ебут мозги»/«Спрашивают» на главной, 30.11.2026) ── */

export function HotCard({ c, ceiling, now, sending, busy, onBuy, onPin, tools }: {
  c: RbxrubyBoardCardView; ceiling: number; now: number; sending: boolean; busy: boolean;
  onBuy: (rate?: number) => void; onPin: () => void;
  /** Ручные кнопки «Приоритета» под карточкой: ⧉ ID, «Опустить», «Выкуплено». */
  tools?: ReactNode;
}) {
  const p = c.plan;
  return (
    <article className={cn(st.hot, p.kind === "ok" && p.good && st.hotGood, c.lane === "rush" && st.hotRush, c.priority && st.hotPinned, canBuyNowCard(c) && !sending && RB_BUYNOW)}>
      <div className={st.hotTop}>
        <div className={st.hotTitle}>
          <span className={st.amount}>{num(c.amount)} R$</span>
          <span className={cn(st.lane, LANE_CLS[c.lane] ?? st.laneQueue)}>{laneLabel(c.lane)}</span>
          {c.priority && <span className={cn(st.lane, st.lanePinned, st.laneIcon)}><RaiseIcon size={13} on /> поднят</span>}
        </div>
        <span className={cn(st.age, ageCls(c.ageH))}>{ageLabel(c.ageH)}<small>ждёт</small></span>
      </div>
      <div className={st.muted}><Link className={st.code} href={orderHref(c.code)}>{c.code}</Link>{c.nick ? ` · @${c.nick}` : ""} · пасс {num(c.pass)}{c.part ? ` · ${c.part}` : ""}</div>
      {partsLabel(c.parts) && <div className={st.partsChip}>{partsLabel(c.parts)}</div>}
      {c.rush && (
        <div className={st.quote}>
          {c.rush.quote ? <span>«{c.rush.quote}»</span> : <span>{c.rush.via === "status" ? "жмёт «Статус»" : "пишет в поддержку"}</span>}
          <small>написал {timesLabel(c.rush.count)} · последнее {agoLabel(c.rush.lastAt, now)} назад{c.rush.tone ? ` · тон: ${c.rush.tone}` : ""}</small>
        </div>
      )}
      <div className={cn(st.plan, planCls(c))}>{boardPlanText(c, ceiling)}</div>
      <div className={st.actions}>
        {sending ? <span className={st.sending}><span className={st.spinner} aria-hidden="true" /> отправляем…</span>
          : p.kind === "ok" ? <button type="button" className={cn(p.good ? st.greenBtn : st.blueBtn, st.grow)} onClick={() => onBuy()}>Выкупить · {fmtUsd(p.usd)}</button>
          : p.kind === "wait" && p.alt ? <button type="button" className={cn(st.warnBtn, st.grow)} onClick={() => onBuy(p.alt!)}>Купить дороже: по {p.alt} · {fmtUsd(p.altUsd)}</button>
          : p.kind === "busy" ? <span className={st.sending}><span className={st.spinner} aria-hidden="true" /> {p.why}</span>
          : <Link className={cn(st.ghostBtn, st.grow)} href={orderHref(c.code)}>Открыть заказ</Link>}
        {p.kind !== "busy" && (
          <button type="button" className={cn(st.starBtn, c.priority && st.starOn)} disabled={busy} onClick={onPin}
            aria-pressed={c.priority} aria-label={c.priority ? "Опустить в общую очередь" : "Поднять — выкупать первым"} title={c.priority ? "Опустить" : "Поднять — выкупать первым"}>
            <RaiseIcon on={c.priority} />
          </button>
        )}
      </div>
      {tools && <div className={st.hotTools}>{tools}</div>}
    </article>
  );
}

/** Кнопка под карточкой «ноют» на главной. `tick` — «Выкуплено», прижата вправо. */
export function HotTool({ children, onClick, disabled, tick, label }: { children: ReactNode; onClick: () => void; disabled?: boolean; tick?: boolean; label?: string }) {
  return <button type="button" className={cn(st.hotTool, tick && st.hotToolTick)} onClick={onClick} disabled={disabled} aria-label={label} title={label}>{children}</button>;
}

/** «✓ Выкупаю … через N с · Отменить» на месте кнопок карточки. */
export function HotUndo({ text, onUndo }: { text: string; onUndo: () => void }) {
  return <span className={st.hotUndo}>{text}<button type="button" className={st.hotTool} onClick={onUndo}>Отменить</button></span>;
}

/** Сетка карточек — та же, что в «Автовыкупе». */
export const hotGridClass = st.hotGrid;
export const hotNoteClass = st.hotNote;

/* ── очередь ── */

function Queue({ board, filter, setFilter, sel, setSel, b, arm, confirm, onSend }: {
  board: RbxrubyBoardView; filter: Filter; setFilter: (f: Filter) => void;
  sel: Set<string>; setSel: (s: Set<string>) => void;
  b: ReturnType<typeof useRbxrubyBoard>; arm: string | null; confirm: (key: string, run: () => void) => void;
  onSend: (ids: string[], rate?: number) => void;
}) {
  const pass = (c: RbxrubyBoardCardView) => filter === "all" ? true
    : filter === "hot" ? c.lane === "rush" || c.lane === "asks"
    : filter === "direct" ? c.lane === "direct" : c.amount === filter;
  const pos = useMemo(() => {
    const m = new Map<string, number>();
    [...board.pinned, ...board.queue].filter((c) => c.plan.kind === "ok").forEach((c, i) => m.set(c.id, i + 1));
    return m;
  }, [board]);
  const sections: Array<{ key: string; title: string; sub: string; rows: RbxrubyBoardCardView[]; cls: string; empty: string; pinned?: boolean }> = [
    { key: "pinned", title: `Поднятые · ${board.pinned.length}`, sub: "уходят первыми, в этом порядке. «Поднять» на любом заказе — сюда, ↑↓ — порядок", rows: board.pinned, cls: st.secPinned, empty: "Пусто. Нажмите «Поднять» (↑) — заказ уйдёт первым на следующем проходе.", pinned: true },
    { key: "queue", title: `Дальше по очереди · ${board.queue.length}`, sub: "не дошло → прямые → ноют → спрашивают → остальные по возрасту", rows: board.queue.filter(pass), cls: st.secQueue, empty: "Нет заказов под этот фильтр." },
    { key: "waiting", title: `Ждут продавца · ${board.waiting.length}`, sub: `нет продавца ≤ ${board.rate}, который возьмёт пасс целиком`, rows: board.waiting.filter(pass), cls: st.secWait, empty: "Никто не ждёт." },
    { key: "manual", title: `Руками — RBXRUBY не возьмёт · ${board.manual.length}`, sub: "причина в строке", rows: board.manual.filter(pass), cls: st.secManual, empty: "Таких нет." },
  ];
  const selected = [...sel].map((id) => cardOf(board, id)).filter((c): c is RbxrubyBoardCardView => Boolean(c));
  const selOk = selected.filter((c) => c.plan.kind === "ok");
  const toggle = (id: string) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); setSel(n); };

  return (
    <section className={cn(st.card, st.main)} aria-label="Очередь автовыкупа">
      <div className={st.cardHead}>
        <div>
          <h2>Очередь автовыкупа</h2>
          <span className={st.muted}>{board.ready.count} уйдут · {num(board.ready.robux)} R$ · ≈{fmtUsd(board.ready.usd)} по ≤ {board.rate}</span>
        </div>
      </div>
      <div className={st.filters} role="group" aria-label="Фильтр очереди">
        {FILTERS.map(([k, label]) => (
          <button key={String(k)} type="button" aria-pressed={filter === k} className={cn(st.filter, filter === k && st.filterOn)} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      {sections.map((s) => (
        <div key={s.key} className={cn(st.sec, s.cls)}>
          <div className={st.secHead}><b>{s.title}</b><span className={st.muted}>{s.sub}</span></div>
          {s.rows.length === 0 && <div className={st.secEmpty}>{s.empty}</div>}
          {s.rows.map((c, i) => (
            <div key={c.id} className={cn(st.row, sel.has(c.id) && st.rowSel, c.plan.kind === "manual" && st.rowDim, canBuyNowCard(c) && !b.sending.has(c.id) && RB_BUYNOW)}>
              <input type="checkbox" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Выбрать ${c.code}`} />
              <span className={st.pos}>{pos.get(c.id) ?? "—"}</span>
              <b className={st.rowAmount}>{num(c.amount)} R$</b>
              <Link className={st.code} href={orderHref(c.code)}>{c.code}</Link>
              <span className={cn(st.lane, LANE_CLS[c.lane] ?? st.laneQueue)}>{laneLabel(c.lane)}</span>
              <span className={st.rowWho}>{c.nick ? `@${c.nick} · ` : ""}ждёт <b className={ageCls(c.ageH)}>{ageLabel(c.ageH)}</b>{c.part ? ` · ${c.part}` : ""}{partsLabel(c.parts) ? ` · ${partsLabel(c.parts)}` : ""}</span>
              <span className={cn(st.rowPlan, planCls(c))} title={boardPlanText(c, board.rate)}>{boardPlanText(c, board.rate)}</span>
              {s.pinned && (
                <span className={st.moves}>
                  <button type="button" aria-label="Выше" disabled={i === 0} onClick={() => void b.move(c.id, -1)}>↑</button>
                  <button type="button" aria-label="Ниже" disabled={i === s.rows.length - 1} onClick={() => void b.move(c.id, 1)}>↓</button>
                </span>
              )}
              {c.plan.kind !== "busy" && (
                <button type="button" className={cn(st.starBtn, st.starSm, c.priority && st.starOn)} disabled={b.busy} onClick={() => void b.priority(c.id, !c.priority)}
                  aria-pressed={c.priority} aria-label={c.priority ? "Опустить" : "Поднять — выкупать первым"}><RaiseIcon on={c.priority} /></button>
              )}
              {b.sending.has(c.id) ? <span className={st.sending}><span className={st.spinner} aria-hidden="true" /></span>
                : c.plan.kind === "ok" ? <button type="button" className={cn(st.blueBtn, st.sm)} onClick={() => onSend([c.id])}>Выкупить</button>
                : c.plan.kind === "wait" && c.plan.alt ? <button type="button" className={cn(st.warnBtn, st.sm)} onClick={() => onSend([c.id], (c.plan as { alt: number }).alt)}>по {c.plan.alt} · {fmtUsd(c.plan.altUsd)}</button>
                : null}
            </div>
          ))}
        </div>
      ))}
      {selected.length > 0 && (
        <div className={st.selBar}>
          <b>Выбрано {selected.length} · {num(selected.reduce((s, c) => s + c.amount, 0))} R$ · ≈{fmtUsd(selOk.reduce((s, c) => s + (c.plan.kind === "ok" ? c.plan.usd : 0), 0))}</b>
          <button type="button" className={st.ghostBtn} disabled={b.busy} onClick={() => { const ids = selected.filter((c) => !c.priority).map((c) => c.id); setSel(new Set()); void b.priorityMany(ids); }}>Поднять</button>
          <button type="button" className={cn(st.blueBtn, arm === "sel" && st.armed)} disabled={!selOk.length}
            onClick={() => confirm("sel", () => onSend(selOk.map((c) => c.id)))}>{arm === "sel" ? "Ещё раз — отправить" : `Выкупить ${selOk.length}`}</button>
          <button type="button" className={st.ghostBtn} aria-label="Снять выбор" onClick={() => setSel(new Set())}>✕</button>
        </div>
      )}
    </section>
  );
}

/* ── цифры и деньги ── */

function Kpis({ d, board }: { d: RbxrubyOverviewView; board: RbxrubyBoardView }) {
  const spent = Math.max(0, d.settings.dailyUsd - board.budget.dayLeft);
  const pct = d.settings.dailyUsd > 0 ? Math.min(100, Math.round((spent / d.settings.dailyUsd) * 100)) : 0;
  return (
    <section className={st.kpis} aria-label="Итоги суток">
      <div className={st.kpi}>
        <span>Выкуплено за сутки</span><b>{num(d.today.robux)} R$</b>
        <small>{d.day.completed} заказов · {d.active.length} в работе{d.day.failed ? ` · ${d.day.failed} вернулось` : ""}</small>
      </div>
      <div className={st.kpi}>
        <span>Потрачено из лимита</span><b>{fmtUsd(spent)} <i>/ ${d.settings.dailyUsd}</i></b>
        <span className={st.meter}><span style={{ width: `${pct}%` }} /></span>
      </div>
      <div className={cn(st.kpi, st.kpiGood)}>
        <span>Экономия против курса {d.today.savingsBase}</span><b>{fmtUsd(d.today.saved)}</b>
        <small>{d.week.avgRate ? `средний курс за неделю ${d.week.avgRate}` : "за сутки"}</small>
      </div>
      <div className={st.kpi}>
        <span>Баланс RBXRUBY</span><b>{fmtUsd(d.balance)}</b>
        <small>{d.total.completed ? `всего ${d.total.completed} выкупов · ${fmtUsd(d.total.usd)}` : "пока без выкупов"}</small>
      </div>
    </section>
  );
}

/** 💰 Деньги по очереди: сколько закроет баланс по приоритету, что не влезает, сколько докинуть. */
function Budget({ board }: { board: RbxrubyBoardView }) {
  const g = board.budget;
  const total = g.covers.count + g.short.length;
  if (!total) return null;
  const byDay = g.limitBy === "day";
  return (
    <section className={cn(st.budget, g.short.length ? st.budgetShort : st.budgetOk)} aria-label="Деньги по очереди">
      <div className={st.budgetMain}>
        <b>{byDay ? `Лимит на сутки: осталось ${fmtUsd(g.dayLeft)}` : `Баланс ${fmtUsd(g.balance)}`} — хватит на {g.covers.count} из {total} по порядку</b>
        <span>
          {num(g.covers.robux)} R$ · резерв {fmtUsd(g.covers.usd)} · останется {fmtUsd(g.leftover)}.
          {g.short.length ? " Дорогой пасс, на который не хватает, пропускаем — остаток уходит следующим по порядку, после пополнения он снова первый." : " Хватает на всю очередь."}
        </span>
      </div>
      {g.short.length > 0 && (
        <div className={st.budgetNeed}>
          {g.nextImportant && <span>Важный без денег: <b className={st.code}>{g.nextImportant.code}</b> {num(g.nextImportant.amount)} R$ — докинуть {fmtUsd(g.nextImportant.lack)}</span>}
          <span>Чтобы ушли все {total}: {byDay ? "поднять лимит" : "пополнить"} на {fmtUsd(g.needAll)}</span>
        </div>
      )}
    </section>
  );
}

/** 📐 Расчёт RBXRUBY: сколько заказов можно отдать и сколько денег по каждому курсу (30.11.2026). */
function Theory({ d }: { d: RbxrubyOverviewView }) {
  const t = rbxrubyTheory(d);
  if (!t) return null;
  return (
    <section className={st.card} aria-label="Расчёт RBXRUBY">
      <div className={st.cardHead}>
        <div>
          <h2>Расчёт: через RBXRUBY можно {t.count} из {t.total}</h2>
          <span className={st.muted}>{queueMoney(t.pass, t.robux)} · сколько нужно по каждому курсу · проверка очереди {hhmm(t.at)}</span>
        </div>
      </div>
      <div className={st.theoryRates}>
        {t.rates.map((r) => (
          <div key={r.rate} className={cn(st.theoryRate, r.current && st.theoryCurrent)}>
            <span className={st.muted}>по {String(r.rate).replace(".", ",")}{r.current ? " · потолок" : ""}</span>
            <b>{fmtUsd(r.usd)}</b>
            <small className={r.lack > 0 ? st.planWarn : st.planGood}>{r.lack > 0 ? `докинуть ${fmtUsd(r.lack)}` : "баланса хватает"}</small>
            <small className={st.muted}>{r.stock > 0 ? `продавцов на ${num(r.stock)} R$` : "продавцов нет"}</small>
          </div>
        ))}
      </div>
      {t.total > t.count && t.reasons.length > 0 && (
        <span className={st.muted}>Остальные {t.total - t.count} — руками: {t.reasons.map((r) => `${r.why} ${r.count}`).join(" · ")}</span>
      )}
    </section>
  );
}

/* ── правая колонка ── */

function Active({ d, now }: { d: RbxrubyOverviewView; now: number }) {
  return (
    <section className={st.card} aria-label="В работе у RBXRUBY">
      <h2>В работе · {d.active.length}</h2>
      {d.active.length === 0 && <div className={st.secEmpty}>{d.next.length ? `Следующие по очереди уйдут на ближайшем проходе.` : "Сейчас ничего не выкупается."}</div>}
      {d.active.map((a) => (
        <Link key={a.orderId} href={orderHref(a.code)} className={st.activeRow}>
          <span className={st.spinner} aria-hidden="true" />
          <b className={st.code}>{a.code}</b>
          <span>{partAmountLabel(a.amount, a.part)} · пасс {num(a.pass)}</span>
          <span className={st.muted}>ищет продавца {agoLabel(a.at, now)}</span>
          <span className={st.progress}><span /></span>
        </Link>
      ))}
    </section>
  );
}

function Market({ d, board, onRate }: { d: RbxrubyOverviewView; board: RbxrubyBoardView; onRate: (rate: number) => void }) {
  const offers = d.offers.filter((o) => o.rate <= 6);
  const need = d.waiting?.minPass ?? null;
  const top = biggestNominalFor(d.maxInstant);
  return (
    <section className={st.card} aria-label="Продавцы на RBXRUBY">
      <div className={st.cardHead}>
        <div><h2>Продавцы сейчас</h2><span className={st.muted}>{d.snapshotAt ? `снимок ${hhmm(d.snapshotAt)} · ` : ""}нажмите курс — станет потолком</span></div>
      </div>
      <div className={cn(st.verdict, need && d.maxInstant < need ? st.verdictWarn : st.verdictOk)}>
        Крупнейший продавец ≤ {board.rate} берёт {num(d.maxInstant)} R$ за раз — {top ? `проходят пассы до ${num(top)} R$` : "не проходит ни один пасс"}.
        {board.waiting.length ? ` Ждут продавца крупнее: ${board.waiting.length}.` : ""}
      </div>
      <div className={st.ticks} aria-hidden="true">
        <span className={st.tickRate}>курс</span>
        <span className={st.tickTrack}>{MARKET_TICKS.map((t) => <span key={t.n} style={{ left: `${t.at * 100}%` }}>{t.n}</span>)}</span>
      </div>
      {offers.length === 0 && <div className={st.secEmpty}>RBXRUBY сейчас не показывает продавцов.</div>}
      {offers.map((o) => {
        const within = o.rate <= board.rate + 1e-9;
        const big = biggestNominalFor(o.maxOne);
        const isCeil = Math.abs(o.rate - board.rate) < 1e-9;
        return (
          <div key={o.rate}>
            <button type="button" className={cn(st.mRow, !within && st.mOut, isCeil && st.mCeil)} onClick={() => onRate(o.rate)} aria-label={`Сделать потолком курс ${o.rate}`}>
              <span className={st.mRate}>
                <b>{o.rate}</b>
                {o.rate <= board.goodRate + 1e-9 && <small className={o.rate < board.catchBelow ? st.okText : st.muted}>{o.rate < board.catchBelow ? "ловец" : "выгодно"}</small>}
              </span>
              <span className={st.mBody}>
                <span className={st.mTrack}>
                  <span className={cn(st.mBar, !within ? st.mBarOut : o.maxOne >= 715 ? st.mBarOk : st.mBarWeak)} style={{ width: `${Math.max(2, Math.min(100, (o.maxOne / MARKET_SCALE) * 100))}%` }} />
                  {MARKET_TICKS.map((t) => <span key={t.n} className={st.mTick} style={{ left: `${t.at * 100}%` }} />)}
                </span>
                <span className={st.mMeta}>
                  <span>один берёт <b>{num(o.maxOne)}</b> · {big ? `пасс до ${num(big)} R$` : "только мелочь"}</span>
                  <span className={st.dots} title={`${o.sellers ?? "?"} продавцов`}>
                    {Array.from({ length: Math.min(12, o.sellers ?? 0) }, (_, i) => <i key={i} className={i === 0 ? st.dotBig : undefined} />)}
                    {o.sellers ?? "?"} прод. · {num(o.robux)} R$
                  </span>
                </span>
              </span>
            </button>
            {isCeil && <div className={st.ceilLine}><span />ваш потолок {board.rate} · дороже не берём<span /></div>}
          </div>
        );
      })}
      <span className={st.muted}>Полоса — сколько за раз берёт самый крупный продавец на курсе: пасс целиком уходит одному. Отметки — пассы 500/800/1000/1500 R$. Зелёная точка — крупнейший. RBXRUBY показывает продавцов только до курса из кабинета.</span>
    </section>
  );
}

function Noms({ board }: { board: RbxrubyBoardView }) {
  return (
    <section className={st.card} aria-label="Что можно купить сейчас">
      <h2>Что можно купить по ≤ {board.rate}</h2>
      <div className={st.nomHead}><span>номинал</span><span>пасс</span><span>лучший курс</span><span>цена</span><span>в очереди</span></div>
      {board.noms.map((n) => (
        <div key={n.amount} className={cn(st.nom, !n.rate && st.nomNo)}>
          <b>{num(n.amount)} R$</b>
          <span className={st.muted}>{num(n.pass)}</span>
          <span className={n.rate ? (n.rate <= board.goodRate ? st.okText : undefined) : st.warnText}>{n.rate ?? (n.alt ? `нет · есть ${n.alt}` : "нет")}</span>
          <b>{fmtUsd(n.usd)}</b>
          <span className={st.muted}>{n.queue || "—"}</span>
        </div>
      ))}
    </section>
  );
}

/** Крупнейший продавец ≤ потолка за сутки: линии пассов 500/1000/1500, точки — наши выкупы. */
function Chart({ d }: { d: RbxrubyOverviewView }) {
  const h = d.history;
  if (h.length < 2) return null;
  const W = 420, H = 130;
  const t0 = new Date(h[0].at).getTime();
  const t1 = Math.max(t0 + 1, new Date(h[h.length - 1].at).getTime());
  const top = Math.max(2400, ...h.map((p) => p.maxInstant)) * 1.08;
  const x = (at: string) => ((new Date(at).getTime() - t0) / (t1 - t0)) * W;
  const y = (v: number) => H - (v / top) * (H - 6);
  const line = h.map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)},${y(p.maxInstant).toFixed(1)}`).join(" ");
  const buys = d.feed.filter((f) => f.ok && new Date(f.at).getTime() >= t0);
  const valueAt = (at: string) => { const t = new Date(at).getTime(); const p = h.reduce((a, q) => (Math.abs(new Date(q.at).getTime() - t) < Math.abs(new Date(a.at).getTime() - t) ? q : a)); return p.maxInstant; };
  return (
    <section className={st.card} aria-label="Крупнейший продавец за сутки">
      <div className={st.cardHead}><div><h2>Крупнейший продавец за сутки</h2><span className={st.muted}>курс ≤ {d.maxRate} · точки — наши выкупы</span></div></div>
      <svg viewBox={`0 0 ${W + 34} ${H + 18}`} width="100%" role="img" aria-label="Сколько брал крупнейший продавец за сутки, с линиями пассов 500, 1000 и 1500 R$">
        {[715, 1429, 2143].filter((v) => v < top).map((v) => (
          <g key={v}>
            <line x1="0" x2={W} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,.18)" strokeDasharray="3 4" />
            <text x={W + 4} y={y(v) + 4} fill="#8a8a94" fontSize="11">{v === 715 ? 500 : v === 1429 ? 1000 : 1500}</text>
          </g>
        ))}
        <path d={`${line} L${W},${H} L0,${H} Z`} fill="rgba(74,222,128,.12)" />
        <path d={line} fill="none" stroke="#4ade80" strokeWidth="2" strokeLinejoin="round" />
        {buys.map((f) => <circle key={`${f.orderId}:${f.at}`} cx={x(f.at)} cy={y(valueAt(f.at))} r="3.5" fill="#f5f5f7" />)}
        <text x="0" y={H + 15} fill="#8a8a94" fontSize="11">{hhmm(h[0].at)}</text>
        <text x={W - 40} y={H + 15} fill="#8a8a94" fontSize="11">сейчас</text>
      </svg>
    </section>
  );
}

/** 📈 Курс ниже порога ловца (30.11.2026, владелец: «сколько раз курс был ниже 3»). */
function RateStats({ d }: { d: RbxrubyOverviewView }) {
  const r = d.rate;
  const buckets = (d.total.byRate ?? []).filter((b) => b.n > 0);
  if (!r && !buckets.length) return null;
  const since = r ? new Date(r.since).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" }) : null;
  return (
    <section className={st.card} aria-label="Статистика курса">
      <div className={st.cardHead}>
        <div><h2>Курс ниже {r?.below ?? 3}</h2><span className={st.muted}>продавец, который берёт за раз от {num(r?.minPass ?? 715)} R$ · считаем с {since ?? "—"}</span></div>
        {r?.now && <span className={cn(st.lane, st.laneDirect)}>сейчас ниже {r.below}</span>}
      </div>
      {r && (
        <div className={st.rateGrid}>
          {([["Сегодня", r.today], ["7 дней", r.week], ["Всё время", r.all]] as const).map(([label, p]) => (
            <div key={label} className={st.rateCell}>
              <span className={st.muted}>{label}</span>
              <b>{timesLabel(p.episodes)}</b>
              <small>{p.minutes ? `≈ ${minutesLabel(p.minutes)}` : "ни минуты"}{p.low != null ? ` · лучший ${p.low}` : ""}</small>
            </div>
          ))}
        </div>
      )}
      {r && r.recent.length > 0 && (
        <div className={st.rateList}>
          {r.recent.slice(0, 6).map((e) => (
            <div key={e.from} className={st.rateRow}>
              <span>{episodeLabel(e)}</span>
              <b>{e.best}</b>
              <span className={st.muted}>до {num(e.maxOne)} R$ за раз</span>
            </div>
          ))}
        </div>
      )}
      {buckets.length > 0 && (
        <div className={st.rateList}>
          <span className={st.muted}>Наши выкупы по курсу · всё время</span>
          {buckets.map((b) => (
            <div key={b.label} className={st.rateRow}>
              <span>{b.label}</span>
              <b>{b.n}</b>
              <span className={st.muted}>{num(b.robux)} R$ · {fmtUsd(b.usd)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Sellers({ board }: { board: RbxrubyBoardView }) {
  if (!board.sellers.length) return null;
  const max = Math.max(...board.sellers.map((s) => s.n));
  return (
    <section className={st.card} aria-label="Кто выкупал у нас за сутки">
      <h2>Кто выкупал у нас за сутки</h2>
      {board.sellers.map((s, i) => (
        <div key={s.name} className={st.seller}>
          <span className={st.avatar} data-i={i % 4}>{s.name.charAt(0).toUpperCase()}</span>
          <span className={st.sellerName}>{s.name}</span>
          <span className={st.sellerBar}><span data-i={i % 4} style={{ width: `${Math.round((s.n / max) * 100)}%` }} /></span>
          <span>{s.n} · {num(s.robux)} R$</span>
          <span className={st.muted}>{s.rate ?? "—"}</span>
        </div>
      ))}
      <span className={st.muted}>Аккаунты продавцов RBXRUBY: сколько наших пассов купили, на сколько R$ и средний курс.</span>
    </section>
  );
}

function Feed({ d }: { d: RbxrubyOverviewView }) {
  return (
    <section className={st.card} aria-label="Лента выкупов">
      <h2>Лента</h2>
      {d.feed.length === 0 && <div className={st.secEmpty}>Пока ничего.</div>}
      {d.feed.map((f) => (
        <Link key={`${f.orderId}:${f.at}`} href={orderHref(f.code)} className={st.feedRow}>
          <span className={cn(st.feedMark, f.ok ? st.feedOk : st.feedBad)}>{f.ok ? "✓" : "↩"}</span>
          <span className={st.feedMain}>
            <b><span className={st.code}>{f.code}</span> · {partAmountLabel(f.amount, f.part)}</b>
            <small>{f.ok && f.part && f.part.n < f.part.of ? "часть выкуплена, следующая уйдёт сама · " : ""}{f.ok ? `${fmtUsd(f.usd)}${f.rate ? ` по ${f.rate}` : ""}${f.seller ? ` · ${f.seller}` : ""}${f.nick ? ` · @${f.nick}` : ""}` : f.why ?? "вернулся"}</small>
          </span>
          <span className={st.muted}>{hhmm(f.at)}</span>
        </Link>
      ))}
    </section>
  );
}
