/**
 * What a desk holds of its work, at the facility the tab worked in when the
 * desk opened (`kept-work.test.ts`): what was typed, pressed, answered and
 * finished there. Kept in memory while another desk is open, so coming back
 * loses nothing, and changed by a press whose answer comes meanwhile. Like
 * everything the API returned, it goes with the page, which signing out loads
 * afresh.
 */
const kept = new Map<string, unknown>();
const watchers = new Map<string, Set<() => void>>();

/** Where a desk's `name` is kept at `facility`. */
export function keptAt(facility: string | null, name: string): string {
  return `${facility ?? ""}/${name}`;
}

/** What is kept at `at`, starting it with `start` when nothing is yet. */
export function keptValue<Value>(at: string, start: () => Value): Value {
  if (!kept.has(at))
    kept.set(at, start());
  return kept.get(at) as Value;
}

/** Changes what is kept at `at`, as React's state is changed, and tells whoever watches it. */
export function keepValue<Value>(at: string, change: Value | ((known: Value) => Value)): void {
  const known = kept.get(at) as Value;
  kept.set(at, typeof change === "function" ? (change as (known: Value) => Value)(known) : change);
  watchers.get(at)?.forEach(changed => changed());
}

/** Watches what is kept at `at`, until the returned function is called. */
export function watchKept(at: string, changed: () => void): () => void {
  const watching = watchers.get(at) ?? new Set();
  watching.add(changed);
  watchers.set(at, watching);
  return () => {
    watching.delete(changed);
    if (watching.size === 0)
      watchers.delete(at);
  };
}
