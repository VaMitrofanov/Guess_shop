/**
 * Фоновые задачи, которым память бота не нужна: идут в своём процессе
 * (`worker.ts`), чтобы долгий проход не задерживал ответы клиентам.
 * Исполнитель, замки и журнал — `bots/shared/jobs.ts`.
 *
 * Куда новую задачу: спрашивает состояние диалога или ходит через аккаунт
 * поддержки — в `bot-jobs.ts`, всё остальное сюда. Задача, выключенная
 * переменной окружения, в список не попадает.
 */
import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { tally, type JobSpec } from "../shared/jobs";
import { onceADay } from "../shared/once-a-day";
import { sendAdminNotice } from "../shared/admin-notice";
import { flushAdminDigest, queueAdminDigest } from "../shared/admin-digest";
import { adminTargets } from "../shared/admin-route";
import { AWAITING_CRON_EVERY_H } from "../shared/buyer-reminders";
import { runBuyerContactSweep } from "../shared/buyer-contact-sweep";
import { checkCodeStock } from "../shared/code-stock-alert";
import { codesTick, rbxrubyTick } from "../shared/codes-bot-api";
import { runGpAutopickup } from "../shared/gp-autopickup";
import { escapeHtml, tgDeliveryOutcome, tgSend } from "../shared/notify";
import { sweepStaleWebOrders } from "../shared/order-benefits";
import { sweepOrderCards } from "../shared/order-card-live";
import { sweepPendingHolds } from "../shared/order-hold";
import { orderPinMarkupTg, syncOrderPins } from "../shared/order-pin";
import { sweepRefusedMoves, type RefusedAlertDb } from "../shared/order-status-refused";
import { runParkedKeySweep } from "../shared/parked-key";
import { runPaymentOutbox } from "../shared/payment-outbox";
import { rbxrubyTickDue } from "../shared/rbxruby-tick";
import { runRetention } from "../shared/retention";
import { screenPictureBytes } from "../shared/screen-pictures";
import { runSupportHarvest } from "../shared/support-ai-harvest";
import { runWbChatAiSweep } from "../shared/wb-chat-ai";
import { pickUpChatPasses } from "../shared/wb-chat-pass-pickup";
import { sendBuyerAnywhere } from "../shared/wb-chat-key";
import { notifyWbReconcile } from "../shared/wb-delivery-admin-notify";
import { fetchGateFeedbacks } from "../shared/wb-delivery-api";
import { wbDeliveryPass } from "../shared/wb-delivery-sync";
import { questionsAutoreplyEnabled, runWbQuestionsSweep } from "../shared/wb-questions-sweep";
import { storeReviews } from "../shared/wb-reviews-feed";
import { reconcileNoticeLine, runWbSalesReconcile } from "../shared/wb-sales-reconcile";
import { runWbTokenWatch } from "../shared/wb-token-watch";
import { runServerCheck } from "./admin/hub-system";
import { runWbMonitor } from "./admin/hub-wildberries";
import { probeAiMoney } from "./ai-budget";
import { cleanupStaleReminders, processAwaitingReminders, processReviewReminders, watchQueuedGamepassPrices } from "./crons";
import { runGpWatch } from "./gp-watch";
import { parkedKeyDeps } from "./key-sweep-deps";
import { sendNoticeStats } from "./notice-stats-report";
import { watchSite } from "./site-watch";
import { probeAnthropic } from "./support-ai-direct";
import { dailySupport } from "./support-daily";
import { sendWbMorningDigest } from "./wb-morning-digest";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const ANTHROPIC = Boolean(process.env.ANTHROPIC_API_KEY?.trim());

