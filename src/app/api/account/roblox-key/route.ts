import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { gamepassAutocreateEnabled } from "@/lib/gamepass-autocreate-flag";
import { verifyGamePassKeyViaBridge } from "@/lib/roblox-gamepass-create";
import { parseExperienceRef } from "../../../../../bots/shared/roblox-owned-games";
import { forgetRobloxApiKey, listRobloxApiKeys, rememberRobloxApiKey } from "@/lib/roblox-api-key-store";
import { createPassesWithKey } from "@/lib/gamepass-key-create";
import { createTargetsFor } from "@/lib/gamepass-plan";
import { continueHref } from "@/lib/active-order";
import { noteProbableNickByCode } from "@/lib/capture-nick";
import { sendAdminNotice } from "../../../../../bots/shared/admin-notice";
import { keyCabinetNotice } from "../../../../../bots/shared/key-notices";
import { escapeHtml } from "../../../../../bots/shared/notify";
import { MAX_KEY_LEN, looksLikeApiKey } from "../../../../../bots/shared/gamepass-autocreate";
import { pastedKeyOrRaw } from "../../../../../bots/shared/key-extract";
import { vkDialogLink } from "../../../../../bots/shared/vk-links";

/**
 * Ключ для геймпассов в личном кабинете.
 *
 * Зачем отдельно от инструкции: там ключ просят в момент, когда заказ уже висит
 * и покупателю некогда. В кабинете он привязывается заранее и один раз — дальше
 * человеку остаётся только оплатить, а геймпасс нужной цены мы создадим сами.
 *
 * Проверка здесь НЕ создаёт пасс: заказа ещё нет, и оставлять покупателю
 * геймпасс, которого он не заказывал, нельзя. Мост проверяет обе операции
 * безопасными запросами — чтение списком, запись PATCH-ем несуществующего
 * пасса (`verifyGamePassKeyDirect`). Проверка «полная» именно в этом смысле:
 * `game-pass:read` и `game-pass:write` подтверждаются по отдельности.
 *
 * Ключ не возвращается наружу ни одним ответом и не пишется в логи. В базе
 * живёт зашифрованным (`RobloxApiKey`, AES-256-GCM).
 */

export const dynamic = "force-dynamic";
const PRIVATE = { "cache-control": "private, no-store" } as const;
const NICK_RE = /^[A-Za-z0-9_]{3,20}$/;

async function ownUserId() {
  const session = await auth();
  return (session?.user as { id?: string } | undefined)?.id ?? null;
}

/** Что показываем в кабинете: только метаданные, никогда не сам ключ. */
async function statusFor(userId: string) {
  const keys = await listRobloxApiKeys(userId);
  return {
    enabled: gamepassAutocreateEnabled(),
    keys: keys.map((key) => ({
      id: key.id,
      username: key.robloxUsername,
      linkedAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      createdPasses: key.createdPasses,
    })),
  };
}

export async function GET() {
  const userId = await ownUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: PRIVATE });
  return NextResponse.json(await statusFor(userId), { headers: PRIVATE });
}

export async function POST(req: NextRequest) {
  const userId = await ownUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: PRIVATE });
  if (!gamepassAutocreateEnabled()) {
    return NextResponse.json({ ok: false, error: "disabled" }, { status: 404, headers: PRIVATE });
  }

  // Проверка ключа ходит в Roblox через мост — льём скупо и по пользователю,
  // а не только по IP: за одним IP сидит целая квартира.
  const limited = rateLimit(`account-key:${userId}:${clientIp(req)}`, 5, 0.05);
  if (!limited.ok) {
    return NextResponse.json(
      { ok: false, error: "rate_limited" },
      { status: 429, headers: { ...PRIVATE, "retry-after": String(limited.retryAfter) } },
    );
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const key = typeof body.key === "string" ? pastedKeyOrRaw(body.key) : "";
  const nick = typeof body.username === "string" ? body.username.trim().replace(/^@/, "") : "";
  // Ссылка на игру — когда по нику игры не видны (закрытый инвентарь).
  const rawGameRef = typeof body.gameRef === "string" ? body.gameRef.slice(0, 500) : "";
  const game = rawGameRef ? parseExperienceRef(rawGameRef) : null;

  if (!key || key.length > MAX_KEY_LEN || !looksLikeApiKey(key)) {
    return NextResponse.json({ ok: false, error: "bad_key" }, { headers: PRIVATE });
  }
  // Кривой ник — про ник, а не про игру.
  if (!NICK_RE.test(nick)) {
    return NextResponse.json({ ok: false, error: "nick_not_found" }, { headers: PRIVATE });
  }
  if (rawGameRef && !game) {
    return NextResponse.json({ ok: false, error: "bad_game_link" }, { headers: PRIVATE });
  }

  const verdict = await verifyGamePassKeyViaBridge({ apiKey: key, username: nick, ...(game ?? {}) });

  if (!verdict.ok) {
    // Неудачную попытку не храним: строка с чужим/протухшим ключом в базе
    // ничего не даёт, а удалять её потом некому.
    console.warn(`[account-key] ключ не принят: ${verdict.error}`);
    return NextResponse.json(
      { ok: false, error: verdict.error ?? "roblox_error", ...(verdict.keyScopes ? { scopes: verdict.keyScopes } : {}) },
      { headers: PRIVATE },
    );
  }

  // Ник сохраняем КАНОНИЧЕСКИЙ — тот, которым его пишет сам Roblox. Введённый
  // может отличаться регистром, а по нику потом ищется ключ на заказе.
  const confirmed = verdict.account?.name ?? verdict.username ?? nick;

  const saved = await rememberRobloxApiKey({
    key,
    robloxUsername: confirmed,
    userId,
    result: "verified",
    createdPasses: 0,
  });
  if (saved === "skipped") {
    // Единственная причина — не настроено шифрование. Врать «сохранили» нельзя:
    // покупатель ждёт, что в следующий заказ делать ничего не придётся.
    return NextResponse.json({ ok: false, error: "storage" }, { headers: PRIVATE });
  }

  // Живой заказ доделываем СРАЗУ, а не «на следующем».
  //
  // 07.09.2026 владелец: «привязал ключ… а у него с живым висящим заказом не
  // создался гп, не спарсился ник, ничего кроме уведа не произошло». Так и
  // было: роут сохранял ключ и обещал пользу «в следующий раз», хотя заказ
  // висел прямо сейчас. Теперь ключ, принятый при живом заказе, тут же и
  // отрабатывает — пассы создаются, ник ложится в заказ, покупателю остаётся
  // подтвердить (последнее слово за ним: заказ оформляет он, а не мы).
  const applied = await applyToLiveOrder({ userId, nick: confirmed, key, game }).catch((err) => {
    console.warn("[account-key] заказ не доделали:", err instanceof Error ? err.message : err);
    return null;
  });

  // `account` — чтобы кабинет показал аккаунт с аватаром: покупатель должен
  // своими глазами убедиться, что ключ привязан к ТОМУ аккаунту.
  return NextResponse.json(
    { ok: true, account: verdict.account ?? null, applied, ...(await statusFor(userId)) },
    { headers: PRIVATE },
  );
}

