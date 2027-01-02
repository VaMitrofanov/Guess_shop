/* ─────────────────────────────────────────────────────────────────────────────
   Код доставки WB: покупатель прислал 5-значный код вместо нашего 7-значного.

   Сценарий один на TG и ВК (волна 2, 15.12.2026). До этого были две копии:
   `handleWbDeliveryCodeEntry` (TG) и `handleVkDeliveryCodeEntry`
   (79/54 строк, 92 % общего текста). Различия — разметка ответа и
   способ создания пользователя.

   Внутри трёхчасового окна (решение владельца О5) заказ привязывается сам и
   человек сразу видит свой статус. За пределами окна бот НЕ привязывает:
   зовёт оператора и отвечает ровно тем же текстом, что и при промахе, — иначе
   по разнице ответов можно перебирать пятизначный код.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import {
  allowDeliveryCodeAttempt,
  findDbsOrderByDeliveryCode,
  linkWbOrderToBuyer,
} from "../wb-buyer-link";
import { notifyDbsBuyerFoundLate, notifyDbsUnknownDeliveryCode } from "../wb-delivery-admin-notify";
import { dbsRef } from "../wb-dbs-thread";
import { wbGateUrl } from "../wb-gate-link";
import { escapeHtml } from "../notify";
import type { FlowPlatform, FlowScreen } from "./screen";
import { FLOW, urlButton } from "./screen";

export type DeliveryCodeDb = PrismaClient;

export interface DeliveryCodeChannel {
  platform: FlowPlatform;
  /** Строка для лога и рейт-лимита: `tg:123` или `vk:456`. */
  rateKey: string;
  /** Строка для уведомления админу (ник TG или `vk:ID`). */
  who: string;
  /** Создать пользователя или найти существующего. */
  ensureUser(): Promise<{ id: string }>;
  show(screen: FlowScreen): Promise<void>;
}

/** Один ответ на все исходы без привязки: по разнице ответов можно перебирать код. */
export const notActivationCodeScreen = (): FlowScreen => ({
  text: [
    "🔢 <b>Это код доставки, а нужен код активации</b>",
    "",
    "В нём 7 букв и цифр, он пришёл вам в чат заказа на Wildberries. Пришлите его сюда — и заказ откроется сразу.",
  ].join("\n"),
  rows: [[urlButton("📖 Где взять код", "https://robloxbank.ru/guide?source=wb")]],
  support: { label: "💬 Кода нет — помогите", reason: "delivery-code" },
});

/** Заказ нашёлся по коду доставки: называем код активации, он понадобится на сайте. */
export const deliveryFoundScreen = (activationCode: string): FlowScreen => ({
  text: `✅ <b>Нашли ваш заказ</b>\n\nКод активации — <code>${escapeHtml(activationCode)}</code>. Пришлите его сюда, и начнём.`,
  rows: [
    [{ id: "copy", label: "📋 Скопировать код", copy: activationCode }],
    [{ ...urlButton("📖 Инструкция", wbGateUrl(activationCode, "https://robloxbank.ru")), tone: "secondary" }, { id: FLOW.status, label: "📊 Мой заказ", tone: "secondary" }],
  ],
});

/**
 * Покупатель прислал код доставки WB вместо нашего кода.
 * Возвращает `true`, если сообщение обработано (в т.ч. «не найдено»);
 * `false` — рейт-лимит исчерпан, нужен стандартный ответ бота.
 */
export async function handleDeliveryCode(
  db: DeliveryCodeDb,
  ch: DeliveryCodeChannel,
  code: string,
): Promise<boolean> {
  if (!allowDeliveryCodeAttempt(ch.rateKey)) return false;

  const match = await findDbsOrderByDeliveryCode(db, code);

  // Ответ ОДИН на все исходы — по разнице ответов можно перебирать код.
  const askSupport = () => ch.show(notActivationCodeScreen());

  if (!match) {
    await askSupport();
    notifyDbsUnknownDeliveryCode(ch.who, code);
    return true;
  }
  if (match.alreadyOwned) {
    await askSupport();
    return true;
  }
  if (!match.withinAutoWindow || !match.activationCode) {
    await askSupport();
    if (match.activationCode) {
      notifyDbsBuyerFoundLate(
        await dbsRef(db, match.marketplaceOrderId, match.wbOrderId),
        ch.who,
        Math.round((Date.now() - match.receivedAt.getTime()) / 3_600_000),
      );
    }
    return true;
  }

  const user = await ch.ensureUser();
  const linked = await linkWbOrderToBuyer(db, match.activationCode, user.id, ch.rateKey);
  if (!linked.ok) {
    await askSupport();
    return true;
  }
  await ch.show(deliveryFoundScreen(match.activationCode));
  return true;
}
