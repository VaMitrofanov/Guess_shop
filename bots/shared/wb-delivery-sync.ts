import { fetchDbsDeliveryDates, fetchNewDbsOrders } from "./wb-delivery-api";
import { tally } from "./jobs";
import { syncClaimFlags } from "./order-flags";
import { refreshDbsCard } from "./wb-dbs-thread";
import {
  acquireLease,
  BUYOUT_GATE_STREAM,
  CHATS_STREAM,
  CLAIMS_STREAM,
  CLIENTS_STREAM,
  COMPLETED_STREAM,
  type Db,
  emptyResult,
  EVENTS_STREAM,
  HEARTBEAT_KEY,
  keepLease,
  PENDING_CHECKIN_STREAM,
  RECHECK_STREAM,
  releaseLease,
  REMINDERS_STREAM,
  safeErrorCode,
  STATUSES_STREAM,
  streamDue,
  touchCursor,
  type WbDeliverySyncResult,
} from "./wb-sync/core";
import {
  loadProductCards,
  recheckClosedOrders,
  storedOrders,
  syncBuyerNames,
  syncCompleted,
  syncStatuses,
  tryAutoShip,
  upsertMarketplaceOrder,
} from "./wb-sync/orders";
import { dispatchGatesForClosedOrders, verifyGateDelivery } from "./wb-sync/gates";
import { alertStuckDeliveries, backfillDeliveryCodes, purgeExpiredDeliverySecrets, retryAutoReceive } from "./wb-sync/codes";
import { alertManualOrderChats, syncChatDirectory, syncChatEvents } from "./wb-sync/chats";
import { syncBuyoutGate } from "./wb-sync/reviews";
import { syncBuyerClaims } from "./wb-sync/claims";
import { syncClaimEvents } from "./risk-events";
import { remindUnopenedGates, sendPendingCheckins } from "./wb-sync/reminders";

/** Один цикл синхронизации.
 *
 * Каждый шаг изолирован. Раньше цикл был «всё или ничего», и это ровно та же
 * ошибка, что и `lastErrorCode` внутри отдельного заказа, только уровнем выше:
 * контур ходит в **два независимых сервиса WB** — `marketplace-api` (заказы,
 * статусы, смена статуса) и `buyer-chat-api` (чат покупателя). Когда 20.08 лёг
 * чат (500 на `/seller/chats`, 504 на `/seller/events`), исключение из
 * `syncChatEvents` обрывало цикл до всего остального — и вместе с чатом
 * переставали работать опрос статусов, автоперевод в доставку и автозакрытие,
 * хотя marketplace в это время отвечал 200.
 *
 * Теперь падение одного шага записывается на его собственный курсор и цикл идёт
 * дальше. `errorCode` в результате остаётся — консоль по-прежнему покажет
 * оператору, что чат недоступен, — но работа, которая от чата не зависит, уже
 * сделана. */
