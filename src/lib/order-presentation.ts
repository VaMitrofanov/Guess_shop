/* ─────────────────────────────────────────────────────────────────────────────
   Как заказ выглядит — одно правило на TWA и на сайт.

   До В3 логика «какой у заказа бейдж, какое главное действие и что написано в
   строке-флаге» жила единственной копией внутри `OrdersScreen` (TWA). Когда тот
   же цикл выкупа появился на сайте, копия неизбежно бы разошлась: один экран
   предлагал бы «Выкуплено» там, где второй — «Вернуть».

   Модуль намеренно чистый: ни prisma, ни react, ни цветов. Он возвращает
   ТОН («green», «red», …), а каждый экран красит тон своей палитрой — тёмной
   TWA или токенами `--rb-*` сайта. Это единственный способ держать одно правило
   в двух разных цветовых мирах.
   ───────────────────────────────────────────────────────────────────────── */

import { expectedGamepassPrice } from "@/lib/purchase-guard";
import { AWAITING_SCHEDULE } from "../../bots/shared/buyer-reminders";

/** Напоминаний в расписании — 4 с 12.09.2026 (`bots/shared/buyer-reminders.ts`);
 * дожимать руками зовём после третьего, как и раньше. */
const REMINDERS_TOTAL = AWAITING_SCHEDULE.length;
const REMINDERS_PUSH_AT = REMINDERS_TOTAL - 1;

/** `pink` — 🔁 перевыкуп: оранжевый уже значит «Авито», розовым не помечено ничего. */
export type Tone = "green" | "yellow" | "orange" | "red" | "blue" | "ice" | "accent" | "muted" | "pink" | "purple";

/** Минимум, который presentation-функции обязаны знать о заказе. */
export interface PresentableOrder {
  amount: number;
  status: string;
  wbCode: string;
  gamepassUrl: string | null;
  splitGamepasses?: { purchasedAt: string | null }[] | null;
  heldAt: string | null;
  heldReason?: string | null;
  /** 🔁 Был выкуплен, но не дошёл — вернули в очередь (см. `buildRebuyData`). */
  rebuyAt?: string | null;
  rebuyReason?: string | null;
  isDirectOrder: boolean;
  isFavorite?: boolean;
  orderSource: string;
  buyoutErrorCode: string | null;
  createdAt: string;
  pendingAt: string | null;
  /** ⏱ Стал выкупаемым (пришёл пасс/ключ) — граница «у покупателя» / «у нас» (30.11.2026). */
  readyAt?: string | null;
  completedAt?: string | null;
  robloxUsername: string | null;
  gpWatchDeclinedAt?: string | null;
  remindersSent?: number | null;
  vkUnreachable?: boolean | null;
  user?: { vkId?: string | null } | null;
}

/** Результат живой проверки геймпасса (`gp-live-check`). */
interface GpLive {
  isForSale?: boolean | null;
  livePrice?: number | null;
  priceMismatch?: boolean | null;
  expected?: number | null;
  /** Код заказа, в котором этот пасс уже выкуплен. */
  reusedIn?: string | null;
}

/** Грязные робуксы: цена пасса, которая спишется с донора. */
export const grossOf = (amount: number): number => expectedGamepassPrice(amount);

/* ── Робуксы после выкупа ────────────────────────────────────────────────────
   Срока разблокировки больше нет (26.10.2026): Roblox стал держать Pending
   дольше 7 дней, и названная дата рождала обращения. Клиенту и админу говорим
   одно — робуксы в Pending, с нашей стороны всё, дальше решает Roblox.
   ────────────────────────────────────────────────────────────────────────── */

/** Дата словами («24 октября», МСК) — одинаково в боте, в алерте и на экране. */
export function fmtUnlockDate(d: Date): string {
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Moscow" });
}

/* ── Возраст ─────────────────────────────────────────────────────────────────
   Шкала считает от «сколько это ждёт человека»: до двух часов — норма рабочего
   ритма, до полусуток — стоит посмотреть, до суток — уже плохо, дальше красное.
   Пороги названы здесь один раз: по ним красятся и карточка TWA, и строка сайта.
   ────────────────────────────────────────────────────────────────────────── */

