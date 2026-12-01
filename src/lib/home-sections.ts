/* ─────────────────────────────────────────────────────────────────────────────
   Главная «Сейчас» (версия 3 мокапа, 29.11.2026) — что написать в полосах.
   Одно правило на сайт и TWA: экраны только рисуют.

   «Сделать» — разделы, где нужен человек (коды, «ебут мозги», прямые,
   «выкупить снова», поднятые руками). «В фоне» — то, что бот ведёт сам
   (скрытые игры, «спрашивают», возвраты WB, ждут геймпасс).
   Модуль чистый: ни prisma, ни react.
   ───────────────────────────────────────────────────────────────────────── */

import type { FirstInLine, FirstInLineOrder } from "@/types/first-in-line";
import type { PendingCodeOrders } from "@/lib/code-orders-pending";
import type { RbxrubyOverviewView } from "@/lib/rbxruby-view";
import type { SectionId } from "@/lib/section-colors";
import { fmtAge, type RingSpec } from "@/lib/order-presentation";

const num = (n: number) => n.toLocaleString("ru-RU");

export interface HomeStrip {
  id: SectionId;
  title: string;
  count: number | null;
  unit: string;
  line: string;
  /** Срочно: подсветить полосу. */
  hot: boolean;
  /** Группа «Приоритета» — что открыть при клике. */
  group?: FirstInLineOrder["reason"];
  /** Заказы группы, которые RBXRUBY может закрыть сейчас (кнопка в полосе). */
  rbxIds?: string[];
  /** Доля для полоски прогресса (0…1) — только у «В фоне». */
  progress?: number | null;
  /** ⏱ Кольцо самого старого в полосе (01.12.2026, «кольца везде»): время — в кольце, не в строке. */
  ring?: RingSpec | null;
}

export interface HomeInput {
  first: FirstInLine | null;
  codes: PendingCodeOrders | null | undefined;
  rbx: RbxrubyOverviewView | null;
  /** Какие id из «Приоритета» RBXRUBY может закрыть сейчас (`useRbxrubyPlan().buyable`). */
  buyable?: (ids: string[]) => string[];
  wbClaims?: number | null;
  awaitingPass?: { orders: number; stale: number } | null;
}

function plural(n: number, one: string, few: string, many: string) {
  const m100 = n % 100, m10 = n % 10;
  if (m100 >= 11 && m100 <= 14) return many;
  if (m10 === 1) return one;
  if (m10 >= 2 && m10 <= 4) return few;
  return many;
}
const orders = (n: number) => plural(n, "заказ", "заказа", "заказов");

function groupRows(first: FirstInLine | null, reason: FirstInLineOrder["reason"]) {
  return (first?.rows ?? []).filter((r) => r.reason === reason);
}

/** Эстафета самого старого заказа группы («у нас» — с `since`). */
function oldestRing(rows: FirstInLineOrder[]): RingSpec | null {
  const o = [...rows].sort((a, b) => a.since.localeCompare(b.since))[0];
  return o ? { kind: "relay", status: o.status, createdAt: o.createdAt, since: o.since } : null;
}

/** «Сделать»: порядок — коды, «ебут мозги», прямые, выкупить снова, поднятые. Пустые прячем, кроме кодов и прямых. */
export function homeTodo(input: HomeInput): HomeStrip[] {
  const { first, codes } = input;
  const out: HomeStrip[] = [];

  const codeN = codes?.toIssueTotal ?? 0;
  const oldest = codes?.toIssue[0];
  out.push({
    id: "codes", title: "Коды", count: codeN, unit: "выдать", hot: codeN > 0,
    line: codeN > 0
      ? `${(codes?.toIssue ?? []).slice(0, 3).map((c) => num(c.denomination)).join(" + ")} R$${codeN > 3 ? " …" : ""}`
      : "выдавать нечего",
    ring: codeN > 0 && oldest?.paidAt ? { kind: "span", since: oldest.paidAt } : null,
  });

  const rush = groupRows(first, "rush");
  const rushN = first?.rush ?? rush.length;
  if (rushN > 0) {
    const loud = [...rush].sort((a, b) => (b.rush?.count ?? 0) - (a.rush?.count ?? 0))[0];
    const ids = input.buyable?.(rush.map((r) => r.id)) ?? [];
    out.push({
      id: "rush", title: "Ебут мозги", count: rushN, unit: orders(rushN), hot: true, group: "rush", rbxIds: ids,
      line: loud ? `громче всех ${loud.wbCode} — ${loud.rush?.count ?? 1} ${plural(loud.rush?.count ?? 1, "сообщение", "сообщения", "сообщений")}` : "торопят",
      ring: oldestRing(rush),
    });
  }

  const direct = groupRows(first, "direct");
  const directN = first?.direct ?? direct.length;
  const oldestDirect = [...direct].sort((a, b) => a.since.localeCompare(b.since))[0];
  // «Ждёт» — с добавления геймпасса (`since`), а не с ввода кода (30.11.2026).
  out.push({
    id: "direct", title: "Прямые", count: directN, unit: "к выкупу", hot: false, group: "direct",
    rbxIds: input.buyable?.(direct.map((r) => r.id)) ?? [],
    line: oldestDirect ? `${oldestDirect.wbCode} · ${num(oldestDirect.amount)} R$` : "прямых нет",
    ring: oldestRing(direct),
  });

  const rebuyN = first?.rebuy ?? groupRows(first, "rebuy").length;
  if (rebuyN > 0) {
    out.push({
      id: "rebuy", title: "Выкупить снова", count: rebuyN, unit: orders(rebuyN), hot: false, group: "rebuy",
      rbxIds: input.buyable?.(groupRows(first, "rebuy").map((r) => r.id)) ?? [],
      line: "отмечены выкупленными, но робуксы не дошли",
      ring: oldestRing(groupRows(first, "rebuy")),
    });
  }

  const pinnedN = first?.pinned ?? 0;
  if (pinnedN > 0) {
    out.push({
      id: "pinned", title: "Подняты вручную", count: pinnedN, unit: orders(pinnedN), hot: false, group: "pinned",
      rbxIds: input.buyable?.(groupRows(first, "pinned").map((r) => r.id)) ?? [],
      line: "выкупать первыми",
      ring: oldestRing(groupRows(first, "pinned")),
    });
  }
  return out;
}

