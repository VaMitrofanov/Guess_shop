"use client";

import { ArrowUpRight, Ticket, Wallet, ChevronRight, CircleAlert, CircleCheck, CircleX, Clock3, Link2, MessageCircle, Pin, RefreshCw, SlidersHorizontal, Snowflake, Zap } from "lucide-react";
import type { AdminOverview } from "@/types/admin-overview";
import type { FirstInLine } from "@/types/first-in-line";
import { fmtUsd, type RbxrubyOverviewView } from "@/lib/rbxruby-view";
import type { ReactNode } from "react";
import type { PendingCodeOrders } from "@/lib/code-orders-pending";
import { waitSplit } from "@/lib/order-presentation";
import { WaitRing } from "@/components/wait-ring";
import s from "./shift.module.css";
import { clientsText } from "@/lib/queue-money";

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
type Group = "pinned" | "rush" | "direct" | "codes" | "rebuy";
type Props = {
  codes?: PendingCodeOrders | null;
  openGroup: string | null;
  toggleGroup: (key: Group) => void;
  renderGroup: (key: Group) => ReactNode;
  search: (code: string) => void;
  first: FirstInLine | null;
  rbx: RbxrubyOverviewView | null;
  queue: { gross: number; clean: number; orders: number };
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

export function Shift({ first, codes, rbx, queue, balance, done, desktop, go, order, openGroup, toggleGroup, renderGroup, search }: Props) {
  const live = rbx?.configured && !rbx.envOff && rbx.mode === "on";
  const lanes = desktop?.slices.slices.BUYOUT.lanes ?? [];
  const signals = first?.replySignals;
  const channels: Record<string,string> = { tg_pa:"TG поддержки", tg_bot:"TG", vk_bot:"ВК", wb_chat:"WB" };
  const group = (key: "pinned" | "rush" | "rebuy") => {
    const rows = first?.rows.filter(row => row.reason === key) ?? [];
    const count = first ? first[key] ?? rows.length : null;
    const [Icon,,color] = reasons[key];
    return <>
      <section className={s.panel}>
        <h2><Icon color={color} size={17}/>{{ pinned:"Подняты вручную", rush:"Ебут мозги", rebuy:"Выкупить снова" }[key]}
          <span className={s.counter}>{count ?? "—"}</span>
          {!!count && <button type="button" aria-expanded={openGroup===key} onClick={()=>toggleGroup(key)}>{openGroup===key ? "Свернуть" : "Открыть"} <ChevronRight size={15}/></button>}
        </h2>
        {!count && <small>{count == null ? "Нет данных" : "Пока пусто"}</small>}
        {openGroup!==key && rows.slice(0,2).map(row => {
          const contact = row.rush;
          const line = key==="pinned" ? [row.priorityBy,row.note].filter(Boolean).join(" · ")
            : key==="rebuy" ? row.rebuyReason : contact && [contact.channels.join("/"), "×"+contact.count,contact.quote || (contact.via==="status" ? "Статус" : "Поддержка")].join(" · ");
          return <div className={s.row} key={row.id}>
            <button type="button" className={s.open} onClick={()=>order(row.wbCode,row.id,false)}>
              <WaitRing split={waitSplit({status:row.status,createdAt:row.createdAt,readyAt:row.since,pendingAt:row.since,completedAt:null})} size={44}/>
              <span><b>{row.robloxUsername || row.wbCode}</b><small title={line || row.wbCode}>{line || row.wbCode}</small></span>
              <span>{num(row.amount)} R$<small>{row.wbCode}</small></span>
            </button>
            <button type="button" aria-label={`Править заказ ${row.wbCode}`} className={s.edit} onClick={()=>order(row.wbCode,row.id,true)}><SlidersHorizontal size={17}/></button>
          </div>;
        })}
      </section>
      {renderGroup(key)}
    </>;
  };
  const direct = first?.rows.filter(row => row.reason === "direct") ?? [];
  const total = desktop?.slices.today.done ?? done;
  return <div className={desktop ? s.desk : s.mini}>
    <div className={s.dashboard}>
      <div className={s.metrics}>
        <button type="button" onClick={()=>go("BUYOUT")}>Спишется на выкуп<strong>{num(queue.gross)} R$</strong><small>{clientsText(queue.clean)}</small></button>
        <button type="button" onClick={()=>go("BUYOUT")}>Заказов<strong>{num(queue.orders)}</strong></button>
        <button type="button" onClick={()=>go("ALL")}>Выкуплено сегодня<strong>{total == null ? "—" : num(total)}</strong></button>
      </div>
      <div className={s.health}>
        <details>
          <summary>Ответы · {signals == null ? "нет данных" : "сверить "+signals.length}</summary>
          <div className={s.checks}>
            <b>Проверить за 24 часа</b>
            <p>WB — последнее сообщение покупателя. TG и ВК — передачи и пропуски ИИ. Личные ответы и доставка видны не всегда.</p>
            {signals?.map((signal,i) => {
              const ref = signal.code || signal.number;
              return <div key={i} className={s.event}>
                {channels[signal.channel] ?? signal.channel} · {{wb:"проверить чат",ignore:"пропуск",escalate:"передано"}[signal.kind]} · {new Date(signal.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})}
                {ref ? <button type="button" onClick={()=>search(ref)}>{ref} ›</button> : " · без заказа"}
              </div>;
            })}
          </div>
        </details>
        <button type="button" onClick={()=>go("AUTO")}><Zap size={15}/>Автовыкуп · {!rbx ? "—" : !rbx.configured ? "не настроен" : live ? rbx.active.length+" в работе" : rbx.mode==="dry" ? "тест" : "пауза"}</button>
      </div>
    </div>
    {group("pinned")}
    <div className={s.pair}>
      <button type="button" onClick={()=>toggleGroup("codes")} aria-expanded={openGroup==="codes"}>
        <b><Ticket size={16}/> Коды</b><strong>{codes?.toIssueTotal ?? "—"} к выдаче</strong>
        <small>{codes?.toIssue[0] ? "Первый · "+num(codes.toIssue[0].denomination)+" R$" : "Ждут оплаты · "+(codes?.awaitingPayment ?? "—")}</small>
      </button>
      <button type="button" onClick={()=>toggleGroup("direct")} aria-expanded={openGroup==="direct"}>
        <b><ArrowUpRight size={16}/> Прямые</b><strong>{first?.direct ?? "—"} к выкупу</strong>
        <small>{direct.length ? (direct.length < (first?.direct ?? 0) ? "от " : "")+num(direct.reduce((n,r)=>n+r.amount,0))+" R$ на руки" : "После оплаты"}</small>
      </button>
    </div>
    {renderGroup("codes")}{renderGroup("direct")}
    {group("rush")}
    {!!first?.rebuy && group("rebuy")}
    <details className={s.panel}><summary>Балансы и сводка · WB {balance ? num(balance.current)+" "+balance.currency : "—"}</summary>
      <div className={s.stack}>
        <BalancePanel value={balance}/>
        <button type="button" onClick={()=>go("ATTENTION")}>На разбор <ChevronRight size={15}/></button>
        {desktop && <>
          <button type="button" onClick={()=>go("ALL")}>Сегодня поступило {num(desktop.slices.today.arrived)} · выкуплено {num(desktop.slices.today.doneSum)} R$ клиентам</button>
          <section className={s.panel}><h2>Последние события</h2>
            {!desktop.feed?.length && <small>Новых событий нет</small>}
            {desktop.feed?.slice(0,4).map(f=><div key={f.id} className={s.event}><time title="МСК">{new Date(f.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})}</time>{f.orderId && f.code ? <button type="button" onClick={()=>order(f.code!,f.orderId!,false)}>{f.text}</button> : f.text}</div>)}
          </section>
          <section className={s.panel}><h2>Очередь по каналам</h2>
            {queue.orders>0 && <div className={s.bar}>{lanes.map(l=><i key={l.id} style={{flex:l.orders}}/>)}</div>}
            {lanes.map(l=><div key={l.id} className={s.lane}><i/>{{WB:"Wildberries",WB_DBS:"WB DBS",DIRECT:"Прямые"}[l.id]}<b>{num(l.orders)}</b></div>)}
          </section>
        </>}
      </div>
    </details>
  </div>;
}
