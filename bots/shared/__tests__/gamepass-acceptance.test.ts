import {
  acceptGamepasses,
  intentPartsRows,
  normalizeParts,
  partsByPrice,
  splitStepsText,
  type AcceptanceDetails,
} from "../gamepass-acceptance";

/**
 * Одно правило приёма пассов на все входы: гейт ВБ, касса сайта, прямой заказ
 * ботов. Эталон — гейт коридора ВБ (решение владельца 21.09.2026: для выкупа
 * нужен только Pass ID; получатель — владелец пасса).
 */

const live = (map: Record<string, AcceptanceDetails>) => async (id: string) => map[id] ?? null;
const pass = (price: number, creatorName = "Owner", creatorId: number | string = 7): AcceptanceDetails => ({
  price,
  isActive: true,
  creatorId,
  creatorName,
});

describe("форма набора", () => {
  test("одна часть — обычный одиночный заказ, а не 400", () => {
    const res = normalizeParts("111", [{ gamepassId: "111", amount: 1000 }], 1000);
    expect(res).toEqual({ ok: true, parts: [{ gamepassId: "111", amount: 1000 }] });
  });

  test("сумма частей обязана совпасть ровно", () => {
    const res = normalizeParts("1", [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }], 2037);
    expect(res.ok).toBe(false);
  });

  test("голова заказа — первая часть", () => {
    const res = normalizeParts("2", [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }], 2000);
    expect(res).toMatchObject({ ok: false, code: "BAD_SPLIT" });
  });

  // Владелец 27.12.2026: «2000 мы не принимаем, а дробим заказы на 1500+500, 1000 х2 и тд».
  test("один пасс — до 1500 на руки, больше — отказ со списком нужных пассов", () => {
    const shapes = (amount: number) => [null, [], [{ gamepassId: "111", amount }]];
    for (const raw of shapes(1500)) expect(normalizeParts("111", raw, 1500)).toMatchObject({ ok: true });
    for (const amount of [1501, 2000, 5000, 10000]) {
      for (const raw of shapes(amount)) expect(normalizeParts("111", raw, amount)).toMatchObject({ ok: false, code: "NEEDS_SPLIT" });
    }
    const refusal = normalizeParts("111", null, 2000);
    expect(refusal.ok ? "" : refusal.message).toContain("за 2143 R$ и за 715 R$");
  });

  test("часть крупнее 1500 не проходит и в наборе", () => {
    const res = normalizeParts("1", [{ gamepassId: "1", amount: 2000 }, { gamepassId: "2", amount: 1000 }], 3000);
    expect(res).toMatchObject({ ok: false, code: "NEEDS_SPLIT" });
  });

  test("2000 набором 1500 + 500 проходит", () => {
    const res = normalizeParts("1", [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }], 2000);
    expect(res.ok).toBe(true);
  });

  test("некруглый хвост — законная часть (1700 = 1000 + 700)", () => {
    const res = normalizeParts("1", [{ gamepassId: "1", amount: 1000 }, { gamepassId: "2", amount: 700 }], 1700);
    expect(res.ok).toBe(true);
  });
});

describe("partsByPrice — пассы, которые оператор вписал сам", () => {
  const passes = (...prices: number[]) => prices.map((price, i) => ({ gamepassId: String(111 + i), price }));
  const amounts = (orderAmount: number, ...prices: number[]) => {
    const res = partsByPrice(orderAmount, passes(...prices));
    return res.ok ? res.parts.map((part) => part.amount) : res.code;
  };

  test("номинал каждой части — из её цены, сумма обязана сойтись", () => {
    expect(amounts(1000, 1429)).toEqual([1000]);
    expect(amounts(2000, 2143, 715)).toEqual([1500, 500]);
    expect(amounts(2000, 1429, 1429)).toEqual([1000, 1000]);
    expect(amounts(2000, 2143, 429)).toBe("BAD_SPLIT"); // 1500 + 300
  });

  test("один пасс дважды — две части одного номинала", () => {
    const twice = [{ gamepassId: "111", price: 1429 }, { gamepassId: "111", price: 1429 }];
    expect(partsByPrice(2000, twice)).toEqual({ ok: true, parts: [{ gamepassId: "111", amount: 1000 }, { gamepassId: "111", amount: 1000 }] });
  });

  test("крупнее 1500 на руки — отказ, с одним пассом и в наборе", () => {
    expect(amounts(2000, 2858)).toBe("NEEDS_SPLIT");
    const res = partsByPrice(3000, passes(2858, 1429));
    expect(res.ok ? "" : res.message).toBe("Геймпасс 111 за 2858 R$ в набор не годится. Нужны два геймпасса по 2143 R$.");
  });
});

describe("splitStepsText — что делать с заказом больше 1500", () => {
  test("присланному пассу — новая цена, и какой создать ещё", () => {
    const text = splitStepsText({ orderAmount: 2000, price: 2858, html: false }).replace(/\u00a0/g, " ");
    expect(text).toContain("Геймпасс за 2858 R$ слишком крупный: с одного мы выкупаем не больше 1 500 R$ на руки");
    expect(text).toContain("Заказ на 2 000 R$ соберём из двух геймпассов");
    expect(text).toContain("1. этому поставьте цену 2143 R$");
    expect(text).toContain("2. создайте ещё один — за 715 R$.");
    expect(text).toContain("Подойдут и два по 1429 R$.");
    expect(text).not.toMatch(/<[^>]+>/);
  });

  test("пасса ещё нет — просто какие создать; одинаковую пару два раза не предлагаем", () => {
    const text = splitStepsText({ orderAmount: 3000, html: false });
    expect(text).toContain("1. создайте геймпасс за 2143 R$;");
    expect(text).toContain("2. создайте ещё один — за 2143 R$.");
    expect(text).not.toContain("Подойдут и два");
    expect(splitStepsText({ orderAmount: 3200 })).toContain("из трёх геймпассов");
  });
});

