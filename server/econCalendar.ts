// Economic & IGO calendar: data releases, central-bank decisions, summits, assemblies and votes,
// budget days and elections — global, and per country / organisation — each graded 1–10 for
// importance (with the reasons shown), and with the actual result posted after a release.
//
// Where the dates come from (each event says which, and names the calendar and when it was read):
//   official-live     an official calendar read by its own job (server/releaseCalendars.ts: the BLS,
//                     BEA, Census Bureau, Eurostat, ONS, Statistics Japan, Statistics Canada, NBS,
//                     FRED with a key, the European Parliament, the World Bank's meetings page), or a
//                     bank's page that confirms a hand-checked date
//   official-page     read from a central bank's own page and not in its hand-checked list: the page
//                     is the authority, and the reading agrees with the hand-checked dates where the
//                     two overlap. "As read on <date>" when the page could not be read since
//   official-curated  an official published schedule entered by hand, used where no live source
//                     covers that period (each row carries its source and the day it was checked)
//   page-unconfirmed  read from a bank's page with no checked date left to vouch for the reading:
//                     shown, flagged, and neither reminded about nor given a result
//   official-rule     a published fixed rule ("the 20th of each month")
//   usual-timing      the agency's usual timing, shown with ≈ where no official calendar covers that
//                     month, with the reason ("the BLS calendar does not reach January 2027 yet")
//   to-verify         a single-source date, or a hand-checked date the live source contradicts
//   reported          announced in the news: carried by two trusted outlets or one official source
//   reference-live    found in Wikidata (community-edited, read daily): meetings of organizations
// Results: US data from FRED, euro-area flash inflation from Eurostat, UK CPI from the ONS, Canadian
// CPI from Statistics Canada, every central-bank decision from the BIS daily policy rates on the day
// the decision took effect. Consensus forecasts are licensed data and are not shown.
import { publish } from './live.js';
import crypto from 'node:crypto';
import { readSchedulePage, acceptSchedule, hasSchedulePage, SCHEDULE_PAST_DAYS } from './bankSchedules.js';
import { liveOrgEvents } from './web/events.js';
import { cached, fetchJson, fetchConditional, NOT_MODIFIED, requireRows, nameProvider } from './cache.js';
import { economyWeight } from './web/weights.js';
import { onConnectorRun } from './web/connectors.js';
import { getEntity, listByType, relsOfType, stub } from './graph.js';
import { policyRateDaily, parseCsv, EURO_AREA, OFFICIAL_RATES, officialRates, sameDayPolicyRate, type DailyRates } from './markets.js';
import { netFetch } from './net.js';
import { USER_AGENT } from './config.js';
import { recordChange, emitNew, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { registerJob, jobStatus, type JobContext, type JobResult } from './schedule.js';
import {
  zonedToUtc, parseIcs, US_RELEASES, READERS, reading as readerReading, startReleaseCalendars, usIcsDates, fredDates, postJson,
  type IcsEvent, type ReadDate, type Reading, type SeriesSpec, type Transform,
} from './releaseCalendars.js';
import { startMeetingSignals, meetingSignals, reportedBy, ORGANISERS } from './meetingSignals.js';
import { startDeadlines, deadlineEvents, DEADLINE_SOURCE_IDS, type DeadlineInfo } from './deadlines.js';
export { zonedToUtc, parseIcs, US_RELEASES, type IcsEvent };

export type CalKind = 'release' | 'central-bank' | 'igo' | 'budget' | 'election' | 'event' | 'deadline';
export type DateBasis = 'official-live' | 'official-curated' | 'official-page' | 'page-unconfirmed' | 'official-rule' | 'usual-timing' | 'to-verify' | 'reference-live' | 'reported';
export interface CalResult {
  headline: string; actual?: number; previous?: number; unit?: string; period?: string; sourceId: string; retrievedAt: string; url?: string;
  /** How the terminal computed the figure from the source's own numbers, when it did (labelled as its own calculation). */ computed?: string;
  /** Central banks: the day the decision took effect, as the bank's own series or the BIS dates it. */ effective?: string;
  /** Where and how soon after the release the figure was read. */ readNote?: string;
}
export interface CalEvent {
  id: string; kind: CalKind; title: string; placeIds: string[]; start: string; end?: string; allDay: boolean; timeLabel?: string;
  basis: DateBasis; basisNote?: string; sourceId: string; url?: string;
  importance: number; importanceWhy: string[]; status: 'scheduled' | 'released' | 'result-pending' | 'held';
  result?: CalResult; note?: string; entityId?: string; indicator?: string;
  /** The source the terminal reads this release's or decision's result from; absent when it reads none. */
  resultFrom?: string;
  /** Policy deadlines (kind 'deadline', server/deadlines.ts): the regime, emergency or mandate, its rule and its acts. */ deadline?: DeadlineInfo;
}

const DAY = 86400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthWords = (ym: string) => new Date(`${ym.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayWords = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// ───────────────────────── Importance ─────────────────────────
// Importance = what kind of event it is (base) + how much the economy or body matters to markets
// worldwide (weight) + context, rounded and kept within 1–10. Every event lists its reasons.
const WEIGHT: Record<string, [number, string]> = {
  'country:USA': [3, 'United States: largest economy, issuer of the dollar'], 'igo:eu': [2, 'Euro area / EU'], 'country:CHN': [2, 'China: second-largest economy'],
  'country:JPN': [1, 'Japan'], 'country:GBR': [1, 'United Kingdom'], 'country:DEU': [1, 'Germany: largest euro-area economy'], 'country:IND': [1, 'India'],
  'country:CAN': [0.5, 'Canada'], 'country:FRA': [0.5, 'France'], 'country:ITA': [0.5, 'Italy'], 'country:BRA': [0.5, 'Brazil'], 'country:AUS': [0.5, 'Australia'], 'country:KOR': [0.5, 'South Korea'], 'country:MEX': [0.5, 'Mexico'],
  'igo:g20': [2, 'G20: the largest economies'], 'igo:g7': [2, 'G7'], 'igo:opec-plus': [1.5, 'OPEC+: oil supply'], 'igo:opec': [1, 'OPEC'], 'igo:un': [1, 'United Nations'], 'igo:nato': [1, 'NATO'], 'igo:imf': [1, 'IMF'], 'igo:asean': [0.5, 'ASEAN'], 'igo:brics': [1, 'BRICS'], 'igo:wto': [0.5, 'WTO'],
};
export function grade(base: number, baseWhy: string, placeIds: string[], extra: [number, string][] = []) {
  // Weight from the economy's (or members') share of world GDP; the table above is only a fallback
  // until the GDP figures have loaded.
  const w = placeIds.map((p) => economyWeight(p) || WEIGHT[p]).filter(Boolean).sort((a, b) => b![0] - a![0])[0];
  const why = [`${baseWhy}: ${base}`];
  let v = base;
  if (w) { v += w[0]; why.push(`${w[1]}: +${w[0]}`); }
  for (const [d, r] of extra) { v += d; why.push(`${r}: ${d > 0 ? '+' : ''}${d}`); }
  const importance = Math.max(1, Math.min(10, Math.round(v)));
  return { importance, importanceWhy: why };
}

// ───────────────────────── Releases, from the agencies' own calendars ─────────────────────────
interface IndicatorDef { title: string; placeIds: string[]; base: number; baseWhy: string; tz: string; time: string; }
/** Euro-area releases read from Eurostat's calendar that have no usual-timing rule of their own. */
const EU_RELEASES: Record<string, IndicatorDef> = {
  'ea-gdp-flash': { title: 'Euro area GDP flash estimate', placeIds: ['igo:eu'], base: 5, baseWhy: 'GDP flash estimate', tz: 'Europe/Luxembourg', time: '11:00' },
  'ea-unemployment': { title: 'Euro area unemployment', placeIds: ['igo:eu'], base: 3, baseWhy: 'Unemployment rate', tz: 'Europe/Luxembourg', time: '11:00' },
};
function indicatorDef(id: string): IndicatorDef | undefined {
  const us = US_RELEASES.find((r) => r.indicator === id);
  if (us) return { title: us.title, placeIds: ['country:USA'], base: us.base, baseWhy: us.title.replace(/^US /, ''), tz: 'America/New_York', time: us.time };
  const u = USUAL.find((x) => x.id === id);
  if (u) return { title: u.title, placeIds: u.placeIds, base: u.base, baseWhy: u.kind === 'central-bank' ? 'Policy-rate fixing' : u.title.replace(/^(Euro area|Germany|UK|US|Japan|China|Canada|India) /, ''), tz: u.tz, time: u.time };
  return EU_RELEASES[id];
}
/** "08:30 ET", "11:00 CET" or "CEST", "07:00 UK", "08:30 JST": the zone's usual name on that day. */
function timeLabel(time: string, tz: string, startIso: string) {
  const offsetH = Math.round((Date.parse(`${utcDay(startIso, tz)}T${time}:00Z`) - Date.parse(startIso)) / 3600_000);
  const name = tz === 'America/New_York' || tz === 'America/Toronto' ? 'ET' : tz === 'Europe/London' ? 'UK' : tz === 'Asia/Tokyo' ? 'JST' : tz === 'Asia/Shanghai' ? 'Beijing' : tz === 'Asia/Kolkata' ? 'IST'
    : /^Europe\//.test(tz) ? (offsetH === 2 ? 'CEST' : 'CET') : tz;
  return `${time} ${name}`;
}
const utcDay = (startIso: string, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(startIso));

/** Readings older than this are not used: the calendar is placed by usual timing and says when its source was last read. */
const READING_MAX_AGE_DAYS = 60;
/** Each calendar's last reading, in order of precedence (READERS), without those too old to use. */
export function currentReadings(now = Date.now()): Reading[] {
  return READERS.map((r) => readerReading(r.id)).filter((r): r is Reading => !!r && !!r.fetchedAt && now - Date.parse(r.fetchedAt) <= READING_MAX_AGE_DAYS * DAY);
}
const asRead = (r: Reading) => (r.stale && r.fetchedAt ? `as read on ${r.fetchedAt.slice(0, 10)}` : `read ${r.readAt.slice(0, 10)}`);
const readerName = (r: Reading) => READERS.find((d) => d.id === r.id)?.name || shortLabel(r.label);
/** One release date from a calendar reading → a calendar event (official-live). */
function releaseEvent(d: ReadDate, r: Reading): CalEvent | undefined {
  const def = indicatorDef(d.indicator); if (!def) return undefined;
  const start = d.time ? zonedToUtc(d.date, d.time, d.tz) : d.date;
  const estimate = d.indicator === 'us-gdp' ? /(advance|second|third) estimate/i.exec(d.label)?.[1]?.toLowerCase() : undefined;
  const title = estimate ? `${def.title} (${estimate} estimate)` : def.title;
  return {
    id: `rel:${d.indicator}:${d.date}`, kind: 'release', title, placeIds: def.placeIds, start, allDay: !d.time, timeLabel: d.time ? timeLabel(d.time, d.tz, start) : undefined,
    basis: 'official-live', basisNote: `${r.label} (${d.seen ? `listed when read on ${d.seen.slice(0, 10)}` : asRead(r)})${d.period ? `; reference period ${d.period}` : ''}`, sourceId: r.sourceId, url: d.url || r.url, indicator: d.indicator, status: 'scheduled',
    note: r.stale && r.fetchedAt ? `As read on ${r.fetchedAt.slice(0, 10)}: the calendar could not be read since.` : undefined,
    ...grade(def.base, def.baseWhy, def.placeIds),
  };
}
/** Kept for callers of the old shape: the BLS iCalendar's releases as calendar events. */
export function usReleasesFromIcs(events: IcsEvent[]): CalEvent[] {
  const r: Reading = { id: 'bls', label: 'Bureau of Labor Statistics release calendar', sourceId: 'bls-schedule', url: 'https://www.bls.gov/schedule/', dates: [], coverage: {}, stale: false, readAt: new Date().toISOString(), errors: [] };
  return usIcsDates(events, 'https://www.bls.gov/schedule/').map((d) => releaseEvent(d, r)).filter((e): e is CalEvent => !!e);
}
export function usReleasesFromFred(json: any): CalEvent[] {
  const r: Reading = { id: 'fred', label: 'FRED release calendar', sourceId: 'fred-releases', url: 'https://fred.stlouisfed.org/releases/calendar', dates: [], coverage: {}, stale: false, readAt: new Date().toISOString(), errors: [] };
  return fredDates(json).map((d) => releaseEvent(d, r)).filter((e): e is CalEvent => !!e);
}

// ───────────────────────── Central banks: the banks' pages, cross-checked by hand-checked dates ─────────────────────────
interface BankSchedule { placeIds: string[]; bank: string; tz: string; time: string; timeLabel: string; dates: string[]; url: string; sourceId: string; area: string;
  /** When the hand-checked dates were last compared with the bank's page. */ checked: string; }
// Decision days only (the last day of multi-day meetings), checked against each bank's page on the
// day given. They only cross-check the page reading; the page is the authority and extends them.
export const BANK_SCHEDULES: BankSchedule[] = [
  { area: 'USA', placeIds: ['country:USA'], bank: 'Federal Reserve (FOMC)', tz: 'America/New_York', time: '14:00', timeLabel: '14:00 ET', sourceId: 'fed-fomc', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', checked: '2026-12-01',
    dates: ['2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17'] },
  { area: 'XM', placeIds: ['igo:eu'], bank: 'European Central Bank', tz: 'Europe/Berlin', time: '14:15', timeLabel: '14:15 CET', sourceId: 'ecb-calendar', url: 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html', checked: '2026-12-01',
    dates: ['2026-12-17', '2027-04-29', '2027-10-28'] },
  { area: 'GBR', placeIds: ['country:GBR'], bank: 'Bank of England (MPC)', tz: 'Europe/London', time: '12:00', timeLabel: '12:00 UK', sourceId: 'boe-mpc', url: 'https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates', checked: '2026-12-01',
    dates: ['2026-11-05', '2026-12-17', '2027-02-04', '2027-03-18', '2027-04-29', '2027-06-17', '2027-07-29', '2027-09-16', '2027-11-04', '2027-12-16'] },
  { area: 'JPN', placeIds: ['country:JPN'], bank: 'Bank of Japan', tz: 'Asia/Tokyo', time: '12:00', timeLabel: 'around midday JST', sourceId: 'boj-mpm', url: 'https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm', checked: '2026-12-01',
    dates: ['2026-12-18', '2027-07-22'] },
  { area: 'CAN', placeIds: ['country:CAN'], bank: 'Bank of Canada', tz: 'America/Toronto', time: '09:45', timeLabel: '09:45 ET', sourceId: 'boc-schedule', url: 'https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/', checked: '2026-12-01',
    dates: ['2026-12-09', '2027-01-27', '2027-03-03', '2027-04-28', '2027-06-02', '2027-07-21', '2027-09-08', '2027-10-27', '2027-12-08'] },
];
// A page reading in use: its dates, when it was read, whether anything vouches for it (a checked date
// it confirms, or a date an earlier vouched-for reading already had), the years it has a full
// schedule for and what the page says of its own dates.
interface PageState { dates: string[]; at: string; confirmed: boolean; notes: string[]; years: number[]; /** Every decision day the page lists (for the notes). */ all: string[]; }
const liveBanks = new Map<string, PageState>();
/** After this many days without a successful read, a reading is no longer shown as current: its
 *  vouched future dates stay, labelled "as read on <date>". */
const STALE_PAGE_DAYS = 7;
// What earlier readings established, kept across restarts: the dates of the last vouched-for
// reading (the chain) and when it was read, page-only dates of meetings already held, and checked
// dates the page contradicts (kept while the page still does, so the flag outlives a restart and a
// failed read). The ECB lists upcoming meetings only, so a meeting leaves its page the day after: it
// stays on the calendar for the look-back window all the same, and gets its result.
interface Disagreement { checked: string; page?: string; at: string; }
interface PageMemory { vouched: string[]; vouchedAt?: string; held: { date: string; at: string; confirmed: boolean }[]; issues?: Disagreement[]; }
const pageMemory = (area: string) => kvGet<PageMemory>(`econ:bank-page-memory:${area}`, { vouched: [], held: [] });
const lookBack = () => isoDay(Date.now() - SCHEDULE_PAST_DAYS * DAY);
function rememberReading(b: BankSchedule, r: PageState, issues: Disagreement[]) {
  const mem = pageMemory(b.area); const from = lookBack(), today = isoDay(Date.now());
  // Kept: page-only dates this reading lists (also future ones, so a meeting held while the terminal
  // was switched off is still known), and remembered ones that have passed. A remembered date still
  // ahead that the page no longer lists was moved or cancelled: it is forgotten.
  const held = new Map(mem.held.filter((h) => h.date >= from && h.date <= today).map((h) => [h.date, h]));
  for (const d of r.dates) if (!b.dates.includes(d)) held.set(d, { date: d, at: r.at, confirmed: r.confirmed });
  const next: PageMemory = {
    vouched: r.confirmed ? r.dates : mem.vouched.filter((d) => d >= from), vouchedAt: r.confirmed ? r.at : mem.vouchedAt,
    held: [...held.values()].sort((x, y) => x.date.localeCompare(y.date)), issues: issues.length ? issues : undefined,
  };
  if (JSON.stringify(next) !== JSON.stringify(mem)) kvSet(`econ:bank-page-memory:${b.area}`, next);
}
/** Checked dates the bank's page contradicts (moved or missing), while they matter (look-back window on). */
const disagreements = (b: BankSchedule) => (pageMemory(b.area).issues || []).filter((i) => i.checked >= lookBack() && b.dates.includes(i.checked));
// A remembered date counts as held only if a reading listed it within a week before the meeting (or
// after it): one last seen months earlier may have been moved or cancelled since.
const heldOnly = (b: BankSchedule) => { const from = lookBack(), today = isoDay(Date.now()); return pageMemory(b.area).held.filter((h) => h.date >= from && h.date <= today && Date.parse(`${h.date}T23:59:59Z`) - Date.parse(h.at) <= (STALE_PAGE_DAYS + 1) * DAY); };
/** The page could not be used lately: its last vouched future dates stay, "as read on" that day. */
const asReadOnly = (b: BankSchedule) => { if (liveBanks.has(b.area)) return { dates: [] as string[], at: '' }; const mem = pageMemory(b.area); const today = isoDay(Date.now()); return { dates: mem.vouchedAt ? mem.vouched.filter((d) => d >= today && !b.dates.includes(d)) : [], at: mem.vouchedAt || '' }; };
function bankDates(b: BankSchedule) {
  const from = lookBack();
  return [...new Set([...b.dates, ...(liveBanks.get(b.area)?.dates || []).filter((d) => d >= from), ...heldOnly(b).map((h) => h.date), ...asReadOnly(b).dates])].filter((d) => d >= from).sort();
}
const bankInstitution = (b: BankSchedule) => { const id = relsOfType(b.placeIds[0], 'central_bank_of', 'in')[0]?.from; return id && getEntity(id) ? id : undefined; };
/** Record a checked date the bank's page contradicts, once: a 'data' change at importance 6 with the
 *  bank's country (or the euro area) and the bank as entities. */
function recordDisagreement(b: BankSchedule, d: Disagreement, readAt: string) {
  const inst = bankInstitution(b);
  recordChange({
    key: `data:calendar:${b.area}:${d.checked}:${d.page ? `moved-${d.page}` : 'missing'}`, kind: 'data', entityIds: [...b.placeIds, ...(inst ? [inst] : [])],
    title: `${b.bank}: its schedule page ${d.page ? `lists ${dayWords(d.page)} where the hand-checked list has ${dayWords(d.checked)}` : `does not list the meeting of ${dayWords(d.checked)} that the hand-checked list has`}`,
    detail: `Read from ${b.url} on ${readAt.slice(0, 10)}. The calendar shows the meeting of ${dayWords(d.checked)} as “to verify” (no reminder, no result) until the two agree; the rest of the page is used. Importance 6: a meeting date in doubt.`,
    url: b.url, sourceId: b.sourceId, quality: 'official', importance: 6, at: readAt,
  });
}
async function readBankPages(errors: string[], maxAgeSec?: number) {
  const ends: { bank: string; last: string; fetchedAt: string }[] = [];
  await Promise.all(BANK_SCHEDULES.filter((b) => hasSchedulePage(b.area)).map(async (b) => {
    try {
      const r = await readSchedulePage(b.area, b.url, { maxAgeSec });
      const v = acceptSchedule(r.data.dates, b.dates, Date.now(), r.data.years);
      const read = r.fetchedAt.slice(0, 10);
      if (!v.ok) {
        liveBanks.delete(b.area);
        errors.push(`${b.bank}: its schedule page was read but not used (${v.reason}) — showing the checked dates${pageMemory(b.area).vouchedAt ? ` and those read on ${pageMemory(b.area).vouchedAt!.slice(0, 10)}` : ''}`);
        return;
      }
      ends.push({ bank: b.bank, last: [...v.dates].pop()!, fetchedAt: r.fetchedAt });
      if (r.stale && Date.now() - Date.parse(r.fetchedAt) > STALE_PAGE_DAYS * DAY) {
        liveBanks.delete(b.area);
        errors.push(`${b.bank}: its schedule page has not been readable since ${read} — showing the checked dates and those read on ${pageMemory(b.area).vouchedAt?.slice(0, 10) || read}`);
        return;
      }
      const mem = pageMemory(b.area);
      const state: PageState = { dates: v.dates, at: r.fetchedAt, confirmed: v.confirmed > 0 || v.dates.some((d) => mem.vouched.includes(d)), notes: r.data.notes, years: r.data.years, all: r.data.dates };
      liveBanks.set(b.area, state);
      const now: Disagreement[] = [...v.moved.map((m) => ({ checked: m.checked, page: m.page, at: r.fetchedAt })), ...v.missing.map((c) => ({ checked: c, at: r.fetchedAt }))];
      const was = mem.issues || [];
      const issues = now.map((i) => was.find((w) => w.checked === i.checked && w.page === i.page) || i);
      for (const i of issues) recordDisagreement(b, i, i.at);
      for (const i of issues) errors.push(`${b.bank}: ${i.page ? `its page lists ${i.page} where the checked schedule has ${i.checked}` : `its page does not list ${i.checked}, which the checked schedule has`} — the checked date is shown as “to verify”`);
      rememberReading(b, state, issues);
      if (r.stale) errors.push(`${b.bank}: its schedule page could not be read today — using the reading of ${read}`);
    } catch (e: any) { liveBanks.delete(b.area); errors.push(`${b.bank} schedule page: ${e?.message || e} — showing the checked dates${pageMemory(b.area).vouchedAt ? ` and those read on ${pageMemory(b.area).vouchedAt!.slice(0, 10)}` : ''}`); }
  }));
  return ends;
}
/** The note a bank's events carry: how many meetings the page lists for that year, and when it was
 *  read, in place of hand-written claims that go out of date. */
function bankNote(b: BankSchedule, year: string) {
  const live = liveBanks.get(b.area);
  if (!live) return undefined;
  const ofYear = live.all.filter((d) => d.startsWith(year)), n = ofYear.length;
  const lastYear = live.all.at(-1)?.slice(0, 4);
  const own = live.notes.length ? ` ${live.notes.join(' ')}` : '';
  // A page that lists upcoming meetings only (the ECB's) shows what is left of the year it was read in, not the year's count.
  const leftOnly = year === live.at.slice(0, 4) && ofYear[0] >= live.at.slice(0, 10);
  return n ? `${n} meeting${n === 1 ? '' : 's'} ${leftOnly ? `still to come in ${year}` : `in ${year}`}${!leftOnly && year === lastYear && n < 8 && !live.years.includes(Number(year)) ? ' so far' : ''} on the bank’s page (read ${live.at.slice(0, 10)}).${own}` : undefined;
}
function bankEvents(): CalEvent[] {
  const out: CalEvent[] = [];
  for (const b of BANK_SCHEDULES) {
    const live = liveBanks.get(b.area), held = heldOnly(b), issues = disagreements(b), memo = asReadOnly(b);
    for (const d of bankDates(b)) {
      const g = grade(6, 'Policy-rate decision', b.placeIds);
      const checked = b.dates.includes(d), onPage = !!live?.dates.includes(d), was = onPage ? undefined : held.find((h) => h.date === d), fromMemory = !onPage && !was && memo.dates.includes(d);
      const issue = checked ? issues.find((i) => i.checked === d) : undefined;
      let basis: DateBasis, basisNote: string, note: string | undefined;
      if (issue) {
        basis = 'to-verify';
        basisNote = issue.page ? `The bank’s page now lists ${dayWords(issue.page)} instead: one of the two is out of date — confirm on the bank’s site`
          : `The bank’s page (read ${issue.at.slice(0, 10)}) covers this period but does not list this meeting — confirm on the bank’s site`;
      } else if (checked) {
        basis = onPage ? 'official-live' : 'official-curated';
        basisNote = onPage ? `Read from the bank’s published schedule (${live!.at.slice(0, 10)}); matches the checked list` : `Published meeting schedule (entered by hand, checked against the bank’s page on ${b.checked})`;
      } else if (fromMemory) {
        basis = 'official-page';
        basisNote = `As read from the bank’s published schedule on ${memo.at.slice(0, 10)}; the page could not be used since`;
        note = `As read on ${memo.at.slice(0, 10)}: the bank’s page could not be read since.`;
      } else {
        const read = (onPage ? live!.at : was?.at || '').slice(0, 10), vouched = onPage ? live!.confirmed : !!was?.confirmed;
        basis = vouched ? 'official-page' : 'page-unconfirmed';
        basisNote = vouched ? `Read from the bank’s published schedule (${read}). Not in the hand-checked list; the reading it comes from agrees with that list`
          : `Read from the bank’s published schedule (${read}), with no hand-checked date left to compare the reading with — confirm on the bank’s site`;
      }
      out.push({ id: `cb:${b.area}:${d}`, kind: 'central-bank', title: `${b.bank} rate decision`, placeIds: b.placeIds, start: zonedToUtc(d, b.time, b.tz), allDay: false, timeLabel: b.timeLabel,
        basis, basisNote, sourceId: b.sourceId, url: b.url, note: note || bankNote(b, d.slice(0, 4)), status: 'scheduled', indicator: `cb:${b.area}`, ...g });
    }
  }
  return out;
}

// ───────────────────────── Usual timing (labelled, never presented as confirmed) ─────────────────────────
type Rule = { kind: 'day'; day: number; shift?: 'next-workday' } | { kind: 'nth-weekday'; weekday: number; n: number } | { kind: 'last-weekday'; weekday: number } | { kind: 'workday-of-month'; n: number; next?: boolean }
  | { kind: 'weekday-on-or-after'; weekday: number; day: number } // e.g. the first Wednesday on or after the 10th
  | { kind: 'bls-jobs' }; // third Friday after the week containing the 12th of the previous month
interface UsualDef { id: string; placeIds: string[]; title: string; base: number; rule: Rule; tz: string; time: string; window: string; basis: 'usual-timing' | 'official-rule'; sourceId: string; url: string; kind?: CalKind; result?: 'ea-hicp' | 'bis'; area?: string;
  /** Months (0–11) the release happens in; all when omitted. */ months?: number[]; }
// Placed only for months no official calendar the terminal reads covers (see usualEvents), and then
// labelled with the reason. Where no calendar can be read at all, NO_CALENDAR says why.
export const USUAL: UsualDef[] = [
  { id: 'ea-hicp-flash', placeIds: ['igo:eu'], title: 'Euro area flash inflation (HICP)', base: 6, rule: { kind: 'workday-of-month', n: 1, next: true }, tz: 'Europe/Luxembourg', time: '11:00', window: 'usually the last working day of the month or one of the first working days of the next', basis: 'usual-timing', sourceId: 'eurostat', url: 'https://ec.europa.eu/eurostat/news/release-calendar', result: 'ea-hicp' },
  { id: 'de-cpi-flash', placeIds: ['country:DEU'], title: 'Germany flash inflation', base: 4, rule: { kind: 'workday-of-month', n: -1 }, tz: 'Europe/Berlin', time: '14:00', window: 'usually one of the last working days of the month', basis: 'usual-timing', sourceId: 'destatis', url: 'https://www.destatis.de/EN/Themes/Economy/Prices/Consumer-Price-Index/_node.html' },
  { id: 'uk-cpi', placeIds: ['country:GBR'], title: 'UK consumer prices (CPI)', base: 5, rule: { kind: 'nth-weekday', weekday: 3, n: 3 }, tz: 'Europe/London', time: '07:00', window: 'usually a Wednesday in the middle of the month', basis: 'usual-timing', sourceId: 'ons', url: 'https://www.ons.gov.uk/releasecalendar' },
  { id: 'jp-cpi', placeIds: ['country:JPN'], title: 'Japan national consumer prices', base: 4, rule: { kind: 'nth-weekday', weekday: 5, n: 3 }, tz: 'Asia/Tokyo', time: '08:30', window: 'usually the third or fourth Friday of the month', basis: 'usual-timing', sourceId: 'stat-japan', url: 'https://www.stat.go.jp/english/data/cpi/' },
  { id: 'cn-cpi', placeIds: ['country:CHN'], title: 'China consumer and producer prices', base: 4, rule: { kind: 'day', day: 9, shift: 'next-workday' }, tz: 'Asia/Shanghai', time: '09:30', window: 'usually around the 9th–10th', basis: 'usual-timing', sourceId: 'nbs-china', url: 'https://www.stats.gov.cn/english/' },
  { id: 'cn-activity', placeIds: ['country:CHN'], title: 'China industrial output, retail sales and investment', base: 4, rule: { kind: 'day', day: 15, shift: 'next-workday' }, tz: 'Asia/Shanghai', time: '10:00', window: 'usually around the 15th–17th', basis: 'usual-timing', sourceId: 'nbs-china', url: 'https://www.stats.gov.cn/english/' },
  { id: 'cn-lpr', placeIds: ['country:CHN'], title: 'China loan prime rate (LPR) fixing', base: 4, rule: { kind: 'day', day: 20, shift: 'next-workday' }, tz: 'Asia/Shanghai', time: '09:00', window: 'the 20th of each month, moved if it falls on a holiday (PBoC rule)', basis: 'official-rule', sourceId: 'pboc', url: 'http://www.pbc.gov.cn/en/3688006/index.html', kind: 'central-bank', result: 'bis', area: 'CHN' },
  // Statistics Canada released the CPI on the Monday on or after the 14th in 11 of the 14 months to
  // November 2026 (its own release times), a day later after a holiday Monday.
  { id: 'ca-cpi', placeIds: ['country:CAN'], title: 'Canada consumer prices (CPI)', base: 4, rule: { kind: 'weekday-on-or-after', weekday: 1, day: 14 }, tz: 'America/Toronto', time: '08:30', window: 'usually the Monday on or after the 14th (the Tuesday after a holiday Monday)', basis: 'usual-timing', sourceId: 'statcan', url: 'https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm' },
  { id: 'in-cpi', placeIds: ['country:IND'], title: 'India consumer prices (CPI)', base: 4, rule: { kind: 'day', day: 12 }, tz: 'Asia/Kolkata', time: '16:00', window: 'the 12th of each month (MoSPI practice)', basis: 'usual-timing', sourceId: 'mospi', url: 'https://www.mospi.gov.in/' },
  // US releases: placed by rule only in months the BLS, BEA, Census and FRED calendars do not cover.
  // The id matches the live release, so results are still posted from FRED.
  { id: 'us-jobs', placeIds: ['country:USA'], title: 'US jobs report (payrolls, unemployment)', base: 6, rule: { kind: 'bls-jobs' }, tz: 'America/New_York', time: '08:30', window: 'usually the first Friday of the month (the third Friday after the survey week)', basis: 'usual-timing', sourceId: 'bls-schedule', url: 'https://www.bls.gov/schedule/' },
  { id: 'us-cpi', placeIds: ['country:USA'], title: 'US consumer prices (CPI)', base: 6, rule: { kind: 'weekday-on-or-after', weekday: 3, day: 10 }, tz: 'America/New_York', time: '08:30', window: 'usually a Tuesday–Thursday between the 10th and 15th', basis: 'usual-timing', sourceId: 'bls-schedule', url: 'https://www.bls.gov/schedule/' },
  { id: 'us-gdp', placeIds: ['country:USA'], title: 'US GDP (advance estimate)', base: 5, rule: { kind: 'last-weekday', weekday: 4 }, months: [0, 3, 6, 9], tz: 'America/New_York', time: '08:30', window: 'usually the last Thursday of the month after a quarter ends', basis: 'usual-timing', sourceId: 'bea-schedule', url: 'https://www.bea.gov/news/schedule' },
  { id: 'us-pce', placeIds: ['country:USA'], title: 'US PCE inflation, income and spending', base: 5, rule: { kind: 'last-weekday', weekday: 5 }, tz: 'America/New_York', time: '08:30', window: 'usually the last Friday of the month or close to it', basis: 'usual-timing', sourceId: 'bea-schedule', url: 'https://www.bea.gov/news/schedule' },
  { id: 'us-retail', placeIds: ['country:USA'], title: 'US retail sales', base: 4, rule: { kind: 'day', day: 15, shift: 'next-workday' }, tz: 'America/New_York', time: '08:30', window: 'usually around the 15th', basis: 'usual-timing', sourceId: 'census-schedule', url: 'https://www.census.gov/economic-indicators/calendar-listview.html' },
];
/** Releases no official calendar can be read for, and why (checked on 2026-11-29 and 2026-12-01). */
const NO_CALENDAR: Record<string, string> = {
  'de-cpi-flash': 'Destatis’s release calendar refuses automated readers (HTTP 403)',
  'in-cpi': 'MoSPI publishes its release calendar only through JavaScript',
};
const isWorkday = (d: Date) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
export function ruleDate(rule: Rule, year: number, month: number): string | undefined {
  const dim = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (rule.kind === 'day') {
    if (rule.day > dim) return undefined;
    const d = new Date(Date.UTC(year, month, rule.day));
    if (rule.shift === 'next-workday') while (!isWorkday(d)) d.setUTCDate(d.getUTCDate() + 1);
    return iso(d);
  }
  if (rule.kind === 'nth-weekday') {
    const first = new Date(Date.UTC(year, month, 1)); const off = (rule.weekday - first.getUTCDay() + 7) % 7;
    const day = 1 + off + (rule.n - 1) * 7; return day <= dim ? iso(new Date(Date.UTC(year, month, day))) : undefined;
  }
  if (rule.kind === 'weekday-on-or-after') {
    const d = new Date(Date.UTC(year, month, rule.day)); while (d.getUTCDay() !== rule.weekday) d.setUTCDate(d.getUTCDate() + 1);
    return iso(d);
  }
  if (rule.kind === 'bls-jobs') {
    const ref = new Date(Date.UTC(year, month - 1, 12)); // the survey week contains the 12th of last month
    const saturday = 12 + (6 - ref.getUTCDay());
    const d = new Date(Date.UTC(year, month - 1, saturday + 20)); // third Friday after that week
    // Holidays: 1 January moves a week later; 3–4 July moves to the Thursday before.
    if (d.getUTCMonth() === 0 && d.getUTCDate() === 1) d.setUTCDate(8);
    else if (d.getUTCMonth() === 6 && (d.getUTCDate() === 3 || d.getUTCDate() === 4)) d.setUTCDate(d.getUTCDate() - 1);
    return iso(d);
  }
  if (rule.kind === 'last-weekday') {
    const last = new Date(Date.UTC(year, month, dim)); const off = (last.getUTCDay() - rule.weekday + 7) % 7;
    return iso(new Date(Date.UTC(year, month, dim - off)));
  }
  // n-th working day (negative = from the end); `next` = of the following month.
  const [y, m] = rule.next ? [month === 11 ? year + 1 : year, (month + 1) % 12] : [year, month];
  const days: string[] = []; const n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  for (let d = 1; d <= n; d++) { const dt = new Date(Date.UTC(y, m, d)); if (isWorkday(dt)) days.push(iso(dt)); }
  return rule.n > 0 ? days[rule.n - 1] : days[days.length + rule.n];
}
/** Whether a reading covers an indicator in a month (the months from its first to its last date). */
const covers = (r: Reading, indicator: string, month: string) => { const c = r.coverage[indicator]; return !!c && c.from <= month && month <= c.to; };
const shortLabel = (label: string) => label.replace(/\s*\(.*\)$/, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Why a month of a release is placed by usual timing: the calendars that list it do not cover the
 *  month yet (or any more), have not listed it yet, could not be read, or none can be read for it. */
function uncoveredWhy(u: UsualDef, month: string, readings: Reading[]) {
  if (NO_CALENDAR[u.id]) return NO_CALENDAR[u.id];
  const defs = READERS.filter((r) => r.indicators.includes(u.id) && !(r.id === 'fred' && !(process.env.FRED_API_KEY || '').trim()));
  if (!defs.length) return 'No official calendar is read for this release';
  const read = defs.map((d) => ({ d, r: readings.find((x) => x.id === d.id) }));
  const held = read.filter((x) => x.r?.coverage[u.id]);
  const names = (xs: typeof read) => cap(xs.map((x) => x.d.name).join(' and ')), verb = (xs: typeof read, one: string, many: string) => (xs.length > 1 ? many : one);
  if (!held.length) {
    const fresh = read.filter((x) => x.r);
    if (fresh.length) return `${names(fresh)} ${verb(fresh, 'does', 'do')} not list it yet`;
    return `${cap(defs.map((d) => { const r = readerReading(d.id); return `${d.name} ${r ? `has not been readable since ${r.fetchedAt?.slice(0, 10) || r.readAt.slice(0, 10)}` : 'has not been read yet'}`; }).join(', and '))}`;
  }
  if (held.every((x) => x.r!.coverage[u.id].to < month)) return `${names(held)} ${verb(held, 'does', 'do')} not reach ${monthWords(month)} yet`;
  if (month < isoDay(Date.now()).slice(0, 7)) return `${names(held)} ${verb(held, 'lists', 'list')} upcoming releases only`;
  return `${names(held)} ${verb(held, 'does', 'do')} not list ${monthWords(month)}`;
}
/** Usual-timing (and published-rule) dates, for each month no calendar the terminal reads covers. */
function usualEvents(from: Date, to: Date, readings: Reading[] = currentReadings()): CalEvent[] {
  const out: CalEvent[] = [];
  const months = Math.ceil((to.getTime() - from.getTime()) / (30 * DAY)) + 1;
  for (const u of USUAL) {
    for (let k = -1; k <= months; k++) {
      const base = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + k, 1));
      if (u.months && !u.months.includes(base.getUTCMonth())) continue;
      const d = ruleDate(u.rule, base.getUTCFullYear(), base.getUTCMonth()); if (!d) continue;
      const t = Date.parse(`${d}T12:00:00Z`); if (t < from.getTime() - DAY || t > to.getTime()) continue;
      if (u.basis === 'usual-timing' && readings.some((r) => covers(r, u.id, d.slice(0, 7)))) continue; // an official date covers this month
      const why = u.basis === 'usual-timing' ? uncoveredWhy(u, d.slice(0, 7), readings) : undefined;
      const g = grade(u.base, u.kind === 'central-bank' ? 'Policy-rate fixing' : u.title.replace(/^(Euro area|Germany|UK|US|Japan|China|Canada|India) /, ''), u.placeIds);
      out.push({ id: `usual:${u.id}:${d}`, kind: u.kind || 'release', title: u.basis === 'usual-timing' ? `≈ ${u.title}` : u.title, placeIds: u.placeIds, start: zonedToUtc(d, u.time, u.tz), allDay: false,
        timeLabel: u.basis === 'usual-timing' ? `date not confirmed (${u.window})` : u.window, basis: u.basis, basisNote: why ? `${cap(u.window)}. ${why}, so the date is the usual timing.` : u.window, sourceId: u.sourceId, url: u.url, indicator: u.id, status: 'scheduled', ...g });
    }
  }
  return out;
}

// ───────────────────────── IGO meetings, votes and summits ─────────────────────────
interface IgoDef { id: string; title: string; placeIds: string[]; start: string; end?: string; base: number; baseWhy: string; url: string; basis: DateBasis; note?: string; votes?: boolean;
  /** When this row was last compared with its source. */ checked: string; }
/** A part-session of the European Parliament in 2027, from the calendar it adopted on 21 October 2025
 *  (its open data loads a year's sittings only during that year: until then this list stands in). */
const plenary = (start: string, end: string, where: 'Strasbourg' | 'Brussels'): IgoDef => ({
  id: `ep-plenary-${start}-${where === 'Brussels' ? 'bxl' : 'sxb'}`, title: `European Parliament plenary — ${where === 'Brussels' ? 'Brussels mini-session' : 'Strasbourg'} (votes)`, placeIds: ['igo:eu'], start, end,
  base: where === 'Brussels' ? 3 : 4, baseWhy: 'Parliament voting session', url: 'https://www.europarl.europa.eu/sedcms/documents/PRIORITY_INFO/1609/Calendar%20of%20part%20sessions%202027_EN.pdf', basis: 'official-curated', votes: true, checked: '2026-11-29',
});
// The hand-kept list: only a cross-check and a stand-in. The European Parliament's open data, the
// World Bank's meetings page, the news (two trusted outlets) and Wikidata are read by jobs; where one
// of them covers a meeting, it is the authority, and a row it contradicts is "to verify".
export const IGO_EVENTS: IgoDef[] = [
  { id: 'cop31-2026', title: 'COP31 UN Climate Change Conference — Antalya, Türkiye', placeIds: ['igo:un', 'country:TUR'], start: '2026-11-09', end: '2026-11-20', base: 4, baseWhy: 'UN climate conference', url: 'https://en.wikipedia.org/wiki/2026_United_Nations_Climate_Change_Conference', basis: 'official-curated', note: 'Leaders’ segment 11–12 November.', checked: '2026-11-29' },
  { id: 'cop31-leaders-2026', title: 'COP31 leaders’ segment', placeIds: ['igo:un', 'country:TUR'], start: '2026-11-11', end: '2026-11-12', base: 5, baseWhy: 'Heads of state at a UN summit', url: 'https://en.wikipedia.org/wiki/2026_United_Nations_Climate_Change_Conference', basis: 'official-curated', checked: '2026-11-29' },
  { id: 'ep-plenary-2026-11-11-bxl', title: 'European Parliament plenary — Brussels mini-session (votes)', placeIds: ['igo:eu'], start: '2026-11-11', end: '2026-11-12', base: 3, baseWhy: 'Parliament voting session', url: 'https://www.europarl.europa.eu/plenary/en/home.html', basis: 'official-curated', votes: true, checked: '2026-12-01' },
  { id: 'asean-49', title: '49th ASEAN Summit and Related Summits — Pasay City (Manila)', placeIds: ['igo:asean', 'country:PHL'], start: '2026-11-16', end: '2026-11-18', base: 4, baseWhy: 'Regional leaders’ summit', url: 'https://asean.org/', basis: 'official-curated', checked: '2026-11-29' },
  { id: 'apec-2026', title: 'APEC Economic Leaders’ Meeting — Shenzhen', placeIds: ['country:CHN'], start: '2026-11-18', end: '2026-11-19', base: 5, baseWhy: 'Asia-Pacific leaders’ summit (US and China present)', url: 'https://www.sz.gov.cn/en_szgov/news/infocus/APEC2026/', basis: 'official-curated', checked: '2026-11-29' },
  { id: 'ep-plenary-2026-11-23-sxb', title: 'European Parliament plenary — Strasbourg (votes)', placeIds: ['igo:eu'], start: '2026-11-23', end: '2026-11-26', base: 4, baseWhy: 'Parliament voting session (incl. annual EU budget)', url: 'https://www.europarl.europa.eu/plenary/en/home.html', basis: 'official-curated', votes: true, checked: '2026-12-01' },
  { id: 'opec-plus-2026-11', title: 'OPEC and non-OPEC Ministerial Meeting (OPEC+) — output policy', placeIds: ['igo:opec-plus', 'igo:opec'], start: '2026-11-29', base: 6, baseWhy: 'Oil-output decision', url: 'https://www.opec.org/', basis: 'to-verify', note: 'Date set at the 7 June 2026 meeting (reported by TASS); confirm on opec.org.', checked: '2026-11-29' },
  { id: 'ep-plenary-2026-12-14-sxb', title: 'European Parliament plenary — Strasbourg (votes)', placeIds: ['igo:eu'], start: '2026-12-14', end: '2026-12-17', base: 4, baseWhy: 'Parliament voting session', url: 'https://www.europarl.europa.eu/plenary/en/home.html', basis: 'official-curated', votes: true, checked: '2026-12-01' },
  { id: 'g20-2026', title: 'G20 Leaders’ Summit — Miami', placeIds: ['igo:g20', 'country:USA'], start: '2026-12-14', end: '2026-12-15', base: 5, baseWhy: 'Leaders’ summit of the largest economies', url: 'https://en.wikipedia.org/wiki/2026_G20_Miami_summit', basis: 'official-curated', checked: '2026-11-29' },
  { id: 'euco-2026-12', title: 'European Council summit (EU heads of government)', placeIds: ['igo:eu'], start: '2026-12-17', end: '2026-12-18', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)', url: 'https://data.consilium.europa.eu/doc/document/ST-17-2025-INIT/en/pdf', basis: 'official-curated', checked: '2026-11-29' },
  plenary('2027-01-18', '2027-01-21', 'Strasbourg'),
  plenary('2027-02-15', '2027-02-18', 'Strasbourg'),
  plenary('2027-03-08', '2027-03-11', 'Strasbourg'),
  { id: 'euco-2027-03', title: 'European Council summit (EU heads of government)', placeIds: ['igo:eu'], start: '2027-03-18', end: '2027-03-19', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)', url: 'https://data.consilium.europa.eu/doc/document/ST-28-2025-INIT/en/pdf', basis: 'to-verify', note: 'Dates the President of the European Council plans (note EUCO 28/25, 5 December 2025).', checked: '2026-11-29' },
  plenary('2027-04-12', '2027-04-15', 'Strasbourg'),
  { id: 'imf-wb-spring-2027', title: 'IMF and World Bank Spring Meetings — Washington, D.C.', placeIds: ['igo:imf', 'igo:world-bank'], start: '2027-04-12', end: '2027-04-18', base: 4, baseWhy: 'Finance ministers and central-bank governors at the IMF and World Bank', url: 'https://www.worldbank.org/en/meetings/splash/about', basis: 'to-verify', note: 'Dates from the World Bank’s list of future meetings; the main sessions fall within the week.', checked: '2026-12-01' },
  plenary('2027-04-28', '2027-04-29', 'Brussels'),
  plenary('2027-05-24', '2027-05-27', 'Strasbourg'),
  plenary('2027-06-14', '2027-06-17', 'Strasbourg'),
  { id: 'euco-2027-06', title: 'European Council summit (EU heads of government)', placeIds: ['igo:eu'], start: '2027-06-17', end: '2027-06-18', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)', url: 'https://data.consilium.europa.eu/doc/document/ST-28-2025-INIT/en/pdf', basis: 'to-verify', note: 'Dates the President of the European Council plans (note EUCO 28/25, 5 December 2025).', checked: '2026-11-29' },
  plenary('2027-07-05', '2027-07-08', 'Strasbourg'),
  plenary('2027-09-13', '2027-09-16', 'Strasbourg'),
  plenary('2027-10-04', '2027-10-07', 'Strasbourg'),
  { id: 'imf-wb-annual-2027', title: 'IMF and World Bank Annual Meetings — Washington, D.C.', placeIds: ['igo:imf', 'igo:world-bank'], start: '2027-10-04', end: '2027-10-09', base: 4, baseWhy: 'Finance ministers and central-bank governors at the IMF and World Bank', url: 'https://www.worldbank.org/en/meetings/splash/about', basis: 'to-verify', note: 'Dates from the World Bank’s list of future meetings; the main sessions fall within the week.', checked: '2026-12-01' },
  plenary('2027-10-18', '2027-10-21', 'Strasbourg'),
  { id: 'euco-2027-10', title: 'European Council summit (EU heads of government)', placeIds: ['igo:eu'], start: '2027-10-21', end: '2027-10-22', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)', url: 'https://data.consilium.europa.eu/doc/document/ST-13-2026-INIT/en/pdf', basis: 'to-verify', note: 'Dates the President of the European Council plans (note EUCO 13/26, 17 June 2026).', checked: '2026-11-29' },
  { id: 'cop32-2027', title: 'COP32 UN Climate Change Conference — Addis Ababa, Ethiopia', placeIds: ['igo:un', 'country:ETH'], start: '2027-11-08', end: '2027-11-19', base: 4, baseWhy: 'UN climate conference', url: 'https://unfccc.int/sites/default/files/resource/sbi2026_04E.pdf', basis: 'official-curated', checked: '2026-11-29' },
  plenary('2027-11-10', '2027-11-11', 'Brussels'),
  plenary('2027-11-22', '2027-11-25', 'Strasbourg'),
  { id: 'g20-2027', title: 'G20 Leaders’ Summit — Manchester', placeIds: ['igo:g20', 'country:GBR'], start: '2027-11-27', end: '2027-11-28', base: 5, baseWhy: 'Leaders’ summit of the largest economies', url: 'https://www.gov.uk/government/news/manchester-to-host-world-leaders-at-the-2027-g20-summit', basis: 'official-curated', checked: '2026-11-29' },
  plenary('2027-12-13', '2027-12-16', 'Strasbourg'),
  { id: 'euco-2027-12', title: 'European Council summit (EU heads of government)', placeIds: ['igo:eu'], start: '2027-12-16', end: '2027-12-17', base: 5, baseWhy: 'EU leaders’ summit (decisions by consensus)', url: 'https://data.consilium.europa.eu/doc/document/ST-13-2026-INIT/en/pdf', basis: 'to-verify', note: 'Dates the President of the European Council plans (note EUCO 13/26, 17 June 2026).', checked: '2026-11-29' },
];
/** The last day the hand-checked list of summits, assemblies and votes covers. */
export const igoListEnds = () => IGO_EVENTS.map((d) => d.end || d.start).sort().at(-1) || '';
function curatedIgoEvents(): CalEvent[] {
  return IGO_EVENTS.map((d) => ({ id: `igo:${d.id}`, kind: 'igo' as const, title: d.title, placeIds: d.placeIds, start: d.start, end: d.end, allDay: true, basis: d.basis,
    basisNote: d.basis === 'to-verify' ? `Single source — verify (row checked ${d.checked})` : `Published schedule, entered by hand (checked against its source on ${d.checked})`,
    sourceId: 'igo-calendars', url: d.url, note: d.note, status: 'scheduled' as const, ...grade(d.base, d.baseWhy, d.placeIds) }));
}

// Words that say what kind of event something is, not which one: they do not tell two meetings apart.
const GENERIC_WORDS = new Set(['summit', 'summits', 'meeting', 'meetings', 'conference', 'conferences', 'session', 'sessions', 'leaders', 'annual', 'related', 'heads', 'state', 'government', 'and', 'of', 'the', 'in', 'on', 'for', 'a', 'an', 'to', 'at', 'by', 'with']);
const tellingWords = (title: string) => new Set((title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']s\b/g, '').match(/[a-z0-9]+/g) || []).filter((w) => !GENERIC_WORDS.has(w) && !/^(19|20)\d\d$/.test(w)));
const dayNumber = (d: string) => Math.round(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) / DAY);
type MeetingLike = { title: string; start: string; end?: string; placeIds: string[] };
/** Whether two entries are the same meeting: an organization in common (a host country in common
 *  says nothing), starts within three days, and titles that share two telling words — or one,
 *  when a title has no more than that ("G7 summit"), or when the dates overlap and the word shared
 *  is the organization's own name ("G20 Leaders’ Summit 2026 (US presidency)" and "G20 Leaders’
 *  Summit — Miami"). The EU, say, holds a Council summit, a Parliament plenary and a summit with
 *  China in one week: an organization and a date are not enough. */
export function sameMeeting(a: MeetingLike, b: MeetingLike) {
  const orgs = a.placeIds.filter((p) => p.startsWith('igo:') && b.placeIds.includes(p));
  if (!orgs.length) return false;
  if (Math.abs(dayNumber(a.start) - dayNumber(b.start)) > 3) return false;
  const wa = tellingWords(a.title), wb = tellingWords(b.title);
  let shared = 0; const both: string[] = []; for (const w of wa) if (wb.has(w)) { shared++; both.push(w); }
  if (shared >= 2 || (shared === 1 && Math.min(wa.size, wb.size) <= 1)) return true;
  const overlap = a.start.slice(0, 10) <= (b.end || b.start).slice(0, 10) && b.start.slice(0, 10) <= (a.end || a.start).slice(0, 10);
  return overlap && both.some((w) => orgs.some((o) => o.slice(4).replace(/-/g, '') === w));
}
const dateRange = (start: string, end?: string) => {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
  return end && end !== start ? `${f(start, start.slice(0, 7) === end.slice(0, 7) ? { day: 'numeric' } : { day: 'numeric', month: 'long' })}–${f(end, { day: 'numeric', month: 'long', year: 'numeric' })}` : f(start, { day: 'numeric', month: 'long', year: 'numeric' });
};
/** Meetings read by the jobs from official pages and data (the European Parliament, the World Bank). */
function readerMeetings(readings: Reading[]): { ev: CalEvent; reader: Reading }[] {
  const out: { ev: CalEvent; reader: Reading }[] = [];
  for (const r of readings) for (const d of r.dates) {
    if (d.indicator !== 'meeting' || !d.key || !d.title) continue;
    const ep = r.id === 'ep';
    const base = ep ? (/Brussels/.test(d.title) ? 3 : 4) : 4, why = ep ? 'Parliament voting session' : 'Finance ministers and central-bank governors at the IMF and World Bank';
    out.push({ reader: r, ev: { id: `igo:${d.key}`, kind: 'igo', title: d.title, placeIds: d.placeIds || [], start: d.date, end: d.end, allDay: true, basis: 'official-live',
      basisNote: `${r.label} (${asRead(r)})`, sourceId: r.sourceId, url: d.url || r.url, status: 'scheduled', note: r.stale && r.fetchedAt ? `As read on ${r.fetchedAt.slice(0, 10)}: the source could not be read since.` : undefined, ...grade(base, why, d.placeIds || []) } });
  }
  return out;
}
/** The years a reader covers for meetings: the European Parliament's open data has a year once it
 *  lists any sitting of it; the World Bank's page lists the years it gives dates for. */
const meetingYears = (r: Reading) => new Set(r.dates.filter((d) => d.indicator === 'meeting').map((d) => d.date.slice(0, 4)));
/** A hand-kept row its live source contradicts: recorded once, importance 6, the organisation as entity. */
function recordListDisagreement(h: IgoDef, live: CalEvent | undefined, reader: Reading) {
  recordChange({
    key: `data:calendar:igo:${h.id}:${live ? `${live.start}-${live.end || ''}` : 'missing'}`, kind: 'data', entityIds: h.placeIds.filter((p) => p.startsWith('igo:')),
    title: `${h.title}: ${live ? `${readerName(reader)} gives ${dateRange(live.start.slice(0, 10), live.end)}; the hand-kept list has ${dateRange(h.start, h.end)}` : `${readerName(reader)} does not list it (hand-kept list: ${dateRange(h.start, h.end)})`}`,
    detail: `The live source is shown${live ? '' : ' and the hand-kept row is marked “to verify”'}: correct the row in IGO_EVENTS (server/econCalendar.ts). Read ${reader.readAt.slice(0, 10)}. Importance 6: a meeting date in doubt.`,
    url: reader.url, sourceId: reader.sourceId, quality: 'official', importance: 6, at: reader.readAt,
  });
}

/** Summits, assemblies and votes from every source, each meeting once: official live sources first
 *  (the European Parliament's open data, the World Bank's page), then the hand-kept list where no
 *  live source covers it (a row a live source contradicts is "to verify"), then dates reported in
 *  the trusted news, then Wikidata. A later source that finds a meeting already listed says whether
 *  its dates agree, in the listed entry's note. */
function igoEvents(readings: Reading[] = currentReadings()): CalEvent[] {
  const live = readerMeetings(readings);
  const out: CalEvent[] = live.map((x) => x.ev);
  for (const h of IGO_EVENTS) {
    const ev = curatedIgoEvents().find((e) => e.id === `igo:${h.id}`)!;
    const twin = live.find((x) => x.ev.id === ev.id || sameMeeting(x.ev, ev));
    if (twin) {
      const same = twin.ev.start === h.start && (twin.ev.end || twin.ev.start) === (h.end || h.start);
      twin.ev.basisNote = `${twin.ev.basisNote} · ${same ? 'matches the hand-kept list' : `the hand-kept list has ${dateRange(h.start, h.end)} — out of date`}`;
      if (!same) recordListDisagreement(h, twin.ev, twin.reader);
      continue;
    }
    // A row in a year the live source covers, which that source does not list, is in doubt.
    const reader = readings.find((r) => (r.id === 'ep' && /^ep-plenary-/.test(h.id)) || (r.id === 'wb-meetings' && /^imf-wb-/.test(h.id)));
    if (reader && meetingYears(reader).has(h.start.slice(0, 4))) {
      recordListDisagreement(h, undefined, reader);
      out.push({ ...ev, basis: 'to-verify', basisNote: `${cap(readerName(reader))} (read ${reader.readAt.slice(0, 10)}) does not list this meeting — confirm on the organiser’s site` });
      continue;
    }
    out.push(ev);
  }
  // Dates reported in the trusted news (two outlets or one official source).
  for (const m of meetingSignals()) {
    const org = ORGANISERS.find((o) => o.id === m.org); if (!org) continue;
    const ev: CalEvent = { id: `igo:${m.key}`, kind: 'igo', title: m.title, placeIds: m.placeIds, start: m.date, end: m.end, allDay: true, basis: 'reported',
      basisNote: `Reported by ${reportedBy(m)} (first seen ${m.firstSeen.slice(0, 10)}) — not on an official calendar the terminal reads`, sourceId: 'trusted-news', url: m.url, status: 'scheduled', ...grade(org.base, org.baseWhy, m.placeIds) };
    const twin = out.find((c) => c.kind === 'igo' && sameMeeting(c, ev));
    if (twin) { if (!/Reported by|reported by/.test(twin.basisNote || '')) twin.basisNote = `${twin.basisNote ? `${twin.basisNote} · ` : ''}${twin.start.slice(0, 10) === ev.start ? `also reported by ${reportedBy(m)}` : `reported by ${reportedBy(m)} for ${dateRange(ev.start, ev.end)} — one of the two is out of date`}`; continue; }
    out.push(ev);
  }
  // Meetings found in Wikidata (community-edited): only what no other source has.
  const checked = out.slice();
  const added: MeetingLike[] = [];
  for (const e of liveOrgEvents()) {
    const twin = checked.find((c) => sameMeeting(c, e));
    if (twin) {
      if (!/Wikidata/.test(twin.basisNote || '')) {
        const same = twin.start.slice(0, 10) === e.start && (!e.end || (twin.end || twin.start).slice(0, 10) === e.end);
        twin.basisNote = `${twin.basisNote ? `${twin.basisNote} · ` : ''}${same ? 'Wikidata has the same dates' : `Wikidata has ${dateRange(e.start, e.end)} — one of the two is out of date`}`;
      }
      continue;
    }
    if (added.some((x) => x.start === e.start && sameMeeting(x, e))) continue;
    added.push(e);
    const base = /summit|leaders/i.test(e.title) ? 5 : /ministerial|council|assembly|conference|congress|session/i.test(e.title) ? 4 : 3;
    const why = base === 5 ? 'Summit of an organization in the web' : base === 4 ? 'Ministerial meeting, assembly or conference' : 'Meeting of an organization in the web';
    // Graded by its title alone, without the organization's economic weight: anyone can add an item
    // to Wikidata, and a technical meeting of a large organization is not a leaders' summit. That
    // keeps these at 5 or below: under the reminders' threshold and never above a checked entry.
    const g = { importance: base, importanceWhy: [`${why}: ${base}`, 'Found in Wikidata only: not weighted by the organization’s size'] };
    out.push({ id: `igo:wd-${e.qid}`, kind: 'igo', title: e.location && !e.title.includes(e.location) ? `${e.title} — ${e.location}` : e.title, placeIds: e.placeIds, start: e.start, end: e.end, allDay: true,
      basis: 'reference-live', basisNote: 'From Wikidata (community-edited, read daily) — confirm on the organizer’s site', sourceId: 'wikidata', url: e.url, status: 'scheduled', ...g });
  }
  return out;
}

// ───────────────────────── Budget days (statutory / standing practice) ─────────────────────────
/** India presents an interim budget (a vote on account) when a general election falls in the first
 *  half of the year: the new government presents the full budget after it. */
const indiaElectionYear = (y: number) => listByType('event').some((e) => e.attrs?.category === 'election' && (e.attrs?.scope || 'national') === 'national'
  && String(e.attrs?.date || '').startsWith(String(y)) && String(e.attrs?.date) < `${y}-07-01` && relsOfType(e.id, 'affects', 'out').some((r) => r.to === 'country:IND'));
function budgetEvents(from: Date, to: Date): CalEvent[] {
  const out: CalEvent[] = [];
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear() + 1; y++) {
    const usDay = ruleDate({ kind: 'nth-weekday', weekday: 1, n: 1 }, y, 1)!; // first Monday of February
    out.push({ id: `budget:USA:${y}`, kind: 'budget', title: `US President’s budget request for FY${y + 1} (statutory deadline)`, placeIds: ['country:USA'], start: usDay, allDay: true, basis: 'official-rule', basisNote: 'Due by the first Monday in February (31 U.S.C. § 1105); often submitted late.', sourceId: 'us-budget-law', url: 'https://www.law.cornell.edu/uscode/text/31/1105', status: 'scheduled', ...grade(4, 'National budget', ['country:USA']) });
    const interim = indiaElectionYear(y);
    out.push({ id: `budget:IND:${y}`, kind: 'budget', title: `India ${interim ? 'interim Union Budget (vote on account)' : 'Union Budget'} ${y}–${String(y + 1).slice(2)}`, placeIds: ['country:IND'], start: `${y}-02-01`, allDay: true, basis: 'usual-timing',
      basisNote: `Presented on 1 February since 2017.${interim ? ' A general election falls in the first half of the year, so this is an interim budget; the new government presents the full one after the vote.' : ''}`, sourceId: 'india-budget', url: 'https://www.indiabudget.gov.in/', status: 'scheduled', ...grade(4, 'National budget', ['country:IND']) });
  }
  return out.filter((e) => e.start >= iso(from) && e.start <= iso(to));
}

// ───────────────────────── Graph events: elections, summits, curated events ─────────────────────────
function graphEvents(from: Date, to: Date): CalEvent[] {
  const out: CalEvent[] = [];
  for (const e of listByType('event')) {
    const cat = e.attrs?.category; const d = String(e.attrs?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(d) || cat === 'conflict' || cat === 'central-bank') continue;
    const end = String(e.attrs?.endDate || d);
    if (end < iso(from) || d > iso(to)) continue;
    const places = relsOfType(e.id, 'affects', 'out').map((r) => r.to).filter((id) => /^(country|state|city|igo):/.test(id));
    const local = (e.attrs?.scope || 'national') !== 'national';
    const kind: CalKind = cat === 'election' ? 'election' : cat === 'summit' ? 'igo' : 'event';
    const base = cat === 'election' ? (local ? 2 : 5) : cat === 'summit' ? 5 : 3;
    const g = grade(base, cat === 'election' ? (local ? 'State or city election' : 'National election') : cat === 'summit' ? 'Leaders’ summit' : 'Scheduled event', local ? [] : places);
    const el = e.attrs?.election;
    out.push({ id: `ev:${e.id}`, kind, title: e.name, placeIds: places.length ? places : [e.id], start: d, end: end !== d ? end : undefined, allDay: true, entityId: e.id,
      basis: e.depth === 'curated' ? 'official-curated' : 'official-live', basisNote: e.depth === 'curated' ? 'Curated event (cited source)' : 'Wikipedia electoral calendar / election article',
      sourceId: e.sources?.[0] || 'wikipedia-elections', url: e.attrs?.url, status: el?.status === 'completed' ? 'released' : d < iso(new Date()) ? 'result-pending' : 'scheduled',
      result: el?.winner?.name ? { headline: `Won by ${el.winner.name}${el.winner.party ? ` (${el.winner.party})` : ''}`, sourceId: 'wikipedia-election-results', retrievedAt: el.fetchedAt || '', url: el.url } : undefined, ...g });
  }
  return out;
}

// ───────────────────────── Results ─────────────────────────
function transform(points: { t: string; v: number }[], t: Transform, i: number): number | undefined {
  const p = points[i]; if (!p) return undefined;
  const prevN = (n: number) => points[i - n]?.v;
  switch (t) {
    case 'level': return p.v;
    case 'diff': return prevN(1) == null ? undefined : p.v - prevN(1)!;
    case 'mom': return prevN(1) ? (p.v / prevN(1)! - 1) * 100 : undefined;
    case 'qoq': return prevN(1) ? (p.v / prevN(1)! - 1) * 100 : undefined;
    case 'yoy': return prevN(12) ? (p.v / prevN(12)! - 1) * 100 : undefined;
  }
}
export const fmtResult = (v: number, unit: string) => unit === '%' ? `${v.toFixed(1)}%`
  : unit.startsWith('%') ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%${unit.slice(1)}`
  : `${unit === 'k jobs' && v > 0 ? '+' : ''}${Math.round(v).toLocaleString('en-US')} ${unit}`;
/** The reference period a release covers: `lag` months back (or the previous quarter for quarterly data). */
export function expectedPeriod(releaseDate: string, quarterly = false, lag = 1) {
  const d = new Date(`${releaseDate.slice(0, 10)}T00:00:00Z`);
  if (quarterly) { const q = Math.floor(d.getUTCMonth() / 3); const y = q === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear(); const pq = q === 0 ? 3 : q - 1; return `${y}-${String(pq * 3 + 1).padStart(2, '0')}`; }
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - lag, 1)); return m.toISOString().slice(0, 7);
}
export function seriesResult(points: { t: string; v: number }[], spec: SeriesSpec, releaseDate: string) {
  if (points.length < 2) return undefined;
  const want = expectedPeriod(releaseDate, spec.quarterly, spec.lag ?? 1);
  const i = points.length - 1;
  // The newest observation must be for the period this release covers (or later), else it is not out yet.
  if (points[i].t.slice(0, 7) < want) return undefined;
  const actual = transform(points, spec.transform, i), previous = transform(points, spec.transform, i - 1);
  if (actual == null) return undefined;
  return { label: spec.label, actual, previous, unit: spec.unit, period: points[i].t.slice(0, 7) };
}
/** The last day of a period ('2026-10' → 2026-10-31, '2026-07-01' quarterly → 2026-09-30). */
const periodEnd = (p: string, quarterly = false) => { const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7)); const last = new Date(Date.UTC(y, m - 1 + (quarterly ? 3 : 1), 0)); return iso(last); };

