// Offline checks for the central-bank monitor (function CBANK): the BIS readers (daily policy rates,
// the latest ten days, what each rate is), the IMF and BIS inflation readers, the cycle rule on series
// with a hike, a cut, a hold, moves that cancel out, a gap and a stale series, the real rate with its
// dates, the cross-check and the BIS fallback, the next meeting from the calendar, Kalshi's decision
// markets (the thin-market floor and the meeting match), the two map layers, the routes, staleness,
// the sources and the function's examples; and the background job that keeps it current with nobody
// looking (a pinned, movable clock and stubbed answers): a run with no page request records a new
// move by the day it took effect; nothing is announced twice; after weeks off the first run catches
// up once, within its cap and marked late; a correction of published days becomes one change; an
// empty or failing source keeps its last good copy, labelled stale; a window that moves with the
// calendar keeps the old copy until the new one downloads; and on the scheduler's pinned clock
// (server/schedule.ts), the job runs with nobody calling anything, is tried again after 5 and 15
// minutes while a source fails, and runs once to catch up after the computer slept.
// Run: npm run check:cbank
//
// Fixtures in scripts/fixtures/cbank/ are trimmed from real answers retrieved on 29 November 2026:
//   bis-cbpol-daily.csv   BIS WS_CBPOL daily, detail=dataonly, fetched from 1 January 2024: 14 areas
//                         (US GB JP XM CN CH TR PH AR KR HU IL NZ RS), rows thinned where the rate did
//                         not move but never more than 7 days apart, with every row around a change or
//                         a real gap kept, so it reads exactly as the full answer (checked when made);
//   bis-cbpol-latest.csv  the BIS's last ten days for those areas and Germany's pre-euro series (the
//                         answer to D.US+GB+…+DE/all, which has the same columns as D./all), unchanged;
//   imf-cpi.csv           the IMF CPI dataset (.CPI+HICP._T.YOY_PCH_PA_PT.M+Q from 2025-11) for those
//                         economies, Germany and the UAE, unchanged rows;
//   bis-cpi.csv           BIS WS_LONG_CPI year on year (M..771 from 2026-01) for those areas and Germany;
//   kalshi-*.json         Kalshi's open events for the four decision series, the market fields the
//                         reader uses (the others dropped); the Fed's first two meetings.
// Variants that the real data do not have (a malformed row, moves that cancel out, a move after a gap,
// a BIS figure that differs from the IMF's, a closed market) are built in this file and say so.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';

// The fixtures are from 29 November 2026: the clock is pinned there (and keeps running), so the checks
// give the same answers whatever day they are run.
const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-11-29T21:00:00Z');
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;
const NOW = Date.parse('2026-11-29T21:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cbank-check-'));
const fx = (f: string) => fs.readFileSync(path.resolve('scripts/fixtures/cbank', f), 'utf8');
// Nothing here may reach the network: answers come from `served`; anything else fails loudly.
const served = new Map<string, () => string | { status: number; body: string }>();
const asked = new Map<string, number>();
let hold: Promise<void> | null = null; // set to delay the exchange's answers (a slow exchange)
const nodeFetch = globalThis.fetch.bind(globalThis); // only for this file's own calls to its local server
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u);
  if (url.startsWith('http://127.0.0.1:')) return nodeFetch(u, init);
  asked.set(url, (asked.get(url) || 0) + 1);
  const body = served.get(url);
  if (!body) throw new Error(`network call in an offline check: ${url}`);
  if (hold && url.includes('kalshi')) await hold;
  const out = body(); const { status, text } = typeof out === 'string' ? { status: 200, text: out } : { status: out.status, text: out.body };
  return new Response(text, { status, headers: { 'content-type': url.includes('kalshi') ? 'application/json' : 'text/csv' } });
}) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown, re?: RegExp) => { try { fn(); return false; } catch (e: any) { return !re || re.test(String(e?.message)); } };

const M = await imp('server/markets.ts');
const P = await imp('server/cbankParse.ts');
const CB = await imp('server/centralBanks.ts');
const EC = await imp('server/econCalendar.ts');
const R = await imp('server/mapRegistry.ts');
const G = await imp('server/graph.ts');
const W = await imp('server/web/wikidata.ts');
const Net = await imp('server/net.ts');
const Cache = await imp('server/cache.ts');
const C = await imp('server/data/curated.ts');
const L = await imp('src/map/layers.ts');
const F = await imp('shared/functions.ts');
Net.setHostPolicy('api.elections.kalshi.com', { minGapMs: 0 }); // the polite gap is for the real exchange
// The fixtures are trimmed (14 areas): the floors below which an answer is too short to be whole are lowered to fit them.
M.BIS_DAILY_LIMITS.minAreas = 5; M.IMF_CPI_LIMITS.minEconomies = 5; M.BIS_LATEST_LIMITS.minAreas = 5; M.BIS_CPI_LIMITS.minAreas = 5;

const URL_LATEST = 'https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?lastNObservations=10&format=csv';
const URL_DAILY = 'https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?startPeriod=2023-01-01&format=csv&detail=dataonly';
const URL_IMF = 'https://api.imf.org/external/sdmx/2.1/data/IMF.STA,CPI,5.0.0/.CPI+HICP._T.YOY_PCH_PA_PT.M+Q?startPeriod=2025-10&detail=dataonly';
const URL_BISCPI = 'https://stats.bis.org/api/v1/data/WS_LONG_CPI/M..771/all?startPeriod=2025-10&format=csv&detail=dataonly';
const URL_K = (s: string) => `https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=${s}&status=open&with_nested_markets=true&limit=20`;
const SERIES = ['KXFEDDECISION', 'KXCBDECISIONENGLAND', 'KXCBDECISIONJAPAN', 'KXCBDECISIONEU'];
const serveAll = () => {
  served.set(URL_LATEST, () => fx('bis-cbpol-latest.csv'));
  served.set(URL_DAILY, () => fx('bis-cbpol-daily.csv'));
  served.set(URL_IMF, () => fx('imf-cpi.csv'));
  served.set(URL_BISCPI, () => fx('bis-cpi.csv'));
  for (const s of SERIES) served.set(URL_K(s), () => fx(`kalshi-${s}.json`));
};

// ───────────────────────── BIS daily policy rates ─────────────────────────
console.log('BIS daily policy rates');
const daily = M.parseBisDaily(fx('bis-cbpol-daily.csv'));
ok(Object.keys(daily).length === 14 && ['US', 'XM', 'PH', 'AR', 'CN'].every((a) => daily[a]), 'every area of the answer is read', Object.keys(daily));
ok(daily.US.last.t === '2026-11-24' && daily.US.last.v === 3.875 && daily.US.first.t === '2024-01-01' && daily.US.first.v === 5.375, 'first and last values of a series (the US: the middle of the target range, 3.875%)', [daily.US.first, daily.US.last]);
const usSteps = daily.US.steps.map((s: any) => `${s.t}:${s.from}>${s.v}`);
ok(usSteps.at(-1) === '2026-09-17:3.625>3.875' && usSteps.includes('2025-12-11:3.875>3.625') && daily.US.steps.length === 7, 'each change of rate with its day, the rate before and after', usSteps);
ok(daily.US.steps.at(-1).prevT === '2026-09-16', 'a change records the last day the old rate was reported', daily.US.steps.at(-1));
ok(daily.PH.last.t === '2026-11-20' && daily.PH.last.v === 5.5, 'days without a value (weekend NaN rows) are skipped, not read as a rate', daily.PH.last);
ok(daily.CN.gaps.length === 1 && daily.CN.gaps[0].from === '2025-03-19' && daily.CN.gaps[0].to === '2025-04-20' && daily.CN.gaps[0].days === 32, 'a real stretch without values is a gap (China, March to April 2025)', daily.CN.gaps);
ok(Object.values(daily).every((s: any) => s.gaps.every((g: any) => g.days > M.RATE_GAP_DAYS)), `gaps are longer than ${M.RATE_GAP_DAYS} days: weekends and holidays are not gaps`);
// Variants the real answer does not have.
const bad = M.parseBisDaily('FREQ,REF_AREA,TIME_PERIOD,OBS_VALUE\nD,ZZ,2026-01-02,1.5\nD,ZZ,2026-01-01,1.25\nD,ZZ,2026-01-02,1.75\nD,ZZ,2026-13-40,9\nD,ZZ,2026-01-03,\nD,ZZ,2026-01-04,abc\nD,,2026-01-05,1\nD,ZZ,2026-01-05,1.75\n');
ok(bad.ZZ.first.t === '2026-01-01' && bad.ZZ.last.t === '2026-01-05' && bad.ZZ.steps.length === 1 && bad.ZZ.steps[0].v === 1.75 && bad.ZZ.days === 3, 'rows out of order are sorted; a day given twice keeps its last value; bad dates, empty and non-numeric values and rows without an area are skipped (built here)', bad.ZZ);
ok(throws(() => M.parseBisDaily('A,B\n1,2\n'), /REF_AREA/), 'an answer without the expected columns is refused');
ok(M.rateBasis('From 2 Aug 1990 onwards: cash rate target; from 23 Jan 1990 to 1 Aug 1990: middle of the cash rate target range') === 'Cash rate target'
  && M.rateBasis('From 13 June 2019 onwards SNB Policy rate') === 'SNB Policy rate'
  && M.rateBasis('From 20 Aug 2019 onwards: Loan Prime Rate  (1 year): from 1 Jan 1996 till 19 Aug 2019: Official lending rate (1 year).') === 'Loan Prime Rate (1 year)'
  && M.rateBasis('From 10 July 2025 onwards: no policy rate adopted') === 'No policy rate adopted' && M.rateBasis('') === undefined,
'what a rate is, from the first clause of the BIS’s compilation note');

console.log('The BIS latest readings (policyRates)');
serveAll();
const latest = await M.policyRates();
ok(latest.data.PHL?.value === 5.5 && latest.data.PHL.date === '2026-11-20', 'the Philippines is listed: the newest day with a value counts, not the last day of the answer (a weekend NaN)', latest.data.PHL);
ok(latest.data.DEU?.area === 'XM' && latest.data.DEU.value === 2.5, 'a euro member’s own pre-euro series (Germany, to 1998) never stands in for the ECB’s rate', latest.data.DEU);
ok(latest.data.USA.basis === 'Mid-point of the Federal Reserve target rate' && latest.data.ARG.basis === 'No policy rate adopted', 'each reading says what the rate is, in the BIS’s words', [latest.data.USA.basis, latest.data.ARG.basis]);
ok(latest.data.ARG.stale === true && latest.data.USA.stale === false, 'a bank last reported more than 120 days ago is flagged stale');

