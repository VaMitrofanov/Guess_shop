"use client";
import "./workspace.css";
import { Ellipsis, Layers } from "lucide-react";
import { useState, useEffect, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import BottomNav, { type QuickAction } from "./BottomNav";
import { RbxrubyDockTwa, RbxrubyScreen } from "./RbxrubyTwa";
import { Search as SearchIcon } from "lucide-react";
import { ToastHost } from "./Toast";
import { C } from "./theme";
import { haptic } from "./haptics";
import type { WbDeliveryFocus } from "./screens/WbDeliveryScreen";

const Dashboard       = dynamic(() => import("./screens/Dashboard"),      { ssr: false, loading: () => <ScreenSkeleton /> });
const OrdersScreen    = dynamic(() => import("./screens/OrdersScreen"),   { ssr: false, loading: () => <ScreenSkeleton /> });
const WbScreen        = dynamic(() => import("./screens/WbScreen"),       { ssr: false, loading: () => <ScreenSkeleton /> });
const WbDeliveryScreen = dynamic(() => import("./screens/WbDeliveryScreen"), { ssr: false, loading: () => <ScreenSkeleton /> });
const AccountScreen   = dynamic(() => import("./screens/BossrobuxScreen"), { ssr: false, loading: () => <ScreenSkeleton /> });
const SettingsScreen  = dynamic(() => import("./screens/SettingsScreen"), { ssr: false, loading: () => <ScreenSkeleton /> });
const SystemScreen    = dynamic(() => import("./screens/SystemScreen"),   { ssr: false, loading: () => <ScreenSkeleton /> });
const EconomicsScreen = dynamic(() => import("./screens/EconomicsScreen"), { ssr: false, loading: () => <ScreenSkeleton /> });

function ScreenSkeleton() {
  return (
    <div style={{ padding: "32px 16px", color: C.textSecondary, fontSize: 14, textAlign: "center" }}>
      Загружаем экран…
    </div>
  );
}

declare global {
  interface Window {
    __tgHash?: string;
    Telegram?: {
      WebApp?: {
        ready: () => void;
        expand: () => void;
        initData: string;
        initDataUnsafe: {
          user?: { id: number; first_name?: string; username?: string };
          start_param?: string;
        };
        colorScheme: "dark" | "light";
        themeParams: Record<string, string>;
        platform?: string;
        setHeaderColor?: (color: string) => void;
        setBackgroundColor?: (color: string) => void;
        setBottomBarColor?: (color: string) => void;
        /** Bot API 8.0: развернуть мини-апп на весь экран. */
        requestFullscreen?: () => void;
        isFullscreen?: boolean;
        /** Bot API 7.7: свайп вниз больше не сворачивает/закрывает мини-апп. */
        disableVerticalSwipes?: () => void;
        isVersionAtLeast?: (version: string) => boolean;
        close: () => void;
        BackButton?: {
          show: () => void;
          hide: () => void;
          onClick: (callback: () => void) => void;
          offClick: (callback: () => void) => void;
        };
      };
    };
  }
}

/** Команда экрану «Заказы» — от «＋» и поиска в шапке. */
export type OrdersCommand =
  | { kind: "create"; mode: "manual" | "direct" }
  | { kind: "tab"; tab: string }
  | { kind: "query"; query: string }
  | { kind: "export" }
  | { kind: "focus-search" };

type Screen = "dashboard" | "orders" | "wb" | "delivery" | "account" | "settings" | "system" | "economics" | "risks" | "rbxruby";

const SCREEN_TITLES: Record<Screen, string> = {
  dashboard:  "Сегодня",
  orders:     "Заказы",
  wb:         "Wildberries",
  delivery:   "Доставка WB",
  rbxruby:    "Автовыкуп",
  account:    "Антон",
  settings:   "Настройки",
  system:     "Система",
  economics:  "Экономика",
  risks:      "Риски",
};

// Drill-down screens reachable from a parent tab (not in the bottom nav).
// The title bar shows a back chevron to the parent instead of the date.
const SCREEN_PARENT: Partial<Record<Screen, Screen>> = {
  system: "settings",
};

/** Код заказа, с которым открыли TWA: `?q=` (web_app-кнопка в личке),
 *  `tgWebAppStartParam` в адресе или `start_param` (ссылка `?startapp=` из беседы). */
function launchOrderQuery(): string {
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const raw =
    search.get("q") ||
    search.get("tgWebAppStartParam") ||
    hash.get("tgWebAppStartParam") ||
    window.Telegram?.WebApp?.initDataUnsafe?.start_param ||
    "";
  return raw.trim();
}

export default function TwaApp() {
  const [auth,               setAuth]               = useState<"loading" | "ok" | "error">("loading");
  const [token,              setToken]              = useState<string | null>(null);
  const [screen,             setScreen]             = useState<Screen>(() => {
    if (typeof window === "undefined") return "dashboard";
    return launchOrderQuery() ? "orders" : "dashboard";
  });
  const [debugMsg,           setDebugMsg]           = useState("");
  const [ordersBadge,        setOrdersBadge]        = useState(0);
  const [dbsBadge,            setDbsBadge]            = useState(0);
  const [risksBadge,          setRisksBadge]          = useState(0);
  /* Шапка экрана сжимается, когда лента заказов ушла с верха (событие шлёт
     OrdersScreen): дата и крупный заголовок не съедают экран при работе. */
  const [moreOpen, setMoreOpen] = useState(false);
  const [compactTitle, setCompactTitle] = useState(false);
  useEffect(() => {
    const onCompact = (event: Event) => setCompactTitle(Boolean((event as CustomEvent<boolean>).detail));
    window.addEventListener("twa:compact-title", onCompact);
    return () => window.removeEventListener("twa:compact-title", onCompact);
  }, []);
  // Pre-focus the Orders search when launched via admin notification deep-link.
  // Accepts either ?q=... in the URL (works with InlineKeyboardButton.web_app
  // URLs) or Telegram's start_param (works with Direct Link Apps via startapp).
  const [orderQueryPreload,  setOrderQueryPreload]  = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return launchOrderQuery();
  });
  /* Кнопка «Открыть заказ» в беседе — ссылка `t.me/<бот>?startapp=<код>`.
     `telegram-web-app.js` грузится afterInteractive, то есть ПОСЛЕ первого
     рендера: initializer выше `Telegram.WebApp` ещё не видит, и код терялся —
     открывалась главная (16.11.2026). Адрес обычно уже несёт
     `tgWebAppStartParam`; если нет — дожидаемся скрипта и докидываем код сами.
     Экраны рисуются только после входа, так что «Заказы» ещё не смонтированы. */
  useEffect(() => {
    if (orderQueryPreload) return;
    let stopped = false;
    const deadline = Date.now() + 4000;
    const poll = () => {
      if (stopped) return;
      const code = launchOrderQuery();
      if (code) { setOrderQueryPreload(code); setScreen("orders"); return; }
      if (!window.Telegram?.WebApp && Date.now() < deadline) window.setTimeout(poll, 60);
    };
    poll();
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Ф2: виджет «Ошибки» дашборда «Свои» открывает Заказы сразу на вкладке ERROR.
  const [ordersTabPreload,   setOrdersTabPreload]   = useState<string>("");
  // «Новый заказ» на главной раньше вёл на вкладку NEW (лента заказов, ждущих
  // ссылку) — экран менялся, ничего не происходило. Теперь тот же тап открывает
  // форму создания, которая уже живёт в Заказах.
  const [orderEditId, setOrderEditId] = useState<string>();
  const [ordersCreatePreload, setOrdersCreatePreload] = useState<"manual" | "direct" | null>(null);
  const [wbTabPreload,       setWbTabPreload]       = useState<"analytics" | "reviews" | "codes">("analytics");
  const [ordersExportPreload, setOrdersExportPreload] = useState(false);
  const [ordersFocusPreload,  setOrdersFocusPreload]  = useState(false);
  const [deliveryFocusPreload, setDeliveryFocusPreload] = useState<WbDeliveryFocus | null>(null);
  // Заказ DBS, найденный из общего поиска в «Заказах», открывается на своём
  // экране с тем же запросом — иначе его пришлось бы вводить второй раз.
  const [deliveryQueryPreload, setDeliveryQueryPreload] = useState<string>("");

  useEffect(() => {
    let cancelled = false;

    function extractInitDataFromHash(hash: string): string {
      if (!hash || !hash.includes("tgWebAppData")) return "";
      const params = new URLSearchParams(hash.replace(/^#/, ""));
      return params.get("tgWebAppData") ?? "";
    }

    async function waitForInitData(maxMs = 3000): Promise<string> {
      const deadline = Date.now() + maxMs;
      while (Date.now() < deadline) {
        const id = window.Telegram?.WebApp?.initData;
        if (id) return id;
        await new Promise(r => setTimeout(r, 50));
      }
      return "";
    }

    async function doAuth(payload: Record<string, unknown>, opts: { quiet?: boolean } = {}): Promise<boolean> {
      // platform (ios/android/macos/tdesktop…) — для серверного лога
      // [twa-auth]: инструментирование риска #1 (наличие initData).
      payload.platform = window.Telegram?.WebApp?.platform ?? "unknown";
      const res = await fetch("/api/twa/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (opts.quiet) return false;
        if (!cancelled) {
          setDebugMsg(`HTTP ${res.status}: ${body.error ?? "unknown"}`);
          setAuth("error");
        }
        return false;
      }
      const data = await res.json();
      localStorage.setItem("twa_token", data.token);
      if (cancelled) return true;
      setToken(data.token);
      setAuth("ok");
      window.Telegram?.WebApp?.ready();
      window.Telegram?.WebApp?.expand();
      return true;
    }

    (async () => {
      // Signal Telegram that the app is ready — on some iOS versions this
      // triggers the native side to populate initData/initDataUnsafe.
      window.Telegram?.WebApp?.ready();
      window.Telegram?.WebApp?.expand();

      const stored = localStorage.getItem("twa_token");

      if (stored) {
        const r = await fetch("/api/twa/ping", { headers: { Authorization: `Bearer ${stored}` } }).catch(() => null);
        if (cancelled) return;
        if (r?.ok) {
          // U1: TTL сокращён до 2 ч, ping тихо продлевает пропуск при работе.
          const body = await r.json().catch(() => null);
          const fresh = typeof body?.token === "string" ? body.token : stored;
          if (fresh !== stored) localStorage.setItem("twa_token", fresh);
          setToken(fresh);
          setAuth("ok");
          return;
        }
        localStorage.removeItem("twa_token");
      }

      // Fast path: initData already populated.
      //
      // U1: ветки с `initDataUnsafe.user.id` и `?uid=` убраны — они посылали
      // серверу неподписанный Telegram ID, а он не секретен. Запасной путь
      // теперь один: подписанный ботом `?k=` (см. bots/tg/admin/menu.ts).
      const initDataEarly = window.Telegram?.WebApp?.initData;
      if (initDataEarly) {
        doAuth({ initData: initDataEarly });
        return;
      }

      // Подписанная ботом ссылка `?k=` — такой же пропуск, как initData. Раньше её
      // пробовали ПОСЛЕ трёхсекундного ожидания initData, и на iOS 9.6+ (где
      // initData не приходит) каждый холодный запуск стоял 3 с на заглушках.
      const earlyLinkToken = new URLSearchParams(window.location.search).get("k");
      // Протухшая ссылка не должна ломать вход, который дал бы initData:
      // при отказе идём обычным путём.
      if (earlyLinkToken && await doAuth({ linkToken: earlyLinkToken }, { quiet: true }).catch(() => false)) return;
      if (cancelled) return;

      // Poll — SDK may still be hydrating after async beforeInteractive load.
      const initData = await waitForInitData();
      if (cancelled) return;

      if (initData) {
        doAuth({ initData });
        return;
      }

      // Fallback: parse the hash captured by the inline script in layout.tsx
      // before Next.js async script loading had a chance to run.
      const earlyHash = window.__tgHash ?? "";
      const hashInitData = extractInitDataFromHash(earlyHash) || extractInitDataFromHash(location.hash);
      if (hashInitData) {
        doAuth({ initData: hashInitData });
        return;
      }

      // Fallback: iOS Telegram v9.6+ omits tgWebAppData from the hash
      // entirely. Бот подписывает токен запуска и кладёт его в web_app-ссылку
      // как `?k=` — знание публичного Telegram ID больше не даёт входа.
      const linkToken = new URLSearchParams(window.location.search).get("k");
      if (linkToken) {
        doAuth({ linkToken });
        return;
      }

      if (!cancelled) {
        const sdk = window.Telegram?.WebApp;
        setDebugMsg(
          `SDK:${sdk ? "ok" : "no"} initData:"${sdk?.initData ?? ""}" ` +
          `unsafe:${JSON.stringify(sdk?.initDataUnsafe?.user ?? null)} ` +
          `hash:${earlyHash ? earlyHash.slice(0, 80) + "…" : "(empty)"}`
        );
        setAuth("error");
      }
    })();

    return () => { cancelled = true; };
  }, []);

  // ready()+expand() гарантированно после реальной загрузки SDK: путь с
  // сохранённым токеном раньше их пропускал, и на iOS Telegram viewport мог
  // остаться неразвёрнутым (нижний бар за пределами видимой области).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const deadline = Date.now() + 6000;
      while (!cancelled && Date.now() < deadline) {
        const wa = window.Telegram?.WebApp;
        if (wa) {
          // Keep Telegram's native chrome and the WebView underlay aligned
          // with the TWA canvas during keyboard and sheet transitions. Color
          // methods are isolated because older SDK versions may reject one of
          // them; ready/expand must still run in that case.
          try { wa.setHeaderColor?.(C.bg); } catch { /* unsupported SDK */ }
          try { wa.setBackgroundColor?.(C.bg); } catch { /* unsupported SDK */ }
          try { wa.setBottomBarColor?.(C.bg); } catch { /* unsupported SDK */ }
          try { wa.ready(); wa.expand(); } catch { /* SDK ещё гидрируется */ }
          /* Свайп вниз внутри шторки заказа — это «свернуть шторку», а Telegram
             забирал его себе и сворачивал весь мини-апп (21.10). */
          try { if (wa.isVersionAtLeast?.("7.7")) wa.disableVerticalSwipes?.(); } catch { /* старый клиент */ }
          /* Полный экран — только на телефоне: на компьютере Telegram развернул
             бы окно поверх всего рабочего стола. Отступы сверху берут
             `--tg-safe-area-inset-top` и `--tg-content-safe-area-inset-top`. */
          const mobile = ["ios", "android", "android_x"].includes(wa.platform ?? "");
          try { if (mobile && wa.isVersionAtLeast?.("8.0") && !wa.isFullscreen) wa.requestFullscreen?.(); } catch { /* старый клиент */ }
          return;
        }
        await new Promise(r => setTimeout(r, 100));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Fetch urgent orders count for badge after auth.
  // Uses the lightweight /urgent-count endpoint (single COUNT on indexed
  // status column) instead of the full Orders pipeline.
  const refreshBadge = useCallback(() => {
    if (!token) return;
    fetch("/api/twa/orders/urgent-count", { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setOrdersBadge(d.count ?? 0); })
      .catch(() => {});
    fetch("/api/twa/wb-delivery/active-count", { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setDbsBadge(d.count ?? 0); })
      .catch(() => {});
    fetch("/api/twa/risks?count=1", { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setRisksBadge(d.orders ?? d.open ?? 0); })
      .catch(() => {});
  }, [token]);

  useEffect(() => {
    if (auth !== "ok" || !token) return;
    refreshBadge();
    const iv = setInterval(refreshBadge, 30_000);
    return () => clearInterval(iv);
  }, [auth, token, refreshBadge]);

  // Заказ из RBXRUBY (лента, «в работе», заказы площадки) — открыть его карточку (29.11.2026).
  const ordersCommandRef = useRef<(d: OrdersCommand) => void>(() => {});
  useEffect(() => {
    const onOpen = (e: Event) => {
      const code = (e as CustomEvent<{ code?: string }>).detail?.code;
      if (code) ordersCommandRef.current({ kind: "query", query: code });
    };
    window.addEventListener("twa:open-order", onOpen);
    return () => window.removeEventListener("twa:open-order", onOpen);
  }, []);

  if (auth === "loading") {
    // Skeleton matches the post-auth chrome (title bar + content + bottom nav)
    // so the visual transition to the real Orders screen is a fade-in,
    // not a layout pop. Cuts perceived load time even when the JWT verify
    // takes its usual ~150 ms.
    return (
      <div className="twa-root twa-liquid-root twa-loading-shell" style={{
        display: "flex", flexDirection: "column",
        background: C.bg, color: C.textPrimary,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      }}>
        <div className="twa-liquid-titlebar">
          <div style={{ width: 118, height: 24, borderRadius: 7, background: C.elevated }} />
          <div style={{ width: 74, height: 12, borderRadius: 5, background: C.elevated, marginTop: 5 }} />
        </div>
        <div style={{ flex: 1, padding: "16px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
          {[0, 1, 2, 3].map(i => (
            <div key={i} style={{
              height: 96, borderRadius: 20, background: C.card,
              boxShadow: "0 1px 0 rgba(255,255,255,0.04) inset",
              opacity: 0.7 - i * 0.12,
            }} />
          ))}
        </div>
      </div>
    );
  }

  if (auth === "error") {
    return (
      <div className="twa-root twa-liquid-root" style={{ display: "flex", alignItems: "center", justifyContent: "center", background: C.bg, color: C.red, padding: 24 }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 36, marginBottom: 12 }}>🔒</div>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Доступ запрещён</div>
          <div style={{ color: "#8e8e93", fontSize: 14 }}>Открывайте из Telegram-бота</div>
          {debugMsg && <div style={{ color: "#ff9f0a", fontSize: 14, marginTop: 12, fontFamily: "monospace" }}>{debugMsg}</div>}
        </div>
      </div>
    );
  }

  const sp = { token: token! };

  /* «＋» и 🔍 в шапке. Если «Заказы» уже открыты, команда уходит событием —
     экран не пересоздаётся и не теряет ленту; иначе — через preload при
     монтировании. */
  function ordersCommand(detail: OrdersCommand) {
    if (screen === "orders") {
      window.dispatchEvent(new CustomEvent("twa:orders-command", { detail }));
      return;
    }
    if (detail.kind === "create") setOrdersCreatePreload(detail.mode);
    if (detail.kind === "tab") setOrdersTabPreload(detail.tab);
    if (detail.kind === "query") setOrderQueryPreload(detail.query);
    if (detail.kind === "export") setOrdersExportPreload(true);
    if (detail.kind === "focus-search") setOrdersFocusPreload(true);
    setScreen("orders");
  }
  ordersCommandRef.current = ordersCommand;
  function runQuick(action: QuickAction) {
    switch (action.kind) {
      case "create": ordersCommand({ kind: "create", mode: action.mode }); break;
      case "buyout": ordersCommand({ kind: "tab", tab: "BUYOUT" }); break;
      case "search": ordersCommand({ kind: "focus-search" }); break;
      case "export": ordersCommand({ kind: "export" }); break;
      case "open":   ordersCommand({ kind: "query", query: action.code }); break;
      case "codes":  setWbTabPreload("codes"); setScreen("wb"); break;
    }
  }

  return (
    <div className="twa-root twa-liquid-root rb-app" data-screen={screen} style={{
      display: "flex", flexDirection: "column",
      background: C.bg,
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      color: C.textPrimary,
    }}>
      <header className="rb-header">
        <button type="button" aria-label="Сегодня" onClick={()=>{setMoreOpen(false);setScreen("dashboard");}}><Layers size={19}/>RobloxBank</button>
        <button type="button" aria-label="Разделы" aria-expanded={moreOpen} onClick={()=>setMoreOpen(v=>!v)}><Ellipsis size={21}/></button>
      </header>
      {/* Title bar — doubles as a context zone: back chevron on drill-down
          screens, date otherwise. */}
      <div className={`twa-liquid-titlebar${compactTitle ? " is-compact" : ""}`}>
        {/* Поиск — с любого экрана: одна кнопка в шапке, ищет в «Заказах». */}
        <button
          type="button"
          className="twa-title-search twa-press-sm"
          aria-label="Поиск заказа или покупателя"
          onClick={() => { haptic.select(); ordersCommand({ kind: "focus-search" }); }}
        >
          <SearchIcon size={19} />
        </button>
        {(() => {
          const parent = SCREEN_PARENT[screen];
          if (parent) {
            return (
              <>
                <button
                  className="twa-press-sm"
                  onClick={() => { haptic.select(); setScreen(parent); }}
                  style={{
                    background: "none", border: "none", padding: 0, cursor: "pointer",
                    display: "flex", alignItems: "center", gap: 3,
                    color: C.accent, fontSize: 14, fontWeight: 500, marginBottom: 2,
                    fontFamily: "inherit",
                  }}
                >
                  <span style={{ fontSize: 19, lineHeight: 1, marginTop: -1 }}>‹</span>
                  {SCREEN_TITLES[parent]}
                </button>
                <div className="twa-liquid-title">{SCREEN_TITLES[screen]}</div>
              </>
            );
          }
          return (
            <>
              <div style={{ fontSize: 14, color: C.textSecondary, marginBottom: 1 }}>
                {new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}
              </div>
              <div className="twa-liquid-title">{SCREEN_TITLES[screen]}</div>
            </>
          );
        })()}
      </div>

      {/* Content */}
      <div className="twa-liquid-content" style={{ flex: 1, overflowY: "auto", WebkitOverflowScrolling: "touch" }}>
        {screen === "dashboard"  && <Dashboard      {...sp}
          onAuto={() => setScreen("rbxruby")}
          onOpenOrders={(query, tab, editId) => { setOrderEditId(editId); setOrderQueryPreload(query ?? ""); setOrdersTabPreload(tab ?? ""); setScreen("orders"); }}
          onOpenInbox={() => { setWbTabPreload("reviews"); setScreen("wb"); }}
          onOpenDelivery={(focus) => { setDeliveryFocusPreload(focus ?? null); setDeliveryQueryPreload(""); setScreen("delivery"); }}
          onCreateOrder={(mode) => { setOrdersCreatePreload(mode); setScreen("orders"); }}
        />}
        {screen === "orders"     && <OrdersScreen   {...sp} onActionDone={refreshBadge} initialEditId={orderEditId} initialQuery={orderQueryPreload} initialTab={ordersTabPreload} initialCreate={ordersCreatePreload} initialExport={ordersExportPreload} initialFocusSearch={ordersFocusPreload} onInitialQueryConsumed={() => { setOrderEditId(undefined); setOrderQueryPreload(""); setOrdersTabPreload(""); setOrdersCreatePreload(null); setOrdersExportPreload(false); setOrdersFocusPreload(false); }} onOpenDelivery={(q) => { setDeliveryQueryPreload(q); setDeliveryFocusPreload(null); setScreen("delivery"); }} />}
        {screen === "wb"         && <WbScreen       key={wbTabPreload} {...sp} initialTab={wbTabPreload} />}
        {screen === "delivery"   && <WbDeliveryScreen {...sp} initialFocus={deliveryFocusPreload} initialQuery={deliveryQueryPreload} />}
        {screen === "rbxruby"    && <RbxrubyScreen {...sp} />}
        {screen === "account"    && <AccountScreen  {...sp} onOpenErrors={() => { setOrdersTabPreload("ERROR"); setScreen("orders"); }} />}
        {screen === "settings"   && <SettingsScreen  {...sp} onNavigate={(s) => setScreen(s as Screen)} />}
        {screen === "system"     && <SystemScreen    {...sp} />}
        {screen === "economics"  && <EconomicsScreen {...sp} />}
      </div>

      {screen !== "rbxruby" && <RbxrubyDockTwa token={token!} />}
      <BottomNav moreOpen={moreOpen} setMoreOpen={setMoreOpen} active={screen} onChange={(next) => {
        // «Риски» с 19.11.2026 — срез «Разобрать» в «Заказах».
        if (next === "risks") { setOrderQueryPreload(""); setOrdersTabPreload("SIGNALS"); setScreen("orders"); return; }
        setScreen(next);
      }} ordersBadge={ordersBadge} dbsBadge={dbsBadge} risksBadge={risksBadge} onQuick={runQuick} />
      <ToastHost />
    </div>
  );
}
