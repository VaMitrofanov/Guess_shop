import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QUEST, questForkScreen } from "../../bots/shared/gamepass-quest";

/* Прямой заказ не может быть принят с пассом не по цене.
 *
 * `DIR-39544969` (08.09.2026): заказ на 200 R$ уехал в очередь выкупа с пассом
 * на 715 R$ — ценой заказа на 500. Проверка в проекте была, но ровно на тех
 * путях, по которым этот заказ не шёл:
 *
 *   сайт            → validateCheckoutGamepass, жёсткий throw
 *   бот, ссылка     → жёсткий отказ «нужна ровно N R$»
 *   бот, кнопка     → ТЕКСТОВОЕ предупреждение, кнопка «Оформить» жива
 *
 * Плюс прайс-гард выкупа, который в ручном цикле не срабатывает никогда:
 * кнопка «Выкуплено» цену не сверяет.
 */

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const botOrder = read("src/lib/canonical-bot-order.ts");
const tg = read("bots/tg/handlers.ts");
const vk = read("bots/vk/handlers.ts");
const quest = read("bots/shared/gamepass-quest.ts");
const screen = read("src/app/twa/_components/screens/OrdersScreen.tsx");
const presentation = read("src/lib/order-presentation.ts");
const adminCards = read("bots/shared/admin.ts");
const crons = read("bots/tg/crons.ts");
const directPlan = read("bots/shared/direct-plan.ts");

describe("Сервер перепроверяет пасс перед созданием заказа", () => {
  it("гейт стоит в каноническом создателе заказа бота", () => {
    expect(botOrder).toContain("await assertIntentGamepassStillValid(input.intentId, input.platform, input.subject);");
  });

  it("сверяются цена, продавец и «в продаже» — общим правилом приёма, по всему набору", () => {
    // С 24.09.2026 — тот же модуль, что у гейта ВБ и кассы сайта.
    expect(botOrder).toContain("acceptGamepasses({");
    expect(botOrder).toContain("isActive: pass.isForSale !== false");
    expect(botOrder).toContain("if (accepted.ownerSwitchedFrom)");
  });

  it("пасс из закрытого заказа не отказ — постоянные клиенты присылают свой прошлый пасс", () => {
    // С 21.10 выкуп с разных аккаунтов; запрет 08.09 терял повторные заявки.
    expect(botOrder).not.toContain("— создай новый и оформи заказ заново");
    expect(adminCards).toContain("выкупать с ДРУГОГО аккаунта");
  });

  it("молчание Roblox не блокирует оплату — иначе наша недоступность станет отказом клиенту", () => {
    expect(botOrder).toContain('onUnreachable: "accept"');
  });
});

describe("Бот не предлагает оформить пасс не по цене", () => {
  it("вместо предупреждения — развилка с пересчётом (TG и VK)", () => {
    expect(tg).toContain("const requote = mismatch");
    expect(tg).toContain("CB.directRequote");
    expect(vk).toContain('command: "direct_requote"');
    // Прежняя пассивная строка ушла из обоих каналов.
    expect(tg).not.toContain("Лучше создать новый с правильной ценой");
    expect(vk).not.toContain("Лучше создать новый с правильной ценой");
  });

  it("пасс не той цены подписан тем, во что он превращается", () => {
    // Один экран на оба бота (`direct-plan.ts`), слова — квеста ВБ.
    expect(directPlan).toContain("→ заказ на ${netFromPrice(pass.price)} R$");
    expect(tg).toContain("directNeedsScreen(");
    expect(vk).toContain("directNeedsScreen(");
  });
});

describe("Ключ — первый путь везде", () => {
  it("в развилке квеста кнопка ключа идёт раньше инструкции", () => {
    const fork = questForkScreen({ targets: [{ price: 715, amount: 500 }] as never, keyEnabled: true, wbCode: "ABC1234" });
    const [first, ...rest] = fork.rows.flat();
    expect(first).toMatchObject({ id: QUEST.key, tone: "positive" });
    expect(rest[0].url).toContain("robloxbank.ru/guide");
    expect(rest.filter((b) => b.tone === "positive")).toEqual([]);
  });

  it("в прямом заказе ключ предлагается и когда пасса нет, и когда цена не та", () => {
    expect(tg).toContain("CB.directKey");
    expect(vk).toContain('command: "direct_key"');
  });

  it("ключ прямого заказа не уводит в коридор WB", () => {
    // guideUrlFor без кода ведёт на инструкцию прямого заказа, а не в WB-гейт.
    expect(quest).toContain('"https://robloxbank.ru/guide?source=direct"');
  });
});

describe("Расхождение видно человеку", () => {
  it("живая проверка помечает заказ спрошенным ТОЛЬКО после ответа", () => {
    // 12.12.2026: ключ — заказ вместе с пассом (`gpLiveKey`); правило то же —
    // «спрошен» ставится только по пришедшему ответу, а не до запроса.
    const mark = screen.indexOf("answered.forEach(n => liveRequestedRef.current.add(n.key));");
    expect(mark).toBeGreaterThan(0);
    expect(screen.lastIndexOf('action: "gp-live-check", orderIds: need.map(n => n.id)', mark)).toBeGreaterThan(0);
    expect(screen.slice(screen.lastIndexOf("const d = await r.json()", mark), mark)).toContain("const answered = need.filter(n => d.results[n.id]?.key === n.key);");
    expect(screen).toContain("liveInFlightRef");
  });

  it("копирование ID пасса сверяет цену заново", () => {
    expect(screen).toContain("async function copyPassAndVerify");
    expect(screen).toContain("void copyPassAndVerify(copySlot.text");
  });

  it("повтор уже выкупленного пасса — справка в шторке и подсказка при копировании, а не молчание", () => {
    // С 21.10 повтор с закрытым заказом — не флаг ленты, а справка: выкуп идёт
    // с разных аккаунтов. Громко — только повтор внутри одной очереди.
    expect(presentation).toContain("options.packDupIn");
    expect(screen).toContain("Этот пасс раньше выкупали в {live.reusedIn}");
    expect(screen).toContain("пасс уже покупали в ${info.reusedIn}");
  });

  it("карточка оплаты называет цену пасса — это последний ручной шаг", () => {
    expect(adminCards).toContain("async function paymentCardPassLine");
    expect(adminCards).toContain("ПАСС НЕ СХОДИТСЯ");
  });

  it("цена принятого пасса сторожится, пока заказ ждёт выкупа", () => {
    expect(crons).toContain("async function watchQueuedGamepassPrices");
    expect(crons).toContain("[ЦЕНА-ИЗМЕНИЛАСЬ");
  });
});
