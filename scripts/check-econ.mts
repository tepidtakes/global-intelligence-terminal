// Offline checks for the economic & IGO calendar: time zones and rules; the release calendars read by
// their own jobs (BLS, BEA, Census, Eurostat, ONS, Statistics Japan, Statistics Canada, NBS, the
// European Parliament, the World Bank), each from a fixture saved from the live page on 2026-12-01;
// months a calendar does not cover yet, placed by usual timing and labelled; results from FRED,
// Eurostat, the ONS, Statistics Canada and the BIS (on the day a decision took effect, corrected when
// later data disagree); a fresh database filled in silently; catching up after the terminal was off;
// reminders (elections included); calendars that stopped being extended shown as frozen.
// No network: every request is answered from scripts/fixtures/calendar or fails loudly. The clock is
// pinned and moved by the checks; jobs run through the scheduler's pinned clock or their run function.
// (Alerts, sanctions and tariffs, budgets and reserves, and the trade explorer have their own suites.)
// Run: npm run check:econ
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

// A pinned clock that keeps running, moved by the checks.
const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-12-01T06:00:00Z');
// Moving the clock back also resets the network gate, which spaces requests by the clock.
let onClockBack = () => {};
const setClock = (iso: string) => { const was = pinned + (RealDate.now() - startedReal); pinned = RealDate.parse(iso) - (RealDate.now() - startedReal); if (RealDate.parse(iso) < was) onClockBack(); };
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-econ-check-'));
delete process.env.FRED_API_KEY;
const FIX = 'scripts/fixtures/calendar';
const fx = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');
// Nothing here may reach the network: each request is answered from a fixture, or fails loudly.
type Route = { file?: string; body?: string; status?: number; type?: string; headers?: Record<string, string> };
const routes = new Map<string, Route>();
const serve = (prefix: string, r: Route) => routes.set(prefix, r);
const requests: string[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input);
  requests.push(`${init?.method || 'GET'} ${url}`);
  const key = [...routes.keys()].filter((k) => url.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (!key) throw new Error(`offline check: no fixture for ${url}`);
  const r = routes.get(key)!;
  const body = r.status === 204 ? null : r.body ?? fx(r.file!);
  return new Response(body, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/html', ...(r.headers || {}) } });
}) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};

const G = await imp('server/graph.ts');
const EC = await imp('server/econCalendar.ts');
const RC = await imp('server/releaseCalendars.ts');
const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
const CACHE = await imp('server/cache.ts');
const NET = await imp('server/net.ts');
const MK = await imp('server/markets.ts');
const { all: dbAll } = await imp('server/db.ts');
onClockBack = () => NET.resetHosts();

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)?.slice(0, 600)}` : ''}`); if (!cond) failures++; };
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;
const changesOf = (where: string, ...args: unknown[]) => dbAll(`SELECT * FROM change_feed WHERE ${where} ORDER BY created_at`, ...args) as any[];
const ctxAt = (o: { maxAgeSec?: number; lastSuccessAt?: number; gapMs?: number } = {}) => ({ reason: 'manual', now: Date.now(), gapMs: o.gapMs ?? 0, maxAgeSec: o.maxAgeSec ?? 86_000, lastSuccessAt: o.lastSuccessAt });
const reader = (id: string) => RC.READERS.find((r: any) => r.id === id);
const runReader = (id: string) => RC._test.runReader(reader(id), ctxAt());

// The calendars and pages, as fetched on 2026-12-01.
const BLS = 'https://www.bls.gov/schedule/news_release/';
serve(`${BLS}bls.ics`, { file: 'bls-2026.ics', type: 'text/calendar' });
for (const p of Object.keys(RC.BLS_PAGES)) serve(`${BLS}${p}.htm`, { file: `bls-${p}.htm` });
serve('https://www.bea.gov/news/schedule/ics/', { file: 'bea.ics', type: 'text/calendar' });
serve('https://www.census.gov/economic-indicators/calendar-listview.html', { file: 'census.htm' });
serve('https://ec.europa.eu/eurostat/o/calendars/eventsIcal', { file: 'eurostat-calendar.ics', type: 'text/calendar' });
serve('https://www.ons.gov.uk/releasecalendar', { file: 'ons-releases.xml', type: 'application/rss+xml' });
serve('https://www.stat.go.jp/english/data/cpi/1582.html', { file: 'statjp-cpi.htm' });
serve('https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm', { file: 'statcan-upcoming.htm' });
serve('https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/202512/t20251226_1962154.html', { file: 'nbs-2026.htm' });
serve('https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/', { file: 'nbs-index.htm' });
serve('https://data.europarl.europa.eu/api/v2/meetings?year=2026', { file: 'ep-meetings-2026.json', type: 'application/ld+json' });
serve('https://data.europarl.europa.eu/api/v2/meetings?year=2027', { status: 204 });
serve('https://www.worldbank.org/en/meetings/splash/about', { file: 'wb-meetings.htm' });
serve('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', { file: 'fed-fomc.htm' });
serve('https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html', { file: 'ecb-calendar.htm' });
serve('https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates', { file: 'boe-mpc.htm' });
serve('https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm', { file: 'boj-mpm.htm' });
serve('https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/', { file: 'boc-schedule.htm' });

// ───────────────────────── Calendar basics ─────────────────────────
console.log('Calendar: time zones, iCalendar and rules');
ok(EC.zonedToUtc('2026-11-06', '08:30', 'America/New_York') === '2026-11-06T13:30:00.000Z', '08:30 New York in November = 13:30 UTC (standard time)', EC.zonedToUtc('2026-11-06', '08:30', 'America/New_York'));
ok(EC.zonedToUtc('2026-07-02', '08:30', 'America/New_York') === '2026-07-02T12:30:00.000Z', '08:30 New York in July = 12:30 UTC (daylight time)');
ok(EC.zonedToUtc('2026-12-17', '14:15', 'Europe/Berlin') === '2026-12-17T13:15:00.000Z', 'ECB 14:15 CET = 13:15 UTC');
const ics = EC.parseIcs(fx('bls.ics'));
const rel = EC.usReleasesFromIcs(ics);
ok(ics.length === 5, 'iCalendar: five events, including a folded summary line', ics.length);
ok(rel.some((e: any) => e.id === 'rel:us-jobs:2026-12-04' && e.start === '2026-12-04T13:30:00.000Z' && e.importance === 9 && e.timeLabel === '08:30 ET'), 'jobs report from the BLS calendar: 08:30 ET (non-IANA TZID), importance 6 + 3 (United States)', rel.find((e: any) => e.indicator === 'us-jobs'));
ok(rel.some((e: any) => e.id === 'rel:us-cpi:2027-01-13'), 'folded SUMMARY line is unfolded before matching ("Consumer Price Index")');
ok(rel.some((e: any) => e.id === 'rel:us-jolts:2026-12-08' && e.start === '2026-12-08T15:00:00.000Z'), 'UTC timestamps (…Z) kept as they are');
ok(!rel.some((e: any) => /County Employment/.test(e.title)), 'releases the terminal does not grade are left out');
const bea = RC.usIcsDates(RC.parseIcs(fx('bea.ics')), 'x');
ok(bea.some((d: any) => d.indicator === 'us-gdp' && d.date === '2027-01-28' && /Advance Estimate/.test(d.label) && d.period === '2026-Q4') && !bea.some((d: any) => /by (State|County)/i.test(d.label) && d.indicator === 'us-gdp'),
  'BEA: “GDP (Advance Estimate), 4th Quarter and Year 2026” (escaped commas undone) is US GDP for 2026-Q4; “GDP by County” and “by State” are not', bea.filter((d: any) => d.indicator === 'us-gdp').slice(0, 3));
ok(EC.ruleDate({ kind: 'bls-jobs' }, 2026, 10) === '2026-11-06' && EC.ruleDate({ kind: 'bls-jobs' }, 2026, 11) === '2026-12-04', 'jobs-report rule: third Friday after the week containing the 12th (Nov 6, Dec 4 2026)');
ok(EC.ruleDate({ kind: 'bls-jobs' }, 2027, 0) === '2027-01-08', 'jobs-report rule moves off New Year’s Day', EC.ruleDate({ kind: 'bls-jobs' }, 2027, 0));
ok(EC.ruleDate({ kind: 'weekday-on-or-after', weekday: 3, day: 10 }, 2026, 10) === '2026-11-11', 'CPI rule: first Wednesday on or after the 10th');
ok(EC.ruleDate({ kind: 'workday-of-month', n: 1, next: true }, 2026, 10) === '2026-12-01', 'first working day of the next month (euro-area flash HICP)');
ok(EC.ruleDate({ kind: 'day', day: 20, shift: 'next-workday' }, 2026, 11) === '2026-12-21', 'PBoC LPR: the 20th, moved off a weekend (Sun 20 Dec → Mon 21 Dec)');
// Statistics Canada's own release times for the CPI (WDS answer of 2026-12-01): the rule matches all of
// them but the two moved off a holiday Monday and two others (a rule, labelled as such, not the date).
const caRule = EC.USUAL.find((u: any) => u.id === 'ca-cpi').rule;
const wds = JSON.parse(fx('statcan-wds.json'))[0].object.vectorDataPoint as { refPer: string; releaseTime: string }[];
const caHits = wds.filter((p) => { const d = new Date(`${p.releaseTime.slice(0, 10)}T12:00:00Z`); return EC.ruleDate(caRule, d.getUTCFullYear(), d.getUTCMonth()) === p.releaseTime.slice(0, 10); }).length;
ok(caHits >= 10 && ['2026-09-14', '2026-10-19', '2026-11-16'].every((d) => wds.some((p) => p.releaseTime.startsWith(d)) && EC.ruleDate(caRule, 2026, Number(d.slice(5, 7)) - 1) === d), 'Canada CPI rule (the Monday on or after the 14th) gives Statistics Canada’s own release days: 14 Sep, 19 Oct, 16 Nov 2026', { caHits, of: wds.length });
ok(EC.grade(6, 'x', ['country:USA']).importance === 9 && EC.grade(9, 'x', ['country:USA'], [[2, 'c']]).importance === 10 && EC.grade(0.2, 'x', []).importance === 1, 'importance = base + weight + context, kept within 1–10');
ok(EC.grade(6, 'Policy-rate decision', ['country:GBR']).importanceWhy.length === 2, 'every grade lists its reasons');

