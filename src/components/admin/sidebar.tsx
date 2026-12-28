"use client";

import GlobalOrderSearch from "@/components/admin/global-order-search";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  Ellipsis,
  ExternalLink,
  Handshake,
  Link2,
  BarChart3,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Shield,
  ShieldAlert,
  ShoppingBasket,
  ShoppingCart,
  Smartphone,
  Truck,
  Users,
  Server,
  X,
  Zap,
} from "lucide-react";
import { signOut } from "next-auth/react";
import { cn } from "@/lib/utils";
import styles from "./admin-shell.module.css";
import { SECTION_COLORS } from "@/lib/section-colors";

const PRIMARY_NAV = [
  { href: "/admin", icon: LayoutDashboard, label: "Главная" },
  { href: "/admin/orders", icon: ShoppingCart, label: "Заказы" },
  { href: "/admin/buyout", icon: ShoppingBasket, label: "Выкуп" },
  { href: "/admin/rbxruby", icon: Zap, label: "Автовыкуп", color: SECTION_COLORS.rbxruby.accent },
];

const SECONDARY_NAV = [
  { href: "/admin/risks", icon: ShieldAlert, label: "Риски" },
  { href: "/admin/wildberries/delivery", icon: Truck, label: "Доставка WB" },
  { href: "/admin/support-ai", icon: Bot, label: "ИИ-воркер" },
  { href: "/admin/system", icon: Server, label: "Система" },
  { href: "/admin/partners/anton", icon: Handshake, label: "Антон" },
  { href: "/admin/activity", icon: Activity, label: "Журнал" },
  { href: "/admin/users", icon: Users, label: "Пользователи" },
  { href: "/admin/merge", icon: Link2, label: "Склейка" },
  { href: "/admin/visitors", icon: BarChart3, label: "Посетители" },
  { href: "/admin/reviews", icon: MessageSquare, label: "Отзывы" },
  { href: "/admin/faq", icon: HelpCircle, label: "FAQ" },
];

const NAV = [PRIMARY_NAV[0], PRIMARY_NAV[1], PRIMARY_NAV[3], SECONDARY_NAV[1], SECONDARY_NAV[2], PRIMARY_NAV[2], SECONDARY_NAV[0], ...SECONDARY_NAV.slice(3)];

function isActive(pathname: string, href: string) {
  return pathname === href || (href !== "/admin" && pathname.startsWith(href));
}

