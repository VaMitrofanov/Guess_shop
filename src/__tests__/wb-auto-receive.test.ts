import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canCaptureDeliveryCode,
  canReceiveWbOrder,
  canSendWbGate,
  isWbStatusConflict,
  wbAutoReceiveAllowed,
  wbAutoReceiveWithinWindow,
  wbOrderAgeHours,
  wbOrderPlacedAt,
  wbReceiveRetryCutoff,
  wbReceiveRetryDue,
  wbReceiveRetriesExhausted,
  WB_AUTO_RECEIVE_ORDER_AGE_MS,
  WB_RECEIVE_MAX_ATTEMPTS,
  WB_RECEIVE_RECHECK_AFTER_ATTEMPTS,
  WB_RECEIVE_RETRY_DELAYS_MIN,
  WB_RECEIVE_RETRY_HORIZON_MS,
  WB_RECEIVE_RETRY_INTERVAL_MS,
} from "../../bots/shared/wb-delivery-policy";
import { deliveryCodeAckText } from "../../bots/shared/wb-auto-receive-signals";

const worker = readFileSync(resolve(__dirname, "../../bots/shared/wb-delivery-sync.ts"), "utf8");
const autoReceive = worker.slice(
  worker.indexOf("async function tryAutoReceive"),
  worker.indexOf("async function askBuyerToRecheckCode"),
);
const recheck = worker.slice(
  worker.indexOf("async function askBuyerToRecheckCode"),
  worker.indexOf("const MAX_CODE_RETRY_REQUESTS"),
);
const retrySweep = worker.slice(
  worker.indexOf("async function retryAutoReceive"),
  worker.indexOf("async function dispatchGatesForClosedOrders"),
);
const autoShip = worker.slice(
  worker.indexOf("async function tryAutoShip"),
  worker.indexOf("async function alertStuckDeliveries"),
);

