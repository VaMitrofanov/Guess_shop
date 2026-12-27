"use client";

/**
 * «Сделаем пасс за тебя» — ветка инструкции V2 по Open Cloud ключу.
 *
 * Зачем: половина застрявших заказов — это «пасса нет» (28 из 54 в живой
 * диагностике). Ключ решает ровно этот случай: покупатель выпускает его в
 * Creator Hub, вставляет сюда, а пасс нужной цены создаётся сам и сразу встаёт
 * в продажу. С 21.09.2026 закрытая игра тоже не помеха: опыт ищется и среди
 * закрытых (инвентарь плейсов), а если инвентарь спрятан — просим ссылку на игру.
 *
 * Кадры сняты с экрана владельца 06.09.2026 (`public/guide/wb-key-*`), рамки
 * расставлены по замерам, а не на глаз. Ползунок Experience Restrictions
 * намеренно НЕ обведён: обведённое жмут не читая, а он только всё усложняет.
 *
 * Ключ уходит на наш роут и дальше транзитом на SG-мост. С 06.09.2026 он
 * ХРАНИТСЯ (решение владельца): зашифрованным, чтобы чинить созданный пасс без
 * покупателя и создавать пасс сразу на следующем заказе. Текст поля обязан это
 * говорить — обещание «нигде не сохраняется» перестало быть правдой.
 * Метод живёт под флагом `GAMEPASS_AUTOCREATE` (см. gamepass-autocreate-flag).
 */

import CopyKeyForm from "@/components/CopyKeyForm";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  platformFromBrowser,
  rememberPlatform,
  storedPlatform,
  type GuidePlatform,
} from "@/lib/device-platform";
import type { CreateTarget, OwnedPass } from "@/lib/gamepass-plan";
import { keyCreateSuccessText, keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, KEY_RECHECK_LABEL } from "@/lib/gamepass-create-messages";
import { showsPlaceHelp, showsScopeFix } from "../../../bots/shared/no-place";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "../../../bots/shared/key-scopes";
import { KEY_FORM_STAGE } from "../../../bots/shared/key-origin";
import { KEY_FORM_BUTTON, KEY_FORM_URL, KEY_SAFE_TITLE, KEY_AGREEMENTS_NOTE, keyCreateSteps, keyLinkSteps, KEY_MANUAL_NOTE, keyRights, KEY_SAFE_LINES, scopeHelp } from "../../../bots/shared/key-steps";
import KeyText from "@/components/KeyLine";
import type { GamesVisibility } from "../../../bots/shared/roblox-owned-games";

/**
 * Заголовки шагов. Сами шаги — `keyCreateSteps`, общие с ботами и чатом WB:
 * здесь к ним только кадры. Второе право — отдельный шаг, а не приписка под
 * первым: 28 человек из 130 так и не добавили его (25.12.2026).
 */
const STEP_TITLES = [
  "Откройте Create",
  "Создайте ключ",
  "Добавьте game-passes",
  "Добавьте universe",
  "Проверьте и сохраните",
] as const;
const KEY_STEPS = STEP_TITLES.length;
/** Анимация проверки: ответ приходит быстрее, чем читается строка. */
const SCAN_MIN_MS = 2200;
const SCAN_STEP_MS = 750;

interface CreatedPass { gamePassId: number; priceInRobux: number; name?: string }

export interface KeyCreateProps {
  /** Что создаём по ключу: стандартные пассы под номинал (`createTargetsFor`: 800 → 500 + 300). */
  targets: CreateTarget[];
  /** Ник аккаунта — по нему мост находит опыт, на котором создавать пасс. */
  nick: string;
  /** Код WB: по нему сервер вешает след создания на заказ (события + заметка). */
  code?: string;
  /** Догадка сервера «телефон или компьютер» — только для кадров. */
  initialPlatform?: GuidePlatform;
  /** Созданные пассы уходят в план заказа — дальше человек жмёт «Подтвердить». */
  onCreated: (passes: OwnedPass[]) => void;
  /**
   * Ключ с другого аккаунта: «Робуксы на <владельца ключа>» — родитель
   * перепроверяет этот ник и возвращает форму с тем же ключом (11.12.2026).
   */
  onSwitchNick?: (owner: string, key: string) => void;
  /** Ключ, принесённый с прошлого ника: форма сразу запускает создание. */
  carriedKey?: string;
  /** Что показала проверка ника — от неё зависит второе право ключа (`key-scopes.ts`). */
  gamesVisibility?: GamesVisibility | null;
}

/**
 * Выбор блока universe (кадр владельца, 11.12.2026): в списке по «universe»
 * первой стоит legacy-universes — с ней нужное право не появится.
 */
