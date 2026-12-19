import type { RbxrubyRowMark, RbxrubySplitCounts } from "@/lib/rbxruby-view";
import type { JourneyEventRow } from "@/lib/buyer-journey";
import type { OrderSlicesPayload, SliceKey } from "@/lib/order-slices";
import type { Tone } from "@/lib/order-presentation";
import type { BuyoutOrderInput } from "@/lib/buyout-summary";
import type { HoldKind } from "@/lib/hold-kinds-meta";
import type { OrderRisk } from "@/lib/order-risk-types";
import { vkCommunityDialogUrl } from "../../../../bots/shared/vk-links";

/** Заказ в том виде, в котором его отдаёт `/api/admin/orders`. */
export interface AdminOrder {
  id: string;
  /** ✋/🤖 «К выкупу»: выкупит RBXRUBY сам (`auto`) или только руками — и почему (30.11.2026). */
  rbx?: RbxrubyRowMark;
  amount: number;
  status: string;
  platform: string;
  wbCode: string;
  publicOrderId?: string | null;
  gamepassUrl: string | null;
  gamepassId?: string | null;
  splitGamepasses?: { id: string; gamepassId: string; amount: number; position: number; chargedPrice: number | null; purchasedAt: string | null }[];
  rejectionReason: string | null;
  adminNote: string | null;
  buyoutErrorCode: string | null;
  heldAt: string | null;
  heldReason: string | null;
  /** Отзыв и покупатель WB (30.10.2026). */
  risk?: OrderRisk | null;
  /** 📣 Писал в поддержку за неделю (16.11.2026) — блок и «Ответ клиенту» только тогда. */
  contact?: import("@/lib/order-contact").OrderContactSummary | null;
  heldBy: string | null;
  /** 🛡 Разморожен админом вручную (11.11.2026) — автоматика не морозит. */
  manualReleaseAt?: string | null;
  manualReleaseBy?: string | null;
  /** 🏷 Пометки (11.11.2026) — `OrderFlag[]` из bots/shared/order-flags. */
  flags?: unknown;
  flaggedAt?: string | null;
  /** ⚡ Поднят руками наверх очереди («выкупать первым»). Поверх статуса. */
  priorityAt?: string | null;
  priorityBy?: string | null;
  /** 🔁 Перевыкуп: был выкуплен, но не дошёл — вернули в очередь первым. */
  rebuyAt?: string | null;
  rebuyReason?: string | null;
  rebuyBy?: string | null;
  isDirectOrder: boolean;
  isFavorite: boolean;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
  pendingAt: string | null;
  /** ⏱ Стал выкупаемым (пришёл пасс/ключ) — граница «у покупателя» / «у нас» (30.11.2026). */
  readyAt?: string | null;
  completedAt?: string | null;
  /** Кто нажал «Выкуплено» (у автовыкупа пусто — там `purchaserUsername`). */
  completedBy?: string | null;
  /** Факты о выкупе из журнала (списано, опрос, обращения) — 27.10.2026. */
  buyoutFacts?: BuyoutOrderInput["buyoutFacts"];
  remindersSent?: number | null;
  robloxUsername: string | null;
  probableNick: string | null;
  probableNickAt?: string | null;
  /** 🧭 События пути покупателя (до 12 последних) — только у незакрытых. */
  journeyEvents?: JourneyEventRow[];
  /** 🧾 Строка «у клиента» для списка (14.12.2026) — из ядра снимка, только у незакрытых. */
  clientLine?: { focus: string; problem: boolean } | null;
  purchaserUsername: string | null;
  orderSource: string;
  reviewStatus?: "PENDING" | "SUBMITTED" | null;
  vkUnreachable?: boolean | null;
  gpWatchDeclinedAt?: string | null;
  saleAmountKopecks?: number | null;
  paymentAttempts?: { status: string; amountKopecks: number; refundedAmountKopecks: number }[];
  user: {
    tgId: string | null;
    vkId: string | null;
    name: string | null;
    username: string | null;
    balance?: number | null;
    reviewBonusGrantedAt?: string | null;
  };
}

export interface OrdersResponse {
  orders: AdminOrder[];
  total: number;
  page: number;
  pages: number;
  counts: Record<string, number> | null;
  sums: Record<string, number> | null;
  oldest: Record<string, string | null> | null;
  slices: OrderSlicesPayload | null;
  /** Подвкладки «Заморожены» по причине (30.10.2026). */
  heldKinds?: Record<HoldKind, number> | null;
  /** ✋/🤖 Сколько в «К выкупу» руками и сколько выкупит RBXRUBY (30.11.2026). */
  rbxSplit?: RbxrubySplitCounts | null;
}

