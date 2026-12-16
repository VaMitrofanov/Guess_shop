"use client";

import { ArrowUpRight, Layers, Wallet, ChevronRight, CircleAlert, CircleCheck, CircleX, Clock3, Link2, MessageCircle, Pin, RefreshCw, SlidersHorizontal, Snowflake, Zap } from "lucide-react";
import type { AdminOverview } from "@/types/admin-overview";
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

export type Balance = { current:number; forWithdraw:number; currency:string; at:string };
type Props = {
  first: FirstInLine | null;
  rbx: RbxrubyOverviewView | null;
  queue: { gross: number; orders: number };
  balance?: Balance | null;
  done?: number | null;
  desktop?: AdminOverview;
  go: (target: "BUYOUT" | "ATTENTION" | "ALL" | "AUTO") => void;
  order: (code: string, id: string, edit: boolean) => void;
};

function BalancePanel({ value }: { value?: Balance | null }) {
  const money = (amount:number) => num(amount)+" "+(value?.currency === "RUB" ? "₽" : value?.currency);
  return <section className={s.balance}>
    <div><Wallet size={16}/> Баланс WB {value && <time dateTime={value.at}>{new Date(value.at).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})} МСК</time>}</div>
    {value ? <div><strong>{money(value.current)}</strong><span>К выводу <b>{money(value.forWithdraw)}</b></span></div> : <small>{value === null ? "Нет данных" : "Загрузка…"}</small>}
  </section>;
}

export function Supplier({ data }: {data:RbxrubyOverviewView}) {
  return <section className={s.supplier}>
    <div><Zap size={18}/> Баланс поставщика</div><strong>{fmtUsd(data.balance)}</strong>
    <div>{data.envOff || data.mode === "off" ? "Автовыкуп на паузе" : data.mode === "dry" ? "Тестовый режим" : "Автовыкуп включён"}</div>
    <dl>{[["К выкупу",data.audit?.ready.count ?? "—"],["У поставщика",data.active.length],["Выкуплено сегодня",data.day.completed]].map(([label,n])=><div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
  </section>;
}

export function Shift({ first, rbx, queue, balance, done, desktop, go, order }: Props) {
  const live = rbx?.configured && !rbx.envOff && rbx.mode === "on";
  const total = done == null ? 0 : done + queue.orders;
  const percent = total ? Math.round(100 * (done ?? 0) / total) : 0;
  const lanes = desktop?.slices.slices.BUYOUT.lanes ?? [];
  const auto = <button type="button" className={s.auto} onClick={() => go("AUTO")}>
    <Zap size={20}/><span>Автовыкуп<small>{!rbx ? "Нет данных" : !rbx.configured ? "Не настроен" : live ? "В работе" : rbx.mode === "dry" ? "Тест" : "Пауза"}{rbx?.configured ? " · "+rbx.active.length+" у поставщика" : ""}</small></span>
    {desktop ? <b>Подробнее <ArrowUpRight size={16}/></b> : <ChevronRight size={18}/>}
  </button>;
  const focus = <section className={s.panel}>
    <h2>Требуют внимания {first && <span className={s.counter}>{first.total}</span>}<button type="button" onClick={() => go(desktop ? "ALL" : "ATTENTION")}>{desktop ? "Все заказы" : "Все"} <ChevronRight size={14}/></button></h2>
    {!first ? <small>Нет данных</small> : !first.total ? <small>Приоритетных заказов нет</small> : null}
    {first?.rows.slice(0,3).map(row => {
      const [Icon,label,color] = reasons[row.reason];
      return <div className={s.row} key={row.id}>
        <button type="button" className={s.open} onClick={() => order(row.wbCode,row.id,false)}>
          <i style={{color,background:color+"20"}}><Icon size={17}/></i>
          <span><b>{row.robloxUsername || row.wbCode}</b><small>{desktop ? (row.lane === "DIRECT" ? "Прямой" : row.lane === "WB_DBS" ? "DBS" : "WB")+" · "+row.wbCode : label}</small></span>
          {desktop && <em style={{color,background:color+"18"}}>{label}</em>}
          <span>{num(row.amount)} R$<small><SpanChip since={firstAgeBasis(row)}/></small></span>
        </button>
        <button type="button" aria-label={`Править заказ ${row.wbCode}`} className={s.edit} onClick={() => order(row.wbCode,row.id,true)}><SlidersHorizontal size={17}/></button>
      </div>;
    })}
  </section>;
  if (!desktop) return <div className={s.mini}>
    <section className={s.hero}>
      <button type="button" className={s.amount} onClick={()=>go("BUYOUT")}>
        <span>Осталось выкупить<strong>{num(queue.gross)} R$</strong><b>К выкупу <ArrowUpRight size={14}/></b></span>
        {done != null && <span className={s.ring} style={{background:`conic-gradient(#65f5c0 ${percent}%, #ffffff30 0)`}} title="Выкуплено сегодня из суммы выкупленных сегодня и текущей очереди">
          <span>{total ? percent+"%" : "—"}<small>{num(done)} из {num(total)}<br/>закрыто</small></span>
        </span>}
      </button>
      <div className={s.segments}>
        <button type="button" onClick={()=>go("BUYOUT")}><b>{num(queue.orders)}</b>К выкупу</button>
        <button type="button" onClick={()=>go("ATTENTION")}><b>{first?.total ?? "—"}</b>На разбор</button>
        <button type="button" onClick={()=>go("AUTO")}><b>{rbx?.active?.length ?? "—"}</b>Автовыкуп</button>
      </div>
    </section>
    {focus}{auto}<BalancePanel value={balance}/>
  </div>;
  return <div className={s.desk}>
    <div className={s.stats}>
      <BalancePanel value={balance}/>
      <button type="button" onClick={()=>go("ALL")}>Поступило сегодня<strong>{num(desktop.slices.today.arrived)}</strong><small>В очередь выкупа</small></button>
      <button type="button" onClick={()=>go("ALL")}>Выкуплено сегодня<strong>{num(desktop.slices.today.done)}</strong><small>{num(desktop.slices.today.doneSum)} R$ клиентам</small></button>
    </div>
    <div className={s.grid}>
      <div className={s.stack}>
        <button type="button" className={s.ready} onClick={()=>go("BUYOUT")}><Layers size={21}/><span>К выкупу · {num(queue.orders)}<small>Осталось выкупить</small></span><b>{num(queue.gross)} R$</b><ArrowUpRight size={17}/></button>
        {focus}
        <section className={s.panel}><h2>Последние события</h2>
          {!desktop.feed?.length && <small>Новых событий нет</small>}
          {desktop.feed?.slice(0,4).map(f=><div key={f.id} className={s.event}><time title="МСК">{new Date(f.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})}</time>{f.orderId && f.code ? <button type="button" onClick={()=>order(f.code!,f.orderId!,false)}>{f.text}</button> : f.text}</div>)}
        </section>
      </div>
      <div className={s.stack}>{auto}
        <section className={s.panel}><h2>Очередь по каналам</h2>
          {queue.orders>0 && <div className={s.bar}>{lanes.map(l=><i key={l.id} style={{flex:l.orders}}/>)}</div>}
          {lanes.map(l=><div key={l.id} className={s.lane}><i/>{{WB:"Wildberries",WB_DBS:"WB DBS",DIRECT:"Прямые"}[l.id]}<b>{num(l.orders)}</b></div>)}
        </section>
      </div>
    </div>
  </div>;
}
