// Leaders and tenure: small pure helpers shared by the server (server/leaders.ts) and the pages
// (src/pages/LeadersPage.tsx, the government section's previous holders). Dates are ISO days
// (YYYY-MM-DD) with the precision the source gives them: a year-only date is never shown as 1 January.

export type DatePrecision = 'day' | 'month' | 'year';
export type Office = 'hos' | 'hog';
export const OFFICE_LABEL: Record<Office, string> = { hos: 'Head of state', hog: 'Head of government' };
export const OFFICE_REL: Record<Office, 'head_of_state' | 'head_of_government'> = { hos: 'head_of_state', hog: 'head_of_government' };

const DAY = 86400_000;
const isDay = (s?: string): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10)) && !Number.isNaN(Date.parse(`${s.slice(0, 10)}T00:00:00Z`));
export const todayIso = () => new Date().toISOString().slice(0, 10);

/** Whole days from one ISO date to another; null when either is missing or not a date. */
export function daysBetween(from?: string, to?: string): number | null {
  if (!isDay(from) || !isDay(to)) return null;
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / DAY);
}

/** Shift an ISO date by a number of days. */
export function addDays(d: string, n: number) { return new Date(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10); }

/** Length of a term in plain words: "8 years 6 months", "4 months", "12 days". `approx` (a date known
 *  only to the month or year) adds "about". Missing or reversed dates give "" (the caller says why). */
export function tenureText(days: number | null | undefined, approx = false) {
  if (days == null || !Number.isFinite(days) || days < 0) return '';
  const y = Math.floor(days / 365.25); const m = Math.floor((days - y * 365.25) / 30.44);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const text = y >= 1 ? (m && y < 30 ? `${plural(y, 'year')} ${plural(m, 'month')}` : plural(y, 'year')) : m >= 1 ? plural(m, 'month') : plural(days, 'day');
  return approx ? `about ${text}` : text;
}

/** Time in office in years, for sorting and charts (one decimal). */
export const tenureYears = (days: number | null | undefined) => (days == null ? null : Math.round((days / 365.25) * 10) / 10);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A date as precise as its source: "14 May 2017", "May 2017" or "2017". */
export function preciseDate(d?: string, p: DatePrecision = 'day') {
  if (!isDay(d)) return '';
  const [y, mo, da] = d.slice(0, 10).split('-').map(Number);
  if (p === 'year') return String(y);
  if (p === 'month') return `${MONTHS[mo - 1]} ${y}`;
  return `${da} ${MONTHS[mo - 1]} ${y}`;
}

/** An office title that is a president's (elected, directly or by a parliament). */
export const isPresidentRole = (role?: string) => /\bpresident\b/i.test(role || '') && !/\bvice[- ]president\b/i.test(role || '');
/** A head-of-government title answerable to a parliament (prime minister, chancellor, premier…). */
export const isParliamentaryRole = (role?: string) => /\b(prime minister|premier|chancellor|taoiseach|chief minister|minister of state|first minister|head of government|chief executive|president of the government|president of the council of ministers)\b/i.test(role || '');

/** Which national offices an election decides, from its calendar office text and its name. Local,
 *  regional and upper-house-only votes, referendums and primaries decide neither. */
export function electionDecides(office = '', name = ''): { presidential: boolean; legislative: boolean } {
  const s = `${office} ${name}`.toLowerCase();
  const none = { presidential: false, legislative: false };
  if (/referend|plebiscite|\blocal\b|municipal|regional|provincial|gubernatorial|mayor|primar(y|ies)|by-?election|recall|cantonal|county|state (election|legislat|assembl)|european parliament|constituent/.test(s)) return none;
  // "General election" means the parliament's vote in a parliamentary system: it decides a president
  // only where the calendar's office text names no legislature (a president chosen separately, by
  // the parliament or later, is not up for election then).
  const general = /\bgeneral\b/.test(s);
  const namesLegislature = /parliament|legislat|assembly|congress|chamber|house|diet|duma|majlis|national council|senate/.test(office.toLowerCase());
  const presidential = /presiden/.test(s) || (general && !namesLegislature);
  const lower = /parliament|legislat|general|national assembly|assembly|house of representatives|chamber of deputies|house of commons|congress|diet|duma|majlis|lok sabha|bundestag|sejm|storting|riksdag|folketing|eduskunta|knesset|althing|national council|jatiya|sabor|seimas|saeima|riigikogu|cortes|federal election|house of assembly/.test(s);
  // A vote for an upper house alone (a senate, the House of Councillors) does not decide a government;
  // one that also names a lower house does ("Sejm and Senate", "Senate and Congress of Deputies").
  const upperOnly = /senate|house of councillors|upper house|house of lords|federal council|bundesrat/.test(s) && !lower;
  return { presidential, legislative: lower && !upperOnly };
}

/** What can end a current holder's term: the election the office goes to, if any. A president's
 *  office goes to presidential elections; a prime minister's to the parliament's; a monarch's or a
 *  supreme leader's to none. `sameAsHos`: the head of government is also head of state (a
 *  presidential system). */
export function electionFor(office: Office, role: string | undefined, sameAsHos: boolean): 'presidential' | 'legislative' | null {
  if (office === 'hos') return isPresidentRole(role) ? 'presidential' : null;
  if (sameAsHos || (isPresidentRole(role) && !isParliamentaryRole(role))) return 'presidential';
  return isParliamentaryRole(role) ? 'legislative' : null;
}

/** Words that mark a temporary holder on Wikidata (subject or object "has role" qualifiers). */
export const ACTING = /\b(acting|interim|caretaker|provisional|ad interim)\b/i;

/** A short name for a bar: the family name (first where it comes first: China, Korea, Vietnam,
 *  Cambodia, Taiwan), a regnal name with its number ("Charles III", "Carl XVI Gustaf"), "X bin Y". */
const FAMILY_FIRST = new Set(['CHN', 'TWN', 'KOR', 'PRK', 'VNM', 'KHM']);
export function shortName(name: string, iso3?: string) {
  const n = name.replace(/\s*\(.*\)$/, '').split(',')[0].trim().replace(/\s+of\s+.+$/i, '').replace(/^(King|Queen|Emperor|Empress|Prince|Princess|Sultan|Emir|Sheikh|Pope|Grand Duke)\s+/i, '');
  const w = n.split(/\s+/).filter(Boolean);
  if (w.length > 1 && w.slice(1).some((x) => /^[IVXL]+$/.test(x))) return n;
  const bin = w.findIndex((x) => /^(bin|ibn)$/i.test(x));
  if (bin > 0 && w[bin + 1]) return w.slice(0, bin + 2).join(' ');
  return (iso3 && FAMILY_FIRST.has(iso3) ? w[0] : w.at(-1)) || name;
}
