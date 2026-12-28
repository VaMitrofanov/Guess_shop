/* Форма «➕ Создать заказ»: проверка полей по мере ввода, само создание и поиск клиента. */

import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { isUnpaidDirect } from "@/lib/buyout-queue";
import { parseGamepassRef, parseGamepassRefs } from "@/lib/gamepass-id";
import { needsSplit, needsSplitMessage } from "@/lib/gamepass-plan";
import { heldRefusal } from "@/lib/order-hold";
import { prisma } from "@/lib/prisma";
import { PRICE_TOL, expectedGamepassPrice } from "@/lib/purchase-guard";
import { directPrice } from "@/lib/retail-pricing";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { generateDirectCode } from "../../../../../../bots/shared/order-direct";
import { notifyRebind } from "@/lib/twa-notify";
import { isRevokedCode } from "@/lib/wb-code-revocation";
import { LIVE_PASS_STATUSES, liveOrdersOnPasses, passRows, passUrl } from "../../../../../../bots/shared/flows/order-passes";
import { MAX_SPLIT_PARTS, singlePassRefusal } from "../../../../../../bots/shared/order-split";
import { EDITABLE_STATUSES, UNPAID_ORDER_STATUSES, inGroup } from "../../../../../../bots/shared/order-status";
import { exactName } from "../../../../../../bots/shared/search-keys";
import { resolveWbOrderSource } from "../../../../../../bots/shared/wb-order-source";
import { fail, nickOf, textOf, type OrderAction } from "./call";
import { getGpInfoCached, readManualPasses } from "./pass-info";

const CODE_RE = /^[A-Z0-9]{7}$/;
const LIVE = [...LIVE_PASS_STATUSES, ...UNPAID_ORDER_STATUSES];

const PERSON = { id: true, tgId: true, vkId: true, username: true, name: true, robloxUsername: true } as const;

/** Живой заказ, которому уже принадлежит введённое: форма предложит открыть его, а не создавать второй. */
const MATCH = {
  id: true, wbCode: true, status: true, amount: true, robloxUsername: true, gamepassUrl: true, isDirectOrder: true, paidAt: true,
  heldAt: true, heldReason: true, createdAt: true, pendingAt: true,
  user: { select: { tgId: true, vkId: true, username: true, name: true } },
} satisfies Prisma.WbOrderSelect;

const toMatch = (row: Prisma.WbOrderGetPayload<{ select: typeof MATCH }>) => ({
  orderId: row.id, wbCode: row.wbCode, status: row.status, amount: row.amount,
  robloxUsername: row.robloxUsername, gamepassUrl: row.gamepassUrl, isDirectOrder: row.isDirectOrder,
  // Неоплаченный прямой правится, но в очередь выкупа не идёт: форма скажет об этом до нажатия.
  unpaidDirect: isUnpaidDirect(row),
  heldAt: row.heldAt?.toISOString() ?? null, heldReason: row.heldReason,
  editable: inGroup(row.status, EDITABLE_STATUSES),
  client: row.user.username ? `@${row.user.username}`
    : row.user.name ?? (row.user.tgId ? `TG ${row.user.tgId}` : row.user.vkId ? `VK ${row.user.vkId}` : null),
  createdAt: row.createdAt.toISOString(), pendingAt: row.pendingAt?.toISOString() ?? null,
});

/** Геймпассы из поля формы: один номер, ссылка или набор. */
function passesFrom(raw: unknown): { text: string; ids: string[]; first: string | null } {
  const text = textOf(raw);
  const ids = parseGamepassRefs(text);
  return { text, ids, first: parseGamepassRef(text) ?? ids[0] ?? null };
}

async function checkCode(code: string) {
  if (!CODE_RE.test(code)) return { ok: false, error: "Код — 7 символов A-Z/0-9" };
  const row = await prisma.wbCode.findUnique({
    where: { code },
    select: { denomination: true, isTest: true, user: { select: { id: true, tgId: true, vkId: true, name: true, username: true } } },
  });
  if (!row) return { ok: false, error: "Код не найден" };
  if (row.isTest) return { ok: false, error: "Тестовый код" };
  const [order, hold] = await Promise.all([
    prisma.wbOrder.findFirst({ where: { wbCode: code }, select: MATCH }),
    prisma.orderHold.findUnique({ where: { wbCode: code }, select: { reason: true, releasedAt: true } }),
  ]);
  if (order) return { ok: false, error: `По коду уже есть заказ (${order.status})`, existing: toMatch(order) };
  if (hold && !hold.releasedAt) return { ok: false, error: `❄️ Код заморожен: ${hold.reason}`, frozen: true };
  return {
    ok: true, denomination: row.denomination, claimedBy: row.user,
    // Код гейта DBS: клиента форма требует выбрать явно (13.12.2026).
    dbs: (await resolveWbOrderSource(prisma, code)) === "WB_DBS",
  };
}

