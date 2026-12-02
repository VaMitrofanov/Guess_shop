/**
 * 🔎 Пруф плохого отзыва (01.12.2026): точная привязка по отчёту заказов WB и
 * текст для покупателя «я не оставлял отзыв». Данные — живой T3NHGFK.
 */
import { applyExactOrderTimes, attributeFeedbacks, exactBadReview, type GateOrder, type WbFeedback } from "../buyout-gate";
import { buildReviewProof, loadReviewProofs, mskStamp, reviewProofAiLine, reviewProofBuyerText, REVIEW_PROOF_STREAM } from "../review-proof";

const NM = 967446616;
const review = (over: Partial<WbFeedback> = {}): WbFeedback => ({
  id: "33Y8spVT", productValuation: 1, userName: "Евгений", productDetails: { nmId: NM },
  createdDate: "2026-11-23T14:17:04.149Z", lastOrderCreatedAt: "2026-11-21T16:30:16Z", text: "воду ничего не работает", ...over,
});
const cand = (code: string, rid: string, at: string, buyerName: string | null = null) =>
  ({ code, rid, nmId: NM, at: new Date(at), buyerName });
const order = (wbCode: string, createdAt = "2026-11-21T16:30:44Z"): GateOrder =>
  ({ wbCode, createdAt: new Date(createdAt), nmId: NM, buyerName: "Евгений", staleCheck: false });

describe("applyExactOrderTimes — второй документ WB", () => {
  it("секунда покупки из отзыва = секунда заказа в отчёте WB → точная привязка", () => {
    const f = review();
    const cs = [cand("T3NHGFK", "eBb.r1", "2026-11-21T16:30:44Z", "Евгений"), cand("OTHER01", "eBb.r2", "2026-11-21T16:31:00Z", "Ольга")];
    attributeFeedbacks([f], cs);
    applyExactOrderTimes([f], cs, new Map([["eBb.r1", Date.parse("2026-11-21T16:30:16Z")], ["eBb.r2", Date.parse("2026-11-21T16:30:40Z")]]));
    expect(f.orderCodes).toEqual(["T3NHGFK"]);
    expect(f.exactOrder).toBe(true);
    expect(exactBadReview(order("T3NHGFK"), [f])?.id).toBe("33Y8spVT");
  });

  it("отчёт есть, а секунда не совпала ни с одним заказом — не морозим, даже если окно привязало", () => {
    const f = review();
    const cs = [cand("NEAR001", "eX.r1", "2026-11-21T16:31:00Z")];
    attributeFeedbacks([f], cs);
    expect(f.orderCodes).toEqual(["NEAR001"]);
    applyExactOrderTimes([f], cs, new Map([["eX.r1", Date.parse("2026-11-21T16:30:59Z")]]));
    expect(f.exactOrder).toBe(false);
    expect(exactBadReview(order("NEAR001", "2026-11-21T16:31:00Z"), [f])).toBeNull();
  });

  it("корзина в одну секунду — отзыв на все её заказы (Алла: 6MSRRFW + XXQEMRE)", () => {
    const f = review({ userName: "Алла", lastOrderCreatedAt: "2026-10-31T09:27:53Z" });
    const cs = [cand("6MSRRFW", "a1", "2026-10-31T09:28:10Z", "Алла"), cand("XXQEMRE", "a2", "2026-10-31T09:28:11Z", "Алла")];
    applyExactOrderTimes([f], cs, new Map([["a1", Date.parse("2026-10-31T09:27:53Z")], ["a2", Date.parse("2026-10-31T09:27:53Z")]]));
    expect(f.orderCodes?.sort()).toEqual(["6MSRRFW", "XXQEMRE"]);
  });
});

describe("пруф для покупателя", () => {
  const proof = buildReviewProof({
    code: "T3NHGFK", wbOrderId: "6328022191", feedback: review(), orderAtMs: Date.parse("2026-11-21T16:30:16Z"),
    now: new Date("2026-12-01T10:00:00Z"),
  })!;

  it("собирается из отзыва и отчёта, секунда в секунду", () => {
    expect(proof.exact).toBe(true);
    expect(proof.stars).toBe(1);
    expect(mskStamp(proof.purchaseAt)).toBe("21.11.2026 19:30:16");
  });

  it("текст: факт, совпадение, следствие — без просьбы менять отзыв и без «близких»", () => {
    const text = reviewProofBuyerText(proof);
    expect(text).toContain("код ВБ T3NHGFK");
    expect(text).toContain("★1 от 23.11");
    expect(text).toContain("«воду ничего не работает»");
    expect(text).toContain("21.11.2026 в 19:30:16 по Москве");
    expect(text).toContain("ровно в эту секунду");
    expect(text).toContain("Пока этот отзыв стоит, выкуп по заказу не проводим.");
    expect(text).not.toMatch(/измен|удал|поменя|исправ|близк|родствен|семь/i);
    expect(text).not.toContain("6328022191");
  });

  it("не до секунды — не утверждаем «ровно в эту секунду»", () => {
    const loose = buildReviewProof({ code: "X", wbOrderId: null, feedback: review(), orderAtMs: null })!;
    expect(loose.exact).toBe(false);
    expect(reviewProofBuyerText(loose)).not.toContain("ровно в эту секунду");
  });

  it("строка для ИИ несёт пруф и готовый ответ", () => {
    const line = reviewProofAiLine(proof);
    expect(line).toContain("ПРУФ ОТЗЫВА по заказу T3NHGFK");
    expect(line).toContain("секунда в секунду");
    expect(line).toContain("Пока этот отзыв стоит");
  });

  it("читается из WbSyncCursor review-proof", async () => {
    const db = { wbSyncCursor: { findUnique: async ({ where }: any) => (where.stream === REVIEW_PROOF_STREAM ? { metadata: { items: { T3NHGFK: proof } } } : null) } };
    const map = await loadReviewProofs(db, ["T3NHGFK", "NOPE000"]);
    expect([...map.keys()]).toEqual(["T3NHGFK"]);
  });
});
