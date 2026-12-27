import {
  buildSplitParts,
  assertSplitCoversOrder,
  singlePassRefusal,
  nextUnpurchasedPart,
  splitIsComplete,
  splitChargedTotal,
  partPriceMatches,
  parseSplitGamepassId,
  planSplitFor,
  SplitError,
  MAX_SPLIT_PARTS,
} from "@/lib/order-gamepass-split";

/**
 * Разбиение заменяет собой прайс-гард заказа, поэтому его инварианты — это
 * инварианты денег: заказ на 3000 R$, закрытый тремя пассами по 1000, обязан
 * принести покупателю ровно 3000.
 */
describe("разбиение выкупа на несколько геймпассов", () => {
  const three1k = [
    { gamepassId: "1908301100", amount: 1000 },
    { gamepassId: "1546737712", amount: 1000 },
    { gamepassId: "1431718537", amount: 1000 },
  ];

  it("живой случай: 3000 R$ тремя пассами по 1000, цена каждого 1429", () => {
    const parts = buildSplitParts(three1k, 3000);
    expect(parts).toHaveLength(3);
    expect(parts.map((p) => p.expectedPrice)).toEqual([1429, 1429, 1429]);
    expect(parts.map((p) => p.position)).toEqual([0, 1, 2]);
    expect(parts[0].gamepassUrl).toBe("https://www.roblox.com/game-pass/1908301100");
  });

  it("сумма частей обязана совпасть с номиналом — без допуска", () => {
    // Допуск здесь означал бы, что покупатель систематически получает не то
    // количество робуксов, за которое заплатил.
    expect(() => buildSplitParts(three1k, 2999)).toThrow(SplitError);
    expect(() => buildSplitParts(three1k, 2999)).toThrow(/лишние 1 R\$/);
    expect(() => buildSplitParts(three1k, 3001)).toThrow(/не хватает 1 R\$/);
  });

  it("один пасс дважды — РАЗРЕШЕНО: у покупателя один пасс на 1000, а заказ на 2000", () => {
    // Части выкупаются разными донорами, поэтому AlreadyOwned не возникает.
    // Единственное, что запрещено, — повтор с другим номиналом: цена у пасса одна.
    const parts = buildSplitParts(
      [{ gamepassId: "111222333", amount: 1000 }, { gamepassId: "111222333", amount: 1000 }],
      2000,
    );
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => p.gamepassId)).toEqual(["111222333", "111222333"]);
    expect(parts.map((p) => p.position)).toEqual([0, 1]);
    expect(parts.map((p) => p.expectedPrice)).toEqual([1429, 1429]);
  });

  it("тот же пасс с разными номиналами — отказ: цена у пасса одна", () => {
    expect(() => buildSplitParts(
      [{ gamepassId: "111222333", amount: 1500 }, { gamepassId: "111222333", amount: 500 }],
      2000,
    )).toThrow(/разными номиналами/);
  });

  it("одна часть — не разбиение, а обычная привязка", () => {
    expect(() => buildSplitParts([{ gamepassId: "111222333", amount: 3000 }], 3000)).toThrow(/от двух/);
  });

  it("границы: пустой список, слишком много частей, мусорный номинал", () => {
    expect(() => buildSplitParts([], 3000)).toThrow(/список/);
    const many = Array.from({ length: MAX_SPLIT_PARTS + 1 }, (_, i) => ({ gamepassId: `10000000${i}`, amount: 100 }));
    expect(() => buildSplitParts(many, 100 * many.length)).toThrow(/Максимум/);
    expect(() => buildSplitParts(
      [{ gamepassId: "111222333", amount: 2 }, { gamepassId: "444555666", amount: 2998 }],
      3000,
    )).toThrow(/номинал/);
  });

  describe("подбор разбивки под номинал (десктоп: «Набрать под заказ»)", () => {
    // Живая витрина Kirka1931 из заказа DIR-9F922067.
    const kirka = [
      { gamepassId: "1948929625", amount: 1000 },
      { gamepassId: "1951197545", amount: 2000 },
      { gamepassId: "1806254971", amount: 802 },
      { gamepassId: "1769521354", amount: 499 },
    ];

    it("заказ на 2000 при единственном пассе на 1000 — две одинаковые части", () => {
      // Пасс на 2000 закрыл бы заказ одной частью, но одна часть — не разбиение.
      const plan = planSplitFor(2000, kirka);
      expect(plan).toEqual([
        { gamepassId: "1948929625", amount: 1000 },
        { gamepassId: "1948929625", amount: 1000 },
      ]);
    });

    it("одинаковые номиналы раздаются по РАЗНЫМ пассам, пока разные есть", () => {
      const plan = planSplitFor(2000, [
        { gamepassId: "111111111", amount: 1000 },
        { gamepassId: "222222222", amount: 1000 },
      ]);
      expect(plan?.map((p) => p.gamepassId)).toEqual(["111111111", "222222222"]);
    });

    it("точная сумма или ничего — «почти сошлось» не возвращается", () => {
      expect(planSplitFor(1500, [{ gamepassId: "111111111", amount: 700 }])).toBeNull();
      expect(planSplitFor(3000, [])).toBeNull();
    });

    it("складывает разные номиналы, когда одним не набрать", () => {
      const plan = planSplitFor(2000, [
        { gamepassId: "111111111", amount: 1500 },
        { gamepassId: "222222222", amount: 500 },
      ]);
      // Крупная часть первой: на ней дороже сорваться.
      expect(plan).toEqual([
        { gamepassId: "111111111", amount: 1500 },
        { gamepassId: "222222222", amount: 500 },
      ]);
    });

    it("некруглые номиналы годятся: 802 + 499 = 1301 (потолка и шага 500 нет с 11.12.2026)", () => {
      // До 11.12.2026 подбор брал только кратные 500 в пределах донора (1500):
      // остаток на доноре нечем было закрыть. Выкуп идёт с сайта — огрызков нет.
      expect(planSplitFor(1301, kirka)?.map((p) => p.amount).sort((a, b) => b - a)).toEqual([802, 499]);
    });

    it("подобранное разбиение проходит buildSplitParts как есть", () => {
      const plan = planSplitFor(2000, kirka);
      expect(() => buildSplitParts(plan, 2000)).not.toThrow();
    });

    it("не собирает разбивку длиннее лимита частей", () => {
      // 10 частей по 500 — ровно предел; 11 уже нет.
      const only500 = [{ gamepassId: "111111111", amount: 500 }];
      expect(planSplitFor(5000, only500)).toHaveLength(MAX_SPLIT_PARTS);
      expect(planSplitFor(5500, only500)).toBeNull();
    });
  });

  it("принимает и ID, и ссылку — админ копирует то, что под рукой", () => {
    expect(parseSplitGamepassId("1908301100")).toBe("1908301100");
    expect(parseSplitGamepassId("https://www.roblox.com/game-pass/1908301100/Eeee")).toBe("1908301100");
    expect(parseSplitGamepassId("https://www.roblox.com/ru/game-passes/1908301100")).toBe("1908301100");
    expect(parseSplitGamepassId("не ссылка")).toBeNull();
    expect(parseSplitGamepassId("12")).toBeNull();
  });

  it("часть крупнее 1500 на руки админу тоже не записать", () => {
    expect(() => buildSplitParts([{ gamepassId: "111", amount: 2000 }, { gamepassId: "222", amount: 1000 }], 3000))
      .toThrow(/2000 R\$ — больше 1500 R\$ на руки/);
    expect(() => assertSplitCoversOrder([{ amount: 1500 }, { amount: 1500 }], 3000)).not.toThrow();
  });

  it("один пасс на заказ больше 1500 админу не поставить — подсказываем набор", () => {
    expect(singlePassRefusal(1500)).toBeNull();
    const refusal = singlePassRefusal(2000);
    expect(refusal).toContain("за 2143 R$ и за 715 R$");
    expect(refusal).toContain("🧩 Разбить выкуп");
  });

  it("части покупаются по порядку, заказ закрывается только целиком", () => {
    const parts = [
      { id: "b", gamepassId: "2", amount: 1000, position: 1, chargedPrice: null, purchasedAt: null },
      { id: "a", gamepassId: "1", amount: 1000, position: 0, chargedPrice: 1429, purchasedAt: new Date() },
      { id: "c", gamepassId: "3", amount: 1000, position: 2, chargedPrice: null, purchasedAt: null },
    ];
    expect(nextUnpurchasedPart(parts)?.id).toBe("b");
    expect(splitIsComplete(parts)).toBe(false);

    const done = parts.map((p) => ({ ...p, chargedPrice: 1429, purchasedAt: new Date() }));
    expect(nextUnpurchasedPart(done)).toBeNull();
    expect(splitIsComplete(done)).toBe(true);
    // Себестоимость заказа — сумма списаний, а не одно из них.
    expect(splitChargedTotal(done)).toBe(4287);
  });

  it("цена части сверяется с её номиналом, а не с номиналом заказа", () => {
    const part = { amount: 1000 };
    expect(partPriceMatches(part, 1429).ok).toBe(true);
    expect(partPriceMatches(part, 1429, 1429).ok).toBe(true);
    // 4286 — цена пасса на весь заказ: для части это чужая цена.
    expect(partPriceMatches(part, 4286).ok).toBe(false);
    expect(partPriceMatches(part, 1429).expected).toBe(1429);
    // Регион/скидка: валидируем базовую цену продавца, а не персональную.
    expect(partPriceMatches(part, 1200, 1429).ok).toBe(true);
    expect(partPriceMatches(part, 1429, 1200).ok).toBe(false);
  });
});

import { splitEditRefusal } from "../lib/order-gamepass-split";

describe("splitEditRefusal — правка не ломает разбивку", () => {
  const parts = [
    { amount: 1200, purchasedAt: null },
    { amount: 800, purchasedAt: null },
  ];
  it("без разбивки и без правки состава — пропускает", () => {
    expect(splitEditRefusal([], { amount: true, gamepass: true })).toBeNull();
    expect(splitEditRefusal(parts, {})).toBeNull();
  });
  it("номинал или пасс при разбивке — отказ с составом", () => {
    expect(splitEditRefusal(parts, { amount: true })).toMatch(/1200 \+ 800 — номинал меняется/);
    expect(splitEditRefusal(parts, { gamepass: true })).toMatch(/пасс меняется через/);
  });
  it("часть выкуплена — просит снять разбиение", () => {
    const bought = [{ amount: 1200, purchasedAt: new Date() }, { amount: 800, purchasedAt: null }];
    expect(splitEditRefusal(bought, { gamepass: true })).toMatch(/часть уже выкуплена.*Снять разбиение/);
  });
});
