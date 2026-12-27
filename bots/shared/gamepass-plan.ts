/* ─────────────────────────────────────────────────────────────────────────────
   Что покупателю нужно сделать, чтобы заказ можно было выкупить.

   Одно место, где живут два решения, которые раньше принимались вразнобой —
   инструкцией на сайте, ботом и админом руками:

   1. **Сколько пассов нужно под номинал.** До 1500 R$ — один пасс, больше —
      только набор из частей не крупнее 1500 «чистых» (2000 → 1500 + 500, пассы
      за 2143 и 715). Правило одно на «просим», «создаём» и «принимаем»
      (`needsSplit`): 14.12.2026 оно вошло в ядро только в первых двух, и бот
      продолжал просить и брать пасс за 2858 — исправлено 27.12.2026.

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

/** Roblox округляет цены: разница до двух робуксов — та же цена. */
export const PASS_PRICE_TOLERANCE = 2;

/** Та ли это цена, с которой придёт `amount` робуксов на руки. */
export const isPassPrice = (price: number, amount: number): boolean =>
  Math.abs(price - expectedGamepassPrice(amount)) <= PASS_PRICE_TOLERANCE;

/**
 * Потолок ОДНОГО пасса — робуксы на руки. Крупнее не просим, не создаём и не
 * принимаем ни на одном входе (владелец 27.12.2026: «2000 мы не принимаем, а
 * дробим заказы на 1500+500, 1000 х2 и тд»,
 * `docs/decisions/2026-12-27-no-pass-over-1500.md`). Пасс до 1500 на руки
 * (2143 R$) выкупает любой наш аккаунт, пасс за 2858 — только крупный.
 * Кратности нет: часть — любая от `MIN_AUTO_PART_ROBUX`.
 *
 * Заказы, принятые с одним крупным пассом раньше, выкупаются как есть: цену
 * там сверяет `src/lib/purchase-guard.ts`, а не это правило.
 */
export const MAX_PASS_NET = 1500;

/** Одним пассом такой заказ не закрыть — нужен набор. Единственный ответ на этот вопрос. */
export const needsSplit = (amount: number): boolean => Number.isFinite(amount) && amount > MAX_PASS_NET;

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
 * Крупнее `MAX_PASS_NET` — никогда, даже если он один закрывает весь заказ.
 * Весь заказ до 1500 одним пассом — всегда. Часть набора — любая от
 * `MIN_AUTO_PART_ROBUX`: что человек уже собрал (1000 × 2, 1200 + 800), то и берём.
 */
export function isAllowedPartAmount(amount: number, orderAmount: number): boolean {
  if (!Number.isInteger(amount) || amount <= 0 || amount > orderAmount) return false;
  if (amount > MAX_PASS_NET) return false;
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
 * Сколько пассов может быть в ЭТОМ заказе. Обычно четыре; заказ больше 6000 R$
 * четырьмя по 1500 не закрыть, поэтому ему — сколько нужно.
 */
export const maxPartsFor = (orderAmount: number): number =>
  needsSplit(orderAmount) ? Math.max(MAX_AUTO_PARTS, Math.ceil(orderAmount / MAX_PASS_NET)) : MAX_AUTO_PARTS;

/**
 * Самый длинный набор вообще: 100 000 R$ (`CUSTOM_MAX` калькулятора) частями по
 * 1500. Предел для списков, пришедших из базы и из запросов, — не цель: заказов
 * крупнее 3000 R$ за всё время не было.
 */
export const MAX_SET_PARTS = 67;
/**
 * Сколько пассов создаём одним ключом за раз: 20 × 1500 = 30 000 R$. Меньше
 * набора нельзя — он бы молча обрезался (до 24.09.2026 резался до двух), а без
 * предела нельзя, потому что на сайт список цен приходит из запроса.
 */
export const MAX_KEY_PASSES = 20;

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
 * + 200), каждая — от 500 R$ и не больше `MAX_PASS_NET`. Набор, который
 * покупатель прислал сам, мягче по мелким частям (`isAllowedPartAmount`: от
 * 100 R$, до `maxPartsFor` штук) — отказывать в уже собранном незачем.
 */
export const AUTO_PLAN_MAX_PARTS = 2;
export const AUTO_PLAN_MIN_PART = 500;

/** Номинал, который закрывает пасс с такой ценой: обратная сторона `ceil(x / 0.7)`.
 *  На руки после 30 % Roblox. Целочисленно: `2910 * 0.7` во float — 2036.999…, а не 2037. */
