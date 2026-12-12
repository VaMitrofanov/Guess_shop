/* ─────────────────────────────────────────────────────────────────────────────
   Что покупателю нужно сделать, чтобы заказ можно было выкупить.

   Одно место, где живут два решения, которые раньше принимались вразнобой —
   инструкцией на сайте, ботом и админом руками:

   1. **Сколько пассов просить создать под номинал.** Один на всю сумму
      (11.12.2026). До этого заказ больше 1500 R$ дробился (2000 → 2143 + 715):
      наши аккаунты-доноры держали по 1500 «чистых». Выкуп давно идёт через
      площадку, и пасс на 2858 R$ она берёт целиком.

   2. **Что делать с тем, что у покупателя уже выставлено.** Раньше страница
      спрашивала «создайте пасс ровно за N» и не смотрела на аккаунт вовсе. При
      этом заказ на 1000 закрывается двумя выкупами пасса на 715 (по 500 на
      руки) — просить создавать что-то ещё незачем. Здесь это считается
      разменом без остатка: тот же приём, что в `planSplitFor`, но без её
      требования «частей минимум две» и с ответом «достроить одним пассом»,
      когда точная сумма не набирается вовсе.

   Инвариант общий с разбивкой: сумма номиналов частей равна номиналу заказа
   ровно, без допуска. Цену каждой части считает прайс-гард
   (`expectedGamepassPrice`), своей арифметики здесь нет.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * Ядро живёт в `bots/shared`, а не в `src/lib`: боты не умеют импортировать из
 * `src/`, а веб из `bots/shared` умеет. Разбор «что делать с этим заказом»
 * читают ОБА контура — инструкция на сайте и ветка ника в TG/VK, — и копия
 * здесь означала бы, что сайт и бот просят у покупателя разные пассы.
 * `src/lib/gamepass-plan.ts` — переэкспорт этого файла.
 */

/**
 * Минимальный номинал части. Тот же порог, что у ручной разбивки заказа
 * (`src/lib/order-gamepass-split.ts` переэкспортирует эту константу): часть
 * мельче десяти робуксов не окупает возни с отдельным донором.
 */
export const MIN_SPLIT_PART_ROBUX = 10;

/**
 * Цена пасса, с которой покупателю придёт ровно `amount` робуксов: Roblox
 * забирает 30 % с продажи. Эталон прайс-гарда выкупа — `src/lib/purchase-guard.ts`
 * берёт формулу отсюда, чтобы «сколько просить» и «за сколько выкупаем» не
 * разъехались.
 */
export const expectedGamepassPrice = (amount: number): number => Math.ceil(amount / 0.7);

/**
 * Самая мелкая часть, которую автоматика берёт из уже выставленных пассов.
 *
 * Потолка у части больше нет (11.12.2026): выкуп идёт через площадку (сайт /
 * RBXRUBY), и она берёт пасс на 2858 R$ целиком — Z6XQ2LL выкуплен одним пассом
 * за час. Раньше части были не больше 1500 и кратны 500: это держали наши
 * аккаунты-доноры (1500 «чистых» на аккаунт, огрызки после выкупа). Мельче
 * 100 R$ (самый мелкий номинал ВБ) пасс в набор не берём — это тестовые и
 * случайные пассы, ради которых не стоит делать отдельный выкуп.
 */
export const MIN_AUTO_PART_ROBUX = 100;

/**
 * Годится ли пасс с таким номиналом частью заказа.
 *
 * Весь заказ одним пассом — всегда. Часть набора — любая от `MIN_AUTO_PART_ROBUX`
 * до номинала заказа: какие пассы у покупателя уже есть, такими и собираем.
 */
export function isAllowedPartAmount(amount: number, orderAmount: number): boolean {
  if (!Number.isInteger(amount) || amount <= 0 || amount > orderAmount) return false;
  return amount === orderAmount || amount >= MIN_AUTO_PART_ROBUX;
}

/**
 * Сколько частей заказ может получить без участия админа.
 *
 * Каждая часть — отдельный выкуп с отдельного донора: повтор одного пасса с
 * того же аккаунта Roblox вернёт `AlreadyOwned`. Четыре части — потолок, за
 * которым набор перестаёт быть «удобнее выкупать» и становится работой.
 */
export const MAX_AUTO_PARTS = 4;

/**
 * Набор, который мы ПРЕДЛАГАЕМ сами из уже выставленных пассов (12.12.2026).
 *
 * 11.12 владелец снял потолок 1500 и просил «приоритет разбивке», когда у
 * покупателя есть крупные пассы: «2 гп по 1к или 1.5к и 500». А планировщик
 * брал до 4 частей от 100 R$ — и заказ на 1000 (12.12) собрал из четырёх
 * мелких пассов, один из них дважды. Это четыре выкупа вместо одного.
 *
 * Теперь автоматика (сайт, боты, автоподхват) собирает не больше ДВУХ частей,
 * каждая — от 500 R$; иначе просим один пасс на всю сумму. То, что покупатель
 * прислал сам, проверяет прежнее правило (`MAX_AUTO_PARTS`,
 * `isAllowedPartAmount`): отказывать в уже собранном наборе — терять заказ.
 */
