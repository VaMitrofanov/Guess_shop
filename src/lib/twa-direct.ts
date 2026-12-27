/* ─────────────────────────────────────────────────────────────────────────────
   twa-direct.ts — обработка заявок прямых заказов (DirectIntent) из TWA.

   Зеркало TG-хендлеров sqi:/spi:/cai: (bots/tg/handlers.ts) — тексты клиенту и
   переходы статусов идентичны, чтобы для покупателя не было разницы, откуда
   менеджер нажал кнопку: из TG-карточки или из TWA.

   Отправка — общая с ботами (`telegram-api.ts`, `notify.ts`). QR в Telegram
   уходит ссылкой /api/sbp-qr?t=<HMAC>: Telegram скачивает его сам.

   Приём скриншота оплаты после этого работает без участия ботовской памяти:
   TG-бот имеет DB-fallback (userId + PAYMENT_PENDING), VK-роутинг целиком
   DB-driven (PAYMENT_PENDING + isDirectOrder).
   ───────────────────────────────────────────────────────────────────────── */
import { prisma } from "@/lib/prisma";
import { createHmac } from "crypto";
import { vkSend, vkSendPhoto } from "../../bots/shared/notify";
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

/* ── Клиентские сообщения (тексты = ботовским, sqi:/spi:/cai:) ──────────── */

const statusKb = { inline_keyboard: [[{ text: "📊 Проверить статус", callback_data: "refresh_status" }]] };

/** СБП-QR + сумма. Возвращает канал реальной доставки. */
export async function sendSbpQrToUser(
  user: IntentUserRef,
  totalAmount: number,
  rublePrice: number,
): Promise<"tg" | "vk" | null> {
  if (user.tgId) {
    const ok = await telegramDelivers("sendPhoto", {
      chat_id: user.tgId,
      photo: sbpQrUrl(),
      caption:
        `💳 <b>Оплата заказа на ${totalAmount} R$</b>\n\n` +
        `Сумма к оплате: <b>${rublePrice} ₽</b>\n` +
        `Отсканируйте QR в приложении банка (по СБП) и переведите <b>точную сумму</b>.\n\n` +
        `После перевода пришлите сюда <b>скриншот или чек об оплате</b> (фотографией, не файлом) 👇`,
      reply_markup: statusKb,
    });
    return ok ? "tg" : null;
  }
  if (user.vkId) {
    const qr = await getSbpQrBuffer();
    if (!qr) return null;
    const ok = await vkSendPhoto(
      user.vkId, qr,
      `💳 Оплата заказа на ${totalAmount} R$\n\n` +
      `Сумма к оплате: ${rublePrice} ₽\n` +
      `Отсканируйте QR в приложении банка (по СБП) и переведите точную сумму.\n\n` +
      `После перевода пришлите сюда скриншот или чек об оплате (фотографией, не файлом) 👇`,
    );
    return ok ? "vk" : null;
  }
  return null;
}

/** Реквизиты текстом. Возвращает канал реальной доставки. */
export async function sendPaymentDetailsToUser(
  user: IntentUserRef,
  amount: number,
  details: string,
): Promise<"tg" | "vk" | null> {
  if (user.tgId) {
    const esc = details.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const ok = await telegramDelivers("sendMessage", {
      chat_id: user.tgId,
      text:
        `💳 <b>Реквизиты для оплаты заказа на ${amount} R$:</b>\n\n` +
        `<code>${esc}</code>\n\n` +
        `Переведите деньги и пришлите скриншот подтверждения сюда (фотографией, не файлом) 👇`,
      reply_markup: statusKb,
    });
    return ok ? "tg" : null;
  }
  if (user.vkId) {
    const ok = await vkSend(
      user.vkId,
      `💳 Реквизиты для оплаты заказа на ${amount} R$:\n\n` +
      `${details}\n\n` +
      `Переведите деньги и пришлите скриншот подтверждения сюда (фотографией, не файлом) 👇`,
    );
    return ok ? "vk" : null;
  }
  return null;
}

/** «Заявка отклонена» (текст = TG cai:). */
export async function notifyIntentRejected(user: IntentUserRef): Promise<"tg" | "vk" | null> {
  if (user.tgId) {
    const ok = await telegramDelivers("sendMessage", {
      chat_id: user.tgId,
      text: `❌ <b>Заявка отклонена</b>\n\nМенеджер отклонил вашу заявку. Попробуйте оформить новую.`,
      reply_markup: { inline_keyboard: [[{ text: "💎 Заказать снова", callback_data: "start_direct" }]] },
    });
    return ok ? "tg" : null;
  }
  if (user.vkId) {
    const ok = await vkSend(user.vkId, `❌ Заявка отклонена. Попробуйте оформить новую.`);
    return ok ? "vk" : null;
  }
  return null;
}

/* ── Утилиты ────────────────────────────────────────────────────────────── */

/** DIR-код заказа — формат ботов (bots/shared/admin.ts generateDirectCode). */
export function generateDirectCode(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "DIR-";
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;
