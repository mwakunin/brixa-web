import type { Allergy, Consultation, Diagnosis, Note, Order } from "./consultation";

/**
 * What each write answered, put into the consultation on the screen without
 * another audited read.
 *
 * An answer may be put into a record read before it was written, or after:
 * it may come after none did, or be put into a read it came under
 * (`api/kept-changes.ts`). So each does nothing to a record that has it
 * already, and undoes nothing it can be seen to be older than.
 */

const replaced = <One extends { id: string }>(all: readonly One[], id: string, change: (one: One) => One) => all.map(one => (one.id === id ? change(one) : one));

/** An order placed. One already there came with a read since: it stays as read, and is never shown twice. */
export function withOrder(known: Consultation, placed: Order): Consultation {
  return known.orders.some(order => order.id === placed.id) ? known : { ...known, orders: [...known.orders, placed] };
}

/** An item recorded as done. The answer names the whole order, whose other items may have moved since. */
export function withRecorded(known: Consultation, answered: Order, itemId: string): Consultation {
  const done = answered.items.find(item => item.id === itemId);
  const recorded = (order: Order): Order => ({ ...order, items: replaced(order.items, itemId, item => (item.status === "ordered" && done ? done : item)) });
  return { ...known, orders: replaced(known.orders, answered.id, recorded) };
}

/**
 * A test or a prescription cancelled. The answer names the whole order:
 * what it cancelled is put in, and nothing a newer read has moved on, such
 * as a medicine given meanwhile, is undone.
 */
export function withCancelled(known: Consultation, answered: Order): Consultation {
  const cancelled = (order: Order): Order => ({
    ...order,
    prescription: order.prescription && { ...order.prescription, voided: order.prescription.voided || answered.prescription?.voided === true },
    items: order.items.map((item) => {
      const now = answered.items.find(one => one.id === item.id);
      return item.status === "ordered" && now?.status === "cancelled" ? now : item;
    }),
  });
  return { ...known, orders: replaced(known.orders, answered.id, cancelled) };
}

/** The doctor's draft as saved: the newest words, by the API's time. One signed since stays signed. */
export function withNote(known: Consultation, saved: Note): Consultation {
  if (!known.notes.some(note => note.id === saved.id))
    return { ...known, notes: [...known.notes, saved] };
  return { ...known, notes: replaced(known.notes, saved.id, note => (note.status === "draft" && note.updatedAt <= saved.updatedAt ? saved : note)) };
}

/** The note as signed. What a read has made of it since stays. */
export function withSigned(known: Consultation, signed: Note): Consultation {
  return { ...known, notes: replaced(known.notes, signed.id, note => (note.status === "draft" ? signed : note)) };
}

/** An allergy recorded. A standing "none known" gives way to it, as the API records it; one removed since stays removed. */
export function withAllergy(known: Consultation, allergy: Allergy): Consultation {
  if (known.allergies.some(one => one.id === allergy.id))
    return known;
  return { ...known, allergies: [...known.allergies.filter(one => one.category !== "none_known"), allergy] };
}

/** The diagnoses as shown: those standing first, the main one before the rest. With `main`, no other standing one is the main one. */
function ranked(known: Consultation, current: Diagnosis, main: boolean): Consultation {
  const demote = (one: Diagnosis) => (main && current.endedAt === null && current.rank === "principal" && one.rank === "principal" ? { ...one, rank: "secondary" as const } : one);
  return {
    ...known,
    diagnoses: [...known.diagnoses.filter(one => one.id !== current.id).map(demote), current]
      .sort((a, b) => Number(a.endedAt !== null) - Number(b.endedAt !== null) || Number(a.rank !== "principal") - Number(b.rank !== "principal")),
  };
}

/** A diagnosis added. One already there came with a read since, and stays as read. */
export function withNewDiagnosis(known: Consultation, added: Diagnosis): Consultation {
  return known.diagnoses.some(one => one.id === added.id) ? known : ranked(known, added, true);
}

/**
 * A diagnosis confirmed or ruled out, at the rank shown: the answer has the rank it found, which a main change sent
 * meanwhile may have changed. Neither is ever undone, so an older answer takes back neither.
 */
export function withDiagnosis(known: Consultation, answered: Diagnosis): Consultation {
  const shown = known.diagnoses.find(one => one.id === answered.id);
  if (!shown)
    return ranked(known, answered, false);
  if (shown.endedAt !== null)
    return known;
  return ranked(known, { ...answered, rank: shown.rank, certainty: shown.certainty === "confirmed" ? shown.certainty : answered.certainty }, false);
}

/**
 * A diagnosis made the main one. The answer moves the rank alone: one replayed after no answer predates what the screen
 * shows since, a ruling out included, and one for a diagnosis since ruled out demotes nothing, as the read that showed
 * it ruled out showed the main one too.
 */
export function withMain(known: Consultation, answered: Diagnosis): Consultation {
  const shown = known.diagnoses.find(one => one.id === answered.id);
  return ranked(known, shown ? { ...shown, rank: answered.rank } : answered, true);
}
