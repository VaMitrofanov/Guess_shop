/* ─────────────────────────────────────────────────────────────────────────────
   Квест «ник → что нашли → как сделаем → заказ» — общий текст для TG и VK.

   Зачем отдельный модуль. Тот же квест уже живёт на сайте
   (`src/app/guide/GamepassCheck.tsx`): проверка ника, разбор плана, экран
   выбора способа, ветка ключа. В ботах он был другим — пять текстовых веток,
   один пасс на заказ и ни слова про ключ, — и покупатель, начав в боте и
   продолжив на сайте, видел РАЗНЫЕ требования к одному и тому же заказу.

   Здесь только СЛОВА и КНОПКИ, без ввода-вывода: что показать, решает разбор
   плана (`gamepass-plan.ts`), а как показать — бот. TG рисует HTML и inline-
   клавиатуру, VK — тот же текст без тегов и свои payload-кнопки. Вид общий с
   остальными сообщениями (`screen-look.ts`): коротко, шаги цифрами, главная
   кнопка зелёная, подробности свёрнуты.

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
import {
  KEY_FORM_BUTTON, KEY_FORM_COPY, KEY_FORM_URL, KEY_PICTURES_BUTTON, KEY_SAFE_LINE, KEY_SHORT_URL,
  keyCreateShortSteps, keyDoLine, keyHelpFold, keyHtml, keyNumbered, keyRights, KEY_RIGHTS_FOLD, scopeHelp,
} from "./key-steps";
import { GAME_LINK_HOWTO, KEY_RECHECK_LABEL } from "./gamepass-create-messages";
import { isWbCardCode } from "./order-code";
import { nf, plainText, stepLines, type ScreenFold, type ScreenLook, type ScreenTone } from "./screen-look";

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

/** Подпись кнопки `QUEST.passid` — одна на все экраны, карточку заказа и закреп. */
export const HAVE_PASS_LABEL = "🔢 Уже есть геймпасс";

type QuestActionId = typeof QUEST[keyof typeof QUEST];

export interface QuestButton {
  /** `url` рисуется ссылкой, `copy` — «скопировать», остальное — кнопкой действия. */
  id: QuestActionId | "url" | "copy";
  label: string;
  url?: string;
  /** Что кладём в буфер (TG). В ВК такой кнопки нет — `withoutCopyButtons`. */
  copy?: string;
  /** Цвет: главная кнопка экрана — зелёная (`positive`), запасные — `secondary`. */
  tone?: ScreenTone;
}

