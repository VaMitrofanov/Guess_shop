/* ─────────────────────────────────────────────────────────────────────────────
   База в памяти для тестов команд заказа: та часть Prisma, которой пользуется ядро.

   Настоящее здесь то, на чём команды держатся: условия `where`, уникальные ключи,
   откат транзакции и триггер `gamepassUrl → gamepassId`. Транзакции идут по одной,
   поэтому «двое нажали разом» — это обычный `Promise.all`. Незнакомое условие бросает
   ошибку: молча пропустить его значило бы проверить не то.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { parseGamepassRef } from "../gamepass-id";

type Row = Record<string, unknown>;
type Args = {
  where?: Row; data?: Row | Row[]; create?: Row; update?: Row; select?: Row; include?: Row;
  orderBy?: Row | Row[]; take?: number; skipDuplicates?: boolean;
};
type Tables = Map<string, Row[]>;

/** Связь: таблица, поле связи и чьё оно (`one` — поле у этой строки, `many` — у той). */
const RELATIONS: Record<string, Record<string, [table: string, key: string, kind: "one" | "many"]>> = {
  wbOrder: {
    user: ["user", "userId", "one"],
    splitGamepasses: ["wbOrderGamepass", "orderId", "many"],
    paymentAttempts: ["paymentAttempt", "orderId", "many"],
  },
  wbOrderGamepass: { order: ["wbOrder", "orderId", "one"] },
  paymentAttempt: { order: ["wbOrder", "orderId", "one"] },
  directIntent: { user: ["user", "userId", "one"] },
};
const UNIQUE: Record<string, string[]> = {
  wbOrder: ["id", "wbCode"], wbCode: ["code"], wbSyncCursor: ["stream"],
  orderEvent: ["idempotencyKey"], bonusLedger: ["idempotencyKey"], outboxMessage: ["eventId"],
};

const plain = (value: unknown): unknown => (value instanceof Date ? value.getTime() : value ?? null);
const prismaError = (code: string, text: string) => Object.assign(new Error(text), { code });

function fits(value: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== "object" || cond instanceof Date) return plain(value) === plain(cond);
  const { path, ...ops } = cond as Row & { path?: string[] };
  const at = path ? path.reduce<unknown>((node, key) => (node as Row | null)?.[key], value) : value;
  return Object.entries(ops).every(([op, arg]) => {
    const [a, b] = [plain(at) as number, plain(arg) as number];
    switch (op) {
      case "equals": return arg === undefined || a === b;
      case "not": return arg === undefined || !fits(at, arg);
      case "in": return (arg as unknown[]).some((one) => fits(at, one));
      case "notIn": return !(arg as unknown[]).some((one) => fits(at, one));
      case "gt": return a !== null && a > b;
      case "gte": return a !== null && a >= b;
      case "lt": return a !== null && a < b;
      case "lte": return a !== null && a <= b;
      case "startsWith": return String(at ?? "").startsWith(String(arg));
      case "contains": return String(at ?? "").includes(String(arg));
      case "mode": return true;
      default: throw new Error(`memory-db: не знаю условие «${op}»`);
    }
  });
}

function changed(row: Row, data: Row): Row {
  const next = { ...row };
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const step = value && typeof value === "object" && !(value instanceof Date) ? (value as Row) : null;
    if (step && typeof step.increment === "number") next[key] = Number(row[key] ?? 0) + step.increment;
    else if (step && typeof step.decrement === "number") next[key] = Number(row[key] ?? 0) - step.decrement;
    else next[key] = value;
  }
  // Как в базе: номер геймпасса заполняет триггер.
  if ("gamepassUrl" in data) next.gamepassId = parseGamepassRef(next.gamepassUrl as string | null);
  return next;
}

export type MemoryDb = {
  db: PrismaClient;
  /** Строки таблицы, какие они сейчас. */
  rows: (table: string) => Row[];
  /** Положить строку мимо команд. */
  put: (table: string, row: Row) => Row;
  /** Следующая запись в эту таблицу упадёт: проверяем откат. */
  breakNext: (table: string) => void;
};

