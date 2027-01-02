/**
 * Оформление канала Telegram: аватар (обычный и новогодний) и обложка закрепа.
 *
 *   node scripts/render-channel-look.mjs [папка]
 *
 * Основа — фирменная 3D-дверь хранилища с сайта (public/brand/vault-v3.webp).
 * По умолчанию пишет в bots/shared/assets/channel/: avatar.png, avatar-ny.png, welcome.png.
 * Ставит их в канал scripts/channel-look.mjs. Нужен локальный Google Chrome.
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const out = path.resolve(process.argv[2] || "bots/shared/assets/channel");
const source = `data:image/webp;base64,${readFileSync("public/brand/vault-v3.webp").toString("base64")}`;
const FONTS = '<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@800&family=Inter:wght@700;800&display=swap" rel="stylesheet">';

/** Псевдослучайно, но одинаково при каждом запуске. */
const rnd = (n) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };

/* На картинке 896×896 центр двери — (452, 445), радиус — 308. */
const door = (cx, cy, r) => { const k = r / 308; return `<image href="%VAULT%" x="${cx - 452 * k}" y="${cy - 445 * k}" width="${896 * k}" height="${896 * k}"/>`; };
/* Крупный R$ поверх колеса: в списке чатов аватар — 50 точек, родной не читается. */
const badge = (cx, cy, r) => `<circle cx="${cx}" cy="${cy + r * 0.07}" r="${r * 1.14}" fill="#2a1a66" opacity=".45"/><circle cx="${cx}" cy="${cy}" r="${r * 1.12}" fill="url(#metal)"/>
<circle cx="${cx}" cy="${cy}" r="${r * 1.02}" fill="#45d6aa"/><circle cx="${cx}" cy="${cy}" r="${r * 0.95}" fill="url(#violet)"/>
<text x="${cx}" y="${cy + r * 0.27}" text-anchor="middle" font-family="Unbounded" font-weight="800" font-size="${r * 0.78}" letter-spacing="${-r * 0.05}" fill="#fff">R$</text>`;
const DEFS = `<defs><radialGradient id="bg" cx=".5" cy=".3" r=".85"><stop stop-color="#b9a6ff"/><stop offset=".5" stop-color="#6c4fe0"/><stop offset="1" stop-color="#25174f"/></radialGradient>
<linearGradient id="violet" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#8d70f3"/><stop offset="1" stop-color="#4b2fc0"/></linearGradient>
<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff"/><stop offset=".5" stop-color="#b9b3dc"/><stop offset="1" stop-color="#f4f1ff"/></linearGradient>
<linearGradient id="cover" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2e2052"/><stop offset=".6" stop-color="#7556e8"/><stop offset="1" stop-color="#45d6aa"/></linearGradient></defs>`;

const HAT = `<g transform="translate(500 262) rotate(-7)"><path d="M-236 30 C-222 -120 -90 -226 70 -206 C210 -188 296 -90 312 40 L236 40Z" fill="#e8364f"/>
<path d="M-236 30 C-222 -120 -90 -226 30 -208 C-90 -180 -150 -90 -156 34Z" fill="#fff" opacity=".16"/><circle cx="304" cy="44" r="50" fill="#fff"/><rect x="-272" y="2" width="530" height="88" rx="44" fill="#fff"/></g>`;
const SNOW = Array.from({ length: 44 }, (_, i) => ({ x: rnd(i) * 1024, y: rnd(i + 300) * 1024, r: 5 + rnd(i + 700) * 11, o: 0.45 + rnd(i + 900) * 0.5 }))
  .filter((f) => Math.hypot(f.x - 512, f.y - 590) > 225)
  .map((f) => `<circle cx="${f.x}" cy="${f.y}" r="${f.r}" fill="#fff" opacity="${f.o}"/>`).join("");

