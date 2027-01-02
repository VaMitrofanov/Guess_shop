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
 *
 * 27.12.2026: сторож не видел запись, где `data` — переменная, и запись с переносом
 * строки (`wbOrder\n.updateMany`). Так мимо журнала жили восемь мест, и три из них
 * могли вернуть в очередь уже выкупленный заказ. Теперь видит обе.
 */
// 13.12.2026: оплата сайта (T-Bank ×2, повтор оплаты, выбор пасса на сайте,
// цена-стоп TWA, создание заказа, оплата из бота) переведена на moveOrder.
// 14.12.2026 (волна 2): приём пасса TG и ВК — одна транзакция в
// `flows/gamepass-submit.ts` (журнал `recordOrderMove` рядом): 2 → 1.
const BASELINE: Record<string, number> = {
  "bots/shared/order-benefits.ts": 2,
  "bots/shared/flows/gamepass-submit.ts": 1,
};

/** `data` — переменная: статуса в ней не видно. Разрешено там, где его точно нет или условие рядом. */
const HIDDEN_BASELINE: Record<string, number> = {
  "bots/shared/order-hold.ts": 1, // только отметки заморозки
  "bots/shared/order-nick-change.ts": 1, // пасса не было — меняются только ники и заметка
  "bots/shared/commands/buyout.ts": 1, // «Выкуплено»: `planOrderMove`, части и сообщение — одной транзакцией
  "bots/shared/commands/place.ts": 1, // перевыкуп (условие COMPLETED): `planOrderMove` и части — одной транзакцией
  "bots/shared/commands/edit.ts": 1, // правка без смены статуса
  "bots/shared/flows/order-passes.ts": 1, // неполный набор: статус прежний
};

const root = join(__dirname, "../../..");

function writes(src: string, isMatch: (data: string) => boolean): number {
  let n = 0;
  const re = /wbOrder\s*\.\s*(update|updateMany)\(/g;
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
    const d = call.search(/\bdata\b/);
    if (d >= 0 && isMatch(call.slice(d))) n++;
  }
  return n;
}
const directWrites = (src: string) => writes(src, (data) => /^data:/.test(data) && /\bstatus\s*:/.test(data));
/** `data }`, `data: move.data` — литерала нет, значит, статус мог прийти из переменной. */
const hiddenWrites = (src: string) => writes(src, (data) => !/^data:[^,]*\{/.test(data));

function scan(dir: string, out: Record<string, number>, count = directWrites): Record<string, number> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) scan(p, out, count);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      const n = count(readFileSync(p, "utf8"));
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

  test("записей с `data`-переменной не прибавилось", () => {
    const now = { ...scan(join(root, "src"), {}, hiddenWrites), ...scan(join(root, "bots"), {}, hiddenWrites) };
    delete now["bots/shared/order-status.ts"];
    const grown = Object.entries(now)
      .filter(([file, n]) => n > (HIDDEN_BASELINE[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (можно ${HIDDEN_BASELINE[file] ?? 0}) — статус меняет moveOrder(), пассы ставит putPassesOnOrder()`);
    expect(grown).toEqual([]);
  });

  test("детектор видит прямую запись и не видит moveOrder", () => {
    expect(directWrites(`await db.wbOrder\n  .updateMany({ where: { id }, data: { status: "PENDING" } })`)).toBe(1);
    expect(hiddenWrites(`await prisma.wbOrder.update({ where: { id: orderId }, data })`)).toBe(1);
    expect(hiddenWrites(`await tx.wbOrder.update({ where: { id }, data: move.data })`)).toBe(1);
    expect(hiddenWrites(`await tx.wbOrder.update({ where: { id }, data: on ? { priorityAt: now } : { priorityAt: null } })`)).toBe(0);
    expect(directWrites(`await db.wbOrder.update({ where: { id }, data: { status: "PENDING" } })`)).toBe(1);
    expect(directWrites(`await db.wbOrder.update({ where: { id, status: "PENDING" }, data: { note: 1 } })`)).toBe(0);
    expect(directWrites(`await moveOrder(db, { orderId, from: "A", to: "PENDING" })`)).toBe(0);
  });
});
