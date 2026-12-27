import {
  MAX_AUTO_PARTS,
  MAX_SET_PARTS,
  acceptablePrices,
  closingPasses,
  coveredRobux,
  createTargetsFor,
  isAllowedPartAmount,
  idealTargetsFor,
  keyPassSplit,
  maxPartsFor,
  needText,
  neededPassesText,
  needsSplitMessage,
  netFromPrice,
  passPricesText,
  planFromOwned,
  targetsToCreate,
  type OwnedPass,
} from "@/lib/gamepass-plan";
import { expectedGamepassPrice } from "@/lib/purchase-guard";

const pass = (id: string, price: number, extra: Partial<OwnedPass> = {}): OwnedPass => ({
  gamepassId: id,
  name: String(price),
  price,
  ...extra,
});

describe("часть не крупнее 1500 на руки (владелец 14.12.2026)", () => {
  it("руками: до 1500 — один пасс, больше — пара не крупнее 1500", () => {
    for (const amount of [300, 500, 800, 1000, 1200, 1500]) expect(idealTargetsFor(amount)).toEqual([amount]);
    expect(idealTargetsFor(1700)).toEqual([1500, 200]);
    expect(idealTargetsFor(2000)).toEqual([1500, 500]);
    expect(idealTargetsFor(2500)).toEqual([1500, 1000]);
    expect(idealTargetsFor(2600)).toEqual([1500, 1100]);
    expect(idealTargetsFor(3000)).toEqual([1500, 1500]);
    // Крупнее пары — куски по 1500 и остаток; крупного пасса не бывает ни у какого заказа.
    expect(idealTargetsFor(3200)).toEqual([1500, 1500, 200]);
    expect(idealTargetsFor(10000)).toEqual([1500, 1500, 1500, 1500, 1500, 1500, 1000]);
    // Остаток мельче 100 добираем из предыдущей части.
    expect(idealTargetsFor(1550)).toEqual([1450, 100]);
    expect(passPricesText(2000)).toBe(`${(2143).toLocaleString("ru-RU")} + 715 R$`);
    expect(passPricesText(10000)).toBe(`${(2143).toLocaleString("ru-RU")} × 6 + ${(1429).toLocaleString("ru-RU")} R$`);
  });

  it("любой заказ до 100 000: части от 100 до 1500, сумма ровно, штук — не больше предела", () => {
    for (let amount = 1501; amount <= 100_000; amount += amount < 12_000 ? 1 : 997) {
      const parts = idealTargetsFor(amount);
      if (parts.reduce((sum, part) => sum + part, 0) !== amount || parts.some((part) => !isAllowedPartAmount(part, amount)) || parts.length > maxPartsFor(amount)) {
        throw new Error(`${amount} → ${parts.join(" + ")}`);
      }
    }
    expect(maxPartsFor(100_000)).toBe(MAX_SET_PARTS);
  });

  it("слова про пассы: один, пара, два одинаковых и длинный набор", () => {
    expect(neededPassesText(500)).toBe("геймпасс за 715 R$");
    expect(neededPassesText(2000)).toBe("два геймпасса: за 2143 R$ и за 715 R$");
    expect(neededPassesText(3000)).toBe("два геймпасса по 2143 R$");
    expect(neededPassesText(3200)).toBe("три геймпасса: два по 2143 R$ и один за 286 R$");
    expect(needText([1429])).toBe("Нужен геймпасс за 1429 R$");
    expect(needsSplitMessage(2000)).toContain("подойдут и два по 1429 R$");
    expect(acceptablePrices(2000)).toEqual([2143, 715, 1429]);
  });

  it("по ключу — стандартные пассы 200/300/500/1000/1500, минимум частей, крупные первыми", () => {
    expect(keyPassSplit(800)).toEqual([500, 300]);
    expect(keyPassSplit(1200)).toEqual([1000, 200]);
    expect(keyPassSplit(2000)).toEqual([1500, 500]);
    expect(keyPassSplit(700)).toEqual([500, 200]);
    expect(keyPassSplit(2600)).toEqual([1500, 500, 300, 300]);
    expect(keyPassSplit(500)).toEqual([500]);
    expect(keyPassSplit(250)).toBeNull();   // на стандартные не раскладывается
    expect(keyPassSplit(6100)).toBeNull();  // больше четырёх частей
    expect(createTargetsFor(800).map((t) => t.price)).toEqual([715, 429]);
    expect(createTargetsFor(250).map((t) => t.price)).toEqual([358]);
    for (const amount of [200, 300, 500, 700, 800, 1000, 1200, 1500, 2000, 2600]) {
      const created = createTargetsFor(amount).map((t, i) => pass(String(i + 1), t.price));
      const plan = planFromOwned(amount, created);
      expect(plan.kind).toBe("ready");
      expect(coveredRobux(plan)).toBe(amount);
    }
  });

  it("то, что просим создать, разбор и принимает — без цикла «создай ещё раз»", () => {
    // Подряд, а не выборочно: 2999 = 1500 + 1499 — цены 2143 и 2142 R$ внутри одного допуска.
    for (let amount = 1501; amount <= 6100; amount++) {
      const created = idealTargetsFor(amount).map((part, i) => pass(String(i + 1), expectedGamepassPrice(part)));
      const plan = planFromOwned(amount, created);
      if (plan.kind !== "ready" || coveredRobux(plan) !== amount) throw new Error(`${amount} → ${plan.kind}, закрыто ${coveredRobux(plan)}`);
    }
  });

  it("присланное клиентом — от 100 R$ до 1500 (готовый набор не возвращаем)", () => {
    expect(isAllowedPartAmount(700, 1700)).toBe(true);
    expect(isAllowedPartAmount(700, 2000)).toBe(true);
    expect(isAllowedPartAmount(800, 2000)).toBe(true);
    expect(isAllowedPartAmount(430, 2000)).toBe(true);
    expect(isAllowedPartAmount(1500, 3000)).toBe(true);
    expect(isAllowedPartAmount(1501, 3000)).toBe(false); // крупнее 1500 — ни частью…
    expect(isAllowedPartAmount(2000, 2000)).toBe(false); // …ни одним пассом на весь заказ
    expect(isAllowedPartAmount(99, 2000)).toBe(false);  // мелочь — выкуп ради копеек
    expect(isAllowedPartAmount(50, 50)).toBe(true);     // весь заказ целиком
    expect(isAllowedPartAmount(2001, 2000)).toBe(false);
  });

  it("цена пасса и номинал — обратные друг другу", () => {
    for (const amount of [300, 500, 800, 1000, 1200, 1500, 2000, 5000]) {
      expect(netFromPrice(expectedGamepassPrice(amount))).toBe(amount);
    }
  });
});

