/**
 * ⚡ «Вперёд очереди» — ручной приоритет заказа.
 *
 * Фича состоит ровно в одном: заказ обязан оказаться первым ВЕЗДЕ, где очередь
 * читается, — иначе поднятый заказ виден наверху в телефоне и не виден в
 * выгрузке ID закупщику, и «выкупать первым» превращается в украшение.
 * Поэтому тест сторожит не UI, а четыре потребителя очереди и одну ловушку
 * Postgres, из-за которой сортировка молча переворачивается.
 */

import { QUEUEABLE_STATUSES } from "../../bots/shared/order-status";
import { readFileSync } from "fs";
import { join } from "path";
import { FIRST_IN_LINE_ORDER_SQL, orderByForTab, PRIORITY_ORDER_SQL, isPrioritized, type FilterTab } from "@/lib/order-queue";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/** Срезы, где место в списке = очередь работы. */
const QUEUE_TABS: FilterTab[] = [
  "WORK", "BUYOUT", "DIRECT", "ERROR", "ATTENTION", "AWAITING_LINK", "STALE_LINK",
];
/** Срезы-история: приоритет там ничего не значит. */
const HISTORY_TABS: FilterTab[] = ["DONE", "REJECTED", "FAVORITES", "HELD", "ALL", "NEW"];

describe("сортировка очереди", () => {
  it.each(QUEUE_TABS)("в срезе %s приоритет стоит первым ключом", (tab) => {
    const order = orderByForTab(tab);
    expect(Array.isArray(order)).toBe(true);
    expect((order as any[])[0]).toEqual({ priorityAt: { sort: "desc", nulls: "last" } });
  });

  it.each(HISTORY_TABS)("в срезе %s приоритета в сортировке нет", (tab) => {
    expect(JSON.stringify(orderByForTab(tab))).not.toContain("priorityAt");
  });

  it("порядок «К выкупу»: руки → прямые → возраст", () => {
    // Приоритет — исключение, а не новая сортировка: под ним по-прежнему
    // возраст, и снятие приоритета возвращает заказ ровно на своё место.
    expect(orderByForTab("BUYOUT")).toEqual([
      { priorityAt: { sort: "desc", nulls: "last" } },
      { isDirectOrder: "desc" },
      { pendingAt: "asc" },
      { createdAt: "asc" },
    ]);
  });

  it("прямые обгоняют только в общей очереди", () => {
    // Во вкладке «Прямой» все заказы прямые — ось там ничего не значит и
    // только маскировала бы возраст.
    expect(JSON.stringify(orderByForTab("DIRECT"))).not.toContain("isDirectOrder");
  });

  it("NULLS LAST задан явно — в Postgres DESC по умолчанию NULLS FIRST", () => {
    // Без этого наверх уехали бы ВСЕ неприоритетные заказы, то есть очередь
    // перевернулась бы целиком и молча.
    expect(PRIORITY_ORDER_SQL).toContain("DESC NULLS LAST");
    expect(orderByForTab("BUYOUT")[0 as never]).toMatchObject({ priorityAt: { nulls: "last" } });
  });

  it("isPrioritized читает факт, а не строку", () => {
    expect(isPrioritized({ priorityAt: new Date() })).toBe(true);
    expect(isPrioritized({ priorityAt: null })).toBe(false);
    expect(isPrioritized({})).toBe(false);
  });
});