/** «В фоне»: бот ведёт сам. */
export function homeBackground(input: HomeInput): HomeStrip[] {
  const { first, rbx } = input;
  const out: HomeStrip[] = [];
  const h = rbx?.hidden;
  if (h) {
    out.push({
      id: "hidden", title: "Скрытые игры", count: h.count, unit: orders(h.count), hot: false,
      line: h.count ? `${num(h.robux)} R$ стоят · написали ${h.nudged} из ${h.count}` : "все игры открыты",
      progress: h.count ? h.nudged / h.count : null,
    });
  }
  const asks = groupRows(first, "asks");
  const asksN = first?.asks ?? asks.length;
  const lastAsk = [...asks].map((r) => r.rush?.lastAt).filter(Boolean).sort().pop();
  out.push({
    id: "asks", title: "Спрашивают", count: asksN, unit: orders(asksN), hot: false, group: "asks",
    line: asksN ? `писали спокойно${lastAsk ? ` · последний ${fmtAge(lastAsk)} назад` : ""} · отвечает ИИ` : "никто не спрашивает",
  });
  if (input.wbClaims != null) {
    out.push({
      id: "wbReturns", title: "Возвраты WB", count: input.wbClaims, unit: plural(input.wbClaims, "заявка", "заявки", "заявок"), hot: false,
      line: input.wbClaims ? "заявки открыты · решает WB" : "открытых заявок нет",
    });
  }
  if (input.awaitingPass) {
    const a = input.awaitingPass;
    out.push({
      id: "awaitingPass", title: "Ждут геймпасс", count: a.orders, unit: orders(a.orders), hot: false,
      line: a.orders ? `бот напоминает · ${a.stale} молчат` : "все прислали",
      progress: a.orders ? (a.orders - a.stale) / a.orders : null,
    });
  }
  return out;
}

/** Расчёт «по цене»: сколько стоят все годные заказы по курсу, на сколько хватит баланса, сток по этой цене. */
export function rateCalc(rbx: RbxrubyOverviewView | null, rate: number) {
  const pass = rbx?.audit?.ready.pass ?? 0;
  const usd = Math.round((pass / 1000) * rate * 100) / 100;
  const balance = rbx?.balance ?? 0;
  const cover = usd > 0 ? Math.min(100, Math.round((balance / usd) * 100)) : 0;
  const offers = (rbx?.offers ?? []).filter((o) => o.rate <= rate + 1e-9);
  return {
    usd, cover,
    stock: offers.reduce((s, o) => s + o.robux, 0),
    maxOne: Math.max(0, ...offers.map((o) => o.maxOne)),
    /** Видим ли мы этот курс вообще: площадка отдаёт продавцов только до потолка из кабинета. */
    visible: (rbx?.offers ?? []).some((o) => o.rate >= rate - 1e-9) || rate <= (rbx?.maxRate ?? 0),
  };
}

export const HOME_RATES = [3.0, 3.3, 3.5, 3.8] as const;

/**
 * 📐 «Расчёт RBXRUBY» (30.11.2026, владелец: «сколько всего ГП мы в теории можем выкупить
 * через руби и сколько бабок по какому курсу понадобится»). Годные по проверке очереди (пасс, цена,
 * плейс — без продавцов и правил), их пассы × курс; сколько не хватает баланса и сколько продавцов
 * по этой цене видно сейчас. Курсы — `HOME_RATES` + 4 + текущий потолок. Слово «в теории» на
 * экране не пишем (владелец): блок называется «Расчёт».
 */
export function rbxrubyTheory(rbx: RbxrubyOverviewView | null) {
  const audit = rbx?.audit;
  if (!rbx || !audit) return null;
  const ceiling = rbx.settings.maxRate;
  const rates = Array.from(new Set([...HOME_RATES, 4.0, ceiling])).sort((a, b) => a - b);
  const balance = rbx.balance ?? 0;
  return {
    at: audit.at,
    total: audit.total,
    count: audit.ready.count,
    robux: audit.ready.robux,
    pass: audit.ready.pass,
    balance,
    ceiling,
    /** Остальные — руками: самые частые причины проверки. */
    reasons: audit.reasons.slice(0, 3),
    rates: rates.map((rate) => {
      const c = rateCalc(rbx, rate);
      return { rate, usd: c.usd, lack: Math.max(0, Math.round((c.usd - balance) * 100) / 100), cover: c.cover, stock: c.stock, current: Math.abs(rate - ceiling) < 1e-9 };
    }),
  };
}
