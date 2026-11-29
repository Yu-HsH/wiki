import { useLayoutEffect, useState } from "react";
import useItemRaceBottomInset from "../wiki-race/race/useItemRaceBottomInset.js";

/** Keep the emote controls out of the article navigation and combat hit areas. */
export default function useKionDockPlacement(anchor, floating, enabled) {
  const combatInset = useItemRaceBottomInset(anchor, enabled);
  const [navigation, setNavigation] = useState({ right: 16, bottom: 0, pickerBottom: 0, expanded: false });

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    // Navigation belongs to this race. Search/link launchers are body portals,
    // and the top shortcut mounts only after scrolling.
    const scope = anchor.current?.closest(".wr-race") ?? document.body;
    const controls = floating.current?.querySelector(".s5-kion-controls");
    let nodes = [];
    const measure = () => {
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      const mobile = width <= 760;
      const margin = mobile ? 10 : 16;
      const gap = 12;
      const rows = nodes.map(node => ({ node, rect: node.getBoundingClientRect() }))
        .filter(({ node, rect }) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < height
          && window.getComputedStyle(node).visibility !== "hidden");
      const expanded = mobile && rows.some(({ node }) => node.matches(".wiki-nav-rail.is-expanded"));
      const right = Math.ceil(rows.reduce((offset, { rect }) => rect.left >= width / 2
        ? Math.max(offset, width - rect.left + gap) : offset, margin));
      const dockWidth = Math.max(floating.current?.getBoundingClientRect().width ?? 0, controls?.getBoundingClientRect().width ?? 0);
      const controlsLeft = width - right - dockWidth;
      // KionEmotePicker right-aligns its at-most-352px panel in this lane.
      // A shortcut in the opposite column must not consume its vertical space.
      const pickerLeft = Math.max(12, width - right - 352);
      // Narrow phones can share the emote column with the left-hand top/search
      // shortcuts. Lift above their actual bounds; the TOC keeps its right lane.
      const bottom = Math.ceil(rows.reduce((offset, { node, rect }) => node.matches(".scroll-top-btn--race, .item-tool-launcher")
        && rect.left < width / 2 && rect.right + gap > controlsLeft
        ? Math.max(offset, height - rect.top) : offset, 0));
      const pickerBottom = Math.ceil(rows.reduce((offset, { node, rect }) => node.matches(".scroll-top-btn--race, .item-tool-launcher")
        && rect.left < width / 2 && rect.right + gap > pickerLeft
        ? Math.max(offset, height - rect.top) : offset, 0));
      setNavigation(previous => previous.right === right && previous.bottom === bottom && previous.pickerBottom === pickerBottom && previous.expanded === expanded
        ? previous : { right, bottom, pickerBottom, expanded });
    };
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    const attributes = new MutationObserver(measure);
    const collect = () => {
      const next = [...new Set([...scope.querySelectorAll(".wiki-nav-rail, .scroll-top-btn--race"),
        ...document.body.querySelectorAll(":scope > .item-tool-launcher")])];
      if (next.length === nodes.length && next.every((node, index) => node === nodes[index])) return;
      for (const node of nodes) resize?.unobserve(node);
      attributes.disconnect();
      nodes = next;
      for (const node of nodes) {
        resize?.observe(node);
        attributes.observe(node, { attributes: true, attributeFilter: ["class", "style"] });
      }
      measure();
    };
    if (controls) resize?.observe(controls);
    if (floating.current) resize?.observe(floating.current);
    collect();
    measure();
    const mutation = new MutationObserver(collect);
    mutation.observe(scope, { childList: true, subtree: true });
    if (scope !== document.body) mutation.observe(document.body, { childList: true });
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true, capture: true });
    return () => {
      resize?.disconnect();
      attributes.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchor, floating, enabled]);

  return { rightInset: navigation.right, bottomInset: Math.max(combatInset, navigation.bottom),
    pickerBottomInset: Math.max(combatInset, navigation.pickerBottom), navigationExpanded: navigation.expanded };
}
