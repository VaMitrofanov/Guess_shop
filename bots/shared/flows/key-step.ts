/* ─────────────────────────────────────────────────────────────────────────────
   Шаг ключа — один сценарий на TG и ВК (волна 2, 15.12.2026).

   Было две копии каждого куска: ввод ключа (`handleApiKeyInput` /
   `handleVkApiKeyInput`, 105/116 строк), сохранённый ключ
   (`runStoredKeyCreate` / `handleQuestStoredKey`, 74/66), смена владельца
   ключа (37/37), «при менеджере» (`quietKeyTg` / `quietKeyVk`), «пасс готов»
   (`finishKeyCreated` / `finishVkKeyCreated`) и ник или ссылка вместо ключа
   (`routeOffKeyInput` / `routeVkOffKeyInput`). Каналы теперь только рисуют
   экраны и помнят шаг.

   Правила шага:
   • ключ ждёт ссылку на игру (игры по нику не видны) — ссылка и есть ответ,
     ключ заново не нужен;
   • не ключ — повтор о том, о чём просил последний отказ (`key-wait.ts`),
     второй промах подряд — живой человек, а не та же фраза по кругу;
   • ключ обрезан или распознан с картинки (`key-extract.ts`) — говорим, что с
     ним не так, не спрашивая Roblox: «неверный ключ» человеку не помог бы;
   • по ключу создаём ЭТАЛОННЫЙ набор под номинал (`createTargetsFor`), а не
     «чего не хватает»: на аккаунте мог валяться пасс за 20 R$;
   • след в базу — ДО ответа клиенту: пасс уже стоит на его аккаунте;
   • годный ключ, упёршийся не в себя, откладываем (`parked-key.ts`);
   • ключ с другого аккаунта — один вопрос «робуксы на владельца ключа?»;
   • менеджер на связи — клиенту «ключ получили», причина — менеджеру
     (`key-quiet.ts`), бот с ним о ключе не спорит;
   • исправленный ключ мог найти воркер (`runFreshKeyWatch`): пассы по заказу
     создаёт кто-то один (`key-claim.ts`), а готовый заказ ключа уже не просит.
   ───────────────────────────────────────────────────────────────────────── */

import { KEY_FORM_BUTTON, KEY_FORM_URL } from "../key-steps";
import type { PrismaClient } from "@prisma/client";
import { ROBLOX_NICK_RE } from "../admin";
import { adminTargets } from "../admin-route";
import { classifyBuyerInput, recordBuyerDeadEnd, type BuyerStepClient } from "../buyer-step";
import { gamepassAutocreateEnabled } from "../gamepass-autocreate-flag";
import {
  createPassesByKey,
  createPassesWithStoredKey,
  looksLikeApiKey,
  recordAutocreateTrace,
} from "../gamepass-autocreate";
import {
  KEY_BUSY_TEXT,
  KEY_SERVED_TEXT,
  keyCreateSuccessText,
  keyCreateVerdict,
  keyOtherAccountVerdict,
  keyParkedVerdict,
  keyStoredVerdict,
} from "../gamepass-create-messages";
import { createTargetsFor, planFromOwned, targetsToCreate, type OwnedPass } from "../gamepass-plan";
import {
  guideUrlFor,
  planIsReady,
  questKeyFailScreen,
  questKeyWorkingText,
  questStoredKeyWorkingText,
} from "../gamepass-quest";
import { ownedFromSearch, searchGamepassesByNick, type GamepassSearchOutcome } from "../gamepass-search";
import type { HeldApiKeyStore, KeyOwnerSwitchStore } from "../held-api-key";
import { brokenKeyOf, brokenKeyText, brokenKeyTitle, pastedKeyOrRaw } from "../key-extract";
import { keyAlreadyServed, withKeyClaim } from "../key-claim";
import { quietKeyAdminText, quietKeyBuyerText } from "../key-quiet";
import { KEY_WAIT_MAX_MISSES, keyWaitOffersStoredRetry, keyWaitRepromptText, type KeyAskStore } from "../key-wait";
import { noteProbableNick } from "../nick";
import { escapeHtml, tgSend } from "../notify";
import { parkRobloxKey } from "../parked-key";
import type { StoredQuestPlan } from "../quest-steps";
import { keyOwnerName } from "../roblox";
import { loadRobloxApiKeyForUser } from "../roblox-api-key-store";
import { parseExperienceRef } from "../roblox-owned-games";
import type { NickStep } from "./nick-step";
import type { QuestPlanInput } from "./quest-plan";
import { FLOW, urlButton, type FlowBubble, type FlowButton, type FlowPlatform, type FlowScreen, type FlowVia } from "./screen";
import type { KeyPending } from "./stray-key";

