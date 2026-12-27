import { orderRef, type AdminNotice } from "./notify-format";
import type { ConflictReason } from "./cross-platform-claim";

/* Увед админам о коде, который открывают вторым аккаунтом. Слова клиенту — `flows/second-account.ts`. */

const PLATFORM_WORD = { TG: "Telegram", VK: "ВКонтакте" } as const;
type PlatformKey = keyof typeof PLATFORM_WORD;

const CONFLICT_WHY: Record<ConflictReason, string> = {
  owner_has_same_platform: "у владельца кода уже есть аккаунт на этой же площадке — это две разные учётки, а не переход",
  claimant_has_own_orders: "у предъявителя своя история заказов, а владельца кода не спросить",
};

/**
 * Алерт админам — только про настоящий второй аккаунт: до 12.09.2026 сюда
 * попадал и сам владелец при повторном входе (4 из 4 срабатываний за сутки были
 * ложными), и сигнал перестал что-либо значить.
 */
export function xlinkConflictNotice(input: {
  code: string;
  denomination: number | null;
  ownerLabel: string;
  claimantLabel: string;
  platform: PlatformKey;
  reason: ConflictReason;
}): AdminNotice {
  return {
    marker: "urgent",
    zone: "САЙТ",
    title: "код активируют вторым аккаунтом",
    lines: [
      orderRef(input, [input.ownerLabel]),
      `👤 Пытался: ${input.claimantLabel} (${PLATFORM_WORD[input.platform]})`,
      `🕵️ ${CONFLICT_WHY[input.reason]}`,
    ],
    next: "проверить, кому код принадлежит, и при подтверждении заморозить его",
  };
}
