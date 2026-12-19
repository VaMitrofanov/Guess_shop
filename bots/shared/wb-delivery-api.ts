import { z } from "zod";
import {
  WbBulkMutationResponseSchema,
  decodeWbEntities,
  WbChatEventsResponseSchema,
  WbChatsResponseSchema,
  WbDbsClientResponseSchema,
  WbDbsOrdersResponseSchema,
  WbDeliveryDatesResponseSchema,
  WbStatusesResponseSchema,
  WbClaimsResponseSchema,
  type WbBulkMutationResponse,
} from "./wb-delivery-contract";
import { WB_CHAT_MESSAGE_MAX, wbChatSafeText } from "./wb-gate-link";

const MARKETPLACE_BASE = "https://marketplace-api.wildberries.ru";
const CHAT_BASE = "https://buyer-chat-api.wildberries.ru";
const RETURNS_BASE = "https://returns-api.wildberries.ru";

type WbScope = "marketplace" | "chat" | "statistics";

function cleanToken(value: string | undefined): string {
  return (value ?? "").trim().replace(/^['"`]|['"`]$/g, "").trim();
}

function tokenFor(scope: WbScope): string {
  const scoped = scope === "marketplace"
    ? process.env.WB_MARKETPLACE_TOKEN
    : scope === "statistics"
      ? process.env.WB_STATISTICS_TOKEN
      : process.env.WB_CHAT_TOKEN;
  const token = cleanToken(scoped) || cleanToken(process.env.WB_API_TOKEN);
  if (!token) throw new WbDeliveryApiError(scope, 503, "TOKEN_MISSING", false);
  return token;
}

function safeProviderCode(body: unknown): string {
  if (!body || typeof body !== "object") return "UNKNOWN";
  const value = (body as Record<string, unknown>).code ?? (body as Record<string, unknown>).message;
  return typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[^a-z0-9_.-]/gi, "_").slice(0, 80)
    : "UNKNOWN";
}

export class WbDeliveryApiError extends Error {
  constructor(
    readonly scope: WbScope,
    readonly status: number,
    readonly providerCode: string,
    readonly outcomeUnknown: boolean,
  ) {
    super(`WB_${scope.toUpperCase()}_${status}_${providerCode}`);
  }
}

async function requestJson<T>(
  scope: WbScope,
  url: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      ...init,
      headers: {
        Authorization: tokenFor(scope),
        Accept: "application/json",
        ...init.headers,
      },
    });
  } catch {
    throw new WbDeliveryApiError(scope, 0, "NETWORK_OR_TIMEOUT", init.method !== undefined && init.method !== "GET");
  }
  const body = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new WbDeliveryApiError(scope, response.status, safeProviderCode(body), response.status >= 500);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new WbDeliveryApiError(scope, 502, "SCHEMA_MISMATCH", false);
  return parsed.data;
}

