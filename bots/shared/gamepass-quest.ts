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
  passCountText,
  targetsToCreate,
  type CheckPlan,
  type CreateTarget,
  type OwnedPass,
} from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";
import { KEY_FORM_BUTTON, KEY_FORM_COPY, KEY_FORM_URL, KEY_SAFE_SHORT, KEY_SAFE_TITLE, keyAgreementsNote, keyCreateSteps, keyHtml, keyLinkSteps, keyManualNote, keyNumbered, keyRights, keySafeLines, scopeHelp } from "./key-steps";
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
  /** Ключ руками: кадры приложения Roblox и пять шагов прямо в чат. */
  keyAlbum: "quest_key_album",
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
  /** `url` рисуется ссылкой, `copy` — «скопировать», остальное — кнопкой действия. */
  id: QuestActionId | "url" | "copy";
  label: string;
  url?: string;
  /** Что кладём в буфер (TG). В ВК такой кнопки нет — `withoutCopyButtons`. */
  copy?: string;
  /** Подсказка цвета для VK; TG цвета кнопок не знает. */
  tone?: "primary" | "positive" | "secondary";
}

export interface QuestScreen {
  /** Текст с минимальной HTML-разметкой (`<b>`, `<code>`). */
  text: string;
  /** Ряды кнопок: внешний массив — ряды, внутренний — кнопки в ряду. */
  rows: QuestButton[][];
  /**
   * Картинка над текстом (аватар аккаунта, схема прав ключа). TG рисует её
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
  // Один пасс, который берём дважды, — это один пасс в продаже.
  const forSale = [...new Map(owned.filter((p) => p.isForSale !== false && p.price > 0).map((p) => [p.gamepassId, p])).values()];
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

/** «геймпасс» / «геймпассы» — по числу частей. */
const passWord = (count: number): string => (count > 1 ? "геймпассы" : "геймпасс");

/**
 * Что создаём по ключу — одной строкой. Состав набора клиенту не расписываем
 * (владелец 14.12.2026: «не надо уведомлять каждый шаг — приняли, создали,
 * выкупили»): пассы по ключу делаем сами, человеку важна только сумма.
 */
function needLine(targets: CreateTarget[]): string {
  const sum = targets.reduce((acc, t) => acc + t.amount, 0);
  return targets.length > 1
    ? `👉 <b>Нужны геймпассы на ${nf(sum)} R$</b>`
    : `👉 <b>Нужен геймпасс на ${nf(sum)} R$</b>`;
}

/** Что создать руками — цены всех частей: «2 143 и 715 R$». */
function pricesList(targets: readonly CreateTarget[]): string {
  const prices = targets.map((t) => nf(t.price));
  return prices.length > 1 ? `${prices.slice(0, -1).join(", ")} и ${prices[prices.length - 1]}` : prices[0] ?? "0";
}

/** Ключ по ссылке с готовыми правами (`key-steps.ts`) — разметкой ботов; руками — по кнопке с картинками. */
const keySteps = (): string[] => [...keyNumbered(keyLinkSteps("вы"), keyHtml), `${keyManualNote("вы")}: «${MANUAL_BUTTON}».`];
const MANUAL_BUTTON = "📸 В приложении, с картинками";
/** Сайт сразу открывает шаги руками, а не ссылку на форму (`KeyCreate.tsx`). */
const IN_APP = "&how=app";
/** Открыть форму или забрать ссылку в браузер, где вход в Roblox уже выполнен. */
const keyFormRows = (): QuestButton[][] => [
  [{ id: "url", label: KEY_FORM_BUTTON, url: KEY_FORM_URL }],
  [{ id: "copy", label: KEY_FORM_COPY, copy: KEY_FORM_URL }],
];
const keySafe = (): string[] => [`<b>${KEY_SAFE_TITLE}</b>`, ...keySafeLines("вы").map((line) => `• ${keyHtml(line)}.`)];

/** ВК не умеет «скопировать» кнопкой: ссылка уходит текстом под сообщение. */
export function withoutCopyButtons(screen: QuestScreen): QuestScreen {
  const links = screen.rows.flat().flatMap((b) => (b.copy ? [b.copy] : []));
  if (links.length === 0) return screen;
  return {
    ...screen,
    text: `${screen.text}\n\n📋 Ссылка для своего браузера:\n${links.join("\n")}`,
    rows: screen.rows.map((row) => row.filter((b) => !b.copy)).filter((row) => row.length > 0),
  };
}

/** Шаги ключа с картинками на сайте (пост 13.12.2026). Сайт сначала спросит ник. */
export const KEY_GUIDE_URL = "https://robloxbank.ru/guide?source=direct&stage=key";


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
      "Пришлите сюда ключ из Roblox — бот сам создаст игру (если её нет) и геймпасс нужной цены. Это минута, прямо с телефона.",
      "",
      ...keySteps(),
      "",
      ...keySafe(),
    ].join("\n"),
    rows: [
      ...keyFormRows(),
      [{ id: QUEST.keyAlbum, label: MANUAL_BUTTON, tone: "secondary" }],
      [{ id: "url", label: "🎟 Код Robux — проще всего", url: "https://robloxbank.ru/#codes" }],
    ],
  };
}