// ───────────────────────── Inflation readers ─────────────────────────
console.log('Inflation: IMF and BIS');
const imf = M.parseImfCpi(fx('imf-cpi.csv'));
ok(imf.USA?.index === 'CPI' && imf.USA.frequency === 'monthly' && imf.USA.latest.period === '2026-09' && Math.abs(imf.USA.latest.value - 3.7377) < 0.001, 'a country’s national CPI, monthly, latest month (the US: September 2026, October not published)', imf.USA?.latest);
ok(imf.NZL?.frequency === 'quarterly' && imf.NZL.latest.period === '2026-Q3', 'an economy with only quarterly figures gets its quarterly CPI (New Zealand)', imf.NZL?.latest);
ok(imf.EA?.index === 'HICP' && imf.EA.latest.period === '2026-10', 'the euro area (IMF code G163) is kept, from the HICP', imf.EA?.latest);
ok(imf.DEU?.index === 'CPI', 'national CPI is preferred to the HICP when both reach the same month (Germany)', imf.DEU?.index);
ok(imf.SRB && M.periodEnd(imf.SRB.latest.period) < '2026-05', 'an economy the IMF has not updated keeps its old latest month (Serbia), for the rules to judge', imf.SRB?.latest);
ok(!Object.keys(imf).some((k) => /^G\d|^U\d/.test(k)) && !imf[''], 'regional aggregates and rows without a country are left out', Object.keys(imf));
const kos = M.parseImfCpi('COUNTRY,INDEX_TYPE,COICOP_1999,TYPE_OF_TRANSFORMATION,FREQUENCY,TIME_PERIOD,OBS_VALUE\nKOS,CPI,_T,YOY_PCH_PA_PT,M,2026-M10,4.2\nWBG,CPI,_T,YOY_PCH_PA_PT,M,2026-M10,2.1\nFRA,CPI,_T,YOY_PCH_PA_PT,M,2026-M13,9\nFRA,PPI,_T,YOY_PCH_PA_PT,M,2026-M10,9\nFRA,CPI,_T,YOY_PCH_PA_PT,A,2025,9\nFRA,CPI,_T,YOY_PCH_PA_PT,M,,\n');
ok(kos.UNK?.latest.value === 4.2 && kos.PSE?.latest.value === 2.1 && !kos.FRA, 'IMF codes for Kosovo and West Bank and Gaza become the terminal’s; bad months, other indexes, annual rows and empty rows are skipped (built here)', kos);
ok(throws(() => M.parseImfCpi('A,B\n1,2\n'), /COUNTRY/), 'an IMF answer without the expected columns is refused');
ok(M.periodEnd('2026-Q3') === '2026-09' && M.periodEnd('2026-Q1') === '2026-03' && M.periodEnd('2026-10') === '2026-10', 'a quarter ends in its last month');
const bisCpi = M.parseBisCpi(fx('bis-cpi.csv'));
ok(bisCpi.XM?.at(-1)?.period === '2026-10' && bisCpi.US?.at(-1)?.period === '2026-09', 'BIS year-on-year inflation by area; a NaN month (US October) is skipped', [bisCpi.XM?.at(-1), bisCpi.US?.at(-1)]);
const unit = M.parseBisCpi('FREQ,REF_AREA,UNIT_MEASURE,TIME_PERIOD,OBS_VALUE\nM,FR,628,2026-10,120.5\nM,FR,771,2026-10,3.4\n');
ok(unit.FR.length === 1 && unit.FR[0].value === 3.4, 'only the year-on-year change (unit 771) is read, never the index level (built here)', unit);

// ───────────────────────── The cycle rule ─────────────────────────
console.log('Hiking, holding or cutting');
const st = (a: string, now = NOW) => P.bankState(daily[a], now);
const us = st('US');
ok(us.cycle === 'hiking' && us.window.netBp === 25 && us.window.from === '2026-05-24' && us.window.startRate === 3.625, 'a hike: higher than six months before the latest reading (the Fed, +25 bp since 24 May 2026)', us.window);
ok(us.lastMove.date === '2026-09-17' && us.lastMove.bp === 25 && us.lastMove.monthsAgo === 2 && !us.lastMove.after, 'the last move: its day, its size in basis points and the months since', us.lastMove);
const tr = st('TR');
ok(tr.cycle === 'cutting' && tr.window.netBp === -100 && tr.lastMove.bp === -100 && tr.lastMove.date === '2026-10-23', 'a cut: lower than six months before (Türkiye, −100 bp on 23 October 2026)', [tr.window, tr.lastMove]);
const ch = st('CH');
ok(ch.cycle === 'holding' && ch.window.netBp === 0 && ch.window.moves === 0 && ch.lastMove.date === '2025-06-20' && ch.lastMove.bp === -25 && ch.lastMove.monthsAgo === 17, 'a hold: the same as six months before; the last move stays known (Switzerland, −25 bp in June 2025)', [ch.window, ch.lastMove]);
const ar = st('AR');
ok(ar.cycle === 'nodata' && ar.stale && /No reading from the BIS since 10 Jul 2025/.test(ar.why), 'a series the BIS stopped (Argentina: “no policy rate adopted” since July 2025) has no current cycle', ar.why);
// Moves that cancel out (built here from the Fed's real dates).
const cancel = { first: { t: '2026-01-01', v: 4 }, last: { t: '2026-11-24', v: 4 }, steps: [{ t: '2026-07-01', v: 4.25, from: 4, prevT: '2026-06-30' }, { t: '2026-09-01', v: 4, from: 4.25, prevT: '2026-08-31' }], gaps: [], days: 300 };
const cs = P.bankState(cancel, NOW);
ok(cs.cycle === 'holding' && cs.window.moves === 2 && /moved 2 times in between/.test(cs.why) && cs.lastMove.bp === -25, 'a hike and a cut that cancel out within six months count as holding, and say so (built here)', cs);
// A gap: China's real stretch without values, with the series cut at 30 June 2025 (as if read then).
const cut = (s: any, day: string) => { const steps = s.steps.filter((x: any) => x.t <= day); const lastV = steps.at(-1)?.v ?? s.first.v; return { ...s, steps, gaps: s.gaps.filter((g: any) => g.to <= day), last: { t: day, v: lastV } }; };
const cnGap = P.bankState(cut(daily.CN, '2025-06-30'), Date.parse('2025-07-01T12:00:00Z'));
ok(cnGap.cycle === 'cutting' && cnGap.gaps.length === 1 && /no values from 19 Mar 2025 to 20 Apr 2025/.test(cnGap.why) && cnGap.window.netBp === -10, 'a gap inside the six months is reported with the cycle (China, cut to 30 June 2025: −10 bp, no values from 19 March to 20 April)', cnGap);
// A move that first shows after a gap (built here): its day is not known, only the stretch.
const afterGap = { first: { t: '2026-01-01', v: 2 }, last: { t: '2026-11-24', v: 2.5 }, steps: [{ t: '2026-08-20', v: 2.5, from: 2, prevT: '2026-07-31' }], gaps: [{ from: '2026-07-31', to: '2026-08-20', days: 20 }], days: 300 };
const ag = P.bankState(afterGap, NOW);
ok(ag.lastMove.after === '2026-07-31' && ag.gaps.length === 1, 'a change that first shows after a gap is dated as “between” the two days, not as the day it reappeared (built here)', ag.lastMove);
const young = { first: { t: '2026-08-01', v: 1 }, last: { t: '2026-11-24', v: 1.5 }, steps: [{ t: '2026-10-01', v: 1.5, from: 1, prevT: '2026-09-30' }], gaps: [], days: 100 };
const ys = P.bankState(young, NOW);
ok(ys.cycle === 'nodata' && /less than 6 months to compare/.test(ys.why) && ys.lastMove.bp === 50, 'a series shorter than six months has no cycle, but its moves are listed (built here)', ys);
ok(P.rateOn(daily.US, '2026-09-16').v === 3.625 && P.rateOn(daily.US, '2026-09-17').v === 3.875 && P.rateOn(daily.US, '2023-12-31') === undefined, 'the rate in force on a day: the change applies from its own day; nothing before the series starts');
// The edge of the six months (built here; the latest reading 24 November, so the window starts 24 May):
// a hike six months and a day before is outside it, one on 24 May is already in force on its first
// day, one a day later is inside it.
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
const edge = (day: string) => P.bankState({ first: { t: '2026-01-02', v: 2 }, last: { t: '2026-11-24', v: 2.25 }, steps: [{ t: day, v: 2.25, from: 2, prevT: dayBefore(day) }], gaps: [], days: 300 }, NOW);
const [e1, e0, e2] = ['2026-05-23', '2026-05-24', '2026-05-25'].map(edge);
ok(e1.cycle === 'holding' && e1.window.netBp === 0 && e1.window.moves === 0 && e1.lastMove.date === '2026-05-23' && e1.lastMove.monthsAgo === 6, 'a move six months and a day before the latest reading is outside the six months: holding, and still the last move (built here)', [e1.cycle, e1.window, e1.lastMove]);
ok(e0.cycle === 'holding' && e0.window.moves === 0 && e2.cycle === 'hiking' && e2.window.netBp === 25 && e2.window.moves === 1, 'a move on the window’s first day is already in force there (holding); one a day later counts (hiking +25 bp)', [e0.cycle, e2.cycle, e2.window]);
ok(P.addMonths('2026-08-31', -6) === '2026-02-28' && P.addMonths('2026-11-24', -6) === '2026-05-24' && P.monthsBetween('2026-09-17', '2026-11-29') === 2 && P.monthsBetween('2026-09-30', '2026-11-29') === 1, 'months back and months since, at month ends too');
ok(/net change in the policy rate over the 6 months/.test(P.CYCLE_RULE) && /moves that cancel out count as holding/.test(P.CYCLE_RULE), 'the rule is stated in words');
// A newer latest reading than the daily copy: the series is brought level (one figure everywhere).
const lev = CB._test.upTo(daily.US, { value: 4.125, date: '2026-11-27' });
ok(lev.last.t === '2026-11-27' && lev.steps.at(-1).t === '2026-11-27' && lev.steps.at(-1).from === 3.875 && CB._test.upTo(daily.US, { value: 3.875, date: '2026-11-20' }) === daily.US, 'a newer reading extends the daily series (a move if the rate differs); an older one changes nothing', lev.last);

