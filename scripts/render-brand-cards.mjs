/**
 * Картинки экосистемы (18.11.2026), 1200×675, в стиле письма-билета:
 *   • profile-assembled — «Профиль собран» (TG-бот после привязки/склейки)
 *     → bots/shared/assets/brand/profile-assembled.png (в образе TG-бота);
 *   • tg-invite — «Ваши заказы уже ждут в Telegram» (приглашение во ВК, шлёт Web)
 *     → public/brand/tg-invite.png (в образе Web: standalone берёт public/);
 *   • key-steps, pass-id, pending-row — «как сделать» и «где увидеть» над шагами в
 *     боте, code-active и pass-accepted — где сейчас заказ (27.12.2026, `bots/shared/screen-pictures.ts`).
 * Файлом, не ссылкой: сайт из РФ Telegram забирает не всегда.
 *
 *   node scripts/render-brand-cards.mjs            — все
 *   node scripts/render-brand-cards.mjs key-steps  — только названные
 * Нужен локальный Google Chrome; puppeteer-core уже в зависимостях.
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const FONTS = `<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@700;800&family=Inter:wght@500;600;700;800&display=swap" rel="stylesheet">`;
const PLANE = (size, fill) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path d="M21 4.5L2.8 11.4c-.9.35-.9 1.1 0 1.4l4.6 1.5 1.8 5.4c.2.6.9.8 1.4.4l2.6-2.2 4.7 3.5c.6.4 1.4.1 1.6-.6L22.4 5.9c.2-1-.5-1.7-1.4-1.4z" fill="${fill}"/></svg>`;
const BASE = `*{box-sizing:border-box}body{margin:0;width:1200px;height:675px;overflow:hidden;font-family:Inter,sans-serif;color:#fff}
.c{position:relative;width:1200px;height:675px;padding:64px 72px;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden}
.top{display:flex;justify-content:space-between;font-weight:800;font-size:24px;letter-spacing:.16em}
.top b{color:#c9bcff}.top span{color:#c9bcff;font-size:20px}
h1{margin:0;font-family:Unbounded,sans-serif;font-weight:800;font-size:76px;line-height:1.02;letter-spacing:-.04em}
.ring{position:absolute;right:-140px;top:-140px;width:520px;height:520px;border-radius:50%;border:64px solid rgba(255,255,255,.07)}
.cut{position:absolute;top:0;bottom:0;width:0;border-left:4px dashed rgba(255,255,255,.28)}`;

const cards = {
  "profile-assembled": {
    out: "bots/shared/assets/brand",
    html: `<style>${BASE}
.c{background:linear-gradient(135deg,#251b3f 0%,#3b2a8f 55%,#7556e8 100%)}
.chain{display:flex;align-items:center}
.av{width:116px;height:116px;border-radius:58px;background:#fff;color:#251b3f;display:grid;place-items:center;font:800 40px Unbounded,sans-serif;box-shadow:8px 8px 0 #45d6aa}
.dash{width:44px;border-top:5px dashed #c9bcff}
.chip{padding:18px 28px;border-radius:999px;font-weight:800;font-size:30px;display:flex;align-items:center;gap:12px}
.tg{background:#229ED9}.vk{background:#0077FF}.site{background:#fff;color:#251b3f}
.ok{width:30px;height:30px;border-radius:15px;background:rgba(255,255,255,.25);display:grid;place-items:center;font-size:20px}
.site .ok{background:#ece7ff;color:#5b3fd6}
p{margin:14px 0 0;font-size:30px;font-weight:600;color:#e4dcff}
</style><div class="c"><div class="ring"></div>
<div class="top"><div>ROBLOX<b>BANK</b></div><span>ПРОФИЛЬ СОБРАН</span></div>
<div class="chain"><div class="av">R$</div><div class="dash"></div>
<div class="chip tg">Telegram</div><div class="dash"></div>
<div class="chip vk">ВКонтакте</div><div class="dash"></div>
<div class="chip site">Сайт</div></div>
<div><h1>Это всё вы —<br>один профиль</h1><p>Где бы вы ни покупали — заказы вместе, статус в Telegram</p></div>
</div>`,
  },
  "tg-invite": {
    out: "public/brand",
    html: `<style>${BASE}
.c{background:linear-gradient(160deg,#2AABEE 0%,#229ED9 45%,#3b2a8f 100%)}
.top b{color:#fff}.top{color:#d6efff}.top span{color:#d6efff}
.plane{position:absolute;right:70px;top:150px;transform:rotate(-6deg);filter:drop-shadow(10px 10px 0 rgba(37,27,63,.35))}
.path{position:absolute;left:640px;top:250px;width:230px;border-top:5px dashed rgba(255,255,255,.45);transform:rotate(-14deg)}
.pills{display:flex;gap:14px;margin-top:22px}.pills span{padding:12px 22px;border-radius:999px;background:rgba(255,255,255,.2);font-weight:800;font-size:26px}
</style><div class="c"><div class="ring"></div><div class="path"></div><div class="plane">${PLANE(300, "#fff")}</div>
<div class="top"><div>ROBLOX<b>BANK</b> · TELEGRAM</div></div>
<div><h1>Ваши заказы<br>уже ждут<br>в Telegram</h1><div class="pills"><span>статус сразу</span><span>ответ быстрее</span><span>одно нажатие</span></div></div>
</div>`,
  },
};

/* ── Заказы (18.11.2026, мокапы З1–З3): билет кода по номиналу, «Готовим код», «Заказ выкуплен».
   JPEG — Telegram всё равно пережимает фото, а репозиторий не пухнет. ── */
