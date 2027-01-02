import Link from "next/link";
import { ArrowRight, MessageCircleMore } from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import ReviewCards from "@/components/review-cards";
import { floorTens } from "@/lib/floor-tens";
import { storefrontPulse } from "@/lib/storefront-pulse";
import styles from "../public-sections.module.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Отзывы клиентов — RobloxBank",
  description: "Свежие отзывы покупателей RobloxBank с Wildberries.",
  alternates: { canonical: "/reviews" },
};

export const dynamic = "force-dynamic";
export const revalidate = 0;
const VK_COMMUNITY = "https://vk.ru/bankroblox";

/**
 * Отзывы те же, что на главной: настоящие, с Wildberries (`WbReview`, их раз в
 * час обновляет бот). До 28.12.2026 страница читала отдельную таблицу, которую
 * никто не заполнял, и месяцами обещала «отзывы скоро появятся».
 *
 * Правило витрины: среднего балла не показываем, на странице — отобранные 5★,
 * и об этом сказано прямо, со ссылкой на все отзывы.
 */
export default async function ReviewsPage() {
  const pulse = await storefrontPulse().catch((error) => {
    console.error("[reviews] отзывы WB не прочитались:", error);
    return null;
  });
  const reviews = pulse?.reviews ?? [];
  const total = floorTens(pulse?.reviewsTotal ?? 0);
  const allReviewsUrl = pulse?.wbReviewsUrl ?? VK_COMMUNITY;

  return (
    <main className={styles.page}>
      <Navbar />
      <div className={styles.shell}>
        <header className={styles.hero}>
          <div className={styles.heroCopy}><span className={styles.kicker}>Отзывы клиентов</span><h1>Люди открыли сейф.<br /><span>Вот что они говорят.</span></h1><p>Здесь свежие отзывы на 5★ с Wildberries. Все остальные, и хорошие, и плохие, — на странице товара.</p></div>
          {total >= 20 ? <div className={styles.rating}><span>Больше</span><strong>{total.toLocaleString("ru-RU")}</strong><span>отзывов на Wildberries</span></div> : <div className={styles.seal}>R$</div>}
        </header>

        <div className={styles.sectionTop}><h2>Без рекламного шума</h2><p>Короткие реальные истории — о скорости, понятной инструкции и результате.</p></div>
        {reviews.length > 0 ? <ReviewCards reviews={reviews} /> : <div className={styles.empty}><MessageCircleMore size={42} /><h2>Отзывы сейчас не загрузились</h2><p>Обновите страницу через минуту или посмотрите их в сообществе VK.</p><Link href={VK_COMMUNITY} target="_blank" rel="noopener noreferrer" className={styles.button}>Открыть отзывы в VK <ArrowRight size={19} /></Link></div>}

        <section className={styles.cta}><div className={styles.ctaText}><h2>Хотите увидеть все?</h2><p>Там же можно оставить свой: честный отзыв помогает другим.</p></div><Link href={allReviewsUrl} target="_blank" rel="noopener noreferrer" className={styles.button}>Все отзывы <ArrowRight size={19} /></Link></section>
      </div>
      <Footer />
    </main>
  );
}
