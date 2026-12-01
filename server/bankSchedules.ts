// Central-bank decision days read from each bank's own schedule page (Federal Reserve, ECB, Bank of
// England, Bank of Japan, Bank of Canada). The page is the authority; the hand-checked dates in
// econCalendar.ts only cross-check it. A page is free text read by a parser, so a reading is used
// only when it looks like a meeting schedule (acceptSchedule: weekdays, meetings at least three weeks
// apart, no more than eight a year) and does not contradict most of the checked dates. A date years
// away is dropped, not a reason to refuse the rest. A checked date the page contradicts (it lists the
// meeting on another day, or covers that period without it) becomes "to verify" on its own, and the
// calendar records the disagreement once; the rest of the reading is used. Dates the page adds beyond
// the checked list are labelled as read from the bank's page.
import { cached, fetchText, requireRows } from './cache.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const monthOf = (s: string) => MONTHS.indexOf(s.toLowerCase().slice(0, 3));
const pad = (n: number) => String(n).padStart(2, '0');
function ymd(y: number, m: number, d: number) {
  const t = new Date(Date.UTC(y, m, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : undefined;
}
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const dayNo = (date: string) => Math.round(Date.parse(`${date}T12:00:00Z`) / 86400_000);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The visible text of an HTML page: one line per block element, entities decoded. Comments,
 *  scripts and styles are not text. */
export function pageText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/td|\/th|\/h[1-6]|\/dt|\/dd|\/dl|\/table|\/section|\/article|\/header|\/footer|\/caption)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&ndash;|&#8211;|&#x2013;/gi, '–').replace(/&mdash;|&#8212;/gi, '—').replace(/&amp;/gi, '&').replace(/&#39;|&rsquo;/gi, '’')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
// A month name or its usual abbreviation, and nothing else: "Market 12" or "Decision 3" is not a date.
const MON = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const MONTH_CELL = new RegExp(`^${MON}(?:\\s*/\\s*${MON})?$`);
const DAYS_CELL = /^(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\*?$/;
const MONTH_AND_DAYS = new RegExp(`^${MON}(?:\\s*/\\s*${MON})?\\s+(\\d{1,2})(?:\\s*[-–]\\s*(\\d{1,2}))?\\*?$`);
/** Federal Reserve: a panel per year headed "2027 FOMC Meetings", each meeting a row with a month
 *  cell ("January", "Apr/May") and a days cell ("26-27", "16-17*" for meetings with projections,
 *  "30-1" across months). The decision is the last day. A cell counts only when the month, or the
 *  days, are all it holds: "22 (notation vote)", "3 (unscheduled)", "16 - conference call",
 *  "Released November 18, 2026" and any sentence that happens to contain a date are not meetings.
 *  The page's note on the next year's first meeting ("A two-day meeting is scheduled for January
 *  25-26, 2028") is read too: it is the only date the Fed gives for that year so far. */
export function parseFomc(html: string): string[] {
  const text = pageText(html);
  const heads = [...text.matchAll(/\b(20\d\d) FOMC Meetings\b/g)];
  const out = new Set<string>();
  heads.forEach((h, i) => {
    const year = Number(h[1]);
    const lines = text.slice(h.index! + h[0].length, heads[i + 1]?.index ?? text.length).split('\n');
    lines.forEach((line, n) => {
      let m1: string | undefined, m2: string | undefined, d1: string | undefined, d2: string | undefined;
      const both = MONTH_AND_DAYS.exec(line), month = both ? null : MONTH_CELL.exec(line), days = month ? DAYS_CELL.exec(lines[n + 1] || '') : null;
      if (both) [, m1, m2, d1, d2] = both;
      else if (month && days) { [, m1, m2] = month; [, d1, d2] = days; }
      if (!m1 || !d1) return;
      const a = monthOf(m1), b = m2 ? monthOf(m2) : a;
      const first = Number(d1), last = d2 ? Number(d2) : first;
      let endMonth = b, endYear = year;
      if (!m2 && last < first) endMonth = a + 1; // "30-1" without a second month name
      if (endMonth > 11) { endMonth = 0; endYear++; }
      if (b < a) endYear++;
      const date = ymd(endYear, endMonth, last);
      if (date) out.add(date);
    });
  });
  for (const m of text.matchAll(/\bmeeting is scheduled for ([A-Z][a-z]+)\.? (\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?, (20\d\d)/g)) {
    const date = ymd(Number(m[4]), monthOf(m[1]), Number(m[3] || m[2]));
    if (date) out.add(date);
  }
  return [...out].sort();
}
/** The years the Fed's page has a full panel for ("2027 FOMC Meetings"). */
const fomcYears = (html: string) => [...new Set([...pageText(html).matchAll(/\b(20\d\d) FOMC Meetings\b/g)].map((m) => Number(m[1])))];
/** What the Fed's page says of its own dates ("Each meeting date is tentative until confirmed at the meeting immediately preceding it."). */
const fomcNotes = (html: string) => [...new Set([...pageText(html).matchAll(/Each meeting date is tentative[^.\n]*\./g)].map((m) => m[0]))];

/** ECB: a list of dates ("dd/mm/yyyy", or written out: "5 February 2026"), each followed by what
 *  happens that day. The decision is the monetary policy meeting day with the press conference
 *  ("Day 2"); first days and non-monetary policy meetings are not decisions. A date counts only
 *  where it starts a line (its list entry): one inside a sentence is about something else. */
export function parseEcb(html: string): string[] {
  const text = pageText(html);
  const ms = [...text.matchAll(/^[ \t•*·–-]*(?:(\d{1,2})\/(\d{1,2})\/(20\d\d)|(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d\d))(?=\s*(?:$|[:,–—-]))/gm)];
  const out = new Set<string>();
  ms.forEach((m, i) => {
    const desc = text.slice(m.index! + m[0].length, ms[i + 1]?.index ?? text.length).slice(0, 300);
    if (!/monetary policy meeting/i.test(desc) || /non-monetary/i.test(desc) || /\bday\s*1\b/i.test(desc) || !/press conference|\bday\s*2\b/i.test(desc)) return;
    const date = m[3] ? ymd(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : ymd(Number(m[6]), monthOf(m[5]), Number(m[4]));
    if (date) out.add(date);
  });
  return [...out].sort();
}

/** Bank of England: announcement days in a table, written "Thursday 4 February" under a year
 *  heading. The weekday must match the date, which also tells the year: among last year, this year
 *  and the next two, a date falls on a given weekday only once. Only a date that starts its line
 *  (its table cell) counts: "closed on Friday 25 December", "rescheduled from Thursday 16
 *  September" and "last updated Friday 2 October" are sentences about other things. */
export function parseBoe(html: string, now = Date.now()): string[] {
  const text = pageText(html);
  const out = new Set<string>();
  const thisYear = new Date(now).getUTCFullYear();
  const re = /^[ \t•*·–-]*(Monday|Tuesday|Wednesday|Thursday|Friday)\s+(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+(20\d\d))?\b/gm;
  for (const m of text.matchAll(re)) {
    const day = Number(m[2]), month = monthOf(m[3]), wd = WEEKDAYS.indexOf(m[1].toLowerCase());
    for (const y of m[4] ? [Number(m[4])] : [thisYear - 1, thisYear, thisYear + 1, thisYear + 2]) { const d = ymd(y, month, day); if (d && weekday(d) === wd) { out.add(d); break; } }
  }
  return [...out].sort();
}

/** The tables of a page with their captions (innermost tables; cells as text). */
function captionedTables(html: string) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  const text = (s: string) => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
  return [...clean.matchAll(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi)].map((m) => ({
    caption: text(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(m[1])?.[1] || ''),
    rows: [...m[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => text(c[1]))).filter((r) => r.length),
  }));
}
const DAY_ABBR: Record<string, number> = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
/** Bank of Japan: a table per year ("Table : 2027"); in each row, the first cell is the date of the
 *  Monetary Policy Meeting ("Jan. 21 (Thurs.), 22 (Fri.)"); the other cells are release dates of
 *  reports and minutes, not meetings. The decision is announced on the last day. Each day's weekday
 *  must match the date, or the row is not used. */
export function parseBoj(html: string): string[] {
  const out = new Set<string>();
  for (const t of captionedTables(html)) {
    const year = Number(/Table\s*:\s*(20\d\d)/i.exec(t.caption)?.[1]); if (!year) continue;
    for (const row of t.rows) {
      const cell = row[0] || '';
      const days = [...cell.matchAll(/(?:([A-Z][a-z]+)\.?\s+)?(\d{1,2})\s*\(([A-Za-z]+)\.?\)/g)];
      if (!days.length) continue;
      let month = -1, last: string | undefined, ok = true;
      for (const d of days) {
        if (d[1]) month = monthOf(d[1]);
        const date = month >= 0 ? ymd(year, month, Number(d[2])) : undefined;
        if (!date || DAY_ABBR[d[3].toLowerCase()] !== weekday(date)) { ok = false; break; }
        last = date;
      }
      if (ok && last) out.add(last);
    }
  }
  return [...out].sort();
}
/** Bank of Canada: a table per year ("Schedule for 2027"), each row a day ("January 27", no year or
 *  weekday) and what is published; a row counts when it names the interest rate announcement. */
export function parseBoc(html: string): string[] {
  const out = new Set<string>();
  for (const t of captionedTables(html)) {
    const year = Number(/Schedule for (20\d\d)/i.exec(t.caption)?.[1]); if (!year) continue;
    for (const row of t.rows) {
      const m = /^([A-Z][a-z]+)\s+(\d{1,2})$/.exec(row[0] || '');
      if (!m || !/interest rate announcement/i.test(row[1] || '')) continue;
      const date = ymd(year, monthOf(m[1]), Number(m[2]));
      if (date) out.add(date);
    }
  }
  return [...out].sort();
}
const tableYears = (re: RegExp) => (html: string) => [...new Set(captionedTables(html).map((t) => Number(re.exec(t.caption)?.[1])).filter((y) => y > 2000))];

/** What a bank's page gives: its decision days, the years it has a full schedule for (a checked date
 *  in such a year that the page lacks is contradicted, even after the page's last date), and what
 *  the page says of its own dates. */
export interface PageReading { dates: string[]; years: number[]; notes: string[]; }
const READERS: Record<string, (html: string) => PageReading> = {
  USA: (h) => ({ dates: parseFomc(h), years: fomcYears(h), notes: fomcNotes(h) }),
  XM: (h) => ({ dates: parseEcb(h), years: [], notes: [] }),
  GBR: (h) => ({ dates: parseBoe(h), years: [], notes: [] }),
  JPN: (h) => ({ dates: parseBoj(h), years: tableYears(/Table\s*:\s*(20\d\d)/i)(h), notes: [] }),
  CAN: (h) => ({ dates: parseBoc(h), years: tableYears(/Schedule for (20\d\d)/i)(h), notes: [] }),
};
export const hasSchedulePage = (area: string) => !!READERS[area];
export const readSchedule = (area: string, html: string): PageReading => READERS[area](html);

/** Read a bank's schedule page: at most once a day, or as often as the calendar job asks (maxAgeSec). */
export function readSchedulePage(area: string, url: string, o: { maxAgeSec?: number } = {}) {
  const read = READERS[area];
  if (!read) throw new Error(`No reader for ${area}`);
  return cached(`econ:bank-page:v2:${area}`, 24 * 3600, async () => {
    const r = read(await fetchText(url, { Accept: 'text/html' }, 30000));
    requireRows(r.dates, 3, `${area} schedule page`);
    return r;
  }, { maxAgeSec: o.maxAgeSec, grace: 0 });
}

/** How far back the calendar looks (days): older page dates are history, not schedule. */
export const SCHEDULE_PAST_DAYS = 45;
const MIN_GAP_DAYS = 21; // scheduled meetings of these banks are five weeks or more apart
const MAX_PER_YEAR = 8; // each of them schedules eight a year
const HORIZON_DAYS = 800; // nobody publishes a schedule further ahead than about two years
const MOVED_DAYS = 10; // a page date this close to a checked date it lacks is that meeting, moved

export type ScheduleVerdict =
  | { ok: true; dates: string[]; /** Checked dates the page confirms: with none, nothing vouches for the reading. */ confirmed: number;
      /** Checked meetings the page lists on another day (`dates` leaves the page's day out): one of the two is out of date. */ moved: { checked: string; page: string }[];
      /** Checked dates the page lacks although it covers their period (inside its span, or in a year it has a full schedule for). */ missing: string[];
      /** Dates more than about two years away: left out, the rest is used. */ dropped: string[] }
  | { ok: false; reason: string };

/** Whether dates read from a page can be used. They must look like a meeting schedule: at least
 *  three dates, weekdays only, at most eight in a year and, from 45 days ago on, at least three weeks
 *  apart (a date more than about two years away is dropped). The checked list cross-checks them: a
 *  checked date the page lists on a day within ten days is moved; one inside the span the page
 *  covers, or in a year it has a full schedule for, that the page does not list is missing. Each of
 *  those is handed back for the calendar to mark "to verify"; the rest of the reading is used.
 *  Only a reading that contradicts most of the checked dates it covers is not used at all: then the
 *  parser, not the schedule, is the likelier fault. */
export function acceptSchedule(read: string[], checked: string[], now = Date.now(), years: number[] = []): ScheduleVerdict {
  const all = [...new Set(read)].sort();
  if (all.length < 3) return { ok: false, reason: `only ${all.length} meeting date${all.length === 1 ? '' : 's'} found on the page` };
  const weekend = all.find((d) => weekday(d) === 0 || weekday(d) === 6);
  if (weekend) return { ok: false, reason: `the page reading gave a weekend date (${weekend})` };
  const perYear = new Map<string, number>(); for (const d of all) perYear.set(d.slice(0, 4), (perYear.get(d.slice(0, 4)) || 0) + 1);
  const crowded = [...perYear].find(([, n]) => n > MAX_PER_YEAR);
  if (crowded) return { ok: false, reason: `${crowded[1]} dates in ${crowded[0]}, more than the ${MAX_PER_YEAR} meetings a year these banks schedule` };
  const from = isoDay(now - SCHEDULE_PAST_DAYS * 86400_000), horizon = isoDay(now + HORIZON_DAYS * 86400_000);
  const window = all.filter((d) => d >= from);
  if (!window.length) return { ok: false, reason: `the page lists no meeting from ${from} on` };
  const dropped = window.filter((d) => d > horizon);
  const dates = window.filter((d) => d <= horizon);
  if (!dates.length) return { ok: false, reason: `the page lists only dates more than two years away (${dropped[0]})` };
  for (let i = 1; i < dates.length; i++) if (dayNo(dates[i]) - dayNo(dates[i - 1]) < MIN_GAP_DAYS) return { ok: false, reason: `${dates[i - 1]} and ${dates[i]} are less than three weeks apart, which no meeting schedule is` };
  const lo = dates[0], hi = dates.at(-1)!;
  let confirmed = 0; const moved: { checked: string; page: string }[] = [], missing: string[] = [];
  const inScope = checked.filter((c) => c >= from && c <= horizon);
  for (const c of inScope) {
    if (dates.includes(c)) { confirmed++; continue; }
    const near = dates.find((d) => Math.abs(dayNo(d) - dayNo(c)) <= MOVED_DAYS && !checked.includes(d) && !moved.some((m) => m.page === d));
    if (near) { moved.push({ checked: c, page: near }); continue; }
    if ((c >= lo && c <= hi) || years.includes(Number(c.slice(0, 4)))) missing.push(c);
  }
  const judged = confirmed + moved.length + missing.length;
  if (judged >= 3 && moved.length + missing.length > judged / 2) return { ok: false, reason: `the page reading contradicts ${moved.length + missing.length} of the ${judged} checked dates it covers (${[...moved.map((m) => m.checked), ...missing].join(', ')}), so the reading, not the schedule, is likely wrong` };
  return { ok: true, dates: dates.filter((d) => !moved.some((m) => m.page === d)), confirmed, moved, missing, dropped };
}
