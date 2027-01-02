/* ─────────────────────────────────────────────────────────────────────────────
   Шаги в самом Roblox — одни слова на все экраны: ответы ботов, прямой заказ,
   «📨 Инструкция» из админки. Поменялось меню Roblox — правим здесь.

   Модуль без зависимостей: его читает и сайт.
   ───────────────────────────────────────────────────────────────────────── */

/** Свои игры — отсюда в Roblox начинаются и номер геймпасса, и его цена. */
const CREATIONS_URL = "https://create.roblox.com/dashboard/creations";

/** Где взять номер геймпасса. */
export const PASS_ID_STEPS = [
  `Откройте <a href="${CREATIONS_URL}">свои игры в Roblox</a> и нажмите на нужную`,
  "Слева выберите <b>Monetization</b> → <b>Passes</b>",
  "Скопируйте <b>Pass ID</b> из таблицы и пришлите сюда",
] as const;

const OPEN_SALES = "Откройте геймпасс в Roblox → <b>Sales</b>";
const SEND_AGAIN = "Пришлите ссылку сюда ещё раз";

/** Поставить нужную цену; `managed` — сначала выключить то, что меняет её само. */
export const priceSteps = (price: number, managed = false): string[] => [
  OPEN_SALES,
  managed
    ? `Выключите <b>Managed pricing</b>, впишите <b>${price}</b> и нажмите <b>Save Changes</b>`
    : `Впишите <b>${price}</b> и нажмите <b>Save Changes</b>`,
  SEND_AGAIN,
];

/** Выставить на продажу. `price` — цена словами («<b>1429 R$</b>»), если она известна. */
export const saleSteps = (price?: string): string[] => [
  OPEN_SALES,
  `Включите <b>Item for sale</b>${price ? `, впишите цену ${price}` : ""} и нажмите <b>Save Changes</b>`,
  SEND_AGAIN,
];

/** Roblox не подтвердил продажу: проверить то же самое, ничего не меняя. */
export const saleCheckSteps = (price: string): string[] => [
  OPEN_SALES,
  `Проверьте: включено <b>Item for sale</b>, цена ${price}`,
  `${SEND_AGAIN}. Всё так и было — попробуйте через пару минут`,
];