function jsonBody(body: unknown): Pick<RequestInit, "method" | "headers" | "body"> {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function wbDeliveryApiReadiness() {
  return {
    marketplace: Boolean(cleanToken(process.env.WB_MARKETPLACE_TOKEN) || cleanToken(process.env.WB_API_TOKEN)),
    chat: Boolean(cleanToken(process.env.WB_CHAT_TOKEN) || cleanToken(process.env.WB_API_TOKEN)),
    scopedMarketplace: Boolean(cleanToken(process.env.WB_MARKETPLACE_TOKEN)),
    scopedChat: Boolean(cleanToken(process.env.WB_CHAT_TOKEN)),
  };
}

/** Строка продаж статистики WB: продажа (`S…`), возврат (`R…`), сторно (`A…`/`B…`), доплата (`D…`). */
const WbSaleRowSchema = z.object({
  date: z.string().optional(),
  lastChangeDate: z.string().optional(),
  srid: z.string().optional(),
  saleID: z.string().optional(),
  nmId: z.number().optional(),
  priceWithDisc: z.number().optional(),
  forPay: z.number().optional(),
  regionName: z.string().optional(),
  /** «Склад продавца» — наш DBS; «Склад WB» — физические карты с полки WB. */
  warehouseType: z.string().optional(),
}).passthrough();
export type WbSaleRow = z.infer<typeof WbSaleRowSchema>;

/**
 * Продажи и возвраты кабинета с `dateFrom` (по `lastChangeDate`). Это деньги,
 * а не статусы: DBS-статус старого заказа WB перестаёт обновлять через неделю,
 * а возврат в статистике появляется всегда. Лимит WB — запрос в минуту.
 */
export async function fetchWbSales(dateFrom: Date): Promise<WbSaleRow[]> {
  const from = dateFrom.toISOString().slice(0, 19);
  return requestJson(
    "statistics",
    `https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=${encodeURIComponent(from)}`,
    z.array(WbSaleRowSchema),
    { signal: AbortSignal.timeout(90_000) },
  );
}

/** Строка отчёта заказов WB: нужны только `srid` и момент заказа. */
const WbOrderReportRowSchema = z.object({ srid: z.string().optional(), date: z.string().optional() }).passthrough();

/**
 * Момент каждого заказа по отчёту WB `/supplier/orders` (01.12.2026): srid →
 * мс UTC. Отчёт отдаёт московское время без зоны, до секунды — ровно то же
 * время, что WB пишет в отзыв (`lastOrderCreatedAt`). Это второй документ WB
 * для привязки отзыва к заказу (`applyExactOrderTimes`).
 */
export async function fetchWbOrderTimes(dateFrom: Date): Promise<Map<string, number>> {
  const from = dateFrom.toISOString().slice(0, 19);
  const rows = await requestJson(
    "statistics",
    `https://statistics-api.wildberries.ru/api/v1/supplier/orders?dateFrom=${encodeURIComponent(from)}`,
    z.array(WbOrderReportRowSchema),
    { signal: AbortSignal.timeout(90_000) },
  );
  const out = new Map<string, number>();
  for (const row of rows) {
    if (!row.srid || !row.date) continue;
    const t = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(row.date) ? row.date : `${row.date}+03:00`);
    if (Number.isFinite(t)) out.set(row.srid, t);
  }
  return out;
}

/** Отзыв WB в сыром виде — берём только то, что нужно гейту выкупа. */
const FeedbackSchema = z.object({
  id: z.string().optional(),
  productValuation: z.number().optional(),
  userName: z.string().optional(),
  nmId: z.number().optional(),
  productDetails: z.object({ nmId: z.number().optional() }).partial().optional(),
  createdDate: z.string().optional(),
  text: z.string().optional(),
  pros: z.string().optional(),
  cons: z.string().optional(),
  // Правка отзыва у WB — НОВЫЙ отзыв, связанный со старым: parent → child.
  parentFeedbackId: z.string().nullable().optional(),
  childFeedbackId: z.string().nullable().optional(),
  // Момент заказа автора — по нему гейт находит заказ отзыва (19.11.2026).
  lastOrderCreatedAt: z.string().nullable().optional(),
}).passthrough();
const FeedbacksListSchema = z.object({
  data: z.object({ feedbacks: z.array(FeedbackSchema).optional().default([]) }).partial().optional(),
}).passthrough();

/**
 * Все отзывы кабинета — для гейта выкупа (и плохие, и хорошие).
 *
 * Хорошие нужны с 30.10.2026: покупатель, переписавший ★1 на ★5 (часто по
 * нашей просьбе), должен получить разморозку, а понять это можно только по
 * цепочке версий `parentFeedbackId → childFeedbackId`. Правленые отзывы WB
 * уводит в архив, поэтому берём три выборки и склеиваем по `id`.
 *
 * `complete=false` — хоть одна выборка не пришла. Морозить по неполным данным
 * можно (плохой отзыв от этого не перестаёт быть плохим), а размораживать —
 * нет: потерянной могла оказаться как раз новая версия с ★1.
 */
