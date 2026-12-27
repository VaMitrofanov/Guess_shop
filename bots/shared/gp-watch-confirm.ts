/**
 * Shared GP-watcher confirmation logic (+3), used by both TG and VK handlers so
 * the "✅ this is mine / ❌ not my nick" buttons behave identically.
 *
 * Lives in shared/ (imports only shared modules) to avoid a tg↔vk↔auto-workers
 * import cycle. The auto-worker detects the gamepass and pings the user; these
 * functions run when the user answers.
 */
import { db } from "./db";
import { sendAdminOrderCard } from "./admin";
import { escapeHtml } from "./notify";
import { ownedFromSearch, searchGamepassesByNick } from "./gamepass-search";
import { closingPasses, expectedGamepassPrice } from "./gamepass-plan";
import { passUrl, putPassesOnOrder } from "./flows/order-passes";
import type { GpWatchConfirmResult } from "./gp-watch-ping";
import { assertOwnsOrder, type Actor } from "./ownership";
import { queueAdminDigest } from "./admin-digest";

/**
 * User tapped "✅ Да, это мой". Re-validate the gamepasses live, then promote the
 * order to PENDING with the (now confirmed) nick so the buyout picks it up.
 * Заказ больше 1500 закрывается набором — теми же пассами, о которых спросили.
 */
export async function confirmGpWatch(orderId: string, actor: Actor): Promise<GpWatchConfirmResult> {
  try {
    // U6: заказ читается только вместе с проверкой владельца — `callback_data`
    // подделывается, и раньше по чужому ID *предположительный* ник записывался
    // как подтверждённый клиентом и уходил в очередь на реальный выкуп.
    const owned = await assertOwnsOrder<{
      id: string; wbCode: string; amount: number; status: string; probableNick: string | null;
      platform: string | null; orderSource: string; createdAt: Date; gamepassUrl: string | null;
    }>(actor, orderId, { id: true, wbCode: true, amount: true, status: true, probableNick: true, platform: true, orderSource: true, createdAt: true, gamepassUrl: true });
    if (!owned.ok) return { status: owned.reason === "forbidden" ? "forbidden" : "error" };
    const order = owned.entity;
    const probableNick = order.probableNick;
    if (order.status !== "AWAITING_GAMEPASS" || !probableNick) return { status: "already" };
    const outcome = await searchGamepassesByNick(probableNick, expectedGamepassPrice(order.amount));
    const passes = outcome.status === "ok" ? closingPasses(order.amount, ownedFromSearch(outcome.all)) : null;
    if (!passes) return { status: "gone" };
    const gamepassUrl = passUrl(passes[0].gamepassId);

    // Atomic promotion — guards against the manager attaching a gamepass first.
    const done = await putPassesOnOrder(db, {
      order, passes, actor: "client:gp-watch",
      reason: passes.length > 1 ? "клиент подтвердил найденные пассы" : "клиент подтвердил найденный пасс",
      data: { robloxUsername: probableNick }, // now confirmed by the customer → authoritative
    });
    if (!done) return { status: "already" };

    // Заказ встал в очередь — карточка та же, что у любого другого пасса.
    // Раньше об этом была только строка в суточной сводке.
    await sendAdminOrderCard({
      id: order.id, amount: order.amount, gamepassUrl, platform: order.platform === "VK" ? "VK" : "TG",
      orderSource: order.orderSource, wbCode: order.wbCode,
      userDisplay: passes.length > 1 ? "подтвердил найденные пассы" : "подтвердил найденный пасс",
      createdAt: order.createdAt, creatorName: probableNick,
    }).catch((err: unknown) => console.warn("[gp-watch] карточка не ушла:", err instanceof Error ? err.message : err));

    return { status: "ok", passes, nick: probableNick, wbCode: order.wbCode };
  } catch (err: any) {
    console.error("[gp-watch] confirm error:", err?.message ?? err);
    return { status: "error" };
  }
}

/**
 * User tapped "❌ Не мой ник". Stop watching until they enter a nick again.
 * Returns the order's code/amount so callers can arm the nick-input state
 * («пришли свой ник сюда» must actually route into the nick search — П2).
 */
export async function declineGpWatch(
  orderId: string,
  actor: Actor,
): Promise<{ wbCode: string; amount: number } | null> {
  try {
    // U6: та же проверка владельца — иначе чужому заказу стирается probableNick.
    const owned = await assertOwnsOrder<{
      adminNote: string | null; status: string; wbCode: string; amount: number; probableNick: string | null;
    }>(actor, orderId, { adminNote: true, status: true, wbCode: true, amount: true, probableNick: true });
    if (!owned.ok) return null;
    const order = owned.entity;
    if (order.status !== "AWAITING_GAMEPASS") return null;
    const stamp = new Date().toISOString().slice(0, 10);
    const prefix = order.adminNote ? `${order.adminNote}\n` : "";
    await db.wbOrder.update({
      where: { id: orderId },
      data: {
        probableNick: null,
        gpWatchNotifiedPassId: null,
        // П3: структурный маркер отказа — бейдж в TWA, надёжнее парсинга adminNote.
        gpWatchDeclinedAt: new Date(),
        adminNote: `${prefix}[НИК-ОТКАЗ ${stamp}] юзер отклонил GP-watch`.slice(0, 2000),
      },
    });
    // Делать нечего: бот уже просит правильный ник, в TWA — бейдж «Ждут ссылку».
    await queueAdminDigest(db as never, `👁 <code>${escapeHtml(order.wbCode)}</code> · ник ${order.probableNick ? escapeHtml(order.probableNick) : "по пассу"} — не клиента, ждём правильный`);
    return { wbCode: order.wbCode, amount: order.amount };
  } catch (err: any) {
    console.error("[gp-watch] decline error:", err?.message ?? err);
    return null;
  }
}
