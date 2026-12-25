/**
 * У аккаунта нет игры, а геймпасс живёт внутри игры.
 *
 * Ключ с правом `universe:write` создаёт игру сам, поэтому сюда попадает только
 * ключ без этого права: просим добавить его тому же ключу (`scopeHelp` в
 * `key-steps.ts`). Плейс в Studio клиенту больше не предлагаем (владелец
 * 25.12.2026): шаги с кадрами ниже остались для ссылок `?stage=place`, которые
 * боты и админы разослали раньше.
 *
 * Модуль без зависимостей — его читают и клиентские компоненты сайта.
 * Карточка админам и событие заказа — в `no-place-notice.ts`.
 */

const SITE = "https://robloxbank.ru";

/** Официальная страница загрузки Studio — публичная, без входа. */
export const STUDIO_DOWNLOAD_URL = "https://create.roblox.com/download";

/**
 * Вердикты «игры нет / не видно»: шаги «добавьте право», карточка админам и
 * событие заказа. `scope_wrong_universe` — игры нет, а в ключе похожее право.
 */
const PLACE_HELP_VERDICTS = ["no_universe", "games_hidden", "scope_wrong_universe"] as const;

export function showsPlaceHelp(verdictCode?: string | null): boolean {
  return Boolean(verdictCode) && (PLACE_HELP_VERDICTS as readonly string[]).includes(verdictCode as string);
}

/** Вердикты «нет права на геймпассы»: те же шаги, но без карточки «нет плейса». */
export function showsScopeFix(verdictCode?: string | null): boolean {
  return verdictCode === "bad_scope" || verdictCode === "bad_scope_write";
}

/** Событие заказа: бот/сайт показали инструкцию по плейсу. */
export const PLACE_HELP_EVENT = "BOT_NO_PLACE_HELP";

interface PlaceStep {
  /** Кадр — абсолютный адрес: его берут и боты, и сайт. */
  image: string;
  /** Подпись к кадру — без HTML (VK, alt сайта). */
  caption: string;
}

/**
 * Кадры: 0 — как выглядит плейс (проверка «есть ли он»), 1–2 — Studio.
 * Пометки нарисованы на самих картинках, поэтому годятся и ботам.
 */
export const PLACE_STEPS: readonly PlaceStep[] = [
  {
    image: `${SITE}/guide/place-hub.jpg`,
    caption: "Так выглядит плейс: Creator Hub → Creations. Если такая карточка у вас есть — пришлите ссылку на неё. Если пусто — шаги ниже.",
  },
  {
    image: `${SITE}/guide/place-studio-new.jpg`,
    caption: "Шаг 1. Скачайте Roblox Studio, войдите в свой аккаунт и нажмите New Experience.",
  },
  {
    image: `${SITE}/guide/place-studio-publish.jpg`,
    caption: "Шаг 2. Сверху File → Publish to Roblox. Название любое — нажмите Create. Готово, плейс есть.",
  },
] as const;
