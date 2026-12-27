/* ─────────────────────────────────────────────────────────────────────────────
   Ввод ника Roblox — один сценарий на TG и ВК (волна 2, 15.12.2026; были
   `handleRobloxNickInput` в обоих ботах, 120 и 103 строки).

   Ссылка вместо ника — в разбор пасса: мы сами предлагаем «не нашли — пришлите
   ссылку», и часть людей присылает её, не дожидаясь кнопки. Только ссылочные
   формы: голое число остаётся ником (цифровой ник проходит `ROBLOX_NICK_RE`).
   Не ник — подсказка формата. Иначе поиск по нику в пузыре «Ищу…» и разбор
   аккаунта → план (`quest-plan.ts`): бот и сайт на один аккаунт отвечают
   одинаково, а не пятью старыми ветками «один пасс ровно за номинал/0,7».

   Сбой Roblox или моста — НЕ «ника нет»: честно «поиск недоступен», и
   следующий ник снова уходит в поиск, а не в ошибку формата.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { ROBLOX_NICK_RE } from "../admin";
import { recordBuyerDeadEnd, type BuyerStepClient } from "../buyer-step";
import { parseGamepassUrl } from "../gamepass-id";
import { QUEST, questNoAccountScreen } from "../gamepass-quest";
import { expectedGamepassPrice, ownedWithSent } from "../gamepass-plan";
import { ownedFromSearch, searchGamepassesByNick, type GamepassSearchOutcome } from "../gamepass-search";
import { noteProbableNick } from "../nick";
import { sentPassesOf, type StoredQuestPlan } from "../quest-steps";
import type { QuestPlanInput } from "./quest-plan";
import { FLOW, type FlowBubble, type FlowPlatform, type FlowScreen, type FlowVia } from "./screen";

/** Заказ, по которому бот ждёт ник. */
export interface NickStep {
  wbCode: string;
  denomination: number;
}

export interface NickStepChannel {
  platform: FlowPlatform;
  via: FlowVia;
  show(screen: FlowScreen): Promise<void>;
  /** Пузырь «🔎 Ищу геймпассы у …»: итог поиска встанет в него. */
  searching(html: string): Promise<FlowBubble>;
  /** Прислали ссылку на пасс вместо ника: шаг ссылки с меткой «вручную» и разбор пасса. */
  submitPass(raw: string, passId: string, step: NickStep): Promise<void>;
  /** Roblox не ответил: следующий ник — снова в поиск. TG держит шаг ника, ВК — шаг ссылки (он тоже принимает ник). */
  keepSearching(step: NickStep): void;
  /** Аккаунт разобран, шаг ника закрыт. TG снимает его (ссылку ловит на любом шаге), ВК ждёт ссылку. */
  leaveNickStep(step: NickStep): void;
  /** Последний разбор аккаунта: в нём и пассы, присланные раньше ссылкой. */
  quest(): StoredQuestPlan | undefined;
  /** Разбор аккаунта → план (`quest-plan.ts`) в том же пузыре. */
  showPlan(input: QuestPlanInput, bubble: FlowBubble): Promise<void>;
}

const LINK_BUTTON = "🔗 Прислать ссылку на геймпасс";

/** Ник не похож на ник Roblox — формат и запасной путь (ссылка на пасс). */
export function nickFormatScreen(): FlowScreen {
  return {
    text:
      "⚠️ Ник не похож на ник Roblox.\n\n" +
      "Должно быть 3–20 символов: буквы, цифры или подчёркивание. " +
      "Например: <code>lokomotiv_2018</code>\n\n" +
      "Если под рукой есть <b>ссылка на сам геймпасс</b> — пришлите её, этого тоже достаточно.",
    rows: [[{ id: FLOW.sendGpLink, label: LINK_BUTTON, tone: "primary" }]],
  };
}

export async function handleNickInput(
  db: PrismaClient,
  ch: NickStepChannel,
  raw: string,
  step: NickStep,
): Promise<void> {
  const pastedPassId = parseGamepassUrl(raw);
  if (pastedPassId) {
    await ch.submitPass(raw, pastedPassId, step);
    return;
  }

  const nick = raw.trim().replace(/^@/, "");
  if (!ROBLOX_NICK_RE.test(nick)) {
    void recordBuyerDeadEnd(db as unknown as BuyerStepClient, { wbCode: step.wbCode, via: ch.via, reason: "nick_format", sentLength: nick.length, sent: nick });
    await ch.show(nickFormatScreen());
    return;
  }

  const bubble = await ch.searching(`🔎 Ищу геймпассы у <b>${nick}</b>…`);
  let outcome: GamepassSearchOutcome;
  try {
    outcome = await searchGamepassesByNick(nick, expectedGamepassPrice(step.denomination));
  } catch (err: unknown) {
    console.error(`[${ch.platform}/find-gp] searchGamepassesByNick failed:`, err instanceof Error ? err.message : err);
    ch.keepSearching(step);
    await bubble.quest({
      text:
        "⚠️ Поиск по нику временно недоступен — не получилось связаться с Roblox.\n\n" +
        "Попробуйте ещё раз через минуту или пришлите ссылку на геймпасс вручную.\n\n" +
        "📖 Вся инструкция по созданию и оформлению — по кнопке ниже.",
      rows: [
        [{ id: "url", label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${step.wbCode}` }],
        [{ id: QUEST.recheck, label: "🔎 Попробовать ещё раз", tone: "primary" }],
        [{ id: QUEST.passid, label: LINK_BUTTON, tone: "secondary" }],
      ],
    });
    return;
  }

  ch.leaveNickStep(step);

  // Ник — настоящий аккаунт Roblox: заметка в заказ (не основное поле — мог
  // опечататься), даже если пасс так и не появится (VFNCQMT).
  if (outcome.status !== "user_not_found") {
    void noteProbableNick({
      nick, source: "nick-search", wbCode: step.wbCode,
      passesFound: outcome.status === "ok" ? outcome.all.length : 0,
      gamesVisibility: outcome.games?.visibility,
    });
  }

  // Аккаунта нет на Roblox — почти всегда опечатка.
  if (outcome.status === "user_not_found") {
    await bubble.quest(questNoAccountScreen({ nick, wbCode: step.wbCode }));
    return;
  }

  // Присланный ссылкой пасс поиск может не видеть (скрытый инвентарь) — он всё равно в счёт.
  const found = outcome.status === "no_gamepasses" ? [] : ownedFromSearch(outcome.all);
  const owned = ownedWithSent(sentPassesOf(ch.quest(), step, nick), found);
  await ch.showPlan(
    {
      wbCode: step.wbCode,
      denomination: step.denomination,
      nick,
      owned,
      gamesVisibility: outcome.games?.visibility,
      account: { ...outcome.account, gamesCount: outcome.games?.count ?? null },
      fromNick: true,
    },
    bubble,
  );
}
