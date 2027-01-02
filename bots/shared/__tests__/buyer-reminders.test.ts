import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AWAITING_SCHEDULE, dueReminderFilters, nextBuyerReminder, quietHoursEnd } from "../buyer-reminders";

const HOUR = 3_600_000;
// 14.12.2026 10:00 МСК = 07:00 UTC — день, не тихие часы.
const created = new Date("2026-12-14T07:00:00Z");
const order = (over: Record<string, unknown> = {}) => ({
  status: "AWAITING_GAMEPASS", createdAt: created, remindersSent: 0, heldAt: null, reachable: true, ...over,
});

describe("напоминания покупателю — расписание в одном месте", () => {
  it("расписание то же, что у крона: 3 ч, 24 ч, 72 ч, 7 суток", () => {
    expect(AWAITING_SCHEDULE.map((s) => s.hoursThreshold)).toEqual([3, 24, 72, 168]);
  });

  it("первое — через 3 ч после кода, отсчёт от кода", () => {
    const r = nextBuyerReminder(order(), created.getTime() + HOUR)!;
    expect(r.dueAt.toISOString()).toBe("2026-12-14T10:00:00.000Z");
    expect(r.startAt.toISOString()).toBe(created.toISOString());
    expect(r).toMatchObject({ level: 1, total: 4, morning: false });
  });

  it("второе — через сутки, отсчёт от первого по расписанию", () => {
    const r = nextBuyerReminder(order({ remindersSent: 1 }), created.getTime() + 5 * HOUR)!;
    expect(r.dueAt.toISOString()).toBe("2026-12-15T07:00:00.000Z");
    expect(r.startAt.toISOString()).toBe("2026-12-14T10:00:00.000Z");
    expect(r.level).toBe(2);
  });

  it("пора ночью — уйдёт в 9:00 МСК", () => {
    // Код в 20:30 МСК → +3 ч = 23:30 МСК, тихие часы.
    const evening = new Date("2026-12-14T17:30:00Z");
    const r = nextBuyerReminder(order({ createdAt: evening }), evening.getTime() + HOUR)!;
    expect(r.morning).toBe(true);
    expect(r.dueAt.toISOString()).toBe("2026-12-15T06:00:00.000Z");
  });

  it("срок прошёл, крон ещё не забрал — «сейчас», а не в прошлом", () => {
    const now = created.getTime() + 4 * HOUR;
    expect(nextBuyerReminder(order(), now)!.dueAt.getTime()).toBe(now);
  });

  it("бот больше не напишет: пасс есть, заморожен, все отправлены, писать некуда, старше месяца", () => {
    const now = created.getTime() + HOUR;
    expect(nextBuyerReminder(order({ status: "PENDING" }), now)).toBeNull();
    expect(nextBuyerReminder(order({ heldAt: created }), now)).toBeNull();
    expect(nextBuyerReminder(order({ remindersSent: 4 }), now)).toBeNull();
    expect(nextBuyerReminder(order({ reachable: false }), now)).toBeNull();
    expect(nextBuyerReminder(order({ remindersSent: 3 }), created.getTime() + 31 * 24 * HOUR)).toBeNull();
  });

  it("конец тихих часов: ночью до полуночи и после", () => {
    expect(new Date(quietHoursEnd(Date.parse("2026-12-14T20:00:00Z"))).toISOString()).toBe("2026-12-15T06:00:00.000Z");
    expect(new Date(quietHoursEnd(Date.parse("2026-12-15T02:00:00Z"))).toISOString()).toBe("2026-12-15T06:00:00.000Z");
  });

  it("выборка крона — только те, кому пора: по уровню свой порог возраста", () => {
    const now = Date.parse("2026-12-14T07:00:00Z");
    const f = dueReminderFilters(now);
    expect(f.map((x) => x.remindersSent)).toEqual([0, 1, 2, 3]);
    expect(f[0].createdAt.lte.toISOString()).toBe("2026-12-14T04:00:00.000Z");
    expect(f[3].createdAt.lte.toISOString()).toBe("2026-12-07T07:00:00.000Z");
  });

  it("крон берёт расписание и выборку отсюда и не держит пачку старейшими", () => {
    const src = readFileSync(join(__dirname, "../../tg/crons.ts"), "utf8");
    expect(src).toContain("AND: [{ OR: dueReminderFilters(now) }]");
    expect(src).toContain('orderBy: { createdAt: "desc" }');
  });
});
