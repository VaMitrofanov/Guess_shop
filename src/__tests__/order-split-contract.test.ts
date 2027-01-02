import { readFileSync } from "fs";
import path from "path";
import { purchaseCost } from "../../bots/shared/order-split";
import { ATTACHABLE_STATUSES } from "../../bots/shared/order-status";

const ROOT = path.join(__dirname, "..", "..");
/* С 28.12.2026 запись — в командах ядра, живая цена — в `_actions/passes.ts`. Поведение набора:
   `bots/shared/__tests__/commands-buyout.test.ts` и `commands-edit.test.ts`. */
const live = readFileSync(path.join(ROOT, "src/app/api/twa/orders/_actions/passes.ts"), "utf8");
const passCard = readFileSync(path.join(ROOT, "src/app/api/twa/orders/_actions/pass-info.ts"), "utf8");
const actions = readFileSync(path.join(ROOT, "src/app/api/twa/orders/_actions/commands.ts"), "utf8");
const buyout = readFileSync(path.join(ROOT, "bots/shared/commands/buyout.ts"), "utf8");
const passes = readFileSync(path.join(ROOT, "bots/shared/commands/passes.ts"), "utf8");
const screen = readFileSync(path.join(ROOT, "src/app/twa/_components/screens/OrdersScreen.tsx"), "utf8");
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
    expect(live).toMatch(/if \(order\.splitGamepasses\.length && !part\) \{[^]*?splitAllDone: true[^]*?continue; \}\s*const gpId = part\?\.gamepassId/);
    expect(live).toContain("!results[ids[0]]?.splitAllDone");
  });

  it("живая цена сверяется с номиналом ЧАСТИ, а не заказа", () => {
    // Сверка с order.amount означала бы, что пасс за 1429 никогда не пройдёт
    // в заказ на 3000 — то есть разбиение не работает вовсе.
    expect(live).toContain("expected: expectedGamepassPrice(part?.amount ?? order.amount)");
    expect(live).toContain("priceMismatch:");
  });

  it("«Выкуплено» закрывает заказ и все его части одной записью", () => {
    const close = buyout.slice(buyout.indexOf("export async function closeBought("), buyout.indexOf("export async function completeOrder("));
    expect(close).toContain("db.$transaction");
    expect(close).toContain("where: { orderId: order.id, purchasedAt: null }, data: { purchasedAt: at }");
  });

  it("отметка части сама заказ не закрывает: клиенту рано писать «готово»", () => {
    const mark = buyout.slice(buyout.indexOf("export async function markOrderPart("));
    expect(mark).toContain("allDone: splitIsComplete(parts)");
    expect(mark).not.toMatch(/closeBought|to: "COMPLETED"/);
  });

  it("себестоимость — сумма частей, а не цена одного пасса на весь заказ", () => {
    expect(buyout).toContain("const gross = purchaseCost(order.amount, order.splitGamepasses);");
    expect(buyout).toContain("buildOrderProfitSnapshot(order, settings ?? {}, gross)");
    expect(purchaseCost(1500, [{ amount: 1000, chargedPrice: 1430 }, { amount: 500, chargedPrice: null }])).toBe(1430 + 715);
    expect(purchaseCost(500, [])).toBe(715);
  });

  /* ── Привязка не зависит от молчания Roblox ───────────────────────────────
     03.09.2026: заказ на 2000 не разбивался вовсе — `set-gamepass-split`
     спрашивал пасс только у серверного браузера, а тот лежал. Разбиение не
     тратит робуксы: оно записывает, чем закрывается заказ. Ронять его из-за
     чужого молчания — терять работу админа, ничего не выигрывая в безопасности.
     ──────────────────────────────────────────────────────────────────────── */
  describe("привязка переживает молчащий Roblox", () => {
    it("карточку пасса спрашивает через мост и не дольше бюджета", () => {
      const body = passCard.slice(passCard.indexOf("export async function readPassCard("));
      // С российского хоста прямой путь до API Roblox пропадал неделями.
      expect(body).toContain("getGamepassById(gamepassId)");
      expect(body).toContain("CARD_BUDGET_MS");
      expect(body).toContain("return card && {");
    });

    it("не ответил никто — разбиение всё равно записано, но со следом", () => {
      expect(passes).toContain("const unverified = ids.filter((id) => !cards.get(id));");
      expect(passes).toContain("БЕЗ ПРОВЕРКИ");
      // И экран обязан сказать это вслух, а не показать обычное «готово».
      expect(actions).toContain("warning: unverified.length");
      expect(screen).toContain("d?.warning");
      expect(deskDialog).toContain("data?.warning");
    });

    it("ответивший источник по-прежнему может ЗАПРЕТИТЬ разбиение", () => {
      // Деградация касается только молчания Roblox. Если пасс снят с продажи,
      // стоит не столько или принадлежит чужому нику — это отказ, как и был.
      expect(passes).toContain("не выставлен на продажу");
      expect(passes).toContain("partPriceMatches(part, card.price)");
      expect(passes).toContain("order.robloxUsername.toLowerCase() !== card.sellerName.toLowerCase()");
    });

    it("непроверенную часть перед покупкой проверяют заново", () => {
      // Ровно то, что делает деградацию безопасной: копируя ID, админ видит живую цену.
      expect(live).toContain('body.intent === "inspect" || body.intent === "buy"');
      expect(live).toContain("getGpInfoCached(id, { fresh })");
    });
  });

  it("состав нельзя менять после частичного выкупа", () => {
    expect(passes).toContain("if (order.splitGamepasses.some((part) => part.purchasedAt))");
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
    expect(live).toContain("const part = order.splitGamepasses.find((p) => !p.purchasedAt);");
    expect(live).toContain("expected: expectedGamepassPrice(part?.amount ?? order.amount)");
  });

  it("ручная отметка части НЕ уведомляет клиента", () => {
    const mark = actions.slice(actions.indexOf('"mark-split-part": async'), actions.indexOf('"resend-completed-notice": async'));
    expect(mark.length).toBeGreaterThan(50);
    // Клиент получил не весь заказ — «заказ выполнен» было бы неправдой.
    expect(mark).not.toMatch(/deliverCompletion|resendCompletion|notify/);
  });

  it("уведомление клиенту шлёт только закрытие всего заказа", () => {
    const complete = actions.slice(actions.indexOf("complete: async"), actions.indexOf('"mark-split-part": async'));
    expect(complete).toContain("after(() => deliverCompletion(orderId, done.completedAt))");
  });

  it("ручное «Выкуплено» закрывает и оставшиеся части", () => {
    // Иначе карточка COMPLETED показывала бы «1/3» и вводила в заблуждение.
    expect(buyout).toContain("tx.wbOrderGamepass.updateMany({ where: { orderId: order.id, purchasedAt: null }");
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
  // Поведение — `bots/shared/__tests__/commands-edit.test.ts` («снять набор: …»).
  const branch = passes.slice(passes.indexOf("export async function clearSplit("));
  test("пасс заказа — только часть суммы → заказ снова ждёт один пасс", () => {
    expect(branch).toContain('to: "AWAITING_GAMEPASS"');
    expect(branch).toContain("gamepassUrl: null");
    expect(branch).toContain("bought === 0");
    expect(branch).toContain("head.amount < order.amount");
  });
  test("заказ, который выкупают прямо сейчас, не трогаем", () => {
    expect(branch).toContain('await atRbxrubyRefusal(db, order.id, "change")');
    expect(ATTACHABLE_STATUSES).not.toContain("IN_PROGRESS");
    expect(branch).toContain('inGroup(order.status, ATTACHABLE_STATUSES) && order.status !== "AWAITING_GAMEPASS"');
  });
  test("админка показывает, что заказ ждёт пасс", () => {
    const twa = readFileSync(path.join(__dirname, "..", "app", "twa", "_components", "screens", "OrdersScreen.tsx"), "utf8");
    expect(twa).toContain('toast(d?.message ?? "Разбиение снято", "success")');
  });
});
