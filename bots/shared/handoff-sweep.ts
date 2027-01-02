/* ─────────────────────────────────────────────────────────────────────────────
   ⏳ Человек молчит 20 минут (27.12.2026). Раз в минуту смотрим, кто ещё ждёт
   (`handoff.ts`), и делаем одно из трёх:

   1. человек уже ответил — закрываем запись;
   2. отвечает ИИ — один раз, по свежей переписке и данным заказа;
   3. не смог, или решать должен человек, — админам карточка «клиент ждёт
      ответа». Она одна: следующее напоминание заменяет прошлое и звенит снова.

   Ночью (23:00–09:00 МСК) людей не дёргаем, а ИИ отвечает, пока вопрос свежий:
   как раз ночью человек и молчит чаще всего.

   Правило одно на бот TG, бот ВК и чат поддержки; канал даёт только `HandoffIo`.
   ───────────────────────────────────────────────────────────────────────── */

import { randomBytes } from "node:crypto";
import { adminTargetsForNotice, replyToRootFor } from "./admin-route";
import { db } from "./db";
import {
  HANDOFF_CHANNEL_RU, HUMAN_SILENT_MS, amendHandoff, closeHandoff, handoffButtons, loadHandoff, loadHandoffs, type Handoff, type HandoffChannel,
} from "./handoff";
import { tally } from "./jobs";
import { noticeMarkup } from "./notice-buttons";
import { escapeHtml, tgDelete, tgMessageId, tgSend } from "./notify";
import { formatAdminNotice, liveTime, orderRef, type AdminNotice } from "./notify-format";
import { orderThreadRoots } from "./order-thread";
import { CATEGORY_RU, HUMAN_ONLY_CATEGORIES } from "./pa-ai-support";
import { isNightMsk, nextMorningMsk } from "./quiet-hours";
import { unansweredLast, type SupportImage, type SupportTurn } from "./support-ai";
import { loadSupportCustomer } from "./support-ai-context";
import { askWorker } from "./support-ai-decide";
import { aiLogRecord, recallTurns } from "./support-ai-log";
import type { CardRef } from "./wb-ai-cards";

const HOUR = 60 * 60_000;
/** Когда напоминать, считая от вопроса. */
const REMIND_AFTER = [HUMAN_SILENT_MS, HOUR, 3 * HOUR, 8 * HOUR, 24 * HOUR, 48 * HOUR, 72 * HOUR];
/** Последнее напоминание ушло: запись ждёт только кнопки, строку уберёт `retention.ts`. */
const NO_MORE = 30 * 24 * HOUR;
/** Ночью ИИ отвечает только на свежее: через час клиент, скорее всего, спит. */
const NIGHT_FRESH_MS = HOUR;
/** Переписку не прочитать дольше этого — напоминаем вслепую. */
const BLIND_MS = 10 * 60_000;

export interface HandoffIo {
  /** ИИ в канале включён. */
  aiOn(): Promise<boolean>;
  /** Кто ответил клиенту после вопроса (`null` — никто) и сама переписка, если её видно. */
  look(peer: string, h: Handoff): Promise<{ answered: string | null; turns: SupportTurn[] | null }>;
  /** `false` или ошибка — до клиента не дошло. */
  send(peer: string, h: Handoff, text: string): Promise<boolean>;
  /** Скриншот к вопросу — по тому, что лежит в `Handoff.photo`. */
  photo?(ref: string): Promise<SupportImage | undefined>;
}

export const SILENCE_NOTE = "\nЧЕЛОВЕК НЕ ОТВЕТИЛ: этот вопрос передали коллеге, но он молчит, а покупатель ждёт. Ответь сам (action=\"reply\") по данным выше: что сейчас с заказом и что сделать покупателю. Он ничего не спросил, а только поблагодарил или согласился подождать — action=\"ignore\". Про коллегу и передачу не пиши, за задержку не извиняйся. Снова передать (action=\"escalate\") можно только деньги не через WB, прямую покупку и угрозы.";

const warn = (what: string) => (error: unknown) => {
  console.warn(`[handoff] ${what}:`, error instanceof Error ? error.message : error);
  return null;
};

/** Один проход по каналу. Строка — что сделали, для журнала задач. */
export async function sweepHandoffs(channel: HandoffChannel, io: HandoffIo, now = Date.now()): Promise<string | null> {
  const done = { "ответил ИИ": 0, "ответил человек": 0, "напомнили": 0 };
  for (const { peer, h } of await loadHandoffs(db, channel)) {
    if (h.nextAt > now) continue;
    const what = await step(channel, io, peer, h, now).catch(warn(`${channel}:${peer}`));
    if (what) done[what]++;
  }
  return tally(done);
}

async function step(channel: HandoffChannel, io: HandoffIo, peer: string, h: Handoff, now: number): Promise<"ответил ИИ" | "ответил человек" | "напомнили" | null> {
  const seen = await io.look(peer, h).catch(warn(`переписка ${channel}:${peer}`));
  if (seen?.answered) {
    await closeHandoff(db, channel, peer, { by: seen.answered });
    return "ответил человек";
  }
  if (!seen && now - h.nextAt < BLIND_MS) return null;

  const night = isNightMsk(now);
  const mayTry = !h.humanOnly && !(h.triedAt && h.triedAt >= h.saidAt) && (!night || now - h.saidAt < NIGHT_FRESH_MS);
  let waiting = h;
  if (seen && mayTry && await io.aiOn()) {
    const out = await answerForHuman(channel, io, peer, h, seen.turns, now);
    if (out === "ответил") return "ответил ИИ";
    if (out === "поздно") return null;
    waiting = out;
  }
  if (night) {
    await amendHandoff(db, channel, peer, { nextAt: nextMorningMsk(now) });
    return null;
  }
  return await remind(channel, peer, waiting, now) ? "напомнили" : null;
}

