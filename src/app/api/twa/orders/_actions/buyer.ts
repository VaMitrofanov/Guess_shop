/* Покупатель заказа: что ему написать, кто ещё получает уведомления, что он присылал и заказывал. */

import { NextResponse } from "next/server";
import { JOURNEY_EVENT_TYPES, trimJourneyPayload } from "@/lib/buyer-journey";
import { countQualifiedInvites } from "@/lib/codes/referral";
import { closingPasses, passPriceLabel, passesText } from "@/lib/gamepass-plan";
import { BUYER_STEP_STATUSES } from "@/lib/gamepass-tools";
import { prisma } from "@/lib/prisma";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { notifyBuyerStep, notifyGpWatchPing } from "@/lib/twa-notify";
import { BUYER_STEP_EVENT, buyerStepEventText, isBuyerStepKind } from "../../../../../../bots/shared/buyer-step";
import { unpaidDirectRefusal, type CommandOrder } from "../../../../../../bots/shared/commands/command";
import { gpWatchKey } from "../../../../../../bots/shared/gp-watch-ping";
import { PLACE_HELP_EVENT } from "../../../../../../bots/shared/no-place";
import { addOrderContact, listOrderContacts, removeOrderContact } from "../../../../../../bots/shared/order-contacts";
import { exactName } from "../../../../../../bots/shared/search-keys";
import { fail, textOf, withOrder, type OrderAction } from "./call";

/** Почему покупателю сейчас нечего слать. `null` — можно. */
const stepRefusal = (order: CommandOrder): string | null =>
  order.heldAt ? "❄️ Заказ заморожен — сначала разморозьте"
    : unpaidDirectRefusal(order)?.error
      ?? (!BUYER_STEP_STATUSES.includes(order.status) ? `Заказ в статусе «${order.status}» — у покупателя ничего не просим`
        : !order.user.tgId && !order.user.vkId ? "У покупателя нет ни Telegram, ни VK — написать некуда"
          : null);

/**
 * 📨 Прислать покупателю нужный шаг (20.10.2026): поддержка объясняет словами, а кнопку в
 * боте человек не находит. Бот пришлёт новое сообщение ровно с нужными кнопками.
 */
const sendStep = withOrder(async ({ body, order, actor }) => {
  const { kind } = body;
  if (!isBuyerStepKind(kind)) return fail(400, "Неизвестный шаг");
  const refusal = stepRefusal(order);
  if (refusal) return fail(400, refusal);
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 1000) : "";
  if (kind === "custom" && !text) return fail(400, "Впишите текст сообщения");

  // Двойное нажатие не должно дать два одинаковых сообщения подряд.
  const idempotencyKey = `step:${order.id}:${kind}:${Math.floor(Date.now() / 60_000)}`;
  if (await prisma.orderEvent.findUnique({ where: { idempotencyKey }, select: { id: true } })) return fail(409, "Этот шаг уже отправлен минуту назад");
  const channel = await notifyBuyerStep(order.user, order, kind, text).catch(() => null);
  await prisma.orderEvent.create({
    data: {
      orderId: order.id, type: BUYER_STEP_EVENT.SENT, idempotencyKey,
      payload: { kind, channel, by: actor.displayName, ...(kind === "custom" ? { text: text.slice(0, 300) } : {}), at: new Date().toISOString() },
    },
  }).catch((error: unknown) => console.warn("[send-step] событие не записано:", error instanceof Error ? error.message : error));
  return channel
    ? NextResponse.json({ ok: true, channel })
    : fail(502, "Не доставлено: покупатель закрыл бота или не писал сообществу", { ok: false, channel: null });
});

/** Что уже просили и где бот не понял ответ. Предпросмотр экран строит сам, теми же словами, что уйдут покупателю. */
const stepTrail = withOrder(async ({ order }) => {
  const events = await prisma.orderEvent.findMany({
    where: { orderId: order.id, type: { in: [BUYER_STEP_EVENT.SENT, BUYER_STEP_EVENT.DEAD_END, PLACE_HELP_EVENT] } },
    orderBy: { createdAt: "desc" }, take: 8, select: { type: true, payload: true, createdAt: true },
  });
  return NextResponse.json({
    ok: true, blocked: stepRefusal(order), channel: order.user.tgId ? "tg" : order.user.vkId ? "vk" : null,
    trail: events.map((event) => ({ at: event.createdAt, type: event.type, text: buyerStepEventText(event.type, event.payload) ?? event.type })),
    stepOrder: {
      wbCode: order.wbCode, amount: order.amount, isDirectOrder: order.isDirectOrder,
      robloxUsername: order.robloxUsername, probableNick: order.probableNick,
    },
  });
});

