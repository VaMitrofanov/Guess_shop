/* ─────────────────────────────────────────────────────────────────────────────
   🧠 ИИ учится на наших операторах.

   27.11.2026: пара «вопрос покупателя → ответ оператора» сохранялась, только
   когда ИИ сам передал разговор человеку, и только в PA и в ответах из TG
   в чат WB — за сутки набралось 2 примера.

   28.11.2026, владелец: «используй все ответы (в том числе и вк и тг)».
   Теперь это библиотека всех живых ответов операторов из всех каналов:
   • чаты WB — ответы из кабинета и из TG (`support-ai-harvest`: история +
     свежие каждые 30 мин, автотексты и ответы ИИ отсеяны);
   • ВК — каждое сообщение живого менеджера (admin_author_id) + история диалогов;
   • TG @RobloxBank_PA — каждый ответ оператора + еженедельная выгрузка диалогов.
   Модели всё подряд не показываем (разбор 25.12.2026: в каждом втором запросе
   среди примеров был негодный — чужой срок, ник, «у вас брак?»). Она видит учебник
   (`support-ai-lessons.ts`) и пары, которые учитель отметил образцовыми, — самые
   похожие на вопрос. Остальное — материал для учителя (`scripts/ai-teach.mjs`).
   Ночной разбор (`bots/tg/ai-judge.ts`) читает свежие пары.

   Хранилище — `WbSyncCursor` stream `ai-examples` (до KEEP пар, новые сверху).
   Ключи API, пароли и коды доставки в примеры не попадают.
   ───────────────────────────────────────────────────────────────────────── */

import { SUPPORT_LESSONS } from "./support-ai-lessons";
import { updateCursorJson, type CursorJsonDb } from "./cursor-json";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const EXAMPLES_STREAM = "ai-examples";
const KEEP = 4000;
/** Сколько похожих пар идёт в промпт: на «когда придут робуксы» их три — по одной на этап заказа. */
export const PROMPT_EXAMPLES = 6;

export interface OperatorExample {
  channel: string; question: string; answer: string; by: string; at: string;
  /** Учитель отметил как образцовый — такие пары видит модель. */
  gold?: boolean;
  /** Другие формулировки того же вопроса — только для подбора. */
  also?: string[];
  /** При каких данных покупателя ответ верен. */
  when?: string;
}

/**
 * Ответ оператора, на котором можно учить ИИ (28.11.2026: в истории WB из
 * 895 пар часть — то, чего ИИ делать нельзя). Отсекаем:
 * • секреты: ключи, пароли, коды доставки и активации;
 * • давление отзывом («исправьте отзыв — тогда…») — нарушение правил WB;
 * • другие площадки в чате WB (штраф WB): ТГ, ВК, наш сайт, @аккаунты;
 * • грубость и перепалку;
 * • слишком короткое («пришлите скрин») — тона и решения в нём нет.
 *
 * 13.12.2026, разбор свежих ответов (учитель в Claude Code): из 307 пар
 * за 01–13.12 вредных оказалось 214 — сроки («24 часа», «5–7 дней», «99 %»),
 * заглушка PA «Уже смотрим ваш вопрос», упрёки («вы читать умеете?»), старый
 * путь (Studio, ПК, «готовый аккаунт», вход в аккаунт), подсказки «выберите
 * любую причину возврата», ссылки на WB. Теперь такое не берём:
 * • сроки выкупа и Pending своими словами — утверждённый текст есть в базе знаний;
 * • заглушки и «номер заказа» (покупатель знает код WB, а не номер);
 * • путь, которого больше нет: ключ делается с телефона, игру создаём сами.
 */
