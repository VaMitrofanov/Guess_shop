/**
 * Tinkoff Merchant API Integration.
 * Docs: https://www.tinkoff.ru/kassa/develop/api/payments/
 */
import crypto from "crypto";
import { http } from "../../bots/shared/http";

/**
 * База API. Переопределяется ТОЛЬКО для локальных тестов с подставным банком
 * (`TINKOFF_API_BASE`); в проде переменная не задаётся.
 */
const TINKOFF_API_BASE = (process.env.TINKOFF_API_BASE || "https://securepay.tinkoff.ru").replace(/\/+$/, "");
const TINKOFF_INIT_ENDPOINT = `${TINKOFF_API_BASE}/v2/Init`;

// ── Guard: fail fast if secrets are missing ──────────────────────────────────
function getRequiredEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`[Tinkoff] Missing required env variable: ${key}`);
  return value;
}

// ── Signature helpers ────────────────────────────────────────────────────────

/**
 * Tinkoff token generation:
 * 1. Flatten all request/response fields into key-value pairs (exclude Token, Receipt, DATA, RECEIPT)
 * 2. Add Password (SecretKey) as "Password"
 * 3. Sort by key name alphabetically
 * 4. Concatenate values
 * 5. SHA-256 hash of the concatenated string
 */
export function buildTinkoffToken(params: Record<string, unknown>, secretKey: string): string {
  const EXCLUDED_KEYS = new Set(["Token", "Receipt", "DATA", "Items", "Shops"]);

  const pairs: { key: string; value: string }[] = [];

  for (const [key, value] of Object.entries(params)) {
    if (EXCLUDED_KEYS.has(key)) continue;
    if (value === null || value === undefined) continue;
    pairs.push({ key, value: String(value) });
  }

  // Inject Password (secret key) as a field
  pairs.push({ key: "Password", value: secretKey });

  // Sort alphabetically by key
  pairs.sort((a, b) => a.key.localeCompare(b.key));

  const concatenated = pairs.map((p) => p.value).join("");
  return crypto.createHash("sha256").update(concatenated, "utf8").digest("hex");
}

type CanonicalPaymentInit = {
  /** Stable customer-facing order ID used by our status page. */
  publicOrderId: string;
  /** Unique provider-side OrderId; differs from publicOrderId on a retry. */
  providerOrderId?: string;
  amountKopecks: number;
  receiptEmail: string;
  description: string;
  statusToken: string;
  /** Свои адреса возврата (коды активации ведут на `/pay/<токен>`). */
  successUrl?: string;
  failUrl?: string;
};

type TinkoffInitDiagnosticResponse = {
  httpStatus?: number;
  contentType?: string | null;
  body?: unknown;
  networkError?: { name: string; message: string };
};

function diagnosticJsonLogsEnabled() {
  return process.env.TBANK_DIAGNOSTIC_JSON_LOGS === "true";
}

const DIAGNOSTIC_REDACTED_KEYS = new Set([
  "Email",
  "PaymentURL",
  "Password",
  "SecretKey",
  "Token",
]);

function sanitizeDiagnosticValue(value: unknown, key?: string): unknown {
  if (key && DIAGNOSTIC_REDACTED_KEYS.has(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => sanitizeDiagnosticValue(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([nestedKey, nestedValue]) => [nestedKey, sanitizeDiagnosticValue(nestedValue, nestedKey)]),
    );
  }
  if (typeof value === "string" && /(?:^|[?&])token=/i.test(value)) {
    try {
      const url = new URL(value);
      for (const parameter of [...url.searchParams.keys()]) {
        if (parameter.toLowerCase() === "token") url.searchParams.set(parameter, "[REDACTED]");
      }
      return url.toString();
    } catch {
      return value.replace(/([?&]token=)[^&#]*/gi, "$1[REDACTED]");
    }
  }
  return value;
}

/** Temporary support diagnostic with credentials, PII and bearer URLs removed. */
function logTinkoffInitExchange(
  requestBody: Record<string, unknown>,
  response: TinkoffInitDiagnosticResponse,
) {
  if (!diagnosticJsonLogsEnabled()) return;
  console.error(JSON.stringify({
    event: "tbank.init.exchange",
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    request: {
      method: "POST",
      url: TINKOFF_INIT_ENDPOINT,
      headers: { "Content-Type": "application/json" },
      body: sanitizeDiagnosticValue(requestBody),
    },
    response: sanitizeDiagnosticValue(response),
  }));
}

function parseTinkoffJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function jsonRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function buildCanonicalReceipt(email: string, amountKopecks: number) {
  if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
    throw new Error("[Tinkoff] Receipt amount must be positive integer kopecks");
  }
  return {
    Email: email.trim().toLowerCase(),
    Taxation: getRequiredEnv("TINKOFF_TAXATION"),
    Items: [{
      Name: "Цифровая услуга по заказу",
      Price: amountKopecks,
      Quantity: 1,
      Amount: amountKopecks,
      Tax: getRequiredEnv("TINKOFF_ITEM_TAX"),
      PaymentMethod: getRequiredEnv("TINKOFF_PAYMENT_METHOD"),
      PaymentObject: getRequiredEnv("TINKOFF_PAYMENT_OBJECT"),
    }],
  };
}

/**
 * Fiscalized Init for the canonical SITE flow. Unlike the legacy adapter this
 * accepts integer kopecks, includes NotificationURL and fails closed unless
 * the merchant's accountant/KKT operator supplied every receipt classifier.
 */
export async function initCanonicalTinkoffPayment(input: CanonicalPaymentInit) {
  const terminalKey = getRequiredEnv("TINKOFF_TERMINAL_KEY");
  const secretKey = getRequiredEnv("TINKOFF_SECRET_KEY");
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru";
  const statusQuery = `orderId=${encodeURIComponent(input.publicOrderId)}&token=${encodeURIComponent(input.statusToken)}`;

  const params: Record<string, unknown> = {
    TerminalKey: terminalKey,
    Amount: input.amountKopecks,
    OrderId: input.providerOrderId ?? input.publicOrderId,
    Description: input.description.slice(0, 140),
    NotificationURL: `${appUrl}/api/webhooks/tinkoff`,
    SuccessURL: input.successUrl ?? `${appUrl}/payment/status?${statusQuery}&result=success`,
    FailURL: input.failUrl ?? `${appUrl}/payment/status?${statusQuery}&result=fail`,
    DATA: { Email: input.receiptEmail },
    Receipt: buildCanonicalReceipt(input.receiptEmail, input.amountKopecks),
  };

  const body = { ...params, Token: buildTinkoffToken(params, secretKey) };
  let res: Response;
  let responseBody: unknown;
  try {
    res = await http(TINKOFF_INIT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 10_000,
    });
    responseBody = parseTinkoffJson(await res.text());
  } catch (error) {
    logTinkoffInitExchange(body, {
      networkError: {
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error),
      },
    });
    throw error;
  }

  logTinkoffInitExchange(body, {
    httpStatus: res.status,
    contentType: res.headers.get("content-type"),
    body: responseBody,
  });
  if (!res.ok) throw new Error(`[Tinkoff] Init failed with HTTP ${res.status}`);

  const data = jsonRecord(responseBody);
  if (!data.Success || !data.PaymentId || !data.PaymentURL) {
    throw new Error(`[Tinkoff] Init error: ${data.Message ?? data.ErrorCode ?? "Unknown"}`);
  }
  return {
    paymentId: String(data.PaymentId),
    paymentUrl: String(data.PaymentURL),
  };
}

