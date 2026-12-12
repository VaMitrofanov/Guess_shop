import type { Metadata } from "next";
import { Suspense, cache } from "react";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { adminGrantFor } from "@/lib/admin-grant";
import {
  buildCustomerNotices,
  customerOrderStatus,
  orderRecordLabel,
  paymentAttemptLabel,
  type CustomerOrderKind,
  type CustomerOrderTone,
} from "@/lib/customer-dashboard";
import Navbar from "@/components/navbar";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  Bell,
  CheckCircle2,
  ChevronRight,
  CircleUserRound,
  Clock,
  ExternalLink,
  Gamepad2,
  Gift,
  KeyRound,
  Link2,
  LogOut,
  Package,
  Radio,
  ReceiptText,
  Send,
  Shield,
  ShieldCheck,
  ShoppingCart,
  XCircle,
  Zap,
} from "lucide-react";
import { ContactEmailCard, TelegramBindCard } from "@/components/account/telegram-bind";
import ProfileProgress from "@/components/account/profile-progress";
import OrderTimeline from "@/components/account/order-timeline";
import PendingRingCard from "@/components/account/pending-ring-card";
import { latestPendingOrder } from "@/lib/client-path-view";
import SignOutAction from "@/components/auth/SignOutAction";
import EmailVerificationAction from "@/components/auth/EmailVerificationAction";
import styles from "./dashboard.module.css";
import CustomerRobloxProfileCard from "@/components/customer-roblox-profile";
import { loadCustomerRobloxProfile } from "@/lib/roblox-profile";
import { continueHref } from "@/lib/active-order";
import { listRobloxApiKeys } from "@/lib/roblox-api-key-store";
import { gamepassAutocreateEnabled } from "@/lib/gamepass-autocreate-flag";
import { CodesDashboard, ReferralCard, type DashboardCodeOrder } from "@/components/codes-dashboard";
import { giftLinksFor } from "@/lib/codes/gift-share";
import { buyersWord, ensureReferralCode, viewerCodeDiscount } from "@/lib/codes/referral";
import { claimReferralFromCookies } from "@/lib/codes/http";
import { offerExpired, payTokenFor } from "@/lib/codes/orders";
import ProfileHero, { type HeroBadge } from "@/components/account/profile-hero";
import { parseProfileStyle, type NameSources } from "@/lib/profile-style";
import { loadAvatarRenders } from "@/lib/roblox-avatar-renders";
import { avatar3dEnabled } from "@/lib/roblox-avatar-3d";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Личный кабинет | RobloxBank",
  description: "Заказы, бонусы, статусы оплаты и связанные способы входа RobloxBank.",
  robots: { index: false, follow: false },
};

type DashboardOrder = {
  id: string;
  displayId: string;
  /** Код заказа: у коридора — код с карточки WB, им же открывается инструкция. */
  wbCode: string;
  publicOrderId: string | null;
  kind: CustomerOrderKind;
  source: "SITE" | "WB" | "WB_DBS" | "DIRECT" | "AVITO" | "MANUAL";
  createdAt: Date;
  status: string;
  amountRobux: number;
  customer: string | null;
  /** Выкуплен — с этого момента робуксы у клиента в Pending (кольцо дней в ЛК). */
  completedAt: Date | null;
  amountKopecks: number | null;
  receiptEmail: string | null;
  payment: {
    status: string;
    amountKopecks: number;
    refundedAmountKopecks: number;
    finalizedAt: Date | null;
  } | null;
};

const TONE_ICON: Record<CustomerOrderTone, typeof Clock> = {
  waiting: Clock,
  progress: Zap,
  success: CheckCircle2,
  danger: XCircle,
  neutral: Radio,
};

