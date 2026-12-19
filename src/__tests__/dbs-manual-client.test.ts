import { readFileSync } from "fs";
import { join } from "path";

/* 13.12.2026 (владелец, решение 12): в ручном заказе DBS клиента выбираем
   сразу. Без клиента заказ ложился на служебную учётку «Admin», и бот у
   покупателя «не видел заказ». Нет ни TG, ни ВК — оператор отмечает это явно. */
const root = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("ручной заказ DBS: клиент при создании", () => {
  const workflow = read("src/lib/wb-delivery-workflow.ts");
  const route = read("src/app/api/twa/orders/route.ts");
  const record = read("bots/shared/dbs-buyout-order.ts");

  it("консоль DBS требует покупателя или явное «только чат WB»", () => {
    const fn = workflow.slice(workflow.indexOf("async function createInternalOrder("));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toContain("resolveBuyerUser(db, input.buyer)");
    expect(body).toContain("!input.noClient");
    expect(body).toContain('"BUYER_REQUIRED"');
    expect(body).toContain("wbCodeUserId: buyerUserId");
  });

  it("лист заказа в TWA отказывает в DBS без клиента", () => {
    const fn = route.slice(route.indexOf('action === "create-manual"'));
    const body = fn.slice(0, fn.indexOf('action === "create-client"'));
    expect(body).toMatch(/orderSource === "WB_DBS" && !client && body\.noClient !== true/);
    // Источник считается до транзакции — им же проверяется клиент.
    expect(body).toContain("orderSource,");
  });

  it("выбранный клиент становится владельцем кода, как после активации", () => {
    expect(record).toContain("...(input.wbCodeUserId ? { userId: input.wbCodeUserId } : {})");
  });

  it("подсказка клиента по нику не предлагает служебную учётку", () => {
    const fn = route.slice(route.indexOf('action === "client-suggestions"'));
    const body = fn.slice(0, fn.indexOf('action === "search-users"'));
    expect(body.match(/NOT: \{ tgId: "admin" \}/g)?.length).toBe(2);
  });
});
