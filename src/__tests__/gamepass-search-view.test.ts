import { isRetailAmount } from "../lib/retail-pricing";
import {
  gamepassPriceMatches,
  rankSellableGamepasses,
  robuxForGamepassPrice,
} from "../lib/gamepass-search-view";

describe("search-first gamepass results", () => {
  test("accepts only whole amounts in the checkout range", () => {
    for (const value of [100, 1000, 10001, 100000]) expect(isRetailAmount(value)).toBe(true);
    for (const value of [NaN, 0, 99, 100.5, 100001, Infinity]) expect(isRetailAmount(value)).toBe(false);
  });

  test("keeps every sellable pass and ranks the ready price first", () => {
    const passes = rankSellableGamepasses([
      { id: "wrong", price: 900, isForSale: true },
      { id: "hidden", price: 1429, isForSale: false },
      { id: "ready", price: 1429, isForSale: true },
      { id: "free", price: 0, isForSale: true },
      { id: "near", price: 1400, isForSale: true },
    ], 1429);

    expect(passes.map((pass) => pass.id)).toEqual(["ready", "near", "wrong"]);
  });

  test("uses the same plus-minus-two tolerance as the buyout guard", () => {
    expect(gamepassPriceMatches(1427, 1429)).toBe(true);
    expect(gamepassPriceMatches(1431, 1429)).toBe(true);
    expect(gamepassPriceMatches(1432, 1429)).toBe(false);
  });

  test("SITE can require the exact canonical checkout price", () => {
    expect(gamepassPriceMatches(1429, 1429, 0)).toBe(true);
    expect(gamepassPriceMatches(1430, 1429, 0)).toBe(false);
  });

  test("turns any supported existing pass price into a guarded storefront amount", () => {
    expect(robuxForGamepassPrice(500)).toBe(350);
    expect(robuxForGamepassPrice(1429)).toBe(1000);
    expect(robuxForGamepassPrice(1430)).toBe(1001);
    expect(robuxForGamepassPrice(100)).toBeNull();
    // Потолка донора нет с 11.12.2026: пасс за 2858 — заказ на 2000.
    expect(robuxForGamepassPrice(2143)).toBe(1500);
    expect(robuxForGamepassPrice(2858)).toBe(2000);
  });
});
