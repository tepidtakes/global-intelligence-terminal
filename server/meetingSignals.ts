// Meeting dates announced in the news, for organisers that publish no machine-readable calendar or
// refuse automated readers (opec.org and consilium.europa.eu answered 403): OPEC+ ministerial
// meetings, European Council summits, and the G7, G20, NATO, BRICS, ASEAN and APEC summits. A date
// is listed only when two trusted outlets carry it, or one official source (a government or
// international organisation publishing its own news), and it is labelled "reported by X and Y".
// The job runs after each run of the trusted news feeds ('news') and reads the stories the newsroom
// already holds (server/newsroom.ts, read only). What it found is kept (kv econ:meeting-signals), so a
// date stays known after the stories leave the newsroom's window; new dates become 'igo' changes.
import crypto from 'node:crypto';
import { latestStories, type NewsItem } from './newsroom.js';
import { isTrusted, type PublisherTier } from '../shared/newsSources.js';
import { registerJob, onJobRun, runJobSoon, type JobContext } from './schedule.js';
import { kvGet, kvSet, emitNew, lateChange, type Change } from './changes.js';
import { getEntity, findOrg } from './graph.js';

/** The organisers whose next meetings are taken from the news, what names them in a headline, and the
 *  words that make the sentence about one of their meetings. */
