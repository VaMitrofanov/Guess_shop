/**
 * «Нет игры» в ветке ключа → право universe:write ключу, Studio — запасной путь.
 *
 * С 11.12.2026 ключ с правом `universe:write` создаёт игру сам
 * (`createUniverseByKeyDirect` в `roblox.ts`), поэтому этот экран видит только
 * ключ без этого права. Первым делом просим добавить его ТОМУ ЖЕ ключу: минута,
 * можно с телефона, ключ сохранён у нас и сработает сам на следующем повторе
 * (`parked-key.ts`). Studio — для тех, кто хочет сам.
 *
 * Ниже — история (20.10.2026): инструкция «создай плейс».
 *
 * Владелец: ответ «у аккаунта нет игры» в шаге ключа бывает часто, и почти
 * всегда это новый аккаунт. У нового аккаунта нет ни одного плейса: Roblox не
 * создаёт его сам, а без плейса геймпасс не сделать ни ключом, ни руками.
 * До 11.12.2026 плейс создавался только в Roblox Studio (ручка создания опыта
 * не принимала ключи, см. `docs/roblox-gamepass-autocreate.md`).
 *
 * Вопроса «аккаунт новый?» нет — по решению владельца это просто пояснение
 * («скорее всего аккаунт новый, это нормально»), за которым сразу идут шаги.
 * Админам при этом уходит карточка: видно, что у покупателя нет плейса.
 *
 * Модуль без зависимостей — его читают и клиентские компоненты сайта.
 * Карточка админам и событие заказа — в `no-place-notice.ts`.
 */

const SITE = "https://robloxbank.ru";

/** Официальная страница загрузки Studio — публичная, без входа. */
export const STUDIO_DOWNLOAD_URL = "https://create.roblox.com/download";

/** Вердикты ключа, после которых показываем инструкцию по плейсу. */
const PLACE_HELP_VERDICTS = ["no_universe", "games_hidden"] as const;

export function showsPlaceHelp(verdictCode?: string | null): boolean {
  return Boolean(verdictCode) && (PLACE_HELP_VERDICTS as readonly string[]).includes(verdictCode as string);
}

/** Событие заказа: бот/сайт показали инструкцию по плейсу. */
export const PLACE_HELP_EVENT = "BOT_NO_PLACE_HELP";

/**
 * Пояснение — формулировка владельца. У `games_hidden` игра может быть,
 * просто скрыта, поэтому там просим право на инвентарь (`scopeHelp`).
 */
export function placeHelpInfo(verdictCode?: string | null): string {
  return scopeHelp(verdictCode, "вы").lead;
}

/** Какое право добавить тому же ключу. */
export type AddedScope = "universe" | "inventory";

const SCOPE_PICK: Record<AddedScope, { typed: string; system: string; scope: string }> = {
  universe: { typed: "universe", system: "universe", scope: "universe:write" },
  inventory: { typed: "inventory", system: "user.inventory-item", scope: "user.inventory-item:read" },
};

/**
 * Три шага «добавить право ключу» — без HTML, для ботов и сайта.
 *
 * Сверено 11.12.2026 со справкой Roblox (create.roblox.com/docs/cloud/auth/api-keys):
 * система выбирается в меню **Select API System**, «Repeat this step if you
 * need to add multiple APIs» — отдельной кнопки «Add API System» справка не
 * знает, её не называем. Кнопку сохранения правки справка не называет —
 * пишем «кнопка сохранения внизу (Save)». Ключи лежат на странице
 * API Extensions (кадр владельца `wb-key-m-app-keys.jpg`, 11.12.2026: список API Keys
 * под кнопкой Create API Key, не вкладка). ☰ — слева вверху (кадр `wb-key-m-app-home.jpg`).
 */
export function addScopeSteps(kind: AddedScope, form: "вы" | "ты" = "вы"): string[] {
  const p = SCOPE_PICK[kind];
  const vy = form === "вы";
  return [
    `В приложении Roblox: ☰ слева вверху → Create → лупа → «api» → API Extensions → в списке API Keys ${vy ? "нажмите" : "нажми"} на свой ключ.`,
    `В поле Select API System ${vy ? "напишите" : "напиши"} ${p.typed} и ${vy ? "выберите" : "выбери"} ${p.system}.`,
    `В его пустой рамке ▾ ${vy ? "отметьте" : "отметь"} ${p.scope} и внизу ${vy ? "нажмите" : "нажми"} кнопку сохранения (Save).`,
  ];
}

/** Шаги «добавить ключу право universe:write» — для ботов и сайта, без HTML. */
export const UNIVERSE_SCOPE_STEPS: readonly string[] = addScopeSteps("universe");

/**
 * Что сказать, когда годный ключ упёрся в «игр нет» / «игры не видно».
 *
 * Одно право тому же ключу — и всё делаем сами. `universe:write` создаёт
 * новую игру и при «нет», и при «скрыто» (`resolveOrCreateUniverseDirect`),
 * но по решению владельца (11.12.2026) его просим только у тех, у кого игры
 * нет; при «скрыто» — право на инвентарь, а `universe:write` — запасным.
 */
export function scopeHelp(
  verdictCode: string | null | undefined,
  form: "вы" | "ты",
): { lead: string; steps: string[]; alt: string | null } {
  const vy = form === "вы";
  if (verdictCode === "games_hidden") {
    return {
      lead: vy
        ? "Добавьте ключу одно право — user.inventory-item:read, и мы найдём вашу игру сами. Минута, прямо с телефона в приложении Roblox:"
        : "Добавь ключу одно право — user.inventory-item:read, и мы найдём твою игру сами. Минута, прямо с телефона в приложении Roblox:",
      steps: addScopeSteps("inventory", form),
      alt: vy
        ? "Своей игры нет вовсе? Во 2-м шаге выберите universe и отметьте universe:write — тогда создадим игру сами."
        : "Своей игры нет вовсе? Во 2-м шаге выбери universe и отметь universe:write — тогда создадим игру сами.",
    };
  }
  return {
    lead: vy
      ? "Скорее всего у вас новый аккаунт, и на нём ещё нет игры — это нормально. Создадим её сами: добавьте ключу одно право — universe:write. Минута, прямо с телефона в приложении Roblox:"
      : "Скорее всего у тебя новый аккаунт, и на нём ещё нет игры — это нормально. Создадим её сами: добавь ключу одно право — universe:write. Минута, прямо с телефона в приложении Roblox:",
    steps: addScopeSteps("universe", form),
    alt: null,
  };
}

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

/** Личная инструкция, открытая сразу на разделе плейса. */
export function placeGuideUrl(wbCode?: string | null, nick?: string | null): string {
  const code = (wbCode ?? "").trim();
  const corridor = /^[A-Za-z0-9]{7}$/.test(code) && !code.startsWith("DIR-") && !code.startsWith("AV-");
  let url = corridor
    ? `${SITE}/guide?source=wb&skip=1&code=${encodeURIComponent(code)}`
    : `${SITE}/guide?source=direct`;
  if (corridor && nick) url += `&username=${encodeURIComponent(nick)}`;
  return `${url}&stage=place`;
}

