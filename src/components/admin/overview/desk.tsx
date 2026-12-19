"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, ArrowUpRight, RefreshCw, Zap } from "lucide-react";
import type { AdminOverview } from "@/types/admin-overview";
import type { RbxrubyOverviewView } from "@/lib/rbxruby-view";
import css from "./desk.module.css";

function useOverview() {
  const [snapshot,setSnapshot] = useState<AdminOverview>();
  const [error,setError] = useState(false);
  const [refresh,setRefresh] = useState(0);
  useEffect(()=>{
    const abort = new AbortController();
    const load = async () => {
      try {
        const r = await fetch("/api/admin/overview",{cache:"no-store",signal:abort.signal});
        if(!r.ok) throw Error();
        setSnapshot(await r.json());
        setError(false);
      } catch { if(!abort.signal.aborted) setError(true); }
    };
    void load();
    const timer = window.setInterval(()=>{ if(!document.hidden) void load(); },60000);
    return ()=>{abort.abort(); window.clearInterval(timer);};
  },[refresh]);
  return {snapshot,error,retry:()=>setRefresh(n=>n+1)};
}

export function SystemPanel() {
  const {snapshot,error,retry}=useOverview();
  const h=snapshot?.health;
  return <div className={css.system}>
    <header><h1>Система</h1><button type="button" onClick={retry}><RefreshCw size={16}/> Обновить</button></header>
    {error && <p role="alert">Не удалось обновить данные</p>}
    {h && snapshot ? <>
      <div className={css.group}><h2><Activity size={18}/> Сервисы · {new Date(snapshot.now).toLocaleTimeString("ru-RU")}</h2>
        {h.heartbeats.map(x=><div key={x.service}>{x.service}<b data-ok={x.status==="HEALTHY" && x.ageSeconds<=360}>{x.status==="HEALTHY" && x.ageSeconds<=360 ? "Работает" : "Проверить"} · {x.ageSeconds} с назад</b></div>)}
        <div>Очередь платежей<b data-ok={!h.outboxDead && !h.outboxPending}>{h.outboxPending} в очереди · {h.outboxDead} ошибок</b></div>
        <div>Эквайринг<b>{h.acquiring}</b></div>
      </div>
      <div className={css.group}><h2>Запас кодов · {h.codesTotal}</h2>
        {h.codes.map(x=><div key={x.denom}>{x.denom} R$<b data-ok={!h.codesLow.some(y=>y.denom===x.denom)}>{x.count} шт.</b></div>)}
      </div>
    </> : !error && <p>Обновляем статусы…</p>}
  </div>;
}

export function OrderAside() {
  const {snapshot,error}=useOverview();
  const [auto,setAuto]=useState<RbxrubyOverviewView>();
  useEffect(()=>{
    const controller=new AbortController();
    fetch("/api/admin/rbxruby",{cache:"no-store",signal:controller.signal}).then(r=>r.ok?r.json():null).then(setAuto).catch(()=>undefined);
    return ()=>controller.abort();
  },[]);
  return <div className={css.aside}>
    <Link href="/admin/rbxruby" className={css.auto}><Zap size={18}/>Автовыкуп
      <span>{auto?.configured ? auto.active.length+" у поставщика" : "Открыть раздел"}</span><ArrowUpRight size={16}/></Link>
    <section className={css.group}><h2>Последние события</h2>
      {error && <small>Нет свежих данных</small>}
      {snapshot?.feed?.slice(0,6).map(f=><div key={f.id}><time>{new Date(f.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"})}</time>{f.text}</div>)}
      {snapshot && !snapshot.feed?.length && <small>Нет новых событий</small>}
    </section>
    <small>Выберите заказ, чтобы открыть досье. Для правки нажмите кнопку с ползунками.</small>
  </div>;
}
