/**
 * A reason given in one press, from a list, with words typed only for Other
 * (the Rules board): what the screens send for a rejection, a cancellation,
 * a correction or an opened private record.
 */
export interface ReasonPick<Code extends string> {
  code: Code | null;
  /** What was typed: needed for Other, and kept with any other choice. */
  note: string;
}

export const NO_REASON: ReasonPick<never> = { code: null, note: "" };

/** What stops a reason being sent: none chosen, or Other with nothing typed. */
export type ReasonProblem = "choose" | "say";

export function reasonProblem<Code extends string>(pick: ReasonPick<Code>, other: Code): ReasonProblem | null {
  if (pick.code === null)
    return "choose";
  if (pick.code === other && pick.note.trim() === "")
    return "say";
  return null;
}

/** For an API that keeps a code and a note: the note only when something was typed. */
export function codedReason<Code extends string>(pick: ReasonPick<Code> & { code: Code }): { reason: Code; note?: string } {
  const note = pick.note.trim();
  return note ? { reason: pick.code, note } : { reason: pick.code };
}

/**
 * For an API that keeps the reason as one line of text: the choice in
 * words, then what was typed. Other is what was typed alone, or the word
 * for Other when nothing was: as a record kept without its note says.
 */
export function reasonLine<Code extends string>(pick: ReasonPick<Code> & { code: Code }, other: Code, words: (code: Code) => string): string {
  const note = pick.note.trim().replace(/\s+/g, " ");
  if (pick.code === other)
    return note || words(other);
  return note ? `${words(pick.code)}: ${note}` : words(pick.code);
}
