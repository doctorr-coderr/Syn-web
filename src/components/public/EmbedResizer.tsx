"use client";

import { useEffect } from "react";

/** Tells the page that embeds us how tall we are, so the frame never shows a scrollbar. */
export default function EmbedResizer({ slug }: { slug: string }) {
  useEffect(() => {
    if (window.parent === window) return;
    const send = () => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      window.parent.postMessage({ type: "syn:resize", height, slug }, "*"); // the message holds no secrets
    };
    send();
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    return () => ro.disconnect();
  }, [slug]);
  return null;
}
