import { after, NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// Отчёт может содержать ссылку на подарок, код WB или фрагмент JS.
// В журнал отправляем только категории из фиксированных списков.
const sections = new Set(["", "admin", "twa", "guide", "wb", "pay", "gift", "checkout", "login", "dashboard", "payment"]);
const directives = new Set([
  "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem",
  "style-src-attr", "img-src", "connect-src", "frame-src", "font-src", "default-src",
  "worker-src", "media-src", "object-src", "base-uri", "form-action", "frame-ancestors",
]);

function asUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 8192) return null;
  try { return new URL(value); } catch { return null; }
}

function reportLine(report: Record<string, unknown>) {
  const raw = report["effective-directive"] ?? report.effectiveDirective ?? report["violated-directive"];
  const directive = typeof raw === "string" && directives.has(raw) ? raw : "other";
  const doc = asUrl(report["document-uri"] ?? report.documentURL);
  const section = doc?.pathname.split("/")[1];
  const page = section !== undefined && sections.has(section) ? "/" + section : "other";
  const blocked = report["blocked-uri"] ?? report.blockedURL ?? report.blockedURI;
  const target = asUrl(blocked);
  const source = blocked === "inline" || blocked === "eval" || blocked === "wasm-eval" ? blocked
    : !target ? "other"
    : target.origin === doc?.origin ? "self"
    : /(^|\.)(vk\.ru|vk\.com)$/.test(target.hostname) ? "vk"
    : /(^|\.)telegram\.org$/.test(target.hostname) ? "telegram" : "external";
  return `[csp-report] directive=${directive} blocked=${source} doc=${page}`;
}

/**
 * Приёмник нарушений CSP (ultra-review U10, этап 1).
 *
 * Текущая политика допускает `unsafe-inline` и `unsafe-eval` в `script-src` —
 * на платёжном сайте это главный отсутствующий барьер против XSS. Ужесточать
 * её вслепую нельзя: гейт открывают из Telegram WebView и VK WebView, а
 * поломка входа там видна только по жалобам клиентов.
 *
 * Поэтому рядом с боевой политикой едет строгая `Report-Only`: браузер ничего
 * не блокирует, но присылает сюда всё, что строгая политика запретила бы.
 * Enforce включаем только после чистого отчёта на целевых клиентах.
 */
export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const limited = rateLimit(`csp-report:${ip}`, 30, 1 / 2);
  if (!limited.ok) {
    return new NextResponse(null, {
      status: 429,
      headers: { "retry-after": String(limited.retryAfter) },
    });
  }

  const body = await req.json().catch(() => null);
  // Браузеры шлют либо `{"csp-report": {...}}` (report-uri), либо массив
  // отчётов `[{type:"csp-violation", body:{...}}]` (Reporting API).
  const reports: unknown[] = Array.isArray(body)
    ? body.slice(0, 10).map((r) => r?.body ?? r)
    : [body?.["csp-report"] ?? body];
  const lines = reports
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r))
    .map(reportLine);
  if (!lines.length) return new NextResponse(null, { status: 400 });

  after(() => {
    for (const line of lines) console.warn(line);
  });

  return new NextResponse(null, { status: 204 });
}