// ───────────────────────── Real rate ─────────────────────────
console.log('Real policy rate');
const biscpi3 = (await M.bisCpi()).data.series; // keyed by ISO3, the euro area as EA
ok(biscpi3.USA && biscpi3.EA && biscpi3.SRB && !biscpi3.XM, 'the BIS loader keys inflation by the terminal’s country codes (EA for the euro area)', Object.keys(biscpi3));
const real = (area: string, key: string, policy?: any) => P.realRate(policy || { value: daily[area].last.v, date: daily[area].last.t }, imf[key], biscpi3[key], NOW);
const rUS = real('US', 'USA');
ok(rUS.ok && rUS.value === 0.175 && rUS.inflation.value === 3.7 && rUS.inflation.period === '2026-09' && rUS.inflation.sourceId === 'imf-cpi' && rUS.policy.date === '2026-11-24', 'the policy rate minus inflation as shown: 3.875% − 3.7% = +0.175 points, with both dates', rUS);
ok(rUS.check && 'differs' in rUS.check && rUS.check.differs === false && rUS.check.period === '2026-09', 'the BIS figure for the same month is the cross-check (agrees within half a point)', rUS.check);
const rEA = real('XM', 'EA');
ok(rEA.ok && rEA.inflation.index === 'HICP' && rEA.inflation.period === '2026-10' && rEA.value === -1.5, 'the euro area: the ECB’s rate minus euro-area HICP inflation (2.50% − 4.0%)', rEA);
const rNZ = real('NZ', 'NZL');
ok(rNZ.ok && rNZ.inflation.frequency === 'quarterly' && rNZ.inflation.period === '2026-Q3' && rNZ.check && 'differs' in rNZ.check && rNZ.check.period === '2026-09', 'quarterly inflation (New Zealand) is checked against the BIS’s figure for the quarter’s last month', rNZ);
const rRS = real('RS', 'SRB');
ok(rRS.ok && rRS.inflation.sourceId === 'bis-cpi' && /more than 6 months old/.test(rRS.inflation.fallback) && rRS.inflation.period === '2026-10', 'where the IMF has nothing from the last six months (Serbia), the BIS’s figure is used and the reason given', rRS);
const rIL = real('IL', 'ISR');
ok(rIL.ok && rIL.check && 'missing' in rIL.check && /no figure for Oct 2026/.test(rIL.check.missing), 'when the BIS has no figure for the IMF’s month, the cross-check says so (Israel)', rIL.check);
const differ = P.realRate({ value: 3.875, date: '2026-11-24' }, imf.USA, [{ period: '2026-09', value: 3.1 }], NOW);
ok(differ.ok && differ.check.differs === true && differ.check.diff === 0.64, 'IMF and BIS figures more than half a point apart are flagged (BIS value changed here)', differ.check);
const rAR = real('AR', 'ARG', { value: 29, date: '2025-07-10', stale: true });
ok(!rAR.ok && /No current policy rate/.test(rAR.why), 'no real rate without a current policy rate', rAR);
const none = P.realRate({ value: 3, date: '2026-11-24' }, undefined, undefined, NOW);
ok(!none.ok && /Neither the IMF nor the BIS/.test(none.why), 'no inflation figure: said plainly, never 0', none);
const old = P.realRate({ value: 3, date: '2026-11-24' }, { index: 'CPI', frequency: 'monthly', points: [], latest: { period: '2025-12', value: 2.7 } }, undefined, NOW);
ok(!old.ok && /Dec 2025/.test(old.why), 'inflation older than six months is not used, and its month is named', old);
ok(rAR.short === 'no current policy rate' && none.short === 'no inflation figure published' && old.short === 'no inflation figure in 6 months', 'each missing real rate also gives its reason in a few words, for the table', [rAR.short, none.short, old.short]);

// ───────────────────────── Next meeting ─────────────────────────
console.log('Next meeting from the calendar');
const ev = (id: string, start: string, basis = 'official-curated') => ({ id, title: 'x', start, basis, sourceId: 's' });
const events = [ev('cb:USA:2026-10-28', '2026-10-28T18:00:00.000Z'), ev('cb:USA:2026-12-09', '2026-12-09T19:00:00.000Z', 'official-live'), ev('cb:USA:2027-01-27', '2027-01-27T19:00:00.000Z'), ev('cb:JPN:2026-12-18', '2026-12-18T03:00:00.000Z'), ev('cb:JPN:2027-07-22', '2027-07-22T03:00:00.000Z'), ev('usual:cn-lpr:2026-12-21', '2026-12-21T01:00:00.000Z', 'official-rule')];
const nUS = P.nextMeeting(events, ['cb:USA:'], NOW);
ok(nUS.next.id === 'cb:USA:2026-12-09' && nUS.previous.id === 'cb:USA:2026-10-28' && !nUS.next.gapWarning, 'the next decision after now, and the one before', nUS);
const nJP = P.nextMeeting(events, ['cb:JPN:'], Date.parse('2026-12-19T00:00:00Z'));
ok(nJP.next.id === 'cb:JPN:2027-07-22' && /days after the meeting before it/.test(nJP.next.gapWarning), 'a next date long after the one before (the BoJ’s list has only confirmed dates) carries a warning', nJP.next.gapWarning);
ok(P.nextMeeting(events, CB._test.meetingPrefixes('CHN'), NOW).next?.id === 'usual:cn-lpr:2026-12-21', 'China’s decisions are the monthly LPR fixing the calendar dates by the PBoC’s published rule (the BIS series is the 1-year LPR)');
ok(!P.nextMeeting(events, ['cb:KOR:'], NOW).next, 'a bank with no schedule has no next meeting (never a date invented)');

// ───────────────────────── Kalshi decision markets ─────────────────────────
console.log('Traders’ bets (Kalshi)');
const fed = P.kalshiDecisions(JSON.parse(fx('kalshi-KXFEDDECISION.json')));
const dec = fed[0];
ok(fed.length === 2 && dec.event === 'KXFEDDECISION-26DEC' && dec.settles === '2026-12-09T19:00:00Z' && dec.meeting === 'On Dec 9, 2026', 'one market per open meeting, earliest first; the settlement time is the event’s strike date', fed.map((m: any) => [m.event, m.settles]));
ok(dec.outcomes.map((o: any) => o.name).join('|') === 'Cut >25bps|Cut 25bps|Fed maintains rate|Hike 25bps|Hike >25bps', 'outcomes in Kalshi’s own words and order', dec.outcomes.map((o: any) => o.name));
const hike = dec.outcomes.find((o: any) => o.name === 'Hike 25bps');
ok(Math.abs(hike.probability - 0.935) < 1e-9 && hike.bid === 0.93 && hike.ask === 0.94, 'the price is the middle of bid and ask when they are close (93¢ / 94¢ → 93.5%)', hike);
ok(dec.volume === 29359288, 'volume is the contracts traded across the outcomes (volume_fp)', dec.volume);
const ecb = P.kalshiDecisions(JSON.parse(fx('kalshi-KXCBDECISIONEU.json')))[0];
ok(ecb.settles === '2026-12-17T13:15:00Z' && ecb.meeting === 'Dec 17, 2026 meeting' && ecb.volume === 20129, 'without a strike date the settlement time is the markets’ expected expiration (the ECB)', [ecb.settles, ecb.volume]);
const odd = P.kalshiDecisions({ events: [{ event_ticker: 'X-1', markets: [] }, { markets: [{ yes_sub_title: 'a' }] }, { event_ticker: 'X-2', title: 'T', markets: [{ status: 'closed', yes_sub_title: 'Old', last_price_dollars: '0.5' }, { status: 'active', yes_sub_title: 'Live', yes_bid_dollars: '0.10', yes_ask_dollars: '0.40', last_price_dollars: '0.2', volume_fp: '12.5' }] }] });
ok(odd.length === 1 && odd[0].outcomes.length === 1 && odd[0].outcomes[0].probability === 0.2 && odd[0].volume === 13, 'events without markets or a ticker are skipped; closed markets are left out; a wide spread uses the last trade (built here)', odd);
ok(P.nextDecision(fed, NOW).event === 'KXFEDDECISION-26DEC' && P.nextDecision(fed, Date.parse('2026-12-10T00:00:00Z')).event === 'KXFEDDECISION-27JAN', 'the next decision is the first market that settles after now');
const meetUS = { start: '2026-12-09T19:00:00.000Z' };
const vFed = P.marketView(dec, meetUS);
ok(vFed.shown && vFed.meetingMatch.hours === 0, 'a deep market on the bank’s next meeting is shown, with the match', vFed.meetingMatch);
const vEcb = P.marketView(ecb, { start: '2026-12-17T13:15:00.000Z' });
ok(!vEcb.shown && vEcb.reason === 'thin' && /20,129 contracts traded: under the 25,000-contract floor/.test(vEcb.why) && vEcb.market.volume === 20129, 'a market under 25,000 contracts is hidden, with its volume and the floor (the ECB at 20,129)', vEcb);
ok(P.marketView({ ...ecb, volume: 25000 }, { start: '2026-12-17T13:15:00.000Z' }).shown === true && P.marketView({ ...ecb, volume: 24999 }, { start: '2026-12-17T13:15:00.000Z' }).shown === false, 'the floor: 25,000 contracts shown, 24,999 hidden');
ok(P.THIN_CONTRACTS === 25000 && /thin: \(m\.volume \|\| 0\) < 25_000/.test(fs.readFileSync('server/predictionMarkets.ts', 'utf8')), 'the floor is the one the election odds use');
const vWrong = P.marketView(fed[1], meetUS);
ok(!vWrong.shown && vWrong.reason === 'meeting' && /not on the bank’s next meeting in the calendar \(9 Dec 2026\)/.test(vWrong.why), 'a market on another meeting than the bank’s next one is not shown, and says why', vWrong);
const boj = P.kalshiDecisions(JSON.parse(fx('kalshi-KXCBDECISIONJAPAN.json')))[0];
const vBoj = P.marketView(boj, { start: '2026-12-18T03:00:00.000Z' });
ok(vBoj.shown && boj.meeting === 'Dec 17, 2026 meeting' && vBoj.meetingMatch.hours === 0.5, 'Kalshi’s “Dec 17” for the Bank of Japan is the 18 December meeting in Tokyo: matched by time, not by the date in its words', [boj.meeting, vBoj.meetingMatch]);
const vNo = P.marketView(dec, undefined);
ok(vNo.shown === true && vNo.meetingMatch === null, 'with no next meeting in the calendar a deep market is shown, with nothing claimed about the match', vNo);
ok(P.marketView(undefined, meetUS).reason === 'none', 'no market: nothing shown');