/** Деньги и заказы: очередь оплат, доставка WB, заморозки, карточки. */
const orderJobs = (bot: Telegraf): JobSpec[] => [
  { name: "payment-outbox", title: "Очередь оплат и новых заказов", everyMs: 15 * SECOND, firstMs: 5 * SECOND, run: runPaymentOutbox },
  ...(process.env.WB_DBS_SYNC_ENABLED === "true"
    ? [{ name: "wb-delivery", title: "Доставка WB: заказы, чат, коды, возвраты", everyMs: 5 * SECOND, firstMs: 10 * SECOND, run: () => wbDeliveryPass(db) }]
    : []),
  {
    // Безопасность траты держит assertOrderNotHeld в путях выкупа; здесь — чтобы заказ и ВЫГЛЯДЕЛ замороженным (84CR7UZ).
    name: "pending-holds", title: "Заморозка, поставленная на код до заказа", everyMs: MINUTE, firstMs: 20 * SECOND,
    run: async () => tally({ "заморожено заказов": await sweepPendingHolds(db) }),
  },
  {
    name: "order-cards", title: "Карточки заказов в беседе", everyMs: MINUTE, firstMs: 40 * SECOND,
    run: async () => tally({ "поправлено карточек": await sweepOrderCards(db) }),
  },
  {
    // Отказ пишет в журнал заказа любой процесс, админам шлёт этот проход (`order-status-strict.ts`).
    name: "refused-moves", title: "Отказы перехода статуса", everyMs: 2 * MINUTE, firstMs: 75 * SECOND,
    run: async () => tally({ "отказов отправлено": await sweepRefusedMoves(db as unknown as RefusedAlertDb, sendAdminNotice) }),
  },
  {
    name: "order-pins-tg", title: "Закреп заказа в Telegram", everyMs: 2 * MINUTE, firstMs: 90 * SECOND,
    run: async () => tally({ "обновлено закрепов": await syncTgPins(bot) }),
  },
  {
    name: "stale-web-orders", title: "Брошенные заказы сайта", everyMs: 15 * MINUTE, firstMs: 100 * SECOND, limitMs: 20 * MINUTE,
    run: async ({ signal }) => {
      const r = await sweepStaleWebOrders(Date.now(), signal);
      return tally({ "закрыто": r.swept, "скидок возвращено": r.reverted, "оказались оплачены": r.reconciled, "на ручную сверку": r.manual });
    },
  },
  {
    // Вся логика на сайте, тут только тик. Режим выключен и в работе пусто — сайт не зовём.
    name: "rbxruby", title: "Выкуп через RBXRUBY", everyMs: MINUTE, firstMs: 200 * SECOND,
    run: async () => (await rbxrubyTickDue(db)) ? rbxrubyNote(await rbxrubyTick()) : null,
  },
  {
    name: "codes-tick", title: "Коды: подарки, сообщения, напоминания", everyMs: MINUTE, firstMs: 30 * SECOND,
    run: async () => { const r = await codesTick(); return r && tally({ "подарков": r.gifts, "сообщений": r.chats, "об оплате": r.reminders ?? 0, "ждут кода": r.waiting ?? 0 }); },
  },
  { name: "code-stock", title: "Остаток кодов WB", everyMs: 30 * MINUTE, firstMs: MINUTE, run: () => checkCodeStock(db as never) },
  {
    name: "retention", title: "Чистка старых служебных записей", everyMs: 24 * HOUR, firstMs: 2 * MINUTE,
    run: async () => {
      const r = await runRetention();
      return tally({ "котировок": r.priceQuotesDeleted, "ссылок из писем": r.emailTokensDeleted, "записей журнала задач": r.jobRunsDeleted, "событий заказов старше 18 мес (не трогаем)": r.orderEventsOverdue });
    },
  },
];

/** Пассы и ключи: сами ищем, создаём и следим за ценой. */
const passJobs = (): JobSpec[] => [
  { name: "price-watch", title: "Цена принятых пассов", everyMs: 15 * MINUTE, firstMs: 2 * MINUTE, limitMs: 30 * MINUTE, run: ({ signal }) => watchQueuedGamepassPrices(signal) },
  { name: "gp-watch", title: "Готовый пасс у предполагаемого ника", everyMs: HOUR, firstMs: 70 * SECOND, limitMs: 30 * MINUTE, run: ({ signal }) => runGpWatch(signal) },
  {
    // Ник в заказе есть, а пасс так и не прислали: ищем на сумму или набор из выставленных.
    name: "gp-autopickup", title: "Автоподхват пассов по нику", everyMs: HOUR, firstMs: 4 * MINUTE, limitMs: 30 * MINUTE,
    run: async ({ signal }) => {
      const r = await runGpAutopickup(db, {
        sendBuyer: (user, message, wbCode) => sendBuyerAnywhere(db, user, message, wbCode, { picture: screenPictureBytes }),
        feed: (html) => queueAdminDigest(db, html),
      }, new Date(), signal);
      return tally({ "подхвачено пассов": r.attached, "наборов": r.sets });
    },
  },
  {
    name: "parked-keys", title: "Отложенные ключи", everyMs: HOUR, firstMs: 3 * MINUTE, limitMs: 30 * MINUTE,
    run: async ({ signal }) => {
      const r = await runParkedKeySweep(db, parkedKeyDeps, signal);
      return tally({ "сработало ключей": r.applied, "устарело": r.stale, "сдались": r.expired });
    },
  },
];

