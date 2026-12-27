/* ─────────────────────────────────────────────────────────────────────────────
   ✏️ Смена ника в заказе — одна операция для ИИ и админской кнопки (29.11.2026).

   Кейс JDDR6UB: покупатель нажал «Изменить ник», бот ответил «всё принято»,
   потом трижды писал «ник не тот» — воркер звал человека, человек не пришёл,
   заказ выкупили на чужой аккаунт. Владелец: «ИИ должен не звать человека, а
   менять ник, если этого просит клиент».

   Робуксы уходят ВЛАДЕЛЬЦУ ПАССА, а не нику в карточке. Поэтому сменить ник —
   это не переписать поле, а:
   • заказ ждёт пасс — запомнить ник (пасс потом примут только с этого ника);
   • пасс уже стоит, а ник другой — снять пасс (заказ снова ждёт пасс на новом
     нике) и, если на новом нике уже есть всё нужное (один пасс, а заказу
     больше 1500 R$ — набор), сразу поставить;
   • выкуп идёт (IN_PROGRESS) или прошёл — не трогаем: робуксы не вернуть.
   Все записи — `updateMany` с условием статуса: выкуп, начавшийся между
   чтением и записью, побеждает смену ника.
   ───────────────────────────────────────────────────────────────────────── */

import { ownedFromSearch, searchGamepassesByNick, type GamepassSearchOutcome } from "./gamepass-search";
import { closingPasses, expectedGamepassPrice, needText, passPricesFor, type ClosingPass } from "./gamepass-plan";
import { moveOrder, type OrderMoveDb } from "./order-status";
import { exactCode } from "./search-keys";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const ROBLOX_NICK_FORMAT = /^[A-Za-z0-9_]{3,20}$/;
const CHANGEABLE = ["AWAITING_GAMEPASS", "REJECTED", "PENDING", "ERROR"] as const;

export type NickChangeResult =
  | { kind: "bad_nick" }
  | { kind: "no_order" }
  | { kind: "not_found"; nick: string }
  | { kind: "roblox_down" }
  | { kind: "same"; nick: string }
  | { kind: "locked"; status: string; nick: string | null }
  | { kind: "raced" }
  /**
   * Ник записан. `detached` — снят пасс старого ника; `attachedPassIds` — сразу
   * поставлены пассы нового (пусто — ждём от клиента пассы за `prices`).
   */
  | { kind: "changed"; from: string | null; to: string; detached: string | null; attachedPassIds: string[]; prices: number[]; gamesHidden: boolean };

function appendNote(note: string | null | undefined, line: string): string {
  const current = note?.trim() ?? "";
  const combined = current ? `${current}\n${line}` : line;
  return combined.length <= 2000 ? combined : combined.slice(combined.length - 2000);
}

export interface NickChangeDeps {
  search?: (nick: string, price: number) => Promise<GamepassSearchOutcome>;
  /** Поставить пассы нового ника (те же защёлки, что у `attach_gamepass`). */
  attach?: (orderId: string, passes: ClosingPass[]) => Promise<boolean>;
  now?: () => Date;
}

async function defaultAttach(db: Db, orderId: string, passes: ClosingPass[], nick: string): Promise<boolean> {
  const { attachClosingPasses } = await import("./wb-chat-gamepass");
  // Заново: ник и статус только что записаны, а карточке выкупа нужны свежие.
  const order = await db.wbOrder.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "AWAITING_GAMEPASS" || order.heldAt) return false;
  return Boolean(await attachClosingPasses(db, order, passes, nick));
}

