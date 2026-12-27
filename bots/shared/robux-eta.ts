/**
 * «Где мои робуксы?» — ответ про Pending у Roblox.
 *
 * Используем общий ориентир из robux-wait без отсчёта до конкретной даты.
 * Проверяем строку Pending Robux и баланс на аккаунте владельца пасса.
 */

import type { WbOrderStatus } from "@prisma/client";
import { WB_CHAT_MESSAGE_MAX } from "./wb-gate-link";
import { CODES_WB, pendingTimeSuffix, robuxWaitText } from "./robux-wait";
/** Старше этого вопрос уже не про Pending: карточку не показываем. */
const ROBUX_ETA_LOOKBACK_DAYS = 30;
/** Сколько заказов перечисляем в одном ответе. */
const MAX_ORDERS = 4;

const DAY_MS = 86_400_000;

export const ROBLOX_TRANSACTIONS_URL = "https://www.roblox.com/transactions";
/** Наша страница «что такое геймпасс и Pending» — со схемой и скриншотами. */
export const PENDING_INFO_URL = "https://robloxbank.ru/pending";
/** В русской локализации Roblox строка называется иначе — называем обе (13.11.2026). */
export const PENDING_ROW = "Pending Robux (Ожидание робуксов)";
const BROWSER_ONLY_SENTENCE = "Страница открывается только в браузере (Safari, Chrome) — в приложении Roblox её нет.";

export function fmtDateRu(d: Date): string {
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Moscow" });
}

// ── Распознавание вопроса ───────────────────────────────────────────────────

/** О чём речь: робуксы, баланс, Pending. «рб»/«r$» — только отдельным словом. */
const ROBUX_RE = /робук|робак|робас|роблокс[а-я]* валют|robux|рбх|(?<![\p{L}\p{N}])(?:рб|r\$)(?![\p{L}\p{N}])|баланс|пендинг|pending|зачисл/iu;
/** Что спрашивают: где, когда, не пришли… Знак вопроса — тоже вопрос. */
const ASK_RE = /где|когда|сколько\s+(?:ещ[её]\s+)?(?:ждать|дней|времени|час)|через\s+сколько|пришлите|этап|не\s*приш|не\s*приход|не\s*вижу|не\s*видно|нету|(?<![\p{L}])нет(?![\p{L}])|не\s*зачисл|не\s*получ(?![аи][а-я]*с[яь])|не\s*дош|не\s*поступ|долго|до\s+сих\s+пор|почему|скоро|\?/iu;

/**
 * Похоже ли сообщение на «где мои робуксы?».
 *
 * Нужны оба признака: слово про робуксы и вопрос/жалоба. Так «робуксы пришли,
 * спасибо» и ник `Robux_King` мимо, а «робуксов нет», «когда придут робуксы»,
 * «где мои рб?» — попадают. Длинные тексты не трогаем: это уже рассказ для
 * менеджера, а не вопрос про срок.
 */
export function isRobuxQuestion(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/ё/g, "е");
  if (t.length < 4 || t.length > 300) return false;
  if (/https?:\/\//.test(t)) return false;
  return ROBUX_RE.test(t) && ASK_RE.test(t);
}

/** Про поступление вообще: «когда придут?», «ничего не пришло», «где мой заказ».
 *  Без слова «робуксы» — поэтому только вместе с вопросом, коротко и только у
 *  того, у кого есть свежий выкуп (это проверяет `loadRobuxEtaOrders`).
 *  «Не получается» — не про поступление, а про то, что застрял. */
const ARRIVAL_RE = /приш|приход|придут|прид[её]т|получ(?![аи][а-я]*с[яь])|зачисл|начисл|дош|поступ|появ|где\s+(?:мо[йиеё]|заказ)/iu;

/** Требуют вернуть деньги или пришло не столько: это спор, ответ про Pending мимо. */
const CLAIM_RE = /возврат|верн[иу]те|вернуть|обман|мошенн|вместо\s+\d|только\s+\d|не\s+все(?![а-я])|не\s+полност/iu;

