/**
 * Проверка документации (13.12.2026, владелец: «проверяй детально и делай всё,
 * что нужно»). Входит в `npm test`, а значит и в `npm run gates`. Справка —
 * docs/README.md, раздел «Проверка документации».
 *
 * Ловит то, что раньше расходилось молча:
 *   • ссылка между страницами ведёт в никуда (файл переехал или удалён);
 *   • путь к коду в обратных кавычках устарел (файл переименовали);
 *   • шаблон группы в scripts/codemap-groups.json больше ничего не ловит;
 *   • страница блока разрослась или потеряла обязательные части;
 *   • решение лежит в decisions/, но его нет в оглавлении;
 *   • в публичный репозиторий попал IP сервера, UUID Coolify или токен
 *     (13.12.2026 так нашлись IP RF-сервера и UUID Web в docs/).
 * Архив (docs/archive) не справка: его ссылки и пути не проверяем, а секреты — да.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { basename, dirname, join, relative, resolve } from "path";

const ROOT = resolve(__dirname, "../..");
const DOCS = join(ROOT, "docs");
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".claude", "coverage", ".turbo", "out", "dist"]);

function walk(dir: string, keep: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(join(dir, entry.name), keep, out);
    } else if (keep(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const rel = (file: string) => relative(ROOT, file).split("\\").join("/");
const read = (file: string) => readFileSync(file, "utf8");
/** Без блоков кода ``` — там примеры, а не ссылки. */
const prose = (text: string) => text.replace(/^```[\s\S]*?^```/gm, "");

const allMd = walk(DOCS, (f) => f.endsWith(".md"));
const liveMd = allMd.filter((f) => !rel(f).startsWith("docs/archive/"));
const repoFiles = walk(ROOT, () => true).map(rel);
const repoBasenames = new Set(repoFiles.map((f) => basename(f)));