export function fmtAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  const mins = (Date.now() - new Date(iso).getTime()) / 60_000;
  if (mins < 1) return "< 1 мин";
  if (mins < 60) return `${Math.round(mins)} мин`;
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days === 0) return `${hours}ч`;
  const rest = hours % 24;
  return rest > 0 ? `${days}д ${rest}ч` : `${days}д`;
}

export function ageTone(iso: string | null | undefined): Tone {
  if (!iso) return "muted";
  const mins = (Date.now() - new Date(iso).getTime()) / 60_000;
  if (mins < 120) return "green";
  if (mins < 720) return "yellow";
  if (mins < 1440) return "orange";
  return "red";
}

/**
 * Возраст, относящийся к делу: в очереди выкупа — с момента, когда заказ стал
 * выкупаемым (`readyAt`; его не сбрасывают «Вернуть в очередь» и «Не дошло»),
 * без него — с попадания в очередь (`pendingAt`).
 */
export function ageBasis(order: Pick<PresentableOrder, "status" | "pendingAt" | "createdAt" | "readyAt">): string {
  return ["PENDING", "IN_PROGRESS"].includes(order.status) && (order.readyAt || order.pendingAt)
    ? (order.readyAt || order.pendingAt)!
    : order.createdAt;
}

/* ── Два времени ожидания (30.11.2026, владелец: «кольцо в эстафете») ─────────
   У заказа две части пути: у покупателя — от появления в базе до момента, когда
   пришёл пасс или ключ (`readyAt`), и у нас — от этого момента до сейчас (или до
   выкупа). Первая — серая и тихая, вторая — цветная, цвет по той же шкале, что
   `ageTone`. Пасса ещё нет — мяч у покупателя: пунктир без срочного цвета.
   ────────────────────────────────────────────────────────────────────────── */

export type WaitState = "ours" | "client" | "done" | "none";
export interface WaitSplit {
  /** `done` — выкуплен: зелёное замкнутое кольцо с галочкой (01.12.2026). */
  state: WaitState;
  /** Сколько у покупателя, мс (для `client` — до сейчас). */
  clientMs: number;
  /** Сколько у нас, мс; null — пасса ещё нет. */
  oursMs: number | null;
  /** Доля «у нас» на кольце и волоске, % — не меньше 15 и не больше 85, чтобы читались обе части. */
  oursShare: number;
  tone: Tone;
  createdAt: string;
  readyAt: string | null;
  /** Когда выкуплен (только у `done`). */
  doneAt: string | null;
}

