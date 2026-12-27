"use client";
import { StatusIcon } from "@/components/admin/overview/shift";
import { SlidersHorizontal } from "lucide-react";
import { basketLabel } from "@/lib/wb-basket";
import { flagsConfirmText } from "@/lib/order-signals";
import { collapseFeed, orderChronology, orderFeed, orderHeadline, orderNow, orderStateWord, type ChronologyJourneyItem } from "@/lib/order-feed";
import { Fragment, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import type React from "react";
import { RefreshCw } from "lucide-react";
import { C, SHADOW, tabular, MONO } from "../theme";
import { ageColor, fmtAge } from "../age";
import { haptic } from "../haptics";
import BottomSheet from "../BottomSheet";
import { RECENT_KEY, readRecentOrders } from "../BottomNav";
import type { OrdersCommand } from "../TwaApp";
import { toast } from "../Toast";
import { copyText } from "../clipboard";
import OrderSheet, { type MatchedOrder, type RebindUser } from "../OrderSheet";
import NickGamepasses from "../NickGamepasses";
import { AskBuyerForm, AttachGamepassForm, KeyCreateForm } from "../GamepassTools";
import { OrderComposition, OrderPlaceBlock } from "../OrderSettingsBlocks";
import WbClaimPanel from "../WbClaimPanel";
import ReviewProofPanel from "../ReviewProofPanel";
import OrderKeyPanel from "../OrderKeyPanel";
import BuyerSnapshotPanel, { snapshotAnchor } from "../BuyerSnapshotPanel";
import RobuxPanel from "../RobuxPanel";
import { AWAITING_SCHEDULE } from "../../../../../bots/shared/buyer-reminders";
import { parseGamepassRef, parseGamepassRefs } from "@/lib/gamepass-id";
import { isUnpaidDirect } from "@/lib/buyout-queue";
import { gamepassToolsFor, type GamepassToolId } from "@/lib/gamepass-tools";
import FirstInLineBlock from "../FirstInLineBlock";
import { RbxrubyOrderSection } from "../RbxrubyTwa";
import {
  canRebuy,
  orderBadge as sharedOrderBadge,
  orderFlag as sharedOrderFlag,
  nextStepFor as sharedNextStep,
  primaryActionFor as sharedPrimaryAction,
  packDuplicates,
  readinessFor,
  waitSplit,
  type Tone,
} from "@/lib/order-presentation";
import { OrderClock, OrderTimes, WaitHair, WaitMoments, WaitRelay, WaitRing, type StepState } from "@/components/wait-ring";
import { HOLD_PRESETS, parseAdminNote } from "@/lib/order-hold";
import { expectedGamepassPrice, netFromPrice } from "@/lib/gamepass-plan";
import { MAX_SPLIT_PARTS } from "@/lib/order-gamepass-split";
import { canOrderAction, ORDER_ACTION_OFF_LABEL, ORDER_ACTIONS } from "@/lib/order-actions";
import { buildBuyoutSummary, robuxView, type BuyoutOrderInput } from "@/lib/buyout-summary";

/** ❄️ Цвет заморозки. Живёт в теме — здесь только короткий псевдоним. */
const ICE = C.ice;

/* Тон приходит из общего `order-presentation`: правило «какой бейдж, какое
   действие, что во флаге» одно на TWA и сайт, а красит его каждый экран своей
   палитрой. Здесь — тёмная палитра TWA. */
const TONE: Record<Tone, string> = {
  green: C.green, yellow: C.yellow, orange: C.orange, red: C.red,
  blue: C.blue, ice: ICE, accent: C.accent, muted: C.textTertiary, pink: C.pink, purple: C.purple,
};

type OrderStatus = "AWAITING_PAYMENT" | "PAYMENT_PENDING" | "AWAITING_GAMEPASS" | "PENDING" | "IN_PROGRESS" | "COMPLETED" | "REJECTED" | "ERROR";
// ATTENTION — не чип, а серверная выборка «Требуют внимания» для вкладки «Все».
/* Список вкладок — из `@/lib/order-queue`, где живут их границы. Копия здесь
   уже один раз разошлась с сервером; `import type` стирается при компиляции,
   поэтому prisma в клиентский бандл не попадает (значение отсюда импортировать
   нельзя). */
import type { FilterTab } from "@/lib/order-queue";
import SignalsBoard from "../SignalsBoard";
import { forgetRecentSearches, loadRecentSearches, rememberRecentSearch } from "@/lib/recent-searches";
import { buyerJourney, journeySinceText, journeyTimer, type JourneyEventRow, type JourneyNext } from "@/lib/buyer-journey";
import type { BuyerStepKind } from "../../../../../bots/shared/buyer-step";
import { JourneyBlock, JourneyHistorySheet, JourneyTrack } from "../BuyerJourney";
import type { LaneId, OrderNarrow, OrderSlice, OrderSlicesPayload, SliceKey } from "@/lib/order-slices";
import type { OrderRisk } from "@/lib/order-risk-types";
import type { OrderContactSummary } from "@/lib/order-contact";
import { replyForOrder } from "@/lib/order-reply";
import ConfirmBuyoutSheet from "../ConfirmBuyoutSheet";
import { FavoriteIcon, RAISE_MARK, RaiseIcon } from "@/components/icons/order-marks";
import { RB_BUYNOW, type RbxrubyRowMark, type RbxrubySplitCounts, type RbxrubyView } from "@/lib/rbxruby-view";
import { HOLD_KINDS, HOLD_KIND_META, type HoldKind } from "@/lib/hold-kinds-meta";
import { BuyerDossierSheet, BuyerLine, ReviewPlaque } from "../RiskBits";
import { vkCommunityDialogUrl } from "../../../../../bots/shared/vk-links";
import { useOrderPrice } from "@/lib/use-order-price";
import { READY_STATUSES } from "@/lib/order-presentation";
import { gpLiveKey } from "@/lib/gp-live-key";

// «Ждут ссылку»: сервер отдаёт первые N — самые свежие, дальше хвост от самых
// старых (см. fetchAwaitingLinkHybrid в api/twa/orders). Здесь — для разделителя.
const AWAITING_LINK_HEAD = 5;

/** Часть разбитого выкупа: заказ закрывается несколькими геймпассами. */
interface SplitPart {
  id: string;
  gamepassId: string;
  amount: number;
  position: number;
  chargedPrice: number | null;
  purchasedAt: string | null;
}

/** Живая часть поиска: Roblox отвечает медленнее БД, поэтому приходит отдельно. */
interface LiveGamepass {
  gamepassId: number;
  name: string;
  price: number;
  sellerName: string | null;
  isForSale: boolean;
  matchReason: string;
}
interface LiveDbsOrder {
  id: string;
  wbOrderId: string;
  buyerName: string | null;
  denomination: number | null;
  code: string | null;
  /** `cancelled` — покупатель забрал деньги; это НЕ «закрыт». */
  state: "cancelled" | "closed" | "open";
  /** Готовая строка состояния: воронка выкупа, если она началась. */
  label: string;
}
interface LiveSearch {
  gamepasses: LiveGamepass[];
  dbs: LiveDbsOrder[];
  partialErrors: string[];
}

interface Order {
  /** RBXRUBY выкупает прямо сейчас (`api/twa/orders`) — руками не покупать. */
  rbxrubyOpen?: boolean;
  /** ✋/🤖 «К выкупу»: выкупит RBXRUBY сам или только руками — и почему (30.11.2026). */
  rbx?: RbxrubyRowMark;
  id: string;
  amount: number;
  /** Отзыв и покупатель WB (30.10.2026) — приезжает с обогащением. */
  risk?: OrderRisk | null;
  /** 📣 Писал в поддержку за неделю (16.11.2026) — тоже с обогащением. */
  contact?: OrderContactSummary | null;
  gamepassUrl: string | null;
  /** Пусто у обычного заказа — тогда работает единственный `gamepassUrl`. */
  splitGamepasses?: SplitPart[];
  status: OrderStatus;
  platform: string;
  wbCode: string;
  rejectionReason: string | null;
  adminNote: string | null;
  buyoutErrorCode: string | null;
  /** ❄️ Заморозка: «не выкупать, но и не удалять». Признак ПОВЕРХ статуса. */
  heldAt: string | null;
  heldReason: string | null;
  heldBy: string | null;
  /** 🛡 Разморожен админом вручную (11.11.2026): автоматика больше не морозит,
   *  кроме нового плохого отзыва и возврата денег. */
  manualReleaseAt?: string | null;
  manualReleaseBy?: string | null;
  /** 🏷 Пометки (11.11.2026): «возврат открыт», «висит» — видно, выкуп не блокирует. */
  flags?: unknown;
  flaggedAt?: string | null;
  /** ⚡ Поднят руками наверх очереди («выкупать первым»). Тоже поверх статуса. */
  priorityAt?: string | null;
  priorityBy?: string | null;
  /** 🔁 Перевыкуп: был выкуплен, но не дошёл — вернули в очередь первым. */
  rebuyAt?: string | null;
  rebuyReason?: string | null;
  rebuyBy?: string | null;
  isDirectOrder: boolean;
  isFavorite: boolean;
  paymentDetails: string | null;
  purchaseRate: number | null;
  createdAt: string;
  updatedAt: string;
  pendingAt: string | null;
  /** ⏱ Стал выкупаемым (пришёл пасс/ключ) — граница «у покупателя» / «у нас» (30.11.2026). */
  readyAt?: string | null;
  /** Момент выкупа. Приходил на клиент и раньше, но не был описан типом — и
   *  потому не рисовался нигде: «выкуплен или нет» приходилось выяснять по
   *  серой строке «выкуп: вручную» (49ANALQ, владелец, 08.09.2026). */
  completedAt: string | null;
  /** Кто нажал «Выкуплено» — выводится из `OrderEvent` на сервере. У автовыкупа
   *  пусто: там покупателя называет `purchaserUsername` (аккаунт донора). */
  completedBy?: string | null;
  /** Факты о выкупе из журнала: списано, ответ на опрос, обращения после
   *  выкупа (сервер, `buyoutFactsFromEvents`, 27.10.2026). */
  buyoutFacts?: BuyoutOrderInput["buyoutFacts"];
  /** Цена продажи (копейки): WB — цена у маркетплейса, прямой — счёт. */
  saleAmountKopecks?: number | null;
  /** Оплата прямого заказа подтверждена. null у прямого = вне очереди выкупа. */
  paidAt: string | null;
  takenAt: string | null;
  /** Сколько напоминаний «создай геймпасс» бот уже отправил (0…4, расписание — `bots/shared/buyer-reminders.ts`). */
  remindersSent?: number | null;
  robloxUsername: string | null;
  probableNick: string | null;
  probableNickAt?: string | null;
  /** 🧭 События пути покупателя (до 12 последних) — только у незакрытых. */
  journeyEvents?: JourneyEventRow[];
  /** 🧾 Строка «у клиента» для ленты (14.12.2026) — из ядра снимка, только у незакрытых. */
  clientLine?: { focus: string; problem: boolean } | null;
  gpWatchNotifiedPassId: string | null;
  /** П3: клиент ответил «❌ Не мой ник» на GP-watch-пинг — дожимать вручную. */
  gpWatchDeclinedAt: string | null;
  purchaserUsername: string | null;
  orderSource: "WB" | "WB_DBS" | "DIRECT" | "AVITO" | "MANUAL" | "SITE";
  reviewStatus: "PENDING" | "SUBMITTED" | null;
  userOrderNumber: number | null;
  userOrderTotal: number | null;
  /** true — сообщество не может написать VK-юзеру (VK 901); только личка менеджера. */
  vkUnreachable?: boolean | null;
  paymentAttempts?: Array<{
    status: "CREATED" | "INITIATED" | "AUTHORIZED" | "CONFIRMED" | "REJECTED" | "CANCELED" | "FAILED" | "PARTIALLY_REFUNDED" | "REFUNDED";
    amountKopecks: number;
    refundedAmountKopecks: number;
  }>;
  user: {
    tgId: string | null;
    vkId: string | null;
    name: string | null;
    username: string | null;
    balance: number | null;
    reviewBonusGrantedAt: string | null;
  };
}

/** Заявка прямого заказа (DirectIntent) — «⏳ Ожидаем реквизиты». */
interface Intent {
  id: string;
  amount: number;
  bonus: number;
  totalAmount: number;
  rublePrice: number;
  robloxUsername: string;
  gamepassId: string;
  gamepassUrl: string;
  /** Набор пассов (как коридор ВБ: 1500 + 500 под 2000); `null` — одиночный пасс. */
  parts?: { gamepassId: string; amount: number }[] | null;
  platform: string;
  createdAt: string;
  prevOrders: number;
  user: Order["user"];
}

interface OrdersData {
  orders: Order[];
  total: number;
  counts: Record<string, number>;
  sums?: Record<string, number> | null;
  oldest?: Record<string, string | null> | null;
  /** Шапка среза: деньги, полосы источников, препятствия, возраст, «сегодня». */
  slices?: OrderSlicesPayload | null;
  /** Счётчики подвкладок «Заморожены» по причине. */
  heldKinds?: Record<HoldKind, number> | null;
  /** ✋/🤖 «К выкупу»: сколько руками и сколько выкупит RBXRUBY (30.11.2026). */
  rbxSplit?: RbxrubySplitCounts | null;
  page: number;
  pages: number;
}

interface EnrichValue {
  userOrderNumber: number | null;
  userOrderTotal: number | null;
  reviewStatus: "PENDING" | "SUBMITTED" | null;
  vkUnreachable?: boolean | null;
  /** 🧭 События пути покупателя — только у незакрытых. */
  journeyEvents?: JourneyEventRow[];
  risk?: OrderRisk | null;
  contact?: OrderContactSummary | null;
  clientLine?: { focus: string; problem: boolean } | null;
  /** 💎 Только у выкупленных: ответ на опрос и кто выкупил (14.12.2026). */
  buyoutFacts?: BuyoutOrderInput["buyoutFacts"];
  completedBy?: string | null;
}

/** Живая проверка ГП (gp-live-check): фактическая цена vs ожидаемая по номиналу. */
interface GpLiveInfo {
  expected: number;
  livePrice: number | null;
  isForSale: boolean | null;
  priceMismatch: boolean;
  reusedIn: string | null;
}

const TAB_META: Record<FilterTab, { label: string; color: string }> = {
  WORK:          { label: "В работе",       color: C.accent },
  ALL:           { label: "Все",            color: C.textPrimary },
  BUYOUT:        { label: "К выкупу",       color: C.green },
  DIRECT:        { label: "Прямой",         color: C.blue },
  NEW:           { label: "Новые",          color: C.accent },
  ERROR:         { label: "Ошибка",         color: C.red },
  AWAITING_LINK: { label: "Ждут ссылку",    color: C.yellow },
  STALE_LINK:    { label: "Молчат",          color: C.orange },
  DONE:          { label: "Готово",          color: C.green },
  REJECTED:      { label: "Отменены",        color: C.red },
  FAVORITES:     { label: "Избранное",      color: "#ffd60a" },
  ATTENTION:     { label: "Требуют внимания", color: C.orange },
  HELD:          { label: "Заморожены",      color: ICE },
  FLAGGED:       { label: "🏷 С пометками",   color: C.orange },
};

/* ── Срезы ───────────────────────────────────────────────────────────────────
   Срез — это не статус в базе, а работа: что вы собираетесь с этими заказами
   делать. Поэтому они названы глаголом и стоят одним рядом.

   Раньше здесь было три этажа навигации: сегмент «В работе / Все / История»,
   ряд из одиннадцати чипов и мини-дашборд с виджетами — вместе они занимали
   треть экрана и заставляли выбирать, ещё не начав работать. Всё, что не
   является ежедневной работой, уехало в шторку «Фильтры»; ни одна вкладка не
   исчезла, и новых статусов БД срезы не заводят.
   ────────────────────────────────────────────────────────────────────────── */
const SLICES: { id: SliceKey; label: string; till: string; color: string }[] = [
  { id: "BUYOUT",        label: "Выкупить", till: "К выкупу",    color: C.green },
  { id: "ERROR",         label: "Починить", till: "Ошибки",      color: C.red },
  { id: "AWAITING_LINK", label: "Помочь",   till: "Ждут пасс",   color: C.yellow },
  { id: "DONE",          label: "История",  till: "История",     color: C.accent },
];

const SLICE_IDS = new Set<string>(SLICES.map(s => s.id));

/* Что уехало в шторку «Фильтры»: всё, что не является ежедневной работой. */
/* «Требуют внимания» в списке нет: это не вкладка, а серверная подборка внутри
   «Все», и своей строкой она стояла бы в шторке дважды. Её строка — отдельная,
   ниже. */
const SHEET_FILTERS: FilterTab[] = [
  "ALL", "WORK", "NEW", "DIRECT", "FAVORITES", "REJECTED", "FLAGGED", "HELD", "STALE_LINK",
];

const LANE_META: Record<LaneId, { label: string; color: string }> = {
  WB:     { label: "ВБ",     color: C.green },
  WB_DBS: { label: "DBS",    color: C.blue },
  DIRECT: { label: "Прямые", color: C.accent },
};
/* Очереди, где выгрузка ID геймпассов имеет смысл: заказ уже с геймпассом и ждёт выкупа.
   Список синхронен `GAMEPASS_EXPORT_TABS` в `api/twa/orders`. */
const EXPORTABLE_TABS = new Set<FilterTab>(["BUYOUT", "DIRECT", "WORK", "ERROR", "ATTENTION"]);
const COUNTABLE_EXPORT_TABS = new Set<FilterTab>(["BUYOUT", "DIRECT"]);

function orderTabBadge(order: Order): { label: string; color: string } | null {
  const badge = sharedOrderBadge(order as never);
  return badge ? { label: badge.label, color: TONE[badge.tone] } : null;
}

/* ── Главное действие карточки ───────────────────────────────────────────────
   Одна цель на карточку, видимая прямо из ленты: цикл выкупа — «скопировал ID
   → купил в доноре → отметил Выкуплено», и второй шаг обязан быть в один тап.

   Функция чистая и одна на все срезы: подпись определяется СОСТОЯНИЕМ заказа,
   а не вкладкой, на которой он показан. Иначе один и тот же заказ предлагал бы
   в «Выкупить» и в «Все» разные кнопки — и однажды не ту.
   ────────────────────────────────────────────────────────────────────────── */
type CardActionTone = "green" | "blue" | "ice";
interface CardAction {
  /** `contact` открывает диалог с клиентом, остальное — POST в /api/twa/orders. */
  kind: "action" | "contact";
  action?: string;
  icon: string;
  label: string;
  tone: CardActionTone;
}

function primaryActionFor(order: Order, live?: GpLiveInfo): CardAction | null {
  const action = sharedPrimaryAction(order as never, live);
  return action ? { ...action, tone: action.tone as CardActionTone } : null;
}

/* ── Строка-флаг карточки ────────────────────────────────────────────────────
   Появляется только когда есть что сказать, и красится по смыслу: зелёная —
   пасс проверен и годен, оранжевая — цена разошлась с номиналом, красная —
   выкупать нельзя (пасс снят, рег. цена, клиент недостижим).

   Порядок веток = порядок срочности. Он важнее полноты: строка одна, и если
   пасс снят с продажи, а бот вдобавок не достучался в VK, менеджеру нужно
   узнать про пасс — второе он увидит в досье.
   ────────────────────────────────────────────────────────────────────────── */
function cardFlag(order: Order, live: GpLiveInfo | undefined, reminders: number, packDupIn?: string | null): { text: string; color: string; tone: Tone } | null {
  const flag = sharedOrderFlag(order as never, live, reminders, { packDupIn });
  return flag ? { text: flag.text, color: TONE[flag.tone], tone: flag.tone } : null;
}

/** ID пассов заказа — для поиска повторов внутри очереди. */
function orderPassIds(order: Order): string[] {
  const split = order.splitGamepasses ?? [];
  if (split.length > 0) return split.map(part => part.gamepassId);
  const id = extractGamepassId(order.gamepassUrl) ?? parseGamepassRef(order.gamepassUrl);
  return id ? [id] : [];
}

/* Полоса готовности (4 шага) заменена полосой пути покупателя (5 шагов) —
   `JourneyTrack` в `../BuyerJourney`, 28.10.2026. `readinessFor` остаётся:
   по нему карточка решает «готов к выкупу». */

/* ───────────── Time formatting ───────────── */

function CopyBtn({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="twa-press-sm"
      onClick={e => {
        e.stopPropagation();
        copyText(text);
        haptic.impact("light");
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
        if (label) toast(`${label} скопирован`, "success");
      }}
      style={{
        background: copied ? `${C.green}26` : "transparent",
        border: "none",
        borderRadius: 8,
        color: copied ? C.green : C.textSecondary,
        fontSize: 14,
        fontWeight: 500,
        padding: "8px 14px",
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      {copied ? "✓" : "Скопировать"}
    </button>
  );
}

/* ───────────── Выгрузка ID геймпассов очереди ───────────── */

interface GamepassExportItem {
  wbCode: string; gamepassId: string; gamepassUrl: string; amount: number;
  status: string; orderSource: string; robloxUsername: string | null; waitingHours: number;
}
interface GamepassExportData {
  tab: string; total: number; totalRobux: number;
  skippedUnpaid: number; skippedNoGamepass: number; truncated: boolean;
  items: GamepassExportItem[];
  /** ✋ Не вошли: их выкупит RBXRUBY сам (30.11.2026). */
  rbxHidden?: number;
}

type ExportFormat = "ids" | "table" | "urls";

const EXPORT_FORMATS: { id: ExportFormat; label: string }[] = [
  { id: "ids",   label: "Только ID" },
  { id: "table", label: "ID · ник · R$" },
  { id: "urls",  label: "Ссылки" },
];

/* Выкупаем вручную, поэтому нужен весь список ID сразу: по одному из карточек — долго.
   Формат по умолчанию — чистые ID построчно, чтобы можно было вставить пачкой. */
function buildExportText(items: GamepassExportItem[], format: ExportFormat) {
  if (format === "urls") return items.map(i => `https://www.roblox.com/game-pass/${i.gamepassId}`).join("\n");
  if (format === "table") {
    return items.map(i => [i.gamepassId, i.robloxUsername ?? "—", `${i.amount} R$`, i.wbCode].join(" · ")).join("\n");
  }
  return items.map(i => i.gamepassId).join("\n");
}

function GamepassExportSheet({ token, tab, tabLabel, onClose, rbx }: {
  token: string; tab: FilterTab; tabLabel: string; onClose: () => void;
  /** ✋ «Руками» в «К выкупу» — выгрузка без тех, кого выкупит RBXRUBY (30.11.2026). */
  rbx?: "manual" | "auto";
}) {
  const [data, setData] = useState<GamepassExportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [format, setFormat] = useState<ExportFormat>("ids");

  useEffect(() => {
    let alive = true;
    fetch(`/api/twa/orders?export=gamepass-ids&status=${tab}${rbx ? `&rbx=${rbx}` : ""}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (alive) setData(d); })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token, tab, rbx]);

  const text = data ? buildExportText(data.items, format) : "";

  return (
    <BottomSheet open onClose={onClose} ariaLabel={`Выгрузка ID геймпассов — ${tabLabel}`}>
      <div style={{ padding: "4px 18px 8px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>ID геймпассов · {tabLabel}</div>
          <div style={{ fontSize: 14, color: C.textSecondary, marginTop: 4 }}>
            {loading ? "Собираю очередь…" : data
              ? <>{data.total} шт · {data.totalRobux.toLocaleString("ru-RU")} R$ к выкупу{data.rbxHidden ? ` · без ${data.rbxHidden}, их выкупит RBXRUBY` : ""}</>
              : "Не удалось загрузить"}
          </div>
        </div>

        {!loading && data && data.total > 0 && (
          <>
            <div style={{ display: "flex", background: C.elevated, borderRadius: 10, padding: 3, gap: 2 }}>
              {EXPORT_FORMATS.map(f => (
                <button
                  key={f.id}
                  type="button"
                  className="twa-press-sm"
                  onClick={() => { haptic.select(); setFormat(f.id); }}
                  style={{
                    flex: 1, padding: "7px 0", borderRadius: 8, border: "none", cursor: "pointer",
                    fontSize: 14, fontWeight: format === f.id ? 600 : 400, whiteSpace: "nowrap",
                    background: format === f.id ? C.card : "transparent",
                    color: format === f.id ? C.textPrimary : C.textSecondary,
                  }}
                >{f.label}</button>
              ))}
            </div>

            <textarea
              readOnly
              value={text}
              onFocus={e => e.currentTarget.select()}
              style={{
                width: "100%", minHeight: 190, maxHeight: 320, resize: "vertical",
                background: C.bgElevated, color: C.textPrimary, border: `1px solid ${C.border}`,
                borderRadius: 12, padding: 12, fontSize: 14, fontFamily: MONO, lineHeight: 1.5,
                ...tabular,
              }}
            />

            {(data.skippedUnpaid > 0 || data.skippedNoGamepass > 0 || data.truncated) && (
              <div style={{ fontSize: 14, color: C.textSecondary, lineHeight: 1.5 }}>
                {data.skippedUnpaid > 0 && <div>· не вошли неоплаченные прямые: {data.skippedUnpaid}</div>}
                {data.skippedNoGamepass > 0 && <div>· без ссылки на геймпасс: {data.skippedNoGamepass}</div>}
                {data.truncated && <div>· показаны первые 500 заказов очереди</div>}
              </div>
            )}
          </>
        )}

        {!loading && data && data.total === 0 && (
          <div style={{ fontSize: 14, color: C.textSecondary }}>
            В очереди «{tabLabel}» нет заказов с геймпассом.
            {data.skippedUnpaid > 0 && <> Неоплаченных прямых: {data.skippedUnpaid}.</>}
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 10, padding: "0 18px" }}>
        <button
          type="button"
          className="twa-press-sm"
          disabled={!text}
          onClick={() => {
            copyText(text);
            haptic.impact("medium");
            toast(`${data?.total ?? 0} ID скопировано`, "success");
          }}
          style={{
            flex: 1, padding: "14px 0", borderRadius: 12, border: "none",
            background: text ? C.accent : C.elevated, color: text ? "#fff" : C.textTertiary,
            fontSize: 16, fontWeight: 600, cursor: text ? "pointer" : "default",
          }}
        >Скопировать всё</button>
        <button
          type="button"
          className="twa-press-sm"
          onClick={onClose}
          style={{
            padding: "14px 20px", borderRadius: 12, border: "none",
            background: C.elevated, color: C.textPrimary, fontSize: 16, cursor: "pointer",
          }}
        >Закрыть</button>
      </div>
    </BottomSheet>
  );
}

/* ───────────── Contact ───────────── */
function openContact(user: Order["user"]) {
  const tg = (typeof window !== "undefined" ? window.Telegram?.WebApp : undefined) as any;
  if (user.username) {
    const url = `https://t.me/${user.username}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(url);
    else window.open(url, "_blank");
    return;
  }
  if (user.tgId) {
    const deepLink = `tg://user?id=${user.tgId}`;
    try { tg?.openLink?.(deepLink); } catch {}
    try { window.location.href = deepLink; } catch {}
    copyText(String(user.tgId));
    toast(`ID ${user.tgId} скопирован`, "success");
    return;
  }
  if (user.vkId) {
    const url = vkCommunityDialogUrl(user.vkId);
    if (tg?.openLink) tg.openLink(url);
    else window.open(url, "_blank");
  }
}

function userShortName(u: Order["user"]): string {
  if (u.username) return `@${u.username}`;
  const realName = u.name && u.name !== "VK User" ? u.name : null;
  if (realName) {
    const parts = realName.split(" ");
    return parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : parts[0];
  }
  if (u.tgId) return `TG ${u.tgId}`;
  if (u.vkId) return `VK ${u.vkId}`;
  return "—";
}

function extractGamepassId(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/game-pass(?:es)?\/(\d+)/i);
  return m ? m[1] : null;
}

type ActionResult = { ok: boolean; error?: string };

/* ───────────── DataRow ───────────── */
/* ── ✅ Блок «Выкуплен» (27.10.2026) ─────────────────────────────────────────
   Первое, что видно в открытом выкупленном заказе: когда, кто, сколько
   списано, дошло ли уведомление, что ответил покупатель. Строки собирает
   общий `buildBuyoutSummary` — тот же блок стоит в досье на сайте. */

/* ✅ Выкуплен — одна строка: когда и кто (16.11.2026, владелец: «нам не надо
   объяснять себе, что робуксы в пути»). Повтор уведомления — в «···»; здесь
   кнопка появляется, только если уведомление клиенту НЕ дошло. */
function BuyoutBlock({ order, by, onResend, resendBusy, compact = false }: { order: Order; by: string | null; onResend: () => void; resendBusy: boolean; compact?: boolean }) {
  const sum = buildBuyoutSummary(order as unknown as BuyoutOrderInput);
  if (!sum) return null;
  const noticeFailed = sum.rows.some(r => r.key === "notice" && r.tone === "red");
  /* С кольцом в паспорте «✓ когда · кто» уже стоит под ником — здесь остаётся только беда. */
  if (compact && !noticeFailed) return null;
  return (
    <section aria-label="Заказ выкуплен" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {!compact && <ReadyLineTwa text={`Выкуплен ${sum.when}`} side={by ?? undefined} />}
      {noticeFailed && (
        <button type="button" className="twa-press-sm" disabled={resendBusy}
          onClick={e => { e.stopPropagation(); onResend(); }}
          style={{
            width: "100%", minHeight: 44, borderRadius: 12, border: "none",
            background: `${C.red}1f`, color: C.red, fontSize: 15, fontWeight: 650, cursor: "pointer", opacity: resendBusy ? 0.5 : 1,
          }}>
          {resendBusy ? "Отправляю…" : "Уведомление клиенту не дошло — отправить ещё раз"}
        </button>
      )}
    </section>
  );
}

/** Зелёная строка «всё в порядке»: галочка, текст, справа — кто. */
function ReadyLineTwa({ text, side }: { text: string; side?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 46, padding: "0 14px", borderRadius: 14, background: `${C.green}1a` }}>
      <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: 10, background: C.green, color: "#04160b", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 900, flexShrink: 0 }}>✓</span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 650, color: "#6ee58d" }}>{text}</span>
      {side && <span style={{ fontSize: 14, color: C.textSecondary }}>{side}</span>}
    </div>
  );
}

