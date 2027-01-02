"use client";

import { SOURCE_SHORT, statusLabel } from "@/lib/order-presentation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCheck,
  ClipboardCheck,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  TriangleAlert,
  Wallet,
  X,
} from "lucide-react";
import styles from "./admin-shell.module.css";

import { BALANCE_PRESETS, fitToBalance } from "@/lib/buyout-packing";
import { cn } from "@/lib/utils";
import { spanShort } from "../../../bots/shared/span";
import { queueMoney } from "@/lib/queue-money";

/* ─────────────────────────────────────────────────────────────────────────────
   Рабочее место закупщика (docs/archive/admin-console-plan.md §7 A4).

   Границы очереди и выгрузка приходят с сервера из общего `buildTabWhere` —
   того же, что рисует ленту заказов в TWA. Копии правил здесь нет намеренно:
   «К выкупу» на двух экранах обязано значить одно и то же.

   Выкуп здесь ручной: берём выгрузку ID, покупаем сами и нажимаем
   **«Куплено»** — заказ закрывается, клиент получает уведомление. То, что
   выкупает RBXRUBY, в «К выкупу» не показываем. Покупка с аккаунта-донора
   убрана 28.12.2026: сервиса, который её проводил, больше нет.

   Чем шире TWA: заказы выбираются вручную, есть подбор «сколько влезает в
   баланс», массовое «отметить купленными», построчный результат с причиной
   отказа и остановка на ходу.
   ───────────────────────────────────────────────────────────────────────── */

const TAB_LABEL: Record<string, string> = {
  BUYOUT: "К выкупу",
  DIRECT: "Прямые",
  AVITO: "Авито",
  WB_DBS: "WB DBS",
  WORK: "В работе",
  ERROR: "Ошибки",
  ATTENTION: "Требуют внимания",
};
const TABS = ["BUYOUT", "DIRECT", "WORK", "ERROR", "ATTENTION"] as const;
type Tab = (typeof TABS)[number];

interface ExportItem {
  orderId: string;
  wbCode: string;
  gamepassId: string;
  gamepassUrl: string;
  amount: number;
  expectedPrice: number;
  status: string;
  orderSource: string;
  robloxUsername: string | null;
  waitingHours: number;
}

interface BuyoutData {
  export: {
    tab: Tab; generatedAt: string; total: number; totalRobux: number; totalGrossRobux: number;
    skippedUnpaid: number; skippedNoGamepass: number; truncated: boolean; items: ExportItem[];
    /** ✋ Не вошли: их выкупит RBXRUBY сам (30.11.2026). */
    rbxHidden?: number;
  };
  counts: Record<string, number>;
}

/** Состояние строки в текущем прогоне. */
type RowState =
  | { kind: "idle" }
  | { kind: "marking" }
  | { kind: "marked" }
  | { kind: "failed"; reason: string };

const rbx = (n: number) => n.toLocaleString("ru-RU") + " R$";

