/**
 * What a desk keeps of the work pressed at it, apart from what shows it
 * (`pressed-work.test.ts`): the pharmacy's and the lab's.
 */

/**
 * The work pressed here, by key, kept within reach until what came of it was
 * seen: while its answer is missing, though the list may no longer have it;
 * and once refused with nobody looking, until it is looked at. Watched
 * meanwhile, as the action store forgets an ended action nothing watches.
 */
export type PressedWork<Work> = Record<string, { work: Work; refused: boolean }>;

/** A press begins on the work at this key. */
export function pressing<Work>(known: PressedWork<Work>, at: string, work: Work): PressedWork<Work> {
  return { ...known, [at]: { work, refused: false } };
}

const without = <Work>(known: PressedWork<Work>, at: string): PressedWork<Work> => Object.fromEntries(Object.entries(known).filter(([key]) => key !== at));

/** A press ended. `looking`: whether the work is what the desk shows, so what came of it is seen. */
export function pressEnded<Work>(known: PressedWork<Work>, at: string, outcome: "done" | "refused" | "no_answer", looking: boolean): PressedWork<Work> {
  const pressed = known[at];
  if (!pressed || outcome === "no_answer")
    return known;
  return outcome === "refused" && !looking ? { ...known, [at]: { ...pressed, refused: true } } : without(known, at);
}

/** The work is looked at: a refusal on it is seen. */
export function pressSeen<Work>(known: PressedWork<Work>, at: string): PressedWork<Work> {
  return known[at]?.refused ? without(known, at) : known;
}
