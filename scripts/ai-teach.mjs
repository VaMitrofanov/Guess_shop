#!/usr/bin/env node
/* ─────────────────────────────────────────────────────────────────────────────
   Учитель ИИ-воркера в Claude Code (решение владельца 13.12.2026,
   docs/decisions/2026-12-13-ai-teach-here-answer-cheap.md).

   Учит Claude по подписке, а не бот за токены API. Примеры модель берёт из двух
   мест: учебник `bots/shared/support-ai-lessons.ts` (правится в коде, запреты
   проверяет тест) и пары библиотеки с отметкой gold. Остальные пары — материал
   для разбора, модель их не видит. Порядок сессии:
     1) node scripts/ai-teach.mjs export [--since 2026-12-01] [--out <папка>]
        — свежие пары «вопрос → ответ оператора», решения воркера из журнала,
        правила владельца и кандидаты в устаревшие пары → JSON + читаемый .txt;
     2) Claude читает выгрузку и пишет вердикт:
        { "drop": ["<вопрос пары>", …], "gold": ["<вопрос пары>", …],
          "rulesAdd": ["<правило>", …] }   ← rulesAdd только после «да» владельца;
     3) node scripts/ai-teach.mjs apply <verdict.json>
        — чистка шпаргалки кодом самого бота (`curateExamples`: убранные пары
        уходят в чёрный список, сбор их не вернёт), правила — в /ai_rules.

   Доступ к проду — из окружения (адреса и UUID в репозиторий не пишем, они в HANDOFF):
     RB_SSH_HOST      ssh-хост базы и TG-бота (alias из ~/.ssh/config)
     RB_DB_CONTAINER  контейнер Postgres
     RB_TG_APP        префикс имени контейнера TG-бота (UUID приложения Coolify)
   ───────────────────────────────────────────────────────────────────────── */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = (k) => {
  const v = process.env[k]?.trim();
  if (!v) {
    console.error(`Нужна переменная окружения ${k} (значение — в HANDOFF.md, раздел «Учитель воркера»).`);
    process.exit(2);
  }
  return v;
};

function sql(query) {
  const host = env("RB_SSH_HOST");
  const box = env("RB_DB_CONTAINER");
  return execFileSync("ssh", [host, `docker exec -i ${box} psql -U rb -d robloxbank -At -v ON_ERROR_STOP=1`], {
    input: query, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
  });
}

