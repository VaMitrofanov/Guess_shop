/* ─────────────────────────────────────────────────────────────────────────────
   Шаблоны ответов на вопросы к карточкам WB (12.11.2026).

   Разобраны все 298 вопросов с мая по ноябрь: почти все — десяток одних и тех
   же тем («сколько ждать», «где чат», «100 R$ в подарок», код получения прямо
   в вопросе). Вопросы на WB анонимные и публичные: ответ видят все, кто
   смотрит карточку, а кто спросил — неизвестно. Отсюда правила текстов:
   • никаких ссылок, сайтов, ВК/ТГ — WB за них снимает ответы и штрафует;
   • про конкретный заказ — только «напишите в чат заказа»: здесь его не найти;
   • код получения, присланный в вопрос, не публикуем — вопрос отклоняем
     (`reject`), иначе код увидит любой.

   Модуль чистый: `classifyQuestion` — текст → тема и ответ. Отправкой
   занимается свип, а сомнительное уходит админу на подтверждение.
   ───────────────────────────────────────────────────────────────────────── */

import { MAX_PASS_NET, passPricesText } from "./gamepass-plan";
import { robuxWaitShort } from "./robux-wait";

/** Как выдаётся товар карточки. Код — карта 800 R$ с кодом Roblox в чате. */
export type CardKind = "gamepass" | "code";

/** Карточки с выдачей кодом (остальные наши — пополнение через геймпасс). */
// 1447864924 — 800code; 2401144806 — 1000code (владелец 12.12.2026: «это коды на вб»).
const CODE_CARD_NM_IDS: ReadonlySet<number> = new Set([1447864924, 2401144806]);

export function cardKindOf(nmId: number | null | undefined): CardKind {
  return nmId && CODE_CARD_NM_IDS.has(nmId) ? "code" : "gamepass";
}

/**
 * «800code», «1000code» — карточка кодов: заказ ведут руками, бот молчит
 * намеренно. `null` — обычная карточка. По артикулу — потому что nmId у
 * `1000code` не влезает в базу и записан нулём (12.12.2026).
 */
export function codeCardName(order: { nmId?: number | null; vendorCode?: string | null }): string | null {
  if (/code$/i.test(order.vendorCode ?? "")) return order.vendorCode!;
  return cardKindOf(order.nmId) === "code" ? "800code" : null;
}

