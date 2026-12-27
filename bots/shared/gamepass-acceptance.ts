/* ─────────────────────────────────────────────────────────────────────────────
   Приём геймпассов под заказ — ОДНО правило на все входы.

   Эталон — гейт коридора ВБ (`/api/wb-code/select-gamepass`), каким он стал к
   21.09.2026: для выкупа нужен только Pass ID. Пасс существует, выставлен на
   продажу и его цена совпадает с номиналом ЕГО части — значит принимаем, в
   закрытой он игре или нет. Робуксы уходят владельцу пасса, поэтому получателем
   становится владелец, а не набранный ник; расхождение не отказ, а пометка.

   До 24.09.2026 касса сайта и прямой заказ в ботах проверяли пассы каждый
   по-своему: сайт отказывал, если пасс «чужой», боты не знали набора из
   нескольких пассов вовсе, а гейт ВБ не сверял владельцев частей между собой.
   Теперь все они зовут `acceptGamepasses`, а различаются только тем, как
   достают сведения о пассе и что делать, когда Roblox молчит:

   • ВБ и боты — `onUnreachable: "accept"`: деньги уже у нас (или заказ ещё
     проверит админ перед выкупом), а прайс-гард выкупа всё равно сверит цену.
   • Касса сайта — `"reject"`: деньги ещё не списаны, и честнее попросить
     повторить через минуту, чем принять оплату под непроверенный пасс.

   Модуль чистый — ни базы, ни сети: сведения о пассе приходят функцией.
   ───────────────────────────────────────────────────────────────────────── */

import {
  MAX_PASS_NET,
  evenPairPrice,
  expectedGamepassPrice,
  isAllowedPartAmount,
  isPassPrice,
  maxPartsFor,
  needText,
  needsSplit,
  needsSplitMessage,
  netFromPrice,
  partAmountOf,
  passPricesFor,
  passesText,
} from "./gamepass-plan";

const NICK_RE = /^[A-Za-z0-9_]{3,20}$/;
const PASS_ID_RE = /^\d{1,20}$/;

/** Что нужно знать о пассе. `null` — Roblox не ответил. */
export type AcceptanceDetails = {
  price: number;
  isActive: boolean;
  creatorId?: number | string | null;
  creatorName?: string | null;
} | null;

interface AcceptancePart {
  gamepassId: string;
  /** Номинал части — робуксы, которые она приносит. */
  amount: number;
}

type AcceptanceErrorCode =
  /** Заказ больше 1500 на руки прислали одним пассом — нужен набор. */
  | "NEEDS_SPLIT"
  | "BAD_SPLIT"
  | "TOO_MANY_PARTS"
  | "NOT_FOR_SALE"
  | "WRONG_PRICE"
  | "MIXED_OWNERS"
  | "ROBLOX_UNAVAILABLE"
  | "NO_NICK";

export type AcceptanceResult =
  | {
      ok: true;
      /** Всегда хотя бы одна часть; одиночный пасс — одна часть на весь заказ. */
      parts: AcceptancePart[];
      /** Заказ закрывается НЕСКОЛЬКИМИ частями (пишутся в `WbOrderGamepass`). */
      split: boolean;
      /** Кому придут робуксы: владелец головного пасса, иначе названный ник. */
      recipient: string | null;
      /** Покупатель назвал другой ник — кого он назвал. */
      ownerSwitchedFrom: string | null;
      /** Пассы, о которых Roblox не ответил (принято без проверки). */
      unverified: string[];
      /** Сведения, которые удалось получить, — чтобы не спрашивать второй раз. */
      details: Map<string, Exclude<AcceptanceDetails, null>>;
    }
  | {
      ok: false;
      code: AcceptanceErrorCode;
      message: string;
      gamepassId?: string;
      expectedPrice?: number;
    };

const fail = (
  code: AcceptanceErrorCode,
  message: string,
  extra: { gamepassId?: string; expectedPrice?: number } = {},
): AcceptanceResult => ({ ok: false, code, message, ...extra });

/**
 * Привести вход к списку частей. Одна часть — это обычный одиночный заказ,
 * а не ошибка: до 24.09.2026 касса отвечала на неё 400 («частей минимум две»),
 * хотя план честно сказал «хватит одного пасса».
 *
 * Заказ больше 1500 на руки одним пассом не принимаем нигде (27.12.2026):
 * здесь этот отказ один на сайт, кассу и ботов.
 */
