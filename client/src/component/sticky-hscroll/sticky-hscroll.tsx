import React, { useEffect, useRef, useState } from "react";

/**
 * A horizontal scrollbar for a wide table that stays in view. A table taller than the window
 * has its own scrollbar at the very bottom, so moving sideways meant scrolling down first.
 * Place this inside a sticky footer (or anywhere that stays on screen): it mirrors the
 * target's scroll width and scrolls it both ways. Hidden while the target fits.
 */
export default function StickyHScroll({ target }: { target: React.RefObject<HTMLElement | null> }) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = target.current;
    if (!el) return undefined;
    const measure = () => {
      setWidth(el.scrollWidth);
      setVisible(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    // Rows load and columns change after mount; the table itself resizes, not only the box.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    window.addEventListener("resize", measure);

    // Two-way sync, guarded so one scroll event does not bounce back as another.
    let syncing = false;
    const fromTarget = () => {
      if (syncing || !barRef.current) { syncing = false; return; }
      syncing = true;
      barRef.current.scrollLeft = el.scrollLeft;
    };
    el.addEventListener("scroll", fromTarget, { passive: true });
    const bar = barRef.current;
    const fromBar = () => {
      if (syncing || !bar) { syncing = false; return; }
      syncing = true;
      el.scrollLeft = bar.scrollLeft;
    };
    bar?.addEventListener("scroll", fromBar, { passive: true });

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      el.removeEventListener("scroll", fromTarget);
      bar?.removeEventListener("scroll", fromBar);
    };
  }, [target]);

  return (
    <div
      ref={barRef}
      aria-hidden
      className="sticky-hscroll"
      style={{ overflowX: "auto", overflowY: "hidden", height: 14, display: visible ? "block" : "none" }}
    >
      <div style={{ width, height: 1 }} />
    </div>
  );
}
