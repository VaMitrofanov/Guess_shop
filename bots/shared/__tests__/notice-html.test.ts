/**
 * Каждый увед обязан пережить любое имя, причину и текст клиента. Telegram из-за
 * одного голого `<` отклоняет сообщение целиком: 15.11.2026 так потерялся
 * «оплачен — выдать код» (CODE-827TX8XJ), а 26.12.2026 этот тест нашёл то же в
 * «покупатель открыл возврат на WB». Новый сборщик уведа — новая строка здесь.
 */
const sent: NoticeArgs[] = [];
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async (...args: NoticeArgs) => { sent.push(args); return 1; }) }));
jest.mock("../db", () => ({ db: {} }));

import type { NoticeArgs } from "../admin-notice";
import { buildAdminOrderCardText, orderCardCopies, type AdminOrderCardInput } from "../admin-order-card";
import { buyoutDigestLine, buyoutNotice } from "../buyout-notice";
import { stockNotice } from "../code-stock-alert";
import { xlinkConflictNotice } from "../cross-platform-notify";
import { gamepassStuckNotice } from "../gamepass-stuck-notice";
import { amsAlertPlan, vdsinaFailNotice, vdsinaPayNotice } from "../hosting-billing";
import * as key from "../key-notices";
import { keyRefusalNotice } from "../key-refusal-notice";
import { placeHelpNotice } from "../no-place-notice";
import { COPY_TEXT_MAX } from "../notice-buttons";
import { escapeHtml } from "../notify";
import * as order from "../order-notices";
import { refusedNotice } from "../order-status-refused";
import { paymentWorkerNotice } from "../payment-worker-notices";
import { noticeText, telegramHtmlErrors } from "../testing/notice";
import * as dbs from "../wb-delivery-admin-notify";
import { claimSearchLines } from "../wb-sync/claims";
import { wbTokenNotice } from "../wb-token-watch";

/** Всё, что ломает разметку, одной строкой. */
const BAD = `Аня <3 & "Ко" </b> <script>`;
/** Готовый HTML от вызывающего: имя со ссылкой на диалог. */
const BUYER = `<a href="https://vk.com/gim1?sel=2&amp;v=1">${escapeHtml(BAD)}</a>`;
const at = new Date("2026-12-25T15:55:00Z");
const ref = { wbOrderId: BAD, code: BAD, denomination: 1000, buyerName: BAD };
const keyOrder = { wbCode: BAD, amount: 1000 };
const one = (notice: NoticeArgs[0]): NoticeArgs => [notice];

const BUILDERS: Record<string, NoticeArgs | NoticeArgs[]> = {
  "ключ: ответьте клиенту": key.quietKeyNotice({ via: "tg-bot", wbCode: BAD, nick: BAD, buyer: BAD, code: BAD, title: BAD, text: BAD }),
  "ключ без заказа": [true, false].map((saved) => key.keyNoOrderNotice({ via: "vk-bot", buyer: BAD, nick: BAD, key: BAD, saved })),
  "ключ создал не все": key.keyPartialNotice({ order: keyOrder, nick: BAD, from: BAD, created: 1, needed: 2 }),
  "ключ не сработал": key.keyFailedNotice({ order: keyOrder, nick: BAD, from: BAD, error: BAD }),
  "ключ из кабинета": key.keyCabinetNotice({ order: keyOrder, nick: BAD, buyer: BUYER, error: BAD }),
  "ключ устарел": key.keyStaleNotice({ order: keyOrder, nick: BAD, error: BAD }),
  "ключ ждал 30 дней": key.keyExpiredNotice({ nick: BAD, error: BAD }),
  "ключ не выходит": one(keyRefusalNotice({ via: "tg-bot", code: BAD, denomination: 1000, nick: BAD, streak: { result: BAD, first: at, last: at } })),
  "код активирован": order.codeActivatedNotice({ channel: "TG", code: BAD, amount: 1000, buyer: BUYER }),
  "код активирован, набор": order.codeActivatedNotice({ channel: "TG", code: BAD, amount: 2000, buyer: BUYER }),
  "заявка": [
    order.intentNotice({ channel: "VK", buyer: BUYER, nick: BAD, totalAmount: 1000, rublePrice: 870, passPrice: 999, needPrice: 1429, ownerSwitchedFrom: BAD }),
    order.intentNotice({ channel: "VK", buyer: BUYER, nick: BAD, totalAmount: 2000, rublePrice: 1740, passPrice: null, needPrice: 2858, parts: [{ amount: 1500, price: 2143 }, { amount: 500, price: 715 }] }),
  ],
  "заявка отменена": order.intentCancelledNotice({ channel: "TG", buyer: BUYER, nick: BAD, totalAmount: 1000 }),
  "заказ отменён": order.directCancelledNotice({ channel: "TG", buyer: BUYER, code: BAD, amount: 1000, refund: { bonusRobux: 100, discountKopecks: 5000 } }),
  "отзыв руками": order.reviewByHandNotice({ channel: "VK", buyer: BUYER, why: "заказ не найден", code: BAD, photoUrl: `https://x.ru/a?b=1&c="2"` }),
  "выкуп подтверждён": buyoutNotice({ gamepassId: BAD, charged: 715, from: "TWA", wbCode: BAD, amount: 500, account: BAD, seller: BAD, balance: 10 }),
  "код вторым аккаунтом": (["owner_has_same_platform", "claimant_has_own_orders"] as const).map((reason) =>
    one(xlinkConflictNotice({ code: BAD, denomination: 1000, ownerLabel: BUYER, claimantLabel: BUYER, platform: "TG", reason }))),
  "статус не сменился": one(refusedNotice({ wbCode: BAD, from: BAD, to: BAD, actor: BAD, reason: BAD })),
  "застрял на пассе": one(gamepassStuckNotice({ via: "vk-bot", wbCode: BAD, denomination: 1000, buyerHtml: BUYER, attempts: [{ reason: "pass_price", detail: BAD, passId: BAD, at: 1 }] })),
  "застрял на плейсе": one(placeHelpNotice({ via: "tg-bot", verdict: "no_universe", wbCode: BAD, denomination: 1000, buyer: BAD, nick: BAD })),
  "кончаются карточки": one(stockNotice([{ denomination: 300, left: 2 }, { denomination: 1000, left: 0 }])),
  "хостинг": [one(vdsinaPayNotice({ forecast: "2026-12-28", real: 100, bonus: 5 }, 2)), one(vdsinaFailNotice("auth")), one(amsAlertPlan({}, new Date("2027-01-25T09:00:00Z"))!.notice)],
  "токен WB": [30, 3, 0].map((level) => one(wbTokenNotice("WB_API_TOKEN", at, level))),
  "очередь оплат": [paymentWorkerNotice.missing(), paymentWorkerNotice.stale(12), paymentWorkerNotice.recovered(), paymentWorkerNotice.backlog(3), paymentWorkerNotice.backlogCleared()].map(one),
};