function pluralTimes(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} раза`;
  return `${n} раз`;
}

const CONTACT_CHANNEL: Record<string, string> = { TG: "TG", VK: "VK", WB: "чат WB" };
const CONTACT_KIND: Record<OrderContactSummary["kind"], string> = {
  rush: "Пишет в поддержку", human: "Нужен человек", cancel: "Просит вернуть деньги",
};

/** Строка ленты: «писал 2 раза · 18ч назад · TG». */
function ContactLineTwa({ contact }: { contact: OrderContactSummary }) {
  return (
    <span style={{ display: "block", color: "#ff8a80", fontSize: 14, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
      писал {pluralTimes(contact.count)} · {fmtAge(contact.lastAt)} назад · {CONTACT_CHANNEL[contact.lastChannel] ?? contact.lastChannel}
    </span>
  );
}

/** Блок шторки: кто пишет, сколько раз, последние слова и «Ответ клиенту». */
function ContactBlockTwa({ contact, onReply }: { contact: OrderContactSummary; onReply: () => void }) {
  return (
    <div style={{ padding: "12px 14px", borderRadius: 14, background: "rgba(255,69,58,.12)" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <strong style={{ flex: 1, fontSize: 15, fontWeight: 650, color: "#ff8a80" }}>{CONTACT_KIND[contact.kind]} · {pluralTimes(contact.count)}</strong>
        <span style={{ fontSize: 14, color: "#c99a96" }}>{fmtAge(contact.lastAt)} назад · {CONTACT_CHANNEL[contact.lastChannel] ?? contact.lastChannel}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 15, lineHeight: 1.4, fontStyle: "italic", color: C.textPrimary, overflowWrap: "anywhere" }}>
          {contact.lastText ? `«${contact.lastText}»` : "нажал «Статус заказа»"}
        </span>
        <button type="button" className="twa-press-sm" onClick={e => { e.stopPropagation(); onReply(); }}
          style={{ flexShrink: 0, height: 38, padding: "0 14px", border: "none", borderRadius: 19, background: "rgba(255,255,255,.12)", color: C.textPrimary, fontSize: 14, fontWeight: 650, cursor: "pointer" }}>
          Ответ клиенту
        </button>
      </div>
    </div>
  );
}

function DataRow({ icon, children, copyText: ct }: {
  icon: string; children: React.ReactNode; copyText?: string;
}) {
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10,
      padding: "7px 0", minWidth: 0,
    }}>
      <span style={{ fontSize: 16, flexShrink: 0 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 500, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {children}
      </div>
      {ct && <CopyBtn text={ct} />}
    </div>
  );
}

/* ───────────── NotesEditor ───────────── */
function NotesEditor({ order, onSave }: { order: Order; onSave: (note: string) => Promise<ActionResult> }) {
  const [note, setNote] = useState(order.adminNote ?? "");
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState(false);
  const [editing, setEditing] = useState(false);
  const lastSaved = useRef(order.adminNote ?? "");
  useEffect(() => {
    if ((order.adminNote ?? "") !== lastSaved.current) {
      lastSaved.current = order.adminNote ?? "";
      setNote(order.adminNote ?? "");
    }
  }, [order.adminNote]);

  const dirty = note.trim() !== lastSaved.current.trim();

  async function commit() {
    if (!dirty || saving) return;
    setSaving(true);
    const res = await onSave(note.trim());
    setSaving(false);
    if (res.ok) {
      lastSaved.current = note.trim();
      haptic.notify("success");
      setFlash(true); setTimeout(() => setFlash(false), 1600);
    }
  }

  const hasNote = !!(order.adminNote && order.adminNote.trim());
  /* Заметка была одним жёлтым полем, где всё равнозначно: и «PENDING→ERROR»,
     и причина, по которой заказ нельзя трогать. Строки давно размечены
     маркерами ([РЕГ-ЦЕНА, [НИК?, [ПЕРЕНОС, [ЗАМОРОЗКА) — их просто не
     показывали отдельно. Новых полей в БД для этого не понадобилось. */
  const history = useMemo(() => parseAdminNote(order.adminNote), [order.adminNote]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: C.textTertiary }}>
          Заметки{history.length > 0 ? ` · ${history.length}` : ""}
        </span>
        {flash && <span style={{ fontSize: 14, color: C.green, fontWeight: 600 }}>✓</span>}
      </div>

      {history.length > 0 && (
        <div style={{
          display: "flex", flexDirection: "column", borderRadius: 14, overflow: "hidden",
          background: "rgba(255,255,255,0.055)",
        }}>
          {history.map((line, i) => {
            const frozen = line.kind === "hold";
            return (
              <div key={i} style={{
                padding: "9px 12px",
                borderTop: i === 0 ? "none" : "1px solid rgba(255,255,255,0.07)",
                ...(frozen ? { background: `${ICE}21`, borderLeft: `3px solid ${ICE}` } : {}),
              }}>
                {line.tag && (
                  <span style={{
                    display: "block", marginBottom: 2, fontFamily: MONO, fontSize: 14,
                    letterSpacing: ".03em",
                    color: frozen ? ICE : C.textTertiary,
                    fontWeight: frozen ? 600 : 400,
                  }}>
                    {line.tag}
                  </span>
                )}
                <span style={{
                  fontSize: 14, lineHeight: 1.45,
                  color: frozen ? C.textPrimary : C.textSecondary,
                  fontWeight: frozen ? 600 : 400,
                }}>
                  {line.text}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Текстовое поле правит заметку ЦЕЛИКОМ (семантика `set-note` не
          менялась), поэтому при непустой истории оно свёрнуто: иначе те же
          строки показывались бы дважды — разобранными и сырым текстом. */}
      {history.length > 0 && !editing && (
        <button
          className="twa-press-sm"
          onClick={e => { e.stopPropagation(); setEditing(true); }}
          style={{
            alignSelf: "flex-start", padding: "6px 12px", borderRadius: 8,
            border: `1px dashed ${C.border}`, background: "transparent",
            color: C.textTertiary, fontSize: 14, fontWeight: 600, cursor: "pointer",
          }}
        >
          ✎ Править текстом
        </button>
      )}

      {(history.length === 0 || editing) && (
        <textarea
          value={note}
          onChange={e => setNote(e.target.value)}
          onBlur={commit}
          onClick={e => e.stopPropagation()}
          placeholder="Заметка…"
          rows={history.length > 0 ? 5 : 2}
          style={{
            background: hasNote ? `${C.yellow}14` : "rgba(255,255,255,0.06)",
            border: hasNote ? `1px solid ${C.yellow}40` : "1px solid transparent",
            borderRadius: 10, color: C.textPrimary, fontSize: 15, lineHeight: 1.4,
            padding: "10px 12px", resize: "vertical", outline: "none",
            width: "100%", boxSizing: "border-box", fontFamily: "inherit",
          }}
        />
      )}
      {dirty && (
        <button
          className="twa-press"
          onClick={e => { e.stopPropagation(); commit(); }}
          disabled={saving}
          style={{
            alignSelf: "flex-start", padding: "8px 16px", borderRadius: 8, border: "none",
            background: C.accent, color: "#fff", fontSize: 14, fontWeight: 600,
            cursor: "pointer", opacity: saving ? 0.7 : 1,
          }}
        >
          {saving ? "…" : "Сохранить"}
        </button>
      )}
    </div>
  );
}

/* ───────────── ActionPanel per tab ───────────── */
/* Низ раздела «Где заказ». С 25.11.2026 ошибку, отмену и возврат к выкупу
   делает выбор места выше (с причиной; старый «✕» отменял без неё, и
   покупателю уходило «причина: не указана»), заморозку — переключатель.
   Здесь остаётся только то, чего там нет: «Выкуплено» и статус оплаты. */
function ActionPanel({
  order, currentTab, onRunAction, showComplete = true,
}: {
  order: Order;
  /** «Выкуплено» уже стоит в закреплённом низу шторки — второй раз не нужно. */
  showComplete?: boolean;
  currentTab: FilterTab;
  token: string;
  onRunAction: (action: string, reason?: string) => Promise<ActionResult>;
  onPurchaseDone?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const busyRef = useRef(false);

  const showPanel = currentTab === "BUYOUT" || currentTab === "DIRECT" || currentTab === "ERROR";
  if (!showPanel || order.heldAt) return null;

  async function doAction(action: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    await onRunAction(action);
    setLoading(false);
    busyRef.current = false;
  }

  // Прямой заказ до подтверждения оплаты: выкупать/завершать нечего (сервер
  // отвергнет), оплату подтверждает скриншот в боте.
  if (["AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(order.status)) {
    return (
      <div style={{ padding: "12px 16px 16px" }}>
        <span style={{
          display: "block", padding: "12px 14px", borderRadius: 12,
          background: `${C.yellow}14`, color: C.yellow, fontSize: 14, fontWeight: 600,
        }}>
          💳 {order.status === "PAYMENT_PENDING" ? "Ждём оплату — скрин придёт в бота" : "Ожидает реквизиты"}
        </span>
      </div>
    );
  }

  const split = order.splitGamepasses ?? [];
  const splitAllDone = split.length > 0 && split.every(p => p.purchasedAt);
  if (!showComplete && !splitAllDone) return null;

  return (
    <div style={{ display: "flex", gap: 8, padding: "12px 16px 16px" }}>
      {/* «Выкупить» — автовыкуп с донора — спрятан вместе с донором. */}
      {splitAllDone && (
        <span style={{
          flex: 2, display: "flex", alignItems: "center", justifyContent: "center",
          padding: "14px", borderRadius: 12, background: `${C.green}1f`, color: C.green,
          fontSize: 14, fontWeight: 700, textAlign: "center",
        }}>
          Все {split.length} части отмечены
        </span>
      )}
      {showComplete && <button className="twa-press" onClick={() => doAction("complete")} disabled={loading}
        style={{
          flex: splitAllDone ? 2 : 1, padding: "14px", border: "none", borderRadius: 12,
          background: splitAllDone ? "rgba(48,209,88,0.22)" : "rgba(10,132,255,0.12)",
          color: splitAllDone ? C.green : C.blue,
          fontSize: 15, fontWeight: splitAllDone ? 700 : 600, cursor: "pointer", opacity: loading ? 0.5 : 1,
        }}>
        Выкуплено
      </button>}
    </div>
  );
}

/* ───────────── MoveToModal ───────────── */
// Все разделы, кроме текущего (перенаправляем ИЗ него — выбор себя бессмыслен,
// фильтруется по currentTab). «Все» намеренно не является целью: это общая куча.
const MOVE_TARGETS: { id: string; label: string; color: string }[] = [
  { id: "BUYOUT", label: "К выкупу", color: C.green },
  { id: "DIRECT", label: "Прямой выкуп", color: C.blue },
  { id: "NEW", label: "Новые", color: C.accent },
  { id: "ERROR", label: "Ошибка", color: C.red },
  { id: "AWAITING_LINK", label: "Ждут ссылку", color: C.yellow },
  { id: "DONE", label: "Готово", color: C.green },
  { id: "REJECTED", label: "Отменены", color: C.red },
  { id: "FAVORITES", label: "Избранное", color: "#ffd60a" },
];

function MoveToModal({ order, token, currentTab, onDone, onClose }: {
  order: Order; token: string; currentTab: FilterTab; onDone: () => void; onClose: () => void;
}) {
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    if (!target || !note.trim()) {
      toast("Выберите раздел и напишите заметку", "error");
      return;
    }
    setLoading(true);
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "move-to", orderId: order.id, target, note: note.trim() }),
      });
      const d = await r.json();
      if (!r.ok) { toast(d.error ?? "Ошибка", "error"); return; }
      haptic.notify("success");
      toast("Перенесено", "success");
      onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setLoading(false); }
  }

  return (
    <div onClick={e => e.stopPropagation()} style={{
      padding: "12px 14px 14px",
      borderTop: `1px solid ${C.hairline}`,
      background: "rgba(0,0,0,0.15)",
      display: "flex", flexDirection: "column", gap: 10,
    }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: C.textSecondary }}>Перевести в раздел:</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
        {MOVE_TARGETS.filter(t => t.id !== currentTab).map(t => (
          <button key={t.id} className="twa-press-sm"
            onClick={() => setTarget(t.id)}
            style={{
              padding: "8px 14px", borderRadius: 999, border: "none", cursor: "pointer",
              background: target === t.id ? `${t.color}33` : "rgba(255,255,255,0.08)",
              color: target === t.id ? t.color : C.textSecondary,
              fontSize: 14, fontWeight: 600,
            }}>
            {t.label}
          </button>
        ))}
      </div>
      <textarea
        placeholder="Заметка (обязательно)…"
        value={note}
        onChange={e => setNote(e.target.value)}
        rows={2}
        style={{
          background: "rgba(255,255,255,0.06)", border: "none", borderRadius: 10,
          color: C.textPrimary, fontSize: 15, lineHeight: 1.4,
          padding: "10px 12px", resize: "none", outline: "none",
          width: "100%", boxSizing: "border-box", fontFamily: "inherit",
        }}
      />
      <div style={{ display: "flex", gap: 8 }}>
        <button className="twa-press" onClick={onClose}
          style={{ flex: 1, padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
          Отмена
        </button>
        <button className="twa-press" onClick={submit} disabled={loading || !target || !note.trim()}
          style={{ flex: 2, padding: "12px", borderRadius: 10, border: "none", background: C.accent, color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer", opacity: loading || !target || !note.trim() ? 0.5 : 1 }}>
          {loading ? "…" : "Перевести"}
        </button>
      </div>
    </div>
  );
}

/* ───────────── ❄️ HoldModal — заморозка заказа ─────────────
   Причина обязательна: через месяц «почему нельзя выкупать» не вспомнит никто,
   а заморозка без причины неотличима от забытого заказа. Четыре заготовки
   закрывают почти всё; текст можно дописать руками. */
function HoldModal({ order, onHold, onClose }: {
  order: Order;
  onHold: (reason: string) => Promise<ActionResult>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    const text = reason.trim();
    if (!text) { toast("Причина обязательна", "error"); return; }
    setLoading(true);
    const res = await onHold(text);
    setLoading(false);
    if (res.ok) onClose();
    else toast(res.error ?? "Ошибка", "error");
  }

  return (
    <div onClick={e => e.stopPropagation()} style={{
      padding: "12px 14px 14px",
      borderTop: `1px solid ${C.hairline}`,
      background: "rgba(0,0,0,0.15)",
      display: "flex", flexDirection: "column", gap: 10,
    }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: ICE }}>❄️ Заморозить заказ</div>
      <div style={{ fontSize: 14, color: C.textSecondary, fontFamily: MONO }}>
        {order.wbCode} · {order.robloxUsername ?? order.probableNick ?? "ник не указан"} · {order.amount.toLocaleString("ru-RU")} R$
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
        {HOLD_PRESETS.map(preset => (
          <button key={preset} className="twa-press-sm" onClick={() => setReason(preset)}
            style={{
              padding: "8px 13px", borderRadius: 999, cursor: "pointer",
              border: reason === preset ? `1px solid ${ICE}66` : "1px solid transparent",
              background: reason === preset ? `${ICE}29` : "rgba(255,255,255,0.08)",
              color: reason === preset ? ICE : C.textSecondary,
              fontSize: 14, fontWeight: 600,
            }}>
            {preset}
          </button>
        ))}
      </div>

      <textarea
        placeholder="Причина (обязательно)…"
        value={reason}
        onChange={e => setReason(e.target.value)}
        rows={2}
        style={{
          background: "rgba(255,255,255,0.06)", border: `1px solid ${C.border}`, borderRadius: 10,
          color: C.textPrimary, fontSize: 15, lineHeight: 1.4,
          padding: "10px 12px", resize: "none", outline: "none",
          width: "100%", boxSizing: "border-box", fontFamily: "inherit",
        }}
      />

      <div style={{
        display: "flex", gap: 9, padding: "11px 13px", borderRadius: 11,
        background: `${C.accent}1a`, border: `1px solid ${C.accent}42`,
        fontSize: 14, lineHeight: 1.45, color: C.textSecondary,
      }}>
        <span>💡</span>
        <span>
          Заказ останется на месте и никуда не пропадёт. Он выключается из{" "}
          <b style={{ color: C.accent }}>автовыкупа</b>,{" "}
          <b style={{ color: C.accent }}>очереди «К выкупу»</b> и{" "}
          <b style={{ color: C.accent }}>ручной покупки</b> — до разморозки.
        </span>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button className="twa-press" onClick={onClose}
          style={{ flex: 1, padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
          Отмена
        </button>
        <button className="twa-press" onClick={submit} disabled={loading || !reason.trim()}
          style={{ flex: 2, padding: "12px", borderRadius: 10, border: "none", background: ICE, color: "#0b1620", fontSize: 15, fontWeight: 700, cursor: "pointer", opacity: loading || !reason.trim() ? 0.5 : 1 }}>
          {loading ? "…" : "Заморозить"}
        </button>
      </div>
    </div>
  );
}


/* 🔁 «Не дошло — выкупить снова». Заказ из «Готово» уходит в очередь первым и
   с меткой перевыкупа. Причина обязательна: её читает тот, кто выкупает. */
const REBUY_PRESETS = ["Прислал скрин — робуксов нет", "Не пришло в Pending", "Выкуп не прошёл", "Купили не тот пасс"];

function RebuyModal({ order, onRebuy, onClose }: {
  order: Order;
  onRebuy: (reason: string) => Promise<ActionResult>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    const text = reason.trim();
    if (!text) { toast("Причина обязательна", "error"); return; }
    setLoading(true);
    const res = await onRebuy(text);
    setLoading(false);
    if (res.ok) onClose();
    else toast(res.error ?? "Ошибка", "error");
  }

  return (
    <div onClick={e => e.stopPropagation()} style={{
      padding: "12px 14px 14px",
      borderTop: `1px solid ${C.hairline}`,
      background: "rgba(0,0,0,0.15)",
      display: "flex", flexDirection: "column", gap: 10,
    }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: C.pink }}>🔁 Не дошло — выкупить снова</div>
      <div style={{ fontSize: 14, color: C.textSecondary, fontFamily: MONO }}>
        {order.wbCode} · {order.robloxUsername ?? order.probableNick ?? "ник не указан"} · {order.amount.toLocaleString("ru-RU")} R$
        {order.purchaserUsername ? ` · был: ${order.purchaserUsername}` : " · был закрыт вручную"}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
        {REBUY_PRESETS.map(preset => (
          <button key={preset} className="twa-press-sm" onClick={() => setReason(preset)}
            style={{
              padding: "8px 13px", borderRadius: 999, cursor: "pointer",
              border: reason === preset ? `1px solid ${C.pink}66` : "1px solid transparent",
              background: reason === preset ? `${C.pink}29` : "rgba(255,255,255,0.08)",
              color: reason === preset ? C.pink : C.textSecondary,
              fontSize: 14, fontWeight: 600,
            }}>
            {preset}
          </button>
        ))}
      </div>

      <textarea
        placeholder="Что прислал покупатель (обязательно)…"
        value={reason}
        onChange={e => setReason(e.target.value)}
        rows={2}
        style={{
          background: "rgba(255,255,255,0.06)", border: `1px solid ${C.border}`, borderRadius: 10,
          color: C.textPrimary, fontSize: 15, lineHeight: 1.4,
          padding: "10px 12px", resize: "none", outline: "none",
          width: "100%", boxSizing: "border-box", fontFamily: "inherit",
        }}
      />

      <div style={{
        display: "flex", gap: 9, padding: "11px 13px", borderRadius: 11,
        background: `${C.pink}1a`, border: `1px solid ${C.pink}42`,
        fontSize: 14, lineHeight: 1.45, color: C.textSecondary,
      }}>
        <span>💡</span>
        <span>
          Заказ вернётся в <b style={{ color: C.pink }}>«К выкупу» первым</b> с меткой «🔁 Перевыкуп».
          Клиенту сейчас ничего не уйдёт. Тот же пасс брать <b style={{ color: C.pink }}>с другого аккаунта</b>.
        </span>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button className="twa-press" onClick={onClose}
          style={{ flex: 1, padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
          Отмена
        </button>
        <button className="twa-press" onClick={submit} disabled={loading || !reason.trim()}
          style={{ flex: 2, padding: "12px", borderRadius: 10, border: "none", background: C.pink, color: "#2a0610", fontSize: 15, fontWeight: 700, cursor: "pointer", opacity: loading || !reason.trim() ? 0.5 : 1 }}>
          {loading ? "…" : "Вернуть к выкупу"}
        </button>
      </div>
    </div>
  );
}

function RefundModal({ order, token, onDone, onClose }: { order: Order; token: string; onDone: () => void; onClose: () => void }) {
  const payment = order.paymentAttempts?.[0];
  const remaining = payment ? payment.amountKopecks - payment.refundedAmountKopecks : 0;
  const [rubles, setRubles] = useState((remaining / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  async function submit() {
    const amountKopecks = Math.round(Number(rubles.replace(",", ".")) * 100);
    if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0 || amountKopecks > remaining) {
      toast("Проверь сумму возврата", "error"); return;
    }
    if (!window.confirm(`Вернуть ${(amountKopecks / 100).toFixed(2)} ₽ по заказу ${order.wbCode}?`)) return;
    setLoading(true);
    try {
      const response = await fetch("/api/twa/payments/refund", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId: order.id, amountKopecks, reason: reason.trim() || undefined, idempotencyKey: crypto.randomUUID() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { toast(data.error ?? "Возврат не отправлен", "error"); return; }
      haptic.notify("success"); toast("Возврат отправлен; ждём callback банка", "success"); onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setLoading(false); }
  }
  return (
    <div onClick={event => event.stopPropagation()} style={{ padding: "12px 14px", borderTop: `1px solid ${C.hairline}`, display: "flex", flexDirection: "column", gap: 8 }}>
      <b style={{ color: C.red }}>↩️ Возврат · доступно {(remaining / 100).toFixed(2)} ₽</b>
      <input value={rubles} onChange={event => setRubles(event.target.value)} inputMode="decimal" placeholder="Сумма, ₽" style={{ background: C.elevated, color: C.textPrimary, border: 0, borderRadius: 10, padding: 12 }} />
      <input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} placeholder="Причина (для аудита)" style={{ background: C.elevated, color: C.textPrimary, border: 0, borderRadius: 10, padding: 12 }} />
      <div style={{ display: "flex", gap: 8 }}>
        <button onClick={onClose} style={{ flex: 1, padding: 12, border: 0, borderRadius: 10, background: C.elevated, color: C.textSecondary }}>Отмена</button>
        <button disabled={loading} onClick={submit} style={{ flex: 2, padding: 12, border: 0, borderRadius: 10, background: C.red, color: "#fff", fontWeight: 700 }}>{loading ? "…" : "Вернуть"}</button>
      </div>
    </div>
  );
}

/* ───────────── RebindModal ───────────── */
// RebindUser — общий тип, живёт в OrderSheet (модалка тоже ищет клиентов).
function RebindModal({ order, token, onDone, onClose }: {
  order: Order; token: string; onDone: () => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RebindUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<RebindUser | null>(null);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (query.trim().length < 2) { setResults([]); return; }
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "search-users", query: query.trim() }),
        });
        const d = await r.json();
        if (r.ok && d.users) setResults(d.users);
        else toast(d.error ?? "Ошибка поиска", "error");
      } catch {}
      setSearching(false);
    }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [query, token]);

  async function submit() {
    if (!selected) return;
    setLoading(true);
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "rebind-order", orderId: order.id, targetUserId: selected.id, note: note.trim() }),
      });
      const d = await r.json();
      if (!r.ok) { toast(d.error ?? "Ошибка", "error"); setLoading(false); return; }
      haptic.notify("success");
      // Честный статус доставки — как у 📎-привязки (VK 901 теряется молча).
      if (d.notified) toast(`Перепривязан · клиент уведомлён (${String(d.notified).toUpperCase()})`, "success");
      else toast("Перепривязан, но уведомление клиенту НЕ доставлено", "error");
      onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setLoading(false); }
  }

  const currentOwner = userShortName(order.user);
  const currentPlatform = order.user.tgId ? "TG" : order.user.vkId ? "VK" : "—";

  function userLabel(u: RebindUser) {
    const platform = u.tgId ? "TG" : u.vkId ? "VK" : "—";
    const name = u.username ? `@${u.username}` : u.name || u.tgId || u.vkId || u.id.slice(-6);
    return { platform, name };
  }

  if (selected) {
    const tgt = userLabel(selected);
    return (
      <div onClick={e => e.stopPropagation()} style={{
        padding: "12px 14px 14px", borderTop: `1px solid ${C.hairline}`,
        background: "rgba(0,0,0,0.15)", display: "flex", flexDirection: "column", gap: 10,
      }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: C.textSecondary }}>Перепривязать заказ?</div>
        <div style={{
          background: "rgba(255,255,255,0.06)", borderRadius: 10, padding: "10px 12px",
          display: "flex", flexDirection: "column", gap: 6,
        }}>
          <div style={{ fontSize: 15, color: C.textPrimary }}>
            <span style={{ fontWeight: 700, fontFamily: MONO, color: C.accent }}>{order.wbCode}</span>
            <span style={{ color: C.textTertiary }}> · </span>
            <span style={{ fontWeight: 600 }}>{expectedGamepassPrice(order.amount).toLocaleString("ru-RU")} R$</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, color: C.textSecondary }}>
            <span>{currentOwner} ({currentPlatform})</span>
            <span style={{ color: C.accent }}>→</span>
            <span style={{ color: C.textPrimary, fontWeight: 600 }}>{tgt.name} ({tgt.platform})</span>
          </div>
          {selected.robloxUsername && (
            <div style={{ fontSize: 14, color: C.textTertiary }}>🎮 {selected.robloxUsername}</div>
          )}
        </div>
        <input
          value={note} onChange={e => setNote(e.target.value)} placeholder="Заметка (опц.)…"
          style={{
            width: "100%", background: "rgba(255,255,255,0.06)", border: "none", borderRadius: 10,
            color: "#fff", fontSize: 15, padding: "10px 12px", outline: "none", fontFamily: "inherit", boxSizing: "border-box",
          }}
        />
        <div style={{ display: "flex", gap: 8 }}>
          <button className="twa-press" onClick={() => setSelected(null)}
            style={{ flex: 1, padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
            Назад
          </button>
          <button className="twa-press" onClick={submit} disabled={loading}
            style={{ flex: 2, padding: "12px", borderRadius: 10, border: "none", background: C.accent, color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer", opacity: loading ? 0.5 : 1 }}>
            {loading ? "…" : "Перепривязать"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div onClick={e => e.stopPropagation()} style={{
      padding: "12px 14px 14px", borderTop: `1px solid ${C.hairline}`,
      background: "rgba(0,0,0,0.15)", display: "flex", flexDirection: "column", gap: 10,
    }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: C.textSecondary }}>
        🔄 Перепривязать {order.wbCode}
      </div>
      <div style={{ fontSize: 14, color: C.textTertiary }}>
        Сейчас: {currentOwner} ({currentPlatform})
      </div>
      <input
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="@username, имя, ID или ник Roblox"
        autoFocus
        style={{
          width: "100%", background: "rgba(255,255,255,0.06)", border: "none", borderRadius: 10,
          color: "#fff", fontSize: 15, padding: "10px 12px", outline: "none", fontFamily: "inherit", boxSizing: "border-box",
        }}
      />
      {searching && <div style={{ fontSize: 14, color: C.textTertiary }}>Поиск…</div>}
      {results.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflowY: "auto" }}>
          {results.map(u => {
            const lbl = userLabel(u);
            return (
              <button key={u.id} className="twa-press-sm" onClick={() => { haptic.impact("light"); setSelected(u); }}
                style={{
                  display: "flex", alignItems: "center", gap: 8, width: "100%",
                  padding: "10px 12px", borderRadius: 10, border: "none", cursor: "pointer",
                  background: "rgba(255,255,255,0.06)", textAlign: "left",
                }}>
                <span style={{
                  fontSize: 14, fontWeight: 800, color: "#fff",
                  background: lbl.platform === "TG" ? "#229ED9" : lbl.platform === "VK" ? "#0077FF" : C.elevated,
                  borderRadius: 4, padding: "3px 6px", flexShrink: 0,
                }}>{lbl.platform}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 600, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {lbl.name}
                  </div>
                  {u.robloxUsername && (
                    <div style={{ fontSize: 14, color: C.textTertiary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      🎮 {u.robloxUsername}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
      {query.trim().length >= 2 && !searching && results.length === 0 && (
        <div style={{ fontSize: 14, color: C.textTertiary }}>Никого не найдено</div>
      )}
      <button className="twa-press" onClick={onClose}
        style={{ padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
        Отмена
      </button>
    </div>
  );
}

/* ───────────── DONE tab: accordion grouped by purchaserUsername ───────────── */
type SourceFilter = "ALL" | "WB" | "WB_DBS" | "DIRECT" | "MANUAL" | "SITE";
const SOURCE_CHIPS: { id: SourceFilter; label: string; color: string }[] = [
  { id: "ALL",    label: "Все",     color: C.textPrimary },
  { id: "WB",     label: "WB",      color: C.green },
  { id: "WB_DBS", label: "WB DBS",  color: C.accent },
  { id: "DIRECT", label: "Прямой",  color: C.blue },
  { id: "SITE",   label: "Сайт",    color: C.blue },
  { id: "MANUAL", label: "Ручные",  color: C.textTertiary },
];

const SOURCE_BADGE_META: Record<string, { label: string; color: string }> = {
  WB:     { label: "WB",     color: C.green },
  WB_DBS: { label: "WB DBS", color: C.accent },
  DIRECT: { label: "Прямой", color: C.blue },
  SITE:   { label: "Сайт",   color: C.blue },
  AVITO:  { label: "Авито",  color: C.orange },
  MANUAL: { label: "Ручной", color: C.textTertiary },
};

interface DoneGroup {
  purchaser: string;
  orders: Order[];
  totalDirty: number;
  latestDate: string;
}

function buildDoneGroups(orders: Order[], sourceFilter: SourceFilter): DoneGroup[] {
  const filtered = sourceFilter === "ALL" ? orders : orders.filter(o => o.orderSource === sourceFilter);
  const map = new Map<string, Order[]>();
  for (const o of filtered) {
    // Кто закрыл: аккаунт донора у автовыкупа, админ — у ручного. Общее
    // «Ручные» сваливало в одну кучу работу трёх человек.
    const key = o.purchaserUsername ?? o.completedBy ?? "Ручные";
    const arr = map.get(key);
    if (arr) arr.push(o); else map.set(key, [o]);
  }
  const groups: DoneGroup[] = [];
  // Порядок — по моменту выкупа, а не по `updatedAt`: тот двигается от любой
  // правки (заметка, избранное, заморозка) и перетасовывает закрытый день.
  const doneAt = (o: Order) => new Date(o.completedAt ?? o.updatedAt).getTime();
  for (const [purchaser, ords] of map) {
    ords.sort((a, b) => doneAt(b) - doneAt(a));
    groups.push({
      purchaser,
      orders: ords,
      totalDirty: ords.reduce((s, o) => s + expectedGamepassPrice(o.amount), 0),
      latestDate: ords[0].completedAt ?? ords[0].updatedAt,
    });
  }
  groups.sort((a, b) => new Date(b.latestDate).getTime() - new Date(a.latestDate).getTime());
  return groups;
}

function countBySource(orders: Order[]): Record<SourceFilter, number> {
  const c: Record<string, number> = { ALL: orders.length, WB: 0, WB_DBS: 0, DIRECT: 0, MANUAL: 0 };
  for (const o of orders) c[o.orderSource] = (c[o.orderSource] ?? 0) + 1;
  return c as Record<SourceFilter, number>;
}

function pluralPurchases(n: number): string {
  if (n % 10 === 1 && n % 100 !== 11) return `${n} покупка`;
  if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) return `${n} покупки`;
  return `${n} покупок`;
}

/** МСК, как моменты у кольца: «выкуплен 07:20» в строке и «✓ 03:20» в шторке расходились по поясу телефона (01.12.2026). */
function fmtTxDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" })
    .replace(",", "");
}


function DoneAccordion({ group, token, onRunAction, onSaveNote, onPurchaseDone, onToggleFavorite, onMoved, exiting }: {
  group: DoneGroup;
  token: string;
  onRunAction: (order: Order, action: string, reason?: string) => Promise<ActionResult>;
  onSaveNote: (orderId: string, note: string) => Promise<ActionResult>;
  onPurchaseDone: (order: Order) => void;
  onToggleFavorite: (order: Order) => void;
  onMoved: (order: Order) => void;
  exiting: Set<string>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ background: C.card, borderRadius: 14, overflow: "hidden" }}>
      <button
        className="twa-press"
        onClick={() => { haptic.impact("light"); setOpen(v => !v); }}
        style={{
          width: "100%", padding: "14px 16px", border: "none", background: "transparent",
          display: "flex", alignItems: "center", gap: 10, cursor: "pointer",
          textAlign: "left", fontFamily: "inherit",
        }}
      >
        <span style={{ fontSize: 17, fontWeight: 600, color: "#e5e5ea", flex: 1, minWidth: 0,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          🎮 {group.purchaser}
        </span>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: C.orange, ...tabular }}>
            − {group.totalDirty.toLocaleString("ru-RU")} R$
          </span>
          <span style={{ fontSize: 14, color: C.textTertiary }}>
            {pluralPurchases(group.orders.length)}
          </span>
        </div>
        <span style={{
          fontSize: 14, color: C.textTertiary, flexShrink: 0,
          transform: open ? "rotate(90deg)" : "none",
          transition: "transform 0.2s",
        }}>▶</span>
      </button>

      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "0 10px 10px" }}>
          <div style={{ height: 1, background: C.border }} />
          {group.orders.map(order => (
            <OrderCard
              key={order.id}
              order={order}
              token={token}
              currentTab={"DONE" as FilterTab}
              exiting={exiting.has(order.id)}
              onRunAction={(action, reason) => onRunAction(order, action, reason)}
              onSaveNote={(note) => onSaveNote(order.id, note)}
              onPurchaseDone={() => { onPurchaseDone(order); }}
              onToggleFavorite={() => { onToggleFavorite(order); }}
              onMoved={() => { onMoved(order); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────── След покупателя ─────────────
   Разбор спора: клиент говорит «я такой ник не указывал». Здесь видно, что он
   вводил и присылал, с точным временем — плюс подтверждённый ник и владелец
   выкупленного пасса, которые пишет Roblox, а не покупатель. */
function AuditTrail({ order, token }: { order: Order; token: string }) {
  type AuditEvent = { id: string; type: string; payload: Record<string, unknown>; createdAt: string };
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<{ events: AuditEvent[]; confirmedNick: string | null } | null>(null);

  async function load() {
    setOpen(true);
    if (data || loading) return;
    setLoading(true);
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "order-audit", orderId: order.id }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { toast(d?.error ?? "Не удалось загрузить след", "error"); return; }
      setData({ events: d.events ?? [], confirmedNick: d.confirmedNick ?? null });
    } catch { toast("Ошибка сети", "error"); }
    finally { setLoading(false); }
  }

  const fmt = (iso: string) => new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: "Europe/Moscow",
  });

  if (!open) {
    return (
      <div style={{ padding: "0 14px 6px" }}>
        <button className="twa-press-sm" onClick={e => { e.stopPropagation(); haptic.select(); void load(); }}
          style={{
            width: "100%", padding: "10px", borderRadius: 10, border: `1px solid ${C.border}`,
            background: "transparent", color: C.textSecondary, fontSize: 14, fontWeight: 600, cursor: "pointer",
          }}>
          🧾 Что клиент вводил и присылал
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: "0 14px 8px" }} onClick={e => e.stopPropagation()}>
      <div style={{ padding: "12px 13px", borderRadius: 12, background: C.elevated, border: `1px solid ${C.border}`, display: "flex", flexDirection: "column", gap: 9 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: "#e5e5ea" }}>🧾 След покупателя</span>
          <button className="twa-press-sm" onClick={() => setOpen(false)}
            style={{ marginLeft: "auto", border: "none", background: "transparent", color: C.textTertiary, fontSize: 14, cursor: "pointer" }}>
            свернуть
          </button>
        </div>

        {loading && <div style={{ fontSize: 14, color: C.textTertiary }}>Загружаю…</div>}

        {!loading && data && data.events.length === 0 && (
          <div style={{ fontSize: 14, lineHeight: 1.5, color: C.textTertiary }}>
            Записей нет — заказ старше, чем сам механизм (введён 28.08.2026).
            Косвенные доказательства: подтверждённый ник и владелец выкупленного пасса ниже.
          </div>
        )}

        {!loading && data && data.events.map(e => {
          const p = e.payload ?? {};
          const isNick = e.type === "AUDIT_NICK_ENTERED";
          // Пасс, созданный НАШИМ ботом по ключу покупателя, — это не «клиент
          // прислал», а наше действие: цену и «в продаже» выставляли мы.
          const isAuto = e.type === "AUDIT_GAMEPASS_AUTOCREATED";
          const subject = String(isNick ? p.nick ?? "" : p.gamepassId ?? "");
          return (
            <div key={e.id} style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 14 }}>
              <span style={{ flexShrink: 0 }}>{isNick ? "⌨️" : isAuto ? "🔑" : "🎮"}</span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <b style={{ color: "#e5e5ea", wordBreak: "break-all" }}>{subject}</b>
                <span style={{ color: C.textTertiary }}>
                  {isNick ? " — ввёл ник" : isAuto ? " — создан ботом по API-ключу" : " — прислал геймпасс"}
                  {p.creatorName ? <> · владелец по Roblox <b style={{ color: C.textSecondary }}>{String(p.creatorName)}</b></> : null}
                  {p.price ? ` · ${Number(p.price).toLocaleString("ru-RU")} R$` : ""}
                  {p.via ? ` · ${String(p.via)}` : ""}
                </span>
              </span>
              <span style={{ flexShrink: 0, fontSize: 14, color: C.textTertiary, fontVariantNumeric: "tabular-nums" }}>
                {fmt(e.createdAt)}
              </span>
            </div>
          );
        })}

        {!loading && data && (
          <div style={{ paddingTop: 8, borderTop: `1px solid ${C.border}`, fontSize: 14, lineHeight: 1.5, color: C.textTertiary }}>
            {/* Вторая половина доказательства: эти два поля заполняет Roblox,
                а не покупатель — напечатать в них что-либо невозможно. */}
            Подтверждённый ник заказа: <b style={{ color: C.textSecondary }}>{data.confirmedNick ?? "—"}</b>.
            Он записан из ответа Roblox о владельце присланного геймпасса, и робуксы уходят именно ему.
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────── Разбиение выкупа: выбор пассов ─────────────
   Админ набирает пассы покупателя, сумма номиналов должна сойтись с заказом.
   Номинал берётся из цены самого пасса (floor(price·0.7)), а не вводится
   руками: набранное число, разошедшееся с реальной ценой, сервер всё равно
   отвергнет прайс-гардом — лучше не давать его набрать.

   Это НЕ чекбоксы, а счётчики: один и тот же пасс берётся сколько нужно раз.
   Живой случай — заказ на 2000, а у покупателя выставлен один пасс на 1000:
   нужны две одинаковые части. Каждый повтор выкупается с ДРУГОГО донора (в
   очереди аккаунты по 2-3 тысячи, заказ и так растаскивается по ним) — иначе
   второй раз Roblox ответит AlreadyOwned. Об этом предупреждает плашка. */
function SplitModal({ order, token, onDone, onClose, preselect = null }: {
  order: Order; token: string; onDone: () => void; onClose: () => void;
  /** Пасс, выбранный ещё до открытия — из списка пассов ника в карточке.
   *  Добавляется к уже собранным частям, а не заменяет их. */
  preselect?: string | null;
}) {
  type Candidate = { gamepassId: string; name: string; price: number; amount: number; busyWith: string | null; manual?: boolean };
  const initialChosen = [
    ...(order.splitGamepasses ?? []).map(p => p.gamepassId),
    ...(preselect ? [String(preselect)] : []),
  ];
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [nick, setNick] = useState<string | null>(null);
  const [passes, setPasses] = useState<Candidate[]>([]);
  const [chosen, setChosen] = useState<string[]>(initialChosen);
  // Пассы, присланные ID-шниками: поиск по нику их может не видеть.
  const [extraIds, setExtraIds] = useState<string[]>(() => [...new Set(initialChosen)]);
  const [idInput, setIdInput] = useState("");
  const [adding, setAdding] = useState(false);

  async function loadCandidates(ids: string[]): Promise<{ passes: Candidate[]; unresolved: string[] } | null> {
    const r = await fetch("/api/twa/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "split-candidates", orderId: order.id, extraIds: ids }),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) { toast(d?.error ?? "Не нашли геймпассы", "error"); return null; }
    setNick(d.nick ?? null);
    setPasses(d.passes ?? []);
    return { passes: d.passes ?? [], unresolved: d.unresolved ?? [] };
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      try { if (alive) await loadCandidates(extraIds); }
      catch { if (alive) toast("Ошибка сети", "error"); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id, token]);

  /** «Добавить по ID»: каждый вставленный пасс сразу становится частью. */
  async function addByIds() {
    const ids = parseGamepassRefs(idInput);
    if (ids.length === 0) { toast("Нужен ID или ссылка roblox.com/game-pass/…", "error"); return; }
    setAdding(true);
    try {
      const nextExtra = [...new Set([...extraIds, ...ids])];
      const res = await loadCandidates(nextExtra);
      if (!res) return;
      setExtraIds(nextExtra);
      const ok = ids.filter(id => res.passes.some(p => p.gamepassId === id && !p.busyWith));
      setChosen(prev => [...prev, ...ok].slice(0, MAX_SPLIT_PARTS));
      setIdInput("");
      const bad = ids.filter(id => !ok.includes(id));
      if (bad.length) toast(`Не добавлены: ${[...new Set(bad)].join(", ")} — Roblox не ответил или пасс занят`, "error");
      else haptic.notify("success");
    } catch { toast("Ошибка сети", "error"); }
    finally { setAdding(false); }
  }

  const byId = new Map(passes.map(p => [p.gamepassId, p]));
  const picked = chosen.map(id => byId.get(id)).filter(Boolean) as Candidate[];
  const sum = picked.reduce((acc, p) => acc + p.amount, 0);
  const diff = sum - order.amount;
  const canSave = picked.length >= 2 && diff === 0 && !saving;
  /** Пассы, взятые больше одного раза: их нельзя выкупать одним донором. */
  const repeated = [...new Set(chosen)].filter(id => chosen.filter(x => x === id).length > 1);

  /** Тап по пассу добавляет ЕЩЁ одну часть на нём — повторы разрешены. */
  function add(id: string) {
    if (chosen.length >= MAX_SPLIT_PARTS) {
      toast(`Максимум ${MAX_SPLIT_PARTS} частей на заказ`, "error");
      return;
    }
    haptic.select();
    setChosen(prev => [...prev, id]);
  }

  /** Минус снимает ПОСЛЕДНЮЮ часть этого пасса, а не все сразу. */
  function removeOne(id: string) {
    haptic.select();
    setChosen(prev => {
      const last = prev.lastIndexOf(id);
      return last < 0 ? prev : [...prev.slice(0, last), ...prev.slice(last + 1)];
    });
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "set-gamepass-split",
          orderId: order.id,
          parts: picked.map(p => ({ gamepassId: p.gamepassId, amount: p.amount })),
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { haptic.notify("error"); toast(d?.error ?? "Ошибка", "error"); return; }
      haptic.notify("success");
      // Сервер мог записать разбиение, не сумев подтвердить пассы у Roblox
      // (лежит браузер выкупа и мост). Молчать об этом нельзя: цену и продавца
      // у таких частей проверит только сам выкуп.
      if (d?.warning) toast(`🧩 Разбит на ${picked.length}. ${d.warning}`, "error");
      else toast(`🧩 Разбит на ${picked.length} — выкупай по частям`, "success");
      onDone();
      onClose();
    } catch { haptic.notify("error"); toast("Ошибка сети", "error"); }
    finally { setSaving(false); }
  }

  async function clearSplit() {
    setSaving(true);
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "clear-gamepass-split", orderId: order.id }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { haptic.notify("error"); toast(d?.error ?? "Ошибка", "error"); return; }
      toast(d?.message ?? "Разбиение снято", "success");
      onDone(); onClose();
    } catch { toast("Ошибка сети", "error"); }
    finally { setSaving(false); }
  }

  const hasPurchased = (order.splitGamepasses ?? []).some(p => p.purchasedAt);

  /* Портал в body обязателен (20.11.2026): модалка открывается из листа
     заказа, а у `.twa-sheet` после анимации остаётся `transform` — для
     `position: fixed` внутри он становится рамкой вместо экрана. Окно
     высотой 84vh вылезало за лист, шапку и кнопку «Разбить на N» срезало,
     и при длинном списке пассов разбиение было не сохранить. Высота — от
     видимой части экрана (клавиатура, панель Telegram), не от `vh`. */
  return createPortal(
    <div style={{
      position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center",
      padding: "calc(env(safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px) + 12px) 16px calc(env(safe-area-inset-bottom, 0px) + 12px)",
    }}
      onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div style={{
        background: C.card, borderRadius: 18, width: "100%", maxWidth: 400,
        maxHeight: "min(84dvh, calc(var(--twa-visual-height, var(--tg-viewport-height, 100dvh)) - 32px))",
        minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden",
      }}>
        <div style={{ padding: "18px 20px 10px" }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: "#e5e5ea" }}>🧩 Разбить выкуп</div>
          <div style={{ fontSize: 14, color: C.textTertiary, marginTop: 4 }}>
            Заказ на <b style={{ color: C.textSecondary }}>{order.amount.toLocaleString("ru-RU")} R$</b>
            {nick ? <> · пассы <b style={{ color: C.textSecondary }}>{nick}</b></> : null}
          </div>
          {!hasPurchased && (
            <div style={{ fontSize: 14, color: C.textTertiary, marginTop: 6, lineHeight: 1.35 }}>
              Тап по пассу добавляет часть. Один и тот же пасс можно взять
              несколько раз — «−» убирает одну.
            </div>
          )}
        </div>

        {hasPurchased && (
          <div style={{ margin: "0 20px 10px", padding: "10px 12px", borderRadius: 10, background: `${C.yellow}14`, color: C.yellow, fontSize: 14, fontWeight: 600 }}>
            Часть уже выкуплена — менять состав нельзя, только снять разбиение целиком.
          </div>
        )}

        {/* Повтор законен, но исполняется руками: тот же донор второй раз
            получит AlreadyOwned и спишет робуксы впустую. */}
        {repeated.length > 0 && !hasPurchased && (
          <div style={{ margin: "0 20px 10px", padding: "10px 12px", borderRadius: 10, background: `${C.orange}14`, color: C.orange, fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>
            Пасс взят несколько раз ({repeated.map(id => `${id} ×${chosen.filter(x => x === id).length}`).join(", ")}).
            Каждый повтор выкупай с <b>другого донора</b> — тому же аккаунту Roblox
            ответит AlreadyOwned.
          </div>
        )}

        {!hasPurchased && (
          <div style={{ display: "flex", gap: 8, margin: "0 20px 10px" }}>
            <input
              value={idInput}
              onChange={e => setIdInput(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") void addByIds(); }}
              placeholder="ID пассов через пробел"
              autoComplete="off"
              style={{
                flex: 1, minWidth: 0, background: C.elevated, border: "none", borderRadius: 10,
                color: "#fff", fontSize: 16, padding: "11px 12px", outline: "none", fontFamily: "inherit",
              }}
            />
            <button className="twa-press" onClick={() => void addByIds()} disabled={adding || !idInput.trim()}
              style={{ padding: "0 14px", borderRadius: 10, border: "none", background: C.blue, color: "#fff", fontSize: 14, fontWeight: 700, cursor: "pointer", opacity: adding || !idInput.trim() ? 0.5 : 1 }}>
              {adding ? "…" : "Добавить"}
            </button>
          </div>
        )}

        <div style={{ overflowY: "auto", flex: 1, minHeight: 0, padding: "0 20px", overscrollBehavior: "contain" }}>
          {loading ? (
            <div style={{ padding: 24, textAlign: "center", color: C.textTertiary, fontSize: 15 }}>Ищу геймпассы…</div>
          ) : passes.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: C.textTertiary, fontSize: 14 }}>
              По нику пассов не нашли — добавьте их по ID выше
            </div>
          ) : passes.map(p => {
            const count = chosen.filter(x => x === p.gamepassId).length;
            const on = count > 0;
            const blocked = !!p.busyWith || hasPurchased;
            const canAdd = !blocked && chosen.length < MAX_SPLIT_PARTS;
            return (
              <div key={p.gamepassId} style={{
                display: "flex", alignItems: "stretch", marginBottom: 6, borderRadius: 12,
                background: on ? `${C.accent}22` : C.elevated,
                border: `1px solid ${on ? C.accent : "transparent"}`,
                opacity: blocked ? 0.45 : 1,
              }}>
                {/* Тело строки = «плюс». Отдельной кнопки «+» нет намеренно:
                    палец на телефоне попадает в строку, а не в 30 px. */}
                <button className="twa-press"
                  onClick={() => canAdd && add(p.gamepassId)}
                  disabled={!canAdd}
                  aria-label={`Добавить часть на ${p.amount} R$ — ${p.name}`}
                  style={{
                    flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 10, textAlign: "left",
                    padding: on ? "10px 4px 10px 12px" : "10px 12px",
                    background: "transparent", border: "none", borderRadius: 12,
                    cursor: canAdd ? "pointer" : "not-allowed",
                  }}>
                  <span style={{
                    width: on ? undefined : 22, minWidth: on ? 28 : undefined, height: 22,
                    padding: on ? "0 6px" : 0, flexShrink: 0, borderRadius: 7,
                    display: "grid", placeItems: "center",
                    background: on ? C.accent : "transparent", border: on ? "none" : `1px solid ${C.border}`,
                    color: "#fff", fontSize: 14, fontWeight: 800, fontVariantNumeric: "tabular-nums",
                  }}>{on ? `×${count}` : ""}</span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "#e5e5ea", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                    <span style={{
                      display: "block", fontSize: 14, color: C.textTertiary, fontVariantNumeric: "tabular-nums",
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    }}>
                      {/* Без слова «пасс»: в списке пассов оно лишнее, а места
                          не хватало ровно на ID — то, что отсюда копируют. */}
                      {p.price.toLocaleString("ru-RU")} R$ · {p.gamepassId}
                      {p.busyWith ? ` · занят ${p.busyWith}` : ""}
                    </span>
                  </span>
                  <span style={{ fontSize: 14, fontWeight: 800, color: on ? C.accent : C.textSecondary, fontVariantNumeric: "tabular-nums" }}>
                    {count > 1 ? `${(p.amount * count).toLocaleString("ru-RU")}` : p.amount.toLocaleString("ru-RU")}
                  </span>
                </button>
                {on && !hasPurchased && (
                  <span style={{ display: "grid", placeItems: "center", padding: "0 8px 0 2px", flexShrink: 0 }}>
                    <button className="twa-press-sm"
                      onClick={() => removeOne(p.gamepassId)}
                      aria-label={`Убрать одну часть — ${p.name}`}
                      style={{
                        width: 30, height: 30, display: "grid", placeItems: "center",
                        border: "none", borderRadius: 999, cursor: "pointer",
                        background: "rgba(255,255,255,0.08)",
                        color: "#e5e5ea", fontSize: 19, fontWeight: 700, lineHeight: 1, paddingBottom: 2,
                      }}>−</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Итог: сумма обязана сойтись точно — сервер допуска не даёт. */}
        <div style={{ padding: "12px 20px", borderTop: `1px solid ${C.border}`, display: "flex", flexDirection: "column", gap: 10 }}>
          {/* nowrap на каждой части: без него «не хватает» вытесняло строку в
              перенос ПОСРЕДИ фразы — «Выбрано» и «1:» оказывались на разных
              этажах. Переносится теперь целыми смысловыми кусками. */}
          <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "2px 8px", fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
            <span style={{ color: C.textTertiary, whiteSpace: "nowrap" }}>Выбрано {picked.length}:</span>
            <b style={{ color: diff === 0 && picked.length >= 2 ? C.green : C.textSecondary, whiteSpace: "nowrap" }}>{sum.toLocaleString("ru-RU")} R$</b>
            <span style={{ color: C.textTertiary, whiteSpace: "nowrap" }}>из {order.amount.toLocaleString("ru-RU")} R$</span>
            {diff !== 0 && picked.length > 0 && (
              <span style={{ marginLeft: "auto", color: C.orange, fontWeight: 700, whiteSpace: "nowrap" }}>
                {diff > 0 ? `лишние ${diff}` : `не хватает ${-diff}`} R$
              </span>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {(order.splitGamepasses ?? []).length > 0 && (
              <button className="twa-press" onClick={clearSplit} disabled={saving}
                style={{ padding: "13px 14px", borderRadius: 12, border: `1px solid ${C.red}55`, background: "transparent", color: C.red, fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                Снять
              </button>
            )}
            <button className="twa-press" onClick={save} disabled={!canSave}
              style={{ flex: 1, padding: "13px", borderRadius: 12, border: "none", background: canSave ? C.accent : C.elevated, color: canSave ? "#fff" : C.textTertiary, fontSize: 15, fontWeight: 700, cursor: canSave ? "pointer" : "not-allowed" }}>
              {saving ? "…" : picked.length < 2 ? "Выбери минимум 2" : diff !== 0 ? "Сумма не сходится" : `Разбить на ${picked.length}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ───────────── Разбитый выкуп: части и прогресс ─────────────
   Заказ закрывается несколькими геймпассами, и покупка идёт по одной части за
   нажатие. Карточка обязана отвечать на три вопроса сразу: сколько частей уже
   куплено, какая покупается следующей и сходится ли сумма частей с номиналом
   заказа — расхождение суммы сервер не пропустит, и узнать об этом лучше здесь,
   чем по красной ошибке после нажатия «Выкупить». */
