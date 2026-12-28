#!/usr/bin/env bash
#
# Дождаться выкатки и проверить сайт. Ничего не запускает и ключей не просит.
#
# После push в main GitHub проверяет код, собирает образы и пишет ветку release, по ней сервер
# меняет контейнеры (docs/ops/deploy.md). Скрипт ждёт ветку со своим коммитом, потом сайт этой
# версии: её называет заголовок x-release у /api/health.
#
#   scripts/deploy-web.sh             # дождаться текущего коммита → smoke-site и smoke-corridor
#   scripts/deploy-web.sh --no-smoke
set -euo pipefail

cd "$(dirname "$0")/.."

SITE="https://robloxbank.ru"
RUN_SMOKE=1
for arg in "$@"; do
  case "$arg" in
    --no-smoke) RUN_SMOKE=0 ;;
    *) echo "Неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

commit=$(git rev-parse HEAD)

# Что записано в ветке release: commit — последний выкаченный коммит, source — версия сайта в нём.
released() {
  git show origin/release:release.json 2>/dev/null | node -e '
    const release = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log(process.argv[1] === "commit" ? release.commit : release.services.web.source);' "$1" 2>/dev/null || true
}

# Более новый push отменяет проверку прежнего, поэтому подходит и потомок нашего коммита.
reached() {
  local last
  last=$(released commit)
  [[ -n "$last" ]] && git merge-base --is-ancestor "$commit" "$last" 2>/dev/null
}

echo "→ GitHub проверяет и собирает ${commit:0:7}"
for _ in $(seq 1 120); do
  git fetch -q origin main release 2>/dev/null || true
  reached && break
  sleep 10
done
if ! reached; then
  echo "❌ За 20 минут выкатка не началась. Красная проверка на GitHub — прод остался на прежней версии." >&2
  exit 1
fi

source=$(released source)
live() {
  curl -fsS -m 10 -o /dev/null -D - "$SITE/api/health" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "x-release:" { print $2 }' || true
}

echo "→ сервер ставит сайт версии $source"
for _ in $(seq 1 60); do
  [[ "$(live)" == "$source" ]] && break
  sleep 5
done
if [[ "$(live)" != "$source" ]]; then
  echo "❌ За 5 минут сайт не сменил версию. Webhook не дошёл или сервер занят: Coolify → RobloxBankWeb → Deploy." >&2
  exit 1
fi
echo "✅ Сайт на новой версии"

if [[ "$RUN_SMOKE" -eq 1 ]]; then
  node scripts/smoke-site.mjs
  node scripts/smoke-corridor.mjs
fi
