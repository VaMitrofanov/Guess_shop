/* ─────────────────────────────────────────────────────────────────────────────
   Чужой код: код гейта предъявлен в боте, а числится за другим профилем (Б1).

   Сценарий один на TG и ВК (волна 2, 14.12.2026). До этого были две копии:
   `settleForeignCodeClaim` в TG и `settleForeignCodeClaimVk` (71 % общего
   текста), вопрос владельцу — `askCodeOwner` и `askCodeOwnerFromVk` (96 %).
   Правила разбора — `resolveCodeClaim` (`cross-platform-claim.ts`); здесь —
   порядок шагов и ответы человеку, каналы только рисуют экран.

   `"proceed"` — дальше обычным путём: код свободен, уже этого человека, или
   площадки только что связаны. `"handled"` — человеку ответили и ждать больше
   нечего (спросили владельца или это настоящий второй аккаунт).
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { adminTargets } from "../admin-route";
import {
  allowConflictAlert,
  buildXlinkPayload,
  linkClaimantToCodeOwner,
  resolveCodeClaim,
  type CodeOwner,
  type ConflictReason,
} from "../cross-platform-claim";
import {
  xlinkAdminNotice,
  xlinkConflictText,
  xlinkLinkedText,
  xlinkOwnerAskText,
  xlinkWaitingText,
} from "../cross-platform-notify";
import { escapeHtml, stripHtml, tgSend, vkSend } from "../notify";
import type { FlowPlatform, FlowScreen } from "./screen";

export type CodeClaimDb = Pick<PrismaClient, "user" | "wbOrder" | "wbCode" | "userIdentity" | "$transaction">;

/** Что сценарию нужно от канала. */
export interface CodeClaimChannel {
  platform: FlowPlatform;
  /** Человек в канале: tgId или vkId строкой. */
  subject: string;
  /** Имя из профиля канала — для новой строки покупателя и слияния. */
  name: string | null;
  /** Ник Telegram (у ВК нет): пишем в профиль после слияния. */
  username?: string | null;
  /** Как подписать предъявителя владельцу и админам. */
  label: string;
  show(screen: FlowScreen): Promise<void>;
  /** Второй аккаунт на той же площадке — предложить подключить его к заказу (`order-contacts`). */
  offerContacts(code: string): Promise<boolean>;
  /** TG: спорный код для кнопки «Оспорить» — обращение пойдёт про него, а не про последний заказ. */
  rememberClaimedCode?(code: string, denomination: number | null): void;
}

const BUTTON = "✅ Да, это я";

/** Спросить владельца кода там, где он есть: в TG или в ВК. */
export async function askCodeOwner(
  owner: CodeOwner,
  input: { code: string; claimantUserId: string; claimantLabel: string; from: FlowPlatform },
): Promise<void> {
  const text = xlinkOwnerAskText(input.code, escapeHtml(input.claimantLabel), input.from);
  const payload = buildXlinkPayload(input.code, input.claimantUserId);
  if (owner.tgId) {
    await tgSend(owner.tgId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: BUTTON, callback_data: payload }]] },
    });
    return;
  }
  if (owner.vkId) {
    await vkSend(owner.vkId, stripHtml(text), {
      keyboard: JSON.stringify({
        inline: true,
        buttons: [[{ action: { type: "text", label: BUTTON, payload: JSON.stringify({ command: payload }) }, color: "positive" }]],
      }),
    });
  }
}

/** Экран «это код другого аккаунта» — с поводом «Оспорить». */
function conflictScreen(): FlowScreen {
  return { text: xlinkConflictText(), support: { label: "💬 Оспорить — написать нам", reason: "code_claimed", hurdle: true } };
}

/**
 * Красный алерт админам — только про настоящий второй аккаунт и не чаще раза в
 * час по коду: тупик человек жмёт повторно. «Перешёл на вторую площадку» и
 * «спросили владельца» админам не шлём (15.11.2026) — решает владелец кода.
 */