/** 👁 «Найти ГП и оповестить»: ищем пасс по вероятному нику и спрашиваем покупателя, его ли он. */
const askAboutPass = withOrder(async ({ order }) => {
  if (order.status !== "AWAITING_GAMEPASS") return fail(400, `Заказ уже в статусе ${order.status}`);
  const nick = order.probableNick ?? order.robloxUsername;
  if (!nick) return fail(400, "У заказа нет вероятного ника");
  const search = await searchForSalePassesByNick(nick);
  if (search.status === "user_not_found") return fail(404, `Ник «${nick}» не найден на Roblox`);
  if (search.status === "error") return fail(502, "Roblox не ответил — попробуйте ещё раз");

  const passes = closingPasses(order.amount, search.passes.map((pass) => ({ ...pass, gamepassId: String(pass.gamepassId), isForSale: true })));
  if (!passes) return fail(404, `У «${nick}» нет нужного: ${passPriceLabel(order.amount)} (в продаже: ${search.passes.length})`, { found: false, passes: search.passes.length });
  const notified = await notifyGpWatchPing(order.user, order.id, nick, passes).catch(() => null);
  const passKey = gpWatchKey(passes);
  if (notified) await prisma.wbOrder.update({ where: { id: order.id }, data: { gpWatchNotifiedPassId: passKey, gpWatchLastCheckAt: new Date() } });
  return NextResponse.json({ ok: true, found: true, passKey, what: passesText(passes.map((pass) => pass.price)), notified });
});

const CONTACT_REFUSAL = {
  own: "Это владелец заказа", held: "Заказ заморожен", revoked: "По коду возврат WB", limit: "У заказа уже 5 аккаунтов", no_order: "Заказ не найден",
} as const;

/** 🔗 Кто ещё, кроме владельца, получает уведомления (17.11.2026): по @нику, tg:ID или vk:ID. */
const addContact = withOrder(async ({ body, order }) => {
  const who = textOf(body.who);
  const tgId = who.match(/^(?:tg[:\s]*)?(\d{5,15})$/i)?.[1];
  const vkId = who.match(/^(?:vk[:\s]*|id)(\d{1,15})$/i)?.[1];
  const handle = who.replace(/^@/, "");
  const select = { id: true, tgId: true, vkId: true, name: true, username: true } as const;
  if (!vkId && !tgId && !/^[A-Za-z0-9_]{4,32}$/.test(handle)) return fail(400, "Укажите @ник Telegram, tg:ID или vk:ID");
  const target = vkId ? await prisma.user.upsert({ where: { vkId }, create: { vkId }, update: {}, select })
    : tgId ? await prisma.user.upsert({ where: { tgId }, create: { tgId }, update: {}, select })
      : await prisma.user.findFirst({ where: { usernameLower: exactName(handle) }, select });
  if (!target) return fail(404, `@${handle} нет в базе — он ещё не писал боту. Введите tg:ID или vk:ID`);
  const added = await addOrderContact(prisma, {
    orderId: order.id, userId: target.id, via: "admin", evidence: null, platform: target.tgId ? "TG" : "VK",
    label: target.username ? `@${target.username}` : target.name ?? (target.tgId ? `tg:${target.tgId}` : `vk:${target.vkId}`),
  });
  return added.ok ? NextResponse.json({ ok: true, contacts: await listOrderContacts(prisma, order.id) }) : fail(400, CONTACT_REFUSAL[added.reason]);
});

const removeContact = withOrder(async ({ body, order, actor }) => {
  const contactId = typeof body.contactId === "string" ? body.contactId : "";
  const removed = await removeOrderContact(prisma, { contactId, pressedByUserId: null, by: `admin:${actor.displayName}` });
  return removed.ok
    ? NextResponse.json({ ok: true, contacts: await listOrderContacts(prisma, order.id) })
    : fail(400, removed.reason === "already" ? "Уже убран" : "Контакт не найден");
});

