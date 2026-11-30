// Offline checks for the economic & IGO calendar: time zones, hand-checked schedules and the rules
// for usual timing, results read from FRED, Eurostat and the BIS, and which releases the terminal
// reads no result for. No network: fixtures in scripts/fixtures/calendar; the loaders read a seeded
// provider cache. (Alerts, sanctions and tariffs, budgets and reserves, and the trade explorer have
// their own suites: check:alerts, check:lists, check:economy, check:web.)
// Run: npm run check:econ
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-econ-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};

const G = await imp('server/graph.ts');
const EC = await imp('server/econCalendar.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;

// ───────────────────────── Calendar ─────────────────────────
console.log('Calendar: time zones and schedules');
ok(EC.zonedToUtc('2026-11-06', '08:30', 'America/New_York') === '2026-11-06T13:30:00.000Z', '08:30 New York in November = 13:30 UTC (standard time)', EC.zonedToUtc('2026-11-06', '08:30', 'America/New_York'));
ok(EC.zonedToUtc('2026-07-02', '08:30', 'America/New_York') === '2026-07-02T12:30:00.000Z', '08:30 New York in July = 12:30 UTC (daylight time)');
ok(EC.zonedToUtc('2026-12-17', '14:15', 'Europe/Berlin') === '2026-12-17T13:15:00.000Z', 'ECB 14:15 CET = 13:15 UTC');
const ics = EC.parseIcs(fx('calendar', 'bls.ics'));
const rel = EC.usReleasesFromIcs(ics);
ok(ics.length === 5, 'iCalendar: five events, including a folded summary line', ics.length);
ok(rel.some((e: any) => e.id === 'rel:us-jobs:2026-12-04' && e.start === '2026-12-04T13:30:00.000Z' && e.importance === 9), 'jobs report from the BLS calendar: 08:30 ET (non-IANA TZID), importance 6 + 3 (United States)', rel.find((e: any) => e.indicator === 'us-jobs'));
ok(rel.some((e: any) => e.id === 'rel:us-cpi:2027-01-13'), 'folded SUMMARY line is unfolded before matching ("Consumer Price Index")');
ok(rel.some((e: any) => e.id === 'rel:us-jolts:2026-12-08' && e.start === '2026-12-08T15:00:00.000Z'), 'UTC timestamps (…Z) kept as they are');
ok(!rel.some((e: any) => /County Employment/.test(e.title)), 'releases the terminal does not grade are left out');
ok(EC.ruleDate({ kind: 'bls-jobs' }, 2026, 10) === '2026-11-06' && EC.ruleDate({ kind: 'bls-jobs' }, 2026, 11) === '2026-12-04', 'jobs-report rule: third Friday after the week containing the 12th (Nov 6, Dec 4 2026)');
ok(EC.ruleDate({ kind: 'bls-jobs' }, 2027, 0) === '2027-01-08', 'jobs-report rule moves off New Year’s Day', EC.ruleDate({ kind: 'bls-jobs' }, 2027, 0));
ok(EC.ruleDate({ kind: 'weekday-on-or-after', weekday: 3, day: 10 }, 2026, 10) === '2026-11-11', 'CPI rule: first Wednesday on or after the 10th');
ok(EC.ruleDate({ kind: 'workday-of-month', n: 1, next: true }, 2026, 10) === '2026-12-01', 'first working day of the next month (euro-area flash HICP)');
ok(EC.ruleDate({ kind: 'day', day: 20, shift: 'next-workday' }, 2026, 11) === '2026-12-21', 'PBoC LPR: the 20th, moved off a weekend (Sun 20 Dec → Mon 21 Dec)');
ok(EC.grade(6, 'x', ['country:USA']).importance === 9 && EC.grade(9, 'x', ['country:USA'], [[2, 'c']]).importance === 10 && EC.grade(0.2, 'x', []).importance === 1, 'importance = base + weight + context, kept within 1–10');
ok(EC.grade(6, 'Policy-rate decision', ['country:GBR']).importanceWhy.length === 2, 'every grade lists its reasons');
const from = new Date('2026-11-01T00:00:00Z'), to = new Date('2027-01-31T00:00:00Z');
const usual = EC._test.usualEvents(from, to, new Set(['us-jobs', 'us-cpi']));
ok(!usual.some((e: any) => e.indicator === 'us-jobs' || e.indicator === 'us-cpi'), 'US fallbacks skipped for releases the live calendar has');
ok(usual.some((e: any) => e.indicator === 'us-pce' && e.basis === 'usual-timing' && e.title.startsWith('≈')) && usual.some((e: any) => e.id === 'usual:us-gdp:2027-01-28'), 'and used (labelled ≈) for GDP and PCE, which BLS does not publish', usual.filter((e: any) => e.indicator === 'us-gdp').map((e: any) => e.id));
ok(!EC._test.usualEvents(from, to).some((e: any) => e.indicator?.startsWith('us-')), 'no US fallbacks at all by default');
ok(EC.scheduleWarnings(30).length === 0 && EC.scheduleWarnings(5000).length === EC.BANK_SCHEDULES.length, 'audit warns when a hand-entered central-bank schedule runs out');
ok(EC.calendarSourceIds().every((id: string) => G.sources.has(id)), 'every source the calendar cites is in the source list', EC.calendarSourceIds().filter((id: string) => !G.sources.has(id)));

console.log('\nCalendar: results');
const cpi = Array.from({ length: 14 }, (_, i) => ({ t: `${2025 + Math.floor((8 + i) / 12)}-${String(((8 + i) % 12) + 1).padStart(2, '0')}-01`, v: 300 + i }));
const r1 = EC.seriesResult(cpi, { fred: 'X', transform: 'yoy', unit: '% y/y', label: 'CPI' }, '2026-11-12');
ok(r1 && r1.period === '2026-10' && near(r1.actual, (313 / 301 - 1) * 100, 0.001), 'y/y from an index: Oct 2026 vs Oct 2025', r1);
ok(EC.seriesResult(cpi, { fred: 'X', transform: 'yoy', unit: '% y/y', label: 'CPI' }, '2026-12-10') === undefined, 'no result before the period’s figure is published');
ok(EC.seriesResult(cpi, { fred: 'X', transform: 'level', unit: 'k', label: 'J', lag: 2 }, '2026-12-08')?.period === '2026-10', 'JOLTS / trade: two months back');
ok(EC.seriesResult([{ t: '2026-04-01', v: 1.1 }, { t: '2026-07-01', v: 2.4 }], { fred: 'G', transform: 'level', unit: '%', label: 'GDP', quarterly: true }, '2026-10-29')?.actual === 2.4, 'quarterly GDP: the previous quarter');
const hicp = EC.parseJsonStatSeries(JSON.parse(fx('calendar', 'eurostat-hicp.json')));
ok(hicp.length === 4 && hicp.at(-1).t === '2026-10' && hicp.at(-1).v === 2.3, 'Eurostat JSON-stat: time index → values');
ok(EC.fmtResult(-12, 'k jobs') === '-12 k jobs' && EC.fmtResult(150, 'k jobs') === '+150 k jobs' && EC.fmtResult(2.345, '% y/y') === '+2.3% y/y', 'result formatting');

console.log('\nCalendar: releases whose result the terminal does not read');
const readFrom = (indicator: string) => [...new Set(usual.filter((e: any) => e.indicator === indicator).map((e: any) => String(EC.resultSourceFor?.(e))))].join();
ok(readFrom('jp-cpi') === 'undefined' && readFrom('uk-cpi') === 'undefined' && readFrom('cn-activity') === 'undefined', 'Japanese and UK inflation and China’s activity data: no result is read', [readFrom('jp-cpi'), readFrom('uk-cpi'), readFrom('cn-activity')]);
ok(readFrom('ea-hicp-flash') === 'eurostat' && readFrom('cn-lpr') === 'bis-policy' && readFrom('us-pce') === 'fred', 'euro-area flash inflation from Eurostat, China’s loan prime rate from the BIS, US PCE from FRED', [readFrom('ea-hicp-flash'), readFrom('cn-lpr'), readFrom('us-pce')]);
// Two US releases three days ago: CPI, whose figures FRED has, and real earnings, which the terminal does not read.
const day3 = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
seed('econ:bls-ics', EC.usReleasesFromIcs(EC.parseIcs(['BEGIN:VCALENDAR', ...['Consumer Price Index for Last Month', 'Real Earnings for Last Month'].flatMap((s) => ['BEGIN:VEVENT', `DTSTART;TZID=US-Eastern:${day3.replaceAll('-', '')}T083000`, `SUMMARY:${s}`, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n'))));
const fredSince = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 27, 1));
const covered = EC.expectedPeriod(day3); // the month the release reports on
const monthly = (v0: number) => { const pts: { t: string; v: number }[] = []; for (let d = new Date(fredSince); d.toISOString().slice(0, 7) <= covered; d.setUTCMonth(d.getUTCMonth() + 1)) pts.push({ t: d.toISOString().slice(0, 10), v: v0 + pts.length }); return pts; };
seed(`fred:CPIAUCSL:${fredSince.toISOString().slice(0, 10)}`, monthly(300)); seed(`fred:CPILFESL:${fredSince.toISOString().slice(0, 10)}`, monthly(310));
const fetchBefore = globalThis.fetch;
globalThis.fetch = (async () => { throw new TypeError('offline check: no network'); }) as typeof fetch;
await EC.buildCalendar();
globalThis.fetch = fetchBefore;
const shown = EC.calendarFor({ from: day3, to: day3 });
const cpiDay = shown.find((e: any) => e.id === `rel:us-cpi:${day3}`), earnDay = shown.find((e: any) => e.id === `rel:us-earnings:${day3}`);
ok(cpiDay?.resultFrom === 'fred' && cpiDay.status === 'released' && /^CPI \+[\d.]+% y\/y \(prev\. \+[\d.]+% y\/y, as revised\) · core CPI .*, as revised\) — \d{4}-\d{2}$/.test(cpiDay.result?.headline || ''), 'a release the terminal reads gets its result, and the previous figure is labelled as revised', cpiDay && { resultFrom: cpiDay.resultFrom, status: cpiDay.status, headline: cpiDay.result?.headline });
ok(earnDay && earnDay.resultFrom === undefined && earnDay.status !== 'result-pending' && !earnDay.result, 'a release the terminal does not read is not waiting for a result, so it is never shown as “not published”', earnDay && { resultFrom: earnDay.resultFrom, status: earnDay.status });


fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll econ checks passed');
process.exitCode = failures ? 1 : 0;
