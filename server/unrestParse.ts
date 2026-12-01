// Unrest and coups: the readers and rules, as pure functions (no network, no database, no clock of
// their own), so the checks can run them on saved answers.
//
//   • The IMF's Reported Social Unrest Index (dataflow IMF.WHD:RSUI, SDMX 2.1 structure-specific
//     XML): two monthly series per country, HEADLINE (the index) and EVENT (months the IMF codes as
//     major unrest). The index is the "A" index of Barrett et al. (2022): the month's articles in
//     major English-language newspapers and broadcasters about unrest in the country, divided by
//     the outlets' average monthly output over the 12 months before, scaled so that the country's
//     own long-run average is 100 (the series starts in 1986, 1990 for a few countries). The IMF
//     codes an event month when three things hold (section 3.3 of the paper): the index is a local
//     peak (above the month before and the month after); it is in the country's top 2 % of months,
//     or at least four standard deviations above its mean (over all months or a rolling 20 years);
//     and the "B" index (unrest articles over the country's average monthly coverage in the year
//     before) exceeds 0.1. The newest month has no month after it yet, so its flag can change.
//   • The Powell & Thyne list of coups (CSV): one row per attempt since 1950, with the day and the
//     outcome (2 = successful, 1 = failed). Countries are Correlates of War codes.
//   • The dataset page: the CSV's name changes with each version, so the newest link is read there,
//     with the authors' dated note about the latest update.
//   • What is built from them: a country's months, the flagged months, the two map layers and the
//     changes announced when an attempt is added.
import { cowAt } from './data/cowCodes.js';
import type { Change } from './changes.js';

// ───────────────────────── Months and dates ─────────────────────────
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-M08' (SDMX), '2026M08' or '2026-08' → '2026-08'; anything else → undefined. */
export function monthOf(p: string | undefined): string | undefined {
  const m = /^\s*(\d{4})-?M?(\d{2})\s*$/.exec(p || '');
  if (!m) return undefined;
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12 ? `${m[1]}-${m[2]}` : undefined;
}
const idx = (month: string) => { const [y, m] = month.split('-').map(Number); return y * 12 + m - 1; };
export const addMonths = (month: string, n: number) => { const t = idx(month) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
/** Months from a to b (b later: positive). */
export const monthsBetween = (a: string, b: string) => idx(b) - idx(a);
/** The n months ending with `last`, oldest first. */
export const monthsEnding = (last: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(last, i - n + 1));
export const monthLabel = (month: string) => { const [y, m] = month.split('-'); return `${MON[Number(m) - 1]} ${y}`; };
/** '2026-08-29' → '29 Aug 2026'; '2026-08' → 'Aug 2026'. */
export const dateLabel = (d: string) => { const [y, m, day] = d.split('-'); return day ? `${Number(day)} ${MON[Number(m) - 1]} ${y}` : `${MON[Number(m) - 1]} ${y}`; };
/** The month a timestamp falls in ('2026-11'). */
export const monthAt = (ms: number) => new Date(ms).toISOString().slice(0, 7);

// ───────────────────────── The IMF index (SDMX XML) ─────────────────────────
/** The IMF's codes that are not the terminal's: Kosovo and West Bank and Gaza. */
const IMF_TO_ISO3: Record<string, string> = { KOS: 'UNK', UVK: 'UNK', XKX: 'UNK', WBG: 'PSE' };
export const rsuiIso3 = (code: string) => IMF_TO_ISO3[code] || code;

export interface RsuiCountry {
  /** The IMF's own code (KOS, WBG…); the key in `countries` is the terminal's code. */
  code: string;
  /** Index by month ('2026-08'). 100 = the country's own long-run average (since 1986 for most). */
  index: Record<string, number>;
  /** Major unrest events the IMF codes in that month (0 = none). */
  events: Record<string, number>;
}
export interface RsuiData {
  countries: Record<string, RsuiCountry>;
  /** The newest month any country has. */
  latest?: string;
  /** Series that were not usable (unknown indicator, other frequency, bad code) and observations that could not be read. */
  skipped: { series: string[]; obs: number };
  /** What the IMF says about the dataset in the answer itself. */
  meta: { license?: string; citation?: string; description?: string; prepared?: string;
    /** The dataflow version the IMF answered with (the request asks for the latest): "1.0.0". */ version?: string };
}

const decodeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
  const k = e.toLowerCase();
  if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : ''; }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[k];
});
/** Attributes of a tag, without namespace prefixes (ss:dataScope → dataScope). */
function attrsOf(s: string) {
  const o: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) o[m[1].replace(/^.*:/, '')] = decodeXml(m[2]);
  return o;
}

