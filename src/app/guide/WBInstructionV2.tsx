"use client";

/**
 * Пошаговая страница «как сделать геймпасс» для читателя сайта.
 *
 * Кто пришёл с заказом — картой Wildberries, из бота или из кассы, — сюда не
 * попадает: его встречает проверка аккаунта (`GamepassCheck`). Поэтому здесь
 * только путь сайта: сумма, шаги, поиск пасса, оформление.
 *
 * Свои стили с приставкой `wbi-`, картинки из /public/guide, шаги общие с
 * проверкой аккаунта (`guide-steps.tsx`).
 */

import { useState, useEffect, useRef, useCallback } from "react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import { passFitsOrder, rankSellableGamepasses } from "@/lib/gamepass-search-view";
import { parseGamepassRef, parseGamepassUrl } from "@/lib/gamepass-id";
import { expectedGamepassPrice, idealTargetsFor, needPhrase, needsSplit, passPriceLabel, passPricesFor } from "@/lib/gamepass-plan";
import { CUSTOM_MAX, CUSTOM_MIN } from "@/lib/retail-pricing";
import { GUIDE_CSS } from "./guide-css";
import GuideSteps, { Step, guideStepCount } from "./guide-steps";
import type { GuidePlatform } from "@/lib/device-platform";

// ─── Step-7 nick search types ───────────────────────────────────────────────
const NICK_RE = /^[A-Za-z0-9_]{3,20}$/;

/**
 * Эта страница ищет ОДИН пасс, а заказ больше 1500 R$ собирается из нескольких.
 * Такого покупателя отправляем туда, где набор умеют собирать: проверка
 * аккаунта (`GamepassCheck`) покажет, что уже есть и чего не хватает.
 */
const setCheckHref = (amount: number, nick: string) =>
  `/guide?source=site&flow=order&amount=${amount}${NICK_RE.test(nick) ? `&username=${encodeURIComponent(nick)}` : ""}`;

interface Pass {
  id: number | string;
  name: string;
  price: number;
  productId: number;
  placeId: number;
  sellerName: string;
  isForSale: boolean;
  image: string;
  /** Приходит только из прямого поиска по ссылке/ID — ник владельца геймпасса. */
  creatorName?: string;
}

type SearchView =
  | { kind: "idle" }
  | { kind: "user_not_found"; nick: string }
  | { kind: "no_gamepasses"; nick: string }
  | { kind: "wrong_price"; nick: string; passes: Pass[] }
  | { kind: "matches"; nick: string; passes: Pass[] };

/**
 * Превью геймпасса. Картинка живёт на CDN Roblox и меняется на каждый пасс, так
 * что `next/image` здесь не применим — превью рисует обычный `<img>`.
 * Отдельный компонент, чтобы это исключение было ровно одно на файл.
 */
function GpThumb({ src }: { src: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- remote Roblox CDN thumbnail
  return <img className="wbi-gpthumb" src={src} alt="" loading="lazy" />;
}


// ─── Scroll reveal ──────────────────────────────────────────────────────────────
function useReveal() {
  const root = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const r = root.current;
    if (!r) return;
    const els = Array.from(r.querySelectorAll(".wbi-reveal"));
    if (typeof IntersectionObserver === "undefined") {
      els.forEach((el) => el.classList.add("wbi-in"));
      return;
    }
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add("wbi-in"); io.unobserve(e.target); }
    }), { threshold: 0.12 });
    els.forEach((el, i) => { (el as HTMLElement).style.transitionDelay = `${(i % 3) * 70}ms`; io.observe(el); });
    return () => io.disconnect();
  }, []);
  return root;
}

