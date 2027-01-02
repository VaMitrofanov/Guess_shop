/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ Roblox из сообщения — таким, каким его прислали.

   Ключ редко приходит одной аккуратной строкой: вокруг слова со страницы
   Roblox («Status Active Key …»), перенос посередине, потерянные «==» на конце,
   обрывок с «…», текст, распознанный с фотографии экрана. Бот узнавал только
   «одну длинную строку», остальное уходило ИИ — и он отвечал «ключ получили»,
   хотя ключа у нас не было.

   Строение ключа Open Cloud (сверено на живых ключах, декабрь 2026): 48 знаков
   секрета + base64 от JWT `заголовок.тело.подпись`; подпись RS256 — 342 знака.
   Поэтому без запроса к Roblox точно известно:
   • где ключ начинается и кончается — чужие слова и переносы отрезаем,
     потерянные «=» возвращаем (двойной щелчок их не выделяет);
   • целый он или обрезан (`cut`): подпись короче, чем положено;
   • распознан ли он с картинки (`ocr`): метка JWT есть, но l, I и 1 в ней
     перепутаны. Такой ключ не восстановить, склеивать его незачем.

   Сменит Roblox формат — метки не будет, ответ `none`, и решают прежние
   правила вызывающего (`looksLikeStrayApiKey`, `looksLikeApiKey`).

   Без зависимостей и без Buffer: модуль попадает и в браузерный код сайта.
   ───────────────────────────────────────────────────────────────────────── */

/** Знаков секрета перед JWT. */
const SECRET_LEN = 48;
/** «eyJ» — начало любого JWT — в base64. */
const JWT_MARK = "ZXlK";
/** Невидимые знаки, которые телефон вставляет в скопированный текст. */
const INVISIBLE_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
/** Куски подряд, с которых длинный текст без метки считаем распознанным. */
const OCR_MIN_CHUNKS = 4;

export type PastedKey =
  /** Целый ключ — готов для Roblox. */
  | { kind: "key"; key: string }
  /** Начало (или середина) ключа есть, целого нет. */
  | { kind: "cut" }
  /** Текст с картинки: буквы перепутаны, ключ не восстановить. */
  | { kind: "ocr" }
  | { kind: "none" };

function fromBase64(value: string): string {
  try {
    return atob(value.length % 4 === 1 ? value.slice(0, -1) : value);
  } catch {
    return "";
  }
}

/** Знаков в подписи по алгоритму из заголовка JWT; алгоритм незнаком — `null`. */
function signatureLength(header: string): number | null {
  const alg = fromBase64(header.replace(/-/g, "+").replace(/_/g, "/")).match(/"alg"\s*:\s*"(\w+)"/)?.[1] ?? "";
  if (/^(RS|PS)\d/.test(alg)) return 342;
  if (alg === "ES256" || alg === "EdDSA") return 86;
  if (alg === "HS256") return 43;
  return null;
}

/** Вернуть «=», которые потерялись при копировании. */
function withPadding(base64: string): string {
  const body = base64.replace(/=+$/, "");
  const rest = body.length % 4;
  return rest === 2 ? `${body}==` : rest === 3 ? `${body}=` : body;
}

type JwtTail =
  | { state: "whole"; text: string }
  /** `broken` — внутри оказались знаки, которых в JWT не бывает. */
  | { state: "cut"; broken: boolean }
  | { state: "unknown" };

/**
 * Прочитать base64(JWT) с начала строки. `glued` — строка собрана из кусков:
 * после ключа могли прилипнуть чужие слова, поэтому конец считаем по подписи.
 */
function readJwt(value: string, glued: boolean): JwtTail {
  const body = /^[A-Za-z0-9+/]+/.exec(value)?.[0] ?? "";
  const jwt = fromBase64(body);
  const parts = /^([\w-]+)(?:\.([\w-]+))?(?:\.([\w-]+))?/.exec(jwt);
  const cut: JwtTail = { state: "cut", broken: (parts?.[0].length ?? 0) < jwt.length };
  const [, header, payload, signature] = parts ?? [];
  if (!header || !payload || !signature) return cut;
  const need = signatureLength(header);
  if (need === null) return { state: "unknown" };
  if (signature.length < need) return cut;
  if (!glued) return { state: "whole", text: withPadding(body) };
  const bytes = header.length + payload.length + 2 + need;
  const rest = bytes % 3;
  return { state: "whole", text: withPadding(body.slice(0, Math.floor(bytes / 3) * 4 + (rest ? rest + 1 : 0))) };
}

/** Куски base64, между которыми только пробелы и переносы, — одной строкой. */
interface Run {
  text: string;
  /** Где в `text` начинается каждый кусок и где он стоял в сообщении. */
  starts: number[];
  origins: number[];
}

function base64Runs(text: string): Run[] {
  const runs: Run[] = [];
  const re = /[A-Za-z0-9+/=_-]+/g;
  let end = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const last = runs[runs.length - 1];
    if (last && /^\s+$/.test(text.slice(end, m.index))) {
      last.starts.push(last.text.length);
      last.origins.push(m.index);
      last.text += m[0];
    } else {
      runs.push({ text: m[0], starts: [0], origins: [m.index] });
    }
    end = m.index + m[0].length;
  }
  return runs;
}

/**
 * Где начинается секрет перед меткой JWT. Верим границе слова, и только если
 * её рядом нет, отсчитываем 48 знаков: сменится длина секрета — одиночная
 * строка останется целой.
 */