const TICKET = `<style>${BASE}
.c{background:linear-gradient(135deg,#251b3f 0%,#3b2a8f 55%,#7556e8 100%)}
.n{font-family:Unbounded,sans-serif;font-weight:800;font-size:200px;line-height:.9;letter-spacing:-.05em}
.u{font-size:44px;font-weight:800;color:#e4dcff;margin-top:10px}
.perf{position:absolute;left:0;right:0;bottom:0;height:34px;background:radial-gradient(circle at 24px 34px,#f4f1fb 18px,transparent 19px) repeat-x;background-size:48px 34px}
.tag{position:absolute;right:72px;top:150px;padding:14px 26px;border-radius:999px;background:#45d6aa;color:#173f34;font-weight:800;font-size:28px;box-shadow:6px 6px 0 #251b3f}
</style>`;
const DENOMS = [100, 200, 800, 1000, 2000, 2500, 4500, 10000];
for (const d of DENOMS) {
  cards[`code-${d}`] = {
    out: "public/brand", jpeg: true,
    html: `${TICKET}<div class="c"><div class="ring"></div>
<div class="top"><div>ROBLOX<b>BANK</b></div><span>ПОДАРОЧНЫЙ КОД</span></div>
<div><div class="n">${d.toLocaleString("ru-RU").replace(/\u00a0/g, " ")}</div><div class="u">Robux</div></div>
<div class="tag">Код готов ✓</div><div class="perf"></div></div>`,
  };
}
cards["code-preparing"] = {
  out: "public/brand", jpeg: true,
  html: `<style>${BASE}
.c{background:linear-gradient(135deg,#2e2a3f 0%,#4a4170 100%)}
.bar{height:22px;border-radius:11px;background:rgba(255,255,255,.16)}.bar i{display:block;width:56%;height:22px;border-radius:11px;background:#ffd36b}
.steps{display:flex;gap:16px;font-weight:800;font-size:28px;margin-top:22px}.steps span{padding:12px 22px;border-radius:999px;background:rgba(255,255,255,.12)}
.steps .ok{background:#45d6aa;color:#173f34}.steps .now{background:#ffd36b;color:#4a3200}
</style><div class="c"><div class="ring"></div>
<div class="top"><div>ROBLOX<b>BANK</b></div><span>ОПЛАТА ПРОШЛА</span></div>
<h1>Готовим<br>ваш код</h1>
<div><div class="bar"><i></i></div><div class="steps"><span class="ok">Оплата ✓</span><span class="now">Готовим код</span><span>Код у вас</span></div></div></div>`,
};
cards["order-done"] = {
  out: ["public/brand", "bots/shared/assets/brand"], jpeg: true,
  html: `<style>${BASE}
.c{background:linear-gradient(135deg,#251b3f 0%,#3b2a8f 55%,#7556e8 100%)}
.steps{display:flex;align-items:center;gap:0;font-weight:800;font-size:30px}
.steps span{padding:16px 26px;border-radius:999px;background:#45d6aa;color:#173f34}.steps .p{background:#ffd36b;color:#4a3200}
.steps i{width:30px;border-top:5px dashed #c9bcff}
.s{position:absolute;color:#ffd36b;font-size:54px}
</style><div class="c"><div class="ring"></div>
<div class="s" style="left:820px;top:150px">✦</div><div class="s" style="left:990px;top:260px;font-size:36px">✦</div>
<div class="top"><div>ROBLOX<b>BANK</b></div><span>ЗАКАЗ ВЫКУПЛЕН</span></div>
<h1>Robux уже<br>в Roblox</h1>
<div class="steps"><span>Код ✓</span><i></i><span>Геймпасс ✓</span><i></i><span>Выкуп ✓</span><i></i><span class="p">Pending</span></div></div>`,
};

