/* ─────────────────────────────────────────────────────────────────────────────
   Куда идут уведомления админам (14.11.2026).

   Раньше каждое уведомление уходило КАЖДОМУ админу в личку — 3–4 сообщения
   на заказ, все со звуком, важное тонуло в «код активирован» и «выкуп
   подтверждён». Владелец: «всю инфу всегда в беседу», разложить по темам,
   прямые заказы и отзывы — отдельно, в личку не дублировать.

   Для уведомлений — ОТДЕЛЬНАЯ беседа-форум (решение владельца 14.11.2026): старая
   беседа остаётся для разговоров админов и ИИ-воркера, а сюда только сыплются
   уведомления по темам. Назначается командой /notify_setup в новой беседе; id и
   темы — `WbSyncCursor` stream `admin-notify` (`cursor` — chat id,
   `metadata.topics`). Недостающие темы бот создаёт сам при старте.

   Правила:
   • тема выбирается по смыслу (`topicForNotice`: зона + срочность), а не по
     тому, какой модуль прислал;
   • звук — только там, где нужен человек: 🟠 и 🔴. 🔵🟡🟢⚫️ приходят тихо;
   • беседа не настроена или темы нет — личка, как раньше: уведомление о
     деньгах не имеет права потеряться из-за оформления;
   • тему можно выключить (`metadata.adminRouteOff`), не трогая код, — так
     потом и уберём лишнее, когда консультировать будет ИИ-воркер.

   Ключ получателя (`target.key`) — то, под чем живые карточки и корни веток
   запоминают свой `message_id`: в личке это id админа (как было), в беседе —
   `<chat>#<тема>`. Поэтому ответ на корень пришивается только внутри той же
   темы: отвечать на сообщение из чужой темы Telegram не обязан.
   ───────────────────────────────────────────────────────────────────────── */

export type AdminTopic =
  | "cases"    // 📌 Особые заказы
  | "direct"   // 🛒 Прямые заказы (бот, сайт — всё не через WB)
  | "action"   // 🔥 Нужно действие
  | "buyout"   // 💸 К выкупу
  | "reviews"  // ⭐ Отзывы и вопросы
  | "feed"     // 📦 Лента заказов (тихо)
  | "system"   // 🚨 Система
  | "watch"    // 👁 Под наблюдением (15.11.2026)
  | "codes";   // 🎟 Коды Robux: оплаты, выдача (16.11.2026)

/**
 * Название темы, иконка, цвет и звук по умолчанию. Название — БЕЗ эмодзи:
 * Telegram сам рисует иконку темы, и эмодзи в имени задваивается в подписи
 * (14.11.2026). Иконка — только из набора getForumTopicIconStickers (📌🚨📦⚙️
 * там нет), не нашлась — Telegram рисует цветной кружок по `color`.
 * Порядок = порядок создания (владелец: особые заказы первыми, потом прямые).
 */
