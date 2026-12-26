import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { GUIDE_OPENED_EVENT } from "@/lib/buyer-journey";
import { KEY_FORM_STAGE, KEY_STEP_VIEWED_EVENT } from "../../../../../bots/shared/key-origin";
import { exactCode } from "../../../../../bots/shared/search-keys";

/**
 * Покупатель открыл свою личную ссылку на инструкцию (28.10.2026).
 *
 * Сигнал для «Пути покупателя» в карточке заказа: дошла ли инструкция, которую
 * мы ему отправили. Пишется событие `GUIDE_OPENED` в последний заказ по коду —
 * не чаще раза в час на заказ и раздел (`stage`). Публичный роут: рейт-лимит,
 * код только по формату, ответ одинаковый при любом исходе (не оракул кодов).
 */
const STAGES = new Set(["key", "passid", "place", "sale"]);
/**
 * Шаги выпуска ключа (11.12.2026, ревью пути клиента): на каком шаге из пяти
 * человек бросает. `key-link` — экран со ссылкой на готовую форму, `key-form` —
 * открыл форму или скопировал ссылку, `key-1…5` — шаги руками, `key-field` —
 * дошёл до поля ключа. По ним же `key-origin.ts` отличает ключ по ссылке от
 * сделанного вручную. С 25.12.2026 шаги те же,
 * что в ботах (`keyCreateSteps`): 3 — первое право, 4 — второе, 5 — сохранить;
 * до этого 3 было именем ключа, 4 — обоими правами. Свой рейт-лимит: шаги
 * листают быстро, и общий (раз в минуту) съел бы их.
 */
const KEY_STEPS = new Set(["key-link", KEY_FORM_STAGE, "key-1", "key-2", "key-3", "key-4", "key-5", "key-field"]);

export async function POST(request: Request) {
  const ip = clientIp(request);
  const body = await request.json().catch(() => null);
  const rawStage = String(body?.stage ?? "");
  const keyStep = KEY_STEPS.has(rawStage);
  const limit = keyStep ? rateLimit(`wb-opened-step:${ip}`, 12, 1 / 10) : rateLimit(`wb-opened:${ip}`, 6, 1 / 60);
  if (!limit.ok) return NextResponse.json({ ok: true });

  const code = String(body?.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{7}$/.test(code)) return NextResponse.json({ ok: true });
  const stage = STAGES.has(rawStage) || keyStep ? rawStage : "guide";
  const ua = request.headers.get("user-agent") ?? "";
  const device = /iphone|ipad|android|mobile/i.test(ua) ? "mobile" : "pc";

  try {
    const order = await prisma.wbOrder.findFirst({
      where: { wbCode: exactCode(code), status: { notIn: ["COMPLETED", "REJECTED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (order) {
      // Форму могут открыть, уйти в шаги руками и вернуться: важен последний раз,
      // поэтому она отмечается раз в минуту, остальное — раз в час.
      const bucket = Math.floor(Date.now() / (stage === KEY_FORM_STAGE ? 60_000 : 3_600_000));
      // Шаги ключа — своё событие: «Путь покупателя» в карточке их не показывает
      // (шесть строк «открыл инструкцию» подряд — шум), а разбор воронки читает.
      await prisma.orderEvent.create({
        data: {
          orderId: order.id,
          type: keyStep ? KEY_STEP_VIEWED_EVENT : GUIDE_OPENED_EVENT,
          idempotencyKey: `${keyStep ? "key-step" : "guide-open"}:${order.id}:${stage}:${bucket}`,
          payload: { stage, device, at: new Date().toISOString() },
        },
      });
    }
  } catch (err: unknown) {
    // P2002 — уже отмечено в этот час. Остальное не должно мешать странице.
    if ((err as { code?: string } | null)?.code !== "P2002") {
      console.warn("[wb-code/opened] не записано:", err instanceof Error ? err.message : err);
    }
  }
  return NextResponse.json({ ok: true });
}
