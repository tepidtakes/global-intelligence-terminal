// Central-bank monitor (function CBANK, page /cbank; the card on central banks' own profiles):
//   • the policy rate of every central bank the BIS tracks and its moves, day by day (BIS WS_CBPOL,
//     through policyRates and policyRateDaily in server/markets.ts);
//   • whether each is hiking, holding or cutting (the net change over six months), its last move and
//     the months since;
//   • the real policy rate: the policy rate minus the latest year-on-year inflation from the IMF's CPI
//     dataset, cross-checked with the BIS's long consumer-price series (the terminal's calculation);
//   • the next meeting, from the terminal's calendar (server/econCalendar.ts), never typed in here;
//   • traders' bets on the next decision of the Fed, the Bank of England, the Bank of Japan and the
//     ECB from Kalshi's public decision markets, shown only above 25,000 contracts traded and only
//     when the market settles on the bank's next meeting.
// Two map layers: `rate-cycle` and `real-rate`. The rules are pure functions in server/cbankParse.ts.
// It keeps itself current with nobody looking: one job of the scheduler (CBANK_JOB, cbankRefresh;
// server/schedule.ts) reads every source on its own rhythm, records each policy-rate move the BIS publishes as a change of the existing kind
// "rate" (Policy-rate changes), dated by the day it took effect, catching up from its last success
// after time off, and tells open pages when what they show changed. The calendar posts each decision's
// result, so this module adds no change kind of its own.
import crypto from 'node:crypto';
import type express from 'express';
import { cached, fetchJson, nameProvider } from './cache.js';
import { registerLayer } from './mapRegistry.js';
import { publish, publishRun } from './live.js';
import { kvGet, kvSet, recordChange, type Change } from './changes.js';
import { get } from './db.js';
import { byIso3, getEntity, relsOfType, stub } from './graph.js';
import { policyRates, policyRateDaily, imfCpi, bisCpi, periodEnd, lastFailure, rateMovesTold, RATE_KEYS, EURO_AREA, type DailyRates, type InflationSeries, type InflationPoint, type PolicyRate } from './markets.js';
import { calendarFor, calendarStatus, USUAL, BANK_SCHEDULES } from './econCalendar.js';
import { gdpShare } from './web/weights.js';
import { registerJob, jobStatus, schedulerStarted, raceTimeout } from './schedule.js';
import * as P from './cbankParse.js';

/** The four banks whose decision markets are read (Kalshi series). Other banks' markets are thinner.
 *  `listsAhead`: Kalshi lists that series' meetings about a year ahead (eight Fed meetings were open on
 *  30 Nov 2026), so an answer with none open is a failure; the other three list only the next meeting,
 *  so between its settlement and the listing of the one after, none open is a true answer. */
export const DECISION_SERIES = [
  { area: 'US', series: 'KXFEDDECISION', bank: 'Federal Reserve', listsAhead: true },
  { area: 'GB', series: 'KXCBDECISIONENGLAND', bank: 'Bank of England', listsAhead: false },
  { area: 'JP', series: 'KXCBDECISIONJAPAN', bank: 'Bank of Japan', listsAhead: false },
  { area: 'XM', series: 'KXCBDECISIONEU', bank: 'European Central Bank', listsAhead: false },
];
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
export const MARKET_NOTE = 'Each price is what a contract paying $1 if that outcome happens costs (the middle of the bid and ask when they are close, else the last trade), read as the chance traders put on it. Kalshi is a CFTC-regulated US exchange.';
export const REAL_RULE = `The real policy rate is the policy rate minus the latest year-on-year consumer price inflation: the terminal’s own calculation. It looks backward (the latest month’s inflation, not what is expected). Inflation comes from the IMF’s CPI dataset (the national index; the HICP where that is all the IMF has; quarterly for New Zealand), to one decimal; where the IMF has nothing from the last ${P.INFLATION_MAX_MONTHS} months the BIS’s figure is used, and marked. The BIS figure for the same month is the cross-check, flagged when the two differ by more than half a point.`;
export const TARGETS_NOTE = 'Inflation targets are not shown. The one official compilation that can be read without a key, the IMF’s Monetary Policy Frameworks Toolkit, scores how frameworks are set up (2007–2018) rather than listing the targets (checked 29 Nov 2026), and the terminal does not type targets in by hand.';
export const MOVE_DATES = 'The BIS dates a change on the day the new rate applies: often the day after the decision (the Fed), sometimes the following week (the ECB).';

nameProvider('kalshi-cb', 'Kalshi central-bank decision markets', 'kalshi-cb');

type ReadOpts = { grace?: number; maxAgeSec?: number };
/** One series' open decision events, kept 15 minutes (less when the job asks for a younger copy). An
 *  answer without a list of events, or (for a series listed a year ahead) with none open, is a failure:
 *  the last good copy stays, labelled with its time. Kalshi asks public callers to go slowly: the host
 *  gate spaces requests (server/net.ts). */