async function checkPasses(raw: unknown, order: { amount: number; direct: boolean; nick: string }) {
  const { text, ids, first } = passesFrom(raw);
  if (!text) return undefined;
  if (ids.length > MAX_SPLIT_PARTS) return { error: `Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ` };
  if (ids.length > 1) {
    const set = order.amount > 0 || order.direct ? await readManualPasses(ids, order) : null;
    return { gamepassId: ids[0], set: set?.ok ? set.parts.map((part) => part.amount) : [], refusal: set && !set.ok ? set.error : null };
  }
  if (!first) return { error: "Нужна ссылка roblox.com/game-pass/<id> или ID" };

  // Больше 1500 на руки один пасс не закроет: форма скажет это до нажатия.
  const refusal = order.amount <= 0 ? null
    : order.direct && needsSplit(order.amount) ? `${needsSplitMessage(order.amount)} Отметьте в списке все пассы набора.`
      : singlePassRefusal(order.amount);
  const expected = order.amount > 0 && !refusal ? expectedGamepassPrice(order.amount) : null;
  const [info, existing, found] = await Promise.all([
    getGpInfoCached(first, { fresh: true }),
    prisma.wbOrder.findFirst({
      where: { isTest: false, status: { in: [...LIVE_PASS_STATUSES] }, gamepassId: first },
      orderBy: { createdAt: "desc" }, select: MATCH,
    }),
    // Продавец и ник: числится ли пасс среди продаваемых пассов этого ника.
    order.nick ? searchForSalePassesByNick(order.nick).catch(() => null) : null,
  ]);
  return {
    gamepassId: first, expected, refusal,
    livePrice: info?.price ?? null, isForSale: info?.isForSale ?? null,
    /** `mirror` — цена из зеркала, первоисточник не ответил. */
    priceSource: info?.source ?? null,
    priceMismatch: expected != null && info?.price != null && Math.abs(info.price - expected) > PRICE_TOL,
    sellerMatch: found?.status === "ok" ? found.passes.some((pass) => String(pass.gamepassId) === first) : null,
    existing: existing && toMatch(existing),
  };
}

/** Номер заказа WB — ещё один способ назвать тот же заказ: связь идёт через код гейта. */
async function checkWbOrder(wbOrderId: string) {
  const mp = await prisma.wbMarketplaceOrder.findUnique({
    where: { wbOrderId },
    select: {
      wbOrderId: true, buyerName: true, denominationSnapshot: true, finalPriceKopecks: true, priceKopecks: true,
      supplierStatus: true, cancelledAt: true, wbCode: { select: { code: true } },
    },
  });
  if (!mp) return { error: `Заказ WB #${wbOrderId} не найден` };
  const gateCode = mp.wbCode?.code ?? null;
  const onCode = gateCode ? await prisma.wbOrder.findUnique({ where: { wbCode: gateCode }, select: MATCH }) : null;
  return {
    wbOrderId: mp.wbOrderId, buyerName: mp.buyerName, denomination: mp.denominationSnapshot,
    priceKopecks: mp.finalPriceKopecks ?? mp.priceKopecks, supplierStatus: mp.supplierStatus,
    gateCode, cancelled: Boolean(mp.cancelledAt), error: wbOrderRefusal(mp) ?? undefined,
    existing: onCode && toMatch(onCode),
  };
}

/** Заказ на выкуп вешается на код гейта: отменённому, без кода и без номинала открывать нечего. */
const wbOrderRefusal = (mp: { cancelledAt: Date | null; wbCode: { code: string } | null; denominationSnapshot: number | null }): string | null =>
  mp.cancelledAt ? "Заказ отменён на WB — выкуп по нему открывать нельзя"
    : !mp.wbCode?.code ? "Код гейта ещё не выпущен — сначала выдайте его покупателю"
      : !mp.denominationSnapshot ? "У товара нет номинала в каталоге — сумма заказа неизвестна"
        : null;