export interface QuestScreen extends ScreenLook {
  /** Ряды кнопок: внешний массив — ряды, внутренний — кнопки в ряду. */
  rows: QuestButton[][];
  /**
   * Маленькая картинка над текстом (аватар аккаунта) — превью ссылки, только
   * TG. Большая, из наших, — `picture`: она заменяет превью.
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

/** Имя пасса пишет сам человек — в HTML оно идёт экранированным. */
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export { plainText };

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
  /* У прямого заказа кода WB нет: приходит пустая строка или внутренний код. С
     ним в `code=` ссылка вела бы в коридор WB, который просит настоящий код. */
  const base = isWbCardCode(wbCode)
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

/** «✅ Нашли аккаунт Lisa_2015, создан в 2024 году». */
function accountLine(nick: string, account?: AccountFacts | null): string {
  const year = yearOf(account?.created);
  return `✅ <b>Нашли аккаунт ${nick}</b>${year ? `, создан в ${year} году` : ""}`;
}

/** Один пасс, который берём дважды, — это один пасс в продаже. */
const passesForSale = (owned: OwnedPass[]): OwnedPass[] =>
  [...new Map(owned.filter((p) => p.isForSale !== false && p.price > 0).map((p) => [p.gamepassId, p])).values()];

/**
 * Чего не хватает — одной фразой и сразу с концом «сделаем за вас». Что именно
 * нашли на аккаунте, говорим здесь же: списком галочек (13.12.2026) это
 * занимало полэкрана. Состав набора не расписываем (владелец 14.12.2026), но
 * недостающую цену называем — такой геймпасс можно прислать и готовым.
 */
function needText(opts: { amount: number; plan: CheckPlan; owned: OwnedPass[]; gamesVisibility?: GamesVisibility | null }): string {
  const { amount, plan, owned, gamesVisibility } = opts;
  const sum = `<b>${nf(amount)} R$</b>`;
  if (plan.kind === "build") {
    const mine = plan.parts.length > 1 ? "Ваши геймпассы закрывают" : "Ваш геймпасс закрывает";
    return `${mine} <b>${nf(coveredRobux(plan))} R$</b> из ${nf(amount)}. Не хватает ещё одного, за <b>${plan.create.price} R$</b> — сделаем его за вас.`;
  }
  const many = createTargetsFor(amount).length > 1;
  if (gamesVisibility === "hidden") return `Игры скрыты настройками Roblox, это не помеха: ${passWord(many ? 2 : 1)} на ${sum} сделаем за вас.`;
  if (gamesVisibility === "none") return `Игры и ${many ? "геймпассов" : "геймпасса"} на ${sum} пока нет, для нового аккаунта это нормально. Сделаем всё за вас.`;
  const other = passesForSale(owned);
  if (other.length > 0) return `В продаже есть ${passWord(other.length)} за ${priceList(other)}, а ${many ? "нужны" : "нужен"} на ${sum}. Сделаем за вас.`;
  return `${many ? "Геймпассов" : "Геймпасса"} на ${sum} пока нет — сделаем за вас.`;
}

/** Что нашли и чего не хватает — верх карточки аккаунта, общий с прямым заказом (`direct-plan.ts`). */
export function accountNeedLines(opts: {
  nick: string; amount: number; plan: CheckPlan; owned: OwnedPass[];
  gamesVisibility?: GamesVisibility | null; account?: AccountFacts | null; keyEnabled: boolean;
}): string[] {
  const { amount, plan } = opts;
  const head = [accountLine(opts.nick, opts.account), ""];
  if (opts.keyEnabled) return [...head, needText(opts)];
  // Ключ выключен флагом: создаёт сам покупатель — только недостающее.
  const create = targetsToCreate(plan);
  const [first] = create;
  return [
    ...head,
    plan.kind === "empty" ? emptyQuestLine(opts.gamesVisibility) : `Ваш геймпасс закрывает <b>${nf(coveredRobux(plan))} R$</b> из ${nf(amount)}.`,
    create.length > 1
      ? `👉 Нужны геймпассы за <b>${pricesList(create)} R$</b> — вместе ровно ${nf(amount)} R$.`
      : `👉 Нужен ${plan.kind === "empty" ? "геймпасс" : "ещё один геймпасс"} за <b>${nf(first?.price ?? 0)} R$</b> — с него придёт ${nf(first?.amount ?? 0)} R$.`,
  ];
}

/** «геймпасс» / «геймпассы» — по числу частей. */
const passWord = (count: number): string => (count > 1 ? "геймпассы" : "геймпасс");

/** Что создать руками — цены всех частей: «2 143 и 715 R$». */
function pricesList(targets: readonly CreateTarget[]): string {
  const prices = targets.map((t) => nf(t.price));
  return prices.length > 1 ? `${prices.slice(0, -1).join(", ")} и ${prices[prices.length - 1]}` : prices[0] ?? "0";
}

/** Сайт сразу открывает шаги руками, а не ссылку на форму (`KeyCreate.tsx`). */
const IN_APP = "&how=app";
/** Что сделать с формой ключа и почему это безопасно; сами шаги — на картинке `keySteps` и в цитате. */
const keyDoLines = (opts: { retry?: boolean } = {}): string[] => [keyHtml(keyDoLine(opts)), "", KEY_SAFE_LINE];
/** Кадры приложения Roblox — прямо в чат (`key-album.ts`): форма не открылась или забыт пароль. */
const albumButton: QuestButton = { id: QUEST.keyAlbum, label: KEY_PICTURES_BUTTON, tone: "secondary" };
/** Открыть форму; забрать ссылку в браузер, где вход в Roblox уже выполнен; сделать руками. */
export const keyFormRows = (): QuestButton[][] => [
  [{ id: "url", label: KEY_FORM_BUTTON, url: KEY_FORM_URL, tone: "positive" }],
  [{ id: "copy", label: KEY_FORM_COPY, copy: KEY_FORM_URL }, albumButton],
];

/** ВК не умеет «скопировать» кнопкой: короткий адрес формы стоит в тексте. */
export function withoutCopyButtons(screen: QuestScreen): QuestScreen {
  if (!screen.rows.some((row) => row.some((b) => b.copy))) return screen;
  const said = (screen.folds ?? []).some((fold) => fold.short?.includes(KEY_SHORT_URL));
  return {
    ...screen,
    text: said ? screen.text : `${screen.text}\n\n📋 Форма для своего браузера: ${KEY_SHORT_URL}`,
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
      "🔑 <b>Сделаем всё за вас</b>",
      "",
      "Разбираться в геймпассах не нужно: пришлите один ключ из Roblox, остальное на нас. Это минута с телефона, и только один раз.",
      "",
      ...keyDoLines(),
    ].join("\n"),
    folds: [keyHelpFold({ full: true })],
    picture: "keySteps",
    rows: [
      ...keyFormRows(),
      [{ id: "url", label: "🎟 Код Robux — без геймпасса", url: "https://robloxbank.ru/#codes" }],
    ],
  };
}

