/* Уведомление владельцу заказа о подключённом аккаунте — общее для TG- и VK-бота. */

import { sendClientScreen } from "./client-screen";
import { ownerNoticeScreen } from "./flows/second-account";
import type { FoundOrder } from "./order-contacts";

/** Владельцу — где он есть: Telegram, не дошло — ВКонтакте. */
export async function notifyContactOwner(
  owner: { tgId: string | null; vkId: string | null } | null,
  order: FoundOrder,
  contactId: string,
  who: { platform: "TG" | "VK"; label: string },
): Promise<void> {
  if (!owner) return;
  try {
    await sendClientScreen(owner, ownerNoticeScreen(order, who, contactId));
  } catch (err) {
    console.warn("[order-contacts] владельцу не ушло:", err instanceof Error ? err.message : err);
  }
}