/** Живая проверка полей. Ничего не создаёт, цена и продавец — предупреждения, а не запрет. */
const validate: OrderAction = async ({ body }) => {
  const code = textOf(body.wbCode).toUpperCase();
  const nick = nickOf(body.robloxUsername);
  const wbOrderId = textOf(body.wbOrderId).replace(/\D/g, "");
  const checkedCode = code ? await checkCode(code) : undefined;
  const denomination = checkedCode && "denomination" in checkedCode ? checkedCode.denomination ?? 0 : 0;
  const [gamepass, wbOrder, sameNick] = await Promise.all([
    checkPasses(body.gamepassUrl, { amount: Number(body.amount) || denomination, direct: body.direct === true, nick }),
    wbOrderId.length >= 5 ? checkWbOrder(wbOrderId) : undefined,
    // Ник — не ключ: у одного ника легко несколько заказов, выбирает человек.
    nick.length >= 3 ? prisma.wbOrder.findMany({
      where: { isTest: false, robloxUsernameLower: exactName(nick), status: { in: LIVE } },
      orderBy: { createdAt: "desc" }, take: 5, select: MATCH,
    }) : [],
  ]);
  return NextResponse.json({
    ...(checkedCode ? { code: checkedCode } : {}), ...(gamepass ? { gamepass } : {}), ...(wbOrder ? { wbOrder } : {}),
    ...(sameNick.length ? { nick: { matches: sameNick.map(toMatch) } } : {}),
  });
};

/** Код карты, на который вешаем заказ. Строка — отказ. */
async function freeCode(code: string) {
  if (!CODE_RE.test(code)) return { status: 400, error: "Код — 7 символов A-Z/0-9" };
  const row = await prisma.wbCode.findUnique({ where: { code }, select: { id: true, code: true, denomination: true, isTest: true, usedAt: true, status: true } });
  if (!row) return { status: 400, error: `Код ${code} не найден` };
  if (row.isTest) return { status: 400, error: `Код ${code} — тестовый` };
  // Аннулированный код остановила бы и заморозка, но причину называем настоящую.
  if (isRevokedCode(row)) return { status: 409, error: `Код ${code} аннулирован: заказ на WB отменён и деньги вернулись покупателю` };
  const [order, hold] = await Promise.all([
    prisma.wbOrder.findFirst({ where: { wbCode: code }, select: { status: true } }),
    prisma.orderHold.findUnique({ where: { wbCode: code }, select: { reason: true, releasedAt: true } }),
  ]);
  if (order) return { status: 409, error: `По коду ${code} уже есть заказ (${order.status})` };
  // Заморозка стоит на коде раньше, чем появился заказ (84CR7UZ): молча создать и заморозить — не то же, что не создать.
  if (hold && !hold.releasedAt) return { status: 409, error: heldRefusal(hold.reason) };
  return { row };
}