export interface KeyStepChannel {
  platform: FlowPlatform;
  via: FlowVia;
  /** Человек в канале: tgId / vkUserId. */
  id: number;
  /** Подпись человека в карточке админам. */
  buyer: string;
  /** Память шага ключа — у каждого бота своя, устроена одинаково. */
  held: HeldApiKeyStore;
  asks: KeyAskStore;
  ownerSwitch: KeyOwnerSwitchStore;
  /** Промахи подряд на шаге ключа. */
  misses: { note(): number; reset(): void };
  /** Показанный план «Проверили аккаунт», если есть. */
  quest(): StoredQuestPlan | undefined;
  rememberPlan(plan: StoredQuestPlan): void;
  /** Шаг «ждём ключ», если бот сейчас на нём. */
  keyStep(): KeyPending | undefined;
  awaitKey(step: KeyPending): void;
  /** Шаг ключа закрыт. TG снимает его, ВК ждёт ссылку (шаг ссылки); `done` — ждать нечего, снять совсем. */
  leaveKeyStep(step: NickStep, opts?: { done?: boolean }): void;
  show(screen: FlowScreen): Promise<void>;
  /** Пузырь «🔑 Ключ принят. Создаём…»: итог встанет в него. */
  working(html: string): Promise<FlowBubble>;
  /** Покупатель в базе — его сохранённый ключ. */
  dbUserId(): Promise<string | null>;
  /** «Подтвердить заказ» по сохранённому плану. */
  confirm(): Promise<void>;
  /** Разбор аккаунта → план (`quest-plan.ts`). */
  showPlan(input: QuestPlanInput): Promise<void>;
  /** Экран выбора способа. */
  showFork(quest: StoredQuestPlan): Promise<void>;
  /** Ключ годный, игры нет (`place-help.ts`). */
  placeHelp(verdict: string, info: KeyPending): Promise<void>;
  /** Менеджер сейчас ведёт клиента (`key-quiet.ts`). */
  managerOnLine(): Promise<boolean>;
  /** Второй промах подряд: снять шаг, сказать «подключу человека» и позвать менеджера. */
  handOffStuck(raw: string, step: KeyPending): Promise<void>;
  /**
   * Вопрос своими словами на шаге ключа — ИИ (он знает, о чём просил бот).
   * `true` — ответил. ВК отдаёт такие вопросы ИИ раньше, до шага, — там пусто.
   */
  askAi?(raw: string): Promise<boolean>;
  /** Ссылка на пасс вместо ключа: шаг ссылки с меткой «вручную» и разбор пасса. */
  submitPass(raw: string, passId: string, step: NickStep): Promise<void>;
  /** Ник вместо ключа: шаг ника и поиск (`nick-step.ts`). */
  enterNick(nick: string, step: NickStep): Promise<void>;
}

type Created = Array<{ gamePassId: number | string; name?: string | null; priceInRobux: number }>;
type QuestBase = Pick<StoredQuestPlan, "wbCode" | "denomination" | "nick" | "owned" | "gamesVisibility">;

const FORK_BUTTON: FlowButton = { id: FLOW.questFork, label: "↩️ Другой способ", tone: "secondary" };
const tagOf = (ch: KeyStepChannel) => `[${ch.platform}/key]`;
const idField = (ch: KeyStepChannel) => (ch.platform === "TG" ? "tgId" : "vkUserId");
const orderOf = (step: { wbCode: string; denomination: number }): NickStep => ({ wbCode: step.wbCode, denomination: step.denomination });

/**
 * Бот ждёт ключ, а пришла ссылка на пасс или ник — это ответ на тот же вопрос
 * «чем закрыть заказ», а не ошибка формата (20.10.2026). `true` — обработано.
 */
