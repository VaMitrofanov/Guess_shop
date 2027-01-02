/**
 * 💬 «Ответ клиенту» из карточки заказа (16.11.2026, редизайн v2). Без базы —
 * импортируется и TWA, и сайтом. Кнопка видна только тем, кто писал в поддержку
 * (`order-contact.ts`).
 */
import { KEY_FIRST_HELP } from "../../bots/shared/key-scopes";
import { robuxDelaySupportText } from "../../bots/shared/robux-wait";

/**
 * Общий ориентир Pending уместен только после выкупа.
 */
export function replyForOrder(order: {
  status: string;
  heldAt?: string | Date | null;
  robloxUsername?: string | null;
  gamepassUrl?: string | null;
  completedAt?: string | Date | null;
}): string {
  if (order.status === "COMPLETED") {
    // Про срок — только общий текст (feedback: один текст ожидания Pending).
    return robuxDelaySupportText();
  }
  if (order.status === "REJECTED") {
    return "Здравствуйте! Этот заказ закрыт. Если есть вопрос по нему — напишите, разберёмся.";
  }
  if (order.heldAt) {
    return "Здравствуйте! Мы видим ваше обращение, заказ сейчас на проверке. Вернёмся с ответом, как только разберёмся.";
  }
  if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") {
    return "Здравствуйте! Подтверждения оплаты пока нет. Если деньги уже списались, не платите повторно. Напишите нам, проверим платёж.";
  }
  if (order.status === "ERROR") return "Здравствуйте! Выкуп не прошёл. Проверим заказ и подскажем, что делать дальше.";
  if (order.status === "AWAITING_GAMEPASS" || (!order.gamepassUrl && !order.robloxUsername)) {
    return "Здравствуйте! " + KEY_FIRST_HELP;
  }
  return "Здравствуйте! Ваш заказ в очереди на выкуп. Как только выкупим, вам придёт уведомление.";
}