// ───────────────────────── The monitor, end to end ─────────────────────────
console.log('The monitor (fixtures through the network gate and the cache)');
const wd = JSON.parse(fs.readFileSync('scripts/fixtures/web/wikidata.json', 'utf8'));
W.applyBanks({ banks: W.parseBanks(wd.banks.results.bindings), heads: [] }, '2026-11-29T12:00:00Z');
await EC.buildCalendar().catch(() => undefined); // no calendar can be read offline: the checked lists stand
const m = await CB.monitor();
ok(m.banks.length === 14 && m.counts.hiking + m.counts.holding + m.counts.cutting + m.counts.nodata === 14, 'one row per BIS series, the euro area once', m.banks.map((b: any) => b.area));
const row = (a: string) => m.banks.find((b: any) => b.area === a);
ok(row('XM').iso3s.length === M.EURO_AREA.filter((i: string) => G.byIso3.has(i)).length && row('XM').place.id === 'igo:eu' && row('XM').place.name === 'Euro area', 'the euro area: its members, the EU as its place', row('XM').place);
ok(row('US').institution?.name === 'Federal Reserve System' && row('XM').institution?.name === 'European Central Bank' && row('GB').institution?.name === 'Bank of England', 'each bank links to its own profile through the knowledge web’s central_bank_of links', [row('US').institution, row('XM').institution]);
ok(row('US').rate.value === 3.875 && row('US').rate.date === '2026-11-24' && row('PH').rate.date === '2026-11-20', 'the rate and its date are the BIS’s latest reading');
ok(row('US').next?.id === 'cb:USA:2026-12-09' && row('JP').next?.id === 'cb:JPN:2026-12-18' && row('XM').next?.id === 'cb:XM:2026-12-17', 'next meetings come from the calendar’s hand-checked schedules', [row('US').next?.id, row('JP').next?.id, row('XM').next?.id]);
ok(!row('KR').next && /not in the terminal’s calendar/.test(row('KR').nextWhy), 'a bank the calendar has no schedule for says so', row('KR').nextWhy);
ok(row('CN').next?.id?.startsWith('usual:cn-lpr:2026-12-21'), 'China: the next LPR fixing, by the PBoC’s rule', row('CN').next?.id);
ok(row('US').market?.shown && row('GB').market?.shown && row('JP').market?.shown && !row('XM').market?.shown && row('XM').market?.reason === 'thin', 'bets shown for the Fed, the Bank of England and the Bank of Japan; the ECB’s thin market is hidden', ['US', 'GB', 'JP', 'XM'].map((a) => row(a).market?.shown));
ok(m.markets.shown === 3 && m.markets.hidden.length === 1 && m.markets.hidden[0].bank === 'European Central Bank' && m.markets.floor === 25000 && !m.banks.some((b: any) => b.market && !['US', 'GB', 'JP', 'XM'].includes(b.area)), 'the summary counts the markets shown and names the one hidden; no other bank gets bets', m.markets.hidden);
ok(m.markets.series.every((s: any) => s.fetchedAt) && /chance traders put on it/.test(m.markets.note), 'each series carries the time it was read; the note says what a price is', m.markets.series);
ok(row('RS').real.ok && row('RS').real.inflation.sourceId === 'bis-cpi', 'the real rate falls back to the BIS where the IMF is out of date (Serbia)');
ok(row('AR').state.cycle === 'nodata' && !row('AR').real.ok && row('AR').rate.stale, 'Argentina: no current cycle and no real rate');
ok(m.sources.latest.sourceId === 'bis-policy' && m.sources.imf.sourceId === 'imf-cpi' && m.sources.bis.sourceId === 'bis-cpi' && m.sources.daily.start === '2023-01-01' && m.sources.latest.fetchedAt, 'every source with its retrieval time', m.sources);
ok(/Inflation targets are not shown/.test(m.targets) && /2007–2018/.test(m.targets), 'inflation targets are left out, and the page says why');
const callsBefore = asked.get(URL_DAILY);
await CB.monitor();
ok(asked.get(URL_DAILY) === callsBefore && asked.get(URL_K('KXFEDDECISION')) === 1, 'a second look is served from the cache (no new requests)', [callsBefore, asked.get(URL_DAILY)]);

// ───────────────────────── One bank ─────────────────────────
console.log('One bank (the page’s selection and a central bank’s profile)');
ok(CB.resolveBank('country:GBR').area === 'GB' && CB.resolveBank('igo:eu').area === 'XM', 'a country is its own central bank; the EU is the euro area');
const deu = CB.resolveBank('country:DEU');
ok(deu.area === 'XM' && /Germany uses the euro/.test(deu.note), 'a euro member opens the ECB, and says why', deu);
const buba = CB.resolveBank('institution:wd-q153407');
ok(buba.area === 'XM' && /Deutsche Bundesbank is part of the Eurosystem/.test(buba.note) && buba.institution.name === 'Deutsche Bundesbank', 'a national central bank in the euro area opens the ECB’s figures, and says so', buba);
ok(CB.resolveBank('institution:wd-q8901').area === 'XM' && !CB.resolveBank('institution:wd-q8901').note, 'the ECB’s own profile is the euro area');
G.upsertEntity({ id: 'institution:test-regulator', type: 'institution', name: 'A securities regulator (built here)', depth: 'baseline' });
ok(CB.resolveBank('institution:test-regulator').notCentralBank === true && !G.getEntity('institution:wd-q1048106'), 'an institution with no central_bank_of link is not a central bank here; a regional Reserve Bank gets no entity of its own', CB.resolveBank('institution:test-regulator'));
ok(/not a country or a central bank/.test(CB.resolveBank('company:apple').error) && /Nothing in the terminal/.test(CB.resolveBank('country:ZZZ').error), 'other entities and unknown ids are refused in words');
const nga = await CB.centralBankFor('country:NGA');
ok(!nga.bank && /The BIS publishes no policy-rate series for Nigeria/.test(nga.note), 'a country without a BIS series is said to have none', nga.note);
const boe = await CB.centralBankFor('institution:wd-q160218');
ok(boe.bank?.area === 'GB' && boe.bank.market?.shown && boe.markets.series?.length === 4, 'a central bank’s own profile gets its row, its market and when the markets were read', boe.bank?.bank);

// ───────────────────────── Map layers ─────────────────────────
console.log('Map layers');
const cyc = await R.registeredLayer('rate-cycle', {});
ok(cyc.kind === 'categorical' && cyc.categories.map((c: any) => c.key).join() === 'hiking,holding,cutting,nodata' && cyc.categories.every((c: any) => /^[▲=▼–] /.test(c.label)), 'rate cycle: four categories, each with a mark and words', cyc.categories);
ok(cyc.values.USA === 'hiking' && cyc.values.TUR === 'cutting' && cyc.values.CHE === 'holding' && cyc.values.ARG === 'nodata' && cyc.values.DEU === 'hiking' && cyc.values.FRA === 'hiking', 'countries by their bank’s cycle; euro members share the ECB’s', cyc.values);
ok(/European Central Bank: ▲ hiking/.test(cyc.detail.DEU) && /\(euro area\)/.test(cyc.detail.DEU) && /Last move: \+25 bp on 17 Sep 2026/.test(cyc.detail.USA), 'each country’s tooltip has the words, the numbers and the last move', [cyc.detail.DEU, cyc.detail.USA]);
ok(cyc.sourceIds.join() === 'bis-policy' && cyc.fetchedAt && cyc.stale === false && /Retrieved 29 Nov 2026/.test(cyc.note) && /14 central banks/.test(cyc.note), 'source, retrieval time and the counts in the note', cyc.note);
const rr = await R.registeredLayer('real-rate', {});
ok(rr.kind === 'numeric' && rr.scale === 'diverging' && rr.unit === '%' && rr.values.USA.value === 0.175 && rr.values.USA.period === '2026-09', 'real rate: numeric, centred on zero, the inflation month as its period', rr.values.USA);
ok(rr.values.NZL.period === '2026-09' && /Q3 2026/.test(rr.detail.NZL), 'a quarterly figure sorts by its last month and is named as the quarter', [rr.values.NZL, rr.detail.NZL]);
ok(rr.values.DEU && /this member’s own/.test(rr.detail.DEU) && rr.values.DEU.value === Math.round((2.5 - Math.round(imf.DEU.latest.value * 10) / 10) * 1000) / 1000, 'euro members: the ECB’s rate minus the member’s own inflation', [rr.values.DEU, rr.detail.DEU]);
ok(!rr.values.ARG && /no real rate/.test(rr.detail.ARG), 'no real rate: left blank, with the reason in the tooltip', rr.detail.ARG);
ok(/terminal’s calculation/i.test(rr.label) && /Backward-looking/.test(rr.note) && rr.sourceIds.includes('imf-cpi'), 'labelled as the terminal’s calculation and backward-looking, with its sources', rr.label);
ok(await R.registeredLayer('rate-cycle:x', {}).then(() => false, (e: any) => /use rate-cycle/.test(e.message)), 'an unknown variant is refused in words');
const defC = L.LAYERS.find((l: any) => l.id === 'rate-cycle'); const defR = L.LAYERS.find((l: any) => l.id === 'real-rate');
ok(defC?.group === 'markets' && defR?.group === 'markets' && defR.color.kind === 'signed', 'both layers are in the map’s list (markets and rates)');
for (const dark of [false, true]) {
  const pal = L.palette(dark);
  const { colors, legend } = L.colorize(cyc, pal, 'quantile', defC, 'rate-cycle');
  const cols = ['hiking', 'holding', 'cutting'].map((k) => colors[{ hiking: 'USA', holding: 'CHE', cutting: 'TUR' }[k]!]);
  ok(new Set([...cols, pal.nodata]).size === 4 && legend.rows.some((r: any) => /Holding/.test(r.label)), `${dark ? 'dark' : 'light'}: hiking, holding, cutting and no data have four different colours, and the legend names them`, cols);
}
const leg = L.colorize(rr, L.palette(false), 'quantile', defR, 'real-rate').legend;
ok(/above inflation/.test(leg.hint) && leg.rows.length >= 3, 'the real-rate legend says what each side means', leg.hint);