export async function fetchGateFeedbacks(): Promise<{
  feedbacks: Array<z.infer<typeof FeedbackSchema>>;
  complete: boolean;
}> {
  const base = "https://feedbacks-api.wildberries.ru/api/v1/feedbacks";
  const urls = [
    `${base}?isAnswered=true&take=5000&skip=0&order=dateDesc`,
    `${base}?isAnswered=false&take=5000&skip=0&order=dateDesc`,
    `${base}/archive?take=5000&skip=0&order=dateDesc`,
  ];
  const byId = new Map<string, z.infer<typeof FeedbackSchema>>();
  const noId: Array<z.infer<typeof FeedbackSchema>> = [];
  let complete = true;
  for (const url of urls) {
    const page = await requestJson("marketplace", url, FeedbacksListSchema).catch(() => null);
    if (!page) { complete = false; continue; }
    for (const f of page.data?.feedbacks ?? []) {
      if (f.id) byId.set(f.id, f);
      else noId.push(f);
    }
  }
  /* Новая версия правленого отзыва в списки попадает не сразу (12.11.2026):
     у WB она лежит со `state: "none"`, а в выдаче видна только старая ★1 со
     ссылкой `childFeedbackId`. Так ★1 → ★5 Виктора гейт и не увидел. Добираем
     такие версии поштучно — по номеру отзыва. */
  if (complete) {
    const missing = [...byId.values()]
      .map((f) => f.childFeedbackId)
      .filter((id): id is string => Boolean(id) && !byId.has(id as string))
      .slice(0, FEEDBACK_LOOKUP_CAP);
    for (const id of missing) {
      const res = await fetchFeedbackById(id);
      if (res?.status === "found" && res.feedback.id) byId.set(res.feedback.id, res.feedback);
    }
  }
  return { feedbacks: [...byId.values(), ...noId], complete };
}

/** Сколько отзывов за прогон гейта спрашиваем поштучно (лимит WB — 3 запроса в секунду). */
export const FEEDBACK_LOOKUP_CAP = 20;

/**
 * Один отзыв по номеру.
 *
 * `gone` — WB ответил 404 «Невозможно получить отзыв по id»: отзыва больше
 * нет (покупатель удалил или WB снял). Проверено 12.11.2026: существующий
 * отзыв, даже не попавший в списки, отдаётся с 200. `null` — ответ не
 * получен (сеть, лимит): ни о чём не говорит, решать по нему нельзя.
 */
export async function fetchFeedbackById(id: string): Promise<
  | { status: "found"; feedback: z.infer<typeof FeedbackSchema> }
  | { status: "gone" }
  | null
> {
  await new Promise((resolve) => setTimeout(resolve, 350));
  try {
    const res = await requestJson(
      "marketplace",
      `https://feedbacks-api.wildberries.ru/api/v1/feedback?id=${encodeURIComponent(id)}`,
      z.object({ data: FeedbackSchema.nullable().optional() }).passthrough(),
    );
    return res.data ? { status: "found", feedback: res.data } : null;
  } catch (error) {
    if (error instanceof WbDeliveryApiError && error.status === 404) return { status: "gone" };
    return null;
  }
}

export async function fetchNewDbsOrders() {
  return requestJson("marketplace", `${MARKETPLACE_BASE}/api/v3/dbs/orders/new`, WbDbsOrdersResponseSchema);
}

export async function fetchCompletedDbsOrders(input: { dateFrom: Date; dateTo: Date; next?: string }) {
  const params = new URLSearchParams({
    limit: "1000",
    next: input.next ?? "0",
    dateFrom: String(Math.floor(input.dateFrom.getTime() / 1000)),
    dateTo: String(Math.floor(input.dateTo.getTime() / 1000)),
  });
  return requestJson("marketplace", `${MARKETPLACE_BASE}/api/v3/dbs/orders?${params}`, WbDbsOrdersResponseSchema);
}

export async function fetchDbsDeliveryDates(orderIds: string[]) {
  if (orderIds.length === 0) return { orders: [] };
  return requestJson(
    "marketplace",
    `${MARKETPLACE_BASE}/api/v3/dbs/orders/delivery-date`,
    WbDeliveryDatesResponseSchema,
    jsonBody({ orders: orderIds.map(Number) }),
  );
}

/** Buyer identity for DBS orders. WB only serves this after `confirm`, and it
 * is best-effort by design: a missing name costs the operator a nicer label,
 * never the order. */
export async function fetchDbsClients(orderIds: string[]) {
  if (orderIds.length === 0) return { orders: [] };
  return requestJson(
    "marketplace",
    `${MARKETPLACE_BASE}/api/v3/dbs/orders/client`,
    WbDbsClientResponseSchema,
    jsonBody({ orders: orderIds.map(Number) }),
  );
}

export async function fetchDbsStatuses(orderIds: string[]) {
  if (orderIds.length === 0) return { orders: [] };
  return requestJson(
    "marketplace",
    `${MARKETPLACE_BASE}/api/marketplace/v3/dbs/orders/status/info`,
    WbStatusesResponseSchema,
    jsonBody({ ordersIds: orderIds.map(Number) }),
  );
}