describe("все потребители очереди читают приоритет", () => {
  it("голова обзора сортирует тем же правилом", () => {
    const overview = read("src/lib/admin-overview.ts");
    expect(overview).toContain("PRIORITY_ORDER_SQL");
    expect(overview).toContain('ORDER BY o.${PRIORITY_ORDER_SQL}');
  });

  it("выгрузка ID закупщику идёт тем же порядком, что и лента", () => {
    // `loadGamepassExport` берёт `orderByForTab` — отдельной сортировки у неё
    // быть не должно, иначе список для донора разойдётся с экраном.
    const queue = read("src/lib/order-queue.ts");
    expect(queue).toContain("orderBy: orderByForTab(tab)");
  });

  it("«Ждут ссылку» склеивается вручную — приоритет внесён и туда", () => {
    // Вкладка собирается не одним orderBy, а «свежие сверху + хвост от старых».
    const route = read("src/app/api/twa/orders/route.ts");
    const hybrid = route.slice(route.indexOf("async function fetchAwaitingLinkHybrid("));
    expect(hybrid.slice(0, 1600)).toContain("priorityAt: { not: null }");
  });

  it("«Требуют внимания» пересортируется в памяти — приоритет там тоже первый", () => {
    const route = read("src/app/api/twa/orders/route.ts");
    expect(route).toContain("(a.priorityAt ? 0 : 1) - (b.priorityAt ? 0 : 1) || attentionRank(a) - attentionRank(b)");
  });
});

