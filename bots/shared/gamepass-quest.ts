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
  targetsToCreate,
  type CheckPlan,
  type CreateTarget,
} from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";
import { placeGuideUrl, scopeHelp } from "./no-place";
import { keyExtraScope, keyPitch } from "./key-scopes";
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

/* ── 1. Результат проверки ─────────────────────────────────────────────── */

/**
 * Что мы нашли на аккаунте и что с этим делать.
 *
 * Список — ТОЛЬКО реально найденное (правка сайта от 06.09.2026: строка «пасс
 * на 2143 · создать» в списке найденного читалась как найденный пасс), а
 * недостающее вынесено в отдельный блок «что нужно сделать».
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
  /** Ключ на этот ник уже привязан — тогда первая кнопка создаёт пасс сразу. */
  storedKey?: boolean;
}): QuestScreen {
  const { amount, nick, plan, keyEnabled, wbCode, gamesVisibility, storedKey = false } = opts;
  const covered = coveredRobux(plan);
  const create = targetsToCreate(plan);
  const parts = plan.kind === "empty" ? [] : plan.parts;
  const ready = planIsReady(plan);

  const head: Record<CheckPlan["kind"], { k: string; h: string; s: string }> = {
    ready: {
      k: "✅ ВСЁ УЖЕ ГОТОВО",
      h: "Создавать ничего не нужно",
      s: "У вас уже выставлены геймпассы с нужными ценами — мы подставили их сами.",
    },
    assembled: {
      k: "🧩 СОБРАЛИ ИЗ ВАШИХ",
      h: "Создавать ничего не нужно",
      s: `Ваши геймпассы складываются ровно в <b>${nf(amount)} R$</b> без остатка. Один из них выкупим несколько раз — покупки идут с разных аккаунтов, вам делать ничего не надо.`,
    },
    build: {
      k: "➕ БЕРЁМ ВАШ И ДОБАВЛЯЕМ",
      h: "Ваш геймпасс подходит — нужен ещё один",
      s: `Ваш закрывает <b>${nf(covered)} R$</b> из ${nf(amount)}. Ровно этим не добрать, поэтому под остаток нужен ещё один геймпасс.`,
    },
    empty: emptyQuestHead(gamesVisibility),
  };
  const h = head[plan.kind];

  const lines: string[] = [
    `${h.k}`,
    "",
    `<b>${h.h}</b>`,
    h.s,
    "",
    `👤 Аккаунт: <b>${nick}</b> — робуксы придут на него.`,
  ];

  if (parts.length > 0) {
    lines.push("", parts.length > 1 ? "🧩 Заказ соберём так:" : "🎯 Берём ваш геймпасс:");
    parts.forEach((part, i) => {
      const repeat = part.repeat ? " · тот же пасс, купим с другого аккаунта" : "";
      lines.push(`${i + 1}. «${part.name}» · <b>${part.price} R$</b> → ${nf(part.amount)} R$ на руки${repeat}`);
    });
  }

  if (!ready && create.length > 0) {
    lines.push("", "⚠️ ЧТО НУЖНО СДЕЛАТЬ");
    if (create.length === 1) {
      lines.push(
        `Выставить ${parts.length > 0 ? "ещё один геймпасс" : "один геймпасс"} ценой <b>${create[0].price} R$</b>`,
        parts.length > 0
          ? `Он закроет недостающие <b>${nf(create[0].amount)} R$</b>.`
          : `С него придёт <b>${nf(create[0].amount)} R$</b>.`,
      );
    } else {
      lines.push(
        `Нужны два геймпасса: <b>${create[0].price} R$</b> и <b>${create[1].price} R$</b>.`,
        `С них придёт ${nf(create[0].amount)} R$ и ${nf(create[1].amount)} R$ — вместе ровно <b>${nf(amount)} R$</b>.`,
        "Два вместо одного дорогого: так заказ выкупается быстрее, а сумма та же.",
      );
    }
  }

  if (ready) lines.push("", `💰 Итого на руки: <b>${nf(amount)} R$</b>`);

  const rows: QuestButton[][] = ready
    ? [
        [{ id: QUEST.confirm, label: "✅ Подтвердить заказ", tone: "positive" }],
        [{ id: QUEST.nick, label: "✏️ Это не мои пассы", tone: "secondary" }],
      ]
    : keyEnabled
      // Ключ — основной путь (13.11.2026): одна кнопка вместо экрана выбора.
      // По ключу находим игру сами (и скрытую), создаём пасс нужной цены и
      // ставим в продажу. Остальные способы — за «Другие способы».
      ? [
          [storedKey
            ? { id: QUEST.keyStored, label: `✨ Создать за меня — ${create.length > 1 ? "оба пасса" : "пасс"}`, tone: "positive" }
            : { id: QUEST.key, label: "🔑 Сделайте за меня", tone: "positive" }],
          [{ id: QUEST.fork, label: "Другие способы", tone: "secondary" }],
          [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" }],
        ]
      : [
          [{ id: QUEST.fork, label: "➡️ Выбрать, как это сделать", tone: "positive" }],
          [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" }],
        ];

  if (!ready && keyEnabled) {
    lines.push(
      "",
      storedKey
        ? "✨ Ключ от вашего аккаунта уже у нас — жмите первую кнопку, через минуту всё будет готово."
        : `🔑 <b>Быстрее всего — сделаем за вас.</b> ${keyPitch(gamesVisibility, "вы")}`,
    );
  } else if (!ready) {
    lines.push("", "Способа два — выберите любой, результат одинаковый.");
    rows.splice(1, 0, [{ id: "url", label: "📖 Инструкция", url: guideUrlFor(wbCode, nick) }]);
  }

  return { text: lines.join("\n"), rows };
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
  /**
   * Кто убирает сообщение с ключом из переписки. В личном чате Telegram бот
   * удаляет входящее сам; сообщество ВК чужие сообщения удалять не умеет, и
   * обещать это там нельзя — попросим человека.
   */
  deleteBy?: "bot" | "user";
  /** Куда ведёт «другой способ». По умолчанию — развилка квеста WB; прямой
   *  заказ подставляет свою кнопку, иначе человек уходит в чужой флоу. */
  backTo?: string;
  /** Что показала проверка ника — от неё зависит второе право ключа (`key-scopes.ts`). */
  gamesVisibility?: GamesVisibility | null;
}): QuestScreen {
  const { targets, wbCode, nick, withPhotos = false, platform = "mobile", deleteBy = "bot", backTo } = opts;
  const extra = keyExtraScope(opts.gamesVisibility);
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
    "4. В поле <b>Select API System</b> напишите <code>pass</code> → выберите <b>game-passes</b> (соседний <b>legacy</b>-game-passes не подойдёт)",
    // Самое неочевидное место: права НЕ появляются сами. Ниже возникает блок
    // с названием системы, и рядом — пустая рамка со стрелочкой; пока в неё не
    // добавили обе операции, ключ не умеет ничего. Приёмка владельца 07.09.2026.
    `5. ${platform === "pc"
      ? "Ниже появится блок <b>game-passes</b>, а <b>справа от названия</b> — пустая рамка со стрелочкой ▾"
      : "Ниже появится блок <b>game-passes</b>, а <b>под названием</b> (ниже ползунка) — пустая рамка со стрелочкой ▾"}. Нажмите на неё и отметьте <b>обе</b> строки: <code>game-pass:read</code> и <code>game-pass:write</code>. Готово выглядит так: в рамке лежат две плашки. Пустая рамка = прав нет, пасс не создастся`,
    // Второе право — по проверке ника (11.12.2026, `key-scopes.ts`): игры видны —
    // не просим ничего; скрыты — inventory read; игры нет — universe:write.
    ...(extra === "inventory" ? [
      "6. <b>Второе право — ваша игра скрыта, без него мы её не найдём:</b> снова нажмите поле <b>Select API System</b> (то же, где выбирали game-passes) → напишите <code>inventory</code> → выберите <b>user.inventory-item</b> → в его пустой рамке ▾ отметьте <code>user.inventory-item:read</code>",
      "   ✅ <b>Проверьте себя:</b> два блока. В <b>game-passes</b> две плашки (read и write), в <b>user.inventory-item</b> одна (read)",
    ] : extra === "universe" ? [
      "6. <b>Второе право — игры у вас ещё нет, создадим её сами:</b> снова нажмите поле <b>Select API System</b> (то же, где выбирали game-passes) → напишите <code>universe</code> → выберите <b>universe</b> → в его пустой рамке ▾ отметьте <code>universe:write</code>",
      "   ✅ <b>Проверьте себя:</b> два блока. В <b>game-passes</b> две плашки (read и write), в <b>universe</b> одна (write)",
    ] : [
      "   ✅ <b>Проверьте себя:</b> в рамке <b>game-passes</b> две плашки — read и write. Больше ничего добавлять не нужно",
    ]),
    `${extra === "none" ? 6 : 7}. <b>Save &amp; Generate Key</b> → галочка <b>I understand the security risks</b> → <b>Copy Key To Clipboard</b>`,
    "",
    `Пришлите ключ следующим сообщением — создадим ${many ? `два пасса на <b>${prices.join(" и ")} R$</b>` : `пасс на <b>${prices[0] ?? 0} R$</b>`} и сразу поставим в продажу.`,
    "",
    deleteBy === "bot"
      ? "🔒 Сообщение с ключом удалим из переписки сразу, как прочитаем. Сам ключ храним зашифрованным — чтобы поправить геймпасс без вас; доступа к аккаунту он не даёт."
      : "🔒 Своё сообщение с ключом удалите сразу, как я отвечу, — ВКонтакте чужие сообщения я стирать не умею. Сам ключ храним зашифрованным; доступа к аккаунту он не даёт.",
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

/** Ключ принят, пассы создаются. */
export function questKeyWorkingText(prices: number[]): string {
  return prices.length > 1
    ? `🔑 Ключ принят. Создаём два геймпасса — на ${prices.join(" и ")} R$…`
    : `🔑 Ключ принят. Создаём геймпасс на ${prices[0]} R$…`;
}

/**
 * Отказ по ключу. Формулировки — общие с сайтом
 * (`gamepass-create-messages.ts`), здесь только кнопки под чат.
 */
export function questKeyFailScreen(opts: {
  verdict: { title: string; text: string; retry: boolean; needsGameLink?: boolean; placeHelp?: string; done?: boolean; switchTo?: string; saved?: boolean };
  wbCode: string;
  nick?: string;
}): QuestScreen {
  const { verdict, wbCode, nick } = opts;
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
  // Игры нет или не видно (11.12.2026, сверка инструкции): одно сообщение.
  // Главное — одно право тому же ключу (можно с телефона); ключ сохранён —
  // кнопка «добавил» повторяет его сразу. Studio (нужен компьютер) — запасной.
  // Раньше шли три сообщения: этот экран с «Скачать Studio» первой кнопкой,
  // альбом кадров Studio и только потом шаги с universe:write.
  if (verdict.placeHelp) {
    const hidden = verdict.placeHelp === "games_hidden";
    const help = scopeHelp(verdict.placeHelp, "вы");
    // Кнопка повтора — только по сохранённому ключу заказа: без кода заказа
    // (прямой заказ) её обработчику не на что опереться.
    const canRetry = Boolean(verdict.saved && wbCode);
    const placeRows: QuestButton[][] = [];
    if (canRetry) placeRows.push([{ id: QUEST.keyStored, label: "✅ Право добавил — создать", tone: "positive" }]);
    placeRows.push(hidden
      ? [{ id: "url", label: "📖 Создам пасс сам (инструкция)", url: guideUrlFor(wbCode, nick) }]
      : [{ id: "url", label: "🖥 Создам игру сам в Studio (нужен компьютер)", url: placeGuideUrl(wbCode, nick) }]);
    placeRows.push([{ id: QUEST.fork, label: "↩️ Другой способ", tone: "secondary" }]);
    const text = [
      hidden ? `🙈 <b>${verdict.title}</b>` : "🆕 <b>У аккаунта ещё нет игры</b>",
      "",
      hidden
        ? `Игры этого аккаунта скрыты настройками приватности, и ключ их не видит. ${help.lead}`
        : `Геймпасс живёт внутри игры. ${help.lead}`,
      ...help.steps.map((step, i) => `${i + 1}. ${step}`),
      ...(help.alt ? ["", help.alt] : []),
      "",
      canRetry
        ? "Ключ уже у нас — присылать его заново не нужно. Добавили право — жмите «✅ Право добавил — создать»."
        : "Добавили право — пришлите этот же ключ сюда ещё раз.",
      "",
      hidden
        ? `Или проще — пришлите ссылку на игру: ${GAME_LINK_HOWTO}`
        : "Игра всё-таки есть? Пришлите ссылку на неё сюда.",
    ];
    return { text: text.join("\n"), rows: placeRows };
  }
  // Ключ годный, нужна только ссылка на игру: кнопка «другой ключ» спорила бы
  // с текстом, который прямо говорит «ключ вводить заново не нужно».
  if (!verdict.needsGameLink) {
    if (verdict.retry) {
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

