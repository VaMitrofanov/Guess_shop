import { firstJobs, fmtMs, jobNote, serviceNote } from "@/lib/system-view";
import type { JobView } from "../../bots/shared/jobs-watch";

const job = (over: Partial<JobView>): JobView => ({ name: "a", title: "А", state: "ok", avgMs: 100, lastOkAt: new Date(Date.now() - 12 * 60_000).toISOString(), error: null, ...over });

describe("подписи экрана «Система»", () => {
  it("длительность — в понятных единицах", () => {
    expect([null, 40, 2_100, 14_400, 148_000].map(fmtMs)).toEqual(["—", "40 мс", "2,1 с", "14 с", "2 мин"]);
  });

  it("говорит, стоит задача, упала или идёт", () => {
    expect(jobNote(job({}))).toBe("12 мин назад");
    expect(jobNote(job({ lastOkAt: null }))).toBe("ещё не шла");
    expect(jobNote(job({ state: "failed", error: "WB не ответил" }))).toBe("сбой · прошла 12 мин назад · WB не ответил");
    expect(jobNote(job({ state: "stuck" }))).toBe("стоит 12 мин");
    expect(jobNote(job({ state: "stuck", lastOkAt: null, error: "нет доступа" }))).toBe("ни разу не прошла · нет доступа");
  });

  it("все больные задачи видны сразу, здоровых — пять", () => {
    const list = [job({ state: "stuck" }), job({ state: "failed" }), ...Array.from({ length: 9 }, () => job({}))];
    expect(firstJobs(list)).toHaveLength(7);
  });

  it("у сервиса называет только то, что было", () => {
    expect(serviceNote({ service: "ВКонтакте", calls: 44, failed: 0, slow: 0, avgMs: 1, maxMs: 1 })).toBe("запросов 44");
    expect(serviceNote({ service: "Roblox", calls: 300, failed: 26, slow: 11, avgMs: 1, maxMs: 1 })).toBe("запросов 300 · сбоев 26 · дольше 3 с: 11");
  });
});
