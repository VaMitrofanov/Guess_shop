/**
 * Сторож: цену пасса считает только ядро `gamepass-plan.ts` (27.12.2026).
 *
 * Правило «не больше 1500 на руки одним пассом» решили 14.12.2026, но до
 * приветствий ботов, админки и части страниц сайта оно не дошло: каждая
 * считала `Math.ceil(x / 0.7)` сама и просила 2858 R$ за заказ на 2000.
 *
 * Разрешено: само ядро, комментарии и `CEIL(amount / 0.7)` внутри SQL-сводок —
 * там складывают уже выкупленное, а не называют цену.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "../../..");
const CORE = "bots/shared/gamepass-plan.ts";

/** Код без комментариев и без SQL-сводок. */
const codeOnly = (source: string): string => source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|\s)\/\/.*$/gm, "$1")
  .replace(/(?<!Math\.)\bceil\(amount \/ 0\.7\)/gi, "");

/** «x / 0.7», «x * 0.7», «(x * 7) / 10» — цена пасса или сумма на руки своими силами. */
const OWN_FORMULA = [/[\w)\]]\s*[*/]\s*0\.7\b/, /\*\s*7\s*\)?\s*\/\s*10\b/];
const hasOwnFormula = (source: string): boolean => OWN_FORMULA.some((re) => re.test(codeOnly(source)));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

it("формула цены — только в ядре", () => {
  const own = [...files(join(ROOT, "src")), ...files(join(ROOT, "bots"))]
    .map((path) => ({ file: relative(ROOT, path), source: readFileSync(path, "utf8") }))
    .filter(({ file, source }) => file !== CORE && hasOwnFormula(source))
    .map(({ file }) => file);
  expect(own).toEqual([]);
});

it("сторож видит формулу в коде и не путает её с текстом и SQL", () => {
  for (const code of ["Math.ceil(amount / 0.7)", "Math.floor(price * 0.7)", "Math.floor((price * 7) / 10)", "order.amount/0.7"]) {
    expect(hasOwnFormula(`const x = ${code};`)).toBe(true);
  }
  for (const text of ["// ceil(x / 0.7)", "/* price * 0.7 */", "SUM(CEIL(amount / 0.7))", "0.8 - (0.8 - 0.7) / 2000", "ceil(номинал / 0.7)"]) {
    expect(hasOwnFormula(text)).toBe(false);
  }
  expect(hasOwnFormula(readFileSync(join(ROOT, CORE), "utf8"))).toBe(true);
});
