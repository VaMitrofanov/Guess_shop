/* Данные покупателя для ИИ-поддержки — одни для всех каналов. */

import { memoryHints, splitFact } from "./support-autonomy";
import { customerContext, type PaAiOrder } from "./pa-ai-support";
import { loadReviewProofs, reviewProofAiLine, type ReviewProof } from "./review-proof";
import { CODE_VIAS, codeOrderContextLine } from "./order-contacts";
import { NOT_FOREIGN_REVIEW } from "./buyout-gate";
import { gamepassDiagnosis, orderProblemRu } from "./support-ai-facts";
import { expectedGamepassPrice } from "./gamepass-plan";
import { loadBuyerSnapshot, snapshotForAi } from "./buyer-snapshot";
import { ACTIVE_ORDER_STATUSES, PROBLEM_ORDER_STATUSES, inGroup } from "./order-status";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const RISK_KINDS = ["BAD_REVIEW", "REVIEW_FIXED", "REVIEW_DELETED", "CLAIM_OPENED", "REFUND_OPEN", "REFUND_AFTER_DELIVERY"];

function riskLine(r: { kind: string; wbCode: string | null; stars: number | null; starsBefore: number | null; text: string | null; occurredAt: Date }): string {
  const what = r.kind === "BAD_REVIEW" ? `отзыв ★${r.stars}`
    : r.kind === "REVIEW_FIXED" ? `отзыв исправлен ★${r.starsBefore}→★${r.stars}`
    : r.kind === "REVIEW_DELETED" ? `плохой отзыв ★${r.stars} удалён`
    : r.kind === "CLAIM_OPENED" ? "заявка на возврат" : "WB вернул деньги";
  return `${what} по заказу ${r.wbCode} (${new Date(r.occurredAt).toISOString().slice(0, 10)})${r.text ? `: «${r.text.slice(0, 120)}»` : ""}`;
}

export interface SupportCustomer {
  context: string;
  ownedCodes: string[];
  orders: Array<PaAiOrder & { heldReason?: string | null }>;
  /** Покупки кодов Robux (18.11.2026) — для строки карточки, когда заказов WB нет. */
  codeOrders: string[];
  /** Ключа Roblox у нас нет — проверили (`GuardOptions.noKey`). Есть или не узнали — поля нет. */
  noKey?: "wanted" | "unneeded";
}

const HISTORY_DAYS = 7;

/**
 * Что уже было с этим человеком за неделю в остальных чатах: каждый седьмой
 * пишет нам в два канала и больше. Переносим только закрытый словарь признаков
 * (`memoryHints`) — ни слов покупателя, ни ссылок, ни имён.
 */
async function recentHistory(db: Db, userId: string | null, codes: string[]): Promise<string> {
  const user = userId ? await db.user.findUnique({ where: { id: userId }, select: { tgId: true, vkId: true } }) : null;
  const peers = [...codes.map((c) => `wb:${c}`), ...(user?.tgId ? [`tg:${user.tgId}`] : []), ...(user?.vkId ? [`vk:${user.vkId}`] : [])];
  if (!peers.length) return "";
  return memoryHints(await db.aiSupportLog.findMany({
    where: { mode: "on", peerKey: { in: peers }, createdAt: { gte: new Date(Date.now() - HISTORY_DAYS * 86_400_000) } },
    select: { question: true, answer: true, channel: true, action: true, category: true },
    orderBy: { createdAt: "desc" }, take: 20,
  }));
}

/** Есть ли у нас ключ Roblox этого человека: по профилю или по нику заказа. `null` — узнать не вышло. */
async function keyStored(db: Db, userIds: string[], nicks: string[]): Promise<boolean | null> {
  if (!db.robloxApiKey) return null;
  if (!userIds.length && !nicks.length) return false;
  try {
    return Boolean(await db.robloxApiKey.findFirst({ where: { OR: [{ userId: { in: userIds } }, { robloxUsername: { in: nicks } }] }, select: { id: true } }));
  } catch {
    return null;
  }
}

/**
 * Контекст по профилю (`userId`) или по конкретным кодам заказов (чат WB знает
 * заказ, но не профиль). Причина заморозки — словами для покупателя (29.11.2026).
 */
