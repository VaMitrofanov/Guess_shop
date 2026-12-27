import { buildCompletedMessages } from "../completed-messages";
import { whereRobuxScreen } from "../flows/pending";
import { FLOW } from "../flows/screen";
import { screenHtml, screenPlain } from "../screen-look";
import { buildRobuxEtaWbChat, WB_CODES_ARTICLE } from "../robux-eta";
import { asksPendingTime, codesTip, PENDING_TIMING } from "../robux-wait";
import { wbChatPendingCheckinMessage, wbChatCompletedMessage } from "../wb-chat-notify";

/* ⚡ Допродажа кодов после выкупа (19.11.2026). */
describe("промо кодов после выкупа", () => {
  const base = { amount: 1000, nick: "Kid", isDirectOrder: false, bonusGrantedAt: null, codeUnclaimed: false, completedCount: 1, bonusBalance: 0, discountGranted: false };
  it.each([
    ["за заказ ещё не было бонуса", { codeUnclaimed: true }],
    ["бонус на счёте", { bonusGrantedAt: new Date(), bonusBalance: 100 }],
    ["повторный клиент WB", { completedCount: 7 }],
    ["первый прямой заказ со скидкой", { isDirectOrder: true, discountGranted: true }],
    ["повторный прямой заказ", { isDirectOrder: true, completedCount: 3 }],
  ])("в боте при любом сценарии — кнопка витрины и четыре места, где взять код: %s", (_name, over) => {
    const { more, done } = buildCompletedMessages({ ...base, ...over });
    for (const text of [screenHtml(more), screenPlain(more)]) {
      expect(text).toContain("roblox.com/redeem");
      for (const place of ["https://robloxbank.ru/", "https://t.me/RobloxBankBot", "catalog/2401144806/", "catalog/1447864924/"]) expect(text).toContain(place);
    }
    expect((more.rows ?? []).flat().map((b) => b.id)).toContain(FLOW.codes);
    // Первое сообщение — только факт выкупа.
    expect(screenHtml(done)).not.toMatch(/redeem|Wildberries|скидк|бонус|отзыв/i);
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
    expect(codesTip()).toContain(`https://www.wildberries.ru/catalog/${id}/detail.aspx?targetUrl=GP`);
    expect(wbChatCompletedMessage(800, "Kid")).toContain(id);
  }
  expect(codesTip()).toContain("https://robloxbank.ru/");
  expect(codesTip()).toContain("https://t.me/RobloxBankBot");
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
  for (const render of [screenHtml, screenPlain]) {
    expect(render(whereRobuxScreen(orders, now, text)!)).toContain(PENDING_TIMING);
    expect(render(whereRobuxScreen(orders, now)!)).not.toMatch(/30 дней|5[–-]7/);
  }
});