/** «История»: впервые ли он у нас, сколько взял, были ли отмены. Грузится по запросу, тестовые не считаем. */
const userHistory = withOrder(async ({ order }) => {
  const { userId } = order;
  const [user, orders, totals, invited, qualified, contacts] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, tgId: true, vkId: true, name: true, username: true, robloxUsername: true, robloxDisplayName: true,
        balance: true, bonusExpiresAt: true, rubleDiscount: true, reviewBonusGrantedAt: true, createdAt: true,
        referredBy: { select: { name: true, username: true } },
      },
    }),
    prisma.wbOrder.findMany({
      where: { userId, isTest: false }, orderBy: { createdAt: "desc" }, take: 30,
      select: {
        id: true, wbCode: true, amount: true, status: true, orderSource: true, isDirectOrder: true, createdAt: true, completedAt: true,
        robloxUsername: true, gamepassId: true, heldAt: true, rejectionReason: true,
      },
    }),
    prisma.wbOrder.groupBy({ by: ["status"], where: { userId, isTest: false }, _count: { _all: true }, _sum: { amount: true } }),
    prisma.user.count({ where: { referredById: userId } }).catch(() => 0),
    countQualifiedInvites(userId).catch(() => 0),
    listOrderContacts(prisma, order.id),
  ]);
  const count = (status: string) => totals.find((row) => row.status === status)?._count._all ?? 0;
  const all = totals.reduce((sum, row) => sum + row._count._all, 0);
  return NextResponse.json({
    ok: true, user, orders, contacts,
    stats: {
      orders: all, completed: count("COMPLETED"), rejected: count("REJECTED"), open: all - count("COMPLETED") - count("REJECTED"),
      completedRobux: totals.find((row) => row.status === "COMPLETED")?._sum.amount ?? 0,
    },
    referrals: {
      invited, qualified,
      referredBy: user?.referredBy ? (user.referredBy.username ? `@${user.referredBy.username}` : user.referredBy.name ?? "по ссылке") : null,
    },
  });
});

/** Лента заказа: события системы и строки заметки вместе — «почему заказ в таком виде». */
const orderEvents = withOrder(async ({ order }) => NextResponse.json({
  ok: true,
  events: await prisma.orderEvent.findMany({
    where: { orderId: order.id }, orderBy: { createdAt: "desc" }, take: 40, select: { id: true, type: true, payload: true, createdAt: true },
  }),
  noteLines: (order.adminNote ?? "").split("\n").map((line) => line.trim()).filter(Boolean),
  createdAt: order.createdAt, pendingAt: order.pendingAt, completedAt: order.completedAt,
  heldAt: order.heldAt, heldReason: order.heldReason, heldBy: order.heldBy,
}));

/** Что покупатель вводил и присылал — для спора «я такой ник не указывал». */
const orderAudit = withOrder(async ({ order }) => NextResponse.json({
  ok: true, wbCode: order.wbCode, createdAt: order.createdAt,
  // Подтверждённый ник и выкупленный пасс пишет Roblox, а не покупатель: вторая половина доказательства.
  confirmedNick: order.robloxUsername, gamepassId: order.gamepassId,
  events: await prisma.orderEvent.findMany({
    where: {
      orderId: order.id,
      type: { in: ["AUDIT_NICK_ENTERED", "AUDIT_GAMEPASS_SUBMITTED", "AUDIT_GAMEPASS_AUTOCREATED", BUYER_STEP_EVENT.SENT, BUYER_STEP_EVENT.DEAD_END, PLACE_HELP_EVENT] },
    },
    orderBy: { createdAt: "asc" }, select: { id: true, type: true, payload: true, createdAt: true },
  }),
}));

/** 🧭 «Вся история» пути покупателя: лента отдаёт 12 последних событий, здесь все. */
const buyerJourney = withOrder(async ({ order }) => {
  const events = await prisma.orderEvent.findMany({
    where: { orderId: order.id, type: { in: [...JOURNEY_EVENT_TYPES] } },
    orderBy: { createdAt: "asc" }, take: 300, select: { type: true, payload: true, createdAt: true },
  });
  return NextResponse.json({ ok: true, events: events.map((event) => ({ ...event, payload: trimJourneyPayload(event.payload) })) });
});

export const BUYER_READS: Record<string, OrderAction> = {
  "buyer-step-trail": stepTrail, "user-history": userHistory, "order-events": orderEvents, "order-audit": orderAudit, "buyer-journey": buyerJourney,
};
export const BUYER_WRITES: Record<string, OrderAction> = {
  "send-step": sendStep, "gpwatch-notify": askAboutPass, "add-contact": addContact, "remove-contact": removeContact,
};
