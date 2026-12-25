/* ─────────────────────────────────────────────────────────────────────────────
   Ключ вне шага ключа — один сценарий на TG и ВК (волна 2, 14.12.2026).

   Человек прислал ключ Roblox, когда бот его не ждал: из поста про ключ, после
   выката, по совету поддержки. Было две копии — `handleStrayApiKey` (TG) и
   `handleVkStrayApiKey` (60 % общего текста), а «ключ без заказа» —
   `handleKeyWithoutOrder` и `handleVkKeyWithoutOrder` (68 %).

   Порядок: заказ клиента, ждущий пасс → ник из заказа или из самого ключа
   (12.12.2026, владелец: владелец зашит в ключе, «сначала ник» не просим) →
   разбор аккаунта → план. Создавать нечего — показываем план; есть что —
   обычный приём ключа. Заказа нет — ключ откладываем на клиента и сразу
   проверяем права (`key-no-order.ts`); при менеджере на связи клиенту только
   «ключ получили», разбор — менеджеру (`key-quiet.ts`).

   Ключ обрезан или распознан с картинки (`key-extract.ts`) — говорим сразу:
   Roblox его не примет, спрашивать незачем.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { adminTargets } from "../admin-route";
import { gamepassAutocreateEnabled } from "../gamepass-autocreate-flag";
import { planFromOwned, targetsToCreate, type OwnedPass } from "../gamepass-plan";
import { ownedFromSearch, searchGamepassesByNick } from "../gamepass-search";
import { checkKeyWithoutOrder, keyNoOrderAdminText, keyNoOrderBuyerText, NO_ORDER_PARK_REASON } from "../key-no-order";
import { brokenKeyOf, brokenKeyText, brokenKeyTitle, pastedKeyOrRaw } from "../key-extract";
import { quietKeyAdminText, quietKeyBuyerText } from "../key-quiet";
import { escapeHtml, tgSend } from "../notify";
import { isMoneyBackHold } from "../order-hold";
import { parkRobloxKey } from "../parked-key";
import type { StoredQuestPlan } from "../quest-steps";
import { keyOwnerName, verifyGamePassKeyBridgeFirst } from "../roblox";
import { errText, recordBuyerDeadEnd, STRAY_KEY_STATUSES, type BuyerStepClient, type StrayKeyDb } from "../buyer-step";
import type { FlowPlatform, FlowScreen, FlowVia } from "./screen";

/** Заказ, которому бот примет ключ вне шага. */
export type StrayKeyOrder = Awaited<ReturnType<StrayKeyDb["wbOrder"]["findMany"]>>[number];

export interface KeyPending {
  wbCode: string;
  denomination: number;
  nick: string;
}

/** Что сценарию нужно от канала. */
export interface StrayKeyChannel {
  platform: FlowPlatform;
  via: FlowVia;
  /** Человек в канале: tgId / vkUserId. */
  id: number;
  /** Подпись человека в карточке админам. */
  buyer: string;
  /** Кнопка «мой заказ» в меню канала — на неё ссылается ответ «способ выключен». */
  orderButton: string;
  show(screen: FlowScreen): Promise<void>;
  /** Заказ, на шаге которого человек сейчас (ник, ссылка), если есть. */
  pinnedWbCode(): string | undefined;
  showOrderPicker(orders: StrayKeyOrder[]): Promise<void>;
  /** Шаг «ждём ник» по заказу; ключ — потом. */
  awaitNick(order: { wbCode: string; denomination: number }): void;
  /** Пока ищем аккаунт: TG — пузырь «Смотрю аккаунт…» (возвращает «убрать»), ВК — ничего. */
  progress?(html: string): Promise<() => Promise<void>>;
  rememberPlan(plan: StoredQuestPlan): void;
  showPlan(input: { wbCode: string; denomination: number; nick: string; owned: OwnedPass[] }): Promise<void>;
  /** Шаг «ждём ключ» и сразу приём этого ключа обычным путём. */
  acceptKey(raw: string, pending: KeyPending): Promise<void>;
  /** Завести покупателя, если его ещё нет (ключ из поста — человек мог ничего не покупать). */
  ensureBuyer(): Promise<void>;
  /** Менеджер сейчас ведёт клиента (`key-quiet.ts`). */
  managerOnLine(): Promise<boolean>;
}

const tagOf = (ch: StrayKeyChannel) => `[${ch.platform}/stray-key]`;
const idField = (ch: StrayKeyChannel) => (ch.platform === "TG" ? "tgId" : "vkUserId");

/** Менеджер на связи: клиенту «ключ получили», подробности — менеджеру в «Действия». */
async function tellManager(ch: StrayKeyChannel, card: string): Promise<void> {
  await ch.show({ text: escapeHtml(quietKeyBuyerText(ch.platform === "TG" ? "tg" : "vk")) });
  void adminTargets("action", { loud: true })
    .then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))))
    .catch(() => undefined);
}

