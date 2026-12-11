/**
 * Какие права просить у ключа — по проверке ника (11.12.2026, ревью пути клиента).
 *
 * Раньше всем показывали две системы (game-passes + user.inventory-item). Но
 * второе право нужно не всем: из 195 заказов с записанной проверкой ника у 99
 * игры видны по нику — им хватает game-passes. Лишний блок = лишние нажатия на
 * телефоне. Наоборот, у кого игры нет вовсе, нужен `universe:write`: с ним
 * игру создаём сами (проверено ключом владельца 11.12.2026: опыт, пасс,
 * RBXRUBY видит пасс в закрытой игре).
 *
 *   ok     → только game-passes;
 *   hidden → + user.inventory-item:read (найти скрытую игру);
 *   none   → + universe:write (создать игру за клиента);
 *   error / неизвестно → + user.inventory-item:read (как раньше, безопасно).
 */
import type { GamesVisibility } from "./roblox-owned-games";

export type KeyExtraScope = "none" | "inventory" | "universe";

export function keyExtraScope(visibility?: GamesVisibility | null): KeyExtraScope {
  if (visibility === "ok") return "none";
  if (visibility === "none") return "universe";
  return "inventory";
}

/**
 * Одна строка «почему ключ» под результатом проверки ника — по тому, что
 * показала проверка (11.12.2026, сверка инструкции): у кого игры нет, ключ не
 * «найдёт игру», а создаст её; у кого скрыта — найдёт скрытую.
 */
export function keyPitch(visibility: GamesVisibility | null | undefined, form: "вы" | "ты"): string {
  const vy = form === "вы";
  const extra = keyExtraScope(visibility);
  const send = vy ? "Пришлёте" : "Пришлёшь";
  // Владелец 11.12.2026: «обязательно — ключ можно создать с телефона, прямо из приложения».
  const phone = "Ключ делается прямо с телефона, в приложении Roblox";
  if (extra === "universe") {
    return `${send} один ключ из Roblox — создадим ${vy ? "вам" : "тебе"} игру и пасс нужной цены сами. ${phone}: компьютер и Studio не нужны. Пароль не нужен · минута.`;
  }
  if (visibility === "hidden") {
    return `${send} один ключ из Roblox — найдём ${vy ? "вашу" : "твою"} скрытую игру, создадим пасс нужной цены и поставим в продажу. ${phone}. Пароль не нужен · минута.`;
  }
  return `${send} один ключ из Roblox — найдём ${vy ? "вашу" : "твою"} игру, создадим пасс нужной цены и поставим в продажу. ${phone}. Пароль не нужен · минута.`;
}
