/* ─────────────────────────────────────────────────────────────────────────────
   🧾 «У клиента сейчас» — шесть фактов о покупателе одним блоком (13.12.2026,
   холст «Ревью ботов», страница 3).

   Ник, аккаунт, игра, пасс, ключ, связь — то, по чему админ решает, что делать
   с заказом. Раньше это собирали по пяти местам: заказ, лента событий, ключ,
   исходы ключа, контакты. Теперь — одна точка, и все читают отсюда:
   карточка TWA, досье сайта, строка 🧾 в уведах, контекст ИИ поддержки.

   Снимок считается при чтении из того, что уже лежит в базе. Отдельной таблицы
   «снимков» нет — это было бы шестое место для ника. В Roblox ради снимка не
   ходим: берём последнюю проверку и её время.

   Цвет — состояние: ok (есть и годится) · warn (есть, но мешает) · ours
   (сделали мы) · none (нет / не знаем). Сам ключ сюда не попадает никогда —
   только права «N/2» и где прислан.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "./notify";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";
import { keyResultLabel } from "./order-key-view";
import { ORDER_AUDIT_TYPE } from "./order-audit";

export type SnapshotTone = "ok" | "warn" | "ours" | "none";
export type SnapshotKey = "nick" | "account" | "game" | "pass" | "key" | "contact";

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
}

export interface BuyerSnapshot {
  rows: SnapshotRow[];
  /** Одна строка ≤ 90 знаков: ник → игра → пасс → ключ → связь. Без HTML. */
  line: string;
  /** В строке есть причина проблемы (оранжевая подложка). */
  problem: boolean;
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

const KEY_VIA: Record<string, string> = { "tg-bot": "в Telegram", "vk-bot": "в ВК", site: "на сайте", admin: "админу" };

const BUYOUT_ERROR: Record<string, string> = {
  REGIONAL_PRICE: "региональная цена",
  ROBLOX_PLUS_FLOW: "поток Roblox+",
  LEGACY_PURCHASE_FLOW: "старый поток покупки",
};

const LINE_MAX = 90;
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

const grossOf = (amount: number) => Math.ceil(amount / 0.7);
/** Причина отказа ключа без пояснения в скобках — для строки и подписи. */
const shortLabel = (result: string) => keyResultLabel(result).replace(/\s*\([^)]*\)\s*$/, "");
const fmt = (n: number) => n.toLocaleString("ru-RU").replace(/ /g, " ");
const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/* ── Сборка ──────────────────────────────────────────────────────────────── */

