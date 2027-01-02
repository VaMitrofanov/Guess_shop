import type { PrismaClient } from "@prisma/client";
import type { ReplySignal } from "@/types/first-in-line";
import { isWbReplyEcho } from "../../bots/shared/buyer-contact";

type Entry = Omit<ReplySignal, "at"> & { at: Date; text: string | null };

// These are prompts to check the channel, never a delivery receipt.
export function reviewRows(entries: Entry[]): ReplySignal[] {
  return entries.filter(row => row.kind !== "wb" || !isWbReplyEcho(row.text ?? ""))
    .map(({ channel, kind, code, number, at }) => ({ channel, kind, code, number, at: at.toISOString() }));
}

export async function loadReplySignals(db: Pick<PrismaClient, "$queryRaw">) {
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = await db.$queryRaw<Entry[]>`
    WITH ai AS (
      SELECT DISTINCT ON (channel, "peerKey", "orderCode") channel, action, "orderCode", "createdAt"
      FROM "AiSupportLog" WHERE "createdAt" >= ${since} AND mode='on' AND channel <> 'wb_chat'
      ORDER BY channel, "peerKey", "orderCode", "createdAt" DESC, id DESC
    ), chats AS (
      SELECT DISTINCT ON ("chatId") sender, "textRedacted", "sentAt", "marketplaceOrderId", "containsDeliveryCode"
      FROM "WbBuyerChatEvent"
      WHERE "sentAt" >= ${since} AND sender IN ('client','seller') AND "eventType"='message'
        AND COALESCE("textRedacted",'') NOT ILIKE '%чат с покупателем по товару%'
      ORDER BY "chatId", "sentAt" DESC, id DESC
    )
    SELECT channel, action AS kind, "orderCode" AS code, NULL::text AS number, "createdAt" AS at, NULL::text AS text
    FROM ai WHERE action IN ('escalate','ignore')
    UNION ALL
    SELECT 'wb_chat', 'wb', c.code, m."wbOrderId"::text, e."sentAt", e."textRedacted"
    FROM chats e LEFT JOIN "WbMarketplaceOrder" m ON m.id=e."marketplaceOrderId"
      LEFT JOIN "WbCode" c ON c.id=m."wbCodeId"
    WHERE e.sender='client' AND NOT e."containsDeliveryCode"
    ORDER BY at DESC
  `;
  return reviewRows(rows);
}
