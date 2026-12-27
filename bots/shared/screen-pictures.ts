/* ─────────────────────────────────────────────────────────────────────────────
   Картинки экранов (`screen-look.ts`): файлы лежат в образе ботов
   (`assets/brand`, Dockerfile копирует `bots/shared` целиком), рисует их
   `scripts/render-brand-cards.mjs`.

   Не ссылкой на сайт: Telegram не всегда дожидается файла с сервера в РФ
   (замер 13.12.2026, `key-album.ts`). Первый раз бот загружает файл, дальше
   отправляет по file_id. ВК загружает файл в диалог (`vk-photo.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import { readFileSync } from "fs";
import path from "path";
import { SCREEN_PICTURE_FILES, type ScreenPicture } from "./screen-look";

export const SCREEN_PICTURE_DIR = path.resolve(__dirname, "assets/brand");

const bytes = new Map<ScreenPicture, Buffer>();
const tgFileIds = new Map<ScreenPicture, string>();

/** Байты картинки (читаются один раз на процесс). */
export function screenPictureBytes(name: ScreenPicture): Buffer {
  const known = bytes.get(name);
  if (known) return known;
  const read = readFileSync(path.join(SCREEN_PICTURE_DIR, SCREEN_PICTURE_FILES[name]));
  bytes.set(name, read);
  return read;
}

/** file_id картинки в Telegram после первой удачной отправки. */
export const tgPictureFileId = (name: ScreenPicture): string | undefined => tgFileIds.get(name);
export function rememberTgPicture(name: ScreenPicture, fileId: string | undefined): void {
  if (fileId) tgFileIds.set(name, fileId);
}
/** Telegram отказал — в следующий раз загрузим файл заново. */
export const forgetTgPicture = (name: ScreenPicture): void => { tgFileIds.delete(name); };
