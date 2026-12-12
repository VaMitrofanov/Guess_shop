import NextAuth from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { sendTelegramMessage, sendTelegramMessageId } from "@/lib/telegram";
import { adminTargets, chronicleInChat, groupSafeMarkup, replyToRootFor } from "../bots/shared/admin-route";
import { verifyVkIdUser } from "@/lib/vk-id";
import { findOrCreateVerifiedIdentity } from "@/lib/user-identity";
import { verifyTelegramLogin } from "@/lib/telegram-login";
import { normalizeLoginEmail } from "@/lib/auth-navigation";
import { allowPasswordSignIn } from "@/lib/auth-throttle";
import { clientIp } from "@/lib/rate-limit";
import { consumeApprovedWebLogin, consumeTelegramWebLoginChallenge } from "@/lib/telegram-web-login";
import { adminGrantFor, loadAdminCandidate } from "@/lib/admin-grant";
import { resolveWbOrderSource } from "../bots/shared/wb-order-source";
import { isRevokedCode } from "../bots/shared/wb-code-revocation";
import { noteDbsBuyerSignedIn } from "../bots/shared/wb-dbs-thread";
import { recordOrderCardRoot } from "../bots/shared/order-thread";
import { formatAdminNotice, orderRef, orderStatusWord } from "../bots/shared/notify-format";
import { vkCommunityDialogUrl, vkDialogLink } from "../bots/shared/vk-links";

// VK display names are user-controlled and embedded into Telegram HTML
// notifications — unescaped "<" breaks the whole message (silently lost).
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const recentLoginNotifs = new Map<string, number>();
const LOGIN_NOTIF_DEDUP_MS = 5 * 60 * 1000;
function shouldSendLoginNotif(vkId: string): boolean {
  const now = Date.now();
  const last = recentLoginNotifs.get(vkId);
  if (last && now - last < LOGIN_NOTIF_DEDUP_MS) return false;
  recentLoginNotifs.set(vkId, now);
  if (recentLoginNotifs.size > 500) {
    for (const [k, t] of recentLoginNotifs) {
      if (now - t > LOGIN_NOTIF_DEDUP_MS) recentLoginNotifs.delete(k);
    }
  }
  return true;
}

// ── Startup-time env validation ────────────────────────────────────────────
// NextAuth produces a generic "Server error - Configuration" page when
// required env vars are missing. Logging at module init makes the root
// cause obvious in Coolify/Vercel runtime logs.
(() => {
  // NextAuth v5 (Auth.js) prefers AUTH_SECRET, but we also accept the
  // legacy NEXTAUTH_SECRET name for backwards compatibility with Vercel/Coolify
  // environments that were already configured for v4.
  const hasSecret = !!(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET);
  const hasUrl = !!(process.env.AUTH_URL || process.env.NEXTAUTH_URL);
  const hasDb = !!process.env.DATABASE_URL;

  const missing: string[] = [];
  if (!hasSecret) missing.push("AUTH_SECRET (or NEXTAUTH_SECRET)");
  if (!hasUrl) missing.push("AUTH_URL (or NEXTAUTH_URL)");
  if (!hasDb) missing.push("DATABASE_URL");

  if (missing.length > 0) {
    console.error(
      `[auth][startup] MISSING REQUIRED ENV: ${missing.join(", ")}. ` +
        `NextAuth will return Configuration error until set in deploy env.`
    );
  } else {
    console.log("[auth][startup] all required env vars present");
  }
  const optional = ["TG_TOKEN", "TG_CHAT_ID", "NEXT_PUBLIC_VK_APP_ID", "VK_TOKEN", "VK_GROUP_ID"];
  const missingOpt = optional.filter((k) => !process.env[k]);
  if (missingOpt.length > 0) {
    console.warn(`[auth][startup] missing optional env: ${missingOpt.join(", ")}`);
  }
})();

/**
 * Роль сессии выводится, а не хранится (этап A1).
 *
 * Админом делает проверенная Telegram-личность в `ADMIN_IDS` либо запасной вход
 * владельца — правило целиком в `adminGrantFor`. Всё остальное — `USER`, даже
 * если в базе почему-то стоит `role = "ADMIN"`: одной записи в БД для админки
 * теперь недостаточно.
 *
 * Если запрос к базе не удался, роль намеренно понижается до `USER`
 * (fail-closed): временная недоступность БД не должна открывать админку.
 */