/** ИИ отвечает вместо человека. Не смог — вернёт запись с новым черновиком; «поздно» — ответил человек или клиент дописал. */
async function answerForHuman(
  channel: HandoffChannel, io: HandoffIo, peer: string, h: Handoff, turns: SupportTurn[] | null, now: number,
): Promise<Handoff | "ответил" | "поздно"> {
  const same = (current: Handoff | null) => current?.saidAt === h.saidAt;
  // Отметка — до ответа: упадём посередине — второй раз клиенту не напишем.
  if (!await amendHandoff(db, channel, peer, { triedAt: now }, same)) return "поздно";

  const prefix = channel === "vk_bot" ? "vk" : "tg";
  const user = await db.user.findUnique({ where: prefix === "vk" ? { vkId: peer } : { tgId: peer }, select: { id: true, name: true } }).catch(() => null);
  const customer = await loadSupportCustomer(db, { userId: user?.id, name: user?.name ?? null, history: true });
  const talk: SupportTurn[] = turns?.length ? turns : await recallTurns(db, channel, `${prefix}:${peer}`, 24 * HOUR);
  const answer = await askWorker({
    channel, customer, text: h.question, notes: [SILENCE_NOTE],
    turns: unansweredLast(talk, [{ role: "user", text: h.question }]),
    writableCodes: customer.ownedCodes,
    image: h.photo ? await io.photo?.(h.photo) : undefined,
  });
  const d = answer === "out_of_money" ? null : answer;

  if (d && d.action !== "escalate") {
    if (!same(await loadHandoff(db, channel, peer))) return "поздно";
    if (d.action === "ignore") {
      // Не `ai`: ответа не было, и на следующий вопрос ИИ ещё вправе ответить.
      await closeHandoff(db, channel, peer, { by: "ИИ", text: "ответ не нужен" });
      return "ответил";
    }
    if (await io.send(peer, h, d.reply).catch(warn(`ответ ${channel}:${peer}`))) {
      await closeHandoff(db, channel, peer, { by: "ИИ", text: d.reply, ai: true });
      void aiLogRecord(db, {
        channel, mode: "on", peerKey: `${prefix}:${peer}`, action: "reply", category: d.category, orderCode: h.code ?? null,
        question: h.question, answer: d.reply, summary: `Человек молчал ${Math.round((now - h.at) / 60_000)} мин — ответил ИИ`, tone: d.tone ?? null,
      });
      return "ответил";
    }
  }
  const draft = d?.draft || d?.reply;
  return await amendHandoff(db, channel, peer, {
    ...(d ? { topic: CATEGORY_RU[d.category], humanOnly: HUMAN_ONLY_CATEGORIES.has(d.category) } : {}),
    ...(draft ? { draft, draftId: randomBytes(4).toString("hex") } : {}),
  }) ?? "поздно";
}

async function remind(channel: HandoffChannel, peer: string, h: Handoff, now: number): Promise<boolean> {
  // Срок следующего — до отправки: иначе сбой Telegram слал бы карточку каждую минуту.
  const nextAt = REMIND_AFTER.map((ms) => h.at + ms).find((at) => at > now) ?? now + NO_MORE;
  if (!await amendHandoff(db, channel, peer, { nextAt })) return false;
  const notice: AdminNotice = {
    marker: "action", zone: "ПОДДЕРЖКА", title: `клиент ждёт ответа · ${HANDOFF_CHANNEL_RU[channel]}`,
    lines: [
      orderRef({ code: h.code, denomination: h.amount }, [h.who]),
      `⏳ Написал ${liveTime(new Date(h.at))}`,
      `💬 «${escapeHtml(h.question.slice(-600))}»`,
      // Подписи этапов бывают со своим значком — второй рядом с 📍 ни к чему.
      `📍 ${escapeHtml(h.topic.replace(/^[^\p{L}\d]+/u, ""))}`,
      h.draft ? `<blockquote expandable>🤖 ${escapeHtml(h.draft.slice(0, 1200))}</blockquote>` : null,
    ],
  };
  const [targets, roots] = await Promise.all([adminTargetsForNotice(notice), orderThreadRoots(db, h.code)]);
  await Promise.all(h.cards.map((card) => tgDelete(card.c, card.m)));
  const cards: CardRef[] = [];
  for (const target of targets) {
    const sent = await tgSend(target.chatId, formatAdminNotice(notice), {
      parse_mode: "HTML", ...noticeMarkup(h.code, handoffButtons(channel, peer, h)), ...replyToRootFor(roots, target), ...target.extra,
    });
    const id = tgMessageId(sent);
    if (id !== null) cards.push({ c: String(target.chatId), m: id });
  }
  // Пока слали, клиенту ответили — карточка уже ни к чему.
  if (!await amendHandoff(db, channel, peer, { cards })) await Promise.all(cards.map((card) => tgDelete(card.c, card.m)));
  return cards.length > 0;
}
