/* ─────────────────────────────────────────────────────────────────────────────
   Пасс из чата WB, по которому заказа так и не появилось (01.01.2027, ESVPTWB).

   Синк разбирает сообщение один раз, в момент прихода. Roblox не ответил, бот
   перезапускался или правило промолчало — пасс терялся навсегда, а воркер
   отвечал покупателю «пасс получили, проверим». Воркер раз в минуту смотрит
   чаты за трое суток: пасс есть, заказа по коду нет — проводит его через те же
   проверки, что и синк (`tryAttachGamepassFromChat`). Идёт до ответа ИИ: тот
   видит уже созданный заказ.
   ───────────────────────────────────────────────────────────────────────── */

import { isBuyerSender } from "./wb-chat-ai";
import { findGamepassRefsInChatText, loadSplitParts, tryAttachGamepassFromChat, type ChatGamepassDb } from "./wb-chat-gamepass";
import { dbsRef } from "./wb-dbs-thread";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const WINDOW_MS = 72 * 3600_000;
/** Свежее сообщение разбирает синк — не мешаем ему. */
const MIN_AGE_MS = 90_000;
/** Roblox не ответил — пробуем снова, но не чаще. */
const RETRY_MS = 3600_000;
const PER_PASS = 5;

interface PassMessage {
  wbEventId: string;
  sender: string;
  textRedacted: string | null;
  marketplaceOrderId: string;
  marketplaceOrder: { wbOrderId: string; nmId: number | null; wbCode: { code: string } | null };
}

const decidedKey = (wbEventId: string) => `chat-pass:${wbEventId}`;

/** Пасс из этого сообщения уже решён (заказ создан или отказ ушёл оператору) — второй раз не разбираем. */
export async function markChatPassDecided(db: Db, marketplaceOrderId: string, wbEventId: string, outcome: string): Promise<void> {
  await db.wbMarketplaceEvent.create({
    data: { marketplaceOrderId, type: "CHAT_PASS_DECIDED", idempotencyKey: decidedKey(wbEventId), actor: "wb-chat", payload: { outcome } },
  }).catch(() => undefined);
}

export async function pickUpChatPasses(db: Db, now = Date.now(), signal?: AbortSignal): Promise<{ created: number; refused: number }> {
  const out = { created: 0, refused: 0 };
  const messages: PassMessage[] = await db.wbBuyerChatEvent.findMany({
    where: {
      sentAt: { gte: new Date(now - WINDOW_MS), lte: new Date(now - MIN_AGE_MS) },
      containsDeliveryCode: false, textRedacted: { not: null },
      marketplaceOrder: { isTest: false, cancelledAt: null, claimOpenedAt: null, wbCodeId: { not: null } },
    },
    orderBy: { sentAt: "desc" }, take: 2000,
    select: {
      wbEventId: true, sender: true, textRedacted: true, marketplaceOrderId: true,
      marketplaceOrder: { select: { wbOrderId: true, nmId: true, wbCode: { select: { code: true } } } },
    },
  });

  // Сообщения покупателя с пассом по заказам, свежие первыми: последний присланный пасс важнее прежнего.
  const byCode = new Map<string, PassMessage[]>();
  for (const m of messages) {
    const code = m.marketplaceOrder.wbCode?.code;
    if (!code || !isBuyerSender(m.sender)) continue;
    if (!findGamepassRefsInChatText(m.textRedacted ?? "", m.marketplaceOrder.nmId).length) continue;
    byCode.set(code, [...(byCode.get(code) ?? []), m]);
  }
  if (!byCode.size) return out;
  const started: Array<{ wbCode: string }> = await db.wbOrder.findMany({ where: { wbCode: { in: [...byCode.keys()] } }, select: { wbCode: true } });
  for (const { wbCode } of started) byCode.delete(wbCode);

  let tried = 0;
  for (const [wbCode, list] of byCode) {
    if (signal?.aborted || tried >= PER_PASS) break;
    const { wbEventId, marketplaceOrderId, marketplaceOrder } = list[0];
    if (await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: decidedKey(wbEventId) }, select: { id: true } })) continue;
    // Набор уже копится — недостающие пассы попросили, ждём их от покупателя.
    if ((await loadSplitParts(db, { id: wbCode, wbCode })).length) continue;
    try {
      await db.wbMarketplaceEvent.create({
        data: { marketplaceOrderId, type: "CHAT_PASS_RETRY", idempotencyKey: `chat-pass-try:${wbEventId}:${Math.floor(now / RETRY_MS)}`, actor: "wb-chat-ai", payload: { code: wbCode } },
      });
    } catch {
      continue; // в этот час уже пробовали
    }
    tried++;
    const ref = await dbsRef(db, marketplaceOrderId, marketplaceOrder.wbOrderId);
    const outcome = await tryAttachGamepassFromChat(db as ChatGamepassDb, {
      ref, wbCode, nmId: marketplaceOrder.nmId, text: list.map((m) => m.textRedacted).join("\n"),
    });
    if (outcome.kind === "attached") out.created++;
    if (outcome.kind === "rejected") out.refused++;
    if (outcome.kind === "attached" || outcome.kind === "rejected") await markChatPassDecided(db, marketplaceOrderId, wbEventId, outcome.kind);
  }
  return out;
}
