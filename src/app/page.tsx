import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Gamepad2, Gift, Headphones, KeyRound, LockKeyhole, Mail, WalletCards } from "lucide-react";
import Navbar from "@/components/navbar";
import Vault from "@/components/motion/vault";
import CorridorNotice from "@/components/corridor-notice";
import SiteMotion from "@/components/motion/site-motion";
import Footer from "@/components/footer";
import Calculator from "@/components/calculator";
import CodesStore from "@/components/codes-store";
import HeroPicks from "@/components/hero-picks";
import CodesInfo from "@/components/codes-info";
import GiftArt from "@/components/gift-art";
import { HeroProof, HeroPulse, ReviewsMarquee, WbReviewsLink } from "@/components/storefront-pulse";
import { storefrontPulseCached } from "@/lib/storefront-pulse";
import { CODE_DISCOUNT_TIERS, codePriceTable } from "@/lib/codes-pricing";
import { codesUsdRub } from "@/lib/codes/usd-rate";
import { codesInstantDelivery, codesUnavailableDenominations } from "@/lib/codes/fulfillment";
import { Garland, NewYearScene, Snowfall } from "@/components/new-year";
import { isNewYearSeason } from "@/lib/new-year";
import styles from "./storefront2.module.css";

// D11: canonical объявляется на самой странице, а не в корневом layout —
// метаданные layout наследуются всеми маршрутами, и «/» в корне заставил бы
// /login и /checkout выдавать себя за главную. Значение берётся от
// metadataBase, то есть от канонического хоста (apex).
export const metadata: Metadata = {
  alternates: { canonical: "/" },
  other: {
    "cryptoproc-verify": "cp_6a8f9d2c4e5b",
    "paydex-verification": "a82a26175b123ffa1bd7d6c44cdaea3b",
  },
};

// Тексты первого экрана зависят от серверного режима выдачи кодов
// (`CODES_BACKORDER`, рестарт без пересборки): страница рендерится на запрос,
// иначе «код за минуту» вшился бы в статику на момент сборки.
export const dynamic = "force-dynamic";

/** Самые ходовые номиналы — их видно на первом экране телефона. */
const HERO_PICKS = [500, 800, 1000];

