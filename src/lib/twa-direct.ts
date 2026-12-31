/* Клиенту по заявке на прямой заказ. Саму заявку меняет ядро (`bots/shared/commands/intent.ts`),
   слова — экран бота, отправка общая с ботами: Telegram, запасной ВК. */
import { sendClientScreen } from "../../bots/shared/client-screen";
import { directClosedScreen } from "../../bots/shared/flows/direct-pay";

/** Заявку закрыл менеджер. */
export const notifyIntentRejected = (user: { tgId?: string | null; vkId?: string | null }, amount: number): Promise<"tg" | "vk" | null> =>
  sendClientScreen(user, directClosedScreen({ amount }));
