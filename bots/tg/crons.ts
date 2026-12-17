import { queueAdminDigest } from "../shared/admin-digest";
/**
 * Periodic background jobs for the Telegram bot.
 * Called from bot.ts after bot.launch().
 */

import { reminderHelp } from "../shared/support-autonomy";
import { Markup, type Telegraf } from "telegraf";
import { db } from "../shared/db";
import { CB, ADMIN_IDS, notifyUserHurdle } from "../shared/admin";
import { sweepSilentIntakes, type IntakeSweepDb } from "../shared/support-intake";
import { tgDeliveryOutcome, tgSend, vkSend, stripHtml } from "../shared/notify";
import { REVIEW_BONUS_AMOUNT, REVIEW_BONUS_EXPIRY_DAYS } from "../shared/review-eligibility";
import { startAutoWorkers } from "./auto-workers";
import { startPaymentOutboxWorker } from "../shared/payment-outbox";
import { sweepStaleWebOrders } from "../shared/order-benefits";
import { NOT_HELD, sweepPendingHolds } from "../shared/order-hold";
import { runRetention } from "../shared/retention";
import { startWbDeliveryWorker } from "../shared/wb-delivery-sync";
import { getGamepassDetails } from "../shared/roblox";
import { expectedGamepassPrice } from "../shared/gamepass-plan";
import { formatAdminNotice, orderRef } from "../shared/notify-format";
import { priceWatchFlagged, priceWatchTargets, type PriceWatchPart } from "../shared/queued-price-watch";
import { healPassByKey, passBrokenText, type HealOutcome } from "../shared/pass-self-heal";
import { notifyBuyerViaWbChat, wbChatGamepassNudgeMessage } from "../shared/wb-chat-notify";
import { vkDialogLink } from "../shared/vk-links";
import { adminTargets } from "../shared/admin-route";
import { sweepRefusedMoves, type RefusedAlertDb } from "../shared/order-status-refused";
import { isBuyerQuietHourMsk } from "../shared/quiet-hours";
import { AWAITING_CRON_EVERY_H, AWAITING_MAX_AGE_DAYS, AWAITING_SCHEDULE, dueReminderFilters } from "../shared/buyer-reminders";

// Одно место правды о бонусе — review-eligibility.ts (Ф3, 2026-07-12).
const BONUS_AMOUNT = REVIEW_BONUS_AMOUNT;
const EXPIRY_DAYS = REVIEW_BONUS_EXPIRY_DAYS;
// reviewReminderLevel is incremented each time we send a reminder (1–4)
const REMINDER_SCHEDULE: Array<{ level: number; dayThreshold: number }> = [
  { level: 1, dayThreshold: 7  },
  { level: 2, dayThreshold: 14 },
  { level: 3, dayThreshold: 21 },
  { level: 4, dayThreshold: 27 },
];

async function processReviewReminders(bot: Telegraf): Promise<void> {
  const now = Date.now();

  const users = await db.user.findMany({
    where: { reviewBonusGrantedAt: { not: null } },
    select: {
      id:                  true,
      tgId:                true,
      vkId:                true,
      balance:             true,
      reviewBonusGrantedAt: true,
      reviewReminderLevel: true,
    },
  });

  for (const user of users) {
    const grantedMs  = new Date(user.reviewBonusGrantedAt!).getTime();
    const daysSince  = (now - grantedMs) / 86_400_000;
    const expiryDate = new Date(grantedMs + EXPIRY_DAYS * 86_400_000);

    // ── Expire after 30 days ──────────────────────────────────────────────
    if (daysSince >= EXPIRY_DAYS) {
      await db.user.update({
        where: { id: user.id },
        data: {
          balance:              { decrement: Math.min(BONUS_AMOUNT, user.balance) },
          reviewBonusGrantedAt: null,
          reviewReminderLevel:  0,
        },
      });

      const expiredMsg =
        `⏰ <b>Срок бонуса истёк.</b>\n\n` +
        `Ваш бонус <b>${BONUS_AMOUNT} R$</b> за отзыв сгорел (действовал ${EXPIRY_DAYS} дней).\n\n` +
        `Купить робуксы напрямую можно в любое время:`;
      if (user.tgId) {
        try {
          await bot.telegram.sendMessage(user.tgId, expiredMsg, {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([[Markup.button.callback("💎 Купить напрямую", CB.startDirect)]]),
          });
        } catch { /* user may have blocked the bot */ }
      } else if (user.vkId) {
        // VK users used to lose the bonus silently — at least tell them.
        await vkSend(user.vkId, stripHtml(expiredMsg) + "\nНапишите «Начать» — покажу меню с кнопкой «💎 Купить напрямую».");
      }
      continue;
    }

    // ── Send scheduled reminders ──────────────────────────────────────────
    const scheduledLevel = REMINDER_SCHEDULE.filter(r => daysSince >= r.dayThreshold).at(-1);
    if (!scheduledLevel || scheduledLevel.level <= user.reviewReminderLevel) continue;

    const newLevel  = scheduledLevel.level;
    const daysLeft  = Math.ceil((expiryDate.getTime() - now) / 86_400_000);
    const expiryStr = expiryDate.toLocaleDateString("ru-RU", {
      day: "numeric", month: "long", timeZone: "Europe/Moscow",
    });

    let msg: string;
    if (newLevel === 4) {
      msg =
        `🚨 <b>Бонус сгорает через 3 дня!</b>\n\n` +
        `У вас есть <b>${BONUS_AMOUNT} R$</b> на счёту — они действуют до <b>${expiryStr}</b>.\n\n` +
        `Бонус автоматически добавится к следующей прямой покупке в боте или на robloxbank.ru. Отдельно он не выдаётся и к покупке на WB не применяется.`;
    } else {
      msg =
        `💰 <b>Напоминание: у вас есть бонус ${BONUS_AMOUNT} R$!</b>\n\n` +
        `Бонус за отзыв действует ещё <b>${daysLeft} ${daysWord(daysLeft)}</b> — до ${expiryStr}.\n\n` +
        `Он автоматически добавится к следующей прямой покупке в боте или на robloxbank.ru. Отдельно бонус не выдаётся и к покупке на WB не применяется.`;
    }

    await db.user.update({
      where: { id: user.id },
      data:  { reviewReminderLevel: newLevel },
    });

    if (user.tgId) {
      try {
        await bot.telegram.sendMessage(user.tgId, msg, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([[Markup.button.callback("💎 Купить напрямую", CB.startDirect)]]),
        });
      } catch { }
    } else if (user.vkId) {
      await vkSend(user.vkId, stripHtml(msg) + "\nНапишите «Начать» — покажу меню с кнопкой «💎 Купить напрямую».");
    }
  }
}

function daysWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return "дня";
  return "дней";
}

/* ── WB code stock alerts ─────────────────────────────────────────────────────
   Checks available WB codes per denomination every 30 min. When a denomination
   drops to LOW_THRESHOLD or CRITICAL_THRESHOLD, sends a one-time alert to
   admins. Resets when stock goes back above the threshold.
   ───────────────────────────────────────────────────────────────────────── */

const LOW_THRESHOLD      = 10;
const CRITICAL_THRESHOLD = 3;

const lastAlertLevel = new Map<number, "low" | "critical" | null>();

async function checkWbCodeStock(): Promise<void> {
  const groups = await db.wbCode.groupBy({
      by: ["denomination"],
      where: { status: "AVAILABLE", isTest: false },
      _count: { _all: true },
    });

  const stockMap = new Map<number, number>();
  for (const g of groups) {
    stockMap.set(g.denomination, typeof g._count === "number" ? g._count : g._count._all);
  }

  // Also check denominations that have 0 available (not in groupBy result)
  const allDenoms: { denomination: number }[] = await db.wbCode.findMany({
    distinct: ["denomination"],
    where: { isTest: false },
    select: { denomination: true },
  });
  for (const d of allDenoms) {
    if (!stockMap.has(d.denomination)) stockMap.set(d.denomination, 0);
  }

  const alerts: string[] = [];

  for (const [denom, available] of stockMap) {
    const prev = lastAlertLevel.get(denom) ?? null;

    if (available <= CRITICAL_THRESHOLD) {
      if (prev !== "critical") {
        alerts.push(
          available === 0
            ? `🔴 <b>${denom} R$</b> — закончились!`
            : `🔴 <b>${denom} R$</b> — осталось <b>${available}</b> шт (критично)`
        );
        lastAlertLevel.set(denom, "critical");
      }
    } else if (available <= LOW_THRESHOLD) {
      if (prev !== "low" && prev !== "critical") {
        alerts.push(`🟡 <b>${denom} R$</b> — осталось <b>${available}</b> шт`);
        lastAlertLevel.set(denom, "low");
      }
    } else {
      if (prev != null) lastAlertLevel.set(denom, null);
    }
  }

  if (alerts.length === 0) return;

  const msg =
    `📦 <b>Остаток карточек WB</b>\n\n` +
    alerts.join("\n") +
    `\n\n<i>Пополните запас в админке (Коды → загрузить CSV).</i>`;

  const targets = await adminTargets("system", { loud: true });
  await Promise.allSettled(targets.map((t) => tgSend(t.chatId, msg, t.extra)));
}

/* ── AWAITING_GAMEPASS reminders ──────────────────────────────────────────────
   Users who activated a code but haven't created a gamepass yet. Progressive
   nudges at 3h, 24h, 72h and — с 12.09.2026 — на седьмые сутки. No order
   deletion — just reminders.

   Четвёртое касание появилось потому, что после 72 часов бот замолкал
   НАВСЕГДА: 119 оплаченных заказов на 96 000 R$ ждут геймпасс, 105 из них
   старше недели. Это не брошенные корзины — деньги за них получены, и обе
   заявки на возврат, которые мы видели, пришли из этого хвоста.

   Два предохранителя. `AWAITING_MAX_AGE_DAYS`: писать человеку через месяц
   «ваш заказ ждёт» — не забота, а неожиданность, поэтому седьмое напоминание
   не догоняет то, что успело состариться. `AWAITING_BATCH`: в момент выкатки
   под условие подпадает весь накопленный хвост разом, а сотня сообщений в
   минуту — это не рассылка, это инцидент.
   ───────────────────────────────────────────────────────────────────────── */

