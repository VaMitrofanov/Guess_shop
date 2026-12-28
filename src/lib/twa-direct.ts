/* ─────────────────────────────────────────────────────────────────────────────
   twa-direct.ts — обработка заявок прямых заказов (DirectIntent) из TWA.

   Зеркало TG-хендлеров sqi:/spi:/cai: (bots/tg/handlers.ts): переходы статусов
   те же, а слова клиенту — одни и те же экраны (`bots/shared/flows/direct-pay.ts`),
   чтобы для покупателя не было разницы, откуда менеджер нажал кнопку.

   Отправка — общая с ботами (`client-screen.ts`): Telegram первым, ВК запасным.
   QR в Telegram уходит ссылкой /api/sbp-qr?t=<HMAC>: Telegram скачивает его сам.

   Приём скриншота оплаты после этого работает без участия ботовской памяти:
   TG-бот имеет DB-fallback (userId + PAYMENT_PENDING), VK-роутинг целиком
   DB-driven (PAYMENT_PENDING + isDirectOrder).
   ───────────────────────────────────────────────────────────────────────── */
import { prisma } from "@/lib/prisma";
import { createHmac } from "crypto";
import { sendClientScreen, tgScreenMarkup, vkScreenKeyboard } from "../../bots/shared/client-screen";
import { directClosedScreen, payByDetailsScreen, payByQrScreen } from "../../bots/shared/flows/direct-pay";
import { vkScreenText } from "../../bots/shared/flows/screen";
import { vkSendPhoto } from "../../bots/shared/notify";
import { screenHtml } from "../../bots/shared/screen-look";
import { telegramDelivers } from "../../bots/shared/telegram-api";

interface IntentUserRef {
  id: string;
  tgId?: string | null;
  vkId?: string | null;
}

/* ── СБП-QR ─────────────────────────────────────────────────────────────── */

/** Стабильный токен ссылки /api/sbp-qr?t=… — HMAC от секрета, без слота в БД. */
export function sbpQrToken(): string {
  const secret = process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET ?? "";
  return createHmac("sha256", secret).update("sbp-qr-v1").digest("hex").slice(0, 32);
}

export function sbpQrUrl(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru").replace(/\/$/, "");
  return `${base}/api/sbp-qr?t=${sbpQrToken()}`;
}

/** QR из GlobalSettings.sbpQrBase64 (та же колонка, что читают боты). */
export async function getSbpQrBuffer(): Promise<Buffer | null> {
  try {
    const settings = await prisma.globalSettings.findUnique({
      where: { id: "global" },
      select: { sbpQrBase64: true },
    });
    const b64 = settings?.sbpQrBase64;
    return b64 ? Buffer.from(b64, "base64") : null;
  } catch (e: any) {
    console.warn("[twa-direct] getSbpQrBuffer:", e?.message);
    return null;
  }
}

/* ── Сообщения клиенту: экраны бота (`flows/direct-pay.ts`), те же слова и кнопки ── */

/** СБП-QR и сумма. Без картинки письмо бессмысленно, поэтому текстом его не шлём. */
export async function sendSbpQrToUser(user: IntentUserRef, amount: number, rublePrice: number): Promise<"tg" | "vk" | null> {
  const screen = payByQrScreen({ amount, rublePrice });
  if (user.tgId && await telegramDelivers("sendPhoto", {
    chat_id: user.tgId, photo: sbpQrUrl(), caption: screenHtml(screen), ...tgScreenMarkup(screen),
  })) return "tg";
  if (!user.vkId) return null;
  const qr = await getSbpQrBuffer();
  return qr && await vkSendPhoto(user.vkId, qr, vkScreenText(screen), vkScreenKeyboard(screen)) ? "vk" : null;
}

/** Реквизиты текстом. */
export const sendPaymentDetailsToUser = (user: IntentUserRef, amount: number, details: string): Promise<"tg" | "vk" | null> =>
  sendClientScreen(user, payByDetailsScreen({ amount, details }));

/** Заявку закрыл менеджер. */
export const notifyIntentRejected = (user: IntentUserRef, amount: number): Promise<"tg" | "vk" | null> =>
  sendClientScreen(user, directClosedScreen({ amount }));

/* ── Утилиты ────────────────────────────────────────────────────────────── */

/** DIR-код заказа — формат ботов (bots/shared/admin.ts generateDirectCode). */
export function generateDirectCode(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "DIR-";
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;
