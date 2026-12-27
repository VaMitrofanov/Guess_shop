/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Как сделать ключ и как его поправить — одни слова на все каналы.

   Отсюда берут шаги боты TG и ВК (`gamepass-quest.ts`), чат WB и поддержка
   (`wb-chat-key.ts`, `key-no-order.ts`), сайт и кабинет (`KeyCreate.tsx`,
   `customer-roblox-key.tsx`) и база знаний ИИ (`pa-ai-support.ts`).

   Где люди спотыкались (12–25.12.2026, 130 человек): 42 отметили в блоке
   universe соседнее право с точкой, `universe.audience-restriction:write`, а мы
   отвечали «выбрана не та строка, нужна universe» — её они и выбирали; 28 не
   добавили второй блок вовсе. Поэтому второе право — отдельный шаг, оно
   названо целиком, а перед сохранением человек сверяет две плашки.
   Правка прав не меняет сам ключ: 22 из 44 дошли до конца тем же ключом.

   Разметка строк: **кнопка или поле Roblox**, `что ввести или отметить`.
   Модуль без зависимостей от Node — его читает и сайт.
   ───────────────────────────────────────────────────────────────────────── */

import { GAMEPASS_WRITE, KEY_SCOPES, UNIVERSE_WRITE, factsFromList, keyComplete, type KeyScopeFacts } from "./key-scopes";
import { stepLines, type ScreenFold } from "./screen-look";

export type KeyForm = "вы" | "ты";
export type KeyPlatform = "mobile" | "pc";

/* ── Разметка ──────────────────────────────────────────────────────────── */

const MARK_RE = /\*\*(.+?)\*\*|`(.+?)`/g;

/** Для ботов: HTML Telegram, теги для ВК снимает `plainText`. */
export function keyHtml(line: string): string {
  return line
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(MARK_RE, (_, bold?: string, code?: string) => (bold ? `<b>${bold}</b>` : `<code>${code}</code>`));
}

/** Для чатов без разметки: WB, поддержка, база знаний ИИ. */
export const keyPlain = (line: string): string => line.replace(MARK_RE, (_, bold?: string, code?: string) => bold ?? code ?? "");

/** Для сайта: куски строки по порядку. */
export function keyParts(line: string): { kind: "text" | "bold" | "code"; text: string }[] {
  return line.split(/(\*\*.+?\*\*|`.+?`)/).filter(Boolean).map((part) =>
    part.startsWith("**") ? { kind: "bold" as const, text: part.slice(2, -2) }
      : part.startsWith("`") ? { kind: "code" as const, text: part.slice(1, -1) }
      : { kind: "text" as const, text: part });
}

export const keyNumbered = (steps: readonly string[], render: (line: string) => string = keyPlain): string[] =>
  steps.map((step, i) => `${i + 1}. ${render(step)}`);

/* ── Права ─────────────────────────────────────────────────────────────── */

const verbs = (form: KeyForm) => (form === "вы"
  ? { press: "нажмите", type: "напишите", pick: "выберите", scroll: "пролистайте", open: "откройте", check: "Проверьте", save: "Сохраните", add: "Добавьте", send: "пришлите ключ сюда" }
  : { press: "нажми", type: "напиши", pick: "выбери", scroll: "пролистай", open: "открой", check: "Проверь", save: "Сохрани", add: "Добавь", send: "вставь ключ сюда" });

/** Пустая рамка с правами: на телефоне она под названием блока, на компьютере — справа. */
const frameAt = (platform: KeyPlatform): string => (platform === "pc" ? "справа от названия" : "под названием");

/**
 * Самое трудное место. Список в рамке universe — заголовки групп и под каждым
 * read/write (сверено с Creator Hub 25.12.2026). Первой идёт write под
 * `universe.audience-restriction` — её и отмечали; нужная — самая последняя.
 * Поиск знает только слова read и write: на право целиком отвечает «No options».
 */
const universeOperation = (form: KeyForm, platform: KeyPlatform): string => {
  const v = verbs(form);
  return `${v.press} рамку **▾** ${frameAt(platform)}, ${v.type} \`write\` и ${v.scroll} список до конца: нужна последняя строка **write**, под заголовком **universe** без точки. Должна появиться плашка \`${UNIVERSE_WRITE}\``;
};