export const ADMIN_TOPICS: Record<AdminTopic, { title: string; icon: string; color: number; silent: boolean; hello: string }> = {
  // 30.11.2026 (владелец, «Уведы» 9 → 5): «Особые» и «Уебки» — одна тема.
  cases: { title: "Особые и Уебки", icon: "❗️", color: 0xFF93B2, silent: false, hello: "Договорённости и особые случаи по заказам, плюс «Уебки» — проблемные покупатели: всё, что они делают, приходит сюда. Поставить: /watch КОД причина · снять: /unwatch КОД · список: /watchlist" },
  direct: { title: "Прямые и коды", icon: "💰", color: 0xFFD67E, silent: false, hello: "Деньги мимо WB — прямые заказы (бот, сайт) и коды Robux: заявки, оплаты, скриншоты, выдача и открытие кодов, возвраты. Выдать код: кнопка «🎟 Выдать код» под уведом → пришлите код ответом. /codes — кто ждёт код." },
  action: { title: "Сделать", icon: "🔥", color: 0xFB6F5F, silent: false, hello: "Только задачи для человека: ИИ передал вам (из всех каналов — бот, ВК, чаты WB, @RobloxBank_PA), карточки к выкупу руками, код не дошёл, возврат, пасс подменили. Хроника «покупатель сделал Х» сюда не идёт — она в карточке заказа и в TWA." },
  buyout: { title: "К выкупу", icon: "💸", color: 0x8EEE98, silent: false, hello: "Карточки заказов WB к выкупу с кнопками «Выкупить», «ВЫКУПЛЕНО», «ОШИБКА». Прямые заказы — в «Прямые заказы»." },
  reviews: { title: "Отзывы и вопросы", icon: "⭐️", color: 0xCB86DB, silent: false, hello: "Отзывы и вопросы с Wildberries, скриншоты отзывов за бонус." },
  feed: { title: "Лента и система", icon: "📰", color: 0x6FB9F0, silent: true, hello: "Тихая лента: живые карточки DBS (правятся на месте), раз в сутки в 09:00 МСК — сводка того, где делать ничего не нужно, и система (бот, сервер, токены WB). Звук — только на срочном." },
  system: { title: "Система", icon: "💻", color: 0xFB6F5F, silent: true, hello: "Упал бот, сервер, токены WB, кончаются карточки. Звук — только на срочном." },
  // 16.11.2026: алерт «оплачен — выдать код» терялся в «Нужно действие» (а потом
  // и вовсе не доходил — CODE-827TX8XJ). У кодов — своя тема, со звуком.
  codes: { title: "Коды", icon: "🎟", color: 0xFFD67E, silent: false, hello: "Заказы кодов Robux: оплачен — выдать код, письмо не ушло, второй платёж. Выдать код: кнопка «🎟 Выдать код» под уведом → пришлите код ответом — бот выдаст его покупателю, а в уведе останется, какой код ушёл. /codes — кто ждёт код." },
  watch: { title: "Уебки", icon: "👀", color: 0xFF93B2, silent: false, hello: "Проблемные покупатели: всё, что они делают (пишут в чат WB, присылают пасс, отзывы, возвраты), приходит сюда. Поставить: /watch КОД причина · снять: /unwatch КОД · список: /watchlist" },
};

export const ADMIN_TOPIC_KEYS = Object.keys(ADMIN_TOPICS) as AdminTopic[];

/**
 * Куда переехала тема (30.11.2026, владелец: «Уведы» 9 → 5). Вид уведа
 * (`AdminTopic`) остаётся прежним — звук, копия в личку PA и тексты считаются
 * по нему, — меняется только тема беседы, в которую он падает. Старые темы
 * бот один раз закрывает с подписью «переехало в …» (`pa-group.ts`).
 */
export const TOPIC_HOME: Partial<Record<AdminTopic, AdminTopic>> = {
  buyout: "action",
  codes: "direct",
  watch: "cases",
  system: "feed",
};
export const homeTopic = (topic: AdminTopic): AdminTopic => TOPIC_HOME[topic] ?? topic;
/** Темы, которые живут в беседе (их бот создаёт и называет). */
export const HOME_TOPIC_KEYS = ADMIN_TOPIC_KEYS.filter((k) => !TOPIC_HOME[k]);

/**
 * Хроника «покупатель сделал Х» (30.11.2026, владелец: «не засорять ленту
 * уведами клиент сделал то-то»): код активирован, застрял на пассе или плейсе.
 * В беседы не пишется — всё это строками в карточке заказа и в TWA.
 * Вернуть — env `ADMIN_CHRONICLE=on`.
 */
export const chronicleInChat = (): boolean => process.env.ADMIN_CHRONICLE === "on";

type Marker = "progress" | "waiting" | "action" | "urgent" | "done" | "cancelled" | "idle";
type Zone = "DBS" | "ПРЯМОЙ" | "WB" | "САЙТ" | "ВЫКУП" | "ОТЗЫВ" | "ПОДДЕРЖКА" | "СИСТЕМА";

