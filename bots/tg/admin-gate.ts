import { ADMIN_IDS } from "../shared/admin";
import type { OrderAdmin } from "../shared/commands/command";

type From = { id: number; username?: string; first_name?: string };

/**
 * Админ, нажавший кнопку, — для команд заказа (`bots/shared/commands`). `null` — его нет
 * в `ADMIN_IDS`. Собирать права для команд можно только здесь и у сайта, рядом с
 * `requireAdmin()` (сторож — `commands.test.ts`).
 */
export function tgAdmin(from: From | undefined): OrderAdmin | null {
  const tgId = String(from?.id ?? "");
  if (!from || !ADMIN_IDS.includes(tgId)) return null;
  return { role: "admin", name: from.username ? `@${from.username}` : from.first_name ?? tgId, tgId };
}
