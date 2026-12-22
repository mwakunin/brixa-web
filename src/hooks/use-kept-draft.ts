"use client";

import { useState } from "react";

import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";

/**
 * A desk's unsent form, kept while another desk is open
 * (`lib/kept-drafts.ts`) and shown as it was left when this one is opened
 * again. Kept only once something in it is changed: until then it starts
 * afresh, with today's date. `clear` drops it once it is sent.
 */
export function useKeptDraft<Draft>(name: string, start: () => Draft): { draft: Draft; change: (update: (draft: Draft) => Draft) => void; clear: (empty: Draft) => void } {
  const [draft, setDraft] = useState<Draft>(() => keptDraft<Draft>(name) ?? start());

  function change(update: (draft: Draft) => Draft) {
    setDraft((known) => {
      const next = update(known);
      keepDraft(name, next);
      return next;
    });
  }

  function clear(empty: Draft) {
    dropDraft(name);
    setDraft(empty);
  }

  return { draft, change, clear };
}