function SplitPartsBlock({ parts, orderAmount, orderId, token, onChanged }: {
  parts: SplitPart[]; orderAmount: number; orderId: string; token: string; onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const ordered = [...parts].sort((a, b) => a.position - b.position);

  // Ручная отметка: выкупили пасс руками, вне нашей кнопки. Клиенту НИЧЕГО не
  // уходит — он получил не весь заказ; уведомление шлёт только «Выкуплено».
  async function toggle(part: SplitPart) {
    if (busy) return;
    setBusy(part.id);
    haptic.select();
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "mark-split-part", orderId, partId: part.id, purchased: !part.purchasedAt,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { haptic.notify("error"); toast(d?.error ?? "Ошибка", "error"); return; }
      toast(
        d.allDone
          ? `🧩 ${d.progress} — все части отмечены. Нажми «Отметить выкуп», чтобы закрыть заказ и уведомить клиента`
          : `🧩 ${d.progress}`,
        d.allDone ? "success" : "default",
      );
      onChanged();
    } catch { haptic.notify("error"); toast("Ошибка сети", "error"); }
    finally { setBusy(null); }
  }
  const done = ordered.filter(p => p.purchasedAt);
  const nextIdx = ordered.findIndex(p => !p.purchasedAt);
  const sum = ordered.reduce((acc, p) => acc + p.amount, 0);
  const spent = done.reduce((acc, p) => acc + (p.chargedPrice ?? 0), 0);
  const mismatch = sum !== orderAmount;
  const allDone = done.length === ordered.length;

  return (
    <div style={{
      margin: "8px 0 2px", padding: "10px 12px", borderRadius: 12,
      background: C.elevated, border: `1px solid ${allDone ? `${C.green}44` : C.border}`,
      display: "flex", flexDirection: "column", gap: 8,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 14 }}>🧩</span>
        <span style={{ fontSize: 14, fontWeight: 700, color: "#e5e5ea" }}>
          Разбит на {ordered.length} {ordered.length === 1 ? "пасс" : ordered.length < 5 ? "пасса" : "пассов"}
        </span>
        <span style={{
          marginLeft: "auto", padding: "2px 8px", borderRadius: 999, fontSize: 14, fontWeight: 800,
          background: allDone ? `${C.green}22` : `${C.blue}1f`,
          color: allDone ? C.green : C.blue,
          fontVariantNumeric: "tabular-nums",
        }}>
          {done.length}/{ordered.length} выкуплено
        </span>
      </div>

      {/* Полоса прогресса: сегмент на часть — видно с одного взгляда. */}
      <div style={{ display: "flex", gap: 3 }}>
        {ordered.map((p, i) => (
          <div key={p.id} style={{
            flex: p.amount, height: 4, borderRadius: 2,
            background: p.purchasedAt ? C.green : i === nextIdx ? `${C.blue}88` : C.border,
          }} />
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {ordered.map((p, i) => {
          const isNext = i === nextIdx;
          const bought = !!p.purchasedAt;
          return (
            <div key={p.id} style={{
              display: "grid", gridTemplateColumns: "32px 1fr auto", alignItems: "center", gap: "2px 6px",
              padding: "6px 8px", borderRadius: 9,
              background: isNext ? `${C.blue}12` : "transparent",
              border: isNext ? `1px solid ${C.blue}44` : "1px solid transparent",
            }}>
              {/* Хитбокс намеренно крупный: пальцем по списку на телефоне
                  попасть в 16 px нельзя, а цена промаха — отметка не той части. */}
              <button
                className="twa-press-sm"
                onClick={e => { e.stopPropagation(); toggle(p); }}
                disabled={busy !== null}
                aria-label={bought ? `Снять отметку выкупа с части ${i + 1}` : `Отметить часть ${i + 1} выкупленной`}
                style={{
                  width: 34, height: 40, gridRow: "1 / 3", marginLeft: -4,
                  display: "grid", placeItems: "center",
                  borderRadius: 9, cursor: busy ? "wait" : "pointer",
                  border: bought ? "none" : `1.5px solid ${isNext ? C.blue : C.border}`,
                  background: bought ? C.green : "transparent",
                  color: "#fff", fontSize: 15, lineHeight: 1,
                  opacity: busy === p.id ? 0.5 : 1,
                }}
              >
                {bought ? "✓" : ""}
              </button>
              <span style={{
                fontSize: 14, fontWeight: 700, color: bought ? C.textTertiary : "#e5e5ea",
                fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap",
              }}>
                {p.amount.toLocaleString("ru-RU")} R$
              </span>
              {/* ID копируется по тапу, а не открывает Roblox: выкуп идёт
                  вставкой ID в донорский аккаунт, и это то действие, которое
                  здесь совершают каждый раз. Ссылка на пасс открывается из
                  общей строки заказа выше. */}
              <button
                className="twa-press-sm"
                onClick={e => {
                  e.stopPropagation();
                  copyText(p.gamepassId);
                  haptic.impact("light");
                  setCopiedId(p.gamepassId);
                  setTimeout(() => setCopiedId(c => (c === p.gamepassId ? null : c)), 1400);
                  toast(`ID ${p.gamepassId} скопирован`, "success");
                }}
                style={{
                  gridColumn: "2 / 4", gridRow: 2, textAlign: "left", padding: "3px 0", borderRadius: 7, border: "none", cursor: "pointer",
                  background: copiedId === p.gamepassId ? `${C.green}26` : "transparent",
                  color: copiedId === p.gamepassId ? C.green : C.blue,
                  fontSize: 14, fontWeight: 600, fontFamily: "inherit",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {copiedId === p.gamepassId ? "✓ скопирован" : p.gamepassId}
              </button>
              <span style={{ gridColumn: 3, gridRow: 1, whiteSpace: "nowrap", fontSize: 13, color: bought ? C.green : C.textSecondary, fontVariantNumeric: "tabular-nums" }}>
                {bought ? p.chargedPrice == null ? "отмечено" : `−${p.chargedPrice.toLocaleString("ru-RU")} R$` : `ждёт ${expectedGamepassPrice(p.amount).toLocaleString("ru-RU")} R$`}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 14, color: C.textTertiary, fontVariantNumeric: "tabular-nums" }}>
        <span>Сумма частей: <b style={{ color: mismatch ? C.red : C.textSecondary }}>{sum.toLocaleString("ru-RU")} R$</b> из {orderAmount.toLocaleString("ru-RU")} R$</span>
        {spent > 0 && <span>Списано: <b style={{ color: C.textSecondary }}>{spent.toLocaleString("ru-RU")} R$</b></span>}
      </div>

      {mismatch && (
        <div style={{ fontSize: 14, fontWeight: 700, color: C.red }}>
          ⚠️ Сумма частей ≠ номиналу заказа — сервер заблокирует выкуп, поправь разбиение
        </div>
      )}

      {/* Разница между галочкой и «Выкуплено» — это разница между «мы видим» и
          «клиент знает». Её нужно назвать прямо, иначе её узнают методом проб. */}
      <div style={{ fontSize: 14, lineHeight: 1.45, color: C.textTertiary }}>
        {allDone
          ? "Все части отмечены. Клиент узнает только после «Отметить выкуп»."
          : "Галочка — отметка для нас, клиенту ничего не уходит. Уведомление шлёт «Отметить выкуп»."}
      </div>
    </div>
  );
}

/* ── ✕ RejectModal — отмена заказа с причиной ────────────────────────────────
   Причина не формальность: она уходит клиенту сообщением и остаётся в
   карточке. «Не указана» в переписке с покупателем читается как «нас
   отшили», поэтому поле обязательное, а заготовки закрывают частые случаи.
   ────────────────────────────────────────────────────────────────────────── */
const REJECT_PRESETS = [
  "Не прислал ссылку на геймпасс",
  "Клиент отказался",
  "Дубль заказа",
  "Оплата не подтвердилась",
];

function RejectModal({ order, onReject, onClose }: {
  order: Order;
  onReject: (reason: string) => Promise<ActionResult>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    const text = reason.trim();
    if (!text) { toast("Причина обязательна", "error"); return; }
    setLoading(true);
    const res = await onReject(text);
    setLoading(false);
    if (res.ok) onClose();
    else toast(res.error ?? "Ошибка", "error");
  }

  return (
    <div onClick={e => e.stopPropagation()} style={{
      padding: "12px 14px 14px", borderTop: `1px solid ${C.hairline}`,
      background: "rgba(0,0,0,0.15)", display: "flex", flexDirection: "column", gap: 10,
    }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: C.red }}>✕ Отменить заказ</div>
      <div style={{ fontSize: 14, color: C.textSecondary, fontFamily: MONO }}>
        {order.wbCode} · {order.robloxUsername ?? order.probableNick ?? "ник не указан"} · {order.amount.toLocaleString("ru-RU")} R$
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
        {REJECT_PRESETS.map(preset => (
          <button key={preset} className="twa-press-sm" onClick={() => setReason(preset)}
            style={{
              padding: "8px 13px", borderRadius: 999, cursor: "pointer",
              border: reason === preset ? `1px solid ${C.red}66` : "1px solid transparent",
              background: reason === preset ? `${C.red}29` : "rgba(255,255,255,0.08)",
              color: reason === preset ? C.red : C.textSecondary, fontSize: 14, fontWeight: 600,
            }}>
            {preset}
          </button>
        ))}
      </div>
      <textarea
        placeholder="Причина (уйдёт клиенту)…"
        value={reason}
        onChange={e => setReason(e.target.value)}
        rows={2}
        style={{
          background: "rgba(255,255,255,0.06)", border: `1px solid ${C.border}`, borderRadius: 10,
          color: C.textPrimary, fontSize: 15, lineHeight: 1.4, padding: "10px 12px",
          resize: "none", outline: "none", width: "100%", boxSizing: "border-box", fontFamily: "inherit",
        }}
      />
      <div style={{ display: "flex", gap: 8 }}>
        <button className="twa-press" onClick={onClose}
          style={{ flex: 1, padding: "12px", borderRadius: 10, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
          Назад
        </button>
        <button className="twa-press" onClick={submit} disabled={loading || !reason.trim()}
          style={{ flex: 2, padding: "12px", borderRadius: 10, border: "none", background: C.red, color: "#fff", fontSize: 15, fontWeight: 700, cursor: "pointer", opacity: loading || !reason.trim() ? 0.5 : 1 }}>
          {loading ? "…" : "Отменить заказ"}
        </button>
      </div>
    </div>
  );
}

/* ── Меню «···» ──────────────────────────────────────────────────────────────
   Четыре группы, отсортированные по частоте. Меню не заменяет формы, а
   доводит до них: «Редактировать» открывает тот же лист заказа, что и
   создание, «Разбить» — то же разбиение. Автовыкуп донором понижен в «редко»
   осознанно: выкуп сейчас ручной, и кнопка, тратящая робуксы, не должна
   стоять рядом с копированием ID.
   ────────────────────────────────────────────────────────────────────────── */
type MenuAction = "go-gamepass" | "go-order" | "go-history" | "go-feed" | "reject";

/* «Настройка» (25.11.2026) — вместо меню «···» на 19 действий. Своих действий
   не держит: ведёт к блокам карточки (Состав, Где заказ, Покупатель) и даёт
   скопировать то, что нужно для закупки. Отмена — единственное действие:
   за ней сюда приходят чаще всего. */
function OrderMenuSheet({
  open, order, passId, splitIds, grossAmount, busy,
  onClose, onCopy, onPick,
}: {
  open: boolean;
  order: Order;
  passId: string | null;
  splitIds: string[];
  grossAmount: number;
  busy: boolean;
  onClose: () => void;
  onCopy: (text: string, label: string) => void;
  onPick: (id: MenuAction) => void;
}) {
  const nick = order.robloxUsername ?? order.probableNick ?? null;
  const gamepassLink = passId ? `https://www.roblox.com/game-pass/${passId}` : null;
  // «Всё одной строкой» — чтобы не делать три тапа подряд, когда выкупаешь пачкой.
  const oneLine = [passId, `${grossAmount} R$`, nick].filter(Boolean).join(" · ");
  const row = (id: MenuAction, icon: string, label: string, hint?: string, tone?: "red" | "dim") => (
    <button key={id} type="button" className={`twa-oc-menu-row twa-press-sm${tone === "red" ? " is-red" : tone === "dim" ? " is-dim" : ""}`}
      disabled={busy} onClick={() => { haptic.select(); onPick(id); }}>
      <span>{icon}</span><span>{label}</span>{hint && <em>{hint}</em>}
    </button>
  );
  const copyRow = (icon: string, label: string, text: string, hint?: string) => (
    <button type="button" className="twa-oc-menu-row twa-press-sm"
      onClick={() => { onCopy(text, `${label} скопирован${label.endsWith("а") ? "а" : ""}`); onClose(); }}>
      <span>{icon}</span><span>{label}</span>{hint && <em>{hint}</em>}
    </button>
  );

  return (
    <BottomSheet open={open} onClose={onClose} ariaLabel={`Настройка заказа ${order.wbCode}`} className="twa-filter-sheet">
      <div className="twa-oc-menu-head">
        <span>⚙️</span>
        <b>Настройка</b>
        <em>{order.wbCode}</em>
      </div>

      {row("go-gamepass", "🧩", "Состав заказа")}
      {row("go-order", "📍", "Где заказ")}
      {row("go-history", "👤", "Покупатель")}
      {row("go-feed", "🕓", "Хронология")}

      <div className="twa-oc-menu-group">Скопировать</div>
      {gamepassLink && copyRow("⧉", "Ссылку на геймпасс", gamepassLink, `game-pass/${passId}`)}
      {splitIds.length > 1 && copyRow("⧉", "ID частей", splitIds.join("\n"), `${splitIds.length} шт.`)}
      {nick && copyRow("⧉", "Ник", nick, nick)}
      {oneLine && copyRow("⧉", "Одной строкой", oneLine)}

      {canOrderAction(order, "reject") && (
        <>
          <div className="twa-oc-menu-group" />
          {row("reject", ORDER_ACTIONS.reject.icon, `${ORDER_ACTIONS.reject.label}…`, undefined, "red")}
        </>
      )}
    </BottomSheet>
  );
}

/** Разделы полной шторки заказа — чипы под заметками и вкладки в шапке. */
type SheetSectionId = "journey" | "gamepass" | "order" | "history";
const SHEET_SECTIONS: { id: SheetSectionId; label: string }[] = [
  { id: "journey", label: "История" },
  { id: "gamepass", label: "🧩 Состав" },
  { id: "order", label: "📍 Где заказ" },
  { id: "history", label: "👤 Покупатель" },
];

/* ── Карточка покупателя в шторке ────────────────────────────────────────────
   Кто он, сколько уже взял, не было ли отмен, и список его заказов. Грузится,
   когда шторку развернули: в ленте это не нужно. Тап по заказу копирует код —
   по нему его находит поиск. */
interface BuyerHistoryData {
  user: {
    id: string;
    tgId: string | null; vkId: string | null; name: string | null; username: string | null;
    robloxUsername: string | null; robloxDisplayName: string | null; balance: number;
    bonusExpiresAt: string | null; rubleDiscount: number; createdAt: string;
  } | null;
  stats: { orders: number; completed: number; completedRobux: number; rejected: number; open: number };
  /** 👥 Рефералы покупателя (16.11.2026). */
  referrals?: { invited: number; qualified: number; referredBy: string | null };
  /** 🔗 Другие аккаунты этого заказа (17.11.2026). */
  contacts?: {
    id: string; via: string; evidence: string | null; createdAt: string; removedAt: string | null;
    user: { tgId: string | null; vkId: string | null; name: string | null; username: string | null } | null;
  }[];
  orders: {
    id: string; wbCode: string; amount: number; status: string; orderSource: string; isDirectOrder: boolean;
    createdAt: string; completedAt: string | null; robloxUsername: string | null; gamepassId: string | null;
    heldAt: string | null; rejectionReason: string | null;
  }[];
}

const CONTACT_VIA: Record<string, string> = {
  support_code: "поддержка, по коду",
  support_pass: "поддержка, по пассу",
  support_nick: "поддержка, по нику",
  bot_code: "бот, по коду",
  admin: "добавил админ",
};

const HISTORY_STATUS: Record<string, { label: string; color: string }> = {
  COMPLETED: { label: "Выкуплен", color: C.green },
  REJECTED: { label: "Отменён", color: C.red },
  ERROR: { label: "Ошибка", color: C.red },
  PENDING: { label: "К выкупу", color: C.green },
  IN_PROGRESS: { label: "Выкупается", color: C.green },
  AWAITING_GAMEPASS: { label: "Ждёт пасс", color: C.orange },
  AWAITING_PAYMENT: { label: "Ждёт оплату", color: C.textTertiary },
  PAYMENT_PENDING: { label: "Оплата", color: C.textTertiary },
};

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "2-digit" });
}

function BuyerHistory({ order, token, active, platform, shortName, onContact, onRepeat }: {
  onRepeat: (client:RebindUser) => void;
  order: Order; token: string; active: boolean; platform: "tg" | "vk" | "—"; shortName: string; onContact: () => void;
}) {
  const [data, setData] = useState<BuyerHistoryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!active || loadedFor.current === order.id) return;
    loadedFor.current = order.id;
    void (async () => {
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "user-history", orderId: order.id }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok || !d?.ok) { setError(d?.error ?? "Не удалось загрузить историю"); return; }
        setData(d);
      } catch { setError("Ошибка сети"); }
    })();
  }, [active, order.id, token]);

  const user = data?.user;
  const display = user?.name?.trim() || shortName;
  const initials = display.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?";
  const handle = user?.username ? `@${user.username}` : platform === "vk" && user?.vkId ? `id${user.vkId}` : platform === "tg" && user?.tgId ? `tg ${user.tgId}` : null;

  return (
    <div className="twa-bh">
      <div className="twa-bh-head">
        <span className={`twa-bh-avatar is-${platform}`}>{initials}</span>
        <span className="twa-bh-who">
          <b>{display}</b>
          <small>{platform === "tg" ? "Telegram" : platform === "vk" ? "VK" : "без канала"}{handle ? ` · ${handle}` : ""}</small>
        </span>
        {platform !== "—" && (
          <button type="button" className="twa-bh-write twa-press-sm" onClick={onContact}>Написать</button>
        )}
      </div>

      {error && <p className="twa-os-ref">{error}</p>}
      {!data && !error && <p className="twa-os-ref">Загружаю историю…</p>}

      {data && (
        <>
          {user?.id && (user.tgId || user.vkId) && <button type="button" className="twa-os-row twa-press-sm"
            onClick={()=>onRepeat(user)}>＋ Ещё заказ для покупателя</button>}
          <div className="twa-bh-stats">
            <span><b>{data.stats.orders}</b><small>заказов</small></span>
            <span><b style={{ color: C.green }}>{data.stats.completed}</b><small>выкуплено</small></span>
            <span><b>{data.stats.completedRobux.toLocaleString("ru-RU")}</b><small>R$ чистыми</small></span>
            <span><b style={{ color: data.stats.rejected > 0 ? C.red : undefined }}>{data.stats.rejected}</b><small>отмен</small></span>
          </div>

          <div className="twa-os-group" style={{ margin: "0 0 12px" }}>
            {(user?.robloxUsername || order.robloxUsername) && (
              <button type="button" className="twa-os-row twa-press-sm"
                onClick={() => { const n = user?.robloxUsername ?? order.robloxUsername!; copyText(n); haptic.impact("light"); toast(`Ник ${n} скопирован`, "success"); }}>
                <span className="twa-os-tx"><small>Ник Roblox в профиле</small><b>{user?.robloxUsername ?? order.robloxUsername}</b></span>
                <em style={{ color: C.textTertiary }}>⧉</em>
              </button>
            )}
            <div className="twa-os-row">
              <span className="twa-os-tx"><small>Бонусный баланс</small>
                <b>{(user?.balance ?? 0) > 0
                  ? `${user!.balance} R$${user!.bonusExpiresAt ? ` · до ${new Date(user!.bonusExpiresAt).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}` : ""}`
                  : "нет"}</b>
              </span>
            </div>
            {(user?.rubleDiscount ?? 0) > 0 && (
              <div className="twa-os-row"><span className="twa-os-tx"><small>Скидка на прямой</small><b>{user!.rubleDiscount} ₽</b></span></div>
            )}
            {user?.createdAt && (
              <div className="twa-os-row"><span className="twa-os-tx"><small>С нами с</small><b>{fmtDay(user.createdAt)}</b></span></div>
            )}
            {/* 👥 Рефералы (16.11.2026): сколько пришло по ссылке и сколько купили. */}
            {data.referrals && (
              <div className="twa-os-row"><span className="twa-os-tx"><small>Рефералы</small>
                <b>{data.referrals.invited > 0
                  ? `привёл ${data.referrals.invited} · купили ${data.referrals.qualified}`
                  : "никого не привёл"}{data.referrals.referredBy ? ` · сам пришёл от ${data.referrals.referredBy}` : ""}</b>
              </span></div>
            )}
          </div>

          {/* 🔗 Другие аккаунты заказа (17.11.2026): кто ещё получает уведомления. */}
          {(data.contacts ?? []).some((c) => !c.removedAt) && (
            <>
              <p className="twa-bh-label">Ещё получают уведомления</p>
              <div className="twa-os-group" style={{ margin: "0 0 12px" }}>
                {(data.contacts ?? []).filter((c) => !c.removedAt).map((c) => {
                  const u = c.user;
                  const label = u?.name?.trim() || (u?.username ? `@${u.username}` : u?.tgId ? `tg ${u.tgId}` : `vk ${u?.vkId ?? "?"}`);
                  return (
                    <div key={c.id} className="twa-os-row">
                      <span className="twa-os-tx">
                        <small>{u?.tgId ? "Telegram" : "VK"} · {CONTACT_VIA[c.via] ?? c.via} · {fmtDay(c.createdAt)}</small>
                        <b>{label}{u?.username && u?.name ? ` · @${u.username}` : ""}</b>
                      </span>
                      {u && (u.tgId || u.vkId || u.username) && (
                        <button type="button" className="twa-bh-write twa-press-sm" style={{ marginRight: 6 }}
                          onClick={() => { haptic.impact("light"); openContact({ ...order.user, ...u } as Order["user"]); }}>Написать</button>
                      )}
                      <button type="button" className="twa-bh-write twa-press-sm" onClick={async () => {
                        try {
                          const r = await fetch("/api/twa/orders", {
                            method: "POST",
                            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                            body: JSON.stringify({ action: "remove-contact", orderId: order.id, contactId: c.id }),
                          });
                          const d = await r.json().catch(() => null);
                          if (!r.ok || !d?.ok) { toast(d?.error ?? "Не получилось", "error"); return; }
                          setData((prev) => prev ? { ...prev, contacts: d.contacts } : prev);
                          haptic.impact("light");
                          toast("Контакт убран", "success");
                        } catch { toast("Ошибка сети", "error"); }
                      }}>Убрать</button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <p className="twa-bh-label">Заказы покупателя{data.stats.orders > data.orders.length ? ` · последние ${data.orders.length}` : ""}</p>
          <div className="twa-os-group" style={{ margin: 0 }}>
            {data.orders.map(o => {
              const st = o.heldAt ? { label: "Заморожен", color: ICE } : HISTORY_STATUS[o.status] ?? { label: o.status, color: C.textTertiary };
              const current = o.id === order.id;
              return (
                <button key={o.id} type="button" className={`twa-bh-order twa-press-sm${current ? " is-current" : ""}`}
                  onClick={() => { copyText(o.wbCode); haptic.impact("light"); toast(`Код ${o.wbCode} скопирован`, "success"); }}>
                  <span className="twa-bh-order-main">
                    <b>{o.wbCode}{current && <i>этот</i>}</b>
                    <small>{fmtDay(o.completedAt ?? o.createdAt)}{o.robloxUsername ? ` · ${o.robloxUsername}` : ""}{o.status === "REJECTED" && o.rejectionReason ? ` · ${o.rejectionReason}` : ""}</small>
                  </span>
                  <span className="twa-bh-order-side">
                    <b>{o.amount.toLocaleString("ru-RU")} R$</b>
                    <small style={{ color: st.color }}>{st.label}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ───────────── OrderCard — compact layout ───────────── */
function OrderCard({
  compact, showDetail, openSettings, onSettingsConsumed, order, token, currentTab, exiting, onRunAction, onSaveNote, onPurchaseDone, onToggleFavorite, onTogglePriority, onMoved, live: listPrice, solo, packDupIn,
}: {
  order: Order;
  /** Тот же пасс стоит в другом заказе этой очереди — код того заказа. */
  packDupIn?: string | null;
  token: string;
  currentTab: FilterTab;
  /* Карточка стоит ОДНА, без ленты и без заголовка группы над ней — так её
     рисует поиск по коду. Всё, что в ленте договаривает окружение (вкладка
     называет состояние, шапка аккордеона «Готово» — покупателя), здесь обязано
     быть на самой карточке. */
  compact?: boolean;
  showDetail?: boolean;
  openSettings?: boolean;
  onSettingsConsumed?: () => void;
  solo?: boolean;
  exiting: boolean;
  onRunAction: (action: string, reason?: string) => Promise<ActionResult>;
  onSaveNote: (note: string) => Promise<ActionResult>;
  onPurchaseDone?: () => void;
  onToggleFavorite: () => void;
  /** Нет у закрытых заказов: в «Готово» очереди нет и поднимать нечего. */
  onTogglePriority?: () => void;
  onMoved: () => void;
  /** Прайс-гард (Ш4): живая цена ГП — бейдж расхождения с номиналом. */
  live?: GpLiveInfo;
}) {
  const [moveOpen, setMoveOpen] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);
  const [rebuyOpen, setRebuyOpen] = useState(false);
  const [repeatBuyer,setRepeatBuyer] = useState<RebindUser | null>(null);
  const [editOpen, setEditOpen] = useState(!!openSettings && canOrderAction(order,"edit"));
  const [splitOpen, setSplitOpen] = useState(false);
  /** Пасс, выбранный в списке пассов ника до открытия разбиения. */
  const [splitSeed, setSplitSeed] = useState<string | null>(null);
  const [rebindOpen, setRebindOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [expanded, setExpanded] = useState(!!showDetail || (!!openSettings && canOrderAction(order,"edit")));
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [pane, setPane] = useState<"main" | "buyer" | "events">("main");
  const [menuOpen, setMenuOpen] = useState(!!openSettings && !canOrderAction(order,"edit"));
  /* 📨 Инструкция покупателю — своя кнопка карточки (28.10.2026). Раньше
     пряталась в «Инструментах пасса», и о ней не знали. */
  const [instrOpen, setInstrOpen] = useState(false);
  /** Какой пункт выбран при открытии — «Следующий шаг» открывает его сразу. */
  const [instrKind, setInstrKind] = useState<BuyerStepKind | undefined>(undefined);
  /* Форма, к которой нужно подкрутить лист. Формы заморозки, разбиения,
     перемещения и отмены — не шторки, а блоки в КОНЦЕ длинного досье. Открытые
     из меню «···» они оказывались ниже видимой части, и «нажал — ничего не
     произошло» выглядело так же, как сломанная кнопка. */
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const sheetBodyRef = useRef<HTMLDivElement | null>(null);
  /** Какой инструмент геймпасса раскрыт. Один на все: и меню «···», и блок в
   *  карточке показывают одно и то же состояние, а не каждый своё. */
  const [tool, setTool] = useState<GamepassToolId | null>(null);
  /** Какая из двух кнопок копирования только что сработала — для галочки. */
  const [copied, setCopied] = useState<"code" | "pass" | "nick" | null>(null);
  const [primaryBusy, setPrimaryBusy] = useState(false);
  // GP-watch: локально трекаем «клиент оповещён об этом ГП» — сервер после
  // «Оповестить» отдаёт свежий номер (набор — номера через «+»), перезагрузка вкладки не нужна.
  const [gpwPassId, setGpwPassId] = useState<string | null>(order.gpWatchNotifiedPassId);
  const [gpwLoading, setGpwLoading] = useState(false);

  /* Подкрутка листа к только что открытой форме. Кадр ожидания обязателен:
     форма появляется в том же коммите, что и сам лист, и до отрисовки шторки
     её узла в документе ещё нет. */
  useEffect(() => {
    if (!scrollTo || !expanded) return;
    const frame = requestAnimationFrame(() => {
      sheetBodyRef.current
        ?.closest(".twa-sheet")
        ?.querySelector<HTMLElement>(`[data-form="${scrollTo}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
      setScrollTo(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollTo, expanded]);

  /* «Недавно открывали» для «＋»: код кладётся в начало списка при открытии
     шторки. Только удобство одного устройства. */
  useEffect(() => {
    if (!expanded) return;
    try {
      const next = [order.wbCode, ...readRecentOrders().filter(code => code !== order.wbCode)].slice(0, 8);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch { /* приватный режим */ }
  }, [expanded, order.wbCode]);

  /* Повтор уведомления о выкупе. Кнопка нужна ровно там, где след доставки
     сказал «не дошло»: без неё единственный выход — писать клиенту руками. */
  const [resendBusy, setResendBusy] = useState(false);
  async function resendCompletedNotice() {
    if (resendBusy) return;
    setResendBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "resend-completed-notice", orderId: order.id }),
      });
      const d = await r.json();
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Ошибка", "error"); return; }
      haptic.notify(d.delivered ? "success" : "error");
      toast(d.delivered ? `✅ ${d.msg}` : `⛔ ${d.msg}`, d.delivered ? "success" : "error");
      onMoved();
    } catch { haptic.notify("error"); toast("Ошибка сети", "error"); }
    finally { setResendBusy(false); }
  }

  async function gpwNotify() {
    if (gpwLoading) return;
    setGpwLoading(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "gpwatch-notify", orderId: order.id }),
      });
      const d = await r.json();
      if (!r.ok) { toast(d.error ?? "Ошибка", "error"); return; }
      if (d.notified) {
        haptic.notify("success");
        setGpwPassId(String(d.passKey));
        toast(`Клиент оповещён (${String(d.notified).toUpperCase()}): ${d.what}`, "success");
      } else {
        toast(`Нашли ${d.what}, но пинг НЕ доставлен`, "error");
      }
    } catch { toast("Ошибка сети", "error"); }
    finally { setGpwLoading(false); }
  }

  /* Автовыкуп донором. Живёт в меню, в группе «редко»: сейчас выкуп ручной,
     но сама механика рабочая, и прятать её насовсем — значит однажды искать
     её в git. Разбитый заказ покупается по одной части за нажатие, поэтому
     успех бывает промежуточным — тост обязан это различать, иначе «✅»
     читается как «заказ закрыт» и следующую часть никто не выкупит. */
  async function runPurchase() {
    if (primaryBusy) return;
    if (!(await confirmFlags(order, token))) return;
    setPrimaryBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "purchase", orderId: order.id }),
      });
      const d = await r.json();
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Ошибка", "error"); return; }
      if (d.success) {
        haptic.notify("success");
        toast(d.splitDone === false ? `🧩 ${d.msg}` : `✅ ${d.msg}`, "success");
        onPurchaseDone?.();
      } else {
        haptic.notify("error");
        toast(`❌ ${d.msg}`, "error");
      }
    } catch { haptic.notify("error"); toast("Ошибка сети", "error"); }
    finally { setPrimaryBusy(false); }
  }

  const showGpWatch = order.status === "AWAITING_GAMEPASS" && !!order.probableNick && !order.robloxUsername;

  const platform: "tg" | "vk" | "—" = order.user.tgId ? "tg" : order.user.vkId ? "vk" : "—";
  const shortName = userShortName(order.user);
  const passId = extractGamepassId(order.gamepassUrl) ?? parseGamepassRef(order.gamepassUrl);
  const split = order.splitGamepasses ?? [];
  const orderedSplit = [...split].sort((a, b) => a.position - b.position);
  const nextPartIdx = orderedSplit.findIndex(part => !part.purchasedAt);
  const nextPart = nextPartIdx >= 0 ? orderedSplit[nextPartIdx] : null;

  // В «Требуют внимания» карточка ведёт себя как в родной вкладке заказа:
  // те же кнопки действий и формат суммы, что видел бы менеджер в BUYOUT/ERROR/….
  const viewTab = currentTab === "ATTENTION" ? orderToTab(order) : currentTab;

  const showDirty = viewTab === "BUYOUT" || viewTab === "DIRECT" || viewTab === "ERROR";
  const dirtyAmount = expectedGamepassPrice(order.amount);
  const displayAmount = showDirty ? dirtyAmount : order.amount;

  /* Бейдж состояния. В ленте он нужен там, где во вкладке лежат заказы в разных
     состояниях; в своём срезе состояние называет сама вкладка, и бейдж отдан
     источнику. Одиночная карточка вкладки под собой не имеет — там состояние
     показываем ВСЕГДА, иначе выкупленный заказ выглядит как любой другой
     (49ANALQ: «WB DBS · 6д 2ч» и ни слова о том, что он закрыт). */
  const tabBadge = solo || currentTab === "ALL" || currentTab === "WORK" || currentTab === "ATTENTION" || currentTab === "REJECTED"
    ? orderTabBadge(order)
    // «К выкупу» стала общей очередью: помечаем прямые, чтобы менеджер сразу видел,
    // что деньги от клиента уже пришли и это не WB-карта.
    : currentTab === "BUYOUT" && order.isDirectOrder
      ? { label: "Прямой", color: C.blue }
      : null;
  const showMoveBtn = viewTab === "AWAITING_LINK" || viewTab === "FAVORITES" || viewTab === "ERROR" || viewTab === "REJECTED" || (currentTab === "ALL" && order.status === "REJECTED");
  // Редактирование за клиента (номинал/ник/ГП) — любой источник, не только Авито.
  // С 10.11 и выкупленный: поправить пасс/ник записи (статус не меняется).
  const isEditable = canOrderAction(order, "edit");
  /* Что можно сделать с геймпассом этого заказа — общий модуль
     `@/lib/gamepass-tools`. Предусловия списаны с сервера и одинаковы в TWA, в
     досье сайта и в правке; до 19.10.2026 каждая поверхность считала их сама и
     они разъехались (ключ был доступнее, чем его показывали). */
  const tools = gamepassToolsFor(order);
  const canInstruct = tools.some(t => t.id === "ask");
  const canTool = (id: GamepassToolId) => tools.some(item => item.id === id);
  const isSplittable = canTool("split");
  // ⚡ Поднять можно то, что стоит в очереди. Замороженный заказ выключен из
  // очередей целиком — «подняли, но не выкупается» было бы враньём.
  const canPrioritize = !!onTogglePriority && canOrderAction(order, "priority");
  const payment = order.paymentAttempts?.[0];
  // Возврат — любому заказу с подтверждённым платежом T-Bank, а не только
  // SITE: с эквайрингом в ботах (orderSource=DIRECT) деньги приходят тем же
  // терминалом, и кнопки для них не было — возврат пришлось бы делать мимо
  // аудита. Условие = ровно предусловие POST /api/twa/payments/refund.
  const canRefund = !!payment &&
    ["CONFIRMED", "PARTIALLY_REFUNDED"].includes(payment.status) &&
    payment.refundedAmountKopecks < payment.amountKopecks;

  // В очереди выкупа возраст — с добавления геймпасса (`pendingAt`), а не с ввода кода:
  // так точнее, сколько покупатель ждёт выкупа (владелец, 30.11.2026). Второе время — когда
  // ввели код — остаётся в шторке, если отличается.
  const inBuyoutQueue = !!order.pendingAt && ["PENDING", "IN_PROGRESS"].includes(order.status);
  const timeRef = inBuyoutQueue ? (order.readyAt ?? order.pendingAt!) : order.createdAt;
  /* ⏱ Два времени (30.11.2026, «кольцо в эстафете»): у покупателя — серой капсулой,
     у нас — кольцом справа в строке и большим кольцом в шторке. */
  const wait = waitSplit({ status: order.status, createdAt: order.createdAt, pendingAt: order.pendingAt, readyAt: order.readyAt ?? null, completedAt: order.completedAt });
  const showWait = wait.state !== "none";
  /* У закрытого заказа возраст отвечает не на тот вопрос. «6д 2ч» на выкупленном
     читается как «висит шестой день», хотя спрашивают всегда одно: КОГДА выкупили.
     Поэтому у него на месте возраста стоит дата выкупа. */
  const boughtAt = order.status === "COMPLETED" ? order.completedAt : null;
  /* Кто закрыл заказ. `purchaserUsername` — аккаунт донора у автовыкупа;
     `completedBy` — админ, нажавший «Выкуплено». Раньше на их месте стояло
     безличное «вручную», и рядом, через точку, шло имя КЛИЕНТА — строка
     читалась как «выкуп вручную Анфисой» (49ANALQ). */
  const boughtBy = order.purchaserUsername ?? order.completedBy ?? null;

  /* ── Четыре строки и три крупные цели ────────────────────────────────────
     Карточка обслуживает ручной цикл выкупа: скопировал ID → купил в доноре →
     отметил «Выкуплено». Всё, что в нём нужно, лежит на поверхности; всё
     остальное — на один тап глубже, в меню «···» и в досье.

     Ряд действий видим ВСЕГДА, а не раскрывается по тапу: очередь выкупа
     бывает на девяносто заказов, и «+1 тап на каждый» — это девяносто лишних
     жестов за проход. Цена решения — на экран влезает пять карточек вместо
     семи; она заплачена сознательно.

     Строки не переезжают между состояниями: меняются только главное действие и
     строка-флаг. Заказ, найденный глазом на одном месте, там же и остаётся.
     ────────────────────────────────────────────────────────────────────── */
  const splitIds = split.map(part => part.gamepassId);
  const isDoneState = order.status === "COMPLETED" || order.status === "REJECTED";
  const railColor = order.heldAt ? ICE : order.status === "ERROR" ? C.red : null;
  /* 🤖 Заказ у RBXRUBY (29.11.2026, DIR-44423C8B): карточка показывала «можно
     выкупать» и «Выкуплено», пока RBXRUBY уже выкупал, — второй админ купил бы
     пасс второй раз. Состояние — из ленты (`rbxrubyOpen`) и живое из блока RBXRUBY. */
  const [rbxLive, setRbxLive] = useState<string | null | undefined>(undefined);
  const rbxBusy = !isDoneState && (rbxLive === "open" || (rbxLive === undefined && !!order.rbxrubyOpen));
  const checkPrice = expanded && READY_STATUSES.includes(order.status)
    && (split.length ? split.some(part => !part.purchasedAt) : !!passId);
  const { live, checking, retry } = useOrderPrice(order, checkPrice, listPrice, token);
  const primary = rbxBusy ? null : primaryActionFor(order, live);
  const reminders = order.remindersSent ?? 0;
  const showBell = order.status === "AWAITING_GAMEPASS" && reminders > 0;
  // Ник жёлтым, если он вероятный, а не подтверждённый: выкупать по нему —
  // это ставка, и цвет обязан сказать об этом до нажатия.
  const nick = order.robloxUsername ?? order.probableNick ?? null;
  const nickIsGuess = !order.robloxUsername && !!order.probableNick;
  const flag = cardFlag(order, live, reminders, packDupIn);
  const readiness = readinessFor(order as never, live);
  const verified = !rbxBusy && readiness.ready;
  /* 🧭 Путь покупателя (28.10.2026): полоса из 5 шагов + «чего ждём». */
  const journeyOrder = useMemo(() => ({
    id: order.id, status: order.status, wbCode: order.wbCode, createdAt: order.createdAt,
    isDirectOrder: order.isDirectOrder, paidAt: order.paidAt, robloxUsername: order.robloxUsername,
    probableNick: order.probableNick, probableNickAt: order.probableNickAt ?? null,
    gamepassUrl: order.gamepassUrl, splitCount: order.splitGamepasses?.length ?? 0,
    completedAt: order.completedAt, heldAt: order.heldAt, heldReason: order.heldReason,
    buyoutErrorCode: order.buyoutErrorCode, orderSource: order.orderSource,
    channel: order.user?.tgId ? "tg" as const : order.user?.vkId ? "vk" as const : null,
    amount: order.amount, readyAt: order.readyAt ?? null, remindersSent: order.remindersSent ?? 0,
  }), [order]);
  const journey = useMemo(
    () => buyerJourney(journeyOrder, order.journeyEvents ?? [], live),
    [journeyOrder, order.journeyEvents, live],
  );
  /* ⏱ Пока ждём покупателя, кольцо — из пяти долек пути (01.12.2026, «кольца везде»):
     видно, на каком шаге застрял, без полосы шагов под ником. */
  const waitSteps: StepState[] | null = wait.state === "client" ? journey.steps.map(step => step.state) : null;
  /* Точки строк «У клиента сейчас» — цвета долек (14.12.2026, карточка с кольцами). */
  const stepStates = useMemo(() => Object.fromEntries(journey.steps.map(step => [step.key, step.state])), [journey]);
  /* «Следующий шаг» с кольцом: голубое — бот сам напомнит, цветное — сколько ждёт нас. */
  const nextTimer = journeyTimer(journeyOrder, journey);
  const rbxNote = order.rbx?.label ? `${order.rbx.auto ? "🤖 RBXRUBY сам · " : "✋ руками · "}${order.rbx.label}` : null;
  /* 👆 Тап по дольке кольца → её строка в «У клиента сейчас» (14.12.2026). Угол
     считается от верха по часовой — как рисуются дольки; с клавиатуры — текущий шаг. */
  function jumpFromRing(e: React.MouseEvent<HTMLElement>) {
    setPane("main");
    const steps = journey.steps;
    let idx: number;
    if (order.status === "COMPLETED") idx = steps.length - 1;
    else if (!waitSteps) idx = steps.findIndex(step => step.key === "buyout");
    else if (e.detail === 0) idx = Math.max(0, steps.findIndex(step => step.state === "current" || step.state === "bad"));
    else {
      const r = e.currentTarget.getBoundingClientRect();
      const deg = (Math.atan2(e.clientX - (r.left + r.width / 2), (r.top + r.height / 2) - e.clientY) * 180 / Math.PI + 360) % 360;
      idx = Math.min(steps.length - 1, Math.floor(deg / (360 / steps.length)));
    }
    const key = steps[idx]?.key;
    const panel = document.getElementById(snapshotAnchor(order.wbCode));
    const target = key === "buyout" ? document.getElementById(`next-${order.wbCode}`)
      : key === "robux" ? document.getElementById(`robux-${order.wbCode}`)
      : panel?.querySelector<HTMLElement>(`[data-snap-step="${key}"]`);
    const el = (target ?? panel) as HTMLElement | null;
    if (!el) return;
    const details = el.closest("details");
    if (details) details.open = true;
    haptic.select();
    requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    el.animate?.([{ backgroundColor: "rgba(167,139,250,.24)" }, { backgroundColor: "rgba(167,139,250,0)" }], { duration: 1100 });
  }
  const waitSince = journeySinceText(journey);
  const waitText = `${journey.now.text}${waitSince ? ` · ${waitSince}` : ""}`;
  const [historyOpen, setHistoryOpen] = useState(false);
  /* «Следующий шаг»: пассы ника — раскрыть инструмент в шторке; часть
     инструкции — шторка «📨» с уже выбранным пунктом; написать — личка. */
  function runJourneyNext(next: JourneyNext) {
    if (next.kind === "nick-passes") {
      setExpanded(true);
      setTool("nick");
      jumpTo("gamepass");
      return;
    }
    if (next.kind === "step") {
      setInstrKind(next.step);
      setInstrOpen(true);
      return;
    }
    // Выкуп — кнопки уже в карточке («Выкуплено», ID пасса).
    if (next.kind === "buyout") return;
    haptic.impact("light");
    openContact(order.user);
  }
  /* Готовая к выкупу карточка подсвечена целиком: в очереди на девяносто
     заказов её видно боковым зрением, а не по чтению строки. Зелёный флаг
     «пасс продаётся» в ленте при этом лишний — то же говорит слово «Готов». */
  // Строка пути уже говорит «пасс снят / цена не та» — флаг ниже её не повторяет.
  /* С 16.11.2026 полосы шагов в ленте нет — проблему пасса («не та цена»,
     «снят с продажи») говорит только эта строка, поэтому она больше не
     уступает её полосе. */
  const feedFlag = flag && !(readiness.ready && flag.tone === "green") ? flag : null;
  /* Разбитый заказ: части отмечаются по одной с карточки, ID — следующей
     части. «Выкуплено» появится, когда отмечена последняя. */
  const canMarkPart = !rbxBusy && !order.heldAt && ["PENDING", "IN_PROGRESS"].includes(order.status) && !!nextPart;
  const [partBusy, setPartBusy] = useState(false);
  async function markNextPart() {
    if (!nextPart || partBusy) return;
    setPartBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "mark-split-part", orderId: order.id, partId: nextPart.id, purchased: true }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) { haptic.notify("error"); toast(d?.error ?? "Ошибка", "error"); return; }
      haptic.notify("success");
      toast(d.allDone
        ? `🧩 ${d.progress} — все части отмечены. Нажми «Отметить выкуп», чтобы закрыть заказ`
        : `🧩 ${d.progress}`, d.allDone ? "success" : "default");
      onMoved();
    } catch { haptic.notify("error"); toast("Ошибка сети", "error"); }
    finally { setPartBusy(false); }
  }

  /* Кнопка копирования показывает то, что вставляется в донора. Если пасса
     нет — вставлять нечего, и на её месте стоит вход в поиск пасса по нику. */
  const copySlot: { text: string; label: string; hint?: boolean } | null =
    nextPart ? { text: nextPart.gamepassId, label: nextPart.gamepassId }
    : splitIds.length > 0 ? { text: splitIds.join("\n"), label: `${splitIds.length} ID пассов` }
      : passId ? { text: passId, label: passId }
        : showGpWatch ? { text: "", label: "Найти пасс по нику", hint: true }
          : null;

  /* ✓ «Выкуплено» — только через шторку подтверждения (16.11.2026): случайный
     тап при прокрутке открывает шторку, а не шлёт клиенту уведомление. */
  const [confirmOpen, setConfirmOpen] = useState(false);
  async function runPrimary(confirmed = false) {
    if (!primary || primaryBusy) return;
    if (primary.kind === "contact") { haptic.impact("light"); openContact(order.user); return; }
    if (primary.action === "complete" && !confirmed) { haptic.select(); setConfirmOpen(true); return; }
    setPrimaryBusy(true);
    haptic.impact("light");
    try { await onRunAction(primary.action!); } finally { setPrimaryBusy(false); }
  }

  function copyAnd(text: string, mark: "code" | "pass" | "nick", toastText: string) {
    copyText(text);
    haptic.impact("light");
    setCopied(mark);
    setTimeout(() => setCopied(c => (c === mark ? null : c)), 1400);
    toast(toastText, "success");
  }

  /* Копирование ID пасса — последний момент перед тем, как деньги уйдут в
     доноре: дальше человек покупает вручную и возвращается уже с фактом. Здесь
     и спрашиваем Roblox заново — пока выкуп ручной, это единственная проверка
     цены на пути (ЦЕНА-СТОП живёт в автовыкупе, которым сейчас не пользуются).
     Проверка живая, а не из `liveMap`: цену могли поднять минуту назад. */
  async function copyPassAndVerify(text: string, label: string) {
    if (rbxBusy) { haptic.notify("error"); toast("⛔ СТОП: заказ выкупает RBXRUBY — руками не покупать", "error"); return; }
    copyAnd(text, "pass", `${label} скопирован`);
    if (order.status === "COMPLETED" || order.status === "REJECTED") return;
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        // intent: buy — сервер ставит бронь от RBXRUBY на 10 мин (29.11.2026).
        body: JSON.stringify({ action: "gp-live-check", orderIds: [order.id], intent: "buy" }),
      });
      const d = await r.json().catch(() => null);
      const info = d?.results?.[order.id];
      if (!info) { toast("Цена не проверена", "error"); return; }
      if (info.rbxBusy) {
        haptic.notify("error");
        toast(`⛔ СТОП: ${info.rbxBusy}`, "error");
        setRbxLive("open");
        return;
      }
      if (info.key !== gpLiveKey(order)) { toast("Заказ изменился · обновите карточку", "error"); return; }
      if (info.isForSale === false) {
        haptic.notify("error");
        toast("⛔ СТОП: пасс снят с продажи", "error");
        return;
      }
      if (info.priceMismatch && info.livePrice != null) {
        haptic.notify("error");
        toast(`⛔ СТОП: пасс ${info.livePrice} R$ ≠ нужных ${info.expected} R$ — не выкупать`, "error");
        return;
      }
      if (info.isForSale !== true || !(info.livePrice > 0) || info.priceMismatch !== false) {
        toast("Цена не проверена — проверьте пасс перед выкупом", "error");
        return;
      }
      /* Повтор пасса — не стоп: другой аккаунт его купит. Но аккаунт, которым
         брали в прошлый раз, получит AlreadyOwned, — об этом и предупреждаем. */
      if (info.reusedIn) {
        haptic.notify("warning");
        toast(`♻️ цена сходится, но пасс уже покупали в ${info.reusedIn} — бери с другого аккаунта`);
        return;
      }
      toast(`✓ цена сходится: ${info.livePrice} R$`, "success");
    } catch { toast("СТОП · цена и бронь не подтверждены", "error"); }
  }

  /* Сводка рисуется дважды: строкой в ленте и шапкой шторки. В шторке под ней
     стоят строка покупателя и плашка «Дальше», поэтому там сводка не повторяет
     ни покупателя, ни флаг: 21.10 «пасс уже выкуплен» стоял в шторке трижды
     (флаг, «Дальше», отдельная строка), а код, возраст, ник, @клиент и
     «WB DBS» — по два раза. Сама шторка — портал в body: position:fixed внутри
     iOS-скролла ленты глючит (containing block + layout shift). */
  const sourceMeta = SOURCE_BADGE_META[order.orderSource];
  const codeAge = !showWait && inBuyoutQueue && fmtAge(order.createdAt) !== fmtAge(timeRef) ? fmtAge(order.createdAt) : null;
  const summary = () => (
    <>
      <span className="twa-oc-top">
        <StatusIcon order={order} />
        <b style={{ color: tabBadge?.color ?? sourceMeta?.color ?? C.accent }}>
          {tabBadge?.label ?? sourceMeta?.label ?? order.orderSource}
        </b>
        {boughtAt ? (
          <small style={{ color: C.green, fontWeight: 700 }}>✅ выкуплен {fmtTxDate(boughtAt)}</small>
        ) : !showWait && (
          <small style={{ color: isDoneState ? C.textTertiary : ageColor(timeRef) }}>{fmtAge(timeRef)}</small>
        )}
        {showBell && <span className="twa-oc-bell">🔔 {reminders}/{AWAITING_SCHEDULE.length}</span>}
        {/* ⚡ виден прямо в ленте: иначе «подняли наверх» проверяется только
            тем, что заказ оказался сверху, — а это же место занимает и просто
            самый старый. */}
        {order.priorityAt && <span className="twa-oc-prio" title="Поднят — выкупать первым"><RaiseIcon size={14} on /> первый</span>}
        {/* ★ Избранное видно в ленте (30.11.2026): до этого — только счётчик вкладки, и заказ терялся. */}
        {order.isFavorite && <span className="twa-oc-prio" style={{ color: "#ffd60a", background: "rgba(255,214,10,.14)" }} title="В избранном" aria-label="В избранном"><FavoriteIcon size={14} on /></span>}
        {/* ✋/🤖 Кто выкупает (30.11.2026): тихо, серым — не сигнал, а справка. */}
        {order.rbx?.label && (
          <span className="twa-oc-rbx" style={{ color: order.rbx.auto ? "#9db2ff" : C.textTertiary }}>{order.rbx.auto ? "🤖 " : "руками: "}{order.rbx.label}</span>
        )}
        {order.rebuyAt && READY_STATUSES.includes(order.status) && (
          <span className="twa-oc-prio" style={{ color: C.pink, background: `${C.pink}1f` }} title={order.rebuyReason ?? "Выкуплен, но не дошёл"}>🔁 перевыкуп</span>
        )}
        <BasketChips risk={order.risk} />
        <StateWordTwa order={order} />
        {/* Отзыв и «проблемный» покупатель видны прямо в ленте (30.10.2026). */}
        {order.risk?.review?.kind === "BAD_REVIEW" && (
          <span className="twa-oc-prio" style={{ color: C.red, background: `${C.red}1f` }} title="Плохой отзыв на WB">★{order.risk.review.stars ?? "?"}</span>
        )}
        {order.risk?.review?.kind === "REVIEW_DELETED" && (
          <span className="twa-oc-prio" style={{ color: C.orange, background: `${C.orange}1f` }} title="Был плохой отзыв, покупатель его удалил">🗑★{order.risk.review.stars ?? "?"}</span>
        )}
        {order.risk?.review?.kind === "REVIEW_FIXED" && (
          <span className="twa-oc-prio" style={{ color: C.green, background: `${C.green}1f` }} title="Отзыв исправлен">★{order.risk.review.starsBefore ?? "?"}→{order.risk.review.stars ?? "?"}</span>
        )}
        {order.risk?.flag && (
          <span className="twa-oc-prio" style={{ color: C.orange, background: `${C.orange}1f` }} title={order.risk.flag.note ?? "Покупатель отмечен проблемным"}>⚠️ проблемный</span>
        )}
        {/* Код ВБ — якорь заказа: его называют в чате и по нему ищут. Крупный,
            всегда на одном месте, тап копирует. */}
        {codeChip()}
      </span>
      {/* Полоса из 5 шагов в ленте убрана (16.11.2026, редизайн v2): у очереди
          она у всех одинаковая и повторяла возраст. Живёт в шторке. */}
      <span className="twa-oc-main">
        <strong style={nickIsGuess ? { color: C.yellow } : undefined}>{nick ?? "Ник не указан"}</strong>
        <b>{displayAmount.toLocaleString("ru-RU")}<small>R$</small></b>
      </span>
      <HeadlineTwa order={order} />
      <ClientLineTwa order={order} />
      {order.contact && !isDoneState && <ContactLineTwa contact={order.contact} />}
      <span className="twa-oc-meta">
        {/* Одиночной карточке бейдж состояния занял место источника — а полоса
            («WB DBS» против прямого заказа) для разговора с клиентом важна. */}
        {solo && sourceMeta && <span>{sourceMeta.label}</span>}
        {orderedSplit.length > 1 && <span>{orderedSplit.length} {orderedSplit.length < 5 ? "пасса" : "пассов"}</span>}
        {nickIsGuess && <span>вероятный ник</span>}
        {order.status === "COMPLETED" && <span>выкуп: {boughtBy ?? "вручную"}</span>}
        <span>{shortName}</span>
      </span>
      {/* Несколько пассов: какие куплены и какой следующий — прямо в ленте. */}
      {orderedSplit.length > 1 && (
        <span className="twa-oc-parts">
          {orderedSplit.map((part, i) => {
            const bought = !!part.purchasedAt;
            const isNext = i === nextPartIdx;
            return (
              <span key={part.id} className={`twa-oc-part${bought ? " is-done" : isNext ? " is-next" : ""}`}>
                <i>{bought ? "✓" : i + 1}</i>
                <b>{(showDirty ? expectedGamepassPrice(part.amount) : part.amount).toLocaleString("ru-RU")} R$</b>
                <em>{part.gamepassId}</em>
                <small>{bought ? "выкуплен" : isNext ? "следующий" : ""}</small>
              </span>
            );
          })}
        </span>
      )}
      {feedFlag && <span className="twa-oc-flag" style={{ color: feedFlag.color }}>{feedFlag.text}</span>}
    </>
  );

  /* Код заказа — одна и та же кнопка в ленте, в шторке и в её шапке. */
  const codeChip = (small = false) => (
    <button
      type="button"
      className={`twa-oc-code twa-press-sm${copied === "code" ? " is-done" : ""}${small ? " is-small" : ""}`}
      aria-label={`Скопировать код ${order.wbCode}`}
      onClick={e => { e.stopPropagation(); copyAnd(order.wbCode, "code", `Код ${order.wbCode} скопирован`); }}
    >
      {copied === "code" ? <>✓ Скопирован</> : <>{order.wbCode}<i>⧉</i></>}
    </button>
  );

  /* ── Полная шторка: разделы и переход ────────────────────────────────
     Попасть в неё можно тремя путями: потянуть шторку вверх (или просто
     прокрутить содержимое), нажать раздел-чип под заметками, нажать ручку.
     Чип сразу раскрывает шторку и ведёт к своему разделу. */
  const [section, setSection] = useState<SheetSectionId>("gamepass");
  /** До какого момента подсветку держит тап по разделу, а не прокрутка. */
  const jumpLockRef = useRef(0);
  function sheetScroller(): HTMLElement | null {
    return sheetBodyRef.current?.closest<HTMLElement>(".twa-sheet-scroll") ?? null;
  }
  function jumpTo(id: SheetSectionId) {
    setPane(id === "history" ? "buyer" : id === "journey" ? "events" : "main");
    haptic.select();
    setSection(id);
    jumpLockRef.current = Date.now() + 900;
    setSheetExpanded(true);
    // Кадр ожидания: раздел встаёт на место после того, как шторка выросла.
    window.setTimeout(() => {
      sheetScroller()?.querySelector<HTMLElement>(`[data-form="${id}"]`)
        ?.scrollIntoView({ block: "start", behavior: "smooth" });
    }, 60);
  }
  function collapseSheet() {
    const scroller = sheetScroller();
    if (scroller) scroller.scrollTop = 0;
    setSheetExpanded(false);
  }
  /* Подсветка текущего раздела в шапке — по прокрутке, а не только по тапу. */
  useEffect(() => {
    if (!expanded || !sheetExpanded) return;
    const scroller = sheetBodyRef.current?.closest<HTMLElement>(".twa-sheet-scroll");
    if (!scroller) return;
    const onScroll = () => {
      if (Date.now() < jumpLockRef.current) return;
      const box = scroller.getBoundingClientRect();
      const top = box.top + box.height * 0.4;
      let current: SheetSectionId = "gamepass";
      for (const sec of SHEET_SECTIONS) {
        const node = scroller.querySelector<HTMLElement>(`[data-form="${sec.id}"]`);
        if (node && node.getClientRects().length && node.getBoundingClientRect().top <= top) current = sec.id;
      }
      setSection(pane === "events" ? "journey" : pane === "buyer" ? "history" : current);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [expanded, sheetExpanded, pane]);

  /* Низ шторки закреплён: те же три цели, что на карточке в ленте. */
  const sheetFooter = (
    <div className="twa-os-foot">
      {canMarkPart && !primary && (
        <button type="button" className="twa-oc-prim twa-press-sm" disabled={partBusy} onClick={() => void markNextPart()}>
          <i>✓</i>{partBusy ? "…" : `Часть ${nextPartIdx + 1} выкуплена`}
        </button>
      )}
      {primary && (
        <button type="button" className={`twa-oc-prim twa-press-sm${primary.tone === "blue" ? " is-blue" : primary.tone === "ice" ? " is-ice" : ""}`}
          disabled={primaryBusy} onClick={() => void runPrimary()}>
          <i>{primary.icon}</i>{primaryBusy ? "…" : primary.label}
        </button>
      )}
      {copySlot && !copySlot.hint && (
        <button type="button" className={`twa-oc-copy twa-press-sm${copied === "pass" ? " is-done" : ""}`}
          aria-label="Скопировать ID пасса"
          onClick={() => {
            if (nextPart) copyAnd(copySlot.text, "pass", `ID части ${nextPartIdx + 1} скопирован`);
            else if (splitIds.length > 0) copyAnd(copySlot.text, "pass", `${splitIds.length} ID скопированы`);
            else void copyPassAndVerify(copySlot.text, "ID пасса");
          }}>
          <i>{copied === "pass" ? "✓" : "⧉"}</i><span>ID</span>
        </button>
      )}
      {canInstruct && (
        <button type="button" className="twa-oc-more twa-press-sm" aria-label="Инструкция покупателю"
          onClick={() => { haptic.select(); setInstrKind(undefined); setInstrOpen(true); }}>
          📨
        </button>
      )}
      <button type="button" className="twa-oc-more twa-oc-set twa-press-sm" aria-label="Настройка заказа"
        onClick={() => { haptic.select(); setMenuOpen(true); }}>
        <SlidersHorizontal size={20} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <>
    {compact ? <article className={`rb-record${exiting ? " twa-card-exit" : ""}`}>
      <button type="button" onClick={() => { haptic.select(); setExpanded(true); }}>
        <WaitRing split={wait} size={44} steps={waitSteps}/>

        <span><strong><StatusIcon order={order}/> {nick || order.wbCode}</strong>
          <small>{order.heldAt ? "Заморожен" : feedFlag?.text ?? orderStateWord(order)?.text ?? (order.rbx?.auto ? "Автовыкуп" : verified ? "Готов" : tabBadge?.label ?? orderTabBadge(order)?.label ?? "В работе")} · {nick ? order.wbCode : sourceMeta?.label}</small>
        </span>
        <span><b>{order.amount.toLocaleString("ru-RU")} R$</b><OrderTimes split={wait}/></span>
      </button>
      <button type="button" aria-label={`Настройка заказа ${order.wbCode}`} onClick={()=>{ haptic.select(); if(isEditable){setExpanded(true);setEditOpen(true);} else setMenuOpen(true); }}><SlidersHorizontal size={18}/></button>
    </article> :
    <article
      className={`twa-glass-order${exiting ? " twa-card-exit" : ""}${railColor ? " has-rail" : ""}${isDoneState ? " is-done-state" : ""}${order.status === "COMPLETED" ? " is-bought" : ""}${verified && !railColor ? " is-ready" : ""}${order.rbx?.now ? ` ${RB_BUYNOW}` : ""}`}
      style={{ background: C.card, borderRadius: 16, overflow: "hidden", boxShadow: SHADOW.card, position: "relative" }}
    >
      {railColor && <span className="twa-oc-rail" style={{ background: railColor }} />}
      {/* Тело карточки — не <button>: внутри живут свои кнопки (код, действия),
          а кнопка в кнопке — невалидная разметка, которую Safari разбирает
          по-своему. role+onKeyDown сохраняют клавиатуру. */}
      <div
        role="button"
        tabIndex={0}
        className={`twa-oc-open twa-press-sm${showWait ? " has-wait" : ""}`}
        aria-expanded={expanded}
        onClick={() => { haptic.select(); setExpanded(value => !value); }}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); haptic.select(); setExpanded(v => !v); }
        }}
      >
        {showWait ? <><span className="twa-oc-sum">{summary()}</span><WaitRelay split={wait} steps={waitSteps} /></> : summary()}
      </div>

      {/* Три цели: главное действие · ID пасса · «···». Ни одной ниже 36 px. */}
      <div className="twa-oc-acts">
        {copySlot ? (
          <button
            type="button"
            className={`twa-oc-copy twa-press-sm${copySlot.hint ? " is-hint" : ""}${copied === "pass" ? " is-done" : ""}`}
            disabled={gpwLoading}
            onClick={e => {
              e.stopPropagation();
              if (copySlot.hint) { void gpwNotify(); return; }
              // Разбитый заказ проверяется по своим частям в блоке разбиения —
              // сверять пачку с номиналом ВСЕГО заказа было бы ложной тревогой.
              if (nextPart) copyAnd(copySlot.text, "pass", `ID части ${nextPartIdx + 1} скопирован`);
              else if (splitIds.length > 0) copyAnd(copySlot.text, "pass", `${splitIds.length} ID скопированы`);
              else void copyPassAndVerify(copySlot.text, "ID пасса");
            }}
          >
            <i>{copySlot.hint ? "🔎" : copied === "pass" ? "✓" : "⧉"}</i>
            <span>{copySlot.hint && gpwLoading ? "Ищу пасс…" : copySlot.label}</span>
          </button>
        ) : <span style={{ flex: 1 }} />}
        {canInstruct && (
          <button type="button" className="twa-oc-more twa-press-sm" aria-label="Инструкция покупателю"
            onClick={e => { e.stopPropagation(); haptic.select(); setInstrKind(undefined); setInstrOpen(true); }}>
            📨
          </button>
        )}
        <button type="button" className="twa-oc-more twa-oc-set twa-press-sm" aria-label="Настройка заказа"
          onClick={e => { e.stopPropagation(); haptic.select(); setMenuOpen(true); }}>
          <SlidersHorizontal size={20} aria-hidden="true" />
        </button>
        {/* Главное действие — справа, крупное и отдельно от ID (16.11.2026):
            «Выкуплено» шлёт уведомление клиенту, промах по нему дорогой. */}
        {canMarkPart && !primary && (
          <button type="button" className="twa-oc-prim is-big twa-press-sm" disabled={partBusy}
            onClick={e => { e.stopPropagation(); void markNextPart(); }}>
            <i>✓</i>{partBusy ? "…" : `Часть ${nextPartIdx + 1} из ${orderedSplit.length}`}
          </button>
        )}
        {primary && (
          <button type="button" className={`twa-oc-prim is-big twa-press-sm${primary.tone === "blue" ? " is-blue" : primary.tone === "ice" ? " is-ice" : ""}`}
            disabled={primaryBusy} onClick={e => { e.stopPropagation(); void runPrimary(); }}>
            <i>{primary.icon}</i>{primaryBusy ? "…" : primary.label}
          </button>
        )}
      </div>
      {showWait && <WaitHair split={wait} />}
    </article>}

    <ConfirmBuyoutSheet
      info={confirmOpen ? {
        code: order.wbCode,
        nick: nick,
        passIds: splitIds.length > 0 ? splitIds : passId ? [passId] : [],
        gross: dirtyAmount,
        clean: order.amount,
      } : null}
      busy={primaryBusy}
      onClose={() => setConfirmOpen(false)}
      onConfirm={() => { setConfirmOpen(false); void runPrimary(true); }}
    />

    {/* Меню «···» — всё, что делается с заказом и не входит в ежедневный цикл
        выкупа. Формы оно не дублирует, а ОТКРЫВАЕТ существующие: правка,
        разбиение, перепривязка и заморозка живут в досье, и меню доводит туда
        одним тапом — двух форм с одинаковыми полями в этом экране уже было
        достаточно. */}
    <OrderMenuSheet
      open={menuOpen}
      order={order}
      passId={passId}
      splitIds={splitIds}
      grossAmount={dirtyAmount}
      busy={primaryBusy}
      onClose={() => { setMenuOpen(false); onSettingsConsumed?.(); }}
      onCopy={(text, label) => copyAnd(text, "pass", label)}
      onPick={id => {
        setMenuOpen(false);
        onSettingsConsumed?.();
        /* Формы досье: открываем сам лист, нужную форму в нём — и ведём к ней
           глаз. Лист разворачиваем на весь экран: формы живут в его конце, и
           на 76 % высоты половина из них осталась бы за краем. */
        const inSheet = (fn: () => void, anchor?: string) => {
          setExpanded(true);
          setSheetExpanded(true);
          fn();
          setPane(anchor === "history" ? "buyer" : "main");
          if (anchor) setScrollTo(anchor);
        };
        switch (id) {
          case "go-gamepass": inSheet(() => undefined, "gamepass"); break;
          case "go-order":    inSheet(() => undefined, "order"); break;
          case "go-history":  inSheet(() => undefined, "history"); break;
          case "go-feed":     inSheet(() => setHistoryOpen(true)); break;
          case "reject":      inSheet(() => setRejectOpen(true), "reject"); break;
        }
      }}
    />

    <BottomSheet
      open={expanded}
      onClose={() => { setExpanded(false); setSheetExpanded(false); setPane("main"); }}
      ariaLabel="Карточка заказа"
      className="twa-order-sheet"
      expandable
      expanded={sheetExpanded}
      onExpandedChange={setSheetExpanded}
      footer={sheetFooter}
    >
      {/* ── Шапка развёрнутой шторки ───────────────────────────────────────
          Когда шторку потянули вверх, крупная шапка уезжает со скроллом, а
          сверху остаётся строка «ник · код · сумма» и переключатель разделов.
          Выкупить можно с любого места: кнопки — в закреплённом низе. */}
      <div className={`twa-os-bar${sheetExpanded ? " is-on" : ""}`} aria-hidden={!sheetExpanded}>
        <div className="twa-os-bar-row">
          <button type="button" className="twa-os-collapse twa-press-sm" aria-label="Свернуть карточку" tabIndex={sheetExpanded ? 0 : -1}
            onClick={() => { haptic.select(); collapseSheet(); }}><span aria-hidden="true">⌄</span>Свернуть</button>
          <strong style={nickIsGuess ? { color: C.yellow } : undefined}>{nick ?? "ник не указан"}</strong>
          {codeChip(true)}
          <b>{displayAmount.toLocaleString("ru-RU")}<small>R$</small></b>
        </div>
        <div className="twa-os-tabs" role="tablist" aria-label="Разделы карточки">
          {SHEET_SECTIONS.map(sec => (
            <button key={sec.id} type="button" role="tab" tabIndex={sheetExpanded ? 0 : -1}
              aria-selected={section === sec.id}
              className={`twa-press-sm${section === sec.id ? " is-on" : ""}`}
              onClick={() => jumpTo(sec.id)}>
              {sec.label}
            </button>
          ))}
        </div>
      </div>

      <div ref={sheetBodyRef} className="twa-os-head">
        <div className="rb-detail-actions">
          <button type="button" onClick={()=>{setExpanded(false); setSheetExpanded(false); setPane("main");}}>‹ К списку</button>
          {isEditable && <button type="button" onClick={()=>{setPane("main");setEditOpen(true);}}><SlidersHorizontal size={15}/> Редактировать заказ</button>}
        </div>
        <span className="twa-oc-top">
          <StatusIcon order={order} />
          {sourceMeta && <b style={{ color: sourceMeta.color }}>{sourceMeta.label}</b>}
          {tabBadge && tabBadge.label !== sourceMeta?.label && <b style={{ color: tabBadge.color }}>{tabBadge.label}</b>}
          {/* С кольцом в паспорте «выкуплен когда · кто» — третьим моментом под ником. */}
          {!showWait && (boughtAt ? (
            <small style={{ color: C.green, fontWeight: 700 }}>✅ выкуплен {fmtTxDate(boughtAt)}</small>
          ) : (
            <small style={{ color: isDoneState ? C.textTertiary : ageColor(timeRef) }}>{fmtAge(timeRef)}</small>
          ))}
          {showBell && <span className="twa-oc-bell">🔔 {reminders}/{AWAITING_SCHEDULE.length}</span>}
          {order.priorityAt && <span className="twa-oc-prio" title="Поднят — выкупать первым"><RaiseIcon size={14} on /> первый</span>}
        {/* ★ Избранное видно в ленте (30.11.2026): до этого — только счётчик вкладки, и заказ терялся. */}
        {order.isFavorite && <span className="twa-oc-prio" style={{ color: "#ffd60a", background: "rgba(255,214,10,.14)" }} title="В избранном" aria-label="В избранном"><FavoriteIcon size={14} on /></span>}
        {/* ✋/🤖 Кто выкупает (30.11.2026): тихо, серым — не сигнал, а справка. */}
        {order.rbx?.label && (
          <span className="twa-oc-rbx" style={{ color: order.rbx.auto ? "#9db2ff" : C.textTertiary }}>{order.rbx.auto ? "🤖 " : "руками: "}{order.rbx.label}</span>
        )}
        {order.rebuyAt && READY_STATUSES.includes(order.status) && (
          <span className="twa-oc-prio" style={{ color: C.pink, background: `${C.pink}1f` }} title={order.rebuyReason ?? "Выкуплен, но не дошёл"}>🔁 перевыкуп</span>
        )}
        <BasketChips risk={order.risk} />
        <StateWordTwa order={order} />
          <em className="twa-os-buyer">{shortName}</em>
          {codeChip()}
        </span>
        {/* Паспорт (16.11.2026): ник крупно слева, сумма справа — нашли по коду
            и сразу видим, чей заказ и на сколько. */}
        {showWait ? (
          /* Паспорт с кольцом (01.12.2026, мокап «кольца везде»): кольцо слева от ника
             заменило отдельный блок с большим кольцом, дольки кольца — полосу шагов,
             ник копируется тапом — строки «Ник» в «Выкупе» больше нет. */
          <div className="twa-os-pass2">
            <button type="button" className="twa-press-sm" onClick={jumpFromRing}
              aria-label={waitSteps ? "Шаги пути — показать строку шага" : order.status === "COMPLETED" ? "Показать «Робуксы у клиента»" : "Показать следующий шаг"}
              style={{ background: "none", border: 0, padding: 0, borderRadius: "50%", cursor: "pointer", flexShrink: 0, color: "inherit" }}>
              <WaitRing split={wait} size={80} thick={8} steps={waitSteps} />
            </button>
            <div className="twa-os-pass2-r">
              <div className="twa-os-pass2-top">
                {nick ? (
                  <button type="button" className="twa-os-pass2-nick twa-press-sm" style={nickIsGuess ? { color: C.yellow } : undefined}
                    aria-label={`Скопировать ник ${nick}`} onClick={() => copyAnd(nick, "nick", `Ник ${nick} скопирован`)}>
                    {nick}<i aria-hidden="true">{copied === "nick" ? "✓" : "⧉"}</i>
                  </button>
                ) : <strong className="twa-os-pass2-nick is-dim">ник не указан</strong>}
                <b className="twa-os-pass2-sum"><span>Клиенту</span>{order.amount.toLocaleString("ru-RU")}<small>R$</small></b>
              </div>
              <WaitMoments split={wait} by={boughtBy} waitingText={waitText} />
            </div>
          </div>
        ) : (
          <>
            <span className="twa-os-passport">
              <strong style={nickIsGuess ? { color: C.yellow } : undefined}>{nick ?? "ник не указан"}</strong>
              <span className="twa-os-amount">
                <b>{displayAmount.toLocaleString("ru-RU")}<small>R$</small></b>
                {displayAmount !== order.amount && <span>клиенту {order.amount.toLocaleString("ru-RU")}</span>}
                {codeAge && <span>код введён {codeAge} назад</span>}
              </span>
            </span>
            {order.status !== "REJECTED" && order.status !== "COMPLETED" && <JourneyTrack journey={journey} labeled />}
          </>
        )}
      </div>

      <nav className="rb-panes" aria-label="Разделы заказа">
        {(["main","buyer","events"] as const).map((part,index) => <button key={part} type="button"
          aria-pressed={pane === part} onClick={() => {setPane(part); setSection(part === "events" ? "journey" : part === "buyer" ? "history" : "gamepass"); haptic.select();}}>
          {["Заказ","Покупатель","История"][index]}
        </button>)}
      </nav>
      <div className="twa-os-body">
      {pane === "main" && <OrderClock split={wait} lastAt={order.contact?.lastAt}/>}
      {/* Сигналы заказа (11.11.2026) — ПЕРЕД всеми полями: заморозка, пометки
          и решения по ним одним блоком, а не россыпью плашек. Действие —
          справа в строке сигнала, там же, где глаз читает причину. */}
      <NowCard
        order={order}
        onUnhold={() => { haptic.impact("light"); void onRunAction("unhold"); }}
        onAck={(flag) => { haptic.impact("light"); void onRunAction("ack-flag", flag); }}
      />

      {/* ✅ Всё в порядке — одна зелёная строка, без объяснений (16.11.2026,
          владелец: «достаточно галочки, если всё ок»). Проблему описывают
          NowCard и строка «Дальше» в блоке выкупа. */}
      {rbxBusy && (
        <div role="status" style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 46, padding: "0 14px", borderRadius: 14, background: `${C.blue}22`, color: "#9cc7ff", fontSize: 16, fontWeight: 650 }}>
          <span aria-hidden="true">🤖</span>RBXRUBY выкупает этот заказ — руками не покупать
        </div>
      )}
      {/* «Всё сходится» — одной плашкой в заголовке «Выкупа» (01.12.2026): отдельная
          зелёная строка повторяла её же. */}

      <div hidden={pane !== "main"} className="rb-pane">
        {/* 0. Выкуплен — первым: когда, кто, сколько, дошло ли до клиента. */}
        {order.status === "COMPLETED" && (
          <BuyoutBlock order={order} by={boughtBy} resendBusy={resendBusy} onResend={() => resendCompletedNotice()} compact={showWait} />
        )}

        {/* 🛒 Выкуп (редизайн 11.11.2026, мокап «Карточка заказа — редизайн»): всё,
            что нужно для покупки, — одним блоком строк вместо зелёной плашки
            ника и отдельной карточки пасса. Статус пасса — в шапке блока. */}
        {(() => {
          const passState = split.length > 0
            ? !nextPart ? { icon: "✓", text: "Все части отмечены", tone: "" }
              : live?.isForSale === false ? { icon: "⛔", text: "Пасс снят", tone: "is-stop" }
              : live?.priceMismatch ? { icon: "⚠", text: "Не та цена", tone: "is-warn" }
              : { icon: "🧩", text: `Часть ${nextPartIdx + 1} из ${split.length}`, tone: "" }
            : !passId
              ? { icon: "⏳", text: "ждём пасс", tone: "is-wait" }
              : live?.isForSale === false
                ? { icon: "⛔", text: "снят с продажи", tone: "is-stop" }
                : live?.priceMismatch
                  ? { icon: "⚠️", text: "не та цена", tone: "is-warn" }
                  : isDoneState || rbxBusy || order.heldAt
                    ? { icon: "", text: "Пасс", tone: "" }
                    : verified
                      ? { icon: "✓", text: "Цена подтверждена", tone: "is-ok" }
                      : { icon: "", text: checking ? "Проверяем цену…" : "Цена не проверена", tone: "is-warn" };
          const next = order.heldAt ? null : sharedNextStep(order as never, live, order.remindersSent ?? 0, { packDupIn });
          return (
            <div className="twa-blk" id={journey.next?.kind === "buyout" ? `next-${order.wbCode}` : undefined}>
              <div className="twa-blk-h">
                <span aria-hidden="true">🛒</span><h4>Выкуп</h4>
                <em className={`twa-blk-pill ${passState.tone}`}>{passState.icon} {passState.text}</em>
              </div>
              {packDupIn && <div className="twa-blk-next" style={{ color: C.yellow }}>Тот же пасс в {packDupIn} · нужен другой аккаунт</div>}
              {checkPrice && !checking && !rbxBusy && !live?.priceMismatch && live?.isForSale !== false && !live?.livePrice && (
                <button type="button" className="twa-blk-row twa-press-sm" onClick={retry}>Проверить цену ещё раз</button>
              )}
              {/* Ник — крупно в паспорте с кольцом и копируется там же (01.12.2026). */}
              {!showWait && (nick ? (
                <button type="button" className={`twa-blk-row twa-press-sm${nickIsGuess ? " is-guess" : ""}`}
                  onClick={() => copyAnd(nick, "nick", `Ник ${nick} скопирован`)}>
                  <span className="twa-blk-l">🎮 {nickIsGuess ? "Ник?" : "Ник"}</span>
                  <span className="twa-blk-v">{nick}</span>
                  <i aria-hidden="true">{copied === "nick" ? "✓" : "⧉"}</i>
                </button>
              ) : (
                <div className="twa-blk-row"><span className="twa-blk-l">🎮 Ник</span><span className="twa-blk-v is-dim">не указан</span></div>
              ))}
              {split.length > 0 ? (
                <div className="twa-blk-inset">
                  <SplitPartsBlock parts={split} orderAmount={order.amount} orderId={order.id} token={token} onChanged={onMoved} />
                </div>
              ) : passId ? (
                /* Пасс и цена — одной строкой (01.12.2026): слева ID копируется,
                   справа цена открывает пасс в Roblox. Статус цены — в плашке блока. */
                <div className="twa-blk-row twa-blk-pair">
                  <button type="button" className="twa-blk-pair-id twa-press-sm" aria-label="Скопировать ID пасса"
                    onClick={() => void copyPassAndVerify(passId, "ID пасса")}>
                    <span aria-hidden="true">🎫</span>
                    <span className="twa-blk-v is-mono">{passId}</span>
                    <i aria-hidden="true">{copied === "pass" ? "✓" : "⧉"}</i>
                  </button>
                  <a className="twa-blk-pair-price" href={`https://www.roblox.com/game-pass/${passId}`} target="_blank" rel="noreferrer"
                    aria-label={live?.isForSale === false ? "Снят с продажи — открыть пасс" : live?.priceMismatch ? "Не та цена — открыть пасс" : "Открыть пасс в Roblox"}>
                    <span className={`twa-blk-v ${passState.tone}`}>
                      {live?.livePrice != null ? `${live.livePrice.toLocaleString("ru-RU")} R$` : `≈ ${expectedGamepassPrice(order.amount).toLocaleString("ru-RU")} R$`}
                    </span>
                    <i aria-hidden="true">↗</i>
                  </a>
                </div>
              ) : order.gamepassUrl ? (
                <a className="twa-blk-row" href={order.gamepassUrl} target="_blank" rel="noreferrer">
                  <span className="twa-blk-l">🔗 Ссылка</span>
                  <span className="twa-blk-v">{order.gamepassUrl.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}</span>
                  <i aria-hidden="true">↗</i>
                </a>
              ) : null}
              {/* «Дальше» — только когда есть что сказать сверх статуса блока. */}
              {next && next.tone !== "green" && (
                <div className={`twa-blk-next${next.tone === "muted" ? " is-quiet" : ""}`} style={next.tone === "muted" ? undefined : { color: TONE[next.tone] }}>
                  👉 {next.text}
                </div>
              )}
            </div>
          );
        })()}

      {/* 📣 Покупатель пишет в поддержку — только тогда блок и «Ответ клиенту».
          Молчит — карточка пустая, только выкуп. */}
      {order.contact && order.status !== "REJECTED" && (
        <ContactBlockTwa
          contact={order.contact}
          onReply={() => {
            copyText(replyForOrder(order));
            haptic.impact("light");
            const canOpen = (order.contact!.lastChannel === "TG" && order.user.tgId) || (order.contact!.lastChannel === "VK" && order.user.vkId);
            toast(canOpen ? "Ответ скопирован — вставь в чат" : "Ответ скопирован", "success");
            if (canOpen) openContact(order.user);
          }}
        />
      )}

        {/* 🧾 У клиента сейчас: код, ник, игра, пасс, ключ, связь — коротко, точки
            цвета долек кольца; «подробнее ›» — откуда и когда, история ключа
            (13.12.2026; 14.12 — карточка с кольцами). Выкуплен — вместо него
            «Робуксы у клиента»: дни в Pending, ответ клиента, отзыв. */}
        {order.status === "COMPLETED" ? (
          <div id={`robux-${order.wbCode}`}>
            <RobuxPanel order={order as unknown as BuyoutOrderInput}
              contact={[order.user?.tgId ? "Telegram" : null, order.user?.vkId ? "ВК" : null].filter(Boolean).join(" · ") || null} />
          </div>
        ) : order.status !== "REJECTED" && (
          <BuyerSnapshotPanel key={order.id + order.updatedAt} code={order.wbCode} token={token} steps={stepStates} />
        )}

        {/* 🧭 Путь покупателя: чего ждём, касания, «Следующий шаг». Между
            пассом и заметками (макет «Карточка заказа v2», 28.10.2026). */}
        {/* Путь со «Следующим шагом» нужен, пока ждём покупателя. Готов к выкупу
            или выкуплен — шаги видны полосой в шапке, текст лишний. */}
        {/* 14.12.2026: готов к выкупу — «Выкупить пасс …» с кольцом «сколько ждёт нас»;
            «чего ждём» уже под кольцом в шапке, здесь не повторяется. */}
        {!isDoneState && !rbxBusy && journey.next?.kind !== "buyout" && journey.next && (
          <div id={`next-${order.wbCode}`}>
            <JourneyBlock
              compact
              hideNow={showWait}
              journey={journey}
              timer={nextTimer}
              nextNote={rbxNote}
              onHistory={() => setHistoryOpen(true)}
              onNext={runJourneyNext}
              onOther={canInstruct ? () => { setInstrKind(undefined); setInstrOpen(true); } : undefined}
            />
          </div>
        )}

        {/* 🤖 RBXRUBY: хроника и ручные кнопки (28.11.2026). */}
        {order.status !== "REJECTED" && order.status !== "AWAITING_GAMEPASS" && (
          <RbxrubyOrderSection token={token} orderId={order.id} orderStatus={order.status} rebuy={!!order.rebuyAt} onChanged={onMoved} onState={setRbxLive} />
        )}

      </div>
      <div hidden={pane !== "events"} className="rb-pane">
        {/* 3. Лента заказа (11.11.2026): заметки, заморозки, заявки и правки
            одной хроникой. Сырой текст заметки — по «Править текстом». */}
        <div data-form="journey" />
        {/* 🕓 Хронология (16.11.2026): путь покупателя и лента заказа одной
            лентой, свежее сверху; заметку пишут прямо здесь. */}
        <div className="twa-blk">
          <div className="twa-blk-h">
            <span aria-hidden="true">🕓</span><h4>Хронология</h4>
            <button type="button" className="twa-blk-link twa-press-sm" onClick={() => { haptic.select(); setHistoryOpen(true); }}>Вся история ›</button>
          </div>
          <div className="twa-blk-pad">
            <OrderFeedTwa order={order} journey={journey.history} onAdd={(text) => onRunAction("add-note", text)} onSaveRaw={onSaveNote} />
          </div>
        </div>

        <AuditTrail order={order} token={token} />
      </div>
        {/* Вход в полную шторку: потянуть вверх или сразу в раздел. */}
        {!sheetExpanded && (
          <div className="twa-os-more">
            <div>
              {SHEET_SECTIONS.map(sec => (
                <button key={sec.id} type="button" className="twa-os-chip twa-press-sm" onClick={() => jumpTo(sec.id)}>{sec.label}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ↩ Заявка на возврат WB — решить прямо отсюда (27.11.2026). */}
      <WbClaimPanel code={order.wbCode} token={token} flags={order.flags} onChanged={onMoved} delivered={order.status === "COMPLETED"} />
      {/* 🔎 Пруф отзыва — почему заморожен и что ответить «я не оставлял» (01.12.2026). */}
      {order.heldAt && <ReviewProofPanel code={order.wbCode} token={token} />}
      <div hidden={pane !== "main"} className="rb-pane">
      {/* 🔑 Ключ: чей, права, где прислан, что создано, попытки (13.12.2026). */}
      <OrderKeyPanel code={order.wbCode} token={token} />

      {/* ── Разделы полной шторки ─────────────────────────────────────────── */}
      <section data-form="gamepass" className="twa-os-sec">
        <h3><span aria-hidden="true">🧩</span> Состав заказа</h3>
      {/* ── 🎮 Геймпасс заказа: одно меню на четыре инструмента ──────────────
          Было четыре отдельных блока со своими кнопками и своими словами —
          «Вставить ссылку», «Ещё пассы ника», «Разбить», а ключ вообще только
          в меню «···». Теперь список один (`@/lib/gamepass-tools`, тот же, что
          на сайте), а раскрывается ровно тот инструмент, который выбрали. */}
      <OrderComposition
        order={order}
        token={token}
        activeTool={tool}
        onTool={id => {
          if (id === "split") { setTool(null); setSplitOpen(true); return; }
          setTool(prev => (prev === id ? null : id));
        }}
        onChanged={onMoved}
      />
      {tools.length > 0 && tool && tool !== "ask" && (
        <div style={{ padding: "0 14px 10px", display: "grid", gap: 8 }}>
          {tool === "link" && (
            <AttachGamepassForm
              order={order}
              token={token}
              onDone={() => { setTool(null); onMoved(); }}
              onClose={() => setTool(null)}
            />
          )}
          {tool === "key" && (
            <KeyCreateForm
              order={order}
              token={token}
              onDone={() => { setTool(null); onMoved(); }}
              onClose={() => setTool(null)}
            />
          )}
          {tool === "nick" && (
            <NickGamepasses
              orderId={order.id}
              wbCode={order.wbCode}
              orderAmount={order.amount}
              currentId={parseGamepassRef(order.gamepassUrl)}
              parts={split}
              splittable={isSplittable}
              token={token}
              autoOpen
              onChanged={onMoved}
              onSplitWith={gamepassId => { setTool(null); setSplitSeed(gamepassId); setSplitOpen(true); }}
            />
          )}
        </div>
      )}


      {/* 👁 GP-watch: вероятный ник есть, подтверждённого нет — найти ГП и оповестить */}
      {showGpWatch && (
        <div style={{ padding: "0 14px 10px", display: "flex", flexDirection: "column", gap: 8 }}>
          {gpwPassId && (
            <div style={{
              padding: "8px 10px", background: `${C.green}14`, borderRadius: 8,
              fontSize: 14, color: C.green, display: "flex", alignItems: "center", gap: 6,
              flexWrap: "wrap",
            }}>
              <span style={{ fontWeight: 600 }}>👁 ГП найден по нику — клиент оповещён, ждём ✅</span>
              {gpwPassId.split("+").map(passId => (
                <a
                  key={passId}
                  href={`https://www.roblox.com/game-pass/${passId}`}
                  target="_blank" rel="noreferrer"
                  onClick={e => e.stopPropagation()}
                  style={{ color: C.blue, fontSize: 14 }}
                >
                  game-pass/{passId}
                </a>
              ))}
            </div>
          )}
          <button className="twa-press-sm" disabled={gpwLoading}
            onClick={e => { e.stopPropagation(); gpwNotify(); }}
            style={{
              width: "100%", padding: "10px", borderRadius: 10,
              border: `1px solid ${gpwPassId ? C.textTertiary + "44" : C.yellow + "55"}`,
              background: "transparent", color: gpwPassId ? C.textSecondary : C.yellow,
              fontSize: 14, fontWeight: 600, cursor: "pointer", opacity: gpwLoading ? 0.5 : 1,
            }}>
            {gpwLoading ? "Ищу пасс на Roblox…" : gpwPassId ? "📣 Оповестить клиента ещё раз" : "🔎 Найти пасс по нику и оповестить"}
          </button>
        </div>
      )}

      {/* ❌ П3: клиент отверг GP-watch-ник — вероятного ника больше нет, дожать вручную */}
      {order.gpWatchDeclinedAt && order.status === "AWAITING_GAMEPASS" && !order.robloxUsername && (
        <div style={{
          margin: "0 14px 10px", padding: "8px 10px",
          background: `${C.red}14`, borderRadius: 8,
          fontSize: 14, color: C.red,
          display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
        }}>
          <span style={{ fontWeight: 600 }}>❌ Клиент сказал: не его ник</span>
          <span style={{ fontSize: 14, color: C.textTertiary }}>
            {new Date(order.gpWatchDeclinedAt).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}
            {" · "}ждём правильный ник — дожать вручную
          </span>
        </div>
      )}

        {/* Повтор с закрытым заказом — справка, а не флаг: выкуп идёт с разных
            аккаунтов, и другой аккаунт тот же пасс купит. */}
        {live?.reusedIn && !packDupIn && (
          <p className="twa-os-ref">♻ Этот пасс раньше выкупали в {live.reusedIn} — для справки</p>
        )}
      </section>

      {/* Заказ: признаки поверх статуса (заморозка, избранное, очередь) и всё,
          что делается с самим заказом. */}
      <section data-form="order" className="twa-os-sec">
        <h3><span aria-hidden="true">📍</span> Где заказ</h3>
        <OrderPlaceBlock order={order} token={token} onChanged={onMoved} />
        <div className="twa-os-group">
          {order.heldAt ? (
            <button type="button" className="twa-os-row twa-press-sm" onClick={() => { haptic.impact("light"); void onRunAction("unhold"); }}>
              <span className="twa-os-ic" style={{ background: `${ICE}24` }}>❄️</span>
              <span className="twa-os-tx"><b>Заморожен</b><small>{order.heldReason ?? "не выкупать"}</small></span>
              <span className="twa-os-tog is-on" aria-hidden="true" />
            </button>
          ) : !["COMPLETED", "REJECTED"].includes(order.status) && (
            <button type="button" className="twa-os-row twa-press-sm" onClick={() => { haptic.impact("light"); setHoldOpen(true); setScrollTo("hold"); }}>
              <span className="twa-os-ic" style={{ background: `${ICE}24` }}>❄️</span>
              <span className="twa-os-tx"><b>Заморозить</b></span>
              <span className="twa-os-tog" aria-hidden="true" />
            </button>
          )}
          <button type="button" className="twa-os-row twa-press-sm" aria-pressed={!!order.isFavorite} onClick={() => { haptic.impact("light"); onToggleFavorite(); }}>
            <span className="twa-os-ic" style={{ background: `${C.yellow}24`, color: C.yellow }}><FavoriteIcon size={18} on={!!order.isFavorite} /></span>
            <span className="twa-os-tx"><b>В избранное</b></span>
            <span className={`twa-os-tog${order.isFavorite ? " is-on" : ""}`} aria-hidden="true" />
          </button>
          {canPrioritize && (
            <button type="button" className="twa-os-row twa-press-sm" aria-pressed={!!order.priorityAt} onClick={() => { haptic.impact("light"); onTogglePriority?.(); }}>
              <span className="twa-os-ic" style={{ background: "rgba(190,242,100,.16)", color: "#bef264" }}><RaiseIcon size={18} on={!!order.priorityAt} /></span>
              <span className="twa-os-tx"><b>Поднять — выкупать первым</b></span>
              <span className={`twa-os-tog${order.priorityAt ? " is-on" : ""}`} aria-hidden="true" />
            </button>
          )}
        </div>
        {/* Действия с заказом — строками одной группы (редизайн 11.11.2026), а не
            четырьмя контурными кнопками разного цвета. Опасное — отдельно, ниже. */}
        {(() => {
          const canEditNow = isEditable && !editOpen;
          const canMoveNow = showMoveBtn && !moveOpen;
          if (!canEditNow && !canMoveNow) return null;
          const actRow = (icon: string, title: string, sub: string | null, onTap: () => void) => (
            <button type="button" className="twa-os-row twa-press-sm" onClick={e => { e.stopPropagation(); haptic.select(); onTap(); }}>
              <span className="twa-os-ic">{icon}</span>
              <span className="twa-os-tx"><b>{title}</b>{sub && <small>{sub}</small>}</span>
              <span className="twa-os-chev" aria-hidden="true">›</span>
            </button>
          );
          return (
            <div className="twa-os-group">
              {canEditNow && actRow(ORDER_ACTIONS.edit.icon, ORDER_ACTIONS.edit.label, "все поля и источник", () => setEditOpen(true))}
              {canMoveNow && actRow(ORDER_ACTIONS.move.icon, ORDER_ACTIONS.move.label, "Готово, Прямой, Избранное", () => setMoveOpen(true))}
            </div>
          );
        })()}
        {canRefund && !refundOpen && (
          <div className="twa-os-group">
            <button type="button" className="twa-os-row is-danger twa-press-sm" onClick={e => { e.stopPropagation(); setRefundOpen(true); }}>
              <span className="twa-os-ic">↩️</span>
              <span className="twa-os-tx"><b>Оформить возврат</b><small>деньги клиенту через T-Bank</small></span>
            </button>
          </div>
        )}
      {holdOpen && (
        <div data-form="hold">
        <HoldModal
          order={order}
          onHold={(reason) => onRunAction("hold", reason)}
          onClose={() => setHoldOpen(false)}
        />
        </div>
      )}
      {rebuyOpen && (
        <div data-form="rebuy">
        <RebuyModal
          order={order}
          onRebuy={(reason) => onRunAction("rebuy", reason)}
          onClose={() => setRebuyOpen(false)}
        />
        </div>
      )}

      {/* Rejection reason for ALL tab */}
      {(currentTab === "ALL" || currentTab === "REJECTED") && order.status === "REJECTED" && order.rejectionReason && (
        <div style={{
          margin: "0 14px 10px", padding: "6px 10px",
          background: `${C.red}14`, borderRadius: 8,
          fontSize: 14, color: C.red,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          {order.rejectionReason}
        </div>
      )}

      {/* Ошибка тоже должна быть рабочей папкой: вернуть — быстрым действием,
          переместить в любой другой раздел — через эту форму с аудитом. */}

      {rejectOpen && (
        <div data-form="reject">
        <RejectModal
          order={order}
          onReject={(reason) => onRunAction("reject", reason)}
          onClose={() => setRejectOpen(false)}
        />
        </div>
      )}

      {moveOpen && (
        <div data-form="move">
        <MoveToModal
          order={order}
          token={token}
          currentTab={viewTab}
          onDone={() => { setMoveOpen(false); onMoved(); }}
          onClose={() => setMoveOpen(false)}
        />
        </div>
      )}

      {/* Edit order button — правка номинала/ника/ГП за клиента */}

      {/* Тот же лист заказа, что и при создании, только с целью «правлю этот».
          Две формы с одинаковыми полями разошлись бы снова: в правке не было
          ни поиска пассов, ни живой проверки цены, хотя в создании они есть. */}
      {editOpen && (
        <OrderSheet
          token={token}
          initialTarget={orderToTarget(order)}
          onDone={() => { setEditOpen(false); onSettingsConsumed?.(); onMoved(); }}
          onClose={() => {setEditOpen(false); onSettingsConsumed?.();}}
        />
      )}


      {splitOpen && (
        <div data-form="split">
        <SplitModal
          order={order}
          token={token}
          preselect={splitSeed}
          onDone={() => { setSplitOpen(false); setSplitSeed(null); onMoved(); }}
          onClose={() => { setSplitOpen(false); setSplitSeed(null); }}
        />
        </div>
      )}

      {refundOpen && <div data-form="refund"><RefundModal order={order} token={token} onDone={() => { setRefundOpen(false); onMoved(); }} onClose={() => setRefundOpen(false)} /></div>}

      {/* Rebind button */}

      {rebindOpen && (
        <div data-form="rebind">
        <RebindModal
          order={order}
          token={token}
          onDone={() => { setRebindOpen(false); onMoved(); }}
          onClose={() => setRebindOpen(false)}
        />
        </div>
      )}

      {/* Action panel */}
      <ActionPanel
        order={order}
        showComplete={primary?.action !== "complete"}
        currentTab={viewTab}
        token={token}
        onRunAction={onRunAction}
        onPurchaseDone={onPurchaseDone}
      />
      </section>

      </div>
      <div hidden={pane !== "buyer"} className="rb-pane">
      {/* ★ Отзыв покупателя и досье (30.10.2026): рядом с заморозкой — «почему
          заморожен» и «что написал человек» читаются вместе. */}
      {order.risk?.review && <ReviewPlaque review={order.risk.review} />}
      {order.risk?.buyerName && (
        <BuyerLine risk={order.risk} onOpen={(name) => window.dispatchEvent(new CustomEvent("twa:open-buyer", { detail: name }))} />
      )}


      {/* История: полноценная карточка покупателя и все его заказы. */}
      <section data-form="history" className="twa-os-sec">
        <h3><span aria-hidden="true">👤</span> Покупатель</h3>
        {(canInstruct || canOrderAction(order, "rebind")) && (
          <div className="twa-os-group">
            {canInstruct && (
              <button type="button" className="twa-os-row twa-press-sm" aria-expanded={tool === "ask"}
                onClick={e => { e.stopPropagation(); haptic.select(); setTool(prev => (prev === "ask" ? null : "ask")); }}>
                <span className="twa-os-ic">📨</span>
                <span className="twa-os-tx"><b>Инструкция</b></span>
                <span className="twa-os-chev" aria-hidden="true">›</span>
              </button>
            )}
            {canOrderAction(order, "rebind") && !rebindOpen && (
              <button type="button" className="twa-os-row twa-press-sm"
                onClick={e => { e.stopPropagation(); haptic.select(); setPane("main"); setRebindOpen(true); setScrollTo("rebind"); }}>
                <span className="twa-os-ic">{ORDER_ACTIONS.rebind.icon}</span>
                <span className="twa-os-tx"><b>{ORDER_ACTIONS.rebind.label}</b></span>
                <span className="twa-os-chev" aria-hidden="true">›</span>
              </button>
            )}
          </div>
        )}
        {tool === "ask" && (
          <div style={{ padding: "0 14px 10px" }}>
            <AskBuyerForm key={order.id} order={order} token={token} onClose={() => setTool(null)} />
          </div>
        )}
      {/* 🚫 VK-клиент недостижим для сообщества (VK 901) — писать только с личного акка */}
      {order.vkUnreachable === true && order.user.vkId && (
        <div style={{
          margin: "0 14px 10px", padding: "8px 10px",
          background: `${C.red}14`, borderRadius: 8,
          fontSize: 14, color: C.red,
          display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
        }}>
          <span style={{ fontWeight: 600 }}>🚫 Бот не может написать (VK)</span>
          {/* У DBS есть рабочий канал: чат WB, которым человеку пришла ссылка
              на гейт. «Выкуплено» уходит туда автоматически — говорим это
              здесь, чтобы красная плашка не читалась как тупик. */}
          {order.orderSource === "WB_DBS" && (
            <span style={{ color: C.textSecondary, fontSize: 14 }}>
              — о выкупе скажем в чат WB
            </span>
          )}
          <a
            href={`https://vk.com/id${order.user.vkId}`}
            target="_blank" rel="noreferrer"
            onClick={e => e.stopPropagation()}
            style={{ color: C.blue, fontSize: 14, fontWeight: 600 }}
          >
            профиль VK — писать с личного
          </a>
        </div>
      )}

        <BuyerHistory onRepeat={setRepeatBuyer}
          order={order}
          token={token}
          active={expanded && (sheetExpanded || pane === "buyer")}
          platform={platform}
          shortName={shortName}
          onContact={() => { haptic.impact("light"); openContact(order.user); }}
        />
      </section>
      </div>
    </BottomSheet>

    {repeatBuyer && <OrderSheet token={token} initialClient={repeatBuyer}
      mode={order.isDirectOrder ? "direct" : "manual"} initialNick={order.robloxUsername ?? undefined}
      initialAmount={order.isDirectOrder ? undefined : order.amount}
      onClose={()=>setRepeatBuyer(null)} onDone={()=>{setRepeatBuyer(null);setExpanded(false);onMoved();}}/>}

    {/* 🧭 «Вся история» пути покупателя — тоже поверх карточки. */}
    {historyOpen && (
      <JourneyHistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        order={journeyOrder}
        live={live}
        token={token}
        initialEvents={order.journeyEvents ?? []}
        title={`Путь · ${order.wbCode}`}
      />
    )}

    {/* 📨 Шторка инструкции. `twa-form-sheet` держит её над карточкой-
        просмотром: из закреплённого низа она открывается поверх неё. */}
    <BottomSheet
      open={instrOpen}
      onClose={() => setInstrOpen(false)}
      ariaLabel="Инструкция покупателю"
      className="twa-form-sheet"
    >
      <div style={{ padding: "4px 16px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 18, fontWeight: 700 }}>📨 Инструкция покупателю</div>
        {instrOpen && <AskBuyerForm key={`${order.id}-${instrKind ?? ""}`} order={order} token={token} bare initialKind={instrKind} onClose={() => setInstrOpen(false)} />}
      </div>
    </BottomSheet>
    </>
  );
}

/* ───────────── Search ───────────── */
/* Недавние поиски (28.10.2026): с несколькими заказами работают параллельно и
   каждый раз заново копировали код. Пока поле в фокусе и пустое, под ним —
   последние запросы; тап повторяет поиск. Только localStorage этого устройства. */
function SearchBar({ value, onChange, inputRef, recent = [], onClearRecent }: {
  value: string;
  onChange: (v: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  recent?: string[];
  onClearRecent?: () => void;
}) {
  const [local, setLocal] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => { setLocal(value); }, [value]);
  useEffect(() => {
    const t = setTimeout(() => { if (local !== value) onChange(local); }, 250);
    return () => clearTimeout(t);
  }, [local]); // eslint-disable-line react-hooks/exhaustive-deps

  const showRecent = focused && !local && recent.length > 0;
  return (
    <>
    <div style={{
      display: "flex", alignItems: "center", gap: 8,
      background: "rgba(118,118,128,0.24)",
      borderRadius: 12, padding: "10px 14px",
    }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
           stroke={C.textSecondary} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
           style={{ flexShrink: 0 }}>
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      <input
        ref={inputRef}
        value={local}
        onChange={e => setLocal(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // «Найти» на клавиатуре: искать сразу, без паузы набора, и убрать клавиатуру.
        onKeyDown={e => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (local !== value) onChange(local);
          e.currentTarget.blur();
        }}
        enterKeyHint="search"
        placeholder="Ник, @username, WB-код, ссылка, ID"
        style={{
          background: "transparent", border: "none", outline: "none",
          color: C.textPrimary, fontSize: 16, flex: 1, minWidth: 0,
          padding: 0, fontFamily: "inherit",
        }}
      />
      {local && (
        <button
          className="twa-press-sm"
          onClick={() => { haptic.impact("light"); setLocal(""); onChange(""); }}
          style={{
            background: "rgba(255,255,255,0.18)", border: "none",
            width: 22, height: 22, borderRadius: 11,
            color: C.bg, fontSize: 14, fontWeight: 700,
            cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
            flexShrink: 0, lineHeight: 1,
          }}
        >
          ✕
        </button>
      )}
    </div>
    {showRecent && (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", padding: "8px 2px 0" }}>
        <span style={{ fontSize: 13, color: C.textTertiary, marginRight: 2 }}>Недавние</span>
        {recent.map(item => (
          <button
            key={item}
            type="button"
            className="twa-press-sm"
            // pointerdown, а не click: иначе blur поля прячет список раньше тапа.
            onPointerDown={e => {
              e.preventDefault(); haptic.select(); setLocal(item); onChange(item);
              // Запрос выбран — клавиатура больше не нужна, нужны результаты.
              (document.activeElement as HTMLElement | null)?.blur();
            }}
            style={{
              border: "none", borderRadius: 999, padding: "7px 11px", maxWidth: "100%",
              background: "rgba(255,255,255,0.09)", color: C.textPrimary,
              fontSize: 14, fontFamily: MONO, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            }}
          >
            {item}
          </button>
        ))}
        {onClearRecent && (
          <button type="button" onPointerDown={e => { e.preventDefault(); onClearRecent(); }}
            style={{ border: "none", background: "transparent", color: C.textTertiary, fontSize: 13, padding: "7px 4px", fontFamily: "inherit" }}>
            очистить
          </button>
        )}
      </div>
    )}
    </>
  );
}

/* ───────────── Counts helpers ───────────── */
function shiftCounts(counts: Record<string, number>, fromTab: string, toTab: string): Record<string, number> {
  const next = { ...counts };
  // ALL is the immutable union of every non-test order. Moving a card between
  // virtual folders must not change that total; only the source/target chips
  // change.
  if (fromTab !== "ALL" && fromTab in next) next[fromTab] = Math.max(0, (next[fromTab] ?? 0) - 1);
  if (toTab !== "ALL" && toTab in next) next[toTab] = (next[toTab] ?? 0) + 1;
  return next;
}

function shiftSums(sums: Record<string, number>, fromTab: string, toTab: string, amount: number): Record<string, number> {
  const next = { ...sums };
  if (fromTab in next) next[fromTab] = Math.max(0, (next[fromTab] ?? 0) - amount);
  if (toTab in next) next[toTab] = (next[toTab] ?? 0) + amount;
  return next;
}

function orderToTab(order: Order): FilterTab {
  const cutoff = Date.now() - 40 * 3600_000;
  const created = new Date(order.createdAt).getTime();
  // ❄️ Замороженный ушёл из всех рабочих вкладок — счётчики двигаются отсюда.
  if (order.heldAt) return "HELD";
  if (order.status === "COMPLETED") return "DONE";
  if (order.status === "REJECTED") return "REJECTED";
  if (order.status === "ERROR") return "ERROR";
  if (order.status === "AWAITING_GAMEPASS") return created > cutoff ? "NEW" : "AWAITING_LINK";
  // Оплаченный прямой заказ живёт в общей очереди «К выкупу» (выкуп ручной, без аккаунтов);
  // вкладка «Прямой» остаётся срезом по источнику и держит счётчик неоплаченных.
  if (isUnpaidDirect(order) && ["PENDING", "IN_PROGRESS", "AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(order.status)) return "DIRECT";
  if (["PENDING", "IN_PROGRESS"].includes(order.status)) return "BUYOUT";
  return "ALL";
}

function isWorkOrder(order: Order): boolean {
  const cutoff = Date.now() - 40 * 3600_000;
  if (order.status === "ERROR") return true;
  if (["PENDING", "IN_PROGRESS"].includes(order.status) && !isUnpaidDirect(order)) return true;
  return order.status === "AWAITING_GAMEPASS" && new Date(order.createdAt).getTime() <= cutoff;
}

/* ───────────── Search S1: ProfileCard — user info above their orders ───────────── */
function SearchProfileCard({ user, orders }: {
  user: Order["user"];
  orders: Order[];
}) {
  const platform = user.tgId ? "tg" : user.vkId ? "vk" : "—";
  const shortName = userShortName(user);
  const totalR = orders.reduce((s, o) => s + o.amount, 0);
  const oldest = orders.reduce((min, o) => {
    const t = new Date(o.createdAt).getTime();
    return t < min ? t : min;
  }, Date.now());

  /* Тот же вид, что у карточки покупателя в шторке (раздел «История»): поиск
     по нику или @ показывает человека одинаково на обоих путях. */
  const done = orders.filter(o => o.status === "COMPLETED");
  const initials = shortName.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?";
  return (
    <div className="twa-bh" style={{ padding: 0 }}>
      <div className="twa-bh-head">
        <span className={`twa-bh-avatar is-${platform}`}>{initials}</span>
        <span className="twa-bh-who">
          <b>{shortName}</b>
          <small>{platform === "tg" ? "Telegram" : platform === "vk" ? "VK" : "без канала"}{user.username ? ` · @${user.username}` : ""} · клиент с {new Date(oldest).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}</small>
        </span>
        {platform !== "—" && (
          <button type="button" className="twa-bh-write twa-press-sm" onClick={() => { haptic.impact("light"); openContact(user); }}>Написать</button>
        )}
      </div>
      <div className="twa-bh-stats" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <span><b>{orders.length}</b><small>найдено</small></span>
        <span><b style={{ color: C.green }}>{done.length}</b><small>выкуплено</small></span>
        <span><b>{totalR.toLocaleString("ru-RU")}</b><small>R$ всего</small></span>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   Main screen
   ───────────────────────────────────────────────────────────────────────── */
export default function OrdersScreen({
  token, onActionDone, initialEditId, initialQuery, initialTab, initialCreate, initialExport, initialFocusSearch, onInitialQueryConsumed, onOpenDelivery,
}: {
  /** «＋» → «ID очереди»: открыть выгрузку сразу. */
  initialExport?: boolean;
  /** 🔍 в шапке: открыть с курсором в поиске. */
  initialFocusSearch?: boolean;
  token: string;
  onActionDone?: () => void;
  initialEditId?: string;
  initialQuery?: string;
  /** Найденный заказ DBS открывается на своём экране — с тем же запросом. */
  onOpenDelivery?: (query: string) => void;
  /** Ф2: открыть сразу на вкладке (виджет «Ошибки» дашборда «Свои» → ERROR). */
  initialTab?: string;
  /** «Новый заказ» с главной: открыть форму создания сразу, а не вкладку NEW. */
  initialCreate?: "manual" | "direct" | null;
  onInitialQueryConsumed?: () => void;
}) {
  // Экран открывается на «Выкупить»: это очередь, ради которой сюда заходят.
  // Прежний дефолт «В работе» был мешком из трёх разных работ и первым делом
  // требовал выбрать, чем заняться, — сегмента, который это позволял, больше нет.
  const [filter, setFilter] = useState<FilterTab>(initialQuery || initialTab === "SIGNALS" ? (initialQuery ? "ALL" : "BUYOUT") : (initialTab as FilterTab) || "BUYOUT");
  /* ⚠ «Разобрать» (19.11.2026): бывший раздел «Риски», карточка = заказ.
     Не FilterTab — данные из ленты RiskEvent, а не из очереди заказов. */
  const [signalsOn, setSignalsOn] = useState(!initialQuery && initialTab === "SIGNALS");
  const [signalsCount, setSignalsCount] = useState<number | null>(null);
  // «Разобрать» из меню «Ещё», когда «Заказы» уже открыты (экран не монтируется заново).
  useEffect(() => {
    if (initialTab === "SIGNALS" && !initialQuery) { setSignalsOn(true); onInitialQueryConsumed?.(); }
  }, [initialTab, initialQuery, onInitialQueryConsumed]);
  useEffect(() => {
    let alive = true;
    fetch("/api/twa/risks?count=1", { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (alive && d && typeof d.orders === "number") setSignalsCount(d.orders); })
      .catch(() => {});
    return () => { alive = false; };
  }, [token]);
  const [query, setQuery] = useState(initialQuery ?? "");
  const [fullList, setFullList] = useState(false);
  const [initialCode] = useState(initialQuery?.trim().toUpperCase());
  const [editTarget, setEditTarget] = useState(initialEditId);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  useEffect(() => { setRecentSearches(loadRecentSearches("twa")); }, []);
  // Вкладка «Все»: по умолчанию хронологическая лента (новые сверху),
  // подборка «Требуют внимания» — по кнопке «⚠ Внимание (N)» (решение 2026-07-06).
  const [allView, setAllView] = useState<"attention" | "list">("list");
  // П4: модалка «➕ Создать заказ» (ручной заказ целиком из TWA).
  const [exportOpen, setExportOpen] = useState(!!initialExport);
  const [createOpen, setCreateOpen] = useState(!!initialCreate);
  const [createMode, setCreateMode] = useState<"manual" | "direct">(initialCreate === "direct" ? "direct" : "manual");
  // Предзаполнение формы создания из найденного геймпасса: «нашёл пасс ника —
  // сразу завёл на него заказ», без переписывания ссылки руками.
  const [createPrefill, setCreatePrefill] = useState<{ url?: string; nick?: string; amount?: number } | null>(null);
  // Живой поиск по Roblox и по заказам DBS. Раньше это жило на главной в
  // отдельной шторке-досье, где с результатом нельзя было ничего сделать;
  // теперь оно приходит в ту же ленту, где у заказа есть все кнопки.
  const [live, setLive] = useState<LiveSearch | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Сужение ленты по строке шапки среза: полоса источника, корзина возраста,
  // причина-препятствие, номинал. Живёт до смены среза — иначе тап по «DBS 4»
  // тихо переезжал бы в следующий срез и там показывал пустую ленту.
  const [narrow, setNarrow] = useState<OrderNarrow>({});
  // Шапка среза свёрнута? Помним по срезу: в «Выкупить» её открывают каждый
  // раз, в «Историю» заходят за лентой.
  /* Сводка среза на телефоне по умолчанию свёрнута в строку (20.10.2026):
     развёрнутая она занимала весь экран 430×932, и первый заказ начинался у
     нижней панели. Сводка нужна раз в смену, карточки — каждые полминуты.
     Раскрытые срезы запоминаются на устройстве. */
  const [tillOpen, setTillOpen] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem("twa_till_open") ?? "{}") ?? {}; } catch { return {}; }
  });
  const toggleTill = useCallback((key: string) => {
    setTillOpen(prev => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem("twa_till_open", JSON.stringify(next)); } catch { /* приватный режим */ }
      return next;
    });
  }, []);
  const [tillAt, setTillAt] = useState<number | null>(null);
  useEffect(() => {
    if (initialQuery || initialTab || initialCreate) onInitialQueryConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [data, setData] = useState<OrdersData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  /* Лента прокручивается вместе с поиском и срезами. Ушли с верха — сжимаем
     шапку экрана (событие слушает TwaApp) и показываем «Наверх». */
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [scrolledAway, setScrolledAway] = useState(false);
  const scrolledRef = useRef(false);
  const onListScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const away = event.currentTarget.scrollTop > 220;
    if (away === scrolledRef.current) return;
    scrolledRef.current = away;
    setScrolledAway(away);
    window.dispatchEvent(new CustomEvent("twa:compact-title", { detail: away }));
  }, []);
  useEffect(() => () => { window.dispatchEvent(new CustomEvent("twa:compact-title", { detail: false })); }, []);
  /* Один и тот же пасс у двух заказов очереди — «пачки выкупа». Только этот
     повтор подсвечивается; повтор с давно закрытым заказом — справка в досье. */
  const packDup = useMemo(() => packDuplicates(allOrders, orderPassIds), [allOrders]);
  const [exiting, setExiting] = useState<Set<string>>(new Set());
  const [doneSourceFilter, setDoneSourceFilter] = useState<SourceFilter>("ALL");
  const reqIdRef = useRef(0);
  const narrowRef = useRef<OrderNarrow>({});
  narrowRef.current = narrow;
  /* ✋/🤖 «К выкупу» по умолчанию — только то, что RBXRUBY сам не выкупит (30.11.2026). */
  const [rbxView, setRbxView] = useState<RbxrubyView>("manual");
  const rbxViewRef = useRef<RbxrubyView>("manual");
  rbxViewRef.current = rbxView;

  // Заявки прямых заказов (DirectIntent) — видны на вкладке «Прямой».
  const [intents, setIntents] = useState<Intent[]>([]);
  const [intentsLoading, setIntentsLoading] = useState(false);
  const [qrConfigured, setQrConfigured] = useState(true);

  const enrichCache = useRef<Map<string, EnrichValue>>(new Map());
  const requestedRef = useRef<Set<string>>(new Set());

  // Прайс-гард (Ш4): живая цена ГП для карточек выкупных статусов —
  // бейдж «⚠️ цена ≠ номиналу» до нажатия «Выкупить», не блокируя список.
  const [liveTick, setLiveTick] = useState(0);
  const [liveMap, setLiveMap] = useState<Record<string, GpLiveInfo>>({});
  /** Заказы, по которым запрос живой проверки прямо сейчас в полёте. */
  const liveInFlightRef = useRef<Set<string>>(new Set());
  const liveRequestedRef = useRef(new Set<string>());

  useEffect(() => {
    const refresh = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      liveRequestedRef.current.clear();
      setLiveMap({});
      setLiveTick(t => t + 1);
    }, 90_000);
    return () => window.clearInterval(refresh);
  }, []);

  const applyCache = useCallback((list: Order[]): Order[] =>
    list.map(o => {
      const e = enrichCache.current.get(o.id);
      return e ? { ...o, ...e } : o;
    }), []);

  const fetchOrders = useCallback(async (f: FilterTab, q: string, p: number, append = false) => {
    if (!append) setLoading(true); else setLoadingMore(true);
    const reqId = ++reqIdRef.current;
    try {
      const params = new URLSearchParams({ page: String(p), limit: "20", status: f });
      if (q) params.set("q", q);
      if (append) params.set("skipCounts", "1");
      params.set("lite", "1");
      // Сужение уходит на сервер, а не фильтрует загруженную страницу: лента
      // приходит по 20 заказов, и «оставить в ленте DBS» по странице означало
      // бы «оставить в первых двадцати».
      const n = narrowRef.current;
      if (n.lane) params.set("lane", n.lane);
      if (n.age) params.set("age", n.age);
      if (n.amount) params.set("amount", String(n.amount));
      if (n.blocked) params.set("blocked", n.blocked);
      if (n.held && f === "HELD") params.set("held", n.held);
      if (f === "BUYOUT" && !q && rbxViewRef.current !== "all") params.set("rbx", rbxViewRef.current);
      const res = await fetch(`/api/twa/orders?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok || reqId !== reqIdRef.current) return;
      const d: OrdersData = await res.json();
      if (reqId !== reqIdRef.current) return;
      // append-страницы идут с skipCounts=1 (counts/sums/oldest = null) — сохраняем прежние.
      setData(prev => append && prev ? { ...d, counts: prev.counts, sums: prev.sums, oldest: prev.oldest, slices: prev.slices, rbxSplit: prev.rbxSplit } : d);
      setAllOrders(prev => append ? [...prev, ...applyCache(d.orders)] : applyCache(d.orders));
      if (!append) setTillAt(Date.now());
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [token, applyCache]);

  const isAttentionView = filter === "ALL" && !query && allView === "attention";
  const serverTab: FilterTab = isAttentionView ? "ATTENTION" : filter;
  const narrowKey = `${narrow.lane ?? ""}|${narrow.age ?? ""}|${narrow.amount ?? ""}|${narrow.blocked ?? ""}|${narrow.held ?? ""}`;

  /* Срез, в котором мы стоим. Фильтр из шторки срезом не является: ряд тогда
     стоит без выделения, а активен чип «Фильтры» — так видно, что лента
     показывает не ежедневную работу. */
  const sliceId: SliceKey | null = SLICE_IDS.has(filter) && !isAttentionView ? (filter as SliceKey) : null;
  const sheetFilterOn = sliceId === null;
  const slicePayload = data?.slices ?? null;
  const activeSlice = sliceId && slicePayload ? slicePayload.slices[sliceId] : null;

  /* Снятие сужения. Подпись называет то, по чему сузили, а не «фильтр»: через
     минуту после тапа никто не помнит, какая именно строка шапки была нажата. */
  const narrowChips = useMemo(() => {
    const out: { key: keyof OrderNarrow; label: string }[] = [];
    if (narrow.lane) out.push({ key: "lane", label: LANE_META[narrow.lane].label });
    if (narrow.amount) out.push({ key: "amount", label: `${narrow.amount} R$` });
    if (narrow.blocked) out.push({
      key: "blocked",
      label: narrow.blocked === "regional" ? "рег. цена" : narrow.blocked === "split" ? "разбитые"
        : narrow.blocked === "silent" ? "молчат" : narrow.blocked === "unreached" ? "не дошло" : "без пасса",
    });
    if (narrow.age && activeSlice) {
      const bucket = activeSlice.age.buckets.find(b => b.id === narrow.age);
      if (bucket) out.push({ key: "age", label: bucket.label });
    }
    return out;
  }, [narrow, activeSlice]);

  const sliceRowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const active = sliceRowRef.current?.querySelector<HTMLElement>(".twa-slice-tab.is-on");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [sliceId]);

  const selectSlice = useCallback((next: FilterTab) => {
    setSignalsOn(false);
    setFilter(next);
    setAllView("list");
    setNarrow({});
  }, []);

  /* Поиск: с курсором по 🔍 в шапке и по «＋ → Найти». Лента прокручивается к
     началу — поиск живёт её первым блоком. */
  /* В недавние попадает запрос, который нашёл заказы и простоял 1,5 с:
     промежуточные «AB», «AB1» при наборе туда не нужны. */
  const foundTotal = query ? data?.total ?? 0 : 0;
  useEffect(() => {
    if (!query.trim() || foundTotal === 0) return;
    const timer = window.setTimeout(() => setRecentSearches(rememberRecentSearch("twa", query)), 1500);
    return () => window.clearTimeout(timer);
  }, [query, foundTotal]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const focusSearch = useCallback(() => {
    listScrollRef.current?.scrollTo({ top: 0 });
    window.setTimeout(() => searchInputRef.current?.focus(), 60);
  }, []);
  useEffect(() => {
    if (initialFocusSearch) focusSearch();
    if (initialExport) setFilter("BUYOUT");
    // Только при монтировании: дальше команды приходят событием.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* Команды от «＋» и шапки, пока экран уже открыт. */
  useEffect(() => {
    const onCommand = (event: Event) => {
      const cmd = (event as CustomEvent<OrdersCommand>).detail;
      if (!cmd) return;
      if (cmd.kind === "create") { setCreateMode(cmd.mode); setCreatePrefill(null); setCreateOpen(true); }
      if (cmd.kind === "tab") { setQuery(""); selectSlice(cmd.tab as FilterTab); listScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }
      if (cmd.kind === "query") { setQuery(cmd.query); listScrollRef.current?.scrollTo({ top: 0 }); }
      if (cmd.kind === "export") { setQuery(""); selectSlice("BUYOUT"); setExportOpen(true); }
      if (cmd.kind === "focus-search") focusSearch();
    };
    window.addEventListener("twa:orders-command", onCommand);
    return () => window.removeEventListener("twa:orders-command", onCommand);
  }, [selectSlice, focusSearch]);

  useEffect(() => {
    setPage(1);
    setAllOrders([]);
    fetchOrders(serverTab, query, 1, false);
    // narrowKey — та же выборка другим предикатом: перезапрос обязателен, но
    // сам объект `narrow` в зависимости класть нельзя (новая ссылка каждый рендер).
    // rbxView — «Руками / RBXRUBY сам / Все» (30.11.2026): читается через ref.
  }, [serverTab, query, narrowKey, fetchOrders, rbxView]);

  const fetchIntents = useCallback(async () => {
    setIntentsLoading(true);
    try {
      const r = await fetch("/api/twa/intents", { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return;
      const d = await r.json();
      setIntents(d.intents ?? []);
      setQrConfigured(d.qrConfigured !== false);
    } catch { /* non-fatal */ }
    finally { setIntentsLoading(false); }
  }, [token]);

  useEffect(() => {
    if (filter === "DIRECT" && !query) fetchIntents();
  }, [filter, query, fetchIntents]);

  /* Живой поиск идёт ДВУМЯ запросами, а не одним.
     Половины отвечают в разном темпе: заказы DBS — десятки миллисекунд, Roblox
     — секунды (мост ждёт до 20 с). Пока это был один `Promise.all` на сервере,
     готовая строка DBS ждала Roblox, и поиск по коду выглядел зависшим.
     Теперь база приходит сразу и рисуется, а пассы Roblox доезжают следом. */
  useEffect(() => {
    const value = query.trim();
    if (value.length < 3) { setLive(null); return; }
    const controller = new AbortController();
    const ask = async (scope: "db" | "roblox") => {
      const response = await fetch(`/api/twa/search?q=${encodeURIComponent(value)}&scope=${scope}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
      });
      return response.ok ? await response.json() : null;
    };
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const db = await ask("db");
          // Порядок ответов не гарантирован — каждая половина правит только своё.
          if (db) setLive(prev => ({
            dbs: db.dbs ?? [],
            gamepasses: prev?.gamepasses ?? [],
            partialErrors: prev?.partialErrors ?? [],
          }));
        } catch { /* отменённый или упавший live-поиск ленту не ломает */ }
      })();
      void (async () => {
        try {
          const roblox = await ask("roblox");
          if (roblox) {
            setLive(prev => ({
              dbs: prev?.dbs ?? [],
              gamepasses: roblox.gamepasses ?? [],
              partialErrors: roblox.partialErrors ?? [],
            }));
          }
        } catch { /* Roblox молчит — это не ошибка поиска по базе */ }
      })();
    }, 420);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, token]);

  const handleIntentGone = useCallback((id: string, result: "consumed" | "rejected") => {
    setIntents(prev => prev.filter(i => i.id !== id));
    setData(prev => prev?.counts
      ? { ...prev, counts: { ...prev.counts, INTENTS: Math.max(0, (prev.counts["INTENTS"] ?? 0) - 1) } }
      : prev);
    // QR/реквизиты создают заказ DIR-… (PAYMENT_PENDING) — сразу дотягиваем список.
    if (result === "consumed") { setPage(1); fetchOrders(serverTab, query, 1, false); }
    onActionDone?.();
  }, [serverTab, query, fetchOrders, onActionDone]);

  /* Досье покупателя (30.10.2026): карточка шлёт событие с именем, шторка
     живёт здесь — одна на экран, а не по копии в каждой карточке. */
  const [dossierName, setDossierName] = useState<string | null>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const name = (event as CustomEvent<string>).detail;
      if (name) setDossierName(name);
    };
    window.addEventListener("twa:open-buyer", onOpen);
    return () => window.removeEventListener("twa:open-buyer", onOpen);
  }, []);

  /* 🧭 После «📨 Отправить» путь заказа устарел: сбрасываем его из кэша
     обогащения, и эффект ниже дотягивает свежие события. */
  const [enrichTick, setEnrichTick] = useState(0);
  useEffect(() => {
    const onStale = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      enrichCache.current.delete(id);
      requestedRef.current.delete(id);
      setEnrichTick(n => n + 1);
    };
    window.addEventListener("twa:journey-stale", onStale);
    return () => window.removeEventListener("twa:journey-stale", onStale);
  }, []);

  useEffect(() => {
    const need = allOrders
      .filter(o => !enrichCache.current.has(o.id) && !requestedRef.current.has(o.id))
      .map(o => o.id)
      .slice(0, 60);
    if (need.length === 0) return;
    need.forEach(id => requestedRef.current.add(id));
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/twa/orders/enrich?ids=${need.join(",")}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) return;
        const d = await r.json();
        if (cancelled || !d?.enrich) return;
        const map = d.enrich as Record<string, EnrichValue>;
        for (const [id, v] of Object.entries(map)) enrichCache.current.set(id, v);
        setAllOrders(prev => prev.map(o => (map[o.id] ? { ...o, ...map[o.id] } : o)));
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [allOrders, token, enrichTick]);

  // gp-live-check для карточек с геймпассом в выкупных статусах (сервер отдаёт
  // expected/livePrice/priceMismatch, режет пачку до 30). Ошибки не критичны.
  /* Живую проверку помечаем выполненной ПОСЛЕ ответа, а не до запроса.
     До 08.09.2026 id попадал в «уже спрошено» перед fetch, а сам ответ
     отбрасывался, если список успел смениться (`cancelled` в cleanup). Список
     же меняется от первого символа в поиске — и найденная карточка оставалась
     без цены пасса навсегда: ровно поэтому расхождение 715 R$ против 286 R$ по
     DIR-39544969 не было видно ни в ленте, ни в досье. */
  /* Ключ — заказ вместе с пассом (`gpLiveKey`, 12.12.2026): сменили пасс —
     спрашиваем заново, а не показываем цену старого до перезапуска TWA. */
  useEffect(() => {
    const need = allOrders
      .filter(o => (o.gamepassUrl || o.splitGamepasses?.length)
        && READY_STATUSES.includes(o.status)
        && !liveRequestedRef.current.has(gpLiveKey(o))
        && !liveInFlightRef.current.has(gpLiveKey(o)))
      .map(o => ({ id: o.id, key: gpLiveKey(o) }))
      .slice(0, 30);
    if (need.length === 0) return;
    need.forEach(n => liveInFlightRef.current.add(n.key));
    (async () => {
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: "gp-live-check", orderIds: need.map(n => n.id) }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok || !d?.results) return;
        // Успех — только теперь заказ (с этим пассом) считается спрошенным.
        const answered = need.filter(n => d.results[n.id]?.key === n.key);
        if (answered.length === 30) setLiveTick(t => t + 1);
        answered.forEach(n => liveRequestedRef.current.add(n.key));
        setLiveMap(prev => {
          const next = { ...prev };
          for (const n of answered) next[n.key] = d.results[n.id];
          return next;
        });
      } catch { /* следующий проход попробует снова */ }
      finally { need.forEach(n => liveInFlightRef.current.delete(n.key)); }
    })();
  }, [allOrders, token, liveTick]);

  const loadMore = useCallback(() => {
    if (!data || page >= data.pages || loadingMore || loading) return;
    const next = page + 1;
    setPage(next);
    fetchOrders(serverTab, query, next, true);
  }, [data, page, loadingMore, loading, serverTab, query, fetchOrders]);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && data && page < data.pages && !loadingMore && !loading) {
        loadMore();
      }
    }, { rootMargin: "320px" });
    io.observe(el);
    return () => io.disconnect();
  }, [data, page, loadingMore, loading, loadMore]);

  const runAction = useCallback(async (order: Order, action: string, reason?: string): Promise<ActionResult> => {
    /* ❄️ Заморозка идёт мимо оптимистичной машинки ниже: она не меняет статус,
       а ставит признак поверх него. Ветка отдельная, чтобы `shiftCounts` не
       двигал заказ между статусными вкладками, которых он не покидал. */
    if (action === "hold" || action === "unhold") {
      haptic.impact("light");
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action, orderId: order.id, ...(reason ? { reason } : {}) }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { haptic.notify("error"); return { ok: false, error: d.error ?? "Ошибка" }; }
        const held = action === "hold";
        setAllOrders(prev => prev.map(o => o.id === order.id
          ? {
              ...o,
              heldAt: held ? new Date().toISOString() : null,
              heldReason: held ? (reason ?? null) : null,
              heldBy: held ? (o.heldBy ?? "я") : null,
              // Ручная заморозка снимает отметку, ручная разморозка — ставит.
              manualReleaseAt: held ? null : new Date().toISOString(),
              manualReleaseBy: held ? null : "я",
            }
          : o));
        haptic.notify("success");
        toast(held ? "❄️ Заморожен" : "Разморожен", "success");
        onActionDone?.();
        return { ok: true };
      } catch {
        haptic.notify("error");
        return { ok: false, error: "Ошибка сети" };
      }
    }

    /* 🏷 «✓ Договорились» (11.11.2026): пометка гаснет, но остаётся в истории
       заказа. Статус не меняется — машинка вкладок ниже не нужна. */
    /* Лента заказа: «Добавить заметку» дописывает строку с автором и временем. */
    if (action === "add-note") {
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action, orderId: order.id, text: reason ?? "" }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { haptic.notify("error"); return { ok: false, error: d.error ?? "Ошибка" }; }
        setAllOrders(prev => prev.map(o => o.id === order.id ? { ...o, adminNote: d.note ?? o.adminNote } : o));
        haptic.notify("success");
        return { ok: true };
      } catch {
        haptic.notify("error");
        return { ok: false, error: "Ошибка сети" };
      }
    }
    if (action === "ack-flag") {
      haptic.impact("light");
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action, orderId: order.id, ...(reason ? { kind: reason } : {}) }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { haptic.notify("error"); return { ok: false, error: d.error ?? "Ошибка" }; }
        setAllOrders(prev => prev.map(o => o.id === order.id ? { ...o, flags: d.flags, flaggedAt: d.flaggedAt } : o));
        haptic.notify("success");
        toast("✓ Договорились", "success");
        onActionDone?.();
        return { ok: true };
      } catch {
        haptic.notify("error");
        return { ok: false, error: "Ошибка сети" };
      }
    }
    if (action === "complete" && !(await confirmFlags(order, token))) return { ok: false, error: "Отменено" };

    const fromTab = orderToTab(order);
    let toTab: FilterTab | null = null;
    let newStatus: OrderStatus | null = null;

    if (action === "complete") { newStatus = "COMPLETED"; toTab = "DONE"; }
    else if (action === "reject") { newStatus = "REJECTED"; toTab = "REJECTED"; }
    else if (action === "set-error") { newStatus = "ERROR"; toTab = "ERROR"; }
    else if (action === "restore-to-buyout" || action === "rebuy") {
      newStatus = "PENDING";
      toTab = isUnpaidDirect(order) ? "DIRECT" : "BUYOUT";
    }
    else return { ok: false, error: "Invalid action" };

    haptic.impact(action === "complete" ? "medium" : "light");

    // В «Требуют внимания» карточка уходит после выкупа/отклонения;
    // set-error оставляет её в подборке (ошибки — тоже «внимание»).
    const leaves = isAttentionView
      ? toTab !== "ERROR"
      : filter !== "ALL" && toTab !== filter;
    const attnDelta = isAttentionView && leaves ? 1 : 0;
    // WORK = видимый контракт strip (К выкупу + Ждут ссылку + Ошибка):
    // set-error из NEW добавляет заказ в работу, complete/reject — убирает.
    const workDelta = (isWorkOrder({ ...order, status: newStatus }) ? 1 : 0) - (isWorkOrder(order) ? 1 : 0);

    setAllOrders(prev => prev.map(o => o.id === order.id
      ? {
          ...o,
          status: newStatus!,
          rejectionReason: action === "reject" ? (reason || "не указана") : o.rejectionReason,
          buyoutErrorCode: ["complete", "reject", "restore-to-buyout", "rebuy"].includes(action) ? null : o.buyoutErrorCode,
          pendingAt: action === "restore-to-buyout" || action === "rebuy" ? new Date().toISOString() : o.pendingAt,
          ...(action === "rebuy"
            ? { priorityAt: new Date().toISOString(), rebuyAt: new Date().toISOString(), rebuyReason: reason ?? null, completedAt: null }
            : {}),
        }
      : o));
    if (data?.counts && toTab) {
      setData(prev => {
        if (!prev) return prev;
        let counts = shiftCounts(prev.counts, fromTab, toTab!);
        if (workDelta) counts = { ...counts, WORK: Math.max(0, (counts.WORK ?? 0) + workDelta) };
        if (attnDelta) counts = { ...counts, ATTENTION: Math.max(0, (counts["ATTENTION"] ?? 0) - attnDelta) };
        return {
          ...prev,
          counts,
          sums: prev.sums ? shiftSums(prev.sums, fromTab, toTab!, order.amount) : prev.sums,
        };
      });
    }
    if (leaves) setExiting(prev => new Set(prev).add(order.id));

    const rollback = () => {
      setAllOrders(prev => prev.map(o => o.id === order.id
        ? {
            ...o,
            status: order.status,
            rejectionReason: order.rejectionReason,
            buyoutErrorCode: order.buyoutErrorCode,
            pendingAt: order.pendingAt,
            priorityAt: order.priorityAt ?? null,
            rebuyAt: order.rebuyAt ?? null,
            rebuyReason: order.rebuyReason ?? null,
            completedAt: order.completedAt,
          }
        : o));
      if (data?.counts && toTab) {
        setData(prev => {
          if (!prev) return prev;
          let counts = shiftCounts(prev.counts, toTab!, fromTab);
          if (workDelta) counts = { ...counts, WORK: Math.max(0, (counts.WORK ?? 0) - workDelta) };
          if (attnDelta) counts = { ...counts, ATTENTION: (counts["ATTENTION"] ?? 0) + attnDelta };
          return {
            ...prev,
            counts,
            sums: prev.sums ? shiftSums(prev.sums, toTab!, fromTab, order.amount) : prev.sums,
          };
        });
      }
      setExiting(prev => { const n = new Set(prev); n.delete(order.id); return n; });
    };

    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, orderId: order.id, ...(reason ? { reason } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { rollback(); haptic.notify("error"); return { ok: false, error: d.error ?? "Ошибка" }; }

      haptic.notify("success");
      onActionDone?.();
      if (leaves) {
        window.setTimeout(() => {
          setAllOrders(prev => prev.filter(o => o.id !== order.id));
          setExiting(prev => { const n = new Set(prev); n.delete(order.id); return n; });
          setData(prev => prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev);
        }, 260);
      }
      const msg = action === "complete"
        ? "Выкуплено ✓"
        : action === "set-error"
          ? "→ Ошибка"
          : action === "restore-to-buyout"
            ? "Возвращён к выкупу"
            : action === "rebuy"
              ? "🔁 Снова в очереди — первым"
              : "Отклонён";
      toast(msg, action === "reject" ? "default" : "success");
      return { ok: true };
    } catch {
      rollback(); haptic.notify("error");
      return { ok: false, error: "Ошибка сети" };
    }
  }, [token, filter, data, onActionDone, isAttentionView]);

  const saveNote = useCallback(async (orderId: string, note: string): Promise<ActionResult> => {
    let prevNote: string | null = null;
    setAllOrders(prev => prev.map(o => {
      if (o.id !== orderId) return o;
      prevNote = o.adminNote;
      return { ...o, adminNote: note || null };
    }));
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-note", orderId, note }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, adminNote: prevNote } : o));
        haptic.notify("error");
        return { ok: false, error: d.error ?? "Ошибка" };
      }
      return { ok: true };
    } catch {
      setAllOrders(prev => prev.map(o => o.id === orderId ? { ...o, adminNote: prevNote } : o));
      haptic.notify("error");
      return { ok: false, error: "Ошибка сети" };
    }
  }, [token]);

  const toggleFavorite = useCallback(async (order: Order) => {
    haptic.impact("medium");
    const wasFav = order.isFavorite;
    setAllOrders(prev => prev.map(o => o.id === order.id ? { ...o, isFavorite: !wasFav } : o));
    // ★ С 26.11.2026 «Избранное» — только звёздочка: заказ остаётся во всех
    // своих очередях, меняется лишь счётчик вкладки «Избранное».
    setData(prev => {
      if (!prev?.counts) return prev;
      const next = { ...prev.counts };
      next["FAVORITES"] = wasFav ? Math.max(0, (next["FAVORITES"] ?? 0) - 1) : (next["FAVORITES"] ?? 0) + 1;
      return { ...prev, counts: next };
    });

    if (filter === "FAVORITES" && wasFav) {
      setExiting(prev => new Set(prev).add(order.id));
      window.setTimeout(() => {
        setAllOrders(prev => prev.filter(o => o.id !== order.id));
        setExiting(prev => { const n = new Set(prev); n.delete(order.id); return n; });
        setData(prev => prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev);
      }, 260);
    }

    try {
      await fetch("/api/twa/orders", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle-favorite", orderId: order.id }),
      });
      onActionDone?.();
    } catch {
      setAllOrders(prev => prev.map(o => o.id === order.id ? { ...o, isFavorite: wasFav } : o));
    }
  }, [token, filter, onActionDone]);

  /* ⚡ «Вперёд очереди». Признак поверх статуса, как заморозка: заказ никуда не
     переезжает, меняется только его место в сортировке. Поэтому счётчики вкладок
     не трогаем — двигаем саму карточку, чтобы поднятие было видно сразу, а не
     после следующей загрузки списка (сервер вернёт ровно этот же порядок). */
  /* Сигнал блоку «Первым делом»: меняется, когда в ленте сменился статус или
     ⚡ у заказа, — тогда блок перечитывает себя. Строка, а не объект: иначе
     каждый рендер считался бы изменением. */
  const firstSignal = `${data?.total ?? 0}|${allOrders.map(o => `${o.id}:${o.status}:${o.priorityAt ? 1 : 0}`).join(",")}`;

  const togglePriority = useCallback(async (order: Order) => {
    const on = !order.priorityAt;
    haptic.impact("medium");
    const stamp = new Date().toISOString();
    setAllOrders(prev => {
      const patched = prev.map(o => (o.id === order.id ? { ...o, priorityAt: on ? stamp : null } : o));
      if (!on) return patched;
      const target = patched.find(o => o.id === order.id);
      return target ? [target, ...patched.filter(o => o.id !== order.id)] : patched;
    });

    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-priority", orderId: order.id, priority: on }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setAllOrders(prev => prev.map(o => (o.id === order.id ? { ...o, priorityAt: order.priorityAt ?? null } : o)));
        haptic.notify("error");
        toast(d.error ?? "Ошибка", "error");
        return;
      }
      haptic.notify("success");
      toast(on ? `${RAISE_MARK} ${order.wbCode} поднят — выкупать первым` : `${order.wbCode} вернулся в общую очередь`, "success");
      onActionDone?.();
    } catch {
      setAllOrders(prev => prev.map(o => (o.id === order.id ? { ...o, priorityAt: order.priorityAt ?? null } : o)));
      haptic.notify("error");
      toast("Ошибка сети", "error");
    }
  }, [token, onActionDone]);

  const handlePurchaseDone = useCallback((order: Order) => {
    const fromTab = orderToTab(order);
    setAllOrders(prev => prev.map(o => o.id === order.id ? { ...o, status: "COMPLETED" as any } : o));
    setData(prev => {
      if (!prev) return prev;
      let counts = shiftCounts(prev.counts, fromTab, "DONE");
      if (isWorkOrder(order)) counts = { ...counts, WORK: Math.max(0, (counts.WORK ?? 0) - 1) };
      if (isAttentionView) counts = { ...counts, ATTENTION: Math.max(0, (counts["ATTENTION"] ?? 0) - 1) };
      return {
        ...prev,
        counts,
        sums: prev.sums ? shiftSums(prev.sums, fromTab, "DONE", order.amount) : prev.sums,
      };
    });
    if (filter !== "ALL" || isAttentionView) {
      setExiting(prev => new Set(prev).add(order.id));
      window.setTimeout(() => {
        setAllOrders(prev => prev.filter(o => o.id !== order.id));
        setExiting(prev => { const n = new Set(prev); n.delete(order.id); return n; });
        setData(prev => prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev);
      }, 260);
    }
    onActionDone?.();
  }, [filter, onActionDone, isAttentionView]);

  const handleMoved = useCallback((order: Order) => {
    if (filter !== "ALL" || isAttentionView) {
      setExiting(prev => new Set(prev).add(order.id));
      window.setTimeout(() => {
        setAllOrders(prev => prev.filter(o => o.id !== order.id));
        setExiting(prev => { const n = new Set(prev); n.delete(order.id); return n; });
        setData(prev => prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev);
        setPage(1);
        void fetchOrders(serverTab, query, 1, false);
      }, 260);
    } else {
      // «Все» must keep the order in the union, but its status/source can
      // change. Reload page 1 so the card and all virtual-folder counters stay
      // consistent after a move out of REJECTED.
      setPage(1);
      void fetchOrders(serverTab, query, 1, false);
    }
    onActionDone?.();
  }, [filter, onActionDone, isAttentionView, fetchOrders, serverTab, query]);

  const summaryText = useMemo(() => {
    if (!data) return "";
    if (query) return `По запросу «${query}» · ${data.total}`;
    if (isAttentionView) return `Требуют внимания · ${data.total}`;
    const meta = TAB_META[filter];
    return `${meta.label} · ${data.total}`;
  }, [data, query, filter, isAttentionView]);

  const searchMode = useMemo<"spotlight" | "profile" | "list">(() => {
    if (!query || allOrders.length === 0) return "list";
    if (allOrders.length === 1 && allOrders[0].wbCode.toUpperCase() === query.toUpperCase()) return "spotlight";
    const uid = allOrders[0].user.tgId ?? allOrders[0].user.vkId;
    if (uid && allOrders.every(o => (o.user.tgId ?? o.user.vkId) === uid)) return "profile";
    return "list";
  }, [query, allOrders]);

  /* Живая выдача поиска: заказы WB Доставки и пассы Roblox.
     Живёт ОТДЕЛЬНО от ленты, потому что рисуется и тогда, когда лента пуста.
     До 05.09.2026 эти группы лежали внутри ветки со списком, и `allOrders
     .length === 0` подменял их пустым состоянием: DBS-заказ по номеру WB
     сервер находил, а экран показывал «ничего не найдено» — на телефоне это и
     выглядело как «код не ищется вообще» (владелец, NGS22UR). */
  const hasLiveResults = !!live && (live.dbs.length > 0 || live.gamepasses.length > 0);
  const liveResults = query ? (
    <>
          {/* Заказы WB Доставки — из другой таблицы, поэтому отдельной секцией.
              Тап уводит на экран доставки с тем же запросом: действия DBS
              живут там и дублировать их здесь нельзя. */}
          {query && live && live.dbs.length > 0 && (
            <div className="twa-live-group">
              <span>WB Доставка · {live.dbs.length}</span>
              {live.dbs.map(order => (
                <button
                  key={order.id}
                  type="button"
                  className="twa-live-row twa-press-sm"
                  onClick={() => { haptic.select(); onOpenDelivery?.(query); }}
                >
                  <b>{order.buyerName ?? `WB #${order.wbOrderId}`}</b>
                  <small>
                    #{order.wbOrderId}
                    {order.denomination ? ` · ${order.denomination} R$` : ""}
                    {order.code ? ` · ${order.code}` : ""}
                    {" · "}
                    <span style={order.state === "cancelled" ? { color: C.red } : undefined}>{order.label}</span>
                  </small>
                  <span>›</span>
                </button>
              ))}
            </div>
          )}

          {/* For-sale геймпассы ника прямо из Roblox. На главной этот же
              список был тупиком — тап уводил на экран Аккаунта и там ничего
              не делал. Здесь он открывает форму заказа уже заполненной. */}
          {query && live && live.gamepasses.length > 0 && (
            <div className="twa-live-group">
              <span>Геймпассы Roblox · {live.gamepasses.length}</span>
              {live.gamepasses.map(pass => (
                <div key={pass.gamepassId} className="twa-live-row is-static">
                  <b>{pass.name}</b>
                  <small>ID {pass.gamepassId} · {pass.price.toLocaleString("ru-RU")} R$ · {pass.sellerName ?? "Roblox"}</small>
                  <button
                    type="button"
                    className="twa-live-cta twa-press-sm"
                    onClick={() => {
                      haptic.impact("light");
                      setCreatePrefill({
                        url: `https://www.roblox.com/game-pass/${pass.gamepassId}`,
                        nick: pass.sellerName ?? undefined,
                        // Клиенту уходит 70% цены пасса — та же формула, что в
                        // «Поиск и выкуп»; менеджер может поправить в форме.
                        amount: netFromPrice(pass.price),
                      });
                      setCreateMode("manual");
                      setCreateOpen(true);
                    }}
                  >
                    Создать заказ
                  </button>
                </div>
              ))}
            </div>
          )}
          {query && live?.partialErrors.map(error => (
            <div key={error} className="twa-live-note">{error}</div>
          ))}
    </>
  ) : null;

  return (
    <div className="twa-orders-shell" style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", background: "transparent" }}>
      <button
        type="button"
        className={`twa-to-top twa-press-sm${scrolledAway ? " is-on" : ""}`}
        aria-label="Наверх, к поиску"
        tabIndex={scrolledAway ? 0 : -1}
        onClick={() => { haptic.select(); listScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }}
      >
        <span aria-hidden="true">↑</span>Наверх
      </button>

      {/* Content. Поиск, «Создать заказ» и срезы — первым блоком ленты, а не
          над ней: при прокрутке они уезжают и не съедают экран (21.10).
          Вернуться к ним — кнопкой «Наверх». */}
      {/* Палец повёл ленту — клавиатура поиска уходит, как в приложениях iOS
          (28.10.2026: после ввода запроса она закрывала пол-экрана, и
          прокрутка её не убирала). Только поле поиска: формы в карточках
          свою клавиатуру держат. */}
      <div ref={listScrollRef} onScroll={onListScroll}
        onTouchMove={() => { if (document.activeElement === searchInputRef.current) searchInputRef.current?.blur(); }}
        style={{ flex: 1, overflowY: "auto", WebkitOverflowScrolling: "touch" as any }}>
      {/* Premium Calm: three primary modes, compact status strip and secondary filters in a sheet. */}
      <div className="twa-orders-toolbar twa-orders-toolbar-calm is-inline">
        <div className="twa-orders-search-row">
          <div className="twa-orders-search-wrap">
            <SearchBar value={query} onChange={setQuery} inputRef={searchInputRef}
              recent={recentSearches}
              onClearRecent={() => { forgetRecentSearches("twa"); setRecentSearches([]); }} />
          </div>
        </div>
        {/* «Создать заказ» переехал в центральную «＋» нижней панели (21.10):
            она видна с любого экрана и на любой глубине ленты. */}

        {!query && <div className="rb-list-head"><strong>{data?.total ?? "…"} в списке</strong>
          <button type="button" aria-pressed={fullList} onClick={()=>setFullList(v=>!v)}>{fullList ? "Компактно" : "Подробно"}</button>
          <button type="button" onClick={()=>setFiltersOpen(true)}>Фильтры</button></div>}
        {!query && <div className="rb-switch" role="group" aria-label="Очереди заказов">
          {(["Все","Разбор","Готовы","Авто"] as const).map((label,i)=><button key={label} type="button"
            aria-pressed={!signalsOn && [filter==="ALL" && !isAttentionView,isAttentionView || filter==="ATTENTION",filter==="BUYOUT" && rbxView==="manual",filter==="BUYOUT" && rbxView==="auto"][i]}
            onClick={()=>{selectSlice(i===0 ? "ALL" : i===1 ? "ATTENTION" : "BUYOUT"); setRbxView(i===3?"auto":"manual");}}>{label}</button>)}
        </div>}
        {/* Один ряд срезов вместо трёх этажей навигации. Срез назван глаголом:
            что вы собираетесь с этими заказами делать. Пустой срез из ряда
            уходит, но остаётся доступен из «Фильтров» — дочищенная очередь не
            должна делать старые заказы недостижимыми. Активный срез не прячем
            даже пустым: иначе экран прыгает под пальцем ровно в тот момент,
            когда работа закончена. */}
        {!query && fullList && (
          <div className="twa-slice-row">
            <div className="twa-slice-scroll twa-no-scrollbar" ref={sliceRowRef}>
            {SLICES.filter(s => s.id === sliceId || (data?.counts?.[s.id] ?? 0) > 0 || !data).map(s => {
              const isOn = sliceId === s.id && !signalsOn;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`twa-slice-tab twa-press-sm${isOn ? " is-on" : ""}`}
                  style={isOn ? { background: `${s.color}2a`, color: s.color } : undefined}
                  onClick={() => { haptic.select(); selectSlice(s.id as FilterTab); }}
                >
                  <i style={{ background: s.color }} />
                  {s.label}
                  <b>{data?.counts?.[s.id] ?? 0}</b>
                </button>
              );
            })}
            {(signalsOn || (signalsCount ?? 0) > 0) && (
              <button
                type="button"
                className={`twa-slice-tab twa-press-sm${signalsOn ? " is-on" : ""}`}
                style={signalsOn ? { background: `${C.orange}2a`, color: C.orange } : undefined}
                onClick={() => { haptic.select(); setSignalsOn(true); }}
              >
                <i style={{ background: C.orange }} />
                Разобрать
                <b>{signalsCount ?? 0}</b>
              </button>
            )}
            </div>
            <button
              type="button"
              className={`twa-slice-tab twa-slice-filters twa-press-sm${sheetFilterOn ? " is-on" : ""}`}
              onClick={() => { haptic.select(); setFiltersOpen(true); }}
            >
              Фильтры{sheetFilterOn && <b>1</b>}
            </button>
          </div>
        )}

        {/* Сужение из шапки среза — строкой под срезами: видно, что лента
            показывает не весь срез, и снимается одним тапом. */}
        {narrowChips.length > 0 && (
          <div className="twa-slice-narrow">
            {narrowChips.map(chip => (
              <button key={chip.key} type="button" className="twa-press-sm"
                onClick={() => { haptic.select(); setNarrow(n => ({ ...n, [chip.key]: null })); }}>
                {chip.label}<i>✕</i>
              </button>
            ))}
          </div>
        )}

        {/* ❄️ Подвкладки «Заморожены» по причине (30.10.2026): отзыв, возврат,
            висяк, вручную. Тап по активной — снова все заморозки. */}
        {!query && filter === "HELD" && (
          <div className="twa-slice-row">
            <div className="twa-slice-scroll twa-no-scrollbar">
              {HOLD_KINDS.map(kind => {
                const meta = HOLD_KIND_META[kind];
                const isOn = narrow.held === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    title={meta.hint}
                    className={`twa-slice-tab twa-press-sm${isOn ? " is-on" : ""}`}
                    style={isOn ? { background: `${C.ice}2a`, color: C.ice } : undefined}
                    onClick={() => { haptic.select(); setNarrow(n => ({ ...n, held: isOn ? null : kind })); }}
                  >
                    {meta.icon} {meta.label}
                    <b>{data?.heldKinds?.[kind] ?? 0}</b>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>


        {signalsOn && !query ? (
          <SignalsBoard
            token={token}
            onCount={setSignalsCount}
            onOpenOrder={code => { setSignalsOn(false); setQuery(code); }}
            onOpenBuyer={name => setDossierName(name)}
          />
        ) : (<>
        {/* Шапка среза: сводка того среза, в котором вы стоите. Скроллится
            вместе с лентой — высоту тулбара не отбирает; при поиске её нет
            вовсе: ищут конкретный заказ, а не разбирают очередь. */}
        {fullList && activeSlice && slicePayload && !query && !isAttentionView && (
          <div style={{ padding: "10px 0 2px" }}>
            <SliceTill
              slice={activeSlice}
              tab={filter}
              label={SLICES.find(s => s.id === activeSlice.key)?.till ?? ""}
              counts={data?.counts ?? {}}
              today={slicePayload.today}
              narrow={narrow}
              onNarrow={patch => setNarrow(n => ({ ...n, ...patch }))}
              onExport={EXPORTABLE_TABS.has(filter) ? () => setExportOpen(true) : undefined}
              exportable={EXPORTABLE_TABS.has(filter)}
              collapsed={!tillOpen[activeSlice.key]}
              onToggleCollapsed={() => { haptic.select(); toggleTill(activeSlice.key); }}
              onRefresh={() => { setPage(1); void fetchOrders(serverTab, query, 1, false); }}
              refreshing={loading}
              updatedAt={tillAt}
              onFindOldest={() => { haptic.select(); setNarrow({ age: activeSlice.age.buckets[activeSlice.age.buckets.length - 1]?.id ?? null }); }}
            />
          </div>
        )}

        {/* ⚡ «Первым делом» — тот же блок, что на Главной: заказ, поднятый или
            возвращённый на перевыкуп, обязан быть виден и здесь, а не только
            местом в ленте. Перечитывается, когда в ленте меняется статус или ⚡. */}
        {fullList && filter === "BUYOUT" && !query && (
          <div style={{ padding: "10px 16px 0", display: "flex", flexDirection: "column", gap: 10 }}>
            <FirstInLineBlock
              token={token}
              refreshSignal={firstSignal}
              onOpenOrder={code => { haptic.select(); setQuery(code); }}
              onChanged={() => { setPage(1); void fetchOrders(serverTab, query, 1, false); onActionDone?.(); }}
            />
            {/* ✋/🤖 Кто выкупает (30.11.2026): тихий переключатель, по умолчанию — «Руками». */}
            {data?.rbxSplit?.on && (
              <div role="group" aria-label="Кто выкупает" style={{ display: "flex", gap: 2, padding: 3, borderRadius: 12, background: "rgba(255,255,255,0.05)" }}>
                {([
                  ["manual", "✋ Руками", data.rbxSplit.manual],
                  ["auto", "🤖 RBXRUBY сам", data.rbxSplit.auto],
                  ["all", "Все", data.rbxSplit.manual + data.rbxSplit.auto],
                ] as const).map(([id, label, n]) => (
                  <button key={id} type="button" aria-pressed={rbxView === id} className="twa-press-sm"
                    onClick={() => { if (rbxView !== id) { haptic.select(); setRbxView(id); } }}
                    style={{ flex: id === "all" ? "0 0 auto" : 1, minHeight: 40, padding: "0 10px", borderRadius: 9, border: 0, font: "inherit", fontSize: 14, fontWeight: 650, whiteSpace: "nowrap",
                      background: rbxView === id ? C.card : "transparent", color: rbxView === id ? C.textPrimary : C.textSecondary,
                      boxShadow: rbxView === id ? "0 1px 3px rgba(0,0,0,.35)" : "none" }}>
                    {label} <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.8 }}>{n}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Выкуп пока ручной: список ID геймпассов очереди нужен пачкой, а не по
            одному. У срезов кнопка живёт в подвале шапки; здесь она остаётся
            для вкладок из шторки фильтров, где шапки нет. */}
        {fullList && !query && !activeSlice && EXPORTABLE_TABS.has(filter) && (
          <div style={{ padding: "10px 16px 0" }}>
            <button
              type="button"
              className="twa-press-sm"
              onClick={() => { haptic.impact("light"); setExportOpen(true); }}
              style={{
                width: "100%", padding: "12px 14px", borderRadius: 12, cursor: "pointer",
                background: C.card, border: `1px solid ${C.border}`, color: C.textPrimary,
                fontSize: 15, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
              }}
            >
              ⇩ Выгрузить ID геймпассов
              {/* Счётчик только там, где очередь = заказы с геймпассом. В WORK/ERROR/ATTENTION
                  есть заказы без ссылки, и число вкладки было бы больше выгрузки — точное
                  количество показывает сама шторка. */}
              {COUNTABLE_EXPORT_TABS.has(filter) && (
                <span style={{ color: C.textSecondary, fontWeight: 500 }}>
                  {data?.counts?.[filter] ?? 0}
                </span>
              )}
            </button>
          </div>
        )}

        {/* Заявки прямых заказов — до отправки реквизитов (видны даже при пустом списке заказов) */}
        {filter === "DIRECT" && !query && (
          <IntentsSection
            token={token}
            intents={intents}
            qrConfigured={qrConfigured}
            loading={intentsLoading}
            onIntentGone={handleIntentGone}
          />
        )}

        {loading ? (
          <Skeleton />
        ) : allOrders.length === 0 ? (
          /* Пусто в ленте ≠ пусто в поиске: DBS-заказ живёт в другой таблице,
             а пасс Roblox — вообще не у нас. Сначала показываем, что нашлось,
             и только потом объясняем пустую ленту. */
          <div className="twa-fade-in" style={{ padding: "12px 16px 32px", display: "flex", flexDirection: "column", gap: 12 }}>
            {liveResults}
            {filter === "BUYOUT" && !query && rbxView === "manual" && (data?.rbxSplit?.auto ?? 0) > 0 && !hasLiveResults ? (
              <div style={{ padding: "24px 8px", textAlign: "center", display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}>
                <b style={{ fontSize: 18 }}>Руками выкупать нечего</b>
                <span style={{ fontSize: 15, color: C.textSecondary }}>Остальные {data?.rbxSplit?.auto} RBXRUBY выкупит сам.</span>
                <button type="button" className="twa-press-sm" onClick={() => { haptic.select(); setRbxView("auto"); }}
                  style={{ marginTop: 4, minHeight: 44, padding: "0 16px", borderRadius: 12, border: `1px solid ${C.border}`, background: C.card, color: C.textPrimary, font: "inherit", fontSize: 15, fontWeight: 600 }}>
                  Показать их
                </button>
              </div>
            ) : hasLiveResults ? (
              // Что-то нашлось — просто не среди заказов. «Ничего не нашлось»
              // под найденной строкой DBS было бы прямой ложью.
              <div style={{ padding: "8px 2px", fontSize: 14, color: C.textTertiary, textAlign: "center" }}>
                Среди заказов совпадений нет — только то, что выше
              </div>
            ) : (
              <EmptyState
                filter={filter}
                query={query}
                attention={isAttentionView}
                onShowAll={isAttentionView ? () => { haptic.select(); setAllView("list"); } : undefined}
              />
            )}
          </div>
        ) : (
          <div className={`twa-fade-in${filter === "DONE" ? "" : " twa-orders-list-stack"}`} style={{ padding: "12px 16px 32px", display: "flex", flexDirection: "column", gap: 12 }}>
            {(query || isAttentionView || filter === "DONE") && <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 2px" }}>
              <span style={{ fontSize: 14, color: C.textSecondary, letterSpacing: 0.1 }}>
                {isAttentionView && "⚠ "}{summaryText}
                {query && searchMode === "spotlight" && (
                  <span style={{ color: C.textTertiary }}> · точное совпадение по коду WB</span>
                )}
                {query && searchMode === "profile" && (
                  <span style={{ color: C.textTertiary }}> · {allOrders.length} {pluralOrders(allOrders.length).split(" ").pop()} у 1 клиента</span>
                )}
              </span>
            </div>}

            {/* S2: Spotlight — точное совпадение по WB-коду.
                Это ТА ЖЕ карточка, что в ленте, а не своя (03.09.2026). Своя
                была единственной карточкой приложения без меню «···»: найдя
                заказ по коду, его нельзя было ни поправить, ни разбить, ни
                заморозить, ни скопировать ID пасса — зато самая крупная кнопка
                тратила робуксы донора, а крестик рядом отменял заказ без
                причины. Вкладку берём по самому заказу, чтобы карточка
                выглядела ровно так же, как в своём разделе. */}
            {query && searchMode === "spotlight" && allOrders[0] && (
              <OrderCard
                onSettingsConsumed={() => setEditTarget(undefined)}
                showDetail={initialCode === allOrders[0].wbCode}
                openSettings={editTarget === allOrders[0].id}
                key={allOrders[0].id}
                order={allOrders[0]}
                token={token}
                currentTab={orderToTab(allOrders[0])}
                solo
                live={liveMap[gpLiveKey(allOrders[0])]}
                exiting={exiting.has(allOrders[0].id)}
                onRunAction={(action, reason) => runAction(allOrders[0], action, reason)}
                onPurchaseDone={() => handlePurchaseDone(allOrders[0])}
                onSaveNote={(note) => saveNote(allOrders[0].id, note)}
                onToggleFavorite={() => toggleFavorite(allOrders[0])}
                onTogglePriority={() => togglePriority(allOrders[0])}
                onMoved={() => handleMoved(allOrders[0])}
              />
            )}

            {/* S1: Profile card — все заказы одного клиента */}
            {query && searchMode === "profile" && allOrders.length > 0 && (
              <SearchProfileCard user={allOrders[0].user} orders={allOrders} />
            )}

            {/* Найденные заказы — сразу под покупателем; геймпассы Roblox и
                доставка — ниже них (21.10: список пассов ника выталкивал сам
                заказ за экран). */}

            {filter === "DONE" ? (
              <>
                {/* Source filter chips */}
                {(() => {
                  const sc = countBySource(allOrders);
                  const hasMultiple = (Object.keys(sc) as SourceFilter[]).filter(k => k !== "ALL" && sc[k] > 0).length > 1;
                  if (!hasMultiple) return null;
                  return (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
                      {SOURCE_CHIPS.map(chip => {
                        const cnt = sc[chip.id];
                        if (chip.id !== "ALL" && cnt === 0) return null;
                        const isActive = doneSourceFilter === chip.id;
                        return (
                          <button
                            key={chip.id}
                            className="twa-press-sm"
                            onClick={() => { haptic.select(); setDoneSourceFilter(chip.id); }}
                            style={{
                              padding: "7px 14px", border: "none", borderRadius: 999, cursor: "pointer",
                              fontSize: 14, fontWeight: 600, fontFamily: "inherit",
                              display: "flex", alignItems: "center", gap: 6,
                              background: isActive ? chip.color : C.elevated,
                              color: isActive ? "#fff" : chip.color,
                              opacity: isActive ? 1 : 0.7,
                              transition: "all 0.15s",
                            }}
                          >
                            {chip.label}
                            {cnt > 0 && (
                              <span style={{
                                fontSize: 14, fontWeight: 700,
                                background: isActive ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.12)",
                                color: "#fff", padding: "2px 7px", borderRadius: 999,
                                ...tabular,
                              }}>{cnt}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                {buildDoneGroups(allOrders, doneSourceFilter).map(g => (
                  <DoneAccordion
                    key={g.purchaser}
                    group={g}
                    token={token}
                    onRunAction={runAction}
                    onSaveNote={saveNote}
                    onPurchaseDone={handlePurchaseDone}
                    onToggleFavorite={toggleFavorite}
                    onMoved={handleMoved}
                    exiting={exiting}
                  />
                ))}
              </>

            ) : searchMode === "spotlight" ? null : (
              allOrders.map((order, idx) => (
                <Fragment key={order.id}>
                  {filter === "AWAITING_LINK" && !query && idx === AWAITING_LINK_HEAD && (
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "2px 2px" }}>
                      <div style={{ flex: 1, height: 1, background: C.hairline }} />
                      <span style={{ fontSize: 14, color: C.textTertiary, whiteSpace: "nowrap" }}>
                        ⬆ свежие · ниже — с самых старых
                      </span>
                      <div style={{ flex: 1, height: 1, background: C.hairline }} />
                    </div>
                  )}
                  <OrderCard
                    order={order}
                    token={token}
                    onSettingsConsumed={() => setEditTarget(undefined)}
                    compact={!fullList}
                    showDetail={initialCode === order.wbCode}
                    openSettings={editTarget === order.id}
                    currentTab={query ? orderToTab(order) : isAttentionView ? "ATTENTION" : filter}
                    live={liveMap[gpLiveKey(order)]}
                    packDupIn={packDup.get(order.id) ?? null}
                    exiting={exiting.has(order.id)}
                    onRunAction={(action, reason) => runAction(order, action, reason)}
                    onSaveNote={(note) => saveNote(order.id, note)}
                    onPurchaseDone={() => handlePurchaseDone(order)}
                    onToggleFavorite={() => toggleFavorite(order)}
                    onTogglePriority={() => togglePriority(order)}
                    onMoved={() => handleMoved(order)}
                  />
                </Fragment>
              ))
            )}

            {liveResults}

            {data && page < data.pages && (
              <div ref={sentinelRef} style={{ minHeight: 1 }}>
                <button
                  className="twa-press"
                  onClick={loadMore}
                  disabled={loadingMore}
                  style={{
                    width: "100%",
                    background: "rgba(118,118,128,0.18)", border: "none", borderRadius: 12,
                    color: loadingMore ? C.textTertiary : C.textPrimary,
                    fontSize: 15, fontWeight: 500, padding: "14px",
                    cursor: loadingMore ? "default" : "pointer",
                    marginTop: 4, opacity: loadingMore ? 0.6 : 1,
                    letterSpacing: 0.1,
                  }}
                >
                  {loadingMore ? "Загрузка…" : `Показать ещё (${Math.max(0, data.total - allOrders.length)})`}
                </button>
              </div>
            )}
          </div>
        )}
        </>)}
      </div>

      {/* Шторка «Фильтры»: всё, что не является ежедневной работой. Ни одна
          вкладка из старого ряда чипов не исчезла — она переехала сюда. */}
      <BuyerDossierSheet
        token={token}
        name={dossierName}
        onClose={() => setDossierName(null)}
        onOpenOrder={(code) => { setDossierName(null); setQuery(code); }}
      />

      <FiltersSheet
        open={filtersOpen}
        active={sliceId === null ? filter : null}
        attention={isAttentionView}
        counts={data?.counts ?? {}}
        onPick={tab => { setFiltersOpen(false); selectSlice(tab); }}
        onAttention={() => { setFiltersOpen(false); setFilter("ALL"); setAllView("attention"); setNarrow({}); }}
        onClose={() => setFiltersOpen(false)}
      />

      {/* Выгрузка ID геймпассов текущей очереди (ручной выкуп) */}
      {exportOpen && (
        <GamepassExportSheet
          token={token}
          tab={filter}
          tabLabel={TAB_META[filter].label}
          rbx={filter === "BUYOUT" && data?.rbxSplit?.on && rbxView !== "all" ? rbxView : undefined}
          onClose={() => setExportOpen(false)}
        />
      )}

      {/* П4: модалка ручного создания заказа */}
      {createOpen && (
        <OrderSheet
          token={token}
          mode={createMode}
          initialGamepassUrl={createPrefill?.url}
          initialNick={createPrefill?.nick}
          initialAmount={createPrefill?.amount}
          onClose={() => { setCreateOpen(false); setCreatePrefill(null); }}
          onDone={() => {
            setCreateOpen(false);
            setCreatePrefill(null);
            setPage(1);
            fetchOrders(serverTab, query, 1, false);
            onActionDone?.();
          }}
        />
      )}
    </div>
  );
}

/* ───────────── Direct intents («⏳ Выбирают оплату») ─────────────
   Заявки прямых заказов из ботов. Клиент видит три кнопки: сайт / эквайринг /
   реквизиты. Пока он не выбрал, заявка висит здесь. Админ может проактивно
   отправить QR (СБП) или реквизиты текстом, либо отклонить. После выбора
   заявка превращается в заказ DIR-… (PAYMENT_PENDING/AWAITING_PAYMENT). */
function IntentCard({ intent, token, qrConfigured, onGone }: {
  intent: Intent;
  token: string;
  qrConfigured: boolean;
  onGone: (result: "consumed" | "rejected") => void;
}) {
  const [busy, setBusy] = useState<null | "qr" | "details" | "reject">(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsText, setDetailsText] = useState("");
  const [confirmReject, setConfirmReject] = useState(false);

  const platform: "tg" | "vk" | "—" = intent.user.tgId ? "tg" : intent.user.vkId ? "vk" : "—";
  const expectedPass = expectedGamepassPrice(intent.totalAmount);

  async function run(action: "send-qr" | "send-details" | "reject") {
    if (busy) return;
    setBusy(action === "send-qr" ? "qr" : action === "send-details" ? "details" : "reject");
    try {
      const r = await fetch("/api/twa/intents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action, intentId: intent.id,
          ...(action === "send-details" ? { details: detailsText.trim() } : {}),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        haptic.notify("error");
        toast(d.error ?? "Ошибка", "error");
        // 409/410 — заявку уже обработали из TG или она просрочена: убираем.
        if (r.status === 409 || r.status === 410) onGone("consumed");
        return;
      }
      haptic.notify("success");
      if (action === "reject") {
        toast(d.notified ? "Заявка отклонена, клиент уведомлён" : "Заявка отклонена (уведомление не доставлено)", "default");
        onGone("rejected");
      } else {
        const what = action === "send-qr" ? "QR отправлен" : "Реквизиты отправлены";
        toast(
          d.notified
            ? `✅ ${what} (${String(d.notified).toUpperCase()}) · заказ ${d.code}`
            : `⚠️ Заказ ${d.code} создан, но сообщение НЕ доставлено — напиши клиенту сам`,
          d.notified ? "success" : "error",
        );
        onGone("consumed");
      }
    } catch {
      haptic.notify("error");
      toast("Ошибка сети", "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="twa-glass-order" style={{
      background: C.card,
      borderRadius: 16,
      overflow: "hidden",
      boxShadow: SHADOW.card,
      border: `1px solid ${C.blue}33`,
    }}>
      <div style={{ padding: "14px 16px 0", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span style={{
            fontSize: 14, fontWeight: 800, color: "#fff",
            background: platform === "tg" ? "#229ED9" : platform === "vk" ? "#0077FF" : C.elevated,
            borderRadius: 5, padding: "4px 8px", flexShrink: 0,
          }}>
            {platform === "tg" ? "T" : platform === "vk" ? "V" : "—"}
          </span>
          <span
            onClick={e => { e.stopPropagation(); haptic.impact("light"); openContact(intent.user); }}
            style={{
              fontSize: 17, fontWeight: 600, color: "#7ec5ff", cursor: "pointer",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0,
            }}
          >
            {userShortName(intent.user)}
          </span>
          <span style={{
            fontSize: 14, fontWeight: 600, color: C.blue,
            background: `${C.blue}1c`, padding: "4px 9px",
            borderRadius: 999, flexShrink: 0, whiteSpace: "nowrap",
          }}>
            ⏳ заявка
          </span>
          {intent.prevOrders > 0 && (
            <span style={{
              fontSize: 14, fontWeight: 600, color: C.green,
              background: `${C.green}1c`, padding: "3px 8px",
              borderRadius: 999, flexShrink: 0, whiteSpace: "nowrap",
            }}>
              🔄 ×{intent.prevOrders}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 16, fontWeight: 500, color: ageColor(intent.createdAt), ...tabular }}>
            ⏱ {fmtAge(intent.createdAt)}
          </span>
          <span style={{ fontSize: 14, color: C.textTertiary }}>—</span>
          <span style={{ fontSize: 22, fontWeight: 700, color: C.textPrimary, ...tabular }}>
            {intent.totalAmount.toLocaleString("ru-RU")}
          </span>
          <span style={{ fontSize: 14, fontWeight: 600, color: C.accent }}>R$</span>
          <span style={{ fontSize: 16, fontWeight: 600, color: C.green, ...tabular }}>
            → {intent.rublePrice.toLocaleString("ru-RU")} ₽
          </span>
          {intent.bonus > 0 && (
            <span style={{ fontSize: 14, color: C.yellow }}>🎁 +{intent.bonus}</span>
          )}
        </div>
      </div>

      <div style={{ padding: "6px 16px 12px" }}>
        <DataRow icon="🎮" copyText={intent.robloxUsername}>
          <span style={{ fontWeight: 600 }}>{intent.robloxUsername}</span>
        </DataRow>
        <DataRow icon="🔗" copyText={intent.gamepassUrl}>
          <a
            href={intent.gamepassUrl}
            target="_blank" rel="noreferrer"
            onClick={e => e.stopPropagation()}
            style={{ color: C.blue }}
          >
            {intent.gamepassUrl.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}
          </a>
        </DataRow>
        {intent.parts && intent.parts.length > 1 ? (
          // Набор: каждая часть — отдельный выкуп со своей ценой пасса.
          <div style={{ fontSize: 14, color: C.textTertiary, padding: "2px 0 0 26px" }}>
            🧩 набор {intent.parts.map((part) => part.amount.toLocaleString("ru-RU")).join(" + ")} R$ ·{" "}
            {intent.parts.map((part) => `#${part.gamepassId}`).join(", ")} · выдать {intent.totalAmount.toLocaleString("ru-RU")} R$
          </div>
        ) : (
          <div style={{ fontSize: 14, color: C.textTertiary, padding: "2px 0 0 26px" }}>
            геймпасс ≈ {expectedPass.toLocaleString("ru-RU")} R$ · выдать {intent.totalAmount.toLocaleString("ru-RU")} R$
          </div>
        )}
      </div>

      {detailsOpen && (
        <div onClick={e => e.stopPropagation()} style={{
          padding: "10px 14px 4px",
          borderTop: `1px solid ${C.hairline}`,
          display: "flex", flexDirection: "column", gap: 8,
        }}>
          <textarea
            placeholder="Реквизиты (номер карты/телефона, банк)…"
            value={detailsText}
            onChange={e => setDetailsText(e.target.value)}
            rows={2}
            style={{
              background: "rgba(255,255,255,0.06)", border: "none", borderRadius: 10,
              color: C.textPrimary, fontSize: 15, lineHeight: 1.4,
              padding: "10px 12px", resize: "none", outline: "none",
              width: "100%", boxSizing: "border-box", fontFamily: "inherit",
            }}
          />
        </div>
      )}

      <div style={{ display: "flex", gap: 8, padding: "10px 14px 14px" }}>
        {!detailsOpen ? (
          <>
            <button className="twa-press" disabled={!!busy || !qrConfigured}
              title={qrConfigured ? undefined : "QR не загружен в БД"}
              onClick={() => run("send-qr")}
              style={{ flex: 2, padding: "13px", border: "none", borderRadius: 12, background: "rgba(10,132,255,0.14)", color: C.blue, fontSize: 15, fontWeight: 600, cursor: "pointer", opacity: busy || !qrConfigured ? 0.5 : 1 }}>
              {busy === "qr" ? "⏳…" : "📷 QR (СБП)"}
            </button>
            <button className="twa-press" disabled={!!busy}
              onClick={() => { setDetailsOpen(true); setConfirmReject(false); }}
              style={{ flex: 2, padding: "13px", border: "none", borderRadius: 12, background: "rgba(48,209,88,0.12)", color: C.green, fontSize: 15, fontWeight: 600, cursor: "pointer", opacity: busy ? 0.5 : 1 }}>
              💳 Реквизиты
            </button>
          </>
        ) : (
          <>
            <button className="twa-press" disabled={!!busy}
              onClick={() => { setDetailsOpen(false); setDetailsText(""); }}
              style={{ flex: 1, padding: "13px", border: "none", borderRadius: 12, background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer" }}>
              Отмена
            </button>
            <button className="twa-press" disabled={!!busy || !detailsText.trim()}
              onClick={() => run("send-details")}
              style={{ flex: 2, padding: "13px", border: "none", borderRadius: 12, background: C.accent, color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer", opacity: busy || !detailsText.trim() ? 0.5 : 1 }}>
              {busy === "details" ? "⏳…" : "Отправить клиенту"}
            </button>
          </>
        )}
        {!detailsOpen && (
          confirmReject ? (
            <button className="twa-press" disabled={!!busy}
              onClick={() => run("reject")}
              style={{ flexShrink: 0, padding: "13px 12px", border: "none", borderRadius: 12, background: C.red, color: "#fff", fontSize: 14, fontWeight: 700, cursor: "pointer", opacity: busy ? 0.5 : 1 }}>
              {busy === "reject" ? "⏳…" : "Точно?"}
            </button>
          ) : (
            <button className="twa-press" disabled={!!busy}
              onClick={() => { setConfirmReject(true); window.setTimeout(() => setConfirmReject(false), 3500); }}
              style={{ width: 44, flexShrink: 0, padding: "13px 0", border: `1px solid ${C.red}55`, borderRadius: 12, background: "transparent", color: C.red, fontSize: 18, cursor: "pointer", opacity: busy ? 0.5 : 1 }}>
              ✕
            </button>
          )
        )}
      </div>
    </article>
  );
}

function IntentsSection({ token, intents, qrConfigured, loading, onIntentGone }: {
  token: string;
  intents: Intent[];
  qrConfigured: boolean;
  loading: boolean;
  onIntentGone: (id: string, result: "consumed" | "rejected") => void;
}) {
  if (loading && intents.length === 0) return null;
  if (intents.length === 0) return null;
  return (
    <div style={{ padding: "12px 16px 0", display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 2px" }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: C.blue, whiteSpace: "nowrap" }}>
          ⏳ Заявки · выбирают оплату ({intents.length})
        </span>
        <div style={{ flex: 1, height: 1, background: C.hairline }} />
      </div>
      {intents.map(i => (
        <IntentCard
          key={i.id}
          intent={i}
          token={token}
          qrConfigured={qrConfigured}
          onGone={(result) => onIntentGone(i.id, result)}
        />
      ))}
    </div>
  );
}

/** Карточка ленты → цель для `OrderSheet`. Форма получает ровно то же, что ей
    отдаёт `manual-validate` при совпадении, поэтому путь «открыл ✏️» и путь
    «ввёл код в форме создания» приводят к одному состоянию. */
function orderToTarget(order: Order): MatchedOrder {
  return {
    orderId: order.id,
    wbCode: order.wbCode,
    status: order.status,
    amount: order.amount,
    robloxUsername: order.robloxUsername,
    gamepassUrl: order.gamepassUrl,
    isDirectOrder: order.isDirectOrder,
    unpaidDirect: isUnpaidDirect(order),
    heldAt: order.heldAt,
    heldReason: order.heldReason,
    editable: ["PENDING", "AWAITING_GAMEPASS", "ERROR", "REJECTED", "COMPLETED"].includes(order.status),
    client: order.user.username ? `@${order.user.username}`
      : order.user.name ?? (order.user.tgId ? `TG ${order.user.tgId}` : order.user.vkId ? `VK ${order.user.vkId}` : null),
    createdAt: order.createdAt,
    pendingAt: order.pendingAt,
    adminNote: order.adminNote,
    orderSource: order.orderSource,
  };
}

/* ── Шторка «Фильтры» ────────────────────────────────────────────────────────
   Один ряд срезов покрывает ежедневную работу; всё остальное живёт здесь и
   доступно в один тап. Список намеренно полный: вкладка, у которой сегодня
   ноль заказов, из ряда уходит, но из приложения — нет.
   ────────────────────────────────────────────────────────────────────────── */
function FiltersSheet({ open, active, attention, counts, onPick, onAttention, onClose }: {
  open: boolean;
  /** Активный фильтр из шторки; null — мы стоим в срезе. */
  active: FilterTab | null;
  attention: boolean;
  counts: Record<string, number>;
  onPick: (tab: FilterTab) => void;
  onAttention: () => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet open={open} onClose={onClose} ariaLabel="Фильтры заказов" className="twa-filter-sheet">
      <div className="twa-oc-menu-group">Разделы</div>
      {SHEET_FILTERS.map(id => {
        const meta = TAB_META[id];
        const count = (counts[id] ?? 0) + (id === "DIRECT" ? (counts.INTENTS ?? 0) : 0);
        return (
          <button
            key={id}
            type="button"
            className={`twa-oc-menu-row twa-press-sm${active === id && !attention ? " is-on" : ""}`}
            style={active === id && !attention ? { background: `${meta.color}1f`, color: meta.color } : undefined}
            onClick={() => { haptic.select(); onPick(id); }}
          >
            <span><i style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: meta.color }} /></span>
            <span>{meta.label}</span>
            <em>{count}</em>
          </button>
        );
      })}
      {(counts.ATTENTION ?? 0) > 0 && (
        <button
          type="button"
          className="twa-oc-menu-row twa-press-sm"
          style={attention ? { background: `${C.orange}1f`, color: C.orange } : undefined}
          onClick={() => { haptic.select(); onAttention(); }}
        >
          <span>⚠</span>
          <span>Требуют внимания</span>
          <em>{counts.ATTENTION ?? 0}</em>
        </button>
      )}
    </BottomSheet>
  );
}

/* ── Шапка среза ─────────────────────────────────────────────────────────────
   Сводка того среза, в котором вы стоите, на языке кассы главной. Пять полок
   сверху вниз по убыванию срочности: деньги → откуда → что мешает → что горит
   → как идёт день. Каждая строка кликабельна и сужает ленту под собой.

   Числа приходят с сервера (`/api/twa/orders` → `slices`), а не считаются по
   загруженной странице: лента идёт по 20 заказов, и сумма по странице врала бы
   ровно на длинной очереди — там, где на неё и смотрят.
   ────────────────────────────────────────────────────────────────────────── */

function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100;
  if (mod100 >= 11 && mod100 <= 14) return many;
  const d = mod100 % 10;
  return d === 1 ? one : d >= 2 && d <= 4 ? few : many;
}

function pluralOrders(n: number): string {
  const m = n % 100;
  if (m >= 11 && m <= 14) return "заказов";
  const d = n % 10;
  return d === 1 ? "заказ" : d >= 2 && d <= 4 ? "заказа" : "заказов";
}

const TILL_TONE: Record<SliceKey, string> = {
  BUYOUT: "",
  ERROR: " is-red",
  AWAITING_LINK: " is-amber",
  DONE: " is-quiet",
};

/** Цвет корзины возраста: первые две спокойные, последние две — тревожные. */
const AGE_BUCKET_COLOR = [C.green, C.green, C.orange, C.red];

function SliceTill({
  slice, tab, label, counts, today, narrow, onNarrow, onExport, exportable,
  collapsed, onToggleCollapsed, onRefresh, refreshing, updatedAt, onFindOldest,
}: {
  slice: OrderSlice;
  tab: FilterTab;
  label: string;
  counts: Record<string, number>;
  today: OrderSlicesPayload["today"];
  narrow: OrderNarrow;
  onNarrow: (patch: OrderNarrow) => void;
  onExport?: () => void;
  exportable: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  updatedAt: number | null;
  onFindOldest: () => void;
}) {
  const isLink = slice.key === "AWAITING_LINK";
  const isDone = slice.key === "DONE";
  const count = counts[tab] ?? slice.orders;

  const lanes = slice.lanes.filter(lane => lane.orders > 0);
  const blockers: { id: "regional" | "split" | "nogp"; tone: string; text: string }[] = [];
  if (slice.blocked.regional > 0)
    blockers.push({ id: "regional", tone: "is-red", text: `⛔ ${slice.blocked.regional} рег. цена при выкупе` });
  if (slice.blocked.splitPartial > 0)
    blockers.push({ id: "split", tone: "is-mute", text: `🧩 ${slice.blocked.splitPartial} разбит — куплены не все части` });
  if (slice.blocked.noGamepass > 0)
    blockers.push({ id: "nogp", tone: "is-amber", text: `👁 ${slice.blocked.noGamepass} без геймпасса` });

  const ageMax = Math.max(1, ...slice.age.buckets.map(b => b.count));
  const queueDelta = today.done - today.arrived;

  return (
    <section className={`twa-slice-till${TILL_TONE[slice.key]}${collapsed ? " is-collapsed" : ""}`}>
      <header className="twa-slice-head">
        <button type="button" className="twa-slice-head-main twa-press-sm" onClick={onToggleCollapsed}>
          <span>{label}</span>
          <b>{count} {pluralOrders(count)}</b>
          {collapsed
            ? <em>{isLink
                ? `${slice.stale} ${plural(slice.stale, "молчит", "молчат", "молчат")}${slice.unreached > 0 ? ` · ${slice.unreached} не дошло` : ""} `
                : slice.key !== "DONE" && slice.gross > 0 ? `${slice.gross.toLocaleString("ru-RU")} R$ · ` : ""}{!isLink && slice.age.oldestAt ? `старейший ${fmtAge(slice.age.oldestAt)} ` : ""}▾</em>
            : updatedAt && <em>обновлено {new Date(updatedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })} ▴</em>}
        </button>
        <button
          type="button"
          className="twa-till-refresh twa-press-sm"
          aria-label="Обновить сводку"
          disabled={refreshing}
          onClick={e => { e.stopPropagation(); haptic.select(); onRefresh(); }}
        >
          <RefreshCw size={15} className={refreshing ? "is-spinning" : ""} />
        </button>
      </header>

      {collapsed ? null : (
        <>
          {/* 1. Деньги. Крупно — грязные: столько спишется с донора. */}
          {isDone ? (
            <div className="twa-slice-figure">
              <strong>{today.done}<small>выкуплено</small></strong>
              <span>сегодня на <b>{today.doneSum.toLocaleString("ru-RU")} R$</b> чистыми</span>
            </div>
          ) : isLink ? (
            /* Число «молчат» — вход в работу: тап оставляет в ленте только их
               (раньше они лежали в хвосте «свежие сверху» и до них не доходили). */
            <button
              type="button"
              className={`twa-slice-figure twa-press-sm${narrow.blocked === "silent" ? " is-on" : ""}`}
              onClick={() => { haptic.select(); onNarrow({ blocked: narrow.blocked === "silent" ? null : "silent" }); }}
              style={{ background: "none", border: "none", padding: 0, textAlign: "left", color: "inherit", font: "inherit", cursor: "pointer" }}
            >
              <strong>{slice.stale}<small>{plural(slice.stale, "молчит", "молчат", "молчат")} ›</small></strong>
              <span>
                из <b>{slice.orders}</b> ждущих ссылку · бот отправил 3 из 3
                {/* Ноль напоминаний — не «ещё не время», а «не дошло ни одно»:
                    крон откатывает уровень при недоставке, и у недостижимого
                    покупателя счётчик стоит на нуле неделями. */}
                {slice.unreached > 0 && <> · <b style={{ color: C.red }}>{slice.unreached}</b> не дошло ни одно</>}
              </span>
            </button>
          ) : (
            <div className="twa-slice-figure">
              <strong>{slice.gross.toLocaleString("ru-RU")}<small>R$</small></strong>
              <span>грязными · <b>{slice.clean.toLocaleString("ru-RU")} R$</b> чистыми клиенту</span>
            </div>
          )}

          {/* 2. Откуда очередь. Ширина сегмента — доля робуксов, а не заказов. */}
          {lanes.length > 0 && (
            <>
              <div className="twa-lane-bar" aria-hidden="true">
                {lanes.map(lane => (
                  <i key={lane.id} style={{ flexGrow: Math.max(lane.gross, 1), background: LANE_META[lane.id].color, opacity: narrow.lane && narrow.lane !== lane.id ? 0.3 : 1 }} />
                ))}
              </div>
              <div className="twa-slice-legend">
                {lanes.map(lane => (
                  <button
                    key={lane.id}
                    type="button"
                    className={`twa-slice-chip twa-press-sm${narrow.lane === lane.id ? " is-on" : ""}`}
                    onClick={() => { haptic.select(); onNarrow({ lane: narrow.lane === lane.id ? null : lane.id }); }}
                  >
                    <i style={{ background: LANE_META[lane.id].color }} />
                    {LANE_META[lane.id].label}
                    <b>{lane.orders}</b>
                    <em>{lane.gross.toLocaleString("ru-RU")} R$</em>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* 3. Что мешает выкупить прямо сейчас. */}
          {!isDone && !isLink && slice.orders > 0 && (
            <div className="twa-slice-shelf">
              <div className="twa-slice-line">
                <span className="k">Готовы сейчас</span>
                <span className="v">{slice.ready}<small>из {slice.orders}</small></span>
                {blockers.length === 0 && <span className="tail">ничего не держит</span>}
              </div>
              {blockers.length > 0 && (
                <div className="twa-slice-flags">
                  {blockers.map(b => (
                    <button
                      key={b.id}
                      type="button"
                      className={`twa-slice-flag ${b.tone} twa-press-sm${narrow.blocked === b.id ? " is-on" : ""}`}
                      onClick={() => { haptic.select(); onNarrow({ blocked: narrow.blocked === b.id ? null : b.id }); }}
                    >{b.text}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* «Починить» — вместо препятствий причины: почти всё чинится кнопкой. */}
          {slice.key === "ERROR" && slice.reasons.length > 0 && (
            <div className="twa-slice-shelf">
              <div className="twa-slice-line">
                <span className="k">Причины</span>
                <span className="v">{slice.exportable}<small>чинятся возвратом</small></span>
              </div>
              <div className="twa-slice-flags">
                {slice.reasons.map(reason => (
                  <span key={reason.id} className="twa-slice-flag is-mute">{reason.label} {reason.count}</span>
                ))}
              </div>
            </div>
          )}

          {/* 4. Что горит: четыре корзины возраста и старейший заказ. */}
          {!isDone && slice.age.buckets.some(b => b.count > 0) && (
            <div className="twa-slice-shelf">
              <div className="twa-slice-line">
                <span className="k">Возраст</span>
                <span className="v" style={{ color: slice.age.overdue > 0 ? C.orange : undefined }}>
                  {slice.age.overdue}<small>{isLink ? "ждут > недели" : "ждут > 12 ч"}</small>
                </span>
                {slice.age.oldestCode && (
                  // Код и возраст переносятся ОДНИМ куском: разорванные, они
                  // оставляли висящую точку-разделитель в конце строки.
                  <button type="button" className="tail twa-press-sm" onClick={() => { haptic.select(); onFindOldest(); }}>
                    старейший{" "}
                    <b style={{ whiteSpace: "nowrap", color: ageColor(slice.age.oldestAt) }}>
                      {slice.age.oldestCode} · {fmtAge(slice.age.oldestAt)}
                    </b>
                  </button>
                )}
              </div>
              <div className="twa-slice-hist">
                {slice.age.buckets.map((bucket, i) => (
                  <button
                    key={bucket.id}
                    type="button"
                    className={`twa-press-sm${narrow.age === bucket.id ? " is-on" : ""}`}
                    disabled={bucket.count === 0}
                    onClick={() => { haptic.select(); onNarrow({ age: narrow.age === bucket.id ? null : bucket.id }); }}
                  >
                    <b>{bucket.count}</b>
                    <i style={{ height: Math.max(3, Math.round((bucket.count / ageMax) * 26)), background: `${AGE_BUCKET_COLOR[i]}b3` }} />
                    <em>{bucket.label}</em>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 5. Как идёт день: выкуплено против пришедшего и знак очереди.
              Только у очереди выкупа: `today` считает выкупленное и пришедшее
              в ОЧЕРЕДЬ, и под «Дожать» эта полка отвечала бы на вопрос,
              которого там никто не задаёт. */}
          {slice.key === "BUYOUT" && (
            <div className="twa-slice-shelf">
              <div className="twa-slice-line">
                <span className="k">Сегодня</span>
                <span className="v">{today.done}<small>выкуплено на {today.doneSum.toLocaleString("ru-RU")} R$</small></span>
                <span className="tail" style={{ color: queueDelta >= 0 ? C.green : C.orange }}>
                  очередь {queueDelta > 0 ? `−${queueDelta}` : queueDelta === 0 ? "вровень" : `+${-queueDelta}`}
                </span>
              </div>
              <div className="twa-slice-foot"><span>пришло <b>{today.arrived}</b></span></div>
            </div>
          )}

          {/* Подвал: номиналы очереди и выгрузка ID пачкой — при ручном выкупе
              список ID нужен целиком, а не по одному из карточек. */}
          {(slice.nominals.length > 0 || exportable) && (
            <div className="twa-slice-foot is-bordered">
              {slice.nominals.length > 0 && (
                <span>
                  Номиналы:{" "}
                  {slice.nominals.map(n => (
                    <button
                      key={n.amount}
                      type="button"
                      className={`twa-slice-nominal twa-press-sm${narrow.amount === n.amount ? " is-on" : ""}`}
                      onClick={() => { haptic.select(); onNarrow({ amount: narrow.amount === n.amount ? null : n.amount }); }}
                    >{n.amount}×{n.count}</button>
                  ))}
                </span>
              )}
              {exportable && onExport && (
                <button type="button" className="twa-slice-export twa-press-sm" onClick={() => { haptic.impact("light"); onExport(); }}>
                  ⇩ Выгрузить ID <b>{slice.exportable}</b>
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
function EmptyState({ filter, query, attention, onShowAll }: {
  filter: FilterTab;
  query: string;
  attention?: boolean;
  onShowAll?: () => void;
}) {
  if (query) {
    return (
      <div style={{ padding: 48, textAlign: "center", color: C.textSecondary }}>
        <div style={{ fontSize: 36, marginBottom: 10 }}>🔎</div>
        <div style={{ fontSize: 16, marginBottom: 4 }}>Ничего не нашлось</div>
        <div style={{ fontSize: 14, color: C.textTertiary }}>
          Попробуй ник Roblox, @username, WB-код или ID
        </div>
      </div>
    );
  }
  if (attention) {
    return (
      <div style={{ padding: 48, textAlign: "center", color: C.textSecondary }}>
        <div style={{ fontSize: 36, marginBottom: 10 }}>✅</div>
        <div style={{ fontSize: 16, marginBottom: 4 }}>Всё под контролем</div>
        <div style={{ fontSize: 14, color: C.textTertiary, marginBottom: 18 }}>
          Ничего не требует внимания
        </div>
        {onShowAll && (
          <button
            className="twa-press-sm"
            onClick={onShowAll}
            style={{
              background: "rgba(118,118,128,0.18)", border: "none", borderRadius: 10,
              color: C.accent, fontSize: 15, fontWeight: 600,
              padding: "10px 18px", cursor: "pointer",
            }}
          >
            Все заказы →
          </button>
        )}
      </div>
    );
  }
  const labels: Record<FilterTab, string> = {
    WORK: "В работе пока ничего нет",
    ALL: "Заказов пока нет",
    BUYOUT: "Нет заказов к выкупу",
    DIRECT: "Нет прямых заказов",
    NEW: "Нет новых заказов",
    ERROR: "Нет ошибок",
    AWAITING_LINK: "Все оформили заказы",
    STALE_LINK: "Никто не молчит — бот ещё пишет всем, кто ждёт ссылку",
    DONE: "Нет выкупленных заказов",
    REJECTED: "Нет отменённых заказов",
    FAVORITES: "Нет избранных",
    ATTENTION: "Ничего не требует внимания",
    HELD: "Замороженных заказов нет",
    FLAGGED: "Пометок нет — всё решено",
  };
  return (
    <div style={{ padding: 48, textAlign: "center", color: C.textSecondary }}>
      <div style={{ fontSize: 36, marginBottom: 10 }}>📋</div>
      <div style={{ fontSize: 16 }}>{labels[filter]}</div>
    </div>
  );
}

function Skeleton() {
  return (
    <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 11 }}>
      {[100, 100, 100, 100].map((h, i) => (
        <div key={i} style={{
          background: C.card, borderRadius: 16, height: h,
          animation: "pulse 1.5s ease-in-out infinite",
          boxShadow: SHADOW.card,
        }} />
      ))}
      <style>{`@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.45}}`}</style>
    </div>
  );
}

/**
 * 🧺 Корзина WB (01.11.2026): «1/2» — заказ из покупки нескольких карточек;
 * жёлтое «2 аккаунта» — у соседей разные ники, при выкупе не перепутать.
 */
function BasketChips({ risk }: { risk?: { basket?: { index: number; total: number; siblings: Array<{ code: string | null; nick: string | null; cancelled: boolean }> } | null } | null }) {
  const b = risk?.basket;
  const label = b ? basketLabel(b, b.siblings.filter(s => !s.cancelled).map(s => s.nick)) : null;
  if (!b || !label) return null;
  const others = b.siblings.filter((s, i) => i + 1 !== b.index).map(s => `${s.code ?? "без кода"}${s.nick ? ` · ${s.nick}` : ""}${s.cancelled ? " · отменён" : ""}`);
  return (
    <>
      <span className="twa-oc-prio" style={{ color: C.teal, background: `${C.teal}1f` }} title={`Покупка из ${b.total} заказов. Соседние: ${others.join("; ")}`}>{label.text}</span>
      {label.twoAccounts && <span className="twa-oc-prio" style={{ color: C.yellow, background: `${C.yellow}1f` }} title="У заказов корзины разные ники Roblox">2 аккаунта</span>}
    </>
  );
}


/* ── 🏷 Пометки перед выкупом (11.11.2026) ────────────────────────────────────
   Пометка не блокирует выкуп, но и не пропускает его молча: одно
   подтверждение, после которого пометки гаснут как «договорились». */
async function confirmFlags(order: Order, token: string): Promise<boolean> {
  const text = flagsConfirmText(order);
  if (!text) return true;
  if (!window.confirm(text)) return false;
  await fetch("/api/twa/orders", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "ack-flag", orderId: order.id }),
  }).catch(() => undefined);
  return true;
}

const SIGNAL_COLOR: Record<string, string> = {
  ice: ICE, orange: C.orange, yellow: C.yellow, red: C.red, green: C.green, muted: C.textTertiary,
  blue: C.blue, accent: C.accent, pink: C.pink, purple: C.accent,
};

/** Слово состояния в верхней строке карточки: «возврат открыт», «заморожен». */
function StateWordTwa({ order }: { order: Order }) {
  const w = orderStateWord(order);
  if (!w || order.heldAt) return null;
  const c = SIGNAL_COLOR[w.tone] ?? C.orange;
  return <span style={{ color: c, fontSize: 14, fontWeight: 650, whiteSpace: "nowrap" }}>{w.text}</span>;
}

/** Под ником: заметка человека, иначе слова покупателя. Одна строка. */
/** 🧾 Строка «у клиента» в ленте (14.12.2026): в чём затык, иначе что дальше —
 * из ядра снимка; у выкупленного — дни в Pending и ответ клиента. */
function ClientLineTwa({ order }: { order: Order }) {
  const completed = order.status === "COMPLETED" ? robuxView(order as unknown as BuyoutOrderInput) : null;
  const text = completed?.line ?? order.clientLine?.focus ?? null;
  if (!text) return null;
  const bad = completed ? completed.ring.kind === "none" : !!order.clientLine?.problem;
  return (
    <span style={{ display: "block", color: bad ? C.orange : C.textSecondary, fontSize: 14, lineHeight: 1.35, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
      {text}
    </span>
  );
}

function HeadlineTwa({ order }: { order: Order }) {
  const text = orderHeadline(order);
  if (!text) return null;
  return (
    <span style={{ display: "block", color: C.textSecondary, fontSize: 14, lineHeight: 1.35, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
      {text}
    </span>
  );
}

/** «Сейчас»: можно ли выкупать, почему, что сделать — и заметка. */
function NowCard({ order, onUnhold, onAck }: { order: Order; onUnhold: () => void; onAck: (flag: string) => void }) {
  const now = orderNow(order);
  if (!now) return null;
  const c = SIGNAL_COLOR[now.tone] ?? C.textTertiary;
  return (
    <div style={{ padding: 16, borderRadius: 18, background: `${c}17` }}>
      {now.title && (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: c, flexShrink: 0 }} />
          <strong style={{ fontSize: 16, fontWeight: 650, flex: 1 }}>{now.title}</strong>
          {now.action && (
            <button className="twa-press-sm"
              onClick={e => { e.stopPropagation(); if (now.action!.kind === "unhold") onUnhold(); else if (now.action!.kind === "ack") onAck(now.action!.flag); }}
              style={{ height: 34, padding: "0 13px", border: "none", borderRadius: 10, background: `${c}33`, color: c, fontSize: 14, fontWeight: 650, cursor: "pointer" }}>
              {now.actionLabel}
            </button>
          )}
        </div>
      )}
      {now.sub && <div style={{ margin: "6px 0 0 18px", color: C.textSecondary, fontSize: 14, lineHeight: 1.4 }}>{now.sub}</div>}
      {now.quote && <Quote text={now.quote} style={{ margin: "10px 0 0 18px" }} />}
      {now.note && (
        <div style={{ margin: now.title ? "10px 0 0 18px" : 0 }}>
          <div style={{ fontSize: 15, lineHeight: 1.45, color: C.textPrimary }}>{now.note.text}</div>
          {now.note.meta && <div style={{ marginTop: 4, fontSize: 14, color: C.textTertiary }}>{now.note.meta}</div>}
        </div>
      )}
    </div>
  );
}

function Quote({ text, style }: { text: string; style?: React.CSSProperties }) {
  return (
    <div style={{ paddingLeft: 11, borderLeft: `2px solid ${C.orange}`, color: C.textPrimary, fontSize: 15, lineHeight: 1.45, overflowWrap: "anywhere", ...style }}>
      «{text}»
    </div>
  );
}

/** Лента заказа: поле заметки и хроника. Сырой текст — за «Править текстом». */
function OrderFeedTwa({ order, journey, onAdd, onSaveRaw }: {
  order: Order;
  /** Шаги пути покупателя — тогда это «Хронология», а не только лента заметок. */
  journey?: ChronologyJourneyItem[];
  onAdd: (text: string) => Promise<ActionResult>;
  onSaveRaw: (note: string) => Promise<ActionResult>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [raw, setRaw] = useState(false);
  const [all, setAll] = useState(false);
  const full = journey ? orderChronology(orderFeed(order), journey) : collapseFeed(orderFeed(order));
  const entries = all ? full : full.slice(0, 8);
  async function submit() {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    const res = await onAdd(value);
    setBusy(false);
    if (res.ok) setText("");
    else toast(res.error ?? "Не сохранилось", "error");
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }} onClick={e => e.stopPropagation()}>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={text} disabled={busy} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }}
          placeholder="Добавить заметку…" aria-label="Добавить заметку"
          style={{ flex: 1, minWidth: 0, height: 44, padding: "0 14px", border: "none", borderRadius: 13, background: "rgba(255,255,255,0.07)", color: C.textPrimary, fontSize: 15, outline: "none", fontFamily: "inherit" }} />
        {text.trim() && (
          <button className="twa-press-sm" onClick={() => void submit()} disabled={busy}
            style={{ height: 44, padding: "0 14px", border: "none", borderRadius: 13, background: C.accent, color: "#160f2b", fontSize: 15, fontWeight: 650, cursor: "pointer" }}>
            {busy ? "…" : "Готово"}
          </button>
        )}
      </div>
      {entries.map(e => (
        <div key={e.key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 15, lineHeight: 1.4 }}>
            <span style={{ flex: "1 1 55%", color: e.weight === "dim" ? C.textSecondary : C.textPrimary, minWidth: 0, overflowWrap: "anywhere" }}>{e.text}</span>
            {e.meta && <span style={{ flex: "0 1 auto", maxWidth: "45%", color: C.textTertiary, fontSize: 14, textAlign: "right", overflowWrap: "anywhere" }}>{e.meta}</span>}
          </div>
          {e.quote && <Quote text={e.quote} />}
        </div>
      ))}
      {full.length > entries.length && (
        <button onClick={() => setAll(true)}
          style={{ alignSelf: "flex-start", padding: 0, border: "none", background: "none", color: C.accent, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
          Ещё {full.length - entries.length}
        </button>
      )}
      <button onClick={() => setRaw(v => !v)}
        style={{ alignSelf: "flex-start", padding: 0, border: "none", background: "none", color: C.textTertiary, fontSize: 14, cursor: "pointer" }}>
        {raw ? "Скрыть текст" : "Править текстом"}
      </button>
      {raw && <NotesEditor order={order} onSave={onSaveRaw} />}
    </div>
  );
}