/** Форма не открылась: пять шагов руками — следом за альбомом кадров (`key-album.ts`). */
export function keyManualScreen(): QuestScreen {
  return {
    text: [
      "📸 <b>Ключ в приложении Roblox</b>",
      "",
      ...keyNumbered(keyCreateSteps("вы"), keyHtml),
      "",
      KEY_SAFE_SHORT,
    ].join("\n"),
    rows: [
      [{ id: "url", label: "🔑 Всё-таки открыть форму", url: KEY_FORM_URL }],
      [{ id: "url", label: "🌐 Те же шаги на сайте", url: `${KEY_GUIDE_URL}${IN_APP}` }],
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
    // По ключу создаём стандартный набор под номинал (`createTargetsFor`), а не
    // «чего не хватает»: свой мелкий пасс клиента в заказ не идёт.
    const keyTargets = createTargetsFor(amount);
    // Часть заказа уже закрыта пассом покупателя: называем одну недостающую
    // цену — второй пасс можно прислать и без ключа.
    const missing = plan.kind === "build" && !storedKey ? plan.create : null;
    const many = keyTargets.length > 1 && !missing;
    lines.push(missing
      ? `🧩 Закрыто <b>${nf(coveredRobux(plan))} R$</b> из ${nf(amount)} — не хватает ещё одного геймпасса, за <b>${missing.price} R$</b>`
      : needLine(keyTargets), "");
    if (storedKey) {
      lines.push(`✨ Ключ от этого аккаунта уже у нас — создаём ${many ? "геймпассы" : "геймпасс"} сами, это минута. Делать ничего не нужно.`);
      return {
        text: lines.join("\n"),
        rows: [[{ id: QUEST.nick, label: "✏️ Это не мой аккаунт", tone: "secondary" }]],
        previewUrl,
      };
    }
    lines.push(
      `<b>Сделаем ${many ? "их" : "его"} сами.</b> Пришлите ключ из Roblox — это минута, пароль нам не нужен:`,
      ...keySteps(),
      "",
      KEY_SAFE_SHORT,
    );
    if (missing) lines.push("", `Уже есть геймпасс за ${missing.price} R$? Пришлите его ссылку или номер.`);
    return {
      text: lines.join("\n"),
      rows: [
        ...keyFormRows(),
        [{ id: "url", label: MANUAL_BUTTON, url: `${guideUrlFor(wbCode, nick, "key")}${IN_APP}` }],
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
      : `Нужны геймпассы: <b>${pricesList(create)} R$</b> — вместе ровно <b>${nf(amount)} R$</b>.`);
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
  if (keyEnabled) {
    // По ключу делаем сами — без состава набора (владелец 14.12.2026).
    lines.push(`👉 Геймпасс на ${nf(amount)} R$ — сделаем за вас`);
    return lines;
  }
  const targets = targetsToCreate(plan);
  const what = targets.length > 1
    ? `Нужны геймпассы: ${pricesList(targets)} R$`
    : `Нужен геймпасс за ${nf(targets[0]?.price ?? 0)} R$`;
  lines.push(`👉 ${what} — после подписки покажу, как ${targets.length > 1 ? "их" : "его"} сделать`);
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
    `<b>${many ? `Нужны ${passCountText(targets.length)}` : "Как сделаем геймпасс?"}</b>`,
    many
      ? `Нужны геймпассы на <b>${pricesList(targets)} R$</b>. Способ один на все — результат одинаковый.`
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
    rows.push([{ id: QUEST.keyStored, label: `✨ Создать за меня — ${many ? (targets.length === 2 ? "оба пасса" : "все пассы") : "пасс"}`, tone: "positive" }]);
  } else if (keyEnabled) {
    rows.push([{ id: QUEST.key, label: "🔑 Сделайте за меня", tone: "positive" }]);
  }
  rows.push([{ id: "url", label: "📖 Создам сам (инструкция)", url: guideUrlFor(wbCode, nick) }]);
  rows.push([{ id: QUEST.passid, label: "🔢 Он у меня уже есть", tone: "primary" }]);
  if (!storedKey) rows.push([{ id: QUEST.recheck, label: "🔄 Готово — проверить", tone: "secondary" }]);

  return { text: lines.join("\n"), rows };
}

/* ── 3. Ветка ключа ────────────────────────────────────────────────────── */

/** Экран «Сделайте за меня»: шаги ключа, что он умеет и где чаще спотыкаются. */
export function questKeyScreen(opts: {
  targets: CreateTarget[];
  wbCode: string;
  nick?: string;
  /** Куда ведёт «другой способ». По умолчанию — развилка квеста WB; прямой
   *  заказ подставляет свою кнопку, иначе человек уходит в чужой флоу. */
  backTo?: string;
  /** Что показала проверка ника — от неё зависит второе право ключа (`key-scopes.ts`). */
  gamesVisibility?: GamesVisibility | null;
}): QuestScreen {
  const { targets, wbCode, nick, backTo } = opts;
  const total = targets.reduce((acc, t) => acc + t.amount, 0);

  const text = [
    "🔑 СДЕЛАЕМ ЗА ВАС",
    "",
    "<b>Пришлите ключ — остальное на нас</b>",
    "Мы подготовили форму, где всё нужное уже отмечено. Останется вписать имя и нажать кнопку — это минута, прямо с телефона.",
    "",
    ...keySteps(),
    "",
    ...keySafe(),
    "",
    "<b>Если что-то не так:</b>",
    "• Roblox пишет <b>inappropriate content</b> — ему не понравилось имя: оставьте просто <code>1</code>;",
    `• ${keyHtml(keyAgreementsNote("вы"))}`,
    "",
    `Пришлите ключ следующим сообщением — создадим ${passWord(targets.length)} на <b>${nf(total)} R$</b> сами и сразу поставим в продажу.`,
  ].join("\n");

  return {
    text,
    rows: [
      ...keyFormRows(),
      [{ id: "url", label: MANUAL_BUTTON, url: `${guideUrlFor(wbCode, nick, "key")}${IN_APP}` }],
      // Идентификатор кнопки — это просто callback_data; прямой заказ живёт вне
      // словаря квеста, поэтому здесь он приходит строкой.
      [{ id: (backTo ?? QUEST.fork) as QuestActionId, label: "↩️ Другой способ", tone: "secondary" }],
    ],
  };
}

/**
 * Ключ от аккаунта уже у нас (13.12.2026, владелец: «как только у нас есть
 * ключ — делаем всё сами, клиента уведомляем по готовности»). Вместо экрана
 * с тремя способами — одна строка: ничего делать не нужно.
 */
export function questStoredKeyWorkingText(prices: number[], nick: string): string {
  const safeNick = nick.replace(/[<>&]/g, "");
  return `✨ Ключ от аккаунта <b>${safeNick}</b> уже у нас — создаём ${passWord(prices.length)} сами. Делать ничего не нужно: напишем, когда заказ будет принят.`;
}

/**
 * Ключ принят, пассы создаются. Без цен и числа пассов (владелец 14.12.2026:
 * «приняли, создали, выкупили» — каждый пасс клиенту не расписываем).
 */
export function questKeyWorkingText(prices: number[]): string {
  return `🔑 Ключ принят. Создаём ${passWord(prices.length)}…`;
}

/** Схема «должно получиться так»: две плашки прав и похожие, которые не подойдут. */
export const KEY_RIGHTS_PICTURE = "https://robloxbank.ru/guide/wb-key-rights.jpg";

/** Права ключа галочками. Пусто — Roblox списком не ответил или всё на месте. */
export function keyRightsLines(scopes: string[] | null | undefined): string[] {
  const rights = keyRights(scopes);
  if (rights.length === 0) return [];
  return [
    "<b>Права ключа сейчас:</b>",
    ...rights.map((r) => `${r.ok ? "✓" : "✗"} <code>${r.right}</code>${r.instead ? ` — стоит <code>${r.instead}</code>` : ""}`),
  ];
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
  /** Прямой заказ: кода нет, поэтому кнопки «другой ключ», «проверить» и «назад» — свои. */
  direct?: { key: string; retry: string; back: string };
}): QuestScreen {
  const { verdict, wbCode, nick, scopes, direct } = opts;
  const storedId = (direct?.retry ?? QUEST.keyStored) as QuestActionId;
  const newKeyId = (direct?.key ?? QUEST.keyRetry) as QuestActionId;
  const back: QuestButton[] = [{ id: (direct?.back ?? QUEST.fork) as QuestActionId, label: "↩️ Другой способ", tone: "secondary" }];
  // Повторить можно только сохранённый ключ, и кнопке нужен заказ — с кодом или прямой.
  const canRetry = Boolean(verdict.saved && (wbCode || direct));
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
  // Не хватает прав: одно сообщение про всё сразу. Ключ сохранён — его проверит
  // и воркер (`runFreshKeyWatch`), и кнопка; сделал новый — просто присылает.
  const fix = verdict.placeHelp ?? verdict.fixScope;
  if (fix) {
    const game = Boolean(verdict.placeHelp);
    const hidden = verdict.placeHelp === "games_hidden";
    const help = scopeHelp(fix, "вы", scopes);
    rows.push([{ id: "url", label: "🔑 Новый ключ — права уже стоят", url: KEY_FORM_URL }]);
    if (canRetry) rows.push([{ id: storedId, label: "🔄 Поправил — проверить", tone: "positive" }]);
    rows.push([{ id: "url", label: "📸 Шаги с картинками", url: guideUrlFor(wbCode, nick, "key") }]);
    rows.push(back);
    const emoji = !game ? "🔧" : hidden ? "🙈" : verdict.placeHelp === "scope_wrong_universe" ? "🔧" : "🆕";
    const title = verdict.placeHelp === "no_universe" ? "У аккаунта ещё нет игры" : verdict.title;
    const rights = keyRightsLines(scopes);
    const text = [
      `${emoji} <b>${title}</b>`,
      ...(rights.length ? ["", ...rights] : []),
      "",
      keyHtml(`${help.what} ${help.missing}`),
      "",
      "<b>Проще всего — новый ключ</b> кнопкой ниже: права там уже стоят.",
      ...keyNumbered(keyLinkSteps("вы").slice(1), keyHtml),
      "",
      "<b>Или поправьте этот же:</b>",
      ...keyNumbered(help.steps, keyHtml),
      "",
      `Сохранили — ${
        !canRetry ? "пришлите ключ сюда ещё раз"
          // Прямой заказ ещё не оформлен: воркеру нечего к нему привязать.
          : direct ? "жмите «🔄 Поправил — проверить»"
          : "жмите «🔄 Поправил — проверить» или просто подождите пару минут: увидим сами и напишем"
      }.`,
      ...(game
        ? ["", hidden ? `Или пришлите ссылку на свою игру: ${GAME_LINK_HOWTO}` : "Игра всё-таки есть? Пришлите ссылку на неё сюда."]
        : []),
    ];
    // Как должно получиться — картинкой над текстом (TG; ВК — текстом).
    return { text: text.join("\n"), rows, previewUrl: KEY_RIGHTS_PICTURE };
  }
  // Ключ годный, нужна только ссылка на игру: кнопка «другой ключ» спорила бы
  // с текстом, который прямо говорит «ключ вводить заново не нужно».
  if (!verdict.needsGameLink) {
    if (verdict.retry && canRetry) {
      // Ключ у нас (сбой Roblox): повтор — им же, присылать не нужно.
      rows.push([{ id: storedId, label: "🔁 Попробовать ещё раз", tone: "positive" }]);
    } else if (verdict.retry) {
      rows.push([{ id: newKeyId, label: "🔁 Попробовать ещё раз", tone: "positive" }]);
    } else {
      rows.push([{ id: newKeyId, label: "🔑 Прислать другой ключ", tone: "positive" }]);
    }
  }
  rows.push([{ id: "url", label: "📸 Шаги с картинками", url: guideUrlFor(wbCode, nick, "key") }]);
  rows.push(back);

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