/* ── Сообщения клиенту (27.12.2026): где сейчас заказ — той же полосой, что «Заказ выкуплен». ── */
const pathCard = (tag, title, steps) => ({
  // Шлют и боты, и сайт (`src/lib/twa-notify.ts`).
  out: ["public/brand", "bots/shared/assets/brand"], jpeg: true,
  html: `<style>${BASE}
.c{background:linear-gradient(135deg,#251b3f 0%,#3b2a8f 55%,#7556e8 100%)}
h1{font-size:88px}
.steps{display:flex;align-items:center;font-weight:800;font-size:36px}
.steps span{padding:18px 30px;border-radius:999px;background:rgba(255,255,255,.14);color:#e4dcff}
.steps .ok{background:#45d6aa;color:#173f34}.steps .now{background:#ffd36b;color:#4a3200}
.steps i{flex:1;min-width:20px;border-top:5px dashed rgba(201,188,255,.7)}
.s{position:absolute;color:#ffd36b;font-size:54px}
</style><div class="c"><div class="ring"></div>
<div class="s" style="left:860px;top:150px">✦</div><div class="s" style="left:1010px;top:270px;font-size:36px">✦</div>
<div class="top"><div>ROBLOX<b>BANK</b></div><span>${tag}</span></div>
<h1>${title}</h1>
<div class="steps">${steps.map(([label, state]) => `<span class="${state ?? ""}">${label}${state === "ok" ? " ✓" : ""}</span>`).join("<i></i>")}</div></div>`,
});
cards["code-active"] = pathCard("КОД АКТИВИРОВАН", "Остался<br>один шаг", [["Код", "ok"], ["Геймпасс", "now"], ["Выкуп"], ["Robux"]]);
cards["pass-accepted"] = pathCard("ГЕЙМПАСС ПРИНЯТ", "Дальше всё<br>делаем мы", [["Код", "ok"], ["Геймпасс", "ok"], ["Выкуп", "now"], ["Robux"]]);

/* Номера на картинке — те же, что у шагов в тексте (`keyShortSteps`). Поля и
   кнопки — как в форме Roblox: тёмный блок, синяя Create, белая Copy Key. */
