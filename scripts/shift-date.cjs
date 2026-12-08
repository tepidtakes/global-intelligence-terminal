// Finds offline checks tied to the day they run: moves this process's clock DATE_SHIFT_DAYS days ahead.
// Use: DATE_SHIFT_DAYS=400 NODE_OPTIONS="--require ./scripts/shift-date.cjs" npm run check:<name>
const SHIFT = Number(process.env.DATE_SHIFT_DAYS || 0) * 86400000;
if (SHIFT) {
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + SHIFT); else super(...a); }
    static now() { return RealDate.now() + SHIFT; }
  }
  globalThis.Date = ShiftedDate;
}
