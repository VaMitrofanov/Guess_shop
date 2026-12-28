"use client";
import { OrderAside } from "../overview/desk";
import { StatusIcon } from "@/components/admin/overview/shift";
import { SlidersHorizontal } from "lucide-react";
import BasketChip from "./basket-chip";
import { ClientLine, Headline, StateWord } from "./order-signals";
import { flagsConfirmText } from "@/lib/order-signals";
import { orderStateWord } from "@/lib/order-feed";

/* ─────────────────────────────────────────────────────────────────────────────
   «Заказы» на сайте — рабочее место, а не витрина (этапы В1–В5).

   Экран стоит на том же сервере, что и TWA: срезы, суммы и правила считает
   `/api/admin/orders` (он же `/api/twa/orders` под своим именем), а как заказ
   выглядит — решает общий `order-presentation`. Разными остаются только форма
   и способ работы: на сайте есть ширина, клавиатура и мультивыбор.

   Три вещи, которые здесь важнее красоты:

   1. Адрес — это состояние. Срез, сужение, режим и открытый заказ лежат в URL,
      поэтому ссылку на разбираемый заказ можно кинуть второму админу.
   2. Действие применяется сразу, а строка уезжает с анимацией. Отмена (⌘Z)
      предлагается только там, где у действия есть обратное: «Выкуплено»
      необратимо — клиенту уже ушло сообщение, и врать про отмену нельзя.
   3. Заморозка бьёт всё. У замороженного заказа кнопок выкупа нет вовсе,
      и в пачку он не попадает даже через «выделить все».
   ───────────────────────────────────────────────────────────────────────── */

import FirstInLinePanel from "@/components/admin/first-in-line/first-in-line-panel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ageBasis, ageTone, canComplete, fmtAge, grossOf, isHeld, laneOf, waitSplit,
  LANE_META, canRebuy, orderBadge, orderFlag, packDuplicates, primaryActionFor,
} from "@/lib/order-presentation";
import type { LaneId } from "@/lib/order-presentation";
import type { OrderSlice, OrderSlicesPayload, SliceKey } from "@/lib/order-slices";
import OrderDossier from "./order-dossier";
import CommandPalette from "./command-palette";
import { OPEN_PALETTE_EVENT } from "@/components/admin/global-order-search";
import NewOrderDialog from "./new-order-dialog";
import OrderEditor from "./order-editor";
import SplitDialog from "./split-dialog";
import {
  AdminOrder, EXTRA_TABS, LiveCheck, Narrow, num, OrdersResponse,
  SLICE_META, TONE_COLOR, clientLabel, contactHref, copyText, gamepassIdOf, gamepassIdsOf,
} from "./types";
import styles from "./orders.module.css";
import { RB_BUYNOW, type RbxrubySplitCounts, type RbxrubyView } from "@/lib/rbxruby-view";
import { FAVORITE_MARK, FavoriteIcon, RAISE_MARK, RaiseIcon } from "@/components/icons/order-marks";
import { OrderTimes, WaitRelay, WaitRing } from "@/components/wait-ring";
import { HOLD_KINDS, HOLD_KIND_META, type HoldKind } from "@/lib/hold-kinds-meta";
import { READY_STATUSES } from "@/lib/order-presentation";
import { gpLiveKey } from "@/lib/gp-live-key";
import { clientsText, spendText } from "@/lib/queue-money";

const PAGE_SIZE = 50;
/** Закрытый заказ: у него нет места в очереди — ни ⚡, ни кнопки поднять. */
const isClosed = (order: { status: string }) => order.status === "COMPLETED" || order.status === "REJECTED";
/** Статусы, в которых сервер разрешает менять разбиение (`set-gamepass-split`). */
const SPLITTABLE = ["AWAITING_GAMEPASS", "REJECTED", "ERROR", "PENDING", "IN_PROGRESS"];
/** Живая проверка пасса идёт пачками по 30 — столько принимает роут. */
const LIVE_CHECK_BATCH = 30;

export interface WorkspaceProps {
  initialSlice: string;
  initialMode: "table" | "split";
  initialOrderId: string | null;
  initialQuery: string;
  /** `?edit=1` — открыть правку заказа сразу: этой ссылкой её зовёт «Обзор». */
  initialEdit?: boolean;
  /** `?tool=nick|split` — какой инструмент геймпасса раскрыть на этом заказе. */
  initialTool?: "nick" | "split" | null;
}

type Mode = "table" | "split";

interface Ask {
  title: string;
  message?: string;
  placeholder?: string;
  confirmLabel: string;
  danger?: boolean;
  input: boolean;
  resolve: (value: string | null) => void;
}

interface Toast {
  text: string;
  error?: boolean;
  undo?: () => void;
}

