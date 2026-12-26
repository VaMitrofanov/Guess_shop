/* ─────────────────────────────────────────────────────────────────────────────
   🔧 Общее у шагов синхронизации с Wildberries: потоки, замок цикла, журнал заказа.
   Сам цикл — в `../wb-delivery-sync.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import crypto from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { WbDeliveryApiError } from "../wb-delivery-api";

const WORKER_STREAM = "wb-dbs-worker";
export const EVENTS_STREAM = "wb-buyer-chat-events";
export const CHATS_STREAM = "wb-buyer-chats";
export const STATUSES_STREAM = "wb-dbs-statuses";
export const RECHECK_STREAM = "wb-dbs-closed-recheck";
export const COMPLETED_STREAM = "wb-dbs-completed";
export const CLIENTS_STREAM = "wb-dbs-clients";
export const REMINDERS_STREAM = "wb-dbs-gate-reminders";
export const CLAIMS_STREAM = "wb-dbs-claims";
export const BUYOUT_GATE_STREAM = "wb-dbs-buyout-gate";
export const PENDING_CHECKIN_STREAM = "wb-dbs-pending-checkin";
export const HEARTBEAT_KEY = "wb-dbs-sync";
const LEASE_MS = 45_000;
const LEASE_RENEW_MS = 15_000;
/** Дольше цикл не идёт никогда: значит, завис — пусть работу заберёт другой процесс. */
const LEASE_RENEW_LIMIT_MS = 10 * 60_000;

export type Db = PrismaClient;

export type WbDeliverySyncResult = {
  acquired: boolean;
  newOrders: number;
  completedOrders: number;
  statuses: number;
  chats: number;
  chatEvents: number;
  capturedCodes: number;
  /** Геймпассы, подставленные в заказ прямо из переписки WB. */
  attachedGamepasses: number;
  buyerNames: number;
  /** Orders WB cancelled since the previous cycle, mirrored into our own side. */
  cancellations: number;
  /** Orders pushed one step along WB's `new → confirm → deliver` ladder. */
  shipped: number;
  /** Nudges sent to buyers who never opened their gate link. */
  gateReminders: number;
  /** Заявки на возврат, впервые увиденные в этом цикле. */
  newClaims: number;
  /** Заказы, замороженные гейтом выкупа (плохой отзыв / старый висяк). */
  gateFrozen: number;
  errorCode: string | null;
};

export function emptyResult(): WbDeliverySyncResult {
  return {
    acquired: false,
    newOrders: 0,
    completedOrders: 0,
    statuses: 0,
    chats: 0,
    chatEvents: 0,
    capturedCodes: 0,
    attachedGamepasses: 0,
    buyerNames: 0,
    cancellations: 0,
    shipped: 0,
    gateReminders: 0,
    newClaims: 0,
    gateFrozen: 0,
    errorCode: null,
  };
}

export function safeErrorCode(error: unknown): string {
  if (error instanceof WbDeliveryApiError) {
    return `${error.scope.toUpperCase()}_${error.status}_${error.providerCode}`.slice(0, 160);
  }
  const prismaCode = (error as { code?: unknown } | null)?.code;
  if (typeof prismaCode === "string") return `DB_${prismaCode}`.slice(0, 160);
  return "INTERNAL_SYNC_ERROR";
}

export async function touchCursor(db: Db, stream: string, data: Record<string, unknown> = {}) {
  await db.wbSyncCursor.upsert({
    where: { stream },
    create: { stream, ...data },
    update: data,
  });
}

export async function streamDue(db: Db, stream: string, cadenceMs: number, force: boolean) {
  if (force) return true;
  const cursor = await db.wbSyncCursor.findUnique({
    where: { stream },
    select: { lastSuccessAt: true },
  });
  return !cursor?.lastSuccessAt || Date.now() - cursor.lastSuccessAt.getTime() >= cadenceMs;
}

export async function acquireLease(db: Db) {
  const now = new Date();
  const leaseId = crypto.randomUUID();
  await db.wbSyncCursor.upsert({
    where: { stream: WORKER_STREAM },
    create: { stream: WORKER_STREAM },
    update: {},
  });
  const claimed = await db.wbSyncCursor.updateMany({
    where: {
      stream: WORKER_STREAM,
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: {
      leaseId,
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      lastAttemptAt: now,
      lastErrorCode: null,
    },
  });
  return claimed.count === 1 ? leaseId : null;
}

/** Держит замок, пока цикл идёт: длинный проход (WB отвечает медленно, большая пачка) не
 * должен пустить второго рядом. Возвращает «отпустить». */
export function keepLease(db: Db, leaseId: string): () => void {
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - startedAt > LEASE_RENEW_LIMIT_MS) return clearInterval(timer);
    db.wbSyncCursor.updateMany({
      where: { stream: WORKER_STREAM, leaseId },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
    }).catch((error) => console.warn("[WbDbsSync] замок не продлён:", safeErrorCode(error)));
  }, LEASE_RENEW_MS);
  return () => clearInterval(timer);
}

export async function releaseLease(db: Db, leaseId: string, errorCode: string | null) {
  await db.wbSyncCursor.updateMany({
    where: { stream: WORKER_STREAM, leaseId },
    data: {
      leaseId: null,
      leaseUntil: null,
      lastSuccessAt: errorCode ? undefined : new Date(),
      lastErrorCode: errorCode,
    },
  });
}

export async function audit(
  db: Db,
  marketplaceOrderId: string,
  type: string,
  idempotencyKey: string,
  payload: Record<string, string | number | boolean | null>,
) {
  await db.wbMarketplaceEvent.upsert({
    where: { idempotencyKey },
    create: { marketplaceOrderId, type, idempotencyKey, actor: "wb-sync", payload },
    update: {},
  });
}

export function isBuyerSender(sender: string) {
  return !/seller|supplier|manager/i.test(sender);
}

export const GUIDE_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || "https://robloxbank.ru").replace(/\/$/, "");
