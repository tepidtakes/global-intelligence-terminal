// Armed conflicts and national elections, parsed from continuously maintained Wikipedia lists
// (CC BY-SA 4.0): "List of ongoing armed conflicts" (which itself cites ACLED and UCDP for casualty
// figures), "<year> national electoral calendar" and, for a year whose calendar page does not exist
// yet, "List of next general elections". Parsing is defensive: a row we cannot read is skipped,
// never guessed at.
import { cached, fetchJson, requireRows, type CacheOpts } from './cache.js';
import { countryIdByName } from './graph.js';
import { USER_AGENT } from './config.js';

const WP_UA = { 'User-Agent': USER_AGENT };

/** The page does not exist (yet): Wikipedia answers HTTP 200 with error code "missingtitle". Not an
 *  outage: a calendar for a year nobody has written up is "not published yet". */
export class NotPublished extends Error { constructor(public page: string) { super(`Wikipedia has no page “${page}” yet`); } }

export async function wikitext(page: string) {
  const json = await fetchJson(`https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=wikitext|revid&format=json&formatversion=2&redirects=1`, WP_UA, 30000);
  if (json?.error?.code === 'missingtitle') throw new NotPublished(page);
  if (!json?.parse?.wikitext) throw new Error(json?.error?.info || `Wikipedia page "${page}" unavailable`);
  return { text: json.parse.wikitext as string, revid: json.parse.revid as number, title: json.parse.title as string };
}

const fmtInt = (s: string) => { const n = Number(String(s).replace(/[,\s]/g, '')); return Number.isFinite(n) ? n.toLocaleString('en-US') : s; };

