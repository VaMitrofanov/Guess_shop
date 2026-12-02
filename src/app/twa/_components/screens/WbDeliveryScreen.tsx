"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Clock3,
  KeyRound,
  Loader2,
  MessageCircle,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Truck,
  UserRound,
  X,
} from "lucide-react";
import { useVisiblePolling } from "@/hooks/useVisiblePolling";
import type { WbDeliveryAction, WbDeliveryOrderDto, WbDeliveryOrderResponse, WbDeliveryOverview, WbGamepassPreview } from "@/types/wb-delivery";
import {
  WB_FUNNEL_HINT,
  WB_FUNNEL_LABEL,
  WB_QUEUE_SECTIONS,
  WB_STAGE_LABEL,
  WB_TERMINAL_STAGES,
  WB_URGENT_STAGES,
  wbAuditLabel,
  wbGateStateLabel,
  wbSupplierStatusLabel,
} from "@/lib/wb-delivery-labels";
import BottomSheet from "../BottomSheet";
import { haptic } from "../haptics";
import OrderSheet from "../OrderSheet";
import { toast } from "../Toast";
import { copyText } from "../clipboard";
import css from "./WbDeliveryScreen.module.css";
import { CountdownRing } from "@/components/wait-ring";

export type WbDeliveryFocus = "waitingCode" | "readyReceive" | "attention" | "inBot" | "notActivated";

/** Срок WB словами: «истёк 2 д назад» / «через 54 мин». Это обещание, данное
 *  покупателю Wildberries, а не возраст заказа — по нему WB отменяет заказ. */
function dueLabel(iso: string | null): { text: string; overdue: boolean } | null {
  if (!iso) return null;
  const diff = Date.parse(iso) - Date.now();
  const mins = Math.round(Math.abs(diff) / 60_000);
  const body = mins < 60
    ? `${mins} мин`
    : mins < 1440
      ? `${Math.floor(mins / 60)} ч`
      : `${Math.floor(mins / 1440)} д`;
  return { text: diff >= 0 ? `срок WB через ${body}` : `срок WB истёк ${body} назад`, overdue: diff < 0 };
}

function dateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

/* Рублей в доставке нет намеренно (решение О6 от 03.09.2026): цена в нашей
   базе — снимок с момента синка и с кабинетом WB не сходится. Деньги смотрят
   там, здесь — обязательства: номинал, срок и этап. */

/** How the operator refers to an order out loud. The WB number is the fallback
 * only when WB has not served a name yet. */
function orderTitle(order: WbDeliveryOrderDto) {
  return order.buyerName ? `${order.buyerName} · #${order.wbOrderId}` : `WB #${order.wbOrderId}`;
}

/** The line under the stage chip: for an order in our own funnel the funnel step
 * is the real status, not the word "В нашем боте". */
function orderSubtitle(order: WbDeliveryOrderDto) {
  if (order.stage === "in_bot" || order.stage === "link_sent") return WB_FUNNEL_LABEL[order.funnelStep];
  return WB_STAGE_LABEL[order.stage];
}

/** Hero counters are drill-downs: tapping one opens exactly the orders it
 * counted, so both read the same stage predicate. */
const FOCUS: Record<WbDeliveryFocus, { label: string; empty: string; match: (order: WbDeliveryOrderDto) => boolean }> = {
  attention:    { label: "Нужна проверка", empty: "Проверять нечего",       match: (order) => order.stage === "attention" },
  waitingCode:  { label: "Ждут код",       empty: "Никто не ждёт код",      match: (order) => order.stage === "waiting_code" },
  readyReceive: { label: "Закрыть на WB",  empty: "Закрывать сейчас нечего", match: (order) => order.stage === "ready_receive" },
  inBot:        { label: "В нашем боте",   empty: "В боте сейчас пусто",    match: (order) => order.stage === "in_bot" },
  /* Гейт ушёл, а код не открыт: внутри «В боте» это выглядело как обычный ход
     воронки, хотя сам он никуда не сдвинется — напоминания кончились. */
  notActivated: {
    label: "Не открыли код",
    empty: "Все выданные коды открыты",
    match: (order) => order.funnelStep === "not_activated" && order.gateState !== "NOT_ISSUED",
  },
};

