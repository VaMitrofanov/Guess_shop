/* ─────────────────────────────────────────────────────────────────────────────
   ★ «Избранное» на главной (30.11.2026, владелец: «создать мини-раздел
   избранного и визуально оформить, чтобы заказы не терялись»). Карточка заказа
   из ответа `GET /api/{admin,twa}/orders?status=FAVORITES` — одна для сайта и
   TWA. Модуль чистый: ни prisma, ни react.
   ───────────────────────────────────────────────────────────────────────── */

import { fmtAge, statusLabel, waitSplit, type WaitSplit } from "@/lib/order-presentation";
import { RAISE_MARK } from "@/components/icons/order-marks";

export type FavoriteOrderRow = {
  id: string;
  wbCode: string;
  amount: number;
  status: string;
  robloxUsername?: string | null;
  createdAt: string;
  pendingAt?: string | null;
  readyAt?: string | null;
  completedAt?: string | null;
  heldAt?: string | null;
  priorityAt?: string | null;
  adminNote?: string | null;
  isDirectOrder?: boolean;
};

export type FavoriteCard = {
  id: string;
  code: string;
  amount: number;
  nick: string | null;
  age: string;
  /** ⏱ Кольцо (01.12.2026, «кольца везде»): выкупленный — зелёный с галочкой. */
  wait: WaitSplit;
  /** Где заказ сейчас — коротко и цветом. */
  state: { label: string; color: string };
  /** Что написал человек (машинные строки `[…]` — нет). */
  note: string | null;
  direct: boolean;
};

const COLOR = { lime: "#bef264", blue: "#9db2ff", green: "#4ade80", ice: "#7dd3fc", red: "#ff8a80", teal: "#5eead4", muted: "#a1a1aa", plain: "#e4e4e8" };

export function favoriteState(o: Pick<FavoriteOrderRow, "status" | "heldAt" | "priorityAt">): FavoriteCard["state"] {
  if (o.heldAt) return { label: "❄ заморожен", color: COLOR.ice };
  switch (o.status) {
    case "COMPLETED": return { label: "✓ выкуплен", color: COLOR.green };
    case "REJECTED": return { label: "отменён", color: COLOR.muted };
    case "IN_PROGRESS": return { label: "выкупается", color: COLOR.blue };
    case "ERROR": return { label: "ошибка", color: COLOR.red };
    case "AWAITING_GAMEPASS": return { label: "ждёт геймпасс", color: COLOR.teal };
    case "PENDING": return o.priorityAt ? { label: `${RAISE_MARK} первый в очереди`, color: COLOR.lime } : { label: "к выкупу", color: COLOR.plain };
    default: return { label: statusLabel(o.status), color: COLOR.plain };
  }
}

export function favoriteCard(o: FavoriteOrderRow): FavoriteCard {
  const note = (o.adminNote ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("[")).join(" · ") || null;
  return {
    id: o.id, code: o.wbCode, amount: o.amount, nick: o.robloxUsername ?? null,
    // В очереди выкупа «ждёт» — с добавления геймпасса (30.11.2026).
    age: fmtAge(["PENDING", "IN_PROGRESS"].includes(o.status) && o.pendingAt ? o.pendingAt : o.createdAt),
    wait: waitSplit({ status: o.status, createdAt: o.createdAt, pendingAt: o.pendingAt ?? null, readyAt: o.readyAt ?? null, completedAt: o.completedAt ?? null }),
    state: favoriteState(o), note, direct: Boolean(o.isDirectOrder),
  };
}

/** Сколько грузить на главную: больше — это уже вкладка «Избранное». */
export const FAVORITES_HOME_LIMIT = 12;

/** Адрес списка для главной: лёгкий ответ без счётчиков вкладок. */
export function favoritesUrl(api: string): string {
  return `${api}?status=FAVORITES&limit=${FAVORITES_HOME_LIMIT}&lite=1&skipCounts=1`;
}
