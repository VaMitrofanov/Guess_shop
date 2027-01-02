"use client";

/**
 * Шаги создания геймпасса — единственный экземпляр инструкции.
 *
 * Читают его обе поверхности: пошаговая страница `/guide` (там дальше идут свои
 * шаги «найди пасс» и «зачем бот») и проверка аккаунта `GamepassCheck`, которая
 * показывает эти же шаги ТОЛЬКО на недостающие пассы. Тексты, скриншоты и
 * разметка живут здесь, чтобы «как создать пасс» не разъехалось между экранами.
 *
 * `targets` — что именно надо создать (цена + сколько придёт на руки). Один
 * элемент — обычный сценарий; несколько — заказ больше 1500 R$, который
 * закрывается набором (2000 → 1500 + 500, `needsSplit`). В наборе пасс
 * называется своей ценой: название совпадает с числом, которое надо вставить в
 * Price, и его же видно в результатах поиска. Одинаковые пассы набора — один
 * шаг, а не десять одинаковых. В обычном сценарии название любое.
 *
 * ── Короткий путь (сентябрь 2026) ──────────────────────────────────────────
 * В Creator Hub есть поиск, и он ведёт прямо на форму создания пасса. Поэтому
 * инструкция больше НЕ водит человека через «найди свою игру → ☰ → Monetization
 * → Passes → Create Pass»: вместо четырёх экранов один запрос `pass`. Старый
 * путь остался свёрнутым блоком на шаге 2 — он спасает тех, у кого в поиске
 * ярлыка нет (строка приходит из недавно открытого в Creations).
 *
 * ── Телефон и компьютер ────────────────────────────────────────────────────
 * Вход в Creator Hub на этих устройствах разный, поэтому шаги 1–4 показывают
 * разные кадры. Догадка приходит с сервера (`initialPlatform` из `User-Agent`),
 * уточняется в браузере и перекрывается переключателем. От платформы зависят
 * ТОЛЬКО подписи и картинки: цена, заказ и возврат в бота/на сайт — общие.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { needPhrase, passCountText, passesText, type CreateTarget } from "@/lib/gamepass-plan";
import {
  platformFromBrowser,
  rememberPlatform,
  storedPlatform,
  type GuidePlatform,
} from "@/lib/device-platform";

// ─── Lazy, on-screen-only video ────────────────────────────────────────────────
export function LazyVideo({ src, poster, alt }: { src: string; poster: string; alt?: string }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    const arm = () => {
      const s = v.querySelector("source[data-src]") as HTMLSourceElement | null;
      if (s && !s.src) { s.src = s.dataset.src || ""; v.load(); }
    };
    if (typeof IntersectionObserver === "undefined") {
      arm();
      return;
    }
    const io = new IntersectionObserver((es) => {
      es.forEach((e) => {
        if (e.isIntersecting) {
          arm();
          if (!reduce) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
        } else {
          try { v.pause(); } catch {}
        }
      });
    }, { threshold: 0.35 });
    io.observe(v);
    const onVis = () => { if (document.hidden) { try { v.pause(); } catch {} } };
    document.addEventListener("visibilitychange", onVis);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", onVis); };
  }, [src]);
  return (
    <video ref={ref} className="wbi-vlazy" muted loop playsInline preload="none" poster={poster} aria-label={alt}>
      <source data-src={src} type="video/mp4" />
    </video>
  );
}

export function Step({ n, pulse, cls, children }: { n: string; pulse?: boolean; cls?: string; children: React.ReactNode }) {
  return (
    <div className="wbi-step wbi-reveal">
      <div className={`wbi-dot${pulse ? " wbi-pulse" : ""}`}>{n}</div>
      <div className={`wbi-card${cls ? " " + cls : ""}`}>{children}</div>
    </div>
  );
}

interface TargetGroup {
  target: CreateTarget;
  /** Сколько таких пассов нужно. */
  count: number;
  /** Который по счёту в наборе первый из них. */
  from: number;
}

/** Одинаковые пассы набора — вместе: 4500 → один шаг «три по 2143», а не три. */
export function groupTargets(targets: readonly CreateTarget[], start = 1): TargetGroup[] {
  const groups: TargetGroup[] = [];
  targets.forEach((target, i) => {
    const last = groups[groups.length - 1];
    if (last && last.target.price === target.price) last.count++;
    else groups.push({ target, count: 1, from: start + i });
  });
  return groups;
}

/** «2 раза», «5 раз», «22 раза». */
const timesText = (count: number): string =>
  `${count} ${count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "раза" : "раз"}`;

/** Что создавать после первого пасса. */
const nextSteps = (targets: readonly CreateTarget[]): TargetGroup[] => groupTargets(targets.slice(1), 2);

/**
 * Сколько шагов занимает создание пасса. Нужно тем, кто рисует шаги ПОСЛЕ
 * инструкции (финиш на `/guide`) — чтобы нумерация не разъезжалась.
 */
export function guideStepCount(targets: CreateTarget[]): number {
  return 4 + nextSteps(targets).length;
}

/** Копируемая цена — единственное, что человек переносит в Roblox руками. */
function PriceCard({ target, badge, tone }: { target: CreateTarget; badge?: string; tone?: "b" }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(() => {
    try { navigator.clipboard?.writeText(String(target.price)); } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }, [target.price]);
  return (
    <div className={`wbi-calc${tone === "b" ? " wbi-calc-b" : ""}`}>
      {badge && <div className="wbi-calc-badge">{badge}</div>}
      <div className="wbi-lbl">ЦЕНА ПАССА — ВСТАВЬТЕ ЕЁ В ROBLOX</div>
      <div className="wbi-v wbi-copy" onClick={copy} role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") copy(); }}>
        <span>{target.price}</span><span className="wbi-ci">{copied ? "✓" : "📋"}</span>
      </div>
      <div className="wbi-copyhint">
        {copied
          ? `✓ Скопировано: ${target.price}`
          : `Нажмите → скопируется. С этой цены на руки придёт ${target.amount.toLocaleString("ru-RU")} R$`}
      </div>
    </div>
  );
}

