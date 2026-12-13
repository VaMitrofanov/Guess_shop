import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * Сторож писателей статуса (13.12.2026, решение 9).
 *
 * Статус заказа меняется через `moveOrder()` / `planOrderMove()` из
 * `bots/shared/order-status.ts`: статус + журнал `ORDER_STATUS_CHANGED` +
 * проверка перехода. Прямой `wbOrder.update({ data: { status } })` разрешён
 * только там, где он остался (транзакции оплаты и приёма пасса — журнал там
 * пишется рядом). Число по файлу только падает; новый файл с прямой записью —
 * красный тест.
 */
const BASELINE: Record<string, number> = {
  "bots/shared/order-benefits.ts": 2,
  "bots/tg/handlers.ts": 1,
  "bots/vk/handlers.ts": 1,
  "src/app/api/webhooks/tinkoff/route.ts": 2,
  "src/lib/payment-init-retry.ts": 1,
  "src/app/api/wb-code/select-gamepass/route.ts": 1,
  "src/app/api/twa/roblox-account/purchase/route.ts": 1,
  "src/app/api/orders/create/route.ts": 1,
  "src/app/api/internal/bot-payments/route.ts": 1,
};

const root = join(__dirname, "../../..");

function directWrites(src: string): number {
  let n = 0;
  const re = /wbOrder\.(update|updateMany)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
      i++;
    }
    const call = src.slice(m.index, i);
    const d = call.indexOf("data:");
    if (d >= 0 && /\bstatus\s*:/.test(call.slice(d))) n++;
  }
  return n;
}

function scan(dir: string, out: Record<string, number>): Record<string, number> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) scan(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      const n = directWrites(readFileSync(p, "utf8"));
      if (n) out[relative(root, p)] = n;
    }
  }
  return out;
}

describe("писатели статуса — через moveOrder", () => {
  test("прямых записей статуса не прибавилось", () => {
    const now = { ...scan(join(root, "src"), {}), ...scan(join(root, "bots"), {}) };
    delete now["bots/shared/order-status.ts"];
    const grown = Object.entries(now)
      .filter(([file, n]) => n > (BASELINE[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (можно ${BASELINE[file] ?? 0}) — переведите на moveOrder()`);
    expect(grown).toEqual([]);
  });

  test("детектор видит прямую запись и не видит moveOrder", () => {
    expect(directWrites(`await db.wbOrder.update({ where: { id }, data: { status: "PENDING" } })`)).toBe(1);
    expect(directWrites(`await db.wbOrder.update({ where: { id, status: "PENDING" }, data: { note: 1 } })`)).toBe(0);
    expect(directWrites(`await moveOrder(db, { orderId, from: "A", to: "PENDING" })`)).toBe(0);
  });
});