/** Срочность, при которой нужен человек — и звук. */
export const isLoud = (marker: Marker): boolean => marker === "action" || marker === "urgent";

/**
 * Тема по смыслу уведомления. Прямые заказы, отзывы, поддержка и система —
 * всегда в своей теме, какой бы ни была срочность; всё остальное: нужен
 * человек → «Нужно действие», автоматика работает → тихая «Лента».
 */
export function topicForNotice(n: { marker: Marker; zone: Zone }): AdminTopic {
  if (n.zone === "ПРЯМОЙ") return "direct";
  if (n.zone === "ОТЗЫВ") return "reviews";
  if (n.zone === "СИСТЕМА") return "system";
  // Обращения покупателей (кнопка поддержки, «застрял») — человек нужен, если
  // позвали; «застрял» без просьбы о помощи — тихо в ленту.
  return isLoud(n.marker) ? "action" : "feed";
}

export interface AdminTarget {
  /** Ключ для карт `{ ключ: messageId }` (живые карточки, корни веток). */
  key: string;
  chatId: string;
  /** В беседе: тема и звук. Подмешивать в extra отправки. */
  extra: Record<string, unknown>;
  /** Это беседа: кнопки `web_app` туда нельзя, их надо заменить ссылкой. */
  group: boolean;
}

/**
 * Ручная правка темы в Telegram (15.11.2026): владелец переименовал тему и
 * сменил иконку, а бот при старте вернул всё как в коде. Теперь бот ловит
 * служебное `forum_topic_edited` от человека и запоминает его здесь — ключ
 * `<chat>#<тема>`, общий для обеих бесед. Запомненное бот не трогает, а тексты
 * про тему берут имя отсюда (`adminTopicName`).
 */
export type TopicLook = { name?: string; iconId?: string };

interface RouteConfig { chatId: string | null; topics: Partial<Record<string, number>>; off: string[]; dmIds: string[]; looks: Record<string, TopicLook> }

/**
 * Темы, которые дублируются в личку `dmIds` (14.11.2026): общий аккаунт
 * админов @RobloxBank_PA работает из лички, а добавить его в беседу = двойные
 * уведомления у всех. Туда — только то, где нужен человек: тихая лента и
 * системный шум в личку не идут.
 */
const DM_TOPICS: AdminTopic[] = ["cases", "direct", "action", "buyout", "reviews", "codes"];

type CursorDb = { wbSyncCursor: { findUnique(args: { where: { stream: string } }): Promise<{ cursor: string | null; metadata: unknown } | null> } };

export const ADMIN_NOTIFY_STREAM = "admin-notify";

/**
 * База, из которой читаются настройки беседы. Регистрируется один раз при
 * загрузке клиента Prisma (`bots/shared/db.ts`, `src/lib/prisma.ts`), чтобы
 * общие модули (DBS, выкуп) не таскали её в каждый вызов. Нет базы — личка.
 */
let routeDb: CursorDb | null = null;
export function registerAdminRouteDb(db: unknown): void {
  routeDb = db as CursorDb;
}
const CACHE_MS = 60_000;
let cache: { at: number; cfg: RouteConfig } | null = null;

/** Настройки беседы из базы, с минутным кэшем. Никогда не бросает. */
export async function loadAdminRoute(force = false): Promise<RouteConfig> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.cfg;
  let cfg: RouteConfig = { chatId: null, topics: {}, off: [], dmIds: [], looks: {} };
  if (!routeDb) return cfg;
  try {
    const row = await routeDb.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } });
    const meta = (row?.metadata ?? {}) as { topics?: Record<string, number>; adminRouteOff?: string[]; dmIds?: string[]; topicLooks?: Record<string, TopicLook> };
    cfg = {
      chatId: row?.cursor && /^-?\d+$/.test(row.cursor) ? row.cursor : null,
      topics: meta.topics ?? {},
      off: Array.isArray(meta.adminRouteOff) ? meta.adminRouteOff : [],
      dmIds: Array.isArray(meta.dmIds) ? meta.dmIds.map(String).filter((id) => /^\d+$/.test(id)) : [],
      looks: meta.topicLooks && typeof meta.topicLooks === "object" ? meta.topicLooks : {},
    };
  } catch { /* база недоступна — личка */ }
  cache = { at: Date.now(), cfg };
  return cfg;
}