/** Переключатель «Телефон / Компьютер». Выбор человека главнее любой догадки. */
function PlatformSwitch({ value, onChange }: { value: GuidePlatform; onChange: (p: GuidePlatform) => void }) {
  return (
    <div className="wbi-devbar wbi-reveal">
      <div className="wbi-seg" role="group" aria-label="Устройство, с которого создаёте геймпасс">
        <button type="button" aria-pressed={value === "mobile"} onClick={() => onChange("mobile")}>📱 Телефон</button>
        <button type="button" aria-pressed={value === "pc"} onClick={() => onChange("pc")}>💻 Компьютер</button>
      </div>
      <span className="wbi-devhint">Показываем кадры под ваше устройство. Не то — переключите.</span>
    </div>
  );
}

/**
 * Старый путь до формы: он нужен, когда поиск не отдаёт «Create Pass».
 * Свёрнут, потому что у большинства ярлык работает и лишние четыре экрана
 * только путают.
 */
function LongWayFallback() {
  return (
    <details className="wbi-helper wbi-longway">
      <summary>Не нашли «Create Pass» в поиске? Длинный путь</summary>
      <div className="wbi-helper-in">
        <p>Так было раньше и так работает всегда — просто дольше:</p>
        <ol className="wbi-ol">
          <li>Откройте раздел <b>Creations</b> — там ваша игра, названа по вашему нику.</li>
          <li>Нажмите на карточку игры, чтобы открыть её.</li>
          <li>Слева вверху <b>☰</b> → пролистайте до <span className="wbi-pill">Monetization</span> → <span className="wbi-pill">Passes</span>.</li>
          <li>На странице Passes нажмите синюю <b>Create Pass</b>.</li>
        </ol>
        <div className="wbi-thumbrow">
          <figure className="wbi-figure">
            <span className="wbi-anno">
              <img src="/guide/wb-step2-place.png" alt="Creations: нажмите на свою игру" loading="lazy" decoding="async" />
              <span className="wbi-box g" style={{ left: "9.5%", top: "20%", width: "76%", height: "50.5%" }} />
            </span>
            <figcaption>Карточка вашей игры в <b>Creations</b>.</figcaption>
          </figure>
          <figure className="wbi-figure">
            <span className="wbi-anno">
              <img src="/guide/wb-step5-createbtn.png" alt="Страница Passes: синяя кнопка Create Pass" loading="lazy" decoding="async" />
              <span className="wbi-box g" style={{ left: "3.6%", top: "20.4%", width: "24%", height: "6.8%" }} />
            </span>
            <figcaption>Синяя <b>Create Pass</b> вверху страницы Passes.</figcaption>
          </figure>
        </div>
        <figure className="wbi-figure wbi-shot wbi-spot">
          <LazyVideo src="/guide/wb-step3-passesnav.mp4" poster="/guide/wb-step3-passesnav-poster.jpg" alt="☰ → Monetization → Passes" />
          <figcaption>☰ → <b>Monetization</b> → <b>Passes</b> — как на видео.</figcaption>
        </figure>
        <p>Дальше — тот же шаг 3: заполняете форму и жмёте <b>Create pass</b>.</p>
      </div>
    </details>
  );
}

export interface GuideStepsProps {
  /** Что нужно создать. Один элемент — обычный пасс, несколько — набор (заказ больше 1500 R$). */
  targets: CreateTarget[];
  /**
   * Строка «сколько робуксов ты получаешь» над ценой. На пошаговой странице там
   * живёт редактируемая сумма, в проверке аккаунта — фиксированный номинал.
   */
  nomRow?: React.ReactNode;
  mode?: "WB" | "SITE" | "BOT";
  /** Догадка сервера по `User-Agent`. Дальше уточняется в браузере. */
  initialPlatform?: GuidePlatform;
  /**
   * Как подавать шаги.
   *
   * `list` — все сразу, как было: страница-инструкция для читателя, где человек
   * листает и читает. `paged` — по одному, с кнопкой «Дальше»: так инструкция
   * идёт в квесте оформления, где важно не потеряться, а не прочитать целиком.
   * Ссылка «показать все шаги списком» переключает `paged` в `list` на месте.
   */
  layout?: "list" | "paged";
  /** Последний шаг пройден — в квесте это «Сделал, проверь мой аккаунт». */
  onDone?: () => void;
}