interface AppliedToOrder {
  ref: string;
  amount: number;
  href: string;
  /** Цены созданных пассов — покупателю показываем их, а не id. */
  created: number[];
  /** Машинный отказ Roblox, если создать не вышло. */
  error?: string;
  /** Права ключа — экран покажет, чего не хватает. */
  scopes?: string[];
}

/**
 * Доделать заказ, который ждёт геймпасс, — тем ключом, который только что приняли.
 *
 * Набор считается `createTargetsFor` — ЭТАЛОННЫЙ под номинал, а не «чего не
 * хватает на аккаунте». Правило то же, что в ботах и в ветке ключа на сайте:
 * руками тут никто ничего не делает, и подстраиваться под мелочь, лежащую на
 * аккаунте, значит получать пассы, неудобные для выкупа.
 *
 * Заказ НЕ оформляется автоматически: последний экран с геймпассом, номиналом и
 * ником и кнопкой «подтвердить» остаётся за покупателем.
 */
async function applyToLiveOrder(opts: {
  userId: string;
  nick: string;
  key: string;
  game?: { universeId: string } | { placeId: string } | null;
}): Promise<AppliedToOrder | null> {
  const order = await prisma.wbOrder.findFirst({
    where: { userId: opts.userId, status: "AWAITING_GAMEPASS" },
    orderBy: { createdAt: "desc" },
    select: { id: true, wbCode: true, amount: true, orderSource: true, publicOrderId: true, robloxUsername: true },
  });
  if (!order) return null;

  // Стандартный набор по ключу (14.12.2026): 800 → 500 + 300, 2000 → 1500 + 500.
  // Заказ соберёт его сам на шаге проверки (`planFromOwned` → части заказа).
  const targets = createTargetsFor(order.amount).map((t) => t.price);
  if (targets.length === 0) return null;

  const outcome = await createPassesWithKey({
    key: opts.key,
    nick: opts.nick,
    code: order.wbCode,
    targets,
    game: opts.game,
  });

  // Ник — то, чего у заказа чаще всего нет, и без него менеджер не понимает,
  // кому вообще пришёл ключ. Пишем как ВЕРОЯТНЫЙ: подтверждённым он становится
  // на подтверждении заказа, а не на привязке ключа.
  await noteProbableNickByCode(order.wbCode, opts.nick, "account-key").catch(() => {});

  const href = continueHref({
    wbCode: order.wbCode,
    orderSource: order.orderSource,
    publicOrderId: order.publicOrderId,
    robloxUsername: order.robloxUsername ?? opts.nick,
  });

  if (outcome.created.length === 0) void notifyKeyFailed({ userId: opts.userId, order, nick: opts.nick, error: outcome.error });

  return {
    ref: order.publicOrderId ?? order.wbCode,
    amount: order.amount,
    href,
    created: outcome.created.map((pass) => pass.priceInRobux),
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.scopes ? { scopes: outcome.scopes } : {}),
  };
}

export async function DELETE(req: NextRequest) {
  const userId = await ownUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: PRIVATE });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id : "";
  const removed = await forgetRobloxApiKey(userId, id);
  if (!removed) return NextResponse.json({ error: "Ключ не найден" }, { status: 404, headers: PRIVATE });
  return NextResponse.json(await statusFor(userId), { headers: PRIVATE });
}

/**
 * Ключ приняли, а пасс живому заказу не создался — заказ так и висит, нужен
 * человек. Привязка без сбоя админам не уходит: делать нечего (15.11.2026).
 */
async function notifyKeyFailed(input: { userId: string; order: { wbCode: string; amount: number }; nick: string; error?: string | null }): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { name: true, username: true, vkId: true },
  }).catch(() => null);
  const buyer = user?.username
    ? `@${escapeHtml(user.username)}`
    : user?.vkId
      ? vkDialogLink(user.vkId, escapeHtml(user.name ?? "покупатель"))
      : escapeHtml(user?.name ?? "покупатель");
  await sendAdminNotice(...keyCabinetNotice({ order: input.order, nick: input.nick, buyer, error: input.error }));
}