describe("«Первым делом» на обеих главных", () => {
  const lib = read("src/lib/first-in-line.ts");

  it("список один на сайт и телефон", () => {
    // Две копии запроса разошлись бы: «выкупать первым» на телефоне и на сайте
    // обязано значить один и тот же список.
    expect(read("src/lib/admin-overview.ts")).toContain("loadFirstInLine");
    expect(read("src/app/api/twa/dashboard/route.ts")).toContain("loadFirstInLine");
  });

  it("границы — те же, что у вкладки «Выкупить»", () => {
    expect(lib).toContain("BUYOUT_QUEUE_SQL");
    // 📣 с 01.11.2026: в границы входит и «писали за 48 ч»; торопят ли — решает классификатор.
    expect(lib).toContain('("rebuyAt" IS NOT NULL OR "priorityAt" IS NOT NULL OR "isDirectOrder" = true OR ${recentContactExistsSql()})');
    expect(lib).toContain("orderWhereSql: BUYOUT_QUEUE_SQL");
  });

  it("порядок внутри блока: 🔁 перевыкуп → ⚡ → прямые → возраст", () => {
    expect(lib).toContain("FIRST_IN_LINE_ORDER_SQL");
    // NULLS LAST обязателен и у перевыкупа: без него наверх уехали бы все обычные.
    expect(FIRST_IN_LINE_ORDER_SQL).toBe(
      '"rebuyAt" DESC NULLS LAST, "priorityAt" DESC NULLS LAST, "isDirectOrder" DESC, COALESCE("pendingAt", "createdAt") ASC',
    );
  });

  it("блок стоит везде: Главная и «Выкупы» в TWA, «Обзор» и «Выкупить» на сайте", () => {
    // Одна копия на платформу: TWA — FirstInLineBlock, сайт — FirstInLinePanel.
    // Копия внутри экрана уже раз разошлась бы со второй.
    expect(read("src/app/twa/_components/screens/Dashboard.tsx")).toContain("<FirstInLineBlock");
    expect(read("src/app/twa/_components/screens/OrdersScreen.tsx")).toMatch(/filter === "BUYOUT" && !query && \(\s*<div[^>]*>\s*(?:<RbxrubyCard[^>]*\/>\s*)?<FirstInLineBlock/);
    expect(read("src/components/admin/overview/overview-screen.tsx")).toContain("<FirstInLinePanel");
    expect(read("src/components/admin/orders/orders-workspace.tsx")).toMatch(/slice === "BUYOUT"[^\n]*\n[\s\S]{0,400}<FirstInLinePanel/);
    // Пустой блок не рисуется, группы и копирование — из общего правила.
    for (const file of ["src/app/twa/_components/FirstInLineBlock.tsx", "src/components/admin/first-in-line/first-in-line-panel.tsx"]) {
      const src = read(file);
      expect(src).toContain("if (visible.length === 0) return null;");
      // Группы и фильтр «Все/одна группа» — из общего правила.
      expect(src).toContain("firstVisibleGroups(visible, filter, data)");
      expect(src).toContain("firstCopyableIds(");
      // «Выкуплено» — не сразу: на сайте отмена за FIRST_UNDO_MS, в TWA —
      // подтверждение в шторке (16.11.2026, промахи при прокрутке).
      expect(src).toMatch(/FIRST_UNDO_MS|<ConfirmBuyoutSheet/);
      // Заметка из блока НЕ затирает машинный аудит.
      expect(src).toContain('action: "set-note", orderId: order.id, note: next, keepTags: true');
    }
  });

  it("у разбитого заказа копируются ВСЕ невыкупленные части", () => {
    // Повтор пасса не схлопывается — это две покупки с разных аккаунтов.
    expect(lib).toContain("purchasedAt: null");
    expect(lib).toContain("bucket.push(part.gamepassId)");
  });

  it("заметка из блока НЕ затирает машинный аудит заметки", () => {
    // Поведение — `bots/shared/__tests__/commands-edit.test.ts` («замена слов не трогает историю»).
    expect(read("src/app/api/twa/orders/_actions/commands.ts")).toContain("keepTags: body.keepTags === true");
    expect(read("bots/shared/commands/marks.ts")).toContain("input.keepTags ? withHumanNote(order.adminNote, text)");
    expect(read("src/lib/first-in-line.ts")).toContain("function humanNote(");
  });

  it("тип для клиента лежит вне server-only модуля", () => {
    // Иначе клиентский бандл потянул бы за собой Prisma.
    expect(read("src/types/first-in-line.ts")).not.toContain('import "server-only"');
    expect(lib).toContain('import "server-only"');
  });
});

describe("правила действия", () => {
  const marks = read("bots/shared/commands/marks.ts");
  const raise = marks.slice(marks.indexOf("export async function raiseOrder("), marks.indexOf("export async function dismissNag("));

  it("замороженный заказ поднять нельзя — он выключен из очередей целиком", () => {
    expect(raise).toContain("if (order.heldAt) return refuse(409, heldRefusal(");
  });

  it("закрытые заказы поднимать нечего", () => {
    expect(raise).toContain("inGroup(order.status, QUEUEABLE_STATUSES)");
    expect(QUEUEABLE_STATUSES).not.toContain("COMPLETED");
    expect(QUEUEABLE_STATUSES).not.toContain("REJECTED");
  });

  it("хранится момент нажатия, а не флаг — поднятый последним идёт первым", () => {
    expect(raise).toContain("priorityAt: input.now ?? new Date(), priorityBy: input.by.name");
  });
});

describe("обе админки умеют поднимать заказ", () => {
  it("TWA: действие в меню карточки и метка в ленте", () => {
    const screen = read("src/app/twa/_components/screens/OrdersScreen.tsx");
    expect(screen).toContain('action: "set-priority"');
    expect(screen).toContain("twa-oc-prio");
    expect(screen).toContain('canOrderAction(order, "priority")');
    // 30.11.2026: «Поднять» — общий значок-стрелка (order-marks) вместо ⚡ «Вперёд очереди».
    expect(screen).toContain("<b>Поднять — выкупать первым</b>");
    expect(screen).toContain("<RaiseIcon");
  });

  it("сайт: кнопка в строке, в карточке, в досье, клавиша P и команда палитры", () => {
    const workspace = read("src/components/admin/orders/orders-workspace.tsx");
    const dossier = read("src/components/admin/orders/order-dossier.tsx");
    const palette = read("src/components/admin/orders/command-palette.tsx");
    expect(workspace).toContain('action: "set-priority"');
    expect(workspace).toContain('if (key === "p" && cursorOrder)');
    expect(workspace).toContain("styles.rowPriority");
    expect(dossier).toContain("onPriority");
    expect(palette).toContain('onCommand("priority")');
  });

  it("у действия есть обратное — приоритет снимается тем же способом", () => {
    const workspace = read("src/components/admin/orders/orders-workspace.tsx");
    expect(workspace).toContain('inverse: { action: "set-priority", priority: !on }');
  });
});