describe("automatic WB delivery close", () => {
  it("is off unless both its own flag and the mutations flag are set", () => {
    expect(autoReceive).toContain('process.env.WB_DBS_AUTO_RECEIVE !== "true"');
    expect(autoReceive).toContain('process.env.WB_DBS_MUTATIONS_ENABLED !== "true"');
  });

  /** WB's one-hour window is the only deadline here that cannot be recovered
   * from, so closing the delivery must not queue behind anything. */
  it("closes the delivery before the gate is minted", () => {
    const capture = worker.slice(worker.indexOf("async function captureDeliveryCode"));
    const receive = capture.indexOf("await tryAutoReceive(");
    const gate = capture.indexOf("await tryAutoGate(");
    expect(receive).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(receive);
  });

  /** 20.08, заказ 5540950769: покупатель прислал код, WB отклонил его — и через
   * секунду покупатель получил «Заказ подтверждён» со ссылкой на получение.
   * Гейт обязан ждать закрытия доставки, иначе случайный набор цифр в чате
   * открывает выдачу. */
  it("hands out the gate only once the delivery is actually closed", () => {
    const capture = worker.slice(worker.indexOf("async function captureDeliveryCode"));
    // Не «не упало», а «закрыто»: исход попытки теперь возвращается явно.
    expect(capture).toContain("const { closed, skip } = await tryAutoReceive(");
    expect(capture).toContain("if (closed) await tryAutoGate(");
    // И сама отправка проверяет это ещё раз — её зовёт не только захват кода.
    const gate = worker.slice(worker.indexOf("async function tryAutoGate"));
    const guard = gate.slice(0, gate.indexOf("if (order.wbCode) return;"));
    expect(guard).toContain("if (!canSendWbGate(order)) return;");
    expect(canSendWbGate({ completedAt: null, cancelledAt: null })).toBe(false);
    expect(canSendWbGate({ completedAt: new Date(), cancelledAt: null })).toBe(true);
    // Тестовый заказ не ходит в WB вообще — иначе демо-прогон невозможен.
    expect(canSendWbGate({ completedAt: null, cancelledAt: null, isTest: true })).toBe(true);
    // Отменённый заказ не выдаётся никогда: деньги вернулись покупателю.
    expect(canSendWbGate({ completedAt: new Date(), cancelledAt: new Date() })).toBe(false);
  });

  /** Закрытие может случиться позже прихода кода — WB лагает, или оператор
   * закрывает заказ руками в кабинете. Покупателю всё равно нужно выдать код,
   * и делать это должен воркер, а не человек. */
  it("comes back for orders closed after the code arrived", () => {
    const sweep = worker.slice(
      worker.indexOf("async function dispatchGatesForClosedOrders"),
      worker.indexOf("/** Walks DBS orders through WB's own"),
    );
    expect(sweep).toContain('process.env.WB_DBS_AUTO_GATE !== "true"');
    expect(sweep).toContain('process.env.WB_CHAT_SEND_ENABLED !== "true"');
    expect(sweep).toContain('gateState: "NOT_ISSUED"');
    expect(sweep).toContain("completedAt: { gte:");
    expect(sweep).toContain("tryAutoGate(");
    // В цикле — строго после закрытия доставки.
    const cycle = worker.slice(worker.indexOf("export async function runWbDeliverySync"));
    expect(cycle).toContain('await step("auto-gate", () => dispatchGatesForClosedOrders(db))');
    expect(cycle.indexOf('await step("auto-gate"')).toBeGreaterThan(cycle.indexOf('await step("auto-receive"'));
  });

  /** 22.08, заказ 5550714937: восемь отказов `409` за восемь минут, код признан
   * неверным и стёрт — а ровно тот же код прошёл вручную из кабинета через
   * 3 ч 56 мин. Решение владельца: повторять «через 10–20–30 минут», а не
   * сдаваться на восьмой минуте. */
  it("retries for hours, because WB accepts the same code later", () => {
    expect(WB_RECEIVE_RETRY_INTERVAL_MS).toBeGreaterThanOrEqual(60_000);
    // Первые попытки подряд — короткий лаг WB стоит секунд, а не получаса.
    expect(WB_RECEIVE_RETRY_DELAYS_MIN.slice(0, 3)).toEqual([1, 1, 1]);
    // ...а дальше именно те паузы, которые назвал владелец.
    expect(WB_RECEIVE_RETRY_DELAYS_MIN).toEqual(expect.arrayContaining([10, 20, 30]));
    // Расписание целиком заведомо переживает четырёхчасовой лаг WB.
    const scheduleMs = WB_RECEIVE_RETRY_DELAYS_MIN.reduce((sum, min) => sum + min * 60_000, 0);
    expect(scheduleMs).toBeGreaterThan(4 * 60 * 60_000);
    expect(WB_RECEIVE_RETRY_HORIZON_MS).toBeGreaterThanOrEqual(scheduleMs);
    expect(WB_RECEIVE_MAX_ATTEMPTS).toBe(WB_RECEIVE_RETRY_DELAYS_MIN.length + 1);

    // Выборка — грубая (расписание в `where` не выразить), точный срок считает
    // `wbReceiveRetryDue` уже в памяти, иначе паузы существуют только на бумаге.
    expect(retrySweep).toContain("updatedAt: { lt: wbReceiveRetryCutoff(now) }");
    expect(retrySweep).toContain("wbReceiveRetryDue(order.deliverySecret, now)");
    expect(retrySweep).toContain("receivedAt: { gt: new Date(now.getTime() - WB_RECEIVE_RETRY_HORIZON_MS) }");

    const now = new Date("2026-08-21T10:00:00Z");
    expect(wbReceiveRetryCutoff(now).getTime()).toBe(now.getTime() - WB_RECEIVE_RETRY_INTERVAL_MS);

    // Пауза растёт с номером попытки, а не стоит на месте.
    const receivedAt = new Date("2026-08-21T09:00:00Z");
    const after = (failedAttempts: number, minutesAgo: number) => wbReceiveRetryDue(
      { failedAttempts, updatedAt: new Date(now.getTime() - minutesAgo * 60_000), receivedAt },
      now,
    );
    expect(after(1, 0)).toBe(false);   // только что пробовали
    expect(after(1, 2)).toBe(true);    // минута прошла
    expect(after(7, 5)).toBe(false);   // седьмой отказ ждёт двадцать минут
    expect(after(7, 25)).toBe(true);
    // Горизонт: код, пришедший семь часов назад, не повторяем вообще.
    expect(wbReceiveRetryDue(
      { failedAttempts: 3, updatedAt: new Date(now.getTime() - 60 * 60_000), receivedAt: new Date(now.getTime() - 7 * 60 * 60_000) },
      now,
    )).toBe(false);
    expect(wbReceiveRetriesExhausted({ failedAttempts: WB_RECEIVE_MAX_ATTEMPTS, updatedAt: now, receivedAt }, now)).toBe(true);
  });

  /** Расписание пройдено целиком, а отказ был внятным — только теперь код
   * считается неверным. Просим у покупателя новый вместо молчания и освобождаем
   * место под него: живой секрет не даёт `canCaptureDeliveryCode` сохранить
   * следующий код. */
  it("gives up on the code only after the whole schedule is spent", () => {
    const ask = worker.slice(
      worker.indexOf("async function askBuyerForAnotherCode"),
      worker.indexOf("async function retryAutoReceive"),
    );
    expect(autoReceive).toContain("askBuyerForAnotherCode(db, orderId, wbOrderId)");
    // Только на внятный отказ: на «исход неизвестен» покупателю не пишут.
    expect(autoReceive).toContain("if (exhausted && !unknown)");
    // Сдаёмся по расписанию и горизонту, а не по счётчику попыток в отрыве от времени.
    expect(autoReceive).toContain("const exhausted = wbReceiveRetriesExhausted(retryState);");
    expect(autoReceive).toContain("receivedAt: order.deliverySecret.receivedAt,");
    // И оператора не будят на каждой из пятнадцати попыток — только первая и последняя.
    expect(autoReceive).toContain("} else if (attempt <= 1 || exhausted) {");
    // CAS решает, кто пишет покупателю — дубля просьбы быть не может.
    expect(ask).toContain('chatState: "CODE_RECEIVED"');
    expect(ask).toContain('chatState: "CODE_REQUESTED", lastErrorCode: "DELIVERY_CODE_REJECTED"');
    expect(ask).toContain('encryptedValue: "PURGED"');
    expect(ask).toContain("wbCodeRetryMessage()");
    expect(ask).toContain("MAX_CODE_RETRY_REQUESTS");
    expect(ask).toContain("notifyDbsCodeRejected");
  });

  /** Середина расписания: покупателю говорят, что происходит, но код остаётся у
   * нас и повторы продолжаются. Сообщение-тупик через восемь минут отправляло
   * человека в поддержку и в отзыв, пока код был ещё вполне рабочим. */
  it("tells the buyer we are still trying without throwing their code away", () => {
    expect(autoReceive).toContain("attempt === WB_RECEIVE_RECHECK_AFTER_ATTEMPTS");
    expect(autoReceive).toContain("askBuyerToRecheckCode(db, orderId, wbOrderId, wbReceiveRetryDueAt(retryState))");
    expect(WB_RECEIVE_RECHECK_AFTER_ATTEMPTS).toBeLessThan(WB_RECEIVE_MAX_ATTEMPTS);
    // Код не стирается и состояние чата не откатывается — иначе повторы мертвы.
    expect(recheck).not.toContain('encryptedValue: "PURGED"');
    expect(recheck).not.toContain('chatState: "CODE_REQUESTED"');
    expect(recheck).toContain("wbCodeRecheckMessage()");
    // Ровно одно такое сообщение на заказ: claim через уникальный ключ аудита,
    // потому что `audit()` делает upsert и о дубле не сообщает.
    expect(recheck).toContain('idempotencyKey: `code-recheck:${orderId}`');
    expect(recheck).toContain("wbMarketplaceEvent.create");
    expect(recheck).toContain("notifyDbsCodeRecheck");
  });

  /** Пока мы часами повторяем отклонённый код, исправленный код из чата обязан
   * его заменить — иначе покупатель, сделавший ровно то, о чём его попросили,
   * пишет в пустоту. */
  it("lets a corrected code replace one WB has already rejected", () => {
    const live = { encryptedValue: "v1:delivery-code:x", expiresAt: new Date(Date.now() + 60_000) };
    const open = { completedAt: null, cancelledAt: null };
    expect(canCaptureDeliveryCode(open, { ...live, failedAttempts: 0 })).toBe(false);
    expect(canCaptureDeliveryCode(open, { ...live, failedAttempts: 1 })).toBe(true);
    // Закрытый заказ не принимает код ни при каких попытках.
    expect(canCaptureDeliveryCode({ completedAt: new Date(), cancelledAt: null }, { ...live, failedAttempts: 3 })).toBe(false);
  });

  it("refuses to close without a live code from the buyer", () => {
    const base = {
      completedAt: null,
      cancelledAt: null,
      lastErrorCode: null,
      chatState: "CODE_RECEIVED",
      gateState: "NOT_ISSUED",
      supplierStatus: "deliver",
      denominationSnapshot: 300,
      hasLiveSecret: true,
    };
    // The gate does not gate this any more — the WB clock outranks it.
    expect(canReceiveWbOrder(base)).toBe(true);
    expect(canReceiveWbOrder({ ...base, hasLiveSecret: false })).toBe(false);
  });

  it("needs a live code and WB's own agreement that it is out for delivery", () => {
    const base = {
      completedAt: null,
      cancelledAt: null,
      lastErrorCode: null,
      chatState: "CODE_RECEIVED",
      gateState: "NOT_ISSUED",
      denominationSnapshot: 300,
      hasLiveSecret: true,
      supplierStatus: "deliver",
    };
    expect(canReceiveWbOrder({ ...base, hasLiveSecret: false })).toBe(false);
    expect(canReceiveWbOrder({ ...base, supplierStatus: "new" })).toBe(false);
    expect(canReceiveWbOrder({ ...base, completedAt: new Date() })).toBe(false);
    // Re-checked against the live API too, not just our cached status.
    expect(autoReceive).toContain("fetchDbsStatuses");
    expect(autoReceive).toContain('/deliver/i.test(status.supplierStatus');
  });

  /** A half-closed order the operator cannot see is worse than a failed one. */
  it("fails closed and tells the operator", () => {
    expect(autoReceive).toContain("AUTO_RECEIVE_FAILED");
    expect(autoReceive).toContain("AUTO_RECEIVE_OUTCOME_UNKNOWN");
    expect(autoReceive).toContain("notifyDbsAutoReceiveFailed");
    // No loop inside a single attempt: bounded repetition is the sweep's job.
    expect(autoReceive).not.toMatch(/while\s*\(|for\s*\(/);
  });

  /** F1: the attempt used to be one-shot, taken at the instant the code landed.
   * If the order had not reached `deliver` yet — the normal case once the
   * auto-reply cut buyer response time to minutes — that single chance was
   * spent and never retried. */
  it("retries on every cycle instead of getting one shot at capture time", () => {
    expect(retrySweep).toContain("tryAutoReceive(");
    expect(retrySweep).toContain("consumedAt: null");
    expect(retrySweep).toContain("WB_RECEIVE_MAX_ATTEMPTS");
    // Wired into the cycle, not just defined.
    expect(worker).toContain('await step("auto-receive", () => retryAutoReceive(db))');
  });

  /** Every skip used to be a bare `return`: no audit row, no message, and from
   * the outside indistinguishable from a notification that never arrived. */
  it("names the reason it skipped instead of returning silently", () => {
    for (const reason of ["flag_off", "no_secret", "already_closed", "too_many_attempts", "wb_not_in_delivery", "order_too_old"]) {
      expect(autoReceive).toContain(`"${reason}"`);
    }
    expect(worker).toContain("notifyDbsCodeCaptured(await dbsRef(db, order.id, order.wbOrderId), skip");
  });

  /** Nothing walked a DBS order along WB's own ladder, so closing only worked
   * when a human had pushed it through the seller cabinet first. */
  it("moves the order to `deliver` itself, behind its own flag", () => {
    expect(autoShip).toContain('process.env.WB_DBS_AUTO_SHIP !== "true"');
    expect(autoShip).toContain('process.env.WB_DBS_MUTATIONS_ENABLED !== "true"');
    expect(autoShip).toContain("confirmDbsOrder");
    expect(autoShip).toContain("deliverDbsOrder");
    expect(autoShip).toContain("wbAutoShipAction");
    // Never touches an order that is already settled one way or another.
    expect(autoShip).toContain("completedAt: null");
    // 13.12.2026: 409 = покупатель отменил в первую минуту — пауза до сверки
    // статусов и одна запись в журнал на заказ, действие и код (не Date.now()).
    expect(autoShip).toContain("autoShipPausedUntil.has(order.id)");
    expect(autoShip).toContain("isWbStatusConflict(code)");
    expect(autoShip).not.toContain("${action}:${Date.now()}");
    expect(autoShip).toContain("cancelledAt: null");
    // Runs before the retry sweep: an order already in `deliver` is one the
    // buyer's code can close on arrival.
    const cycle = worker.slice(worker.indexOf("export async function runWbDeliverySync"));
    expect(cycle.indexOf('await step("auto-ship"')).toBeLessThan(cycle.indexOf('await step("auto-receive"'));
  });

  /** WB — это два независимых сервиса, и 20.08 лёг только чат: 500 на
   * `/seller/chats`, 504 на `/seller/events`, при этом marketplace отвечал 200.
   * Цикл был «всё или ничего», поэтому вместе с чатом переставали работать и
   * опрос статусов, и автоперевод в доставку, и автозакрытие — то есть падение
   * необязательного сервиса съедало единственный дедлайн, который не отыграть. */
  it("keeps closing deliveries when WB's chat service is down", () => {
    const cycle = worker.slice(worker.indexOf("export async function runWbDeliverySync"));
    // Каждый шаг изолирован общим хелпером, а не голым await.
    expect(cycle).toContain('await step("chat-events"');
    expect(cycle).toContain('await step("auto-ship"');
    expect(cycle).toContain('await step("auto-receive"');
    // Обязательства перед WB идут после чата — и обязаны выполняться, даже
    // когда чат уже упал.
    expect(cycle.indexOf('await step("auto-ship"')).toBeGreaterThan(cycle.indexOf('await step("chat-events"'));
    // Частичный отказ виден: «здоров» ставится только когда не упало ничего.
    expect(cycle).toContain("failures.length ? `DEGRADED:");
  });

  it("purges the buyer's code in the same transaction that closes the order", () => {
    const tx = autoReceive.slice(autoReceive.indexOf("db.$transaction"));
    expect(tx).toContain('completedAt: now');
    expect(tx).toContain('encryptedValue: "PURGED"');
  });
});

/** Решение владельца 21.08.2026. Заказ 5508870842 пролежал без кода пять дней,
 * покупатель в это время жаловался в чат — и код, присланный на пятый день,
 * закрыл бы доставку так же молча и мгновенно, как код на первой минуте.
 * Внутри четырёх часов это правильное поведение; дальше решает человек. */
describe("four-hour auto-close window", () => {
  const HOUR = 60 * 60_000;
  const placed = new Date("2026-08-16T12:00:00Z");

  it("is four hours from when the order was placed", () => {
    expect(WB_AUTO_RECEIVE_ORDER_AGE_MS).toBe(4 * HOUR);
  });

  it("closes on codes that arrive inside the window", () => {
    const order = { wbCreatedAt: placed, firstSeenAt: placed };
    expect(wbAutoReceiveWithinWindow(order, placed)).toBe(true);
    expect(wbAutoReceiveWithinWindow(order, new Date(placed.getTime() + 3.9 * HOUR))).toBe(true);
    expect(wbAutoReceiveWithinWindow(order, new Date(placed.getTime() + 4 * HOUR))).toBe(true);
  });

  it("hands the decision to a person once the window has passed", () => {
    const order = { wbCreatedAt: placed, firstSeenAt: placed };
    expect(wbAutoReceiveWithinWindow(order, new Date(placed.getTime() + 4 * HOUR + 1))).toBe(false);
    expect(wbAutoReceiveWithinWindow(order, new Date(placed.getTime() + 5 * 24 * HOUR))).toBe(false);
  });

  /** Окно считается от прихода кода, а не от «сейчас»: код, принятый на третьем
   * часу, обязан пережить лаг WB и восемь минут ретраев, а не быть брошенным на
   * четвёртом часу посреди уже начатого закрытия. */
  it("lets a code accepted inside the window finish its retries afterwards", () => {
    const order = { wbCreatedAt: placed, firstSeenAt: placed };
    const received = new Date(placed.getTime() + 3.99 * HOUR);
    expect(wbAutoReceiveWithinWindow(order, received)).toBe(true);
  });

  /** `firstSeenAt` — это когда заказ увидел воркер. После простоя воркера он
   * показал бы многодневный заказ свежим, поэтому слово WB главнее. */
  it("prefers WB's own creation time over when the worker noticed the order", () => {
    const noticedLate = { wbCreatedAt: placed, firstSeenAt: new Date(placed.getTime() + 20 * HOUR) };
    expect(wbOrderPlacedAt(noticedLate)).toEqual(placed);
    expect(wbAutoReceiveWithinWindow(noticedLate, new Date(placed.getTime() + 20 * HOUR))).toBe(false);
    // Заказы, заведённые до появления колонки, считаются от `firstSeenAt`.
    expect(wbOrderPlacedAt({ wbCreatedAt: null, firstSeenAt: placed })).toEqual(placed);
  });

  it("reports the order's age for the operator's message", () => {
    const order = { wbCreatedAt: placed, firstSeenAt: placed };
    expect(wbOrderAgeHours(order, new Date(placed.getTime() + 5 * HOUR))).toBe(5);
    expect(wbOrderAgeHours(order, placed)).toBe(0);
  });

  it("is wired into the closing attempt, ahead of any call to WB", () => {
    expect(autoReceive).toContain("wbAutoReceiveWithinWindow(order, order.deliverySecret.receivedAt)");
    expect(autoReceive.indexOf("wbAutoReceiveWithinWindow")).toBeLessThan(autoReceive.indexOf("receiveDbsOrder"));
  });

  /** Уведомление без кода бесполезно: закрыть доставку в кабинете WB оператор
   * может только кодом покупателя, а в чате WB он замаскирован. */
  it("puts the delivery code itself in the operator's message", () => {
    const capture = worker.slice(
      worker.indexOf("async function captureDeliveryCode"),
      worker.indexOf("async function backfillDeliveryCodes"),
    );
    expect(capture).toContain('skip === "order_too_old"');
    expect(capture).toContain("deliveryCode: code");
    expect(capture).toContain("ageHours: wbOrderAgeHours(order, receivedAt)");
  });

  /** Придержанный заказ не «застрял» — он ждёт человека по правилу, и второе
   * сообщение, толкающее закрыть доставку, противоречило бы первому. */
  it("does not also shout that the delivery is stuck", () => {
    const stuck = worker.slice(
      worker.indexOf("async function alertStuckDeliveries"),
      worker.indexOf("async function tryAutoGate"),
    );
    expect(stuck).toContain("type: AUTO_RECEIVE_HELD");
    expect(stuck).toContain("continue;");
  });
});

/* 21.11.2026: «бот на WB часами молчит». Код позже 4 ч приходил у 59 из 220
   заказов за две недели, и каждый ждал человека молча (p90 4 ч, максимум 13 ч,
   14 отмен). Теперь человек нужен только при тревожном сигнале. */
describe("за окном 4 ч решают сигналы, а не возраст (21.11.2026)", () => {
  const HOUR = 60 * 60_000;
  const placed = new Date("2026-11-20T08:00:00Z");
  const order = { wbCreatedAt: placed, firstSeenAt: placed };
  const late = new Date(placed.getTime() + 19 * HOUR);
  const calm = { corridor: true, claimOpen: false, buyerAskedCancel: false };

  it("заказ коридора без сигналов закрывается сам и через 19 ч", () => {
    expect(wbAutoReceiveAllowed(order, late, calm)).toBe(true);
  });

  it("заявка WB или просьба об отмене — решает человек", () => {
    expect(wbAutoReceiveAllowed(order, late, { ...calm, claimOpen: true })).toBe(false);
    expect(wbAutoReceiveAllowed(order, late, { ...calm, buyerAskedCancel: true })).toBe(false);
  });

  it("800code и прочие не-коридорные — по старому правилу 4 ч", () => {
    expect(wbAutoReceiveAllowed(order, late, { ...calm, corridor: false })).toBe(false);
    expect(wbAutoReceiveAllowed(order, new Date(placed.getTime() + HOUR), { ...calm, corridor: false })).toBe(true);
  });

  it("внутри окна сигналы не мешают — как и раньше", () => {
    expect(wbAutoReceiveAllowed(order, placed, { corridor: true, claimOpen: true, buyerAskedCancel: true })).toBe(true);
  });

  it("решение «придержать» пишется в аудит, карточка и алерт читают его", () => {
    expect(autoReceive).toContain("wbAutoReceiveAllowed(order, order.deliverySecret.receivedAt, signals)");
    expect(autoReceive).toContain("AUTO_RECEIVE_HELD");
    const thread = readFileSync(resolve(__dirname, "../../bots/shared/wb-dbs-thread.ts"), "utf8");
    expect(thread).toContain("autoReceiveHeld(order.events)");
  });

  it("код не закрыли сразу — покупатель слышит «код получили», один раз и не в 800code", () => {
    expect(worker).toContain("else await acknowledgeDeliveryCode(db, order.id, chatId, skip)");
    expect(worker).toContain("delivery-code-ack:${orderId}");
    expect(worker).toContain("if (!order?.denominationSnapshot");
    expect(deliveryCodeAckText()).toContain("код доставки получили");
    expect(deliveryCodeAckText()).not.toMatch(/\d+\s*(мин|час|дн)/);
  });
});

/* 01.11.2026: корзина из нескольких карточек — код доставки обычно общий, а
   присылают его в один чат. Код идёт соседям тем же путём закрытия. */
describe("код доставки — соседям по корзине", () => {
  const share = worker.slice(
    worker.indexOf("async function shareCodeWithSiblings"),
    worker.indexOf("async function giveUpSiblingCode"),
  );
  const capture = worker.slice(worker.indexOf("async function captureDeliveryCode"), worker.indexOf("async function backfillDeliveryCodes"));

  it("пробует код на соседях после своего закрытия, но не в режиме отмены и не по отклонённому коду", () => {
    const at = capture.indexOf("shareCodeWithSiblings(");
    expect(at).toBeGreaterThan(capture.indexOf("await tryAutoReceive("));
    expect(capture).toContain('if (skip !== "cancel_requested" && skip !== "wb_rejected")');
  });

  it("берёт только живых соседей той же корзины без своего кода", () => {
    expect(share).toContain("orderUid: self.orderUid");
    expect(share).toContain("id: { not: orderId }");
    expect(share).toContain("cancelledAt: null");
    expect(share).toContain("cancelRequestedAt: null");
    expect(share).toContain("if (wbDeliverySecretIsLive(sibling.deliverySecret)) continue;");
    // Брошенный код второй раз не пробуем.
    expect(share).toContain("if (await isSiblingSecret(db, sibling.id, hmac)) continue;");
  });

  it("закрывает соседа тем же путём: закрытие с повторами, потом ссылка", () => {
    expect(share).toContain("const { closed } = await tryAutoReceive(db, sibling.id, sibling.wbOrderId);");
    expect(share).toContain("if (closed) await tryAutoGate(db, sibling.id, sibling.wbOrderId);");
  });

  it("отказ WB по коду соседа не шлёт покупателю «код не подошёл» — просит свой код", () => {
    const branch = autoReceive.slice(autoReceive.indexOf("isSiblingSecret(db, orderId"), autoReceive.indexOf("// Расписание кончилось"));
    expect(branch).toContain("SIBLING_CODE_MAX_FAILS");
    expect(branch).toContain("giveUpSiblingCode(");
    expect(branch).toContain('return { closed: false, skip: "wb_rejected" };');
    const giveUp = worker.slice(worker.indexOf("async function giveUpSiblingCode"), worker.indexOf("/** Closing the delivery used to get exactly one attempt"));
    expect(giveUp).toContain('encryptedValue: "PURGED"');
    expect(giveUp).toContain("wbSiblingOwnCodeMessage(");
  });
});

describe("auto-ship 409 (13.12.2026)", () => {
  it("treats WB's 409 as a status conflict, not a fault", () => {
    expect(isWbStatusConflict("MARKETPLACE_409_409")).toBe(true);
    expect(isWbStatusConflict("MARKETPLACE_500_INTERNAL")).toBe(false);
    expect(isWbStatusConflict("INTERNAL_SYNC_ERROR")).toBe(false);
  });
});
