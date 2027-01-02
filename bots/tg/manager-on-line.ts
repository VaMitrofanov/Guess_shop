/**
 * Ведёт ли клиента менеджер @RobloxBank_PA.
 *
 * • `managerWroteAt` — когда менеджер писал в чат последний раз (память процесса):
 *   по нему ИИ молчит и не отвечает поверх живого разговора.
 * • `managerActiveTg` — писал ли он за последние 3 часа (`operatorWroteRecently`:
 *   ответы ИИ и закрепы не в счёт). Читает переписку, ответ помним 2 минуты.
 *   Спрашивают шаг ключа в боте и приём ключа в чате поддержки.
 */

import { operatorWroteRecently } from "../shared/key-quiet";
import { orNullAfter } from "../shared/or-null-after";

const REMEMBER_MS = 120_000;
/** Дольше переписку не ждём: ответ клиенту важнее. */
const READ_TIMEOUT_MS = 6_000;

const checked = new Map<number, { at: number; active: boolean }>();
/** Чат → когда менеджер написал последний раз. */
const wroteAt = new Map<number, number>();

function remember(tgId: number, active: boolean): boolean {
  checked.set(tgId, { at: Date.now(), active });
  if (checked.size > 2000) checked.delete(checked.keys().next().value as number);
  return active;
}

/** Менеджер только что написал клиенту: чат поддержки видит это раньше, чем переписка перечитается. */
export function noteManagerWrote(tgId: number): void {
  remember(tgId, true);
  wroteAt.delete(tgId);
  wroteAt.set(tgId, Date.now());
  if (wroteAt.size > 5000) wroteAt.delete(wroteAt.keys().next().value as number);
}

export function managerWroteAt(tgId: number): number {
  return wroteAt.get(tgId) ?? 0;
}

export async function managerActiveTg(tgId: number): Promise<boolean> {
  const hit = checked.get(tgId);
  if (hit && Date.now() - hit.at < REMEMBER_MS) return hit.active;
  let active = false;
  try {
    // Динамически: воркер PA тянет GramJS, а без него бот обязан работать.
    const { paChatTranscript } = await import("./pa-desk-worker");
    active = operatorWroteRecently(await orNullAfter(READ_TIMEOUT_MS, paChatTranscript(String(tgId), 20)));
  } catch {
    active = false;
  }
  return remember(tgId, active);
}