/** Доставка WB шлёт сама (`broadcast`) — ловим на общем отправителе. */
const DBS: Record<string, () => void> = {
  "ИИ передал": () => dbs.notifyDbsAiEscalation(ref, { text: BAD, summary: BAD, draft: BAD, category: "геймпасс", sendKey: "e1" }, [BAD]),
  "код не выдан": () => dbs.notifyDbsGateNotIssued(ref),
  "код не дошёл": () => dbs.notifyDbsGateUndelivered(ref, BAD),
  "возврат на WB": () => {
    for (const hold of ["held", "held_code", "held_in_progress", "already_delivered", "flagged", "failed"] as const) {
      void dbs.notifyWbBuyerClaim({ ...ref, reason: BAD, hold, who: [BAD], search: claimSearchLines({ id: BAD, nmId: 1, orderDt: "2026-12-25T10:00:00", dt: "2026-12-26T10:00:00", title: BAD, price: 500, wbOrderId: BAD, buyerName: BAD }) });
    }
  },
  "плохой отзыв": () => dbs.notifyBuyoutGateBadReview({ ...ref, internalStatus: "PENDING", stars: 1, text: BAD, reviewedAt: at, who: [BAD] }),
  "плохой отзыв удалён": () => { for (const released of [true, false]) dbs.notifyBuyoutGateReviewDeleted({ ...ref, internalStatus: "PENDING", stars: 1, text: BAD, reviewedAt: at, released }); },
  "отмена на WB": () => {
    dbs.notifyDbsOrderCancelled(ref, BAD, BAD, "needs_human");
    dbs.notifyDbsOrderCancelled(ref, BAD, "COMPLETED", "already_delivered", { amount: 1000, completedAt: at });
    dbs.notifyDbsOrderCancelled(ref, BAD, null, "no_internal_order", { revoked: false });
  },
  "заявка решена": () => dbs.notifyWbClaimResolved({ ...ref, refunded: true }),
  "код получен, не закрыт": () => {
    for (const skip of ["flag_off", "no_secret", "already_closed", "too_many_attempts", "order_too_old"] as const) dbs.notifyDbsCodeCaptured(ref, skip);
    dbs.notifyDbsCodeCaptured(ref, "order_too_old", { deliveryCode: BAD, ageHours: 121 });
  },
  "WB не принял код": () => { dbs.notifyDbsAutoReceiveFailed(ref, false, BAD, at); dbs.notifyDbsAutoReceiveFailed(ref, true); },
  "WB тянет с кодом": () => dbs.notifyDbsCodeRecheck(ref, false, null),
  "код не подошёл": () => { dbs.notifyDbsCodeRejected(ref, true); dbs.notifyDbsCodeRejected(ref, false); },
  "запрошена отмена": () => { for (const deliveryCode of [BAD, null]) dbs.notifyDbsCancelRequested(ref, { by: BAD, deliveryCode, buyoutDone: true, askedBuyer: false }); },
  "код для отмены": () => dbs.notifyDbsCancelCode(ref, BAD),
  "доставка стоит": () => dbs.notifyDbsDeliveryStuck(ref, BAD, at),
  "покупатель нашёлся": () => dbs.notifyDbsBuyerFoundLate(ref, BAD, 5),
  "незнакомый код": () => { dbs.notifyDbsUnknownDeliveryCode(BAD, BAD); dbs.notifyDbsUnknownDeliveryCode(BAD, BAD); },
  "пасс из чата WB": () => dbs.notifyDbsChatGamepassAttached(ref, { wbCode: BAD, gamepassId: BAD, nick: BAD, price: 1429, amount: 1000, created: true }),
  "пасс из чата не подошёл": () => dbs.notifyDbsChatGamepassRejected(ref, { gamepassId: BAD, reason: BAD, prices: [2143, 715] }),
  "покупатель не привязан": () => dbs.notifyDbsBuyerUnlinked(ref),
  "вопрос на WB": () => {
    for (const kind of ["complaint", "unknown", "code"] as const) {
      dbs.notifyWbQuestion({ kind, productName: BAD, buyerName: BAD, text: BAD, answered: false, code: BAD, candidates: [{ code: BAD, wbOrderId: BAD, amount: 1000, status: BAD }] });
    }
  },
};

