/* ─────────────────────────────────────────────────────────────────────────────
   @RobloxBankBot как «секретарь» аккаунта поддержки @RobloxBank_PA (12.11.2026).

   Telegram Business присылает боту `business_message` — сообщения из личных
   чатов аккаунта (и входящие, и те, что пишет оператор). Telegraf 4.16 таких
   обновлений не знает, поэтому разбираем их сырыми, до остальных обработчиков,
   и дальше не пропускаем: обычные ветки бота отвечать в чужие чаты не должны.

   Сообщение клиента идёт по порядку, пока кто-то его не возьмёт:
   1. геймпасс → в заказ (`pa-gamepass.ts`);
   2. ключ Roblox → создаём пасс (`pa-key.ts`);
   3. код, ник или скриншот чужого аккаунта → привязка заказа (`order-contacts-tg.ts`);
   4. менеджер писал в чат последние 10 минут → молчим, идёт живой разговор;
   5. ИИ (`pa-ai.ts`): одним ответом на всю серию сообщений, через 15 секунд
      после последнего; ИИ выключен или не ответил — шаблон «где мой заказ».
   Всё это — в очереди чата (`pa-queue.ts`), бот тем временем отвечает остальным.
   Выключатель — `PA_BUSINESS_REPLY=off`.
   ───────────────────────────────────────────────────────────────────────── */

import { registerAiTeacher } from "./ai-teacher";
import { registerNickProposals } from "./support-ai-nick";
import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { maskPastedKey } from "../shared/key-extract";
import { isRepeatEtaQuestion } from "../shared/robux-eta";
import { paBotRedirectReply } from "../shared/pa-business-reply";
import { ignoreNeedsSecondLook } from "../shared/pa-ai-support";
import { Bursts } from "../shared/support-ai";
import { managerWroteAt, noteManagerWrote } from "./manager-on-line";
import { closeHandoff } from "../shared/handoff";
import { registerHostingActions } from "./admin/hub-system";
import { registerHandoffActions } from "./handoff-tg";
import { handleWithAi, handledDuringHandoff, operatorReplied, paAiMode, registerPaAiAdmin, rememberOperatorTurn, rememberTurn, takeAccountEcho, type PaIncoming } from "./pa-ai";
import { acceptKeyFromSupport } from "./pa-key";
import { chatsIdle, inChatOrder } from "./pa-queue";
import { registerPaGroup } from "./pa-group";
import { registerReleaseNotes } from "./release-notes";
import { registerWatchList } from "./watch-list";
import { registerWbReply } from "./wb-reply";
import { registerWbReviewCards } from "./wb-review-cards";
import { registerAiJudge } from "./ai-judge";
import { registerCodesIssueReply } from "./codes-issue-reply";
import { registerNoticeStatsReport } from "./notice-stats-report";
import { OPERATOR_LINK_RE, offerFromSupport, operatorLinkCommand, registerOrderContactActions } from "./order-contacts-tg";
import { attachPassFromSupport } from "./pa-gamepass";
import { setPaRatingSender } from "./pa-desk-worker";
import { isDeskNoise } from "../shared/pa-desk";
import { RATING_KEYBOARD, RATING_TEXT, ratingThanks, recordRatingVote } from "../shared/pa-rating";
import { CODE_VIAS } from "../shared/order-contacts";

/**
 * Сколько ИИ молчит после реплики менеджера. 30.11.2026: 30 → 10 мин (HWCNGCD —
 * менеджер ответил раз и ушёл, клиент полчаса ждал). ИИ теперь видит реплики
 * менеджера и не спорит с ними, так что подхватывать разговор можно раньше.
 */
const OPERATOR_QUIET_MS = 10 * 60_000;

/** Подключение → id владельца аккаунта (оператор = он). */
const ownerOf = new Map<string, Promise<number | null>>();

/** Сообщения, на которые ответит ИИ: ждём, пока человек допишет. */
const questions = new Bursts<PaIncoming>();
/** Бот останавливают — ответить на то, что ждёт. */
export async function flushPaQuestions(): Promise<void> {
  await questions.flush();
  await chatsIdle();
}

/** Вступление к тому, что человек прислал следом («вот ссылка», «мой ник») — отдельного ответа не ждёт. */
const INTRO_RE = /^(?!.*(?<!\p{L})(?:не|нет)(?!\p{L}))(?:вот|держите|ловите|мо[йяё]|ссылка|ключ|код|ник|пасс|готово|сделал[аи]?|создал[аи]?|отправля\p{L}+|присыла\p{L}+)(?!\p{L})[^?]{0,40}$/iu;
export const needsOwnAnswer = (text: string) => ignoreNeedsSecondLook(text) && !INTRO_RE.test(text.trim());