function keyStart(run: Run, mark: number): number | null {
  const before = run.starts.filter((s) => s <= mark);
  const exact = before.find((s) => mark - s === SECRET_LEN);
  if (exact !== undefined) return exact;
  const near = before.filter((s) => mark - s >= 32 && mark - s <= 96).pop();
  if (near !== undefined) return near;
  return mark >= SECRET_LEN ? mark - SECRET_LEN : null;
}

/** Место в сообщении, где стоит знак `at` склеенной строки. */
function originOf(run: Run, at: number): number {
  let chunk = 0;
  while (chunk + 1 < run.starts.length && run.starts[chunk + 1] <= at) chunk += 1;
  return run.origins[chunk] + at - run.starts[chunk];
}

/** Длинные куски подряд, а метка JWT — с перепутанными l, I, 1 (или её нет вовсе). */
function looksRecognized(text: string): boolean {
  const chunks = text.split(/\s+/).filter((t) => /^[A-Za-z0-9+/=_|!-]{24,}$/.test(t));
  const joined = chunks.join("");
  // Настоящая метка есть — это не картинка, а незнакомый формат ключа.
  if (joined.length < 200 || joined.includes(JWT_MARK)) return false;
  return /zx[li1|!]k/i.test(joined.slice(30, 100)) || (chunks.length >= OCR_MIN_CHUNKS && joined.length >= 400);
}

/** Целый ключ и место, где он стоит в тексте, — или почему его нет. */
function findKey(text: string): Exclude<PastedKey, { kind: "key" }> | { kind: "key"; key: string; from: number; to: number } {
  let broken: { kind: "cut" | "ocr" } | null = null;
  for (const run of base64Runs(text)) {
    const mark = run.text.indexOf(JWT_MARK);
    if (mark < 0) continue;
    // Сначала — только до конца куска с меткой: так слово после ключа не прилипнет.
    const end = run.starts.find((s) => s > mark) ?? run.text.length;
    let jwt = readJwt(run.text.slice(mark, end), false);
    if (jwt.state === "cut" && end < run.text.length) jwt = readJwt(run.text.slice(mark), true);
    // Алгоритм незнаком — формат сменился: не судим, решают правила вызывающего.
    if (jwt.state === "unknown") continue;
    const start = keyStart(run, mark);
    if (jwt.state === "whole" && start !== null) {
      const last = mark + jwt.text.replace(/=+$/, "").length - 1;
      return { kind: "key", key: run.text.slice(start, mark) + jwt.text, from: originOf(run, start), to: originOf(run, last) + 1 };
    }
    broken ??= { kind: jwt.state === "cut" && jwt.broken && run.starts.length >= OCR_MIN_CHUNKS ? "ocr" : "cut" };
  }
  return broken ?? (looksRecognized(text) ? { kind: "ocr" } : { kind: "none" });
}

/** Что за ключ в сообщении. `none` — строения ключа Roblox в тексте не видно. */
export function readPastedKey(raw: string): PastedKey {
  const found = findKey(raw.replace(INVISIBLE_RE, ""));
  return found.kind === "key" ? { kind: "key", key: found.key } : found;
}

/** Ключ, который Roblox не примет. */
export type BrokenKey = "cut" | "ocr";

/** Прислали ключ, но он обрезан или распознан с картинки; иначе `null`. */
export function brokenKeyOf(raw: string): BrokenKey | null {
  const { kind } = readPastedKey(raw);
  return kind === "cut" || kind === "ocr" ? kind : null;
}

/** Ключ для Roblox: целый — без чужих слов и переносов, иначе текст как прислали. */
export function pastedKeyOrRaw(raw: string): string {
  const found = readPastedKey(raw);
  return found.kind === "key" ? found.key : raw.trim();
}

const COPY_AGAIN =
  "Скопируйте его кнопкой Copy Key To Clipboard и пришлите сюда одним сообщением. Если окно с ключом уже закрыто — сделайте новый ключ и пришлите его.";

/** Клиенту — почему присланный ключ не подойдёт. Один текст на все каналы, без разметки. */
export function brokenKeyText(kind: BrokenKey): string {
  return kind === "cut"
    ? `Ключ пришёл не целиком — части строки нет, и Roblox его не примет. ${COPY_AGAIN}`
    : `Похоже, ключ распознан с фото или скриншота: буквы l, I и цифра 1 в нём перепутаны, и Roblox его не примет. ${COPY_AGAIN}`;
}

/** Причина — менеджеру, когда клиента ведёт он. */
export function brokenKeyTitle(kind: BrokenKey): string {
  return kind === "cut" ? "Ключ прислан не целиком" : "Ключ распознан с картинки — буквы перепутаны";
}

/** Чем заменяем ключ в тексте для ИИ и журнала: 960 знаков ему ничего не говорят. */
export const KEY_IN_TEXT = "[ключ Roblox]";

/** Спрятать ключ в тексте: остальные слова и ссылки остаются. */
export function maskPastedKey(raw: string): string {
  const text = raw.replace(INVISIBLE_RE, "");
  const found = findKey(text);
  if (found.kind === "none") return raw;
  if (found.kind === "key") return `${text.slice(0, found.from)}${KEY_IN_TEXT}${text.slice(found.to).replace(/^=+/, "")}`.trim();
  return text
    .replace(/\S+/g, (word) => (/^https?:|\.(?:com|ru)\b/i.test(word) ? word : word.replace(/[A-Za-z0-9+/=_|!-]{24,}(?:…|\.{3})?/g, KEY_IN_TEXT)))
    .replace(/\[ключ Roblox\](?:\s*\[ключ Roblox\])+/g, KEY_IN_TEXT)
    .trim();
}
