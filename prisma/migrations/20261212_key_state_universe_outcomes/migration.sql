-- Волна 1 ультра-ревью (12.12.2026). Аддитивно: новые поля и таблицы, старое не трогаем.

-- Ключ: состояние, права и время проверки отдельными полями (lastResult остаётся).
ALTER TABLE "RobloxApiKey" ADD COLUMN "state" TEXT;
ALTER TABLE "RobloxApiKey" ADD COLUMN "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "RobloxApiKey" ADD COLUMN "introspectedAt" TIMESTAMP(3);
CREATE INDEX "RobloxApiKey_state_idx" ON "RobloxApiKey"("state");

-- Состояние для уже сохранённых ключей — по тому же правилу, что keyStateOf().
UPDATE "RobloxApiKey" SET "state" = CASE
  WHEN "lastResult" IS NULL OR "lastResult" = '' THEN NULL
  WHEN "lastResult" IN ('ok', 'partial', 'verified') THEN 'active'
  WHEN "lastResult" = 'replaced' THEN 'replaced'
  WHEN "lastResult" = 'parked_expired' THEN 'gave_up'
  WHEN "lastResult" LIKE 'parked:%' THEN 'parked'
  WHEN "lastResult" LIKE 'stale:%' THEN 'dead'
  ELSE 'failed'
END;

-- Игра, созданная ключом.
CREATE TABLE "RobloxCreatedUniverse" (
    "id" TEXT NOT NULL,
    "robloxUserId" TEXT NOT NULL,
    "universeId" TEXT NOT NULL,
    "rootPlaceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RobloxCreatedUniverse_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RobloxCreatedUniverse_universeId_key" ON "RobloxCreatedUniverse"("universeId");
CREATE INDEX "RobloxCreatedUniverse_robloxUserId_createdAt_idx" ON "RobloxCreatedUniverse"("robloxUserId", "createdAt");

-- Исходы ключа — строка на попытку вместо JSON-счётчика.
CREATE TABLE "RobloxKeyOutcome" (
    "id" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "nick" TEXT,
    "code" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RobloxKeyOutcome_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RobloxKeyOutcome_createdAt_idx" ON "RobloxKeyOutcome"("createdAt");
