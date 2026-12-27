import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { checkVkReachableFresh } from "@/lib/vk-reach";
import { prisma } from "@/lib/prisma";
import type { PrismaClientWithWb } from "@/types/prisma-wb";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { REVOKED_CODE_REFUSAL, isRevokedCode } from "@/lib/wb-code-revocation";
import { noteProbableNickByCode } from "@/lib/capture-nick";
import { parseWbActivationCode } from "../../../../bots/shared/wb-activation-code";
import { exactCode } from "../../../../bots/shared/search-keys";
import { orderStatusLine } from "../../../../bots/shared/order-status-screen";

/** Ник Roblox со страницы кода (необязательный, 11.12.2026). */
const GATE_NICK_RE = /^[A-Za-z0-9_]{3,20}$/;

const db = prisma as unknown as PrismaClientWithWb;

// Per-IP throttle on code reservation/status (risk #2). A real WB customer
// enters one code; these limits are generous for that but choke brute-force
// scanning of the code space.
function limited(request: Request, capacity: number, refillPerSec: number) {
  const ip = clientIp(request);
  const { ok, retryAfter } = rateLimit(`wb-code:${ip}`, capacity, refillPerSec);
  if (ok) return null;
  console.warn(`[wb-code] rate-limited ip=${ip} retryAfter=${retryAfter}s`);
  return NextResponse.json(
    { error: "Слишком много запросов. Попробуйте через минуту." },
    { status: 429, headers: { "retry-after": String(retryAfter) } }
  );
}

export async function POST(request: Request) {
  const rl = limited(request, 10, 0.2); // burst 10, then 1 per 5s
  if (rl) return rl;
  try {
    const body = await request.json();
    const rawCode: string = (body?.code ?? "").toString().trim().toUpperCase();
    const sessionId: string = body?.sessionId ?? "";
    const rawNick = typeof body?.nick === "string" ? body.nick.trim().replace(/^@/, "") : "";
    const gateNick = GATE_NICK_RE.test(rawNick) ? rawNick : null;

    if (!rawCode || rawCode.length !== 7 || !/^[A-Z0-9]{7}$/.test(rawCode)) {
      return NextResponse.json(
        { error: "Введите полный 7-значный код с карточки" },
        { status: 400 }
      );
    }

    if (!sessionId) {
      return NextResponse.json(
        { error: "Отсутствует идентификатор сессии" },
        { status: 400 }
      );
    }

    const now = new Date();

    // ── 1. Atomic lookup + reservation in a single transaction ────────
    const txResult = await db.$transaction(async (tx: any) => {
      const wbCode = await tx.wbCode.findFirst({
        where: { code: exactCode(rawCode) },
      });

      if (!wbCode) {
        throw { status: 404, message: "Код не найден. Проверьте правильность ввода." };
      }

      // Деньги за заказ вернулись на WB — код больше не наш долг.
      if (isRevokedCode(wbCode)) {
        throw { status: 409, message: REVOKED_CODE_REFUSAL, code: "CODE_REVOKED" };
      }

      // Код уже открыт в боте или по нему оформлен заказ. Это не ошибка: человек
      // вернулся. Говорим, что с заказом, и ведём туда, где он его начал.
      if ((wbCode.isUsed && wbCode.userId) || (wbCode.status === "CLAIMED" && !wbCode.isUsed)) {
        throw { status: 409, message: "Этот код уже открыт.", opened: await openedCode(tx, wbCode) };
      }

      const reserveTime = new Date(now.getTime() + 60 * 60 * 1000); // +60 mins

      if (wbCode.status === "RESERVED") {
        if (wbCode.sessionId === sessionId) {
          // Same session, just extend reservation
          const updated = await tx.wbCode.update({
            where: { id: wbCode.id },
            data: { reservedUntil: reserveTime },
          });
          return { wbCode: updated };
        } else {
          // Different session — transfer the reservation regardless of expiry:
          // the user holds the physical card, so they win (active reservation
          // gets hijacked; expired one is simply re-claimed).
          const updated = await tx.wbCode.update({
            where: { id: wbCode.id },
            data: { sessionId: sessionId, reservedUntil: reserveTime },
          });
          return { wbCode: updated };
        }
      }

      // If AVAILABLE (or isUsed=false, status=AVAILABLE)
      const updated = await tx.wbCode.update({
        where: { id: wbCode.id },
        data: {
          status: "RESERVED",
          sessionId: sessionId,
          reservedUntil: reserveTime,
        },
      });
      return { wbCode: updated };
    });

    const wbCode = txResult.wbCode;

    // Ник рядом с кодом (11.12.2026, ревью пути клиента): бот после подписки
    // сразу покажет разбор этого аккаунта. Ник «карандашом» — как любой ник
    // из поиска (`capture-nick.ts`); подтверждает его только принятый пасс.
    if (gateNick) {
      await db.wbCode.update({ where: { id: wbCode.id }, data: { robloxNick: gateNick } }).catch(() => undefined);
      void noteProbableNickByCode(wbCode.code, gateNick, "gate");
    }

    return NextResponse.json({
      ok: true,
      denomination: wbCode.denomination,
    });
  } catch (err: any) {
    if (err.status) {
      return NextResponse.json({ error: err.message, ...(err.opened ? { opened: err.opened } : {}) }, { status: err.status });
    }
    console.error("[wb-code] Unexpected error:", err);
    return NextResponse.json(
      { error: "Внутренняя ошибка сервера" },
      { status: 500 }
    );
  }
}

