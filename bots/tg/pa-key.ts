/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ Roblox, присланный в поддержку @RobloxBank_PA.

   Менеджеры и ИИ просят ключ прямо в этом чате, а принять его здесь было некому:
   сообщение уходило модели, она отвечала «ключ получили, создаём», и ключ
   терялся.

   Сценарий тот же, что в чате WB (`applyKeyInChat`): заказ ждёт пасс — создаём
   его сразу; не вышло — ключ откладываем и говорим, что поправить. Заказа нет —
   сохраняем ключ на клиента, он применится сам (`parked-key.ts`). Если ключ не
   сработал, а с клиентом сейчас говорит менеджер, клиенту — коротко, разбор —
   менеджеру (`key-quiet.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import { sendAdminNotice, type NoticeArgs } from "../shared/admin-notice";
import { classifyBuyerInput } from "../shared/buyer-step";
import { db } from "../shared/db";
import { gamepassAutocreateEnabled } from "../shared/gamepass-autocreate-flag";
import { brokenKeyOf, brokenKeyText, brokenKeyTitle, pastedKeyOrRaw } from "../shared/key-extract";
import { checkKeyWithoutOrder, keyNoOrderBuyerText, NO_ORDER_PARK_REASON, NO_ORDER_WAYS_SUPPORT } from "../shared/key-no-order";
import { keyNoOrderNotice, quietKeyNotice } from "../shared/key-notices";
import { quietKeyBuyerText } from "../shared/key-quiet";
import { isOrderHeld } from "../shared/held-order-notice";
import { escapeHtml } from "../shared/notify";
import { CODE_VIAS } from "../shared/order-contacts";
import { keyResultLabel } from "../shared/order-key-view";
import { ACTIVE_ORDER_STATUSES, PROBLEM_ORDER_STATUSES, inGroup } from "../shared/order-status";
import { KEY_ORDER_SELECT, nickForKey, orderTakesParkedKey, parkRobloxKey } from "../shared/parked-key";
import { keyOwnerName, verifyGamePassKeyBridgeFirst } from "../shared/roblox";
import { robloxApiKeyKnown } from "../shared/roblox-api-key-store";
import { WB_KEY_MARK, applyKeyInChat, wbKeyTexts } from "../shared/wb-chat-key";
import { managerActiveTg } from "./manager-on-line";
import { pinPaOrdersNow } from "./pa-desk-worker";

type Api = (method: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface SupportKeyMessage {
  connId: string;
  chatId: number;
  messageId: number;
  fromId: number;
  fromName: string;
  text: string;
}

/** Больше заказов за один ключ не берём: каждый пасс Roblox создаёт десятки секунд. */
const MAX_ORDERS = 5;
/** «Печатает…» гаснет через 5 секунд. */
const TYPING_EVERY_MS = 4_500;

/** Что ответить клиенту; `trouble` — ключ не сработал, это увед для менеджера. */
interface KeyReply {
  text: string;
  outcome: string;
  trouble?: NoticeArgs;
}

/**
 * Принять ключ из чата поддержки. Возвращает ответ, который ушёл клиенту, или
 * `null` — это не ключ, сообщение разбирают дальше.
 */
export async function acceptKeyFromSupport(api: Api, m: SupportKeyMessage): Promise<string | null> {
  if (!gamepassAutocreateEnabled() || classifyBuyerInput(m.text).kind !== "api_key") return null;
  const chat = { business_connection_id: m.connId, chat_id: m.chatId };
  await api("readBusinessMessage", { ...chat, message_id: m.messageId }).catch(() => undefined);
  const typing = () => void api("sendChatAction", { ...chat, action: "typing" }).catch(() => undefined);
  typing();
  const timer = setInterval(typing, TYPING_EVERY_MS);
  try {
    // Переписку ради «менеджер на связи» читаем, пока создаётся пасс.
    const managerOnLine = managerActiveTg(m.fromId);
    const reply = await replyToKey(m, managerOnLine);
    const quiet = Boolean(reply.trouble) && await managerOnLine;
    const text = quiet ? quietKeyBuyerText("pa") : reply.text;
    await api("sendMessage", { ...chat, text: escapeHtml(text), parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    if (quiet) await sendAdminNotice(...reply.trouble!);
    console.log(`[pa-key] ${reply.outcome}${quiet ? " (ведёт менеджер)" : ""}`);
    return text;
  } finally {
    clearInterval(timer);
  }
}

async function replyToKey(m: SupportKeyMessage, managerOnLine: Promise<boolean>): Promise<KeyReply> {
  const trouble = (input: KeyTrouble) => quietKeyNotice({ via: "tg-pa", buyer: m.fromName, ...input });

  const broken = brokenKeyOf(m.text);
  if (broken) {
    const text = brokenKeyText(broken);
    return { outcome: broken, text: `${WB_KEY_MARK}${text}`, trouble: trouble({ title: brokenKeyTitle(broken), text }) };
  }

  const key = pastedKeyOrRaw(m.text);
  const [user, owner] = await Promise.all([
    db.user.findUnique({ where: { tgId: String(m.fromId) }, select: { id: true } }),
    keyOwnerName(key).catch(() => null),
  ]);
  // Свои заказы и те, к которым этот аккаунт подключён по коду.
  const orders = user
    ? await db.wbOrder.findMany({
        where: { OR: [{ userId: user.id }, { contacts: { some: { userId: user.id, removedAt: null, via: { in: CODE_VIAS } } } }] },
        orderBy: { createdAt: "desc" },
        select: { ...KEY_ORDER_SELECT, userId: true, probableNick: true, user: { select: { tgId: true, vkId: true, robloxUsername: true } } },
      })
    : [];

  const waiting = orders.filter(orderTakesParkedKey);
  if (waiting.length) {
    const ofOwner = waiting.filter((o) => !o.robloxUsername || !owner || o.robloxUsername.toLowerCase() === owner.toLowerCase());
    // Ни один не на этом аккаунте — ответит общее ядро: «ключ от другого аккаунта».
    const targets = (ofOwner.length ? ofOwner : waiting.slice(0, 1)).slice(0, MAX_ORDERS);
    return applyToOrders(targets, { key, owner, m, managerOnLine, trouble });
  }

  const park = async () => Boolean(owner && user && await parkRobloxKey(db, { key, nick: owner, error: NO_ORDER_PARK_REASON, userId: user.id }));
  // Ключ, который у нас уже есть, не переписываем: его исход («сработал») важнее.
  const keep = async () => (await robloxApiKeyKnown(db, key)) || park();
  const failed = orders.find((o) => inGroup(o.status, PROBLEM_ORDER_STATUSES) && o.gamepassUrl);
  if (failed) {
    const saved = await keep();
    const text = `${WB_KEY_MARK}Ключ получили. По вашему заказу выкуп не прошёл с первого раза — менеджер посмотрит заказ вместе с ключом и напишет здесь.`;
    return {
      outcome: "order_error", text,
      trouble: trouble({ title: saved ? "выкуп встал с ошибкой, клиент прислал ключ (сохранён — TWA → «Ключ покупателя»)" : "выкуп встал с ошибкой, клиент прислал ключ", text, wbCode: failed.wbCode, nick: owner }),
    };
  }
  if (orders.some((o) => inGroup(o.status, ACTIVE_ORDER_STATUSES) && o.gamepassUrl)) {
    await keep();
    return { outcome: "has_pass", text: wbKeyTexts.alreadyHasPass() };
  }

  const saved = await park();
  const check = await checkKeyWithoutOrder(key, owner, verifyGamePassKeyBridgeFirst);
  return {
    outcome: `no_order, сохранён=${saved}, права=${check.kind}`,
    text: keyNoOrderBuyerText({ nick: owner, saved, check, ways: NO_ORDER_WAYS_SUPPORT }),
    trouble: keyNoOrderNotice({ via: "tg-pa", buyer: m.fromName, nick: owner, key, saved }),
  };
}

type KeyTrouble = { title: string; text: string; code?: string | null; scopes?: readonly string[] | null; wbCode?: string; nick?: string | null };

/** В чате поддержки «напишем сюда» неправда: о выкупе пишет бот или чат WB. */
const forSupport = (text: string) => text.split("напишем сюда").join("напишем");

/** Создать пассы для заказов по очереди; на первом отказе — стоп: дальше будет тот же. */
async function applyToOrders(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  targets: any[],
  ctx: { key: string; owner: string | null; m: SupportKeyMessage; managerOnLine: Promise<boolean>; trouble: (input: KeyTrouble) => NoticeArgs },
): Promise<KeyReply> {
  const { key, owner, m, trouble } = ctx;
  const ownerOfKey = async () => owner;
  let done = 0;
  let nick = "";
  let last = "";
  for (const order of targets) {
    nick = await nickForKey(order, key, ownerOfKey);
    if (!nick) {
      const text = wbKeyTexts.noNick();
      return { outcome: "no_nick", text, trouble: trouble({ title: "ник не указан, владельца ключа Roblox не назвал", text, wbCode: order.wbCode }) };
    }
    const result = await applyKeyInChat(db, { keys: [key], nick, order, from: "из поддержки", noteTag: "КЛЮЧ-ПОДДЕРЖКА" }, {
      ownerOfKey,
      // Ведёт менеджер — об отказе ему уйдёт свой увед (`trouble`).
      alertAdmins: async (about, ...notice) => {
        if (about === "failed" && await ctx.managerOnLine) return;
        await sendAdminNotice(...notice);
      },
    });
    last = forSupport(result.text);
    // Пасс уже есть или создаётся другой попыткой — это не отказ ключа.
    if (result.outcome === "has_pass" || result.outcome === "busy") {
      done += 1;
      continue;
    }
    if (result.outcome !== "applied" && result.outcome !== "partial") {
      const text = done ? `${WB_KEY_MARK}Ключ сработал, но геймпасс создали не для всех ваших заказов.\n\n${last.replace(WB_KEY_MARK, "")}` : last;
      return {
        outcome: `${result.outcome}:${result.error ?? "?"}, готово ${done} из ${targets.length}`,
        text,
        trouble: trouble({ title: keyResultLabel(result.error), code: result.error, scopes: result.scopes, text, wbCode: order.wbCode, nick }),
      };
    }
    done += 1;
  }
  void pinPaOrdersNow(String(m.fromId)).catch(() => undefined);
  if (done === 1) return { outcome: "applied", text: last };
  return {
    outcome: `applied, заказов ${done}`,
    text: `${WB_KEY_MARK}Ключ сработал — геймпассы создали сами на аккаунте ${nick}.\n\n${
      targets.some(isOrderHeld)
        ? "Заново делать ничего не нужно: как проверим и выкупим заказы — напишем."
        : "От вас больше ничего не нужно: заказы в очереди на выкуп, как выкупим — напишем."}`,
  };
}