/** Создать заказ целиком: код выдан, а заказа нет (2ZELJMZ), или прямой заказ, согласованный в чате. */
const create: OrderAction = async ({ body, actor }) => {
  const isDirect = body.direct === true;
  const rawCode = textOf(body.wbCode).toUpperCase() || null;
  const nick = nickOf(body.robloxUsername) || null;
  const noteText = textOf(body.note);
  const clientUserId = textOf(body.clientUserId);
  const wbOrderId = textOf(body.wbOrderId).replace(/\D/g, "");

  if (isDirect && rawCode) return fail(400, "Для прямого заказа WB-код не нужен");
  if (isDirect && !clientUserId) return fail(400, "Выберите клиента, с которым общались");
  if (isDirect && !nick) return fail(400, "Укажите ник Roblox и найдите его геймпасс");
  if (isDirect && wbOrderId) return fail(400, "Прямой заказ не связан с заказом WB");

  const marketplace = wbOrderId ? await prisma.wbMarketplaceOrder.findUnique({
    where: { wbOrderId },
    select: { id: true, denominationSnapshot: true, cancelledAt: true, finalPriceKopecks: true, priceKopecks: true, wbCode: { select: { code: true } } },
  }) : null;
  if (wbOrderId && !marketplace) return fail(400, `Заказ WB #${wbOrderId} не найден`);
  const refusal = marketplace && wbOrderRefusal(marketplace);
  if (refusal) return fail(409, refusal);
  const gateCode = marketplace?.wbCode?.code ?? null;
  if (rawCode && gateCode && rawCode !== gateCode) return fail(400, `Заказ WB #${wbOrderId} выдан по коду ${gateCode}, а в поле кода другой`);

  const wantedCode = rawCode ?? gateCode;
  const checked = wantedCode ? await freeCode(wantedCode) : null;
  if (checked?.error) return fail(checked.status, checked.error);
  const codeRow = checked?.row ?? null;

  // Номинал: из карточки доставки, из кода или руками.
  let amount = marketplace?.denominationSnapshot ?? codeRow?.denomination ?? Number(body.amount);
  if (!isDirect && !(Number.isFinite(amount) && amount >= 1)) return fail(400, "Укажите код ВБ или номинал в R$");

  const client = clientUserId ? await prisma.user.findUnique({ where: { id: clientUserId }, select: { id: true, tgId: true, vkId: true } }) : null;
  if (clientUserId && !client) return fail(400, "Клиент не найден");

  const { text: passText, ids, first: gpId } = passesFrom(body.gamepassUrl);
  if (passText && !gpId) return fail(400, "Геймпасс: нужна ссылка roblox.com/game-pass/<id> или ID");
  if (ids.length > MAX_SPLIT_PARTS) return fail(400, `Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ`);
  const passIds = gpId ? (ids.length > 1 ? ids : [gpId]) : [];
  let parts: { gamepassId: string; amount: number }[] = [];
  if (isDirect || passIds.length > 1) {
    if (!passIds.length) return fail(400, "Выберите геймпасс из результатов поиска");
    // Сумма прямого заказа — 70 % цены его пассов: так он проходит обычную сверку цены перед выкупом.
    const read = await readManualPasses(passIds, { amount, direct: isDirect });
    if (!read.ok) return fail(400, read.error);
    if (body.confirmedPassPrice != null && read.priceTotal !== body.confirmedPassPrice) return fail(409, "Цена изменилась. Найдите пасс заново.");
    amount = read.amount;
    if (read.parts.length > 1) parts = read.parts;
  }
  if (!Number.isFinite(amount) || amount < 1) return fail(400, "Не удалось определить сумму заказа");
  const bigPass = gpId && !parts.length ? singlePassRefusal(amount) : null;
  if (bigPass) return fail(400, `${bigPass} Заказ создайте без пасса.`);
  if (passIds.length && body.force !== true) {
    const [existing] = (await liveOrdersOnPasses(prisma, passIds)).values();
    if (existing) return fail(409, `На этот геймпасс уже есть активный заказ ${existing.wbCode}`, { existing });
  }

  const now = new Date();
  const code = isDirect ? generateDirectCode()
    : codeRow?.code ?? `MN-${now.getTime().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  // Код гейта DBS выглядит как обычный: источник узнаём по заказу маркетплейса за ним, а не ставим «MANUAL».
  const orderSource = isDirect ? "DIRECT" : await resolveWbOrderSource(prisma, code);
  // Без клиента заказ DBS лёг бы на служебную учётку, и бот у покупателя его «не видел» (владелец, 13.12.2026).
  if (orderSource === "WB_DBS" && !client && body.noClient !== true)
    return fail(400, "Выберите клиента — иначе заказ ляжет на служебную учётку. Нет ни TG, ни ВК — отметьте «Только чат WB».", { needClient: true });

  const mark = `[MANUAL${isDirect ? " DIRECT" : ""} ${now.toISOString().slice(0, 10)} от ${actor.displayName}]`;
  const gamepassUrl = gpId ? passUrl(gpId) : null;
  const order = await prisma.$transaction(async (tx) => {
    const created = await tx.wbOrder.create({
      data: {
        amount, gamepassUrl, robloxUsername: nick, wbCode: code, isDirectOrder: isDirect, orderSource,
        status: gamepassUrl ? "PENDING" : "AWAITING_GAMEPASS", pendingAt: gamepassUrl ? now : null,
        platform: client?.vkId && !client.tgId ? "VK" : "TG",
        adminNote: noteText ? `${mark} ${noteText}` : mark,
        // Сколько покупатель заплатил на WB: без этого прибыль по заказу не посчитать.
        ...(marketplace ? { saleAmountKopecks: marketplace.finalPriceKopecks ?? marketplace.priceKopecks ?? undefined } : {}),
        // Прямой заказ руками менеджер уже подтвердил: он сразу в очереди выкупа.
        ...(isDirect ? { paidAt: now, paymentDetails: "Ручной прямой заказ: подтверждён менеджером", saleAmountKopecks: directPrice(amount) * 100 } : {}),
        user: client
          ? { connect: { id: client.id } }
          : { connectOrCreate: { where: { tgId: "admin" }, create: { tgId: "admin", name: "Admin (Manual)" } } },
      },
    });
    if (parts.length) await tx.wbOrderGamepass.createMany({ data: passRows(created.id, parts) });
    // Код закрывается для повторного ввода и переходит к выбранному клиенту, как при активации в боте.
    if (codeRow) await tx.wbCode.update({
      where: { id: codeRow.id },
      data: {
        isUsed: true, status: "CLAIMED", usedAt: codeRow.usedAt ?? now,
        ...(client ? { userId: client.id } : {}), ...(nick ? { robloxNick: nick } : {}),
      },
    });
    // След в карточке доставки: то же событие, что «создать заказ на выкуп» из консоли.
    if (marketplace) await tx.wbMarketplaceEvent.create({
      data: {
        marketplaceOrderId: marketplace.id, type: "INTERNAL_ORDER_CREATED", actor: actor.displayName,
        idempotencyKey: `internal-order:${marketplace.id}:${created.id}`,
        payload: { activationCode: code, gamepassId: gpId, robloxUsername: nick, denomination: amount, via: "order-sheet" },
      },
    });
    return created;
  });

  const notified = body.notify === true && client ? await notifyRebind(client, amount, code, Boolean(gamepassUrl)).catch(() => null) : null;
  return NextResponse.json({ ok: true, order, notified });
};

/** Поиск пассов по нику для прямого заказа. */
const passesByNick: OrderAction = async ({ body }) => {
  const nick = nickOf(body.nick);
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(nick)) return fail(400, "Проверьте ник Roblox");
  const found = await searchForSalePassesByNick(nick).catch(() => null);
  return found?.status === "ok"
    ? NextResponse.json({ passes: found.passes, nick: found.resolvedName })
    : fail(422, "Не удалось найти пассы по нику");
};

/** Завести клиента по Telegram или VK ID: он написал в чат WB, а в нашей базе его ещё нет. */
const createClient: OrderAction = async ({ body }) => {
  const tgId = textOf(body.tgId).replace(/\D/g, "") || null;
  const vkId = textOf(body.vkId).replace(/\D/g, "") || null;
  if (!tgId && !vkId) return fail(400, "Нужен Telegram ID или VK ID — по нику клиента не создать");
  if (tgId && tgId.length < 5) return fail(400, "Telegram ID — минимум 5 цифр");
  if (vkId && vkId.length < 3) return fail(400, "VK ID — минимум 3 цифры");

  const found = await prisma.user.findFirst({ where: { OR: [...(tgId ? [{ tgId }] : []), ...(vkId ? [{ vkId }] : [])] }, select: PERSON });
  if (found) return NextResponse.json({ ok: true, user: found, existed: true });
  const user = await prisma.user.create({
    data: { tgId, vkId, username: nickOf(body.username) || null, name: textOf(body.name) || `Клиент ${tgId ?? vkId}` }, select: PERSON,
  });
  return NextResponse.json({ ok: true, user, existed: false });
};

/** Кто, скорее всего, клиент: этот ник в профиле или в прошлых заказах. Служебную учётку не предлагаем. */
const suggestClients: OrderAction = async ({ body }) => {
  const nick = nickOf(body.nick);
  if (nick.length < 3) return NextResponse.json({ users: [] });
  const [byProfile, byOrders] = await Promise.all([
    prisma.user.findMany({ where: { robloxUsernameLower: exactName(nick), NOT: { tgId: "admin" } }, select: PERSON, take: 5, orderBy: { createdAt: "desc" } }),
    prisma.wbOrder.findMany({
      where: { robloxUsernameLower: exactName(nick), isTest: false, user: { NOT: { tgId: "admin" } } },
      select: { createdAt: true, wbCode: true, user: { select: PERSON } }, orderBy: { createdAt: "desc" }, take: 10,
    }),
  ]);
  const day = (at: Date) => at.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Europe/Moscow" });
  const users = new Map(byProfile.map((user) => [user.id, { ...user, reason: "этот ник в профиле" }]));
  for (const { user, createdAt, wbCode } of byOrders)
    if (!users.has(user.id)) users.set(user.id, { ...user, reason: `заказ на этот ник ${day(createdAt)} (${wbCode})` });
  return NextResponse.json({ users: [...users.values()].slice(0, 5) });
};

const searchUsers: OrderAction = async ({ body }) => {
  const query = nickOf(body.query);
  if (query.length < 2) return fail(400, "Минимум 2 символа");
  const digits = query.replace(/^id/i, "");
  const contains = { contains: query, mode: "insensitive" } as const;
  const users = await prisma.user.findMany({
    where: { OR: [
      { username: contains }, { name: contains }, { robloxUsername: contains },
      ...(/^\d{4,}$/.test(digits) ? [{ tgId: digits }, { vkId: digits }] : []),
    ] },
    select: PERSON, take: 10, orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({ users });
};

export const MANUAL_READS: Record<string, OrderAction> = {
  "manual-validate": validate, "manual-passes": passesByNick, "client-suggestions": suggestClients, "search-users": searchUsers,
};
export const MANUAL_WRITES: Record<string, OrderAction> = { "create-manual": create, "create-client": createClient };
