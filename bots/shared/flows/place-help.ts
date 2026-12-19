/* ─────────────────────────────────────────────────────────────────────────────
   Ключ годный, а игры нет (или не видна) — один сценарий на TG и ВК
   (волна 2, 14.12.2026; были `sendPlaceHelpTg` и `sendPlaceHelpVk`, 64 %).

   Почти всегда это новый аккаунт без плейса (20.10.2026). Шаги — право ключу,
   Studio запасным — уже на экране отказа (`questKeyFailScreen`, 11.12.2026):
   одно сообщение вместо трёх-пяти. Здесь — запись в ленту заказа, карточка
   админам (если хроника в беседе включена, не чаще раза на человека) и
   ожидание того же ключа.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { adminTargets, chronicleInChat } from "../admin-route";
import { placeHelpAdminText, recordPlaceHelp, shouldNotifyPlaceHelp, type PlaceHelpClient } from "../no-place-notice";
import { tgSend } from "../notify";
import type { KeyPending } from "./stray-key";
import type { FlowVia } from "./screen";

export interface PlaceHelpChannel {
  via: FlowVia;
  /** «tg:<id>» / «vk:<id>» — антиспам карточки админам. */
  userKey: string;
  /** Подпись человека в карточке. */
  buyer: string;
  /** Бот уже ждёт ключ — шаг не перезаписываем. */
  awaitingKey(): boolean;
  awaitKey(pending: KeyPending): void;
}

export async function sendPlaceHelp(
  db: PrismaClient,
  ch: PlaceHelpChannel,
  verdict: string,
  info: { wbCode: string | null; denomination: number | null; nick: string | null },
): Promise<void> {
  const shown = { via: ch.via, verdict, ...info, buyer: ch.buyer };
  void recordPlaceHelp(db as unknown as PlaceHelpClient, shown);
  if (chronicleInChat() && shouldNotifyPlaceHelp(ch.userKey)) {
    const card = placeHelpAdminText(shown);
    void adminTargets("action", { loud: true })
      .then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))))
      .catch(() => undefined);
  }
  if (info.wbCode && info.nick && info.denomination && !ch.awaitingKey()) {
    ch.awaitKey({ wbCode: info.wbCode, denomination: info.denomination, nick: info.nick });
  }
}
