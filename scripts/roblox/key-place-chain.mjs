#!/usr/bin/env node
/**
 * Ops-скрипт (проба 11.12.2026): «покупатель прислал ключ → мы сами делаем игру и пасс».
 *
 * Цепочка, каждый шаг отдельным флагом — создание не идемпотентно:
 *   1. владелец ключа (id зашит в строке ключа) → ник;
 *   2. опыты аккаунта, скрытые тоже (inventory-items → CREATED_PLACE) + их privacyType;
 *   3. --create        создать опыт: POST universes/v1/universes/create (право universe:write);
 *   4. --price N       пасс на N R$ в продаже на целевом опыте (право game-passes write);
 *   5. --activate      открыть опыт: POST legacy-develop/v1/universes/{U}/activate
 *                      (право legacy-universe:manage) и перечитать privacyType.
 * В конце печатает готовую команду проверки RBXRUBY: она идёт из контейнера Web,
 * где лежит RBXRUBY_API_KEY (только чтение, ничего не резервирует).
 *
 *   RBX_API_KEY_FILE=/путь/к/файлу node scripts/roblox/key-place-chain.mjs [--universe U] [--create] [--price 10] [--activate]
 *
 * Ключ — из файла (RBX_API_KEY_FILE) или RBX_API_KEY; скрипт его не печатает.
 * Без --universe целевой опыт — только что созданный, иначе стартовый (самый старый).
 * Запускать там, где Roblox отвечает (с ноутбука владельца — да; с RF — нет).
 */
import { readFileSync } from "node:fs";

const has = (f) => process.argv.includes(`--${f}`);
const arg = (f) => { const i = process.argv.indexOf(`--${f}`); return i >= 0 ? process.argv[i + 1] : undefined; };

const KEY = (process.env.RBX_API_KEY_FILE ? readFileSync(process.env.RBX_API_KEY_FILE, "utf8") : process.env.RBX_API_KEY ?? "").trim();
if (!KEY) { console.error("нет ключа: RBX_API_KEY_FILE или RBX_API_KEY"); process.exit(2); }

const BASELINE_TEMPLATE = 95206881; // шаблон Baseplate — без шаблона Roblox отвечает 400

function ownerIdOf(key) {
  const i = key.indexOf("ZXlK"); // base64 от `eyJ` — начало JWT внутри строки ключа
  if (i < 0) return null;
  try {
    const jwt = Buffer.from(key.slice(i), "base64").toString();
    return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).ownerId ?? null;
  } catch { return null; }
}

async function call(method, url, { body, form, auth = true } = {}) {
  const headers = auth ? { "x-api-key": KEY } : {};
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(url, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
  return { status: res.status, json, text: text.slice(0, 300) };
}

const step = (name, r) => console.log(`${r.status >= 200 && r.status < 300 ? "✅" : "❌"} ${name}: ${r.status} ${r.text}`);

async function universeState(u) {
  const r = await call("GET", `https://develop.roblox.com/v1/universes/${u}`, { auth: false });
  return r.json ? { universeId: String(u), rootPlaceId: String(r.json.rootPlaceId), name: r.json.name, privacyType: r.json.privacyType, isActive: r.json.isActive, created: r.json.created } : { universeId: String(u), error: r.status };
}

const ownerId = ownerIdOf(KEY);
if (!ownerId) { console.error("не нашёл владельца в строке ключа"); process.exit(2); }
const user = await call("GET", `https://apis.roblox.com/cloud/v2/users/${ownerId}`);
step("ключ жив, владелец", user);
const nick = user.json?.name;

// Опыты аккаунта, скрытые тоже.
const inv = await call("GET", `https://apis.roblox.com/cloud/v2/users/${ownerId}/inventory-items?maxPageSize=100&filter=${encodeURIComponent("inventoryItemAssetTypes=CREATED_PLACE")}`);
step("инвентарь плейсов", { ...inv, text: `${inv.json?.inventoryItems?.length ?? "?"} плейсов` });
const universes = [];
for (const it of inv.json?.inventoryItems ?? []) {
  const u = await call("GET", `https://apis.roblox.com/universes/v1/places/${it.assetDetails.assetId}/universe`, { auth: false });
  if (u.json?.universeId) universes.push(await universeState(u.json.universeId));
}
universes.sort((a, b) => String(a.created).localeCompare(String(b.created)));
console.table(universes);

let target = arg("universe") ?? universes[0]?.universeId;

if (has("create")) {
  const r = await call("POST", "https://apis.roblox.com/universes/v1/universes/create", { body: { templatePlaceId: BASELINE_TEMPLATE } });
  step("создать опыт", r);
  if (r.json?.universeId) target = String(r.json.universeId);
}
if (!target) { console.error("нет целевого опыта: на аккаунте пусто — нужен --create"); process.exit(1); }
console.log("целевой опыт:", await universeState(target));

if (arg("price")) {
  const form = new FormData();
  form.append("request.Name", "RobloxBank");
  form.append("request.Price", String(Number(arg("price"))));
  form.append("request.IsForSale", "true");
  const r = await call("POST", `https://apis.roblox.com/game-passes/v1/universes/${target}/game-passes`, { form });
  step("создать пасс", r);
  const id = r.json?.gamePassId;
  if (id) step("product-info пасса (публично)", await call("GET", `https://apis.roblox.com/game-passes/v1/game-passes/${id}/product-info`, { auth: false }));
}

if (has("activate")) {
  step("открыть опыт (activate)", await call("POST", `https://apis.roblox.com/legacy-develop/v1/universes/${target}/activate`));
  await new Promise((r) => setTimeout(r, 3000));
  console.log("после activate:", await universeState(target));
}

const st = await universeState(target);
console.log(`\nПроверка RBXRUBY (только чтение), из корня репо:\n  ssh rf 'docker exec -i robloxbank-web node - ${nick} ${st.rootPlaceId}' < scripts/roblox/rbxruby-passes.js`);