/**
 * 🪪 Профиль каждому, кто написал в поддержку (17.11.2026).
 *
 * У многих покупателей нет @username («Ви💗чка»): найти их потом можно только
 * по числовому Telegram ID, а он приходил нам лишь в самом сообщении и нигде не
 * оставался. Теперь первое же сообщение в @RobloxBank_PA заводит профиль
 * (`User.tgId` + имя), а смена @username подхватывается. Заказов это не создаёт;
 * воркер разметки обращается с профилем без заказов так же, как с «нет в базе».
 * Реферальное правило «не новый» с этого дня смотрит на заказы, а не на дату
 * профиля (`src/lib/codes/referral.ts`).
 */
const profiled = new Set<string>();
/** Последнее подключение Business — по нему бот пишет в чаты аккаунта по своей инициативе (оценка). */
let lastConnId: string | null = null;
async function ensurePaProfile(from: BusinessMessage["from"]): Promise<void> {
  if (!from?.id || from.is_bot) return;
  const tgId = String(from.id);
  if (profiled.has(tgId)) return;
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ").trim() || null;
  const row = await db.user.findUnique({ where: { tgId }, select: { id: true, username: true } });
  if (!row) {
    await db.user.create({ data: { tgId, name, username: from.username ?? null } }).catch(() => undefined);
    console.log("[pa-business] новый профиль из поддержки");
  } else if (from.username && row.username !== from.username) {
    await db.user.update({ where: { id: row.id }, data: { username: from.username } }).catch(() => undefined);
  }
  profiled.add(tgId);
  if (profiled.size > 20_000) profiled.clear();
}

interface BusinessMessage {
  business_connection_id: string;
  message_id: number;
  chat: { id: number; first_name?: string; last_name?: string; username?: string };
  from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id?: string }>;
  document?: unknown;
  video?: unknown;
  voice?: unknown;
  sender_business_bot?: { id: number };
  /** Автоответ Telegram Business («нет на месте», приветствие) — его шлёт не человек. */
  is_from_offline?: boolean;
  /** Служебное «закрепил сообщение» — без текста. */
  pinned_message?: unknown;
}

export function paBusinessReplyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PA_BUSINESS_REPLY ?? "").trim().toLowerCase() !== "off";
}

