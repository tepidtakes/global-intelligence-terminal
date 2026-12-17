// Release and meeting dates read from the institutions' own calendars, one background job per
// calendar: the BLS (its iCalendar and its per-release schedule pages), the BEA, the Census Bureau,
// FRED (with a free key), Eurostat, the ONS, the Statistics Bureau of Japan, Statistics Canada,
// China's NBS, the European Parliament's open data and the World Bank's meetings page.
//
// Each job reads its calendar on the source's own rhythm (cached() with the job's maxAgeSec and
// grace 0, a conditional request where the source supports one), turns it into dated items and keeps
// the reading in the key-value store (econ:reader:<id>) with its retrieval time, so the calendar
// build (server/econCalendar.ts) can use it after a restart and label an older copy with its date.
// A reading that changed asks for a rebuild. Each job reports the last date its calendar lists as
// `newest`: a calendar that nobody extended (it ends too soon) shows as "frozen" on the Data page.
// What a reader covers is reported per indicator and month, so the calendar knows which months it
// still has to place by the agency's usual timing, and says why.
import crypto from 'node:crypto';
import { cached, fetchConditional, nameProvider, requireRows, notJsonError, refusedError, NOT_MODIFIED, type Conditional } from './cache.js';
import { netFetch } from './net.js';
import { USER_AGENT } from './config.js';
import { kvGet, kvSet } from './changes.js';
import { registerJob, runJobSoon, maxAgeSecOf, type JobContext, type JobResult } from './schedule.js';
import { pageText } from './bankSchedules.js';
import { registerKey } from './keys.js';

// ───────────────────────── Time zones (no library) ─────────────────────────
function tzOffsetMs(utcMs: number, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) - utcMs;
}
/** Local wall-clock time in a zone → UTC ISO string (handles daylight saving). */
export function zonedToUtc(date: string, time: string, tz: string) {
  const [y, m, d] = date.split('-').map(Number); const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall;
  for (let i = 0; i < 3; i++) guess = wall - tzOffsetMs(guess, tz);
  return new Date(guess).toISOString();
}
/** A UTC instant → the local day and time in a zone ('2026-12-16', '07:00'). */
export function utcToZoned(iso: string, tz: string) {
  const ms = Date.parse(iso); const local = new Date(ms + tzOffsetMs(ms, tz)).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}
const TZ_ALIAS: Record<string, string> = { 'US-Eastern': 'America/New_York', 'US/Eastern': 'America/New_York', 'Eastern Standard Time': 'America/New_York', EST5EDT: 'America/New_York' };

// ───────────────────────── iCalendar ─────────────────────────
export interface IcsEvent { uid?: string; summary: string; start: string; allDay: boolean; description?: string; }
/** Minimal RFC 5545 reader: unfolds lines, reads DTSTART with TZID / VALUE=DATE / UTC forms, and
 *  unescapes text values (`\,` `\;` `\n`). */
export function parseIcs(text: string): IcsEvent[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out: IcsEvent[] = []; let cur: Record<string, { params: string; value: string }> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur?.SUMMARY && cur.DTSTART) {
        const { params, value } = cur.DTSTART;
        const tzid = /TZID=([^;:]+)/.exec(params)?.[1];
        let start: string; let allDay = false;
        const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
        if (!m) { cur = null; continue; }
        const date = `${m[1]}-${m[2]}-${m[3]}`;
        if (!m[4]) { start = date; allDay = true; }
        else if (m[7]) start = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString();
        else start = zonedToUtc(date, `${m[4]}:${m[5]}`, TZ_ALIAS[tzid || ''] || (tzid && tzid.includes('/') ? tzid : 'America/New_York'));
        out.push({ uid: cur.UID?.value, summary: unescapeIcs(cur.SUMMARY.value), start, allDay, description: cur.DESCRIPTION ? unescapeIcs(cur.DESCRIPTION.value) : undefined });
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const head = line.slice(0, i); const value = line.slice(i + 1);
    const [name, ...params] = head.split(';');
    cur[name.toUpperCase()] = { params: params.join(';'), value };
  }
  return out;
}
const unescapeIcs = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

// ───────────────────────── US releases: names and the FRED series their results come from ─────────────────────────
export type Transform = 'yoy' | 'mom' | 'diff' | 'level' | 'qoq';
/** `lag`: how many months back the release's reference period is (1 = last month; trade and JOLTS are 2;
 *  FRED's copy of the Michigan sentiment index is a month behind its release). */
export interface SeriesSpec { fred: string; transform: Transform; unit: string; label: string; quarterly?: boolean; lag?: number; }
export interface ReleaseDef { re: RegExp; indicator: string; title: string; base: number; time: string; series?: SeriesSpec[]; }
/** The US releases the calendar grades, matched by the name the agencies' calendars give them. A
 *  name anchored at its start: "Gross Domestic Product by State" and "GDP by County" are other releases. */
