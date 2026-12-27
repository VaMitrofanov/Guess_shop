import { isRetailAmount } from "../lib/retail-pricing";
import {
  passFitsOrder,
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
    ], 1000);

    expect(passes.map((pass) => pass.id)).toEqual(["ready", "near", "wrong"]);
  });

  test("заказ больше 1500: первыми — пассы, из которых собирается набор", () => {
    const sale = (id: string, price: number) => ({ id, price, isForSale: true });
    const passes = rankSellableGamepasses([sale("whole", 2858), sale("random", 1800), sale("p500", 715), sale("p1000", 1429), sale("p1500", 2143)], 2000);
    expect(passes.slice(0, 3).map((pass) => pass.id).sort()).toEqual(["p1000", "p1500", "p500"]);
    expect(passes.at(-1)?.id).toBe("whole");
  });

  test("uses the same plus-minus-two tolerance as the buyout guard", () => {
    expect(passFitsOrder(1427, 1000)).toBe(true);
    expect(passFitsOrder(1431, 1000)).toBe(true);
    expect(passFitsOrder(1432, 1000)).toBe(false);
  });

  test("один пасс не закрывает заказ больше 1500, даже ровной цены", () => {
    expect(passFitsOrder(2143, 1500)).toBe(true);
    expect(passFitsOrder(2858, 2000)).toBe(false);
  });

  test("turns any supported existing pass price into a guarded storefront amount", () => {
    expect(robuxForGamepassPrice(500)).toBe(350);
    expect(robuxForGamepassPrice(1429)).toBe(1000);
    expect(robuxForGamepassPrice(1430)).toBe(1001);
    expect(robuxForGamepassPrice(100)).toBeNull();
    // Крупнее 1500 на руки пасс не берём (27.12.2026) — заказа под него нет.
    expect(robuxForGamepassPrice(2143)).toBe(1500);
    expect(robuxForGamepassPrice(2858)).toBeNull();
  });
});