/** Компактно для кольца: «<1м», «50м», «5ч», «1д 3ч», с трёх суток — «12д». */
export function fmtSpan(ms: number): string {
  const mins = Math.max(0, ms) / 60_000;
  if (mins < 1) return "<1м";
  if (mins < 60) return `${Math.floor(mins)}м`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}ч`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return days >= 3 || rest === 0 ? `${days}д` : `${days}д ${rest}ч`;
}

function toneOfMs(ms: number): Tone {
  const mins = ms / 60_000;
  if (mins < 120) return "green";
  if (mins < 720) return "yellow";
  if (mins < 1440) return "orange";
  return "red";
}

export const READY_STATUSES = ["PENDING", "IN_PROGRESS", "ERROR"];

export function waitSplit(
  order: Pick<PresentableOrder, "status" | "createdAt" | "pendingAt" | "readyAt" | "completedAt">,
  now: number = Date.now(),
): WaitSplit {
  const created = new Date(order.createdAt).getTime();
  const readyIso = order.readyAt || order.pendingAt || null;
  const ready = readyIso ? Math.max(created, new Date(readyIso).getTime()) : null;
  const base = { createdAt: order.createdAt, readyAt: readyIso, doneAt: order.status === "COMPLETED" ? order.completedAt ?? null : null };
  const share = (client: number, ours: number) => {
    const total = client + ours;
    const raw = total > 0 ? (ours / total) * 100 : 50;
    return Math.round(Math.min(85, Math.max(15, raw)));
  };
  if (order.status === "AWAITING_GAMEPASS") {
    return { ...base, readyAt: null, state: "client", clientMs: now - created, oursMs: null, oursShare: 0, tone: "muted" };
  }
  if (READY_STATUSES.includes(order.status) && ready !== null) {
    const clientMs = ready - created;
    const oursMs = now - ready;
    return { ...base, state: "ours", clientMs, oursMs, oursShare: share(clientMs, oursMs), tone: toneOfMs(oursMs) };
  }
  if (order.status === "COMPLETED" && ready !== null && order.completedAt) {
    const clientMs = ready - created;
    const oursMs = Math.max(0, new Date(order.completedAt).getTime() - ready);
    return { ...base, state: "done", clientMs, oursMs, oursShare: share(clientMs, oursMs), tone: "green" };
  }
  /* Выкупленный без отметки «стал нашим» (старые заказы) — всё равно «готово»:
     зелёное кольцо с галочкой ищут глазами в ленте (владелец, 01.12.2026). */
  if (order.status === "COMPLETED") {
    return { ...base, readyAt: null, state: "done", clientMs: 0, oursMs: null, oursShare: 100, tone: "green" };
  }
  return { ...base, state: "none", clientMs: now - created, oursMs: null, oursShare: 0, tone: "muted" };
}

/* ── Ещё два вида колец (01.12.2026, «кольца везде») ─────────────────────────
   «Сутки» — ждёт нас, а передачи мяча не было (код оплачен, ВК ждёт ответа):
   дуга замыкается за 24 часа — ровно когда цвет становится красным.
   «Отсчёт» — сколько осталось до срока: дуга тает, время вышло — красное
   замкнутое кольцо с минусом. Цвет — по остатку, а не по прошедшему.
   ────────────────────────────────────────────────────────────────────────── */

const DAY_MS = 86_400_000;

export interface SpanView {
  ms: number;
  /** Доля суток на дуге, % (не меньше 3, чтобы дуга была видна). */
  share: number;
  tone: Tone;
}

export function spanView(sinceIso: string | null | undefined, now: number = Date.now()): SpanView | null {
  if (!sinceIso) return null;
  const ms = Math.max(0, now - new Date(sinceIso).getTime());
  return { ms, share: Math.round(Math.min(100, Math.max(3, (ms / DAY_MS) * 100))), tone: toneOfMs(ms) };
}

export interface CountdownView {
  /** Сколько осталось, мс; меньше нуля — срок прошёл. */
  leftMs: number;
  /** Доля остатка на дуге, %; 100 у просроченного (кольцо замкнуто). */
  share: number;
  over: boolean;
  tone: Tone;
}

/** `startIso` — когда отсчёт начался (без него окно — сутки до срока). */
export function countdownView(
  dueIso: string | null | undefined,
  startIso: string | null | undefined,
  now: number = Date.now(),
): CountdownView | null {
  if (!dueIso) return null;
  const due = new Date(dueIso).getTime();
  const start = startIso ? new Date(startIso).getTime() : due - DAY_MS;
  const total = Math.max(60_000, due - start);
  const leftMs = due - now;
  if (leftMs < 0) return { leftMs, share: 100, over: true, tone: "red" };
  const share = Math.round(Math.min(100, Math.max(3, (leftMs / total) * 100)));
  return { leftMs, share, over: false, tone: share > 50 ? "green" : share > 25 ? "yellow" : "orange" };
}

/** Какое кольцо нарисовать у полосы/плитки — чистые данные для экранов. */
export type RingSpec =
  | { kind: "span"; since: string }
  | { kind: "relay"; status: string; createdAt: string; since: string };

/** «54м», «1д 3ч», просрочено — «−2ч». */
export const fmtLeft = (ms: number): string => (ms < 0 ? `−${fmtSpan(-ms)}` : fmtSpan(ms));

/* ── Бейдж состояния ─────────────────────────────────────────────────────── */

/** Метка перевыкупа видна, пока заказ снова не закрыт: дальше она — история. */
function isRebuyQueued(order: Pick<PresentableOrder, "status">): boolean {
  return READY_STATUSES.includes(order.status);
}

/** Порог, после которого заказ без ссылки перестаёт быть «новым» (см. order-queue). */
const NEW_CUTOFF_HOURS = 40;

export function orderBadge(order: PresentableOrder): { label: string; tone: Tone } | null {
  const created = new Date(order.createdAt).getTime();
  const cutoff = Date.now() - NEW_CUTOFF_HOURS * 3600_000;

  // ❄️ Заморозка бьёт все остальные бейджи: это единственное, что определяет,
  // можно ли с заказом вообще что-то делать.
  if (order.heldAt) return { label: "❄️ Заморожен", tone: "ice" };
  // 🔁 Перевыкуп сильнее источника (★ «Избранное» с 26.11 — не бейдж, а звёздочка): этот заказ уже раз закрыли,
  // и покупатель ждёт его дольше всех в очереди.
  if (order.rebuyAt && isRebuyQueued(order)) return { label: "🔁 Перевыкуп", tone: "pink" };
  if (order.status === "COMPLETED") return { label: "Готово", tone: "green" };
  if (order.status === "REJECTED") return { label: "Отменено", tone: "red" };
  if (order.status === "ERROR") return { label: "Ошибка", tone: "red" };
  if (order.isDirectOrder && ["PENDING", "IN_PROGRESS", "AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(order.status))
    return { label: "Прямой", tone: "blue" };
  if (order.status === "AWAITING_GAMEPASS" && created > cutoff) return { label: "Новый", tone: "accent" };
  if (order.status === "AWAITING_GAMEPASS") return { label: "Ждёт ссылку", tone: "yellow" };
  if (["PENDING", "IN_PROGRESS"].includes(order.status)) return { label: "К выкупу", tone: "green" };
  return null;
}

/* ── Главное действие ────────────────────────────────────────────────────────
   Одна цель на заказ, видимая прямо из ленты. Подпись определяется СОСТОЯНИЕМ
   заказа, а не срезом, на котором он показан: иначе один и тот же заказ
   предлагал бы в «Выкупить» и в «Все» разные кнопки — и однажды не ту.
   ────────────────────────────────────────────────────────────────────────── */

type OrderActionKind = "action" | "contact";

interface PrimaryAction {
  kind: OrderActionKind;
  /** POST-действие `/api/admin/orders`; пусто у `contact`. */
  action?: string;
  icon: string;
  /** Короткая подпись — для кнопки в строке и на карточке телефона. */
  label: string;
  /** Развёрнутая подпись — там, где есть ширина (досье на сайте). */
  labelLong?: string;
  tone: Tone;
}

export function primaryActionFor(order: PresentableOrder, live?: GpLive | null): PrimaryAction | null {
  // ❄️ У замороженного заказа кнопок выкупа нет вовсе — не серых и
  // продавливаемых, а отсутствующих. Единственный выход — снять заморозку.
  if (order.heldAt) return { kind: "action", action: "unhold", icon: "❄", label: "Разморозить", tone: "ice" };
  if (order.status === "COMPLETED" || order.status === "REJECTED") return null;
  // Прямой заказ до подтверждения оплаты: выкупать и закрывать нечего.
  if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") return null;

  const split = order.splitGamepasses ?? [];
  const hasGamepass = !!order.gamepassUrl || split.length > 0;

  if (order.status === "ERROR") {
    return hasGamepass
      ? { kind: "action", action: "restore-to-buyout", icon: "↩", label: "Вернуть", labelLong: "Вернуть к выкупу", tone: "blue" }
      : null;
  }
  if (order.status === "AWAITING_GAMEPASS") {
    return { kind: "contact", icon: "✉", label: "Написать", tone: "blue" };
  }
  // PENDING / IN_PROGRESS. У разбитого заказа «Выкуплено» появляется только
  // когда закрыта последняя часть: раньше него оно означало бы «закрыть заказ,
  // купив не всё», и клиент получил бы меньше оплаченного.
  if (split.length > 0 && split.some(part => !part.purchasedAt)) return null;
  if (split.length) return {
    kind: "action", action: "complete", icon: "✓", label: "Подтвердить выкуп",
    labelLong: `Подтвердить выкуп · ${split.length} из ${split.length}`, tone: "green",
  };
  if (!hasGamepass) return null;
  /* Пасс снят с продажи — купить его нельзя никому, главное действие —
     написать покупателю. «Выкуплено» остаётся в меню.

     Повтор пасса (`reusedIn`) сюда НЕ относится. 20.10 он тоже прятал
     «Выкуплено», но выкуп идёт с разных мелких аккаунтов, и другой аккаунт
     тот же пасс покупает спокойно: в базе 59 закрытых повторов, а 3FBF66L
     21.10 админ закрыл через меню, потому что кнопки не было. Повтор —
     предупреждение «бери с другого аккаунта», а не запрет. */
  if (live?.isForSale === false)
    return { kind: "contact", icon: "✉", label: "Написать", labelLong: "Написать за новым пассом", tone: "blue" };
  /* Цена пасса не та (16.11.2026, редизайн v2): выкупать его нельзя — ЦЕНА-СТОП
     всё равно остановит, а крупная зелёная «Выкуплено» в ленте звала бы
     нажать. Главное действие — написать за пассом с правильной ценой;
     «Выкуплено» остаётся в меню для случая «купили другой пасс». */
  if (live?.priceMismatch)
    return { kind: "contact", icon: "✉", label: "Написать", labelLong: "Написать за пассом с нужной ценой", tone: "blue" };
  // Ручная отметка уже состоявшейся покупки доступна и при сбое Roblox.
  return { kind: "action", action: "complete", icon: "✓", label: "Отметить выкуп", tone: priceVerified(live) ? "green" : "blue" };
}

/* ── Строка-флаг ─────────────────────────────────────────────────────────────
   Появляется только когда есть что сказать. Порядок веток = порядок срочности:
   строка одна, и если пасс снят с продажи, а бот вдобавок не достучался в VK,
   менеджеру нужно узнать про пасс — второе он увидит в досье.
   ────────────────────────────────────────────────────────────────────────── */

export function orderFlag(
  order: PresentableOrder,
  live?: GpLive | null,
  reminders = 0,
  /**
   * `splitProgress` включает строку «куплено 2 из 3». На сайте она нужна —
   * в таблице другого места для прогресса частей нет; в TWA прогресс уже
   * стоит на самой карточке, и второй раз он был бы шумом.
   */
  options: { splitProgress?: boolean; packDupIn?: string | null } = {},
): { text: string; tone: Tone } | null {
  if (order.heldAt) return { text: `❄️ ${order.heldReason ?? "заморожен — не выкупать"}`, tone: "ice" };
  if (order.splitGamepasses?.length && order.splitGamepasses.every(p => p.purchasedAt)) {
    live = null;
    options = { ...options, packDupIn: null };
  }
  if (order.buyoutErrorCode === "REGIONAL_PRICE")
    return { text: "🌍 рег. цена на доноре — замена по нику не найдена", tone: "red" };
  if (live?.isForSale === false) return { text: "⛔ геймпасс снят с продажи", tone: "red" };
  /* 🔁 Причина перевыкупа — то, ради чего заказ снова в очереди: без неё
     выкупающий купит тем же аккаунтом тот же пасс и получит `AlreadyOwned`. */
  if (order.rebuyAt && isRebuyQueued(order))
    return { text: `🔁 не дошло: ${order.rebuyReason ?? "покупатель не получил робуксы"}`, tone: "pink" };
  /* Тот же пасс стоит ещё в одном заказе ТЕКУЩЕЙ очереди — то есть в одной
     пачке выкупа. Это единственный повтор, о котором кричим: оба заказа уйдут
     в работу рядом, и одним аккаунтом второй уже не купить (`AlreadyOwned`).
     Повтор с закрытым заказом (`reusedIn`) с 21.10 строкой не считается —
     выкуп идёт с разных аккаунтов, и это справка в досье, а не флаг. */
  if (options.packDupIn) return { text: `♻️ тот же пасс в ${options.packDupIn} — второй брать с другого аккаунта`, tone: "orange" };
  if (live?.priceMismatch && live.livePrice != null)
    return {
      text: `⚠ цена пасса ${live.livePrice.toLocaleString("ru-RU")} R$ ≠ ${(live.expected ?? grossOf(order.amount)).toLocaleString("ru-RU")} R$`,
      tone: "orange",
    };
  if (order.gpWatchDeclinedAt && order.status === "AWAITING_GAMEPASS" && !order.robloxUsername)
    return { text: "❌ клиент отклонил найденный ник", tone: "red" };
  if (order.vkUnreachable === true && order.user?.vkId)
    return { text: "🚫 бот не может написать в VK — только с личного", tone: "red" };
  if (order.status === "AWAITING_GAMEPASS" && reminders >= REMINDERS_PUSH_AT)
    return { text: `бот отправил ${reminders} из ${REMINDERS_TOTAL} напоминаний — дожимать вручную`, tone: "muted" };
  const split = order.splitGamepasses ?? [];
  if (options.splitProgress && split.length > 0 && split.some(p => !p.purchasedAt))
    return {
      text: `🧩 куплено ${split.filter(p => p.purchasedAt).length} из ${split.length} частей`,
      tone: "muted",
    };
  if (order.status === "ERROR") return { text: "заказ требует исправления", tone: "red" };
  // Зелёная строка — не украшение: она значит «живая проверка прошла», и без
  // самой проверки её быть не должно.
  if (priceVerified(live) && ["PENDING", "IN_PROGRESS"].includes(order.status))
    return { text: "✓ пасс продаётся, цена сходится", tone: "green" };
  return null;
}

/* ── Полоса источника ────────────────────────────────────────────────────── */

export type LaneId = "WB" | "WB_DBS" | "DIRECT";

export const LANE_META: Record<LaneId, { label: string; tone: Tone }> = {
  WB: { label: "ВБ", tone: "green" },
  WB_DBS: { label: "DBS", tone: "blue" },
  DIRECT: { label: "Прямой", tone: "accent" },
};

export function laneOf(order: Pick<PresentableOrder, "orderSource" | "isDirectOrder">): LaneId {
  if (order.orderSource === "WB_DBS") return "WB_DBS";
  if (order.isDirectOrder) return "DIRECT";
  return "WB";
}

/** Заказ выключен из выкупа намеренно — пачка обязана его пропускать. */
export const isHeld = (order: Pick<PresentableOrder, "heldAt">): boolean => order.heldAt != null;

/**
 * Заказ можно отметить выкупленным прямо сейчас. Пачка собирается ровно по
 * этому предикату, поэтому он один и тот же для одиночной кнопки и для «×7».
 */
export function canComplete(order: PresentableOrder): boolean {
  return primaryActionFor(order)?.action === "complete";
}

/* ── Слова вместо enum ───────────────────────────────────────────────────────
   До 19.10.2026 полная карточка `/admin/orders/<id>` печатала `PENDING` и
   `WB_DBS` как есть, а рядом лежал неиспользуемый второй словарь
   (`admin-order-presentation.ts`) со своими словами. Теперь словарь один, и
   слова — те же, что во вкладках ленты и на бейджах.
   ────────────────────────────────────────────────────────────────────────── */

export const STATUS_LABEL: Readonly<Record<string, string>> = {
  AWAITING_PAYMENT: "Ждёт оплаты",
  PAYMENT_PENDING: "Оплата проверяется",
  AWAITING_GAMEPASS: "Ждёт ссылку",
  PENDING: "К выкупу",
  IN_PROGRESS: "Выкупается",
  COMPLETED: "Готово",
  REJECTED: "Отменено",
  ERROR: "Ошибка",
};

export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;

export const SOURCE_LABEL: Readonly<Record<string, string>> = {
  WB: "ВБ · карта",
  WB_DBS: "ВБ · доставка (DBS)",
  DIRECT: "Прямой",
  SITE: "Сайт",
  AVITO: "Авито",
  MANUAL: "Ручной",
};

/** Коротко — для тесных мест (таблица «Выкупа»): те же слова, что у полос ленты. */
export const SOURCE_SHORT: Readonly<Record<string, string>> = {
  WB: "ВБ", WB_DBS: "DBS", DIRECT: "Прямой", SITE: "Сайт", AVITO: "Авито", MANUAL: "Ручной",
};

export const sourceLabel = (source: string | null | undefined): string =>
  source ? SOURCE_LABEL[source] ?? source : "—";

export const PLATFORM_LABEL: Readonly<Record<string, string>> = { TG: "Telegram", VK: "VK", WEB: "сайт", SITE: "сайт" };

/* ── «Дальше: …» ─────────────────────────────────────────────────────────────
   Одна строка «что от НАС дальше» — как «👉 От тебя» у покупателя в боте.
   Раньше админ собирал вывод сам из статуса, возраста и флага. Порядок веток —
   порядок срочности, как у `orderFlag`; строка одна.
   ────────────────────────────────────────────────────────────────────────── */

export function nextStepFor(
  order: PresentableOrder,
  live?: GpLive | null,
  reminders = order.remindersSent ?? 0,
  options: { packDupIn?: string | null } = {},
): { text: string; tone: Tone } | null {
  if (order.heldAt) return { text: "снять заморозку, когда причина отпадёт — до этого не выкупать", tone: "ice" };
  if (order.status === "COMPLETED" || order.status === "REJECTED") return null;
  if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING")
    return { text: "ждём оплату — выкупать нельзя", tone: "muted" };

  const split = order.splitGamepasses ?? [];
  const hasGamepass = !!order.gamepassUrl || split.length > 0;

  if (order.status === "ERROR") {
    if (order.buyoutErrorCode === "REGIONAL_PRICE")
      return { text: "найти замену пасса по нику или написать покупателю — у донора рег. цена", tone: "red" };
    return hasGamepass
      ? { text: "разобраться с ошибкой и вернуть к выкупу", tone: "red" }
      : { text: "привязать пасс — без него к выкупу не вернуть", tone: "red" };
  }

  if (order.status === "AWAITING_GAMEPASS") {
    if (order.vkUnreachable === true && order.user?.vkId)
      return { text: "написать покупателю с личного — бот в VK до него не достаёт", tone: "red" };
    if (order.gpWatchDeclinedAt && !order.robloxUsername)
      return { text: "уточнить ник — покупатель отклонил найденный", tone: "orange" };
    if (reminders >= REMINDERS_PUSH_AT)
      return { text: `дожать вручную: ключ или пасс по нику — бот отправил ${reminders} из ${REMINDERS_TOTAL} напоминаний`, tone: "orange" };
    return {
      text: reminders > 0 ? `ждём пасс от покупателя · напоминаний ${reminders} из ${REMINDERS_TOTAL}` : "ждём пасс от покупателя",
      tone: "muted",
    };
  }

  // PENDING / IN_PROGRESS
  if (split.length && split.every(p => p.purchasedAt))
    return { text: "все части выкуплены — подтвердить выкуп", tone: "green" };
  if (live?.isForSale === false) return { text: "попросить покупателя вернуть пасс в продажу", tone: "red" };
  if (options.packDupIn) return { text: `выкупить с другого аккаунта — тот же пасс в ${options.packDupIn} из этой очереди`, tone: "orange" };
  if (live?.priceMismatch && live.livePrice != null)
    return {
      text: `проверить цену: пасс ${live.livePrice.toLocaleString("ru-RU")} R$, нужен ${(live.expected ?? grossOf(order.amount)).toLocaleString("ru-RU")} R$`,
      tone: "orange",
    };
  if (!hasGamepass) return { text: "привязать пасс", tone: "orange" };
  if (split.length > 0 && split.some(p => !p.purchasedAt)) {
    const left = split.filter(p => !p.purchasedAt).length;
    return { text: `выкупить оставшиеся части: ${left} из ${split.length}`, tone: "green" };
  }
  return { text: `выкупить пасс за ${grossOf(order.amount).toLocaleString("ru-RU")} R$`, tone: "green" };
}

/* ── Повтор пасса внутри очереди («пачки выкупа») ────────────────────────────
   Заказы, ждущие выкупа, с одним и тем же ID пасса. Ключ — заказ, значение —
   код ДРУГОГО заказа с тем же пассом (первого по списку). Считается по тому,
   что лежит на экране: пачка — это и есть текущая очередь.
   ────────────────────────────────────────────────────────────────────────── */

export function packDuplicates<T extends { id: string; wbCode: string; status: string; heldAt: string | null }>(
  orders: T[],
  passIdsOf: (order: T) => string[],
): Map<string, string> {
  const byPass = new Map<string, T[]>();
  for (const order of orders) {
    if (order.heldAt || !["PENDING", "IN_PROGRESS"].includes(order.status)) continue;
    for (const id of new Set(passIdsOf(order))) {
      const list = byPass.get(id) ?? [];
      list.push(order);
      byPass.set(id, list);
    }
  }
  const out = new Map<string, string>();
  for (const list of byPass.values()) {
    if (list.length < 2) continue;
    for (const order of list) {
      const other = list.find(o => o.id !== order.id);
      if (other && !out.has(order.id)) out.set(order.id, other.wbCode);
    }
  }
  return out;
}

/* ── Готовность к выкупу ─────────────────────────────────────────────────────
   Четыре шага, которые проходит каждый заказ: оплата → ник → пасс → выкуп.
   Карточка рисует их полоской, а над полоской — одно слово состояния
   («Готов к выкупу», «Ждём пасс»). Правило общее для TWA и сайта; цвет каждый
   экран берёт из тона сам.
   ────────────────────────────────────────────────────────────────────────── */

type StepState = "done" | "now" | "wait" | "bad" | "todo";

export interface Readiness {
  /** Оплата · Ник · Пасс · Выкуп. */
  steps: [StepState, StepState, StepState, StepState];
  /** Доля закрытых частей у разбитого заказа (0..1) — для шага «Выкуп». */
  buyoutShare: number;
  label: string;
  tone: Tone;
  /** Заказ можно выкупать прямо сейчас. */
  ready: boolean;
}


export function priceVerified(live?: GpLive | null): boolean {
  return live?.isForSale === true && live.priceMismatch === false &&
    typeof live.livePrice === "number" && Number.isFinite(live.livePrice) && live.livePrice > 0;
}

export function readinessFor(order: PresentableOrder & { probableNick?: string | null }, live?: GpLive | null): Readiness {
  const split = order.splitGamepasses ?? [];
  const hasGamepass = !!order.gamepassUrl || split.length > 0;
  const bought = split.filter(p => p.purchasedAt).length;
  const share = split.length > 0 ? bought / split.length : 0;

  const paid: StepState = ["AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(order.status) ? "wait" : "done";
  const nick: StepState = order.robloxUsername || hasGamepass ? "done" : "wait";
  const passBad = live?.isForSale === false || (!!live?.priceMismatch && live.livePrice != null);
  const pass: StepState = !hasGamepass ? "wait" : passBad || order.buyoutErrorCode === "REGIONAL_PRICE" ? "bad" : "done";

  const make = (steps: Readiness["steps"], label: string, tone: Tone, ready = false): Readiness =>
    ({ steps, buyoutShare: share, label, tone, ready });

  if (order.status === "COMPLETED") return make(["done", "done", "done", "done"], "Выкуплен", "green");
  if (order.status === "REJECTED") return make(["todo", "todo", "todo", "todo"], "Отменён", "red");
  if (order.heldAt) return make([paid, nick, pass, "todo"], "Заморожен", "ice");
  if (paid === "wait") return make(["wait", "todo", "todo", "todo"], "Ждём оплату", "muted");
  if (order.status === "ERROR") return make([paid, nick, hasGamepass ? "bad" : "wait", "todo"], "Ошибка", "red");
  if (order.status === "AWAITING_GAMEPASS" || !hasGamepass) {
    const guess = !order.robloxUsername && !!order.probableNick;
    return make([paid, guess ? "wait" : nick, "wait", "todo"], guess ? "Ник под вопросом" : "Ждём пасс", "orange");
  }
  if (split.length && bought === split.length)
    return make([paid, nick, "done", "done"], `Выкуплено · ${bought} из ${split.length}`, "green");
  if (live?.isForSale === false) return make([paid, nick, "bad", "todo"], "Пасс снят", "red");
  if (pass === "bad") return make([paid, nick, "bad", "todo"], "Цена не та", "orange");
  if (!priceVerified(live)) return make([paid, nick, "wait", "todo"],
    split.length && bought ? `Выкуп · ${bought} из ${split.length}` : "Цена не проверена", "muted");
  if (split.length > 0 && bought > 0) return make([paid, nick, pass, "now"], `Выкуп · ${bought} из ${split.length}`, "green", true);
  return make([paid, nick, pass, "now"], "Готов к выкупу", "green", true);
}

/**
 * 🔁 Кнопку «Не дошло — выкупить снова» показываем ровно там, где сервер её
 * примет (`buildRebuyData`): выкупленный, не замороженный, с геймпассом.
 */
export function canRebuy(order: PresentableOrder): boolean {
  if (order.status !== "COMPLETED" || order.heldAt) return false;
  return !!order.gamepassUrl || (order.splitGamepasses?.length ?? 0) > 0;
}