/** Each series' last failed read until one succeeds (why a copy in use is older, and since when). */
const kalshiFailures = new Map<string, { at: string; error: string }>();
export const decisionSeries = (series: string, opts: ReadOpts = {}) => cached(`kalshi-cb:${series}`, Math.max(60, Math.min(900, opts.maxAgeSec ?? 900)), async () => {
  try {
    const json = await fetchJson(`${KALSHI}/events?series_ticker=${encodeURIComponent(series)}&status=open&with_nested_markets=true&limit=20`, { Accept: 'application/json' }, 30_000);
    if (!Array.isArray(json?.events)) throw new Error(`Kalshi’s answer for its ${series} series held no list of events`);
    const markets = P.kalshiDecisions(json);
    if (!markets.length && DECISION_SERIES.find((s) => s.series === series)?.listsAhead) throw new Error(`Kalshi listed no open market in its ${series} series, which it lists a year ahead`);
    kalshiFailures.delete(series);
    return markets;
  } catch (e: any) { kalshiFailures.set(series, { at: new Date().toISOString(), error: String(e?.message || e).slice(0, 200) }); throw e; }
}, { grace: opts.grace });
/** A failure since the copy in use was read: the copy is the last good one, and this is why. */
const failedSince = (f: { at: string; error: string } | undefined, fetchedAt: string) => (f && f.at > fetchedAt ? f : undefined);
type SeriesRead = { ok: true; markets: P.DecisionMarket[]; fetchedAt: string; stale: boolean; failure?: string } | { ok: false; error: string };
/** The four series, one after another. */
async function decisionMarkets(opts: ReadOpts = {}): Promise<Record<string, SeriesRead>> {
  const out: Record<string, SeriesRead> = {};
  for (const s of DECISION_SERIES) {
    try {
      const r = await decisionSeries(s.series, opts); const f = failedSince(kalshiFailures.get(s.series), r.fetchedAt);
      out[s.area] = { ok: true, markets: r.data, fetchedAt: r.fetchedAt, stale: r.stale || !!f, ...(f ? { failure: f.error } : {}) };
    }
    catch (e: any) { out[s.area] = { ok: false, error: String(e?.message || e).slice(0, 200) }; }
  }
  return out;
}
/** Markets wait this long at most: a page is not held up by a slow exchange (they follow when they land). */
export const MARKET_WAIT = { ms: 8000 };
let marketsInFlight: Promise<Record<string, SeriesRead>> | null = null;
async function marketsSoon(): Promise<Record<string, SeriesRead> | 'loading'> {
  if (!marketsInFlight) marketsInFlight = decisionMarkets().finally(() => { marketsInFlight = null; });
  const p = marketsInFlight;
  // The reads never answer 'loading' themselves: that answer means the wait ran out first.
  const r = await raceTimeout(p, MARKET_WAIT.ms, () => 'loading' as const);
  if (r === 'loading') void p.then(() => publish('cbank'), () => undefined);
  return r;
}

// ───────────────────────── Places ─────────────────────────
interface Place { id: string; name: string; flag?: string; iso3?: string; }
const iso2to3 = (iso2: string) => { for (const e of [...byIso3.values()].map((id) => getEntity(id))) if (e?.iso2 === iso2) return e.iso3; return undefined; };
function placeOf(area: string, iso3s: string[]): Place | undefined {
  if (area === 'XM') return { id: 'igo:eu', name: 'Euro area', flag: '🇪🇺' };
  const iso3 = iso3s[0] || iso2to3(area); const s = iso3 ? stub(`country:${iso3}`) : undefined;
  return s ? { id: s.id, name: s.name, flag: s.flag, iso3 } : undefined;
}
const institutionOf = (placeId: string) => { const id = relsOfType(placeId, 'central_bank_of', 'in')[0]?.from; const e = id ? getEntity(id) : undefined; return e ? { id: e.id, name: e.name } : undefined; };
/** The calendar's ids for a bank's decisions: its schedule (cb:AREA:date) and any published rule (China's LPR fixing). */
const calendarArea = (area: string, iso3?: string) => (area === 'XM' ? 'XM' : iso3 || '');
const meetingPrefixes = (calArea: string) => [`cb:${calArea}:`, ...USUAL.filter((u) => u.kind === 'central-bank' && u.area === calArea).map((u) => `usual:${u.id}:`)];

/** The daily series brought level with the latest reading when one of the two copies is newer. */
function upTo(s: DailyRates | undefined, rate: { value: number; date: string }): DailyRates | undefined {
  if (!s || rate.date <= s.last.t) return s;
  const steps = rate.value !== s.last.v ? [...s.steps, { t: rate.date, v: rate.value, from: s.last.v, prevT: s.last.t }] : s.steps;
  return { ...s, steps, last: { t: rate.date, v: rate.value }, days: s.days + 1 };
}

// ───────────────────────── The monitor ─────────────────────────
export interface BankRow {
  area: string; bank: string; basis?: string; place?: Place; institution?: { id: string; name: string };
  /** The countries whose rate it is (the euro area's members). */ iso3s: string[];
  rate: { value: number; date: string; stale: boolean };
  state?: P.BankState; stateWhy?: string;
  real: P.RealRate;
  next?: P.MeetingEvent & { gapWarning?: string }; nextWhy?: string; scheduleUrl?: string;
  market?: P.MarketView;
  share?: number;
}
/** The newest day or month a copy carries: what the source itself has reached, not when it was read. */
const newestDay = (series: Record<string, DailyRates>) => Object.values(series).reduce((m, s) => (s.last.t > m ? s.last.t : m), '') || undefined;
const newestImf = (series: Record<string, InflationSeries>) => Object.values(series).reduce((m, s) => { const e = periodEnd(s.latest.period); return e > m ? e : m; }, '') || undefined;
const newestBis = (series: Record<string, InflationPoint[]>) => Object.values(series).reduce((m, p) => { const e = p.at(-1)?.period || ''; return e > m ? e : m; }, '') || undefined;
const settledValue = <T>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : undefined);
const reason = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? String((r.reason as any)?.message || r.reason).slice(0, 200) : undefined);
/** A source as the page shows it: when its copy was read, and whether it is an older copy (the cache
 *  served it after a failure, or the job's latest refresh failed after it was read), with the reason. */
const meta = (r: PromiseSettledResult<{ fetchedAt: string; stale: boolean }>, sourceId: string, key: string) => {
  if (r.status !== 'fulfilled') return { sourceId, error: reason(r) };
  const f = failedSince(lastFailure(key), r.value.fetchedAt);
  return { sourceId, fetchedAt: r.value.fetchedAt, stale: r.value.stale || !!f, ...(f ? { failure: f.error, failedAt: f.at } : {}) };
};

