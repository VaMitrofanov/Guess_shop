/* ─────────────────────────────────────────────────────────────────────────────
   Квест «ник → что нашли → как сделаем → заказ» — общий текст для TG и VK.

   Зачем отдельный модуль. Тот же квест уже живёт на сайте
   (`src/app/guide/GamepassCheck.tsx`): проверка ника, разбор плана, экран
   выбора способа, ветка ключа. В ботах он был другим — пять текстовых веток,
   один пасс на заказ и ни слова про ключ, — и покупатель, начав в боте и
   продолжив на сайте, видел РАЗНЫЕ требования к одному и тому же заказу.

   Здесь только СЛОВА и КНОПКИ, без ввода-вывода: что показать, решает разбор
   плана (`gamepass-plan.ts`), а как показать — бот. TG рисует HTML и inline-
   клавиатуру, VK — тот же текст без тегов и свои payload-кнопки, поэтому
   разметка ограничена `<b>` и `<code>` (`plainText` снимает их для VK).

   Лимиты VK (10 кнопок, 6 рядов, 5 в ряду) — потолок для КАЖДОГО экрана
   отсюда: ряды строятся так, чтобы влезал самый тесный из двух ботов.
   ───────────────────────────────────────────────────────────────────────── */

import {
  coveredRobux,
  createTargetsFor,
  targetsToCreate,
  type CheckPlan,
  type CreateTarget,
  type OwnedPass,
} from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";
import { placeGuideUrl, scopeHelp } from "./no-place";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "./key-scopes";
import { keyScopeFacts } from "./key-introspect";
import { GAME_LINK_HOWTO } from "./gamepass-create-messages";

/**
 * Идентификаторы действий. Часть из них — уже живущие в ботах callback'и
 * (`find_gp`, `send_gp_link`): второй кнопки с тем же смыслом не заводим.
 */
export const QUEST = {
  /** Подтвердить собранный план и оформить заказ. */
  confirm: "quest_ok",
  /** Экран выбора способа (три двери). */
  fork: "quest_fork",
  /** Ветка «сделаем за тебя по ключу». */
  key: "quest_key",
  /** Создать сейчас сохранённым ключом — без повторного ввода. */
  keyStored: "quest_key_saved",
  /** Вернуться к полю ключа после отказа. */
  keyRetry: "quest_key_retry",
  /** Ключ с другого аккаунта: робуксы — на владельца ключа (11.12.2026). */
  keyOwner: "quest_key_owner",
  /** Ввести другой ник (существующий callback ботов). */
  nick: "find_gp",
  /** Перепроверить тот же ник (существующий callback ботов). */
  recheck: "find_gp_retry",
  /** Прислать Pass ID / ссылку (существующий callback ботов). */
  passid: "send_gp_link",
} as const;

type QuestActionId = typeof QUEST[keyof typeof QUEST];

export interface QuestButton {
  /** `url` рисуется ссылкой, остальное — кнопкой действия. */
  id: QuestActionId | "url";
  label: string;
  url?: string;
  /** Подсказка цвета для VK; TG цвета кнопок не знает. */
  tone?: "primary" | "positive" | "secondary";
}

export interface QuestScreen {
  /** Текст с минимальной HTML-разметкой (`<b>`, `<code>`). */
  text: string;
  /** Ряды кнопок: внешний массив — ряды, внутренний — кнопки в ряду. */
  rows: QuestButton[][];
  /** Кадры инструкции (только ветка ключа); VK их не шлёт. */
  photos?: string[];
  /**
   * Картинка над текстом (аватар аккаунта, кадр «не та строка»). TG рисует её
   * превью ссылки над текстом — так сообщение остаётся редактируемым на месте;
   * VK — без неё, тем же текстом.
   */
  previewUrl?: string;
}

/**
 * Что ещё знаем об аккаунте кроме пассов (13.12.2026, карточка «Проверили
 * аккаунт»): год создания и аватар. Всё необязательно — чего нет, не пишем.
 */
export interface AccountFacts {
  /** ISO-дата создания аккаунта. */
  created?: string | null;
  avatarUrl?: string | null;
  /** Сколько игр видно по нику (`games.count`). */
  gamesCount?: number | null;
}

const nf = (n: number): string => n.toLocaleString("ru-RU");

/** VK не понимает HTML — тот же текст без тегов. */
export function plainText(html: string): string {
  return html
    .replace(/<\/?(b|code|i|u)>/g, "")
    .replace(/<a href="([^"]+)">([^<]*)<\/a>/g, "$2 $1")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * Персональная ссылка на инструкцию: код открывает нужный заказ, ник — проверку.
 *
 * `stage: "key"` открывает сразу ветку ключа — тем же словом, что и внутреннее
 * состояние страницы. Раньше на её месте стоял якорь `#key`, но якоря с таким
 * именем на странице нет и никогда не было: кнопка «те же шаги с картинками»
 * роняла человека в начало проверки ника, ровно в тот экран, из которого он
 * только что ушёл.
 */