/** Every result source: its id (a source in the list), how long after a release it is looked for,
 *  and how often it is read while a release waits for its figure. */
type ResultSource = 'fred' | 'eurostat' | 'bis-policy' | 'ons-cpi' | 'statcan-cpi';
const RESULT_SOURCES: Record<ResultSource, { label: string; windowDays: number; lag: string }> = {
  fred: { label: 'FRED', windowDays: 10, lag: 'within minutes to hours of each release' },
  eurostat: { label: 'Eurostat', windowDays: 10, lag: 'at 11:00 Luxembourg time on release day' },
  'ons-cpi': { label: 'ONS', windowDays: 10, lag: 'at 07:00 UK time on release day' },
  'statcan-cpi': { label: 'Statistics Canada', windowDays: 10, lag: 'at 08:30 ET on release day' },
  'bis-policy': { label: 'BIS daily policy rates', windowDays: 30, lag: 'about 5 to 40 days after a decision, depending on the bank' },
};
interface SourceState { lastReadAt?: string; newest?: string; error?: string; errorAt?: string; lastResult?: { id: string; title: string; at: string }; }
const SOURCES_KV = 'econ:result-sources';
const sourceStates = () => kvGet<Partial<Record<ResultSource, SourceState>> | null>(SOURCES_KV, null) || {};
/** Per source: read during this run (ok, newest) or failed. `due`: read for a release of the last day
 *  and a half, which is due every round (other reads keep a copy longer by design: the BIS 3 hours, the
 *  daily check of each source a day), so only these say whether the round refreshed. */
