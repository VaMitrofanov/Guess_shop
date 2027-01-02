/**
 * Образы собирает GitHub, сервер скачивает готовое (28.12.2026). Тест держит две вещи, которые
 * молча ломают выкатку: файл не вошёл в отпечаток — правка не доедет до сервера; лишнее вошло —
 * боты перезапускаются из-за текста в docs.
 */
import { readFileSync } from "fs";
import { join } from "path";

const plan = require("../release/plan.js") as {
  SERVICES: Record<string, { dockerfile: string; args: Record<string, string>; entries?: string[] }>;
  REGISTRY: string;
  copySources: (dockerfile: string) => string[];
  entersImage: (service: string, dockerfile: string, path: string) => boolean;
  fingerprint: (service: string, dockerfile: string, tree: string) => string;
  healthcheckOf: (dockerfile: string) => string | null;
  releaseFiles: (release: { commit: string; services: Record<string, { digest: string; source: string; healthcheck?: string | null }> }) => Record<string, string>;
  changedServices: (before: unknown, after: unknown) => string[];
};

const read = (path: string) => readFileSync(join(__dirname, "../..", path), "utf8");
const dockerfile = Object.fromEntries(Object.entries(plan.SERVICES).map(([name, { dockerfile: path }]) => [name, read(path)]));
const enters = (path: string) => Object.keys(plan.SERVICES).filter((service) => plan.entersImage(service, dockerfile[service], path)).join(" ");
const tree = (files: Record<string, string>) => Object.entries(files).map(([path, id]) => `100644 blob ${id}\t${path}`).join("\n");

describe("что входит в образ", () => {
  it.each([
    ["общее ядро — во все три", "bots/shared/orders/notice.ts", "web tg vk"],
    ["картинка ядра — во все три", "bots/shared/assets/brand/key-steps.jpg", "web tg vk"],
    ["схема базы — во все три", "prisma/schema.prisma", "web tg vk"],
    ["страница сайта", "src/app/page.tsx", "web"],
    ["заголовки безопасности: раньше сервер их правку не замечал", "next-security.ts", "web"],
    ["новый файл в корне: лишняя сборка дешевле пропущенной", "proxy.config.ts", "web"],
    ["код бота Telegram", "bots/tg/handlers.ts", "tg"],
    ["админка бота Telegram", "bots/tg/admin/index.ts", "tg"],
    ["библиотеки бота ВКонтакте", "bots/vk/package-lock.json", "vk"],
    ["сертификат банка", "certs/russian-trusted-ca.pem", "web tg"],
    ["свой Dockerfile — только своему", "bots/vk/Dockerfile", "vk"],
    ["список исключений — всем", ".dockerignore", "web tg vk"],
    ["тесты — никому", "bots/shared/__tests__/orders.test.ts", ""],
    ["документация — никому", "docs/ops/deploy.md", ""],
    ["миграции применяют отдельно", "prisma/migrations/20261228_x/migration.sql", ""],
    ["служебные скрипты — никому", "scripts/smoke-site.mjs", ""],
  ])("%s", (_, path, services) => expect(enters(path)).toBe(services));

  it("папка внутри бота, которой нет в Dockerfile, в образ не попадёт — это поймает проба образа", () => {
    expect(enters("bots/vk/new-folder/file.ts")).toBe("");
    expect(plan.SERVICES.tg.entries).toEqual(["bot.ts", "worker.ts"]);
    expect(plan.SERVICES.vk.entries).toEqual(["bot.ts"]);
  });

  it("копии из соседних слоёв сборки — не файлы репозитория", () => {
    expect(plan.copySources("COPY --from=deps /app/node_modules ./node_modules\nCOPY --chown=a:b bots/vk/*.ts ./bots/vk/")).toEqual(["bots/vk/*.ts"]);
  });
});