export const AUTO_PLAN_MAX_PARTS = 2;
export const AUTO_PLAN_MIN_PART = 500;

/** Номинал, который закрывает пасс с такой ценой: обратная сторона `ceil(x / 0.7)`. */
/** На руки после 30 % Roblox. Целочисленно: `2910 * 0.7` во float — 2036.999…, а не 2037. */
export const netFromPrice = (price: number): number => Math.floor((price * 7) / 10);

export interface PlanOptions {
  /** Сколько частей заказ может получить (по умолчанию `AUTO_PLAN_MAX_PARTS`). */
  maxParts?: number;
  /** Самая мелкая часть набора (по умолчанию `AUTO_PLAN_MIN_PART`). Весь заказ одним пассом — всегда. */
  minPart?: number;
}

/**
 * Пассы, которые мы просим создать под этот номинал (в робуксах НА РУКИ):
 * всегда ОДИН на всю сумму — покупателю один пасс проще двух, а выкупает его
 * площадка целиком. Набор собираем только из того, что уже выставлено
 * (`planFromOwned`).
 */
export function idealTargetsFor(amount: number): number[] {
  return [amount];
}

export interface OwnedPass {
  gamepassId: string;
  name: string;
  price: number;
  image?: string | null;
  isForSale?: boolean;
  /** Активный заказ, который уже стоит на этом пассе: занятый пасс не берём. */
  busyWith?: string | null;
}

export interface PlanPart {
  gamepassId: string;
  name: string;
  price: number;
  image?: string | null;
  /** Номинал этой части — робуксы, которые она приносит покупателю. */
  amount: number;
  /** Этот же пасс уже стоит в наборе выше: выкупать его будет другой донор. */
  repeat: boolean;
}

export interface CreateTarget {
  /** Цена, которую надо выставить в Roblox. */
  price: number;
  /** Сколько робуксов с неё придёт на руки. */
  amount: number;
}

export type CheckPlan =
  /** Заказ закрывается тем, что уже выставлено, и каждый пасс берётся один раз. */
  | { kind: "ready"; parts: PlanPart[] }
  /** Закрывается, но какой-то пасс придётся выкупить несколько раз. */
  | { kind: "assembled"; parts: PlanPart[] }
  /** Точной суммы не набрать; засчитываем что есть и просим создать ОДИН пасс. */
  | { kind: "build"; parts: PlanPart[]; create: CreateTarget }
  /** Годных пассов нет вовсе — создаём набор с нуля. */
  | { kind: "empty"; create: CreateTarget[] };

const target = (amount: number): CreateTarget => ({ amount, price: expectedGamepassPrice(amount) });

/** Пассы, которые вообще можно взять в заказ: продаются, свободны, не дороже номинала. */
function usableCandidates(owned: readonly OwnedPass[], orderAmount: number, minPart: number): OwnedPass[] {
  return owned.filter((pass) => {
    if (pass.isForSale === false) return false;
    if (pass.busyWith) return false;
    // Цена = сумма заказа (1000 за заказ на 1000) — забытые 30 % комиссии, а не
    // часть набора: покупателю нужно поправить цену, а не досоздавать 300.
    if (Math.abs(pass.price - orderAmount) <= 2 && netFromPrice(pass.price) !== orderAmount) return false;
    const amount = netFromPrice(pass.price);
    return isAllowedPartAmount(amount, orderAmount) && (amount === orderAmount || amount >= minPart);
  });
}

/**
 * Размен `total` номиналами `amounts` без остатка, минимальным числом частей.
 *
 * Своя ДП, а не `planSplitFor`, по двум причинам: там жёстко «частей минимум
 * две» (нам нужен и случай одного пасса ровно под номинал), и там нельзя
 * спросить «а на сколько частей хватит, если одну я досоздам».
 */
interface ChangeTable {
  /** `best[v]` — минимум частей, которыми набирается ровно `v`. */
  best: number[];
  /** `from[v]` — номинал последней части в этом наборе. */
  from: number[];
}

/** Одна таблица размена на весь разбор: перебор остатков ниже читает её же. */
function changeTable(total: number, amounts: readonly number[]): ChangeTable | null {
  if (!Number.isInteger(total) || total <= 0 || total > 200_000) return null;
  const coins = [...new Set(amounts)].filter((a) => Number.isInteger(a) && a > 0 && a <= total);
  if (coins.length === 0) return null;

  const best = new Array<number>(total + 1).fill(Infinity);
  const from = new Array<number>(total + 1).fill(0);
  best[0] = 0;
  for (let value = 1; value <= total; value++) {
    for (const coin of coins) {
      if (coin > value) continue;
      const candidate = best[value - coin] + 1;
      if (candidate < best[value]) { best[value] = candidate; from[value] = coin; }
    }
  }
  return { best, from };
}

