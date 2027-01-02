/**
 * Разбиение выкупа: один заказ закрывается несколькими геймпассами.
 *
 * Зачем это существует. Прайс-гард (`checkGamepassPrice`) сверяет цену пасса с
 * номиналом ЗАКАЗА: заказ на 1000 R$ ждёт пасс ровно за 1429.
 * Пока номинал один, заказ, под который покупатель выставил три пасса по 300 и 400,
 * выкупить нельзя вообще — каждый из них выглядит как «цена не та». Разбиение
 * даёт каждой части собственный номинал, и гард сверяется с ним.
 *
 * Инвариант один и он жёсткий: **сумма номиналов частей равна номиналу заказа**.
 * Он проверяется и при записи разбиения, и повторно перед каждой покупкой —
 * между этими моментами часть могли отредактировать, а разошедшаяся сумма
 * означает, что покупатель получит не то количество робуксов, за которое
 * заплатил. Ослаблять его нельзя: именно он заменяет собой прайс-гард заказа.
 *
 * **Один и тот же пасс может стоять в нескольких частях.** У покупателя часто
 * выставлен один пасс на 1000, а заказ — на 2000: тогда две части ссылаются на
 * один `gamepassId`. Это законно, потому что части покупаются РАЗНЫМИ донорами
 * (в очереди аккаунты по 2-3 тысячи, и заказ и так растаскивается по ним).
 * Ограничение здесь одно: номинал у повторов обязан совпадать — цена у пасса
 * одна. Ответственность «второй раз — с другого донора» лежит на админе, и об
 * этом прямо предупреждает модалка: тот же донор получит `AlreadyOwned`.
 */

import {
  MAX_PASS_NET, MIN_SPLIT_PART_ROBUX, PASS_PRICE_TOLERANCE, expectedGamepassPrice, isAllowedPartAmount, needsSplit, needsSplitMessage,
} from "./gamepass-plan";

/** Порог части — общий с разбором плана: пасс дешевле 2 R$ не выставить. */
export { MIN_SPLIT_PART_ROBUX } from "./gamepass-plan";
/** Больше частей — это уже не «удобнее выкупать», а рассыпанный заказ. */
export const MAX_SPLIT_PARTS = 10;

/**
 * Можно ли поставить на заказ ОДИН пасс. Больше 1500 на руки — нет, и из админки
 * тоже (владелец 27.12.2026: «2000 мы не принимаем, а дробим»): текст говорит,
 * какие пассы нужны и где собрать набор. `null` — можно.
 */
export function singlePassRefusal(orderAmount: number): string | null {
  return needsSplit(orderAmount) ? `${needsSplitMessage(orderAmount)} Соберите набор: «🧩 Разбить выкуп».` : null;
}

type SplitPartInput = {
  gamepassId: string;
  amount: number;
};

export type SplitPart = SplitPartInput & {
  position: number;
  gamepassUrl: string;
  /** Цена, которую обязан показывать этот пасс: `expectedGamepassPrice(amount)`. */
  expectedPrice: number;
};

export class SplitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SplitError";
  }
}

const ID_RE = /^\d{3,20}$/;

/** Принимает и голый ID, и ссылку — админ копирует то, что под рукой. */
export function parseSplitGamepassId(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (ID_RE.test(value)) return value;
  const m = value.match(/game-pass(?:es)?\/(\d+)/i) ?? value.match(/game_pass(?:es)?\/(\d+)/i);
  return m && ID_RE.test(m[1]) ? m[1] : null;
}

/**
 * Разбор и проверка разбиения. Бросает `SplitError` с текстом, который можно
 * показать админу как есть — каждая проверка объясняет, что именно чинить.
 */