// Расписание (3 ч, 24 ч, 72 ч, 7 сут) и предел 30 дней — `bots/shared/buyer-reminders.ts`:
// по ним же карточка заказа показывает «бот сам напомнит через …» (14.12.2026).
const AWAITING_BATCH = 10;

function buildReminderMsg(level: number, guideUrl: string): string {
  if (level === 1) {
    return (
      `👋 Привет! Чтобы получить робуксы, осталось совсем немного:\n\n` +
      `1. Создайте геймпасс на Roblox (по инструкции — 5 минут)\n` +
      `2. Найдите его по нику на сайте\n` +
      `3. Подтвердите — и мы выкупим!\n\n` +
      `📖 <a href="${guideUrl}">Открыть инструкцию</a>`
    );
  }
  if (level === 2) {
    return (
      `Напоминаю — геймпасс ещё не создан. Пока заказ не оформлен, робуксы не придут.\n\n` +
      `Всё просто: создайте геймпасс → найдите по нику → готово 🙌\n\n` +
      `📖 <a href="${guideUrl}">Открыть инструкцию</a>`
    );
  }
  if (level === 3) {
    return (
      `Последнее напоминание: геймпасс всё ещё ждёт создания.\n` +
      `Если нужна помощь — напишите, поможем разобраться 💬\n\n` +
      `📖 <a href="${guideUrl}">Открыть инструкцию</a>`
    );
  }
  /* Неделя. Инструкцию человек уже видел трижды — четвёртый раз она не
     сработает. Единственное, что здесь ещё может помочь, — живой человек,
     поэтому предложение написать стоит первым, а ссылка последней. */
  return (
    `Ваши робуксы всё ещё за вами — заказ открыт и не сгорает ⏳\n\n` +
    `Обычно люди застревают на одном шаге: создать геймпасс в Roblox. ` +
    `Если дело в нём — напишите сюда «помогите», проведу по шагам, это пара минут.\n\n` +
    `📖 <a href="${guideUrl}">Или открыть инструкцию самому</a>`
  );
}

function buildReminderMsgPlain(level: number, guideUrl: string): string {
  if (level === 1) {
    return (
      `👋 Привет! Чтобы получить робуксы, осталось совсем немного:\n\n` +
      `1. Создайте геймпасс на Roblox (по инструкции — 5 минут)\n` +
      `2. Найдите его по нику на сайте\n` +
      `3. Подтвердите — и мы выкупим!\n\n` +
      `📖 Инструкция: ${guideUrl}`
    );
  }
  if (level === 2) {
    return (
      `Напоминаю — геймпасс ещё не создан. Пока заказ не оформлен, робуксы не придут.\n\n` +
      `Всё просто: создайте геймпасс → найдите по нику → готово 🙌\n\n` +
      `📖 Инструкция: ${guideUrl}`
    );
  }
  if (level === 3) {
    return (
      `Последнее напоминание: геймпасс всё ещё ждёт создания.\n` +
      `Если нужна помощь — напишите, поможем разобраться 💬\n\n` +
      `📖 Инструкция: ${guideUrl}`
    );
  }
  return (
    `Ваши робуксы всё ещё за вами — заказ открыт и не сгорает ⏳\n\n` +
    `Обычно люди застревают на одном шаге: создать геймпасс в Roblox. ` +
    `Если дело в нём — напишите сюда «помогите», проведу по шагам, это пара минут.\n\n` +
    `📖 Или открыть инструкцию самому: ${guideUrl}`
  );
}

const REMINDER_MSG_EVENT = "REMINDER_MSG";

/**
 * 🧹 Бот убирает свои устаревшие напоминания (15.11.2026): пасс пришёл, а в чате
 * висят «создай геймпасс». Заказ ушёл из AWAITING_GAMEPASS — удаляем их.
 * Telegram даёт удалять только 48 ч, старше — просто помечаем, что разобрали.
 */
async function cleanupStaleReminders(bot: Telegraf): Promise<void> {
  const since = new Date(Date.now() - 48 * 3600_000);
  const orders = await db.wbOrder.findMany({
    where: { remindersSent: { gt: 0 }, status: { not: "AWAITING_GAMEPASS" }, updatedAt: { gte: since } },
    select: { id: true },
    take: 100,
  });
  if (!orders.length) return;
  const events = await db.orderEvent.findMany({
    where: { orderId: { in: orders.map((o) => o.id) }, type: REMINDER_MSG_EVENT, createdAt: { gte: since } },
    select: { id: true, payload: true },
  });
  for (const e of events) {
    const p = (e.payload ?? {}) as { chatId?: string; messageId?: number; cleaned?: boolean };
    if (p.cleaned || !p.chatId || !p.messageId) continue;
    await bot.telegram.deleteMessage(p.chatId, p.messageId).catch(() => undefined);
    await db.orderEvent.update({ where: { id: e.id }, data: { payload: { ...p, cleaned: true } } }).catch(() => undefined);
  }
}