// ───────────────────────── Staleness and slow markets ─────────────────────────
console.log('Staleness and a slow exchange');
for (const k of ['bis:policy:daily', 'bis:policy:latest']) await Cache._test.forget(k);
pinned += 13 * 3600_000; // past the six-hour lifetime and the six hours an expired copy is still served while it refreshes
served.delete(URL_DAILY); served.delete(URL_LATEST);
Cache.retryFailedNow();
const ms = await CB.monitor({ markets: false });
ok(ms.sources.daily.stale === true && ms.sources.latest.stale === true && ms.banks.length === 14, 'when the BIS does not answer, the last copy is served and marked stale', ms.sources.daily);
const cycStale = await R.registeredLayer('rate-cycle', {});
ok(cycStale.stale === true, 'the map layer says its copy is stale', cycStale.stale);
serveAll(); Cache.retryFailedNow();
for (const s of SERIES) await Cache._test.forget(`kalshi-cb:${s}`);
pinned += 3600_000; // past the markets’ 15 minutes
let release!: () => void; hold = new Promise<void>((r) => { release = r; });
CB.MARKET_WAIT.ms = 200;
// In the server the open request keeps the process running while the page waits; here a timer does
// (the wait is the scheduler's raceTimeout, whose timer does not hold a process open by itself).
const alive = setInterval(() => undefined, 50);
const slow = await CB.monitor();
clearInterval(alive);
ok(slow.markets.loading === true && slow.banks.every((b: any) => !b.market), 'a slow exchange does not hold the page: the bets say they are still loading', slow.markets);
release(); hold = null;
// The read under way goes on in the background: the remaining series are each read from the disk, one after
// another, before they are asked. Wait for it to land (a page asking now joins it), not for a time, which a busy
// disk can outlast; then a page with the short wait shows the copies it kept.
CB.MARKET_WAIT.ms = 30_000;
const alive2 = setInterval(() => undefined, 50);
const landed = await CB.monitor();
clearInterval(alive2);
CB.MARKET_WAIT.ms = 200;
const later = await CB.monitor();
ok(landed.markets.shown === 3 && later.markets.shown === 3, 'they appear once they land', [landed.markets.shown, later.markets.shown]);

// ───────────────────────── Routes ─────────────────────────
console.log('Routes');
const { default: express } = await import('express');
const app = express(); const api = express.Router();
CB.registerCentralBankRoutes(api, { start: false });
app.use('/api', api);
const srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const port = (srv.address() as any).port;
const get = async (p: string) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, body: await r.json() }; };
const r1 = await get('/api/cbank');
ok(r1.status === 200 && r1.body.banks.length === 14 && r1.body.rule && r1.body.counts, 'GET /api/cbank: every bank, the counts and the rule', r1.status);
ok(r1.body.refresh?.everyHours === 3 && /checks these sources by itself every 3 hours/.test(r1.body.refresh.rhythm) && !r1.body.refresh.nextAt, 'and how the terminal keeps it current (no next check while the job is not started)', r1.body.refresh);
const r2 = await get('/api/cbank/for/country%3ADEU');
ok(r2.status === 200 && r2.body.bank?.area === 'XM' && /uses the euro/.test(r2.body.note), 'GET /api/cbank/for/country:DEU: the ECB, with the reason', r2.body.note);
const r3 = await get('/api/cbank/for/institution%3Atest-regulator');
ok(r3.status === 200 && r3.body.notCentralBank === true, 'an institution that is not a central bank: answered, flagged (its profile shows nothing)', r3.body);
const r4 = await get('/api/cbank/for/country%3AZZZ'); const r5 = await get('/api/cbank/for/%3Cscript%3E');
ok(r4.status === 404 && r5.status === 400 && /entity id/.test(r5.body.error), 'unknown ids 404, malformed ones 400, in words', [r4, r5]);
srv.close();

// ───────────────────────── Keeping itself current ─────────────────────────
console.log('Keeping itself current (the background job, with no page request)');
const Ch = await imp('server/changes.ts');
const DB = await imp('server/db.ts');
const MW = await imp('server/marketWatch.ts');
const Live = await imp('server/live.ts');
const setNow = (iso: string) => { pinned = RealDate.parse(iso) - (RealDate.now() - startedReal); };
const after = (min: number) => { pinned += min * 60_000; };
const rateChanges = (): any[] => Ch.recentChanges({ kinds: ['rate'], limit: 500 });
const kvDel = (...keys: string[]) => { for (const k of keys) DB.run('DELETE FROM kv WHERE k = ?', k); };
const held = () => Ch.kvGet('cbank:rates', null);
const job = () => Ch.kvGet('cbank:job', {});
// A new week from the BIS (built here: the real files with rows added after 24 November).
const withRows = (csv: string, rows: string[]) => `${csv.trimEnd()}\n${rows.join('\n')}\n`;
const latestRow = (area: string, day: string, v: number) => fx('bis-cbpol-latest.csv').split('\n').filter((l) => l.startsWith(`D,${area},`)).at(-1)!
  .replace(/,\d{4}-\d{2}-\d{2},[^,]*,([^,]*),([^,]*),([^,]*)$/, `,${day},${v},$1,$2,$3`);
const fixtureNewest = Object.values(daily).map((x: any) => x.last.t).sort().at(-1);
serveAll(); Cache.retryFailedNow();
kvDel('cbank:rates', 'cbank:job', 'rates:last');

setNow('2026-11-30T12:00:00Z');
const j0 = await CB.cbankRefresh();
ok(j0.fresh === true && j0.recorded === 0 && /First reading of the moves: kept as the starting point/.test(j0.detail) && rateChanges().length === 0, 'the first run is the starting point: every source read, no move announced', j0.detail);
const h0 = held();
ok(Object.keys(h0.days).length === 14 && h0.days.US === '2026-11-24' && h0.first.US === '2024-01-01' && h0.steps.US.includes('2026-09-17:3.875') && Math.abs(Date.parse(h0.at) - Date.parse('2026-11-30T12:00:00Z')) < 60_000, 'it keeps how far each series reached, where it starts and its changes, with the time', h0.days);
ok(j0.newest === fixtureNewest && j0.fetchedAt && Date.parse(j0.fetchedAt) <= Date.now(), 'it reports the newest day the BIS itself carries and the oldest copy it used', [j0.newest, j0.fetchedAt]);
ok(/checked every 3 hours/.test(j0.detail) && /published about weekly, days behind the decisions/.test(j0.detail) && /monthly, checked once a day/.test(j0.detail) && /4 of 4 decision series read/.test(j0.detail), 'its detail states each source’s rhythm and what it read', j0.detail);
ok(CB.CBANK_JOB.id === 'cbank' && CB.CBANK_JOB.everyMs === 3 * 3600_000 && CB.CBANK_JOB.firstDelayMs === 45_000 && CB.CBANK_JOB.expectNewestDays === 21 && CB.CBANK_JOB.sourceIds.join() === 'bis-policy,imf-cpi,bis-cpi,kalshi-cb', 'the job as the scheduler will register it: id, every 3 hours, first after 45 s, its sources, newest expected within 21 days', CB.CBANK_JOB);

// Three hours on, the BIS has published a new week: the Fed +25 bp from 26 November (built here).
setNow('2026-11-30T15:00:00Z');
served.set(URL_DAILY, () => withRows(fx('bis-cbpol-daily.csv'), ['D,US,2026-11-25,3.875', 'D,US,2026-11-26,4.125', 'D,US,2026-11-27,4.125']));
served.set(URL_LATEST, () => withRows(fx('bis-cbpol-latest.csv'), [latestRow('US', '2026-11-25', 3.875), latestRow('US', '2026-11-26', 4.125), latestRow('US', '2026-11-27', 4.125)]));
const dailyAsked = asked.get(URL_DAILY) || 0;
const j1 = await CB.cbankRefresh();
const c1 = rateChanges();
ok(j1.fresh && j1.recorded === 1 && c1.length === 1 && (asked.get(URL_DAILY) || 0) === dailyAsked + 1, 'with no page request, the next run downloads the new week itself and records the move', [j1.recorded, j1.detail]);
const mv1 = c1[0];
ok(mv1?.key === 'rate:USA:2026-11-26:4.125' && mv1.grp === 'rate:USA:2026-11-26' && mv1.at === '2026-11-26T12:00:00Z', 'keyed and dated by the day the new rate applies (before the last check: the BIS publishes days late), the key an official same-day reading uses', mv1);
ok(mv1?.kind === 'rate' && mv1.sourceId === 'bis-policy' && mv1.quality === 'official' && mv1.importance === 9 && mv1.entityIds.includes('country:USA') && mv1.entityIds.includes(row('US').institution.id) && /BIS%2CWS_CBPOL%2C1\.0\/D\.US$/.test(mv1.url), 'its kind, source, quality and importance, the country and the bank’s own profile, the BIS’s page', mv1);
ok(/US Federal Reserve System raised its policy rate by 25 bp to 4\.125%/.test(mv1?.title) && /From 3\.875% to 4\.125%/.test(mv1?.detail) && /mid-point of the federal reserve target rate/i.test(mv1?.detail) && !/Found late/.test(mv1?.detail), 'in words, with both rates and what the rate is; not marked late (found within hours of publication)', [mv1?.title, mv1?.detail]);
ok(j1.newest === '2026-11-27' && j1.changed === true, 'the newest day moves with the data; open pages are told', [j1.newest, j1.changed]);
const m1 = await CB.monitor({ markets: false });
ok(m1.banks.find((b: any) => b.area === 'US').state.lastMove.date === '2026-11-26', 'the page shows the new move from the same copy');

