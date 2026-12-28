/* Копия события заказа подключённым к нему аккаунтам (`order-contacts.ts`). Отдельно от
   `order-completion.ts`: отмену зовёт и ВК-бот, а доставка «выкуплено» тянет чат WB и zod,
   которых в его образе нет. */

import type { PrismaClient } from "@prisma/client";
import { tgText } from "./client-screen";
import { vkSend } from "./notify";
import { notifyOrderWatchers, type WatcherEvent } from "./order-contacts";

/** Короткая, без кода ВБ; ошибки не бросает. */
export const tellWatchers = (db: PrismaClient, ref: { orderId?: string; wbCode?: string }, event: WatcherEvent): Promise<number> =>
  notifyOrderWatchers(db, ref, event, { tg: (chatId, html) => tgText(chatId, html), vk: (vkId, text) => vkSend(vkId, text) });