// ───────────────────────── The calendars, each read by its own job ─────────────────────────
console.log('\nRelease calendars: one job per calendar, read from fixtures saved from the live pages');
setClock('2026-12-01T06:00:00Z');
const before = requests.length;
const rPages = await runReader('bls-pages'), rIcs = await runReader('bls');
const pages = RC.reading('bls-pages'), icsR = RC.reading('bls');
const jan8 = pages.dates.find((d: any) => d.indicator === 'us-jobs' && d.date === '2027-01-08');
ok(jan8 && jan8.time === '08:30' && jan8.period === '2026-12' && requests.slice(before).filter((r) => r.includes('www.bls.gov')).length === 9, 'BLS: the per-release pages list the jobs report of 8 January 2027 (December 2026 data, 08:30), one request per page and one for the iCalendar', jan8);
ok(rPages.fresh === true && rPages.newest === '2027-10-29' && /the eci page ends first \(2027-10-29\)/.test(rPages.detail), 'the pages’ job reports newest = the last date of the page that ends first (ECI), and names it', rPages);
ok(rIcs.newest === '2026-12-17' && !/reaches only|passed/.test(rIcs.detail) && icsR.coverage['us-jobs'].to === '2026-12', 'the iCalendar ends in December 2026, 16 days ahead: one calendar a year whose next year comes late in the year, so its job says nothing about how far it reaches', rIcs);
const ics45 = await RC._test.runReader({ ...reader('bls'), aheadDays: 45 }, ctxAt());
ok(/; the calendar reaches only 16 days ahead$/.test(ics45.detail), 'the same iCalendar judged by a 45-day rule: “the calendar reaches only 16 days ahead”', ics45.detail);
for (const id of ['bea', 'census', 'eurostat', 'ons', 'stat-japan', 'statcan', 'nbs', 'ep', 'wb-meetings']) await runReader(id);
{ // FRED's release calendar (with a key) gives at most 1,000 dates an answer and says how many it has
  // (count): it is read page after page to the end. Built here: 1,350 dates, a CPI release four months on
  // only on the second page.
  process.env.FRED_API_KEY = 'offline-check';
  const now = Date.now(), dayAt = (k: number) => new Date(now + k * 86400_000).toISOString().slice(0, 10);
  const base = `https://api.stlouisfed.org/fred/releases/dates?api_key=offline-check&file_type=json&realtime_start=${dayAt(-14)}&realtime_end=${dayAt(120)}&include_release_dates_with_no_data=true&sort_order=asc&limit=1000`;
  const other = (n: number, k0: number) => Array.from({ length: n }, (_, i) => ({ release_id: 9000 + i, release_name: `H.${i} Other weekly release`, date: dayAt(k0 + Math.floor(i / 20)) }));
  const cpiLate = dayAt(110);
  serve(`${base}&offset=0`, { type: 'application/json', body: JSON.stringify({ count: 1350, offset: 0, limit: 1000, release_dates: [...Array.from({ length: 6 }, (_, i) => ({ release_id: 50, release_name: 'Employment Situation', date: dayAt(3 + 7 * i) })), ...other(994, 0)] }) });
  serve(`${base}&offset=1000`, { type: 'application/json', body: JSON.stringify({ count: 1350, offset: 1000, limit: 1000, release_dates: [...other(349, 60), { release_id: 10, release_name: 'Consumer Price Index', date: cpiLate }] }) });
  // The copy the version before kept under the part 'dates' (a plain list of dates) is not read as a page.
  seed('cal-fred:dates', [{ indicator: 'us-cpi', date: dayAt(5), label: 'old copy' }]);
  const n0 = requests.length;
  let fredErr = ''; await runReader('fred').catch((e: any) => { fredErr = e.message; });
  const fredAsked = requests.slice(n0).filter((u) => u.includes('api.stlouisfed.org/fred/releases/dates'));
  const fr = RC.reading('fred');
  ok(!fredErr && fredAsked.length === 2 && /&offset=0$/.test(fredAsked[0]) && /&offset=1000$/.test(fredAsked[1]) && fr?.dates.some((d: any) => d.indicator === 'us-cpi' && d.date === cpiLate) && fr.newest === cpiLate,
    'FRED’s release calendar is read page after page to its count (1,350 dates: two pages of 1,000): a date only on the second page is listed, and the list reaches it (a copy the version before kept is not read as a page)', { error: fredErr, asked: fredAsked.length, dates: fr?.dates.length, newest: fr?.newest });
  delete process.env.FRED_API_KEY; CH.kvSet(RC.readingKey('fred'), null);
}
const R = (id: string) => RC.reading(id);
const has = (id: string, ind: string, date: string) => R(id)?.dates.some((d: any) => d.indicator === ind && d.date === date);
ok(has('census', 'us-retail', '2027-01-15') && has('census', 'us-housing', '2027-01-20') && has('census', 'us-durables', '2027-01-27') && R('census').coverage['us-retail'].from === '2027-01', 'Census: retail sales 15 Jan 2027, housing starts 20 Jan, durable goods 27 Jan; the 2027 list starts in January', R('census').coverage);
ok(has('eurostat', 'ea-hicp-flash', '2026-12-01') && has('eurostat', 'ea-hicp-flash', '2027-01-06') && has('eurostat', 'ea-hicp-flash', '2027-02-02') && EC.ruleDate({ kind: 'workday-of-month', n: 1, next: true }, 2026, 11) === '2027-01-01',
  'Eurostat: flash inflation on 1 December, 6 January and 2 February — the usual rule would have said 1 January (a holiday)', R('eurostat').dates.filter((d: any) => d.indicator === 'ea-hicp-flash').slice(0, 4).map((d: any) => d.date));
const onsDates = R('ons').dates.map((d: any) => `${d.date} ${d.time} ${d.period}`);
ok(onsDates[0] === '2026-12-16 07:00 2026-11' && R('ons').dates.every((d: any) => d.indicator === 'uk-cpi'), 'ONS: UK CPI for November 2026 on 16 December at 07:00 UK time (the bulletin, not its time-series companion)', onsDates);
ok(has('stat-japan', 'jp-cpi', '2027-01-22') && EC.ruleDate({ kind: 'nth-weekday', weekday: 5, n: 3 }, 2027, 0) === '2027-01-15', 'Statistics Japan: national CPI on 22 January 2027 (the rule said 15 January)');
const sc = R('statcan');
ok(sc && sc.dates.length === 0 && sc.newest === '2026-12-11', 'Statistics Canada: the two-week list (to 11 December) does not have the CPI yet; the job reports how far the list reaches', sc);
const scCpi = RC.parseStatcanUpcoming(fx('statcan-upcoming.htm').replace(/(<div class="rtitle">)[^<]*<span class="refper">[^<]*<\/span>/, '$1Consumer Price Index, <span class="refper">November 2026</span>'));
ok(scCpi.dates.length === 1 && scCpi.dates[0].indicator === 'ca-cpi' && scCpi.dates[0].date === '2026-11-30' && scCpi.dates[0].time === '08:30' && scCpi.dates[0].period === '2026-11', 'Statistics Canada: once the list names the CPI (the saved page with its first release retitled), it is read on that day at 08:30, for November 2026', scCpi.dates);
// Two weeks within one month name the month once ("December 7 to 18, 2026", as the page did on 8 Dec
// 2026); the job then failed every day with "answered without its list". Made up in the page's markup.
const scOneMonthPage = '<div class="upcoming"><div class="master">\n<h2>December 7<span class="hd3">&#160;to&#160;</span>18, 2026</h2>\n<h3 class="hd1">December&#160;14</h3>\n<hr /><ol class="upcominglist">\n<li><div class="releaseblock">\n<div class="lockup">(lockup)</div>\n<div class="releaseinfo">\n<div class="rtitle">Consumer Price Index, <span class="refper">November 2026</span></div>\n</div></div>\n</li></ol></div></div>';
const scOneMonth = RC.parseStatcanUpcoming(scOneMonthPage);
ok(scOneMonth.through === '2026-12-18' && scOneMonth.dates.length === 1 && scOneMonth.dates[0].date === '2026-12-14' && scOneMonth.dates[0].period === '2026-11', 'Statistics Canada: a list within one month ("December 7 to 18, 2026") is read to 18 December, with the CPI on the 14th, not taken for a page without its list', scOneMonth);
// The job's detail writes one date once: it read "1 date, 2026-12-14 to 2026-12-14" live on 8 Dec 2026. Several
// releases on one day are "both on" or "all on" it; a range only between two days.
serve('https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm', { body: scOneMonthPage });
const scOne = await RC._test.runReader(reader('statcan'), ctxAt({ maxAgeSec: 0 }));
serve('https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm', { file: 'statcan-upcoming.htm' });
await RC._test.runReader(reader('statcan'), ctxAt({ maxAgeSec: 0 })); // the saved page again, for the checks below
ok(/^1 date, 2026-12-14(;|$)/.test(scOne.detail) && !/ to /.test(scOne.detail), 'Statistics Canada listing one date: the job’s detail reads “1 date, 2026-12-14”, the day written once', scOne.detail);
const madeUpRel = (indicator: string, date: string, end?: string) => ({ indicator, date, ...(end ? { end } : {}), tz: 'UTC', label: `Made up: ${indicator}`, url: 'https://www.example.org/calendar' });
const madeUpReader = (id: string, dates: any[]) => RC._test.runReader({ ...reader('statcan'), id, read: async () => dates }, ctxAt());
const sameDay2 = await madeUpReader('made-up-two', [madeUpRel('ca-cpi', '2026-12-14'), madeUpRel('ca-gdp', '2026-12-14')]);
const sameDay3 = await madeUpReader('made-up-three', [madeUpRel('ca-cpi', '2026-12-14'), madeUpRel('ca-gdp', '2026-12-14'), madeUpRel('ca-lfs', '2026-12-14')]);
ok(/^2 dates for 2 releases, both on 2026-12-14(;|$)/.test(sameDay2.detail) && /^3 dates for 3 releases, all on 2026-12-14(;|$)/.test(sameDay3.detail), 'two or three releases on one day: “2 dates for 2 releases, both on 2026-12-14”, “3 dates for 3 releases, all on 2026-12-14”', [sameDay2.detail, sameDay3.detail]);
const session = await madeUpReader('made-up-session', [madeUpRel('meeting', '2026-12-14', '2026-12-17')]);
const epDetail = (await runReader('ep')).detail;
ok(/^1 date, 2026-12-14 to 2026-12-17(;|$)/.test(session.detail) && /^16 dates, 2026-\d\d-\d\d to 2026-12-17(;|$)/.test(epDetail), 'a date over several days keeps its range (one part-session, 14 to 17 December), and the European Parliament’s 16 part-sessions theirs', [session.detail, epDetail]);
ok(has('nbs', 'cn-cpi', '2026-12-09') && has('nbs', 'cn-activity', '2026-12-15') && R('nbs').newest === '2026-12-15', 'NBS: CPI on 9 December and activity data on 15 December 2026, from the yearly calendar the index links to', R('nbs').dates.slice(-3));
const ep = R('ep').dates;
ok(ep.length === 16 && ep.some((d: any) => d.key === 'ep-plenary-2026-12-14-sxb' && d.end === '2026-12-17') && ep.some((d: any) => d.key === 'ep-plenary-2026-11-11-bxl'), 'European Parliament: 54 sitting days of 2026 become 16 part-sessions (Strasbourg and Brussels); 2027 answers “no content”, which is not a failure', ep.map((d: any) => d.key).slice(-4));
const wb = R('wb-meetings').dates;
ok(wb.length === 6 && wb.some((d: any) => d.key === 'imf-wb-annual-2029' && d.date === '2029-10-01' && /Abu Dhabi/.test(d.title)) && wb.some((d: any) => d.key === 'imf-wb-spring-2028' && d.end === '2028-04-22'), 'World Bank: Spring and Annual Meetings for 2027, 2028 and 2029 (Abu Dhabi)', wb.map((d: any) => `${d.key} ${d.date}`));
ok(['bls', 'bls-pages', 'bea', 'census', 'eurostat', 'ons', 'stat-japan', 'statcan', 'nbs', 'ep', 'wb-meetings'].every((id) => R(id)?.newest && R(id)?.fetchedAt), 'each reader job reports the newest date its calendar lists and when it was read');