// Three hours later the BIS has released nothing new: its own release query (updatedAfter, the real
// 404 "No data" answer) says so, and nothing is downloaded.
const RELEASE = (since: string) => `https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?format=csv&updatedAfter=${encodeURIComponent(since)}&detail=serieskeysonly`;
const NO_DATA = { status: 404, body: '<?xml version="1.0" ?>\n<message:Error xmlns:message="http://www.sdmx.org/resources/sdmxml/schemas/v2_1/message"><message:ErrorMessage code="100"><com:Text>No data for data query against the dataflow: BIS:WS_CBPOL(1.0)</com:Text></message:ErrorMessage></message:Error>' };
const heldAt = (await M.policyRateDaily()).fetchedAt;
const askedFrom = new Date(Date.parse(heldAt) - 3600_000).toISOString(); // an hour before the copy, for clocks that differ
served.set(RELEASE(askedFrom), () => NO_DATA);
setNow('2026-11-30T18:00:00Z');
const dailyAsked2 = asked.get(URL_DAILY) || 0;
const j2 = await CB.cbankRefresh();
ok(j2.fresh && j2.recorded === 0 && rateChanges().length === 1 && j2.changed === false, 'three hours later the same data records nothing again and tells no page', [j2.recorded, j2.changed]);
const d2 = await M.policyRateDaily();
ok((asked.get(RELEASE(askedFrom)) || 0) >= 1 && (asked.get(URL_DAILY) || 0) === dailyAsked2 && /no new release since the copy held/.test(j2.detail) && Math.abs(Date.parse(d2.fetchedAt) - Date.now()) < 60_000 && d2.data.series.US.last.t === '2026-11-27', 'with no new release the job asks the BIS from an hour before its copy (a 450-byte answer) and downloads nothing; the copy counts as checked now, figures unchanged', [asked.get(RELEASE(askedFrom)), j2.detail]);
// The inflation copies (read once a day) are six hours old now; the round's own reads (the BIS's, Kalshi's)
// are not: the round is dated by its own reads, so the Data page does not call it "did not refresh".
const imfAt2 = (await M.imfCpi()).fetchedAt;
const notRefreshed2 = Date.now() - Date.parse(j2.fetchedAt) > CB.CBANK_JOB.everyMs + 10 * 60_000; // the scheduler's rule
ok(Date.now() - Date.parse(imfAt2) > 5 * 3600_000 && Date.now() - Date.parse(j2.fetchedAt) < 60_000 && !notRefreshed2, 'inflation copies six hours old (due once a day) do not date the round: its retrieval time is its own reads’, so it is not flagged “did not refresh”', [imfAt2, j2.fetchedAt]);
// A restart: the next round with the same figures is no new information (the fingerprint is kept).
CB._test.forgetSig();
const jr = await CB.cbankRefresh();
ok(jr.recorded === 0 && jr.changed === false && typeof Ch.kvGet(CB._test.SIG_KV, null) === 'string', 'after a restart, a round with the same figures is not new information (their fingerprint is kept in cbank:sig), so “last new information” stays where it was', [jr.changed, jr.detail]);
// A week after the last full download, the series is downloaded whatever the release check says.
const dlWas = Ch.kvGet('downloaded:bis:policy:daily', null);
Ch.kvSet('downloaded:bis:policy:daily', new Date(Date.now() - 8 * 86400_000).toISOString());
after(180); served.set(RELEASE(new Date(Date.parse(d2.fetchedAt) - 3600_000).toISOString()), () => NO_DATA);
const dailyAsked3 = asked.get(URL_DAILY) || 0;
const jw = await CB.cbankRefresh();
ok(jw.fresh && (asked.get(URL_DAILY) || 0) === dailyAsked3 + 1 && Date.parse(Ch.kvGet('downloaded:bis:policy:daily', null)) > Date.parse(dlWas), 'a week after its last full download the series is downloaded anyway, in case the release check misses one', [asked.get(URL_DAILY), dailyAsked3]);
const released = (await import(pathToFileURL(path.resolve('server/markets.ts')).href)).sdmxReleasedSince;
served.set('https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?format=csv&updatedAfter=x&detail=serieskeysonly', () => 'FREQ,REF_AREA\nD,AU\nD,US\n');
served.set('https://api.imf.org/x?a=1&updatedAfter=x&detail=serieskeysonly', () => '');
ok(await released('https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?format=csv', 'x') === true && await released('https://api.imf.org/x?a=1', 'x') === false && await released('https://stats.bis.org/api/v1/data/WS_CBPOL/D./all?format=csv', askedFrom) === false, 'a release check: series keys mean a release; the BIS’s 404 “No data” and the IMF’s empty answer mean none');

const mwRecorded = await MW.checkPolicyRates();
ok(mwRecorded === 0 && rateChanges().length === 1 && Ch.kvGet('rates:last', null)?.USA?.value === 4.125 && (DB.all("SELECT k FROM kv WHERE k LIKE 'rates:hist:%'") as any[]).length === 0, 'the market watch no longer records the move itself (no second change for it); it keeps the BIS’s latest readings (rates:last) and no history nothing reads (rates:hist)', Ch.kvGet('rates:last', null)?.USA);

// Updating from the market watch's readings: the first run carries on from rates:last (no baseline).
kvDel('cbank:rates');
ok(CB._test.seenFromWatch()?.days?.US === '2026-11-27' && CB._test.seenFromWatch()?.days?.XM === '2026-11-24', 'the market watch’s last readings give each area’s day (ISO3 and XM become the BIS’s codes)', CB._test.seenFromWatch()?.days);
after(3);
const j3 = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(j3.fresh && j3.recorded === 0 && !/First reading/.test(j3.detail) && held().steps?.US?.includes('2026-11-26:4.125'), 'a terminal updated from the market watch carries on from its readings: nothing re-announced, nothing skipped', j3.detail);

// After 59 days off: the copy held is from 2 October; the BIS has published four moves since (real ones).
const cutAll = (series: any, day: string) => Object.fromEntries(Object.entries(series).map(([a, x]: [string, any]) => [a, cut(x, day < x.last.t ? day : x.last.t)]));
kvDel('cbank:rates');
CB.recordRateMoves(cutAll(daily, '2026-10-02'), {}, Date.parse('2026-10-02T12:00:00Z'));
serveAll(); P.CAPS.moves = 2;
after(3);
const before5 = rateChanges().length;
const j5 = await CB.cbankRefresh({ maxAgeSec: 60 });
const new5 = rateChanges().slice(0, rateChanges().length - before5);
const lateOnes = new5.filter((c: any) => /^rate:(SRB|GBR):2026/.test(c.key));
ok(j5.fresh && j5.recorded === 3 && new5.length === 3 && /4 new moves, found late \(2 older ones in one summary\)/.test(j5.detail), 'after 59 days off the first run catches up: the two newest moves one by one, the older two in one change (the cap lowered to 2 here)', j5.detail);
ok(lateOnes.length === 2 && lateOnes.every((c: any) => /Found late: the terminal had not read the BIS’s daily policy rates since 2 Oct 2026/.test(c.detail)) && lateOnes.find((c: any) => c.key.startsWith('rate:GBR')).importance === 8 && lateOnes.find((c: any) => c.key.startsWith('rate:SRB')).at === '2026-11-12T12:00:00Z', 'each is marked found late, since when, one point less important, with its own day', lateOnes.map((c: any) => [c.key, c.importance]));
const sum5 = new5.find((c: any) => c.key.startsWith('rate:more:'));
ok(sum5 && /^2 more policy-rate moves, on 23 Oct 2026$/.test(sum5.title) && sum5.importance === 5 && sum5.at === '2026-10-23T12:00:00Z' && sum5.entityIds.includes('country:TUR') && sum5.entityIds.includes('country:PHL') && /cut by 100 bp to 36\.00%/.test(sum5.detail), 'the rest are one change that names each move', sum5);
after(3);
const j6 = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(j6.recorded === 0 && rateChanges().length === before5 + 3, 'the catch-up happens exactly once', j6.detail);
P.CAPS.moves = 20;

// A correction: the BIS re-dates Türkiye's cut from 23 to 22 October (built here).
const revised = fx('bis-cbpol-daily.csv').replace('D,TR,2026-10-22,37', 'D,TR,2026-10-22,36');
served.set(URL_DAILY, () => revised);
after(3);
const j7 = await CB.cbankRefresh({ maxAgeSec: 60 });
const rev = rateChanges().filter((c: any) => /^rate:TUR:revised:/.test(c.key));
ok(j7.recorded === 1 && rev.length === 1 && /Changes now listed: 22 Oct 2026, −100 bp to 36\.00%/.test(rev[0].detail) && /No longer listed: 23 Oct 2026, to 36\.00%/.test(rev[0].detail), 'a change to days the BIS had already published is one correction, saying what is now listed and what no longer is', rev[0]?.detail);
ok(rev[0]?.importance === 6 && rev[0].at === '2026-10-23T12:00:00Z' && rev[0].entityIds.includes('country:TUR') && /revised .*past policy rates/.test(rev[0].title) && /1 bank with past figures revised/.test(j7.detail), 'with its importance, the latest day concerned and the country', rev[0]);
after(3);
ok((await CB.cbankRefresh({ maxAgeSec: 60 })).recorded === 0, 'the same correction is not recorded twice');
const revised2 = revised.replace('D,GB,2026-11-04,3.75', 'D,GB,2026-11-04,4').replace('D,RS,2026-11-11,5.75', 'D,RS,2026-11-11,6');
served.set(URL_DAILY, () => revised2); P.CAPS.revisions = 1;
after(3);
const j8 = await CB.cbankRefresh({ maxAgeSec: 60 });
const revMore = rateChanges().find((c: any) => c.key.startsWith('rate:revised:more:'));
ok(j8.recorded === 2 && rateChanges().some((c: any) => /^rate:SRB:revised:/.test(c.key)) && revMore && /1 more central bank$/.test(revMore.title) && /Bank of England|United Kingdom/.test(revMore.detail), 'corrections beyond the cap are one change (the cap lowered to 1 here: Serbia alone, the Bank of England summarised)', [j8.detail, revMore?.title]);
P.CAPS.revisions = 5;
const bisNow = revised2;

