/* ─────────────────────────────────────────────────────────────────────────────
   Первые слова ботов: знакомство, возвращение, помощь, «код не нашли» — одни на
   TG и ВК (27.12.2026). Раньше приветствие было написано шесть раз, а «код не
   найден» — четыре, и все разными словами.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "../notify";
import { SUB_GATE_WHY } from "../sub-gate";
import { startHello, whereNickFold } from "./order-start";
import { FLOW, urlButton, type FlowButton, type FlowPlatform, type FlowScreen } from "./screen";

const WB_GUIDE = "https://robloxbank.ru/guide?source=wb";
const buyButton = (tone: FlowButton["tone"]): FlowButton => ({ id: FLOW.startDirect, label: "💎 Купить напрямую", tone });
const faqButton: FlowButton = { id: FLOW.faq, label: "❓ Вопросы", tone: "secondary" };

/** Человек пришёл впервые: что здесь можно и с чего начать. */
export const welcomeScreen = (o: { platform: FlowPlatform; name?: string | null; channelUrl: string }): FlowScreen => ({
  text: [
    `👋 <b>Здравствуйте${o.name ? `, ${escapeHtml(o.name)}` : ""}! Здесь получают робуксы</b>`,
    "",
    "🎟 <b>Есть карта Wildberries?</b> Пришлите код с неё — 7 букв и цифр.",
    "💎 <b>Карты нет?</b> Купите напрямую: быстрее и выгоднее.",
    "",
    `🔔 Подпишитесь на ${o.platform === "VK" ? "наше сообщество" : "наш канал"}. ${SUB_GATE_WHY}`,
  ].join("\n"),
  rows: [
    [buyButton("positive")],
    [{ ...urlButton("🔔 Подписаться", o.channelUrl) }, urlButton("📖 Где взять код", WB_GUIDE)],
    [faqButton],
  ],
});

/** Уже покупал, живых заказов нет. В TG под ответом остаётся меню бота, в ВК — кнопки. */
export const idleScreen = (o: { platform: FlowPlatform; status: { isReturning: boolean; orderCount: number }; name?: string | null }): FlowScreen => ({
  text: [
    `<b>${startHello(o.status, o.name) ?? "👋 Рады видеть вас снова!"}</b>`,
    "",
    "Пришлите код с новой карты — или купите робуксы напрямую: без карты быстрее и выгоднее.",
  ].join("\n"),
  menu: true,
  ...(o.platform === "VK"
    ? { rows: [[buyButton("positive")], [{ id: FLOW.menu, label: "👤 Моё меню", tone: "secondary" as const }, { id: FLOW.status, label: "📊 Мой заказ", tone: "secondary" as const }], [faqButton]] }
    : {}),
});

/** /help. `guideUrl` — личная инструкция, пока заказ ещё ждёт геймпасс. */
export const helpScreen = (o: { guideUrl?: string | null } = {}): FlowScreen => ({
  text: [
    "🛟 <b>Чем помочь?</b>",
    "",
    o.guideUrl
      ? "Делаете геймпасс — откройте свою инструкцию: там каждое нажатие с картинкой."
      : "Статус заказа и частые вопросы — на кнопках ниже.",
    "Не нашли своё — напишите сюда обычным сообщением, ответим.",
  ].join("\n"),
  rows: [
    ...(o.guideUrl ? [[{ ...urlButton("📖 Моя инструкция", o.guideUrl), tone: "positive" as const }]] : []),
    [{ id: FLOW.status, label: "📊 Мой заказ", tone: "primary" }, faqButton],
    [buyButton("secondary")],
  ],
});

/** «Поменять ник» из меню: заказа ещё нет, запоминаем на будущее. */
export const menuNickScreen = (): FlowScreen => ({
  text: "✏️ <b>Какой у вас ник в Roblox?</b>\n\nПришлите его сюда — подставим в следующие заказы.",
  folds: [whereNickFold],
});

/** Просят инструкцию, а заказов в работе нет. */
export const nothingToGuideScreen = (): FlowScreen => ({
  text: "✅ <b>Все ваши заказы выполнены</b>\n\nИнструкция сейчас не нужна. Хотите ещё робуксов — пришлите код с новой карты или купите напрямую.",
  rows: [[buyButton("positive")]],
});

/** Такого кода у нас нет. */
export const codeNotFoundScreen = (): FlowScreen => ({
  text: [
    "🤔 <b>Не нашли такой код</b>",
    "",
    "Проверьте его на карточке: там 7 букв и цифр. Чаще всего путают букву <b>О</b> и цифру <b>0</b>.",
  ].join("\n"),
  rows: [[urlButton("📖 Где взять код", WB_GUIDE)]],
  support: { label: "💬 Код верный — помогите", reason: "code_not_found" },
});

/** Покупку на Wildberries отменили, деньги вернулись: активировать нечего (`wb-code-revocation.ts`). */
export const codeRevokedScreen = (): FlowScreen => ({
  text: "🚫 <b>Этот код больше не действует</b>\n\nЗаказ на Wildberries отменили, и деньги вернулись покупателю. Если это ошибка — напишите нам, разберёмся.",
  support: { label: "💬 Написать нам", reason: "code_revoked" },
});

/** Прислали геймпасс, а код ещё не активирован. */
export const passBeforeCodeScreen = (): FlowScreen => ({
  text: "🎟 <b>Сначала — код с карты</b>\n\nПришлите его сюда: 7 букв и цифр. После этого возьмём ваш геймпасс.",
  rows: [[urlButton("📖 Где взять код", WB_GUIDE)], [buyButton("secondary")]],
});