/** Добавить или убрать получателя копий в личку (`dmIds`). */
export async function setAdminDm(db: { wbSyncCursor: { findUnique: CursorDb["wbSyncCursor"]["findUnique"]; upsert(args: unknown): Promise<unknown> } }, id: string, on: boolean): Promise<boolean> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } });
  const meta = (row?.metadata ?? {}) as Record<string, unknown>;
  const cur = Array.isArray(meta.dmIds) ? (meta.dmIds as unknown[]).map(String) : [];
  const next = on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
  if (next.length === cur.length && next.every((x, i) => x === cur[i])) return false;
  const metadata = { ...meta, dmIds: next };
  await db.wbSyncCursor.upsert({
    where: { stream: ADMIN_NOTIFY_STREAM },
    create: { stream: ADMIN_NOTIFY_STREAM, cursor: row?.cursor ?? null, metadata },
    update: { metadata },
  });
  cache = null;
  return true;
}

/** Запомнить ручную правку темы (имя и/или иконку). */
export async function saveTopicLook(db: { wbSyncCursor: { findUnique: CursorDb["wbSyncCursor"]["findUnique"]; upsert(args: unknown): Promise<unknown> } }, chatId: string | number, thread: number, patch: TopicLook): Promise<void> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } });
  const meta = (row?.metadata ?? {}) as Record<string, unknown>;
  const looks = { ...((meta.topicLooks ?? {}) as Record<string, TopicLook>) };
  const key = `${chatId}#${thread}`;
  looks[key] = { ...looks[key], ...patch };
  const metadata = { ...meta, topicLooks: looks };
  await db.wbSyncCursor.upsert({
    where: { stream: ADMIN_NOTIFY_STREAM },
    create: { stream: ADMIN_NOTIFY_STREAM, cursor: row?.cursor ?? null, metadata },
    update: { metadata },
  });
  cache = null;
}

/** Имя темы беседы уведомлений: как назвали в Telegram, иначе из кода. */
export async function adminTopicName(topic: AdminTopic): Promise<string> {
  const cfg = await loadAdminRoute();
  const home = homeTopic(topic);
  const thread = cfg.topics[home] ?? cfg.topics[topic];
  return (cfg.chatId && thread ? cfg.looks[`${cfg.chatId}#${thread}`]?.name : undefined) ?? ADMIN_TOPICS[cfg.topics[home] ? home : topic].title;
}

/** Сбросить кэш (после создания тем). */
export function resetAdminRouteCache(): void { cache = null; }