/**
 * 🏠 Главная — витрина 2.0 (макет утверждён владельцем 14.11.2026,
 * docs/archive/storefront-2-plan.md). Главная мысль: маркетинг в сторону кодов.
 * Код — первым и крупно; геймпасс — вторым: «дешевле, но с ожиданием».
 * Сроков ожидания не называем нигде (правило 26.10.2026).
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ ny?: string }> }) {
  const instant = codesInstantDelivery();
  // Цены кодов идут за курсом доллара (20.11.2026): тот же расчёт, что в заказе.
  const usdRub = await codesUsdRub();
  const codePrices = codePriceTable(usdRub);
  // Номинал, которого нет в продаже, не зовёт ценой «от …» и стоит в витрине последним.
  const soldOut = [...codesUnavailableDenominations()];
  const minCodePrice = Math.min(...Object.entries(codePrices).filter(([pack]) => !soldOut.includes(Number(pack))).map(([, price]) => price));
  const heroPacks = HERO_PICKS.filter((pack) => !soldOut.includes(pack)).map((pack) => ({ denomination: pack, price: codePrices[pack] }));
  // Пульс (счётчик, лента выдач, отзывы WB) — готовый из кэша, без ожидания базы:
  // блок виден сразу вместе со страницей (16.11.2026). `null` — сразу после старта.
  const pulse = storefrontPulseCached();
  // 🎄 Новогоднее оформление: само с 1 декабря по 14 января (МСК), предпросмотр — `/?ny=1`.
  const preview = (await searchParams).ny;
  const previewVault = process.env.NODE_ENV === "development" && preview === "0";
  const ny = !previewVault && (preview === "1" || isNewYearSeason());
  const trust = [
    { icon: LockKeyhole, title: "Без пароля", text: "Пароль от Roblox не нужен" },
    instant
      ? { icon: KeyRound, title: "Код сразу", text: "Приходит после оплаты" }
      : { icon: Mail, title: "Код на почту", text: "Пришлём после оплаты" },
    { icon: WalletCards, title: "Картой или СБП", text: "Чек придёт на почту" },
    { icon: Headphones, title: "Поможем", text: "Живой человек в Telegram" },
  ];

  return (
    <main className={styles.page}>
      <Navbar />
      {/* 🎞 Подсветка раздела по якорю и появление блоков при прокрутке. */}
      <SiteMotion />

      {/* ── Первый экран: код — главный способ ─────────────────────────── */}
      <section className={`${styles.hero} ${ny ? styles.heroNY : ""}`}>
        {/* Снег — внутри первого экрана и под текстом: поверх он мешал читать. */}
        {ny && <><Snowfall /><div className={styles.garlandRow}><Garland /></div></>}
        {!ny && (
          <>
            <div className={styles.heroGlow} aria-hidden="true" />
            <Vault />
          </>
        )}
        <div className={styles.heroCopy}>
          <div className={styles.eyebrow}><span className={styles.statusDot} /> {ny ? "🎄 Новогодние коды Roblox" : "Коды активации Roblox"}</div>
          {ny ? (
            <h1 className={styles.title}>Robux <br className={styles.wideOnly} />под ёлку.<br /><span>Подарите открыткой.</span></h1>
          ) : instant ? (
            <h1 className={styles.title}>Robux <br className={styles.wideOnly} />за минуту.<br /><span>Без ожидания.</span></h1>
          ) : (
            <h1 className={styles.title}>Robux <br className={styles.wideOnly} />кодом.<br /><span>Без пароля.</span></h1>
          )}
          <p className={styles.lead}>
            {ny
              // Точный час обещаем, только когда код уходит сам: пока его выдаёт человек, ночью 31 декабря слово не сдержать.
              ? instant
                ? "Выберите номинал и напишите пару тёплых слов — открытка с кодом придёт точно к празднику, хоть 31 декабря в 23:55."
                : "Выберите номинал и напишите пару тёплых слов. После оплаты подготовим код и отправим открытку получателю."
              : instant
              ? "Код активации приходит сразу после оплаты — на почту или в кабинет."
              : "Оплатите — пришлём код активации на почту или в кабинет. Введёте его на roblox.com/redeem — Robux сразу на балансе."}
            <span className={styles.wideOnly}> Без пароля от Roblox.</span>
          </p>
          <HeroPicks packs={heroPacks} festive={ny} instant={instant} />
          <div className={styles.heroActions}>
            {ny ? (
              <>
                <a href="#gift" className={styles.buyCode}>
                  <b>🎁 Подарить открыткой</b>
                  <span>{instant ? "открытка в нужный день" : "код в новогодней открытке"} · от {minCodePrice} ₽</span>
                </a>
                <a href="#codes" className={styles.viaPass}>
                  <b>Купить код себе</b>
                  <span>{instant ? "сразу на баланс" : "придёт на почту"}</span>
                </a>
              </>
            ) : (
              <>
                <a href="#codes" className={styles.buyCode}>
                  <b>Купить код</b>
                  <span>{instant ? "сразу на баланс" : "придёт на почту"} · от {minCodePrice} ₽</span>
                </a>
                <a href="#calculator" className={styles.viaPass}>
                  <b>Через геймпасс</b>
                  <span>дешевле, но с ожиданием</span>
                </a>
              </>
            )}
          </div>
          <HeroProof initial={pulse} />
        </div>

        <div className={styles.heroSide}>
          {ny && <NewYearScene />}
          <HeroPulse initial={pulse} />
          {/* Код с карточки Wildberries. Обычный `<a>`: `?source=wb` обслуживает
              инструкция, клиентский переход Next туда не нужен. */}
          <a className={styles.wbCard} href="/guide?source=wb">
            <span>
              <b>Купили карточку на Wildberries?</b>
              <small>Введите код с карточки — платить второй раз не нужно</small>
            </span>
            <span className={styles.wbCardAction}>Ввести код</span>
          </a>
        </div>
      </section>

      {/* ── Полоса доверия: простыми словами ───────────────────────────── */}
      <section data-reveal data-section="trust" className={styles.trust} aria-label="Почему это безопасно">
        {trust.map(({ icon: Icon, title, text }) => (
          <div key={title} className={styles.trustItem}>
            <span className={styles.trustIcon}><Icon size={18} /></span>
            <span><b>{title}</b><small>{text}</small></span>
          </div>
        ))}
      </section>

      {/* ── Покупка: код первым и крупнее, геймпасс — вторым ───────────── */}
      <section data-section="codes" className={styles.buy}>
        <CodesStore instant={instant} festive={ny} usdRub={usdRub} soldOut={soldOut} />
        <div id="calculator" data-section="calculator" className={styles.passColumn}>
          <div className={styles.passHead}>
            <div className={styles.passTitle}>
              <span className={styles.passIcon} aria-hidden="true"><Gamepad2 size={24} strokeWidth={2.4} /></span>
              <div>
                <span className={styles.passTag}>Дешевле · с ожиданием</span>
                <b>Геймпасс</b>
              </div>
            </div>
            <Link href="/guide?source=site&amount=1000" className={styles.passGuide}>Как создать геймпасс →</Link>
          </div>
          <Calculator codePrices={codePrices} />
        </div>
        <CorridorNotice compact className={styles.wbNotice} />
      </section>

      {/* ── Сравнение: код рекомендован ────────────────────────────────── */}
      <section data-reveal data-section="compare" className={styles.compare} aria-labelledby="compare-title">
        <div className={styles.sectionHead}>
          <span className={styles.kicker}>Как выбрать</span>
          <h2 id="compare-title">Не хотите ждать? Берите код</h2>
        </div>
        <div className={styles.compareGrid}>
          <article className={`${styles.compareCard} ${styles.compareMain}`}>
            <span className={styles.recommend}>РЕКОМЕНДУЕМ</span>
            <span className={styles.compareKicker}>КОД АКТИВАЦИИ</span>
            <dl>
              <dt>Robux на балансе</dt><dd>Сразу после ввода кода</dd>
              <dt>Что сделать</dt><dd>Ввести код на roblox.com/redeem</dd>
              <dt>Подойдёт</dt><dd>Себе, в подарок, за ребёнка</dd>
            </dl>
            <a href="#codes" className={styles.compareCta}>Купить код <ArrowRight size={17} /></a>
          </article>
          <article className={styles.compareCard}>
            <span className={styles.compareKicker}>ГЕЙМПАСС</span>
            <dl>
              <dt>Robux на балансе</dt><dd>Не сразу — Roblox держит в ожидании</dd>
              <dt>Что сделать</dt><dd>Создать пасс по инструкции</dd>
              <dt>Подойдёт</dt><dd>Кто готов подождать ради цены</dd>
            </dl>
            <a href="#calculator" className={styles.compareAlt}>Через геймпасс</a>
          </article>
        </div>
      </section>

      {/* ── Отзывы с Wildberries ───────────────────────────────────────── */}
      <section data-reveal data-section="reviews" id="reviews" className={styles.reviews} aria-labelledby="reviews-title">
        <div className={styles.reviewsHead}>
          <div className={styles.sectionHead}>
            <span className={styles.kicker}>Отзывы покупателей с Wildberries</span>
            <h2 id="reviews-title">Пишут покупатели</h2>
          </div>
          <WbReviewsLink className={styles.reviewsLink} initial={pulse} />
        </div>
        <ReviewsMarquee initial={pulse} />
      </section>

      {/* ── Подарок ───────────────────────────────────────────────────── */}
      <section data-reveal data-section="gift" className={`${styles.giftPromo} ${ny ? styles.giftTwice : ""}`} aria-labelledby="gift-title">
        <div className={styles.giftCopy}>
          <span className={styles.kicker}>Подарок, который точно порадует</span>
          <h2 id="gift-title">Подарите Robux открыткой</h2>
          <p>Выберите номинал и открытку, напишите пару слов. Получатель откроет подарок по кнопке в письме и сразу введёт код. Можно отправить в день праздника.</p>
          <a href="#gift" className={styles.giftCta}><Gift size={18} /> Выбрать подарок</a>
        </div>
        <div className={styles.giftCards} aria-hidden="true">
          <div className={`${styles.giftCard} ${styles.giftBirthday}`}>
            <GiftArt theme="BIRTHDAY" className={styles.giftArt} />
            <span>С днём рождения!</span>
            <b>1 000<small>ROBUX</small></b>
          </div>
          <div className={`${styles.giftCard} ${styles.giftNewYear}`}>
            <GiftArt theme="NEW_YEAR" className={styles.giftArt} />
            <span>С Новым годом!</span>
            <b>800<small>ROBUX</small></b>
          </div>
        </div>
      </section>

      {/* ── Приглашения ───────────────────────────────────────────────── */}
      <section data-reveal data-section="invite" id="invite" className={styles.invite} aria-labelledby="invite-title">
        <div className={styles.inviteCopy}>
          <span className={styles.kicker}>Приглашайте друзей</span>
          <h2 id="invite-title">Скидка на коды растёт вместе с друзьями</h2>
          <p>1% — за регистрацию и подписку на наш канал. Друг купил код по вашей ссылке — он засчитан. Скидка остаётся навсегда — на сайте и в наших ботах.</p>
          <Link href="/dashboard#referral" className={styles.inviteCta}>Получить ссылку <ArrowRight size={17} /></Link>
        </div>
        <ol className={styles.tiers}>
          {CODE_DISCOUNT_TIERS.map((tier, index) => (
            <li key={tier.percent}>
              <b>{tier.percent}%</b>
              <span>{tier.invited === 0 ? "регистрация + канал" : `${tier.invited} ${tier.invited === 3 ? "друга" : "друзей"}`}</span>
              <i aria-hidden="true" style={{ height: `${24 + index * 18}px` }} />
            </li>
          ))}
        </ol>
      </section>

      <CodesInfo instant={instant} />

      <section data-reveal data-section="bottom" className={styles.bottomCta}>
        <div>
          <span className={styles.kicker}>Готовы?</span>
          <h2>{instant ? "Robux через минуту" : "Robux — кодом"}</h2>
        </div>
        <div className={styles.bottomActions}>
          <a href="#codes" className={styles.bottomPrimary}>Купить код <ArrowRight size={18} /></a>
          <a href="#calculator" className={styles.bottomSecondary}>или через геймпасс</a>
        </div>
      </section>

      <Footer />
    </main>
  );
}
