/**
 * useAnimatedNumber — micro-interaction hooks (CSS keyframes live in
 * globals.css; these hooks own the JS-driven value easing).
 *
 * - useAnimatedNumber: eases a numeric value to its new target with
 *   requestAnimationFrame + easeOutCubic. Under prefers-reduced-motion it
 *   jumps straight to the target. Transform/opacity only elsewhere, so no
 *   layout thrash; ~350ms so it never feels laggy on a phone.
 * - usePrevious: the previous render's value (undefined on first render) —
 *   the honest basis for rise/fall indicators: no previous value, no arrow.
 * - usePrefersReducedMotion: live matchMedia subscription.
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { easeOutCubic, prefersReducedMotion } from "@/lib/animation";

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref.current;
}

export function useAnimatedNumber(target: number, durationMs = 350): number {
  const reduced = usePrefersReducedMotion();
  const [display, setDisplay] = useState(target);
  // The value the current animation is easing FROM — kept in a ref so a
  // mid-flight target change eases from where the number visibly is.
  const fromRef = useRef(target);
  const displayRef = useRef(target);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    if (!Number.isFinite(target)) return;
    cancelAnimationFrame(rafRef.current);
    if (reduced || fromRef.current === target) {
      fromRef.current = target;
      displayRef.current = target;
      setDisplay(target);
      return;
    }
    const from = displayRef.current;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const value = from + (target - from) * easeOutCubic(t);
      displayRef.current = value;
      setDisplay(value);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        fromRef.current = target;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [target, durationMs, reduced]);

  return display;
}
