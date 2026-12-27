-- ⏱ Фоновые задачи (27.12.2026): расписание, замок и итог последнего прохода — в базе, рядом
-- короткий журнал запусков и время ответа внешних сервисов. Аддитивно: три новые таблицы и
-- один столбец, старое не трогаем.
CREATE TABLE "BackgroundJob" (
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "everyMs" INTEGER NOT NULL,
    "nextRunAt" TIMESTAMP(3),
    "leaseId" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastStartedAt" TIMESTAMP(3),
    "lastFinishedAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastDurationMs" INTEGER,
    "avgDurationMs" INTEGER,
    "lastNote" TEXT,
    "lastError" TEXT,
    "failsInRow" INTEGER NOT NULL DEFAULT 0,
    "runs" INTEGER NOT NULL DEFAULT 0,
    "alertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BackgroundJob_pkey" PRIMARY KEY ("name")
);

CREATE TABLE "BackgroundJobRun" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "note" TEXT,

    CONSTRAINT "BackgroundJobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BackgroundJobRun_name_startedAt_idx" ON "BackgroundJobRun"("name", "startedAt");
CREATE INDEX "BackgroundJobRun_startedAt_idx" ON "BackgroundJobRun"("startedAt");

-- Когда отложенный ключ пробовали в последний раз: негодный повторяем всё реже (`parked-key.ts`).
ALTER TABLE "RobloxApiKey" ADD COLUMN "retriedAt" TIMESTAMP(3);

-- Как отвечают внешние сервисы, по часам (`service-stats.ts`).
CREATE TABLE "ServiceCallStat" (
    "hour" TIMESTAMP(3) NOT NULL,
    "service" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "slow" INTEGER NOT NULL,
    "totalMs" INTEGER NOT NULL,
    "maxMs" INTEGER NOT NULL,

    CONSTRAINT "ServiceCallStat_pkey" PRIMARY KEY ("hour","service")
);