export function normalizeParts(
  gamepassId: string,
  rawParts: readonly { gamepassId: unknown; amount: unknown }[] | null | undefined,
  orderAmount: number,
): { ok: true; parts: AcceptancePart[] } | { ok: false; code: AcceptanceErrorCode; message: string } {
  if (!PASS_ID_RE.test(gamepassId)) {
    return { ok: false, code: "BAD_SPLIT", message: "Некорректный номер геймпасса" };
  }
  if (!rawParts || rawParts.length <= 1) {
    const only = rawParts?.[0];
    if (only && (String(only.gamepassId) !== gamepassId || Number(only.amount) !== orderAmount)) {
      return { ok: false, code: "BAD_SPLIT", message: "Единственная часть должна закрывать весь заказ выбранным геймпассом" };
    }
    if (needsSplit(orderAmount)) {
      return { ok: false, code: "NEEDS_SPLIT", message: needsSplitMessage(orderAmount) };
    }
    return { ok: true, parts: [{ gamepassId, amount: orderAmount }] };
  }
  if (rawParts.length > maxPartsFor(orderAmount)) {
    return { ok: false, code: "TOO_MANY_PARTS", message: `Заказ можно закрыть максимум ${maxPartsFor(orderAmount)} геймпассами` };
  }

  const parts: AcceptancePart[] = [];
  const amountById = new Map<string, number>();
  for (const [index, raw] of rawParts.entries()) {
    const id = String(raw.gamepassId ?? "").trim();
    const amount = Number(raw.amount);
    if (!PASS_ID_RE.test(id)) {
      return { ok: false, code: "BAD_SPLIT", message: `Часть ${index + 1}: некорректный номер геймпасса` };
    }
    if (!isAllowedPartAmount(amount, orderAmount)) {
      return needsSplit(amount)
        ? { ok: false, code: "NEEDS_SPLIT", message: needsSplitMessage(orderAmount) }
        : { ok: false, code: "BAD_SPLIT", message: `Часть на ${amount} R$ не годится для заказа на ${orderAmount} R$` };
    }
    // Один пасс может закрыть несколько частей (их выкупают разные доноры), но
    // с ОДНИМ номиналом: цена у пасса одна.
    const known = amountById.get(id);
    if (known !== undefined && known !== amount) {
      return { ok: false, code: "BAD_SPLIT", message: `Геймпасс ${id} указан с разными номиналами — у пасса одна цена` };
    }
    amountById.set(id, amount);
    parts.push({ gamepassId: id, amount });
  }
  if (parts[0].gamepassId !== gamepassId) {
    return { ok: false, code: "BAD_SPLIT", message: "Первая часть должна совпадать с выбранным геймпассом" };
  }
  // Инвариант без допуска: сумма частей — ровно сумма заказа, иначе покупатель
  // получит не то количество робуксов, за которое заплатил.
  const sum = parts.reduce((acc, part) => acc + part.amount, 0);
  if (sum !== orderAmount) {
    return { ok: false, code: "BAD_SPLIT", message: `Сумма частей ${sum} R$ ≠ сумме заказа ${orderAmount} R$` };
  }
  return { ok: true, parts };
}

/**
 * Пассы, которые оператор вписал сам, — по порядку выкупа. Один пасс закрывает
 * весь заказ, его цену сверяет вызывающий. У набора номинал каждой части — из
 * её цены; один номер дважды — две части с разных наших аккаунтов.
 *
 * Отказ здесь «создать принудительно» не обходит: пасс больше 1500 на руки и
 * набор, который не сходится с заказом, не годятся никому.
 */
export function partsByPrice(
  orderAmount: number,
  passes: readonly { gamepassId: string; price: number }[],
): ReturnType<typeof normalizeParts> {
  const head = passes[0]?.gamepassId ?? "";
  if (passes.length < 2) return normalizeParts(head, null, orderAmount);
  const parts = passes.map((pass) => ({ gamepassId: pass.gamepassId, amount: partAmountOf(pass.price, orderAmount), price: pass.price }));
  const misfit = parts.find((part) => part.amount === null);
  if (misfit) {
    return {
      ok: false,
      code: "BAD_SPLIT",
      message: `Геймпасс ${misfit.gamepassId} за ${misfit.price} R$ в набор не годится. ${needText(passPricesFor(orderAmount))}.`,
    };
  }
  return normalizeParts(head, parts, orderAmount);
}

/**
 * Проверить набор пассов под заказ.
 *
 * Порядок проверок — от дешёвой к дорогой: форма набора, затем Roblox (один
 * запрос на уникальный пасс), затем владельцы и получатель.
 */