console.log('\nRelease calendars: a source that fails keeps its last good copy, labelled');
serve('https://www.bea.gov/news/schedule/ics/', { status: 500, body: 'down' });
setClock('2026-12-01T07:00:00Z'); CACHE.retryFailedNow(); NET.resetHosts();
const beaDown = await RC._test.runReader(reader('bea'), ctxAt({ maxAgeSec: 60 }));
ok(beaDown.fresh === false && R('bea').stale === true && R('bea').dates.length > 30 && /older copy/.test(beaDown.detail), 'BEA down: the job is not fresh (retried in 5 minutes), the earlier dates stay in use, marked stale', beaDown);
serve('https://www.bea.gov/news/schedule/ics/', { file: 'bea.ics', type: 'text/calendar' });
serve(`${BLS}bls.ics`, { status: 403, body: 'Access Denied' });
await CACHE._test.forget('cal-bls:ics'); fs.rmSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('cal-bls:ics').digest('hex') + '.json'), { force: true });
let threw = '';
try { await RC._test.runReader(reader('bls'), ctxAt({ maxAgeSec: 60 })); } catch (e: any) { threw = e.message; }
ok(/403 from www.bls.gov/.test(threw) && R('bls').dates.length > 0, 'the BLS refusing (403) with no copy held: the run fails (and is retried), the previous reading stays', threw);
serve(`${BLS}bls.ics`, { file: 'bls-2026.ics', type: 'text/calendar' });
CACHE.retryFailedNow();
await RC._test.runReader(reader('bls'), ctxAt({ maxAgeSec: 60 }));
setClock('2026-12-01T06:00:00Z');

// ───────────────────────── The build: official dates first, usual timing where nothing covers a month ─────────────────────────
console.log('\nThe calendar: January 2027 covered by the BLS pages');
await EC.buildCalendar();
const ev = (id: string) => EC._test.calendar().find((e: any) => e.id === id);
const jobs = ev('rel:us-jobs:2027-01-08');
ok(jobs && jobs.basis === 'official-live' && jobs.start === '2027-01-08T13:30:00.000Z' && jobs.timeLabel === '08:30 ET' && jobs.importance === 9 && /BLS schedules/.test(jobs.basisNote) && !ev('usual:us-jobs:2027-01-08'),
  'the jobs report of 8 January 2027 is listed at 08:30 ET, official, from the BLS release pages — no page request involved', jobs && { start: jobs.start, basis: jobs.basis, note: jobs.basisNote });
ok(ev('rel:ea-hicp-flash:2026-12-01')?.timeLabel === '11:00 CET' && ev('rel:ea-hicp-flash:2026-12-01')?.resultFrom === 'eurostat' && !ev('usual:ea-hicp-flash:2027-01-01') && ev('rel:ea-hicp-flash:2027-01-06'), 'euro-area flash inflation from Eurostat’s calendar (no usual-timing guess left), its result read from Eurostat');
ok(ev('rel:uk-cpi:2026-12-16')?.resultFrom === 'ons-cpi' && ev('rel:jp-cpi:2027-01-22') && !ev('usual:jp-cpi:2027-01-15') && ev('rel:cn-cpi:2026-12-09'), 'UK, Japanese and Chinese releases on their agencies’ dates; the UK result read from the ONS');
const usualCa = ev('usual:ca-cpi:2026-12-14');
ok(usualCa?.basis === 'usual-timing' && /Statistics Canada’s list of upcoming releases \(two weeks ahead\) does not list it yet, so the date is the usual timing/.test(usualCa.basisNote) && usualCa.title.startsWith('≈'), 'Canada’s CPI, not in the two-week list yet: placed by the rule, marked ≈, with the reason', usualCa?.basisNote);
const retailDec = ev('usual:us-retail:2026-12-15');
ok(retailDec?.basis === 'usual-timing' && /the Census Bureau’s calendar does not list December 2026/i.test(retailDec.basisNote) && !EC._test.calendar().some((e: any) => e.id.startsWith('usual:us-retail:2027-')), 'US retail sales in December 2026 (the Census list now starts in January 2027): by usual timing, saying why; 2027 months from the Census list', retailDec?.basisNote);
ok(/Destatis’s release calendar refuses automated readers \(HTTP 403\)/.test(ev('usual:de-cpi-flash:2026-12-31')?.basisNote || '') && /destatis\.de\/EN\/Themes\/Economy\/Prices/.test(ev('usual:de-cpi-flash:2026-12-31')?.url || ''), 'Germany: no calendar can be read (403), said so; the link goes to a page that exists', ev('usual:de-cpi-flash:2026-12-31'));
ok(EC.calendarStatus().approximate.some((a: string) => /Germany flash inflation/.test(a)) && EC.calendarStatus().readers.length === RC.READERS.length, 'the calendar status lists the approximate dates and every calendar’s last reading');
const notRead = EC.calendarStatus().notRead;
ok(notRead.some((x: any) => x.release === 'US retail sales' && x.next === '2026-12-15' && /does not list December 2026/.test(x.why)) && notRead.some((x: any) => /Germany/.test(x.release)) && !notRead.some((x: any) => /jobs report/.test(x.release)) && new Set(notRead.map((x: any) => x.release)).size === notRead.length,
  'the page is told, once per release, which next dates are by usual timing and why (for its footer)', notRead);
// Without the per-release pages: January is placed by the rule, saying the iCalendar does not reach it.
const keptPages = RC.reading('bls-pages');
CH.kvSet(RC.readingKey('bls-pages'), null);
await EC.buildCalendar();
const usualJobs = ev('usual:us-jobs:2027-01-08');
ok(usualJobs?.basis === 'usual-timing' && /The BLS iCalendar does not reach January 2027 yet/.test(usualJobs.basisNote) && !ev('rel:us-jobs:2027-01-08') && ev('rel:us-jobs:2026-12-04')?.basis === 'official-live',
  'without the release pages, January’s jobs report is placed by the rule with “the BLS iCalendar does not reach January 2027 yet”; December keeps its official date', usualJobs?.basisNote);
CH.kvSet(RC.readingKey('bls-pages'), keptPages);
await EC.buildCalendar();

// ───────────────────────── Through the scheduler: no page request, frozen calendars ─────────────────────────
console.log('\nThe jobs on the scheduler’s clock: nobody looking');
const T0 = Date.parse('2026-12-01T06:00:00Z');
SC._test.reset(); SC._test.pin(T0); SC._test.setSpacing(0); SC._test.setParallel(20);
EC.startCalendar();
const calJobs = SC.jobIds().filter((id: string) => id.startsWith('cal-') || id === 'calendar');
ok(calJobs.length === RC.READERS.length + 2 && calJobs.includes('cal-bls-pages') && calJobs.includes('cal-meeting-signals'), 'one job per calendar, plus the meeting signals and the build', calJobs);
SC._test.only(calJobs.filter((id: string) => id !== 'cal-meeting-signals'));
SC.startScheduler();
for (let t = 1; t <= 4; t++) { setClock(new Date(T0 + t * 60_000).toISOString()); await SC._test.tick(T0 + t * 60_000); await SC._test.idle(); }
const st = (id: string) => SC.jobStatus(id);
const pendingOf = (id: string) => CH.kvGet('sched:pending-source', []).filter((p: any) => p.id === id);
const at = (isoT: string) => { setClock(isoT); SC._test.pin(Date.parse(isoT)); CACHE.retryFailedNow(); };
ok(st('cal-bls').state === 'ok' && st('cal-bls').newest === '2026-12-17' && !pendingOf('cal-bls').length && st('cal-bls-pages').state === 'ok' && st('cal-eurostat').state === 'ok', 'the BLS iCalendar ends 16 days ahead in its quiet weeks (next year’s dates come late in the year): not frozen, nothing queued; the release pages and Eurostat are ok', ['cal-bls', 'cal-bls-pages', 'cal-eurostat'].map((id) => [id, st(id).state, st(id).newest, st(id).expectAheadDays]));
ok(st('calendar').state === 'ok' && st('calendar').newest === '2027-12-08' && /Bank of Canada’s page ends first \(2027-12-08\)/.test(st('calendar').detail), 'the build reads the five banks’ pages: newest = the page that ends first, named', [st('calendar').newest, st('calendar').detail]);
ok(st('cal-statcan').state === 'ok' && st('cal-nbs').state === 'ok' && st('cal-ep').state === 'ok' && [st('cal-bls'), st('cal-nbs'), st('cal-ep')].every((s: any) => s.expectAheadDays === -40), 'lists that reach only weeks ahead by nature (Statistics Canada) or end with the year (the BLS iCalendar, NBS and the Parliament, judged by −40 days) are not frozen', ['cal-statcan', 'cal-nbs', 'cal-ep'].map((id) => [id, st(id).state, st(id).newest]));
// The NBS job runs daily in December and January (nextInMs): such a run reads a copy no older than a
// day, not the job's week, so the weekly copy read on 1 December does not stop it asking again.
SC._test.only(['cal-nbs']); // only this job may run at these dates
at('2026-12-03T06:00:05Z');
const nbsAsked = requests.length;
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && requests.slice(nbsAsked).filter((r) => r.includes('www.stats.gov.cn')).length === 2, 'a daily December run of the NBS job asks the NBS again (its index and the 2026 calendar), although the weekly copy read on 1 December is held', requests.slice(nbsAsked));
// The 2026 calendar's last date is 15 December; next year's is published between 25 December and
// 6 January. Until then the job is ok and says how long ago its last date passed.
at('2026-12-16T06:00:05Z');
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && /; its last date passed 1 day ago$/.test(st('cal-nbs').detail), 'on 16 December, the day after the NBS calendar’s last date: ok, “its last date passed 1 day ago”', st('cal-nbs').detail);
at('2026-12-20T06:00:05Z');
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && /; its last date passed 5 days ago$/.test(st('cal-nbs').detail) && !pendingOf('cal-nbs').length, 'on 20 December, next year’s NBS calendar not out yet: not frozen (a yearly calendar is frozen only 40 days after its last date), “its last date passed 5 days ago”, nothing queued', [st('cal-nbs').state, st('cal-nbs').detail, pendingOf('cal-nbs')]);
// The BLS iCalendar and the Parliament's sittings both end on 17 December 2026.
SC._test.only(['cal-bls', 'cal-ep']);
await SC.runJobNow('cal-bls'); await SC.runJobNow('cal-ep');
ok(['cal-bls', 'cal-ep'].every((id) => st(id).state === 'ok' && /; its last date passed 3 days ago$/.test(st(id).detail) && !pendingOf(id).length), 'on 20 December the BLS iCalendar and the Parliament’s sittings (both last on 17 December, next year’s not loaded) are ok: “its last date passed 3 days ago”, nothing queued', ['cal-bls', 'cal-ep'].map((id) => [st(id).state, st(id).detail]));
SC._test.only(['cal-nbs']);
// Next year's calendar is linked at the end of December. In January both years are read (this year's
// and last year's): the job reaches to next December. It was never frozen, so nothing is announced.
// (A made-up 2027 calendar: CPI on the 9th and activity data on the 16th, weekdays right.)
const nbsKept = RC.reading('nbs');
const WEEKDAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const nbsRow = (name: string, day: number) => `<tr><td>1</td><td>${name}</td>${Array.from({ length: 12 }, (_, m) => `<td>${day}/${WEEKDAY3[new Date(Date.UTC(2027, m, day)).getUTCDay()]}</td>`).join('')}</tr>`;
const NBS_INDEX = 'https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/';
const withNbs2027 = () => serve(NBS_INDEX, { body: fx('nbs-index.htm').replace('<ul>', '<ul><li><a href="./202612/t20261228_1.html">1.Regular Press Release Calendar of NBS in 2027</a></li>') });
withNbs2027();
serve(`${NBS_INDEX}202612/t20261228_1.html`, { body: `<html><body><h1>Regular Press Release Calendar of NBS in 2027</h1><table>${nbsRow('Monthly Report on Consumer Price Index (CPI)', 9)}${nbsRow('National Economic Performance', 16)}</table></body></html>` });
at('2027-01-05T06:00:05Z');
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && st('cal-nbs').newest === '2027-12-16' && !/ends first|reaches only|passed/.test(st('cal-nbs').detail) && !pendingOf('cal-nbs').length && !changesOf("key LIKE 'source:%cal-nbs%'").length,
  'in January, with last year’s and this year’s NBS calendars both read, the job reaches to 16 December 2027; it was never frozen, so no “calendar extended” is queued or recorded', [st('cal-nbs').state, st('cal-nbs').newest, st('cal-nbs').detail, pendingOf('cal-nbs')]);