/** Клиенты: напоминания и чаты WB. */
const buyerJobs = (bot: Telegraf): JobSpec[] => [
  // Расписание напоминаний и карточка заказа считают от этого же шага.
  { name: "awaiting-reminders", title: "Напоминания «создайте геймпасс»", everyMs: AWAITING_CRON_EVERY_H * HOUR, firstMs: 45 * SECOND, run: () => processAwaitingReminders(bot) },
  { name: "reminder-cleanup", title: "Убрать отработавшие напоминания", everyMs: 15 * MINUTE, firstMs: 5 * MINUTE, run: () => cleanupStaleReminders(bot) },
  { name: "review-bonus", title: "Бонус за отзыв: напомнить и сжечь", everyMs: HOUR, firstMs: 30 * SECOND, run: processReviewReminders },
  {
    name: "buyer-contacts", title: "Обращения покупателей в «Риски»", everyMs: 3 * MINUTE, firstMs: 150 * SECOND,
    run: async () => { const r = await runBuyerContactSweep(db); return tally({ "просят отмену": r.cancel, "нужен человек": r.help }); },
  },
  {
    // Режим — `/support_mode wb on|dry|off`; выключен — проход сразу выходит.
    name: "wb-chat-ai", title: "ИИ в чатах WB", everyMs: MINUTE, firstMs: 150 * SECOND, limitMs: 20 * MINUTE,
    run: async ({ signal }) => {
      // Сначала заказы из пропущенных пассов, потом ответы: ИИ видит уже созданный заказ. Сбой добора ответам не мешает.
      const p = await pickUpChatPasses(db, Date.now(), signal).catch((e) => { console.warn("[wb-chat-pass-pickup]", e?.message ?? e); return { created: 0, refused: 0 }; });
      const r = await runWbChatAiSweep(db, Date.now(), signal);
      return tally({ "создал заказов": p.created, "пасс не подошёл": p.refused, "ответил": r.replied, "передал": r.escalated, "тест": r.dry });
    },
  },
  ...(questionsAutoreplyEnabled() ? [{
    name: "wb-questions", title: "Вопросы к карточкам WB", everyMs: 10 * MINUTE, firstMs: 5 * MINUTE,
    run: async () => {
      const r = await runWbQuestionsSweep(db);
      return tally({ "ответили": r.answered, "скрыто": r.rejected, "жалоб": r.complaints, "без шаблона": r.unknown, "не ушло": r.failed, "закрыто": r.closed });
    },
  }] : []),
  // Чаты WB и выгрузка @RobloxBank_PA; примеры из ВК собирает ВК-бот.
  { name: "ai-harvest", title: "ИИ учится на ответах операторов", everyMs: 30 * MINUTE, firstMs: 6 * MINUTE, limitMs: 30 * MINUTE, run: () => runSupportHarvest(db) },
  {
    name: "support-daily", title: "Разбор вчерашних ответов поддержки", everyMs: 30 * MINUTE, firstMs: 3 * MINUTE,
    run: () => onceADay(db, "support-daily", 7, async (now) => { await dailySupport(now); return "разобраны ответы за вчера"; }),
  },
];

