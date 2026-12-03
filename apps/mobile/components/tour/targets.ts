import { useEffect, useRef, type RefObject } from "react";
import type { View } from "react-native";

export type TourTargetId =
  | "balance"
  | "add-money"
  | "send"
  | "swap"
  | "actions";

export interface TourRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const targets = new Map<TourTargetId, RefObject<View | null>>();

/**
 * Marks a view as something the Home tour can point at. Put the ref on a plain
 * `View` with `collapsable={false}`, or Android flattens it away and there is
 * nothing to measure.
 */
export function useTourTarget(id: TourTargetId): RefObject<View | null> {
  const ref = useRef<View | null>(null);
  useEffect(() => {
    targets.set(id, ref);
    return () => {
      if (targets.get(id) === ref) targets.delete(id);
    };
  }, [id]);
  return ref;
}

export function measureInWindow(view: View | null): Promise<TourRect | null> {
  return new Promise((resolve) => {
    if (!view) return resolve(null);
    view.measureInWindow((x, y, width, height) =>
      resolve(width > 0 && height > 0 ? { x, y, width, height } : null)
    );
  });
}

/** The box around every listed target that is on screen, or null for none. */
export async function measureTourTargets(
  ids: TourTargetId[]
): Promise<TourRect | null> {
  const rects = (
    await Promise.all(
      ids.map((id) => measureInWindow(targets.get(id)?.current ?? null))
    )
  ).filter((rect): rect is TourRect => rect !== null);
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

let replayRequested = false;
const replayListeners = new Set<() => void>();

/** Asks for the Home tour again; it starts the next time Home is on screen. */
export function requestHomeTour(): void {
  replayRequested = true;
  replayListeners.forEach((listener) => listener());
}

export function takeHomeTourRequest(): boolean {
  const requested = replayRequested;
  replayRequested = false;
  return requested;
}

export function onHomeTourRequest(listener: () => void): () => void {
  replayListeners.add(listener);
  return () => {
    replayListeners.delete(listener);
  };
}

let returnToTop: (() => void) | null = null;

/**
 * Home hands over a way to scroll itself back to the top. Every stop sits in
 * the first screenful, so the tour only measures from there.
 */
export function registerTourScrollReset(reset: () => void): () => void {
  returnToTop = reset;
  return () => {
    if (returnToTop === reset) returnToTop = null;
  };
}

/** Scrolls Home to the top and resolves once the move has been laid out. */
export function resetTourScroll(): Promise<void> {
  returnToTop?.();
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );
}
