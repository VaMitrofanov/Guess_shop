/* ─────────────────────────────────────────────────────────────────────────────
   Один человек — два аккаунта: все слова об этом, одни на TG, ВК и чат
   поддержки (27.12.2026).

   • Код карты уже открыт на другой площадке — `cross-platform-claim.ts`,
     порядок шагов — `code-claim.ts`.
   • Заказ или покупку кода Roblox открывают второму аккаунту — `order-contacts.ts`.
   • Telegram привязывают к профилю с сайта — `bot-bind.ts`.

   Код карты показываем только тому, кто сам его прислал: по нику чужой заказ
   узнаётся слишком легко. Имя владельца — инициалами.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "../notify";
import { CONTACT_CB, codeStatusWord, cutChars, fmtDay, maskName, statusWord, type FoundCodeOrder, type FoundOrder } from "../order-contacts";
import { nf } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowPlatform, type FlowScreen, type FlowSupport } from "./screen";

const IN: Record<FlowPlatform, string> = { TG: "в Telegram", VK: "во ВКонтакте" };
const NAME: Record<FlowPlatform, string> = { TG: "Telegram", VK: "ВКонтакте" };
const statusButton: FlowButton = { id: FLOW.status, label: "📊 Мой заказ", tone: "positive" };
const claimHelp = (label: string): FlowSupport => ({ label, reason: "code_claimed", hurdle: true });

/* ── Код карты открыт на другой площадке ───────────────────────────────── */

/** Площадки связаны. `from` — где заказ был оформлен; `button` — человек не в разговоре, а получил уведомление. */
export const codeFoundScreen = (o: { code: string; from: FlowPlatform | null; button?: boolean }): FlowScreen => ({
  text: `✅ <b>Нашли ваш заказ</b>\n\nКод <code>${escapeHtml(o.code)}</code>${o.from ? `, оформлен ${IN[o.from]}` : ""}. Теперь он открыт и здесь: статус и бонусы видно в обоих местах.`,
  rows: o.button ? [[statusButton]] : [],
});

/** Код за другим профилем, и владельцу ушёл вопрос. */
export const codeWaitsOwnerScreen = (): FlowScreen => ({
  text: "🔒 <b>Этот код уже открыт в другом месте</b>\n\nЗаказ ваш? Ответьте «Да» там, где его оформляли: вопрос уже пришёл. После этого откроем его и здесь.",
  support: claimHelp("💬 Не вижу вопроса"),
});

/** Владельцу: его заказ просят открыть и на другой площадке. `yes` — payload кнопки. */
export const codeOwnerAskScreen = (o: { code: string; claimant: string; from: FlowPlatform; yes: string }): FlowScreen => ({
  text: [
    `🔑 <b>Открыть ваш заказ ещё и ${IN[o.from]}?</b>`,
    "",
    `Просит <b>${escapeHtml(o.claimant)}</b>, код <code>${escapeHtml(o.code)}</code>.`,
    "",
    "Это вы — нажмите «Да». Не вы — просто не отвечайте, ничего не изменится.",
  ].join("\n"),
  rows: [[{ id: o.yes, label: "✅ Да, это я", tone: "positive" }]],
});

/** Владелец нажал «Да». */
export const codeOwnerDoneScreen = (o: { code: string; opened: FlowPlatform }): FlowScreen => ({
  text: `✅ <b>Готово, заказ открыт и ${IN[o.opened]}</b>\n\nКод <code>${escapeHtml(o.code)}</code>: статус и бонусы видно в обоих местах.`,
});

/** Второй аккаунт на той же площадке: склеить сами не можем. */
export const codeConflictScreen = (): FlowScreen => ({
  text: "⚠️ <b>Этот код уже открыт в другом аккаунте</b>\n\nКод ваш? Напишите нам — разберёмся.",
  support: claimHelp("💬 Это мой код"),
});