export const US_RELEASES: ReleaseDef[] = [
  { re: /^Consumer Price Index\b/i, indicator: 'us-cpi', title: 'US consumer prices (CPI)', base: 6, time: '08:30', series: [{ fred: 'CPIAUCSL', transform: 'yoy', unit: '% y/y', label: 'CPI' }, { fred: 'CPILFESL', transform: 'yoy', unit: '% y/y', label: 'core CPI' }] },
  { re: /^Employment Situation/i, indicator: 'us-jobs', title: 'US jobs report (payrolls, unemployment)', base: 6, time: '08:30', series: [{ fred: 'PAYEMS', transform: 'diff', unit: 'k jobs', label: 'payrolls' }, { fred: 'UNRATE', transform: 'level', unit: '%', label: 'unemployment' }] },
  { re: /^(Gross Domestic Product|GDP)\b(?!\s+by\b)/i, indicator: 'us-gdp', title: 'US GDP', base: 5, time: '08:30', series: [{ fred: 'A191RL1Q225SBEA', transform: 'level', unit: '% q/q annualised', label: 'real GDP', quarterly: true }] },
  { re: /^Personal Income and Outlays/i, indicator: 'us-pce', title: 'US PCE inflation, income and spending', base: 5, time: '08:30', series: [{ fred: 'PCEPI', transform: 'yoy', unit: '% y/y', label: 'PCE prices' }, { fred: 'PCEPILFE', transform: 'yoy', unit: '% y/y', label: 'core PCE' }] },
  { re: /^(Advance Monthly Sales for Retail|Retail (Trade|Sales)\b)/i, indicator: 'us-retail', title: 'US retail sales', base: 4, time: '08:30', series: [{ fred: 'RSAFS', transform: 'mom', unit: '% m/m', label: 'retail sales' }] },
  { re: /^Producer Price Index/i, indicator: 'us-ppi', title: 'US producer prices (PPI)', base: 3, time: '08:30', series: [{ fred: 'PPIFIS', transform: 'yoy', unit: '% y/y', label: 'PPI final demand' }] },
  { re: /^Job Openings and Labor Turnover/i, indicator: 'us-jolts', title: 'US job openings (JOLTS)', base: 3, time: '10:00', series: [{ fred: 'JTSJOL', transform: 'level', unit: 'k openings', label: 'job openings', lag: 2 }] },
  { re: /^Industrial Production and Capacity Utilization/i, indicator: 'us-ip', title: 'US industrial production', base: 3, time: '09:15', series: [{ fred: 'INDPRO', transform: 'mom', unit: '% m/m', label: 'industrial production' }] },
  { re: /^(U\.S\. )?International Trade in Goods and Services/i, indicator: 'us-trade', title: 'US trade balance', base: 3, time: '08:30', series: [{ fred: 'BOPGSTB', transform: 'level', unit: '$ m', label: 'goods & services balance', lag: 2 }] },
  { re: /^Employment Cost Index/i, indicator: 'us-eci', title: 'US employment cost index', base: 3, time: '08:30', series: [{ fred: 'ECIALLCIV', transform: 'qoq', unit: '% q/q', label: 'ECI', quarterly: true }] },
  { re: /^New Residential Construction/i, indicator: 'us-housing', title: 'US housing starts', base: 2, time: '08:30', series: [{ fred: 'HOUST', transform: 'level', unit: 'k (annual rate)', label: 'housing starts' }] },
  { re: /^(Advance Report on )?Durable Goods|^Manufacturers.? Shipments, Inventories,? and Orders/i, indicator: 'us-durables', title: 'US durable goods orders', base: 2, time: '08:30', series: [{ fred: 'DGORDER', transform: 'mom', unit: '% m/m', label: 'durable goods orders' }] },
  { re: /^(Surveys of Consumers|University of Michigan)/i, indicator: 'us-sentiment', title: 'US consumer sentiment (University of Michigan)', base: 2, time: '10:00', series: [{ fred: 'UMCSENT', transform: 'level', unit: 'index', label: 'sentiment', lag: 1 }] },
  { re: /^Productivity and Costs/i, indicator: 'us-productivity', title: 'US productivity and unit labour costs', base: 2, time: '08:30' },
  { re: /^(U\.S\. )?Import and Export Price/i, indicator: 'us-importprices', title: 'US import and export prices', base: 2, time: '08:30' },
  { re: /^Real Earnings/i, indicator: 'us-earnings', title: 'US real earnings', base: 1, time: '08:30' },
];
export const releaseFor = (name: string) => US_RELEASES.find((r) => r.re.test(name.trim()));

// ───────────────────────── What a reading holds ─────────────────────────
/** One dated item read from a calendar: a release (its calendar indicator, 'us-jobs') or a meeting
 *  ('meeting', with its title, places and a stable key). `date` is the local day in `tz`; `time` the
 *  local time, absent when the source gives none. */
export interface ReadDate {
  indicator: string; date: string; time?: string; tz: string; end?: string;
  /** The source's own words for the item. */ label: string;
  /** The reference period, when the source states it ('2026-12', '2026-Q4'). */ period?: string;
  url?: string;
  /** Meetings: what the calendar shows, where, and an id stem that stays the same between readings. */
  title?: string; placeIds?: string[]; key?: string;
  /** A past date an earlier reading listed and this one no longer does (lists of upcoming releases drop them): when it was read. */
  seen?: string;
}
export interface Reading {
  id: string; label: string; sourceId: string; url: string;
  dates: ReadDate[];
  /** Per indicator, the first and last month (YYYY-MM) the reading covers. */
  coverage: Record<string, { from: string; to: string }>;
  /** Retrieval time of the oldest copy the reading relies on. */ fetchedAt?: string;
  /** True when some part could only be served from an older copy. */ stale: boolean;
  readAt: string; errors: string[];
  /** The last date the calendar lists. */ newest?: string;
}
export const readingKey = (id: string) => `econ:reader:${id}`;
/** The last reading of a calendar, as its job kept it (survives restarts). */
export const reading = (id: string) => kvGet<Reading | null>(readingKey(id), null);

// ───────────────────────── Small text helpers ─────────────────────────
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** 'Jan.', 'Sept', 'September' → 0-11, or -1. */
export const monthIndex = (s: string) => { const k = s.toLowerCase().replace(/\.$/, '').slice(0, 3); return MONTHS.findIndex((m) => m.startsWith(k)); };
const pad = (n: number) => String(n).padStart(2, '0');
/** A real calendar day, or undefined (31 February is not a day). */
export function ymd(y: number, m: number, d: number) {
  const t = new Date(Date.UTC(y, m, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : undefined;
}
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const WEEKDAY_ABBR = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** "08:30 AM", "8:30 a.m.", "10:00" → "08:30". */
export function clock(s: string) {
  const m = /(\d{1,2}):(\d{2})\s*([ap])?\.?\s*m?\.?/i.exec(s); if (!m) return undefined;
  let h = Number(m[1]); const ap = m[3]?.toLowerCase();
  if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0;
  return h < 24 ? `${pad(h)}:${m[2]}` : undefined;
}
const decode = (s: string) => s.replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#39;|&rsquo;|&#8217;/gi, '’').replace(/&quot;/gi, '"').replace(/&ndash;|&#8211;/gi, '–').replace(/&mdash;|&#8212;/gi, '—').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
const cellText = (html: string) => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** The tables of an HTML page, innermost first (a page laid out with tables holds its data tables
 *  inside them): caption (if any), and each row's cell texts. */
export function htmlTables(html: string) {
  const out: { caption: string; rows: string[][]; before: string }[] = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  for (const m of clean.matchAll(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi)) {
    const body = m[1];
    const caption = cellText(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(body)?.[1] || '');
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cellText(c[1])));
    out.push({ caption, rows, before: clean.slice(Math.max(0, m.index! - 600), m.index) });
  }
  return out;
}
/** "Nov. 06, 2026", "January 4, 2027", "Jan 8, 2027" → '2026-11-06'. */
export function dayFrom(s: string) {
  const m = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d\d)/.exec(s); if (!m) return undefined;
  const mi = monthIndex(m[1]); return mi < 0 ? undefined : ymd(Number(m[3]), mi, Number(m[2]));
}
/** "November 2026" → '2026-11'; "Fourth Quarter 2026" → '2026-Q4'. */
export function periodFrom(s: string) {
  const q = /(First|Second|Third|Fourth|1st|2nd|3rd|4th)\s+Quarter\s+(?:and Year\s+)?(20\d\d)/i.exec(s);
  if (q) return `${q[2]}-Q${['first', 'second', 'third', 'fourth', '1st', '2nd', '3rd', '4th'].indexOf(q[1].toLowerCase()) % 4 + 1}`;
  const m = /([A-Za-z]{3,9})\.?\s+(20\d\d)/.exec(s); if (!m) return undefined;
  const mi = monthIndex(m[1]); return mi < 0 ? undefined : `${m[2]}-${pad(mi + 1)}`;
}

