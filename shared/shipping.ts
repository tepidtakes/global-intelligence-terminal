// Shipping figures written the same way on the server (map labels, alert titles) and in the browser
// (the LANE page and the profile's ports card), and the bands of change against a year earlier.

export type Level = 'down50' | 'down15' | 'flat' | 'up15' | 'nocmp';
/** Change against a year earlier, most severe first (the map draws and lists them in this order). */
export const LEVELS: { key: Level; label: string }[] = [
  { key: 'down50', label: 'Down by half or more on a year earlier' },
  { key: 'down15', label: 'Down 15% to 50%' },
  { key: 'flat', label: 'Within 15% of a year earlier' },
  { key: 'up15', label: 'Up 15% or more' },
  { key: 'nocmp', label: 'No comparison (counts missing)' },
];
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
