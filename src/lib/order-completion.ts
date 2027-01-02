import "server-only";
import { prisma } from "@/lib/prisma";
import { sitePicture } from "@/lib/site-picture";
import * as core from "../../bots/shared/order-completion";

/** Доставка «выкуплено» с базой и картинками сайта. Правила — в `bots/shared/order-completion.ts`. */
export { queueCompletion } from "../../bots/shared/order-completion";
export const completionPending = (orderId: string) => core.completionPending(prisma, orderId);
export const deliverCompletion = (orderId: string, completedAt: Date) => core.deliverCompletion(prisma, orderId, completedAt, sitePicture);
export const resendCompletion = (orderId: string) => core.resendCompletion(prisma, orderId, sitePicture);

/** Сверка очереди раз в минуту. Крутит её сайт: он работает всегда, а сообщения кнопки Telegram лежат в той же очереди. */
export function startCompletionRecovery() {
  if (process.env.NODE_ENV !== "production") return;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await core.recoverCompletions(prisma, sitePicture); }
    catch (error) { console.error("[completion] очередь недоступна", error); }
    finally { running = false; }
  }, 60_000);
  timer.unref();
}
