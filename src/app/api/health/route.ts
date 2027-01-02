/**
 * Liveness probe for the Docker/Coolify healthcheck.
 *
 * Must live under /api/* so it is never gated by the maintenance proxy
 * (src/proxy.ts excludes /api). Hitting the storefront root `/` for the
 * healthcheck breaks the container the moment MAINTENANCE_MODE=on, because
 * the proxy returns 503 there → Docker marks it unhealthy → Traefik pulls
 * the whole Web container (including /twa and /api) out of rotation.
 *
 * Заголовок x-release — какая версия сейчас отвечает: её ставит ветка выкатки
 * (scripts/release/plan.js), её же ждёт scripts/deploy-web.sh.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok", {
    status: 200,
    headers: { "cache-control": "no-store", "x-release": process.env.RELEASE_SOURCE ?? "local" },
  });
}