const gamepassRight = (form: KeyForm, platform: KeyPlatform): string => {
  const v = verbs(form);
  return `**Select API System** → ${v.type} \`pass\` → ${v.pick} **game-passes**, не legacy-game-passes. Затем ${v.press} пустую рамку **▾** ${frameAt(platform)} → **write**. Должна появиться плашка \`${GAMEPASS_WRITE}\``;
};

const universeRight = (form: KeyForm, platform: KeyPlatform): string => {
  const v = verbs(form);
  return `**Select API System** → ${v.type} \`universe\` → ${v.pick} строку **universe**, не legacy-universes. Затем ${universeOperation(form, platform)}`;
};

/* ── Ссылка с готовыми правами ─────────────────────────────────────────── */

/**
 * Форма нового ключа, где оба права уже стоят (решение владельца 25.12.2026).
 * Одна на всех: ключ создаёт тот, кто вошёл в Roblox. Цель — «все игры» (`*`):
 * с пустой Roblox просит выбрать игру, а у новичка её нет. Звёздочка
 * закодирована — иначе её съедят разметка чатов и `plain`. Имя ключа ссылкой
 * не задать: форма читает только `prefill` и `scope`.
 */
export const KEY_FORM_URL = `https://create.roblox.com/dashboard/credentials?prefill=1${
  KEY_SCOPES.map(({ scope }) => `&scope=${scope.replace(":", "%3A%2A%3A")}`).join("")}`;
export const KEY_FORM_BUTTON = "🔑 Создать ключ в Roblox";
/** `where` для чатов без кнопок: ссылка стоит в самом сообщении. */
export const KEY_FORM_BY_TEXT = "нажмите ссылку или вставьте её в свой браузер";
export const KEY_FORM_COPY = "📋 Взять ссылку";
/** Тот же адрес коротко — для ВК, где «скопировать» кнопкой нельзя: `src/app/key/route.ts` ведёт на `KEY_FORM_URL`. */
export const KEY_SHORT_URL = "https://robloxbank.ru/key";

/**
 * Ключ по ссылке: права выбирать не нужно. `where` — чем открыть форму в этом
 * канале. Открывать там, где вход в Roblox уже выполнен: во встроенном браузере
 * Telegram и ВК его нет, и человек упирается в пароль (владелец 25.12.2026).
 */
export function keyLinkSteps(form: KeyForm = "вы", where = form === "вы"
  ? "нажмите кнопку ниже или скопируйте ссылку и вставьте в свой браузер"
  : "нажми кнопку ниже или скопируй ссылку и вставь в свой браузер"): string[] {
  const v = verbs(form);
  return [
    `${form === "вы" ? "Откройте" : "Открой"} форму **там, где вход в Roblox уже выполнен**: ${where}. Просит войти — ${form === "вы" ? "войдите" : "войди"} в аккаунт, куда нужны робуксы, и ${v.open} форму ещё раз`,
    `В поле **Name** ${form === "вы" ? "впишите" : "впиши"} \`1\` (такой ключ уже есть — \`2\`). Права уже стоят: \`${GAMEPASS_WRITE}\` и \`${UNIVERSE_WRITE}\``,
    `Синяя кнопка **Create** → галочка → **Copy Key To Clipboard** → ${v.send}`,
  ];
}

/* Почему ключ можно прислать. Только то, что правда: ключ мы храним, поэтому
   «ничего у нас не останется» не пишем. */
export const KEY_SAFE_TITLE = "🔒 Пароль и робуксы в безопасности";
export function keySafeLines(form: KeyForm = "вы"): string[] {
  const you = form === "вы";
  return [
    `Форма — на сайте самого Roblox, её можно заполнить и вручную. Мы позаботились о ${you ? "вас" : "тебе"} и заранее отметили два нужных права, чтобы не искать их в списках`,
    `Пароль ${you ? "вы вводите" : "ты вводишь"} только на сайте Roblox: мы его не видим и никогда не спросим`,
    "Ключ — как пропуск в одну комнату: работает только с играми и геймпассами. Потратить робуксы, купить что-то или войти в аккаунт с ним нельзя",
    `Ключ храним зашифрованным, чтобы следующий заказ сделать без ${you ? "вас" : "тебя"}. Удалить его можно в любой момент — в Roblox, в списке API Keys`,
  ];
}

/* ── Коротко, для сообщений ботов (27.12.2026) ─────────────────────────────
   Те же факты, что выше, но сообщение в чате — не инструкция: шаги показывает
   картинка `key-steps.jpg`, в тексте одна фраза, остальное свёрнуто
   (`screen-look.ts`). Фраза полная: картинка могла и не уйти. */

