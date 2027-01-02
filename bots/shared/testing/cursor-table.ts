/** `WbSyncCursor` в памяти — для тестов. JSON проходит туда и обратно, как в базе: `undefined` пропадает. */
type Where = { stream: string | { startsWith: string } };

export function cursorTable(rows: Record<string, unknown> = {}) {
  const table = new Map<string, unknown>(Object.entries(rows));
  const json = (value: unknown) => JSON.parse(JSON.stringify(value ?? null)) as unknown;
  const wbSyncCursor = {
    findUnique: async ({ where }: { where: { stream: string } }) => (table.has(where.stream) ? { metadata: json(table.get(where.stream)) } : null),
    findMany: async ({ where }: { where: { stream: { startsWith: string } } }) =>
      [...table].filter(([stream]) => stream.startsWith(where.stream.startsWith)).map(([stream, metadata]) => ({ stream, metadata: json(metadata) })),
    upsert: async ({ where, create, update }: { where: { stream: string }; create: { metadata: unknown }; update: { metadata: unknown } }) => {
      table.set(where.stream, json(table.has(where.stream) ? update.metadata : create.metadata));
    },
    deleteMany: async ({ where }: { where: Where }) => {
      for (const stream of [...table.keys()]) {
        if (typeof where.stream === "string" ? stream === where.stream : stream.startsWith(where.stream.startsWith)) table.delete(stream);
      }
    },
  };
  const $executeRaw = async () => 1;
  return { table, db: { wbSyncCursor, $executeRaw, $transaction: async <T>(fn: (tx: never) => Promise<T>) => fn({ wbSyncCursor, $executeRaw } as never) } };
}