export function memoryDb(): MemoryDb {
  let tables: Tables = new Map();
  let serial = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const broken = new Set<string>();
  const table = (name: string): Row[] => tables.get(name) ?? tables.set(name, []).get(name)!;

  function matches(name: string, row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (cond === undefined) return true;
      if (key === "OR") return (cond as Row[]).some((one) => matches(name, row, one));
      if (key === "AND") return [cond].flat().every((one) => matches(name, row, one as Row));
      if (key === "NOT") return ![cond].flat().some((one) => matches(name, row, one as Row));
      const link = RELATIONS[name]?.[key];
      if (!link) return fits(row[key], cond);
      const [other, by, kind] = link;
      if (kind === "one") return table(other).some((r) => r.id === row[by] && matches(other, r, cond as Row));
      const { some, none } = cond as { some?: Row; none?: Row };
      const mine = table(other).filter((r) => r[by] === row.id);
      return (!some || mine.some((r) => matches(other, r, some))) && (!none || !mine.some((r) => matches(other, r, none)));
    });
  }

  /** Копия строки со связями: снаружи базу не поменять. */
  function shown(name: string, row: Row, { select, include }: Args): Row {
    const out: Row = select ? {} : { ...row };
    for (const [key, want] of Object.entries(select ?? include ?? {})) {
      if (!want) continue;
      const link = RELATIONS[name]?.[key];
      if (!link) { out[key] = row[key]; continue; }
      const [other, by, kind] = link;
      const nested = want === true ? {} : (want as Args);
      if (kind === "one") {
        const found = table(other).find((r) => r.id === row[by]);
        out[key] = found ? shown(other, found, nested) : null;
      } else out[key] = found(other, { ...nested, where: { ...nested.where, [by]: row.id } }).map((r) => shown(other, r, nested));
    }
    return out;
  }

  function found(name: string, { where, orderBy, take }: Args): Row[] {
    const list = table(name).filter((row) => matches(name, row, where));
    for (const rule of [orderBy ?? []].flat().reverse()) {
      const [key, how] = Object.entries(rule)[0];
      const sign = (typeof how === "string" ? how : (how as Row).sort) === "desc" ? -1 : 1;
      list.sort((x, y) => { const [a, b] = [plain(x[key]) as number, plain(y[key]) as number]; return a === b ? 0 : (a > b ? 1 : -1) * sign; });
    }
    return take === undefined ? list : list.slice(0, take);
  }

  function insert(name: string, data: Row): Row {
    if (broken.delete(name)) throw new Error(`запись в ${name} сорвалась`);
    const now = new Date();
    const row = changed({ id: `${name}-${++serial}`, createdAt: now, updatedAt: now }, data);
    for (const key of UNIQUE[name] ?? []) {
      if (row[key] != null && table(name).some((other) => other[key] === row[key])) throw prismaError("P2002", `${name}.${key} уже есть`);
    }
    // Массивы не меняем на месте: откату нужна прежняя версия таблицы.
    tables.set(name, [...table(name), row]);
    return row;
  }

  function write(name: string, list: Row[], data: Row): void {
    if (broken.delete(name)) throw new Error(`запись в ${name} сорвалась`);
    for (const row of list) {
      const later = new Date(Math.max(Date.now(), Number(plain(row.updatedAt)) + 1));
      tables.set(name, table(name).map((r) => (r === row ? changed(r, { updatedAt: later, ...data }) : r)));
    }
  }
  const drop = (name: string, list: Row[]) => { tables.set(name, table(name).filter((row) => !list.includes(row))); };
  const only = (name: string, where?: Row): Row => {
    const [row] = found(name, { where });
    if (!row) throw prismaError("P2025", `${name}: строка не найдена`);
    return row;
  };

  const OPS: Record<string, (name: string, args: Args) => unknown> = {
    findMany: (name, args) => found(name, args).map((row) => shown(name, row, args)),
    findFirst: (name, args) => { const [row] = found(name, { ...args, take: 1 }); return row ? shown(name, row, args) : null; },
    count: (name, args) => found(name, args).length,
    create: (name, args) => shown(name, insert(name, args.data as Row), args),
    createMany: (name, args) => {
      let count = 0;
      for (const data of [args.data!].flat()) {
        try { insert(name, data); count++; } catch (error) {
          if (!args.skipDuplicates || (error as { code?: string }).code !== "P2002") throw error;
        }
      }
      return { count };
    },
    update: (name, args) => {
      const row = only(name, args.where);
      write(name, [row], args.data as Row);
      return shown(name, only(name, { id: row.id }), args);
    },
    updateMany: (name, args) => { const list = found(name, args); write(name, list, args.data as Row); return { count: list.length }; },
    upsert: (name, args) => {
      const [row] = found(name, args);
      if (!row) return shown(name, insert(name, args.create!), args);
      write(name, [row], args.update!);
      return shown(name, only(name, { id: row.id }), args);
    },
    delete: (name, args) => { const row = only(name, args.where); drop(name, [row]); return row; },
    deleteMany: (name, args) => { const list = found(name, args); drop(name, list); return { count: list.length }; },
  };
  OPS.findUnique = OPS.findFirst;

  const alone = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = queue.then(run);
    queue = mine.catch(() => {});
    return mine;
  };
  /** Запрос Prisma стартует, когда его ждут, — поэтому транзакция списком и работает. */
  const lazy = (run: () => Promise<unknown>) => {
    let started: Promise<unknown> | null = null;
    const go = () => (started ??= run());
    return {
      go,
      then: (...on: Parameters<Promise<unknown>["then"]>) => go().then(...on),
      catch: (on: (error: unknown) => unknown) => go().catch(on),
      finally: (on: () => void) => go().finally(on),
    };
  };
  const client = (inside: boolean): Row => new Proxy({
    $executeRaw: async () => 1,
    $transaction: (work: ((tx: Row) => Promise<unknown>) | { inTx: () => unknown }[]) => alone(async () => {
      const before = new Map(tables);
      try {
        if (typeof work === "function") return await work(client(true));
        const out: unknown[] = [];
        for (const step of work) out.push(step.inTx());
        return out;
      } catch (error) { tables = before; throw error; }
    }),
  } as Row, {
    get(own, name: string) {
      if (name in own || typeof name !== "string") return own[name];
      return new Proxy({}, {
        get: (_, op: string) => (args: Args = {}) => {
          const run = OPS[op];
          if (!run) throw new Error(`memory-db: не умею ${name}.${op}`);
          const once = async () => run(name, args);
          return { ...lazy(inside ? once : () => alone(once)), inTx: () => run(name, args) };
        },
      });
    },
  });

  return {
    db: client(false) as unknown as PrismaClient,
    rows: (name) => table(name).map((row) => ({ ...row })),
    put: (name, row) => { const made = insert(name, row); return { ...made }; },
    breakNext: (name) => { broken.add(name); },
  };
}

/** Покупатель `u1` и его заказ с карты: 500 R$, геймпасс на месте, ждёт выкупа. */
export function addOrder(mem: MemoryDb, over: Row = {}): Row & { id: string } {
  const userId = String(over.userId ?? "u1");
  if (!mem.rows("user").some((user) => user.id === userId))
    mem.put("user", { id: userId, tgId: "1001", vkId: null, username: "buyer", robloxUsername: null, balance: 0, rubleDiscount: 0 });
  return mem.put("wbOrder", {
    id: "o1", wbCode: "TESTA01", userId, platform: "TG", status: "PENDING", amount: 500,
    gamepassUrl: "https://www.roblox.com/game-pass/1110000", robloxUsername: "builder",
    orderSource: "WB", isDirectOrder: false, isTest: false, isFavorite: false, paidAt: null, pendingAt: new Date("2026-12-20T10:00:00Z"), completedAt: null,
    heldAt: null, heldReason: null, adminNote: null, priorityAt: null, priorityBy: null, rejectionReason: null,
    bonusAppliedRobux: null, discountAppliedKopecks: null, benefitsRevertedAt: null, benefitsRevision: 0,
    ...over,
  }) as Row & { id: string };
}
