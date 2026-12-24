"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

import { chosenFacilityId } from "@/lib/facility";
import { keepValue, keptAt, keptValue, watchKept } from "@/lib/kept-work";

/**
 * A desk's state, kept while another desk is open (`lib/kept-work.ts`), at
 * the facility the tab worked in as the desk opened: as `useState`, but
 * what it holds is there again when the desk is opened again, and a press
 * answered meanwhile changes it.
 */
export function useKept<Value>(name: string, start: () => Value): [Value, (change: Value | ((known: Value) => Value)) => void] {
  const [at] = useState(() => keptAt(chosenFacilityId(), name));
  // Rendered on the server, nothing is kept: the same start each time it is asked.
  const [started] = useState(start);
  const value = useSyncExternalStore(
    useCallback(changed => watchKept(at, changed), [at]),
    () => keptValue(at, () => started),
    () => started,
  );
  const set = useCallback((change: Value | ((known: Value) => Value)) => keepValue(at, change), [at]);
  return [value, set];
}
