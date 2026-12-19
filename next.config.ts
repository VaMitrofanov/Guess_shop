import type { NextConfig } from "next";
import { securityHeaders } from "./next-security";

const nextConfig: NextConfig = {
  // ──────────────────────────────────────────────────────────────────────────
  // Vercel-agnostic standalone build:
  // produces .next/standalone with a self-contained server.js. Works for
  // Coolify/Docker/PM2 on Ubuntu VPS without changes.
  // ──────────────────────────────────────────────────────────────────────────
  output: "standalone",
  // Импорт XLSX читает буфер. Пусть Node загружает ExcelJS напрямую, чтобы
  // Turbopack не требовал опциональный AWS SDK для чтения архивов из S3.
  serverExternalPackages: ["exceljs"],
  poweredByHeader: false,
  headers: securityHeaders,

  // ──────────────────────────────────────────────────────────────────────────
  // Production hardening for the 4 GB / 2-core deploy host (Coolify on
  // Ubuntu 22.04, Moscow). Each line below is here to either shrink the
  // build memory footprint or shave bytes off the client bundle.
  // ──────────────────────────────────────────────────────────────────────────

  // No source maps in the production browser bundle. They double the size of
  // every chunk on disk and push memory pressure during webpack emit. We can
  // still attach Sentry maps later via an explicit upload step if needed.
  productionBrowserSourceMaps: false,

  // Built-in gzip on the Node server. Saves CPU on Nginx/Coolify proxy in
  // front and is essentially free on Node.
  compress: true,

  // Strip console.* in production except errors/warns. Frees ~5–15% of bundle
  // bytes on a chatty client and removes noisy logs from prod DevTools.
  compiler: {
    removeConsole: { exclude: ["error", "warn"] },
  },

  // ──────────────────────────────────────────────────────────────────────────
  // Tree-shake lucide-react and framer-motion at import time.
  // Default behaviour: `import { X } from "lucide-react"` pulls the full icon
  // index module → dev-server is fine, but webpack production build still has
  // to walk it, costing memory + bytes.
  // modularizeImports rewrites the import to a per-icon entrypoint, so each
  // icon becomes its own minimal module. Saves ~80–120 KB on the guide page
  // alone, where ~25 icons are in use.
  // ──────────────────────────────────────────────────────────────────────────
  modularizeImports: {
    "lucide-react": {
      transform: "lucide-react/dist/esm/icons/{{ kebabCase member }}",
      preventFullImport: true,
    },
  },

  // Keep remote image output bounded to WebP and cache it for 24 hours. Roblox
  // avatars are proxied through this endpoint instead of fragile CDN hotlinks.
  images: {
    formats: ["image/webp"],
    minimumCacheTTL: 60 * 60 * 24, // 24h — Robux store assets rarely change
    remotePatterns: [
      { protocol: "https", hostname: "tr.rbxcdn.com", pathname: "/**" },
      { protocol: "https", hostname: "www.roblox.com", pathname: "/asset-thumbnail/**" },
    ],
  },

  // ──────────────────────────────────────────────────────────────────────────
  // TypeScript runs during `next build`. We keep it strict — type errors
  // are cheap to surface here. ESLint in Next 16 is no longer part of
  // `next build` by default (use `npm run lint` separately), so no
  // configuration is needed for it.
  // ──────────────────────────────────────────────────────────────────────────
  typescript: {
    ignoreBuildErrors: false,
  },
};

export default nextConfig;