export async function acceptGamepasses(input: {
  orderAmount: number;
  gamepassId: string;
  parts?: readonly { gamepassId: unknown; amount: unknown }[] | null;
  /** Ник, который назвал покупатель (может быть пустым при вводе Pass ID). */
  claimedNick?: string | null;
  getDetails: (gamepassId: string) => Promise<AcceptanceDetails>;
  /** Имя владельца по его id — для источников, которые отдают только id. */
  resolveCreatorName?: (creatorId: string) => Promise<string | null>;
  onUnreachable: "accept" | "reject";
}): Promise<AcceptanceResult> {
  const shape = normalizeParts(input.gamepassId, input.parts, input.orderAmount);
  if (!shape.ok) return fail(shape.code, shape.message);
  const { parts } = shape;

  const details = new Map<string, Exclude<AcceptanceDetails, null>>();
  const unverified: string[] = [];
  for (const id of new Set(parts.map((part) => part.gamepassId))) {
    const info = await input.getDetails(id).catch(() => null);
    if (info) details.set(id, info);
    else unverified.push(id);
  }
  if (unverified.length > 0 && input.onUnreachable === "reject") {
    return fail(
      "ROBLOX_UNAVAILABLE",
      "Roblox сейчас не ответил про геймпасс. Подождите минуту и нажмите ещё раз — заказ не создан, деньги не списаны.",
      { gamepassId: unverified[0] },
    );
  }

  for (const part of parts) {
    const info = details.get(part.gamepassId);
    if (!info) continue;
    if (info.isActive === false) {
      return fail("NOT_FOR_SALE", `Геймпасс ${part.gamepassId} не выставлен на продажу — включите Item for sale`, {
        gamepassId: part.gamepassId,
      });
    }
    // Номинал неизвестен (код ВБ без номинала) — цену сверить не с чем, как и раньше.
    if (part.amount <= 0) continue;
    const want = expectedGamepassPrice(part.amount);
    if (!isPassPrice(Number(info.price ?? 0), part.amount)) {
      return fail(
        "WRONG_PRICE",
        `Цена геймпасса ${part.gamepassId} должна быть ${want} R$, а стоит ${Number(info.price ?? 0)} R$. ` +
          "Поставьте ровно столько и нажмите Save Changes. " +
          "Если цену ставил правильно — выключите Managed pricing на странице пасса.",
        { gamepassId: part.gamepassId, expectedPrice: want },
      );
    }
  }

  // Робуксы уходят владельцу КАЖДОГО пасса. Набор из пассов разных аккаунтов
  // раздал бы оплаченное разным людям — такой набор не принимаем.
  const owners = new Set(
    [...details.values()]
      .map((info) => String(info.creatorId ?? "").trim())
      .filter((id) => id && id !== "0"),
  );
  if (owners.size > 1) {
    return fail("MIXED_OWNERS", "Все геймпассы набора должны принадлежать одному аккаунту Roblox — робуксы придут владельцу каждого пасса.");
  }

  const claimed = (input.claimedNick ?? "").trim().replace(/^@/, "");
  const head = details.get(parts[0].gamepassId);
  let owner = (head?.creatorName ?? "").trim();
  if (!owner && head?.creatorId && input.resolveCreatorName) {
    owner = ((await input.resolveCreatorName(String(head.creatorId)).catch(() => null)) ?? "").trim();
  }
  const recipient = NICK_RE.test(owner) ? owner : NICK_RE.test(claimed) ? claimed : null;
  const ownerSwitchedFrom =
    NICK_RE.test(owner) && NICK_RE.test(claimed) && owner.toLowerCase() !== claimed.toLowerCase() ? claimed : null;

  return { ok: true, parts, split: parts.length > 1, recipient, ownerSwitchedFrom, unverified, details };
}

/** Строка в заметку заказа: покупатель назвал один ник, пасс — другого аккаунта. */
export function ownerSwitchNote(opts: { from: string; to: string; gamepassId: string; now?: Date }): string {
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  return `[ПАСС ДРУГОГО НИКА ${day}] назван ${opts.from}, пасс ${opts.gamepassId} принадлежит ${opts.to} — робуксы владельцу пасса`;
}

/**
 * Набор частей, сохранённый в прямой заявке (`DirectIntent.parts`, JSON).
 * Возвращает строки для `WbOrderGamepass` или `null`, если набора нет или он
 * не сходится с суммой: одиночный заказ идёт по старому пути через `gamepassUrl`.
 */