/** Read an SDMX 2.1 structure-specific answer for IMF.WHD:RSUI. A value that is missing, empty, not
 *  a number or negative is left out (missing, never 0). Throws when the answer holds no series. */
export function parseRsuiXml(xml: string): RsuiData {
  const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
  const err = /<(?:\w+:)?ErrorMessage\b[^>]*>([\s\S]*?)<\/(?:\w+:)?ErrorMessage>/.exec(text);
  if (err) throw new Error(`The IMF answered with an error: ${err[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  // Attribute values may hold ">" (legal in XML), so tags are matched quote by quote.
  const ds = /<(?:\w+:)?DataSet\b((?:[^>"]|"[^"]*")*)>/.exec(text);
  const da = ds ? attrsOf(ds[1]) : {};
  const prepared = /<(?:\w+:)?Prepared>\s*([^<]+?)\s*</.exec(text)?.[1];
  const version = /<(?:\w+:)?Ref\b(?=[^>]*\bid="RSUI")[^>]*\bversion="([^"]+)"/.exec(text)?.[1] || /Dataflow=IMF\.WHD:RSUI\(([^)]+)\)/.exec(text)?.[1];
  const out: RsuiData = { countries: {}, skipped: { series: [], obs: 0 },
    meta: { license: da.LICENSE || undefined, citation: da.SUGGESTED_CITATION || undefined, description: da.FULL_DESCRIPTION || undefined, prepared, ...(version ? { version } : {}) } };
  for (const m of text.matchAll(/<(?:\w+:)?Series\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Series>)/g)) {
    const a = attrsOf(m[1]);
    const code = (a.COUNTRY || '').trim().toUpperCase(); const ind = (a.INDICATOR || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code) || (ind !== 'HEADLINE' && ind !== 'EVENT') || (a.FREQ && a.FREQ !== 'M')) { out.skipped.series.push(`${code || '?'}/${ind || '?'}${a.FREQ && a.FREQ !== 'M' ? `/${a.FREQ}` : ''}`); continue; }
    const iso = rsuiIso3(code);
    const c = out.countries[iso] ||= { code, index: {}, events: {} };
    for (const o of (m[2] || '').matchAll(/<(?:\w+:)?Obs\b((?:[^>"]|"[^"]*")*?)\/?>/g)) {
      const oa = attrsOf(o[1]);
      const month = monthOf(oa.TIME_PERIOD); const raw = (oa.OBS_VALUE ?? '').trim();
      const v = raw === '' ? NaN : Number(raw);
      if (!month || !Number.isFinite(v) || v < 0) { out.skipped.obs++; continue; }
      (ind === 'HEADLINE' ? c.index : c.events)[month] = v;
    }
  }
  for (const [iso, c] of Object.entries(out.countries)) if (!Object.keys(c.index).length && !Object.keys(c.events).length) delete out.countries[iso];
  if (!Object.keys(out.countries).length) throw new Error('The IMF answer held no unrest series');
  out.latest = Object.values(out.countries).flatMap((c) => Object.keys(c.index)).sort().at(-1);
  return out;
}

export interface MonthPoint { month: string; /** null: the IMF has not published this month for the country. */ value: number | null; events: number | null; }
export interface CountryUnrest {
  iso3: string; code: string;
  /** The country's own newest month with an index value. */
  latest?: { month: string; value: number; events: number | null };
  /** How many months that is behind the dataset's newest month (0 = up to date). */
  behind: number;
  /** The highest index in the 12 months ending with the dataset's newest month. */
  peak?: { month: string; value: number };
  /** Months in those 12 that the IMF codes as major unrest. `provisional`: the country's own newest
   *  month, whose peak test still lacks the month after it, so the flag can change. */
  flagged: { month: string; value: number | null; events: number; provisional: boolean }[];
  /** The `n` months ending with the dataset's newest month, oldest first. */
  months: MonthPoint[];
  /** Months of the window with no index value. */
  missing: string[];
}

/** One country's figures: its last `n` months (ending with the dataset's newest month, so a country
 *  the IMF has not updated shows its gap), the 12-month peak and the flagged months. */
export function countryUnrest(data: RsuiData, iso3: string, n = 24): CountryUnrest | undefined {
  const c = data.countries[iso3];
  if (!c || !data.latest) return undefined;
  const months = monthsEnding(data.latest, Math.max(12, n)).map((month): MonthPoint => ({ month, value: c.index[month] ?? null, events: c.events[month] ?? null }));
  const ownLast = Object.keys(c.index).sort().at(-1);
  const last12 = months.slice(-12);
  let peak: CountryUnrest['peak'];
  for (const p of last12) if (p.value != null && (!peak || p.value >= peak.value)) peak = { month: p.month, value: p.value };
  return {
    iso3, code: c.code,
    latest: ownLast ? { month: ownLast, value: c.index[ownLast], events: c.events[ownLast] ?? null } : undefined,
    behind: ownLast ? monthsBetween(ownLast, data.latest) : 0,
    peak,
    flagged: last12.filter((p) => (p.events ?? 0) > 0).map((p) => ({ month: p.month, value: p.value, events: p.events!, provisional: p.month === ownLast })),
    months: months.slice(-n),
    missing: months.slice(-n).filter((p) => p.value == null).map((p) => p.month),
  };
}

/** Every country, ranked for the page: up-to-date countries first, then by the latest month's index,
 *  then by the 12-month peak. */
export function rankUnrest(data: RsuiData, n = 24): CountryUnrest[] {
  return Object.keys(data.countries).map((iso) => countryUnrest(data, iso, n)!).filter((c) => c?.latest)
    .sort((a, b) => (a.behind ? 1 : 0) - (b.behind ? 1 : 0) || b.latest!.value - a.latest!.value || (b.peak?.value ?? -1) - (a.peak?.value ?? -1) || a.iso3.localeCompare(b.iso3));
}

/** Months coded as major unrest in the last 12 months, newest first. */
export function flaggedMonths(data: RsuiData) {
  return Object.keys(data.countries).flatMap((iso) => (countryUnrest(data, iso, 12)?.flagged || []).map((f) => ({ iso3: iso, ...f })))
    .sort((a, b) => b.month.localeCompare(a.month) || (b.value ?? -1) - (a.value ?? -1) || a.iso3.localeCompare(b.iso3));
}

/** The index as people read it: whole numbers, one decimal below 10. */
export const fmtIndex = (v: number) => (v >= 10 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10));

// ───────────────────────── The unrest map layer ─────────────────────────
/** Bands are the terminal's, on the IMF's scale (100 = the country's own long-run average). */
export const UNREST_BANDS = [
  { key: 'flagged', label: 'Major unrest flagged by the IMF' },
  { key: 'x4', label: '4 or more times its usual level' },
  { key: 'x2', label: '2 to 4 times its usual level' },
  { key: 'x1', label: '1 to 2 times its usual level' },
  { key: 'low', label: 'Below its usual level, or none reported' },
] as const;
export const unrestBand = (value: number, flagged: boolean) => (flagged ? 'flagged' : value >= 400 ? 'x4' : value >= 200 ? 'x2' : value >= 100 ? 'x1' : 'low');

/** The country layer: the highest month of the last 12 ('peak'), or the latest month ('latest').
 *  In the latest-month view a country the IMF has not updated is left blank, with its own latest
 *  month in the detail. */
export function unrestLayer(data: RsuiData, variant: 'peak' | 'latest') {
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  const last = data.latest!;
  const from = addMonths(last, -11);
  let behind = 0;
  for (const iso of Object.keys(data.countries)) {
    const c = countryUnrest(data, iso, 12); if (!c?.latest) continue;
    const flaggedTxt = c.flagged.length ? ` · major unrest flagged: ${c.flagged.map((f) => `${monthLabel(f.month)}${f.provisional ? ' (provisional)' : ''}`).join(', ')}` : '';
    const gap = c.missing.length ? ` · not published for ${c.missing.length === 1 ? monthLabel(c.missing[0]) : `${monthLabel(c.missing[0])} to ${monthLabel(c.missing.at(-1)!)}`}` : '';
    if (variant === 'latest') {
      if (c.behind) { behind++; detail[iso] = `Latest month published: ${monthLabel(c.latest.month)}, index ${fmtIndex(c.latest.value)}; ${monthLabel(last)} not yet published`; continue; }
      const flagged = (c.latest.events ?? 0) > 0;
      values[iso] = unrestBand(c.latest.value, flagged);
      detail[iso] = `Index ${fmtIndex(c.latest.value)} in ${monthLabel(c.latest.month)}${c.latest.value === 0 ? ' (no unrest reported)' : ''}${flagged ? ' · major unrest flagged that month (provisional until the next month is published)' : ''}`;
    } else {
      if (!c.peak) { detail[iso] = `No figure for the 12 months to ${monthLabel(last)}; latest published: ${monthLabel(c.latest.month)}`; continue; }
      values[iso] = unrestBand(c.peak.value, c.flagged.length > 0);
      detail[iso] = `Highest month: ${monthLabel(c.peak.month)}, index ${fmtIndex(c.peak.value)}${c.peak.value === 0 ? ' (no unrest reported in 12 months)' : ''} · latest ${fmtIndex(c.latest.value)} (${monthLabel(c.latest.month)})${flaggedTxt}${gap}`;
    }
  }
  const label = variant === 'latest' ? `Reported unrest (IMF), ${monthLabel(last)}` : `Reported unrest (IMF), highest month from ${monthLabel(from)} to ${monthLabel(last)}`;
  const note = `${variant === 'latest' ? `The IMF’s index for ${monthLabel(last)}` : `Each country’s highest month of the 12 to ${monthLabel(last)}`}. The index counts articles about protests, riots and unrest in the country in major English-language newspapers and broadcasters, relative to everything they publish; 100 = the country’s own long-run average (since 1986 for most countries). It follows media attention, so compare a country with its own past. The IMF publishes each month about three months later, and the newest month’s flag can change once the next month is in; the bands are the terminal’s.${behind ? ` ${behind} ${behind === 1 ? 'country has' : 'countries have'} no figure yet for ${monthLabel(last)} and ${behind === 1 ? 'is' : 'are'} left blank.` : ''} ${Object.keys(data.countries).length} countries covered.`;
  return { kind: 'ordinal' as const, label, categories: UNREST_BANDS.map((b) => ({ ...b })), values, detail, note };
}

// ───────────────────────── The coup list (CSV) ─────────────────────────
export type CoupOutcome = 'successful' | 'failed';
export interface CoupRow {
  /** The country as the dataset names it ("Republic of Vietnam"). */
  country: string;
  /** Correlates of War code. */
  ccode: number;
  /** The terminal's country code; undefined when the code and the name are unknown. */
  iso3?: string;
  /** The state the attempt was in, when that state no longer exists: the attempt is shown under this
   *  name and counted apart from `iso3`'s own (iso3 is the country the list files it with). */
  was?: string;
  /** The year that former state ended. */
  ended?: number;
  date: string; precision: 'day' | 'month';
  outcome: CoupOutcome;
  /** The dataset version on the row ("V2026.08.29"). */
  version: string;
}
export interface CoupParse { rows: CoupRow[]; skipped: { line: number; reason: string; text: string }[]; version?: string; }

/** CSV records, honouring quotes (a quoted field may hold commas, quotes and line breaks). */
export function csvRecords(text: string): string[][] {
  const out: string[][] = []; let rec: string[] = []; let f = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
    } else if (ch === '"' && f === '') q = true;
    else if (ch === ',') { rec.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; rec.push(f); out.push(rec); rec = []; f = ''; }
    else f += ch;
  }
  if (f !== '' || rec.length) { rec.push(f); out.push(rec); }
  return out;
}

const REQUIRED = ['country', 'ccode', 'year', 'month', 'day', 'coup'] as const;
/** Read the coup list. Rows that cannot be read (bad numbers, impossible dates, an outcome other
 *  than 1 or 2, a repeated row) are skipped and reported, never guessed. Columns are found by name.
 *  `nameToIso3` places a country whose code is not in the Correlates of War table. */
export function parseCoupCsv(text: string, opts: { nameToIso3?: (name: string) => string | undefined; thisYear?: number } = {}): CoupParse {
  const recs = csvRecords(String(text || ''));
  let h = 0; while (h < recs.length && recs[h].every((x) => !x.trim())) h++;
  const head = (recs[h] || []).map((x) => x.trim().toLowerCase());
  const col = Object.fromEntries([...REQUIRED, 'version'].map((k) => [k, head.indexOf(k)])) as Record<string, number>;
  const missing = REQUIRED.filter((k) => col[k] < 0);
  if (missing.length) throw new Error(`The coup list has changed shape: no ${missing.join(', ')} column`);
  const thisYear = opts.thisYear ?? new Date().getUTCFullYear();
  const rows: CoupRow[] = []; const skipped: CoupParse['skipped'] = []; const seen = new Set<string>();
  const int = (v: string | undefined) => (/^\s*\d+\s*$/.test(v || '') ? Number(v) : NaN);
  for (let i = h + 1; i < recs.length; i++) {
    const r = recs[i]; if (r.every((x) => !x.trim())) continue;
    const get = (k: string) => (col[k] >= 0 ? (r[col[k]] ?? '').trim() : '');
    const skip = (reason: string) => skipped.push({ line: i + 1, reason, text: r.join(',').slice(0, 120) });
    const country = get('country'); const ccode = int(get('ccode')); const year = int(get('year')); const month = int(get('month'));
    const dayRaw = get('day'); const day = dayRaw === '' ? 0 : int(dayRaw); const coup = int(get('coup'));
    if (!country) { skip('no country'); continue; }
    if (!Number.isFinite(ccode)) { skip(`country code “${get('ccode')}” is not a number`); continue; }
    if (!Number.isFinite(year) || year < 1945 || year > thisYear + 1) { skip(`year “${get('year')}” is not a year the list covers`); continue; }
    if (!Number.isFinite(month) || month < 1 || month > 12) { skip(`month “${get('month')}” is not 1–12`); continue; }
    if (!Number.isFinite(day) || day < 0 || day > 31) { skip(`day “${dayRaw}” is not a day`); continue; }
    if (day && new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) { skip(`${year}-${month}-${day} is not a date`); continue; }
    if (coup !== 1 && coup !== 2) { skip(`outcome “${get('coup')}” is neither 1 (failed) nor 2 (successful)`); continue; }
    const date = `${year}-${String(month).padStart(2, '0')}${day ? `-${String(day).padStart(2, '0')}` : ''}`;
    const outcome: CoupOutcome = coup === 2 ? 'successful' : 'failed';
    const k = `${ccode}:${date}:${outcome}`;
    if (seen.has(k)) { skip('the same attempt is listed twice'); continue; }
    seen.add(k);
    const cow = cowAt(ccode, date);
    const iso3 = cow?.iso3 || opts.nameToIso3?.(country);
    rows.push({ country, ccode, iso3, ...(cow?.was ? { was: cow.was, ended: cow.ended } : {}), date, precision: day ? 'day' : 'month', outcome, version: get('version') });
  }
  const version = rows.map((r) => r.version).filter(Boolean).sort().at(-1);
  return { rows, skipped, version };
}

/** Newest first; a month-only date sorts before the days of that month. */
export const byDateDesc = (a: CoupRow, b: CoupRow) => (b.date + (b.precision === 'month' ? '-00' : '')).localeCompare(a.date + (a.precision === 'month' ? '-00' : '')) || a.country.localeCompare(b.country);
export const coupCounts = (rows: CoupRow[]) => ({ successful: rows.filter((r) => r.outcome === 'successful').length, failed: rows.filter((r) => r.outcome === 'failed').length });

// ───────────────────────── A spreadsheet version (.xlsx) ─────────────────────────
/** The rows of a workbook's sheet, from its XML parts (xl/sharedStrings.xml and xl/worksheets/sheetN.xml):
 *  text cells through the shared strings, inline strings, numbers as written. Cells are placed by their
 *  column letters, so an empty cell stays empty. */
export function xlsxSheetRows(sharedXml: string, sheetXml: string): string[][] {
  const tText = (x: string) => [...x.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((t) => decodeXml(t[1])).join('');
  const strings = [...String(sharedXml || '').matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => tText(m[1]));
  const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const rows: string[][] = [];
  for (const r of String(sheetXml || '').matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const cells: string[] = [];
    for (const c of r[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = c[1]; const inner = c[2] || '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const t = /\bt="(\w+)"/.exec(attrs)?.[1];
      const v = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
      const val = t === 's' ? strings[Number(v)] ?? '' : t === 'inlineStr' ? tText(inner) : decodeXml(v ?? '');
      cells[ref ? colIndex(ref) : cells.length] = val;
    }
    rows.push(Array.from(cells, (x) => x ?? ''));
  }
  return rows;
}
/** Rows as CSV text (quoted where needed), for the same reader as the CSV versions. */
export const rowsToCsv = (rows: string[][]) => rows.map((r) => r.map((x) => (/[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(',')).join('\n');

// ───────────────────────── The dataset page ─────────────────────────
export interface DataLink { url: string; file: string; ext: 'csv' | 'xlsx' | 'xls'; date?: string; text: string; }
/** The coup list's files linked from the dataset page: the newest CSV, and the newest file of any
 *  kind (a newer version may be offered only as a spreadsheet, which the terminal does not read).
 *  Only links on the page's own site whose file is a Powell–Thyne file ("pt_YYYYMMDD…") or whose
 *  text names coups count; the other datasets on the page (elections, leaders, regimes) do not. */
export function findCoupFiles(html: string, pageUrl: string): { csv?: DataLink; newest?: DataLink; links: DataLink[] } {
  const page = new URL(pageUrl); const host = page.hostname.replace(/^www\./, '');
  const links = new Map<string, DataLink>();
  for (const m of String(html || '').matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    let u: URL; try { u = new URL(decodeXml(m[2]).trim(), page); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname.replace(/^www\./, '') !== host) continue;
    const file = decodeURIComponent(u.pathname.split('/').pop() || '');
    const ext = /\.(csv|xlsx|xls)$/i.exec(file)?.[1].toLowerCase() as DataLink['ext'] | undefined;
    if (!ext) continue;
    const text = decodeXml(m[3].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!/^pt[_-]?\d{8}/i.test(file) && !/\bcoups?\b/i.test(text)) continue;
    const d = /(\d{4})(\d{2})(\d{2})/.exec(file);
    const date = d && new Date(Date.UTC(+d[1], +d[2] - 1, +d[3])).getUTCDate() === +d[3] && +d[2] >= 1 && +d[2] <= 12 ? `${d[1]}-${d[2]}-${d[3]}` : undefined;
    const url = u.href;
    const prev = links.get(url);
    links.set(url, { url, file, ext, date, text: prev && prev.text.length > text.length ? prev.text : text });
  }
  const list = [...links.values()];
  // Newest by the date in the file name; on the same date, the link the page calls "current", then
  // the later upload of the same name (the site adds "-1", "-2"…).
  const current = (l: DataLink) => (/\bcurrent\b/i.test(l.text) ? 1 : 0);
  const upload = (l: DataLink) => Number(/-(\d+)\.\w+$/.exec(l.file)?.[1] || 0);
  const newestOf = (xs: DataLink[]) => [...xs].sort((a, b) => (b.date || '').localeCompare(a.date || '') || current(b) - current(a) || upload(b) - upload(a))[0];
  return { csv: newestOf(list.filter((l) => l.ext === 'csv')), newest: newestOf(list), links: list };
}

export interface PageNote { /** ISO date of the note. */ date: string; /** Its words, cut after the last whole sentence within 400 characters. */ text: string; }
/** The authors' dated note at the top of the dataset page ("Note (8.29.2026): Data have been
 *  tentatively updated…"): what they say about the latest version, shown beside it. The date is
 *  month.day.year, as the page writes it. Undefined when the page has no such note. */
export function findCoupNote(html: string): PageNote | undefined {
  const m = /<p\b[^>]*>\s*(?:<[^>]+>\s*)*Note\s*\(\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})\s*\)\s*:?\s*([\s\S]*?)<\/p>/i.exec(String(html || ''));
  if (!m) return undefined;
  const [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return undefined;
  const words = decodeXml(m[4].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (!words) return undefined;
  let text = words;
  if (text.length > 400) { const cut = text.slice(0, 400); const end = cut.lastIndexOf('. '); text = end > 40 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`; }
  return { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, text };
}

