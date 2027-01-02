#!/usr/bin/env python3
"""Похожие функции TG ↔ ВК — замер копий для волны 2 (docs/roadmap.md, docs/CODEMAP.md).

    python3 scripts/bot-copy-pairs.py            # текущие bots/tg и bots/vk
    python3 scripts/bot-copy-pairs.py TG.ts VK.ts  # любые две версии (например, из git show)

Функция верхнего уровня (`function` / `async function`, от строки объявления до
следующей) — набор строк без пробелов по краям и без комментариев. Пары ищем
жадно по сходству `difflib.SequenceMatcher.ratio()` по строкам: каждая функция
входит не больше чем в одну пару. Порог 30 %, функции короче 10 строк и пары,
где одна сторона втрое длиннее другой, не считаем.

Счёт с 15.12.2026 — этим скриптом; до него замер был разовым, и его числа
(41 → 33 → 31) с этими не сравнивать: на одном и том же коде этот даёт 33, а не 31.
"""
import difflib
import re
import sys

FN = re.compile(r"^(?:export )?(?:async )?function ([A-Za-z0-9_]+)\s*[(<]")
THRESHOLD = 0.30
MIN_LINES = 10


def functions(path):
    lines = open(path, encoding="utf8").read().split("\n")
    starts = [(i, FN.match(l).group(1)) for i, l in enumerate(lines) if FN.match(l)]
    out = {}
    for k, (i, name) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(lines)
        body = [re.sub(r"\s+", " ", l.strip()) for l in lines[i:end]]
        out[name] = [l for l in body if l and not l.startswith(("//", "*", "/*"))]
    return out


def pairs(tg_path, vk_path):
    tg, vk = functions(tg_path), functions(vk_path)
    found = []
    for tn, tb in tg.items():
        if len(tb) < MIN_LINES:
            continue
        for vn, vb in vk.items():
            if len(vb) < MIN_LINES or max(len(tb), len(vb)) > 3 * min(len(tb), len(vb)):
                continue
            ratio = difflib.SequenceMatcher(None, tb, vb, autojunk=False).ratio()
            if ratio >= THRESHOLD:
                found.append((ratio, tn, vn, len(tb), len(vb)))
    found.sort(reverse=True)
    used_tg, used_vk, result = set(), set(), []
    for item in found:
        if item[1] in used_tg or item[2] in used_vk:
            continue
        used_tg.add(item[1])
        used_vk.add(item[2])
        result.append(item)
    return result


if __name__ == "__main__":
    tg_path, vk_path = (sys.argv[1], sys.argv[2]) if len(sys.argv) > 2 else ("bots/tg/handlers.ts", "bots/vk/handlers.ts")
    result = pairs(tg_path, vk_path)
    print(f"пар: {len(result)}, строк на меньшей стороне: {sum(min(a, b) for *_, a, b in result)}")
    for ratio, tn, vn, a, b in result:
        print(f"  {ratio:4.0%}  {tn} ({a}) ~ {vn} ({b})")
