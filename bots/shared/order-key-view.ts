/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Блок «Ключ» в карточке заказа (13.12.2026, холст пути клиента, этап 8 —
   вопрос владельца «какой ключ у клиента и что им создано»).

   Одним блоком: чей ключ и совпал ли с ником заказа, права (галочками, как их
   отдал Roblox), где и когда прислан, что этим ключом создано по заказу и все
   попытки. Данные уже в базе: `RobloxApiKey` (права, исход, время проверки),
   `RobloxKeyOutcome` (каждая попытка с кодом заказа), событие заказа
   `AUDIT_GAMEPASS_AUTOCREATED` (пасс, цена, игра). Здесь только сборка вида —
   ключ сам по себе в вид не попадает (его отдаёт отдельная кнопка «Показать»).
   ───────────────────────────────────────────────────────────────────────── */

import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";
import { keyOriginWords, storedKeyOrigin } from "./key-origin";

/** Человеческие названия исходов ключа — `/key_stats` в боте и блок «Ключ» в TWA. */
export const KEY_RESULT_LABEL: Record<string, string> = {
  ok: "создан пасс",
  no_universe: "нет плейса и права universe", games_hidden: "игру не видно, нет права universe", bad_key: "ключ не принят",
  key_disabled: "ключ выключен/просрочен", scope_wrong_universe: "не та строка universe (commerce-product/legacy)",
  bad_scope: "нет прав game-passes", bad_scope_write: "нет галочки write", key_other_account: "ключ с другого аккаунта",
  not_authorized: "ключ не к этой игре", bad_game_link: "кривая ссылка на игру", nick_not_found: "ник не найден",
  roblox_error: "Roblox отказал", network: "сеть", rate_limited: "лимит Roblox", bad_price: "цена",
  other_account: "ключ от другого аккаунта — сменить ник заказа", no_order: "нет заказа",
  claim_open: "открыт возврат на WB — заказ не создан", code_held: "код заморожен — заказ не создан",
  replaced: "заменён новым ключом", "stale:bad_key": "Roblox больше не узнаёт ключ", "stale:key_disabled": "ключ выключен",
};

export const keyResultLabel = (result: string | null | undefined): string =>
  result ? KEY_RESULT_LABEL[result] ?? result : "—";

const VIA_LABEL: Record<string, string> = { "tg-bot": "Telegram", "vk-bot": "ВК", site: "сайт", admin: "админ" };

/** Состояние ключа (`keyStateOf`) по-русски. */
const STATE_LABEL: Record<string, string> = {
  active: "работает", parked: "ждёт права", dead: "мёртвый", replaced: "заменён", gave_up: "клиент бросил", failed: "ошибка",
};

export interface OrderKeyRow {
  id: string;
  robloxUsername: string;
  state: string | null;
  lastResult: string | null;
  scopes: string[];
  introspectedAt: Date | null;
  origin?: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  createdPasses: number;
  lastOrderId: string | null;
}

export interface OrderKeyOutcomeRow { via: string; result: string; nick: string | null; createdAt: Date }
export interface OrderKeyCreatedRow { gamepassId: string; price: number | null; universeId: string | null; via: string | null; at: Date }

export interface OrderKeyView {
  /** Ключа по заказу нет — блок не рисуем. */
  empty: boolean;
  keyId: string | null;
  owner: string | null;
  /** Ник ключа совпал с ником заказа (без регистра). */
  matchesOrderNick: boolean | null;
  state: string;
  rights: { gamePass: boolean; universe: boolean; other: string[]; checkedAt: string | null } | null;
  /** «по ссылке» / «вручную»; `null` — ключ старше ссылки или прав не знаем. */
  how: string | null;
  sent: { via: string | null; at: string | null; saved: boolean };
  created: { gamepassId: string; price: number | null; universeId: string | null; at: string }[];
  attempts: { at: string; via: string; result: string; ok: boolean }[];
}

export function buildOrderKeyView(input: {
  orderNick: string | null;
  key: OrderKeyRow | null;
  outcomes: OrderKeyOutcomeRow[];
  created: OrderKeyCreatedRow[];
}): OrderKeyView {
  const { key, outcomes, created } = input;
  const empty = !key && outcomes.length === 0 && created.length === 0;
  const owner = key?.robloxUsername ?? outcomes.find((o) => o.nick)?.nick ?? null;
  const orderNick = input.orderNick?.trim().toLowerCase() || null;
  // Первая попытка по заказу — откуда ключ пришёл (бот, ВК, сайт, админ).
  const first = outcomes.length ? outcomes[outcomes.length - 1] : null;
  const scopes = key?.scopes ?? [];
  return {
    empty,
    keyId: key?.id ?? null,
    owner,
    matchesOrderNick: owner && orderNick ? owner.toLowerCase() === orderNick : null,
    state: key ? STATE_LABEL[key.state ?? ""] ?? keyResultLabel(key.lastResult) : outcomes.length ? "не сохранён" : "—",
    rights: key && (scopes.length || key.introspectedAt)
      ? {
        gamePass: scopes.includes(GAMEPASS_WRITE),
        universe: scopes.includes(UNIVERSE_WRITE),
        other: scopes.filter((s) => s !== GAMEPASS_WRITE && s !== UNIVERSE_WRITE),
        checkedAt: key.introspectedAt ? key.introspectedAt.toISOString() : null,
      }
      : null,
    how: key ? keyOriginWords(storedKeyOrigin(key)) : null,
    sent: {
      via: first ? VIA_LABEL[first.via] ?? first.via : null,
      at: (first?.createdAt ?? key?.createdAt)?.toISOString() ?? null,
      saved: Boolean(key),
    },
    created: created.map((c) => ({ gamepassId: c.gamepassId, price: c.price, universeId: c.universeId, at: c.at.toISOString() })),
    attempts: outcomes.slice(0, 12).map((o) => ({
      at: o.createdAt.toISOString(),
      via: VIA_LABEL[o.via] ?? o.via,
      result: keyResultLabel(o.result),
      ok: o.result === "ok",
    })),
  };
}
