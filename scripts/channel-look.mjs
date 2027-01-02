/**
 * Поставить оформление канала Telegram: аватар, описание, закреп «Начните отсюда».
 *
 *   node scripts/channel-look.mjs avatar|avatar-ny|about|welcome …
 *
 * Запускать в контейнере TG-бота: нужны TG_TOKEN и TG_CHANNEL_ID, картинки лежат
 * в bots/shared/assets/channel/ (их рисует scripts/render-channel-look.mjs).
 * `welcome` публикует новый пост без звука и закрепляет его; прежний закреп
 * остаётся в канале обычным постом. Повторный `welcome` — второй пост.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SITE = "https://robloxbank.ru";
const BOT = "https://t.me/RobloxBankBot";
const button = (style, url, text) => `<tg-button-row align="center"><tg-button type="url" style="${style}" url="${url}">${text}</tg-button></tg-button-row>`;

/** Лимит Telegram — 255 символов. */
export const ABOUT = [
  "💜 Robux для Roblox без пароля: коды, геймпасс и подарки",
  "🤖 Купить и следить за заказом: @RobloxBankBot",
  "💬 Поддержка: @RobloxBank_PA",
  "🌐 robloxbank.ru",
].join("\n");

export const WELCOME = [
  '<img src="tg://photo?id=cover"/>',
  "<h2>💜 Добро пожаловать в RobloxBank</h2>",
  "<p>Здесь пополняют Robux и узнают новости первыми. <b>Пароль от Roblox мы не спрашиваем никогда.</b></p>",
  button("primary", `${SITE}/#codes`, "🎟 Купить код Robux"),
  button("success", BOT, "🤖 Открыть нашего бота"),
  "<h3>Какой способ выбрать?</h3>",
  '<table striped><tr><td align="center"><b>🎟 Код</b></td><td align="center">вводите сами на сайте Roblox, Robux сразу на балансе</td></tr><tr><td align="center"><b>🎮 Геймпасс</b></td><td align="center">присылаете боту ключ, остальное делаем мы</td></tr><tr><td align="center"><b>🎁 Подарок</b></td><td align="center">код в открытке для друга</td></tr></table>',
  "<h3>Частые вопросы</h3>",
  `<details><summary>📦 Где мой заказ?</summary><p>Статус всегда в боте: <a href="${BOT}?start=order">открыть мой заказ</a>.</p></details>`,
  `<details><summary>🟣 У меня карточка с Wildberries</summary><p>Код с карточки активируется в боте. Шаги и ответы — <a href="${BOT}?start=wbhelp">здесь</a>.</p></details>`,
  `<details><summary>🔒 Это безопасно?</summary><p>Пароль не нужен ни для кода, ни для геймпасса. Почитайте <a href="${SITE}/reviews">отзывы</a> и <a href="${SITE}/guarantees">гарантии</a>.</p></details>`,
  "<blockquote>⚠️ В Telegram мы — только @RobloxBankBot и @RobloxBank_PA. Если пишет кто-то другой от нашего имени, это мошенник.</blockquote>",
  `<footer>RobloxBank · <a href="${SITE}">robloxbank.ru</a></footer>`,
].join("\n");

const picture = (name) => new Blob([readFileSync(`bots/shared/assets/channel/${name}.png`)], { type: "image/png" });

async function call(method, fields) {
  const form = new FormData();
  form.set("chat_id", process.env.TG_CHANNEL_ID);
  for (const [key, value] of Object.entries(fields)) {
    if (value instanceof Blob) form.set(key, value, "picture.png");
    else form.set(key, String(value));
  }
  const response = await fetch(`https://api.telegram.org/bot${process.env.TG_TOKEN}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
  const data = await response.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

const STEPS = {
  avatar: async () => { await call("setChatPhoto", { photo: picture("avatar") }); },
  "avatar-ny": async () => { await call("setChatPhoto", { photo: picture("avatar-ny") }); },
  about: async () => { await call("setChatDescription", { description: ABOUT }); },
  welcome: async () => {
    const post = await call("sendRichMessage", {
      rich_message: JSON.stringify({ html: WELCOME, media: [{ id: "cover", media: { type: "photo", media: "attach://cover" } }] }),
      cover: picture("welcome"),
      disable_notification: true,
    });
    await call("pinChatMessage", { message_id: post.message_id, disable_notification: true });
    return `пост №${post.message_id} закреплён`;
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const steps = process.argv.slice(2);
  if (!steps.length || steps.some((s) => !STEPS[s])) throw new Error(`шаги: ${Object.keys(STEPS).join(" | ")}`);
  if (!process.env.TG_TOKEN || !process.env.TG_CHANNEL_ID) throw new Error("нужны TG_TOKEN и TG_CHANNEL_ID");
  for (const step of steps) console.log(step, "✅", (await STEPS[step]()) ?? "");
}