interface RunRead { ok: boolean; newest?: string; error?: string; fetchedAt?: string; due?: boolean; }

/** How long after a release its figure was read ("38 minutes", "5 hours", "2 days"). */
const after = (fromIso: string, toIso: string) => { const m = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000)); return m < 120 ? `${m} minute${m === 1 ? '' : 's'}` : m < 48 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`; };
/** A FRED series for a release's result, with the time FRED last changed it (the Last-Modified of its
 *  CSV, e.g. 25 November 2026 13:55 UTC for the GDP series, 25 minutes after the second estimate). */
const fredSince = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 27, 1)).toISOString().slice(0, 10);
async function fredForResult(id: string, since: string, ttlSec: number) {
  return cached(`fred:result:${id}:${since}`, ttlSec, async () => {
    const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${since}`;
    const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: 20000 });
    if (!res.ok) throw new Error(`${res.status} from fred.stlouisfed.org (${id})`);
    const points = parseCsv(await res.text()).slice(1).map((r) => ({ t: r[0], v: parseFloat(r[1]) })).filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.t) && Number.isFinite(p.v));
    const changed = Date.parse(res.headers.get('last-modified') || '');
    return { points: requireRows(points, 2, `FRED ${id}`), changedAt: Number.isFinite(changed) ? new Date(changed).toISOString() : undefined };
  }, { grace: 0 });
}
async function usResult(ev: CalEvent, maxAgeSec: number, reads: Map<ResultSource, RunRead>): Promise<CalResult | undefined> {
  const def = US_RELEASES.find((r) => r.indicator === ev.indicator); if (!def?.series) return undefined;
  const parts: string[] = []; let first: ReturnType<typeof seriesResult> | undefined; let at = '';
  for (const spec of def.series) {
    // Asked from a start date that moves monthly (one cached copy, not one a day), and again every
    // quarter of an hour on release day: a release shows within minutes of FRED having it.
    const r = await fredForResult(spec.fred, fredSince(), Math.max(60, maxAgeSec));
    // A quarterly series ends a quarter back by nature (some 90 days at a third estimate): it does not
    // say whether FRED stopped updating, so FRED's newest date comes from its monthly series.
    const last = r.data.points.at(-1); if (last) noteRead(reads, 'fred', { ok: !r.stale, newest: spec.quarterly ? undefined : periodEnd(last.t.slice(0, 7)), fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined, due: maxAgeSec < 3600 });
    // FRED last changed the series before this release: it does not have the release's figures yet.
    // GDP's second and third estimates report a quarter the series already has from the estimate
    // before, so the period alone cannot tell them apart. (A date placed by usual timing may be later
    // than the real release, so this test is kept for dates an official calendar gives.)
    if (ev.basis !== 'usual-timing' && r.data.changedAt && r.data.changedAt < ev.start) return undefined;
    const res = seriesResult(r.data.points, spec, ev.start);
    if (!res) return undefined; // not published yet
    first ||= res; at = r.fetchedAt;
    // The previous period comes from the same download, so it is the figure as revised since it was first published.
    parts.push(`${res.label} ${fmtResult(res.actual, res.unit)}${res.previous != null ? ` (prev. ${fmtResult(res.previous, res.unit)}, as revised)` : ''}`);
  }
  return first && { headline: `${parts.join(' · ')} — ${first.period}`, actual: first.actual, previous: first.previous, unit: first.unit, period: first.period, sourceId: 'fred', retrievedAt: at,
    readNote: `Read from FRED ${after(ev.start, at)} after the release`, url: `https://fred.stlouisfed.org/series/${def.series[0].fred}` };
}
const noteRead = (reads: Map<ResultSource, RunRead>, s: ResultSource, r: RunRead) => {
  const had = reads.get(s);
  if (!had || !had.ok) { reads.set(s, { ...r, due: r.due || had?.due }); return; }
  if (r.due) had.due = true;
  // Several series of one source: the source is as current as its freshest series (each series has its own rhythm).
  if (r.ok && r.newest && (!had.newest || r.newest > had.newest)) had.newest = r.newest;
  if (r.fetchedAt && (!had.fetchedAt || r.fetchedAt < had.fetchedAt)) had.fetchedAt = r.fetchedAt;
};

