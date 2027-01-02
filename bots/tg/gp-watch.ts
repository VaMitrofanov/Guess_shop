/**
 * GP-watch: заказ ждёт пасс, ник только предполагаем — ищем в Roblox готовый
 * пасс на сумму (или набор) и спрашиваем покупателя кнопкой. «Да» в боте
 * (`handlers.ts`) переводит заказ в очередь. Выключатель — «GP-watch» в
 * настройках админки (`GlobalSettings.gpWatchEnabled`).
 */

import { db } from "../shared/db";
import { queueAdminDigest } from "../shared/admin-digest";
import { sendAdminNotice } from "../shared/admin-notice";
import { ownedFromSearch, searchGamepassesByNick } from "../shared/gamepass-search";
import { closingPasses, expectedGamepassPrice } from "../shared/gamepass-plan";
import { gpWatchKey, gpWatchPing } from "../shared/gp-watch-ping";
import { escapeHtml, tgDeliveryOutcome, tgSend, vkCanReceive, vkSend } from "../shared/notify";
import { orderRef, passRef } from "../shared/notify-format";

/** Пауза между поисками: Roblox не любит серий. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 1_500 + Math.floor(Math.random() * 2_500)));

export async function runGpWatch(signal?: AbortSignal): Promise<string | null> {
  const settings = await db.globalSettings.findUnique({ where: { id: "global" }, select: { gpWatchEnabled: true, gpWatchNotify: true } });
  if (!settings?.gpWatchEnabled) return null;
  const mode: string = settings.gpWatchNotify ?? "both";
  const pingCustomer = mode !== "admin";
  const alertAdmin   = mode !== "customer";

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const candidates = await db.wbOrder.findMany({
    where: {
      status: "AWAITING_GAMEPASS",
      isTest: false,
      robloxUsername: null,            // user hasn't confirmed a different nick
      probableNick: { not: null },
      createdAt: { gte: thirtyDaysAgo },
      // Номинал любой: заказ больше 1500 R$ закрывается набором (`closingPasses`).
    },
    orderBy: { probableNickAt: "desc" },
    take: 60, // fetched wide; per-order throttle trims to ~20 actual Roblox checks
    include: { user: { select: { tgId: true, vkId: true } } },
  });

  const now = Date.now();
  let checked = 0;
  let asked = 0;
  for (const order of candidates) {
    if (checked >= 20 || signal?.aborted) break;
    // Throttle: fresh orders (<3d) every tick; older ones every 2h.
    const ageMs = now - new Date(order.createdAt).getTime();
    const minGap = ageMs < 3 * 24 * 60 * 60 * 1000 ? 0 : 2 * 60 * 60 * 1000;
    const lastCheck = order.gpWatchLastCheckAt ? new Date(order.gpWatchLastCheckAt).getTime() : 0;
    if (now - lastCheck < minGap) continue;
    checked++;

    await db.wbOrder.update({ where: { id: order.id }, data: { gpWatchLastCheckAt: new Date() } });

    let outcome;
    try { outcome = await searchGamepassesByNick(order.probableNick!, expectedGamepassPrice(order.amount)); }
    catch { continue; }
    const passes = outcome.status === "ok" ? closingPasses(order.amount, ownedFromSearch(outcome.all)) : null;
    if (!passes) continue;

    const passKey = gpWatchKey(passes);
    if (passKey === order.gpWatchNotifiedPassId) continue; // already pinged for these passes
    asked++;

    // Claim the dedup slot before sending (no double-ping if we crash mid-send),
    // but ROLL BACK on a confirmed delivery failure so the next tick retries.
    await db.wbOrder.update({ where: { id: order.id }, data: { gpWatchNotifiedPassId: passKey } });

    // Исход пинга: доставлен / клиенту писать нельзя вообще / временный сбой.
    // Временный сбой — единственный повод повторить на следующем тике, и
    // только он молчит перед админами: алерт уходит один раз, когда исход
    // известен. Раньше любой отказ сбрасывал дедуп, и тот же пасс каждый час
    // рождал тот же алерт (FLBDVYK: покупатель заблокировал бота, 11.10.2026).
    let delivered: "tg" | "vk" | "skip" | "unreachable" | null = pingCustomer ? null : "skip";
    if (pingCustomer) {
      const ping = gpWatchPing(order.id, order.probableNick!, passes);
      if (order.user?.tgId) {
        const res = await tgSend(order.user.tgId, ping.html, { parse_mode: "HTML", reply_markup: ping.tgMarkup });
        const outcome = tgDeliveryOutcome(res);
        delivered = outcome === "delivered" ? "tg" : outcome === "permanent" ? "unreachable" : null;
      } else if (order.user?.vkId) {
        const ok = await vkSend(order.user.vkId, ping.plain, { keyboard: ping.vkKeyboard });
        // VK 901 («нет разрешения на сообщения») не лечится повтором —
        // спрашиваем VK прямо, а не гадаем по коду ошибки.
        if (ok) delivered = "vk";
        else if ((await vkCanReceive(order.user.vkId)) === false) delivered = "unreachable";
      } else {
        delivered = "unreachable";
      }

      if (delivered === null) {
        // Временный сбой — освобождаем дедуп, следующий тик попробует снова.
        // Админов не будим: они узнают исход, когда он станет известен.
        await db.wbOrder.update({ where: { id: order.id }, data: { gpWatchNotifiedPassId: null } });
        continue;
      }
    }

    if (alertAdmin) {
      const nick = escapeHtml(order.probableNick!);
      if (delivered === "tg" || delivered === "vk") {
        // Клиента спросили, ответит он кнопкой — делать нечего.
        await queueAdminDigest(db, `👁 <code>${escapeHtml(order.wbCode)}</code> · нашли ${passes.length > 1 ? "пассы" : "пасс"} ${passes.map((pass) => pass.price).join(" + ")} R$ у ${nick}, спросили клиента`);
      } else {
        await sendAdminNotice({
          marker: "action",
          zone: "WB",
          title: passes.length > 1 ? "нашли пассы — подтвердите сами" : "нашли пасс — подтвердите сами",
          lines: [
            orderRef({ code: order.wbCode, denomination: order.amount }, [`ник <code>${nick}</code>`]),
            ...passes.map((pass) => `${passRef(pass.gamepassId)} · ${pass.price} R$ · «${escapeHtml(pass.name)}»`),
            delivered === "unreachable" ? "📵 Клиенту не написать: заблокировал бота или закрыл сообщения" : "Клиенту не писали: в настройках GP-watch — «только админам»",
          ],
        }, { code: order.wbCode, rows: passes.slice(0, 4).map((pass) => [{ text: `📋 ${pass.gamepassId}`, copy_text: { text: pass.gamepassId } }]) });
      }
    }
    await pause();
  }
  return asked ? `нашли пассы у ${asked}` : null;
}
