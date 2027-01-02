/**
 * Кнопка меню админа: открывает TWA. Сами разделы — в TWA и на сайте, бот — канал
 * уведомлений. Проверки WB и хостинга — фоновые задачи (`worker-jobs.ts`).
 */

import { ADMIN_IDS } from "../../shared/admin";
import { twaLaunchUrl, twaLinkAuthEnabled } from "../../shared/twa-link";
import { buildAdminKeyboard } from "./menu";

// Re-export for external use
export { buildAdminKeyboard };

/**
 * Set the Menu Button (left of the input field) to open the TWA dashboard.
 * Called once at bot startup for every admin chat.
 */
export async function setupMenuButton(bot: import("telegraf").Telegraf): Promise<void> {
  if (!twaLinkAuthEnabled()) {
    console.warn("[TG] TWA_LINK_SECRET не задан — Menu Button без токена запуска (вход только по initData)");
  }
  await Promise.allSettled(
    ADMIN_IDS.map(id =>
      bot.telegram.setChatMenuButton({
        chatId: Number(id),
        menuButton: { type: "web_app", text: "Dashboard", web_app: { url: twaLaunchUrl(id) } },
      })
    )
  );
}