export function parseJsonStatSeries(j: any): { t: string; v: number }[] {
  const idx = j?.dimension?.time?.category?.index || {};
  const vals = j?.value || {};
  return Object.entries<number>(idx).map(([t, i]) => ({ t, v: Array.isArray(vals) ? vals[i] : vals[String(i)] })).filter((p) => typeof p.v === 'number').sort((a, b) => a.t.localeCompare(b.t)) as { t: string; v: number }[];
}
/** Euro-area HICP: the flash estimate as first released (prc_hicp_fpd, release FLS, ECOICOP 2) and,
 *  should that dataset not answer, the monthly rates (prc_hicp_minr). The old prc_hicp_manr stopped at
 *  2025-12 when Eurostat moved to ECOICOP 2. */
export const EA_HICP = {
  flash: 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_fpd?format=JSON&geo=EA&coicop18=TOTAL&unit=RCH_A&release=FLS&lastTimePeriod=4',
  monthly: 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?format=JSON&geo=EA&coicop18=TOTAL&unit=RCH_A&lastTimePeriod=4',
};
const readHicp = (key: string, url: string, maxAgeSec: number) => cached(key, 3 * 3600, async () => requireRows(parseJsonStatSeries(await fetchJson(url, {}, 30000)), 1, `Eurostat ${key}`), { maxAgeSec, grace: 0 });
async function eaHicpSeries(maxAgeSec: number) {
  try { return { ...(await readHicp('econ:ea-hicp-fpd', EA_HICP.flash, maxAgeSec)), dataset: 'prc_hicp_fpd' as const }; }
  catch (e) { return { ...(await readHicp('econ:ea-hicp-minr', EA_HICP.monthly, maxAgeSec)), dataset: 'prc_hicp_minr' as const, flashError: String((e as any)?.message || e) }; }
}
async function eaHicpResult(ev: CalEvent, maxAgeSec: number, reads: Map<ResultSource, RunRead>): Promise<CalResult | undefined> {
  let r: { data: { t: string; v: number }[]; fetchedAt: string; stale: boolean; dataset: 'prc_hicp_fpd' | 'prc_hicp_minr' } = await eaHicpSeries(maxAgeSec);
  const want = expectedPeriod(ev.start);
  noteRead(reads, 'eurostat', { ok: !r.stale, newest: r.data.at(-1) ? periodEnd(r.data.at(-1)!.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined, due: maxAgeSec < 3600 });
  // Which of Eurostat's two datasets has a flash first is not documented: if the flash dataset does
  // not have the month yet, the monthly one is looked at too, and the result says which gave it.
  let laterFlash = false;
  if (r.dataset === 'prc_hicp_fpd' && (r.data.at(-1)?.t.slice(0, 7) || '') < want) {
    try { const m = await readHicp('econ:ea-hicp-minr', EA_HICP.monthly, maxAgeSec); if ((m.data.at(-1)?.t.slice(0, 7) || '') >= want) { r = { ...m, dataset: 'prc_hicp_minr' as const }; laterFlash = true; } } catch { /* the flash dataset's answer stands */ }
  }
  const pts = r.data; const last = pts.at(-1);
  if (!last || last.t.slice(0, 7) < want) return undefined;
  const flash = r.dataset === 'prc_hicp_fpd';
  const which = flash ? ' (flash estimate)' : laterFlash ? ' (monthly data: the flash dataset did not have it yet)' : ' (monthly data; the flash dataset could not be read)';
  return { headline: `Inflation ${last.v.toFixed(1)}% y/y${pts.at(-2) ? ` (prev. ${pts.at(-2)!.v.toFixed(1)}%)` : ''} — ${last.t}${which}`, actual: last.v, previous: pts.at(-2)?.v, unit: '% y/y', period: last.t, sourceId: 'eurostat', retrievedAt: r.fetchedAt,
    readNote: `Read from ${r.dataset} ${after(ev.start, r.fetchedAt)} after the release`, url: `https://ec.europa.eu/eurostat/databrowser/view/${r.dataset}/default/table` };
}
/** UK CPI annual rate (ONS series D7G7 in dataset MM23): its months, and the next release it announces. */
export function parseOnsSeries(j: any) {
  const MON: Record<string, string> = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
  const points = (Array.isArray(j?.months) ? j.months : []).map((m: any) => { const x = /^(\d{4}) ([A-Z]{3})$/.exec(String(m.date || '')); const v = Number(m.value); return x && MON[x[2]] && String(m.value).trim() !== '' && Number.isFinite(v) ? { t: `${x[1]}-${MON[x[2]]}`, v } : undefined; }).filter(Boolean).sort((a: any, b: any) => a.t.localeCompare(b.t)) as { t: string; v: number }[];
  return { points, nextRelease: String(j?.description?.nextRelease || ''), title: String(j?.description?.title || '') };
}
export const ONS_CPI_URL = 'https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/mm23/data';
async function onsSeries(maxAgeSec: number) {
  return cached('econ:ons-d7g7', 3 * 3600, async (v) => { const t = await fetchConditional(ONS_CPI_URL, v, { Accept: 'application/json' }, 30000); if (t === NOT_MODIFIED) return NOT_MODIFIED; const p = parseOnsSeries(JSON.parse(t)); requireRows(p.points, 12, 'ONS D7G7'); return p; }, { maxAgeSec, grace: 0, conditional: true });
}
async function onsResult(ev: CalEvent, maxAgeSec: number, reads: Map<ResultSource, RunRead>): Promise<CalResult | undefined> {
  const r = await onsSeries(maxAgeSec); const pts = r.data.points; const last = pts.at(-1);
  noteRead(reads, 'ons-cpi', { ok: !r.stale, newest: last ? periodEnd(last.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined, due: maxAgeSec < 3600 });
  if (!last || last.t < expectedPeriod(ev.start)) return undefined;
  return { headline: `CPI ${last.v.toFixed(1)}% y/y${pts.at(-2) ? ` (prev. ${pts.at(-2)!.v.toFixed(1)}%)` : ''} — ${last.t}`, actual: last.v, previous: pts.at(-2)?.v, unit: '% y/y', period: last.t, sourceId: 'ons-cpi', retrievedAt: r.fetchedAt,
    readNote: `Read from the ONS ${after(ev.start, r.fetchedAt)} after the release`, url: 'https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/mm23' };
}
/** Statistics Canada's all-items CPI (vector 41690973, table 18-10-0004-01) is an index (2002 = 100):
 *  the year-on-year rate is the terminal's own calculation, I(t) / I(t−12) − 1, to one decimal. */
export function parseStatcanCpi(j: any) {
  const pts = (j?.[0]?.object?.vectorDataPoint || []).map((p: any) => ({ t: String(p.refPer || '').slice(0, 7), v: Number(p.value), released: String(p.releaseTime || '') })).filter((p: any) => /^\d{4}-\d{2}$/.test(p.t) && Number.isFinite(p.v)).sort((a: any, b: any) => a.t.localeCompare(b.t)) as { t: string; v: number; released: string }[];
  const yoy = (i: number) => { const p = pts[i]; if (!p) return undefined; const [y, m] = p.t.split('-').map(Number); const back = pts.find((q) => q.t === `${y - 1}-${String(m).padStart(2, '0')}`); return back ? Math.round((p.v / back.v - 1) * 1000) / 10 : undefined; };
  return { points: pts, yoy };
}
export const STATCAN_WDS = 'https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorsAndLatestNPeriods';
async function statcanSeries(maxAgeSec: number) {
  return cached('econ:statcan-cpi', 3 * 3600, async () => { const j = await postJson(STATCAN_WDS, JSON.stringify([{ vectorId: 41690973, latestN: 14 }])); if (j?.[0]?.status !== 'SUCCESS') throw new Error(`Statistics Canada answered ${j?.[0]?.status || 'without a status'}`); const p = parseStatcanCpi(j); requireRows(p.points, 13, 'Statistics Canada CPI'); return j; }, { maxAgeSec, grace: 0 });
}
async function statcanResult(ev: CalEvent, maxAgeSec: number, reads: Map<ResultSource, RunRead>): Promise<CalResult | undefined> {
  const r = await statcanSeries(maxAgeSec); const p = parseStatcanCpi(r.data); const i = p.points.length - 1; const last = p.points[i];
  noteRead(reads, 'statcan-cpi', { ok: !r.stale, newest: last ? periodEnd(last.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined, due: maxAgeSec < 3600 });
  if (!last || last.t < expectedPeriod(ev.start)) return undefined;
  const now = p.yoy(i), prev = p.yoy(i - 1); if (now == null) return undefined;
  return { headline: `CPI ${now > 0 ? '+' : ''}${now.toFixed(1)}% y/y${prev != null ? ` (prev. ${prev > 0 ? '+' : ''}${prev.toFixed(1)}%)` : ''} — ${last.t} (computed from Statistics Canada’s index)`, actual: now, previous: prev, unit: '% y/y', period: last.t, sourceId: 'statcan-cpi', retrievedAt: r.fetchedAt,
    computed: `The terminal’s calculation: index ${last.v} (${last.t}) over index ${p.points.find((q) => q.t === `${Number(last.t.slice(0, 4)) - 1}${last.t.slice(4)}`)?.v} a year earlier, minus 1; table 18-10-0004-01, vector 41690973`,
    readNote: `Read from Statistics Canada ${after(ev.start, r.fetchedAt)} after the release`, url: 'https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1810000401' };
}

// Central banks: the BIS daily series change on the day a decision takes effect: the Bank of England
// the same day, the Fed and the Bank of Canada the next day, the Bank of Japan the next business day,
// the ECB the following Wednesday (verified in the BIS daily history). A result needs the BIS data to
// reach that day; a move of the rate within ten days of the decision is taken as its outcome.
const BIS_AREA: Record<string, string> = { USA: 'US', XM: 'XM', GBR: 'GB', JPN: 'JP', CAN: 'CA', CHN: 'CN' };
const bisArea = (area: string) => BIS_AREA[area] || getEntity(`country:${area}`)?.iso2 || area;
const addDays = (d: string, n: number) => isoDay(Date.parse(`${d}T12:00:00Z`) + n * DAY);
export function effectiveDay(area: string, decision: string) {
  const wd = new Date(`${decision}T12:00:00Z`).getUTCDay();
  if (area === 'GBR') return decision;
  if (area === 'USA' || area === 'CAN') return addDays(decision, 1);
  if (area === 'JPN') return addDays(decision, wd === 5 ? 3 : wd === 6 ? 2 : 1);
  if (area === 'XM') return addDays(decision, ((3 - wd + 7) % 7) || 7);
  return addDays(decision, 10);
}
const MOVE_WINDOW_DAYS = 10;
const rateOn = (s: DailyRates, day: string) => { if (day < s.first.t) return undefined; let v = s.first.v; for (const st of s.steps) { if (st.t > day) break; v = st.v; } return v; };
export function bankDecision(series: DailyRates | undefined, area: string, decision: string, reach = 'the BIS daily data reach') {
  if (!series) return { waiting: 'no BIS daily series for this bank' };
  const eff = effectiveDay(area, decision);
  const move = series.steps.find((st) => st.t >= decision && st.t <= addDays(decision, MOVE_WINDOW_DAYS));
  if (!move && series.last.t < eff) return { waiting: `${reach} ${series.last.t}; the decision takes effect on ${eff}` };
  const before = rateOn(series, addDays(decision, -1)), after = move ? move.v : rateOn(series, eff);
  if (after == null) return { waiting: 'the BIS daily series starts after this decision' };
  const bp = before == null ? undefined : Math.round((after - before) * 100);
  return { result: { before, after, bp, effective: move?.t || eff, moved: !!move } };
}
type Decision = NonNullable<ReturnType<typeof bankDecision>['result']>;
const decisionHeadline = ({ after, bp }: Decision) => (bp == null ? `Policy rate ${after.toFixed(2)}% after the meeting` : bp === 0 ? `Held at ${after.toFixed(2)}%` : `${bp > 0 ? 'Raised' : 'Cut'} ${Math.abs(bp)} bp to ${after.toFixed(2)}%`);
/** The banks whose own daily series the 'policy-rates' job (server/marketWatch.ts) reads every hour: the
 *  Fed (FRED, the mid-point of the target range), the ECB (deposit facility rate), the Bank of England
 *  (Bank Rate) and the Bank of Canada (target for the overnight rate). Each dates a change as the BIS
 *  does and holds the BIS's value, within a day or two of the decision instead of days to weeks. */
const ownSeriesOf = (area: string) => OFFICIAL_RATES.find((o) => o.area === bisArea(area));
/** The job's copy is used (kept an hour); the calendar never reads a bank's series before the job has. */
const OWN_SERIES_MAX_AGE_SEC = 3600;
type BankWait = { waiting: string; waitingFor: string };
/** A decision from the bank's own series, as the policy-rates job last read it: only from a copy read
 *  after the decision; a decision to hold only once the series goes past the day it would take effect
 *  (a row for that day may be written before the decision is). Undefined when the job has not read the
 *  series, or the copy in hand is an older one: the BIS is then the only source. */
async function ownSeriesDecision(area: string, decision: string, decidedAt: string): Promise<CalResult | { waiting: string } | undefined> {
  const own = ownSeriesOf(area);
  if (!own || !sameDayPolicyRate(own.area)) return undefined;
  const r = await officialRates(own.area, { maxAgeSec: OWN_SERIES_MAX_AGE_SEC, grace: 0 }).catch(() => undefined);
  if (!r || r.stale) return undefined;
  const reach = `the ${own.bank}’s own series reaches`;
  if (Date.parse(r.fetchedAt) <= Date.parse(decidedAt)) return { waiting: `${reach} ${r.data.series.last.t}, as read before the decision` };
  const d = bankDecision(r.data.series, area, decision, reach);
  if (!d.result) return { waiting: d.waiting! };
  if (!d.result.moved && r.data.series.last.t <= d.result.effective) return { waiting: `${reach} ${r.data.series.last.t}; a decision to hold is read once it goes past ${d.result.effective}, the day it takes effect` };
  const { before, after: rate, effective } = d.result;
  return { headline: decisionHeadline(d.result), actual: rate, previous: before, unit: '%', period: effective, effective, sourceId: own.sourceId, retrievedAt: r.fetchedAt, url: own.url,
    readNote: `Read from the ${own.bank}’s own series (${own.basis}), ${after(decidedAt, r.fetchedAt)} after the decision; the BIS gives the same figure days to weeks later` };
}
/** Decision from the bank's own series where the terminal reads one, else from the BIS daily policy
 *  rates: the rate in force on the day the decision took effect vs the day before the decision. */
async function bankResult(area: string, decision: string, decidedAt: string, reads: Map<ResultSource, RunRead>, maxAgeSec: number): Promise<CalResult | BankWait | undefined> {
  const own = ownSeriesOf(area);
  const fromOwn = await ownSeriesDecision(area, decision, decidedAt);
  if (fromOwn && !('waiting' in fromOwn)) return fromOwn;
  const daily = await policyRateDaily({ maxAgeSec, grace: 0 });
  const s = daily.data.series[bisArea(area)];
  const newest = Object.entries(daily.data.series).filter(([a]) => Object.values(BIS_AREA).includes(a)).map(([, x]) => x.last.t).sort().at(-1);
  noteRead(reads, 'bis-policy', { ok: !daily.stale, newest, fetchedAt: daily.fetchedAt, error: daily.stale ? 'older copy' : undefined });
  const d = bankDecision(s, area, decision);
  const bisFor = `the BIS daily policy rates, which publish ${RESULT_SOURCES['bis-policy'].lag}`;
  if (!d.result) return fromOwn ? { waiting: `${fromOwn.waiting}; ${d.waiting}`, waitingFor: `the ${own!.bank}’s own series, which gives a new rate ${own!.lag}, or ${bisFor}` } : { waiting: d.waiting!, waitingFor: bisFor };
  const { before, after, effective } = d.result;
  return { headline: decisionHeadline(d.result), actual: after, previous: before, unit: '%', period: effective, effective, sourceId: 'bis-policy', retrievedAt: daily.fetchedAt, url: `https://data.bis.org/topics/CBPOL/BIS%2CWS_CBPOL%2C1.0/D.${encodeURIComponent(bisArea(area))}` };
}

// ───────────────────────── Build & refresh ─────────────────────────
let calendar: CalEvent[] = [];
/** Every meeting the last build knew, whatever its date (the calendar keeps 45 days back to 120 ahead). */
let knownMeetings: CalEvent[] = [];
interface BuildStatus { at: string; errors: string[]; counts: Record<string, number>; igoListEnds: string;
  readers: { id: string; label: string; sourceId: string; readAt?: string; fetchedAt?: string; stale?: boolean; newest?: string; errors?: string[] }[];
  approximate: string[];
  /** Releases whose next date is by usual timing, once each: why no official date was read. */ notRead: { release: string; next: string; why: string }[];
  results?: ReturnType<typeof resultsSummary>; }
let lastBuild: BuildStatus | null = null;
let toldSig = '';
/** Tell open pages when the calendar reads differently from the last time they were told. */
function announce() {
  const sig = crypto.createHash('sha1').update(JSON.stringify([calendar, lastBuild?.errors])).digest('hex');
  if (sig !== toldSig) { toldSig = sig; publish('calendar'); }
}
const resultsStore = () => kvGet<Record<string, CalResult> | null>('econ:results', null) || {};
const missedStore = () => kvGet<Record<string, string> | null>('econ:results-missed', null) || {};
const eventTime = (e: Pick<CalEvent, 'start'>) => Date.parse(e.start.length === 10 ? `${e.start}T23:59:00Z` : e.start);
/** Where a release's or decision's result is waiting: a note for the event (BIS lags its decisions). */
const waitingNote = new Map<string, string>();
/** Each event's own note as built, so result notes are added to it, not piled on each round. */
const baseNotes = new Map<string, string | undefined>();
const joinNote = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;
function composeNote(e: CalEvent) {
  const missed = missedStore()[e.id];
  e.note = joinNote(baseNotes.get(e.id), !e.result && missed ? `Result not read: released while the terminal was not running (since ${missed.slice(0, 10)}).` : undefined, !e.result && !missed ? waitingNote.get(e.id) : undefined);
}

export async function buildCalendar(o: { maxAgeSec?: number } = {}) {
  const from = new Date(Date.now() - 45 * DAY), to = new Date(Date.now() + 120 * DAY);
  const errors: string[] = [];
  const ends = await readBankPages(errors, o.maxAgeSec);
  const readings = currentReadings();
  const releases: CalEvent[] = [];
  for (const r of readings) for (const d of r.dates) if (d.indicator !== 'meeting') { const e = releaseEvent(d, r); if (e) releases.push(e); }
  const usual = usualEvents(from, to, readings);
  const whyOf = (e: CalEvent) => e.basisNote?.split('. ').slice(1).join('. ').replace(/, so the date is the usual timing\.$/, '') || '';
  const approximate = [...new Set(usual.filter((e) => e.basis === 'usual-timing').map((e) => `${e.title.replace(/^≈ /, '')} (${e.start.slice(0, 7)}): ${whyOf(e)}`))];
  const notRead: BuildStatus['notRead'] = [];
  for (const e of usual.filter((x) => x.basis === 'usual-timing' && x.start.slice(0, 10) >= isoDay(Date.now())).sort((a, b) => a.start.localeCompare(b.start))) {
    const release = e.title.replace(/^≈ /, ''); if (!notRead.some((x) => x.release === release)) notRead.push({ release, next: e.start.slice(0, 10), why: whyOf(e) });
  }
  for (const r of READERS) { const x = readerReading(r.id); if (x?.stale && x.fetchedAt) errors.push(`${cap(r.name)}: using the reading of ${x.fetchedAt.slice(0, 10)}${x.errors.length ? ` (${x.errors[0]})` : ''}`); }
  const all = new Map<string, CalEvent>();
  knownMeetings = igoEvents(readings);
  for (const e of [...releases, ...bankEvents(), ...usual, ...knownMeetings, ...budgetEvents(from, to)]) {
    if ((e.end || e.start).slice(0, 10) < iso(from) || e.start.slice(0, 10) > iso(to)) continue;
    if (!all.has(e.id)) all.set(e.id, e); // first source wins (official calendars come first)
  }
  for (const e of deadlineEvents()) if (!all.has(e.id)) all.set(e.id, e); // policy deadlines: 45 days back to the furthest date read (server/deadlines.ts)
  const stored = resultsStore(), missed = missedStore();
  // A release placed by usual timing before an official calendar listed it may hold its result under
  // the old id (usual:<indicator>:<guessed day>): carried over to the official date, silently, so the
  // same figure is not announced twice.
  const carried = carryOverResults([...all.values()], stored);
  if (carried) kvSet('econ:results', stored);
  baseNotes.clear();
  calendar = [...all.values()].map((e) => {
    const resultFrom = resultSourceFor(e);
    const res = stored[e.id];
    const x: CalEvent = { ...e, resultFrom, ...(res ? { result: e.result || res, status: 'released' as const } : {}) };
    baseNotes.set(x.id, x.note);
    if (!res && missed[e.id]) x.resultFrom = undefined;
    composeNote(x);
    return x;
  }).sort((a, b) => a.start.localeCompare(b.start));
  const counts: Record<string, number> = {}; for (const e of calendar) counts[e.kind] = (counts[e.kind] || 0) + 1;
  lastBuild = {
    at: new Date().toISOString(), errors, counts, igoListEnds: igoListEnds(), approximate, notRead,
    readers: READERS.map((r) => { const x = readerReading(r.id); return { id: r.id, label: r.label, sourceId: r.sourceId, readAt: x?.readAt, fetchedAt: x?.fetchedAt, stale: x?.stale, newest: x?.newest, errors: x?.errors?.length ? x.errors : undefined }; }),
    results: lastBuild?.results,
  };
  emitUpcoming();
  announce();
  return { ...lastBuild, bankEnds: ends };
}

/** Results stored under a usual-timing id whose release now has an official date: the same release
 *  if the indicator matches and the result's period is the one the official date reports. */
function carryOverResults(events: CalEvent[], stored: Record<string, CalResult>) {
  let n = 0;
  for (const e of events) {
    if (stored[e.id] || !e.id.startsWith('rel:') || !e.indicator) continue;
    const def = US_RELEASES.find((r) => r.indicator === e.indicator)?.series?.[0];
    const want = expectedPeriod(e.start, def?.quarterly, def?.lag ?? 1);
    const old = Object.entries(stored).find(([k, r]) => k.startsWith(`usual:${e.indicator}:`) && (r.period || '').slice(0, 7) === want && Math.abs(Date.parse(k.split(':')[2]) - Date.parse(e.start.slice(0, 10))) <= 20 * DAY);
    if (old) { stored[e.id] = old[1]; n++; }
  }
  return n;
}
/** Where the terminal reads an event's result from (a source id), or undefined when it reads none:
 *  FRED for US releases it has series for, Eurostat for euro-area flash inflation, the ONS for UK
 *  CPI, Statistics Canada for Canadian CPI, the BIS for central-bank decisions. Other releases are
 *  listed without a result, and the calendar says the terminal does not read it rather than that it
 *  is not published. */
export function resultSourceFor(e: Pick<CalEvent, 'id' | 'kind' | 'basis' | 'indicator'>): string | undefined {
  // A date nothing vouches for gets no result either: "held at 4%" would state as fact a meeting that may not have taken place.
  if (e.basis === 'page-unconfirmed' || (e.kind === 'central-bank' && e.basis === 'to-verify')) return undefined;
  if (e.kind === 'central-bank') return e.id.startsWith('cb:') || USUAL.some((u) => u.result === 'bis' && e.id.startsWith(`usual:${u.id}:`)) ? 'bis-policy' : undefined;
  if (e.kind !== 'release') return undefined;
  if (e.indicator === 'ea-hicp-flash') return 'eurostat';
  if (e.indicator === 'uk-cpi') return 'ons-cpi';
  if (e.indicator === 'ca-cpi') return 'statcan-cpi';
  return US_RELEASES.some((r) => r.indicator === e.indicator && r.series) ? 'fred' : undefined;
}
const bankArea = (e: CalEvent) => (e.id.startsWith('cb:') ? e.id.split(':')[1] : USUAL.find((u) => e.id.startsWith(`usual:${u.id}:`))?.area || '');
const bankCode = (area: string) => (area === 'XM' ? 'XM' : area);

/** Behind its time by more than this, the results job is catching up after a gap. */
const LATE_AFTER_MS = 30 * 60_000;
/** A release's figure is looked for from this long after its time: Eurostat, the ONS and Statistics
 *  Canada publish on the minute; FRED a few minutes to an hour later (read again each round). */
const OUT_AFTER_MS = 2 * 60_000;
/** How long after a release the version before this one looked for its result (every source). */
const PREVIOUS_WINDOW_DAYS = 10;
/** A release (not a central-bank decision) that version did not hold when this one took over: it had
 *  it under another id (carried over), or never listed it (it placed some US releases by rule), so one
 *  out more than a day before the upgrade was never news on this install. A decision keeps the 10 days:
 *  the BIS publishes them days late, so that version could still have posted one. */
const UPGRADE_RELEASE_DAYS = 1;
/** The agencies' calendars (reader ids) a result source's releases are listed from. A source counts as
 *  read on this database only from a build that holds each of them (or whose job has tried and read
 *  nothing): before that the calendar lacks their past releases, and seeding the source then would
 *  announce those releases as new once a calendar lists them (a partial snapshot is not a baseline).
 *  The BIS's decisions come from the banks' pages, read by the build itself. */
const SOURCE_CALENDARS: Partial<Record<ResultSource, string[]>> = { fred: ['bls-pages', 'bls', 'bea', 'census'], eurostat: ['eurostat'], 'ons-cpi': ['ons'], 'statcan-cpi': ['statcan'] };
const calendarsRead = (src: ResultSource) => (SOURCE_CALENDARS[src] || []).every((id) => !!lastBuild?.readers.find((r) => r.id === id)?.readAt || (!readerReading(id) && (jobStatus(`cal-${id}`)?.runs ?? 0) > 0));
/** Results posted this run, sources read, events overdue: what the job reports. */
interface ResultsRun { recorded: number; corrected: number; seededSilently: number; failed: string[]; reads: Map<ResultSource, RunRead>; missed: number; /** The events whose result was looked for. */ attempted: string[]; }
/** Fetch results for events that have happened and record them as changes. Each source is looked
 *  for during its own window after a release (FRED, Eurostat, the ONS and Statistics Canada 10 days;
 *  the BIS 30, as it lags), measured from the last successful run: a release whose window closed while
 *  the terminal was not running is labelled as not read, and summarised in one change. A source that
 *  has never been read on this database is filled in silently (a fresh install does not announce the
 *  last ten days), and counts as read only once the build holds the calendars its releases come from. A stored central-bank result that later data contradicts is replaced, and the
 *  correction recorded. A result found on the first run after a gap is marked late. */
export async function updateResults(ctx: Partial<JobContext> = {}): Promise<ResultsRun> {
  const nowMs = ctx.now ?? Date.now(); const stored = resultsStore();
  // A run after the terminal was off or asleep (a catch-up, or more than half an hour behind): what it
  // finds is marked late. A regular run starts up to a minute after its time; that is not a gap.
  const late = ctx.lastSuccessAt !== undefined && (ctx.reason === 'catch-up' || (ctx.gapMs ?? 0) > LATE_AFTER_MS);
  const reads = new Map<ResultSource, RunRead>();
  const run: ResultsRun = { recorded: 0, corrected: 0, seededSilently: 0, failed: [], reads, missed: 0, attempted: [] };
  // Which sources have been read on this database: an existing install already ran FRED, Eurostat and the BIS.
  const seeded = new Set(kvGet<string[] | null>('econ:results-seeded', null) ?? (kvGet<Record<string, CalResult> | null>('econ:results', null) ? ['fred', 'eurostat', 'bis-policy'] : []));
  // A database the previous version kept results in: when this version first ran on it. That version
  // looked for results during 10 days only, so a result released more than 10 days before the upgrade
  // was never news on this install: it is filled in silently, as on a fresh install. (One that version
  // posted is held already, under the same id or carried over from a usual-timing one.)
  let upgradedAt = kvGet<number | null>('econ:results-upgraded-at', null);
  if (upgradedAt === null && kvGet<string[] | null>('econ:results-seeded', null) === null && kvGet<Record<string, CalResult> | null>('econ:results', null) !== null) { upgradedAt = nowMs; kvSet('econ:results-upgraded-at', nowMs); }
  const missed = missedStore(); const newlyMissed: CalEvent[] = [];
  const failedSources = new Set<ResultSource>();
  for (const e of calendar) {
    const src = e.resultFrom as ResultSource | undefined; if (!src || !RESULT_SOURCES[src]) continue;
    const t = eventTime(e); if (t > nowMs - OUT_AFTER_MS) continue; // not out yet
    const cap = RESULT_SOURCES[src].windowDays * DAY, age = nowMs - t, isCb = e.kind === 'central-bank';
    if (stored[e.id] && !(isCb && age <= cap)) continue;
    if (age > cap) {
      // Its window closed while the terminal was not running: never read, and said so.
      if (late && !stored[e.id] && !missed[e.id] && t + cap > ctx.lastSuccessAt!) { missed[e.id] = new Date(ctx.lastSuccessAt!).toISOString(); newlyMissed.push(e); e.resultFrom = undefined; }
      continue;
    }
    if (failedSources.has(src)) continue;
    // Read every quarter of an hour on release day and the day after, then every 3 hours. A copy read
    // before the release says nothing about whether the figure is out: it is never used for that.
    const maxAgeSec = age < 36 * 3600_000 ? Math.max(60, Math.min(ctx.maxAgeSec ?? 14 * 60, Math.floor(age / 1000))) : 3 * 3600;
    let res: CalResult | undefined;
    run.attempted.push(e.id);
    try {
      if (isCb) {
        const r = await bankResult(bankArea(e), e.start.slice(0, 10), e.start, reads, src === 'bis-policy' ? 3 * 3600 : maxAgeSec);
        if (r && 'waiting' in r) { waitingNote.set(e.id, `Result: waiting for ${r.waitingFor} (${r.waiting}).`); composeNote(e); res = undefined; }
        else res = r;
      } else if (e.indicator?.startsWith('us-')) res = await usResult(e, maxAgeSec, reads);
      else if (e.indicator === 'ea-hicp-flash') res = await eaHicpResult(e, maxAgeSec, reads);
      else if (e.indicator === 'uk-cpi') res = await onsResult(e, maxAgeSec, reads);
      else if (e.indicator === 'ca-cpi') res = await statcanResult(e, maxAgeSec, reads);
    } catch (err: any) {
      failedSources.add(src); reads.set(src, { ok: false, error: String(err?.message || err).slice(0, 200) });
      continue;
    }
    if (!res) { if (t < nowMs && e.status !== 'result-pending' && !stored[e.id]) e.status = 'result-pending'; continue; }
    waitingNote.delete(e.id);
    const had = stored[e.id];
    const recordLast = () => { const st = sourceStates(); st[src] = { ...(st[src] || {}), lastResult: { id: e.id, title: e.title.replace(/^≈ /, ''), at: new Date(nowMs).toISOString() } }; kvSet(SOURCES_KV, st); };
    if (had && had.headline === res.headline && had.actual === res.actual) continue; // the same verdict again
    // A decision read from the bank's own series is the bank's word: the BIS's later copy of it does not replace it.
    if (had && isCb && had.sourceId !== 'bis-policy' && res.sourceId === 'bis-policy') continue;
    stored[e.id] = res; e.result = res; e.status = 'released'; composeNote(e); if (!isCb || res.sourceId === 'bis-policy') recordLast();
    // A source read for the first time on this database, or a release older than the window the
    // previous version used when this one took over: filled in, not announced.
    if (!seeded.has(src) || (!had && upgradedAt !== null && t < upgradedAt - (isCb ? PREVIOUS_WINDOW_DAYS : UPGRADE_RELEASE_DAYS) * DAY)) { run.seededSilently++; continue; }
    const code = bankCode(bankArea(e));
    const bp = isCb && res.previous != null && res.actual != null ? Math.round((res.actual - res.previous) * 100) : undefined;
    const base: Change = {
      key: `econ:${e.id}`, kind: 'econ', entityIds: e.placeIds, title: `${e.title.replace(/^≈ /, '')}: ${res.headline}`,
      detail: `Importance ${e.importance}/10 · ${e.importanceWhy.join(' · ')}${res.effective ? ` · In effect from ${dayWords(res.effective)}, as ${res.sourceId === 'bis-policy' ? 'the BIS dates it' : 'the bank’s own series dates it'}` : ''}${res.computed ? ` · ${res.computed}` : ''}${res.readNote ? ` · ${res.readNote}` : ''}${e.basis === 'official-page' ? ' · Meeting date as read from the bank’s page (not in the hand-checked list)' : ''}`,
      url: res.url || e.url, sourceId: res.sourceId, quality: 'official', importance: e.importance, at: e.start,
      ...(isCb ? { magnitude: Math.abs(bp ?? 0), grp: bp ? `rate:${code}:${res.effective}` : `econ:${e.id}` } : {}),
    };
    if (had) {
      // A stored result the data now contradict (a "held" posted before the move showed): replaced, and said once.
      const c: Change = { ...base, key: `econ:${e.id}:corrected:${res.actual}`, grp: `econ:${e.id}`, title: `Correction — ${base.title}`, detail: `Replaces “${had.headline}”, posted earlier from ${had.sourceId === 'bis-policy' ? 'BIS data' : 'the bank’s own series'} that did not yet reach the day the decision took effect, or were revised since. ${base.detail}` };
      if (recordChange(late && ctx.lastSuccessAt ? lateChange(c, ctx.lastSuccessAt) : c)) run.corrected++;
      continue;
    }
    if (recordChange(late && ctx.lastSuccessAt ? lateChange(base, ctx.lastSuccessAt) : base)) run.recorded++;
  }
  // Every source is read at least once a day, waiting or not, so a source that stopped updating shows as frozen.
  for (const src of Object.keys(RESULT_SOURCES) as ResultSource[]) {
    const st = sourceStates()[src]; if (reads.has(src) || failedSources.has(src) || (st?.lastReadAt && nowMs - Date.parse(st.lastReadAt) < 20 * 3600_000)) continue;
    try { await probe(src, reads); } catch (err: any) { failedSources.add(src); reads.set(src, { ok: false, error: String(err?.message || err).slice(0, 200) }); }
  }
  const st = sourceStates();
  for (const [src, r] of reads) {
    st[src] = { ...(st[src] || {}), ...(r.ok ? { lastReadAt: new Date(nowMs).toISOString(), newest: r.newest ?? st[src]?.newest, error: undefined } : { error: r.error, errorAt: new Date(nowMs).toISOString() }) };
    if (!r.ok) run.failed.push(`${RESULT_SOURCES[src].label}: ${r.error}`);
    else if (!seeded.has(src) && calendarsRead(src)) seeded.add(src);
  }
  // Sources nothing needed this run count as read for seeding: there was nothing to announce.
  for (const src of Object.keys(RESULT_SOURCES) as ResultSource[]) if (!failedSources.has(src) && reads.get(src)?.ok !== false && calendarsRead(src)) seeded.add(src);
  kvSet(SOURCES_KV, st); kvSet('econ:results-seeded', [...seeded]);
  if (newlyMissed.length) {
    kvSet('econ:results-missed', Object.fromEntries(Object.entries(missed).filter(([, at]) => nowMs - Date.parse(at) < 120 * DAY)));
    for (const e of newlyMissed) composeNote(e);
    run.missed = newlyMissed.length;
    recordChange({ key: `econ:missed:${new Date(ctx.lastSuccessAt!).toISOString()}`, kind: 'econ', entityIds: [...new Set(newlyMissed.flatMap((e) => e.placeIds))],
      title: `${newlyMissed.length} result${newlyMissed.length === 1 ? ' was' : 's were'} not read: released while the terminal was not running`,
      detail: `Each release is looked for during a set time after it (FRED, Eurostat, the ONS and Statistics Canada 10 days, the BIS 30), and the terminal was not running from ${new Date(ctx.lastSuccessAt!).toISOString().slice(0, 16).replace('T', ' ')} UTC: ${newlyMissed.slice(0, 8).map((e) => `${e.title.replace(/^≈ /, '')} (${e.start.slice(0, 10)})`).join('; ')}${newlyMissed.length > 8 ? '…' : ''}. The calendar marks each as not read.`,
      sourceId: 'terminal-audit', quality: 'estimate', importance: 4, at: new Date(nowMs).toISOString() });
  }
  kvSet('econ:results', Object.fromEntries(Object.entries(stored).filter(([k, v]) => calendar.some((e) => e.id === k) || nowMs - Date.parse(v.retrievedAt || '') < 120 * DAY).slice(-2000)));
  return run;
}
/** Read a result source once (the daily check of how current it is), not for any event. */
async function probe(src: ResultSource, reads: Map<ResultSource, RunRead>) {
  const day = 24 * 3600;
  if (src === 'fred') { const r = await fredForResult('CPIAUCSL', fredSince(), day); const last = r.data.points.at(-1); noteRead(reads, 'fred', { ok: !r.stale, newest: last ? periodEnd(last.t.slice(0, 7)) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined }); }
  else if (src === 'eurostat') { const r = await eaHicpSeries(day); const last = r.data.at(-1); noteRead(reads, 'eurostat', { ok: !r.stale, newest: last ? periodEnd(last.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined }); }
  else if (src === 'ons-cpi') { const r = await onsSeries(day); const last = r.data.points.at(-1); noteRead(reads, 'ons-cpi', { ok: !r.stale, newest: last ? periodEnd(last.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined }); }
  else if (src === 'statcan-cpi') { const r = await statcanSeries(day); const last = parseStatcanCpi(r.data).points.at(-1); noteRead(reads, 'statcan-cpi', { ok: !r.stale, newest: last ? periodEnd(last.t) : undefined, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined }); }
  else { const r = await policyRateDaily({ maxAgeSec: 6 * 3600, grace: 0 }); const newest = Object.entries(r.data.series).filter(([a]) => Object.values(BIS_AREA).includes(a)).map(([, x]) => x.last.t).sort().at(-1); noteRead(reads, 'bis-policy', { ok: !r.stale, newest, fetchedAt: r.fetchedAt, error: r.stale ? 'older copy' : undefined }); }
}
/** Per source: the last result recorded, how many events wait past their release and the oldest of them. */
function resultsSummary(nowMs = Date.now()) {
  const st = sourceStates();
  return (Object.keys(RESULT_SOURCES) as ResultSource[]).map((src) => {
    const waiting = calendar.filter((e) => e.resultFrom === src && !e.result && eventTime(e) < nowMs - OUT_AFTER_MS && nowMs - eventTime(e) <= RESULT_SOURCES[src].windowDays * DAY).sort((a, b) => a.start.localeCompare(b.start));
    return { source: src, label: RESULT_SOURCES[src].label, windowDays: RESULT_SOURCES[src].windowDays, publishes: RESULT_SOURCES[src].lag, lastReadAt: st[src]?.lastReadAt, newest: st[src]?.newest, error: st[src]?.error, lastResult: st[src]?.lastResult,
      waiting: waiting.length, oldestWaiting: waiting[0] ? { id: waiting[0].id, title: String(waiting[0].title || waiting[0].id).replace(/^≈ /, ''), date: waiting[0].start.slice(0, 10) } : undefined };
  });
}

/** Reminders: events of importance ≥ 6 starting within the next 24 hours, elections from the web included. */
function emitUpcoming() {
  const nowMs = Date.now();
  const soon = calendarFor({ from: isoDay(nowMs - DAY), to: isoDay(nowMs + 2 * DAY) });
  emitNew('econ-upcoming', soon.filter((e) => e.importance >= 6 && e.kind !== 'deadline' && e.basis !== 'usual-timing' && e.basis !== 'page-unconfirmed' && !(e.kind === 'central-bank' && e.basis === 'to-verify')).filter((e) => { const t = Date.parse(e.start); return t > nowMs && t < nowMs + 24 * 3600_000; })
    .map((e): Change => ({ key: `upcoming:${e.id}`, kind: e.kind === 'igo' ? 'igo' : 'econ-upcoming', entityIds: e.entityId ? [...new Set([...e.placeIds, e.entityId])] : e.placeIds, title: `Within 24 h: ${e.title}${e.timeLabel ? ` (${e.timeLabel})` : ''}${e.basis === 'official-page' ? ' — date as read from the bank’s page' : e.basis === 'reported' ? ' — date as reported in the news' : ''}`, detail: [...e.importanceWhy, e.basisNote].filter(Boolean).join(' · '),
      url: e.url, sourceId: e.sourceId, quality: e.basis === 'reference-live' ? 'community' : e.basis === 'reported' ? 'reported' : 'official', importance: Math.max(1, e.importance - 1), at: e.start })), undefined, { minBaseline: 0 }); // nothing due within 24 h is a real state
}

/** Events for a place: a euro-area member also sees ECB decisions and euro-area releases. */
export function calendarFor(o: { from?: string; to?: string; place?: string; minImportance?: number; kinds?: string[] } = {}) {
  // A central bank's calendar is its country's (or the euro area's) rate decisions.
  if (o.place?.startsWith('institution:')) {
    const of = relsOfType(o.place, 'central_bank_of', 'out')[0]?.to;
    if (of) o = { ...o, place: of, kinds: o.kinds?.length ? o.kinds : ['central-bank'] };
  }
  const places = new Set<string>();
  if (o.place) { places.add(o.place); const iso3 = o.place.startsWith('country:') ? o.place.slice(8) : ''; if (EURO_AREA.includes(iso3)) places.add('igo:eu'); }
  // Elections and curated events come from the live graph at query time (results update every 30 min).
  const fromD = new Date(Date.now() - 45 * DAY), toD = new Date(Date.now() + 120 * DAY);
  // A summit that is both a curated event in the web and a calendar entry is listed once.
  const graph = graphEvents(fromD, toD).filter((g) => !calendar.some((c) => c.id === g.id || (g.kind === 'igo' && c.kind === 'igo' && sameMeeting(c, g))));
  const due = lastBuild ? [] : deadlineEvents().filter((d) => !calendar.some((c) => c.id === d.id)); // no build since this start (about a minute): the stored deadlines all the same
  return [...calendar, ...due, ...graph].sort((a, b) => a.start.localeCompare(b.start)).filter((e) => (!o.from || (e.end || e.start).slice(0, 10) >= o.from) && (!o.to || e.start.slice(0, 10) <= o.to) && e.importance >= (o.minImportance || 1)
    && (!o.kinds?.length || o.kinds.includes(e.kind)) && (!places.size || e.placeIds.some((p) => places.has(p) && (e.kind !== 'deadline' || p === o.place))));
}
/** Places with events (for the per-country / per-organisation picker). */
export function calendarPlaces() {
  const n = new Map<string, number>();
  for (const e of calendarFor()) for (const p of e.placeIds) if (/^(country|igo):/.test(p)) n.set(p, (n.get(p) || 0) + 1);
  return [...n].map(([id, count]) => ({ ...stub(id)!, count, weight: WEIGHT[id]?.[0] || 0 })).filter((x) => x.id).sort((a, b) => b.weight - a.weight || b.count - a.count);
}
export function calendarStatus() { return lastBuild; }
/** Central-bank schedules (checked by the data audit): a hand-checked list that runs out soon is a
 *  warning only when no vouched page reading carries on past it (the chain broke); one the page
 *  extends is a note. A checked date the page contradicts is listed as a note: it was recorded in the
 *  change feed when found. */
export function scheduleWarnings(days = 90) {
  const horizon = isoDay(Date.now() + days * DAY);
  const out: { message: string; entityId?: string; severity: 'warning' | 'info' }[] = [];
  for (const b of BANK_SCHEDULES) {
    for (const i of disagreements(b)) out.push({ entityId: b.placeIds[0], severity: 'info', message: `${b.bank}: ${i.page ? `its page lists ${i.page} where the checked schedule has ${i.checked}` : `its page does not list ${i.checked}, which the checked schedule has`} (found ${i.at.slice(0, 10)}; shown “to verify”) — correct whichever is out of date (${b.url})` });
    // Judged by the hand-checked list: it is what vouches for the page reading in the first place.
    const lastChecked = [...b.dates].sort().at(-1) || '';
    if (lastChecked >= horizon) continue;
    const live = liveBanks.get(b.area), lastPage = live?.dates.at(-1) || '';
    if (lastPage > lastChecked && live!.confirmed) out.push({ entityId: b.placeIds[0], severity: 'info', message: `${b.bank}: the hand-checked schedule ends ${lastChecked || '(no dates)'}; later dates, to ${lastPage}, are read from the bank’s page — add a date or two from ${b.url} to keep the cross-check fresh` });
    else if (lastPage > lastChecked) out.push({ entityId: b.placeIds[0], severity: 'warning', message: `${b.bank}: the hand-checked schedule ends ${lastChecked || '(no dates)'}; later dates, to ${lastPage}, are read from the bank’s page with nothing left to compare the reading with — add the next dates from ${b.url}` });
    else out.push({ entityId: b.placeIds[0], severity: 'warning', message: `${b.bank}: the meeting schedule ends ${lastChecked || '(no dates)'}${hasSchedulePage(b.area) ? ' and the bank’s page does not extend it' : ''} — add the next dates from ${b.url}` });
  }
  return out;
}
/** The meeting series whose next date the calendar watches: when none is known after the last one,
 *  the audit says so (importance 5, the organisation as entity), so the gap reaches the inbox. */
const SERIES: { name: string; placeId: string; match: RegExp; sources: string }[] = [
  { name: 'OPEC+ ministerial meeting', placeId: 'igo:opec-plus', match: /OPEC/i, sources: 'the trusted news (two outlets), Wikidata and the hand-kept list' },
  { name: 'European Council summit', placeId: 'igo:eu', match: /European Council/i, sources: 'the trusted news (two outlets), Wikidata and the hand-kept list' },
  { name: 'G7 summit', placeId: 'igo:g7', match: /\bG-?7\b/, sources: 'Wikidata, the trusted news and the hand-kept list' },
  { name: 'G20 leaders’ summit', placeId: 'igo:g20', match: /\bG-?20\b/, sources: 'Wikidata, the trusted news and the hand-kept list' },
  { name: 'NATO summit', placeId: 'igo:nato', match: /\bNATO\b/, sources: 'Wikidata, the trusted news and the hand-kept list' },
  { name: 'BRICS summit', placeId: 'igo:brics', match: /\bBRICS\b/, sources: 'Wikidata, the trusted news and the hand-kept list' },
  { name: 'ASEAN summit', placeId: 'igo:asean', match: /\bASEAN\b/, sources: 'Wikidata, the trusted news and the hand-kept list' },
  { name: 'IMF and World Bank meeting', placeId: 'igo:imf', match: /Spring Meetings|Annual Meetings/i, sources: 'the World Bank’s meetings page and the hand-kept list' },
  { name: 'European Parliament plenary', placeId: 'igo:eu', match: /European Parliament plenary/i, sources: 'the European Parliament’s open data and the hand-kept list' },
];
/** Lists that are about to leave the calendar empty (checked by the data audit): the hand-kept list of
 *  summits, assemblies and votes ending within 60 days, a meeting series with no upcoming date known,
 *  a bank's dates with a gap no meeting schedule has, and a US release no calendar has listed for 60
 *  days (its name may have changed). */
export function listWarnings() {
  const out: { message: string; entityId?: string }[] = [];
  const now = Date.now(), soon = isoDay(now + 60 * DAY), today = isoDay(now);
  const lastIgo = igoListEnds();
  if (lastIgo < soon) out.push({ message: `The hand-kept list of summits, assemblies and votes ends ${lastIgo || '(empty)'}: after that the calendar shows only what the European Parliament’s data, the World Bank’s page, the trusted news and Wikidata have for them` });
  const all = [...knownMeetings, ...graphEvents(new Date(now - 400 * DAY), new Date(now + 1100 * DAY))].filter((e) => e.kind === 'igo');
  // Judged only once the calendar has been built: before that every series would look empty.
  for (const s of lastBuild ? SERIES : []) {
    const mine = all.filter((e) => s.match.test(e.title) && e.placeIds.some((p) => p === s.placeId || (s.placeId === 'igo:imf' && p === 'igo:world-bank')));
    if (mine.some((e) => (e.end || e.start).slice(0, 10) >= today)) continue;
    const last = mine.map((e) => (e.end || e.start).slice(0, 10)).sort().at(-1);
    out.push({ entityId: s.placeId, message: `No upcoming ${s.name} is known${last ? ` after ${last}` : ''}: the calendar takes these dates from ${s.sources}, and lists the next one as soon as one of them has it` });
  }
  for (const b of BANK_SCHEDULES) {
    const dates = bankDates(b).filter((d) => d >= today);
    for (let i = 1; i < dates.length; i++) if (dayNumber(dates[i]) - dayNumber(dates[i - 1]) > 100) { out.push({ entityId: b.placeIds[0], message: `${b.bank}: no meeting is listed between ${dates[i - 1]} and ${dates[i]} — the checked list is incomplete and the bank’s page does not fill the gap; check ${b.url}` }); break; }
  }
  // A US release the agencies' calendars were read for but have not listed for 60 days on either side of today.
  const readings = currentReadings();
  for (const def of US_RELEASES) {
    const readers = READERS.filter((r) => r.indicators.includes(def.indicator) && r.id !== 'fred');
    if (!readers.length || !readers.every((r) => readings.some((x) => x.id === r.id))) continue;
    const listed = readings.some((r) => r.dates.some((d) => d.indicator === def.indicator && Math.abs(Date.parse(`${d.date}T12:00:00Z`) - now) <= 60 * DAY));
    if (!listed) out.push({ entityId: 'country:USA', message: `${def.title}: no release date found in ${readers.map((r) => r.name).join(' or ')} within 60 days — the release may have been renamed (US_RELEASES in server/releaseCalendars.ts)` });
  }
  return out;
}
/** Every source id the calendar can cite (the audit checks each one is in the source list). */
export function calendarSourceIds() {
  const from = new Date(Date.now() - 45 * DAY), to = new Date(Date.now() + 400 * DAY);
  return [...new Set([...bankEvents(), ...usualEvents(from, to, []), ...igoEvents([]), ...budgetEvents(from, to)].map((e) => e.sourceId)
    .concat(DEADLINE_SOURCE_IDS)
    .concat(READERS.map((r) => r.sourceId), ['fred', 'eurostat', 'bis-policy', 'ons-cpi', 'statcan-cpi', 'trusted-news', 'wikidata', 'terminal-audit'], OFFICIAL_RATES.filter((o) => Object.values(BIS_AREA).includes(o.area)).map((o) => o.sourceId)))];
}

// Rebuild when weights or organizations change, so importance reflects the latest data.
onConnectorRun((id, ok, changed) => { if (ok && changed && (id === 'economy-weights' || id === 'wikidata-organizations' || id === 'wikidata-events')) void buildCalendar().catch(() => undefined); });
/** A build in which a bank's page could not be read today used an older or a hand-checked copy for it:
 *  not fresh, so it is tried again soon. */
const READ_FAILED = /could not be read today|has not been readable since| schedule page: |was read but not used/;
nameProvider('econ', 'Calendar results and bank pages (Eurostat, ONS, Statistics Canada, central banks)', 'eurostat');
export function startCalendar() {
  startReleaseCalendars();
  startMeetingSignals();
  startDeadlines();
  // The banks' pages change a few times a year; the build reads them every 6 hours and combines them
  // with the agencies' calendars (each read by its own job), the meetings and the hand-kept lists.
  registerJob({
    id: 'calendar', label: 'Economic and IGO calendar (central banks’ pages and the build)', group: 'calendar', everyMs: 6 * 3600_000, firstDelayMs: 8000, sourceIds: ['fed-fomc', 'ecb-calendar', 'boe-mpc', 'boj-mpm', 'boc-schedule', 'igo-calendars'],
    rhythm: 'banks’ pages, updated a few times a year; rebuilt whenever an agency’s calendar changes', expectAheadDays: 45,
    run: async (ctx) => {
      const b = await buildCalendar({ maxAgeSec: ctx.maxAgeSec });
      const failedReads = b.errors.filter((e) => READ_FAILED.test(e));
      // As current as the bank page that ends first: named in the detail.
      const first = [...b.bankEnds].sort((x, y) => x.last.localeCompare(y.last))[0];
      return { detail: `${calendar.length} events${first ? `; ${first.bank}’s page ends first (${first.last})` : ''}${failedReads.length ? `; ${failedReads.join('; ')}` : ''}`.slice(0, 600), fresh: !failedReads.length, counts: b.counts,
        newest: first?.last, fetchedAt: b.bankEnds.map((x) => x.fetchedAt).sort()[0] };
    },
  });
  // Results: every 15 minutes (a release's figures appear in the sources within minutes to hours).
  registerJob({
    id: 'calendar-results', label: 'Calendar results and 24-hour reminders', group: 'calendar', everyMs: 15 * 60_000, firstDelayMs: 10 * 60_000, sourceIds: ['fred', 'eurostat', 'bis-policy', 'ons-cpi', 'statcan-cpi', 'ecb-key-rates', 'boe-bank-rate', 'boc-policy-rate'],
    rhythm: 'figures appear minutes to hours after each release; central-bank decisions within a day or two from the bank’s own series (Fed, ECB, Bank of England, Bank of Canada), the BIS days to weeks', expectNewestDays: 75,
    run: async (ctx) => resultsJob(ctx),
  });
}
/** When to run next so the next release's figure is read just after its time (a figure published on
 *  the minute is then read within minutes, not at the next quarter-hour). The BIS publishes decisions
 *  days later, so they do not count here; the scheduler never runs later than the regular interval. */
export function nextReleaseInMs(nowMs: number) {
  const next = calendar.filter((e) => e.resultFrom && e.resultFrom !== 'bis-policy' && !e.result).map((e) => eventTime(e) + OUT_AFTER_MS).filter((t) => t > nowMs).sort((a, b) => a - b)[0];
  return next === undefined ? undefined : next - nowMs + 15_000;
}
/** One results round: results read, reminders sent, and per source what it last gave and what waits. */
async function resultsJob(ctx: JobContext): Promise<JobResult> {
  const r = await updateResults(ctx);
  emitUpcoming(); announce();
  const summary = resultsSummary(ctx.now);
  if (lastBuild) lastBuild.results = summary;
  const parts = summary.map((s) => `${s.label}: ${s.lastResult ? `last result ${s.lastResult.title} (${s.lastResult.at.slice(0, 10)})` : 'no result yet'}${s.waiting ? `, ${s.waiting} waiting (oldest ${s.oldestWaiting!.title}, ${s.oldestWaiting!.date})` : ''}${s.error ? `, read failed: ${s.error}` : ''}`);
  // As current as the source that lags most: named.
  const withNewest = summary.filter((s) => s.newest).sort((a, b) => a.newest!.localeCompare(b.newest!));
  const laggard = withNewest[0];
  // The retrieval time shown is that of the reads due every round (release-day figures): the BIS copy
  // and the daily checks are kept longer on purpose and would read as "did not refresh".
  const fetched = [...r.reads.values()].filter((x) => x.due).map((x) => x.fetchedAt).filter((x): x is string => !!x).sort();
  return {
    detail: `${r.recorded ? `${r.recorded} new result${r.recorded === 1 ? '' : 's'}; ` : ''}${r.corrected ? `${r.corrected} corrected; ` : ''}${r.seededSilently ? `${r.seededSilently} filled in silently (first read on this database); ` : ''}${r.missed ? `${r.missed} not read (released while the terminal was not running); ` : ''}${laggard ? `${laggard.label} is the least current (data to ${laggard.newest}); ` : ''}${parts.join(' · ')}`.slice(0, 600),
    fresh: !r.failed.length, newest: laggard?.newest, fetchedAt: fetched[0], recorded: r.recorded + r.corrected, changed: r.recorded + r.corrected > 0,
    nextInMs: nextReleaseInMs(ctx.now),
  };
}

export const _test = { bankEvents, usualEvents, igoEvents, budgetEvents, readerMeetings, liveBanks, waitingNote, resultsSummary, setCalendar: (c: CalEvent[]) => { calendar = c; }, calendar: () => calendar };