describe("planFromOwned", () => {
  it("идеальная пара под 2000 закрывает заказ без повторов", () => {
    const plan = planFromOwned(2000, [pass("1", 2143), pass("2", 715)]);
    expect(plan.kind).toBe("ready");
    expect(coveredRobux(plan)).toBe(2000);
    expect(targetsToCreate(plan)).toEqual([]);
  });

  it("один пасс ровно под номинал — тоже готовый заказ", () => {
    const plan = planFromOwned(1000, [pass("1", 1429)]);
    expect(plan.kind).toBe("ready");
    if (plan.kind !== "ready") throw new Error("unreachable");
    expect(plan.parts).toHaveLength(1);
    expect(plan.parts[0].amount).toBe(1000);
  });

  it("один пасс на 715 закрывает 1000 двумя выкупами — создавать второй не просим", () => {
    const plan = planFromOwned(1000, [pass("1", 715)]);
    expect(plan.kind).toBe("assembled");
    if (plan.kind !== "assembled") throw new Error("unreachable");
    expect(plan.parts.map((part) => part.amount)).toEqual([500, 500]);
    expect(plan.parts[0].repeat).toBe(false);
    expect(plan.parts[1].repeat).toBe(true);
    expect(targetsToCreate(plan)).toEqual([]);
  });

  it("одинаковые номиналы разводятся по разным пассам, пока разные есть", () => {
    const plan = planFromOwned(1000, [pass("1", 715), pass("2", 715)]);
    expect(plan.kind).toBe("ready");
    if (plan.kind !== "ready") throw new Error("unreachable");
    expect(new Set(plan.parts.map((part) => part.gamepassId)).size).toBe(2);
  });

  it("2000 собирается из 1000 + 500 + 500 с повтором мелкого пасса", () => {
    const plan = planFromOwned(2000, [pass("big", 1429), pass("small", 715)]);
    expect(plan.kind).toBe("assembled");
    expect(coveredRobux(plan)).toBe(2000);
  });

  it("некруглая часть засчитывается: 2000 при пассе на 800 — плюс 1200", () => {
    // До 11.12.2026 части были кратны 500 (огрызки на донорах). Теперь
    // засчитываем то, что есть, и просим один пасс на остаток.
    const plan = planFromOwned(2000, [pass("1", 1143)]);
    expect(plan.kind).toBe("build");
    expect(targetsToCreate(plan).map((t) => t.amount)).toEqual([1200]);
  });

  it("цена = сумма заказа (забыли 30 %) не засчитывается — просим один пасс на 1000", () => {
    const plan = planFromOwned(1000, [pass("1", 1000)]);
    expect(plan.kind).toBe("empty");
    expect(targetsToCreate(plan)).toEqual([{ amount: 1000, price: expectedGamepassPrice(1000) }]);
  });

  it("достраиваем только рабочей частью: 2000 при пассе на 1500 — плюс 500", () => {
    const plan = planFromOwned(2000, [pass("1", 2143)]);
    expect(plan.kind).toBe("build");
    if (plan.kind !== "build") throw new Error("unreachable");
    expect(coveredRobux(plan)).toBe(1500);
    expect(plan.create).toEqual({ amount: 500, price: expectedGamepassPrice(500) });
  });

  it("пустой аккаунт: на 2000 просим пару 2143 + 715", () => {
    const plan = planFromOwned(2000, []);
    expect(plan.kind).toBe("empty");
    expect(targetsToCreate(plan).map((t) => t.price)).toEqual([2143, 715]);
    expect(coveredRobux(plan)).toBe(0);
  });

  it("пасс крупнее 1500 не берём ни на весь заказ (2858 за 2000), ни частью", () => {
    for (const price of [2858, expectedGamepassPrice(1800)]) {
      const plan = planFromOwned(2000, [pass("1", price)]);
      expect(plan.kind).toBe("empty");
      expect(targetsToCreate(plan).map((t) => t.price)).toEqual([2143, 715]);
    }
  });

  it("closingPasses: пассы закрывают заказ сразу или не закрывают вовсе", () => {
    expect(closingPasses(1000, [pass("1", 1429)])).toMatchObject([{ gamepassId: "1", amount: 1000 }]);
    expect(closingPasses(2000, [pass("1", 2143), pass("2", 715)])).toMatchObject([{ amount: 1500 }, { amount: 500 }]);
    expect(closingPasses(2000, [pass("1", 2858)])).toBeNull();
    expect(closingPasses(2000, [pass("1", 2143)])).toBeNull();
    // Один пасс дважды сами не ставим: второй раз его выкупит только другой наш аккаунт.
    expect(closingPasses(2000, [pass("1", 1429)])).toBeNull();
  });

  it("снятые с продажи и занятые чужим заказом пассы не считаются", () => {
    const plan = planFromOwned(1000, [
      pass("off", 1429, { isForSale: false }),
      pass("busy", 1429, { busyWith: "AB12CD3" }),
    ]);
    expect(plan.kind).toBe("empty");
  });

  it("не разваливает заказ на больше частей, чем мы готовы выкупить", () => {
    // 100 на руки × 20 частей — арифметически сходится, операционно нет.
    const plan = planFromOwned(2000, [pass("1", 143)]);
    expect(plan.kind).not.toBe("ready");
    expect(plan.kind).not.toBe("assembled");
  });

  it("потолок частей соблюдается и в собранном наборе", () => {
    const plan = planFromOwned(2000, [pass("1", 715)]);
    if (plan.kind === "ready" || plan.kind === "assembled" || plan.kind === "build") {
      expect(plan.parts.length).toBeLessThanOrEqual(MAX_AUTO_PARTS);
    }
  });

  it("с потолком в одну часть набор из выставленных не собирается", () => {
    const site = { maxParts: 1 } as const;
    expect(planFromOwned(2000, [], site)).toEqual({
      kind: "empty",
      create: [{ amount: 1500, price: expectedGamepassPrice(1500) }, { amount: 500, price: expectedGamepassPrice(500) }],
    });
    // Пасс на 715 закрывает 1000 только двумя выкупами. Один заказ сайта несёт
    // один пасс, поэтому засчитать его нечем — просим создать ровный.
    expect(planFromOwned(1000, [pass("1", 715)], site).kind).toBe("empty");
    expect(planFromOwned(1000, [pass("1", 1429)], site).kind).toBe("ready");
  });

  it("мусорный номинал не роняет разбор", () => {
    expect(planFromOwned(0, [pass("1", 715)]).kind).toBe("empty");
    expect(planFromOwned(-5, [pass("1", 715)]).kind).toBe("empty");
  });
});

