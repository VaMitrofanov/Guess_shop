/** Как проходы по ключам (`parked-key.ts`) пишут покупателю и админам: общее для часового прохода и слежки за правами. */
import { sendAdminOrderCard } from "../shared/admin";
import { sendAdminNotice } from "../shared/admin-notice";
import { db } from "../shared/db";
import type { ParkedSweepDeps } from "../shared/parked-key";
import { screenPictureBytes } from "../shared/screen-pictures";
import { sendBuyerAnywhere } from "../shared/wb-chat-key";

export const parkedKeyDeps: ParkedSweepDeps = {
  // Нет бота или он не дошёл (вход через VK ID без диалога) — чат WB (29.11.2026).
  sendBuyer: async (user, message, wbCode) => { await sendBuyerAnywhere(db, user, message, wbCode, { picture: screenPictureBytes }); },
  alertAdmins: sendAdminNotice,
  orderCard: async (order, opts) => {
    await sendAdminOrderCard({
      id: order.id, amount: order.amount, gamepassUrl: order.gamepassUrl,
      platform: order.platform === "VK" ? "VK" : "TG", orderSource: order.orderSource,
      wbCode: order.wbCode, userDisplay: "отложенный ключ", createdAt: order.createdAt,
      creatorName: order.robloxUsername ?? undefined, viaKey: true, heldReason: opts.heldReason,
    });
  },
};
