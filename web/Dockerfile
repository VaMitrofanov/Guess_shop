# сайт: образ собран и проверен на GitHub, отпечаток 56a42940200f7578070c.
# Файл пишет scripts/release/images.mjs. Руками не править: следующая выкатка перезапишет.
FROM ghcr.io/vamitrofanov/guess_shop/web@sha256:9828790b94b1063310f56f59002475a9d3daf08c64fbf787fed8fa395aef4ee5
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1
