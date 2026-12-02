// Shipping figures written the same way on the server (map labels, alert titles) and in the browser
// (the LANE page and the profile's ports card), and the bands of change against a year earlier or
// against the fixed reference period (2022–23).

export type Level = 'down50' | 'down15' | 'flat' | 'up15' | 'nocmp';

/** The fixed reference period: the same calendar days of 2022 and 2023, the last two full years before
 *  the Red Sea attacks (from November 2023) and the closure of the Strait of Hormuz (from March 2026)
 *  cut traffic. A named historical period chosen for that reason, not a date that moves: its counts come
 *  from PortWatch at run time, and are read again whenever PortWatch revises them. Every label is built
 *  from here, so changing the years here changes every word that names them. */
export const REFERENCE = { years: [2022, 2023] as const, why: 'before the Red Sea and Hormuz disruptions' };
/** "2022–23". */
export const REFERENCE_LABEL = `${REFERENCE.years[0]}–${String(REFERENCE.years[REFERENCE.years.length - 1]).slice(2)}`;
/** "2022–23, before the Red Sea and Hormuz disruptions": the period named where a comparison is explained. */
export const REFERENCE_NAME = `${REFERENCE_LABEL}, ${REFERENCE.why}`;

/** The bands of change against `against` ("a year earlier", "2022–23"), most severe first (the map
 *  draws and lists them in this order). */
export const levelsFor = (against: string): { key: Level; label: string }[] => [
  { key: 'down50', label: `Down by half or more on ${against}` },
  { key: 'down15', label: 'Down 15% to 50%' },
  { key: 'flat', label: `Within 15% of ${against}` },
  { key: 'up15', label: 'Up 15% or more' },
  { key: 'nocmp', label: 'No comparison (counts missing)' },
];
/** Change against a year earlier. */
export const LEVELS = levelsFor('a year earlier');
/** Change against the same days of the reference period. */
export const REFERENCE_LEVELS = levelsFor(REFERENCE_LABEL);
/** The level of a change, judged on the change as fmtPct writes it, so the colour always agrees with
 *  the number beside it: −14.8% is written "−15%" and coloured as a fall of 15% or more. */
export function levelFor(pct: number | null | undefined): Level {
  if (pct == null || !Number.isFinite(pct)) return 'nocmp';
  const p = shownPct(pct);
  if (p <= -50) return 'down50';
  if (p <= -15) return 'down15';
  if (p < 15) return 'flat';
  return 'up15';
}

export const DASH = '—';
/** Ships a day: one decimal below ten ("2.7"), whole numbers above ("1,234"). Missing stays missing. */
export const fmtShips = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? DASH : v < 9.95 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US'));
/** The digits of a change: one decimal below 10%, whole numbers from there. */
const pctDigits = (a: number) => (a < 9.95 ? a.toFixed(1) : String(Math.round(a)));
/** A change as the reader sees it, as a number (fmtPct's rounding). */
export const shownPct = (p: number) => Math.sign(p) * Number(pctDigits(Math.abs(p)));
/** "−96%", "+4.2%", "0%": a sign every time, with a real minus sign. */
export function fmtPct(p: number) {
  const s = pctDigits(Math.abs(p));
  if (Number(s) === 0) return '0%';
  return `${p < 0 ? '−' : '+'}${s}%`;
}
/** Tonnes, short: "2.5 million t", "940,000 t". */
export function fmtTonnes(v: number | null | undefined) {
  if (v == null || !Number.isFinite(v)) return DASH;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)} million t`;
  return `${Math.round(v).toLocaleString('en-US')} t`;
}
/** The ports a register event affects, in words, a few at a time: "Alexandria, Damietta and 3 more
 *  ports". Ports the port list does not name are counted; chokepoints are named elsewhere. With a
 *  country (ISO3), its own ports come first. */
export function portsText(e: { affected: string[]; chokepoints: string[]; ports?: { name: string; iso3?: string | null }[] }, max = 4, first?: string) {
  const list = e.ports || [];
  const named = (first ? [...list.filter((p) => p.iso3 === first), ...list.filter((p) => p.iso3 !== first)] : list).map((p) => p.name);
  const others = Math.max(0, e.affected.length - e.chokepoints.length - named.length);
  const shown = named.slice(0, max); const more = named.length - shown.length + others;
  const ports = (n: number) => `${n} port${n === 1 ? '' : 's'}`;
  if (!shown.length) return more ? ports(more) : '';
  return `${shown.join(', ')}${more ? ` and ${more} more port${more === 1 ? '' : 's'}` : ''}`;
}
/** What a shipping change's date is, from its key: the last day of the week a fall was measured in
 *  (`shipping:fall30|fall50|drop30|drop50:<chokepoint>:<week>`), or the day an event of PortWatch's
 *  disruption register began (`shipping:register:<id>:<from>`) or ended (`…:end:<to>`). */
export const alertDateWords = (key: string) => (/^shipping:register:[^:]+:end:/.test(key) ? 'ended' : /^shipping:register:/.test(key) ? 'from' : 'week to');
