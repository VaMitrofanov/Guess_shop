/**
 * Фоновые задачи, которым нужна память самого бота: кто сейчас ведёт диалог,
 * подключение аккаунта поддержки, очередь кнопок розыгрыша. Всё остальное — в
 * `worker-jobs.ts`, отдельным процессом.
 */
import type { Telegraf } from "telegraf";
import { notifyUserHurdle } from "../shared/admin";
import { sendAdminNotice } from "../shared/admin-notice";
import { db } from "../shared/db";
import { sweepHandoffs } from "../shared/handoff-sweep";
import { tally, type JobSpec } from "../shared/jobs";
import { watchJobs } from "../shared/jobs-watch";
import { runFreshKeyWatch } from "../shared/parked-key";
import { sweepSilentIntakes, type IntakeSweepDb } from "../shared/support-intake";
import { vkDialogLink } from "../shared/vk-links";
import { finishGiveawayIfDue } from "./giveaways";
import { tgHandoffs } from "./handoff-tg";
import { runIdeasTick } from "./ideas-worker";
import { parkedKeyDeps } from "./key-sweep-deps";
import { managerActiveTg } from "./manager-on-line";
import { flushPaOutbox, paDeskClient, paDeskMode, runPaDeskSweep } from "./pa-desk-worker";
import { sendPaDigest, sendSilentWeekly } from "./pa-group";
import { applyPaQuickPlan, dumpPaQuickReplies, syncPaQuickReplies } from "./pa-quick-replies";
import { deliverReleaseNotes } from "./release-notes";
import { sweepWatchList } from "./watch-list";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export function botJobs(bot: Telegraf): JobSpec[] {
  const desk = paDeskMode();
  const handoffs = tgHandoffs(bot);
  return [
    {
      // Отказ обещает «просто подождите пару минут: увидим сами и напишем» (25.12.2026).
      name: "fresh-keys", title: "Права ключа поправили — видим сами", everyMs: MINUTE, firstMs: 100 * SECOND,
      run: async () => {
        const r = await runFreshKeyWatch(db, {
          ...parkedKeyDeps,
          managerOnLine: async (user) => (user.tgId ? managerActiveTg(Number(user.tgId)) : user.vkId ? vkDialogPaused(user.vkId) : false),
        });
        return tally({ "сработало ключей": r.applied, "подсказали": r.nudged });
      },
    },
    /* Нажал «Поддержка» и молчит. Полного алерта нет — мисклик не тревога: через
       10 минут админам тихая строка, через два часа ожидание снимается. Проход один
       на оба бота: база общая, а уведы и так идут в Telegram. */
    { name: "support-intake", title: "Нажали «Поддержка» и молчат", everyMs: 2 * MINUTE, firstMs: 45 * SECOND, run: () => remindSilentIntakes() },
    { name: "handoff-tg", title: "Клиент бота ждёт человека", everyMs: MINUTE, firstMs: 70 * SECOND, run: () => sweepHandoffs("tg_bot", handoffs.tg_bot) },
    { name: "handoff-pa", title: "Клиент @RobloxBank_PA ждёт человека", everyMs: MINUTE, firstMs: 80 * SECOND, run: () => sweepHandoffs("tg_pa", handoffs.tg_pa) },
    { name: "giveaways", title: "Итоги розыгрышей", everyMs: MINUTE, firstMs: MINUTE, run: () => finishGiveawayIfDue(bot) },
    { name: "watch-list", title: "Заказы под наблюдением", everyMs: 5 * MINUTE, firstMs: 90 * SECOND, run: () => sweepWatchList(bot) },
    {
      // После тем беседы: их создаёт `registerPaGroup` через 15 секунд после старта.
      name: "release-notes", title: "Апдейты в беседу админов", everyMs: 30 * MINUTE, firstMs: 90 * SECOND,
      run: async () => tally({ "отправлено апдейтов": await deliverReleaseNotes(bot) }),
    },
    { name: "ideas", title: "«Фичи и баги»: карточки и доска", everyMs: MINUTE, firstMs: MINUTE, run: () => runIdeasTick(bot.telegram) },
    { name: "silent-weekly", title: "«Молчат» — раз в неделю", everyMs: 15 * MINUTE, firstMs: 200 * SECOND, run: () => sendSilentWeekly(bot) },
    ...(process.env.ANTHROPIC_API_KEY?.trim()
      ? [{ name: "pa-digest", title: "Утренняя сводка админам", everyMs: 10 * MINUTE, firstMs: 3 * MINUTE, run: () => sendPaDigest(bot) }]
      : []),
    ...(desk === "off" ? [] : [{
      name: "pa-desk", title: "Чаты @RobloxBank_PA: метки, папки, ответы", everyMs: 5 * MINUTE, firstMs: 2 * MINUTE, limitMs: 20 * MINUTE,
      run: () => paDeskPass(desk),
    }]),
    { name: "jobs-watch", title: "Сторож фоновых задач", everyMs: 5 * MINUTE, firstMs: 10 * MINUTE, run: () => watchJobs(db, sendAdminNotice) },
  ];
}

/** В ВК диалог ведёт человек: пауза бота лежит в базе (`bots/vk/support-pause.ts`). */
async function vkDialogPaused(vkId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { vkId }, select: { supportPausedUntil: true } });
  return Boolean(user?.supportPausedUntil && user.supportPausedUntil > new Date());
}

async function remindSilentIntakes(): Promise<string | null> {
  const silent = await sweepSilentIntakes(db as unknown as IntakeSweepDb);
  for (const { who, ctx } of silent) {
    await notifyUserHurdle({
      platform: ctx.platform,
      userDisplay: who.tgId ? `tg:${who.tgId}` : who.vkId ? vkDialogLink(who.vkId, `VK ${who.vkId}`) : "—",
      tgId: who.tgId ?? undefined,
      vkId: who.vkId ?? undefined,
      contextKey: ctx.contextKey,
      wbCode: ctx.wbCode,
      denomination: ctx.denomination,
    }).catch(() => {});
  }
  return tally({ "нажали и молчат": silent.length });
}

let deskPasses = 0;
/**
 * Разметка чатов поддержки (12.11.2026): метки в именах, папки по заказам, быстрые
 * ответы. Всё через одно подключение аккаунта и строго по очереди: параллельные
 * запросы от пользовательского аккаунта — лишний риск флуд-лимита.
 */
async function paDeskPass(mode: "on" | "dry"): Promise<string | null> {
  const fresh = deskPasses++ % 72 === 0; // при старте и раз в 6 часов
  await flushPaOutbox().catch((e) => console.warn("[pa-outbox]", e instanceof Error ? e.message : e));
  const r = await runPaDeskSweep(mode);
  const quick = fresh ? await syncPaQuickReplies(await paDeskClient(), mode === "dry") : null;
  if (mode === "on") {
    // Правки ярлыков оператора лежат планом в базе: `WbSyncCursor(pa-quick)`.
    const client = await paDeskClient();
    if (fresh) await dumpPaQuickReplies(client);
    await applyPaQuickPlan(client);
  }
  return tally({
    "меток": r?.renamed ?? 0, "папок": r?.foldersUpdated ?? 0, "в архив": r?.archived ?? 0,
    "быстрых ответов создано": quick?.created ?? 0, "обновлено": quick?.updated ?? 0,
  });
}
