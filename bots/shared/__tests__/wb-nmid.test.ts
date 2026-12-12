/**
 * Карточка WB с длинным номером (12.12.2026): nmId `1000code` — 2401144806,
 * больше int4, и запись заказа падала P2020 на каждом проходе синка.
 */

import { readFileSync } from "fs";
import { join } from "path";

import { fitsPgInt, storableNmId, storableNmIdOrNull } from "../wb-nmid";
import { cardKindOf } from "../wb-question-templates";
import { toReviewRow } from "../wb-reviews-feed";

describe("номер карточки в базу", () => {
  it("int4 — как есть, длиннее — 0 / null", () => {
    expect(fitsPgInt(1447864924)).toBe(true);
    expect(fitsPgInt(2401144806)).toBe(false);
    expect(storableNmId(1447864924)).toBe(1447864924);
    expect(storableNmId(2401144806)).toBe(0);
    expect(storableNmIdOrNull(2401144806)).toBeNull();
    expect(storableNmIdOrNull(undefined)).toBeNull();
  });

  it("отзыв на такую карточку пишется с nmId = null, а не роняет ленту", () => {
    const row = toReviewRow({ id: "f1", nmId: 2401144806, productValuation: 5, text: "Отлично", createdDate: "2026-12-12T00:00:00Z", userName: "Аня" });
    expect(row).not.toBeNull();
    expect(row?.nmId).toBeNull();
  });

  it("1000code — карточка кодов, как 800code: вопросы без тем про геймпасс", () => {
    expect(cardKindOf(1447864924)).toBe("code");
    expect(cardKindOf(2401144806)).toBe("code");
  });

  it("синк пишет заказ с безопасным nmId, а неотвеченный чат подписывает артикулом", () => {
    const src = readFileSync(join(__dirname, "..", "wb-delivery-sync.ts"), "utf8");
    expect(src).toContain("const nmId = storableNmId(order.nmId);");
    expect(src).toContain("/code$/i.test(alert.vendorCode");
  });
});
