import { readFileSync } from "node:fs";
import { join } from "node:path";

/* Уведомление о выкупе по 49ANALQ не дошло, а система считала его отправленным.
 * Отказ терялся на трёх уровнях сразу — каждый закрыт тестом ниже. */

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const bridge = read("bots/shared/bridge.ts");
const twaNotify = read("src/lib/twa-notify.ts");
const completion = read("bots/shared/order-completion.ts");
const actions = read("src/app/api/twa/orders/_actions/commands.ts");
const tg = read("bots/tg/handlers.ts");

describe("Мост не выдаёт отказ Telegram за успех", () => {
  it("«chat not found» помечается как НЕдоставленное", () => {
    expect(bridge).toContain('respond(200, { ok: true, delivered: false, warning: "chat_not_found" });');
  });

  it("успешная отправка помечается доставленной", () => {
    expect(bridge).toContain("delivered: true");
  });

  it("причина отказа доезжает до вызывающего целиком", () => {
    expect(bridge).toContain('respond(tgRes.status, { ok: false, delivered: false, error: "tg_error", detail: tgBody, description: desc });');
  });
});

describe("Отправитель читает исход, а не выбрасывает его", () => {
  // `delivered: false` от моста — провал: `bots/shared/__tests__/telegram-api.test.ts`.
  it("сайт шлёт через общий вызов, своего разбора ответа нет", () => {
    expect(twaNotify).toMatch(/import \{[^}]*\bsendClientScreen\b[^}]*\} from "\.\.\/\.\.\/bots\/shared\/client-screen";/);
    expect(read("bots/shared/client-screen.ts")).toContain('import { telegramDelivers } from "./telegram-api";');
    for (const source of [twaNotify, read("bots/shared/client-screen.ts")]) expect(source).not.toContain("/tg-proxy");
  });

  it("бот шлёт выкуп тем же вызовом: Telegram не доставил — тот же экран во ВК", () => {
    expect(completion).toContain("await sendClientScreen(user, messages.done, ");
    expect(tg).toContain("await deliverCompletion(db, orderId, completedAt, screenPictureBytes)");
  });

  it("уведомление о выкупе возвращает исход", () => {
    expect(completion).toContain("): Promise<CompletedNoticeResult> {");
    expect(completion).toContain("return { delivered: via !== null, bonusDelivered, channel: via ?? channelOf(user) };");
  });

  it("вызов больше не плавающий промис с проглоченной ошибкой", () => {
    // И доставка, и повтор записывают исход раньше, чем вернутся.
    expect(completion.match(/await recordOutcome\(db, order, result\)/g)).toHaveLength(2);
    expect(completion).toContain("recordCompletedNotice(db as never, {");
  });

  it("бот тоже перестал глотать отказ в пустой catch", () => {
    expect(tg).not.toContain("} catch { /* user may have blocked the bot */ }");
    expect(tg).not.toContain("recordCompletedNotice(");
  });
});

describe("След доставки читается глазами", () => {
  // Слова, заметка и увед — в общем ядре: сайт и боты закрывают один и тот же
  // заказ (поведение — `bots/shared/__tests__/notice-delivery.test.ts`).
  it("сайт — тонкая обёртка над ядром, своей копии нет", () => {
    const webLib = read("src/lib/order-completion.ts");
    expect(webLib).toContain('from "../../bots/shared/order-completion"');
    expect(webLib).not.toMatch(/wbSyncCursor|sendClientScreen|recordCompletedNotice/);
  });

  it("у карточки заказа есть кнопка повторить уведомление", () => {
    const screen = read("src/app/twa/_components/screens/OrdersScreen.tsx");
    expect(screen).toContain('action: "resend-completed-notice"');
    expect(actions).toContain('"resend-completed-notice": async');
  });
});

/* 12.09.2026: алерт «не извещён» отработал трижды за трое суток, и каждый раз
 * правдиво — VK отказал. Замер показал, что отказ не случайность: 24,5 %
 * VK-покупателей не разрешили сообществу писать. Запасной канал — чат WB, тот
 * самый, которым человеку пришла ссылка на гейт. */
describe("Запасной канал: чат Wildberries", () => {
  const rescue = read("bots/shared/wb-chat-notify.ts");

  it("в отменённый заказ «выкуплено» не пишем — деньги вернулись", () => {
    expect(rescue).toContain('if (order.cancelledAt) return { sent: false, reason: "cancelled" };');
  });

  it("уважает флаг отправки и ключ шифрования", () => {
    expect(rescue).toContain('process.env.WB_CHAT_SEND_ENABLED !== "true"');
    expect(rescue).toContain("wbDeliveryCryptoReady()");
  });
});

/* Напоминания «нет геймпасса» до 12.09.2026 умели только TG/VK, а крон при
 * недоставке откатывал уровень — у недостижимого покупателя это вечный цикл на
 * нуле: 18 из 20 застрявших заказов стояли с `remindersSent = 0`, старейший
 * 26 дней, и ни одного сообщения человек не получил. */
describe("Напоминание «нет геймпасса» тоже уходит в чат WB", () => {
  const crons = read("bots/tg/crons.ts");
  const rescue = read("bots/shared/wb-chat-notify.ts");

  it("запасной канал включается только для DBS и только после отказа TG/VK", () => {
    expect(crons).toContain('if (!delivered && order.orderSource === "WB_DBS") {');
    expect(crons).toContain("wbChatGamepassNudgeMessage(order.amount, guideUrl, newLevel)");
  });

  it("успех в чате WB закрывает уровень, а не откатывает его", () => {
    expect(crons).toContain("if (viaChat.sent) {\n        delivered = true;");
  });

  it("человека с открытым возвратом не подгоняем", () => {
    expect(crons).toContain("{ skipIfClaimOpen: true }");
    expect(rescue).toContain('if (options.skipIfClaimOpen && order.claimOpenedAt) return { sent: false, reason: "claim_open" };');
  });

  it("текст не повторяет гейтовые напоминания — шаг другой", () => {
    expect(rescue).toContain("остался один шаг: создать геймпасс");
  });
});
