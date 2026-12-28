-- Мёртвый груз (28.12.2026, пункт 20 ультра-ревью).
--
-- ⚠️ ПОРЯДОК ОБРАТНЫЙ ОБЫЧНОМУ: сначала выкатить код без этих полей и таблиц,
-- и только потом применять. Старый код читает заказ целиком, вместе с колонкой
-- "buyoutErrorCode": без неё у него перестанут открываться заказы.
--
-- Данных эта миграция не удаляет: если таблица или колонка вдруг не пустая,
-- она останавливается на проверке и не меняет ничего.

SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "FAQ")
    OR EXISTS (SELECT 1 FROM "Review")
    OR EXISTS (SELECT 1 FROM "BuyerFlag")
    OR EXISTS (SELECT 1 FROM "RateSnapshot")
    OR EXISTS (SELECT 1 FROM "WbOrder" WHERE "buyoutErrorCode" IS NOT NULL)
  THEN
    RAISE EXCEPTION 'Таблица или колонка не пустая: сначала разобраться, что в ней';
  END IF;
END $$;

-- 1. Четыре таблицы, в которых никогда не было строк.
DROP TABLE "FAQ";
DROP TABLE "Review";
DROP TABLE "BuyerFlag";
DROP TABLE "RateSnapshot";

-- 2. Код ошибки выкупа: его ставил только выкуп через донора. Вместе с колонкой
--    уходит и индекс (status, "buyoutErrorCode").
ALTER TABLE "WbOrder" DROP COLUMN "buyoutErrorCode";

-- 3. Индексы. IF EXISTS: на проде их сначала снимают по одному, без остановки
--    записи (DROP INDEX CONCURRENTLY), и смотрят, не замедлились ли запросы.
--    Точные копии уникальных ключей:
DROP INDEX IF EXISTS "WbCode_code_idx";
DROP INDEX IF EXISTS "MarketRate_provider_idx";
DROP INDEX IF EXISTS "WbOrder_publicOrderId_idx";
--    Ни одного чтения за 32 дня, и код по этим столбцам не ищет:
DROP INDEX IF EXISTS "WbCode_sessionId_idx";
DROP INDEX IF EXISTS "WbMarketplaceOrder_wbStatus_updatedAt_idx";
DROP INDEX IF EXISTS "ServiceHeartbeat_lastSeenAt_idx";
DROP INDEX IF EXISTS "AdminPresence_lastSeenAt_idx";
DROP INDEX IF EXISTS "ConsentEvidence_type_documentVersion_idx";
DROP INDEX IF EXISTS "PriceQuote_policyId_createdAt_idx";
DROP INDEX IF EXISTS "AccountMergeAudit_sourceUserId_createdAt_idx";
DROP INDEX IF EXISTS "AccountMergeAudit_targetUserId_createdAt_idx";
DROP INDEX IF EXISTS "PaymentRefund_status_updatedAt_idx";
--    Счета Roblox одного человека: их единицы, хватает ключа ("userId", "usernameNormalized").
DROP INDEX IF EXISTS "UserRobloxAccount_userId_hiddenAt_selectedAt_idx";
DROP INDEX IF EXISTS "UserRobloxAccount_userId_robloxUserId_idx";