export function buildSplitParts(input: unknown, orderAmount: number): SplitPart[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new SplitError("Нужен список геймпассов");
  }
  if (input.length < 2) {
    throw new SplitError("Разбиение имеет смысл от двух геймпассов — для одного используй обычную привязку");
  }
  if (input.length > MAX_SPLIT_PARTS) {
    throw new SplitError(`Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ`);
  }

  const parts: SplitPart[] = [];
  /** Номинал, с которым этот пасс уже встречался: цена у пасса одна. */
  const amountById = new Map<string, number>();

  input.forEach((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const gamepassId = parseSplitGamepassId(item.gamepassId);
    if (!gamepassId) {
      throw new SplitError(`Часть ${index + 1}: не разобрали ID геймпасса`);
    }

    const amount = Math.trunc(Number(item.amount));
    if (!Number.isFinite(amount) || amount < MIN_SPLIT_PART_ROBUX) {
      throw new SplitError(`Часть ${index + 1}: номинал должен быть целым числом от ${MIN_SPLIT_PART_ROBUX} R$`);
    }
    if (needsSplit(amount)) {
      throw new SplitError(`Часть ${index + 1}: ${amount} R$ — больше ${MAX_PASS_NET} R$ на руки одним пассом не выкупаем`);
    }

    // Один пасс может закрыть несколько частей — но с ОДНИМ номиналом: цена у
    // пасса одна, и часть с другим номиналом не прошла бы прайс-гард.
    const known = amountById.get(gamepassId);
    if (known !== undefined && known !== amount) {
      throw new SplitError(
        `Геймпасс ${gamepassId} указан с разными номиналами (${known} и ${amount} R$) — у пасса одна цена`,
      );
    }
    amountById.set(gamepassId, amount);

    parts.push({
      gamepassId,
      amount,
      position: index,
      gamepassUrl: `https://www.roblox.com/game-pass/${gamepassId}`,
      expectedPrice: expectedGamepassPrice(amount),
    });
  });

  assertSplitCoversOrder(parts, orderAmount);
  return parts;
}

/**
 * Сумма частей обязана точно совпасть с номиналом заказа.
 *
 * Без допуска намеренно: допуск здесь означал бы, что покупатель систематически
 * получает на несколько робуксов меньше или больше оплаченного. Округление уже
 * заложено в цену каждого пасса (`expectedGamepassPrice`), а номиналы — целые.
 */
export function assertSplitCoversOrder(
  parts: readonly { amount: number }[],
  orderAmount: number,
): void {
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  if (total !== orderAmount) {
    const diff = total - orderAmount;
    throw new SplitError(
      `Сумма частей ${total} R$ ≠ номиналу заказа ${orderAmount} R$ ` +
      `(${diff > 0 ? "лишние" : "не хватает"} ${Math.abs(diff)} R$)`,
    );
  }
}

/**
 * Подбор разбивки под номинал заказа из того, что у покупателя выставлено.
 *
 * Живой случай: заказ на 2000, а пассы у покупателя — 1000, 2000, 802 и 499.
 * Собрать 2000 можно только двумя частями по 1000 на ОДНОМ пассе, и руками это
 * неочевидно. Задача — размен без остатка минимальным числом частей (пасс можно
 * брать сколько угодно раз), поэтому считается ДП, а не жадностью: жадность на
 * номиналах вроде 802/499 промахивается мимо точной суммы, а допуска здесь нет.
 *
 * Одинаковые номиналы раздаются по РАЗНЫМ пассам, пока разные есть: два пасса
 * по 1000 лучше, чем один и тот же дважды — меньше возни с донорами.
 *
 * Возвращает `null`, если точной суммы не собрать (или нужно больше
 * `maxParts` частей) — «почти сошлось» тут хуже, чем честное «не собрать».
 */
