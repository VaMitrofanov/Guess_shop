export {};

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Один язык для ВСЕХ push-уведомлений админам.
 *
 * 02.09.2026 владелец прислал скрин, где подряд идут три сообщения об одном
 * заказе: карточка активации `📦 ЗАКАЗ`, алерт `🚨 VK-бот упал` и карточка
 * выкупа `📦 ЗАКАЗ` — три разных заголовка, три набора эмодзи и ни одной
 * общей строки, по которой их можно связать глазом.
 *
 * `formatAdminNotice` + `orderRef` (`bots/shared/notify-format.ts`) это чинят,
 * но чинят ровно до следующего места, где кто-то соберёт сообщение руками.
 * Тест держит границу: каждый отправитель push'ей обязан звать форматтер, и ни
 * в одном не должно остаться самодельной шапки-баннера.
 *
 * Экраны админ-хаба (`bots/tg/admin/*`) сюда НЕ входят: это интерфейс, который
 * админ открывает сам, а не поток входящих сообщений.
 */

const ROOT = join(__dirname, "..", "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

/**
 * Каждый файл, который шлёт админам push-сообщения. С 26.12.2026 обычный увед
 * уходит через `sendAdminNotice` (`admin-notice.ts`): тема, звук, ответ на
 * карточку заказа и «Открыть в TWA» — там же, где текст.
 */
const PUSH_SENDERS = [
  "bots/shared/admin.ts",
  "bots/shared/admin-notice.ts",
  "bots/shared/admin-order-card.ts",
  "bots/shared/buyout-notice.ts",
  "bots/shared/code-stock-alert.ts",
  "bots/shared/handoff-sweep.ts",
  "bots/shared/handoff.ts",
  "bots/shared/hosting-billing.ts",
  "bots/shared/notice-delivery.ts",
  "bots/shared/order-status-refused.ts",
  "bots/shared/payment-outbox.ts",
  "bots/shared/payment-worker-notices.ts",
  "bots/shared/wb-delivery-admin-notify.ts",
  "bots/shared/wb-token-watch.ts",
  "bots/tg/ai-budget.ts",
  "bots/tg/giveaways.ts",
  "bots/tg/handlers.ts",
  "bots/tg/order-contacts-tg.ts",
  "bots/tg/watch-list.ts",
  "bots/vk/handlers.ts",
  "src/auth.ts",
  "src/lib/codes/admin-notify.ts",
  "src/lib/gamepass-key-admin-notify.ts",
  "src/lib/partner-buyout-notify.ts",
];

describe("единый язык уведомлений админам", () => {
  it.each(PUSH_SENDERS)("%s собирает увед общей формой", (file) => {
    expect(read(file)).toMatch(/formatAdminNotice|sendAdminNotice|NoticeArgs|: AdminNotice/);
  });

  // «Делать ничего не нужно» и «кто выкупил» сайт отдаёт общему ядру, своей формы у него нет.
  it.each(["src/lib/buyout-admin-notify.ts", "src/lib/notice-delivery.ts", "src/lib/admin-card.ts"])("%s — обёртка над bots/shared", (file) => {
    const source = read(file);
    expect(source).toContain("../../bots/shared/");
    expect(source).not.toMatch(/formatAdminNotice|sendTelegramMessage/);
  });

  /**
   * Самодельная шапка — это либо `📦 <b>ЗАКАЗ …`, либо линейка `━━━`, которой
   * раньше отбивали заголовок. И то и другое ставит сообщение вне общего
   * потока: значок перестаёт кодировать срочность, а зона исчезает.
   */
  it.each(PUSH_SENDERS)("%s не рисует свою шапку-баннер", (file) => {
    const source = read(file);
    // `bots/tg/handlers.ts` содержит линейку в сообщении ПОКУПАТЕЛЮ (расчёт
    // бонуса) — это не админский push, и общий язык на него не распространяется.
    const adminBanner = source.match(/`📦 <b>ЗАКАЗ/g) ?? [];
    expect(adminBanner).toHaveLength(0);
  });

  it("значок кодирует только срочность — своих эмодзи-заголовков нет", () => {
    const admin = read("bots/shared/admin.ts");
    for (const banner of ["🚨 <b>", "🆘 <b>ОБРАЩЕНИЕ", "🔷 <b>ПРЯМОЙ ЗАКАЗ", "🔷 <b>ЗАЯВКА"]) {
      expect(admin).not.toContain(banner);
    }
  });

  /**
   * Ключ заказа обязан стоять в КАЖДОМ сообщении о заказе: именно он делает
   * три сообщения одним делом, даже когда ветка не собралась (корень удалён,
   * заказ не DBS, Telegram отказал в reply).
   */
  it.each([
    "bots/shared/admin.ts",
    "bots/tg/handlers.ts",
    "bots/shared/admin-order-card.ts",
    // Общие сборщики обоих ботов и сайта (26.12.2026).
    "bots/shared/order-notices.ts",
    "bots/shared/key-notices.ts",
    "bots/shared/buyout-notice.ts",
    "bots/shared/notice-delivery.ts",
    "src/auth.ts",
  ])("%s ставит ключ заказа через orderRef", (file) => {
    expect(read(file)).toContain("orderRef(");
  });
});

/**
 * Кто сам выбирает получателей (`adminTargets`), а значит сам отвечает за ветку
 * заказа и кнопки. Обычному уведу это не нужно — `sendAdminNotice`. Новый файл
 * здесь — только с причиной, почему общий отправитель не подходит.
 */
const OWN_DELIVERY: Record<string, string> = {
  "bots/shared/admin-route.ts": "сам маршрут",
  "bots/shared/admin-notice.ts": "общий отправитель",
  "bots/shared/handoff-sweep.ts": "напоминание «клиент ждёт ответа»: новое заменяет прошлое",
  "bots/shared/order-card-live.ts": "карточка «ждёт выкупа» правится на месте",
  "bots/shared/admin.ts": "обращение (склейка сообщений) и карточки с фото",
  "bots/shared/payment-outbox.ts": "только проверка, что получатели есть",
  "bots/shared/wb-ai-cards.ts": "карточка ИИ с ответом клиенту",
  "bots/shared/wb-delivery-admin-notify.ts": "живая карточка DBS и переписка из чата WB",
  "bots/tg/handlers.ts": "скриншот к обращению",
  "bots/tg/notice-stats-report.ts": "недельный отчёт об уведах",
  "bots/tg/pa-ai.ts": "карточка «передал вам» с правкой на месте",
  "bots/tg/watch-list.ts": "закреплённый список",
  "bots/tg/wb-morning-digest.ts": "утренняя сводка",
  "bots/tg/worker-jobs.ts": "суточная сводка «Ленты»",
  "src/lib/codes/admin-notify.ts": "коды: повтор простым текстом, если Telegram не принял",
  "src/lib/partner-buyout-notify.ts": "сводка партнёра",
};

it("обычный увед не выбирает получателей сам", () => {
  const files = execFileSync("grep", ["-rlE", "adminTargets(ForNotice)?\\(", "--include=*.ts", "--include=*.tsx", "--exclude-dir=node_modules", "--exclude-dir=__tests__", "bots", "src"], { cwd: ROOT, encoding: "utf8" })
    .trim().split("\n").sort();
  expect(files).toEqual(Object.keys(OWN_DELIVERY).sort());
});

describe("алерт об упавшем боте называет МЕСТО, а не только текст ошибки", () => {
  const admin = read("bots/shared/admin.ts");

  /**
   * 02.09.2026 покупательница получила «Произошла ошибка», а алерт сказал ровно
   * `Code №10 — Internal server error`: слова VK, а не наш вызов. Логи
   * контейнера уехали вместе с раскаткой, и чинить стало нечего.
   */
  it("берёт первый кадр нашего стека", () => {
    expect(admin).toContain("function ourStackFrame");
    const frame = admin.slice(admin.indexOf("function ourStackFrame"));
    expect(frame).toContain("node_modules");
  });

  it("показывает, что прислал юзер, и метод внешнего API", () => {
    const notify = admin.slice(admin.indexOf("export async function notifyBotError"));
    expect(notify).toContain("Прислал:");
    expect(notify).toContain("apiMethodOf");
  });

  it("оба бота передают текст сообщения в алерт", () => {
    expect(read("bots/tg/bot.ts")).toContain("input");
    expect(read("bots/vk/bot.ts")).toContain("input:");
  });
});