/** Every central bank the BIS tracks, with its cycle, real rate, next meeting and (four banks) market. */
export async function monitor(opts: { markets?: boolean; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const [latestR, dailyR, imfR, bisR] = await Promise.allSettled([policyRates(), policyRateDaily(), imfCpi(), bisCpi()]);
  const latest = settledValue(latestR);
  if (!latest) throw new Error(`The BIS policy rates could not be loaded: ${reason(latestR)}`);
  const daily = settledValue(dailyR)?.data.series || {};
  const imf: Record<string, InflationSeries> = settledValue(imfR)?.data.series || {};
  const bisCpiSeries: Record<string, InflationPoint[]> = settledValue(bisR)?.data.series || {};
  const markets = opts.markets === false ? undefined : await marketsSoon();
  const calBuilt = !!calendarStatus();
  const events = calBuilt ? calendarFor({ kinds: ['central-bank'] }) as P.MeetingEvent[] : [];

  // One row per BIS series (the euro area's rate is listed once, for its members).
  const byArea = new Map<string, { rec: PolicyRate; iso3s: string[] }>();
  for (const [iso3, rec] of Object.entries(latest.data as Record<string, PolicyRate>)) {
    const row = byArea.get(rec.area) || byArea.set(rec.area, { rec, iso3s: [] }).get(rec.area)!;
    if (byIso3.has(iso3)) row.iso3s.push(iso3);
  }
  const banks: BankRow[] = [];
  for (const [area, { rec, iso3s }] of byArea) {
    const place = placeOf(area, iso3s);
    const series = upTo(daily[area], rec);
    const state = series ? P.bankState(series, now) : undefined;
    const rate = state ? { value: state.value, date: state.asOf, stale: state.stale } : { value: rec.value, date: rec.date, stale: rec.stale };
    const key = area === 'XM' ? 'EA' : place?.iso3 || '';
    const calArea = calendarArea(area, place?.iso3);
    const meeting = calBuilt ? P.nextMeeting(events, meetingPrefixes(calArea), now) : undefined;
    const schedule = BANK_SCHEDULES.find((b) => b.area === calArea);
    const row: BankRow = {
      area, bank: rec.bank?.trim() || area, ...(rec.basis ? { basis: rec.basis } : {}), ...(place ? { place } : {}), iso3s: area === 'XM' ? EURO_AREA.filter((i) => byIso3.has(i)) : iso3s,
      ...(place && institutionOf(place.id) ? { institution: institutionOf(place.id) } : {}),
      rate, ...(state ? { state } : { stateWhy: dailyR.status === 'rejected' ? `The BIS daily series could not be loaded (${reason(dailyR)}).` : 'The BIS daily series has no values for this bank in the years the terminal reads.' }),
      real: P.realRate(rate, imf[key], bisCpiSeries[key], now),
      ...(meeting?.next ? { next: meeting.next } : { nextWhy: !calBuilt ? 'The calendar is still loading.' : schedule ? `Next meeting not in the terminal’s calendar: its checked list for this bank has no date in the next 120 days.` : 'Next meeting not in the terminal’s calendar.' }),
      ...(schedule ? { scheduleUrl: schedule.url } : {}),
      ...(place ? { share: gdpShare(place.id) } : {}),
    };
    const series4 = DECISION_SERIES.find((s) => s.area === area);
    if (series4 && markets && markets !== 'loading') {
      const read = markets[area];
      row.market = read?.ok ? P.marketView(P.nextDecision(read.markets, now), row.next) : { shown: false, reason: 'none', why: `Kalshi could not be read: ${read && !read.ok ? read.error : 'no answer'}.` };
    }
    banks.push(row);
  }
  banks.sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || a.bank.localeCompare(b.bank));
  const counts = { hiking: 0, holding: 0, cutting: 0, nodata: 0 } as Record<P.Cycle, number>;
  for (const b of banks) counts[b.state?.cycle || 'nodata']++;
  const kalshi = markets === undefined ? undefined : markets === 'loading' ? { loading: true as const } : {
    series: DECISION_SERIES.map((s) => { const r = markets[s.area]; return { ...s, ...(r?.ok ? { fetchedAt: r.fetchedAt, stale: r.stale, ...(r.failure ? { failure: r.failure } : {}) } : { error: r && !r.ok ? r.error : 'no answer' }) }; }),
  };
  const hidden = banks.filter((b) => b.market && !b.market.shown && b.market.reason !== 'none').map((b) => ({ area: b.area, bank: b.bank, why: (b.market as any).why, market: (b.market as any).market }));
  return {
    generatedAt: new Date(now).toISOString(), banks, counts, rule: P.CYCLE_RULE, realRule: REAL_RULE, moveDates: MOVE_DATES, targets: TARGETS_NOTE,
    markets: { floor: P.THIN_CONTRACTS, note: MARKET_NOTE, shown: banks.filter((b) => b.market?.shown).length, hidden, ...(kalshi || {}), sourceId: 'kalshi-cb' },
    sources: { latest: meta(latestR, 'bis-policy', RATE_KEYS.latest), daily: { ...meta(dailyR, 'bis-policy', RATE_KEYS.daily), start: settledValue(dailyR)?.data.start, newest: newestDay(daily) },
      imf: { ...meta(imfR, 'imf-cpi', RATE_KEYS.imf), newest: newestImf(imf) }, bis: { ...meta(bisR, 'bis-cpi', RATE_KEYS.bisCpi), newest: newestBis(bisCpiSeries) },
      calendar: calBuilt ? { at: calendarStatus()!.at } : { loading: true } },
  };
}
export type Monitor = Awaited<ReturnType<typeof monitor>>;

// ───────────────────────── One bank (the page's selection, a profile) ─────────────────────────
/** Which bank an entity means: a country's own central bank (the ECB for a euro member), the euro
 *  area for the EU, and for a central bank's own profile the place it serves. */
export function resolveBank(id: string): { area?: string; place?: Place; institution?: { id: string; name: string }; note?: string; notCentralBank?: true; error?: string } {
  const e = getEntity(id);
  if (!e) return { error: `Nothing in the terminal has the id ${id}.` };
  if (e.type === 'institution') {
    const to = relsOfType(id, 'central_bank_of', 'out')[0]?.to;
    if (!to) return { notCentralBank: true, error: `${e.name} is not a central bank in the terminal’s knowledge web.` };
    const r = resolveBank(to);
    const own = to === 'igo:eu' || !r.area || r.area !== 'XM' ? undefined : `${e.name} is part of the Eurosystem: the ECB sets the policy rate for the euro area, ${getEntity(to)?.name} included.`;
    return { ...r, institution: { id: e.id, name: e.name }, ...(own ? { note: own } : {}) };
  }
  if (id === 'igo:eu') return { area: 'XM', place: placeOf('XM', []) };
  if (e.type !== 'country' || !e.iso3) return { error: `${e.name} is not a country or a central bank: CBANK takes one of those.` };
  if (EURO_AREA.includes(e.iso3)) return { area: 'XM', place: placeOf('XM', []), note: `${e.name} uses the euro: its policy rate is the European Central Bank’s.` };
  return { area: e.iso2 || undefined, place: placeOf(e.iso2 || '', [e.iso3]) };
}
export async function centralBankFor(id: string, opts: { markets?: boolean; now?: number } = {}) {
  const r = resolveBank(id);
  if (r.error) return { id, ...r };
  const m = await monitor(opts);
  const bank = m.banks.find((b) => b.area === r.area);
  const name = r.place?.name || getEntity(id)?.name || id;
  return { id, ...r, ...(bank ? { bank } : { note: [r.note, `The BIS publishes no policy-rate series for ${name}.`].filter(Boolean).join(' ') }),
    rule: m.rule, realRule: m.realRule, moveDates: m.moveDates, markets: { floor: m.markets.floor, note: m.markets.note, sourceId: 'kalshi-cb', ...('loading' in m.markets ? { loading: true } : {}), ...('series' in m.markets ? { series: m.markets.series } : {}) }, sources: m.sources, generatedAt: m.generatedAt };
}