export function guideUrlFor(wbCode: string, nick?: string, stage?: "key"): string {
  /* Прямой заказ приходит сюда без кода WB: у него кода нет вовсе. Ссылка с
     пустым `code=` вела бы в коридор WB, который просит несуществующий код. */
  const base = wbCode
    ? `https://robloxbank.ru/guide?source=wb&skip=1&code=${encodeURIComponent(wbCode)}`
    : "https://robloxbank.ru/guide?source=direct";
  const withNick = nick ? `${base}&username=${encodeURIComponent(nick)}` : base;
  return stage ? `${withNick}&stage=${stage}` : withNick;
}

/** Готов ли план к оформлению: создавать больше нечего. */
export function planIsReady(plan: CheckPlan): boolean {
  return plan.kind === "ready" || plan.kind === "assembled";
}

/* ── 1. Проверили аккаунт ──────────────────────────────────────────────── */

const yearOf = (iso?: string | null): number | null => {
  if (!iso) return null;
  const y = new Date(iso).getUTCFullYear();
  return Number.isFinite(y) && y > 2000 ? y : null;
};

/** «1 429 R$», «100 и 25 R$», «300, 100 и 25 R$», «… R$ и ещё 3». */
function priceList(owned: OwnedPass[]): string {
  const prices = [...new Set(owned.map((p) => p.price))].sort((a, b) => b - a);
  const shown = prices.slice(0, 3).map(nf);
  const rest = prices.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} R$ и ещё ${rest}`;
  if (shown.length === 1) return `${shown[0]} R$`;
  return `${shown.slice(0, -1).join(", ")} и ${shown[shown.length - 1]} R$`;
}

/**
 * Строки проверки аккаунта (13.12.2026, ревью пути клиента, стр. 2): что мы
 * сами посмотрели — аккаунт, игра, пассы. Родителю видно, что проверка уже
 * сделана и что от него нужно; менеджеру — то же в «У клиента сейчас».
 */
export function accountCheckLines(opts: {
  plan: CheckPlan;
  owned: OwnedPass[];
  gamesVisibility?: GamesVisibility | null;
  account?: AccountFacts | null;
}): string[] {
  const { plan, owned, gamesVisibility, account } = opts;
  const year = yearOf(account?.created);
  const lines = [`✓ Аккаунт найден${year ? `, создан в ${year}` : ""}`];
  const games = account?.gamesCount ?? null;
  if (gamesVisibility === "ok") lines.push(games && games > 1 ? `✓ Игр на аккаунте: ${games}` : "✓ Игра на аккаунте есть");
  else if (gamesVisibility === "hidden") lines.push("🙈 Игры скрыты настройками Roblox — это не помеха");
  else if (gamesVisibility === "none") lines.push("➖ Игры пока нет — для нового аккаунта это нормально, создадим сами");
  const forSale = owned.filter((p) => p.isForSale !== false && p.price > 0);
  if (forSale.length > 0) {
    const fits = planIsReady(plan);
    const tail = fits ? (forSale.length > 1 ? " — подходят" : " — подходит")
      : plan.kind === "build" ? " — на весь заказ не хватит"
      : " — по цене не подходят";
    lines.push(`${fits || plan.kind === "build" ? "✓" : "➖"} Геймпассы в продаже: ${forSale.length} (${priceList(forSale)})${tail}`);
  } else if (gamesVisibility !== "hidden" && gamesVisibility !== "none") {
    lines.push("➖ Геймпассов в продаже нет");
  }
  return lines;
}

/** Что создаём по ключу — одной строкой. */
function needLine(targets: CreateTarget[]): string {
  if (targets.length === 1) {
    return `👉 <b>Нужен геймпасс за ${nf(targets[0].price)} R$</b> — с него придёт ${nf(targets[0].amount)} R$`;
  }
  const sum = targets.reduce((acc, t) => acc + t.amount, 0);
  return `👉 <b>Нужны два геймпасса: ${targets.map((t) => nf(t.price)).join(" и ")} R$</b> — с них придёт ${nf(sum)} R$`;
}

/**
 * Пять коротких шагов выпуска ключа — прямо в карточке проверки (13.12.2026:
 * одна дверь = ключ, без лишнего нажатия «сделайте за меня»). Подробно, с
 * кадрами — кнопка «📸 Шаги с картинками» (`questKeyScreen` и сайт).
 */
export function keyStepsShort(platform: "mobile" | "pc" = "mobile"): string[] {
  return [
    `1. ${platform === "pc" ? "На roblox.com откройте <b>Create</b>" : "В приложении Roblox: <b>☰</b> слева вверху → в самом низу <b>Create</b>"}`,
    "2. <b>Лупа</b> → <code>api</code> → <b>API Extensions</b> → <b>Create API Key</b>, имя любое",
    `3. <b>Select API System</b> → <code>pass</code> → <b>game-passes</b> (не legacy) → в рамке ▾ под ним отметьте <code>${GAMEPASS_WRITE}</code>`,
    `4. Ещё раз <b>Select API System</b> → <code>universe</code> → строка ровно <b>universe</b> → в рамке ▾ отметьте <code>${UNIVERSE_WRITE}</code>`,
    "5. <b>Save &amp; Generate Key</b> → галочка <b>I understand</b> → <b>Copy Key</b> → пришлите ключ сюда",
  ];
}

/** Шаги ключа с картинками на сайте (пост 13.12.2026). Сайт сначала спросит ник. */
export const KEY_GUIDE_URL = "https://robloxbank.ru/guide?source=direct&stage=key";

/**
 * Альбом «как выпустить ключ» прямо в чате (13.12.2026, пост: «подробная
 * инструкция с картинками — внутри бота»). Десять кадров телефона по порядку
 * шагов `keyStepsShort`: ☰ → Create → api → Create API Key → game-passes →
 * write → строка universe (кадр с пометкой «ЭТА») → Save → галочка → Copy.
 * Те же файлы, что в инструкции на сайте (`KeyCreate.tsx`). Альбом Telegram — до 10.
 */
export const KEY_ALBUM: readonly string[] = [
  "wb-key-m-app-home",
  "wb-key-m-app-menu",
  "wb-key-m-app-search",
  "wb-key-m-createkey",
  "wb-key-m-system",
  "wb-key-m-ops",
  "wb-key-m-app-universe-right",
  "wb-key-m-app-save",
  "wb-key-m-warning",
  "wb-key-m-copy",
].map((name) => `https://robloxbank.ru/guide/${name}.jpg`);

