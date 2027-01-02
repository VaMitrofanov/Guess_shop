import "server-only";

import { prisma } from "@/lib/prisma";
import { batchUpdateGoogleSheetStructural, isGoogleSheetsConfigured, listGoogleSheets, type GoogleSheetsRequest } from "@/lib/google-sheets";
import { RBXRUBY_RESULT, RBXRUBY_SUBMIT } from "@/lib/rbxruby-buyout";
import { appendRowsRequest, isDefaultSheetTitle, newWeekRequests, sheetRow, sheetWeekOf, socialOf, type SheetRowInput } from "@/lib/rbxruby-sheet-format";
import { extractDeliveryCode } from "../../bots/shared/wb-delivery-crypto";

/* ─────────────────────────────────────────────────────────────────────────────
   📒 Выгрузка выкупов RBXRUBY в Google Таблицу (30.11.2026). Каждый выкуп
   площадки (итог `Completed`, у разбитого — каждая часть) — строка в листе своей
   недели. Зовётся из тика (раз в минуту), но работает не чаще раза в 3 минуты;
   в Google ходит, только если есть новые выкупы: список листов + один batchUpdate.

   Таблица — `metadata.spreadsheetId` курсора `rbxruby-sheet` (не env и не код:
   репозиторий публичный); без него и без сервисного аккаунта — молча ничего.
   Курсор — время последнего выгруженного итога + id итогов в ту же миллисекунду.
   ───────────────────────────────────────────────────────────────────────── */

const STREAM = "rbxruby-sheet";
const EVERY_MS = 3 * 60_000;
const BATCH = 200;

type SheetCursor = {
  spreadsheetId?: string;
  lastAt?: string;
  lastIds?: string[];
  /** Первая выгрузка уже была — пустой «Лист1» больше не трогаем. */
  initialized?: boolean;
  rows?: number;
  lastError?: string | null;
};

let lastRun = 0;
let running: Promise<{ added: number } | null> | null = null;

/** Выгрузить новые выкупы. `force` — мимо паузы в 3 минуты (скрипт, тест). */
export function syncRbxrubySheet(opts: { force?: boolean } = {}): Promise<{ added: number } | null> {
  if (running) return running;
  if (!opts.force && Date.now() - lastRun < EVERY_MS) return Promise.resolve(null);
  lastRun = Date.now();
  running = run().finally(() => { running = null; });
  return running;
}

async function readCursor(): Promise<SheetCursor> {
  const row = await prisma.wbSyncCursor.findUnique({ where: { stream: STREAM } });
  return (row?.metadata ?? {}) as SheetCursor;
}

async function writeCursor(meta: SheetCursor, error: string | null): Promise<void> {
  const data = { metadata: JSON.parse(JSON.stringify(meta)), lastAttemptAt: new Date(), ...(error ? { lastErrorCode: error.slice(0, 200) } : { lastSuccessAt: new Date(), lastErrorCode: null }) };
  await prisma.wbSyncCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, ...data }, update: data });
}