function plural(count: number, one: string, few: string, many: string) {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

const waitLabel = (hours: number) => (hours < 1 ? "меньше часа" : spanShort(hours * 3_600_000));

/** Часы ожидания, после которых заказ подсвечивается как просроченный. */
const OVERDUE_HOURS = 12;
/** Выкуп идёт только с этих вкладок: остальные — не очередь на покупку. */
const BUYABLE_TABS: readonly Tab[] = ["BUYOUT", "DIRECT", "WORK", "ATTENTION"];

export default function AdminBuyoutClient({ initialData }: { initialData: BuyoutData }) {
  const [tab, setTab] = useState<Tab>("BUYOUT");
  const [data, setData] = useState<BuyoutData | null>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Баланс выкупного аккаунта. Типовое пополнение — 2 000 R$ (см. buyout-packing). */
  const [balance, setBalance] = useState<number>(BALANCE_PRESETS[0]);
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; ok: number } | null>(null);
  const [report, setReport] = useState<{ ok: number; fail: number; stopped: boolean } | null>(null);
  const stopRef = useRef(false);
  const loadRequestRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  /* ✋/🤖 В «К выкупу» по умолчанию — только то, что RBXRUBY сам не выкупит (30.11.2026). */
  const [rbxAll, setRbxAll] = useState(false);
  const rbxAllRef = useRef(false);
  const load = useCallback(async (nextTab: Tab) => {
    const requestId = ++loadRequestRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setError(null);
    try {
      const res = await fetch(`/api/admin/buyout?tab=${nextTab}${rbxAllRef.current ? "&rbx=all" : ""}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const nextData = await res.json();
      if (requestId !== loadRequestRef.current) return;
      setData(nextData);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      if (requestId === loadRequestRef.current) setError("Не удалось загрузить очередь");
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
    }
  }, []);

  /**
   * Смена очереди. Сброс выбора живёт здесь, а не в эффекте на `tab`: галочки
   * с прошлой вкладки к новой не относятся, и это следствие действия админа, а
   * не синхронизация с внешним миром.
   */
  const changeTab = (next: Tab) => {
    if (next === tab || running || loading) return;
    setTab(next);
    setLoading(true);
    setSelected(new Set());
    setRowState({});
    setReport(null);
    // С 05.08 (b708f34) смена вкладки только ставила «загружаем…» и не грузила — кнопки
    // вкладок и «Обновить» оставались выключенными навсегда (найдено 30.11.2026).
    void load(next);
  };

  const toggleRbxAll = () => {
    if (running || loading) return;
    rbxAllRef.current = !rbxAllRef.current;
    setRbxAll(rbxAllRef.current);
    setLoading(true);
    setSelected(new Set());
    void load(tab);
  };

  const allItems = useMemo(() => data?.export.items ?? [], [data]);
  /* 🔧 «Сначала починить» (16.11.2026): живая сверка каждого пасса с Roblox —
     не та цена или снят с продажи. Такие заказы уходят из таблицы и из подбора
     под баланс наверх, с причиной и переходом в заказ: выкупать их нельзя, а
     при ручной покупке цену больше никто не проверит. */
  const [liveBad, setLiveBad] = useState<Record<string, string>>({});
  const [liveChecking, setLiveChecking] = useState(false);
  useEffect(() => {
    if (!BUYABLE_TABS.includes(tab) || allItems.length === 0) { setLiveBad({}); return; }
    let cancelled = false;
    setLiveChecking(true);
    void (async () => {
      const bad: Record<string, string> = {};
      const ids = allItems.map((i) => i.orderId);
      for (let k = 0; k < ids.length && !cancelled; k += 30) {
        try {
          const res = await fetch("/api/admin/orders", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "gp-live-check", orderIds: ids.slice(k, k + 30) }),
          });
          const body = await res.json().catch(() => null);
          for (const [id, info] of Object.entries((body?.results ?? {}) as Record<string, { isForSale?: boolean | null; priceMismatch?: boolean; livePrice?: number | null; expected?: number }>)) {
            if (info.isForSale === false) bad[id] = "пасс снят с продажи";
            else if (info.priceMismatch && info.livePrice != null) bad[id] = `пасс стоит ${info.livePrice.toLocaleString("ru-RU")}, нужен ${Number(info.expected ?? 0).toLocaleString("ru-RU")}`;
          }
        } catch { /* сверка необязательна: без неё таблица та же, что раньше */ }
      }
      if (!cancelled) { setLiveBad(bad); setLiveChecking(false); }
    })();
    return () => { cancelled = true; };
  }, [allItems, tab]);
  const items = useMemo(() => allItems.filter((i) => !liveBad[i.orderId]), [allItems, liveBad]);
  const fixItems = useMemo(() => allItems.filter((i) => liveBad[i.orderId]), [allItems, liveBad]);
  const buyable = BUYABLE_TABS.includes(tab);
  const batchOpen = buyable && (selected.size > 0 || running);

  const idList = useMemo(() => items.map((i) => i.gamepassId).join("\n"), [items]);
  const csv = useMemo(() => {
    const head = "wbCode;gamepassId;nick;amount;expectedPrice;status;source;waitingHours";
    const rows = items.map((i) => [
      i.wbCode, i.gamepassId, i.robloxUsername ?? "", i.amount, i.expectedPrice,
      i.status, i.orderSource, i.waitingHours,
    ].join(";"));
    return [head, ...rows].join("\n");
  }, [items]);

  const copy = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    } catch {
      setError("Буфер обмена недоступен — скопируй из поля ниже вручную");
    }
  };

  const downloadCsv = () => {
    // BOM: без него Excel открывает кириллицу в CSV кракозябрами.
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gamepass-${tab.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── Выбор ───────────────────────────────────────────────────────────────────

  const selectedItems = useMemo(
    () => items.filter((i) => selected.has(i.orderId)),
    [items, selected],
  );
  const selectedGross = selectedItems.reduce((s, i) => s + i.expectedPrice, 0);
  /** Копируем ВЫБРАННОЕ: закупщику нужен набор под конкретный аккаунт, а не
   *  вся очередь. ID — для скрипта, ссылки — чтобы открыть пасс руками. */
  const selectedIds = selectedItems.map((i) => i.gamepassId).join("\n");
  const selectedLinks = selectedItems.map((i) => i.gamepassUrl).join("\n");

  const toggle = (orderId: string) => {
    if (running) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId); else next.add(orderId);
      return next;
    });
  };
  /* ── Набор под баланс аккаунта ──────────────────────────────────────────
     Выкуп идёт с мелких аккаунтов под фиксированное пополнение, поэтому
     закупщику нужен не «весь список», а «что положить вот в этот аккаунт».
     Баланс вводится руками и запоминается в браузере — типовое пополнение не
     меняется от смены к смене. */
  const fit = useMemo(
    () => fitToBalance(items, Number.isFinite(balance) && balance > 0 ? balance : 0),
    [items, balance],
  );

  const pickForBalance = () => {
    if (!(balance > 0)) { setError("Укажите баланс аккаунта в робуксах"); return; }
    setSelected(new Set(fit.picked.map((i) => i.orderId)));
    try { localStorage.setItem("rb.buyout.balance", String(balance)); } catch { /* приватный режим */ }
  };

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("rb.buyout.balance"));
      if (Number.isFinite(saved) && saved > 0) setBalance(saved);
    } catch { /* приватный режим — остаёмся на значении по умолчанию */ }
  }, []);

  const selectAll = () => setSelected(new Set(items.map((i) => i.orderId)));
  const selectNone = () => setSelected(new Set());

  /**
   * «Куплено» — заказ выкуплен руками, закрываем его. Серверный `complete`
   * ставит COMPLETED, пишет снапшот себестоимости по текущему курсу и
   * **уведомляет клиента**, что робуксы выданы. Поэтому отметка по ошибке —
   * это сообщение клиенту о несделанной работе; массовая отметка спрашивает
   * подтверждение.
   */
  const markBoughtOne = async (item: ExportItem): Promise<boolean> => {
    setRowState((s) => ({ ...s, [item.orderId]: { kind: "marking" } }));
    try {
      const res = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete", orderId: item.orderId }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok) {
        setRowState((s) => ({ ...s, [item.orderId]: { kind: "marked" } }));
        return true;
      }
      const reason = String(d?.error ?? `HTTP ${res.status}`);
      setRowState((s) => ({ ...s, [item.orderId]: { kind: "failed", reason } }));
      return false;
    } catch {
      setRowState((s) => ({ ...s, [item.orderId]: { kind: "failed", reason: "ошибка сети" } }));
      return false;
    }
  };

  const markOne = async (item: ExportItem) => {
    if (running) return;
    setRunning(true);
    const closed = await markBoughtOne(item);
    setRunning(false);
    if (closed) await load(tab);
  };

  /**
   * Массовая отметка. Пауз между заказами нет — Roblox тут не участвует,
   * это только наша база и уведомления клиентам.
   */
  const markSelected = async () => {
    const queue = selectedItems;
    if (running || queue.length === 0) return;
    setConfirming(false);
    setRunning(true);
    setReport(null);
    stopRef.current = false;
    setProgress({ done: 0, total: queue.length, ok: 0 });

    let ok = 0;
    let stopped = false;
    for (let i = 0; i < queue.length; i++) {
      if (stopRef.current) { stopped = true; break; }
      if (await markBoughtOne(queue[i])) ok += 1;
      setProgress({ done: i + 1, total: queue.length, ok });
    }

    setRunning(false);
    setProgress(null);
    setReport({ ok, fail: queue.length - ok, stopped });
    setSelected(new Set());
    await load(tab);
  };

  return (
    <div className={styles.stack}>
      {error && (
        <div className={styles.noteWarn}><TriangleAlert /><div>{error}</div></div>
      )}

      {report && (
        <div className={report.fail === 0 ? styles.noteInfo : styles.noteWarn}>
          {report.fail === 0 ? <Check /> : <TriangleAlert />}
          <div>
            <b>Закрыто заказов: {report.ok}</b>
            {report.fail > 0 && <>, не вышло {report.fail}</>}. Клиентам ушло уведомление
            о выдаче робуксов.
            {report.stopped && <> Прогон остановлен досрочно — причина в строке заказа.</>}
          </div>
        </div>
      )}

      <div className={cn(styles.buyoutGrid, batchOpen && styles.buyoutGridSplit)}>
        {/* ── Очередь ── */}
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <strong>Выгрузка ID геймпассов</strong>
            <span>
              {loading ? "загружаем…" : `${data?.export.total ?? 0} шт · ${queueMoney(data?.export.totalGrossRobux ?? 0, data?.export.totalRobux ?? 0)}`}
            </span>
          </div>
          {tab === "BUYOUT" && (rbxAll || (data?.export.rbxHidden ?? 0) > 0) && (
            <div style={{ padding: "8px 19px 0", fontSize: 13.5, color: "#9a9aa2" }}>
              {rbxAll ? "Вместе с теми, кого выкупит RBXRUBY." : `🤖 Ещё ${data?.export.rbxHidden} выкупит RBXRUBY сам — здесь только руками.`}{" "}
              <button type="button" onClick={toggleRbxAll} disabled={running || loading}
                style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "#9db2ff", cursor: "pointer" }}>
                {rbxAll ? "Только руками" : "Показать всё"}
              </button>
            </div>
          )}

          <div style={{ padding: "14px 19px 0" }}>
            <div className={styles.toolbar}>
              {TABS.map((t) => (
                <button
                  key={t} type="button" disabled={running || loading}
                  className={cn(styles.chip, tab === t && styles.chipActive)}
                  onClick={() => changeTab(t)}
                >
                  {TAB_LABEL[t]}
                  {data?.counts?.[t] !== undefined && <b>{data.counts[t]}</b>}
                </button>
              ))}
            </div>

            <div className={styles.toolbar}>
              <button type="button" className={styles.ghostButton} onClick={() => copy(idList, "ids")} disabled={!items.length}>
                {copied === "ids" ? <ClipboardCheck /> : <Copy />}
                {copied === "ids" ? "Скопировано" : "ID списком"}
              </button>
              <button type="button" className={styles.ghostButton} onClick={() => copy(csv, "csv")} disabled={!items.length}>
                {copied === "csv" ? <ClipboardCheck /> : <Copy />}
                {copied === "csv" ? "Скопировано" : "CSV"}
              </button>
              <button type="button" className={styles.ghostButton} onClick={downloadCsv} disabled={!items.length}>
                <Download /> Скачать
              </button>
              <div className={styles.toolbarSpacer} />
              <button type="button" className={styles.ghostButton} onClick={() => { setLoading(true); void load(tab); }} disabled={loading || running}>
                <RefreshCw /> Обновить
              </button>
            </div>

            {buyable && items.length > 0 && (
              <>
                <div className={styles.balanceBar}>
                  <label htmlFor="account-balance">Баланс аккаунта</label>
                  <input
                    id="account-balance"
                    className={styles.balanceInput}
                    type="number" min={1} step={100} inputMode="numeric"
                    value={Number.isFinite(balance) ? balance : ""}
                    onChange={(event) => setBalance(Number(event.target.value))}
                    onKeyDown={(event) => { if (event.key === "Enter") pickForBalance(); }}
                    disabled={running}
                    aria-label="Баланс выкупного аккаунта в робуксах"
                  />
                  <span className={styles.balanceUnit}>R$</span>
                  {BALANCE_PRESETS.map((preset) => (
                    <button
                      key={preset} type="button" disabled={running}
                      className={cn(styles.chip, balance === preset && styles.chipActive)}
                      onClick={() => {
                        // 16.11.2026: пресет сразу выбирает заказы под баланс —
                        // «ввёл 2 000 → они уже отмечены», без второй кнопки.
                        setBalance(preset);
                        setSelected(new Set(fitToBalance(items, preset).picked.map((i) => i.orderId)));
                        try { localStorage.setItem("rb.buyout.balance", String(preset)); } catch { /* приватный режим */ }
                      }}
                    >{preset.toLocaleString("ru-RU")}</button>
                  ))}
                  <button type="button" className={styles.primaryButton} onClick={pickForBalance} disabled={running || !(balance > 0)}>
                    Набрать под баланс
                  </button>
                </div>

                {balance > 0 && (
                  <div className={styles.noteInfo} style={{ marginBottom: 14 }}>
                    <Wallet />
                    <div>
                      В аккаунт на <b>{rbx(balance)}</b>{" "}
                      {plural(fit.picked.length, "помещается", "помещаются", "помещаются")}{" "}
                      <b>{fit.picked.length}</b> {plural(fit.picked.length, "заказ", "заказа", "заказов")} на{" "}
                      <b>{rbx(fit.gross)}</b> — самые старые первыми; остаток <b>{rbx(fit.left)}</b>.
                      {fit.moreAccounts > 0 && (
                        <> На всю очередь нужно ещё <b>{fit.moreAccounts}</b>{" "}
                          {plural(fit.moreAccounts, "такой же", "таких же", "таких же")}.</>
                      )}
                      {fit.unfit.length > 0 && (
                        <> <b>{fit.unfit.length}</b>{" "}
                          {plural(fit.unfit.length, "не влезает", "не влезают", "не влезают")} в этот баланс вовсе
                          (нужен аккаунт крупнее):{" "}
                          {fit.unfit.slice(0, 6).map((i) => `${i.wbCode} — ${rbx(i.expectedPrice)}`).join(", ")}
                          {fit.unfit.length > 6 && ` и ещё ${fit.unfit.length - 6}`}.
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* 🔧 Сначала починить (16.11.2026): ошибки выкупа и пассы, которые
                    живая сверка с Roblox не пропустила, — отдельно, с причиной. */}
                {(fixItems.length > 0 || (tab !== "ERROR" && (data?.counts?.ERROR ?? 0) > 0)) && (
                  <div className={styles.noteInfo} style={{ marginBottom: 14, borderColor: "rgba(255,159,10,.35)", flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <TriangleAlert />
                      <b style={{ flex: 1 }}>Сначала починить · {fixItems.length + (tab !== "ERROR" ? data?.counts?.ERROR ?? 0 : 0)}</b>
                      {tab !== "ERROR" && (data?.counts?.ERROR ?? 0) > 0 && (
                        <button type="button" className={styles.ghostButton} onClick={() => changeTab("ERROR")} disabled={running}>
                          Ошибки выкупа · {data!.counts.ERROR}
                        </button>
                      )}
                    </div>
                    {fixItems.map((i) => (
                      <div key={i.orderId} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", paddingTop: 8, borderTop: "1px solid rgba(255,255,255,.08)" }}>
                        <b className={styles.nowrap}>{i.wbCode}</b>
                        <span style={{ flex: 1, minWidth: 200 }}>{i.robloxUsername ?? "ник не указан"} — <b>{liveBad[i.orderId]}</b></span>
                        <a className={styles.ghostButton} href={`/admin/orders?q=${encodeURIComponent(i.wbCode)}`}>Открыть заказ</a>
                      </div>
                    ))}
                    <span style={{ color: "var(--admin-muted)", fontSize: 13 }}>Эти заказы убраны из таблицы и подбора под баланс. В заказе — «Инструкция» или «Пассы ника», чтобы получить пасс с нужной ценой.</span>
                  </div>
                )}
                {liveChecking && <div style={{ color: "var(--admin-muted)", fontSize: 13, marginBottom: 10 }}>Сверяю пассы с Roblox…</div>}

                <div className={styles.toolbar}>
                  <button type="button" className={styles.ghostButton} onClick={selectAll} disabled={running}>Выбрать все</button>
                  <button type="button" className={styles.ghostButton} onClick={selectNone} disabled={running || selected.size === 0}>Снять выбор</button>
                  <div className={styles.toolbarSpacer} />
                  <span className={styles.balanceCount}>
                    {selected.size > 0 ? <>выбрано <b>{selected.size}</b> · <b>{rbx(selectedGross)}</b></> : "ничего не выбрано"}
                  </span>
                  <button type="button" className={styles.ghostButton} onClick={() => copy(selectedIds, "sel-ids")} disabled={!selected.size}>
                    {copied === "sel-ids" ? <ClipboardCheck /> : <Copy />}
                    {copied === "sel-ids" ? "Скопировано" : "ID выбранных"}
                  </button>
                  <button type="button" className={styles.ghostButton} onClick={() => copy(selectedLinks, "sel-links")} disabled={!selected.size}>
                    {copied === "sel-links" ? <ClipboardCheck /> : <Copy />}
                    {copied === "sel-links" ? "Скопировано" : "Ссылки на ГП"}
                  </button>
                </div>
              </>
            )}

            {data && (data.export.skippedNoGamepass > 0 || data.export.skippedUnpaid > 0 || data.export.truncated) && (
              <div className={styles.noteInfo} style={{ marginBottom: 14 }}>
                <TriangleAlert />
                <div>
                  Из очереди в выгрузку не попали:{" "}
                  {data.export.skippedNoGamepass > 0 && <><b>{data.export.skippedNoGamepass}</b> без ссылки на геймпасс</>}
                  {data.export.skippedNoGamepass > 0 && data.export.skippedUnpaid > 0 && " · "}
                  {data.export.skippedUnpaid > 0 && <><b>{data.export.skippedUnpaid}</b> неоплаченных прямых</>}
                  {data.export.truncated && <> · список обрезан на 500 позициях</>}.
                  {" "}Это не ошибка: такие заказы выключены из всех путей выкупа.
                </div>
              </div>
            )}
          </div>

          <div className={cn(styles.tableWrap, styles.responsiveTableWrap)}>
            <table className={cn(styles.table, styles.compactTable, styles.responsiveTable)}>
              <thead>
                <tr>
                  {buyable && <th style={{ width: 30 }} />}
                  <th>Код</th><th>ID геймпасса</th><th>Ник</th>
                  <th style={{ textAlign: "right" }}>Цена пасса</th>
                  <th style={{ textAlign: "right" }}>Ждёт</th>
                  {buyable && <th style={{ textAlign: "right" }}>Действия</th>}
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const state = rowState[i.orderId] ?? { kind: "idle" as const };
                  const isSelected = selected.has(i.orderId);
                  return (
                    <tr key={i.orderId} className={cn(isSelected && styles.rowSelected)}>
                      {buyable && (
                        <td data-label="Выбрать">
                          <input
                            type="checkbox" className={styles.checkbox}
                            checked={isSelected} disabled={running}
                            onChange={() => toggle(i.orderId)}
                            aria-label={`Выбрать ${i.wbCode}`}
                          />
                        </td>
                      )}
                      <td data-label="Код">
                        <span className={cn(styles.tablePrimary, styles.nowrap)}>{i.wbCode}</span>
                        <small className={styles.tableSecondary}>{SOURCE_SHORT[i.orderSource] ?? i.orderSource}{tab === "BUYOUT" ? "" : ` · ${statusLabel(i.status)}`}</small>
                      </td>
                      <td data-label="ID геймпасса">
                        <a className={cn(styles.orderLink, styles.nowrap)} href={i.gamepassUrl || `https://www.roblox.com/game-pass/${i.gamepassId}`} target="_blank" rel="noreferrer">
                          {i.gamepassId} <ExternalLink size={12} style={{ display: "inline", verticalAlign: "-1px" }} />
                        </a>
                      </td>
                      <td data-label="Ник">{i.robloxUsername ?? <span className={styles.dim}>—</span>}</td>
                      <td data-label="Цена пасса" className={styles.numeric}>
                        <span className={styles.tablePrimary}>{i.expectedPrice.toLocaleString("ru-RU")}</span>
                        <small className={styles.tableSecondary}>номинал {i.amount.toLocaleString("ru-RU")}</small>
                      </td>
                      <td data-label="Ждёт" className={cn(styles.numeric, i.waitingHours >= OVERDUE_HOURS && styles.bad)}>
                        {waitLabel(i.waitingHours)}
                      </td>
                      {buyable && (
                        <td data-label="Действия" className={styles.rowActions}>
                          {state.kind === "marking" && <span className={styles.dim}><Loader2 className={styles.spin} /> закрываем…</span>}
                          {state.kind === "marked" && <span className={styles.good}><Check /> закрыт</span>}
                          {state.kind === "failed" && <span className={styles.bad} title={state.reason}>{state.reason}</span>}
                          {state.kind === "idle" && (
                            <>
                              <button
                                type="button" className={styles.buyButton} disabled={running}
                                onClick={() => void markOne(i)}
                                title="Заказ выкуплен вручную — закрыть и уведомить клиента"
                              >
                                <Check /> Куплено
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!loading && items.length === 0 && (
                  <tr><td colSpan={buyable ? 7 : 5} className={styles.empty}>В этой очереди пусто</td></tr>
                )}
                {loading && (
                  <tr><td colSpan={buyable ? 7 : 5} className={styles.empty}>Загружаем очередь…</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {items.length > 0 && (
            <div style={{ padding: "0 19px 19px" }}>
              <div className={styles.detailRow} style={{ marginBottom: 12 }}>
                <span>Спишется с аккаунтов выкупа (сумма цен пассов)</span>
                <strong className={styles.numeric}>{rbx(data?.export.totalGrossRobux ?? 0)}</strong>
              </div>
              <textarea className={styles.copyArea} readOnly value={idList} spellCheck={false} />
              <p style={{ margin: "8px 0 0", color: "var(--admin-muted)", fontSize: 12.5, lineHeight: 1.55 }}>
                «Цена пасса» — сколько он должен стоить: <code>номинал / 0.7</code> с округлением вверх.
                Пассы с другой ценой и снятые с продажи уходят наверх, в «Сначала починить». Перед
                покупкой сверьте цену и продавца на странице пасса.
              </p>
            </div>
          )}
        </section>

        {/* ── Пачка: закрыть заказы, выкупленные вручную. Ничего не выбрано — таблица на всю ширину ── */}
        {batchOpen && (
          <div className={styles.buyoutBatch}>
            <section className={cn(styles.panel, styles.buyPanel)}>
              <div className={styles.panelHeader}>
                <strong>Выбрано: {selected.size || progress?.total}</strong>
                <span>{running ? "идёт прогон" : rbx(selectedGross)}</span>
              </div>
              <div style={{ padding: 18, display: "grid", gap: 13 }}>
                {running && progress ? (
                  <>
                    <div>
                      <div className={styles.runMeter}>
                        <i style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
                      </div>
                      <p style={{ margin: "9px 0 0", fontSize: 13.5 }}>
                        {progress.done} из {progress.total} · готово {progress.ok}
                      </p>
                    </div>
                    <button type="button" className={styles.ghostButton} onClick={() => { stopRef.current = true; }}>
                      <X /> Остановить после текущего
                    </button>
                    <p style={{ margin: 0, color: "var(--admin-muted)", fontSize: 12.5, lineHeight: 1.5 }}>
                      Не закрывай вкладку: прогон живёт здесь.
                    </p>
                  </>
                ) : confirming ? (
                  <div style={{ display: "grid", gap: 8 }}>
                    <div className={styles.noteWarn}>
                      <TriangleAlert />
                      <div>
                        Закрыть <b>{selected.size}</b> заказов как выкупленные? Каждому клиенту
                        уйдёт сообщение, что робуксы выданы. Отменить рассылку нельзя.
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="button" className={styles.buyButton} style={{ flex: 1 }} onClick={() => void markSelected()}>
                        <CheckCheck /> Да, закрываем
                      </button>
                      <button type="button" className={styles.ghostButton} onClick={() => setConfirming(false)}>Отмена</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button type="button" className={styles.buyButton} onClick={() => setConfirming(true)}>
                      <CheckCheck /> Отметить купленными ({selected.size})
                    </button>
                    <p style={{ margin: 0, color: "var(--admin-muted)", fontSize: 12.5, lineHeight: 1.5 }}>
                      Для заказов, которые уже выкуплены руками по выгрузке: закроет их и
                      уведомит клиентов.
                    </p>
                  </>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