/** Что показать вместо ошибки «код уже активирован». Ника здесь нет: код мог ввести и не хозяин. */
async function openedCode(tx: Pick<Prisma.TransactionClient, "wbOrder">, wbCode: { code: string; denomination: number }) {
  const order = await tx.wbOrder.findFirst({
    where: { wbCode: wbCode.code },
    select: { wbCode: true, amount: true, status: true, platform: true, createdAt: true, isDirectOrder: true, heldAt: true },
  });
  return {
    amount: order?.amount ?? wbCode.denomination,
    platform: order?.platform === "TG" || order?.platform === "VK" ? order.platform : null,
    status: order ? orderStatusLine(order) : null,
  };
}

/** Заказы, по которым мы ещё будем писать покупателю: дальше — только итог. */
const VK_REACH_STATUSES = new Set([null, "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"]);

/**
 * Код забран входом через VK ID, но написать человеку сообщество не может.
 *
 * Вход на сайте создаёт пользователя без диалога с сообществом: пока человек
 * сам не написал боту, VK отвечает на любое наше сообщение ошибкой 901. За
 * 30 дней до 11.10.2026 так остались без уведомлений 37 покупателей DBS — им
 * писали уже только в чат WB. Страница инструкции держит такого покупателя на
 * шаге «нажми «Начать»», пока VK не подтвердит разрешение.
 *
 * Отвечает `false` при любом сомнении: есть Telegram, нет VK, VK молчит.
 * Задержать человека зря хуже, чем пропустить.
 */
async function vkMessagesMissing(userId: string, orderStatus: string | null): Promise<boolean> {
  if (!VK_REACH_STATUSES.has(orderStatus)) return false;
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { tgId: true, vkId: true },
    });
    if (!user?.vkId || user.tgId) return false;
    return (await checkVkReachableFresh(String(user.vkId))) === false;
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  const rl = limited(request, 20, 0.5); // burst 20, then 1 per 2s (status polling)
  if (rl) return rl;
  const url = new URL(request.url);
  // Проверяем вид кода целиком, а не только длину — как в POST ниже.
  const code = parseWbActivationCode(url.searchParams.get("code"));
  if (!code) {
    return NextResponse.json({ error: "Invalid code" }, { status: 400 });
  }
  try {
    const wbCode = await db.wbCode.findFirst({
      where: { code },
      select: { status: true, userId: true, denomination: true },
    });
    if (!wbCode) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // Code is "activated" if userId is set (by TG or VK) OR status is CLAIMED
    const claimed = !!(wbCode.userId || wbCode.status === "CLAIMED");

    // The provisional order tells us which channel the user picked (TG/VK) and
    // how far the order has progressed — the instruction page uses this to show
    // a single channel CTA and to reflect "order already placed".
    let platform: string | null = null;
    let orderStatus: string | null = null;
    let robloxUsername: string | null = null;
    try {
      const order = await db.wbOrder.findFirst({
        where: { wbCode: code },
        select: { platform: true, status: true, robloxUsername: true },
      });
      if (order) {
        platform = order.platform ?? null;
        orderStatus = order.status ?? null;
        robloxUsername = order.robloxUsername ?? null;
      }
    } catch {
      /* non-fatal — CTA falls back to showing both channels */
    }

    const needsVkMessages = claimed && wbCode.userId
      ? await vkMessagesMissing(wbCode.userId, orderStatus)
      : false;

    return NextResponse.json({
      claimed,
      denomination: wbCode.denomination,
      platform,
      orderStatus,
      robloxUsername,
      needsVkMessages,
    });
  } catch (err) {
    console.error("[wb-code GET] error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

