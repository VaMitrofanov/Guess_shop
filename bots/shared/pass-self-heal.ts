/* ─────────────────────────────────────────────────────────────────────────────
   «Чиним сами» (13.12.2026, ревью пути клиента, стр. 3).

   Заказ стоит в очереди на выкуп, а пасс сняли с продажи или поменяли цену
   (сторож цены в `crons.ts` замечает это раз в 15 минут). Раньше об этом
   узнавали только админы, а клиент — от менеджера, если тот успевал написать.

   Теперь:
   • ключ от аккаунта у нас и пасс создавали мы (знаем его игру) — одним
     PATCH возвращаем продажу и нужную цену, проверяем и пишем клиенту
     «поправили сами, делать ничего не нужно»;
   • ключа нет — клиенту одно сообщение: что поменялось и что поставить.
   Админам — как раньше, карточка в «Нужно действие», плюс исход починки.
   ───────────────────────────────────────────────────────────────────────── */

import { orderAuditKey, ORDER_AUDIT_TYPE } from "./order-audit";
import { getGamepassDetails, patchGamePassOnSaleDirect } from "./roblox";
import { loadRobloxApiKey, loadRobloxApiKeyForUser } from "./roblox-api-key-store";

type HealDb = {
  orderEvent: {
    findUnique: (args: { where: { idempotencyKey: string }; select: { payload: true } }) => Promise<{ payload: unknown } | null>;
  };
} & Parameters<typeof loadRobloxApiKeyForUser>[0];

export type HealOutcome = "healed" | "no_key" | "no_universe" | "failed";

/** Игра пасса, который создали мы по ключу (`auditGamepassAutocreated`). */
async function createdUniverse(db: HealDb, orderId: string, gamepassId: string): Promise<string | null> {
  const row = await db.orderEvent
    .findUnique({ where: { idempotencyKey: orderAuditKey(ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED, orderId, gamepassId) }, select: { payload: true } })
    .catch(() => null);
  const universeId = (row?.payload as { universeId?: unknown } | null)?.universeId;
  return typeof universeId === "string" || typeof universeId === "number" ? String(universeId) : null;
}

/**
 * Паузы перед проверками после PATCH. Публичные ответы Roblox о пассе кэшируются:
 * сразу после починки они ещё показывают «не продаётся» или старую цену, и без
 * пауз удачная починка выглядела бы неудачей — клиенту ушло бы «поправьте сами»,
 * а заказ встал бы на стоп.
 */
export const HEAL_VERIFY_DELAYS_MS = [3_000, 15_000, 40_000];

/**
 * Вернуть пассу продажу и цену ключом клиента. `healed` — Roblox подтвердил:
 * пасс снова продаётся ровно за `price` (или Roblox недоступен, а PATCH принят).
 */
export async function healPassByKey(
  db: HealDb,
  opts: { orderId: string; userId: string | null; nick: string | null; gamepassId: string; price: number },
  deps: { sleep?: (ms: number) => Promise<void> } = {},
): Promise<HealOutcome> {
  const nick = opts.nick?.trim();
  if (!nick) return "no_key";
  const stored = (opts.userId ? await loadRobloxApiKeyForUser(db, opts.userId, nick) : null)
    ?? await loadRobloxApiKey(db, nick);
  if (!stored) return "no_key";
  const universeId = await createdUniverse(db, opts.orderId, opts.gamepassId);
  if (!universeId) return "no_universe";
  const ok = await patchGamePassOnSaleDirect(stored.key, universeId, Number(opts.gamepassId), opts.price);
  if (!ok) return "failed";
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (const ms of HEAL_VERIFY_DELAYS_MS) {
    await sleep(ms);
    const after = await getGamepassDetails(opts.gamepassId).catch(() => null);
    if (!after || after.validationSkipped) return "healed"; // Roblox молчит — PATCH принят, верим ему
    if (after.isActive && Math.abs(after.price - opts.price) <= 2) return "healed";
  }
  return "failed";
}

const nf = (n: number): string => n.toLocaleString("ru-RU");

/** Сообщение клиенту: поправили сами. HTML для TG, VK снимает теги. */
export function passHealedText(kind: "off_sale" | "price", opts: { price: number; was?: number | null }): string {
  const head = kind === "off_sale"
    ? "🔧 <b>Геймпасс сняли с продажи</b> — ключ от аккаунта у нас, включили продажу сами ✓"
    : `🔧 <b>Цена геймпасса изменилась</b>${opts.was ? ` (стала ${nf(opts.was)} R$)` : ""} — ключ у нас, вернули ${nf(opts.price)} R$ сами ✓`;
  return `${head}\n\nЗаказ по-прежнему в очереди на выкуп — делать ничего не нужно. Выкупим — сразу напишем.`;
}

/** Сообщение клиенту: ключа нет — что поправить. */
export function passBrokenText(kind: "off_sale" | "price", opts: { price: number; was?: number | null }): string {
  const head = kind === "off_sale"
    ? "⚠️ <b>Геймпасс сняли с продажи</b> — пока он не продаётся, выкупить не можем."
    : `⚠️ <b>Цена геймпасса изменилась</b>: сейчас ${opts.was ? `${nf(opts.was)} R$` : "другая"}, а нужна <b>${nf(opts.price)} R$</b> — с другой ценой выкупить не можем.`;
  return (
    `${head}\n\n` +
    `Поправьте, пожалуйста: create.roblox.com → ваша игра → Monetization → Passes → этот геймпасс → ` +
    `${kind === "off_sale" ? "включите продажу (Item for Sale)" : `цена ${nf(opts.price)} R$`} → Save.\n\n` +
    "Проверим сами и выкупим — писать нам не нужно."
  );
}
