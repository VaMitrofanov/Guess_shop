/** У сайта один клиент базы (27.12.2026): `bots/shared/db.ts` — только для ботов, он открывает свой пул и без DATABASE_URL не грузится. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(__dirname, "../..");

function entries(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : entries(path);
    return /^(route\.ts|page\.tsx|layout\.tsx)$/.test(entry.name) ? [path] : [];
  });
}

function file(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(root, "src", spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx"), base]
    .find((path) => existsSync(path) && statSync(path).isFile()) ?? null;
}

const cache = new Map<string, string[]>();
function imports(path: string): string[] {
  const known = cache.get(path);
  if (known) return known;
  const source = readFileSync(path, "utf8");
  const specs = [
    // `import type` и `{ type A, type B }` в сборку не попадают.
    ...[...source.matchAll(/^\s*(?:import|export)\s+(?!type\s)([\s\S]*?)from\s+["']([^"']+)["']/gm)]
      .filter(([, body]) => !/^\{[^}]*\}\s*$/.test(body) || body.replace(/[{}\s]/g, "").split(",").some((name) => name && !name.startsWith("type")))
      .map((match) => match[2]),
    ...[...source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]),
  ];
  const out = specs.map((spec) => file(path, spec)).filter((path): path is string => path !== null);
  cache.set(path, out);
  return out;
}

it("ни одна страница и ни один запрос сайта не тянут клиент базы ботов", () => {
  const target = join(root, "bots/shared/db.ts");
  const chains: string[] = [];
  for (const start of entries(join(root, "src/app"))) {
    const from = new Map<string, string | null>([[start, null]]);
    const queue = [start];
    while (queue.length) {
      const path = queue.shift()!;
      if (path === target) {
        const chain: string[] = [];
        for (let at: string | null = path; at; at = from.get(at) ?? null) chain.push(relative(root, at));
        chains.push(chain.join(" ← "));
        break;
      }
      for (const next of imports(path)) if (!from.has(next)) { from.set(next, path); queue.push(next); }
    }
  }
  expect(chains).toEqual([]);
});
