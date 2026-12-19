import { prisma } from "@/lib/prisma";
import { sendTelegramMessage } from "@/lib/telegram";
import { adminTargets, groupSafeMarkup } from "../../bots/shared/admin-route";
import { resolveWbOrderRef } from "../../bots/shared/wb-order-source";
import { orderCardRoots } from "../../bots/shared/order-thread";
import { refreshDbsCardByCode } from "../../bots/shared/wb-dbs-thread";
import { adminOrderCardCopy, buildAdminOrderCardText } from "../../bots/shared/admin-order-card";
import { loadSnapshotNoticeLine } from "../../bots/shared/buyer-snapshot";

/**
 * Карточка «ждёт выкупа» для заказа, собранного на сайте.
 *
 * Текст — общий с ботами: `bots/shared/admin-order-card.ts` (с 12.12.2026; до
 * этого здесь была ручная копия, и тексты уже разошлись). Этот файл решает
 * только отправку: кому, в какую ветку заказа и с какими кнопками.
 *
 * Плашки: 🌐 one-tap — пасс выбран поиском по нику на сайте; 🔗 ссылка вручную —
 * поиск не нашёл, покупатель вставил ссылку (часто скрытый плейс, стоит глянуть);
 * 🔑 — пасс создал наш бот по ключу покупателя (цену и «в продаже» ставили мы).
 */

interface WebOrderCard {
  id: string;
  amount: number;
  gamepassUrl: string;
  platform: "TG" | "VK";
  wbCode: string;
  userDisplay: string; // pre-escaped HTML
  creatorName?: string;
  previousOrderCount?: number;
  createdAt: Date | string;
  /** Покупатель вставил ссылку/ID геймпасса руками — поиск по нику его не нашёл. */
  manualLink?: boolean;
  /** Пасс создал наш бот по ключу покупателя (`AUDIT_GAMEPASS_AUTOCREATED`). */
  viaKey?: boolean;
  /** Заказ закрывается несколькими пассами — части покупают разные аккаунты. */
  splitParts?: { gamepassId: string; amount: number }[];
  /** 🧾 «У клиента сейчас» одной строкой (`buyer-snapshot.ts`), уже HTML. */
  snapshotLine?: string | null;
}

export function buildWebOrderCardText(
  order: WebOrderCard,
  now: Date | number = Date.now(),
  wbOrderId: string | null = null,
  orderSource: string | null = null,
): string {
  return buildAdminOrderCardText(
    {
      ...order,
      viaManualLink: order.manualLink,
      viaWebOneTap: true,
      fromSite: true,
    },
    { wbOrderId, orderSource, now },
  );
}

export async function sendWebOrderCard(order: WebOrderCard): Promise<void> {
  const token = process.env.TG_TOKEN;
  const wbRef = await resolveWbOrderRef(prisma, order.wbCode);
  // Карточка с сайта — только у заказов WB (прямых здесь нет): «💸 К выкупу».
  const targets = await adminTargets("buyout", { loud: true });

  if (!token || targets.length === 0) {
    console.warn("[admin-card] TG_TOKEN or admin IDs missing — web order card not sent");
    return;
  }

  // У DBS-заказа корень ветки — живая карточка; у обычного WB-заказа её нет, и
  // корнем становится карточка активации кода («⌛ Ожидаем ссылку»).
  const threadRoots = wbRef.cardMessages ? null : await orderCardRoots(prisma, order.wbCode);
  // 🧾 У клиента сейчас — одной строкой из снимка (`buyer-snapshot.ts`, 13.12.2026).
  const snapshotLine = order.snapshotLine ?? await loadSnapshotNoticeLine(prisma, { code: order.wbCode });
  const text = buildWebOrderCardText({ ...order, snapshotLine }, Date.now(), wbRef.wbOrderId, wbRef.source);

  const twaUrl = `https://robloxbank.ru/twa?q=${encodeURIComponent(order.wbCode)}`;
  // Копия ID — кнопкой Telegram (copy_text), без бота; «Открыть в TWA» в беседе
  // становится ссылкой `t.me/<бот>?startapp=<код>` (groupSafeMarkup).
  const copy = adminOrderCardCopy(order);
  const reply_markup = {
    inline_keyboard: [[
      ...(copy ? [{ text: copy.label, copy_text: { text: copy.text } }] : []),
      { text: "📱 Открыть в TWA", web_app: { url: twaUrl } },
    ]],
  };

  // Ответ на корень ветки — карточка выкупа встаёт в ту же нить заказа.
  await Promise.allSettled(targets.map((t) => {
    const rootId = wbRef.cardMessages?.[t.key] ?? threadRoots?.[t.key];
    return sendTelegramMessage(token, t.chatId, text, {
      reply_markup: groupSafeMarkup(reply_markup, t),
      ...(rootId ? { reply_to_message_id: rootId, allow_sending_without_reply: true } : {}),
      ...t.extra,
    });
  }));

  // Живая карточка DBS обязана догнать заказ: ссылка получена — значит её
  // заголовок больше не «покупатель активирует код в боте».
  if (wbRef.source === "WB_DBS") await refreshDbsCardByCode(prisma, order.wbCode);
}
