import { prisma } from "@/lib/prisma";
import { auditNickEntered, type OrderAuditClient } from "@/lib/order-audit";
import { exactCode } from "../../bots/shared/search-keys";

/**
 * Early Roblox-nick capture → order NOTES (web side; mirrors `bots/shared/nick.ts`).
 *
 * The on-site nick search reveals the customer's probable nick before any
 * order materialises — note it on the order so the manager sees it and can
 * attach the right gamepass from TWA («Поиск и выкуп» → 📎), case VFNCQMT.
 *
 * ВАЖНО (решение владельца 2026-07-03): захваченный ник — «вероятный», не 100%
 * (юзер мог опечататься). Пишется ТОЛЬКО в `WbOrder.adminNote`
 * (`[НИК? дата] ник (источник)`), никогда — в `robloxUsername`. Основное поле
 * заполняют только подтверждённые пути (валидация геймпасса, one-tap выбор).
 *
 * Best-effort — never throws into the calling flow.
 */
const NICK_RE = /^[A-Za-z0-9_]{3,20}$/;

export async function noteProbableNickByCode(
  wbCode: string,
  rawNick: string,
  source: string,
  search?: { passesFound: number; gamesVisibility?: string | null },
): Promise<void> {
  const nick = rawNick.trim().replace(/^@/, "");
  const code = wbCode.trim().toUpperCase();
  if (!NICK_RE.test(nick) || !/^[A-Z0-9]{7}$/.test(code)) return;

  // Аудит — первым и независимо от дедупликации заметки ниже (см. разбор
  // спора в `bots/shared/order-audit.ts`).
  void auditNickEntered(prisma as unknown as OrderAuditClient, {
    nick,
    via: source,
    wbCode: code,
    robloxKnows: true,
    passesFound: search?.passesFound,
    gamesVisibility: search?.gamesVisibility,
  });

  try {
    const order = await prisma.wbOrder.findFirst({
      where: { wbCode: exactCode(code), status: { not: "COMPLETED" } },
      select: { id: true, robloxUsername: true, adminNote: true },
    });
    if (!order) return;
    // Already the confirmed nick, or already noted — don't spam the note.
    if (order.robloxUsername?.toLowerCase() === nick.toLowerCase()) return;
    if (order.adminNote?.toLowerCase().includes(nick.toLowerCase())) return;

    const stamp = new Date().toISOString().slice(0, 10);
    const prefix = order.adminNote ? `${order.adminNote}\n` : "";
    await prisma.wbOrder.update({
      where: { id: order.id },
      data: {
        adminNote: `${prefix}[НИК? ${stamp}] ${nick} (${source})`.slice(0, 2000),
        // Structured mirror for the GP-watcher (+3) — last probable nick wins.
        probableNick: nick,
        probableNickAt: new Date(),
        // П3: новый вероятный ник снимает бейдж «клиент отверг ник».
        gpWatchDeclinedAt: null,
      },
    });
  } catch (err: any) {
    console.warn(`[nick-capture] failed (${source}):`, err?.message ?? err);
  }
}