/** Есть только локально (в .gitignore) — в чужом чекауте их нет, и это нормально. */
const LOCAL_ONLY = [/^HANDOFF\.md$/, /^handoff-archive\//, /^\.env(\.|$)/, /^\.ai-teach\//, /^\.claude\//];

describe("документация", () => {
  test("ссылки между страницами (кроме архива) ведут на существующие файлы", () => {
    const broken: string[] = [];
    for (const file of liveMd) {
      for (const m of prose(read(file)).matchAll(/\]\(([^)\s]+)\)/g)) {
        const raw = m[1];
        if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#")) continue;
        const path = decodeURI(raw.split("#")[0].split("?")[0]);
        if (!path) continue;
        const target = resolve(dirname(file), path);
        if (!existsSync(target)) broken.push(`${rel(file)} → ${raw}`);
      }
    }
    expect(broken).toEqual([]);
  });

  // roadmap не проверяем: план законно называет файлы, которых ещё нет.
  test("пути к коду в CODEMAP, блоках, решениях, ops и оглавлении существуют", () => {
    const pages = liveMd.filter((f) => /^docs\/(CODEMAP|README)\.md$|^docs\/(blocks|decisions|ops)\//.test(rel(f)));
    const ROOTS = /^(src|bots|scripts|prisma|public|docs)\//;
    const CODE_FILE = /^[\w.[\]-]+\.(ts|tsx|mjs|cjs|js|json|prisma|sql|sh)$/;
    const missing: string[] = [];
    for (const file of pages) {
      for (const m of prose(read(file)).matchAll(/`([^`\n]+)`/g)) {
        const token = m[1].trim().replace(/:[\d,–-]+$/, "").replace(/[.,;)]+$/, "");
        if (/[\s<>*{}$=|"'«»]/.test(token) || token.includes("…")) continue;
        if (LOCAL_ONLY.some((re) => re.test(token))) continue;
        if (ROOTS.test(token)) {
          if (!existsSync(join(ROOT, token))) missing.push(`${rel(file)}: ${token}`);
        } else if (CODE_FILE.test(token) && !token.startsWith(".")) {
          if (!repoBasenames.has(token)) missing.push(`${rel(file)}: ${token} (нет файла с таким именем)`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test("каждый шаблон связанных групп (codemap-groups.json) ловит хотя бы один файл", () => {
    const { groups } = JSON.parse(read(join(ROOT, "scripts/codemap-groups.json"))) as {
      groups: Record<string, { patterns: string[] }>;
    };
    const dead: string[] = [];
    for (const [key, group] of Object.entries(groups)) {
      for (const pattern of group.patterns) {
        if (!repoFiles.some((f) => f.includes(pattern))) dead.push(`${key}: ${pattern}`);
      }
    }
    expect(dead).toEqual([]);
  });

  test("страницы блоков: до 300 строк, по шаблону и в оглавлении блоков", () => {
    const index = read(join(DOCS, "blocks/README.md"));
    const problems: string[] = [];
    for (const file of allMd.filter((f) => rel(f).startsWith("docs/blocks/") && basename(f) !== "README.md")) {
      const text = read(file);
      const name = basename(file);
      const lines = text.split("\n").length;
      if (lines > 300) problems.push(`${name}: ${lines} строк (> 300)`);
      if (!/^# \S/.test(text)) problems.push(`${name}: нет заголовка # в первой строке`);
      for (const part of ["Зачем блок", "Где код", "Известные дыры"]) {
        if (!new RegExp(`^##\\s+${part}|\\*\\*${part}\\.?\\*\\*`, "m").test(text)) problems.push(`${name}: нет части «${part}»`);
      }
      if (!index.includes(`](${name})`)) problems.push(`${name}: нет в blocks/README.md`);
    }
    expect(problems).toEqual([]);
  });

  test("каждое решение из decisions/ есть в его оглавлении", () => {
    const index = read(join(DOCS, "decisions/README.md"));
    const unlisted = readdirSync(join(DOCS, "decisions"))
      .filter((f) => f.endsWith(".md") && f !== "README.md")
      .filter((f) => !index.includes(`](${f})`));
    expect(unlisted).toEqual([]);
  });

  test("в docs/ нет IP серверов, UUID Coolify и токенов (репозиторий публичный)", () => {
    const ALLOWED_IP = /^(0\.0\.0\.0|127\.0\.0\.1|8\.8\.8\.8|1\.1\.1\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|128\.116\.\d+\.\d+|104\.(1[6-9]|2\d|3[01])\.\d+\.\d+|203\.0\.113\.\d+|198\.51\.100\.\d+)$/;
    const SECRET = [
      { what: "токен Telegram-бота", re: /\b\d{8,10}:AA[\w-]{30,}\b/ },
      { what: "ключ Anthropic", re: /\bsk-ant-[\w-]{20,}/ },
      { what: "токен GitHub", re: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
      { what: "ключ AWS", re: /\bAKIA[0-9A-Z]{16}\b/ },
      { what: "токен ВК", re: /\bvk1\.a\.[\w-]{30,}/ },
      { what: "приватный ключ", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
      { what: "Bearer-токен", re: /Bearer\s+[A-Za-z0-9._~+/-]{32,}/ },
    ];
    const found: string[] = [];
    for (const file of allMd) {
      const text = read(file);
      for (const m of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
        if (!ALLOWED_IP.test(m[0])) found.push(`${rel(file)}: IP ${m[0].split(".").slice(0, 2).join(".")}.…`);
      }
      // UUID ресурса Coolify: 24 знака [a-z0-9], есть и буквы, и цифры.
      for (const m of text.matchAll(/\b[a-z0-9]{24}\b/g)) {
        if (/[a-z]/.test(m[0]) && /\d/.test(m[0])) found.push(`${rel(file)}: похоже на UUID Coolify ${m[0].slice(0, 4)}…`);
      }
      for (const { what, re } of SECRET) {
        if (re.test(text)) found.push(`${rel(file)}: ${what}`);
      }
    }
    expect(found).toEqual([]);
  });

  test("оглавление docs/README.md ссылается на каждую живую тему в корне docs/", () => {
    const index = read(join(DOCS, "README.md"));
    const topics = readdirSync(DOCS).filter((f) => f.endsWith(".md") && f !== "README.md" && statSync(join(DOCS, f)).isFile());
    const orphans = topics.filter((f) => !index.includes(`](${f})`));
    expect(orphans).toEqual([]);
  });
});