export function isArrivalQuestion(text: string): boolean {
  if (CLAIM_RE.test(text)) return false;
  if (isRobuxQuestion(text)) return true;
  const t = text.trim().toLowerCase().replace(/ё/g, "е");
  if (t.length < 4 || t.length > 200) return false;
  if (/https?:\/\//.test(t)) return false;
  return ARRIVAL_RE.test(t) && ASK_RE.test(t);
}

// ── Тексты ──────────────────────────────────────────────────────────────────

export interface RobuxEtaOrder {
  amount: number;
  completedAt: Date;
  /** Аккаунт Roblox заказа — на него ушли робуксы. */
  robloxUsername?: string | null;
  wbCode?: string | null;
}

type RobuxEtaFormat = "html" | "plain";

interface RobuxEtaReply {
  text: string;
}

function b(fmt: RobuxEtaFormat, s: string): string {
  return fmt === "html" ? `<b>${s}</b>` : s;
}

/** Отсеивает старое и сортирует: свежий выкуп сверху. */
export function etaOrders(orders: RobuxEtaOrder[], now: Date = new Date()): RobuxEtaOrder[] {
  const from = now.getTime() - ROBUX_ETA_LOOKBACK_DAYS * DAY_MS;
  return orders
    .filter((o) => o.completedAt.getTime() >= from && o.completedAt.getTime() <= now.getTime())
    .sort((x, y) => y.completedAt.getTime() - x.completedAt.getTime())
    .slice(0, MAX_ORDERS);
}

/** Кнопка самопроверки под ответом — одна для TG и VK. */
export const NO_ROBUX_BUTTON = "💬 Робуксов нет";

// ── Барьер перед поддержкой ─────────────────────────────────────────────────
/*
 * Требование владельца 23.10.2026: «чтобы поддержку лишний раз не дёргали —
 * пробиваться должны только реальные проблемы». Поэтому:
 *  • вопрос «где робуксы» в поддержку не уходит — на него есть ответ про
 *    Pending (до 26.10.2026 — только пока не вышли «7 дней»);
 *  • кнопка «Робуксов нет» (с 26.10.2026 — сразу) ведёт не к менеджеру, а к самопроверке:
 *    Pending есть → это Roblox, ждём; не тот аккаунт → переключись; и только
 *    «строки нет вовсе, аккаунт тот» открывает обращение.
 */

/**
 * Самопроверка «Робуксов нет» (24.10.2026, правка владельца).
 *
 * Раньше спрашивали «строка Pending есть?» — а строка Pending Robux есть на
 * странице Transactions У ВСЕХ ВСЕГДА, просто с нулём. Человек видел строку,
 * жал «есть» и получал «всё в порядке», хотя робуксов не было. Теперь
 * спрашиваем ЧИСЛО в строке: там должен быть номинал заказа, а не 0.
 *
 * «Меньше номинала» сразу требует скриншот Transactions: без него менеджер
 * всё равно первым делом попросит его, а кнопка без скрина превращалась в
 * способ дёрнуть поддержку одним нажатием.
 */

/** Заказ, о котором спрашиваем: самый свежий выкуп. */
export function selfCheckTarget(ordersIn: RobuxEtaOrder[], now: Date = new Date()): RobuxEtaOrder | null {
  return etaOrders(ordersIn, now)[0] ?? null;
}

export interface SelfCheckContext {
  amount?: number | null;
  robloxUsername?: string | null;
}


/** Подписи кнопок самопроверки — общие для TG и VK (у VK лимит 40 символов). */
export function selfCheckButtons(c: SelfCheckContext = {}): { enough: string; low: string; notFound: string } {
  return {
    enough: c.amount ? `✅ ${c.amount} или больше` : "✅ Сумма заказа или больше",
    low: c.amount ? `❌ Меньше ${c.amount} или 0` : "❌ Меньше суммы заказа или 0",
    notFound: "🤷 Не нахожу эту строку",
  };
}

/** Контекст обращения: «в Pending меньше номинала» — только со скриншотом. */
export const ROBUX_LOW_PENDING_CONTEXT = "robux_low_pending";
/** Повтор после «это не страница Transactions» (27.10.2026): второй скрин —
 *  уже менеджеру, без новых просьб, чтобы человек не застрял в цикле. */
export const ROBUX_LOW_PENDING_RETRY_CONTEXT = "robux_low_pending_retry";

/** Скрин нужно прочитать автопроверкой (оба шага «меньше номинала»). */
export function isPendingScreenshotContext(contextKey: string | null | undefined): boolean {
  return contextKey === ROBUX_LOW_PENDING_CONTEXT || contextKey === ROBUX_LOW_PENDING_RETRY_CONTEXT;
}

/** Обращение этого контекста принимается только со скриншотом. */
export function intakeNeedsScreenshot(contextKey: string | null | undefined): boolean {
  return isPendingScreenshotContext(contextKey);
}

/**
 * Текст для чата Wildberries: без HTML, без ссылок наружу и без кнопок — WB
 * их не любит. Вместо кнопки «проверить» — просьба прислать скриншот сюда же.
 */
/**
 * ⚡ Промо кодов в чате WB (19.11.2026, владелец согласовал). Только свой
 * артикул на WB — ссылок на сайт нет (чат WB, не наша площадка). Карточка
 * `800code` — код пополнения, выдаётся в чат того заказа. Срок Pending не
 * называем. В публичные ответы на отзывы это НЕ ставим.
 */
export const WB_CODES_ARTICLE = CODES_WB[1].article;
export const WB_CODES_ARTICLES = CODES_WB.map(c => c.article).join(" и ");
export const WB_CODES_UPSELL =
  `⚡ Чтобы не ждать в следующий раз — коды пополнения Roblox: Robux сразу на балансе, без Pending. Артикулы на WB: ${WB_CODES_ARTICLES}.`;

/**
 * С 19 по 21.11.2026 текст с промо был 1255 символов при лимите WB 1000 —
 * каждая отправка падала `MESSAGE_TOO_LONG`, и не ушёл ни один ответ. Теперь
 * текст короче, а промо — только если влезает: ответ про робуксы важнее рекламы.
 */
export function buildRobuxEtaWbChat(ordersIn: RobuxEtaOrder[], now: Date = new Date(), question = ""): RobuxEtaReply | null {
  const orders = etaOrders(ordersIn, now);
  if (orders.length === 0) return null;
  const { amount, completedAt } = orders[0];
  const core =
    `Робуксы за заказ на ${amount} R$ уже на вашем аккаунте Roblox — в статусе Pending. Выкупили: ${fmtDateRu(completedAt)}.\n\n` +
    `С нашей стороны всё сделано. Ускорить зачисление мы не можем. ${robuxWaitText("vy")}${pendingTimeSuffix(question)}\n\n` +
    // Без добавок: в чате WB лимит 1000 символов, и промо кодов влезает впритык.
    `Проверить: Roblox → Transactions → строка Pending Robux, там должно быть не меньше ${amount}. ` +
    `Если меньше и на балансе тоже нет — пришлите сюда скриншот Transactions, менеджер проверит.`;
  const full = `${core}\n\n${WB_CODES_UPSELL}`;
  return { text: full.length <= WB_CHAT_MESSAGE_MAX ? full : core };
}

/**
 * Защита от повтора: тот же человек спросил снова в течение 10 минут — короткий
 * ответ вместо карточки. Память процесса: после перезапуска бота в худшем
 * случае придёт полная карточка, это не страшно.
 */
const REPEAT_WINDOW_MS = 10 * 60_000;
const lastAnswered = new Map<string, number>();

export function isRepeatEtaQuestion(key: string, now: number = Date.now()): boolean {
  const prev = lastAnswered.get(key);
  lastAnswered.set(key, now);
  if (lastAnswered.size > 5000) {
    for (const [k, at] of lastAnswered) if (now - at > REPEAT_WINDOW_MS) lastAnswered.delete(k);
  }
  return prev !== undefined && now - prev < REPEAT_WINDOW_MS;
}

/** Статусы, при которых у человека есть живой (ещё не выкупленный) заказ: тогда
 *  «где робуксы» — вопрос про этот заказ, и отвечают на него штатные ветки. */
export const ACTIVE_ORDER_STATUSES: WbOrderStatus[] = ["PAYMENT_PENDING", "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"];

/** Минимальный клиент БД для выборки (Prisma `wbOrder`). */
export interface RobuxEtaDb {
  wbOrder: {
    findMany(args: unknown): Promise<Array<{ amount: number; completedAt: Date | null; robloxUsername?: string | null; wbCode?: string | null }>>;
    findFirst(args: unknown): Promise<{ createdAt: Date } | null>;
  };
}

/**
 * Заказы для таймера. `null` — таймер не к месту: выкупленного за 30 дней нет
 * или есть заказ свежее последнего выкупа, который ещё в работе.
 */
export async function loadRobuxEtaOrders(db: RobuxEtaDb, userId: string, now: Date = new Date()): Promise<RobuxEtaOrder[] | null> {
  const rows = await db.wbOrder.findMany({
    where: {
      userId,
      status: "COMPLETED",
      completedAt: { gte: new Date(now.getTime() - ROBUX_ETA_LOOKBACK_DAYS * DAY_MS) },
    },
    orderBy: { completedAt: "desc" },
    take: MAX_ORDERS,
    select: { amount: true, completedAt: true, robloxUsername: true, wbCode: true },
  });
  const orders = rows
    .filter((r) => r.completedAt != null)
    .map((r) => ({
      amount: r.amount,
      completedAt: new Date(r.completedAt as Date),
      robloxUsername: r.robloxUsername ?? null,
      wbCode: r.wbCode ?? null,
    }));
  if (orders.length === 0) return null;
  const newerActive = await db.wbOrder.findFirst({
    where: { userId, status: { in: ACTIVE_ORDER_STATUSES }, createdAt: { gt: orders[0].completedAt } },
    select: { createdAt: true },
  });
  return newerActive ? null : orders;
}

// ── Опрос «пришли ли робуксы?» (рассылка 26.10.2026) ────────────────────────
/*
 * Отправляет `scripts/broadcast-pending-check.mjs`. Кнопки отдельные от
 * самопроверки (`rbx_s_*`), чтобы ответ на опрос можно было посчитать:
 * «в Pending» и «нигде нет» дальше идут ровно туда же, что `rbx_pend`/`rbx_low`.
 */
export const SURVEY_CMD = { got: "rbx_s_got", pending: "rbx_s_pend", none: "rbx_s_none" } as const;

/** Подписи кнопок опроса — общие для TG и VK (лимит VK 40 символов). */
export function surveyButtons(amount?: number | null): { got: string; pending: string; none: string } {
  return {
    got: "✅ Уже на балансе",
    pending: amount ? `⏳ В Pending ${amount} или больше` : "⏳ В Pending, сумма заказа",
    none: "❌ Ни в Pending, ни на балансе",
  };
}

/** Текст опроса. Акцент владельца: робуксы должны быть ИЛИ в Pending, ИЛИ на балансе. */
export function robuxSurveyText(fmt: RobuxEtaFormat, amount: number): string {
  const link = fmt === "html" ? `<a href="${ROBLOX_TRANSACTIONS_URL}">roblox.com/transactions</a>` : ROBLOX_TRANSACTIONS_URL;
  return (
    `💎 ${b(fmt, `Пришли ли робуксы за заказ на ${amount} R$?`)}\n\n` +
    `Roblox сейчас держит робуксы за геймпассы в статусе Pending дольше обычного — так у всех продавцов, не только у нас.\n\n` +
    `❗️ ${b(fmt, "Важно: робуксы должны быть в одном из двух мест — в Pending или уже на балансе.")} ` +
    `Если они в Pending — всё в порядке: с нашей стороны всё сделано, на баланс их переведёт сам Roblox.\n\n` +
    `🔍 Проверьте: ${link} → строка ${b(fmt, PENDING_ROW)} (там должно быть ${amount} или больше) и баланс робуксов. ${BROWSER_ONLY_SENTENCE}\n\n` +
    `Нажмите, что видите 👇`
  );
}

// ── «Что на скриншоте?» (26.10.2026) ────────────────────────────────────────
/*
 * До 26.10 любое фото от человека с невыплаченным бонусом за отзыв считалось
 * отзывом: после опроса «проверь Pending» люди присылали скрин Transactions,
 * он уходил админам карточкой отзыва, и за него начислялись +100 R$ (YS3NU3X).
 * Теперь, если человек сам не нажимал «📸 Прислать отзыв», бот спрашивает.
 */
export const PHOTO_KIND_CMD = { review: "ph_review", pending: "ph_pend" } as const;

export const PHOTO_KIND_BUTTONS = { review: "💬 Отзыв на WB", pending: "💎 Робуксы в Pending" } as const;

/** Фото, ждущее ответа «что на нём» — живёт в памяти бота не дольше часа. */
export const PHOTO_KIND_TTL_MS = 60 * 60_000;
/** Сколько после нажатия «📸 Прислать отзыв» фото сразу считается отзывом. */
export const EXPLICIT_REVIEW_TTL_MS = 6 * 60 * 60_000;

// ── «✅ Робуксы поступили» (27.10.2026) ─────────────────────────────────────
/*
 * Владелец: подтверждение «робуксы дошли» — самое важное для нас. Кнопка стоит
 * в сообщении о выкупе, в ответе «где робуксы?», в ответе «в Pending — всё
 * в порядке» и в рассылке `scripts/broadcast-robux-confirm.mjs`. Команда та же,
 * что у ответа опроса «уже на балансе» (`rbx_s_got`): одно нажатие — одна
 * запись `OrderEvent` ROBUX_SURVEY_GOT, которую видит карточка заказа.
 */
export const ROBUX_CONFIRM = { command: SURVEY_CMD.got, label: "✅ Робуксы поступили" } as const;

/** Рассылка «нажми, когда поступят» (или если уже поступили). */
export function robuxConfirmText(fmt: RobuxEtaFormat, amount: number): string {
  return (
    `💎 ${b(fmt, `Робуксы за заказ на ${amount} R$ уже на балансе?`)}\n\n` +
    `Нажмите ${b(fmt, `«${ROBUX_CONFIRM.label}»`)}, как только они появятся на балансе Roblox — или прямо сейчас, если уже появились. ` +
    `Это очень важно для нас 🙏\n\n` +
    `Пока робуксы в ${b(fmt, "Pending")} — всё в порядке: с нашей стороны всё сделано, на баланс их переведёт сам Roblox. ` +
    `Кнопка никуда не денется — нажмите её, когда они придут.`
  );
}

/** «Не вижу робуксов» под рассылкой — ведёт на самопроверку `rbx_chk`. */
export const NO_ROBUX_SHORT_BUTTON = "🤔 Не вижу робуксов";
