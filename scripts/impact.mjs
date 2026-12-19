#!/usr/bin/env node
/**
 * npm run impact -- <файл> [<файл> …]
 *
 * Что заденет правка: кто импортирует файл (два уровня) в сайте, ботах и
 * скриптах, какие тесты его проверяют (импортом или чтением исходника) и в
 * какие связанные группы карты он входит (docs/CODEMAP.md,
 * scripts/codemap-groups.json). Импорт не видит правил, переписанных словами
 * в другом канале, — поэтому группа печатается отдельной строкой «проверь ещё».
 *
 * Только чтение: ничего не запускает и не меняет.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const EXTS = [".ts", ".tsx", ".mjs", ".js", ".cjs"];
const SKIP = /(^|\/)(node_modules|\.next|dist|test-results|\.git|\.claude)(\/|$)/;

const targets = process.argv.slice(2).filter((a) => !a.startsWith("-"));
if (targets.length === 0) {
  console.error("Использование: npm run impact -- <путь к файлу> [ещё файлы]");
  process.exit(2);
}

const files = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (SKIP.test(rel)) continue;
    if (entry.isDirectory()) walk(full);
    else if (EXTS.includes(path.extname(entry.name))) files.push(rel);
  }
}
for (const dir of ["src", "bots", "scripts"]) walk(path.join(ROOT, dir));
const known = new Set(files);

function resolveSpec(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.join("src", spec.slice(2));
  else if (spec.startsWith("@shared/")) base = path.join("bots/shared", spec.slice(8));
  else if (spec.startsWith(".")) base = path.join(path.dirname(from), spec);
  else return null;
  base = path.normalize(base);
  const stripped = base.replace(/\.(js|mjs|cjs)$/, "");
  const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => stripped + e), ...EXTS.map((e) => path.join(base, `index${e}`))];
  return candidates.find((c) => known.has(c)) ?? null;
}

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)|jest\.mock\(\s*['"]([^'"]+)['"]/g;
const reverse = new Map();
const sources = new Map();
for (const file of files) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  sources.set(file, text);
  for (const m of text.matchAll(IMPORT_RE)) {
    const target = resolveSpec(file, m[1] || m[2] || m[3] || m[4]);
    if (!target || target === file) continue;
    if (!reverse.has(target)) reverse.set(target, new Set());
    reverse.get(target).add(file);
  }
}

const isTest = (f) => /(^|\/)__tests__\/|\.test\.(t|j)sx?$/.test(f);
const AREAS = [
  ["инструкция", (f) => f.startsWith("src/app/guide/") || f.startsWith("src/app/wb/")],
  ["TWA", (f) => f.startsWith("src/app/twa/")],
  ["/admin", (f) => f.startsWith("src/app/admin/") || f.startsWith("src/components/admin/")],
  ["API сайта", (f) => f.startsWith("src/app/api/")],
  ["сайт", (f) => f.startsWith("src/")],
  ["общее ботов", (f) => f.startsWith("bots/shared/")],
  ["TG", (f) => f.startsWith("bots/tg/")],
  ["ВК", (f) => f.startsWith("bots/vk/")],
  ["скрипты", (f) => f.startsWith("scripts/")],
];
// route.ts / page.tsx / handlers.ts без папки ничего не говорят — показываем путь.
const GENERIC = new Set(["route.ts", "page.tsx", "layout.tsx", "index.ts", "index.tsx", "handlers.ts", "bot.ts", "session.ts"]);
const label = (f) => (GENERIC.has(path.basename(f)) ? f.replace(/^src\/app\//, "").replace(/^bots\//, "") : path.basename(f));
const areaOf = (f) => AREAS.find(([, test]) => test(f))?.[0] ?? "прочее";

const groups = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/codemap-groups.json"), "utf8")).groups;
const groupsOf = (f) => Object.entries(groups).filter(([, g]) => g.patterns.some((p) => f.includes(p)));

for (const raw of targets) {
  const target = path.normalize(path.relative(ROOT, path.resolve(process.cwd(), raw)));
  if (!known.has(target)) {
    console.log(`\n✗ ${raw}: файл не найден среди src/, bots/, scripts/`);
    continue;
  }
  const level1 = [...(reverse.get(target) ?? [])];
  const level2 = new Set();
  for (const f of level1) for (const g of reverse.get(f) ?? []) if (g !== target && !level1.includes(g)) level2.add(g);

  // Тесты-сторожа читают исходник строкой («файл содержит …») — импорт их не покажет.
  const noExt = target.replace(/\.(tsx?|mjs|js)$/, "");
  const readers = files.filter((f) => isTest(f) && !level1.includes(f) && !level2.has(f) && (sources.get(f).includes(target) || sources.get(f).includes(`"${noExt.replace(/^src\//, "")}`)));

  const code1 = level1.filter((f) => !isTest(f));
  const code2 = [...level2].filter((f) => !isTest(f));
  const tests = [...new Set([...level1, ...level2].filter(isTest).concat(readers))].sort();

  console.log(`\n▶ ${target}`);
  console.log(`  Кто зависит (2 уровня): ${code1.length + code2.length} файлов кода, ${tests.length} тестов`);
  const byArea = new Map();
  for (const f of code1) (byArea.get(areaOf(f)) ?? byArea.set(areaOf(f), []).get(areaOf(f))).push(label(f));
  for (const f of code2) (byArea.get(areaOf(f)) ?? byArea.set(areaOf(f), []).get(areaOf(f))).push(`${label(f)}²`);
  for (const [name] of AREAS.concat([["прочее"]])) {
    const list = byArea.get(name);
    if (!list) continue;
    const shown = list.slice(0, 12).join(", ") + (list.length > 12 ? ` … ещё ${list.length - 12}` : "");
    console.log(`    ${name.padEnd(12)} ${String(list.length).padStart(3)}  ${shown}`);
  }
  console.log("    (² — второй уровень: импортирует того, кто импортирует файл)");

  const own = groupsOf(target);
  if (own.length) {
    for (const [letter, g] of own) console.log(`  Группа ${letter} «${g.name}»: ${g.check}`);
  } else {
    console.log("  В связанные группы карты не входит.");
  }
  if (tests.length) {
    console.log(`  Тесты: npx jest ${tests.slice(0, 30).join(" ")}${tests.length > 30 ? " …" : ""}`);
  } else {
    console.log("  Тестов, которые его проверяют, нет — подумай, нужен ли.");
  }
}
