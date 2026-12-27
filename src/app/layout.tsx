import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Press_Start_2P, Unbounded } from "next/font/google";
import "./globals.css";
import SessionProvider from "@/components/session-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { SiteObservability } from "@/components/site-observability";
import VKAuthCallback from "@/components/auth/VKAuthCallback";
import TelegramLoginResume from "@/components/auth/telegram-login-resume";
import { THEME_BOOT_SCRIPT } from "@/lib/theme-boot";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

// Моно и «пиксельный» шрифты нужны в паре мест (инструкция, помощник
// подключения, админка) — без предзагрузки (16.11.2026): иначе каждая страница
// на мобильном интернете сначала тянула их вместе с основными и позже рисовала
// первый экран. Где они используются, браузер подгрузит их сам.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

const pressStart = Press_Start_2P({
  variable: "--font-pixel",
  weight: "400",
  subsets: ["latin", "cyrillic"],
  preload: false,
});

const unbounded = Unbounded({
  variable: "--font-display",
  weight: ["600", "700"],
  subsets: ["latin", "cyrillic"],
});

export const metadata: Metadata = {
  // Absolute base for OG/canonical URLs and the auto-generated opengraph-image.
  // Without it, relative asset URLs (og:image) don't resolve and link previews
  // come up blank.
  metadataBase: new URL("https://robloxbank.ru"),
  title: "Roblox Bank — купить Robux за рубли",
  description: "Коды Robux: ввели на сайте Roblox — и они на балансе. Без пароля, оплата картой или СБП, подарок открыткой, геймпасс — дешевле.",
  keywords: ["купить робуксы", "robux за рубли", "roblox bank", "робуксы дешево", "код роблокс", "подарочная карта roblox"],
  // Яндекс.Вебмастер (15.11.2026): подтверждение и файлом public/yandex_bf0d3da6d4e6e62e.html, и мета-тегом.
  verification: { yandex: "bf0d3da6d4e6e62e" },
  openGraph: {
    title: "Roblox Bank — купить Robux за рубли",
    description: "Коды Robux — сразу на баланс, без пароля от Roblox. Картой или СБП, можно в подарок открыткой.",
    url: "https://robloxbank.ru",
    siteName: "Roblox Bank",
    locale: "ru_RU",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Roblox Bank — купить Robux за рубли",
    description: "Коды Robux — сразу на баланс, без пароля от Roblox. Картой или СБП, можно в подарок открыткой.",
  },
};

// Keep form actions visible when iOS/Android or an embedded TG/VK browser
// opens the software keyboard. `viewportFit: cover` also makes the safe-area
// env variables available to the route CSS on notched devices.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0912" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ru"
      className={`${geistSans.variable} ${geistMono.variable} ${pressStart.variable} ${unbounded.variable} h-full antialiased`}
      // Boot-скрипт ниже намеренно правит `<html>` до гидратации: ставит
      // `data-theme`, `data-theme-mode` и `color-scheme`. React считал это
      // расхождением сервера и клиента и писал предупреждение о гидратации на
      // КАЖДОЙ странице — из-за постоянного шума настоящие рассинхроны терялись
      // (именно поэтому инцидент с CSP 28.07 заметили поздно). Подавляем ровно
      // здесь: атрибуты этого узла ставит скрипт, всё остальное дерево
      // проверяется как обычно.
      suppressHydrationWarning
    >
      <head>
        {/* D3: ставит data-theme до первой отрисовки, иначе на тёмном телефоне
            первый кадр приходит в светлой теме и потом скачком перекрашивается.
            Разрешён в CSP по sha256-хешу (next-security.ts), не unsafe-inline. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeProvider>
          <SessionProvider>
            <SiteObservability />
            {/* Возврат из VK ID приходит на корень сайта. Если окно осталось
                одно, довести вход больше некому — компонент делает это сам.
                На страницах без параметров возврата не рендерит ничего. */}
            <VKAuthCallback />
            {/* Вход через Telegram: вкладка, которая ждёт «✅ Да, войти», входит сама. */}
            <TelegramLoginResume />
            {children}
          </SessionProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
