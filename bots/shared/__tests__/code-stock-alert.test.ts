/** 26.12.2026: уровень жил в памяти бота, и каждая выкатка заново кричала «300 R$ — критично». */
import { checkCodeStock, stockAlert, stockNotice } from "../code-stock-alert";
import { noticeText } from "../testing/notice";

const fell = (stock: [number, number][], before = {}) => stockAlert(new Map(stock), before);

describe("уровень остатка", () => {
  it("говорим при падении до 10 и ещё раз — до 3", () => {
    expect(fell([[300, 11]])).toEqual({ fell: [], levels: {} });
    expect(fell([[300, 10]])).toEqual({ fell: [{ denomination: 300, left: 10 }], levels: { 300: "low" } });
    expect(fell([[300, 9]], { 300: "low" }).fell).toEqual([]);
    expect(fell([[300, 3]], { 300: "low" })).toEqual({ fell: [{ denomination: 300, left: 3 }], levels: { 300: "critical" } });
    expect(fell([[300, 1]], { 300: "critical" }).fell).toEqual([]);
  });

  it("довезли пару штук — не новость; довезли как следует — счёт заново", () => {
    expect(fell([[300, 8]], { 300: "critical" })).toEqual({ fell: [], levels: { 300: "critical" } });
    expect(fell([[300, 200]], { 300: "critical" })).toEqual({ fell: [], levels: {} });
  });
});

it("текст: 🔴 только если почти ничего нет", () => {
  expect(noticeText([stockNotice([{ denomination: 500, left: 9 }])])).toBe("🟠 <b>СИСТЕМА · кончаются карточки WB</b>\n<b>500 R$</b> — осталось 9 шт.");
  expect(noticeText([stockNotice([{ denomination: 1000, left: 0 }, { denomination: 500, left: 9 }])])).toContain("🔴");
  expect(noticeText([stockNotice([{ denomination: 1000, left: 0 }])])).toContain("<b>1 000 R$</b> — закончились");
});

describe("проверка раз в полчаса", () => {
  let levels: unknown;
  const stock: Record<number, number> = {};
  const row = () => (levels === undefined ? null : { metadata: { levels } });
  const db = {
    wbCode: {
      findMany: async () => [{ denomination: 300 }, { denomination: 500 }],
      groupBy: async () => Object.entries(stock).map(([d, n]) => ({ denomination: Number(d), _count: { _all: n } })),
    },
    wbSyncCursor: { findUnique: async () => row() },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $executeRaw: async () => 0,
      wbSyncCursor: {
        findUnique: async () => row(),
        upsert: async ({ update }: { update: { metadata: { levels: unknown } } }) => { levels = update.metadata.levels; },
      },
    }),
  } as never;

  beforeEach(() => { levels = undefined; for (const k of Object.keys(stock)) delete stock[Number(k)]; });

  it("после перезапуска не повторяет сказанное", async () => {
    stock[300] = 2; stock[500] = 40;
    const send = jest.fn(async () => 1);
    await checkCodeStock(db, send);
    await checkCodeStock(db, send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("номинал, у которого не осталось ни одной карточки, тоже виден", async () => {
    stock[500] = 40;
    const send = jest.fn<Promise<number>, unknown[]>(async () => 1);
    await checkCodeStock(db, send as never);
    expect(noticeText(send.mock.calls[0] as never)).toContain("<b>300 R$</b> — закончились");
  });

  it("не дошло никому — повторит в следующий раз", async () => {
    stock[300] = 2; stock[500] = 40;
    const send = jest.fn(async () => 0);
    await checkCodeStock(db, send);
    await checkCodeStock(db, send);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
