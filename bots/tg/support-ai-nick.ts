/* Смена ника по просьбе покупателя.
   28.11.2026: воркер готовил карточку, ник менял админ кнопкой — и кнопка меняла
   только поле, оставляя пасс старого аккаунта (робуксы ушли бы ему).
   29.11.2026 (владелец, JDDR6UB): ник меняет сам воркер через `changeOrderNick`,
   админам — карточка-факт. Кнопки старых карточек работают через ту же операцию. */

import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { ADMIN_IDS } from "../shared/admin";
import { sendAdminNotice } from "../shared/admin-notice";
import { escapeHtml } from "../shared/notify";
import { orderRef, passRef } from "../shared/notify-format";
import { changeOrderNick, type NickChangeResult } from "../shared/order-nick-change";
import { appendToNotice } from "./notice-edit";

const STREAM = "nick-proposals";

interface NickProposal { id: string; orderId: string; wbCode: string; from: string | null; to: string; at: string; done?: string }

async function readAll(): Promise<NickProposal[]> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  return ((row?.metadata ?? {}) as { items?: NickProposal[] }).items ?? [];
}
async function writeAll(items: NickProposal[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const metadata = { items: items.slice(-200) } as any;
  await db.wbSyncCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, metadata }, update: { metadata } });
}

/**
 * Факт админам: воркер сменил ник. Делать ничего не нужно, но робуксы теперь
 * уйдут на другой аккаунт — поэтому не в сводку, а тихо в «Сделать», к карточке заказа.
 */
export async function notifyNickChanged(r: Extract<NickChangeResult, { kind: "changed" }>, wbCode: string, who: string, why: string): Promise<void> {
  await sendAdminNotice({
    marker: "progress",
    zone: "ПОДДЕРЖКА",
    title: "ник в заказе сменён",
    lines: [
      orderRef({ code: wbCode }, [escapeHtml(who)]),
      `✏️ <code>${escapeHtml(r.from ?? "—")}</code> → <code>${escapeHtml(r.to)}</code>`,
      r.detached && `${passRef(r.detached)} — пасс прежнего ника, снят${r.attachedPassIds.length ? "" : " — заказ снова ждёт пасс"}`,
      r.attachedPassIds.length > 0 && `${r.attachedPassIds.map(passRef).join(" + ")} — ${r.attachedPassIds.length > 1 ? "пассы нового ника, поставлены" : "пасс нового ника, поставлен"}: заказ в очереди`,
      why && `<blockquote>${escapeHtml(why.slice(0, 300))}</blockquote>`,
    ],
  }, { code: wbCode, topic: "action", loud: false });
}

const isAdmin = (id: number | undefined) => id !== undefined && ADMIN_IDS.map(String).includes(String(id));

export function registerNickProposals(bot: Telegraf): void {
  bot.action(/^nickch:(ok|no):(\w+)$/, async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.answerCbQuery("Только для админов").catch(() => undefined);
    const [, act, id] = ctx.match;
    const items = await readAll();
    const p = items.find((x) => x.id === id);
    if (!p || p.done) return ctx.answerCbQuery(p?.done ? "Уже решено" : "Устарело").catch(() => undefined);
    const who = ctx.from?.username ? `@${ctx.from.username}` : ctx.from?.first_name ?? "админ";
    let line = "❌ Отклонено";
    if (act === "ok") {
      const r = await changeOrderNick(db, { wbCode: p.wbCode, nick: p.to, actor: `админ ${who}` }).catch(() => null);
      line = !r ? "⚠️ Не получилось — Roblox или база не ответили"
        : r.kind === "changed" ? `✅ Ник сменён на ${r.to}${r.detached ? " · пасс старого ника снят" : ""}${r.attachedPassIds.length ? " · пасс нового ника поставлен" : ""}`
        : r.kind === "same" ? `Ник уже ${r.nick}`
        : r.kind === "locked" ? `⚠️ Заказ ${r.status} — ник не менял`
        : r.kind === "not_found" ? `⚠️ Ника ${r.nick} нет в Roblox`
        : "⚠️ Ник не менял";
    }
    p.done = `${act}:${who}`;
    await writeAll(items);
    await ctx.answerCbQuery(line.slice(0, 60)).catch(() => undefined);
    await appendToNotice(ctx, `${line} · ${who}`);
  });
}
