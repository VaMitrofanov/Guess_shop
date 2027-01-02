import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import Link from "next/link";
import FAQClient from "@/components/faq-client";
import { ArrowRight, Headphones } from "lucide-react";
import styles from "../public-sections.module.css";
import type { Metadata } from "next";
import { LEGAL_DETAILS } from "@/lib/legal-details";

export const metadata: Metadata = {
  title: "Помощь и частые вопросы — RobloxBank",
  description: "Ответы о покупке Robux через геймпасс, цене, сроках, статусе заказа и поддержке RobloxBank.",
  alternates: { canonical: "/faq" },
};

// Вопросы и ответы живут здесь, в коде: таблица в базе с формой в админке за всё
// время осталась пустой и убрана 28.12.2026. Поменялось правило — правим этот
// список в той же задаче. Только то, что работает на самом деле.
const FAQS = [
  {
    id: "faq-1",
    question: "Как купить Robux?",
    answer:
      "Укажите сумму в калькуляторе на главной, создайте в своей игре Roblox геймпасс на нужную цену, оформите заказ с игровым ником и оплатите. Пошаговая инструкция — на странице «Инструкция».",
  },
  {
    id: "faq-2",
    question: "Нужен ли пароль от аккаунта Roblox?",
    answer:
      "Нет. Мы никогда не запрашиваем пароль или доступ к аккаунту. Доставка идёт через геймпасс: вы создаёте геймпасс в своей игре, а наш бот его покупает — Robux зачисляются вам.",
  },
  {
    id: "faq-3",
    question: "Почему Robux приходят не сразу?",
    answer:
      "По правилам Roblox средства от продажи геймпасса зачисляются в статусе Pending. Если робуксы в Pending — с нашей стороны всё сделано, а когда перевести их на баланс, решает сам Roblox. Подробно, со схемой и проверкой за минуту — на странице robloxbank.ru/pending.",
  },
  {
    id: "faq-4",
    question: "Можно ли оплатить заказ на сайте?",
    answer:
      "Да. Платите картой или через СБП на странице банка: данные карты видит только он, нам они не передаются. Чек придёт на почту, которую вы укажете.",
  },
  {
    id: "faq-5",
    question: "Учтён ли налог Roblox в цене?",
    answer:
      "Да. Roblox удерживает комиссию с продажи геймпасса (30%). Цена в калькуляторе — финальная: комиссия платформы уже заложена в расчёт, скрытых доплат нет.",
  },
  {
    id: "faq-6",
    question: "Что если заказ не будет выполнен?",
    answer:
      "Обратитесь в поддержку с номером заказа. Условия отмены, замены и возврата уже опубликованы в публичной оферте на странице /legal/offer; заявление можно направить на email из раздела «Реквизиты и контакты».",
  },
  {
    id: "faq-7",
    question: "Как отследить статус заказа?",
    answer:
      "Сразу после оплаты открывается страница статуса заказа. Зачисление Robux можно проверить на странице транзакций в самом Roblox — сначала они появляются в статусе Pending, и дальше срок решает Roblox.",
  },
  {
    id: "faq-8",
    question: "Как связаться с поддержкой?",
    answer:
      `Напишите в Telegram @RobloxBank_PA или в сообщество VK. Поддержка работает ${LEGAL_DETAILS.supportHours}; ${LEGAL_DETAILS.supportSla.toLowerCase()}. Телефон и email опубликованы в разделе «Реквизиты и контакты».`,
  },
];

export default function FAQPage() {
  return (
    <main className={styles.page}>
      <Navbar />
      <div className={styles.shell}>
        <header className={styles.hero}>
          <div className={styles.heroCopy}><span className={styles.kicker}>Центр помощи RobloxBank</span><h1>Ответ рядом.<br /><span>Без мелкого шрифта.</span></h1><p>Собрали понятные ответы о цене, геймпассе, оплате, сроках и возврате. Самый частый вопрос уже открыт.</p></div>
          <div className={styles.seal}>?</div>
        </header>
        <div className={styles.sectionTop}><h2>Популярные вопросы</h2><p>Нажмите на вопрос, чтобы открыть ответ. Всё читается нормально даже с телефона.</p></div>
        <FAQClient initialFaqs={FAQS} />
        <section className={styles.cta}><div className={styles.ctaText}><Headphones size={30} /><h2>Нужен человек?</h2><p>Напишите менеджеру и приложите номер заказа или скрин проблемы.</p></div><Link href="https://t.me/RobloxBank_PA" className={styles.button}>Написать в Telegram <ArrowRight size={19} /></Link></section>
      </div>
      <Footer />
    </main>
  );
}