export const netFromPrice = (price: number): number => Math.floor((price * 7) / 10);

/**
 * Цена равна сумме заказа (1000 за заказ на 1000) — забытые 30 % комиссии, а не
 * часть набора. Кроме цены, которую мы сами и просим: заказ на 2143 R$ — это
 * 1500 + 643, и пасс за 2143 там первая часть.
 */
export const isForgottenFee = (price: number, orderAmount: number): boolean =>
  Math.abs(price - orderAmount) <= PASS_PRICE_TOLERANCE && netFromPrice(price) !== orderAmount &&
  !idealTargetsFor(orderAmount).some((amount) => isPassPrice(price, amount));

export interface PlanOptions {
  /** Сколько частей заказ может получить (по умолчанию `AUTO_PLAN_MAX_PARTS`). */
  maxParts?: number;
  /** Самая мелкая часть набора (по умолчанию `AUTO_PLAN_MIN_PART`). Весь заказ до 1500 одним пассом — всегда. */
  minPart?: number;
}

/** Стандартный набор (`keyPassSplit`) просим создать руками, только если это пара. */
export const MANUAL_MAX_PARTS = 2;

/**
 * Пассы, которые мы просим создать под этот номинал (в робуксах НА РУКИ).
 *
 * До `MAX_PASS_NET` — один пасс. Больше — куски по 1500 и остаток последней
 * частью: 2000 → 1500 + 500, 2600 → 1500 + 1100, 4500 → 1500 × 3. Остаток
 * мельче `MIN_AUTO_PART_ROBUX` добираем из предыдущей части (1550 → 1450 + 100),
 * чтобы не выпускать пасс на десяток робуксов.
 */
