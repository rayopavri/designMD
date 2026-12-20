"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  BORDER,
  BORDER_SOFT,
  INK,
  INK_ON_LIGHT,
  MUTED,
  SUB,
} from "@/lib/ui-data/tokens";

/** Each brand arrives in its own primary colour: the library's content, not ours. */
const ROTATING_BRANDS = [
  { name: "Linear", color: "#5E6AD2" },
  { name: "Stripe", color: "#635BFF" },
  { name: "Vercel", color: INK },
  { name: "Airbnb", color: "#FF385C" },
  { name: "Spotify", color: "#1ED760" },
  { name: "Ferrari", color: "#DA291C" },
  { name: "Kraken", color: "#7132F5" },
];

const ARRIVE = [0.16, 1, 0.3, 1] as const;
const LEAVE = [0.7, 0, 0.84, 0] as const;

// Two swaps, 1.8s apart, then the word holds. The last swap settles about 4.3s after
// hydration, so the headline is not auto-updating content that needs a pause control
// (WCAG 2.2.2). Hovering the headline also holds it.
const SWAP_MS = 1800;
const MAX_SWAPS = 2;
const EXIT_S = 0.22;
const ENTER_S = 0.48;

function RotatingBrand() {
  const [index, setIndex] = useState(0);
  const reduceMotion = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  // Survive effect re-runs (e.g. reduced motion toggled mid-visit): never more than MAX_SWAPS.
  const swaps = useRef(0);
  const order = useRef<number[] | null>(null);

  // Advances only while the headline is on screen, the tab is visible and the pointer is
  // not on the headline (it has nothing focusable). Reduced motion never starts it.
  useEffect(() => {
    if (reduceMotion || swaps.current >= MAX_SWAPS) return;
    const el = ref.current;
    const headline = el?.closest("h1") ?? null;
    let onScreen = true;
    let hovered = false;
    const onEnter = () => { hovered = true; };
    const onLeave = () => { hovered = false; };
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
    });
    if (el) io.observe(el);
    headline?.addEventListener("pointerenter", onEnter);
    headline?.addEventListener("pointerleave", onLeave);
    // Visit order: the first brand, then two others picked per visit.
    order.current ??= ROTATING_BRANDS.map((_, i) => i).slice(1).sort(() => Math.random() - 0.5);
    const t = setInterval(() => {
      if (!onScreen || hovered || document.visibilityState !== "visible") return;
      setIndex(order.current![swaps.current]);
      swaps.current += 1;
      if (swaps.current >= MAX_SWAPS) clearInterval(t);
    }, SWAP_MS);
    return () => {
      clearInterval(t);
      io.disconnect();
      headline?.removeEventListener("pointerenter", onEnter);
      headline?.removeEventListener("pointerleave", onLeave);
    };
  }, [reduceMotion]);

  // Each word's width in em, measured once the font has loaded. The slot takes the
  // current word's width (not the widest brand's), so no gap opens around a short word.
  const measureRef = useRef<HTMLSpanElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const [easeWidth, setEaseWidth] = useState(false);
  useEffect(() => {
    let cancelled = false;
    document.fonts.ready.then(() => {
      const box = measureRef.current;
      if (cancelled || !box) return;
      const em = parseFloat(getComputedStyle(box).fontSize) || 1;
      setWidths(Array.from(box.children, (c) => (c as HTMLElement).getBoundingClientRect().width / em));
      // The first width replaces "auto" with the same value: apply it without a transition.
      requestAnimationFrame(() => { if (!cancelled) setEaseWidth(true); });
    });
    return () => { cancelled = true; };
  }, []);

  const brand = ROTATING_BRANDS[index];
  // If reduced motion switches on mid-swap, the word fades without vertical travel.
  const travel = reduceMotion ? "0%" : "100%";

  return (
    <span
      ref={ref}
      className="relative inline-grid justify-items-center whitespace-nowrap align-baseline"
      // clip-path, not overflow:hidden: an overflow-clipped inline box takes its
      // baseline from its bottom edge and would drop the word below the line.
      // Clips only vertically; the sides stay open while the width eases.
      // At leading 1.02 the line above's descenders reach ~0.1em into this box
      // and this word's ascenders start ~0.115em down, so the top edge sits at
      // 0.1em: the leaving word never crosses into the line above (it did on
      // phones, where "design" sits right above). The bottom is open by 0.12em
      // so descenders (Spotify, Stripe) aren't cut.
      style={{
        clipPath: "inset(0.1em -1em -0.12em -1em)",
        width: widths ? `${widths[index]}em` : undefined,
        // Width eases once the old word has left, so the line never jumps.
        transition: easeWidth && !reduceMotion ? `width 320ms cubic-bezier(${ARRIVE.join(",")}) ${EXIT_S * 1000}ms` : "none",
      }}
    >
      {/* Off-flow measurer: one span per brand, read once for its width */}
      <span ref={measureRef} aria-hidden className="absolute invisible pointer-events-none left-0 top-0">
        {ROTATING_BRANDS.map((b) => (
          <span key={b.name} className="absolute whitespace-nowrap">{b.name}</span>
        ))}
      </span>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={brand.name}
          className="col-start-1 row-start-1"
          initial={{ y: travel, opacity: 0 }}
          animate={{ y: 0, opacity: 1, transition: { duration: reduceMotion ? 0.25 : ENTER_S, ease: ARRIVE } }}
          exit={{ y: reduceMotion ? "0%" : "-100%", opacity: 0, transition: { duration: reduceMotion ? 0.2 : EXIT_S, ease: LEAVE } }}
          style={{ color: brand.color }}
        >
          {brand.name}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}