export interface LiveCheck {
  isForSale?: boolean | null;
  livePrice?: number | null;
  priceMismatch?: boolean | null;
  expected?: number | null;
  sellerName?: string | null;
  /** Код заказа, в котором этот пасс уже выкуплен. */
  reusedIn?: string | null;
  checkedAt?: number;
}

export type Narrow = {
  lane?: string | null;
  age?: string | null;
  amount?: number | null;
  blocked?: string | null;
  held?: HoldKind | null;
};

/** Тон → цвет тёмной оболочки админки. Один словарь на все экраны заказов. */
export const TONE_COLOR: Record<Tone, string> = {
  green: "var(--o-green)",
  yellow: "var(--o-yellow)",
  orange: "var(--o-orange)",
  red: "var(--o-red)",
  blue: "var(--o-blue)",
  ice: "var(--o-ice)",
  accent: "var(--o-accent)",
  muted: "var(--o-muted)",
  pink: "var(--o-pink)",
  purple: "var(--o-purple)",
};

export const SLICE_META: { key: SliceKey; label: string; tone: Tone; hint: string }[] = [
  { key: "BUYOUT", label: "Выкупить", tone: "green", hint: "деньги получены, пасс есть — ждёт покупки робуксов" },
  { key: "ERROR", label: "Починить", tone: "red", hint: "выкуп сорвался, почти всё чинится одной кнопкой" },
  { key: "AWAITING_LINK", label: "Дожать", tone: "yellow", hint: "покупатель не прислал ссылку на геймпасс" },
  { key: "DONE", label: "История", tone: "muted", hint: "закрытые заказы" },
];

/** Всё, что не является ежедневной работой, — в шторке фильтров. */
export const EXTRA_TABS: { key: string; label: string }[] = [
  { key: "ALL", label: "Все" },
  { key: "WORK", label: "В работе" },
  { key: "NEW", label: "Новые" },
  { key: "DIRECT", label: "Прямые" },
  { key: "FAVORITES", label: "Избранное" },
  { key: "ATTENTION", label: "Требуют внимания" },
  { key: "STALE_LINK", label: "🫥 Молчат" },
  { key: "FLAGGED", label: "🏷 С пометками" },
  { key: "HELD", label: "Заморожены" },
  { key: "REJECTED", label: "Отменены" },
];

export const money = (kopecks: number | null | undefined): string =>
  typeof kopecks === "number"
    ? new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(kopecks / 100)
    : "—";

export const rub = (kopecks: number | null | undefined): string => money(kopecks);

export const num = (value: number): string => value.toLocaleString("ru-RU");

/** ID геймпасса из ссылки — то, что вставляется в донора. */
export function gamepassIdOf(order: Pick<AdminOrder, "gamepassUrl" | "gamepassId">): string | null {
  if (order.gamepassId) return String(order.gamepassId);
  const match = order.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/);
  return match ? match[1] : null;
}

/** Все ID заказа: у разбитого — по одному на часть. */
export function gamepassIdsOf(order: AdminOrder): string[] {
  const parts = order.splitGamepasses ?? [];
  if (parts.length > 0) return parts.map(part => String(part.gamepassId));
  const single = gamepassIdOf(order);
  return single ? [single] : [];
}

export function clientLabel(order: AdminOrder): string {
  const name = order.user?.name?.trim();
  const username = order.user?.username?.trim();
  if (name && username) return `${name} · @${username}`;
  if (name) return name;
  if (username) return `@${username}`;
  if (order.user?.tgId) return `TG ${order.user.tgId}`;
  if (order.user?.vkId) return `VK ${order.user.vkId}`;
  return "Клиент не привязан";
}

/** Ссылка в мессенджер клиента — «написать» без выхода из админки. */
export function contactHref(order: AdminOrder): string | null {
  if (order.user?.username) return `https://t.me/${order.user.username}`;
  if (order.user?.vkId) return vkCommunityDialogUrl(order.user.vkId);
  return null;
}

export function copyText(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    return;
  }
  fallbackCopy(text);
}

function fallbackCopy(text: string): void {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  el.select();
  try { document.execCommand("copy"); } catch { /* буфер недоступен — молчим */ }
  document.body.removeChild(el);
}