// ───────────────────────── Map layers ─────────────────────────
const plain = (what: string, e: unknown) => `${what} could not be loaded: ${String((e as any)?.message || e).slice(0, 200)}`;
const whenUtc = (iso?: string) => (iso ? `${P.dateWords(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC` : 'not yet');
registerLayer('rate-cycle', async (layer) => {
  if (layer !== 'rate-cycle') throw new Error(`No rate-cycle layer is called “${layer}”: use rate-cycle`);
  let m: Monitor; try { m = await monitor({ markets: false }); } catch (e) { throw new Error(plain('Central-bank policy rates', e)); }
  if ('error' in m.sources.daily) throw new Error(plain('The BIS daily policy rates', m.sources.daily.error));
  const L = P.cycleLayer(m.banks.map((b) => ({ area: b.area, bank: b.bank, iso3s: b.iso3s, state: b.state, rate: b.rate })));
  return { ...L, sourceIds: ['bis-policy'], fetchedAt: m.sources.daily.fetchedAt, stale: m.sources.daily.stale, note: `${L.note} Retrieved ${whenUtc(m.sources.daily.fetchedAt)}.` };
});
registerLayer('real-rate', async (layer) => {
  if (layer !== 'real-rate') throw new Error(`No real-rate layer is called “${layer}”: use real-rate`);
  let m: Monitor; try { m = await monitor({ markets: false }); } catch (e) { throw new Error(plain('Central-bank policy rates', e)); }
  if ('error' in m.sources.imf && 'error' in m.sources.bis) throw new Error(plain('Inflation (IMF and BIS)', m.sources.imf.error));
  // Each member of the euro area: the ECB's rate minus that member's own inflation.
  const [imfR, bisR] = await Promise.allSettled([imfCpi(), bisCpi()]);
  const imf = settledValue(imfR)?.data.series || {}, bis = settledValue(bisR)?.data.series || {};
  const now = Date.parse(m.generatedAt);
  const rows: P.LayerReal[] = [];
  for (const b of m.banks) {
    if (b.area !== 'XM') { for (const iso3 of b.iso3s) rows.push({ iso3, bank: b.bank, real: b.real }); continue; }
    for (const iso3 of b.iso3s) rows.push({ iso3, bank: 'ECB', member: true, real: P.realRate(b.rate, imf[iso3], bis[iso3], now) });
  }
  const L = P.realRateLayer(rows);
  const at = [m.sources.latest, m.sources.imf].map((s: any) => s.fetchedAt).filter(Boolean).sort()[0];
  return { ...L, sourceIds: ['bis-policy', 'imf-cpi', 'bis-cpi'], fetchedAt: at, stale: !!((m.sources.imf as any).stale || (m.sources.latest as any).stale),
    note: `${L.note} Policy rates retrieved ${whenUtc((m.sources.latest as any).fetchedAt)}; inflation ${whenUtc((m.sources.imf as any).fetchedAt)}.` };
});

// ───────────────────────── Keeping itself current ─────────────────────────
const HOUR = 3600_000;
const isoAt = (ms: number) => new Date(ms).toISOString();
/** The background job, as startCentralBanks registers it with the scheduler (server/schedule.ts). */
export const CBANK_JOB = {
  id: 'cbank', label: 'Central banks (CBANK): BIS policy rates and moves, IMF and BIS inflation, Kalshi decision markets', group: 'markets' as const,
  everyMs: 3 * HOUR, firstDelayMs: 45_000, priority: 2 as const, sourceIds: ['bis-policy', 'imf-cpi', 'bis-cpi', 'kalshi-cb'],
  /** How often the sources publish (the scheduler's Sources table shows it). */ rhythm: 'BIS policy rates about weekly, days after the decisions; IMF and BIS inflation monthly; Kalshi prices all day',
  /** The BIS's newest day is normally one to two weeks old: it publishes once a week, days behind. */ expectNewestDays: 21,
};
/** How often each source is read, and why (the page and the job's detail say it). */
export const RHYTHM = 'The terminal checks these sources by itself every 3 hours. The BIS publishes its daily policy rates about once a week, days after the decisions: each check asks the BIS whether it has released anything since the copy held (a few hundred bytes) and downloads only a new release (and in any case once a week), so a new week is found within 3 hours of its release. Kalshi’s decision markets are read on the same round, and again about 15 minutes after a market settles, so the next meeting’s market takes its place; a page that is open also re-reads them when its copy is over 15 minutes old. Inflation, which the IMF and the BIS publish monthly, is checked the same way once a day.';
/** Read when a page is open as well (prices, with no change kind): declared with registerOnView in
 *  server/index.ts, so the Data page lists it with its reason. */
export const CBANK_ON_VIEW = { id: 'kalshi-cb', label: 'Kalshi central-bank decision markets', sourceIds: ['kalshi-cb'], why: 'Prices move all day: an open page re-reads them when its copy is over 15 minutes old; the 3-hourly job keeps them current otherwise.' };

/** The job's last complete rounds as this module saw them, kept in the kv table so that a restart knows
 *  them: the page's line on the last check (whether every source answered, and why not). The scheduler
 *  keeps the timing (the next check) and the Data page's view of the job. */
export interface JobState { lastRunAt?: string; lastSuccessAt?: string; lastNewAt?: string; failures?: number; fresh?: boolean; detail?: string; error?: string }
const JOB_KV = 'cbank:job';
export const cbankStatus = (): JobState => kvGet<JobState>(JOB_KV, {});
const saveStatus = (patch: JobState) => kvSet(JOB_KV, { ...cbankStatus(), ...patch });

