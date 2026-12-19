import { TimerRing } from "@/components/wait-ring";
import { ROBUX_SURVEY_LINKS } from "@/lib/bot-links";
import { robuxWaitText } from "../../../bots/shared/robux-wait";
import { daysSince } from "@/lib/client-path-view";
import css from "./pending-ring-card.module.css";

/**
 * ⏳ «Робуксы у вас — в Pending» в личном кабинете (13.12.2026, холст пути
 * клиента, этап 10 — утверждено владельцем).
 *
 * То же кольцо, что в TWA и в боте. В кольце — сколько дней ПРОШЛО с выкупа, а
 * не сколько осталось: срок Pending мы не называем, о нём — только утверждённый
 * текст `robuxWaitText`. Кнопки те же, что в боте: «на месте» ведёт к отзыву,
 * «не вижу» — к проверке скрина (диплинки `ROBUX_SURVEY_LINKS`).
 */
const plural = (n: number) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? "день" : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "дня" : "дней";
};

export default function PendingRingCard({ amount, nick, completedAt, channel }: {
  amount: number;
  nick: string | null;
  completedAt: Date;
  channel: "tg" | "vk";
}) {
  const days = daysSince(completedAt);
  const ringText = days === 0 ? "сегодня" : `${days} дн`;
  const label = days === 0 ? "выкуплено сегодня" : `в Pending ${days} ${plural(days)}`;
  return (
    <section className={css.card} aria-label="Робуксы в Pending">
      <TimerRing share={100} text={ringText} color="#45d6aa" size={84} fontSize={days === 0 ? 15 : 20} label={label} />
      <div className={css.body}>
        <span className={css.kicker}>Выкуплено · {amount.toLocaleString("ru-RU")} R${nick ? ` · ${nick}` : ""}</span>
        <strong className={css.title}>Робуксы у вас на аккаунте</strong>
        <p className={css.text}>{robuxWaitText("vy")}</p>
        <p className={css.where}>
          Где посмотреть:{" "}
          <a href="https://www.roblox.com/transactions" target="_blank" rel="noopener noreferrer">roblox.com/transactions</a>
          {" "}→ строка <b>Pending Robux</b> (в браузере — в приложении её нет).
        </p>
        <div className={css.actions}>
          <a className={css.primary} href={ROBUX_SURVEY_LINKS.got[channel]} target="_blank" rel="noopener noreferrer">Робуксы на месте</a>
          <a className={css.secondary} href={ROBUX_SURVEY_LINKS.low[channel]} target="_blank" rel="noopener noreferrer">Не вижу робуксы</a>
        </div>
      </div>
    </section>
  );
}
