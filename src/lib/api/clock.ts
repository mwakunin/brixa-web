/** Past this, an answer says the API's time too roughly to replace one that said it better. */
const SLOW_MS = 5_000;

/**
 * The API's time, for a moment a record keeps: a desk's own clock may be
 * wrong, and a slow one would record a wrong past time with nothing to
 * notice it. Each answer's `Date` (exposed to this app) says it, to the
 * second, about half way between the request and the answer; what is kept
 * is how far this computer's clock is from it. Every answer measures it
 * again, so a clock put right while the desk is open is followed.
 */
export function apiClock(clock: () => number = Date.now) {
  let ahead: number | null = null;
  return {
    /** An answer came, with this `Date`, to a request sent at `sentAt` by this computer's clock. */
    answered(date: string | null, sentAt: number) {
      const said = date === null ? Number.NaN : Date.parse(date);
      const took = clock() - sentAt;
      // A clock put back in between measures nothing.
      if (Number.isNaN(said) || took < 0 || (took > SLOW_MS && ahead !== null))
        return;
      // The second was cut, so on average the time is half of one later than said.
      ahead = said + 500 - (sentAt + took / 2);
    },
    /** The API's time, once an answer has said it. */
    now: () => (ahead === null ? null : new Date(clock() + ahead)),
  };
}

/** The API's time, as the answers to this app say it. */
export const apiTime = apiClock();
