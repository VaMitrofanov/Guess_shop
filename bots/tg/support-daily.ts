import { db } from "../shared/db";
import { updateCursorJson } from "../shared/cursor-json";
import { exampleWorthKeeping, EXAMPLES_STREAM, keyOf, mergeExamples, pickExamples, type OperatorExample } from "../shared/support-ai-learn";
import { candidateFor, caseId, quality, qualitySelect } from "../shared/support-quality";
import { mskDay } from "../shared/notice-stats";
import { ORDER_STATUS_EVENT } from "../shared/order-status";

type Batch = { day: string; added: number; progress: number; checked: number; rejected: number; audit: ReturnType<typeof quality>; rolledBack?: boolean };
type Library = { items?: OperatorExample[]; blocked?: string[]; daily?: Batch[] };

export async function dailySupport(now = new Date()) {
  const day = mskDay(new Date(now.getTime() - 86400000));
  const start = new Date(day + "T00:00:00+03:00");
  const end = new Date(start.getTime() + 86400000);
  const logs = await db.aiSupportLog.findMany({
    where: { createdAt: { gte: start, lt: end }, mode: "on" }, select: qualitySelect, orderBy: { createdAt: "asc" },
  });
  const codes = [...new Set(logs.flatMap(r => r.orderCode ? [r.orderCode] : []))];
  const events = codes.length ? await db.orderEvent.findMany({
    where: { type: ORDER_STATUS_EVENT, order: { wbCode: { in: codes }, isTest: false }, createdAt: { gte: start, lt: now } },
    select: { order: { select: { wbCode: true } }, createdAt: true, payload: true },
  }) : [];
  const success = logs.filter(r => r.action === "reply" && r.orderCode && events.some(e =>
    e.order.wbCode === r.orderCode && e.createdAt > r.createdAt && +e.createdAt - +r.createdAt < 6 * 3600000 &&
    (e.payload as { to?: string } | null)?.to === "PENDING") &&
    !logs.some(l => caseId(l) === caseId(r) && l.createdAt >= r.createdAt && l.action === "escalate"));
  const batch: Batch = { day, audit: quality(logs), progress: new Set(success.map(r => r.orderCode)).size, added: 0, checked: 0, rejected: 0 };
  await updateCursorJson<Library>(db, EXAMPLES_STREAM, m => {
    if (!m.items?.length || m.daily?.some(b => b.day === day)) return;
    const blocked = new Set(m.blocked ?? []);
    const used = new Set(m.items.map(x => keyOf(x.question)));
    const add: OperatorExample[] = [];
    const operators = m.items.filter(x => x.at >= start.toISOString() && x.at < end.toISOString() && !x.gold);
    for (const row of [...success, ...operators]) {
      const candidate = candidateFor(row.question);
      if (!candidate || used.has(keyOf(candidate.question))) continue;
      batch.checked++;
      const { question, answer, expected } = candidate;
      const ex = { question, answer, channel: row.channel, at: now.toISOString(), by: "daily:" + day, gold: true };
      // Для ответа оператора без события успеха требуем совпадения с проверяемым шагом.
      if (blocked.has(keyOf(question)) || !exampleWorthKeeping(question, answer, row.channel) ||
        !row.answer?.toLowerCase().includes(expected.toLowerCase()) || m.items.length + add.length >= 4000 ||
        !pickExamples([ex, ...add, ...m.items.filter(x => x.gold)], row.question, row.channel, 3).includes(ex)) {
        batch.rejected++; continue;
      }
      used.add(keyOf(question));
      add.push(ex);
    }
    batch.added = add.length;
    if (add.length) m.items = mergeExamples(m.items, add);
    m.daily = [batch, ...(m.daily ?? [])].slice(0, 30);
  });
}

export async function rollbackSupport(day: string) {
  let count = 0;
  await updateCursorJson<Library>(db, EXAMPLES_STREAM, m => {
    const batch = m.daily?.find(x => x.day === day);
    if (!batch || batch.rolledBack || !m.items) return;
    const removed = m.items.filter(x => x.by === "daily:" + day);
    count = removed.length;
    m.items = m.items.filter(x => x.by !== "daily:" + day);
    m.blocked = [...new Set([...(m.blocked ?? []), ...removed.map(x => keyOf(x.question))])];
    batch.rolledBack = true;
  });
  return count;
}

export function startDailySupport() {
  let done = "", busy = false;
  async function tick() {
    const now = new Date();
    if (busy || done === mskDay(now) || new Date(+now + 3 * 3600000).getUTCHours() < 7) return;
    busy = true;
    try { await dailySupport(now); done = mskDay(now); }
    catch (e) { console.warn("[support-daily]", e instanceof Error ? e.message : "failed"); }
    finally { busy = false; }
  }
  setInterval(() => void tick(), 30 * 60000);
  void tick();
}
