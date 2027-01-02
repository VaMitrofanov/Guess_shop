import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { notificationStatus, type BankNews } from "@/lib/payment-notification";
import { applyOrderPayment } from "@/lib/payment-apply";
import { applyCodePayment, CODE_PROVIDER_ORDER_PREFIX } from "@/lib/codes/webhook";
import { verifyTinkoffSignature } from "@/lib/tinkoff";

export const dynamic = "force-dynamic";

/**
 * Уведомление Т-Банка. Здесь — только подпись, терминал и разбор полей; что записать, решают
 * `applyOrderPayment` (геймпассы) и `applyCodePayment` (коды активации).
 */
export async function POST(req: NextRequest) {
  const reply = (body: string, status: number) => new NextResponse(body, { status });
  const rawBody = await req.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return reply("invalid json", 400);
  }

  if (!verifyTinkoffSignature(body)) return reply("invalid signature", 401);

  const terminalKey = process.env.TINKOFF_TERMINAL_KEY;
  if (!terminalKey) return reply("terminal is not configured", 503);
  if (body.TerminalKey !== terminalKey) return reply("terminal mismatch", 409);
  // Т-Банк работает только в рублях; валюта, если пришла, обязана быть 643.
  if (body.Currency !== undefined && String(body.Currency) !== "643") return reply("currency mismatch", 409);

  const providerOrderId = String(body.OrderId ?? "");
  const paymentId = String(body.PaymentId ?? "");
  const amountKopecks = Number(body.Amount);
  const status = notificationStatus(body.Status);
  if (!providerOrderId || !paymentId || !Number.isSafeInteger(amountKopecks) || !status) {
    return reply("unsupported notification", 422);
  }

  const news: BankNews = {
    providerOrderId, paymentId, amountKopecks, status,
    providerStatus: String(body.Status),
    eventHash: crypto.createHash("sha256").update(rawBody, "utf8").digest("hex"),
    source: "WEBHOOK",
  };
  // 🎟 Коды активации — свой контур заказа и платежа, терминал и подпись общие. Префикс `CODE-` у
  // платежей за геймпасс не встречается (у них `WEB-…`/`DIR-…`).
  const outcome = providerOrderId.startsWith(CODE_PROVIDER_ORDER_PREFIX)
    ? await applyCodePayment(news)
    : await applyOrderPayment(news);
  return reply(outcome.body, outcome.status);
}
