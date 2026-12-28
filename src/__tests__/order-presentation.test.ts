import {
  readinessFor, ageBasis, ageTone, canComplete, fmtAge, grossOf, isHeld, laneOf,
  orderBadge, orderFlag, nextStepFor, primaryActionFor, type PresentableOrder,
  fmtSpan, waitSplit, spanView, countdownView, fmtLeft,
} from "@/lib/order-presentation";

const base: PresentableOrder = {
  amount: 1000,
  status: "PENDING",
  wbCode: "ZZF7T5B",
  gamepassUrl: "https://www.roblox.com/game-pass/1907029789",
  heldAt: null,
  isDirectOrder: false,
  orderSource: "WB_DBS",
  buyoutErrorCode: null,
  createdAt: new Date(Date.now() - 9 * 3600_000).toISOString(),
  pendingAt: new Date(Date.now() - 4 * 3600_000).toISOString(),
  robloxUsername: "Anastasia_M",
};

const order = (patch: Partial<PresentableOrder> = {}): PresentableOrder => ({ ...base, ...patch });

describe("грязные и чистые робуксы", () => {
  it("грязные = чистые ÷ 0,7 с округлением вверх", () => {
    expect(grossOf(1000)).toBe(1429);
    expect(grossOf(500)).toBe(715);
    expect(grossOf(2000)).toBe(2858);
  });
});

describe("возраст", () => {
  it("в очереди выкупа считается от попадания в неё, а не от создания", () => {
    expect(ageBasis(order())).toBe(base.pendingAt);
    expect(ageBasis(order({ status: "AWAITING_GAMEPASS" }))).toBe(base.createdAt);
  });

  it("красится по порогам, а не по вкусу экрана", () => {
    const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
    expect(ageTone(ago(1))).toBe("green");
    expect(ageTone(ago(6))).toBe("yellow");
    expect(ageTone(ago(20))).toBe("orange");
    expect(ageTone(ago(48))).toBe("red");
    expect(ageTone(null)).toBe("muted");
  });

  it("формат компактный и без склонений", () => {
    expect(fmtAge(new Date(Date.now() - 40 * 60_000).toISOString())).toBe("40 мин");
    expect(fmtAge(new Date(Date.now() - 3 * 3600_000).toISOString())).toBe("3 ч");
    expect(fmtAge(new Date(Date.now() - 74 * 3600_000).toISOString())).toBe("3 дн");
    expect(fmtAge(null)).toBe("—");
  });
});

describe("заморозка бьёт статус", () => {
  const held = order({ heldAt: new Date().toISOString(), heldReason: "спор по заказу на WB" });

  it("бейдж и главное действие говорят только про разморозку", () => {
    expect(orderBadge(held)).toEqual({ label: "❄️ Заморожен", tone: "ice" });
    expect(primaryActionFor(held)).toMatchObject({ action: "unhold", tone: "ice" });
  });

  it("выкупить замороженный заказ нельзя ни одним путём", () => {
    expect(canComplete(held)).toBe(false);
    expect(isHeld(held)).toBe(true);
  });

  it("причина заморозки уходит во флаг", () => {
    expect(orderFlag(held)?.text).toContain("спор по заказу на WB");
  });
});

