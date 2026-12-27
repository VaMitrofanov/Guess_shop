/**
 * Раз в день после `hourMsk`. Какой день уже закрыт, помнит база
 * (`WbSyncCursor.cursor`): перезапуск процесса не повторит и не потеряет его.
 * Проход упал — день не закрыт, следующий попробует снова.
 */
const MSK_MS = 3 * 3_600_000;

type DayDb = {
  wbSyncCursor: {
    findUnique(args: { where: { stream: string }; select: { cursor: true } }): Promise<{ cursor: string | null } | null>;
    upsert(args: { where: { stream: string }; create: { stream: string; cursor: string }; update: { cursor: string } }): Promise<unknown>;
  };
};

export async function onceADay(
  db: DayDb,
  stream: string,
  hourMsk: number,
  run: (now: Date) => Promise<string | null>,
  now = new Date(),
): Promise<string | null> {
  const msk = new Date(now.getTime() + MSK_MS);
  if (msk.getUTCHours() < hourMsk) return null;
  const day = msk.toISOString().slice(0, 10);
  const row = await db.wbSyncCursor.findUnique({ where: { stream }, select: { cursor: true } });
  if (row?.cursor === day) return null;
  const note = await run(now);
  await db.wbSyncCursor.upsert({ where: { stream }, create: { stream, cursor: day }, update: { cursor: day } });
  return note;
}