async function run(): Promise<{ added: number } | null> {
  if (!isGoogleSheetsConfigured()) return null;
  const meta = await readCursor();
  if (!meta.spreadsheetId) return null;

  const since = meta.lastAt ? new Date(meta.lastAt) : new Date(0);
  const skip = new Set(meta.lastIds ?? []);
  const events = (await prisma.orderEvent.findMany({
    where: { type: RBXRUBY_RESULT, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    select: { id: true, createdAt: true, payload: true, orderId: true },
  })).filter((e) => !skip.has(e.id));
  if (!events.length) return { added: 0 };
  const done = events.filter((e) => (e.payload as { status?: string }).status === "Completed");

  const rows = await buildRows(done);
  try {
    if (rows.length) {
      const sheets = await listGoogleSheets(meta.spreadsheetId);
      const have = new Set(sheets.map((s) => s.sheetId));
      const requests: GoogleSheetsRequest[] = [];
      const byWeek = new Map<number, { week: ReturnType<typeof sheetWeekOf>; rows: ReturnType<typeof sheetRow>[] }>();
      for (const r of rows) {
        const week = sheetWeekOf(r.at);
        const bucket = byWeek.get(week.sheetId) ?? { week, rows: [] };
        bucket.rows.push(sheetRow(r));
        byWeek.set(week.sheetId, bucket);
      }
      // Недели по возрастанию: каждая новая встаёт первой — сверху окажется самая свежая.
      for (const { week } of [...byWeek.values()].sort((a, b) => a.week.sheetId - b.week.sheetId)) {
        if (!have.has(week.sheetId)) requests.push(...newWeekRequests(week));
      }
      for (const { week, rows: list } of byWeek.values()) requests.push(appendRowsRequest(week.sheetId, list));
      if (!meta.initialized) {
        for (const s of sheets) if (isDefaultSheetTitle(s.title) && !byWeek.has(s.sheetId)) requests.push({ deleteSheet: { sheetId: s.sheetId } });
      }
      await batchUpdateGoogleSheetStructural(meta.spreadsheetId, requests);
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.warn("[rbxruby-sheet]", why);
    await writeCursor({ ...meta, lastError: why }, why).catch(() => {});
    return null;
  }

  const lastAt = events[events.length - 1].createdAt;
  const sameMs = events.filter((e) => e.createdAt.getTime() === lastAt.getTime()).map((e) => e.id);
  await writeCursor({
    ...meta,
    lastAt: lastAt.toISOString(),
    lastIds: lastAt.getTime() === since.getTime() ? [...skip, ...sameMs] : sameMs,
    initialized: meta.initialized || rows.length > 0,
    rows: (meta.rows ?? 0) + rows.length,
    lastError: null,
  }, null);
  return { added: rows.length };
}

type ResultEvent = { id: string; createdAt: Date; payload: unknown; orderId: string };

async function buildRows(done: ResultEvent[]): Promise<SheetRowInput[]> {
  if (!done.length) return [];
  const extIds = done.map((e) => String((e.payload as { extId?: string }).extId ?? ""));
  const [orders, submits] = await Promise.all([
    prisma.wbOrder.findMany({
      where: { id: { in: [...new Set(done.map((e) => e.orderId))] } },
      select: { id: true, wbCode: true, amount: true, robloxUsername: true, user: { select: { tgId: true, vkId: true, username: true, name: true } } },
    }),
    prisma.orderEvent.findMany({
      where: { idempotencyKey: { in: extIds.map((id) => `rbxruby:submit:${id}`) }, type: RBXRUBY_SUBMIT },
      select: { idempotencyKey: true, payload: true },
    }),
  ]);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const partByExt = new Map(submits.map((s) => [s.idempotencyKey.replace(/^rbxruby:submit:/, ""), Number((s.payload as { partAmount?: number }).partAmount) || 0]));

  // Код доставки DBS: последнее сообщение покупателя в чате WB, где он был. Доставка к
  // выкупу уже закрыта (сначала доставка, потом гейт), так что код погашен.
  const markets = await prisma.wbMarketplaceOrder.findMany({
    where: { wbCode: { code: { in: orders.map((o) => o.wbCode) } } },
    select: {
      wbCode: { select: { code: true } },
      chatEvents: { where: { containsDeliveryCode: true }, orderBy: { sentAt: "desc" }, take: 5, select: { textRedacted: true, sender: true } },
    },
  });
  const deliveryByCode = new Map<string, string>();
  for (const m of markets) {
    if (!m.wbCode) continue;
    const list = [...m.chatEvents.filter((c) => c.sender === "client"), ...m.chatEvents];
    const code = list.map((c) => extractDeliveryCode(c.textRedacted ?? "")).find(Boolean);
    if (code) deliveryByCode.set(m.wbCode.code, code);
  }

  return done.flatMap((e): SheetRowInput[] => {
    const o = orderById.get(e.orderId);
    if (!o) return [];
    const p = e.payload as { extId?: string; uuid?: string; rate?: number; price?: number; robloxUsername?: string; buyerRobloxUsername?: string };
    return [{
      wbCode: o.wbCode,
      deliveryCode: deliveryByCode.get(o.wbCode) ?? null,
      // Номер, который RBXRUBY показывает у себя в списке, — первые 8 символов uuid (как в ленте).
      extCode: p.uuid ? p.uuid.slice(0, 8) : null,
      robloxNick: p.robloxUsername ?? o.robloxUsername,
      social: socialOf(o.user),
      amount: partByExt.get(String(p.extId ?? "")) || o.amount,
      at: e.createdAt,
      rate: Number(p.rate) > 0 ? Number(p.rate) : null,
      usd: Number(p.price) >= 0 && p.price != null ? Math.round(Number(p.price) * 1000) / 1000 : null,
      seller: p.buyerRobloxUsername ?? null,
    }];
  });
}
