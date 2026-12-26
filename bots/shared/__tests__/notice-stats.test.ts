import { countConversation, countNoticeSent, flushNoticeStats, noticeKind, pendingNoticeStats, resetNoticeStats, mskDay } from "../notice-stats";

function fakeDb(initial: unknown = null) {
  let metadata = initial;
  const tx = {
    $executeRaw: async () => 1,
    wbSyncCursor: {
      findUnique: async () => (metadata ? { metadata } : null),
      upsert: async (args: { create: { metadata: unknown } }) => { metadata = args.create.metadata; return {}; },
    },
  };
  return { get: () => metadata, $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) };
}

describe("счётчик уведов (16.11.2026)", () => {
  const adminIds = process.env.ADMIN_IDS;
  beforeEach(() => { resetNoticeStats(); process.env.ADMIN_IDS = "999"; });
  afterAll(() => { process.env.ADMIN_IDS = adminIds; });
  const t = new Date(Date.UTC(2026, 10, 15, 22, 0)); // 01:00 МСК 16.11

  it("день — по МСК", () => {
    expect(mskDay(t)).toBe("2026-11-16");
  });

  it("считает по теме, склейку отдельно, и складывает с тем, что уже в базе", async () => {
    countNoticeSent("-100", 5, "🟠 <b>ОТЗЫВ · новых отзывов: 3</b>\n…", t);
    countNoticeSent("-100", 5, "🟠 <b>ОТЗЫВ · новых отзывов: 12</b>\n…", t);
    countNoticeSent("999", undefined, "🟠 <b>ОТЗЫВ · новых отзывов: 3</b>", t);
    // Чат покупателя — не увед.
    countNoticeSent("555", undefined, "привет", t);
    countConversation("appended", t);
    countConversation("resurfaced", t);
    countConversation("opened", t);
    const db = fakeDb({ days: { "2026-11-16": { sent: { "-100#5": 3 }, merged: 1, resurfaced: 0 } } });
    await flushNoticeStats(db as never);
    expect((db.get() as { days: Record<string, unknown> }).days["2026-11-16"]).toEqual({
      sent: { "-100#5": 5, "999": 1 }, kinds: { "ОТЗЫВ · новых отзывов:": 2 }, merged: 2, resurfaced: 1,
    });
    expect(pendingNoticeStats().size).toBe(0);
  });

  it("упала база — счётчики не теряются", async () => {
    countNoticeSent("-100", 5, "", t);
    const broken = { $transaction: async () => { throw new Error("neon"); } };
    await expect(flushNoticeStats(broken as never)).rejects.toThrow("neon");
    expect(pendingNoticeStats().get("2026-11-16")?.sent["-100#5"]).toBe(1);
  });

  it("вид уведа — заголовок без чисел, а не имя покупателя", () => {
    expect(noticeKind("🟠 <b>WB · покупатель пишет ×3</b>\nтекст <b>жирный</b>")).toBe("WB · покупатель пишет");
    expect(noticeKind("➕ <b>Анна</b> дописал: ещё вопрос")).toBe("покупатель дописал");
    expect(noticeKind("просто строка")).toBeNull();
  });
});
