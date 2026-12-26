const digest = jest.fn<Promise<void>, [unknown, string]>(async () => undefined);
const notice = jest.fn<Promise<number>, unknown[]>(async () => 1);
jest.mock("../../bots/shared/admin-digest", () => ({ queueAdminDigest: (db: unknown, line: string) => digest(db, line) }));
jest.mock("../../bots/shared/admin-notice", () => ({ sendAdminNotice: (...args: unknown[]) => notice(...args) }));
jest.mock("../lib/prisma", () => ({ prisma: {} }));

import { noticeText, telegramHtmlErrors } from "../../bots/shared/testing/notice";
import { notifyRetailBuyoutAdmins } from "../lib/buyout-admin-notify";

const FULL = {
  source: "twa-order" as const, wbCode: "WB<123>", gamepassId: "1910603501", amount: 500,
  chargedPrice: 715, donorName: "Acc<One>", sellerName: "Seller&One", balance: 3285,
};

/** Выкупал сам админ — делать нечего: строка в суточную сводку (15.11.2026). */
describe("«выкуп подтверждён»", () => {
  const mode = process.env.ADMIN_DIGEST;
  beforeEach(() => { digest.mockClear(); notice.mockClear(); delete process.env.ADMIN_DIGEST; });
  afterAll(() => { process.env.ADMIN_DIGEST = mode; });

  it("по умолчанию — строка в сводку: код, номинал, списано, откуда", async () => {
    await notifyRetailBuyoutAdmins(FULL);
    expect(notice).not.toHaveBeenCalled();
    expect(digest.mock.calls[0][1]).toBe("✅ выкуп · <code>WB&lt;123&gt;</code> · 500 R$ · −715 R$ · TWA");
  });

  it("без заказа (поиск по аккаунту) в строке — номер пасса", async () => {
    await notifyRetailBuyoutAdmins({ source: "twa-account", gamepassId: "12345", chargedPrice: 715 });
    expect(digest.mock.calls[0][1]).toBe("✅ выкуп · пасс <code>12345</code> · −715 R$ · поиск");
  });

  it("ADMIN_DIGEST=off — отдельный увед ответом на карточку заказа", async () => {
    process.env.ADMIN_DIGEST = "off";
    await notifyRetailBuyoutAdmins(FULL);
    expect(digest).not.toHaveBeenCalled();
    const args = notice.mock.calls[0] as never as Parameters<typeof noticeText>[0];
    const text = noticeText(args);
    expect(text).toContain("🟢 <b>ВЫКУП · выкуп подтверждён</b>");
    expect(text).toContain("715 R$</b> · аккаунт Acc&lt;One&gt; · осталось 3 285 R$ · TWA");
    expect(text).toContain("Seller&amp;One");
    expect(telegramHtmlErrors(text)).toEqual([]);
    expect(args[1]).toEqual({ code: "WB<123>" });
  });
});