export async function changeOrderNick(
  db: Db,
  input: { wbCode: string; nick: string; actor: string },
  deps: NickChangeDeps = {},
): Promise<NickChangeResult> {
  const nick = input.nick.trim().replace(/^@/, "");
  if (!ROBLOX_NICK_FORMAT.test(nick)) return { kind: "bad_nick" };
  const order = await db.wbOrder.findFirst({
    where: { wbCode: exactCode(input.wbCode) },
    select: { id: true, wbCode: true, status: true, amount: true, robloxUsername: true, gamepassUrl: true, gamepassId: true, adminNote: true, isDirectOrder: true },
  });
  if (!order) return { kind: "no_order" };
  if (!(CHANGEABLE as readonly string[]).includes(order.status)) return { kind: "locked", status: order.status, nick: order.robloxUsername };

  const found = await (deps.search ?? searchGamepassesByNick)(nick, expectedGamepassPrice(order.amount)).catch(() => null);
  if (!found) return { kind: "roblox_down" };
  if (found.status === "user_not_found") return { kind: "not_found", nick };
  // Регистр ника — как у Roblox, если он его вернул (поиск отдаёт sellerName).
  const canonical = (found.status === "ok" ? found.all[0]?.sellerName : null) || nick;

  const hasPass = Boolean(order.gamepassUrl || order.gamepassId);
  if (order.robloxUsername && order.robloxUsername.toLowerCase() === canonical.toLowerCase()) {
    return { kind: "same", nick: order.robloxUsername };
  }

  const now = deps.now?.() ?? new Date();
  const stamp = now.toISOString().slice(0, 16).replace("T", " ");
  const detached = hasPass ? (order.gamepassId ?? order.gamepassUrl) : null;
  const note = `[НИК-СМЕНА ${stamp}] ${order.robloxUsername ?? "—"} → ${canonical} (${input.actor})${detached ? `; снят пасс ${detached} — он был не на этом нике` : ""}`;
  const data: Record<string, unknown> = {
    robloxUsername: canonical,
    probableNick: canonical,
    probableNickAt: now,
    adminNote: appendNote(order.adminNote, note),
  };
  const saved: boolean = await db.$transaction(async (tx: Db) => {
    if (!hasPass) return (await tx.wbOrder.updateMany({ where: { id: order.id, status: order.status }, data })).count > 0;
    const { moved } = await moveOrder(tx as OrderMoveDb, {
      orderId: order.id, from: order.status, to: "AWAITING_GAMEPASS", actor: input.actor, reason: "ник сменили, пасс был не на нём",
      data: { ...data, gamepassUrl: null, gamepassId: null, pendingAt: null, buyoutErrorCode: null, adminId: null },
      extra: { wbCode: order.wbCode },
    });
    if (moved) await tx.wbOrderGamepass.deleteMany({ where: { orderId: order.id, purchasedAt: null } });
    return moved;
  });
  if (!saved) return { kind: "raced" };

  // На новом нике уже есть всё, что нужно заказу, — ставим сразу.
  let attachedPassIds: string[] = [];
  const passes = found.status === "ok" ? closingPasses(order.amount, ownedFromSearch(found.all)) : null;
  if (passes && !order.isDirectOrder) {
    const ok = await (deps.attach ?? ((id, list) => defaultAttach(db, id, list, canonical)))(order.id, passes).catch(() => false);
    if (ok) attachedPassIds = passes.map((pass) => pass.gamepassId);
  }
  const gamesHidden = found.games?.visibility === "hidden";
  return { kind: "changed", from: order.robloxUsername, to: canonical, detached, attachedPassIds, prices: passPricesFor(order.amount), gamesHidden };
}

/** Что сказать модели (и через неё — покупателю). Без сроков и мест в очереди. */
export function nickChangeToolText(r: NickChangeResult): string {
  switch (r.kind) {
    case "bad_nick": return "Ник Roblox — 3–20 латинских букв, цифр или _. Уточни у покупателя точный ник.";
    case "no_order": return "Заказ по коду не найден — сначала find_order.";
    case "not_found": return `Аккаунта «${r.nick}» в Roblox нет. Попроси точный ник из профиля (логин, не отображаемое имя).`;
    case "roblox_down": return "Roblox сейчас не ответил — ник не меняли. Попроси покупателя подождать минуту и попробуй ещё раз.";
    case "same": return `В заказе уже стоит ник ${r.nick} — менять нечего. Скажи покупателю, что заказ оформлен на ${r.nick}.`;
    case "raced": return "Заказ как раз ушёл в выкуп — ник поменять не успели. Скажи честно и эскалируй.";
    case "locked":
      return r.status === "COMPLETED"
        ? `Заказ уже выкуплен на ник ${r.nick ?? "из пасса"}: робуксы отправлены владельцу пасса, который был в заказе, и вернуть или перенести их нельзя. Скажи это прямо, без обещаний «поменяем». Если покупатель настаивает или это ошибка нашей стороны — эскалируй (category wrong_account).`
        : r.status === "IN_PROGRESS"
          ? "Заказ прямо сейчас выкупается — ник уже не поменять. Скажи честно и эскалируй, чтобы менеджер проверил."
          : `Заказ в статусе ${r.status} — ник не меняют, эскалируй.`;
    case "changed": {
      const head = `✅ Ник в заказе сменён: ${r.from ?? "—"} → ${r.to}.`;
      if (r.attachedPassIds.length) {
        const many = r.attachedPassIds.length > 1;
        return `${head} На аккаунте ${r.to} нашли ${many ? "все нужные пассы" : "пасс нужной цены"} (ID ${r.attachedPassIds.join(", ")}) и поставили ${many ? "их" : "его"} — заказ в очереди на выкуп. Скажи покупателю, что ник поменяли и ${many ? "пассы уже приняты" : "пасс уже принят"}; сроки не называй.`;
      }
      const hidden = r.gamesHidden ? " Игры этого аккаунта скрыты — поэтому лучше прислать ссылку или ID пасса." : "";
      return `${head}${r.detached ? " Прежний пасс был не на этом аккаунте — его сняли, заказ снова ждёт пасс." : ""} ${needText(r.prices)} на аккаунте ${r.to}: попроси создать (или прислать ссылку/ID, если уже есть) — ${r.prices.length > 1 ? "каждый пасс" : "пасс"} поставь через attach_gamepass.${hidden}`;
    }
  }
}
