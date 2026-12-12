/* ─────────────────────────────────────────────────────────────────────────────
   Гейт выкупа: два правила владельца (21.09.2026), закреплённые в коде.

   Оба родились из разбора застрявших заказов. Раньше это была ручная проверка
   перед каждым выкупом; теперь свип метит рискованные заказы заморозкой, а
   заморозку уважают ВСЕ пути выкупа (`assertOrderNotHeld`) — то же самое, что
   делали руками, но без человека и без пропусков.

   Правило 1 — «плохой отзыв до выкупа → не выкупать». Покупатель, оставивший
   на Wildberries отзыв на 1–3 звезды по нашему товару, выкуп не получает:
   деньги ему уже, по сути, вернут, а мы бы потратили робуксы донора впустую.

   Чей отзыв — с 19.11.2026 решает ВРЕМЯ ЗАКАЗА, а не имя. WB кладёт в отзыв
   `lastOrderCreatedAt` — момент заказа автора; задание DBS появляется через
   0–8 минут после него (замер по 400 отзывам: 163 из 186 — одно совпадение,
   в 18 спорных ближайший по времени всегда верный). Раньше сверяли имя +
   `nmId` + дату — и ★1 одной «Кристины» заморозила заказ другой (8ZJ6BRX ↔
   K9XZ5UL), а «аринка»/«rina», «Шевченко Вова»/«Шевченко» не находились вовсе.
   Имя осталось двум случаям: развести заказы одной секунды и отзыв без времени
   заказа (WB его пока отдаёт всегда).

   Правило 2 — «старый висяк без ответа → сначала подтверждение». Заказ, который
   висит дольше `STALE_BUYOUT_DAYS` и до сих пор не выкуплен, замораживается до
   подтверждения актуальности: «если бы человеку было надо, он бы вышел на связь».
   Разморозка после «да» покупателя — обычная кнопка «Вернуть к выкупу».

   С 30.10.2026 правило 1 смотрит на ВСЕ невыкупленные DBS-заказы (и даже на
   код, по которому заказа ещё нет), а не только на `PENDING` с пассом: злые
   отзывы пишут как раз застрявшие на создании пасса. Каждая такая заморозка
   уходит админам отдельным сообщением с текстом отзыва.

   Модуль без зависимостей от Prisma-клиента напрямую: сверка (`matchBadReview`,
   `isStaleForBuyout`) — чистые функции с юнит-тестами, а свип получает и базу, и
   заморозку, и загрузчик отзывов снаружи.
   ───────────────────────────────────────────────────────────────────────── */

/** Сколько дней заказ может ждать выкупа, прежде чем потребует подтверждения. */
export const STALE_BUYOUT_DAYS = 21;

/** Оценка WB, ниже или равная которой отзыв считается плохим. */
const BAD_REVIEW_MAX_STARS = 3;

/** Максимум заморозок за один прогон свипа — защита от бурста на первом запуске. */
export const GATE_FREEZE_CAP = 25;

/** Отзыв Wildberries в том виде, в каком его отдаёт feedbacks-api. */
export interface WbFeedback {
  id?: string;
  productValuation?: number;
  userName?: string;
  nmId?: number;
  productDetails?: { nmId?: number };
  text?: string;
  pros?: string;
  cons?: string;
  createdDate?: string;
  /** Правка отзыва у WB — новый отзыв: у старой версии `childFeedbackId`,
   *  у новой `parentFeedbackId`. Решает только последняя версия. */
  parentFeedbackId?: string | null;
  childFeedbackId?: string | null;
  /** Момент заказа автора отзыва по часам WB (ISO, UTC). */
  lastOrderCreatedAt?: string | null;
  /** Коды наших заказов, к которым отзыв отнесён по времени заказа
   *  (`attributeFeedbacks`). Есть поле — решает только оно, имя не смотрим. */
  orderCodes?: string[];
  /** Привязка подтверждена отчётом заказов WB секунда в секунду
   *  (`applyExactOrderTimes`, 01.12.2026). `false` — отчёт есть, а секунда ни с
   *  одним нашим заказом не совпала: такой отзыв НЕ морозит. Нет поля — отчёта
   *  не было, решает окно (`attributeFeedbacks`). */
  exactOrder?: boolean;
  /** ШК покупки автора — у цифровых заказов WB отдаёт 0, сверять нечем. */
  lastOrderShkId?: number | string | null;
}

