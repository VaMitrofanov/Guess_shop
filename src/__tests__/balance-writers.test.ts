import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Баланс бонусов меняет только журнал (27.12.2026). Крон сгорания списывал его напрямую, и у
 * 102 клиентов баланс с журналом не сходился: спор «куда делся бонус» закрыть было нечем.
 */
const root = join(__dirname, "../..");
/** Здесь движение баланса и строка журнала — в одной транзакции. */
const LEDGER_FILES = [
  "bots/shared/account-merge.ts",
  "bots/shared/order-benefits.ts",
  "src/lib/bonus-ledger.ts",
  "src/lib/canonical-web-order.ts",
  "src/lib/web-order-benefits.ts",
];
const WRITES_BALANCE = /\bbalance\s*:\s*\{\s*(increment|decrement|set)\b|\.user\s*\.\s*update(Many)?\(\{[^;]*?\bdata\s*:\s*\{[^}]*\bbalance\s*:/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(name) ? [p] : [];
  });
}

it("мимо журнала баланс никто не пишет", () => {
  const writers = [...files(join(root, "src")), ...files(join(root, "bots"))]
    .filter((p) => WRITES_BALANCE.test(readFileSync(p, "utf8")))
    .map((p) => relative(root, p))
    .filter((p) => !LEDGER_FILES.includes(p));
  expect(writers).toEqual([]);
});

it("сторож видит прямое списание", () => {
  expect(WRITES_BALANCE.test("await db.user.update({ where: { id }, data: { balance: { decrement: 100 } } })")).toBe(true);
  expect(WRITES_BALANCE.test("await tx.user.update({ where: { id }, data: { balance: x + 1 } })")).toBe(true);
  expect(WRITES_BALANCE.test("db.user.findUnique({ where: { id }, select: { balance: true } })")).toBe(false);
});
