/* ─────────────────────────────────────────────────────────────────────────────
   Геймпасс, присланный в поддержку @RobloxBank_PA (17.11.2026).

   Владелец: «нужно сделать автоматическую привязку id gamepass, если её в
   саппорт кинут, чтобы вручную не привязывать».

   Покупатель (или аккаунт, подключённый к его заказу) присылает ссылку на пасс
   или голый ID. Если у него есть заказ, ждущий пасс, — проверяем пасс у Roblox
   теми же правилами, что для чата WB (`attachGamepassFromSupport`), ставим в
   заказ, отвечаем в чате и шлём обычную карточку выкупа с плашкой «пасс из
   поддержки». Неподходящий пасс: цену и «не в продаже» говорим покупателю сами,
   спорное (чужой ник, пасс уже в другом заказе) — только оператору.

   Админам (26.12.2026): принятый пасс — одна карточка выкупа (раньше рядом с
   ней падало второе сообщение о том же); то, что бот решил сам, — строкой в
   суточную сводку; громко — только когда решать человеку.
   ───────────────────────────────────────────────────────────────────────── */

import { db } from "../shared/db";
import { queueAdminDigest } from "../shared/admin-digest";
import { sendAdminNotice, type NoticeArgs } from "../shared/admin-notice";
import { escapeHtml } from "../shared/notify";
import { orderRef, passRef } from "../shared/notify-format";
import { needText } from "../shared/gamepass-plan";
import { attachGamepassFromSupport, findGamepassRefsInChatText, loadSplitParts, splitBatchText, splitProgressText, type SupportPassOutcome } from "../shared/wb-chat-gamepass";
import { pinPaOrdersNow } from "./pa-desk-worker";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Api = (method: string, payload: Record<string, unknown>) => Promise<any>;

/** Пасс в поддержку сам не встал, и клиенту ничего не сказали — решает человек. */
function passDecisionNotice(who: string, order: { wbCode: string; amount: number } | null, passes: string[]): NoticeArgs {
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "пасс из поддержки — решите сами",
    lines: [order ? orderRef({ code: order.wbCode, denomination: order.amount }, [who]) : who, ...passes, "Клиенту не отвечали"],
  }, { code: order?.wbCode }];
}

/** `true` — сообщение обработано (ответили покупателю). */
export async function attachPassFromSupport(api: Api, m: {
  connId: string; chatId: number; messageId: number; fromId: number; fromName: string; text: string;
}): Promise<boolean> {
  const ids = findGamepassRefsInChatText(m.text);
  if (!ids.length) return false;
  const gamepassId = ids[0];
  const user = await db.user.findUnique({ where: { tgId: String(m.fromId) }, select: { id: true } });
  if (!user) return false;
  const [own, linked] = await Promise.all([
    db.wbOrder.findMany({ where: { userId: user.id, status: "AWAITING_GAMEPASS" }, select: { id: true } }),
    db.orderContact.findMany({ where: { userId: user.id, removedAt: null, order: { status: "AWAITING_GAMEPASS" } }, select: { orderId: true } }),
  ]);
  const orderIds = [...own.map((o) => o.id), ...linked.map((l) => l.orderId)];
  if (!orderIds.length) return false;

  if (ids.length > 1) return attachManyFromSupport(api, m, orderIds, ids);
  const res = await attachGamepassFromSupport(db as never, { orderIds, gamepassId });
  const send = (text: string) => api("sendMessage", {
    business_connection_id: m.connId, chat_id: m.chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true },
  });
  const read = () => api("readBusinessMessage", { business_connection_id: m.connId, chat_id: m.chatId, message_id: m.messageId }).catch(() => undefined);
  const who = escapeHtml(m.fromName);

  if (res.kind === "partial") {
    await send(escapeHtml(splitProgressText(res.order.amount, res.parts)));
    await read();
    await queueAdminDigest(db, `🎟 <code>${escapeHtml(res.order.wbCode)}</code> · набор из поддержки: ${res.parts.map((p) => p.amount).join(" + ")}, осталось ${res.remaining} R$`);
    console.log(`[pa-gamepass] часть ${res.gamepassId} → ${res.order.wbCode}, осталось ${res.remaining}`);
    return true;
  }
  if (res.kind === "attached" && res.parts) {
    await send(
      `Все геймпассы приняты ✅ ${res.parts.map((p) => p.amount).join(" + ")} = ${res.order.amount} R$.\n\n` +
      `Заказ поставлен в очередь на выкуп на аккаунт <b>${escapeHtml(res.nick)}</b>. Как только выкупим — напишем.`,
    );
    await read();
    void pinPaOrdersNow(String(m.fromId)).catch(() => undefined);
    console.log(`[pa-gamepass] набор → ${res.order.wbCode}`);
    return true;
  }
  if (res.kind === "attached") {
    await send(
      `Геймпасс принят ✅\n\n${res.order.amount} R$ поставлены в очередь на выкуп на аккаунт <b>${escapeHtml(res.nick)}</b>. ` +
      `Как только выкупим — напишем.`,
    );
    await read();
    void pinPaOrdersNow(String(m.fromId)).catch(() => undefined);
    console.log(`[pa-gamepass] пасс ${res.gamepassId} → ${res.order.wbCode}`);
    return true;
  }
  if (res.kind === "rejected") {
    if (res.toBuyer && res.buyerText) {
      await send(escapeHtml(res.buyerText));
      await read();
    } else if (res.toBuyer) {
      await send(
        `Проверили геймпасс: ${escapeHtml(res.reason)}.\n\n` +
        `${needText(res.prices, (price) => `<b>${price}</b>`)}, ${res.prices.length > 1 ? "выставленные" : "выставленный"} на продажу, без региональных цен (Managed pricing выключен). ` +
        `Исправьте и пришлите ссылку ещё раз — проверим сразу.`,
      );
      await read();
    }
    if (res.toBuyer) await queueAdminDigest(db, `🎟 <code>${escapeHtml(res.order.wbCode)}</code> · пасс из поддержки не подошёл: ${escapeHtml(res.reason)} — клиенту сказали`);
    else await sendAdminNotice(...passDecisionNotice(who, res.order, [`${passRef(res.gamepassId)} — ${escapeHtml(res.reason)}`]));
    console.log(`[pa-gamepass] пасс ${res.gamepassId} отклонён: ${res.reason}`);
    return res.toBuyer;
  }
  if (res.why === "ambiguous") {
    await sendAdminNotice(...passDecisionNotice(who, null, [`${passRef(gamepassId)} — у клиента несколько заказов на этот номинал, выберите какой`]));
  }
  return false;
}

