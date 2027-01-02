# сайт: образ собран и проверен на GitHub, отпечаток 7b3cec8447d11ebdec60.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:56362b26027ae3f0943a363c45e309376631b30c6ec15c44386af180425c9e2c
ENV RELEASE_SOURCE=7b3cec8447d11ebdec60
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
