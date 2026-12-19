"use client";

import { useEffect, useRef } from "react";
import styles from "@/app/storefront2.module.css";

/** Последний кадр — закрытая дверь. Держим его без повторного декодирования. */
export default function Vault() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    let timer: number | undefined;

    function update() {
      if (!video) return;
      window.clearTimeout(timer);
      if (reduced.matches || !visible || document.hidden) {
        video.pause();
        if (reduced.matches && video.currentTime) video.currentTime = 0;
        return;
      }
      // При запрете автозапуска остаётся статичная дверь.
      const play = () => void video.play().catch(() => {});
      if (video.ended) timer = window.setTimeout(play, 13_500);
      else play();
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(video);
    reduced.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    video.addEventListener("ended", update);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
      video.removeEventListener("ended", update);
      window.clearTimeout(timer);
      video.pause();
    };
  }, []);

  return (
    <div className={styles.vaultBackdrop} aria-hidden="true">
      <video
        ref={ref}
        muted
        playsInline
        preload="none"
        width={896}
        height={896}
        poster="/brand/vault-v3.webp"
        src="/brand/vault-v3.mp4"
      />
    </div>
  );
}
