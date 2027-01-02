/* ─────────────────────────────────────────────────────────────────────────────
   Контакты заказа во ВКонтакте (17.11.2026) — зеркало `bots/tg/order-contacts-tg.ts`.

   Код занят другим VK-аккаунтом → вопрос «это ваш заказ?» вместо тупика; кнопки
   `oc_add` / `oc_no` / `oc_rm` приходят payload'ом. Payload во ВКонтакте может
   прислать кто угодно, поэтому «да» засчитывается только для заказа, который
   бот сам недавно предложил этому человеку (`takeOffer`), а «убрать» — только
   владельцу заказа или самому подключённому.

   Правила — `bots/shared/order-contacts.ts`, слова — `flows/second-account.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { db } from "../shared/db";
import type { FlowScreen } from "../shared/flows/screen";
import { addedScreen, blockedScreen, contactFailedScreen, contactRemovedScreen, declinedScreen, offerScreen, offerStaleScreen } from "../shared/flows/second-account";
import { notifyContactOwner } from "../shared/order-contacts-notify";
import {
  addOrderContact, findOrdersByClues, offerKey, parseContactCallback, planContactOffer,
  recordContactDeclined, rememberOffer, removeOrderContact, takeOffer, dropOffer,
} from "../shared/order-contacts";

type Show = (screen: FlowScreen) => Promise<unknown>;

/** Код занят другим аккаунтом этой площадки. `false` — предложить нечего. */
export async function offerInBotVk(vkUserId: number, code: string, show: Show): Promise<boolean> {
  const vkId = String(vkUserId);
  const orders = await findOrdersByClues(db, { codes: [code], passIds: [], nicks: [] });
  if (!orders.length) return false;
  const sender = await db.user.findUnique({ where: { vkId }, select: { id: true } });
  const plan = await planContactOffer(db, { senderUserId: sender?.id ?? null, orders });
  if (plan.kind === "blocked") {
    await show(blockedScreen(plan.reason, "bot"));
    return true;
  }
  if (plan.kind !== "offer") return false;
  rememberOffer(offerKey("VK", vkId), plan.orders);
  await show(offerScreen(plan.orders));
  return true;
}

/** Кнопки контактов. `true` — payload наш и обработан. */
export async function handleContactPayloadVk(vkUserId: number, payload: { command?: unknown; id?: unknown }, name: string, show: Show): Promise<boolean> {
  const command = String(payload?.command ?? "");
  if (!/^oc_(add|no|rm)(:|$)/.test(command)) return false;
  // `oc_add:<id>` — кнопка экрана; `{command, id}` — вопросы, отправленные до 27.12.2026.
  const parsed = parseContactCallback(typeof payload.id === "string" ? `${command}:${payload.id}` : command);
  if (!parsed) return true;
  const { action, id } = parsed;
  const vkId = String(vkUserId);

  try {
    if (action === "rm") {
      const presser = await db.user.findUnique({ where: { vkId }, select: { id: true } });
      let res = await removeOrderContact(db, { contactId: id, pressedByUserId: presser?.id ?? null, by: "owner" });
      if (!res.ok && res.reason === "forbidden") res = await removeOrderContact(db, { contactId: id, pressedByUserId: presser?.id ?? null, by: "self" });
      if (res.ok || res.reason === "already") await show(contactRemovedScreen());
      return true;
    }

    const key = offerKey("VK", vkId);
    const offer = takeOffer(key, id);
    if (!offer) {
      await show(offerStaleScreen());
      return true;
    }
    if (action === "no") {
      dropOffer(key);
      await recordContactDeclined(db, id, { platform: "VK", label: name || `vk:${vkId}`, clue: offer.clue });
      await show(declinedScreen());
      return true;
    }

    const user = await db.user.upsert({
      where: { vkId },
      create: { vkId, name: name || null },
      update: {},
      select: { id: true },
    });
    const label = name || `vk:${vkId}`;
    const res = await addOrderContact(db, { orderId: id, userId: user.id, via: "bot_code", evidence: offer.evidence, platform: "VK", label });
    dropOffer(key);
    if (!res.ok) {
      await show(blockedScreen(res.reason, "bot"));
      return true;
    }
    await show(addedScreen(res.order, "bot"));
    if (res.created) await notifyContactOwner(res.order.user, res.order, res.contactId, { platform: "VK", label });
    console.log(`[order-contacts] подключён VK-аккаунт к заказу ${res.order.wbCode}`);
  } catch (err) {
    console.warn("[order-contacts] VK-кнопка упала:", err instanceof Error ? err.message : err);
    await show(contactFailedScreen("bot")).catch(() => undefined);
  }
  return true;
}