export default function GuideSteps({
  targets, nomRow, mode = "WB", initialPlatform = "mobile", layout = "list", onDone,
}: GuideStepsProps) {
  const many = targets.length > 1;
  const first = targets[0];
  const rest = nextSteps(targets);
  /** В наборе пасс называется своей ценой — так его не перепутать ни здесь, ни в поиске. */
  const firstName = many ? String(first.price) : null;

  const [platform, setPlatform] = useState<GuidePlatform>(initialPlatform);
  useEffect(() => {
    const chosen = storedPlatform();
    if (chosen) { setPlatform(chosen); return; }
    const guess = platformFromBrowser();
    if (guess) setPlatform(guess);
  }, []);
  const choose = useCallback((p: GuidePlatform) => { setPlatform(p); rememberPlatform(p); }, []);
  const isMob = platform === "mobile";

  /**
   * Уровень подробности. По умолчанию на экране — кадр на каждое действие и
   * ничего лишнего. «Супер подробно» добавляет видео шага целиком и общие планы
   * страницы: они помогают тем, кто не узнаёт экран по фрагменту, но остальным
   * удлиняют шаг вдвое.
   */
  const [detail, setDetail] = useState<"norm" | "max">("norm");
  const maxi = detail === "max";
  /** Пошаговый режим можно развернуть в список — это одно и то же содержимое. */
  const [listed, setListed] = useState(false);
  const paged = layout === "paged" && !listed;
  const total = guideStepCount(targets);
  const [idx, setIdx] = useState(0);
  const step = Math.min(idx, total - 1);
  const show = (i: number) => !paged || i === step;
  const go = useCallback((next: number) => {
    setIdx(next);
    // Шаг сменился — человек должен увидеть его начало, а не середину прошлого.
    requestAnimationFrame(() => {
      document.getElementById("wbi-steps-top")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);

  /**
   * Показать шаги.
   *
   * `.wbi-reveal` — это `opacity:0` до тех пор, пока кто-то не повесит
   * `.wbi-in`. Раньше это делал ТОЛЬКО наблюдатель страницы-инструкции
   * (`WBInstructionV2`), а в квесте оформления шаги живут внутри проверки
   * аккаунта — и никто их не показывал: на месте шага зияла пустота (скрин
   * владельца из браузера Telegram, 07.09.2026). Плюс наблюдатель там ищет
   * элементы один раз при монтировании, а в пошаговом режиме шаг появляется
   * позже.
   *
   * Поэтому показ живёт здесь и переживает оба случая: шаг по одному
   * показывается сразу (прятать нечего), список — по пересечению, но со
   * страховкой по таймеру: в WebView мессенджеров наблюдатель иногда молчит, а
   * пустой экран хуже отсутствия анимации.
   */
  const revealRoot = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = revealRoot.current;
    if (!root) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>(".wbi-reveal:not(.wbi-in)"));
    if (els.length === 0) return;
    const showAll = () => els.forEach((el) => el.classList.add("wbi-in"));
    if (paged || typeof IntersectionObserver === "undefined") {
      showAll();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("wbi-in");
          io.unobserve(entry.target);
        }
      }),
      { threshold: 0.12 },
    );
    els.forEach((el, i) => { el.style.transitionDelay = `${(i % 3) * 70}ms`; io.observe(el); });
    const safety = setTimeout(showAll, 1200);
    return () => { clearTimeout(safety); io.disconnect(); };
  }, [paged, step, listed, platform, maxi]);

  return (
    <div ref={revealRoot} style={{ display: "contents" }}>
      <span id="wbi-steps-top" />
      <div className="wbi-stepbar">
        <PlatformSwitch value={platform} onChange={choose} />
        <div className="wbi-seg wbi-detailseg" role="group" aria-label="Насколько подробно показывать">
          <button type="button" aria-pressed={!maxi} onClick={() => setDetail("norm")}>📸 Пошагово</button>
          <button type="button" aria-pressed={maxi} onClick={() => setDetail("max")}>🎬 Супер подробно</button>
        </div>
      </div>
      {paged && (
        <div className="wbi-progress">
          <span className="k">Шаг {step + 1} из {total}</span>
          <span className="d">{Array.from({ length: total }, (_, i) => (
            <i key={i} className={i < step ? "done" : i === step ? "on" : ""} />
          ))}</span>
        </div>
      )}

      {/* ── 1. Вход в Creator Hub ─────────────────────────────────────── */}
      {show(0) && (<Step n="1">
        <div className="wbi-cols wbi-media wbi-intro-step">
          <div><div className="wbi-ttl">Откройте Creator Hub</div>
            <p className="wbi-t">Это официальный раздел Roblox, где создаются геймпассы. Вы уже вошли в свой аккаунт — логин вводить не придётся.</p>
            {isMob ? (
              <ol className="wbi-ol">
                <li>Откройте приложение <b>Roblox</b>.</li>
                <li>Нажмите <span className="wbi-pill">☰</span> слева вверху.</li>
                <li>Пролистайте меню в самый низ → <span className="wbi-pill">Create</span>.</li>
              </ol>
            ) : (
              <ol className="wbi-ol">
                <li>Зайдите на <b>roblox.com</b>.</li>
                <li>В верхнем меню нажмите <span className="wbi-pill">Create</span> — между «Marketplace» и «Robux».</li>
                <li>Откроется <b>create.roblox.com</b> — это он и есть.</li>
              </ol>
            )}
            <div className="wbi-quicknotes">
              <span>✓ Можно и просто открыть ссылку справа — попадёте туда же.</span>
              {/* Актуально только для WB-гейта: туда приходят из карточки внутри
                  мессенджера. На сайте страницу и так открывают в браузере. */}
              {mode === "WB" && isMob && <span>↗ Открылось внутри Telegram или VK? Нажмите «⋯» → «Открыть в браузере».</span>}
            </div></div>
          <div className="wbi-mcol">
            <a className="wbi-btnL" href="https://create.roblox.com/dashboard/creations" target="_blank" rel="noopener noreferrer">🔗 Открыть Creator Hub</a>
            <div className="wbi-url">create.roblox.com/dashboard/creations</div>
          </div>
        </div>

        {isMob ? (
          <figure className="wbi-figure wbi-shot">
            <span className="wbi-anno">
              <img src="/guide/wb-m-menu.jpg" alt="Меню приложения Roblox: пункт Create внизу списка" loading="lazy" decoding="async" />
              <span className="wbi-box g pill" style={{ left: "2.5%", top: "85.4%", width: "34%", height: "5%" }} />
              <span className="wbi-tip g" style={{ left: "56%", top: "87.9%" }}>← НАЖМИТЕ</span>
            </span>
            <figcaption>В приложении: <b>☰</b> слева вверху → в самом низу меню <b>Create</b>.</figcaption>
          </figure>
        ) : (
          <>
            {maxi && (<figure className="wbi-figure wbi-wide wbi-spot">
              <LazyVideo src="/guide/wb-pc-create.mp4" poster="/guide/wb-pc-create-poster.jpg" alt="Клик по Create на roblox.com" />
              <figcaption><b>Как это выглядит целиком:</b> клик по <b>Create</b> → загружается Creator Hub.</figcaption>
            </figure>)}
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-nav-zoom.jpg" alt="Верхнее меню roblox.com крупно: пункт Create" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "32%", top: "22%", width: "33.3%", height: "47%" }} />
                <span className="wbi-tip g" style={{ left: "11%", top: "45.5%" }}>НАЖМИТЕ →</span>
              </span>
              <figcaption>Крупно: <b>Create</b> в верхнем меню roblox.com.</figcaption>
            </figure>
            {maxi && (<figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-nav-full.jpg" alt="roblox.com целиком: верхнее меню с пунктом Create" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "27.3%", top: "0.6%", width: "9.3%", height: "5.4%" }} />
                <span className="wbi-tip g" style={{ left: "44%", top: "3.2%" }}>← ЗДЕСЬ</span>
              </span>
              <figcaption>Та же кнопка на всей странице — <b>вверху по центру</b>.</figcaption>
            </figure>)}
          </>
        )}
      </Step>)}

      {/* ── 2. Ярлык: поиск ведёт прямо на форму ──────────────────────── */}
      {/* Две колонки — ТОЛЬКО когда во второй что-то есть. Видео шага живёт в
          боковой колонке и показывается лишь на телефоне в «супер подробно»;
          на компьютере колонка оставалась пустой, а `wbi-rev` ставит её ПЕРВОЙ
          — текст уезжал в правую половину, слева зияла дыра (приёмка 07.09). */}
      {show(1) && (<Step n="2">
        <div className={isMob && maxi ? "wbi-cols wbi-media wbi-rev" : undefined}>
          <div><div className="wbi-ttl">Найдите «Create Pass» через поиск</div>
            <p className="wbi-t">Искать свою игру и лазить по меню не нужно. Поиск в Creator Hub отведёт прямо на форму создания:</p>
            <ol className="wbi-ol">
              <li>Нажмите <span className="wbi-pill">🔍</span> справа вверху — рядом с колокольчиком.</li>
              <li>Напишите <span className="wbi-pill">pass</span>.</li>
              <li>В разделе <b>Hub</b> нажмите первую строку — <b>Create Pass</b>.</li>
            </ol>
            <div className="wbi-ok">✓ Строка подписана вашим ником — значит, пасс создастся в вашей игре. Выбирать её отдельно не нужно.</div>
            {many && <div className="wbi-ok">📌 Запомните этот путь: нужны {passCountText(targets.length)}, и сюда вы ещё вернётесь.</div>}
            <LongWayFallback />
          </div>
          {isMob && maxi && (
            <div className="wbi-mcol">
              <figure className="wbi-figure wbi-spot">
                <LazyVideo src="/guide/wb-m-search.mp4" poster="/guide/wb-m-search-poster.jpg" alt="Поиск в Creator Hub: pass → Create Pass" />
                <figcaption>Целиком: <b>🔍</b> → <b>pass</b> → <b>Create Pass</b> → форма.</figcaption>
              </figure>
            </div>
          )}
        </div>

        {isMob ? (
          <div className="wbi-thumbrow">
            <figure className="wbi-figure">
              <span className="wbi-anno">
                <img src="/guide/wb-m-hub.jpg" alt="Creator Hub на телефоне: иконка поиска в шапке" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "59.4%", top: "9%", width: "8%", height: "4%" }} />
                <span className="wbi-tip g" style={{ left: "62%", top: "15.4%" }}>↑ ЛУПА</span>
              </span>
              <figcaption>Лупа — <b>справа вверху</b>, между заголовком и колокольчиком.</figcaption>
            </figure>
            <figure className="wbi-figure">
              <span className="wbi-anno">
                <img src="/guide/wb-m-results.jpg" alt="Поиск Creator Hub: набрано Pass, первая строка Create Pass" loading="lazy" decoding="async" />
                <span className="wbi-box g nodot" style={{ left: "2%", top: "15.2%", width: "96%", height: "5%" }} />
                <span className="wbi-tip g caret" style={{ left: "32%", top: "12%" }}>НАПИШИТЕ: PASS</span>
                <span className="wbi-box g" style={{ left: "2.5%", top: "25.2%", width: "93%", height: "5.6%" }} />
                <span className="wbi-tip g caret" style={{ left: "78%", top: "23%" }}>ЖМИТЕ</span>
              </span>
              <figcaption>Верхняя рамка — что напечатать. Нижняя — что нажать: <b>Create Pass</b> под заголовком <b>Hub</b>.</figcaption>
            </figure>
          </div>
        ) : (
          <>
            {maxi && (<figure className="wbi-figure wbi-wide wbi-spot">
              <LazyVideo src="/guide/wb-pc-search.mp4" poster="/guide/wb-pc-search-poster.jpg" alt="Поиск в Creator Hub на компьютере" />
              <figcaption><b>Как это выглядит целиком:</b> <b>🔍</b> → <b>pass</b> → <b>Create Pass</b> → форма.</figcaption>
            </figure>)}
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-hub-zoom.jpg" alt="Шапка Creator Hub крупно: иконка поиска" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "35.2%", top: "13%", width: "27.5%", height: "69%" }} />
                <span className="wbi-tip g" style={{ left: "13%", top: "47%" }}>НАЖМИТЕ →</span>
              </span>
              <figcaption>Крупно: <b>лупа</b> в шапке Creator Hub, левее колокольчика.</figcaption>
            </figure>
            {maxi && (<figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-hub-full.jpg" alt="Creator Hub целиком: иконка поиска справа вверху" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "88.4%", top: "1.9%", width: "3.6%", height: "6.4%" }} />
                <span className="wbi-tip g" style={{ left: "78%", top: "9.5%" }}>↑ ЛУПА ЗДЕСЬ</span>
              </span>
              <figcaption>Она же на всей странице — <b>правый верхний угол</b>.</figcaption>
            </figure>)}
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-results.jpg" alt="Поиск Creator Hub на компьютере: набрано pass, первая строка Create Pass" loading="lazy" decoding="async" />
                <span className="wbi-box g nodot" style={{ left: "27.1%", top: "8%", width: "45.8%", height: "4.1%" }} />
                <span className="wbi-tip g" style={{ left: "81%", top: "10.1%" }}>← НАПИШИТЕ: PASS</span>
                <span className="wbi-box g" style={{ left: "27.1%", top: "17%", width: "45.8%", height: "5.2%" }} />
                <span className="wbi-tip g" style={{ left: "81%", top: "19.5%" }}>← ЭТО НАЖМИТЕ</span>
              </span>
              <figcaption>Верхняя рамка — что напечатать. Нижняя — <b>Create Pass</b> в разделе <b>Hub</b>.</figcaption>
            </figure>
          </>
        )}
      </Step>)}

      {/* ── 3. Форма: имя и Create pass ───────────────────────────────── */}
      {show(2) && (<Step n="3">
        <div className="wbi-ttl">{firstName ? <>Назовите пасс <b>{firstName}</b></> : "Заполните форму пасса"}</div>
        <p className="wbi-t">{firstName
          ? <>Название — это <b>подсказка самому себе</b>: впишите в него ту цену, которую поставите на следующем шаге. Тогда пассы не перепутаются — ни у вас, ни у нас.</>
          : <>Откроется форма <b>Create a Pass</b>. Название <b>любое</b> — оно ни на что не влияет, мы находим пасс по цене и вашему нику.</>}</p>
        <ol className="wbi-ol">
          <li>{firstName ? <>В поле <b>Name</b> напишите <b>{firstName}</b>.</> : <>В поле <b>Name</b> напишите <b>любое название</b> (например «VIP» или «Pop»).</>}</li>
          <li>Картинку, описание и категорию заполнять <b>не нужно</b>.</li>
          <li>Внизу нажмите синюю кнопку <b>Create pass</b>.</li>
        </ol>
        <div className="wbi-ok">✓ Кнопка серая, пока поле пустое. Впишете название — станет активной.</div>

        {isMob ? (
          <figure className="wbi-figure wbi-shot">
            <span className="wbi-anno">
              <img src="/guide/wb-m-form.jpg" alt="Форма Create a Pass: поле Name и кнопка Create pass" loading="lazy" decoding="async" />
              <span className="wbi-box g nodot" style={{ left: "3.5%", top: "35.2%", width: "92%", height: "5.3%" }} />
              <span className="wbi-tip g caret" style={{ left: "50%", top: "31.6%" }}>{firstName ? `НАЗВАНИЕ: ${firstName}` : "ЛЮБОЕ НАЗВАНИЕ"}</span>
              <span className="wbi-box g" style={{ left: "3.5%", top: "90.7%", width: "92%", height: "5.6%" }} />
              <span className="wbi-tip g caret" style={{ left: "50%", top: "87.2%" }}>СОЗДАТЬ</span>
            </span>
            <figcaption>Одно поле — <b>Name</b>. Остальное пропускайте и жмите <b>Create pass</b>.</figcaption>
          </figure>
        ) : (
          <>
            {maxi && (<figure className="wbi-figure wbi-wide wbi-spot">
              <LazyVideo src="/guide/wb-pc-form.mp4" poster="/guide/wb-pc-form-poster.jpg" alt="Заполнение формы Create a Pass" />
              <figcaption><b>Как это выглядит целиком:</b> вписать название → нажать <b>Create pass</b>.</figcaption>
            </figure>)}
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-form.jpg" alt="Форма Create a Pass на компьютере: поле Name и кнопка Create pass" loading="lazy" decoding="async" />
                <span className="wbi-box g nodot" style={{ left: "28.1%", top: "51.5%", width: "70.1%", height: "5.1%" }} />
                <span className="wbi-tip g caret" style={{ left: "45%", top: "47.5%" }}>{firstName ? `НАЗВАНИЕ: ${firstName}` : "ЛЮБОЕ НАЗВАНИЕ"}</span>
                <span className="wbi-box g" style={{ left: "33.9%", top: "92.8%", width: "7.5%", height: "5.2%" }} />
                <span className="wbi-tip g" style={{ left: "49%", top: "95.4%" }}>← СОЗДАТЬ</span>
              </span>
              <figcaption>Одно поле — <b>Name</b>. Остальное пропускайте и жмите <b>Create pass</b> внизу.</figcaption>
            </figure>
          </>
        )}
      </Step>)}

      {/* ── 4. Цена: без неё пасс не выкупить ─────────────────────────── */}
      {show(3) && (<Step n="4" cls="wbi-key">
        <div className="wbi-ttl">{many ? <>Цена первого пасса: <b>{first.price}</b></> : "Впишите цену и сохраните"}</div>
        <p className="wbi-t">Пасс создан, но пока не продаётся — в списке у него написано <b>Offsale</b>. Откройте его и задайте цену:</p>
        <ol className="wbi-ol">
          <li>Нажмите на <b>новый пасс</b> — он внизу списка.</li>
          {isMob
            ? <li>Слева вверху <span className="wbi-pill">☰</span> → выберите <span className="wbi-pill">Sales</span>.</li>
            : <li>В меню слева выберите <span className="wbi-pill">Sales</span>.</li>}
          <li>Включите <b>Item for sale</b> — без этого нельзя вписать цену.</li>
          <li>Скопируйте цену ниже → вставьте в поле <b>Price</b>.</li>
          <li>Убедитесь, что <b>Managed pricing</b> — <b>ОТКЛЮЧЁН</b>.</li>
          <li>Нажмите синюю <b>Save Changes</b>.</li>
        </ol>
        <div className="wbi-checknote" style={{ background: "rgba(255,60,60,0.12)", borderColor: "#ff4444" }}>⚠️ <b>ВАЖНО: «Managed pricing»</b> (региональные цены) должен быть <b>ОТКЛЮЧЁН</b>. Если он включён — Roblox автоматически изменит цену и мы <b>не сможем</b> выкупить геймпасс, пока вы не исправите. По умолчанию он отключён, но обязательно проверьте!</div>
        {nomRow}
        <PriceCard target={first} badge={many ? `ПАСС 1 ИЗ ${targets.length}` : undefined} />

        {isMob ? (
          <>
            <figure className="wbi-figure wbi-shot">
              <span className="wbi-anno">
                <img src="/guide/wb-step7-menu.png" alt="Боковое меню пасса: выберите Sales" loading="lazy" decoding="async" />
                <span className="wbi-box g" style={{ left: "18.5%", top: "29.6%", width: "23%", height: "6%" }} />
                <span className="wbi-tip g" style={{ left: "54%", top: "32.4%" }}>← ВЫБЕРИТЕ</span>
              </span>
              <figcaption>В боковом меню пасса выберите <b>Sales</b> (обведено).</figcaption>
            </figure>
            <figure className="wbi-figure wbi-shot">
              <span className="wbi-anno">
                <img src="/guide/wb-step6-sales.png" alt="Вкладка Sales: Price, Item for sale, Managed pricing отключён, Save Changes" loading="lazy" decoding="async" />
                <span className="wbi-tip g caret" style={{ left: "78%", top: "12%" }}>ВКЛЮЧИТЕ ✓</span>
                <span className="wbi-box g nodot" style={{ left: "3.5%", top: "24%", width: "93%", height: "15%" }} />
                <span className="wbi-price6" style={{ left: "7.8%", top: "30%", fontSize: "3.7cqw", background: "#131215", padding: "0.1em 1.1em 0.1em 0.3em" }}>{first.price}</span>
                <span className="wbi-tip g caret" style={{ left: "26%", top: "17%" }}>ВАША ЦЕНА ↓</span>
                <span className="wbi-box" style={{ left: "3.5%", top: "42%", width: "93%", height: "9%", borderColor: "#ff4444" }} />
                <span className="wbi-tip r caret" style={{ left: "72%", top: "44%" }}>⚠️ ОТКЛЮЧЁН ✓</span>
                <span className="wbi-box g" style={{ left: "3.5%", top: "85%", width: "93%", height: "13%" }} />
                <span className="wbi-tip g caret" style={{ left: "50%", top: "81%" }}>НАЖМИТЕ — СОХРАНИТЬ</span>
              </span>
              <figcaption>Включите <b>Item for sale</b>. В поле <b>Price</b> — ваша цена. <b>Managed pricing — ОТКЛЮЧЁН</b>. Внизу нажмите <b>Save Changes</b>.</figcaption>
            </figure>
          </>
        ) : (
          <>
            {maxi && (<figure className="wbi-figure wbi-wide wbi-spot">
              <LazyVideo src="/guide/wb-pc-sales.mp4" poster="/guide/wb-pc-sales-poster.jpg" alt="Выбор пасса, вкладка Sales, цена и сохранение" />
              <figcaption><b>Как это выглядит целиком:</b> нажать на пасс → <b>Sales</b> → <b>Item for sale</b> → цена → <b>Save Changes</b>.</figcaption>
            </figure>)}
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-passes.jpg" alt="Список Passes: новый пасс внизу со статусом Offsale" loading="lazy" decoding="async" />
                <span className="wbi-box g" style={{ left: "28.2%", top: "82.4%", width: "70.1%", height: "7.4%" }} />
                <span className="wbi-tip g caret" style={{ left: "45%", top: "78.6%" }}>← ВАШ НОВЫЙ ПАСС</span>
              </span>
              <figcaption>Новый пасс — <b>внизу списка</b>, в колонке цены у него <b>Offsale</b>.</figcaption>
            </figure>
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-passmenu.jpg" alt="Страница пасса: в меню слева пункт Sales" loading="lazy" decoding="async" />
                <span className="wbi-box g" style={{ left: "13.4%", top: "20%", width: "17.3%", height: "4.2%" }} />
                <span className="wbi-tip g" style={{ left: "38%", top: "22.1%" }}>← ВЫБЕРИТЕ</span>
              </span>
              <figcaption>Открылись <b>Settings</b> пасса — в меню слева выберите <b>Sales</b>.</figcaption>
            </figure>
            <figure className="wbi-figure wbi-wide">
              <span className="wbi-anno">
                <img src="/guide/wb-pc-salestab.jpg" alt="Вкладка Sales на компьютере: Item for sale, Price, Managed pricing, Save Changes" loading="lazy" decoding="async" />
                <span className="wbi-box g pill" style={{ left: "64.7%", top: "14.6%", width: "3.4%", height: "5.4%" }} />
                <span className="wbi-tip g" style={{ left: "84%", top: "17.1%" }}>ВКЛЮЧИТЕ ✓</span>
                <span className="wbi-box g nodot" style={{ left: "33.3%", top: "20.3%", width: "39.4%", height: "5.4%" }} />
                <span className="wbi-price6" style={{ left: "35.4%", top: "23.1%", fontSize: "1.9cqw", background: "#0e0e10", padding: "0.2em 1.4em 0.2em 0.45em" }}>{first.price}</span>
                <span className="wbi-tip g" style={{ left: "84%", top: "23.2%" }}>ВАША ЦЕНА</span>
                <span className="wbi-box" style={{ left: "33.3%", top: "26.8%", width: "39.4%", height: "6%", borderColor: "#ff4444" }} />
                <span className="wbi-tip r" style={{ left: "84%", top: "29.8%" }}>⚠️ ОТКЛЮЧЁН</span>
                <span className="wbi-box g" style={{ left: "39.3%", top: "45.7%", width: "8.5%", height: "5.4%" }} />
                <span className="wbi-tip g caret" style={{ left: "43.5%", top: "41.8%" }}>НАЖМИТЕ — СОХРАНИТЬ</span>
              </span>
              <figcaption><b>Item for sale</b> включён, в <b>Price</b> — ваша цена, <b>Managed pricing</b> отключён, внизу <b>Save Changes</b>.</figcaption>
            </figure>
          </>
        )}
        {many && <div className="wbi-ok">✅ Первый пасс готов. Осталось повторить то же самое для {targets.length === 2 ? "второго" : "остальных"} — это короче, всё уже знакомо.</div>}
      </Step>)}

      {/* ── 5 и дальше. Остальные пассы набора ────────────────────────── */}
      {rest.map(({ target, count, from }, i) => show(4 + i) && (
        <Step n={String(5 + i)} cls="wbi-key" key={from}>
          <div className="wbi-ttl">{targets.length === 2
            ? <>Второй пасс: <b>{target.price}</b></>
            : count > 1
              ? <>Пассы {from}–{from + count - 1}: каждый за <b>{target.price}</b></>
              : <>Пасс {from}: <b>{target.price}</b></>}</div>
          <p className="wbi-t">Всё то же самое, что вы уже сделали, {target.price === first.price ? "и цена та же" : "только цена другая"}. И искать снова ничего не надо — тем же поиском:</p>
          <div className="wbi-mini">
            <div className="wbi-mini-i"><div className="k">Ещё раз</div><div className="v"><b>🔍</b> → <b>pass</b> → <b>Create Pass</b> — как на шаге 2.</div></div>
            <div className="wbi-mini-i"><div className="k">Название</div><div className="v">Напишите <b>{target.price}</b> → <b>Create pass</b>.</div></div>
            <div className="wbi-mini-i"><div className="k">Откройте пасс</div><div className="v">Новый пасс → {isMob ? <><b>☰</b> → </> : <>меню слева → </>}<b>Sales</b>.</div></div>
            <div className="wbi-mini-i"><div className="k">Цена</div><div className="v"><b>Item for sale</b> ✓, цена <b>{target.price}</b>, <b>Save Changes</b>.</div></div>
            {count > 1 && <div className="wbi-mini-i"><div className="k">Повторите</div><div className="v">Таких пассов нужно <b>{count}</b> — сделайте это {timesText(count)}.</div></div>}
          </div>
          <PriceCard target={target} badge={count > 1 ? `ПАССЫ ${from}–${from + count - 1} ИЗ ${targets.length}` : `ПАСС ${from} ИЗ ${targets.length}`} tone="b" />
          {target.price !== first.price
            ? <div className="wbi-warn">⚠️ Ставьте <b>{target.price}</b>, а не {first.price}: с другой ценой заказ не соберётся.</div>
            : <div className="wbi-warn">⚠️ {count > 1 ? "Это отдельные пассы" : "Это отдельный пасс"} с той же ценой <b>{target.price}</b>. Одного пасса на всё не хватит: выкупим только часть заказа.</div>}
          <div className="wbi-thumbrow">
            <figure className="wbi-figure">
              <span className="wbi-anno">
                <img src={isMob ? "/guide/wb-m-form.jpg" : "/guide/wb-pc-form.jpg"} alt="Форма создания следующего пасса" loading="lazy" decoding="async" />
                {isMob ? (
                  <>
                    <span className="wbi-tip g caret" style={{ left: "50%", top: "31.6%" }}>НАЗВАНИЕ: {target.price}</span>
                    <span className="wbi-box g nodot" style={{ left: "3.5%", top: "35.2%", width: "92%", height: "5.3%" }} />
                  </>
                ) : (
                  <>
                    <span className="wbi-tip g caret" style={{ left: "45%", top: "47.5%" }}>НАЗВАНИЕ: {target.price}</span>
                    <span className="wbi-box g nodot" style={{ left: "28.1%", top: "51.5%", width: "70.1%", height: "5.1%" }} />
                  </>
                )}
              </span>
              <figcaption>То же окно, название — цена этого пасса.</figcaption>
            </figure>
            <figure className="wbi-figure">
              <span className="wbi-anno">
                <img src={isMob ? "/guide/wb-step6-sales.png" : "/guide/wb-pc-salestab.jpg"} alt="Вкладка Sales следующего пасса" loading="lazy" decoding="async" />
                {isMob ? (
                  <>
                    <span className="wbi-box g nodot" style={{ left: "3.5%", top: "24%", width: "93%", height: "15%" }} />
                    <span className="wbi-price6" style={{ left: "7.8%", top: "30%", fontSize: "3.7cqw", background: "#131215", padding: "0.1em 1.1em 0.1em 0.3em" }}>{target.price}</span>
                    <span className="wbi-box" style={{ left: "3.5%", top: "42%", width: "93%", height: "9%", borderColor: "#ff4444" }} />
                    <span className="wbi-tip r caret" style={{ left: "72%", top: "44%" }}>⚠️ ОТКЛЮЧЁН ✓</span>
                  </>
                ) : (
                  <>
                    <span className="wbi-box g nodot" style={{ left: "33.3%", top: "20.3%", width: "39.4%", height: "5.4%" }} />
                    <span className="wbi-price6" style={{ left: "35.4%", top: "23.1%", fontSize: "1.9cqw", background: "#0e0e10", padding: "0.2em 1.4em 0.2em 0.45em" }}>{target.price}</span>
                    <span className="wbi-box" style={{ left: "33.3%", top: "26.8%", width: "39.4%", height: "6%", borderColor: "#ff4444" }} />
                    <span className="wbi-tip r" style={{ left: "84%", top: "29.8%" }}>⚠️ ОТКЛЮЧЁН</span>
                  </>
                )}
              </span>
              <figcaption>Цена <b>{target.price}</b>, <b>Managed pricing</b> снова отключён.</figcaption>
            </figure>
          </div>
          <div className="wbi-ok">{i === rest.length - 1
            ? <>✅ Теперь у вас {passesText(targets.map((t) => t.price))}. Дальше — проверка.</>
            : <>✅ Ещё {needPhrase(rest.slice(i + 1).flatMap((step) => Array<number>(step.count).fill(step.target.price)))} — следующий шаг.</>}</div>
        </Step>
      ))}

      {paged && (
        <div className="wbi-stepnav">
          <div className="wbi-stepnav-row">
            {step > 0 && (
              <button type="button" className="wbi-ghostbtn" onClick={() => go(step - 1)}>← Назад</button>
            )}
            {step < total - 1 ? (
              <button type="button" className="wbi-bigbtn" onClick={() => go(step + 1)}>Дальше →</button>
            ) : (
              <button type="button" className="wbi-bigbtn" onClick={() => onDone?.()}>✅ Сделали — проверить</button>
            )}
          </div>
          <button type="button" className="wbi-peek" onClick={() => setListed(true)}>
            Показать все шаги списком
          </button>
        </div>
      )}
      {layout === "paged" && listed && (
        <button type="button" className="wbi-peek" onClick={() => { setListed(false); go(total - 1); }}>
          ✕ Свернуть обратно в пошаговый режим
        </button>
      )}
      {layout === "paged" && listed && (
        <div className="wbi-stepnav">
          <button type="button" className="wbi-bigbtn" onClick={() => onDone?.()}>✅ Сделали — проверить</button>
        </div>
      )}
    </div>
  );
}