/** Кадры приложения Roblox — тем, у кого форма не открылась. */
export const KEY_PICTURES_BUTTON = "📸 По картинкам";
/** Что сделать — одной фразой. `retry` — ключ уже делали: имя «1» могло быть занято. */
export const keyDoLine = (opts: { retry?: boolean } = {}): string =>
  `👇 Откройте форму кнопкой «${KEY_FORM_BUTTON.replace(/^\S+ /, "")}», впишите имя **1**${opts.retry ? " (занято — **2**)" : ""}, нажмите **Create** и пришлите ключ сюда.`;
/** Те же номера, что на картинке. */
const FORM_STEPS = [
  "Впишите **1** в поле **Name** (не подошло — **2**), остальное уже заполнено",
  "Нажмите **Create** и подтвердите галочкой",
  "Нажмите **Copy Key To Clipboard** и вставьте ключ сюда",
];
const GAMEPASS_SHORT = "**Select API System** → `pass` → **game-passes** → рамка **▾** → **write**";
const UNIVERSE_SHORT = "**Select API System** → `universe` → **universe** → рамка **▾** → `write` → самая нижняя строка";
/** Пять шагов руками, следом за кадрами приложения: длинные слова — на картинках. */
export const keyCreateShortSteps = (): string[] => [
  "В приложении Roblox: **☰** слева вверху → внизу **Create**",
  "**Лупа** → `api` → **API Extensions** → **Create**. Имя — `1`",
  GAMEPASS_SHORT,
  `Ещё раз ${UNIVERSE_SHORT}`,
  "Синяя **Create** → галочка → **Copy Key To Clipboard** → пришлите ключ сюда",
];
export const KEY_RIGHTS_FOLD: ScreenFold = {
  title: "✅ Как проверить себя",
  lines: [
    `Перед синей кнопкой на экране стоят две плашки: <code>${GAMEPASS_WRITE}</code> и <code>${UNIVERSE_WRITE}</code>.`,
    "Похожие legacy-game-passes, legacy-universes и строки universe с точкой не подойдут.",
  ],
  short: `✅ Проверьте: на экране стоят две плашки — ${GAMEPASS_WRITE} и ${UNIVERSE_WRITE}.`,
};
/** Почему ключ можно прислать — одной строкой, видна всегда. */
export const KEY_SAFE_LINE = "🔒 Войти в аккаунт или потратить робуксы ключом нельзя.";
/**
 * Шаги словами и то, о чём спрашивают (13–27.12.2026), одной свёрнутой цитатой.
 * `full` — и про окно новых правил, и что потом с ключом: в карточке аккаунта
 * на это не хватает места (подпись к фото — 1024 знака).
 */
export const keyHelpFold = (opts: { full?: boolean } = {}): ScreenFold => ({
  title: "❓ По шагам и частые вопросы",
  lines: [
    ...stepLines(FORM_STEPS.map(keyHtml)),
    "• <b>Просит войти?</b> Войдите в аккаунт, куда нужны робуксы, и откройте форму ещё раз. Или откройте ссылку в браузере, где вы уже вошли.",
    `• <b>Забыли пароль?</b> «${KEY_PICTURES_BUTTON}» — ключ делается и в приложении Roblox.`,
    "• <b>Где вводить пароль?</b> Только на сайте Roblox, мы его не видим и не спросим.",
    ...(opts.full ? [
      "• <b>Окно Updated Agreements?</b> Новые правила Roblox, без Agree дальше не пустит. Аккаунт детский — решают родители.",
      "• <b>Что потом с ключом?</b> Храним зашифрованным для следующих заказов. Удалить можно в любой момент в Roblox, список API Keys.",
    ] : []),
  ],
  short: `❓ Просит войти? Откройте форму в браузере, где вы уже вошли в Roblox: ${KEY_SHORT_URL}`,
});

/** Форма не открылась: тот же ключ руками, в приложении Roblox. */
export const keyManualNote = (form: KeyForm): string =>
  `Форма не открылась или ${form === "вы" ? "не помните" : "не помнишь"} пароль — ${form === "вы" ? "сделайте" : "сделай"} ключ в приложении Roblox, ${form === "вы" ? "там вы уже вошли" : "там ты уже вошёл"}`;