/** Ключ есть, заказа нет: сохранить на клиента и ответить по ситуации. */
export async function keyWithoutOrder(db: PrismaClient, ch: StrayKeyChannel, key: string): Promise<void> {
  const nick = await keyOwnerName(key).catch(() => null);
  // Клиент из поста мог ещё ничего не покупать: строки в базе нет, и ключ было
  // не к кому сохранить (13.12.2026). Заводим, как при активации кода.
  if (nick) await ch.ensureBuyer();
  const saved = nick
    ? await parkRobloxKey(db, {
      key,
      nick,
      error: NO_ORDER_PARK_REASON,
      ...(ch.platform === "TG" ? { tgId: ch.id } : { vkId: ch.id }),
    })
    : false;
  if (await ch.managerOnLine()) {
    await tellManager(ch, keyNoOrderAdminText({ via: ch.via, buyer: ch.buyer, nick, key, saved }));
    console.log(`${tagOf(ch)} без заказа при менеджере: сохранён=${saved} (${idField(ch)}=${ch.id})`);
    return;
  }
  // Права — сразу, а не на заказе: не хватает строки — клиент узнает сейчас.
  // Ника нет — проверяем всё равно: битый ключ получит понятный ответ, а не круг.
  const check = await checkKeyWithoutOrder(key, nick, verifyGamePassKeyBridgeFirst);
  console.log(`${tagOf(ch)} без заказа: сохранён=${saved}, права=${check.kind}${"code" in check ? `:${check.code}` : ""} (${idField(ch)}=${ch.id})`);
  await ch.show({ text: escapeHtml(keyNoOrderBuyerText({ nick, saved, check })), menu: true });
}

/**
 * Ключ пришёл вне шага ключа. Заказ и ник — из базы; план аккаунта
 * собирается тем же поиском, что и в шаге ника, дальше — обычный приём ключа.
 */
export async function handleStrayKey(db: PrismaClient, ch: StrayKeyChannel, raw: string): Promise<void> {
  if (!gamepassAutocreateEnabled()) {
    await ch.show({
      text: `Ключ получили, но этот способ сейчас выключен. Создайте геймпасс по инструкции — кнопка «${ch.orderButton}».`,
      menu: true,
    });
    return;
  }

  const broken = brokenKeyOf(raw);
  if (broken) {
    console.log(`${tagOf(ch)} ключ не целый: ${broken} (${idField(ch)}=${ch.id})`);
    const text = brokenKeyText(broken);
    if (await ch.managerOnLine()) {
      await tellManager(ch, quietKeyAdminText({ via: ch.via, buyer: ch.buyer, title: brokenKeyTitle(broken), text }));
      return;
    }
    await ch.show({ text: escapeHtml(`🔑 ${text}`), menu: true });
    return;
  }
  const key = pastedKeyOrRaw(raw);

  const strayDb = db as unknown as StrayKeyDb;
  const user = await strayDb.user.findUnique({
    where: ch.platform === "TG" ? { tgId: String(ch.id) } : { vkId: String(ch.id) },
    select: { id: true, robloxUsername: true },
  });
  const orders = user
    ? (await strayDb.wbOrder.findMany({
      // Замороженный заказ тоже ждёт пасс: заморозка запрещает выкуп, а не
      // приём пасса (`held-order-notice.ts`, 8L3JCD5). Кроме возврата денег.
      where: { userId: user.id, status: { in: STRAY_KEY_STATUSES } },
      orderBy: { createdAt: "desc" },
    })).filter((o) => !isMoneyBackHold(o))
    : [];
  const pinned = ch.pinnedWbCode();
  const order = orders.find((o) => o.wbCode === pinned) ?? (orders.length === 1 ? orders[0] : null);
  if (!order) {
    if (orders.length > 1) {
      await ch.show({ text: "🔑 Ключ получили. У вас несколько заказов — выберите, для какого он, и пришлите ключ ещё раз." });
      await ch.showOrderPicker(orders);
      return;
    }
    await keyWithoutOrder(db, ch, key);
    return;
  }

  const state = { wbCode: order.wbCode, denomination: order.amount };
  /* 12.12.2026 (владелец): ника нет — не гоняем «сначала ник, потом ключ ещё
     раз». Владелец зашит в самом ключе: пасс создаётся на его аккаунте. */
  const nick = (order.robloxUsername ?? order.probableNick ?? user?.robloxUsername ?? "").trim()
    || ((await keyOwnerName(key).catch(() => null)) ?? "");
  if (!nick) {
    void recordBuyerDeadEnd(db as unknown as BuyerStepClient, { orderId: order.id, via: ch.via, reason: "key_no_nick" });
    ch.awaitNick(state);
    await ch.show({ text: "🔑 Ключ получили. Чтобы создать пасс на нужный аккаунт, сначала пришлите свой <b>ник в Roblox</b> — а потом ключ ещё раз." });
    return;
  }

  const done = ch.progress ? await ch.progress(`🔑 Ключ получили. Смотрю аккаунт <b>${escapeHtml(nick)}</b>…`) : null;
  let owned: OwnedPass[] = [];
  try {
    const outcome = await searchGamepassesByNick(nick, Math.ceil(order.amount / 0.7));
    if (outcome.status === "user_not_found") {
      ch.awaitNick(state);
      await ch.show({ text: `Аккаунта <b>${escapeHtml(nick)}</b> нет на Roblox. Пришлите свой ник ещё раз — потом ключ.` });
      return;
    }
    owned = outcome.status === "no_gamepasses" ? [] : ownedFromSearch(outcome.all);
  } catch (err: unknown) {
    console.error(`${tagOf(ch)} поиск по нику упал:`, errText(err));
    await ch.show({ text: "⚠️ Roblox сейчас не отвечает. Пришлите ключ ещё раз через минуту." });
    return;
  } finally {
    await done?.().catch(() => undefined);
  }

  const plan = planFromOwned(order.amount, owned);
  ch.rememberPlan({ wbCode: order.wbCode, denomination: order.amount, nick, plan, owned });
  if (targetsToCreate(plan).length === 0) {
    // Создавать нечего — на аккаунте уже есть подходящие пассы: показываем план.
    await ch.showPlan({ wbCode: order.wbCode, denomination: order.amount, nick, owned });
    return;
  }
  await ch.acceptKey(key, { wbCode: order.wbCode, denomination: order.amount, nick });
}