// A year whose calendar never comes: 40 days after the last date the job is frozen, in the yearly
// rule's words; once the calendar is linked, "calendar extended" is a real recovery.
serve(NBS_INDEX, { file: 'nbs-index.htm' });
at('2027-01-24T06:00:05Z');
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && /; its last date passed 40 days ago$/.test(st('cal-nbs').detail), '24 January 2027 with no 2027 calendar linked: 40 days after the last date, still ok', st('cal-nbs').detail);
at('2027-01-25T06:00:05Z');
await SC.runJobNow('cal-nbs');
const nbsFrozen = pendingOf('cal-nbs')[0];
ok(st('cal-nbs').state === 'frozen' && pendingOf('cal-nbs').length === 1 && nbsFrozen?.title === 'Calendar not extended: National Bureau of Statistics of China, release calendar lists nothing after 2026-12-15' && /^This calendar’s last date passed more than 40 days ago and no new calendar is listed\. /.test(nbsFrozen?.detail || ''),
  '25 January 2027, still no 2027 calendar: frozen, and “Calendar not extended” is queued saying the last date passed more than 40 days ago', [st('cal-nbs').state, pendingOf('cal-nbs')]);
withNbs2027();
at('2027-01-26T06:00:05Z');
await SC.runJobNow('cal-nbs');
ok(st('cal-nbs').state === 'ok' && pendingOf('cal-nbs').some((p: any) => p.state === 'frozen-ended' && /^Calendar extended: .*now lists dates to 2027-12-16$/.test(p.title)), 'the 2027 calendar linked the next day: ok again, and “Calendar extended” is queued for this real recovery', pendingOf('cal-nbs').map((p: any) => p.title));
serve(NBS_INDEX, { file: 'nbs-index.htm' });
CH.kvSet(RC.readingKey('nbs'), nbsKept);
CH.kvSet('sched:pending-source', CH.kvGet('sched:pending-source', []).filter((p: any) => p.id !== 'cal-nbs'));
// Upgrading from the version that judged the BLS iCalendar by 45 days ahead (frozen every December):
// its stored state is frozen, with no rule kept (or the old one), and its alarm may still be queued.
// The next fresh run judges it by the yearly rule: cleared silently, the queued alarm dropped (F7),
// nothing recorded.
for (const oldRule of [undefined, 'ahead:45']) {
  SC._test.reset({ keepKv: true });
  const since = Date.parse('2026-12-01T06:02:00Z');
  const { frozenRule: _r, ...was } = CH.kvGet('sched:cal-bls', {});
  CH.kvSet('sched:cal-bls', { ...was, frozenSince: since, ...(oldRule ? { frozenRule: oldRule } : {}) });
  CH.kvSet('sched:pending-source', [...CH.kvGet('sched:pending-source', []), { state: 'frozen', id: 'cal-bls', label: 'BLS release calendar (iCalendar)', at: since, since, sourceIds: ['bls-schedule'],
    title: 'Calendar not extended: BLS release calendar (iCalendar) lists nothing after 2026-12-17', detail: 'This calendar normally lists dates at least 45 days ahead. Until it is extended, later dates are placed by the agency’s usual timing and labelled so. Importance 5: new information has stopped arriving.' }]);
  const feedBefore = changesOf('1 = 1').length;
  EC.startCalendar(); SC._test.only(['cal-bls']);
  at('2026-12-02T06:00:05Z');
  await SC.runJobNow('cal-bls');
  const saved = CH.kvGet('sched:cal-bls', {});
  ok(st('cal-bls').state === 'ok' && saved.frozenSince === undefined && saved.frozenRule === 'ahead:-40' && !pendingOf('cal-bls').length && changesOf('1 = 1').length === feedBefore,
    `the BLS iCalendar stored frozen under ${oldRule ? 'the old 45-day rule' : 'no rule (as the version before saved it)'}: its next fresh run clears it silently, drops its queued alarm, records nothing, and keeps the yearly rule`, [st('cal-bls').state, saved.frozenSince, saved.frozenRule, pendingOf('cal-bls')]);
}
setClock('2026-12-01T06:05:00Z');
SC._test.reset({ keepKv: true });

