# сайт: образ собран и проверен на GitHub, отпечаток 2cb55c4fd54d27aa10d4.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:481dd2f46189a0a8dd6953913764ec34dc36f85127450d1e0739c12e5a074d8f
ENV RELEASE_SOURCE=2cb55c4fd54d27aa10d4
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
