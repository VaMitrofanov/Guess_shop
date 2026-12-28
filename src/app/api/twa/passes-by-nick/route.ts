import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRobloxUserById } from "@/lib/roblox";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { extractTwaUser } from "@/lib/twa-auth";
import { liveOrdersOnPasses } from "../../../../../bots/shared/flows/order-passes";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * Пассы ника для листа заказа: что продаётся и в каком живом заказе уже стоит.
 * Принимает ник, «@ник» и ссылку на профиль — менеджер копирует её из чата.
 */
export async function GET(req: NextRequest) {
  if (!await extractTwaUser(req)) return fail("Unauthorized", 401);

  const raw = (req.nextUrl.searchParams.get("nick") ?? "").trim();
  const profileId = raw.match(/roblox\.com\/(?:[a-z-]+\/)?users\/(\d+)/i)?.[1];
  const nick = profileId
    ? (await getRobloxUserById(profileId).catch(() => null))?.name ?? ""
    : raw.replace(/^@+/, "");
  if (profileId && !nick) return fail("Профиль по ссылке не найден", 404);
  if (!/^\w{3,20}$/.test(nick)) return fail("Ник Roblox — от 3 до 20 латинских букв, цифр или _", 400);

  const found = await searchForSalePassesByNick(nick);
  if (found.status === "user_not_found") return fail(`Пользователь «${nick}» не найден`, 404);
  if (found.status === "error") return fail("Roblox не ответил, повторите через минуту", 502);

  const busy = await liveOrdersOnPasses(prisma, found.passes.map((pass) => String(pass.gamepassId)));
  return NextResponse.json({
    username: found.resolvedName,
    gamepasses: found.passes.map((pass) => ({ ...pass, existingOrder: busy.get(String(pass.gamepassId)) ?? null })),
  });
}