// ───────────────────────── Parsers (each exported for the offline checks) ─────────────────────────
/** BLS per-release schedule pages (https://www.bls.gov/schedule/news_release/<id>.htm): a table of
 *  reference period, release date and time, already listing next year while the iCalendar lags. */
export const BLS_PAGES: Record<string, string> = { empsit: 'us-jobs', cpi: 'us-cpi', ppi: 'us-ppi', jolts: 'us-jolts', eci: 'us-eci', prod2: 'us-productivity', ximpim: 'us-importprices', realer: 'us-earnings' };
export function parseBlsSchedule(html: string, page: string): ReadDate[] {
  const indicator = BLS_PAGES[page]; if (!indicator) return [];
  const name = /<title>\s*Schedule of Releases for (?:the )?([^<]+?)\s*<\/title>/i.exec(html)?.[1]?.trim() || page;
  const out: ReadDate[] = [];
  for (const t of htmlTables(html)) {
    const head = t.rows[0]?.map((c) => c.toLowerCase()) || [];
    const ri = head.findIndex((c) => /release date/.test(c)), ti = head.findIndex((c) => /release time/.test(c)), pi = head.findIndex((c) => /reference/.test(c));
    if (ri < 0) continue;
    for (const row of t.rows.slice(1)) {
      const date = dayFrom(row[ri] || ''); if (!date) continue;
      out.push({ indicator, date, time: clock(row[ti] || '') || releaseDefOf(indicator)?.time, tz: 'America/New_York', label: `${name}, ${row[pi] || ''}`.replace(/,\s*$/, ''), period: periodFrom(row[pi] || ''), url: `https://www.bls.gov/schedule/news_release/${page}.htm` });
    }
  }
  return out;
}
const releaseDefOf = (indicator: string) => US_RELEASES.find((r) => r.indicator === indicator);
/** An iCalendar of US releases (BLS, BEA) → the releases the calendar grades. */
export function usIcsDates(events: IcsEvent[], url: string): ReadDate[] {
  const out: ReadDate[] = [];
  for (const e of events) {
    const def = releaseFor(e.summary); if (!def) continue;
    const local = e.allDay ? { date: e.start, time: def.time } : utcToZoned(e.start, 'America/New_York');
    out.push({ indicator: def.indicator, date: local.date, time: local.time, tz: 'America/New_York', label: e.summary, period: periodFrom(e.summary), url });
  }
  return out;
}
/** Census Bureau economic indicator calendar (list view): indicator, release date, time, period. */
const CENSUS_NAMES: [RegExp, string][] = [[/^Advance Monthly Sales for Retail and Food Services/i, 'us-retail'], [/^New Residential Construction/i, 'us-housing'], [/^Advance Report on Durable Goods/i, 'us-durables'], [/^U\.S\. International Trade in Goods and Services/i, 'us-trade']];
export function parseCensus(html: string): ReadDate[] {
  const out: ReadDate[] = [];
  for (const t of htmlTables(html)) for (const row of t.rows) {
    const ind = CENSUS_NAMES.find(([re]) => re.test(row[0] || ''))?.[1]; if (!ind) continue;
    const date = dayFrom(row[1] || ''); if (!date) continue;
    out.push({ indicator: ind, date, time: clock(row[2] || '') || releaseDefOf(ind)?.time, tz: 'America/New_York', label: `${row[0]}, ${row[3] || ''}`.replace(/,\s*$/, ''), period: periodFrom(row[3] || ''), url: 'https://www.census.gov/economic-indicators/calendar-listview.html' });
  }
  return out;
}
/** FRED's release calendar (with a key): release names matched as in the agencies' own calendars. */
export function fredDates(json: any): ReadDate[] {
  const out: ReadDate[] = [];
  for (const r of json?.release_dates || []) {
    const def = releaseFor(String(r.release_name || '')); if (!def || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;
    out.push({ indicator: def.indicator, date: r.date, time: def.time, tz: 'America/New_York', label: `${r.release_name} (FRED release calendar)`, url: 'https://fred.stlouisfed.org/releases/calendar' });
  }
  return out;
}
/** Eurostat's euro-indicator iCalendar: all-day events, released at 11:00 Luxembourg time. */
const EUROSTAT_NAMES: [RegExp, string][] = [[/^Flash estimate inflation euro area$/i, 'ea-hicp-flash'], [/^Preliminary flash estimate GDP\b/i, 'ea-gdp-flash'], [/^Unemployment$/i, 'ea-unemployment']];
export function eurostatDates(events: IcsEvent[]): ReadDate[] {
  const out: ReadDate[] = [];
  for (const e of events) {
    const ind = EUROSTAT_NAMES.find(([re]) => re.test(e.summary))?.[1]; if (!ind) continue;
    const local = e.allDay ? { date: e.start, time: '11:00' } : utcToZoned(e.start, 'Europe/Luxembourg');
    out.push({ indicator: ind, date: local.date, time: local.time, tz: 'Europe/Luxembourg', label: e.summary, url: 'https://ec.europa.eu/eurostat/news/release-calendar' });
  }
  return out;
}
/** ONS release calendar RSS (upcoming releases matching "consumer price inflation"): the bulletin
 *  "Consumer price inflation, UK: <month>" (not its time-series companion), at its pubDate. */
export function parseOnsRss(xml: string): ReadDate[] {
  const out: ReadDate[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const title = decode(/<title>([\s\S]*?)<\/title>/i.exec(m[1])?.[1] || '').trim();
    const t = /^Consumer price inflation, UK:\s*([A-Za-z]+ 20\d\d)$/i.exec(title); if (!t) continue;
    const when = Date.parse(/<pubDate>([\s\S]*?)<\/pubDate>/i.exec(m[1])?.[1] || ''); if (!Number.isFinite(when)) continue;
    const local = utcToZoned(new Date(when).toISOString(), 'Europe/London');
    out.push({ indicator: 'uk-cpi', date: local.date, time: local.time, tz: 'Europe/London', label: title, period: periodFrom(t[1]), url: /<link>([\s\S]*?)<\/link>/i.exec(m[1])?.[1]?.trim() });
  }
  return out;
}
/** Statistics Bureau of Japan, CPI "Schedule of Release": rows of survey month and release date for
 *  Japan (then the Tokyo preliminary). A year is written only where it changes, so it carries over. */
export function parseStatJapan(html: string): ReadDate[] {
  const out: ReadDate[] = [];
  for (const t of htmlTables(html)) {
    let year = 0, lastMonth = -1;
    for (const row of t.rows) {
      const cell = row[1] || ''; const m = /([A-Za-z]+)\.?\s+(\d{1,2})(?:,\s*(20\d\d))?/.exec(cell); if (!m) continue;
      const mi = monthIndex(m[1]); if (mi < 0) continue;
      if (m[3]) year = Number(m[3]); else if (year && mi < lastMonth) year++;
      if (!year) continue;
      lastMonth = mi;
      const date = ymd(year, mi, Number(m[2])); if (!date) continue;
      out.push({ indicator: 'jp-cpi', date, time: '08:30', tz: 'Asia/Tokyo', label: `Consumer Price Index, Japan: ${row[0]}`, url: 'https://www.stat.go.jp/english/data/cpi/1582.html' });
    }
  }
  return out;
}
/** Statistics Canada, "Upcoming releases" (the next two weeks): date headings ("December 15"), the
 *  releases of that day under each; the year comes from the page's span ("November 30 to December 11, 2026",
 *  or "December 7 to 18, 2026" when the two weeks lie in one month: the month is then named once). */
const STATCAN_SPAN = /(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2})(?:, (20\d\d))? to (?:(January|February|March|April|May|June|July|August|September|October|November|December) )?(\d{1,2}), (20\d\d)/;
export function parseStatcanUpcoming(html: string): { dates: ReadDate[]; through?: string } {
  const text = pageText(html);
  const span = STATCAN_SPAN.exec(text);
  if (!span) return { dates: [] };
  const [, startMonth, , startYr, endMonthNamed, endDay, endYr] = span;
  const endMonth = endMonthNamed ?? startMonth;
  const endYear = Number(endYr); const startYear = startYr ? Number(startYr) : monthIndex(startMonth) > monthIndex(endMonth) ? endYear - 1 : endYear;
  const through = ymd(endYear, monthIndex(endMonth), Number(endDay));
  const out: ReadDate[] = []; let day: string | undefined;
  for (const line of text.split('\n')) {
    const h = /^([A-Z][a-z]+) (\d{1,2})$/.exec(line);
    if (h && monthIndex(h[1]) >= 0) { const mi = monthIndex(h[1]); day = ymd(mi >= monthIndex(startMonth) ? startYear : endYear, mi, Number(h[2])); continue; }
    const c = /^Consumer Price Index, ([A-Z][a-z]+ 20\d\d)$/.exec(line);
    if (c && day) out.push({ indicator: 'ca-cpi', date: day, time: '08:30', tz: 'America/Toronto', label: line, period: periodFrom(c[1]), url: 'https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm' });
  }
  return { dates: out, through };
}
/** NBS "Regular Press Release Calendar of NBS in <year>": one row per release, a "day/weekday" cell
 *  per month ("9/Wed", "……" for none), the times in the row below. */