export function buildBuyerSnapshot(input: BuyerSnapshotInput): BuyerSnapshot {
  const { order, now } = input;
  const nick = order.robloxUsername?.trim() || order.probableNick?.trim() || null;
  const nickEvent = input.nickEvents.find((e) => same(e.nick, nick)) ?? input.nickEvents[0] ?? null;
  const lastCheck = input.nickEvents[0] ?? null;
  const created = input.created;
  const createdByUs = created.length > 0;
  const passEvent = input.passEvents.find((e) => e.gamepassId === order.gamepassId) ?? input.passEvents[0] ?? null;
  const key = input.key;
  const keyRights = key ? [GAMEPASS_WRITE, UNIVERSE_WRITE].filter((s) => key.scopes.includes(s)).length : 0;
  const keyKnowsRights = Boolean(key && (key.scopes.length > 0 || key.introspectedAt));
  const keyDead = Boolean(key && (key.state === "dead" || key.lastResult?.startsWith("stale:")));
  // Ключ отложен (`parked-key.ts`): годный, но упёрся в право или игру — чего ждёт.
  const keyParkedWhy = key && !keyDead && key.state === "parked" && key.lastResult?.startsWith("parked:")
    ? shortLabel(key.lastResult.slice("parked:".length))
    : null;
  const lastRefusal = input.keyOutcomes.find((o) => o.result !== "ok") ?? null;
  const lastOutcome = input.keyOutcomes[0] ?? null;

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
  };

  /* 2. Аккаунт */
  const vis = lastCheck?.gamesVisibility ?? null;
  const notFound = lastCheck?.robloxKnows === false;
  const accountRow: SnapshotRow = {
    key: "account",
    label: "Аккаунт",
    value: [
      input.account?.robloxUserId ? `id ${input.account.robloxUserId}` : null,
      input.account?.accountCreatedAt ? `создан ${accountAge(input.account.accountCreatedAt, now)} назад` : null,
    ].filter(Boolean).join(" · ") || null,
    note: lastCheck
      ? [
        `проверка ника ${mskStamp(lastCheck.at)}`,
        typeof lastCheck.passesFound === "number" ? `пассов на продажу: ${lastCheck.passesFound}` : null,
      ].filter(Boolean).join(" · ")
      : null,
    chip: notFound ? "ник не найден" : vis === "hidden" ? "игры скрыты" : vis === "none" ? "игр нет" : vis === "ok" ? "игры видны" : "не проверяли",
    tone: notFound ? "warn" : vis === "ok" ? "ok" : "none",
  };

  /* 3. Игра */
  const universe = created.find((c) => c.universeId)?.universeId ?? null;
  const ownGame = !createdByUs && Boolean(order.gamepassId || input.parts.length);
  const gameRow: SnapshotRow = {
    key: "game",
    label: "Игра",
    value: createdByUs ? (universe ? `universe ${universe}` : "игра аккаунта") : ownGame ? "своя игра клиента" : null,
    note: createdByUs
      ? `пасс создали мы ключом · ${mskStamp(created[created.length - 1].at)}`
      : ownGame ? "пасс из неё принят" : vis === "hidden" ? "игры аккаунта скрыты от поиска" : vis === "none" ? "игр у аккаунта нет" : null,
    chip: createdByUs ? "наша" : ownGame ? "своя" : vis === "hidden" ? "скрыта" : vis === "none" ? "нет" : "не знаем",
    tone: createdByUs ? "ours" : ownGame ? "ok" : "none",
  };

  /* 4. Пасс */
  const partsCount = input.parts.length;
  const bought = order.status === "COMPLETED";
  const passProblem = !bought && (Boolean(order.buyoutErrorCode) || order.status === "ERROR");
  const passPrice = created.find((c) => c.gamepassId === order.gamepassId)?.price ?? passEvent?.price ?? null;
  const passVia = createdByUs
    ? PASS_VIA[created[0].via ?? ""] ?? "создали мы ключом"
    : passEvent ? PASS_VIA[passEvent.via ?? ""] ?? passEvent.via : null;
  const passValue = partsCount > 1
    ? `${partsCount} пасса: ${input.parts.map((p) => fmt(grossOf(p.amount))).join(" + ")} R$`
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
  };

  /* 5. Ключ */
  const keyVia = lastOutcome ? KEY_VIA[input.keyOutcomes[input.keyOutcomes.length - 1].via] ?? null : null;
  const keyRow: SnapshotRow = {
    key: "key",
    label: "Ключ",
    value: key
      ? keyKnowsRights
        ? `${GAMEPASS_WRITE} ${key.scopes.includes(GAMEPASS_WRITE) ? "✓" : "✗"} · ${UNIVERSE_WRITE} ${key.scopes.includes(UNIVERSE_WRITE) ? "✓" : "✗"}`
        : "права не проверены"
      : lastRefusal ? "не сохранён" : null,
    note: [
      keyVia ? `прислан ${keyVia}` : null,
      key ? (keyDead ? "Roblox его больше не принимает" : keyParkedWhy ? `сохранён, ждёт: ${keyParkedWhy}` : "сохранён") : null,
      key && key.createdPasses > 0 ? `создал ${key.createdPasses} ${key.createdPasses === 1 ? "пасс" : key.createdPasses < 5 ? "пасса" : "пассов"}` : null,
      lastRefusal && !keyParkedWhy && (!key || lastRefusal.createdAt >= key.createdAt) ? `последний отказ: ${shortLabel(lastRefusal.result)}` : null,
    ].filter(Boolean).join(" · ") || null,
    chip: !key ? (lastRefusal ? "не сработал" : "нет") : keyDead ? "не работает" : keyParkedWhy ? "ждёт права" : keyKnowsRights ? `${keyRights} из 2 прав` : "сохранён",
    tone: !key ? (lastRefusal ? "warn" : "none") : keyDead || keyParkedWhy ? "warn" : keyKnowsRights ? (keyRights === 2 ? "ok" : "warn") : "ok",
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
  };

  const rows = [nickRow, accountRow, gameRow, passRow, keyRow, contactRow];

  /* Строка: ник → игра → пасс → ключ → связь; неизвестное не пишем. */
  const keyWords = key
    ? keyDead ? "ключ не работает" : keyParkedWhy ? `ключ: ${keyParkedWhy}` : keyKnowsRights ? `ключ ${keyRights}/2` : "ключ есть"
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
      : `пасс ${fmt(passPrice ?? grossOf(order.amount))}${bought ? " выкуплен" : passProblem ? ` — ${problemWords}` : createdByUs ? " наш" : ""}`;
  const parts: Array<{ text: string; keep: number }> = [
    { text: nick ? `${nick}${confirmedBy ? " ✓" : ""}` : "ника нет", keep: 0 },
    { text: createdByUs ? "игра наша" : ownGame ? "своя игра" : vis === "hidden" ? "игры скрыты" : vis === "none" ? "игр нет" : "", keep: 3 },
    { text: passWords, keep: 1 },
    { text: keyWords ?? "", keep: 2 },
    { text: shortContact, keep: 4 },
  ];
  const line = fitLine(parts, LINE_MAX);
  const problem = rows.some((r) => r.tone === "warn" && (r.key === "pass" || r.key === "key" || r.key === "nick"));
  return { rows, line, problem };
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
  robloxUsername: true, state: true, lastResult: true, scopes: true, introspectedAt: true, createdPasses: true, createdAt: true,
} as const;

