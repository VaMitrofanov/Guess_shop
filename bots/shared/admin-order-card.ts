/**
 * Текст карточки «ждёт выкупа» — один для ботов и для сайта.
 *
 * До 12.12.2026 карточку собирали две копии: `sendAdminOrderCard` в
 * `bots/shared/admin.ts` и `buildWebOrderCardText` в `src/lib/admin-card.ts`
 * («зеркало, синхронно руками — веб не может импортировать из bots»; это давно
 * неправда — сайт импортирует из `bots/shared` больше сотни раз). Копии уже
 * разошлись: «ССЫЛКА ВРУЧНУЮ» и «ССЫЛКА ВРУЧНУЮ С САЙТА», зона WB у DBS-заказа
 * с сайта, разный вид разбивки. Новая строка попадала бы только в одну.
 *
 * Здесь только текст и ID для кнопки копирования — без базы и без Telegram.
 * Отправку (куда, в какую ветку, какие кнопки) каждый делает сам:
 * `sendAdminOrderCard` (боты) и `sendWebOrderCard` (сайт).
 */

import { escapeHtml } from "./notify";
import { formatAdminNotice, orderRef } from "./notify-format";
import { formatOrderAge } from "./order-age";
import { wbOrderSourceLabel } from "./wb-order-source";

export interface AdminOrderCardInput {
  amount: number;
  gamepassUrl: string;
  platform: "TG" | "VK";
  wbCode: string;
  /** Уже HTML: «@username», ссылка на диалог ВК и т. п. */
  userDisplay: string;
  createdAt?: Date | string;
  bonusApplied?: number;
  /** Сколько заказов у покупателя было ДО этого — значок «повторный» / VIP. */
  previousOrderCount?: number;
  /** Ник создателя пасса по данным Roblox. */
  creatorName?: string;
  /** Пасс в игре 18+ — выкуп только вручную. */
  isAgeRestricted?: boolean;
  /** Заказ собран на сайте: поиск по нику и выбор пасса там же (one-tap). */
  viaWebOneTap?: boolean;
  /** Покупатель вставил ссылку сам — поиск по нику пасс не нашёл (часто скрытый плейс). */
  viaManualLink?: boolean;
  /** Заказ заморожен: пасс принят, но в очередь выкупа не встанет. */
  heldReason?: string | null;
  /** Прежний пасс, если покупатель заменил его на заказе в очереди. */
  replacedGamepassUrl?: string;
  /** Пасс создал наш бот по ключу покупателя — цену и «в продаже» выставили мы. */
  viaKey?: boolean;
  /** Пасс прислан в чат WB (`true`) или в поддержку @RobloxBank_PA (`"support"`). */
  viaChat?: boolean | "support";
  /** Заказ закрывается несколькими пассами; каждую часть покупает отдельный аккаунт. */
  splitParts?: { gamepassId: string; amount: number }[];
  /** Строка оплаты прямого заказа. */
  paidLine?: string | null;
  /** Заголовок вместо «ждёт выкупа». */
  title?: string;
  /** Карточка отправлена с сайта — к источнику добавляется «(сайт)». */
  fromSite?: boolean;
  /** 🧾 «У клиента сейчас» одной строкой (`buyer-snapshot.ts`), уже HTML. */
  snapshotLine?: string | null;
}

export interface AdminOrderCardContext {
  /** Номер заказа на WB (если это заказ WB). */
  wbOrderId: string | null;
  /** `WbOrder.orderSource`: WB / WB_DBS / DIRECT … */
  orderSource: string | null | undefined;
  now?: Date | number;
}

const passIdOf = (url: string) => url.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? null;
const grossOf = (amount: number) => Math.ceil(amount / 0.7);

export function orderCardDetails(...rows: (string | null | undefined)[]): string | null {
  const body = rows.map(row => row?.trim()).filter(Boolean).join("\n");
  return body ? `<blockquote expandable>${body}</blockquote>` : null;
}

