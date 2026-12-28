import { spanRu, spanShort } from "../span";

const MIN = 60_000, H = 60 * MIN, D = 24 * H;

describe("сколько прошло", () => {
  it.each([
    [0, "0 мин"], [-5 * MIN, "0 мин"], [5 * MIN, "5 мин"], [H, "1 ч"], [134 * MIN, "2 ч 14 мин"],
    [D, "1 дн"], [3 * D + 4 * H, "3 дн 4 ч"], [59.6 * MIN, "1 ч"],
  ])("точно: %d мс — %s", (ms, text) => expect(spanRu(ms)).toBe(text));

  // До двух суток — часами: «1 дн» скрыл бы полсуток ожидания.
  it.each([
    [-MIN, "0 мин"], [59 * MIN, "59 мин"], [H, "1 ч"], [47 * H + 59 * MIN, "47 ч"], [2 * D, "2 дн"], [9 * D + 23 * H, "9 дн"],
  ])("коротко: %d мс — %s", (ms, text) => expect(spanShort(ms)).toBe(text));
});