// Клиенты Prisma ботов и сайта разные по типу, но одинаковые по форме.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Снимок по коду заказа (или id). `null` — заказа нет. Обращений к базе два
 * захода: заказ с частями и контактами, затем всё остальное параллельно.
 */
export async function loadBuyerSnapshot(db: Db, ref: { code?: string | null; orderId?: string | null }, now = new Date()): Promise<BuyerSnapshot | null> {
  const where = ref.orderId
    ? { id: ref.orderId }
    : ref.code ? { wbCode: { equals: ref.code.trim(), mode: "insensitive" } } : null;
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
      where: nick ? { OR: [{ code: order.wbCode }, { nick: { equals: nick, mode: "insensitive" } }] } : { code: order.wbCode },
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

  const nickEvents: SnapshotNickEvent[] = [];
  const passEvents: SnapshotPassEvent[] = [];
  const created: SnapshotCreatedPass[] = [];
  for (const e of events as Array<{ type: string; payload: unknown; createdAt: Date }>) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    if (e.type === ORDER_AUDIT_TYPE.NICK_ENTERED && str(p.nick)) {
      nickEvents.push({
        nick: str(p.nick)!, via: str(p.via),
        robloxKnows: typeof p.robloxKnows === "boolean" ? p.robloxKnows : null,
        passesFound: num(p.passesFound), gamesVisibility: str(p.gamesVisibility), at: e.createdAt,
      });
    } else if (e.type === ORDER_AUDIT_TYPE.GAMEPASS_SUBMITTED && str(p.gamepassId)) {
      passEvents.push({ gamepassId: str(p.gamepassId)!, via: str(p.via), price: num(p.price), creatorName: str(p.creatorName), at: e.createdAt });
    } else if (e.type === ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED && (str(p.gamepassId) || num(p.gamepassId))) {
      created.push({
        gamepassId: String(p.gamepassId), price: num(p.price),
        universeId: p.universeId ? String(p.universeId) : null, via: str(p.via), at: e.createdAt,
      });
    }
  }

  return buildBuyerSnapshot({
    order: {
      wbCode: order.wbCode, amount: order.amount, status: order.status,
      robloxUsername: order.robloxUsername, probableNick: order.probableNick,
      gamepassId: order.gamepassId, buyoutErrorCode: order.buyoutErrorCode,
      heldAt: order.heldAt, heldReason: order.heldReason, completedAt: order.completedAt,
    },
    parts: order.splitGamepasses ?? [],
    nickEvents,
    passEvents,
    created,
    key,
    keyOutcomes: outcomes,
    account,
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

/** Строка 🧾 по коду заказа — для уведов. Никогда не бросает: увед важнее строки. */
export async function loadSnapshotNoticeLine(db: Db, ref: { code?: string | null; orderId?: string | null }): Promise<string | null> {
  try {
    return snapshotNoticeLine(await loadBuyerSnapshot(db, ref));
  } catch (err) {
    console.warn("[buyer-snapshot] строка не собрана:", err instanceof Error ? err.message : err);
    return null;
  }
}
