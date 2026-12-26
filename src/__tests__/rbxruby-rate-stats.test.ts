/**
 * 📈 «Сколько раз курс был ниже 3» (30.11.2026): эпизод — подряд идущие тики с продавцом
 * дешевле порога, который берёт пасс за 500 (715 R$) целиком; пауза > 12 мин — новый эпизод.
 */
import { buysByRate, mskDay, summarizeRate, trackRate, type RateStats } from "@/lib/rbxruby-rate-stats";

const opts = { below: 3, minPass: 715 };
const cheap = [{ rate: 2.8, maxInstantOrder: 3000, totalRobuxAmount: 5000 }, { rate: 3.4, maxInstantOrder: 9000, totalRobuxAmount: 9000 }];
const dear = [{ rate: 3.2, maxInstantOrder: 3000, totalRobuxAmount: 5000 }];
const tiny = [{ rate: 2.5, maxInstantOrder: 300, totalRobuxAmount: 300 }, ...dear];

function run(seq: Array<[number, typeof cheap]>, start = Date.parse("2026-11-30T09:00:00Z")): RateStats {
  let s: RateStats | null = null;
  for (const [min, stock] of seq) s = trackRate(s, stock, new Date(start + min * 60_000), opts);
  return s!;
}

describe("trackRate", () => {
  it("подряд идущие тики ниже 3 — один раз, минуты — по тикам", () => {
    const s = run([[0, dear], [1, cheap], [2, cheap], [3, cheap], [4, dear], [5, cheap], [6, dear]]);
    const day = s.days["2026-11-30"];
    expect(day.episodes).toBe(2);
    expect(day.below).toBe(4);
    expect(day.ticks).toBe(7);
    expect(day.low).toBe(2.8);
    expect(s.episodes).toHaveLength(2);
    expect(s.episodes[0]).toMatchObject({ best: 2.8, maxOne: 3000, ticks: 3 });
    expect(s.open).toBeNull();
  });

  it("продавец дешевле 3, но мельче пасса за 500, — не считается", () => {
    const s = run([[0, tiny], [1, tiny]]);
    expect(s.days["2026-11-30"].episodes).toBe(0);
    expect(s.days["2026-11-30"].low).toBe(3.2);
  });

  it("на паузе снимок раз в 10 минут: минуты те же, эпизод один", () => {
    const s = run([[0, dear], [10, cheap], [20, cheap], [30, cheap], [40, dear]]);
    const day = s.days["2026-11-30"];
    expect(day).toMatchObject({ episodes: 1, below: 30, ticks: 41 });
    expect(s.episodes[0]).toMatchObject({ ticks: 30 });
  });

  it("пауза больше 12 минут рвёт эпизод", () => {
    const s = run([[0, cheap], [1, cheap], [20, cheap]]);
    expect(s.days["2026-11-30"].episodes).toBe(2);
    expect(s.episodes).toHaveLength(1);
    expect(s.open).toMatchObject({ ticks: 1 });
  });

  it("день — московский", () => {
    expect(mskDay(new Date("2026-11-30T21:30:00Z"))).toBe("2026-12-01");
    expect(mskDay(new Date("2026-11-30T20:30:00Z"))).toBe("2026-11-30");
  });
});

describe("summarizeRate", () => {
  it("сегодня / 7 дней / сейчас; текущий эпизод — первым", () => {
    const start = Date.parse("2026-11-30T09:00:00Z");
    const s = run([[0, cheap], [1, dear], [2, cheap]], start);
    const sum = summarizeRate(s, new Date(start + 3 * 60_000), opts)!;
    expect(sum.today).toMatchObject({ episodes: 2, minutes: 2, low: 2.8 });
    expect(sum.week.episodes).toBe(2);
    expect(sum.now).toBe(true);
    expect(sum.recent[0].from).toBe(new Date(start + 2 * 60_000).toISOString());
    // Тики перестали приходить — «сейчас» не врёт.
    expect(summarizeRate(s, new Date(start + 30 * 60_000), opts)!.now).toBe(false);
  });

  it("без истории — null", () => {
    expect(summarizeRate(undefined, new Date(), opts)).toBeNull();
  });
});

describe("buysByRate", () => {
  it("раскладывает выкупы по курсу", () => {
    const b = buysByRate([
      { rate: 2.9, price: 2.07, robuxAmount: 715 },
      { rate: 3, price: 4.29, robuxAmount: 1429 },
      { rate: 3.6, price: 2.57, robuxAmount: 715 },
      { rate: 4.2, price: 3, robuxAmount: 715 },
      { rate: null, price: 1, robuxAmount: 1 },
    ]);
    expect(b.map((x) => [x.label, x.n])).toEqual([["< 3", 1], ["3–3,5", 1], ["3,5–4", 1], ["≥ 4", 1]]);
    expect(b[0]).toMatchObject({ robux: 715, usd: 2.07 });
  });
});
