/* ─────────────────────────────────────────────────────────────────────────────
   🧾 «У клиента сейчас» — шесть фактов о покупателе одним блоком (13.12.2026,
   холст «Ревью ботов», страница 3).

   Ник, аккаунт, игра, пасс, ключ, связь — то, по чему админ решает, что делать
   с заказом. Раньше это собирали по пяти местам: заказ, лента событий, ключ,
   исходы ключа, контакты. Теперь — одна точка, и все читают отсюда:
   карточка TWA, досье сайта, строка 🧾 в уведах, контекст ИИ поддержки,
   строка «у клиента» в списке заказов.

   Снимок считается при чтении из того, что уже лежит в базе. Отдельной таблицы
   «снимков» нет — это было бы шестое место для ника. В Roblox ради снимка не
   ходим: берём последнюю проверку и её время.

   Цвет — состояние: ok (есть и годится) · warn (есть, но мешает) · ours
   (сделали мы) · none (нет / не знаем). Сам ключ сюда не попадает никогда —
   только права «N/2» и где прислан.

   25.12.2026 — способ ключа рядом с правами: «ключ 2/2 по ссылке» / «вручную»
   (`key-origin.ts`) и с какой попытки он сработал.

   14.12.2026 — карточка с кольцами (холст, страница 3, «да» владельца 13.12):
   у строки есть долька кольца пути (`step`) — точка строки того же цвета, что
   её долька; короткий вид (`brief`) — одна строка с красным там, где мешает;
   `focus` — строка списка заказов (без ника, причина первой); `history` —
   история ключа: попытки и проверки ника.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "./notify";
import { expectedGamepassPrice, needsSplit, passPricesFor } from "./gamepass-plan";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";
import { keyResultLabel } from "./order-key-view";
import { keyOriginWords, storedKeyOrigin } from "./key-origin";
import { ORDER_AUDIT_TYPE } from "./order-audit";
import { exactCode, exactName } from "./search-keys";

export type SnapshotTone = "ok" | "warn" | "ours" | "none";
export type SnapshotKey = "nick" | "account" | "game" | "pass" | "key" | "contact";
/** Долька кольца пути: Код · Ник · Пасс · Выкуп · Робуксы (`src/lib/buyer-journey.ts`). */
export type SnapshotStep = "code" | "nick" | "pass" | "buyout" | "robux";

/** Кусок короткой строки; `warn` — то, что мешает (красным). */
export interface SnapshotBit { text: string; warn?: boolean }

export interface SnapshotRow {
  key: SnapshotKey;
  /** «Ник», «Аккаунт»… */
  label: string;
  /** Главное значение; `null` — данных нет. */
  value: string | null;
  /** Серая подпись: как факт появился и когда. */
  note: string | null;
  /** Короткий статус справа. */
  chip: string;
  tone: SnapshotTone;
  /** Долька кольца, к которой относится строка; `null` — не шаг пути (связь). */
  step: SnapshotStep | null;
  /** Короткий вид — одна строка из кусков « · ». */
  brief: SnapshotBit[];
  /** Показывать в коротком виде: «Аккаунт» там слит с ником и игрой, пустое не показываем. */
  inBrief: boolean;
}

export interface SnapshotHistoryItem {
  /** ISO — снимок уходит в JSON. */
  at: string;
  text: string;
  warn: boolean;
}

export interface BuyerSnapshot {
  rows: SnapshotRow[];
  /** Одна строка ≤ 90 знаков: ник → игра → пасс → ключ → связь. Без HTML. */
  line: string;
  /** В строке есть причина проблемы (оранжевая подложка). */
  problem: boolean;
  /** Строка списка заказов ≤ 72 знаков: без ника (он рядом крупно), причина проблемы — первой. */
  focus: string;
  /** История ключа: попытки и проверки ника, свежие первыми (до 5). Без попыток ключа — пусто. */
  history: SnapshotHistoryItem[];
}

export interface SnapshotNickEvent {
  nick: string;
  via: string | null;
  robloxKnows?: boolean | null;
  passesFound?: number | null;
  gamesVisibility?: string | null;
  at: Date;
}
export interface SnapshotPassEvent { gamepassId: string; via: string | null; price?: number | null; creatorName?: string | null; at: Date }
export interface SnapshotCreatedPass { gamepassId: string; price: number | null; universeId: string | null; via: string | null; at: Date }
export interface SnapshotKeyRow {
  robloxUsername: string;
  state: string | null;
  lastResult: string | null;
  scopes: string[];
  introspectedAt: Date | null;
  /** По ссылке или вручную (`key-origin.ts`); нет — не знаем. */
  origin?: string | null;
  createdPasses: number;
  createdAt: Date;
}
export interface SnapshotKeyOutcome { via: string; result: string; createdAt: Date }

