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
 * Здесь только текст и ID для кнопок копирования — без базы и без Telegram.
 * Отправка тоже одна, и дальше карточка сама идёт за заказом —
 * `order-card-live.ts` (с 25.12.2026).
 */

import { escapeHtml } from "./notify";
import { expectedGamepassPrice } from "./gamepass-plan";
import { formatAdminNotice, liveTime, orderRef, type AdminNotice, type NoticeMarker } from "./notify-format";
import { orderAgeMark } from "./order-age";
import type { NoticeButton } from "./notice-buttons";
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
  splitParts?: { gamepassId: string; amount: number; bought?: boolean }[];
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
  /** Заказ ушёл дальше «ждёт выкупа» — карточка правится на месте. */
  state?: OrderCardNow | null;
}

/** Где заказ сейчас (`cardNow` в `order-card-live.ts`). */
export interface OrderCardNow {
  marker: NoticeMarker;
  title: string;
  /** Причина — строкой под кодом заказа. Обычный текст, не HTML. */
  note?: string | null;
  /** `open` — покупать; `paused` — пока нельзя; `closed` — выкуплен или отклонён, остаётся коротко. */
  stage: "open" | "paused" | "closed";
}

export const passIdOf = (url: string | null | undefined): string | null => url?.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? null;

/** Область заказа в шапке уведа. */
export const orderZone = (orderSource: string | null | undefined): AdminNotice["zone"] =>
  orderSource === "WB_DBS" ? "DBS" : orderSource === "DIRECT" ? "ПРЯМОЙ" : "WB";

export function orderCardDetails(...rows: (string | null | undefined)[]): string | null {
  const body = rows.map(row => row?.trim()).filter(Boolean).join("\n");
  return body ? `<blockquote expandable>${body}</blockquote>` : null;
}

export function buildAdminOrderCardText(order: AdminOrderCardInput, ctx: AdminOrderCardContext): string {
  const orderSource = ctx.orderSource ?? null;
  const { state } = ctx;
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
    const bought = parts.every((part) => part.gamepassId !== id || part.bought);
    return `${bought ? "✅ " : ""}<code>${id}</code>${count > 1 ? ` ×${count}` : ""}`;
  });
  const sameNominal = parts.length > 1 && parts.every((part) => part.amount === parts[0].amount);
  const passId = passIdOf(order.gamepassUrl);
  const passLine = parts.length > 1
    ? `🧩 ${parts.length} ${parts.length < 5 ? "части" : "частей"}${sameNominal ? ` по ${expectedGamepassPrice(parts[0].amount)} R$` : ""} — с разных аккаунтов · ${partGroups.join(", ")}` +
      (sameNominal ? "" : ` · ${parts.map((part) => expectedGamepassPrice(part.amount)).join(" + ")} R$`)
    : passId ? `🎫 <code>${passId}</code> · пасс ${expectedGamepassPrice(order.amount)} R$ · <a href="${order.gamepassUrl}">открыть</a>` : null;

  const platformEmoji = order.platform === "VK" ? "📘" : "📱";
  const whoLine = [
    `${platformEmoji} ${wbOrderSourceLabel(order.platform, orderSource)}${order.fromSite ? " (сайт)" : ""}`,
    order.userDisplay,
    order.creatorName ? `🎮 ${escapeHtml(order.creatorName)}` : null,
    order.bonusApplied && order.bonusApplied > 0 ? `🎁 бонус ${order.bonusApplied} R$` : null,
    // Возраст идёт сам: Telegram пересчитывает его у каждого, кто смотрит. Закрытому заказу он не нужен.
    state?.stage === "closed" ? null
      : `⏳ ${orderAgeMark(order.createdAt ?? new Date(), ctx.now ?? Date.now())}${liveTime(order.createdAt ?? new Date())}`,
  ].filter(Boolean).join(" · ");

  const orderLine = orderRef({ wbOrderId: ctx.wbOrderId, code: order.wbCode, denomination: order.amount, buyerName: null });
  const heldLine = order.heldReason ? `❄️ <b>ЗАМОРОЖЕН</b> — ${escapeHtml(order.heldReason)}` : null;
  if (state && state.stage !== "open") {
    return formatAdminNotice({
      marker: state.marker,
      zone: orderZone(orderSource),
      title: escapeHtml(state.title),
      // «Заморожен» уже в заголовке — строкой только причина.
      lines: [orderLine, state.stage === "paused" && order.heldReason ? `❄️ ${escapeHtml(order.heldReason)}` : null, state.note ? escapeHtml(state.note) : null, whoLine, passLine],
    });
  }

  return formatAdminNotice({
    marker: order.isAgeRestricted ? "urgent" : "action",
    zone: orderZone(orderSource),
    title: state?.title ?? (order.heldReason
      ? "пасс на замороженном заказе"
      : order.replacedGamepassUrl
        ? "заменён геймпасс"
        : order.title ?? "ждёт выкупа"),
    lines: [
      orderLine,
      heldLine,
      state?.note ? `🔁 ${escapeHtml(state.note)}` : null,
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
        : null,
  });
}

/**
 * Кнопки «📋»: по одной на пасс, который ещё покупать. Части набора покупают по
 * очереди с разных аккаунтов — один общий список ID приходилось резать руками.
 * Подпись — ID или цена части; повтор пасса — одна кнопка с «×2».
 */
export function orderCardCopies(order: Pick<AdminOrderCardInput, "gamepassUrl" | "splitParts">): NoticeButton[] {
  if ((order.splitParts?.length ?? 0) > 1) {
    const parts = order.splitParts!.filter((part) => !part.bought);
    const ids = [...new Set(parts.map((part) => part.gamepassId))];
    const prices = ids.map((id) => expectedGamepassPrice(parts.find((part) => part.gamepassId === id)!.amount));
    return ids.map((id, i) => {
      const count = parts.filter((part) => part.gamepassId === id).length;
      // Одинаковая цена у двух пассов — отличаем по концу ID.
      const twin = prices.filter((price) => price === prices[i]).length > 1;
      return {
        text: `📋 ${prices[i]} R$${twin ? ` · …${id.slice(-4)}` : ""}${count > 1 ? ` ×${count}` : ""}`,
        copy_text: { text: id },
      };
    });
  }
  const id = passIdOf(order.gamepassUrl);
  return id ? [{ text: `📋 ${id}`, copy_text: { text: id } }] : [];
}
