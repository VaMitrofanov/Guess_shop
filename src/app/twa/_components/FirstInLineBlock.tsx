"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { C } from "./theme";
import { haptic } from "./haptics";
import { toast } from "./Toast";
import { copyText } from "./clipboard";
import ConfirmBuyoutSheet from "./ConfirmBuyoutSheet";
import { canBuyNowRow, nagCardOf, RB_BUYNOW, rbxrubyBadge } from "@/lib/rbxruby-view";
import { useRbxrubyPlan } from "@/lib/use-rbxruby-plan";
import { useRbxrubyBoard } from "@/lib/use-rbxruby-board";
import { HotCardTwa, RbxrubyRowTwa, RbxrubyStripTwa } from "./RbxrubyTwa";
import { waitSplit, type Tone } from "@/lib/order-presentation";
import { SERVICE_HEX, TimerRing, WaitRing } from "@/components/wait-ring";
import type { FirstInLine, FirstInLineOrder } from "@/types/first-in-line";
import {
  firstCopyableIds,
  firstCopyToast,
  firstGroupTotal,
  firstMetaLine,
  firstNoteText,
  firstReadiness,
  firstRushLine,
  firstVisibleGroups,
  FIRST_GROUPS,
  FIRST_UNDO_MS,
  type FirstFilter,
  type FirstLive,
} from "@/lib/first-in-line-view";
import { SECTION_COLORS } from "@/lib/section-colors";
import { gpLiveKey } from "@/lib/gp-live-key";
import { spendText } from "@/lib/queue-money";

/* ─────────────────────────────────────────────────────────────────────────────
   ⚡ «Первым делом» в TWA — один компонент на Главную и на «Выкупы».

   Блок жил копией внутри Dashboard, и на экране «Выкупы» его не было вовсе:
   заказ, поднятый на главной, в очереди выглядел как любой другой. Теперь оба
   экрана рисуют этот компонент, а правило (группы, возраст, готовность пасса,
   что копировать) — общее с сайтом: `@/lib/first-in-line-view`.

   «Выкуплено» срабатывает только после подтверждения в шторке
   (`ConfirmBuyoutSheet`, 16.11.2026; до этого — 5 с с кнопкой «Отменить»).
   Клиенту уходит сообщение, и отменить его уже нельзя, поэтому случайное
   касание при прокрутке максимум открывает шторку.

   01.11.2026: группа «📣 Торопят» (писали в поддержку за 48 ч) и 🛑 полоса
   просьб об отмене. Счётчики в шапке — фильтры: «Все» показывает по три
   строки на группу, тап по счётчику — всю группу.
   ───────────────────────────────────────────────────────────────────────── */

const TONE: Record<Tone, string> = {
  green: C.green, yellow: C.yellow, orange: C.orange, red: C.red,
  blue: C.blue, ice: C.ice, accent: C.accent, muted: C.textTertiary, pink: C.pink, purple: C.purple,
};

const robux = (n: number) => n.toLocaleString("ru-RU");

