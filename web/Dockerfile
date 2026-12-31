# сайт: образ собран и проверен на GitHub, отпечаток 218d187ddf4276bdfeb3.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:683afbfff5eb862d329e7e29872d5f4c0fd32c0dd198430ca62afe6a45768b1b
ENV RELEASE_SOURCE=218d187ddf4276bdfeb3
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
