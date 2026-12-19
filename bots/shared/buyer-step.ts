/**
 * Шаг геймпасса покупателя: что он прислал и что мы у него просим.
 *
 * Жалоба поддержки 20.10.2026: человек ткнул не туда, пропустил шаг или
 * бот перезапустился, и дальше он «не может воткнуть ссылку или ключ».
 * Поддержка всё объяснила словами, а где в боте нужная кнопка, человек не
 * находит. Корень один: бот понимал ввод, только пока помнил, какой шаг
 * идёт, а помнил он это в оперативной памяти (`pending*` в `tg/session.ts`).
 *
 * Отсюда три вещи, общие для обоих ботов и админки:
 *
 * 1. `classifyBuyerInput` — что прислано, БЕЗ знания текущего шага. Ссылку
 *    на пасс, ключ и ссылку на игру ни с чем другим не спутать, поэтому бот
 *    принимает их на любом шаге, а заказ берёт из базы.
 * 2. `buyerStepMessage` — сообщение, которым админка просит у покупателя
 *    нужный шаг («📨 Попросить у покупателя»). Кнопки в нём ведут в те же
 *    обработчики, что и кнопки самих ботов, а ответ принимается и без кнопки
 *    — пункт 1.
 * 3. События заказа: «шаг отправлен» и «бот не понял покупателя». Пишутся в
 *    `OrderEvent` (миграция не нужна) и видны в карточке заказа.
 *
 * Модуль без зависимостей от Roblox и Prisma: его читает и Web (`src/`).
 */

import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";
import { parseGamepassUrl } from "./gamepass-id";
import { parseExperienceRef } from "./roblox-owned-games";
import { PLACE_HELP_EVENT, placeGuideUrl, STUDIO_DOWNLOAD_URL } from "./no-place";

/* ── 1. Что прислал покупатель ─────────────────────────────────────────── */

type BuyerInput =
  | { kind: "gamepass"; passId: string }
  | { kind: "api_key" }
  | { kind: "game" }
  | { kind: "other" };

/** Ключи Open Cloud — от 40 символов (тот же порог, что у приёма поддержки). */
const STRAY_KEY_MIN = 40;
const STRAY_KEY_MAX = 4096;
/** Адрес без `https://` («roblox.com/users/1/profile») — не ключ. */
const DOMAIN_RE = /(^|[^A-Za-z0-9])[a-z0-9-]+\.(com|ru|net|org|gg|io|me|su|рф)(\/|$)/i;

/**
 * Ключ, присланный ВНЕ шага ключа.
 *
 * Строже, чем `looksLikeApiKey`: там бот ключа ЖДЁТ, и ошибка стоит одного
 * лишнего «не похоже на ключ». Здесь он ждёт что угодно, и ложное «это ключ»
 * удалило бы обычное сообщение человека. Поэтому порог длины выше, а ссылки
 * и адреса без схемы отсекаются явно.
 */