/** What the job keeps of the BIS daily copy read at its last success (BIS codes, XM for the euro area):
 *  each area's newest day, first day and changes, and when that was. What is new is measured from it:
 *  the BIS publishes days late, so a move can be dated before the last check and still be new; and a
 *  change on a day the copy already covered is a correction. */
interface RatesSeen extends P.HeldRates { at: string }
const RATES_KV = 'cbank:rates';
/** Before this job, the market watch kept the BIS's latest reading of each area (rates:last, by ISO3 or
 *  XM). The first run carries on from it, so a move made while the terminal was being updated is still
 *  announced, and none it announced is announced again. */
function seenFromWatch(): RatesSeen | null {
  const old = kvGet<Record<string, { value: number; date: string }> | null>('rates:last', null);
  const at = get<{ updated_at: string }>('SELECT updated_at FROM kv WHERE k = ?', 'rates:last')?.updated_at;
  if (!old || !at) return null;
  const days: Record<string, string> = {};
  for (const [k, v] of Object.entries(old)) { const area = k === 'XM' ? 'XM' : getEntity(`country:${k}`)?.iso2; if (area && typeof v?.date === 'string') days[area] = v.date; }
  return Object.keys(days).length ? { at, days } : null;
}
/** Carry on from the market watch's readings once, before anything else reads or writes the job's state. */
const seedFromWatch = () => { if (!kvGet(RATES_KV, null)) { const w = seenFromWatch(); if (w) kvSet(RATES_KV, w); } };

/** Ranked highest, as the market watch ranked them: the Fed, the ECB, the Bank of England, the Bank of Japan, the People's Bank of China. */
const BIG_BANKS = new Set(['USA', 'XM', 'GBR', 'JPN', 'CHN']);
type BankInfo = Record<string, { bank?: string; basis?: string }>;
/** A BIS area as the change feed names it: its code (ISO3, XM for the euro area), the entities a change
 *  concerns (the place, its members, the bank's own profile), the bank's name and the BIS's page. */
function bankOf(area: string, info: BankInfo) {
  const place = placeOf(area, []);
  const code = area === 'XM' ? 'XM' : place?.iso3 || area;
  const inst = place ? institutionOf(place.id) : undefined;
  const entityIds = [...(area === 'XM' ? ['igo:eu', ...EURO_AREA.map((x) => `country:${x}`)] : place ? [place.id] : []), ...(inst ? [inst.id] : [])];
  const bank = info[area]?.bank?.trim() || inst?.name || (place ? `The central bank of ${place.name}` : `The central bank the BIS lists as ${area}`);
  return { code, entityIds, bank, big: BIG_BANKS.has(code), basis: info[area]?.basis, url: `https://data.bis.org/topics/CBPOL/BIS%2CWS_CBPOL%2C1.0/D.${encodeURIComponent(area)}` };
}
const READ = (readAt: number) => `Bank for International Settlements daily policy rates, read ${P.dateWords(P.isoDay(readAt))}.`;
const hash = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
/** Items joined with '; ', cut after a whole item at about `max` characters, saying how many were left
 *  out: the change feed keeps 1,000 characters of a detail, and a list cut mid-word reads as broken. */
export const fitList = (items: string[], max: number) => {
  const out: string[] = []; let len = 0;
  for (const it of items) { if (out.length && len + it.length + 2 > max) break; out.push(it); len += it.length + 2; }
  return out.length < items.length ? `${out.join('; ')}; and ${items.length - out.length} more` : out.join('; ');
};
/** One move as a change of kind 'rate'. The key is rate:<ISO3 or XM>:<the day the new rate applies>:<rate>,
 *  the shape an official same-day reading of the same move uses, so the BIS's later reading never
 *  repeats it; readings of one move share a group. */
function moveChange(mv: P.FoundMove, info: BankInfo, readAt: number): Change {
  const b = bankOf(mv.area, info);
  const verb = mv.bp > 0 ? 'raised' : mv.bp < 0 ? 'cut' : 'changed';
  const when = mv.after ? `It took effect between ${P.dateWords(mv.after)} and ${P.dateWords(mv.date)}: the BIS has no values in between.` : `In effect from ${P.dateWords(mv.date)}, the day the BIS dates the change (often the day after the decision).`;
  return {
    key: `rate:${b.code}:${mv.date}:${mv.to}`, grp: `rate:${b.code}:${mv.date}`, kind: 'rate', entityIds: b.entityIds,
    title: `${b.bank} ${verb} its policy rate${mv.bp ? ` by ${Math.abs(mv.bp)} bp` : ''} to ${P.fmtRate(mv.to)}%`,
    detail: `From ${P.fmtRate(mv.from)}% to ${P.fmtRate(mv.to)}%. ${when}${b.basis ? ` The rate is the ${b.basis.charAt(0).toLowerCase()}${b.basis.slice(1)}, in the BIS’s words.` : ''} ${READ(readAt)} Importance ${b.big ? 9 : 7}: ${b.big ? 'the Fed, the ECB, the Bank of England, the Bank of Japan and the People’s Bank of China rank highest' : 'a central bank’s policy-rate move'}.`,
    url: b.url, sourceId: 'bis-policy', quality: 'official', importance: b.big ? 9 : 7, magnitude: Math.abs(mv.bp), at: `${mv.date}T12:00:00Z`,
  };
}
/** The moves beyond the cap, found together after a long time without a reading: one change naming them
 *  all. `told`: how many more found with them had already been announced, so are not in it. */
function moreChange(rest: P.FoundMove[], info: BankInfo, since: number, readAt: number, told = 0): Change {
  const each = rest.map((m) => moveChange(m, info, readAt));
  const oldest = rest.at(-1)!.date, newest = rest[0].date;
  return {
    key: `rate:more:${hash(rest.map((m) => `${m.area}:${m.date}:${m.to}`).sort().join('|'))}`, kind: 'rate', entityIds: [...new Set(each.flatMap((c) => c.entityIds))],
    title: `${rest.length} more policy-rate move${rest.length === 1 ? '' : 's'}, ${oldest === newest ? `on ${P.dateWords(newest)}` : `from ${P.dateWords(oldest)} to ${P.dateWords(newest)}`}`,
    detail: `Found together after the terminal had not read the BIS since ${P.dateWords(P.isoDay(since))}, so listed in one change: ${fitList(each.map((c, i) => `${c.title.replace(' its policy rate', '')} (${P.dateWords(rest[i].date)})`), 560)}. Each took effect on the day given, as the BIS dates it.${told ? ` ${told} more found with them had already been announced, so ${told === 1 ? 'it is' : 'they are'} not repeated.` : ''} ${READ(readAt)} Importance 5: older moves, summarised.`,
    url: 'https://data.bis.org/topics/CBPOL', sourceId: 'bis-policy', quality: 'official', importance: 5, at: `${newest}T12:00:00Z`,
  };
}
const signedBp = (bp: number) => `${bp > 0 ? '+' : bp < 0 ? '−' : '±'}${Math.abs(bp)} bp`;
/** A correction of what the BIS had already published for one bank: one change saying what is now
 *  listed and what no longer is. Its key carries the corrected list, so one correction is recorded once
 *  and a later, different one again. */