// ───────────────────────── Results ─────────────────────────
console.log('\nResults: euro-area flash inflation from Eurostat’s flash dataset');
const FPD = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_fpd';
const MINR = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr';
serve(FPD, { file: 'eurostat-hicp-fpd.json', type: 'application/json' });
serve('https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL', { file: 'fred-CPIAUCSL.csv', type: 'text/csv' });
serve('https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/mm23/data', { file: 'ons-d7g7.json', type: 'application/json' });
serve('https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorsAndLatestNPeriods', { file: 'statcan-wds.json', type: 'application/json' });
// The BIS daily policy rates from the live answer: six banks, 2025 (the loader needs about 40 for a whole answer).
const bisCsv = fx('bis-daily.csv');
MK.BIS_DAILY_LIMITS.minAreas = 1;
serve('https://stats.bis.org/api/v1/data/WS_CBPOL/D./all', { body: bisCsv, type: 'text/csv' });
const hicp = EC.parseJsonStatSeries(JSON.parse(fx('eurostat-hicp-fpd.json')));
ok(hicp.length === 4 && hicp.at(-1).t === '2026-10' && hicp.at(-1).v === 4.0 && hicp.at(-2).v === 3.8, 'Eurostat JSON-stat (prc_hicp_fpd, flash, as fetched on the morning of 2026-12-01, before the flash): 2026-10 = 4.0, 2026-09 = 3.8');
const flashEv = ev('rel:ea-hicp-flash:2026-12-01');
const ukEv = { ...ev('rel:uk-cpi:2026-12-16') }; // kept for the UK check below
const caBase = { ...ev('usual:ca-cpi:2026-12-14') };
const dropDisk = async (key: string) => { await CACHE._test.forget(key); fs.rmSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json'), { force: true }); };
// Before 11:00: the dataset still ends in October; the run reads every source once, filling in nothing new.
setClock('2026-12-01T09:00:00Z');
const r0 = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(!flashEv.result && r0.recorded === 0 && CH.kvGet('econ:results-seeded', []).includes('eurostat'), 'before the flash: no result, nothing recorded; the sources are now read on this database', r0);
// At 11:30 the flash is out: the flash dataset as Eurostat served it at 11:00 CET on 1 December 2026
// (it is updated on the flash morning itself: November 3.7%, October's flash 4.0% unchanged).
const fpdNov = JSON.parse(fx('eurostat-hicp-fpd-nov.json'));
ok(fpdNov.updated === '2026-12-01T11:00:00+0100' && EC.parseJsonStatSeries(fpdNov).at(-1).t === '2026-11', 'prc_hicp_fpd is updated at 11:00 CET on the flash day (the live answer of 1 December 2026 has November)', fpdNov.updated);
serve(FPD, { file: 'eurostat-hicp-fpd-nov.json', type: 'application/json' });
setClock('2026-12-01T10:30:00Z');
const r1 = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const flashCh = changesOf("key = 'econ:rel:ea-hicp-flash:2026-12-01'")[0];
ok(flashEv.result?.headline === 'Inflation 3.7% y/y (prev. 4.0%) — 2026-11 (flash estimate)' && flashEv.result.sourceId === 'eurostat' && r1.recorded === 1 && flashCh?.importance >= 8 && /Read from prc_hicp_fpd 30 minutes after the release/.test(flashCh?.detail || ''),
  'the 2026-12-01 flash gets its result in one run (read again within 15 minutes on release day), recorded once as a change', [flashEv.result, r1.recorded, flashCh?.title]);
const r1b = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(r1b.recorded === 0 && changesOf("key LIKE 'econ:rel:ea-hicp-flash:%'").length === 1, 'the next run records nothing again');
ok([...r1.reads.values()].some((x: any) => x.due) && ![...r1.reads.entries()].some(([k, x]: any) => k === 'bis-policy' && x.due), 'the release-day read is due every round; the BIS copy (kept 3 hours on purpose) is not, so the Data page’s “did not refresh” note only means a missed refresh', [...r1.reads.entries()].map(([k, x]: any) => [k, x.due]));

console.log('\nResults: a source that answers with old data is flagged frozen');
serve(FPD, { status: 500, body: 'dataset withdrawn' });
serve(MINR, { file: 'eurostat-hicp-manr-frozen.json', type: 'application/json' });
await dropDisk('econ:ea-hicp-fpd'); await dropDisk('econ:ea-hicp-minr'); CACHE.retryFailedNow(); NET.resetHosts();
const sv = CH.kvGet('econ:result-sources', {}); delete sv.eurostat.lastReadAt; CH.kvSet('econ:result-sources', sv); // Eurostat due for its daily read; the others read this morning
SC._test.reset({ keepKv: true }); const T1 = Date.parse('2026-12-01T12:00:00Z'); SC._test.pin(T1); setClock('2026-12-01T12:00:00Z');
EC.startCalendar(); SC._test.only(['calendar-results']);
EC._test.setCalendar([flashEv]);
const frozenRun = await SC.runJobNow('calendar-results');
ok(frozenRun.newest === '2025-12-31' && frozenRun.state === 'frozen' && /Eurostat is the least current \(data to 2025-12-31\)/.test(frozenRun.detail), 'a Eurostat answer frozen at 2025-12 (prc_hicp_manr as served since February): the job reports newest 2025-12-31 and the scheduler marks it frozen', [frozenRun.state, frozenRun.newest, frozenRun.detail]);
serve(FPD, { file: 'eurostat-hicp-fpd-nov.json', type: 'application/json' }); await CACHE._test.forget('econ:ea-hicp-fpd'); CACHE.retryFailedNow();

console.log('\nResults: UK and Canadian CPI');
const onsSeries = EC.parseOnsSeries(JSON.parse(fx('ons-d7g7.json')));
ok(onsSeries.points.at(-1).t === '2026-10' && onsSeries.points.at(-1).v === 3.6 && onsSeries.nextRelease === '16 December 2026', 'ONS D7G7 (as fetched): October 2026 = 3.6% y/y; it names the next release, 16 December 2026', onsSeries.points.at(-1));
const can = EC.parseStatcanCpi(JSON.parse(fx('statcan-wds.json')));
ok(can.points.length === 14 && can.yoy(13) === 3.1 && can.points.at(-1).v === 170.4, 'Statistics Canada’s vector is the index (170.4 in October 2026): year-on-year is computed, (170.4 / 165.3 − 1) = +3.1%', [can.points.at(-1), can.yoy(13)]);
// A UK CPI and a Canadian CPI on their release days (dates as the calendars list them), the figures as published.
const onsDec = JSON.parse(fx('ons-d7g7.json')); onsDec.months.push({ date: '2026 NOV', value: '3.4', label: '2026 NOV', year: '2026', month: 'November' });
serve('https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/mm23/data', { body: JSON.stringify(onsDec), type: 'application/json' });
const caEv = { ...caBase, id: 'rel:ca-cpi:2026-11-16', title: 'Canada consumer prices (CPI)', start: '2026-11-16T13:30:00.000Z', basis: 'official-live', resultFrom: 'statcan-cpi' };
EC._test.setCalendar([caEv]);
setClock('2026-11-16T14:00:00Z');
const r2ca = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const ca = EC._test.calendar()[0].result;
EC._test.setCalendar([ukEv]);
setClock('2026-12-16T07:20:00Z');
const r2uk = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const uk = EC._test.calendar()[0].result;
const r2 = { seededSilently: r2ca.seededSilently + r2uk.seededSilently, recorded: r2ca.recorded + r2uk.recorded };
ok(uk?.headline === 'CPI 3.4% y/y (prev. 3.6%) — 2026-11' && uk.sourceId === 'ons-cpi' && /Statistics Canada’s index/.test(ca?.headline || '') && ca.actual === 3.1 && /terminal’s calculation/.test(ca.computed || ''),
  'UK CPI is recorded within one run on release day; Canada’s is computed from the index and labelled as the terminal’s calculation', [uk, ca]);
ok(r2.seededSilently === 0 && r2.recorded === 2, 'both recorded as changes (the sources were read on this database before)', r2);

console.log('\nResults: read within minutes of a release, never from a copy read before it');
// The UK CPI of 20 January 2027 (December figures) at 07:00 UK time, the job on its own clock. At 06:50
// it reads the ONS series once (its daily check), which then ends in November. The December figure is a
// made-up 3.1, added to the saved answer and served from 07:00 on.
const ONS_URL = 'https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/mm23/data';
const ukJan = { ...ukEv, id: 'rel:uk-cpi:2027-01-20', start: '2027-01-20T07:00:00.000Z', result: undefined, status: 'scheduled', note: undefined, resultFrom: 'ons-cpi' };
SC._test.reset({ keepKv: true }); SC._test.pin(Date.parse('2027-01-20T06:50:00Z')); setClock('2027-01-20T06:50:00Z');
const svJan = CH.kvGet('econ:result-sources', {});
for (const k of ['fred', 'eurostat', 'bis-policy', 'statcan-cpi']) svJan[k] = { ...(svJan[k] || {}), lastReadAt: new Date().toISOString() }; // read this morning already
svJan['ons-cpi'] = { ...(svJan['ons-cpi'] || {}), lastReadAt: undefined }; // due for its daily check
CH.kvSet('econ:result-sources', svJan);
EC.startCalendar(); SC._test.only(['calendar-results']);
EC._test.setCalendar([ukJan]);
const beforeRelease = await SC.runJobNow('calendar-results');
const onsAt0650 = requests.filter((r) => r.includes('/d7g7/')).length;
ok(!ukJan.result && beforeRelease.lastOutcome === 'fresh' && Math.abs(Date.parse(beforeRelease.nextAt) - Date.parse('2027-01-20T07:02:15Z')) < 2000, 'at 06:50, before the release: no result, and the next run is brought forward to 07:02, just after the release (not 07:05 or later)', [beforeRelease.lastOutcome, beforeRelease.nextAt, beforeRelease.detail]);
const onsJan = JSON.parse(JSON.stringify(onsDec)); onsJan.months.push({ date: '2026 DEC', value: '3.1', label: '2026 DEC', year: '2026', month: 'December' });
serve(ONS_URL, { body: JSON.stringify(onsJan), type: 'application/json' });
setClock('2027-01-20T07:02:15Z'); await SC._test.tick(Date.parse('2027-01-20T07:02:15Z')); await SC._test.idle();
const ukJanCh = changesOf("key = 'econ:rel:uk-cpi:2027-01-20'")[0];
ok(ukJan.result?.headline === 'CPI 3.1% y/y (prev. 3.4%) — 2026-12' && requests.filter((r) => r.includes('/d7g7/')).length === onsAt0650 + 1 && /Read from the ONS 2 minutes after the release/.test(ukJanCh?.detail || ''),
  'at 07:02 the ONS is read again (the copy of 06:50 predates the release, so it cannot say the figure is not out) and the December figure is recorded two minutes after its release', [ukJan.result, ukJanCh?.detail]);
serve(ONS_URL, { body: JSON.stringify(onsDec), type: 'application/json' });

console.log('\nResults: central banks, on the day the decision took effect (BIS daily data)');
const bis = MK.parseBisDaily(bisCsv);
const cut = EC.bankDecision(bis.XM, 'XM', '2025-06-05');
const early = EC.bankDecision({ ...bis.XM, last: { t: '2025-06-10', v: 2.25 }, steps: bis.XM.steps.filter((s: any) => s.t <= '2025-06-10') }, 'XM', '2025-06-05');
ok(EC.effectiveDay('XM', '2025-06-05') === '2025-06-11' && !early.result && /reach 2025-06-10; the decision takes effect on 2025-06-11/.test(early.waiting), 'ECB decision of Thursday 5 June 2025: with BIS data only to 10 June, no result (“Held” would be wrong) — it takes effect on Wednesday 11 June', early);
ok(cut.result?.bp === -25 && cut.result.after === 2 && cut.result.effective === '2025-06-11', 'with data through the effective day: cut 25 bp to 2.00%, in effect from 11 June', cut);
ok(EC.effectiveDay('USA', '2025-09-17') === '2025-09-18' && EC.bankDecision(bis.US, 'USA', '2025-09-17').result?.bp === -25 && EC.bankDecision(bis.US, 'USA', '2025-09-17').result?.effective === '2025-09-18' && EC.effectiveDay('JPN', '2025-01-24') === '2025-01-27' && EC.bankDecision(bis.JP, 'JPN', '2025-01-24').result?.bp === 25 && EC.bankDecision(bis.GB, 'GBR', '2025-05-08').result?.effective === '2025-05-08',
  'the Fed takes effect the next day, the Bank of Japan the next business day (Friday → Monday), the Bank of England the same day', [EC.bankDecision(bis.US, 'USA', '2025-09-17'), EC.bankDecision(bis.JP, 'JPN', '2025-01-24')]);
// A stored "Held at 2.25%" (posted from data that stopped before the effective day) is corrected once.
setClock('2025-06-20T12:00:00Z');
// The clock went back a year: the BIS loader's window starts in 2022 now. The cache's own write of the
// copy read at the December 2026 clock lands first (forget waits for it), so it does not replace this one.
await CACHE._test.forget('bis:policy:daily');
seed('bis:policy:daily', { start: '2022-01-01', series: bis });
const ecbEv = { id: 'cb:XM:2025-06-05', kind: 'central-bank', title: 'European Central Bank rate decision', placeIds: ['igo:eu'], start: '2025-06-05T12:15:00.000Z', allDay: false, basis: 'official-live', sourceId: 'ecb-calendar', importance: 9, importanceWhy: ['x'], status: 'released', resultFrom: 'bis-policy' };
const stored = CH.kvGet('econ:results', {}); stored['cb:XM:2025-06-05'] = { headline: 'Held at 2.25%', actual: 2.25, previous: 2.25, unit: '%', period: '2025-06-06', sourceId: 'bis-policy', retrievedAt: '2025-06-07T00:00:00.000Z' }; CH.kvSet('econ:results', stored);
EC._test.setCalendar([ecbEv]);
const r3 = await EC.updateResults(ctxAt());
const fixed = CH.kvGet('econ:results', {})['cb:XM:2025-06-05'];
const corr = changesOf("key LIKE 'econ:cb:XM:2025-06-05:corrected:%'");
ok(fixed?.headline === 'Cut 25 bp to 2.00%' && fixed.effective === '2025-06-11' && r3.corrected === 1 && corr.length === 1 && /Correction/.test(corr[0].title) && /Replaces “Held at 2\.25%”/.test(corr[0].detail) && corr[0].grp === 'econ:cb:XM:2025-06-05',
  'the wrong “Held at 2.25%” is replaced by “Cut 25 bp to 2.00%” and one correction is recorded (grouped with the decision)', [fixed, corr[0]?.title]);
const r3b = await EC.updateResults(ctxAt());
ok(r3b.corrected === 0 && changesOf("key LIKE 'econ:cb:XM:2025-06-05:%'").length === 1, 'the next run corrects nothing again');

console.log('\nResults: a fresh database is filled in silently; after 20 days off, catch up within each source’s window');
const { run: dbRun } = await imp('server/db.ts');
dbRun("DELETE FROM kv WHERE k IN ('econ:results', 'econ:results-seeded', 'econ:result-sources', 'econ:results-missed')"); // as on a fresh database
const fedEv = { id: 'cb:USA:2025-06-18', kind: 'central-bank', title: 'Federal Reserve (FOMC) rate decision', placeIds: ['country:USA'], start: '2025-06-18T18:00:00.000Z', allDay: false, basis: 'official-live', sourceId: 'fed-fomc', importance: 9, importanceWhy: ['x'], status: 'scheduled', resultFrom: 'bis-policy' };
EC._test.setCalendar([{ ...ecbEv, status: 'scheduled', result: undefined }, fedEv]);
const changesBefore = changesOf('1=1').length;
const fresh = await EC.updateResults(ctxAt());
ok(fresh.seededSilently >= 1 && fresh.recorded === 0 && changesOf('1=1').length === changesBefore && CH.kvGet('econ:results', {})['cb:XM:2025-06-05'], 'on a fresh database the results found are stored without a single change', fresh);
// The terminal is off from 21 June to 11 July: a BIS decision inside 30 days and a FRED release older than 10 days.
const offFrom = Date.parse('2025-06-21T00:00:00Z');
const boeEv = { id: 'cb:GBR:2025-06-19', kind: 'central-bank', title: 'Bank of England (MPC) rate decision', placeIds: ['country:GBR'], start: '2025-06-19T11:00:00.000Z', allDay: false, basis: 'official-live', sourceId: 'boe-mpc', importance: 7, importanceWhy: ['x'], status: 'scheduled', resultFrom: 'bis-policy' };
const cpiJun = { id: 'rel:us-cpi:2025-06-25', kind: 'release', title: 'US consumer prices (CPI)', placeIds: ['country:USA'], start: '2025-06-25T12:30:00.000Z', allDay: false, basis: 'official-live', sourceId: 'bls-schedule', importance: 9, importanceWhy: ['x'], status: 'scheduled', indicator: 'us-cpi', resultFrom: 'fred' };
EC._test.setCalendar([boeEv, cpiJun]);
setClock('2025-07-11T06:00:00Z');
const back = await EC.updateResults(ctxAt({ lastSuccessAt: offFrom, gapMs: 20 * 86400_000 }));
const boeCh = changesOf("key = 'econ:cb:GBR:2025-06-19'")[0], missedCh = changesOf("key LIKE 'econ:missed:%'");
ok(boeCh && /Held at 4\.25%/.test(boeCh.title) && /Found after the terminal was not running, since 2025-06-21/.test(boeCh.detail) && boeCh.importance === 6, 'the Bank of England’s decision of 19 June (inside the BIS’s 30 days) is recorded once, marked as found late (importance one lower)', boeCh);
ok(!back.attempted.includes('rel:us-cpi:2025-06-25') && back.attempted.includes('cb:GBR:2025-06-19') && missedCh.length === 1 && /1 result was not read/.test(missedCh[0].title) && /US consumer prices \(CPI\) \(2025-06-25\)/.test(missedCh[0].detail)
  && /Result not read: released while the terminal was not running/.test(EC._test.calendar()[1].note || '') && !EC._test.calendar()[1].resultFrom,
  'the US CPI of 25 June (16 days ago, past FRED’s 10-day window) is not fetched: it is labelled as not read and summed up in one change', [missedCh[0]?.title, EC._test.calendar()[1].note]);
const again = await EC.updateResults(ctxAt({ lastSuccessAt: Date.now(), gapMs: 0 }));
ok(again.recorded === 0 && again.missed === 0 && changesOf("key = 'econ:cb:GBR:2025-06-19'").length === 1, 'the next run records nothing twice');
// With the terminal running, a release whose result never came within its window is not "missed",
// and a regular run that starts a minute after its time is not "late".
const cpiJul = { ...cpiJun, id: 'rel:us-cpi:2025-06-30', start: '2025-06-30T12:30:00.000Z', result: undefined, status: 'scheduled', note: undefined, resultFrom: 'fred' };
const boeJul = { ...boeEv, id: 'cb:GBR:2025-07-10', start: '2025-07-10T11:00:00.000Z', status: 'scheduled', resultFrom: 'bis-policy' };
EC._test.setCalendar([cpiJul, boeJul]);
setClock('2025-07-10T13:00:00Z');
const onTime = await EC.updateResults(ctxAt({ lastSuccessAt: Date.now() - 16 * 60_000, gapMs: 60_000 }));
const boeOnTime = changesOf("key = 'econ:cb:GBR:2025-07-10'")[0];
ok(boeOnTime && !/Found after the terminal was not running/.test(boeOnTime.detail) && boeOnTime.importance === 7, 'a run a minute behind its time (no gap): the result is recorded as found on time', boeOnTime?.detail);
setClock('2025-07-10T13:15:00Z');
EC._test.calendar()[0].start = '2025-06-30T12:30:00.000Z';
setClock('2025-07-10T13:15:00Z');
const later = await EC.updateResults(ctxAt({ lastSuccessAt: Date.now() - 15 * 60_000, gapMs: 0 }));
ok(later.missed === 0 && !/not read: released while/.test(EC._test.calendar()[0].note || '') && changesOf("key LIKE 'econ:missed:%'").length === 1, 'a release whose result never came while the terminal ran is not called “released while the terminal was not running”', [later.missed, EC._test.calendar()[0].note]);

console.log('\nResults: upgrading from the version that guessed non-BLS US dates');
// Before, US PCE was placed by rule (the last Friday, 27 November 2026) and its result stored under
// that id; now the BEA lists it on 25 November. The first run after the upgrade must not post it again.
setClock('2026-12-01T06:40:00Z');
const st0 = CH.kvGet('econ:results', {}) || {};
st0['usual:us-pce:2026-11-27'] = { headline: 'PCE prices +3.8% y/y (prev. +3.7% y/y, as revised) · core PCE +3.3% y/y (prev. +3.1% y/y, as revised) — 2026-10', actual: 3.8, previous: 3.7, unit: '% y/y', period: '2026-10', sourceId: 'fred', retrievedAt: '2026-11-27T14:00:00.000Z' };
CH.kvSet('econ:results', st0);
CH.kvSet('econ:results-seeded', ['fred', 'eurostat', 'bis-policy']);
await EC.buildCalendar();
const pce = ev('rel:us-pce:2026-11-25');
EC._test.setCalendar(EC._test.calendar().filter((e: any) => e.indicator?.startsWith('us-'))); // the US releases this upgrade concerns
const upgradeRun = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(pce?.status === 'released' && pce.result?.period === '2026-10' && upgradeRun.recorded === 0 && changesOf("key = 'econ:rel:us-pce:2026-11-25'").length === 0 && !upgradeRun.attempted.includes('rel:us-pce:2026-11-25'),
  'the PCE result stored under its old usual-timing id is carried to the BEA’s date: the first run after the upgrade records nothing', [pce?.status, upgradeRun.recorded, upgradeRun.attempted]);

console.log('\nResults: the first run after upgrading from the version that looked 10 days back');
// As the live upgrade of 1 December 2026 left it: the previous version kept one result (PCE, under its
// usual-timing id) and no record of the sources it read. This version looks 30 days back for the BIS:
// the Bank of England's decision of 5 November (26 days ago, never looked for before) is filled in
// silently; the euro-area flash of this morning (which the previous version could not read) is news.
setClock('2026-12-01T11:00:00Z');
const keptResults = CH.kvGet('econ:results', {}), keptSources = CH.kvGet('econ:result-sources', {});
dbRun("DELETE FROM kv WHERE k IN ('econ:results-seeded', 'econ:results-upgraded-at', 'econ:results-missed')");
CH.kvSet('econ:results', { 'usual:us-pce:2026-11-27': st0['usual:us-pce:2026-11-27'] });
for (const k of ['fred', 'ons-cpi', 'statcan-cpi']) keptSources[k] = { ...(keptSources[k] || {}), lastReadAt: new Date().toISOString() }; // read this morning
CH.kvSet('econ:result-sources', keptSources);
await dropDisk('bis:policy:daily'); await dropDisk('econ:ea-hicp-fpd'); CACHE.retryFailedNow(); NET.resetHosts();
dbRun("DELETE FROM change_feed WHERE key = 'econ:rel:ea-hicp-flash:2026-12-01'"); // recorded by an earlier step of this check
const boeNov ={ id: 'cb:GBR:2026-11-05', kind: 'central-bank', title: 'Bank of England (MPC) rate decision', placeIds: ['country:GBR'], start: '2026-11-05T12:00:00.000Z', allDay: false, basis: 'official-live', sourceId: 'boe-mpc', importance: 8, importanceWhy: ['x'], status: 'scheduled', resultFrom: 'bis-policy' };
const flashUp = { ...flashEv, result: undefined, status: 'scheduled', note: undefined, resultFrom: 'eurostat' };
// The GDP second estimate of 25 November (six days before), which the previous version never listed (it
// placed US GDP by rule), as FRED served it on 1 December.
serve('https://fred.stlouisfed.org/graph/fredgraph.csv?id=A191RL1Q225SBEA', { body: 'observation_date,A191RL1Q225SBEA\n2025-07-01,3.8\n2025-10-01,1.9\n2026-01-01,2.5\n2026-04-01,2.2\n2026-07-01,4.3\n', type: 'text/csv', headers: { 'last-modified': 'Wed, 25 Nov 2026 13:55:45 GMT' } });
const gdp2Up = { id: 'rel:us-gdp:2026-11-25', kind: 'release', title: 'US GDP (second estimate)', placeIds: ['country:USA'], start: '2026-11-25T13:30:00.000Z', allDay: false, basis: 'official-live', sourceId: 'bea-schedule', importance: 8, importanceWhy: ['x'], status: 'scheduled', indicator: 'us-gdp', resultFrom: 'fred' } as any;
EC._test.setCalendar([boeNov, flashUp, gdp2Up]);
const upgraded = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const boeHeld = CH.kvGet('econ:results', {})['cb:GBR:2026-11-05'];
ok(boeHeld?.headline === 'Raised 25 bp to 4.00%' && changesOf("key = 'econ:cb:GBR:2026-11-05'").length === 0, 'the Bank of England’s decision of 26 days ago is filled in silently (older than the 10 days the previous version looked back)', [boeHeld?.headline, upgraded]);
ok(gdp2Up.result?.headline?.startsWith('real GDP +4.3%') && changesOf("key = 'econ:rel:us-gdp:2026-11-25'").length === 0 && upgraded.seededSilently === 2, 'the six-day-old GDP second estimate the previous version never listed is filled in silently too (a release older than a day at the upgrade), not announced', [gdp2Up.result?.headline, upgraded]);
ok(upgraded.recorded === 1 && changesOf("key = 'econ:rel:ea-hicp-flash:2026-12-01'").length === 1 && flashUp.result?.headline?.startsWith('Inflation 3.7%'), 'the euro-area flash of this morning, which the previous version could not read, is announced', [upgraded.recorded, flashUp.result?.headline]);
dbRun("DELETE FROM kv WHERE k IN ('econ:results-upgraded-at')");
CH.kvSet('econ:results', { ...keptResults, ...CH.kvGet('econ:results', {}) });

console.log('\nResults: a later estimate of a quarter FRED already has (GDP third estimate)');
// FRED's GDP series as served on 1 December 2026: the third quarter from the second estimate, with the
// time FRED last changed the series (25 November, 13:55 UTC) in its Last-Modified header. The third
// estimate is out at 08:30 ET on 23 December; FRED updates the series about half an hour later.
const GDP_URL = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=A191RL1Q225SBEA';
const gdpCsv = (q3: string) => `observation_date,A191RL1Q225SBEA\n2025-07-01,3.8\n2025-10-01,1.9\n2026-01-01,2.5\n2026-04-01,2.2\n2026-07-01,${q3}\n`;
serve(GDP_URL, { body: gdpCsv('4.3'), type: 'text/csv', headers: { 'last-modified': 'Wed, 25 Nov 2026 13:55:45 GMT' } });
const gdp3 = { id: 'rel:us-gdp:2026-12-23', kind: 'release', title: 'US GDP (third estimate)', placeIds: ['country:USA'], start: '2026-12-23T13:30:00.000Z', allDay: false, basis: 'official-live', sourceId: 'bea-schedule', importance: 8, importanceWhy: ['x'], status: 'scheduled', indicator: 'us-gdp', resultFrom: 'fred' } as any;
SC._test.reset({ keepKv: true }); SC._test.pin(Date.parse('2026-12-23T13:32:15Z')); setClock('2026-12-23T13:32:15Z');
const svGdp = CH.kvGet('econ:result-sources', {});
for (const k of ['fred', 'eurostat', 'bis-policy', 'ons-cpi', 'statcan-cpi']) svGdp[k] = { ...(svGdp[k] || {}), lastReadAt: new Date().toISOString(), newest: '2026-11-30' }; // each read this morning: monthly data to November
CH.kvSet('econ:result-sources', svGdp);
EC.startCalendar(); SC._test.only(['calendar-results']);
EC._test.setCalendar([gdp3]);
const gdpEarly = await SC.runJobNow('calendar-results');
ok(!gdp3.result && changesOf("key = 'econ:rel:us-gdp:2026-12-23'").length === 0, 'two minutes after the third estimate FRED still has the second (it last changed the series on 25 November): no result is posted', gdp3.result);
ok(gdpEarly.newest === '2026-11-30' && gdpEarly.state !== 'frozen', 'a run that reads only the quarterly GDP series does not make FRED look three months old (the job is not flagged frozen)', [gdpEarly.state, gdpEarly.newest]);
serve(GDP_URL, { body: gdpCsv('4.4'), type: 'text/csv', headers: { 'last-modified': 'Wed, 23 Dec 2026 13:56:02 GMT' } });
SC._test.pin(Date.parse('2026-12-23T14:02:15Z')); setClock('2026-12-23T14:02:15Z');
await SC.runJobNow('calendar-results');
const gdpCh = changesOf("key = 'econ:rel:us-gdp:2026-12-23'");
ok(/^real GDP \+4\.4% q\/q annualised \(prev\. \+2\.2%/.test(gdp3.result?.headline || '') && gdpCh.length === 1, 'once FRED has updated the series (13:56 UTC), the third estimate’s figure is posted, once', [gdp3.result?.headline, gdpCh.length]);
serve(GDP_URL, { status: 404, body: 'gone' });

console.log('\nResults: a provider that fails makes the run not fresh, named');
setClock('2026-12-16T07:40:00Z');
EC._test.setCalendar([{ ...caEv, id: 'rel:ca-cpi:2026-12-15', start: '2026-12-15T13:30:00.000Z', result: undefined }]);
serve('https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorsAndLatestNPeriods', { status: 500, body: 'maintenance' });
await dropDisk('econ:statcan-cpi'); CACHE.retryFailedNow(); NET.resetHosts();
SC._test.reset({ keepKv: true }); SC._test.pin(Date.now()); EC.startCalendar(); SC._test.only(['calendar-results']);
const failedRun = await SC.runJobNow('calendar-results');
ok(failedRun.lastOutcome === 'stale' && /Statistics Canada: .*read failed: 500 from www150\.statcan\.gc\.ca/.test(failedRun.detail) && Date.parse(failedRun.nextAt) - Date.now() <= 5 * 60_000, 'Statistics Canada answering 500: the run is not fresh, the detail names the source, and it is tried again within 5 minutes', [failedRun.lastOutcome, failedRun.detail, failedRun.nextAt]);
serve('https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorsAndLatestNPeriods', { file: 'statcan-wds.json', type: 'application/json' });

console.log('\nReminders: within 24 hours, elections from the web included');
setClock('2026-12-01T06:10:00Z');
SC._test.reset({ keepKv: true }); SC._test.pin(Date.now());
await EC.buildCalendar();
G.upsertEntity({ id: 'event:check-election', type: 'event', name: 'Check national election', depth: 'live', attrs: { category: 'election', date: '2026-12-02', scope: 'national' } });
G.setLiveRels('check-econ', [{ from: 'event:check-election', to: 'country:USA', type: 'affects', sourceId: 'wikipedia-elections' }]);
const elec = EC.calendarFor({ from: '2026-12-02', to: '2026-12-02', kinds: ['election'] })[0];
setClock('2026-12-01T06:20:00Z');
EC.startCalendar(); SC._test.only(['calendar-results']);
await SC.runJobNow('calendar-results'); await SC.runJobNow('calendar-results');
const remind = changesOf("key = 'upcoming:ev:event:check-election'");
ok(elec?.importance === 8 && remind.length === 1 && remind[0].kind === 'econ-upcoming' && /Within 24 h: Check national election/.test(remind[0].title), 'an election graded 8 within 24 hours gets one “Within 24 h” reminder (two runs, one change)', [elec?.importance, remind]);
// The jobs report: reminded the day before, from the BLS pages, with no page request.
setClock('2027-01-07T14:00:00Z'); SC._test.pin(Date.now());
await EC.buildCalendar();
await SC.runJobNow('calendar-results');
const jobsRem = changesOf("key = 'upcoming:rel:us-jobs:2027-01-08'");
ok(jobsRem.length === 1 && /Within 24 h: US jobs report \(payrolls, unemployment\) \(08:30 ET\)/.test(jobsRem[0].title) && jobsRem[0].importance === 8, 'at 14:00 UTC on 7 January 2027 the calendar-results run records one “Within 24 h” change for the jobs report', jobsRem);

console.log('\nBudget days');
setClock('2026-12-01T06:25:00Z');
const budgets0 = EC._test.budgetEvents(new Date('2026-12-01T00:00:00Z'), new Date('2027-03-31T00:00:00Z'));
ok(/^India Union Budget 2027–28$/.test(budgets0.find((e: any) => e.id === 'budget:IND:2027')?.title || ''), 'India’s 1 February 2027 budget is a full Union Budget (no general election in the first half of 2027)', budgets0.find((e: any) => e.id === 'budget:IND:2027')?.title);
G.upsertEntity({ id: 'event:check-ind-election', type: 'event', name: 'Check Indian general election', depth: 'live', attrs: { category: 'election', date: '2027-04-19', scope: 'national' } });
G.setLiveRels('check-econ-ind', [{ from: 'event:check-ind-election', to: 'country:IND', type: 'affects', sourceId: 'wikipedia-elections' }]);
const budgets1 = EC._test.budgetEvents(new Date('2026-12-01T00:00:00Z'), new Date('2027-03-31T00:00:00Z'));
const ind = budgets1.find((e: any) => e.id === 'budget:IND:2027');
ok(/interim Union Budget \(vote on account\) 2027–28/.test(ind?.title || '') && /interim budget/.test(ind?.basisNote || ''), 'with a general election in the web for April 2027, the same budget is labelled interim, and says why', ind && [ind.title, ind.basisNote]);
G.setLiveRels('check-econ-ind', []);

console.log('\nWarnings the audit sends to the feed');
setClock('2026-12-01T06:30:00Z');
await EC.buildCalendar();
const lw = EC.listWarnings();
ok(lw.some((w: any) => w.entityId === 'igo:opec-plus' && /No upcoming OPEC\+ ministerial meeting is known after 2026-11-29/.test(w.message)), 'no OPEC+ meeting known after 29 November: a warning with the organisation as entity (the audit sends it at importance 5)', lw.map((w: any) => w.message));
ok(!lw.some((w: any) => /G20/.test(w.message)) && !lw.some((w: any) => /US jobs report/.test(w.message)), 'organisations with a known next meeting, and releases the calendars list, raise nothing');
ok(!lw.some((w: any) => /IMF and World Bank/.test(w.message)) && !EC._test.calendar().some((e: any) => /Spring Meetings/.test(e.title)), 'a next meeting beyond the calendar’s 120 days (the Spring Meetings of April 2027, from the World Bank’s page) counts as known', lw.filter((w: any) => /IMF/.test(w.message)));
const def = RC.US_RELEASES.find((r: any) => r.indicator === 'us-earnings'); const re = def.re; def.re = /^Renamed release/;
for (const id of ['bls', 'bls-pages']) { const rr = RC.reading(id); rr.dates = rr.dates.filter((d: any) => d.indicator !== 'us-earnings'); CH.kvSet(RC.readingKey(id), rr); }
ok(EC.listWarnings().some((w: any) => /US real earnings: no release date found in the BLS release schedules or the BLS iCalendar within 60 days/.test(w.message)), 'a US release no calendar has listed for 60 days (renamed?) raises an audit warning');
def.re = re;
ok(EC.calendarSourceIds().every((id: string) => G.sources.has(id)), 'every source the calendar cites is in the source list', EC.calendarSourceIds().filter((id: string) => !G.sources.has(id)));

console.log('\nResults: central-bank decisions from the bank’s own series, days before the BIS');
// The Bank of England raised Bank Rate to 4% at 12:00 on Thursday 5 November 2026. Its own series
// (IUDBEDR, scripts/fixtures/markets, saved on 1 December) has the new rate from that day; the BIS
// published it about two weeks later. The 'policy-rates' job (server/marketWatch.ts) reads the bank's
// series every hour; the calendar takes the job's copy and never reads a bank's series itself.
const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const boeDay = (dmy: string) => { const [d, m, y] = dmy.trim().split(' '); return `${y}-${MONTHS[m]}-${d.padStart(2, '0')}`; };
const boeRows = fs.readFileSync('scripts/fixtures/markets/boe-iudbedr.csv', 'utf8').trim().split('\n');
const boeTo = (day: string) => [boeRows[0], ...boeRows.slice(1).filter((r) => boeDay(r.split(',')[0]) <= day)].join('\n') + '\n';
const bisTo = (day: string, edit = (r: string) => r) => { const [h, ...rows] = bisCsv.trim().split('\n'); return [h, ...rows.filter((r: string) => r.split(',')[2] <= day).map(edit)].join('\n') + '\n'; };
const BIS_URL = 'https://stats.bis.org/api/v1/data/WS_CBPOL/D./all', BOE_DB = 'https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp', VALET = 'https://www.bankofcanada.ca/valet/observations/V39079';
const bankAsked = () => requests.filter((r) => r.includes(BOE_DB) || r.includes(VALET)).length;
const jobReads = (area: string) => MK.officialRates(area, { maxAgeSec: 3240, grace: 0 }); // what the policy-rates job does each hour
const decision = (id: string, title: string, place: string, start: string, importance: number, sourceId: string) => ({ id, kind: 'central-bank', title, placeIds: [place], start, allDay: false, basis: 'official-live', sourceId, importance, importanceWhy: ['x'], status: 'scheduled', resultFrom: 'bis-policy' } as any);
setClock('2026-11-05T11:30:00Z'); CACHE.retryFailedNow(); NET.resetHosts();
dbRun("DELETE FROM kv WHERE k IN ('econ:results-missed', 'econ:results-upgraded-at', 'rates:official:GB', 'rates:official:CA')");
const keptCb = CH.kvGet('econ:results', {}); delete keptCb['cb:GBR:2026-11-05']; CH.kvSet('econ:results', keptCb);
dbRun("DELETE FROM change_feed WHERE key LIKE 'econ:cb:GBR:2026-11-%' OR key LIKE 'econ:cb:CAN:2026-10-%'");
CH.kvSet('econ:results-seeded', ['fred', 'eurostat', 'bis-policy', 'ons-cpi', 'statcan-cpi']); // a running install: results are news
serve(BIS_URL, { body: bisTo('2026-10-30'), type: 'text/csv' }); await dropDisk('bis:policy:daily');
serve(BOE_DB, { body: boeTo('2026-11-04'), type: 'text/csv' });
await jobReads('GB'); // the job's 11:30 reading: Bank Rate 3.75% to 4 November
const boeDec = decision('cb:GBR:2026-11-05', 'Bank of England (MPC) rate decision', 'country:GBR', '2026-11-05T12:00:00.000Z', 8, 'boe-mpc');
const bocDec = decision('cb:CAN:2026-10-28', 'Bank of Canada rate decision', 'country:CAN', '2026-10-28T13:45:00.000Z', 7, 'boc-schedule');
EC._test.setCalendar([boeDec, bocDec]);
setClock('2026-11-05T12:05:00Z');
const asked0 = bankAsked();
await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(!boeDec.result && /waiting for the Bank of England’s own series, which gives a new rate within a business day, or the BIS daily policy rates/.test(boeDec.note || '') && /own series reaches 2026-11-04, as read before the decision; the BIS daily data reach 2026-10-30/.test(boeDec.note || ''),
  'five minutes after the decision the job’s copy is from 11:30: it says nothing about the decision, and the calendar says it waits for the bank’s series or the BIS', boeDec.note);
ok(bocDec.result?.sourceId === 'bis-policy' && bocDec.result.headline === 'Raised 25 bp to 2.50%' && bankAsked() === asked0 && changesOf("key = 'econ:cb:CAN:2026-10-28'")[0]?.source_id === 'bis-policy',
  'the job has not read the Bank of Canada’s series: its decision of 28 October comes from the BIS, and the calendar reads no bank’s series itself', [bocDec.result, bankAsked() - asked0]);
// The job's next hourly reading (12:30) has 4% from 5 November.
serve(BOE_DB, { body: boeTo('2026-11-05'), type: 'text/csv' });
setClock('2026-11-05T12:30:00Z'); await jobReads('GB');
setClock('2026-11-05T12:45:00Z');
const asked1 = bankAsked();
const onDay = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const boeOwn = changesOf("key = 'econ:cb:GBR:2026-11-05'");
ok(boeDec.result?.headline === 'Raised 25 bp to 4.00%' && boeDec.result.sourceId === 'boe-bank-rate' && boeDec.result.effective === '2026-11-05' && boeDec.result.retrievedAt?.startsWith('2026-11-05T12:30')
  && /^Read from the Bank of England’s own series \(Bank Rate\), 30 minutes after the decision/.test(boeDec.result.readNote || ''),
  'at 12:45 the result is posted from the job’s 12:30 copy of the bank’s series, with its retrieval time and how soon after the decision it was read', boeDec.result);
ok(onDay.recorded === 1 && boeOwn.length === 1 && boeOwn[0].source_id === 'boe-bank-rate' && boeOwn[0].grp === 'rate:GBR:2026-11-05' && /In effect from 5 November 2026, as the bank’s own series dates it/.test(boeOwn[0].detail) && bankAsked() === asked1,
  'one change on the decision day, from the bank’s series, grouped with the move the policy-rates job records (rate:GBR:2026-11-05); the calendar asked the bank nothing', boeOwn[0]);
// Weeks later the bank's series cannot be read and a BIS copy disagrees (still 3.75% here): the bank's word stands.
setClock('2026-11-24T08:00:00Z'); serve(BOE_DB, { body: boeTo('2026-11-23'), type: 'text/csv' }); await jobReads('GB');
serve(BOE_DB, { status: 404, body: 'gone' });
serve(BIS_URL, { body: bisTo('2026-11-23', (r) => (r.startsWith('D,GB,2026-11') ? r.replace(/,4$/, ',3.75') : r)), type: 'text/csv' }); await dropDisk('bis:policy:daily');
EC._test.setCalendar([boeDec]);
setClock('2026-11-24T10:00:00Z');
const disagree = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(disagree.corrected === 0 && disagree.recorded === 0 && CH.kvGet('econ:results', {})['cb:GBR:2026-11-05']?.headline === 'Raised 25 bp to 4.00%' && changesOf("key LIKE 'econ:cb:GBR:2026-11-05%'").length === 1,
  'a BIS copy that disagrees with the bank’s own series does not replace its figure, and records no correction', [disagree, CH.kvGet('econ:results', {})['cb:GBR:2026-11-05']?.headline]);
// A decision to hold (a meeting made up for this check, Thursday 26 November): not read from the row of
// the day it would take effect, which a bank may write before it decides; read once the series goes past it.
serve(BIS_URL, { body: bisCsv, type: 'text/csv' }); await dropDisk('bis:policy:daily');
serve(BOE_DB, { body: boeTo('2026-11-26'), type: 'text/csv' });
const holdDec = decision('cb:GBR:2026-11-26', 'Bank of England (MPC) rate decision', 'country:GBR', '2026-11-26T12:00:00.000Z', 8, 'boe-mpc');
EC._test.setCalendar([holdDec]);
setClock('2026-11-26T12:30:00Z'); await jobReads('GB');
setClock('2026-11-26T12:45:00Z');
await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(!holdDec.result && /a decision to hold is read once it goes past 2026-11-26, the day it takes effect/.test(holdDec.note || ''), 'on the day, a series that ends on the day of effect gives no “Held” yet', holdDec.note);
serve(BOE_DB, { body: boeTo('2026-11-27'), type: 'text/csv' });
setClock('2026-11-27T10:00:00Z'); await jobReads('GB');
setClock('2026-11-27T10:15:00Z');
await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
ok(holdDec.result?.headline === 'Held at 4.00%' && holdDec.result.sourceId === 'boe-bank-rate' && changesOf("key = 'econ:cb:GBR:2026-11-26'").length === 1, 'the next day the series goes past it: “Held at 4.00%”, from the bank’s series, once', holdDec.result);
ok(['ecb-key-rates', 'boe-bank-rate', 'boc-policy-rate', 'fred'].every((id) => G.sources.has(id)) && ['ecb-key-rates', 'boe-bank-rate', 'boc-policy-rate'].every((id) => EC.calendarSourceIds().includes(id)), 'the banks’ own series the results read are in the source list, and among the sources the calendar cites', EC.calendarSourceIds());

console.log('\nResults: a fresh install whose release calendars are read after its first results run');
// As in the integration run of 1 December 2026: the results job's first run (10 minutes after start)
// came before the agencies' calendars had been read (their jobs waited for a free slot), so the calendar
// did not list the GDP second estimate of 25 November yet. FRED was counted as read from that partial
// calendar, and the six-day-old estimate was announced as new once the BEA calendar was read.
setClock('2026-12-01T12:15:00Z'); CACHE.retryFailedNow(); NET.resetHosts();
SC._test.reset(); // a fresh install: no job has run yet
const US_CALS = ['bls-pages', 'bls', 'bea', 'census'];
const savedReadings = Object.fromEntries(US_CALS.map((id) => [id, CH.kvGet(RC.readingKey(id), null)]));
for (const k of [...US_CALS.map((id) => RC.readingKey(id)), 'econ:results', 'econ:results-seeded', 'econ:result-sources', 'econ:results-missed', 'econ:results-upgraded-at']) dbRun('DELETE FROM kv WHERE k = ?', k);
dbRun("DELETE FROM change_feed WHERE key = 'econ:rel:us-gdp:2026-11-25'"); // recorded by an earlier step of this check
serve(GDP_URL, { body: gdpCsv('4.3'), type: 'text/csv', headers: { 'last-modified': 'Wed, 25 Nov 2026 13:55:45 GMT' } });
await dropDisk(`fred:result:A191RL1Q225SBEA:${new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 27, 1)).toISOString().slice(0, 10)}`);
await EC.buildCalendar(); // the first build: banks' pages and the calendars read so far (no US one)
EC._test.setCalendar([]);
await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const seededFirst = CH.kvGet('econ:results-seeded', []);
ok(!seededFirst.includes('fred') && seededFirst.includes('bis-policy'), 'the first results run, before any US release calendar is read: FRED is not counted as read on this database yet (the BIS is: its decisions come from the banks’ pages)', seededFirst);
for (const id of US_CALS) CH.kvSet(RC.readingKey(id), savedReadings[id]);
await EC.buildCalendar(); // the US calendars are read: the build lists the second estimate of 25 November
EC._test.setCalendar(EC._test.calendar().filter((e: any) => e.id === 'rel:us-gdp:2026-11-25'));
const gdpLate = await EC.updateResults(ctxAt({ maxAgeSec: 800 }));
const gdp2 = ev('rel:us-gdp:2026-11-25');
ok(gdp2?.result?.headline?.startsWith('real GDP +4.3%') && gdpLate.recorded === 0 && gdpLate.seededSilently === 1 && changesOf("key = 'econ:rel:us-gdp:2026-11-25'").length === 0 && CH.kvGet('econ:results-seeded', []).includes('fred'),
  'once the BEA calendar is read, the six-day-old second estimate is filled in silently, not announced; FRED now counts as read', [gdp2?.result?.headline, gdpLate.recorded, gdpLate.seededSilently, CH.kvGet('econ:results-seeded', [])]);

// Windows keeps the SQLite file locked until exit, so cleanup may fail there; a leftover temp folder is harmless.
try { fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(failures ? `\n${failures} check(s) failed` : '\nAll econ checks passed');
process.exit(failures ? 1 : 0);
