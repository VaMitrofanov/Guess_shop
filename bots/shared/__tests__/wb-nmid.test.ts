/** Номера карточек WB длиннее int4: у `1000code` это 2401144806 (в базе `double precision` с 27.12.2026). */

import { readFileSync } from "fs";
import { join } from "path";

import { storableNmId, storableNmIdOrNull } from "../wb-nmid";
import { cardKindOf, codeCardName } from "../wb-question-templates";
import { toReviewRow } from "../wb-reviews-feed";

describe("номер карточки в базу", () => {
  it("любой настоящий номер — как есть; пустой, дробный, отрицательный — 0 / null", () => {
    expect(storableNmId(1447864924)).toBe(1447864924);
    expect(storableNmId(2401144806)).toBe(2401144806);
    expect(storableNmIdOrNull(2401144806)).toBe(2401144806);
    for (const bad of [undefined, null, 0, -5, 1.5, Number.NaN, "2401144806", 2 ** 60]) {
      expect(storableNmId(bad)).toBe(0);
      expect(storableNmIdOrNull(bad)).toBeNull();
    }
  });

  it("столбцы номера в схеме — Float: Int режет длинный номер, BigInt ломает JSON админки", () => {
    const schema = readFileSync(join(__dirname, "../../../prisma/schema.prisma"), "utf8");
    const types = [...schema.matchAll(/^\s+nmI[dD]\s+(\w+)/gm)].map((match) => match[1]);
    expect(types).toEqual(["Float", "Float", "Float", "Float"]);
  });

  it("отзыв на такую карточку пишется с её номером", () => {
    const row = toReviewRow({ id: "f1", nmId: 2401144806, productValuation: 5, text: "Отлично", createdDate: "2026-12-12T00:00:00Z", userName: "Аня" });
    expect(row?.nmId).toBe(2401144806);
  });

  it("1000code — карточка кодов, как 800code: вопросы без тем про геймпасс", () => {
    expect(cardKindOf(1447864924)).toBe("code");
    expect(cardKindOf(2401144806)).toBe("code");
  });

  it("имя карточки кодов: по артикулу, без него — по номеру; у обычной карточки имени нет", () => {
    expect(codeCardName({ nmId: 0, vendorCode: "1000code" })).toBe("1000code");
    expect(codeCardName({ nmId: 1447864924, vendorCode: null })).toBe("800code");
    expect(codeCardName({ nmId: 2401144806, vendorCode: null })).toBe("1000code");
    expect(codeCardName({ nmId: 199, vendorCode: "robux-500" })).toBeNull();
    expect(codeCardName({})).toBeNull();
  });
});