export function exampleWorthKeeping(question: string, answer: string, channel?: string): boolean {
  const q = question.trim();
  const a = answer.trim();
  if (q.length < 6 || a.length < 25 || a.length > 1200) return false;
  if (/rbx-|api[_ -]?key|парол|password|логин|\b\d{6}\b|•••|[A-Z0-9]{4,5}-[A-Z0-9]{4,5}-[A-Z0-9]{4,5}/i.test(`${q} ${a}`)) return false;
  // Ключ Open Cloud «Сделайте за меня» — длинная base64-строка без «rbx-» (30.11.2026: такой лёг в библиотеку).
  if (/[A-Za-z0-9+/=_-]{60,}/.test(`${q} ${a}`)) return false;
  // Ответ на присланные данные для входа — и вопрос, и сам ответ про чужой аккаунт.
  if (q.includes("[прислал данные для входа")) return false;
  if (/^📌|^Передали ваш вопрос коллеге|^Чат с покупателем по товару/.test(a)) return false;
  if (/отзыв/i.test(a) && /исправ|измени|удал|поправ|убер|смен|после\s+того\s+как/i.test(a)) return false;
  if (/манипуляц|уголовк|не\s+реагирую|очевидно|обманыва|врёте|врете|всего\s+доброго\s+и\s+удачных/i.test(a)) return false;
  // Заглушка быстрых ответов PA — не ответ (13.12.2026: 52 такие пары за 12 дней).
  if (/^здравствуйте!\s+уже смотрим ваш вопрос/i.test(a)) return false;
  // Сроки своими словами — нельзя никому; утверждённый текст Pending — в базе знаний.
  if (/24\s*час|\b\d+\s*[-–]\s*\d+\s*(не\s*\p{L}+\s+)?дн|\b\d+\s*(не\s*\p{L}+\s+|рабочих\s+)?дн(ей|я)(?!\p{L})|недел|\d+\s*процент|в\s+ближайш|в\s+течение\s+суток|первым\s+в\s+очеред|ближайшие\s+в\s+очеред/iu.test(a)) return false;
  // Упрёки и раздражение (13.12.2026: «вы читать умеете?», «iq меньше, чем у собаки»).
  if (/умее\p{L}*\s+читать|читать\s+умее|\biq\b|собак|спамить|разберитесь|ешкин|чат\p{L}*\s*гпт|о\s+боже|при\s+вс[её]м\s+уважении|зачем\s+вы\s+мне\s+пиш|видит?е\s+разницу|видишь\s+разницу|я\s+же\s+(написал|спросил|прислал)|не\s*внимательно/iu.test(a)) return false;
  // Подсказки, какую причину возврата выбрать, — нельзя.
  if (/любую\s+причину|я\s+подтвержу|выбер\p{L}*\s+что[\s-]*(то|нибудь)/iu.test(a)) return false;
  // Пути, которого больше нет: Studio и ПК, «готовый аккаунт», вход в аккаунт покупателя.
  if (/roblox\s*studio|\bstudio\b|студи[оия]|с\s+(пк|компа|компьютера)|готов\p{L}*\s+аккаунт|аккаунт\p{L}*\s+с\s+готов|зайти\s+в\s+(ваш\s+)?аккаунт/iu.test(a)) return false;
  // «Номер заказа» — покупатель знает код WB из 7 знаков; ссылки на WB — только в карточке товара.
  if (/номер\p{L}*\s+(вашего\s+|своего\s+)?заказа|wildberries\.ru|wb\.ru\//iu.test(a)) return false;
  if (channel === "wb_chat" && /t\.me|telegram|телеграм|(?<!\p{L})(?:тг|вк)(?!\p{L})|вконтакт|vk\.com|@\w|robloxbank\.ru|наш\p{L}*\s+сайт/iu.test(a)) return false;
  return true;
}

export const keyOf = (q: string) => q.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 200);

/** Слить новые пары в библиотеку: дубли вопроса заменяются более свежим ответом. */
export function mergeExamples(list: OperatorExample[], add: OperatorExample[]): OperatorExample[] {
  const fresh = add
    .filter((x) => exampleWorthKeeping(x.question, x.answer, x.channel))
    .map((x) => ({ ...x, question: x.question.trim().slice(0, 600), answer: x.answer.trim().slice(0, 1200) }));
  const seen = new Set<string>();
  const out: OperatorExample[] = [];
  for (const x of [...fresh, ...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const k = keyOf(x.question);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out.slice(0, KEEP);
}

interface LibMeta { items: OperatorExample[]; blocked: string[] }

async function readMeta(db: Db): Promise<LibMeta> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: EXAMPLES_STREAM } });
  const m = (row?.metadata ?? {}) as Partial<LibMeta>;
  return { items: m.items ?? [], blocked: m.blocked ?? [] };
}

/**
 * Правка библиотеки под замком (13.12.2026): её пополняют и TG-, и ВК-бот, и
 * «прочитал → дописал → записал» без замка терял пары соседа.
 */
async function updateMeta<R>(db: Db, fn: (meta: LibMeta) => { meta: LibMeta; result: R }): Promise<R> {
  let result!: R;
  await updateCursorJson(db as CursorJsonDb, EXAMPLES_STREAM, (raw) => {
    const m = raw as Partial<LibMeta>;
    const out = fn({ items: m.items ?? [], blocked: m.blocked ?? [] });
    result = out.result;
    return { ...raw, items: out.meta.items, blocked: out.meta.blocked.slice(-5000) };
  });
  libCache = null;
  return result;
}

async function readAll(db: Db): Promise<OperatorExample[]> {
  return (await readMeta(db)).items;
}

/**
 * Решение учителя по библиотеке: устаревшие/плохие пары — вон и в чёрный
 * список (сбор не вернёт их обратно), образцовые — с отметкой `gold`.
 */
