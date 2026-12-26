/* ─────────────────────────────────────────────────────────────────────────────
   📈 Статистика курса RBXRUBY (30.11.2026, владелец: «сколько раз курс был ниже 3»).

   До этого курс не копился вовсе: снимок стока хранится один (последний), а
   история — это только объём ≤ потолка раз в 10 минут за сутки. Теперь каждый
   тик (раз в минуту) отмечает, был ли продавец дешевле `below` (порог ловца, 3),
   который берёт за раз хотя бы `minPass` R$ (пасс за 500 = 715): продавец по 2.5
   на 50 R$ нам бесполезен и в «раз» не считается.

   Снимок стока при работе — раз в минуту, на паузе — раз в 10 (27.12.2026), поэтому
   считаем минуты с прошлого снимка, а не снимки.

   «Раз» (эпизод) — подряд идущие снимки с таким продавцом; пауза больше 12 минут
   (бот лежал, площадка не ответила) начинает новый. Хранится: дни (90), эпизоды
   (50 последних). Модуль чистый: ни prisma, ни react.
   ───────────────────────────────────────────────────────────────────────── */

export type RateStockRow = { rate: number; maxInstantOrder: number; totalRobuxAmount: number };

export type RateDay = {
  /** Минут наблюдения за день. */
  ticks: number;
  /** Минут с продавцом дешевле порога. */
  below: number;
  /** Сколько раз курс опускался ниже порога. */
  episodes: number;
  /** Лучший курс дня среди продавцов, берущих пасс целиком (любой, не только ниже порога). */
  low: number | null;
};

export type RateEpisode = {
  from: string;
  to: string;
  /** Лучший курс за эпизод. */
  best: number;
  /** Сколько R$ за раз брал самый крупный такой продавец. */
  maxOne: number;
  ticks: number;
};

export type RateStats = {
  /** С какого момента считаем — раньше курс не записывался. */
  since: string;
  lastAt: string | null;
  open: RateEpisode | null;
  days: Record<string, RateDay>;
  episodes: RateEpisode[];
};

const GAP_MS = 12 * 60_000;
const KEEP_DAYS = 90;
const KEEP_EPISODES = 50;

/** День по Москве: «2026-11-30». Сутки бизнеса — московские (WB, покупатели). */
export function mskDay(d: Date): string {
  return new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

/** Отметить снимок стока → обновлённая статистика (вход не меняется). */
export function trackRate(prev: RateStats | null | undefined, stock: RateStockRow[], now: Date, opts: { below: number; minPass: number }): RateStats {
  const at = now.toISOString();
  const stats: RateStats = prev
    ? { ...prev, days: { ...prev.days }, episodes: [...prev.episodes], open: prev.open ? { ...prev.open } : null }
    : { since: at, lastAt: null, open: null, days: {}, episodes: [] };
  const useful = stock.filter((r) => r.totalRobuxAmount > 0 && r.maxInstantOrder >= opts.minPass);
  const cheap = useful.filter((r) => r.rate < opts.below - 1e-9);
  const key = mskDay(now);
  const day = { ...(stats.days[key] ?? { ticks: 0, below: 0, episodes: 0, low: null }) };
  const since = stats.lastAt ? now.getTime() - new Date(stats.lastAt).getTime() : Infinity;
  const gap = since > GAP_MS;
  const minutes = gap ? 1 : Math.max(1, Math.round(since / 60_000));
  day.ticks += minutes;
  const low = useful.length ? Math.min(...useful.map((r) => r.rate)) : null;
  if (low != null) day.low = day.low == null ? low : Math.min(day.low, low);

  if (stats.open && (gap || !cheap.length)) {
    stats.episodes.push(stats.open);
    stats.open = null;
  }
  if (cheap.length) {
    day.below += minutes;
    const best = Math.min(...cheap.map((r) => r.rate));
    const maxOne = Math.max(...cheap.map((r) => r.maxInstantOrder));
    if (stats.open) {
      stats.open = { ...stats.open, to: at, best: Math.min(stats.open.best, best), maxOne: Math.max(stats.open.maxOne, maxOne), ticks: stats.open.ticks + minutes };
    } else {
      stats.open = { from: at, to: at, best, maxOne, ticks: minutes };
      day.episodes += 1;
    }
  }
  stats.days[key] = day;
  stats.lastAt = at;
  stats.episodes = stats.episodes.slice(-KEEP_EPISODES);
  const keys = Object.keys(stats.days).sort();
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete stats.days[old];
  return stats;
}

export type RatePeriod = { episodes: number; minutes: number; low: number | null; days: number };
export type RateSummary = {
  below: number;
  minPass: number;
  since: string;
  /** Курс ниже порога прямо сейчас. */
  now: boolean;
  today: RatePeriod;
  week: RatePeriod;
  all: RatePeriod;
  /** Последние эпизоды, новые сверху (текущий — первым). */
  recent: RateEpisode[];
};

function period(stats: RateStats, keys: string[]): RatePeriod {
  const rows = keys.map((k) => stats.days[k]).filter((d): d is RateDay => Boolean(d));
  const lows = rows.map((d) => d.low).filter((v): v is number => v != null);
  return {
    episodes: rows.reduce((s, d) => s + d.episodes, 0),
    minutes: rows.reduce((s, d) => s + d.below, 0),
    low: lows.length ? Math.min(...lows) : null,
    days: rows.length,
  };
}

/** Сводка для раздела: сегодня, 7 дней (по Москве), всё время, последние эпизоды. */
export function summarizeRate(stats: RateStats | null | undefined, now: Date, opts: { below: number; minPass: number }): RateSummary | null {
  if (!stats) return null;
  const today = mskDay(now);
  const week = Array.from({ length: 7 }, (_, i) => mskDay(new Date(now.getTime() - i * 86400_000)));
  const fresh = stats.lastAt != null && now.getTime() - new Date(stats.lastAt).getTime() <= GAP_MS;
  return {
    below: opts.below,
    minPass: opts.minPass,
    since: stats.since,
    now: Boolean(stats.open && fresh),
    today: period(stats, [today]),
    week: period(stats, week),
    all: period(stats, Object.keys(stats.days)),
    recent: [...(stats.open ? [stats.open] : []), ...[...stats.episodes].reverse()].slice(0, 10),
  };
}

export type RateBucket = { label: string; n: number; robux: number; usd: number };

/** Выкупы по курсу — по итогам площадки (они есть с первого выкупа, считаем задним числом). */
export function buysByRate(done: Array<{ rate?: unknown; price?: unknown; robuxAmount?: unknown }>, edges: number[] = [3, 3.5, 4]): RateBucket[] {
  const fmt = (v: number) => String(v).replace(".", ",");
  const labels = [`< ${fmt(edges[0])}`, ...edges.slice(1).map((e, i) => `${fmt(edges[i])}–${fmt(e)}`), `≥ ${fmt(edges[edges.length - 1])}`];
  const out = labels.map((label) => ({ label, n: 0, robux: 0, usd: 0 }));
  for (const p of done) {
    const rate = Number(p.rate);
    if (!(rate > 0)) continue;
    let i = edges.findIndex((e) => rate < e - 1e-9);
    if (i < 0) i = edges.length;
    out[i].n += 1;
    out[i].robux += Number(p.robuxAmount) || 0;
    out[i].usd += Number(p.price) || 0;
  }
  return out.map((b) => ({ ...b, usd: Math.round(b.usd * 100) / 100 }));
}
