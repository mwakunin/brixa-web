/**
 * The pieces every page outside the desks is made of: signing in, accepting
 * an invitation, resetting a password. One card, one dark button, one way of
 * saying what went wrong, so the four pages read as one set.
 */

/** The white card a form sits in, or the outcome that replaces it. */
export const formCard = "flex w-full max-w-[420px] flex-col gap-5 rounded-xl border border-border bg-card p-8";

/** The one dark button on the card, as a `<button>` or a `<Link>`. */
export const primaryAction = "flex h-12 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground disabled:bg-primary/80";

/** What went wrong, announced as it appears. */
export function Problem({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="flex flex-col gap-2 rounded-lg border border-problem-border bg-problem p-3 text-problem-foreground">{children}</div>;
}

/**
 * Says what is happening while a request runs ("Sending…"), for a screen
 * reader, which would not otherwise hear the disabled button's new name. The
 * region is always there, so a change is announced; it is empty at rest.
 */
export function PendingStatus({ message }: { message: string | null }) {
  return <p role="status" className="sr-only">{message ?? ""}</p>;
}

/** One function, not one made at each render: React calls a new ref again, which took the cursor out of a field at every key. */
const focusOnAppearing = (heading: HTMLHeadingElement | null) => heading?.focus();

/** The heading of an outcome, focused when it appears so a screen reader reads it rather than nothing. */
export function OutcomeTitle({ children }: { children: React.ReactNode }) {
  return <h1 ref={focusOnAppearing} tabIndex={-1} className="text-title font-semibold">{children}</h1>;
}