export default function WBInstructionV2({
  denomination,
  initialUsername = "",
  initialPlatform = "mobile",
}: { denomination?: number; initialUsername?: string; initialPlatform?: GuidePlatform }) {
  /** Сумма на руки: её меняют прямо в шаге с ценой, цена пасса идёт следом. */
  const [orderAmount, setOrderAmount] = useState<number>(denomination && denomination > 0 ? denomination : 1000);
  const root = useReveal();

  const expectedPrice = expectedGamepassPrice(orderAmount);
  /** Что предлагаем создать руками — до 1500 один пасс, больше — части не
   *  крупнее 1500 на руки (2000 → 1500 + 500; владелец 14.12.2026). */
  const createTargets = idealTargetsFor(orderAmount)
    .map((amount) => ({ price: expectedGamepassPrice(amount), amount }));
  /** Больше 1500 R$ — заказ из нескольких пассов: здесь их не ищем, см. `setCheckHref`. */
  const split = needsSplit(orderAmount);
  /** Шаги «найди пасс» и «перейди к оплате» идут ПОСЛЕ инструкции и продолжают её
   *  нумерацию. Считаем от самой инструкции, чтобы при её пересборке номера
   *  не разъехались молча. */
  const finishStep = guideStepCount(createTargets) + 1;
  /** «04» или «04—05»: у набора пассов шагов больше. */
  const stepRange = (from: number, to: number) => [...new Set([from, to])].map((n) => String(n).padStart(2, "0")).join("—");
  const [nick, setNick] = useState(initialUsername.trim().replace(/^@/, ""));
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [view, setView] = useState<SearchView>({ kind: "idle" });
  const [picked, setPicked] = useState<{ id: string; name: string; price: number } | null>(null);
  // Ник получателя, с которым заказ уйдёт в кассу. При ручном вводе ссылки он
  // берётся у владельца геймпасса и может отличаться от набранного в поле.
  const [pickedNick, setPickedNick] = useState<string | null>(null);
  const [pickErr, setPickErr] = useState<string | null>(null);

  // ── Запасной вход: Pass ID вместо поиска по нику ─────────────────────────
  // Поиск живёт на публичных списках Roblox (`accessFilter=Public` + перебор
  // игр) и регулярно молчит при живом геймпассе: скрытый плейс (треть
  // застрявших заказов по разбору 22.08), только что созданный пасс, лаг API.
  //
  // Просим **Pass ID**, а не ссылку: у скрытого плейса публичной ссылки может
  // не быть вовсе, а Pass ID лежит отдельной колонкой в таблице Passes и
  // копируется кнопкой `Copy Pass ID` — одно движение вместо разбора адресной
  // строки. Вставленный адрес принимаем по-прежнему. Блок — тот же, что в
  // WB-гейте (`GamepassCheck`): одинаковый вопрос должен получать одинаковый
  // ответ на обоих экранах.
  const [manualOpen, setManualOpen] = useState(false);
  const [manualRef, setManualRef] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [manualErr, setManualErr] = useState<string | null>(null);
  const [manualPass, setManualPass] = useState<(Pass & { isPriceMatch: boolean }) | null>(null);

  const runManualLookup = useCallback(async (rawInput?: string) => {
    const raw = (rawInput ?? manualRef).trim();
    const id = parseGamepassRef(raw);
    setManualPass(null);
    if (!id) {
      // Два вида путаницы ждём заранее: адрес СПИСКА пассов
      // (`/monetization/passes` — номера в нём нет) и номер ИГРЫ (он идёт
      // после `/experiences/`). Третий — вставленная цена вместо Pass ID.
      setManualErr(
        /^\d+$/.test(raw)
          ? `В Pass ID 9–10 цифр, а здесь ${raw.length}. Похоже, это цена или номинал — Pass ID стоит в отдельной колонке, справа от названия пасса.`
          : /passes\b/i.test(raw)
            ? "Это адрес страницы, а не номер. Pass ID стоит отдельной колонкой в таблице Passes — скопируйте число оттуда."
            : /experiences?\/\d+/i.test(raw)
              ? "Это номер игры, а не пасса. Нужное число — в колонке Pass ID, напротив названия пасса."
              : "Не похоже на Pass ID. Это число из колонки Pass ID — 9–10 цифр, без пробелов.",
      );
      return;
    }
    setManualErr(null);
    setManualBusy(true);
    try {
      const res = await fetch(`/api/roblox/gamepasses?query=${encodeURIComponent(id)}`);
      const data = await res.json();
      const gp = (data?.gamepasses ?? [])[0] as Pass | undefined;
      if (!data?.success || !gp) {
        setManualErr("Не нашли пасс с таким номером. Проверьте, что взяли его из колонки Pass ID, а не номер игры.");
        return;
      }
      // Робуксы уходят ВЛАДЕЛЬЦУ пасса, а не тому, кого назвал покупатель.
      // Чужой номер (из туториала, у друга) иначе тихо уехал бы в заказ и
      // оставил человека без робуксов — та же сверка стоит в WB-гейте.
      // `rawInput` пришёл из поля ника: там лежал номер или ссылка, своего
      // ника нет и сверять не с чем.
      const owner = (gp.creatorName ?? "").trim();
      const claimed = rawInput ? "" : nick.trim().replace(/^@/, "");
      if (owner && NICK_RE.test(claimed) && owner.toLowerCase() !== claimed.toLowerCase()) {
        setManualErr(`Этот пасс принадлежит аккаунту ${owner}, а робуксы вы просите на ${claimed}. Робуксы придут владельцу пасса — проверьте номер или поправьте ник выше.`);
        return;
      }
      setManualPass({ ...gp, isPriceMatch: passFitsOrder(gp.price, orderAmount) });
    } catch {
      setManualErr("Не удалось связаться с Roblox. Попробуйте ещё раз через минуту.");
    } finally {
      setManualBusy(false);
    }
  }, [manualRef, nick, orderAmount]);

  const runSearch = useCallback(async () => {
    const raw = nick.trim();
    if (split) {
      const n = raw.replace(/^@/, "");
      if (!NICK_RE.test(n)) {
        setSearchErr("Впишите ник Roblox: 3–20 символов — латинские буквы, цифры или _. Pass ID готового пасса вставите на следующем экране.");
        return;
      }
      window.location.assign(setCheckHref(orderAmount, n));
      return;
    }
    // Вставили в поле ника ссылку или Pass ID — это не опечатка, а готовый
    // ответ: у человека уже есть всё, что нам нужно. Раньше это упиралось в
    // «Ник Roblox: 3–20 символов», хотя рядом лежал прямой путь к заказу.
    //
    // Номер попадает сюда часто с тех пор, как запасной вход просит именно
    // Pass ID. Поиском по нику он всё равно не станет: тот же `parseGamepassRef`
    // стоит и на сервере — `/api/roblox/gamepasses` разбирает голое число как
    // геймпасс. Разница только в том, ЧТО увидит покупатель: список «у
    // 1969680833 есть геймпассы» — или карточка пасса с владельцем и ценой.
    const pastedRef = parseGamepassUrl(raw) ?? (/^\d+$/.test(raw) ? parseGamepassRef(raw) : null);
    if (pastedRef) {
      setSearchErr(null);
      setView({ kind: "idle" });
      setPicked(null);
      setPickErr(null);
      setManualOpen(true);
      setManualRef(raw);
      // Вставленное переезжает в своё поле целиком: два одинаковых инпута
      // подряд читаются как сбой, а поле ника должно остаться полем ника.
      setNick("");
      await runManualLookup(raw);
      return;
    }
    const n = raw.replace(/^@/, "");
    if (!NICK_RE.test(n)) {
      setSearchErr("Ник Roblox: 3–20 символов — латинские буквы, цифры или _. Пасс уже создан? Вставьте его Pass ID ниже.");
      setView({ kind: "idle" });
      return;
    }
    setSearchErr(null);
    setPicked(null);
    setPickErr(null);
    setView({ kind: "idle" });
    setSearching(true);
    try {
      const res = await fetch(`/api/roblox/gamepasses?query=${encodeURIComponent(n)}`);
      const data = await res.json();
      if (!data?.success) { setSearchErr("Поиск временно недоступен — попробуйте ещё раз."); return; }
      const sellable = rankSellableGamepasses<Pass>(data.gamepasses ?? [], orderAmount);
      if (sellable.length === 0) {
        setView(data.userExists === false ? { kind: "user_not_found", nick: n } : { kind: "no_gamepasses", nick: n });
        return;
      }
      const annotated = sellable.map((g) => ({ ...g, isPriceMatch: passFitsOrder(g.price, orderAmount) }));
      const matches = annotated.filter((g) => g.isPriceMatch);
      if (matches.length === 0) setView({ kind: "wrong_price", nick: n, passes: annotated.slice(0, 5) });
      else setView({ kind: "matches", nick: n, passes: matches.slice(0, 5) });
    } catch {
      setSearchErr("Не удалось связаться с Roblox. Попробуйте ещё раз через минуту.");
    } finally {
      setSearching(false);
    }
  }, [nick, orderAmount, split, runManualLookup]);

  const pick = useCallback((p: Pass, searchedNick: string) => {
    // Робуксы уходят создателю геймпасса, поэтому при ручном вводе ссылки его
    // ник (пришёл вместе с пассом) точнее набранного в поле — им и оформляем.
    const creator = (p.creatorName ?? "").trim();
    const recipient = NICK_RE.test(creator) ? creator : searchedNick.trim().replace(/^@/, "");
    // Касса ждёт ник в ссылке — без него следующий экран не соберётся,
    // честнее сказать об этом здесь.
    if (!NICK_RE.test(recipient)) {
      setPicked(null);
      setPickedNick(null);
      setPickErr("Не удалось определить ник владельца геймпасса. Впишите свой ник Roblox в поле выше и нажмите «Найти».");
      return;
    }
    setPicked({ id: String(p.id), name: p.name, price: p.price });
    setPickedNick(recipient);
    setPickErr(null);
  }, []);

  return (
    <>
      <Navbar />
      <div className="wbi-root wbi-v3 wbi-site-mode" ref={root}>
        <style>{GUIDE_CSS}</style>

      <div className="wbi-bgfx"><div className="wbi-blob wbi-b1" /><div className="wbi-blob wbi-b2" /></div>

      <div className="wbi-wrap">
        {/* top bar */}
        <div className="wbi-top">
          <div>
            <div className="wbi-eye">ROBLOXBANK · ПОКУПКА НА САЙТЕ</div>
            <div className="wbi-top-sub">Инструкция</div>
          </div>
          <div className="wbi-tag">Желаемая сумма {orderAmount} R$</div>
        </div>

        {/* hero */}
        <div className="wbi-hero wbi-reveal">
          <div className="wbi-kick">ГЕЙМПАСС · ПОШАГОВО</div>
          <h1 className="wbi-h1">Robux.<br />Без лишней <span className="wbi-g">сложности.</span></h1>
          <p className="wbi-lead">Проведём через Creator Hub, рассчитаем точную цену и сразу найдём готовый геймпасс.</p>
          <div className="wbi-chips">
            <div className="wbi-chip"><b>{finishStep + 1} шагов</b><span>ВСЕГО</span></div>
            <div className="wbi-chip"><b>Легко</b><span>СЛОЖНОСТЬ</span></div>
            <div className="wbi-chip"><b>0 ₽</b><span>КОМИССИЯ</span></div>
          </div>
          <div className="wbi-must">
            <div className="wbi-must-h">✅ ВСЁ ПРОЩЕ, ЧЕМ РАНЬШЕ</div>
            <div className="wbi-must-it"><span className="wbi-n">1</span><span>Создайте геймпасс, поставьте <b>точную цену</b> и убедитесь, что <b>«Managed pricing» отключён</b> (шаг 4).</span></div>
            <div className="wbi-must-ft">⚠️ <b>«Managed pricing»</b> (региональные цены) автоматически меняет цену геймпасса — из-за этого мы <b>не сможем</b> его выкупить. Галочка должна быть <b>отключена</b>! У новых геймпассов она отключена по умолчанию, но обязательно проверьте (шаг 4).</div>
          </div>
        </div>

        {/* Обзор этапов */}
        <div className="wbi-roadmap wbi-reveal" aria-label="Этапы инструкции">
          <div className="wbi-roadmap-card">
            <span>01—03</span><b>Создайте</b><small>Находим форму пасса через поиск и создаём его</small>
          </div>
          <div className="wbi-roadmap-card wbi-roadmap-accent">
            <span>{stepRange(4, finishStep - 1)}</span><b>Настройте</b><small>{split ? "Ставим точную цену и создаём остальные пассы" : "Ставим точную цену без региональных скидок"}</small>
          </div>
          <div className="wbi-roadmap-card wbi-roadmap-dark">
            <span>{stepRange(finishStep, finishStep + 1)}</span><b>Проверьте</b><small>Находим геймпасс и переходим к оформлению</small>
          </div>
        </div>

        {/* timeline */}
        <div className="wbi-tl">

          <GuideSteps
            targets={createTargets}
            mode="SITE"
            initialPlatform={initialPlatform}
            nomRow={
              <div className="wbi-nomrow">Сколько R$ вы получаете:<input className="wbi-input" type="number" min={CUSTOM_MIN} max={CUSTOM_MAX} inputMode="numeric" value={orderAmount}
                onChange={(e) => { setOrderAmount(Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, parseInt(e.target.value || String(CUSTOM_MIN), 10)))); setPicked(null); setView({ kind: "idle" }); }} /> R$</div>
            }
          />

          <Step n={String(finishStep)} pulse cls="wbi-key wbi-finish">
            <div className="wbi-kbadge">🏁 ФИНИШ — ПРОВЕРЯЕМ ГЕЙМПАСС</div>
            <div className="wbi-ttl">{split ? "Проверим аккаунт и соберём заказ" : "Найдите готовый геймпасс"}</div>
            <p className="wbi-t">{split
              ? <>На <b>{orderAmount.toLocaleString("ru-RU")} R$</b> {needPhrase(passPricesFor(orderAmount))}. Впишите <b>ник аккаунта Roblox</b> — посмотрим, какие уже есть, и соберём заказ из них.</>
              : <>Впишите <b>ник аккаунта Roblox</b>. Мы покажем подходящий геймпасс и передадим его в оформление на сайте — повторно искать по играм не придётся.</>}</p>
            <div className="wbi-shint" style={{ margin: "2px 0 10px" }}>💡 Это <b>ваш</b> ник Roblox — именно на этот аккаунт зачислятся робуксы.</div>

            <div className="wbi-search">
              <div className="wbi-srow">
                <input
                  className="wbi-sinput"
                  type="text"
                  placeholder="Например, Kid_2011"
                  value={nick}
                  onChange={(e) => setNick(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") runSearch(); }}
                  autoCapitalize="off" autoCorrect="off" spellCheck={false}
                  aria-label="Ник Roblox — аккаунт получателя робуксов"
                />
                <button className="wbi-sbtn" onClick={runSearch} disabled={searching}>
                  {searching ? "Ищем…" : "🔎 Найти"}
                </button>
              </div>

              {searchErr && <div className="wbi-warn" style={{ marginTop: 10 }}>{searchErr}</div>}
              {searching && <div className="wbi-shint">🔎 Ищем геймпассы у <b>{nick.trim()}</b>…</div>}

              {view.kind === "user_not_found" && (
                <div className="wbi-warn" style={{ marginTop: 12 }}>
                  🤷 Пользователя <b>{view.nick}</b> нет на Roblox. Скорее всего опечатка — скопируйте ник прямо со страницы профиля и попробуйте снова.
                  <br />Либо вставьте <b>Pass ID</b> готового геймпасса — этого тоже достаточно 👇
                </div>
              )}

              {view.kind === "no_gamepasses" && (
                <div className="wbi-warn" style={{ marginTop: 12 }}>
                  🙈 У <b>{view.nick}</b> не нашли геймпассов на продажу.
                  <br /><br />✅ <b>Геймпасс уже создан?</b> Поиск иногда его не видит — например, когда плейс скрыт. Вставьте его <b>Pass ID</b> ниже: по номеру находим даже скрытый 👇
                  <br /><br />⚠️ Ещё не создан — вернитесь к шагам <b>2–4</b>, затем нажмите «Найти» снова.
                </div>
              )}

              {view.kind === "wrong_price" && (
                <div style={{ marginTop: 12 }}>
                  <div className="wbi-warn">У <b>{view.nick}</b> есть геймпассы, но ни один не за <b>{expectedPrice} R$</b>:</div>
                  <div className="wbi-gplist">
                    {view.passes.map((p) => (
                      <div className="wbi-gpcard dim" key={String(p.id)}>
                        <img className="wbi-gpthumb" src={p.image} alt="" loading="lazy" />
                        <div className="wbi-gpmeta"><b>{p.name}</b><span>{p.price} R$</span></div>
                      </div>
                    ))}
                  </div>
                  <div className="wbi-shint">Нужен геймпасс ровно на <b>{expectedPrice} R$</b> — поправьте цену (шаг <b>4</b>) и нажмите «Найти» снова. Нужный геймпасс есть, но его нет в списке? Вставьте его <b>Pass ID</b> ниже.</div>
                </div>
              )}

              {view.kind === "matches" && !picked && (
                <div style={{ marginTop: 12 }}>
                  <div className="wbi-ok">🎯 {view.passes.length === 1 ? "Нашли ваш геймпасс. Это он?" : "Нашли подходящие геймпассы. Выберите нужный:"}</div>
                  <div className="wbi-gplist">
                    {view.passes.map((p) => (
                      <button className="wbi-gpcard pick" key={String(p.id)} onClick={() => pick(p, view.nick)}>
                        <img className="wbi-gpthumb" src={p.image} alt="" loading="lazy" />
                        <div className="wbi-gpmeta"><b>{p.name}</b><span>{p.price} R$</span></div>
                        <span className="wbi-pickbadge">Это мой ✓</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* ── Запасной вход: Pass ID ─────────────────────────────────
                  Тот же блок, что в проверке аккаунта (`GamepassCheck`) — вплоть до
                  разметки скрина: одинаковый вопрос должен получать одинаковый
                  ответ на обоих экранах. Раскрыт сам, когда поиск по нику
                  зашёл в тупик; в остальное время — тихая строка под
                  результатами, чтобы не спорить с основным сценарием. */}
              {!picked && !split && (() => {
                const deadEnd = view.kind === "user_not_found" || view.kind === "no_gamepasses" || view.kind === "wrong_price";
                if (!manualOpen && !deadEnd) {
                  return (
                    <button className="wbi-manualtoggle" onClick={() => setManualOpen(true)}>
                      🔢 Пасс уже создан, но не находится? Вставить Pass ID
                    </button>
                  );
                }
                return (
                  <section className="wbi-rescue" style={{ margin: "14px 0 0" }}>
                    <span className="k">🔢 Пасс уже создан?</span>
                    <h3>Вставьте его Pass ID — найдём даже скрытый</h3>
                    <p>Если игра скрыта из поиска или пасс создан только что, по нику мы его не находим — <b>по Pass ID находим всегда</b>.</p>
                    <div className="wbi-srow">
                      <input
                        className="wbi-sinput"
                        type="text"
                        placeholder="Например: 1969680833"
                        value={manualRef}
                        onChange={(e) => setManualRef(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") runManualLookup(); }}
                        autoCapitalize="off" autoCorrect="off" spellCheck={false}
                        aria-label="Pass ID геймпасса"
                      />
                      <button className="wbi-sbtn" onClick={() => runManualLookup()} disabled={manualBusy}>
                        {manualBusy ? "Ищем…" : "Найти пасс"}
                      </button>
                    </div>

                    {manualErr && <div className="wbi-warn" style={{ marginTop: 12 }}>{manualErr}</div>}

                    {/* Мини-инструкция «где взять номер» нужна, пока номера нет.
                        Как только пасс найден, она только отодвигает карточку
                        с ответом вниз — прячем. */}
                    {!manualPass && <div className="wbi-how">
                      <b>Где взять Pass ID:</b>
                      <span className="wbi-path">Creator Hub → ваша игра → <b>Monetization</b> → <b>Passes</b> → колонка <b>Pass ID</b>.</span>
                      <figure className="wbi-figure wbi-shot">
                        <span className="wbi-anno">
                          <img src="/guide/wb-passid.png" alt="Таблица Passes в Creator Hub: колонка Pass ID и кнопка Copy Pass ID" loading="lazy" decoding="async" />
                          <span className="wbi-box y" style={{ left: "59.5%", top: "5.9%", width: "11%", height: "8.2%" }} />
                          <span className="wbi-box g nodot" style={{ left: "59.5%", top: "22.4%", width: "19%", height: "11.7%" }} />
                        </span>
                        <figcaption>Число из колонки <b>Pass ID</b> (синяя рамка) — его и вставьте. Рядом есть кнопка <b>Copy Pass ID</b>.</figcaption>
                      </figure>
                    </div>}

                    {manualPass && (() => {
                      // Одна карточка на все три исхода — берётся она или нет,
                      // решают цена и «выставлен на продажу»; отказ объясняем
                      // словами, чтобы человек знал, что именно чинить.
                      const offsale = manualPass.isForSale === false;
                      const ready = !offsale && manualPass.isPriceMatch;
                      const thumb = <GpThumb src={manualPass.image} />;
                      const meta = <div className="wbi-gpmeta"><b>{manualPass.name}</b><span>{manualPass.price} R$</span></div>;
                      return (
                        <div style={{ marginTop: 10 }}>
                          {offsale && (
                            <div className="wbi-warn">
                              ⚠️ Геймпасс найден, но он <b>не выставлен на продажу</b>. Включите <b>Item for sale</b> (шаг <b>4</b>) и нажмите «Найти пасс» снова.
                            </div>
                          )}
                          {!offsale && !manualPass.isPriceMatch && (
                            <div className="wbi-warn">
                              ⚠️ Цена геймпасса <b>{manualPass.price} R$</b>, а нужна ровно <b>{expectedPrice} R$</b>. Поправьте цену (шаг <b>4</b>) и нажмите «Найти пасс» снова.
                            </div>
                          )}
                          {ready && (
                            <div className="wbi-ok">🎯 Нашли пасс по номеру{manualPass.creatorName ? <> — владелец <b>{manualPass.creatorName}</b></> : null}. Это он?</div>
                          )}
                          <div className="wbi-gplist">
                            {ready ? (
                              <button className="wbi-gpcard pick" onClick={() => pick(manualPass, manualPass.creatorName ?? nick.trim())}>
                                {thumb}{meta}
                                <span className="wbi-pickbadge">Это мой ✓</span>
                              </button>
                            ) : (
                              <div className="wbi-gpcard dim">{thumb}{meta}</div>
                            )}
                          </div>
                          {ready && (
                            <div className="wbi-shint">💡 Робуксы придут на аккаунт <b>владельца этого геймпасса</b> — проверьте, что это ваш аккаунт.</div>
                          )}
                        </div>
                      );
                    })()}
                  </section>
                );
              })()}

              {pickErr && <div className="wbi-warn" style={{ marginTop: 12 }}>{pickErr}</div>}

              {picked && (
                <div className="wbi-picked">
                  <div className="wbi-picked-h">✅ ГЕЙМПАСС ВЫБРАН</div>
                  <div className="wbi-picked-b"><b>{picked.name}</b> · {picked.price} R$</div>
                  <div className="wbi-shint" style={{ marginTop: 8 }}>Готово. Ниже откроется оформление с уже выбранными суммой, ником и геймпассом.</div>
                  <button className="wbi-relink" onClick={() => { setPicked(null); setPickedNick(null); setPickErr(null); setManualPass(null); }}>Выбрать другой</button>
                </div>
              )}
            </div>
          </Step>

          <Step n={String(finishStep + 1)}>
            <div className="wbi-cols wbi-media wbi-rev">
              <div><div className="wbi-ttl">Проверьте и перейдите к оплате</div>
                <p className="wbi-t">На следующем экране мы ещё раз сверим цену, зафиксируем рублёвую сумму и покажем состав заказа до оплаты.</p>
                <ul className="wbi-blist">
                  <li>✅ <b>Ник и геймпасс</b> уже перенесены</li>
                  <li>🧾 <b>Email нужен только для чека</b></li>
                  <li>🔒 <b>Пароль Roblox не требуется</b></li>
                </ul>
                <div className="wbi-warn">Не меняйте цену и не удаляйте геймпасс до сообщения «всё готово».</div></div>
              <div className="wbi-mcol"><div className="wbi-icoTile">🔐</div></div>
            </div>
          </Step>

        </div>

        <div className="wbi-cta wbi-reveal">
          <h3>{picked ? "Геймпасс готов к оформлению" : split ? "Проверьте аккаунт — соберём заказ" : "Сначала найдите и выберите геймпасс"}</h3>
          <div className="wbi-s">Желаемая сумма {orderAmount.toLocaleString("ru-RU")} R$ · {passPriceLabel(orderAmount)}{picked ? <> · <b>{picked.name}</b></> : null}</div>
          {split ? (
            <a className="wbi-sitepay" href={setCheckHref(orderAmount, nick.trim().replace(/^@/, ""))}>Проверить аккаунт →</a>
          ) : picked ? (
            <a
              className="wbi-sitepay"
              href={`/checkout?amount=${orderAmount}&username=${encodeURIComponent(pickedNick ?? nick.trim().replace(/^@/, ""))}&gamepassId=${encodeURIComponent(picked.id)}`}
            >
              Перейти к оформлению →
            </a>
          ) : (
            <span className="wbi-sitepay disabled" aria-disabled="true">Выберите геймпасс на шаге {finishStep}</span>
          )}
          <a className="wbi-support" href="https://t.me/RobloxBank_PA" target="_blank" rel="noopener noreferrer">Остались вопросы? Напишите живому менеджеру →</a>
        </div>
      </div>
      </div>
      <Footer />
    </>
  );
}