/**
 * Заявки покупателей на возврат.
 *
 * Отдельный контур WB: в статусах DBS-заказа возврата не видно вообще, и заказ
 * с открытой заявкой выглядит как обычный `receive/sold`. Архив спрашиваем
 * тоже — решённая заявка уезжает туда сразу, а нам важен сам факт «человек
 * просил деньги назад», а не её текущая стадия.
 */
export async function fetchBuyerClaims(isArchive: boolean) {
  /* По 200 за страницу. Сейчас в архиве ~25 заявок за 14 дней, но с 01.12.2026
     пропажа заявки из списка закрывает её (`claimStep` → gone) — недочитанная
     страница превратила бы одобренный возврат в «заявки больше нет». */
  const claims: z.infer<typeof WbClaimsResponseSchema>["claims"] = [];
  for (let offset = 0; offset < 2000; offset += 200) {
    const page = await requestJson(
      "marketplace",
      `${RETURNS_BASE}/api/v1/claims?is_archive=${isArchive ? "true" : "false"}&limit=200&offset=${offset}`,
      WbClaimsResponseSchema,
    );
    claims.push(...page.claims);
    if (page.claims.length < 200) break;
  }
  return claims;
}

export async function fetchBuyerChats() {
  const response = await requestJson("chat", `${CHAT_BASE}/api/v1/seller/chats`, WbChatsResponseSchema);
  // Имя покупателя приходит экранированным так же, как текст (см. ниже).
  for (const chat of response.result ?? []) {
    if (chat.clientName) chat.clientName = decodeWbEntities(chat.clientName);
    if (chat.lastMessage?.text) chat.lastMessage.text = decodeWbEntities(chat.lastMessage.text);
  }
  return response;
}

/** Картинки дороже 4 МБ модели не отдаём (лимит Anthropic — 5 МБ на картинку, base64 раздувает на треть). */
const CHAT_IMAGE_MAX_BYTES = 3_500_000;
const CHAT_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * 🖼 Картинка из чата покупателя (27.11.2026). В событии WB у картинки пустой
 * `url` и только `downloadID` — сам файл отдаёт `GET /api/v1/seller/download/{id}`
 * с тем же токеном чата. Любой сбой — `null`: ИИ ответит по тексту.
 */
