"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Undo2, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import styles from "./overview.module.css";

/* ─────────────────────────────────────────────────────────────────────────────
   Виджеты главной (29.11.2026, мокап «НОВАЯ ГЛАВНАЯ»): Кабинет WB (раньше занимал
   пол-экрана, теперь карточка; возвраты раскрываются по клику) и кнопка RBXRUBY
   в строке прямого заказа.
   ───────────────────────────────────────────────────────────────────────── */

const num = (n: number) => n.toLocaleString("ru-RU");

interface WbSummary {
  wbBalance: { current: number; forWithdraw: number; at: string } | null;
  openClaims: { total: number; rows: { code: string; amount: number; status: string; reason: string | null; at: string }[] };
}

export function WbWidget() {
  const [d, setD] = useState<WbSummary | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => fetch("/api/twa/wb-summary", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((x) => { if (alive && x) setD(x); }).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 5 * 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  if (!d || (!d.wbBalance && d.openClaims.total === 0)) return null;
  return (
    <div className={cn(styles.widget, styles.wWb)}>
      <span className={styles.wHead}><Wallet size={15} aria-hidden="true" /> Кабинет WB</span>
      <strong className={styles.wNum}>{d.wbBalance ? num(Math.round(d.wbBalance.current)) : "—"} <small>₽</small></strong>
      <span className={styles.wSub}>
        {d.wbBalance ? `к выводу ${num(Math.round(d.wbBalance.forWithdraw))} ₽` : ""}
        {d.openClaims.total > 0 && (
          <button type="button" className={styles.wLink} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            <Undo2 size={13} aria-hidden="true" /> {d.openClaims.total} возвратов {open ? "▴" : "▾"}
          </button>
        )}
      </span>
      {open && (
        <div className={styles.wDrop}>
          {d.openClaims.rows.map((r) => (
            <Link key={r.code} href={`/admin/orders?q=${encodeURIComponent(r.code)}`} className={styles.wDropRow}>
              <code>{r.code}</code><span>{num(r.amount)} R$</span>
              <span className={styles.wSub}>{r.reason ? `«${r.reason.slice(0, 40)}»` : "без причины"}</span>
              <span className={styles.wGo}>›</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Кнопка «RBXRUBY · $X» в строке прямого заказа (виджет «Прямые»): владелец хочет
 * закрывать прямые быстрее. Строка — ссылка, поэтому клик не всплывает.
 */
export function RbxDirectAction({ orderId, code, onToast, onDone }: {
  orderId: string; code: string; onToast: (text: string, error?: boolean) => void; onDone: () => void;
}) {
  const rbx = useRbxrubyPlan([orderId], "/api/admin/rbxruby");
  const row = rbx.plan?.rows[orderId];
  if (!row) return null;
  const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
  if (rbx.sending.has(orderId)) return <span className={styles.wSub} onClick={stop}>ищем продавца…</span>;
  if (row.usd == null) return row.why && row.why !== "не «К выкупу»" ? <span className={styles.wSub} title={row.why} onClick={stop}>RBXRUBY: {row.why}</span> : null;
  return (
    <button type="button" className={styles.wRbxBtn} onClick={async (e) => {
      stop(e);
      const r = await rbx.buy([orderId]);
      if (r.error) return onToast(`RBXRUBY: ${r.error}`, true);
      onToast(r.sent ? `RBXRUBY: ${code} отправлен` : `RBXRUBY: ${r.failed[0]?.message ?? "не ушёл"}`, !r.sent);
      if (r.sent) onDone();
    }}>
      RBXRUBY · ${row.usd.toFixed(2)}{row.why ? ` · ${row.why}` : ""}
    </button>
  );
}
