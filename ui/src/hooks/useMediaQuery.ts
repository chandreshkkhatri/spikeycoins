import { useCallback, useSyncExternalStore } from "react";

/** Tailwind's `md` breakpoint (min-width: 768px). */
export const MD_BREAKPOINT_QUERY = "(min-width: 768px)";

/**
 * Subscribe to a CSS media query.
 *
 * Returns `null` during server rendering and hydration (the viewport is unknown there), then
 * the live match state. Callers that mount expensive trees per layout can use `null` to defer
 * mounting until the layout is known, instead of mounting both and hiding one with CSS.
 */
export function useMediaQuery(query: string): boolean | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query]
  );

  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : true),
    () => null
  );
}