/** Кто разбирает записи «Рисков», приписанные тёзке: по этой подписи их
 *  отсекают и метки «плохой отзыв» в чатах поддержки. */
export const MISATTRIBUTED_ACTOR = "авто: отзыв другого заказа (по времени заказа WB)";

/** Prisma-условие «не отзыв тёзки» для чтения `RiskEvent`. Через OR, а не
 *  `NOT`: `NOT { resolvedBy: X }` в SQL отбрасывает и строки с NULL — то есть
 *  все неразобранные события. */
export const NOT_FOREIGN_REVIEW: { OR: Array<{ resolvedBy: null | { not: string } }> } = {
  OR: [{ resolvedBy: null }, { resolvedBy: { not: MISATTRIBUTED_ACTOR } }],
};

/** Окно «заказ WB → задание DBS»: задание появляется после заказа (до 8 мин
 *  в замерах 19.11.2026), чуть раньше — только из-за округления секунд. */
export const REVIEW_ORDER_WINDOW_MS = { before: 30_000, after: 10 * 60_000 } as const;
/** Заказы одной корзины создаются в одну-две секунды — это один покупатель. */
const SAME_CART_MS = 2_000;

/** Время заказа автора отзыва или `null` (нет, «0001-01-01», мусор). */
export function reviewOrderTime(f: WbFeedback): number | null {
  const raw = f.lastOrderCreatedAt;
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) && t > Date.UTC(2020, 0, 1) ? t : null;
}

/** Заказ DBS, к которому может относиться отзыв. Кандидатами должны быть ВСЕ
 *  заказы по товару, включая закрытые и без кода, — иначе «ближайшим» окажется
 *  чужой заказ, когда настоящий не попал в выборку. */
export interface ReviewOrderCandidate {
  code: string | null;
  nmId: number | null;
  at: Date;
  buyerName: string | null;
  /** `srid` заказа у WB (наш `rid`) — ключ к отчёту заказов `/supplier/orders`. */
  rid?: string | null;
}

function feedbackNmId(f: WbFeedback): number {
  return Number(f.productDetails?.nmId ?? f.nmId ?? 0);
}

function sameFirstName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeName(a).split(" ")[0] ?? "";
  const y = normalizeName(b).split(" ")[0] ?? "";
  return x.length >= 2 && y.length >= 2 && (x.startsWith(y) || y.startsWith(x));
}

/**
 * Проставляет каждому отзыву `orderCodes` — заказы, к которым он относится по
 * времени заказа WB. Ближайшее задание DBS того же товара в окне; задания той
 * же секунды — одна корзина, берём все (при разных именах — совпавшее с
 * автором). Отзыв без времени заказа поле не получает и сверяется по-старому.
 * Правленые версии наследуют привязку по цепочке parent/child.
 */