const HOWTO = `<style>${BASE}
body{height:1200px}
.c{height:1200px;padding:64px 60px 58px;justify-content:flex-start;background:linear-gradient(150deg,#2e2052 0%,#7556e8 62%,#45d6aa 118%)}
.ring{right:-170px;top:-190px;width:560px;height:560px;border-width:70px}
.head{display:flex;align-items:center;justify-content:space-between;position:relative}
.head h1{font-size:74px;line-height:1}h1 em{font-style:normal;color:#ffd166}
.logo{width:92px;height:92px;border-radius:26px;background:#fff;display:grid;place-items:center;font:800 32px Unbounded,sans-serif;color:#5b3fd6;box-shadow:7px 7px 0 #45d6aa}
.rows{flex:1;display:flex;flex-direction:column;gap:30px;margin-top:48px;position:relative}
.r{flex:1;background:#fff;border-radius:44px;display:grid;grid-template-columns:96px 1fr 470px;align-items:center;gap:30px;padding:0 34px;box-shadow:10px 10px 0 rgba(37,27,63,.45)}
.n{width:96px;height:96px;border-radius:50%;background:#45d6aa;color:#17362d;display:grid;place-items:center;font:800 48px Unbounded,sans-serif;box-shadow:5px 5px 0 #251b3f}
.t{font-weight:800;font-size:46px;line-height:1.12;letter-spacing:-.025em;color:#251b3f}.t small{display:block;margin-top:10px;font-size:30px;font-weight:600;letter-spacing:-.01em;color:#6b6188;line-height:1.25}
.ui{background:#17181d;border-radius:30px;height:212px;padding:26px 28px;display:flex;flex-direction:column;justify-content:center;gap:16px;color:#fff}
.lab{font-size:27px;font-weight:700}.lab i{font-style:normal;color:#ff6b74;font-weight:500}
.inp{height:84px;border:4px solid #fff;border-radius:16px;display:flex;align-items:center;padding:0 24px;font-size:44px;font-weight:700}.inp:after{content:"";width:4px;height:46px;background:#5b7cff;margin-left:8px}
.b{height:84px;border-radius:16px;display:grid;place-items:center;font-size:36px;font-weight:700}
.blue{background:#335fff;color:#fff}.white{background:#fff;color:#17181d;font-size:33px}
.chk{display:flex;align-items:center;gap:16px;font-size:25px;font-weight:500;color:#d6d8e0}.chk b{width:38px;height:38px;border-radius:9px;background:#335fff;color:#fff;display:grid;place-items:center;font-size:26px}
.chat{display:flex;align-items:center;gap:14px;font-size:27px;font-weight:600;color:#9fe9d0}
.shot{position:relative;margin-top:44px;border-radius:34px;background:#111215;overflow:hidden;box-shadow:12px 12px 0 rgba(37,27,63,.45)}
.shot div{width:1080px;height:324px;background-repeat:no-repeat;background-size:1080px auto;background-position:0 -10px}
.mark{position:absolute;width:104px;height:104px;border-radius:50%;border:9px solid #ffd166}
.hint{position:relative;margin-top:40px;font-size:40px;font-weight:700;line-height:1.25}
</style>`;
cards["key-steps"] = {
  out: "bots/shared/assets/brand", jpeg: true, height: 900,
  html: `${HOWTO}<style>body,.c{height:900px}.c{padding:48px 60px 50px}.rows{gap:22px;margin-top:36px}.head h1{font-size:68px}
.r{border-radius:38px}.n{width:88px;height:88px;font-size:44px}.r{grid-template-columns:88px 1fr 470px}
.ui{height:172px;padding:18px 26px;gap:12px}.inp,.b{height:74px}.inp{font-size:40px}</style><div class="c"><div class="ring"></div>
<div class="head"><h1>Ключ за <em>минуту</em></h1><div class="logo">R$</div></div>
<div class="rows">
<div class="r"><div class="n">1</div><div class="t">Впишите 1<small>в поле Name</small></div><div class="ui"><div class="lab">Name <i>(Required)</i></div><div class="inp">1</div></div></div>
<div class="r"><div class="n">2</div><div class="t">Нажмите Create<small>и подтвердите галочкой</small></div><div class="ui"><div class="b blue">Create</div><div class="chk"><b>✓</b>I understand the security…</div></div></div>
<div class="r"><div class="n">3</div><div class="t">Скопируйте ключ<small>и пришлите его сюда</small></div><div class="ui"><div class="b white">Copy Key To Clipboard</div><div class="chat">${PLANE(38, "#45d6aa")}вставьте в чат</div></div></div>
</div></div>`,
};
const passTable = `data:image/png;base64,${readFileSync(path.resolve("public/guide/wb-passid.png")).toString("base64")}`;
cards["pass-id"] = {
  out: "bots/shared/assets/brand", jpeg: true, height: 700,
  html: `${HOWTO}<style>body,.c{height:700px}</style><div class="c"><div class="ring"></div>
<div class="head"><h1>Номер <em>геймпасса</em></h1><div class="logo">R$</div></div>
<div class="shot"><div style="background-image:url(${passTable})"></div><i class="mark" style="left:761px;top:99px"></i></div>
<div class="hint">Нажмите значок рядом с Pass ID —<br>номер скопируется. Пришлите его сюда.</div></div>`,
};

