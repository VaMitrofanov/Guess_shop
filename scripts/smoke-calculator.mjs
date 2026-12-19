#!/usr/bin/env node
// Локальный Next.js, отдельный профиль Chrome и тестовые ответы для всех API.
// node scripts/smoke-calculator.mjs [порт] [каталог для снимков]
import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const port = Number(process.argv[2] || 3000);
const origin = new URL(`http://127.0.0.1:${port}`).origin;
const captures = process.argv[3];
const browser = await puppeteer.launch({
  channel: "chrome", headless: true,
  ...(process.env.CHROME_PATH && { executablePath: process.env.CHROME_PATH }),
});

try {
  for (const [width, theme] of [[375, "light"], [320, "dark"], [1440, "light"]]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 940 });
    await page.emulateMediaFeatures([
      { name: "prefers-reduced-motion", value: "reduce" },
      { name: "prefers-color-scheme", value: theme },
    ]);
    let searches = 0;
    let failed = false;
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== origin) return request.abort();
      if (!url.pathname.startsWith("/api/")) return request.continue();
      const json = (data) => request.respond({ contentType: "application/json", body: JSON.stringify(data) });
      if (url.pathname !== "/api/roblox/gamepasses") return json(null);
      searches++;
      const username = url.searchParams.get("query");
      if (username === "Missing") return json({ success: true, userExists: false });
      if (username === "Retry" && !failed) {
        failed = true;
        return json({ success: false });
      }
      return json({
        success: true, account: { username, displayName: "Tester" },
        gamepasses: [{ id: 42, price: 1429 }, { id: 43, price: 715, isForSale: false }],
      });
    });
    await page.goto(origin + "/#calculator", { waitUntil: "networkidle2", timeout: 60000 });
    const field = "#calculator-username";
    const next = '#calculator a[href^="/checkout?"]';
    const fill = async (selector, value) => {
      await page.focus(selector);
      await page.$eval(selector, (input) => input.select());
      await page.keyboard.type(value);
    };
    const capture = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (captures) {
        const box = await page.$("#calculator");
        await box.screenshot({ path: join(captures, `${width}-${name}.png`) });
      }
    };
    await fill("#robux-amount", "99");
    await fill(field, "Tester");
    await page.waitForSelector("#calculator-amount-note");
    assert.equal(await page.$(next), null);
    await capture("invalid");
    assert.equal(searches, 0);
    await fill("#robux-amount", "1000");
    await page.waitForSelector(next);
    assert.match(await page.$eval(next, (link) => link.href), /gamepassId=42/);
    await capture("ready");
    await page.click("#calculator button[aria-pressed]");
    await page.waitForSelector('#calculator a[href^="/guide?"][href*="flow=order"]');
    assert.doesNotMatch(await page.$eval(next, (link) => link.href), /gamepassId/);
    assert.equal(searches, 1);
    await fill(field, "Missing");
    await page.waitForSelector("#calculator-username-note");
    assert.equal(await page.$(next), null);
    await fill(field, "Retry");
    const retry = '#calculator [role="status"] button';
    await page.waitForSelector(retry);
    await page.click(retry);
    await page.waitForSelector(next);
    assert.equal(searches, 4);
    console.log(`OK ${width}px ${theme}: validation, matching, repricing, missing account, retry`);
    await page.close();
  }
} finally {
  await browser.close();
}
