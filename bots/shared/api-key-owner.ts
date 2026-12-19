/**
 * Владелец ключа — без похода в Roblox (13.11.2026).
 *
 * Строка Open Cloud ключа = 48 символов секрета + base64 от JWT, в теле JWT
 * лежит `ownerId`. Подпись не проверяем: ключ всё равно проверит Roblox, а нам
 * нужно только сверить владельца с ником заказа ДО создания пасса. Не разобрали —
 * `null`, и всё идёт по-старому (решает Roblox: чужой опыт → `not_authorized`).
 *
 * Отдельный модуль без зависимостей (11.12.2026): его читает и веб, которому
 * тяжёлый `roblox.ts` ботов (браузерный выкуп) не нужен.
 */
export function apiKeyOwnerId(apiKey: string): string | null {
  const key = apiKey.trim();
  for (let i = key.indexOf("ZXlK"); i >= 0; i = key.indexOf("ZXlK", i + 1)) {
    try {
      const jwt = Buffer.from(key.slice(i), "base64").toString("utf8");
      const payload = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
      const owner = String(payload?.ownerId ?? "");
      if (/^\d{1,20}$/.test(owner)) return owner;
    } catch { /* следующее вхождение */ }
  }
  return null;
}

/** Ник Roblox, пригодный для заказа. */
export function isOrderNick(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9_]{3,20}$/.test(name);
}
