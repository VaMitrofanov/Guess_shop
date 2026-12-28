/* ─────────────────────────────────────────────────────────────────────────────
   Что клиент получает по заявке на прямой заказ: реквизиты, QR или «закрыта». Саму
   заявку меняет ядро (`bots/shared/commands/intent.ts`), слова — экраны
   `bots/shared/flows/direct-pay.ts`, отправка общая с ботами: Telegram, запасной ВК.
   QR в Telegram уходит ссылкой /api/sbp-qr?t=<HMAC>: Telegram скачивает его сам.
   Чек после этого оба бота узнают по статусу заказа в базе.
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

/** Картинка QR лежит в базе (`GlobalSettings.sbpQrBase64`), а не в публичном репозитории: меняют её там же, без выкатки. */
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