export function planSplitFor(
  orderAmount: number,
  candidates: readonly { gamepassId: string; amount: number }[],
  maxParts: number = MAX_SPLIT_PARTS,
): SplitPartInput[] | null {
  // Потолок от зависания на мусорном вводе: реальные номиналы — тысячи.
  if (!Number.isInteger(orderAmount) || orderAmount <= 0 || orderAmount > 200_000) return null;

  const idsByAmount = new Map<number, string[]>();
  for (const c of candidates) {
    const amount = Math.trunc(Number(c.amount));
    // Подбор предлагает только «рабочие» части: кратные 500 в пределах донора
    // (или весь номинал целиком). Огрызок на 70 или 430 робуксов сумму сойтись
    // заставит, а донора после выкупа оставит непригодным для следующей части.
    // Руками админ по-прежнему может ввести любой номинал — это проверяет
    // `buildSplitParts`, и там порог прежний.
    if (!Number.isFinite(amount) || !isAllowedPartAmount(amount, orderAmount)) continue;
    const bucket = idsByAmount.get(amount);
    if (bucket) bucket.push(String(c.gamepassId));
    else idsByAmount.set(amount, [String(c.gamepassId)]);
  }
  const amounts = [...idsByAmount.keys()];
  if (amounts.length === 0) return null;

  // best[v] — минимум частей, которыми набирается ровно v; from[v] — последняя.
  const best = new Array<number>(orderAmount + 1).fill(Infinity);
  const from = new Array<number>(orderAmount + 1).fill(0);
  best[0] = 0;
  for (let v = 1; v <= orderAmount; v++) {
    for (const a of amounts) {
      if (a > v) continue;
      const candidate = best[v - a] + 1;
      if (candidate < best[v]) { best[v] = candidate; from[v] = a; }
    }
  }

  // Разбиение имеет смысл от двух частей, поэтому одну часть отщепляем явно:
  // на заказе 2000 при пассе на 2000 иначе вышло бы «разбиение» из одной части.
  let firstAmount = 0;
  let bestTotal = Infinity;
  for (const a of amounts) {
    const rest = orderAmount - a;
    if (rest <= 0 || !Number.isFinite(best[rest])) continue;
    const total = best[rest] + 1;
    if (total < bestTotal) { bestTotal = total; firstAmount = a; }
  }
  if (!Number.isFinite(bestTotal) || bestTotal > maxParts) return null;

  const picked: number[] = [firstAmount];
  for (let rest = orderAmount - firstAmount; rest > 0; rest -= from[rest]) picked.push(from[rest]);

  // Крупные части первыми: их выкупать дороже, и срываться лучше на мелкой.
  picked.sort((a, b) => b - a);

  const cursor = new Map<number, number>();
  return picked.map((amount) => {
    const pool = idsByAmount.get(amount) ?? [];
    const index = cursor.get(amount) ?? 0;
    cursor.set(amount, index + 1);
    return { gamepassId: pool[index % pool.length], amount };
  });
}

/**
 * Номиналы, которыми заказ РЕАЛЬНО можно закрыть в составе разбивки.
 *
 * Нужен карточке заказа: «всё, что дешевле номинала» — плохой ответ на вопрос
 * «годится ли этот пасс». На заказе 1200 при пассах 1000/500/35 не собирается
 * ничего, и предлагать их значит звать оператора в окно, где он упрётся в
 * «точной суммы не собрать». Здесь тот же размен, что и в `planSplitFor`:
 * номинал годится, если ОСТАТОК после него набирается точно и всё вместе
 * укладывается в потолок частей.
 */
