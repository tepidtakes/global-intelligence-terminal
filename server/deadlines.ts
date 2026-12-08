// Policy deadlines (DUE): the dates on which policies lapse unless renewed, as the calendar kind
// 'deadline', with one warning seven days before each and the outcome posted after it.
//   EU — the EU Sanctions Map's regimes (www.sanctionsmap.eu/api/v1/regime, keyless): each regime's
//        expiry date, its full name, the measures it imposes and its Council Decision on EUR-Lex. The
//        API's timestamps are midnight Brussels time, so they are read in Europe/Brussels: Venezuela's
//        1799535600 is 10 January 2027 ("applies until 10 January 2027"), not 9 January. A date more
//        than 18 months away is flagged "to verify" against the Council decision, and looked up in the
//        Official Journal through the Publications Office's Cellar: the same date in the newest act that
//        sets one confirms it. Regimes the UN adopted have no EU expiry: "set by the UN". A regime whose
//        programme code another regime shares (Iran's, Ukraine's) is graded by the asset-freeze entries
//        of its own record on the Map, not by the EU list's count for the code.
//   US — the national emergencies behind US sanctions (and some tariff) programmes, from the Federal
//        Register (public domain): the "Continuation of the National Emergency" (or "Emergencies")
//        notices, and the executive orders and proclamations that declare an emergency, so a new one is
//        listed within about a week or two of being signed, at its first anniversary. Under the
//        National Emergencies Act (50 U.S.C. 1622(d)) an emergency ends on its anniversary unless the
//        President publishes a continuation notice in the 90 days before it. Each emergency is keyed
//        by its declaring order (two Iran emergencies share a title: Executive Order 12170 of
//        14 November 1979 and 12957 of 15 March 1995). A joint notice continues every act it names: a
//        search by act ties it to the acts its own summary does not name first.
//   UN — Security Council mandates and sanctions renewals, from the UN Digital Library's voting data
//        (keyless): the catalogue title of each resolution carries the date ("… UNISFA until
//        15 Nov. 2027"). A title that gives a period instead ("for a period of 12 months") gets a
//        computed date, flagged "to verify": the months counted from the vote, or from the end of the
//        mandate it extends. A title with neither, or a record with no vote date, is listed with no date.
// Each source is a job of its own, read daily (none sends validators, so a conditional request would
// download the same answer; only the Official Journal's act texts are read conditionally). A reading is compared with the one before: a new deadline, a renewal
// ("renewed until …", dated by the source), a regime no longer listed and a mandate the Council called
// final are recorded as 'deadline' changes; the first reading of a source is a silent baseline. A past
// deadline with no new date reads "no new date read yet" — never "lapsed" unless the source says so.
// The light job 'deadline-warnings' records one warning when a deadline enters its last seven days.
import type { Router } from 'express';
import { cached, fetchJson, fetchText, fetchConditional, headInfo, NOT_MODIFIED, requireRows, nameProvider, whatCameInstead, whatItSaid, oneLine, type Conditional } from './cache.js';
import { setHostPolicy } from './net.js';
import { registerJob, runJobSoon, onJobRun, gaps, jobStatus, type JobContext, type JobResult } from './schedule.js';
import { registerChangeKind, recordChange, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { countryIdByName, getEntity, stub } from './graph.js';
import { countryIso, sanctionsFor, sanctionsStatus, regimesOf } from './sanctions.js';
import { grade, type CalEvent } from './econCalendar.js';
import { publish } from './live.js';

registerChangeKind('deadline', 'Policy deadlines', '⏳');
nameProvider('due', 'Policy deadlines (EU Sanctions Map, Federal Register notices, UN Digital Library)', 'eu-sanctions-map');

const DAY = 86400_000, HOUR = 3600_000;
const DAY_S = 86400;
export type DueSource = 'eu' | 'us' | 'un';
export const DUE_SOURCES: Record<DueSource, { label: string; sourceId: string; imposer: string; job: string; rule: string; publisher: string }> = {
  eu: { label: 'EU Sanctions Map', sourceId: 'eu-sanctions-map', imposer: 'igo:eu', job: 'due-eu', publisher: 'the EU',
    rule: 'An EU sanctions regime applies until the date its Council Decision sets, unless all 27 governments agree to renew it before then (usually for 6 or 12 months).' },
  us: { label: 'Federal Register', sourceId: 'federal-register-emergencies', imposer: 'country:USA', job: 'due-us', publisher: 'the United States',
    rule: 'Under the National Emergencies Act (50 U.S.C. 1622(d)) a national emergency ends on its anniversary unless the President publishes a continuation notice in the Federal Register in the 90 days before it.' },
  un: { label: 'UN Digital Library', sourceId: 'un-digital-library', imposer: 'igo:un', job: 'due-un', publisher: 'the UN Security Council',
    rule: 'A Security Council mandate or sanctions measure runs until the date its resolution sets, unless the Council adopts a new resolution before then (any permanent member can veto it).' },
};
/** Every source a deadline can cite (the data audit checks each is in the source list). */
export const DEADLINE_SOURCE_IDS = ['eu-sanctions-map', 'eu-publications-office', 'federal-register-emergencies', 'un-digital-library'];
export const EU_MAP_DISCLAIMER = 'The EU Sanctions Map is for information: only the Official Journal of the European Union contains the legally binding acts (linked on EUR-Lex).';

// ───────────────────────── Dates ─────────────────────────
const pad = (n: number) => String(n).padStart(2, '0');
/** A calendar date, or undefined when the day does not exist in that month. */
function ymd(y: number, m: number, d: number) { const t = new Date(Date.UTC(y, m, d)); return t.getUTCMonth() === m && t.getUTCDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : undefined; }
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const addDays = (d: string, n: number) => isoDay(dayMs(d) + n * DAY);
/** "10 January 2027". */
export const longDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const BRUSSELS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The EU Sanctions Map's timestamps (seconds) are midnight in Brussels: the date there. */
export const brusselsDay = (epochSec: number) => BRUSSELS.format(new Date(epochSec * 1000));
const MONTH: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** "November 14, 1979" or "Nov. 14, 1979" → 1979-11-14. */
export function proseDate(s: string) {
  const m = /^([A-Z][a-z]+)\.? (\d{1,2}), (\d{4})$/.exec(s.trim()); if (!m) return undefined;
  const mi = MONTH[m[1].slice(0, 3).toLowerCase()]; return mi === undefined ? undefined : ymd(Number(m[3]), mi, Number(m[2]));
}
/** "15 Nov. 2027", "31 July 2027" → 2027-11-15 / 2027-07-31. */
function dmyDate(d: string, mon: string, y: string) { const mi = MONTH[mon.slice(0, 3).toLowerCase()]; return mi === undefined ? undefined : ymd(Number(y), mi, Number(d)); }

/** Adjectives that stand for a country in these titles ("Russian-Affiliated Vessels"): the names of
 *  the countries are matched first, these only where no name is. */
const DEMONYMS: Record<string, string> = { russian: 'RUS', iranian: 'IRN', syrian: 'SYR', chinese: 'CHN', venezuelan: 'VEN', cuban: 'CUB', belarusian: 'BLR', 'north korean': 'PRK', burmese: 'MMR', libyan: 'LBY', sudanese: 'SDN', yemeni: 'YEM', somali: 'SOM', iraqi: 'IRQ', afghan: 'AFG', haitian: 'HTI', malian: 'MLI', nicaraguan: 'NIC' };
/** Countries named in a text (longest names first: "South Sudan" before "Sudan"). */
export function countriesIn(text: string): string[] {
  const words = text.replace(/[’]/g, "'").split(/[^A-Za-zÀ-ÿ']+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(7, words.length - i); n >= 1; n--) {
      const phrase = words.slice(i, i + n).join(' ');
      if (n === 1 && phrase.length < 4) continue; // "US", "UN", "EU", "the": not a country here
      const id = countryIdByName(phrase) || (n <= 2 && DEMONYMS[phrase.toLowerCase()] ? `country:${DEMONYMS[phrase.toLowerCase()]}` : undefined);
      if (id) { if (!out.includes(id)) out.push(id); i += n - 1; break; }
    }
  }
  return out;
}

// ───────────────────────── What a deadline holds ─────────────────────────
export interface Outcome {
  kind: 'renewed' | 'ended' | 'removed' | 'changed';
  /** What happened, as the calendar shows it ("Renewed until 31 July 2027"). */ text: string;
  newDate?: string;
  /** The source's own date for it: the regime's amendment, the notice's publication, the vote. */ at: string;
  url?: string; act?: string;
}
/** One deadline: an item (a regime, an emergency, a mandate) and a date on which it lapses unless renewed. */
export interface Deadline {
  src: DueSource;
  /** eu:44, us:EO-12170, un:acr:UNISFA */ item: string;
  /** The date it applies until (EU), its anniversary (US) or the date the resolution sets (UN). */ date: string;
  /** The regime's full specification, the emergency, the mandate. */ name: string;
  short?: string;
  targets: string[];
  /** EU: listings | sectoral | thematic; US: emergency; UN: mission | sanctions | panel | reporting | authorization. */ kind: string;
  codes?: string[];
  measures?: string[];
  adoptedBy?: string;
  /** The act that sets the date: the Council Decision, the declaring order, the resolution. */ act?: { label: string; url?: string };
  /** The latest act behind this date: the last amendment, the continuation notice, the resolution. */ last?: { label: string; date?: string; url?: string };
  /** US: the day the emergency was declared. */ declared?: string;
  /** US: the declaring order or proclamation as the Federal Register published it, for an emergency read from its declaration. */ declaredIn?: { date: string; url?: string };
  /** UN: how a computed date was counted ("12 months from the adoption on 12 February 2026"). */ computed?: string;
  /** EU: the act in the Official Journal that confirms a far date ('confirmed' in place of 'far' in the flags). */ confirmed?: { act: string; url?: string; readAt: string; text: string };
  /** EU: why a far date is still to verify: another date in the Official Journal, or nothing to ask it for. */ verify?: string;
  /** 'far': more than 18 months ahead when read, to verify (EU); 'confirmed': a far date the Official Journal confirms (EU);
   *  'computed': counted from a period of months (UN); 'date-differs' (US). */ flags: string[];
  /** The usual outcome: 'renewal', or 'end' when the Council called an extension final. */ expected: 'renewal' | 'end';
  outcome?: Outcome;
  /** The day the terminal first read this date. */ firstSeen: string;
  url: string;
}
/** What the client gets with each calendar event of kind 'deadline'. */
export type DeadlineInfo = Omit<Deadline, 'firstSeen'> & { imposer: string; rule: string; readAt?: string; fetchedAt?: string; stale?: boolean; windowOpens?: string; noticeDays?: string };
/** Something read that sets no date: a regime without an EU expiry, a resolution with no date, an emergency not continued. */
export interface NoDeadline { src: DueSource; item: string; name: string; why: string; targets: string[]; url?: string; date?: string; }
interface SourceState {
  readAt?: string; fetchedAt?: string; stale?: boolean; error?: string; errorAt?: string; newest?: string;
  deadlines: Deadline[]; noDeadline: NoDeadline[]; notes: string[]; counts: Record<string, number>;
  /** EU: readings in a row each regime was missing from. */ missing?: Record<string, number>;
  /** US: the spread of days between notices and their anniversaries, as read. */ noticeDays?: [number, number];
}
const stateKey = (src: DueSource) => `due:state:${src}`;
const emptyState = (): SourceState => ({ deadlines: [], noDeadline: [], notes: [], counts: {} });
export const dueState = (src: DueSource) => kvGet<SourceState | null>(stateKey(src), null);
const saveState = (src: DueSource, s: SourceState) => kvSet(stateKey(src), s);
/** Resolved dates are kept this long after the date (history for the DUE view and its outcomes). */
const KEEP_DAYS = 400;
/** The calendar shows deadlines from this many days back (with their outcome), as it does other events. */
const LOOK_BACK_DAYS = 45;
/** An EU date further ahead than this when read is flagged for checking against the Council decision. */
const FAR_MONTHS = 18;

// ───────────────────────── EU: the Sanctions Map ─────────────────────────
export const EU_MAP_URL = 'https://www.sanctionsmap.eu/api/v1/regime';
export const euMapPage = (id: number) => `https://www.sanctionsmap.eu/#/main/details/${id}/`;
/** The regimes as last read (the sanctions sections show their measures and dates). */
const EU_REGIMES_KV = 'due:eu:regimes';
export interface EuRegime {
  id: number; name: string; short?: string; codes: string[]; countryId?: string; countryName?: string; thematic: boolean;
  adoptedBy: string; until?: string; amended?: string; measures: string[]; act?: { label: string; url: string }; underConstruction?: boolean;
}
const isEuLaw = (u?: string) => !!u && /^https?:\/\/(eur-lex\.europa\.eu|data\.europa\.eu\/eli)\//i.test(u);
/** A legal act as the Sanctions Map lists it, in words: "EU Council Decision" and "17.12.2025
 *  consolidated basic legal act - (CFSP) 2017/2074" give "Council Decision (CFSP) 2017/2074,
 *  consolidated text of 17 December 2025". */
export function actLabel(type: string, number?: string) {
  const t = type.replace(/\s+/g, ' ').trim().replace(/^(EU|EC)\s+/, '') || 'Legal act';
  const n = String(number || '').replace(/\s+/g, ' ').trim();
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s*-?\s*(consolidated(?: basic)? legal act|amendments? not yet included[^-]*?)\s*-\s*(.+)$/i.exec(n);
  if (!m) return n ? `${t}: ${n}` : t;
  const day = ymd(Number(m[3]), Number(m[2]) - 1, Number(m[1])); const ref = m[5].trim();
  return /^consolidated/i.test(m[4]) ? `${t} ${ref}${day ? `, consolidated text of ${longDay(day)}` : ''}` : `${t} ${ref}${day ? ` of ${longDay(day)}` : ''} (not yet in the consolidated text)`;
}
/** The Sanctions Map's regimes: full name, programme codes, target, who adopted it, the expiry date in
 *  Brussels time, the last amendment, the kinds of measure and the Council Decision on EUR-Lex. */
export function parseEuRegimes(j: any): EuRegime[] {
  const rows: any[] = Array.isArray(j?.data) ? j.data : [];
  const out: EuRegime[] = [];
  for (const r of rows) {
    const id = Number(r?.id); const name = String(r?.specification || '').replace(/\s+/g, ' ').trim();
    if (!Number.isFinite(id) || !name) continue;
    const c = r?.country?.data; const country = c && !Array.isArray(c) && c.code ? c : undefined;
    const iso3 = country ? countryIso(String(country.code), true) || countryIso(String(country.title || '')) : undefined;
    const measures: string[] = [];
    for (const m of r?.measures?.data || []) { const t = String(m?.type?.data?.title || '').replace(/\s+/g, ' ').trim(); const label = t && m?.suspend ? `${t} (suspended)` : t; if (label && !measures.includes(label)) measures.push(label); }
    const acts: any[] = r?.legal_acts?.data || [];
    const type = (a: any) => String(a?.type?.data?.title || '');
    const consolidated = (a: any) => /consolidated/i.test(a?.number || '') && !/not yet included/i.test(a?.number || '');
    const act = acts.find((a) => /Council Decision/i.test(type(a)) && consolidated(a) && isEuLaw(a?.url)) || acts.find((a) => /Council Decision/i.test(type(a)) && isEuLaw(a?.url)) || acts.find((a) => isEuLaw(a?.url));
    const exp = Number(r?.expiration), amd = Number(r?.amendment);
    out.push({
      id, name, short: r?.acronym ? String(r.acronym) : undefined, codes: (Array.isArray(r?.programme) ? r.programme : []).map(String).filter(Boolean),
      countryId: iso3 ? `country:${iso3}` : undefined, countryName: country?.title ? String(country.title) : undefined, thematic: Number(r?.type) === 1 || !country,
      adoptedBy: String(r?.adopted_by?.data?.title || 'EU'), until: r?.expiration != null && Number.isFinite(exp) && exp > 0 ? brusselsDay(exp) : undefined,
      amended: Number.isFinite(amd) && amd > 0 ? brusselsDay(amd) : undefined, measures,
      act: act ? { label: actLabel(type(act), act.number), url: String(act.url) } : undefined,
      underConstruction: !!r?.under_construction,
    });
  }
  return out;
}
/** Measures that come with listing people and entities (asset freezes, travel bans, arms embargoes):
 *  the others are trade, finance, energy and transport measures. */
const LISTING_MEASURES = new Set(['Asset freeze and prohibition to make funds available', 'Restrictions on admission', 'Arms export', 'Arms import', 'Restrictions on equipment used for internal repression', 'Telecommunications equipment', 'Prohibition to satisfy claims']);
const otherMeasures = (m: string[] = []) => m.map((x) => x.replace(/ \(suspended\)$/, '')).filter((x) => !LISTING_MEASURES.has(x));
/** Why a regime read without an EU expiry has none. */
export const noExpiryWhy = (r: Pick<EuRegime, 'adoptedBy'>) => (/\bUN\b/.test(r.adoptedBy) ? 'No EU expiry date: set by the UN' : 'No expiry date on the Sanctions Map');
const euKind = (r: EuRegime) => (r.thematic && !r.countryId ? 'thematic' : otherMeasures(r.measures).length >= 3 ? 'sectoral' : 'listings');
function euDeadline(r: EuRegime, readDay: string): Deadline {
  const far = dayMs(r.until!) > Date.UTC(Number(readDay.slice(0, 4)), Number(readDay.slice(5, 7)) - 1 + FAR_MONTHS, Number(readDay.slice(8, 10)));
  return {
    src: 'eu', item: `eu:${r.id}`, date: r.until!, name: r.name, short: r.short, targets: r.countryId ? [r.countryId] : [], kind: euKind(r), codes: r.codes, measures: r.measures, adoptedBy: r.adoptedBy,
    act: r.act, last: r.amended ? { label: 'Last amended (Sanctions Map)', date: r.amended, url: euMapPage(r.id) } : undefined,
    flags: far ? ['far'] : [], expected: 'renewal', firstSeen: readDay, url: euMapPage(r.id),
  };
}
/** Merge a Sanctions Map reading into what earlier readings established. A regime whose date moved has
 *  its old date resolved ("renewed until …", dated by the regime's amendment); a regime absent from
 *  two readings in a row is "no longer on the Sanctions Map"; a date that passed with nothing new stays
 *  open ("no new date read yet"). */
export function mergeEu(prev: SourceState | null, regimes: EuRegime[], readDay: string): SourceState {
  const s: SourceState = { ...emptyState(), missing: { ...(prev?.missing || {}) } };
  const byItem = new Map<string, Deadline[]>();
  for (const d of prev?.deadlines || []) (byItem.get(d.item) || byItem.set(d.item, []).get(d.item)!).push({ ...d, outcome: d.outcome ? { ...d.outcome } : undefined, flags: [...d.flags] });
  const seen = new Set<string>();
  for (const r of regimes) {
    const item = `eu:${r.id}`; seen.add(item); delete s.missing![item];
    const had = byItem.get(item) || []; byItem.delete(item);
    if (!r.until) {
      for (const d of had) if (!d.outcome) d.outcome = { kind: 'changed', text: `The Sanctions Map shows no expiry date any more (${noExpiryWhy(r).toLowerCase()})`, at: r.amended || readDay, url: euMapPage(r.id) };
      s.deadlines.push(...had);
      s.noDeadline.push({ src: 'eu', item, name: r.name, why: noExpiryWhy(r), targets: r.countryId ? [r.countryId] : [], url: euMapPage(r.id) });
      continue;
    }
    for (const d of had) {
      if (d.outcome || d.date === r.until) continue;
      d.outcome = r.until > d.date
        ? { kind: 'renewed', text: `Renewed until ${longDay(r.until)}`, newDate: r.until, at: r.amended || readDay, url: r.act?.url || euMapPage(r.id), act: r.act?.label }
        : { kind: 'changed', text: `Date brought forward to ${longDay(r.until)}`, newDate: r.until, at: r.amended || readDay, url: r.act?.url || euMapPage(r.id), act: r.act?.label };
    }
    const fresh = euDeadline(r, readDay);
    // The date the Map shows is open, whatever an earlier reading made of it: a regime back on the Map, or
    // a date the Map moved and then moved back (a correction), reopens its deadline rather than adding a
    // second one for the same day.
    const cur = had.find((d) => d.date === r.until);
    // The same date read again: the latest reading's name, measures and act, the first day it was read.
    if (cur) Object.assign(cur, { ...fresh, firstSeen: cur.firstSeen, outcome: undefined, flags: cur.flags.includes('far') && !fresh.flags.includes('far') ? fresh.flags : cur.flags.length ? cur.flags : fresh.flags });
    s.deadlines.push(...had, ...(cur ? [] : [fresh]));
  }
  // Absent from this reading: once from two readings in a row, the open date is resolved as "no longer listed".
  for (const [item, list] of byItem) {
    const n = (s.missing![item] || 0) + 1; s.missing![item] = n;
    if (n >= 2) for (const d of list) if (!d.outcome) d.outcome = { kind: 'removed', text: `No longer on the EU Sanctions Map (absent from two readings in a row, the last on ${longDay(readDay)})`, at: readDay, url: d.url };
    s.deadlines.push(...list);
  }
  s.deadlines = keepRecent(s.deadlines, readDay);
  return s;
}
const keepRecent = (list: Deadline[], today: string) => list.filter((d) => !d.outcome || d.date >= addDays(today, -KEEP_DAYS)).sort((a, b) => a.date.localeCompare(b.date) || a.item.localeCompare(b.item));

/** A daily read through the cache; when an older copy is served instead, why the source could not be read. */
async function readDaily<T>(key: string, maxAgeSec: number, fetch: () => Promise<T>) {
  let why: string | undefined;
  const r = await cached(key, DAY_S, async () => { try { return await fetch(); } catch (e: any) { why = String(e?.message || e).slice(0, 200); throw e; } }, { maxAgeSec, grace: 0 });
  return { ...r, why: r.stale ? why || 'the source could not be read moments ago' : undefined };
}
async function readEu(ctx: Pick<JobContext, 'maxAgeSec'>) {
  return readDaily('due:eu-regimes', ctx.maxAgeSec, async () => {
    const regimes = parseEuRegimes(await fetchJson(EU_MAP_URL, { Accept: 'application/json' }, 45000));
    requireRows(regimes, 30, 'EU Sanctions Map regimes');
    requireRows(regimes.filter((r) => r.until), 10, 'EU Sanctions Map regimes with an expiry date');
    return regimes;
  });
}

// ───────────────────────── EU: a regime's own list, when its programme code is shared ─────────────────────────
// The EU consolidated list counts entries by programme code, and some codes are shared: IRN by the regimes on
// human rights in Iran, on non-proliferation and on Iran's drones, UKR by misappropriated state funds of
// Ukraine (a few entries) and by its territorial integrity (thousands). A regime with an expiry date whose
// code another regime shares is graded by the asset-freeze entries of its own record on the Map instead,
// read again only when the regime's amendment date changes (the records send no validators).
const EU_LISTINGS_KV = 'due:eu:listings';
/** A regime's own count, kept by regime id: the count and when it was read, with the amendment date it was
 *  read at; `why` alone when no read has worked yet. */
type OwnList = { count?: number; readAt?: string; amended?: string; why?: string };
export const euRecordUrl = (id: number) => `${EU_MAP_URL}/${id}`;
const ASSET_FREEZE = 'Asset freeze and prohibition to make funds available';
/** The asset-freeze entries a regime's record lists: the members of each list under its asset-freeze
 *  measure, each counted once (by its FSD_ID). The record's has_members says false even then: never read it. */
export function assetFreezeCount(j: any): number {
  const measures = j?.data?.measures?.data;
  if (!Array.isArray(measures)) throw new Error(`EU Sanctions Map record: ${whatItSaid(JSON.stringify(j ?? null), 'application/json')}, not a regime record; the last count stays in use`);
  const seen = new Set<string>(); let n = 0;
  for (const m of measures) {
    if (String(m?.type?.data?.title || '').replace(/\s+/g, ' ').trim() !== ASSET_FREEZE) continue;
    for (const l of m?.lists?.data || []) for (const x of l?.members?.data || []) {
      const id = x?.data?.FSD_ID ?? x?.data?.name;
      if (id === undefined || id === null) n++; else if (!seen.has(String(id))) { seen.add(String(id)); n++; }
    }
  }
  return n;
}
/** The regimes with an expiry date whose programme code another regime of the reading shares. */
export function sharedCodeRegimes(regimes: EuRegime[]) {
  const n = new Map<string, number>();
  for (const r of regimes) for (const c of new Set(r.codes)) n.set(c, (n.get(c) || 0) + 1);
  return regimes.filter((r) => r.until && r.codes.some((c) => (n.get(c) || 0) > 1)).sort((a, b) => a.id - b.id);
}
/** Reads the records of the regimes that need their own count (never read, or amended since), one after
 *  the other. A failed read keeps the last count with its date. */
async function readOwnLists(regimes: EuRegime[]) {
  const want = sharedCodeRegimes(regimes);
  const prev = kvGet<Record<string, OwnList>>(EU_LISTINGS_KV, {});
  const next: Record<string, OwnList> = {};
  const read: { r: EuRegime; count: number; at: string }[] = [], failed: { r: EuRegime; why: string; kept?: OwnList }[] = [];
  for (const r of want) {
    const had = prev[r.id];
    if (had?.count !== undefined && had.amended === r.amended) { next[r.id] = had; continue; }
    try {
      const count = assetFreezeCount(await fetchJson(euRecordUrl(r.id), { Accept: 'application/json' }, 45000));
      const at = new Date().toISOString();
      next[r.id] = { count, readAt: at, amended: r.amended }; read.push({ r, count, at });
    } catch (e: any) {
      const why = oneLine(String(e?.message || e), 200);
      const kept = had?.count !== undefined ? had : undefined;
      next[r.id] = kept || { why }; failed.push({ r, why, kept });
    }
  }
  kvSet(EU_LISTINGS_KV, next);
  return { want, read, failed };
}

// ───────────────────────── EU: far dates confirmed in the Official Journal, through Cellar ─────────────────────────
// A date more than 18 months ahead is checked in the Official Journal through the Publications Office's Cellar
// (never EUR-Lex, which answers robots with a challenge): one SPARQL query lists the acts amending the regime's
// Council Decision, newest first, and their texts are read, at most 10, until one says "shall apply until
// <day>". The Map's date confirmed there replaces 'far' by 'confirmed'; another date leaves it to verify,
// naming both. Each answer is kept by deadline and date (due:eu:confirmed) and applied on every run, whatever
// copy of the Map built the deadlines; a date with no answer is asked, and a date the Journal did not confirm
// is asked again once the regime is amended.
const CELLAR = 'https://publications.europa.eu';
setHostPolicy('publications.europa.eu', { concurrency: 1, minGapMs: 1000 });
const EU_CONFIRMED_KV = 'due:eu:confirmed';
/** Each act text read, by CELEX number: where it was read, its validators and what it says (for a 304). */
const EU_OJ_ACTS_KV = 'due:eu:oj-acts';
type OjAct = { url: string; etag?: string; lastModified?: string; until?: string; title?: string; readAt: string };
/** What the Official Journal said of a far date: the act that gives an end date (the same date, or another),
 *  or none among the acts read. `amended`: the regime's amendment date when asked. */
export type Confirmation = { kind: 'confirmed' | 'differs' | 'none'; act?: string; url?: string; until?: string; acts: number; readAt: string; amended?: string };
/** The CELEX number of a regime's base Council Decision, from the act link the Map gives (its `uri` parameter
 *  decoded first: the Map writes CELEX%3A…): a consolidated text (CELEX:0YYYYDNNNN-<date>) is the decision
 *  3YYYYDNNNN, and an ELI link (eli/dec/YYYY/N) gives 3YYYYD and N in four digits. A link to an issue of the
 *  Official Journal (OJ:L_…), or an ELI number with a suffix ("119(1)": a second act with that number), gives none. */
export function baseCelex(url?: string): { celex: string } | { why: string } {
  if (!url) return { why: 'the Map links no Council Decision' };
  let u: URL; try { u = new URL(url); } catch { return { why: 'the Map\'s act link is not an address' }; }
  const uri = u.searchParams.get('uri')?.trim();
  if (uri) {
    const m = /^CELEX:[03](\d{4})D(\d{4})(?:-\d{8})?$/i.exec(uri);
    if (m) return { celex: `3${m[1]}D${m[2]}` };
    return { why: /^OJ:/i.test(uri) ? `the Map links an issue of the Official Journal (${uri}), not the decision's CELEX number` : `the Map's act link (${uri}) gives no CELEX number of a Council Decision` };
  }
  const e = /\/eli\/dec\/(\d{4})\/([^/]+)/i.exec(u.pathname);
  if (e) return /^\d{1,4}$/.test(e[2]) ? { celex: `3${e[1]}D${e[2].padStart(4, '0')}` } : { why: `the Map links the decision by an ELI number with a suffix (${e[1]}/${e[2]}, a second act with that number), which gives no CELEX number` };
  return { why: 'the Map\'s act link gives no CELEX number' };
}
export const cellarQuery = (celex: string) => [
  'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
  'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
  `SELECT DISTINCT ?celex ?date WHERE { ?base cdm:resource_legal_id_celex "${celex}"^^xsd:string . ?act cdm:resource_legal_amends_resource_legal ?base . ?act cdm:resource_legal_id_celex ?celex . ?act cdm:work_date_document ?date . } ORDER BY DESC(?date) LIMIT 20`,
].join('\n');
export const cellarSparqlUrl = (celex: string) => `${CELLAR}/webapi/rdf/sparql?query=${encodeURIComponent(cellarQuery(celex))}`;
export const celexUrl = (celex: string) => `${CELLAR}/resource/celex/${celex}`;
/** The SPARQL answer: the amending decisions (CELEX 3YYYYDNNNN, not corrigenda), newest first. */
export function parseAmendingActs(j: any): { celex: string; date: string }[] {
  const rows = j?.results?.bindings;
  if (!Array.isArray(rows)) throw new Error(`Publications Office SPARQL: ${whatItSaid(JSON.stringify(j ?? null), 'application/json')}, not a list of results`);
  const out: { celex: string; date: string }[] = [];
  for (const b of rows) {
    const celex = String(b?.celex?.value || ''), date = String(b?.date?.value || '').slice(0, 10);
    if (/^3\d{4}D\d{4}$/.test(celex) && /^\d{4}-\d{2}-\d{2}$/.test(date) && !out.some((x) => x.celex === celex)) out.push({ celex, date });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.celex.localeCompare(a.celex));
}
const MONTHS_RE = 'January|February|March|April|May|June|July|August|September|October|November|December';
/** The end date an act's text sets: "This Decision shall apply until 30 October 2031" (the space before the
 *  month is a no-break space in the Journal's XHTML: \s covers it), else any "shall apply until <day>". */
export function appliesUntil(text: string): string | undefined {
  const t = text.replace(/&(?:#160|#xa0|nbsp);/gi, ' ').replace(/<[^>]+>/g, ' ');
  for (const re of [new RegExp(`This\\s+Decision\\s+shall\\s+apply\\s+until\\s+(\\d{1,2})\\s+(${MONTHS_RE})\\s+(\\d{4})`, 'i'), new RegExp(`shall\\s+apply\\s+until\\s+(\\d{1,2})\\s+(${MONTHS_RE})\\s+(\\d{4})`, 'i')]) {
    const m = re.exec(t); if (m) return dmyDate(m[1], m[2], m[3]);
  }
  return undefined;
}
/** The act's title as its text gives it ("COUNCIL DECISION (CFSP) 2026/2286" → "Council Decision (CFSP) 2026/2286"). */
export function actTitle(text: string): string | undefined {
  const m = /<p\b[^>]*class="[^"]*\boj-doc-ti\b[^"]*"[^>]*>\s*(COUNCIL\s+(?:IMPLEMENTING\s+)?DECISION\b[^<]*?)\s*<\/p>/i.exec(text);
  return m ? m[1].replace(/\s+/g, ' ').trim().replace(/^COUNCIL (IMPLEMENTING )?DECISION/i, (x) => x.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())) : undefined;
}
const celexLabel = (celex: string) => `Council Decision ${celex.slice(1, 5)}/${Number(celex.slice(6))}`;
const OJ_HEADERS = { Accept: 'application/xhtml+xml', 'Accept-Language': 'eng' };
/** An act's text. The celex address answers 303 to the document over plain http: it is asked without following
 *  the redirect, and the same path is read over https, never http, conditionally (a text read before costs a 304).
 *  A 2xx at the celex address is the text itself; a redirect to another host, or without an address, is a failure. */
async function readOjAct(celex: string, held?: OjAct): Promise<OjAct> {
  const at = celexUrl(celex);
  const h = await headInfo(at, { method: 'GET', redirect: 'manual', headers: OJ_HEADERS });
  let url = at;
  if (h.status >= 300 && h.status < 400) {
    if (!h.location) throw new Error(`Publications Office: a ${h.status} for ${celex} with no address to follow`);
    const loc = new URL(h.location, at);
    if (loc.host !== 'publications.europa.eu') throw new Error(`Publications Office: ${celex} points to another host (${loc.host})`);
    loc.protocol = 'https:'; url = loc.href;
  } else if (!h.ok) throw new Error(`${h.status} from publications.europa.eu for ${celex}`);
  const cond: Conditional = held?.url === url ? { etag: held.etag, lastModified: held.lastModified } : {};
  const got = await fetchConditional(url, cond, OJ_HEADERS, 45000);
  const readAt = new Date().toISOString();
  if (got === NOT_MODIFIED) { if (!held || held.url !== url) throw new Error(`Publications Office: a 304 for ${celex} with no copy held`); return { ...held, readAt }; }
  return { url, etag: cond.next?.etag, lastModified: cond.next?.lastModified, until: appliesUntil(got), title: actTitle(got), readAt };
}
/** Asks the Official Journal about one far date: the acts amending its base decision, newest first, at most 10,
 *  until one sets an end date. */
async function confirmInJournal(d: Deadline, celex: string, acts: Record<string, OjAct>): Promise<Confirmation> {
  const list = parseAmendingActs(await fetchJson(cellarSparqlUrl(celex), { Accept: 'application/sparql-results+json' }, 45000));
  let n = 0;
  for (const a of list.slice(0, 10)) {
    const t = (acts[a.celex] = await readOjAct(a.celex, acts[a.celex])); n++;
    if (!t.until) continue;
    return { kind: t.until === d.date ? 'confirmed' : 'differs', act: `${t.title || celexLabel(a.celex)} of ${longDay(a.date)}`, url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${a.celex}`, until: t.until, acts: n, readAt: t.readAt, amended: d.last?.date };
  }
  return { kind: 'none', acts: n, readAt: new Date().toISOString(), amended: d.last?.date };
}
const journalRead = (c: Pick<Confirmation, 'acts' | 'readAt'>) => `Official Journal text${c.acts === 1 ? '' : 's'} from the Publications Office, read ${longDay(c.readAt)}`;
/** Why a far date is still to verify, in words. */
function verifyText(d: Deadline, a?: Confirmation) {
  if (!a) { const b = baseCelex(d.act?.url); return 'why' in b ? `Not checked in the Official Journal: ${b.why}` : undefined; }
  if (a.kind === 'differs') return `The Official Journal gives another date: ${a.act} says it applies until ${longDay(a.until!)}, not ${longDay(d.date)} as the Map shows (${journalRead({ acts: 1, readAt: a.readAt })})`;
  if (a.kind === 'none') return a.acts ? `None of the ${a.acts} newest acts amending the Council Decision says until when it applies (${journalRead(a)})` : `No act amending the Council Decision is listed in the Publications Office's Cellar (read ${longDay(a.readAt)})`;
  return undefined;
}
/** Each kept answer on the open EU deadlines it answers: a confirmed date loses 'far' for 'confirmed'. */
function applyConfirmations(list: Deadline[], answers: Record<string, Confirmation>) {
  for (const d of list) {
    if (d.src !== 'eu' || d.outcome) continue;
    const a = answers[`${d.item}:${d.date}`];
    if (a?.kind === 'confirmed') {
      d.flags = [...d.flags.filter((f) => f !== 'far' && f !== 'confirmed'), 'confirmed']; d.verify = undefined;
      d.confirmed = { act: a.act!, url: a.url, readAt: a.readAt, text: `Confirmed in ${a.act} (${journalRead({ acts: 1, readAt: a.readAt })})` };
    } else if (d.flags.includes('far')) d.verify = verifyText(d, a);
  }
}
/** The open far dates the kept answers do not settle: never asked, or not confirmed and the regime amended since. */
const toAsk = (list: Deadline[], answers: Record<string, Confirmation>) => list.filter((d) => {
  if (d.src !== 'eu' || d.outcome || !d.flags.includes('far') || 'why' in baseCelex(d.act?.url)) return false;
  const a = answers[`${d.item}:${d.date}`];
  return !a || (a.kind !== 'confirmed' && a.amended !== d.last?.date);
});

// ───────────────────────── US: declarations and continuation notices in the Federal Register ─────────────────────────
const FR_API = 'https://www.federalregister.gov/api/v1/documents.json';
/** An OR of exact phrases as the Register's search takes it ("A" | "B"), for an address. */
const frTerm = (phrases: string[]) => encodeURIComponent(phrases.map((p) => `"${p}"`).join(' | ')).replace(/%20/g, '+');
const frFields = (names: string[]) => names.map((f) => `fields%5B%5D=${f}`).join('&');
const PRESDOCU = `${FR_API}?conditions%5Btype%5D%5B%5D=PRESDOCU`;
const NOTICE_FIELDS = frFields(['document_number', 'title', 'publication_date', 'signing_date', 'excerpts', 'html_url']);
/** Continuation notices published since `since` (newest first), joint ones ("…of the National Emergencies…") included. */
export const frNoticesUrl = (since: string) => `${PRESDOCU}&conditions%5Bpresidential_document_type%5D%5B%5D=notice&conditions%5Bterm%5D=${frTerm(['Continuation of the National Emergency', 'Continuation of the National Emergencies'])}&conditions%5Bpublication_date%5D%5Bgte%5D=${since}&order=newest&per_page=1000&${NOTICE_FIELDS}`;
/** Executive orders and proclamations published since `since` that declare a national emergency, or mention one
 *  (parseDeclarations keeps the declarations). */
export const frDeclarationsUrl = (since: string) => `${PRESDOCU}&conditions%5Bpresidential_document_type%5D%5B%5D=executive_order&conditions%5Bpresidential_document_type%5D%5B%5D=proclamation&conditions%5Bterm%5D=${frTerm(['declare a national emergency', 'declaring a national emergency', 'declare that a national emergency exists', 'Declaration of National Emergency', 'Declaration of a National Emergency'])}&conditions%5Bpublication_date%5D%5Bgte%5D=${since}&order=newest&per_page=1000&${frFields(['document_number', 'title', 'publication_date', 'signing_date', 'executive_order_number', 'presidential_document_number', 'subtype', 'html_url', 'excerpts'])}`;
/** Notices published since `since` that name any of these acts ("Executive Order 14157", "Proclamation 10886"). */
export const frPerActUrl = (acts: string[], since: string) => `${PRESDOCU}&conditions%5Bpresidential_document_type%5D%5B%5D=notice&conditions%5Bpublication_date%5D%5Bgte%5D=${since}&conditions%5Bterm%5D=${frTerm(acts)}&order=newest&per_page=100&${NOTICE_FIELDS}`;
/** Proclamations that name these ones: the proclamations themselves among them (the answer is picked by number). */
export const frProclamationsUrl = (numbers: string[]) => `${PRESDOCU}&conditions%5Bpresidential_document_type%5D%5B%5D=proclamation&conditions%5Bterm%5D=${frTerm(numbers.map((n) => `Proclamation ${n}`))}&order=newest&per_page=100&${frFields(['document_number', 'presidential_document_number', 'title', 'signing_date', 'html_url'])}`;
export const frOrdersUrl = (numbers: string[]) => `${FR_API}?per_page=100&${numbers.map((n) => `conditions%5Bexecutive_order_numbers%5D%5B%5D=${n}`).join('&')}&fields%5B%5D=executive_order_number&fields%5B%5D=html_url&fields%5B%5D=signing_date&fields%5B%5D=title`;
export interface Notice { doc: string; title: string; published: string; signed?: string; url: string; order?: { type: 'Executive Order' | 'Proclamation'; number: string; declared: string }; }
type Order = NonNullable<Notice['order']>;
const DECLARED = [
  /declared on ([A-Z][a-z]+\.? \d{1,2}, \d{4}),? (?:in|by) (Proclamation|Executive Order) (\d{3,5})/,
  /On ([A-Z][a-z]+\.? \d{1,2}, \d{4}),[\s\S]{0,320}?(Executive Order|Proclamation) (\d{3,5})/,
];
const stripTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
/** The declaring order and its date, as each notice's own summary states them ("On November 14, 1979,
 *  by Executive Order 12170, the President declared a national emergency…"). */
export function declaringOrder(text: string): Notice['order'] {
  for (const re of DECLARED) {
    const m = re.exec(text); if (!m) continue;
    const declared = proseDate(m[1]); if (!declared) continue;
    return { type: m[2] as 'Executive Order' | 'Proclamation', number: m[3], declared };
  }
  return undefined;
}
/** A continuation notice's title: "Continuation of the National Emergency …", or "… of the National
 *  Emergencies …" for a joint notice. "Notice on Declaring a National Emergency …" is not one. */
const NOTICE_TITLE = /^Continuation of (the )?National Emergenc(y|ies)\b/i;
const JOINT_TITLE = /^Continuation of (the )?National Emergencies\b/i;
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
export function parseNotices(j: any): Notice[] {
  const out: Notice[] = [];
  for (const r of Array.isArray(j?.results) ? j.results : []) {
    const published = String(r?.publication_date || ''); const title = String(r?.title || '').replace(/\s+/g, ' ').trim();
    if (!isDay(published) || !NOTICE_TITLE.test(title)) continue;
    const text = stripTags(String(r?.excerpts || ''));
    out.push({ doc: String(r?.document_number || ''), title, published, signed: isDay(r?.signing_date) ? r.signing_date : undefined, url: String(r?.html_url || ''), order: declaringOrder(text) });
  }
  return out;
}
/** An executive order or proclamation that declares a national emergency, as the Federal Register published it. */
export interface Declaration { type: 'Executive Order' | 'Proclamation'; number: string; signed: string; title: string; url?: string; published: string; doc: string; }
/** A declaration says so in its title ("Declaring a National Emergency …", "Declaration of National Emergency …"),
 *  or the search highlights the words right after "hereby" ("I hereby declare a national emergency", "hereby
 *  declare that a national emergency exists"). An order that only mentions an earlier declaration (EO 14193
 *  quotes Proclamation 10886's title) is not one. */
const DECLARES_TITLE = /^(Declaring|Declaration of) (a )?National Emergency/i;
const DECLARES_TEXT = /hereby\s+<span class="match">declare (a national emergency|that a national emergency exists)/i;
export function parseDeclarations(j: any): Declaration[] {
  const out: Declaration[] = [];
  for (const r of Array.isArray(j?.results) ? j.results : []) {
    const title = String(r?.title || '').replace(/\s+/g, ' ').trim();
    if (!DECLARES_TITLE.test(title) && !DECLARES_TEXT.test(String(r?.excerpts || ''))) continue;
    const sub = String(r?.subtype || '');
    const type = /^proclamation$/i.test(sub) ? 'Proclamation' : /^executive order$/i.test(sub) ? 'Executive Order' : undefined;
    // presidential_document_number is a string ("10886"); executive_order_number may come as a number.
    const number = String((type === 'Executive Order' ? r?.executive_order_number : undefined) ?? r?.presidential_document_number ?? '').trim();
    if (!type || !/^\d{3,5}$/.test(number) || !isDay(r?.signing_date) || !isDay(r?.publication_date)) continue;
    out.push({ type, number, signed: r.signing_date, title, url: String(r?.html_url || '') || undefined, published: r.publication_date, doc: String(r?.document_number || '') });
  }
  return out;
}
const declOrder = (d: Declaration): Order => ({ type: d.type, number: d.number, declared: d.signed });
/** A notice found by the search by act, with the acts its excerpt highlights ('EO-14157', 'Proc-10886'). */
export interface ActNotice { doc: string; title: string; published: string; signed?: string; url: string; acts: string[]; }
export function parsePerAct(j: any): ActNotice[] {
  // An answer with no count is no answer from the search (an error page in JSON): not "no notice".
  if (typeof j?.count !== 'number') throw new Error(`Federal Register search by act: ${whatItSaid(JSON.stringify(j ?? null), 'application/json')}, not a list of documents`);
  const out: ActNotice[] = [];
  for (const r of Array.isArray(j?.results) ? j.results : []) {
    const published = String(r?.publication_date || ''); const title = String(r?.title || '').replace(/\s+/g, ' ').trim();
    if (!isDay(published) || !NOTICE_TITLE.test(title)) continue;
    const acts = [...new Set([...String(r?.excerpts || '').matchAll(/<span class="match">(Executive Order|Proclamation) (\d{3,5})<\/span>/g)].map((m) => `${m[1] === 'Proclamation' ? 'Proc' : 'EO'}-${m[2]}`))];
    out.push({ doc: String(r?.document_number || ''), title, published, signed: isDay(r?.signing_date) ? r.signing_date : undefined, url: String(r?.html_url || ''), acts });
  }
  return out;
}
/** The anniversary of a declaration in a given year. */
const anniversaryIn = (declared: string, year: number) => isoDay(Date.UTC(year, Number(declared.slice(5, 7)) - 1, Number(declared.slice(8, 10))));
/** The anniversary a notice continues the emergency beyond: the first one on or after 30 days before
 *  it was published (notices come in the 90 days before an anniversary; read since 2020, 1 to 27 days
 *  before). */
export function continuedBeyond(declared: string, published: string) {
  const from = dayMs(published) - 30 * DAY; const y = Number(published.slice(0, 4));
  for (let year = y - 1; year <= y + 1; year++) { const a = anniversaryIn(declared, year); if (dayMs(a) >= from) return a; }
  return anniversaryIn(declared, y + 1);
}
const nextYear = (a: string, declared: string) => anniversaryIn(declared, Number(a.slice(0, 4)) + 1);
export const orderKey = (o: Order) => `${o.type === 'Proclamation' ? 'Proc' : 'EO'}-${o.number}`;
const orderLabel = (o: Order) => `${o.type} ${o.number} of ${longDay(o.declared)}`;
/** "Iran" from "Continuation of the National Emergency With Respect to Iran". */
const emergencyOf = (title: string) => title.replace(/^Continuation of (the )?National Emergenc(y|ies)\s*/i, '').replace(/^(With (Respect|Regard) to|Related to|Concerning)\s+/i, '').trim();
/** "National emergency with respect to Iran", as the notice's title names it. */
const emergencyName = (title: string) => title.replace(/^Continuation of (the )?/i, '').replace(/^National Emergenc(y|ies)\b/i, (_m, s: string) => `National emergenc${s.toLowerCase()}`).replace(/\bWith (Respect|Regard) to\b/, (m) => m.toLowerCase()).replace(/\s+/g, ' ').trim();
/** Archives.gov keeps the text of executive orders up to 1989; later ones are on the Federal Register. */
const ARCHIVE_EO = (n: string) => `https://www.archives.gov/federal-register/codification/executive-order/${n}.html`;
/** The declaring acts' pages: an executive order under its number ('14024'), a proclamation under its key ('Proc-6867'). */
type OrderLinks = Record<string, { url?: string; signed?: string; title?: string }>;
const ORDER_LINKS_KV = 'due:us:order-links';
/** Every declaration kept, by key ('EO-14373'): an emergency read from its declaration stays listed while it has
 *  an open anniversary, also after the declaration leaves the years searched. */
const DECLARATIONS_KV = 'due:us:declarations';
/** Notices tied to an act by the search by act, and the anniversaries asked once. */
const PER_ACT_KV = 'due:us:per-act';
type TiedNotice = Omit<Notice, 'order'>;
export type Tie = { type: Order['type']; number: string; declared: string; notices: TiedNotice[] };
type PerActState = { asked: string[]; ties: Record<string, Tie> };
/** The upgrade that added declarations, joint notices and the search by act: its first complete run records the
 *  keys main's reading would not have made, silently. */
const US_UPGRADE_KV = 'due:us:declarations-v1';

/** Every emergency the notices continue or a declaration declares: its deadlines (each anniversary a notice
 *  resolved, and the next one; a first anniversary for one declared with no notice yet), and what cannot be
 *  placed. `ties` are notices the search by act tied to an act their summary does not name first (a joint
 *  notice continues every act it names). */
export function usDeadlines(notices: Notice[], today: string, links: OrderLinks = {}, declarations: Declaration[] = [], ties: Record<string, Tie> = {}) {
  const deadlines: Deadline[] = []; const noDeadline: NoDeadline[] = []; const spread: number[] = [];
  const groups = new Map<string, Notice[]>();
  const add = (k: string, n: Notice) => { const l = groups.get(k) || groups.set(k, []).get(k)!; if (l.some((x) => x.doc === n.doc)) return false; l.push(n); return true; };
  const unread: Notice[] = [];
  for (const n of notices) { if (!n.order) { unread.push(n); continue; } add(orderKey(n.order), n); }
  // A notice whose summary does not name the order: tied to one with the same title, if only one has it.
  for (const n of unread) {
    const same = [...groups.entries()].filter(([, l]) => l.some((x) => x.title === n.title));
    if (same.length === 1) same[0][1].push({ ...n, order: same[0][1][0].order });
    else noDeadline.push({ src: 'us', item: `us:doc-${n.doc}`, name: n.title, why: 'The notice’s summary does not name the declaring order, so its anniversary cannot be placed', targets: countriesIn(emergencyOf(n.title)).filter((x) => x !== 'country:USA'), url: n.url, date: n.published });
  }
  const tied = new Set<string>();
  for (const [k, t] of Object.entries(ties)) for (const n of t.notices) if (add(k, { ...n, order: { type: t.type, number: t.number, declared: t.declared } })) tied.add(`${k}:${n.doc}`);
  const declaredBy = new Map(declarations.map((d) => [orderKey(declOrder(d)), d]));
  for (const key of new Set([...groups.keys(), ...declaredBy.keys()])) {
    const list = (groups.get(key) || []).sort((a, b) => a.published.localeCompare(b.published));
    const dec = declaredBy.get(key);
    const o = list.at(-1)?.order || declOrder(dec!);
    // Its name: the latest notice's own ("National emergency with respect to Iran"). An emergency read from its
    // declaration keeps the declaration's title while its only notices are joint ones (they name several
    // emergencies), or were tied to it by the search by act, or there is no notice yet.
    const own = list.filter((n) => !tied.has(`${key}:${n.doc}`)).at(-1);
    const named = dec ? (own && !JOINT_TITLE.test(own.title) ? own : undefined) : own || list.at(-1);
    const name = named ? emergencyName(named.title) : dec!.title;
    // The United States sets the deadline: it is never its target ("United States Goods Trade Deficits", "United States Elections").
    const targets = countriesIn(named ? emergencyOf(named.title) : dec!.title).filter((x) => x !== 'country:USA');
    const link = (o.type === 'Proclamation' ? links[orderKey(o)]?.url : links[o.number]?.url || (Number(o.number) < 12700 ? ARCHIVE_EO(o.number) : undefined)) || dec?.url;
    const base = {
      src: 'us' as const, item: `us:${key}`, name, targets, kind: 'emergency',
      act: { label: `Declared by ${orderLabel(o)}`, url: link }, declared: o.declared, ...(dec ? { declaredIn: { date: dec.published, url: dec.url } } : {}), flags: [] as string[], expected: 'renewal' as const,
    };
    if (!list.length) {
      // Declared, with no continuation notice read: its first anniversary.
      const first = anniversaryIn(o.declared, Number(o.declared.slice(0, 4)) + 1);
      deadlines.push({ ...base, date: first, last: { label: 'Published in the Federal Register', date: dec!.published, url: dec!.url }, url: dec!.url || link || '', firstSeen: today });
      if (first < addDays(today, -LOOK_BACK_DAYS)) noDeadline.push({ src: 'us', item: base.item, name, targets, url: dec!.url, date: first,
        why: `No continuation notice read for the anniversary of ${longDay(first)} (declared ${longDay(o.declared)}, published ${longDay(dec!.published)}): under the Act it ended then unless continued, or it was ended sooner` });
      continue;
    }
    // Each notice resolved the anniversary it came before: continued for one year beyond it.
    const resolved = new Map<string, Notice>();
    for (const n of list) { const a = continuedBeyond(o.declared, n.published); if (!resolved.has(a)) resolved.set(a, n); spread.push(Math.round((dayMs(a) - dayMs(n.published)) / DAY)); }
    for (const [a, n] of resolved) {
      const until = nextYear(a, o.declared);
      deadlines.push({ ...base, date: a, last: { label: 'Continuation notice', date: n.published, url: n.url }, url: n.url, firstSeen: today,
        outcome: { kind: 'renewed', text: `Continued until ${longDay(until)} (notice published ${longDay(n.published)})`, newDate: until, at: n.published, url: n.url, act: `Notice of ${longDay(n.signed || n.published)}` } });
    }
    const lastA = [...resolved.keys()].sort().at(-1)!; const open = nextYear(lastA, o.declared); const n = resolved.get(lastA)!;
    deadlines.push({ ...base, date: open, last: { label: 'Last continuation notice', date: n.published, url: n.url }, url: n.url, firstSeen: today });
    if (open < addDays(today, -LOOK_BACK_DAYS)) noDeadline.push({ src: 'us', item: base.item, name: base.name, targets, url: n.url, date: open,
      why: `No continuation notice read for the anniversary of ${longDay(open)} (the last was published ${longDay(n.published)}): under the Act it ended then unless continued, or it was ended sooner` });
  }
  return { deadlines: keepRecent(deadlines, today), noDeadline, spread: spread.length ? [Math.min(...spread), Math.max(...spread)] as [number, number] : undefined, unread: noDeadline.filter((x) => x.item.startsWith('us:doc-')).length };
}
/** Days before an open anniversary from which its act is searched for daily (after it: LOOK_BACK_DAYS). */
const PER_ACT_BEFORE_DAYS = 30;
export interface PerActAsk { item: string; act: string; date: string; declared: string; once: boolean; }
/** The acts to search notices for by number. Daily: an emergency whose open anniversary is 30 days ahead or less,
 *  or passed 45 days ago or less, with no notice tied to it. Once (remembered): one whose open anniversary passed
 *  longer ago (EO 14157's 20 January 2026, continued by a joint notice whose summary names Proclamation 10886). */
export function perActAsks(deadlines: Deadline[], today: string, askedOnce: string[] = []): PerActAsk[] {
  const asks: PerActAsk[] = [];
  for (const d of deadlines) {
    const m = /^us:(EO|Proc)-(\d{3,5})$/.exec(d.item);
    if (d.src !== 'us' || d.outcome || !d.declared || !m || d.date > addDays(today, PER_ACT_BEFORE_DAYS)) continue;
    const once = d.date < addDays(today, -LOOK_BACK_DAYS);
    if (once && askedOnce.includes(`${d.item}:${d.date}`)) continue;
    asks.push({ item: d.item, act: `${m[1] === 'EO' ? 'Executive Order' : 'Proclamation'} ${m[2]}`, date: d.date, declared: d.declared, once });
  }
  return asks.sort((a, b) => a.act.localeCompare(b.act, 'en', { numeric: true }));
}
/** Tie the notices found by act to the anniversaries asked: a notice counts for an act when its excerpt highlights
 *  the act, its title is a continuation's, and it continues that anniversary (published in the 90 days before it;
 *  late, within 30 days after, as for any notice). Returns how many were tied. */
export function tieNotices(asks: PerActAsk[], found: ActNotice[], ties: Record<string, Tie>) {
  let n = 0;
  for (const a of asks) {
    const key = a.item.slice(3);
    for (const x of found) {
      if (!x.acts.includes(key) || dayMs(x.published) < dayMs(a.date) - 90 * DAY || continuedBeyond(a.declared, x.published) !== a.date) continue;
      const t = ties[key] || (ties[key] = { type: key.startsWith('Proc-') ? 'Proclamation' : 'Executive Order', number: key.replace(/^\w+-/, ''), declared: a.declared, notices: [] });
      if (t.notices.some((y) => y.doc === x.doc)) continue;
      t.notices = [...t.notices, { doc: x.doc, title: x.title, published: x.published, signed: x.signed, url: x.url }].sort((p, q) => p.published.localeCompare(q.published)).slice(-4);
      n++;
    }
  }
  return n;
}
/** Read from two years before the current one: enough to see each emergency's last notice and the one
 *  before it, whatever the date (computed when the job runs). */
export const usSince = (nowMs: number) => `${new Date(nowMs).getUTCFullYear() - 2}-01-01`;
async function readUs(ctx: Pick<JobContext, 'maxAgeSec' | 'now'>) {
  const since = usSince(ctx.now);
  // The key names the query (v2: both phrases): the copy of the one-phrase answer is never served for it.
  return readDaily(`due:fr-continuations:v2:${since}`, ctx.maxAgeSec, async () => {
    const j = await fetchJson(frNoticesUrl(since), { Accept: 'application/json' }, 45000);
    const notices = parseNotices(j);
    requireRows(notices, 20, 'Federal Register continuation notices');
    requireRows(notices.filter((n) => n.order), 15, 'Federal Register continuation notices naming their declaring order');
    return notices;
  });
}
async function readDeclarations(ctx: Pick<JobContext, 'maxAgeSec' | 'now'>) {
  const since = usSince(ctx.now);
  return readDaily(`due:fr-declarations:${since}`, ctx.maxAgeSec, async () => requireRows(parseDeclarations(await fetchJson(frDeclarationsUrl(since), { Accept: 'application/json' }, 45000)), 1, 'Federal Register declarations of a national emergency'));
}
/** One request for every act asked, from 90 days before the earliest anniversary asked. */
async function readPerAct(asks: PerActAsk[], ctx: Pick<JobContext, 'maxAgeSec'>) {
  const acts = [...new Set(asks.map((a) => a.act))]; const since = addDays(asks.map((a) => a.date).sort()[0], -90);
  return readDaily(`due:fr-per-act:${since}:${acts.join('|')}`, ctx.maxAgeSec, async () => parsePerAct(await fetchJson(frPerActUrl(acts, since), { Accept: 'application/json' }, 30000)));
}
/** Links to the declaring executive orders the Federal Register has (1994 on), asked once per new order
 *  in one request; its signing date cross-checks the date read from the notices. */
async function orderLinks(numbers: string[]): Promise<{ links: OrderLinks; error?: string }> {
  const links = kvGet<OrderLinks>(ORDER_LINKS_KV, {});
  const ask = [...new Set(numbers)].filter((n) => Number(n) >= 12890 && !(n in links)).sort();
  if (!ask.length) return { links };
  try {
    const j = await fetchJson(frOrdersUrl(ask), { Accept: 'application/json' }, 30000);
    for (const n of ask) links[n] = {};
    for (const r of Array.isArray(j?.results) ? j.results : []) { const n = String(r?.executive_order_number || ''); if (n && ask.includes(n)) links[n] = { url: String(r?.html_url || '') || undefined, signed: r?.signing_date || undefined, title: r?.title || undefined }; }
    kvSet(ORDER_LINKS_KV, links);
    return { links };
  } catch (e: any) { return { links, error: `links to the declaring orders not read: ${oneLine(String(e?.message || e), 160)}` }; }
}
/** Links to the declaring proclamations (the Register has them from 1994, Proclamation 6641 on), asked once per
 *  new proclamation in one request, kept under their key ('Proc-6867'). There is no condition on a
 *  proclamation's number: the search names them, and the answer is picked by presidential_document_number. */
async function proclamationLinks(numbers: string[]): Promise<{ links: OrderLinks; error?: string }> {
  const links = kvGet<OrderLinks>(ORDER_LINKS_KV, {});
  const ask = [...new Set(numbers)].filter((n) => Number(n) >= 6641 && !(`Proc-${n}` in links)).sort((a, b) => Number(a) - Number(b));
  if (!ask.length) return { links };
  try {
    const j = await fetchJson(frProclamationsUrl(ask), { Accept: 'application/json' }, 30000);
    if (typeof j?.count !== 'number') throw new Error(`${whatItSaid(JSON.stringify(j ?? null), 'application/json')}, not a list of documents`);
    for (const n of ask) links[`Proc-${n}`] = {};
    for (const r of Array.isArray(j?.results) ? j.results : []) { const n = String(r?.presidential_document_number ?? ''); if (ask.includes(n)) links[`Proc-${n}`] = { url: String(r?.html_url || '') || undefined, signed: isDay(r?.signing_date) ? r.signing_date : undefined, title: r?.title || undefined }; }
    kvSet(ORDER_LINKS_KV, links);
    return { links };
  } catch (e: any) { return { links, error: `links to the declaring proclamations not read: ${oneLine(String(e?.message || e), 160)}` }; }
}
/** A declaration's own page is its act's link (an entry read before stays as it is). */
function storeDeclarationLinks(declarations: Declaration[]) {
  const links = kvGet<OrderLinks>(ORDER_LINKS_KV, {}); let added = 0;
  for (const d of declarations) {
    const k = d.type === 'Proclamation' ? `Proc-${d.number}` : d.number;
    if (links[k]?.url || !d.url) continue;
    links[k] = { url: d.url, signed: d.signed, title: d.title }; added++;
  }
  if (added) kvSet(ORDER_LINKS_KV, links);
}

// ───────────────────────── UN: Security Council resolutions in the Digital Library ─────────────────────────
export const unUrl = (year: number, from = 1) => `https://digitallibrary.un.org/search?ln=en&cc=Voting+Data&p=791__a%3AS%2FRES%2F*%28${year}%29&rg=100${from > 1 ? `&jrec=${from}` : ''}&of=xm&ot=001,005,245,791,991,992`;
export const unRecordUrl = (id: string) => `https://digitallibrary.un.org/record/${id}`;
const undocs = (symbol: string) => `https://undocs.org/${symbol.replace(/\s+/g, '')}`;
export interface UnRecord { id: string; symbol: string; number: number; year: number; title: string; voted?: string; edited?: string; subjects: string[]; }
const xmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
/** MARCXML records: 001 id, 005 last edit, 245 title, 791 symbol, 991 subjects, 992 vote date. `total` is the
 *  library's "Search-Engine-Total-Number-Of-Results" comment, which counts the records in this answer (one
 *  page), not every hit; `inPage` counts the complete <record> elements, so a cut answer shows as fewer. */
export function parseUnXml(xml: string): { records: UnRecord[]; total?: number; inPage: number } {
  const total = /Search-Engine-Total-Number-Of-Results:\s*(\d+)/.exec(xml)?.[1];
  const records: UnRecord[] = [];
  const chunks = xml.split('<record>').slice(1);
  for (const chunk of chunks) {
    const fields = (tag: string, code: string) => [...chunk.matchAll(new RegExp(`<datafield tag="${tag}"[^>]*>([\\s\\S]*?)</datafield>`, 'g'))].map((m) => new RegExp(`<subfield code="${code}">([^<]*)</subfield>`).exec(m[1])?.[1]).filter((x): x is string => !!x).map(xmlText);
    const control = (tag: string) => new RegExp(`<controlfield tag="${tag}">([^<]*)</controlfield>`).exec(chunk)?.[1];
    const symbol = fields('791', 'a')[0] || ''; const m = /^S\/RES\/(\d+)\s*\((\d{4})\)$/.exec(symbol.replace(/\s+/g, ''));
    const title = fields('245', 'a')[0];
    if (!m || !title) continue;
    const voted = fields('992', 'a')[0]; const edited = control('005');
    records.push({ id: control('001') || '', symbol: `S/RES/${m[1]} (${m[2]})`, number: Number(m[1]), year: Number(m[2]), title: title.replace(/\s+/g, ' ').trim(), voted: /^\d{4}-\d{2}-\d{2}$/.test(voted || '') ? voted : undefined,
      edited: edited && /^\d{8}/.test(edited) ? `${edited.slice(0, 4)}-${edited.slice(4, 6)}-${edited.slice(6, 8)}` : undefined, subjects: fields('991', 'd') });
  }
  return { records, total: total ? Number(total) : undefined, inPage: chunks.filter((c) => c.includes('</record>')).length };
}
export type UnKind = 'mission' | 'sanctions' | 'panel' | 'reporting' | 'authorization';
export interface UnItem { phrase: string; until: string; final: boolean; kind: UnKind; key: string; targets: string[]; }
const UNTIL = /\buntil (\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{4})/gi;
const PERIOD = /\bfor (?:a|an initial|a further) period of (\w+(?:-\w+)?) months?\b/i;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, 'twenty-one': 21, 'twenty-two': 22, 'twenty-three': 23, 'twenty-four': 24, 'thirty-six': 36 };
/** "12" or "twelve". */
const monthsIn = (w: string) => (/^\d{1,3}$/.test(w) ? Number(w) : NUMBER_WORDS[w.toLowerCase()]) || undefined;
/** A day `n` months on, in UTC; the 31st of a month that has 30 days (or 28) becomes its last day. */
export function addMonths(day: string, n: number) {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)) - 1 + n, d = Number(day.slice(8, 10));
  const ny = y + Math.floor(m / 12), nm = ((m % 12) + 12) % 12;
  return ymd(ny, nm, Math.min(d, new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate()))!;
}
const unKind = (seg: string): UnKind => (/\bsanctions?\b|\bmeasures\b|arms embargo/i.test(seg) ? 'sanctions' : /panel of experts|group of experts|monitoring team/i.test(seg) ? 'panel'
  : /reporting request/i.test(seg) ? 'reporting' : /authori[sz]ation/i.test(seg) ? 'authorization' : 'mission');
const slug = (s: string) => s.toLowerCase().replace(/\b(the|of|on|in|for|and|un|united nations|extension|renewal|final|mandate)\b/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
/** A dated phrase is a deadline only when it names something that lapses unless renewed: a mandate,
 *  sanctions or other measures, an authorization, a panel, a reporting request, a mission or force.
 *  "Appointment of the Prosecutor … until 30 June 2026" (S/RES/2740 (2024)) is a term of office. */
const LAPSES = /\b(mandates?|sanctions?|measures|embargo|authori[sz]ations?|reporting request|panel|group of experts|monitoring team|mission|force|office|operation)\b/i;
/** Countries a resolution concerns, from its subject headings ("SUDAN--POLITICAL CONDITIONS"). */
const subjectCountries = (subjects: string[]) => [...new Set(subjects.flatMap((s) => s.split(/--|-(?=[A-Z])/).map((x) => x.replace(/\b(SITUATION|QUESTION|POLITICAL CONDITIONS)\b/g, '').trim())).flatMap((x) => (countryIdByName(x) ? [countryIdByName(x)!] : [])))];
/** The deadlines a resolution's title sets: each "until <date>" with what it extends. A title with no
 *  date says so (`noDate`: "for a period of 12 months", or an extension with no date); a resolution
 *  that extends nothing sets no deadline. */
export function unItems(title: string, subjects: string[] = []): { items: UnItem[]; noDate?: string } {
  const inner = (/\[(.*)\]\s*$/.exec(title)?.[1] || title).replace(/^on\s+/i, '');
  const items: UnItem[] = []; let prev = 0;
  const subj = subjectCountries(subjects);
  const titleRes = /resolution (\d{3,4}) \(\d{4}\)/i.exec(inner)?.[1];
  for (const m of inner.matchAll(UNTIL)) {
    const until = dmyDate(m[1], m[2], m[3]); let seg = inner.slice(prev, m.index).replace(/^\s*(?:and\s+)?(?:of\s+)?/i, '').trim(); prev = m.index! + m[0].length;
    // "degrading the threat posed by Al-Shabaab and extension of the mandate of …": the date is the extension's.
    const parts = seg.split(/\s+and\s+(?=(?:final\s+)?(?:extension|renewal)\s+of\s)/i);
    if (parts.length > 1 && !/^(?:final\s+)?(?:extension|renewal)\s+of\s/i.test(parts[0])) seg = parts.slice(1).join(' and ');
    if (!until || !seg || !LAPSES.test(seg)) continue;
    const kind = unKind(seg); const named = countriesIn(seg); const targets = named.length ? named : subj;
    const acr = /\(([A-Z][A-Z0-9]*(?: [A-Z][A-Z0-9]*)?)\)/.exec(seg)?.[1];
    const res = /resolution (\d{3,4}) \(\d{4}\)/i.exec(seg)?.[1] || titleRes;
    const iso = targets.length === 1 ? targets[0].slice(8) : undefined;
    const key = acr ? `acr:${acr}` : (kind === 'sanctions' || kind === 'panel' || kind === 'authorization') && iso ? `${kind}:${iso}` : kind === 'reporting' && res ? `reporting:${res}` : res ? `${kind}:res${res}` : `${kind}:${slug(seg)}`;
    const phrase = seg.replace(/^(?:final\s+)?(?:extension|renewal)\s+of\s+/i, '');
    items.push({ phrase: phrase.charAt(0).toUpperCase() + phrase.slice(1), until, final: /\bfinal extension\b/i.test(seg), kind, key, targets });
  }
  if (items.length) return { items };
  const period = PERIOD.exec(inner)?.[0];
  if (period) return { items, noDate: `“${period}”: the title gives no end date` };
  if (/\b(extension|renewal|extends?|renews?)\b/i.test(inner)) return { items, noDate: 'an extension with no end date in the title' };
  return { items };
}
type UnLink = { item: UnItem; r: UnRecord; computed?: string };
/** A title that gives "for a period of N months" and no date: its date counted from the vote, or from the end of
 *  the mandate it extends (the last item with the same key, when it ends on or after the vote or at most 30 days
 *  before it), keyed as an "until" item from that title would be, so a later dated resolution continues it. A
 *  record with no vote date gives none. */
function periodItems(r: UnRecord, byKey: Map<string, UnLink[]>): UnLink[] {
  const m = PERIOD.exec(r.title); const n = m ? monthsIn(m[1]) : undefined;
  if (!m || !n || !r.voted) return [];
  return unItems(r.title.replace(PERIOD, 'until 1 Jan. 2000'), r.subjects).items.map((it) => {
    const prev = byKey.get(it.key)?.at(-1)?.item.until;
    const fromEnd = !!prev && prev >= addDays(r.voted!, -30);
    const from = fromEnd ? prev! : r.voted!;
    return { item: { ...it, until: addMonths(from, n) }, r, computed: `${n} month${n === 1 ? '' : 's'} from ${fromEnd ? 'the end of the previous mandate' : 'the adoption'} on ${longDay(from)}` };
  });
}
/** Every mandate the resolutions read set a date for: each date a later resolution replaced
 *  ("renewed until …"), the latest one open, an extension the Council called final ended once its date
 *  passed; and the resolutions that give no date. `periods: false` reads as before the computed dates
 *  (the upgrade's comparison). */
export function unDeadlines(records: UnRecord[], today: string, o: { periods?: boolean } = {}) {
  const deadlines: Deadline[] = []; const noDeadline: NoDeadline[] = []; let thematic = 0;
  const byKey = new Map<string, UnLink[]>();
  const add = (x: UnLink) => (byKey.get(x.item.key) || byKey.set(x.item.key, []).get(x.item.key)!).push(x);
  for (const r of [...records].sort((a, b) => (a.voted || '').localeCompare(b.voted || '') || a.number - b.number)) {
    const { items, noDate } = unItems(r.title, r.subjects);
    const period = o.periods !== false && noDate && !items.length ? periodItems(r, byKey) : [];
    // Listed for a year after the vote: an older one has been replaced or run out.
    if (noDate && !period.length && (!r.voted || r.voted >= addDays(today, -365))) noDeadline.push({ src: 'un', item: `un:${r.symbol}`, name: `${r.symbol}: ${(/\[(.*)\]\s*$/.exec(r.title)?.[1] || r.title).replace(/^on\s+/i, '')}`, why: `No date to read: ${noDate}${r.voted ? '' : ' (and the record has no vote date to count from)'}`, targets: subjectCountries(r.subjects), url: unRecordUrl(r.id), date: r.voted });
    if (!items.length && !noDate) thematic++;
    for (const it of items) add({ item: it, r });
    for (const x of period) add(x);
  }
  for (const [key, chain] of byKey) {
    const dates = new Map<string, UnLink>();
    for (const x of chain) dates.set(x.item.until, x); // the same date set again: the latest resolution
    const list = [...dates.values()];
    list.forEach((x, i) => {
      const next = list[i + 1];
      const kind: UnKind = x.item.kind;
      const d: Deadline = {
        src: 'un', item: `un:${key}`, date: x.item.until, name: x.item.phrase, targets: x.item.targets, kind, flags: x.computed ? ['computed'] : [], expected: x.item.final ? 'end' : 'renewal', ...(x.computed ? { computed: x.computed } : {}),
        act: { label: x.r.symbol, url: undocs(x.r.symbol.replace(' ', '')) }, last: { label: `Resolution ${x.r.symbol}, adopted`, date: x.r.voted, url: unRecordUrl(x.r.id) }, url: unRecordUrl(x.r.id), firstSeen: today,
      };
      if (next) d.outcome = next.item.until > x.item.until
        ? { kind: 'renewed', text: `Renewed until ${longDay(next.item.until)} by ${next.r.symbol}`, newDate: next.item.until, at: next.r.voted || today, url: unRecordUrl(next.r.id), act: next.r.symbol }
        : { kind: 'changed', text: `Date changed to ${longDay(next.item.until)} by ${next.r.symbol}`, newDate: next.item.until, at: next.r.voted || today, url: unRecordUrl(next.r.id), act: next.r.symbol };
      else if (x.item.final && x.item.until < today) d.outcome = { kind: 'ended', text: `Ended: ${x.r.symbol} called the extension to ${longDay(x.item.until)} final`, at: x.item.until, url: unRecordUrl(x.r.id), act: x.r.symbol };
      deadlines.push(d);
    });
  }
  return { deadlines: keepRecent(deadlines, today), noDeadline, thematic };
}
/** Numbers missing from a year's run of resolutions (the library catalogues each within days to weeks). */
export function missingNumbers(records: UnRecord[], year: number) {
  const nums = records.filter((r) => r.year === year).map((r) => r.number).sort((a, b) => a - b);
  const out: number[] = []; for (let i = 1; i < nums.length; i++) for (let n = nums[i - 1] + 1; n < nums[i] && out.length < 20; n++) out.push(n);
  return out;
}
/** Records a page of the library's search holds (`rg` in unUrl). */
const UN_PAGE = 100;
/** A year's resolutions, page by page while a page comes back full (the library gives no count of all the
 *  hits). An answer cut short (fewer complete records than its own comment counts) or a sixth full page is
 *  a failure, so the last good copy stays in use. A record without a symbol or a title is not a resolution
 *  to read, and is passed over. */
async function readUnYear(year: number, ctx: Pick<JobContext, 'maxAgeSec'>) {
  return readDaily(`due:un-res:${year}`, ctx.maxAgeSec, async () => {
    const records: UnRecord[] = [];
    for (let from = 1; from <= 4 * UN_PAGE + 1; from += UN_PAGE) {
      const xml = await fetchText(unUrl(year, from), { Accept: 'application/xml' }, 45000);
      // A year with no resolution yet is an empty <collection>; a page of another kind (an error or a check page) is no
      // reading. The error says in words what came instead (server/cache.ts), never the answer itself.
      if (!/<collection\b/.test(xml)) throw new Error(`UN Digital Library ${year}: ${whatCameInstead(xml)}, not a MARCXML record list; the last good copy stays in use`);
      const page = parseUnXml(xml);
      if (page.total !== undefined && page.inPage < page.total) throw new Error(`UN Digital Library ${year}: the answer was cut short (${page.inPage} of the ${page.total} records it announced); the last good copy stays in use`);
      records.push(...page.records);
      if (page.inPage < UN_PAGE) return records;
    }
    throw new Error(`UN Digital Library ${year}: more than ${5 * UN_PAGE} records, more than a year of resolutions; the last good copy stays in use`);
  });
}

// ───────────────────────── Grading ─────────────────────────
// Importance = what lapses (base) + how much the target economy matters (its share of world GDP, as
// every calendar event: 0 to +3; graded by the target, never by the EU, the UN or the United States
// that set the deadline) + the largest of: the breadth of an EU regime's trade, finance and energy
// measures (+1 for 3 kinds or more, +2 for 10 or more), the listings under it (+1 from 100, +2 from
// 1,000 on the imposer's own list) and +1 for a thematic regime that applies worldwide.
function baseOf(d: Pick<Deadline, 'src' | 'kind'>): [number, string] {
  if (d.src === 'eu') return [4, 'EU sanctions regime: lapses unless all 27 governments agree to renew it'];
  if (d.src === 'us') return [4, 'US national emergency (most are the legal basis of a sanctions or tariff programme): ends unless the President continues it'];
  if (d.kind === 'mission') return [4, 'UN mandate: ends unless the Security Council renews it'];
  if (d.kind === 'sanctions') return [4, 'UN sanctions measures: end unless the Security Council renews them'];
  if (d.kind === 'authorization') return [3, 'Security Council authorization: ends unless renewed'];
  return [2, d.kind === 'panel' ? 'Mandate of a UN panel of experts' : 'Security Council reporting request'];
}
/** The listings under a deadline; `notCounted` says why there is no count to grade by (never a fallback to
 *  a count that is not the regime's own); null when the sanctions lists have not been read since the start. */
type Listings = { n: number; what: string } | { notCounted: string } | null | undefined;
type Graded = Pick<Deadline, 'src' | 'kind' | 'codes' | 'targets' | 'item' | 'name'>;
/** Offline checks: listings as the sanctions lists would give them. */
let listingsStub: ((d: Graded) => Listings) | null = null;
function listingsOf(d: Graded): Listings {
  // A UN mission, authorization or reporting request has no listings under it: only sanctions and their panels do.
  if (d.src === 'un' && d.kind !== 'sanctions' && d.kind !== 'panel') return undefined;
  // A regime whose programme code another shares: its own record's asset-freeze entries, never the code's total.
  if (d.src === 'eu') {
    const own = kvGet<Record<string, OwnList>>(EU_LISTINGS_KV, {})[d.item.slice(3)];
    if (own?.count !== undefined) return own.count ? { n: own.count, what: `asset-freeze entries in the Sanctions Map's record of ${d.name}, read ${longDay(own.readAt!)}` } : undefined;
    if (own) return { notCounted: `Listings not counted: the Sanctions Map's record of this regime could not be read (${own.why}), and the EU list's count by programme code would include another regime's` };
  }
  if (listingsStub) return listingsStub(d);
  if (!sanctionsStatus()) return null; // the lists have not been read since the start
  if (d.src === 'eu') {
    if (!d.codes?.length) return undefined;
    const n = regimesOf('EU').filter((r) => d.codes!.includes(r.program)).reduce((a, r) => a + r.count, 0);
    return n ? { n, what: `entries on the EU consolidated list under ${d.codes.join(', ')}` } : undefined;
  }
  const iso = d.targets[0]?.slice(8); if (!iso) return undefined;
  const list = d.src === 'us' ? 'US' : 'UN'; const n = sanctionsFor(iso)?.listings?.[list] || 0;
  return n ? { n, what: `${list === 'US' ? 'OFAC' : 'UN'} listings connected to ${getEntity(d.targets[0])?.name || iso}` } : undefined;
}
export function gradeDeadline(d: Graded & Pick<Deadline, 'measures'>) {
  const [base, why] = baseOf(d);
  const reach: [number, string][] = [];
  const other = otherMeasures(d.measures).length;
  if (other >= 10) reach.push([2, `Broad trade, finance and energy measures (${other} kinds)`]); else if (other >= 3) reach.push([1, `Trade or finance measures (${other} kinds)`]);
  const l = listingsOf(d);
  if (l && 'n' in l) { if (l.n >= 1000) reach.push([2, `${l.n.toLocaleString('en-US')} ${l.what}`]); else if (l.n >= 100) reach.push([1, `${l.n.toLocaleString('en-US')} ${l.what}`]); }
  if ((d.src === 'eu' && d.kind === 'thematic') || (d.src === 'us' && !d.targets.length)) reach.push([1, 'Applies worldwide (thematic, aimed at no one country)']);
  const best = reach.sort((a, b) => b[0] - a[0])[0];
  const extra: [number, string][] = best ? [best] : l === null && d.targets.length ? [[0, 'Listings not counted: the sanctions lists have not been read since the terminal started']] : l && 'notCounted' in l ? [[0, l.notCounted]] : [];
  return grade(base, why, d.targets, extra);
}

// ───────────────────────── Calendar events ─────────────────────────
const SRC_TITLE: Record<DueSource, string> = { eu: 'EU sanctions', us: 'US', un: 'UN Security Council' };
export function deadlineTitle(d: Deadline) {
  if (d.src === 'eu') return `${SRC_TITLE.eu}: ${d.name} — applies until ${longDay(d.date)} unless renewed`;
  if (d.src === 'us') return `${SRC_TITLE.us}: ${d.name} (${d.act?.label.replace(/^Declared by /, '')}) — ends on ${longDay(d.date)} unless the President continues it`;
  return `${SRC_TITLE.un}: ${d.name} — until ${longDay(d.date)}${d.expected === 'end' ? ', an extension the Council called final' : ' unless renewed'}`;
}
/** What the calendar, the warning and the changes say of a date counted from a period of months. */
export const computedNote = (d: Pick<Deadline, 'computed'>) => `To verify: the date is computed (${d.computed}); the title gives no end date`;
export const expectedText = (d: Pick<Deadline, 'expected'>) => (d.expected === 'end' ? 'Expected: end (the Council called this extension final)' : 'Expected: renewal');
/** The Act's 90-day window before a US anniversary, in words: "opens on <day>", or "opened on <day>" once that day has passed. */
export const windowText = (date: string, today: string) => { const opens = addDays(date, -90); return `The 90-day window for a continuation notice ${opens < today ? 'opened' : 'opens'} on ${longDay(opens)}`; };
/** What the calendar says of a past deadline with no outcome: no new date read yet. */
export const pendingText = (d: Pick<Deadline, 'src'>) => (d.src === 'us' ? 'No continuation notice read yet' : 'No new date read yet');
const toInfo = (d: Deadline, s: SourceState): DeadlineInfo => {
  const { firstSeen: _f, ...rest } = d;
  return { ...rest, imposer: DUE_SOURCES[d.src].imposer, rule: DUE_SOURCES[d.src].rule, readAt: s.readAt, fetchedAt: s.fetchedAt, stale: s.stale,
    ...(d.src === 'us' ? { windowOpens: addDays(d.date, -90), noticeDays: s.noticeDays ? `${s.noticeDays[0]} to ${s.noticeDays[1]} days` : undefined } : {}) };
};
/** Every deadline as a calendar event: from 45 days back (with its outcome) to the furthest date read
 *  (EU expiry dates run to 2031: a window of their own, not the calendar's 120 days). */
export function deadlineEvents(nowMs = Date.now()): CalEvent[] {
  const today = isoDay(nowMs); const from = addDays(today, -LOOK_BACK_DAYS);
  const out: CalEvent[] = [];
  for (const src of Object.keys(DUE_SOURCES) as DueSource[]) {
    const s = dueState(src); if (!s) continue;
    for (const d of s.deadlines) {
      if (d.date < from) continue;
      const g = gradeDeadline(d);
      const asRead = s.stale && s.fetchedAt ? `as read on ${s.fetchedAt.slice(0, 10)}: the source could not be read since` : `read ${s.readAt?.slice(0, 10) || '—'}`;
      // The expected outcome is the calendar's result column until there is one (and the warning's first words).
      const note = [
        d.flags.includes('computed') ? computedNote(d) : undefined,
        d.flags.includes('far') ? `More than ${FAR_MONTHS} months ahead when read: check the date against the Council decision` : undefined,
        d.flags.includes('far') ? d.verify : d.flags.includes('confirmed') ? d.confirmed?.text : undefined,
        d.measures?.length ? `Measures: ${d.measures.slice(0, 8).join(', ')}${d.measures.length > 8 ? `, and ${d.measures.length - 8} more` : ''}` : undefined,
        d.act ? d.act.label : undefined,
        d.src === 'us' && !d.outcome ? windowText(d.date, today) : undefined,
      ].filter(Boolean).join(' · ');
      out.push({
        id: `due:${d.item}:${d.date}`, kind: 'deadline', title: deadlineTitle(d), placeIds: [...new Set([...d.targets, DUE_SOURCES[src].imposer])], start: d.date, allDay: true,
        basis: d.flags.includes('far') || d.flags.includes('computed') ? 'to-verify' : 'official-live', basisNote: `${DUE_SOURCES[src].label} (${asRead}). ${DUE_SOURCES[src].rule}`, sourceId: DUE_SOURCES[src].sourceId, url: d.act?.url || d.url,
        ...g, status: d.outcome ? 'released' : d.date < today ? 'result-pending' : 'scheduled',
        result: d.outcome ? { headline: d.outcome.text, sourceId: DUE_SOURCES[src].sourceId, retrievedAt: s.fetchedAt || s.readAt || '', url: d.outcome.url, readNote: `Dated ${longDay(d.outcome.at)} by the ${DUE_SOURCES[src].label}${d.outcome.act ? ` (${d.outcome.act})` : ''}` } : undefined,
        note: note || undefined, deadline: toInfo(d, s),
      } as CalEvent);
    }
  }
  return out;
}

// ───────────────────────── Changes ─────────────────────────
const entitiesOf = (d: Pick<Deadline, 'targets' | 'src'>) => [...new Set([...d.targets, DUE_SOURCES[d.src].imposer])];
/** Changes a source's deadlines carry: one for each outcome, and one when an item is first read (a new
 *  EU regime with an expiry date, a new UN mandate, a US emergency read from its declaration). A US
 *  emergency known only from its notices is first read from its first continuation notice, whose
 *  "continued until" change says it all: no second change for it. */
export function outcomeChanges(src: DueSource, deadlines: Deadline[]): Change[] {
  const out: Change[] = []; const first = new Map<string, Deadline>();
  for (const d of deadlines) if ((src !== 'us' || d.declaredIn) && (!first.has(d.item) || d.date < first.get(d.item)!.date)) first.set(d.item, d);
  for (const d of deadlines) {
    if (!d.outcome) continue;
    const g = gradeDeadline(d); const o = d.outcome;
    // An end the Council announced (a "final extension") is the expected outcome: no higher than the deadline.
    const announced = o.kind === 'ended' && d.expected === 'end';
    const importance = o.kind === 'renewed' ? g.importance - 1 : (o.kind === 'removed' || o.kind === 'ended') && !announced ? g.importance + 1 : g.importance;
    const what = d.src === 'eu' ? `EU sanctions — ${d.name}` : d.src === 'us' ? `US — ${d.name} (${d.act?.label.replace(/^Declared by /, '')})` : `UN Security Council — ${d.name}`;
    out.push({
      key: `deadline:${o.kind}:${d.item}:${d.date}${o.newDate ? `:${o.newDate}` : ''}`, kind: 'deadline', entityIds: entitiesOf(d), grp: `deadline-outcome:${d.item}:${d.date}`,
      title: `${o.kind === 'renewed' ? (d.src === 'us' ? `Continued until ${longDay(o.newDate!)}` : `Renewed until ${longDay(o.newDate!)}`) : o.kind === 'changed' ? 'Date changed' : o.kind === 'removed' ? 'No longer listed' : 'Ended'}: ${what}`,
      detail: `${o.text}. It was due ${longDay(d.date)}${d.computed ? ` (a computed date: ${d.computed})` : ''}.${o.act ? ` ${o.act}.` : ''} Importance ${Math.max(1, Math.min(10, importance))}/10 · ${g.importanceWhy.join(' · ')}${o.kind === 'renewed' ? ' (one lower: the usual outcome)' : announced ? ' (the end the Council announced)' : o.kind === 'removed' || o.kind === 'ended' ? ' (one higher: a lapse is not the usual outcome)' : ''}`,
      url: o.url || d.url, sourceId: DUE_SOURCES[src].sourceId, quality: 'official', importance, at: o.at,
    });
  }
  for (const d of first.values()) {
    const g = gradeDeadline(d);
    out.push({
      key: `deadline:new:${d.item}`, kind: 'deadline', entityIds: entitiesOf(d), grp: `deadline-new:${d.item}`,
      title: `New deadline: ${deadlineTitle(d)}`, detail: `${DUE_SOURCES[src].rule}${d.computed ? ` ${computedNote(d)}.` : ''} Importance ${g.importance}/10 · ${g.importanceWhy.join(' · ')}`,
      url: d.act?.url || d.url, sourceId: DUE_SOURCES[src].sourceId, quality: 'official', importance: Math.max(1, g.importance - 1), at: d.last?.date || d.firstSeen,
    });
  }
  return out;
}
/** Record the items this producer has not posted before. Its first call is a silent baseline (called
 *  only after a complete reading). At most `cap` are recorded one by one in a run, the rest as one
 *  summary; a run after the terminal was off marks them late, the summary too: lateChange words why the
 *  same way for each (not running, asleep, or the source not read, as the job's run judges it), and the
 *  summary keeps its importance. */
export function postNew(producer: string, items: Change[], o: { lateSince?: number; cap?: number; summary: (rest: Change[]) => Change }) {
  const k = `due:posted:${producer}`;
  const seen = kvGet<string[] | null>(k, null);
  const current = items.map((c) => c.key);
  if (seen === null) { kvSet(k, current); return { baseline: true, recorded: 0 }; }
  const set = new Set(seen); const fresh = items.filter((c) => !set.has(c.key));
  const cap = o.cap ?? 20; let recorded = 0;
  const late = (c: Change, floor?: number) => (o.lateSince !== undefined ? lateChange(c, o.lateSince, undefined, floor) : c);
  for (const c of fresh.slice(0, cap)) if (recordChange(late(c))) recorded++;
  const sum = fresh.length > cap ? o.summary(fresh.slice(cap)) : undefined;
  if (sum && recordChange(late(sum, sum.importance))) recorded++; // the summary keeps its importance (lateChange's floor): its text says no other
  const cur = new Set(current);
  kvSet(k, [...current, ...seen.filter((x) => !cur.has(x)), ...fresh.map((c) => c.key).filter((x) => !cur.has(x))].slice(0, 20000));
  return { baseline: false, recorded };
}
/** The summary of what is over the cap. Its titles are cut at 760 characters, so the sentence a late
 *  reading adds (postNew) still fits in the 1,000 a change's detail keeps. */
const summaryOf = (src: DueSource, what: string) => (rest: Change[]): Change => {
  const titles = rest.slice(0, 8).map((c) => c.title).join('; ');
  return {
    key: `deadline:summary:${src}:${what}:${rest[0].key}:${rest.length}`, kind: 'deadline', entityIds: [...new Set(rest.flatMap((c) => c.entityIds))].slice(0, 40),
    title: `${rest.length} more ${what} from the ${DUE_SOURCES[src].label} in one reading`, detail: `${titles.length > 760 ? `${titles.slice(0, 760)}…` : `${titles}${rest.length > 8 ? '…' : ''}`}. The DUE view lists each.`,
    sourceId: DUE_SOURCES[src].sourceId, quality: 'official', importance: 4, at: new Date().toISOString(),
  };
};
/** Did the terminal being off or asleep delay this reading? Then what it finds is marked late: a recorded
 *  gap ended more than an hour after the reading was due (the last good run plus the day). A restart or a
 *  night's sleep between two readings made on time delays nothing, and marks nothing late. */
export const lateSince = (ctx: Pick<JobContext, 'lastSuccessAt'>, everyMs = DAY) => (ctx.lastSuccessAt !== undefined && gaps().some((g) => Date.parse(g.to) > ctx.lastSuccessAt! + everyMs + HOUR) ? ctx.lastSuccessAt : undefined);

// ───────────────────────── The jobs ─────────────────────────
/** `stale`: the data is an older copy (labelled with its date); `incomplete`: a secondary part (the links to the
 *  declaring orders) could not be read. Either way the run is not fresh and is tried again soon. */
type Reading = { state: SourceState; fetchedAt: string; stale: boolean; why?: string; incomplete?: boolean; newest?: string; detail: string; counts: Record<string, number>;
  /** An upgrade's first runs: keys added to what this producer has posted, silently, before the new ones are recorded. */ silent?: string[] };
/** The Data page's line is at most 600 characters: a longer detail is cut at a word, never in the middle of one. */
const cutDetail = (t: string, max = 600) => { if (t.length <= max) return t; const cut = t.slice(0, max - 1), sp = cut.lastIndexOf(' '); return `${(sp >= max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, '')}…`; };
async function finishRead(src: DueSource, ctx: JobContext, r: Reading): Promise<JobResult> {
  const prev = dueState(src);
  const changes = outcomeChanges(src, r.state.deadlines);
  const late = lateSince(ctx);
  if (r.silent?.length) { const k = `due:posted:due-${src}`; const seen = kvGet<string[] | null>(k, null); if (seen) { const had = new Set(seen); kvSet(k, [...seen, ...r.silent.filter((x) => !had.has(x))]); } }
  const posted = postNew(`due-${src}`, changes, { lateSince: late, summary: summaryOf(src, 'deadline changes') });
  const s: SourceState = { ...r.state, readAt: new Date(ctx.now).toISOString(), fetchedAt: r.fetchedAt, stale: r.stale, newest: r.newest, counts: r.counts, error: r.why, errorAt: r.why ? new Date(ctx.now).toISOString() : undefined };
  saveState(src, s);
  const sig = (x: SourceState | null) => JSON.stringify((x?.deadlines || []).map((d) => [d.item, d.date, d.outcome?.kind, d.outcome?.newDate, d.name, d.measures?.length, d.flags.join()]));
  const changed = sig(prev) !== sig(s) || posted.recorded > 0;
  if (changed) { runJobSoon('calendar', 30_000); runJobSoon('deadline-warnings', 60_000); publish('deadlines'); }
  return { detail: cutDetail(`${r.detail}${posted.baseline ? '; first reading on this database: recorded silently' : posted.recorded ? `; ${posted.recorded} change${posted.recorded === 1 ? '' : 's'} recorded${late !== undefined ? ' (late)' : ''}` : ''}`),
    fresh: !r.stale && !r.incomplete, fetchedAt: r.fetchedAt, newest: r.newest, recorded: posted.recorded, changed: posted.recorded > 0, counts: r.counts };
}
function failed(src: DueSource, e: unknown): never {
  const s = dueState(src) || emptyState(); s.error = String((e as any)?.message || e).slice(0, 300); s.errorAt = new Date().toISOString(); saveState(src, s);
  throw e;
}

export async function runEu(ctx: JobContext): Promise<JobResult> {
  let r: Awaited<ReturnType<typeof readEu>>;
  try { r = await readEu(ctx); } catch (e) { failed('eu', e); }
  const today = isoDay(ctx.now); const prev = dueState('eu');
  // A copy older than this run (the source failed): the deadlines stay as last read, labelled with that date.
  // The copy merged last time, served again (a restart or "Run now" within the day): not a new reading, so
  // a regime it lacks is not counted absent a second time ("two readings in a row" means two copies read).
  const sameCopy = !!prev?.deadlines.length && prev.fetchedAt === r.fetchedAt;
  const state = (r.stale || sameCopy) && prev?.deadlines.length ? { ...prev } : mergeEu(prev, r.data, today);
  kvSet(EU_REGIMES_KV, { fetchedAt: r.fetchedAt, regimes: r.data });
  // Each other part (the regimes' own lists) is part of the reading: when one fails the run is not fresh and is
  // tried again soon, and what earlier readings kept stands meanwhile. An older copy of the Map asks for nothing more.
  // A problem in the Data page's detail names the regime by its number (the line is short); the DUE view's note by its name.
  const problems: string[] = [], problemNotes: string[] = []; let own = '';
  const problem = (short: string, long: string) => { problems.push(short); problemNotes.push(long); };
  if (!r.stale) {
    const o = await readOwnLists(r.data);
    if (o.read.length) own = `; records read at ${o.read[0].at.slice(11, 16)} UTC for the own asset-freeze lists of regimes sharing a programme code: ${o.read.map((x) => `${x.r.id} (${x.count.toLocaleString('en-US')}${x === o.read[0] ? ` entr${x.count === 1 ? 'y' : 'ies'}` : ''})`).join(', ')}`;
    else if (o.want.length && !o.failed.length) own = `; ${o.want.length} regime${o.want.length === 1 ? '' : 's'} sharing a programme code graded by ${o.want.length === 1 ? 'its' : 'their'} own asset-freeze list${o.want.length === 1 ? '' : 's'}, none amended since read`;
    for (const x of o.failed) {
      const then = x.kept ? `its count of ${x.kept.count!.toLocaleString('en-US')}, read ${longDay(x.kept.readAt!)}, stays in use` : 'not graded by its listings until it is read';
      problem(`the Map's record of regime ${x.r.id} not read (${x.why}): ${then}`, `The Sanctions Map's record of ${x.r.name} could not be read (${x.why}): ${then}`);
    }
  }
  // The Official Journal's answers kept, on whichever deadlines this run built (a new copy merged, or the stored
  // ones), then the far dates with no answer asked, one after the other.
  const answers = kvGet<Record<string, Confirmation>>(EU_CONFIRMED_KV, {});
  applyConfirmations(state.deadlines, answers);
  const ojActs = kvGet<Record<string, OjAct>>(EU_OJ_ACTS_KV, {});
  let asked = 0;
  for (const d of toAsk(state.deadlines, answers)) {
    const key = `${d.item}:${d.date}`;
    try { answers[key] = await confirmInJournal(d, (baseCelex(d.act?.url) as { celex: string }).celex, ojActs); asked++; applyConfirmations([d], { [key]: answers[key] }); }
    catch (e: any) { const why = oneLine(String(e?.message || e), 200); problem(`regime ${d.item.slice(3)}'s ${longDay(d.date)} not checked in the Official Journal (${why})`, `${d.name} (${longDay(d.date)}) not checked in the Official Journal: ${why}`); }
  }
  const openKeys = new Set(state.deadlines.filter((d) => !d.outcome).map((d) => `${d.item}:${d.date}`));
  kvSet(EU_CONFIRMED_KV, Object.fromEntries(Object.entries(answers).filter(([k]) => openKeys.has(k))));
  kvSet(EU_OJ_ACTS_KV, Object.fromEntries(Object.entries(ojActs).filter(([, a]) => a.readAt >= new Date(ctx.now - KEEP_DAYS * DAY).toISOString())));
  const withDate = r.data.filter((x) => x.until);
  const newest = r.data.map((x) => x.amended).filter((x): x is string => !!x).sort().at(-1);
  const far = state.deadlines.filter((d) => !d.outcome && d.flags.includes('far'));
  const confirmed = state.deadlines.filter((d) => !d.outcome && d.flags.includes('confirmed'));
  const ownN = Object.values(kvGet<Record<string, OwnList>>(EU_LISTINGS_KV, {})).filter((x) => x.count !== undefined).length;
  const passed = state.deadlines.filter((d) => !d.outcome && d.date < today);
  state.notes = [EU_MAP_DISCLAIMER, ...(far.length ? [`More than ${FAR_MONTHS} months ahead, to verify against the Council decision: ${far.map((d) => `${d.name} (${longDay(d.date)}${d.verify ? `: ${d.verify}` : ''})`).join('; ')}`] : []), ...problemNotes];
  return finishRead('eu', ctx, { state, fetchedAt: r.fetchedAt, stale: r.stale, why: r.why, newest, incomplete: problems.length > 0,
    detail: `${r.data.length} regimes, ${withDate.length} with an expiry date${passed.length ? `; ${passed.length} past with no new date read yet` : ''}${confirmed.length ? `; ${confirmed.length} date${confirmed.length === 1 ? '' : 's'} confirmed in the Official Journal` : ''}${far.length ? `; ${far.length} more than ${FAR_MONTHS} months ahead, to verify` : ''}${newest ? `; last amendment ${newest}` : ''}${own}${r.stale ? `; older copy of ${r.fetchedAt.slice(0, 10)} (${r.why})` : ''}${problems.length ? `; ${problems.join('; ')}` : ''}`,
    counts: { regimes: r.data.length, withExpiry: withDate.length, pastNoNewDate: passed.length, toVerify: far.length, confirmed: confirmed.length, journalAsked: asked, ownLists: ownN } });
}

export async function runUs(ctx: JobContext): Promise<JobResult> {
  let r: Awaited<ReturnType<typeof readUs>>;
  try { r = await readUs(ctx); } catch (e) { failed('us', e); }
  const today = isoDay(ctx.now); const since = usSince(ctx.now);
  // Each other part (the declarations, the search by act, the links) is part of the reading: when one fails, or
  // only an older copy of it is served, the run is not fresh and is tried again soon, and what earlier
  // readings kept stands meanwhile.
  const problems: string[] = [];
  const kept = kvGet<Record<string, Declaration>>(DECLARATIONS_KV, {});
  try {
    const d = await readDeclarations(ctx);
    for (const x of d.data) kept[orderKey(declOrder(x))] = x;
    if (d.stale) problems.push(`declarations: older copy of ${d.fetchedAt.slice(0, 10)} (${oneLine(d.why || '', 240)})`);
  } catch (e: any) { problems.push(`declarations not read: ${oneLine(String(e?.message || e), 160)}`); }
  const declarations = Object.values(kept);
  storeDeclarationLinks(declarations);
  const named = (type: Order['type']) => [...new Set(r.data.filter((n) => n.order?.type === type).map((n) => n.order!.number))];
  for (const l of [await orderLinks(named('Executive Order')), await proclamationLinks(named('Proclamation'))]) if (l.error) problems.push(l.error);
  const links = kvGet<OrderLinks>(ORDER_LINKS_KV, {});
  // The search by act: a joint notice continues acts its summary does not name first.
  const perAct = kvGet<PerActState>(PER_ACT_KV, { asked: [], ties: {} });
  const asks = perActAsks(usDeadlines(r.data, today, links, declarations, perAct.ties).deadlines, today, perAct.asked);
  let tiedNow = 0;
  if (asks.length) {
    try {
      const p = await readPerAct(asks, ctx);
      tiedNow = tieNotices(asks, p.data, perAct.ties);
      if (p.stale) problems.push(`search by act: older copy of ${p.fetchedAt.slice(0, 10)} (${oneLine(p.why || '', 240)})`);
      else perAct.asked = [...new Set([...perAct.asked, ...asks.filter((a) => a.once).map((a) => `${a.item}:${a.date}`)])].slice(-500);
      kvSet(PER_ACT_KV, perAct);
    } catch (e: any) { problems.push(`search by act not read: ${oneLine(String(e?.message || e), 160)}`); }
  }
  const u = usDeadlines(r.data, today, links, declarations, perAct.ties);
  // The Federal Register's own date for an order or proclamation it has: a disagreement with the date read from the notice is flagged.
  for (const d of u.deadlines) { const k = /^us:(?:EO-(\d+)|(Proc-\d+))$/.exec(d.item); const signed = k ? links[k[1] || k[2]]?.signed : undefined; if (signed && d.declared && signed !== d.declared && !d.flags.includes('date-differs')) d.flags.push('date-differs'); }
  // A kept declaration that has left the years searched goes once its emergency has no open anniversary.
  const openItems = new Set(u.deadlines.filter((d) => !d.outcome && d.date >= addDays(today, -LOOK_BACK_DAYS)).map((d) => d.item));
  for (const [k, d] of Object.entries(kept)) if (d.published < since && !openItems.has(`us:${k}`)) delete kept[k];
  kvSet(DECLARATIONS_KV, kept);
  const prev = dueState('us');
  const keepFirst = new Map((prev?.deadlines || []).map((d) => [`${d.item}:${d.date}`, d.firstSeen]));
  for (const d of u.deadlines) d.firstSeen = keepFirst.get(`${d.item}:${d.date}`) || today;
  // The upgrade's first complete run: what main's reading (one phrase, no declaration, no search by act) would
  // not have made is added silently (the new emergencies' 'new' changes, the joint notice's renewals); a notice
  // main's reading would have recorded as new is still recorded.
  let silent: string[] | undefined;
  if (!kvGet<boolean>(US_UPGRADE_KV, false)) {
    const legacy = new Set(outcomeChanges('us', usDeadlines(r.data.filter((n) => !JOINT_TITLE.test(n.title)), today, links).deadlines).map((c) => c.key));
    silent = outcomeChanges('us', u.deadlines).map((c) => c.key).filter((k) => !legacy.has(k));
  }
  const open = u.deadlines.filter((d) => !d.outcome);
  const coming = open.filter((d) => d.date >= today); const firsts = coming.filter((d) => d.declaredIn && d.last?.date === d.declaredIn.date).length;
  const passed = open.filter((d) => d.date < today && d.date >= addDays(today, -LOOK_BACK_DAYS));
  const newest = [...r.data.map((n) => n.published), ...declarations.map((d) => d.published)].sort().at(-1);
  const declCount = declarations.filter((d) => d.published >= since).length;
  const state: SourceState = { ...emptyState(), deadlines: u.deadlines, noDeadline: u.noDeadline, noticeDays: u.spread,
    notes: [...problems, ...(u.unread ? [`${u.unread} notice${u.unread === 1 ? '' : 's'} could not be tied to a declaring order`] : [])] };
  const res = await finishRead('us', ctx, { state, fetchedAt: r.fetchedAt, stale: r.stale, why: r.why, incomplete: problems.length > 0, newest, silent,
    detail: `${r.data.length} continuation notices and ${declCount} declaration${declCount === 1 ? '' : 's'} since ${since}; ${coming.length} emergencies with a coming anniversary${firsts ? ` (${firsts} the first anniversary of a declaration)` : ''}${passed.length ? `; ${passed.length} anniversary passed with no notice read yet` : ''}${u.spread ? `; notices came ${u.spread[0]} to ${u.spread[1]} days before their anniversary` : ''}${asks.length ? `; ${asks.length} act${asks.length === 1 ? '' : 's'} searched for by number${tiedNow ? ` (${tiedNow} notice${tiedNow === 1 ? '' : 's'} tied)` : ''}` : ''}${newest ? `; newest notice or declaration ${newest}` : ''}${problems.length ? `; ${problems.join('; ')}` : ''}${r.stale ? `; older copy of ${r.fetchedAt.slice(0, 10)} (${r.why})` : ''}`,
    counts: { notices: r.data.length, declarations: declCount, emergencies: new Set(u.deadlines.map((d) => d.item)).size, pastNoNotice: passed.length, actsSearched: asks.length } });
  if (silent && res.fresh) kvSet(US_UPGRADE_KV, true);
  return res;
}

/** The UN deadlines of a reading, with what earlier readings established. A date read earlier whose resolution
 *  has since left the two years read (a mandate set for longer: CTED's runs to 5 January 2029 under S/RES/2810
 *  (2025)) stays as read. When a resolution of the years read then sets a later date for it, that resolution
 *  renewed it: the old date is resolved ("renewed until …", dated by the vote) and kept with its outcome, rather
 *  than dropped unannounced. A date that passed more than a year ago with nothing new read is no longer listed. */
function unReading(records: UnRecord[], today: string, prev: SourceState | null, periods = true) {
  const u = unDeadlines(records, today, { periods });
  const keepFirst = new Map((prev?.deadlines || []).map((d) => [`${d.item}:${d.date}`, d.firstSeen]));
  for (const d of u.deadlines) d.firstSeen = keepFirst.get(`${d.item}:${d.date}`) || today;
  const read = new Set(u.deadlines.map((d) => d.item));
  const has = new Set(u.deadlines.map((d) => `${d.item}:${d.date}`));
  const firstOf = new Map<string, Deadline>();
  for (const d of u.deadlines) { const f = firstOf.get(d.item); if (!f || d.date < f.date) firstOf.set(d.item, d); }
  const carried = (prev?.deadlines || []).filter((d) => !has.has(`${d.item}:${d.date}`)).flatMap((d): Deadline[] => {
    if (!read.has(d.item)) return !d.outcome && d.date >= addDays(today, -365) ? [d] : [];
    if (d.outcome) return [d]; // resolved earlier, by a resolution since left the years read: history
    const n = firstOf.get(d.item)!;
    // The same resolution read with another date is a correction of the catalogue, not a renewal.
    if (n.date <= d.date || n.act?.label === d.act?.label) return [];
    return [{ ...d, outcome: { kind: 'renewed', text: `Renewed until ${longDay(n.date)} by ${n.act?.label}`, newDate: n.date, at: n.last?.date || today, url: n.url, act: n.act?.label } }];
  });
  u.deadlines = keepRecent([...u.deadlines.filter((d) => d.outcome || d.date >= addDays(today, -365)), ...carried], today);
  return u;
}
/** The upgrade that computes dates from "for a period of N months": its first complete run records the keys the
 *  reading without them would not have made, silently (else up to 20 'new' changes for long-past dates, such as
 *  S/RES/2780's of 29 November 2025). */
const UN_UPGRADE_KV = 'due:un:periods-v1';
export async function runUn(ctx: JobContext): Promise<JobResult> {
  const year = new Date(ctx.now).getUTCFullYear();
  let a: Awaited<ReturnType<typeof readUnYear>>, b: Awaited<ReturnType<typeof readUnYear>>;
  try { a = await readUnYear(year - 1, ctx); b = await readUnYear(year, ctx); } catch (e) { failed('un', e); }
  const records = [...a.data, ...b.data];
  try { requireRows(records, 20, `UN Digital Library resolutions of ${year - 1} and ${year}`); } catch (e) { failed('un', e); }
  const today = isoDay(ctx.now);
  const prev = dueState('un');
  const u = unReading(records, today, prev);
  let silent: string[] | undefined;
  if (!kvGet<boolean>(UN_UPGRADE_KV, false)) {
    const legacy = new Set(outcomeChanges('un', unReading(records, today, prev, false).deadlines).map((c) => c.key));
    silent = outcomeChanges('un', u.deadlines).map((c) => c.key).filter((k) => !legacy.has(k));
  }
  const gapsIn = [...missingNumbers(records, year - 1).map((n) => `S/RES/${n} (${year - 1})`), ...missingNumbers(records, year).map((n) => `S/RES/${n} (${year})`)];
  const newest = records.map((r) => r.voted).filter((x): x is string => !!x).sort().at(-1);
  const stale = a.stale || b.stale; const fetchedAt = [a.fetchedAt, b.fetchedAt].sort()[0]; const why = [a.why, b.why].filter(Boolean).join('; ') || undefined;
  const open = u.deadlines.filter((d) => !d.outcome);
  const coming = open.filter((d) => d.date >= today); const computed = coming.filter((d) => d.flags.includes('computed')).length;
  const undated = u.noDeadline.length ? `${u.noDeadline.length} left undated (${u.noDeadline.slice(0, 4).map((x) => x.item.slice(3)).join(', ')}${u.noDeadline.length > 4 ? ', …' : ''})` : '0 left undated';
  const state: SourceState = { ...emptyState(), deadlines: u.deadlines, noDeadline: u.noDeadline,
    notes: gapsIn.length ? [`Not in the library yet: ${gapsIn.join(', ')}`] : [] };
  const res = await finishRead('un', ctx, { state, fetchedAt, stale, why, newest, silent,
    detail: `${records.length} resolutions of ${year - 1} and ${year}; ${coming.length} mandates and measures with a coming date${computed ? `, ${computed} of them computed from a period of months, to verify` : ''}; ${undated}; ${u.thematic} set no deadline${gapsIn.length ? `; not in the library yet: ${gapsIn.slice(0, 4).join(', ')}` : ''}${newest ? `; newest vote ${newest}` : ''}${stale ? `; older copy of ${fetchedAt.slice(0, 10)} (${why})` : ''}`,
    counts: { resolutions: records.length, deadlines: u.deadlines.length, computed, noDate: u.noDeadline.length } });
  if (silent && res.fresh) kvSet(UN_UPGRADE_KV, true);
  return res;
}

/** One warning when a deadline enters its last seven days: per source, seeded silently at the first
 *  run after that source was first read (a deadline already within seven days then is not announced),
 *  never from a source not read yet. A warning found after the terminal was off is marked late. */
export function runWarnings(ctx: Pick<JobContext, 'now' | 'lastSuccessAt'>): JobResult {
  const today = isoDay(ctx.now), until = addDays(today, 7);
  const events = deadlineEvents(ctx.now).filter((e) => e.deadline && !e.result && e.start > today && e.start <= until);
  let recorded = 0; const waiting: string[] = []; let baseline = 0;
  for (const src of Object.keys(DUE_SOURCES) as DueSource[]) {
    if (!dueState(src)?.readAt) { waiting.push(DUE_SOURCES[src].label); continue; }
    const items = events.filter((e) => e.deadline!.src === src).map((e): Change => {
      const opens = dayMs(e.start) - 7 * DAY;
      const c: Change = { key: `deadline:warn:${e.deadline!.item}:${e.start}`, kind: 'deadline', entityIds: e.placeIds, grp: `deadline-warn:${e.deadline!.item}:${e.start}`,
        title: `Seven days to go: ${e.title}`, detail: [expectedText(e.deadline!), ...e.importanceWhy, e.note, e.basisNote].filter(Boolean).join(' · '),
        url: e.url, sourceId: e.sourceId, quality: 'official', importance: e.importance, at: e.start };
      return ctx.lastSuccessAt !== undefined && ctx.lastSuccessAt < opens && ctx.now - opens > 2 * HOUR ? lateChange(c, ctx.lastSuccessAt) : c;
    });
    const r = postNew(`warn-${src}`, items, { summary: summaryOf(src, 'deadline warnings') });
    if (r.baseline) baseline++; recorded += r.recorded;
  }
  return { detail: `${events.length} deadline${events.length === 1 ? '' : 's'} within seven days${recorded ? `; ${recorded} warning${recorded === 1 ? '' : 's'} recorded` : ''}${baseline ? `; ${baseline} source${baseline === 1 ? '' : 's'} seeded silently` : ''}${waiting.length ? `; waiting for the first reading of ${waiting.join(', ')}` : ''}`, recorded, changed: recorded > 0 };
}

let started = false, listening = false, listsIn = false;
/** Called by startCalendar (server/econCalendar.ts): the three sources daily, the warnings hourly. */
export function startDeadlines() {
  if (started) return; started = true;
  // The grades count the sanctions lists' entries, which the 'sanctions' job reads seconds after a start,
  // after the calendar's first build: the first time the lists are in, the calendar is built again, so no
  // deadline keeps "Listings not counted" (and a lower grade) until the calendar's next round, 6 hours on.
  if (!listening) { listening = true; onJobRun((s) => { if (listsIn || s.id !== 'sanctions' || !sanctionsStatus()) return; listsIn = true; runJobSoon('calendar', 30_000); }); }
  // The Council amends regimes several times a month; an expiry date moves when a regime is renewed.
  registerJob({ id: 'due-eu', label: 'Policy deadlines: EU sanctions regimes (EU Sanctions Map)', group: 'calendar', everyMs: 24 * HOUR, firstDelayMs: 2 * 60_000, sourceIds: ['eu-sanctions-map', 'eu-publications-office'],
    rhythm: 'the Council amends regimes several times a month and renews each every 6 or 12 months; read daily: the Map (about 392 KB, no validators), a regime\'s own record when it is amended and its programme code is shared (up to 2.2 MB), and Cellar once per date more than 18 months ahead (a 3 KB query and 8 to 545 KB per act, a 304 when unchanged)', expectNewestDays: 90, run: runEu });
  // 34 to 42 continuation notices a year since 2020, never more than 55 days apart.
  registerJob({ id: 'due-us', label: 'Policy deadlines: US national emergencies (Federal Register declarations and continuation notices)', group: 'calendar', everyMs: 24 * HOUR, firstDelayMs: 3 * 60_000, sourceIds: ['federal-register-emergencies'],
    rhythm: '34 to 42 continuation notices a year, each published in the 90 days before its anniversary; read daily, with no validators: the continuations search (about 15.6 KB gzipped), the declarations search (about 4.2 KB), the search by act (under 1 KB, only near anniversaries), and a proclamation\'s link once per new proclamation', expectNewestDays: 75, run: runUs });
  // About 45 resolutions a year; the library catalogues each within days to weeks.
  registerJob({ id: 'due-un', label: 'Policy deadlines: UN mandates and sanctions renewals (UN Digital Library)', group: 'calendar', everyMs: 24 * HOUR, firstDelayMs: 4 * 60_000, sourceIds: ['un-digital-library'],
    rhythm: 'about 45 Security Council resolutions a year, catalogued within days to weeks; read daily', expectNewestDays: 75, run: runUn });
  registerJob({ id: 'deadline-warnings', label: 'Policy deadline warnings (seven days before)', group: 'calendar', everyMs: HOUR, firstDelayMs: 6 * 60_000, light: true, sourceIds: [],
    rhythm: 'local: a deadline entering its last seven days', run: async (ctx) => runWarnings(ctx) });
}

// ───────────────────────── For the pages ─────────────────────────
/** The Sanctions Map's regimes for the sanctions sections: measures and dates, joined to the EU list's
 *  programme codes on the page. */
export function euRegimesView(nowMs = Date.now()) {
  const s = dueState('eu'); const today = isoDay(nowMs);
  const regimes = kvGet<{ fetchedAt: string; regimes: EuRegime[] } | null>(EU_REGIMES_KV, null)?.regimes || [];
  const open = new Map((s?.deadlines || []).filter((d) => !d.outcome).map((d) => [d.item, d]));
  return {
    sourceId: 'eu-sanctions-map', readAt: s?.readAt, fetchedAt: s?.fetchedAt, stale: s?.stale, error: s?.error, disclaimer: EU_MAP_DISCLAIMER,
    regimes: regimes.map((r) => {
      const d = open.get(`eu:${r.id}`);
      return { id: r.id, name: r.name, codes: r.codes, countryId: r.countryId, country: r.countryId ? stub(r.countryId) : undefined, adoptedBy: r.adoptedBy, thematic: r.thematic, measures: r.measures, act: r.act, amended: r.amended, url: euMapPage(r.id),
        appliesUntil: r.until, noExpiry: r.until ? undefined : noExpiryWhy(r), toVerify: !!d?.flags.includes('far'), passed: !!(r.until && r.until < today), pending: r.until && r.until < today ? pendingText({ src: 'eu' }) : undefined };
    }),
  };
}
/** The state of each source, what was read without a date, and the places with deadlines. */
export function deadlinesStatus(place?: string, nowMs = Date.now()) {
  const today = isoDay(nowMs);
  const sources = (Object.keys(DUE_SOURCES) as DueSource[]).map((src) => {
    const s = dueState(src); const j = jobStatus(DUE_SOURCES[src].job);
    return { src, label: DUE_SOURCES[src].label, sourceId: DUE_SOURCES[src].sourceId, rule: DUE_SOURCES[src].rule, readAt: s?.readAt, fetchedAt: s?.fetchedAt, stale: s?.stale, error: s?.error, errorAt: s?.errorAt, newest: s?.newest,
      counts: s?.counts || {}, notes: s?.notes || [], noticeDays: s?.noticeDays, nextAt: j?.nextAt, state: j?.state };
  });
  const matches = (ids: string[], imposer: string) => !place || ids.includes(place) || imposer === place;
  const noDeadline = (Object.keys(DUE_SOURCES) as DueSource[]).flatMap((src) => (dueState(src)?.noDeadline || []).filter((x) => matches(x.targets, DUE_SOURCES[src].imposer)).map((x) => ({ ...x, places: x.targets.map((t) => stub(t)).filter(Boolean) })));
  // Dates that passed with nothing new read, older than the calendar's look-back (those within it are on the calendar).
  const from = addDays(today, -LOOK_BACK_DAYS);
  const pending = (Object.keys(DUE_SOURCES) as DueSource[]).flatMap((src) => (dueState(src)?.deadlines || []).filter((d) => !d.outcome && d.date < from && (src !== 'us') && matches(d.targets, DUE_SOURCES[src].imposer))
    .map((d) => ({ src, item: d.item, name: d.name, date: d.date, why: pendingText(d), url: d.act?.url || d.url, places: d.targets.map((t) => stub(t)).filter(Boolean) })));
  const counts = new Map<string, number>();
  for (const src of Object.keys(DUE_SOURCES) as DueSource[]) for (const d of dueState(src)?.deadlines || []) {
    if (d.outcome || d.date < today) continue;
    for (const p of new Set([...d.targets, DUE_SOURCES[src].imposer])) counts.set(p, (counts.get(p) || 0) + 1);
  }
  const places = [...counts].map(([id, count]) => ({ ...stub(id), id, count })).filter((p) => p.name).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
  // The place asked for, by name, even when nothing is aimed at it or set by it (the page never shows a bare id).
  return { sources, noDeadline, pending, places, place: place ? stub(place) || undefined : undefined, disclaimer: EU_MAP_DISCLAIMER };
}
export function registerDeadlineRoutes(api: Router) {
  api.get('/deadlines/eu', (_req, res) => res.json(euRegimesView()));
  api.get('/deadlines/status', (req, res) => res.json(deadlinesStatus(req.query.place ? String(req.query.place) : undefined)));
}

export const _test = { reset: () => { started = false; listsIn = false; }, FAR_MONTHS, LOOK_BACK_DAYS, setListings: (fn: typeof listingsStub) => { listingsStub = fn; }, summaryOf, listingsOf };