export default function AdminSidebar({ user }: { user: { name?: string | null; via?: "telegram" | "break-glass" } }) {
  const pathname = usePathname();
  const [extra, setExtra] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /* Свежие единицы и открытые возвраты — счётчик у пункта «Риски» (`countFreshSignals`). */
  const [risksOpen, setRisksOpen] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => fetch("/api/admin/risks?count=1", { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (alive && d) setRisksOpen(Number(d.fresh) || 0); })
      .catch(() => {});
    void load();
    const timer = window.setInterval(load, 60_000);
    window.addEventListener("admin:risks-changed", load);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("admin:risks-changed", load); };
  }, []);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const current = NAV.find((item) => isActive(pathname, item.href));
  const initials = (user.name ?? "Admin")
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  useEffect(() => {
    if (!moreOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [moreOpen]);

  function closeMore() {
    setMoreOpen(false);
    moreButtonRef.current?.focus();
  }

  return (
    <>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <div className={styles.brandMark}><Shield size={18} /></div>
          <div><strong>RobloxBank</strong></div>
        </div>
        <GlobalOrderSearch className={styles.searchButton} />
        <div className={styles.sectionLabel}>Рабочее пространство</div>
        <nav className={styles.nav} aria-label="Разделы админки">
          {NAV.map(({ href, icon: Icon, label, ...rest }, index) => {
            if (index >= 5 && !extra && !isActive(pathname,href)) return null;
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(styles.navLink, active && styles.navLinkActive)}
              >
                <Icon aria-hidden="true" style={"color" in rest && rest.color ? { color: rest.color as string } : undefined} />
                {label}
                {href === "/admin/risks" && risksOpen > 0 && (
                  <span className={styles.navBadge} aria-label={`новых: ${risksOpen}`}>{risksOpen > 99 ? "99+" : risksOpen}</span>
                )}
              </Link>
            );
          })}
          <button type="button" className={styles.navLink} aria-expanded={extra} onClick={()=>setExtra(v=>!v)}><Ellipsis size={17}/>{extra ? "Свернуть" : "Ещё разделы"}{!extra && risksOpen>0 && pathname !== "/admin/risks" && <span className={styles.navBadge}>{risksOpen}</span>}</button>
        </nav>
        <div className={styles.navSpacer} />
        <section className={styles.ecosystem}>

          <Link href="/twa" target="_blank"><Smartphone size={13} /> Открыть TWA <ExternalLink size={11} /></Link>
        </section>
        <div className={styles.profile}>
          <strong>{user.name ?? "Admin"}</strong>
          <small>{user.via === "break-glass" ? "Запасной вход" : "Вход через Telegram"}</small>
          <button onClick={() => signOut({ callbackUrl: "/admin/login" })}>
            <LogOut size={15} /> Выйти
          </button>
        </div>
      </aside>

      <header className={styles.mobileTopbar}>
        <div className={styles.mobileBrandMark}><Shield aria-hidden="true" /></div>
        <div className={styles.mobileTitle}>
          <span>{current?.label ?? "Control Center"}</span>
          <small><i /> Production</small>
        </div>
        <button
          type="button"
          className={styles.mobileAccount}
          onClick={() => setMoreOpen(true)}
          aria-label="Открыть меню профиля"
        >
          {initials}
        </button>
      </header>

      <nav className={styles.mobileBottomNav} aria-label="Основная навигация">
        {PRIMARY_NAV.map(({ href, icon: Icon, label, ...rest }) => {
          const active = isActive(pathname, href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(styles.mobileBottomLink, active && styles.mobileBottomLinkActive)}
            >
              <Icon aria-hidden="true" style={"color" in rest && rest.color ? { color: rest.color as string } : undefined} />
              <span>{href === "/admin/rbxruby" ? "Авто" : label}</span>
            </Link>
          );
        })}
        <button
          ref={moreButtonRef}
          type="button"
          className={cn(
            styles.mobileBottomLink,
            SECONDARY_NAV.some((item) => isActive(pathname, item.href)) && styles.mobileBottomLinkActive,
          )}
          onClick={() => setMoreOpen(true)}
          aria-expanded={moreOpen}
          aria-controls="admin-more-menu"
        >
          <Ellipsis aria-hidden="true" />
          <span>Ещё</span>
        </button>
      </nav>

      {moreOpen && (
        <div className={styles.mobileMoreBackdrop} onMouseDown={(event) => event.target === event.currentTarget && closeMore()}>
          <section id="admin-more-menu" className={styles.mobileMoreSheet} role="dialog" aria-modal="true" aria-labelledby="admin-more-title">
            <div className={styles.mobileMoreHandle} />
            <div className={styles.mobileMoreHeader}>
              <div><span id="admin-more-title">Все разделы</span><small>{user.name ?? "Admin"}</small></div>
              <button ref={closeButtonRef} type="button" onClick={closeMore} aria-label="Закрыть меню"><X /></button>
            </div>
            <nav className={styles.mobileMoreGrid} aria-label="Дополнительные разделы">
              {SECONDARY_NAV.map(({ href, icon: Icon, label, ...rest }) => {
                const active = isActive(pathname, href);
                return (
                  <Link
                    key={href}
                    href={href}
                    onClick={() => setMoreOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cn(styles.mobileMoreLink, active && styles.mobileMoreLinkActive)}
                  >
                    <Icon aria-hidden="true" style={"color" in rest && rest.color ? { color: rest.color as string } : undefined} />
                    <span>{label}</span>
                  </Link>
                );
              })}
              <Link className={styles.mobileMoreLink} href="/twa" target="_blank" onClick={() => setMoreOpen(false)}>
                <Smartphone aria-hidden="true" /><span>TWA</span>
              </Link>
            </nav>
            <button className={styles.mobileSignOut} onClick={() => signOut({ callbackUrl: "/admin/login" })}>
              <LogOut aria-hidden="true" /> Выйти из админки
            </button>
          </section>
        </div>
      )}
    </>
  );
}