/* 12.12.2026: заказ на 1000 собрался из четырёх мелких пассов (один
   дважды). Владелец: «кал». Автоматика предлагает не больше двух частей от
   500 R$ — как в его примерах «2 гп по 1к или 1.5к и 500». */
describe("набор из выставленных — не больше двух частей от 500", () => {
  const pass = (id: string, amount: number) => ({ gamepassId: id, name: id, price: expectedGamepassPrice(amount), isForSale: true });

  test("мелочь не дробит заказ: 300+300+200+200 → просим один пасс на всю сумму", () => {
    const plan = planFromOwned(1000, [pass("a", 300), pass("b", 200), pass("c", 300), pass("d", 200)]);
    expect(plan.kind).toBe("empty");
    if (plan.kind === "empty") expect(plan.create).toEqual([{ amount: 1000, price: 1429 }]);
  });

  test("2 по 1000 на заказ 2000 и 1500+500 — набор", () => {
    expect(planFromOwned(2000, [pass("a", 1000), pass("b", 1000)])).toMatchObject({ kind: "ready", parts: [{ amount: 1000 }, { amount: 1000 }] });
    expect(planFromOwned(2000, [pass("a", 1500), pass("b", 500)])).toMatchObject({ kind: "ready", parts: [{ amount: 1500 }, { amount: 500 }] });
  });

  test("три части не собираем, даже крупные", () => {
    const plan = planFromOwned(1500, [pass("a", 500), pass("b", 500), pass("c", 500)]);
    expect(plan.kind === "ready" || plan.kind === "assembled" ? plan.parts.length : 0).toBeLessThanOrEqual(2);
    expect(plan.kind).not.toBe("ready");
  });

  test("пасс ровно на сумму — всегда, даже мелкий заказ", () => {
    expect(planFromOwned(300, [pass("a", 300)])).toMatchObject({ kind: "ready", parts: [{ amount: 300 }] });
  });

  test("явный запрос админа шире правила не урезается", () => {
    // Без параметров мелочь не берётся; с ними — набор собирается.
    const plan = planFromOwned(1000, [pass("a", 300), pass("b", 200)], { maxParts: 4, minPart: 100 });
    expect(plan.kind).toBe("assembled");
    expect(planFromOwned(1000, [pass("a", 300), pass("b", 200)]).kind).toBe("empty");
  });
});
