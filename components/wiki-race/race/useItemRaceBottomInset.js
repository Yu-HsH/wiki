import { useLayoutEffect, useState } from "react";

/** Space occupied by the current race's bottom item/attack controls. */
export default function useItemRaceBottomInset(anchor, enabled = true) {
  const [inset, setInset] = useState(0);

  useLayoutEffect(() => {
    if (!enabled) { setInset(0); return undefined; }
    const scope = anchor.current?.closest(".wr-race-shell, .wr-race") ?? document.body;
    let docks = [];
    const measure = () => {
      const height = window.innerHeight;
      const next = docks.reduce((reserved, dock) => {
        const rect = dock.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= height) return reserved;
        return Math.max(reserved, Math.ceil(height - Math.max(0, rect.top)));
      }, 0);
      setInset(previous => previous === next ? previous : next);
    };
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    const collect = () => {
      const next = [...scope.querySelectorAll("[data-item-race-dock]")];
      if (next.length === docks.length && next.every((dock, index) => dock === docks[index])) return;
      for (const dock of docks) resize?.unobserve(dock);
      docks = next;
      for (const dock of docks) resize?.observe(dock);
      measure();
    };
    collect();
    // The warning toolbar may mount after the Kion/tool controls. Size changes
    // are handled by ResizeObserver; this observer only tracks toolbar nodes.
    const mutation = new MutationObserver(collect);
    mutation.observe(scope, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true, capture: true });
    return () => {
      resize?.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchor, enabled]);

  return inset;
}