export interface BuyerSnapshotInput {
  order: {
    wbCode: string;
    amount: number;
    status: string;
    robloxUsername: string | null;
    probableNick: string | null;
    gamepassId: string | null;
    buyoutErrorCode: string | null;
    heldAt: Date | null;
    heldReason: string | null;
    completedAt: Date | null;
  };
  parts: { gamepassId: string; amount: number; purchasedAt: Date | null }[];
  /** Свежие первыми — так и во всех списках ниже. */
  nickEvents: SnapshotNickEvent[];
  passEvents: SnapshotPassEvent[];
  created: SnapshotCreatedPass[];
  key: SnapshotKeyRow | null;
  keyOutcomes: SnapshotKeyOutcome[];
  account: { robloxUserId: string | null; accountCreatedAt: Date | null } | null;
  /** Игра, которую создали мы ключом (`RobloxCreatedUniverse`); `undefined` — не смотрели. */
  createdUniverse?: { universeId: string; createdAt: Date } | null;
  contact: {
    tg: boolean;
    vk: boolean;
    /** Вторые аккаунты TG/ВК, привязанные к заказу (`OrderContact`). */
    extraContacts: number;
    /** Подписка на канал по последней проверке; `null` — не проверяли. */
    channelSubscribed: boolean | null;
    /** Заказ DBS — с покупателем можно говорить в чате WB. */
    wbChat: boolean;
  };
  now: Date;
}

/* ── Словари «как получено» (значения — как их пишет прод) ─────────────── */

const NICK_VIA: Record<string, string> = {
  "site-search": "ввёл на странице кода",
  "nick-search": "ввёл в боте",
  "gp-validation": "по владельцу присланного пасса",
  "site-gp-link": "по ссылке на пасс с сайта",
};

const PASS_VIA: Record<string, string> = {
  "site-one-tap": "нашли по нику",
  link: "прислал ссылкой",
  "site-manual-link": "прислал ссылкой на сайте",
  "wb-chat": "из чата WB",
  "pa-support": "из поддержки",
  "site-api-key": "создали мы ключом",
  "bot-api-key": "создали мы ключом",
  "admin-key": "создал админ ключом клиента",
};

/** То же коротко — для одной строки. */
const PASS_VIA_SHORT: Record<string, string> = {
  "site-one-tap": "по нику",
  link: "ссылкой",
  "site-manual-link": "ссылкой",
  "wb-chat": "из чата WB",
  "pa-support": "из поддержки",
  "site-api-key": "ключом",
  "bot-api-key": "ключом",
  "admin-key": "ключом, админ",
};

const KEY_VIA: Record<string, string> = { "tg-bot": "в Telegram", "vk-bot": "в ВК", site: "на сайте", admin: "админу" };
const KEY_VIA_SHORT: Record<string, string> = { "tg-bot": "TG", "vk-bot": "ВК", site: "сайт", admin: "админ" };

const BUYOUT_ERROR: Record<string, string> = {
  REGIONAL_PRICE: "региональная цена",
  ROBLOX_PLUS_FLOW: "поток Roblox+",
  LEGACY_PURCHASE_FLOW: "старый поток покупки",
};

const VIS_WORDS: Record<string, string> = { ok: "игры видны", hidden: "игры скрыты", none: "игр нет" };

const LINE_MAX = 90;
const FOCUS_MAX = 72;
const HISTORY_MAX = 5;
const MSK_OFFSET_MS = 3 * 3_600_000;

/** «13.12 19:02» по Москве. */
export function mskStamp(at: Date): string {
  const d = new Date(at.getTime() + MSK_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** «2 года», «5 мес», «12 дн» — возраст аккаунта. */
export function accountAge(created: Date, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - created.getTime()) / 86_400_000));
  if (days >= 365) {
    const years = Math.floor(days / 365);
    const mod10 = years % 10;
    const mod100 = years % 100;
    const word = mod10 === 1 && mod100 !== 11 ? "год" : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "года" : "лет";
    return `${years} ${word}`;
  }
  if (days >= 31) return `${Math.floor(days / 30)} мес`;
  return `${days} дн`;
}

/** «1 попытка», «2 попытки», «5 попыток». */
export function attemptsWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  const word = m10 === 1 && m100 !== 11 ? "попытка" : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "попытки" : "попыток";
  return `${n} ${word}`;
}

/**
 * С какой попытки ключ сработал: сколько отказов подряд было перед последним
 * успехом. `null` — успеха ещё не было. `outcomes` — свежие первыми.
 */
export function winningAttempt(outcomes: ReadonlyArray<Pick<SnapshotKeyOutcome, "result">>): number | null {
  const won = outcomes.findIndex((o) => o.result === "ok");
  if (won < 0) return null;
  const before = outcomes.slice(won + 1);
  const previousWin = before.findIndex((o) => o.result === "ok");
  return 1 + (previousWin < 0 ? before.length : previousWin);
}

/** Причина отказа ключа без пояснения в скобках — для строки и подписи. */
const shortLabel = (result: string) => keyResultLabel(result).replace(/\s*\([^)]*\)\s*$/, "");
// ru-RU отдаёт разряды неразрывным пробелом — в уведах и строках нужен обычный.
const fmt = (n: number) => n.toLocaleString("ru-RU").replace(/\u00a0/g, " ");
const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
const bits = (...list: Array<SnapshotBit | string | null | undefined | false>): SnapshotBit[] =>
  list.filter(Boolean).map((b) => (typeof b === "string" ? { text: b } : b as SnapshotBit));

/* ── Сборка ──────────────────────────────────────────────────────────────── */