export function attributeFeedbacks(feedbacks: WbFeedback[], candidates: ReviewOrderCandidate[]): void {
  const byNm = new Map<number, ReviewOrderCandidate[]>();
  for (const c of candidates) {
    if (!c.nmId) continue;
    const list = byNm.get(c.nmId) ?? [];
    list.push(c);
    byNm.set(c.nmId, list);
  }
  for (const f of feedbacks) {
    const at = reviewOrderTime(f);
    if (at === null) continue;
    const inWindow = (byNm.get(feedbackNmId(f)) ?? [])
      .map((c) => ({ c, d: c.at.getTime() - at }))
      .filter(({ d }) => d >= -REVIEW_ORDER_WINDOW_MS.before && d <= REVIEW_ORDER_WINDOW_MS.after);
    if (inWindow.length === 0) { f.orderCodes = []; continue; }
    const best = Math.min(...inWindow.map(({ d }) => Math.abs(d)));
    let cart = inWindow.filter(({ d }) => Math.abs(d) - best <= SAME_CART_MS).map(({ c }) => c);
    if (cart.length > 1) {
      const named = cart.filter((c) => sameFirstName(c.buyerName, f.userName));
      if (named.length > 0 && named.length < cart.length) cart = named;
    }
    f.orderCodes = [...new Set(cart.map((c) => c.code).filter((c): c is string => Boolean(c)))];
  }
  // Версия без времени заказа берёт привязку у соседей по цепочке правок.
  const byId = indexById(feedbacks);
  for (const f of feedbacks) {
    if (f.orderCodes) continue;
    const seen = new Set<string>();
    for (const dir of ["parentFeedbackId", "childFeedbackId"] as const) {
      let cur = f[dir] ? byId.get(f[dir] as string) : undefined;
      for (let hops = 0; cur && hops < 20 && !f.orderCodes; hops += 1) {
        if (cur.id && seen.has(cur.id)) break;
        if (cur.id) seen.add(cur.id);
        if (cur.orderCodes) f.orderCodes = cur.orderCodes;
        cur = cur[dir] ? byId.get(cur[dir] as string) : undefined;
      }
    }
  }
}

/**
 * Точная привязка (01.12.2026): в отзыве WB пишет момент покупки автора
 * (`lastOrderCreatedAt`), в отчёте заказов WB (`/supplier/orders`) — момент
 * каждого нашего заказа по `srid`. Совпала секунда и товар — это тот самый
 * заказ: два документа WB, без окна и без имени. Аудит 01.12: 30 из 30 замков
 * гейта сошлись секунда в секунду. Корзина (несколько заказов в одну секунду)
 * — один покупатель, отзыв на все; при разных именах — совпавшее с автором.
 */
export function applyExactOrderTimes(
  feedbacks: WbFeedback[],
  candidates: ReviewOrderCandidate[],
  orderTimes: Map<string, number>,
): void {
  const bySecond = new Map<string, ReviewOrderCandidate[]>();
  for (const c of candidates) {
    if (!c.rid || !c.nmId) continue;
    const t = orderTimes.get(c.rid);
    if (t === undefined) continue;
    const key = `${c.nmId}:${Math.floor(t / 1000)}`;
    const list = bySecond.get(key) ?? [];
    list.push(c);
    bySecond.set(key, list);
  }
  for (const f of feedbacks) {
    const at = reviewOrderTime(f);
    if (at === null) continue;
    let hits = bySecond.get(`${feedbackNmId(f)}:${Math.floor(at / 1000)}`) ?? [];
    if (hits.length > 1) {
      const named = hits.filter((c) => sameFirstName(c.buyerName, f.userName));
      if (named.length > 0 && named.length < hits.length) hits = named;
    }
    const codes = [...new Set(hits.map((c) => c.code).filter((c): c is string => Boolean(c)))];
    if (codes.length > 0) {
      f.orderCodes = codes;
      f.exactOrder = true;
    } else {
      f.exactOrder = false;
    }
  }
}

/** Заказ в терминах, которые нужны гейту (склеены из `WbOrder` + DBS-карточки). */
export interface GateOrder {
  wbCode: string;
  createdAt: Date;
  /** `nmId` товара WB — только у DBS-заказов; без него отзыв не сверить. */
  nmId: number | null;
  /** Имя покупателя из чата WB — только у DBS; без него отзыв не сверить. */
  buyerName: string | null;
  /**
   * Проверять ли правило 2 (висяк). Только у `PENDING` с пассом: заказ без
   * пасса «висит» по вине покупателя, и подтверждение там бессмысленно.
   * С 30.10.2026 гейт видит и такие заказы — ради правила 1 (W3QKRAA: ★1
   * на шаге «создайте пасс», заморозка пришла только с заявкой на возврат).
   * По умолчанию — проверять.
   */
  staleCheck?: boolean;
  /** Админ разморозил вручную (11.11.2026): висяк не считаем вовсе, а отзыв —
   *  только написанный ПОСЛЕ разморозки. Старый админ уже видел. */
  manualReleaseAt?: Date | null;
}

