"use client";

import { useCallback, useState } from "react";

import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";

/**
 * A desk's unsent form, kept while another desk is open
 * (`lib/kept-drafts.ts`) and shown as it was left when this one is opened
 * again. Kept only once something in it is changed: until then it starts
 * afresh, with today's date. `clear` drops it, once it is sent or left on
 * purpose, and shows `empty` instead. Both stay the same function between
 * renders, so an effect may depend on them.
 */
export function useKeptDraft<Draft>(name: string, start: () => Draft): { draft: Draft; change: (update: (draft: Draft) => Draft) => void; clear: (empty: Draft) => void } {
  const [draft, setDraft] = useState<Draft>(() => keptDraft<Draft>(name) ?? start());

  const change = useCallback((update: (draft: Draft) => Draft) => {
    setDraft((known) => {
      const next = update(known);
      keepDraft(name, next);
      return next;
    });
  }, [name]);

  const clear = useCallback((empty: Draft) => {
    dropDraft(name);
    setDraft(empty);
  }, [name]);

  return { draft, change, clear };
}
