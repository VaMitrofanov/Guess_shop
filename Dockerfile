# Без строки `# syntax=docker/dockerfile:1.7` (27.11.2026): с RF-хоста загрузка этого образа
# с Docker Hub то и дело висла ровно 1030 с (сборки 1980, 1987, 2023 — +17 мин к деплою).
# Встроенный разборщик BuildKit сам умеет RUN --mount=type=cache и COPY --chown.

# ────────────────────────────────────────────────────────────────────────────
# Multi-stage Dockerfile for the Next.js 16 storefront (standalone build).
# Tuned for the production deploy host (Ubuntu 22.04, 2 vCPU / 4 GB RAM,
# Moscow — адрес в HANDOFF.md, не в публичном репо).
#
# Monorepo context (new layout — share with bots/vk/Dockerfile, bots/tg/Dockerfile):
#   Base Directory      = /              (repo root)
#   Dockerfile Location = /Dockerfile
#   • prisma/          — shared schema, lives at the repo root and is copied
#                        into the image with the same layout the app expects.
#   • bots/            — *not* shipped in this image. The build context still
#                        carries it, but the runner stage only copies the
#                        Next.js standalone output, so bot code never lands
#                        in the final site image.
#
# Key constraints driving every decision below:
#   • Total RAM is 4 GB. After OS (~500 MB), Docker daemon (~200 MB), Coolify
#     PHP-fpm (~300 MB) and the running app container (~250 MB), the budget
#     left for a build is ~2 GB peak. NODE_OPTIONS caps V8 heap to 1.5 GB
#     so OOM is impossible-not-just-unlikely.
#   • Only 2 vCPU → no aggressive parallel install. We let npm and webpack
#     keep their defaults; the wins come from less work, not more cores.
#
# Anti-OOM checklist:
#   ✓ NODE_OPTIONS=--max-old-space-size=1536 in builder
#   ✓ NEXT_TELEMETRY_DISABLED — telemetry alone allocates ~30 MB
#   ✓ ESLint/TS skipped at build time (run in CI/local instead)
#   ✓ no source maps in browser bundle
#   ✓ three.js removed from deps
# ────────────────────────────────────────────────────────────────────────────

ARG NODE_VERSION=22-bookworm-slim


# ────────────────────────────────────────────────────────────────────────────
# Stage 1 — deps: install full node_modules. Cache-friendly: only re-runs
# when package*.json or prisma schema changes.
# ────────────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS deps

# Prisma без сети (02.11.2026). `prisma generate` и postinstall `@prisma/engines`
# качают schema-engine с binaries.prisma.sh, хотя для генерации клиента он не
# нужен (Prisma 7 — wasm-компилятор запросов внутри пакета). С RF-хоста эта
# загрузка то проходит, то ВИСИТ без тайм-аута: 01.11 так встали сборки Guide
# (npm ci) и VK-бота (prisma generate) — отсюда вечное «Guide отстал».
# Путь к «движку» задан — значит, качать нечего. Только на этапах СБОРКИ:
# в рабочем контейнере миграции не запускаются (их гоняют с ноутбука), а
# фальшивый движок там превратил бы `prisma migrate` в тихий «успех».
ENV PRISMA_SCHEMA_ENGINE_BINARY=/bin/true \
    PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1
WORKDIR /app

# OpenSSL is a runtime dep of Prisma's library engine on Debian.
RUN apt-get update -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Cap npm memory too — postinstall runs `prisma generate` which itself
# spawns a node process.
ENV NODE_OPTIONS="--max-old-space-size=1024"

# Manifest first → max layer cache reuse.
COPY package.json package-lock.json ./

# Prisma schema lives at the repo root (shared with both bots). The site
# expects to find it at ./prisma/schema.prisma — no path change vs. the
# previous layout, just an explicit reminder that this folder is shared.
COPY prisma ./prisma

# BuildKit cache mount keeps ~/.npm warm across rebuilds.
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --include=dev --no-audit --no-fund --prefer-offline


# ────────────────────────────────────────────────────────────────────────────
# Stage 2 — builder: run `next build` under tight memory budget.
# ────────────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS builder

# Prisma без сети — см. комментарий в этапе deps.
ENV PRISMA_SCHEMA_ENGINE_BINARY=/bin/true \
    PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1
WORKDIR /app

RUN apt-get update -y \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=1536"

COPY --from=deps /app/node_modules ./node_modules

# `COPY . .` honours the universal .dockerignore at the repo root, which
# excludes /bots/<bot-source>, Python files, .git, .env, etc. The site's
# build sees only what `next build` needs. If you tighten this further,
# replace with explicit COPY src public next.config.ts tsconfig.json …
COPY . .

# Re-run `prisma generate` so the engine binary matches the node_modules
# tree we're bundling. Cheap — single-digit seconds.
RUN npx prisma generate

# Три значения попадают в код страниц и видны в браузере каждому. На GitHub их даёт
# scripts/release/plan.mjs, при запасной сборке на сервере — Coolify. Больше сборке ничего
# не нужно: с секретами и без них получаются одинаковые файлы (проверено 28.12.2026).
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_VK_APP_ID
ARG NEXT_PUBLIC_VK_AUTH_ENABLED

RUN npm run build


# ────────────────────────────────────────────────────────────────────────────
# Stage 3 — runner: minimal runtime image. Final image: ~250 MB.
# Contains only what's needed to serve traffic — no source, no dev deps,
# no build cache, no toolchain, no bot source.
# ────────────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS runner
WORKDIR /app

RUN apt-get update -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates wget \
    && rm -rf /var/lib/apt/lists/*

# T-Bank uses certificates signed by the Russian Trusted Root CA (MinDigital),
# which is not in the default Debian CA bundle.
COPY certs/russian-trusted-ca.pem /usr/local/share/ca-certificates/russian-trusted-ca.crt
RUN update-ca-certificates

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NODE_OPTIONS="--max-old-space-size=512" \
    NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/russian-trusted-ca.crt

# Non-root user — security hardening + Coolify volume permissions sanity.
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs nextjs

# 1) Standalone server bundle (server.js + minimum node_modules).
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./

# 2) Static chunks. Standalone does NOT include them by design — must be
#    copied explicitly, otherwise /_next/static/* 404s.
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# 3) public/ assets (images, robots.txt, mp3s, fonts).
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

# 4) Prisma generated client + engine. Next.js file-tracing usually picks
#    these up into standalone, but explicit copy is cheap insurance against
#    silent runtime failures ("PrismaClientInitializationError").
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma  ./node_modules/.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/@prisma  ./node_modules/@prisma

USER nextjs

EXPOSE 3000

# Healthcheck hits /api/health, NOT `/`. The root path is gated by the
# maintenance proxy (src/proxy.ts) — probing it would return 503 whenever
# MAINTENANCE_MODE=on, marking the container unhealthy and taking the whole
# Web service (incl. /twa and /api) out of rotation. /api/* is never gated.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
