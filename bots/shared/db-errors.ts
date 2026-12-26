/* ─────────────────────────────────────────────────────────────────────────────
   Ошибки базы: что повторять, а что нет (27.12.2026).

   Две разные беды, которые раньше ловились по месту и по-разному:
   • база недоступна — дело не в записи, повторить можно всё и целиком;
   • две транзакции столкнулись — в базе ничего не осталось, повтор безопасен.
   Всё остальное (не то значение, нет строки) повтором не лечится.
   ───────────────────────────────────────────────────────────────────────── */

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? "");

/** Prisma: не дошли, обрыв, таймаут, нет свободных соединений. Остальное — сеть и сам Postgres. */
const UNAVAILABLE = new Set([
  "P1001", "P1002", "P1008", "P1011", "P1017", "P2024", "P2037",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN",
  "57P01", "57P02", "57P03",
]);

export function isDbUnavailable(error: unknown): boolean {
  if (UNAVAILABLE.has(codeOf(error))) return true;
  // Пул соединений бросает обычную ошибку без кода.
  return /timeout exceeded when trying to connect|connection terminated|server closed the connection/i
    .test(error instanceof Error ? error.message : "");
}

/** Строку поменяли между чтением и записью: решается так же — перечитать и повторить. */
export class StaleRowError extends Error {}

/** Транзакцию откатила параллельная запись (`P2034`, коды Postgres — в сыром SQL). */
export function isWriteConflict(error: unknown): boolean {
  return error instanceof StaleRowError || ["P2034", "40001", "40P01"].includes(codeOf(error));
}

/** Повторить транзакцию, которую откатила параллельная запись. Пауза растёт, чтобы не столкнуться снова. */
export async function retryOnConflict<T>(run: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isWriteConflict(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 40 + Math.random() * 60));
    }
  }
}
