# сайт: образ собран и проверен на GitHub, отпечаток 38673b3476f4e7380a27.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:6a64715d04000e2d2016fdf5708b8ba0836552aae539bf29f9aada7b92aa7441
ENV RELEASE_SOURCE=38673b3476f4e7380a27
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
