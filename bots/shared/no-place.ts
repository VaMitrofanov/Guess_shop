/**
 * «Нет игры» в ветке ключа → право universe:write ключу, Studio — запасной путь.
 *
 * С 11.12.2026 ключ с правом `universe:write` создаёт игру сам
 * (`createUniverseByKeyDirect` в `roblox.ts`), поэтому этот экран видит только
 * ключ без этого права. Первым делом просим добавить его ТОМУ ЖЕ ключу: минута,
 * можно с телефона. Добавил — кнопка «✅ Право добавил» повторяет сохранённый
 * ключ; сделал новый — присылает его (12.12.2026). Studio — для тех, кто хочет сам.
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

import { GAMEPASS_READ, GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";

const SITE = "https://robloxbank.ru";

/** Официальная страница загрузки Studio — публичная, без входа. */
export const STUDIO_DOWNLOAD_URL = "https://create.roblox.com/download";

/**
 * Вердикты «игры нет / не видно»: инструкция «добавьте universe → write»,
 * карточка админам и событие заказа. 12.12.2026: сюда же
 * `scope_wrong_universe` — игры нет, а в ключе похожая строка вместо universe.
 */
const PLACE_HELP_VERDICTS = ["no_universe", "games_hidden", "scope_wrong_universe"] as const;

export function showsPlaceHelp(verdictCode?: string | null): boolean {
  return Boolean(verdictCode) && (PLACE_HELP_VERDICTS as readonly string[]).includes(verdictCode as string);
}

/**
 * Вердикты «нет права на геймпассы» (12.12.2026): те же три шага «добавить
 * право тому же ключу» и кнопка «✅ Право добавил», но без карточки «нет плейса».
 */
export function showsScopeFix(verdictCode?: string | null): boolean {
  return verdictCode === "bad_scope" || verdictCode === "bad_scope_write";
}

/** Событие заказа: бот/сайт показали инструкцию по плейсу. */
export const PLACE_HELP_EVENT = "BOT_NO_PLACE_HELP";

/** Пояснение к вердикту — первая фраза `scopeHelp`. */
export function placeHelpInfo(verdictCode?: string | null): string {
  return scopeHelp(verdictCode, "вы").lead;
}

/**
 * Какое право добавить тому же ключу. С 12.12.2026 (владелец) ключу нужны
 * ровно две строки — `game-passes → write` и `universe → write`; право на
 * инвентарь (`user.inventory-item`) больше не просим нигде.
 */
export type AddedScope = "universe" | "gamepass";

const SCOPE_PICK: Record<AddedScope, { typed: string; system: string; scope: string }> = {
  universe: {
    typed: "universe",
    system: "строку ровно universe (не legacy-universes и не universe.commerce-product)",
    scope: UNIVERSE_WRITE,
  },
  gamepass: {
    typed: "pass",
    system: "game-passes (не legacy-game-passes)",
    scope: GAMEPASS_WRITE,
  },
};

/**
 * Три шага «добавить право ключу» — без HTML, для ботов и сайта.
 *
 * Сверено 11.12.2026 со справкой Roblox (create.roblox.com/docs/cloud/auth/api-keys):
 * система выбирается в меню **Select API System**, «Repeat this step if you
 * need to add multiple APIs» — отдельной кнопки «Add API System» справка не
 * знает, её не называем. Как называется кнопка сохранения при правке ключа,
 * справка не говорит и кадра нет — поэтому без названия: «кнопкой внизу».
 * Ключи лежат на странице API Extensions (кадр владельца `wb-key-m-app-keys.jpg`,
 * 11.12.2026: список API Keys под кнопкой Create API Key, не вкладка).
 * ☰ — слева вверху (кадр `wb-key-m-app-home.jpg`).
 */