export const ORGANISERS = [
  { id: 'opec-plus', name: 'OPEC+', re: /\bOPEC\s*\+|\bOPEC[- ]plus\b|\bOPEC\b/i, meeting: /\b(meet|meets|meeting|ministerial|gather|conference)\b/i, placeIds: ['igo:opec-plus', 'igo:opec'], title: 'OPEC and non-OPEC Ministerial Meeting (OPEC+) — output policy', base: 6, baseWhy: 'Oil-output decision' },
  { id: 'euco', name: 'European Council', re: /\bEuropean Council\b|\bEU (leaders|summit)\b/i, meeting: /\b(summit|meet|meets|meeting)\b/i, placeIds: ['igo:eu'], title: 'European Council summit (EU heads of government)', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)' },
  { id: 'g7', name: 'G7', re: /\bG-?7\b/, meeting: /\bsummit\b/i, placeIds: ['igo:g7'], title: 'G7 leaders’ summit', base: 5, baseWhy: 'Leaders’ summit' },
  { id: 'g20', name: 'G20', re: /\bG-?20\b/, meeting: /\bsummit\b/i, placeIds: ['igo:g20'], title: 'G20 Leaders’ Summit', base: 5, baseWhy: 'Leaders’ summit of the largest economies' },
  { id: 'nato', name: 'NATO', re: /\bNATO\b/, meeting: /\bsummit\b/i, placeIds: ['igo:nato'], title: 'NATO summit', base: 5, baseWhy: 'Alliance leaders’ summit' },
  { id: 'brics', name: 'BRICS', re: /\bBRICS\b/, meeting: /\bsummit\b/i, placeIds: ['igo:brics'], title: 'BRICS summit', base: 5, baseWhy: 'Leaders’ summit' },
  { id: 'asean', name: 'ASEAN', re: /\bASEAN\b/, meeting: /\bsummit\b/i, placeIds: ['igo:asean'], title: 'ASEAN Summit', base: 4, baseWhy: 'Regional leaders’ summit' },
  // APEC has no record of its own in the curated web: its entity is the one the organizations connector loads from Wikidata, found by name.
  { id: 'apec', name: 'APEC', re: /\bAPEC\b/, meeting: /\b(summit|leaders’? meeting|leaders' meeting)\b/i, placeIds: [], names: ['Asia-Pacific Economic Cooperation', 'APEC'], title: 'APEC Economic Leaders’ Meeting', base: 5, baseWhy: 'Asia-Pacific leaders’ summit' },
] as const;
export type OrganiserId = typeof ORGANISERS[number]['id'];
/** The organiser's entities in the web: its curated records, else the organization the web knows by
 *  that name (none while the organizations connector has not loaded it: the meeting is then listed
 *  without a place, never under an id nothing answers to). */
export function organiserPlaces(id: OrganiserId): string[] {
  const o = ORGANISERS.find((x) => x.id === id)!;
  const known = (o.placeIds as readonly string[]).filter((p) => getEntity(p));
  if (known.length) return known;
  for (const n of ('names' in o ? o.names : [o.name]) as readonly string[]) { const f = findOrg(n); if (f) return [f]; }
  return [];
}

export interface Outlet { name: string; tier: PublisherTier; url: string; }
export interface ReportedMeeting {
  org: OrganiserId; key: string; title: string; placeIds: string[]; date: string; end?: string;
  /** The outlets that carried it: the headline's own and those the newsroom grouped with it. */
  outlets: Outlet[];
  /** A headline that gives the date, as published. */ headline: string; url: string;
  firstSeen: string; lastSeen: string;
  /** The earliest headline that dates it (the change is dated by it), and, when every such headline was
   *  found late (first seen after time off), since when: the change then says so. */
  earliest?: string; late?: string;
}

const MON = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
// A date that follows "on", "for" or "from", as in "OPEC+ to meet on 4 January", "summit set for
// June 14-16", "leaders meet on Thursday, Dec. 17": a bare date elsewhere in a headline is too often
// about something else (a deadline, a vote, the day a story was written). A single date after "from"
// is usually when a decision applies ("output hike from Jan. 1"), so "from" counts only before a range
// ("from June 14-16"). When the meeting was moved ("delays meeting to Nov 30 from Nov 26"), the date
// after "to" or "until" is the new one and the date after "from" the old one.
const DATE_RE = new RegExp(`\\b(on|for|from|to|until)\\s+(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\\s+)?(?:(\\d{1,2})(?:\\s*(?:[-–]|to)\\s*(\\d{1,2}))?(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}|${MON}\\s+(\\d{1,2})(?:\\s*(?:[-–]|to)\\s*(\\d{1,2}))?(?:st|nd|rd|th)?)(?:,?\\s+(20\\d\\d))?\\b`, 'gi');
const MOVED = /\b(?:postpon(?:e|es|ed|ing)|delay(?:s|ed|ing)?|reschedul(?:e|es|ed|ing)|mov(?:e|es|ed|ing)|push(?:es|ed|ing)? back|br(?:ing|ings|ought) forward)\b/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
function ymd(y: number, m: number, d: number) { const t = new Date(Date.UTC(y, m, d)); return t.getUTCMonth() === m && t.getUTCDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : undefined; }

/** The meeting dates a headline (with its summary) gives for one organiser: the org named, a meeting
 *  word, and a date after "on", "for" or "from". A date without a year is the next one on or after
 *  the story's own day (a meeting announced is ahead of the story); one more than 400 days ahead, or
 *  before the story, is not a schedule. */
export function datesIn(text: string, storyDate: string): { org: OrganiserId; date: string; end?: string }[] {
  const out: { org: OrganiserId; date: string; end?: string }[] = [];
  const story = storyDate.slice(0, 10); const storyMs = Date.parse(`${story}T12:00:00Z`);
  const moved = MOVED.test(text);
  for (const o of ORGANISERS) {
    if (!o.re.test(text) || !o.meeting.test(text)) continue;
    for (const m of text.matchAll(DATE_RE)) {
      const [, word, d1, d2, mon1, mon2, d3, d4, yr] = m;
      const w = word.toLowerCase(), range = !!(d2 || d4);
      if (moved ? w === 'from' : w === 'to' || w === 'until' || (w === 'from' && !range)) continue;
      const mi = MONTHS.indexOf((mon1 || mon2 || '').toLowerCase().slice(0, 3)); if (mi < 0) continue;
      const first = Number(d1 || d3), last = Number(d2 || d4 || first);
      let year = yr ? Number(yr) : Number(story.slice(0, 4));
      let date = ymd(year, mi, first);
      if (!yr && date && date < story) { year++; date = ymd(year, mi, first); }
      if (!date) continue;
      const ms = Date.parse(`${date}T12:00:00Z`);
      if (ms < storyMs - 86400_000 || ms > storyMs + 400 * 86400_000) continue;
      const end = last > first ? ymd(year, mi, last) : undefined;
      if (!out.some((x) => x.org === o.id && x.date === date)) out.push({ org: o.id, date, ...(end ? { end } : {}) });
    }
  }
  return out;
}

const outletKey = (o: Outlet) => o.name.toLowerCase();
/** Meetings dated by the trusted stories: one per organiser and day, listed when two trusted outlets
 *  carry it (the dated headline's outlet and the outlets the newsroom grouped with it, across
 *  stories) or one official source. Untrusted outlets never count. */
export function reportedMeetings(stories: NewsItem[], now = Date.now()): Omit<ReportedMeeting, 'firstSeen' | 'lastSeen'>[] {
  const found = new Map<string, { org: OrganiserId; date: string; end?: string; outlets: Map<string, Outlet>; headline: string; url: string; earliest: string; allLate: boolean; late?: string }>();
  const today = new Date(now).toISOString().slice(0, 10);
  for (const s of stories) {
    for (const d of datesIn(`${s.title}. ${s.summary || ''}`, s.date)) {
      if (d.date < today) continue;
      const k = `${d.org}:${d.date}`;
      const f = found.get(k) || found.set(k, { ...d, outlets: new Map(), headline: s.title, url: s.url, earliest: s.date, allLate: true }).get(k)!;
      if (d.end && (!f.end || d.end > f.end)) f.end = d.end;
      if (s.date < f.earliest) f.earliest = s.date;
      f.allLate &&= !!s.late; if (s.late && (!f.late || s.late < f.late)) f.late = s.late;
      for (const o of [{ name: s.publisher, tier: s.tier, url: s.url }, ...(s.alsoReportedBy || [])]) if (isTrusted(o.tier)) f.outlets.set(outletKey(o), o);
    }
  }
  const out: Omit<ReportedMeeting, 'firstSeen' | 'lastSeen'>[] = [];
  for (const f of found.values()) {
    const outlets = [...f.outlets.values()];
    if (outlets.length < 2 && !outlets.some((o) => o.tier === 'official')) continue;
    const o = ORGANISERS.find((x) => x.id === f.org)!;
    out.push({ org: f.org, key: `rep-${f.org}-${f.date}`, title: o.title, placeIds: organiserPlaces(f.org), date: f.date, ...(f.end ? { end: f.end } : {}), outlets, headline: f.headline, url: f.url, earliest: f.earliest, late: f.allLate ? f.late : undefined });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.org.localeCompare(b.org));
}

const KV = 'econ:meeting-signals';
/** What the news has dated so far (kept until 45 days after each meeting). */
export const meetingSignals = () => kvGet<ReportedMeeting[]>(KV, []);
export const reportedBy = (m: Pick<ReportedMeeting, 'outlets'>) => { const n = m.outlets.map((o) => o.name); return n.length <= 2 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`; };

/** One run: the newsroom's trusted stories of the last 14 days read for dated meetings; what was found
 *  before is kept (with any outlets added), what is new becomes an 'igo' change. */
export async function runMeetingSignals(ctx: Pick<JobContext, 'now'>) {
  const now = ctx.now; const at = new Date(now).toISOString();
  const stories = latestStories({ trustedOnly: true, hours: 14 * 24, limit: 5000, sort: 'newest' });
  const found = reportedMeetings(stories, now);
  const before = meetingSignals(); const keep = new Map(before.map((m) => [m.key, m]));
  const cutoff = new Date(now - 45 * 86400_000).toISOString().slice(0, 10);
  for (const f of found) {
    const had = keep.get(f.key);
    const outlets = new Map([...(had?.outlets || []), ...f.outlets].map((o) => [outletKey(o), o]));
    keep.set(f.key, { ...(had || {}), ...f, outlets: [...outlets.values()], firstSeen: had?.firstSeen || at, lastSeen: at });
  }
  const list = [...keep.values()].filter((m) => (m.end || m.date) >= cutoff).sort((a, b) => a.date.localeCompare(b.date));
  const sig = (l: ReportedMeeting[]) => crypto.createHash('sha1').update(JSON.stringify(l.map((m) => [m.key, m.end, m.outlets.length]))).digest('hex');
  const changed = sig(list) !== sig(before);
  if (changed) { kvSet(KV, list); runJobSoon('calendar', 30_000); }
  // Dated by its earliest headline; one dated only by headlines found after time off is marked late.
  const items = list.filter((m) => m.date >= new Date(now).toISOString().slice(0, 10)).map((m): Change => { const c: Change = {
    key: `reported:${m.key}`, kind: 'igo', entityIds: m.placeIds, title: `Reported: ${m.title} on ${m.date}${m.end ? ` to ${m.end}` : ''}`,
    detail: `Date reported by ${reportedBy(m)} (“${m.headline}”). Not on an official calendar the terminal reads yet. Importance 5: a meeting date announced in the news.`,
    url: m.url, sourceId: 'trusted-news', quality: 'reported', importance: 5, at: m.earliest ?? m.firstSeen,
  }; return m.late ? lateChange(c, m.late) : c; });
  // Nothing reported is a real first state (a date reported later is new), but only once the newsroom
  // holds stories: with none (the news not read since the start), what is found later would all be "new".
  const r = stories.length ? emitNew('meeting-signals', items, undefined, { minBaseline: 0 }) : { recorded: 0 };
  const upcoming = list.filter((m) => m.date >= new Date(now).toISOString().slice(0, 10));
  return { detail: `${stories.length} trusted stories read; ${upcoming.length} meeting date${upcoming.length === 1 ? '' : 's'} reported by two trusted outlets or one official source${upcoming.length ? ` (${upcoming.slice(0, 4).map((m) => `${ORGANISERS.find((o) => o.id === m.org)!.name} ${m.date}`).join(', ')})` : ''}`, changed: changed || r.recorded > 0, recorded: r.recorded };
}

let listening = false;
/** The job: after each news run (and every 6 hours in any case). It reads only what the newsroom holds. */
export function startMeetingSignals() {
  registerJob({ id: 'cal-meeting-signals', label: 'Meeting dates reported in the trusted news (OPEC+, European Council, summits)', group: 'calendar', everyMs: 6 * 3600_000, firstDelayMs: 5 * 60_000, light: true,
    sourceIds: ['trusted-news'], rhythm: 'after each run of the news feeds',
    run: (ctx) => runMeetingSignals(ctx) });
  if (!listening) { listening = true; onJobRun((s) => { if (s.id === 'news' && s.lastOutcome !== 'failed') runJobSoon('cal-meeting-signals', 15_000); }); }
}