export function registerPaBusiness(bot: Telegraf): void {
  // Команды беседы админов и кнопки карточек ИИ-поддержки — раньше общих обработчиков.
  registerPaAiAdmin(bot);
  registerHandoffActions(bot);
  registerHostingActions(bot);
  registerAiTeacher(bot);
  registerNickProposals(bot);
  registerAiJudge(bot);
  // 🔗 Контакты заказа (17.11.2026): «да / не мой / убрать» — и из чата
  // поддержки, и из бота, и у владельца. До защиты беседы админов.
  registerOrderContactActions(bot);
  // Тема «Апдейты» + публикация клиентам по кнопке (14.11.2026). ДО защиты
  // беседы: она пропускает нажатия кнопок только из «Уведов», а «Апдейты»
  // живут в беседе админов — «Опубликовать» молча отбрасывалось (15.11.2026).
  // Права проверяет сам обработчик (только ADMIN_IDS).
  registerReleaseNotes(bot);
  // 👁 «Под наблюдением» (15.11.2026): /watch, /unwatch, /watchlist — тоже до защиты беседы.
  registerWatchList(bot);
  // 💬 Ответ в чат WB из Telegram и ☀️ утренняя сводка WB (15.11.2026) — до беседы админов.
  registerCodesIssueReply(bot);
  registerWbReply(bot);
  registerWbReviewCards(bot);
  registerNoticeStatsReport(bot);
  // Беседа админов: защита от ответов в группе, ассистент, темы, сводка.
  registerPaGroup(bot);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api = (method: string, payload: Record<string, unknown>) => (bot.telegram as any).callApi(method, payload);

  // ⭐ Тихая оценка поддержки (17.11.2026): воркер решает «когда», бот — отправляет.
  setPaRatingSender(async (tgId: string) => {
    if (!lastConnId) return false;
    try {
      await api("sendMessage", {
        business_connection_id: lastConnId, chat_id: Number(tgId), text: RATING_TEXT,
        disable_notification: true, reply_markup: { inline_keyboard: RATING_KEYBOARD },
      });
      return true;
    } catch (error) {
      console.warn(`[pa-rating] вопрос не ушёл: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  });
  bot.action(/^pr:(up|dn)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cq = ctx.callbackQuery as any;
    const vote = cq?.data === "pr:up" ? "up" : "down";
    const msg = cq?.message;
    await recordRatingVote(db, vote).catch(() => undefined);
    if (msg?.message_id) {
      await api("editMessageText", {
        ...(msg.business_connection_id ? { business_connection_id: msg.business_connection_id } : {}),
        chat_id: msg.chat?.id, message_id: msg.message_id, text: ratingThanks(vote),
      }).catch(() => undefined);
    }
    console.log(`[pa-rating] оценка ${vote === "up" ? "👍" : "👎"}`);
  });

  function ownerId(connId: string): Promise<number | null> {
    const known = ownerOf.get(connId);
    if (known) return known;
    // Помним сам запрос: первая пачка сообщений спросит один раз и не перепутает порядок.
    const asked = api("getBusinessConnection", { business_connection_id: connId }).then(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (conn: any) => {
        const id = Number(conn?.user?.id) || null;
        if (id) console.log(`[pa-business] подключение: аккаунт ${id}, ответы ${conn?.rights?.can_reply ? "разрешены" : "ЗАПРЕЩЕНЫ"}, enabled=${conn?.is_enabled}`);
        else ownerOf.delete(connId);
        return id;
      },
      (error: unknown) => {
        ownerOf.delete(connId);
        console.warn(`[pa-business] getBusinessConnection: ${error instanceof Error ? error.message : error}`);
        return null;
      },
    );
    ownerOf.set(connId, asked);
    return asked;
  }

  const failed = <T,>(who: string, result: T) => (error: unknown): T => {
    console.warn(`[${who}] ${error instanceof Error ? error.message : error}`);
    return result;
  };

  /** Пишет сам аккаунт (менеджер) или бот от его имени — это не вопрос. */
  function fromAccount(msg: BusinessMessage): void {
    if (msg.sender_business_bot) return;
    const chatId = msg.chat.id;
    // 🔗 `/привязать [код|ник]` — оператор просит бота подключить клиента к
    // заказу (17.11.2026). Команду бот удаляет, клиенту уходит вопрос с кнопками.
    const linkCmd = (msg.text ?? "").trim().match(OPERATOR_LINK_RE);
    if (linkCmd) {
      void operatorLinkCommand(bot, api, {
        connId: msg.business_connection_id, chatId, messageId: msg.message_id,
        customer: { id: chatId, first_name: msg.chat.first_name, last_name: msg.chat.last_name, username: msg.chat.username },
        arg: linkCmd[1] ?? "",
      }).catch(failed("order-contacts: /привязать", undefined));
      return;
    }
    // 📌 Закреп заказа, «закрепил сообщение» и автоответ Telegram «нет на месте» —
    // не живой ответ оператора (14.12.2026, AYCJDZJ): раньше автоответ включал
    // «менеджер на связи» — ИИ молчал 10 минут, а пара «вопрос → автоответ»
    // уходила в обучение как ответ оператора. Ответ ИИ, ушедший запасным путём
    // от аккаунта (`deliverReply`), — тоже не оператор.
    if (isDeskNoise({ out: true, text: msg.text ?? null, auto: msg.is_from_offline, service: Boolean(msg.pinned_message) })
      || takeAccountEcho(chatId, msg.text)) return;
    const text = (msg.text ?? msg.caption ?? "").trim();
    questions.cancel(String(chatId));
    noteManagerWrote(chatId);
    operatorReplied(chatId, text);
    rememberOperatorTurn(chatId, text);
  }

  /** Сообщение клиента. Порядок шагов — в шапке файла. */
  async function fromCustomer(msg: BusinessMessage): Promise<void> {
    const at = Date.now();
    await ensurePaProfile(msg.from).catch(() => undefined);
    if (!paBusinessReplyEnabled()) return;
    const chatId = msg.chat.id;
    const fromName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || "Покупатель";
    const m = { connId: msg.business_connection_id, chatId, messageId: msg.message_id, fromId: msg.from?.id ?? 0, fromName };
    const text = (msg.text ?? msg.caption ?? "").trim();
    const photoFileId = msg.photo?.[msg.photo.length - 1]?.file_id ?? null;

    /** Разобрал не ИИ: разговор запомнить, старый черновик снять, вступления не переспрашивать. */
    const handledHere = async (said: string, what: string, reply?: string) => {
      rememberTurn(chatId, "user", said);
      if (reply) rememberTurn(chatId, "assistant", reply);
      for (const waiting of questions.cancel(String(chatId))) if (needsOwnAnswer(waiting.text)) ask(waiting);
      await handledDuringHandoff(chatId, said, what).catch(failed("pa-ai: чат у человека", undefined));
    };

    if (text) {
      // 🎟 Пасс в поддержку → сам в заказ, если заказ ждёт пасс (17.11.2026).
      if (await attachPassFromSupport(api, { ...m, text }).catch(failed("pa-gamepass", false))) {
        return handledHere(text, "Бот сам принял геймпасс в заказ");
      }
      const keyReply = await acceptKeyFromSupport(api, { ...m, text }).catch(failed("pa-key", null));
      if (keyReply) return handledHere(maskPastedKey(text), "Бот сам разобрал присланный ключ Roblox", keyReply);
    }
    if (text || photoFileId) {
      // 🔗 Назвал заказ, оформленный с другого аккаунта (код, ссылка, пасс, ник,
      // скриншот) — спрашиваем, добавить ли этот аккаунт к заказу (17.11.2026).
      // Раньше живого разговора: это не болтовня, а действие, и оператору тоже
      // удобнее, когда заказ уже привязан к чату.
      const offered = await offerFromSupport(bot, api, {
        connId: m.connId, chatId, messageId: m.messageId, text, photoFileId,
        from: { id: m.fromId, first_name: msg.from?.first_name, last_name: msg.from?.last_name, username: msg.from?.username },
      }).catch(failed("order-contacts", false));
      if (offered) return handledHere(text || "[скриншот с кодом заказа]", "Бот сам ответил по присланному коду/нику (привязка заказа)");
    }

    const said = text || (photoFileId ? "[прислал скриншот]" : msg.document || msg.video || msg.voice ? "[прислал файл без текста]" : "");
    if (!said) return;
    rememberTurn(chatId, "user", said);
    if (at - managerWroteAt(chatId) < OPERATOR_QUIET_MS) return;

    const question: PaIncoming = { ...m, username: msg.from?.username ?? null, text: said, photoFileId, at };
    const mode = await paAiMode();
    // С включённым ИИ (on) шаблон не перехватывает: «в Pending ничего нет» —
    // жалоба, а не вопрос статуса, и ИИ видит заказ (26.11.2026).
    if (mode !== "on" && await answerByTemplate(question)) return;
    if (mode !== "off") ask(question);
  }

  function ask(question: PaIncoming): void {
    const { chatId } = question;
    questions.add(String(chatId), question, (burst) => inChatOrder(chatId, async () => {
      // Дописал, пока серия ждала своей очереди, — отвечаем сразу и на это.
      const all = [...burst, ...questions.cancel(String(chatId))];
      if (await handleWithAi(bot, all).catch(failed("pa-ai", false))) return;
      const last = all[all.length - 1];
      await answerByTemplate({ ...last, text: all.map((q) => q.text).join("\n") });
    }));
  }

  /**
   * «Где заказ / где Robux» без ИИ: короткий ответ по этапу и ссылка на карточку
   * в боте (15.11.2026). Заморозка, ошибка, несколько живых заказов — не отвечаем,
   * разберёт человек. Тот же вопрос второй раз за 10 минут — молчим.
   */
  async function answerByTemplate(q: PaIncoming): Promise<boolean> {
    const buyer = await db.user.findUnique({ where: { tgId: String(q.fromId) }, select: { id: true } });
    const orders = buyer
      ? await db.wbOrder.findMany({
          where: { OR: [{ userId: buyer.id }, { contacts: { some: { userId: buyer.id, removedAt: null, via: { in: CODE_VIAS } } } }] },
          orderBy: { createdAt: "desc" }, take: 10,
          select: { wbCode: true, amount: true, status: true, createdAt: true, completedAt: true, heldAt: true },
        })
      : [];
    const reply = paBotRedirectReply(q.text, orders);
    if (!reply || isRepeatEtaQuestion(`pa:${q.fromId}`)) return false;
    const chat = { business_connection_id: q.connId, chat_id: q.chatId };
    await api("sendMessage", { ...chat, text: reply, link_preview_options: { is_disabled: true } });
    await api("readBusinessMessage", { ...chat, message_id: q.messageId }).catch(() => undefined);
    rememberTurn(q.chatId, "assistant", reply);
    await closeHandoff(db, "tg_pa", String(q.chatId), { by: "бот, готовым ответом", text: reply }).catch(failed("pa-ai: ждущий не закрыт", false));
    console.log(`[pa-business] ответили шаблоном (${orders[0]?.wbCode ?? "?"})`);
    return true;
  }

  bot.use(async (ctx, next) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = ctx.update as any;
    if (update.business_connection) {
      const c = update.business_connection;
      if (c?.id && c?.user?.id) ownerOf.set(c.id, Promise.resolve(Number(c.user.id)));
      if (c?.id && c?.is_enabled !== false) lastConnId = c.id;
      console.log(`[pa-business] подключение обновлено: enabled=${c?.is_enabled}, ответы ${c?.rights?.can_reply ? "разрешены" : "запрещены"}`);
      return;
    }
    if (update.edited_business_message || update.deleted_business_messages) return;
    const msg: BusinessMessage | undefined = update.business_message;
    if (!msg) return next();
    lastConnId = msg.business_connection_id;
    const owner = await ownerId(msg.business_connection_id);
    if (msg.sender_business_bot || (owner && msg.from?.id === owner)) fromAccount(msg);
    // Не ждём: пока чат разбирается, бот отвечает остальным.
    else void inChatOrder(msg.chat.id, () => fromCustomer(msg));
  });
}