export default function WbDeliveryScreen({ token, initialFocus, initialQuery }: { token: string; initialFocus?: WbDeliveryFocus | null; initialQuery?: string }) {
  const [data, setData] = useState<WbDeliveryOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<WbDeliveryAction | null>(null);
  // Пришли по найденному заказу — «Срочные» его почти наверняка не содержат,
  // и поиск выглядел бы пустым. Показываем весь список.
  const [tab, setTab] = useState<"urgent" | "active" | "done">(initialFocus || initialQuery ? "active" : "urgent");
  const [focus, setFocus] = useState<WbDeliveryFocus | null>(initialFocus ?? null);
  const [query, setQuery] = useState(initialQuery ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /* Открытый заказ держим отдельным DTO, а не ссылкой в `data.orders`: найденный
     поиском заказ в обзорное окно может не входить вовсе, и карточка по тапу не
     открывалась бы. */
  const [detail, setDetail] = useState<WbDeliveryOrderDto | null>(null);
  /* Результат серверного поиска. `null` — поиска нет, пустой массив — искали и
     не нашли: между этими случаями экран говорит разное. */
  const [found, setFound] = useState<WbDeliveryOrderDto[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState<{ action: WbDeliveryAction; title: string; body: string; cta: string; facts: [string, string][] } | null>(null);
  /** Номер заказа WB, под который открыт общий лист заказа. */
  const [sheetFor, setSheetFor] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const response = await fetch("/api/twa/wb-delivery", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Ошибка WB Доставки");
      setData(body);
    } catch (error) {
      if (!silent) toast(error instanceof Error ? error.message : "Нет соединения", "error");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [token]);

  const loadSelected = useCallback(async (orderId: string) => {
    try {
      const response = await fetch(`/api/twa/wb-delivery?orderId=${encodeURIComponent(orderId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (response.status === 404) {
        await load(true);
        return;
      }
      const body = await response.json() as WbDeliveryOrderResponse & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Не удалось обновить чат");
      setDetail(body.order);
      setData((current) => {
        if (!current) return current;
        const index = current.orders.findIndex((order) => order.id === body.order.id);
        if (index < 0) return current;
        const orders = [...current.orders];
        orders[index] = body.order;
        return { ...current, generatedAt: body.generatedAt, orders };
      });
    } catch {
      // Silent polling: the next cycle or a foreground resume retries automatically.
    }
  }, [load, token]);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(initial);
  }, [load]);

  const pollOverview = useCallback(() => load(true), [load]);
  const pollSelected = useCallback(async () => {
    if (selectedId) await loadSelected(selectedId);
  }, [loadSelected, selectedId]);
  // The overview replaces the whole order array. Running it next to the 5s
  // detail poll let a 20s-old snapshot overwrite a chat message that had just
  // arrived, so it stands down entirely while a card is open.
  useVisiblePolling(pollOverview, 20_000, !selectedId);
  useVisiblePolling(pollSelected, 5_000, Boolean(selectedId));

  const post = useCallback(async (action: WbDeliveryAction, orderId: string | null, extra: Record<string, unknown> = {}) => {
    const response = await fetch("/api/twa/wb-delivery", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...(orderId ? { orderId } : {}), ...extra }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Действие не выполнено");
    return body as { message: string; orderId?: string; preview?: WbGamepassPreview };
  }, [token]);

  async function act(action: WbDeliveryAction, order: WbDeliveryOrderDto | null, extra: Record<string, unknown> = {}) {
    haptic.impact(action === "receive" ? "heavy" : "medium");
    setBusy(action);
    try {
      const body = await post(action, order?.id ?? null, extra);
      if (body.orderId) setSelectedId(body.orderId);
      setManualCode("");
      if (action === "send_message") setMessage("");
      haptic.notify("success");
      toast(body.message, "success");
      await (selectedId ? loadSelected(selectedId) : load(true));
    } catch (error) {
      haptic.notify("error");
      toast(error instanceof Error ? error.message : "Действие не выполнено", "error");
    } finally {
      setBusy(null);
    }
  }

  /* Поиск спрашивает сервер, а не фильтрует загруженное окно.
     До 08.09.2026 он шёл по тем же 150 строкам, что пришли в обзор, — и заказ,
     закрытый неделю назад, из поиска пропадал вместе со своим чатом WB. Строку
     из ленты заказов такой поиск встречал словами «Ничего не найдено». */
  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      void (async () => {
        try {
          const response = await fetch(`/api/twa/wb-delivery?q=${encodeURIComponent(needle)}`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: controller.signal,
          });
          if (!response.ok) return;
          const body = await response.json() as { orders: WbDeliveryOrderDto[] };
          setFound(body.orders ?? []);
        } catch { /* отменённый или упавший поиск экран не ломает */ }
        finally { setSearching(false); }
      })();
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, token]);

  const orders = useMemo(() => {
    const all = data?.orders ?? [];
    if (query.trim().length >= 2) return found ?? [];
    if (focus) return all.filter(FOCUS[focus].match);
    if (tab === "done") return all.filter((order) => WB_TERMINAL_STAGES.includes(order.stage));
    if (tab === "urgent") return all.filter((order) => WB_URGENT_STAGES.includes(order.stage));
    return all.filter((order) => !WB_TERMINAL_STAGES.includes(order.stage));
  }, [data?.orders, focus, found, query, tab]);

  const grouped = useMemo(() => {
    if (query.trim() || focus || tab !== "active") return null;
    return WB_QUEUE_SECTIONS
      .map((section) => ({ ...section, orders: orders.filter((order) => (section.stages as readonly string[]).includes(order.stage)) }))
      .filter((section) => section.orders.length > 0);
  }, [focus, orders, query, tab]);

  const selected = selectedId
    ? (detail?.id === selectedId ? detail : data?.orders.find((order) => order.id === selectedId) ?? null)
    : null;

  if (loading) return <div className={css.loading}>{[1,2,3].map((item) => <i key={item} />)}</div>;
  if (!data) return <div className={css.empty}><AlertTriangle /><strong>Контур недоступен</strong><button onClick={() => void load()}>Повторить</button></div>;

  if (selected) {
    return <>
      <OrderDetail
        order={selected}
        data={data}
        busy={busy}
        manualCode={manualCode}
        message={message}
        setManualCode={setManualCode}
        setMessage={setMessage}
        onBack={() => { haptic.select(); setSelectedId(null); setDetail(null); void load(true); }}
        onAction={(action, extra) => void act(action, selected, extra)}
        onConfirm={setConfirming}
        post={post}
        onCreated={async (text) => { toast(text, "success"); haptic.notify("success"); await loadSelected(selected.id); }}
        onOpenSheet={(wbOrderId) => setSheetFor(wbOrderId)}
      />
      <ConfirmSheet
        request={confirming}
        busy={busy}
        onClose={() => setConfirming(null)}
        onConfirm={(action) => { setConfirming(null); void act(action, selected); }}
      />
      {sheetFor && (
        <OrderSheet
          token={token}
          initialWbOrderId={sheetFor}
          onClose={() => setSheetFor(null)}
          onDone={async () => { setSheetFor(null); await loadSelected(selected.id); }}
        />
      )}
    </>;
  }

  const heroNumbers = [
    ["attention", data.metrics.attention, "проверить", data.metrics.attention ? css.alertNumber : ""],
    ["waitingCode", data.metrics.waitingCode, "ждут код", ""],
    ["readyReceive", data.metrics.readyReceive, "закрыть", data.metrics.readyReceive ? css.hotNumber : ""],
    ["inBot", data.metrics.inBot, "в боте", ""],
  ] as const;

  return (
    <div className={css.screen}>
      <section className={css.hero}>
        <div className={css.heroTop}><span className={data.environment.workerStatus === "HEALTHY" ? css.okDot : css.warnDot} /><div><strong>{data.environment.workerStatus === "HEALTHY" ? "DBS на связи" : "Нужна проверка"}</strong><small>{data.environment.workerLastSeenAt ? dateTime(data.environment.workerLastSeenAt) : "ещё не запускался"}</small></div><button onClick={() => void act("sync", null)} disabled={Boolean(busy)} aria-label="Синхронизировать"><RefreshCw className={busy === "sync" ? css.spin : ""} /></button></div>
        <div className={css.heroNumbers}>{heroNumbers.map(([id, value, label, extra]) => (
          <button
            type="button"
            key={id}
            className={`${extra} ${focus === id ? css.numberActive : ""}`.trim()}
            aria-pressed={focus === id}
            onClick={() => { haptic.select(); setQuery(""); setFocus(focus === id ? null : id); }}
          >
            <strong>{value}</strong><small>{label}</small>
          </button>
        ))}</div>
        <div className={css.heroSafety}><ShieldCheck /><span>Коды получения зашифрованы · открываются только в карточке заказа</span></div>
      </section>

      <div className={css.searchField}>
        <Search />
        <input
          value={query}
          /* Короткий запрос гасит прошлую выдачу здесь, а не в эффекте: иначе
             под двумя оставшимися символами висел бы результат от трёх. */
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            if (value.trim().length < 2) { setFound(null); setSearching(false); }
          }}
          placeholder="Имя, номер WB, код, артикул, ник"
          aria-label="Поиск по заказам DBS"
        />
        {query && <button type="button" onClick={() => { haptic.select(); setQuery(""); }} aria-label="Очистить"><X /></button>}
      </div>

      {!query.trim() && <section className={css.toolbar}>
        <div>{([ ["urgent", "Срочные"], ["active", "В работе"], ["done", "Готово"] ] as const).map(([id,label]) => <button key={id} className={!focus && tab === id ? css.tabActive : ""} onClick={() => { haptic.select(); setFocus(null); setTab(id); }}>{label}{id === "urgent" && data.metrics.urgent > 0 ? <b>{data.metrics.urgent}</b> : null}</button>)}</div>
      </section>}

      {focus && <button type="button" className={css.focusChip} onClick={() => { haptic.select(); setFocus(null); }}>
        <span>{FOCUS[focus].label}</span><b>{orders.length}</b><X />
      </button>}

      {query.trim() && <div className={css.searchSummary}>
        {searching && found === null
          ? "Ищу по всем заказам…"
          : <>Найдено: <b>{orders.length}</b> · поиск идёт по всей базе, а не только по очередям</>}
      </div>}

      <div className={css.orderList}>
        {grouped
          ? grouped.map((section) => (
            <div key={section.id} className={css.section}>
              <div className={css.sectionHead}><strong>{section.title}</strong><span>{section.hint}</span><b>{section.orders.length}</b></div>
              {section.orders.map((order) => <OrderRow key={order.id} order={order} onOpen={() => { haptic.impact("light"); setDetail(order); setSelectedId(order.id); }} />)}
            </div>
          ))
          : orders.map((order) => <OrderRow key={order.id} order={order} onOpen={() => { haptic.impact("light"); setDetail(order); setSelectedId(order.id); }} />)}
        {!orders.length && !(searching && found === null) && <div className={css.empty}><Truck /><strong>{query.trim() ? "Ничего не найдено" : focus ? FOCUS[focus].empty : tab === "urgent" ? "Срочных заказов нет" : "В этой очереди пусто"}</strong><span>{query.trim() ? "Попробуйте имя покупателя, номер заказа или код." : "Здесь только реальные заказы WB."}</span></div>}
      </div>
    </div>
  );
}

function OrderRow({ order, onOpen }: { order: WbDeliveryOrderDto; onOpen: () => void }) {
  const hint = WB_FUNNEL_HINT[order.funnelStep];
  const due = dueLabel(order.deliveryTo);
  /* ⏱ «Отсчёт» до срока WB (01.12.2026, «кольца везде»): кольцо тает, вышло — красное с минусом. */
  const ticking = !order.completedAt && !!due;
  return (
    <button type="button" className={`${css.orderCard} ${css[`stage_${order.stage}`] ?? ""}`} onClick={onOpen}>
      <div className={css.cardTop}><span>{orderSubtitle(order)}</span><time>{dateTime(order.updatedAt)}</time></div>
      <div className={css.cardMain}>
        <span className={css.cardIcon}>{order.stage === "ready_receive" ? <PackageCheck /> : order.stage === "code_received" ? <KeyRound /> : order.buyerName ? <UserRound /> : <Truck />}</span>
        <div>
          <strong>{orderTitle(order)}</strong>
          <p>
            {order.denomination ? `${order.denomination.toLocaleString("ru-RU")} R$` : "нет номинала"}
            {/* Срок показываем только пока доставка не закрыта: у закрытой он
                уже неважен, а красная строка на ней читалась бы как проблема. */}
            {ticking && <> · <b style={{ color: due.overdue ? "#ff8c84" : "#ffbe5c" }}>{due.overdue ? "срок WB прошёл" : "до срока WB"}</b></>}
          </p>
        </div>
        {ticking ? <CountdownRing due={order.deliveryTo} start={order.deliveryFrom ?? order.firstSeenAt} size={48} /> : <ChevronRight />}
      </div>
      <div className={css.cardFooter}>
        <span><MessageCircle /> {order.chatReady ? "чат открыт" : "ждём чат"}</span>
        {order.fulfillment?.robloxUsername
          ? <span><UserRound /> {order.fulfillment.robloxUsername}</span>
          : hint ? <span><Clock3 /> {hint}</span> : null}
      </div>
    </button>
  );
}

/** The irreversible actions get a real verification screen with the facts of the
 * order, not a one-line browser prompt (docs/wb-dbs-delivery-plan.md §8). */
function ConfirmSheet({ request, busy, onClose, onConfirm }: {
  request: { action: WbDeliveryAction; title: string; body: string; cta: string; facts: [string, string][] } | null;
  busy: WbDeliveryAction | null;
  onClose: () => void;
  onConfirm: (action: WbDeliveryAction) => void;
}) {
  return (
    <BottomSheet
      open={request !== null}
      onClose={onClose}
      ariaLabel={request?.title ?? "Подтверждение"}
      className={css.confirmSheet}
      footer={request && (
        <div className={css.confirmActions}>
          <button type="button" className={css.confirmCancel} onClick={onClose}>Отмена</button>
          <button type="button" className={css.confirmGo} disabled={Boolean(busy)} onClick={() => onConfirm(request.action)}>
            {busy === request.action ? <Loader2 className={css.spin} /> : null}{request.cta}
          </button>
        </div>
      )}
    >
      {request && (
        <div className={css.confirmBody}>
          <strong>{request.title}</strong>
          <p>{request.body}</p>
          <dl>{request.facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </div>
      )}
    </BottomSheet>
  );
}

function OrderDetail({ order, data, busy, manualCode, message, setManualCode, setMessage, onBack, onAction, onConfirm, post, onCreated, onOpenSheet }: {
  order: WbDeliveryOrderDto;
  data: WbDeliveryOverview;
  busy: WbDeliveryAction | null;
  manualCode: string;
  message: string;
  setManualCode: (value: string) => void;
  setMessage: (value: string) => void;
  onBack: () => void;
  onAction: (action: WbDeliveryAction, extra?: Record<string, unknown>) => void;
  onConfirm: (request: { action: WbDeliveryAction; title: string; body: string; cta: string; facts: [string, string][] }) => void;
  post: (action: WbDeliveryAction, orderId: string | null, extra?: Record<string, unknown>) => Promise<{ message: string; preview?: WbGamepassPreview }>;
  onCreated: (message: string) => Promise<void>;
  onOpenSheet: (wbOrderId: string) => void;
}) {
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const [codeShown, setCodeShown] = useState(false);
  const chat = useMemo(() => [...order.chat].reverse(), [order.chat]);

  // A chat that opens on its oldest message is backwards; the newest line is
  // the one the operator came to read.
  useEffect(() => {
    const node = messagesRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [chat.length]);

  // Closing the WB delivery is the one step with a deadline we cannot replay,
  // so it outranks minting and sending the gate — the same order the worker
  // uses (tryAutoReceive before tryAutoGate).
  const next = order.permissions.receive
    ? { action: "receive" as const, icon: <PackageCheck />, title: "Закрыть доставку на WB", text: "Код покупателя уйдёт в WB один раз и будет удалён", button: "Закрыть заказ" }
    : order.permissions.requestCode
      ? { action: "request_code" as const, icon: <MessageCircle />, title: "Запросить код", text: "Покупатель получит инструкцию в чат WB", button: "Отправить инструкцию" }
      : order.permissions.remindCode
        ? { action: "remind_code" as const, icon: <Clock3 />, title: "Ждём код покупателя", text: "Запрос уже отправлен, код подхватится сам", button: "Напомнить о коде" }
        : order.permissions.issueGate
          ? { action: "issue_gate" as const, icon: <KeyRound />, title: "Выпустить WB-гейт", text: `Персональный код на ${order.denomination} R$`, button: "Выпустить код" }
          : order.permissions.sendGate
            ? { action: "send_gate" as const, icon: <Send />, title: "Отправить гейт", text: "Ссылка и код уйдут в чат покупателя", button: "Отправить покупателю" }
            : null;

  function confirmReceive() {
    haptic.impact("medium");
    onConfirm({
      action: "receive",
      title: "Закрыть доставку на WB?",
      body: "WB примет код покупателя один раз. После успеха код удаляется, отменить действие нельзя.",
      cta: "Закрыть заказ",
      facts: [
        ["Покупатель", order.buyerName ?? "имя не пришло"],
        ["Заказ WB", `#${order.wbOrderId}`],
        ["Срок WB", dueLabel(order.deliveryTo)?.text ?? "не указан"],
        ["Номинал", order.denomination ? `${order.denomination.toLocaleString("ru-RU")} R$` : "не настроен"],
        ["Статус WB", wbSupplierStatusLabel(order.supplierStatus)],
        ["Код гейта", order.activationCode ?? "ещё не выпущен"],
        ["Код покупателя", order.deliveryCode.valid ? "получен и действует" : "нет действующего кода"],
      ],
    });
  }

  return <div className={css.detailScreen}>
    <button type="button" className={css.back} onClick={onBack}><ChevronLeft /> Очередь</button>
    <section className={css.detailHero}>
      <div>
        <span className={`${css.detailStage} ${css[`stage_${order.stage}`] ?? ""}`}>{orderSubtitle(order)}</span>
        <h2>{order.buyerName ?? `WB #${order.wbOrderId}`}</h2>
        <p>{order.buyerName ? `WB #${order.wbOrderId} · ` : ""}{order.denomination ?? "—"} R$ · {order.vendorCode ?? `nmID ${order.nmId}`}</p>
      </div>
      <div className={css.detailStatus}><span>WB</span><strong>{wbSupplierStatusLabel(order.supplierStatus)}</strong><small>{wbSupplierStatusLabel(order.wbStatus)}</small></div>
    </section>
    <div className={css.mobileFlags}><span className={data.environment.cryptoReady ? css.flagOn : css.flagOff}>шифрование</span><span className={data.environment.chatSendEnabled ? css.flagOn : css.flagOff}>чат {data.environment.chatSendEnabled ? "on" : "off"}</span><span className={data.environment.mutationsEnabled ? css.flagOn : css.flagOff}>WB {data.environment.mutationsEnabled ? "on" : "off"}</span></div>
    {order.cancelRequestedAt && !order.cancelledAt && <div className={css.mobileError}><Ban /><div><strong>Режим отмены</strong><span>{order.deliveryCode.valid ? "Код доставки получен — «Показать» ниже, отклоните заказ этим кодом в кабинете WB. Доставку бот не закрывает." : "Ждём код доставки от покупателя: он придёт в Telegram, доставку бот не закроет."}</span></div></div>}
    {order.lastErrorCode && <div className={css.mobileError}><AlertTriangle /><div><strong>Остановитесь и сверьте WB</strong><span>{order.lastErrorCode}</span></div></div>}
    {order.unserved && <div className={css.mobileError}><AlertTriangle /><div><strong>Покупатель не получил код</strong><span>{order.blockedReason}</span></div></div>}
    {!order.unserved && !order.lastErrorCode && order.blockedReason && <div className={css.mobileError}><AlertTriangle /><div><strong>{order.cancelledAt ? "Отменён, но код на руках" : "Действия недоступны"}</strong><span>{order.blockedReason}</span></div></div>}
    {next && <section className={`${css.nextCard} ${next.action === "receive" ? css.nextDanger : ""}`}><span>{next.icon}</span><div><strong>{next.title}</strong><p>{next.text}</p><button disabled={Boolean(busy)} onClick={() => next.action === "receive" ? confirmReceive() : onAction(next.action)}>{busy === next.action ? <Loader2 className={css.spin} /> : <ChevronRight />}{next.button}</button></div></section>}
    {order.stage === "complete" && !order.unserved && <div className={css.completeCard}><CheckCircle2 /><div><strong>Заказ завершён</strong><span>Код получения удалён, покупатель прошёл воронку до конца.</span></div></div>}

    <section className={css.infoGrid}>
      <div>
        <span>Код покупателя</span>
        <strong>{order.deliveryCode.valid ? (codeShown && order.deliveryCode.value ? order.deliveryCode.value : "Получен · скрыт") : order.deliveryCode.consumedAt ? "Использован" : "Не получен"}</strong>
        {order.deliveryCode.valid && order.deliveryCode.value
          ? <button type="button" className={css.revealButton} onClick={() => { haptic.select(); setCodeShown((value) => !value); }}>{codeShown ? "Скрыть" : "Показать"}</button>
          : <small>{order.deliveryCode.expiresAt ? `до ${dateTime(order.deliveryCode.expiresAt)}` : "нет секрета"}</small>}
      </div>
      <div>
        <span>Код гейта</span>
        <strong>{order.activationCode ?? "Не выпущен"}</strong>
        {order.activationCode
          ? <CopyButton value={order.gateUrl ?? order.activationCode} label="Копировать ссылку" />
          : <small>{wbGateStateLabel(order.gateState)}</small>}
      </div>
      <div><span>Покупатель в боте</span><strong>{WB_FUNNEL_LABEL[order.funnelStep]}</strong><small>{order.fulfillment?.robloxUsername ?? WB_FUNNEL_HINT[order.funnelStep] ?? "нет ника"}</small></div>
      <div><span>Гейт</span><strong>{wbGateStateLabel(order.gateState)}</strong><small>{order.fulfillment?.platform ?? "платформа неизвестна"}</small></div>
    </section>

    <section className={css.statusActions}>
      <button disabled={!order.permissions.confirm || Boolean(busy)} onClick={() => onConfirm({ action: "confirm", title: "Подтвердить сборку?", body: "WB переведёт заказ в статус «на сборке».", cta: "Подтвердить", facts: [["Покупатель", order.buyerName ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Check /> Сборка</button>
      <button disabled={!order.permissions.deliver || Boolean(busy)} onClick={() => onConfirm({ action: "deliver", title: "Передать в доставку?", body: "WB переведёт заказ в статус «в доставке».", cta: "Передать", facts: [["Покупатель", order.buyerName ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Truck /> В доставку</button>
      {order.permissions.markServedExternally && <button disabled={Boolean(busy)} onClick={() => onConfirm({ action: "mark_served_externally", title: "Выдано вне системы?", body: "Обязательство закроется без выпуска кода. Действие попадёт в аудит.", cta: "Закрыть заказ", facts: [["Покупатель", order.buyerName ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Check /> Выдано вне системы</button>}
      {order.permissions.markGateSent && <button disabled={Boolean(busy)} onClick={() => onConfirm({ action: "mark_gate_sent", title: "Гейт отправлен вручную?", body: "Отметьте только если ссылка и код действительно ушли покупателю из кабинета WB.", cta: "Зафиксировать", facts: [["Код гейта", order.activationCode ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Send /> Гейт отправлен вручную</button>}
      {order.permissions.requestCancel && <button disabled={Boolean(busy)} onClick={() => onConfirm({ action: "request_cancel", title: "Отменить заказ?", body: "Бот попросит у покупателя код доставки и НЕ закроет им доставку — код придёт в Telegram, отклоните заказ им в кабинете WB. Если гейт уже выдан, он будет заморожен.", cta: "Включить отмену", facts: [["Покупатель", order.buyerName ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Ban /> Отменить заказ</button>}
      {order.permissions.resumeCancel && <button disabled={Boolean(busy)} onClick={() => onConfirm({ action: "resume_cancel", title: "Снять отмену?", body: "Заказ пойдёт обычным путём: код доставки закроет доставку, гейт уйдёт покупателю сам.", cta: "Снять отмену", facts: [["Покупатель", order.buyerName ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><RotateCcw /> Снять отмену</button>}
      {order.permissions.revokeGate && <button disabled={Boolean(busy)} onClick={() => onConfirm({ action: "revoke_gate", title: "Аннулировать код?", body: "Заказ отменён на WB, деньги вернулись покупателю. Код перестанет активироваться на сайте и в ботах, а заказ уйдёт из «Нужна проверка».", cta: "Аннулировать", facts: [["Код гейта", order.activationCode ?? "—"], ["Заказ WB", `#${order.wbOrderId}`]] })}><Ban /> Аннулировать код</button>}
    </section>

    {/* Заказ на выкуп заводится ТЕМ ЖЕ листом, что и везде: своя форма здесь
        означала бы третье место, где создаётся заказ, со своими полями и своими
        правилами. Номер заказа WB лист разворачивает в код гейта сам и ставит
        источник WB_DBS — руками ничего переносить не надо. */}
    {order.permissions.createInternalOrder && (
      <section className={css.statusActions}>
        <button onClick={() => { haptic.impact("light"); onOpenSheet(order.wbOrderId); }}>
          <Check /> Открыть заказ на выкуп
        </button>
      </section>
    )}

    <section className={css.mobileManual}><div><strong>Резервный ввод 5–7 цифр</strong><small>Если событие чата задержалось</small></div><div><input value={manualCode} onChange={(event) => setManualCode(event.target.value.replace(/\D/g, "").slice(0,7))} inputMode="numeric" autoComplete="off" maxLength={7} placeholder="123456" /><button disabled={!order.permissions.saveDeliveryCode || manualCode.length < 5 || Boolean(busy)} onClick={() => onAction("save_delivery_code", { code: manualCode })}>Сохранить</button></div></section>

    <section className={css.mobileChat}>
      <header><div><MessageCircle /><span><strong>{order.buyerName ? `Чат · ${order.buyerName}` : "Чат покупателя"}</strong><small>{order.chatReady ? "автообновление каждые 5 с" : "ждём чат · автообновление включено"}</small></span></div><b>{order.chat.length}</b></header>
      <div className={css.mobileMessages} ref={messagesRef}>{chat.map((event) => <div key={event.id} className={event.direction === "seller" ? css.mobileOut : css.mobileIn}><p>{event.text || "Событие чата"}</p><span>{event.containsDeliveryCode && <ShieldCheck />} {dateTime(event.sentAt)}{event.pending ? " · отправляется" : ""}</span></div>)}</div>
      <div className={css.mobileComposer}><textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={2} placeholder="Сообщение покупателю…" /><button disabled={!order.permissions.sendMessage || !message.trim() || Boolean(busy)} onClick={() => onAction("send_message", { message })}><Send /></button></div>
    </section>

    <section className={css.mobileAudit}><strong>Хронология</strong>{order.audit.slice(0,8).map((event) => <div key={event.id}><span><Check /></span><p>{wbAuditLabel(event.type)}<small>{dateTime(event.createdAt)}</small></p></div>)}</section>
  </div>;
}


function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={css.revealButton}
      /* Через общий `copyText`, а не `navigator.clipboard`: внутри WebView
         Telegram тот молча отклоняется, и кнопка рапортовала «Скопировано»
         при пустом буфере — ровно на коде доставки, который несут в кабинет. */
      onClick={() => {
        copyText(value);
        haptic.notify("success");
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1_600);
      }}
    >
      <Clipboard />{copied ? "Скопировано" : label}
    </button>
  );
}
