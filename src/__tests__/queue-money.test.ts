/**
 * Очередь выкупа — одно число и одна подпись в обеих админках (28.12.2026).
 * Раньше та же очередь стояла как «25 297 R$» и «17 700 R$ к выкупу».
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { clientsText, queueMoney, spendSql, spendText } from "@/lib/queue-money";
import { expectedGamepassPrice } from "@/lib/gamepass-plan";

const nbsp = (s: string) => s.replace(/\u00a0|\u202f/g, " ");

it("подпись называет, что спишется и что получат клиенты", () => {
  expect(nbsp(spendText(25297))).toBe("спишется 25 297 R$");
  expect(nbsp(clientsText(17700))).toBe("клиентам 17 700 R$");
  expect(nbsp(queueMoney(25297, 17700))).toBe("спишется 25 297 R$ · клиентам 17 700 R$");
});

it("в базе та же формула, что в ядре: округление по каждому заказу", () => {
  expect(spendSql()).toBe("COALESCE(SUM(CEIL(amount / 0.7)), 0)::int");
  expect(spendSql('"a" = 1')).toBe('COALESCE(SUM(CEIL(amount / 0.7)) FILTER (WHERE "a" = 1), 0)::int');
  expect(expectedGamepassPrice(500)).toBe(715);
});

it("своей формулы и своих слов про очередь у экранов нет", () => {
  const files = execFileSync("git", ["ls-files", "src/lib", "src/app/api", "src/app/twa", "src/components"], { encoding: "utf8" })
    .split("\n").filter((f) => /\.tsx?$/.test(f) && !/queue-money|storefront-pulse|economics/.test(f));
  const own = files.filter((f) => /SUM\(CEIL\(amount \/ 0\.7\)\)|R\$\s*(?:<\/\w+>)?\s*грязными|чистыми клиенту</.test(readFileSync(f, "utf8")));
  expect(own).toEqual([]);
});
