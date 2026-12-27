/** Вызов VK API от имени сообщества — один на ботов и сайт. */
import { http } from "./http";

export interface VkReply<T> {
  response?: T;
  error?: { error_code?: number; error_msg?: string };
}

/** Сообщение из `messages.getHistory`. */
export interface VkDialogMessage {
  out?: number;
  date?: number;
  text?: string;
  /** Есть только у того, что написал человек из интерфейса сообщества; у бота поля нет. */
  admin_author_id?: number;
  attachments?: unknown[];
}

/** Писал ли в диалог живой менеджер после `sinceMs`. */
export const managerWroteAfter = (items: VkDialogMessage[] | undefined, sinceMs: number): boolean =>
  (items ?? []).some((m) => m.out === 1 && Number(m.admin_author_id) > 0 && (m.date ?? 0) * 1000 > sinceMs);

/**
 * Нет сети или вышло время — бросает, как `fetch`; ответ не разобрать — пустой
 * объект. `retry` — для чтения и для вызовов, которые ВК сам не выполнит дважды.
 */
export async function vkCall<T = unknown>(
  method: string,
  params: Record<string, string | number | undefined>,
  opts: { timeoutMs?: number; retry?: boolean } = {},
): Promise<VkReply<T>> {
  const body = new URLSearchParams({ access_token: process.env.VK_TOKEN ?? "", v: "5.131" });
  for (const [name, value] of Object.entries(params)) if (value !== undefined) body.set(name, String(value));
  const response = await http(`https://api.vk.com/method/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    retry: false,
    ...opts,
  });
  return ((await response.json().catch(() => null)) ?? {}) as VkReply<T>;
}