describe("главное действие определяется состоянием, а не срезом", () => {
  it("Ручная отметка не подтверждает непроверенную цену", () => {
    expect(primaryActionFor(order())).toMatchObject({ action: "complete", label: "Отметить выкуп", tone: "blue" });
    expect(primaryActionFor(order(), { isForSale: true, priceMismatch: false, livePrice: 1429 })?.tone).toBe("green");
    expect(canComplete(order())).toBe(true);
  });

  it("ошибка с пассом возвращается в очередь, без пасса — не предлагает ничего", () => {
    expect(primaryActionFor(order({ status: "ERROR" }))).toMatchObject({ action: "restore-to-buyout", label: "Вернуть" });
    expect(primaryActionFor(order({ status: "ERROR", gamepassUrl: null }))).toBeNull();
  });

  it("без пасса выкупать нечего — только написать клиенту", () => {
    expect(primaryActionFor(order({ status: "AWAITING_GAMEPASS", gamepassUrl: null }))).toMatchObject({ kind: "contact" });
  });

  it("прямой заказ до оплаты не закрывается и не выкупается", () => {
    expect(primaryActionFor(order({ status: "AWAITING_PAYMENT", isDirectOrder: true }))).toBeNull();
    expect(primaryActionFor(order({ status: "PAYMENT_PENDING", isDirectOrder: true }))).toBeNull();
  });

  it("закрытый заказ действий не предлагает", () => {
    expect(primaryActionFor(order({ status: "COMPLETED" }))).toBeNull();
    expect(primaryActionFor(order({ status: "REJECTED" }))).toBeNull();
  });

  it("разбитый заказ закрывается только последней частью", () => {
    const partial = order({ splitGamepasses: [{ purchasedAt: new Date().toISOString() }, { purchasedAt: null }] });
    expect(primaryActionFor(partial)).toBeNull();
    const full = order({ splitGamepasses: [{ purchasedAt: new Date().toISOString() }, { purchasedAt: new Date().toISOString() }] });
    expect(primaryActionFor(full)).toMatchObject({ action: "complete" });
    const stale = { livePrice: 2143, expected: 2858, priceMismatch: true, isForSale: true };
    const done = { ...full, amount: 2000 };
    expect(primaryActionFor(done, stale)).toMatchObject({ action: "complete", labelLong: "Подтвердить выкуп · 2 из 2" });
    expect(orderFlag(done, stale)).toBeNull();
    expect(nextStepFor(done, stale)?.text).toContain("подтвердить выкуп");
    expect(readinessFor(done, stale)).toMatchObject({ ready: false, buyoutShare: 1, label: "Выкуплено · 2 из 2" });
    expect(primaryActionFor({ ...done, heldAt: "x" }, stale)?.action).toBe("unhold");
    expect(primaryActionFor({ ...done, status: "COMPLETED" }, stale)).toBeNull();
  });
});

describe("строка-флаг: порядок веток = порядок срочности", () => {
  it("рег. цена важнее всего остального", () => {
    const flag = orderFlag(order({ buyoutErrorCode: "REGIONAL_PRICE" }), { isForSale: false });
    expect(flag).toMatchObject({ tone: "red" });
    expect(flag?.text).toContain("рег. цена");
  });

  it("снятый пасс важнее расхождения цены", () => {
    expect(orderFlag(order(), { isForSale: false, priceMismatch: true, livePrice: 1500 })?.text).toContain("снят с продажи");
  });

  it("расхождение цены называет обе цифры", () => {
    const flag = orderFlag(order(), { isForSale: true, priceMismatch: true, livePrice: 1500, expected: 1429 });
    expect(flag?.tone).toBe("orange");
    // ru-RU разделяет разряды неразрывным пробелом — сверяемся тем же форматом.
    expect(flag?.text).toContain((1500).toLocaleString("ru-RU"));
    expect(flag?.text).toContain((1429).toLocaleString("ru-RU"));
  });

  it("зелёная строка без живой проверки не появляется", () => {
    expect(orderFlag(order())).toBeNull();
    expect(orderFlag(order(), { isForSale: true, livePrice: 1429, priceMismatch: false })?.tone).toBe("green");
  });

  it("прогресс частей показывается только там, где его попросили", () => {
    const partial = order({ splitGamepasses: [{ purchasedAt: new Date().toISOString() }, { purchasedAt: null }] });
    expect(orderFlag(partial)).toBeNull();
    expect(orderFlag(partial, null, 0, { splitProgress: true })?.text).toContain("куплено 1 из 2");
  });

  it("после трёх напоминаний зовём дожать руками и считаем честно: их 4 (с 12.09)", () => {
    expect(orderFlag(order({ status: "AWAITING_GAMEPASS", gamepassUrl: null }), null, 3)?.text).toBe("бот отправил 3 из 4 напоминаний — дожимать вручную");
  });
});

describe("полоса источника", () => {
  it("DBS, прямой и обычный ВБ различаются", () => {
    expect(laneOf({ orderSource: "WB_DBS", isDirectOrder: false })).toBe("WB_DBS");
    expect(laneOf({ orderSource: "DIRECT", isDirectOrder: true })).toBe("DIRECT");
    expect(laneOf({ orderSource: "WB", isDirectOrder: false })).toBe("WB");
  });
});

