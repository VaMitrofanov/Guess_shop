-- Точный поиск по нику и имени (27.12.2026). `equals` + `insensitive` в Prisma — это ILIKE: индекс
-- не работает, а `_` и `%` в нике значат «любой символ». Теперь столбец в нижнем регистре считает
-- сама база, поэтому он не может разойтись с ником, кто бы его ни записал. Аддитивно: старый код
-- этих столбцов не видит и работает как раньше.
ALTER TABLE "WbOrder"
  ADD COLUMN "robloxUsernameLower" TEXT GENERATED ALWAYS AS (lower("robloxUsername")) STORED,
  ADD COLUMN "probableNickLower" TEXT GENERATED ALWAYS AS (lower("probableNick")) STORED;
CREATE INDEX "WbOrder_robloxUsernameLower_idx" ON "WbOrder"("robloxUsernameLower");
CREATE INDEX "WbOrder_probableNickLower_idx" ON "WbOrder"("probableNickLower");

ALTER TABLE "User"
  ADD COLUMN "nameLower" TEXT GENERATED ALWAYS AS (lower("name")) STORED,
  ADD COLUMN "usernameLower" TEXT GENERATED ALWAYS AS (lower("username")) STORED,
  ADD COLUMN "robloxUsernameLower" TEXT GENERATED ALWAYS AS (lower("robloxUsername")) STORED;
CREATE INDEX "User_nameLower_idx" ON "User"("nameLower");
CREATE INDEX "User_usernameLower_idx" ON "User"("usernameLower");
CREATE INDEX "User_robloxUsernameLower_idx" ON "User"("robloxUsernameLower");

ALTER TABLE "RobloxKeyOutcome"
  ADD COLUMN "nickLower" TEXT GENERATED ALWAYS AS (lower("nick")) STORED;
CREATE INDEX "RobloxKeyOutcome_nickLower_idx" ON "RobloxKeyOutcome"("nickLower");

-- Номер карточки WB шире int4: у «1000code» он 2401144806, и такие заказы писались с нулём.
-- double precision хранит целые до 2^53 точно, а в JS остаётся обычным числом (BigInt сломал бы
-- JSON-ответы админки). Прежний клиент Prisma (Int) новый тип читает — проверено на копии схемы.
ALTER TABLE "WbMarketplaceOrder"
  ALTER COLUMN "nmId" TYPE DOUBLE PRECISION,
  ADD COLUMN "buyerNameLower" TEXT GENERATED ALWAYS AS (lower("buyerName")) STORED;
CREATE INDEX "WbMarketplaceOrder_buyerNameLower_idx" ON "WbMarketplaceOrder"("buyerNameLower");
ALTER TABLE "WbProductCost" ALTER COLUMN "nmID" TYPE DOUBLE PRECISION;
ALTER TABLE "RiskEvent" ALTER COLUMN "nmId" TYPE DOUBLE PRECISION;
ALTER TABLE "WbReview" ALTER COLUMN "nmId" TYPE DOUBLE PRECISION;