/**
 * У исходника вшит белый фон. Заливаем прозрачностью от краёв: внутренние блики
 * двери остаются, а край в пару точек смягчаем, чтобы не было белой каймы.
 */
async function cutOut(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, img.width, img.height);
  const { width: w, height: h } = img;
  const px = data.data;
  const light = (i) => Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  const gone = new Uint8Array(w * h);
  const queue = [];
  const visit = (x, y) => {
    const i = y * w + x;
    if (x < 0 || y < 0 || x >= w || y >= h || gone[i] || light(i) < 236) return;
    gone[i] = 1;
    queue.push([x, y]);
  };
  for (let x = 0; x < w; x++) { visit(x, 0); visit(x, h - 1); }
  for (let y = 0; y < h; y++) { visit(0, y); visit(w - 1, y); }
  while (queue.length) { const [x, y] = queue.pop(); visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1); }
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    if (gone[i]) { px[i * 4 + 3] = 0; continue; }
    let near = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) near += gone[i + dy * w + dx];
    if (near) px[i * 4 + 3] = Math.round(255 * Math.max(0, 1 - near / 13));
  }
  for (let i = 0; i < w * h; i++) if (gone[i]) px[i * 4 + 3] = 0;
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL("image/png");
}

const svg = (w, h, body) => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${DEFS}${body}</svg>`;
const SKY = '<rect width="1024" height="1024" fill="url(#bg)"/>';
const CHIPS = [["🎟 Коды", 92, 150], ["🎮 Геймпасс", 258, 196], ["🎁 Подарки", 470, 186]]
  .map(([text, x, w]) => `<rect x="${x}" y="580" width="${w}" height="56" rx="28" fill="#fff"/><text x="${x + w / 2}" y="617" text-anchor="middle" fill="#251b3f">${text}</text>`).join("");

const PICTURES = [
  ["avatar", 1024, 1024, `${SKY}${door(512, 512, 474)}${badge(512, 512, 205)}`],
  ["avatar-ny", 1024, 1024, `${SKY}${door(512, 590, 400)}${badge(512, 590, 180)}${SNOW}${HAT}`],
  ["welcome", 1280, 720, `<rect width="1280" height="720" fill="url(#cover)"/><circle cx="1000" cy="350" r="400" fill="#fff" opacity=".07"/><circle cx="1000" cy="350" r="316" fill="#fff" opacity=".07"/>
<ellipse cx="1000" cy="655" rx="210" ry="22" fill="#251b3f" opacity=".4"/>${door(1000, 350, 262)}${badge(1000, 350, 104)}
<g font-family="Inter" font-weight="800"><rect x="98" y="90" width="330" height="60" rx="30" fill="#251b3f"/><rect x="92" y="84" width="330" height="60" rx="30" fill="#45d6aa"/>
<text x="257" y="124" font-size="28" text-anchor="middle" letter-spacing="1.5" fill="#173f34">НАЧНИТЕ ОТСЮДА</text></g>
<g font-family="Unbounded" font-weight="800" font-size="72" letter-spacing="-3.5" fill="#fff"><text x="88" y="256">Добро</text><text x="88" y="340">пожаловать</text><text x="88" y="430" fill="#ffd36b">в RobloxBank</text></g>
<text x="92" y="508" font-family="Inter" font-weight="700" font-size="34" fill="#ece6ff">Robux для Roblox без пароля</text><g font-family="Inter" font-weight="800" font-size="25">${CHIPS}</g>`],
];

mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new" });
try {
  const studio = await browser.newPage();
  const vault = await studio.evaluate(cutOut, source);
  for (const [name, width, height, body] of PICTURES) {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><head>${FONTS}<style>body{margin:0}svg{display:block}</style></head><body>${svg(width, height, body).replaceAll("%VAULT%", vault)}</body></html>`, { waitUntil: "networkidle0", timeout: 60_000 });
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    await page.close();
    console.log(path.join(out, `${name}.png`));
  }
} finally {
  await browser.close();
}
