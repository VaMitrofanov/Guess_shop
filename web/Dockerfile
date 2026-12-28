# сайт: образ собран и проверен на GitHub, отпечаток b858af174a195b3a811a.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:db033fc9a88f03c65ced6393582032184419d417a22abc58ae820acec15c4738
ENV RELEASE_SOURCE=b858af174a195b3a811a
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