export async function routeOffKey(ch: KeyStepChannel, step: KeyPending, text: string): Promise<boolean> {
  const input = classifyBuyerInput(text);
  if (input.kind === "gamepass") {
    ch.held.drop(ch.id);
    await ch.submitPass(text, input.passId, orderOf(step));
    return true;
  }
  // Ник — только пока ключ не ждёт ссылку на игру и строка не похожа на ключ.
  const nick = text.trim().replace(/^@/, "");
  if (!ch.held.get(ch.id) && !looksLikeApiKey(nick) && ROBLOX_NICK_RE.test(nick)) {
    await ch.enterNick(nick, orderOf(step));
    return true;
  }
  return false;
}

/**
 * Ключ не сработал, а клиента ведёт менеджер (писал за последние 3 часа):
 * клиенту — «ключ получили, менеджер на связи», менеджеру в беседу — причина
 * и готовый текст. `true` — ответили тихо, экран отказа не нужен.
 */
export async function quietKey(
  ch: KeyStepChannel,
  info: { wbCode: string | null; nick: string | null; code: string | null; title: string; text: string },
  bubble: Pick<FlowBubble, "say">,
): Promise<boolean> {
  if (!(await ch.managerOnLine())) return false;
  await bubble.say(escapeHtml(quietKeyBuyerText(ch.platform === "TG" ? "tg" : "vk")));
  const card = quietKeyAdminText({ via: ch.via, wbCode: info.wbCode, nick: info.nick, buyer: ch.buyer, code: info.code, title: info.title, text: info.text });
  void adminTargets("action", { loud: true })
    .then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))))
    .catch(() => undefined);
  console.log(`${tagOf(ch)} при менеджере: ${info.code ?? "?"} — клиенту «менеджер на связи», причина в беседу (${idField(ch)}=${ch.id})`);
  return true;
}

/**
 * Пасс создан по ключу (присланному или сохранённому): сообщаем и сразу
 * оформляем заказ (13.12.2026). Пасс сделали мы сами на аккаунте владельца
 * ключа — переспрашивать «это ваш?» нечего.
 */
export async function finishKeyCreated(ch: KeyStepChannel, quest: QuestBase, created: Created, bubble: FlowBubble): Promise<void> {
  ch.leaveKeyStep(orderOf(quest));
  ch.held.drop(ch.id);
  await bubble.say(
    `✅ <b>Геймпасс готов</b>\n\n${keyCreateSuccessText(created.map((c) => c.priceInRobux), quest.nick)}\n\nОформляем заказ — это несколько секунд.`,
  );
  const owned: OwnedPass[] = [
    ...quest.owned,
    ...created.map((c) => ({
      gamepassId: String(c.gamePassId),
      name: c.name || `Пасс ${c.priceInRobux}`,
      price: c.priceInRobux,
      isForSale: true,
    })),
  ];
  const plan = planFromOwned(quest.denomination, owned);
  ch.rememberPlan({ wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, plan, owned, gamesVisibility: quest.gamesVisibility ?? null });
  if (planIsReady(plan)) {
    await ch.confirm();
    return;
  }
  // Созданного не хватило на план (не должно случаться) — показываем итог как есть.
  await ch.showPlan({ wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, owned });
}

/** Пассы по ключу уже есть, заказ в очереди: шаг ключа закрыт, просить больше нечего. */
async function showServed(ch: KeyStepChannel, step: { wbCode: string; denomination: number }, bubble?: FlowBubble): Promise<void> {
  ch.held.drop(ch.id);
  ch.asks.forget(ch.id);
  ch.misses.reset();
  ch.leaveKeyStep(orderOf(step), { done: true });
  const text = `✅ ${KEY_SERVED_TEXT}`;
  await (bubble ? bubble.say(text) : ch.show({ text }));
}

