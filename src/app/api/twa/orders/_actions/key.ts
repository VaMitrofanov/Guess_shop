/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ покупателя вставляет админ. Владелец, 18.10.2026: «очень часто они кидают
   ключ нам, а не боту, проще самим его вставить в заказ и сделать все за них».

   Пассы создаёт то же ядро, что у сайта (`createPassesWithKey`). Порядок после создания
   задал владелец (О1): сначала карточка нам, что пассы на месте, и только потом заказ
   встаёт в очередь и уходит сообщение покупателю. Ключ не возвращается и не логируется.
   ───────────────────────────────────────────────────────────────────────── */

import { NextResponse } from "next/server";
import { gamepassAutocreateEnabled } from "@/lib/gamepass-autocreate-flag";
import { notifyAdminsKeyCreated, passNeedsHands } from "@/lib/gamepass-key-admin-notify";
import { createPassesWithKey } from "@/lib/gamepass-key-create";
import { createTargetsFor } from "@/lib/gamepass-plan";
import { PROBLEM_HOLD_ACTOR, assertOrderBuyable } from "@/lib/order-hold";
import { prisma } from "@/lib/prisma";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getRobloxUserById } from "@/lib/roblox";
import { rememberRobloxApiKey } from "@/lib/roblox-api-key-store";
import { verifyGamePassKeyViaBridge } from "@/lib/roblox-gamepass-create";
import { notifyGamepassCreatedForBuyer, notifyHeldOrderPassForBuyer } from "@/lib/twa-notify";
import { apiKeyOwnerId, isOrderNick } from "../../../../../../bots/shared/api-key-owner";
import {
  actorTag, atRbxrubyRefusal, unpaidDirectRefusal, type CommandOrder,
} from "../../../../../../bots/shared/commands/command";
import { ORDER_CHANGED_TEXT, putPassesOnOrder } from "../../../../../../bots/shared/flows/order-passes";
import { MAX_KEY_LEN, looksLikeApiKey } from "../../../../../../bots/shared/gamepass-autocreate";
import { keyCreateVerdict } from "../../../../../../bots/shared/gamepass-create-messages";
import { appendOrderAudit } from "../../../../../../bots/shared/order-recovery";
import { describeSplitProgress } from "../../../../../../bots/shared/order-split";
import { ATTACHABLE_STATUSES, inGroup } from "../../../../../../bots/shared/order-status";
import { parkRobloxKey } from "../../../../../../bots/shared/parked-key";
import { parseExperienceRef } from "../../../../../../bots/shared/roblox-owned-games";
import { asOrderAdmin } from "@/lib/admin-access";
import { fail, nickOf, withOrder, type OrderAction } from "./call";
import { readPassCard } from "./pass-info";

/** Можно ли создавать пассы этому заказу. `heldReason` — заказ заморожен: создаём, а выкуп ждёт разморозки. */
async function keyRefusal(order: CommandOrder): Promise<{ stop: NextResponse } | { heldReason: string | null }> {
  const unpaid = unpaidDirectRefusal(order);
  if (unpaid) return { stop: fail(unpaid.status, unpaid.error) };
  const busy = await atRbxrubyRefusal(prisma, order.id, "change");
  if (busy) return { stop: fail(busy.status, busy.error) };
  if (!inGroup(order.status, ATTACHABLE_STATUSES)) return { stop: fail(400, `Нельзя создавать пассы для заказа в статусе ${order.status}`) };
  /* Заморозка запрещает выкуп, а не создание пасса (8L3JCD5, 27.11.2026). Исключение —
     автозащита: деньги вернулись или код аннулирован, выкупа не будет никогда. */
  const buyable = await assertOrderBuyable(prisma, order.id, { allowRejected: true });
  if (!buyable.held) return { heldReason: null };
  return order.heldBy && order.heldBy !== PROBLEM_HOLD_ACTOR ? { heldReason: buyable.reason } : { stop: fail(409, buyable.message) };
}

/** Ник не вписан и в заказе его нет: владелец зашит в самом ключе, имя берём из публичного профиля (12.12.2026). */
async function nickByKey(key: string): Promise<string | null> {
  const ownerId = apiKeyOwnerId(key);
  const owner = ownerId ? await getRobloxUserById(ownerId).catch(() => null) : null;
  return owner && isOrderNick(owner.name) ? owner.name : null;
}

