/** Past this, an answer says the API's time too roughly to replace one that said it better. */
const SLOW_MS = 5_000;

/** Further apart than this, this computer's clock was put right or it slept: no computer keeping time moves it so far at once. */
const MOVED_MS = 5_000;

/** A moment by this computer's clock, and by its steady timer, which nobody puts right and which may stop while it sleeps. */
interface Moment { clock: number; steady: number }

/**
 * The API's time, for a moment a record keeps: a desk's own clock may be
 * wrong, and a slow one would record a wrong past time with nothing to
 * notice it. Each answer's `Date` (exposed to this app) says it, to the
 * second, about half way between the request and the answer; what is kept
 * is how far this computer's clock is from it.
 *
 * Once the clock and the steady timer no longer agree, the clock was put
 * right or the computer slept: the time is not known until the next answer,
 * rather than taken to be wrong by as much.
 */
export function apiClock(clock: () => number = () => Date.now(), steady: () => number = () => performance.now()) {
  let known: Moment & { ahead: number } | null = null;
  const moment = (): Moment => ({ clock: clock(), steady: steady() });
  const moved = (since: Moment) => Math.abs((clock() - since.clock) - (steady() - since.steady)) > MOVED_MS;
  /** What is known, given up for good once the two no longer agree: a computer put back and then asleep by as much would agree again, and be wrong. */
  const standing = () => {
    if (known !== null && moved(known))
      known = null;
    return known;
  };
  return {
    /** A request is sent now. */
    sent() {
      standing();
      return moment();
    },
    /** An answer came, with this `Date`, to a request sent at `sent`. */
    answered(date: string | null, sent: Moment) {
      const said = date === null ? Number.NaN : Date.parse(date);
      const took = steady() - sent.steady;
      if (Number.isNaN(said) || moved(sent) || (took > SLOW_MS && standing() !== null))
        return;
      // The second was cut, so on average the time is half of one later than said.
      known = { ...moment(), ahead: said + 500 - (clock() - took / 2) };
    },
    /** The API's time, while it is known. */
    now() {
      const { ahead } = standing() ?? {};
      return ahead === undefined ? null : new Date(clock() + ahead);
    },
  };
}

/** The API's time, as the answers to this app say it. */
export const apiTime = apiClock();

/** Now, for what a screen shows: by the API's time, or this computer's clock while that is not known. */
export const apiNow = () => apiTime.now() ?? new Date();
