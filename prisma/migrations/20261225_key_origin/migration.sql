-- Как сделан ключ покупателя: по нашей ссылке или вручную (25.12.2026).
-- Аддитивно: одно поле без значения по умолчанию, старое не трогаем.
ALTER TABLE "RobloxApiKey" ADD COLUMN "origin" TEXT;

-- Ключи, пришедшие после выхода ссылки, — по тому же правилу, что keyOriginOf():
-- ровно два наших права и шаги руками перед этим не открывали — по ссылке.
UPDATE "RobloxApiKey" k SET "origin" = CASE
  WHEN cardinality(k."scopes") = 2 AND k."scopes" @> ARRAY['game-pass:write', 'universe:write']::TEXT[]
    AND NOT EXISTS (
      SELECT 1 FROM "OrderEvent" e
      WHERE e."orderId" = k."lastOrderId" AND e."type" = 'KEY_STEP_VIEWED'
        AND e."payload"->>'stage' ~ '^key-[1-5]$'
        AND e."createdAt" BETWEEN '2026-12-25 14:37:00' AND k."createdAt"
    ) THEN 'link'
  ELSE 'manual'
END
WHERE k."createdAt" >= '2026-12-25 14:37:00' AND k."introspectedAt" IS NOT NULL;