/** Номинал из названия карточки («Карта пополнения 500 Robux …»). */
export function denominationOf(productName: string | null | undefined): number | null {
  const m = /(\d{3,4})\s*robux/i.exec(productName ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Цена ОДНОГО пасса на всю сумму (Roblox забирает 30 %). Для сумм больше 1500
 * просим набор — `passPricesFor` / `passPricesText` (`gamepass-plan.ts`).
 */
export function passPriceFor(amount: number): number {
  return Math.ceil(amount / 0.7);
}


export type QuestionTopic =
  | "CODE_IN_QUESTION"
  | "REFUND"
  | "ORDER_PROBLEM"
  | "DELIVERY_FORMAT"
  | "WHERE_CHAT"
  | "HOW_TO_GET"
  | "GAMEPASS_OR_CODE"
  | "PASS_READY"
  | "PASS_PRICE"
  | "PASS_FREE"
  | "PLACE_PRIVATE"
  | "WAIT_TIME"
  | "BONUS"
  | "COMMISSION"
  | "PASSWORD_SAFETY"
  | "GIFT_OTHER"
  | "CHILD"
  | "DEVICE"
  | "SHELF_LIFE"
  | "MESSENGER"
  | "STOCK_PRICE";

/** `answer` — публикуем; `reject` — отклоняем с текстом (виден только спросившему);
 *  `human` — в админку с черновиком, сами не отвечаем. */
export type QuestionAction = "answer" | "reject" | "human";

export interface QuestionReply {
  /** Главная тема; `topics` — все, из которых собран ответ (не больше двух). */
  topic: QuestionTopic;
  topics: QuestionTopic[];
  action: QuestionAction;
  text: string;
}

const CHAT_HOW = "Откройте заказ в приложении Wildberries → «Задать вопрос продавцу» — откроется чат с нами.";
const ANON = "Здесь вопросы анонимные, и найти ваш заказ по ним мы не можем.";

/** Тексты по темам. Короткие: читают их с телефона, а WB режет длинные. */
export function templateText(topic: QuestionTopic, ctx: { kind: CardKind; amount: number | null }): string {
  const gp = ctx.kind === "gamepass";
  const single = ctx.amount && ctx.amount > 0 ? ctx.amount : null;
  switch (topic) {
    case "CODE_IN_QUESTION":
      return `Код получения сюда присылать не нужно — вопросы видят все. ${CHAT_HOW} Отправьте код туда, бот ответит за минуту.`;
    case "REFUND":
      return `Если передумали — оформите возврат в приложении Wildberries в разделе «Покупки». ${ANON} Если что-то не получилось — напишите в чат заказа, разберёмся.`;
    case "ORDER_PROBLEM":
      return `${ANON} Напишите, пожалуйста, в чат заказа — там видно, на каком шаге заказ, и мы поможем. ${CHAT_HOW}`;
    case "DELIVERY_FORMAT":
      return `Товар цифровой: курьер ничего не привозит, а «доставлен» значит, что заказ готов к выдаче в чате. При оформлении выберите доставку курьером (адрес любой), после оплаты пришлите код получения в чат заказа. ${CHAT_HOW}`;
    case "WHERE_CHAT":
      return `${CHAT_HOW} Чат появляется после оплаты, пошаговая картинка — в фото карточки. Туда же присылайте код получения.`;
    case "HOW_TO_GET":
      return gp
        ? `После оплаты пришлите код получения в чат заказа — бот сразу ответит инструкцией. Дальше: ник Roblox → геймпасс по шагам (около 5 минут) → мы его выкупаем. ${CHAT_HOW}`
        : `После оплаты пришлите код получения в чат заказа — в ответ придёт код Roblox и как его активировать. ${CHAT_HOW}`;
    case "GAMEPASS_OR_CODE":
      return gp
        ? "Эта карточка — пополнение через геймпасс: вы создаёте пасс в Roblox по нашей инструкции, мы его выкупаем. Пароль и вход в аккаунт не нужны."
        : "Эта карточка — код Roblox: приходит в чат заказа и активируется на аккаунте сразу.";
    case "PASS_READY":
      if (single && single > MAX_PASS_NET) {
        return `Готовые пассы подойдут, если они в продаже и цены ${passPricesText(single)} (для ${single} R$ — часть не больше 1500 на пасс). Бот сам найдёт их по нику; если цены другие — создадите новые по инструкции.`;
      }
      return single
        ? `Готовый пасс подойдёт, если он в продаже и цена ${passPriceFor(single)} R$ (для ${single} R$). Бот сам найдёт его по нику; если цена другая — создадите новый по инструкции.`
        : "Готовый пасс подойдёт, если цена совпадает с той, что покажет инструкция. Бот сам найдёт его по нику; если нет — создадите новый.";
    case "PASS_PRICE":
      if (single && single > MAX_PASS_NET) {
        return `Для ${single} R$ нужны пассы ценой ${passPricesText(single)} — после комиссии Roblox придёт ровно ${single}. Инструкция покажет эти же числа.`;
      }
      return single
        ? `Для ${single} R$ поставьте цену пасса ${passPriceFor(single)} R$ — после комиссии Roblox придёт ровно ${single}. Инструкция покажет это же число.`
        : "Цену и количество пассов посчитает инструкция после покупки — для крупных номиналов их несколько.";
    case "PASS_FREE":
      return "Создать геймпасс бесплатно — это делается в самом Roblox за пару минут, инструкция придёт в чат заказа.";
    case "PLACE_PRIVATE":
      return "Плейс может быть закрытым — главное, чтобы пасс был в продаже с нужной ценой.";
    case "WAIT_TIME":
      return gp
        ? `${robuxWaitShort()} Проверить: roblox.com/transactions → строка Pending Robux.`
        : "Код приходит в чат заказа сразу после того, как вы пришлёте туда код получения. Робуксы зачисляются сразу после активации.";
    case "BONUS":
      return "К этому заказу 100 R$ не добавляются: придёт ровно купленный номинал. 100 R$ — бонус в нашем магазине, как его получить, расскажем в чате заказа после покупки.";
    case "COMMISSION":
      return ctx.amount
        ? `Комиссию Roblox берём на себя: придёт ровно ${ctx.amount} R$.`
        : "Комиссию Roblox берём на себя: придёт ровно купленный номинал.";
    case "PASSWORD_SAFETY":
      return "Пароль, почта, телефон и паспорт не нужны — только ник Roblox. Пополнение через геймпасс — обычная покупка внутри Roblox, за неё не банят.";
    case "GIFT_OTHER":
      return "Да, можно на другой аккаунт: в инструкции укажите ник того, кому дарите. Несколько заказов — разные ники, у каждого заказа свой код.";
    case "CHILD":
      return "Да, справится: инструкция пошаговая, с картинками. Если что-то не получится — пусть напишет в чат заказа, поможем.";
    case "DEVICE":
      return "Подходит любое устройство: телефон, планшет, ПК. Подписки и возраст аккаунта (Kids, Select) не мешают.";
    case "SHELF_LIFE":
      return "Можно оформить сейчас, а активировать позже. Когда будете готовы — пришлите код получения в чат заказа.";
    case "MESSENGER":
      return `Всё проходит в чате заказа на Wildberries, отдельный мессенджер не нужен. ${CHAT_HOW}`;
    case "STOCK_PRICE":
      return "Цена фиксированная. 300 R$ больше не продаём; есть 500, 800, 1000, 1200 и 2000 R$.";
  }
}

/** Одни и те же слова покупатели пишут десятком способов — приводим к одному. */
export function normalizeQuestion(text: string): string {
  return ` ${text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim()} `
    .replace(/(гейм|гем|геим|гейп|game)\s?-?\s?(пасс?|пас|pass)[а-яa-z0-9]*/g, "геймпасс")
    .replace(/роб[ао]?(кс|кс|акс)[а-яa-z0-9]*|роблокс[а-яa-z0-9]*|робукс[а-яa-z0-9]*|робакс[а-яa-z0-9]*|роблукс[а-яa-z0-9]*|робоксы?/g, "робуксы")
    .replace(/кью ?ар|кюар|qr\s?-?/g, "qr ");
}

/* Правила. Ответ на вопрос «или — или» складывается из двух тем, а не из одной.
   Исключающие (`reject`, `human`) идут первыми и выигрывают целиком: код в
   вопросе и жалобу на заказ шаблоном закрывать нельзя. Короткие слова (вк, тг,
   пк) ищем только целиком: «вк» сидит внутри «доставкой». */
const B = "(?:^|[^а-яa-z0-9])";
const E = "(?=$|[^а-яa-z0-9])";
const word = (alts: string) => new RegExp(`${B}(?:${alts})${E}`);

const RULES: Array<{ topic: QuestionTopic; action: QuestionAction; re: RegExp }> = [
  // Шестизначный код получения: «005182», «595 081», «026 720».
  { topic: "CODE_IN_QUESTION", action: "reject", re: /(?:^|\D)\d{3} ?\d{3}(?:\D|$)/ },
  { topic: "REFUND", action: "human", re: /(верн[иу]те|вернуть|вернут(ся)? деньги|деньги верн|возврат|отменить|отменил|отменяют)/ },
  // «Доставлен, а ничего нет» — не беда: товар цифровой, ответ готов.
  { topic: "DELIVERY_FORMAT", action: "answer", re: new RegExp(`(${B}доставлен|${B}доставил|за дверью|не приехал|ничего не приехало|когда заказ при)`) },
  {
    topic: "ORDER_PROBLEM",
    action: "human",
    re: /(не приш|не приход|не поступ|не зачисл|не выкуп|не купил|не (так и )?купили|робуксы (так и )?(нет|нету)|нету робукс|до сих пор|(сутки|день|дня|дней|недел[а-яa-z0-9]*|часов) (уже )?(прошл|прош|идут)|(прошл[а-яa-z0-9]*|пошл[а-яa-z0-9]*|прош[а-яa-z0-9]*) (уже )?(\d+|сутки|целый день|день|недел)|уже \d+ (дн|час)|не отвеча|не ответил|никто не ответил|не работает|не грузит|не загруж|не открыва|не получа|не могу|не можем|не смогл|не получилось|задерж|так долго|где мои|не нашл|удалили|ошибк|не найден|неверн|неправильн|не видит|не пришел|не прише|старый аккаунт|не тот аккаунт|не на тот|транзакц[а-я]* .*(нет|нету|ничего))/,
  },
  { topic: "CHILD", action: "answer", re: /(ребенок|ребенку) (может|сможет|сам)/ },
  { topic: "GIFT_OTHER", action: "answer", re: /(подруг|другому|другой аккаунт|другой человек|на другого|двум|себе, а)/ },
  { topic: "COMMISSION", action: "answer", re: /(комисс|30 ?%|придет 840|придет ровно|придут ровно|ровно 1000)/ },
  { topic: "BONUS", action: "answer", re: /(в подар(ок|ка|ке|ком)|подарк|бонус|\+ ?100|1100|600 |900|еще 100|100 ?(р|r)\b|100 робуксы? в)/ },
  { topic: "PASS_READY", action: "answer", re: /(уже (создан|есть|сделан)[а-яa-z0-9]* геймпасс|геймпасс (уже )?есть|геймпасс заранее|заранее .*геймпасс|старый геймпасс)/ },
  { topic: "PASS_PRICE", action: "answer", re: /(какую цену|сколько (нужно )?постав|цен[а-яa-z0-9]* (на )?геймпасс|на сколько (делать|создать)|где \d+ робуксы|геймпасс на \d+|715|1429|1143)/ },
  { topic: "PASS_FREE", action: "answer", re: /(платн|бесплатн)/ },
  { topic: "PLACE_PRIVATE", action: "answer", re: /(плейс|приватн|закрыт[а-яa-z0-9]* игр)/ },
  { topic: "PASSWORD_SAFETY", action: "answer", re: /(парол|паспорт|обман|безопасн|данные потреб|какие данные|забан|бан)/ },
  { topic: "GAMEPASS_OR_CODE", action: "answer", re: /(через геймпасс|через код|геймпасс[а-яa-z0-9]* (или|и) .*(код|моментал)|код[а-яa-z0-9]* (или|и) .*геймпасс|^ ?геймпасс ?\? ?$|нужен ли .*геймпасс|для (этого|данного) товара нужен|надо .*геймпасс|создавать .*геймпасс|без геймпасс|относится .*геймпасс|два варианта|каким способом|через бли|какой .*способ)/ },
  { topic: "WAIT_TIME", action: "answer", re: /(сколько .*(ждать|дней|час|придут|приход|поступ|идут|идти|выкупа)|через сколько|когда (они )?(придут|приход|будут)|долго ждать|быстро поступ|моментально|7 дней|5-7|недел[яю]|120 час|в течени[ие] скольк|промежуток|будут идти)/ },
  { topic: "DELIVERY_FORMAT", action: "answer", re: /(курьер|физическ|виртуальн|на пвз|пвз|адрес|привез|через инет|подарочн[а-яa-z0-9]* карт)/ },
  { topic: "DEVICE", action: "answer", re: new RegExp(`(айпад|ipad|телефон|компьютер|kids|кидс|select|селект|selekt|возраст|${B}пк${E}|${B}пс${E}|${B}pc${E})`) },
  { topic: "SHELF_LIFE", action: "answer", re: /(срок|сколько дней можно|не активировать|к вечеру|до нового года|устар|лежать|месяц назад)/ },
  { topic: "MESSENGER", action: "answer", re: new RegExp(`(мессенджер|телеграм|вконтакте|${B}тг${E}|${B}вк${E}|${B}vk${E}|${B}макс[а-яa-z0-9]*${E})`) },
  { topic: "WHERE_CHAT", action: "answer", re: /(где .*чат|чат (с )?продавц|чат товара|чат покуп|что за чат|открыть чат|найти чат|как (с вами )?связат|как написать|куда .*(писать|написать|отправ|присл|вводить код)|поддержк|код сюда|сюда\??$|ник сюда|отправить код|код отправить|код вам|(выслать|дайте|пришлите) код|код получения)/ },
  { topic: "STOCK_PRICE", action: "answer", re: /(подешевле|скидк|в наличии|в продаже|300 ?(рб|робуксы|r))/ },
  { topic: "HOW_TO_GET", action: "answer", re: /(как (это |вся )?(работает|получить|получать|получ|активир|пользоват|сделать|создать)|как .*геймпасс|что (дальше|нужно делать|делать)|инструкц|куда .*код|ввести код|я заказал|оплатил|схема|надеюсь .*ответ)/ },
];

/** Тема-уточнение гасит общую: «сколько дней можно не активировать» — про
 *  срок годности, а не про то, сколько ждать робуксы. */
const SUPPRESS: Partial<Record<QuestionTopic, QuestionTopic[]>> = {
  SHELF_LIFE: ["WAIT_TIME"],
  PASS_READY: ["GAMEPASS_OR_CODE"],
  PASS_PRICE: ["GAMEPASS_OR_CODE"],
};

/** Сколько тем максимум склеиваем в один ответ. */
const MAX_TOPICS = 2;

export function classifyQuestion(input: {
  text: string | null | undefined;
  nmId?: number | null;
  productName?: string | null;
}): QuestionReply | null {
  const raw = (input.text ?? "").trim();
  if (raw.length < 3) return null;
  const text = normalizeQuestion(raw);
  const ctx = { kind: cardKindOf(input.nmId), amount: denominationOf(input.productName) };
  const hits = RULES.filter((rule) => {
    if (ctx.kind === "code" && ["PASS_PRICE", "PASS_READY", "PASS_FREE", "PLACE_PRIVATE"].includes(rule.topic)) return false;
    return rule.re.test(text);
  });
  if (hits.length === 0) return null;
  const found = new Set(hits.filter((h) => h.action === "answer").map((h) => h.topic));
  const muted = new Set([...found].flatMap((t) => SUPPRESS[t] ?? []));
  const answers = [...found].filter((t) => !muted.has(t));
  const first = hits[0];
  if (first.action !== "answer") {
    // Черновик для человека — шаблон этой темы; админ правит или шлёт как есть.
    const topics = [first.topic];
    return { topic: first.topic, topics, action: first.action, text: topics.map((t) => templateText(t, ctx)).join("\n\n") };
  }
  const topics = answers.slice(0, MAX_TOPICS);
  return { topic: topics[0], topics, action: "answer", text: topics.map((t) => templateText(t, ctx)).join("\n\n") };
}
