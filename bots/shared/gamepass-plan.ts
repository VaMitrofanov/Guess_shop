/* ─────────────────────────────────────────────────────────────────────────────
   Что покупателю нужно сделать, чтобы заказ можно было выкупить.

   Одно место, где живут два решения, которые раньше принимались вразнобой —
   инструкцией на сайте, ботом и админом руками:

   1. **Сколько пассов просить создать под номинал.** До 1500 R$ — один пасс,
      больше — части не крупнее 1500 «чистых» (2000 → 1500 + 500, пассы за
      2143 и 715). 11.12.2026 потолок снимали («один пасс на любую сумму»),
      14.12.2026 владелец вернул: выкуп идёт с наших аккаунтов, и пасс до 1500
      на руки берёт любой из них, а пасс на 2858 — только крупный.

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
 * Потолок ОДНОЙ части, которую мы просим или создаём сами, — робуксы на руки
 * (решение владельца 14.12.2026, `docs/decisions/2026-12-14-split-1500.md`):
 * «на любом аккаунте создаёшь 200, 300, 500, 1000 — и 1500 получается, это
 * чистыми». Пасс до 1500 на руки (2143 R$) выкупает любой наш аккаунт, пасс на
 * 2858 — только крупный, и заказы на 2000 с одним пассом в декабре выкупали
 * руками. Кратности 500 больше нет: часть — любая от `MIN_AUTO_PART_ROBUX`.
 *
 * Уже присланный клиентом один пасс на всю сумму по-прежнему принимаем
 * (`isAllowedPartAmount`): отказ в готовом пассе — потерянный заказ.
 */
export const MAX_PASS_NET = 1500;

/**
 * Самая мелкая часть. Мельче 100 R$ (самый мелкий номинал ВБ) пасс в набор не
 * берём — это тестовые и случайные пассы, ради которых не стоит делать
 * отдельный выкуп; и сами такую часть не создаём.
 */
export const MIN_AUTO_PART_ROBUX = 100;

/**
 * Размеры пассов, которые мы создаём САМИ по ключу клиента — робуксы на руки
 * (владелец 14.12.2026): «надо создавать именно 200, 300, 500, 1000 робуксов
 * и 1500 (если ключ клиента у нас)». Такие пассы выкупает любой наш аккаунт;
 * заказ раскладывается на них «умной сортировкой» — `keyPassSplit`.
 */
export const KEY_PASS_SIZES = [1500, 1000, 500, 300, 200] as const;
const KEY_SIZE_SET = new Set<number>(KEY_PASS_SIZES);

/**
 * Годится ли пасс, ПРИСЛАННЫЙ покупателем, частью заказа.
 *
 * Весь заказ одним пассом — всегда. Часть набора — любая от `MIN_AUTO_PART_ROBUX`
 * до номинала заказа: что человек уже собрал, то и берём. Потолок 1500 —
 * правило того, что мы ПРОСИМ и создаём (`idealTargetsFor`, `planFromOwned`),
 * а не повод вернуть готовый набор.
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
 * Владелец просил «приоритет разбивке», когда у покупателя есть крупные пассы:
 * «2 гп по 1к или 1.5к и 500». А планировщик брал до 4 частей от 100 R$ — и
 * заказ на 1000 (12.12) собрал из четырёх мелких пассов, один из них дважды.
 * Это четыре выкупа вместо одного.
 *
 * Теперь автоматика (сайт, боты, автоподхват) собирает не больше ДВУХ частей
 * (или сколько частей в эталонном наборе, если их больше — 3200 = 1500 + 1500
 * + 200), каждая — от 500 R$ и не больше `MAX_PASS_NET`. То, что покупатель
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
 * Пассы, которые мы просим создать под этот номинал (в робуксах НА РУКИ).
 *
 * До `MAX_PASS_NET` — один пасс. Больше — куски по 1500 и остаток последней
 * частью: 2000 → 1500 + 500, 2600 → 1500 + 1100. Остаток мельче
 * `MIN_AUTO_PART_ROBUX` добираем из предыдущей части (1550 → 1450 + 100), чтобы
 * не выпускать пасс на десяток робуксов.
 *
 * Руками покупатель создаёт не больше ДВУХ пассов — инструкция на сайте и в
 * ботах ведёт ровно пару (`guide-steps.tsx`). Заказ больше 3000 R$ (бывает
 * только на сайте) остаётся ОДНИМ пассом: обрезанный набор хуже — он не
 * закрывает заказ вовсе. По ключу такие суммы делим сами (`keyPassSplit`).
 */
export const MANUAL_MAX_PARTS = 2;
export function idealTargetsFor(amount: number): number[] {
  if (!Number.isInteger(amount) || amount <= MAX_PASS_NET) return [amount];
  // Стандартная пара, если она есть (1700 → 1500 + 200, 2500 → 1500 + 1000):
  // руками и по ключу просим одно и то же.
  const standard = keyPassSplit(amount);
  if (standard && standard.length <= MANUAL_MAX_PARTS) return standard;
  if (Math.ceil(amount / MAX_PASS_NET) > MANUAL_MAX_PARTS) return [amount];
  const chunks: number[] = [];
  let rest = amount;
  while (rest > MAX_PASS_NET) {
    chunks.push(MAX_PASS_NET);
    rest -= MAX_PASS_NET;
  }
  if (rest > 0 && rest < MIN_AUTO_PART_ROBUX) {
    chunks[chunks.length - 1] -= MIN_AUTO_PART_ROBUX - rest;
    rest = MIN_AUTO_PART_ROBUX;
  }
  if (rest > 0) chunks.push(rest);
  return chunks;
}