/**
 * Шаги ключа без заказа: `?start=key` в TG и слово «ключ» в ВК (13.12.2026,
 * пост «Игру и геймпасс создаём за вас»). Ключ, присланный без заказа, бот
 * сохраняет за аккаунтом (`key-no-order.ts`): придёт заказ — пасс создастся сам.
 */
export function keyStartScreen(): QuestScreen {
  return {
    text: [
      "🔑 <b>Игру и геймпасс сделаем за вас</b>",
      "",
      "Пришлите сюда ключ из приложения Roblox — бот сам создаст игру (если её нет) и геймпасс нужной цены. Ключ делается прямо с телефона, пароль не нужен.",
      "",
      "<b>Как выпустить ключ:</b>",
      ...keyStepsShort(),
      "",
      "🔒 Ключ умеет только создать игру и геймпасс — к аккаунту и паролю доступа не даёт.",
      "Ключ сохраним за вашим аккаунтом Roblox: дальше геймпасс под каждый заказ бот делает сам.",
    ].join("\n"),
    rows: [
      [{ id: "url", label: "📸 Шаги с картинками", url: KEY_GUIDE_URL }],
      [{ id: "url", label: "🎟 Код Robux — проще всего", url: "https://robloxbank.ru/#codes" }],
    ],
  };
}

/** Слово «ключ» в чате — показать шаги ключа (ВК; в TG — `?start=key`). */
export const isKeyWord = (text: string): boolean => /^(🔑\s*)?ключ[.!]?$/i.test(text.trim());

/**
 * Карточка «Проверили аккаунт» (13.12.2026, владелец: «получили ник,
 * проверили что есть и чего нет, запросили ключ, сами проверили, сделали,
 * уведомили клиента»).
 *
 * • Подходит то, что уже выставлено, — список и «Подтвердить» (ник мог быть
 *   чужим: подтверждение — защита от выкупа не на тот аккаунт).
 * • Не подходит — что создадим и ключ прямо здесь, пятью шагами. Ключ — одна
 *   дверь; «создам сам» и «уже есть пасс» — мелкими кнопками ниже.
 * • Ключ от этого аккаунта уже у нас — бот создаёт сам, без кнопки.
 *
 * Список — ТОЛЬКО реально найденное (правка сайта от 06.09.2026: строка «пасс
 * на 2143 · создать» в списке найденного читалась как найденный пасс).
 */