const NBS_ROWS: [RegExp, string, string][] = [[/Consumer Price Index \(CPI\)/i, 'cn-cpi', '09:30'], [/^National Economic Performance$/i, 'cn-activity', '10:00']];
export function parseNbsCalendar(html: string, url: string): ReadDate[] {
  const year = Number(/Regular Press Release Calendar of NBS in (20\d\d)/i.exec(html)?.[1]); if (!year) return [];
  const out: ReadDate[] = [];
  for (const t of htmlTables(html)) for (const row of t.rows) {
    if (row.length < 14) continue;
    const def = NBS_ROWS.find(([re]) => re.test(row[1] || '')); if (!def) continue;
    row.slice(2, 14).forEach((cell, mi) => {
      // A cell can carry a note ("4/WedNote5 31/Tue"): the last day/weekday pair is the date.
      const pairs = [...cell.matchAll(/(\d{1,2})\/(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/g)]; const p = pairs.at(-1); if (!p) return;
      const date = ymd(year, mi, Number(p[1])); if (!date || WEEKDAY_ABBR[weekday(date)] !== p[2].toLowerCase()) return;
      out.push({ indicator: def[1], date, time: def[2], tz: 'Asia/Shanghai', label: `${row[1]} (${MONTHS[mi][0].toUpperCase()}${MONTHS[mi].slice(1)} ${year})`, url });
    });
  }
  return out;
}
/** The newest "Regular Press Release Calendar of NBS in <year>" linked from the NBS calendar index. */
export function nbsCalendarLinks(html: string, base: string) {
  return [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>[^<]*?Regular Press Release Calendar of NBS in (20\d\d)/gi)].map((m) => ({ year: Number(m[2]), url: new URL(m[1], base).href })).sort((a, b) => b.year - a.year);
}
/** European Parliament open data, plenary sittings of a year (JSON-LD `data[]`, one item per sitting
 *  day): consecutive sitting days in one city become one part-session. */
