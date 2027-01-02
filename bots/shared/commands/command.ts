/* ─────────────────────────────────────────────────────────────────────────────
   Команды заказа (28.12.2026, пункт 19 ультра-ревью): одно действие — одно место.

   До этого «Выкуплено» и «Отклонить» были расписаны отдельно в админке и в кнопках
   Telegram и разошлись. Кнопка в Telegram закрывала неоплаченный прямой заказ, не
   отмечала части набора и считала себестоимость от номинала, а «Отклонить» не
   смотрело, что заказ уже выкупает RBXRUBY.

   Команда сама читает заказ, проверяет права и условия, пишет одной записью и
   отвечает словами, которые можно показать человеку. Канал (админка, Telegram, ВК)
   только зовёт её и рисует ответ. Новое действие с заказом — новая команда здесь,
   а не ещё одна ветка в обработчике.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient } from "@prisma/client";
import { ORDER_CHANGED_TEXT } from "../flows/order-passes";
import { rbxrubyBusyText } from "../rbxruby-guard";

/**
 * Админ, чьи права уже доказаны. Собирают его только две проверки: `tgAdmin()` у бота
 * и `requireAdmin()` у сайта (сторож — `commands.test.ts`).
 */
export type OrderAdmin = { role: "admin"; name: string; tgId?: string | null };

/** Покупатель, как его назвал сам канал: номер в Telegram, во ВКонтакте или профиль на сайте. */
export type OrderClient = { role: "client"; via: "tg" | "vk" | "site"; id: string };

/** Кто изменил заказ — для журнала. */
export const actorTag = (by: OrderAdmin | OrderClient): string =>
  by.role === "admin" ? `admin:${by.name}` : `client:${by.via}`;

/** Отказ: `status` — для ответа сайта, `error` — слова для человека. */
export type Refusal = {
  ok: false;
  status: 400 | 403 | 404 | 409;
  error: string;
  /** Каким заказ оказался: канал может сказать «уже выполнен» вместо общей ошибки. */
  orderStatus?: string;
  /** Другой заказ, из-за которого отказ: экран предложит открыть его. */
  existing?: { wbCode: string; status: string };
};
export type CommandResult<T = object> = ({ ok: true } & T) | Refusal;

export const refuse = (status: Refusal["status"], error: string, orderStatus?: string): Refusal =>
  ({ ok: false, status, error, ...(orderStatus ? { orderStatus } : {}) });

const WITH = {
  user: { select: { id: true, tgId: true, vkId: true, username: true, robloxUsername: true } },
  // Части набора. Пусто у обычного заказа — тогда всё считается по единственному `gamepassId`.
  splitGamepasses: { orderBy: { position: "asc" } },
} satisfies Prisma.WbOrderInclude;

export type CommandOrder = Prisma.WbOrderGetPayload<{ include: typeof WITH }>;

export const loadOrder = (db: PrismaClient, orderId: string): Promise<CommandOrder | null> =>
  db.wbOrder.findUnique({ where: { id: orderId }, include: WITH });

export const orderNotFound = (): Refusal => refuse(404, "Заказ не найден");

/** Пока шла команда, заказ изменил кто-то ещё: не записано ничего. */
export const orderChanged = (): Refusal => refuse(409, ORDER_CHANGED_TEXT);

export const ownsOrder = (order: CommandOrder, by: OrderClient): boolean =>
  by.id === (by.via === "tg" ? order.user.tgId : by.via === "vk" ? order.user.vkId : order.userId);

export const isUnpaidDirect = (order: { isDirectOrder: boolean; paidAt: Date | null }): boolean => order.isDirectOrder && !order.paidAt;

/** Прямой заказ без денег не доходит до выкупа ни одним путём (П5 «+7»). */
export const unpaidDirectRefusal = (order: CommandOrder): Refusal | null => isUnpaidDirect(order)
  ? refuse(409, `💳 Прямой заказ ${order.wbCode} не оплачен. Сначала подтвердите оплату: кнопка «✅ Оплата принята» под чеком в Telegram.`, order.status)
  : null;

/** Пока заказ у RBXRUBY, его не покупают руками и не меняют. */
export async function atRbxrubyRefusal(db: PrismaClient, orderId: string, doing: "buy" | "change"): Promise<Refusal | null> {
  const busy = await rbxrubyBusyText(db, orderId, doing);
  return busy ? refuse(409, busy) : null;
}

/** Условие не сошлось посреди записи: бросить внутри транзакции, и она откатится целиком. */
export const race = (why: string): Error => Object.assign(new Error(why), { code: "P2025" });

/** Дождаться записи; `null` — условие не сошлось, заказ успели изменить: гонка, а не поломка. */
export async function orRace<T>(write: Promise<T>): Promise<T | null> {
  try {
    return await write;
  } catch (error) {
    if (["P2025", "P2034", "P2002"].includes((error as { code?: string })?.code ?? "")) return null;
    throw error;
  }
}
