/**
 * Ретенция служебных данных (ultra-review U12).
 *
 * До этого `deleteMany` был во всём проекте ровно один — для
 * `TelegramWebLoginChallenge`. `PriceQuote`, `EmailActionToken` и `OrderEvent`
 * не чистились никогда, и в связке с обходом rate-limit (U2) это был вектор
 * неограниченного роста продовой БД анонимными запросами.
 *
 * `ConsentEvidence` НЕ трогаем — это юридическое доказательство согласия.
 * `OrderEvent` старше 18 месяцев не удаляем без решения владельца: это аудит
 * денежных операций; сейчас только считаем и показываем в логе.
 */

import { CONVERSATION_STREAM } from "./buyer-conversation-notice";
import { db } from "./db";
import { HANDOFF_STREAM } from "./handoff";

export const RETENTION = {
  /** Неиспользованные котировки: живут 15 минут, храним неделю на разбор. */
  priceQuoteDays: 7,
  /** Одноразовые ссылки из писем: TTL часы, храним месяц на разбор жалоб. */
  emailTokenDays: 30,
  /** Порог, после которого стоит принимать решение об архиве OrderEvent. */
  orderEventMonths: 18,
  /** Журнал запусков фоновых задач (`jobs.ts`). */
  jobRunDays: 14,
  /** Замер внешних сервисов по часам (`service-stats.ts`). */
  serviceStatDays: 30,
  /** Уведы-разговоры, общие для процессов: живут минуты, строку держим сутки. */
  conversationDays: 1,
  /** Кто ждал человека (`handoff.ts`): напоминаем трое суток, «ИИ уже отвечал» помним сутки. */
  handoffDays: 7,
} as const;

type RetentionReport = {
  priceQuotesDeleted: number;
  emailTokensDeleted: number;
  orderEventsOverdue: number;
  jobRunsDeleted: number;
};

export async function runRetention(now = Date.now()): Promise<RetentionReport> {
  const quoteCutoff = new Date(now - RETENTION.priceQuoteDays * 86_400_000);
  const tokenCutoff = new Date(now - RETENTION.emailTokenDays * 86_400_000);
  const eventCutoff = new Date(now - RETENTION.orderEventMonths * 30 * 86_400_000);

  // Потреблённые котировки связаны с заказом внешним ключом — удаляем только
  // те, что так и не были использованы.
  const quotes = await db.priceQuote.deleteMany({
    where: {
      status: { not: "CONSUMED" },
      expiresAt: { lt: quoteCutoff },
      webOrder: { is: null },
    },
  });

  const tokens = await db.emailActionToken.deleteMany({
    where: { expiresAt: { lt: tokenCutoff } },
  });

  const orderEventsOverdue = await db.orderEvent.count({
    where: { createdAt: { lt: eventCutoff } },
  });

  const runs = await db.backgroundJobRun.deleteMany({
    where: { startedAt: { lt: new Date(now - RETENTION.jobRunDays * 86_400_000) } },
  });
  await db.serviceCallStat.deleteMany({
    where: { hour: { lt: new Date(now - RETENTION.serviceStatDays * 86_400_000) } },
  });
  await db.wbSyncCursor.deleteMany({
    where: { stream: { startsWith: CONVERSATION_STREAM }, updatedAt: { lt: new Date(now - RETENTION.conversationDays * 86_400_000) } },
  });
  await db.wbSyncCursor.deleteMany({
    where: { stream: { startsWith: HANDOFF_STREAM }, updatedAt: { lt: new Date(now - RETENTION.handoffDays * 86_400_000) } },
  });

  return {
    priceQuotesDeleted: quotes.count ?? 0,
    emailTokensDeleted: tokens.count ?? 0,
    orderEventsOverdue,
    jobRunsDeleted: runs.count ?? 0,
  };
}
