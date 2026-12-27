import { onceADay } from "../once-a-day";

function fakeDb() {
  const rows = new Map<string, string>();
  return {
    rows,
    wbSyncCursor: {
      findUnique: async ({ where }: { where: { stream: string } }) => (rows.has(where.stream) ? { cursor: rows.get(where.stream)! } : null),
      upsert: async ({ where, update }: { where: { stream: string }; update: { cursor: string } }) => { rows.set(where.stream, update.cursor); },
    },
  };
}
const at = (iso: string) => new Date(iso);

it("раз в день и не раньше часа по Москве", async () => {
  const db = fakeDb();
  const run = jest.fn(async () => "готово");
  expect(await onceADay(db, "digest", 9, run, at("2026-12-27T05:59:00Z"))).toBeNull();
  expect(await onceADay(db, "digest", 9, run, at("2026-12-27T06:00:00Z"))).toBe("готово");
  // Перезапуск процесса: день помнит база.
  expect(await onceADay(db, "digest", 9, run, at("2026-12-27T20:00:00Z"))).toBeNull();
  expect(await onceADay(db, "digest", 9, run, at("2026-12-28T06:05:00Z"))).toBe("готово");
  expect(run).toHaveBeenCalledTimes(2);
});

it("сорвалось — день не закрыт, следующий проход повторит", async () => {
  const db = fakeDb();
  const run = jest.fn<Promise<string | null>, []>().mockRejectedValueOnce(new Error("Telegram не ответил")).mockResolvedValue(null);
  await expect(onceADay(db, "digest", 9, run, at("2026-12-27T06:00:00Z"))).rejects.toThrow("Telegram");
  await onceADay(db, "digest", 9, run, at("2026-12-27T06:05:00Z"));
  expect(run).toHaveBeenCalledTimes(2);
  expect(db.rows.get("digest")).toBe("2026-12-27");
});