function UniverseFrame() {
  return (
    <figure className="wbi-figure" style={{ margin: "10px 0 12px" }}>
      <span className="wbi-anno">
        <img src="/guide/wb-key-m-app-universe.jpg" alt="Список Select API System: universe и legacy-universes" loading="lazy" decoding="async" />
        <span className="wbi-box g spot" style={{ left: "11.6%", top: "66.5%", width: "71%", height: "17%" }} />
        <span className="wbi-box r" style={{ left: "11.6%", top: "49.8%", width: "71%", height: "16%" }} />
        <span className="wbi-tip g" style={{ left: "68%", top: "75%" }}>← ВЫБЕРИТЕ</span>
        <span className="wbi-tip r" style={{ left: "68%", top: "57.8%" }}>НЕ ЭТОТ</span>
        <span className="wbi-box r" style={{ left: "11.6%", top: "86%", width: "71%", height: "13%" }} />
        <span className="wbi-tip r" style={{ left: "68%", top: "92.5%" }}>НЕ ЭТОТ</span>
      </span>
      <figcaption>
        Нужна строка ровно <b>universe</b>. <b>legacy-universes</b> над ней и <b>universe-analytics</b> ниже — не она.
      </figcaption>
    </figure>
  );
}

/** Две плашки, которые должны стоять в ключе, и похожая, которая не подойдёт. */
function RightsFrame() {
  return (
    <figure className="wbi-figure plain" style={{ margin: "10px 0 12px" }}>
      <img src="/guide/wb-key-rights.jpg" alt={`Права ключа: ${GAMEPASS_WRITE} и ${UNIVERSE_WRITE}`} loading="lazy" decoding="async" />
    </figure>
  );
}

/** Ключу не хватает прав: что отмечено сейчас и как поправить тот же ключ. */
function KeyFix({ error, scopes, platform, onRetry, canRetry, onForm }: {
  error: string | null;
  scopes: string[] | null;
  platform: GuidePlatform;
  onRetry: () => void;
  canRetry: boolean;
  onForm: () => void;
}) {
  const help = scopeHelp(error, scopes, platform);
  const rights = keyRights(scopes);
  return (
    <>
      <div className="wbi-ok">
        <KeyLine line={help.lead} />
        {rights.length > 0 && (
          <ul className="wbi-rights">
            {rights.map((r) => (
              <li key={r.right}>
                {r.ok ? "✓" : "✕"} <code className="wbi-code">{r.right}</code>
                {r.instead ? <> — сейчас вместо него <code className="wbi-code">{r.instead}</code></> : r.ok ? null : " — нет"}
              </li>
            ))}
          </ul>
        )}
        <ol className="wbi-ol" style={{ marginTop: 8 }}>
          {help.steps.map((step) => <li key={step}><KeyLine line={step} /></li>)}
        </ol>
        {platform === "mobile" && (
          <figure className="wbi-figure" style={{ margin: "4px 0 12px" }}>
            <span className="wbi-anno">
              <img src="/guide/wb-key-m-app-keys.jpg" alt="API Extensions: список API Keys, ключи замазаны" loading="lazy" decoding="async" />
              <span className="wbi-box g spot" style={{ left: "4.2%", top: "54.8%", width: "92%", height: "15.6%" }} />
              <span className="wbi-tip g caret" style={{ left: "50%", top: "50.5%" }}>НАЖМИТЕ НА СВОЙ КЛЮЧ</span>
            </span>
            <figcaption>Список <b>API Keys</b> — под синей кнопкой. Нажмите на ключ, который присылали.</figcaption>
          </figure>
        )}
        <RightsFrame />
        <a className="wbi-bigbtn" href={KEY_FORM_URL} target="_blank" rel="noopener noreferrer" onClick={onForm}>🔑 Новый ключ — права уже стоят</a>
        Ключ уже в поле. Сохранили права — жмите кнопку ниже. Сделали вместо этого новый ключ — вставьте его в поле выше.
      </div>
      <button className="wbi-bigcheck" style={{ marginTop: 12 }} onClick={onRetry} disabled={!canRetry}>
        {KEY_RECHECK_LABEL}
      </button>
    </>
  );
}

