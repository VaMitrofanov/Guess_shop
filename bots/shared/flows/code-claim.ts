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
import { sendAdminNotice } from "../admin-notice";
import {
  allowConflictAlert,
  buildXlinkPayload,
  linkClaimantToCodeOwner,
  resolveCodeClaim,
  type CodeOwner,
  type ConflictReason,
} from "../cross-platform-claim";
import { sendClientScreen } from "../client-screen";
import { xlinkConflictNotice } from "../cross-platform-notify";
import { escapeHtml } from "../notify";
import type { FlowPlatform, FlowScreen } from "./screen";
import { codeConflictScreen, codeFoundScreen, codeOwnerAskScreen, codeWaitsOwnerScreen } from "./second-account";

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

/** Спросить владельца кода там, где он есть: в TG, не дошло — в ВК. */
export async function askCodeOwner(
  owner: CodeOwner,
  input: { code: string; claimantUserId: string; claimantLabel: string; from: FlowPlatform },
): Promise<void> {
  await sendClientScreen(owner, codeOwnerAskScreen({
    code: input.code, claimant: input.claimantLabel, from: input.from,
    yes: buildXlinkPayload(input.code, input.claimantUserId),
  }));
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
  void sendAdminNotice(xlinkConflictNotice({
    ...input,
    ownerLabel: escapeHtml(input.ownerLabel),
    claimantLabel: escapeHtml(input.claimantLabel),
  }), { code: input.code });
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
    await ch.show(codeConflictScreen());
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
    await ch.show(codeWaitsOwnerScreen());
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
    await ch.show(codeConflictScreen());
    conflict("claimant_has_own_orders");
    return "handled";
  }
  if (ch.platform === "TG" && ch.username) {
    await db.user.updateMany({ where: { tgId: ch.subject }, data: { username: ch.username } }).catch(() => undefined);
  }
  // Владелец был на другой площадке — так и пишем: «заказ из ВК/TG подключён».
  const ownerElsewhere = ch.platform === "TG" ? (verdict.owner.vkId ? "VK" : null) : (verdict.owner.tgId ? "TG" : null);
  await ch.show(codeFoundScreen({ code, from: ownerElsewhere }));
  return "proceed";
}
