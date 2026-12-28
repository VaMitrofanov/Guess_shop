/** Команды заказа: правка, геймпассы, пометки, заявка на прямой заказ (28.12.2026). */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { OrderAdmin } from "../commands/command";
import { editOrder, rebindOrder, splitNote, withHumanNote } from "../commands/edit";
import { closeIntent, orderFromIntent } from "../commands/intent";
import { addOrderNote, dismissNag, raiseOrder, setOrderNote, toggleFavorite } from "../commands/marks";
import { attachGamepass, clearSplit, splitOrder, type PassCard } from "../commands/passes";
import { INTENT_TTL_MS, generateDirectCode } from "../order-direct";
import { ORDER_NOTE_LIMIT } from "../order-recovery";
import { addOrder, memoryDb, type MemoryDb } from "../testing/memory-db";

const by: OrderAdmin = { role: "admin", name: "@boss", tgId: "7" };
const now = new Date("2026-12-28T09:00:00Z");

let mem: MemoryDb;
beforeEach(() => { mem = memoryDb(); });
const order = () => mem.rows("wbOrder").find((row) => row.id === "o1")!;
const edit = (fields: object, at = now) => editOrder(mem.db, { orderId: "o1", by, edit: fields, now: at });

describe("правка заказа", () => {
  it("ник, геймпасс и заметка — одна запись и одна строка истории", async () => {
    addOrder(mem);
    expect(await edit({ robloxUsername: "@newnick", gamepassUrl: "2220000", note: "просила быстрее" }))
      .toMatchObject({ ok: true, changes: ["ник builder→newnick", "ГП 1110000→2220000", "заметка"], passAdded: false });
    expect(order()).toMatchObject({ robloxUsername: "newnick", gamepassId: "2220000", status: "PENDING" });
    expect(splitNote(order().adminNote as string)).toEqual({
      human: ["просила быстрее"], tagged: ["[EDIT 2026-12-28 от @boss] ник builder→newnick, ГП 1110000→2220000, заметка"],
    });
  });

  it("геймпасс появился — заказ в очереди, сняли — снова ждём", async () => {
    addOrder(mem, { status: "AWAITING_GAMEPASS", gamepassUrl: null, pendingAt: null });
    expect(await edit({ gamepassUrl: "https://www.roblox.com/game-pass/2220000/x" })).toMatchObject({ ok: true, passAdded: true });
    expect(order()).toMatchObject({ status: "PENDING", pendingAt: now });
    expect(await edit({ gamepassUrl: "" })).toMatchObject({ ok: true, passAdded: false });
    expect(order()).toMatchObject({ status: "AWAITING_GAMEPASS", gamepassId: null, pendingAt: null });
  });

  it("геймпасс стоит в другом живом заказе, в том числе в «Ошибке», — отказ с кодом того заказа", async () => {
    addOrder(mem);
    addOrder(mem, { id: "o2", wbCode: "TESTB02", userId: "u2", status: "ERROR", gamepassUrl: "https://www.roblox.com/game-pass/2220000" });
    expect(await edit({ gamepassUrl: "2220000" })).toMatchObject({ ok: false, status: 409, existing: { wbCode: "TESTB02", status: "ERROR" } });
    expect(await edit({ gamepassUrl: "2220000", force: true })).toMatchObject({ ok: true });
  });

  it.each([
    ["1500 одним геймпассом больше не закрыть", { amount: 2000 }, { gamepassUrl: "2220000" }, 409],
    ["ссылка не на геймпасс", {}, { gamepassUrl: "https://example.com" }, 400],
    ["номинал ноль", {}, { amount: 0 }, 400],
    ["номинал прямого заказа", { isDirectOrder: true, orderSource: "DIRECT", paidAt: now }, { amount: 600 }, 400],
    ["номинал выкупленного", { status: "COMPLETED" }, { amount: 600 }, 400],
    ["незнакомый источник", {}, { orderSource: "AVITO" }, 400],
    ["ничего не изменилось", {}, { robloxUsername: "builder", amount: 500 }, 400],
    ["заморожен", { heldAt: now }, { robloxUsername: "x" }, 409],
    ["прямой без оплаты", { isDirectOrder: true, orderSource: "DIRECT" }, { robloxUsername: "x" }, 409],
    ["выкупается", { status: "IN_PROGRESS" }, { robloxUsername: "x" }, 400],
  ])("%s — отказ, заказ не тронут", async (_, over, fields, status) => {
    addOrder(mem, over);
    const before = order();
    expect(await edit(fields)).toMatchObject({ ok: false, status });
    expect(order()).toEqual(before);
  });

  it("выкупленному меняют геймпасс и ник, но статус остаётся", async () => {
    addOrder(mem, { status: "COMPLETED" });
    expect(await edit({ gamepassUrl: "2220000", robloxUsername: "other" })).toMatchObject({ ok: true });
    expect(order()).toMatchObject({ status: "COMPLETED", gamepassId: "2220000" });
  });

  it("«источник: прямой» отмечает заказ прямым и оплаченным вместе", async () => {
    addOrder(mem);
    expect(await edit({ orderSource: "DIRECT" })).toMatchObject({ ok: true, changes: ["источник WB→DIRECT", "прямой, оплата подтверждена"] });
    expect(order()).toMatchObject({ orderSource: "DIRECT", isDirectOrder: true, paidAt: now });
  });

  it("цену не под номинал админ принял — это видно в истории", async () => {
    addOrder(mem);
    expect(await edit({ gamepassUrl: "2220000", priceAck: 900 })).toMatchObject({ ok: true });
    expect(order().adminNote).toContain("пасс 2220000 — 900 R$ при ожидаемых 715 R$");
  });

  it("двое сменили геймпасс разом: второй узнаёт, что заказ уже другой", async () => {
    addOrder(mem);
    const done = await Promise.all([edit({ gamepassUrl: "2220000" }), edit({ gamepassUrl: "3330000" })]);
    expect(done.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(done.find((r) => !r.ok)).toMatchObject({ status: 409 });
  });

  it("заметка полна — новая строка остаётся, уходит самая старая", async () => {
    addOrder(mem, { adminNote: Array.from({ length: 60 }, (_, i) => `[EDIT 2026-12-01 от @boss] строка ${i} ${"·".repeat(20)}`).join("\n").slice(0, ORDER_NOTE_LIMIT) });
    await edit({ robloxUsername: "newnick" });
    expect((order().adminNote as string).length).toBeLessThanOrEqual(ORDER_NOTE_LIMIT);
    expect(order().adminNote).toContain("ник builder→newnick");
  });

  it("слова человека меняются, история программы остаётся", () => {
    expect(withHumanNote("[EDIT 1] ник\nстарые слова", "новые")).toBe("[EDIT 1] ник\nновые");
    expect(withHumanNote("[EDIT 1] ник\nстарые слова", "")).toBe("[EDIT 1] ник");
    expect(withHumanNote("слова", "")).toBeNull();
  });

  it("перепривязка: заказ и код карты уходят к новому клиенту вместе", async () => {
    addOrder(mem);
    mem.put("wbCode", { code: "TESTA01", userId: "u1" });
    mem.put("user", { id: "u2", tgId: null, vkId: "55", username: null });
    expect(await rebindOrder(mem.db, { orderId: "o1", by, targetUserId: "u1" })).toMatchObject({ ok: false, status: 400 });
    expect(await rebindOrder(mem.db, { orderId: "o1", by, targetUserId: "u9" })).toMatchObject({ ok: false, status: 404 });
    expect(await rebindOrder(mem.db, { orderId: "o1", by, targetUserId: "u2", note: "тот же человек", now })).toMatchObject({ ok: true, platform: "VK" });
    expect(order()).toMatchObject({ userId: "u2", platform: "VK", adminNote: "[REBIND 2026-12-28] TG:buyer → VK:55 (тот же человек)" });
    expect(mem.rows("wbCode")[0]).toMatchObject({ userId: "u2" });
  });
});

describe("геймпассы заказа", () => {
  const card = (price: number, over: Partial<PassCard> = {}): PassCard => ({ name: "Pass", price, sellerName: "builder", isForSale: true, ...over });
  const two = [{ gamepassId: "1110000", amount: 1000 }, { gamepassId: "2220000", amount: 500 }];
  const split = (cards: Record<string, PassCard>, parts: unknown = two) =>
    splitOrder(mem.db, { orderId: "o1", by, parts, now, readCard: async (id) => cards[id] ?? null });

  it("привязка ставит заказ в очередь; отклонённому без геймпасса тоже можно", async () => {
    addOrder(mem, { status: "REJECTED", gamepassUrl: null, pendingAt: null, rejectionReason: "нет пасса" });
    expect(await attachGamepass(mem.db, { orderId: "o1", by, gamepass: "https://www.roblox.com/game-pass/2220000", now })).toMatchObject({ ok: true });
    expect(order()).toMatchObject({ status: "PENDING", gamepassId: "2220000", pendingAt: now, rejectionReason: null });
    expect(order().adminNote).toBe("[GP-ATTACH 2026-12-28 от @boss] 2220000");
  });

  it.each([
    ["мусор вместо ссылки", {}, "привет", 400],
    ["заказ больше 1500", { amount: 2000 }, "2220000", 409],
    ["выкупленный", { status: "COMPLETED" }, "2220000", 400],
    ["заморожен", { heldAt: now }, "2220000", 409],
    ["прямой без оплаты", { isDirectOrder: true, orderSource: "DIRECT" }, "2220000", 409],
  ])("не привязать: %s", async (_, over, gamepass, status) => {
    addOrder(mem, over);
    expect(await attachGamepass(mem.db, { orderId: "o1", by, gamepass })).toMatchObject({ ok: false, status });
    expect(order().gamepassId).toBe("1110000");
  });

  it("набор: у каждой части свой геймпасс, цена и продавец сверены", async () => {
    addOrder(mem, { amount: 1500 });
    expect(await split({ 1110000: card(1429), 2220000: card(715) })).toMatchObject({ ok: true, unverified: [] });
    expect(mem.rows("wbOrderGamepass")).toEqual([
      expect.objectContaining({ gamepassId: "1110000", amount: 1000, position: 0 }), expect.objectContaining({ gamepassId: "2220000", amount: 500, position: 1 }),
    ]);
    expect(order()).toMatchObject({ status: "PENDING", gamepassId: "1110000" });
  });

  it.each([
    ["чужой продавец", { 1110000: card(1429), 2220000: card(715, { sellerName: "someone" }) }, "принадлежит someone"],
    ["не та цена", { 1110000: card(1429), 2220000: card(900) }, "цена 900 R$ вместо 715 R$"],
    ["снят с продажи", { 1110000: card(1429), 2220000: card(715, { isForSale: false }) }, "не выставлен"],
  ])("набор не собрать: %s", async (_, cards, words) => {
    addOrder(mem, { amount: 1500 });
    expect(await split(cards)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(words) });
    expect(mem.rows("wbOrderGamepass")).toEqual([]);
  });

  it("Roblox промолчал — часть записана с пометкой «без проверки»", async () => {
    addOrder(mem, { amount: 1500 });
    expect(await split({ 1110000: card(1429) })).toMatchObject({ ok: true, unverified: ["2220000"] });
    expect(order().adminNote).toContain("БЕЗ ПРОВЕРКИ 2220000");
  });

  it("куплена часть — набор не пересобрать", async () => {
    addOrder(mem, { amount: 1500 });
    mem.put("wbOrderGamepass", { orderId: "o1", gamepassId: "1110000", amount: 1000, position: 0, purchasedAt: now });
    expect(await split({ 1110000: card(1429), 2220000: card(715) })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("уже выкуплена") });
  });

  it("снять набор: ничего не куплено — заказ снова ждёт геймпасс на всю сумму", async () => {
    addOrder(mem, { amount: 1500 });
    await split({ 1110000: card(1429), 2220000: card(715) });
    expect(await clearSplit(mem.db, { orderId: "o1", by, now })).toMatchObject({ ok: true, hadPurchased: 0, needPass: expect.stringContaining("2") });
    expect(order()).toMatchObject({ status: "AWAITING_GAMEPASS", gamepassId: null });
    expect(mem.rows("wbOrderGamepass")).toEqual([]);
  });

  it("снять набор: часть куплена — статус не трогаем, в заметке просьба сверить", async () => {
    addOrder(mem, { amount: 1500 });
    await split({ 1110000: card(1429), 2220000: card(715) });
    await mem.db.wbOrderGamepass.updateMany({ where: { gamepassId: "1110000" }, data: { purchasedAt: now, chargedPrice: 1429 } });
    expect(await clearSplit(mem.db, { orderId: "o1", by, now })).toMatchObject({ ok: true, hadPurchased: 1, needPass: null });
    expect(order()).toMatchObject({ status: "PENDING", adminNote: expect.stringContaining("сверьте вручную") });
  });
});

