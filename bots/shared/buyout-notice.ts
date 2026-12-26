/* ─────────────────────────────────────────────────────────────────────────────
   💸 «Выкуп подтверждён» — делать нечего (выкупал сам админ), поэтому с
   15.11.2026 это строка в суточной сводке. `ADMIN_DIGEST=off` возвращает
   отдельный увед. До 26.12.2026 сайт и бот держали по своей копии обоих.
   ───────────────────────────────────────────────────────────────────────── */

import { queueAdminDigest } from "./admin-digest";
import { sendAdminNotice, type NoticeArgs } from "./admin-notice";
import { escapeHtml } from "./notify";
import { orderRef } from "./notify-format";

export interface BuyoutDone {
  gamepassId: string;
  /** Сколько списал Roblox. */
  charged: number;
  /** Откуда выкупили: «TWA», «поиск», «бот». */
  from: string;
  wbCode?: string | null;
  amount?: number | null;
  /** С какого аккаунта. */
  account?: string | null;
  seller?: string | null;
  /** Остаток на аккаунте. */
  balance?: number | null;
}

const robux = (n: number) => `${n.toLocaleString("ru-RU")} R$`;

export function buyoutDigestLine(input: BuyoutDone): string {
  return [
    "✅ выкуп",
    input.wbCode ? `<code>${escapeHtml(input.wbCode)}</code>` : `пасс <code>${escapeHtml(input.gamepassId)}</code>`,
    input.amount ? robux(input.amount) : null,
    `−${robux(input.charged)}`,
    input.from,
  ].filter(Boolean).join(" · ");
}

export function buyoutNotice(input: BuyoutDone): NoticeArgs {
  return [{
    marker: "done",
    zone: "ВЫКУП",
    title: "выкуп подтверждён",
    lines: [
      orderRef({ code: input.wbCode, denomination: input.amount }, [
        `пасс <code>${escapeHtml(input.gamepassId)}</code>`,
        input.seller ? `продавец ${escapeHtml(input.seller)}` : null,
      ]),
      [
        `💸 Списано <b>${robux(input.charged)}</b>`,
        input.account ? `аккаунт ${escapeHtml(input.account)}` : null,
        input.balance != null && Number.isFinite(input.balance) ? `осталось ${robux(input.balance)}` : null,
        input.from,
      ].filter(Boolean).join(" · "),
    ],
  }, { code: input.wbCode }];
}

export async function noteBuyoutDone(db: Parameters<typeof queueAdminDigest>[0], input: BuyoutDone): Promise<void> {
  if (process.env.ADMIN_DIGEST === "off") await sendAdminNotice(...buyoutNotice(input));
  else await queueAdminDigest(db, buyoutDigestLine(input));
}
