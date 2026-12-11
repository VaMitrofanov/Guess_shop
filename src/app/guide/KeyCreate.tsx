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

import { useCallback, useEffect, useRef, useState } from "react";
import {
  platformFromBrowser,
  rememberPlatform,
  storedPlatform,
  type GuidePlatform,
} from "@/lib/device-platform";
import type { CreateTarget, OwnedPass } from "@/lib/gamepass-plan";
import { keyCreateSuccessText, keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict } from "@/lib/gamepass-create-messages";
import { scopeHelp, showsPlaceHelp } from "../../../bots/shared/no-place";
import { keyExtraScope } from "../../../bots/shared/key-scopes";
import type { GamesVisibility } from "../../../bots/shared/roblox-owned-games";
import PlaceSteps from "./PlaceSteps";

/** Шагов выпуска ключа — столько же, сколько экранов у Roblox на этом пути. */
const KEY_STEPS = 5;
/** Анимация проверки: ответ приходит быстрее, чем читается строка. */
const SCAN_MIN_MS = 2200;
const SCAN_STEP_MS = 750;

interface CreatedPass { gamePassId: number; priceInRobux: number; name?: string }

export interface KeyCreateProps {
  /** Что нужно создать: одна цена — один пасс, две — пара под номинал 2000. */
  targets: CreateTarget[];
  /** Ник аккаунта — по нему мост находит опыт, на котором создавать пасс. */
  nick: string;
  /** Код WB: по нему сервер вешает след создания на заказ (события + заметка). */
  code?: string;
  /** Догадка сервера «телефон или компьютер» — только для кадров. */
  initialPlatform?: GuidePlatform;
  /** Созданные пассы уходят в план заказа — дальше человек жмёт «Подтвердить». */
  onCreated: (passes: OwnedPass[]) => void;
  /** Ключ принят и отложен (сбой Roblox): человеку больше делать нечего. */
  onSettled?: () => void;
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
 * Выбор системы universe (кадр владельца, 11.12.2026): в списке по «universe»
 * первой стоит legacy-universes — с ней universe:write не появится.
 */
function UniverseFrame() {
  return (
    <figure className="wbi-figure" style={{ margin: "10px 0 12px" }}>
      <span className="wbi-anno">
        <img src="/guide/wb-key-m-app-universe.jpg" alt="Список Select API System: universe и legacy-universes" loading="lazy" decoding="async" />
        <span className="wbi-box g spot" style={{ left: "11.6%", top: "66.5%", width: "71%", height: "17%" }} />
        <span className="wbi-box r" style={{ left: "11.6%", top: "49.8%", width: "71%", height: "16%" }} />
        <span className="wbi-tip g" style={{ left: "68%", top: "75%" }}>← ВЫБЕРИ</span>
        <span className="wbi-tip r" style={{ left: "68%", top: "57.8%" }}>НЕ ЭТОТ</span>
      </span>
      <figcaption>Нужна строка ровно <b>universe</b>. <b>legacy-universes</b> над ней — не она.</figcaption>
    </figure>
  );
}

export default function KeyCreate({ targets, nick, code, initialPlatform = "mobile", onCreated, onSettled, onSwitchNick, carriedKey, gamesVisibility }: KeyCreateProps) {
  /** Второе право ключа: игры видны — не нужно; скрыты — инвентарь; нет — universe:write. */
  const extraScope = keyExtraScope(gamesVisibility);
  const [platform, setPlatform] = useState<GuidePlatform>(initialPlatform);
  useEffect(() => {
    const chosen = storedPlatform();
    if (chosen) { setPlatform(chosen); return; }
    const guess = platformFromBrowser();
    if (guess) setPlatform(guess);
  }, []);
  // Выбор устройства общий с пошаговой инструкцией: ключ GUIDE_PLATFORM_KEY один.
  const choose = useCallback((p: GuidePlatform) => { setPlatform(p); rememberPlatform(p); }, []);
  const isMob = platform === "mobile";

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
  }, [kstep]);
  /** Человек дошёл до поля: шаги свёрнуты, на экране только ввод. */
  const [atField, setAtField] = useState(Boolean(carriedKey));
  const [apiKey, setApiKey] = useState(carriedKey ?? "");
  // Счётчик шагов (11.12.2026): на каком шаге из пяти бросают — событие
  // GUIDE_OPENED со stage `key-N` / `key-field` в заказ по коду.
  useEffect(() => {
    if (!code) return;
    const stage = atField ? "key-field" : `key-${kstep + 1}`;
    void fetch("/api/wb-code/opened", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, stage }),
      keepalive: true,
    }).catch(() => undefined);
  }, [code, kstep, atField]);
  /** Ник владельца ключа, когда ключ оказался с другого аккаунта. */
  const [keyOwner, setKeyOwner] = useState<string | null>(null);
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
        | { ok?: boolean; error?: string; created?: CreatedPass[]; parked?: boolean; keyOwner?: string }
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
      if (data?.parked && keyParkedVerdict(failCode).done) onSettled?.();
      setKeyOwner(typeof data?.keyOwner === "string" ? data.keyOwner : null);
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
  }, [apiKey, nick, code, prices, onCreated, onSettled]);

  // Ключ принесён с прошлого ника — создаём сразу, второй раз ничего не жмём.
  const carriedRun = useRef(false);
  useEffect(() => {
    if (!carriedKey || carriedRun.current) return;
    carriedRun.current = true;
    void run();
  }, [carriedKey, run]);

  const verdict = !error ? null
    : error === "key_other_account" && keyOwner && onSwitchNick ? keyOtherAccountVerdict(keyOwner, nick)
    : parked ? keyParkedVerdict(error) : keyCreateVerdict(error);
  /**
   * Всё создано: план уже пересчитан, форма и шаги больше не нужны.
   * `targets` — эталонный набор под номинал и после создания не пустеет
   * (до 11.12.2026 сравнение с пустым набором не срабатывало никогда, и над
   * «Готово — пасс создан» висело пустое поле ключа с кнопкой «Создать»).
   */
  const finished = created.length > 0 && created.length >= targets.length;
  /** Ключ принят и отложен (сбой Roblox): повторять нечего — форму прячем. */
  const settled = finished || (phase === "done" && Boolean(verdict?.done));
  const scanLines = [
    <>Проверяем ключ в Roblox</>,
    <>Ищем игры аккаунта <b>{nick}</b>, скрытые тоже</>,
    <>Создаём {prices.length > 1 ? "пассы" : "пасс"} на {prices.join(" и ")} R$</>,
  ];

  return (
    <section className="wbi-keyzone">
      <span className="k">{finished ? "✅ ГЕЙМПАСС ГОТОВ" : settled ? "✅ КЛЮЧ ПРИНЯТ" : "🔑 СДЕЛАЕМ ЗА ТЕБЯ"}</span>
      <h3>{finished ? "Сделали за тебя" : settled ? "Дальше мы сами" : "Пришли ключ — остальное на нас"}</h3>
      {!settled && kstep === 0 && !atField && (
      <p>
        Нужен один ключ из Roblox — это <b>минута</b>, и делается он <b>прямо с телефона, в приложении
        Roblox</b>: компьютер не нужен. Ты его выпускаешь, мы создаём геймпасс нужной цены сами.{" "}
        <b>Пароль от Roblox не нужен</b> и никогда не понадобится.
      </p>
      )}
      {!settled && kstep === 0 && !atField && (
      <p className="wbi-keyhint">
        <b>Что такое ключ?</b> Это длинный код из Roblox, как пропуск только в одну комнату: с ним можно
        увидеть список твоих игр и создать в них геймпасс. Зайти в аккаунт, потратить робуксы или
        сменить пароль с ним <b>нельзя</b>.{" "}
        {extraScope === "universe" ? "Игры у тебя пока нет — её мы тоже создадим сами." : "Игру мы найдём сами, даже скрытую."}
      </p>
      )}

      {!settled && !atField && (
      <div className="wbi-keysteps" ref={stepsRef} style={{ scrollMarginTop: 8 }}>
        <div className="wbi-helper-in">
          {kstep === 0 && (
          <div className="wbi-devbar">
            <div className="wbi-seg" role="group" aria-label="Устройство, с которого делаешь ключ">
              <button type="button" aria-pressed={isMob} onClick={() => choose("mobile")}>📱 Телефон</button>
              <button type="button" aria-pressed={!isMob} onClick={() => choose("pc")}>💻 Компьютер</button>
            </div>
            <span className="wbi-devhint">Кадры под твоё устройство. Не то — переключи.</span>
          </div>
          )}

          <div className="wbi-progress">
            <span className="k">Шаг {kstep + 1} из {KEY_STEPS}</span>
            <span className="d">{Array.from({ length: KEY_STEPS }, (_, i) => (
              <i key={i} className={i < kstep ? "done" : i === kstep ? "on" : ""} />
            ))}</span>
          </div>

          <div className="wbi-keyol">
            {/* 1. Вход в Creator Hub. Кадры телефона `wb-key-m-app-*` — владелец,
                11.12.2026, iPhone, приложение Roblox: ☰ слева вверху → меню
                выезжает слева → Create в самом низу, под Learn. */}
            {kstep === 0 && (
            <div className="wbi-keystep">
              <b>{isMob ? "Открой Create прямо в приложении Roblox" : "Зайди в Create на roblox.com"}</b>
              <p className="wbi-t">
                {isMob
                  ? <>Нажми <span className="wbi-pill">☰</span> слева вверху → в самом низу меню{" "}
                    <span className="wbi-pill">Create</span>. Компьютер не нужен — ключ делается прямо в приложении.</>
                  : <>Верхнее меню сайта, пункт <span className="wbi-pill">Create</span> — он открывает Creator Hub.
                    Удобнее с телефона? Переключи кадры на «📱 Телефон» — всё делается прямо в приложении Roblox.</>}
              </p>
              {isMob && (
              <figure className="wbi-figure app">
                <span className="wbi-anno">
                  <img src="/guide/wb-key-m-app-home.jpg" alt="Главный экран приложения Roblox: три полоски слева вверху" loading="lazy" decoding="async" />
                  <span className="wbi-box g spot" style={{ left: "2.6%", top: "11%", width: "10%", height: "34%" }} />
                  <span className="wbi-tip g" style={{ left: "24%", top: "28%" }}>← НАЖМИ</span>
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
                      <span className="wbi-tip g" style={{ left: "41%", top: "59.4%" }}>← НАЖМИ</span>
                    </>
                  ) : <span className="wbi-box g" style={{ left: "29.3%", top: "3.5%", width: "5.5%", height: "8.5%" }} />}
                </span>
                <figcaption>
                  {isMob
                    ? <>Меню выезжает слева. <b>Create</b> — в самом низу, под «Learn».</>
                    : <>Дальше всё происходит в Creator Hub.</>}
                </figcaption>
              </figure>
            </div>
            )}

            {/* 2. Поиск → API Extensions */}
            {kstep === 1 && (
            <div className="wbi-keystep">
              <b>Нажми лупу и напиши «api»</b>
              <p className="wbi-t">
                В поиске набери <span className="wbi-pill">api</span> и выбери первый пункт —{" "}
                <span className="wbi-pill">API Extensions</span>. Другого пути к этой странице нет:
                в боковом меню её не найти.
              </p>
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
                      <span className="wbi-tip g" style={{ left: "62%", top: "59%" }}>↑ НАПИШИ API</span>
                      <span className="wbi-tip g" style={{ left: "62%", top: "86%" }}>← ЭТОТ ПУНКТ</span>
                    </>
                  ) : <span className="wbi-box g" style={{ left: "6.2%", top: "22.5%", width: "26%", height: "9.5%" }} />}
                </span>
                <figcaption>Первая строка в разделе <b>Hub</b> — <b>API Extensions</b>.</figcaption>
              </figure>
            </div>
            )}

            {/* 3. Create API Key + имя */}
            {kstep === 2 && (
            <div className="wbi-keystep">
              <b>Синяя кнопка Create API Key</b>
              <p className="wbi-t">
                Дальше — имя ключа: поле <b>обязательное</b>, но что писать — неважно, хоть{" "}
                <span className="wbi-pill">1</span>. На работу ключа имя не влияет.
              </p>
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
                <figcaption>Ключей у тебя пока нет — так и должно быть.</figcaption>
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
            </div>
            )}

            {/* 4. game-passes + read/write, затем user.inventory-item:read */}
            {kstep === 3 && (
            <div className="wbi-keystep">
              <b>
                {extraScope === "none" ? "Права ключа: game-passes (две галочки)"
                  : extraScope === "universe" ? "Права ключа: game-passes и создание игры"
                  : "Права ключа: game-passes (две галочки) и список игр"}
              </b>
              <p className="wbi-t">
                В поле <span className="wbi-pill">Select API System</span> напиши <b>pass</b> и выбери{" "}
                <span className="wbi-pill">game-passes</span>. Соседний <b>legacy-game-passes</b> не
                подойдёт — с ним ключ не может вообще ничего.
              </p>
              {isMob && (
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img src="/guide/wb-key-m-app-select.jpg" alt="Раздел Access Permissions: поле Select API System" loading="lazy" decoding="async" />
                  <span className="wbi-box g spot nodot" style={{ left: "10.8%", top: "22.5%", width: "72.4%", height: "21.5%" }} />
                  <span className="wbi-tip g" style={{ left: "38%", top: "53%" }}>↑ НАПИШИ PASS</span>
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
              {/* Самое неочевидное место всей ветки: после выбора системы права
                  НЕ появляются сами — их надо доставить в отдельном пустом поле,
                  которое выглядит просто как рамка со стрелочкой. Владелец на
                  приёмке 07.09.2026: «здесь надо подробнее, где именно вставлять
                  read и write». Поэтому — свой абзац, по шагам, с ориентирами
                  «где искать» отдельно для телефона и компьютера. */}
              <p className="wbi-t">
                Ниже появится блок с названием <span className="wbi-pill">game-passes</span> — прав у
                него пока нет, их надо добавить:
              </p>
              <ol className="wbi-ol">
                <li>
                  Найди <b>пустое поле со стрелочкой ▾</b>{" "}
                  {isMob ? <>— оно под названием <b>game-passes</b>, ниже ползунка</>
                         : <>— оно справа от названия <b>game-passes</b>, в той же строке</>}.
                </li>
                <li>Нажми на него — выпадет список из двух строк.</li>
                <li>
                  Отметь <b>обе</b>: <span className="wbi-pill">game-pass:read</span> и{" "}
                  <span className="wbi-pill">game-pass:write</span>. Первая разрешает смотреть, вторая —
                  создавать; без второй пасс не появится.
                </li>
              </ol>
              <figure className="wbi-figure">
                <span className="wbi-anno">
                  <img
                    src={isMob ? "/guide/wb-key-m-ops.jpg" : "/guide/wb-key-pc-ops.jpg"}
                    alt="Поле операций ключа с добавленными game-pass:read и game-pass:write" loading="lazy" decoding="async"
                  />
                  {isMob
                    ? <span className="wbi-box g" style={{ left: "14%", top: "62%", width: "74%", height: "25%" }} />
                    : <span className="wbi-box g" style={{ left: "52.5%", top: "71.2%", width: "45%", height: "11.5%" }} />}
                </span>
                <figcaption>
                  <b>Так выглядит готово:</b> в рамке лежат две плашки — <b>game-pass:read</b> и{" "}
                  <b>game-pass:write</b>. Если рамка пустая — права не добавились, нажми на неё ещё раз.
                  Серый ползунок рядом трогать не нужно.
                </figcaption>
              </figure>
              {/* Второе право (13.11.2026): у ~40 % покупателей инвентарь закрыт, и
                  по нику их игры не видны. С `user.inventory-item:read` ключ сам
                  показывает все плейсы аккаунта, скрытые тоже — ссылку на игру
                  просить не придётся. Кадров под этот шаг пока нет: тот же приём,
                  что с game-passes, поэтому текстом. `universe:write` здесь НЕ
                  просим (владелец 11.12.2026): его просим только у тех, у кого
                  игры нет, — на экране «нет игры» ниже. */}
              {extraScope === "none" && (
                <div className="wbi-ok" style={{ marginTop: 12 }}>
                  <b>Проверь себя:</b> в рамке <b>game-passes</b> две плашки — read и write. Больше ничего
                  добавлять не нужно: твою игру мы видим по нику.
                </div>
              )}
              {/* Игры нет (проверка ника, 11.12.2026): universe:write — игру создаём сами. */}
              {extraScope === "universe" && (
                <div className="wbi-ok" style={{ marginTop: 12 }}>
                  <b>Теперь второе право — игры у тебя ещё нет, мы создадим её сами.</b>
                  <ol className="wbi-ol" style={{ marginTop: 8 }}>
                    {/* Справка Roblox: вторая система — тем же меню Select API
                        System («Repeat this step»), кнопки «Add API System» нет. */}
                    <li>
                      Ещё раз нажми поле <span className="wbi-pill">Select API System</span> — то же, где выбирал
                      game-passes.
                    </li>
                    <li>Напиши <b>universe</b> и выбери <span className="wbi-pill">universe</span>.</li>
                    <li>
                      В его пустой рамке со стрелочкой ▾ отметь <span className="wbi-pill">universe:write</span>.
                    </li>
                  </ol>
                  <UniverseFrame />
                  <b>Проверь себя:</b> два блока. В <b>game-passes</b> — две плашки (read и write), в{" "}
                  <b>universe</b> — одна (write). Studio и компьютер не понадобятся.
                </div>
              )}
              {extraScope === "inventory" && (
              <div className="wbi-ok" style={{ marginTop: 12 }}>
                <b>Теперь второе право — твоя игра скрыта, без него мы её не найдём.</b>
                <ol className="wbi-ol" style={{ marginTop: 8 }}>
                  <li>
                    Ещё раз нажми поле <span className="wbi-pill">Select API System</span> — то же, где выбирал
                    game-passes.
                  </li>
                  <li>Напиши <b>inventory</b>.</li>
                  <li>Выбери <span className="wbi-pill">user.inventory-item</span>.</li>
                  <li>
                    У него тоже появится пустая рамка со стрелочкой ▾ — нажми и отметь{" "}
                    <span className="wbi-pill">user.inventory-item:read</span>.
                  </li>
                </ol>
                <b>Проверь себя:</b> на экране два блока. В <b>game-passes</b> — две плашки (read и write), в{" "}
                <b>user.inventory-item</b> — одна (read). Если второго блока нет, ключ всё равно сработает, но
                скрытую игру придётся искать по ссылке.
              </div>
              )}
            </div>
            )}

            {/* 5. Save & Generate Key → Copy */}
            {kstep === 4 && (
            <div className="wbi-keystep">
              <b>Save &amp; Generate Key → Copy Key To Clipboard</b>
              <p className="wbi-t">
                Roblox спросит подтверждение — поставь галочку <b>I understand the security risks</b> и
                нажми синюю кнопку.
              </p>
              {isMob && (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-app-save.jpg" alt="Низ формы ключа: синяя кнопка Save & Generate Key" loading="lazy" decoding="async" />
                    <span className="wbi-box g spot" style={{ left: "6.9%", top: "86.2%", width: "46.8%", height: "11%" }} />
                    <span className="wbi-tip g" style={{ left: "68%", top: "91.7%" }}>← НАЖМИ</span>
                  </span>
                  <figcaption>Синяя кнопка — в самом низу формы, под разделом <b>Security</b> (его не трогай).</figcaption>
                </figure>
              )}
              {isMob ? (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-warning.jpg" alt="Окно Important Security Warning с галочкой" loading="lazy" decoding="async" />
                    <span className="wbi-box g" style={{ left: "13%", top: "79.5%", width: "63%", height: "5%" }} />
                    <span className="wbi-box g" style={{ left: "40%", top: "87.8%", width: "53%", height: "7%" }} />
                  </span>
                  <figcaption>Без галочки кнопка не сработает.</figcaption>
                </figure>
              ) : (
                <figure className="wbi-figure">
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-pc-save.jpg" alt="Кнопка Save and Generate Key" loading="lazy" decoding="async" />
                    <span className="wbi-box g" style={{ left: "79.7%", top: "50%", width: "17.2%", height: "31%" }} />
                  </span>
                  <figcaption>
                    Кнопка в правом верхнем углу формы. После неё Roblox покажет окно{" "}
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
                  Жми <b>Copy Key To Clipboard</b> и возвращайся сюда. Не нажимай <b>Save &amp; Generate Key</b>{" "}
                  второй раз — он выпускает новый ключ, и уже скопированный перестаёт работать.
                </figcaption>
              </figure>
            </div>
            )}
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
        <label htmlFor="rb-apikey">Вставь ключ сюда</label>
        <p className="wbi-keyhint">
          Создадим {prices.length > 1 ? "два пасса" : "пасс"} на <b>{prices.join(" и ")} R$</b> и сразу
          поставим {prices.length > 1 ? "их" : "его"} в продажу. Ключ хранится у нас
          зашифрованным — чтобы поправить геймпасс без тебя и сделать всё сразу в следующий раз.
          Доступа к аккаунту он не даёт.
        </p>
        {/* «Так должно быть» под этого клиента (11.12.2026): ровно те права,
            что нужны по проверке ника, — без лишних блоков. */}
        <ul className="wbi-ol" style={{ listStyle: "none", paddingLeft: 0, margin: "8px 0" }}>
          <li>✓ <b>game-passes</b>: game-pass:read и game-pass:write</li>
          {extraScope === "inventory" && <li>✓ <b>user.inventory-item</b>: user.inventory-item:read</li>}
          {extraScope === "universe" && <li>✓ <b>universe</b>: universe:write</li>}
        </ul>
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
          подтверди заказ выше.
        </div>
      )}
      {/* Ключ принят, сбой у Roblox (11.12.2026): делать ничего не нужно. */}
      {phase === "done" && verdict?.done && (
        <div className="wbi-ok">
          <b>{verdict.title}.</b> {verdict.text}
        </div>
      )}
      {phase === "done" && verdict && !verdict.done && (
        <>
          <div className="wbi-warn">
            {/* Игры нет / не видно: просьба одна — в рамке ниже, без повтора. */}
            <b>{verdict.title}.</b>{" "}
            {error === "no_universe"
              ? "Геймпасс живёт внутри игры, а у этого аккаунта нет ни одной."
              : error === "games_hidden"
                ? "Игры этого аккаунта скрыты настройками приватности, и ключ их не видит."
                : verdict.text}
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
          {/* Игры нет (11.12.2026, владелец: universe:write просим только у тех,
              у кого нет плейса): право тому же ключу — игру создаём сами.
              Studio — запасной путь. Поле ссылки ниже — если игра всё-таки есть. */}
          {showsPlaceHelp(error) && (
            <div style={{ marginTop: 12 }}>
              <div className="wbi-ok">
                {error === "games_hidden" ? "🙈" : "🆕"} {scopeHelp(error, "ты").lead}
                <ol className="wbi-ol" style={{ marginTop: 8 }}>
                  {scopeHelp(error, "ты").steps.map((s) => <li key={s}>{s}</li>)}
                </ol>
                {scopeHelp(error, "ты").alt && <p style={{ margin: "0 0 8px" }}>{scopeHelp(error, "ты").alt}</p>}
                <figure className="wbi-figure" style={{ margin: "4px 0 12px" }}>
                  <span className="wbi-anno">
                    <img src="/guide/wb-key-m-app-keys.jpg" alt="API Extensions: список API Keys, ключи замазаны" loading="lazy" decoding="async" />
                    <span className="wbi-box g spot" style={{ left: "4.2%", top: "54.8%", width: "92%", height: "15.6%" }} />
                    <span className="wbi-tip g caret" style={{ left: "50%", top: "50.5%" }}>НАЖМИ НА СВОЙ КЛЮЧ</span>
                  </span>
                  <figcaption>Список <b>API Keys</b> — под синей кнопкой. Нажми на ключ, который присылал.</figcaption>
                </figure>
                {error !== "games_hidden" && <UniverseFrame />}
                Ключ уже в поле — вставлять заново не нужно. Добавил право — жми кнопку ниже.
              </div>
              <button className="wbi-bigcheck" style={{ marginTop: 12 }} onClick={() => void run()} disabled={!apiKey.trim()}>
                {`🔑 Право добавил — создать ${prices.length > 1 ? "пассы" : "пасс"}`}
              </button>
              {error === "no_universe" && (
              <details style={{ marginTop: 12 }}>
                <summary>Хочу создать плейс сам (Roblox Studio, нужен компьютер)</summary>
                <div style={{ marginTop: 12 }}>
                  <PlaceSteps onDone={() => { setPhase("idle"); setError(null); }} />
                </div>
              </details>
              )}
            </div>
          )}
          {verdict.needsGameLink && apiKey.trim() && (
            <div className="wbi-keyfield" style={{ marginTop: 12 }}>
              <label htmlFor="rb-gameref">{error === "games_hidden" ? "Или проще — вставь ссылку на свою игру" : showsPlaceHelp(error) ? "Игра всё-таки есть? Вставь ссылку на неё" : "Ссылка на твою игру"}</label>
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
              onClick={() => { setAtField(false); setKstep(verdict.step ?? 0); setPhase("idle"); setError(null); }}
            >
              {verdict.action ?? "Показать шаги ещё раз"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

