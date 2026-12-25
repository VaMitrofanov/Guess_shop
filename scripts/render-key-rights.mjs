/**
 * Схема «Права ключа: должно получиться так» → public/guide/wb-key-rights.jpg.
 *
 *   node scripts/render-key-rights.mjs
 *
 * Её показывают боты над отказом по ключу (`KEY_RIGHTS_PICTURE`) и инструкция
 * на шаге прав. Рисуем, а не снимаем: на экране Roblox два блока не влезают в
 * один кадр, и соседнее право с точкой на нём не видно, — а 42 человека из 130
 * отметили именно его (25.12.2026). Блоки повторяют вид формы ключа Roblox,
 * названия прав — из `bots/shared/key-scopes.ts`.
 *
 * Нужен локальный Google Chrome; puppeteer-core уже в зависимостях.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const source = readFileSync(path.join(root, "bots/shared/key-scopes.ts"), "utf8");
const rights = [...source.matchAll(/\{ system: "([^"]+)", scope: "([^"]+)" \}/g)].map((m) => ({ system: m[1], scope: m[2] }));
if (rights.length !== 2) throw new Error("KEY_SCOPES: ждали ровно две строки");
/** Так выглядит плашка соседнего права — самая частая ошибка. */
const WRONG = "universe.audience-restriction:write";

const block = ({ system, scope }) => `
<section class="block">
  <h2>${system}<svg viewBox="0 0 24 24" width="34" height="34"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" fill="none" stroke="#e9eaee" stroke-width="1.8"/></svg></h2>
  <i class="toggle"></i>
  <div class="frame ok"><span class="chip">${scope}<b>×</b></span><span class="mark">✓</span></div>
</section>`;

const html = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
body{width:760px;background:#111214;color:#fff;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;padding:34px 32px 36px}
h1{font-size:38px;letter-spacing:-.4px;margin-bottom:24px}
.block{background:#25272d;border-radius:20px;padding:24px 28px 28px;margin-bottom:18px}
h2{font-size:36px;display:flex;align-items:center;gap:12px;letter-spacing:-.3px}
.toggle{display:block;width:62px;height:30px;border-radius:15px;background:#6d6f76;margin:16px 0 20px;position:relative}
.toggle:after{content:"";position:absolute;left:-3px;top:-2px;width:34px;height:34px;border-radius:50%;background:#f4f4f6}
.frame{border:5px solid #35c65a;border-radius:16px;padding:16px 18px;display:flex;align-items:center;justify-content:space-between}
.chip{background:#d5d7dc;color:#17181b;border-radius:32px;padding:12px 16px 12px 24px;font-size:30px;font-weight:600;display:inline-flex;align-items:center;gap:14px}
.chip b{width:34px;height:34px;border-radius:50%;background:#17181b;color:#d5d7dc;display:grid;place-items:center;font-size:26px;line-height:1}
.mark{color:#35c65a;font-size:46px;font-weight:800;line-height:1}
.bad{border:4px solid #ff453a;border-radius:20px;padding:22px 26px 24px;margin-top:26px}
.bad p{font-size:28px;font-weight:700;margin-bottom:16px}
.bad .row{display:flex;align-items:center;justify-content:space-between}
.bad .chip{font-size:25px;padding:11px 14px 11px 20px}
.bad .chip em{font-style:normal;color:#c81e14}
.bad .mark{color:#ff453a}
</style>
<h1>Должно получиться так</h1>
${rights.map(block).join("")}
<section class="bad">
  <p>Похожее право, с точкой, не подойдёт</p>
  <div class="row"><span class="chip"><span>universe<em>.audience-restriction</em>:write</span><b>×</b></span><span class="mark">✕</span></div>
</section>`;
if (!html.replace(/<\/?em>/g, "").includes(WRONG)) throw new Error("плашка ошибки разошлась с WRONG");

const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new" });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 760, height: 600, deviceScaleFactor: 1.5 });
  await page.setContent(html, { waitUntil: "load" });
  const out = path.join(root, "public/guide/wb-key-rights.jpg");
  await page.screenshot({ path: out, type: "jpeg", quality: 88, fullPage: true });
  console.log(out);
} finally {
  await browser.close();
}
