"use client";

import { useState } from "react";
import RbxrubyPanel from "./rbxruby-panel";

/** Страница «Автовыкуп»: полная плашка RBXRUBY + тост страницы. */
export default function RbxrubyPage() {
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  return (
    <>
      <RbxrubyPanel onToast={(text, error) => { setToast({ text, error }); setTimeout(() => setToast(null), 5000); }} />
      {toast && (
        <div role="status" style={{
          position: "fixed", right: 24, top: 24, zIndex: 80, padding: "12px 16px", borderRadius: 12,
          background: toast.error ? "#3a1a1a" : "#10301f", color: toast.error ? "#ff9c8f" : "#5fd68f", fontWeight: 600,
        }}>{toast.text}</div>
      )}
    </>
  );
}
