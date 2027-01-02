/* ─────────────────────────────────────────────────────────────────────────────
   Вид сообщений клиенту (27.12.2026, владелец про шаги ключа: «огромное,
   бездушное, интуитивно непонятное, техническое — нарядить и сократить»).

   Одно сообщение — одно действие:
     • картинка сверху — там, где показать проще, чем написать;
     • заголовок человеческими словами, под ним не больше трёх шагов;
     • главная кнопка зелёная и первая, запасные пути — без цвета;
     • подробности и слова из Roblox — в свёрнутой цитате (`folds`).

   Экран пишется один раз на оба бота. Telegram сворачивает цитату, красит
   кнопки и кладёт картинку в то же сообщение. ВК умеет только картинку:
   вместо цитаты там одна строка `short`, а нет её — подробность остаётся за
   кнопкой. Сами файлы картинок — `screen-pictures.ts` (здесь без диска: слова
   экранов читает и сайт).
   ───────────────────────────────────────────────────────────────────────── */

/** Свёрнутая подробность. */
export interface ScreenFold {
  /** Первая строка — видна всегда. */
  title: string;
  lines: readonly string[];
  /** Что из этого сказать в ВК, где сворачивать нечем. */
  short?: string;
}

/** Картинки экранов: имя — смысл. Файл лежит у ботов (`assets/brand`) и, если экран шлёт и сайт, в `public/brand`. */
export const SCREEN_PICTURE_FILES = {
  keySteps: "key-steps.jpg",
  codeActive: "code-active.jpg",
  passAccepted: "pass-accepted.jpg",
  passId: "pass-id.jpg",
  orderDone: "order-done.jpg",
  pendingRow: "pending-row.jpg",
  tgInvite: "tg-invite.png",
} as const;
export type ScreenPicture = keyof typeof SCREEN_PICTURE_FILES;

export type ScreenTone = "primary" | "positive" | "secondary";

/** То, из чего складывается вид любого экрана (`QuestScreen`, `FlowScreen`). */
export interface ScreenLook {
  /** Текст с разметкой `<b>`, `<code>`, `<a href>`. */
  text: string;
  folds?: readonly ScreenFold[];
  picture?: ScreenPicture;
}

/** Подпись к фото Telegram режет на 1024 знаках без тегов — длиннее уходит без картинки. */
export const CAPTION_MAX = 1024;

/** «1 500» — числа в сообщениях читаем с пробелом. */
export const nf = (n: number): string => n.toLocaleString("ru-RU");

const DIGITS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"] as const;
/** «1️⃣ …» — шаги крупными цифрами. */
export const stepLines = (steps: readonly string[]): string[] => steps.map((step, i) => `${DIGITS[i] ?? `${i + 1}.`} ${step}`);

const foldHtml = (fold: ScreenFold): string =>
  `<blockquote expandable><b>${fold.title}</b>\n${fold.lines.join("\n")}</blockquote>`;

/** Экран для Telegram: текст, под ним свёрнутые подробности. */
export function screenHtml(screen: ScreenLook): string {
  return [screen.text, ...(screen.folds ?? []).map(foldHtml)].join("\n");
}

/** Разметка бота → простой текст: ВК тегов не понимает, ссылка — «текст адрес». */
export function plainText(html: string): string {
  return html
    .replace(/<a href="([^"]+)">([^<]*)<\/a>/g, (_m, href: string, label: string) => (label && label !== href ? `${label} ${href}` : href))
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&amp;/g, "&");
}

/** Экран для ВК: тот же текст без тегов, вместо свёрнутых подробностей — короткие строки. */
export function screenPlain(screen: ScreenLook): string {
  const short = (screen.folds ?? []).flatMap((fold) => (fold.short ? [fold.short] : []));
  return plainText([screen.text, ...(short.length ? ["", ...short] : [])].join("\n"));
}

/** Влезает ли экран в подпись к фото. */
export const fitsCaption = (html: string): boolean => plainText(html).length <= CAPTION_MAX;

/** Цвет кнопки Telegram (Bot API 9.4); старые приложения просто рисуют обычную. */
export function buttonStyle(tone?: ScreenTone): { style?: "success" | "primary" } {
  if (tone === "positive") return { style: "success" };
  if (tone === "primary") return { style: "primary" };
  return {};
}
