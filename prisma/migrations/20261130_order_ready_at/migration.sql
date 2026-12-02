-- ⏱ Два времени ожидания (30.11.2026, владелец): «у покупателя» — от появления
-- заказа (createdAt) до момента, когда он стал выкупаемым (пришёл пасс или ключ),
-- и «у нас» — от этого момента. `pendingAt` для этого не годится: его переписывают
-- «Вернуть в очередь» и «Не дошло». `readyAt` ставит триггер — первый раз, когда у
-- заказа появляется pendingAt в выкупаемом статусе, и заново, только если мяч
-- возвращался к покупателю (заказ снова пришёл в PENDING из AWAITING_GAMEPASS/REJECTED).
ALTER TABLE "WbOrder" ADD COLUMN "readyAt" TIMESTAMP(3);

CREATE OR REPLACE FUNCTION "wb_order_ready_at"() RETURNS trigger AS $$
BEGIN
  IF NEW."pendingAt" IS NOT NULL
     AND NEW."status" IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'ERROR')
     AND (
       NEW."readyAt" IS NULL
       OR (TG_OP = 'UPDATE'
           AND OLD."status" IN ('AWAITING_GAMEPASS', 'REJECTED', 'AWAITING_PAYMENT', 'PAYMENT_PENDING')
           AND NEW."status" = 'PENDING')
     ) THEN
    NEW."readyAt" := NEW."pendingAt";
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER "WbOrder_ready_at"
  BEFORE INSERT OR UPDATE OF "pendingAt", "status" ON "WbOrder"
  FOR EACH ROW EXECUTE FUNCTION "wb_order_ready_at"();

-- Старые заказы: момент последней присылки пасса, но не позже pendingAt (его могли
-- переписать «Вернуть в очередь»/«Не дошло»); нет события — pendingAt.
UPDATE "WbOrder" o
   SET "readyAt" = LEAST(o."pendingAt", s.last_submit)
  FROM (
    SELECT "orderId", MAX("createdAt") AS last_submit
      FROM "OrderEvent"
     WHERE "type" = 'AUDIT_GAMEPASS_SUBMITTED'
     GROUP BY "orderId"
  ) s
 WHERE s."orderId" = o."id" AND o."pendingAt" IS NOT NULL AND o."readyAt" IS NULL
   AND o."status" IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'ERROR');
UPDATE "WbOrder" SET "readyAt" = "pendingAt"
 WHERE "readyAt" IS NULL AND "pendingAt" IS NOT NULL
   AND "status" IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'ERROR');
