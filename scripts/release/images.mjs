#!/usr/bin/env node
/**
 * Образы собирает GitHub, сервер скачивает готовое (.github/workflows/ci.yml, docs/ops/deploy.md).
 *
 *   node scripts/release/images.mjs plan            отпечатки сервисов, работает и на своей машине
 *   node scripts/release/images.mjs build web       собрать, запустить на пробу, положить в реестр
 *   node scripts/release/images.mjs publish         записать ветку выкатки: отсюда начинается сервер
 *
 * Тот же отпечаток — образ уже есть: ни сборки, ни перезапуска. Поэтому правка текста в docs
 * ничего не перезапускает, а откат коммита возвращает прежний образ сразу.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changedServices, fingerprint, healthcheckOf, REGISTRY, RELEASE_BRANCH, releaseFiles, SERVICES } from "./plan.js";

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: "inherit", ...options });
const read = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
const attempt = (action) => { try { return action(); } catch { return null; } };
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function describe(service) {
  const dockerfile = readFileSync(SERVICES[service].dockerfile, "utf8");
  const source = fingerprint(service, dockerfile, read("git", ["ls-tree", "-r", "HEAD"]));
  return { dockerfile, source, tag: `${REGISTRY}/${service}:src-${source}` };
}

/** Номер готового образа в реестре; нет такого — null. */
const digestOf = (tag) => attempt(() => JSON.parse(read("docker", ["buildx", "imagetools", "inspect", tag, "--format", "{{json .Manifest}}"])).digest ?? null);

/** Сайт: те же проверки, что у живого (`smoke-site.mjs`), только без базы и секретов. */
async function trySite(image, dockerfile) {
  run("docker", ["run", "-d", "--name", "probe", "-p", "127.0.0.1:3100:3000", image]);
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      up = await fetch("http://127.0.0.1:3100/api/health").then((response) => response.ok, () => false);
      if (!up) await pause(1000);
    }
    if (!up) throw new Error("сайт из образа не ответил за 40 секунд");
    // Команду проверки здоровья запускаем внутри: сервер меняет контейнер по её ответу.
    run("docker", ["exec", "probe", "sh", "-c", healthcheckOf(dockerfile).replace(/\\\n/g, " ").replace(/^.*?\sCMD\s/, "")]);
    run("node", ["scripts/smoke-site.mjs", "--base=http://127.0.0.1:3100", "--expect-public"]);
  } catch (error) {
    attempt(() => run("docker", ["logs", "--tail", "60", "probe"]));
    throw error;
  } finally {
    attempt(() => read("docker", ["rm", "-f", "probe"]));
  }
}

/** Бот: без токена он обязан загрузить весь свой код и остановиться ровно на этой строке. Нет файла в образе — ошибка будет другой. */
function tryBot(image, entry) {
  const probe = ["run", "--rm", "-e", "DATABASE_URL=postgresql://probe:probe@127.0.0.1:1/probe", image, "node", "--import", "tsx", entry];
  let said = "";
  try {
    said = read("docker", probe, { timeout: 60_000 });
  } catch (error) {
    said = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
  }
  if (!/_TOKEN is not set/.test(said)) throw new Error(`${entry} из образа не дошёл до проверки токена:\n${said.slice(-3000)}`);
  console.log(`  ✅ ${entry}: весь код на месте`);
}

async function build(service) {
  const { dockerfile, source, tag } = describe(service);
  if (digestOf(tag)) return console.log(`${SERVICES[service].title}: образ ${source} уже собран`);

  const ref = `${REGISTRY}/${service}`;
  const report = join(mkdtempSync(join(tmpdir(), "image-")), "report.json");
  run("docker", [
    "buildx", "build", "--platform", "linux/amd64", "--pull", "--provenance=false", "--sbom=false",
    "--file", SERVICES[service].dockerfile,
    ...Object.entries(SERVICES[service].args).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]),
    "--label", "org.opencontainers.image.source=https://github.com/VaMitrofanov/Guess_shop",
    "--label", `org.opencontainers.image.revision=${read("git", ["rev-parse", "HEAD"])}`,
    "--cache-from", `type=registry,ref=${ref}:cache`,
    "--cache-to", `type=registry,ref=${ref}:cache,mode=max`,
    "--output", `type=image,name=${ref},push-by-digest=true,name-canonical=true,push=true`,
    "--metadata-file", report,
    ".",
  ]);
  const image = `${ref}@${JSON.parse(readFileSync(report, "utf8"))["containerimage.digest"]}`;

  // Метку, по которой образ находит выкатка, получает только тот, что запустился.
  if (service === "web") await trySite(image, dockerfile);
  else for (const entry of SERVICES[service].entries) tryBot(image, entry);
  run("docker", ["buildx", "imagetools", "create", "--prefer-index=false", "--tag", tag, image]);
  console.log(`${SERVICES[service].title}: образ ${source} собран и проверен`);
}

function publish() {
  const commit = read("git", ["rev-parse", "HEAD"]);
  const services = Object.fromEntries(Object.keys(SERVICES).map((service) => {
    const { dockerfile, source, tag } = describe(service);
    const digest = digestOf(tag);
    if (!digest) throw new Error(`${service}: в реестре нет образа ${tag}`);
    return [service, { digest, source, healthcheck: healthcheckOf(dockerfile) }];
  }));

  const known = attempt(() => { read("git", ["fetch", "--depth=1", "origin", RELEASE_BRANCH]); return read("git", ["rev-parse", "FETCH_HEAD"]); });
  const before = known && attempt(() => JSON.parse(read("git", ["show", `${known}:release.json`])).services);
  const changed = changedServices(before, services);

  const dir = join(mkdtempSync(join(tmpdir(), "release-")), "tree");
  if (known) run("git", ["worktree", "add", "--detach", dir, known]);
  else run("git", ["worktree", "add", "--orphan", "-b", RELEASE_BRANCH, dir]);
  for (const [path, text] of Object.entries(releaseFiles({ commit, services }))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const what = changed.length ? changed.map((service) => SERVICES[service].title).join(", ") : "образы те же, сервер ничего не меняет";
  const git = (...args) => run("git", ["-C", dir, "-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", ...args]);
  git("add", "-A");
  git("commit", "--allow-empty", "-m", `Выкатка ${commit.slice(0, 7)}: ${what}`);
  git("push", "origin", `HEAD:refs/heads/${RELEASE_BRANCH}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Выкатка ${commit.slice(0, 7)}\n\n${what}\n`);
}

const [action, service] = process.argv.slice(2);
if (action === "plan") for (const name of Object.keys(SERVICES)) console.log(name, describe(name).source);
else if (action === "build" && SERVICES[service]) await build(service);
else if (action === "publish") publish();
else { console.error("images.mjs plan | build web|tg|vk | publish"); process.exit(2); }
