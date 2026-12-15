"use client";

import { ArrowUpRight, CircleAlert, CircleCheck, CircleX, Clock3, Link2, MessageCircle, Pin, RefreshCw, SlidersHorizontal, Snowflake, Zap } from "lucide-react";
import type { AdminOverview, OverviewDiff } from "@/types/admin-overview";
import type { FirstInLine } from "@/types/first-in-line";
import { firstAgeBasis } from "@/lib/first-in-line-view";
import { fmtUsd, type RbxrubyOverviewView } from "@/lib/rbxruby-view";
import { SpanChip } from "@/components/wait-ring";
import s from "./shift.module.css";

const num = (v: number) => v.toLocaleString("ru-RU");
const reasons = {
  rebuy: [RefreshCw, "Перевыкуп", "#ff8595"],
  rush: [CircleAlert, "Торопит", "#ffba67"],
  asks: [MessageCircle, "Вопрос", "#83c6ff"],
  pinned: [Pin, "Поднят", "#b6a0ff"],
  direct: [ArrowUpRight, "Прямой", "#57dcad"],
} as const;

export function StatusIcon({ order }: { order: { status: string; heldAt?: unknown } }) {
  const [Icon, label, color] = order.heldAt ? [Snowflake, "Заморожен", "#83c6ff"] as const
    : order.status === "COMPLETED" ? [CircleCheck, "Выкуплен", "#57dcad"] as const
    : order.status === "REJECTED" ? [CircleX, "Отклонён", "#ff8595"] as const
    : order.status === "ERROR" ? [CircleAlert, "Ошибка", "#ff8595"] as const
    : order.status === "AWAITING_GAMEPASS" ? [Link2, "Ждём пасс", "#ffba67"] as const
    : [Clock3, "В работе", "#b6a0ff"] as const;
  return <Icon role="img" aria-label={label} size={17} color={color} style={{ display: "inline-block", verticalAlign: "middle", flexShrink: 0 }} />;
}

type Props = {
  first: FirstInLine | null;
  rbx: RbxrubyOverviewView | null;
  queue: { gross: number; orders: number };
  errors: number;
  diff?: OverviewDiff;
  desktop?: AdminOverview;
  go: (target: "BUYOUT" | "ERROR" | "AUTO") => void;
  order: (code: string, id: string, edit: boolean) => void;
};

export function Shift({ first, rbx, queue, errors, diff, desktop, go, order }: Props) {
  const audit = rbx?.configured ? rbx.audit : null;
  const ready = audit?.ready.count;
  const share = audit?.total ? Math.round(100 * audit.ready.count / audit.total) : null;
  const lanes = desktop?.slices.slices.BUYOUT.lanes ?? [];
  const auto = rbx?.configured && (
    <button type="button" className={s.auto} onClick={() => go("AUTO")}>
      <Zap size={20} /><span>Автовыкуп<small>{rbx.envOff || rbx.mode === "off" ? "Пауза" : rbx.mode === "dry" ? "Тест" : "Включён"}</small></span>
      <strong>{fmtUsd(rbx.balance)}</strong><ArrowUpRight size={18} />
    </button>
  );
  const stats = diff && <div>
    <small>С {new Date(diff.since).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" })} МСК</small>
    <div className={s.stats}>
      <div>Платежи<b>{num(diff.paymentsRubles)} ₽</b></div>
      <div>Поступило<b>{num(diff.arrived)}</b></div>
      <div>Выкуплено<b>{num(diff.done)}</b></div>
    </div>
  </div>;
  return <div className={desktop ? s.desk : s.mini}>
    {desktop && stats}
    <div className={s.grid}>
      <div className={s.stack}>
        <div className={s.hero}>
          <button type="button" className={s.amount} onClick={() => go("BUYOUT")}>
            <span>На выкуп очереди<strong>{num(queue.gross)} R$</strong><b>К выкупу <ArrowUpRight size={15} /></b></span>
            {share !== null && <span className={s.ring} style={{background: `conic-gradient(#65f5c0 ${share}%, #ffffff30 0)`}}>
              <span title={`Для автовыкупа доступно ${ready} из ${audit?.total}`}>{share}%<small>для авто</small></span>
            </span>}
          </button>
          <div className={s.segments}>
            <button type="button" onClick={() => go("BUYOUT")}><b>{num(queue.orders)}</b>В очереди</button>
            <button type="button" onClick={() => go("ERROR")}><b>{num(errors)}</b>Ошибки</button>
            <button type="button" onClick={() => go("AUTO")}><b>{ready ?? "—"}</b>Автовыкуп</button>
          </div>
        </div>
        {first && <section className={s.panel}>
          <h2>Требуют внимания <span>{first.total}</span></h2>
          {!first.total && <small>Приоритетных заказов нет</small>}
          {first.rows.slice(0, 3).map(row => {
            const [Icon, label, color] = reasons[row.reason];
            return <div className={s.row} key={row.id}>
              <button type="button" className={s.open} onClick={() => order(row.wbCode, row.id, false)}>
                <i style={{ color, background: color+"1c" }}><Icon size={18} /></i>
                <span><b>{row.robloxUsername || row.wbCode}</b><small>{label}{row.robloxUsername ? " · "+row.wbCode : ""}</small></span>
                <span>{num(row.amount)} R$<small><SpanChip since={firstAgeBasis(row)} /></small></span>
              </button>
              <button type="button" aria-label={`Править заказ ${row.wbCode}`} className={s.edit} onClick={() => order(row.wbCode, row.id, true)}><SlidersHorizontal size={17} /></button>
            </div>;
          })}
        </section>}
        {!desktop && auto}
        {!desktop && stats}
      </div>
      {desktop && <div className={s.stack}>
        {auto}
        <section className={s.panel}>
          <h2>Очередь по каналам</h2>
          {queue.orders > 0 && <div className={s.bar}>{lanes.map(l => <i key={l.id} style={{flex:l.orders}} />)}</div>}
          {lanes.map(l => <div key={l.id} className={s.lane}><i />{{ WB:"Wildberries", WB_DBS:"WB DBS", DIRECT:"Прямые" }[l.id]}<b>{num(l.orders)}</b></div>)}
        </section>
        {!!desktop.feed?.length && <section className={s.panel}><h2>Последние события</h2>
          {desktop.feed.slice(0,3).map(f => <div key={f.id} className={s.event}><time title="МСК">{new Date(f.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})}</time>{f.text}</div>)}
        </section>}
      </div>}
    </div>
  </div>;
}