/** Wikitext → plain text (links to their labels, templates and refs removed). */
export function plain(s: string) {
  return s
    .replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{nts\|([^}|]+)[^}]*\}\}/gi, (_, n) => fmtInt(n))
    .replace(/\{\{(?:flag|flagcountry|flagu)\|([^}|]+)[^}]*\}\}/gi, '$1')
    .replace(/\{\{(?:nowrap|small)\|([^{}]*)\}\}/gi, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '').replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'''?/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
export const firstLink = (s: string) => /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/.exec(s)?.[1]?.trim();

// ───────────────────────── Conflicts ─────────────────────────
export type Intensity = 'major-war' | 'minor-war' | 'conflict' | 'skirmish';
export const INTENSITY: Record<Intensity, { label: string; table: string; rank: number; deaths: string }> = {
  'major-war': { label: 'Major war', table: 'conflicts10000', rank: 4, deaths: '10,000+ deaths in the current or previous year' },
  'minor-war': { label: 'Minor war', table: 'conflicts1000', rank: 3, deaths: '1,000–9,999 deaths in the current or previous year' },
  'conflict': { label: 'Conflict', table: 'conflicts100', rank: 2, deaths: '100–999 deaths in the current or previous year' },
  'skirmish': { label: 'Skirmishes & clashes', table: 'conflicts1', rank: 1, deaths: 'fewer than 100 deaths in the current and previous year' },
};

export interface ConflictRow {
  slug: string; name: string; article?: string; intensity: Intensity; start?: string; continent?: string;
  locations: { name: string; id?: string; disputed: boolean }[]; subConflicts: string[];
  cumulative?: string; yearly: { year: string; deaths: number }[];
}

function cellsOf(row: string) {
  const cells: string[] = [];
  for (const line of row.split('\n')) {
    if (/^\|[-}+]/.test(line) || line.startsWith('!')) continue;
    if (line.startsWith('|')) for (const part of line.slice(1).split('||')) cells.push(part);
    else if (cells.length) cells[cells.length - 1] += '\n' + line;
  }
  // Drop cell attributes such as `style="text-align:center;" |`.
  return cells.map((c) => c.replace(/^\s*(?:[a-z-]+\s*=\s*(?:"[^"]*"|[^\s|]+)\s*)+\|(?!\|)/i, '').trim());
}

export function parseConflicts(text: string): ConflictRow[] {
  const out: ConflictRow[] = [];
  for (const [intensity, def] of Object.entries(INTENSITY) as [Intensity, typeof INTENSITY[Intensity]][]) {
    const start = text.indexOf(`id="${def.table}"`);
    if (start < 0) continue;
    const end = text.indexOf('\n|}', start);
    const table = text.slice(start, end < 0 ? undefined : end);
    const header = [...table.matchAll(/^!\s*(?:[^|\n]*\|)?\s*([^\n]+)$/gm)].map((m) => plain(m[1]));
    const years = header.map((h) => /(\d{4}) fatalities/i.exec(h)?.[1]).filter(Boolean) as string[];
    for (const row of table.split(/\n\|-[^\n]*/).slice(1)) {
      const cells = cellsOf(row);
      if (cells.length < 4) continue;
      const locIdx = cells.findIndex((c) => /\{\{flag/i.test(c));
      if (locIdx < 1) continue;
      const conflictCell = cells.slice(0, locIdx).find((c) => /\[\[/.test(c) && plain(c).length > 12) || cells[1];
      const startCell = cells.slice(0, locIdx).find((c) => /^\s*\d{4}/.test(plain(c)));
      const continentCell = cells[locIdx - 1] !== conflictCell ? cells[locIdx - 1] : undefined;
      const bullets = conflictCell.split('\n').filter((l) => /^\*/.test(l.trim()));
      const top = bullets[0] ?? conflictCell;
      const name = plain(top.replace(/^\*+/, ''));
      if (!name) continue;
      const locations = [...cells[locIdx].matchAll(/(''\s*)?\{\{flag[a-z]*\|([^}|]+)[^}]*\}\}/gi)].map((m) => {
        const n = m[2].trim(); const id = countryIdByName(n);
        return { name: n, id, disputed: !!m[1] };
      });
      const after = cells.slice(locIdx + 1);
      const num = (c?: string) => { if (!c) return undefined; const m = /\{\{nts\|([\d,]+)/.exec(c) || /^\s*([\d,]{1,9})/.exec(plain(c)); const n = m ? Number(m[1].replace(/,/g, '')) : NaN; return Number.isFinite(n) ? n : undefined; };
      const yearly = years.map((y, i) => ({ year: y, deaths: num(after[1 + i]) })).filter((x) => x.deaths != null) as { year: string; deaths: number }[];
      const article = firstLink(top);
      out.push({
        slug: (article || name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80),
        name: name.replace(/\s*\(\s*\)\s*$/, ''), article, intensity, start: startCell ? plain(startCell).slice(0, 4) : undefined,
        continent: continentCell ? plain(continentCell) : undefined, locations,
        subConflicts: bullets.filter((b) => /^\*\*[^*]/.test(b.trim()) || /^\*\*\*[^*]/.test(b.trim())).map((b) => plain(b.replace(/^\*+/, ''))).filter(Boolean).slice(0, 12),
        cumulative: after[0] ? plain(after[0]) || undefined : undefined, yearly,
      });
    }
  }
  return out;
}

/** `opts`: the live-data job's age limit and no grace, so each 12-hour run reads the list afresh. */
export async function conflicts(opts: CacheOpts = {}) {
  return cached('wp:conflicts', 12 * 3600, async () => {
    const page = await wikitext('List of ongoing armed conflicts');
    const rows = requireRows(parseConflicts(page.text), 10, 'List of ongoing armed conflicts');
    return { rows, revid: page.revid, url: 'https://en.wikipedia.org/wiki/List_of_ongoing_armed_conflicts', sourceId: 'wikipedia-conflicts' };
  }, opts);
}

// ───────────────────────── National elections ─────────────────────────
export interface ElectionRow { date: string; endDate?: string; country: string; countryId?: string; office: string; article?: string; nonSovereign: boolean; year: string; }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function parseElectionCalendar(text: string, year: string): ElectionRow[] {
  const out: ElectionRow[] = [];
  let month = -1; let pendingDate: { d1: string; d2?: string; m: number } | null = null;
  const parseEntry = (body: string, d: { d1: string; d2?: string; m: number }) => {
    const nonSovereign = /^\s*''/.test(body);
    const links = [...body.matchAll(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g)].map((m) => ({ target: m[1].trim(), label: (m[2] ?? m[1]).trim() }));
    if (!links.length) return;
    const countryLink = links[0];
    const countryName = countryLink.label.replace(/[,;:]+$/, '').trim() || countryLink.target.replace(/^(Elections|Politics) (in|of) (the )?/i, '');
    const officeLink = links[1];
    const office = plain(body.slice(body.indexOf(']]') + 2)).replace(/^[,\s]+/, '').replace(/[''\s]+$/, '');
    const mm = String(d.m + 1).padStart(2, '0');
    out.push({
      date: `${year}-${mm}-${d.d1.padStart(2, '0')}`, endDate: d.d2 ? `${year}-${mm}-${d.d2.padStart(2, '0')}` : undefined,
      country: countryName, countryId: countryIdByName(countryName) || countryIdByName(countryLink.target.replace(/^(Elections|Politics) (in|of) /i, '')),
      office: office || 'Election', article: officeLink?.target, nonSovereign, year,
    });
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const h = /^==\s*([A-Za-z]+)\s*==$/.exec(line);
    if (h) { month = MONTHS.indexOf(h[1]); pendingDate = null; continue; }
    if (/^==/.test(line)) { month = -1; continue; }
    if (month < 0) continue;
    const top = /^\*(?!\*)\s*(\d{1,2})(?:\s*[–-]\s*(\d{1,2}))?\s+([A-Z][a-z]+)\s*:?\s*(.*)$/.exec(line);
    if (top) {
      const m = MONTHS.indexOf(top[3]); if (m < 0) continue;
      const d = { d1: top[1], d2: top[2], m };
      if (top[4] && /\[\[/.test(top[4])) { parseEntry(top[4], d); pendingDate = d; } else pendingDate = d;
      continue;
    }
    const sub = /^\*\*(?!\*)\s*(.*)$/.exec(line);
    if (sub && pendingDate) parseEntry(sub[1], pendingDate);
  }
  return out;
}

export const calendarUrl = (year: number | string) => `https://en.wikipedia.org/wiki/${year}_national_electoral_calendar`;
/** One year's national electoral calendar. A year whose page does not exist yet answers with no rows
 *  and `missing: true` (kept like any answer, so it is asked again at the next due run, not retried as
 *  an outage); a page that exists but yields no row is a failure (the last good copy stays in use). */
export async function electionCalendar(year: number, opts: CacheOpts = {}) {
  return cached(`wp:elections:${year}`, 12 * 3600, async () => {
    try {
      const page = await wikitext(`${year} national electoral calendar`);
      return { rows: requireRows(parseElectionCalendar(page.text, String(year)), 1, `${year} national electoral calendar`), revid: page.revid, url: calendarUrl(year), sourceId: 'wikipedia-elections', missing: false };
    } catch (e) {
      if (e instanceof NotPublished) return { rows: [] as ElectionRow[], revid: 0, url: calendarUrl(year), sourceId: 'wikipedia-elections', missing: true };
      throw e;
    }
  }, opts);
}

// ───────────────────────── Next general elections (fallback for a year without a calendar) ─────────────────────────
const NEXT_PAGE = 'List of next general elections';
export const NEXT_URL = 'https://en.wikipedia.org/wiki/List_of_next_general_elections';
const MON3 = MONTHS.map((m) => m.slice(0, 3));
/** A full date from a {{dts}} template or a plain "2 July 2026" / "July 2, 2026", else nothing: an
 *  election known only to the month or year ({{dts|Jul 2031}}) has no day to list, and none is made up. */
export function fullDate(cell: string): string | undefined {
  const dts = /\{\{dts\|([^}]*)\}\}/i.exec(cell);
  if (dts) {
    const parts = dts[1].split('|').map((x) => x.trim()).filter((x) => !/=/.test(x));
    if (parts.length >= 3 && parts.every((x) => /^\d+$/.test(x))) return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    return dayMonthYear(parts.join(' '));
  }
  return dayMonthYear(plain(cell));
}
function dayMonthYear(t: string) {
  const m = /\b(\d{1,2})\s+([A-Z][a-z]{2,8})\.?\s+(\d{4})\b/.exec(t) || /\b([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(t);
  if (!m) return undefined;
  const [d, mon, y] = /^\d/.test(m[1]) ? [m[1], m[2], m[3]] : [m[2], m[1], m[3]];
  const i = MON3.indexOf(mon.slice(0, 3)); if (i < 0) return undefined;
  return `${y}-${String(i + 1).padStart(2, '0')}-${d.padStart(2, '0')}`;
}
/** The cells of one table row, a cell spanning several columns repeated ("colspan=3 {{n/a}}"). */
function rowCells(row: string) {
  const out: string[] = [];
  for (const line of row.split('\n')) {
    if (/^\|[-}+]/.test(line) || line.startsWith('!')) continue;
    if (line.startsWith('|')) for (const part of line.slice(1).split('||')) {
      const span = /^\s*colspan\s*=\s*"?(\d+)"?\s*/i.exec(part);
      const text = part.replace(/^\s*(?:[a-z-]+\s*=\s*(?:"[^"]*"|[^\s|{]+)\s*)+\|(?!\|)/i, '').trim();
      for (let i = 0; i < (span ? Number(span[1]) : 1); i++) out.push(text);
    }
    else if (out.length) out[out.length - 1] += `\n${line}`;
  }
  return out;
}
/** Rows of the "List of next general elections" tables (country, legislative term / last / next,
 *  presidential term / last / next, …): each next legislative or presidential election with a full
 *  date becomes a row, one row when both fall on the same day. Only rows of `year` (or every year when
 *  absent) are returned. */
export function parseNextElections(text: string, year?: number): ElectionRow[] {
  const out: ElectionRow[] = [];
  const tables = text.split(/\n\{\|/).slice(1).map((t) => t.split(/\n\|\}/)[0]).filter((t) => /Legislative election/i.test(t) && /Presidential election/i.test(t));
  for (const table of tables) {
    for (const row of table.split(/\n\|-[^\n]*/).slice(1)) {
      const cells = rowCells(row);
      if (cells.length < 7) continue;
      const flag = /\{\{flag(?:country|u)?\|([^}|]+)/i.exec(cells[0]); const link = firstLink(cells[0]);
      const country = plain(flag?.[1] || link || '').replace(/^'+|'+$/g, '').trim();
      const countryId = country ? countryIdByName(country) : undefined;
      if (!countryId) continue;
      const leg = { date: fullDate(cells[3]), article: firstLink(cells[3]) }, pres = { date: fullDate(cells[6]), article: firstLink(cells[6]) };
      const art = (a?: string) => (a && /\b\d{4}\b.*\belection\b/i.test(a) ? a : undefined);
      const push = (date: string, office: string, article?: string) => { if (!year || date.startsWith(String(year))) out.push({ date, country, countryId, office, article: art(article), nonSovereign: /^\s*''/.test(cells[0]), year: date.slice(0, 4) }); };
      if (leg.date && pres.date && leg.date === pres.date) push(leg.date, 'President and parliament', leg.article || pres.article);
      else { if (leg.date) push(leg.date, 'Parliament', leg.article); if (pres.date) push(pres.date, 'President', pres.article); }
    }
  }
  return out;
}
export async function nextElections(opts: CacheOpts = {}) {
  return cached('wp:next-elections', 12 * 3600, async () => {
    const page = await wikitext(NEXT_PAGE);
    return { rows: requireRows(parseNextElections(page.text), 5, NEXT_PAGE), revid: page.revid, url: NEXT_URL, sourceId: 'wikipedia-next-elections' };
  }, opts);
}