/**
 * U7 (ultra-review): раньше сюда передавали **остаток** платежа, а признак
 * «полный возврат» считался как `amount < remaining`. Возврат остатка после
 * частичного давал `600 === 600` → `partial = false` → `Receipt` не
 * передавался, и банк формировал закрывающий чек на **всю** исходную сумму
 * (1000 ₽ при фактически возвращённых 600 ₽, итого фискально 1400 при
 * реальных 1000).
 *
 * Теперь передаётся полная сумма платежа и сумма уже возвращённого. «Без
 * чека» — только когда возврат первый и сразу полный: именно в этом случае
 * закрывающий чек корректно формирует банк.
 */
export function refundNeedsReceipt(input: {
  amountKopecks: number;
  totalAmountKopecks: number;
  alreadyRefundedKopecks: number;
}): boolean {
  const firstAndFull =
    input.alreadyRefundedKopecks === 0 && input.amountKopecks === input.totalAmountKopecks;
  return !firstAndFull;
}

export async function cancelCanonicalTinkoffPayment(input: {
  paymentId: string;
  amountKopecks: number;
  /** Полная сумма исходного платежа (НЕ остаток). */
  totalAmountKopecks: number;
  /** Сколько по этому платежу уже возвращено ранее. */
  alreadyRefundedKopecks: number;
  receiptEmail: string;
}) {
  const terminalKey = getRequiredEnv("TINKOFF_TERMINAL_KEY");
  const secretKey = getRequiredEnv("TINKOFF_SECRET_KEY");
  if (
    !Number.isSafeInteger(input.amountKopecks) ||
    input.amountKopecks <= 0 ||
    input.amountKopecks + input.alreadyRefundedKopecks > input.totalAmountKopecks
  ) {
    throw new Error("[Tinkoff] Invalid refund amount");
  }
  const needsReceipt = refundNeedsReceipt(input);
  const params: Record<string, unknown> = {
    TerminalKey: terminalKey,
    PaymentId: input.paymentId,
    Amount: input.amountKopecks,
    // T-Bank сам формирует закрывающий чек только для первого и сразу полного
    // возврата. Во всех остальных случаях чек нужен ровно на возвращаемую часть.
    ...(needsReceipt ? { Receipt: buildCanonicalReceipt(input.receiptEmail, input.amountKopecks) } : {}),
  };
  const response = await http(`${TINKOFF_API_BASE}/v2/Cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, Token: buildTinkoffToken(params, secretKey) }),
    timeoutMs: 10_000,
  });
  if (!response.ok) throw new Error(`[Tinkoff] Cancel failed with HTTP ${response.status}`);
  const data = await response.json();
  if (!data.Success) throw new Error(`[Tinkoff] Cancel error: ${data.Message ?? data.ErrorCode ?? "Unknown"}`);
  return { status: String(data.Status ?? "UNKNOWN"), raw: data as Record<string, unknown> };
}

// ── Webhook signature verification ───────────────────────────────────────────

/**
 * Verifies the Token field in Tinkoff webhook payloads.
 * Returns true only if the computed SHA-256 token matches the received token.
 */
export function verifyTinkoffSignature(data: Record<string, unknown>): boolean {
  const secretKey = process.env.TINKOFF_SECRET_KEY;
  if (!secretKey) {
    console.error("[Tinkoff] TINKOFF_SECRET_KEY is not set — cannot verify webhook");
    return false;
  }

  const receivedToken = data.Token as string | undefined;
  if (!receivedToken) {
    console.warn("[Tinkoff] Webhook missing Token field");
    return false;
  }

  const computedToken = buildTinkoffToken(data, secretKey);

  // Timing-safe comparison to prevent timing attacks
  try {
    const a = Buffer.from(computedToken,  "hex");
    const b = Buffer.from(receivedToken,  "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
