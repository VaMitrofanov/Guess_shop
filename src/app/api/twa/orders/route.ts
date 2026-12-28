import type { Prisma } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { after, NextRequest, NextResponse } from "next/server";
import { asOrderAdmin, requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { BUYOUT_EVENT_TYPES, buyoutFactsFromEvents, type BuyoutEventRow } from "@/lib/buyout-summary";
import { loadSnapshotFocusMany, type SnapshotListOrder } from "../../../../../bots/shared/buyer-snapshot";
import { TAB_SQL, buildTabWhere, isGamepassExportTab, loadGamepassExport, orderByForTab, type FilterTab } from "@/lib/order-queue";
import { buildNarrowWhere, isNarrowed, loadOrderSlices, parseNarrow, type OrderSlicesPayload } from "@/lib/order-slices";
import { gateCodesForWbOrderNumber } from "@/lib/wb-order-number-search";
import { JOURNEY_EVENT_TYPES, trimJourneyPayload } from "@/lib/buyer-journey";
import { countHoldKinds } from "@/lib/hold-kinds";
import { riskInfoForCodes, type OrderRisk } from "@/lib/order-risk";
import { loadOrderContacts, type OrderContactSummary } from "@/lib/order-contact";
import { vkCall } from "../../../../../bots/shared/vk-api";
import type { CommandResult } from "../../../../../bots/shared/commands/command";
import { fail, type OrderAction } from "./_actions/call";
import { BUYER_READS, BUYER_WRITES } from "./_actions/buyer";
import { ORDER_COMMANDS } from "./_actions/commands";
import { HOLD_ACTIONS } from "./_actions/hold";
import { KEY_WRITES } from "./_actions/key";
import { MANUAL_READS, MANUAL_WRITES } from "./_actions/manual";
import { PASS_READS } from "./_actions/passes";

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
    const { response } = await vkCall<Array<{ id?: number; first_name?: string; last_name?: string; screen_name?: string }>>(
      "users.get", { user_ids: vkIds.join(","), fields: "first_name,last_name,screen_name" }, { retry: true });
    const map = new Map<string, { name: string; username?: string }>();
    for (const u of response ?? []) {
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

/** Действия, которым команда ядра не нужна: создать заказ, ключ, заморозка, сообщение клиенту. */
const WRITES: Record<string, OrderAction> = { ...MANUAL_WRITES, ...KEY_WRITES, ...HOLD_ACTIONS, ...BUYER_WRITES };
/** Ничего не меняют: ни кэш, ни счётчики после них не сбрасываем. */
const READS: Record<string, OrderAction> = { ...MANUAL_READS, ...PASS_READS, ...BUYER_READS };

const pick = <T,>(table: Record<string, T>, action: string): T | null => (Object.hasOwn(table, action) ? table[action] : null);

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return fail(401, "Unauthorized");
  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const action = typeof body?.action === "string" ? body.action : "";
  if (!body || !action) return fail(400, "action required");
  const orderId = typeof body.orderId === "string" ? body.orderId : "";

  const read = pick(READS, action);
  if (read) return read({ req, actor, body, orderId });

  const command = pick(ORDER_COMMANDS, action);
  const write = pick(WRITES, action);
  if (!command && !write) return fail(400, "Invalid action");
  if (command && !orderId) return fail(400, "orderId required");

  // Кэш разделов сбрасываем после ответа: действие этого не ждёт, а следующий экран старых цифр не покажет.
  after(() => {
    revalidateTag("admin-operational", "max");
    revalidateTag("admin-finance", "max");
    revalidateTag("admin-audience", "max");
  });
  const response = write
    ? await write({ req, actor, body, orderId })
    : answerOf(await command!({ orderId, by: asOrderAdmin(actor), body }));
  cachedCounts = null;
  return response;
}

const answerOf = (result: CommandResult): NextResponse => result.ok
  ? NextResponse.json(result)
  : fail(result.status, result.error, result.existing ? { existing: result.existing } : {});
