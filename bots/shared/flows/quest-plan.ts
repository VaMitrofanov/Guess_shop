/* ─────────────────────────────────────────────────────────────────────────────
   Разбор аккаунта → план — один сценарий на TG и ВК (волна 2, 14.12.2026;
   были `showQuestPlan` и `showVkQuestPlan`, 71 % общего текста).

   Одна точка на все входы (ввод ника, перепроверка, возврат из ветки ключа):
   разойдясь, они показывали бы разное про один и тот же аккаунт. План кладётся
   в шаг целиком — «Подтвердить» оформляет ВЕСЬ набор, а не один пасс.

   После ввода ника (13.12.2026): ключ от этого аккаунта уже у нас — создаём
   сами, без экрана выбора; ключа нет — показываем карточку и сразу мягко ждём
   ключ (вопрос своими словами уходит обычным маршрутом). Раньше мягкое
   ожидание было только в TG, ВК ловил ключ обходным путём «ключ вне шага».
   ───────────────────────────────────────────────────────────────────────── */

import { gamepassAutocreateEnabled } from "../gamepass-autocreate-flag";
import { hasStoredKeyFor } from "../gamepass-autocreate";
import { planFromOwned, targetsToCreate, type CheckPlan, type OwnedPass } from "../gamepass-plan";
import { questResultScreen, type AccountFacts, type QuestScreen } from "../gamepass-quest";
import type { StoredQuestPlan } from "../quest-steps";
import type { RobloxApiKeyClient } from "../roblox-api-key-store";
import type { GamesVisibility } from "../roblox-owned-games";
import type { KeyPending } from "./stray-key";

export interface QuestPlanInput {
  wbCode: string;
  denomination: number;
  nick: string;
  owned: OwnedPass[];
  /** Видны ли игры аккаунта — чтобы пустой результат не звучал как «игры нет». */
  gamesVisibility?: GamesVisibility | null;
  /** Год и аватар аккаунта для карточки «Проверили аккаунт». */
  account?: AccountFacts | null;
  /** Карточка после ввода ника: сохранённым ключом создаём сами, иначе ждём ключ. */
  fromNick?: boolean;
}

export interface QuestPlanChannel {
  /** Покупатель в базе — по нему ищем сохранённый ключ. */
  dbUserId(): Promise<string | null>;
  rememberPlan(plan: StoredQuestPlan): void;
  /** Создать пасс сохранённым ключом и написать по готовности. */
  runStoredKey(): Promise<void>;
  show(screen: QuestScreen): Promise<void>;
  /** Мягко ждать ключ: не ключ — обычный маршрут, без «это не похоже на ключ». */
  awaitKeySoft(pending: KeyPending): void;
}

export async function showQuestPlan(db: RobloxApiKeyClient, ch: QuestPlanChannel, opts: QuestPlanInput): Promise<CheckPlan> {
  const plan = planFromOwned(opts.denomination, opts.owned);
  // Ключ уже привязан — первая кнопка результата создаёт пасс сразу (13.11.2026).
  const needsKey = gamepassAutocreateEnabled() && targetsToCreate(plan).length > 0;
  const keyUserId = needsKey ? await ch.dbUserId().catch(() => null) : null;
  const storedKey = keyUserId ? await hasStoredKeyFor(db, keyUserId, opts.nick).catch(() => false) : false;
  ch.rememberPlan({
    wbCode: opts.wbCode,
    denomination: opts.denomination,
    nick: opts.nick,
    plan,
    owned: opts.owned,
    gamesVisibility: opts.gamesVisibility ?? null,
  });
  // Ключ от этого аккаунта уже у нас — без экрана выбора: делаем сами и пишем
  // по готовности (владелец, 13.12.2026: «каждый шаг путает клиентов»).
  if (opts.fromNick && storedKey && needsKey) {
    await ch.runStoredKey();
    return plan;
  }
  await ch.show(questResultScreen({
    amount: opts.denomination,
    nick: opts.nick,
    plan,
    keyEnabled: gamepassAutocreateEnabled(),
    wbCode: opts.wbCode,
    gamesVisibility: opts.gamesVisibility,
    storedKey,
    owned: opts.owned,
    account: opts.account,
  }));
  // Ключ попросили в самой карточке — следующее сообщение с ключом в работу.
  if (opts.fromNick && needsKey) ch.awaitKeySoft({ wbCode: opts.wbCode, denomination: opts.denomination, nick: opts.nick });
  return plan;
}
