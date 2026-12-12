import fs from "node:fs";
import process from "node:process";
import { ESLint } from "eslint";

// Гейт старого lint-долга вне критичного коридора (`lint:critical` — там ноль
// предупреждений, и это отдельная проверка).
//
// Как считает. База — `scripts/lint-baseline.json`: «файл | правило → сколько
// предупреждений». Красный, только если есть ошибка или в каком-то файле по
// какому-то правилу предупреждений СТАЛО БОЛЬШЕ. Сдвиг строк, правка соседнего
// кода, удаление старого долга — не красный.
//
// Почему так (12.12.2026). До этого база была sha256 от списка предупреждений
// вместе с номерами строк: любая правка файла с долгом сдвигала строки и роняла
// гейт. С 18.10 он был красным постоянно, к красному привыкли, и новая
// регрессия перестала быть видна. История прежних правок базы — в git log
// этого файла.
//
// Команды:
//   npm run lint:regression                 — проверка
//   npm run lint:regression -- --update     — записать текущее состояние в базу
//                                             (только когда долг уменьшился или
//                                             рост осознанный — объясни в коммите)

const BASELINE_PATH = new URL("./lint-baseline.json", import.meta.url);
const update = process.argv.includes("--update");

const eslint = new ESLint();
const results = await eslint.lintFiles(["."]);
const cwd = `${process.cwd()}/`;

let errorCount = 0;
const current = {};
for (const result of results) {
  const file = result.filePath.startsWith(cwd) ? result.filePath.slice(cwd.length) : result.filePath;
  for (const message of result.messages) {
    if (message.severity === 2) errorCount += 1;
    if (message.severity !== 1) continue;
    const key = `${file}|${message.ruleId ?? "unknown"}`;
    current[key] = (current[key] ?? 0) + 1;
  }
}
const total = Object.values(current).reduce((sum, n) => sum + n, 0);
const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));

if (update) {
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
  process.stdout.write(`Lint baseline updated: ${total} warnings in ${Object.keys(sorted).length} file|rule pairs.\n`);
  process.exit(errorCount > 0 ? 1 : 0);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
const baselineTotal = Object.values(baseline).reduce((sum, n) => sum + n, 0);
const grown = Object.entries(current)
  .filter(([key, n]) => n > (baseline[key] ?? 0))
  .map(([key, n]) => `  ${key}: ${baseline[key] ?? 0} → ${n}`);

if (errorCount > 0 || grown.length > 0) {
  const formatter = await eslint.loadFormatter("stylish");
  const touched = new Set(grown.map((line) => line.trim().split("|")[0]));
  const relevant = results.filter((r) => r.errorCount > 0 || touched.has(r.filePath.slice(cwd.length)));
  process.stderr.write(await formatter.format(relevant));
  process.stderr.write(
    `\nLint regression gate failed: errors=${errorCount}, warnings ${baselineTotal} → ${total}.\n` +
    (grown.length ? `Выросло по файлу и правилу:\n${grown.join("\n")}\n` : ""),
  );
  process.exitCode = 1;
} else {
  const hint = total < baselineTotal
    ? ` Долг уменьшился (${baselineTotal} → ${total}) — зафиксируй: npm run lint:regression -- --update.`
    : "";
  process.stdout.write(`Lint regression gate OK: ${total} legacy warnings, ни в одном файле не выросло.${hint}\n`);
}