// ───────────────────────── The coup map layer ─────────────────────────
export const COUP_CATEGORIES = [
  { key: 'both', label: 'Successful and failed attempts' },
  { key: 'successful', label: 'Successful coups only' },
  { key: 'failed', label: 'Failed attempts only' },
  { key: 'former', label: 'Only in a former state here' },
  { key: 'none', label: 'No attempt recorded' },
] as const;
/** "4 successful (dates) · 3 failed (dates)": the two outcomes apart, each with its dates. */
function outcomeText(xs: CoupRow[]) {
  const list = (ys: CoupRow[]) => { const d = [...ys].sort(byDateDesc).map((r) => dateLabel(r.date)); return d.length > 4 ? `${d.slice(0, 4).join(', ')} and ${d.length - 4} more` : d.join(', '); };
  const s = xs.filter((r) => r.outcome === 'successful'); const f = xs.filter((r) => r.outcome === 'failed');
  return [s.length ? `${s.length} successful (${list(s)})` : 'no successful coup', f.length ? `${f.length} failed (${list(f)})` : 'no failed attempt'].join(' · ');
}
/** Countries by the outcome of their own attempts since `since` (a year). Successful and failed
 *  attempts are counted apart, and the detail lists both. An attempt in a state that no longer exists
 *  (South Vietnam, the Soviet Union…) is never counted as the present-day country's: a country with
 *  only such attempts is "former", and the detail names the state. `states` are the countries the
 *  list covers: those with no attempt since `since` are "none" (a known zero), not left blank like a
 *  territory. */
