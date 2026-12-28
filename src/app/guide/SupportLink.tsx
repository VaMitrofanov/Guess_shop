import type { ReactNode } from "react";
import { VK_BOT_URL } from "@/lib/bot-links";

/**
 * За помощью — туда, где клиент уже переписывается (27.12.2026): кто начал во
 * ВКонтакте, попадает в свой диалог с сообществом, остальные — в Telegram. До
 * этого все ссылки инструкции вели в Telegram, и клиент ВК объяснял всё заново.
 */
export function SupportLink({ channel = null, className, children }: {
  channel?: "TG" | "VK" | null;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a className={className} href={channel === "VK" ? VK_BOT_URL : "https://t.me/RobloxBank_PA"} target="_blank" rel="noopener noreferrer">{children}</a>
  );
}