/** Выполнить TS внутри контейнера TG-бота (его код, его база, его окружение). */
function inTgBot(ts, stdinJson) {
  const host = env("RB_SSH_HOST");
  const app = env("RB_TG_APP");
  const file = `/app/bots/tg/.ai-teach-${Date.now()}.ts`;
  const box = `$(docker ps --format '{{.Names}}' | grep '^${app}' | head -1)`;
  const payload = Buffer.from(JSON.stringify(stdinJson)).toString("base64");
  const script = `${ts}\n`;
  return execFileSync("ssh", [host, `C=${box}; docker exec -i "$C" sh -c 'cat > ${file} && AI_TEACH_INPUT=${payload} ../../node_modules/.bin/tsx ${file}; rc=$?; rm -f ${file}; exit $rc'`], {
    input: script, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
}

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
};

/** Признаки устаревших правил в старых ответах операторов (кандидаты — решает Claude). */
const STALE = [
  [/откро(йте|ть)\s+(игр|плейс)|сделайте\s+(игру|плейс)\s+публичн|публичн\p{L}*\s+(игр|плейс)/iu, "закрытая игра выкупу не мешает"],
  [/удал(ите|ить)\s+(ключ|сообщени)/iu, "ключ не секрет — не удаляем (12.12)"],
  [/inventory|game-pass:read|commerce-product|legacy-universe/i, "права ключа — ровно два: game-pass:write и universe:write"],
  [/(7|семь)\s+дн|недел/iu, "срок Pending не называем"],
  [/авито|avito|донор/iu, "Авито и донора нет"],
  [/реквизит|на\s+карту|переведите|перевод(?:ом|ите)/iu, "переводы не принимаем, только Т‑Банк (31.12)"],
  [/меня\p{L}*\s+правил|медленнее|задержк/iu, "о задержках сами не говорим (31.12)"],
  [/studio|студи/iu, "Studio не предлагаем: ключ — первым всегда"],
];

async function exportCmd() {
  const since = arg("--since", new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10));
  // В выгрузке переписка покупателей — только во временную папку, не в репозиторий (он публичный).
  const out = arg("--out", join(tmpdir(), "rb-ai-teach"));
  mkdirSync(out, { recursive: true });
  const lib = JSON.parse(sql(`select coalesce(metadata::jsonb->'items','[]'::jsonb) from "WbSyncCursor" where stream='ai-examples';`) || "[]");
  const rules = JSON.parse(sql(`select coalesce(metadata::jsonb->'rules','[]'::jsonb) from "WbSyncCursor" where stream='pa-support';`) || "[]");
  const logs = sql(`select coalesce(json_agg(x order by x."createdAt"), '[]') from (select "createdAt", channel, action, category, "orderCode", left(question, 600) question, left(coalesce(answer, ''), 800) answer, left(coalesce(summary, ''), 300) summary from "AiSupportLog" where "createdAt" >= '${since}' and action <> 'ignore') x;`);
  const items = lib.map((x, i) => ({ i, ...x }));
  const fresh = items.filter((x) => x.at >= since);
  const stale = items.filter((x) => x.at < since).map((x) => ({ ...x, why: STALE.filter(([re]) => re.test(x.answer)).map(([, w]) => w) })).filter((x) => x.why.length);
  const dump = { since, exportedAt: new Date().toISOString(), rules, logs: JSON.parse(logs || "[]"), fresh, stale, total: items.length };
  writeFileSync(join(out, "export.json"), JSON.stringify(dump, null, 1));
  const one = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const txt = [
    `ВЫГРУЗКА ${dump.exportedAt} · с ${since} · библиотека ${items.length} пар`,
    "", `ПРАВИЛА ВЛАДЕЛЬЦА (${rules.length}):`, ...rules.map((r, i) => `${i + 1}. ${r}`),
    "", `ЖУРНАЛ ВОРКЕРА (${dump.logs.length}):`, ...dump.logs.map((l) => `[${l.createdAt.slice(0, 16)} ${l.channel} ${l.action}/${l.category}] В: ${one(l.question, 220)}\n   ИИ: ${one(l.answer || l.summary, 300)}`),
    "", `СВЕЖИЕ ПАРЫ ОПЕРАТОРОВ (${fresh.length}):`, ...fresh.map((x) => `#${x.i} [${x.channel} ${String(x.at).slice(0, 10)}${x.gold ? " gold" : ""}] В: ${one(x.question, 200)}\n   О: ${one(x.answer, 320)}`),
    "", `СТАРЫЕ ПАРЫ — КАНДИДАТЫ В УСТАРЕВШИЕ (${stale.length}):`, ...stale.map((x) => `#${x.i} [${x.channel} ${String(x.at).slice(0, 10)}] (${x.why.join("; ")}) В: ${one(x.question, 160)}\n   О: ${one(x.answer, 280)}`),
  ].join("\n");
  writeFileSync(join(out, "export.txt"), txt);
  console.log(`Готово: ${join(out, "export.txt")} — свежих ${fresh.length}, журнал ${dump.logs.length}, кандидатов в устаревшие ${stale.length}, правил ${rules.length}.`);
}

async function applyCmd() {
  const file = process.argv[3];
  if (!file) { console.error("node scripts/ai-teach.mjs apply <verdict.json>"); process.exit(2); }
  const v = JSON.parse(readFileSync(file, "utf8"));
  const verdict = { drop: v.drop ?? [], gold: v.gold ?? [], rulesAdd: v.rulesAdd ?? [] };
  const ts = `
import { db } from "../shared/db";
import { curateExamples } from "../shared/support-ai-learn";
const v = JSON.parse(Buffer.from(process.env.AI_TEACH_INPUT ?? "", "base64").toString("utf8"));
(async () => {
  const cur = await curateExamples(db, { drop: v.drop, gold: v.gold });
  let rules = 0;
  if (v.rulesAdd.length) {
    const row = await db.wbSyncCursor.findUnique({ where: { stream: "pa-support" } });
    const meta = (row?.metadata ?? {}) as Record<string, unknown>;
    const list = Array.isArray(meta.rules) ? (meta.rules as string[]) : [];
    const next = [...list, ...v.rulesAdd.filter((r: string) => !list.includes(r))].slice(-60);
    rules = next.length - list.length;
    await db.wbSyncCursor.update({ where: { stream: "pa-support" }, data: { metadata: { ...meta, rules: next } as never } });
  }
  console.log(JSON.stringify({ ...cur, rulesAdded: rules }));
  // Модули бота держат соединения и таймеры — без exit процесс не завершится.
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
`;
  const res = inTgBot(ts, verdict);
  console.log(`Применено: ${res.trim()}`);
}

const cmd = process.argv[2];
if (cmd === "export") await exportCmd();
else if (cmd === "apply") await applyCmd();
else {
  console.log("node scripts/ai-teach.mjs export [--since YYYY-MM-DD] [--out <папка>]\nnode scripts/ai-teach.mjs apply <verdict.json>");
  process.exit(cmd ? 2 : 0);
}