export function questResultScreen(opts: {
  amount: number;
  nick: string;
  plan: CheckPlan;
  /** Метод «по ключу» включён флагом. */
  keyEnabled: boolean;
  wbCode: string;
  /** Видны ли игры аккаунта: пустой список при «hidden» — «не видим», а не «нет». */
  gamesVisibility?: GamesVisibility | null;
  /** Ключ на этот ник уже привязан — бот создаёт пасс сам. */
  storedKey?: boolean;
  /** Все пассы в продаже, найденные по нику (для строки проверки). */
  owned?: OwnedPass[];
  account?: AccountFacts | null;
}): QuestScreen {
  const { amount, nick, plan, keyEnabled, wbCode, gamesVisibility, storedKey = false, account } = opts;
  const parts = plan.kind === "empty" ? [] : plan.parts;
  const owned = opts.owned ?? parts.map((p) => ({ gamepassId: p.gamepassId, name: p.name, price: p.price, isForSale: true }));
  const ready = planIsReady(plan);
  const previewUrl = account?.avatarUrl ?? undefined;

  const lines: string[] = [
    `🔎 <b>Проверили аккаунт ${nick}</b>`,
    ...accountCheckLines({ plan, owned, gamesVisibility, account }),
  ];

  if (ready) {
    lines.push("", "✅ <b>Создавать ничего не нужно</b>");
    lines.push(parts.length > 1 ? "🧩 Заказ соберём так:" : "🎯 Берём ваш геймпасс:");
    parts.forEach((part, i) => {
      const repeat = part.repeat ? " · тот же пасс, купим с другого аккаунта" : "";
      lines.push(`${i + 1}. «${part.name}» · <b>${nf(part.price)} R$</b> → ${nf(part.amount)} R$ на руки${repeat}`);
    });
    lines.push(
      `💰 Итого на руки: <b>${nf(amount)} R$</b>`,
      "",
      `Это ваш аккаунт? Подтвердите — и заказ встанет в очередь на выкуп. Робуксы придут на <b>${nick}</b>.`,
    );
    return {
      text: lines.join("\n"),
      rows: [
        [{ id: QUEST.confirm, label: "✅ Да, подтвердить заказ", tone: "positive" }],
        [{ id: QUEST.nick, label: "✏️ Это не мой аккаунт", tone: "secondary" }],
      ],
      previewUrl,
    };
  }

  if (keyEnabled) {
    // По ключу создаём эталонный набор под номинал (`createTargetsFor`), а не
    // «чего не хватает»: свой мелкий пасс клиента в заказ не идёт.
    lines.push(needLine(createTargetsFor(amount)), "");
    if (storedKey) {
      lines.push("✨ Ключ от этого аккаунта уже у нас — создаём геймпасс сами, это минута. Делать ничего не нужно.");
      return {
        text: lines.join("\n"),
        rows: [[{ id: QUEST.nick, label: "✏️ Это не мой аккаунт", tone: "secondary" }]],
        previewUrl,
      };
    }
    lines.push(
      "<b>Сделаем его сами.</b> Пришлите ключ из приложения Roblox — минута, пароль не нужен:",
      ...keyStepsShort(),
      "",
      "🔒 Ключ умеет только создать игру и геймпасс — к аккаунту и паролю доступа не даёт.",
    );
    return {
      text: lines.join("\n"),
      rows: [
        [{ id: "url", label: "📸 Шаги с картинками", url: guideUrlFor(wbCode, nick, "key") }],
        [{ id: "url", label: "📖 Создам пасс сам", url: guideUrlFor(wbCode, nick) }],
        [{ id: QUEST.passid, label: "🔢 У меня уже есть пасс", tone: "secondary" }],
        [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" }],
      ],
      previewUrl,
    };
  }

  // Метод по ключу выключен флагом: создаёт сам покупатель — только недостающее.
  const create = targetsToCreate(plan);
  const covered = coveredRobux(plan);
  if (plan.kind === "empty") {
    const h = emptyQuestHead(gamesVisibility);
    lines.push("", `<b>${h.h}</b>`, h.s);
  } else {
    lines.push("", `Ваш закрывает <b>${nf(covered)} R$</b> из ${nf(amount)} — нужен ещё один геймпасс.`);
  }
  if (create.length > 0) {
    lines.push("", "⚠️ ЧТО НУЖНО СДЕЛАТЬ");
    lines.push(create.length === 1
      ? `Выставить ${parts.length > 0 ? "ещё один геймпасс" : "один геймпасс"} ценой <b>${nf(create[0].price)} R$</b> — с него придёт ${nf(create[0].amount)} R$.`
      : `Нужны два геймпасса: <b>${nf(create[0].price)} R$</b> и <b>${nf(create[1].price)} R$</b> — вместе ровно <b>${nf(amount)} R$</b>.`);
  }
  lines.push("", "Способа два — выберите любой, результат одинаковый.");
  return {
    text: lines.join("\n"),
    rows: [
      [{ id: QUEST.fork, label: "➡️ Выбрать, как это сделать", tone: "positive" }],
      [{ id: "url", label: "📖 Инструкция", url: guideUrlFor(wbCode, nick) }],
      [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" }],
    ],
    previewUrl,
  };
}

/**
 * Итог проверки для экрана подписки (13.12.2026, стр. 2 ревью): до подписки
 * человек уже видит, что аккаунт посмотрели и что будет дальше — подписка
 * перестаёт выглядеть платой за вход.
 */
export function gateCheckSummary(opts: {
  nick: string;
  amount: number;
  plan: CheckPlan;
  owned: OwnedPass[];
  gamesVisibility?: GamesVisibility | null;
  account?: AccountFacts | null;
  keyEnabled: boolean;
}): string[] {
  const { nick, amount, plan, owned, gamesVisibility, account, keyEnabled } = opts;
  const lines = [`🔎 <b>Проверили аккаунт ${nick}</b>`, ...accountCheckLines({ plan, owned, gamesVisibility, account })];
  if (planIsReady(plan)) {
    lines.push("✅ Подходящий геймпасс уже есть — после подписки останется подтвердить заказ");
    return lines;
  }
  const targets = keyEnabled ? createTargetsFor(amount) : targetsToCreate(plan);
  const what = targets.length > 1
    ? `Нужны два геймпасса: ${targets.map((t) => nf(t.price)).join(" и ")} R$`
    : `Нужен геймпасс за ${nf(targets[0]?.price ?? 0)} R$`;
  lines.push(`👉 ${what} — ${keyEnabled ? (targets.length > 1 ? "сделаем их за вас" : "сделаем его за вас") : "после подписки покажу, как его сделать"}`);
  return lines;
}

/**
 * Пустой результат — три разных положения. Закрытая игра — не «пасса нет»:
 * по нику мы её не видим, а по Pass ID находим любой пасс. Те же слова, что
 * на сайте (`GamepassCheck.tsx`, `emptyHead`).
 */
function emptyQuestHead(visibility?: GamesVisibility | null): { k: string; h: string; s: string } {
  if (visibility === "hidden") {
    return {
      k: "🙈 ИГРЫ СКРЫТЫ",
      h: "Не видим игры этого аккаунта",
      s: "<b>Они скрыты настройками приватности Roblox</b>, поэтому по нику их не видно. Это не помеха — из закрытой игры тоже выкупаем. Геймпасс уже создан — подойдёт и его Pass ID или ссылка.",
    };
  }
  if (visibility === "none") {
    return {
      k: "🔍 ИГРЫ НЕТ",
      h: "У аккаунта нет ни одной игры",
      s: "<b>Робуксы мы отправляем через геймпасс</b>: покупаем его — и Roblox зачисляет робуксы на ваш аккаунт. Геймпасс живёт в игре, а игры у этого аккаунта пока нет — ни открытой, ни скрытой. Для нового аккаунта это нормально — игру создадим сами. Ник не тот — нажмите «Другой ник».",
    };
  }
  return {
    k: "🔍 ПОДХОДЯЩЕГО НЕ НАШЛИ",
    h: "На аккаунте нет геймпасса, который мы можем купить",
    s: "<b>Робуксы мы отправляем через геймпасс</b>: покупаем его в вашей игре — и Roblox зачисляет робуксы на ваш аккаунт. Подходящего пасса у вас пока нет.",
  };
}

/* ── 2. Экран выбора способа ───────────────────────────────────────────── */

/**
 * Три двери. Порядок — решение владельца от 06.09.2026 и повторяет сайт:
 * «создам сам» → «сделайте за меня» → «он у меня уже есть».
 */
export function questForkScreen(opts: {
  targets: CreateTarget[];
  keyEnabled: boolean;
  wbCode: string;
  nick?: string;
  /** У покупателя уже привязан ключ на этот ник — тогда делать ему нечего. */
  storedKey?: boolean;
}): QuestScreen {
  const { targets, keyEnabled, wbCode, nick, storedKey = false } = opts;
  const many = targets.length > 1;

  const lines = [
    "Выберите, КАК СДЕЛАЕМ",
    "",
    `<b>${many ? "Нужно два геймпасса" : "Как сделаем геймпасс?"}</b>`,
    many
      ? `Нужны два: на <b>${targets[0].price}</b> и <b>${targets[1].price} R$</b>. Способ один на оба — результат одинаковый.`
      : `Нужен один геймпасс за <b>${targets[0]?.price ?? 0} R$</b>. Сделать его можно ${keyEnabled ? "тремя способами" : "двумя способами"} — результат одинаковый.`,
    "",
  ];
  /* Порядок путей задан владельцем 08.09.2026 и обратен прежнему: сначала ключ,
     потом ручная инструкция, и только потом «пасс уже есть». Раньше первым
     везде стоял «создам сам» — самый долгий путь предлагался как основной, а
     самый быстрый прятался вторым и читался как экзотика. */
  if (keyEnabled && storedKey) {
    lines.push("✨ <b>Создать за меня</b> — ключ уже привязан в вашем кабинете, делать ничего не нужно · минута");
  } else if (keyEnabled) {
    lines.push("🔑 <b>Сделайте за меня</b> — пришлёте один ключ из Roblox, создадим сами. Ключ делается прямо с телефона, в приложении Roblox · минута, пароль не нужен. <b>Настроили один раз — и про геймпассы можно забыть</b>");
  }
  lines.push(
    "📖 <b>Создам сам</b> — покажем каждое нажатие с картинкой · 3–5 минут",
    "🔢 <b>Он у меня уже есть</b> — найдём по номеру, даже скрытый · 10 секунд",
    "",
    storedKey
      ? "Ваш ключ уже привязан в личном кабинете — жмите первую кнопку, и через минуту всё будет готово."
      : keyEnabled
        ? "Не знаете, что выбрать? Жмите первый — это самый быстрый путь, и он же избавит от возни в следующий раз."
        : "Не знаете, что выбрать? Жмите первый — это обычный путь.",
  );

  const rows: QuestButton[][] = [];
  if (keyEnabled && storedKey) {
    // Ключ уже привязан в кабинете — человеку не за чем идти в Roblox вообще.
    rows.push([{ id: QUEST.keyStored, label: `✨ Создать за меня — ${many ? "оба пасса" : "пасс"}`, tone: "positive" }]);
  } else if (keyEnabled) {
    rows.push([{ id: QUEST.key, label: "🔑 Сделайте за меня", tone: "positive" }]);
  }
  rows.push([{ id: "url", label: "📖 Создам сам (инструкция)", url: guideUrlFor(wbCode, nick) }]);
  rows.push([{ id: QUEST.passid, label: "🔢 Он у меня уже есть", tone: "primary" }]);
  if (!storedKey) rows.push([{ id: QUEST.recheck, label: "🔄 Готово — проверить", tone: "secondary" }]);

  return { text: lines.join("\n"), rows };
}

/* ── 3. Ветка ключа ────────────────────────────────────────────────────── */

/** Кадры выпуска ключа под устройство — те же, что в инструкции на сайте. */
const KEY_FRAMES: Record<"mobile" | "pc", string[]> = {
  mobile: [
    "https://robloxbank.ru/guide/wb-key-m-app-home.jpg",
    "https://robloxbank.ru/guide/wb-key-m-app-menu.jpg",
    "https://robloxbank.ru/guide/wb-key-m-app-search.jpg",
    "https://robloxbank.ru/guide/wb-key-m-createkey.jpg",
    "https://robloxbank.ru/guide/wb-key-m-system.jpg",
    "https://robloxbank.ru/guide/wb-key-m-ops.jpg",
    "https://robloxbank.ru/guide/wb-key-m-warning.jpg",
  ],
  pc: [
    "https://robloxbank.ru/guide/wb-key-pc-open.jpg",
    "https://robloxbank.ru/guide/wb-key-pc-search.jpg",
    "https://robloxbank.ru/guide/wb-key-pc-createkey.jpg",
    "https://robloxbank.ru/guide/wb-key-pc-system.jpg",
    "https://robloxbank.ru/guide/wb-key-pc-ops.jpg",
    "https://robloxbank.ru/guide/wb-key-pc-save.jpg",
  ],
};

/**
 * Пять шагов выпуска ключа — слово в слово с разделом инструкции на сайте
 * (`src/app/guide/KeyCreate.tsx`). Здесь они текстом: чат — не место для
 * пролистывания кадров, поэтому картинки идут альбомом, а шаги списком.
 */
export function questKeyScreen(opts: {
  targets: CreateTarget[];
  wbCode: string;
  nick?: string;
  withPhotos?: boolean;
  platform?: "mobile" | "pc";
  /** Куда ведёт «другой способ». По умолчанию — развилка квеста WB; прямой
   *  заказ подставляет свою кнопку, иначе человек уходит в чужой флоу. */
  backTo?: string;
  /** Что показала проверка ника — от неё зависит второе право ключа (`key-scopes.ts`). */
  gamesVisibility?: GamesVisibility | null;
}): QuestScreen {
  const { targets, wbCode, nick, withPhotos = false, platform = "mobile", backTo } = opts;
  const prices = targets.map((t) => t.price);
  const many = prices.length > 1;

  const text = [
    "🔑 СДЕЛАЕМ ЗА ВАС",
    "",
    "<b>Пришлите ключ — остальное на нас</b>",
    platform === "pc"
      ? "Нужен один ключ из Roblox, это <b>минута</b> (можно и с телефона — прямо в приложении Roblox). <b>Пароль от Roblox не нужен</b> и никогда не понадобится."
      : "Нужен один ключ из Roblox — он делается <b>прямо с телефона, в приложении Roblox</b>, за минуту, компьютер не нужен. <b>Пароль от Roblox не нужен</b> и никогда не понадобится.",
    "",
    "<b>Что такое ключ?</b> Длинный код из Roblox, как пропуск только в одну комнату: с ним можно увидеть список ваших игр и создать в них геймпасс. Зайти в аккаунт, потратить робуксы или сменить пароль с ним <b>нельзя</b>.",
    "",
    "<b>Как его выпустить:</b>",
    `1. ${platform === "pc" ? "Откройте <b>Create</b> в верхнем меню roblox.com" : "В приложении Roblox нажмите <b>☰</b> слева вверху → в самом низу меню <b>Create</b>"}`,
    "2. Нажмите <b>лупу</b> и напишите <code>api</code> → первый пункт <b>API Extensions</b>",
    "3. Синяя кнопка <b>Create API Key</b> → имя любое, хоть <code>1</code>",
    // 12.12.2026 (владелец): ровно две строки прав для всех — game-pass → write
    // и universe → write (`key-scopes.ts`). Права НЕ появляются сами: под
    // названием системы — пустая рамка ▾, в неё и отмечают (приёмка 07.09.2026).
    "4. <b>Права — ровно две строки, больше ничего не добавляйте:</b>",
    `   а) в поле <b>Select API System</b> напишите <code>pass</code> → выберите <b>game-passes</b> (не legacy-game-passes) → ${platform === "pc" ? "справа от названия" : "под названием, ниже ползунка,"} пустая рамка ▾ → отметьте <code>${GAMEPASS_WRITE}</code>`,
    `   б) снова нажмите <b>Select API System</b> → напишите <code>universe</code> → выберите строку ровно <b>universe</b> (не legacy-universes и не universe.commerce-product) → в его рамке ▾ отметьте <code>${UNIVERSE_WRITE}</code>`,
    "   ✅ <b>Проверьте себя:</b> два блока — <b>game-passes</b> с плашкой write и <b>universe</b> с плашкой write. Пустая рамка = права нет. Если рядом есть и read — не страшно",
    "5. <b>Save &amp; Generate Key</b> → галочка <b>I understand the security risks</b> → <b>Copy Key To Clipboard</b>",
    "",
    `Пришлите ключ следующим сообщением — создадим ${many ? `два пасса на <b>${prices.join(" и ")} R$</b>` : `пасс на <b>${prices[0] ?? 0} R$</b>`} и сразу поставим в продажу.`,
    "",
    // Владелец 12.12.2026: ключ не секрет — без «удалите сообщение». Одна строка
    // для родителя: что ключ умеет и чего не умеет.
    "🔒 Ключ умеет только создать игру и геймпасс — к аккаунту и паролю доступа не даёт. Храним его, чтобы поправить геймпасс без вас.",
  ].join("\n");

  return {
    text,
    rows: [
      [{ id: "url", label: "📸 Те же шаги с картинками", url: guideUrlFor(wbCode, nick, "key") }],
      // Идентификатор кнопки — это просто callback_data; прямой заказ живёт вне
      // словаря квеста, поэтому здесь он приходит строкой.
      [{ id: (backTo ?? QUEST.fork) as QuestActionId, label: "↩️ Другой способ", tone: "secondary" }],
    ],
    photos: withPhotos ? KEY_FRAMES[platform] : undefined,
  };
}

/**
 * Ключ от аккаунта уже у нас (13.12.2026, владелец: «как только у нас есть
 * ключ — делаем всё сами, клиента уведомляем по готовности»). Вместо экрана
 * с тремя способами — одна строка: ничего делать не нужно.
 */
export function questStoredKeyWorkingText(prices: number[], nick: string): string {
  const what = prices.length > 1 ? `два геймпасса — на ${prices.join(" и ")} R$` : `геймпасс на ${prices[0]} R$`;
  const safeNick = nick.replace(/[<>&]/g, "");
  return `✨ Ключ от аккаунта <b>${safeNick}</b> уже у нас — создаём ${what} сами. Делать ничего не нужно: напишем, когда заказ будет принят.`;
}

/** Ключ принят, пассы создаются. */
export function questKeyWorkingText(prices: number[]): string {
  return prices.length > 1
    ? `🔑 Ключ принят. Создаём два геймпасса — на ${prices.join(" и ")} R$…`
    : `🔑 Ключ принят. Создаём геймпасс на ${prices[0]} R$…`;
}

/** Кадр «нужна строка ровно universe» — пометки нарисованы на самой картинке. */
export const UNIVERSE_ROW_PICTURE = "https://robloxbank.ru/guide/wb-key-m-app-universe-right.jpg";

/**
 * Права ключа галочками (13.12.2026, стр. 2 ревью): что Roblox сказал про
 * ключ — ✓/✗ по двум нужным строкам и какая соседняя строка выбрана по ошибке.
 * Пусто — Roblox списком не ответил или с правами всё в порядке.
 */
export function keyRightsLines(scopes: string[] | null | undefined): string[] {
  if (!scopes || scopes.length === 0) return [];
  const byName = new Map<string, string[]>();
  for (const item of scopes) {
    const i = item.lastIndexOf(":");
    if (i <= 0) continue;
    const name = item.slice(0, i);
    const op = item.slice(i + 1);
    byName.set(name, [...(byName.get(name) ?? []), ...(op && op !== "—" ? [op] : [])]);
  }
  const facts = keyScopeFacts([...byName].map(([name, operations]) => ({ name, operations })));
  if (facts.gpWrite && facts.universeWrite) return [];
  const lines = [
    "<b>Права ключа сейчас:</b>",
    `${facts.gpWrite ? "✓" : "✗"} game-passes → write`,
    `${facts.universeWrite ? "✓" : "✗"} universe → write`,
  ];
  if (!facts.gpWrite && facts.gpLegacy) lines.push("Выбрана строка legacy-game-passes — нужна game-passes.");
  else if (!facts.gpWrite && facts.gpRead) lines.push("У game-passes отмечено только read — нужно write.");
  if (!facts.universeWrite && facts.wrongUniverse.length > 0) {
    lines.push(`Выбрана строка ${facts.wrongUniverse.join(", ")} — нужна просто universe.`);
  }
  return lines;
}

/** Не хватает права universe → write (или выбрана соседняя строка). */
function universeMissing(scopes: string[] | null | undefined): boolean {
  if (!scopes || scopes.length === 0) return false;
  return !scopes.some((s) => /^universes?:write$/i.test(s));
}

/**
 * Отказ по ключу. Формулировки — общие с сайтом
 * (`gamepass-create-messages.ts`), здесь только кнопки под чат.
 */
export function questKeyFailScreen(opts: {
  verdict: { title: string; text: string; retry: boolean; needsGameLink?: boolean; placeHelp?: string; fixScope?: string; done?: boolean; switchTo?: string; saved?: boolean };
  wbCode: string;
  nick?: string;
  /** Права ключа по introspect (`AutocreateOutcome.keyScopes`) — для галочек. */
  scopes?: string[] | null;
}): QuestScreen {
  const { verdict, wbCode, nick, scopes } = opts;
  const rows: QuestButton[][] = [];
  // Ключ принят и отложен, сбой на стороне Roblox (11.12.2026): клиенту делать
  // нечего — ни «ещё раз», ни «другой ключ», ни инструкции.
  if (verdict.done) {
    return { text: [`✅ <b>${verdict.title}</b>`, "", verdict.text].join("\n"), rows };
  }
  // Ключ с другого аккаунта: одна кнопка — и заказ уходит на владельца ключа.
  if (verdict.switchTo) {
    rows.push([{ id: QUEST.keyOwner, label: `✅ Да, робуксы на ${verdict.switchTo}`, tone: "positive" }]);
  }
  // Игры нет / не видно / не те права (11–12.12.2026): одно сообщение.
  // Главное — одна строка прав тому же ключу (можно с телефона); ключ сохранён —
  // кнопка «добавил» повторяет ИМЕННО его. Сделал новый ключ — просто присылает.
  const fix = verdict.placeHelp ?? verdict.fixScope;
  if (fix) {
    const game = Boolean(verdict.placeHelp);
    const hidden = verdict.placeHelp === "games_hidden";
    const help = scopeHelp(fix, "вы");
    // Кнопка повтора — только по сохранённому ключу заказа: без кода заказа
    // (прямой заказ) её обработчику не на что опереться.
    const canRetry = Boolean(verdict.saved && wbCode);
    const placeRows: QuestButton[][] = [];
    // «Поправил — проверить» (13.12.2026): ключ остаётся тем же, присылать заново не нужно.
    if (canRetry) placeRows.push([{ id: QUEST.keyStored, label: "🔄 Поправил — проверить", tone: "positive" }]);
    if (game && !hidden) {
      // Подпись ≤ 40 символов: длиннее VK отвергает всю клавиатуру (12.12.2026,
      // 11.12 — «🖥 Создам игру сам в Studio (нужен компьютер)», 45 символов,
      // уронила экран целиком, клиент остался без ответа).
      placeRows.push([{ id: "url", label: "🖥 Создам игру сам (нужен ПК)", url: placeGuideUrl(wbCode, nick) }]);
    } else {
      placeRows.push([{ id: "url", label: "📖 Создам пасс сам (инструкция)", url: guideUrlFor(wbCode, nick) }]);
    }
    placeRows.push([{ id: QUEST.fork, label: "↩️ Другой способ", tone: "secondary" }]);
    const emoji = !game ? "🔧" : hidden ? "🙈" : verdict.placeHelp === "scope_wrong_universe" ? "🔧" : "🆕";
    const title = verdict.placeHelp === "no_universe" ? "У аккаунта ещё нет игры" : verdict.title;
    const rights = keyRightsLines(scopes);
    const text = [
      `${emoji} <b>${title}</b>`,
      ...(rights.length ? ["", ...rights] : []),
      "",
      help.lead,
      ...help.steps.map((step, i) => `${i + 1}. ${step}`),
      ...(help.alt ? ["", help.alt] : []),
      "",
      canRetry
        ? "Поправили — жмите «🔄 Поправил — проверить»: ключ останется тем же, присылать его не нужно. Сделали новый ключ — просто пришлите его сюда."
        : "Поправили — пришлите ключ сюда ещё раз (сделали новый — пришлите новый).",
      ...(game
        ? ["", hidden ? `Или пришлите ссылку на свою игру: ${GAME_LINK_HOWTO}` : "Игра всё-таки есть? Пришлите ссылку на неё сюда."]
        : []),
    ];
    // Не та строка universe — кадр с пометками над текстом (TG; VK — текстом).
    const needUniverse = fix === "scope_wrong_universe" || universeMissing(scopes) || (game && !hidden);
    return { text: text.join("\n"), rows: placeRows, ...(needUniverse ? { previewUrl: UNIVERSE_ROW_PICTURE } : {}) };
  }
  // Ключ годный, нужна только ссылка на игру: кнопка «другой ключ» спорила бы
  // с текстом, который прямо говорит «ключ вводить заново не нужно».
  if (!verdict.needsGameLink) {
    if (verdict.retry && verdict.saved && wbCode) {
      // Ключ у нас (сбой Roblox, 12.12.2026): повтор — им же, присылать не нужно.
      rows.push([{ id: QUEST.keyStored, label: "🔁 Попробовать ещё раз", tone: "positive" }]);
    } else if (verdict.retry) {
      rows.push([{ id: QUEST.keyRetry, label: "🔁 Попробовать ещё раз", tone: "positive" }]);
    } else {
      rows.push([{ id: QUEST.keyRetry, label: "🔑 Прислать другой ключ", tone: "positive" }]);
    }
  }
  rows.push([{ id: "url", label: "📖 Создам сам (инструкция)", url: guideUrlFor(wbCode, nick) }]);
  rows.push([{ id: QUEST.fork, label: "↩️ Другой способ", tone: "secondary" }]);

  // Ключ с другого аккаунта — вопрос, а не ошибка.
  const text = [`${verdict.switchTo ? "🔁" : "❌"} <b>${verdict.title}</b>`, "", verdict.text];
  if (verdict.needsGameLink) {
    text.push("", "👇 Пришлите ссылку на игру следующим сообщением — ключ уже у нас, присылать его заново не нужно.");
  }
  return { text: text.join("\n"), rows };
}

/* ── 4. Ник не сработал ────────────────────────────────────────────────── */

/** Такого аккаунта на Roblox нет — почти всегда опечатка. */
export function questNoAccountScreen(opts: { nick: string; wbCode: string }): QuestScreen {
  return {
    text: [
      `🤷 <b>Пользователя ${opts.nick} нет на Roblox</b>`,
      "",
      "Скорее всего опечатка. Скопируйте ник прямо со страницы профиля и пришлите заново.",
    ].join("\n"),
    rows: [
      [{ id: QUEST.nick, label: "✏️ Ввести ник ещё раз", tone: "positive" }],
      [{ id: "url", label: "📖 Где взять ник", url: guideUrlFor(opts.wbCode) }],
      [{ id: QUEST.passid, label: "🔢 У меня есть Pass ID", tone: "secondary" }],
    ],
  };
}