function revisionChange(r: P.Revision, info: BankInfo, readAt: number): Change {
  const b = bankOf(r.area, info);
  const now = r.added.map((m) => `${m.after ? `between ${P.dateWords(m.after)} and ` : ''}${P.dateWords(m.date)}, ${signedBp(m.bp)} to ${P.fmtRate(m.to)}%`);
  const gone = r.removed.map((m) => `${P.dateWords(m.date)}, to ${P.fmtRate(m.to)}%`);
  return {
    key: `rate:${b.code}:revised:${hash(`${r.from}|${r.now.join(',')}`)}`, kind: 'rate', entityIds: b.entityIds,
    title: `The BIS revised ${b.bank}’s past policy rates`,
    detail: `${now.length ? `Changes now listed: ${fitList(now, 330)}. ` : ''}${gone.length ? `No longer listed: ${fitList(gone, 330)}. ` : ''}These are days the BIS had already published, compared with the copy the terminal read before. ${READ(readAt)} Importance 6: a correction of published figures.`,
    url: b.url, sourceId: 'bis-policy', quality: 'official', importance: 6, at: `${r.newest}T12:00:00Z`,
  };
}
function moreRevisionsChange(rest: P.Revision[], info: BankInfo, readAt: number): Change {
  const names = rest.map((r) => `${bankOf(r.area, info).bank} (to ${P.dateWords(r.newest)})`);
  return {
    key: `rate:revised:more:${hash(rest.map((r) => `${r.area}|${r.from}|${r.now.join(',')}`).sort().join('#'))}`, kind: 'rate', entityIds: [...new Set(rest.flatMap((r) => bankOf(r.area, info).entityIds))],
    title: `The BIS revised the past policy rates of ${rest.length} more central bank${rest.length === 1 ? '' : 's'}`,
    detail: `Listed in one change: ${fitList(names, 700)}. Each bank’s page on the BIS’s site has the figures as now published. ${READ(readAt)} Importance 5: corrections, summarised.`,
    url: 'https://data.bis.org/topics/CBPOL', sourceId: 'bis-policy', quality: 'official', importance: 5, at: `${rest[0].newest}T12:00:00Z`,
  };
}
/** Each move in a fresh copy of the BIS daily series that the copy held at the last success did not have
 *  becomes a change of kind 'rate' (Policy-rate changes), dated by the day it took effect; a change of
 *  what the BIS had already published becomes one correction per bank. The first copy ever read is the
 *  starting point and announces nothing; an area new to the BIS's file starts silently too. At most
 *  CAPS.moves moves and CAPS.revisions corrections are recorded one by one (the newest), the rest in one
 *  summary each; moves found more than a day after the last success are marked as found late. */
export function recordRateMoves(series: Record<string, DailyRates>, info: BankInfo, now: number) {
  seedFromWatch();
  const seen = kvGet<RatesSeen | null>(RATES_KV, null);
  // A euro member's own series ended when it joined the euro (the ECB's is its rate), as in policyRates.
  const own = Object.entries(series).filter(([area]) => area === 'XM' || !EURO_AREA.includes(iso2to3(area) || ''));
  const held = { days: Object.fromEntries(own.map(([a, s]) => [a, s.last.t])), first: Object.fromEntries(own.map(([a, s]) => [a, s.first.t])), steps: Object.fromEntries(own.map(([a, s]) => [a, P.stepKeys(s)])) };
  const none = { found: 0, recorded: 0, late: false, summarised: 0, revised: 0, moves: [] as P.FoundMove[] };
  if (!seen) { kvSet(RATES_KV, { at: isoAt(now), ...held }); return { baseline: true, ...none }; }
  const mine = Object.fromEntries(own);
  const found = P.newMoves(mine, seen.days);
  const revisions = P.revisedMoves(mine, seen);
  const since = Date.parse(seen.at);
  const late = now - since > P.LATE_AFTER_MS;
  const moves = found.slice(0, P.CAPS.moves), rest = found.slice(P.CAPS.moves);
  // What the policy-rates job has told already (from the banks' own series), read and acted on with no
  // await in between: a move inside its summary is not recorded again on its own; one it recorded on its
  // own is in the feed, and recordChange keeps it once. This job's summary leaves out both.
  const told = rateMovesTold(now);
  const keyOf = (mv: P.FoundMove) => moveChange(mv, info, now).key;
  let recorded = 0;
  for (const mv of moves) { const c = moveChange(mv, info, now); if (told.summarised(c.key)) continue; if (recordChange(late ? P.lateChange(c, since, 'the BIS’s daily policy rates') : c)) recorded++; }
  const untold = rest.filter((mv) => told.untold(keyOf(mv)));
  if (untold.length) {
    if (recordChange(moreChange(untold, info, since, now, rest.length - untold.length))) recorded++;
    told.add(untold.map(keyOf));
  }
  for (const r of revisions.slice(0, P.CAPS.revisions)) if (recordChange(revisionChange(r, info, now))) recorded++;
  if (revisions.length > P.CAPS.revisions && recordChange(moreRevisionsChange(revisions.slice(P.CAPS.revisions), info, now))) recorded++;
  kvSet(RATES_KV, { at: isoAt(now), days: { ...seen.days, ...held.days }, first: { ...seen.first, ...held.first }, steps: { ...seen.steps, ...held.steps } });
  return { baseline: false, found: found.length, recorded, late, summarised: untold.length, revised: revisions.length, moves };
}

