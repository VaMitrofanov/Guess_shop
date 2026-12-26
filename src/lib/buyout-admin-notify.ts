import { noteBuyoutDone } from "../../bots/shared/buyout-notice";
import { prisma } from "@/lib/prisma";

interface RetailBuyoutAdminInput {
  source: "twa-order" | "twa-account";
  gamepassId: string;
  chargedPrice: number;
  wbCode?: string | null;
  amount?: number | null;
  donorName?: string | null;
  sellerName?: string | null;
  balance?: number | null;
}

/** Выкуп из админки подтверждён. Текст и место (сводка или увед) — общие с ботом: `bots/shared/buyout-notice.ts`. */
export async function notifyRetailBuyoutAdmins(input: RetailBuyoutAdminInput): Promise<void> {
  await noteBuyoutDone(prisma, {
    from: input.source === "twa-order" ? "TWA" : "поиск",
    gamepassId: input.gamepassId,
    charged: input.chargedPrice,
    wbCode: input.wbCode,
    amount: input.amount,
    account: input.donorName,
    seller: input.sellerName,
    balance: input.balance,
  });
}