export async function curateExamples(db: Db, verdict: { drop: string[]; gold: string[] }): Promise<{ dropped: number; gold: number }> {
  const drop = new Set(verdict.drop.map(keyOf));
  const gold = new Set(verdict.gold.map(keyOf));
  return updateMeta(db, (meta) => {
    let dropped = 0;
    let golded = 0;
    const items = meta.items.filter((x) => {
      if (drop.has(keyOf(x.question))) { dropped++; return false; }
      return true;
    }).map((x) => {
      if (gold.has(keyOf(x.question)) && !x.gold) { golded++; return { ...x, gold: true }; }
      return x;
    });
    return { meta: { items, blocked: [...meta.blocked, ...drop] }, result: { dropped, gold: golded } };
  });
}

/** Несколько пар разом (история каналов). Возвращает, сколько новых добавилось. */
export async function recordOperatorExamples(db: Db, add: Array<Omit<OperatorExample, "at"> & { at?: string }>): Promise<number> {
  if (!add.length) return 0;
  try {
    const now = new Date().toISOString();
    return await updateMeta(db, (meta) => {
      const list = meta.items;
      const blocked = new Set(meta.blocked);
      const fresh = add.filter((x) => !blocked.has(keyOf(x.question))).map((x) => ({ ...x, at: x.at ?? now }));
      if (!fresh.length) return { meta, result: 0 };
      // Образцовая отметка переживает обновление ответа на тот же вопрос.
      const goldKeys = new Set(list.filter((x) => x.gold).map((x) => keyOf(x.question)));
      const next = mergeExamples(list, fresh).map((x) => (goldKeys.has(keyOf(x.question)) && !x.gold ? { ...x, gold: true } : x));
      const before = new Set(list.map((x) => keyOf(x.question)));
      return { meta: { items: next, blocked: meta.blocked }, result: next.filter((x) => !before.has(keyOf(x.question))).length };
    });
  } catch (e) {
    console.warn("[ai-learn] примеры не сохранились:", e instanceof Error ? e.message : e);
    return 0;
  }
}

export async function recordOperatorExample(db: Db, ex: Omit<OperatorExample, "at">): Promise<void> {
  if (!exampleWorthKeeping(ex.question, ex.answer, ex.channel)) return;
  await recordOperatorExamples(db, [ex]);
}

let libCache: { at: number; items: OperatorExample[] } | null = null;

/** Вся библиотека (кэш 5 мин — читается на каждый вызов модели). */
export async function loadExampleLibrary(db: Db): Promise<OperatorExample[]> {
  if (libCache && Date.now() - libCache.at < 5 * 60_000) return libCache.items;
  const items = await readAll(db).catch(() => [] as OperatorExample[]);
  libCache = { at: Date.now(), items };
  return items;
}

export async function loadOperatorExamples(db: Db, limit = PROMPT_EXAMPLES): Promise<OperatorExample[]> {
  return (await loadExampleLibrary(db)).slice(0, limit);
}

/* ── Подбор похожих ─────────────────────────────────────────────────────── */

const STOP = new Set(["здравствуйте", "пожалуйста", "спасибо", "добрый", "можно", "когда", "почему", "сколько", "который", "которые", "нужно", "будет", "такой", "этого", "через", "после", "вообще", "просто", "сейчас", "только", "очень", "здесь"]);

/** Короткие слова, по которым вопросы различаются: «ник не тот» и «код не тот» — разные беды. */
const SHORT_RE = /^(?:ник|код|вб|wb|пк|id|qr|смс|игр)/;

/** Основы слов: нижний регистр, слова от 4 букв и короткие по делу, первые 6 букв (грубый стемминг). */
export function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\d]{2,}/gu) ?? []) {
    if (w.length < 4) { if (SHORT_RE.test(w)) out.add(w.slice(0, 3)); continue; }
    if (!STOP.has(w)) out.add(SHORT_RE.test(w) && w.length < 6 ? w.slice(0, 3) : w.slice(0, 6));
  }
  return out;
}

/** «[прислал скриншот]» ставим мы сами — это не слова покупателя. */
const ATTACHMENT_MARK_RE = /\[(?:прислал|фото|скриншот)[^\]]*\]/g;

/** Меньше — совпало случайное слово, а не тема. */
const MIN_LIKENESS = 0.2;

/**
 * Самые похожие на вопрос пары. Редкое слово («плейс», «заморозка») весит
 * больше частого («робуксы», «заказ»), свой канал чуть выше. Похожих нет —
 * чужими не добиваем: ответ на другой вопрос модель примет за подсказку.
 */
