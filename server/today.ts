// TODAY: one page per reader, and the daily brief built from the same lines, so the two never
// disagree. Five sections: what is due today and tomorrow (the calendar), what changed on the
// reader's watchlists, notes and open positions, what changed in the world, the market moves past
// their thresholds (the reader's first), and the sources that need attention. Every line keeps its
// own source, its time and a link; nothing is summarised in the terminal's own words.
//
// It reads only what the server already holds: the database (the change feed, the reader's lists),
// the calendar in memory, the knowledge web and the scheduler's state. It makes no request and no
// cached() read, and keeps no timer: a page view never reaches a source. Memory holds only caches
// (editions, formatters), never anything that decides a send.
import type { Router, Response } from 'express';
import { db, all, get, run, uid, tx } from './db.js';
import { CHANGE_KINDS, registerChangeKind, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { jobsStatus, gaps, catchUpLeft, runJobSoon, registerJob, whyLate, type JobStatus, type JobContext, type JobResult } from './schedule.js';
import { calendarFor, calendarStatus, type CalEvent } from './econCalendar.js';
import { expectedText } from './deadlines.js';
import { getEntity, membersOf, geoChain, countryOf, onGraphChange, sources } from './graph.js';
import { invalidateRules, queueDigest, bodyOf, publicUrl, DEFAULTS as ALERT_DEFAULTS, type RuleConfig, type MessageBody, type BodyLine } from './alerts.js';
import { lateSinceOf } from './reserves.js';
import type { LateWhy } from './runScope.js';
import { requireUser, type AuthedRequest } from './auth.js';
import { isRealDay } from '../shared/days.js';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const J = <T>(s: string | null | undefined, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
/** When this process started: the calendar line in Due names it while the calendar is not built. */
const STARTED_AT = Date.now();

// ───────────────────────── Storage ─────────────────────────
// One row per reader: the brief's time, zone and edition, when sends may start (schedule_from: set
// when the row is made, when the time or zone changes and when the brief is turned back on) and the
// last visit. One row per brief sent. Both go with the account.
db.exec(`
CREATE TABLE IF NOT EXISTS today_readers (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  time TEXT NOT NULL DEFAULT '07:00', zone TEXT, zone_from TEXT, edition TEXT NOT NULL DEFAULT 'world',
  schedule_from TEXT NOT NULL,
  brief_on INTEGER NOT NULL DEFAULT 1, visit_from TEXT, visit_seen_at TEXT, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS today_digests (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, local_date TEXT NOT NULL,
  due_at TEXT NOT NULL, zone TEXT NOT NULL, time TEXT NOT NULL, edition TEXT NOT NULL,
  period_from TEXT NOT NULL, period_to TEXT NOT NULL, change_key TEXT NOT NULL, queued_at TEXT NOT NULL,
  late_since TEXT, late_why TEXT, lines INTEGER NOT NULL,
  skipped TEXT,
  PRIMARY KEY (user_id, local_date)
);
`);
// Whether the visit under way is the reader's first ('first-visit': it covers the 24 hours before it)
// or follows an earlier one ('visit'): kept with the visit, so a visit that goes on says the same.
if (!(db.prepare('PRAGMA table_info(today_readers)').all() as any[]).some((c) => c.name === 'visit_basis')) db.exec('ALTER TABLE today_readers ADD COLUMN visit_basis TEXT');

export interface ReaderRow {
  user_id: string; time: string; zone: string | null; zone_from: 'browser' | 'chosen' | null; edition: Edition; schedule_from: string;
  brief_on: number; visit_from: string | null; visit_seen_at: string | null; visit_basis: 'first-visit' | 'visit' | null; updated_at: string;
}
export const readerRow = (userId: string) => get<ReaderRow>('SELECT * FROM today_readers WHERE user_id = ?', userId);
/** Make the reader's row with the defaults when it is missing; no brief is due before `t`. */
export function ensureReader(userId: string, t: number) {
  run('INSERT OR IGNORE INTO today_readers (user_id, schedule_from, updated_at) VALUES (?,?,?)', userId, iso(t), iso(t));
  return readerRow(userId)!;
}

// The brief is a change of its own kind, owned by its reader: only their rules hear it.
registerChangeKind('brief', 'Daily briefs', '🗞');

// ───────────────────────── Time zones ─────────────────────────
// Each reader has an IANA zone; daylight saving comes from the zone data Intl carries.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    if (formatters.size > 500) formatters.clear();
    formatters.set(zone, f);
  }
  return f;
}
/** The name Intl gives a zone, or undefined when it does not know it. */
function zoneIdOf(zone: unknown): string | undefined {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return undefined;
  try { return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { return undefined; }
}
/** The zone as the reader or their browser named it, or undefined when Intl does not know it. Intl
 *  answers some zones by an older name (Europe/Kyiv as Europe/Kiev, Asia/Kolkata as Asia/Calcutta),
 *  so a name it knows is kept as given; only a name that differs from Intl's in letter case alone
 *  takes Intl's ('europe/london' is Europe/London). */
export function validZone(zone: unknown): string | undefined {
  const id = zoneIdOf(zone);
  return id === undefined ? undefined : id.toLowerCase() === String(zone).toLowerCase() ? id : String(zone);
}
/** Two names for one zone (Europe/Kyiv and Europe/Kiev) are the same zone: neither moves a brief. */
export function sameZone(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true;
  const id = zoneIdOf(a);
  return id !== undefined && id === zoneIdOf(b);
}
/** The wall-clock time at instant `t` in `zone`: 'YYYY-MM-DD HH:MM'. */
export function wall(t: number, zone: string): string {
  const p: Record<string, string> = {};
  for (const x of formatter(zone).formatToParts(t)) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
export const localDate = (t: number, zone: string) => wall(t, zone).slice(0, 10);
/** A date `n` days from `date` (worked at noon UTC, so no zone moves it). */
export const addDays = (date: string, n: number) => iso(Date.parse(`${date}T12:00:00Z`) + n * DAY).slice(0, 10);
const offsetAt = (t: number, zone: string) => { const m = Math.floor(t / MIN) * MIN; return Date.parse(`${wall(m, zone).replace(' ', 'T')}:00Z`) - m; };
/** The instant a brief set for `time` on local `date` in `zone` is due: the first minute whose wall
 *  time is at or after it. A time that occurs twice is due at its first occurrence; a time that does
 *  not exist (the hour clocks skip) is due at the first instant after the gap. Not zonedToUtc
 *  (releaseCalendars.ts), which answers before the gap or at the second occurrence in some zones. */
export function dueInstant(date: string, time: string, zone: string): number {
  const naive = Date.parse(`${date}T${time}:00Z`);
  const offsets = [naive - 26 * HOUR, naive, naive + 26 * HOUR].map((t) => offsetAt(t, zone));
  const target = `${date} ${time}`;
  const hi = naive - Math.min(...offsets);
  for (let t = naive - Math.max(...offsets); t <= hi; t += MIN) if (wall(t, zone) >= target) return t;
  return hi;
}

// Words for times, in the reader's zone (fixed English names, the same on every machine).
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const weekdayOf = (date: string) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
const daysApart = (a: string, b: string) => Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / DAY);
/** 'Sat 27 Mar', or 'Sat 27 Mar 2027' with the year. */
export const dayWords = (date: string, withYear = false) => `${weekdayOf(date)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}${withYear ? ` ${date.slice(0, 4)}` : ''}`;
/** '27 Mar', with the year when it is not `today`'s. */
const shortDate = (date: string, today: string) => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}${date.slice(0, 4) !== today.slice(0, 4) ? ` ${date.slice(0, 4)}` : ''}`;
/** 'Fri 26 Mar 07:00' in the reader's zone (with the year when it is not this year). */
export function periodWords(t: number, zone: string, today = localDate(t, zone)) {
  const w = wall(t, zone);
  return `${dayWords(w.slice(0, 10), w.slice(0, 4) !== today.slice(0, 4))} ${w.slice(11)}`;
}
/** A line's time: 'HH:MM' on the reader's today, 'ddd HH:MM' within six days, otherwise 'D MMM'.
 *  A date with no time is shown as a day. */
export function whenText(at: string, zone: string, today: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return at === today ? 'today' : Math.abs(daysApart(at, today)) <= 6 ? weekdayOf(at) : shortDate(at, today);
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  const w = wall(t, zone), d = w.slice(0, 10), hm = w.slice(11);
  if (d === today) return hm;
  return Math.abs(daysApart(d, today)) <= 6 ? `${weekdayOf(d)} ${hm}` : shortDate(d, today);
}
/** '26 Mar 14:05' in UTC; with `after` (an earlier time of the same day) just '14:05'. */
const utcWords = (at: string | number, after?: string | number) => {
  const s = typeof at === 'number' ? iso(at) : at;
  const a = after === undefined ? undefined : typeof after === 'number' ? iso(after) : after;
  return a && a.slice(0, 10) === s.slice(0, 10) ? s.slice(11, 16) : `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(11, 16)}`;
};

// ───────────────────────── Editions and places ─────────────────────────
export const EDITIONS = [
  { id: 'world', label: 'World', about: 'Everything, wherever it is.' },
  { id: 'africa', label: 'Africa', about: 'The countries the world-countries dataset files under Africa, Egypt included, and what is in them.' },
  { id: 'americas', label: 'Americas', about: 'The countries the world-countries dataset files under the Americas, and what is in them.' },
  { id: 'asia-pacific', label: 'Asia-Pacific', about: 'The rest of Asia and Oceania, and what is in them.' },
  { id: 'europe', label: 'Europe', about: 'The countries the world-countries dataset files under Europe, Cyprus included, and what is in them.' },
  { id: 'middle-east', label: 'Gulf and Middle East', about: 'The countries the world-countries dataset files under Western Asia, from Turkey and the Caucasus to Yemen, and Iran; Egypt is in Africa.' },
] as const;
export type Edition = (typeof EDITIONS)[number]['id'];
const EDITION_IDS = new Set<string>(EDITIONS.map((e) => e.id));
export const EDITION_NOTE = 'A commodity, an industry or anything else with no place is in no regional edition, only in World. An organization is in the edition that holds more than half of its member countries.';

const REGION_EDITIONS: Record<string, Edition[]> = {
  'region:africa': ['africa'], 'region:americas': ['americas'], 'region:europe': ['europe'],
  'region:oceania': ['asia-pacific'], 'region:asia': ['asia-pacific', 'middle-east'], 'region:antarctic': [],
};
function countryEditions(countryId: string): Edition[] {
  const a = getEntity(countryId)?.attrs || {};
  switch (a.region) {
    case 'Africa': return ['africa'];
    case 'Americas': return ['americas'];
    case 'Europe': return ['europe'];
    case 'Oceania': return ['asia-pacific'];
    case 'Asia': return a.subregion === 'Western Asia' || countryId === 'country:IRN' ? ['middle-east'] : ['asia-pacific'];
    default: return [];
  }
}
function computeEditions(id: string): Edition[] {
  if (id in REGION_EDITIONS) return REGION_EDITIONS[id];
  const e = getEntity(id);
  if (e?.type === 'igo') {
    // An organization's headquarters say nothing about where its news is: its members do.
    const members = membersOf(id); const n = new Map<Edition, number>();
    for (const m of members) for (const ed of countryEditions(m)) n.set(ed, (n.get(ed) || 0) + 1);
    return [...n].filter(([, k]) => k > members.length / 2).map(([ed]) => ed);
  }
  const country = id.startsWith('country:') ? id : countryOf(id);
  if (country) return countryEditions(country);
  const region = geoChain(id).find((x) => x.startsWith('region:'));
  return region ? REGION_EDITIONS[region] || [] : [];
}
const editionCache = new Map<string, { at: number; set: Set<Edition> }>();
onGraphChange(() => editionCache.clear());
/** The regional editions an entity is in (World holds everything), from the world-countries data in
 *  the knowledge web; kept for 10 minutes. */
export function editionsOf(id: string): Set<Edition> {
  const t = Date.now(); const hit = editionCache.get(id);
  if (hit && t - hit.at < 10 * MIN) return hit.set;
  const set = new Set(computeEditions(id));
  if (editionCache.size > 20_000) editionCache.clear();
  editionCache.set(id, { at: t, set });
  return set;
}
const PLACE_TYPES = new Set(['region', 'country', 'igo']);
/** Whether a line about these entities is about `place` (a region, country or organization): one of
 *  them is the place or lies in it, or, for an organization, is a member country or lies in one. An
 *  organization in a line is about a region when more than half of its members are in it. */
function placeFilter(place: string) {
  const p = getEntity(place); const members = p?.type === 'igo' ? new Set(membersOf(place)) : undefined;
  const memo = new Map<string, boolean>();
  const about = (id: string): boolean => {
    if (id === place) return true;
    if (getEntity(id)?.type === 'igo') {
      if (p?.type !== 'region') return false;
      const m = membersOf(id);
      return m.filter((c) => geoChain(c).includes(place)).length > m.length / 2;
    }
    if (members) { const c = id.startsWith('country:') ? id : countryOf(id); return !!c && members.has(c); }
    return geoChain(id).includes(place);
  };
  return (ids: string[]) => ids.some((id) => { let v = memo.get(id); if (v === undefined) memo.set(id, (v = about(id))); return v; });
}

// ───────────────────────── Lines, groups and sections ─────────────────────────
export type SectionId = 'due' | 'lists' | 'world' | 'markets' | 'data';
export const SECTIONS: { id: SectionId; title: string }[] = [
  { id: 'due', title: 'Due today and tomorrow' }, { id: 'lists', title: 'On your lists' }, { id: 'world', title: 'The world' },
  { id: 'markets', title: 'Markets' }, { id: 'data', title: 'Data warnings' },
];
const SECTION_TITLE = Object.fromEntries(SECTIONS.map((s) => [s.id, s.title])) as Record<SectionId, string>;
export interface Caps { lines: number; perGroup?: number; perKind?: number }
/** Lines per section on the page, and per entity (On your lists) or per kind (The world). */
export const PAGE_CAPS: Record<SectionId, Caps> = { due: { lines: 12 }, lists: { lines: 30, perGroup: 3 }, world: { lines: 25, perKind: 5 }, markets: { lines: 10 }, data: { lines: 8 } };
/** The same in the daily brief. */
export const DIGEST_CAPS: Record<SectionId, Caps> = { due: { lines: 6 }, lists: { lines: 10, perGroup: 2 }, world: { lines: 10, perKind: 3 }, markets: { lines: 5 }, data: { lines: 4 } };
/** "Show all" for one section lifts its caps up to this many lines. */
export const ALL_LINES = 500;

export interface EntityRef { id: string; type?: string; name: string; flag?: string }
export interface TodayLine {
  key: string; text: string; detail?: string; kind: string; kindLabel: string; importance?: number;
  /** The item's own time (an ISO instant, or a date for an all-day item). */ at: string;
  /** When this terminal recorded it (a change, its own time off), built the calendar, last ran the job, or found what the line says (a job not run yet, the calendar not built). */ recordedAt?: string;
  /** `at` in the reader's zone: 'HH:MM' today, 'ddd HH:MM' within six days, 'D MMM' otherwise, 'all day'. */ when: string;
  sourceId: string; source: string;
  /** The item's own link; with none, its source's home page ('source'). */ url?: string; urlIs: 'item' | 'source' | 'none';
  entities: EntityRef[];
}
export interface TodayGroup { key: string; label: string; entity?: EntityRef; lines: TodayLine[]; more: number }
export interface TodaySection {
  id: SectionId; title: string; groups: TodayGroup[];
  /** Lines found; shown on the page; left out of groups that are not shown (each shown group counts its own in `more`). */ total: number; shown: number; more: number;
  /** Why the section is empty. */ empty?: string; notes?: string[];
}
export interface SourceRef { id: string; name: string; publisher?: string; license?: string; url?: string }
export interface TodayBuild {
  generatedAt: string; zone: string; localDate: string; tomorrow: string; period: { from: string; to: string };
  edition: Edition; place?: EntityRef; sections: TodaySection[]; notes: string[]; sources: SourceRef[];
}

const kindLabel = (kind: string) => CHANGE_KINDS[kind]?.label ?? kind;
const CAL_KINDS: Record<string, string> = { release: 'Data releases', 'central-bank': 'Central banks', igo: 'Summits, assemblies & votes', budget: 'Budgets', election: 'Elections', event: 'Other events', deadline: 'Policy deadlines' };
/** A source's name as a line shows it: its listed name up to the first bracket or colon. */
const sourceName = (id: string) => { const s = sources.get(id); return s ? s.name.split(/ \(|: /)[0] : id; };
const linkOf = (url: string | undefined | null, sourceId: string): Pick<TodayLine, 'url' | 'urlIs'> => {
  if (url) return { url, urlIs: 'item' };
  const home = sources.get(sourceId)?.url;
  return home ? { url: home, urlIs: 'source' } : { urlIs: 'none' };
};
const entityRef = (id: string): EntityRef => { const e = getEntity(id); return e ? { id, type: e.type, name: e.name, ...(e.flag ? { flag: e.flag } : {}) } : { id, name: id }; };
const MAX_LINE_ENTITIES = 12;

interface Cand {
  line: TodayLine; ids: string[]; group: { key: string; label: string; entity?: EntityRef };
  kind: string; importance: number; t: number; mine?: boolean; allDay?: boolean; ename?: string; magnitude?: number; order?: number;
}
type Cmp = (a: Cand, b: Cand) => number;
const byKey: Cmp = (a, b) => (a.line.key < b.line.key ? -1 : a.line.key > b.line.key ? 1 : 0);
/** Groups go by their best line (the reader's first in Markets, then importance, then newest), then
 *  by label and key, so the same input always gives the same page. */
const groupCmp: Cmp = (a, b) => Number(!!b.mine) - Number(!!a.mine) || b.importance - a.importance || b.t - a.t;
const ORDER: Record<SectionId, Cmp> = {
  due: (a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.t - b.t || b.importance - a.importance || byKey(a, b),
  lists: (a, b) => b.importance - a.importance || b.t - a.t || byKey(a, b),
  world: (a, b) => b.importance - a.importance || (a.ename || '').localeCompare(b.ename || '') || b.t - a.t || byKey(a, b),
  markets: (a, b) => Number(!!b.mine) - Number(!!a.mine) || b.importance - a.importance || Math.abs(b.magnitude ?? 0) - Math.abs(a.magnitude ?? 0) || b.t - a.t || byKey(a, b),
  data: (a, b) => (a.order ?? 0) - (b.order ?? 0) || byKey(a, b),
};
/** Cap a section: groups in order, each up to its share, until the section's lines run out. A group
 *  shown counts the lines it left out; the lines of groups not shown are the section's `more`. */
function assemble(id: SectionId, cands: Cand[], caps: Caps, fixedOrder?: string[]): TodaySection {
  const byGroup = new Map<string, { key: string; label: string; entity?: EntityRef; items: Cand[] }>();
  for (const c of cands) {
    let g = byGroup.get(c.group.key);
    if (!g) byGroup.set(c.group.key, (g = { ...c.group, items: [] }));
    g.items.push(c);
  }
  const groups = [...byGroup.values()];
  for (const g of groups) g.items.sort(ORDER[id]);
  groups.sort(fixedOrder ? (a, b) => fixedOrder.indexOf(a.key) - fixedOrder.indexOf(b.key)
    : (a, b) => groupCmp(a.items[0], b.items[0]) || a.label.localeCompare(b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let left = caps.lines, more = 0; const perKind = new Map<string, number>(); const out: TodayGroup[] = [];
  for (const g of groups) {
    const lines: TodayLine[] = [];
    for (const c of g.items) {
      if (left <= 0 || (caps.perGroup !== undefined && lines.length >= caps.perGroup)) break;
      if (caps.perKind !== undefined && (perKind.get(c.kind) || 0) >= caps.perKind) continue;
      lines.push(c.line); left--; perKind.set(c.kind, (perKind.get(c.kind) || 0) + 1);
    }
    if (lines.length) out.push({ key: g.key, label: g.label, ...(g.entity ? { entity: g.entity } : {}), lines, more: g.items.length - lines.length });
    else more += g.items.length;
  }
  return { id, title: SECTION_TITLE[id], groups: out, total: cands.length, shown: out.reduce((n, g) => n + g.lines.length, 0), more };
}

// ───────────────────────── Reading the change feed ─────────────────────────
// Each section reads what it needs for the period alone, with the exclusions, the reader's owner
// rule (changes.ts visible(): public rows and the reader's own) and the entity ids in one query,
// then keeps the largest version of each group of changes (changes.ts collapseGroups' rule).
interface FeedRow {
  key: string; kind: string; title: string; detail: string | null; url: string | null; source_id: string | null; importance: number;
  magnitude: number | null; grp: string | null; at: string; created_at: string; owner: string | null; ents: string | null;
}
const FEED_SELECT = `SELECT f.key, f.kind, f.title, f.detail, f.url, f.source_id, f.importance, f.magnitude, f.grp, f.at, f.created_at, f.owner,
  (SELECT GROUP_CONCAT(e.entity_id, char(31) ORDER BY e.rowid) FROM change_entities e WHERE e.change_key = f.key) AS ents
  FROM change_feed f`;
const MARKET_KINDS = ['market', 'fx', 'yield', 'rate'];
const DATA_KINDS = ['source', 'data'];
/** Kinds that are not lines of On your lists or The world: moves (Markets), source states (Data
 *  warnings), the calendar's 24-hour reminders (Due shows the item itself) and the briefs. */
const ELSEWHERE = [...MARKET_KINDS, ...DATA_KINDS, 'econ-upcoming', 'brief'];
const LIMITS = { lists: 2000, world: 3000, markets: 1000, data: 500 };
const num = (n: number) => n.toLocaleString('en-US');
function readFeed(period: { from: string; to: string }, viewer: string | null | undefined, where: string, args: unknown[], limit: number) {
  const v = viewer ? { sql: '(f.owner IS NULL OR f.owner = ?)', args: [viewer] as unknown[] } : { sql: 'f.owner IS NULL', args: [] as unknown[] };
  const rows = all<FeedRow>(`${FEED_SELECT} WHERE f.created_at > ? AND f.created_at <= ? AND ${v.sql} AND (${where}) ORDER BY f.created_at DESC, f.key DESC LIMIT ?`,
    period.from, period.to, ...v.args, ...args, limit);
  const best = new Map<string, number>(); const out: FeedRow[] = [];
  for (const r of rows) {
    if (!r.grp) { out.push(r); continue; }
    const i = best.get(r.grp);
    if (i === undefined) { best.set(r.grp, out.length); out.push(r); }
    else if ((r.magnitude ?? 0) > (out[i].magnitude ?? 0)) out[i] = r;
  }
  return { rows: out, full: rows.length >= limit };
}
const qs = (xs: unknown[]) => xs.map(() => '?').join(',');
const idsOf = (r: FeedRow) => (r.ents ? r.ents.split('\x1f') : []);
const tOf = (at: string, recorded?: string) => { const t = Date.parse(at); return Number.isFinite(t) ? t : Date.parse(recorded || '') || 0; };

interface Ctx { t: number; zone: string; today: string; tomorrow: string; userId?: string; period: { from: string; to: string }; edition: Edition; place?: string; keep: (ids: string[]) => boolean; scope: string; fromWords: string }
/** The terminal's own notices (its sources' states, its consistency audit, a reader's deliveries) have no
 *  page outside the terminal: with no link of their own they lead to the page that lists them. */
const ownPage = (key: string) => (key.startsWith('source:delivery-') ? '/alerts?tab=rules' : '/data');
/** A date its source gave with no time, which the loaders keep as midnight UTC (`${date}T00:00:00Z`): the
 *  date itself, so it is shown as that day in every zone, not as the evening before west of UTC. */
const dateOnly = (at: string) => /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?Z$/.exec(at)?.[1];
function changeLine(r: FeedRow, ids: string[], cx: Ctx): TodayLine {
  const sourceId = r.source_id || '';
  const link = !r.url && sourceId === 'terminal-audit' ? { url: ownPage(r.key), urlIs: 'item' as const } : linkOf(r.url, sourceId);
  return {
    key: r.key, text: r.title, ...(r.detail ? { detail: r.detail } : {}), kind: r.kind, kindLabel: kindLabel(r.kind), importance: r.importance,
    at: r.at, recordedAt: r.created_at, when: whenText(dateOnly(r.at) ?? r.at, cx.zone, cx.today), sourceId, source: sourceName(sourceId), ...link,
    entities: ids.slice(0, MAX_LINE_ENTITIES).map(entityRef),
  };
}

// ───────────────────────── (a) Due today and tomorrow ─────────────────────────
type CalendarReader = (o: { from: string; to: string; minImportance: number }) => CalEvent[];
let readCalendar: CalendarReader = (o) => calendarFor(o);
/** The calendar is in memory: empty after a start until its first build ends. */
let calendarReady: () => boolean = () => calendarStatus() !== null;
/** When a brief first found the calendar not built (it times a wait, never decides a send). */
let calendarWaitSince: number | undefined;
export const calendarWait = { ready: () => calendarReady(), since: () => calendarWaitSince, mark: (t: number) => { calendarWaitSince ??= t; }, clear: () => { calendarWaitSince = undefined; } };
const BASIS_WORDS: Partial<Record<CalEvent['basis'], string>> = { 'official-page': ' — date as read from the bank’s page', reported: ' — date as reported in the news' };
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
/** The line Due starts with while the calendar is not built. */
export function calendarNotBuiltLine(cx: { zone: string; today: string; t: number }): TodayLine {
  return {
    key: 'calendar-not-built', text: `The calendar has not been built since the terminal started at ${iso(STARTED_AT).slice(0, 16).replace('T', ' ')} UTC: items due today and tomorrow may be missing.`,
    kind: 'calendar', kindLabel: 'Calendar', at: iso(STARTED_AT), recordedAt: iso(cx.t), when: whenText(iso(STARTED_AT), cx.zone, cx.today), sourceId: 'terminal-audit', source: sourceName('terminal-audit'),
    url: '/data', urlIs: 'item', entities: [],
  };
}
function dueSection(cx: Ctx, caps: Caps): TodaySection {
  const built = calendarStatus()?.at;
  const cands: Cand[] = [];
  for (const e of readCalendar({ from: addDays(cx.today, -1), to: addDays(cx.tomorrow, 1), minImportance: 7 })) {
    // Graded 7 or more; dropped as the 24-hour reminders drop them (econCalendar.ts emitUpcoming),
    // except that deadlines are kept.
    if (e.importance < 7 || e.basis === 'usual-timing' || e.basis === 'page-unconfirmed' || (e.kind === 'central-bank' && e.basis === 'to-verify')) continue;
    const dayItem = e.allDay || isDate(e.start); const start = Date.parse(e.start);
    if (!Number.isFinite(start)) continue;
    // An item stays while any of its days is today or tomorrow, under the first of them it covers.
    const first = dayItem ? e.start.slice(0, 10) : localDate(start, cx.zone);
    const last = !e.end ? first : dayItem || isDate(e.end) ? e.end.slice(0, 10) : Number.isFinite(Date.parse(e.end)) ? localDate(Date.parse(e.end), cx.zone) : first;
    if (first > cx.tomorrow || last < cx.today) continue;
    const day = first < cx.today ? cx.today : first;
    const ids = [...new Set([...e.placeIds, ...(e.entityId ? [e.entityId] : [])])];
    if (!cx.keep(ids)) continue;
    let text = `${e.title}${e.timeLabel ? ` (${e.timeLabel})` : ''}${last > day ? ` (until ${shortDate(last, cx.today)})` : ''}${BASIS_WORDS[e.basis] ?? ''}`;
    let sourceId = e.sourceId, url = e.url;
    if (e.kind === 'deadline' && e.deadline) { text += ` · ${e.result?.headline ?? expectedText(e.deadline)}`; if (e.result) { sourceId = e.result.sourceId; url = e.result.url; } }
    else if (e.result) { text += ` · ${e.result.headline}`; sourceId = e.result.sourceId; url = e.result.url; }
    const recordedAt = e.result?.retrievedAt || built;
    cands.push({
      line: { key: `cal:${e.id}`, text, kind: e.kind, kindLabel: CAL_KINDS[e.kind] ?? e.kind, importance: e.importance, at: e.start, ...(recordedAt ? { recordedAt } : {}),
        when: dayItem ? 'all day' : whenText(e.start, cx.zone, cx.today), sourceId, source: sourceName(sourceId), ...linkOf(url, sourceId), entities: ids.slice(0, MAX_LINE_ENTITIES).map(entityRef) },
      ids, group: day === cx.today ? { key: 'today', label: 'Today' } : { key: 'tomorrow', label: 'Tomorrow' }, kind: e.kind, importance: e.importance, t: start, allDay: dayItem,
    });
  }
  const sec = assemble('due', cands, caps, ['today', 'tomorrow']);
  if (!calendarReady()) {
    // Not an empty calendar: one not read yet since the start. Say so first instead of "nothing due".
    const line = calendarNotBuiltLine(cx); const g = sec.groups.find((x) => x.key === 'today');
    if (g) g.lines.unshift(line); else sec.groups.unshift({ key: 'today', label: 'Today', lines: [line], more: 0 });
    sec.total++; sec.shown++;
  }
  if (!sec.total) sec.empty = `Nothing graded 7 or more is due today or tomorrow${cx.scope} (times in ${cx.zone}).`;
  return sec;
}

// ───────────────────────── (b) On your lists ─────────────────────────
const MAX_ENTITIES = 900;
/** The reader's entities in their order: watchlists, then open positions, then notes (newest note
 *  first). At most 900, the most a read takes. */
export function readerEntities(userId: string): { ids: string[]; left: number } {
  const out: string[] = []; const seen = new Set<string>();
  const add = (id: unknown) => { if (typeof id === 'string' && id && !seen.has(id)) { seen.add(id); out.push(id); } };
  for (const w of all<{ entity_ids: string }>('SELECT entity_ids FROM watchlists WHERE user_id = ? ORDER BY rowid', userId)) for (const id of J<unknown[]>(w.entity_ids, [])) add(id);
  for (const p of all<{ entity_id: string }>("SELECT entity_id FROM positions WHERE user_id = ? AND status = 'open' ORDER BY created_at", userId)) add(p.entity_id);
  for (const n of all<{ entity_id: string }>('SELECT ne.entity_id FROM note_entities ne JOIN notes n ON n.id = ne.note_id WHERE n.user_id = ? ORDER BY n.updated_at DESC, ne.rowid', userId)) add(n.entity_id);
  return { ids: out.slice(0, MAX_ENTITIES), left: Math.max(0, out.length - MAX_ENTITIES) };
}
function listsSection(cx: Ctx, caps: Caps, mine: string[], left: number): { sec: TodaySection; keys: Set<string>; grps: Set<string> } {
  const keys = new Set<string>(), grps = new Set<string>();
  const empty = (text: string): TodaySection => ({ id: 'lists', title: SECTION_TITLE.lists, groups: [], total: 0, shown: 0, more: 0, empty: text });
  if (!cx.userId) return { sec: empty('Sign in to see what changed on your watchlists, notes and positions.'), keys, grps };
  if (!mine.length) return { sec: empty('Your watchlists, notes and open positions name nothing yet: add entities to a watchlist (WL).'), keys, grps };
  const listed = new Set(mine);
  const { rows, full } = readFeed(cx.period, cx.userId, `f.kind NOT IN (${qs(ELSEWHERE)}) AND f.key NOT LIKE 'upcoming:%' AND f.importance >= 4
    AND f.key IN (SELECT change_key FROM change_entities WHERE entity_id IN (${qs(mine)}))`, [...ELSEWHERE, ...mine], LIMITS.lists);
  const cands: Cand[] = [];
  for (const r of rows) {
    const ids = idsOf(r);
    if (!cx.keep(ids)) continue;
    const on = ids.find((id) => listed.has(id)) ?? ids[0] ?? '';
    const ent = entityRef(on);
    cands.push({ line: changeLine(r, ids, cx), ids, group: { key: on, label: ent.name, entity: ent }, kind: r.kind, importance: r.importance, t: tOf(r.at, r.created_at) });
    keys.add(r.key); if (r.grp) grps.add(r.grp);
  }
  const sec = assemble('lists', cands, caps);
  const notes: string[] = [];
  if (left) notes.push(`Your lists name ${num(mine.length + left)} entities; the first ${num(MAX_ENTITIES)} are read: watchlists first, then open positions, then notes, newest note first.`);
  if (full) notes.push(`Its counts cover the newest ${num(LIMITS.lists)} changes of the period.`);
  if (notes.length) sec.notes = notes;
  if (!sec.total) sec.empty = `Nothing new on your ${num(mine.length)} ${mine.length === 1 ? 'entity' : 'entities'}${cx.scope} since ${cx.fromWords}.`;
  return { sec, keys, grps };
}

// ───────────────────────── (c) The world ─────────────────────────
/** The world: conflict changes at any grade, sanctions and tariff actions from 5, anything else from 6. */
const WORLD_FROM = { sanctions: 5, other: 6 } as const;
function worldSection(cx: Ctx, caps: Caps, heldKeys: Set<string>, heldGrps: Set<string>): TodaySection {
  const { rows, full } = readFeed(cx.period, cx.userId, `f.kind NOT IN (${qs(ELSEWHERE)}) AND f.key NOT LIKE 'upcoming:%'
    AND (f.kind = 'conflict' OR (f.kind IN ('sanctions', 'tariff') AND f.importance >= ?) OR f.importance >= ?)`, [...ELSEWHERE, WORLD_FROM.sanctions, WORLD_FROM.other], LIMITS.world);
  const cands: Cand[] = [];
  let held = 0;
  for (const r of rows) {
    const ids = idsOf(r);
    if (!cx.keep(ids)) continue;
    if (heldKeys.has(r.key) || (r.grp && heldGrps.has(r.grp))) { held++; continue; } // already under On your lists
    const firstKnown = ids.find((id) => getEntity(id)); const ent = firstKnown ? entityRef(firstKnown) : undefined; const label = kindLabel(r.kind);
    cands.push({ line: changeLine(r, ids, cx), ids, group: { key: `${r.kind}|${firstKnown ?? ''}`, label: ent ? `${label} · ${ent.name}` : label, ...(ent ? { entity: ent } : {}) },
      kind: r.kind, importance: r.importance, t: tOf(r.at, r.created_at), ename: ent?.name ?? '' });
  }
  const sec = assemble('world', cands, caps);
  if (full) sec.notes = [`Its counts cover the newest ${num(LIMITS.world)} changes of the period.`];
  // Empty, it names its thresholds; when what it would show is all under On your lists, it says so
  // instead of "no conflict change", which those lines belie.
  if (!sec.total) sec.empty = held
    ? `Nothing${cx.scope} since ${cx.fromWords} that is not already under On your lists: no other conflict change, no other sanctions or tariff action graded ${WORLD_FROM.sanctions} or more, and nothing else graded ${WORLD_FROM.other} or more.`
    : `Nothing${cx.scope} since ${cx.fromWords}: no conflict change, no sanctions or tariff action graded ${WORLD_FROM.sanctions} or more, and nothing else graded ${WORLD_FROM.other} or more.`;
  return sec;
}

// ───────────────────────── (d) Markets ─────────────────────────
function marketsSection(cx: Ctx, caps: Caps, mine: string[]): TodaySection {
  // Only the moves the market jobs recorded: no board, quote or cache is read on a page view.
  const { rows, full } = readFeed(cx.period, cx.userId, `f.kind IN (${qs(MARKET_KINDS)})`, [...MARKET_KINDS], LIMITS.markets);
  const listed = new Set(mine); const countries = new Set(mine.filter((id) => id.startsWith('country:')));
  const cands: Cand[] = [];
  for (const r of rows) {
    const ids = idsOf(r);
    if (!cx.keep(ids)) continue;
    const isMine = ids.some((id) => listed.has(id) || (countries.size > 0 && countries.has(countryOf(id) ?? '')));
    cands.push({ line: changeLine(r, ids, cx), ids, group: { key: r.kind, label: kindLabel(r.kind) }, kind: r.kind, importance: r.importance, t: tOf(r.at, r.created_at), mine: isMine, magnitude: r.magnitude ?? 0 });
  }
  const sec = assemble('markets', cands, caps);
  if (full) sec.notes = [`Its counts cover the newest ${num(LIMITS.markets)} moves of the period.`];
  if (!sec.total) sec.empty = `No price, currency, 10-year-yield or policy-rate move past its threshold${cx.scope} since ${cx.fromWords}.`;
  return sec;
}

// ───────────────────────── (e) Data warnings ─────────────────────────
/** The Data page's order of job states (DataPage.tsx JOB_STATE): 4 or less needs attention. */
const STATE_RANK: Record<JobStatus['state'], number> = { overdue: 0, failed: 1, frozen: 2, retrying: 3, 'stale copy': 4, running: 5, waiting: 6, ok: 7 };
/** After time off: the first job of the latest gap (other than the brief's own) whose catch-up run has
 *  not ended (catchUpLeft) and that is running or due. Only a job that has had a good run counts: one
 *  that never worked would hold every brief for the whole wait, and a job whose catch-up run already
 *  failed is not waited for again while its retry runs. */
export function othersCatchingUp(t: number): JobStatus | undefined {
  const g = gaps()[0];
  if (!g || g.caughtUpAt) return undefined;
  const left = new Set(catchUpLeft());
  return jobsStatus().find((j) => left.has(j.id) && j.id !== 'today-digest' && !!j.lastOkAt && (j.running || (!!j.nextAt && Date.parse(j.nextAt) <= t)));
}
const GAP_WORDS = { 'not running': 'The terminal was not running', asleep: 'The computer was asleep', stalled: 'The terminal stalled' } as const;
function dataSection(cx: Ctx, caps: Caps): TodaySection {
  const cands: Cand[] = [];
  const push = (line: TodayLine, order: number) => cands.push({ line, ids: [], group: { key: 'data', label: '' }, kind: line.kind, importance: line.importance ?? 0, t: tOf(line.at), order });
  // 1. Jobs in a state the Data page puts first: overdue, failed, frozen, retrying, stale copy.
  const jobs = jobsStatus().filter((j) => STATE_RANK[j.state] <= 4)
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const listed = new Set(jobs.map((j) => j.id));
  jobs.forEach((j, i) => {
    const why = j.state === 'failed' || j.state === 'retrying' ? j.lastError : j.detail;
    const at = j.overdueSince ?? j.frozenSince ?? j.lastErrorAt ?? j.lastRunAt ?? cx.period.to;
    const first = j.sourceIds[0];
    const line: TodayLine = {
      key: `job:${j.id}`, text: `${j.label}: ${j.state}${why ? ` — ${why}` : ''}`, kind: 'job', kindLabel: 'Source states', at, recordedAt: j.lastRunAt ?? iso(cx.t),
      when: whenText(at, cx.zone, cx.today), sourceId: first ?? 'terminal-audit',
      source: first ? `${sourceName(first)}${j.sourceIds.length > 1 ? ` and ${j.sourceIds.length - 1} more` : ''}` : sourceName('terminal-audit'),
      ...(first ? linkOf(undefined, first) : { url: '/data', urlIs: 'item' as const }), entities: [],
    };
    push(line, i);
  });
  // 2. The terminal's own time off in the period, newest first as gaps() gives it. Built apart from
  // the capped list and put first after the cap: a brief whose sources all fail still says it.
  const recent = gaps(); const latest = recent[0];
  const off: TodayLine[] = recent.filter((g) => g.to > cx.period.from && g.from < cx.period.to).map((g) => {
    const end = g.caughtUpAt ? `; caught up at ${utcWords(g.caughtUpAt, g.to)} UTC` : g === latest && othersCatchingUp(cx.t) ? '; catching up' : '';
    return { key: `gap:${g.from}`, text: `${GAP_WORDS[g.kind]} from ${utcWords(g.from)} to ${utcWords(g.to, g.from)} UTC${end}`, kind: 'gap', kindLabel: 'Time off',
      at: g.from, recordedAt: g.to, when: whenText(g.from, cx.zone, cx.today), sourceId: 'terminal-audit', source: sourceName('terminal-audit'), url: '/data', urlIs: 'item', entities: [] };
  });
  // 3. The reader's own delivery notices; 4. public notices graded 5 or more whose job is not
  // already listed above (the scheduler's keys are source:<state>:<job id>:<since>).
  const { rows } = readFeed(cx.period, cx.userId, `f.kind IN (${qs(DATA_KINDS)})`, [...DATA_KINDS], LIMITS.data);
  let own = 0, pub = 0;
  for (const r of rows) {
    if (r.owner) { if (r.owner === cx.userId) push(changeLine(r, idsOf(r), cx), 2000 + own++); continue; }
    if (r.importance < 5) continue;
    const job = /^source:[a-z-]+:([a-z0-9-]+):/.exec(r.key)?.[1];
    if (job && listed.has(job)) continue;
    push(changeLine(r, idsOf(r), cx), 3000 + pub++);
  }
  const sec = assemble('data', cands, caps);
  // One list, no groups: what the cap leaves out is the section's (time off is never left out).
  for (const g of sec.groups) { sec.more += g.more; g.more = 0; }
  if (off.length) {
    let one = sec.groups[0];
    if (!one) sec.groups.push((one = { key: 'data', label: '', lines: [], more: 0 }));
    one.lines.unshift(...off); sec.total += off.length; sec.shown += off.length;
  }
  if (!sec.total) sec.empty = 'No source needs attention now.';
  return sec;
}

// ───────────────────────── Notes on the period ─────────────────────────
const CHANGE_FEED_DAYS = 120;
/** What the period cannot hold, said from facts: sources tracked here only since after its start,
 *  sources not read yet, and the change feed's 120 days. */
function periodNotes(cx: Ctx): string[] {
  const notes: string[] = [];
  const jobs = jobsStatus().filter((j) => j.sourceIds.length);
  const at = (s: string) => periodWords(Date.parse(s), cx.zone, cx.today);
  const later = jobs.filter((j) => j.trackedSince && j.trackedSince > cx.period.from)
    .sort((a, b) => a.trackedSince!.localeCompare(b.trackedSince!) || a.label.localeCompare(b.label));
  if (later.length >= 5) {
    const first = at(later[0].trackedSince!), last = at(later.at(-1)!.trackedSince!);
    notes.push(`Tracked here only since after ${cx.fromWords}: ${later.length} sources, ${first === last ? `all from ${first}` : `between ${first} and ${last}`}; each source records changes from its first good reading.`);
  }
  else if (later.length) notes.push(`Tracked here only since after ${cx.fromWords}: ${later.map((j) => `${j.label} from ${at(j.trackedSince!)}`).join(', ')}; each source records changes from its first good reading.`);
  const unread = jobs.filter((j) => !j.lastOkAt).sort((a, b) => a.label.localeCompare(b.label));
  if (unread.length) notes.push(`Not read yet: ${unread.slice(0, 5).map((j) => j.label).join(', ')}${unread.length > 5 ? ` and ${unread.length - 5} more` : ''}. Their changes are recorded from their first good reading.`);
  if (Date.parse(cx.period.from) < cx.t - CHANGE_FEED_DAYS * DAY) notes.push(`The change feed keeps ${CHANGE_FEED_DAYS} days: changes before ${dayWords(localDate(cx.t - CHANGE_FEED_DAYS * DAY, cx.zone), true)} are no longer held.`);
  return notes;
}

// ───────────────────────── The builder ─────────────────────────
export interface BuildOptions {
  period: { from: string; to: string }; edition?: Edition; place?: string;
  /** PAGE_CAPS for the page, DIGEST_CAPS for the brief. */ caps?: Record<SectionId, Caps>;
  /** One section shown in full (up to ALL_LINES lines). */ all?: SectionId; now?: number;
}
/** The page and the brief: the five sections for one reader (none: signed out) and period. */
export function buildToday(reader: { userId?: string | null; zone?: string | null }, o: BuildOptions): TodayBuild {
  const t = o.now ?? Date.now(); const zone = validZone(reader.zone) ?? 'UTC';
  const today = localDate(t, zone); const tomorrow = addDays(today, 1);
  const edition: Edition = o.edition && EDITION_IDS.has(o.edition) ? o.edition : 'world';
  const place = o.place && PLACE_TYPES.has(getEntity(o.place)?.type || '') ? o.place : undefined;
  const keep = place ? placeFilter(place) : edition === 'world' ? () => true : (ids: string[]) => ids.some((id) => editionsOf(id).has(edition));
  const scope = place ? ` about ${getEntity(place)?.name ?? place}` : edition === 'world' ? '' : ` in the ${EDITIONS.find((e) => e.id === edition)!.label} edition`;
  const userId = reader.userId || undefined;
  const cx: Ctx = { t, zone, today, tomorrow, userId, period: o.period, edition, place, keep, scope, fromWords: periodWords(Date.parse(o.period.from), zone, today) };
  const caps = { ...(o.caps ?? PAGE_CAPS), ...(o.all ? { [o.all]: { lines: ALL_LINES } } : {}) } as Record<SectionId, Caps>;
  const { ids: mine, left } = userId ? readerEntities(userId) : { ids: [] as string[], left: 0 };
  const lists = listsSection(cx, caps.lists, mine, left);
  const sections = [dueSection(cx, caps.due), lists.sec, worldSection(cx, caps.world, lists.keys, lists.grps), marketsSection(cx, caps.markets, mine), dataSection(cx, caps.data)];
  const used = [...new Set(sections.flatMap((s) => s.groups.flatMap((g) => g.lines.map((l) => l.sourceId))).filter(Boolean))];
  const sourceRefs = used.map((id): SourceRef => { const s = sources.get(id); return s ? { id, name: s.name, ...(s.publisher ? { publisher: s.publisher } : {}), ...(s.license ? { license: s.license } : {}), ...(s.url ? { url: s.url } : {}) } : { id, name: id }; });
  return {
    generatedAt: iso(t), zone, localDate: today, tomorrow, period: o.period, edition, ...(place ? { place: entityRef(place) } : {}),
    sections, notes: periodNotes(cx), sources: sourceRefs,
  };
}

// ───────────────────────── The rule that delivers the brief ─────────────────────────
/** Every reader is given this rule once (as alerts.ts gives DEFAULT_RULE): it hears the reader's own
 *  briefs and nothing else. It is an ordinary rule: a phone or chat destination is added on the
 *  Alerts page, and pausing or deleting it turns the brief off. */
export const BRIEF_RULE = { name: 'Daily brief', config: { kinds: ['brief'], anyOfKinds: true, minImportance: 1, browser: true, inside: true, webhook: null } as RuleConfig };
/** A brief's importance, on time or late: it is the reader's own scheduled message, not news, so a late
 *  one is not lowered (its head and detail say it is late), and a rule at the Alerts editor's default
 *  minimum (5) gets every brief. */
export const BRIEF_IMPORTANCE = 5;
/** The minimum importance a rule hears: its own, else the Alerts editor's default. */
const minOf = (c: RuleConfig) => c.minImportance ?? ALERT_DEFAULTS.minImportance;
/** A rule delivers the brief when it hears the kind 'brief' for anything at the brief's importance. */
export const deliversBrief = (c: RuleConfig) => !!c.anyOfKinds && (c.kinds || []).includes('brief') && minOf(c) <= BRIEF_IMPORTANCE;
export const briefRuleKv = (userId: string) => `today:rule:${userId}`;
export function createBriefRule(userId: string, t = Date.now()) {
  const id = uid(); const ts = iso(t);
  run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, userId, BRIEF_RULE.name, JSON.stringify(BRIEF_RULE.config), 1, ts, ts);
  kvSet(briefRuleKv(userId), { ruleId: id, at: ts });
  invalidateRules();
  return id;
}
/** The reader's rules that hear the kind 'brief' for anything, each with the minimum importance it hears
 *  and whether that lets the brief through (`delivers`): a rule set above 5 hears briefs but gets none. */
export function briefRules(userId: string) {
  return all<{ id: string; name: string; config: string; enabled: number; updated_at: string }>('SELECT id, name, config, enabled, updated_at FROM alert_rules WHERE user_id = ? ORDER BY created_at', userId)
    .map((r) => ({ id: r.id, name: r.name, enabled: !!r.enabled, updatedAt: r.updated_at, config: J<RuleConfig>(r.config, {}) }))
    .filter((r) => !!r.config.anyOfKinds && (r.config.kinds || []).includes('brief'))
    .map((r) => ({ ...r, minImportance: minOf(r.config), delivers: deliversBrief(r.config) }));
}
/** The brief is on while one of those rules is enabled and delivers it. */
export const briefOn = (userId: string) => briefRules(userId).some((r) => r.enabled && r.delivers);
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return undefined; } };

/** The next brief's due instant for a reader: their time on local today, tomorrow or the day after,
 *  not sent yet and not before `schedule_from`. Today's, once its time has passed and until it is
 *  sent, is the one due now. */
export function nextBriefAt(r: Pick<ReaderRow, 'user_id' | 'time' | 'zone' | 'schedule_from'>, t: number): number | undefined {
  const zone = validZone(r.zone) ?? 'UTC'; const today = localDate(t, zone);
  const from = Date.parse(r.schedule_from || '') || t;
  const sent = get<{ d: string | null }>('SELECT MAX(local_date) AS d FROM today_digests WHERE user_id = ?', r.user_id)?.d;
  for (const d of [today, addDays(today, 1), addDays(today, 2)]) {
    if (sent && sent >= d) continue;
    const at = dueInstant(d, r.time, zone);
    if (at >= from && (at > t || d === today)) return at;
  }
  return undefined;
}

// ───────────────────────── Visits and settings ─────────────────────────
/** A page reports that the reader is looking (on opening, when the tab is shown again, and every 10
 *  minutes while it is): the first visit covers the 24 hours before it; a report more than 30
 *  minutes after the last one starts a new visit, covering everything since the previous one ended. */
export function markVisit(userId: string, t: number): { since: string; basis: 'first-visit' | 'visit' } {
  const r = ensureReader(userId, t);
  let since = r.visit_from, basis: 'first-visit' | 'visit' = r.visit_basis ?? 'visit';
  if (!r.visit_seen_at || !since) { since = iso(t - DAY); basis = 'first-visit'; }
  else if (t - Date.parse(r.visit_seen_at) > 30 * MIN) { since = r.visit_seen_at; basis = 'visit'; }
  run('UPDATE today_readers SET visit_from = ?, visit_seen_at = ?, visit_basis = ?, updated_at = ? WHERE user_id = ?', since, iso(t), basis, iso(t), userId);
  return { since, basis };
}
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULTS = { time: '07:00', zone: null as string | null, zone_from: null as ReaderRow['zone_from'], edition: 'world' as Edition };
function settingsOf(userId: string, t: number) {
  const r = readerRow(userId); const on = briefOn(userId);
  const row = r ?? { ...DEFAULTS, user_id: userId, schedule_from: iso(t) };
  const next = on ? nextBriefAt(row, t) : undefined;
  return { time: row.time, zone: row.zone, zoneFrom: row.zone_from, edition: row.edition, on, ...(next !== undefined ? { nextAt: iso(next) } : {}) };
}
/** After the time, zone or edition changed: the brief job looks again within a second. */
const rescheduled = () => runJobSoon('today-digest', 1000);
const ZONE_NOTE = 'Times in UTC: your time zone is not known yet. It is taken from this browser when you sign in, or choose one below.';
/** Signed out there is no zone picker on the page (it is in the signed-in brief panel): the note promises none. */
const ZONE_NOTE_SIGNED_OUT = 'Times in UTC: the time zone of this browser is not known. Sign in to choose one.';

// ───────────────────────── The daily brief ─────────────────────────
// The job today-digest looks every 5 minutes and at each reader's due time. Whether a brief is due
// is read from the database alone (the reader's row, their rules and the briefs sent), so a restart,
// a crash or a second look never sends one twice. One brief per reader and local date, at most.
const EVERY = 5 * MIN;
/** The longest a due brief waits for the calendar's first build and the other jobs' catch-up. */
const WAIT_MAX = 10 * MIN;
/** Briefs older than this are pruned (each reader's latest stays: the next one starts from it). */
const KEEP_DAYS = 120;
/** For the checks: queueing a brief throws in runs before this instant. */
let failQueueBefore: number | undefined;
/** What the briefs due waited for: each job waited for and since when, in the order the waits began
 *  (words only: it never decides a send). */
interface Wait { id: string; what: string; from: number }
let waits: Wait[] = [];

/** Give each reader (or one) the rule "Daily brief" once, as alerts.ts ensureDefaultRules gives its
 *  rule: a rule the reader deleted stays deleted, and their brief is then off. */
export function ensureBriefRules(userId?: string, t = Date.now()) {
  const users = all<{ id: string }>(`SELECT u.id FROM users u WHERE ${userId ? 'u.id = ? AND ' : ''}NOT EXISTS (SELECT 1 FROM kv WHERE kv.k = 'today:rule:' || u.id)`, ...(userId ? [userId] : []));
  for (const u of users) createBriefRule(u.id, t);
  return users.length;
}

type Schedule = Pick<ReaderRow, 'user_id' | 'time' | 'zone' | 'schedule_from'>;
const lastSent = (userId: string) => get<{ d: string | null }>('SELECT MAX(local_date) AS d FROM today_digests WHERE user_id = ?', userId)?.d ?? undefined;
export interface DueBrief { date: string; at: number; skipped: string[] }
/** The brief due now for a reader, if any: the latest local date whose time has come (today's, else
 *  yesterday's), unless that time is before `schedule_from` or a brief for that date or a later one was
 *  sent (so a zone change never sends an earlier date after a later one). The dates between the
 *  previous brief and this one whose time came after `schedule_from` were missed: named, never sent. */
export function dueNow(r: Schedule, t: number): DueBrief | undefined {
  const zone = validZone(r.zone) ?? 'UTC';
  let date = localDate(t, zone), at = dueInstant(date, r.time, zone);
  if (at > t) { date = addDays(date, -1); at = dueInstant(date, r.time, zone); }
  const from = Date.parse(r.schedule_from);
  if (!(at >= from)) return undefined;
  const last = lastSent(r.user_id);
  if (last && last >= date) return undefined;
  const skipped: string[] = []; let after = false;
  for (let d = last ? addDays(last, 1) : localDate(from, zone); d < date; d = addDays(d, 1)) {
    after ||= dueInstant(d, r.time, zone) >= from; // and every later date's time is later still
    if (after) skipped.push(d);
  }
  return { date, at, skipped };
}
/** The next due instant after `t` for a reader: their time on local today, tomorrow or the day after,
 *  not sent yet and not before `schedule_from`. */
export function nextDue(r: Schedule, t: number): number | undefined {
  const zone = validZone(r.zone) ?? 'UTC'; const today = localDate(t, zone);
  const from = Date.parse(r.schedule_from); const last = lastSent(r.user_id);
  for (const d of [today, addDays(today, 1), addDays(today, 2)]) {
    if (last && last >= d) continue;
    const at = dueInstant(d, r.time, zone);
    if (at > t && at >= from) return at;
  }
  return undefined;
}
/** What a due brief waits for, if anything: the calendar's first build since the start (without it Due
 *  would miss every item), then a job that fell due during the latest time off, has worked before and
 *  has not ended its catch-up run (what it finds belongs in the brief: othersCatchingUp). `id` and
 *  `label` name the job waited for (the run's waitingOn),
 *  `of` what of that job (after the scheduler's "Waiting for <label>: "), `what` the words of the brief. */
function waitFor(t: number): { id: string; label: string; of: string; what: string } | undefined {
  if (!calendarReady()) return { id: 'calendar', label: 'Economic and IGO calendar', of: 'its first build since the start', what: "the calendar's first build since the start" };
  const j = othersCatchingUp(t);
  return j ? { id: j.id, label: j.label, of: 'its catch-up after the time off', what: `${j.label} to catch up after the time off` } : undefined;
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
/** '28 and 29 Mar', '30 and 31 Mar and 1 Apr' (with the year when it is not `today`'s). */
function datesWords(dates: string[], today: string) {
  const months: { ym: string; days: string[] }[] = [];
  for (const d of dates) {
    const m = months.at(-1); const day = String(Number(d.slice(8, 10)));
    if (m?.ym === d.slice(0, 7)) m.days.push(day); else months.push({ ym: d.slice(0, 7), days: [day] });
  }
  return andList(months.map((m) => `${andList(m.days)} ${MONTHS[Number(m.ym.slice(5, 7)) - 1]}${m.ym.slice(0, 4) !== today.slice(0, 4) ? ` ${m.ym.slice(0, 4)}` : ''}`));
}
const NAMED_DATES = 7;
const utcMinute = (ms: number) => `${iso(ms).slice(0, 16).replace('T', ' ')} UTC`;
const WAITS_NAMED = 3;
/** The waits in the order they began, each with its own time, three named at most: "for A from 07:30
 *  UTC", "for A from 07:30 UTC and for B from 07:33 UTC", "for A …, for B … and for C …", and beyond
 *  three "…, for C from 07:35 UTC and for 2 other jobs from 07:36 UTC" (the fourth wait's time). `at`
 *  words a time: "07:30 UTC" in the head, "2027-03-27 07:30 UTC" in the detail. */
function waitWords(ws: Wait[], at: (ms: number) => string): string {
  const named = ws.slice(0, WAITS_NAMED).map((w) => `for ${w.what} from ${at(w.from)}`);
  const rest = ws.length - named.length;
  return andList(rest ? [...named, `for ${rest} other job${rest === 1 ? '' : 's'} from ${at(ws[WAITS_NAMED].from)}`] : named);
}
interface Late { since: number; why: LateWhy }
/** Why a brief went late: the time off around its due time, or that the job could not queue it. */
function lateWords(dueAt: number, late: Late, t: number): string {
  const list = waits.length ? waitWords(waits, (ms) => `${utcWords(ms, t)} UTC`) : '';
  if (late.why.why !== 'unread') {
    const near = gaps().filter((g) => Date.parse(g.to) > late.since && Date.parse(g.from) < t);
    const g = near.find((x) => Date.parse(x.from) <= dueAt && dueAt <= Date.parse(x.to)) ?? near[0];
    if (g) return `${GAP_WORDS[g.kind]} from ${utcWords(g.from)} to ${utcWords(g.to, g.from)} UTC.${list ? ` It then waited ${list}.` : ''}`;
  }
  return list ? `It waited ${list}.` : `It could not be queued since ${utcWords(dueAt, t)} UTC.`;
}
const shownIn = (s: TodaySection) => s.groups.reduce((n, g) => n + g.lines.length, 0);
const bodyLine = (l: TodayLine, group: string): BodyLine => ({
  text: l.text, source: l.source, sourceId: l.sourceId, at: l.at, when: l.when, ...(l.recordedAt ? { recordedAt: l.recordedAt } : {}),
  ...(l.url ? { url: l.url } : {}), ...(group ? { group } : {}),
});
/** One reader's brief: the five sections built as the page builds them (with the brief's caps), the
 *  message stored for deliveries, and its change (owned by the reader, so only their rules hear it). */
function assembleBrief(r: ReaderRow, d: DueBrief, t: number, period: { from: string; to: string }, late?: Late): { body: MessageBody; change: Change; lines: number } {
  const zone = validZone(r.zone) ?? 'UTC';
  const b = buildToday({ userId: r.user_id, zone }, { period, edition: r.edition, caps: DIGEST_CAPS, now: t });
  const lines = b.sections.reduce((n, s) => n + shownIn(s), 0);
  const title = `Daily brief, ${dayWords(d.date, true)}: ${lines ? `${num(lines)} line${lines === 1 ? '' : 's'}` : 'nothing new'}`;
  const fromWords = periodWords(Date.parse(period.from), zone, b.localDate);
  const head = [`Times in ${zone}. Changes since ${fromWords}.`];
  if (late) head.push(`Sent late: due ${periodWords(d.at, zone, b.localDate)}, sent ${b.localDate === d.date ? wall(t, zone).slice(11) : periodWords(t, zone, b.localDate)}. ${lateWords(d.at, late, t)}`);
  if (d.skipped.length) {
    const named = d.skipped.slice(0, NAMED_DATES); const rest = d.skipped.length - named.length; const one = d.skipped.length === 1;
    head.push(`The brief${one ? '' : 's'} due on ${datesWords(named, b.localDate)}${rest ? `, and on ${rest} more day${rest === 1 ? '' : 's'},` : ''} ${one ? 'was' : 'were'} not sent; this one covers everything since ${fromWords}.`);
  }
  if (r.edition !== 'world') { const e = EDITIONS.find((x) => x.id === r.edition); if (e) head.push(`${e.label} edition: ${e.about}`); }
  const body: MessageBody = {
    title, head,
    sections: b.sections.map((s) => {
      // Several times off: fitting to ntfy or Discord keeps every one (it keeps a section's first line only).
      const off = s.id === 'data' ? s.groups.reduce((n, g) => n + g.lines.filter((l) => l.key.startsWith('gap:')).length, 0) : 0;
      return { title: s.title, lines: s.groups.flatMap((g) => g.lines.map((l) => bodyLine(l, g.label))), more: s.more + s.groups.reduce((n, g) => n + g.more, 0), ...(s.empty ? { empty: s.empty } : {}), ...(off > 1 ? { keep: off } : {}) };
    }),
    notes: [...b.notes, ...b.sections.flatMap((s) => (s.notes ?? []).map((n) => `${s.title}: ${n.charAt(0).toLowerCase()}${n.slice(1)}`))],
    sources: b.sources.map((s) => ({ id: s.id, name: s.name, ...(s.publisher ? { publisher: s.publisher } : {}), ...(s.license ? { license: s.license } : {}) })),
    open: `/today?brief=${d.date}`,
  };
  const minute = (s: string) => s.slice(0, 16).replace('T', ' ');
  const base: Change = {
    key: `today:${r.user_id}:${d.date}`, kind: 'brief', owner: r.user_id, entityIds: [], title,
    detail: `${b.sections.map((s) => `${s.title} ${shownIn(s)}`).join(' · ')}. Period ${minute(period.from)} to ${minute(period.to)} UTC; times in ${zone}. Importance ${BRIEF_IMPORTANCE}: the daily brief this reader set up.`,
    url: `${publicUrl() ?? ''}/today?brief=${d.date}`, sourceId: 'terminal-brief', quality: 'live', importance: BRIEF_IMPORTANCE, at: iso(d.at),
  };
  // A late brief keeps importance 5 (BRIEF_IMPORTANCE): the head and the detail say it is late, and a
  // rule at the editor's default minimum must still get it. Late after time off: the shared note
  // (lateChange at floor 5, so it adds no "Importance lowered"). Late because the job waited (for the
  // calendar, or for the other jobs' catch-up) or could not queue it: no source went unread, so TODAY
  // says which, as the head does.
  const offLate = late && late.why.why !== 'unread' ? lateChange(base, late.since, late.why, BRIEF_IMPORTANCE) : undefined;
  const why = waits.length ? `waited ${waitWords(waits, utcMinute)}` : `could not queue it since ${utcMinute(d.at)}`;
  const change = !late ? base : offLate ?? { ...base, detail: `${base.detail} Sent late: the daily-brief job ${why}.` };
  return { body, change, lines };
}
/** Why a brief is late. whyLate answers for a source read every interval: 'unread' once the terminal
 *  ran more than an interval and 10 minutes of the time since. A brief has a due instant: when the
 *  terminal was off or asleep at that instant, that is why, even when the run before the stop and the
 *  waits after the start (up to 10 minutes) make the running time longer. */
function briefWhy(dueAt: number, why: LateWhy): LateWhy {
  if (why.why !== 'unread') return why;
  const g = gaps().find((x) => Date.parse(x.from) <= dueAt && dueAt <= Date.parse(x.to));
  return g ? { why: g.kind === 'asleep' ? 'asleep' : 'not running', offMs: why.offMs } : why;
}
/** Queue one reader's brief, in one transaction: the row that says it was sent, its message and its
 *  change commit together or not at all. Undefined when that date was already sent. */
function sendBrief(r: ReaderRow, d: DueBrief, ctx: JobContext, lateSince: number | undefined): { late: boolean } | undefined {
  const t = ctx.now; const zone = validZone(r.zone) ?? 'UTC';
  // Late: the job missed a whole interval (lateSinceOf) and so did this brief. Never ctx.gapMs > 0,
  // which a run a moment after its due time also has.
  const late: Late | undefined = lateSince !== undefined && d.at <= t - EVERY ? { since: lateSince, why: briefWhy(d.at, ctx.behind ?? whyLate(lateSince, t, EVERY)) } : undefined;
  return tx(() => {
    const prev = get<{ period_to: string }>('SELECT period_to FROM today_digests WHERE user_id = ? ORDER BY local_date DESC LIMIT 1', r.user_id);
    // From the previous brief's end, so periods follow each other with no gap and no overlap; a first
    // brief covers the 24 hours before the first date it stands for.
    const firstDue = d.skipped.length ? dueInstant(d.skipped[0], r.time, zone) : d.at;
    const period = { from: prev?.period_to ?? iso(firstDue - DAY), to: iso(t) };
    const key = `today:${r.user_id}:${d.date}`;
    const added = run(`INSERT OR IGNORE INTO today_digests (user_id, local_date, due_at, zone, time, edition, period_from, period_to, change_key, queued_at, late_since, late_why, lines, skipped)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?)`, r.user_id, d.date, iso(d.at), zone, r.time, r.edition, period.from, period.to, key, iso(t),
      late ? iso(late.since) : null, late ? late.why.why : null, d.skipped.length ? JSON.stringify(d.skipped) : null);
    if (!added.changes) return undefined;
    const { body, change, lines } = assembleBrief(r, d, t, period, late);
    if (failQueueBefore !== undefined && t < failQueueBefore) throw new Error('offline check: queueing made to fail');
    queueDigest(change, body);
    run('UPDATE today_digests SET lines = ? WHERE user_id = ? AND local_date = ?', lines, r.user_id, d.date);
    return { late: !!late };
  });
}
/** Once a day: briefs older than 120 days go (a date that old is never due again), except each
 *  reader's latest. */
function pruneBriefs(t: number) {
  if (t - kvGet<number>('today:housekeeping-at', 0) < DAY) return;
  kvSet('today:housekeeping-at', t);
  run('DELETE FROM today_digests WHERE local_date < ? AND local_date < (SELECT MAX(d.local_date) FROM today_digests d WHERE d.user_id = today_digests.user_id)', iso(t - KEEP_DAYS * DAY).slice(0, 10));
}
async function runDigests(ctx: JobContext): Promise<JobResult> {
  const t = ctx.now; const s = (n: number) => (n === 1 ? '' : 's');
  ensureBriefRules(undefined, t);
  pruneBriefs(t);
  // Every account has a reader row; a new one is due nothing before now.
  for (const u of all<{ id: string }>('SELECT u.id FROM users u LEFT JOIN today_readers r ON r.user_id = u.id WHERE r.user_id IS NULL')) ensureReader(u.id, t);
  // On while one of the reader's enabled rules delivers the brief (hears the kind 'brief' for anything
  // at importance 5: deliversBrief); on since the latest change to those rules (the Alerts routes stamp
  // a resume, a new rule or a lowered minimum with updated_at). A rule set above 5 delivers nothing:
  // with no other, the brief is off and none is queued or kept.
  const onSince = new Map<string, string>();
  for (const x of all<{ user_id: string; config: string; updated_at: string }>('SELECT user_id, config, updated_at FROM alert_rules WHERE enabled = 1')) {
    if (deliversBrief(J<RuleConfig>(x.config, {})) && !(x.updated_at <= (onSince.get(x.user_id) ?? ''))) onSince.set(x.user_id, x.updated_at);
  }
  const readers: ReaderRow[] = [];
  for (const r of all<ReaderRow>('SELECT * FROM today_readers ORDER BY user_id')) {
    const since = onSince.get(r.user_id); const isOn = since !== undefined;
    if (isOn !== !!r.brief_on) {
      // Turned back on: from when the reader turned it on (this job looks every 5 minutes, so not
      // from its own look), never later than now. A brief whose time passed while it was off is not
      // sent; one due after the reader resumed it is, late after time off like any other.
      if (isOn) r.schedule_from = iso(Math.min(t, Date.parse(since) || t));
      run('UPDATE today_readers SET brief_on = ?, schedule_from = ?, updated_at = ? WHERE user_id = ?', isOn ? 1 : 0, r.schedule_from, iso(t), r.user_id);
    }
    if (isOn) readers.push(r);
  }
  const due = readers.flatMap((r) => { const d = dueNow(r, t); return d ? [{ r, d }] : []; });
  const wait = waitFor(t);
  if (wait) calendarWait.mark(t); else calendarWait.clear();
  const since = calendarWait.since();
  if (wait && due.length && since !== undefined && t - since < WAIT_MAX) {
    if (!waits.some((w) => w.id === wait.id)) waits.push({ id: wait.id, what: wait.what, from: t });
    // A wait (JobResult.waitingOn): neither fresh nor failed, so the Data page shows 'waiting' and the
    // last fresh run stays (the late rule measures from it), as do its counts. The scheduler words
    // "Waiting for <label>: " and runs this job again within a second of that job's run ending, or in a
    // minute at the latest.
    return { waitingOn: { id: wait.id, label: wait.label }, detail: `${wait.of}; ${due.length} brief${s(due.length)} due, sent by ${utcWords(since + WAIT_MAX)} UTC at the latest`, nextInMs: MIN };
  }
  const lateSince = lateSinceOf(ctx, EVERY);
  let queued = 0, late = 0, failed = 0, firstError = '';
  for (const { r, d } of due) {
    try { const sent = sendBrief(r, d, ctx, lateSince); if (sent) { queued++; if (sent.late) late++; } }
    catch (e: any) { if (!failed++) firstError = String(e?.message || e).slice(0, 200); }
  }
  if (!failed) waits = [];
  // Deliveries within seconds rather than at the next minute.
  if (queued) runJobSoon('alert-delivery', 1000);
  let next: number | undefined;
  for (const r of readers) { const at = nextDue(r, t); if (at !== undefined && (next === undefined || at < next)) next = at; }
  // Numbers only: never a reader's id, address, zone or time.
  return {
    detail: `${queued} brief${s(queued)} queued (${late} late) for ${readers.length} reader${s(readers.length)} with a brief on${failed ? `; ${failed} could not be queued: ${firstError}` : ''}`,
    recorded: queued, changed: queued > 0, counts: { readers: readers.length, queued, late, failed },
    fresh: failed === 0, ...(failed ? { nextInMs: MIN } : next !== undefined ? { nextInMs: Math.max(1000, next - t) } : {}),
  };
}
/** The job, registered at import as alerts.ts registers 'alert-delivery' (a second registration is
 *  ignored). */
export function startToday() {
  registerJob({ id: 'today-digest', label: 'Daily briefs (TODAY)', group: 'delivery', everyMs: EVERY, firstDelayMs: 45_000, light: true, sourceIds: [],
    rhythm: 'once a day for each reader, at the local time they chose; checked every 5 minutes and at each due time', run: runDigests });
}
startToday();

// ───────────────────────── Routes ─────────────────────────
/** A stored brief's message, as the brief job keeps it with its change (none before it has). */
let storedBody: (changeKey: string) => unknown = (key) => bodyOf(key) ?? null;
/** GET /api/today (signed in or out), the visit and zone reports (signed in, outside the private
 *  router so a report does not tell every open view of the account to refetch), and the reader's
 *  settings, rule and briefs on the private router. */
export function registerTodayRoutes(api: Router, priv: Router) {
  api.get('/today', (req: AuthedRequest, res: Response) => {
    const t = Date.now(); const userId = req.userId; const q = req.query as Record<string, unknown>;
    const row = userId ? readerRow(userId) : undefined;
    const periodId = q.period === undefined || q.period === '' ? (userId ? 'visit' : '24h') : String(q.period);
    if (!['visit', '24h', '7d'].includes(periodId)) return res.status(400).json({ error: 'The period is one of visit, 24h or 7d.' });
    const edition = q.edition === undefined || q.edition === '' ? row?.edition ?? 'world' : String(q.edition);
    if (!EDITION_IDS.has(edition)) return res.status(400).json({ error: 'Unknown edition' });
    const place = q.place === undefined || q.place === '' ? undefined : String(q.place);
    if (place && !PLACE_TYPES.has(getEntity(place)?.type || '')) return res.status(400).json({ error: 'A place is a region, a country or an organization.' });
    const allQ = q.all === undefined || q.all === '' ? undefined : String(q.all);
    if (allQ && !SECTION_TITLE[allQ as SectionId]) return res.status(400).json({ error: 'Unknown section' });
    const zone = validZone(userId ? row?.zone : q.zone);
    let from: string, basis: string;
    if (periodId === 'visit' && userId) { from = row?.visit_from ?? iso(t - DAY); basis = row?.visit_from ? row.visit_basis ?? 'visit' : 'first-visit'; }
    else if (periodId === '7d') { from = iso(t - 7 * DAY); basis = '7d'; }
    else { from = iso(t - DAY); basis = '24h'; }
    const b = buildToday({ userId, zone }, { period: { from, to: iso(t) }, edition: edition as Edition, place, caps: PAGE_CAPS, all: allQ as SectionId | undefined, now: t });
    let brief: unknown;
    if (userId) {
      ensureBriefRules(userId, t); // as the Alerts pages give the default rule: a new reader sees the brief on
      const rules = briefRules(userId);
      const settings = settingsOf(userId, t);
      const last = get<any>('SELECT local_date, due_at, queued_at, late_since, lines FROM today_digests WHERE user_id = ? ORDER BY local_date DESC LIMIT 1', userId);
      brief = {
        on: settings.on, rules: rules.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, minImportance: r.minImportance, delivers: r.delivers, browser: r.config.browser !== false, ...(r.config.webhook?.url && hostOf(r.config.webhook.url) ? { dest: hostOf(r.config.webhook.url) } : {}) })),
        time: settings.time, zone: settings.zone, edition: settings.edition, ...(settings.nextAt ? { nextAt: settings.nextAt } : {}),
        ...(last ? { last: { date: last.local_date, dueAt: last.due_at, queuedAt: last.queued_at, late: !!last.late_since, lines: last.lines } } : {}),
      };
    }
    res.json({
      ...b, signedIn: !!userId, zoneKnown: !!zone, zoneFrom: row?.zone_from ?? null, period: { ...b.period, basis },
      editions: EDITIONS, editionNote: EDITION_NOTE, notes: [...(zone ? [] : [userId ? ZONE_NOTE : ZONE_NOTE_SIGNED_OUT]), ...b.notes], ...(brief ? { brief } : {}),
    });
  });
  api.post('/today/visit', requireUser, (req: AuthedRequest, res: Response) => { res.json(markVisit(req.userId!, Date.now())); });
  api.post('/today/zone', requireUser, (req: AuthedRequest, res: Response) => {
    const zone = validZone(req.body?.zone);
    if (!zone) return res.status(400).json({ error: 'Unknown time zone' });
    const t = Date.now(); const userId = req.userId!; const r = ensureReader(userId, t);
    // A zone the reader chose stays until they choose another; the browser's report never replaces it,
    // and another name for the zone already held (Europe/Kyiv for Europe/Kiev) is no change.
    if (r.zone_from === 'chosen' || sameZone(r.zone, zone)) return res.json({ zone: r.zone, zoneFrom: r.zone_from, changed: false });
    run("UPDATE today_readers SET zone = ?, zone_from = 'browser', schedule_from = ?, updated_at = ? WHERE user_id = ?", zone, iso(t), iso(t), userId);
    rescheduled();
    res.json({ zone, zoneFrom: 'browser', changed: true });
  });

  priv.get('/today/settings', (req: AuthedRequest, res: Response) => { const t = Date.now(); ensureBriefRules(req.userId!, t); res.json({ ...settingsOf(req.userId!, t), editions: EDITIONS }); });
  priv.put('/today/settings', (req: AuthedRequest, res: Response) => {
    const b = req.body || {}; const t = Date.now(); const userId = req.userId!;
    if (b.time !== undefined && !(typeof b.time === 'string' && TIME_RE.test(b.time))) return res.status(400).json({ error: 'The time is HH:MM, from 00:00 to 23:59.' });
    const zone = b.zone === undefined ? undefined : validZone(b.zone);
    if (b.zone !== undefined && !zone) return res.status(400).json({ error: 'Unknown time zone' });
    if (b.edition !== undefined && !EDITION_IDS.has(b.edition)) return res.status(400).json({ error: 'Unknown edition' });
    const r = ensureReader(userId, t);
    ensureBriefRules(userId, t); // as GET gives it: a new reader's first PUT answers with the brief on and its next time
    const time: string = b.time ?? r.time, z = zone ?? r.zone, edition: string = b.edition ?? r.edition;
    // A new time or zone starts the schedule afresh (no brief whose time has passed is sent); a new
    // edition, or another name for the same zone, does not, so it never cancels a brief that is due.
    const moved = time !== r.time || !sameZone(z, r.zone);
    run('UPDATE today_readers SET time = ?, zone = ?, zone_from = ?, edition = ?, schedule_from = ?, updated_at = ? WHERE user_id = ?',
      time, z, zone ? 'chosen' : r.zone_from, edition, moved ? iso(t) : r.schedule_from, iso(t), userId);
    rescheduled();
    res.json(settingsOf(userId, t));
  });
  // "Turn the daily brief back on": a rule that delivers it and is on answers as it is; a paused one that
  // would deliver it is resumed (the one "Daily brief" this reader was given, else the one changed last),
  // never doubled; with none, "Daily brief" is made again. Repeated calls change nothing more. A rule set
  // above importance 5 is left as the reader set it: it hears briefs but gets none.
  priv.post('/today/rule', (req: AuthedRequest, res: Response) => {
    const t = Date.now(); const userId = req.userId!;
    ensureReader(userId, t);
    const rules = briefRules(userId).filter((r) => r.delivers);
    const on = rules.find((r) => r.enabled);
    if (on) return res.json({ ruleId: on.id, made: false });
    const given = kvGet<{ ruleId?: string } | null>(briefRuleKv(userId), null)?.ruleId;
    const paused = rules.filter((r) => !r.enabled);
    const resume = paused.find((r) => r.id === given) ?? [...paused].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))[0];
    let ruleId: string;
    if (resume) {
      run('UPDATE alert_rules SET enabled = 1, updated_at = ? WHERE id = ? AND user_id = ?', iso(t), resume.id, userId);
      invalidateRules();
      ruleId = resume.id;
    } else ruleId = createBriefRule(userId, t);
    // Turned back on from now: a brief whose time has already passed is not sent.
    run('UPDATE today_readers SET brief_on = 1, schedule_from = ?, updated_at = ? WHERE user_id = ?', iso(t), iso(t), userId);
    rescheduled();
    if (resume) return res.json({ ruleId, made: false, resumed: true });
    res.status(201).json({ ruleId, made: true });
  });
  priv.get('/today/briefs', (req: AuthedRequest, res: Response) => {
    res.json(all<any>('SELECT local_date, due_at, queued_at, late_since, lines FROM today_digests WHERE user_id = ? ORDER BY local_date DESC LIMIT 30', req.userId!)
      .map((r) => ({ date: r.local_date, dueAt: r.due_at, queuedAt: r.queued_at, late: !!r.late_since, lines: r.lines })));
  });
  priv.get('/today/briefs/:date', (req: AuthedRequest, res: Response) => {
    const date = String(req.params.date);
    // A date that does not exist (2026-13-45, 2026-02-30) is said to be one, not searched for.
    if (!isRealDay(date)) return res.status(400).json({ error: `Not a date: “${date.slice(0, 40)}”. A brief is asked for by its date, as in /api/today/briefs/2027-03-27.` });
    // The reader's own brief only: another reader's is not found.
    const r = get<any>('SELECT * FROM today_digests WHERE user_id = ? AND local_date = ?', req.userId!, date);
    if (!r) return res.status(404).json({ error: 'No brief for that date' });
    res.json({
      date: r.local_date, dueAt: r.due_at, queuedAt: r.queued_at, late: !!r.late_since, lateWhy: r.late_why ?? null, lines: r.lines, zone: r.zone, time: r.time, edition: r.edition,
      period: { from: r.period_from, to: r.period_to }, skipped: J<string[]>(r.skipped, []), changeKey: r.change_key, body: storedBody(r.change_key),
    });
  });
}
/** For the offline checks. */
export const _test = {
  /** Replace the calendar (and whether it counts as built); this also forgets a wait for it. */
  setCalendarReader(read: CalendarReader, ready: () => boolean = () => true) { readCalendar = read; calendarReady = ready; calendarWaitSince = undefined; },
  buildToday, editionsOf, readerEntities, markVisit, nextBriefAt, dueInstant, dueNow, nextDue, ensureBriefRules,
  setStoredBody(fn: (changeKey: string) => unknown) { storedBody = fn; },
  /** Make queueing a brief throw in runs before `ms` (undefined: never). */
  failQueueUntil(ms: number | undefined) { failQueueBefore = ms; },
  /** Forget what the briefs waited for (as a new process would). */
  resetWait() { waits = []; calendarWaitSince = undefined; },
  waitWords,
  startedAt: () => STARTED_AT,
};