export function splitUsableAmounts(
  orderAmount: number,
  candidates: readonly { amount: number }[],
  maxParts: number = MAX_SPLIT_PARTS,
): Set<number> {
  const usable = new Set<number>();
  if (!Number.isInteger(orderAmount) || orderAmount <= 0 || orderAmount > 200_000) return usable;

  const amounts = [...new Set(
    candidates
      .map((c) => Math.trunc(Number(c.amount)))
      .filter((a) => Number.isFinite(a) && isAllowedPartAmount(a, orderAmount)),
  )];
  if (amounts.length === 0) return usable;

  const best = new Array<number>(orderAmount + 1).fill(Infinity);
  best[0] = 0;
  for (let v = 1; v <= orderAmount; v++) {
    for (const a of amounts) {
      if (a > v) continue;
      const next = best[v - a] + 1;
      if (next < best[v]) best[v] = next;
    }
  }

  for (const a of amounts) {
    const rest = orderAmount - a;
    // Разбиение имеет смысл от двух частей: пасс ровно под номинал — это не
    // «часть», а обычный выкуп, и он живёт в своей группе.
    if (rest <= 0) continue;
    if (Number.isFinite(best[rest]) && best[rest] + 1 <= maxParts) usable.add(a);
  }
  return usable;
}

export type StoredPart = {
  id: string;
  gamepassId: string;
  amount: number;
  position: number;
  chargedPrice: number | null;
  purchasedAt: Date | string | null;
};

/** Следующая невыкупленная часть — та, что покупается прямо сейчас. */
export function nextUnpurchasedPart<T extends StoredPart>(parts: readonly T[]): T | null {
  return [...parts].sort((a, b) => a.position - b.position).find((p) => !p.purchasedAt) ?? null;
}

export function splitIsComplete(parts: readonly StoredPart[]): boolean {
  return parts.length > 0 && parts.every((p) => p.purchasedAt);
}

/**
 * Сколько робуксов реально списано по всем купленным частям — база для
 * снимка себестоимости. У обычного заказа это одно списание, здесь — сумма.
 */
export function splitChargedTotal(parts: readonly Pick<StoredPart, "chargedPrice">[]): number {
  return parts.reduce((sum, p) => sum + (Number(p.chargedPrice) || 0), 0);
}

/**
 * Себестоимость заказа в робуксах. У набора это сумма списаний по частям, а не
 * цена одного пасса на весь номинал: три пасса по 1429 стоят 4287, один на 3000 — 4286.
 */
export function purchaseCost(orderAmount: number, parts: readonly Pick<StoredPart, "amount" | "chargedPrice">[]): number {
  return parts.length
    ? parts.reduce((sum, part) => sum + (Number(part.chargedPrice) || expectedGamepassPrice(part.amount)), 0)
    : expectedGamepassPrice(orderAmount);
}

/** Совпадает ли живая цена пасса с номиналом его части (тот же допуск). */
export function partPriceMatches(part: { amount: number }, livePrice: number): {
  ok: boolean;
  expected: number;
} {
  const expected = expectedGamepassPrice(part.amount);
  return { ok: Math.abs(livePrice - expected) <= PASS_PRICE_TOLERANCE, expected };
}

export function describeSplitProgress(parts: readonly StoredPart[]): string {
  const done = parts.filter((p) => p.purchasedAt).length;
  return `${done}/${parts.length}`;
}

/**
 * Правка заказа с разбивкой (25.11.2026). Номинал и пасс у такого заказа —
 * это части: поменять их правкой или привязкой одного пасса значит оставить
 * части от старого состава (сумма не сходится с заказом, а легаси-поле пасса
 * смотрит мимо них). Состав меняется только целиком — через разбивку.
 * `null` — правку можно принять.
 */
export function splitEditRefusal(
  parts: readonly Pick<StoredPart, "amount" | "purchasedAt">[],
  change: { amount?: boolean; gamepass?: boolean },
): string | null {
  if (parts.length === 0 || (!change.amount && !change.gamepass)) return null;
  const what = change.amount && change.gamepass ? "номинал и пасс" : change.amount ? "номинал" : "пасс";
  const shape = parts.map((p) => p.amount).join(" + ");
  if (parts.some((p) => p.purchasedAt))
    return `У заказа разбивка ${shape}, и часть уже выкуплена — ${what} так не поменять. Сначала «Снять разбиение».`;
  return `У заказа разбивка ${shape} — ${what} меняется через «🧩 Разбить выкуп» (пересобрать состав или снять разбиение).`;
}