export function looksLikeStrayApiKey(raw: string): boolean {
  const value = raw.trim();
  if (value.length < STRAY_KEY_MIN || value.length > STRAY_KEY_MAX) return false;
  if (/\s/.test(value)) return false;
  if (/^https?:\/\//i.test(value) || DOMAIN_RE.test(value)) return false;
  if (!/^[\x21-\x7E]+$/.test(value)) return false;
  // Хоть одна буква и хоть одна цифра: «!!!!!!…» и «ааааа…» — не ключ.
  return /[A-Za-z]/.test(value) && /\d/.test(value);
}

/**
 * Что это за сообщение — независимо от того, какой шаг бот сейчас помнит.
 *
 * Голое число здесь НЕ пасс: в шаге ника чисто цифровой ник Roblox законен.
 * Голый Pass ID принимают ветки, которые знают, что ждут пасс.
 */
export function classifyBuyerInput(raw: string): BuyerInput {
  const value = raw.trim();
  const passId = parseGamepassUrl(value);
  if (passId) return { kind: "gamepass", passId };
  if (parseExperienceRef(value)) return { kind: "game" };
  if (looksLikeStrayApiKey(value)) return { kind: "api_key" };
  return { kind: "other" };
}

/** Код с карточки WB: 7 знаков, латиница и цифры (как его копируют — заглавными). */
const WB_CODE_INPUT_RE = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{7}$/;

/**
 * Ввод, который понимает автомат бота: код WB, ссылка/ID пасса, игра, ключ.
 * Такой текст ИИ поддержки не перехватывает никогда (12.12.2026, EPNCB7B):
 * иначе код уходил в ИИ, а не в активацию, и заказ не создавался.
 */
export function isBotFlowInput(raw: string): boolean {
  const value = raw.trim();
  if (WB_CODE_INPUT_RE.test(value)) return true;
  if (/^\d{6,}$/.test(value)) return true; // голый Pass ID
  return classifyBuyerInput(value).kind !== "other";
}

/* ── 2. Что админка просит у покупателя ───────────────────────────────── */

export type BuyerStepKind = "create" | "key" | "link" | "passid" | "sale" | "nick" | "place" | "custom";

/** Где пункт стоит в меню: вся инструкция, её часть или свои слова. */
type BuyerStepGroup = "whole" | "part" | "custom";

interface BuyerStepOption {
  kind: BuyerStepKind;
  group: BuyerStepGroup;
  icon: string;
  /** Имя в меню админки. */
  label: string;
  /** Что получит покупатель — подсказка под именем. */
  hint: string;
}

/**
 * Порядок = порядок в меню «📨 Инструкция» (TWA и сайт).
 *
 * 28.10.2026: меню стало отдельной кнопкой карточки, а не пунктом в
 * «Инструментах пасса». Пишут покупатели, которые вернулись в бота и не
 * нашли нужную кнопку, поэтому сверху вся инструкция, ниже её части.
 */
export const BUYER_STEP_OPTIONS: readonly BuyerStepOption[] = [
  { kind: "create", group: "whole", icon: "📖", label: "Вся инструкция", hint: "личная ссылка с его кодом" },
  { kind: "key", group: "part", icon: "🔑", label: "Ключ", hint: "как получить и прислать — пасс создадим сами" },
  { kind: "link", group: "part", icon: "🔗", label: "Ссылка на пасс", hint: "пасс уже создан — пусть пришлёт" },
  { kind: "passid", group: "part", icon: "🔢", label: "Где Pass ID", hint: "скрины, где взять число" },
  { kind: "sale", group: "part", icon: "💰", label: "Продажа и цена", hint: "Item for Sale и точная цена пасса" },
  { kind: "nick", group: "part", icon: "🔎", label: "Ник Roblox", hint: "посмотрим аккаунт и соберём заказ" },
  { kind: "place", group: "part", icon: "🆕", label: "Нет игры", hint: "плейс в Roblox Studio с картинками" },
  { kind: "custom", group: "custom", icon: "✍️", label: "Свой текст", hint: "ваши слова + кнопки инструкции" },
] as const;

export function isBuyerStepKind(value: unknown): value is BuyerStepKind {
  return BUYER_STEP_OPTIONS.some((option) => option.kind === value);
}

/**
 * Кнопка сообщения. `action` — ОБРАБОТЧИК бота, а не строка платформы:
 * у TG и VK разные строки для одного действия (`find_gp` / `find_gp_start`),
 * и переводит их отправитель (`BUYER_STEP_COMMANDS`).
 */
type BuyerStepButton =
  | { label: string; url: string }
  | { label: string; action: "nick" | "link" };

/** Строки обработчиков. Должны совпадать с `CB` (TG) и payload VK — тест. */
export const BUYER_STEP_COMMANDS = {
  tg: { nick: "find_gp", link: "send_gp_link" },
  vk: { nick: "find_gp_start", link: "send_gp_link" },
} as const;

export interface BuyerStepOrder {
  wbCode: string;
  amount: number;
  isDirectOrder?: boolean | null;
  robloxUsername?: string | null;
  probableNick?: string | null;
}

const SITE = "https://robloxbank.ru";

function isCorridorCode(code: string): boolean {
  return /^[A-Za-z0-9]{7}$/.test(code) && !code.startsWith("DIR-") && !code.startsWith("AV-");
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Личная инструкция; `stage` открывает нужную ветку сразу после проверки ника. */
export function buyerGuideUrl(order: BuyerStepOrder, stage?: "key" | "passid" | "sale"): string {
  const code = order.wbCode?.trim() ?? "";
  if (order.isDirectOrder || !isCorridorCode(code)) return `${SITE}/guide?source=direct`;
  const nick = (order.robloxUsername ?? order.probableNick ?? "").trim();
  let url = `${SITE}/guide?source=wb&skip=1&code=${encodeURIComponent(code)}`;
  if (nick) url += `&username=${encodeURIComponent(nick)}`;
  if (stage) url += `&stage=${stage}`;
  return url;
}

interface BuyerStepMessage {
  /** Telegram HTML. Для VK — `stripHtml`. */
  html: string;
  buttons: BuyerStepButton[][];
}

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Сообщение покупателю. Код ВБ — единственный идентификатор, который он
 * знает (номера заказов клиенту не показываем). Каждое сообщение говорит
 * «пришли СЮДА, одним сообщением»: ответ принимается и без кнопки.
 */
export function buyerStepMessage(kind: BuyerStepKind, order: BuyerStepOrder, customText?: string): BuyerStepMessage {
  const code = order.wbCode?.trim() ?? "";
  const corridor = !order.isDirectOrder && isCorridorCode(code);
  const head = corridor ? `📦 Заказ по коду ВБ <code>${esc(code)}</code> · <b>${order.amount} R$</b>\n\n` : `📦 Заказ на <b>${order.amount} R$</b>\n\n`;
  const price = order.amount > 0 ? Math.ceil(order.amount / 0.7) : null;
  const priceLine = price ? `Нужен геймпасс за <b>${price} R$</b>.` : "Сколько пассов и по какой цене — бот покажет после ника.";
  const guide = { label: "📖 Моя инструкция", url: buyerGuideUrl(order) };

  switch (kind) {
    case "link":
      return {
        html:
          `${head}🔗 <b>Пришлите сюда ссылку на свой геймпасс</b> или его <b>Pass ID</b> — одним сообщением, без лишнего текста.\n\n` +
          `${priceLine}\nPass ID — число из колонки <b>Pass ID</b> в Creator Hub → Monetization → Passes.`,
        buttons: [
          [{ label: "🔗 Прислать ссылку", action: "link" }],
          [{ label: "🔢 Где взять Pass ID", url: buyerGuideUrl(order, "passid") }],
        ],
      };
    case "key":
      return {
        html:
          `${head}🔑 <b>Пришлите сюда ключ из Roblox</b> — одним сообщением. Игру и геймпасс создадим сами, пароль не нужен. Выберите только два разрешения: <b>${GAMEPASS_WRITE}</b> и <b>${UNIVERSE_WRITE}</b>.\n\n` +
          `Как получить ключ — по кнопке, там каждое нажатие с картинкой. Скопируйте его целиком кнопкой <b>Copy Key To Clipboard</b>.`,
        buttons: [[{ label: "📸 Как получить ключ", url: buyerGuideUrl(order, "key") }]],
      };
    case "passid":
      return {
        html:
          `${head}🔢 <b>Где взять Pass ID</b>\n\n` +
          `Creator Hub → ваша игра → Monetization → <b>Passes</b>. В таблице есть колонка <b>Pass ID</b> — это число. ` +
          `Скопируйте его и пришлите сюда одним сообщением.\n\n${priceLine}`,
        buttons: [
          [{ label: "📸 Показать на скрине", url: buyerGuideUrl(order, "passid") }],
          [{ label: "🔢 Прислать Pass ID", action: "link" }],
        ],
      };
    case "sale":
      return {
        html:
          `${head}💰 <b>Включите продажу и поставьте цену</b>\n\n` +
          `Откройте геймпасс → <b>Sales</b> → включите <b>Item for Sale</b> (ползунок синий) → ` +
          (price ? `цена <b>${price} R$</b>` : "цена, которую назвал бот") +
          ` → <b>Managed pricing</b> выключен → <b>Save Changes</b>.\n\n` +
          `Пока пасс не продаётся или стоит другую сумму, мы не сможем его выкупить. Как сохраните — пришлите сюда ссылку на него.`,
        buttons: [
          [{ label: "📸 Где это в Roblox", url: buyerGuideUrl(order, "sale") }],
          [{ label: "🔗 Готово — прислать ссылку", action: "link" }],
        ],
      };
    case "nick":
      return {
        html:
          `${head}🔎 <b>Пришлите сюда свой ник в Roblox</b> — тот, под которым заходите в игру.\n\n` +
          `Посмотрим, что у вас уже выставлено, и соберём заказ из этого. Если есть ссылка на геймпасс — пришлите её, этого тоже хватит.`,
        buttons: [[{ label: "🔎 Ввести ник Roblox", action: "nick" }], [guide]],
      };
    case "create":
      return {
        html:
          `${head}📖 <b>Создайте геймпасс по своей инструкции</b> — там каждое нажатие с картинкой.\n\n` +
          `${priceLine}\nКогда создадите — пришлите сюда ник Roblox или ссылку на геймпасс.`,
        buttons: [[guide], [{ label: "🔎 Пасс готов — ввести ник", action: "nick" }]],
      };
    case "place":
      return {
        html:
          `${head}🆕 Скорее всего у вас новый аккаунт, и на нём ещё нет игры — это нормально.\n\n` +
          `Проще всего — ключ: с правами <b>${GAMEPASS_WRITE}</b> и <b>${UNIVERSE_WRITE}</b> мы сами создадим и игру, и геймпасс. Ключ делается прямо с телефона, в приложении Roblox. Шаги — в инструкции, «Сделайте за меня».\n\n` +
          `Или создайте плейс сами в Roblox Studio:\n` +
          `1️⃣ Скачайте <b>Roblox Studio</b> (только компьютер: Windows или Mac).\n` +
          `2️⃣ Войдите в свой аккаунт и нажмите <b>New Experience</b>.\n` +
          `3️⃣ Сверху <b>File → Publish to Roblox</b>, название любое, <b>Create</b>.\n\n` +
          `Готово — пришлите сюда ключ или ник Roblox, дальше сделаем мы.`,
        buttons: [
          [{ label: "🔑 Как получить ключ", url: buyerGuideUrl(order, "key") }],
          [{ label: "⬇️ Скачать Roblox Studio", url: STUDIO_DOWNLOAD_URL }],
          [{ label: "📸 Шаги с картинками", url: placeGuideUrl(corridor ? code : null, order.robloxUsername ?? order.probableNick) }],
        ],
      };
    case "custom": {
      const body = esc((customText ?? "").trim());
      return {
        html: `${head}${body}\n\n<i>Ссылку на геймпасс, Pass ID, ник или ключ можно прислать прямо сюда.</i>`,
        buttons: [[guide], [{ label: "🔗 Прислать ссылку", action: "link" }]],
      };
    }
  }
}

/* ── 3. События заказа ─────────────────────────────────────────────────── */

export const BUYER_STEP_EVENT = {
  /** Админка попросила у покупателя шаг. */
  SENT: "BUYER_STEP_SENT",
  /** Бот не понял покупателя и ответил ошибкой формата. */
  DEAD_END: "BOT_DEAD_END",
} as const;

/** Где бот не понял покупателя. Ключи — то, что видит админ в карточке. */
export const DEAD_END_REASONS = {
  key_format: "прислал не ключ, когда бот ждал ключ",
  nick_format: "ник не похож на ник Roblox",
  link_format: "бот не разобрал ссылку на геймпасс",
  key_no_nick: "прислал ключ, но ника в заказе нет",
  // 17.11.2026: пасс не прошёл проверку (`gamepass-stuck-notice.ts`).
  pass_price: "прислал геймпасс не той цены",
  pass_not_for_sale: "геймпасс не выставлен на продажу",
  pass_private: "геймпасс в закрытой игре",
  pass_not_in_catalog: "геймпасса нет в каталоге — закрытая игра?",
} as const;

type DeadEndReason = keyof typeof DEAD_END_REASONS;

/** Минимум от Prisma-клиента (db в ботах, prisma в Web). */
export type BuyerStepClient = {
  wbOrder: { findFirst: (args: unknown) => Promise<{ id: string } | null> };
  orderEvent: { create: (args: unknown) => Promise<unknown> };
};

/** Заказ, которому бот примет ключ вне шага ключа. */
interface StrayKeyOrder {
  id: string;
  wbCode: string;
  amount: number;
  robloxUsername: string | null;
  probableNick: string | null;
}

/** Минимум от Prisma-клиента для приёма ключа вне шага (боты). */
export type StrayKeyDb = {
  user: { findUnique: (args: unknown) => Promise<{ id: string; robloxUsername: string | null } | null> };
  wbOrder: { findMany: (args: unknown) => Promise<StrayKeyOrder[]> };
};

/** Статусы, в которых заказ ждёт от покупателя геймпасс. */
export const STRAY_KEY_STATUSES = ["AWAITING_GAMEPASS", "REJECTED"];

/** Текст ошибки без `any`: Roblox и мост бросают что угодно. */
export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Окно, в котором повтор одного тупика не плодит строк. */
const DEAD_END_BUCKET_MS = 10 * 60 * 1000;

async function orderIdFor(client: BuyerStepClient, ref: { orderId?: string; wbCode?: string }): Promise<string | null> {
  if (ref.orderId) return ref.orderId;
  const code = ref.wbCode?.trim();
  if (!code) return null;
  const order = await client.wbOrder.findFirst({
    where: { wbCode: { equals: code, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return order?.id ?? null;
}

/**
 * Бот не понял покупателя. Никогда не роняет поток и не хранит то, что
 * могло оказаться ключом: в записи только причина и длина присланного.
 */
/**
 * Что человек прислал вместо ожидаемого — ВИД, не содержимое (11.12.2026,
 * ревью пути клиента: «link_format 59» не говорил, что именно присылают —
 * ник вместо ссылки, код WB, ключ или вопрос текстом). Сам текст не хранится.
 */
export function classifySentInput(raw: string | null | undefined): string {
  const t = (raw ?? "").trim();
  if (!t) return "empty";
  if (/^https?:\/\//i.test(t) || /roblox\.com/i.test(t)) return /roblox\.com/i.test(t) ? "roblox_url" : "url";
  if (/^[A-Za-z0-9]{7}$/.test(t) && /[0-9]/.test(t) && /[A-Za-z]/.test(t)) return "wb_code";
  if (t.length >= 100 && !/\s/.test(t)) return "api_key";
  if (/^\d+$/.test(t)) return "number";
  if (/^@?[A-Za-z0-9_]{3,20}$/.test(t)) return "nick";
  if (/[а-яё]/i.test(t)) return "text_ru";
  if (/\s/.test(t)) return "text";
  return "other";
}

export async function recordBuyerDeadEnd(
  client: BuyerStepClient,
  opts: { orderId?: string; wbCode?: string; via: "tg-bot" | "vk-bot"; reason: DeadEndReason; sentLength?: number; sent?: string },
): Promise<void> {
  try {
    const orderId = await orderIdFor(client, opts);
    if (!orderId) return;
    const bucket = Math.floor(Date.now() / DEAD_END_BUCKET_MS);
    await client.orderEvent.create({
      data: {
        orderId,
        type: BUYER_STEP_EVENT.DEAD_END,
        idempotencyKey: `deadend:${orderId}:${opts.via}:${opts.reason}:${bucket}`,
        payload: {
          reason: opts.reason, via: opts.via, sentLength: opts.sentLength ?? null,
          ...(opts.sent !== undefined ? { sentKind: classifySentInput(opts.sent) } : {}),
          at: new Date().toISOString(),
        },
      },
    });
  } catch (err: unknown) {
    if ((err as { code?: string } | null)?.code === "P2002") return;
    console.warn("[buyer-step] тупик не записан:", err instanceof Error ? err.message : err);
  }
}

/** Человеческая строка события для карточки заказа. */
export function buyerStepEventText(type: string, payload: unknown): string | null {
  const p = (payload ?? {}) as Record<string, unknown>;
  if (type === BUYER_STEP_EVENT.SENT) {
    const option = BUYER_STEP_OPTIONS.find((item) => item.kind === p.kind);
    const channel = p.channel === "tg" ? "в Telegram" : p.channel === "vk" ? "во ВКонтакте" : "— не доставлено";
    // Только первая буква строчная: «Pass ID» и «Roblox» остаются как есть.
    const what = option ? option.label.charAt(0).toLowerCase() + option.label.slice(1) : String(p.kind);
    return `📨 Отправили покупателю: ${what} ${channel}`;
  }
  if (type === PLACE_HELP_EVENT) {
    const via = p.via === "site" ? "на сайте" : p.via === "vk-bot" ? "во ВКонтакте" : "в Telegram";
    return `🆕 Нет плейса (скорее всего новый аккаунт) — инструкция по Studio показана ${via}`;
  }
  if (type === BUYER_STEP_EVENT.DEAD_END) {
    const reason = DEAD_END_REASONS[p.reason as DeadEndReason] ?? String(p.reason);
    return `😵 Бот не понял покупателя: ${reason}`;
  }
  return null;
}