function adminIds(): string[] {
  return [...new Set((process.env.ADMIN_IDS ?? process.env.TG_CHAT_ID ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
}

/**
 * Кому отправить уведомление темы `topic`.
 *
 * Беседа и тема есть → один получатель (беседа, нужная тема). Тема выключена →
 * никому (пустой список). Иначе — каждый админ в личку, как до 14.11.2026.
 * `loud` — звук: по умолчанию по теме, явное значение побеждает.
 */
export async function adminTargets(
  topic: AdminTopic,
  opts: { loud?: boolean; urgent?: boolean; now?: Date } = {},
): Promise<AdminTarget[]> {
  const cfg = await loadAdminRoute();
  if (cfg.off.includes(topic)) return [];
  // Тема переехала (30.11.2026) — в тему-дом; дома ещё нет — в старую.
  const thread = cfg.topics[homeTopic(topic)] ?? cfg.topics[topic];
  // Ночью звук только у 🔴 (16.11.2026): остальное приходит молча и ждёт утра.
  const hush = !opts.urgent && isQuietHour(opts.now);
  if (cfg.chatId && thread) {
    const silent = opts.loud === undefined ? ADMIN_TOPICS[topic].silent : !opts.loud;
    const group: AdminTarget = {
      key: `${cfg.chatId}#${thread}`,
      chatId: cfg.chatId,
      extra: { message_thread_id: thread, ...(silent || hush ? { disable_notification: true } : {}) },
      group: true,
    };
    // Копия в личку общего аккаунта — только важное. Ночная тишина копию не
    // отменяет (владелец 16.11: личку оставить), только убирает звук.
    const dm = !silent && DM_TOPICS.includes(topic)
      ? cfg.dmIds.map((id) => ({ key: id, chatId: id, extra: hush ? { disable_notification: true } : {}, group: false }))
      : [];
    return [group, ...dm];
  }
  return adminIds().map((id) => ({ key: id, chatId: id, extra: hush ? { disable_notification: true } : {}, group: false }));
}

/**
 * Тихие часы по МСК: `ADMIN_QUIET_HOURS="0-8"` (с 00:00 до 08:00, по умолчанию),
 * `"23-7"` — через полночь, `"off"` — выключить.
 */
export function isQuietHour(now: Date = new Date(), spec = process.env.ADMIN_QUIET_HOURS ?? "0-8"): boolean {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(spec.trim());
  if (!m) return false;
  const from = Number(m[1]);
  const to = Number(m[2]);
  const hour = (now.getUTCHours() + 3) % 24;
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Тема и звук по уведомлению — одна строка на месте вызова. */
export function adminTargetsForNotice(n: { marker: Marker; zone: Zone }, now?: Date): Promise<AdminTarget[]> {
  return adminTargets(topicForNotice(n), { loud: isLoud(n.marker), urgent: n.marker === "urgent", now });
}

/** Chat id по ключу получателя (`<chat>#<тема>` или id админа). */
export function chatOfKey(key: string): string {
  return key.split("#")[0];
}

/** Ответ на корень ветки — только если корень в той же теме (тот же ключ). */
export function replyToRootFor(roots: Record<string, number> | null | undefined, target: AdminTarget): Record<string, unknown> {
  const rootId = roots?.[target.key];
  return rootId ? { reply_to_message_id: rootId, allow_sending_without_reply: true } : {};
}

const BOT_USERNAME = "RobloxBankBot";

/** Ссылка, открывающая заказ в TWA из любой переписки — беседы или лички. */
export function twaStartappUrl(code: string | null | undefined): string | null {
  return code && /^[A-Za-z0-9_-]{1,64}$/.test(code) ? `https://t.me/${BOT_USERNAME}?startapp=${encodeURIComponent(code)}` : null;
}

/**
 * Кнопки под беседу. `web_app` Telegram пускает только в личку — в беседе
 * сообщение с ним не уйдёт вовсе. Меняем на ссылку `t.me/<бот>?startapp=<код>`:
 * она открывает главное мини-приложение бота (BotFather → Main Mini App), и
 * TWA сам открывает заказ по коду. Вход — по initData нажавшего, так что одна
 * кнопка годится всем админам. Код берём из `?q=` старой ссылки.
 */
export function groupSafeMarkup(markup: unknown, target: AdminTarget): unknown {
  if (!target.group || !markup || typeof markup !== "object") return markup;
  const kb = (markup as { inline_keyboard?: unknown[][] }).inline_keyboard;
  if (!Array.isArray(kb)) return markup;
  const rows = kb.map((row) => (Array.isArray(row) ? row : []).map((btn) => {
    const b = btn as { text?: string; web_app?: { url?: string } };
    if (!b?.web_app) return btn;
    let code = "";
    try { code = new URL(String(b.web_app.url)).searchParams.get("q") ?? ""; } catch { /* битая ссылка */ }
    return code && /^[A-Za-z0-9_-]{1,64}$/.test(code)
      ? { text: b.text, url: `https://t.me/${BOT_USERNAME}?startapp=${encodeURIComponent(code)}` }
      : null;
  }).filter(Boolean)).filter((row) => row.length > 0);
  return { ...(markup as object), inline_keyboard: rows };
}
