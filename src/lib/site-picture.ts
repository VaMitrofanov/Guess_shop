import { readFile } from "node:fs/promises";
import path from "node:path";
import { SCREEN_PICTURE_FILES, type ScreenPicture } from "../../bots/shared/screen-look";

/** Картинка экрана у сайта лежит в `public/brand`. Нет файла — сообщение уйдёт текстом. */
export const sitePicture = (name: ScreenPicture): Promise<Buffer | null> =>
  readFile(path.join(process.cwd(), "public", "brand", SCREEN_PICTURE_FILES[name])).catch(() => null);