/** Кнопка «Да, это я» не сработала — коротко: в TG это всплывающая подсказка, в ВК — `claimFailScreen`. */
export const claimFailText = (why: "no_profile" | "not_owner" | "failed"): string => (
  why === "not_owner" ? "Этот код уже не за вами."
    : why === "no_profile" ? "Не нашли ваш профиль. Напишите нам — разберёмся."
      : "Не получилось связать. Напишите нам — разберёмся.");

export const claimFailScreen = (why: Parameters<typeof claimFailText>[0]): FlowScreen => ({
  text: `⚠️ <b>${why === "not_owner" ? "Этот код уже не за вами" : "Не получилось связать аккаунты"}</b>\n\nНапишите нам — разберёмся.`,
  support: claimHelp("💬 Помогите"),
});

/* ── Второй аккаунт к заказу ───────────────────────────────────────────── */

/** Где идёт разговор: в чате поддержки менеджер рядом, в боте его надо позвать. */
export type ContactPlace = "bot" | "support";

const nickOf = (o: Pick<FoundOrder, "robloxUsername" | "probableNick">): string | null => o.robloxUsername ?? o.probableNick;
const orderLine = (o: FoundOrder): string => {
  const nick = nickOf(o);
  return `<b>${nf(o.amount)} R$</b> от ${fmtDay(o.createdAt)}${nick ? `, ник <b>${escapeHtml(nick)}</b>` : ""}`;
};
/** Где оформлен — чтобы хозяин узнал свой другой аккаунт. */
function ownerWhere(user: FoundOrder["user"]): string {
  const where = user?.tgId ? IN.TG : user?.vkId ? IN.VK : "на сайте";
  const masked = maskName(user?.name ?? user?.username);
  return masked ? `${where} (${escapeHtml(masked)})` : where;
}
const offerRows = (orders: ReadonlyArray<{ id: string }>, label: (index: number) => string): FlowButton[][] => [
  ...orders.map((o, i) => [{ id: `${CONTACT_CB.add}:${o.id}`, label: label(i), tone: orders.length > 1 ? "primary" as const : "positive" as const }]),
  [{ id: `${CONTACT_CB.no}:${orders[0].id}`, label: "Это не моё", tone: "secondary" as const }],
];

/** «Это ваш заказ?» — заказ оформлен с другого аккаунта. */
export function offerScreen(orders: readonly FoundOrder[]): FlowScreen {
  const [o] = orders;
  const many = orders.length > 1;
  return {
    text: [
      many ? "📦 <b>Какой из этих заказов ваш?</b>" : "📦 <b>Это ваш заказ?</b>",
      "",
      ...(many ? orders.map((order) => `• ${orderLine(order)}`) : [`${orderLine(o)}${o.clue === "code" ? `, код <code>${escapeHtml(o.wbCode)}</code>` : ""}. Оформлен ${ownerWhere(o.user)}.`]),
      "",
      "Откроем его и этому аккаунту: статус и уведомления будут приходить и сюда.",
    ].join("\n"),
    rows: offerRows(orders, (i) => (many ? cutChars(`${nf(orders[i].amount)} R$ · ${nickOf(orders[i]) ?? fmtDay(orders[i].createdAt)}`, 40) : "✅ Да, мой")),
  };
}

/** «Да, мой»: что с заказом и куда придут уведомления. */
export function addedScreen(o: FoundOrder, place: ContactPlace): FlowScreen {
  const nick = nickOf(o);
  return {
    text: [
      "✅ <b>Заказ теперь и здесь</b>",
      "",
      `${o.clue === "code" ? `Код <code>${escapeHtml(o.wbCode)}</code>. ` : ""}Сейчас: ${statusWord(o.status)}.${nick ? ` Робуксы придут на <b>${escapeHtml(nick)}</b>.` : ""}`,
      "",
      place === "bot"
        ? "Уведомления о нём будут приходить сюда."
        : "Чтобы мы написали сами, как только выкупим, откройте нашего бота и нажмите «Старт» — один раз.",
    ].join("\n"),
    rows: place === "bot" ? [[statusButton]] : [[{ ...urlButton("🔔 Включить уведомления", "https://t.me/RobloxBankBot?start=order"), tone: "positive" }]],
  };
}