describe("пометки", () => {
  it("«Поднять» и «Опустить» живут, пока заказ в очереди", async () => {
    addOrder(mem);
    expect(await raiseOrder(mem.db, { orderId: "o1", by, on: true, now })).toMatchObject({ ok: true, priority: true });
    expect(order()).toMatchObject({ priorityAt: now, priorityBy: "@boss" });
    await raiseOrder(mem.db, { orderId: "o1", by, on: false });
    expect(order()).toMatchObject({ priorityAt: null, priorityBy: null });
    await dismissNag(mem.db, { orderId: "o1", by, now });
    expect(order().nagDismissedAt).toEqual(now);
  });

  it.each([[{ status: "COMPLETED" }, 400], [{ heldAt: now }, 409]])("%j не поднять", async (over, status) => {
    addOrder(mem, over);
    expect(await raiseOrder(mem.db, { orderId: "o1", by, on: true })).toMatchObject({ ok: false, status });
  });

  it("заметка: новая сверху, замена слов не трогает историю", async () => {
    addOrder(mem, { adminNote: "[EDIT 1] ник" });
    expect(await addOrderNote(mem.db, { orderId: "o1", by, text: "  " })).toMatchObject({ ok: false, status: 400 });
    expect(await addOrderNote(mem.db, { orderId: "o1", by, text: "звонила" })).toMatchObject({ ok: true, note: expect.stringContaining("звонила") });
    expect((await setOrderNote(mem.db, { orderId: "o1", by, note: "итог", keepTags: true }))).toMatchObject({ ok: true, note: expect.stringContaining("[EDIT 1] ник") });
    expect(await setOrderNote(mem.db, { orderId: "o1", by, note: "", keepTags: false })).toMatchObject({ ok: true, note: null });
    expect(await toggleFavorite(mem.db, { orderId: "o1", by })).toMatchObject({ isFavorite: true });
    expect(await toggleFavorite(mem.db, { orderId: "нет", by })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("заявка на прямой заказ", () => {
  const ask = (over = {}, user = {}) => {
    mem.put("user", { id: "u1", tgId: "1001", vkId: null, balance: 100, rubleDiscount: 50, reviewBonusGrantedAt: now, ...user });
    mem.put("directIntent", {
      id: "i1", userId: "u1", platform: "TG", status: "PENDING", amount: 1400, bonus: 100, totalAmount: 1500, rubleDiscount: 50, rublePrice: 1200,
      robloxUsername: "builder", gamepassId: "1110000", gamepassUrl: "https://www.roblox.com/game-pass/1110000", parts: null, createdAt: now, ...over,
    });
  };
  const make = (at = now) => orderFromIntent(mem.db, { intentId: "i1", by, paymentDetails: "СБП QR", now: at });
  const intent = () => mem.rows("directIntent")[0];

  it("заказ, бонус и скидка — одной записью", async () => {
    ask();
    expect(await make()).toMatchObject({ ok: true, order: { status: "PAYMENT_PENDING", amount: 1500, saleAmountKopecks: 120000, wbCode: expect.stringMatching(/^DIR-[A-Z0-9]{8}$/) } });
    expect(mem.rows("wbOrder")[0]).toMatchObject({ isDirectOrder: true, orderSource: "DIRECT", bonusAppliedRobux: 100, discountAppliedKopecks: 5000, paymentDetails: "СБП QR" });
    expect(mem.rows("user")[0]).toMatchObject({ balance: 0, rubleDiscount: 0, reviewBonusGrantedAt: null });
    expect(mem.rows("bonusLedger")).toEqual([expect.objectContaining({ deltaRobux: -100, balanceAfter: 0, reason: "DIRECT_ORDER_REDEMPTION" })]);
    expect(intent().status).toBe("CONSUMED");
  });

  it("набор из заявки ложится в заказ частями", async () => {
    ask({ totalAmount: 2000, parts: [{ gamepassId: "1110000", amount: 1500 }, { gamepassId: "2220000", amount: 500 }] });
    expect(await make()).toMatchObject({ ok: true });
    expect(mem.rows("wbOrderGamepass").map((part) => part.amount)).toEqual([1500, 500]);
  });

  it.each([["с бонусом", {}], ["без бонуса", { bonus: 0, rubleDiscount: 0 }]])("два менеджера ответили разом, заявка %s: заказ один", async (_, over) => {
    ask(over);
    const done = await Promise.all([make(), make(), closeIntent(mem.db, { intentId: "i1", by, now })]);
    expect(done.filter((r) => r.ok)).toHaveLength(1);
    expect(mem.rows("wbOrder").length + (intent().status === "CANCELLED" ? 1 : 0)).toBe(1);
    expect(mem.rows("bonusLedger").length).toBe("bonus" in over ? 0 : mem.rows("wbOrder").length);
  });

  it("заявка старше суток просрочена", async () => {
    ask();
    expect(await make(new Date(now.getTime() + INTENT_TTL_MS + 1))).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("просрочена") });
    expect(intent().status).toBe("EXPIRED");
    expect(await make()).toMatchObject({ ok: false, status: 409, error: "Заявка уже обработана" });
  });

  it.each([
    ["бонус потрачен", {}, { balance: 0 }, "потратил бонус"],
    ["скидка потрачена", {}, { rubleDiscount: 0 }, "потратил бонус или скидку"],
    ["больше 1500 одним геймпассом", { totalAmount: 2000 }, {}, "одним геймпассом не закрыть"],
  ])("%s — заявка остаётся, её можно отклонить", async (_, over, user, words) => {
    ask(over, user);
    const refused = await make();
    expect(refused).toMatchObject({ ok: false, status: 400, error: expect.stringContaining(words) });
    expect(refused).toMatchObject({ error: expect.stringMatching(/[^.]\. Отклоните заявку, и клиент оформит её заново\.$/) });
    expect(intent().status).toBe("PENDING");
    expect(await closeIntent(mem.db, { intentId: "i1", by, now })).toMatchObject({ ok: true });
    expect(intent().status).toBe("CANCELLED");
  });

  it("заказ не записался — заявка снова открыта, бонус на месте", async () => {
    ask();
    mem.breakNext("bonusLedger");
    await expect(make()).rejects.toThrow("сорвалась");
    expect(intent().status).toBe("PENDING");
    expect(mem.rows("user")[0]).toMatchObject({ balance: 100, rubleDiscount: 50 });
    expect(mem.rows("wbOrder")).toEqual([]);
  });

  it("коды прямых заказов не повторяются", () => {
    expect(new Set(Array.from({ length: 500 }, generateDirectCode)).size).toBe(500);
  });
});

describe("сторож команд", () => {
  const root = join(__dirname, "../../..");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    if (["node_modules", "__tests__", "testing"].includes(name) || name.startsWith(".")) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
  const sources = [...files(join(root, "src")), ...files(join(root, "bots"))].map((path) => ({ path: relative(root, path), code: readFileSync(path, "utf8") }));
  const where = (pattern: RegExp) => sources.filter(({ code }) => pattern.test(code)).map(({ path }) => path).sort();

  it("права админа для команд собирают только две проверки: у бота и у сайта", () => {
    expect(where(/role: "admin", name/)).toEqual(["bots/tg/admin-gate.ts", "src/lib/admin-access.ts"]);
  });

  it("кнопки ботов и действия админки сами статус заказа не пишут", () => {
    const writers = where(/\b(moveOrder|planOrderMove|recordOrderMove)\(/);
    expect(writers).not.toContain("bots/tg/handlers.ts");
    expect(writers).not.toContain("bots/vk/handlers.ts");
    expect(writers.filter((path) => path.startsWith("src/app/api/twa/"))).toEqual([]);
  });
});
