# сайт: образ собран и проверен на GitHub, отпечаток bc772b5b5105e7640208.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:ef3e44a57201db1a8ddbd2f9c1557ef2522531898116e38911a2fca76e15eee2
ENV RELEASE_SOURCE=bc772b5b5105e7640208
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
