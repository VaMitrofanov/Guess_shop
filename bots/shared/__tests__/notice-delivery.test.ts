jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async () => 1) }));
jest.mock("../admin-digest", () => ({ queueAdminDigest: jest.fn(async () => undefined) }));
jest.mock("../wb-chat-notify", () => ({ ...jest.requireActual("../wb-chat-notify"), notifyBuyerViaWbChat: jest.fn(async () => ({ sent: false, reason: "no_chat" })) }));

import { queueAdminDigest } from "../admin-digest";
import { sendAdminNotice } from "../admin-notice";
import { recordCompletedNotice } from "../notice-delivery";
import { noticeText, telegramHtmlErrors } from "../testing/notice";
import { notifyBuyerViaWbChat } from "../wb-chat-notify";
import { completedNoticeAuditLine } from "../notice-delivery";

/* Строка следа доставки — то, что админ читает в карточке заказа. По 49ANALQ
   её не было вовсе, и «не дошло» выглядело неотличимо от «отправлено». */

describe("след доставки уведомления о выкупе", () => {
  it("недоставка называется прямо", () => {
    const line = completedNoticeAuditLine({ delivered: false, bonusDelivered: false, channel: "tg" }, "2026-09-08 19:00");
    expect(line).toContain("[УВЕД-НЕ-ДОШЛО 2026-09-08 19:00]");
    expect(line).toContain("TG");
    expect(line).toContain("покупатель НЕ знает");
  });

  it("дошло главное, не дошло бонусное — это отдельный случай", () => {
    const line = completedNoticeAuditLine({ delivered: true, bonusDelivered: false, channel: "vk" }, "s");
    expect(line).toContain("о выкупе сказали");
    expect(line).toContain("не дошло");
    expect(line).not.toContain("НЕ ДОШЛО");
  });

  it("успех тоже оставляет след — иначе «нет строки» значило бы и то, и другое", () => {
    expect(completedNoticeAuditLine({ delivered: true, bonusDelivered: true, channel: "tg" }, "s"))
      .toContain("покупатель извещён о выкупе");
  });

  it("клиент без TG и VK: сказать некому, и это видно", () => {
    expect(completedNoticeAuditLine({ delivered: false, bonusDelivered: false, channel: "none" }, "s"))
      .toContain("сказать о выкупе некому");
  });
});

describe("исход доставки «выкуплено»", () => {
  const notice = sendAdminNotice as jest.Mock;
  const digest = queueAdminDigest as jest.Mock;
  const viaWb = notifyBuyerViaWbChat as jest.Mock;
  beforeEach(() => { notice.mockClear(); digest.mockClear(); viaWb.mockClear(); });

  const run = async (result: { delivered: boolean; bonusDelivered: boolean; channel: "tg" | "vk" | "none" }) => {
    const notes: string[] = [];
    const db = { wbOrder: {
      findUnique: async () => ({ adminNote: "старое" }),
      update: async (args: unknown) => { notes.push((args as { data: { adminNote: string } }).data.adminNote); },
    }, wbMarketplaceOrder: {}, adminDigestItem: {} };
    await recordCompletedNotice(db, { orderId: "o1", wbCode: "49ANALQ", amount: 1000, userDisplay: "Аня <3", result });
    return notes;
  };

  it("дошло всё — только строка в заметке", async () => {
    expect((await run({ delivered: true, bonusDelivered: true, channel: "tg" }))[0]).toMatch(/^старое\n\[УВЕД /);
    expect(viaWb).not.toHaveBeenCalled();
    expect(digest).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it("не дошло никак — красный увед с тем, что сделать", async () => {
    const notes = await run({ delivered: false, bonusDelivered: false, channel: "vk" });
    expect(notes[0]).toContain("[УВЕД-НЕ-ДОШЛО");
    const args = notice.mock.calls[0];
    expect(args[0]).toMatchObject({ marker: "urgent", title: "покупатель НЕ извещён о выкупе" });
    expect(args[1]).toEqual({ code: "49ANALQ" });
    const text = noticeText(args);
    expect(text).toContain("Аня &lt;3");
    expect(text).toContain("написать покупателю лично");
    expect(telegramHtmlErrors(text)).toEqual([]);
  });

  it("сказали через чат WB — человек знает, будить некого: строка в сводку", async () => {
    viaWb.mockResolvedValueOnce({ sent: true });
    const notes = await run({ delivered: false, bonusDelivered: false, channel: "vk" });
    expect(notes[0]).toContain("чат WB: о выкупе сказали там");
    expect(notice).not.toHaveBeenCalled();
    expect(digest.mock.calls[0][1]).toContain("сказали в чат WB");
  });

  it("не дошло только второе сообщение — тоже в сводку, чат WB не трогаем", async () => {
    await run({ delivered: true, bonusDelivered: false, channel: "tg" });
    expect(viaWb).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
    expect(digest).toHaveBeenCalledTimes(1);
  });
});
