/* ─────────────────────────────────────────────────────────────────────────────
   Скрытая игра покупателя мешает автовыкупу (29.11.2026).

   Кого трогаем: заказы «К выкупу», которые автовыкуп RBXRUBY пропустил с
   причиной «игра покупателя скрыта» (берём из последнего снимка тика в
   `WbSyncCursor` stream `rbxruby`), и только если повторная проверка у Roblox
   подтверждает, что игра действительно скрыта.

   Что делаем, по порядку:
   1. Есть ключ покупателя и номер игры (пасс создавали по ключу) — пробуем
      открыть игру сами: Open Cloud `PATCH /cloud/v2/universes/{id}`
      `visibility=PUBLIC` (нужно право `universe:write`; у старых ключей его нет —
      тогда Roblox отказывает, и мы идём к шагу 2).
   2. Один раз пишем покупателю в TG/ВК, как открыть игру. Без сроков: «открытая
      игра ускоряет выкуп» (владелец).
   Каждый исход — строка в заметке заказа и событие `GAME_OPEN_*` (дедуп).
   ───────────────────────────────────────────────────────────────────────── */

import { loadRobloxApiKey, type RobloxApiKeyClient } from "./roblox-api-key-store";
import { openGameMessage, passGameVisibility } from "./game-visibility";
import { getGamepassDetails } from "./roblox";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type GameOpenSweepDeps = {
  sendBuyer: (user: { tgId: string | null; vkId: string | null }, text: string) => Promise<boolean>;
};

export type GameOpenSweepResult = { checked: number; opened: number; nudged: number; skippedPublic: number };

const NUDGE = "GAME_OPEN_NUDGE";
const OPENED = "GAME_OPEN_BY_KEY";

/**
 * Ник владельца пасса. У прямых заказов ника в заказе часто нет (DIR-I9RVINCT,
 * 29.11: 2600 R$ без сообщения — проверка видимости без ника = «unknown»).
 */
export async function passOwnerNick(gamepassId: string): Promise<string | null> {
  const d = await getGamepassDetails(gamepassId).catch(() => null);
  if (d?.creatorName) return d.creatorName;
  if (!d?.creatorId) return null;
  try {
    const res = await fetch(`https://users.roblox.com/v1/users/${encodeURIComponent(String(d.creatorId))}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return ((await res.json()) as { name?: string }).name ?? null;
  } catch {
    return null;
  }
}

/** Открыть игру ключом покупателя. true — Roblox принял. */
export async function openUniverseWithKey(key: string, universeId: string): Promise<{ ok: boolean; status: number; detail: string }> {
  try {
    const res = await fetch(`https://apis.roblox.com/cloud/v2/universes/${encodeURIComponent(universeId)}?updateMask=visibility`, {
      method: "PATCH",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ visibility: "PUBLIC" }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, detail: text.slice(0, 200) };
  } catch (e) {
    return { ok: false, status: 0, detail: e instanceof Error ? e.message : String(e) };
  }
}

async function note(db: Db, orderId: string, line: string): Promise<void> {
  const o = await db.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true } }).catch(() => null);
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const next = `[ИГРА ${stamp}] ${line}`;
  await db.wbOrder.update({ where: { id: orderId }, data: { adminNote: o?.adminNote ? `${o.adminNote}\n${next}`.slice(-2000) : next } }).catch(() => undefined);
}

export async function runGameOpenSweep(db: Db, deps: GameOpenSweepDeps): Promise<GameOpenSweepResult> {
  const out: GameOpenSweepResult = { checked: 0, opened: 0, nudged: 0, skippedPublic: 0 };
  const cursor = await db.wbSyncCursor.findUnique({ where: { stream: "rbxruby" } }).catch(() => null);
  const skipped = ((cursor?.metadata as { snapshot?: { report?: { skipped?: Array<{ code: string; reason: string }> } } } | null)?.snapshot?.report?.skipped ?? [])
    .filter((s) => /скрыта/.test(s.reason))
    .map((s) => s.code);
  if (!skipped.length) return out;

  const orders = await db.wbOrder.findMany({
    where: { wbCode: { in: skipped }, status: "PENDING", isTest: false, heldAt: null },
    select: {
      id: true, wbCode: true, amount: true, gamepassId: true, robloxUsername: true,
      user: { select: { tgId: true, vkId: true } },
      splitGamepasses: { where: { purchasedAt: null }, orderBy: { position: "asc" }, take: 1, select: { gamepassId: true, amount: true } },
      events: { where: { type: { in: [NUDGE, OPENED] } }, select: { type: true } },
    },
  }).catch(() => []);

  for (const o of orders as Array<{
    id: string; wbCode: string; amount: number; gamepassId: string | null; robloxUsername: string | null;
    user: { tgId: string | null; vkId: string | null } | null;
    splitGamepasses: Array<{ gamepassId: string; amount: number }>;
    events: Array<{ type: string }>;
  }>) {
    if (o.events.some((e) => e.type === NUDGE)) continue; // уже писали — второй раз не дёргаем
    out.checked++;
    const gp = o.splitGamepasses[0]?.gamepassId ?? o.gamepassId;
    const amount = o.splitGamepasses[0]?.amount ?? o.amount;
    // Владелец: «сначала ВСЕГДА проверить, действительно ли скрыта».
    const nick = o.robloxUsername ?? (gp ? await passOwnerNick(gp) : null);
    const vis = await passGameVisibility(nick, gp, amount);
    if (vis !== "hidden") { if (vis === "public") out.skippedPublic++; continue; }

    // 1. Открыть ключом, если есть ключ и номер игры.
    if (!o.events.some((e) => e.type === OPENED) && nick && gp) {
      const audit = await db.orderEvent.findFirst({
        where: { type: "AUDIT_GAMEPASS_AUTOCREATED", payload: { path: ["gamepassId"], equals: gp } },
        select: { payload: true },
      }).catch(() => null);
      const universeId = (audit?.payload as { universeId?: string } | undefined)?.universeId;
      const stored = universeId ? await loadRobloxApiKey(db as RobloxApiKeyClient, nick) : null;
      if (universeId && stored?.key) {
        const r = await openUniverseWithKey(stored.key, universeId);
        await db.orderEvent.create({
          data: { orderId: o.id, type: OPENED, idempotencyKey: `game-open:key:${o.id}:${Date.now()}`, payload: { universeId, ok: r.ok, status: r.status, detail: r.detail } },
        }).catch(() => undefined);
        if (r.ok) {
          out.opened++;
          await note(db, o.id, `игру ${universeId} открыли ключом покупателя — автовыкуп подхватит`);
          continue;
        }
        await note(db, o.id, `открыть ключом не вышло (${r.status}${r.status === 403 ? ": у ключа нет права universe:write или Roblox требует анкету" : ""})`);
      }
    }

    // 2. Попросить покупателя (один раз).
    if (!o.user || (!o.user.tgId && !o.user.vkId)) continue;
    const sent = await deps.sendBuyer(o.user, openGameMessage()).catch(() => false);
    await db.orderEvent.create({
      data: { orderId: o.id, type: NUDGE, idempotencyKey: `game-open:nudge:${o.id}`, payload: { sent, at: new Date().toISOString() } },
    }).catch(() => undefined);
    if (sent) {
      out.nudged++;
      await note(db, o.id, "покупателю отправлено, как открыть игру");
    }
  }
  return out;
}
