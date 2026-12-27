"use client";

import { useState } from "react";
import { KEY_FORM_URL } from "../../bots/shared/key-steps";

/**
 * Ссылка на форму ключа — в буфер. Встроенный браузер Telegram и ВК не знает
 * входа в Roblox: человек вставляет её туда, где уже вошёл (владелец 25.12.2026).
 */
export default function CopyKeyForm({ className, onCopy }: { className?: string; onCopy?: () => void }) {
  const [state, setState] = useState<"idle" | "done" | "fail">("idle");
  const copy = async () => {
    onCopy?.();
    try {
      await navigator.clipboard.writeText(KEY_FORM_URL);
      setState("done");
    } catch {
      setState("fail");
    }
  };
  return (
    <>
      <button type="button" className={className} onClick={() => void copy()} aria-live="polite">
        {state === "done" ? "✓ Скопировано — вставьте туда, где есть вход в Roblox" : "📋 Скопировать ссылку"}
      </button>
      {/* Буфер закрыт — ссылку можно выделить руками. */}
      {state === "fail" && <small style={{ overflowWrap: "anywhere", userSelect: "all" }}>{KEY_FORM_URL}</small>}
    </>
  );
}