export const declinedScreen = (): FlowScreen => ({
  text: "👌 <b>Поняли, ничего не открываем</b>\n\nПроверьте код в чате Wildberries: там 7 букв и цифр. Заказ на ваш ник? Пришлите ссылку из чата или скриншот — посмотрим.",
});

/** Почему не открыли. Настоящую причину (заморозка, возврат, лимит) человеку не называем. */
export function blockedScreen(reason: "held" | "revoked" | "limit" | "ambiguous" | "own" | "no_order", place: ContactPlace): FlowScreen {
  if (reason === "ambiguous") {
    return { text: "🤔 <b>На этот ник несколько заказов</b>\n\nПришлите код из чата Wildberries — 7 букв и цифр — или ссылку оттуда: так найдём точно ваш." };
  }
  if (reason === "own") {
    return { text: "📦 <b>Этот заказ уже ваш</b>\n\nОн открыт в этом аккаунте, делать ничего не нужно.", rows: place === "bot" ? [[statusButton]] : [] };
  }
  return place === "support"
    ? { text: "📦 <b>Заказ нашли, а открыть его сами не можем</b>\n\nПередали менеджеру — он ответит здесь." }
    : { text: "📦 <b>Заказ нашли, а открыть его сами не можем</b>\n\nНапишите нам — проверим и откроем вручную.", support: claimHelp("💬 Открыть вручную") };
}

/** Кнопка из старого вопроса. */
export const offerStaleScreen = (): FlowScreen => ({
  text: "🔄 <b>Этот вопрос уже не действует</b>\n\nПришлите код из чата Wildberries ещё раз — найдём заказ заново.",
});

export const contactFailedScreen = (place: ContactPlace): FlowScreen => (place === "support"
  ? { text: "⚠️ <b>Не получилось открыть заказ</b>\n\nМенеджер посмотрит и ответит здесь." }
  : { text: "⚠️ <b>Не получилось открыть заказ</b>\n\nПопробуйте ещё раз через минуту или напишите нам.", support: claimHelp("💬 Открыть вручную") });

/** Владельцу: к его заказу подключили ещё один аккаунт. Без `contactId` кнопки «убрать» нет. */
export const ownerNoticeScreen = (o: Pick<FoundOrder, "wbCode">, who: { platform: FlowPlatform; label: string }, contactId: string): FlowScreen => ({
  text: [
    "👥 <b>Ваш заказ открыт ещё в одном аккаунте</b>",
    "",
    `${NAME[who.platform]} «${escapeHtml(who.label)}», код <code>${escapeHtml(o.wbCode)}</code>. Уведомления теперь приходят и туда.`,
    "",
    "Не знаете, кто это? Уберите его.",
  ].join("\n"),
  rows: [[{ id: `${CONTACT_CB.rm}:${contactId}`, label: "🚫 Убрать этот аккаунт", tone: "secondary" }]],
});

export const contactRemovedScreen = (): FlowScreen => ({
  text: "👌 <b>Аккаунт убрали</b>\n\nУведомления об этом заказе он больше не получает.",
});

/* ── Второй аккаунт к покупке кода Roblox ──────────────────────────────── */

const purchaseLine = (o: Pick<FoundCodeOrder, "amount" | "createdAt">): string => `код Roblox на <b>${nf(o.amount)} R$</b> от ${fmtDay(o.createdAt)}`;