export default function FirstInLineBlock({
  token, initial, refreshSignal, onOpenOrder, onOpenQueue, onChanged, filter: filterProp, cards = false,
}: {
  /** Открыть сразу одну группу (главная, тап по полосе раздела, 29.11.2026). */
  filter?: FirstFilter;
  /** «Ебут мозги» и «Спрашивают» карточками, как в «Автовыкупе» (главная, 30.11.2026). */
  cards?: boolean;
  token: string;
  /** Данные уже пришли с экраном (Главная). Без них блок грузит себя сам. */
  initial?: FirstInLine | null;
  /** Меняется — блок перечитывает себя (действие в ленте «Выкупов»). */
  refreshSignal?: unknown;
  onOpenOrder?: (wbCode: string) => void;
  /** «Вся очередь →». Нет обработчика — показываем просто число. */
  onOpenQueue?: () => void;
  /** Заказ закрыт из блока — экрану пора перечитать своё. */
  onChanged?: () => void;
}) {
  const [data, setData] = useState<FirstInLine | null>(initial ?? null);
  const [live, setLive] = useState<Record<string, FirstLive | null>>({});
  const [bought, setBought] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const [noteEdit, setNoteEdit] = useState<{ id: string; value: string } | null>(null);
  const [noteSaving, setNoteSaving] = useState<string | null>(null);
  const [filter, setFilter] = useState<FirstFilter>(filterProp ?? "all");
  const [seenFilter, setSeenFilter] = useState(filterProp);
  if (filterProp !== seenFilter) {
    setSeenFilter(filterProp);
    setFilter(filterProp ?? "all");
  }
  const timers = useRef(new Map<string, { timer: number; order: FirstInLineOrder }>());
  /* Зеркало правки в ref: поле сохраняется по blur, а Esc снимает правку тем же
     движением — без зеркала Esc всё равно сохранял бы набранное. */
  const noteEditRef = useRef<{ id: string; value: string } | null>(null);
  const editNote = useCallback((next: { id: string; value: string } | null) => {
    noteEditRef.current = next;
    setNoteEdit(next);
  }, []);

  // Главная присылает свежие данные живым опросом — подхватываем их.
  const [seenInitial, setSeenInitial] = useState(initial);
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    if (initial !== undefined) setData(initial ?? null);
  }

  useEffect(() => {
    if (initial !== undefined) return;
    let cancelled = false;
    fetch("/api/twa/first-in-line", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then(res => (res.ok ? res.json() : null))
      .then(body => { if (!cancelled && body) setData(body); })
      .catch(() => { /* блок необязателен: экран работает и без него */ });
    return () => { cancelled = true; };
  }, [initial, token, refreshSignal]);

  /* Готовность пассов: та же проверка, что у карточек заказов. Проверяем то,
     чего ещё не проверяли; не ответил Roblox — `null`, строка просто без флага. */
  const rows = data?.rows ?? [];
  // Ключ — строка вместе с её пассами (`gpLiveKey`): сменили пасс — спросим заново.
  const rowKey = rows.map(gpLiveKey).join(",");
  // 🤖 RBXRUBY: что можно закрыть прямо сейчас (29.11.2026).
  const rbx = useRbxrubyPlan(rows.map(row => row.id), "/api/twa/rbxruby", { Authorization: `Bearer ${token}` });
  const [rbxBusy, setRbxBusy] = useState(false);
  const buyRbx = useCallback(async (ids: string[], label: string) => {
    if (!ids.length) return;
    setRbxBusy(true);
    const r = await rbx.buy(ids);
    setRbxBusy(false);
    if (r.error) { haptic.notify("error"); toast(`RBXRUBY: ${r.error}`, "error"); return; }
    const fail = r.failed.map(f => `${f.code ?? "?"}: ${f.message}`).join("; ");
    haptic.notify(r.sent ? "success" : "error");
    toast(`RBXRUBY · ${label}: отправлено ${r.sent}${fail ? ` · не ушли — ${fail}` : ""}`, r.sent ? "success" : "error");
    if (r.sent) onChanged?.();
  }, [rbx, onChanged]);
  // Карточкам — план из раздела «Автовыкуп» (курс, «купить дороже», «у RBXRUBY»); грузим, только если они на экране.
  const board = useRbxrubyBoard({
    api: "/api/twa/rbxruby",
    ordersApi: "/api/twa/orders",
    headers: { Authorization: `Bearer ${token}` },
    onToast: (text, error) => { haptic.notify(error ? "error" : "success"); toast(text, error ? "error" : "success"); },
    pollMs: 20_000,
    enabled: cards && rows.some(row => row.reason === "rush" || row.reason === "asks"),
  });
  useEffect(() => {
    const need = rows.filter(row => row.gamepassIds.length > 0 && !(gpLiveKey(row) in live)).map(row => ({ id: row.id, key: gpLiveKey(row) }));
    if (need.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "gp-live-check", orderIds: need.map(n => n.id) }),
        });
        const body = res.ok ? await res.json().catch(() => null) : null;
        if (cancelled) return;
        setLive(prev => {
          const next = { ...prev };
          for (const n of need) next[n.key] = body?.results?.[n.id] ?? null;
          return next;
        });
      } catch {
        if (!cancelled) setLive(prev => Object.fromEntries([...Object.entries(prev), ...need.map(n => [n.key, null])]));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowKey, token]);

  const post = useCallback(async (payload: Record<string, unknown>, keepalive = false) => {
    try {
      const res = await fetch("/api/twa/orders", {
        method: "POST",
        keepalive,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      return res.ok ? { ok: true as const } : { ok: false as const, error: body?.error ?? `сервер ответил ${res.status}` };
    } catch (error) {
      return { ok: false as const, error: (error as Error).message };
    }
  }, [token]);

  const commit = useCallback(async (order: FirstInLineOrder) => {
    timers.current.delete(order.id);
    setPending(prev => { const next = { ...prev }; delete next[order.id]; return next; });
    setBusy(prev => new Set(prev).add(order.id));
    const result = await post({ action: "complete", orderId: order.id });
    setBusy(prev => { const next = new Set(prev); next.delete(order.id); return next; });
    if (!result.ok) { haptic.notify("error"); toast(`${order.wbCode}: ${result.error}`, "error"); return; }
    setBought(prev => new Set(prev).add(order.id));
    haptic.notify("success");
    toast(`✓ ${order.wbCode} выкуплен · ${robux(order.amount)} R$ клиенту`, "success");
    onChanged?.();
  }, [post, onChanged]);

  /** ✓ Подтверждение «Выкуплено» (16.11.2026): тап открывает шторку, второй — закрывает заказ. */
  const [confirmFor, setConfirmFor] = useState<FirstInLineOrder | null>(null);

  const undoComplete = useCallback((order: FirstInLineOrder) => {
    const entry = timers.current.get(order.id);
    if (entry) window.clearTimeout(entry.timer);
    timers.current.delete(order.id);
    setPending(prev => { const next = { ...prev }; delete next[order.id]; return next; });
    haptic.select();
    toast(`${order.wbCode}: выкуп отменён, клиенту ничего не ушло`);
  }, []);

  // Отсчёт на кнопке «Отменить».
  const anyPending = Object.keys(pending).length > 0;
  useEffect(() => {
    if (!anyPending) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [anyPending]);

  // Ушли с экрана во время отсчёта — засчитываем выкуп (см. шапку файла).
  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const { timer, order } of map.values()) {
        window.clearTimeout(timer);
        void post({ action: "complete", orderId: order.id }, true);
      }
      map.clear();
    };
  }, [post]);

  const copyIds = useCallback((orders: FirstInLineOrder[], label: string) => {
    const result = firstCopyableIds(orders, live);
    if (result.ids.length === 0) { haptic.notify("error"); toast(firstCopyToast(label, result), "error"); return; }
    copyText(result.ids.join("\n"));
    haptic.impact("light");
    toast(firstCopyToast(label, result), "success");
  }, [live]);

  /* Заметка правится прямо в строке. `keepTags` бережёт машинный аудит
     (`[РАЗБИВКА …]`, `[ПЕРЕВЫКУП …]`): в узкое поле он не показывается. */
  const saveNote = useCallback(async (order: FirstInLineOrder, value: string) => {
    const next = value.trim();
    editNote(null);
    if (next === (order.note ?? "")) return;
    setNoteSaving(order.id);
    const result = await post({ action: "set-note", orderId: order.id, note: next, keepTags: true });
    setNoteSaving(null);
    if (!result.ok) { haptic.notify("error"); toast(`${order.wbCode}: ${result.error}`, "error"); return; }
    setData(prev => (prev ? { ...prev, rows: prev.rows.map(row => (row.id === order.id ? { ...row, note: next || null } : row)) } : prev));
    haptic.notify("success");
    toast(next ? `✎ ${order.wbCode}: заметка сохранена` : `✎ ${order.wbCode}: заметка снята`, "success");
  }, [post, editNote]);

  /* «Опустить»: заказ уходит из «Ебут мозги» в общую очередь, пока не напишет снова. */
  const dismissNag = async (order: FirstInLineOrder) => {
    haptic.select();
    const result = await post({ action: "nag-dismiss", orderId: order.id });
    if (!result.ok) { haptic.notify("error"); toast(`${order.wbCode}: ${result.error}`, "error"); return; }
    setData(prev => (prev ? { ...prev, rows: prev.rows.filter(row => row.id !== order.id), total: Math.max(0, prev.total - 1) } : prev));
    toast(`${order.wbCode}: опущен в общую очередь`, "success");
  };

  if (!data) return null;
  const visible = rows.filter(row => !bought.has(row.id));
  if (visible.length === 0) return null;

  // Грязные — на ВСЕ такие заказы (строк может быть меньше), минус выкупленные.
  const gross = rows.reduce((sum, row) => (bought.has(row.id) ? sum - row.gross : sum), data.gross);
  // Фильтр на опустевшую группу (всё выкупили) — обратно на «Все».
  const groups = firstVisibleGroups(visible, filter, data);
  const shownRows = groups.flatMap(entry => entry.rows);
  const allIds = firstCopyableIds(filter === "all" ? visible : shownRows, live).ids.length;
  const stops = data.stops ?? [];
  const pick = (next: FirstFilter) => { haptic.select(); setFilter(prev => (prev === next ? "all" : next)); };

  return (
    <section className="twa-first">
      <div className="twa-first-head">
        <span>Приоритет</span>
        <em>{spendText(gross)}</em>
        <button
          type="button"
          className="twa-first-copy-all twa-press-sm"
          onClick={() => copyIds(filter === "all" ? visible : shownRows, "приоритет")}
          disabled={allIds === 0}
          aria-label="Скопировать ID геймпассов всей пачки"
        >
          <Copy size={13} />ID · {allIds}
        </button>
      </div>
      <div className="twa-first-counts" role="tablist" aria-label="Фильтр «Приоритет»">
        <button type="button" role="tab" aria-selected={filter === "all"}
          className={`twa-first-cnt twa-press-sm${filter === "all" ? " is-on" : ""}`} onClick={() => pick("all")}>
          Все {data.total}
        </button>
        {FIRST_GROUPS.map(group => {
          const n = firstGroupTotal(data, group.id);
          return (
            <button key={group.id} type="button" role="tab" aria-selected={filter === group.id}
              aria-label={`${group.title}: ${n}`} disabled={n === 0}
              className={`twa-first-cnt twa-press-sm${n === 0 ? " is-off" : ""}${filter === group.id ? " is-on" : ""}`}
              style={n ? { color: SECTION_COLORS[group.id].accent, background: `${SECTION_COLORS[group.id].accent}${filter === group.id ? "3d" : "24"}` } : undefined}
              onClick={() => pick(group.id)}>
              {group.icon} {n}
            </button>
          );
        })}
      </div>

      <RbxrubyStripTwa
        plan={rbx.plan}
        total={visible.length}
        busy={rbxBusy}
        onRate={rate => void rbx.setRate(rate)}
        onBuy={() => void buyRbx(rbx.buyable(visible.map(row => row.id)), "приоритет")}
      />

      {stops.length > 0 && filter === "all" && (
        <div className="twa-first-stop" role="note">
          <div className="twa-first-stop-h">
            🛑 Просят отмену — не выкупать
            <b>{data.stopTotal ?? stops.length}</b>
          </div>
          {stops.map(stop => (
            <button key={stop.id} type="button" className="twa-first-stop-row twa-press-sm"
              onClick={() => { haptic.select(); onOpenOrder?.(stop.wbCode); }}>
              <strong>{stop.wbCode}</strong>
              <span>{stop.quote ? `«${stop.quote}»` : "просит вернуть деньги"}</span>
              <em>❄ {robux(stop.amount)}</em>
            </button>
          ))}
          <small>Заморожены автоматически. Решить: отменить заказ или разморозить в карточке.</small>
        </div>
      )}

      {groups.map(({ group, rows: groupRows, hidden }) => (
        <div key={group.id} className={`twa-first-group is-${group.id}`}>
          <div className="twa-first-gh" style={{ color: SECTION_COLORS[group.id].accent }}>
            <span>{group.icon} {group.title}</span>
            <b>{firstGroupTotal(data, group.id) || groupRows.length}</b>
            <small>{group.hint}</small>
            {groups.length > 1 && (
              <button type="button" className="twa-first-gh-copy twa-press-sm" onClick={() => copyIds(groupRows, group.title.toLowerCase())}
                aria-label={`Скопировать ID группы «${group.title}»`}>
                <Copy size={12} />ID
              </button>
            )}
            {(() => {
              const ids = rbx.buyable(groupRows.map(row => row.id));
              return ids.length > 1 ? (
                <button type="button" className="twa-first-gh-copy twa-press-sm" disabled={rbxBusy}
                  style={{ color: C.blue }} onClick={() => void buyRbx(ids, group.title.toLowerCase())}>
                  RBXRUBY · {ids.length} · ${rbx.sum(ids).toFixed(2)}
                </button>
              ) : null;
            })()}
          </div>
          {cards && (group.id === "rush" || group.id === "asks") ? groupRows.map(order => {
            const c = nagCardOf(order, board.data?.board, now);
            return (
              <HotCardTwa
                key={order.id}
                c={c}
                ceiling={board.data?.board?.rate ?? rbx.plan?.rate ?? 0}
                now={now}
                sending={board.sending.has(order.id) || rbx.sending.has(order.id)}
                onBuy={rate => { haptic.impact("medium"); void board.send([order.id], rate).then(() => onChanged?.()); }}
                onPin={() => { haptic.select(); void board.priority(order.id, !c.priority).then(() => onChanged?.()); }}
                tools={(
                  <div className="twa-first-tools" style={{ width: "100%" }}>
                    {order.note && <span style={{ flex: "1 1 100%", fontSize: 14, color: C.textSecondary, overflowWrap: "anywhere" }}>✎ {order.note}</span>}
                    <button type="button" className="twa-first-copy twa-press-sm" onClick={() => copyIds([order], order.wbCode)}
                      disabled={order.gamepassIds.length === 0} aria-label={`Скопировать ID геймпасса заказа ${order.wbCode}`}>
                      <Copy size={13} />ID{order.gamepassIds.length > 1 ? ` · ${order.gamepassIds.length}` : ""}
                    </button>
                    <button type="button" className="twa-first-copy twa-press-sm" disabled={busy.has(order.id)}
                      aria-label={`Опустить заказ ${order.wbCode} в общую очередь`} onClick={() => void dismissNag(order)}>
                      Опустить
                    </button>
                    {/* Ручная отметка — вторичная: главная кнопка карточки — выкуп через RBXRUBY. */}
                    <button type="button" className="twa-first-copy twa-press-sm" disabled={busy.has(order.id)} style={{ color: C.green }}
                      aria-label={`Отметить выкупленным заказ ${order.wbCode}`} onClick={() => { haptic.select(); setConfirmFor(order); }}>
                      <Check size={15} />Выкуплено
                    </button>
                  </div>
                )}
              />
            );
          }) : groupRows.map(order => {
            const ready = firstReadiness(order, order.gamepassIds.length > 0 ? (gpLiveKey(order) in live ? live[gpLiveKey(order)] : undefined) : undefined);
            const meta = firstMetaLine(order);
            const note = firstNoteText(order);
            const wait = waitSplit({ status: order.status, createdAt: order.createdAt, pendingAt: order.since, readyAt: order.since, completedAt: null });
            const deadline = pending[order.id];
            const left = deadline ? Math.max(1, Math.ceil((deadline - now) / 1000)) : 0;
            return (
              <div key={order.id} className={`twa-first-row is-${order.reason}${busy.has(order.id) ? " is-busy" : ""}${canBuyNowRow(rbx.plan?.rows[order.id]) ? ` ${RB_BUYNOW}` : ""}`}
                style={{ ["--stripe" as string]: SECTION_COLORS[group.id].accent }}>
                <button type="button" className="twa-first-open twa-press-sm" onClick={() => { haptic.select(); onOpenOrder?.(order.wbCode); }}>
                  <span className="twa-first-main">
                    <strong>{order.wbCode}</strong>
                    <small>{order.robloxUsername ?? "ник не указан"}</small>
                  </span>
                  <b className="twa-first-sum">{robux(order.gross)}</b>
                  {/* ⏱ Кольцо вместо «1д 3ч» текстом (01.12.2026, «кольца везде»). */}
                  <WaitRing split={wait} size={48} />
                </button>
                {(ready || meta || order.rush || order.rbxruby) && (
                  <div className="twa-first-meta">
                    {order.rush && (
                      <span className="twa-first-heat" style={{ color: order.reason === "rush" ? C.purple : C.textSecondary }} title={firstRushLine(order.rush, now)}>
                        {firstRushLine(order.rush, now)}
                      </span>
                    )}
                    {ready && <span style={{ color: TONE[ready.tone] }}>{ready.text}</span>}
                    {(() => { const b = rbxrubyBadge(order.rbxruby); return b ? <span style={{ color: TONE[b.tone], fontWeight: 600 }}>{b.text}</span> : null; })()}
                    {meta && <span>{meta}</span>}
                  </div>
                )}
                {!deadline && (
                  <RbxrubyRowTwa row={rbx.plan?.rows[order.id]} sending={rbx.sending.has(order.id)}
                    onBuy={() => void buyRbx([order.id], order.wbCode)} />
                )}
                {deadline ? (
                  <div className="twa-first-tools">
                    <TimerRing share={(left * 1000 / FIRST_UNDO_MS) * 100} text={`${left}с`} color={SERVICE_HEX} size={44} fontSize={14} label={`выкуп через ${left} с`} />
                    <span className="twa-first-undo-text">✓ Выкупаю {order.wbCode}…</span>
                    <button type="button" className="twa-first-undo twa-press-sm" onClick={() => undoComplete(order)}>Отменить</button>
                  </div>
                ) : (
                  <div className="twa-first-tools">
                    {noteEdit?.id === order.id ? (
                      <input
                        autoFocus
                        className="twa-first-note-input"
                        value={noteEdit.value}
                        maxLength={200}
                        placeholder="Почему этот заказ первым…"
                        enterKeyHint="done"
                        onChange={event => editNote({ id: order.id, value: event.target.value })}
                        onBlur={() => {
                          const edit = noteEditRef.current;
                          if (edit?.id === order.id) void saveNote(order, edit.value);
                        }}
                        onKeyDown={event => {
                          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                          if (event.key === "Escape") { event.preventDefault(); editNote(null); }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className={`twa-first-note twa-press-sm${note.empty ? " is-empty" : ""}${order.reason === "rebuy" && !order.note ? " is-rebuy" : ""}${note.quote ? " is-quote" : ""}`}
                        onClick={() => { haptic.select(); editNote({ id: order.id, value: order.note ?? "" }); }}
                      >
                        {noteSaving === order.id ? "сохраняю…" : note.text}
                      </button>
                    )}
                    <button
                      type="button"
                      className="twa-first-copy twa-press-sm"
                      onClick={() => copyIds([order], order.wbCode)}
                      disabled={order.gamepassIds.length === 0}
                      aria-label={`Скопировать ID геймпасса заказа ${order.wbCode}`}
                    >
                      <Copy size={13} />ID{order.gamepassIds.length > 1 ? ` · ${order.gamepassIds.length}` : ""}
                    </button>
                    {(order.reason === "rush" || order.reason === "asks") && (
                      <button
                        type="button"
                        className="twa-first-copy twa-press-sm"
                        disabled={busy.has(order.id)}
                        aria-label={`Опустить заказ ${order.wbCode} в общую очередь`}
                        onClick={() => void dismissNag(order)}
                      >
                        Опустить
                      </button>
                    )}
                    <button
                      type="button"
                      className="twa-first-tick twa-press-sm"
                      disabled={busy.has(order.id)}
                      aria-label={`Отметить выкупленным заказ ${order.wbCode}`}
                      onClick={() => { haptic.select(); setConfirmFor(order); }}
                    >
                      <Check size={17} />Выкуплено
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {hidden > 0 && (filter === "all" ? (
            <button type="button" className="twa-first-group-more twa-press-sm" style={{ color: SECTION_COLORS[group.id].accent }}
              onClick={() => pick(group.id)}>
              Ещё {hidden} · {group.title.toLowerCase()} →
            </button>
          ) : (
            <div className="twa-first-group-more is-static">Ещё {hidden} — в общей очереди</div>
          ))}
        </div>
      ))}

      {onOpenQueue && (
        <button type="button" className="twa-first-more twa-press-sm" onClick={() => { haptic.select(); onOpenQueue(); }}>
          Вся очередь{data.queueTotal ? ` · ${robux(data.queueTotal)}` : ""} →
        </button>
      )}
      <ConfirmBuyoutSheet
        info={confirmFor ? {
          code: confirmFor.wbCode,
          nick: confirmFor.robloxUsername,
          passIds: confirmFor.gamepassIds,
          gross: confirmFor.gross,
          clean: confirmFor.amount,
        } : null}
        busy={confirmFor ? busy.has(confirmFor.id) : false}
        onClose={() => setConfirmFor(null)}
        onConfirm={() => { const order = confirmFor; setConfirmFor(null); if (order) void commit(order); }}
      />
    </section>
  );
}