const refusedKey = (error: string | undefined, more = "") => {
  const human = keyCreateVerdict(error);
  return [`${human.title}. ${human.text}${more}`, { code: error ?? "roblox_error", needsGameLink: human.needsGameLink ?? false }] as const;
};

const createByKey = withOrder(async ({ req, actor, body, order }) => {
  if (!gamepassAutocreateEnabled()) return fail(409, "Создание пассов по ключу выключено (GAMEPASS_AUTOCREATE)");
  const allowed = await keyRefusal(order);
  if ("stop" in allowed) return allowed.stop;
  const { heldReason } = allowed;

  // Каждый шаг ходит в Roblox через мост: считаем нажатия по админу, а не только по адресу.
  const limit = rateLimit(`admin-key:${actor.userId ?? actor.displayName ?? clientIp(req)}`, 8, 0.05);
  if (!limit.ok) return NextResponse.json(
    { error: "Слишком часто — подождите немного" }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } },
  );

  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!key || key.length > MAX_KEY_LEN || !looksLikeApiKey(key)) return fail(400, "Это не похоже на ключ Open Cloud: одна длинная строка без пробелов");
  const given = nickOf(body.nick) || nickOf(order.robloxUsername ?? order.probableNick);
  const nick = given || await nickByKey(key) || "";
  if (!/^[A-Za-z0-9_]{3,20}$/.test(nick)) return fail(400, nick
    ? "Нужен ник Roblox покупателя (логин из профиля, не отображаемое имя)"
    : "Ник по ключу не определился — впишите ник покупателя");
  // Ссылка на игру — когда инвентарь закрыт и по нику игры не видны.
  const gameRef = typeof body.gameRef === "string" ? body.gameRef.slice(0, 500) : "";
  const game = gameRef ? parseExperienceRef(gameRef) : null;
  if (gameRef && !game) return fail(400, keyCreateVerdict("bad_game_link").text, { code: "bad_game_link" });

  // Шаг 1 — проверка ключа: админ подтверждает создание по увиденному аккаунту, а не вслепую.
  const verdict = await verifyGamePassKeyViaBridge({ apiKey: key, username: nick, ...(game ?? {}) });
  if (!verdict.ok) {
    console.warn(`[admin-key] ключ не принят: ${verdict.error} (заказ ${order.wbCode})`);
    // Годный ключ (нет игры, сбой Roblox) не теряем: воркер применит сам.
    const parked = await parkRobloxKey(prisma, { key, nick, error: verdict.error, userId: order.userId, wbCode: order.wbCode });
    const [text, more] = refusedKey(verdict.error, parked ? " Ключ сохранён — пасс создастся сам, как только станет можно." : "");
    return fail(409, text, { ...more, parked });
  }
  // Ник сохраняем канонический: по нему ищется ключ и сверяется продавец.
  const confirmed = verdict.account?.name ?? verdict.username ?? nick;
  const targets = createTargetsFor(order.amount);
  const parts = order.splitGamepasses;

  if (body.dryRun === true) return NextResponse.json({
    ok: true, dryRun: true, nick: confirmed, nickFromKey: !given, account: verdict.account ?? null, targets,
    hasGamepass: Boolean(order.gamepassUrl) || parts.length > 0,
  });
  // «Только сохранить» — ключ прислали впрок: сработает сам на следующем заказе.
  if (body.saveOnly === true) {
    const saved = await rememberRobloxApiKey({ key, robloxUsername: confirmed, userId: order.userId, orderId: order.id, result: "verified", createdPasses: 0 });
    return saved === "skipped"
      ? fail(500, "Ключ не сохранён: не настроено шифрование (WB_DELIVERY_ENCRYPTION_KEY)")
      : NextResponse.json({ ok: true, saved: true, nick: confirmed });
  }
  if (parts.some((part) => part.purchasedAt)) return fail(409, `Часть заказа уже выкуплена (${describeSplitProgress(parts)}) — новые пассы создавать нельзя`);
  // Молча заменить пасс, который уже стоит в очереди выкупа, нельзя.
  if ((order.gamepassUrl || parts.length > 0) && body.replace !== true)
    return fail(409, "У заказа уже есть геймпасс — отметьте «заменить», если точно нужно создать новый", { code: "has_gamepass" });

  const mark = `[КЛЮЧ-АДМИН ${new Date().toISOString().slice(0, 10)}] ${actor.displayName}:`;
  const outcome = await createPassesWithKey({
    key, nick: confirmed, code: order.wbCode, userId: order.userId, targets: targets.map((t) => t.price), game, via: "admin-key", byAdmin: actor.displayName,
  });
  if (outcome.created.length === 0) {
    // След нужен и у неудачи: следующий админ увидит, что ключ уже пробовали.
    await prisma.wbOrder.update({
      where: { id: order.id },
      data: { adminNote: appendOrderAudit(order.adminNote, `${mark} ключ принят, создать не вышло (${outcome.error ?? "roblox_error"})`) },
    });
    return fail(409, ...refusedKey(outcome.error));
  }

  // Шаг 2 — «реально ли создалось» (О1): «создал» от API ещё не значит, что пасс продаётся по нужной цене.
  const checks: { gamepassId: string; price: number; live: { price: number | null; isForSale: boolean } | null }[] = [];
  for (const pass of outcome.created) {
    const card = await readPassCard(String(pass.gamePassId));
    checks.push({ gamepassId: String(pass.gamePassId), price: pass.priceInRobux, live: card && { price: card.price, isForSale: card.isForSale } });
  }
  // Набор создан не весь: заказ остаётся где был, остальное админ добирает в «🧩 Разбить».
  const complete = outcome.created.length === targets.length;

  // Шаг 3 — карточка нам, раньше заказа.
  const adminCard = await notifyAdminsKeyCreated({
    wbCode: order.wbCode, amount: order.amount, nick: confirmed, adminName: actor.displayName, passes: checks, error: outcome.error ?? null, attached: complete,
  }).catch(() => ({ admins: 0, sent: 0 }));

  // Шаг 4 — заказ. Проверка и создание шли десятки секунд: выкупленный за это время в очередь не вернётся.
  const list = checks.map((c) => `${c.gamepassId} (${c.price} R$)`).join(", ");
  const line = (complete
    ? `${mark} создано и привязано ${list}`
    : `${mark} создано ${outcome.created.length} из ${targets.length} (${list}) — набор НЕ полный, дособерите заказ`)
    + (heldReason ? " · заказ заморожен, выкуп после разморозки" : "");
  const put = await putPassesOnOrder(prisma, {
    order, partial: !complete,
    passes: outcome.created.map((pass, index) => ({ gamepassId: pass.gamePassId, amount: targets[index].amount })),
    // Ник подтверждён ключом: пассы созданы на этом аккаунте, и продавца выкуп сверяет по нему.
    data: { adminNote: appendOrderAudit(order.adminNote, line), ...(order.robloxUsername ? {} : { robloxUsername: confirmed }) },
    actor: actorTag(asOrderAdmin(actor)), extra: { wbCode: order.wbCode, why: "admin-key", created: outcome.created.length },
  });
  if (!put) return fail(409,
    `${ORDER_CHANGED_TEXT} Пассы на аккаунте ${confirmed} созданы, но к заказу не привязаны: ${checks.map((c) => c.gamepassId).join(", ")}.`,
    { code: "order_changed" });

  // Шаг 5 — покупателю. Неполный набор не анонсируем: заказ ещё не готов.
  const notified = !complete ? null : await (heldReason
    ? notifyHeldOrderPassForBuyer(order.user, order.wbCode, heldReason)
    : notifyGamepassCreatedForBuyer(order.user, order.wbCode, { nick: confirmed, prices: outcome.created.map((pass) => pass.priceInRobux) })
  ).catch(() => null);
  return NextResponse.json({
    ok: true, wbCode: order.wbCode, nick: confirmed, created: checks, complete, queued: complete && !heldReason, held: heldReason,
    needsHands: checks.some(passNeedsHands), notified, adminCard, ...(outcome.error ? { partialError: outcome.error } : {}),
  });
});

export const KEY_WRITES: Record<string, OrderAction> = { "create-gamepass-by-key": createByKey };