/** Повтор на «не то»: что не так с ключом или о чём просил последний отказ, и запасные пути. */
function repromptScreen(ch: KeyStepChannel, pending: KeyPending, heldKey: string | null, brokenText: string | null): FlowScreen {
  const last = ch.asks.get(ch.id);
  const ask = last?.ask ?? (heldKey ? "game_link" : "key");
  return {
    text: brokenText ? escapeHtml(brokenText) : keyWaitRepromptText(ask),
    rows: [
      ...(keyWaitOffersStoredRetry(ask, Boolean(last?.saved))
        ? [[{ id: FLOW.keyRecheck, label: "🔄 Поправил — проверить", tone: "positive" as const }]]
        : []),
      [urlButton(KEY_FORM_BUTTON, KEY_FORM_URL)],
      [urlButton("📸 Шаги с картинками", guideUrlFor(pending.wbCode, pending.nick, "key"))],
      [FORK_BUTTON],
    ],
  };
}

/** Ключ прислали на шаге ключа. */
export async function handleKeyInput(db: PrismaClient, ch: KeyStepChannel, raw: string, pending: KeyPending): Promise<void> {
  if (await keyAlreadyServed(db, pending.wbCode, pending.nick)) {
    // Вопрос своими словами — ИИ: заказ уже в очереди, ключ ни при чём.
    if (!looksLikeApiKey(pastedKeyOrRaw(raw)) && ch.askAi && await ch.askAi(raw)) return;
    await showServed(ch, pending);
    return;
  }
  const quest = ch.quest();
  // Ключ уже у нас и ждёт ссылку на игру (по нику игры не видны): ссылка —
  // ответ на наш же вопрос, ключ заново не нужен.
  const heldKey = ch.held.get(ch.id);
  const game = heldKey ? parseExperienceRef(raw) : null;
  const key = game && heldKey ? heldKey : pastedKeyOrRaw(raw);
  const broken = game ? null : brokenKeyOf(raw);

  if (!game && (broken || !looksLikeApiKey(key))) {
    void recordBuyerDeadEnd(db as unknown as BuyerStepClient, { wbCode: pending.wbCode, via: ch.via, reason: broken ? "key_broken" : "key_format", sentLength: key.length, sent: key });
    const brokenText = broken ? brokenKeyText(broken) : null;
    if (broken && brokenText) {
      const info = { wbCode: pending.wbCode, nick: pending.nick, code: null, title: brokenKeyTitle(broken), text: brokenText };
      if (await quietKey(ch, info, { say: (text) => ch.show({ text }) })) return;
    } else if (ch.askAi && await ch.askAi(raw)) return;
    // Ожидание ключа не бесконечно (11.09: «это не похоже на ключ» четыре раза
    // подряд, в том числе на «спасибо, чуть позже скину»).
    if (ch.misses.note() >= KEY_WAIT_MAX_MISSES) {
      ch.misses.reset();
      await ch.handOffStuck(raw, pending);
      return;
    }
    // Повтор — о том, о чём просил последний отказ (RPYW7XB: после «не та
    // строка universe» бот отвечал «жду ссылку на игру»).
    await ch.show(repromptScreen(ch, pending, heldKey, brokenText));
    return;
  }
  ch.misses.reset();

  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  if (targets.length === 0) {
    ch.leaveKeyStep(orderOf(pending));
    await ch.show({
      text: "Создавать больше нечего — проверим аккаунт заново.",
      rows: [[{ id: FLOW.findGpRetry, label: "🔄 Проверить ещё раз", tone: "primary" }]],
    });
    return;
  }

  const prices = targets.map((t) => t.price);
  const bubble = await ch.working(questKeyWorkingText(prices));
  const claimed = await withKeyClaim(db, pending, async () => {
    const made = await createPassesByKey({ apiKey: key, nick: pending.nick, targets: prices, game, wbCode: pending.wbCode });
    if (made.created.length > 0) {
      // След пишем ДО ответа покупателю: пасс уже создан на чужом аккаунте, и
      // админ должен видеть, что именно он выкупает, даже если дальше что-то
      // упадёт. Ошибка следа не превращает созданный пасс в отказ.
      await recordAutocreateTrace(db as unknown as Parameters<typeof recordAutocreateTrace>[0], {
        wbCode: pending.wbCode,
        nick: pending.nick,
        apiKey: key,
        created: made.created,
        partial: Boolean(made.error),
        scopes: made.keyScopes,
      }).catch((err: unknown) => console.warn(`${tagOf(ch)} след не записан:`, err instanceof Error ? err.message : err));
    }
    return made;
  });
  if (claimed.kind === "busy") {
    await bubble.say(`🔑 ${KEY_BUSY_TEXT}`);
    return;
  }
  if (claimed.kind === "served") {
    await showServed(ch, pending, bubble);
    return;
  }
  const outcome = claimed.value;
  if (outcome.created.length > 0) {
    ch.held.drop(ch.id);
    ch.asks.forget(ch.id);
  }

  if (!outcome.error && outcome.created.length > 0 && quest) {
    await finishKeyCreated(ch, quest, outcome.created, bubble);
    return;
  }

  // Годный ключ упёрся не в себя — сохраняем, воркер применит сам (`parked-key.ts`).
  const parked = outcome.created.length === 0
    ? await parkRobloxKey(db, {
      key,
      nick: pending.nick,
      error: outcome.error,
      ...(ch.platform === "TG" ? { tgId: ch.id } : { vkId: ch.id }),
      wbCode: pending.wbCode,
      scopes: outcome.keyScopes,
    })
    : false;
  // Отложенный ключ при сбое Roblox — «ключ принят», без «попробуйте ещё раз» (11.12.2026).
  let verdict = parked ? keyParkedVerdict(outcome.error) : keyCreateVerdict(outcome.error);
  // Ключ с другого аккаунта — один вопрос «робуксы на владельца ключа?» (11.12.2026).
  if (outcome.error === "key_other_account" && outcome.created.length === 0) {
    const owner = await keyOwnerName(key).catch(() => null);
    if (owner && owner.toLowerCase() !== pending.nick.toLowerCase()) {
      ch.ownerSwitch.hold(ch.id, { key, owner });
      verdict = keyOtherAccountVerdict(owner, pending.nick);
    }
  }
  // Ключ годный, не хватает ссылки на игру — держим его до следующего сообщения.
  if (verdict.needsGameLink && outcome.created.length === 0) ch.held.hold(ch.id, key);
  else ch.held.drop(ch.id);
  // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
  ch.asks.remember(ch.id, verdict);
  const info = { wbCode: pending.wbCode, nick: pending.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text };
  if (!verdict.switchTo && await quietKey(ch, info, bubble)) return;
  await bubble.quest(questKeyFailScreen({ verdict, wbCode: pending.wbCode, nick: pending.nick, scopes: outcome.keyScopes }));
  if (verdict.placeHelp) await ch.placeHelp(verdict.placeHelp, pending);
}