export function coupLayer(rows: CoupRow[], since: number, states: Iterable<string> = []) {
  const own = new Map<string, CoupRow[]>(); const former = new Map<string, CoupRow[]>();
  for (const r of rows) if (r.iso3 && Number(r.date.slice(0, 4)) >= since) { const m = r.was ? former : own; (m.get(r.iso3) || m.set(r.iso3, []).get(r.iso3)!).push(r); }
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  for (const iso of new Set([...own.keys(), ...former.keys()])) {
    const xs = own.get(iso) || [];
    const s = xs.some((r) => r.outcome === 'successful'); const f = xs.some((r) => r.outcome === 'failed');
    values[iso] = s && f ? 'both' : s ? 'successful' : f ? 'failed' : 'former';
    const byState = new Map<string, CoupRow[]>();
    for (const r of former.get(iso) || []) (byState.get(r.was!) || byState.set(r.was!, []).get(r.was!)!).push(r);
    detail[iso] = [xs.length ? outcomeText(xs) : `No attempt in today’s state since ${since}`,
      ...[...byState].map(([was, ys]) => `in the former ${was}${ys[0].ended ? `, until ${ys[0].ended}` : ''}: ${outcomeText(ys)}`)].join('; ');
  }
  let none = 0;
  for (const iso of states) if (!values[iso]) { values[iso] = 'none'; detail[iso] = `No coup attempt recorded since ${since}`; none++; }
  const all = rows.filter((r) => Number(r.date.slice(0, 4)) >= since);
  const c = coupCounts(all);
  const gone = [...new Set(all.filter((r) => r.was).map((r) => r.was!))];
  return {
    kind: 'ordinal' as const, label: `Coup attempts since ${since}, by outcome`,
    // The former-state shade is listed only when a country has it (never since 1992).
    categories: COUP_CATEGORIES.filter((x) => x.key !== 'former' || Object.values(values).includes('former')).map((x) => ({ ...x, label: x.key === 'none' ? `No attempt since ${since}` : x.label })), values, detail,
    note: `${c.successful} successful coup${c.successful === 1 ? '' : 's'} and ${c.failed} failed attempt${c.failed === 1 ? '' : 's'} since ${since}, counted apart, in ${own.size} countries${gone.length ? ` and ${gone.length} former state${gone.length === 1 ? '' : 's'} (${gone.map((g) => g.replace(/\s*\(.*\)$/, '')).join(', ')}), never counted as today’s country’s` : ''}. A coup is an “illegal and overt attempt by the military or other elites within the state apparatus to unseat the sitting executive”; it is successful when the plotters hold power for seven days (Powell & Thyne).${none ? ` ${none} independent states had none since ${since};` : ''} territories are not covered.`,
  };
}