describe("отпечаток", () => {
  const files = { "bots/vk/bot.ts": "a1", "bots/shared/db.ts": "b1", "docs/README.md": "c1", "bots/vk/Dockerfile": "d1" };
  const mark = (changes: Record<string, string> = {}) => plan.fingerprint("vk", dockerfile.vk, tree({ ...files, ...changes }));

  it("меняется вместе с кодом и не зависит от порядка и документации", () => {
    expect(mark({ "bots/vk/bot.ts": "a2" })).not.toBe(mark());
    expect(mark({ "bots/vk/new.ts": "e1" })).not.toBe(mark());
    expect(mark({ "docs/README.md": "c2" })).toBe(mark());
    expect(plan.fingerprint("vk", dockerfile.vk, tree(files).split("\n").reverse().join("\n"))).toBe(mark());
  });

  it("пустой список файлов — ошибка, а не новый образ", () => {
    expect(() => plan.fingerprint("vk", dockerfile.vk, "")).toThrow("ни одного файла");
  });
});

describe("ветка выкатки", () => {
  const services = {
    web: { digest: "sha256:1", source: "aaa", healthcheck: plan.healthcheckOf(dockerfile.web) },
    vk: { digest: "sha256:2", source: "bbb", healthcheck: plan.healthcheckOf(dockerfile.vk) },
  };
  const files = plan.releaseFiles({ commit: "c0ffee", services });

  it("сервер скачивает образ по точному номеру, а не по метке", () => {
    expect(files["vk/Dockerfile"]).toMatch(new RegExp(`^FROM ${plan.REGISTRY}/vk@sha256:2$`, "m"));
    expect(files["vk/Dockerfile"]).not.toMatch(/RUN|COPY|ARG/);
  });

  it("сайт называет свою версию: её ждёт scripts/deploy-web.sh", () => {
    expect(files["web/Dockerfile"]).toMatch(/^ENV RELEASE_SOURCE=aaa$/m);
    expect(read("src/app/api/health/route.ts")).toContain('"x-release": process.env.RELEASE_SOURCE');
    expect(read("scripts/deploy-web.sh")).toContain('"x-release:"');
  });

  it("проверка здоровья сайта едет вместе с образом: Coolify ищет её в тексте файла", () => {
    expect(files["web/Dockerfile"]).toContain("/api/health");
    expect(files["web/Dockerfile"]).toMatch(/^HEALTHCHECK [\s\S]*\n {4}CMD wget/m);
  });

  it("трогаем только то, что изменилось", () => {
    expect(plan.changedServices(null, services)).toEqual(["web", "vk"]);
    expect(plan.changedServices({ web: { digest: "sha256:1" }, vk: { digest: "sha256:0" } }, services)).toEqual(["vk"]);
    expect(JSON.parse(files["release.json"])).toEqual({ commit: "c0ffee", services: { web: { digest: "sha256:1", source: "aaa" }, vk: { digest: "sha256:2", source: "bbb" } } });
  });
});

describe("задача на GitHub", () => {
  const ci = read(".github/workflows/ci.yml");
  const release = ci.slice(ci.indexOf("\n  release:"));

  it("без зелёных проверок и образов выкатки нет", () => {
    expect(release).toContain("needs: [verify, images]");
    expect(release).toContain("if: github.event_name == 'push'");
  });

  it("собирает все сервисы из списка", () => {
    expect(ci).toContain(`service: [${Object.keys(plan.SERVICES).join(", ")}]`);
  });

  it("секретов проекта сборке не даём: только ключ самого GitHub", () => {
    expect([...ci.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]).filter((name) => name !== "GITHUB_TOKEN")).toEqual([]);
    expect(Object.keys(plan.SERVICES.web.args).every((name) => name.startsWith("NEXT_PUBLIC_"))).toBe(true);
    for (const name of Object.keys(plan.SERVICES.web.args)) expect(dockerfile.web).toMatch(new RegExp(`^ARG ${name}$`, "m"));
  });
});