export function buildAdminOrderCardText(order: AdminOrderCardInput, ctx: AdminOrderCardContext): string {
  const orderSource = ctx.orderSource ?? null;
  const prev = order.previousOrderCount ?? 0;
  const loyaltyLine =
    prev >= 5 ? `👑 <b>VIP КЛИЕНТ (${prev} заказов)</b>` : prev >= 1 ? `🔄 <b>ПОВТОРНЫЙ КЛИЕНТ</b>` : null;

  // Плашки-исключения идут ДО полей: они меняют то, как читать всё ниже.
  // Пасс создали мы сами по ключу покупателя — за цену и «в продаже» отвечаем
  // тоже мы, поэтому эта плашка вытесняет «one-tap» и «ссылку вручную».
  const viaKeyLine = order.viaKey ? `🔑 <b>ПАСС СОЗДАН ПО API-КЛЮЧУ</b> — цену и «в продаже» выставили мы` : null;
  const viaChatLine = order.viaChat === "support"
    ? `📨 <b>ПАСС ИЗ ПОДДЕРЖКИ</b> — прислан в @RobloxBank_PA, подставлен автоматически`
    : order.viaChat
      ? `📨 <b>ПАСС ИЗ ЧАТА WB</b> — прислан покупателем в переписку, подставлен автоматически`
      : null;
  const manualLinkLine = !order.viaKey && order.viaManualLink
    ? `🔗 <b>ССЫЛКА ВРУЧНУЮ</b> — поиск по нику не нашёл геймпасс`
    : null;
  const oneTapLine = !order.viaKey && !order.viaManualLink && order.viaWebOneTap ? `🌐 <b>ONE-TAP С САЙТА</b>` : null;
  const replacedLine = order.replacedGamepassUrl
    ? (() => {
        const was = passIdOf(order.replacedGamepassUrl!);
        return `🔁 <b>ЗАМЕНА ГЕЙМПАССА</b>${was ? ` (было: <code>${was}</code>)` : ""}`;
      })()
    : null;

  // Разбивка: каждую часть покупает отдельный аккаунт (повтор пасса с того же
  // аккаунта вернёт AlreadyOwned). Разные номиналы — цены частей видны сразу.
  const parts = order.splitParts ?? [];
  const partIds = parts.map((part) => part.gamepassId);
  const partGroups = [...new Set(partIds)].map((id) => {
    const count = partIds.filter((x) => x === id).length;
    return `<code>${id}</code>${count > 1 ? ` ×${count}` : ""}`;
  });
  const sameNominal = parts.length > 1 && parts.every((part) => part.amount === parts[0].amount);
  const passLine = parts.length > 1
    ? `🧩 ${parts.length} ${parts.length < 5 ? "части" : "частей"}${sameNominal ? ` по ${grossOf(parts[0].amount)} R$` : ""} — с разных аккаунтов · ${partGroups.join(", ")}` +
      (sameNominal ? "" : ` · ${parts.map((part) => grossOf(part.amount)).join(" + ")} R$`)
    : `🎫 <code>${passIdOf(order.gamepassUrl) ?? "—"}</code> · пасс ${grossOf(order.amount)} R$ · <a href="${order.gamepassUrl}">открыть</a>`;

  const platformEmoji = order.platform === "VK" ? "📘" : "📱";
  const whoLine = [
    `${platformEmoji} ${wbOrderSourceLabel(order.platform, orderSource)}${order.fromSite ? " (сайт)" : ""}`,
    order.userDisplay,
    order.creatorName ? `🎮 ${escapeHtml(order.creatorName)}` : null,
    order.bonusApplied && order.bonusApplied > 0 ? `🎁 бонус ${order.bonusApplied} R$` : null,
    `⏳ ${formatOrderAge(order.createdAt ?? new Date(), ctx.now ?? Date.now())}`,
  ].filter(Boolean).join(" · ");

  return formatAdminNotice({
    marker: order.isAgeRestricted ? "urgent" : "action",
    zone: orderSource === "WB_DBS" ? "DBS" : orderSource === "DIRECT" ? "ПРЯМОЙ" : "WB",
    title: order.heldReason
      ? "пасс на замороженном заказе"
      : order.replacedGamepassUrl
        ? "заменён геймпасс"
        : order.title ?? "ждёт выкупа",
    lines: [
      orderRef({ wbOrderId: ctx.wbOrderId, code: order.wbCode, denomination: order.amount, buyerName: null }),
      order.heldReason ? `❄️ <b>ЗАМОРОЖЕН</b> — ${escapeHtml(order.heldReason)}` : null,
      replacedLine,
      viaKeyLine,
      order.isAgeRestricted ? `🔞 <b>Игра 18+ — выкуп вручную</b>` : null,
      order.paidLine || null,
      whoLine,
      passLine,
      orderCardDetails(viaChatLine, oneTapLine, manualLinkLine, loyaltyLine, order.snapshotLine),
    ],
    next: order.heldReason
      ? "проверить причину заморозки; выкуп — только после разморозки"
      : order.isAgeRestricted
        ? "игра 18+ — выкупать только вручную"
        : "скопировать ID → купить в аккаунте → «Выкуплено» в TWA",
  });
}

/** Что копирует кнопка «📋»: ID пасса или ID всех частей построчно. */
export function adminOrderCardCopy(order: Pick<AdminOrderCardInput, "gamepassUrl" | "splitParts">): {
  text: string;
  label: string;
} | null {
  const parts = order.splitParts ?? [];
  if (parts.length > 1) return { text: parts.map((part) => part.gamepassId).join("\n"), label: `📋 ID ×${parts.length}` };
  const id = passIdOf(order.gamepassUrl);
  return id ? { text: id, label: `📋 ${id}` } : null;
}
