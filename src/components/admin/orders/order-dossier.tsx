"use client";
import { useRouter } from "next/navigation";
import BasketChip from "./basket-chip";

/* ─────────────────────────────────────────────────────────────────────────────
   Досье заказа — про факты. Действия живут сверху и в строке, а вкладки внизу
   отвечают на вопрос «почему заказ в таком виде»: события, платёж, след
   покупателя. На сайте для этого есть место, поэтому вместо пяти модалок
   подряд — три вкладки рядом с очередью.
   ───────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  readinessFor, priceVerified, canRebuy, fmtAge, grossOf, laneOf, LANE_META, orderBadge, orderFlag, waitSplit,
  primaryActionFor, nextStepFor, sourceLabel,
} from "@/lib/order-presentation";
import { classifyGamepasses, type FitPass, type GamepassFitGroups, type PickerPass } from "@/lib/gamepass-fit";
import { needsSplit, passPricesText } from "@/lib/gamepass-plan";
import { AskBuyerBox, GamepassToolRows, KeyCreateBox } from "./gamepass-tools";
import { buyerStepEventText, type BuyerStepKind } from "../../../../bots/shared/buyer-step";
import { contactEventText } from "../../../../bots/shared/order-contacts";
import { OrderContactsBlock, type OrderContactRow } from "./order-contacts-block";
import { buyerJourney, journeyTimer, type JourneyEventRow, type JourneyNext, type JourneyOrder } from "@/lib/buyer-journey";
import { BuyerJourneyPanel, JourneySteps } from "./buyer-journey-panel";
import { RbxrubyOrderBox } from "@/components/admin/rbxruby/rbxruby-panel";
import { hasGamepassTool, type GamepassToolId } from "@/lib/gamepass-tools";
import { useOrderPrice } from "@/lib/use-order-price";
import { READY_STATUSES } from "@/lib/order-presentation";
import { gpLiveKey } from "@/lib/gp-live-key";
import NewOrderDialog from "./new-order-dialog";
import { OrderClock, WaitRing, WaitMoments } from "@/components/wait-ring";
import { AdminOrder, LiveCheck, TONE_COLOR, clientLabel, contactHref, copyText, gamepassIdOf, gamepassIdsOf, num, rub } from "./types";
import styles from "./orders.module.css";
import { FavoriteIcon, RaiseIcon } from "@/components/icons/order-marks";
import { buildBuyoutSummary, type BuyoutOrderInput, type BuyoutTone } from "@/lib/buyout-summary";
import OrderRiskBlock from "@/components/admin/risks/review-plaque";
import { NowBlock, OrderFeed } from "./order-signals";
import { replyForOrder } from "@/lib/order-reply";
import { canOrderAction, ORDER_ACTION_OFF_LABEL, ORDER_ACTIONS } from "@/lib/order-actions";
import OrderPlaceBox from "./order-place";
import WbClaimPanel from "@/app/twa/_components/WbClaimPanel";
import ReviewProofPanel from "@/app/twa/_components/ReviewProofPanel";
import BuyerSnapshotPanel from "@/app/twa/_components/BuyerSnapshotPanel";
import RobuxPanel from "@/app/twa/_components/RobuxPanel";

const TONE_CLASS: Record<BuyoutTone, string> = {
  green: styles.toneGreen, red: styles.toneRed, orange: styles.toneOrange, neutral: styles.toneNeutral, muted: styles.toneMuted,
};

type Tab = "buyer" | "overview" | "events" | "payment" | "audit";

interface EventRow { id: string; type: string; payload: unknown; createdAt: string }

/* Статусы инструментов геймпасса больше не копируются сюда: и «разбить», и
   «ключ» решает общий `@/lib/gamepass-tools` (он же — у TWA и у правки). */

const EVENT_LABELS: Record<string, string> = {
  ORDER_CREATED: "Заказ создан",
  ORDER_PAID: "Оплата подтверждена",
  ORDER_COMPLETED: "Заказ выкуплен — робуксы ушли в Pending у Roblox",
  ORDER_REJECTED: "Заказ отменён",
  GAMEPASS_ATTACHED: "Привязан геймпасс",
  AUDIT_NICK_ENTERED: "Покупатель ввёл ник",
  AUDIT_GAMEPASS_SUBMITTED: "Покупатель прислал ссылку на геймпасс",
  AUDIT_GAMEPASS_AUTOCREATED: "🔑 Пасс создан ботом по API-ключу покупателя",
  ADMIN_CARD_ROOT: "Карточка заказа в админке",
  ADMIN_CARD_LIVE: "Карточка «ждёт выкупа» в беседе",
  ADMIN_CARD_DONE: "Карточка в беседе закрыта",
  KEY_STEP_VIEWED: "Покупатель открыл инструкцию по ключу",
  MANUAL_BUY_LOCK: "Заказ открыли для ручного выкупа",
  BUYER_REASSURED_12H: "Покупателю написали: заказ в работе",
  WB_GATE_ISSUED: "Гейт выдан покупателю",
  REVIEW_BONUS_GRANTED: "Начислен бонус за отзыв",
};

function sourceLabelForHistory(status:string) {
  const labels:Record<string,string> = { COMPLETED:"Выкуплен", REJECTED:"Отклонён", PENDING:"К выкупу", IN_PROGRESS:"В работе", AWAITING_GAMEPASS:"Ждём пасс", ERROR:"Ошибка", AWAITING_PAYMENT:"Ждём оплату", PAYMENT_PENDING:"Проверка оплаты" };
  return labels[status] ?? status;
}

interface BuyerInfo {
  user: import("@/app/twa/_components/OrderSheet").RebindUser | null;
  orders: { id:string; wbCode:string; status:string; amount:number; robloxUsername:string|null; createdAt:string }[];
  stats: { orders: number; completed: number; rejected: number };
  referrals?: { invited: number; qualified: number; referredBy: string | null };
  contacts?: OrderContactRow[];
}

const CONTACT_CHANNEL: Record<string, string> = { TG: "TG", VK: "VK", WB: "чат WB" };
const CONTACT_KIND: Record<string, string> = { rush: "Пишет в поддержку", human: "Нужен человек", cancel: "Просит вернуть деньги" };
function timesLabel(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  return m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? `${n} раза` : `${n} раз`;
}