function check(args: NoticeArgs): void {
  const text = noticeText(args);
  expect(telegramHtmlErrors(text)).toEqual([]);
  // Дырок в тексте тоже нет.
  expect(text).not.toMatch(/undefined|\[object|NaN|null/);
  expect(text.length).toBeLessThan(4096);
  for (const button of (args[1]?.rows ?? []).flat()) {
    expect(button.text.length).toBeGreaterThan(0);
    if (button.callback_data) expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
    if (button.copy_text) expect(button.copy_text.text.length).toBeLessThanOrEqual(COPY_TEXT_MAX);
  }
}

describe("уведы принимает Telegram при любом имени и тексте", () => {
  it.each(Object.entries(BUILDERS))("%s", (_name, built) => {
    const list = (Array.isArray(built[0]) ? built : [built]) as NoticeArgs[];
    for (const args of list) check(args);
  });

  it.each(Object.entries(DBS))("доставка WB: %s", (_name, run) => {
    sent.length = 0;
    run();
    expect(sent.length).toBeGreaterThan(0);
    for (const args of sent) check(args);
  });

  it("живая карточка DBS", () => {
    for (const marker of ["progress", "action", "urgent", "done", "cancelled"] as const) {
      const text = dbs.renderDbsCard({
        wbOrderId: BAD, buyerName: BAD, denomination: 1000, priceKopecks: null, activationCode: BAD, marker,
        title: marker === "done" ? "выкуплен" : "ждём код доставки", next: "покупатель пришлёт 5–6 цифр", timeline: [BAD, BAD],
        buyer: { display: BAD, url: "https://vk.com/id1", channel: BAD, isNew: true }, related: [BAD],
        steps: [{ label: "чат", state: "done" }, { label: "код", state: "current" }, { label: "пасс", state: "todo" }],
      });
      expect(telegramHtmlErrors(text)).toEqual([]);
    }
  });

  it("карточка «ждёт выкупа» со всеми плашками", () => {
    const card: AdminOrderCardInput = {
      amount: 2000, gamepassUrl: "https://www.roblox.com/game-pass/555", platform: "VK", wbCode: BAD, userDisplay: BUYER, createdAt: at,
      previousOrderCount: 7, creatorName: BAD, isAgeRestricted: true, viaManualLink: true, viaChat: true, bonusApplied: 100,
      replacedGamepassUrl: "https://www.roblox.com/game-pass/444", heldReason: BAD, fromSite: true, paidLine: "💳 картой: <b>870 ₽</b>",
      splitParts: [{ gamepassId: "555", amount: 1500, bought: true }, { gamepassId: "777", amount: 500 }],
    };
    const ctx = { wbOrderId: BAD, orderSource: "WB_DBS", now: new Date("2027-01-10T00:00:00Z") };
    for (const state of [null, { marker: "done", title: BAD, note: BAD, stage: "closed" }, { marker: "waiting", title: BAD, note: BAD, stage: "paused" }, { marker: "action", title: "выкупить снова", note: BAD, stage: "open" }] as const) {
      expect(telegramHtmlErrors(buildAdminOrderCardText(card, { ...ctx, state }))).toEqual([]);
    }
    for (const button of orderCardCopies(card)) expect(button.copy_text!.text).toMatch(/^\d+$/);
  });

  it("строка сводки о выкупе", () => {
    expect(telegramHtmlErrors(buyoutDigestLine({ gamepassId: BAD, charged: 715, from: "TWA" }))).toEqual([]);
  });
});

describe("сама проверка ловит то, на чём Telegram падает", () => {
  it.each([
    ["имя <3", 1], ["<b>x", 1], ["<b>x</i></b>", 1], ["<script>x</script>", 2], ["<code><b>x</b></code>", 1],
    ["<b><tg-time unix=\"1\">x</tg-time></b>", 1], ["<b>x</b> &lt;3 <a href=\"https://t.me\">y</a>", 0],
  ])("%s", (html, atLeast) => {
    expect(telegramHtmlErrors(html).length).toBeGreaterThanOrEqual(atLeast);
    if (atLeast === 0) expect(telegramHtmlErrors(html)).toEqual([]);
  });
});
