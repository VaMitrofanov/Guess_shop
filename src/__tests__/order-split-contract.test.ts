import { readFileSync } from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..");
const route = readFileSync(path.join(ROOT, "src/app/api/twa/orders/route.ts"), "utf8");
const screen = readFileSync(path.join(ROOT, "src/app/twa/_components/screens/OrdersScreen.tsx"), "utf8");
const completion = readFileSync(path.join(ROOT, "src/lib/order-completion.ts"), "utf8");
const schema = readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");
const deskDialog = readFileSync(path.join(ROOT, "src/components/admin/orders/split-dialog.tsx"), "utf8");
const deskWorkspace = readFileSync(path.join(ROOT, "src/components/admin/orders/orders-workspace.tsx"), "utf8");
const deskDossier = readFileSync(path.join(ROOT, "src/components/admin/orders/order-dossier.tsx"), "utf8");

/**
 * Разбиение заменяет собой прайс-гард заказа, поэтому его контракт — это
 * контракт денег. Эти проверки держат ровно те места, где ошибка стоит робуксов.
 */
describe("контракт разбитого выкупа", () => {
  it("после последней отметки не проверяет первый пасс по полной цене и не бронирует выкуп", () => {
    const check = route.slice(route.indexOf('if (action === "gp-live-check")'), route.indexOf('if (action === "hold"'));
    expect(check).toMatch(/if \(parts.length && !activePart\) \{[^]*?splitAllDone: true[^]*?continue;\s*\}\s*const gpId = activePart/);
    expect(check).toContain("!results[ids[0]]?.splitAllDone");
  });

  it("живая цена сверяется с номиналом ЧАСТИ, а не заказа", () => {
    // Сверка с order.amount означала бы, что пасс за 1429 никогда не пройдёт
    // в заказ на 3000 — то есть разбиение не работает вовсе.
    const check = route.slice(route.indexOf('if (action === "gp-live-check")'), route.indexOf('if (action === "hold"'));
    expect(check).toContain("expected: expectedGamepassPrice(activePart ? activePart.amount : o.amount)");
    expect(check).toContain("priceMismatch:");
  });

  it("«Выкуплено» закрывает заказ и все его части одной записью", () => {
    const close = completion.slice(completion.indexOf("export async function closeManual"), completion.indexOf("export async function markManualPart"));
    expect(close).toContain("prisma.$transaction");
    expect(close).toContain("where: { orderId: order.id, purchasedAt: null }, data: { purchasedAt: completedAt }");
  });

  it("отметка части сама заказ не закрывает: клиенту рано писать «готово»", () => {
    const mark = route.slice(route.indexOf('if (action === "mark-split-part")'), route.indexOf('if (action === "reject")'));
    expect(mark).toContain("allDone: splitIsComplete(fresh)");
    expect(mark).not.toMatch(/closeManual|to: "COMPLETED"/);
  });

  it("себестоимость — сумма частей, а не цена одного пасса на весь заказ", () => {
    const complete = route.slice(route.indexOf('if (action === "complete")'), route.indexOf('if (action === "resend-completed-notice")'));
    expect(complete).toContain("splitParts.reduce((sum, p) => sum + (Number(p.chargedPrice) || expectedGamepassPrice(p.amount)), 0)");
    expect(complete).toContain("buildOrderProfitSnapshot(order, settings ?? {}, purchaseRobux)");
  });

  /* ── Привязка не зависит от молчания Roblox ───────────────────────────────
     03.09.2026: заказ на 2000 не разбивался вовсе — `set-gamepass-split`
     спрашивал пасс только у серверного браузера, а тот лежал. Разбиение не
     тратит робуксы: оно записывает, чем закрывается заказ. Ронять его из-за
     чужого молчания — терять работу админа, ничего не выигрывая в безопасности.
     ──────────────────────────────────────────────────────────────────────── */
  describe("привязка переживает молчащий Roblox", () => {
    it("карточку пасса спрашивает через мост и не дольше бюджета", () => {
      const body = route.slice(route.indexOf("async function resolveGamepassForBinding(")).slice(0, 700);
      // С российского хоста прямой путь до API Roblox пропадал неделями.
      expect(body).toContain("getGamepassById(gamepassId)");
      expect(body).toContain("BINDING_BUDGET_MS");
      expect(body).toContain("if (!card) return null;");
    });

    it("не ответил никто — разбиение всё равно записано, но со следом", () => {
      const handler = route.slice(route.indexOf('if (action === "set-gamepass-split")'));
      const block = handler.slice(0, 8000);
      expect(block).toContain("const unverified: string[] = []");
      expect(block).toContain("БЕЗ ПРОВЕРКИ");
      // И экран обязан сказать это вслух, а не показать обычное «готово».
      expect(block).toContain("warning: unverified.length");
      expect(screen).toContain("d?.warning");
      expect(deskDialog).toContain("data?.warning");
    });

    it("ответивший источник по-прежнему может ЗАПРЕТИТЬ разбиение", () => {
      // Деградация касается только молчания Roblox. Если пасс снят с продажи,
      // стоит не столько или принадлежит чужому нику — это отказ, как и был.
      const handler = route.slice(route.indexOf('if (action === "set-gamepass-split")'));
      const block = handler.slice(0, 6000);
      expect(block).toContain("не выставлен на продажу");
      expect(block).toContain("partPriceMatches(part, info.price)");
      expect(block).toContain("sellerMatchesOrder(order.robloxUsername, info.sellerName)");
    });

    it("непроверенную часть перед покупкой проверяют заново", () => {
      // Ровно то, что делает деградацию безопасной: копируя ID, админ видит живую цену.
      expect(route).toContain('body.intent === "inspect" || body.intent === "buy"');
      expect(route).toContain("getGpInfoCached(id, { fresh })");
    });
  });

  it("состав нельзя менять после частичного выкупа", () => {
    expect(route).toContain("splitParts.some((p) => p.purchasedAt)");
  });

  it("карточка показывает прогресс, а кнопка называет номер части", () => {
    expect(screen).toContain("SplitPartsBlock");
    expect(screen).toContain("выкуплено");
    expect(screen).toContain("`Часть ${nextPartIdx + 1} из ${orderedSplit.length}`");
    // Промежуточный успех не должен читаться как «заказ закрыт».
    expect(screen).toContain("`Часть ${nextPartIdx + 1} выкуплена`");
  });

  it("один пасс МОЖЕТ стоять в нескольких частях — уникальности в схеме нет", () => {
    // Заказ на 2000 при единственном выставленном пассе на 1000 закрывается
    // двумя одинаковыми частями с РАЗНЫХ доноров. Вернувшийся @@unique снова
    // сделал бы такой заказ неразбиваемым вовсе.
    expect(schema).not.toContain("@@unique([orderId, gamepassId])");
    // Но исполнение ручное, и модалка обязана об этом предупреждать.
    expect(screen).toContain("AlreadyOwned");
  });

  describe("разбиение на сайте", () => {
    it("лист есть и доступен из досье, клавиатуры и палитры", () => {
      expect(deskWorkspace).toContain("SplitDialog");
      /* С 19.10.2026 строку «🧩 Разбить выкуп» в досье рисует общее меню
         инструментов (`@/lib/gamepass-tools`), поэтому её текста в файле досье
         больше нет — проверяем сам путь: инструмент есть в меню и зовёт
         `onSplit`, который и открывает лист. */
      expect(deskDossier).toContain("GamepassToolRows");
      expect(deskDossier).toContain('if (id === "split") { setTool(null); onSplit(); return; }');
      expect(readFileSync(path.join(ROOT, "src/lib/gamepass-tools.ts"), "utf8")).toContain('label: "Разбить выкуп"');
      // Клавиша S и команда палитры — иначе лист есть, но до него не дойти.
      expect(deskWorkspace).toContain('key === "s"');
      expect(deskWorkspace).toContain('command === "split"');
    });

    it("сохраняет тем же контрактом, что и телефон", () => {
      expect(deskDialog).toContain('action: "set-gamepass-split"');
      expect(deskDialog).toContain('action: "split-candidates"');
      expect(deskDialog).toContain('action: "clear-gamepass-split"');
      // Сумма обязана сойтись и частей должно быть от двух — те же ворота.
      expect(deskDialog).toContain("picked.length >= 2 && diff === 0");
    });

    it("подбор идёт через общее правило, а не своей арифметикой", () => {
      // Вторая копия размена разошлась бы с сервером на первом же 802+499.
      expect(deskDialog).toContain("planSplitFor");
      expect(deskDialog).toContain("MAX_SPLIT_PARTS");
    });

    it("при повторе пасса предупреждает: вторую часть покупает другой аккаунт", () => {
      expect(deskDialog).toContain("AlreadyOwned");
    });

    it("состав после частичного выкупа не редактируется", () => {
      expect(deskDialog).toContain("hasPurchased");
      expect(deskDialog).toContain("!hasPurchased && picked.length >= 2");
    });
  });

  it("бейдж «цена ≠ номиналу» сверяет ТЕКУЩУЮ часть с её номиналом", () => {
    // Иначе на каждом разбитом заказе висела бы ложная тревога: пасс за
    // 1429 R$ в заказе на 3000 — это норма, а не расхождение.
    expect(route).toContain("const activePart = parts.find((p) => !p.purchasedAt) ?? null");
    expect(route).toContain("expected: expectedGamepassPrice(activePart ? activePart.amount : o.amount)");
  });

  it("ручная отметка части НЕ уведомляет клиента", () => {
    const markStart = route.indexOf('if (action === "mark-split-part")');
    expect(markStart).toBeGreaterThan(-1);
    const markEnd = route.indexOf('if (action === "reject")', markStart);
    const markBlock = route.slice(markStart, markEnd > markStart ? markEnd : markStart + 4000);
    // Клиент получил не весь заказ — «заказ выполнен» было бы неправдой.
    expect(markBlock).not.toContain("notifyOrderCompleted");
  });

  it("уведомление клиенту шлёт только закрытие всего заказа", () => {
    const completeStart = route.indexOf('if (action === "complete")');
    const completeEnd = route.indexOf('if (action === "mark-split-part")', completeStart);
    expect(route.slice(completeStart, completeEnd)).toContain("after(() => deliverCompletion(orderId, completedAt))");
  });

  it("ручное «Выкуплено» закрывает и оставшиеся части", () => {
    // Иначе карточка COMPLETED показывала бы «1/3» и вводила в заблуждение.
    expect(route).toContain("await closeManual(order, completeMove, completedAt)");
    const store = readFileSync(path.join(ROOT, "src/lib/order-completion.ts"), "utf8");
    expect(store).toContain("where: { orderId: order.id, purchasedAt: null }");
  });

  it("когда все части отмечены, кнопка выкупа не предлагает купить купленное", () => {
    expect(screen).toContain("splitAllDone");
    expect(screen).toContain("&& !splitAllDone");
  });

  it("карточка объясняет разницу между галочкой и «Выкуплено»", () => {
    expect(screen).toContain("клиенту ничего не уходит");
  });

  it("ID части копируется по тапу и подтверждает это", () => {
    // Выкуп идёт вставкой ID в донорский аккаунт — это действие совершают
    // на каждой части, поэтому тап по ID копирует, а не открывает Roblox.
    expect(screen).toContain("copyText(p.gamepassId)");
    expect(screen).toContain("скопирован");
  });
});

