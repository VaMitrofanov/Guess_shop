/* ─────────────────────────────────────────────────────────────────────────────
   Альбом «как выпустить ключ» прямо в чате (13.12.2026, пост «Игру и геймпасс
   создаём за вас»: «подробная инструкция с картинками — внутри бота»). С 25.12.2026
   первой идёт ссылка на форму, альбом приходит по кнопке «📸 В приложении».

   Десять кадров телефона по порядку шагов `keyCreateSteps`: ☰ → Create → api →
   Create API Key → game-passes → блок universe (кадр с пометкой «ЭТА») → какие
   два права должны получиться и какое не подойдёт → Save → галочка → Copy. Это копии кадров инструкции на сайте
   (`public/guide`, тест сверяет байты), и лежат они в образе ботов
   (`assets/key-album`, Dockerfile копирует `bots/shared` целиком).

   Почему не ссылкой на сайт: на проверке 13.12 Telegram не дождался пятого
   кадра с сервера в РФ (WEBPAGE_CURL_FAILED) — и не пришёл бы весь альбом.
   Поэтому бот загружает файлы сам, а Telegram запоминает их: дальше альбом
   уходит по file_id мгновенно. ВК загружает те же файлы в диалог.
   ───────────────────────────────────────────────────────────────────────── */

import { readFileSync } from "fs";
import path from "path";

export const KEY_ALBUM_FRAMES = [
  "wb-key-m-app-home",
  "wb-key-m-app-menu",
  "wb-key-m-app-search",
  "wb-key-m-createkey",
  "wb-key-m-system",
  "wb-key-m-app-universe-right",
  "wb-key-rights",
  "wb-key-m-app-save",
  "wb-key-m-warning",
  "wb-key-m-copy",
] as const;

export const KEY_ALBUM_DIR = path.resolve(__dirname, "assets/key-album");

let buffers: Buffer[] | null = null;

/** Байты кадров по порядку (читаются один раз на процесс). */
export function keyAlbumBuffers(): Buffer[] {
  buffers ??= KEY_ALBUM_FRAMES.map((name) => readFileSync(path.join(KEY_ALBUM_DIR, `${name}.jpg`)));
  return buffers;
}

let tgFileIds: string[] | null = null;

/** file_id кадров в Telegram после первой удачной отправки — или null. */
export const tgKeyAlbumFileIds = (): string[] | null => tgFileIds;

/** Запомнить file_id (только полный альбом — иначе снова загрузим файлы). */
export function rememberTgKeyAlbum(ids: string[]): void {
  tgFileIds = ids.length === KEY_ALBUM_FRAMES.length && ids.every(Boolean) ? ids : null;
}

/** Забыть file_id (Telegram отказал — в следующий раз загрузим файлы заново). */
export function forgetTgKeyAlbum(): void {
  tgFileIds = null;
}
