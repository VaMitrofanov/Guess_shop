/* ─────────────────────────────────────────────────────────────────────────────
   Подписка на канал и сообщество — одни слова на TG и ВК (27.12.2026).
   Экран подписки после кода, вместе с проверкой аккаунта, — `sub-gate.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { SUB_GATE_WHY } from "../sub-gate";
import { urlButton, type FlowPlatform, type FlowScreen } from "./screen";

const where = (platform: FlowPlatform): string => (platform === "TG" ? "канал" : "сообщество");

/** Без подписки дальше нельзя, а кода ещё не присылали. Кнопку «Я подписался» добавляет ВК: у неё свой payload. */
export const subscribeFirstScreen = (platform: FlowPlatform, url: string): FlowScreen => ({
  text: `🔔 <b>Подпишитесь на наш${platform === "TG" ? "" : "е"} ${where(platform)} — и продолжим</b>\n\n${SUB_GATE_WHY}`,
  rows: [[{ ...urlButton("🔔 Подписаться", url), tone: "positive" }]],
});

/** Нажали «Я подписался», а подписки нет. */
export const subscribeNotYetScreen = (): FlowScreen => ({
  text: "🙈 <b>Подписки пока не видно</b>\n\nПодпишитесь на сообщество и нажмите кнопку ещё раз.",
});

/** Сеть не ответила: подписку не проверили. */
export const subscribeCheckFailedScreen = (): FlowScreen => ({
  text: "⏳ <b>Не получилось проверить подписку</b>\n\nНажмите кнопку ещё раз через минуту.",
  support: { label: "💬 Не получается", reason: "general" },
});

/** После принятого заказа: ничего не держим, просто зовём. */
export const subscribeLaterScreen = (platform: FlowPlatform, url: string): FlowScreen => ({
  text: `🔔 <b>Загляните в наш${platform === "TG" ? "" : "е"} ${where(platform)}</b>\n\nТам акции, бонусы и розыгрыши кодов.`,
  rows: [[{ ...urlButton("🔔 Подписаться", url), tone: "primary" }]],
});

/** ВК: у кого Telegram к профилю не привязан. */
export const telegramChannelScreen = (url: string): FlowScreen => ({
  text: "📲 <b>Есть Telegram?</b>\n\nВ нашем канале акции, бонусы и новости выходят первыми.",
  rows: [[urlButton("📲 Открыть канал", url)]],
});
