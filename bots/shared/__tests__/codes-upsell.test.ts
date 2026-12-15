import { buildCompletedMessages, CODES_UPSELL_PLAIN } from "../completed-messages";
import { buildRobuxEtaReply, buildRobuxEtaWbChat, WB_CODES_ARTICLE } from "../robux-eta";
import { asksPendingTime, PENDING_TIMING } from "../robux-wait";
import { wbChatPendingCheckinMessage, wbChatCompletedMessage } from "../wb-chat-notify";

/* ⚡ Допродажа кодов после выкупа (19.11.2026). */
describe("промо кодов после выкупа", () => {
  const base = { amount: 1000, nick: "Kid", isDirectOrder: false, bonusGrantedAt: null, codeUnclaimed: false, completedCount: 1, bonusBalance: 0, discountGranted: false };
  it("в боте — абзац и кнопка витрины кодов, при любом сценарии", () => {
    const m = buildCompletedMessages(base as never);
    expect(m.tgMsg2).toContain("roblox.com/redeem");
    expect(m.vkMsg2).toContain(CODES_UPSELL_PLAIN);
    expect(m.buttons.some((b) => b.command === "codes")).toBe(true);
  });
  it("в чате WB — артикулы без внешней рекламы и без срока Pending", () => {
    const eta = buildRobuxEtaWbChat([{ amount: 1000, completedAt: new Date(Date.now() - 3 * 86_400_000) }]);
    const done = wbChatCompletedMessage(1000, "Kid");
    for (const text of [eta?.text ?? "", done]) {
      expect(text).toContain(WB_CODES_ARTICLE);
      expect(text).not.toContain(PENDING_TIMING);
      expect(text).not.toMatch(/https?:\/\/(?!www\.roblox)/);
      expect(text).not.toMatch(/robloxbank\.ru/);
    }
  });
});

it("даёт оба артикула, сайт и бот за пределами WB", () => {
  for (const id of ["2401144806", "1447864924"]) {
    expect(CODES_UPSELL_PLAIN).toContain(`https://www.wildberries.ru/catalog/${id}/detail.aspx?targetUrl=GP`);
    expect(wbChatCompletedMessage(800, "Kid")).toContain(id);
  }
  expect(CODES_UPSELL_PLAIN).toContain("https://robloxbank.ru/");
  expect(CODES_UPSELL_PLAIN).toContain("https://t.me/RobloxBankBot");
});

it("повторная проверка WB без срока", () => {
  expect(wbChatPendingCheckinMessage(800, null)).not.toContain(PENDING_TIMING);
});

it.each(["где мои робуксы?", "как проверить?", "когда выкупите", "сколько стоит", "долго, в Pending 0", "хочу возврат, долго"])("без срока по умолчанию — %s", text => {
  expect(asksPendingTime(text)).toBe(false);
});
it.each(["сколько ещё ждать?", "уже 8 дней", "когда придут робуксы?", "долго", "до сих пор нет"])("срок только по запросу — %s", text => {
  const now = new Date();
  const orders = [{ completedAt: new Date(Date.now() - 86400000), amount: 10000 }];
  const wb = buildRobuxEtaWbChat(orders, now, text)!.text;
  expect(wb).toContain(PENDING_TIMING);
  expect(wb.length).toBeLessThanOrEqual(1000);
  expect(wb).toContain("2401144806");
  for (const fmt of ["html", "plain"] as const) {
    expect(buildRobuxEtaReply(orders, fmt, now, text)!.text).toContain(PENDING_TIMING);
    expect(buildRobuxEtaReply(orders, fmt, now)!.text).not.toMatch(/30 дней|5[–-]7/);
  }
});