export function buildBuyerSnapshot(input: BuyerSnapshotInput): BuyerSnapshot {
  const { order, now } = input;
  const nick = order.robloxUsername?.trim() || order.probableNick?.trim() || null;
  const nickIsGuess = !order.robloxUsername?.trim() && Boolean(order.probableNick?.trim());
  const nickEvent = input.nickEvents.find((e) => same(e.nick, nick)) ?? input.nickEvents[0] ?? null;
  const lastCheck = input.nickEvents[0] ?? null;
  const created = input.created;
  const createdByUs = created.length > 0;
  const passEvent = input.passEvents.find((e) => e.gamepassId === order.gamepassId) ?? input.passEvents[0] ?? null;
  const key = input.key;
  const keyRights = key ? [GAMEPASS_WRITE, UNIVERSE_WRITE].filter((s) => key.scopes.includes(s)).length : 0;
  const keyMissing = key ? [GAMEPASS_WRITE, UNIVERSE_WRITE].filter((s) => !key.scopes.includes(s)) : [];
  const keyKnowsRights = Boolean(key && (key.scopes.length > 0 || key.introspectedAt));
  const keyDead = Boolean(key && (key.state === "dead" || key.lastResult?.startsWith("stale:")));
  // Ключ отложен (`parked-key.ts`): годный, но упёрся в право или игру — чего ждёт.
  const keyParkedWhy = key && !keyDead && key.state === "parked" && key.lastResult?.startsWith("parked:")
    ? shortLabel(key.lastResult.slice("parked:".length))
    : null;
  const lastRefusal = input.keyOutcomes.find((o) => o.result !== "ok") ?? null;
  const lastOutcome = input.keyOutcomes[0] ?? null;
  const attempts = input.keyOutcomes.length;
  const ourUniverse = input.createdUniverse ?? null;
  // Способ: по нашей ссылке или вручную. Не знаем (ключ старше ссылки) — молчим.
  const keyHow = key ? keyOriginWords(storedKeyOrigin(key)) : null;
  const wonAt = winningAttempt(input.keyOutcomes);

  // ✓ после ника — его подтвердил Roblox: владелец ключа или присланного пасса.
  const confirmedBy = !nick
    ? null
    : key && same(key.robloxUsername, nick)
      ? "совпал с владельцем ключа"
      : passEvent?.creatorName && same(passEvent.creatorName, nick)
        ? "совпал с владельцем пасса"
        : createdByUs
          ? "пасс создан на этом аккаунте"
          : null;
  const keyOtherAccount = Boolean(nick && key && !same(key.robloxUsername, nick));
  const vis = lastCheck?.gamesVisibility ?? null;
  const notFound = lastCheck?.robloxKnows === false;
  const age = input.account?.accountCreatedAt ? accountAge(input.account.accountCreatedAt, now) : null;

  /* 1. Ник */
  const nickRow: SnapshotRow = {
    key: "nick",
    label: "Ник",
    value: nick,
    note: [
      nickEvent ? NICK_VIA[nickEvent.via ?? ""] ?? nickEvent.via : order.robloxUsername ? null : nick ? "вероятный — из заметки или чата" : null,
      confirmedBy,
      keyOtherAccount && key ? `ключ от ${key.robloxUsername}` : null,
    ].filter(Boolean).join(" · ") || null,
    chip: !nick ? "нет" : keyOtherAccount ? "ключ с другого" : confirmedBy ? "подтверждён" : "со слов клиента",
    tone: !nick ? "none" : keyOtherAccount ? "warn" : confirmedBy ? "ok" : "none",
    step: "nick",
    brief: nick
      ? bits(
        nick,
        age ? `аккаунт ${age}` : null,
        keyOtherAccount && key ? { text: `ключ от ${key.robloxUsername}`, warn: true }
          : notFound ? { text: "Roblox не знает ник", warn: true }
            : confirmedBy ? "подтверждён" : nickIsGuess ? "вероятный" : "со слов клиента",
      )
      : bits("ника нет"),
    inBrief: true,
  };

  /* 2. Аккаунт — в коротком виде слит с ником (возраст) и игрой (видимость). */
  const accountValue = [
    input.account?.robloxUserId ? `id ${input.account.robloxUserId}` : null,
    age ? `создан ${age} назад` : null,
  ].filter(Boolean).join(" · ") || null;
  const accountRow: SnapshotRow = {
    key: "account",
    label: "Аккаунт",
    value: accountValue,
    note: lastCheck
      ? [
        `проверка ника ${mskStamp(lastCheck.at)}`,
        typeof lastCheck.passesFound === "number" ? `пассов на продажу: ${lastCheck.passesFound}` : null,
      ].filter(Boolean).join(" · ")
      : null,
    chip: notFound ? "ник не найден" : vis === "hidden" ? "игры скрыты" : vis === "none" ? "игр нет" : vis === "ok" ? "игры видны" : "не проверяли",
    tone: notFound ? "warn" : vis === "ok" ? "ok" : "none",
    step: "nick",
    brief: bits(accountValue),
    inBrief: false,
  };

  /* 3. Игра */
  const universe = ourUniverse?.universeId ?? created.find((c) => c.universeId)?.universeId ?? null;
  const ownGame = !createdByUs && Boolean(order.gamepassId || input.parts.length);
  const keyCanCreate = Boolean(key && !keyDead && key.scopes.includes(UNIVERSE_WRITE));
  const gameRow: SnapshotRow = {
    key: "game",
    label: "Игра",
    value: ourUniverse
      ? `universe ${ourUniverse.universeId}`
      : createdByUs ? (universe ? `universe ${universe}` : "игра аккаунта") : ownGame ? "своя игра клиента" : null,
    note: ourUniverse
      ? `создали мы ключом · ${mskStamp(ourUniverse.createdAt)}`
      : createdByUs
        ? `пасс создали мы ключом · ${mskStamp(created[created.length - 1].at)}`
        : ownGame ? "пасс из неё принят" : vis === "hidden" ? "игры аккаунта скрыты от поиска" : vis === "none" ? "игр у аккаунта нет" : null,
    chip: ourUniverse ? "создана нами" : createdByUs ? "пасс наш" : ownGame ? "своя" : vis === "hidden" ? "скрыта" : vis === "none" ? "нет" : "не знаем",
    tone: ourUniverse || createdByUs ? "ours" : ownGame ? "ok" : "none",
    step: "pass",
    brief: ourUniverse
      ? bits("создали ключом", mskStamp(ourUniverse.createdAt))
      : createdByUs
        // Игры нет в `RobloxCreatedUniverse` (или она старше 12.12) — чья она, не утверждаем.
        ? bits(universe ? `universe ${universe}` : "игра аккаунта", "пасс в ней создали мы")
        : ownGame
          ? bits("своя")
          : vis === "none"
            ? bits("нет ни одной", keyCanCreate ? "создадим ключом" : "создадим по ключу")
            : vis === "hidden"
              ? bits("скрыты от поиска", "не помеха")
              : vis === "ok" ? bits("есть") : bits("не проверяли"),
    inBrief: Boolean(ourUniverse || createdByUs || ownGame || vis),
  };

  /* 4. Пасс */
  const partsCount = input.parts.length;
  const bought = order.status === "COMPLETED";
  const passProblem = !bought && (Boolean(order.buyoutErrorCode) || order.status === "ERROR");
  const passPrice = created.find((c) => c.gamepassId === order.gamepassId)?.price ?? passEvent?.price ?? null;
  const passViaKey = createdByUs ? created[0].via ?? "" : passEvent?.via ?? "";
  const passVia = createdByUs
    ? PASS_VIA[passViaKey] ?? "создали мы ключом"
    : passEvent ? PASS_VIA[passViaKey] ?? passEvent.via : null;
  const passViaShort = createdByUs ? PASS_VIA_SHORT[passViaKey] ?? "ключом" : passEvent ? PASS_VIA_SHORT[passViaKey] ?? null : null;
  const passValue = partsCount > 1
    ? `${partsCount} пасса: ${input.parts.map((p) => fmt(expectedGamepassPrice(p.amount))).join(" + ")} R$`
    : order.gamepassId
      ? `${order.gamepassId}${passPrice ? ` · ${fmt(passPrice)} R$` : ""} → ${fmt(order.amount)} R$`
      : null;
  const problemWords = passProblem
    ? (order.buyoutErrorCode ? BUYOUT_ERROR[order.buyoutErrorCode] ?? order.buyoutErrorCode : "ошибка выкупа")
    : null;
  const passRow: SnapshotRow = {
    key: "pass",
    label: "Пасс",
    value: passValue,
    note: [
      passVia,
      passEvent ? mskStamp(passEvent.at) : createdByUs ? mskStamp(created[0].at) : null,
      bought && order.completedAt ? `выкуплен ${mskStamp(order.completedAt)}` : null,
      problemWords ? `выкуп встал: ${problemWords}` : null,
    ].filter(Boolean).join(" · ") || null,
    chip: !passValue ? "нет" : bought ? "выкуплен" : passProblem ? "мешает" : createdByUs ? "создан нами" : "принят",
    tone: !passValue ? "none" : passProblem ? "warn" : bought ? "ok" : createdByUs ? "ours" : "ok",
    step: "pass",
    brief: partsCount > 1
      ? bits(`${partsCount} пасса: ${input.parts.map((p) => fmt(expectedGamepassPrice(p.amount))).join(" + ")} R$`, bought ? "выкуплены" : null)
      : order.gamepassId
        ? bits(
          `${fmt(passPrice ?? expectedGamepassPrice(order.amount))} R$`,
          passViaShort,
          bought && order.completedAt ? `выкуплен ${mskStamp(order.completedAt)}` : problemWords ? { text: problemWords, warn: true } : null,
        )
        : bits(`${needsSplit(order.amount) ? "нужны" : "нужен"} ${passPricesFor(order.amount).map(fmt).join(" + ")} R$`),
    inBrief: true,
  };

  /* 5. Ключ */
  const keyVia = lastOutcome ? KEY_VIA[input.keyOutcomes[input.keyOutcomes.length - 1].via] ?? null : null;
  const keyStateBit: SnapshotBit | null = !key ? null
    : keyDead ? { text: "Roblox больше не принимает", warn: true }
      : keyParkedWhy ? { text: `ждёт: ${keyParkedWhy}`, warn: true } : { text: "сохранён" };
  const keyRow: SnapshotRow = {
    key: "key",
    label: "Ключ",
    value: key
      ? keyKnowsRights
        ? `${GAMEPASS_WRITE} ${key.scopes.includes(GAMEPASS_WRITE) ? "✓" : "✗"} · ${UNIVERSE_WRITE} ${key.scopes.includes(UNIVERSE_WRITE) ? "✓" : "✗"}`
        : "права не проверены"
      : lastRefusal ? "не сохранён" : null,
    note: [
      keyHow ? `сделан ${keyHow}` : null,
      keyVia ? `прислан ${keyVia}` : null,
      key ? (keyDead ? "Roblox его больше не принимает" : keyParkedWhy ? `сохранён, ждёт: ${keyParkedWhy}` : "сохранён") : null,
      key && key.createdPasses > 0 ? `создал ${key.createdPasses} ${key.createdPasses === 1 ? "пасс" : key.createdPasses < 5 ? "пасса" : "пассов"}` : null,
      lastRefusal && !keyParkedWhy && (!key || lastRefusal.createdAt >= key.createdAt) ? `последний отказ: ${shortLabel(lastRefusal.result)}` : null,
    ].filter(Boolean).join(" · ") || null,
    chip: !key ? (lastRefusal ? "не сработал" : "нет") : keyDead ? "не работает" : keyParkedWhy ? "ждёт права" : keyKnowsRights ? `${keyRights} из 2 прав` : "сохранён",
    tone: !key ? (lastRefusal ? "warn" : "none") : keyDead || keyParkedWhy ? "warn" : keyKnowsRights ? (keyRights === 2 ? "ok" : "warn") : "ok",
    step: "pass",
    brief: key
      ? bits(
        keyKnowsRights ? `${keyRights} из 2 прав` : "права не проверены",
        ...(keyKnowsRights ? keyMissing.map((s) => ({ text: `нет ${s}`, warn: true })) : []),
        keyHow,
        keyStateBit,
        attempts > 1 ? attemptsWord(attempts) : null,
      )
      : lastRefusal
        ? bits({ text: `не сработал: ${shortLabel(lastRefusal.result)}`, warn: true }, attempts > 1 ? attemptsWord(attempts) : null)
        : bits("нет"),
    inBrief: Boolean(key || lastRefusal),
  };

  /* 6. Связь */
  const channels = [
    input.contact.tg ? "Telegram" : null,
    input.contact.vk ? "ВК" : null,
    input.contact.wbChat ? "чат WB" : null,
  ].filter(Boolean) as string[];
  const contactRow: SnapshotRow = {
    key: "contact",
    label: "Связь",
    value: channels.length ? channels.join(" · ") : null,
    note: [
      input.contact.channelSubscribed === true ? "подписан на канал" : input.contact.channelSubscribed === false ? "не подписан на канал" : null,
      input.contact.extraContacts > 0 ? `+${input.contact.extraContacts} контакт` : null,
    ].filter(Boolean).join(" · ") || null,
    chip: channels.length ? "на связи" : "нет связи",
    tone: channels.length ? "ok" : "warn",
    step: null,
    brief: channels.length
      ? bits(
        channels.join(" · "),
        input.contact.channelSubscribed === true ? "канал ✓" : null,
        !input.contact.tg ? "в TG нет" : null,
      )
      : bits({ text: "нет связи", warn: true }),
    inBrief: true,
  };

  const rows = [nickRow, accountRow, gameRow, passRow, keyRow, contactRow];

  /* Строка: ник → игра → пасс → ключ → связь; неизвестное не пишем. */
  const keyWords = key
    ? keyDead ? "ключ не работает"
      : keyParkedWhy ? `ключ${keyHow ? ` ${keyHow}` : ""}: ${keyParkedWhy}`
        : keyKnowsRights ? `ключ ${keyRights}/2${keyHow ? ` ${keyHow}` : ""}` : "ключ есть"
    : lastRefusal ? `ключ: ${shortLabel(lastRefusal.result)}` : passProblem ? "ключа нет" : null;
  const shortContact = [
    input.contact.tg ? "TG" : null,
    input.contact.vk ? "ВК" : null,
    !input.contact.tg && !input.contact.vk && input.contact.wbChat ? "чат WB" : null,
  ].filter(Boolean).join("+") || "нет связи";
  const passWords = !passValue
    ? "пасса нет"
    : partsCount > 1
      ? `${partsCount} пасса${bought ? " выкуплены" : ""}`
      : `пасс ${fmt(passPrice ?? expectedGamepassPrice(order.amount))}${bought ? " выкуплен" : passProblem ? ` — ${problemWords}` : createdByUs ? " наш" : ""}`;
  // «Игра наша» — только если её создали мы (`RobloxCreatedUniverse`); пасс, созданный
  // ключом в игре клиента, строка и так называет «пасс … наш».
  const gameWords = ourUniverse ? "игра наша" : createdByUs ? "" : ownGame ? "своя игра" : vis === "hidden" ? "игры скрыты" : vis === "none" ? "игр нет" : "";
  const parts: Array<{ text: string; keep: number }> = [
    { text: nick ? `${nick}${confirmedBy ? " ✓" : ""}` : "ника нет", keep: 0 },
    { text: gameWords, keep: 3 },
    { text: passWords, keep: 1 },
    { text: keyWords ?? "", keep: 2 },
    { text: key && !keyDead && !keyParkedWhy && wonAt && wonAt > 1 ? `с ${wonAt}-й попытки` : "", keep: 5 },
    { text: shortContact, keep: 4 },
  ];
  const line = fitLine(parts, LINE_MAX);
  const problem = rows.some((r) => r.tone === "warn" && (r.key === "pass" || r.key === "key" || r.key === "nick"));

  /* Строка списка: причина проблемы первой, дальше пасс → ключ → игра → связь. */
  const keyProblemWords = key
    ? keyDead ? "ключ не работает"
      : keyParkedWhy ? `ключ${keyHow ? ` ${keyHow}` : ""}: ${keyParkedWhy}`
        : keyKnowsRights && keyRights < 2 ? `ключ ${keyRights}/2${keyHow ? ` ${keyHow}` : ""} — нет ${keyMissing.join(", ")}` : null
    : lastRefusal && !passValue ? `ключ: ${shortLabel(lastRefusal.result)}${attempts > 1 ? ` · ${attemptsWord(attempts)}` : ""}` : null;
  const focusParts: Array<{ text: string; keep: number }> = [
    { text: keyOtherAccount && key ? `ключ от ${key.robloxUsername}` : notFound ? "Roblox не знает ник" : "", keep: 0 },
    { text: passProblem ? `выкуп встал: ${problemWords}` : "", keep: 0 },
    { text: keyProblemWords ?? "", keep: 0 },
    { text: passProblem ? "" : passWords, keep: 1 },
    { text: keyProblemWords ? "" : keyWords ?? "", keep: 2 },
    { text: gameWords, keep: 3 },
    { text: shortContact, keep: 4 },
  ];
  const focus = fitLine(focusParts, FOCUS_MAX);

  /* История ключа: попытки и проверки ника. Без попыток ключа истории нет. */
  const history: SnapshotHistoryItem[] = attempts === 0 ? [] : [
    ...input.keyOutcomes.slice(0, HISTORY_MAX).map((o) => ({
      at: o.createdAt.toISOString(),
      text: `ключ${KEY_VIA_SHORT[o.via] ? ` · ${KEY_VIA_SHORT[o.via]}` : ""} · ${o.result === "ok" ? "создан пасс" : shortLabel(o.result)}`,
      warn: o.result !== "ok",
    })),
    ...input.nickEvents.slice(0, 2).map((e) => ({
      at: e.at.toISOString(),
      text: `ник ${e.nick} · ${e.robloxKnows === false ? "не найден" : VIS_WORDS[e.gamesVisibility ?? ""] ?? "проверен"}`,
      warn: e.robloxKnows === false,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, HISTORY_MAX);

  return { rows, line, problem, focus, history };
}

/**
 * Склеить части строки « · » и уложить в `max` знаков: не влезает — выкидываем
 * сначала то, что для решения важно меньше (`keep` больше — выкидываем раньше).
 */
export function fitLine(parts: Array<{ text: string; keep: number }>, max: number): string {
  let kept = parts.filter((p) => p.text);
  const join = () => kept.map((p) => p.text).join(" · ");
  while (join().length > max && kept.length > 1) {
    const drop = kept.reduce((a, b) => (b.keep > a.keep ? b : a));
    if (drop.keep === 0) break;
    kept = kept.filter((p) => p !== drop);
  }
  const text = join();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Строка 🧾 для уведа в Telegram (HTML): ник и тексты экранированы. */
export function snapshotNoticeLine(snapshot: BuyerSnapshot | null | undefined): string | null {
  if (!snapshot?.line) return null;
  return `🧾 ${snapshot.problem ? "⚠️ " : ""}${escapeHtml(snapshot.line)}`;
}

/** Для ИИ поддержки: что у клиента сейчас — фактами, без оценок. */
export function snapshotForAi(snapshot: BuyerSnapshot | null | undefined): string | null {
  if (!snapshot) return null;
  const rows = snapshot.rows
    .filter((r) => r.value || r.note)
    .map((r) => `${r.label}: ${[r.value, r.note, r.chip].filter(Boolean).join(" · ")}`);
  return rows.length ? `У КЛИЕНТА СЕЙЧАС (что видим по заказу):\n${rows.join("\n")}` : null;
}

/* ── Загрузка (боты и сайт: одна форма Prisma-клиента) ───────────────────── */

const AUDIT_TYPES = [ORDER_AUDIT_TYPE.NICK_ENTERED, ORDER_AUDIT_TYPE.GAMEPASS_SUBMITTED, ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED];

const KEY_SELECT = {
  robloxUsername: true, state: true, lastResult: true, scopes: true, introspectedAt: true, origin: true, createdPasses: true, createdAt: true,
} as const;

// Клиенты Prisma ботов и сайта разные по типу, но одинаковые по форме.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

type AuditRow = { type: string; payload: unknown; createdAt: Date };

/** События аудита заказа (свежие первыми) → ник, присланные и созданные пассы. */
function parseAuditEvents(events: AuditRow[]): { nickEvents: SnapshotNickEvent[]; passEvents: SnapshotPassEvent[]; created: SnapshotCreatedPass[] } {
  const nickEvents: SnapshotNickEvent[] = [];
  const passEvents: SnapshotPassEvent[] = [];
  const created: SnapshotCreatedPass[] = [];
  for (const e of events) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const at = new Date(e.createdAt);
    if (e.type === ORDER_AUDIT_TYPE.NICK_ENTERED && str(p.nick)) {
      nickEvents.push({
        nick: str(p.nick)!, via: str(p.via),
        robloxKnows: typeof p.robloxKnows === "boolean" ? p.robloxKnows : null,
        passesFound: num(p.passesFound), gamesVisibility: str(p.gamesVisibility), at,
      });
    } else if (e.type === ORDER_AUDIT_TYPE.GAMEPASS_SUBMITTED && str(p.gamepassId)) {
      passEvents.push({ gamepassId: str(p.gamepassId)!, via: str(p.via), price: num(p.price), creatorName: str(p.creatorName), at });
    } else if (e.type === ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED && (str(p.gamepassId) || num(p.gamepassId))) {
      created.push({
        gamepassId: String(p.gamepassId), price: num(p.price),
        universeId: p.universeId ? String(p.universeId) : null, via: str(p.via), at,
      });
    }
  }
  return { nickEvents, passEvents, created };
}

/**
 * Снимок по коду заказа (или id). `null` — заказа нет. Обращений к базе три
 * захода: заказ с частями и контактами, затем всё остальное параллельно, и
 * игра, созданная нами, — если пасс создан ключом.
 */
export async function loadBuyerSnapshot(db: Db, ref: { code?: string | null; orderId?: string | null }, now = new Date()): Promise<BuyerSnapshot | null> {
  const where = ref.orderId
    ? { id: ref.orderId }
    : ref.code ? { wbCode: exactCode(ref.code) } : null;
  if (!where) return null;
  const order = await db.wbOrder.findFirst({
    where,
    orderBy: { createdAt: "desc" },
    select: {
      id: true, wbCode: true, amount: true, status: true, robloxUsername: true, probableNick: true,
      gamepassId: true, buyoutErrorCode: true, heldAt: true, heldReason: true, completedAt: true,
      orderSource: true, userId: true,
      user: { select: { tgId: true, vkId: true, channelSubscribed: true, channelCheckedAt: true } },
      splitGamepasses: { orderBy: { position: "asc" }, select: { gamepassId: true, amount: true, purchasedAt: true } },
      contacts: { where: { removedAt: null }, select: { id: true } },
    },
  });
  if (!order) return null;
  const nick = (order.robloxUsername ?? order.probableNick ?? "").trim().toLowerCase() || null;

  const [events, key, outcomes, account] = await Promise.all([
    db.orderEvent.findMany({
      where: { orderId: order.id, type: { in: AUDIT_TYPES } },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { type: true, payload: true, createdAt: true },
    }).catch(() => []),
    loadSnapshotKey(db, order.id, order.userId, nick),
    db.robloxKeyOutcome.findMany({
      where: nick ? { OR: [{ code: order.wbCode }, { nickLower: exactName(nick) }] } : { code: order.wbCode },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { via: true, result: true, createdAt: true },
    }).catch(() => []),
    nick && order.userId
      ? db.userRobloxAccount.findFirst({
        where: { userId: order.userId, usernameNormalized: nick },
        select: { robloxUserId: true, accountCreatedAt: true },
      }).catch(() => null)
      : null,
  ]);

  const parsed = parseAuditEvents(events as AuditRow[]);
  const universeIds = [...new Set(parsed.created.map((c) => c.universeId).filter(Boolean) as string[])];
  const createdUniverse = universeIds.length
    ? await db.robloxCreatedUniverse?.findFirst({
      where: { universeId: { in: universeIds } },
      orderBy: { createdAt: "desc" },
      select: { universeId: true, createdAt: true },
    }).catch(() => null) ?? null
    : null;

  return buildBuyerSnapshot({
    order: {
      wbCode: order.wbCode, amount: order.amount, status: order.status,
      robloxUsername: order.robloxUsername, probableNick: order.probableNick,
      gamepassId: order.gamepassId, buyoutErrorCode: order.buyoutErrorCode,
      heldAt: order.heldAt, heldReason: order.heldReason, completedAt: order.completedAt,
    },
    parts: order.splitGamepasses ?? [],
    ...parsed,
    key,
    keyOutcomes: outcomes,
    account,
    createdUniverse,
    contact: {
      tg: Boolean(order.user?.tgId),
      vk: Boolean(order.user?.vkId),
      extraContacts: order.contacts?.length ?? 0,
      channelSubscribed: order.user?.channelCheckedAt ? Boolean(order.user.channelSubscribed) : null,
      wbChat: order.orderSource === "WB_DBS",
    },
    now,
  });
}

/** Ключ заказа: по заказу → у этого покупателя по нику → по нику (как `order-key`). */
async function loadSnapshotKey(db: Db, orderId: string, userId: string | null, nick: string | null): Promise<SnapshotKeyRow | null> {
  try {
    const byOrder = await db.robloxApiKey.findFirst({ where: { lastOrderId: orderId }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
    if (byOrder) return byOrder;
    if (!nick) return null;
    if (userId) {
      const own = await db.robloxApiKey.findFirst({ where: { userId, robloxUsername: nick }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
      if (own) return own;
    }
    return await db.robloxApiKey.findFirst({ where: { robloxUsername: nick }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
  } catch {
    return null;
  }
}

/** Заказ ленты — те поля, что лента и так загрузила (`/api/twa/orders`). */
export interface SnapshotListOrder {
  id: string;
  wbCode: string;
  amount: number;
  status: string;
  robloxUsername: string | null;
  probableNick: string | null;
  gamepassId: string | null;
  buyoutErrorCode: string | null;
  heldAt: Date | null;
  heldReason: string | null;
  completedAt: Date | null;
  orderSource: string | null;
  userId: string | null;
  user?: { tgId?: string | null; vkId?: string | null } | null;
  splitGamepasses?: { gamepassId: string; amount: number; purchasedAt: Date | null }[] | null;
}

/**
 * Строки «у клиента» для страницы списка — без захода в базу на каждый заказ:
 * три запроса на всю страницу (события аудита, ключи, исходы ключа), их можно
 * пускать в одной волне с остальной обвязкой ленты. Игру, созданную нами, и
 * возраст аккаунта список не смотрит — они есть в карточке.
 * Никогда не бросает: строка списка важнее не бывает самой ленты.
 */
export async function loadSnapshotFocusMany(db: Db, orders: SnapshotListOrder[], now = new Date()): Promise<Map<string, { focus: string; problem: boolean }>> {
  const out = new Map<string, { focus: string; problem: boolean }>();
  if (!orders.length) return out;
  try {
    const ids = orders.map((o) => o.id);
    const nickOf = (o: SnapshotListOrder) => (o.robloxUsername ?? o.probableNick ?? "").trim().toLowerCase() || null;
    const nicks = [...new Set(orders.map(nickOf).filter(Boolean) as string[])];
    const [events, keys, outcomes] = await Promise.all([
      // Лимит для каждого заказа как в досье. Один активный заказ не вытесняет соседей.
      db.wbOrder.findMany({
        where: { id: { in: ids } },
        select: { id: true, events: {
          where: { type: { in: AUDIT_TYPES } }, orderBy: { createdAt: "desc" }, take: 40,
          select: { type: true, payload: true, createdAt: true },
        } },
      }).catch(() => []),
      // Ник ключа хранится в нижнем регистре (0 исключений на 14.12) — `in` годится.
      db.robloxApiKey.findMany({
        where: nicks.length ? { OR: [{ lastOrderId: { in: ids } }, { robloxUsername: { in: nicks } }] } : { lastOrderId: { in: ids } },
        orderBy: { lastUsedAt: "desc" },
        select: { ...KEY_SELECT, lastOrderId: true, userId: true },
      }).catch(() => []),
      // Как в досье, последние 12 по коду или нику для каждого заказа.
      db.$queryRaw`
        SELECT o.id, k.via, k.result, k."createdAt"
        FROM jsonb_to_recordset(${JSON.stringify(orders.map(o => ({ id: o.id, code: o.wbCode, nick: nickOf(o) })))}::jsonb)
          AS o(id text, code text, nick text)
        CROSS JOIN LATERAL (
          SELECT via, result, "createdAt", id FROM "RobloxKeyOutcome"
          WHERE code = o.code OR "nickLower" = o.nick
          ORDER BY "createdAt" DESC, id DESC LIMIT 12
        ) k
        ORDER BY o.id, k."createdAt" DESC, k.id DESC
      `.catch(() => []),
    ]);
    const eventsBy = new Map<string, AuditRow[]>();
    for (const row of events as Array<{ id: string; events: AuditRow[] }>) eventsBy.set(row.id, row.events);
    const outcomesBy = new Map<string, SnapshotKeyOutcome[]>();
    for (const row of outcomes as Array<SnapshotKeyOutcome & { id: string }>) {
      const list = outcomesBy.get(row.id) ?? [];
      list.push(row);
      outcomesBy.set(row.id, list);
    }
    type KeyHit = SnapshotKeyRow & { lastOrderId: string | null; userId: string | null };
    for (const o of orders) {
      const nick = nickOf(o);
      const keyList = keys as KeyHit[];
      // Тот же порядок, что `loadSnapshotKey`: по заказу → у этого покупателя → по нику.
      const key = keyList.find((k) => k.lastOrderId === o.id)
        ?? (nick ? keyList.find((k) => o.userId && k.userId === o.userId && same(k.robloxUsername, nick)) : null)
        ?? (nick ? keyList.find((k) => same(k.robloxUsername, nick)) : null)
        ?? null;
      const keyOutcomes = outcomesBy.get(o.id) ?? [];
      const snap = buildBuyerSnapshot({
        order: {
          wbCode: o.wbCode, amount: o.amount, status: o.status,
          robloxUsername: o.robloxUsername, probableNick: o.probableNick,
          gamepassId: o.gamepassId, buyoutErrorCode: o.buyoutErrorCode,
          heldAt: o.heldAt, heldReason: o.heldReason, completedAt: o.completedAt,
        },
        parts: o.splitGamepasses ?? [],
        ...parseAuditEvents(eventsBy.get(o.id) ?? []),
        key: key ? { robloxUsername: key.robloxUsername, state: key.state, lastResult: key.lastResult, scopes: key.scopes ?? [], introspectedAt: key.introspectedAt, origin: key.origin ?? null, createdPasses: key.createdPasses, createdAt: key.createdAt } : null,
        keyOutcomes,
        account: null,
        contact: {
          tg: Boolean(o.user?.tgId),
          vk: Boolean(o.user?.vkId),
          extraContacts: 0,
          channelSubscribed: null,
          wbChat: o.orderSource === "WB_DBS",
        },
        now,
      });
      out.set(o.id, { focus: snap.focus, problem: snap.problem });
    }
  } catch (err) {
    console.warn("[buyer-snapshot] строки списка не собраны:", err instanceof Error ? err.message : err);
  }
  return out;
}

/** Строка 🧾 по коду заказа — для уведов. Никогда не бросает: увед важнее строки. */
export async function loadSnapshotNoticeLine(db: Db, ref: { code?: string | null; orderId?: string | null }): Promise<string | null> {
  try {
    return snapshotNoticeLine(await loadBuyerSnapshot(db, ref));
  } catch (err) {
    console.warn("[buyer-snapshot] строка не собрана:", err instanceof Error ? err.message : err);
    return null;
  }
}