export function addScopeSteps(kind: AddedScope, form: "вы" | "ты" = "вы"): string[] {
  const p = SCOPE_PICK[kind];
  const vy = form === "вы";
  return [
    `В приложении Roblox: ☰ слева вверху → Create → лупа → «api» → API Extensions → в списке API Keys ${vy ? "нажмите" : "нажми"} на свой ключ.`,
    `В поле Select API System ${vy ? "напишите" : "напиши"} ${p.typed} и ${vy ? "выберите" : "выбери"} ${p.system}.`,
    `В его пустой рамке ▾ ${vy ? "отметьте" : "отметь"} ${p.scope} и ${vy ? "сохраните" : "сохрани"} ключ кнопкой внизу.`,
  ];
}

/** Шаги «добавить ключу право universe:write» — для ботов и сайта, без HTML. */
export const UNIVERSE_SCOPE_STEPS: readonly string[] = addScopeSteps("universe");

/**
 * Что сказать, когда ключ упёрся в права или в «игры нет / не видно».
 *
 * С 12.12.2026 причина известна точно (introspect): у ключа нет
 * `universe:write` (тогда игру создать нельзя), выбрана похожая строка
 * (`universe.commerce-product`, `legacy-universes`) или нет `game-pass:write`.
 * Всегда — одно действие: добавить ТОМУ ЖЕ ключу одну строку.
 */
export function scopeHelp(
  verdictCode: string | null | undefined,
  form: "вы" | "ты",
): { lead: string; steps: string[]; alt: string | null } {
  const vy = form === "вы";
  const phone = "Минута, прямо с телефона в приложении Roblox:";
  if (verdictCode === "bad_scope" || verdictCode === "bad_scope_write") {
    return {
      lead: verdictCode === "bad_scope_write"
        ? `В ключе отмечено только ${GAMEPASS_READ}, а пасс создаёт ${GAMEPASS_WRITE}. ${vy ? "Добавьте" : "Добавь"} её тому же ключу. ${phone}`
        : `В ключе нет права на геймпассы — нужна строка game-passes → write (часто вместо неё выбирают соседний legacy-game-passes). ${vy ? "Добавьте" : "Добавь"} её тому же ключу. ${phone}`,
      // Только read: блок game-passes в ключе уже есть — выбирать систему
      // второй раз не нужно, достаточно отметить write в его рамке.
      steps: verdictCode === "bad_scope_write"
        ? [
          addScopeSteps("gamepass", form)[0],
          `${vy ? "Найдите" : "Найди"} блок game-passes — он у ключа уже есть.`,
          `В его рамке ▾ ${vy ? "отметьте" : "отметь"} ${GAMEPASS_WRITE} (read можно оставить) и ${vy ? "сохраните" : "сохрани"} ключ кнопкой внизу.`,
        ]
        : addScopeSteps("gamepass", form),
      alt: null,
    };
  }
  if (verdictCode === "scope_wrong_universe") {
    return {
      lead: `В ключе выбрана похожая строка — universe.commerce-product или legacy-universes, а игру создаёт ровно universe → write. ${vy ? "Добавьте" : "Добавь"} её тому же ключу. ${phone}`,
      steps: addScopeSteps("universe", form),
      alt: null,
    };
  }
  if (verdictCode === "games_hidden") {
    return {
      lead: vy
        ? `Игр этого аккаунта не видно — они скрыты, или Roblox их не показывает. Не страшно: создадим игру сами, если у ключа есть право universe → write. Добавьте его тому же ключу. ${phone}`
        : `Игр этого аккаунта не видно — они скрыты, или Roblox их не показывает. Не страшно: создадим игру сами, если у ключа есть право universe → write. Добавь его тому же ключу. ${phone}`,
      steps: addScopeSteps("universe", form),
      alt: null,
    };
  }
  return {
    lead: vy
      ? `Скорее всего у вас новый аккаунт, и на нём ещё нет игры — это нормально. Создадим её сами: ключу нужно право universe → write. Добавьте его тому же ключу. ${phone}`
      : `Скорее всего у тебя новый аккаунт, и на нём ещё нет игры — это нормально. Создадим её сами: ключу нужно право universe → write. Добавь его тому же ключу. ${phone}`,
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

