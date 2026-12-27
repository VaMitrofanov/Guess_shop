/** Сторож фоновых задач: один увед, когда встала, один — когда пошла. */
import { jobsView, watchJobs, stuckAfterMs } from "../jobs-watch";
import { formatAdminNotice, type AdminNotice } from "../notify-format";
import { telegramHtmlErrors } from "../testing/notice";

const MIN = 60_000;
const now = new Date("2026-12-27T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * MIN);

type Row = { name: string; title: string; everyMs: number; createdAt: Date; lastOkAt: Date | null; lastError: string | null; alertedAt: Date | null };
const row = (over: Partial<Row> = {}): Row => ({
  name: "wb-delivery", title: "Доставка WB", everyMs: MIN, createdAt: ago(10_000), lastOkAt: ago(1), lastError: null, alertedAt: null, ...over,
});

function setup(rows: Row[], delivered = 1) {
  const sent: string[] = [];
  const db = {
    backgroundJob: {
      findMany: async () => rows,
      updateMany: async ({ where, data }: { where: { name: { in: string[] } }; data: Partial<Row> }) => {
        for (const r of rows) if (where.name.in.includes(r.name)) Object.assign(r, data);
        return { count: where.name.in.length };
      },
    },
  };
  const send = async (notice: AdminNotice) => { sent.push(formatAdminNotice(notice)); return delivered; };
  return { sent, run: (at = now) => watchJobs(db as never, send as never, at) };
}

it("частой задаче даём полчаса, редкой — три прохода", () => {
  expect(stuckAfterMs(5_000)).toBe(30 * MIN);
  expect(stuckAfterMs(60 * MIN)).toBe(180 * MIN);
});

it("задача встала — один увед с причиной, повтор молчит; ожила — второй", async () => {
  const stuck = row({ lastOkAt: ago(40), lastError: "WB <500>" });
  const t = setup([stuck, row({ name: "codes-tick", title: "Коды" })]);
  expect(await t.run()).toBe("встали: wb-delivery");
  expect(await t.run()).toBeNull();
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]).toContain("🔴 <b>СИСТЕМА · стоит фоновая задача «Доставка WB»</b>");
  expect(t.sent[0]).toContain("последний удачный проход — 40 минут назад · <i>WB &lt;500&gt;</i>");
  expect(telegramHtmlErrors(t.sent[0])).toEqual([]);

  stuck.lastOkAt = now;
  expect(await t.run()).toBe("ожили: wb-delivery");
  expect(t.sent[1]).toContain("фоновые задачи снова идут");
  expect(await t.run()).toBeNull();
});

it("встали несколько — одно сообщение со списком", async () => {
  const t = setup([row({ lastOkAt: ago(40) }), row({ name: "codes-tick", title: "Коды", lastOkAt: null, createdAt: ago(45) })]);
  await t.run();
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]).toContain("стоят фоновые задачи: 2");
  expect(t.sent[0]).toContain("<b>Коды</b> · удачных проходов ещё не было");
});

it("увед никому не дошёл — попробуем снова", async () => {
  const t = setup([row({ lastOkAt: ago(40) })], 0);
  await t.run();
  await t.run();
  expect(t.sent).toHaveLength(2);
});

describe("экран «Система»", () => {
  it("вставшие, потом упавшие, потом самые долгие", () => {
    const view = jobsView([
      { ...row({ name: "fast" }), avgDurationMs: 100 },
      { ...row({ name: "slow" }), avgDurationMs: 14_000 },
      { ...row({ name: "new", lastOkAt: null, createdAt: ago(2) }), avgDurationMs: null },
      { ...row({ name: "failed", lastError: "WB не ответил" }), avgDurationMs: 100 },
      { ...row({ name: "stuck", lastOkAt: ago(90), lastError: "нет связи" }), avgDurationMs: 100 },
    ], now);
    expect(view.map((job) => [job.name, job.state])).toEqual([["stuck", "stuck"], ["failed", "failed"], ["slow", "ok"], ["fast", "ok"], ["new", "ok"]]);
    expect(view[0]).toMatchObject({ error: "нет связи", lastOkAt: ago(90).toISOString() });
  });
});
