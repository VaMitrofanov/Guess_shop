/* Смена ника по просьбе покупателя.
   28.11.2026: воркер готовил карточку, ник менял админ кнопкой — и кнопка меняла
   только поле, оставляя пасс старого аккаунта (робуксы ушли бы ему).
   29.11.2026 (владелец, JDDR6UB): ник меняет сам воркер через `changeOrderNick`,
   админам — карточка-факт. Кнопки старых карточек работают через ту же операцию. */

import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { ADMIN_IDS } from "../shared/admin";
import { escapeHtml } from "../shared/notify";
import { changeOrderNick, type NickChangeResult } from "../shared/order-nick-change";

const STREAM = "nick-proposals";
let botRef: Telegraf | null = null;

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

/** Карточка-факт админам: воркер сменил ник (без кнопок — делать ничего не нужно). */
export async function notifyNickChanged(r: Extract<NickChangeResult, { kind: "changed" }>, wbCode: string, who: string, why: string): Promise<void> {
  if (!botRef) return;
  const { card } = await import("./pa-ai");
  await card(botRef, [
    `✏️ <b>Ник в заказе сменён</b> · ${escapeHtml(wbCode)}`,
    `${escapeHtml(r.from ?? "—")} → <b>${escapeHtml(r.to)}</b> · ${escapeHtml(who)}`,
    r.detached ? `Пасс прежнего ника снят (${escapeHtml(r.detached)}) — заказ снова ждёт пасс.` : "",
    r.attachedPassId ? `На новом нике нашёлся пасс ${escapeHtml(r.attachedPassId)} — поставлен, заказ в очереди.` : "",
    why ? `🧾 ${escapeHtml(why.slice(0, 300))}` : "",
  ].filter(Boolean).join("\n"), undefined, "support", true);
}

const isAdmin = (id: number | undefined) => id !== undefined && ADMIN_IDS.map(String).includes(String(id));

export function registerNickProposals(bot: Telegraf): void {
  botRef = bot;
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
        : r.kind === "changed" ? `✅ Ник сменён на ${r.to}${r.detached ? " · пасс старого ника снят" : ""}${r.attachedPassId ? " · пасс нового ника поставлен" : ""}`
        : r.kind === "same" ? `Ник уже ${r.nick}`
        : r.kind === "locked" ? `⚠️ Заказ ${r.status} — ник не менял`
        : r.kind === "not_found" ? `⚠️ Ника ${r.nick} нет в Roblox`
        : "⚠️ Ник не менял";
    }
    p.done = `${act}:${who}`;
    await writeAll(items);
    await ctx.answerCbQuery(line.slice(0, 60)).catch(() => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const old = ((ctx.callbackQuery?.message as any)?.text ?? "") as string;
    await ctx.editMessageText(`${escapeHtml(old)}\n\n${escapeHtml(line)} · ${escapeHtml(who)}`, { parse_mode: "HTML" }).catch(() => undefined);
  });
}