export function intentPartsRows(
  raw: unknown,
  orderAmount: number,
  orderId: string,
): Array<{ orderId: string; gamepassId: string; gamepassUrl: string; amount: number; position: number }> | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const head = raw[0] as { gamepassId?: unknown } | undefined;
  const shape = normalizeParts(String(head?.gamepassId ?? ""), raw as { gamepassId: unknown; amount: unknown }[], orderAmount);
  if (!shape.ok || shape.parts.length < 2) return null;
  return shape.parts.map((part, position) => ({
    orderId,
    gamepassId: part.gamepassId,
    gamepassUrl: `https://www.roblox.com/game-pass/${part.gamepassId}`,
    amount: part.amount,
    position,
  }));
}

/* ─────────────────────────────────────────────────────────────────────────────
   Один пасс на заказ больше 1500 — не отказ, а «сделайте так» (27.12.2026).

   До этого бот сам просил пасс за 2858 R$ и принимал его, хотя по ключу тот же
   заказ создавался набором. Текст один на TG, ВК и чат WB: что не так с этим
   пассом, какую цену ему поставить и какой ещё создать. Номера и ссылки можно
   присылать по одному — бот помнит уже присланные (`OwnedPass.sent`).
   ───────────────────────────────────────────────────────────────────────── */

const OUT_OF = ["", "", "двух", "трёх", "четырёх"];

export function splitStepsText(opts: {
  orderAmount: number;
  /** Цена присланного пасса; неизвестна — без первой строки. */
  price?: number | null;
  html?: boolean;
}): string {
  const b = (s: string) => (opts.html === false ? s : `<b>${s}</b>`);
  const nf = (n: number) => n.toLocaleString("ru-RU");
  const { orderAmount } = opts;
  const prices = passPricesFor(orderAmount);
  const rest = prices.slice(1);
  const even = evenPairPrice(orderAmount);
  const lines: string[] = [];

  const price = opts.price == null ? null : Math.round(opts.price);
  if (price != null) {
    const net = netFromPrice(price);
    lines.push(
      net > MAX_PASS_NET
        ? `🧩 Геймпасс за ${b(`${price} R$`)} слишком крупный: с одного мы выкупаем не больше ${nf(MAX_PASS_NET)} R$ на руки.`
        : `🧩 С геймпасса за ${b(`${price} R$`)} на руки придёт ${nf(net)} R$ — 30 % забирает Roblox.`,
      "",
    );
  }
  lines.push(
    `Заказ на ${nf(orderAmount)} R$ соберём из ${OUT_OF[prices.length] ?? prices.length} геймпассов — придёт ровно столько:`,
    price == null
      ? `1. создайте геймпасс за ${b(`${prices[0]} R$`)};`
      : `1. этому поставьте цену ${b(`${prices[0]} R$`)}: Sales → цена → Save Changes;`,
    rest.length === 1
      ? `2. создайте ещё один — за ${b(`${rest[0]} R$`)}.`
      : `2. создайте ещё ${passesText(rest, b)}.`,
    "",
    `${even ? `Подойдут и два по ${even} R$. ` : ""}Готово — пришлите ссылки или номера, можно по одному.`,
  );
  return lines.join("\n");
}

/* ─────────────────────────────────────────────────────────────────────────────
   Несовпадение цены — один текст на оба бота.

   До 18.10.2026 TG и VK в этой ветке первой причиной называли Managed pricing,
   причём именно тогда, когда product-info сказал, что он ВЫКЛЮЧЕН (а VK не
   спрашивал вовсе). Владелец: «чаще всего цена реально не та, которая нужна,
   а потом уже рег. цена». Поэтому порядок причин — по частоте: не та цена →
   не нажат Save Changes → Managed pricing. Managed-ветка остаётся только там,
   где он ПОДТВЕРЖДЁН цифрами product-info: это факт, а не догадка.
   ───────────────────────────────────────────────────────────────────────── */
