"use client";

import { cn } from "@/lib/utils";
import type { RbxrubyPlanView } from "@/lib/rbxruby-view";
import styles from "./rbxruby.module.css";

const num = (n: number) => n.toLocaleString("ru-RU");
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".0", "")}k` : String(n));

/** Полоса «Через RBXRUBY сейчас» над группами «Первым делом» (29.11.2026). */
export function RbxrubyStrip({
  plan, total, onRate, onBuy, busy,
}: {
  plan: RbxrubyPlanView | null;
  total: number;
  onRate: (rate: number) => void;
  onBuy: () => void;
  busy: boolean;
}) {
  if (!plan) return null;
  const why = Object.values(plan.rows).filter((r) => r.usd == null);
  const manual = why.filter((r) => r.why && /руками|разбивка|скрыт/.test(r.why)).length;
  const wait = why.filter((r) => r.why?.startsWith("нет продавца")).length;
  const chips = plan.rates.filter((r) => r.rate <= 4);
  return (
    <div className={styles.strip}>
      <div className={styles.stripMain}>
        <span className={styles.stripLabel}>Через RBXRUBY сейчас</span>
        <span className={styles.stripValue}>
          {plan.can.count} из {total} · {num(plan.can.robux)} R$ · ${plan.can.usd.toFixed(2)}
        </span>
        <span className={styles.stripLabel}>
          {plan.can.count === total ? "закрываются все" : [manual && `${manual} только руками`, wait && `${wait} ждут продавца ≤ ${plan.rate}`].filter(Boolean).join(" · ") || "остальные — см. причину в строке"}
        </span>
      </div>
      <div className={styles.stripRates}>
        <span className={styles.stripLabel}>Курс до</span>
        <div className={styles.chips}>
          {chips.map((r) => {
            const on = Math.abs(r.rate - plan.rate) < 0.01;
            return (
              <button key={r.rate} type="button" title={`всего ${num(r.robux)} R$, один продавец до ${num(r.maxOne)}`}
                className={cn(styles.chip, on && styles.chipOn, !on && r.maxOne < 715 && styles.chipWeak)} onClick={() => onRate(r.rate)}>
                {r.rate} <span className={styles.chipSub}>· {k(r.robux)}</span>
              </button>
            );
          })}
          {!chips.some((r) => Math.abs(r.rate - plan.rate) < 0.01) && (
            <span className={cn(styles.chip, styles.chipOn)}>{plan.rate}</span>
          )}
        </div>
      </div>
      <button type="button" className={cn(styles.btn, styles.primary, styles.stripBuy)} disabled={busy || plan.can.count === 0} onClick={onBuy}>
        {busy ? "Отправляем…" : plan.can.count ? `Выкупить ${plan.can.count} · $${plan.can.usd.toFixed(2)}` : `Нет продавца ≤ ${plan.rate}`}
      </button>
      <RbxrubyMarket plan={plan} onRate={onRate} />
    </div>
  );
}

/**
 * «Что сейчас на RBXRUBY» — столбики по курсам: длина = сколько R$ на курсе, яркость —
 * берёт ли один продавец хотя бы пасс на 715. Клик по курсу — выбрать его потолком.
 */
export function RbxrubyMarket({ plan, onRate }: { plan: RbxrubyPlanView; onRate: (rate: number) => void }) {
  const rows = plan.rates.filter((r) => r.rate <= 4.5);
  if (!rows.length) return <div className={styles.market}><span className={styles.stripLabel}>На RBXRUBY сейчас пусто</span></div>;
  const max = Math.max(...rows.map((r) => r.robux));
  return (
    <div className={styles.market} aria-label="Предложения RBXRUBY по курсам">
      <span className={styles.stripLabel}>Сейчас на RBXRUBY · клик — выбрать курс</span>
      {rows.map((r) => {
        const on = r.rate <= plan.rate + 1e-9;
        const useful = r.maxOne >= 715;
        return (
          <button key={r.rate} type="button" className={cn(styles.mRow, on && styles.mOn)} onClick={() => onRate(r.rate)}>
            <b>{r.rate}</b>
            <span className={styles.mTrack}>
              <span className={cn(styles.mBar, useful ? styles.mBarUseful : styles.mBarWeak)} style={{ width: `${Math.max(3, (r.robux / max) * 100)}%` }} />
            </span>
            <span>{num(r.robux)} R$</span>
            <span className={useful ? styles.ok : styles.dockMuted}>
              {useful ? `один берёт до ${num(r.maxOne)}` : `мелочь, до ${num(r.maxOne)}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Кнопка в строке: «RBXRUBY · $2.07» или причина, почему нельзя. */
export function RbxrubyRowAction({ row, sending, onBuy }: { row?: RbxrubyPlanView["rows"][string]; sending: boolean; onBuy: () => void }) {
  if (!row) return null;
  if (sending) return <span className={styles.rowSending}><span className={styles.spinner} aria-hidden="true" /> ищем продавца…</span>;
  if (row.usd == null) return row.why && row.why !== "не «К выкупу»" ? <span className={styles.rowWhy} title={row.why}>{row.why}</span> : null;
  // Продавец есть, а денег по порядку не хватает (30.11.2026): кнопку не показываем — отправка упрётся в баланс.
  if (row.funded === false) return <span className={styles.rowWhy} title="Пополните баланс RBXRUBY или поднимите лимит на сутки">RBXRUBY · ${row.usd.toFixed(2)} · нет денег</span>;
  return (
    <button type="button" className={styles.rowBuy} onClick={onBuy} title={`Выкупить через RBXRUBY по ${row.rate}`}>
      RBXRUBY · ${row.usd.toFixed(2)}
    </button>
  );
}