export function normalizeName(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Висит ли заказ дольше порога (правило 2). */
export function isStaleForBuyout(createdAt: Date, now: number = Date.now()): boolean {
  return now - createdAt.getTime() > STALE_BUYOUT_DAYS * 86_400_000;
}

/**
 * Последняя ли это версия отзыва. Покупатель, переписавший ★1 на ★5, оставляет
 * у WB обе записи, связанные `childFeedbackId`; считаться должна свежая.
 * Ссылка на версию, которой нет в выдаче, — значит, мы её не видим: тогда
 * доверяем той, что есть (иначе потерянная страница API снимала бы замки).
 */
function isCurrentVersion(f: WbFeedback, byId: Map<string, WbFeedback>): boolean {
  return !f.childFeedbackId || !byId.has(f.childFeedbackId);
}

function indexById(feedbacks: WbFeedback[]): Map<string, WbFeedback> {
  const byId = new Map<string, WbFeedback>();
  for (const f of feedbacks) if (f.id) byId.set(f.id, f);
  return byId;
}

/** Отзывы покупателя этого заказа, только последние версии. Отнесённые по
 *  времени заказа (`orderCodes`) — только к своему коду; без времени заказа —
 *  по-старому: имя + товар + не раньше заказа −3 дня. */
function buyerCurrentReviews(order: GateOrder, feedbacks: WbFeedback[], byId: Map<string, WbFeedback>): WbFeedback[] {
  const name = normalizeName(order.buyerName);
  const floor = order.createdAt.getTime() - 3 * 86_400_000;
  return feedbacks.filter((f) => {
    if (!isCurrentVersion(f, byId)) return false;
    if (f.orderCodes) return f.orderCodes.includes(order.wbCode);
    if (!order.nmId || name.length < 2) return false;
    if (feedbackNmId(f) !== order.nmId) return false;
    if (normalizeName(f.userName) !== name) return false;
    const dt = f.createdDate ? Date.parse(f.createdDate) : NaN;
    return !(Number.isFinite(dt) && dt < floor);
  });
}

const isBad = (f: WbFeedback) => Number(f.productValuation ?? 5) <= BAD_REVIEW_MAX_STARS;

/**
 * Плохой отзыв покупателя ЭТОГО заказа (правило 1) или `null`.
 *
 * Требует и имя, и `nmId` — без любого из них сверять не с чем, и мы честно
 * ничего не блокируем (для не-DBS заказов отзыв недоступен). Дата отзыва не
 * раньше даты заказа минус 3 дня: чужой старый отзыв того же тёзки на тот же
 * товар не должен задним числом хоронить свежий заказ. Смотрим только
 * последнюю версию: ★1, переписанная на ★5, плохой больше не считается.
 */
export function matchBadReview(order: GateOrder, feedbacks: WbFeedback[]): WbFeedback | null {
  const byId = indexById(feedbacks);
  return buyerCurrentReviews(order, feedbacks, byId).find(isBad) ?? null;
}

/**
 * Плохой отзыв, по которому гейт вправе ЗАМОРОЗИТЬ (29.11.2026, владелец: «надо
 * быть уверенным, что отзыв оставил именно этот покупатель»): только точная
 * привязка — WB отдал время заказа автора, и оно совпало с этим заказом
 * (`orderCodes`). Совпадение по одному имени — возможен тёзка: не морозим.
 * Для «держать замок / не снимать» по-прежнему `matchBadReview` (осторожно).
 */
export function exactBadReview(order: GateOrder, feedbacks: WbFeedback[]): WbFeedback | null {
  const byId = indexById(feedbacks);
  return buyerCurrentReviews(order, feedbacks, byId)
    .find((f) => isBad(f) && f.orderCodes !== undefined && f.exactOrder !== false && !writtenBeforeOrder(f, order)) ?? null;
}

/**
 * Отзыв написан раньше, чем сделан этот заказ (01.12.2026). WB кладёт в отзыв
 * время ПОСЛЕДНЕГО заказа автора, поэтому ★1 за старую покупку переезжает на
 * новый заказ того же человека. Вернувшийся покупатель — не повод морозить:
 * о новом заказе этот отзыв ничего не говорит.
 */
function writtenBeforeOrder(f: WbFeedback, order: GateOrder): boolean {
  const written = f.createdDate ? Date.parse(f.createdDate) : NaN;
  return Number.isFinite(written) && written < order.createdAt.getTime() - 60_000;
}

/** Плохой отзыв, переписанный на хороший: последняя версия и худшая из прежних. */
export interface FixedReview {
  review: WbFeedback;
  was: WbFeedback;
}

/**
 * Покупатель исправил отзыв (★1 → ★5) — повод снять заморозку гейта.
 *
 * Только если у покупателя не осталось ни одного плохого актуального отзыва:
 * тёзка с ★5 не должен размораживать того, кто так и стоит на ★1.
 */
export function matchFixedReview(order: GateOrder, feedbacks: WbFeedback[]): FixedReview | null {
  const byId = indexById(feedbacks);
  const current = buyerCurrentReviews(order, feedbacks, byId);
  if (current.some(isBad)) return null;
  for (const review of current) {
    let worst: WbFeedback | null = null;
    let cursor = review.parentFeedbackId ? byId.get(review.parentFeedbackId) : undefined;
    for (let hops = 0; cursor && hops < 20; hops += 1) {
      if (isBad(cursor) && (!worst || Number(cursor.productValuation) < Number(worst.productValuation))) worst = cursor;
      cursor = cursor.parentFeedbackId ? byId.get(cursor.parentFeedbackId) : undefined;
    }
    if (worst) return { review, was: worst };
  }
  return null;
}

/** Начало причины заморозки по отзыву — по нему свип узнаёт свои замки. */
export const BAD_REVIEW_REASON_HEAD = "плохой отзыв WB";

/** Кто ставит заморозку гейта — так она подписана в заметке и в `OrderHold`. */
export const GATE_ACTOR = "гейт выкупа";

/** Заморозку поставил гейт по отзыву, и с тех пор её никто не перебил
 *  (заявка или человек переписывают `createdBy`/причину) — её гейт и снимает. */
/**
 * Отзыв, за который гейт заморозил заказ, но который по времени заказа WB —
 * чужой (19.11.2026, WSS8CAC: заказ 19.08, заморожен 11.11 за ★1 другой
 * «Анны» от 10.11). Ищем отзыв из причины замка — `(имя, ★N, YYYY-MM-DD)` —
 * среди отзывов того же товара; вернёт его, только если привязка по времени
 * известна, указывает НЕ на этот заказ и своего плохого отзыва у заказа нет.
 * Нужен потому, что у таких замков бывает нет записи в «Рисках», и разбор по
 * событиям (`releaseMisattributed`) их не видит.
 */
export function foreignReviewOfHold(order: GateOrder, reason: string, feedbacks: WbFeedback[]): WbFeedback | null {
  if (!reason.startsWith(BAD_REVIEW_REASON_HEAD) || !order.nmId) return null;
  const m = reason.match(/\(([^,()]*), ★(\d), (\d{4}-\d{2}-\d{2})\)/);
  if (!m) return null;
  const [, name, stars, day] = m;
  if (matchBadReview(order, feedbacks)) return null;
  const same = feedbacks.filter((f) => feedbackNmId(f) === order.nmId
    && Number(f.productValuation ?? 0) === Number(stars)
    && String(f.createdDate ?? "").slice(0, 10) === day);
  const named = same.filter((f) => normalizeName(f.userName) === normalizeName(name));
  const pool = named.length > 0 ? named : same;
  if (pool.length === 0) return null;
  // Правка отзыва даёт вторую версию с тем же временем заказа — это один
  // отзыв. Разные привязки у кандидатов — не угадываем, замок не трогаем.
  const key = (f: WbFeedback) => (f.orderCodes ? [...f.orderCodes].sort().join(",") : null);
  const first = key(pool[0]);
  if (first === null || pool.some((f) => key(f) !== first)) return null;
  const f = pool[0];
  // Пустая привязка = заказа автора у нас нет в окне; этим заказом он точно не был.
  return f.orderCodes && !f.orderCodes.includes(order.wbCode) ? f : null;
}

export function isGateReviewHold(hold: { reason: string; createdBy: string }): boolean {
  return hold.createdBy === GATE_ACTOR && hold.reason.startsWith(BAD_REVIEW_REASON_HEAD);
}

/** Что гейт решил сделать с заказом (для лога и уведомления). */
interface GateDecision {
  wbCode: string;
  reason: string;
  rule: "bad_review" | "stale";
  /** Сам отзыв — для уведомления админам (только у `bad_review`). */
  review?: WbFeedback;
}

/**
 * Решение гейта по одному заказу: заморозить или пропустить.
 *
 * Плохой отзыв старше висяка по приоритету — причина в заморозке важнее.
 * Чистая функция: свип ниже только применяет её результат.
 */
export function decideGate(order: GateOrder, feedbacks: WbFeedback[], now: number = Date.now()): GateDecision | null {
  const manualAt = order.manualReleaseAt?.getTime() ?? null;
  const bad = exactBadReview(order, feedbacks);
  const badIsNew = bad && (manualAt === null
    || (bad.createdDate ? new Date(bad.createdDate).getTime() > manualAt : false));
  if (manualAt !== null && !badIsNew) return null;
  if (bad && badIsNew) {
    const stars = Number(bad.productValuation ?? 0);
    const when = bad.createdDate ? String(bad.createdDate).slice(0, 10) : "?";
    return {
      wbCode: order.wbCode,
      rule: "bad_review",
      review: bad,
      reason: `${BAD_REVIEW_REASON_HEAD} (${order.buyerName || bad.userName?.trim() || "покупатель"}, ★${stars}, ${when}) — выкуп запрещён до ручной проверки`,
    };
  }
  if (order.staleCheck !== false && isStaleForBuyout(order.createdAt, now)) {
    const days = Math.floor((now - order.createdAt.getTime()) / 86_400_000);
    return {
      wbCode: order.wbCode,
      rule: "stale",
      reason: `заказ висит ${days} дн. без выкупа — подтвердите актуальность у покупателя перед выкупом`,
    };
  }
  return null;
}

/** Зависимости свипа — всё, что трогает мир, приходит снаружи (тестируемость). */
interface BuyoutGateDeps {
  /** Заказы, которые сейчас можно выкупить и которые ещё ни разу не морозили. */
  loadBuyableOrders: () => Promise<GateOrder[]>;
  /** Заказы под заморозкой гейта по отзыву — кандидаты на разморозку. */
  loadReviewHolds?: () => Promise<GateOrder[]>;
  /** Все отзывы кабинета; `complete=false` — часть выдачи не пришла. */
  loadFeedbacks: () => Promise<{ feedbacks: WbFeedback[]; complete: boolean }>;
  /** Заморозить заказ по коду (тот же `holdByCode`, что у ручной заморозки). */
  /** `false` — заморозка не встала (админ разморозил вручную, событие старое). */
  freeze: (wbCode: string, reason: string, decision?: GateDecision) => Promise<boolean | void>;
  /** Снять заморозку гейта (тот же `releaseByCode`, что у кнопки). */
  release?: (wbCode: string) => Promise<void>;
  /** Плохие отзывы, которых у WB больше нет (по коду заказа) — подтверждены
   *  ответом 404 на запрос по номеру. Повод снять замок, но не стереть историю. */
  deletedReviews?: Map<string, DeletedReview>;
  now?: number;
  /** Флаг: гейт можно выключить, не трогая остальную синхронизацию. */
  enabled?: boolean;
}

interface GateRelease extends FixedReview {
  wbCode: string;
}

/** Плохой отзыв, который WB больше не отдаёт (12.11.2026): удалён покупателем
 *  или снят WB. Берётся из записи «Риски» — сам отзыв уже не получить. */
export interface DeletedReview {
  feedbackId: string;
  stars: number | null;
  text: string | null;
  reviewedAt: Date | null;
}

interface BuyoutGateResult {
  checked: number;
  frozen: GateDecision[];
  released: GateRelease[];
  /** Сняты замки, чей плохой отзыв удалён (12.11.2026). */
  releasedDeleted: Array<{ wbCode: string; deleted: DeletedReview }>;
  skippedByCap: number;
}

/**
 * Плохой отзыв этого заказа удалён, и других плохих у покупателя не осталось.
 *
 * Разморозка по удалению — только при чистой выдаче: тёзка-двойник или второй
 * отзыв того же человека, всё ещё ★1, держат замок.
 */
export function matchDeletedReview(
  order: GateOrder,
  feedbacks: WbFeedback[],
  deleted: Map<string, DeletedReview> | undefined,
): DeletedReview | null {
  const hit = deleted?.get(order.wbCode);
  if (!hit) return null;
  return matchBadReview(order, feedbacks) ? null : hit;
}

/**
 * Один прогон гейта: пометить заморозкой заказы, которые нельзя выкупать без
 * вмешательства, и снять свои же замки с тех, кто исправил или удалил отзыв.
 *
 * Идемпотентен по построению — `loadBuyableOrders` отдаёт только заказы без
 * активной заморозки и без снятой руками (снятая человеком возвращалась бы на
 * следующем прогоне), а `loadReviewHolds` — только замки самого гейта.
 * Размораживаем лишь по ПОЛНОЙ выдаче отзывов: потерянной страницей могла
 * оказаться как раз свежая ★1.
 */
export async function runBuyoutGate(deps: BuyoutGateDeps): Promise<BuyoutGateResult> {
  const now = deps.now ?? Date.now();
  const result: BuyoutGateResult = { checked: 0, frozen: [], released: [], releasedDeleted: [], skippedByCap: 0 };
  if (deps.enabled === false) return result;

  const orders = await deps.loadBuyableOrders();
  const holds = deps.loadReviewHolds && deps.release ? await deps.loadReviewHolds() : [];
  result.checked = orders.length;
  if (orders.length === 0 && holds.length === 0) return result;

  // Отзывы тянем один раз на прогон и только если есть кого проверять.
  const { feedbacks, complete } = await deps.loadFeedbacks()
    .catch(() => ({ feedbacks: [] as WbFeedback[], complete: false }));

  for (const order of orders) {
    const decision = decideGate(order, feedbacks, now);
    if (!decision) continue;
    if (result.frozen.length >= GATE_FREEZE_CAP) {
      result.skippedByCap += 1;
      continue;
    }
    const applied = await deps.freeze(decision.wbCode, decision.reason, decision);
    if (applied === false) continue;
    result.frozen.push(decision);
  }

  if (complete && deps.release) {
    for (const order of holds) {
      const fixed = matchFixedReview(order, feedbacks);
      if (fixed) {
        await deps.release(order.wbCode);
        result.released.push({ wbCode: order.wbCode, ...fixed });
        continue;
      }
      const deleted = matchDeletedReview(order, feedbacks, deps.deletedReviews);
      if (!deleted) continue;
      await deps.release(order.wbCode);
      result.releasedDeleted.push({ wbCode: order.wbCode, deleted });
    }
  }
  return result;
}