export function epPartSessions(json: any): ReadDate[] {
  const days = (Array.isArray(json?.data) ? json.data : []).filter((d: any) => /PLENARY_SITTING/.test(String(d.had_activity_type || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(d.activity_date || '')))
    .map((d: any) => ({ date: String(d.activity_date), where: /BEL_BRU/.test(String(d.hasLocality || '')) ? 'Brussels' : /FRA_SXB/.test(String(d.hasLocality || '')) ? 'Strasbourg' : '' }))
    .sort((a: any, b: any) => a.date.localeCompare(b.date));
  const out: ReadDate[] = [];
  for (const d of days) {
    const last = out.at(-1);
    const gap = last ? Math.round((Date.parse(`${d.date}T12:00:00Z`) - Date.parse(`${last.end || last.date}T12:00:00Z`)) / 86400_000) : 99;
    if (last && gap <= 3 && last.label.endsWith(d.where || '?')) { last.end = d.date; continue; }
    out.push({ indicator: 'meeting', date: d.date, tz: 'Europe/Brussels', label: `Plenary sitting, ${d.where || '?'}`, title: `European Parliament plenary — ${d.where === 'Brussels' ? 'Brussels mini-session' : d.where || 'session'} (votes)`, placeIds: ['igo:eu'], key: `ep-plenary-${d.date}-${d.where === 'Brussels' ? 'bxl' : 'sxb'}`, url: 'https://www.europarl.europa.eu/plenary/en/home.html' });
  }
  for (const s of out) if (s.end === s.date) delete s.end;
  return out;
}
/** The World Bank's "Future Meeting Dates" (Spring and Annual Meetings of the World Bank Group and the IMF). */
export function parseWbMeetings(html: string): ReadDate[] {
  const text = pageText(html); const at = text.lastIndexOf('Future Meeting Dates'); if (at < 0) return [];
  const out: ReadDate[] = []; let kind: 'spring' | 'annual' | undefined;
  for (const line of text.slice(at).split('\n').slice(1, 40)) {
    if (/^Annual Meetings:?$/i.test(line)) { kind = 'annual'; continue; }
    if (/^Spring Meetings:?$/i.test(line)) { kind = 'spring'; continue; }
    const m = /^([A-Z][a-z]+)\s+(\d{1,2})\s*[–-]\s*(?:([A-Z][a-z]+)\s+)?(\d{1,2}),\s*(20\d\d)\s*(.*)$/.exec(line);
    if (!m || !kind) { if (out.length && !m && !/^(Annual|Spring)/.test(line)) break; continue; }
    const y = Number(m[5]), m1 = monthIndex(m[1]), m2 = m[3] ? monthIndex(m[3]) : m1;
    const start = ymd(y, m1, Number(m[2])), end = ymd(y, m2, Number(m[4])); if (!start || !end) continue;
    const where = m[6].trim().replace(/\s+/g, ' ');
    out.push({ indicator: 'meeting', date: start, end, tz: 'America/New_York', label: `${kind === 'spring' ? 'Spring' : 'Annual'} Meetings, ${line}`, title: `IMF and World Bank ${kind === 'spring' ? 'Spring' : 'Annual'} Meetings${where ? ` — ${where}` : ''}`, placeIds: ['igo:imf', 'igo:world-bank'], key: `imf-wb-${kind}-${y}`, url: 'https://www.worldbank.org/en/meetings/splash/about' });
  }
  return out;
}

// ───────────────────────── The reader jobs ─────────────────────────
interface Part { name: string; fetchedAt?: string; stale?: boolean; error?: string; /** The last date this part lists. */ last?: string; }
interface ReadCtx {
  ctx: JobContext;
  /** One request of the reading, with its own last good copy (cached under cal-<reader>:<name>). */
  page<T>(name: string, url: string, parse: (text: string) => T, o?: { conditional?: boolean; min?: number; headers?: Record<string, string>; timeoutMs?: number }): Promise<T | undefined>;
  json<T>(name: string, url: string, parse: (json: any) => T, o?: { min?: number; method?: 'POST'; body?: string; allow204?: boolean }): Promise<T | undefined>;
}
export interface ReaderDef {
  id: string; label: string; sourceId: string; url: string; everyMs: number; rhythm: string;
  /** How a sentence names it ("the Census Bureau’s calendar"). */ name: string;
  /** Calendar indicators (or 'meeting') it can list. */ indicators: string[];
  /** The last date listed must be at least this many days ahead, else the calendar was not extended ("frozen").
   *  Negative for a calendar published once a year (−40): its last date may pass before the next year's
   *  calendar is out, and it is frozen only when that date passed more than 40 days ago. */ aheadDays: number;
  /** Its parts are consecutive years (one page or answer per year): the reading reaches as far as the
   *  last of them. Otherwise its parts run side by side (one page per release), and it is as current
   *  as the page that ends first. */ yearly?: boolean;
  firstDelayMs?: number;
  /** Bring the next run forward (the season a calendar is usually replaced). */ nextInMs?: (now: number) => number | undefined;
  /** The dates, and (for a rolling list) the last day the list reaches, when that says more than its last date. */
  read: (r: ReadCtx) => Promise<ReadDate[] | { dates: ReadDate[]; through?: string }>;
}
const DAY = 86400_000;
const rowsOf = <T>(min: number, what: string) => (rows: T[]) => requireRows(rows, min, what);
/** In order of precedence: where two calendars list the same release on the same day, the first is cited. */
export const READERS: ReaderDef[] = [
  { id: 'bls-pages', name: 'the BLS release schedules', label: 'BLS schedules of each release (jobs, CPI, PPI, JOLTS, ECI and others)', sourceId: 'bls-schedule', url: 'https://www.bls.gov/schedule/news_release/', everyMs: DAY, rhythm: 'each release’s page lists the year ahead; edited a few times a year',
    indicators: Object.values(BLS_PAGES), aheadDays: 45,
    read: async (r) => {
      const out: ReadDate[] = [];
      // One page at a time: the BLS is quick to refuse clients that ask for many pages at once.
      for (const page of Object.keys(BLS_PAGES)) out.push(...((await r.page(page, `https://www.bls.gov/schedule/news_release/${page}.htm`, (t) => rowsOf<ReadDate>(3, `BLS ${page} schedule`)(parseBlsSchedule(t, page)))) || []));
      return out;
    } },
  { id: 'bls', name: 'the BLS iCalendar', label: 'BLS release calendar (iCalendar)', sourceId: 'bls-schedule', url: 'https://www.bls.gov/schedule/news_release/bls.ics', everyMs: DAY, rhythm: 'updated as needed, at least a week before each release; next year’s dates added late in the year',
    // Next year's dates are added late in the year, sometimes after the last date of this one.
    indicators: US_RELEASES.filter((r) => Object.values(BLS_PAGES).includes(r.indicator)).map((r) => r.indicator), aheadDays: -40,
    read: async (r) => (await r.page('ics', 'https://www.bls.gov/schedule/news_release/bls.ics', (t) => rowsOf<ReadDate>(10, 'BLS iCalendar')(usIcsDates(parseIcs(t), 'https://www.bls.gov/schedule/')), { conditional: true, headers: { Accept: 'text/calendar' } })) || [] },
  { id: 'bea', name: 'the BEA release schedule', label: 'BEA release schedule (GDP, personal income and outlays, trade)', sourceId: 'bea-schedule', url: 'https://www.bea.gov/news/schedule', everyMs: DAY, rhythm: 'the year ahead, edited a few times a year',
    indicators: ['us-gdp', 'us-pce', 'us-trade'], aheadDays: 45,
    read: async (r) => (await r.page('ics', 'https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics', (t) => rowsOf<ReadDate>(10, 'BEA iCalendar')(usIcsDates(parseIcs(t), 'https://www.bea.gov/news/schedule')), { conditional: true })) || [] },
  { id: 'census', name: 'the Census Bureau’s calendar', label: 'Census Bureau economic indicator calendar (retail sales, housing starts, durable goods)', sourceId: 'census-schedule', url: 'https://www.census.gov/economic-indicators/calendar-listview.html', everyMs: DAY, rhythm: 'the calendar year, replaced each autumn by the next',
    indicators: ['us-retail', 'us-housing', 'us-durables', 'us-trade'], aheadDays: 45,
    read: async (r) => (await r.page('list', 'https://www.census.gov/economic-indicators/calendar-listview.html', (t) => rowsOf<ReadDate>(12, 'Census calendar')(parseCensus(t)), { conditional: true })) || [] },
  { id: 'fred', name: 'FRED’s release calendar', label: 'FRED release calendar (needs FRED_API_KEY)', sourceId: 'fred-releases', url: 'https://fred.stlouisfed.org/releases/calendar', everyMs: DAY, rhythm: 'dates of every US release FRED carries, months ahead',
    indicators: US_RELEASES.map((x) => x.indicator), aheadDays: 30,
    read: async (r) => {
      const key = (process.env.FRED_API_KEY || '').trim(); if (!key) return [];
      const from = new Date(r.ctx.now - 14 * DAY).toISOString().slice(0, 10), to = new Date(r.ctx.now + 120 * DAY).toISOString().slice(0, 10);
      const base = `https://api.stlouisfed.org/fred/releases/dates?api_key=${encodeURIComponent(key)}&file_type=json&realtime_start=${from}&realtime_end=${to}&include_release_dates_with_no_data=true&sort_order=asc&limit=1000`;
      // FRED gives at most 1,000 dates an answer and says how many it has (count): read page after page to
      // the end (at most 10), so the later months are FRED's dates, not the usual timing. The list is as
      // current as its last page reaches.
      const out: ReadDate[] = [];
      for (let page = 0; page < 10; page++) {
        // Parts p0, p1…: the copy an earlier version kept under 'dates' (a plain list) is never read as a page.
        const got = await r.json(`p${page}`, `${base}&offset=${page * 1000}`, (j) => ({ count: Number(j?.count) || 0, dates: page ? fredDates(j) : rowsOf<ReadDate>(5, 'FRED release calendar')(fredDates(j)) }));
        if (!got) break; // that page failed: what was read stays in use, and the run is not fresh
        out.push(...got.dates);
        if ((page + 1) * 1000 >= got.count) break;
      }
      return { dates: out, ...(out.length ? { through: out.map((d) => d.end || d.date).sort().at(-1) } : {}) };
    } },
  { id: 'eurostat', name: 'Eurostat’s release calendar', label: 'Eurostat euro-indicator release calendar', sourceId: 'eurostat-calendar', url: 'https://ec.europa.eu/eurostat/news/release-calendar', everyMs: DAY, rhythm: 'a year or more ahead, edited as releases are set',
    indicators: ['ea-hicp-flash', 'ea-gdp-flash', 'ea-unemployment'], aheadDays: 45,
    read: async (r) => (await r.page('ics', 'https://ec.europa.eu/eurostat/o/calendars/eventsIcal?theme=0&category=2', (t) => rowsOf<ReadDate>(10, 'Eurostat iCalendar')(eurostatDates(parseIcs(t))), { timeoutMs: 60_000 })) || [] },
  { id: 'ons', name: 'the ONS release calendar', label: 'ONS release calendar (UK consumer price inflation)', sourceId: 'ons', url: 'https://www.ons.gov.uk/releasecalendar', everyMs: DAY, rhythm: 'release dates announced months ahead',
    indicators: ['uk-cpi'], aheadDays: 45,
    read: async (r) => (await r.page('rss', 'https://www.ons.gov.uk/releasecalendar?rss&keywords=consumer%20price%20inflation&release-type=type-upcoming&limit=50', (t) => rowsOf<ReadDate>(2, 'ONS release calendar')(parseOnsRss(t)), { conditional: true, headers: { Accept: 'application/rss+xml' } })) || [] },
  { id: 'stat-japan', name: 'the Statistics Bureau of Japan’s schedule', label: 'Statistics Bureau of Japan, CPI release schedule', sourceId: 'stat-japan', url: 'https://www.stat.go.jp/english/data/cpi/1582.html', everyMs: DAY, rhythm: 'updated each January, to March of the next year',
    indicators: ['jp-cpi'], aheadDays: 45,
    read: async (r) => (await r.page('cpi', 'https://www.stat.go.jp/english/data/cpi/1582.html', (t) => rowsOf<ReadDate>(6, 'Statistics Japan schedule')(parseStatJapan(t)), { conditional: true })) || [] },
  { id: 'statcan', name: 'Statistics Canada’s list of upcoming releases (two weeks ahead)', label: 'Statistics Canada upcoming releases (CPI)', sourceId: 'statcan', url: 'https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm', everyMs: DAY, rhythm: 'the next two weeks, updated each working day',
    // The list reaches two weeks ahead and names the CPI only when it falls inside them: an empty
    // CPI list is normal, and the usual-timing rule stands in until it appears.
    // Its newest date is the last day the list reaches, so a list that stops moving shows as frozen.
    indicators: ['ca-cpi'], aheadDays: 3,
    read: async (r) => (await r.page('upcoming', 'https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm', (t) => { const p = parseStatcanUpcoming(t); if (!p.through) throw new Error('Statistics Canada answered without its list of upcoming releases'); return p; })) || { dates: [] } },
  { id: 'nbs', name: 'the NBS release calendar', label: 'National Bureau of Statistics of China, release calendar', sourceId: 'nbs-china', url: 'https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/', everyMs: 7 * DAY, rhythm: 'one calendar a year, published in late December: read weekly, daily in December and January',
    nextInMs: (now) => ([11, 0].includes(new Date(now).getUTCMonth()) ? DAY : undefined),
    // Each year's calendar has come out between 25 December and 6 January, after the last date of the old one.
    indicators: ['cn-cpi', 'cn-activity'], aheadDays: -40, yearly: true,
    read: async (r) => {
      const base = 'https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/';
      const links = await r.page('index', base, (t) => requireRows(nbsCalendarLinks(t, base), 1, 'NBS calendar index'));
      const out: ReadDate[] = [];
      // This year's calendar and next year's once it is linked (late December).
      const year = new Date(r.ctx.now).getUTCFullYear();
      for (const l of (links || []).filter((x) => x.year >= year - (new Date(r.ctx.now).getUTCMonth() === 0 ? 1 : 0)).slice(0, 2)) out.push(...((await r.page(`cal-${l.year}`, l.url, (t) => rowsOf<ReadDate>(12, `NBS calendar ${l.year}`)(parseNbsCalendar(t, l.url)))) || []));
      return out;
    } },
  { id: 'ep', name: 'the European Parliament’s open data', label: 'European Parliament open data: plenary sittings', sourceId: 'ep-open-data', url: 'https://data.europarl.europa.eu/en/developer-corner/opendata-api', everyMs: DAY, rhythm: 'this year’s sittings; next year’s once the Parliament loads them',
    // The last sitting of a year is in mid-December; the next year's are loaded around the turn of the year.
    indicators: ['meeting'], aheadDays: -40, yearly: true,
    read: async (r) => {
      const y = new Date(r.ctx.now).getUTCFullYear(); const out: ReadDate[] = [];
      // A year the API has not loaded yet answers 204 (no content): not published, not a failure.
      for (const year of [y, y + 1]) out.push(...((await r.json(`meetings-${year}`, `https://data.europarl.europa.eu/api/v2/meetings?year=${year}&format=application%2Fld%2Bjson`, (j) => epPartSessions(j), { allow204: year > y, min: year > y ? 0 : 5 })) || []));
      return out;
    } },
  { id: 'wb-meetings', name: 'the World Bank’s meetings page', label: 'World Bank Group and IMF Spring and Annual Meetings (future dates)', sourceId: 'wb-meetings', url: 'https://www.worldbank.org/en/meetings/splash/about', everyMs: 30 * DAY, rhythm: 'three years ahead, changed rarely: read monthly',
    indicators: ['meeting'], aheadDays: 45,
    read: async (r) => (await r.page('about', 'https://www.worldbank.org/en/meetings/splash/about', (t) => rowsOf<ReadDate>(2, 'World Bank meeting dates')(parseWbMeetings(t)), { conditional: true })) || [] },
];
export const readerOf = (id: string) => READERS.find((r) => r.id === id);
export const jobIdOf = (readerId: string) => `cal-${readerId}`;
for (const r of READERS) nameProvider(`cal-${r.id}`, r.label, r.sourceId);

/** Per indicator, the first and last month a list of dates covers. */
export function coverageOf(dates: ReadDate[]) {
  const c: Record<string, { from: string; to: string }> = {};
  for (const d of dates) { const m = d.date.slice(0, 7); const x = c[d.indicator]; if (!x) c[d.indicator] = { from: m, to: m }; else { if (m < x.from) x.from = m; if (m > x.to) x.to = m; } }
  return c;
}
const sigOf = (dates: ReadDate[]) => crypto.createHash('sha1').update(JSON.stringify(dates.map((d) => [d.indicator, d.date, d.time, d.end, d.key]).sort())).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();

async function postJson(url: string, body: string, timeoutMs = 30_000) {
  const res = await netFetch(url, { method: 'POST', headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json' }, body, timeoutMs } as any);
  const text = await res.text();
  if (!res.ok) throw refusedError(url, res.status, text, res.headers.get('content-type'));
  try { return JSON.parse(text); } catch (e) { throw notJsonError(url, text, res.headers.get('content-type'), e); }
}
/** A JSON GET that tells "no content" (204) apart from an answer. */
async function getJson(url: string, allow204 = false, timeoutMs = 60_000) {
  const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/ld+json, application/json' }, timeoutMs });
  if (res.status === 204 && allow204) return { __noContent: true };
  const text = await res.text();
  if (!res.ok) throw refusedError(url, res.status, text, res.headers.get('content-type'));
  if (!text.trim() && allow204) return { __noContent: true };
  try { return JSON.parse(text); } catch (e) { throw notJsonError(url, text, res.headers.get('content-type'), e); }
}
export { postJson };

/** One run of a reader: each part read through the cache (its own last good copy), the reading kept,
 *  and the calendar asked to rebuild when the dates changed. A part that could only be served from an
 *  older copy makes the run not fresh (tried again in 5 minutes); one with no copy at all is missing
 *  from the reading, which the calendar then covers by usual timing and says so. */
export async function runReader(def: ReaderDef, ctx: JobContext): Promise<JobResult> {
  const parts: Part[] = [];
  // A run brought forward (nextInMs: the NBS daily in December and January) reads a copy as old as its
  // own interval allows, not the job's: else the daily runs read the weekly copy and never fetch.
  const soon = def.nextInMs?.(ctx.now);
  const opts = { maxAgeSec: soon ? Math.min(ctx.maxAgeSec ?? Infinity, maxAgeSecOf(soon)) : ctx.maxAgeSec, grace: 0 };
  const ttl = Math.round(def.everyMs / 1000);
  const take = async <T>(name: string, load: (v?: Conditional) => Promise<T | typeof NOT_MODIFIED>, conditional = false): Promise<T | undefined> => {
    const p: Part = { name }; parts.push(p);
    try {
      const c = await cached<T>(`cal-${def.id}:${name}`, ttl, load, { ...opts, conditional }); p.fetchedAt = c.fetchedAt; p.stale = c.stale;
      const v: any = c.data; const ds: ReadDate[] | undefined = Array.isArray(v) ? v : Array.isArray(v?.dates) ? v.dates : undefined;
      p.last = (typeof v?.through === 'string' ? v.through : undefined) || ds?.filter((d) => d && typeof d.date === 'string').map((d) => d.end || d.date).sort().at(-1);
      return c.data;
    }
    catch (e: any) { p.error = String(e?.message || e).slice(0, 200); return undefined; }
  };
  const r: ReadCtx = {
    ctx,
    page: (name, url, parse, o = {}) => take(name, async (v) => {
      const text = o.conditional ? await fetchConditional(url, v, o.headers, o.timeoutMs ?? 30_000) : await (async () => { const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT, ...(o.headers || {}) }, timeoutMs: o.timeoutMs ?? 30_000 }); if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`); return res.text(); })();
      return text === NOT_MODIFIED ? NOT_MODIFIED : parse(text);
    }, !!o.conditional),
    json: (name, url, parse, o = {}) => take(name, async () => {
      const j = o.method === 'POST' ? await postJson(url, o.body || '') : await getJson(url, o.allow204);
      if (j?.__noContent) return [] as any;
      const v = parse(j); if (Array.isArray(v) && o.min) requireRows(v, o.min, def.label);
      return v;
    }),
  };
  const got = await def.read(r);
  const dates = (Array.isArray(got) ? got : got.dates).sort((a, b) => a.date.localeCompare(b.date) || a.indicator.localeCompare(b.indicator));
  const through = Array.isArray(got) ? undefined : got.through;
  const failed = parts.filter((p) => p.error), stale = parts.filter((p) => p.stale);
  const before = reading(def.id);
  if (!dates.length && failed.length && parts.every((p) => p.error)) throw new Error(failed.map((p) => `${p.name}: ${p.error}`).join('; '));
  const fetched = parts.map((p) => p.fetchedAt).filter((x): x is string => !!x).sort();
  // A reader of several pages side by side is as current as the page that ends first; it is named. One
  // that reads a year per part (this year's calendar and next year's) reaches as far as the last year.
  const ends = parts.filter((p) => p.last).map((p) => ({ part: p.name, last: p.last! })).sort((a, b) => a.last.localeCompare(b.last));
  const newest = through || (def.yearly ? ends.at(-1)?.last : ends[0]?.last);
  const next: Reading = { id: def.id, label: def.label, sourceId: def.sourceId, url: def.url, dates, coverage: coverageOf(dates), fetchedAt: fetched[0], stale: stale.length > 0 || failed.length > 0, readAt: iso(ctx.now), errors: [...failed.map((p) => `${p.name}: ${p.error}`), ...stale.map((p) => `${p.name}: older copy of ${p.fetchedAt?.slice(0, 10)}`)], newest };
  // A list of upcoming releases drops a release once it is out: the past ones an earlier reading
  // listed are kept for the calendar's look-back (45 days), so the release keeps its official date and
  // its result. A date still ahead that the list no longer has was moved or cancelled: not kept.
  const today = iso(ctx.now).slice(0, 10), lookBack = iso(ctx.now - 45 * DAY).slice(0, 10);
  const kept = (before?.dates || []).filter((d) => (d.end || d.date) < today && d.date >= lookBack && !dates.some((x) => x.indicator === d.indicator && (d.key ? x.key === d.key : x.date.slice(0, 7) === d.date.slice(0, 7))))
    .map((d) => ({ ...d, seen: d.seen || before!.readAt }));
  if (kept.length) { next.dates = [...kept, ...dates].sort((a, b) => a.date.localeCompare(b.date) || a.indicator.localeCompare(b.indicator)); next.coverage = coverageOf(next.dates); }
  const changed = !before || sigOf(before.dates) !== sigOf(next.dates);
  kvSet(readingKey(def.id), next);
  if (changed) runJobSoon('calendar', 30_000); // several readers finishing together make one rebuild
  const ahead = newest ? Math.round((Date.parse(`${newest}T12:00:00Z`) - ctx.now) / DAY) : undefined;
  const indicators = [...new Set(dates.map((d) => d.indicator))];
  const keyless = def.id === 'fred' && !(process.env.FRED_API_KEY || '').trim();
  // The dates' span, one day written once: "1 date, 2026-12-14", "2 dates for 2 releases, both on 2026-12-14".
  const first = dates[0]?.date, last = dates.length ? dates.at(-1)!.end || dates.at(-1)!.date : undefined;
  const span = !dates.length ? '' : first !== last ? `, ${first} to ${last}` : dates.length === 1 ? `, ${first}` : `, ${dates.length === 2 ? 'both' : 'all'} on ${first}`;
  const detail = keyless ? 'Not read: needs FRED_API_KEY (free). Without it, the agencies’ own calendars are used.'
    : !dates.length && through ? `The list reaches ${through}; no release the calendar grades is in it yet${next.errors.length ? `; ${next.errors.join('; ')}` : ''}`
    : `${dates.length} date${dates.length === 1 ? '' : 's'}${indicators.length > 1 ? ` for ${indicators.length} releases` : ''}${span}${!def.yearly && ends.length > 1 && ends[0].last < ends.at(-1)!.last ? `; the ${ends[0].part} page ends first (${ends[0].last})` : ''}${ahead === undefined ? '' : ahead < 0 ? `; its last date passed ${-ahead} day${ahead === -1 ? '' : 's'} ago` : ahead < def.aheadDays ? `; the calendar reaches only ${ahead} day${ahead === 1 ? '' : 's'} ahead` : ''}${next.errors.length ? `; ${next.errors.join('; ')}` : ''}`;
  return { detail: detail.slice(0, 600), fresh: !failed.length && !stale.length, fetchedAt: fetched[0], newest: keyless ? undefined : newest, changed, ...(soon ? { nextInMs: soon } : {}) };
}

/** Register one job per calendar (server/econCalendar.ts calls this from startCalendar; registering again keeps the first). */
export function startReleaseCalendars() {
  READERS.forEach((def, i) => registerJob({
    id: jobIdOf(def.id), label: def.label, group: 'calendar', everyMs: def.everyMs, firstDelayMs: def.firstDelayMs ?? 30_000 + i * 4000, priority: 3,
    sourceIds: [def.sourceId], rhythm: def.rhythm, expectAheadDays: def.id === 'fred' ? undefined : def.aheadDays,
    run: (ctx) => runReader(def, ctx),
  }));
}
registerKey({ env: 'FRED_API_KEY', label: 'FRED (St. Louis Fed) API key', required: false, unlocks: 'Official dates for US releases the agencies’ own calendars do not list (industrial production, Michigan sentiment).', signup: 'https://fred.stlouisfed.org/docs/api/api_key.html' });

export const _test = { runReader, sigOf };
