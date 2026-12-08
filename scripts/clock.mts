// The clock of an offline check, pinned to a fixed instant chosen from its fixtures' dates, so the check
// gives the same answer whatever day it runs. Call pinClock before importing any server module. The clock
// keeps running from that instant (timers and measured durations stay real); setClock moves it. A check
// still tied to the day is found by running it with scripts/shift-date.cjs (docs/ADDING_FEATURES.md, "Checks").
export function pinClock(at: string) {
  const RealDate = Date, startedReal = RealDate.now();
  let pinned = RealDate.parse(at);
  if (!Number.isFinite(pinned)) throw new Error(`pinClock: not a date: ${at}`);
  class PinnedDate extends RealDate {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
    static now() { return pinned + (RealDate.now() - startedReal); }
  }
  (globalThis as any).Date = PinnedDate;
  return {
    RealDate,
    /** Move the clock to `t` (an ISO time or milliseconds); it keeps running from there. */
    setClock: (t: string | number) => { pinned = (typeof t === 'number' ? t : RealDate.parse(t)) - (RealDate.now() - startedReal); },
  };
}