function StatusBadge({ kind, status }: Pick<DashboardOrder, "kind" | "status">) {
  const meta = customerOrderStatus(kind, status);
  const Icon = TONE_ICON[meta.tone];
  return (
    <span className={`${styles.status} ${styles[`tone_${meta.tone}`]}`}>
      <Icon size={15} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

function formatDate(date: Date, withTime = false) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(new Date(date));
}

function formatKopecks(amountKopecks: number | null) {
  if (amountKopecks === null) return "—";
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(amountKopecks / 100)} ₽`;
}

function sourceLabel(source: DashboardOrder["source"]) {
  const labels: Record<DashboardOrder["source"], string> = {
    SITE: "Сайт",
    WB: "Wildberries",
    WB_DBS: "Wildberries (доставка)",
    DIRECT: "Прямой заказ",
    AVITO: "Avito",
    MANUAL: "Менеджер",
  };
  return labels[source];
}

function orderHref(order: DashboardOrder) {
  return order.publicOrderId ? `/payment/status?orderId=${encodeURIComponent(order.publicOrderId)}` : null;
}

/**
 * «Продолжить заказ» — ссылка, ведущая в СОБСТВЕННЫЙ коридор этого заказа.
 *
 * До 07.09.2026 у заказа в статусе «нужен геймпасс» здесь стояла ссылка
 * `/guide?source=site&flow=order&amount=…`. Это страница ПОКУПКИ: её кнопка
 * подтверждения уводит в `/checkout`. Покупатель `JS6NQB9`, уже оплативший
 * заказ на Wildberries, нажал в кабинете «Подробнее» и через три минуты имел
 * второй заказ на те же 500 R$ — в ожидании оплаты, навсегда. Правильный адрес
 * у заказа ровно один, и считает его `continueHref`.
 */
function resumeHref(order: DashboardOrder) {
  return continueHref({
    wbCode: order.wbCode,
    orderSource: order.source,
    publicOrderId: order.publicOrderId,
    robloxUsername: order.customer,
  });
}

// Профиль Roblox нужен и карточке, и блоку управления — один заход в базу на запрос.
const loadRobloxProfile = cache(loadCustomerRobloxProfile);

function nameFromIdentity(metadata: unknown): string | null {
  const name = metadata && typeof metadata === "object" ? (metadata as { name?: unknown }).name : null;
  const clean = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return clean || null;
}

/** 🪪 Карточка профиля (18.11.2026): настоящий персонаж Roblox, имя по выбору. */
async function ProfileHeroSection({
  userId,
  rawStyle,
  identityNames,
  stats,
  badges,
  isAdmin,
}: {
  userId: string;
  rawStyle: unknown;
  identityNames: { tg: string | null; vk: string | null };
  stats: { robux: number; orders: number; discount: number; bonus: number };
  badges: HeroBadge[];
  isAdmin: boolean;
}) {
  const payload = await loadRobloxProfile(userId);
  const profile = payload.profile;
  const renders = await loadAvatarRenders(profile?.id ?? null);
  const sources: NameSources = {
    roblox: profile ? { displayName: profile.displayName, username: profile.username } : null,
    tg: identityNames.tg,
    vk: identityNames.vk,
  };
  const createdYear = profile?.createdAt ? new Date(profile.createdAt).getFullYear() : null;
  return (
    <ProfileHero
      initialStyle={parseProfileStyle(rawStyle)}
      sources={sources}
      roblox={profile ? {
        username: profile.username,
        displayName: profile.displayName,
        createdYear: Number.isFinite(createdYear) ? createdYear : null,
        headshot: profile.avatarUrl,
        full: renders.full,
        bust: renders.bust,
      } : null}
      stats={stats}
      badges={badges}
      isAdmin={isAdmin}
      has3d={Boolean(profile) && avatar3dEnabled()}
    />
  );
}

async function RobloxManageSection({ userId, activeOrderHref }: { userId: string; activeOrderHref: string | null }) {
  // Одной волной: профиль и привязанные ключи независимы, а каждый заход в базу
  // с прод-хоста стоит ~200 мс.
  const [initial, keys] = await Promise.all([
    loadRobloxProfile(userId),
    listRobloxApiKeys(userId),
  ]);
  return (
    <CustomerRobloxProfileCard
      variant="manage"
      initial={initial}
      fallbackName=""
      bonusAmount={0}
      bonusCaption=""
      isAdmin={false}
      activeOrderHref={activeOrderHref}
      keys={keys.map((key) => ({
        id: key.id,
        username: key.robloxUsername,
        linkedAt: key.createdAt.toISOString(),
        lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
        createdPasses: key.createdPasses,
      }))}
      keyAutoEnabled={gamepassAutocreateEnabled()}
    />
  );
}

/** Шаг заказа для полосы ▰▰▱▱ — те же четыре, что в закрепе бота и `OrderTimeline`. */
function orderStep(status: string): number {
  if (["AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(status)) return 0;
  if (status === "AWAITING_GAMEPASS") return 1;
  if (["PENDING", "IN_PROGRESS", "ERROR"].includes(status)) return 2;
  if (status === "COMPLETED") return 3;
  return 0;
}

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const userId = (session.user as { id?: string }).id;
  if (!userId) redirect("/login");

  // 🎟 Привязка приглашения — до подсчёта скидки (новый аккаунт после входа по ссылке).
  await claimReferralFromCookies(userId);

  const [user, canonicalOrders, codeOrders, referralCode, codeDiscount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        contactEmail: true,
        name: true,
        role: true,
        createdAt: true,
        balance: true,
        bonusExpiresAt: true,
        profileStyle: true,
        identities: {
          orderBy: { verifiedAt: "asc" },
          // `subject` нужен, чтобы определить админа тем же правилом, что и гейт
          // админки: роль после A1 выводится из ADMIN_IDS, а не хранится в БД.
          // `metadata.name` — имя из Telegram/ВК для карточки профиля.
          select: { provider: true, subject: true, verifiedAt: true, metadata: true },
        },
      },
    }),
    prisma.wbOrder.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        wbCode: true,
        publicOrderId: true,
        createdAt: true,
        status: true,
        amount: true,
        robloxUsername: true,
        completedAt: true,
        orderSource: true,
        paymentAmountKopecks: true,
        receiptEmail: true,
        paymentAttempts: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            status: true,
            amountKopecks: true,
            refundedAmountKopecks: true,
            finalizedAt: true,
          },
        },
      },
    }),
    prisma.codeOrder.findMany({
      where: { creatorUserId: userId },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true, publicId: true, denomination: true, finalAmountKopecks: true, discountPercent: true,
        status: true, createdAt: true, offerExpiresAt: true, paidAt: true, emailSentAt: true,
        deliveryMode: true, giftTo: true, giftOpenTokenHash: true, giftOpenedAt: true, revealedAt: true,
      },
    }),
    ensureReferralCode(userId).catch(() => null),
    viewerCodeDiscount(userId),
  ]);
  if (!user) redirect("/login");

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru";
  // 🎁 Ссылки на подарки (при покупке и «Подарить» из кабинета, 19.11.2026).
  const giftLinks = await giftLinksFor(codeOrders).catch(() => new Map<string, string>());
  const dashboardCodes: DashboardCodeOrder[] = codeOrders.map((order) => ({
    publicId: order.publicId,
    denomination: order.denomination,
    finalAmountKopecks: order.finalAmountKopecks,
    discountPercent: order.discountPercent,
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    expired: offerExpired(order),
    payPath: order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING" ? `/pay/${payTokenFor(order.id)}` : null,
    emailSent: Boolean(order.emailSentAt),
    canEmail: order.deliveryMode === "GIFT" || Boolean(user.email && user.emailVerifiedAt),
    gift: order.deliveryMode === "GIFT" ? { to: order.giftTo } : null,
    revealed: Boolean(order.revealedAt),
    giftLink: giftLinks.get(order.id) ?? null,
    shared: order.deliveryMode !== "GIFT" && order.giftOpenTokenHash
      ? { to: order.giftTo, opened: Boolean(order.giftOpenedAt) }
      : null,
  }));
  const referral = referralCode && codeDiscount.progress ? {
    link: `${appUrl}/r/${referralCode}`,
    invitedCount: codeDiscount.invitedCount,
    percent: codeDiscount.percent,
    next: codeDiscount.progress.next,
    progress: codeDiscount.progress.progress,
    remainingWord: buyersWord(codeDiscount.progress.next?.remaining ?? 0),
  } : null;

  // U13: legacy-слой `Order` удалён (в проде 0 строк, роуты всегда отвечали
  // 401 из-за отсутствующих секретов). ЛК показывает только канонические заказы.
  const orders: DashboardOrder[] = [
    ...canonicalOrders.map((order) => ({
      id: order.id,
      displayId: order.publicOrderId ?? order.wbCode,
      wbCode: order.wbCode,
      publicOrderId: order.publicOrderId,
      kind: "canonical" as const,
      source: order.orderSource,
      createdAt: order.createdAt,
      status: order.status,
      amountRobux: order.amount,
      customer: order.robloxUsername,
      completedAt: order.completedAt,
      amountKopecks: order.paymentAmountKopecks,
      receiptEmail: order.receiptEmail,
      payment: order.paymentAttempts[0] ?? null,
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 50);

  const linkedProviders = user.identities.map((identity) => identity.provider);
  const identityNames = new Map(user.identities.map((identity) => [identity.provider, identity]));
  const bonusActive = user.balance > 0 && (!user.bonusExpiresAt || user.bonusExpiresAt > new Date());
  const bonusAmount = bonusActive ? user.balance : 0;
  const notices = buildCustomerNotices({
    orders: orders.map(({ id, kind, status, amountRobux, createdAt }) => ({ id, kind, status, amountRobux, createdAt })),
    balance: bonusActive ? user.balance : 0,
    bonusExpiresAt: user.bonusExpiresAt,
    linkedProviders,
  });
  const completedOrders = orders.filter((order) => customerOrderStatus(order.kind, order.status).completed);
  const issuedCodes = codeOrders.filter((order) => order.status === "ISSUED");
  const heroStats = {
    robux: completedOrders.reduce((sum, order) => sum + order.amountRobux, 0) + issuedCodes.reduce((sum, order) => sum + order.denomination, 0),
    orders: completedOrders.length + issuedCodes.length,
    discount: codeDiscount.percent ?? 0,
    bonus: bonusAmount,
  };
  const heroBadges: HeroBadge[] = [
    ...(heroStats.orders > 0 ? [{ id: "first", label: "Первый заказ", tone: "violet" as const }] : []),
    ...(codeDiscount.invitedCount > 0 ? [{ id: "friends", label: `Привёл друзей: ${codeDiscount.invitedCount}`, tone: "mint" as const }] : []),
    ...(issuedCodes.some((order) => order.deliveryMode === "GIFT") ? [{ id: "gift", label: "Дарил Robux", tone: "orange" as const }] : []),
    ...(heroStats.robux >= 10_000 ? [{ id: "10k", label: "10 000 R$ с нами", tone: "mint" as const }] : []),
    ...(codeDiscount.gift ? [{ id: "gift-from-us", label: `🎁 Подарок −${codeDiscount.gift.percent}%`, tone: "orange" as const }] : []),
  ];
  // The checkout API chooses the latest eligible account from the signed-in
  // user's projection. A generic link cannot accidentally prefill an unpaid
  // historical draft.
  const checkoutHref = "/checkout";
  const latestActive = orders.find((order) => customerOrderStatus(order.kind, order.status).active);
  // ⏳ Выкуплен за последние 30 дней — робуксы в Pending у Roblox: кольцо дней (13.12.2026).
  const latestPending = latestActive ? null : latestPendingOrder(orders);
  const latestActiveHref = latestActive ? resumeHref(latestActive) : null;

  // После A1 админа делает не `User.role`, а проверенная TG-личность из
  // ADMIN_IDS, поэтому ЛК обязан спрашивать то же правило, что и гейт админки.
  // Иначе выходит то, на что наткнулся владелец: человек — админ, но в кабинете
  // ни отметки роли, ни входа в Control Center, и вернуться туда можно только
  // угадав адрес `/admin`.
  const isAdmin = adminGrantFor({
    email: user.email,
    role: user.role,
    telegramSubjects: user.identities.filter((i) => i.provider === "TG").map((i) => i.subject),
  }) !== null;

  return (
    <main className={styles.page}>
      <Navbar />
      <div className={styles.shell}>
        <Suspense fallback={<div className={styles.heroSkeleton} aria-label="Загружаем профиль" />}>
          <ProfileHeroSection
            userId={user.id}
            rawStyle={user.profileStyle}
            identityNames={{ tg: nameFromIdentity(identityNames.get("TG")?.metadata), vk: nameFromIdentity(identityNames.get("VK")?.metadata) }}
            stats={heroStats}
            badges={heroBadges}
            isAdmin={isAdmin}
          />
        </Suspense>

        {/* 🎁 Подарочная скидка от нас (19.11.2026, `CodeDiscountGrant`): личные
            слова и −N% на один код. Видна, пока не потрачена оплатой. */}
        {codeDiscount.gift && (
          <section className={styles.giftCard} aria-label="Подарок от RobloxBank">
            <span className={styles.giftIcon} aria-hidden="true">🎁</span>
            <div className={styles.giftBody}>
              <span className={styles.giftKicker}>Подарок от нас</span>
              <strong className={styles.giftTitle}>−{codeDiscount.gift.percent}% на любой код Roblox</strong>
              {codeDiscount.gift.note && <p className={styles.giftNote}>{codeDiscount.gift.note}</p>}
              <span className={styles.giftMeta}>
                Один раз, любой номинал, без срока · {codeDiscount.giftApplied ? "уже в ценах кодов" : "сработает, когда будет выгоднее вашей скидки"} · спишется только после оплаты
              </span>
            </div>
            <Link href="/#codes" className={styles.giftCta}>Выбрать код</Link>
          </section>
        )}

        {latestActive && (() => {
          const step = orderStep(latestActive.status);
          const wb = latestActive.source === "WB" || latestActive.source === "WB_DBS";
          const labels = [wb ? "Код" : "Оплата", "Геймпасс", "Выкуп", "Pending у Roblox"];
          return (
            <section className={styles.activeCard} aria-label="Заказ в работе">
              <div className={styles.activeCardMain}>
                <span className={styles.activeKicker}>Заказ в работе · {sourceLabel(latestActive.source)}{latestActive.customer ? ` · на ник ${latestActive.customer}` : ""}</span>
                <strong className={styles.activeAmount}>{latestActive.amountRobux.toLocaleString("ru-RU")} R$</strong>
                <ol className={styles.activeStrip} aria-label={`Шаг ${step + 1} из 4`}>
                  {labels.map((label, i) => (
                    <li key={label} className={i < step ? styles.stripDone : i === step ? styles.stripNow : undefined}><i aria-hidden="true" /><span>{label}</span></li>
                  ))}
                </ol>
              </div>
              <div className={styles.activeCardSide}>
                <span className={styles.activeNext}>{customerOrderStatus(latestActive.kind, latestActive.status).label}</span>
                {latestActiveHref && <Link href={latestActiveHref} className={styles.activePrimary}>{step === 1 ? "Открыть инструкцию" : "Подробнее о заказе"} <ArrowRight size={17} /></Link>}
                <details className={styles.activeSteps}>
                  <summary>Все шаги</summary>
                  <OrderTimeline source={latestActive.source} status={latestActive.status} createdAt={latestActive.createdAt} />
                </details>
              </div>
            </section>
          );
        })()}

        {latestPending?.completedAt && (
          <PendingRingCard
            amount={latestPending.amountRobux}
            nick={latestPending.customer}
            completedAt={latestPending.completedAt}
            channel={linkedProviders.includes("TG") || !linkedProviders.includes("VK") ? "tg" : "vk"}
          />
        )}

        <nav className={styles.quickRow} aria-label="Быстрые действия">
          <Link href="/#codes"><KeyRound size={22} aria-hidden="true" /><span>Купить код</span></Link>
          <Link href="/#gift"><Gift size={22} aria-hidden="true" /><span>Подарить</span></Link>
          <Link href="/#calculator"><Gamepad2 size={22} aria-hidden="true" /><span>Геймпасс</span></Link>
          <a href="https://t.me/RobloxBank_PA" target="_blank" rel="noopener noreferrer"><Send size={22} aria-hidden="true" /><span>Поддержка</span></a>
        </nav>

        <div className={styles.dashboardGrid}>
          <div className={styles.mainColumn}>
            <CodesDashboard orders={dashboardCodes} />
            <section className={styles.sectionCard}>
              <div className={styles.sectionHead}>
                <div><span className={styles.kicker}>Центр событий</span><h2>Что сейчас важно</h2></div>
                <Bell size={23} aria-hidden="true" />
              </div>
              <div className={styles.noticeList}>
                {notices.map((notice) => {
                  const relatedOrder = notice.orderId ? orders.find((order) => order.id === notice.orderId) : null;
                  // Довести до конца можно только живой заказ; у отклонённого
                  // ссылка в инструкцию открывала бы квест по использованному коду.
                  const href = relatedOrder
                    ? (customerOrderStatus(relatedOrder.kind, relatedOrder.status).active
                        ? resumeHref(relatedOrder)
                        : orderHref(relatedOrder))
                    : notice.id === "identity" ? "#identity-settings" : null;
                  const NoticeIcon = notice.tone === "danger" ? XCircle : notice.tone === "waiting" ? Clock : notice.tone === "success" ? CheckCircle2 : Radio;
                  const content = <><span className={`${styles.noticeIcon} ${styles[`tone_${notice.tone}`]}`}><NoticeIcon size={18} /></span><span><strong>{notice.title}</strong><small>{notice.text}</small></span>{href && <ChevronRight size={18} className={styles.noticeArrow} />}</>;
                  return href ? <Link key={notice.id} href={href} className={styles.notice}>{content}</Link> : <div key={notice.id} className={styles.notice}>{content}</div>;
                })}
              </div>
            </section>

            <section className={styles.ordersSection}>
              <div className={styles.ordersHead}>
                <div><span className={styles.kicker}>Единая история</span><h2>Заказы</h2></div>
                <span>{orderRecordLabel(orders.length)}</span>
              </div>
              {orders.length === 0 ? (
                <div className={styles.empty}>
                  <span><Package size={28} /></span><h3>Сейф пока пуст</h3>
                  <p>Первый заказ и его статус появятся здесь сразу после оформления.</p>
                  <Link href={checkoutHref} className={styles.primary}>Купить Robux <ArrowRight size={18} /></Link>
                </div>
              ) : (
                <div className={styles.orderList}>
                  {orders.map((order) => {
                    const href = orderHref(order);
                    const hasPaymentDetails = order.kind === "canonical" && (order.receiptEmail || order.payment || order.amountKopecks !== null);
                    return (
                      <article key={`${order.kind}:${order.id}`} id={`order-${order.id}`} className={styles.orderCard}>
                        <div className={styles.orderMain}>
                          <div className={styles.orderTopline}>
                            <span>{sourceLabel(order.source)} · {order.displayId}</span>
                            <time dateTime={order.createdAt.toISOString()}>{formatDate(order.createdAt, true)}</time>
                          </div>
                          <div className={styles.orderBody}>
                            <div className={styles.orderAmount}><strong>{order.amountRobux.toLocaleString("ru-RU")} R$</strong><span>{order.customer ?? "Ник ещё не подтверждён"}</span></div>
                            <StatusBadge kind={order.kind} status={order.status} />
                          </div>
                          <div className={styles.orderMeta}>
                            {order.amountKopecks !== null && <span><ReceiptText size={15} /> {formatKopecks(order.amountKopecks)}</span>}
                            {href && <Link href={href}>Статус заказа <ExternalLink size={14} /></Link>}
                          </div>
                        </div>
                        {hasPaymentDetails && (
                          <details className={styles.receiptDetails}>
                            <summary><ReceiptText size={17} /> Платёж и данные для чека <ChevronRight size={16} /></summary>
                            <dl>
                              <div><dt>Сумма</dt><dd>{formatKopecks(order.payment?.amountKopecks ?? order.amountKopecks)}</dd></div>
                              <div><dt>Оплата</dt><dd>{paymentAttemptLabel(order.payment?.status ?? null)}</dd></div>
                              {order.receiptEmail && <div><dt>Email для чека</dt><dd>{order.receiptEmail}</dd></div>}
                              {!!order.payment?.refundedAmountKopecks && <div><dt>Возвращено</dt><dd>{formatKopecks(order.payment.refundedAmountKopecks)}</dd></div>}
                              {order.payment?.finalizedAt && <div><dt>Обновлено</dt><dd>{formatDate(order.payment.finalizedAt, true)}</dd></div>}
                            </dl>
                          </details>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <aside className={styles.sidebar}>
            {referral && <ReferralCard summary={referral} />}
            <Suspense fallback={null}>
              <RobloxManageSection userId={user.id} activeOrderHref={latestActiveHref} />
            </Suspense>

            <section id="identity-settings" className={styles.identityCard}>
              <div className={styles.sideHead}><span><Link2 size={18} /> Способы входа</span><ShieldCheck size={18} /></div>
              <p>Подтверждённые каналы возвращают в тот же профиль с заказами и бонусами.</p>
              <ProfileProgress tg={identityNames.has("TG")} vk={identityNames.has("VK")} mail={Boolean(user.emailVerifiedAt || user.contactEmail)} />
              <details className={styles.identityDetails}>
              <summary>Подробно</summary>
              <div className={styles.identityList}>
                {(["TG", "VK", "EMAIL"] as const).map((provider) => {
                  const identity = identityNames.get(provider);
                  const verified = provider === "EMAIL" ? Boolean(user.emailVerifiedAt) : Boolean(identity);
                  const label = provider === "TG" ? "Telegram" : provider === "VK" ? "ВКонтакте" : "Email";
                  return (
                    <div key={provider} className={verified ? styles.identityOn : styles.identityOff}>
                      <span>{provider === "TG" ? "TG" : provider === "VK" ? "VK" : "@"}</span>
                      <div><strong>{label}</strong><small>{verified ? `Подтверждён ${formatDate(provider === "EMAIL" ? user.emailVerifiedAt! : identity!.verifiedAt)}` : provider === "EMAIL" && user.email ? "Ожидает подтверждения" : "Не связан"}</small></div>
                      {verified ? <CheckCircle2 size={18} /> : <CircleUserRound size={18} />}
                    </div>
                  );
                })}
              </div>
              </details>
              {user.email && !user.emailVerifiedAt && <EmailVerificationAction />}
              {/* 🔗 Э1 (18.11.2026): одна ссылка в бота вместо трёх шагов через виджет. */}
              {!identityNames.has("TG") && !isAdmin && (
                <div className={styles.linkAction}>
                  <TelegramBindCard text="Одно нажатие — и Telegram-бот уже знает ваши заказы: статус будет приходить туда. Заказы и бонусы останутся в этом профиле." />
                </div>
              )}
              {!user.email && !isAdmin && <ContactEmailCard initial={user.contactEmail} />}
              {!identityNames.has("VK") && <p className={styles.identityHint}>VK ID можно использовать для входа; безопасная привязка появится после повторного подтверждения обоих профилей.</p>}
            </section>

            <nav className={styles.quickLinks} aria-label="Быстрые действия">
              <Link href={checkoutHref}><ShoppingCart size={18} /><span><strong>Новый заказ</strong><small>Аккаунт выберется автоматически</small></span><ChevronRight size={17} /></Link>
              <Link href="/guide?source=site&amount=1000"><Gamepad2 size={18} /><span><strong>Инструкция</strong><small>Создать геймпасс</small></span><ChevronRight size={17} /></Link>
              <a href="https://t.me/RobloxBank_PA" target="_blank" rel="noopener noreferrer"><Bell size={18} /><span><strong>Поддержка</strong><small>Живой менеджер</small></span><ExternalLink size={16} /></a>
              {isAdmin && (
                <Link href="/admin"><Shield size={18} /><span><strong>Админка</strong><small>Заказы, выкуп, журнал</small></span><ChevronRight size={17} /></Link>
              )}
              <SignOutAction><LogOut size={18} /><span><strong>Выйти</strong><small>Завершить сессию</small></span><ChevronRight size={17} /></SignOutAction>
            </nav>
          </aside>
        </div>
      </div>
    </main>
  );
}