export default function OrdersWorkspace({
  initialSlice, initialMode, initialOrderId, initialQuery, initialEdit, initialTool,
}: WorkspaceProps) {
  const router = useRouter();

  const [slice, setSlice] = useState<string>(initialSlice);
  const [fullList, setFullList] = useState(initialMode === "table");
  const [mode, setMode] = useState<Mode>(initialMode);
  const [density, setDensity] = useState<"cozy" | "compact">("cozy");
  const [query, setQuery] = useState(initialQuery);
  const [narrow, setNarrow] = useState<Narrow>({});
  /* ✋/🤖 «К выкупу» по умолчанию — только то, что RBXRUBY сам не выкупит (30.11.2026):
     руками берут их, остальное автовыкуп закроет сам. */
  const [rbxView, setRbxView] = useState<RbxrubyView>("manual");
  const [rbxSplit, setRbxSplit] = useState<RbxrubySplitCounts | null>(null);
  const rbxActive = slice === "BUYOUT" && !query.trim() && Boolean(rbxSplit?.on);

  const [orders, setOrders] = useState<AdminOrder[]>([]);
  /* Один пасс у двух заказов очереди = одна пачка выкупа: только такой повтор
     подсвечиваем, повтор с закрытым заказом — справка в досье (21.10). */
  const packDup = useMemo(() => packDuplicates(orders, gamepassIdsOf), [orders]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [heldKinds, setHeldKinds] = useState<Record<HoldKind, number> | null>(null);
  const [slices, setSlices] = useState<OrderSlicesPayload | null>(null);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

  const [live, setLive] = useState<Record<string, LiveCheck>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [openId, setOpenId] = useState<string | null>(initialOrderId);
  /** Клавиша `M`: какой заказ и когда просили раскрыть «📨 Инструкцию». */
  const [instruct, setInstruct] = useState<{ id: string; n: number } | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askValue, setAskValue] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  /** Заказ, у которого открыт лист разбиения (id, а не объект: список перезагружается). */
  const [splitId, setSplitId] = useState<string | null>(
    initialTool === "split" ? initialOrderId : null,
  );
  /** Пасс, с которым открыли разбиение из списка пассов ника в досье. */
  const [splitSeed, setSplitSeed] = useState<string | null>(null);
  /** Заказ, у которого открыт универсальный редактор. Тоже по id: после
   *  сохранения лента перечитывается, и объект из старого массива устарел. */
  const [editId, setEditId] = useState<string | null>(initialEdit ? initialOrderId : null);
  const [isPhone, setIsPhone] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsPhone(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // Компактный список открывает досье только по выбору пользователя.
  const autoOpenedFor = useRef<string | null>(null);
  const modeRef = useRef(mode);
  const detailedRef = useRef(fullList);
  useEffect(() => { detailedRef.current = fullList; }, [fullList]);
  useEffect(() => { modeRef.current = mode; }, [mode]);

  const undoRef = useRef<null | (() => void)>(null);
  const lastClickedIndex = useRef<number | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq = useRef(0);

  /* Заказ, пришедший ссылкой, может лежать не на первой странице среза —
     в «Ждут ссылку» их 111. Досье и правка по адресу молча не открывались:
     обе брали заказ только из загруженной ленты. Догружаем такой заказ
     отдельно и держим рядом с лентой. */
  const [pinned, setPinned] = useState<AdminOrder | null>(null);

  const findOrder = useCallback(
    (id: string | null) => (id ? orders.find(o => o.id === id) ?? (pinned?.id === id ? pinned : null) : null),
    [orders, pinned],
  );
  const openOrder = useMemo(() => findOrder(openId), [findOrder, openId]);
  const splitOrder = useMemo(() => findOrder(splitId), [findOrder, splitId]);
  const editOrder = useMemo(() => findOrder(editId), [findOrder, editId]);
  const cursorOrder = orders[cursor] ?? null;
  const currentSlice: OrderSlice | null =
    slices && (slices.slices as Record<string, OrderSlice>)[slice] ? (slices.slices as Record<string, OrderSlice>)[slice] : null;

  /** Счётчики и суммы среза считает сервер: после действия перечитываем их
      отдельным лёгким запросом, чтобы шапка не разошлась с лентой. */
  const refreshCounts = useCallback(async () => {
    try {
      const params = new URLSearchParams({ status: slice, page: "1", limit: "1" });
      const res = await fetch(`/api/admin/orders?${params}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as OrdersResponse;
      if (data.counts) setCounts(data.counts);
      if (data.slices) setSlices(data.slices);
      if (data.heldKinds) setHeldKinds(data.heldKinds);
      setLoadedAt(Date.now());
    } catch { /* счётчики подтянутся при следующем действии */ }
  }, [slice]);

  /* ── Тосты и отмена ───────────────────────────────────────────────────── */

  const showToast = useCallback((next: Toast) => {
    setToast(next);
    undoRef.current = next.undo ?? null;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => {
      setToast(null);
      undoRef.current = null;
    }, next.error ? 7000 : 8000);
  }, []);

  const askFor = useCallback((options: Omit<Ask, "resolve">): Promise<string | null> => {
    setAskValue("");
    return new Promise(resolve => setAsk({ ...options, resolve }));
  }, []);

  const closeAsk = useCallback((value: string | null) => {
    setAsk(current => {
      current?.resolve(value);
      return null;
    });
  }, []);

  /* ── Загрузка ─────────────────────────────────────────────────────────── */

  const buildParams = useCallback((nextPage: number) => {
    const params = new URLSearchParams({ status: slice, page: String(nextPage), limit: String(PAGE_SIZE) });
    if (query.trim().length >= 2) params.set("q", query.trim());
    if (narrow.lane) params.set("lane", narrow.lane);
    if (narrow.age) params.set("age", narrow.age);
    if (narrow.amount) params.set("amount", String(narrow.amount));
    if (narrow.blocked) params.set("blocked", narrow.blocked);
    if (narrow.held && slice === "HELD") params.set("held", narrow.held);
    if (slice === "BUYOUT" && rbxView !== "all") params.set("rbx", rbxView);
    return params;
  }, [slice, query, narrow, rbxView]);

  const load = useCallback(async (nextPage = 1, append = false) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/orders?${buildParams(nextPage)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(res.status === 401 ? "Сессия истекла — войдите заново" : `Сервер ответил ${res.status}`);
      const data = (await res.json()) as OrdersResponse;
      if (seq !== requestSeq.current) return; // ответ на устаревший запрос
      setOrders(prev => (append ? [...prev, ...data.orders] : data.orders));
      setTotal(data.total ?? 0);
      setPages(data.pages ?? 1);
      setPage(data.page ?? nextPage);
      if (data.counts) setCounts(data.counts);
      if (data.slices) setSlices(data.slices);
      if (!append) setRbxSplit(data.rbxSplit ?? null);
      setLoadedAt(Date.now());
      if (!append) setCursor(0);
      if (!append && data.orders.length > 0 && detailedRef.current && modeRef.current === "split" && autoOpenedFor.current !== slice
          && !window.matchMedia("(max-width: 1050px)").matches) {
        autoOpenedFor.current = slice;
        setOpenId(prev => prev ?? data.orders[0].id);
      }
    } catch (error) {
      if (seq === requestSeq.current) showToast({ text: (error as Error).message, error: true });
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [buildParams, slice]);

  useEffect(() => {
    void load(1, false);
    // Перечитываем на смену среза и сужения. `load` в зависимости не идёт: он
    // пересобирается от тех же значений, и эффект зациклился бы на себе.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slice, narrow, rbxView]);

  // Поиск набирается, а не отправляется: запрос уходит через паузу, чтобы
  // очередь не дёргалась на каждой букве.
  //
  // На первом рендере эффект молчит: срез уже загрузил ту же самую ленту
  // строкой выше, и до 04.09.2026 открытие «Заказов» уходило в базу ДВАЖДЫ —
  // два одинаковых запроса по ~2 с каждый, второй только затирал первый.
  const searchPrimed = useRef(false);
  useEffect(() => {
    if (!searchPrimed.current) { searchPrimed.current = true; return; }
    const id = setTimeout(() => { void load(1, false); }, 320);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  /* ── Адрес как состояние ──────────────────────────────────────────────── */

  useEffect(() => {
    const params = new URLSearchParams();
    if (slice !== "BUYOUT") params.set("slice", slice);
    if (mode !== "split") params.set("mode", mode);
    if (openId) params.set("order", openId);
    if (query.trim()) params.set("q", query.trim());
    if (narrow.lane) params.set("lane", narrow.lane);
    if (narrow.age) params.set("age", narrow.age);
    if (narrow.amount) params.set("amount", String(narrow.amount));
    if (narrow.blocked) params.set("blocked", narrow.blocked);
    if (narrow.held && slice === "HELD") params.set("held", narrow.held);
    const suffix = params.toString();
    window.history.replaceState(null, "", suffix ? `/admin/orders?${suffix}` : "/admin/orders");
  }, [slice, mode, openId, query, narrow]);

  useEffect(() => {
    const wanted = editId ?? openId ?? splitId;
    if (!wanted || orders.some(o => o.id === wanted) || pinned?.id === wanted) return;
    let cancelled = false;
    void (async () => {
      try {
        // Поиск по `id` уже умеет роут (`endsWith`), отдельная дверь не нужна.
        const params = new URLSearchParams({ status: "ALL", q: wanted, limit: "5", skipCounts: "1" });
        const res = await fetch(`/api/admin/orders?${params}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as OrdersResponse;
        const found = data.orders.find(o => o.id === wanted) ?? null;
        if (!cancelled && found) setPinned(found);
      } catch { /* не нашли — диалог просто не откроется, лента цела */ }
    })();
    return () => { cancelled = true; };
  }, [editId, openId, splitId, orders, pinned]);

  /* Сигнал блоку «Первым делом»: строка меняется, когда в ленте сменился
     статус или ⚡ у заказа, — тогда блок перечитывает себя. */
  const firstSignal = orders.map(o => `${o.id}:${o.status}:${o.priorityAt ? 1 : 0}`).join(",");

  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setLive({});
      setLiveTick(t => t + 1);
    }, 90_000);
    return () => window.clearInterval(timer);
  }, []);

  /* ── Живая проверка пассов ────────────────────────────────────────────── */

  useEffect(() => {
    const need = orders
      .filter(o => READY_STATUSES.includes(o.status) && (o.gamepassUrl || (o.splitGamepasses?.length ?? 0) > 0))
      // Ключ — заказ вместе с пассом (`gpLiveKey`, 12.12.2026): сменили пасс — спросим заново.
      .filter(o => !live[gpLiveKey(o)])
      .slice(0, LIVE_CHECK_BATCH)
      .map(o => ({ id: o.id, key: gpLiveKey(o) }));
    if (need.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/admin/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "gp-live-check", orderIds: need.map(n => n.id) }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !data?.results) return;
        if (need.length === LIVE_CHECK_BATCH && need.every(n => data.results[n.id]?.key === n.key)) setLiveTick(t => t + 1);
        setLive(prev => {
          const next = { ...prev };
          for (const n of need) if (data.results[n.id]?.key === n.key) next[n.key] = data.results[n.id];
          return next;
        });
      } catch { /* живая проверка необязательна: строка просто останется без флага */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, liveTick]);

  /* ── Действия ─────────────────────────────────────────────────────────── */

  const post = useCallback(async (payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string; data?: any }> => {
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data?.error ?? `Сервер ответил ${res.status}` };
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }, []);

  const markBusy = useCallback((id: string, value: boolean) => {
    setBusy(prev => {
      const next = new Set(prev);
      if (value) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  /** Убрать карточку из ленты с анимацией и поправить счётчики на месте. */
  const dropFromList = useCallback((id: string) => {
    setLeaving(prev => new Set(prev).add(id));
    setTimeout(() => {
      setOrders(prev => prev.filter(o => o.id !== id));
      setLeaving(prev => { const next = new Set(prev); next.delete(id); return next; });
      setSelected(prev => { const next = new Set(prev); next.delete(id); return next; });
      setOpenId(current => (current === id ? null : current));
      setCounts(prev => (prev[slice] ? { ...prev, [slice]: Math.max(0, prev[slice] - 1) } : prev));
      setTotal(prev => Math.max(0, prev - 1));
    }, 190);
  }, [slice]);

  interface RunOptions {
    /** Заказ уходит из среза — карточка уезжает, счётчики уменьшаются. */
    leaves?: boolean;
    /** Текст тоста. */
    label: string;
    /** Обратное действие, если оно существует. */
    inverse?: Record<string, unknown> | null;
    /** Патч, который применяется к заказу на месте (когда он остаётся в срезе). */
    patch?: Partial<AdminOrder>;
  }

  const run = useCallback(async (order: AdminOrder, payload: Record<string, unknown>, options: RunOptions) => {
    markBusy(order.id, true);
    const result = await post({ ...payload, orderId: order.id });
    markBusy(order.id, false);
    if (!result.ok) {
      showToast({ text: result.error ?? "Не получилось", error: true });
      return false;
    }
    if (options.patch) {
      setOrders(prev => prev.map(o => (o.id === order.id ? { ...o, ...options.patch } as AdminOrder : o)));
    }
    if (options.leaves) dropFromList(order.id);
    showToast({
      text: options.label,
      undo: options.inverse
        ? () => {
            void (async () => {
              const undone = await post({ ...options.inverse, orderId: order.id });
              if (!undone.ok) { showToast({ text: undone.error ?? "Отменить не вышло", error: true }); return; }
              setToast(null);
              void load(1, false);
            })();
          }
        : undefined,
    });
    // Счётчики и суммы среза считает сервер — после действия перечитываем их
    // в фоне, чтобы шапка не разошлась с лентой.
    void refreshCounts();
    return true;
  }, [post, showToast, dropFromList, markBusy, refreshCounts]);

  /* 🏷 «✓ Договорились» (11.11.2026): пометка гаснет, но остаётся в истории.
     Ответ сервера приносит свежие `flags`, их и кладём в строку. */
  const ackFlag = useCallback(async (order: AdminOrder, kind?: string) => {
    markBusy(order.id, true);
    const result = await post({ action: "ack-flag", orderId: order.id, ...(kind ? { kind } : {}) });
    markBusy(order.id, false);
    if (!result.ok) { showToast({ text: result.error ?? "Не получилось", error: true }); return false; }
    setOrders(prev => prev.map(o => (o.id === order.id ? { ...o, flags: result.data?.flags, flaggedAt: result.data?.flaggedAt } as AdminOrder : o)));
    if (slice === "FLAGGED" && !result.data?.flaggedAt) dropFromList(order.id);
    showToast({ text: `✓ ${order.wbCode}: договорились` });
    void refreshCounts();
    return true;
  }, [post, markBusy, showToast, slice, dropFromList, refreshCounts]);

  const complete = useCallback(async (order: AdminOrder) => {
    if (!canComplete(order)) return;
    /* Пометка не блокирует выкуп, но и не пропускает его молча: одно
       подтверждение, после которого пометки гаснут как «договорились». */
    const warn = flagsConfirmText(order);
    if (warn) {
      const ok = await askFor({ title: `Выкупить ${order.wbCode}?`, message: warn, confirmLabel: "Выкупить", input: false });
      if (ok === null) return;
      if (!(await ackFlag(order))) return;
    }
    await run(order, { action: "complete" }, {
      leaves: true,
      // Обратного действия нет намеренно: клиенту уже ушло «зачислено».
      label: `✓ ${order.wbCode} выкуплен · клиенту ушло сообщение`,
    });
  }, [run, askFor, ackFlag]);

  const restore = useCallback(async (order: AdminOrder) => {
    await run(order, { action: "restore-to-buyout" }, {
      leaves: slice === "ERROR",
      label: `↩ ${order.wbCode} вернулся в очередь выкупа`,
      inverse: { action: "set-error" },
    });
  }, [run, slice]);

  /* 🔁 «Не дошло — выкупить снова». Заказ из «Готово» возвращается в очередь
     первым и с меткой перевыкупа; причину увидит тот, кто будет выкупать. */
  const rebuy = useCallback(async (order: AdminOrder) => {
    if (!canRebuy(order)) return;
    const reason = await askFor({
      title: `Выкупить ${order.wbCode} снова`,
      message: "Заказ вернётся из «Готово» в «К выкупу» первым и с меткой «🔁 Перевыкуп». Клиенту сейчас ничего не уйдёт — «выкуплено» он получит, когда заказ закроют повторно. Прошлый аккаунт закупки останется в заметке: тот же пасс брать с другого.",
      placeholder: "Например: прислал скрин — робуксов нет",
      confirmLabel: "Вернуть к выкупу",
      input: true,
    });
    if (reason === null) return;
    if (!reason.trim()) { showToast({ text: "Причина обязательна", error: true }); return; }
    const now = new Date().toISOString();
    await run(order, { action: "rebuy", reason }, {
      leaves: slice === "DONE",
      label: `🔁 ${order.wbCode} снова в очереди выкупа — первым`,
      patch: { status: "PENDING", priorityAt: now, pendingAt: now, rebuyAt: now, rebuyReason: reason.trim(), completedAt: null },
    });
  }, [run, slice, askFor, showToast]);

  const toggleHold = useCallback(async (order: AdminOrder) => {
    if (order.heldAt) {
      await run(order, { action: "unhold" }, {
        leaves: slice === "HELD",
        label: `❄ ${order.wbCode} разморожен`,
        inverse: { action: "hold", reason: order.heldReason ?? "заморожен повторно" },
        patch: { heldAt: null, heldReason: null, manualReleaseAt: new Date().toISOString() },
      });
      return;
    }
    const reason = await askFor({
      title: `Заморозить ${order.wbCode}`,
      message: "Заказ останется на месте, но выключится из выкупа, очередей и пачки. Причина видна оператору поддержки.",
      placeholder: "Например: спор по заказу на WB",
      confirmLabel: "Заморозить",
      input: true,
    });
    if (reason === null) return;
    await run(order, { action: "hold", reason }, {
      label: `❄ ${order.wbCode} заморожен`,
      inverse: { action: "unhold" },
      patch: { heldAt: new Date().toISOString(), heldReason: reason || "не указана", manualReleaseAt: null },
    });
  }, [run, slice, askFor]);

  const setError = useCallback(async (order: AdminOrder) => {
    await run(order, { action: "set-error" }, {
      leaves: slice === "BUYOUT",
      label: `⚠ ${order.wbCode} уехал в «Починить»`,
      inverse: { action: "restore-to-buyout" },
    });
  }, [run, slice]);

  const toggleFavorite = useCallback(async (order: AdminOrder) => {
    await run(order, { action: "toggle-favorite" }, {
      label: order.isFavorite ? `${FAVORITE_MARK} ${order.wbCode} убран из избранного` : `${FAVORITE_MARK} ${order.wbCode} в избранном`,
      inverse: { action: "toggle-favorite" },
      patch: { isFavorite: !order.isFavorite },
    });
  }, [run]);

  /* ⚡ «Вперёд очереди». Порядок в ленте — это порядок работы, и до сих пор он
     целиком определялся возрастом. Кнопка не меняет ни статус, ни срез: заказ
     остаётся там же и просто уезжает наверх — на всех поверхностях сразу
     (лента телефона, обзор, выгрузка ID закупщику, автовыкуп бота). */
  const togglePriority = useCallback(async (order: AdminOrder) => {
    const on = !order.priorityAt;
    const ok = await run(order, { action: "set-priority", priority: on }, {
      label: on ? `${RAISE_MARK} ${order.wbCode} поднят — выкупать первым` : `${order.wbCode} вернулся в общую очередь`,
      inverse: { action: "set-priority", priority: !on },
      patch: { priorityAt: on ? new Date().toISOString() : null },
    });
    // Поднятый заказ обязан оказаться наверху немедленно: перезагрузка страницы
    // вернёт ровно этот порядок, и ждать её, чтобы увидеть результат, незачем.
    if (ok && on) {
      setOrders(prev => {
        const target = prev.find(o => o.id === order.id);
        return target ? [{ ...target, priorityAt: new Date().toISOString() }, ...prev.filter(o => o.id !== order.id)] : prev;
      });
      setCursor(0);
    }
  }, [run]);

  const cancelOrder = useCallback(async (order: AdminOrder) => {
    const reason = await askFor({
      title: `Отменить заказ ${order.wbCode}`,
      message: "Причина уйдёт клиенту и останется в карточке. Отменить это действие нельзя.",
      placeholder: "Причина отмены",
      confirmLabel: "Отменить заказ",
      danger: true,
      input: true,
    });
    if (reason === null) return;
    await run(order, { action: "reject", reason: reason || "не указана" }, {
      leaves: true,
      label: `✕ ${order.wbCode} отменён · клиенту ушло сообщение`,
    });
  }, [run, askFor]);

  /** Главное действие строки — одно на состояние заказа. */
  const runPrimary = useCallback(async (order: AdminOrder, price = live[gpLiveKey(order)] as LiveCheck | null) => {
    const action = primaryActionFor(order, price);
    if (!action) return;
    if (action.kind === "contact") {
      const href = contactHref(order);
      if (href) window.open(href, "_blank", "noopener");
      else showToast({ text: "У клиента нет ни @username, ни VK — писать некуда", error: true });
      return;
    }
    if (action.action === "complete") { await complete(order); return; }
    if (action.action === "restore-to-buyout") { await restore(order); return; }
    if (action.action === "unhold") { await toggleHold(order); return; }
  }, [complete, restore, toggleHold, showToast, live]);

  /* ── Выделение ────────────────────────────────────────────────────────── */

  const toggleSelect = useCallback((order: AdminOrder, index: number, range: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (range && lastClickedIndex.current !== null) {
        const [from, to] = [lastClickedIndex.current, index].sort((a, b) => a - b);
        for (let i = from; i <= to; i += 1) {
          const candidate = orders[i];
          // ❄️ Замороженный заказ не попадает в пачку даже диапазоном.
          if (candidate && !isHeld(candidate)) next.add(candidate.id);
        }
      } else if (next.has(order.id)) {
        next.delete(order.id);
      } else if (!isHeld(order)) {
        next.add(order.id);
      }
      return next;
    });
    lastClickedIndex.current = index;
  }, [orders]);

  const selectedOrders = useMemo(
    () => orders.filter(o => selected.has(o.id)),
    [orders, selected],
  );
  const selectedGross = useMemo(
    () => selectedOrders.reduce((sum, o) => sum + grossOf(o.amount), 0),
    [selectedOrders],
  );
  const completableSelected = useMemo(
    () => selectedOrders.filter(canComplete),
    [selectedOrders],
  );

  const bulkComplete = useCallback(async () => {
    if (completableSelected.length === 0) return;
    const gross = completableSelected.reduce((sum, o) => sum + grossOf(o.amount), 0);
    // 🏷 Заказы с нерешёнными пометками называем поимённо — их выкуп = «договорились».
    const flagged = completableSelected.filter(o => flagsConfirmText(o));
    const confirmed = await askFor({
      title: `Отметить выкупленными: ${completableSelected.length}`,
      message: `Пассы на ${num(gross)} R$. Каждому клиенту уйдёт сообщение о зачислении — отменить это нельзя.`
        + (flagged.length ? `\n\n🏷 С пометками: ${flagged.map(o => o.wbCode).join(", ")} — пометки погасятся как «договорились».` : ""),
      confirmLabel: `Отметить ${completableSelected.length}`,
      input: false,
    });
    if (confirmed === null) return;
    let done = 0;
    for (const order of completableSelected) {
      markBusy(order.id, true);
      if (flagsConfirmText(order)) await post({ action: "ack-flag", orderId: order.id });
      const result = await post({ action: "complete", orderId: order.id });
      markBusy(order.id, false);
      if (result.ok) { done += 1; dropFromList(order.id); }
      else showToast({ text: `${order.wbCode}: ${result.error}`, error: true });
    }
    if (done > 0) showToast({ text: `✓ Выкуплено ${done} · клиентам ушли сообщения` });
    setSelected(new Set());
    void refreshCounts();
  }, [completableSelected, askFor, post, markBusy, dropFromList, showToast, refreshCounts]);

  const bulkHold = useCallback(async () => {
    const reason = await askFor({
      title: `Заморозить заказов: ${selectedOrders.length}`,
      message: "Одна причина на всю пачку. Заказы выключатся из выкупа, но останутся на месте.",
      placeholder: "Причина заморозки",
      confirmLabel: "Заморозить",
      input: true,
    });
    if (reason === null) return;
    let done = 0;
    for (const order of selectedOrders) {
      const result = await post({ action: "hold", orderId: order.id, reason });
      if (result.ok) done += 1;
    }
    showToast({ text: `❄ Заморожено ${done}` });
    setSelected(new Set());
    void load(1, false);
  }, [selectedOrders, askFor, post, showToast, load]);

  const bulkError = useCallback(async () => {
    let done = 0;
    for (const order of selectedOrders) {
      const result = await post({ action: "set-error", orderId: order.id });
      if (result.ok) { done += 1; if (slice === "BUYOUT") dropFromList(order.id); }
    }
    showToast({ text: `⚠ В «Починить» отправлено ${done}` });
    setSelected(new Set());
    void refreshCounts();
  }, [selectedOrders, post, showToast, slice, dropFromList, refreshCounts]);

  /** ID выделенных заказов — списком для донора. */
  const copySelectedIds = useCallback(() => {
    const ids = selectedOrders.flatMap(gamepassIdsOf);
    if (ids.length === 0) { showToast({ text: "У выделенных заказов нет геймпассов", error: true }); return; }
    copyText(ids.join("\n"));
    showToast({ text: `⧉ Скопировано ID: ${ids.length}` });
  }, [selectedOrders, showToast]);

  /** Выгрузка ID всего среза — считает сервер, не загруженная страница. */
  const exportSliceIds = useCallback(async () => {
    try {
      // ✋ Из «Руками» — только то, что RBXRUBY сам не выкупит.
      const rbx = slice === "BUYOUT" && rbxSplit?.on && rbxView !== "all" ? `&rbx=${rbxView}` : "";
      const res = await fetch(`/api/admin/orders?status=${slice}&export=gamepass-ids${rbx}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Сервер ответил ${res.status}`);
      const data = await res.json();
      const items: { gamepassId: string; wbCode: string; expectedPrice: number; robloxUsername: string | null }[] = data.items ?? [];
      if (items.length === 0) { showToast({ text: "В этом срезе нечего выгружать", error: true }); return; }
      const text = items.map(item => `${item.gamepassId} · ${item.expectedPrice} R$ · ${item.wbCode}${item.robloxUsername ? ` · ${item.robloxUsername}` : ""}`).join("\n");
      copyText(text);
      showToast({ text: `↓ ${items.length} ID в буфере · ${spendText(data.totalGrossRobux ?? 0)}${data.rbxHidden ? ` · без ${data.rbxHidden}, их выкупит RBXRUBY` : ""}` });
    } catch (error) {
      showToast({ text: (error as Error).message, error: true });
    }
  }, [slice, showToast, rbxSplit, rbxView]);


  /* ── Клавиатура ───────────────────────────────────────────────────────── */

  const chord = useRef<string | null>(null);

  /* Кнопка «Найти заказ» в боковой панели открывает палитру рабочего места. */
  useEffect(() => {
    const open = () => setPaletteOpen(true);
    window.addEventListener(OPEN_PALETTE_EVENT, open);
    return () => window.removeEventListener(OPEN_PALETTE_EVENT, open);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const meta = event.metaKey || event.ctrlKey;

      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(open => !open);
        return;
      }
      // Редактор ловит Esc и ⌘↵ сам: пока он открыт, горячие клавиши ленты
      // молчат, иначе «e» в поле ника помечала бы заказ ошибкой.
      if (typing || ask || paletteOpen || splitId || editId) return;

      if (meta && event.key.toLowerCase() === "z") {
        if (undoRef.current) { event.preventDefault(); undoRef.current(); }
        return;
      }
      if (meta && event.key === "Enter") {
        if (cursorOrder) { event.preventDefault(); void complete(cursorOrder); }
        return;
      }
      if (meta) return;

      // Аккорды перехода: G + буква раздела.
      if (chord.current === "g") {
        chord.current = null;
        const routes: Record<string, string> = {
          o: "/admin/orders", b: "/admin/buyout", d: "/admin/wildberries/delivery",
          h: "/admin", u: "/admin/users", a: "/admin/activity",
        };
        const href = routes[event.key.toLowerCase()];
        if (href) { event.preventDefault(); router.push(href); return; }
      }

      switch (event.key) {
        case "j":
        case "ArrowDown":
          event.preventDefault();
          setCursor(index => Math.min(orders.length - 1, index + 1));
          return;
        case "k":
        case "ArrowUp":
          event.preventDefault();
          setCursor(index => Math.max(0, index - 1));
          return;
        case "Enter":
          if (cursorOrder) { event.preventDefault(); setOpenId(cursorOrder.id); setMode("split"); }
          return;
        case " ":
          if (cursorOrder) { event.preventDefault(); toggleSelect(cursorOrder, cursor, false); }
          return;
        case "Escape":
          event.preventDefault();
          if (createOpen) setCreateOpen(false);
          else if (helpOpen) setHelpOpen(false);
          else if (filtersOpen) setFiltersOpen(false);
          else if (openId) setOpenId(null);
          else if (selected.size > 0) setSelected(new Set());
          return;
        case "?":
          event.preventDefault();
          setHelpOpen(open => !open);
          return;
        case "g":
          chord.current = "g";
          setTimeout(() => { chord.current = null; }, 1200);
          return;
        default:
          break;
      }

      const key = event.key.toLowerCase();
      // `I` — правка (Изменить). `E` занята «пометить ошибкой», и путать их нельзя.
      if (key === "i" && cursorOrder) { event.preventDefault(); setEditId(cursorOrder.id); return; }
      // `M` — 📨 инструкция покупателю (Message): досье рядом и форма раскрыта.
      if (key === "m" && cursorOrder) {
        event.preventDefault();
        setOpenId(cursorOrder.id); setMode("split");
        setInstruct({ id: cursorOrder.id, n: Date.now() });
        return;
      }
      if (key === "r" && cursorOrder?.status === "ERROR") { event.preventDefault(); void restore(cursorOrder); return; }
      if (key === "f" && cursorOrder) { event.preventDefault(); void toggleHold(cursorOrder); return; }
      if (key === "e" && cursorOrder) { event.preventDefault(); void setError(cursorOrder); return; }
      if (key === "p" && cursorOrder) { event.preventDefault(); void togglePriority(cursorOrder); return; }
      if (key === "s" && cursorOrder) {
        event.preventDefault();
        if (SPLITTABLE.includes(cursorOrder.status)) setSplitId(cursorOrder.id);
        else showToast({ text: `Заказ в статусе ${cursorOrder.status} не разбить`, error: true });
        return;
      }
      if (key === "c" && cursorOrder) {
        event.preventDefault();
        if (event.shiftKey) { copyText(cursorOrder.wbCode); showToast({ text: `⧉ ${cursorOrder.wbCode}` }); return; }
        const copyButton = document.querySelector<HTMLButtonElement>(`[data-copy-order="${CSS.escape(cursorOrder.id)}"]`);
        if (copyButton) { copyButton.click(); return; }
        const ids = gamepassIdsOf(cursorOrder);
        if (ids.length === 0) { showToast({ text: "У заказа нет геймпасса", error: true }); return; }
        copyText(ids.join("\n"));
        showToast({ text: ids.length > 1 ? `⧉ ${ids.length} ID пассов` : `⧉ ${ids[0]}` });
        return;
      }
      const sliceIndex = ["1", "2", "3", "4"].indexOf(event.key);
      if (sliceIndex >= 0) {
        event.preventDefault();
        setSlice(SLICE_META[sliceIndex].key);
        setNarrow({});
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [orders, cursor, cursorOrder, openId, selected, ask, paletteOpen, filtersOpen, helpOpen, createOpen, splitId, editId,
      complete, restore, toggleHold, setError, togglePriority, toggleSelect, showToast, router]);

  // Курсор клавиатуры не должен уезжать за экран.
  useEffect(() => {
    const node = document.querySelector<HTMLElement>(`[data-order-index="${cursor}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  /* ── Сужение из полосы среза ──────────────────────────────────────────── */

  const toggleNarrow = useCallback((patch: Narrow) => {
    setNarrow(prev => {
      const next = { ...prev };
      for (const [key, value] of Object.entries(patch) as [keyof Narrow, string | number | null][]) {
        next[key] = prev[key] === value ? null : (value as never);
      }
      return next;
    });
  }, []);

  const narrowChips = useMemo(() => {
    const chips: { label: string; clear: () => void }[] = [];
    // Поиск живёт в палитре, но заказ мог быть открыт по старой ссылке `?q=` —
    // тогда запрос обязан быть виден и сниматься одним нажатием.
    if (query.trim()) chips.push({ label: `поиск «${query.trim()}»`, clear: () => setQuery("") });
    if (narrow.lane) chips.push({ label: LANE_META[narrow.lane as LaneId]?.label ?? narrow.lane, clear: () => setNarrow(n => ({ ...n, lane: null })) });
    if (narrow.age) {
      const bucket = currentSlice?.age.buckets.find(b => b.id === narrow.age);
      chips.push({ label: bucket ? `возраст ${bucket.label}` : "возраст", clear: () => setNarrow(n => ({ ...n, age: null })) });
    }
    if (narrow.amount) chips.push({ label: `${num(narrow.amount)} R$`, clear: () => setNarrow(n => ({ ...n, amount: null })) });
    if (narrow.blocked) {
      const labels: Record<string, string> = {
        regional: "рег. цена", split: "разбитые", nogp: "без геймпасса",
        silent: "молчат: бот отправил 3 из 3", unreached: "не дошло ни одно напоминание",
      };
      chips.push({ label: labels[narrow.blocked] ?? narrow.blocked, clear: () => setNarrow(n => ({ ...n, blocked: null })) });
    }
    return chips;
  }, [narrow, currentSlice, query]);

  /* ── Рендер ───────────────────────────────────────────────────────────── */

  // Две панели — только там, где для них есть ширина. На телефоне досье
  // открывается поверх ленты, а «Таблицы» просто нет.
  const twoPane = (!fullList || mode === "split") && !isPhone;
  const showDossier = !!openOrder && (!fullList || mode === "split" || isPhone);
  const split = twoPane || showDossier;
  const asCards = !fullList || isPhone || mode === "split";

  return (
    <div className={styles.workspace} data-density={density}>
      <div className={styles.queueHead}><h1>Заказы <span>{total}</span></h1>
        <input type="search" aria-label="Найти заказ" placeholder="Код, ник или пасс" value={query} onChange={e=>{setQuery(e.target.value);setOpenId(null);setSlice("ALL");setNarrow({});}}/>
        <button type="button" className={styles.chip} onClick={()=>setFiltersOpen(true)}>Фильтры</button>
        <button type="button" className={styles.chip} aria-pressed={fullList} onClick={()=>setFullList(v=>!v)}>{fullList ? "Компактно" : "Подробно"}</button>
        <button type="button" className={styles.chipPrimary} onClick={()=>setCreateOpen(true)}>＋ Новый заказ</button>
      </div>
      <div className={styles.quickTabs} role="group" aria-label="Очереди заказов">
        {["Все","Разбор","Готовы","Авто"].map((label,i)=><button type="button" key={label}
          aria-pressed={[slice==="ALL",slice==="ATTENTION",slice==="BUYOUT" && rbxView==="manual",slice==="BUYOUT" && rbxView==="auto"][i]}
          onClick={()=>{setQuery("");setSlice(i===0?"ALL":i===1?"ATTENTION":"BUYOUT");setNarrow({});setRbxView(i===3?"auto":"manual");setOpenId(null);}}>{label}</button>)}
      </div>
      {fullList && <>
      <header className={styles.bar}>
        <div className={styles.slices} role="tablist" aria-label="Срезы заказов">
          {SLICE_META.map(item => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={slice === item.key}
              title={item.hint}
              className={`${styles.slice} ${slice === item.key ? styles.sliceOn : ""}`}
              onClick={() => { setSlice(item.key); setNarrow({}); }}
            >
              {item.key !== "BUYOUT" && <i style={{ background: TONE_COLOR[item.tone] }} />}
              {item.label}
              {counts[item.key] != null && <b>{num(counts[item.key])}</b>}
            </button>
          ))}
        </div>

        <span className={styles.spacer} />

        <button type="button" className={styles.chip} onClick={() => setPaletteOpen(true)}>
          🔍 Поиск <kbd>⌘K</kbd>
        </button>
        <button
          type="button"
          className={`${styles.chip} ${EXTRA_TABS.some(t => t.key === slice) ? styles.chipOn : ""}`}
          onClick={() => setFiltersOpen(true)}
        >
          Фильтры
        </button>
        <div className={`${styles.seg} ${styles.barDesktopOnly}`} role="group" aria-label="Режим списка">
          <button type="button" className={mode === "table" ? styles.segOn : ""} onClick={() => setMode("table")}>Таблица</button>
          <button type="button" className={mode === "split" ? styles.segOn : ""} onClick={() => setMode("split")} title="Список слева, досье заказа справа">Список</button>
        </div>
        <button
          type="button"
          className={`${styles.chip} ${styles.barDesktopOnly}`}
          onClick={() => setDensity(d => (d === "cozy" ? "compact" : "cozy"))}
        >
          {density === "cozy" ? "Просторно" : "Плотно"}
        </button>

      </header>

      {currentSlice && (
        <SliceStrip
          slice={currentSlice}
          sliceKey={slice as SliceKey}
          today={slices?.today ?? { done: 0, doneSum: 0, arrived: 0 }}
          narrow={narrow}
          loadedAt={loadedAt}
          onNarrow={toggleNarrow}
          onExport={exportSliceIds}
          onRefresh={() => void load(1, false)}
        />
      )}

      </>}
      {/* ❄️ Подвкладки «Заморожены» по причине (30.10.2026). */}
      {slice === "HELD" && !query.trim() && (
        <div className={styles.narrowRow} role="group" aria-label="Причина заморозки">
          <span>Причина:</span>
          <button type="button" className={`${styles.chip} ${!narrow.held ? styles.chipOn : ""}`}
            aria-pressed={!narrow.held} onClick={() => setNarrow(n => ({ ...n, held: null }))}>
            Все
          </button>
          {HOLD_KINDS.map(kind => (
            <button key={kind} type="button" title={HOLD_KIND_META[kind].hint}
              className={`${styles.chip} ${narrow.held === kind ? styles.chipOn : ""}`}
              aria-pressed={narrow.held === kind}
              onClick={() => setNarrow(n => ({ ...n, held: n.held === kind ? null : kind }))}>
              {HOLD_KIND_META[kind].icon} {HOLD_KIND_META[kind].label} <b>{heldKinds?.[kind] ?? 0}</b>
            </button>
          ))}
        </div>
      )}

      {narrowChips.length > 0 && (
        <div className={styles.narrowRow}>
          <span>Сужено:</span>
          {narrowChips.map(chip => (
            <button key={chip.label} type="button" className={styles.narrowChip} onClick={chip.clear}>
              {chip.label} ✕
            </button>
          ))}
          <button type="button" className={styles.chip} onClick={() => setNarrow({})}>Снять всё</button>
        </div>
      )}

      {/* ⚡ «Первым делом» — тот же блок, что на «Обзоре»: поднятый или
          возвращённый на перевыкуп заказ обязан быть виден и здесь, а не только
          местом в ленте. При поиске и сужении его нет: там ищут конкретное. */}
      {fullList && slice === "BUYOUT" && !query.trim() && narrowChips.length === 0 && (
        <div style={{ marginBottom: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          <FirstInLinePanel
            refreshSignal={firstSignal}
            onOpenOrder={order => {
              if (orders.some(o => o.id === order.id)) { setOpenId(order.id); setMode("split"); }
              else setQuery(order.wbCode);
            }}
            onChanged={() => { void load(1, false); void refreshCounts(); }}
            onToast={(text, error) => showToast({ text, error })}
          />
        </div>
      )}

      {/* ✋/🤖 Кто выкупает (30.11.2026): по умолчанию — только то, что RBXRUBY сам не возьмёт. */}
      {fullList && rbxActive && rbxSplit && (
        <div className={styles.rbxSplit} role="group" aria-label="Кто выкупает">
          {([
            ["manual", "✋ Руками", rbxSplit.manual, "RBXRUBY их не выкупит — берите эти"],
            ["auto", "🤖 RBXRUBY сам", rbxSplit.auto, `Выкупит автовыкуп; нет продавца ${rbxSplit.afterH}+ ч — перейдут к вам`],
            ["all", "Все", rbxSplit.manual + rbxSplit.auto, "Вся очередь"],
          ] as const).map(([id, label, n, title]) => (
            <button key={id} type="button" aria-pressed={rbxView === id} title={title}
              className={rbxView === id ? styles.rbxOn : undefined} onClick={() => setRbxView(id)}>
              {label} <b>{num(n)}</b>
            </button>
          ))}
        </div>
      )}

      <div className={styles.panes} data-split={split ? "1" : "0"}>
        <div className={styles.listPane}>
          {!asCards && (
            <div className={styles.thead} aria-hidden="true">
              <span />
              <span>Ист.</span>
              <span>Код ВБ</span>
              <span>Ник Roblox</span>
              <span>Клиент</span>
              <span style={{ textAlign: "right" }}>Грязные</span>
              <span style={{ textAlign: "right" }}>Чистые</span>
              <span>Возр.</span>
              <span>Проверка пасса</span>
              <span>ID пасса</span>
              <span />
            </div>
          )}

          {loading && orders.length === 0 && <div className={styles.loading}>Загружаем очередь…</div>}

          {!loading && orders.length === 0 && (
            /* Пустой экран — место, где человек решает «сломалось или пусто».
               При поиске или сужении «срез пуст» было бы неправдой. */
            rbxActive && rbxView === "manual" && narrowChips.length === 0 && (rbxSplit?.auto ?? 0) > 0 ? (
              <div className={styles.empty}>
                <strong>Руками выкупать нечего</strong>
                {`Остальные ${num(rbxSplit?.auto ?? 0)} RBXRUBY выкупит сам.`}
                <button type="button" className={styles.btn} style={{ marginTop: 10 }} onClick={() => setRbxView("auto")}>Показать их</button>
              </div>
            ) : narrowChips.length > 0 ? (
              <div className={styles.empty}>
                <strong>По этому отбору заказов нет</strong>
                {`Отбор: ${narrowChips.map(chip => chip.label).join(", ")}. В самом срезе заказы могут быть.`}
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  style={{ marginTop: 10 }}
                  onClick={() => { setNarrow({}); setQuery(""); }}
                >Снять отбор</button>
              </div>
            ) : (
              <div className={styles.empty}>
                <strong>{slice === "BUYOUT" ? "Очередь выкупа пуста" : "В этом срезе пусто"}</strong>
                {slices?.today ? `Сегодня выкуплено ${slices.today.done} на ${num(slices.today.doneSum)} R$` : "Ничего не ждёт разбора"}
              </div>
            )
          )}

          {!asCards
            ? orders.map((order, index) => (
                <OrderRow
                  key={order.id}
                  order={order}
                  index={index}
                  live={live[gpLiveKey(order)]}
                  packDupIn={packDup.get(order.id) ?? null}
                  selected={selected.has(order.id)}
                  cursor={cursor === index}
                  open={openId === order.id}
                  busy={busy.has(order.id)}
                  leaving={leaving.has(order.id)}
                  onSelect={toggleSelect}
                  onOpen={() => { setCursor(index); setOpenId(order.id); setMode("split"); }}
                  onPrimary={() => void runPrimary(order)}
                  onPriority={() => void togglePriority(order)}
                  onEdit={() => { setCursor(index); setEditId(order.id); }}
                  onCopyIds={() => {
                    const ids = gamepassIdsOf(order);
                    if (ids.length === 0) { showToast({ text: "У заказа нет геймпасса", error: true }); return; }
                    copyText(ids.join("\n"));
                    showToast({ text: ids.length > 1 ? `⧉ ${ids.length} ID пассов` : `⧉ ${ids[0]}` });
                  }}
                />
              ))
            : (
              <div className={styles.cards}>
                {orders.map((order, index) => (
                  <QueueCard compact={!fullList}
                    key={order.id}
                    order={order}
                    index={index}
                    live={live[gpLiveKey(order)]}
                    packDupIn={packDup.get(order.id) ?? null}
                    selected={selected.has(order.id)}
                    cursor={cursor === index}
                    open={openId === order.id}
                    busy={busy.has(order.id)}
                    leaving={leaving.has(order.id)}
                    onOpen={() => { setCursor(index); setOpenId(order.id); setMode("split"); }}
                    onPrimary={() => void runPrimary(order)}
                    onEdit={() => { setCursor(index); setEditId(order.id); }}
                    onPriority={() => void togglePriority(order)}
                  />
                ))}
              </div>
            )}

          {page < pages && (
            <div className={styles.more}>
              <button type="button" className={styles.chip} onClick={() => void load(page + 1, true)} disabled={loading}>
                {loading ? "Грузим…" : `Показать ещё · всего ${num(total)}`}
              </button>
            </div>
          )}
        </div>

        {showDossier && openOrder && (
          <OrderDossier key={openOrder.id}
            order={openOrder}
            live={live[gpLiveKey(openOrder)]}
            packDupIn={packDup.get(openOrder.id) ?? null}
            onClose={() => setOpenId(null)}
            onPrimary={price => void runPrimary(openOrder, price ?? null)}
            onHold={() => void toggleHold(openOrder)}
            onAckFlag={(kind) => void ackFlag(openOrder, kind)}
            onError={() => void setError(openOrder)}
            onFavorite={() => void toggleFavorite(openOrder)}
            onPriority={() => void togglePriority(openOrder)}
            onCancel={() => void cancelOrder(openOrder)}
            onRebuy={() => void rebuy(openOrder)}
            onSplit={(preselect) => { setSplitSeed(preselect ?? null); setSplitId(openOrder.id); }}
            onEdit={() => setEditId(openOrder.id)}
            onToast={(text, error) => showToast({ text, error })}
            onChanged={() => void load(1, false)}
            initialTool={initialTool === "nick" && openOrder.id === initialOrderId ? "nick" : null}
            instructSignal={instruct?.id === openOrder.id ? instruct.n : undefined}
          />
        )}

        {twoPane && !openOrder && <OrderAside/>}
      </div>

      {selected.size > 0 && (
        <div className={styles.bulk} role="region" aria-label="Действия над выделенными заказами">
          <span className={styles.bulkCount}>Выбрано {selected.size}</span>
          <span className={styles.bulkSum}>{spendText(selectedGross)} · готовы к выкупу {completableSelected.length}</span>
          <span className={styles.spacer} />
          <button type="button" className={styles.mini} onClick={copySelectedIds}>⧉ ID пассов</button>
          <button type="button" className={styles.mini} onClick={() => void bulkHold()}>❄ Заморозить</button>
          <button type="button" className={styles.mini} onClick={() => void bulkError()}>⚠ В «Починить»</button>
          <button
            type="button"
            className={`${styles.mini} ${styles.miniPrimary}`}
            onClick={() => void bulkComplete()}
            disabled={completableSelected.length === 0}
          >
            ✓ Выкуплено ×{completableSelected.length}
          </button>
          <button type="button" className={styles.miniQuiet + " " + styles.mini} onClick={() => setSelected(new Set())} aria-label="Снять выделение">✕</button>
        </div>
      )}

      {toast && (
        <div className={`${styles.toast} ${toast.error ? styles.toastError : ""}`} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" className={styles.toastUndo} onClick={toast.undo}>Отменить ⌘Z</button>
          )}
        </div>
      )}

      {ask && (
        <div className={styles.paletteBackdrop} onMouseDown={event => event.target === event.currentTarget && closeAsk(null)}>
          <div className={styles.ask} role="dialog" aria-modal="true">
            <h3>{ask.title}</h3>
            {ask.message && <p style={{ whiteSpace: "pre-line" }}>{ask.message}</p>}
            {ask.input && (
              <input
                autoFocus
                value={askValue}
                placeholder={ask.placeholder}
                onChange={event => setAskValue(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter") closeAsk(askValue); if (event.key === "Escape") closeAsk(null); }}
              />
            )}
            <div className={styles.askActions}>
              <button type="button" className={styles.btn} onClick={() => closeAsk(null)}>Отмена</button>
              <button
                type="button"
                className={`${styles.btn} ${ask.danger ? "" : styles.btnPrimary}`}
                style={ask.danger ? { color: "#ffc0ba", borderColor: "rgba(255,107,96,.45)" } : undefined}
                autoFocus={!ask.input}
                onClick={() => closeAsk(ask.input ? askValue : "")}
              >
                {ask.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {filtersOpen && (
        <div className={styles.paletteBackdrop} onMouseDown={event => event.target === event.currentTarget && setFiltersOpen(false)}>
          <div className={styles.ask} role="dialog" aria-modal="true" aria-label="Фильтры">
            <h3>Фильтры</h3>
            <p>Всё, что не является ежедневной работой. Выбор заменяет срез.</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {EXTRA_TABS.map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  className={`${styles.chip} ${slice === tab.key ? styles.chipOn : ""}`}
                  onClick={() => { setSlice(tab.key); setNarrow({}); setFiltersOpen(false); }}
                >
                  {tab.label}
                  {counts[tab.key] != null && <b style={{ opacity: .6 }}>{num(counts[tab.key])}</b>}
                </button>
              ))}
            </div>
            <div className={styles.askActions}>
              <button type="button" className={styles.btn} onClick={() => setFiltersOpen(false)}>Закрыть</button>
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div className={styles.paletteBackdrop} onMouseDown={event => event.target === event.currentTarget && setHelpOpen(false)}>
          <div className={styles.ask} role="dialog" aria-modal="true" aria-label="Клавиатура">
            <h3>Клавиатура</h3>
            <p>Безопасное — одной клавишей, необратимое — с модификатором.</p>
            <div style={{ display: "grid", gap: 7, fontSize: 13.5 }}>
              {[
                ["J / K", "следующий и предыдущий заказ"],
                ["↵", "открыть досье рядом со списком"],
                ["Space", "выделить для пачки"],
                ["⌘ ↵", "отметить выкупленным"],
                ["R", "вернуть к выкупу"],
                ["E", "пометить ошибкой"],
                ["P", "↑ поднять / опустить"],
                ["F", "заморозить / разморозить"],
                ["M", "📨 отправить покупателю инструкцию или её часть"],
                ["S", "разбить выкуп на несколько пассов"],
                ["C", "скопировать ID геймпасса"],
                ["⇧ C", "скопировать код ВБ"],
                ["⌘ Z", "отменить последнее действие"],
                ["1…4", "переключить срез"],
                ["⌘ K", "поиск и команды"],
                ["G затем O / B / D", "перейти в Заказы / Выкуп / Доставку"],
                ["?", "эта шпаргалка"],
              ].map(([keys, what]) => (
                <div key={keys} style={{ display: "flex", gap: 12 }}>
                  <b style={{ minWidth: 132, fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12.5 }}>{keys}</b>
                  <span style={{ color: "var(--o-muted)" }}>{what}</span>
                </div>
              ))}
            </div>
            <div className={styles.askActions}>
              <button type="button" className={styles.btn} onClick={() => setHelpOpen(false)}>Понятно</button>
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <NewOrderDialog
          onClose={() => setCreateOpen(false)}
          onCreated={() => { setCreateOpen(false); void load(1, false); }}
          onToast={(text, error) => showToast({ text, error })}
        />
      )}

      {splitOrder && (
        <SplitDialog
          order={splitOrder}
          preselect={splitSeed}
          onClose={() => { setSplitId(null); setSplitSeed(null); }}
          onChanged={() => void load(1, false)}
          onToast={(text, error) => showToast({ text, error })}
        />
      )}

      {editOrder && (
        <OrderEditor
          order={editOrder}
          onClose={() => setEditId(null)}
          onSaved={({ changes, notified }) => {
            setEditId(null);
            showToast({
              text: `${editOrder.wbCode}: ${changes.join(", ") || "сохранено"}`
                + (notified ? ` · клиент оповещён (${notified.toUpperCase()})` : ""),
            });
            void load(1, false);
            void refreshCounts();
          }}
          onToast={(text, error) => showToast({ text, error })}
          /* Пассы ника и разбивка живут в досье — правка их только открывает,
             чтобы меню инструментов было одним и тем же везде. */
          onTool={id => {
            setOpenId(editOrder.id);
            setMode("split");
            if (id === "split") setSplitId(editOrder.id);
          }}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          slice={slice}
          cursorOrder={cursorOrder}
          onClose={() => setPaletteOpen(false)}
          onOpenOrder={id => { setOpenId(id); setMode("split"); setPaletteOpen(false); }}
          onSlice={next => { setSlice(next); setNarrow({}); setPaletteOpen(false); }}
          onCommand={async command => {
            setPaletteOpen(false);
            if (command === "export") await exportSliceIds();
            if (command === "complete" && cursorOrder) await complete(cursorOrder);
            if (command === "hold" && cursorOrder) await toggleHold(cursorOrder);
            if (command === "copy-id" && cursorOrder) {
              const copyButton = document.querySelector<HTMLButtonElement>(`[data-copy-order="${CSS.escape(cursorOrder.id)}"]`);
              if (copyButton) { copyButton.click(); return; }
              const ids = gamepassIdsOf(cursorOrder);
              if (ids.length > 0) { copyText(ids.join("\n")); showToast({ text: `⧉ ${ids.join(", ")}` }); }
            }
            if (command === "split" && cursorOrder) setSplitId(cursorOrder.id);
            if (command === "edit" && cursorOrder) setEditId(cursorOrder.id);
            if (command === "priority" && cursorOrder) await togglePriority(cursorOrder);
            if (command === "help") setHelpOpen(true);
          }}
        />
      )}
    </div>
  );
}

/* ── Полоса среза ─────────────────────────────────────────────────────────── */

function SliceStrip({
  slice, sliceKey, today, narrow, loadedAt, onNarrow, onExport, onRefresh,
}: {
  slice: OrderSlice;
  sliceKey: SliceKey;
  today: { done: number; doneSum: number; arrived: number };
  narrow: Narrow;
  loadedAt: number | null;
  onNarrow: (patch: Narrow) => void;
  onExport: () => void;
  onRefresh: () => void;
}) {
  const laneTotal = Math.max(1, slice.lanes.reduce((sum, lane) => sum + lane.gross, 0));
  const maxBucket = Math.max(1, ...slice.age.buckets.map(bucket => bucket.count));
  const queueDelta = today.arrived - today.done;

  return (
    <div className={styles.strip}>
      <div className={styles.cell}>
        <div className={styles.cellKey}>
          Деньги среза
          <button type="button" className={styles.refresh} onClick={onRefresh}>
            {loadedAt ? `обновлено ${new Date(loadedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })} ⟳` : "⟳"}
          </button>
        </div>
        <div className={styles.cellBig}>{num(slice.gross)}<small>R$ спишется</small></div>
        <div className={styles.cellSub}>{clientsText(slice.clean)} · {num(slice.orders)} заказов</div>
      </div>

      <div className={styles.cell}>
        <div className={styles.cellKey}>Откуда</div>
        <div className={styles.lanes}>
          {slice.lanes.map(lane => (
            <i
              key={lane.id}
              style={{ flex: Math.max(1, Math.round((lane.gross / laneTotal) * 100)), background: TONE_COLOR[LANE_META[lane.id].tone] }}
            />
          ))}
        </div>
        <div className={styles.laneLegend}>
          {slice.lanes.map(lane => (
            <button
              key={lane.id}
              type="button"
              onClick={() => onNarrow({ lane: lane.id })}
              style={narrow.lane === lane.id ? { color: "#fff" } : undefined}
            >
              <i style={{ background: TONE_COLOR[LANE_META[lane.id].tone] }} />
              {LANE_META[lane.id].label} <b>{lane.orders}</b>
            </button>
          ))}
        </div>
      </div>

      {sliceKey === "AWAITING_LINK" ? (
        /* «Ждут ссылку» держит не сервер, а тишина. Что важно здесь — где бот
           уже сдался: дальше заказ сам не сдвинется никогда (P1.2, 19.10). */
        <div className={styles.cell}>
          <div className={styles.cellKey}>Кого дожимать руками</div>
          <div className={styles.cellBig}>{num(slice.silent + slice.unreached)}<small>из {num(slice.orders)}</small></div>
          <div className={styles.tags}>
            <button type="button" className={`${styles.tag} ${styles.tagAmber} ${narrow.blocked === "silent" ? styles.tagOn : ""}`} onClick={() => onNarrow({ blocked: "silent" })} title="Бот отправил все три напоминания и замолчал">
              🫥 {slice.silent} молчат
            </button>
            {slice.unreached > 0 && (
              <button type="button" className={`${styles.tag} ${styles.tagRed} ${narrow.blocked === "unreached" ? styles.tagOn : ""}`} onClick={() => onNarrow({ blocked: "unreached" })} title="За сутки не ушло ни одного напоминания — покупатель недостижим">
                📵 {slice.unreached} не дошло
              </button>
            )}
          </div>
        </div>
      ) : (
      <div className={styles.cell}>
        <div className={styles.cellKey}>Что мешает</div>
        <div className={styles.cellBig}>{num(slice.ready)}<small>готовы из {num(slice.orders)}</small></div>
        <div className={styles.tags}>
          {slice.blocked.regional > 0 && (
            <button type="button" className={`${styles.tag} ${styles.tagRed} ${narrow.blocked === "regional" ? styles.tagOn : ""}`} onClick={() => onNarrow({ blocked: "regional" })}>
              🌍 {slice.blocked.regional} рег. цена
            </button>
          )}
          {slice.blocked.splitPartial > 0 && (
            <button type="button" className={`${styles.tag} ${narrow.blocked === "split" ? styles.tagOn : ""}`} onClick={() => onNarrow({ blocked: "split" })}>
              🧩 {slice.blocked.splitPartial} разбит
            </button>
          )}
          {slice.blocked.noGamepass > 0 && (
            <button type="button" className={`${styles.tag} ${styles.tagAmber} ${narrow.blocked === "nogp" ? styles.tagOn : ""}`} onClick={() => onNarrow({ blocked: "nogp" })}>
              ⚠ {slice.blocked.noGamepass} без пасса
            </button>
          )}
          {slice.blocked.regional + slice.blocked.splitPartial + slice.blocked.noGamepass === 0 && (
            <span className={styles.tag}>ничего не держит</span>
          )}
        </div>
      </div>
      )}

      <div className={styles.cell}>
        <div className={styles.cellKey}>Что горит</div>
        <div className={styles.hist}>
          {slice.age.buckets.map((bucket, index) => (
            <button key={bucket.id} type="button" onClick={() => onNarrow({ age: bucket.id })} title={`${bucket.label}: ${bucket.count}`}>
              <b>{bucket.count}</b>
              <i
                style={{
                  height: `${Math.max(3, Math.round((bucket.count / maxBucket) * 26))}px`,
                  background: index >= 2 ? (index === 3 ? "var(--o-red)" : "var(--o-orange)") : "var(--o-green)",
                  opacity: narrow.age && narrow.age !== bucket.id ? .4 : 1,
                }}
              />
              <span>{bucket.label}</span>
            </button>
          ))}
        </div>
        <div className={styles.cellSub}>
          {slice.age.oldestCode ? <>старейший <b>{slice.age.oldestCode}</b> · {fmtAge(slice.age.oldestAt)}</> : "очередь ровная"}
        </div>
      </div>

      <div className={styles.cell}>
        <div className={styles.cellKey}>День</div>
        <div className={styles.cellBig}>{num(today.done)}<small>выкуплено на {num(today.doneSum)} R$</small></div>
        <div className={styles.cellSub}>
          пришло <b>{num(today.arrived)}</b> · очередь{" "}
          <b style={{ color: queueDelta <= 0 ? "var(--o-green)" : "var(--o-orange)" }}>
            {queueDelta > 0 ? `+${queueDelta}` : queueDelta}
          </b>
        </div>
        {(sliceKey === "BUYOUT" || sliceKey === "ERROR") && (
          <button type="button" className={styles.tag} style={{ marginTop: 8 }} onClick={onExport}>
            ↓ Выгрузить ID · {num(slice.exportable)}
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Строка таблицы ───────────────────────────────────────────────────────── */

function OrderRow({
  order, index, live, packDupIn, selected, cursor, open, busy, leaving, onSelect, onOpen, onPrimary, onPriority, onCopyIds, onEdit,
}: {
  order: AdminOrder;
  index: number;
  live?: LiveCheck;
  packDupIn?: string | null;
  selected: boolean;
  cursor: boolean;
  open: boolean;
  busy: boolean;
  leaving: boolean;
  onSelect: (order: AdminOrder, index: number, range: boolean) => void;
  onOpen: () => void;
  onPrimary: () => void;
  onPriority: () => void;
  onCopyIds: () => void;
  onEdit: () => void;
}) {
  const lane = laneOf(order);
  const flag = orderFlag(order, live, order.remindersSent ?? 0, { splitProgress: true, packDupIn });
  const action = primaryActionFor(order, live);
  const basis = ageBasis(order);
  const wait = waitSplit(order);
  const ids = gamepassIdOf(order);
  const parts = order.splitGamepasses ?? [];

  return (
    <div
      data-order-index={index}
      className={[
        styles.row,
        order.priorityAt ? styles.rowPriority : "",
        // ✨ RBXRUBY выкупит прямо сейчас под баланс — мягко мерцает (30.11.2026).
        order.rbx?.now ? RB_BUYNOW : "",
        selected ? styles.rowSelected : "",
        cursor ? styles.rowCursor : "",
        open ? styles.rowOpen : "",
        busy ? styles.rowBusy : "",
        leaving ? styles.rowLeaving : "",
      ].filter(Boolean).join(" ")}
    >
      <button
        type="button"
        aria-label={selected ? "Убрать из пачки" : "Добавить в пачку"}
        className={`${styles.check} ${selected ? styles.checkOn : ""}`}
        onClick={event => onSelect(order, index, event.shiftKey)}
        disabled={isHeld(order)}
        title={isHeld(order) ? "Замороженный заказ в пачку не попадает" : undefined}
      >
        ✓
      </button>
      <span className={styles.lane} style={{ color: TONE_COLOR[LANE_META[lane].tone] }}>{LANE_META[lane].label}</span>
      <button type="button" className={styles.code} onClick={onOpen}>
        {/* ⚡ стоит у кода, а не в конце строки: место в очереди — свойство
            заказа, и искать его глазами по правому краю неудобно. */}
        {order.priorityAt && !isClosed(order) && <i className={styles.prio} title="Поднят — выкупать первым"><RaiseIcon size={14} on /></i>}
        {order.isFavorite && <i className={styles.fav} title="В избранном"><FavoriteIcon size={14} on /></i>}
        {order.wbCode}
        {order.risk?.basket && <small style={{ marginLeft: 6 }}><BasketChip risk={order.risk} /></small>}
      </button>
      <button type="button" className={`${styles.nick} ${!order.robloxUsername && order.probableNick ? styles.nickProbable : ""}`} onClick={onOpen}>
        {order.robloxUsername ?? order.probableNick ?? "ник не указан"}
        {/* Под ником — главное по заказу: заметка или слова покупателя, и строка «у клиента». */}
        <Headline order={order} />
        <ClientLine order={order} />
      </button>
      <span className={styles.client}>{clientLabel(order)}</span>
      <span className={styles.money}>{num(grossOf(order.amount))}<small>R$</small></span>
      <span className={styles.moneyDim}>{num(order.amount)}</span>
      {/* ⏱ «Кольцо в эстафете» (30.11.2026): у покупателя — капсулой, у нас — кольцом. */}
      {wait.state !== "none"
        ? <span className={styles.age}><WaitRelay split={wait} size={44} fontSize={12} /></span>
        : <span className={styles.age} style={{ color: TONE_COLOR[ageTone(basis)] }}>{fmtAge(basis)}</span>}
      {/* 🏷 Сигналы (пометки, заморозка) — первыми в колонке «что с заказом»:
          это и есть его состояние, а не приписка к коду. */}
      <span className={styles.flag} style={{ color: flag ? TONE_COLOR[flag.tone] : "var(--o-muted)" }} title={flag?.text}>
        <StatusIcon order={order} />
        <StateWord order={order} />
        {order.heldAt || (!flag && orderStateWord(order)) ? null : (flag?.text ?? "—")}
        {order.rbx?.label && <small className={order.rbx.auto ? styles.rbxMarkAuto : styles.rbxMark}>{order.rbx.auto ? "🤖 " : "руками: "}{order.rbx.label}</small>}
      </span>
      <span className={styles.gpid}>{parts.length > 0 ? `${parts.length} ID пассов` : ids ?? "—"}</span>
      <span className={styles.rowActions}>
        {action && (
          <button
            type="button"
            className={`${styles.mini} ${action.tone === "green" ? styles.miniPrimary : action.tone === "ice" ? styles.miniIce : styles.miniBlue}`}
            onClick={onPrimary}
          >
            {action.icon} {action.label}
          </button>
        )}
        {(ids || parts.length > 0) && (
          <button type="button" className={`${styles.mini} ${styles.miniQuiet}`} onClick={onCopyIds} aria-label="Скопировать ID геймпасса">⧉</button>
        )}
        {!isHeld(order) && !isClosed(order) && (
          <button
            type="button"
            className={`${styles.mini} ${order.priorityAt ? styles.miniPrio : styles.miniQuiet}`}
            onClick={onPriority}
            title={order.priorityAt ? "Опустить в общую очередь (P)" : "Поднять — выкупать первым (P)"}
            aria-label={order.priorityAt ? "Опустить в общую очередь" : "Поднять — выкупать первым"}
            aria-pressed={Boolean(order.priorityAt)}
          >
            <RaiseIcon size={15} on={Boolean(order.priorityAt)} />
          </button>
        )}
        {/* ✎ — правка. Стоит в каждой строке намеренно: дописать ник или ID
            пасса приходится чаще, чем открывать досье. */}
        <button
          type="button"
          className={`${styles.mini} ${styles.miniQuiet}`}
          onClick={onEdit}
          title="Правка: ник, геймпасс, номинал, заметка (I)"
          aria-label={`Править заказ ${order.wbCode}`}
        >
          <SlidersHorizontal size={16} />
        </button>
        <button type="button" className={`${styles.mini} ${styles.miniQuiet}`} onClick={onOpen} aria-label="Открыть досье">›</button>
      </span>
    </div>
  );
}

/* ── Карточка очереди ─────────────────────────────────────────────────────── */

function QueueCard({
  compact, order, index, live, packDupIn, selected, cursor, open, busy, leaving, onOpen, onPrimary, onPriority, onEdit,
}: {
  compact: boolean;
  order: AdminOrder;
  index: number;
  live?: LiveCheck;
  packDupIn?: string | null;
  selected: boolean;
  cursor: boolean;
  open: boolean;
  busy: boolean;
  leaving: boolean;
  onOpen: () => void;
  onPrimary: () => void;
  onPriority: () => void;
  onEdit: () => void;
}) {
  const lane = laneOf(order);
  const badge = orderBadge(order);
  const flag = orderFlag(order, live, order.remindersSent ?? 0, { splitProgress: true, packDupIn });
  const action = primaryActionFor(order, live);
  const basis = ageBasis(order);
  const wait = waitSplit(order);

  if (compact) return <article data-order-index={index} className={styles.record} data-open={open}>
    <button type="button" onClick={onOpen}>
      <WaitRing split={wait} size={44}/>
      <span><strong><StatusIcon order={order}/> {order.robloxUsername ?? order.probableNick ?? order.wbCode}</strong><small>{LANE_META[lane].label} · {order.wbCode}</small><small className={styles.narrowStatus}>{flag?.text ?? orderStateWord(order)?.text ?? badge?.label ?? "В работе"}</small></span>
      <em style={{color:TONE_COLOR[flag?.tone ?? badge?.tone ?? "accent"]}}>{flag?.text ?? orderStateWord(order)?.text ?? badge?.label ?? (order.rbx?.auto ? "Автовыкуп" : "В работе")}</em>
      <span><b>{num(order.amount)} R$</b><OrderTimes split={wait}/></span>
    </button>
    <button type="button" aria-label={`Править заказ ${order.wbCode}`} onClick={onEdit}><SlidersHorizontal size={17}/></button>
  </article>;

  return (
    <div
      data-order-index={index}
      className={[
        styles.card,
        order.priorityAt ? styles.cardPriority : "",
        order.rbx?.now ? RB_BUYNOW : "",
        selected ? styles.cardSelected : "",
        cursor ? styles.cardCursor : "",
        open ? styles.cardOpen : "",
        busy ? styles.rowBusy : "",
        leaving ? styles.rowLeaving : "",
      ].filter(Boolean).join(" ")}
    >
      <button type="button" className={styles.cardTop} onClick={onOpen} style={{ width: "100%" }}>
        <span style={{ color: TONE_COLOR[LANE_META[lane].tone] }}>{LANE_META[lane].label}</span>
        {order.priorityAt && !isClosed(order) && <span className={styles.prioTag}><RaiseIcon size={13} on /> первый</span>}
        {order.isFavorite && <span className={styles.fav} title="В избранном"><FavoriteIcon size={13} on /></span>}
        {/* ⏱ Кольцо и на телефоне (01.12.2026, «кольца везде»); выкупленный — зелёное с галочкой. */}
        {wait.state !== "none"
          ? <WaitRing split={wait} size={36} fontSize={11} />
          : <span className={styles.age} style={{ color: TONE_COLOR[ageTone(basis)] }}>{fmtAge(basis)}</span>}
        {badge && <span style={{ color: TONE_COLOR[badge.tone] }}>{badge.label}</span>}
        <BasketChip risk={order.risk} />
        <StatusIcon order={order} />
        <StateWord order={order} />
        <span className={styles.code} style={{ marginLeft: "auto" }}>{order.wbCode}</span>
      </button>
      <button type="button" className={styles.cardMain} onClick={onOpen} style={{ width: "100%" }}>
        <strong className={!order.robloxUsername && order.probableNick ? styles.nickProbable : ""}>
          {order.robloxUsername ?? order.probableNick ?? "ник не указан"}
          <Headline order={order} />
          <ClientLine order={order} />
        </strong>
        <b>{num(grossOf(order.amount))}<small>R$</small></b>
      </button>
      <div className={styles.cardMeta}>
        <span>{num(order.amount)} чистыми</span>
        <span>{clientLabel(order)}</span>
        {flag && <span className={styles.flag} style={{ color: TONE_COLOR[flag.tone] }}>{flag.text}</span>}
        {order.rbx?.label && <span className={order.rbx.auto ? styles.rbxMarkAuto : styles.rbxMark}>{order.rbx.auto ? "🤖 " : "руками: "}{order.rbx.label}</span>}
      </div>
      {/* Ряд действий рисуется и без главного действия: «⚡ вперёд очереди»
          нужно ровно там, где заказ ничем не закрыть прямо сейчас. */}
      <div className={styles.cardActions}>
          <button type="button" className={styles.mini} onClick={onEdit} aria-label={`Править заказ ${order.wbCode}`}><SlidersHorizontal size={16} /></button>
          {action && (
            <button
              type="button"
              className={`${styles.mini} ${action.tone === "green" ? styles.miniPrimary : action.tone === "ice" ? styles.miniIce : styles.miniBlue}`}
              onClick={onPrimary}
            >
              {action.icon} {action.label}
            </button>
          )}
          <button type="button" className={styles.mini} onClick={onOpen}>Досье</button>
          {!isHeld(order) && !isClosed(order) && (
            <button
              type="button"
              className={`${styles.mini} ${order.priorityAt ? styles.miniPrio : ""}`}
              onClick={onPriority}
              title={order.priorityAt ? "Опустить в общую очередь" : "Поднять — выкупать первым"}
              aria-label={order.priorityAt ? "Опустить в общую очередь" : "Поднять — выкупать первым"}
              aria-pressed={Boolean(order.priorityAt)}
            >
              <RaiseIcon size={15} on={Boolean(order.priorityAt)} />
            </button>
          )}
        </div>
    </div>
  );
}