/**
 * Несколько пассов одним сообщением (28.11.2026): каждый проверяем, к набору —
 * копим, к обычному заказу — первый годный. Покупателю один ответ.
 */
async function attachManyFromSupport(api: Api, m: {
  connId: string; chatId: number; messageId: number; fromId: number; fromName: string; text: string;
}, orderIds: string[], ids: string[]): Promise<boolean> {
  const outcomes: SupportPassOutcome[] = [];
  for (const gamepassId of ids) {
    const r = await attachGamepassFromSupport(db as never, { orderIds, gamepassId });
    outcomes.push(r);
    if (r.kind === "attached") break;
  }
  const meaningful = outcomes.filter((o) => o.kind !== "skipped");
  if (!meaningful.length) return false;
  const order = (meaningful[0] as Exclude<SupportPassOutcome, { kind: "skipped" }>).order;
  const who = escapeHtml(m.fromName);
  const single = meaningful.find((o) => o.kind === "attached" && !o.parts);
  const text = single && single.kind === "attached"
    ? `Геймпасс принят ✅\n\n${order.amount} R$ поставлены в очередь на выкуп на аккаунт ${single.nick}. Как только выкупим — напишем.`
    : splitBatchText(order.amount, await loadSplitParts(db, order), meaningful);
  if (text) {
    await api("sendMessage", { business_connection_id: m.connId, chat_id: m.chatId, text: escapeHtml(text), parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    await api("readBusinessMessage", { business_connection_id: m.connId, chat_id: m.chatId, message_id: m.messageId }).catch(() => undefined);
  }
  const done = meaningful.some((o) => o.kind === "attached");
  // Заказ собран — о нём скажет карточка выкупа. Не собран: спорный пасс решает человек, остальное клиенту уже сказали.
  const unsaid = meaningful.flatMap((o) => (o.kind === "rejected" && !o.toBuyer ? [`${passRef(o.gamepassId)} — ${escapeHtml(o.reason)}`] : []));
  if (!done && unsaid.length) await sendAdminNotice(...passDecisionNotice(who, order, unsaid));
  else if (!done) await queueAdminDigest(db, `🎟 <code>${escapeHtml(order.wbCode)}</code> · из поддержки пассов: ${ids.length}, заказ ещё не собран — клиенту сказали`);
  if (done) void pinPaOrdersNow(String(m.fromId)).catch(() => undefined);
  return Boolean(text);
}
