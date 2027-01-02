/**
 * Validation Bridge — HTTP server
 *
 * Runs on the Singapore instance. Accepts Roblox gamepass validation requests
 * from Russia-based bots that cannot reach Roblox APIs directly.
 *
 * Endpoints:
 *   GET  /check-pass?id=<ASSET_ID>
 *   GET  /gamepass-by-id?id=<ASSET_ID>
 *   GET  /roblox-user?username=<NICK> | ?userId=<ID>
 *   POST /search-gamepasses  { username }
 *   POST /tg-proxy
 *   Header: x-validator-key: <VALIDATOR_KEY>
 *
 * Response:
 *   200 { ok: true,  data: GamepassDetails | null }
 *   400 { ok: false, error: "invalid_id" | "bad_request" }
 *   401 { ok: false, error: "unauthorized" }
 *   404 { ok: false, error: "not_found" }
 *   500 { ok: false, error: "server_error" }
 *
 * Uses getGamepassDetailsDirect() — bypasses the VALIDATOR_SOURCE_URL branch
 * to prevent infinite recursion if this server also has that var set.
 */

import * as nodeHttp from "node:http";
import {
  createGamePassForUserDirect,
  verifyGamePassKeyDirect,
  getGamepassDetailsDirect,
  getGamepassForPurchase,
  getRobloxUserProfileDirect,
  searchGamepassesByNickDirect,
} from "./roblox";
import { telegramRequestInit } from "./telegram-photo";
import { hasDirectSupportAi, parseSupportAiRequest } from "./support-ai";
import { http } from "./http";

/** What the bridge hands back to the caller after a Telegram call.
 *
 * Read-only community methods return their data verbatim — that is the whole
 * point of the call. Sends return one field: `message_id`. It is a handle, not
 * payload — but without it a caller can never edit what it sent, and that is
 * exactly how one DBS order came to produce three identical admin cards: the
 * live card looked up an id it had no way of learning, found none, and sent a
 * fresh message every time. Message text, chat and sender stay off the wire. */
export function telegramProxySuccessPayload(method: string, result: unknown) {
  if (method === "getChat" || method === "getChatMemberCount") return { ok: true, result };
  // Подписка на канал (15.11.2026, скидка 1 % = регистрация + подписка): Web
  // спрашивает getChatMember через мост — отдаём ТОЛЬКО статус участника.
  if (method === "getChatMember") {
    const status = (result as { status?: unknown } | null)?.status;
    return { ok: true, result: { status: typeof status === "string" ? status : null } };
  }
  if (method === "sendMessage" || method === "sendPhoto") {
    const messageId = (result as { message_id?: unknown } | null)?.message_id;
    if (typeof messageId === "number") return { ok: true, result: { message_id: messageId } };
  }
  return { ok: true };
}

/** Telegram refuses an edit whose text is identical to what the message already
 * shows. For a card that is success — the card is correct — but it arrives as
 * HTTP 400, and a caller that reads it as failure falls back to sending, which
 * is the duplicate. Answered as success so it never becomes one.
 *
 * Deliberately narrow: "message to edit not found" stays a failure, because
 * there the message really is gone and the caller does need to send a new one. */
function isBenignTelegramRefusal(status: number, description: string): boolean {
  if (status !== 400) return false;
  return /message is not modified/i.test(description)
    || /message to delete not found/i.test(description);
}

// Allow overriding port via env for cases where 3000 is already in use
const BRIDGE_PORT = parseInt(process.env.VALIDATOR_PORT ?? "3000", 10);

