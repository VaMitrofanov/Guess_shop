import { readFileSync } from "node:fs";
import path from "node:path";

/* Один заказ — одна ветка, и ни одного сообщения мимо неё.
 *
 * 05.09.2026, скрин владельца по DBS-заказу NGS22UR: под аккуратной живой
 * карточкой висели три сиротские строки — «🆕 Новый пользователь», «👤 Marina
 * Bushlanova», «🆔 VK ID: …». Ни кода, ни номера WB, ни ответа на карточку.
 *
 * Причина — `else if` в `src/auth.ts`: вход, УСПЕШНО свёрнутый в карточку DBS,
 * проваливался в ветку «просто вход на сайт» и слал её вместо ничего. Замысел
 * от 01.09.2026 («о заказе DBS говорит одна карточка») ломался ровно на том
 * пути, ради которого писался.
 *
 * Заодно закреплено, что остальные сообщения о заказе тоже знают свою ветку:
 * поддержка, подтверждённый выкуп, скрин оплаты и скрин отзыва. Все они знают
 * код заказа — и раньше все до одного уходили россыпью.
 */

const root = path.resolve(__dirname, "../..");
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

describe("Вход покупателя по DBS-заказу не порождает второго сообщения", () => {
  const auth = read("src/auth.ts");

  it("голая карточка входа не уходит, если шаг свёрнут в карточку DBS", () => {
    expect(auth).toContain("} else if (!foldedIntoDbsCard && shouldSendLoginNotif(vkId)) {");
  });

  it("личность покупателя уходит В карточку", () => {
    expect(auth).toContain('await noteDbsBuyerSignedIn(prisma, wbCode!, "VK", {');
    expect(auth).toContain("url: vkCommunityDialogUrl(vkId),");
    expect(auth).toContain("isNew: isNewUser,");
  });
});

describe("Сообщения о заказе встают в его ветку", () => {
  const admin = read("bots/shared/admin.ts");

  it("обращение в поддержку — ответом на карточку заказа", () => {
    expect(admin).toContain("const roots = await orderThreadRoots(db, code);");
    // 16.11.2026: отправка ушла в склейку обращений; ветка — в extra цели.
    expect(admin).toContain("extra: { ...noticeMarkup(code), ...replyToRootFor(roots, t), ...t.extra }");
  });

  // Все обычные уведы (выкуп, ключ, доставка, отмена) — одним отправителем.
  it("увед с кодом заказа — туда же", () => {
    expect(read("bots/shared/admin-notice.ts")).toContain("orderThreadRoots(adminRouteDb(), opts.code)");
  });

  it("скрины оплаты и отзыва — тоже шаги заказа, а не отдельная переписка", () => {
    expect(admin).toContain('"скрин оплаты",\n    await orderThreadRoots(db, code),');
    expect(admin).toContain('"скрин отзыва",\n    await orderThreadRoots(db, code),');
    expect(admin).toContain("const thread = { ...replyToRootFor(roots, t), ...t.extra };");
  });

  // 15.11.2026: увед «покупатель нашёлся сам» снят (делать нечего) — следим, чтобы не вернулся копипастой.
  it("«покупатель нашёлся сам» админам не шлётся", () => {
    for (const file of ["bots/tg/handlers.ts", "bots/vk/handlers.ts"]) {
      expect(read(file)).not.toContain('title: "покупатель нашёлся сам"');
    }
  });
});

describe("Карточка догоняет заказ на каждом громком шаге", () => {
  it("ссылка получена — живую карточку DBS обновляет общий отправитель карточки выкупа", () => {
    expect(read("bots/shared/order-card-live.ts")).toContain('if (wbRef.source === "WB_DBS") await refreshDbsCardByCode(db as never, input.wbCode);');
  });

  it("выкуплен — и с сайта, и из кнопки в Telegram", () => {
    // Обе двери шлют «выкуплено» через `order-completion.ts`, карточку обновляет он.
    expect(read("bots/shared/order-completion.ts")).toContain("await refreshDbsCardByCode(db, order.wbCode)");
    expect(read("src/app/api/twa/orders/_actions/commands.ts")).toContain("deliverCompletion(orderId, done.completedAt)");
    expect(read("bots/tg/handlers.ts")).toContain("await deliverCompletion(db, orderId, completedAt");
  });
});