/** Для админов: сверки, сводки, сторожа. */
const adminJobs = (): JobSpec[] => [
  // 01.11.2026 токен истёк молча — бот 7 часов не видел заказы DBS.
  { name: "wb-token", title: "Срок токена WB", everyMs: HOUR, firstMs: 2 * MINUTE, run: () => runWbTokenWatch() },
  {
    // В WB ходит раз в 3 часа; тик чаще, чтобы сбой не откладывал сверку на полдня.
    name: "wb-reconcile", title: "Сверка продаж WB с выдачей", everyMs: 15 * MINUTE, firstMs: 4 * MINUTE,
    run: async () => {
      const r = await runWbSalesReconcile(db);
      if (r.skipped) return null;
      notifyWbReconcile(r.fresh.map((f) => reconcileNoticeLine(f, escapeHtml)), r.fresh.length);
      return `продаж ${r.sales}, новых расхождений ${r.fresh.length}`;
    },
  },
  { name: "wb-monitor", title: "Кабинет WB: FBS, остатки, отзывы", everyMs: 15 * MINUTE, firstMs: 5 * MINUTE, run: () => runWbMonitor() },
  ...(process.env.WB_API_TOKEN ? [{
    name: "wb-reviews-feed", title: "Отзывы WB для сайта", everyMs: HOUR, firstMs: 2 * MINUTE,
    run: async () => {
      const { feedbacks } = await fetchGateFeedbacks();
      const r = await storeReviews(db as never, feedbacks);
      return tally({ "сохранено": r.stored, "на витрину": r.eligible });
    },
  }] : []),
  // Одним сообщением в день: строка-новость, по которой делать нечего, отдельно не приходит.
  { name: "admin-digest", title: "Сводка «Ленты заказов» в 09:00", everyMs: 5 * MINUTE, firstMs: MINUTE, run: () => onceADay(db, "admin-digest-day", 9, sendAdminDigest) },
  { name: "wb-morning", title: "Утренняя сводка WB", everyMs: 10 * MINUTE, firstMs: 2 * MINUTE, run: () => sendWbMorningDigest() },
  { name: "notice-report", title: "Отчёт об уведомлениях", everyMs: 10 * MINUTE, firstMs: 3 * MINUTE, run: () => sendNoticeStats() },
  { name: "server-check", title: "Оплата хостинга и размер базы", everyMs: 30 * MINUTE, firstMs: MINUTE, run: () => runServerCheck() },
  { name: "site-watch", title: "Отвечает ли сайт", everyMs: MINUTE, firstMs: 25 * SECOND, run: () => watchSite() },
  // Баланс ИИ пуст — пробуем копеечным вызовом, пополнили — скажем сами.
  ...(ANTHROPIC ? [{ name: "ai-money", title: "Баланс ИИ, пока он пуст", everyMs: 20 * MINUTE, firstMs: 90 * SECOND, run: () => probeAiMoney(probeAnthropic) }] : []),
];

export function workerJobs(bot: Telegraf): JobSpec[] {
  return [...orderJobs(bot), ...passJobs(), ...buyerJobs(bot), ...adminJobs()];
}

/** «ждём пасс → в очереди → выкуплен» правится на месте. */
const syncTgPins = (bot: Telegraf) => syncOrderPins(db, "TG", async (pin, text) => {
  try {
    await bot.telegram.editMessageText(pin.chatId, pin.messageId, undefined, text, { parse_mode: "HTML", reply_markup: orderPinMarkupTg(pin.next, pin.code) as never });
    return {};
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/message is not modified/i.test(msg)) return {};
    // Сообщение удалено или бот заблокирован — стадию двигаем, чтобы не биться вечно.
    if (/message to edit not found|chat not found|bot was blocked|user is deactivated|MESSAGE_ID_INVALID/i.test(msg)) {
      console.warn(`[order-pin] TG ${pin.code}: закреп недоступен (${msg.slice(0, 80)})`);
      return {};
    }
    throw err;
  }
});

/** Ответ сайта одинаков минутами: говорим, только когда он поменялся. */
let rbxrubyLast = "";
function rbxrubyNote(answer: Record<string, unknown> | null): string | null {
  if (!answer || answer.mode === "off") return null;
  const line = JSON.stringify(answer);
  if (line === rbxrubyLast) return null;
  rbxrubyLast = line;
  return line;
}

async function sendAdminDigest(): Promise<string | null> {
  const lines = await flushAdminDigest(db as never, async (text) => {
    const targets = await adminTargets("feed", { loud: false });
    const results = await Promise.allSettled(targets.map((t) => tgSend(t.chatId, text, { parse_mode: "HTML", ...t.extra })));
    return results.some((r) => r.status === "fulfilled" && tgDeliveryOutcome(r.value) === "delivered");
  });
  return tally({ "строк в сводке": lines });
}