export async function loadSupportCustomer(
  db: Db,
  who: {
    userId?: string | null; wbCodes?: string[]; name: string | null;
    /** Добавить, что уже было в других чатах. Только для собеседника, не для чужого кода. */
    history?: boolean;
  },
): Promise<SupportCustomer> {
  // + заказы, к которым профиль подключён с другого аккаунта (`OrderContact`, 17.11.2026).
  const where = who.userId
    ? { OR: [{ userId: who.userId }, { contacts: { some: { userId: who.userId, removedAt: null } } }] }
    : who.wbCodes?.length ? { wbCode: { in: who.wbCodes } } : null;
  const rows: Array<PaAiOrder & { gamepassId?: string | null; splitGamepasses?: Array<{ amount: number; gamepassId: string; purchasedAt: Date | null }>; heldReason?: string | null; userId?: string; contacts?: Array<{ via: string }> }> = where
    ? await db.wbOrder.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 5,
        select: {
          wbCode: true, amount: true, status: true, createdAt: true, completedAt: true, heldAt: true, heldReason: true,
          robloxUsername: true, gamepassUrl: true, gamepassId: true, isDirectOrder: true, userId: true,
          buyoutErrorCode: true, adminNote: true,
          splitGamepasses: { orderBy: { position: "asc" }, select: { amount: true, gamepassId: true, purchasedAt: true } },
          ...(who.userId ? { contacts: { where: { userId: who.userId, removedAt: null }, select: { via: true } } } : {}),
        },
      }).catch(() => [])
    : [];
  // ↩ Заявка на возврат на WB (27.11.2026): про неё покупатель знает сам, и ИИ
  // отвечает на «что с заказом» правдой — выкуп остановлен, деньги вернёт WB.
  const claims = new Map<string, "open" | "refunded">();
  if (rows.length) {
    const mps: Array<{ claimOpenedAt: Date | null; claimResolvedAt: Date | null; cancelledAt: Date | null; wbCode: { code: string } | null }> =
      await db.wbMarketplaceOrder.findMany({
        where: { wbCode: { code: { in: rows.map((o) => o.wbCode) } }, claimOpenedAt: { not: null } },
        select: { claimOpenedAt: true, claimResolvedAt: true, cancelledAt: true, wbCode: { select: { code: true } } },
      }).catch(() => []);
    for (const m of mps) {
      if (!m.wbCode?.code) continue;
      if (m.cancelledAt) claims.set(m.wbCode.code, "refunded");
      else if (!m.claimResolvedAt) claims.set(m.wbCode.code, "open");
    }
  }
  // Подключённому по нику или пассу код заказа не называем: ник публичный.
  const orders: SupportCustomer["orders"] = rows.map(({ userId, contacts, ...o }) => {
    const watchedVia = who.userId && userId !== who.userId ? contacts?.[0]?.via ?? "unknown" : undefined;
    const claim = claims.get(o.wbCode)
      ?? (/^Возврат на WB одобрен/.test(o.heldReason ?? "") ? "refunded" as const : null);
    // Внутренние поля (заметка админа, код ошибки, ID пасса) модели не уходят — только перевод.
    const { adminNote, buyoutErrorCode, gamepassId: _gp, splitGamepasses: _parts, ...pub } = o as typeof o & { adminNote?: string | null; buyoutErrorCode?: string | null; gamepassId?: string | null };
    // 29.11.2026: пасс, принятый по ID (без ссылки), модель видела как «пасса нет»
    // и просила его снова (VK7GZY3). Ник, введённый на сайте, лежит только в
    // заметке «[НИК? …] ник» — без него модель переспрашивала ник (PZPTMYM, N2FGRLC).
    const siteNick = !pub.robloxUsername ? [...(adminNote ?? "").matchAll(/\[НИК\?[^\]]*\]\s*([A-Za-z0-9_]{3,20})/g)].pop()?.[1] ?? null : null;
    const withClaim = {
      ...pub, gamepassUrl: pub.gamepassUrl ?? (_gp || _parts?.length ? "принят по ID" : null), siteNick,
      wbClaim: claim, problem: orderProblemRu({ ...o, adminNote, buyoutErrorCode }),
    };
    return watchedVia && !CODE_VIAS.includes(watchedVia) ? { ...withClaim, wbCode: "скрыт — подключён по нику, код не называть" } : withClaim;
  });
  // Не возвращаем код через историю отзывов, диагностику или снимок.
  const visible = rows.filter((o, i) => orders[i].wbCode === o.wbCode);
  const ownedCodes = visible.filter(o => who.userId && o.userId === who.userId).map(o => o.wbCode);
  const wbNotes = visible.length
    ? (await db.riskEvent.findMany({
        where: { wbCode: { in: visible.map((o) => o.wbCode) }, ...NOT_FOREIGN_REVIEW, kind: { in: RISK_KINDS } },
        orderBy: { occurredAt: "desc" }, take: 5,
        select: { kind: true, wbCode: true, stars: true, starsBefore: true, text: true, occurredAt: true },
      }).catch(() => [])).map(riskLine)
    : [];
  // 🎟 Покупки кодов Robux (18.11.2026): раньше ИИ их не видел и отвечал «заказов нет».
  const codeOrders: string[] = who.userId
    ? (await db.codeOrder.findMany({
        where: {
          status: { in: ["PAID", "ISSUED"] }, refundedAt: null,
          OR: [{ creatorUserId: who.userId }, { contacts: { some: { userId: who.userId, removedAt: null } } }],
        },
        orderBy: { createdAt: "desc" }, take: 3,
        select: { denomination: true, status: true, createdAt: true, issuedAt: true },
      }).catch(() => [])).map((o: { denomination: number; status: string; createdAt: Date; issuedAt: Date | null }) =>
        codeOrderContextLine({ amount: o.denomination, status: o.status, createdAt: o.createdAt, issuedAt: o.issuedAt }))
    : [];
  const known = Boolean(who.userId) || orders.length > 0;
  // 🔎 Пасс живого заказа — проверка прямо сейчас (27.11.2026). Один заказ, до 7 с.
  const facts: string[] = [];
  // 🔎 Пруф плохого отзыва у замороженных (01.12.2026): «я не оставлял» — отвечаем фактом WB.
  const heldCodes = visible.filter((o) => o.heldAt).map((o) => o.wbCode);
  if (heldCodes.length) {
    const proofs = await loadReviewProofs(db, heldCodes).catch(() => new Map<string, ReviewProof>());
    for (const p of proofs.values()) if (p.exact) facts.push(reviewProofAiLine(p));
  }
  const live = visible.find(o => (inGroup(o.status, ACTIVE_ORDER_STATUSES) || inGroup(o.status, PROBLEM_ORDER_STATUSES)) &&
    (o.splitGamepasses?.length || o.gamepassUrl || o.gamepassId));
  const parts = live?.splitGamepasses ?? [];
  const next = parts.find(p => !p.purchasedAt);
  if (live && parts.length) facts.push(`${live.wbCode}: ${splitFact(parts)}`);
  if (live && (!parts.length || next)) {
    // Пасс уже в заказе: его цену и сверяем — у старых заказов это бывает один пасс больше 1500.
    const expected = expectedGamepassPrice(next?.amount ?? live.amount);
    const line = await gamepassDiagnosis(next?.gamepassId ?? live.gamepassId ?? live.gamepassUrl, expected).catch(() => null);
    if (line) facts.push(`${line} (заказ ${live.wbCode})`);
  }
  // 🧾 У клиента сейчас (13.12.2026, `buyer-snapshot.ts`): ник, игра, пасс, ключ —
  // фактами по живому заказу (или последнему), чтобы не переспрашивать то, что знаем.
  const snapOrder = visible.find((o) => inGroup(o.status, ACTIVE_ORDER_STATUSES) || inGroup(o.status, PROBLEM_ORDER_STATUSES)) ?? visible[0];
  if (snapOrder) {
    const snap = snapshotForAi(await loadBuyerSnapshot(db, { code: snapOrder.wbCode }).catch(() => null));
    if (snap) facts.push(snap);
  }
  // 🔑 Нет ключа — так и говорим: иначе модель верит покупателю на слово и отвечает «ключ получили».
  const userIds = [...new Set([who.userId, ...visible.map((o) => o.userId)].filter(Boolean) as string[])];
  const nicks = [...new Set(orders.map((o) => (o.robloxUsername ?? o.siteNick ?? "").trim().toLowerCase()).filter(Boolean))];
  const stored = await keyStored(db, userIds, nicks);
  const waitsForPass = !orders.length || orders.some((o) => o.status === "AWAITING_GAMEPASS");
  if (stored === false && waitsForPass) {
    facts.push("Ключ Roblox: у нас его НЕТ. Покупатель пишет, что прислал, — значит, не дошёл: попроси скопировать его кнопкой Copy Key To Clipboard и прислать целиком, одним сообщением.");
  } else if (stored && !orders.length) {
    facts.push("Ключ Roblox: сохранён у нас — к первому заказу применим сами.");
  }
  if (who.history) {
    const hints = await recentHistory(db, userIds[0] ?? null, visible.map((o) => o.wbCode)).catch(() => "");
    if (hints) facts.push(`Уже было за последнюю неделю (во всех чатах, могло устареть): ${hints}.`);
  }
  return {
    ownedCodes, context: customerContext({ name: who.name, known, orders, wbNotes, codeOrders, facts }), orders, codeOrders,
    ...(stored === false ? { noKey: waitsForPass ? "wanted" as const : "unneeded" as const } : {}),
  };
}
