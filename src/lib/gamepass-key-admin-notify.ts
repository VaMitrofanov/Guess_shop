import { sendAdminNotice, type NoticeArgs } from "../../bots/shared/admin-notice";
import { escapeHtml } from "../../bots/shared/notify";
import { orderRef, passRef } from "../../bots/shared/notify-format";
import { queueAdminDigest } from "../../bots/shared/admin-digest";
import { prisma } from "@/lib/prisma";

/**
 * «Пассы созданы ключом покупателя — ключ вставил админ».
 *
 * Решение владельца 18.10.2026 (О1): после создания сначала уведомляем себя —
 * «чтобы убедиться, что реально создалось», — и только потом формируем заказ и
 * пишем клиенту. Поэтому карточка называет КАЖДЫЙ пасс и то, что про него
 * ответил Roblox: пасс, который API создал, но которого нет в продаже или у
 * которого другая цена, выкуп не возьмёт, и узнать об этом надо здесь, а не из
 * жалобы покупателя через сутки.
 *
 * Ключ в карточку не попадает ни при каком исходе (`docs/ops/security.md`).
 */

interface KeyCreatedPassCheck {
  gamepassId: string;
  /** Цена, которую мы просили выставить. */
  price: number;
  /** Что увидел Roblox: `null` — не ответил вовсе. */
  live: { price: number | null; isForSale: boolean } | null;
}

interface KeyCreatedAdminInput {
  wbCode: string;
  amount: number | null;
  nick: string;
  adminName: string;
  passes: KeyCreatedPassCheck[];
  /** Машинный отказ Roblox, если набор создан не полностью. */
  error?: string | null;
  /** Привязали ли созданное к заказу (О1 — привязываем сразу). */
  attached: boolean;
}

/** Одна строка на пасс: что создали и что про это говорит Roblox. */
function passLine(pass: KeyCreatedPassCheck): string {
  const head = `${passRef(pass.gamepassId)} · ${pass.price} R$`;
  if (!pass.live) return `${head} — ❔ Roblox не ответил, проверьте руками`;
  if (!pass.live.isForSale) return `${head} — ⚠️ НЕ в продаже`;
  if (pass.live.price != null && Math.abs(pass.live.price - pass.price) > 2) {
    return `${head} — ⚠️ цена ${pass.live.price} R$ вместо ${pass.price} R$`;
  }
  return `${head} — ✅ в продаже, цена сходится`;
}

export function passNeedsHands(pass: KeyCreatedPassCheck): boolean {
  if (!pass.live) return true;
  if (!pass.live.isForSale) return true;
  return pass.live.price != null && Math.abs(pass.live.price - pass.price) > 2;
}

export function keyCreatedNotice(input: KeyCreatedAdminInput): NoticeArgs {
  const suspicious = input.passes.some(passNeedsHands) || Boolean(input.error);
  return [{
    // Всё сошлось — это просто ход дела (🔵). Хоть один пасс под вопросом или
    // набор неполный — нужны руки (🟠, «Сделать», со звуком): выкуп на такой
    // заказ встанет. До 26.12.2026 и такой увед падал тихо в «Ленту».
    marker: suspicious ? "action" : "progress",
    zone: "ВЫКУП",
    title: suspicious ? "ключ вставил админ — проверьте пассы" : "пассы созданы, ключ вставил админ",
    lines: [
      orderRef({ code: input.wbCode, denomination: input.amount }, [
        `ник <code>${escapeHtml(input.nick)}</code>`,
        `вставил ${escapeHtml(input.adminName)}`,
      ]),
      ...input.passes.map(passLine),
      input.error ? `⚠️ Набор создан не полностью: <code>${escapeHtml(input.error)}</code>` : null,
      // Увед уходит ДО правки заказа (решение владельца О1), поэтому и слова в
      // будущем времени: «привязываем», а не «привязано».
      input.attached
        ? "📎 Привязываем к заказу и ставим в очередь выкупа"
        : "📎 К заказу НЕ привязываем — набор неполный, привяжите руками",
    ],
  }, { code: input.wbCode }];
}

/** Сказать админам, что создал ключ. Возвращает, сколько реально ушло. */
export async function notifyAdminsKeyCreated(
  input: KeyCreatedAdminInput,
): Promise<{ admins: number; sent: number }> {
  // Всё сошлось — строка в суточную сводку (15.11.2026); вопросы — отдельным уведом.
  if (process.env.ADMIN_DIGEST !== "off" && !input.passes.some(passNeedsHands) && !input.error) {
    await queueAdminDigest(prisma, `🔑 пасс по ключу · <code>${escapeHtml(input.wbCode)}</code>${input.amount ? ` · ${input.amount.toLocaleString("ru-RU")} R$` : ""} · ${escapeHtml(input.adminName)}`);
    return { admins: 1, sent: 1 };
  }
  const sent = await sendAdminNotice(...keyCreatedNotice(input));
  return { admins: Math.max(sent, 1), sent };
}