/**
 * Кадры раздела Sales без подписей цены — для «💰 Продажа и цена»
 * (`SaleSteps`, `?stage=sale`). Живут здесь, чтобы кадры инструкции
 * оставались в одном файле (тест guide-order-flow).
 */
export function SaleScreens() {
  return (
    <>
    <div className="wbi-how">
      <b>С телефона</b>
      <figure className="wbi-figure wbi-shot">
        <img src="/guide/wb-step7-menu.png" alt="Боковое меню пасса: пункт Sales" loading="lazy" decoding="async" />
        <figcaption>В боковом меню пасса выберите <b>Sales</b>.</figcaption>
      </figure>
      <figure className="wbi-figure wbi-shot">
        <img src="/guide/wb-step6-sales.png" alt="Вкладка Sales: Item for sale, Price, Managed pricing, Save Changes" loading="lazy" decoding="async" />
        <figcaption><b>Item for sale</b> включён, в <b>Price</b> — ваша цена, <b>Managed pricing</b> отключён, внизу <b>Save Changes</b>.</figcaption>
      </figure>
    </div>

    <div className="wbi-how">
      <b>С компьютера</b>
      <figure className="wbi-figure wbi-wide">
        <img src="/guide/wb-pc-passmenu.jpg" alt="Страница пасса: в меню слева пункт Sales" loading="lazy" decoding="async" />
        <figcaption>Откройте пасс — в меню слева выберите <b>Sales</b>.</figcaption>
      </figure>
      <figure className="wbi-figure wbi-wide">
        <img src="/guide/wb-pc-salestab.jpg" alt="Вкладка Sales на компьютере: Item for sale, Price, Managed pricing, Save Changes" loading="lazy" decoding="async" />
        <figcaption>То же самое на компьютере: продажа, цена, Managed pricing выключен, <b>Save Changes</b>.</figcaption>
      </figure>
    </div>
    </>
  );
}