export function pickExamples(lib: OperatorExample[], query: string, channel?: string, n = PROMPT_EXAMPLES): OperatorExample[] {
  const q = stems(query.replace(ATTACHMENT_MARK_RE, " "));
  const words = lib.map((x) => [x.question, ...(x.also ?? [])].map(stems));
  const seen = new Map<string, number>();
  for (const asks of words) for (const w of new Set(asks.flatMap((s) => [...s]))) seen.set(w, (seen.get(w) ?? 0) + 1);
  const weight = (w: string) => Math.log(1 + lib.length / (1 + (seen.get(w) ?? 0))) ** 2;
  const size = (s: Set<string>) => [...s].reduce((sum, w) => sum + weight(w), 0);
  const asked = size(q);
  const likeness = (s: Set<string>) => {
    const common = [...q].filter((w) => s.has(w)).reduce((sum, w) => sum + weight(w), 0);
    return common ? common / Math.sqrt(asked * size(s)) : 0;
  };
  return lib
    .map((x, i) => ({ x, i, like: Math.max(...words[i].map(likeness)) }))
    .filter((r) => r.like >= MIN_LIKENESS)
    .map((r) => ({ x: r.x, score: r.like + (channel && r.x.channel === channel ? 0.05 : 0) - r.i * 1e-5 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, n).map((r) => r.x);
}

/** Чего не должно быть и в образцовой паре: она придёт к покупателю с другим заказом. */
const FOREIGN_FACT_RE = [
  // Переводы не принимаем, о задержках сами не говорим (решения 31.12.2026).
  /реквизит|на\s+карту|номер\p{L}*\s+карт|задержк|меня\p{L}*\s+правил|медленнее/iu,
  // Телефон, карта, банк оператора: ИИ выдал бы их как реквизиты.
  /(?:\+7|(?<!\d)[78])[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)|(?:\d{4}[\s-]?){3}\d{4}|сбер|альфа|газпром|тинькоф|т-банк|(?<!\p{L})сбп(?!\p{L})/iu,
  // Дата выкупа, ник, код, номер пасса, «уже выкупили».
  /(?<!\d)\d{1,2}[./]\d{1,2}(?!\d)|\d{1,2}\s+(?:январ|феврал|март|апрел|ма[яй](?!\p{L})|июн|июл|август|сентябр|октябр|ноябр|декабр|числ)/iu,
  /\d{7,}|(?<![\w/.@-])(?=\w*[a-z])(?=\w*[\d_])\w{5,}(?![\w/.])/i,
  /(?<!не\s)выкупл?ен(?:ы)?(?!\p{L})|выкупили|выкупил(?!\p{L})|привязал|в\s+очеред/iu,
  // Обещание срока без цифр.
  /(?<!\p{L})(?:сегодня|завтра|послезавтра|до\s+(?:вечера|пятницы|конца)|в\s+течение\s+(?:дня|часа|пары)|через\s+(?:час|пару|несколько)|скоро)(?!\p{L})/iu,
  // «У вас брак?» — подсказка причины возврата; «сделайте игру публичной» — закрытая выкупу не мешает.
  /(?<!\p{L})брак|публичн/iu,
];

/** Что из библиотеки можно показать модели в этом канале: учебник и отобранные учителем пары. */
export function examplesFor(lib: OperatorExample[], channel: string): OperatorExample[] {
  const lessons = SUPPORT_LESSONS.filter((l) => !l.only || l.only === (channel === "wb_chat" ? "wb_chat" : "bots"))
    .map(({ asks: [question, ...also], when, answer }): OperatorExample => ({ channel: "lesson", question, also, when, answer, by: "учебник", at: "", gold: true }));
  const picked = lib.filter((x) => x.gold && exampleWorthKeeping(x.question, x.answer, channel) && !FOREIGN_FACT_RE.some((re) => re.test(x.answer)));
  return [...lessons, ...picked];
}

/** Блок промпта с примерами (пусто — блока нет). */
export function examplesBlock(items: OperatorExample[]): string {
  if (!items.length) return "";
  const one = (t: string) => t.replace(/\s+/g, " ");
  return [
    "ОБРАЗЦЫ: КАК ОТВЕЧАТЬ НА ПОХОЖИЕ ВОПРОСЫ. Перенимай тон, длину и ход мысли, но пиши своими словами. «При данных» — состояние заказа, для которого ответ верен: бери образец, который подходит ЭТОМУ покупателю. Факты — только из его данных; база знаний, правила владельца и правила канала важнее образцов.",
    ...items.map((x, i) => `${i + 1}. ${x.when ? `При данных: ${x.when}. ` : ""}Покупатель: «${one(x.question)}»\n   Ответ: «${one(x.answer)}»`),
  ].join("\n");
}