function reconstruct(table: ChangeTable, total: number, maxParts: number): number[] | null {
  if (maxParts <= 0 || !Number.isFinite(table.best[total]) || table.best[total] > maxParts) return null;
  const picked: number[] = [];
  for (let rest = total; rest > 0; rest -= table.from[rest]) picked.push(table.from[rest]);
  // Крупные части первыми: их выкупать дороже, срываться лучше на мелкой.
  return picked.sort((a, b) => b - a);
}

/**
 * Раздача конкретных пассов под выбранные номиналы.
 *
 * Одинаковые номиналы разводятся по РАЗНЫМ пассам, пока разные есть: два пасса
 * по 500 лучше, чем один и тот же дважды — меньше возни с донорами.
 */
function assign(amounts: readonly number[], candidates: readonly OwnedPass[]): PlanPart[] {
  const byAmount = new Map<number, OwnedPass[]>();
  for (const pass of candidates) {
    const amount = netFromPrice(pass.price);
    const bucket = byAmount.get(amount);
    if (bucket) bucket.push(pass);
    else byAmount.set(amount, [pass]);
  }
  const cursor = new Map<number, number>();
  const seen = new Set<string>();
  return amounts.map((amount) => {
    const pool = byAmount.get(amount) ?? [];
    const index = cursor.get(amount) ?? 0;
    cursor.set(amount, index + 1);
    const pass = pool[index % Math.max(1, pool.length)];
    const repeat = seen.has(pass.gamepassId);
    seen.add(pass.gamepassId);
    return {
      gamepassId: pass.gamepassId,
      name: pass.name,
      price: pass.price,
      image: pass.image ?? null,
      amount,
      repeat,
    };
  });
}

/**
 * Что делать с этим заказом, глядя на то, что у покупателя уже выставлено.
 *
 * Порядок веток — от самого дешёвого для покупателя действия к самому дорогому:
 * ничего не делать → подтвердить набор с повтором → создать один пасс →
 * создать всё с нуля.
 */
export function planFromOwned(
  orderAmount: number,
  owned: readonly OwnedPass[],
  options: PlanOptions = {},
): CheckPlan {
  const maxParts = options.maxParts ?? AUTO_PLAN_MAX_PARTS;
  const minPart = options.minPart ?? AUTO_PLAN_MIN_PART;
  const empty: CheckPlan = { kind: "empty", create: idealTargetsFor(orderAmount).map(target) };
  if (!Number.isInteger(orderAmount) || orderAmount < MIN_SPLIT_PART_ROBUX) return empty;

  const candidates = usableCandidates(owned, orderAmount, minPart);
  if (candidates.length === 0) return empty;

  const amounts = candidates.map((pass) => netFromPrice(pass.price));
  const table = changeTable(orderAmount, amounts);
  if (!table) return empty;

  const full = reconstruct(table, orderAmount, maxParts);
  if (full) {
    const parts = assign(full, candidates);
    return { kind: parts.some((part) => part.repeat) ? "assembled" : "ready", parts };
  }

  // Точной суммы не собрать. Ищем, сколько можно закрыть уже выставленным,
  // чтобы остаток закрылся ОДНИМ новым пассом: два новых пасса вместо одного —
  // это уже не «достроить», а сделать заново.
  let bestRest = 0;
  let bestParts = Infinity;
  // Недостающая часть — любая годная (`isAllowedPartAmount`): потолка и
  // кратности больше нет, поэтому перебираем все остатки подряд.
  for (let rest = orderAmount - minPart; rest >= minPart; rest--) {
    const covered = table.best[orderAmount - rest];
    if (!Number.isFinite(covered) || covered > maxParts - 1) continue;
    // При равном числе частей берём БОЛЬШИЙ остаток: покупателю в любом случае
    // создавать один пасс, а выкупов выходит меньше.
    if (covered < bestParts || (covered === bestParts && rest > bestRest)) {
      bestParts = covered;
      bestRest = rest;
    }
  }
  if (bestRest > 0) {
    const cover = reconstruct(table, orderAmount - bestRest, maxParts - 1)!;
    return { kind: "build", parts: assign(cover, candidates), create: target(bestRest) };
  }

  return empty;
}

/**
 * Пассы, которые создаём САМИ по ключу покупателя: один на всю сумму.
 *
 * Что уже лежит на аккаунте, здесь не важно — руками покупатель ничего не
 * делает, а лишний пасс никому не мешает. До 11.12.2026 по ключу создавался
 * донорский набор (2000 → 2143 + 715).
 */
export function createTargetsFor(amount: number): CreateTarget[] {
  return idealTargetsFor(amount).map(target);
}

/** Робуксы, которые уже закрыты выставленными пассами. */
export function coveredRobux(plan: CheckPlan): number {
  if (plan.kind === "empty") return 0;
  return plan.parts.reduce((sum, part) => sum + part.amount, 0);
}

/** Пассы, которые покупателю ещё предстоит создать. */
export function targetsToCreate(plan: CheckPlan): CreateTarget[] {
  if (plan.kind === "empty") return plan.create;
  if (plan.kind === "build") return [plan.create];
  return [];
}