/**
 * ✨ Создать сохранённым ключом — по кнопке или сам, сразу после карточки
 * «Проверили аккаунт», если ключ от этого аккаунта уже у нас (13.12.2026).
 * `bubble` — пузырь «Ищу…» после ввода ника: строка «создаём сами» встаёт в него.
 */
export async function runStoredKey(db: PrismaClient, ch: KeyStepChannel, opts: { bubble?: FlowBubble } = {}): Promise<void> {
  const quest = ch.quest();
  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  const userId = quest && gamepassAutocreateEnabled() ? await ch.dbUserId() : null;
  if (!quest || targets.length === 0 || !userId) {
    await ch.show({
      text: "Проверка устарела — пришлите ник ещё раз, посмотрим аккаунт заново.",
      rows: [[{ id: FLOW.findGp, label: "🔎 Ввести ник Roblox", tone: "primary" }]],
    });
    return;
  }
  const prices = targets.map((t) => t.price);
  let bubble: FlowBubble;
  if (opts.bubble) {
    bubble = opts.bubble;
    await bubble.say(questStoredKeyWorkingText(prices, quest.nick));
  } else {
    bubble = await ch.working(questKeyWorkingText(prices));
  }

  const claimed = await withKeyClaim(db, quest, () =>
    createPassesWithStoredKey(db as unknown as Parameters<typeof createPassesWithStoredKey>[0], {
      userId,
      nick: quest.nick,
      targets: prices,
      wbCode: quest.wbCode,
    }));
  if (claimed.kind === "busy") {
    await bubble.say(`🔑 ${KEY_BUSY_TEXT}`);
    return;
  }
  if (claimed.kind === "served") {
    await showServed(ch, quest, bubble);
    return;
  }
  const outcome = claimed.value;

  if (!outcome) {
    // Ключ успели удалить между показом кнопки и нажатием — обычная развилка.
    await bubble.say("Сохранённого ключа больше нет — выберите способ ниже.");
    await ch.showFork(quest);
    return;
  }
  if (outcome.error && outcome.created.length === 0) {
    // Ключ сохранён у нас — после правки прав его повторяет кнопка (11.12.2026).
    // Сохранённый ключ умер (клиент сделал новый) — так и говорим (12.12.2026).
    const verdict = keyStoredVerdict(outcome.error);
    const step: KeyPending = { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick };
    // Следующий присланный ключ — в работу, без лишней кнопки.
    if (!ch.keyStep()) ch.awaitKey(step);
    // Игры по нику не видны: сохранённый ключ годный, ждём ссылку на игру
    // следующим сообщением — тем же путём, что и присланный ключ.
    if (verdict.needsGameLink) {
      const stored = await loadRobloxApiKeyForUser(db as unknown as Parameters<typeof loadRobloxApiKeyForUser>[0], userId, quest.nick).catch(() => null);
      if (stored) {
        ch.held.hold(ch.id, stored.key);
        ch.awaitKey(step);
      }
    }
    // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
    ch.asks.remember(ch.id, verdict);
    const info = { wbCode: quest.wbCode, nick: quest.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text };
    if (await quietKey(ch, info, bubble)) return;
    await bubble.quest(questKeyFailScreen({ verdict, wbCode: quest.wbCode, nick: quest.nick, scopes: outcome.keyScopes }));
    if (verdict.placeHelp) await ch.placeHelp(verdict.placeHelp, step);
    return;
  }
  await finishKeyCreated(ch, quest, outcome.created, bubble);
}

