import type { OrderSource, Prisma, WbOrderStatus } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { after, NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import { lockManualBuy, rbxrubyBusyMessage } from "@/lib/rbxruby-buyout";
import { prisma } from "@/lib/prisma";
import { notifyOrderCompleted, notifyOrderRejected, notifyRebind, notifyGamepassAttached, notifyGpWatchPing, notifyRegionalPriceNeeded } from "@/lib/twa-notify";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { getGamepassDetails, getGamepassById, getRobloxUserById } from "@/lib/roblox";
import { apiKeyOwnerId, isOrderNick } from "../../../../../bots/shared/api-key-owner";
import { parseGamepassRef, parseGamepassRefs } from "@/lib/gamepass-id";
import { EDITABLE_STATUSES, ERRORABLE_STATUSES, QUEUEABLE_STATUSES, REBINDABLE_STATUSES, REJECTABLE_STATUSES } from "@/lib/order-actions";
import { parseGamepassCard } from "../../../../../bots/shared/roblox-reads";
import { gpLiveKey } from "@/lib/gp-live-key";
import {
  BuyoutError,
  purchaseGamepassWithCookie,
  resolveGamepass,
  resolveGamepassForBuyer,
  verifyGamepassOwnership,
  type ResolvedGamepass,
} from "@/lib/roblox-buyout";
import { browserFailureMessage, isBrowserInfrastructureFailure } from "@/lib/browser-purchase";
import { buildGamepassPurchaseScript, gamepassPageUrl } from "@/lib/roblox-purchase-script";
import {
  BUYOUT_ERROR_LEGACY_PURCHASE_FLOW,
  BUYOUT_ERROR_REGIONAL_PRICE,
  PRICE_TOL,
  checkGamepassPrice,
  expectedGamepassPrice,
  sellerMatchesOrder,
} from "@/lib/purchase-guard";
import { buildOrderProfitSnapshot } from "@/lib/order-profit";
import { appendOrderAudit, buildRebuyData, buildRestoreToBuyoutData } from "@/lib/order-recovery";
import { BUYOUT_EVENT_TYPES, buyoutFactsFromEvents, type BuyoutEventRow } from "@/lib/buyout-summary";
import { loadSnapshotFocusMany, type SnapshotListOrder } from "../../../../../bots/shared/buyer-snapshot";
import { closeManual, deliverCompletion, markManualPart, completionPending, queueCompletion } from "@/lib/order-completion";
import { recordCompletedNotice } from "@/lib/notice-delivery";
import { notifyRetailBuyoutAdmins } from "@/lib/buyout-admin-notify";
import { generateDirectCode } from "@/lib/twa-direct";
import { directPrice } from "@/lib/retail-pricing";
import { directPatchForSource, isDirectSource } from "@/lib/order-direct";
import { isUnpaidDirect } from "@/lib/buyout-queue";
import {
  assertSplitCoversOrder,
  buildSplitParts,
  describeSplitProgress,
  MAX_SPLIT_PARTS,
  nextUnpurchasedPart,
  partPriceMatches,
  singlePassRefusal,
  splitChargedTotal,
  splitEditRefusal,
  splitIsComplete,
  SplitError,
  type StoredPart,
} from "@/lib/order-gamepass-split";
import { FLAG_META, ackFlags } from "../../../../../bots/shared/order-flags";
import { moveOrder, planOrderMove } from "../../../../../bots/shared/order-status";
import { ORDER_CHANGED_TEXT, liveOrdersOnPasses, passRows, putPassesOnOrder } from "../../../../../bots/shared/flows/order-passes";
import { normalizeParts, partsByPrice } from "../../../../../bots/shared/gamepass-acceptance";
import { revertWebOrderBenefits } from "@/lib/web-order-benefits";
import {
  TAB_SQL,
  buildTabWhere, isGamepassExportTab, loadGamepassExport, orderByForTab,
  type FilterTab,
} from "@/lib/order-queue";
import {
  PROBLEM_HOLD_ACTOR,
  assertOrderBuyable,
  heldRefusal,
  holdByCode,
  normalizeHoldCode,
  releaseByCode,
} from "@/lib/order-hold";
import { humanNoteLine, prependNote } from "../../../../../bots/shared/order-hold";
import { isRevokedCode } from "@/lib/wb-code-revocation";
import {
  buildNarrowWhere, isNarrowed, loadOrderSlices, parseNarrow, type OrderSlicesPayload,
} from "@/lib/order-slices";
import { gateCodesForWbOrderNumber } from "@/lib/wb-order-number-search";
import { resolveWbOrderSource } from "../../../../../bots/shared/wb-order-source";
import { gamepassAutocreateEnabled } from "@/lib/gamepass-autocreate-flag";
import { verifyGamePassKeyViaBridge } from "@/lib/roblox-gamepass-create";
import { createPassesWithKey } from "@/lib/gamepass-key-create";
import { closingPasses, createTargetsFor, needsSplit, needsSplitMessage, netFromPrice, passAmountFor, passPriceLabel, passPricesText, passesText } from "@/lib/gamepass-plan";
import { gpWatchKey } from "../../../../../bots/shared/gp-watch-ping";
import { rememberRobloxApiKey } from "@/lib/roblox-api-key-store";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { notifyAdminsKeyCreated, passNeedsHands } from "@/lib/gamepass-key-admin-notify";
import { notifyBuyerStep, notifyGamepassCreatedForBuyer, notifyHeldOrderPassForBuyer } from "@/lib/twa-notify";
import { BUYER_STEP_EVENT, buyerStepEventText, isBuyerStepKind } from "../../../../../bots/shared/buyer-step";
import { addOrderContact, listOrderContacts, removeOrderContact } from "../../../../../bots/shared/order-contacts";
import { PLACE_HELP_EVENT } from "../../../../../bots/shared/no-place";
import { BUYER_STEP_STATUSES } from "@/lib/gamepass-tools";
import { JOURNEY_EVENT_TYPES, trimJourneyPayload } from "@/lib/buyer-journey";
import { parseExperienceRef } from "../../../../../bots/shared/roblox-owned-games";
import { countHoldKinds } from "@/lib/hold-kinds";
import { riskInfoForCodes, type OrderRisk } from "@/lib/order-risk";
import { loadOrderContacts, type OrderContactSummary } from "@/lib/order-contact";
import { countQualifiedInvites } from "@/lib/codes/referral";
import { keyCreateVerdict } from "../../../../../bots/shared/gamepass-create-messages";
import { parkRobloxKey } from "../../../../../bots/shared/parked-key";
import { MAX_KEY_LEN, looksLikeApiKey } from "../../../../../bots/shared/gamepass-autocreate";
import { exactName } from "../../../../../bots/shared/search-keys";

const VALID_STATUSES = ["AWAITING_PAYMENT", "PAYMENT_PENDING", "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "COMPLETED", "REJECTED", "ERROR"] as const;
type OrderStatus = typeof VALID_STATUSES[number];
// «Ждут ссылку»: первые N карточек — самые свежие (клиент ещё тёплый), дальше
// хвост очереди от самых старых к новым.
const AWAITING_LINK_HEAD = 5;
// «Требуют внимания» (секция на вкладке «Все»): пороги просроченности —
// в @/lib/order-queue, общие с веб-админкой.
const ATTENTION_TAKE = 50;

let cachedCounts: {
  data: Record<string, number>;
  sums: Record<string, number>;
  oldest: Record<string, string | null>;
  /** Шапка среза: деньги, полосы, препятствия, возраст, «сегодня». */
  slices: OrderSlicesPayload;
  ts: number;
} | null = null;
const COUNT_CACHE_TTL = 30_000;

// ── П5: живая цена геймпасса для карточек очереди (кэш product-info) ────────
/** `live` — ответ первоисточника; `mirror` — кэширующее зеркало roproxy. */
type GpInfo = { price: number | null; isForSale: boolean; source: "live" | "mirror" };
const gpInfoCache = new Map<string, GpInfo & { ts: number }>();
/** Кэш только для списков очереди; правка заказа всегда спрашивает заново. */
const GP_INFO_TTL = 2 * 60_000;

function gpIdOf(url: string | null | undefined): string | null {
  const m = url?.match(/game-pass(?:es)?\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * Живая цена пасса.
 *
 * Проверенный ответ моста или Roblox. Зеркало — только для справки.
 */
async function getGpInfoCached(gpId: string, opts: { fresh?: boolean } = {}): Promise<GpInfo | null> {
  const hit = gpInfoCache.get(gpId);
  if (!opts.fresh && hit && Date.now() - hit.ts < GP_INFO_TTL) return hit;
  const remember = (info: GpInfo): GpInfo => {
    gpInfoCache.set(gpId, { ...info, ts: Date.now() });
    return info;
  };

  const card = await getGamepassDetails(gpId).catch(() => null);
  if (card) return remember({ price: card.isActive ? card.price : null, isForSale: card.isActive, source: "live" });

  try {
    const r = await fetch(`https://apis.roproxy.com/game-passes/v1/game-passes/${gpId}/product-info`, {
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (r.ok) {
      const mirror = parseGamepassCard(await r.json(), gpId);
      if (mirror) return { price: mirror.isActive ? mirror.price : null, isForSale: mirror.isActive, source: "mirror" };
    }
  } catch { /* нет данных */ }
  return null;
}

/**
 * Пассы, вписанные оператором в новый заказ: живые цены и номинал каждой части.
 * Сумму прямого заказа задают сами пассы, у остальных набор обязан сойтись с
 * номиналом. Больше 1500 R$ на руки одним пассом — отказ с обеих сторон.
 */
async function readManualPasses(ids: string[], order: { amount: number; direct: boolean }) {
  const cards = new Map(await Promise.all(
    [...new Set(ids)].map(async (id) => [id, await getGpInfoCached(id, { fresh: true })] as const),
  ));
  const unread = ids.find((id) => !cards.get(id)?.price || cards.get(id)!.isForSale === false);
  if (unread) return { ok: false as const, error: `Не удалось подтвердить цену геймпасса ${unread} или он снят с продажи` };
  const passes = ids.map((id) => ({ gamepassId: id, price: cards.get(id)!.price! }));
  const priceTotal = passes.reduce((sum, pass) => sum + pass.price, 0);
  const net = passes.map((pass) => ({ gamepassId: pass.gamepassId, amount: netFromPrice(pass.price) }));
  const amount = order.direct ? net.reduce((sum, part) => sum + part.amount, 0) : order.amount;
  const shape = order.direct && net.length > 1 ? normalizeParts(ids[0], net, amount) : partsByPrice(amount, passes);
  return shape.ok ? { ok: true as const, amount, priceTotal, parts: shape.parts } : { ok: false as const, error: shape.message };
}

/* ── Данные пасса для ПРИВЯЗКИ (не для покупки) ──────────────────────────────
   Привязать разбиение и выкупить его — разные по цене ошибки, и источник
   данных у них поэтому разный.

   03.09.2026: разбиение спрашивало пасс только у серверного браузера
   (`resolveGamepassForBuyer`), а тот лежал — и вся операция падала с «Браузерный
   сервис выкупа недоступен». При этом разбиение НИЧЕГО не тратит: оно лишь
   записывает, какими пассами закрывается заказ. Деньги стережёт покупка, и она
   заново спрашивает донорскую цену и заново прогоняет ЦЕНА-СТОП и ПРОДАВЕЦ-СТОП
   прямо перед списанием — то есть уронить привязку из-за упавшего браузера
   значит потерять работу админа, ничего не выиграв в безопасности.

   Порядок источников: донорская цена (она точнее — видит региональную), потом
   публичная карточка через мост (`getGamepassById`; с российского хоста прямой
   путь до Roblox не работает вовсе, см. `roblox-bridge.ts`). Если не ответил
   никто — `info: null`, и вызывающий сам решает, что делать с непроверенной
   частью.
   ────────────────────────────────────────────────────────────────────────── */
interface BindingInfo {
  name: string;
  /** Цена, которую платит донор (у неё бывает региональная скидка). */
  price: number;
  /** Цена продавца — по ней и сверяется номинал части. */
  basePrice: number | null;
  sellerName: string | null;
  isForSale: boolean;
}

/** Сколько ждём каждый источник: разбиение — операция «на глазах», не крон. */
const BINDING_DONOR_BUDGET_MS = 20_000;
const BINDING_PUBLIC_BUDGET_MS = 15_000;

/** Ждать ответ не дольше бюджета; провал и таймаут неразличимы — оба `null`. */
function withBudget<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

async function resolveGamepassForBinding(
  gamepassId: string,
  cookie: string | null | undefined,
): Promise<{ info: BindingInfo | null; reason: string | null }> {
  let reason: string | null = null;
  if (cookie) {
    // Бюджет здесь не роскошь: preflight серверного браузера ждёт ответа до
    // 70 секунд, и лежащий браузер иначе держал бы модалку разбиения минуту
    // на каждый уникальный пасс.
    const donor = await withBudget(
      resolveGamepassForBuyer(gamepassId, cookie).then(
        (value) => ({ value, error: null as string | null }),
        (err: unknown) => ({ value: null, error: err instanceof Error ? err.message : "Roblox не ответил" }),
      ),
      BINDING_DONOR_BUDGET_MS,
    );
    if (donor?.value) {
      const info = donor.value;
      return {
        info: {
          name: info.name ?? "Gamepass",
          price: info.price,
          basePrice: info.basePriceInRobux ?? info.price,
          sellerName: info.sellerName,
          isForSale: info.isForSale,
        },
        reason: null,
      };
    }
    reason = donor?.error ?? "донор не ответил вовремя";
  }

  const publicInfo = await withBudget(getGamepassById(gamepassId), BINDING_PUBLIC_BUDGET_MS);
  if (publicInfo) {
    return {
      info: {
        name: publicInfo.name ?? "Gamepass",
        price: publicInfo.price,
        basePrice: publicInfo.price,
        sellerName: publicInfo.creatorName ?? null,
        isForSale: publicInfo.isForSale !== false,
      },
      reason: null,
    };
  }
  return { info: null, reason: reason ?? "Roblox не ответил ни через донора, ни публично" };
}

// Дописать аудит-строку к adminNote (обрезка до 2000, как в attach-gamepass);
// одна и та же пометка повторно не дублируется (как annotateOnce автовыкупа).
async function appendAdminNote(orderId: string, line: string): Promise<void> {
  try {
    const o = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true } });
    if (o?.adminNote?.includes(line)) return;
    const prefix = o?.adminNote ? `${o.adminNote}\n` : "";
    await prisma.wbOrder.update({
      where: { id: orderId },
      data: { adminNote: `${prefix}${line}`.slice(0, 2000) },
    });
  } catch { /* best-effort: аудит не должен ронять выкуп */ }
}

/** Find a safe full-price pass owned by the same seller for this donor. */
async function findFullPriceReplacement(
  order: any,
  cookie: string,
  currentGpId: string,
  // У разбитого заказа замену ищем под номинал ЧАСТИ, а не всего заказа:
  // иначе на месте пасса за 1429 окажется пасс за 4286 и покупатель получит
  // втрое больше оплаченного.
  expectedAmount: number = order.amount,
): Promise<{ info: ResolvedGamepass; resolvedName: string } | null> {
  const nick = order.robloxUsername ?? order.probableNick;
  if (!nick) return null;
  const found = await searchForSalePassesByNick(nick).catch(() => null);
  if (!found || found.status !== "ok") return null;

  const expected = expectedGamepassPrice(expectedAmount);
  const plausible = found.passes.filter((pass) =>
    String(pass.gamepassId) !== currentGpId && Math.abs(pass.price - expected) <= 2,
  );
  if (plausible.length === 0) return null;

  const [referenced, splitReferenced] = await Promise.all([
    prisma.wbOrder.findMany({
      where: {
        id: { not: order.id },
        status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING", "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"] },
        gamepassUrl: { not: null },
      },
      select: { gamepassUrl: true },
    }),
    // Части разбитых заказов — включая ДРУГИЕ части этого же заказа. Повтор
    // пасса в разбиении admin ставит осознанно и разводит по донорам; замена
    // же выбирается автоматом, и совпади она с соседней частью — один донор
    // получил бы тот же пасс дважды и AlreadyOwned. Поэтому автозамена сюда
    // не смотрит.
    prisma.wbOrderGamepass.findMany({
      where: {
        OR: [
          { orderId: order.id },
          { order: { status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"] } } },
        ],
      },
      select: { gamepassId: true },
    }),
  ]);
  const usedIds = new Set<string>([
    ...referenced.map((row: any) => gpIdOf(row.gamepassUrl)).filter((id): id is string => Boolean(id)),
    ...splitReferenced.map((row: any) => String(row.gamepassId)),
  ]);

  for (const pass of plausible) {
    const passId = String(pass.gamepassId);
    if (usedIds.has(passId)) continue;
    let info: ResolvedGamepass;
    try {
      info = await resolveGamepassForBuyer(passId, cookie);
    } catch {
      continue;
    }
    if (!info.isForSale || info.hasUnsafeBuyerPrice) continue;
    if (!checkGamepassPrice(order.amount, info.price, info.basePriceInRobux).ok) continue;
    if (!sellerMatchesOrder(found.resolvedName, info.sellerName)) continue;
    // null means the ownership check itself is unavailable: fail closed.
    if (await verifyGamepassOwnership(cookie, passId) !== false) continue;
    return { info, resolvedName: found.resolvedName };
  }
  return null;
}

// Серьёзность внутри «Требуют внимания»: ошибка → подвисший выкуп →
// прямой ждёт оплату → давно ждут ссылку. Внутри группы — старые сверху
// (сортировка стабильная, базовый порядок createdAt asc сохраняется).
function attentionRank(o: { status: string }): number {
  if (o.status === "ERROR") return 0;
  if (o.status === "PENDING" || o.status === "IN_PROGRESS") return 1;
  if (o.status === "AWAITING_PAYMENT" || o.status === "PAYMENT_PENDING") return 2;
  return 3;
}

export async function GET(req: NextRequest) {
  // A1/A4: единый гейт — принимает и Bearer-пропуск TWA, и веб-сессию админа.
  // Не вторая дверь: оба доказательства сходятся к одному правилу (`ADMIN_IDS`).
  if (!await requireAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = req.nextUrl;
  const tab         = (searchParams.get("status") ?? "ALL") as FilterTab | OrderStatus;

  if (searchParams.get("export") === "gamepass-ids") {
    const exportTab = isGamepassExportTab(tab) ? tab : "BUYOUT";
    const data = await loadGamepassExport(exportTab);
    // ✋ «Руками»: в выгрузку донору — только то, что RBXRUBY сам не выкупит (30.11.2026).
    const rbxView = searchParams.get("rbx");
    if (exportTab === "BUYOUT" && (rbxView === "manual" || rbxView === "auto")) {
      const { rbxrubySplit } = await import("@/lib/rbxruby-buyout");
      const split = await rbxrubySplit().catch(() => null);
      if (split?.on) {
        const items = data.items.filter((item) => (item.orderId in split.auto) === (rbxView === "auto"));
        return NextResponse.json({
          ...data, items, total: items.length,
          totalRobux: items.reduce((sum, item) => sum + item.amount, 0),
          totalGrossRobux: items.reduce((sum, item) => sum + item.expectedPrice, 0),
          rbxHidden: data.items.length - items.length,
        });
      }
    }
    return NextResponse.json(data);
  }

  const page        = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
  const limit       = Math.min(50, Math.max(5, parseInt(searchParams.get("limit") ?? "20", 10)));
  const skip        = (page - 1) * limit;
  const qRaw        = (searchParams.get("q") ?? "").trim();
  const q           = qRaw.length >= 2 ? qRaw : "";
  const skipCounts  = searchParams.get("skipCounts") === "1";
  const lite        = searchParams.get("lite") === "1";
  const sourceFilter = searchParams.get("source") as string | null;

  const isVirtualTab = ["WORK", "ALL", "BUYOUT", "DIRECT", "NEW", "ERROR", "AWAITING_LINK", "STALE_LINK", "DONE", "REJECTED", "FAVORITES", "ATTENTION", "HELD", "FLAGGED"].includes(tab);
  const tabWhere = isVirtualTab
    ? buildTabWhere(tab as FilterTab)
    : (VALID_STATUSES.includes(tab as any) ? { status: tab } : {});
  // В поиске сортировка тоже своя: очередь ранжируют приоритетом и возрастом,
  // а найденное читают от свежего к старому.
  const orderBy = q ? { createdAt: "desc" as const }
    : isVirtualTab ? orderByForTab(tab as FilterTab) : { createdAt: "desc" as const };

  let searchWhere: any = {};
  if (q) {
    const qClean = q.replace(/^@/, "");
    const qDigits = q.replace(/\D/g, "");
    const isNumericId = qDigits.length >= 4 && qDigits.length / q.length >= 0.8;
    const orClauses: any[] = [
      { gamepassUrl:    { contains: q,           mode: "insensitive" } },
      { robloxUsername: { contains: qClean,      mode: "insensitive" } },
      // adminNote держит «вероятные» ники ([НИК? дата] ник) — ищем и по ним.
      { adminNote:      { contains: qClean,      mode: "insensitive" } },
      // Вероятный ник — отдельное поле с 22.08; искать его через `adminNote`
      // работало, только пока строку `[НИК? …]` никто не переписал.
      { probableNick:   { contains: qClean,      mode: "insensitive" } },
      { wbCode:         { contains: q.toUpperCase() } },
      { id:             { endsWith: q.toLowerCase() } },
      { user: { name:     { contains: q,         mode: "insensitive" } } },
      { user: { username: { contains: qClean,    mode: "insensitive" } } },
    ];
    if (isNumericId) {
      orClauses.push({ user: { tgId: { contains: qDigits } } });
      orClauses.push({ user: { vkId: { contains: qDigits } } });
      // U18: цифровой запрос — это ID геймпасса, ищем по индексу.
      orClauses.push({ gamepassId: qDigits });
      /* …а ещё это может быть номер заказа WB — то, чем покупатель называет
         свой заказ в чате. У `WbOrder` такого поля нет, связь идёт через код
         гейта, поэтому номер разворачивается в коды одним запросом к таблице
         доставки. Без этого поиск по `5674129925` находил строку доставки и
         ноль заказов (разбор 05.09.2026). */
      const dbsCodes = await gateCodesForWbOrderNumber(qDigits);
      if (dbsCodes.length) orClauses.push({ wbCode: { in: dbsCodes } });
    }
    searchWhere = { OR: orClauses };
  }

  const notTest = { isTest: false };
  const sourceWhere = sourceFilter && ["WB", "DIRECT", "MANUAL", "SITE"].includes(sourceFilter)
    ? { orderSource: sourceFilter }
    : {};
  // Сужение из шапки среза: тап по полосе источника, корзине возраста,
  // причине-препятствию или номиналу. Это фильтр поверх среза, а не другой
  // срез — границы вкладки (`tabWhere`) остаются в силе.
  const narrow = parseNarrow(searchParams);
  const narrowed = isNarrowed(narrow);
  const narrowWhere = narrowed && isVirtualTab ? buildNarrowWhere(tab as FilterTab, narrow) : {};
  /* Поиск идёт по ВСЕЙ базе, а не внутри среза.
     До 05.09.2026 к запросу подмешивались границы вкладки и сужение шапки:
     стоя в «К выкупу» и набрав код заказа из «Ждут ссылку», менеджер получал
     пустой экран — заказ существовал, просто лежал в другом срезе (владелец,
     NGS22UR). Срез — это способ РАБОТАТЬ с очередью; поиск — способ НАЙТИ
     заказ, и он обязан находить его везде. В какой вкладке заказ живёт,
     карточка скажет сама (`orderToTab`). */
  /* ✋/🤖 «К выкупу»: кого RBXRUBY выкупит сам, а кого только руками (30.11.2026).
     `rbx=manual|auto` сужает ленту на сервере (лента приходит страницами), счётчики
     обеих частей — в `rbxSplit`, у каждой строки — пометка `rbx`. */
  const rbxParam = searchParams.get("rbx");
  const rbxSplitData = tab === "BUYOUT" && !q
    ? await (await import("@/lib/rbxruby-buyout")).rbxrubySplit().catch(() => null)
    : null;
  const autoIds = rbxSplitData?.on ? Object.keys(rbxSplitData.auto) : [];
  const rbxFiltered = Boolean(rbxSplitData?.on) && (rbxParam === "manual" || rbxParam === "auto");
  const rbxWhere = !rbxFiltered ? {}
    : rbxParam === "auto" ? { id: { in: autoIds } }
    : autoIds.length ? { id: { notIn: autoIds } } : {};
  // Тот же отбор без `rbx` — для счётчиков обеих частей. `tabWhere` у вкладок шире типа Prisma (как и `where` ниже).
  const baseWhere = { AND: [notTest, tabWhere, sourceWhere, narrowWhere] } as unknown as Prisma.WbOrderWhereInput;
  const where = q
    ? { AND: [notTest, searchWhere] }
    : { AND: [notTest, tabWhere, sourceWhere, narrowWhere, rbxWhere] };

  const take = skipCounts ? limit + 1 : limit;
  const userInclude = {
    user: { select: {
      tgId: true, vkId: true, name: true, username: true,
      balance: true, reviewBonusGrantedAt: true,
    } },
    paymentAttempts: {
      orderBy: { createdAt: "desc" as const }, take: 1,
      select: { status: true, amountKopecks: true, refundedAmountKopecks: true },
    },
    // Части разбитого выкупа: карточка обязана показывать, сколько уже куплено,
    // иначе «выкуплено 1 из 3» выглядит как незакрытый заказ без объяснения.
    splitGamepasses: {
      orderBy: { position: "asc" as const },
      select: { id: true, gamepassId: true, amount: true, position: true, chargedPrice: true, purchasedAt: true },
    },
  };

  let ordersPromise: Promise<any[]>;
  if (q) {
    // Поиск — плоская выборка по всей базе: ни ранжирования «Требуют внимания»,
    // ни склейки «Ждут ссылку», иначе найденное зависит от того, где стояли.
    ordersPromise = prisma.wbOrder.findMany({ where, orderBy, skip, take, include: userInclude });
  } else if (tab === "ATTENTION") {
    // Секция небольшая по природе — берём одним куском (без пагинации)
    // и ранжируем по серьёзности уже в памяти.
    ordersPromise = prisma.wbOrder
      .findMany({ where, orderBy, take: ATTENTION_TAKE, include: userInclude })
      // Ручной приоритет выше серьёзности: его для того и ставят руками.
      .then((rows: any[]) => rows.sort((a, b) =>
        (a.priorityAt ? 0 : 1) - (b.priorityAt ? 0 : 1) || attentionRank(a) - attentionRank(b)));
  } else if (tab === "AWAITING_LINK" && !q) {
    ordersPromise = fetchAwaitingLinkHybrid(where, skip, take, userInclude);
  } else {
    ordersPromise = prisma.wbOrder.findMany({ where, orderBy, skip, take, include: userInclude });
  }

  const emptyCounts = {
    total: 0,
    counts: null as Record<string, number> | null,
    sums: null as Record<string, number> | null,
    oldest: null as Record<string, string | null> | null,
    slices: null as OrderSlicesPayload | null,
  };
  const countsPromise = skipCounts
    ? Promise.resolve(emptyCounts)
    : (async () => {
        if (!q) {
          // Сужение режет ленту, но не чипы: счётчики срезов остаются полными
          // (иначе тап по полосе «DBS 4» обнулял бы число, по которому в неё
          // и зашли), а `total` обязан считать именно суженную выборку —
          // на нём стоит пагинация.
          const narrowTotal = narrowed || rbxFiltered
            ? await prisma.wbOrder.count({ where })
            : null;
          if (cachedCounts && Date.now() - cachedCounts.ts < COUNT_CACHE_TTL) {
            return { total: narrowTotal ?? tabTotal(tab, cachedCounts.data), counts: cachedCounts.data, sums: cachedCounts.sums, oldest: cachedCounts.oldest, slices: cachedCounts.slices };
          }
          // Шапка среза идёт тем же кэшем, что и счётчики: оба читают ту же
          // таблицу тем же предикатом, и разъехавшийся TTL означал бы «14» в
          // чипе против «13 заказов» в шапке под ним.
          const slicesPromise = loadOrderSlices();
          // Заявки прямых заказов (DirectIntent, «ожидаем реквизиты») живут 24ч;
          // бейдж вкладки «Прямой» = заказы + заявки (клиент складывает сам).
          const intentsPromise: Promise<number> = prisma.directIntent.count({
            where: { status: "PENDING", createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } },
          }).catch(() => 0);
          // Все предикаты — из `TAB_SQL` (order-queue.ts): одно правило на ленту,
          // «Выкуп», значок и шапку среза.
          const countable = ["WORK", "BUYOUT", "DIRECT", "NEW", "ERROR", "AWAITING_LINK", "STALE_LINK", "DONE", "REJECTED", "FAVORITES", "ATTENTION", "HELD", "FLAGGED"] as const;
          const summable = ["BUYOUT", "DIRECT", "AWAITING_LINK", "STALE_LINK", "NEW", "ERROR", "HELD"] as const;
          const rows: any[] = await prisma.$queryRawUnsafe(`
            SELECT
              COUNT(*)::int AS "ALL",
              ${countable.map(k => `COUNT(*) FILTER (WHERE ${TAB_SQL[k]})::int AS "${k}"`).join(",\n              ")},
              ${summable.map(k => `COALESCE(SUM(amount) FILTER (WHERE ${TAB_SQL[k]}), 0)::int AS "SUM_${k}"`).join(",\n              ")},
              MIN(COALESCE("readyAt", "pendingAt")) FILTER (WHERE ${TAB_SQL.BUYOUT}) AS "OLDEST_BUYOUT",
              MIN("createdAt") FILTER (WHERE ${TAB_SQL.AWAITING_LINK}) AS "OLDEST_AWAITING_LINK",
              MIN("createdAt") FILTER (WHERE ${TAB_SQL.STALE_LINK}) AS "OLDEST_STALE_LINK"
            FROM "WbOrder"
            WHERE "isTest" = false
          `);
          const r = rows[0] ?? {};
          const counts: Record<string, number> = {};
          const sums: Record<string, number> = {};
          for (const k of ["WORK", "ALL", "BUYOUT", "DIRECT", "NEW", "ERROR", "AWAITING_LINK", "STALE_LINK", "DONE", "REJECTED", "FAVORITES", "ATTENTION", "HELD", "FLAGGED"] as const)
            counts[k] = Number(r[k] ?? 0);
          counts["INTENTS"] = await intentsPromise;
          for (const k of ["BUYOUT", "DIRECT", "AWAITING_LINK", "STALE_LINK", "NEW", "ERROR", "HELD"] as const)
            sums[k] = Number(r[`SUM_${k}`] ?? 0);
          const oldest: Record<string, string | null> = {
            BUYOUT: r["OLDEST_BUYOUT"] ? new Date(r["OLDEST_BUYOUT"]).toISOString() : null,
            AWAITING_LINK: r["OLDEST_AWAITING_LINK"] ? new Date(r["OLDEST_AWAITING_LINK"]).toISOString() : null,
            STALE_LINK: r["OLDEST_STALE_LINK"] ? new Date(r["OLDEST_STALE_LINK"]).toISOString() : null,
          };
          const slices = await slicesPromise;
          cachedCounts = { data: counts, sums, oldest, slices, ts: Date.now() };
          return { total: narrowTotal ?? tabTotal(tab, counts), counts, sums, oldest, slices };
        }
        const cnt = await prisma.wbOrder.count({ where });
        return { ...emptyCounts, total: cnt };
      })();

  // Подвкладки «Заморожены» по причине (30.10.2026) — тем же заходом, что лента.
  const heldKindsPromise = tab === "HELD" && !q && !skipCounts
    ? countHoldKinds(prisma).catch(() => null)
    : Promise.resolve(null);
  const [rawOrders, { total, counts, sums, oldest, slices }, heldKinds] = await Promise.all([ordersPromise, countsPromise, heldKindsPromise]);
  const hasMore = skipCounts && rawOrders.length > limit;
  const orders = hasMore ? rawOrders.slice(0, limit) : rawOrders;
  const finalTotal = skipCounts
    ? skip + orders.length + (hasMore ? limit : 0)
    : total;

  if (!lite) {
    const pageTgIds       = new Set<string>();
    const pageVkIds       = new Set<string>();
    const pageRobloxNicks = new Set<string>();
    for (const o of orders) {
      if (o.user?.tgId)       pageTgIds.add(String(o.user.tgId));
      if (o.user?.vkId)       pageVkIds.add(String(o.user.vkId));
      if (o.robloxUsername)   pageRobloxNicks.add(String(o.robloxUsername));
    }
    const completedWbOrders = orders.filter((o: any) => o.status === "COMPLETED" && !o.isDirectOrder);
    const wbCodeValues     = completedWbOrders.map((o: any) => o.wbCode as string);
    const uniqueUserIds    = [...new Set<string>(completedWbOrders.map((o: any) => o.userId as string))];
    /* Кто нажал «Выкуплено». Ручное закрытие не пишет `purchaserUsername` (это
       поле аккаунта донора у автовыкупа), и карточка говорила безличное
       «вручную» — при трёх админах это «кто-то из нас». Актор лежит в журнале
       переходов, поэтому берём его оттуда: работает и на старых заказах, в
       отличие от нового поля в `WbOrder`. Запрос уходит в той же волне, что и
       остальная обвязка страницы, — лишнего похода в Сингапур не добавляет. */
    /* С 27.10.2026 — для ВСЕХ выкупленных: карточка показывает блок «Выкуплен»
       (кто, сколько списано, ответ на опрос, обращения после выкупа). */
    const completedIds: string[] = orders
      .filter((o) => o.status === "COMPLETED")
      .map((o) => o.id);

    /* «Путь покупателя» (28.10.2026): события незакрытых заказов страницы —
       в той же волне запросов, лишнего похода в базу не добавляют. Клиент
       складывает из них строку «чего ждём» и полосу шагов. */
    const journeyIds: string[] = orders
      .filter((o) => !["COMPLETED", "REJECTED"].includes(o.status))
      .map((o) => o.id);

    const [clusterOrders, codeRecords, firstOrderRows, statusEvents, journeyRows, riskByCode, contactByOrder, clientLines] = await Promise.all([
      // «Заказ №N из M» у покупателя — один заход в базу, а не два.
      // Через Prisma это `findMany` с вложенным `user`, и вложенность стоит
      // ОТДЕЛЬНОГО запроса за пользователями: с базой в Сингапуре это лишние
      // ~210 мс на каждой загрузке ленты. Здесь нужен ровно джойн, поэтому он
      // и написан джойном; фильтр тот же самый — TG, VK или ник со страницы.
      pageTgIds.size > 0 || pageVkIds.size > 0 || pageRobloxNicks.size > 0
        ? prisma.$queryRaw<any[]>`
            SELECT o."createdAt", o."robloxUsername", u."tgId", u."vkId"
            FROM "WbOrder" o
            LEFT JOIN "User" u ON u."id" = o."userId"
            WHERE u."tgId" = ANY(${[...pageTgIds]}::text[])
               OR u."vkId" = ANY(${[...pageVkIds]}::text[])
               OR o."robloxUsername" = ANY(${[...pageRobloxNicks]}::text[])
          `.then((rows: any[]) => rows.map((r) => ({
            createdAt: r.createdAt,
            robloxUsername: r.robloxUsername,
            user: { tgId: r.tgId, vkId: r.vkId },
          })))
        : [],
      completedWbOrders.length > 0
        ? prisma.wbCode.findMany({
            where: { code: { in: wbCodeValues } },
            select: { code: true, reviewBonusClaimed: true },
          })
        : [],
      completedWbOrders.length > 0
        ? prisma.wbOrder.groupBy({
            by: ["userId"],
            where: { userId: { in: uniqueUserIds }, status: "COMPLETED", isDirectOrder: false },
            _min: { createdAt: true },
          })
        : [],
      completedIds.length > 0
        ? prisma.orderEvent.findMany({
            where: { orderId: { in: completedIds }, type: { in: BUYOUT_EVENT_TYPES } },
            orderBy: { createdAt: "desc" },
            select: { orderId: true, type: true, payload: true, createdAt: true },
          })
        : [],
      journeyIds.length > 0
        ? prisma.orderEvent.findMany({
            where: { orderId: { in: journeyIds }, type: { in: [...JOURNEY_EVENT_TYPES] } },
            orderBy: { createdAt: "desc" },
            take: journeyIds.length * 12,
            select: { orderId: true, type: true, payload: true, createdAt: true },
          })
        : [],
      // Отзыв и покупатель для карточки (30.10.2026) — в той же волне.
      riskInfoForCodes(prisma as any, orders.map((o: any) => o.wbCode as string))
        .catch(() => new Map<string, OrderRisk>()),
      /* 📣 Писал ли покупатель в поддержку (16.11.2026): карточка показывает
         блок «Пишет в поддержку · N раз» и «Ответ клиенту» только тем, кто
         писал. Только незакрытые и выкупленные за неделю — у отменённых не
         о чем отвечать. Отказ чтения карточку не ломает. */
      loadOrderContacts(prisma, orders
        .filter((o: any) => o.status !== "REJECTED")
        .map((o: any) => o.id as string))
        .catch(() => new Map<string, OrderContactSummary>()),
      /* 🧾 Строка «у клиента» в списке (14.12.2026, карточка с кольцами): в чём
         затык, иначе что дальше — из того же ядра, что блок «У клиента сейчас».
         Три запроса на страницу в этой же волне; отказ строку просто не рисует. */
      journeyIds.length > 0
        ? loadSnapshotFocusMany(prisma, orders.filter((o) => journeyIds.includes(o.id)) as unknown as SnapshotListOrder[])
        : new Map<string, { focus: string; problem: boolean }>(),
    ]);

    for (const order of orders) {
      order.risk = riskByCode.get(order.wbCode) ?? null;
      order.contact = contactByOrder.get(order.id) ?? null;
      order.clientLine = clientLines.get(order.id) ?? null;
    }

    if (journeyIds.length > 0) {
      const byOrder = new Map<string, { type: string; payload: Record<string, unknown>; createdAt: Date }[]>();
      for (const row of journeyRows as { orderId: string; type: string; payload: unknown; createdAt: Date }[]) {
        const list = byOrder.get(row.orderId) ?? [];
        if (list.length >= 12) continue;
        list.push({ type: row.type, payload: trimJourneyPayload(row.payload), createdAt: row.createdAt });
        byOrder.set(row.orderId, list);
      }
      for (const order of orders) {
        if (journeyIds.includes(order.id)) order.journeyEvents = byOrder.get(order.id) ?? [];
      }
    }

    if (completedIds.length > 0) {
      const facts = buyoutFactsFromEvents(statusEvents as BuyoutEventRow[]);
      for (const order of orders) {
        const f = facts.get(order.id);
        if (!f) continue;
        // Ручное закрытие не пишет `purchaserUsername` — актор из журнала.
        if (f.by && !order.purchaserUsername) order.completedBy = f.by;
        order.buyoutFacts = {
          gross: f.gross,
          survey: f.survey,
          surveyAt: f.surveyAt,
          supportAfter: f.supportAfter(order.completedAt),
        };
      }
    }

    for (const order of orders) {
      const myTg     = order.user?.tgId     ?? null;
      const myVk     = order.user?.vkId     ?? null;
      const myRoblox = order.robloxUsername ?? null;
      if (!myTg && !myVk && !myRoblox) {
        order.userOrderNumber = 1;
        order.userOrderTotal  = 1;
        continue;
      }
      const myCreated = new Date(order.createdAt).getTime();
      let cnt = 0, earlier = 0;
      for (const c of clusterOrders) {
        const match =
          (myTg     && c.user?.tgId === myTg) ||
          (myVk     && c.user?.vkId === myVk) ||
          (myRoblox && c.robloxUsername === myRoblox);
        if (!match) continue;
        cnt++;
        if (new Date(c.createdAt).getTime() < myCreated) earlier++;
      }
      order.userOrderNumber = earlier + 1;
      order.userOrderTotal  = cnt;
    }

    if (completedWbOrders.length > 0) {
      const reviewClaimedMap = new Map<string, boolean>(
        codeRecords.map((c: any) => [c.code as string, c.reviewBonusClaimed as boolean])
      );
      const firstCreatedByUser = new Map<string, number>(
        firstOrderRows
          .filter((r: any) => r._min?.createdAt)
          .map((r: any) => [r.userId as string, new Date(r._min.createdAt).getTime()])
      );
      for (const order of orders) {
        if (order.status === "COMPLETED" && !order.isDirectOrder) {
          const firstAt = firstCreatedByUser.get(order.userId);
          const isFirstOrder = firstAt !== undefined && new Date(order.createdAt).getTime() === firstAt;
          order.reviewStatus = isFirstOrder
            ? (reviewClaimedMap.get(order.wbCode) === true ? "SUBMITTED" : "PENDING")
            : null;
        } else {
          order.reviewStatus = null;
        }
      }
    }
  }

  // ✋/🤖 Пометка строки «К выкупу» и счётчики переключателя (30.11.2026).
  let rbxSplit: { on: boolean; manual: number; auto: number; afterH: number } | null = null;
  if (rbxSplitData) {
    if (rbxSplitData.on) {
      for (const order of orders as Array<{ id: string; rbx?: { auto: boolean; label: string | null; now?: boolean } }>) {
        const auto = rbxSplitData.auto[order.id];
        order.rbx = auto
          ? { auto: true, label: auto, ...(rbxSplitData.now[order.id] ? { now: true } : {}) }
          : { auto: false, label: rbxSplitData.manual[order.id] ?? null };
      }
    }
    if (!skipCounts) {
      const [all, auto] = await Promise.all([
        prisma.wbOrder.count({ where: baseWhere }),
        autoIds.length ? prisma.wbOrder.count({ where: { AND: [baseWhere, { id: { in: autoIds } }] } }) : Promise.resolve(0),
      ]);
      rbxSplit = { on: rbxSplitData.on, manual: all - auto, auto, afterH: rbxSplitData.afterH };
    }
  }

  // 🤖 Заказ у RBXRUBY — карточка в ленте прячет «Выкуплено» (DIR-44423C8B, 29.11.2026).
  // RBXRUBY переводит заказ в IN_PROGRESS при отправке — смотрим только их.
  const inFlight = orders.filter((o: any) => o.status === "IN_PROGRESS").map((o: any) => o.id as string);
  if (inFlight.length) {
    const { rbxrubyStates } = await import("@/lib/rbxruby-buyout");
    const states = await rbxrubyStates(inFlight).catch(() => ({} as Record<string, { state: string }>));
    for (const order of orders as any[]) if (states[order.id]?.state === "open") order.rbxrubyOpen = true;
  }

  const vkEnrichOrders = orders.filter((o: any) =>
    o.user?.vkId && (!o.user.name || o.user.name === "VK User" || !o.user.username)
  );
  if (vkEnrichOrders.length > 0 && process.env.VK_TOKEN) {
    void enrichVkUsers(vkEnrichOrders);
  }

  // ATTENTION отдаётся одним куском (до ATTENTION_TAKE) — пагинации нет.
  const pages = tab === "ATTENTION" ? 1 : Math.ceil(finalTotal / limit);
  const profitSummary = tab === "DONE" && !skipCounts
    ? await prisma.wbOrder.aggregate({
        where,
        _sum: { profitKopecks: true },
        _count: { profitKopecks: true },
      })
    : null;
  return NextResponse.json({ orders, total: finalTotal, counts, sums, oldest, slices, heldKinds, profitSummary, page, pages, rbxSplit });
}

function tabTotal(tab: string, counts: Record<string, number>): number {
  return counts[tab] ?? counts["ALL"] ?? 0;
}

// «Ждут ссылку»: голова = AWAITING_LINK_HEAD самых свежих (desc), хвост = все
// остальные от самых старых (asc). Собирается на сервере, чтобы порядок
// переживал пагинацию; окно страницы [skip, skip+take) режется по обеим частям.
async function fetchAwaitingLinkHybrid(where: any, skip: number, take: number, include: any): Promise<any[]> {
  // ⚡ Поднятые руками идут перед всем остальным. Эта вкладка собирается не
  // одним `orderBy`, а склейкой «свежие сверху + хвост от старых», поэтому
  // приоритет приходится вносить сюда явно — иначе он работал бы во всех
  // очередях, кроме этой, и правило «поднятый заказ первый» стало бы ложью.
  const pinned: any[] = await prisma.wbOrder.findMany({
    where: { ...where, priorityAt: { not: null } },
    orderBy: { priorityAt: "desc" },
    take: AWAITING_LINK_HEAD,
    include,
  });
  const head: any[] = await prisma.wbOrder.findMany({
    where: pinned.length > 0 ? { ...where, id: { notIn: pinned.map(p => p.id) } } : where,
    orderBy: { createdAt: "desc" },
    take: AWAITING_LINK_HEAD,
    include,
  });
  const prefix = [...pinned, ...head];
  const prefixSlice = prefix.slice(skip, skip + take);
  const tailTake = take - prefixSlice.length;
  if (tailTake <= 0) return prefixSlice;
  const tail: any[] = await prisma.wbOrder.findMany({
    where: { ...where, id: { notIn: prefix.map(h => h.id) } },
    orderBy: { createdAt: "asc" },
    skip: Math.max(0, skip - prefix.length),
    take: tailTake,
    include,
  });
  return [...prefixSlice, ...tail];
}

async function enrichVkUsers(orders: any[]) {
  try {
    const vkIds = [...new Set<string>(orders.map((o: any) => String(o.user.vkId)))];
    const params = new URLSearchParams({
      user_ids:     vkIds.join(","),
      fields:       "first_name,last_name,screen_name",
      access_token: process.env.VK_TOKEN!,
      v:            "5.131",
    });
    const vkRes = await fetch("https://api.vk.com/method/users.get", {
      method:  "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body:    params.toString(),
    });
    const vkJson = (await vkRes.json()) as any;
    const map = new Map<string, { name: string; username?: string }>();
    for (const u of (vkJson?.response ?? [])) {
      if (!u?.id || !u?.first_name) continue;
      const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ");
      const username = u.screen_name && u.screen_name !== `id${u.id}` ? String(u.screen_name) : undefined;
      map.set(String(u.id), { name: fullName, username });
    }
    const userIdsToPersist = new Set<string>();
    for (const o of orders) {
      const v = o.user?.vkId ? map.get(String(o.user.vkId)) : null;
      if (!v) continue;
      userIdsToPersist.add(o.userId);
    }
    await Promise.allSettled([...userIdsToPersist].map(async (uid: string) => {
      const order = orders.find((o: any) => o.userId === uid);
      if (!order?.user?.vkId) return;
      const v = map.get(String(order.user.vkId));
      if (!v) return;
      await prisma.user.update({
        where: { id: uid },
        data: {
          name: v.name,
          ...(v.username ? { username: v.username } : {}),
        },
      });
    }));
  } catch { /* non-fatal */ }
}

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const lockOwner = actor.via === "telegram" ? `TG ${actor.telegramId}` : `web:${actor.userId}`;

  const body = await req.json().catch(() => null);
  if (!body?.action)
    return NextResponse.json({ error: "action required" }, { status: 400 });

  // Поиск для ручного прямого заказа. Никаких покупок и смены статуса.
  if (body.action === "manual-passes") {
    const nick = String(body.nick ?? "").trim().replace(/^@/, "");
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(nick)) return NextResponse.json({error:"Проверьте ник Roblox"}, {status:400});
    const found = await searchForSalePassesByNick(nick).catch(() => null);
    if (found?.status !== "ok") return NextResponse.json({error:"Не удалось найти пассы по нику"}, {status:422});
    return NextResponse.json({passes:found.passes, nick:found.resolvedName});
  }

  // Инвалидация выполняется после mutation-response: команда не ждёт purge,
  // но следующий dashboard/users read не остаётся на старом snapshot.
  after(() => {
    revalidateTag("admin-operational", "max");
    revalidateTag("admin-finance", "max");
    revalidateTag("admin-audience", "max");
  });

  const { action, orderId, reason } = body;


  // П4 (PLAN «+7»): живая валидация полей модалки «➕ Создать заказ».
  // Ничего не создаёт; предупреждения (цена/продавец) НЕ блокируют создание.
  if (action === "manual-validate") {
    const out: any = {};

    /* Совпадение — это не ошибка, а развилка.
       Форма создания и форма правки — одни и те же поля с разными правами, и
       когда введённое уже принадлежит живому заказу, единственное разумное
       продолжение — открыть его. Раньше сервер сообщал о совпадении текстом
       («по коду уже есть заказ»), из которого нельзя было никуда пойти:
       закрывай форму, ищи заказ в списке, открывай правку. Отдаём сам заказ —
       ровно те поля, которые нужны шапке-цели, чтобы переключиться без второго
       запроса. Решение остаётся за человеком: сервер не выбирает за него. */
    const MATCH_SELECT = {
      id: true, wbCode: true, status: true, amount: true, robloxUsername: true,
      gamepassUrl: true, isDirectOrder: true, paidAt: true,
      heldAt: true, heldReason: true, createdAt: true, pendingAt: true,
      user: { select: { tgId: true, vkId: true, username: true, name: true } },
    } as const;

    const toMatch = (row: any) => row && ({
      orderId: row.id,
      wbCode: row.wbCode,
      status: row.status,
      amount: row.amount,
      robloxUsername: row.robloxUsername,
      gamepassUrl: row.gamepassUrl,
      isDirectOrder: row.isDirectOrder,
      // Неоплаченный прямой правится, но в очередь выкупа не идёт — форма
      // обязана сказать об этом до нажатия, а не после отказа сервера.
      unpaidDirect: isUnpaidDirect(row),
      heldAt: row.heldAt ? row.heldAt.toISOString() : null,
      heldReason: row.heldReason ?? null,
      // `edit-order` живёт только в этих статусах — не даём форме предложить
      // правку там, где сервер откажет.
      editable: ["PENDING", "AWAITING_GAMEPASS", "ERROR", "REJECTED", "COMPLETED"].includes(row.status),
      client: row.user?.username ? `@${row.user.username}`
        : row.user?.name ?? (row.user?.tgId ? `TG ${row.user.tgId}` : row.user?.vkId ? `VK ${row.user.vkId}` : null),
      createdAt: row.createdAt?.toISOString() ?? null,
      pendingAt: row.pendingAt?.toISOString() ?? null,
    });

    const rawCode = String(body.wbCode ?? "").trim().toUpperCase();
    if (rawCode) {
      if (!/^[A-Z0-9]{7}$/.test(rawCode)) {
        out.code = { ok: false, error: "Код — 7 символов A-Z/0-9" };
      } else {
        const codeRow = await prisma.wbCode.findUnique({
          where: { code: rawCode },
          select: {
            denomination: true, isTest: true,
            user: { select: { id: true, tgId: true, vkId: true, name: true, username: true } },
          },
        });
        if (!codeRow) out.code = { ok: false, error: "Код не найден" };
        else if (codeRow.isTest) out.code = { ok: false, error: "Тестовый код" };
        else {
          const orderOnCode = await prisma.wbOrder.findFirst({
            where: { wbCode: rawCode },
            select: MATCH_SELECT,
          });
          const holdOnCode = await prisma.orderHold.findUnique({
            where: { wbCode: rawCode }, select: { reason: true, releasedAt: true },
          });
          if (orderOnCode) {
            out.code = {
              ok: false,
              error: `По коду уже есть заказ (${orderOnCode.status})`,
              existing: toMatch(orderOnCode),
            };
          } else if (holdOnCode && !holdOnCode.releasedAt) {
            // Заморозка на коде без заказа: сказать об этом надо до нажатия,
            // а не отказом сервера после.
            out.code = { ok: false, error: `❄️ Код заморожен: ${holdOnCode.reason}`, frozen: true };
          } else {
            out.code = {
              ok: true, denomination: codeRow.denomination, claimedBy: codeRow.user ?? null,
              // Код гейта DBS: клиента форма требует выбрать явно (13.12.2026).
              dbs: (await resolveWbOrderSource(prisma, rawCode)) === "WB_DBS",
            };
          }
        }
      }
    }

    const gpRaw = String(body.gamepassUrl ?? "").trim();
    const gpSet = parseGamepassRefs(gpRaw);
    const gpId = gpRaw.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? (/^\d{4,}$/.test(gpRaw) ? gpRaw : null);
    if (gpSet.length > MAX_SPLIT_PARTS) out.gamepass = { error: `Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ` };
    else if (gpSet.length > 1) {
      const amount = Number(body.amount) || out.code?.denomination || 0;
      const set = amount > 0 || body.direct === true ? await readManualPasses(gpSet, { amount, direct: body.direct === true }) : null;
      out.gamepass = {
        gamepassId: gpSet[0],
        set: set?.ok ? set.parts.map((part) => part.amount) : [],
        refusal: set && !set.ok ? set.error : null,
      };
    } else if (gpRaw && !gpId) out.gamepass = { error: "Нужна ссылка roblox.com/game-pass/<id> или ID" };
    else if (gpId) {
      const amount = Number(body.amount) || out.code?.denomination || 0;
      // Больше 1500 на руки один пасс не закроет — форма скажет это до нажатия.
      const refusal = amount <= 0 ? null
        : body.direct === true && needsSplit(amount) ? `${needsSplitMessage(amount)} Отметьте в списке все пассы набора.`
          : singlePassRefusal(amount);
      const expected = amount > 0 && !refusal ? expectedGamepassPrice(amount) : null;
      const info = await getGpInfoCached(gpId, { fresh: true });
      const candidates = await prisma.wbOrder.findMany({
        where: { isTest: false, status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS"] }, gamepassUrl: { contains: `/${gpId}` } },
        orderBy: { createdAt: "desc" }, take: 5,
        select: MATCH_SELECT,
      });
      const existing = candidates.find((o: any) => gpIdOf(o.gamepassUrl) === gpId);
      // Продавец vs ник: числится ли пасс среди for-sale пассов этого ника.
      let sellerMatch: boolean | null = null;
      const nick = String(body.robloxUsername ?? "").trim().replace(/^@/, "");
      if (nick) {
        const res = await searchForSalePassesByNick(nick).catch(() => null);
        sellerMatch = res?.status === "ok" ? res.passes.some((p) => String(p.gamepassId) === gpId) : null;
      }
      out.gamepass = {
        gamepassId: gpId,
        livePrice: info?.price ?? null,
        isForSale: info?.isForSale ?? null,
        /** `mirror` — цена из кэширующего зеркала, первоисточник не ответил. */
        priceSource: info?.source ?? null,
        expected,
        refusal,
        priceMismatch: expected != null && info?.price != null && Math.abs(info.price - expected) > 2,
        sellerMatch,
        existing: existing ? toMatch(existing) : null,
      };
    }

    /* Номер заказа WB — четвёртый вход в тот же заказ.
       Раньше вписать его было некуда, и ручной заказ не связывался с карточкой
       доставки: связь идёт через код гейта (`WbMarketplaceOrder.wbCode` →
       `WbOrder.wbCode`), а код надо было сначала где-то найти глазами. */
    const wbOrderIdRaw = String(body.wbOrderId ?? "").replace(/\D/g, "");
    if (wbOrderIdRaw.length >= 5) {
      const mp = await prisma.wbMarketplaceOrder.findUnique({
        where: { wbOrderId: wbOrderIdRaw },
        select: {
          id: true, wbOrderId: true, buyerName: true, denominationSnapshot: true,
          finalPriceKopecks: true, priceKopecks: true, supplierStatus: true,
          gateState: true, cancelledAt: true,
          wbCode: { select: { code: true } },
        },
      });
      if (!mp) {
        out.wbOrder = { error: `Заказ WB #${wbOrderIdRaw} не найден` };
      } else {
        const gateCode = mp.wbCode?.code ?? null;
        const onCode = gateCode
          ? await prisma.wbOrder.findUnique({ where: { wbCode: gateCode }, select: MATCH_SELECT })
          : null;
        out.wbOrder = {
          wbOrderId: mp.wbOrderId,
          buyerName: mp.buyerName,
          denomination: mp.denominationSnapshot,
          priceKopecks: mp.finalPriceKopecks ?? mp.priceKopecks,
          supplierStatus: mp.supplierStatus,
          gateCode,
          cancelled: Boolean(mp.cancelledAt),
          // Заказ на выкуп вешается на код гейта — без него вешать не на что.
          error: mp.cancelledAt ? "Заказ отменён на WB — выкуп по нему открывать нельзя"
            : !gateCode ? "Код гейта ещё не выпущен — сначала выдайте его покупателю"
              : !mp.denominationSnapshot ? "У товара нет номинала в каталоге — сумма заказа неизвестна"
                : undefined,
          existing: onCode ? toMatch(onCode) : null,
        };
      }
    }

    /* Ник — не ключ: у одного ника легко несколько заказов, и подставлять
       «тот самый» нельзя. Отдаём список, выбор делает человек. */
    const nickRaw = String(body.robloxUsername ?? "").trim().replace(/^@/, "");
    if (nickRaw.length >= 3) {
      const byNick = await prisma.wbOrder.findMany({
        where: {
          isTest: false,
          robloxUsernameLower: exactName(nickRaw),
          status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR", "AWAITING_PAYMENT", "PAYMENT_PENDING"] },
        },
        orderBy: { createdAt: "desc" }, take: 5,
        select: MATCH_SELECT,
      });
      if (byNick.length > 0) out.nick = { matches: byNick.map(toMatch) };
    }

    return NextResponse.json(out);
  }

  // П4 (PLAN «+7»): ручное создание заказа целиком из TWA (кейс 2ZELJMZ — код
  // CLAIMED, заказа нет, attach/rebind не помогают). Паритет с ботовским флоу:
  // ре-привязка кода к клиенту, PENDING при геймпассе, опциональный увед клиенту
  // «как будто сам активировал» (notifyRebind).
  if (action === "create-manual") {
    const isDirect = body.direct === true;
    const rawCode = String(body.wbCode ?? "").trim().toUpperCase() || null;
    const nick = String(body.robloxUsername ?? "").trim().replace(/^@/, "") || null;
    const noteText = String(body.note ?? "").trim() || null;
    const clientUserId = String(body.clientUserId ?? "").trim() || null;

    if (isDirect && rawCode)
      return NextResponse.json({ error: "Для прямого заказа WB-код не нужен" }, { status: 400 });
    if (isDirect && !clientUserId)
      return NextResponse.json({ error: "Выбери юзера, с которым общался" }, { status: 400 });
    if (isDirect && !nick)
      return NextResponse.json({ error: "Укажи ник Roblox и найди его геймпасс" }, { status: 400 });

    /* 0) Номер заказа WB (опционален) — четвёртый способ назвать тот же заказ.
       Связь коридора идёт через код гейта, поэтому номер просто разворачивается
       в него: дальше заказ создаётся ровно так же, как по коду с карты. Все
       предусловия — те же, что у создания из консоли доставки (`create_internal_order`):
       не отменён, гейт выпущен, номинал известен, заказа по коду ещё нет. */
    let marketplace: any = null;
    const wbOrderIdRaw = String(body.wbOrderId ?? "").replace(/\D/g, "");
    if (wbOrderIdRaw) {
      if (isDirect)
        return NextResponse.json({ error: "Прямой заказ не связан с заказом WB" }, { status: 400 });
      marketplace = await prisma.wbMarketplaceOrder.findUnique({
        where: { wbOrderId: wbOrderIdRaw },
        select: {
          id: true, wbOrderId: true, denominationSnapshot: true, cancelledAt: true,
          finalPriceKopecks: true, priceKopecks: true, wbCodeId: true,
          wbCode: { select: { code: true } },
        },
      });
      if (!marketplace)
        return NextResponse.json({ error: `Заказ WB #${wbOrderIdRaw} не найден` }, { status: 400 });
      if (marketplace.cancelledAt)
        return NextResponse.json({ error: "Заказ отменён на WB — выкуп по нему открывать нельзя" }, { status: 409 });
      if (!marketplace.wbCode?.code)
        return NextResponse.json({ error: "Код гейта ещё не выпущен — заказ на выкуп привязывается к нему" }, { status: 409 });
      if (!marketplace.denominationSnapshot)
        return NextResponse.json({ error: "У товара нет номинала в каталоге — сумма заказа неизвестна" }, { status: 409 });
      if (rawCode && rawCode !== marketplace.wbCode.code)
        return NextResponse.json({ error: `Заказ WB #${wbOrderIdRaw} выдан по коду ${marketplace.wbCode.code}, а в поле кода другой` }, { status: 400 });
    }

    // 1) Код ВБ (опционален): существует, не тест, заказа по нему нет.
    let codeRow: any = null;
    if (rawCode || marketplace) {
      const codeToUse = rawCode ?? marketplace.wbCode.code;
      if (!/^[A-Z0-9]{7}$/.test(codeToUse))
        return NextResponse.json({ error: "Код — 7 символов A-Z/0-9" }, { status: 400 });
      codeRow = await prisma.wbCode.findUnique({
        where: { code: codeToUse },
        select: { id: true, denomination: true, isTest: true, usedAt: true, status: true },
      });
      if (!codeRow) return NextResponse.json({ error: `Код ${codeToUse} не найден` }, { status: 400 });
      if (codeRow.isTest) return NextResponse.json({ error: `Код ${codeToUse} — тестовый` }, { status: 400 });
      /* Аннулированный код отсекает и заморозка ниже — её ставит то же ядро, —
         но отказ должен называть настоящую причину: деньги вернулись, а не
         «заказ заморожен». */
      if (isRevokedCode(codeRow))
        return NextResponse.json({ error: `Код ${codeToUse} аннулирован: заказ на WB отменён и деньги вернулись покупателю` }, { status: 409 });
      const orderOnCode = await prisma.wbOrder.findFirst({
        where: { wbCode: codeToUse }, select: { status: true },
      });
      if (orderOnCode)
        return NextResponse.json({ error: `По коду ${codeToUse} уже есть заказ (${orderOnCode.status})` }, { status: 409 });
      /* ❄️ Заморозка ставится НА КОД и живёт до создания заказа — ровно ради
         случая 84CR7UZ: код у покупателя на руках, заказа ещё нет, выкупать
         нельзя. Крон-свип пометил бы созданный заказ через минуту, но создать
         его молча и увидеть заморозку постфактум — не то же самое, что не
         создать. Отказываем сразу. */
      const holdOnCode = await prisma.orderHold.findUnique({
        where: { wbCode: codeToUse },
        select: { reason: true, releasedAt: true },
      });
      if (holdOnCode && !holdOnCode.releasedAt)
        return NextResponse.json({ error: heldRefusal(holdOnCode.reason) }, { status: 409 });
      codeRow.code = codeToUse;
    }

    // 2) Номинал: из карточки доставки (DBS), из кода или руками.
    let amount = marketplace?.denominationSnapshot ?? codeRow?.denomination ?? Number(body.amount);
    if (!isDirect && (!amount || !Number.isFinite(amount) || amount < 1))
      return NextResponse.json({ error: "Укажи код ВБ или номинал в R$" }, { status: 400 });

    // 3) Клиент (опционален): без клиента — служебный юзер (как в Авито).
    let client: any = null;
    if (clientUserId) {
      client = await prisma.user.findUnique({
        where: { id: clientUserId },
        select: { id: true, tgId: true, vkId: true, name: true, username: true },
      });
      if (!client) return NextResponse.json({ error: "Клиент не найден" }, { status: 400 });
    }

    // 4) Геймпасс (опционален): один или набор. Дедуп как в create-avito (force обходит).
    const gpRaw = String(body.gamepassUrl ?? "").trim();
    const gpSet = parseGamepassRefs(gpRaw);
    const gpId = gpRaw.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? (/^\d{4,}$/.test(gpRaw) ? gpRaw : null) ?? gpSet[0] ?? null;
    if (gpRaw && !gpId)
      return NextResponse.json({ error: "Геймпасс: нужна ссылка roblox.com/game-pass/<id> или ID" }, { status: 400 });
    if (gpSet.length > MAX_SPLIT_PARTS)
      return NextResponse.json({ error: `Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ` }, { status: 400 });

    let parts: { gamepassId: string; amount: number }[] = [];
    if (isDirect || gpSet.length > 1) {
      if (!gpId) return NextResponse.json({ error: "Выбери геймпасс из результатов поиска" }, { status: 400 });
      // Сумма прямого заказа = 70 % цены его пассов: так order.amount совпадает
      // с обычным DIR-прайс-гардом (`expectedGamepassPrice`).
      const read = await readManualPasses(gpSet.length > 1 ? gpSet : [gpId], { amount, direct: isDirect });
      if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
      if (body.confirmedPassPrice != null && read.priceTotal !== body.confirmedPassPrice)
        return NextResponse.json({ error: "Цена изменилась. Найдите пасс заново." }, { status: 409 });
      if (read.amount < 1) return NextResponse.json({ error: "Цена геймпасса слишком мала" }, { status: 400 });
      amount = read.amount;
      if (read.parts.length > 1) parts = read.parts;
    }
    if (!amount || !Number.isFinite(amount) || amount < 1)
      return NextResponse.json({ error: "Не удалось определить сумму заказа" }, { status: 400 });
    const bigPass = gpId && !parts.length ? singlePassRefusal(amount) : null;
    if (bigPass) return NextResponse.json({ error: `${bigPass} Заказ создайте без пасса.` }, { status: 400 });
    if (gpId && body.force !== true) {
      const [existing] = (await liveOrdersOnPasses(prisma, gpSet.length > 1 ? gpSet : [gpId])).values();
      if (existing)
        return NextResponse.json({ error: `На этот геймпасс уже есть активный заказ ${existing.wbCode}`, existing }, { status: 409 });
    }

    const gamepassUrl = gpId ? `https://www.roblox.com/game-pass/${gpId}` : null;
    const code = isDirect
      ? generateDirectCode()
      : codeRow?.code ?? rawCode ?? `MN-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const stamp = new Date().toISOString().slice(0, 10);
    const manualMark = `[MANUAL${isDirect ? " DIRECT" : ""} ${stamp} от ${actor.displayName}]`;
    const platform = client?.vkId && !client?.tgId ? "VK" : "TG";
    // Источник — не хардкод. Код гейта DBS выглядит как обычный WB-код, и
    // заказ, созданный по нему руками, раньше уезжал как `MANUAL`: та же
    // ошибка, что 17.08 записала DBS-заказ как `WB`. `resolveWbOrderSource`
    // смотрит, есть ли за кодом заказ маркетплейса, и никогда не бросает.
    const orderSource = isDirect ? "DIRECT" : await resolveWbOrderSource(prisma, code);
    /* 13.12.2026 (владелец): в ручном заказе DBS клиента выбираем сразу.
       Без клиента заказ ложился на служебную учётку, и бот у покупателя «не
       видел заказ». Нет ни TG, ни ВК — оператор отмечает это явно. */
    if (orderSource === "WB_DBS" && !client && body.noClient !== true)
      return NextResponse.json({
        error: "Выберите клиента — иначе заказ ляжет на служебную учётку. Нет ни TG, ни ВК — отметьте «Только чат WB».",
        needClient: true,
      }, { status: 400 });

    const created = await prisma.$transaction(async (tx: any) => {
      const order = await tx.wbOrder.create({
        data: {
          amount,
          gamepassUrl,
          robloxUsername: nick,
          status: gamepassUrl ? "PENDING" : "AWAITING_GAMEPASS",
          platform,
          wbCode: code,
          isDirectOrder: isDirect,
          orderSource,
          adminNote: noteText ? `${manualMark} ${noteText}` : manualMark,
          pendingAt: gamepassUrl ? new Date() : null,
          // Сколько покупатель реально заплатил на WB — иначе прибыль по
          // такому заказу не посчитать, а он ничем не отличается от обычного.
          ...(marketplace ? { saleAmountKopecks: marketplace.finalPriceKopecks ?? marketplace.priceKopecks ?? undefined } : {}),
          ...(isDirect ? {
            // Админский ручной direct считается подтверждённым: он сразу
            // проходит DIR-гейт и попадает в рабочую очередь выкупа.
            paidAt: new Date(),
            paymentDetails: "Ручной прямой заказ: подтверждён менеджером",
            saleAmountKopecks: directPrice(amount) * 100,
          } : {}),
          user: client
            ? { connect: { id: client.id } }
            : { connectOrCreate: { where: { tgId: "admin" }, create: { tgId: "admin", name: "Admin (Manual)" } } },
        },
      });
      if (parts.length) await tx.wbOrderGamepass.createMany({ data: passRows(order.id, parts) });
      // Ре-привязка кода (паритет с ботовской активацией): код закрывается для
      // повторного использования и вешается на выбранного клиента.
      if (codeRow) {
        await tx.wbCode.update({
          where: { id: codeRow.id },
          data: {
            isUsed: true,
            status: "CLAIMED",
            usedAt: codeRow.usedAt ?? new Date(),
            ...(client ? { userId: client.id } : {}),
            ...(nick ? { robloxNick: nick } : {}),
          },
        });
      }
      // След в таймлайне карточки доставки: с точки зрения DBS это то же
      // событие, что и «создать заказ на выкуп» из консоли, и оператор должен
      // видеть его там, независимо от того, из какой формы заказ завели.
      if (marketplace) {
        await tx.wbMarketplaceEvent.create({
          data: {
            marketplaceOrderId: marketplace.id,
            type: "INTERNAL_ORDER_CREATED",
            idempotencyKey: `internal-order:${marketplace.id}:${order.id}`,
            actor: actor.displayName,
            payload: { activationCode: code, gamepassId: gpId, robloxUsername: nick, denomination: amount, via: "order-sheet" },
          },
        }).catch(() => { /* след не должен отменять созданный заказ */ });
      }
      return order;
    });

    // 5) Увед клиенту (checkbox в модалке; только при выбранном клиенте).
    let notified: "tg" | "vk" | null = null;
    if (body.notify === true && client) {
      notified = await notifyRebind(client, amount, code, !!gamepassUrl).catch(() => null);
    }

    cachedCounts = null;
    return NextResponse.json({ ok: true, order: created, notified });
  }

  /* Завести клиента руками.
     До 31.08.2026 поле «Клиент» умело только искать по базе. Человек написал в
     чат WB или пришёл из другого канала, в нашей базе его нет — и заказ было
     не к кому привязать: он вешался на служебного `tgId: "admin"`, то есть
     уведомления ему уже не уйдут никогда. Идемпотентно: если такой tgId/vkId
     уже есть, возвращаем существующего, а не плодим второго. */
  if (action === "create-client") {
    const tgId = String(body.tgId ?? "").replace(/\D/g, "") || null;
    const vkId = String(body.vkId ?? "").replace(/\D/g, "") || null;
    const username = String(body.username ?? "").trim().replace(/^@/, "") || null;
    const name = String(body.name ?? "").trim() || null;

    if (!tgId && !vkId)
      return NextResponse.json({ error: "Нужен Telegram ID или VK ID — по нику клиента не создать" }, { status: 400 });
    if (tgId && tgId.length < 5)
      return NextResponse.json({ error: "Telegram ID — минимум 5 цифр" }, { status: 400 });
    if (vkId && vkId.length < 3)
      return NextResponse.json({ error: "VK ID — минимум 3 цифры" }, { status: 400 });

    const found = await prisma.user.findFirst({
      where: { OR: [...(tgId ? [{ tgId }] : []), ...(vkId ? [{ vkId }] : [])] },
      select: { id: true, tgId: true, vkId: true, name: true, username: true, robloxUsername: true },
    });
    if (found) return NextResponse.json({ ok: true, user: found, existed: true });

    const created = await prisma.user.create({
      data: {
        tgId, vkId, username,
        name: name ?? `Клиент ${tgId ?? vkId}`,
      },
      select: { id: true, tgId: true, vkId: true, name: true, username: true, robloxUsername: true },
    });
    return NextResponse.json({ ok: true, user: created, existed: false });
  }

  // Не требует orderId — клиент шлёт только { action, query }.
  /* Кто, скорее всего, клиент ручного заказа (13.12.2026): по нику Roblox — в
     профиле или в прошлых заказах. Служебную учётку не предлагаем. */
  if (action === "client-suggestions") {
    const nick = String(body.nick ?? "").trim().replace(/^@/, "");
    if (nick.length < 3) return NextResponse.json({ users: [] });
    const select = { id: true, tgId: true, vkId: true, username: true, name: true, robloxUsername: true } as const;
    const byProfile = await prisma.user.findMany({
      where: { robloxUsernameLower: exactName(nick), NOT: { tgId: "admin" } },
      select, take: 5, orderBy: { createdAt: "desc" },
    });
    const byOrders = await prisma.wbOrder.findMany({
      where: { robloxUsernameLower: exactName(nick), isTest: false, user: { NOT: { tgId: "admin" } } },
      select: { createdAt: true, wbCode: true, user: { select } },
      orderBy: { createdAt: "desc" }, take: 10,
    });
    const seen = new Set<string>();
    const users: Array<Record<string, unknown>> = [];
    for (const u of byProfile) {
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      users.push({ ...u, reason: "этот ник в профиле" });
    }
    for (const o of byOrders) {
      if (!o.user || seen.has(o.user.id)) continue;
      seen.add(o.user.id);
      const day = o.createdAt.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Europe/Moscow" });
      users.push({ ...o.user, reason: `заказ на этот ник ${day} (${o.wbCode})` });
    }
    return NextResponse.json({ users: users.slice(0, 5) });
  }

  if (action === "search-users") {
    const q = String(body.query ?? "").trim();
    if (q.length < 2) return NextResponse.json({ error: "Минимум 2 символа" }, { status: 400 });

    const clean = q.replace(/^@/, "");
    const idDigits = clean.replace(/^id/i, "");
    const isNumeric = /^\d+$/.test(idDigits) && idDigits.length >= 4;

    const orClauses: any[] = [
      { username: { contains: clean, mode: "insensitive" } },
      { name: { contains: clean, mode: "insensitive" } },
      { robloxUsername: { contains: clean, mode: "insensitive" } },
    ];
    if (isNumeric) {
      orClauses.push({ tgId: idDigits });
      orClauses.push({ vkId: idDigits });
    }

    const users = await prisma.user.findMany({
      where: { OR: orClauses },
      select: { id: true, tgId: true, vkId: true, username: true, name: true, robloxUsername: true },
      take: 10,
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ users });
  }

  // Не требует orderId — список заказов, к которым можно привязать геймпасс
  // из «Поиск и выкуп» (бот проспал ссылку / заказ отклонён / ошибка).
  if (action === "attachable-orders") {
    const q = String(body.query ?? "").trim();
    const qClean = q.replace(/^@/, "");
    const searchWhere: Prisma.WbOrderWhereInput = q.length >= 2
      ? {
          OR: [
            { wbCode:         { contains: q.toUpperCase() } },
            { robloxUsername: { contains: qClean, mode: "insensitive" } },
            // adminNote держит «вероятные» ники ([НИК? дата] ник) — ищем и по ним.
            { adminNote:      { contains: qClean, mode: "insensitive" } },
            { user: { username: { contains: qClean, mode: "insensitive" } } },
            { user: { name:     { contains: q,      mode: "insensitive" } } },
          ],
        }
      : {};

    const orders = await prisma.wbOrder.findMany({
      where: {
        isTest: false,
        status: { in: ["AWAITING_GAMEPASS", "REJECTED", "ERROR"] },
        ...searchWhere,
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true, wbCode: true, amount: true, status: true, platform: true,
        robloxUsername: true, gamepassUrl: true, createdAt: true,
        user: { select: { tgId: true, vkId: true, name: true, username: true } },
      },
    });
    return NextResponse.json({ orders });
  }

  // Не требует orderId — обогащение карточек очереди выкупа: живая цена ГП
  // (⚠️ при расхождении с расчётной) и «этот геймпасс уже выкупался в <код>»
  // (сигнал, что донор может уже владеть пассом — Roblox не продаст вторую
  // копию тому же аккаунту). П5 (PLAN «+7»): карточка выкупа честнее.
  if (action === "gp-live-check") {
    const ids: string[] = Array.isArray(body.orderIds) ? body.orderIds.slice(0, 30).map(String) : [];
    if (ids.length === 0) return NextResponse.json({ results: {} });

    const checkOrders: any[] = await prisma.wbOrder.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, amount: true, gamepassUrl: true, wbCode: true,
        // У разбитого заказа сверять текущий пасс с номиналом ВСЕГО заказа
        // нельзя: пасс за 1429 R$ в заказе на 3000 — это норма, а бейдж
        // «цена ≠ номиналу» на каждой такой карточке был бы ложной тревогой.
        splitGamepasses: { orderBy: { position: "asc" }, select: { gamepassId: true, amount: true, purchasedAt: true } },
      },
    });

    const gpIds = [...new Set(checkOrders.map((o) => gpIdOf(o.gamepassUrl)).filter(Boolean))] as string[];
    const completed: any[] = gpIds.length > 0
      ? await prisma.wbOrder.findMany({
          where: {
            isTest: false,
            status: "COMPLETED",
            gamepassId: { in: gpIds },
          },
          orderBy: { updatedAt: "desc" },
          select: { wbCode: true, gamepassId: true },
        })
      : [];
    const reusedBy = new Map<string, string>();
    for (const c of completed) {
      const id = c.gamepassId as string | null;
      if (id && !reusedBy.has(id)) reusedBy.set(id, c.wbCode);
    }

    const results: Record<string, any> = {};
    // Live-check uses public product-info only — browser service is reserved
    // for the actual purchase flow. Previous version held the SG single-flight
    // lock for every order here, blocking concurrent purchase requests.
    const checks: { order: any; gpId: string; expected: number }[] = [];
    for (const o of checkOrders) {
      // Проверяем ту часть, которая покупается сейчас, и сверяем её с ЕЁ
      // номиналом. Сумма частей уже сходится с заказом — это отдельный
      // инвариант, и его нарушение показывает блок разбиения, а не этот бейдж.
      const parts: { gamepassId: string; amount: number; purchasedAt: Date | null }[] = o.splitGamepasses ?? [];
      const activePart = parts.find((p) => !p.purchasedAt) ?? null;
      // После последней отметки остаётся только подтверждение выдачи.
      if (parts.length && !activePart) {
        results[o.id] = { key: gpLiveKey(o), splitAllDone: true };
        continue;
      }
      const gpId = activePart ? activePart.gamepassId : gpIdOf(o.gamepassUrl);
      if (!gpId) continue;
      checks.push({ order: o, gpId, expected: expectedGamepassPrice(activePart ? activePart.amount : o.amount) });
    }

    /* Пассы спрашиваем у Roblox ВМЕСТЕ, а не по очереди.
       Проверка идёт на всю страницу ленты — до 30 заказов, — и очередь из
       тридцати запросов подряд складывалась в те же тридцать задержек: 5,7 с
       на живых данных 04.09.2026, а на молчащем Roblox (шесть секунд таймаута
       на хост) — минуты. Одинаковые пассы спрашиваются один раз, окно в 8
       держит нагрузку на Roblox в тех же рамках, что и раньше. */
    const uniqueGpIds = [...new Set(checks.map((c) => c.gpId))];
    const infoByGpId = new Map<string, { price: number | null; isForSale: boolean } | null>();
    const GP_INFO_CONCURRENCY = 8;
    for (let i = 0; i < uniqueGpIds.length; i += GP_INFO_CONCURRENCY) {
      const window = uniqueGpIds.slice(i, i + GP_INFO_CONCURRENCY);
      const fresh = ids.length === 1 && (body.intent === "inspect" || body.intent === "buy");
      const infos = await Promise.all(window.map((id) => getGpInfoCached(id, { fresh })));
      window.forEach((id, index) => infoByGpId.set(id, infos[index]?.source === "live" ? infos[index] : null));
    }

    for (const { order: o, gpId, expected } of checks) {
      const publicInfo = infoByGpId.get(gpId) ?? null;
      const reusedCode = reusedBy.get(gpId);
      const basePrice = publicInfo?.price ?? null;
      results[o.id] = {
        key: gpLiveKey(o),
        expected,
        livePrice: basePrice,
        basePrice,
        isForSale: publicInfo?.isForSale ?? null,
        priceMismatch: basePrice != null && Math.abs(basePrice - expected) > 2,
        robloxPlusDiscountPercent: null,
        hasUnsafeBuyerPrice: false,
        reusedIn: reusedCode && reusedCode !== o.wbCode ? reusedCode : null,
      };
    }
    // 🖐 Админ скопировал ID, чтобы выкупить руками: бронь от RBXRUBY на 10 мин (29.11.2026).
    if (body.intent === "buy" && ids.length === 1 && !results[ids[0]]?.splitAllDone) {
      const { lockManualBuy } = await import("@/lib/rbxruby-buyout");
      const busy = await lockManualBuy(ids[0], actor.displayName, lockOwner);
      if (busy) results[ids[0]] = { ...(results[ids[0]] ?? {}), rbxBusy: busy };
    }
    return NextResponse.json({ results });
  }

  /* ── ❄️ Заморозка ────────────────────────────────────────────────────────
     Стоит ДО проверки `orderId`, потому что ключ заморозки — код, а не заказ:
     код выдаётся покупателю раньше, чем бот создаёт заказ (случай 84CR7UZ —
     код на руках, заказа ещё нет, а выкупать его уже нельзя). Карточка шлёт
     `orderId`, поиск по коду — `wbCode`; резолвим то, что пришло.
     ──────────────────────────────────────────────────────────────────────── */
  if (action === "hold" || action === "unhold") {
    let wbCode = normalizeHoldCode(body.wbCode);
    if (!wbCode && orderId) {
      const target = await prisma.wbOrder.findUnique({
        where: { id: orderId }, select: { wbCode: true },
      });
      if (!target) return NextResponse.json({ error: "Order not found" }, { status: 404 });
      wbCode = target.wbCode;
    }
    if (!wbCode) return NextResponse.json({ error: "Нужен код заказа" }, { status: 400 });

    const result = action === "hold"
      ? await holdByCode(prisma, { wbCode, reason: String(body.reason ?? ""), actor: actor.displayName })
      : await releaseByCode(prisma, { wbCode, actor: actor.displayName, manual: true });

    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    cachedCounts = null;
    /* ❄️ Заморозка останавливает и RBXRUBY (29.11.2026): заказ, который он уже
       выкупает, отменяем у площадки. Если RBXRUBY ещё ищет продавца и отмену не
       принимает — говорим админу прямо, а не делаем вид, что выкуп остановлен. */
    let rbxruby: string | undefined;
    if (action === "hold") {
      const target = await prisma.wbOrder.findFirst({ where: { wbCode }, select: { id: true } });
      if (target && await rbxrubyBusyMessage(target.id)) {
        const { cancelAtRbxruby } = await import("@/lib/rbxruby-buyout");
        const c = await cancelAtRbxruby(target.id, `заморозка · ${actor.displayName}`, { exclude: false });
        rbxruby = c.ok ? "RBXRUBY: выкуп отменён" : `⚠️ RBXRUBY выкуп не отменился: ${c.message}`;
      }
    }
    return NextResponse.json({ ok: true, wbCode, awaitingOrder: result.awaitingOrder ?? false, ...(rbxruby ? { message: rbxruby } : {}) });
  }

  /* ── 🏷 «✓ Договорились» — погасить пометку (11.11.2026) ───────────────────
     Пометка не блокирует выкуп, а просит решения. Погашенная остаётся в
     истории заказа с автором и временем; `kind` не указан — гасим все. */
  if (action === "ack-flag") {
    if (!orderId) return NextResponse.json({ error: "Нужен orderId" }, { status: 400 });
    const kind = typeof body.kind === "string" && body.kind in FLAG_META ? body.kind : null;
    const res = await ackFlags(prisma, { orderId, actor: actor.displayName, kind });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
    cachedCounts = null;
    const fresh = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { flags: true, flaggedAt: true } });
    return NextResponse.json({ ok: true, acked: res.acked, flags: fresh?.flags ?? null, flaggedAt: fresh?.flaggedAt ?? null });
  }

  /** Состояние заморозки по коду — для поиска по коду, у которого нет заказа. */
  if (action === "hold-status") {
    const wbCode = normalizeHoldCode(body.wbCode);
    if (!wbCode) return NextResponse.json({ error: "Нужен код" }, { status: 400 });
    const [hold, existing, code] = await Promise.all([
      prisma.orderHold.findUnique({ where: { wbCode } }),
      prisma.wbOrder.findUnique({ where: { wbCode }, select: { id: true } }),
      prisma.wbCode.findUnique({ where: { code: wbCode }, select: { denomination: true, status: true } }),
    ]);
    return NextResponse.json({
      wbCode,
      hasOrder: !!existing,
      denomination: code?.denomination ?? null,
      codeStatus: code?.status ?? null,
      hold: hold && !hold.releasedAt
        ? { reason: hold.reason, createdBy: hold.createdBy, createdAt: hold.createdAt }
        : null,
    });
  }

  if (!orderId)
    return NextResponse.json({ error: "orderId required" }, { status: 400 });

  const order = await prisma.wbOrder.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { id: true, tgId: true, vkId: true, username: true } },
      // Части разбитого выкупа. Пусто у обычного заказа — тогда всё работает
      // по единственному `gamepassId`, как и раньше.
      splitGamepasses: { orderBy: { position: "asc" } },
    },
  });
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  const splitParts: StoredPart[] = order.splitGamepasses ?? [];

  // П5 (PLAN «+7»): неоплаченный прямой заказ не должен доходить до выкупа
  // ни одним путём — робуксы донора тратятся только после подтверждения оплаты.
  const unpaidDirect = order.isDirectOrder && !order.paidAt;
  const UNPAID_DIR_ERROR = `💳 Прямой заказ ${order.wbCode} не оплачен — сначала подтверди оплату (pay_ok в TG-карточке)`;

  /* 🤖 Пока RBXRUBY выкупает заказ, его нельзя менять: RBXRUBY купит старый пасс
     на старый ник, что бы ни стояло в карточке (29.11.2026, единая экосистема). */
  const RBX_LOCKED_ACTIONS = new Set(["reject", "move-to", "edit-order", "attach-gamepass", "set-gamepass-split", "clear-gamepass-split",
    "rebind-order", "set-error", "restore-to-buyout", "rebuy", "create-gamepass-by-key"]);
  if (RBX_LOCKED_ACTIONS.has(action)) {
    const busy = await rbxrubyBusyMessage(orderId);
    if (busy) return NextResponse.json({ error: `${busy}\nМенять заказ можно после результата или «Отменить у RBXRUBY».` }, { status: 409 });
  }

  /* ── Лента заказа: «Добавить заметку» (11.11.2026) ──────────────────────
     Не перезаписывает заметку, как `set-note`, а дописывает строку сверху с
     автором и временем — из неё и собирается лента, и «Сейчас» в карточке. */
  if (action === "add-note") {
    const text = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim().slice(0, 500) : "";
    if (!text) return NextResponse.json({ error: "Пустая заметка" }, { status: 400 });
    const row = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true } });
    if (!row) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    const note = prependNote(row.adminNote, humanNoteLine(text, actor.displayName));
    await prisma.wbOrder.update({ where: { id: orderId }, data: { adminNote: note } });
    return NextResponse.json({ ok: true, note });
  }

  if (action === "set-note") {
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) : "";

    /* `keepTags` — правка ТОЛЬКО человеческой части заметки.
       Заметка заказа — это две разные вещи в одном поле: машинный аудит
       (`[РАЗБИВКА …]`, `[ЦЕНА-СТОП …]`, `[НИК? …]`) и текст, который админ
       пишет себе. Полный редактор в досье правит всё сразу и знает, что делает;
       узкое поле на дашборде — нет, и без этого флага одна строка «доплата»
       стёрла бы всю историю выкупа. Машинные строки узнаются по `[МЕТКА]` в
       начале — тот же признак, по которому их разбирает `parseAdminNote`. */
    if (body.keepTags === true) {
      const tagged = (order.adminNote ?? "")
        .split("\n")
        .map((line: string) => line.trim())
        .filter((line: string) => line.startsWith("["));
      const merged = [...tagged, ...(note ? [note] : [])].join("\n").slice(0, 2000);
      await prisma.wbOrder.update({
        where: { id: orderId },
        data:  { adminNote: merged || null },
      });
      return NextResponse.json({ ok: true, note: merged || null });
    }

    await prisma.wbOrder.update({
      where: { id: orderId },
      data:  { adminNote: note || null },
    });
    return NextResponse.json({ ok: true });
  }

  if (action === "toggle-favorite") {
    await prisma.wbOrder.update({
      where: { id: orderId },
      data:  { isFavorite: !order.isFavorite },
    });
    cachedCounts = null;
    return NextResponse.json({ ok: true, isFavorite: !order.isFavorite });
  }

  /* ── «⚡ Вперёд очереди»: ручной приоритет ────────────────────────────────
     Очередь выкупа стоит по возрасту, и это правильный порядок по умолчанию.
     Исключение — заказ, который надо закрыть вне очереди (доплата, спор на WB,
     обещанный срок): до сих пор он жил в голове владельца и искался по коду.

     Признак поверх статуса, как заморозка: заказ никуда не переезжает, меняется
     только его место в сортировке (`orderByForTab`, голова обзора, выгрузка ID
     закупщику, автовыкуп бота — все читают `priorityAt`). Хранится момент
     нажатия, поэтому среди нескольких поднятых первым идёт поднятый последним.
     ──────────────────────────────────────────────────────────────────────── */
  if (action === "set-priority") {
    // ❄️ Замороженный заказ выключен из очередей целиком — поднимать в них
    // нечего, и «подняли, но он всё равно не выкупается» было бы враньём.
    if (order.heldAt) return NextResponse.json({ error: heldRefusal(order.heldReason) }, { status: 409 });
    // В «Готово» и «Отменено» порядок ничего не значит: там смотрят историю.
    if (!QUEUEABLE_STATUSES.includes(order.status))
      return NextResponse.json({ error: `Заказ в статусе ${order.status} не стоит в очереди — поднимать нечего` }, { status: 400 });

    const on = body.priority !== false;
    await prisma.wbOrder.update({
      where: { id: orderId },
      data: on
        ? { priorityAt: new Date(), priorityBy: actor.displayName }
        : { priorityAt: null, priorityBy: null },
    });
    cachedCounts = null;
    return NextResponse.json({ ok: true, priority: on, wbCode: order.wbCode });
  }

  /* «Опустить» из «Ебут мозги» / «Спрашивают» (28.11.2026): обращения до этой
     отметки заказ наверх больше не поднимают; напишет снова — вернётся. */
  if (action === "nag-dismiss") {
    await prisma.wbOrder.update({ where: { id: orderId }, data: { nagDismissedAt: new Date() } });
    cachedCounts = null;
    return NextResponse.json({ ok: true, wbCode: order.wbCode });
  }

  if (action === "set-error") {
    if (![...ERRORABLE_STATUSES, "ERROR"].includes(order.status))
      return NextResponse.json({ error: "Cannot set error on this order" }, { status: 400 });
    const marked = await moveOrder(prisma, {
      orderId, from: order.status, to: "ERROR", actor: `admin:${actor.displayName}`,
      extra: { wbCode: order.wbCode },
    });
    if (!marked.moved && order.status !== "ERROR")
      return NextResponse.json({ error: "Заказ уже перемещён другим администратором" }, { status: 409 });
    cachedCounts = null;
    return NextResponse.json({ ok: true });
  }

  if (action === "restore-to-buyout") {
    // ❄️ Ровно та ловушка, ради которой заморозка и заводилась: раньше одно
    // нажатие «Вернуть к выкупу» отправляло заказ обратно в PENDING.
    if (order.heldAt)
      return NextResponse.json({ error: heldRefusal(order.heldReason) }, { status: 409 });
    const recovery = buildRestoreToBuyoutData(order, actor.displayName);
    if (!recovery.ok) {
      return NextResponse.json({ error: recovery.error }, { status: recovery.status });
    }
    const restored = await moveOrder(prisma, {
      orderId, from: "ERROR", to: "PENDING", actor: `admin:${actor.displayName}`,
      data: recovery.data,
      extra: { wbCode: order.wbCode, why: "restore-to-buyout" },
    });
    if (!restored.moved) {
      return NextResponse.json({ error: "Заказ уже перемещён другим администратором" }, { status: 409 });
    }
    cachedCounts = null;
    return NextResponse.json({ ok: true, status: "PENDING" });
  }

  /* 🔁 «Не дошло — выкупить снова»: COMPLETED → PENDING, первым в очереди и с
     меткой перевыкупа. Клиенту ничего не уходит: «выкуплено» он получит заново,
     когда заказ закроют повторно. Части разбивки снова становятся
     невыкупленными — какая из них не дошла, решает тот, кто выкупает. */
  if (action === "rebuy") {
    // Кто закрывал в прошлый раз — из журнала: ручное «Выкуплено» не пишет
    // `purchaserUsername`, и без этого в аудите было бы просто «вручную».
    const lastClose = await prisma.orderEvent.findFirst({
      where: { orderId, type: "ORDER_STATUS_CHANGED", payload: { path: ["to"], equals: "COMPLETED" } },
      orderBy: { createdAt: "desc" },
      select: { payload: true },
    }).catch(() => null);
    const closedActor = (lastClose?.payload as { actor?: unknown } | null)?.actor;
    const rebuy = buildRebuyData(
      {
        ...order,
        splitCount: splitParts.length,
        closedBy: typeof closedActor === "string" ? closedActor.replace(/^admin:/, "") : null,
      },
      body.reason,
      actor.displayName,
    );
    if (!rebuy.ok) return NextResponse.json({ error: rebuy.error }, { status: rebuy.status });
    const rebuyMove = planOrderMove({
      orderId, from: "COMPLETED", to: "PENDING", actor: `admin:${actor.displayName}`,
      data: rebuy.data,
      reason: rebuy.data.rebuyReason,
      extra: { wbCode: order.wbCode, why: "rebuy" },
    });
    // Журнал — в той же пачке и только если заказ правда сдвинулся: условие
    // повторяет `where` перехода, иначе запись соврала бы о гонке админов.
    const [moved] = await prisma.$transaction([
      prisma.wbOrder.updateMany({
        where: { id: orderId, status: "COMPLETED", heldAt: null },
        data: rebuyMove.data,
      }),
      ...(splitParts.length > 0
        ? [prisma.wbOrderGamepass.updateMany({
            where: { orderId },
            data: { purchasedAt: null },
          })]
        : []),
    ]);
    if (moved.count !== 1) {
      return NextResponse.json({ error: "Заказ уже перемещён другим администратором" }, { status: 409 });
    }
    if (rebuyMove.event) await prisma.orderEvent.create(rebuyMove.event).catch((err) => console.warn("[twa/orders] rebuy: журнал не записан:", err));
    cachedCounts = null;
    return NextResponse.json({
      ok: true,
      status: "PENDING",
      priorityAt: rebuy.data.priorityAt,
      rebuyAt: rebuy.data.rebuyAt,
      rebuyReason: rebuy.data.rebuyReason,
    });
  }

  if (action === "move-to") {
    const target = body.target as string;
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!note) return NextResponse.json({ error: "Заметка обязательна при переводе" }, { status: 400 });

    // ❄️ Перенос в «К выкупу» / «Готово» — такой же путь в очередь, как
    // «Вернуть к выкупу». Разморозка должна быть осознанным отдельным шагом.
    if (order.heldAt && target !== "FAVORITES")
      return NextResponse.json({ error: heldRefusal(order.heldReason) }, { status: 409 });

    // «Избранное» — не статус, а флаг: заказ остаётся в своём статусе.
    if (target === "FAVORITES") {
      const stamp = new Date().toISOString().slice(0, 10);
      await prisma.wbOrder.update({
        where: { id: orderId },
        data:  {
          isFavorite: true,
          adminNote: appendOrderAudit(
            order.adminNote,
            `[ПЕРЕНОС ${stamp} от ${actor.displayName}] → Избранное: ${note}`,
          ),
        },
      });
      cachedCounts = null;
      return NextResponse.json({ ok: true });
    }

    const statusMap: Record<string, string> = {
      BUYOUT: "PENDING",
      DIRECT: "PENDING",
      NEW: "AWAITING_GAMEPASS",
      ERROR: "ERROR",
      AWAITING_LINK: "AWAITING_GAMEPASS",
      DONE: "COMPLETED",
      REJECTED: "REJECTED",
    };
    const newStatus = statusMap[target];
    if (!newStatus) return NextResponse.json({ error: "Invalid target" }, { status: 400 });

    // Неоплаченный DIR нельзя руками перевести в очередь выкупа или «Готово» —
    // это открыло бы автовыкупу/менеджеру путь потратить робуксы без оплаты.
    if (unpaidDirect && (newStatus === "PENDING" || newStatus === "COMPLETED"))
      return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });

    const stamp = new Date().toISOString().slice(0, 10);
    const data: any = {
      adminNote: appendOrderAudit(
        order.adminNote,
        `[ПЕРЕНОС ${stamp} от ${actor.displayName}] ${order.status}→${newStatus} (${target}): ${note}`,
      ),
      isFavorite: false,
    };
    if (target === "DIRECT") { data.isDirectOrder = true; data.orderSource = "DIRECT"; }
    // Оплаченный прямой заказ и так лежит в общей очереди «К выкупу» — перенос не должен
    // стирать его природу, иначе клиент получит WB-сценарий уведомлений вместо прямого.
    if (target === "BUYOUT" && !(order.isDirectOrder && order.paidAt)) {
      data.isDirectOrder = false;
      data.orderSource = order.orderSource === "AVITO" ? "MANUAL" : order.orderSource;
    }
    // Перенос в «Готово» — тихая переклассификация (без уведомления клиенту,
    // в отличие от кнопки «Выкуплено»); курс фиксируем как при обычном выкупе.
    if (target === "DONE") {
      const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
      data.purchaseRate = settings?.purchaseRate ?? null;
      data.completedAt = new Date(); // Ф6.3: базис таймера разблокировки робуксов
      Object.assign(data, buildOrderProfitSnapshot(order, settings ?? {}, expectedGamepassPrice(order.amount)) ?? {});
    }
    if (target === "REJECTED") data.rejectionReason = note;
    if (target === "DONE" || target === "REJECTED") { data.priorityAt = null; data.priorityBy = null; }
    if (target !== "ERROR") data.buyoutErrorCode = null;
    if (target === "AWAITING_LINK" || target === "NEW") data.pendingAt = null;
    if ((target === "BUYOUT" || target === "DIRECT")
        && (order.status !== "PENDING" && order.status !== "IN_PROGRESS")) {
      data.pendingAt = new Date();
    }

    // До 12.12.2026 перенос менял статус без записи в журнал — лента заказа молчала.
    const movedTo = await moveOrder(prisma, {
      orderId, from: order.status, to: newStatus as WbOrderStatus, actor: `admin:${actor.displayName}`,
      data, reason: note, manual: true,
      extra: { wbCode: order.wbCode, why: "move-to", target },
    });
    if (!movedTo.moved)
      return NextResponse.json({ error: "Заказ уже перемещён другим администратором" }, { status: 409 });
    cachedCounts = null;
    return NextResponse.json({ ok: true });
  }

  if (action === "complete") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    if (!["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status))
      return NextResponse.json({ error: "Order must be PENDING, IN_PROGRESS or ERROR" }, { status: 400 });
    // ❄️ «Выкуплено» по замороженному или спорному заказу — это либо ошибка
    // нажатия, либо выкуп в обход заморозки. Сначала сними заморозку.
    const completeHeld = await assertOrderBuyable(prisma, orderId);
    if (completeHeld.held) return NextResponse.json({ error: completeHeld.message }, { status: 409 });
    { const rbxBusy = await rbxrubyBusyMessage(orderId); if (rbxBusy) return NextResponse.json({ error: rbxBusy }, { status: 409 }); }
    const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const currentRate = settings?.purchaseRate ?? null;
    // У разбитого заказа себестоимость — сумма списаний по частям. Считать её
    // от номинала заказа значило бы записать в прибыль выдуманное число: три
    // пасса по 1429 стоят 4287, а один на 3000 стоил бы 4286.
    const purchaseRobux = splitParts.length > 0
      ? splitParts.reduce((sum, p) => sum + (Number(p.chargedPrice) || expectedGamepassPrice(p.amount)), 0)
      : expectedGamepassPrice(order.amount);
    const money = buildOrderProfitSnapshot(order, settings ?? {}, purchaseRobux);
    const completedAt = new Date();
    const completeMove = planOrderMove({
      orderId, from: order.status, to: "COMPLETED", actor: `admin:${actor.displayName}`,
      // ⚡ живёт, пока заказ в очереди: закрытый заказ «первым» не бывает.
      data: { buyoutErrorCode: null, purchaseRate: currentRate, completedAt, priorityAt: null, priorityBy: null, ...(money ?? {}) },
      extra: { wbCode: order.wbCode, amount: order.amount, gross: purchaseRobux },
    });
    if (!await closeManual(order, completeMove, completedAt))
      return NextResponse.json({ error: "Заказ уже изменён. Обновите карточку." }, { status: 409 });
    cachedCounts = null;
    // Если процесс остановится до after, запись подхватит фоновая сверка.
    after(() => deliverCompletion(orderId, completedAt));
    return NextResponse.json({ ok: true });
  }

  /* ── Повторить уведомление о выкупе ───────────────────────────────────────
     Нужна ровно тогда, когда след доставки говорит «не дошло»: сообщение о
     выкупе — единственное, из которого покупатель узнаёт дату разблокировки
     робуксов, и терять его нельзя (49ANALQ: три дня тишины и обращение в
     поддержку). Действие идемпотентности не требует — админ жмёт осознанно. */
  if (action === "resend-completed-notice") {
    if (await completionPending(orderId)) return NextResponse.json({ error: "Доставка ещё проверяется" }, { status: 409 });
    if (order.status !== "COMPLETED") {
      return NextResponse.json({ error: "Заказ ещё не выкуплен" }, { status: 400 });
    }
    const notice = await notifyOrderCompleted(order.user, orderId, order.amount, order.isDirectOrder);
    await recordCompletedNotice({
      orderId,
      wbCode: order.wbCode,
      amount: order.amount,
      userDisplay: order.user?.username ? `@${order.user.username}` : order.user?.tgId ?? order.user?.vkId ?? "—",
      robloxUsername: order.robloxUsername,
      completedAt: order.completedAt,
      result: notice,
    });
    return NextResponse.json({
      ok: true,
      delivered: notice.delivered,
      bonusDelivered: notice.bonusDelivered,
      channel: notice.channel,
      msg: notice.delivered
        ? `Отправлено (${notice.channel.toUpperCase()})${notice.bonusDelivered ? "" : " — второе сообщение не дошло"}`
        : "Не доставлено — Telegram/VK отказал",
    });
  }

  // ── Ручная отметка части: выкупили руками, вне нашей кнопки ───────────────
  // Клиенту НИЧЕГО не уходит: он получил не весь заказ. Это внутренний
  // визуал — чтобы было видно, какие пассы уже взяты, и не взять их дважды.
  if (action === "mark-split-part") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    const partId = String(body.partId ?? "");
    const part = splitParts.find((p) => p.id === partId);
    if (!part) return NextResponse.json({ error: "Часть не найдена" }, { status: 404 });

    const markPurchased = body.purchased !== false;
    const stamp = new Date().toISOString().slice(0, 10);
    if (markPurchased) {
      const partHeld = await assertOrderBuyable(prisma, orderId);
      if (partHeld.held) return NextResponse.json({ error: partHeld.message }, { status: 409 });
    { const rbxBusy = await rbxrubyBusyMessage(orderId); if (rbxBusy) return NextResponse.json({ error: rbxBusy }, { status: 409 }); }
    }

    const fresh = await markManualPart(order, part, markPurchased ? new Date() : null);
    if (!fresh) return NextResponse.json({ error: "Заказ изменён или заморожен. Обновите карточку." }, { status: 409 });
    const change = markPurchased ? `отмечена выкупленной (${expectedGamepassPrice(part.amount)} R$ расчётно)` : "снята отметка выкупа";
    await appendAdminNote(orderId, `[РАЗБИВКА-РУЧНАЯ ${stamp}] часть ${part.position + 1}: GP ${part.gamepassId} ${change}`);
    cachedCounts = null;

    return NextResponse.json({
      ok: true,
      progress: describeSplitProgress(fresh),
      allDone: splitIsComplete(fresh),
      // Заказ намеренно НЕ закрывается сам: закрытие шлёт клиенту уведомление,
      // и решение «всё выдано» остаётся явным нажатием «Выкуплено».
      parts: fresh.map((p) => ({ id: p.id, purchasedAt: p.purchasedAt })),
    });
  }

  if (action === "reject") {
    if (!REJECTABLE_STATUSES.includes(order.status))
      return NextResponse.json({ error: "Cannot reject this order" }, { status: 400 });
    const rejectionReason = String(reason ?? "не указана");
    const rejected = await moveOrder(prisma, {
      orderId, from: order.status, to: "REJECTED", actor: `admin:${actor.displayName}`,
      data: { buyoutErrorCode: null, rejectionReason, priorityAt: null, priorityBy: null },
      reason: rejectionReason, extra: { wbCode: order.wbCode },
    });
    if (!rejected.moved)
      return NextResponse.json({ error: "Заказ уже перемещён другим администратором" }, { status: 409 });
    // Не оплачен — бонус и скидка возвращаются покупателю, как при его собственной отмене.
    if (unpaidDirect) await revertWebOrderBenefits(orderId, "CANCELLED_BY_MANAGER").catch((err) => console.error("[twa/orders] льготы не вернулись", orderId, err));
    cachedCounts = null;
    notifyOrderRejected(order.user, order.wbCode, rejectionReason, order.amount).catch(() => {});
    return NextResponse.json({ ok: true });
  }

  if (action === "purchase") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    if (!["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status))
      return NextResponse.json({ error: "Order must be PENDING, IN_PROGRESS or ERROR" }, { status: 400 });

    // ❄️ Гард заморозки — до всякого похода в Roblox и до списания робуксов.
    // Читает не только `heldAt` заказа, но и `OrderHold`: заказ мог родиться по
    // заранее замороженному коду за минуту до того, как крон-свип его пометил.
    const heldCheck = await assertOrderBuyable(prisma, orderId);
    if (heldCheck.held) return NextResponse.json({ error: heldCheck.message }, { status: 409 });
    { const rbxBusy = await lockManualBuy(orderId, actor.displayName, lockOwner); if (rbxBusy) return NextResponse.json({ error: rbxBusy }, { status: 409 }); }

    // ── Разбитый заказ: покупаем ТЕКУЩУЮ часть ──────────────────────────────
    // Инвариант суммы перечитывается здесь заново: между привязкой и выкупом
    // части могли отредактировать, а разошедшаяся сумма означает, что
    // покупатель получит не то количество робуксов, за которое заплатил.
    const activePart = splitParts.length > 0 ? nextUnpurchasedPart(splitParts) : null;
    if (splitParts.length > 0) {
      try {
        assertSplitCoversOrder(splitParts, order.amount);
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof SplitError ? err.message : "Разбиение повреждено" },
          { status: 409 },
        );
      }
      if (!activePart)
        return NextResponse.json({ error: "Все части уже выкуплены — обнови список" }, { status: 409 });
    }
    /** Номинал, под который проверяется цена: у разбитого заказа — часть. */
    const guardAmount = activePart ? activePart.amount : order.amount;

    let gpId: string;
    if (activePart) {
      gpId = activePart.gamepassId;
    } else {
      const gpMatch = order.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/);
      if (!gpMatch) return NextResponse.json({ error: "No gamepass URL" }, { status: 400 });
      gpId = gpMatch[1];
    }

    const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const cookie = settings?.robloxCookie;
    if (!cookie) return NextResponse.json({ error: "Cookie не задан. Добавь его в TWA → Аккаунт → 🔑" }, { status: 400 });

    // Fetch donor-specific info immediately before purchase. Typed Roblox Plus
    // uses the buyer price in the official browser flow; unknown/regional
    // differences still trigger replacement search.
    let info: ResolvedGamepass;
    try {
      info = await resolveGamepassForBuyer(gpId, cookie);
    } catch (err) {
      const status = err instanceof BuyoutError ? err.status : 502;
      return NextResponse.json({ error: err instanceof Error ? err.message : "Не удалось получить product-info" }, { status });
    }

    if (!info.isForSale)
      return NextResponse.json({ error: "Геймпасс не на продаже" }, { status: 400 });

    const stamp = new Date().toISOString().slice(0, 10);
    const unsafeBuyerPrice = info.hasUnsafeBuyerPrice;
    if (unsafeBuyerPrice) {
      const original = info;
      const replacement = await findFullPriceReplacement(order, cookie, gpId, guardAmount);
      if (!replacement) {
        const wasRegional = order.buyoutErrorCode === BUYOUT_ERROR_REGIONAL_PRICE;
        const line = `[РЕГ-ЦЕНА ${stamp}] GP ${gpId}: донор ${original.price} R$, база ${original.basePriceInRobux} R$; полная замена по нику не найдена`;
        await moveOrder(prisma, {
          orderId, from: null, to: "ERROR", actor: `admin:${actor.displayName}`,
          data: { buyoutErrorCode: BUYOUT_ERROR_REGIONAL_PRICE },
          reason: "региональная цена", extra: { wbCode: order.wbCode, gamepassId: gpId },
        });
        await appendAdminNote(orderId, line);
        cachedCounts = null;
        if (!wasRegional) {
          // Цена части, если заказ набором: клиент чинит один конкретный пасс.
          notifyRegionalPriceNeeded(order.user, order.wbCode, expectedGamepassPrice(guardAmount)).catch(() => {});
        }
        return NextResponse.json({
          ok: true,
          success: false,
          failureCode: BUYOUT_ERROR_REGIONAL_PRICE,
          status: "ERROR",
          msg: `Рег. цена ${original.price}/${original.basePriceInRobux} R$ — безопасной замены по нику не найдено`,
        });
      }

      gpId = String(replacement.info.gamepassId);
      info = replacement.info;
      // У разбитого заказа заменяется КОНКРЕТНАЯ часть; `gamepassUrl` заказа
      // просто следует за текущей частью, как и везде в этом коде.
      if (activePart) {
        await prisma.wbOrderGamepass.update({
          where: { id: activePart.id },
          data: { gamepassId: gpId, gamepassUrl: `https://www.roblox.com/game-pass/${gpId}` },
        });
      }
      await prisma.wbOrder.update({
        where: { id: orderId },
        data: {
          gamepassUrl: `https://www.roblox.com/game-pass/${gpId}`,
          robloxUsername: replacement.resolvedName,
          buyoutErrorCode: null,
        },
      });
      await appendAdminNote(
        orderId,
        `[РЕГ-ЗАМЕНА ${stamp}] GP ${original.gamepassId} (${original.price}/${original.basePriceInRobux} R$) → GP ${gpId} (${info.price} R$)`,
      );
    }

    if (info.robloxPlusDiscountPercent) {
      await appendAdminNote(
        orderId,
        `[ROBLOX PLUS ${stamp}] GP ${gpId}: скидка ${info.robloxPlusDiscountPercent}%, списание ${info.price} R$, база продавца ${info.basePriceInRobux} R$`,
      );
    }

    const price = info.price;
    const base = info.basePriceInRobux;
    const creatorId = info.sellerId;
    const creatorName: string | null = info.sellerName;
    if (!unsafeBuyerPrice && order.buyoutErrorCode === BUYOUT_ERROR_REGIONAL_PRICE) {
      await prisma.wbOrder.update({ where: { id: orderId }, data: { buyoutErrorCode: null } });
    }

    // ЦЕНА-СТОП (PLAN-gp-price-guard Ш1, инцидент 12.07): выкуп возможен только
    // по цене, ожидаемой из номинала заказа. Раньше покупали по live-цене без
    // сверки — клиент, поднявший цену пасса после приёма ботом, получал больше.
    // Статус заказа НЕ меняем: это проблема строки, не «ошибка выкупа».
    const { ok: priceOk, expected } = checkGamepassPrice(guardAmount, price, base);
    if (!priceOk) {
      const scope = activePart ? `часть ${activePart.position + 1} на ${guardAmount} R$` : `номинал ${order.amount}`;
      await appendAdminNote(orderId, `[ЦЕНА-СТОП ${stamp}] пасс ${price} R$ ≠ ожид ${expected} R$ (${scope}) — выкуп заблокирован`);
      return NextResponse.json({ ok: true, success: false,
        msg: `⛔ Цена пасса ${price} R$ ≠ ожидаемой ${expected} R$ (${scope}). Выкуп заблокирован — нужен пасс ровно за ${expected} R$.` });
    }
    // ПРОДАВЕЦ-СТОП: подтверждённый ник заказа должен совпадать с создателем
    // пасса (перенос seller-check из автовыкупа — ловит подменённый ГП).
    if (!sellerMatchesOrder(order.robloxUsername, creatorName)) {
      await appendAdminNote(orderId, `[ПРОДАВЕЦ-СТОП ${stamp}] продавец ${creatorName} ≠ ник ${order.robloxUsername} — выкуп заблокирован`);
      return NextResponse.json({ ok: true, success: false,
        msg: `⛔ Продавец пасса ${creatorName} ≠ нику заказа ${order.robloxUsername}. Выкуп заблокирован — проверь, чей это геймпасс.` });
    }

    const purchaseResult = await purchaseGamepassWithCookie(cookie, {
      productId: info.productId,
      price,
      sellerId: creatorId,
      gamepassId: gpId,
    });

    if (purchaseResult.success) {
      const currentRate = settings?.purchaseRate ?? null;
      const purchaserUsername = settings?.robloxAccountName ?? null;
      const chargedPrice = Number(purchaseResult.price ?? price);

      // ── Разбитый заказ: закрылась часть ───────────────────────────────────
      // Робуксы уже списаны, поэтому отметка части идёт ПЕРВОЙ и отдельно от
      // закрытия заказа: упасть между покупкой и записью можно, и тогда
      // повторное нажатие обязано увидеть, что эта часть уже оплачена.
      if (activePart) {
        await prisma.wbOrderGamepass.update({
          where: { id: activePart.id },
          data: { gamepassId: gpId, chargedPrice, purchasedAt: new Date() },
        });
        const fresh: StoredPart[] = await prisma.wbOrderGamepass.findMany({
          where: { orderId },
          orderBy: { position: "asc" },
        });
        const nextPart = nextUnpurchasedPart(fresh);
        const progress = describeSplitProgress(fresh);
        await appendAdminNote(
          orderId,
          `[РАЗБИВКА ${stamp}] часть ${activePart.position + 1}/${fresh.length}: GP ${gpId} за ${chargedPrice} R$ (${progress})`,
        );

        if (!splitIsComplete(fresh)) {
          // Заказ остаётся в очереди: покупатель не получил всё оплаченное,
          // и уведомлять его об исполнении рано.
          await moveOrder(prisma, {
            orderId, from: null, to: "IN_PROGRESS", actor: `admin:${actor.displayName}`,
            data: {
              gamepassUrl: nextPart ? `https://www.roblox.com/game-pass/${nextPart.gamepassId}` : order.gamepassUrl,
              buyoutErrorCode: null,
            },
            extra: { wbCode: order.wbCode, why: "split-part", part: activePart.position + 1, gross: chargedPrice },
          });
          cachedCounts = null;
          await notifyRetailBuyoutAdmins({
            source: "twa-order",
            wbCode: order.wbCode,
            gamepassId: gpId,
            amount: activePart.amount,
            chargedPrice,
            donorName: purchaserUsername,
            sellerName: creatorName,
            balance: purchaseResult.balance,
          }).catch((err) => console.warn("[twa/orders] admin buyout notification failed:", err));
          return NextResponse.json({
            ok: true,
            success: true,
            splitProgress: progress,
            splitDone: false,
            nextGamepassId: nextPart?.gamepassId ?? null,
            chargedPrice,
            basePrice: base,
            balance: purchaseResult.balance,
            msg: `Часть ${progress} куплена за ${chargedPrice} R$. Осталось ${fresh.length - fresh.filter((p) => p.purchasedAt).length} — нажми «Выкупить» ещё раз.`,
          });
        }
      }

      // Себестоимость заказа — сумма всех списаний, а не последнее из них.
      const totalCharged = activePart
        ? splitChargedTotal(
            await prisma.wbOrderGamepass.findMany({ where: { orderId }, select: { chargedPrice: true, purchasedAt: true } }),
          )
        : chargedPrice;
      const money = buildOrderProfitSnapshot(order, settings ?? {}, totalCharged);
      const completedAt = new Date();
      const closed = await prisma.$transaction(async tx => {
        const moved = await moveOrder(tx, {
          orderId, from: order.status, fromAny: ["PENDING", "IN_PROGRESS", "ERROR"], to: "COMPLETED",
          where: { userId: order.userId, amount: order.amount },
          actor: `admin:${actor.displayName}`,
          data: { buyoutErrorCode: null, purchaseRate: currentRate, purchaserUsername, completedAt, priorityAt: null, priorityBy: null, ...(money ?? {}) },
          extra: { wbCode: order.wbCode, amount: order.amount, gross: totalCharged, why: "buyout" },
        });
        if (moved.moved) await queueCompletion(tx, order, completedAt);
        return moved.moved;
      });
      cachedCounts = null;
      if (closed) after(() => deliverCompletion(orderId, completedAt));
      await notifyRetailBuyoutAdmins({
        source: "twa-order",
        wbCode: order.wbCode,
        gamepassId: gpId,
        amount: order.amount,
        chargedPrice: totalCharged,
        donorName: purchaserUsername,
        sellerName: creatorName,
        balance: purchaseResult.balance,
      }).catch((err) => console.warn("[twa/orders] admin buyout notification failed:", err));
      return NextResponse.json({
        ok: true,
        success: true,
        ...(activePart ? { splitProgress: describeSplitProgress(splitParts), splitDone: true } : {}),
        robloxPlusDiscountPercent: info.robloxPlusDiscountPercent,
        chargedPrice: totalCharged,
        basePrice: base,
        balance: purchaseResult.balance,
        msg: closed ? purchaseResult.msg : "Покупка прошла, но заказ уже изменён. Не выкупайте повторно. Проверьте историю.",
      });
    }

    const infrastructureFailure = isBrowserInfrastructureFailure(purchaseResult.reason ?? purchaseResult.msg);
    if (!infrastructureFailure) {
      await moveOrder(prisma, {
        orderId, from: order.status, fromAny: ["PENDING", "IN_PROGRESS"], to: "ERROR",
        actor: `admin:${actor.displayName}`,
        data: {
          buyoutErrorCode: /already.?own/i.test(purchaseResult.reason ?? purchaseResult.msg)
            ? "GAMEPASS_REUSED"
            : null,
        },
        reason: String(purchaseResult.reason ?? purchaseResult.msg ?? "").slice(0, 200) || null,
        extra: { wbCode: order.wbCode, why: "buyout-failed" },
      });
      cachedCounts = null;
    }
    return NextResponse.json({
      ok: true,
      success: false,
      msg: infrastructureFailure
        ? browserFailureMessage(purchaseResult.reason ?? purchaseResult.msg)
        : purchaseResult.msg,
      failureCode: infrastructureFailure ? BUYOUT_ERROR_LEGACY_PURCHASE_FLOW : undefined,
      status: infrastructureFailure ? order.status : "ERROR",
    });
  }


  // Универсальное редактирование заказа из карточки (обобщение edit-avito на
  // все источники): менеджер правит номинал/ник/геймпасс ЗА клиента — кейс
  // QARJR71 12.07 (замена подставленного пасса + корректировка номинала).
  // Заметка правится в NotesEditor карточки; изменения аудируются в adminNote.
  if (action === "edit-order") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    // ❄️ Раньше гарда здесь не было, и он не был нужен: правку открывала только
    // кнопка на карточке, а у замороженного заказа карточка кнопок выкупа не
    // показывает. С 31.08 лист заказа умеет переключаться в правку по введённому
    // коду — замороженный заказ стал достижим из формы создания, и правка без
    // гарда была бы чёрным ходом мимо заморозки: поправил ник с геймпассом, и
    // заказ снова выглядит рабочим. Разморозка обязана быть отдельным шагом.
    if (order.heldAt)
      return NextResponse.json({ error: heldRefusal(order.heldReason) }, { status: 409 });
    if (!EDITABLE_STATUSES.includes(order.status))
      return NextResponse.json({ error: "Нельзя редактировать в этом статусе" }, { status: 400 });
    /* Выкупленный заказ правится с 10.11.2026 (RVAMP3J: покупатель прислал
       другой пасс уже после «Выкуплено»). Это правка записи, а не выкуп:
       статус остаётся COMPLETED, номинал не трогаем (по нему посчитана
       прибыль). Выкупить на новый пасс — отдельной кнопкой «🔁 Перевыкуп». */
    const completedEdit = order.status === "COMPLETED";

    const data: any = {};
    const changes: string[] = [];
    /** ID пасса, который ставит эта правка — нужен следу «цена-стоп обойдён». */
    let attachedGamepassId: string | null = null;
    /** Куда правка двигает заказ; `null` — статус прежний. */
    let nextStatus: WbOrderStatus | null = null;

    if (body.amount !== undefined) {
      const amt = Number(body.amount);
      if (!amt || !Number.isFinite(amt) || amt < 1)
        return NextResponse.json({ error: "amount должен быть > 0" }, { status: 400 });
      if (order.isDirectOrder && amt !== order.amount)
        return NextResponse.json({ error: "У прямого заказа номинал привязан к оплате — правь ник/геймпасс" }, { status: 400 });
      if (completedEdit && amt !== order.amount)
        return NextResponse.json({ error: "У выкупленного заказа номинал не правится — по нему посчитана прибыль" }, { status: 400 });
      if (amt !== order.amount) { data.amount = amt; changes.push(`номинал ${order.amount}→${amt}`); }
    }

    if (body.robloxUsername !== undefined) {
      const nick = String(body.robloxUsername ?? "").trim().replace(/^@/, "") || null;
      if (nick !== (order.robloxUsername ?? null)) {
        data.robloxUsername = nick;
        changes.push(`ник ${order.robloxUsername ?? "—"}→${nick ?? "—"}`);
      }
    }

    if (body.gamepassUrl !== undefined) {
      const raw = String(body.gamepassUrl ?? "").trim();
      const gpId = raw.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? (/^\d{4,}$/.test(raw) ? raw : null);
      if (raw && !gpId)
        return NextResponse.json({ error: "Геймпасс: нужна ссылка roblox.com/game-pass/<id> или ID" }, { status: 400 });
      const oldId = gpIdOf(order.gamepassUrl);
      if ((gpId ?? null) !== (oldId ?? null)) {
        // Выкупленный заказ правят задним числом — там это уже факт, а не выбор.
        const bigPass = gpId && !completedEdit ? singlePassRefusal(data.amount ?? order.amount) : null;
        if (bigPass) return NextResponse.json({ error: bigPass, split: true }, { status: 409 });
        // Дедуп как в create-manual: ГП уже в другом активном заказе → 409,
        // force обходит (осознанное решение менеджера).
        if (gpId && body.force !== true) {
          const candidates = await prisma.wbOrder.findMany({
            where: { isTest: false, id: { not: orderId }, status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS"] }, gamepassUrl: { contains: `/${gpId}` } },
            orderBy: { createdAt: "desc" }, take: 5,
            select: { wbCode: true, status: true, gamepassUrl: true },
          });
          const existing = candidates.find((o: any) => gpIdOf(o.gamepassUrl) === gpId);
          if (existing)
            return NextResponse.json({
              error: `На этот геймпасс уже есть активный заказ ${existing.wbCode}`,
              existing: { wbCode: existing.wbCode, status: existing.status },
            }, { status: 409 });
        }
        data.gamepassUrl = gpId ? `https://www.roblox.com/game-pass/${gpId}` : null;
        attachedGamepassId = gpId ?? null;
        data.buyoutErrorCode = null;
        changes.push(gpId ? `ГП ${oldId ?? "—"}→${gpId}` : `ГП ${oldId} снят`);
        // Переходы статуса — паритет с edit-avito: появился пасс → в очередь,
        // сняли пасс → ждать ссылку. Замена пасса в ERROR статус не трогает.
        // Выкупленный заказ остаётся выкупленным: в очередь его возвращает
        // только «Перевыкуп» (с причиной и меткой «не дошло»).
        if (completedEdit) { /* статус не трогаем */ }
        else if (!gpId) { nextStatus = "AWAITING_GAMEPASS"; data.pendingAt = null; }
        else if (!order.gamepassUrl) { nextStatus = "PENDING"; data.pendingAt = new Date(); }
      }
    }

    /* Источник заказа — тоже поле карточки, а не отдельная операция.
       `WB_DBS` в списке обязателен: заказ, приехавший из доставки, отличается
       от обычного вебешного полосой очереди и правилами уведомлений, и
       «поправить источник» без него значило бы «поправить на неверный». */
    if (body.orderSource !== undefined) {
      const src = String(body.orderSource ?? "");
      if (!["WB", "WB_DBS", "DIRECT", "MANUAL"].includes(src))
        return NextResponse.json({ error: "Неизвестный источник заказа" }, { status: 400 });
      if (src !== order.orderSource) {
        data.orderSource = src;
        changes.push(`источник ${order.orderSource}→${src}`);
        // Источник и признак «прямой» меняются вместе — иначе фильтр «Прямые»
        // видит заказ, а очередь выкупа не поднимает его наверх (19.10).
        const direct = directPatchForSource(order, src, {
          now: new Date(), actor: actor.displayName,
          directSaleKopecks: directPrice(data.amount ?? order.amount) * 100,
        });
        Object.assign(data, direct);
        if (direct.isDirectOrder === true) changes.push(direct.paidAt ? "прямой, оплата подтверждена" : "прямой");
        if (direct.isDirectOrder === false) changes.push("больше не прямой");
      }
    }

    /* Заметка правится ЗДЕСЬ же, человеческой частью: редактор карточки — одно
       окно на все поля, и «сохранил поля, а заметку забыл вторым запросом» —
       это ровно та потеря, из-за которой правки делали в двух местах.
       Машинный аудит сохраняется, как в `set-note` с `keepTags`. */
    let noteAfter: string | null | undefined;
    if (typeof body.note === "string") {
      const next = body.note.trim().slice(0, 2000);
      const lines = (order.adminNote ?? "").split("\n").map((line: string) => line.trim());
      const humanBefore = lines.filter((line: string) => line && !line.startsWith("[")).join(" · ");
      if (next !== humanBefore) {
        const tagged = lines.filter((line: string) => line.startsWith("["));
        noteAfter = [...tagged, ...(next ? [next] : [])].join("\n").slice(0, 2000) || null;
        data.adminNote = noteAfter;
        changes.push(next ? "заметка" : "заметка снята");
      }
    }

    if (Object.keys(data).length === 0)
      return NextResponse.json({ error: "Нет изменений" }, { status: 400 });

    const splitBlock = splitEditRefusal(splitParts, { amount: "amount" in data, gamepass: "gamepassUrl" in data });
    if (splitBlock) return NextResponse.json({ error: splitBlock, split: true }, { status: 409 });

    // Пишем в тот заказ, который админ видел: выкупили или сменили пасс — правка устарела.
    const seen = { gamepassUrl: order.gamepassUrl };
    const saved = nextStatus
      ? (await moveOrder(prisma, {
          orderId, from: order.status, to: nextStatus, actor: `admin:${actor.displayName}`, data, where: seen,
          extra: { wbCode: order.wbCode, why: "edit-order", changes },
        })).moved
      : (await prisma.wbOrder.updateMany({ where: { id: orderId, status: order.status, ...seen }, data })).count === 1;
    if (!saved) return NextResponse.json({ error: ORDER_CHANGED_TEXT }, { status: 409 });
    const stamp = new Date().toISOString().slice(0, 10);
    await appendAdminNote(orderId, `[EDIT ${stamp} от ${actor.displayName}] ${changes.join(", ")}`);

    /* Пасс не по номиналу поставлен осознанно (решение владельца 04.09.2026).
       Карточка спрашивает подтверждение и присылает увиденную цену — след
       остаётся здесь, потому что заметку заказа пишет сервер, а не клиент.
       Гард выкупа это НЕ отменяет: покупка на такой цене всё равно встанет,
       и заказ будет ждать решения уже на выкупе, а не молча уедет мимо денег. */
    if (attachedGamepassId && body.priceAck !== undefined) {
      const seen = Number(body.priceAck);
      const expected = expectedGamepassPrice(data.amount ?? order.amount);
      if (Number.isFinite(seen) && seen > 0 && Math.abs(seen - expected) > PRICE_TOL) {
        await appendAdminNote(
          orderId,
          `[ЦЕНА-СТОП ОБОЙДЁН ${stamp} от ${actor.displayName}] пасс ${attachedGamepassId} — ${seen} R$ при ожидаемых ${expected} R$`,
        );
      }
    }

    /* Появившийся пасс — то же событие, что и `attach-gamepass`, и клиент
       обязан узнать о нём так же: до 03.09 правка молча ставила заказ в
       очередь, а привязка из формы создания о ней сообщала. Два разных
       поведения на одно и то же действие — хуже любого из них. */
    let notified: string | null = null;
    if (nextStatus === "PENDING" && data.gamepassUrl) {
      notified = await notifyGamepassAttached(order.user, order.wbCode).catch(() => null);
    }
    cachedCounts = null;
    return NextResponse.json({ ok: true, changes, notified, note: noteAfter });
  }

  if (action === "set-source") {
    const src = body.source as string;
    if (!["WB", "DIRECT", "MANUAL"].includes(src))
      return NextResponse.json({ error: "Invalid source" }, { status: 400 });
    if (unpaidDirect && !isDirectSource(src)) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    await prisma.wbOrder.update({
      where: { id: orderId },
      data: {
        orderSource: src as OrderSource,
        ...directPatchForSource(order, src, {
          now: new Date(), actor: actor.displayName, directSaleKopecks: directPrice(order.amount) * 100,
        }),
      },
    });
    cachedCounts = null;
    return NextResponse.json({ ok: true });
  }

  if (action === "purchase-script") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    // Скрипт — тот же выкуп, только руками в браузере.
    const scriptHeld = await assertOrderBuyable(prisma, orderId);
    if (scriptHeld.held) return NextResponse.json({ error: scriptHeld.message }, { status: 409 });
    { const rbxBusy = await lockManualBuy(orderId, actor.displayName, lockOwner); if (rbxBusy) return NextResponse.json({ error: rbxBusy }, { status: 409 }); }
    const gpMatch = order.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/);
    if (!gpMatch) return NextResponse.json({ error: "No gamepass URL" }, { status: 400 });
    const gpId = gpMatch[1];

    const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const donorCookie = settings?.robloxCookie as string | null | undefined;

    let info: ResolvedGamepass;
    let browserFallback = false;

    if (donorCookie) {
      try {
        info = await resolveGamepassForBuyer(gpId, donorCookie);
      } catch (err) {
        if (err instanceof BuyoutError && err.status >= 500) {
          // Browser service down — fall back to public API
          try {
            info = await resolveGamepass(gpId);
            browserFallback = true;
          } catch (fallbackErr) {
            const status = fallbackErr instanceof BuyoutError ? fallbackErr.status : 502;
            return NextResponse.json({ error: fallbackErr instanceof Error ? fallbackErr.message : "Не удалось получить данные геймпасса" }, { status });
          }
        } else {
          const status = err instanceof BuyoutError ? err.status : 502;
          return NextResponse.json({ error: err instanceof Error ? err.message : "Не удалось получить персональную цену Roblox" }, { status });
        }
      }
    } else {
      try {
        info = await resolveGamepass(gpId);
        browserFallback = true;
      } catch (err) {
        const status = err instanceof BuyoutError ? err.status : 502;
        return NextResponse.json({ error: err instanceof Error ? err.message : "Не удалось получить данные геймпасса" }, { status });
      }
    }

    const price = info.price;
    const base = info.basePriceInRobux;
    const isManagedPricing = info.isManagedPricing;
    const isForSale = info.isForSale;
    const creatorId = info.sellerId;
    const creatorName = info.sellerName;
    const name = info.name;

    if (info.hasUnsafeBuyerPrice) {
      return NextResponse.json({
        error: `Рег. или неизвестная цена ${price}/${base} R$ — скрипт не выдан`,
        failureCode: BUYOUT_ERROR_REGIONAL_PRICE,
      }, { status: 409 });
    }

    // ЦЕНА-СТОП (PLAN-gp-price-guard Ш2): скрипт с live-ценой радостно купил бы
    // и подороженный пасс — при расхождении с номиналом скрипт не выдаётся.
    const { ok: priceOk, expected } = checkGamepassPrice(order.amount, price, base);
    if (!priceOk)
      return NextResponse.json(
        { error: `⛔ Цена пасса ${price} R$ ≠ ожидаемой ${expected} R$ (номинал ${order.amount}) — скрипт не выдан` },
        { status: 409 },
      );

    // Donor identity is part of the single-egress guard: a script without the
    // verified buyer account could execute in an unrelated Roblox tab.
    if (!info.buyerAccountId)
      return NextResponse.json(
        { error: "Не удалось подтвердить аккаунт донора — скрипт не выдан" },
        { status: 503 },
      );

    const script = buildGamepassPurchaseScript({
      gamepassId: gpId,
      productId: info.productId,
      expectedPrice: price,
      sellerId: creatorId,
      buyerUserId: info.buyerAccountId,
    });

    return NextResponse.json({
      ok: true, script, name, price, base, creatorName,
      isForSale, isManagedPricing, gamepassId: gpId,
      pageUrl: gamepassPageUrl(gpId),
      browserFallback,
    });
  }

  if (action === "attach-gamepass") {
    // attach переводит заказ в PENDING (очередь выкупа) — для неоплаченного DIR закрыто.
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    /* ❄️ Заморозка. Привязка ставит заказ в очередь выкупа — то самое, что
       заморозка запрещает; без гарда она была чёрным ходом: вставил ссылку, и
       заказ снова выглядит рабочим (та же дыра, что закрыли у `edit-order`
       31.08). Читаем `OrderHold`, а не только `heldAt`: заморозка ставится по
       КОДУ и может быть старше самого заказа, а крон-свип помечает его не
       мгновенно. Интерфейс кнопку уже прячет — здесь стоит запрет. */
    const attachHeld = await assertOrderBuyable(prisma, orderId, { allowRejected: true });
    if (attachHeld.held) return NextResponse.json({ error: attachHeld.message }, { status: 409 });
    const raw = String(body.gamepassId ?? "").trim();
    const idMatch = raw.match(/game-pass(?:es)?\/(\d+)/i) ?? raw.match(/^(\d+)$/);
    if (!idMatch)
      return NextResponse.json({ error: "gamepassId обязателен (ID или URL)" }, { status: 400 });
    const gamepassUrl = `https://www.roblox.com/game-pass/${idMatch[1]}`;
    const splitBlock = splitEditRefusal(splitParts, { gamepass: true }) ?? singlePassRefusal(order.amount);
    if (splitBlock) return NextResponse.json({ error: splitBlock, split: true }, { status: 409 });

    const ATTACHABLE = ["AWAITING_GAMEPASS", "REJECTED", "ERROR", "PENDING"];
    if (!ATTACHABLE.includes(order.status))
      return NextResponse.json({ error: `Нельзя привязать геймпасс к заказу в статусе ${order.status}` }, { status: 400 });

    const now = new Date().toISOString().slice(0, 10);
    const auditNote = `[GP-ATTACH ${now}] ${gamepassUrl} (вручную из TWA)`;
    const existingNote = order.adminNote ? order.adminNote + "\n" : "";

    const attached = await moveOrder(prisma, {
      orderId, from: order.status, to: "PENDING", actor: `admin:${actor.displayName}`,
      where: { gamepassUrl: order.gamepassUrl },
      data: {
        gamepassUrl,
        pendingAt: order.status === "PENDING" ? order.pendingAt : new Date(),
        rejectionReason: null,
        adminId: null,
        adminNote: (existingNote + auditNote).slice(0, 2000),
        buyoutErrorCode: null,
      },
      extra: { wbCode: order.wbCode, why: "attach-gamepass" },
    });
    if (!attached.moved) return NextResponse.json({ error: ORDER_CHANGED_TEXT }, { status: 409 });
    cachedCounts = null;

    // Дожидаемся реальной отправки: менеджер должен знать, дошло ли уведомление
    // (VK error 901 у юзеров без диалога с сообществом теряется молча).
    const notified = await notifyGamepassAttached(order.user, order.wbCode).catch(() => null);

    return NextResponse.json({
      ok: true,
      wbCode: order.wbCode,
      notified,
    });
  }

  /* ── 🔑 Ключ покупателя вставляет АДМИН ───────────────────────────────────
     Владелец, 18.10.2026: «очень часто они кидают ключ нам, а не боту, проще
     самим его вставить в заказ и сделать все за них».

     До этого ключ принимали только от самого покупателя и только три двери:
     ветка «пришли ключ» в ботах, форма инструкции и личный кабинет. Когда ключ
     присылали менеджеру в чат (WB, TG, VK), единственным путём было уговорить
     человека вставить его ещё раз — уже в бота.

     Ядро не дублируется: пассы создаёт тот же `createPassesWithKey`, что и
     сайт, со своим следом, шифрованием ключа и событиями аудита. Здесь — дверь
     для админа, проверка «реально ли создалось» и привязка к заказу.

     Порядок после создания задан владельцем (О1): сначала карточка НАМ — чтобы
     убедиться, что пассы действительно на месте, — и только потом заказ встаёт
     в очередь выкупа и уходит сообщение покупателю.

     Ключ не возвращается, не логируется и не попадает ни в одну карточку
     (`docs/ops/security.md`). Доступ — только `requireAdmin` (гейт в начале POST).
     ──────────────────────────────────────────────────────────────────────── */
  if (action === "create-gamepass-by-key") {
    if (!gamepassAutocreateEnabled())
      return NextResponse.json({ error: "Создание пассов по ключу выключено (GAMEPASS_AUTOCREATE)" }, { status: 409 });
    // Привязка ставит заказ в очередь выкупа — то же, что запрещают заморозка
    // и неоплаченный прямой заказ (дыра, закрытая у `attach-gamepass`).
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });
    // Заморозка запрещает ВЫКУП, а не создание пасса (8L3JCD5, 27.11.2026):
    // ключ принимаем и на замороженном заказе, заказ остаётся замороженным —
    // очереди выкупа фильтруют `heldAt` сами. Исключение — «автозащита»
    // (деньги вернулись, отмена WB, код аннулирован): выкупа не будет никогда.
    const keyHeld = await assertOrderBuyable(prisma, orderId, { allowRejected: true });
    const keyHeldReason = keyHeld.held ? keyHeld.reason : null;
    if (keyHeld.held) {
      const holdRow = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { heldBy: true } });
      if (!holdRow?.heldBy || holdRow.heldBy === PROBLEM_HOLD_ACTOR)
        return NextResponse.json({ error: keyHeld.message }, { status: 409 });
    }

    const KEYABLE = ["AWAITING_GAMEPASS", "REJECTED", "ERROR", "PENDING"];
    if (!KEYABLE.includes(order.status))
      return NextResponse.json({ error: `Нельзя создавать пассы для заказа в статусе ${order.status}` }, { status: 400 });

    // Каждый шаг ходит в Roblox через мост — льём по админу, а не только по IP.
    const keyLimit = rateLimit(`admin-key:${actor.userId ?? actor.displayName ?? clientIp(req)}`, 8, 0.05);
    if (!keyLimit.ok)
      return NextResponse.json(
        { error: "Слишком часто — подожди немного" },
        { status: 429, headers: { "retry-after": String(keyLimit.retryAfter) } },
      );

    const key = typeof body.key === "string" ? body.key.trim() : "";
    const rawNick = typeof body.nick === "string" && body.nick.trim()
      ? body.nick
      : order.robloxUsername ?? order.probableNick ?? "";
    let nick = String(rawNick).trim().replace(/^@/, "");
    // Ссылка на игру — когда инвентарь закрыт и по нику игры не видны.
    const rawGameRef = typeof body.gameRef === "string" ? body.gameRef.slice(0, 500) : "";
    const game = rawGameRef ? parseExperienceRef(rawGameRef) : null;

    if (!key || key.length > MAX_KEY_LEN || !looksLikeApiKey(key))
      return NextResponse.json({ error: "Это не похоже на ключ Open Cloud: одна длинная строка без пробелов" }, { status: 400 });
    /* 12.12.2026 (владелец): ключ прислали в чат, а ника в заказе нет — клиент
       инструкцию не открывал. Ник не нужен: владелец зашит в самом ключе,
       ник берём из публичного профиля (в Roblox уходит только id). */
    let nickFromKey = false;
    if (!nick) {
      const ownerId = apiKeyOwnerId(key);
      const owner = ownerId ? await getRobloxUserById(ownerId).catch(() => null) : null;
      if (isOrderNick(owner?.name)) { nick = owner.name; nickFromKey = true; }
    }
    if (!/^[A-Za-z0-9_]{3,20}$/.test(nick))
      return NextResponse.json({ error: nick
        ? "Нужен ник Roblox покупателя (логин из профиля, не отображаемое имя)"
        : "Ник по ключу не определился — впиши ник покупателя" }, { status: 400 });
    if (rawGameRef && !game)
      return NextResponse.json({ error: keyCreateVerdict("bad_game_link").text, code: "bad_game_link" }, { status: 400 });

    /* Шаг 1 — проверка ключа мостом. Подтверждает `game-pass:read` и
       `:write` по отдельности и отдаёт КАНОНИЧЕСКИЙ ник с аватаром: админ
       подтверждает создание по увиденному аккаунту, а не вслепую. */
    const verdict = await verifyGamePassKeyViaBridge({ apiKey: key, username: nick, ...(game ?? {}) });
    if (!verdict.ok) {
      const human = keyCreateVerdict(verdict.error);
      console.warn(`[admin-key] ключ не принят: ${verdict.error} (заказ ${order.wbCode})`);
      // Годный ключ (нет игры, сбой Roblox) не теряем: воркер применит сам.
      const parked = await parkRobloxKey(prisma, {
        key, nick, error: verdict.error, userId: order.user?.id ?? order.userId ?? null, wbCode: order.wbCode,
      });
      return NextResponse.json(
        { error: `${human.title}. ${human.text}${parked ? " Ключ сохранён — пасс создастся сам, как только станет можно." : ""}`, code: verdict.error ?? "roblox_error", needsGameLink: human.needsGameLink ?? false, parked },
        { status: 409 },
      );
    }
    // Ник сохраняем канонический: по нему потом ищется ключ и сверяется продавец.
    const confirmed = verdict.account?.name ?? verdict.username ?? nick;
    // Набор — ЭТАЛОННЫЙ под номинал (как в боте и в кабинете), а не «чего не
    // хватает на аккаунте»: лишний пасс никому не мешает, а неудобный для
    // выкупа — мешает. По ключу — стандартные пассы 200/300/500/1000/1500
    // (14.12.2026): 800 → 500 + 300, 2000 → 1500 + 500.
    const targets = createTargetsFor(order.amount);

    if (body.dryRun === true) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        nick: confirmed,
        nickFromKey,
        account: verdict.account ?? null,
        targets,
        hasGamepass: Boolean(order.gamepassUrl) || splitParts.length > 0,
      });
    }

    const keyUserId: string | null = order.user?.id ?? order.userId ?? null;

    /* «Только сохранить» — ключ прислали впрок. Дальше он сработает сам на
       следующем заказе этого покупателя (`createPassesWithStoredKey`). */
    if (body.saveOnly === true) {
      const saved = await rememberRobloxApiKey({
        key, robloxUsername: confirmed, userId: keyUserId, orderId: order.id,
        result: "verified", createdPasses: 0,
      });
      if (saved === "skipped")
        return NextResponse.json({ error: "Ключ не сохранён: не настроено шифрование (WB_DELIVERY_ENCRYPTION_KEY)" }, { status: 500 });
      return NextResponse.json({ ok: true, saved: true, nick: confirmed });
    }

    // Молча заменить пасс, который уже стоит в очереди выкупа, нельзя.
    if ((order.gamepassUrl || splitParts.length > 0) && body.replace !== true)
      return NextResponse.json(
        { error: "У заказа уже есть геймпасс — отметь «заменить», если точно нужно создать новый", code: "has_gamepass" },
        { status: 409 },
      );
    if (splitParts.some((p) => p.purchasedAt))
      return NextResponse.json(
        { error: `Часть заказа уже выкуплена (${describeSplitProgress(splitParts)}) — новые пассы создавать нельзя` },
        { status: 409 },
      );

    const stamp = new Date().toISOString().slice(0, 10);
    const outcome = await createPassesWithKey({
      key,
      nick: confirmed,
      code: order.wbCode,
      userId: keyUserId,
      targets: targets.map((t) => t.price),
      game,
      via: "admin-key",
      byAdmin: actor.displayName,
    });

    if (outcome.created.length === 0) {
      const human = keyCreateVerdict(outcome.error);
      // След нужен и у неудачи: следующий админ должен видеть, что ключ уже
      // пробовали и чем это кончилось, а не пробовать второй раз.
      await prisma.wbOrder.update({
        where: { id: orderId },
        data: {
          adminNote: appendOrderAudit(
            order.adminNote,
            `[КЛЮЧ-АДМИН ${stamp}] ${actor.displayName}: ключ принят, создать не вышло (${outcome.error ?? "roblox_error"})`,
          ),
        },
      });
      return NextResponse.json(
        { error: `${human.title}. ${human.text}`, code: outcome.error ?? "roblox_error", needsGameLink: human.needsGameLink ?? false },
        { status: 409 },
      );
    }

    /* Шаг 2 — «реально ли создалось» (решение владельца О1).
       API ответил «создал» — это ещё не значит, что пасс стоит в продаже с
       нужной ценой. Выкуп такой пасс не возьмёт, и узнать об этом надо здесь,
       а не из жалобы покупателя через сутки. */
    const keySettings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const keyCookie = keySettings?.robloxCookie;
    const checks: { gamepassId: string; price: number; live: { price: number | null; isForSale: boolean } | null }[] = [];
    for (const pass of outcome.created) {
      const attempt = await resolveGamepassForBinding(String(pass.gamePassId), keyCookie);
      checks.push({
        gamepassId: String(pass.gamePassId),
        price: pass.priceInRobux,
        live: attempt.info
          ? { price: attempt.info.basePrice ?? attempt.info.price, isForSale: attempt.info.isForSale }
          : null,
      });
    }

    // Набор создан не полностью — в очередь выкупа такой заказ ставить нельзя:
    // сумма частей не закроет номинал. Привязываем головной пасс, статус не
    // трогаем, и админ добирает остальное «Набрать под заказ».
    const complete = outcome.created.length === targets.length;
    const prices = outcome.created.map((pass) => pass.priceInRobux);

    /* Шаг 3 — карточка НАМ. Идёт ДО формирования заказа: владелец просил
       сначала убедиться, что пассы на месте, и только потом вести заказ дальше. */
    const adminCard = await notifyAdminsKeyCreated({
      wbCode: order.wbCode,
      amount: order.amount,
      nick: confirmed,
      adminName: actor.displayName,
      passes: checks,
      error: outcome.error ?? null,
      attached: complete,
    }).catch(() => ({ admins: 0, sent: 0 }));

    /* Шаг 4 — формируем заказ. Один пасс — путём `attach-gamepass`, набор —
       строками `WbOrderGamepass`, как `set-gamepass-split`. */
    const noteLine = (complete
      ? `[КЛЮЧ-АДМИН ${stamp}] ${actor.displayName}: создано и привязано ${checks.map((c) => `${c.gamepassId} (${c.price} R$)`).join(", ")}`
      : `[КЛЮЧ-АДМИН ${stamp}] ${actor.displayName}: создано ${outcome.created.length} из ${targets.length} ` +
        `(${checks.map((c) => `${c.gamepassId} (${c.price} R$)`).join(", ")}) — набор НЕ полный, дособерите заказ`)
      + (keyHeldReason ? ` · заказ заморожен, выкуп после разморозки` : "");
    const needsHands = checks.some(passNeedsHands);

    // Проверка и создание шли десятки секунд: выкупленный за это время заказ в очередь не вернётся.
    const put = await putPassesOnOrder(prisma, {
      order, partial: !complete,
      passes: outcome.created.map((pass, index) => ({ gamepassId: pass.gamePassId, amount: targets[index].amount })),
      data: {
        adminNote: appendOrderAudit(order.adminNote, noteLine),
        // Ник подтверждён ключом: пассы созданы именно на этом аккаунте, и
        // продавца выкуп сверяет по `robloxUsername`.
        ...(order.robloxUsername ? {} : { robloxUsername: confirmed }),
      },
      actor: `admin:${actor.displayName}`,
      extra: { wbCode: order.wbCode, why: "admin-key", created: outcome.created.length },
    });
    if (!put) {
      return NextResponse.json({
        error: `${ORDER_CHANGED_TEXT} Пассы на аккаунте ${confirmed} созданы, но к заказу не привязаны: ${checks.map((c) => c.gamepassId).join(", ")}.`,
        code: "order_changed",
      }, { status: 409 });
    }
    cachedCounts = null;

    /* Шаг 5 — покупателю. Обычный текст привязки здесь соврал бы: человек
       ничего не присылал боту и делать ему больше нечего. Неполный набор
       покупателю не анонсируем — заказ ещё не готов. */
    const notified = complete
      ? keyHeldReason
        ? await notifyHeldOrderPassForBuyer(order.user, order.wbCode, keyHeldReason).catch(() => null)
        : await notifyGamepassCreatedForBuyer(order.user, order.wbCode, { nick: confirmed, prices }).catch(() => null)
      : null;

    return NextResponse.json({
      ok: true,
      wbCode: order.wbCode,
      nick: confirmed,
      created: checks,
      complete,
      queued: complete && !keyHeldReason,
      held: keyHeldReason,
      needsHands,
      notified,
      adminCard,
      ...(outcome.error ? { partialError: outcome.error } : {}),
    });
  }

  /* ── Лента событий заказа (В3, досье веб-админки) ──────────────────────────
     Одна лента на автоматику и людей: `OrderEvent` — это то, что сделала
     система, `adminNote` — то, что дописывали руками (`appendOrderAudit`).
     При трёх админах это главный ответ на «почему заказ в таком виде»,
     поэтому строки заметки отдаются вместе с событиями, а не отдельно. */
  /* ── Карточка покупателя: кто он и что заказывал ──────────────────────────
     Раздел «История» шторки заказа. Грузится по запросу: в ленту это не
     нужно, а в шторке отвечает на «он у нас впервые?», «сколько уже взял?»,
     «не было ли с ним отмен». Тестовые заказы не считаются. */
  /* ── 🔗 Контакты заказа (17.11.2026): кто ещё, кроме владельца, получает
     уведомления. Добавить — по @нику, tg:ID или vk:ID; убрать — мягко. */
  if (action === "add-contact" || action === "remove-contact") {
    if (action === "remove-contact") {
      const contactId = typeof body.contactId === "string" ? body.contactId : "";
      const res = await removeOrderContact(prisma, { contactId, pressedByUserId: null, by: `admin:${actor.displayName}` });
      if (!res.ok) return NextResponse.json({ error: res.reason === "already" ? "Уже убран" : "Контакт не найден" }, { status: 400 });
      return NextResponse.json({ ok: true, contacts: await listOrderContacts(prisma, orderId) });
    }
    const raw = typeof body.who === "string" ? body.who.trim() : "";
    const tg = raw.match(/^(?:tg[:\s]*)?(\d{5,15})$/i);
    const vk = raw.match(/^(?:vk[:\s]*|id)(\d{1,15})$/i);
    const handle = raw.replace(/^@/, "");
    let target: { id: string; tgId: string | null; vkId: string | null; name: string | null; username: string | null } | null = null;
    const pick = { id: true, tgId: true, vkId: true, name: true, username: true } as const;
    if (vk) target = await prisma.user.upsert({ where: { vkId: vk[1] }, create: { vkId: vk[1] }, update: {}, select: pick });
    else if (tg) target = await prisma.user.upsert({ where: { tgId: tg[1] }, create: { tgId: tg[1] }, update: {}, select: pick });
    else if (/^[A-Za-z0-9_]{4,32}$/.test(handle)) {
      target = await prisma.user.findFirst({ where: { usernameLower: exactName(handle) }, select: pick });
      if (!target) return NextResponse.json({ error: `@${handle} нет в базе — он ещё не писал боту. Введите tg:ID или vk:ID` }, { status: 404 });
    } else {
      return NextResponse.json({ error: "Укажите @ник Telegram, tg:ID или vk:ID" }, { status: 400 });
    }
    const label = target.username ? `@${target.username}` : target.name ?? (target.tgId ? `tg:${target.tgId}` : `vk:${target.vkId}`);
    const res = await addOrderContact(prisma, {
      orderId, userId: target.id, via: "admin", evidence: null,
      platform: target.tgId ? "TG" : "VK", label,
    });
    if (!res.ok) {
      const why = { own: "Это владелец заказа", held: "Заказ заморожен", revoked: "По коду возврат WB", limit: "У заказа уже 5 аккаунтов", no_order: "Заказ не найден" }[res.reason];
      return NextResponse.json({ error: why }, { status: 400 });
    }
    return NextResponse.json({ ok: true, contacts: await listOrderContacts(prisma, orderId) });
  }

  if (action === "user-history") {
    const userId = order.user?.id;
    if (!userId) return NextResponse.json({ error: "У заказа нет покупателя" }, { status: 404 });
    const contactsPromise = listOrderContacts(prisma, orderId);
    const [user, orders, totals, invited, qualified] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true, tgId: true, vkId: true, name: true, username: true, robloxUsername: true,
          robloxDisplayName: true, balance: true, bonusExpiresAt: true, rubleDiscount: true,
          reviewBonusGrantedAt: true, createdAt: true,
          referredBy: { select: { name: true, username: true } },
        },
      }),
      prisma.wbOrder.findMany({
        where: { userId, isTest: false },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true, wbCode: true, amount: true, status: true, orderSource: true, isDirectOrder: true,
          createdAt: true, completedAt: true, robloxUsername: true, gamepassId: true, heldAt: true,
          rejectionReason: true,
        },
      }),
      prisma.wbOrder.groupBy({
        by: ["status"],
        where: { userId, isTest: false },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      // 👥 Рефералы (16.11.2026): сколько пришло по ссылке и сколько из них
      // засчитано по правилам программы (купили и получили код).
      prisma.user.count({ where: { referredById: userId } }).catch(() => 0),
      countQualifiedInvites(userId).catch(() => 0),
    ]);
    const byStatus: Record<string, { count: number; amount: number }> = {};
    for (const row of totals as { status: string; _count: { _all: number }; _sum: { amount: number | null } }[]) {
      byStatus[row.status] = { count: row._count._all, amount: row._sum.amount ?? 0 };
    }
    const all = Object.values(byStatus).reduce((acc, v) => acc + v.count, 0);
    return NextResponse.json({
      ok: true,
      user,
      stats: {
        orders: all,
        completed: byStatus.COMPLETED?.count ?? 0,
        completedRobux: byStatus.COMPLETED?.amount ?? 0,
        rejected: byStatus.REJECTED?.count ?? 0,
        open: all - (byStatus.COMPLETED?.count ?? 0) - (byStatus.REJECTED?.count ?? 0),
      },
      referrals: {
        invited,
        qualified,
        referredBy: user?.referredBy ? (user.referredBy.username ? `@${user.referredBy.username}` : user.referredBy.name ?? "по ссылке") : null,
      },
      orders,
      // 🔗 Другие аккаунты этого заказа (`OrderContact`), включая убранных — с отметкой.
      contacts: await contactsPromise,
    });
  }

  if (action === "order-events") {
    const events = await prisma.orderEvent.findMany({
      where: { orderId },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { id: true, type: true, payload: true, createdAt: true },
    });
    return NextResponse.json({
      ok: true,
      events,
      // Ручной след: строки вида «[ВОЗВРАТ 2026-09-03 от Дью] …».
      noteLines: (order.adminNote ?? "")
        .split("\n")
        .map((line: string) => line.trim())
        .filter(Boolean),
      createdAt: order.createdAt,
      pendingAt: order.pendingAt,
      completedAt: order.completedAt ?? null,
      heldAt: order.heldAt,
      heldReason: order.heldReason,
      heldBy: order.heldBy,
    });
  }

  // ── След покупателя: что он вводил и присылал ────────────────────────────
  // Читается при разборе спора («я такой ник не указывал»), поэтому грузится
  // по запросу, а не в общий список — там это лишний вес на каждой карточке.
  if (action === "order-audit") {
    const events = await prisma.orderEvent.findMany({
      // + где бот покупателя не понял и что у него просили (20.10.2026):
      // спор «я присылал ссылку» разбирается по этим же строкам.
      where: { orderId, type: { in: ["AUDIT_NICK_ENTERED", "AUDIT_GAMEPASS_SUBMITTED", "AUDIT_GAMEPASS_AUTOCREATED", BUYER_STEP_EVENT.SENT, BUYER_STEP_EVENT.DEAD_END, PLACE_HELP_EVENT] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, type: true, payload: true, createdAt: true },
    });
    return NextResponse.json({
      ok: true,
      wbCode: order.wbCode,
      createdAt: order.createdAt,
      // Подтверждённый ник и выкупленный пасс — вторая половина доказательства:
      // их пишет Roblox, а не покупатель.
      confirmedNick: order.robloxUsername,
      gamepassId: order.gamepassId,
      events,
    });
  }

  // Кандидаты для разбиения: пассы ника заказа с их номиналом «нетто».
  // Админ тыкает по найденным пассам, а не переписывает ID руками — ошибиться
  // в двадцатизначном числе проще, чем кажется.
  if (action === "split-candidates") {
    const nick = order.robloxUsername ?? order.probableNick;
    // Пассы, которые покупатель прислал ID-шниками: поиск по нику их видит не
    // всегда (скрытый плейс, другой аккаунт) — а без них разбивку не собрать.
    const extraIds = [...new Set(
      (Array.isArray(body.extraIds) ? body.extraIds : [])
        .map((raw: unknown) => parseGamepassRef(String(raw ?? "").trim()))
        .filter((id: string | null): id is string => Boolean(id)),
    )].slice(0, MAX_SPLIT_PARTS) as string[];
    if (!nick && extraIds.length === 0)
      return NextResponse.json({ error: "У заказа нет ника Roblox — добавьте пассы по ID" }, { status: 400 });

    const found = nick ? await searchForSalePassesByNick(nick).catch(() => null) : null;
    const listed: { gamepassId: string; name: string; price: number; manual?: boolean }[] =
      found?.status === "ok"
        ? found.passes.map((p: any) => ({ gamepassId: String(p.gamepassId), name: p.name, price: Number(p.price) }))
        : [];

    const settings = extraIds.some((id) => !listed.some((p) => p.gamepassId === id))
      ? await prisma.globalSettings.findUnique({ where: { id: "global" } })
      : null;
    const unresolved: string[] = [];
    for (const id of extraIds) {
      if (listed.some((p) => p.gamepassId === id)) continue;
      const { info } = await resolveGamepassForBinding(id, settings?.robloxCookie);
      if (!info || info.basePrice == null) { unresolved.push(id); continue; }
      listed.push({ gamepassId: id, name: info.name, price: info.basePrice, manual: true });
    }

    const busy = await liveOrdersOnPasses(
      prisma, listed.map((p) => p.gamepassId), orderId,
      ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR", "AWAITING_PAYMENT", "PAYMENT_PENDING"],
    );

    return NextResponse.json({
      ok: true,
      nick,
      // Имя, которым ответил Roblox: в заказе может лежать другой регистр или
      // старый ник, а список подписан аккаунтом, где пассы реально лежат.
      resolvedName: found?.status === "ok" ? found.resolvedName ?? nick : nick,
      ...(found && found.status !== "ok" ? { reason: found.status } : !found && nick ? { reason: "unreachable" } : {}),
      unresolved,
      passes: listed.map((p) => ({
        gamepassId: p.gamepassId,
        name: p.name,
        price: p.price,
        // Номинал, который закрывает этот пасс в ЭТОМ заказе: 2141 и 2145 — те же 1500.
        amount: passAmountFor(p.price, order.amount),
        busyWith: busy.get(p.gamepassId)?.wbCode ?? null,
        manual: p.manual ?? false,
      })),
    });
  }

  // ── Разбиение выкупа: несколько геймпассов на один заказ ──────────────────
  // Покупателю бывает удобнее выставить три пасса по 1000 вместо одного на
  // 3000 — а прайс-гард сверяет цену с номиналом ЗАКАЗА, и такой заказ не
  // выкупить вообще. Здесь у каждой части свой номинал, и гард смотрит на него.
  if (action === "set-gamepass-split") {
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 409 });

    const SPLITTABLE = ["AWAITING_GAMEPASS", "REJECTED", "ERROR", "PENDING", "IN_PROGRESS"];
    if (!SPLITTABLE.includes(order.status))
      return NextResponse.json({ error: `Нельзя разбить заказ в статусе ${order.status}` }, { status: 400 });
    // Уже купленную часть нельзя ни выбросить, ни переоценить: робуксы списаны.
    if (splitParts.some((p) => p.purchasedAt))
      return NextResponse.json(
        { error: `Часть заказа уже выкуплена (${describeSplitProgress(splitParts)}) — сначала сними разбиение через «Снять разбиение»` },
        { status: 409 },
      );

    let parts;
    try {
      parts = buildSplitParts(body.parts, order.amount);
    } catch (err) {
      if (err instanceof SplitError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }

    // ── Проверка каждой части на живом Roblox ────────────────────────────────
    // Ровно те же три вопроса, что задаёт обычный выкуп, только про часть:
    // пасс продаётся, принадлежит нику заказа, стоит ровно `expectedGamepassPrice(amount)`.
    // Повторы одного пасса законны и проверяются на общих основаниях: цена у
    // него одна, значит и номинал у всех его частей одинаковый —
    // `buildSplitParts` это уже сверил.
    const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const cookie = settings?.robloxCookie;
    const checked: { gamepassId: string; amount: number; name: string; price: number | null }[] = [];
    /** Части, про которые Roblox не ответил вообще ни по одному источнику. */
    const unverified: string[] = [];
    let unverifiedReason = "";
    // Один пасс может стоять в нескольких частях (у покупателя один пасс на
    // 1000, а заказ на 2000) — Roblox о нём спрашиваем один раз.
    const resolved = new Map<string, BindingInfo | null>();
    for (const part of parts) {
      let info: BindingInfo | null | undefined = resolved.get(part.gamepassId);
      if (info === undefined) {
        const attempt = await resolveGamepassForBinding(part.gamepassId, cookie);
        info = attempt.info;
        if (!info && attempt.reason) unverifiedReason = attempt.reason;
        resolved.set(part.gamepassId, info);
      }
      if (!info) {
        if (!unverified.includes(part.gamepassId)) unverified.push(part.gamepassId);
        checked.push({ gamepassId: part.gamepassId, amount: part.amount, name: "?", price: null });
        continue;
      }
      if (!info.isForSale)
        return NextResponse.json({ error: `Геймпасс ${part.gamepassId} не выставлен на продажу` }, { status: 409 });

      const { ok, expected } = partPriceMatches(part, info.price, info.basePrice);
      if (!ok)
        return NextResponse.json({
          error: `Геймпасс ${part.gamepassId}: цена ${info.basePrice ?? info.price} R$ ≠ ожидаемой ${expected} R$ для части на ${part.amount} R$`,
        }, { status: 409 });

      if (!sellerMatchesOrder(order.robloxUsername, info.sellerName))
        return NextResponse.json({
          error: `Геймпасс ${part.gamepassId} принадлежит ${info.sellerName}, а заказ на ${order.robloxUsername}`,
        }, { status: 409 });

      checked.push({ gamepassId: part.gamepassId, amount: part.amount, name: info.name, price: info.price });
    }

    // Чужой заказ на том же пассе — это гонка за один и тот же геймпасс:
    // кто выкупит первым, второй получит AlreadyOwned и списание впустую.
    const foreign = await prisma.wbOrder.findFirst({
      where: {
        id: { not: orderId },
        isTest: false,
        status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR", "AWAITING_PAYMENT", "PAYMENT_PENDING"] },
        gamepassId: { in: parts.map((p) => p.gamepassId) },
      },
      select: { wbCode: true, gamepassId: true },
    });
    if (foreign)
      return NextResponse.json(
        { error: `Геймпасс ${foreign.gamepassId} уже привязан к заказу ${foreign.wbCode}` },
        { status: 409 },
      );

    const stamp = new Date().toISOString().slice(0, 10);
    // Повтор пасса — не ошибка, но след о нём в заметке нужен: следующую такую
    // часть обязан выкупать ДРУГОЙ донор, иначе Roblox ответит AlreadyOwned.
    const repeats = [...new Map(
      parts.map((p) => [p.gamepassId, parts.filter((q) => q.gamepassId === p.gamepassId).length]),
    )].filter(([, n]) => n > 1);
    const line = `[РАЗБИВКА ${stamp}] ${parts.length} ч.: ` +
      checked.map((c) => `${c.gamepassId} (${c.amount} R$ / ${c.price ?? "цена ?"} R$)`).join(", ") +
      (repeats.length
        ? ` · повторы: ${repeats.map(([id, n]) => `${id} ×${n}`).join(", ")} — каждый с ДРУГОГО донора`
        : "") +
      // След обязателен: разбиение записано без подтверждения от Roblox, и
      // единственная проверка цены и продавца у этих частей теперь — та, что
      // сработает перед списанием робуксов.
      (unverified.length
        ? ` · БЕЗ ПРОВЕРКИ ${unverified.join(", ")} (${unverifiedReason}) — цену и продавца сверит выкуп`
        : "");
    // Легаси-поле `gamepassUrl` указывает на ТЕКУЩУЮ часть: очередь, поиск, уведомления и скрипт
    // покупки видят ровно тот пасс, который покупается прямо сейчас.
    const put = await putPassesOnOrder(prisma, {
      order, passes: parts,
      data: { adminNote: ((order.adminNote ? order.adminNote + "\n" : "") + line).slice(0, 2000) },
      actor: `admin:${actor.displayName}`,
      extra: { wbCode: order.wbCode, why: "split-set", parts: parts.length },
    });
    if (!put) return NextResponse.json({ error: ORDER_CHANGED_TEXT }, { status: 409 });
    cachedCounts = null;

    return NextResponse.json({
      ok: true,
      wbCode: order.wbCode,
      parts: checked,
      total: checked.reduce((sum, c) => sum + c.amount, 0),
      // Экран обязан сказать это вслух: разбиение записано, но пассы никто не
      // подтвердил. Молчаливое «готово» выглядело бы как обычная проверенная
      // привязка.
      warning: unverified.length
        ? `Roblox не ответил про ${unverified.join(", ")} (${unverifiedReason}). Разбиение записано без проверки цены и продавца — их сверит выкуп.`
        : null,
    });
  }

  if (action === "clear-gamepass-split") {
    if (splitParts.length === 0)
      return NextResponse.json({ error: "У заказа нет разбиения" }, { status: 400 });
    // Снятие разбиения после частичного выкупа теряет след уже списанных
    // робуксов, поэтому оно только явное и с отметкой в заметке.
    const purchased = splitParts.filter((p) => p.purchasedAt);
    const stamp = new Date().toISOString().slice(0, 10);
    const line = purchased.length
      ? `[РАЗБИВКА-СНЯТА ${stamp}] было куплено ${describeSplitProgress(splitParts)} на ${splitChargedTotal(splitParts)} R$ — сверь вручную`
      : `[РАЗБИВКА-СНЯТА ${stamp}] ничего не куплено`;

    /* 12.12.2026 (заказ на 1000): после снятия в заказе оставался пасс ПЕРВОЙ части —
       на 300 из 1000. Заказ так и стоял «К выкупу», а сторож цены кричал
       «429 ≠ 1429». Ничего не куплено и пасс заказа — только часть суммы →
       заказ снова ждёт пасс(ы) на всю сумму. После частичного выкупа не
       трогаем: там сверка руками (строка в заметке). */
    const headPart = splitParts.find((p) => order.gamepassUrl && order.gamepassUrl.includes(p.gamepassId)) ?? splitParts[0];
    const backToWaiting = purchased.length === 0
      && ["PENDING", "REJECTED", "ERROR"].includes(order.status)
      && Boolean(headPart) && headPart.amount < order.amount;
    // Что просить: до 1500 один пасс, больше — части не крупнее 1500 (14.12.2026).
    const needPrice = passPricesText(order.amount);
    const waitLine = backToWaiting ? `\n[ЖДЁМ-ПАСС ${stamp}] нужно: ${needPrice}` : "";

    const clearNote = ((order.adminNote ? order.adminNote + "\n" : "") + line + waitLine).slice(0, 2000);
    const cleared = await prisma.$transaction(async (tx) => {
      const seen = { gamepassUrl: order.gamepassUrl };
      const ok = backToWaiting
        ? (await moveOrder(tx, {
            orderId, from: order.status, to: "AWAITING_GAMEPASS", actor: `admin:${actor.displayName}`, where: seen,
            data: { adminNote: clearNote, gamepassUrl: null, gamepassId: null, pendingAt: null, buyoutErrorCode: null },
            extra: { wbCode: order.wbCode, why: "clear-split" },
          })).moved
        : (await tx.wbOrder.updateMany({ where: { id: orderId, status: order.status, ...seen }, data: { adminNote: clearNote } })).count === 1;
      if (ok) await tx.wbOrderGamepass.deleteMany({ where: { orderId } });
      return ok;
    });
    if (!cleared) return NextResponse.json({ error: ORDER_CHANGED_TEXT }, { status: 409 });
    cachedCounts = null;
    return NextResponse.json({
      ok: true,
      hadPurchased: purchased.length,
      message: backToWaiting
        ? `Разбиение снято. Пасс заказа был только на часть суммы — заказ снова ждёт геймпасс: ${needPrice}.`
        : null,
    });
  }

  if (action === "rebind-order") {
    const { targetUserId, note } = body;
    if (!targetUserId) return NextResponse.json({ error: "targetUserId обязателен" }, { status: 400 });

    if (!REBINDABLE_STATUSES.includes(order.status))
      return NextResponse.json({ error: `Нельзя перепривязать заказ в статусе ${order.status}` }, { status: 400 });

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, tgId: true, vkId: true, username: true, name: true },
    });
    if (!targetUser) return NextResponse.json({ error: "Пользователь не найден" }, { status: 404 });

    if (targetUser.id === order.userId)
      return NextResponse.json({ error: "Заказ уже привязан к этому пользователю" }, { status: 400 });

    const newPlatform = targetUser.tgId ? "TG" : "VK";
    const oldLabel = order.user?.username || order.user?.tgId || order.user?.vkId || order.userId;
    const newLabel = targetUser.username || targetUser.tgId || targetUser.vkId || targetUser.id;
    const now = new Date().toISOString().slice(0, 10);
    const auditNote = `[REBIND ${now}] ${order.platform}:${oldLabel} → ${newPlatform}:${newLabel}` + (note ? ` (${note})` : "");

    const existingNote = order.adminNote ? order.adminNote + "\n" : "";

    await prisma.$transaction([
      prisma.wbOrder.update({
        where: { id: orderId },
        data: {
          userId: targetUser.id,
          platform: newPlatform,
          adminNote: (existingNote + auditNote).slice(0, 2000),
        },
      }),
      prisma.wbCode.updateMany({
        where: { code: order.wbCode },
        data: { userId: targetUser.id },
      }),
    ]);

    cachedCounts = null;

    // Дожидаемся отправки — менеджер должен видеть, дошло ли (VK 901 молчалив).
    const notified = await notifyRebind(targetUser, order.amount, order.wbCode, !!order.gamepassUrl).catch(() => null);

    return NextResponse.json({ ok: true, platform: newPlatform, notified });
  }

  // ── 👁 GP-watch из карточки: live-поиск ГП по вероятному нику + пинг клиенту ─
  // Кнопка «Найти ГП и оповестить» / «Оповестить ещё раз» во вкладке «Ждут ссылку».
  /* ── 📨 Инструкция покупателю: вся или её часть ──────────────────────────
     Поддержка объясняет словами, а где в боте нужная кнопка, покупатель не
     находит (20.10.2026). Бот присылает ему новое сообщение ровно с нужными
     кнопками; ответ бот принимает и без кнопки (`classifyBuyerInput`).
     ──────────────────────────────────────────────────────────────────────── */
  if (action === "send-step") {
    const kind = body.kind;
    if (!isBuyerStepKind(kind))
      return NextResponse.json({ error: "Неизвестный шаг" }, { status: 400 });
    if (!BUYER_STEP_STATUSES.includes(order.status))
      return NextResponse.json({ error: `Заказ в статусе ${order.status} — у покупателя ничего не просим` }, { status: 400 });
    if (order.heldAt)
      return NextResponse.json({ error: "❄️ Заказ заморожен — сначала разморозь" }, { status: 400 });
    if (unpaidDirect) return NextResponse.json({ error: UNPAID_DIR_ERROR }, { status: 400 });
    const customText = typeof body.text === "string" ? body.text.trim().slice(0, 1000) : "";
    if (kind === "custom" && !customText)
      return NextResponse.json({ error: "Впиши текст сообщения" }, { status: 400 });
    if (!order.user?.tgId && !order.user?.vkId)
      return NextResponse.json({ error: "У покупателя нет ни Telegram, ни VK — написать некуда" }, { status: 400 });

    // Двойное нажатие не должно дать два одинаковых сообщения подряд.
    const bucket = Math.floor(Date.now() / 60_000);
    const idempotencyKey = `step:${order.id}:${kind}:${bucket}`;
    const dup = await prisma.orderEvent.findUnique({ where: { idempotencyKey }, select: { id: true } });
    if (dup) return NextResponse.json({ error: "Этот шаг уже отправлен минуту назад" }, { status: 409 });

    const channel = await notifyBuyerStep(order.user, order, kind, customText).catch(() => null);
    await prisma.orderEvent.create({
      data: {
        orderId: order.id,
        type: BUYER_STEP_EVENT.SENT,
        idempotencyKey,
        payload: {
          kind,
          channel,
          by: actor.displayName,
          ...(kind === "custom" ? { text: customText.slice(0, 300) } : {}),
          at: new Date().toISOString(),
        },
      },
    }).catch((err: unknown) => console.warn("[send-step] событие не записано:", err instanceof Error ? err.message : err));
    if (!channel)
      return NextResponse.json({ ok: false, channel: null, error: "Не доставлено: покупатель закрыл бота или не писал сообществу" }, { status: 502 });
    return NextResponse.json({ ok: true, channel });
  }

  /* ── Что просили у покупателя и где бот его не понял ────────────────────
     Отдельно от `order-events`: меню «📨 Инструкция» нужны только эти
     типа, и грузятся они по открытию формы, а не на каждую карточку. */
  /* ── 🧭 «Вся история» пути покупателя ─────────────────────────────────
     Лента отдаёт по 12 последних событий; здесь — все, по запросу. */
  if (action === "buyer-journey") {
    const events = await prisma.orderEvent.findMany({
      where: { orderId, type: { in: [...JOURNEY_EVENT_TYPES] } },
      orderBy: { createdAt: "asc" },
      take: 300,
      select: { type: true, payload: true, createdAt: true },
    });
    return NextResponse.json({
      ok: true,
      events: events.map((event) => ({ type: event.type, payload: trimJourneyPayload(event.payload), createdAt: event.createdAt })),
    });
  }

  if (action === "buyer-step-trail") {
    const events = await prisma.orderEvent.findMany({
      where: { orderId, type: { in: [BUYER_STEP_EVENT.SENT, BUYER_STEP_EVENT.DEAD_END, PLACE_HELP_EVENT] } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { type: true, payload: true, createdAt: true },
    });
    // Превью строит клиент тем же `buyerStepMessage`, что и отправку: ему
    // нужны поля заказа, канал доставки и причина, если слать нельзя.
    const blocked = order.heldAt ? "❄️ Заказ заморожен — сначала разморозь"
      : unpaidDirect ? UNPAID_DIR_ERROR
        : !BUYER_STEP_STATUSES.includes(order.status) ? `Заказ в статусе «${order.status}» — у покупателя ничего не просим`
          : !order.user?.tgId && !order.user?.vkId ? "У покупателя нет ни Telegram, ни VK — написать некуда"
            : null;
    return NextResponse.json({
      ok: true,
      trail: events.map((event) => ({
        at: event.createdAt,
        type: event.type,
        text: buyerStepEventText(event.type, event.payload) ?? event.type,
      })),
      stepOrder: {
        wbCode: order.wbCode,
        amount: order.amount,
        isDirectOrder: order.isDirectOrder,
        robloxUsername: order.robloxUsername,
        probableNick: order.probableNick,
      },
      channel: order.user?.tgId ? "tg" : order.user?.vkId ? "vk" : null,
      blocked,
    });
  }

  if (action === "gpwatch-notify") {
    if (order.status !== "AWAITING_GAMEPASS")
      return NextResponse.json({ error: `Заказ уже в статусе ${order.status}` }, { status: 400 });
    const nick = order.probableNick ?? order.robloxUsername;
    if (!nick)
      return NextResponse.json({ error: "У заказа нет вероятного ника" }, { status: 400 });

    const search = await searchForSalePassesByNick(nick);
    if (search.status === "user_not_found")
      return NextResponse.json({ error: `Ник «${nick}» не найден на Roblox` }, { status: 404 });
    if (search.status === "error")
      return NextResponse.json({ error: "Roblox не ответил — попробуй ещё раз" }, { status: 502 });

    const passes = closingPasses(order.amount, search.passes.map((p) => ({ ...p, gamepassId: String(p.gamepassId), isForSale: true })));
    if (!passes)
      return NextResponse.json({
        found: false,
        passes: search.passes.length,
        error: `У «${nick}» нет нужного: ${passPriceLabel(order.amount)} (в продаже: ${search.passes.length})`,
      }, { status: 404 });

    const notified = await notifyGpWatchPing(order.user, order.id, nick, passes).catch(() => null);
    const passKey = gpWatchKey(passes);
    if (notified) {
      await prisma.wbOrder.update({
        where: { id: orderId },
        data: { gpWatchNotifiedPassId: passKey, gpWatchLastCheckAt: new Date() },
      });
    }

    return NextResponse.json({ ok: true, found: true, passKey, what: passesText(passes.map((p) => p.price)), notified });
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