/** What the scheduler passes: the job's last fresh run, the oldest copy each read accepts, why it runs.
 *  `lastSuccessAt` is not needed here: what is new is measured from the copy held at the last success
 *  (kv cbank:rates, with its time), which also covers the BIS's lag of days. */
export interface RefreshContext { lastSuccessAt?: number; maxAgeSec?: number; reason?: string }
export interface RefreshResult { detail: string; fresh: boolean; fetchedAt?: string; newest?: string; changed: boolean; recorded: number; nextInMs?: number }
let lastSig: string | undefined, lastDataSig: string | undefined;
/** The figures' fingerprint at the last round, kept across restarts: a restart's first round with the
 *  same figures is not new information. Without one (a first round, or the first after this was added)
 *  the round sets it and counts as a starting point, not as news. */
const SIG_KV = 'cbank:sig';
/** A daily copy (IMF and BIS inflation) is due once a day: it counts as the round's oldest copy only
 *  once older than a day and 10 minutes (then it should have been read again and was not). */
const DAILY_DUE_MS = (24 * 3600 + 600) * 1000;
/** One round, with nobody looking: every source read when its copy is due (each round for the BIS and
 *  Kalshi, once a day for inflation), each new policy-rate move recorded, open pages told when what they
 *  show changed. `fresh` is false when any part failed or only an older copy was served (that copy stays
 *  in use, labelled with its date); `newest` is the newest day in the BIS's daily series. */
export async function cbankRefresh(ctx: RefreshContext = {}): Promise<RefreshResult> {
  const now = Date.now();
  seedFromWatch(); // before anything is awaited
  // A copy younger than the round is kept: a restart minutes after a check downloads nothing again.
  const round = ctx.maxAgeSec ?? CBANK_JOB.everyMs / 1000 - Math.min(600, CBANK_JOB.everyMs / 10_000);
  // The BIS and the IMF are asked first whether they released anything since the copy held was read
  // (a few hundred bytes); only a release is downloaded. Kalshi's prices move all the time: read each round.
  const each = { grace: 0, maxAgeSec: round, conditional: true }, daily = { ...each, maxAgeSec: Math.max(round, 24 * 3600 - 600) };
  const [latestR, dailyR, imfR, bisR] = await Promise.allSettled([policyRates(each), policyRateDaily(each), imfCpi(daily), bisCpi(daily)]);
  const markets = await decisionMarkets({ grace: 0, maxAgeSec: round });
  const problems: string[] = []; const copies: string[] = [];
  const olderCopy = (why: string | undefined, fetchedAt: string) => `${why || 'no answer'}; the copy read ${whenUtc(fetchedAt)} is in use`;
  // The copies each round reads (the BIS's, Kalshi's) date the round; a daily one only once overdue.
  const took = (what: string, r: PromiseSettledResult<{ fetchedAt: string; stale: boolean }>, key: string, daily = false) => {
    if (r.status === 'rejected') { problems.push(`${what}: ${reason(r)}`); return false; }
    if (!daily || now - Date.parse(r.value.fetchedAt) > DAILY_DUE_MS) copies.push(r.value.fetchedAt);
    const f = failedSince(lastFailure(key), r.value.fetchedAt);
    if (r.value.stale || f) problems.push(`${what}: ${olderCopy(f?.error, r.value.fetchedAt)}`);
    return true;
  };
  took('BIS latest policy rates', latestR, RATE_KEYS.latest); took('BIS daily policy rates', dailyR, RATE_KEYS.daily); took('IMF inflation', imfR, RATE_KEYS.imf, true); took('BIS inflation', bisR, RATE_KEYS.bisCpi, true);
  for (const s of DECISION_SERIES) {
    const r = markets[s.area];
    if (!r?.ok) problems.push(`Kalshi ${s.series}: ${r && !r.ok ? r.error : 'no answer'}`);
    else { copies.push(r.fetchedAt); if (r.stale) problems.push(`Kalshi ${s.series}: ${olderCopy(r.failure, r.fetchedAt)}`); }
  }
  // Policy-rate moves, from a fresh copy only (an older one was read in full when it was new).
  const info: BankInfo = {};
  for (const rec of Object.values((settledValue(latestR)?.data || {}) as Record<string, PolicyRate>)) info[rec.area] ||= { bank: rec.bank, basis: rec.basis };
  const moves = dailyR.status === 'fulfilled' && !dailyR.value.stale ? recordRateMoves(dailyR.value.data.series, info, now) : undefined;
  // The rows the page shows, from the copies just read (no new requests): open pages are told when they
  // changed, labels included (a copy turning stale); only a change in the figures is new information.
  let m: Monitor | undefined;
  try { m = await monitor({ now }); } catch (e: any) { problems.push(String(e?.message || e).slice(0, 200)); }
  const dataSig = m ? JSON.stringify([m.counts, m.banks.map((b) => [b.area, b.rate, b.state?.lastMove?.date, b.real.ok ? [b.real.value, b.real.inflation.period] : b.real.why, b.next?.id,
    b.market?.shown ? b.market.market.outcomes.map((o) => [o.name, o.probability]) : b.market?.reason]), [m.sources.daily, m.sources.imf, m.sources.bis].map((x: any) => x.newest)]) : '';
  const sig = m ? JSON.stringify([dataSig, [m.sources.latest, m.sources.daily, m.sources.imf, m.sources.bis].map((x: any) => [x.stale, x.error]), (m.markets as { series?: { stale?: boolean; error?: string }[] }).series?.map((s) => [s.stale, s.error]) ?? 'loading']) : '';
  const dataHash = m ? crypto.createHash('sha1').update(dataSig).digest('hex') : '';
  const heldSig = lastDataSig ?? kvGet<string | null>(SIG_KV, null) ?? undefined;
  const changed = !!m && heldSig !== undefined && dataHash !== heldSig;
  if (m) { lastDataSig = dataHash; if (dataHash !== heldSig) kvSet(SIG_KV, dataHash); }
  const shown = !!m && sig !== lastSig; if (m) lastSig = sig;
  publishRun('cbank', shown || !!moves?.recorded);
  // The next market to settle: read again about 15 minutes after, so the next meeting's market takes its place.
  const settles = DECISION_SERIES.map((s) => { const r = markets[s.area]; const t = r?.ok ? P.nextDecision(r.markets, now)?.settles : undefined; return t ? Date.parse(t) : NaN; }).filter((t) => t > now);
  const soon = settles.length ? Math.min(...settles) + 15 * 60_000 - now : Infinity;
  const fresh = !problems.length;
  const dailyData = settledValue(dailyR)?.data.series;
  const newest = dailyData ? newestDay(dailyData) : undefined;
  const imfData = settledValue(imfR)?.data.series, bisData = settledValue(bisR)?.data.series;
  /** Whether a read downloaded a new release, found none since its copy, or kept its copy (young enough). */
  const how = (r: PromiseSettledResult<{ fetchedAt: string; stale: boolean; unchanged?: boolean }>) => r.status !== 'fulfilled' || r.value.stale ? ''
    : r.value.unchanged ? 'no new release since the copy held' : Date.parse(r.value.fetchedAt) >= now ? 'downloaded' : `copy read ${whenUtc(r.value.fetchedAt)} kept`;
  const detail = [
    m ? `${m.banks.length} central banks: ${m.counts.hiking} hiking, ${m.counts.holding} holding, ${m.counts.cutting} cutting, ${m.counts.nodata} with no current reading.` : '',
    dailyData ? `BIS daily policy rates to ${P.dateWords(newest)} (published about weekly, days behind the decisions; checked every 3 hours${how(dailyR) ? `: ${how(dailyR)}` : ''}).` : '',
    moves ? (moves.baseline ? 'First reading of the moves: kept as the starting point, nothing announced.' : `${moves.found} new move${moves.found === 1 ? '' : 's'}${moves.late ? ', found late' : ''}${moves.summarised ? ` (${moves.summarised} older ones in one summary)` : ''}${moves.revised ? `; ${moves.revised} bank${moves.revised === 1 ? '' : 's'} with past figures revised` : ''}; ${moves.recorded} change${moves.recorded === 1 ? '' : 's'} recorded.`) : 'Moves not checked: no fresh copy of the BIS daily series.',
    imfData ? `IMF inflation: ${Object.keys(imfData).length} economies, newest ${P.dateWords(newestImf(imfData))}${how(imfR) ? ` (${how(imfR)})` : ''}.` : '',
    bisData ? `BIS inflation: ${Object.keys(bisData).length} areas, newest ${P.dateWords(newestBis(bisData))}${how(bisR) ? ` (${how(bisR)})` : ''}; both monthly, checked once a day.` : '',
    `Kalshi: ${DECISION_SERIES.filter((s) => markets[s.area]?.ok).length} of ${DECISION_SERIES.length} decision series read.`,
    problems.length ? `Not current: ${problems.join('; ')}.` : '',
  ].filter(Boolean).join(' ');
  saveStatus({ lastRunAt: isoAt(now), fresh, detail, error: problems.join('; ') || undefined,
    ...(fresh ? { lastSuccessAt: isoAt(now), failures: 0 } : { failures: (cbankStatus().failures || 0) + 1 }), ...(moves?.recorded ? { lastNewAt: isoAt(now) } : {}) });
  return { detail, fresh, fetchedAt: copies.sort()[0], newest, changed: changed || !!moves?.recorded, recorded: moves?.recorded || 0, ...(soon < CBANK_JOB.everyMs ? { nextInMs: Math.max(5 * 60_000, soon) } : {}) };
}