/* Где увидеть робуксы: страница Transactions — та же схема, что на /pending. */
cards["pending-row"] = {
  out: "bots/shared/assets/brand", jpeg: true, height: 760,
  html: `${HOWTO}<style>body,.c{height:760px}.c{padding:56px 60px 50px}.head h1{font-size:66px}
.page{position:relative;margin-top:44px;border-radius:34px;background:#111215;box-shadow:12px 12px 0 rgba(37,27,63,.45);padding:30px 0 14px;font-size:36px;font-weight:600;color:#d6d8e0}
.bar{display:flex;gap:44px;padding:0 44px 24px;font-size:32px;color:#8b8e99}.bar b{color:#fff;box-shadow:0 6px 0 #fff;padding-bottom:12px}
.line{display:flex;justify-content:space-between;padding:22px 44px;border-top:2px solid #2a2c33}
.line.on{margin:8px 22px;padding:26px 24px;border:7px solid #ffd166;border-radius:24px;background:#1d1f26;color:#fff;font-weight:800;font-size:42px}
.line.on small{display:block;font-size:26px;font-weight:600;color:#a9acb8;margin-top:4px}.line.on em{font-style:normal;color:#45d6aa}
.hint{margin-top:36px;font-size:38px}</style><div class="c"><div class="ring"></div>
<div class="head"><h1>Ваши робуксы — <em>здесь</em></h1><div class="logo">R$</div></div>
<div class="page"><div class="bar"><b>Summary</b><span>Purchases</span><span>Sales</span></div>
<div class="line"><span>Sales of Goods</span><span>0</span></div>
<div class="line on"><span>Pending Robux<small>«Ожидание робуксов»</small></span><em>1 000</em></div></div>
<div class="hint">Здесь стоит сумма вашего заказа или больше —<br>значит, робуксы уже у вас</div></div>`,
};

const only = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new" });
try {
  for (const [name, card] of Object.entries(cards)) {
    if (only.length > 0 && !only.includes(name)) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: card.height ?? 675, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8">${FONTS}</head><body>${card.html}</body></html>`, { waitUntil: "networkidle0", timeout: 60_000 });
    for (const out of [card.out].flat()) {
      const dir = path.resolve(out);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}.${card.jpeg ? "jpg" : "png"}`);
      await page.screenshot(card.jpeg ? { path: file, type: "jpeg", quality: 86 } : { path: file, type: "png" });
      console.log(path.relative(process.cwd(), file));
    }
  }
} finally {
  await browser.close();
}