// ───────────────────────── Changes: a new attempt in the list ─────────────────────────
/** How far back an attempt may be dated and still be announced when it first appears: a revision
 *  that adds or re-dates old attempts is listed, not announced. */
export const ANNOUNCE_DAYS = 365;
export const attemptKey = (r: Pick<CoupRow, 'ccode' | 'date'>) => `${r.ccode}:${r.date}`;

/** The attempt of the version before that a new row re-dates: same country, gone from this version,
 *  and within a week of it (the same month when either date has no day). */
function redatedFrom(r: CoupRow, previous: Record<string, CoupOutcome> | undefined, current: Set<string>) {
  if (!previous || attemptKey(r) in previous) return undefined;
  const t = (d: string) => Date.parse(d.length === 7 ? `${d}-15` : d);
  for (const k of Object.keys(previous)) {
    const i = k.indexOf(':'); const date = k.slice(i + 1);
    if (Number(k.slice(0, i)) !== r.ccode || current.has(k)) continue;
    const near = date.length === 7 || r.date.length === 7 ? date.slice(0, 7) === r.date.slice(0, 7) : Math.abs(t(date) - t(r.date)) <= 7 * 86400_000;
    if (near) return { date, outcome: previous[k] };
  }
  return undefined;
}

/** One change per attempt dated in the last year: successful coups importance 9, failed attempts 7.
 *  The key carries the outcome, so an attempt recoded from failed to successful (or back) is a change
 *  of its own; `previous` (attempt → outcome in the version before) lets its title say so. A row that
 *  only moves an attempt of the version before by a few days is a correction, not a new attempt: its
 *  title says so and it has importance 3 (unless the outcome changed too). */
