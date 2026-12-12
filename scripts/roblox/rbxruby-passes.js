// Только чтение: видит ли RBXRUBY пассы ника на плейсе. Ничего не резервирует.
// Запуск из корня репо: ssh rf 'docker exec -i robloxbank-web node - <ник> <placeId> [placeId…]' < scripts/roblox/rbxruby-passes.js
const [nick, ...places] = process.argv.slice(2);
(async () => {
  for (const placeUrl of places) {
    const r = await fetch("https://rbxruby.io/api/orders/gamepass/passes", {
      method: "POST",
      headers: { "api-key": process.env.RBXRUBY_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ robloxUsername: nick, placeUrl }),
      signal: AbortSignal.timeout(20000),
    });
    console.log(placeUrl, r.status, (await r.text()).slice(0, 400));
  }
})();