/* 12.12.2026: снятая разбивка оставляла заказ «К выкупу» с пассом
   первой части (300 из 1000) — сторож цены кричал «429 ≠ 1429». */
describe("снятие разбивки без покупок", () => {
  const route = readFileSync(path.join(__dirname, "..", "app", "api", "twa", "orders", "route.ts"), "utf8");
  const branch = route.slice(route.indexOf('if (action === "clear-gamepass-split")'), route.indexOf('if (action === "rebind-order")'));
  test("пасс заказа — только часть суммы → заказ снова ждёт один пасс", () => {
    expect(branch).toContain('to: "AWAITING_GAMEPASS"');
    expect(branch).toContain("gamepassUrl: null");
    expect(branch).toContain("purchased.length === 0");
    expect(branch).toContain("headPart.amount < order.amount");
  });
  test("заказ, который выкупают прямо сейчас, не трогаем", () => {
    expect(branch).toContain('["PENDING", "REJECTED", "ERROR"].includes(order.status)');
  });
  test("админка показывает, что заказ ждёт пасс", () => {
    const twa = readFileSync(path.join(__dirname, "..", "app", "twa", "_components", "screens", "OrdersScreen.tsx"), "utf8");
    expect(twa).toContain('toast(d?.message ?? "Разбиение снято", "success")');
  });
});
