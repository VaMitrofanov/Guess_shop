import { BadgeCheck, Star, UserRound } from "lucide-react";
import styles from "@/app/public-sections.module.css";
import type { StorefrontPulse } from "@/lib/storefront-pulse";

const day = (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Moscow" });

/** Карточки отзывов WB — готовый HTML, без кода в браузере. Все — 5★: такие отбирает бот (`WbReview.eligible`). */
export default function ReviewCards({ reviews }: { reviews: StorefrontPulse["reviews"] }) {
  return (
    <div className={styles.reviewGrid}>
      {reviews.map((review) => (
        <article key={review.id} className={styles.reviewCard}>
          <div className={styles.reviewTop}>
            <div className={styles.author}><i className={styles.avatar} aria-hidden="true"><UserRound size={22} /></i><span><strong>{review.name}</strong><span>{day(review.date)}</span></span></div>
            <div className={styles.stars} role="img" aria-label="5 из 5">{Array.from({ length: 5 }).map((_, index) => <Star key={index} size={16} fill="currentColor" />)}</div>
          </div>
          <p className={styles.reviewText}>«{review.text}»</p>
          <span className={styles.verified}><BadgeCheck size={18} /> Отзыв с Wildberries</span>
        </article>
      ))}
    </div>
  );
}