/** Пять шагов нового ключа руками. */
export function keyCreateSteps(form: KeyForm = "вы", platform: KeyPlatform = "mobile"): string[] {
  const v = verbs(form);
  return [
    platform === "pc"
      ? `На roblox.com ${v.open} **Create** в верхнем меню`
      : `В приложении Roblox ${v.press} **☰** слева вверху → в самом низу **Create**`,
    `**Лупа** → ${v.type} \`api\` → **API Extensions** → синяя кнопка **Create** (или Create API Key). Имя — просто \`1\``,
    `Первое право. Раздел **Access Permissions**, поле ${gamepassRight(form, platform)}`,
    `Второе право. Снова поле ${universeRight(form, platform)}`,
    `${v.check}: на экране две плашки — \`${GAMEPASS_WRITE}\` и \`${UNIVERSE_WRITE}\`. Внизу синяя кнопка **Create** (или Save & Generate Key) → галочка → **Copy Key To Clipboard** → ${v.send}`,
  ];
}

/**
 * Перед Creator Hub Roblox показывает окно с новыми правилами (видели
 * 25.12.2026). Согласие — решение человека, мы только говорим, что это за окно.
 */
export const keyAgreementsNote = (form: KeyForm): string =>
  `Открылось окно **Updated Agreements** — это новые правила самого Roblox, без **Agree** он дальше не пустит. ${form === "вы" ? "Аккаунт детский — решают родители." : "Нет 18 — покажи окно родителям."}`;

/* ── Не хватает прав ───────────────────────────────────────────────────── */

/** Что известно о ключе, когда Roblox списка прав не отдал: по коду отказа. */
function assumedFacts(code: string | null | undefined): KeyScopeFacts {
  const noGamepass = code === "bad_scope" || code === "bad_scope_write";
  return {
    gpWrite: !noGamepass, gpRead: code === "bad_scope_write", gpLegacy: false,
    universeWrite: false, wrongUniverse: [], dotted: [], summary: "",
  };
}

/** `seen` — права взяты из ответа Roblox, а не угаданы по коду отказа. */
function whatIsWrong(facts: KeyScopeFacts, code: string | null | undefined, seen: boolean): string {
  if (!facts.gpWrite) {
    if (facts.gpLegacy) return "Ключ рабочий, но в нём выбран legacy-game-passes — он не умеет ничего.";
    if (facts.gpRead) return "Ключ рабочий, но у game-passes отмечено только чтение.";
    return "Ключ рабочий, но создавать геймпассы ему не разрешено.";
  }
  if (facts.dotted.length) return `Ключ почти готов: в блоке universe отмечено соседнее право, с точкой, — \`${facts.dotted[0]}\`.`;
  if (facts.wrongUniverse.length) return `Ключ почти готов, но вместо universe выбран ${facts.wrongUniverse[0]}.`;
  if (code === "games_hidden") return "Ключ рабочий. Игр аккаунта не видно — они скрыты, или Roblox их не показывает. Создадим свою.";
  if (code === "no_universe") return "Ключ рабочий. Игры на аккаунте пока нет — у новых аккаунтов так всегда. Создадим её сами.";
  if (code === "scope_wrong_universe" && !seen) return "Ключ почти готов: в блоке universe отмечено соседнее право, с точкой.";
  // Есть ли игра, здесь не проверяли — и не утверждаем.
  return "Ключ почти готов: право на геймпассы уже есть.";
}

export interface ScopeHelp {
  /** Что не так с ключом. */
  what: string;
  /** «Не хватает одного права: …». */
  missing: string;
  /** Что не так и чего не хватает — всё сразу, одной фразой. */
  lead: string;
  /** Шаги правки ТОГО ЖЕ ключа. */
  steps: string[];
  /** Они же коротко — для свёрнутой подсказки бота. */
  short: string[];
  /** Сколько прав не хватает: одно или оба. */
  count: number;
}

/**
 * Ключ упёрся в права или в «игры нет / не видно»: что не так и как поправить
 * тот же ключ. `scopes` — права из ответа Roblox: с ними называем ровно то, что
 * отметил человек, и сразу всё, чего не хватает, а не по одному за раз.
 */