export async function downloadBuyerChatImage(downloadId: string): Promise<{ data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" } | null> {
  if (!/^[\w-]{8,80}$/.test(downloadId)) return null;
  try {
    const response = await fetch(`${CHAT_BASE}/api/v1/seller/download/${downloadId}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: tokenFor("chat") },
    });
    if (!response.ok) return null;
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!CHAT_IMAGE_TYPES.has(type)) return null;
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length === 0 || buf.length > CHAT_IMAGE_MAX_BYTES) return null;
    return { data: buf.toString("base64"), mediaType: type as "image/jpeg" | "image/png" | "image/webp" };
  } catch {
    return null;
  }
}

export async function fetchBuyerChatEvents(next?: string | null) {
  const suffix = next ? `?next=${encodeURIComponent(next)}` : "";
  const response = await requestJson("chat", `${CHAT_BASE}/api/v1/seller/events${suffix}`, WbChatEventsResponseSchema);
  // WB отдаёт текст экранированным (с 16.09.2026) — всё, что ниже по течению
  // (коды, пассы, уведомления, лента консоли), видит его уже нормальным.
  for (const event of response.result.events) {
    if (event.message?.text) event.message.text = decodeWbEntities(event.message.text);
    if (event.clientName) event.clientName = decodeWbEntities(event.clientName);
  }
  return response;
}

/** Ответ WB на отправку. HTTP 200 сам по себе ничего не обещает: отказ приходит
 * в `errors` того же ответа. */
const WbSendMessageResponseSchema = z.object({
  result: z.object({ addTime: z.number().optional() }).passthrough().nullable().optional(),
  errors: z.array(z.unknown()).nullable().optional(),
}).passthrough();

/**
 * 27.09.2026: гейт заказа `5890328310` получил HTTP 200, заказ записан как
 * «гейт отправлен», а в ленте чата WB сообщения не оказалось — покупатель
 * остался без кода. Тело ответа тогда не читалось вовсе (`z.unknown()`).
 * Теперь непустой `errors` — это отказ, а не успех. Доставку по-прежнему
 * подтверждает только эхо в ленте событий (`verifyGateDelivery`).
 */
export async function sendBuyerChatMessage(replySign: string, message: string): Promise<void> {
  const form = new FormData();
  form.set("replySign", replySign);
  // Единственная дверь в чат WB: здесь текст приводится к виду, который WB
  // доставит без `&#34;`/`&amp;` (см. `wbChatSafeText`).
  const text = wbChatSafeText(message);
  // WB режет длинное сообщение безликим 400 — называем причину сами.
  if (text.length > WB_CHAT_MESSAGE_MAX) throw new WbDeliveryApiError("chat", 400, "MESSAGE_TOO_LONG", false);
  form.set("message", text);
  const response = await requestJson("chat", `${CHAT_BASE}/api/v1/seller/message`, WbSendMessageResponseSchema, { method: "POST", body: form });
  if (response.errors?.length) {
    console.warn(`[wb-chat] WB отклонил сообщение: ${JSON.stringify(response.errors).slice(0, 200)}`);
    throw new WbDeliveryApiError("chat", 200, "SEND_REJECTED", false);
  }
  if (!response.result?.addTime) {
    console.warn(`[wb-chat] WB принял сообщение без addTime: ${JSON.stringify(response).slice(0, 200)}`);
  }
}

async function bulkStatusAction(action: "confirm" | "deliver", orderId: string): Promise<WbBulkMutationResponse> {
  return requestJson(
    "marketplace",
    `${MARKETPLACE_BASE}/api/marketplace/v3/dbs/orders/status/${action}`,
    WbBulkMutationResponseSchema,
    jsonBody({ ordersIds: [Number(orderId)] }),
  );
}

export function confirmDbsOrder(orderId: string) {
  return bulkStatusAction("confirm", orderId);
}

export function deliverDbsOrder(orderId: string) {
  return bulkStatusAction("deliver", orderId);
}

export async function receiveDbsOrder(orderId: string, code: string): Promise<WbBulkMutationResponse> {
  return requestJson(
    "marketplace",
    `${MARKETPLACE_BASE}/api/marketplace/v3/dbs/orders/status/receive`,
    WbBulkMutationResponseSchema,
    jsonBody({ orders: [{ orderId: Number(orderId), code }] }),
  );
}

export function assertBulkOrderSucceeded(response: WbBulkMutationResponse, orderId: string): void {
  const result = response.results.find((row) => row.orderId === orderId);
  if (!result || result.isError) {
    const providerCode = result?.errors[0]?.code ?? result?.errors[0]?.detail ?? "RESULT_MISSING";
    throw new WbDeliveryApiError("marketplace", 409, String(providerCode), false);
  }
}

/** Вопрос покупателя к карточке (feedbacks-api). */
const WbQuestionSchema = z.object({
  id: z.string(),
  text: z.string().optional().default(""),
  createdDate: z.string().optional(),
  userName: z.string().optional(),
  productDetails: z.object({
    nmId: z.number().optional(),
    productName: z.string().optional(),
  }).partial().optional(),
}).passthrough();
export type WbQuestion = z.infer<typeof WbQuestionSchema>;

/** Неотвеченные вопросы, свежие первыми. */
export async function fetchUnansweredQuestions(take = 100): Promise<WbQuestion[]> {
  const res = await requestJson(
    "marketplace",
    `https://feedbacks-api.wildberries.ru/api/v1/questions?isAnswered=false&take=${take}&skip=0&order=dateDesc`,
    z.object({ data: z.object({ questions: z.array(WbQuestionSchema).optional().default([]) }).partial().optional() }).passthrough(),
  );
  return res.data?.questions ?? [];
}

/**
 * Ответить на вопрос (`state: "wbRu"` — ответ виден на карточке) или отклонить
 * его (`state: "none"` — вопрос не публикуется, текст видит только спросивший).
 */
export async function replyToQuestion(id: string, text: string, mode: "answer" | "reject"): Promise<void> {
  await requestJson(
    "marketplace",
    "https://feedbacks-api.wildberries.ru/api/v1/questions",
    z.unknown(),
    { ...jsonBody({ id, answer: { text }, state: mode === "answer" ? "wbRu" : "none" }), method: "PATCH" },
  );
}
