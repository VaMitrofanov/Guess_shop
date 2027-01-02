/* ─────────────────────────────────────────────────────────────────────────────
   Пометки админа на заказе: заметка, «Избранное», «Поднять», «Опустить». Статус и
   геймпасс они не трогают, поэтому работают и на заказе, который выкупает RBXRUBY.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { heldRefusal, humanNoteLine, prependNote } from "../order-hold";
import { ORDER_NOTE_LIMIT } from "../order-recovery";
import { QUEUEABLE_STATUSES, inGroup } from "../order-status";
import { withHumanNote } from "./edit";
import { loadOrder, orderNotFound, refuse, type CommandResult, type OrderAdmin } from "./command";

type Input = { orderId: string; by: OrderAdmin };

/** «Добавить заметку»: строка сверху с автором и временем, прежние остаются. */
export async function addOrderNote(db: PrismaClient, input: Input & { text: unknown }): Promise<CommandResult<{ note: string }>> {
  const text = typeof input.text === "string" ? input.text.replace(/\s+/g, " ").trim().slice(0, 500) : "";
  if (!text) return refuse(400, "Пустая заметка");
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const note = prependNote(order.adminNote, humanNoteLine(text, input.by.name));
  await db.wbOrder.update({ where: { id: order.id }, data: { adminNote: note } });
  return { ok: true, note };
}

/** Заменить заметку. `keepTags` меняет только слова человека: история выкупа `[МЕТКА …]` остаётся. */
export async function setOrderNote(db: PrismaClient, input: Input & { note: unknown; keepTags: boolean }): Promise<CommandResult<{ note: string | null }>> {
  const text = typeof input.note === "string" ? input.note.trim().slice(0, ORDER_NOTE_LIMIT) : "";
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const note = input.keepTags ? withHumanNote(order.adminNote, text) : text || null;
  await db.wbOrder.update({ where: { id: order.id }, data: { adminNote: note } });
  return { ok: true, note };
}

export async function toggleFavorite(db: PrismaClient, input: Input): Promise<CommandResult<{ isFavorite: boolean }>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  const isFavorite = !order.isFavorite;
  await db.wbOrder.update({ where: { id: order.id }, data: { isFavorite } });
  return { ok: true, isFavorite };
}

/**
 * «Поднять»: заказ выкупают первым, хотя очередь стоит по возрасту. Пишем момент
 * нажатия: из нескольких поднятых первым идёт поднятый последним.
 */
export async function raiseOrder(db: PrismaClient, input: Input & { on: boolean; now?: Date }): Promise<CommandResult<{ priority: boolean; wbCode: string }>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  // Замороженного в очередях нет: «подняли, но он не выкупается» было бы враньём.
  if (order.heldAt) return refuse(409, heldRefusal(order.heldReason), order.status);
  if (!inGroup(order.status, QUEUEABLE_STATUSES)) return refuse(400, "Заказ закрыт и в очереди не стоит", order.status);
  await db.wbOrder.update({
    where: { id: order.id },
    data: input.on ? { priorityAt: input.now ?? new Date(), priorityBy: input.by.name } : { priorityAt: null, priorityBy: null },
  });
  return { ok: true, priority: input.on, wbCode: order.wbCode };
}

/** «Опустить»: обращения до этой минуты заказ наверх больше не поднимают, напишет снова — вернётся. */
export async function dismissNag(db: PrismaClient, input: Input & { now?: Date }): Promise<CommandResult<{ wbCode: string }>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  await db.wbOrder.update({ where: { id: order.id }, data: { nagDismissedAt: input.now ?? new Date() } });
  return { ok: true, wbCode: order.wbCode };
}