/** Набор лучше: меньше частей, а при равном числе — крупные первыми. */
function betterSplit(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * «Умная сортировка» заказа на стандартные пассы `KEY_PASS_SIZES` — для
 * создания по ключу (владелец 14.12.2026: «при заказе 800 бот по ключу создаёт
 * 500 и 300»). Минимум частей, при равном числе — крупные первыми:
 * 800 → 500 + 300, 1200 → 1000 + 200, 2000 → 1500 + 500 (а не 1000 + 1000),
 * 2600 → 1500 + 500 + 300 + 300.
 *
 * `null` — сумма на стандартные пассы не раскладывается (250, 590: все размеры
 * кратны 100, а 100 из них не собрать) или нужно больше `MAX_AUTO_PARTS`
 * частей. Тогда создаём эталонный набор `idealTargetsFor`.
 */
export function keyPassSplit(amount: number): number[] | null {
  if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AUTO_PARTS * MAX_PASS_NET) return null;
  let found: number[] | null = null;
  const picked: number[] = [];
  // Перебор по невозрастанию размеров: частей ≤ 4, размеров 5 — сотни вариантов.
  const walk = (rest: number, from: number): void => {
    if (rest === 0) {
      if (!found || betterSplit(picked, found)) found = [...picked];
      return;
    }
    if (picked.length === MAX_AUTO_PARTS) return;
    for (let i = from; i < KEY_PASS_SIZES.length; i++) {
      const size = KEY_PASS_SIZES[i];
      if (size > rest) continue;
      picked.push(size);
      walk(rest - size, i);
      picked.pop();
    }
  };
  walk(amount, 0);
  return found;
}

/** Цены пассов под номинал по эталонному набору: 2000 → [2143, 715]. */
export function passPricesFor(amount: number): number[] {
  return idealTargetsFor(amount).map(expectedGamepassPrice);
}

/** «2 143 + 715 R$» — цены пассов под номинал одной строкой для текстов клиенту. */
export function passPricesText(amount: number): string {
  return `${passPricesFor(amount).map((price) => price.toLocaleString("ru-RU")).join(" + ")} R$`;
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

/**
 * Пассы, которые вообще можно взять в заказ: продаются, свободны, не дороже
 * номинала. Часть набора — от `minPart` до `MAX_PASS_NET` или стандартного
 * размера (`KEY_PASS_SIZES`: такие создаём сами по ключу — 300 из набора
 * 500 + 300 обязана засчитаться); пасс ровно на всю сумму берём любой (он уже
 * есть — просить другой незачем).
 */
function usableCandidates(owned: readonly OwnedPass[], orderAmount: number, minPart: number): OwnedPass[] {
  // Что просим создать, то и засчитываем — иначе цикл «создай ещё раз» (1600 → 1500 + 100).
  const asked = new Set(idealTargetsFor(orderAmount));
  return owned.filter((pass) => {
    if (pass.isForSale === false) return false;
    if (pass.busyWith) return false;
    // Цена = сумма заказа (1000 за заказ на 1000) — забытые 30 % комиссии, а не
    // часть набора: покупателю нужно поправить цену, а не досоздавать 300.
    if (Math.abs(pass.price - orderAmount) <= 2 && netFromPrice(pass.price) !== orderAmount) return false;
    const amount = netFromPrice(pass.price);
    if (!isAllowedPartAmount(amount, orderAmount)) return false;
    return amount === orderAmount || KEY_SIZE_SET.has(amount) || asked.has(amount) || (amount >= minPart && amount <= MAX_PASS_NET);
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
  const ideal = idealTargetsFor(orderAmount);
  // Частей — сколько в эталонном наборе или в наборе по ключу, если их больше
  // двух: набор, созданный нами (2600 = 1500 + 500 + 300 + 300), обязан собраться.
  const maxParts = options.maxParts ?? Math.max(AUTO_PLAN_MAX_PARTS, ideal.length, keyPassSplit(orderAmount)?.length ?? 0);
  const minPart = options.minPart ?? AUTO_PLAN_MIN_PART;
  const empty: CheckPlan = { kind: "empty", create: ideal.map(target) };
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
  // Недостающая часть — одна, не крупнее `MAX_PASS_NET` (кратности нет):
  // перебираем остатки подряд. Не влезает в одну часть — создаём набор заново.
  for (let rest = Math.min(orderAmount - minPart, MAX_PASS_NET); rest >= minPart; rest--) {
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
 * Пассы, которые создаём САМИ по ключу покупателя: стандартные размеры
 * `KEY_PASS_SIZES` «умной сортировкой» (`keyPassSplit`: 800 → 500 + 300,
 * 2000 → 1500 + 500); сумма, которая на них не раскладывается, — эталонный
 * набор `idealTargetsFor`.
 *
 * Что уже лежит на аккаунте, здесь не важно — руками покупатель ничего не
 * делает, а лишний пасс никому не мешает. 11–14.12.2026 по ключу создавался
 * один пасс на всю сумму (2858 за 2000) — такой берёт не каждый наш аккаунт.
 */
export function createTargetsFor(amount: number): CreateTarget[] {
  return (keyPassSplit(amount) ?? idealTargetsFor(amount)).map(target);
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
