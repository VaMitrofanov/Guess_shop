/**
 * Шаги создания пассов для заказа больше 1500 R$ (27.12.2026).
 *
 * До правила 1500 инструкция знала ровно два вида заказа: один пасс или пара.
 * Набор бывает и из десяти одинаковых — тогда это один шаг «таких нужно
 * столько-то», а не десять одинаковых экранов.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GuideSteps, { groupTargets, guideStepCount } from "@/app/guide/guide-steps";
import { createTargetsFor, idealTargetsFor, expectedGamepassPrice } from "@/lib/gamepass-plan";

/** То, что инструкция просит создать руками. */
const targets = (amount: number) => idealTargetsFor(amount).map((part) => ({ amount: part, price: expectedGamepassPrice(part) }));
const shape = (amount: number) => groupTargets(targets(amount)).map((g) => [g.from, g.count, g.target.price]);
/** Видимый текст списка шагов. */
const text = (amount: number) => renderToStaticMarkup(createElement(GuideSteps, { targets: targets(amount) }))
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").replace(/ ([.,:])/g, "$1");

describe("одинаковые пассы набора — один шаг", () => {
  it("группы: номер первого, сколько таких, цена", () => {
    expect(shape(1000)).toEqual([[1, 1, 1429]]);
    expect(shape(2000)).toEqual([[1, 1, 2143], [2, 1, 715]]);
    expect(shape(3200)).toEqual([[1, 2, 2143], [3, 1, 286]]);
    expect(shape(10000)).toEqual([[1, 6, 2143], [7, 1, 1429]]);
  });

  it("сколько шагов: 4 на один пасс, 5 на пару, не больше 7 на любой набор", () => {
    expect(guideStepCount(targets(1000))).toBe(4);
    expect(guideStepCount(targets(2000))).toBe(5);
    expect(guideStepCount(targets(3000))).toBe(5);
    expect(guideStepCount(targets(3200))).toBe(6);
    for (let amount = 100; amount <= 100_000; amount += 97) expect(guideStepCount(targets(amount))).toBeLessThanOrEqual(7);
  });
});

describe("что читает человек", () => {
  it("один пасс — ни слова про набор", () => {
    const page = text(1000);
    expect(page).toContain("1429");
    expect(page).not.toMatch(/Второй пасс|ИЗ 2|понадобится ещё/);
  });

  it("2000: первый пасс 2143, второй 715, итог называет оба", () => {
    const page = text(2000);
    expect(page).toContain("Второй пасс: 715");
    expect(page).toContain("ПАСС 2 ИЗ 2");
    expect(page).toContain("два геймпасса: за 2143 R$ и за 715 R$");
    expect(page).not.toContain("2858");
  });

  it("3200: пасс 2 за 2143, потом 286 — остаток назван числом и ценой", () => {
    const page = text(3200);
    expect(page).toContain("Пасс 2: 2143");
    expect(page).toContain("Ещё нужен геймпасс за 286 R$ — следующий шаг");
    expect(page).toContain("Пасс 3: 286");
  });

  it("10 000: «Пассы 2–6», повторить пять раз, потом 1429", () => {
    const page = text(10_000);
    expect(page).toMatch(/Пассы 2–6: каждый за 2143/);
    expect(page).toContain("сделайте это 5 раз.");
    expect(page).toContain("Пасс 7: 1429");
  });
});

it("по ключу и руками просим одно и то же: ни одной цены выше 2143", () => {
  for (const amount of [1501, 2000, 2037, 3200, 4500, 10_000]) {
    for (const list of [targets(amount), createTargetsFor(amount)]) {
      expect(Math.max(...list.map((t) => t.price))).toBeLessThanOrEqual(2143);
      expect(list.reduce((sum, t) => sum + t.amount, 0)).toBe(amount);
    }
  }
});