describe("два времени ожидания (30.11.2026, «кольцо в эстафете»)", () => {
  const now = Date.now();
  const at = (h: number) => new Date(now - h * 3600_000).toISOString();

  it("в очереди: у покупателя — до readyAt, у нас — от него; «Вернуть в очередь» (pendingAt) не сбрасывает", () => {
    const w = waitSplit(order({ createdAt: at(30), readyAt: at(5), pendingAt: at(1) }), now);
    expect(w.state).toBe("ours");
    expect(fmtSpan(w.clientMs)).toBe("1д 1ч");
    expect(fmtSpan(w.oursMs!)).toBe("5ч");
    expect(w.tone).toBe("yellow");
    expect(ageBasis(order({ readyAt: at(5), pendingAt: at(1) }))).toBe(at(5));
  });

  it("без readyAt — от pendingAt, как раньше", () => {
    const w = waitSplit(order({ createdAt: at(9), pendingAt: at(4), readyAt: null }), now);
    expect(fmtSpan(w.oursMs!)).toBe("4ч");
    expect(fmtSpan(w.clientMs)).toBe("5ч");
  });

  it("пасса нет — мяч у покупателя: без срочного цвета", () => {
    const w = waitSplit(order({ status: "AWAITING_GAMEPASS", createdAt: at(28), pendingAt: null }), now);
    expect(w.state).toBe("client");
    expect(w.oursMs).toBeNull();
    expect(w.tone).toBe("muted");
  });

  it("выкуплен: наша часть — до выкупа", () => {
    const w = waitSplit(order({ status: "COMPLETED", createdAt: at(10), readyAt: at(8), completedAt: at(2) }), now);
    expect(w.state).toBe("done");
    expect(fmtSpan(w.oursMs!)).toBe("6ч");
  });

  it("доля на кольце — от 15 до 85 %, чтобы читались обе части", () => {
    expect(waitSplit(order({ createdAt: at(24 * 9), readyAt: at(1) }), now).oursShare).toBe(15);
    expect(waitSplit(order({ createdAt: at(30), readyAt: at(29.9) }), now).oursShare).toBe(85);
  });

  it("выкуплен без отметки «стал нашим» — всё равно «готово» (зелёное кольцо)", () => {
    const w = waitSplit(order({ status: "COMPLETED", createdAt: at(10), readyAt: null, pendingAt: null, completedAt: at(2) }), now);
    expect(w.state).toBe("done");
    expect(w.oursMs).toBeNull();
    expect(w.doneAt).toBe(at(2));
  });

  it("компактный формат для кольца", () => {
    expect(fmtSpan(20_000)).toBe("<1м");
    expect(fmtSpan(50 * 60_000)).toBe("50м");
    expect(fmtSpan(27 * 3600_000)).toBe("1д 3ч");
    expect(fmtSpan(24 * 3600_000)).toBe("1д");
    expect(fmtSpan(12 * 24 * 3600_000 + 5 * 3600_000)).toBe("12д");
  });
});

describe("«сутки» и «отсчёт» (01.12.2026, «кольца везде»)", () => {
  const now = Date.now();
  const ago = (h: number) => new Date(now - h * 3600_000).toISOString();
  const ahead = (h: number) => new Date(now + h * 3600_000).toISOString();

  it("сутки: дуга замыкается за 24 ч, цвет — та же шкала", () => {
    expect(spanView(ago(3), now)).toMatchObject({ share: 13, tone: "yellow" });
    expect(spanView(ago(0.5), now)).toMatchObject({ share: 3, tone: "green" });
    expect(spanView(ago(30), now)).toMatchObject({ share: 100, tone: "red" });
    expect(spanView(null, now)).toBeNull();
  });

  it("отсчёт: цвет по остатку, вышло — красное замкнутое кольцо с минусом", () => {
    expect(countdownView(ahead(18), ago(6), now)).toMatchObject({ share: 75, tone: "green", over: false });
    expect(countdownView(ahead(1), ago(23), now)).toMatchObject({ tone: "orange", over: false });
    const late = countdownView(ago(2), ago(26), now)!;
    expect(late).toMatchObject({ share: 100, tone: "red", over: true });
    expect(fmtLeft(late.leftMs)).toBe("−2ч");
  });
});

it("без положительной цены нет подтверждения", () => {
  for (const livePrice of [null, undefined, 0]) {
    const live = { isForSale: true, livePrice, priceMismatch: false };
    expect(readinessFor(base, live).ready).toBe(false);
    expect(orderFlag(base, live)?.tone).not.toBe("green");
  }
});
