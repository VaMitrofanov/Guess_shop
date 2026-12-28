/**
 * Из чего состоит образ каждого сервиса и что увидит сервер. Только чистые функции:
 * их зовут сборка на GitHub (`images.mjs`) и тест. Как всё устроено — docs/ops/deploy.md,
 * «Образы собирает GitHub».
 */
const { createHash } = require("node:crypto");

const REGISTRY = "ghcr.io/vamitrofanov/guess_shop";
/** Ветка, за которой следит сервер. Пишет её только GitHub. */
const RELEASE_BRANCH = "release";

const SERVICES = {
  web: {
    title: "сайт",
    dockerfile: "Dockerfile",
    // Эти три значения попадают в код страниц и видны в браузере каждому. Секретов сборке не нужно.
    args: {
      NEXT_PUBLIC_APP_URL: "https://robloxbank.ru",
      NEXT_PUBLIC_VK_APP_ID: "54539012",
      NEXT_PUBLIC_VK_AUTH_ENABLED: "true",
    },
    // `COPY . .` берёт весь репозиторий, но этого в образе сайта нет.
    skip: /^(docs|scripts|infra|\.github|bots\/(tg|vk))\/|^prisma\/migrations\/|^jest\.[\w.]*js$|^eslint\.config\.mjs$|^\.(gitignore|env\.example)$/,
  },
  tg: { title: "Telegram", dockerfile: "bots/tg/Dockerfile", args: {}, entries: ["bot.ts", "worker.ts"], skip: /^prisma\/migrations\// },
  vk: { title: "ВКонтакте", dockerfile: "bots/vk/Dockerfile", args: {}, entries: ["bot.ts"], skip: /^prisma\/migrations\// },
};

/** Тесты и тексты не попадают ни в один образ (`.dockerignore`). */
const NEVER = /(^|\/)__tests__\/|\.(test|spec)\.tsx?$|\.md$/;

/** Что Dockerfile берёт из репозитория: источники всех `COPY`, кроме копий из соседних слоёв. */
const copySources = (dockerfile) => dockerfile.split("\n")
  .filter((line) => /^COPY\s/.test(line) && !/--from=/.test(line))
  .flatMap((line) => line.trim().split(/\s+/).slice(1).filter((word) => !word.startsWith("--")).slice(0, -1))
  .map((source) => source.replace(/^\.\//, ""));

const matches = (source, path) => {
  if (source === ".") return true;
  if (!source.includes("*")) return path === source || path.startsWith(`${source}/`);
  return new RegExp(`^${source.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`).test(path);
};

/** Попадает ли файл в образ сервиса. Незнакомый файл в корне считается нужным сайту: лишняя сборка дешевле пропущенной. */
function entersImage(service, dockerfile, path) {
  if (path === SERVICES[service].dockerfile || path === ".dockerignore") return true;
  if (NEVER.test(path) || SERVICES[service].skip.test(path)) return false;
  return copySources(dockerfile).some((source) => matches(source, path));
}

/** Отпечаток содержимого образа. `tree` — строки `git ls-tree -r`. Тот же отпечаток — образ уже собран. */
function fingerprint(service, dockerfile, tree) {
  const files = tree.split("\n").filter(Boolean).map((line) => {
    const [meta, path] = line.split("\t");
    return { path, id: meta.split(" ").filter((_, i) => i !== 1).join(" ") };
  }).filter(({ path }) => entersImage(service, dockerfile, path));
  if (!files.length) throw new Error(`${service}: в образ не попадает ни одного файла`);
  const hash = createHash("sha256").update(JSON.stringify(SERVICES[service].args));
  for (const { path, id } of files.sort((a, b) => (a.path < b.path ? -1 : 1))) hash.update(`\n${id} ${path}`);
  return hash.digest("hex").slice(0, 20);
}

/** `HEALTHCHECK` из Dockerfile: Coolify ищет его в тексте файла, в готовый образ он не заглядывает. */
const healthcheckOf = (dockerfile) => dockerfile.match(/^HEALTHCHECK\s(?:.*\\\n)*.*$/m)?.[0] ?? null;

/** Всё, что собирает сервер: скачать готовый образ по точному номеру. Сайт ещё называет свою версию: её ждёт `scripts/deploy-web.sh`. */
const releaseDockerfile = ({ service, digest, source, healthcheck }) => [
  `# ${SERVICES[service].title}: образ собран и проверен на GitHub, отпечаток ${source}.`,
  "# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.",
  `FROM ${REGISTRY}/${service}@${digest}`,
  ...(service === "web" ? [`ENV RELEASE_SOURCE=${source}`] : []),
  ...(healthcheck ? [healthcheck] : []),
  "",
].join("\n");

/** Файлы ветки выкатки. Неизменившийся сервис не трогаем: сервер пересобирает только то, что поменялось. */
function releaseFiles({ commit, services }) {
  const files = {
    "README.md": [
      "# Ветка выкатки",
      "",
      "Её пишет GitHub после зелёных проверок `main`: по одному файлу сборки на сервис, внутри — ссылка на готовый образ.",
      "Сервер скачивает образ и меняет контейнер. Код — в ветке `main`, порядок — `docs/ops/deploy.md`.",
      "",
    ].join("\n"),
    "release.json": `${JSON.stringify({ commit, services: Object.fromEntries(Object.entries(services).map(([name, { digest, source }]) => [name, { digest, source }])) }, null, 2)}\n`,
  };
  for (const [service, { digest, source, healthcheck }] of Object.entries(services)) {
    files[`${service}/Dockerfile`] = releaseDockerfile({ service, digest, source, healthcheck });
  }
  return files;
}

/** Что поменялось против прошлой выкатки: по номеру образа, а не по отпечатку. */
const changedServices = (before, after) => Object.keys(after).filter((name) => before?.[name]?.digest !== after[name].digest);

module.exports = { REGISTRY, RELEASE_BRANCH, SERVICES, copySources, entersImage, fingerprint, healthcheckOf, releaseDockerfile, releaseFiles, changedServices };