// 🌙 Тихие часы — `bots/shared/quiet-hours.ts`.
async function processAwaitingReminders(bot: Telegraf): Promise<void> {
  const now = Date.now();
  if (isBuyerQuietHourMsk(now)) return;

  const orders = await db.wbOrder.findMany({
    where: {
      status: "AWAITING_GAMEPASS",
      remindersSent: { lt: AWAITING_SCHEDULE.length },
      isTest: false,
      createdAt: { gte: new Date(now - AWAITING_MAX_AGE_DAYS * 86_400_000) },
      // ❄️ Замороженный заказ мы решили НЕ выполнять: «создай геймпасс» ему —
      // обещание того, чего не будет. Тот же предикат, что у всех очередей.
      ...NOT_HELD,
      // Только те, кому пора (14.12.2026): раньше пачку из 10 старейших целиком
      // занимали ждущие седьмых суток и недоставляемые, свежие не получали ничего.
      AND: [{ OR: dueReminderFilters(now) }],
    },
    include: {
      user: { select: { tgId: true, vkId: true } },
    },
    // Свежие — первыми: первое напоминание через 3 ч важнее всего, а старый
    // недоставляемый (уровень откатывается) не держит пачку каждый проход.
    orderBy: { createdAt: "desc" },
    take: AWAITING_BATCH,
  });

  for (const order of orders) {
    const ageHours = (now - new Date(order.createdAt).getTime()) / 3_600_000;
    const scheduled = AWAITING_SCHEDULE.find(
      s => s.sent === order.remindersSent && ageHours >= s.hoursThreshold
    );
    if (!scheduled) continue;

    const recent = await db.aiSupportLog.findMany({
      where: { orderCode: order.wbCode, mode: "on", createdAt: { gte: new Date(now - 86400000) } },
      orderBy: { createdAt: "desc" }, take: 6,
      select: { action: true, question: true, answer: true, createdAt: true, category: true, channel: true },
    }).catch(() => []);
    if (recent.some(r => now - +r.createdAt < 2 * 3600000) || recent[0]?.action === "escalate") continue;
    const newLevel = order.remindersSent + 1;
    const help = reminderHelp({ recent, nick: order.robloxUsername, level: newLevel });
    const guideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}`;

    // Клейм уровня атомарно И со статус-гардом: пока цикл шёл (последовательные
    // await), заказ мог уехать в PENDING через one-tap сайта — «создай геймпасс»
    // после оформленного заказа выглядит как бред бота (кейс 3K1X0AB 06.07).
    const claimed = await db.wbOrder.updateMany({
      where: { id: order.id, status: "AWAITING_GAMEPASS", remindersSent: order.remindersSent, ...NOT_HELD },
      data: { remindersSent: newLevel },
    });
    if (claimed.count === 0) continue;

    // Доставка. delivered=false (VK 901 «юзер не писал сообществу» и т.п.) —
    // возвращаем уровень: иначе все 3 напоминания молча сгорают в никуда, и
    // юзер, так и не открывший диалог, не получит ни одного.
    let delivered = false;
    if (order.user.tgId) {
      try {
        const extra: Record<string, unknown> = {
          parse_mode: "HTML",
          disable_web_page_preview: true,
        };
        if (newLevel >= 3) {
          extra.reply_markup = {
            inline_keyboard: [
              [{ text: "📖 ОТКРЫТЬ ИНСТРУКЦИЮ", url: guideUrl }],
              [{ text: "🔎 Ввести ник Roblox", callback_data: "find_gp" }],
            ],
          };
        } else {
          extra.reply_markup = {
            inline_keyboard: [
              [{ text: "📖 ОТКРЫТЬ ИНСТРУКЦИЮ", url: guideUrl }],
            ],
          };
        }
        const sentMsg = await bot.telegram.sendMessage(
          order.user.tgId,
          help ?? buildReminderMsg(newLevel, guideUrl),
          extra,
        );
        delivered = true;
        // Запомнить, чтобы убрать, когда заказ уйдёт дальше (`cleanupStaleReminders`).
        await db.orderEvent.create({
          data: {
            orderId: order.id,
            type: REMINDER_MSG_EVENT,
            idempotencyKey: `${REMINDER_MSG_EVENT}:${order.id}:${newLevel}:${sentMsg.message_id}`,
            payload: { chatId: String(order.user.tgId), messageId: sentMsg.message_id, level: newLevel },
          },
        }).catch(() => undefined);
      } catch { }
    } else if (order.user.vkId) {
      try {
        delivered = await vkSend(order.user.vkId, help ? help + "\n" + guideUrl : buildReminderMsgPlain(newLevel, guideUrl));
      } catch { }
    }

    /* Ни TG, ни VK не взяли — последняя дверь к покупателю DBS: чат WB, тот
       самый, которым ему пришла ссылка на гейт. Без этого откат уровня ниже
       превращался в вечный цикл: 18 из 20 застрявших заказов на 11.09.2026
       стояли с `remindersSent = 0`, старейший — 26 дней, и не видел их никто. */
    if (!delivered && order.orderSource === "WB_DBS") {
      const viaChat = await notifyBuyerViaWbChat(
        db as never,
        order.wbCode,
        help ? help + "\nОткройте инструкцию из сообщения о заказе." : wbChatGamepassNudgeMessage(order.amount, guideUrl, newLevel),
        { skipIfClaimOpen: true },
      ).catch(() => ({ sent: false as const, reason: "send_failed" as const }));
      if (viaChat.sent) {
        delivered = true;
        console.log(`[reminders] ${order.wbCode}: напоминание ${newLevel} ушло в чат WB (TG/VK отказали)`);
      }
    }

    if (!delivered) {
      await db.wbOrder.updateMany({
        where: { id: order.id, remindersSent: newLevel },
        data: { remindersSent: order.remindersSent },
      }).catch(() => {});
    }
  }
}

/* ── Robux unlock pushes — СНЯТЫ 23.10.2026 ─────────────────────────────────
   Пуши дня 5 («уже могли разблокироваться») и дня 7 («точно разблокированы»)
   обещали то, чего мы не знаем: срок Pending решает Roblox. Люди не видели
   робуксов и шли в поддержку. Теперь бот отвечает таймером на вопрос «где
   робуксы?» (`bots/shared/robux-eta.ts`). Колонка `robuxUnlockRemindLevel`
   в базе осталась, но больше не пишется.
   ───────────────────────────────────────────────────────────────────────── */

/* ── Stale purchase-batch sweeper ─────────────────────────────────────────────
   «Выкупить всё» в TWA пишет батч прогрессивно (start → item → finish). Если
   TWA закрыли до finish (типично: пачка кончилась → менеджер ушёл менять
   cookie-аккаунт), отчёт раньше терялся. Свипер финализирует батчи с
   finishedAt=null старше 15 мин по фактически записанным item'ам и досылает
   отчёт админам с пометкой «восстановлен».
   ───────────────────────────────────────────────────────────────────────── */

const STALE_BATCH_MIN = 15;

interface SweptBatchItem { orderId: string; nick: string; wbCode: string; gross: number; ok: boolean; reason?: string }

async function sweepStalePurchaseBatches(): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_BATCH_MIN * 60_000);
  const stale = await db.purchaseBatch.findMany({
    where: { finishedAt: null, startedAt: { lt: cutoff } },
    take: 10,
  });

  for (const batch of stale) {
    const items = (Array.isArray(batch.items) ? batch.items : []) as unknown as SweptBatchItem[];
    const okCount = items.filter((i) => i.ok).length;
    const failCount = items.length - okCount;
    const totalGross = items.filter((i) => i.ok).reduce((s, i) => s + (Number(i.gross) || 0), 0);

    await db.purchaseBatch.update({
      where: { id: batch.id },
      data: { finishedAt: new Date(), okCount, failCount, totalGross },
    });

    const lines = items.slice(0, 40).map((it) => {
      const mark = it.ok ? "✅" : "❌";
      const tail = it.ok ? `− ${it.gross.toLocaleString("ru-RU")} R$` : (it.reason ?? "ошибка");
      return `${mark} ${it.nick} · ${it.wbCode} · ${tail}`;
    });
    const more = items.length > 40 ? `\n…и ещё ${items.length - 40}` : "";
    const msg =
      `🧾 <b>Выкуп пачки завершён</b> <i>(отчёт восстановлен — TWA закрылась до финиша)</i>\n` +
      `Аккаунт: <b>${batch.accountName ?? "—"}</b>\n` +
      `Успешно: <b>${okCount}</b> · Ошибок: <b>${failCount}</b>\n` +
      `Списано: <b>${totalGross.toLocaleString("ru-RU")} R$</b> (грязных)\n\n` +
      (lines.length > 0 ? lines.join("\n") + more : "<i>покупки записаться не успели</i>");

    const targets = await adminTargets("buyout", { loud: false });
    await Promise.allSettled(targets.map((t) => tgSend(t.chatId, msg, t.extra)));
    console.log(`[BatchSweeper] финализирован осиротевший батч ${batch.id}: ok=${okCount} fail=${failCount}`);
  }
}

/**
 * Сторож цены уже принятого пасса.
 *
 * Заявка проверяет пасс на входе, прайс-гард — в момент покупки, но между ними
 * стоит очередь выкупа, и в ней заказ живёт часами. Цену пасса можно поднять в
 * любую минуту: заказ на 200 R$ так и превратился бы в списание 715 R$, если бы
 * админ не заметил глазами (DIR-39544969, 08.09.2026). Выкуп сейчас ручной,
 * значит между приёмом и покупкой нет ни одной автоматической проверки — этот
 * проход её и добавляет.
 *
 * Помечаем ОДИН раз на пасс: строка в заметке одновременно и след для админа,
 * и защита от повторного алерта каждые пятнадцать минут.
 *
 * С чем сверять цену — решает `queued-price-watch.ts`: у разбитого заказа
 * эталон это номинал ЧАСТИ, а не заказа.
 */
/** Прогон сторожа идёт до минуты на заказ, если чиним пасс (паузы проверки) — без наложений. */
let priceWatchRunning = false;

async function watchQueuedGamepassPrices(): Promise<void> {
  if (priceWatchRunning) return;
  priceWatchRunning = true;
  try {
    await watchQueuedGamepassPricesOnce();
  } finally {
    priceWatchRunning = false;
  }
}

async function watchQueuedGamepassPricesOnce(): Promise<void> {
  const orders = await db.wbOrder.findMany({
    where: {
      isTest: false,
      status: { in: ["PENDING", "IN_PROGRESS"] },
      heldAt: null,
      OR: [{ gamepassId: { not: null } }, { splitGamepasses: { some: {} } }],
    },
    select: {
      id: true, wbCode: true, amount: true, gamepassId: true, adminNote: true, robloxUsername: true, userId: true,
      pendingAt: true,
      user: { select: { tgId: true, vkId: true } },
      splitGamepasses: {
        select: { gamepassId: true, amount: true, purchasedAt: true, position: true },
        orderBy: { position: "asc" },
      },
    },
    orderBy: { pendingAt: "asc" },
    take: 60,
  });

  type Watched = {
    id: string; wbCode: string; amount: number; gamepassId: string | null; adminNote: string | null;
    robloxUsername: string | null; userId: string | null; user: { tgId: string | null; vkId: string | null } | null;
    pendingAt: Date | null;
    splitGamepasses: PriceWatchPart[];
  };
  for (const order of orders as Watched[]) {
    let note = order.adminNote ?? "";
    // Всё проверили и всё в порядке — повод для «12 часов, всё в порядке».
    // Проверять нечего (все части уже выкуплены) — тоже не повод: пасса «на месте» нет.
    const targets = priceWatchTargets(order);
    let allOk = targets.length > 0;

    for (const target of targets) {
      if (priceWatchFlagged(note, target.gamepassId)) { allOk = false; continue; }

      const pass = await getGamepassDetails(target.gamepassId).catch(() => null);
      // Roblox молчит — это не повод обвинять покупателя.
      if (!pass || pass.validationSkipped) { allOk = false; continue; }

      const expected = expectedGamepassPrice(target.amount);
      const priceBad = Math.abs(pass.price - expected) > 2;
      if (pass.isActive && !priceBad) continue;
      allOk = false;

      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const scope = target.partLabel ? ` (${target.partLabel}, номинал ${target.amount} R$)` : "";
      const kind = pass.isActive ? "price" as const : "off_sale" as const;

      // Ключ от аккаунта у нас — чиним сами (13.12.2026), и пасс, который
      // делали мы, и пасс клиента: ключ даёт право на геймпассы всего аккаунта.
      const heal: HealOutcome = await healPassByKey(db as unknown as Parameters<typeof healPassByKey>[0], {
        orderId: order.id, userId: order.userId, nick: order.robloxUsername, gamepassId: target.gamepassId, price: expected,
      }).catch(() => "failed" as const);
      if (heal === "healed") {
        const healedLine = `[ПАСС-ПОЧИНЕН ${stamp}] пасс ${target.gamepassId}${scope}: ${kind === "off_sale" ? "снова в продаже" : `цена ${pass.price} → ${expected} R$`} — ключом клиента, сами`;
        note = (note ? `${note}\n${healedLine}` : healedLine).slice(-2000);
        await db.wbOrder.update({ where: { id: order.id }, data: { adminNote: note } }).catch(() => {});
        // Клиенту — ничего (владелец, 13.12.2026: «уведомляем по готовности,
        // не каждый шаг — это путает»). Он узнает о выкупе, а не о починке.
        await queueAdminDigest(db, `<code>${order.wbCode}</code> · ${kind === "off_sale" ? "вернули в продажу" : "восстановили цену"} · ${expected} R$`);
        continue;
      }

      const line = !pass.isActive
        ? `[ПАСС-СНЯТ ${stamp}] пасс ${target.gamepassId}${scope} снят с продажи после приёма заказа`
        : `[ЦЕНА-ИЗМЕНИЛАСЬ ${stamp}] пасс ${target.gamepassId}${scope}: ${pass.price} R$ вместо ${expected} R$ — выкупать нельзя`;
      // Ключа нет (или не вышло) — клиенту одно сообщение, что поправить.
      const told = await notifyOrderBuyer(order.user, passBrokenText(kind, { price: expected, was: pass.price || null }));

      note = (note ? `${note}\n${line}` : line).slice(-2000);
      await db.wbOrder.update({
        where: { id: order.id },
        data: { adminNote: note },
      }).catch(() => {});

      const partLine = target.partLabel
        ? `🧩 Разбивка: ${target.partLabel} · номинал <b>${target.amount} R$</b>`
        : null;
      const text = formatAdminNotice({
        marker: "urgent",
        zone: "ВЫКУП",
        title: pass.isActive ? "цену пасса подменили ПОСЛЕ приёма" : "пасс сняли с продажи после приёма",
        lines: [
          orderRef({ code: order.wbCode, denomination: order.amount }, [order.robloxUsername ?? "—"]),
          partLine,
          pass.isActive
            ? `🎫 Пасс <code>${target.gamepassId}</code>: <b>${pass.price} R$</b> вместо <b>${expected} R$</b>`
            : `🎫 Пасс <code>${target.gamepassId}</code> больше не продаётся`,
        ],
        next: told
          ? `не выкупать — клиенту написали, что поправить${heal === "failed" ? " (ключом починить не вышло)" : ""}`
          : "не выкупать — написать покупателю или отклонить заказ",
      });
      const targets = await adminTargets("action", { loud: true, urgent: true });
      await Promise.allSettled(targets.map((t) => tgSend(t.chatId, text, t.extra)));
    }

    // 12 часов в очереди, пасс проверен и в порядке — одно спокойное сообщение
    // (13.12.2026, стр. 3 ревью). Один раз на заказ: событие в журнале заказа.
    // Окно 12–36 ч: после выката не пишем разом всем, кто стоит в очереди давно.
    const queuedMs = order.pendingAt ? Date.now() - new Date(order.pendingAt).getTime() : 0;
    if (allOk && queuedMs >= 12 * 3600_000 && queuedMs < 36 * 3600_000 && order.user && !isBuyerQuietHourMsk()) {
      await reassureOnce(order);
    }
  }
}

/** «Заказ в работе, всё в порядке» — ровно один раз на заказ. */
async function reassureOnce(order: { id: string; robloxUsername: string | null; user: { tgId: string | null; vkId: string | null } | null }): Promise<void> {
  try {
    await db.orderEvent.create({
      data: { orderId: order.id, type: "BUYER_REASSURED_12H", idempotencyKey: `buyer-reassured-12h:${order.id}`, payload: { at: new Date().toISOString() } },
    });
  } catch {
    return; // уже писали (уникальный ключ) или база не ответила — молчим
  }
  const nick = order.robloxUsername ? ` (${order.robloxUsername})` : "";
  await notifyOrderBuyer(
    order.user,
    `✅ <b>Заказ в работе, всё в порядке</b>${nick}: геймпасс на месте и в продаже. Выкупим — сразу напишем.`,
  );
}

/** Написать покупателю заказа в его бот (TG или ВК). `true` — доставлено. */
async function notifyOrderBuyer(user: { tgId: string | null; vkId: string | null } | null, html: string): Promise<boolean> {
  if (user?.tgId) {
    const res = await tgSend(user.tgId, html, { parse_mode: "HTML" }).catch(() => null);
    return res ? tgDeliveryOutcome(res) === "delivered" : false;
  }
  if (user?.vkId) return Boolean(await vkSend(user.vkId, stripHtml(html)).catch(() => false));
  return false;
}

export function startReviewReminderCron(bot: Telegraf): void {
  // Run once shortly after startup, then every hour
  setTimeout(() => {
    processReviewReminders(bot).catch(err =>
      console.error("[ReviewReminder] error:", err)
    );
  }, 30_000); // 30 s after boot

  setInterval(() => {
    processReviewReminders(bot).catch(err =>
      console.error("[ReviewReminder] error:", err)
    );
  }, 60 * 60 * 1000); // every 1 hour

  // WB stock alert — check every 30 minutes
  setTimeout(() => {
    checkWbCodeStock().catch(err =>
      console.error("[StockAlert] error:", err)
    );
  }, 60_000); // 1 min after boot

  setInterval(() => {
    checkWbCodeStock().catch(err =>
      console.error("[StockAlert] error:", err)
    );
  }, 30 * 60 * 1000); // every 30 min

  // AWAITING_GAMEPASS reminders — check every 2 hours
  setTimeout(() => {
    processAwaitingReminders(bot).catch(err =>
      console.error("[AwaitingReminder] error:", err)
    );
  }, 45_000); // 45 s after boot

  setInterval(() => {
    processAwaitingReminders(bot).catch(err =>
      console.error("[AwaitingReminder] error:", err)
    );
  }, AWAITING_CRON_EVERY_H * 60 * 60 * 1000); // every 2 hours — расписание и карточка считают от этого

  // 🧹 Убрать напоминания «создай пасс» у заказов, которые ушли дальше — раз в 15 минут.
  setInterval(() => {
    cleanupStaleReminders(bot).catch(err => console.error("[ReminderCleanup] error:", err));
  }, 15 * 60 * 1000);

  // Сторож цены принятого пасса — каждые 15 минут
  setTimeout(() => {
    watchQueuedGamepassPrices().catch(err =>
      console.error("[GpPriceWatch] error:", err)
    );
  }, 120_000); // 2 мин после старта

  setInterval(() => {
    watchQueuedGamepassPrices().catch(err =>
      console.error("[GpPriceWatch] error:", err)
    );
  }, 15 * 60 * 1000);

  // Stale purchase-batch sweeper — every 10 min
  setTimeout(() => {
    sweepStalePurchaseBatches().catch(err =>
      console.error("[BatchSweeper] error:", err)
    );
  }, 90_000); // 1.5 min after boot

  setInterval(() => {
    sweepStalePurchaseBatches().catch(err =>
      console.error("[BatchSweeper] error:", err)
    );
  }, 10 * 60 * 1000); // every 10 min

  // Брошенные web-заказы: GetState → при необходимости Cancel → только затем
  // авто-отмена и возврат bonus/discount. Каждые 15 минут.
  const runStaleSweep = () =>
    sweepStaleWebOrders()
      .then(({ scanned, swept, reverted, reconciled, manual, deferred }) => {
        if (scanned > 0) {
          console.log(
            `[StaleWebOrders] проверено ${scanned}, закрыто ${swept}, ` +
            `компенсировано ${reverted}, оплачено ${reconciled}, ` +
            `ручная сверка ${manual}, отложено ${deferred}`,
          );
        }
      })
      .catch((err) => console.error("[StaleWebOrders] error:", err));

  setTimeout(runStaleSweep, 100_000); // ~1.7 мин после старта
  setInterval(runStaleSweep, 15 * 60 * 1000);

  // U12: ретенция служебных данных — раз в сутки.
  const runRetentionJob = () =>
    runRetention()
      .then((r) => {
        console.log(
          `[Retention] котировок удалено ${r.priceQuotesDeleted}, ` +
          `email-токенов ${r.emailTokensDeleted}, ` +
          `OrderEvent старше 18 мес: ${r.orderEventsOverdue} (решение владельца)`,
        );
      })
      .catch((err) => console.error("[Retention] error:", err));

  setTimeout(runRetentionJob, 120_000); // 2 мин после старта
  setInterval(runRetentionJob, 24 * 60 * 60 * 1000);

  // ❄️ Заморозка, поставленная на КОД до создания заказа (случай 84CR7UZ),
  // садится на заказ, как только бот его создаст. Свип покрывает все 11 мест,
  // где рождается WbOrder, не трогая ни одно из них. Безопасность траты он не
  // обеспечивает — её держит assertOrderNotHeld прямо в путях выкупа; свип
  // отвечает за то, чтобы заказ ВЫГЛЯДЕЛ замороженным в ленте.
  const runHoldSweep = () =>
    sweepPendingHolds(db)
      .then((applied) => {
        if (applied > 0) console.log(`[OrderHold] заморозка применена к ${applied} новым заказам`);
      })
      .catch((err) => console.error("[OrderHold] error:", err));

  setTimeout(runHoldSweep, 20_000); // 20 с после старта
  setInterval(runHoldSweep, 60 * 1000); // каждую минуту

  /* 💬 Нажал «Поддержка» и ничего не написал (решение владельца О2).
     Полного алерта нет — мисклик не поднимает тревогу. Через 10 минут админам
     уходит тихий одностроч «клиент застрял», один раз за ожидание; ожидание
     старше двух часов свип снимает, чтобы описание не прилетело «из ниоткуда».
     Свип один на оба бота: база общая, а уведомления и так идут в Telegram. */
  const runIntakeSweep = () =>
    sweepSilentIntakes(db as unknown as IntakeSweepDb)
      .then(async (silent) => {
        for (const { who, ctx } of silent) {
          await notifyUserHurdle({
            platform: ctx.platform,
            userDisplay: who.tgId ? `tg:${who.tgId}` : who.vkId ? vkDialogLink(who.vkId, `VK ${who.vkId}`) : "—",
            tgId: who.tgId ?? undefined,
            vkId: who.vkId ?? undefined,
            contextKey: ctx.contextKey,
            wbCode: ctx.wbCode,
            denomination: ctx.denomination,
          }).catch(() => {});
        }
        if (silent.length > 0) console.log(`[SupportIntake] нажали и молчат: ${silent.length}`);
      })
      .catch((err) => console.error("[SupportIntake] error:", err));

  setTimeout(runIntakeSweep, 45_000);
  setInterval(runIntakeSweep, 2 * 60 * 1000); // каждые 2 минуты

  /* 🚫 Строгий режим статусов (с 21.12.2026, `order-status-strict.ts`): отказ
     пишет любой процесс в журнал заказа, админам шлёт этот крон — в «Сделать». */
  const runRefusedSweep = () =>
    sweepRefusedMoves(db as unknown as RefusedAlertDb, async (html) => {
      const targets = await adminTargets("action", { loud: true });
      await Promise.allSettled(targets.map((t) => tgSend(t.chatId, html, t.extra)));
    })
      .then((sent) => {
        if (sent > 0) console.log(`[OrderStrict] отказов отправлено: ${sent}`);
      })
      .catch((err) => console.error("[OrderStrict] error:", err));

  setTimeout(runRefusedSweep, 75_000);
  setInterval(runRefusedSweep, 2 * 60 * 1000); // каждые 2 минуты

  // Auto-buyout (+1) + GP-watcher (+3) — both kill-switched OFF by default.
  startAutoWorkers(bot);
  startPaymentOutboxWorker(bot);
  const wbDbsStarted = startWbDeliveryWorker(db);

  console.log("[ReviewReminder] Cron started ✅");
  console.log("[StockAlert] Cron started ✅");
  console.log("[AwaitingReminder] Cron started ✅");
  console.log("[UnlockPush] Cron started ✅");
  console.log("[StaleWebOrders] Cron started ✅");
  console.log("[Retention] Cron started ✅");
  console.log("[OrderHold] Cron started ✅");
  console.log("[SupportIntake] Cron started ✅");
  console.log("[OrderStrict] Cron started ✅");
  console.log(`[WbDbsSync] Worker ${wbDbsStarted ? "started ✅" : "disabled"}`);
}