// A failing or empty source: the last good copy stays, labelled stale, and the job tries again soon.
const goodAt = (await M.policyRateDaily()).fetchedAt;
served.set(URL_DAILY, () => 'FREQ,REF_AREA,TIME_PERIOD,OBS_VALUE\nD,US,2026-11-24,3.875\nD,GB,2026-11-23,4\nD,JP,2026-11-24,1.25\n');
after(3); Cache.retryFailedNow();
const nBefore = rateChanges().length; const okBefore = job().lastSuccessAt;
Live.flush();
const jf = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(!jf.fresh && /Not current: .*BIS daily policy rates: The BIS answer held 3 policy-rate series: too few to be the whole set \(about 40\), so it is not used; the copy read/.test(jf.detail) && /Moves not checked/.test(jf.detail) && rateChanges().length === nBefore, 'an implausibly short BIS answer (3 series) is a failure: the run is not fresh, and no move is read from it', jf.detail);
ok(jf.changed === false && (Live.flush()?.sources || []).includes('cbank'), 'a failure is not new information (changed: false), but open pages are told, so they label the copy they show', [jf.changed]);
const mf = await CB.monitor({ markets: false });
ok(mf.sources.daily.stale === true && mf.sources.daily.fetchedAt === goodAt && /too few/.test(mf.sources.daily.failure) && mf.banks.length === 14, 'the last good copy stays in use, labelled stale with its retrieval time and why (the page reads it too)', mf.sources.daily);
ok(job().failures === 1 && job().fresh === false && job().lastSuccessAt === okBefore && /BIS daily policy rates/.test(job().error), 'the job’s state counts the failure and keeps its last success', job());
served.set(URL_DAILY, () => bisNow);
served.set(URL_K('KXFEDDECISION'), () => '{"events":[],"cursor":""}');
served.set(URL_K('KXCBDECISIONENGLAND'), () => '{"events":[],"cursor":""}');
served.set(URL_K('KXCBDECISIONJAPAN'), () => '{"error":{"code":"internal_error"}}');
after(3); Cache.retryFailedNow();
const jk = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(!jk.fresh && /Kalshi KXFEDDECISION: Kalshi listed no open market .*a year ahead/.test(jk.detail) && /Kalshi KXCBDECISIONJAPAN: .*held no list of events/.test(jk.detail) && !/Kalshi KXCBDECISIONENGLAND:/.test(jk.detail), 'an empty answer for the Fed (listed a year ahead) and an answer with no list of events are failures; an empty list for the Bank of England is a true answer', jk.detail);
const mk = await CB.monitor();
const mkRow = (a: string) => mk.banks.find((b: any) => b.area === a);
ok(mkRow('US').market?.shown && mk.markets.series.find((x: any) => x.area === 'US').stale === true && mkRow('JP').market?.shown, 'the Fed’s and the Bank of Japan’s last good markets stay, labelled stale', mk.markets.series);
ok(mkRow('GB').market?.shown === false && mkRow('GB').market.reason === 'none' && /Kalshi lists no open market/.test(mkRow('GB').market.why), 'the Bank of England between meetings: no market, said plainly', mkRow('GB').market);
for (const x of SERIES) served.set(URL_K(x), () => fx(`kalshi-${x}.json`));
after(3); Cache.retryFailedNow();
const jb = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(jb.fresh && job().failures === 0 && job().fresh === true && job().lastSuccessAt > okBefore, 'when every source answers again the run is fresh and the failures are cleared', jb.detail);
// A source that answers but stops updating: the newest day stays where the data left it, whatever the clock.
setNow('2026-11-30T23:40:00Z');
const jz = await CB.cbankRefresh({ maxAgeSec: 60 });
ok(jz.newest === fixtureNewest && P.daysBetween(jz.newest, '2026-12-22') > CB.CBANK_JOB.expectNewestDays, 'newest is the BIS’s own newest day, so a source that stops updating is flagged frozen by the scheduler (newest more than 21 days old)', jz.newest);

// ───────────────────────── Sources and the function ─────────────────────────
console.log('Sources and the CBANK function');
const ids = new Set(C.SOURCES.map((s: any) => s.id));
ok(['bis-policy', 'imf-cpi', 'bis-cpi', 'kalshi-cb'].every((id) => ids.has(id) && C.SOURCES.find((s: any) => s.id === id).license), 'every source the monitor cites is registered with its terms', [...ids].filter((i) => /cpi|kalshi|bis/.test(i as string)));
ok(/not forecasts/.test(C.SOURCES.find((s: any) => s.id === 'kalshi-cb').license), 'the market source says prices are bets, not forecasts');
const fn = F.fnByCode('CBANK');
ok(fn && fn.group === 'Economy' && fn.page === '/cbank' && fn.need === 'optional' && fn.entity.param === 'bank' && fn.on.join() === 'country,institution', 'CBANK is in the registry as the brief gives it', fn);
ok(fn.examples.join() === 'CBANK,GBR CBANK' && fn.examples.every((ex: string) => F.parseCommand(ex).fn === fn), 'its examples parse to it');
const loc = (url: string) => { const u = new URL(url, 'http://x'); return { pathname: u.pathname, search: u.search, hash: u.hash }; };
const u1 = F.commandUrl(fn, []); const u2 = F.commandUrl(fn, [{ id: 'country:GBR', type: 'country', name: 'United Kingdom', iso3: 'GBR' }]); const u3 = F.commandUrl(fn, [{ id: 'institution:wd-q160218', type: 'institution', name: 'Bank of England' }]);
ok(u1.url === '/cbank' && u2.url === '/cbank?bank=country%3AGBR' && u3.url === '/cbank?bank=institution%3Awd-q160218', 'CBANK alone, with a country, with a central bank', [u1, u2, u3]);
ok(F.fnAt(loc(u2.url)).fn === fn && F.fnAt(loc(u2.url)).entityId === 'country:GBR' && F.fnAt(loc(u1.url)).fn === fn, 'the address reads back as CBANK and its entity');
ok(/does not apply/.test(F.commandUrl(fn, [{ id: 'company:apple', type: 'company', name: 'Apple Inc.' }]).error), 'CBANK on a company says it does not apply');
ok(!G.byIso3.has('CBANK') && (fs.readFileSync('shared/functions.ts', 'utf8').match(/code: 'CBANK'/g) || []).length === 1, 'the code is used once and is no country code');

// ───────────────────────── Windows that move with the calendar ─────────────────────────
console.log('Windows that move with the calendar');
const URL_IMF_DEC = URL_IMF.replace('startPeriod=2025-10', 'startPeriod=2025-11');
setNow('2026-12-01T09:00:00Z'); Cache.retryFailedNow();
const imfOld = await M.imfCpi();
ok(imfOld.stale === true && imfOld.data.start === '2025-10' && asked.get(URL_IMF_DEC) === 1, 'on 1 December the IMF window moves (13 months from November 2025); while the new one cannot be downloaded, the last copy stays in use, labelled stale', [imfOld.stale, imfOld.data.start]);
pinned += 30_000;
ok((await M.imfCpi()).stale === true && asked.get(URL_IMF_DEC) === 1, 'it is not asked for again within the minute');
served.set(URL_IMF_DEC, () => fx('imf-cpi.csv'));
pinned += 60_000;
const imfNew = await M.imfCpi();
ok(imfNew.stale === false && imfNew.data.start === '2025-11', 'once it answers, the new window replaces the old', imfNew.data.start);
const URL_DAILY_2027 = URL_DAILY.replace('startPeriod=2023-01-01', 'startPeriod=2024-01-01');
setNow('2027-01-04T09:00:00Z'); Cache.retryFailedNow();
const dOld = await M.policyRateDaily();
ok(dOld.stale === true && dOld.data.start === '2023-01-01' && asked.get(URL_DAILY_2027) === 1, 'in a new year the daily series starts a year later; until it downloads, the last copy stays, labelled stale', [dOld.stale, dOld.data.start]);
served.set(URL_DAILY_2027, () => bisNow);
pinned += 61_000;
ok((await M.policyRateDaily()).data.start === '2024-01-01', 'then the new window is used');
// When the window moves, the days the copy held before the new start are not corrections (built here:
// the copy held starts in January 2024, the next one a year later).
const from2025 = bisNow.split('\n').filter((l) => !/^D,[A-Z]{2},2024-/.test(l)).join('\n');
const nWindow = rateChanges().length;
const wm = CB.recordRateMoves(M.parseBisDaily(from2025), {}, Date.now());
ok(wm.found === 0 && wm.revised === 0 && wm.recorded === 0 && rateChanges().length === nWindow && held().first.US >= '2025-01-01' && !held().steps.US.some((k: string) => k < '2025'), 'a window that moves a year on reports no correction for the days it no longer covers, and the job keeps the new start', wm);
// Many moves found at once (built here: the copy held ends in June 2024, the cap lowered to 2): the
// summary names as many as fit and says how many more, cut after a whole move, never mid-word (the
// change feed keeps 1,000 characters of a detail).
const keepHeld = held();
kvDel('cbank:rates');
CB.recordRateMoves(cutAll(daily, '2024-06-01'), {}, Date.parse('2024-06-01T12:00:00Z'));
P.CAPS.moves = 2;
const nLong = rateChanges().length;
const lr = CB.recordRateMoves(daily, {}, Date.now());
P.CAPS.moves = 20;
const sumLong = rateChanges().slice(0, rateChanges().length - nLong).find((c: any) => c.key.startsWith('rate:more:'));
ok(lr.summarised > 20 && !!sumLong && sumLong.detail.length <= 1000 && /; and \d+ more\. Each took effect/.test(sumLong.detail) && /Importance 5: older moves, summarised\.$/.test(sumLong.detail), 'a long list in one change is cut after a whole move and says how many more, so the feed keeps it whole', [lr.summarised, sumLong?.detail?.length, sumLong?.detail?.slice(-160)]);
ok(CB.fitList(['a', 'bb', 'cc'], 100) === 'a; bb; cc' && CB.fitList(['aaaa', 'bbbb', 'cccc'], 8) === 'aaaa; and 2 more' && CB.fitList(['a very long first item'], 3) === 'a very long first item', 'the list is cut between items, keeps at least one, and counts the rest');
Ch.kvSet('cbank:rates', keepHeld);

// ───────────────────────── A market that settles gives way to the next ─────────────────────────
console.log('A settled market gives way to the next, with nobody acting');
// Late on 27 January 2027 the Fed's January market settles at 19:00 UTC. The job asks to run again
// about 15 minutes after; by then Kalshi lists the March meeting (built here from the January event).
for (const u of [URL_IMF, URL_BISCPI]) served.set(u.replace('startPeriod=2025-10', 'startPeriod=2025-12'), () => fx(u === URL_IMF ? 'imf-cpi.csv' : 'bis-cpi.csv'));
served.set(URL_DAILY_2027, () => bisNow);
for (const x of SERIES) served.set(URL_K(x), () => fx(`kalshi-${x}.json`));
setNow('2027-01-27T17:30:00Z'); Cache.retryFailedNow();
const js1 = await CB.cbankRefresh();
const jan = (await CB.monitor()).banks.find((b: any) => b.area === 'US');
ok(js1.fresh && jan.market?.shown && jan.market.market.event === 'KXFEDDECISION-27JAN' && jan.next?.id === 'cb:USA:2027-01-27' && Math.abs(js1.nextInMs - (105 * 60_000)) < 60_000, 'before the decision: the January market, on the January meeting; the job asks to run again 15 minutes after it settles (19:15 UTC)', [js1.nextInMs, jan.market?.market?.event]);
const fedJson = JSON.parse(fx('kalshi-KXFEDDECISION.json'));
const janEv = fedJson.events.find((e: any) => e.event_ticker === 'KXFEDDECISION-27JAN');
const marEv = { ...janEv, event_ticker: 'KXFEDDECISION-27MAR', title: 'Fed decision in Mar 2027?', sub_title: 'On Mar 17, 2027', strike_date: '2027-03-17T18:00:00Z',
  markets: janEv.markets.map((m: any) => ({ ...m, ticker: String(m.ticker).replace('27JAN', '27MAR'), close_time: '2027-03-17T17:59:00Z', expected_expiration_time: '2027-03-17T18:05:00Z', volume_fp: '30000.00' })) };
