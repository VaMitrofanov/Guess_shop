import { prisma } from "@/lib/prisma";
import { deliverOrderCard, type OrderCard } from "../../bots/shared/order-card-live";

/**
 * Карточка «ждёт выкупа» для заказа, собранного на сайте. Текст, отправка и
 * правка на месте — общие с ботами (`bots/shared/order-card-live.ts`); здесь
 * только то, что знает сайт: 🌐 пасс выбран поиском по нику, 🔗 ссылку
 * покупатель вставил сам (поиск не нашёл — часто скрытый плейс).
 */
export async function sendWebOrderCard({ manualLink, ...order }: OrderCard & { manualLink?: boolean }): Promise<void> {
  await deliverOrderCard(prisma, { ...order, viaManualLink: manualLink, viaWebOneTap: true, fromSite: true });
}
