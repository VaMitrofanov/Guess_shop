# сайт: образ собран и проверен на GitHub, отпечаток 9eb7772d499178a57b4e.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:3a11b7af5357dc6b3198cb825a4753248edabe4e42cfbccb2ad33002a9c7c141
ENV RELEASE_SOURCE=9eb7772d499178a57b4e
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