async function deriveSessionRole(userId: string, fallbackRole?: string): Promise<string> {
  try {
    const candidate = await loadAdminCandidate(userId);
    if (!candidate) return "USER";
    return adminGrantFor(candidate) ? "ADMIN" : "USER";
  } catch (error) {
    console.error("[auth] deriveSessionRole failed, понижаем до USER", { userId, error });
    return fallbackRole === "ADMIN" ? "USER" : (fallbackRole ?? "USER");
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  providers: [
    CredentialsProvider({
      id: "admin-login",
      name: "Admin Login",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        if (!credentials?.email || !credentials?.password) return null;

        const email = normalizeLoginEmail(String(credentials.email));

        // Throttle before touching the database or bcrypt. A throttled attempt
        // returns the same null as a wrong password, so the limiter itself
        // reveals nothing about whether the account exists.
        if (!allowPasswordSignIn(email, clientIp(request))) {
          console.warn("[auth][password] sign-in throttled");
          return null;
        }

        const user = await prisma.user.findUnique({
          where: { email },
        });

        if (!user || !user.password) return null;

        const isPasswordValid = await bcrypt.compare(
          credentials.password as string,
          user.password
        );
        if (!isPasswordValid) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          sessionVersion: user.sessionVersion,
        };
      },
    }),
    CredentialsProvider({
      id: "telegram-login",
      name: "Telegram",
      credentials: {
        id: { label: "Telegram ID", type: "text" },
        first_name: { label: "First name", type: "text" },
        last_name: { label: "Last name", type: "text" },
        username: { label: "Username", type: "text" },
        photo_url: { label: "Photo", type: "text" },
        auth_date: { label: "Auth date", type: "text" },
        hash: { label: "Hash", type: "text" },
        state: { label: "One-time state", type: "text" },
      },
      async authorize(credentials) {
        const verified = verifyTelegramLogin({
          id: String(credentials?.id ?? ""),
          first_name: String(credentials?.first_name ?? ""),
          last_name: credentials?.last_name ? String(credentials.last_name) : undefined,
          username: credentials?.username ? String(credentials.username) : undefined,
          photo_url: credentials?.photo_url ? String(credentials.photo_url) : undefined,
          auth_date: String(credentials?.auth_date ?? ""),
          hash: String(credentials?.hash ?? ""),
        });
        if (!verified) return null;
        const challenge = await consumeTelegramWebLoginChallenge(String(credentials?.state ?? ""), "login");
        if (!challenge) return null;
        const user = await findOrCreateVerifiedIdentity({
          provider: "TG",
          subject: verified.subject,
          name: verified.name,
          image: verified.image,
        });
        if (verified.username && user.username !== verified.username) {
          return prisma.user.update({ where: { id: user.id }, data: { username: verified.username } });
        }
        return user;
      },
    }),
    CredentialsProvider({
      // 🔐 Вход «вернитесь в браузер» (18.11.2026): человек нажал «✅ Да, войти» в
      // боте, вкладка, которая ждёт, входит по своему одноразовому state. Раньше
      // сессия создавалась во встроенном браузере Telegram, а вкладка Safari/
      // Chrome оставалась без входа — «выбивает после регистрации».
      id: "telegram-handoff",
      name: "Telegram",
      credentials: { state: { label: "One-time state", type: "text" } },
      async authorize(credentials) {
        const tgId = await consumeApprovedWebLogin(String(credentials?.state ?? ""));
        if (!tgId) return null;
        return findOrCreateVerifiedIdentity({ provider: "TG", subject: tgId });
      },
    }),
    CredentialsProvider({
      id: "vk-id",
      name: "VK ID",
      credentials: {
        // Raw tokens from VKID.Auth.exchangeCode() — identity is resolved
        // server-side via VK (see src/lib/vk-id.ts). Client-supplied
        // vk_id/name are no longer accepted (risk #5, docs/ops/security.md).
        access_token: { label: "Access Token", type: "text" },
        id_token: { label: "ID Token", type: "text" },
        wb_code: { label: "WB Code", type: "text" }, // опциональный код защиты
      },
      async authorize(credentials) {
        console.log("[auth][vk-id] authorize() called", {
          hasAccessToken: !!credentials?.access_token,
          hasIdToken: !!credentials?.id_token,
          hasWbCode: !!(credentials as any)?.wb_code,
        });

        const verified = await verifyVkIdUser(
          (credentials?.access_token as string) ?? "",
          (credentials?.id_token as string) ?? ""
        );
        if (!verified) {
          console.warn("[auth][vk-id] VK rejected the token(s) — abort");
          return null;
        }

        const vkId = verified.vkId;
        const name = verified.name || "VK User";
        const image = verified.avatar;
        const rawWbCode = (credentials.wb_code as string)?.trim().toUpperCase() ?? "";
        // Strip guide-mode prefix ("GD" + 7-char code = 9 chars total)
        const wbCode = rawWbCode.startsWith("GD") && rawWbCode.length === 9
          ? rawWbCode.slice(2)
          : rawWbCode;
        const isGuideMode = rawWbCode.startsWith("GD") && rawWbCode.length === 9;

        try {
          // Resolve the server-verified VK subject through UserIdentity. It
          // first finds legacy vkId users, so existing bot customers retain
          // their original User, orders and bonus balance on web sign-in.
          let user;
          try {
            user = await findOrCreateVerifiedIdentity({
              provider: "VK",
              subject: vkId,
              name: verified.name || undefined,
              image: image || undefined,
            });
          } catch (findErr) {
            console.error("[auth][vk-id] identity resolution failed — DB unreachable, migration missing, or conflicting identity:", findErr);
            throw findErr;
          }

          // Link WB code if passed in credentials (works for both regular and guide mode
          // after the GD prefix has been stripped above)
          let wbCodeRecord: any = null;
          /* U8: раньше P2025 («код уже CLAIMED») ловился, логировался — и
             выполнение шло дальше: `provisionalOrder` подхватывал ЧУЖОЙ заказ,
             а `wb_code` всё равно клался в сессию.

             12.09.2026: у кода три состояния, а не два. Ветка «код УЖЕ МОЙ»
             отсутствовала — повторный вход владельца проваливался в `update`
             с условием `status: { not: "CLAIMED" }`, получал P2025 и объявлялся
             чужой активацией. Прод за 20 часов: 4 блокировки, 2 кода, и в обоих
             случаях «другой аккаунт» — сам владелец. Человека при этом
             выбрасывало из собственного заказа на середине флоу. */
          let wbCodeClaimedByOther = false;
          if (wbCode && wbCode.length === 7) {
            try {
              wbCodeRecord = await prisma.wbCode.findUnique({ where: { code: wbCode } });
              if (wbCodeRecord && isRevokedCode(wbCodeRecord)) {
                /* Заказ на WB отменён, деньги вернулись — код не открывает
                   ничего. Привязать его к человеку значило бы завести заказ,
                   который некому оплачивать (`XKFFJUU`, 12.09.2026). */
                console.warn(`[auth] WbCode ${wbCode} аннулирован — вход по нему не связывает заказ`);
                wbCodeRecord = null;
              } else if (wbCodeRecord) {
                if (wbCodeRecord.userId === user.id) {
                  // Код уже за этим человеком: повторный вход по своей же ссылке.
                  console.log(`[auth] WbCode ${wbCode} already owned by ${user.id} — повторный вход`);
                } else if (wbCodeRecord.userId) {
                  wbCodeClaimedByOther = true;
                } else {
                  await prisma.wbCode.update({
                    where: { code: wbCode, status: { not: "CLAIMED" } },
                    data: { userId: user.id, status: "CLAIMED", isUsed: false },
                  });
                  console.log(`[auth] Linked user ${user.id} to WbCode ${wbCode} via credentials (guideMode=${isGuideMode})`);
                }
              }
            } catch (linkErr: any) {
              /* P2025 = под условие ничего не нашлось. Это ещё не «чужой»:
                 гонка могла быть выиграна и нами самими. Спрашиваем базу, кто
                 победил, и решаем по владельцу, а не по факту исключения. */
              if (linkErr?.code === "P2025") {
                const winner = await prisma.wbCode
                  .findUnique({ where: { code: wbCode }, select: { userId: true } })
                  .catch(() => null);
                wbCodeClaimedByOther = Boolean(winner?.userId && winner.userId !== user.id);
                if (!wbCodeClaimedByOther) {
                  console.log(`[auth] WbCode ${wbCode}: гонку выиграли мы же (${user.id})`);
                }
              } else {
                console.error("[auth] Failed to link WbCode during authorize:", linkErr);
              }
            }
          }

          if (wbCodeClaimedByOther) {
            /* Настоящий второй аккаунт: владельца у кода нет среди наших
               идентичностей этого человека. Красный остаётся красным — но
               теперь он значит ровно то, что написано (риск №15 в
               docs/ops/security.md). */
            console.warn(`[auth] wb-code ${wbCode} claimed by a different account — login blocked for ${user.id}`);
            try {
              const tgToken = process.env.TG_TOKEN;
              const chatIds = (process.env.ADMIN_IDS ?? process.env.TG_CHAT_ID ?? "")
                .split(",").map((id) => id.trim()).filter(Boolean);
              // Через `sendTelegramMessage`, а не прямым fetch: прод стоит в
              // России, api.telegram.org оттуда недоступен, и этот алерт молча
              // никуда не уходил — ровно то, ради чего весь трафик уведён на
              // сингапурский мост.
              const text = formatAdminNotice({
                marker: "urgent",
                zone: "САЙТ",
                title: "код активируют вторым аккаунтом",
                lines: [
                  orderRef({ code: wbCode }),
                  `👤 Пытался: ${vkDialogLink(vkId, escapeHtml(name))} · VK ID <code>${vkId}</code>`,
                  `🕵️ Похоже на код, вскрытый на ПВЗ (риск №15 в docs/ops/security.md)`,
                ],
                next: "проверить, кому код принадлежит, и при подтверждении заморозить его",
              });
              if (tgToken && chatIds.length > 0) {
                await Promise.allSettled((await adminTargets("action", { loud: true })).map((t) =>
                  sendTelegramMessage(tgToken, t.chatId, text, t.extra)));
              }
            } catch { /* уведомление не должно ломать вход */ }
          }

          // ── Provisional order + admin card (VK code activation) ─────────
          // Create the provisional order here so admin sees a full card
          // immediately. The VK bot's handleRefActivation checks for existing
          // orders and skips creation if one already exists.
          //
          // A DBS buyer reaches the gate from the WB chat link, so this login
          // usually wins the race against the bot — which means `orderSource`
          // has to be resolved HERE too. Without it the order silently kept the
          // schema default `WB` and the admin card lost the DBS origin (order
          // 5508907054 / code ZM4XAW3, 16.08).
          let provisionalOrder: any = null;
          if (wbCode && wbCode.length === 7 && wbCodeRecord && !wbCodeClaimedByOther) {
            try {
              const existing = await prisma.wbOrder.findUnique({ where: { wbCode } });
              if (!existing) {
                provisionalOrder = await prisma.wbOrder.create({
                  data: {
                    amount: wbCodeRecord.denomination,
                    gamepassUrl: null,
                    status: "AWAITING_GAMEPASS",
                    platform: "VK",
                    userId: user.id,
                    wbCode,
                    orderSource: await resolveWbOrderSource(prisma, wbCode),
                  } as any,
                });
              } else {
                provisionalOrder = existing;
              }
            } catch (orderErr) {
              console.error("[auth] Provisional order creation failed:", orderErr);
            }
          }

          // Telegram notification — proper order card for code activation,
          // brief sign-in card for login without code.
          try {
            const tgToken   = process.env.TG_TOKEN;
            const tgChatIds = [...new Set(
              process.env.TG_CHAT_ID?.split(",").map((id) => id.trim()).filter(Boolean) ?? [],
            )];
            if (tgToken && tgChatIds.length > 0) {
              let msg: string | null = null;
              let reply_markup: unknown = undefined;
              // Send the order card ONLY for a genuinely active activation:
              // the code exists and the order is still awaiting a gamepass.
              // Re-logins with a stale wb_code cookie (order already PENDING/
              // COMPLETED) and typo'd codes fall through to the plain
              // sign-in card — previously they produced a misleading
              // «ЗАКАЗ … Ожидаем ссылку» (or «ЗАКАЗ #—») card.
              const isActiveActivation =
                wbCode && wbCode.length === 7 && !!wbCodeRecord &&
                !!provisionalOrder && provisionalOrder.status === "AWAITING_GAMEPASS";
              // DBS-заказ уже ведёт живую карточку в админке. Вход на сайт для
              // него — шаг воронки, а не задача: он уходит строкой в таймлайн
              // той же карточки, и третьего сообщения об одном заказе больше
              // нет (скрин владельца, 01.09.2026).
              const isNewUser = user.createdAt.getTime() === user.updatedAt.getTime();
              const foldedIntoDbsCard = isActiveActivation
                ? await noteDbsBuyerSignedIn(prisma, wbCode!, "VK", {
                    display: name,
                    url: vkCommunityDialogUrl(vkId),
                    isNew: isNewUser,
                  }).catch(() => false)
                : false;
              if (isActiveActivation && !foldedIntoDbsCard) {
                // «Код активирован» — хроника, с 30.11.2026 в беседы не пишется.
                if (chronicleInChat()) {
                const denomination = wbCodeRecord?.denomination ?? 0;
                const passPrice    = denomination > 0 ? Math.ceil(denomination / 0.7) : null;
                // Единый язык уведомлений админам. Мяч на стороне покупателя —
                // он ушёл создавать геймпасс, делать нечего: 🟡 «waiting».
                msg = formatAdminNotice({
                  marker: "waiting",
                  zone: "САЙТ",
                  title: "код активирован — ждём геймпасс",
                  lines: [
                    orderRef({ code: wbCode, denomination: denomination > 0 ? denomination : null },
                      passPrice ? [`геймпасс ${passPrice} R$`] : []),
                    isGuideMode ? `📖 Режим: <b>Инструкция</b>` : null,
                    `📘 VK (сайт) · ${vkDialogLink(vkId, escapeHtml(name))}`,
                  ],
                  next: "покупатель присылает ссылку на геймпасс — бот напомнит трижды",
                });
                const twaUrl = `https://robloxbank.ru/twa?q=${encodeURIComponent(wbCode!)}`;
                reply_markup = {
                  inline_keyboard: [
                    [{ text: "📊 Открыть в дашборде", web_app: { url: twaUrl } }],
                  ],
                };
                }
              } else if (!foldedIntoDbsCard && shouldSendLoginNotif(vkId)) {
                /* Карточка входа — только для входа БЕЗ активации кода.
                 *
                 * Раньше здесь стоял просто `else if`, и вход, успешно
                 * свёрнутый в живую карточку DBS, проваливался сюда: под
                 * карточкой появлялись «🆕 Новый пользователь / 👤 Имя /
                 * 🆔 VK ID» — без кода, без номера WB и мимо ветки. Условие
                 * `!foldedIntoDbsCard` доводит до конца замысел от 01.09.2026:
                 * о заказе DBS говорит одна карточка, и личность покупателя
                 * теперь строка в ней самой.
                 *
                 * Сами три строки тоже были вне общего языка: значок не кодировал
                 * срочность, зоны не было, ключа заказа не было, и понять, зачем
                 * сообщение показано, было нельзя (скрин владельца, 10.09.2026).
                 * Теперь оно отвечает на «почему я это вижу»: называет живой
                 * заказ человека, если он есть, а если его нет — говорит об этом
                 * прямо. Синий значок: делать нечего, это ход воронки. */
                const liveOrder = await prisma.wbOrder.findFirst({
                  where: {
                    userId: user.id,
                    isTest: false,
                    status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"] },
                  },
                  orderBy: { createdAt: "desc" },
                  select: { wbCode: true, amount: true, status: true },
                }).catch(() => null);
                // Код в ссылке был, а записи под него нет — опечатка или чужой
                // код. Без этой строки вход выглядит беспричинным именно там,
                // где причина есть.
                const unknownCode = wbCode && wbCode.length === 7 && !wbCodeRecord ? wbCode : null;
                msg = formatAdminNotice({
                  marker: "progress",
                  zone: "САЙТ",
                  title: isNewUser ? "новый пользователь вошёл" : "вход на сайт",
                  lines: [
                    liveOrder
                      ? orderRef(
                          { code: liveOrder.wbCode, denomination: liveOrder.amount },
                          [orderStatusWord(String(liveOrder.status))],
                        )
                      : unknownCode
                        ? `🔎 Код <code>${escapeHtml(unknownCode)}</code> не найден — опечатка или чужой код`
                        : `🗂 Заказа в работе нет`,
                    `📘 Источник: <b>VK (сайт)</b>`,
                    `👤 Юзер: ${vkDialogLink(vkId, escapeHtml(name))} · VK ID <code>${vkId}</code>`,
                  ],
                  next: liveOrder
                    ? "ничего — покупатель вернулся к своему заказу"
                    : "ничего — вход без активации кода",
                });
                // 15.11.2026: вход без активации кода — админам не шлём вовсе
                // (было строкой в часовую сводку): делать нечего.
                if (process.env.ADMIN_DIGEST !== "off") msg = null;
              }
              if (msg) {
                const feed = await adminTargets("feed", { loud: false });
                const sentIds = await Promise.all(
                  feed.map((t) => sendTelegramMessageId(tgToken, t.chatId, msg!, { ...(reply_markup ? { reply_markup: groupSafeMarkup(reply_markup, t) } : {}), ...t.extra }))
                );
                // Карточка активации — КОРЕНЬ ветки обычного WB-заказа: карточка
                // выкупа («⏳ В обработке» с кнопками) придёт ответом на неё, а не
                // вторым отдельным делом об одном и том же коде. У DBS-заказа
                // корень свой — живая карточка, и сюда мы просто не доходим.
                if (isActiveActivation && !foldedIntoDbsCard && provisionalOrder?.id) {
                  await recordOrderCardRoot(
                    prisma,
                    provisionalOrder.id,
                    Object.fromEntries(feed.map((t, index) => [t.key, sentIds[index]])),
                  );
                }
              }
            }
          } catch (tgErr) {
            console.error("[auth] Telegram notification failed:", tgErr);
          }

          return {
            id: user.id,
            name: user.name,
            image: user.image,
            role: user.role,
            sessionVersion: user.sessionVersion,
            // U8: занятый чужим аккаунтом код в сессию не кладём — иначе
            // клиент уходит в коридор по чужому заказу.
            wb_code: wbCode && wbCode.length === 7 && !wbCodeClaimedByOther ? wbCode : null,
            wb_code_conflict: wbCodeClaimedByOther || undefined,
            is_guide_mode: isGuideMode,
          };
        } catch (dbErr) {
          console.error("[auth][vk-id] FATAL — authorize() threw:", {
            message: (dbErr as Error)?.message,
            code: (dbErr as any)?.code,
            stack: (dbErr as Error)?.stack,
          });
          // Return null so NextAuth shows a clean failure page instead of
          // bubbling Configuration error. The root cause is now in the logs.
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = await deriveSessionRole(user.id!, (user as any).role);
        token.vkId = (user as any).vkId;
        token.balance = (user as any).balance;
        token.auth_time = Math.floor(Date.now() / 1000);
        token.wb_code = (user as any).wb_code ?? null;
        // U8: код занят другим аккаунтом — коридор покажет экран поддержки,
        // а не «успешную активацию».
        token.wb_code_conflict = (user as any).wb_code_conflict ?? false;
        token.is_guide_mode = (user as any).is_guide_mode ?? false;
        token.sessionVersion = (user as any).sessionVersion ?? 0;
        token.invalidated = false;
      } else if (token.id) {
        // Tokens issued before sessionVersion existed cannot be revoked safely:
        // accepting them would leave a pre-reset session alive forever. Invalidate
        // that small legacy cohort once at rollout; every fresh login gets the
        // current version and remains active until an explicit password reset.
        if (typeof token.sessionVersion !== "number") {
          token.invalidated = true;
        } else {
          // Отзыв сессии и вывод роли читают ОДНУ И ТУ ЖЕ строку пользователя,
          // поэтому и заход в базу у них один: до 04.09.2026 это были два
          // запроса подряд (а `loadAdminCandidate` внутри — ещё и два своих),
          // и с базой в Сингапуре каждый стоил ~210 мс на каждом запросе к
          // админке. Проверка при этом та же самая — ничего не ослаблено.
          const current = await loadAdminCandidate(String(token.id));
          if (!current || current.sessionVersion !== token.sessionVersion) {
            token.invalidated = true;
          } else {
            // A0.2 (этап A1): раньше `role` записывалась в токен один раз при
            // входе и больше не сверялась, поэтому снятие админа не действовало
            // до перелогина. Теперь роль выводится заново на каждом обновлении
            // токена — из той же самой строки.
            token.role = adminGrantFor(current) ? "ADMIN" : "USER";
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (token.invalidated) {
        (session as any).user = undefined;
        return session;
      }
      if (session.user) {
        (session.user as any).id = token.id;
        (session.user as any).role = token.role;
        (session.user as any).vkId = token.vkId;
        (session.user as any).balance = token.balance;
        (session.user as any).auth_time = token.auth_time;
        (session.user as any).wb_code = token.wb_code ?? null;
        (session.user as any).wb_code_conflict = token.wb_code_conflict ?? false;
        (session.user as any).is_guide_mode = token.is_guide_mode ?? false;
      }
      return session;
    },
  },
  session: { strategy: "jwt" },
  pages: {
    signIn: "/login",
  },
  // Trust the X-Forwarded-Host header — required when running behind any
  // reverse proxy (Coolify/Traefik, Vercel, Cloudflare Tunnel). Without
  // this, NextAuth v5 rejects the request and renders the generic
  // "Server error - There is a problem with the server configuration"
  // page seen in production.
  trustHost: true,
  secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
});