export function scopeHelp(
  code: string | null | undefined,
  form: KeyForm,
  scopes?: readonly string[] | null,
  platform: KeyPlatform = "mobile",
): ScopeHelp {
  const v = verbs(form);
  const known = factsFromList(scopes);
  const seen = Boolean(known && !keyComplete(known));
  const facts = known && seen ? known : assumedFacts(code);
  const missing = [
    ...(facts.gpWrite ? [] : [GAMEPASS_WRITE]),
    ...(facts.universeWrite ? [] : [UNIVERSE_WRITE]),
  ].map((right) => `\`${right}\``);
  const many = missing.length > 1;
  const what = whatIsWrong(facts, code, seen);
  const lacks = `${many ? "Не хватает двух прав" : "Не хватает одного права"}: ${missing.join(" и ")}.`;
  return {
    what,
    missing: lacks,
    count: missing.length,
    lead: `${what} ${lacks} ${v.add} ${many ? "их" : "его"} этому же ключу, это минута${platform === "pc" ? "" : " с телефона"}:`,
    steps: [
      `${platform === "pc" ? "roblox.com" : "Приложение Roblox → **☰** слева вверху"} → **Create** → **лупа** → \`api\` → **API Extensions** → в списке **API Keys** ${v.press} на свой ключ`,
      ...(facts.gpWrite ? [] : [facts.gpRead
        ? `Блок **game-passes** у ключа уже есть: ${v.press} его рамку **▾** → **write**`
        : `Поле ${gamepassRight(form, platform)}`]),
      ...(facts.universeWrite ? [] : [facts.dotted.length || code === "scope_wrong_universe" && !seen
        ? `Блок **universe** у ключа уже есть: ${universeOperation(form, platform)}. Лишнее можно не убирать`
        : `Поле ${universeRight(form, platform)}`]),
      `${v.save} кнопкой внизу. Сам ключ от этого не меняется`,
    ],
    short: [
      "**☰** → **Create** → **лупа** → `api` → **API Extensions** → нажмите на свой ключ",
      ...(facts.gpWrite ? [] : [facts.gpRead ? "Блок **game-passes** → рамка **▾** → **write**" : GAMEPASS_SHORT]),
      ...(facts.universeWrite ? [] : [facts.dotted.length || code === "scope_wrong_universe" && !seen
        ? "Блок **universe** → рамка **▾** → `write` → самая нижняя строка"
        : UNIVERSE_SHORT]),
      "Сохраните кнопкой внизу — сам ключ останется прежним",
    ],
  };
}

/**
 * То же одним сообщением без разметки — туда, где кнопок нет: чат WB, поддержка,
 * уведомления. Новый ключ по ссылке проще, чем искать право в списке; поправить
 * прежний тоже можно, поэтому говорим, чего в нём не хватает.
 */
export function keyFixText(code: string | null | undefined, scopes?: readonly string[] | null): string {
  const { what, missing } = scopeHelp(code, "вы", scopes);
  return [
    keyPlain(`${what} ${missing}`),
    "",
    "Проще всего сделать новый ключ по ссылке — права там уже стоят:",
    KEY_FORM_URL,
    ...keyNumbered(keyLinkSteps("вы", KEY_FORM_BY_TEXT)),
    "Форма — на сайте самого Roblox, пароль мы не видим.",
  ].join("\n");
}

/**
 * То же самое коротко — менеджеру под «📋 Скопировать ответ»: Telegram берёт в
 * кнопку не больше 256 знаков, а одна ссылка занимает 116.
 */
export function keyFixShort(code: string | null | undefined, scopes?: readonly string[] | null): string {
  return `${keyPlain(scopeHelp(code, "вы", scopes).missing)} Сделайте новый ключ по ссылке — права там уже стоят:\n${KEY_FORM_URL}\nИмя — 1, нажмите Create.`;
}

/** Права ключа галочками. Пусто — списка нет или всё на месте. */
export function keyRights(scopes: readonly string[] | null | undefined): { right: string; ok: boolean; instead?: string }[] {
  const facts = factsFromList(scopes);
  if (!facts || !scopes?.length || keyComplete(facts)) return [];
  const universeInstead = facts.dotted[0] ?? facts.wrongUniverse[0];
  const gamepassInstead = facts.gpLegacy ? "legacy-game-passes" : undefined;
  return [
    { right: GAMEPASS_WRITE, ok: facts.gpWrite, ...(!facts.gpWrite && gamepassInstead ? { instead: gamepassInstead } : {}) },
    { right: UNIVERSE_WRITE, ok: facts.universeWrite, ...(!facts.universeWrite && universeInstead ? { instead: universeInstead } : {}) },
  ];
}
