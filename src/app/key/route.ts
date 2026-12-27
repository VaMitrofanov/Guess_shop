import { redirect } from "next/navigation";
import { KEY_FORM_URL } from "../../../bots/shared/key-steps";

/**
 * `/key` — короткий адрес формы ключа Roblox (27.12.2026). Боты дают его там,
 * где ссылку приходится переносить в свой браузер: настоящий адрес с правами
 * занимает 116 знаков, а во ВКонтакте кнопки «скопировать» нет.
 */
export function GET(): never {
  redirect(KEY_FORM_URL);
}