export default function KeyCreate({ targets, nick, code, initialPlatform = "mobile", onCreated, onSwitchNick, carriedKey, gamesVisibility }: KeyCreateProps) {
  const [platform, setPlatform] = useState<GuidePlatform>(initialPlatform);
  /** Первым — форма с готовыми правами; шаги руками — кто не смог её открыть. */
  const [manual, setManual] = useState(false);
  useEffect(() => {
    // `&how=app` — из ботов по кнопке «📸 В приложении»: сразу шаги руками.
    if (new URLSearchParams(window.location.search).get("how") === "app") setManual(true);
    const chosen = storedPlatform();
    if (chosen) { setPlatform(chosen); return; }
    const guess = platformFromBrowser();
    if (guess) setPlatform(guess);
  }, []);
  // Выбор устройства общий с пошаговой инструкцией: ключ GUIDE_PLATFORM_KEY один.
  const choose = useCallback((p: GuidePlatform) => { setPlatform(p); rememberPlatform(p); }, []);
  const isMob = platform === "mobile";
  const steps = keyCreateSteps("site", platform);

  /** Текущий шаг выпуска ключа. `KEY_STEPS` — сколько их всего. */
  const [kstep, setKstep] = useState(0);
  /**
   * Шаг — в начало экрана (11.12.2026, ревью пути клиента). На iPhone заголовок
   * каждого шага стоял на 766 px из 932: над ним висели пояснение, «что такое
   * ключ» и выбор устройства, и картинку шага человек видел только прокруткой.
   * Пояснение и выбор устройства — только на первом шаге, а «Дальше» уводит
   * экран к началу следующего шага.
   */
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const firstStepRender = useRef(true);
  useEffect(() => {
    if (firstStepRender.current) { firstStepRender.current = false; return; }
    stepsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [kstep, manual]);
  /** Человек дошёл до поля: шаги свёрнуты, на экране только ввод. */
  const [atField, setAtField] = useState(Boolean(carriedKey));
  const [apiKey, setApiKey] = useState(carriedKey ?? "");
  // Счётчик шагов (11.12.2026): на каком шаге из пяти бросают — событие
  // GUIDE_OPENED со stage `key-N` / `key-field` в заказ по коду.
  const noteStage = useCallback((stage: string) => {
    if (!code) return;
    void fetch("/api/wb-code/opened", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, stage }),
      keepalive: true,
    }).catch(() => undefined);
  }, [code]);
  useEffect(() => {
    noteStage(atField ? "key-field" : manual ? `key-${kstep + 1}` : "key-link");
  }, [noteStage, kstep, atField, manual]);
  /** Открыл готовую форму или забрал ссылку — ключ будет сделан по ней (`key-origin.ts`). */
  const noteForm = () => noteStage(KEY_FORM_STAGE);
  /** Ник владельца ключа, когда ключ оказался с другого аккаунта. */
  const [keyOwner, setKeyOwner] = useState<string | null>(null);
  /** Права ключа по ответу Roblox: показываем, что именно отмечено. */
  const [scopes, setScopes] = useState<string[] | null>(null);
  const [phase, setPhase] = useState<"idle" | "scanning" | "done">("idle");
  const [scanStep, setScanStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** Годный ключ отложен (`parked-key.ts`): воркер применит его сам. */
  const [parked, setParked] = useState(false);
  const [created, setCreated] = useState<CreatedPass[]>([]);
  /** Ссылка на игру — когда по нику игры не видны (закрытый инвентарь). */
  const [gameRef, setGameRef] = useState("");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  const prices = targets.map((t) => t.price);

  const run = useCallback(async (withGame?: string) => {
    const key = apiKey.trim();
    if (!key) {
      setError("bad_key");
      setPhase("done");
      return;
    }
    setError(null);
    setParked(false);
    setKeyOwner(null);
    setScopes(null);
    setCreated([]);
    setPhase("scanning");
    setScanStep(0);
    timers.current.forEach(clearTimeout);
    timers.current = [
      setTimeout(() => setScanStep(1), SCAN_STEP_MS),
      setTimeout(() => setScanStep(2), SCAN_STEP_MS * 2),
    ];

    const started = Date.now();
    try {
      const res = await fetch("/api/roblox/gamepass-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key, nick, code, targets: prices,
          ...(withGame?.trim() ? { gameRef: withGame.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; created?: CreatedPass[]; parked?: boolean; keyOwner?: string; scopes?: string[] }
        | null;
      await new Promise((r) => setTimeout(r, Math.max(0, SCAN_MIN_MS - (Date.now() - started))));

      if (data?.ok && Array.isArray(data.created) && data.created.length > 0) {
        // Ключ больше не нужен — стираем его из поля сразу после удачи.
        setApiKey("");
        setCreated(data.created);
        setPhase("done");
        onCreated(
          data.created.map((p) => ({
            gamepassId: String(p.gamePassId),
            name: p.name || `Пасс ${p.priceInRobux}`,
            price: p.priceInRobux,
            isForSale: true,
          })),
        );
        return;
      }
      const failCode = data?.error ?? "roblox_error";
      setParked(Boolean(data?.parked));
      setKeyOwner(typeof data?.keyOwner === "string" ? data.keyOwner : null);
      setScopes(Array.isArray(data?.scopes) ? data.scopes : null);
      setError(failCode);
      setPhase("done");
      // Нет игры — почти всегда новый аккаунт без плейса: зовём админов
      // (20.10.2026). Шаги Studio страница покажет сама.
      if (showsPlaceHelp(failCode)) {
        void fetch("/api/wb-code/place-help", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, nick, verdict: failCode }),
        }).catch(() => {});
      }
    } catch {
      setError("network");
      setPhase("done");
    }
  }, [apiKey, nick, code, prices, onCreated]);

  // Ключ принесён с прошлого ника — создаём сразу, второй раз ничего не жмём.
  const carriedRun = useRef(false);
  useEffect(() => {
    if (!carriedKey || carriedRun.current) return;
    carriedRun.current = true;
    void run();
  }, [carriedKey, run]);

  const verdict = !error ? null
    : error === "key_other_account" && keyOwner && onSwitchNick ? keyOtherAccountVerdict(keyOwner, nick)
    : parked ? keyParkedVerdict(error, { autoRetry: Boolean(code) }) : keyCreateVerdict(error);
  /**
   * Всё создано: план уже пересчитан, форма и шаги больше не нужны.
   * `targets` — эталонный набор под номинал и после создания не пустеет
   * (до 11.12.2026 сравнение с пустым набором не срабатывало никогда, и над
   * «Готово — пасс создан» висело пустое поле ключа с кнопкой «Создать»).
   */
  const finished = created.length > 0 && created.length >= targets.length;
  /**
   * Форму прячем только когда пасс создан. До 12.12.2026 её прятали и при
   * сбое Roblox («ключ принят, дальше мы сами»), а пасс так и не появлялся:
   * теперь поле и кнопка остаются — можно повторить или вставить новый ключ.
   */
  const settled = finished;
  const scanLines = [
    <>Проверяем ключ в Roblox</>,
    <>Ищем игры аккаунта <b>{nick}</b>, скрытые тоже</>,
    <>Создаём {prices.length > 1 ? "геймпассы" : "геймпасс"} и ставим в продажу</>,
  ];

  return (
    <section className="wbi-keyzone">
      <span className="k">{finished ? "✅ ГЕЙМПАСС ГОТОВ" : "🔑 СДЕЛАЕМ ЗА ВАС"}</span>
      <h3>{finished ? "Сделали за вас" : "Пришлите ключ — остальное на нас"}</h3>
      {!settled && kstep === 0 && !atField && (
      <p>
        Мы подготовили форму, где всё нужное уже отмечено: останется вписать имя и нажать кнопку. Это
        минута, прямо с телефона.{" "}
        {gamesVisibility === "none" ? "Игры у вас пока нет — её мы тоже создадим сами." : "Игру мы найдём сами, а не найдём — создадим."}
      </p>
      )}

      {!settled && !atField && !manual && (
      <div className="wbi-keysteps">
        <div className="wbi-helper-in">
          <ol className="wbi-ol">
            {keyLinkSteps("site").map((step) => <li key={step}><KeyLine line={step} /></li>)}
          </ol>
          <div className="wbi-stepnav">
            {/* Форма откроется рядом, а здесь человека уже ждёт поле для ключа. */}
            <a className="wbi-bigbtn" href={KEY_FORM_URL} target="_blank" rel="noopener noreferrer" onClick={() => { noteForm(); setAtField(true); }}>
              {KEY_FORM_BUTTON}
            </a>
            <CopyKeyForm className="wbi-ghostbtn" onCopy={noteForm} />
          </div>
          <div className="wbi-ok">
            <b>{KEY_SAFE_TITLE}</b>
            <ul style={{ margin: "8px 0 0", paddingLeft: 20, display: "grid", gap: 6, listStyle: "disc" }}>
              {KEY_SAFE_LINES.map((line) => <li key={line}>{line}.</li>)}
            </ul>
          </div>
          <p className="wbi-keyhint" style={{ marginTop: 14 }}><KeyLine line={KEY_AGREEMENTS_NOTE} /></p>
          <div className="wbi-stepnav">
            <button type="button" className="wbi-peek" onClick={() => setAtField(true)}>
              Ключ уже есть — сразу к полю
            </button>
            <button type="button" className="wbi-peek" onClick={() => setManual(true)}>
              {`${KEY_MANUAL_NOTE} →`}
            </button>
          </div>
        </div>
      </div>
      )}

      {!settled && !atField && manual && (
      <div className="wbi-keysteps" ref={stepsRef} style={{ scrollMarginTop: 8 }}>
        <div className="wbi-helper-in">
          {kstep === 0 && (
          <div className="wbi-devbar">
            <div className="wbi-seg" role="group" aria-label="Устройство, с которого делаете ключ">
              <button type="button" aria-pressed={isMob} onClick={() => choose("mobile")}>📱 Телефон</button>
              <button type="button" aria-pressed={!isMob} onClick={() => choose("pc")}>💻 Компьютер</button>
            </div>
            <span className="wbi-devhint">Кадры под ваше устройство. Не то — переключите.</span>
          </div>
          )}

          <div className="wbi-progress">
            <span className="k">Шаг {kstep + 1} из {KEY_STEPS}</span>
            <span className="d">{Array.from({ length: KEY_STEPS }, (_, i) => (
              <i key={i} className={i < kstep ? "done" : i === kstep ? "on" : ""} />
            ))}</span>
          </div>

          <div className="wbi-keyol">
            <div className="wbi-keystep">
              <b>{STEP_TITLES[kstep]}</b>
              <p className="wbi-t"><KeyLine line={steps[kstep]} /></p>
            {/* 1. Вход в Creator Hub. Кадры телефона `wb-key-m-app-*` — владелец,
                11.12.2026, iPhone, приложение Roblox: ☰ слева вверху → меню
                выезжает слева → Create в самом низу, под Learn. */}
            {kstep === 0 && (
            <>
              {isMob && (
              <figure className="wbi-figure app">
                <span className="wbi-anno">
                  <img src="/guide/wb-key-m-app-home.jpg" alt="Главный экран приложения Roblox: три полоски слева вверху" loading="lazy" decoding="async" />
                  <span className="wbi-box g spot" style={{ left: "2.6%", top: "11%", width: "10%", height: "34%" }} />
                  <span className="wbi-tip g" style={{ left: "24%", top: "28%" }}>← НАЖМИТЕ</span>
                </span>
                <figcaption>Три полоски <b>☰</b> — слева вверху, перед надписью ROBLOX.</figcaption>
              </figure>
              )}
              <figure className={isMob ? "wbi-figure app" : "wbi-figure"}>
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-app-menu.jpg" : "/guide/wb-key-pc-open.jpg"}
                    alt={isMob ? "Меню приложения Roblox: пункт Create в самом низу" : "Верхнее меню roblox.com: пункт Create"}
                    loading="lazy" decoding="async"
                  />
                  {isMob ? (
                    <>
                      <span className="wbi-box g spot" style={{ left: "4%", top: "54.3%", width: "25.6%", height: "10.2%" }} />
                      <span className="wbi-tip g" style={{ left: "41%", top: "59.4%" }}>← НАЖМИТЕ</span>
                    </>
                  ) : <span className="wbi-box g" style={{ left: "29.3%", top: "3.5%", width: "5.5%", height: "8.5%" }} />}
                </span>
                <figcaption>
                  {isMob
                    ? <>Меню выезжает слева. <b>Create</b> — в самом низу, под «Learn».</>
                    : <>Дальше всё происходит в Creator Hub.</>}
                </figcaption>
              </figure>
              <p className="wbi-keyhint"><KeyLine line={KEY_AGREEMENTS_NOTE} /></p>
            </>
            )}

            {/* 2. Поиск → API Extensions → Create API Key + имя */}
            {kstep === 1 && (
            <>
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-hub.jpg" : "/guide/wb-key-pc-hub.jpg"}
                    alt="Creator Hub: иконка поиска" loading="lazy" decoding="async"
                  />
                  {isMob
                    ? <span className="wbi-box g" style={{ left: "61%", top: "35%", width: "6%", height: "7%" }} />
                    : <span className="wbi-box g" style={{ left: "88.8%", top: "4.5%", width: "3.2%", height: "5.5%" }} />}
                </span>
                <figcaption>Лупа — вверху справа, рядом с колокольчиком.</figcaption>
              </figure>
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-app-search.jpg" : "/guide/wb-key-pc-search.jpg"}
                    alt="Поиск Creator Hub: набрано API, первая строка API Extensions" loading="lazy" decoding="async"
                  />
                  {isMob ? (
                    <>
                      <span className="wbi-box g nodot" style={{ left: "2%", top: "32.5%", width: "95.5%", height: "17%" }} />
                      <span className="wbi-box g spot" style={{ left: "2.2%", top: "73%", width: "38.5%", height: "25.5%" }} />
                      <span className="wbi-tip g" style={{ left: "62%", top: "59%" }}>↑ НАПИШИТЕ API</span>
                      <span className="wbi-tip g" style={{ left: "62%", top: "86%" }}>← ЭТОТ ПУНКТ</span>
                    </>
                  ) : <span className="wbi-box g" style={{ left: "6.2%", top: "22.5%", width: "26%", height: "9.5%" }} />}
                </span>
                <figcaption>Первая строка в разделе <b>Hub</b> — <b>API Extensions</b>. В боковом меню её нет.</figcaption>
              </figure>
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-createkey.jpg" : "/guide/wb-key-pc-createkey.jpg"}
                    alt="Страница API Keys: кнопка Create API Key" loading="lazy" decoding="async"
                  />
                  {isMob
                    ? <span className="wbi-box g" style={{ left: "27.5%", top: "87.5%", width: "41%", height: "5.5%" }} />
                    : <span className="wbi-box g" style={{ left: "50.7%", top: "63.6%", width: "10.8%", height: "4.3%" }} />}
                </span>
                <figcaption>Ключей у вас пока нет — так и должно быть.</figcaption>
              </figure>
              {isMob && (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-app-name.jpg" alt="Окно New API Key: поле Name" loading="lazy" decoding="async" />
                    <span className="wbi-box g spot nodot" style={{ left: "10.8%", top: "72.5%", width: "78.4%", height: "22%" }} />
                    <span className="wbi-tip g" style={{ left: "72%", top: "83.5%" }}>ХОТЬ «1»</span>
                  </span>
                  <figcaption>Имя <b>обязательное</b>, но любое — на работу ключа оно не влияет.</figcaption>
                </figure>
              )}
              <p className="wbi-keyhint">
                Roblox пишет <b>inappropriate content</b>? Его фильтр не пропустил имя — сотрите имя и описание,
                впишите <span className="wbi-pill">1</span> и сохраните ещё раз.
              </p>
            </>
            )}

            {/* 3. Первое право: game-pass:write */}
            {kstep === 2 && (
            <>
              {isMob && (
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img src="/guide/wb-key-m-app-select.jpg" alt="Раздел Access Permissions: поле Select API System" loading="lazy" decoding="async" />
                  <span className="wbi-box g spot nodot" style={{ left: "10.8%", top: "22.5%", width: "72.4%", height: "21.5%" }} />
                  <span className="wbi-tip g" style={{ left: "38%", top: "53%" }}>↑ НАПИШИТЕ PASS</span>
                </span>
                <figcaption>Поле — во 2-м разделе, <b>Access Permissions</b>, сразу под именем ключа.</figcaption>
              </figure>
              )}
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-system.jpg" : "/guide/wb-key-pc-system.jpg"}
                    alt="Список API System: game-passes и legacy-game-passes" loading="lazy" decoding="async"
                  />
                  {isMob ? (
                    <>
                      <span className="wbi-box g" style={{ left: "11%", top: "20%", width: "34%", height: "8.5%" }} />
                      <span className="wbi-box r" style={{ left: "11%", top: "31.5%", width: "42%", height: "8.5%" }} />
                    </>
                  ) : (
                    <>
                      <span className="wbi-box g" style={{ left: "10.5%", top: "70%", width: "25%", height: "7%" }} />
                      <span className="wbi-box r" style={{ left: "10.5%", top: "77.4%", width: "25%", height: "7%" }} />
                    </>
                  )}
                </span>
                <figcaption>Верхний — нужный. Нижний, с приставкой <b>legacy</b>, — нет.</figcaption>
              </figure>
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-ops.jpg" : "/guide/wb-key-pc-ops.jpg"}
                    alt={`Рамка прав ключа с плашкой ${GAMEPASS_WRITE}`} loading="lazy" decoding="async"
                  />
                  {isMob
                    ? <span className="wbi-box g" style={{ left: "16%", top: "74.8%", width: "37.5%", height: "9.8%" }} />
                    : <span className="wbi-box g" style={{ left: "63.7%", top: "71%", width: "10.8%", height: "12.5%" }} />}
                </span>
                <figcaption>
                  <b>Должна появиться плашка {GAMEPASS_WRITE}.</b> Рядом стоит и read — не страшно. Рамка пустая —
                  право не добавилось, нажмите на неё ещё раз. Серый ползунок не трогайте.
                </figcaption>
              </figure>
            </>
            )}

            {/* 4. Второе право: universe:write — у всех (владелец 12.12.2026):
                игру, если её нет или не видно, создаём сами. Второй блок
                добавляют тем же полем Select API System, отдельной кнопки нет. */}
            {kstep === 3 && (
            <>
              <UniverseFrame />
              <RightsFrame />
              <p className="wbi-keyhint">
                Это право нужно, чтобы мы сами создали игру, если у вас её нет или её не видно.
              </p>
            </>
            )}

            {/* 5. Save & Generate Key → Copy */}
            {kstep === 4 && (
            <>
              <RightsFrame />
              {isMob && (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-app-save.jpg" alt="Низ формы ключа: синяя кнопка Save & Generate Key" loading="lazy" decoding="async" />
                    <span className="wbi-box g spot" style={{ left: "6.9%", top: "86.2%", width: "46.8%", height: "11%" }} />
                    <span className="wbi-tip g" style={{ left: "68%", top: "91.7%" }}>← НАЖМИТЕ</span>
                  </span>
                  <figcaption>
                    Синяя кнопка — в самом низу формы, под разделом <b>Security</b> (его не трогайте). У вас на ней
                    может быть написано просто <b>Create</b>.
                  </figcaption>
                </figure>
              )}
              {isMob ? (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-warning.jpg" alt="Окно Important Security Warning с галочкой" loading="lazy" decoding="async" />
                    <span className="wbi-box g" style={{ left: "13%", top: "79.5%", width: "63%", height: "5%" }} />
                    <span className="wbi-box g" style={{ left: "40%", top: "87.8%", width: "53%", height: "7%" }} />
                  </span>
                  <figcaption>Без галочки <b>I understand the security risks</b> кнопка не сработает.</figcaption>
                </figure>
              ) : (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-pc-save.jpg" alt="Кнопка Save and Generate Key" loading="lazy" decoding="async" />
                    <span className="wbi-box g" style={{ left: "79.7%", top: "50%", width: "17.2%", height: "31%" }} />
                  </span>
                  <figcaption>
                    Кнопка в правом верхнем углу формы, на ней может быть просто <b>Create</b>. После неё Roblox покажет окно{" "}
                    <b>Important Security Warning</b> — там нужна галочка <b>I understand the security risks</b>.
                  </figcaption>
                </figure>
              )}
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-copy.jpg" : "/guide/wb-key-pc-copy.jpg"}
                    alt="Готовый ключ и кнопка Copy Key To Clipboard" loading="lazy" decoding="async"
                  />
                  {isMob
                    ? <span className="wbi-box g" style={{ left: "8%", top: "86.2%", width: "48%", height: "7.5%" }} />
                    : <span className="wbi-box g" style={{ left: "79%", top: "11.8%", width: "17%", height: "11%" }} />}
                </span>
                <figcaption>
                  Жмите <b>Copy Key To Clipboard</b> и возвращайтесь сюда. Не нажимайте синюю кнопку
                  второй раз — она выпускает новый ключ, и уже скопированный перестаёт работать.
                </figcaption>
              </figure>
            </>
            )}
            </div>
          </div>

          <div className="wbi-stepnav">
            <div className="wbi-stepnav-row">
              {kstep > 0 && (
                <button type="button" className="wbi-ghostbtn" onClick={() => setKstep((s) => s - 1)}>← Назад</button>
              )}
              <button
                type="button"
                className="wbi-bigbtn"
                onClick={() => (kstep < KEY_STEPS - 1 ? setKstep((s) => s + 1) : setAtField(true))}
              >
                {kstep < KEY_STEPS - 1 ? "Дальше →" : "Ключ у меня →"}
              </button>
            </div>
            <button type="button" className="wbi-peek" onClick={() => setAtField(true)}>
              Ключ уже есть — сразу к полю
            </button>
          </div>
        </div>
      </div>
      )}

      {/* ── Поле ключа ───────────────────────────────────────────────── */}
      {!settled && atField && (
      <div className="wbi-keyfield">
        <label htmlFor="rb-apikey">Вставьте ключ сюда</label>
        <p className="wbi-keyhint">
          {/* Состав набора не расписываем (владелец 14.12.2026): по ключу 800 R$ —
              это пассы на 500 и 300, человеку важна только сумма. */}
          Создадим {prices.length > 1 ? "геймпассы" : "геймпасс"} на <b>{targets.reduce((sum, t) => sum + t.amount, 0).toLocaleString("ru-RU")} R$</b> сами и сразу
          поставим {prices.length > 1 ? "их" : "его"} в продажу. Ключ хранится у нас
          зашифрованным — чтобы поправить геймпасс без вас и сделать всё сразу в следующий раз.
          Доступа к аккаунту он не даёт.
        </p>
        {!manual && !apiKey.trim() ? (
          <>
            {/* Форма открыта в соседней вкладке: что в ней нажать, видно и здесь. */}
            <ol className="wbi-ol">
              {keyLinkSteps("site").slice(1).map((step) => <li key={step}><KeyLine line={step} /></li>)}
            </ol>
            <p className="wbi-keyhint">
              <a href={KEY_FORM_URL} target="_blank" rel="noopener noreferrer" onClick={noteForm} style={{ color: "#c9bbff", textDecoration: "underline" }}>🔑 Открыть форму ещё раз</a>
            </p>
          </>
        ) : (
          /* «Так должно быть»: ровно два права, у всех одинаково. */
          <ul className="wbi-rights">
            {[GAMEPASS_WRITE, UNIVERSE_WRITE].map((right) => <li key={right}>✓ <code className="wbi-code">{right}</code></li>)}
          </ul>
        )}
        <textarea
          id="rb-apikey"
          className="wbi-sinput wbi-keyinput"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="Длинная строка из букв и цифр"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={3}
        />
        <button className="wbi-bigcheck" onClick={() => void run()} disabled={phase === "scanning"}>
          {phase === "scanning" ? "Создаём…" : `🔑 Создать ${prices.length > 1 ? "пассы" : "пасс"} по ключу`}
        </button>
        <button type="button" className="wbi-peek" onClick={() => { setAtField(false); setKstep(0); }}>
          Показать шаги ещё раз
        </button>
      </div>
      )}

      {/* ── Анимация проверки ────────────────────────────────────────── */}
      {phase === "scanning" && (
        <div className="wbi-scan">
          <div className="wbi-scan-h">
            <span className="wbi-ava lg spin" aria-hidden="true">🔑</span>
            <div>
              <div className="t">Проверяем ключ…</div>
              <div className="s">Обычно это пара секунд.</div>
            </div>
          </div>
          <div className="wbi-scanlines">
            {scanLines.map((line, i) => (
              <div key={i} className={`wbi-scanline${scanStep >= i ? " on" : ""}${scanStep > i ? " done" : ""}`}>
                <span className="m">{scanStep > i ? "✓" : i + 1}</span><span>{line}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Вердикт ──────────────────────────────────────────────────── */}
      {phase === "done" && created.length > 0 && (
        <div className="wbi-ok">
          <b>Готово — {created.length > 1 ? "пассы созданы" : "пасс создан"}.</b>{" "}
          {keyCreateSuccessText(created.map((c) => c.priceInRobux), nick)} Ничего больше делать не нужно —
          подтвердите заказ выше.
        </div>
      )}
      {phase === "done" && verdict && (
        <>
          <div className="wbi-warn">
            {/* Правится правами ключа: что не так и что нажать — в рамке ниже. */}
            <b>{verdict.title}.</b>{showsPlaceHelp(error) || showsScopeFix(error) ? null : <> {verdict.text}</>}
          </div>
          {verdict.switchTo && onSwitchNick && (
            <button
              className="wbi-bigcheck"
              style={{ marginTop: 12 }}
              onClick={() => onSwitchNick(verdict.switchTo as string, apiKey.trim())}
            >
              {`✅ Да, робуксы на ${verdict.switchTo}`}
            </button>
          )}
          {/* Не хватает прав — любых: правим ТОТ ЖЕ ключ, игру создаём сами.
              Studio отсюда убран (25.12.2026, ключ — первым всегда): поле
              ссылки ниже — если игра у человека всё-таки есть. */}
          {(showsPlaceHelp(error) || showsScopeFix(error)) && (
            <div style={{ marginTop: 12 }}>
              <KeyFix error={error} scopes={scopes} platform={platform} onRetry={() => void run()} canRetry={Boolean(apiKey.trim())} onForm={noteForm} />
            </div>
          )}
          {verdict.needsGameLink && apiKey.trim() && (
            <div className="wbi-keyfield" style={{ marginTop: 12 }}>
              <label htmlFor="rb-gameref">{error === "games_hidden" ? "Или проще — вставьте ссылку на свою игру" : showsPlaceHelp(error) ? "Игра всё-таки есть? Вставьте ссылку на неё" : "Ссылка на вашу игру"}</label>
              <input
                id="rb-gameref"
                className="wbi-sinput"
                value={gameRef}
                onChange={(e) => setGameRef(e.target.value)}
                placeholder="https://create.roblox.com/dashboard/creations/experiences/…"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                inputMode="url"
              />
              <button
                className="wbi-bigcheck"
                onClick={() => void run(gameRef)}
                disabled={!gameRef.trim()}
              >
                {`🔑 Создать ${prices.length > 1 ? "пассы" : "пасс"} в этой игре`}
              </button>
            </div>
          )}
          {/* Ошибка называет шаг — кнопка ведёт ровно на него, а не в начало. */}
          {verdict.step !== undefined && (
            <button
              className="wbi-bigbtn"
              style={{ marginTop: 12 }}
              onClick={() => { setManual(true); setAtField(false); setKstep(verdict.step ?? 0); setPhase("idle"); setError(null); }}
            >
              {verdict.action ?? "Показать шаги ещё раз"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

const KeyLine = ({ line }: { line: string }) => <KeyText line={line} codeClass="wbi-code" />;
