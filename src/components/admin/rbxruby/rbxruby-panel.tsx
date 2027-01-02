"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { rbxrubyIdle,
  INSURANCE_HINT, LANES, LANE_LABEL, NOMINALS, RATE_PRESETS, RBXRUBY_MODE_LABEL,
  ageLabel, availableAt, fmtUsd, partAmountLabel, hhmm, marketVerdict, nextLine, secondsTo, stockSpark,
  type RbxrubyOverviewView, type RbxrubyOrderView, type RbxrubySettingsView,
} from "@/lib/rbxruby-view";
import { useRbxrubyPoll } from "@/lib/use-rbxruby-poll";
import styles from "./rbxruby.module.css";

const num = (n: number) => n.toLocaleString("ru-RU");
const API = "/api/admin/rbxruby";

async function post(body: Record<string, unknown>): Promise<{ ok: boolean; message?: string; error?: string; overview?: RbxrubyOverviewView }> {
  const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, ...data };
}

/** Число, которое плавно докручивается до нового значения. */
function useTween(value: number, ms = 700): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const v = a + (value - a) * (1 - Math.pow(1 - k, 3));
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

/** Плашка RBXRUBY: живой режим, счётчики, «в работе», лента, настройки, предложения. */
export default function RbxrubyPanel({ onToast, onChanged }: { onToast: (text: string, error?: boolean) => void; onChanged?: () => void }) {
  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  const [busy, setBusy] = useState(false);
  const [arm, setArm] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<RbxrubyOverviewView["feed"][number] | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const apply = useCallback((d: RbxrubyOverviewView) => {
    const keys = d.feed.map((f) => `${f.orderId}:${f.at}`);
    if (seen.current) {
      const added = keys.filter((k) => !seen.current!.has(k));
      if (added.length) {
        setFresh(new Set(added));
        const firstOk = d.feed.find((f) => f.ok && added.includes(`${f.orderId}:${f.at}`));
        if (firstOk) { setToast(firstOk); onChanged?.(); }
        setTimeout(() => setFresh(new Set()), 2500);
      }
    }
    seen.current = new Set(keys);
    setData(d);
  }, [onChanged]);

  const load = useCallback(() => {
    fetch(API, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => d && apply(d)).catch(() => {});
  }, [apply]);
  useRbxrubyPoll(load, 10_000, { idle: rbxrubyIdle(data) });
  useEffect(() => {
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(c);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(false), 4000);
    return () => clearTimeout(t);
  }, [arm]);

  const todayRobux = useTween(data?.today.robux ?? 0);
  const todayUsd = useTween(data?.today.usd ?? 0);
  const saved = useTween(data?.today.saved ?? 0);
  const balance = useTween(data?.balance ?? 0);

  const setMode = async (mode: "on" | "dry" | "off") => {
    // Подтверждение вторым нажатием: window.confirm в Telegram/части браузеров молча отвечает «нет».
    if (mode === "on" && !arm) { setArm(true); return; }
    setArm(false);
    setBusy(true);
    const r = await post({ action: "mode", mode });
    setBusy(false);
    if (!r.ok) return onToast(r.error ?? "не получилось", true);
    onToast(`RBXRUBY: ${RBXRUBY_MODE_LABEL[mode]}`);
    if (r.overview) apply(r.overview);
    onChanged?.();
  };

  const saveSettings = async (patch: Partial<RbxrubySettingsView>) => {
    if (!data) return;
    const next = { ...data.settings, ...patch };
    setData({ ...data, settings: next });
    const r = await post({ action: "settings", settings: next });
    if (!r.ok) return onToast(r.error ?? "настройки не сохранились", true);
    if (r.overview) apply(r.overview);
  };

  if (!data || !data.configured) return null;
  const s = data.settings;
  const live = data.mode === "on" && !data.envOff;
  const modeCls = live ? styles.modeOn : data.mode === "dry" ? styles.modeDry : styles.modeOff;
  const left = secondsTo(data.nextTickAt, now);
  const startBalance = (data.balance ?? 0) + data.today.usd;

  return (
    <section className={styles.panel} aria-label="Автовыкуп RBXRUBY">
      <div className={styles.head}>
        <div className={styles.title}>
          RBXRUBY
          {live && <span className={styles.liveDot} aria-hidden="true" />}
          <span className={cn(styles.mode, modeCls)}>{data.envOff ? "ВЫКЛ рубильником" : RBXRUBY_MODE_LABEL[data.mode]}</span>
        </div>
        <div className={styles.sub}>
          {live ? `следующий проход через ${left ?? "—"} с` : data.mode === "dry" ? "показывает, что купил бы — без денег" : "новые заказы не уходят"}
          {data.modeBy ? ` · ${data.modeBy}` : ""}
        </div>
        {!data.envOff && (
          <div className={styles.btns}>
            {data.mode !== "on" && (
              <button type="button" className={cn(styles.btn, styles.primary, arm && styles.armed)} disabled={busy} onClick={() => setMode("on")}>
                {arm ? "Нажмите ещё раз — включить" : "Включить выкуп"}
              </button>
            )}
            {data.mode !== "off" && <button type="button" className={cn(styles.btn, live && styles.danger)} disabled={busy} onClick={() => setMode("off")}>Пауза</button>}
          </div>
        )}
      </div>

      <div className={styles.stat}>
        <span className={styles.label}>Сегодня выкуплено</span>
        <span className={styles.value}>{num(Math.round(todayRobux))} R$</span>
        <span className={styles.hint}>{data.day.completed} заказов · {data.day.inFlight} в работе{data.day.failed ? ` · ${data.day.failed} вернулось` : ""}</span>
      </div>
      <div className={styles.stat}>
        <span className={styles.label}>Потрачено</span>
        <span className={styles.value}>${todayUsd.toFixed(2)}</span>
        <span className={styles.hint}>лимит ${s.dailyUsd} в сутки{data.week.avgRate ? ` · неделя ${fmtUsd(data.week.usd)}, курс ${data.week.avgRate}` : ""}{data.total.completed ? ` · всего ${data.total.completed} шт., ${fmtUsd(data.total.usd)}` : ""}</span>
      </div>
      <div className={cn(styles.stat, styles.statGood)}>
        <span className={styles.label}>Сэкономили против {data.today.savingsBase}</span>
        <span className={cn(styles.value, styles.ok)}>${saved.toFixed(2)}</span>
        <span className={styles.hint}>за сегодня</span>
      </div>
      <div className={styles.stat}>
        <span className={styles.label}>Баланс</span>
        <span className={styles.value}>${balance.toFixed(2)}</span>
        <div className={styles.meter}><div style={{ width: `${startBalance > 0 ? Math.round(((data.balance ?? 0) / startBalance) * 100) : 0}%` }} /></div>
      </div>

      {toast && (
        <div className={styles.toast} role="status">
          <span className={styles.check} aria-hidden="true">✓</span>
          <div>
            <b>Выкуплен {toast.code} · {partAmountLabel(toast.amount, toast.part)}</b>
            <div className={styles.hint}>{fmtUsd(toast.usd)}{toast.rate ? ` по ${toast.rate}` : ""}{toast.seller ? ` · ${toast.seller}` : ""} · покупатель извещён</div>
          </div>
        </div>
      )}

      <div className={styles.work}>
        <div className={styles.blockTitle}>Сейчас в работе</div>
        {data.active.length > 0 ? data.active.map((a) => (
          <Link key={a.orderId} href={`/admin/orders?q=${encodeURIComponent(a.code)}`} className={cn(styles.activeRow, styles.rowLink)}>
            <span className={styles.spinner} aria-hidden="true" />
            <b className={styles.code}>{a.code}</b>
            <span>{partAmountLabel(a.amount, a.part)} · пасс {num(a.pass)}</span>
            <span className={styles.hint}>ищет продавца с {hhmm(a.at)}</span>
            <div className={styles.progress}><div /></div>
          </Link>
        )) : (
          <div className={styles.idle}>
            {data.next.length ? `Следующие: ${data.next.map(nextLine).join(", ")}` : live ? "Подходящих заказов сейчас нет" : "Пусто"}
            {data.fit ? ` · под настройки подходят ${data.fit.fit} из ${data.fit.total}` : ""}
          </div>
        )}

        <div className={styles.blockTitle}>Лента выкупов</div>
        {data.feed.length === 0 && <div className={styles.idle}>Пока ничего</div>}
        {data.feed.map((f) => (
          <Link key={`${f.orderId}:${f.at}`} href={`/admin/orders?q=${encodeURIComponent(f.code)}`} className={cn(styles.feedRow, styles.rowLink, fresh.has(`${f.orderId}:${f.at}`) && styles.drop)}>
            <span className={styles.hint}>{hhmm(f.at)}</span>
            <b className={styles.code} title="Код ВБ – номер у RBXRUBY">{f.code}{f.ext ? ` – ${f.ext}` : ""}</b>
            <span>{partAmountLabel(f.amount, f.part)}</span>
            <span className={styles.hint}>{f.nick ? `@${f.nick} · ` : ""}{f.ok ? (f.seller ? `продавец ${f.seller}` : "") : f.why}</span>
            <b>{f.ok ? `${fmtUsd(f.usd)}${f.rate ? ` · ${f.rate}` : ""}` : ""}</b>
            <span className={cn(styles.pill, f.ok ? styles.pillOk : styles.pillBad)}>{f.ok ? "✓ выкуплен" : "вернулся"}</span>
          </Link>
        ))}
      </div>

      {data.blocked && (
        <div role="alert" className={styles.hint} style={{ color: "#ff8a80", fontWeight: 650, fontSize: 15 }}>
          ⛔ Автовыкуп стоит: {data.blocked}. {/лимит|потолок/.test(data.blocked) ? "Поднимите «Тратить в сутки до» в настройках ниже." : "Пополните баланс RBXRUBY."}
        </div>
      )}

      <details className={styles.offers}>
        <summary>
          Что выкупать · до {s.maxRate} · {s.lanes.length === LANES.length ? "все группы" : `${s.lanes.length} групп`} ·{" "}
          {s.nominals.length ? s.nominals.join("/") + " R$" : "все номиналы"} · по {s.perTick} в минуту
          {s.by ? ` · ${s.by}` : ""}
        </summary>
        <RbxrubySettingsForm data={data} save={saveSettings} onDry={data.mode !== "dry" ? () => void setMode("dry") : undefined} />
      </details>

      {data.audit && (
        <details className={styles.offers}>
          <summary>
            Очередь RBXRUBY · {data.audit.ready.count} уйдут сами · руками {data.audit.total - data.audit.ready.count} · {num(data.audit.ready.robux)} R$ · ≈{fmtUsd(data.audit.ready.usd)} по {data.audit.rate}
            {` · ${hhmm(data.audit.at)}`}
          </summary>
          <div className={styles.offersBody}>
            <table className={styles.table}>
              <thead><tr><th>#</th><th>Код</th><th>R$</th><th>Группа</th><th>Ждёт</th><th>Пасс</th><th>$ / почему нет</th></tr></thead>
              <tbody>
                {/* Сначала очередь RBXRUBY (по порядку), ниже — «руками»: их RBXRUBY не возьмёт. */}
                {[...data.audit.rows.filter((r) => r.ok), ...data.audit.rows.filter((r) => !r.ok)].map((r, i) => (
                  <tr key={r.id} className={r.ok ? undefined : styles.dim}>
                    <td>{r.ok ? i + 1 : "руками"}</td>
                    <td><Link href={`/admin/orders?q=${encodeURIComponent(r.code)}`}>{r.code}</Link></td>
                    <td>{num(r.amount)}</td>
                    <td>{LANE_LABEL[r.lane as keyof typeof LANE_LABEL] ?? r.lane}</td>
                    <td>{ageLabel(r.ageH)}</td>
                    <td>{num(r.pass)}</td>
                    <td>{r.ok ? fmtUsd(r.usd) : r.why}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className={styles.chart}>
              <div className={styles.label}>Руками — почему RBXRUBY не возьмёт</div>
              {data.audit.reasons.length === 0 && <div className={styles.hint}>Все заказы проходят.</div>}
              {data.audit.reasons.map((r) => (
                <div key={r.why} className={styles.hint}><b>{r.count}</b> · {r.why} · {num(r.robux)} R$</div>
              ))}
              <div className={styles.hint}>Без стока и настроек групп/номиналов. Порядок — как берёт автовыкуп. Проверка раз в 30 мин.</div>
            </div>
          </div>
        </details>
      )}

      <details className={styles.offers}>
        <summary>
          Продавцы · за раз до {num(data.maxInstant)} R$ · всего ≤ {data.maxRate}: {num(data.stockUsable)} R$
          {data.snapshotAt ? ` · ${hhmm(data.snapshotAt)}` : ""}
        </summary>
        <div className={styles.offersBody}>
          <div className={styles.hint} style={{ fontSize: 14, color: marketVerdict(data).ok ? undefined : "#ffb340" }}>{marketVerdict(data).text} Один пасс выкупает один продавец целиком — смотрите столбец «За раз».</div>
          <table className={styles.table}>
            <thead><tr><th>Курс $/1k</th><th>За раз (один продавец)</th><th>Всего R$</th><th>Продавцов</th><th /></tr></thead>
            <tbody>
              {data.offers.map((o) => {
                const need = data.waiting?.minPass ?? data.minUsefulPass;
                const fits = o.usable && o.maxOne >= need;
                return (
                  <tr key={o.rate} className={fits ? styles.fit : !o.usable ? styles.dim : undefined}>
                    <td>{o.rate}</td>
                    <td><b>{num(o.maxOne)}</b></td>
                    <td>{num(o.robux)}</td>
                    <td>{o.sellers ?? "—"}</td>
                    <td>{!o.usable ? `выше ${data.maxRate}` : fits ? `берёт пасс ${num(need)}` : `мало для пасса ${num(need)}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className={styles.chart}>
            <div className={styles.hint}>RBXRUBY отдаёт продавцов только до макс. курса из вашего кабинета у них. Весь рынок — поднимите там макс. курс; бот дороже нашего потолка не купит.</div>
            <div className={styles.label}>Сток ≤ {data.maxRate} за сутки (R$)</div>
            {data.history.length > 1 ? (
              <svg viewBox="0 0 320 80" width="100%" height="80" role="img" aria-label="График стока RBXRUBY за сутки">
                <path d={stockSpark(data.history, 320, 76)} fill="none" stroke="#7d9cff" strokeWidth="2" transform="translate(0,2)" />
              </svg>
            ) : <div className={styles.hint}>История копится — точка раз в 10 минут.</div>}
            <div className={styles.hint}>
              пик {num(Math.max(0, ...data.history.map((p) => p.usable)))} R$ · крупнейший продавец за сутки {num(Math.max(0, ...data.history.map((p) => p.maxInstant)))} R$
            </div>
          </div>
        </div>
      </details>
      {data.lastError && <div className={styles.err}>Последняя ошибка: {data.lastError}</div>}
    </section>
  );
}

/**
 * Правила автовыкупа — одна форма для плашки и раздела «Автовыкуп» (29.11.2026):
 * потолок курса, группы, номиналы, «за раз», лимит в сутки, возраст, ловец курса,
 * пробный прогон (бывший «Тест»: проходит очередь и пишет, что купил бы, без денег).
 */
export function RbxrubySettingsForm({ data, save, onDry }: {
  data: Pick<RbxrubyOverviewView, "settings" | "offers">;
  save: (patch: Partial<RbxrubySettingsView>) => void | Promise<void>;
  onDry?: () => void;
}) {
  const s = data.settings;
  const at = availableAt(data.offers, s.maxRate);
  return (
    <div className={styles.settings}>
      <div className={styles.setRow}>
        <span className={styles.label}>Макс. курс, $ за 1000 R$</span>
        <div className={styles.rateRow}>
          <button type="button" className={styles.btn} onClick={() => save({ maxRate: Math.round((s.maxRate - 0.1) * 10) / 10 })} aria-label="Курс меньше">−</button>
          <b className={styles.rate}>{s.maxRate.toFixed(1)}</b>
          <button type="button" className={styles.btn} onClick={() => save({ maxRate: Math.round((s.maxRate + 0.1) * 10) / 10 })} aria-label="Курс больше">+</button>
          {RATE_PRESETS.map((v) => (
            <button key={v} type="button" className={cn(styles.chip, Math.abs(v - s.maxRate) < 0.01 && styles.chipOn)} onClick={() => save({ maxRate: v })}>{v}</button>
          ))}
        </div>
        <span className={styles.hint}>
          {at.robux ? `по этому курсу сейчас ${num(at.robux)} R$, один продавец до ${num(at.maxOne)} · пасс 715 ≤ ${fmtUsd((715 / 1000) * s.maxRate)}` : "по этому курсу продавцов сейчас нет — заказы будут ждать"}
        </span>
      </div>
      <div className={styles.setRow}>
        <span className={styles.label}>Группы</span>
        <div className={styles.chips}>
          {LANES.map((l) => (
            <button key={l} type="button" className={cn(styles.chip, s.lanes.includes(l) && styles.chipOn)}
              onClick={() => save({ lanes: s.lanes.includes(l) ? s.lanes.filter((x) => x !== l) : [...s.lanes, l] })}>{LANE_LABEL[l]}</button>
          ))}
        </div>
      </div>
      <div className={styles.setRow}>
        <span className={styles.label}>Номиналы (ничего не выбрано — все)</span>
        <div className={styles.chips}>
          {NOMINALS.map((n) => (
            <button key={n} type="button" className={cn(styles.chip, s.nominals.includes(n) && styles.chipOn)}
              onClick={() => save({ nominals: s.nominals.includes(n) ? s.nominals.filter((x) => x !== n) : [...s.nominals, n] })}>{num(n)} R$</button>
          ))}
        </div>
      </div>
      <div className={styles.setGrid}>
        <label className={styles.setRow}>
          <span className={styles.label}>Заказов за раз (раз в минуту)</span>
          <input className={styles.input} type="number" min={1} max={10} value={s.perTick} onChange={(e) => save({ perTick: Number(e.target.value) })} />
        </label>
        <label className={styles.setRow}>
          <span className={styles.label}>Тратить в сутки до, $</span>
          <input className={styles.input} type="number" min={1} max={1000} value={s.dailyUsd} onChange={(e) => save({ dailyUsd: Number(e.target.value) })} />
        </label>
        <label className={styles.setRow}>
          <span className={styles.label}>Заказы старше, ч (0 — любые)</span>
          <input className={styles.input} type="number" min={0} max={168} value={s.minAgeHours} onChange={(e) => save({ minAgeHours: Number(e.target.value) })} />
        </label>
      </div>
      <label className={styles.setRow} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <input type="checkbox" checked={Boolean(s.insurance)} onChange={(e) => save({ insurance: e.target.checked })} style={{ width: 18, height: 18 }} />
        <span>{INSURANCE_HINT}</span>
      </label>
      <label className={styles.setRow} style={{ flexDirection: "row", alignItems: "center", gap: 10, opacity: s.insurance ? 0.5 : 1 }}>
        <input type="checkbox" checked={s.catcher !== false && !s.insurance} disabled={s.insurance} onChange={(e) => save({ catcher: e.target.checked })} style={{ width: 18, height: 18 }} />
        <span>Ловец курса: продавец дешевле 3 — выкупать под него сразу всё, что потянет, сверх «за раз»; итог — в «Уведы»</span>
      </label>
      {onDry && (
        <div className={styles.setRow}>
      <button type="button" className={styles.btn} style={{ alignSelf: "flex-start" }} onClick={onDry}>Пробный прогон без денег</button>
      <span className={styles.hint}>Раз в минуту проходит очередь и пишет, что купил бы, — ничего не покупает. Пока включён, автовыкуп не выкупает.</span>
        </div>
      )}
    </div>
  );
}

/** Блок RBXRUBY в досье заказа: состояние, хроника, кнопки. */
export function RbxrubyOrderBox({ orderId, orderStatus, rebuy, onToast, onChanged, onState }: {
  orderId: string; orderStatus?: string; rebuy?: boolean;
  onToast: (text: string, error?: boolean) => void; onChanged?: () => void;
  /** Состояние RBXRUBY наружу — досье прячет «Выкуплено», пока RBXRUBY выкупает. */
  onState?: (state: string | null) => void;
}) {
  const [data, setData] = useState<RbxrubyOrderView | null>(null);
  const prevState = useRef<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [arm, setArm] = useState<false | "send" | "include">(false);
  const load = useCallback(() => {
    fetch(`${API}?orderId=${encodeURIComponent(orderId)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  }, [orderId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (data?.state?.state !== "open") return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [data?.state?.state, load]);
  useEffect(() => {
    if (data?.idle || (orderStatus !== "PENDING" && orderStatus !== "IN_PROGRESS")) return;
    const t = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => clearInterval(t);
  }, [orderStatus, data?.idle, load]);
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
    // Отправка и «снова можно» — вторым нажатием: 29.11 заказ, выкупленный руками без
    // «Выкуплено», после «снова можно» ушёл в RBXRUBY повторно (DIR-7B12C5C6).
    if ((action === "send" || action === "include") && arm !== action) { setArm(action); setTimeout(() => setArm(false), 4000); return; }
    setArm(false);
    setBusy(true);
    const r = await post({ action, orderId });
    setBusy(false);
    onToast(`RBXRUBY: ${r.message ?? r.error ?? (r.ok ? "готово" : "ошибка")}`, !r.ok);
    load();
    if (r.ok) onChanged?.();
  };

  if (!data) return null;
  const st = data.state?.state;
  return (
    <div className={styles.box}>
      <div className={styles.boxHead}>
        RBXRUBY
        {st === "open" && <span className={styles.spinner} aria-hidden="true" />}
        {data.state && <span className={styles.sub}>{data.state.label}{data.state.why ? `: ${data.state.why}` : ""}</span>}
      </div>
      {data.timeline.length > 0 && (
        <div className={styles.tl}>
          {data.timeline.map((t, i) => (
            <div key={i} style={{ display: "contents" }}>
              <span className={styles.tlAt}>{new Date(t.at).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
              <span className={t.tone === "ok" ? styles.ok : t.tone === "bad" ? styles.bad : undefined}>{t.text}</span>
            </div>
          ))}
        </div>
      )}
      <div className={styles.btns}>
        {st !== "open" && st !== "done" && (
          <button type="button" className={cn(styles.btn, styles.primary, arm === "send" && styles.armed)} disabled={busy} onClick={() => act("send")}>
            {arm === "send" ? "Точно не выкуплен руками? Ещё раз — отправить" : "Отправить в RBXRUBY сейчас"}
          </button>
        )}
        {st === "open" && <button type="button" className={cn(styles.btn, styles.danger)} disabled={busy} onClick={() => act("cancel")}>Отменить у RBXRUBY</button>}
        {st !== "open" && st !== "done" && (st === "excluded"
          ? <button type="button" className={cn(styles.btn, arm === "include" && styles.armed)} disabled={busy} onClick={() => act("include")}>{arm === "include" ? "Точно не выкуплен руками? Ещё раз" : "Снова можно в RBXRUBY"}</button>
          : <button type="button" className={styles.btn} disabled={busy} onClick={() => act("exclude")}>Не отдавать в RBXRUBY</button>)}
      </div>
    </div>
  );
}