export function coupChanges(rows: CoupRow[], o: { now: number; previous?: Record<string, CoupOutcome>; pageUrl: string; sourceId: string; version?: string }): Change[] {
  const from = new Date(o.now - ANNOUNCE_DAYS * 86400_000).toISOString().slice(0, 10);
  const to = new Date(o.now + 2 * 86400_000).toISOString().slice(0, 10);
  const current = new Set(rows.map(attemptKey));
  return rows.filter((r) => r.date >= from.slice(0, r.date.length) && r.date <= to).map((r): Change => {
    const moved = redatedFrom(r, o.previous, current);
    const was = moved?.outcome ?? o.previous?.[attemptKey(r)];
    const recoded = !!was && was !== r.outcome;
    const name = r.was || r.country;
    const when = r.precision === 'day' ? `on ${dateLabel(r.date)}` : `in ${dateLabel(r.date)} (day not recorded)`;
    const title = moved
      ? `${name}: the coup attempt of ${dateLabel(moved.date)} is now dated ${dateLabel(r.date)}${recoded ? ` and coded as ${r.outcome} (it was ${was})` : ''}`
      : recoded
        ? `${name}: the coup attempt of ${dateLabel(r.date)} is now coded as ${r.outcome} (it was ${was})`
        : `${name}: ${r.outcome === 'successful' ? 'successful coup' : 'failed coup attempt'} ${when}`;
    return {
      key: `coup:${r.ccode}:${r.date}:${r.outcome}`, kind: 'coup', entityIds: r.iso3 ? [`country:${r.iso3}`] : [],
      title, detail: `${moved ? 'Re-dated in' : recoded ? 'Recoded in' : 'Added to'} Powell & Thyne’s Global Instances of Coups${r.version || o.version ? `, version ${r.version || o.version}` : ''}. An attempt counts as successful when the plotters hold power for at least seven days; the authors revise their coding.`,
      url: o.pageUrl, sourceId: o.sourceId, quality: 'curated', importance: moved && !recoded ? 3 : r.outcome === 'successful' ? 9 : 7,
      at: r.precision === 'day' ? r.date : `${r.date}-01`, grp: `coup:${r.ccode}:${r.date}`,
    };
  });
}
