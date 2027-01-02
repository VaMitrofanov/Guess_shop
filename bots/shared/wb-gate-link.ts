/** The guide reads two independent query params:
 *
 *   `skip=1`  — open straight on the code form instead of the marketing intro.
 *   `code=…`  — the code itself, which the guide verifies and then jumps all
 *               the way to the instruction. It is only honoured when `skip` is
 *               also set (see `wbCodeFromUrl` in `src/app/guide/page.tsx`).
 *
 * So a link carrying a code needs both, and the buyer types nothing. Every bot
 * surface already builds it this way; the DBS gate is the last one to join. */
export function wbGateUrl(code: string, origin = "https://robloxbank.ru"): string {
  return `${wbGuideOrigin(origin)}/guide?source=wb&skip=1&code=${encodeURIComponent(code)}`;
}

function wbGuideOrigin(origin = "https://robloxbank.ru"): string {
  return origin.replace(/\/$/, "");
}

/**
 * Ссылка гейта для чата WB — без `&`.
 *
 * С 16.09.2026 WB экранирует текст чата: `&` доходит до покупателя как
 * `&amp;`, и ссылка `…&skip=1&code=…` открывается с параметрами `amp;skip` и
 * `amp;code` — код не подставляется (21.09: 14 из 42 гейтов DBS открыты
 * именно так). Короткий адрес `/wb/<код>` обходится без `&` вовсе, а
 * `src/app/wb/[...slug]/route.ts` разворачивает его в полный адрес гайда.
 * Ветка ключа — сегментом `/key`, ник — единственным параметром `?u=`.
 */
export function wbGateShortUrl(
  code: string,
  origin = "https://robloxbank.ru",
  opts: { nick?: string | null; stage?: "key" | null } = {},
): string {
  const stage = opts.stage === "key" ? "/key" : "";
  const nick = opts.nick ? `?u=${encodeURIComponent(opts.nick)}` : "";
  return `${wbGuideOrigin(origin)}/wb/${encodeURIComponent(code)}${stage}${nick}`;
}

const GATE_URL_IN_TEXT_RE =
  /https?:\/\/([a-z0-9.-]+)\/guide\?source=wb&skip=1&code=([A-Z0-9]{7})((?:&(?:username|stage)=[^\s&]*)*)/gi;

/**
 * Текст, который WB доставит покупателю без искажений.
 *
 * WB экранирует `"` → `&#34;`, `&` → `&amp;`, `'` → `&#39;` (с 16.09.2026, и
 * в наших сообщениях, и в сообщениях покупателей). Поэтому прямые кавычки
 * становятся «ёлочками», апостроф — типографским, а ссылки гайда — короткими.
 * Функция идемпотентна: повторный прогон ничего не меняет. Её зовёт
 * единственная точка отправки (`sendBuyerChatMessage`) и зеркало консоли,
 * чтобы сверка «наше сообщение ↔ эхо WB» видела один и тот же текст.
 */