function alertConflict(input: {
  code: string;
  denomination: number | null;
  ownerLabel: string;
  claimantLabel: string;
  platform: FlowPlatform;
  reason: ConflictReason;
}): void {
  if (!allowConflictAlert(input.code)) return;
  const text = xlinkAdminNotice({
    kind: "conflict",
    code: input.code,
    denomination: input.denomination,
    ownerLabel: escapeHtml(input.ownerLabel),
    claimantLabel: escapeHtml(input.claimantLabel),
    platform: input.platform,
    reason: input.reason,
  });
  void adminTargets("action", { loud: true })
    .then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, text, t.extra))))
    .catch(() => undefined);
}

export async function settleForeignCodeClaim(
  db: CodeClaimDb,
  ch: CodeClaimChannel,
  input: { code: string; denomination: number | null },
): Promise<"proceed" | "handled"> {
  const { code, denomination } = input;
  const tag = `[${ch.platform}] xlink`;
  const where = ch.platform === "TG" ? { tgId: ch.subject } : { vkId: ch.subject };
  const claimant = await db.user.findUnique({ where, select: { id: true } });
  const verdict = await resolveCodeClaim(db, {
    code,
    claimantUserId: claimant?.id ?? null,
    provider: ch.platform,
  });
  if (verdict.kind === "free" || verdict.kind === "mine") return "proceed";
  ch.rememberClaimedCode?.(code, denomination);

  const conflict = (reason: ConflictReason) =>
    alertConflict({ code, denomination, ownerLabel: verdict.ownerLabel, claimantLabel: ch.label, platform: ch.platform, reason });

  if (verdict.kind === "conflict") {
    // 🔗 Второй аккаунт на той же площадке (17.11.2026): склеить профили нельзя,
    // но подключить этот аккаунт к заказу — можно, если человек подтвердит.
    const offered = await ch.offerContacts(code).catch((error: unknown) => {
      console.warn(`[${ch.platform}] контакты заказа:`, error instanceof Error ? error.message : error);
      return false;
    });
    if (offered) return "handled";
    await ch.show(conflictScreen());
    conflict(verdict.reason);
    return "handled";
  }

  if (verdict.kind === "ask_owner") {
    // Владельцу нужно на что нажимать, поэтому предъявитель должен быть в базе
    // до вопроса — иначе подтверждать будет некого.
    const claimantUser = claimant ?? await db.user.create({
      data: ch.platform === "TG"
        ? { tgId: ch.subject, name: ch.name, username: ch.username ?? null }
        : { vkId: ch.subject, name: ch.name },
      select: { id: true },
    });
    await askCodeOwner(verdict.owner, {
      code,
      claimantUserId: claimantUser.id,
      claimantLabel: ch.label,
      from: ch.platform,
    }).catch((error: unknown) => console.warn(`${tag}: владельцу не ушло:`, error instanceof Error ? error.message : error));
    await ch.show({ text: xlinkWaitingText(), support: { label: "💬 Это мой заказ", reason: "code_claimed", hurdle: true } });
    return "handled";
  }

  // link_now: спросить некого — владельцу физически нельзя написать.
  try {
    await linkClaimantToCodeOwner(db, {
      ownerUserId: verdict.owner.id,
      provider: ch.platform,
      subject: ch.subject,
      name: ch.name,
      method: "gate-code-bearer",
    });
  } catch (error) {
    console.error(`${tag}: слияние не прошло:`, error instanceof Error ? error.message : error);
    await ch.show(conflictScreen());
    conflict("claimant_has_own_orders");
    return "handled";
  }
  if (ch.platform === "TG" && ch.username) {
    await db.user.updateMany({ where: { tgId: ch.subject }, data: { username: ch.username } }).catch(() => undefined);
  }
  // Владелец был на другой площадке — так и пишем: «заказ из ВК/TG подключён».
  const ownerElsewhere = ch.platform === "TG" ? (verdict.owner.vkId ? "VK" : null) : (verdict.owner.tgId ? "TG" : null);
  await ch.show({ text: xlinkLinkedText(code, ownerElsewhere) });
  return "proceed";
}
