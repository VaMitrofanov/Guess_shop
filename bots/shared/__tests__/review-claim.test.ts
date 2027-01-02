jest.mock("../db", () => ({ db: {} }));
jest.mock("../notify", () => ({ tgSend: jest.fn().mockResolvedValue({ ok: true }), vkSend: jest.fn().mockResolvedValue(true) }));
jest.mock("../wb-delivery-api", () => ({ fetchGateFeedbacks: jest.fn() }));

import { checkReviewOnWb, reviewAutoApprovable, reviewBuyerText, reviewCheckLine } from "../review-claim";

const NM = 939574441;
const ORDER_AT = new Date("2026-11-15T10:00:00Z");
function db(buyerName = "Тимофей") {
  return {
    wbOrder: { findUnique: jest.fn().mockResolvedValue({ wbCode: "W34975Z" }) },
    wbMarketplaceOrder: {
      findFirst: jest.fn().mockResolvedValue({ nmId: NM, buyerName, wbCreatedAt: ORDER_AT, firstSeenAt: ORDER_AT }),
      findMany: jest.fn().mockResolvedValue([
        { nmId: NM, wbCreatedAt: ORDER_AT, firstSeenAt: ORDER_AT, buyerName, wbCode: { code: "W34975Z" } },
        { nmId: NM, wbCreatedAt: new Date("2026-11-15T14:00:00Z"), firstSeenAt: ORDER_AT, buyerName: "Другой", wbCode: { code: "OTHER00" } },
      ]),
    },
  };
}
const fb = (over: Record<string, unknown> = {}) => ({
  id: "F1", productValuation: 5, userName: "Тимофей", nmId: NM, text: "Всё пришло, спасибо",
  createdDate: "2026-11-22T10:00:00Z", lastOrderCreatedAt: "2026-11-15T09:59:58Z", photoLinks: [{ fullSize: "x" }], ...over,
});
const load = (feedbacks: unknown[]) => async () => ({ feedbacks, complete: true }) as never;

describe("отзыв сверяем с WB, а не по кнопке (W34975Z, 29.11.2026)", () => {
  it("отзыв этого заказа ★5 с текстом и фото — начисляем сами", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([fb()]) });
    expect(c).toMatchObject({ kind: "found", exact: true, stars: 5, photos: 1, hasText: true });
    expect(reviewAutoApprovable(c)).toBe(true);
    expect(reviewCheckLine(c)).toContain("отзыв этого заказа");
  });

  it("отзыва в WB нет — не «Отзыв получен», а «пока не видим»", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([]) });
    expect(c.kind).toBe("none");
    expect(reviewAutoApprovable(c)).toBe(false);
    expect(reviewBuyerText(c)).toContain("пока не видим");
    expect(reviewCheckLine(c)).toContain("НЕТ");
  });

  it("отзыв другого заказа (по времени заказа WB) — не наш", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([fb({ lastOrderCreatedAt: "2026-11-15T13:59:58Z" })]) });
    expect(c.kind).toBe("none");
  });

  it("без фото — говорим, чего не хватает, сами не начисляем", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([fb({ photoLinks: [] })]) });
    expect(reviewAutoApprovable(c)).toBe(false);
    expect(reviewBuyerText(c)).toContain("фото");
  });

  it("совпадение только по имени (WB не дал время заказа) — сами не начисляем", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([fb({ lastOrderCreatedAt: null })]) });
    expect(c).toMatchObject({ kind: "found", exact: false });
    expect(reviewAutoApprovable(c)).toBe(false);
  });

  it("★3 — человеку", async () => {
    const c = await checkReviewOnWb("o1", { db: db(), loadFeedbacks: load([fb({ productValuation: 3 })]) });
    expect(reviewAutoApprovable(c)).toBe(false);
  });
});