/**
 * «✅ Да, робуксы на <владельца ключа>» (11.12.2026). Ник заказа меняется на
 * аккаунт из ключа: перепроверяем его, как будто человек сам прислал этот ник,
 * и тем же ключом создаём пасс — второй раз ничего присылать не нужно.
 */
export async function switchKeyOwner(db: PrismaClient, ch: KeyStepChannel): Promise<void> {
  const sw = ch.ownerSwitch.take(ch.id);
  const pending = ch.keyStep();
  if (!sw || !pending) {
    await ch.show({ text: "Ключ уже не у нас — пришлите его ещё раз.", rows: [[FORK_BUTTON]] });
    return;
  }
  let search: GamepassSearchOutcome;
  try {
    search = await searchGamepassesByNick(sw.owner, Math.ceil(pending.denomination / 0.7));
  } catch {
    ch.ownerSwitch.hold(ch.id, sw);
    await ch.show({ text: "Roblox не ответил — нажмите кнопку ещё раз через минуту." });
    return;
  }
  if (search.status === "user_not_found") {
    await ch.show({
      text: `Аккаунт ${escapeHtml(sw.owner)} сейчас не открывается в Roblox — пришлите ключ ещё раз или выберите другой способ.`,
      rows: [[FORK_BUTTON]],
    });
    return;
  }
  void noteProbableNick({
    nick: sw.owner, source: "nick-search", wbCode: pending.wbCode,
    passesFound: search.status === "ok" ? search.all.length : 0,
    gamesVisibility: search.games?.visibility,
  });
  const owned = search.status === "no_gamepasses" ? [] : ownedFromSearch(search.all);
  const plan = planFromOwned(pending.denomination, owned);
  ch.rememberPlan({ wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner, plan, owned, gamesVisibility: search.games?.visibility ?? null });
  const next: KeyPending = { wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner };
  // На аккаунте владельца ключа пассы уже есть — создавать нечего, сразу итог.
  if (targetsToCreate(plan).length === 0) {
    ch.leaveKeyStep(orderOf(next));
    await ch.showPlan({ wbCode: next.wbCode, denomination: next.denomination, nick: sw.owner, owned, gamesVisibility: search.games?.visibility });
    return;
  }
  ch.awaitKey(next);
  await handleKeyInput(db, ch, sw.key, next);
}
