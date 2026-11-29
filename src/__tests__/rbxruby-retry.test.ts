jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/prisma", () => ({ prisma: {} }));
import { RETRY_AFTER_MS, RETRY_MAX, rbxrubyBlockingFlag, retryDecision } from "@/lib/rbxruby-buyout";

const T0 = new Date("2026-11-29T10:00:00Z").getTime();
const sub = (extId: string, min: number, partPosition?: number) => ({ type: "RBXRUBY_SUBMIT", payload: { extId, ...(partPosition != null ? { partPosition } : {}) }, createdAt: new Date(T0 + min * 60_000) });
const res = (extId: string, status: string, min: number) => ({ type: "RBXRUBY_RESULT", payload: { extId, status }, createdAt: new Date(T0 + min * 60_000) });

describe("RBXRUBY: повтор после неудачи (29.11.2026)", () => {
  it("ни разу не отправлялся — первая попытка", () => {
    expect(retryDecision([], null, T0)).toEqual({ ok: true, attempt: 1 });
  });
  it("у площадки без итога — не трогаем (без дублей)", () => {
    expect(retryDecision([sub("rb-A", 0)], null, T0 + 3600_000).ok).toBe(false);
  });
  it("выкуплен — не повторяем никогда", () => {
    const d = retryDecision([sub("rb-A", 0), res("rb-A", "Completed", 1)], null, T0 + 86_400_000);
    expect(d).toEqual({ ok: false, why: "уже выкуплен RBXRUBY" });
  });
  it("ошибка — повтор через 30 мин новым extId", () => {
    const ev = [sub("rb-A", 0), res("rb-A", "Error", 1)];
    expect(retryDecision(ev, null, T0 + 60_000 + RETRY_AFTER_MS - 1).ok).toBe(false);
    expect(retryDecision(ev, null, T0 + 60_000 + RETRY_AFTER_MS)).toEqual({ ok: true, attempt: 2 });
  });
  it(`после ${RETRY_MAX} неудач — руками`, () => {
    const ev = [sub("rb-A", 0), res("rb-A", "Error", 1), sub("rb-A-2", 40), res("rb-A-2", "Cancelled", 41), sub("rb-A-3", 80), res("rb-A-3", "Error", 81)];
    const d = retryDecision(ev, null, T0 + 86_400_000);
    expect(d.ok).toBe(false);
  });
  it("части разбитого заказа считаются отдельно", () => {
    const ev = [sub("rb-A-p1", 0, 0), res("rb-A-p1", "Completed", 1), sub("rb-A-p2", 2, 1), res("rb-A-p2", "Error", 3)];
    expect(retryDecision(ev, 1, T0 + 3 * 60_000 + RETRY_AFTER_MS)).toEqual({ ok: true, attempt: 2 });
    expect(retryDecision(ev, null, T0, { anyOpen: true }).ok).toBe(true);
    expect(retryDecision([...ev, sub("rb-A-p2-2", 40, 1)], null, T0, { anyOpen: true }).ok).toBe(false);
  });
});

describe("RBXRUBY: пометки (29.11.2026)", () => {
  const f = (kind: string, ackAt: string | null = null) => ({ flags: [{ kind, at: "2026-11-29T10:00:00Z", ackAt }] });
  it("«висит» — наша задержка, автовыкуп берёт", () => {
    expect(rbxrubyBlockingFlag(f("STALE"))).toBeNull();
    expect(rbxrubyBlockingFlag(f("REVIEW_DELETED"))).toBeNull();
    expect(rbxrubyBlockingFlag({ flags: null })).toBeNull();
  });
  it("возврат, отмена, частичный возврат, наблюдение — решает человек", () => {
    for (const k of ["CLAIM", "CANCEL_ASK", "PARTIAL_REFUND", "WATCH"]) expect(rbxrubyBlockingFlag(f(k))).toMatch(/решает человек/);
  });
  it("погашенная пометка («✓ Договорились») не мешает", () => {
    expect(rbxrubyBlockingFlag(f("CLAIM", "2026-11-29T11:00:00Z"))).toBeNull();
  });
});
