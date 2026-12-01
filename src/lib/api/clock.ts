import { ANSWER_WAIT_MS } from "./repeat-safe";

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
 * right or the computer slept: the time is not known until an answer to a
 * request sent since, rather than taken to be wrong by as much. What is
 * known, and every answer still on its way, is given up for good: a computer
 * put back and then asleep by as much would agree again, and be wrong. One
 * that does both between two looks, to within five seconds, is not found.
 *
 * Some computers' steady timer goes on while they sleep, and the two still
 * agree. So an answer longer on its way than a write waits for one, as one
 * held through a sleep is, never says the time, even when nothing else does.
 */
export function apiClock(clock: () => number = () => Date.now(), steady: () => number = () => performance.now()) {
  /** How far this computer's clock is from the API's time, while that is known. */
  let ahead: number | null = null;
  /** Where the two were last seen to agree: the first look, the last answer taken, or the last move found. */
  let mark: Moment | null = null;
  let moves = 0;
  const moment = (): Moment => ({ clock: clock(), steady: steady() });
  const moved = (since: Moment) => Math.abs((clock() - since.clock) - (steady() - since.steady)) > MOVED_MS;
  const look = () => {
    if (mark !== null && moved(mark)) {
      ahead = null;
      mark = moment();
      moves += 1;
    }
    mark ??= moment();
  };
  return {
    /** A request is sent now. */
    sent() {
      look();
      return { ...moment(), moves };
    },
    /** An answer came, with this `Date`, to a request sent at `sent`. */
    answered(date: string | null, sent: Moment & { moves: number }) {
      look();
      const said = date === null ? Number.NaN : Date.parse(date);
      const took = steady() - sent.steady;
      if (Number.isNaN(said) || sent.moves !== moves || took > (ahead === null ? ANSWER_WAIT_MS : SLOW_MS))
        return;
      // The second was cut, so on average the time is half of one later than said.
      ahead = said + 500 - (clock() - took / 2);
      mark = moment();
    },
    /** The API's time, while it is known. */
    now() {
      look();
      return ahead === null ? null : new Date(clock() + ahead);
    },
  };
}

/** The API's time, as the answers to this app say it. */
export const apiTime = apiClock();

/** Now, for what a screen shows: by the API's time, or this computer's clock while that is not known. */
export const apiNow = () => apiTime.now() ?? new Date();