/** Форма не открылась: пять шагов руками — следом за альбомом кадров (`key-album.ts`). */
export function keyManualScreen(order: { wbCode?: string; nick?: string } = {}): QuestScreen {
  const site = order.wbCode ? guideUrlFor(order.wbCode, order.nick, "key") : KEY_GUIDE_URL;
  return {
    text: [
      "📸 <b>Ключ в приложении Roblox</b>",
      "",
      ...stepLines(keyCreateShortSteps().map(keyHtml)),
      "",
      "💡 В готовой форме всё это уже отмечено — она открывается зелёной кнопкой.",
    ].join("\n"),
    folds: [KEY_RIGHTS_FOLD],
    rows: [
      [{ id: "url", label: "🔑 Готовая форма — проще", url: KEY_FORM_URL, tone: "positive" }],
      [{ id: "url", label: "🌐 Эти шаги на сайте", url: `${site}${IN_APP}` }],
    ],
  };
}

/** Слово «ключ» в чате — показать шаги ключа (ВК; в TG — `?start=key`). */
export const isKeyWord = (text: string): boolean => /^(🔑\s*)?ключ[.!]?$/i.test(text.trim());

/**
 * Карточка «Нашли аккаунт» (13.12.2026, владелец: «получили ник, проверили что
 * есть и чего нет, запросили ключ, сами проверили, сделали, уведомили клиента»;
 * коротко и с картинкой — с 27.12.2026).
 *
 * • Подходит то, что уже выставлено, — что берём и «Подтвердить» (ник мог быть
 *   чужим: подтверждение — защита от выкупа не на тот аккаунт).
 * • Не подходит — чего не хватает и ключ прямо здесь, тремя шагами. Ключ —
 *   одна дверь; «сделаю сам» и «уже есть» — мелкими кнопками ниже.
 * • Ключ от этого аккаунта уже у нас — бот создаёт сам, без кнопки.
 *
 * Называем ТОЛЬКО реально найденное (правка сайта от 06.09.2026: строка «пасс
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
  /** Все пассы в продаже, найденные по нику. */
  owned?: OwnedPass[];
  account?: AccountFacts | null;
}): QuestScreen {
  const { amount, nick, plan, keyEnabled, wbCode, gamesVisibility, storedKey = false, account } = opts;
  const parts = plan.kind === "empty" ? [] : plan.parts;
  const owned = opts.owned ?? parts.map((p) => ({ gamepassId: p.gamepassId, name: p.name, price: p.price, isForSale: true }));
  const previewUrl = account?.avatarUrl ?? undefined;
  const nickRow: QuestButton[] = [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" }];

  if (planIsReady(plan)) {
    const year = yearOf(account?.created);
    const what = parts.length > 1
      ? [
        `Заказ на <b>${nf(amount)} R$</b> соберём из ваших геймпассов:`,
        ...parts.map((part, i) => `${i + 1}. «${esc(part.name)}» за ${nf(part.price)} R$ → <b>${nf(part.amount)} R$</b> на руки${part.repeat ? " · он же, купим ещё раз" : ""}`),
      ]
      : [`Берём ваш геймпасс «${esc(parts[0].name)}» за ${nf(parts[0].price)} R$ — на руки придёт <b>${nf(amount)} R$</b>.`];
    return {
      text: [
        "🎉 <b>Всё готово, создавать ничего не нужно</b>",
        "",
        ...what,
        "",
        `👤 Аккаунт <b>${nick}</b>${year ? `, создан в ${year} году,` : ""} ваш? Подтвердите — и заказ встанет в очередь на выкуп.`,
      ].join("\n"),
      rows: [
        [{ id: QUEST.confirm, label: "✅ Да, подтвердить заказ", tone: "positive" }],
        [{ id: QUEST.nick, label: "✏️ Это не мой аккаунт", tone: "secondary" }],
      ],
      previewUrl,
    };
  }

  if (keyEnabled && storedKey) {
    return {
      text: [
        "✨ <b>Вам ничего делать не нужно</b>",
        "",
        `Ключ от аккаунта <b>${nick}</b> уже у нас — ${passWord(createTargetsFor(amount).length)} на <b>${nf(amount)} R$</b> создаём сами. Это минута: напишем, когда будет готово.`,
      ].join("\n"),
      rows: [[{ id: QUEST.nick, label: "✏️ Это не мой аккаунт", tone: "secondary" }]],
      previewUrl,
    };
  }

  if (keyEnabled) {
    return {
      text: [
        accountLine(nick, account),
        "",
        `${needText({ amount, plan, owned, gamesVisibility })} Нужен только ключ из Roblox.`,
        "",
        ...keyDoLines(),
        ...(plan.kind === "build" ? ["", `Геймпасс за ${plan.create.price} R$ уже есть? Пришлите ссылку или номер.`] : []),
      ].join("\n"),
      folds: [keyHelpFold()],
      picture: "keySteps",
      rows: [
        ...keyFormRows(),
        [
          { id: "url", label: "📖 Сделаю сам", url: guideUrlFor(wbCode, nick) },
          { id: QUEST.passid, label: "🔢 Уже есть", tone: "secondary" },
        ],
        nickRow,
      ],
      previewUrl,
    };
  }

  // Метод по ключу выключен флагом: создаёт сам покупатель.
  return {
    text: accountNeedLines({ nick, amount, plan, owned, gamesVisibility, account, keyEnabled }).join("\n"),
    rows: [
      [{ id: QUEST.fork, label: "➡️ Выбрать, как это сделать", tone: "positive" }],
      [{ id: "url", label: "📖 Инструкция", url: guideUrlFor(wbCode, nick) }, ...nickRow],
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
  account?: AccountFacts | null;
  keyEnabled: boolean;
}): string[] {
  const { nick, amount, plan, account, keyEnabled } = opts;
  const head = accountLine(nick, account);
  if (planIsReady(plan)) return [head, "Подходящий геймпасс уже есть — останется подтвердить заказ."];
  // По ключу делаем сами — без состава набора (владелец 14.12.2026).
  if (keyEnabled) return [head, `Геймпасс на <b>${nf(amount)} R$</b> сделаем за вас.`];
  const targets = targetsToCreate(plan);
  return [head, `${targets.length > 1 ? "Нужны геймпассы" : "Нужен геймпасс"} за <b>${pricesList(targets)} R$</b> — после подписки покажем, как сделать.`];
}

/**
 * Пустой результат — три разных положения. Закрытая игра — не «пасса нет»:
 * по нику мы её не видим, а по номеру находим любой пасс.
 */
function emptyQuestLine(visibility?: GamesVisibility | null): string {
  if (visibility === "hidden") return "Игры скрыты настройками Roblox, это не помеха. Геймпасс уже есть — подойдёт его номер или ссылка.";
  if (visibility === "none") return "Игры и геймпасса пока нет, для нового аккаунта это нормально. Робуксы отправляем через геймпасс: покупаем его, и Roblox зачисляет их вам.";
  return "Робуксы отправляем через геймпасс: покупаем его, и Roblox зачисляет их на ваш аккаунт. Подходящего пока нет.";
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
  const need = many ? `Нужны ${passCountText(targets.length)}: за <b>${pricesList(targets)} R$</b>` : `Нужен один, за <b>${targets[0]?.price ?? 0} R$</b>`;

  /* Порядок путей задан владельцем 08.09.2026 и обратен прежнему: сначала ключ,
     потом ручная инструкция, и только потом «пасс уже есть». Раньше первым
     везде стоял «создам сам» — самый долгий путь предлагался как основной, а
     самый быстрый прятался вторым и читался как экзотика. */
  const text = [
    `🧩 <b>Как сделаем ${passWord(targets.length)}?</b>`,
    `${need}. Результат одинаковый — выберите, как удобнее:`,
    "",
    ...(keyEnabled && storedKey ? ["✨ <b>Создать за меня</b> — ключ уже у нас, от вас ничего не нужно"]
      : keyEnabled ? ["🔑 <b>Сделайте за меня</b> — пришлёте ключ из Roblox, остальное на нас. Минута, и только один раз"]
      : []),
    "📖 <b>Сделаю сам</b> — проведём по шагам с картинками, 3–5 минут",
    "🔢 <b>Уже есть</b> — пришлёте ссылку или номер, найдём даже скрытый",
    ...(keyEnabled ? ["", "💡 Не знаете, что выбрать, — жмите зелёную."] : []),
  ].join("\n");

  const guide: QuestButton = { id: "url", label: "📖 Сделаю сам", url: guideUrlFor(wbCode, nick) };
  const have: QuestButton = { id: QUEST.passid, label: "🔢 Уже есть", tone: "secondary" };
  const rows: QuestButton[][] = [];
  if (keyEnabled && storedKey) {
    // Ключ уже привязан в кабинете — человеку не за чем идти в Roblox вообще.
    rows.push([{ id: QUEST.keyStored, label: `✨ Создать за меня — ${many ? (targets.length === 2 ? "оба пасса" : "все пассы") : "пасс"}`, tone: "positive" }]);
  } else if (keyEnabled) {
    rows.push([{ id: QUEST.key, label: "🔑 Сделайте за меня", tone: "positive" }]);
  }
  rows.push([guide, have]);
  if (!storedKey) rows.push([{ id: QUEST.recheck, label: "🔄 Готово — проверить", tone: "secondary" }]);

  return { text, rows };
}

/* ── 3. Ветка ключа ────────────────────────────────────────────────────── */

/** Экран «Сделайте за меня»: шаги ключа, что он умеет и где чаще спотыкаются. */
export function questKeyScreen(opts: {
  targets: CreateTarget[];
  /** Куда ведёт «другой способ». По умолчанию — развилка квеста WB; прямой
   *  заказ подставляет свою кнопку, иначе человек уходит в чужой флоу. */
  backTo?: string;
}): QuestScreen {
  const { targets, backTo } = opts;
  const total = targets.reduce((acc, t) => acc + t.amount, 0);
  return {
    text: [
      `🔑 <b>Сделаем ${passWord(targets.length)} на ${nf(total)} R$ за вас</b>`,
      "",
      "Нужен только ключ из Roblox. Это минута с телефона, и только один раз.",
      "",
      ...keyDoLines(),
    ].join("\n"),
    folds: [keyHelpFold({ full: true })],
    picture: "keySteps",
    rows: [
      ...keyFormRows(),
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

/** Права ключа галочками. Пусто — Roblox списком не ответил или всё на месте. */
export function keyRightsLines(scopes: string[] | null | undefined): string[] {
  return keyRights(scopes).map((r) =>
    `${r.ok ? "✓" : "✗"} <code>${r.right}</code>${r.instead ? ` — стоит <code>${r.instead}</code>` : ""}`);
}

/** Почему понадобилась ещё одна галочка — если дело в игре, а не в ключе. */
const GAME_REASON: Record<string, string> = {
  no_universe: "Игры на аккаунте пока нет — создадим и её, но ключу нужно разрешение. ",
  games_hidden: "Игры аккаунта скрыты — создадим свою, но ключу нужно разрешение. ",
};

/** Слова с экрана Roblox — жирным: их ищут глазами. Тексты общие с сайтом, поэтому сами без разметки. */
const ROBLOX_NAMES = /Copy Key To Clipboard|Creator Hub → Creations/g;

/**
 * Отказ по ключу. Формулировки — общие с сайтом
 * (`gamepass-create-messages.ts`), здесь только кнопки под чат.
 */
export function questKeyFailScreen(opts: {
  verdict: { title: string; text: string; retry: boolean; icon?: string; needsGameLink?: boolean; placeHelp?: string; fixScope?: string; done?: boolean; switchTo?: string; saved?: boolean };
  wbCode: string;
  /** Права ключа по introspect (`AutocreateOutcome.keyScopes`) — для галочек. */
  scopes?: string[] | null;
  /** Прямой заказ: кода нет, поэтому кнопки «другой ключ», «проверить» и «назад» — свои. */
  direct?: { key: string; retry: string; back: string };
}): QuestScreen {
  const { verdict, wbCode, scopes, direct } = opts;
  const storedId = (direct?.retry ?? QUEST.keyStored) as QuestActionId;
  const newKeyId = (direct?.key ?? QUEST.keyRetry) as QuestActionId;
  const back: QuestButton = { id: (direct?.back ?? QUEST.fork) as QuestActionId, label: "↩️ Другой способ", tone: "secondary" };
  // Повторить можно только сохранённый ключ, и кнопке нужен заказ — с кодом или прямой.
  const canRetry = Boolean(verdict.saved && (wbCode || direct));
  const rows: QuestButton[][] = [];
  // Ключ принят и отложен, сбой на стороне Roblox (11.12.2026): клиенту делать
  // нечего — ни «ещё раз», ни «другой ключ», ни инструкции.
  if (verdict.done) {
    return { text: [`✅ <b>${verdict.title}</b>`, "", verdict.text].join("\n"), rows };
  }
  // Не хватает прав: первым — новый ключ в готовой форме, там всё отмечено.
  // Прежний ключ сохранён, его проверит и воркер (`runFreshKeyWatch`), и кнопка.
  const fix = verdict.placeHelp ?? verdict.fixScope;
  if (fix) {
    const help = scopeHelp(fix, "вы", scopes);
    const after = !canRetry ? "Сохранили — пришлите ключ сюда ещё раз."
      // Прямой заказ ещё не оформлен: воркеру нечего к нему привязать.
      : direct ? `Сохранили — жмите «${KEY_RECHECK_LABEL}».`
      : `Сохранили — жмите «${KEY_RECHECK_LABEL}» или подождите пару минут: увидим сами и напишем.`;
    const folds: ScreenFold[] = [{
      title: "🛠 Или поправьте этот же ключ",
      lines: [...keyRightsLines(scopes), ...keyNumbered(help.short, keyHtml), after],
      short: `🛠 Хотите поправить этот же ключ — «${KEY_PICTURES_BUTTON}» покажет, где ${help.count > 1 ? "галочки" : "галочка"}.`,
    }];
    if (verdict.placeHelp) {
      folds.push({
        title: "🎮 Игра уже есть?",
        lines: [verdict.placeHelp === "games_hidden" ? `Пришлите ссылку на неё: ${GAME_LINK_HOWTO}` : "Пришлите сюда ссылку на неё — возьмём вашу."],
        short: "🎮 Игра уже есть? Пришлите ссылку на неё.",
      });
    }
    rows.push(...keyFormRows());
    rows.push([...(canRetry ? [{ id: storedId, label: KEY_RECHECK_LABEL, tone: "secondary" as const }] : []), back]);
    return {
      text: [
        `🔧 <b>${help.count > 1 ? "Ключу не хватает двух галочек" : "Ключ почти готов — не хватает одной галочки"}</b>`,
        "",
        `${GAME_REASON[verdict.placeHelp ?? ""] ?? ""}Проще сделать новый ключ: в нашей форме всё уже отмечено.`,
        "",
        ...keyDoLines({ retry: true }),
      ].join("\n"),
      folds,
      picture: "keySteps",
      rows,
    };
  }
  // Ключ с другого аккаунта: одна кнопка — и заказ уходит на владельца ключа.
  if (verdict.switchTo) {
    rows.push([{ id: QUEST.keyOwner, label: `✅ Да, робуксы на ${verdict.switchTo}`, tone: "positive" }]);
  }
  // Ключ годный, нужна только ссылка на игру: кнопка «другой ключ» спорила бы
  // с текстом, который прямо говорит «ключ вводить заново не нужно».
  if (!verdict.needsGameLink) {
    const tone = verdict.switchTo ? "secondary" as const : "positive" as const;
    if (verdict.retry && canRetry) {
      // Ключ у нас (сбой Roblox): повтор — им же, присылать не нужно.
      rows.push([{ id: storedId, label: "🔁 Попробовать ещё раз", tone }]);
    } else if (verdict.retry) {
      rows.push([{ id: newKeyId, label: "🔁 Попробовать ещё раз", tone }]);
    } else {
      rows.push([{ id: newKeyId, label: "🔑 Прислать другой ключ", tone }]);
    }
  }
  rows.push([albumButton, back]);

  // Ключ с другого аккаунта — вопрос, а не ошибка.
  const text = [`${verdict.switchTo ? "🔁" : verdict.icon ?? "🤔"} <b>${verdict.title}</b>`, "", verdict.text.replace(ROBLOX_NAMES, "<b>$&</b>")];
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
      `🤷 <b>Аккаунта ${opts.nick} на Roblox нет</b>`,
      "",
      "Скорее всего, опечатка. Скопируйте ник со страницы профиля и пришлите ещё раз.",
    ].join("\n"),
    rows: [
      [{ id: QUEST.nick, label: "✏️ Ввести ник ещё раз", tone: "positive" }],
      [
        { id: "url", label: "📖 Где взять ник", url: guideUrlFor(opts.wbCode) },
        { id: QUEST.passid, label: "🔢 Уже есть пасс", tone: "secondary" },
      ],
    ],
  };
}