export function priceMismatchMessage(opts: {
  /** Нужная цена: для набора — цена ЭТОЙ части, а не всего заказа. */
  expected: number;
  /** Что стоит сейчас. */
  actual: number;
  /** Managed pricing подтверждён product-info (не «скорее всего»). */
  managed?: boolean | null;
  /** `userBasePriceInRobux` — цена, которую покупатель поставил сам. */
  basePrice?: number | null;
  /** Цена относится к одной части набора. */
  part?: boolean;
}): string {
  const expected = Math.round(opts.expected);
  const actual = Math.round(opts.actual);
  const fixPath =
    `Passes → ваш пасс → ☰ → Sales → выключите <b>Managed pricing</b> → ` +
    `цена <b>${expected} R$</b> → <b>Save Changes</b>`;

  if (opts.managed) {
    const base = opts.basePrice == null ? null : Math.round(opts.basePrice);
    return (
      `⚠️ <b>Managed pricing включён</b> — Roblox сам меняет цену геймпасса.\n\n` +
      `Цена Roblox: <b>${actual} R$</b>\n` +
      (base == null ? "" : `Ваша цена:   <b>${base} R$</b>\n`) +
      `Нужна:       <b>${expected} R$</b>\n\n` +
      `Пока Managed pricing включён, выкупить геймпасс <b>невозможно</b>.\n\n` +
      `Исправьте: ${fixPath}. Потом пришлите ссылку снова.`
    );
  }

  const partNote = opts.part ? " — это цена <b>одной части</b> набора, не всего заказа" : "";
  return (
    `⚠️ Цена геймпасса не совпадает.\n\n` +
    `Установлено: <b>${actual} R$</b>\n` +
    `Нужно:       <b>${expected} R$</b>${partNote}\n\n` +
    `Проверьте по порядку:\n` +
    `1️⃣ Цена указана не та — поставьте ровно <b>${expected} R$</b>\n` +
    `2️⃣ После смены цены нажал <b>Save Changes</b>? Без этого цена не меняется\n` +
    `3️⃣ Ставил ровно ${expected} R$, а стоит другое — значит включён <b>Managed pricing</b>: ${fixPath}\n\n` +
    `Потом пришлите ссылку снова.`
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   Одни слова про продажу пасса — боты, чат WB, карточки админам (волна 2,
   «те же слова», 14.12.2026). Инструкция на сайте и ИИ поддержки говорят
   «Sales → Item for sale»; боты до 14.12 писали устаревшее «галочку On Sale».
   ───────────────────────────────────────────────────────────────────────── */

/** Как включить продажу — шагами инструкции на сайте (`guide-steps.tsx`, шаг Sales). */
export const SALE_TOGGLE_STEPS = "нажмите на пасс → «Sales» → включите «Item for sale» → цена → «Save Changes»";

/**
 * Почему Roblox не подтвердил продажу — для ленты заказа и карточек админам.
 * Закрытая игра — не отказ (11.12.2026): она лишь объясняет, почему Roblox
 * молчит; «выкупить нельзя» не пишем нигде.
 */
export function passNotSoldDetail(d: { isNotInCatalog?: boolean; isGamePrivate?: boolean }): string {
  if (d.isNotInCatalog) return "нет в каталоге";
  if (d.isGamePrivate) return "Roblox не подтвердил продажу (игра закрыта)";
  return "не в продаже";
}

/* ─────────────────────────────────────────────────────────────────────────────
   ✅ Чек-лист проверки пасса (15.11.2026, владелец: «человек видит, что именно
   не так, а не "пасс не подходит"»). Те же проверки, что уже делаются, одним
   списком над подсказкой «что поправить». Пункт без данных не показываем.
   ───────────────────────────────────────────────────────────────────────── */
export function passChecklist(opts: {
  forSale: boolean;
  price: number | null | undefined;
  /** Нужная цена; у заказа больше 1500 годится любая цена части — тогда список. */
  expected: number | readonly number[];
  /** Региональные цены: true — включены (подтвердил product-info), false — выключены, null — не знаем. */
  managed?: boolean | null;
  owner?: string | null;
  html?: boolean;
}): string {
  const b = (s: string) => (opts.html === false ? s : `<b>${s}</b>`);
  const esc = (s: string) => (opts.html === false ? s : s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  const wanted = (Array.isArray(opts.expected) ? opts.expected : [opts.expected as number]).map((p: number) => Math.round(p));
  const need = wanted.map((p: number) => b(`${p} R$`)).join(" или ");
  const lines = [`🔎 ${b("Проверил ваш геймпасс")}`];
  lines.push(opts.forSale ? "✅ В продаже" : "❌ Не в продаже — включите «Item for sale»");
  if (typeof opts.price === "number" && opts.price > 0) {
    const price = Math.round(opts.price);
    lines.push(wanted.some((p: number) => Math.abs(price - p) <= 2) ? `✅ Цена ${price} R$` : `❌ Цена ${price} R$ — нужно ${need}`);
  } else {
    lines.push(`○ Цена — нужно ${need}`);
  }
  if (opts.managed === true) lines.push("❌ Региональные цены включены — их нужно выключить");
  if (opts.managed === false) lines.push("✅ Региональные цены выключены");
  if (opts.owner) lines.push(`✅ Пасс на аккаунте ${opts.html === false ? opts.owner : `<code>${esc(opts.owner)}</code>`}`);
  return lines.join("\n");
}