export function codeOfferScreen(orders: readonly FoundCodeOrder[]): FlowScreen {
  const [o] = orders;
  const many = orders.length > 1;
  const masked = maskName(o.user?.name ?? o.user?.username);
  return {
    text: [
      many ? "🎟 <b>Какая из этих покупок ваша?</b>" : "🎟 <b>Это ваша покупка?</b>",
      "",
      ...(many
        ? orders.map((order) => `• ${purchaseLine(order)}`)
        : [`К${purchaseLine(o).slice(1)}. Оформлен на сайте${o.user?.vkId ? " через ВКонтакте" : ""}${masked ? ` (${escapeHtml(masked)})` : ""}.`]),
      "",
      "Откроем её и этому аккаунту — статус будет виден и здесь.",
    ].join("\n"),
    rows: offerRows(orders, (i) => (many ? cutChars(`${nf(orders[i].amount)} R$ · ${fmtDay(orders[i].createdAt)}`, 40) : "✅ Да, моя")),
  };
}

export const codeAddedScreen = (o: FoundCodeOrder): FlowScreen => ({
  text: `✅ <b>Покупка теперь и здесь</b>\n\nК${purchaseLine(o).slice(1)}. Сейчас: ${codeStatusWord(o)}.`,
});

/** Владельцу покупки. Кнопки «убрать» нет: подключённого к коду убирает поддержка. */
export const codeOwnerNoticeScreen = (o: Pick<FoundCodeOrder, "amount" | "createdAt">, who: { platform: FlowPlatform; label: string }): FlowScreen => ({
  text: [
    "👥 <b>Ваша покупка открыта ещё в одном аккаунте</b>",
    "",
    `${NAME[who.platform]} «${escapeHtml(who.label)}», ${purchaseLine(o)}. Он видит только статус, сам код — нет.`,
    "",
    "Не знаете, кто это? Напишите нам.",
  ].join("\n"),
  support: { label: "💬 Это не я", reason: "general" },
});

/* ── Telegram к профилю с сайта ────────────────────────────────────────── */

/** Профиль собран: картинка-билет — у бота. */
export const profileBoundScreen = (name?: string | null): FlowScreen => ({
  text: `✅ <b>Узнали вас${name ? `, ${escapeHtml(name)}` : ""}!</b>\n\nЭтот Telegram теперь в вашем профиле. Статус заказов будет приходить сюда — даже тех, что оформлены на сайте или во ВКонтакте.`,
});

export const bindStaleScreen = (): FlowScreen => ({
  text: "🔄 <b>Эта ссылка уже не действует</b>\n\nОткройте кабинет на сайте и нажмите «Получать статус в Telegram» ещё раз.",
  rows: [[{ ...urlButton("🌐 Открыть кабинет", "https://robloxbank.ru/dashboard"), tone: "positive" }]],
});

/** ВК → Telegram: приглашение после хорошей новости, не чаще раза в две недели (`tgInviteDue`). */
export const tgInviteScreen = (url: string): FlowScreen => ({
  picture: "tgInvite",
  text: "📲 <b>В Telegram с нами удобнее</b>\n\nСтатус заказа приходит сразу, поддержка отвечает быстрее, все заказы в одном месте. ВКонтакте тоже останется.",
  rows: [[{ ...urlButton("Подключить Telegram", url), tone: "positive" }]],
});

/** Склейка не прошла. `message` — текст ошибки `linkOrMergeVerifiedIdentity`: он по-английски, клиенту не показываем. */
export function bindFailedScreen(message: string): FlowScreen {
  const [title, text] = /already linked to another subject/i.test(message)
    ? ["🔗 К профилю уже привязан другой Telegram", "Он тоже ваш? Напишите нам — объединим вручную."]
    : /Both profiles already have/i.test(message)
      ? ["🔗 Этот Telegram связан с другим профилем", "Напишите нам — проверим и объединим вручную."]
      : ["⚠️ Не получилось привязать Telegram", "Напишите нам — сделаем вручную."];
  return { text: `<b>${title}</b>\n\n${text}`, support: { label: "💬 Привязать вручную", reason: "bind" } };
}