export function HomeHero({ skillCount }: { skillCount: number }) {
  return (
    <>
      {/* ── Above-the-fold hero ── */}
      <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
        <div className="mx-auto max-w-6xl px-6 lg:px-8 pt-20 pb-12 text-center">

          {/* Headline — each phrase is its own line; lg:whitespace-nowrap locks
              each to a single line on desktop, smaller viewports wrap freely */}
          <h1
            className="text-[46px] sm:text-[62px] lg:text-[76px] leading-[1.02] font-medium tracking-[-0.025em] mb-7"
            style={{ color: INK }}
          >
            {/* Screen readers get one stable sentence; the rotating word is visual only. */}
            <span className="sr-only">Teach your AI to design like a real brand.</span>
            <span aria-hidden="true">
              <span className="block lg:whitespace-nowrap">Teach your AI to design</span>
              <span className="block lg:whitespace-nowrap">like <RotatingBrand />.</span>
            </span>
          </h1>

          {/* Subheadline */}
          <p
            className="mx-auto max-w-[600px] text-[17px] leading-[1.65] mb-10"
            style={{ color: SUB }}
          >
            Ask an AI for a landing page and you get the same purple gradient everyone gets. Give it a
            brand&apos;s colours, type and spacing first, and it builds something that looks like it belongs.
          </p>

          {/* CTAs — generate is primary USP */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <Link
              href="/generate"
              className="h-12 rounded-full px-7 text-[13.5px] font-medium inline-flex items-center gap-2 transition-opacity hover:opacity-90"
              style={{
                background: INK,
                color: INK_ON_LIGHT,
              }}
            >
              Generate a DESIGN.md
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/library"
              className="h-12 rounded-full border px-7 text-[13.5px] font-medium inline-flex items-center gap-2 transition-opacity hover:opacity-70"
              style={{ borderColor: BORDER, color: SUB }}
            >
              {skillCount > 0 ? `Browse ${skillCount.toLocaleString("en-US")} in the library` : "Browse the library"}
            </Link>
          </div>

          <p className="mt-5 text-[12.5px] leading-[1.6]" style={{ color: MUTED }}>
            One free preview without an account. Sign in free to copy and download the files.
          </p>

        </div>
      </section>

    </>
  );
}