export async function runWbDeliverySync(db: Db, options: { force?: boolean } = {}): Promise<WbDeliverySyncResult> {
  const out = emptyResult();
  let leaseId: string | null = null;
  let stopLease = () => {};
  const failures: string[] = [];

  /** Выполняет шаг, не давая ему уронить остальные. */
  const step = async (name: string, run: () => Promise<void>, stream?: string) => {
    try {
      await run();
    } catch (error) {
      const code = safeErrorCode(error);
      failures.push(`${name}:${code}`);
      out.errorCode ??= code;
      console.error(`[WbDbsSync] ${name} failed: ${code}`);
      if (stream) {
        await touchCursor(db, stream, { lastAttemptAt: new Date(), lastErrorCode: code }).catch(() => {});
      }
    }
  };

  try {
    leaseId = await acquireLease(db);
    if (!leaseId) return out;
    stopLease = keepLease(db, leaseId);
    out.acquired = true;
    const force = options.force === true;

    await step("purge", () => purgeExpiredDeliverySecrets(db));

    await step("new-orders", async () => {
      const response = await fetchNewDbsOrders();
      const datesResponse = await fetchDbsDeliveryDates(response.orders.map((order) => order.id));
      const dates = new Map(datesResponse.orders.map((row) => [row.id, row]));
      const cards = response.orders.length ? await loadProductCards(db) : [];
      const stored = await storedOrders(db, response.orders.map((order) => order.id));
      for (const order of response.orders) {
        const existed = stored.get(order.id) ?? null;
        const record = await upsertMarketplaceOrder(db, order, cards, existed, dates.get(order.id), "new");
        if (!existed) {
          // Карточка заказа заменяет прежнее отдельное «новый заказ»: дальше она
          // же будет обновляться на каждом шаге вместо новых сообщений.
          await refreshDbsCard(db, record.id).catch(() => {});
        }
        out.newOrders += 1;
      }
    });

    // ── Чат покупателя: buyer-chat-api ────────────────────────────────────
    if (await streamDue(db, CHATS_STREAM, 60_000, force)) {
      await step("chat-directory", () => syncChatDirectory(db, out), CHATS_STREAM);
    }
    let chatEventsFresh = false;
    await step("chat-events", async () => {
      await syncChatEvents(db, out);
      chatEventsFresh = true;
    }, EVENTS_STREAM);
    await step("backfill-codes", () => backfillDeliveryCodes(db, out));

    // ── Обязательства перед WB: marketplace-api ───────────────────────────
    // Всё ниже не зависит от чата и обязано идти, даже если чат недоступен:
    // окно на закрытие доставки — единственный дедлайн, который не отыграть.
    await step("auto-ship", () => tryAutoShip(db, out));
    await step("auto-receive", () => retryAutoReceive(db));
    // Строго после закрытия: гейт уходит только за закрытой доставкой, и этот
    // проход — то место, где покупатель получает свой код, если закрытие
    // случилось позже прихода кода (лаг WB или закрытие руками в кабинете).
    await step("auto-gate", () => dispatchGatesForClosedOrders(db));
    if (chatEventsFresh) await step("gate-echo", () => verifyGateDelivery(db));
    await step("stuck-alert", () => alertStuckDeliveries(db));
    if (chatEventsFresh) await step("manual-chat-alert", () => alertManualOrderChats(db));

    if (await streamDue(db, STATUSES_STREAM, 60_000, force)) {
      await step("statuses", () => syncStatuses(db, out), STATUSES_STREAM);
    }
    // Returns and refusals arrive on orders we already closed, so the finished
    // pile is swept on its own slower cadence.
    if (await streamDue(db, RECHECK_STREAM, 10 * 60_000, force)) {
      await step("closed-recheck", () => recheckClosedOrders(db, out), RECHECK_STREAM);
    }
    if (await streamDue(db, COMPLETED_STREAM, 5 * 60_000, force)) {
      await step("completed", () => syncCompleted(db, out), COMPLETED_STREAM);
    }
    // A nicer label is never worth a failed cycle: WB serves buyer data only
    // after `confirm`, so misses are routine and stay out of the error path.
    if (await streamDue(db, CLIENTS_STREAM, 60_000, force)) {
      await syncBuyerNames(db, out).catch((error) => {
        console.error(`[WbDbsSync] buyer names skipped: ${safeErrorCode(error)}`);
      });
    }
    // Nudging a silent buyer is never urgent and never worth a failed cycle.
    if (await streamDue(db, REMINDERS_STREAM, 10 * 60_000, force)) {
      await remindUnopenedGates(db, out).catch((error) => {
        console.error(`[WbDbsSync] gate reminders skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, REMINDERS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* Заявки на возврат — отдельный контур WB, и статусы заказа про них не
       знают. Раз в 5 минут (27.11.2026, было 15): админу важно увидеть заявку,
       пока покупатель ещё на связи. Два запроса к returns-api на проход. Никогда не валит цикл. */
    if (await streamDue(db, CLAIMS_STREAM, 5 * 60_000, force)) {
      await syncBuyerClaims(db, out).catch((error) => {
        console.error(`[WbDbsSync] claims skipped: ${safeErrorCode(error)}`);
      });
      // 🏷 Заявка могла прийти раньше заказа — пометка догоняет его здесь.
      const flagged = await syncClaimFlags(db).catch((error) => {
        console.error(`[WbDbsSync] claim flags skipped: ${safeErrorCode(error)}`);
        return null;
      });
      if (flagged && (flagged.added || flagged.acked || flagged.reopened)) {
        console.log(`[WbDbsSync] пометки «Возврат открыт»: +${flagged.added}, снято ${flagged.acked}, снова открыто ${flagged.reopened}`);
      }
      await syncClaimEvents(db).catch((error) => {
        console.error(`[WbDbsSync] claim events skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, CLAIMS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* ⏳ «Робуксы в Pending» в чат WB через сутки после выкупа (01.12.2026).
       Не срочно и не повод валить цикл. Выключатель — WB_PENDING_CHECKIN=off. */
    if (process.env.WB_PENDING_CHECKIN !== "off" && await streamDue(db, PENDING_CHECKIN_STREAM, 10 * 60_000, force)) {
      await sendPendingCheckins(db).catch((error) => {
        console.error(`[WbDbsSync] pending check-in skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, PENDING_CHECKIN_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* Гейт выкупа (21.09.2026): морозим заказы с плохим отзывом покупателя и
       старые висяки, чтобы их не выкупили без подтверждения. Раз в 15 минут —
       правила не срочные, а лишний поход в feedbacks-api того не стоит. Свой
       флаг: гейт можно выключить, не гася остальную синхронизацию. */
    if (process.env.WB_BUYOUT_GATE_ENABLED !== "false"
        && await streamDue(db, BUYOUT_GATE_STREAM, 15 * 60_000, force)) {
      await syncBuyoutGate(db, out).catch((error) => {
        console.error(`[WbDbsSync] buyout gate skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, BUYOUT_GATE_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }

    // «Здоров» — только когда действительно всё прошло. Частичный отказ виден
    // и по статусу, и по составу: оператору важно, ЧТО именно не работает.
    const status = failures.length ? `DEGRADED:${failures[0]}`.slice(0, 160) : "HEALTHY";
    await db.serviceHeartbeat.upsert({
      where: { serviceKey: HEARTBEAT_KEY },
      create: { serviceKey: HEARTBEAT_KEY, lastSeenAt: new Date(), status },
      update: { lastSeenAt: new Date(), status },
    });
    await releaseLease(db, leaseId, failures.length ? out.errorCode : null);
    return out;
  } catch (error) {
    const errorCode = safeErrorCode(error);
    out.errorCode = errorCode;
    if (leaseId) await releaseLease(db, leaseId, errorCode).catch(() => {});
    await db.serviceHeartbeat.upsert({
      where: { serviceKey: HEARTBEAT_KEY },
      create: { serviceKey: HEARTBEAT_KEY, lastSeenAt: new Date(), status: errorCode },
      update: { lastSeenAt: new Date(), status: errorCode },
    }).catch(() => {});
    return out;
  } finally {
    stopLease();
  }
}

/** Проход для фоновой задачи: что сделано — строкой, сбой шага WB — ошибкой. */
export async function wbDeliveryPass(db: Db): Promise<string | null> {
  const r = await runWbDeliverySync(db);
  if (r.errorCode) throw new Error(r.errorCode);
  return tally({
    "кодов доставки": r.capturedCodes, "пассов из чата": r.attachedGamepasses, "передано в доставку": r.shipped,
    "отмен": r.cancellations, "заявок на возврат": r.newClaims, "заморожено": r.gateFrozen, "напоминаний": r.gateReminders,
  });
}