served.set(URL_K('KXFEDDECISION'), () => JSON.stringify({ events: [marEv], cursor: '' }));
const fedAsked = asked.get(URL_K('KXFEDDECISION')) || 0;
setNow(new Date(Date.parse('2027-01-27T17:30:00Z') + js1.nextInMs).toISOString());
const js2 = await CB.cbankRefresh();
const fedAskedJob = asked.get(URL_K('KXFEDDECISION')) || 0;
const mar = (await CB.monitor()).banks.find((b: any) => b.area === 'US');
ok(js2.fresh && fedAskedJob === fedAsked + 1 && (asked.get(URL_K('KXFEDDECISION')) || 0) === fedAskedJob && mar.market?.shown && mar.market.market.event === 'KXFEDDECISION-27MAR' && mar.next?.id === 'cb:USA:2027-03-17' && mar.market.meetingMatch?.hours === 0, 'the run it asked for reads Kalshi again by itself: the March market takes the January one’s place, on the calendar’s next meeting (the page then reads the copy, asking nothing)', [mar.market?.market?.event, mar.next?.id, fedAskedJob - fedAsked]);

// ───────────────────────── It runs by itself, on the scheduler ─────────────────────────
console.log('The job runs by itself, on the scheduler');
const H = 3600_000;
const src = fs.readFileSync('server/centralBanks.ts', 'utf8');
ok(!/\bset(Interval|Timeout)\s*\(/.test(src) && /registerJob\(\{\s*\.\.\.CBANK_JOB,/.test(src) && /raceTimeout\(p, MARKET_WAIT\.ms/.test(src), 'no timer of its own: the job is registered with the scheduler, and the page’s wait for a slow exchange is the scheduler’s raceTimeout');
ok(/^registerOnView\(CBANK_ON_VIEW\);/m.test(fs.readFileSync('server/index.ts', 'utf8')), 'the server declares Kalshi’s prices as read on view too (an open page re-reads them), so the Data page lists them');
const SC = await imp('server/schedule.ts');
SC._test.reset();
// The exchange fails for the Bank of Japan's series: the scheduler has to book the retries.
served.set(URL_K('KXCBDECISIONJAPAN'), () => ({ status: 500, body: '{"error":{"code":"internal_error"}}' }));
after(30); Cache.retryFailedNow();
const ranBefore = CB.cbankStatus().lastRunAt;
const tStart = Date.now(); SC._test.pin(tStart); // the scheduler's clock, moved with this file's clock below
CB.startCentralBanks(); SC._test.only(['cbank']); SC.startScheduler();
// Move both clocks and tick; a round with every answer at hand can end before the tick returns, so
// what ran is read from the job's count of runs.
const step = async (ms: number, monoMs?: number) => { pinned += ms; await SC._test.tick(Date.now(), monoMs === undefined ? undefined : SC._test.mono() + monoMs); await SC._test.idle(); return SC.jobStatus('cbank'); };
const st0 = SC.jobStatus('cbank');
ok(st0 && st0.label === CB.CBANK_JOB.label && st0.group === 'markets' && st0.everyMs === 3 * H && st0.sourceIds.join() === 'bis-policy,imf-cpi,bis-cpi,kalshi-cb' && st0.expectNewestDays === 21 && st0.rhythm === CB.CBANK_JOB.rhythm, 'started, it is a job of the scheduler: every 3 hours, its sources and their rhythm, newest data expected within 21 days', st0);
ok(st0?.nextAt === new Date(tStart + 45_000).toISOString() && st0.nextKind === 'start' && CB._test.refreshView().nextAt === st0.nextAt, 'its first run is planned 45 seconds on, and the page’s next check is the scheduler’s', [st0?.nextAt, CB._test.refreshView().nextAt]);
ok((await step(30_000)).runs === 0 && CB.cbankStatus().lastRunAt === ranBefore, 'nothing runs before it is due');
const s1 = await step(15_000); const k1 = CB.cbankStatus();
ok(s1.runs === 1 && s1.lastReason === 'start' && k1.lastRunAt !== ranBefore && Math.abs(Date.parse(k1.lastRunAt) - Date.parse(s1.lastRunAt)) < 5000, 'with nobody calling anything, the scheduler runs it when it is due', [s1.runs, s1.lastReason]);
ok(s1.lastOutcome === 'stale' && s1.state === 'stale copy' && /Kalshi KXCBDECISIONJAPAN/.test(s1.detail || '') && k1.fresh === false && /KXCBDECISIONJAPAN/.test(k1.error || '') && !!s1.newest && !!s1.fetchedAt, 'a round with a source failing is not fresh: the Data page shows why, with the newest data and the oldest copy used', [s1.lastOutcome, s1.state, s1.newest, s1.fetchedAt]);
ok(s1.nextKind === 'retry' && Date.parse(s1.nextAt) - Date.parse(s1.lastRunAt) === 5 * 60_000 && CB._test.refreshView().nextAt === s1.nextAt, 'the scheduler tries it again 5 minutes on, and the page says when', [s1.nextKind, s1.nextAt]);
const s2 = await step(5 * 60_000);
ok(s2.runs === 2 && s2.lastReason === 'retry' && s2.nextKind === 'retry' && Date.parse(s2.nextAt) - Date.parse(s2.lastRunAt) === 15 * 60_000, 'still failing then: again after 15 minutes (then 45, then every 45 minutes until a round reads every source)', [s2.lastReason, s2.nextKind, s2.nextAt]);
served.set(URL_K('KXCBDECISIONJAPAN'), () => fx('kalshi-KXCBDECISIONJAPAN.json'));
const s3 = await step(15 * 60_000);
ok(s3.runs === 3 && s3.lastOutcome === 'fresh' && s3.lastFreshAt === s3.lastRunAt && CB.cbankStatus().fresh === true && CB.cbankStatus().failures === 0, 'once every source answers the round is fresh, on the Data page and on the page', [s3.runs, s3.lastOutcome, CB.cbankStatus().fresh]);
ok(s3.state === 'frozen' && s3.frozenSince === s3.lastRunAt && s3.newest === fixtureNewest, 'on this clock (January 2027) the fixtures’ newest day (November 2026) is over 21 days old: the Data page flags the source as frozen', [s3.state, s3.newest]);
ok(s3.nextKind === 'regular' && Date.parse(s3.nextAt) - Date.parse(s3.lastRunAt) === 3 * H && CB._test.refreshView().nextAt === s3.nextAt, 'and the next round is 3 hours on (no market settles before then)', [s3.nextKind, s3.nextAt]);
// The computer sleeps for 30 hours: the round that fell due meanwhile runs once on waking, as a catch-up.
const runsAwake = s3.runs;
const s4 = await step(30 * H, 60_000); const g4 = SC.gaps()[0];
ok(s4.runs === runsAwake + 1 && s4.lastReason === 'catch-up' && g4?.kind === 'asleep' && g4.due.join() === 'cbank' && !!g4.caughtUpAt, 'after 30 hours asleep the scheduler records the gap and runs the round that fell due, as a catch-up', [s4.runs, s4.lastReason, g4]);
ok((await step(60_000)).runs === runsAwake + 1, 'once');
// A market that settles before the next regular round (built here: two hours after it): the round asks
// to run again 15 minutes after it settles, and the scheduler books that run, sooner than 3 hours on.
const due5 = Date.parse(SC.jobStatus('cbank').nextAt); const settleAt = due5 + 2 * H;
const soonEv = { ...marEv, event_ticker: 'KXFEDDECISION-SOON', strike_date: new Date(settleAt).toISOString(),
  markets: marEv.markets.map((m: any) => ({ ...m, ticker: String(m.ticker).replace('27MAR', 'SOON'), close_time: new Date(settleAt - 60_000).toISOString(), expected_expiration_time: new Date(settleAt + 5 * 60_000).toISOString() })) };
served.set(URL_K('KXFEDDECISION'), () => JSON.stringify({ events: [soonEv, marEv], cursor: '' }));
const s5 = await step(due5 - Date.now());
ok(s5.runs === runsAwake + 2 && s5.lastOutcome === 'fresh' && s5.nextKind === 'regular' && Math.abs(Date.parse(s5.nextAt) - (settleAt + 15 * 60_000)) < 5000 && Date.parse(s5.nextAt) - Date.parse(s5.lastRunAt) < 3 * H && CB._test.refreshView().nextAt === s5.nextAt, 'a market that settles before the next round: the scheduler books the run the job asks for, 15 minutes after it settles, not 3 hours on (the page says when)', [s5.runs - runsAwake, s5.lastOutcome, s5.nextKind, s5.nextAt, new Date(settleAt + 15 * 60_000).toISOString()]);
const fedAsked5 = asked.get(URL_K('KXFEDDECISION')) || 0;
const s6 = await step(Date.parse(s5.nextAt) - Date.now());
ok(s6.runs === s5.runs + 1 && s6.lastReason === 'regular' && (asked.get(URL_K('KXFEDDECISION')) || 0) === fedAsked5 + 1, 'and makes that run by itself, reading Kalshi again', [s6.runs - s5.runs, s6.lastReason]);
const imfAt6 = (await M.imfCpi()).fetchedAt;
ok(s6.lastOutcome === 'fresh' && s6.notRefreshed === false && Date.parse(s6.lastRunAt) - Date.parse(imfAt6) > 3 * H + 10 * 60_000 && Date.parse(s6.fetchedAt) > Date.parse(imfAt6) && Date.parse(s6.lastRunAt) - Date.parse(s6.fetchedAt) <= 3 * H, 'on the Data page that round is not “did not refresh”: its inflation copies are over 3 hours old but due only once a day, and the round is dated by its own reads (none older than its interval)', [s6.notRefreshed, s6.fetchedAt, imfAt6, s6.lastRunAt]);
SC._test.reset();

console.log(failures ? `\n${failures} check(s) failed` : '\nAll central-bank checks passed');
process.exit(failures ? 1 : 0);