export function startBridgeServer(): nodeHttp.Server {
  const expectedKey = process.env.VALIDATOR_KEY?.trim();

  const server = nodeHttp.createServer(async (req, res) => {
    const respond = (status: number, body: object): void => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type":  "application/json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
    };

    // Parse URL
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      respond(400, { ok: false, error: "bad_request" });
      return;
    }

    // ── Проба живости ───────────────────────────────────────────────────────
    //
    // Без неё Coolify показывал обоим ботам статус `running:unknown`: healthcheck
    // у приложения был выключен, потому что проверять было нечего — все роуты
    // моста закрыты ключом и на GET без него отвечают 401/404, а это для
    // healthcheck такой же «нездоров», как и мёртвый процесс.
    //
    // Отвечает ДО авторизации и намеренно ничего не рассказывает: только то, что
    // процесс жив и цикл событий отвечает. Что бот на самом деле разгребает
    // очередь Telegram или VK, эта проба не доказывает и не притворяется.
    if (req.method === "GET" && url.pathname === "/healthz") {
      respond(200, { ok: true, uptime: Math.round(process.uptime()) });
      return;
    }

    // ── Route dispatcher ────────────────────────────────────────────────────
    const isCheckPass        = req.method === "GET"  && url.pathname === "/check-pass";
    const isTgProxy          = req.method === "POST" && url.pathname === "/tg-proxy";
    const isSearchGamepasses = req.method === "POST" && url.pathname === "/search-gamepasses";
    const isCreateGamepass   = req.method === "POST" && url.pathname === "/create-gamepass";
    const isVerifyKey        = req.method === "POST" && url.pathname === "/verify-gamepass-key";
    const isGamepassById     = req.method === "GET"  && url.pathname === "/gamepass-by-id";
    const isRobloxUser       = req.method === "GET"  && url.pathname === "/roblox-user";
    const isSupportAi        = req.method === "POST" && url.pathname === "/support-ai";

    if (!isCheckPass && !isTgProxy && !isSearchGamepasses && !isCreateGamepass && !isVerifyKey && !isGamepassById && !isRobloxUser && !isSupportAi) {
      respond(404, { ok: false, error: "not_found" });
      return;
    }

    // ── Auth ────────────────────────────────────────────────────────────────
    if (expectedKey) {
      const provided = req.headers["x-validator-key"];
      if (provided !== expectedKey) {
        console.warn(
          `[Bridge] Unauthorized request from ${req.socket.remoteAddress} ` +
          `— key mismatch (provided: ${provided ? "set" : "missing"})`
        );
        respond(401, { ok: false, error: "unauthorized" });
        return;
      }
    }

    // ── POST /support-ai ────────────────────────────────────────────────────
    // Решение ИИ-поддержки для процесса без доступа к Anthropic (ВК-бот в РФ).
    // Ключ Anthropic остаётся здесь. Маршрут тратит деньги — без ключа моста
    // не работает никогда, даже если остальные маршруты открыты.
    if (isSupportAi) {
      if (!expectedKey) {
        respond(401, { ok: false, error: "unauthorized" });
        return;
      }
      // Мост без ключа Anthropic (ВК-бот в РФ) — модели здесь нет, и SDK в его
      // образе тоже нет: отказ ДО импорта.
      if (!hasDirectSupportAi()) {
        respond(503, { ok: false, error: "no_model_here" });
        return;
      }
      let parsed: ReturnType<typeof parseSupportAiRequest> = null;
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          let data = "";
          req.on("data", (chunk) => {
            data += chunk;
            if (data.length > 7_000_000) reject(new Error("too_large"));
          });
          req.on("end", () => resolve(data));
          req.on("error", reject);
        });
        parsed = parseSupportAiRequest(JSON.parse(raw));
      } catch {
        parsed = null;
      }
      if (!parsed) {
        respond(400, { ok: false, error: "bad_request" });
        return;
      }
      const { decideSupportDirect } = await import("../tg/support-ai-direct");
      const result = await decideSupportDirect(parsed);
      respond(200, { ok: true, result });
      return;
    }

    // ── POST /tg-proxy ──────────────────────────────────────────────────────
    // Accepts any Telegram Bot API call. Required field: chat_id. The bot token
    // stays on the SG bridge and is never accepted from callers.
    // Optional 'method' overrides the TG method (default: auto-detect).
    // All other fields are forwarded verbatim (text, photo, caption,
    // reply_markup, inline_keyboard, etc.).
    if (isTgProxy) {
      let body: Record<string, unknown>;
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          let data = "";
          req.on("data", (chunk) => { data += chunk; });
          req.on("end",  () => resolve(data));
          req.on("error", reject);
        });
        body = JSON.parse(raw);
      } catch {
        respond(400, { ok: false, error: "bad_request" });
        return;
      }

      const { method: tgMethod, chat_id, ...rest } = body;
      const token = process.env.TG_TOKEN;
      if (!token || !chat_id) {
        respond(400, { ok: false, error: "missing_fields" });
        return;
      }

      // Auto-detect method if not explicitly provided
      const resolvedMethod: string =
        typeof tgMethod === "string" ? tgMethod :
        rest.photo || rest.photo_base64 ? "sendPhoto" :
                                      "sendMessage";

      if (resolvedMethod === "sendMessage" && !rest.text) {
        respond(400, { ok: false, error: "missing_fields" });
        return;
      }

      console.log(`[Bridge] Routing ${resolvedMethod} to chat ${chat_id}`);

      try {
        const tgRes = await http(
          `https://api.telegram.org/bot${token}/${resolvedMethod}`,
          // parse_mode по умолчанию; вызывающий может переопределить. Фото
          // байтами (`photo_base64`) уходит multipart — см. telegram-photo.ts.
          // Предел короче, чем у вызывающего (15 с): ответить должен мост, а не обрыв.
          { ...telegramRequestInit({ ...rest, chat_id }), timeoutMs: 14_000 },
        );
        const tgBody = await tgRes.json() as { description?: string; result?: unknown };
        if (!tgRes.ok) {
          const desc = tgBody.description ?? "";
          /* «chat not found» на устаревшем ID админа — шум, и когда-то ради него
             отказ выдавался за успех целиком. Но по этому же адресу идут письма
             ПОКУПАТЕЛЯМ, и там «чат не найден» значит «человек не получил
             ничего»: так уведомление о выкупе по 49ANALQ исчезло, а система
             считала его отправленным (08.09.2026).

             Компромисс: `ok` остаётся true — вызывающие, которым отказ не
             важен, ведут себя как раньше, — но появляется `delivered: false`.
             Кому доставка важна, тот её теперь ВИДИТ. */
          if (tgRes.status === 400 && desc.includes("chat not found")) {
            respond(200, { ok: true, delivered: false, warning: "chat_not_found" });
            return;
          }
          if (isBenignTelegramRefusal(tgRes.status, desc)) {
            respond(200, { ok: true, delivered: true, warning: "no_change" });
            return;
          }
          console.error(
            `[Bridge/tg-proxy] TG error for chat_id=${chat_id} ` +
            `method=${resolvedMethod}: HTTP ${tgRes.status}`,
            tgBody
          );
          // Причина отказа нужна вызывающему целиком: «bot was blocked by the
          // user» и «chat not found» требуют разных действий с заказом.
          // Код — телеграмовский: «заблокировал бота» — отказ, а не поломка моста.
          respond(tgRes.status, { ok: false, delivered: false, error: "tg_error", detail: tgBody, description: desc });
          return;
        }
        console.log(`[Bridge/tg-proxy] → chat_id=${chat_id} method=${resolvedMethod} delivered`);
        // Read-only calls power server-side operational metrics on the RF Web
        // host, which cannot reach api.telegram.org directly. Do not widen the
        // response for send methods: message/chat payloads are unnecessary there.
        respond(200, { ...telegramProxySuccessPayload(resolvedMethod, tgBody.result), delivered: true });
      } catch (err: any) {
        console.error("[Bridge/tg-proxy] fetch failed:", err?.message ?? err);
        respond(502, { ok: false, delivered: false, error: "tg_unreachable" });
      }
      return;
    }

    // ── POST /search-gamepasses ─────────────────────────────────────────────
    if (isSearchGamepasses) {
      let body: Record<string, unknown>;
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          let data = "";
          req.on("data", (chunk) => { data += chunk; });
          req.on("end",  () => resolve(data));
          req.on("error", reject);
        });
        body = JSON.parse(raw);
      } catch {
        respond(400, { ok: false, error: "bad_request" });
        return;
      }

      const username = typeof body.username === "string" ? body.username.trim() : "";
      if (!username) {
        respond(400, { ok: false, error: "missing_username" });
        return;
      }

      console.log(`[Bridge] → Searching gamepasses for username="${username}"`);
      try {
        const { account, gamepasses, games } = await searchGamepassesByNickDirect(username);
        console.log(
          `[Bridge] ← "${username}": ` +
          (account
            ? `id=${account.id}, ${gamepasses.length} gamepass(es), games=${games?.visibility ?? "?"}/${games?.count ?? 0}`
            : "no such Roblox account")
        );
        // `gamepasses` stays the first field older callers read. `account` and
        // `userExists` are additive: a caller on the RF side needs them to tell
        // a mistyped nick from a real account whose place is hidden, and to draw
        // the account card without a second Roblox round trip it cannot make.
        // `games` — видны ли игры аккаунта (закрытые ищем через инвентарь):
        // пустой список при `hidden` значит «не видим», а не «нет».
        respond(200, { ok: true, gamepasses, userExists: account !== null, account, games: games ?? null });
      } catch (err: any) {
        console.error(`[Bridge] search-gamepasses error for "${username}":`, err?.message ?? err);
        respond(500, { ok: false, error: "server_error" });
      }
      return;
    }

    // ── POST /verify-gamepass-key ───────────────────────────────────────────
    // Проверка ключа БЕЗ создания пасса — для личного кабинета, где заказа ещё
    // нет и оставлять на аккаунте покупателя лишний геймпасс нельзя. Тело:
    //   { apiKey, username? | universeId? | placeId? }
    // Ключ проходит транзитом, НИКОГДА не логируется и не возвращается.
    if (isVerifyKey) {
      let body: Record<string, unknown>;
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          let data = "";
          req.on("data", (chunk) => { data += chunk; });
          req.on("end",  () => resolve(data));
          req.on("error", reject);
        });
        body = JSON.parse(raw);
      } catch {
        respond(400, { ok: false, error: "bad_request" });
        return;
      }
      const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
      if (!apiKey.trim()) {
        respond(400, { ok: false, error: "missing_fields" });
        return;
      }
      const target =
        body.universeId != null ? `universe=${body.universeId}` :
        body.placeId    != null ? `place=${body.placeId}` :
        body.username   != null ? `nick=${body.username}` : "no-target";
      console.log(`[Bridge] → verify-gamepass-key (${target})`);
      try {
        const result = await verifyGamePassKeyDirect({
          apiKey,
          universeId: (typeof body.universeId === "string" || typeof body.universeId === "number") ? body.universeId : undefined,
          placeId: (typeof body.placeId === "string" || typeof body.placeId === "number") ? body.placeId : undefined,
          username: typeof body.username === "string" ? body.username : undefined,
        });
        console.log(`[Bridge] ← verify-gamepass-key: ${result.ok ? "ok" : `FAIL ${result.error}`}`);
        respond(200, { ...result }); // result НЕ содержит apiKey
      } catch (err: any) {
        console.error("[Bridge] verify-gamepass-key error:", err?.message ?? err);
        respond(500, { ok: false, error: "server_error" });
      }
      return;
    }

    // ── POST /create-gamepass ───────────────────────────────────────────────
    // Движок автосоздания пасса (Part 1, ДОРМАНТ). Тело:
    //   { apiKey, priceInRobux, name?, universeId?, placeId?, username? }
    // apiKey — Open Cloud ключ клиента (scope game-pass:write на его experience);
    // проходит транзитом, НИКОГДА не логируется и не возвращается назад.
    // Логическая ошибка возвращается 200 с { ok:false, error, detail }, чтобы
    // вызывающая сторона (RF Web) прочитала её, а не получила голый null.
    if (isCreateGamepass) {
      let body: Record<string, unknown>;
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          let data = "";
          req.on("data", (chunk) => { data += chunk; });
          req.on("end",  () => resolve(data));
          req.on("error", reject);
        });
        body = JSON.parse(raw);
      } catch {
        respond(400, { ok: false, error: "bad_request" });
        return;
      }

      const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
      const priceInRobux = typeof body.priceInRobux === "number"
        ? body.priceInRobux
        : Number(body.priceInRobux);
      if (!apiKey.trim() || !Number.isFinite(priceInRobux)) {
        respond(400, { ok: false, error: "missing_fields" });
        return;
      }

      // Лог без ключа: только номинал и то, чем адресован опыт.
      const target =
        body.universeId != null ? `universe=${body.universeId}` :
        body.placeId    != null ? `place=${body.placeId}` :
        body.username    != null ? `nick=${body.username}` : "no-target";
      console.log(`[Bridge] → create-gamepass ${priceInRobux}R$ (${target})`);

      try {
        const result = await createGamePassForUserDirect({
          apiKey,
          priceInRobux,
          name: typeof body.name === "string" ? body.name : undefined,
          universeId: (typeof body.universeId === "string" || typeof body.universeId === "number") ? body.universeId : undefined,
          placeId: (typeof body.placeId === "string" || typeof body.placeId === "number") ? body.placeId : undefined,
          username: typeof body.username === "string" ? body.username : undefined,
        });
        console.log(
          `[Bridge] ← create-gamepass: ` +
          (result.ok
            ? `id=${result.gamePassId} ${result.priceInRobux}R$ forSale=${result.isForSale}`
            : `FAIL ${result.error} — ${result.detail ?? ""}`),
        );
        respond(200, { ...result }); // result НЕ содержит apiKey
      } catch (err: any) {
        console.error("[Bridge] create-gamepass error:", err?.message ?? err);
        respond(500, { ok: false, error: "server_error" });
      }
      return;
    }

    // ── GET /roblox-user ────────────────────────────────────────────────────
    // Account card (id, canonical nick, display name, headshot) by nick or id.
    if (isRobloxUser) {
      const username = (url.searchParams.get("username") ?? "").trim();
      const userId   = (url.searchParams.get("userId") ?? "").trim();
      if (!username && !userId) {
        respond(400, { ok: false, error: "missing_username" });
        return;
      }
      if (userId && !/^\d{1,20}$/.test(userId)) {
        respond(400, { ok: false, error: "invalid_id" });
        return;
      }
      try {
        const user = await getRobloxUserProfileDirect(userId ? { userId } : { username });
        console.log(`[Bridge] ← roblox-user ${userId || username}: ${user ? user.name : "not found"}`);
        respond(200, { ok: true, user });
      } catch (err: any) {
        console.error(`[Bridge] roblox-user error for "${userId || username}":`, err?.message ?? err);
        respond(500, { ok: false, error: "server_error" });
      }
      return;
    }

    // ── GET /gamepass-by-id ─────────────────────────────────────────────────
    if (isGamepassById) {
      const gpId = url.searchParams.get("id") ?? "";
      if (!gpId || !/^\d{1,20}$/.test(gpId)) {
        respond(400, { ok: false, error: "invalid_id" });
        return;
      }
      console.log(`[Bridge] → Lookup gamepass-by-id id=${gpId}`);
      try {
        // Two different questions, asked together because the caller behind the
        // bridge needs both and cannot ask Roblox itself: the universe walk
        // gives placeId/productId/thumbnail for a buyout, product-info gives
        // sale state and owner id — the pair the manual-link entry checks before
        // it lets a buyer pay. `details` is additive; `gamepass` is unchanged.
        const [gp, details] = await Promise.all([
          getGamepassForPurchase(gpId),
          getGamepassDetailsDirect(gpId).catch(() => null),
        ]);
        console.log(`[Bridge] ← id=${gpId}: ${gp ? `"${gp.name}" ${gp.robux}R$` : "not found"}`);
        respond(200, { ok: true, gamepass: gp, details });
      } catch (err: any) {
        console.error(`[Bridge] gamepass-by-id error for id=${gpId}:`, err?.message ?? err);
        respond(500, { ok: false, error: "server_error" });
      }
      return;
    }

    // ── GET /check-pass ─────────────────────────────────────────────────────
    // ── Validate asset ID ───────────────────────────────────────────────────
    const passId = url.searchParams.get("id") ?? "";
    if (!passId || !/^\d{1,20}$/.test(passId)) {
      respond(400, { ok: false, error: "invalid_id" });
      return;
    }

    console.log(`[Bridge] → Validating gamepass id=${passId}`);

    // ── Call Roblox directly (no bridge recursion) ──────────────────────────
    try {
      const details = await getGamepassDetailsDirect(passId);
      console.log(
        `[Bridge] ← id=${passId}: ` +
        (details
          ? `"${details.name}" price=${details.price} active=${details.isActive}` +
            (details.validationSkipped ? " [SKIPPED]" : "")
          : "null (not found)")
      );
      respond(200, { ok: true, data: details });
    } catch (err: any) {
      console.error(`[Bridge] Error for id=${passId}:`, err?.message ?? err);
      respond(500, { ok: false, error: "server_error" });
    }
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `[Bridge] Port ${BRIDGE_PORT} is already in use. ` +
        `Set VALIDATOR_PORT to a different value or free the port.`
      );
    } else {
      console.error("[Bridge] Server error:", err);
    }
  });

  server.listen(BRIDGE_PORT, "0.0.0.0", () => {
    console.log(`[Bridge] Validation server listening on 0.0.0.0:${BRIDGE_PORT}`);
    if (!expectedKey) {
      // Log as error so it's impossible to miss in Coolify/PM2 logs.
      // The server still starts so the bot doesn't crash, but any operator
      // reading the logs will see this immediately.
      console.error(
        "[Bridge] *** SECURITY: VALIDATOR_KEY is not set — /check-pass and /tg-proxy " +
        "are COMPLETELY UNPROTECTED. Anyone who knows this IP can send Telegram messages " +
        "or query gamepasses. Set VALIDATOR_KEY in Coolify env vars immediately. ***"
      );
    }
  });

  return server;
}