export default function OrderDossier({
  order, live: listPrice, packDupIn = null, onClose, onPrimary, onHold, onAckFlag, onFavorite, onPriority, onRebuy, onSplit, onEdit, onToast, onChanged,
  initialTool = null, instructSignal,
}: {
  order: AdminOrder;
  live?: LiveCheck;
  /** Тот же пасс в другом заказе этой очереди — код того заказа. */
  packDupIn?: string | null;
  onClose: () => void;
  onPrimary: (price?: LiveCheck) => void;
  onHold: () => void;
  /** 🏷 «✓ Договорились» по пометке. */
  onAckFlag?: (kind: string) => void;
  onError: () => void;
  onFavorite: () => void;
  onPriority: () => void;
  onCancel: () => void;
  /** 🔁 Выкупленный, но не дошедший заказ — обратно в очередь первым. */
  onRebuy?: () => void;
  /** `preselect` — пасс, с которым открыть разбиение уже выбранным. */
  onSplit: (preselect?: string) => void;
  onEdit: () => void;
  onToast: (text: string, error?: boolean) => void;
  onChanged: () => void;
  /** Инструмент, раскрытый сразу: ссылкой `?tool=` сюда ведёт полная карточка. */
  initialTool?: GamepassToolId | null;
  /** Меняется по клавише `M` в ленте — раскрыть «📨 Инструкцию покупателю». */
  instructSignal?: number;
}) {
  const router = useRouter();
  const [repeat, setRepeat] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [noteLines, setNoteLines] = useState<string[]>([]);
  const [audit, setAudit] = useState<any | null>(null);
  const [note, setNote] = useState(order.adminNote ?? "");
  const [rawNote, setRawNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  /* Пассы ника — не часть карточки, а ответ на вопрос «чем ещё закрыть».
     Поэтому грузятся по кнопке: поиск ходит в Roblox через мост и занимает
     секунды, а открывают досье в основном не за этим. */
  const [picker, setPicker] = useState<{ nick: string; passes: PickerPass[] } | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerNote, setPickerNote] = useState<string | null>(null);
  const [showRest, setShowRest] = useState(false);
  const [attaching, setAttaching] = useState<string | null>(null);
  /** Какой инструмент геймпасса раскрыт — один переключатель на все четыре. */
  const [tool, setTool] = useState<GamepassToolId | null>(initialTool);

  useEffect(() => {
    setTab("overview"); setEvents(null); setAudit(null); setNote(order.adminNote ?? "");
    // Список принадлежит заказу: при переходе на соседний он обязан исчезнуть,
    // иначе пассы чужого ника выглядят как пассы этого.
    setPicker(null); setPickerNote(null); setShowRest(false); setTool(initialTool);
  }, [order.id, order.adminNote, initialTool]);

  /* 📨 Клавиша `M` в ленте: раскрыть инструкцию и подвести к ней глаз.
     Эффект стоит ПОСЛЕ сброса выше — на новом заказе он не должен затереть «ask». */
  const askRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!instructSignal) return;
    setTab("overview"); setTool("ask");
    requestAnimationFrame(() => askRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }, [instructSignal, order.id]);


  const post = useCallback(async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/admin/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, orderId: order.id }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error ?? `Сервер ответил ${res.status}`);
    return data;
  }, [order.id]);

  useEffect(() => {
    if (tab !== "events" || events) return;
    void (async () => {
      try {
        const data = await post({ action: "order-events" });
        setEvents(data.events ?? []);
        setNoteLines(data.noteLines ?? []);
      } catch (error) { onToast((error as Error).message, true); }
    })();
  }, [tab, events, post, onToast]);

  useEffect(() => {
    if (tab !== "audit" || audit) return;
    void (async () => {
      try { setAudit(await post({ action: "order-audit" })); }
      catch (error) { onToast((error as Error).message, true); }
    })();
  }, [tab, audit, post, onToast]);

  const parts = order.splitGamepasses ?? [];
  const checkPrice = READY_STATUSES.includes(order.status)
    && (parts.length ? parts.some(part => !part.purchasedAt) : !!order.gamepassUrl);
  const { live, checking, retry } = useOrderPrice(order, checkPrice, listPrice);
  const lane = laneOf(order);
  const badge = orderBadge(order);
  const flag = orderFlag(order, live, order.remindersSent ?? 0, { splitProgress: true, packDupIn });
  /* 🤖 RBXRUBY выкупает — главное действие и «можно выкупать» прячем (DIR-44423C8B). */
  const [rbxLive, setRbxLive] = useState<string | null | undefined>(undefined);
  const rbxBusy = !["COMPLETED", "REJECTED"].includes(order.status)
    && (rbxLive === "open" || (rbxLive === undefined && !!(order as { rbxrubyOpen?: boolean }).rbxrubyOpen));
  const action = rbxBusy ? null : primaryActionFor(order, live);
  const [moreActions, setMoreActions] = useState(false);
  const next = nextStepFor(order, live, order.remindersSent ?? 0, { packDupIn });
  /* 🧭 Путь покупателя. Лента приносит до 12 событий, досье догружает все. */
  const [journeyEvents, setJourneyEvents] = useState<JourneyEventRow[] | null>(null);
  const [journeyTick, setJourneyTick] = useState(0);
  useEffect(() => {
    let alive = true;
    void post({ action: "buyer-journey" })
      .then((d: { events?: JourneyEventRow[] }) => { if (alive && Array.isArray(d.events)) setJourneyEvents(d.events); })
      .catch(() => {});
    return () => { alive = false; };
  }, [order.id, post, journeyTick]);
  useEffect(() => { setJourneyEvents(null); }, [order.id]);
  useEffect(() => {
    const onStale = (event: Event) => {
      if ((event as CustomEvent<string>).detail === order.id) setJourneyTick(n => n + 1);
    };
    window.addEventListener("admin:journey-stale", onStale);
    return () => window.removeEventListener("admin:journey-stale", onStale);
  }, [order.id]);
  /* ✅ Готов к выкупу: пасс в продаже, цена сходится, не заморожен. */
  const readyToBuy = !rbxBusy && readinessFor(order, live).ready && !order.splitGamepasses?.length;
  const wait = waitSplit(order);
  /* 👤 История покупателя и рефералы — догружаются один раз на заказ. */
  const [buyerInfo, setBuyerInfo] = useState<BuyerInfo | null>(null);
  useEffect(() => {
    let alive = true;
    setBuyerInfo(null);
    void post({ action: "user-history" })
      .then((d: BuyerInfo) => { if (alive && d?.stats) setBuyerInfo(d); })
      .catch(() => {});
    return () => { alive = false; };
  }, [order.id, post]);
  const journeyOrder = useMemo((): JourneyOrder => ({
    status: order.status, wbCode: order.wbCode, createdAt: order.createdAt, isDirectOrder: order.isDirectOrder,
    paidAt: order.paidAt, robloxUsername: order.robloxUsername, probableNick: order.probableNick,
    probableNickAt: order.probableNickAt ?? null, gamepassUrl: order.gamepassUrl,
    splitCount: order.splitGamepasses?.length ?? 0, completedAt: order.completedAt ?? null,
    heldAt: order.heldAt, heldReason: order.heldReason, buyoutErrorCode: order.buyoutErrorCode,
    orderSource: order.orderSource,
    channel: order.user?.tgId ? "tg" : order.user?.vkId ? "vk" : null,
    amount: order.amount, readyAt: order.readyAt ?? null, remindersSent: order.remindersSent ?? 0,
  }), [order]);
  const journey = useMemo(() => buyerJourney(journeyOrder, journeyEvents ?? order.journeyEvents ?? [], live),
    [journeyOrder, journeyEvents, order.journeyEvents, live]);
  /* Кольцо «Следующего шага» и точки «У клиента сейчас» (14.12.2026, карточка с кольцами). */
  const nextTimer = journeyTimer(journeyOrder, journey);
  const stepStates = useMemo(() => Object.fromEntries(journey.steps.map((step) => [step.key, step.state])), [journey]);
  const rbxNote = order.rbx?.label ? `${order.rbx.auto ? "🤖 RBXRUBY сам · " : "✋ руками · "}${order.rbx.label}` : null;
  /** Какой пункт «📨 Инструкции» открыть выбранным («Следующий шаг»). */
  const [askKind, setAskKind] = useState<BuyerStepKind | undefined>(undefined);
  function openAsk(kind: BuyerStepKind | undefined) {
    setAskKind(kind);
    setTab("overview"); setTool("ask");
    requestAnimationFrame(() => askRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }
  function runJourneyNext(nextStep: JourneyNext) {
    setTab("overview");
    if (nextStep.kind === "nick-passes") {
      setTool("nick");
      if (!picker) void loadPicker();
      return;
    }
    if (nextStep.kind === "step") { openAsk(nextStep.step); return; }
    // Выкуп — кнопки уже в шапке досье («Выкуплено», ID пасса).
    if (nextStep.kind === "buyout") return;
    if (href) window.open(href, "_blank", "noopener");
    else onToast("У покупателя нет контакта для лички", true);
  }
  const [idCopied, setIdCopied] = useState(false);
  /* Флаг под пассом — только то, чего не сказали заголовок блока и строка
     цены: «цена не сходится» и «продаётся, цена сходится» там уже есть. */
  const flagShown = flag && !order.heldAt && !(live?.priceMismatch && !packDupIn && !parts.length && flag.tone === "orange") && flag.tone !== "green" ? flag : null;
  const ids = gamepassIdsOf(order);
  const singleId = gamepassIdOf(order);
  const payment = order.paymentAttempts?.[0];
  const buyout = buildBuyoutSummary(order as unknown as BuyoutOrderInput);
  const href = contactHref(order);

  async function saveNote() {
    setSavingNote(true);
    try {
      await post({ action: "set-note", note });
      onToast("Заметка сохранена");
      onChanged();
    } catch (error) { onToast((error as Error).message, true); }
    finally { setSavingNote(false); }
  }

  /** Пассы ника: тот же `split-candidates`, что кормит окно разбиения. */
  const loadPicker = useCallback(async () => {
    setPickerBusy(true);
    try {
      const data = await post({ action: "split-candidates" });
      setPicker({ nick: data.resolvedName ?? data.nick ?? "", passes: data.passes ?? [] });
      setPickerNote(
        (data.passes ?? []).length > 0
          ? null
          : data.reason === "user_not_found"
            ? "Roblox не знает такого ника — проверьте написание в «Правке»."
            // Треть застрявших заказов — скрытый плейс: аккаунт есть, пассы не
            // видны никакому поиску. Повторять поиск бесполезно, лечит ссылка.
            : "Аккаунт есть, а публичных пассов не видно — обычно это скрытый плейс. Вставьте ссылку на пасс через «Правку», она работает и по скрытому.",
      );
    } catch (error) { onToast((error as Error).message, true); }
    finally { setPickerBusy(false); }
  }, [post, onToast]);

  /* Пришли по ссылке `?tool=nick` — список пассов грузим сразу: человек уже
     выбрал инструмент на другой странице, второе нажатие здесь лишнее. Ref, а
     не флаг состояния: перерисовка досье не должна слать второй запрос к
     Roblox, а честный список зависимостей обязателен — без него React Compiler
     отказывается оптимизировать весь компонент. */
  const autoPicked = useRef<string | null>(null);
  useEffect(() => {
    if (initialTool !== "nick") return;
    if (autoPicked.current === order.id) return;
    autoPicked.current = order.id;
    void loadPicker();
  }, [initialTool, order.id, loadPicker]);

  /**
   * Поставить пасс на заказ. Идёт тем же `edit-order`, что и «Правка», —
   * значит те же гарды: заморозка, статус, дедуп по чужому активному заказу.
   * `priceAck` присылается только для осознанной постановки не по номиналу и
   * оставляет след в заметке; гард выкупа при этом никуда не девается.
   */
  async function attachPass(pass: FitPass) {
    const expected = grossOf(order.amount);
    if (pass.kind !== "order") {
      const ok = window.confirm(
        `${pass.name} стоит ${num(pass.price)} R$, а заказу нужен пасс за ${num(expected)} R$.\n\n`
        + "Поставить всё равно? Гард выкупа остановит покупку — заказ встанет уже на выкупе, "
        + "а в заметке останется след «ЦЕНА-СТОП ОБОЙДЁН».",
      );
      if (!ok) return;
    }
    setAttaching(pass.gamepassId);
    try {
      await post({
        action: "edit-order",
        gamepassUrl: pass.gamepassId,
        ...(pass.kind === "order" ? {} : { priceAck: pass.price }),
      });
      onToast(`Пасс ${pass.gamepassId} на заказе ${order.wbCode}`);
      onChanged();
    } catch (error) { onToast((error as Error).message, true); }
    finally { setAttaching(null); }
  }

  async function markPart(partId: string, purchased: boolean) {
    try {
      await post({ action: "mark-split-part", partId, purchased });
      onToast(purchased ? "Часть отмечена купленной" : "Отметка снята");
      onChanged();
    } catch (error) { onToast((error as Error).message, true); }
  }

  return (
    <aside className={styles.dossier} aria-label={`Досье заказа ${order.wbCode}`}>
      <div className={styles.dossierHead}>
        <div className={styles.detailNav}>
          <button type="button" aria-label="Закрыть досье" onClick={onClose}>‹ К списку</button>
          {canOrderAction(order,"edit") && <button type="button" onClick={onEdit}>Редактировать заказ <kbd>I</kbd></button>}
        </div>
        <div className={styles.dossierTitle}>
          <span className={styles.dossierCode}>{order.wbCode}</span>
          <span className={styles.badge} style={{ color: TONE_COLOR[LANE_META[lane].tone] }}>{LANE_META[lane].label}</span>
          {badge && <span className={styles.badge} style={{ color: TONE_COLOR[badge.tone] }}>{badge.label}</span>}
          <strong>{num(order.amount)} R$ клиенту</strong>
          {wait.state !== "none" && <WaitRing split={wait} size={54} steps={wait.state === "client" ? journey.steps.map(s => s.state) : null} />}

        </div>
        <div className={styles.dossierSub}>
          {order.robloxUsername ?? order.probableNick ?? "ник не указан"}
          {!order.robloxUsername && order.probableNick && " (вероятный)"} · {clientLabel(order)}
          {href && <> · <a href={href} target="_blank" rel="noreferrer">написать</a></>}
        </div>
        <nav className={styles.detailTabs} aria-label="Разделы досье">
          {(["overview","buyer","events"] as const).map((part,index) => <button type="button" key={part}
            aria-pressed={tab===part || (tab==="payment" && part==="overview") || (tab==="audit" && part==="events")}
            onClick={()=>setTab(part)}>{["Заказ","Покупатель","История"][index]}</button>)}
        </nav>
        {tab==="overview" && wait.state!=="none" && <>
          <WaitMoments split={wait} fontSize={13} by={order.purchaserUsername}/>
          <OrderClock split={wait} lastAt={order.contact?.lastAt}/>
        </>}
        {/* Сигналы — часть шапки (11.11.2026): заморозка, пометки и решения по
            ним одним блоком, у каждого своё действие справа. */}
        <NowBlock order={order} onUnhold={onHold} onAck={(flag) => onAckFlag?.(flag)} />
        {/* ↩ Заявка на возврат WB — тот же блок, что в TWA (27.11.2026). */}
        <WbClaimPanel code={order.wbCode} token="" flags={order.flags} onChanged={onChanged} delivered={order.status === "COMPLETED"} />
        {/* 🔎 Пруф отзыва — тот же блок, что в TWA (01.12.2026). */}
        {order.heldAt && <ReviewProofPanel code={order.wbCode} token="" />}
        {flagShown && <div style={{ marginTop: 9, color: TONE_COLOR[flagShown.tone], fontSize: 13.5 }}>{flagShown.text}</div>}
        <div hidden={tab !== "overview"}>
        {/* ID пасса — главное в досье: на компьютере выкупают вставкой ID.
            Крупная плашка, клик (или C) копирует. В TWA на этом месте ник. */}
        {ids.length > 0 && (
          <button
            type="button"
            data-copy-order={order.id}
            className={`${styles.idHero} ${idCopied ? styles.idHeroDone : ""}`}
            onClick={() => {
              if (rbxBusy) { onToast("⛔ СТОП: заказ выкупает RBXRUBY — руками не покупать", true); return; }
              copyText(ids.join("\n"));
              onToast(ids.length > 1 ? `⧉ ${ids.length} ID пассов` : `⧉ ${ids[0]}`);
              // 🖐 Бронь от RBXRUBY на 10 мин: на компьютере выкупают вставкой этого ID.
              if (checkPrice) {
                void fetch("/api/admin/orders", { method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "gp-live-check", orderIds: [order.id], intent: "buy" }) })
                  .then((r) => r.json()).then((d) => { const busy = d?.results?.[order.id]?.rbxBusy; if (busy) { onToast(`⛔ СТОП: ${busy}`, true); setRbxLive("open"); return; }
                    const info = d?.results?.[order.id];
                    if (info?.key !== gpLiveKey(order) || !priceVerified(info)) {
                      onToast("СТОП · проверьте актуальный пасс и цену", true);
                      retry();
                    }
                  })
                  .catch(() => onToast("Не удалось проверить цену и бронь", true));
              }
              setIdCopied(true);
              window.setTimeout(() => setIdCopied(false), 1400);
            }}
          >
            <span className={styles.idHeroText}>
              <small>{idCopied ? "Скопировано" : ids.length > 1 ? `${ids.length} ID пассов · клик — скопировать все` : "ID пасса · клик — скопировать"}</small>
              <strong>{ids.length > 1 ? ids.join(" · ") : ids[0]}</strong>
              {checkPrice && !rbxBusy && !order.heldAt && order.status !== "COMPLETED" && order.status !== "REJECTED" && (
                <em style={{ color: live?.isForSale === false ? "var(--o-red)" : live?.priceMismatch ? "var(--o-orange)" : priceVerified(live) ? "var(--o-green)" : "var(--o-muted)" }}>
                  {live?.isForSale === false ? "⛔ снят с продажи" : live?.priceMismatch ? `⚠ Пасс ${num(live.livePrice!)} R$ · нужен ${num(live.expected!)} R$` : priceVerified(live) ? `${readyToBuy ? "✓ Списать" : "Цена пасса"} ${num(live!.livePrice!)} R$` : checking ? "Проверяем цену…" : "Цена не проверена"}
                </em>
              )}
            </span>
            <span className={styles.idHeroIcon} aria-hidden="true">{idCopied ? "✓" : "⧉"}<kbd>C</kbd></span>
          </button>
        )}
        {checkPrice && !checking && live?.isForSale !== false && !live?.priceMismatch && !priceVerified(live) && (
          <button className={styles.btn} type="button" onClick={retry}>Проверить цену ещё раз</button>
        )}
        {next && next.tone !== "green" && !journey.next && (
          <div className={styles.nextStep} style={{ color: TONE_COLOR[next.tone] }}>
            <span>👉 Дальше:</span> {next.text}
          </div>
        )}

        <div className={`${styles.actions} ${moreActions ? styles.actionsOpen : ""}`}>
          {action && (
            <button type="button" className={`${styles.btn} ${action.tone === "green" ? styles.btnGreen : styles.btnPrimary}`} onClick={() => onPrimary(live)}>
              {action.icon} {action.labelLong ?? action.label}
              {action.action === "complete" && <kbd>⌘↵</kbd>}
              {action.action === "restore-to-buyout" && <kbd>R</kbd>}
            </button>
          )}
          {/* 📨 Своя кнопка с 28.10.2026: в «Инструментах пасса» о ней не знали. */}
          {hasGamepassTool(order, "ask") && (
            <button type="button" className={styles.btn} onClick={() => {
              setTab("overview"); setTool("ask");
              requestAnimationFrame(() => askRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
            }}>📨 Инструкция <kbd>M</kbd></button>
          )}
          <button type="button" className={styles.btn} onClick={onHold}>
            {order.heldAt ? `${ORDER_ACTIONS.unhold.icon} ${ORDER_ACTIONS.unhold.label}` : `${ORDER_ACTIONS.hold.icon} ${ORDER_ACTIONS.hold.label}`} <kbd>F</kbd>
          </button>
          <button type="button" className={`${styles.btn} ${styles.actionMore} ${order.isFavorite ? styles.btnFav : ""}`} onClick={onFavorite} aria-pressed={Boolean(order.isFavorite)}><FavoriteIcon size={15} on={Boolean(order.isFavorite)} /> {order.isFavorite ? ORDER_ACTION_OFF_LABEL.favorite : ORDER_ACTIONS.favorite.label}</button>
          {/* ⚡ Место в очереди. У замороженного заказа очереди нет — кнопки
              тоже: сервер такой заказ поднимать откажется. */}
          {canOrderAction(order, "priority") && (
            <button type="button" className={`${styles.btn} ${styles.actionMore} ${order.priorityAt ? styles.btnPrio : ""}`} onClick={onPriority}>
              <RaiseIcon size={15} on={Boolean(order.priorityAt)} /> {order.priorityAt ? ORDER_ACTION_OFF_LABEL.priority : ORDER_ACTIONS.priority.label} <kbd>P</kbd>
            </button>
          )}
          {/* 🔁 У выкупленного заказа главного действия нет — эта кнопка стоит
              в основном ряду, а не в «Ещё»: за ней приходят именно сюда. */}
          {onRebuy && canRebuy(order) && (
            <button type="button" className={styles.btn} onClick={onRebuy}>{ORDER_ACTIONS.rebuy.icon} {ORDER_ACTIONS.rebuy.label}</button>
          )}
          <a className={`${styles.btn} ${styles.actionMore}`} href={`/admin/orders/${order.id}`}>Полная карточка ↗</a>
          {/* Ряд из девяти кнопок занимал два ряда на десктопе и два-три экрана на
              телефоне: сверху — главное, правка, инструкция, заморозка; остальное здесь. */}
          <button type="button" className={`${styles.btn} ${styles.actionMoreToggle}`} onClick={() => setMoreActions(v => !v)} aria-expanded={moreActions}>
            {moreActions ? "Скрыть" : "··· Ещё"}
          </button>
        </div>

        {/* ✅ Всё сходится — одна зелёная строка (16.11.2026, редизайн v2). */}
        {rbxBusy && (
          <div className={styles.readyLine} role="status" style={{ color: "#9cc7ff", background: "rgba(76,140,255,0.14)" }}><span aria-hidden="true">🤖</span>RBXRUBY выкупает этот заказ — руками не покупать</div>
        )}
        {/* 📣 Пишет в поддержку — только тогда блок и «Ответ клиенту». */}
        {order.contact && order.status !== "REJECTED" && (
          <div className={styles.contactBox}>
            <div className={styles.contactHead}>
              <b>{CONTACT_KIND[order.contact.kind]} · {timesLabel(order.contact.count)}</b>
              <em>{fmtAge(order.contact.lastAt)} назад · {CONTACT_CHANNEL[order.contact.lastChannel] ?? order.contact.lastChannel}</em>
            </div>
            <div className={styles.contactBody}>
              <i>{order.contact.lastText ? `«${order.contact.lastText}»` : "нажал «Статус заказа»"}</i>
              <button type="button" className={styles.btn} onClick={() => {
                void navigator.clipboard?.writeText(replyForOrder(order)).catch(() => {});
                onToast("Ответ клиенту скопирован");
              }}>Ответ клиенту</button>
            </div>
          </div>
        )}

          <div className={styles.shortcuts}>
            <button type="button" onClick={()=>setTab("events")}>Заметки{order.adminNote ? " •" : ""}</button>
            <button type="button" onClick={()=>setTab("payment")}>Платёж ›</button>
          </div>
        </div>
        <div hidden={tab !== "events"}>
          <button type="button" className={styles.btn} onClick={()=>setTab("audit")}>След покупателя ›</button>
        {/* Лента заказа (11.11.2026): заметки людей, заморозки, заявки и
            правки одной хроникой. Сырой текст — по «Править текстом». */}
        <OrderFeed
          order={order}
          onAdd={async (text) => {
            try { await post({ action: "add-note", text }); onChanged(); return true; }
            catch (error) { onToast((error as Error).message, true); return false; }
          }}
          onEditRaw={() => setRawNote(v => !v)}
        />
        {rawNote && (
          <div className={styles.box}>
            <textarea className={styles.note} value={note} onChange={event => setNote(event.target.value)} placeholder="Что нужно помнить про этот заказ" />
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 9 }}>
              <button type="button" className={styles.btn} onClick={() => void saveNote()} disabled={savingNote || note === (order.adminNote ?? "")}>
                {savingNote ? "Сохраняем…" : "Сохранить"}
              </button>
            </div>
          </div>
        )}

        {/* 🧭 Путь покупателя: чего ждём, касания, «Следующий шаг» и вся история. */}
        {order.status !== "REJECTED" && (
          <div><JourneySteps journey={journey} /><BuyerJourneyPanel
            journey={journey}
            timer={nextTimer}
            nextNote={journey.next?.kind === "buyout" ? rbxNote : null}
            onNext={runJourneyNext}
            onOther={hasGamepassTool(order, "ask") && journey.next?.kind !== "buyout" ? () => openAsk(undefined) : undefined}
          /></div>
        )}

        </div>
        <div hidden={tab !== "overview"}>
        {/* 🤖 RBXRUBY: хроника и ручные кнопки (28.11.2026). */}
        {["PENDING", "IN_PROGRESS", "ERROR", "COMPLETED"].includes(order.status) && (
          <RbxrubyOrderBox key={"auto-"+order.id} orderId={order.id} orderStatus={order.status} rebuy={!!order.rebuyAt} onToast={onToast} onChanged={onChanged} onState={setRbxLive} />
        )}
        </div>
        {tab === "payment" && <button type="button" className={styles.btn} onClick={()=>setTab("overview")}>‹ К заказу</button>}
        {tab === "audit" && <button type="button" className={styles.btn} onClick={()=>setTab("events")}>‹ К истории</button>}
      </div>

      <div className={styles.dossierBody}>
        {tab === "overview" && (
          <>
            {/* ✅ Выкуплен — первым: когда, кто, сколько списано, дошло ли до
                клиента, что он ответил (тот же блок, что в TWA, 27.10.2026). */}
            {/* 16.11.2026 (владелец: «просто выкуплен и когда»): одна строка, а
                строки сводки — только те, что требуют внимания (уведомление не
                дошло и т. п.). */}
            {buyout && (
              <section aria-label="Заказ выкуплен">
                <div className={styles.readyLine}><span aria-hidden="true">✓</span>Выкуплен {buyout.when}<em>{order.purchaserUsername ?? order.completedBy ?? ""}</em></div>
                {buyout.rows.some((row) => row.tone === "red") && (
                <dl className={styles.buyoutGrid}>
                  {buyout.rows.filter((row) => row.tone === "red").map((row) => (
                    <div key={row.key}>
                      <dt>{row.label}</dt>
                      <dd className={TONE_CLASS[row.tone]}>
                        {row.value}
                        {row.sub?.map((line) => <small key={line}>{line}</small>)}
                      </dd>
                    </div>
                  ))}
                </dl>
                )}
              </section>
            )}
            {/* 💎 Робуксы у клиента — дни в Pending, ответ клиента, отзыв (14.12.2026). */}
            {order.status === "COMPLETED" && (
              <RobuxPanel order={order as unknown as BuyoutOrderInput}
                contact={[order.user?.tgId ? "Telegram" : null, order.user?.vkId ? "ВК" : null].filter(Boolean).join(" · ") || null} />
            )}
            {order.priorityAt && (
              <div className={`${styles.box} ${styles.boxPrio}`}>
                <div className={styles.boxHead}><RaiseIcon size={15} on /> Поднят — выкупать первым<em>{order.priorityBy ?? ""}</em></div>
                <div>Поднят наверх очереди {fmtAge(order.priorityAt)} назад — на всех экранах и в выгрузке ID.</div>
              </div>
            )}
            {/* ★ Отзыв покупателя и досье (30.10.2026). */}
            <OrderRiskBlock risk={order.risk} />
            <BasketChip risk={order.risk} full />
            {order.buyoutErrorCode === "REGIONAL_PRICE" && (
              <div className={`${styles.box} ${styles.boxRed}`}>
                <div className={styles.boxHead}>Почему сорвался выкуп</div>
                <div>Донор видит региональную цену геймпасса. Прайс-гард заблокировал покупку: не по номиналу — это потерянные деньги. Ищите замену по нику или напишите покупателю.</div>
              </div>
            )}

            <OrderPlaceBox order={order} post={post} onToast={onToast} onChanged={onChanged} />

            <div className={styles.kv}>
              <div><div className={styles.kvKey}>Оплачено</div><div className={styles.kvValue}>{payment ? rub(payment.amountKopecks) : rub(order.saleAmountKopecks)}</div></div>
              <div><div className={styles.kvKey}>Создан</div><div className={styles.kvValue}>{fmtAge(order.createdAt)} назад</div></div>
              <div><div className={styles.kvKey}>В очереди</div><div className={styles.kvValue}>{order.pendingAt ? `${fmtAge(order.pendingAt)}` : "—"}</div></div>
              {/* «Выкуплен» и «Робуксы» — в блоке «✅ Выкуплен» выше. */}
              <div><div className={styles.kvKey}>Источник</div><div className={styles.kvValue}>{sourceLabel(order.orderSource)}</div></div>
            </div>

            <div className={styles.box}>
              {parts.length > 0 && <div className={styles.boxHead}>Состав заказа</div>}
              {/* Повтор с закрытым заказом — справка: выкуп идёт с разных
                  аккаунтов, другой аккаунт тот же пасс купит (21.10). */}
              {live?.reusedIn && !packDupIn && (
                <div className={styles.refNote}>♻ Этот пасс раньше выкупали в {live.reusedIn} — для справки</div>
              )}
              {ids.length === 0 && (
                <div style={{ color: "var(--o-muted)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  Пасса нет — выкупать нечего.
                  {/* Раньше здесь был только совет «найдите пасс по нику», и
                      когда поиск Roblox молчал, работа вставала: вписать ID
                      руками было неоткуда. */}
                  <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onEdit}>✎ Привязать геймпасс руками</button>
                </div>
              )}
              {parts.length > 0 ? (
                <div style={{ display: "grid", gap: 7 }}>
                  {parts.map(part => (
                    <div key={part.id} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5 }}>
                      <button
                        type="button"
                        className={`${styles.check} ${part.purchasedAt ? styles.checkOn : ""}`}
                        onClick={() => void markPart(part.id, !part.purchasedAt)}
                        aria-label={part.purchasedAt ? "Снять отметку" : "Отметить купленным"}
                      >✓</button>
                      <span style={{ fontFamily: "ui-monospace, Menlo, monospace" }}>{part.gamepassId}</span>
                      <span style={{ color: "var(--o-muted)" }}>{num(part.amount)} R$ чистыми · пасс {num(grossOf(part.amount))} R$</span>
                      <a style={{ marginLeft: "auto", color: "#b9aaff" }} href={`https://www.roblox.com/game-pass/${part.gamepassId}`} target="_blank" rel="noreferrer">открыть ↗</a>
                    </div>
                  ))}
                </div>
              ) : singleId ? (
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  {!priceVerified(live) && !live?.priceMismatch && <span style={{ color: "var(--o-muted)" }}>Расчётная цена {num(grossOf(order.amount))} R$</span>}
                  {live?.sellerName && <span style={{ color: "var(--o-muted)" }}>продавец {live.sellerName}</span>}
                  <a style={{ marginLeft: "auto", color: "#b9aaff" }} href={`https://www.roblox.com/game-pass/${singleId}`} target="_blank" rel="noreferrer">открыть на Roblox ↗</a>
                </div>
              ) : null}


              {/* ── 🎮 Настройка геймпассов — одно меню ──────────────────────
                  Инструментов четыре, и до 19.10.2026 они лежали в четырёх
                  разных местах экрана со своими названиями: привязка внутри
                  «✎ Правки», пассы ника кнопкой здесь, разбивка кнопкой в
                  шапке, ключ — отдельным блоком ниже. Список и слова теперь
                  общие с TWA (`@/lib/gamepass-tools`), а раскрывается ровно
                  то, что выбрали. */}
              <GamepassToolRows
                order={order}
                active={tool}
                handlers={{ key: true, link: true, nick: true, ask: true, split: true }}
                hints={parts.length > 0
                  ? { split: `выкуплено ${parts.filter(part => part.purchasedAt).length} из ${parts.length}` }
                  : undefined}
                onPick={id => {
                  if (id === "key") { setTool(prev => (prev === "key" ? null : "key")); return; }
                  if (id === "ask") { setTool(prev => (prev === "ask" ? null : "ask")); return; }
                  if (id === "link") { setTool(null); onEdit(); return; }
                  if (id === "split") { setTool(null); onSplit(); return; }
                  // «Пассы ника» — список грузится по нажатию: поиск ходит в
                  // Roblox через мост, и держать его на открытии досье дорого.
                  setTool("nick");
                  if (!picker) void loadPicker();
                }}
              />

              {tool === "key" && (
                <KeyCreateBox order={order} post={post} onToast={onToast} onChanged={onChanged} />
              )}

              <div ref={askRef}>
                {tool === "ask" && <AskBuyerBox key={`${order.id}-${askKind ?? ""}`} orderId={order.id} post={post} onToast={onToast} initialKind={askKind} />}
              </div>

              {tool === "nick" && (
                <>
                  <div className={styles.gpMoreBar}>
                    <button type="button" className={styles.btnSm} onClick={() => void loadPicker()} disabled={pickerBusy}>
                      {pickerBusy ? "Ищем пассы…" : "Обновить список"}
                    </button>
                    <button type="button" className={styles.btnSm} onClick={() => { setTool(null); setPicker(null); }}>Скрыть</button>
                  </div>
                  {picker && (
                    <GamepassPicker
                      groups={classifyGamepasses({
                        passes: picker.passes,
                        orderAmount: order.amount,
                        currentId: singleId,
                        parts,
                      })}
                      nick={picker.nick}
                      orderAmount={order.amount}
                      emptyNote={pickerNote}
                      busyId={attaching}
                      splittable={hasGamepassTool(order, "split")}
                      showRest={showRest}
                      onToggleRest={() => setShowRest(value => !value)}
                      onRefresh={() => void loadPicker()}
                      onAttach={pass => void attachPass(pass)}
                      onSplitWith={pass => onSplit(pass.gamepassId)}
                      onCopy={id => { copyText(id); onToast(`⧉ ${id}`); }}
                    />
                  )}
                </>
              )}
            </div>



          </>
        )}

        {tab === "buyer" && <>
          <div className={styles.box}>
            <div className={styles.boxHead}>{clientLabel(order)}</div>
            {href && <a href={href} target="_blank" rel="noreferrer">Написать покупателю ↗</a>}
            {buyerInfo?.user && <button type="button" className={styles.btn} onClick={()=>setRepeat(true)}>＋ Ещё заказ для покупателя</button>}
          </div>
            {/* 🧾 У клиента сейчас — тот же снимок, что в TWA и в уведах (13.12.2026);
                на большом экране сразу подробно, с историей ключа (14.12.2026). */}
            {order.status !== "REJECTED" && (
              <BuyerSnapshotPanel key={order.id + order.updatedAt} code={order.wbCode} token="" steps={stepStates} />
            )}
            {/* 👤 Покупатель: история и рефералы (16.11.2026). */}
            {buyerInfo && (
              <div className={styles.box}>
                <div className={styles.boxHead}>Покупатель</div>
                <div>
                  {buyerInfo.stats.orders} {buyerInfo.stats.orders === 1 ? "заказ" : "заказов"} · выкуплено {buyerInfo.stats.completed}
                  {buyerInfo.stats.rejected > 0 ? ` · отмен ${buyerInfo.stats.rejected}` : ""}
                </div>
                {buyerInfo.referrals && (
                  <div style={{ marginTop: 4, color: "var(--o-dim, #98989f)" }}>
                    Рефералы: {buyerInfo.referrals.invited > 0
                      ? `привёл ${buyerInfo.referrals.invited} · купили ${buyerInfo.referrals.qualified}`
                      : "никого не привёл"}
                    {buyerInfo.referrals.referredBy ? ` · сам пришёл от ${buyerInfo.referrals.referredBy}` : ""}
                  </div>
                )}
              </div>
            )}
            {/* 🔗 Другие аккаунты заказа (17.11.2026). */}
            {buyerInfo && (
              <OrderContactsBlock key={order.id} initial={buyerInfo.contacts ?? []} post={post} onToast={onToast} />
            )}

          {buyerInfo?.orders.map(item=><a key={item.id} className={styles.related} href={"/admin/orders?slice=ALL&q="+encodeURIComponent(item.wbCode)+"&order="+encodeURIComponent(item.id)}>
            <span>{item.robloxUsername || item.wbCode} · {item.amount} R$</span>
            <small>{item.wbCode} · {sourceLabelForHistory(item.status)} · {new Date(item.createdAt).toLocaleDateString("ru-RU")}</small>
          </a>)}
        </>}
        {repeat && buyerInfo?.user && <NewOrderDialog initialBuyer={buyerInfo.user} initialNick={order.robloxUsername ?? ""}
          onToast={onToast} onClose={()=>setRepeat(false)} onCreated={code=>{setRepeat(false);onChanged();router.push("/admin/orders?slice=ALL&q="+encodeURIComponent(code));}}/>}
        {tab === "events" && (
          <div className={styles.box}>
            <div className={styles.boxHead}>Лента событий<em style={{ color: "var(--o-muted)" }}>автоматика и люди</em></div>
            {!events && <div className={styles.loading}>Загружаем…</div>}
            {events && events.length === 0 && noteLines.length === 0 && <div style={{ color: "var(--o-muted)" }}>Событий пока нет.</div>}
            <div className={styles.events}>
              {events?.map((event, index) => (
                <div key={event.id} className={`${styles.event} ${index === 0 ? styles.eventAccent : ""}`}>
                  <span className={styles.eventTime}>{new Date(event.createdAt).toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  <span className={styles.eventDot}><i /></span>
                  <span className={styles.eventText}>{EVENT_LABELS[event.type] ?? buyerStepEventText(event.type, event.payload) ?? contactEventText(event.type, event.payload) ?? event.type}</span>
                </div>
              ))}
              {noteLines.map(line => (
                <div key={line} className={styles.event}>
                  <span className={styles.eventTime}>заметка</span>
                  <span className={styles.eventDot}><i /></span>
                  <span className={styles.eventText}><em>{line}</em></span>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "payment" && (
          <>
            <div className={styles.kv}>
              <div><div className={styles.kvKey}>Статус платежа</div><div className={styles.kvValue}>{payment?.status ?? "без эквайринга"}</div></div>
              <div><div className={styles.kvKey}>Сумма</div><div className={styles.kvValue}>{payment ? rub(payment.amountKopecks) : rub(order.saleAmountKopecks)}</div></div>
              <div><div className={styles.kvKey}>Возвращено</div><div className={styles.kvValue}>{payment ? rub(payment.refundedAmountKopecks) : "—"}</div></div>
              <div><div className={styles.kvKey}>Оплата подтверждена</div><div className={styles.kvValue}>{order.paidAt ? new Date(order.paidAt).toLocaleString("ru-RU") : "—"}</div></div>
            </div>
            <p className={styles.hint}>
              Возврат оформляется в полной карточке заказа — там видно, сколько ещё можно вернуть,
              и подтверждение суммы обязательно.
            </p>
          </>
        )}

        {tab === "audit" && (
          <div className={styles.box}>
            <div className={styles.boxHead}>Что клиент вводил сам<em style={{ color: "var(--o-muted)" }}>этим закрываются споры</em></div>
            {!audit && <div className={styles.loading}>Загружаем…</div>}
            {audit && (
              <>
                <div className={styles.kv} style={{ marginBottom: 12 }}>
                  <div><div className={styles.kvKey}>Подтверждённый ник</div><div className={styles.kvValue}>{audit.confirmedNick ?? "—"}</div></div>
                  <div><div className={styles.kvKey}>Выкупленный пасс</div><div className={styles.kvValue}>{audit.gamepassId ?? "—"}</div></div>
                </div>
                <div className={styles.events}>
                  {(audit.events ?? []).map((event: EventRow) => (
                    <div key={event.id} className={styles.event}>
                      <span className={styles.eventTime}>{new Date(event.createdAt).toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                      <span className={styles.eventDot}><i /></span>
                      <span className={styles.eventText}>
                        {EVENT_LABELS[event.type] ?? buyerStepEventText(event.type, event.payload) ?? contactEventText(event.type, event.payload) ?? event.type}
                        {typeof event.payload === "object" && event.payload
                          ? <em> · {Object.entries(event.payload as Record<string, unknown>).slice(0, 4).map(([key, value]) => `${key}: ${String(value)}`).join(", ")}</em>
                          : null}
                      </span>
                    </div>
                  ))}
                  {(audit.events ?? []).length === 0 && <div style={{ color: "var(--o-muted)" }}>Следа нет: заказ заведён вручную или до появления аудита.</div>}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   «Другие пассы на аккаунте» — вторичный блок карточки.

   Он отбит вниз, приглушён и подписан ником аккаунта намеренно: это не факты
   заказа, а витрина, из которой заказ можно починить. Строки сгруппированы по
   единственному вопросу, ради которого сюда смотрят: закроет ли этот пасс
   заказ, годится ли в разбивку, или он тут просто есть. Хвост «цена не
   сходится» свёрнут — в развёрнутом виде семь строк превращают карточку в
   список пассов, а не в заказ.
   ───────────────────────────────────────────────────────────────────────── */
function GamepassPicker({
  groups, nick, orderAmount, emptyNote, busyId, splittable, showRest, onToggleRest, onRefresh, onAttach, onSplitWith, onCopy,
}: {
  groups: GamepassFitGroups;
  nick: string;
  orderAmount: number;
  emptyNote: string | null;
  busyId: string | null;
  splittable: boolean;
  showRest: boolean;
  onToggleRest: () => void;
  onRefresh: () => void;
  onAttach: (pass: FitPass) => void;
  onSplitWith: (pass: FitPass) => void;
  onCopy: (id: string) => void;
}) {
  /** Показанных строк: пасс, который уже на заказе, живёт в карточке выше. */
  const listed = groups.order.length + groups.part.length + groups.rest.length;
  /** Больше 1500 R$ на руки: одним пассом заказ не закрыть, сервер такой не поставит. */
  const bySet = needsSplit(orderAmount);

  const row = (pass: FitPass, action: React.ReactNode) => (
    <div className={`${styles.gpRow} ${pass.kind === "order" || pass.kind === "part" ? "" : styles.gpRowOff}`} key={pass.gamepassId}>
      <span className={styles.gpName}>
        {pass.name}
        <button
          type="button"
          className={styles.gpId}
          onClick={() => onCopy(pass.gamepassId)}
          title="Скопировать ID"
        >{pass.gamepassId}</button>
        {pass.busyWith && <em className={styles.gpBusy}>занят заказом {pass.busyWith}</em>}
      </span>
      <span className={styles.gpPrice}>{num(pass.price)} R$</span>
      <span className={styles.gpAct}>{action}</span>
    </div>
  );

  return (
    <div className={styles.gpMore}>
      <div className={styles.gpMoreHead}>
        Другие пассы на аккаунте <b>{nick || "—"}</b>
        {listed > 0 && <> · {listed}</>}
        <span className={styles.gpMoreTools}>
          <button type="button" onClick={onRefresh}>⟳ обновить</button>
        </span>
      </div>

      {groups.total === 0 && <div className={styles.gpEmpty}>{emptyNote ?? "Пассов не нашлось."}</div>}

      {groups.order.length > 0 && (
        <>
          <div className={styles.gpGroup}>подходят под номинал заказа · {num(grossOf(orderAmount))} R$</div>
          {groups.order.map(pass => row(pass, (
            <button type="button" className={`${styles.btnSm} ${styles.btnGreenSm}`} disabled={busyId === pass.gamepassId} onClick={() => onAttach(pass)}>
              {busyId === pass.gamepassId ? "Ставим…" : "Поставить"}
            </button>
          )))}
        </>
      )}

      {groups.part.length > 0 && splittable && (
        <>
          <div className={styles.gpGroup}>
            {groups.part.some(pass => pass.partAmount) ? "закрывают незакрытую часть"
              : bySet ? `закрывают часть набора · ${passPricesText(orderAmount)}`
                : "закрывают часть — если разбивать заказ"}
          </div>
          {groups.part.map(pass => row(pass, (
            <button type="button" className={styles.btnSm} onClick={() => onSplitWith(pass)}>
              В разбивку{pass.partAmount ? ` · ${num(pass.partAmount)}` : ""}
            </button>
          )))}
        </>
      )}

      {/* Разбивать нельзя (заказ закрыт, часть уже выкуплена) — тогда «часть»
          не действие, а справка: строки уезжают в общий хвост. */}
      {(groups.rest.length > 0 || (groups.part.length > 0 && !splittable)) && (
        <>
          {/* Подпись группы не исчезает при разворачивании: без неё строки
              внизу выглядят продолжением «частей», а это ровно те пассы,
              которыми заказ закрывать нельзя. */}
          <button type="button" className={styles.gpFold} onClick={onToggleRest}>
            {showRest
              ? "цена не сходится · ⌃ свернуть"
              : `⌄ ещё ${groups.rest.length + (splittable ? 0 : groups.part.length)} — цена не сходится`}
          </button>
          {showRest && (
            <>
              {!splittable && groups.part.map(pass => row(pass, bySet ? null : (
                <button type="button" className={styles.btnSm} disabled={busyId === pass.gamepassId} onClick={() => onAttach(pass)}>Поставить…</button>
              )))}
              {groups.rest.map(pass => row(pass, pass.busyWith || bySet ? null : (
                <button type="button" className={styles.btnSm} disabled={busyId === pass.gamepassId} onClick={() => onAttach(pass)}>
                  {busyId === pass.gamepassId ? "Ставим…" : "Поставить…"}
                </button>
              )))}
              <div className={styles.gpEmpty}>
                {bySet
                  ? `Одним пассом заказ на ${num(orderAmount)} R$ не закрыть — нужен набор: ${passPricesText(orderAmount)}.`
                  : "«Поставить…» спросит подтверждение: цена не сходится с номиналом. Гард выкупа всё равно остановит покупку — заказ встанет уже на выкупе."}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
