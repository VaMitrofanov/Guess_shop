/**
 * Загрузить картинку в диалог ВК и получить строку `attachment` (`photo<owner>_<id>`).
 * Только fetch — годится и боту, и Web (приглашение в Telegram, 18.11.2026).
 *
 * Сервер загрузки ВК отказывает через раз: пустое `photo` в ответе или HTML
 * «405 Not Allowed». Замер 13.12.2026, альбом ключа: в каждом прогоне 1–2 кадра
 * из 10, каждый раз другие. Поэтому до трёх попыток, каждая со свежим сервером
 * загрузки.
 * null — ВК не принял и после повторов: вызывающий шлёт сообщение без картинки.
 */

import { http } from "./http";

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number; retry?: boolean }) => Promise<{ status: number; text(): Promise<string> }>;

export interface VkPhotoOptions {
  /** Всего попыток (по умолчанию 3). */
  attempts?: number;
  /** Пауза перед повтором, мс × номер повтора (по умолчанию 400). */
  pauseMs?: number;
  /**
   * Предел одного запроса, мс (по умолчанию 8000). Обычно запрос идёт 1–2 с, но
   * сервер загрузки иногда виснет на минуту (замер 13.12.2026: прогон 69 с вместо
   * 5) — такой запрос обрываем и повторяем.
   */
  timeoutMs?: number;
  /** Для тестов. */
  fetchImpl?: FetchLike;
}

const VK_API = "https://api.vk.com/method";
const VK_V = "5.131";

type Attempt = { ok: true; attachment: string } | { ok: false; reason: string };

async function readJson(res: { status: number; text(): Promise<string> }): Promise<{ status: number; body: unknown }> {
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}

async function uploadOnce(
  fetchImpl: FetchLike,
  vkUserId: string | number,
  photo: Uint8Array,
  token: string,
  file: { type: string; name: string },
  timeoutMs: number,
): Promise<Attempt> {
  // Повторяет `vkUploadMessagePhoto`: каждой попытке нужен свежий сервер загрузки.
  const limits = { timeoutMs, retry: false };
  try {
    const srv = await readJson(await fetchImpl(`${VK_API}/photos.getMessagesUploadServer?peer_id=${vkUserId}&access_token=${token}&v=${VK_V}`, limits));
    const srvBody = srv.body as { response?: { upload_url?: string }; error?: { error_msg?: string } } | null;
    const uploadUrl = srvBody?.response?.upload_url;
    if (!uploadUrl) return { ok: false, reason: `сервер загрузки: ${srvBody?.error?.error_msg ?? `нет адреса (${srv.status})`}` };

    const fd = new FormData();
    fd.append("photo", new Blob([new Uint8Array(photo)], { type: file.type }), file.name);
    const up = await readJson(await fetchImpl(uploadUrl, { method: "POST", body: fd, ...limits }));
    const upBody = up.body as { server?: number; photo?: string; hash?: string } | null;
    if (!upBody) return { ok: false, reason: `загрузка: не JSON (${up.status})` };
    if (!upBody.photo) return { ok: false, reason: `загрузка: пустое photo (${up.status})` };

    const saved = await readJson(await fetchImpl(`${VK_API}/photos.saveMessagesPhoto`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ server: String(upBody.server), photo: upBody.photo, hash: String(upBody.hash), access_token: token, v: VK_V }).toString(),
      ...limits,
    }));
    const savedBody = saved.body as { response?: Array<{ owner_id: number; id: number }>; error?: { error_msg?: string } } | null;
    const ph = savedBody?.response?.[0];
    if (!ph) return { ok: false, reason: `сохранение: ${savedBody?.error?.error_msg ?? `пустой ответ (${saved.status})`}` };
    return { ok: true, attachment: `photo${ph.owner_id}_${ph.id}` };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function vkUploadMessagePhoto(
  vkUserId: string | number,
  photo: Uint8Array,
  token = process.env.VK_TOKEN ?? "",
  file: { type: string; name: string } = { type: "image/png", name: "card.png" },
  opts: VkPhotoOptions = {},
): Promise<string | null> {
  const attempts = Math.max(1, opts.attempts ?? 3);
  const pauseMs = opts.pauseMs ?? 400;
  const fetchImpl = opts.fetchImpl ?? (http as unknown as FetchLike);
  let reason = "";
  for (let i = 0; i < attempts; i++) {
    if (i > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs * i));
    const res = await uploadOnce(fetchImpl, vkUserId, photo, token, file, opts.timeoutMs ?? 8000);
    if (res.ok) return res.attachment;
    reason = res.reason;
  }
  console.warn(`[vk-photo] не загрузилась за ${attempts} попыт.: ${reason}`);
  return null;
}

/**
 * Несколько картинок в один диалог — по `parallel` разом, порядок сохраняется
 * (альбом из 10 кадров: ~5 с вместо ~13). На месте непринятой — null.
 */
export async function vkUploadMessagePhotos(
  vkUserId: string | number,
  photos: Uint8Array[],
  file: { type: string; name: string },
  opts: VkPhotoOptions & { parallel?: number; token?: string } = {},
): Promise<Array<string | null>> {
  const out: Array<string | null> = new Array(photos.length).fill(null);
  let next = 0;
  const workers = Math.max(1, Math.min(opts.parallel ?? 3, photos.length));
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < photos.length) {
      const i = next++;
      out[i] = await vkUploadMessagePhoto(vkUserId, photos[i], opts.token ?? process.env.VK_TOKEN ?? "", file, opts);
    }
  }));
  return out;
}