export function wbChatSafeText(text: string): string {
  return text
    .replace(GATE_URL_IN_TEXT_RE, (_match, host: string, code: string, tail: string) => {
      const params = new URLSearchParams(tail.replace(/^&/, ""));
      return wbGateShortUrl(code, `https://${host}`, {
        nick: params.get("username"),
        stage: params.get("stage") === "key" ? "key" : null,
      });
    })
    .replace(/"([^"\n]*)"/g, "«$1»")
    .replace(/"/g, "”")
    .replace(/'/g, "’");
}

/** Fallback for a buyer whose link did not open. `source=wb` is not decoration:
 * it switches `/guide` into the WB mode (`isWB` in `src/app/guide/page.tsx` —
 * code gate, bot buttons); a bare `/guide` is the generic instruction.
 * (До 02.11.2026 по этому query Traefik ещё вёл в отдельный контейнер Guide —
 * его больше нет, `/guide` отдаёт Web.) */
export function wbGuideFallbackUrl(origin?: string): string {
  return `${wbGuideOrigin(origin)}/guide?source=wb`;
}

/** Owner-approved wording (16.08.2026). Kept byte-identical across the console
 * button, the auto-reply worker and anything sent by hand from the WB cabinet,
 * so a buyer never sees two different scripts for the same step.
 *
 * Просьба прислать код ТЕКСТОМ — не украшение: код вынимается из текста
 * сообщения (`extractDeliveryCode`), а присланный скриншот для нас пустой, и
 * заказ молча встаёт до ручного разбора. Пример показан в обоих написаниях,
 * потому что WB показывает код с пробелом, а вводить его привычно слитно —
 * принимаются оба, и выбор написания не должен становиться ещё одним вопросом.
 *
 * Длина названа диапазоном 5–7: WB отгружал коды всех трёх длин, и покупатель
 * с семизначным кодом, прочитавший «5-6-значный», решает, что у него не тот
 * код. */
export function wbCodeRequestMessage(): string {
  return [
    // Первой строкой (13.12.2026, холст пути клиента, этап 1): снимает «где курьер?»
    // раньше, чем покупатель успеет спросить. Раньше та же мысль стояла в конце.
    WB_CODE_REQUEST_LEAD,
    "Для успешного получения заказа просим прислать код доставки — это 5-7 цифр"
    + " в разделе «Доставки» приложения Wildberries, рядом с QR-кодом.",
    "Код необходимо направить в этот чат ТЕКСТОМ, ровно так, как он показан в приложении:"
    + " 111 111 или 111111. Скриншот или фото кода мы прочитать не сможем.",
  ].join("\n");
}

/** Первая строка просьбы кода — по ней `isAutoSellerText` узнаёт наш автотекст. */
export const WB_CODE_REQUEST_LEAD = "Здравствуйте! Доставка онлайн — курьера не будет.";

/** The single message a DBS buyer receives after the operator sends the gate.
 * Shared by the console action and the auto-gate worker so the two can never
 * drift into telling buyers different things.
 *
 * Sent only once the delivery is actually closed on WB — the words "заказ
 * подтверждён" are a statement about WB's own state, and on 20.08 they went out
 * on an order WB had just rejected. `tryAutoGate` and the console action both
 * enforce that now; this text may be trusted to mean it.
 *
 * Deliberately names no messenger: Wildberries penalises sellers for steering
 * buyers to outside platforms, so the page itself introduces the next step. */
/** Код как «номер заказа» в начале сообщения (01.11.2026).

Покупатель переходит по ссылке, а код, который сидит внутри неё, забывает. Потом
пишет в поддержку всё, кроме кода, — и заказ ищут вручную по нику и сумме.
Поэтому код назван отдельной строкой сразу под подтверждением, и сказано,
зачем его хранить. Слитно, как он вводится: так его копируют целиком.

Подпись «Код вашего заказа:» знает `redactWbChatText` — в сохранённой
переписке код маскируется и в этой строке. */
export function wbOrderCodeLines(code: string): string[] {
  return [
    `Код вашего заказа: ${code}`
    + "\nСохраните его. Если напишете нам по этому заказу — назовите код, так мы сразу найдём ваш заказ.",
  ];
}

/** Первая строка гейта. По ней сверка находит эхо отправленного гейта в ленте
 * чата WB (`verifyGateDelivery`) — текст и поиск обязаны совпадать. */
/** Лимит WB на одно сообщение в чате. 12.11.2026 гейт с извинением и строкой
 * про общий чат вышел в 1018 символов — WB ответил 400 без объяснений. */
export const WB_CHAT_MESSAGE_MAX = 1000;

export const WB_GATE_MESSAGE_LEAD = "Спасибо, код доставки получен!";

export function wbGateMessage(
  code: string,
  denomination: number | null,
  origin?: string,
  sibling?: WbOrderSibling | null,
  opts: { codeFromSibling?: boolean; sharedChat?: boolean; late?: boolean } = {},
): string {
  const amount = denomination ? `${denomination.toLocaleString("ru-RU")} R$` : "ваш номинал";
  const multi = Boolean(sibling && sibling.total > 1);
  return [
    // Ссылка опоздала по нашей вине (12.11.2026: заказы корзин ждали её до
    // трёх недель) — человек должен услышать это первым, а не догадываться.
    `${WB_GATE_MESSAGE_LEAD} Заказ подтверждён, ${amount} готовы к зачислению.`
    + (opts.late ? " Простите за задержку — ссылка не пришла сразу по нашей ошибке." : ""),
    // Ссылка — сразу после «код получен», своей «плашкой» (13.12.2026, холст
    // пути клиента, этап 2): чат WB без оформления, плашка = пустые строки.
    `Ваша ссылка — код в ней уже подставлен:\n${wbGateShortUrl(code, origin)}`,
    ...wbOrderCodeLines(code),
    // Чат один на всю покупку (12.11.2026): без этой строки вторая ссылка
    // в том же чате выглядит как повтор первой.
    ...(opts.sharedChat && multi
      ? ["У Wildberries один чат на всю покупку: ссылки на все заказы приходят сюда, у каждого свой код."]
      : opts.codeFromSibling && multi
        ? ["Код доставки мы получили в соседнем чате вашей покупки — сюда его присылать не нужно."]
        : []),
    ...wbSiblingLines(sibling),
    // Геймпасс назван прямо здесь: до страницы покупатель доходит с уже
    // сложившимся ожиданием «сейчас просто скажу ник», а без геймпасса
    // зачислить Robux физически нельзя — это половина инструкции.
    "По ссылке: ваш ник Roblox и геймпасс — через него приходят Robux. Пароль от Roblox не нужен.",
    `Не открылась — перейдите на ${wbGuideFallbackUrl(origin)} и введите код: ${code}`,
  ].join("\n\n");
}

/** Одна покупка на Wildberries может содержать несколько наших карточек: WB
 * заводит на каждую отдельный заказ и отдельный чат, а `orderUid` у них общий.
 * Позиция считается по нему. */
export type WbOrderSibling = { index: number; total: number };

/** Позиция заказа среди своих же — по возрастанию `wbOrderId`, потому что WB
 * нумерует заказы одной покупки подряд, и покупатель видит их в том же порядке.
 * `wbOrderId` — строка (int64 не переживает JSON), поэтому сначала по длине,
 * иначе «9» окажется после «10». Одиночный заказ позиции не имеет: сообщение о
 * нескольких заказах не должно появляться там, где заказ один. */
export function wbSiblingPosition(
  wbOrderId: string,
  siblings: { wbOrderId: string }[],
): WbOrderSibling | null {
  if (siblings.length < 2) return null;
  const ordered = siblings
    .map((s) => s.wbOrderId)
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const index = ordered.indexOf(wbOrderId);
  if (index < 0) return null;
  return { index: index + 1, total: ordered.length };
}

/** Покупателю двух карточек нужно сказать вслух, что заказа два и они не
 * связаны.
 *
 * 21.08 покупательница взяла две карточки на два аккаунта Roblox, оформила
 * первую и написала: «во втором чате висит ник из первого заказа, как оформить
 * второй». Ссылки в обоих чатах выглядели одинаково, и ничто в тексте не
 * намекало, что ник указывается для каждого заказа свой. */
function wbSiblingLines(sibling?: WbOrderSibling | null): string[] {
  if (!sibling || sibling.total < 2) return [];
  // 01.11.2026: можно на один аккаунт, можно на разные — так и сказано, без
  // «независимы» (слово путало). После оформления этого заказа страница сама
  // предложит следующий одной кнопкой.
  return [
    `Это заказ ${sibling.index} из ${sibling.total} в вашей покупке.`
    + " Робуксы можно получить на один аккаунт Roblox или на разные — у каждого заказа своя ссылка."
    + " Оформите этот заказ по ссылке ниже, а следующий страница предложит сама, одной кнопкой.",
  ];
}

/** Код соседа для этого заказа WB не принял — у заказа свой код доставки. */
export function wbSiblingOwnCodeMessage(sibling?: WbOrderSibling | null): string {
  const which = sibling && sibling.total > 1 ? `заказа ${sibling.index} из ${sibling.total}` : "этого заказа";
  return [
    `Здравствуйте! Для ${which} в вашей покупке у Wildberries свой код доставки — код из соседнего чата к нему не подошёл.`,
    "Пришлите, пожалуйста, сюда код доставки именно этого заказа: 5-7 цифр в разделе «Доставки» приложения"
    + " Wildberries, рядом с QR-кодом этого заказа. Текстом, как он показан: 111 111 или 111111.",
  ].join("\n\n");
}

/** WB пока не принимает код, но мы всё ещё пробуем.
 *
 * Отдельно от `wbCodeRetryMessage`: там мы сдались и ждём другой код, здесь —
 * работа продолжается. 22.08 покупатель получил «код не подошёл» через восемь
 * минут, хотя тот же самый код WB принял через четыре часа; сообщение, которое
 * выглядит как тупик, отправляет человека в поддержку и в отзыв. Просьба
 * перепроверить код остаётся — опечатку исправит только покупатель, — но она
 * не главная мысль сообщения. */
export function wbCodeRecheckMessage(): string {
  return [
    "Мы получили ваш код и продолжаем закрывать доставку — Wildberries пока его не принимает,"
    + " так бывает при задержках на их стороне.",
    "Делать ничего не нужно: мы повторим ещё несколько раз в ближайшие часы и сразу пришлём"
    + " ссылку на получение заказа.",
    "Если код мог быть набран с ошибкой — пришлите его ещё раз текстом: это 5-7 цифр в приложении"
    + " Wildberries, раздел «Доставки», рядом с QR-кодом вашего заказа.",
  ].join("\n\n");
}

/** WB отклонил код, который прислал покупатель.
 *
 * Отдельное сообщение вместо гейта: пока доставка не закрыта, писать «заказ
 * подтверждён» нельзя (20.08 именно так и произошло — WB отклонил код, а
 * покупатель получил подтверждение и ссылку). Просим прислать код заново и
 * называем, где он лежит, — чаще всего присылают номер заказа или случайные
 * цифры. */
export function wbCodeRetryMessage(): string {
  return [
    "К сожалению, этот код доставки не подошёл — Wildberries его не принял.",
    "Пожалуйста, проверьте и пришлите код ещё раз текстом, как он показан в приложении"
    + " (111 111 или 111111): это 5-7 цифр в приложении Wildberries, раздел «Доставки»,"
    + " рядом с QR-кодом вашего заказа.",
    "Как только код подойдёт, сразу пришлём ссылку на получение — заказ никуда не денется.",
  ].join("\n\n");
}

/** Nudge for a buyer whose gate link is still unopened.
 *
 * Two of them go out — three hours and a day after the link — and then it
 * stops: a silent buyer gets help, not pestering. Same rule as the gate message
 * itself, no messenger is named; WB penalises sellers for steering buyers off
 * the platform, and the page introduces the next step by itself. */
export function wbGateReminderMessage(
  code: string,
  denomination: number | null,
  level: number,
  origin?: string,
  sibling?: WbOrderSibling | null,
): string {
  const amount = denomination ? `${denomination.toLocaleString("ru-RU")} R$` : "ваш номинал";
  /* Третье напоминание (неделя) говорит не то же самое третий раз, а другое.
     Оба возврата, которые мы получили, пришли из этого хвоста, и оба с одним
     текстом: «не знаю, как сделать геймпасс». Значит повторять инструкцию
     бессмысленно — человек её видел. Работает здесь только предложение
     сделать это вместе, поэтому ссылка уходит на второй план, а чат — на
     первый. */
  const opening = level === 1
    ? `Напоминаем: ваши ${amount} ждут получения.`
    : level === 2
      ? `Ваши ${amount} всё ещё не получены — заказ открыт, забрать можно в любой момент.`
      : `Ваши ${amount} по-прежнему ждут вас — заказ никуда не делся и не сгорит.`;
  if (level >= 3) {
    return [
      opening,
      ...wbOrderCodeLines(code),
      ...wbSiblingLines(sibling),
      "Чаще всего люди останавливаются на одном шаге — создать геймпасс в Roblox."
        + " Если дело в нём, просто напишите в этот чат «помогите» — проведём по шагам"
        + " и всё получится. Отвечает живой человек.",
      "Если удобнее самому — вот ссылка, код в ней уже подставлен:",
      wbGateShortUrl(code, origin),
    ].join("\n\n");
  }
  return [
    opening,
    ...wbOrderCodeLines(code),
    ...wbSiblingLines(sibling),
    "Откройте ссылку — код уже подставлен, вводить его вручную не нужно:",
    wbGateShortUrl(code, origin),
    `Если ссылка не открылась, перейдите на ${wbGuideFallbackUrl(origin)} и введите код: ${code}`,
    level === 1
      ? "На странице будет вся инструкция: указать ник Roblox, куда зачислить Robux,"
        + " и создать геймпасс по инструкции — именно через него приходят Robux."
      : "Если что-то не получается — напишите прямо в этот чат, поможем и разберёмся вместе.",
  ].join("\n\n");
}

/* ─────────────────────────────────────────────────────────────────────────────
   Режим отмены (27.10.2026). Код доставки в этом режиме не закрывает доставку,
   а уходит оператору: отказ на WB оформляется тем же кодом. Поэтому просим его
   ТЕКСТОМ, как обычно, — скрины и «зашифрованные» цифры больше не нужны.
   ───────────────────────────────────────────────────────────────────────── */

/** Сообщение покупателю, когда отмену включили кнопкой в TWA. Командой из
 * кабинета WB оператор пишет покупателю сам — тогда бот молчит. */
export function wbCancelAcceptedMessage(opts: { hasCode: boolean }): string {
  return opts.hasCode
    ? "Хорошо, оформляем отмену заказа. Код доставки у нас есть — менеджер оформит отказ на Wildberries,"
      + " деньги вернёт сам Wildberries."
    : "Хорошо, оформляем отмену заказа. Пришлите сюда, пожалуйста, код доставки — 5-7 цифр в разделе"
      + " «Доставки» приложения Wildberries, рядом с QR-кодом. Можно обычным текстом: заказ"
      + " подтверждать мы не будем, по этому коду менеджер оформит отказ, и Wildberries вернёт деньги.";
}