export function idealTargetsFor(amount: number): number[] {
  if (!Number.isInteger(amount) || amount <= MAX_PASS_NET) return [amount];
  // Стандартная пара, если она есть (1700 → 1500 + 200, 2500 → 1500 + 1000):
  // руками и по ключу просим одно и то же.
  const standard = keyPassSplit(amount);
  if (standard && standard.length <= MANUAL_MAX_PARTS) return standard;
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

/**
 * Сколько робуксов закрывает пасс с такой ценой в ЭТОМ заказе. Цена рядом с той,
 * что мы просим (±2 R$), — тот же номинал: 2141 и 2145 — это те же 1500. Одному
 * пассу на весь заказ такой допуск был всегда; без него набор «не сходился» бы
 * на один робукс. Подходят два номинала (2999 = 1500 + 1499: 2143 и 2142 R$) —
 * берём ближайший по цене, иначе 1499 засчитался бы как 1500.
 */
export function passAmountFor(price: number, orderAmount: number): number {
  const miss = (amount: number): number => Math.abs(price - expectedGamepassPrice(amount));
  const [asked] = [...idealTargetsFor(orderAmount), ...KEY_PASS_SIZES]
    .filter((amount) => amount <= orderAmount && isPassPrice(price, amount))
    .sort((a, b) => miss(a) - miss(b));
  return asked ?? netFromPrice(price);
}

/**
 * Какую ЧАСТЬ заказа закрывает пасс с такой ценой. `null` — частью он быть не
 * может: закрывает заказ целиком, крупнее `MAX_PASS_NET`, слишком мелкий или
 * это цена с забытой комиссией.
 */
export function partAmountOf(price: number, orderAmount: number): number | null {
  if (isForgottenFee(price, orderAmount)) return null;
  const amount = passAmountFor(price, orderAmount);
  return amount < orderAmount && isAllowedPartAmount(amount, orderAmount) ? amount : null;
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

/** Одинаковые цены — вместе: [2143, 2143, 286] → 2143 × 2, 286 × 1. */
function groupPrices(prices: readonly number[]): Array<{ price: number; count: number }> {
  const groups: Array<{ price: number; count: number }> = [];
  for (const price of prices) {
    const known = groups.find((g) => g.price === price);
    if (known) known.count++;
    else groups.push({ price, count: 1 });
  }
  return groups;
}

/** «2 143 + 715 R$» — цены одной строкой. Длинный набор одинаковые пассы считает: «2 143 × 5 + 715 R$». */
export function pricesText(prices: readonly number[]): string {
  const nf = (n: number) => n.toLocaleString("ru-RU");
  if (prices.length <= MAX_AUTO_PARTS) return `${prices.map(nf).join(" + ")} R$`;
  return `${groupPrices(prices).map((g) => (g.count > 1 ? `${nf(g.price)} × ${g.count}` : nf(g.price))).join(" + ")} R$`;
}

/** То же — цены пассов, которые нужны под номинал. */
export const passPricesText = (amount: number): string => pricesText(passPricesFor(amount));

/* ── Слова про цену — одни на ботов, чат WB, ИИ и сайт ─────────────────────
   До 27.12.2026 каждый экран считал цену сам (`Math.ceil(x / 0.7)`), и правило
   «не больше 1500» до приветствий и шага «уже есть пасс» просто не дошло.
   Своей арифметики вне ядра больше нет — сторожит `price-formula-guard.test.ts`.
   ───────────────────────────────────────────────────────────────────────── */

const COUNT_WORDS = ["", "один", "два", "три", "четыре"];

/** «два геймпасса», «пять» и больше — цифрой: «6 геймпассов». */
export function passCountText(count: number): string {
  if (count <= 1) return "один геймпасс";
  if (count <= 4) return `${COUNT_WORDS[count]} геймпасса`;
  const teen = count % 100 >= 11 && count % 100 <= 14;
  const last = count % 10;
  return `${count} ${!teen && last === 1 ? "геймпасс" : !teen && last >= 2 && last <= 4 ? "геймпасса" : "геймпассов"}`;
}

/** Обернуть цену: `<b>` в TG, ничего — в ВК и чате WB. */
type PriceMark = (text: string) => string;
const plainMark: PriceMark = (text) => text;

/** Список цен словами: «2143 R$ и 715 R$», «по 2143 R$», «два по 2143 R$ и один за 286 R$». */
function pricesPhrase(prices: readonly number[], mark: PriceMark): { all: boolean; text: string } {
  const groups = groupPrices(prices);
  if (groups.length === 1) return { all: true, text: `по ${mark(`${groups[0].price} R$`)}` };
  const repeated = groups.some((g) => g.count > 1);
  const items = groups.map((g) => {
    const price = mark(`${g.price} R$`);
    if (!repeated) return `за ${price}`;
    return g.count > 1 ? `${COUNT_WORDS[g.count] ?? g.count} по ${price}` : `один за ${price}`;
  });
  return { all: false, text: `${items.slice(0, -1).join(", ")} и ${items[items.length - 1]}` };
}

/**
 * Какие пассы нужны, словами: «геймпасс за 715 R$», «два геймпасса: за 2143 R$
 * и за 715 R$», «два геймпасса по 2143 R$». Числа без пробела — их набирают в
 * поле цены Roblox.
 */
export function passesText(prices: readonly number[], mark: PriceMark = plainMark): string {
  if (prices.length <= 1) return `геймпасс за ${mark(`${prices[0] ?? 0} R$`)}`;
  const phrase = pricesPhrase(prices, mark);
  return `${passCountText(prices.length)}${phrase.all ? " " : ": "}${phrase.text}`;
}

/** В середине фразы: «нужен геймпасс за 715 R$» / «нужны два геймпасса: за 2143 R$ и за 715 R$». */
export const needPhrase = (prices: readonly number[], mark?: PriceMark): string =>
  `${prices.length > 1 ? "нужны" : "нужен"} ${passesText(prices, mark)}`;

/** То же с начала фразы: «Нужен геймпасс за 715 R$». */
export const needText = (prices: readonly number[], mark?: PriceMark): string =>
  needPhrase(prices, mark).replace(/^н/, "Н");

/** Пассы под номинал заказа словами (`passesText`). */
export const neededPassesText = (amount: number, mark?: PriceMark): string => passesText(passPricesFor(amount), mark);

/** Строка-подпись: «цена геймпасса 715 R$» или «нужны два геймпасса: за 2143 R$ и за 715 R$». */
export function passPriceLabel(amount: number, mark: PriceMark = plainMark): string {
  return needsSplit(amount)
    ? `нужны ${neededPassesText(amount, mark)}`
    : `цена геймпасса ${mark(`${expectedGamepassPrice(amount)} R$`)}`;
}

/** Отдельная строка: «Цена геймпасса: 715 R$» или «Нужны два геймпасса: за 2143 R$ и за 715 R$». */
export const passPriceLine = (amount: number, mark: PriceMark = plainMark): string =>
  needsSplit(amount)
    ? `Нужны ${neededPassesText(amount, mark)}`
    : `Цена геймпасса: ${mark(`${expectedGamepassPrice(amount)} R$`)}`;

/** После «→» и «создайте»: «геймпасс 715 R$» или «два геймпасса: за 2143 R$ и за 715 R$». */
export const passShortText = (amount: number, mark: PriceMark = plainMark): string =>
  needsSplit(amount)
    ? neededPassesText(amount, mark)
    : `геймпасс ${mark(`${expectedGamepassPrice(amount)} R$`)}`;

/** Жирная цена в Telegram: `passPriceLine(amount, boldMark)`. */
export const boldMark: PriceMark = (text) => `<b>${text}</b>`;

/**
 * Что сделать и найти: «геймпасс (цена ровно 715 R$) и найдёте его» или «два
 * геймпасса (за 2143 R$ и за 715 R$) и найдёте их» — после «создадите».
 */
export function passesToCreate(amount: number, mark: PriceMark = plainMark): string {
  if (!needsSplit(amount)) return `геймпасс (цена ровно ${mark(`${expectedGamepassPrice(amount)} R$`)}) и найдёте его`;
  const prices = passPricesFor(amount);
  return `${passCountText(prices.length)} (${pricesPhrase(prices, mark).text}) и найдёте их`;
}

/** Правило цены целой фразой — для подсказок «пришлите ссылку или номер». */
export function passPriceRule(amount: number, mark: PriceMark = plainMark): string {
  return needsSplit(amount)
    ? `Нужны ${neededPassesText(amount, mark)} — цена ровно такая`
    : `Цена геймпасса должна быть ровно ${mark(`${expectedGamepassPrice(amount)} R$`)}`;
}

/**
 * Пара одинаковых стандартных пассов вместо эталонной: 2000 → 1000 + 1000
 * (два по 1429 R$). `null` — такой пары нет или она и есть эталонная.
 */
export function evenPairPrice(amount: number): number | null {
  const half = amount / 2;
  if (!needsSplit(amount) || !KEY_SIZE_SET.has(half)) return null;
  const ideal = idealTargetsFor(amount);
  return ideal.length === 2 && ideal[0] === half ? null : expectedGamepassPrice(half);
}

/** Почему один пасс не годится и что нужно вместо него — без разметки (сайт, касса, админка). */
export function needsSplitMessage(orderAmount: number): string {
  const nf = (n: number) => n.toLocaleString("ru-RU");
  const even = evenPairPrice(orderAmount);
  return (
    `Заказ на ${nf(orderAmount)} R$ одним геймпассом не закрыть: с одного выкупаем не больше ${nf(MAX_PASS_NET)} R$ на руки. ` +
    `Нужны ${neededPassesText(orderAmount)}${even ? ` (подойдут и два по ${even} R$)` : ""}.`
  );
}

/** Цены, с которыми пасс вообще может войти в этот заказ, — для «проверьте цену». */
export function acceptablePrices(amount: number): number[] {
  const even = evenPairPrice(amount);
  return [...new Set([...passPricesFor(amount), ...(even ? [even] : [])])];
}

/** «2143 R$ или 715 R$» — цена, которую можно поставить ОДНОМУ пассу этого заказа. */
export const passPriceChoice = (amount: number, mark: PriceMark = plainMark): string =>
  acceptablePrices(amount).map((price) => mark(`${price} R$`)).join(" или ");

export interface OwnedPass {
  gamepassId: string;
  name: string;
  price: number;
  image?: string | null;
  isForSale?: boolean;
  /** Активный заказ, который уже стоит на этом пассе: занятый пасс не берём. */
  busyWith?: string | null;
  /**
   * Покупатель прислал его сам, ссылкой или номером. Поиск по нику такой пасс
   * может не видеть (закрытый инвентарь), поэтому бот помнит его, пока набор не
   * собран: 1500 и 500 можно прислать двумя сообщениями.
   */
  sent?: boolean;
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

/** Пасс, годный в набор, и номинал, который он закроет. */
interface Candidate {
  pass: OwnedPass;
  amount: number;
}

/**
 * Пассы, которые вообще можно взять в заказ: продаются, свободны, не дороже
 * номинала и не крупнее `MAX_PASS_NET`. Часть набора — от `minPart` или
 * стандартного размера (`KEY_PASS_SIZES`: такие создаём сами по ключу — 300 из
 * набора 500 + 300 обязана засчитаться); пасс ровно на весь заказ до 1500 —
 * любой (он уже есть — просить другой незачем).
 */
function usableCandidates(owned: readonly OwnedPass[], orderAmount: number, minPart: number): Candidate[] {
  // Что просим создать, то и засчитываем — иначе цикл «создай ещё раз» (1600 → 1500 + 100).
  const asked = new Set(idealTargetsFor(orderAmount));
  return owned.flatMap((pass) => {
    if (pass.isForSale === false || pass.busyWith) return [];
    // Забытая комиссия: покупателю нужно поправить цену, а не досоздавать 300.
    if (isForgottenFee(pass.price, orderAmount)) return [];
    const amount = passAmountFor(pass.price, orderAmount);
    if (!isAllowedPartAmount(amount, orderAmount)) return [];
    const fits = amount === orderAmount || KEY_SIZE_SET.has(amount) || asked.has(amount) || amount >= minPart;
    return fits ? [{ pass, amount }] : [];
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
function assign(amounts: readonly number[], candidates: readonly Candidate[]): PlanPart[] {
  const byAmount = new Map<number, OwnedPass[]>();
  for (const { pass, amount } of candidates) {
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

  const table = changeTable(orderAmount, candidates.map((c) => c.amount));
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

/**
 * Один список пассов из нескольких источников (прошлые присланные, поиск по
 * нику, только что присланный): один пасс — одна строка, последний источник
 * главнее — у него цена свежее.
 */
export function mergeOwned(...lists: ReadonlyArray<readonly OwnedPass[]>): OwnedPass[] {
  const byId = new Map<string, OwnedPass>();
  for (const pass of lists.flat()) byId.set(pass.gamepassId, pass);
  return [...byId.values()];
}

/**
 * Присланные покупателем пассы — первыми, самый свежий раньше всех, за ними
 * найденные поиском по нику. Из двух одинаковых номиналов в набор идёт первый:
 * только что присланный пасс не проигрывает случайно найденному. Цену давно
 * присланного обновляет поиск — её могли поправить.
 */
export function ownedWithSent(sent: readonly OwnedPass[], found: readonly OwnedPass[]): OwnedPass[] {
  const fresh = new Map(found.map((pass) => [pass.gamepassId, pass]));
  const sentIds = new Set(sent.map((pass) => pass.gamepassId));
  return [
    ...sent.map((pass) => ({ ...(fresh.get(pass.gamepassId) ?? pass), sent: true })),
    ...found.filter((pass) => !sentIds.has(pass.gamepassId)),
  ];
}

/** Пасс, которым закрывается заказ или его часть. */
export interface ClosingPass {
  gamepassId: string;
  name: string;
  price: number;
  amount: number;
}

/**
 * Что из выставленного УЖЕ закрывает заказ целиком: один пасс нужной цены или
 * набор из разных пассов. `null` — чего-то не хватает.
 *
 * Одно правило на всё, что ставит пасс без покупателя: автоподхват, GP-watch и
 * его кнопку «Да, это мой», смену ника, «Оповестить» в админке. Заказ больше
 * 1500 одним пассом здесь не закрывается (27.12.2026). Набор с повтором одного
 * пасса не предлагаем: на это соглашается только сам покупатель.
 */
export function closingPasses(orderAmount: number, owned: readonly OwnedPass[], options: PlanOptions = {}): ClosingPass[] | null {
  if (!needsSplit(orderAmount)) {
    const want = expectedGamepassPrice(orderAmount);
    const single = owned
      .filter((pass) => pass.isForSale !== false && !pass.busyWith && isPassPrice(pass.price, orderAmount))
      .sort((a, b) => Math.abs(a.price - want) - Math.abs(b.price - want))[0];
    if (single) return [{ gamepassId: single.gamepassId, name: single.name, price: single.price, amount: orderAmount }];
  }
  const plan = planFromOwned(orderAmount, owned, options);
  if (plan.kind !== "ready") return null;
  return plan.parts.map((part) => ({ gamepassId: part.gamepassId, name: part.name, price: part.price, amount: part.amount }));
}

/**
 * Набор из пассов, которые покупатель прислал сам, — мягче собранного нами:
 * части от 100 R$ и до `maxPartsFor` штук. Отказывать в уже собранном незачем.
 */
export function sentSet(orderAmount: number, sent: readonly OwnedPass[]): PlanPart[] | null {
  const parts = closingPasses(orderAmount, sent, { minPart: MIN_AUTO_PART_ROBUX, maxParts: maxPartsFor(orderAmount) });
  return parts && parts.length > 1 ? parts.map((part) => ({ ...part, repeat: false })) : null;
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
