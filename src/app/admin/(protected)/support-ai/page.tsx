import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { resolveAdminFromSession } from "@/lib/admin-access";
import styles from "@/components/admin/admin-shell.module.css";
import { BUYOUT_QUEUE_STATUSES } from "../../../../../bots/shared/order-status";
import { pendingScreens, quality, qualitySelect, supportSince } from "../../../../../bots/shared/support-quality";

export const dynamic = "force-dynamic";

const channels = { wb_chat: "Чат WB", tg_pa: "Поддержка PA", tg_bot: "Бот Telegram", vk_bot: "ВКонтакте" };
const panel = { background: "var(--admin-panel)", border: "1px solid var(--admin-line)", borderRadius: 18, padding: 20 };
const muted = { color: "var(--admin-muted)", fontSize: 14 };
const percent = (n: number, total: number) => total ? (100*n/total).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "%" : "—";

export default async function SupportPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  if (!await resolveAdminFromSession()) redirect("/admin/login");
  const days = (await searchParams).days === "1" ? 1 : 7;
  const [rows, daily, partial] = await Promise.all([
    prisma.aiSupportLog.findMany({
      where: { mode: "on", createdAt: { gte: supportSince(days) } },
      select: qualitySelect, orderBy: { createdAt: "asc" },
    }),
    prisma.$queryRaw<Array<{ batch: { day: string; checked: number; added: number; progress: number; rejected: number; rolledBack?: boolean } | null }>>`
      SELECT metadata::jsonb->'daily'->0 AS batch FROM "WbSyncCursor" WHERE stream='ai-examples'`,
    prisma.wbOrder.findMany({
      where: { status: { in: BUYOUT_QUEUE_STATUSES }, heldAt: null, isTest: false,
        splitGamepasses: { some: { purchasedAt: { not: null } } } },
      select: { wbCode: true, splitGamepasses: { select: { purchasedAt: true } } }, take: 30, orderBy: { updatedAt: "asc" },
    }),
  ]);
  const screens = pendingScreens(rows);
  const batch = daily[0]?.batch;
  const all = quality(rows);
  const cards = [
    ["Без передачи", percent(all.self, all.chats), `${all.self} из ${all.chats} диалогов`],
    ["Ответы ИИ", all.replies, `Передано специалисту · ${all.handoffs}`],
    ["Повторные передачи", all.duplicate, "По тому же заказу в чате за сутки"],
    ["Повторные вопросы", percent(all.repeats, all.chats), `Диалогов с повтором · ${all.repeats}`],
  ];
  return <div className={styles.page}>
    <header className={styles.pageHeader}><div>
      <span className={styles.eyebrow}>Поддержка · Контроль качества</span><h1>ИИ-воркер</h1>
      <p>Последние {days === 1 ? "24 часа" : "7 дней"} · только рабочие чаты</p>
    </div>
    <nav style={{ display: "flex", gap: 8 }}>{[1,7].map(n =>
      <Link key={n} href={`/admin/support-ai?days=${n}`} aria-current={days === n ? "page" : undefined}
        style={{ padding: "9px 15px", borderRadius: 12, background: days === n ? "#6142b6" : "var(--admin-panel)" }}>
        {n === 1 ? "24 часа" : "7 дней"}
      </Link>)}</nav></header>
    <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(210px,100%),1fr))", gap: 12 }}>
      {cards.map(([title, value, note]) => <div key={title} style={panel}>
        <div>{title}</div><strong style={{ display: "block", fontSize: 32, margin: "8px 0", color: "#b6a6ff" }}>{value}</strong>
        <div style={muted}>{note}</div></div>)}
    </section>
    <section style={{ ...panel, marginTop: 16, overflowX: "auto" }}>
      <h2>По каналам</h2>
      <table style={{ width: "100%", minWidth: 495, textAlign: "right", borderSpacing: "0 14px" }}>
        <thead style={muted}><tr><th style={{ textAlign: "left" }}>Канал</th><th>Диалоги</th><th>Без передачи</th><th>Передачи</th><th>Повторные</th></tr></thead>
        <tbody>{Object.entries(channels).map(([key,name]) => {
          const stat = quality(rows.filter(r => r.channel === key));
          return <tr key={key}><td style={{ textAlign: "left" }}>{name}</td><td>{stat.chats}</td>
            <td>{percent(stat.self, stat.chats)}</td><td>{stat.handoffs}</td><td>{stat.duplicate}</td></tr>;
        })}</tbody>
      </table>
      <p style={muted}>Диалог объединяет сообщения одного покупателя по заказу в одном канале. Отсутствие передачи не подтверждает решение вопроса. Повтор вопроса считаем по совпадению текста за сутки.</p>
    </section>
    <section style={{ ...panel, marginTop: 16 }}>
      <h2>Проверить по заказу</h2>
      {partial.map(o => <p key={o.wbCode}><Link style={{ color: "var(--admin-blue)" }} href={`/admin/orders?q=${o.wbCode}`}>{o.wbCode}</Link>
        {" · "}{o.splitGamepasses.filter(p => p.purchasedAt).length} из {o.splitGamepasses.length} частей · {o.splitGamepasses.every(p => p.purchasedAt) ? "подтвердить выкуп" : "проверить остаток"}</p>)}
      {screens.length > 0 && <p style={muted}>Скриншот передан более 20 минут назад без следующего ответа ИИ. Проверьте, ответил ли оператор.</p>}
      {screens.slice(-15).map(r => <p key={r.channel + r.peerKey + r.orderCode}><Link style={{ color: "var(--admin-blue)" }} href={`/admin/orders?slice=ALL&q=${r.orderCode}`}>{r.orderCode}</Link> · {channels[r.channel as keyof typeof channels]}</p>)}
      {!partial.length && !screens.length && <p style={muted}>Нет заказов с отмеченными частями или скриншотами для проверки.</p>}
    </section>
    <section style={{ ...panel, marginTop: 16 }}>
      <h2>Проверка ответов</h2>
      <p>Упоминания сроков для проверки · {all.timing}　Ошибки доставки в журнале · {all.failed}　Пропущено по решению ИИ · {all.ignored}</p>
      <p style={muted}>Упоминание срока может относиться к правилам товара. Пропуски включают благодарности и короткие подтверждения.</p>
      <h2 style={{ marginTop: 18 }}>Ежедневное обучение</h2>
      {batch ? <p>{batch.day} · заказов с переходом к выкупу после ответа {batch.progress} · проверено {batch.checked} · отклонено {batch.rejected} · {batch.rolledBack ? "изменения отменены" : `добавлено ${batch.added}`}</p>
        : <p style={muted}>Первый разбор запланирован после 07:00 МСК.</p>}
    </section>
  </div>;
}
