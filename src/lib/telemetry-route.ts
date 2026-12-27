/** Один формат для браузера, приёмника событий и старых записей отчёта. */
export function telemetryRoute(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0].replace(/\/+/g, "/");
  if (/^\/gift\//i.test(path)) return "/gift/[token]";
  if (/^\/pay\//i.test(path)) return "/pay/[token]";
  if (/^\/wb\//i.test(path)) return "/wb/[code]";
  if (/^\/admin\/orders\/[^/]/i.test(path)) return "/admin/orders/[id]";
  // Код карты набирают руками и ошибаются в начале адреса (`/wd/КОД`, 25.12.2026).
  const safe = path.replace(/\/[A-Z0-9]{7}(?=\/|$)/g, "/[code]");
  return safe.replace(/[^A-Za-z0-9_\-./[\]]/g, "").slice(0, 160) || "/";
}
