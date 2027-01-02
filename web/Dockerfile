# сайт: образ собран и проверен на GitHub, отпечаток 2866916accf9d561f624.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:accc739478f88517761112749f3113aea1a4bb007581c824792d8362203923d2
ENV RELEASE_SOURCE=2866916accf9d561f624
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
