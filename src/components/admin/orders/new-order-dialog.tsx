"use client";

import type { RebindUser } from "@/app/twa/_components/OrderSheet";
type Pass = {gamepassId:number; price:number; name:string};
type Consent = { force?: boolean; noClient?: boolean };
const describe = (u:RebindUser) => [u.name, u.username && "@"+u.username, u.tgId && "TG "+u.tgId, u.vkId && "ВК "+u.vkId].filter(Boolean).join(" · ");

import { useState } from "react";
import { needsSplit, needsSplitMessage, netFromPrice } from "@/lib/gamepass-plan";
import styles from "./orders.module.css";

export default function NewOrderDialog({
  onClose, onCreated, onToast, initialBuyer, initialNick,
}: {
  initialBuyer?: RebindUser; initialNick?: string;
  onClose: () => void;
  onCreated: (wbCode: string) => void;
  onToast: (text: string, error?: boolean) => void;
}) {
  const [wbCode, setWbCode] = useState("");
  const [wbOrderId, setWbOrderId] = useState("");
  const [nick, setNick] = useState(initialNick ?? "");
  const [direct,setDirect] = useState(false);
  const [buyer,setBuyer] = useState(initialBuyer);
  const [query,setQuery] = useState("");
  const [users,setUsers] = useState<RebindUser[]>([]);
  const [passes,setPasses] = useState<Pass[]>([]);
  /** Сумму прямого заказа задают выбранные пассы; больше 1500 R$ — набором. */
  const [picked,setPicked] = useState<Pass[]>([]);
  const net = picked.reduce((sum,gp)=>sum+netFromPrice(gp.price),0);
  const single = picked.length===1 && needsSplit(net) ? needsSplitMessage(net) : null;
  async function lookup(kind:"users"|"passes") {
    setSaving(true);
    try {
      const result = await fetch("/api/admin/orders",{method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(kind==="users" ? {action:"search-users",query} : {action:"manual-passes",nick})});
      const data = await result.json();
      if (!result.ok) throw new Error(data.error || "Не удалось загрузить");
      if (kind==="users") setUsers(data.users);
      else {setPasses(data.passes);setNick(data.nick);setPicked([]);}
      if (!(data.users ?? data.passes).length) onToast("Нет совпадений",true);
    } catch (e) {onToast((e as Error).message,true);}
    finally { setSaving(false); }
  }
  const [gamepass, setGamepass] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  /** Сервер просит решение человека: причина, кнопка и с чем повторить запрос. */
  const [conflict, setConflict] = useState<{ text: string; go: string; next: Consent } | null>(null);

  const code = wbCode.trim().toUpperCase();
  const canSubmit = direct ? !!buyer && picked.length>0 && !single : /^[A-Z0-9]{7}$/.test(code) || /^\d{5,}$/.test(wbOrderId.trim());

  async function submit(consent: Consent = {}) {
    if (!canSubmit || saving) return;
    if (direct && buyer && !window.confirm([
      "Оплата получена? Прямой заказ сразу попадёт в выкуп.",
      describe(buyer), nick+" · ID "+picked.map(gp=>gp.gamepassId).join(" + "),
      net+" R$ на руки · цена "+picked.map(gp=>gp.price).join(" + ")+" R$"
    ].join("\n"))) return;
    setSaving(true);
    setConflict(null);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create-manual",
          direct, clientUserId: buyer?.id,
          confirmedPassPrice: direct ? picked.reduce((sum,gp)=>sum+gp.price,0) : undefined,
          wbCode: direct ? undefined : code || undefined,
          wbOrderId: direct ? undefined : wbOrderId.trim() || undefined,
          robloxUsername: nick.trim() || undefined,
          gamepassUrl: direct ? picked.map(gp=>`https://www.roblox.com/game-pass/${gp.gamepassId}`).join(" ") : gamepass.trim() || undefined,
          note: note.trim() || undefined,
          ...consent,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 409 — заказ на этот пасс уже есть: даём осознанный выход, а не тупик.
        if (res.status === 409 && data?.existing?.wbCode) setConflict({ text: data.error, go: "Всё равно создать", next: { ...consent, force: true } });
        // Покупатель есть только в чате WB (ESVPTWB): ни Telegram, ни ВК, выбирать в поиске некого.
        else if (data?.needClient) setConflict({
          text: "Покупатель не выбран. Найдите его выше, а если у него нет ни Telegram, ни ВК — создайте заказ без него: отвечать будете в чате WB.",
          go: "Только чат WB — создать", next: { ...consent, noClient: true },
        });
        else onToast(data?.error ?? `Сервер ответил ${res.status}`, true);
        return;
      }
      onToast(`Заказ ${data?.order?.wbCode ?? code} создан`);
      onCreated(data?.order?.wbCode ?? code);
    } catch (error) {
      onToast((error as Error).message, true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.paletteBackdrop} onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className={styles.ask} style={{maxHeight:"88dvh",overflowY:"auto"}} role="dialog" aria-modal="true" aria-label="Новый заказ">
        <h3>Новый заказ</h3>
        <div className={styles.detailTabs}>
          <button disabled={saving} aria-pressed={!direct} onClick={()=>{setDirect(false);setConflict(null);}}>По коду WB</button>
          <button disabled={saving} aria-pressed={direct} onClick={()=>{setDirect(true);setConflict(null);}}>Прямой</button>
        </div>
        {direct ? <p>Только после оплаты. Сумма определяется выбранными пассами.</p> :
        <p>Номинал подставится из кода. Заморозку код тоже проверит — по замороженному заказ не создастся.</p>}

        <fieldset disabled={saving} style={{display:"grid",gap:10,minWidth:0,border:0,padding:0}} onChange={()=>setConflict(null)}>
          {buyer ? <button type="button" className={styles.btn} onClick={()=>{setBuyer(undefined);setUsers([]);setConflict(null);}}>{describe(buyer)} · Сменить</button> :
            <><input value={query} placeholder="Покупатель · @ник, имя, TG или ВК ID" aria-label="Покупатель" onChange={e=>{setQuery(e.target.value);setUsers([]);}}/>
            <button type="button" className={styles.btn} disabled={query.trim().length<2} onClick={()=>void lookup("users")}>Найти покупателя</button>
            {users.map(u=><button type="button" key={u.id} className={styles.btn} onClick={()=>{setBuyer(u);setConflict(null);}}>{describe(u)}</button>)}</>}
          {!direct && <>
          <label style={{ display: "grid", gap: 5 }}>
            <span className={styles.kvKey}>Код ВБ</span>
            <input
              autoFocus
              value={wbCode}
              onChange={event => setWbCode(event.target.value.toUpperCase())}
              placeholder="7 символов, например ZZF7T5B"
              maxLength={7}
              style={{ fontFamily: "ui-monospace, Menlo, monospace", letterSpacing: ".08em" }}
            />
          </label>
          <label style={{ display: "grid", gap: 5 }}>
            <span className={styles.kvKey}>или номер заказа WB</span>
            <input value={wbOrderId} onChange={event => setWbOrderId(event.target.value.replace(/\D/g, ""))} placeholder="5638591741" />
          </label>
          </>}
          <label style={{ display: "grid", gap: 5 }}>
            <span className={styles.kvKey}>Ник Roblox{!direct && " — необязательно"}</span>
            <input value={nick} onChange={event => {setNick(event.target.value);setPasses([]);setPicked([]);}} placeholder="Anastasia_M" />
          </label>
          {direct ? <>
            <button type="button" className={styles.btn} onClick={()=>void lookup("passes")} disabled={!nick.trim()}>Найти пассы по нику</button>
            {passes.map(gp=><button type="button" key={gp.gamepassId} aria-pressed={picked.includes(gp)} className={picked.includes(gp) ? styles.btnPrimary+" "+styles.btn : styles.btn}
              onClick={()=>{setPicked(now=>now.includes(gp) ? now.filter(one=>one!==gp) : [...now,gp]);setConflict(null);}}>{gp.name} · {gp.gamepassId} · {gp.price} R$ → {netFromPrice(gp.price)} R$</button>)}
            {picked.length>0 && <p className={styles.hint}>{single ?? `Клиенту ${net} R$${picked.length>1 ? ` · набор из ${picked.length}` : ""}`}</p>}
          </> : <label style={{ display: "grid", gap: 5 }}>
            <span className={styles.kvKey}>Ссылка на геймпасс или ID — необязательно</span>
            <input value={gamepass} onChange={event => setGamepass(event.target.value)} placeholder="roblox.com/game-pass/1907029789" />
          </label>}
          <label style={{ display: "grid", gap: 5 }}>
            <span className={styles.kvKey}>Заметка</span>
            <input value={note} onChange={event => setNote(event.target.value)} placeholder="Почему заводим руками" />
          </label>
        </fieldset>

        {conflict && (
          <p style={{ marginTop: 12, color: "#ffc0ba" }}>
            {conflict.text}
            <button type="button" className={styles.btn} style={{ marginLeft: 10 }} onClick={() => void submit(conflict.next)} disabled={saving}>
              {conflict.go}
            </button>
          </p>
        )}

        <p className={styles.hint} style={{ marginTop: 12 }}>
          Новый заказ не наследует старый пасс или оплату.
        </p>

        <div className={styles.askActions}>
          <button type="button" className={styles.btn} onClick={onClose}>Отмена</button>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void submit()} disabled={!canSubmit || saving}>
            {saving ? "Создаём…" : "Создать заказ"}
          </button>
        </div>
      </div>
    </div>
  );
}