let started = false;
/** Registers the job with the scheduler (server/schedule.ts), which runs it with nobody looking: the
 *  first round 45 s after start, then every 3 hours from the start of the last round that read every
 *  source (sooner when a market settles first: `nextInMs`); after a round that could not read
 *  everything, again after 5, 15 and 45 minutes, then every 45 minutes (a quarter of the interval)
 *  until one does. It keeps the computer's clock, so a round that fell due while the computer slept
 *  or was off runs once soon after. */
export function startCentralBanks() {
  if (started) return; started = true;
  seedFromWatch(); // now, before the market watch's first round updates rates:last
  registerJob({
    ...CBANK_JOB,
    run: async (ctx) => {
      try { return await cbankRefresh(ctx); } catch (e: any) {
        // Each source's failure is caught and reported by the round itself; anything else that throws
        // is still the page's last check, one that did not complete. The scheduler tries it again.
        saveStatus({ lastRunAt: isoAt(ctx.now), fresh: false, error: String(e?.message || e).slice(0, 300), failures: (cbankStatus().failures || 0) + 1 });
        throw e;
      }
    },
  });
}
/** For the page: when the job last checked and whether every source answered (kv cbank:job, written at
 *  the end of each round), and when the scheduler runs it next (nothing while a round is under way or
 *  the scheduler has not started). */
const refreshView = () => {
  const s = cbankStatus(); const j = schedulerStarted() ? jobStatus(CBANK_JOB.id) : undefined;
  return { lastRunAt: s.lastRunAt, lastSuccessAt: s.lastSuccessAt, lastNewAt: s.lastNewAt, nextAt: j?.nextAt, fresh: s.fresh, error: s.error, detail: s.detail, everyHours: CBANK_JOB.everyMs / HOUR, rhythm: RHYTHM };
};

// ───────────────────────── Routes ─────────────────────────
/** GET /api/cbank (the page and the map's counts) and GET /api/cbank/for/:id (a country, the EU or a
 *  central bank: the page's selection and a central bank's profile), each with when the job last
 *  checked and checks next. Starts the job unless `start` is false (checks). */
export function registerCentralBankRoutes(api: express.Router, opts: { start?: boolean } = {}) {
  api.get('/cbank', async (_req, res) => {
    try { res.json({ ...(await monitor()), refresh: refreshView() }); } catch (e) { res.status(502).json({ error: plain('Central-bank policy rates', e), refresh: refreshView() }); }
  });
  api.get('/cbank/for/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-z]+:[A-Za-z0-9._-]{1,80}$/.test(id)) return res.status(400).json({ error: 'Use an entity id such as country:GBR' });
    const r = resolveBank(id);
    if (r.error && !r.notCentralBank) return res.status(404).json({ error: r.error });
    try { res.json({ ...(await centralBankFor(id)), refresh: refreshView() }); } catch (e) { res.status(502).json({ error: plain('Central-bank policy rates', e) }); }
  });
  if (opts.start !== false) startCentralBanks();
}
export const _test = { upTo, meetingPrefixes, seenFromWatch, refreshView, RATES_KV, JOB_KV, SIG_KV, forgetSig: () => { lastSig = undefined; lastDataSig = undefined; } };