describe("acceptGamepasses", () => {
  test("пасс за 2858 на заказ 2000 не принимается, даже если Roblox молчит", async () => {
    for (const getDetails of [live({ "1": pass(2858) }), async () => null]) {
      const res = await acceptGamepasses({ orderAmount: 2000, gamepassId: "1", claimedNick: "Owner", getDetails, onUnreachable: "accept" });
      expect(res).toMatchObject({ ok: false, code: "NEEDS_SPLIT" });
    }
  });

  test("пасс нужной цены принимается, получатель — его владелец", async () => {
    const res = await acceptGamepasses({
      orderAmount: 1000,
      gamepassId: "1",
      claimedNick: "Owner",
      getDetails: live({ "1": pass(1429) }),
      onUnreachable: "reject",
    });
    expect(res).toMatchObject({ ok: true, split: false, recipient: "Owner", ownerSwitchedFrom: null });
  });

  test("пасс другого ника — не отказ, а смена получателя с пометкой", async () => {
    const res = await acceptGamepasses({
      orderAmount: 1000,
      gamepassId: "1",
      claimedNick: "Typed",
      getDetails: live({ "1": pass(1429, "RealOwner") }),
      onUnreachable: "accept",
    });
    expect(res).toMatchObject({ ok: true, recipient: "RealOwner", ownerSwitchedFrom: "Typed" });
  });

  test("цена каждой части сверяется с её номиналом, а не с заказом", async () => {
    const ok = await acceptGamepasses({
      orderAmount: 2000,
      gamepassId: "1",
      parts: [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }],
      getDetails: live({ "1": pass(2143), "2": pass(715) }),
      onUnreachable: "reject",
    });
    expect(ok).toMatchObject({ ok: true, split: true });

    const wrong = await acceptGamepasses({
      orderAmount: 2000,
      gamepassId: "1",
      parts: [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }],
      getDetails: live({ "1": pass(2143), "2": pass(700) }),
      onUnreachable: "reject",
    });
    expect(wrong).toMatchObject({ ok: false, code: "WRONG_PRICE", gamepassId: "2", expectedPrice: 715 });
  });

  test("снятый с продажи пасс не принимается", async () => {
    const res = await acceptGamepasses({
      orderAmount: 1000,
      gamepassId: "1",
      getDetails: live({ "1": { price: 1429, isActive: false } }),
      onUnreachable: "accept",
    });
    expect(res).toMatchObject({ ok: false, code: "NOT_FOR_SALE" });
  });

  test("набор из пассов разных аккаунтов не принимается — робуксы ушли бы разным людям", async () => {
    const res = await acceptGamepasses({
      orderAmount: 2000,
      gamepassId: "1",
      parts: [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }],
      getDetails: live({ "1": pass(2143, "A", 1), "2": pass(715, "B", 2) }),
      onUnreachable: "accept",
    });
    expect(res).toMatchObject({ ok: false, code: "MIXED_OWNERS" });
  });

  test("Roblox молчит: ВБ и боты принимают без проверки, касса сайта просит повторить", async () => {
    const silent = async () => null;
    const wb = await acceptGamepasses({ orderAmount: 1000, gamepassId: "1", claimedNick: "Nick", getDetails: silent, onUnreachable: "accept" });
    expect(wb).toMatchObject({ ok: true, recipient: "Nick", unverified: ["1"] });

    const site = await acceptGamepasses({ orderAmount: 1000, gamepassId: "1", claimedNick: "Nick", getDetails: silent, onUnreachable: "reject" });
    expect(site).toMatchObject({ ok: false, code: "ROBLOX_UNAVAILABLE" });
  });

  test("владелец без имени достаётся по id", async () => {
    const res = await acceptGamepasses({
      orderAmount: 1000,
      gamepassId: "1",
      getDetails: live({ "1": { price: 1429, isActive: true, creatorId: 99 } }),
      resolveCreatorName: async (id) => (id === "99" ? "ById" : null),
      onUnreachable: "reject",
    });
    expect(res).toMatchObject({ ok: true, recipient: "ById" });
  });

  test("номинал неизвестен (код ВБ без номинала) — цену не сверяем, как и раньше", async () => {
    const res = await acceptGamepasses({ orderAmount: 0, gamepassId: "1", getDetails: live({ "1": pass(5) }), onUnreachable: "accept" });
    expect(res.ok).toBe(true);
  });
});

describe("intentPartsRows — набор из прямой заявки в строки заказа", () => {
  test("набор становится строками WbOrderGamepass по порядку", () => {
    const rows = intentPartsRows(
      [{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 500 }],
      2000,
      "ord",
    );
    expect(rows).toEqual([
      { orderId: "ord", gamepassId: "1", gamepassUrl: "https://www.roblox.com/game-pass/1", amount: 1500, position: 0 },
      { orderId: "ord", gamepassId: "2", gamepassUrl: "https://www.roblox.com/game-pass/2", amount: 500, position: 1 },
    ]);
  });

  test("нет набора, одна часть или сумма не сходится — одиночный заказ", () => {
    expect(intentPartsRows(null, 2000, "ord")).toBeNull();
    expect(intentPartsRows([{ gamepassId: "1", amount: 2000 }], 2000, "ord")).toBeNull();
    expect(intentPartsRows([{ gamepassId: "1", amount: 1500 }, { gamepassId: "2", amount: 400 }], 2000, "ord")).toBeNull();
  });
});
