// Offline checks for budgets and reserves: fiscal years, US Treasury Fiscal Data and the Monthly
// Treasury Statement, the IMF general-government table, Eurostat COFOG, JODI oil and USDA grain
// files (zip streaming), EIA, AGSI+ and the strategic-reserve notes; and how they keep themselves
// current with stubbed answers and no page request: COFOG's newest year with figures, the Treasury's
// own files (current.json, the year archives, January's current-month file, the TextView page after a
// 404, on a pinned clock), the World Bank's series range and editions, the release watch (World Bank,
// IMF Outlook, FOMC projections, income groups), JODI and USDA asked conditionally, the SPR from the
// EIA's keyless weekly table, and the key gas storage needs. Fixtures in
// scripts/fixtures/{budget,reserves,worldbank,markets} (real answers of 1 Dec 2026 where named).
// Run: npm run check:economy
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the day after the newest close in the fixtures (the Treasury's 7 December 2026); the Treasury blocks move it: the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-08T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-economy-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};

const CH = await imp('server/changes.ts');
const B = await imp('server/budgets.ts');
const R = await imp('server/reserves.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;

// ───────────────────────── Budgets ─────────────────────────
console.log('\nBudgets');
const at = new Date('2026-11-05T12:00:00Z');
const fyUS = B.fiscalYear('USA', at), fyJP = B.fiscalYear('JPN', at), fyGB = B.fiscalYear('GBR', at), fyDE = B.fiscalYear('DEU', at), fyAU = B.fiscalYear('AUS', at);
ok(fyUS.current === 'FY2027' && fyUS.start === '2026-10-01' && fyUS.end === '2027-09-30' && fyUS.runs === 'October–September', 'US fiscal year named after the year it ends (FY2027 = Oct 2026–Sep 2027)', fyUS);
ok(fyJP.current === 'FY2026' && fyJP.end === '2027-03-31' && fyGB.current === '2026–27' && fyAU.current === '2026–27' && fyAU.runs === 'July–June', 'Japan names it after the start year; the UK and Australia write both years');
ok(fyDE.current === '2026' && fyDE.start === '2026-01-01' && fyDE.end === '2026-12-31', 'calendar-year budgets elsewhere', fyDE);
const fx2 = (f: string) => JSON.parse(fx('budget', f));
const debt = B.parseDebtToPenny(fx2('debt-to-penny.json'));
ok(debt.latest.date === '2026-11-03' && near(debt.latest.total, 38324691357802.34, 1) && debt.yearAgo.date === '2025-11-03', 'Debt to the Penny: latest day and the same day a year earlier (string amounts)', debt);
const intr = B.parseInterestExpense(fx2('interest-expense.json'));
ok(intr.date === '2026-09-30' && intr.fytdPublic === 950e9 && intr.fytdTotal === 1150e9 && near(intr.yearAgoFytdPublic, 760e9, 1), 'interest expense: fiscal year to date on debt held by the public, and a year earlier', intr);
const avg = B.parseAvgRates(fx2('avg-interest-rates.json'));
ok(avg.date === '2026-10-31' && avg.marketable === 3.402 && avg.bills === 3.952 && avg.all === 3.355, 'average interest rates: latest month by security', avg);
const mts = Array.from({ length: 24 }, (_, i) => { const d = new Date(Date.UTC(2024, 9 + i, 1)); return { t: d.toISOString().slice(0, 10), v: d.getUTCMonth() === 3 ? 200000 : -180000 }; });
const tot = B.fiscalTotals(mts);
ok(tot.fy === 'FY2026' && tot.months === 12 && tot.fytd === 200000 - 11 * 180000 && tot.lastFy === 'FY2025' && tot.lastFyTotal === 200000 - 11 * 180000, 'Monthly Treasury Statement: fiscal-year totals (October–September)', tot);
const tot2 = B.fiscalTotals(mts.slice(0, 14));
ok(tot2.fy === 'FY2026' && tot2.months === 2 && tot2.prevFytd === -360000 && tot2.lastFyTotal === 200000 - 11 * 180000, 'early in a fiscal year: months so far, compared with the same months a year earlier', tot2);
const cof = B.jsonStatRows(fx2('eurostat-cofog.json'));
ok(cof.length === 5 && cof.find((r: any) => r.dims.cofog99 === 'GF10')?.value === 20.1 && cof.every((r: any) => r.dims.geo === 'DE' && r.dims.time === '2024'), 'Eurostat JSON-stat: flat index → every dimension’s code (missing values skipped)', cof);
const codes = B.pickFiscalCodes(fx2('imf-indicators.json').indicators);
ok(codes.revenue === 'GGR_G01_GDP_PT' && codes.expenditure === 'G_X_G01_GDP_PT' && codes.primary === 'GGXONLB_G01_GDP_PT', 'IMF Fiscal Monitor codes found by label (not the historical or cyclically adjusted series)', codes);
seed('imf:fm-codes:v1', codes);
const yr = new Date().getUTCFullYear(); const ys = (vals: number[]) => Object.fromEntries(vals.map((v, i) => [String(yr - 3 + i), v]));
seed('imf:GGR_G01_GDP_PT', { USA: ys([30.1, 30.4, 30.2, 30.6, 30.8]) }); seed('imf:G_X_G01_GDP_PT', { USA: ys([37.9, 37.8, 37.6, 37.9, 38.0]) });
seed('imf:GGXONLB_G01_GDP_PT', { USA: ys([-4.0, -3.6, -3.3, -3.2, -3.0]) }); seed('imf:GGXCNL_NGDP', { USA: ys([-7.8, -7.4, -7.4, -7.3, -7.2]) }); seed('imf:GGXWDG_NGDP', { USA: ys([118.7, 120.8, 122.3, 124.1, 126.0]) });
const imf = await B.imfBudget('USA');
const intRow = imf.rows.find((r: any) => r.key === 'interest');
ok(imf.rows.map((r: any) => r.key).join() === 'revenue,expenditure,balance,primary,interest,debt' && near(intRow.values[String(yr)], 4.1, 1e-9), 'IMF table: revenue, spending, balances, debt; net interest = primary − overall balance', imf.rows.map((r: any) => r.key));
seed('budget:us-debt:v1', debt); seed('budget:us-interest:v1', intr); seed('budget:us-avg-rates:v1', avg);
const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 27, 1)).toISOString().slice(0, 10); // as budgets.ts asks FRED: a start date that moves monthly
seed(`fred:MTSDS133FMS:${since}`, mts); seed(`fred:MTSR133FMS:${since}`, mts.map((p) => ({ ...p, v: 400000 }))); seed(`fred:MTSO133FMS:${since}`, mts.map((p) => ({ ...p, v: 400000 - p.v })));
CH.kvSet('budget:us-debt-tn', 37);
const usb = await B.budgetFor('country:USA');
ok(usb.us.debt.latest.total > 38e12 && usb.us.mts.deficit.lastFyTotal === 200000 - 11 * 180000 && usb.us.rates.marketable === 3.402 && usb.fiscalYear.current.startsWith('FY'), 'US profile: debt, deficits, interest and fiscal year together', { fy: usb.fiscalYear?.current, mts: usb.us?.mts?.deficit });
ok(CH.recentChanges({ kinds: ['data'] }).some((c: any) => /US federal debt passed \$38 trillion/.test(c.title)), 'crossing another trillion of federal debt becomes a change');
ok(usb.cofog === null && (await B.cofogFor('country:JPN')) === null, 'spending by function only for EU and EFTA members (and the EU)');
seed('eurostat:cofog:DE:v2', { year: '2024', items: Object.keys(B.COFOG).map((c) => ({ code: c, label: B.COFOG[c], value: cof.find((r: any) => r.dims.cofog99 === c)?.value })).filter((x: any) => x.value != null), provisional: false, updated: '2026-10-21' });
// The US fiscal job: an older copy of any part (here the interest figures) is not fresh, and the detail says which.
const CAe = await imp('server/cache.ts'); const SCe = await imp('server/schedule.ts');
await CAe._test.forget('budget:us-interest:v1'); seed('budget:us-interest:v1', intr, new Date(Date.now() - 3 * 86400_000).toISOString());
B.startBudgets(); const fj = await SCe.runJobNow('us-fiscal');
ok(fj.lastOutcome === 'stale' && /older copy: interest/.test(fj.detail || '') && !/older copy: .*average rates/.test(fj.detail || ''), 'US fiscal job: an older copy of the interest figures makes the run not fresh, and the detail names that part', { outcome: fj.lastOutcome, detail: fj.detail });
const de = await B.cofogFor('country:DEU');
ok(de.year === '2024' && de.items.find((x: any) => x.code === 'GF10')?.label === 'Social protection' && !de.items.some((x: any) => x.code === 'GF02'), 'Germany: COFOG divisions with labels (Eurostat geo code from ISO2)', de);

// ───────────────────────── Reserves ─────────────────────────
console.log('\nReserves & stocks');
const zbuf = (f: string) => fs.readFileSync(path.join('scripts/fixtures/reserves', f));
const stored: string[] = []; await R.zipLines(zbuf('stored.zip'), (l: string) => stored.push(l));
ok(stored.length === 3 && R.csvCells(stored[2]).join('|') === '3|4,5', 'zip (stored) read line by line; quoted CSV cells', stored);
const jcol = R.jodiCollector('2024-05'); const entry = await R.zipLines(zbuf('jodi-primary.zip'), (l: string) => jcol.line(l));
const oilRes = jcol.result();
ok(entry === 'NewProcedure_Primary_CSV.csv', 'zip (deflate): the CSV entry is picked, not the README', entry);
ok(oilRes.JPN?.latest.month === '2026-08' && oilRes.JPN.latest.stocks === 85000 && oilRes.JPN.latest.days === 34 && oilRes.JPN.yearAgo?.stocks === 90000 && oilRes.JPN.history.length === 3, 'JODI: latest closing stocks (thousand barrels, not tonnes), days of refinery intake, a year earlier', oilRes.JPN);
ok(oilRes.DEU?.latest.stocks === 60000 && oilRes.DEU.latest.days === 33 && oilRes.USA?.latest.production === 13600, 'total crude preferred over crude alone; production kept', oilRes.DEU);
ok(!oilRes.CHN && !oilRes.FRA && !oilRes.SAU, 'countries without reported stocks, old months and empty values left out', Object.keys(oilRes));
const pcol = R.psdCollector(2024); await R.zipLines(zbuf('usda-psd.zip'), (l: string) => pcol.line(l));
const gr = pcol.result();
const chw = gr.wheat.rows.find((r: any) => r.place === 'country:CHN');
ok(gr.wheat.year === '2026' && gr.wheat.prevYear === '2025' && chw.stocks === 130000 && chw.ratio === 86.7 && chw.production === 140000 && gr.wheat.prev['country:CHN'] === 128000, 'USDA PSD: ending stocks, stocks-to-use, production; the year before', chw);
ok(gr.wheat.rows.some((r: any) => r.place === 'igo:eu') && gr.wheat.rows.some((r: any) => r.place === 'country:KOR') && gr.wheat.world.stocks === 187500, 'USDA names ("European Union", "Korea, South"); world totals', gr.wheat.world);
ok(gr.rice.rows.length === 2 && gr.corn.rows[0].place === 'country:CHN' && !Object.keys(gr).includes('barley'), 'rice (milled) and corn; other grains ignored');
const eia = R.parseEiaStocks(JSON.parse(zbuf('eia-stocks.json').toString()));
ok(eia.spr.length === 3 && eia.spr.at(-1).v === 410500 && eia.spr.at(-2).v === 410100 && eia.commercial[0].v === 421000, 'EIA API: SPR and commercial crude series (numbers or strings)', eia);
const ag = R.parseAgsi(JSON.parse(zbuf('agsi-de.json').toString()));
ok(ag.full === 91.3 && near(ag.twh, 229.45, 0.01) && ag.day === '2026-11-03', 'AGSI+: % full, TWh in storage, gas day', ag);
ok(R.oilProgramme('DEU').length === 3 && R.oilProgramme('USA').length === 2 && R.oilProgramme('CHN').length === 1 && R.oilProgramme('BRA').length === 0, 'strategic reserve notes: national programme, EU directive, IEA obligation');
R._test.setOil(oilRes); R._test.setGrains(gr);
const ol = R.reservesLayer('oil-days'); const gl = R.reservesLayer('grain-wheat');
ok(ol.values.JPN?.value === 34 && R.reservesLayer('oil-stocks').values.USA?.value === 820 && gl.values.CHN?.value === 86.7 && !('igo:eu' in gl.values), 'map: oil days or barrels; grain stocks-to-use by country', { ol: ol.values, gl: gl.values });
const ws = R.stocksForCommodity('commodity:wheat');
ok(ws.rows[0].id === 'country:CHN' && ws.rows[0].share === 69.3 && ws.year === '2026' && R.stocksForCommodity('commodity:crude-oil').rows[0].id === 'country:USA', 'commodity profiles: largest holders with world shares', ws.rows.slice(0, 2));
seed(`wb:country:JPN:${['FI.RES.TOTL.CD', 'FI.RES.XGLD.CD', 'FI.RES.TOTL.MO'].join(',')}`, [{ code: 'FI.RES.TOTL.CD', label: 'x', unit: 'USD', series: [], latest: { period: '2024', value: 1.23e12 }, sourceId: 'world-bank-wdi' }]);
const jp = await R.reservesFor('country:JPN');
ok(jp.oil.latest.stocks === 85000 && jp.programme.length === 2 && jp.fx.indicators.length === 1 && !jp.us, 'Japan profile: oil stocks, reserve programme notes, FX reserves');
seed('reserves:eia-spr:v1', eia); process.env.EIA_API_KEY = 'test-key';
ok((await R.reservesFor('country:USA')).us?.via === 'EIA API', 'with EIA_API_KEY the EIA API is used'); delete process.env.EIA_API_KEY;
ok((await R.reservesLayer('grain-sorghum')).error === 'Unknown layer' && (await R.gasLayer()).error?.includes('AGSI_API_KEY'), 'gas storage explains the free key it needs');


// ───────────────────────── Keeping itself current: stubbed answers, no page request ─────────────────────────
const NETe = await imp('server/net.ts'); const LIVE = await imp('server/live.ts'); const P = await imp('server/providers.ts'); const { USER_AGENT } = await imp('server/config.ts');
const RW = await imp('server/releaseWatch.ts'); const Mk = await imp('server/markets.ts'); const We = await imp('server/web/weights.ts');
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
/** Forget the copy held under `key`, in memory and on disk. The cache writes its disk copy in the background
 *  (server/cache.ts writeCopy): wait for that write first, else it can land after the delete and the next
 *  reading finds the old copy (seen on a busy machine: the weekly EU job read 2024 twice). */
const clearKey = async (key: string) => { await CAe._test.forget(key); fs.rmSync(cacheFile(key), { force: true }); };
/** Make the copy held under `key` `ms` old (as if read that long ago): the cache writes its file in the
 *  background, so wait for a whole one first. */
async function ageCopy(key: string, ms: number) {
  await CAe._test.forget(key);
  for (let i = 0; i < 100; i++) { try { const f = JSON.parse(fs.readFileSync(cacheFile(key), 'utf8')); f.fetchedAt = new Date(Date.now() - ms).toISOString(); fs.writeFileSync(cacheFile(key), JSON.stringify(f)); return; } catch { await new Promise((r) => setTimeout(r, 20)); } }
  throw new Error(`no copy of ${key}`);
}
type Answer = { status?: number; body: string | Buffer; headers?: Record<string, string> };
const routes: [RegExp, (url: string, init: any) => Answer][] = [];
const asked: string[] = [];
const route = (re: RegExp, fn: (url: string, init: any) => Answer) => routes.unshift([re, fn]);
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u); asked.push(url);
  const r = routes.find(([re]) => re.test(url));
  if (!r) throw new Error(`offline check: no network (${url})`);
  const a = r[1](url, init || {});
  return new Response(a.status === 304 ? null : a.body, { status: a.status ?? 200, headers: a.headers || {} });
}) as typeof fetch;
const hdr = (init: any, name: string) => { const h = init?.headers || {}; const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase()); return k ? h[k] : undefined; };
const count = (re: RegExp) => asked.filter((u) => re.test(u)).length;

console.log('\nCOFOG: the newest year with figures');
const cofogFx = JSON.parse(fx('budget', 'cofog-de-ltp3.json'));
let cofogAnswer = () => JSON.stringify(cofogFx);
/** Eurostat's answer for the last year alone, as it was on 21 Oct 2026: the 2025 slots, all empty. */
const lastYearOnly = () => JSON.stringify({ ...cofogFx, size: [...cofogFx.size.slice(0, -1), 1], dimension: { ...cofogFx.dimension, time: { ...cofogFx.dimension.time, category: { index: { 2025: 0 }, label: { 2025: '2025' } } } }, value: {}, status: {} });
route(/ec\.europa\.eu\/eurostat\/api\/dissemination\/statistics\/1\.0\/data\/gov_10a_exp/, (url) => ({ body: /lastTimePeriod=1(&|$)/.test(url) ? lastYearOnly() : cofogAnswer(), headers: { 'content-type': 'application/json' } }));
await clearKey('eurostat:cofog:DE:v2');
const de2 = await B.cofogFor('country:DEU', { maxAgeSec: 600, grace: 0 });
ok(de2.year === '2024' && de2.items.find((x: any) => x.code === 'TOTAL')?.value === 49.4 && de2.provisional && de2.updated === '2026-10-21' && !de2.stale && count(/lastTimePeriod=3/) === 1,
  'Eurostat opened 2025 with no values: the last three years are asked for and 2024, the newest year with a total, is used (marked provisional, with Eurostat’s update date)', { year: de2.year, provisional: de2.provisional, updated: de2.updated });
// 2025 partly filled (a few functions, no total yet): 2024 is still the newest whole year.
const partial = JSON.parse(JSON.stringify(cofogFx)); let addedPart = 0;
for (const [k, v] of Object.entries<any>(cofogFx.value)) { const i = Number(k); const fn = Object.keys(cofogFx.dimension.cofog99.category.index).find((c) => cofogFx.dimension.cofog99.category.index[c] === Math.floor(i / 3)); if (i % 3 === 1 && fn && fn !== 'TOTAL' && addedPart < 4) { partial.value[String(i + 1)] = v; addedPart++; } }
cofogAnswer = () => JSON.stringify(partial);
const dePart = await B.cofogFor('country:DEU', { maxAgeSec: 0, grace: 0 });
ok(addedPart === 4 && dePart.year === '2024' && !dePart.stale, 'a year with some functions but no total yet is not the newest year: 2024 stays', { addedPart, year: dePart.year });
const emptied = { ...cofogFx, value: {}, status: {} };
cofogAnswer = () => JSON.stringify(emptied);
const de3 = await B.cofogFor('country:DEU', { maxAgeSec: 0, grace: 0 });
ok(de3.year === '2024' && de3.stale && de3.items.length === de2.items.length, 'an answer with no year of figures is a failure: the last good copy is served, labelled stale', { year: de3.year, stale: de3.stale });
// The EU aggregate, weekly: a new year is one change; the first reading is the starting point.
cofogAnswer = () => JSON.stringify(cofogFx);
await clearKey('eurostat:cofog:EU27_2020:v2'); CH.kvSet('cofog:eu:year', null);
const eu1 = await B.refreshEuSpending({ maxAgeSec: 600 });
const with2025 = JSON.parse(JSON.stringify(cofogFx));
// The 2025 slots filled in: the same figures one year on (index of time is the last dimension).
for (const [k, v] of Object.entries<any>(cofogFx.value)) { const i = Number(k); if (i % 3 === 1) with2025.value[String(i + 1)] = v + 0.1; }
cofogAnswer = () => JSON.stringify(with2025);
await clearKey('eurostat:cofog:EU27_2020:v2');
const eu2 = await B.refreshEuSpending({ maxAgeSec: 600 });
ok(eu1.recorded === 0 && eu1.year === '2024' && eu2.year === '2025' && eu2.recorded === 1 && !!CH.getChange('cofog:eu:2025'), 'the weekly EU job: a first reading announces nothing; the year Eurostat fills in 2025 is one change', { eu1: [eu1.year, eu1.recorded], eu2: [eu2.year, eu2.recorded] });
ok(!/Found after/.test(CH.getChange('cofog:eu:2025')?.detail || ''), 'found on time: not marked late');
// The same, found by a round that came more than a week after the last fresh one (the terminal was off).
const with2026 = JSON.parse(JSON.stringify(with2025)); for (const [k, v] of Object.entries<any>(with2025.value)) { const i = Number(k); if (i % 3 === 2) { with2026.value[String(i)] = v; with2026.value[String(i - 1)] = v - 0.1; } }
with2026.dimension = { ...with2025.dimension, time: { ...with2025.dimension.time, category: { index: { 2024: 0, 2025: 1, 2026: 2 }, label: { 2024: '2024', 2025: '2025', 2026: '2026' } } } };
cofogAnswer = () => JSON.stringify(with2026); await clearKey('eurostat:cofog:EU27_2020:v2');
const offSince = Date.now() - 9 * 86400_000;
const eu3 = await B.refreshEuSpending({ maxAgeSec: 600, lateSince: offSince });
const late26 = CH.getChange('cofog:eu:2026');
ok(eu3.year === '2026' && eu3.recorded === 1 && /Found after the terminal was not running/.test(late26?.detail || '') && late26?.importance === 2, 'a new year found after the terminal was off for more than a week: one change, marked as found late, one point less important', { year: eu3.year, detail: late26?.detail, importance: late26?.importance });

// Through the weekly job, as the scheduler runs it: a round a few minutes after it was due (ctx.gapMs is
// almost never 0) is on time; one that missed a whole week is late.
{
  const relabel = (j: any, years: string[]) => ({ ...j, dimension: { ...j.dimension, time: { ...j.dimension.time, category: { index: Object.fromEntries(years.map((y, i) => [y, i])), label: Object.fromEntries(years.map((y) => [y, y])) } } } });
  const runEu = async (years: string[], sinceFresh: number) => {
    cofogAnswer = () => JSON.stringify(relabel(with2026, years)); await clearKey('eurostat:cofog:EU27_2020:v2');
    const st = SCe._test.state('eu-spending'); st.lastFreshAt = Date.now() - sinceFresh; st.lastOkAt = st.lastFreshAt;
    return SCe.runJobNow('eu-spending');
  };
  const j27 = await runEu(['2025', '2026', '2027'], 7 * 86400_000 + 5 * 60_000);
  const c27 = CH.getChange('cofog:eu:2027');
  const j28 = await runEu(['2026', '2027', '2028'], 15 * 86400_000);
  const c28 = CH.getChange('cofog:eu:2028');
  ok(j27.lastOutcome === 'fresh' && !!c27 && !/Found (after|late)/.test(c27.detail || '') && c27.importance === 3 && !!c28 && /Found late: its source could not be read since/.test(c28.detail || '') && c28.importance === 2,
    'the weekly job: a new year found by a round five minutes after it was due is on time; one found after a fortnight without a fresh round (the terminal running) is marked late: its source could not be read', { onTime: c27?.detail?.slice(-80), late: c28?.detail?.slice(-80) });
  cofogAnswer = () => JSON.stringify(cofogFx);
}

console.log('\nUS fiscal: read within the round, pages told only when the figures change');
LIVE.flush();
const sig1 = B.fiscalSig(await B.usFiscal());
ok(typeof sig1 === 'string' && sig1 === B.fiscalSig(await B.usFiscal()), 'the figures’ fingerprint is the same for the same figures');

console.log('\nTreasury: the empty new-year file');
const t26 = P.parseTreasuryCsv(fx('budget', 'treasury-2026.csv'));
const tEmpty = P.parseTreasuryCsv('');
const tc = P.treasuryCurveFrom(tEmpty, t26, 2027, 0);
ok(tEmpty.length === 0 && tc.latest.date === '2026-11-30' && tc.latest.points.find((p: any) => p.years === 10)?.value === 4.93 && /no close for 2027 yet/.test(tc.note || '') && tc.tenRecent.length >= 10,
  'on 1 January the new year’s file is empty (0 bytes): last year’s rows are the latest, said so, and no error is thrown', { latest: tc.latest.date, note: tc.note });
let thrown = ''; try { P.treasuryCurveFrom([], [], 2027, 0); } catch (e: any) { thrown = e.message; }
ok(/hold no yields/.test(thrown), 'with neither year’s rows it fails (the last good copy stays)', thrown);
let midYear = ''; try { P.treasuryCurveFrom([], t26, 2027, 5); } catch (e: any) { midYear = e.message; }
ok(/held no yields: an empty answer outside January/.test(midYear), 'in any other month an empty file for this year is a failure, not last December’s curve passing for a fresh one', midYear);
// The Treasury's own files, through the loader, on a pinned clock (the days are the fixtures'):
// current.json every round, the year's archive only when it can hold something new, last year's weekly,
// the current-month file in January only, and the TextView page after a 404, at most once a day.
console.log('\nTreasury: current.json, the year archives and the current-month file');
{
  const curFx = fx('budget', 'treasury-current.json'), cur0 = JSON.parse(curFx);
  const pc = P.parseTreasuryCurrent(curFx);
  ok(pc.date === '2026-12-04' && pc.points.length === 13 && pc.points.find((p: any) => p.years === 10)?.value === 5.01 && !pc.points.some((p: any) => /1\.5/.test(p.label)) && pc.publishedAt === '2026-12-04T20:46:57.759Z',
    'current.json (4 Dec 2026): the close of the effective date, the strings read as numbers, “1.5 Month” left out as in the archives', pc);
  const why = (j: unknown) => { try { P.parseTreasuryCurrent(JSON.stringify(j)); return ''; } catch (e: any) { return e.message as string; } };
  const noTen = { ...cur0, current: { ...cur0.current, '10 Yr': 'N/A' } };
  ok(/says its close for 2026-12-04 is not complete/.test(why({ ...cur0, complete: false })) && /not the par yield curve/.test(why({ ...cur0, legacy_type: 'daily_treasury_bill_rates' })) && /no effective date/.test(why({ ...cur0, effective_date: '12/04/2026' })) && /has no 10-year yield/.test(why(noTen)),
    'current.json is used only when it says it is complete, is the par curve’s, has a date and a 10-year number (as the Treasury’s own page requires)');
  const tvFx = fx('budget', 'treasury-textview.madeup.html');
  const tv = P.parseTreasuryTextView(tvFx);
  const tvQuoted = P.parseTreasuryTextView('<div data-dfu-textview-api-base="/api/v2/rates/" data-dfu-textview-chart-base=\'/rates/charts\'>');
  const tvAway = P.parseTreasuryTextView('<div data-dfu-textview-api-base=//elsewhere.example/api data-dfu-textview-chart-base=https://elsewhere.example/x>');
  ok(tv.apiBase === '/api/rates' && tv.chartBase === '/resource-center/data-chart-center/interest-rates' && tvQuoted.apiBase === '/api/v2/rates' && tvQuoted.chartBase === '/rates/charts' && !tvAway.apiBase && !tvAway.chartBase,
    'the TextView page’s two bases, quoted or not; a place on another site is not taken', { tv, tvQuoted, tvAway });

  const RealDate = Date; let offset = 0;
  class PinnedDate extends RealDate {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  }
  // The network gate spaces requests by the clock: moved back, it would wait for the real time.
  const setClock = (iso: string) => { offset = RealDate.parse(iso) - RealDate.now(); NETe.resetHosts(); };
  const KEYS = ['treasury:curve', 'treasury:current', 'treasury:current-month', 'treasury:curve:2025', 'treasury:curve:2026', 'treasury:curve:2027', 'treasury:curve:2028'];
  const forgetAll = async () => { await CAe.pendingWrites(); for (const k of KEYS) await clearKey(k); CH.kvSet('treasury:paths', null); CH.kvSet('treasury:missing', null); CAe.retryFailedNow('treasury'); };
  const notFound = fx('budget', 'treasury-not-found.madeup.html');
  const DEFAULT = { api: '/api/rates', chart: '/resource-center/data-chart-center/interest-rates' };
  type TsyFile = { status: number; body: string; etag?: string; type?: string } | undefined;
  /** What the stub serves: the bases the files are under now, each file (with its ETag), and the TextView page
   *  (at its public address only). */
  const tsy = { bases: { ...DEFAULT }, current: undefined as TsyFile, archives: {} as Record<string, TsyFile>, month: undefined as TsyFile, textView: tvFx, legacy: 0 };
  const log: { url: string; status: number; inm?: string; ua?: string }[] = [], all: string[] = [];
  route(/^https:\/\/home\.treasury\.gov\//, (url, init) => {
    const p = new URL(url).pathname;
    const answer = (f: TsyFile): Answer => {
      if (!f || f.status === 404) return { status: 404, body: notFound, headers: { 'content-type': 'text/html' } };
      if (f.status !== 200) return { status: f.status, body: 'Internal Server Error', headers: { 'content-type': 'text/plain' } };
      if (f.etag && hdr(init, 'If-None-Match') === f.etag) return { status: 304, body: '', headers: { etag: f.etag } };
      return { body: f.body, headers: { 'content-type': f.type || 'text/csv', ...(f.etag ? { etag: f.etag } : {}) } };
    };
    const arch = p.match(/^(.*)\/daily-treasury-rate-archives\/par-yield-curve-rates-(\d{4})\.csv$/);
    const a: Answer = /daily-treasury-rates\.csv/.test(url) ? (tsy.legacy++, answer(undefined))
      : p === `${tsy.bases.api}/daily_treasury_yield_curve/current.json` ? answer(tsy.current && { ...tsy.current, type: 'application/json' })
      : arch && arch[1] === tsy.bases.chart ? answer(tsy.archives[arch[2]])
      : p === `${tsy.bases.chart}/current-month/par-yield-curve/csv/current-month.csv` ? answer(tsy.month)
      : p === `${DEFAULT.chart}/TextView` ? { body: tsy.textView, headers: { 'content-type': 'text/html' } }
      : answer(undefined);
    log.push({ url, status: a.status ?? 200, inm: hdr(init, 'If-None-Match'), ua: hdr(init, 'User-Agent') }); all.push(url);
    return a;
  });
  const asks = (re: RegExp) => log.filter((x) => re.test(x.url)).length;
  const ten = (c: any) => c?.points?.find((p: any) => p.years === 10)?.value;
  /** current.json for another day: the fixture with its dates and 10-year value changed (made up). */
  const curFor = (day: string, tenYr: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ...cur0, published_at: `${day}T20:46:57.759Z`, effective_date: day, current: { ...cur0.current, Date: `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`, '10 Yr': tenYr }, ...extra });
  const a26 = fx('budget', 'treasury-par-yield-curve-rates-2026.csv');
  const [head26, ...rows26] = a26.trim().split('\n');
  const file = (...lines: string[]) => `${lines.join('\n')}\n`;
  const ETAG = '"265ea5ecad68777ac77f18e5a49e2851"';
  /** A read that throws (with no copy to fall back on) counts as a failed check, not a crash. */
  const threw = (e: any) => ({ stale: true, problem: `threw: ${e?.message || e}`, latest: {} as any, data: { latest: {} as any, problem: `threw: ${e?.message || e}` } });
  const usT = (o: object): Promise<any> => P.usTreasuryCurve(o).catch(threw);
  const usY = (o: object): Promise<any> => Mk.yieldCurve('USA', o).catch(threw);
  (globalThis as any).Date = PinnedDate;
  try {
    await forgetAll();
    setClock('2026-12-07T21:00:00Z');
    tsy.current = { status: 200, body: curFx, etag: ETAG };
    tsy.archives['2026'] = { status: 200, body: file(head26, ...rows26.filter((l) => !l.startsWith('12/04/2026'))), etag: 'W/"355b3fd0-a"' };
    tsy.archives['2025'] = { status: 200, body: fx('budget', 'treasury-par-yield-curve-rates-2025.madeup.csv'), etag: 'W/"2025-a"' };
    const ra = await usT({ maxAgeSec: 3300, grace: 0 });
    ok(!ra.stale && !ra.data.problem && ra.data.latest.date === '2026-12-04' && ten(ra.data.latest) === 5.01 && ra.data.previous?.date === '2026-12-03' && ten(ra.data.previous) === 5.08 && ra.data.yearAgo?.date === '2025-12-04' && asks(/par-yield-curve-rates-2026\.csv/) === 1 && asks(/current\.json/) === 1,
      '(a) the 2026 archive ends at 3 Dec and current.json says 4 Dec: the archive is asked, and current.json’s close is the latest (5.01) against 3 Dec’s 5.08; a year earlier comes from 2025’s file', { latest: ra.data.latest?.date, ten: ten(ra.data.latest), previous: ra.data.previous?.date, yearAgo: ra.data.yearAgo?.date, problem: ra.data.problem, log });

    // The next round, a few minutes on: the archive still ends before current.json's close, so it is asked again (now with 4 Dec).
    setClock('2026-12-07T21:04:00Z'); log.length = 0;
    tsy.archives['2026'] = { status: 200, body: a26, etag: 'W/"355b3fd0-b"' };
    const ra2 = await usT({ maxAgeSec: 120, grace: 0 });
    ok(!ra2.stale && ra2.data.latest.date === '2026-12-04' && log.length === 2 && asks(/par-yield-curve-rates-2026\.csv/) === 1 && log.find((x) => /current\.json/.test(x.url))?.status === 304,
      '(a′) the next round asks the 2026 archive again, as it ended before current.json’s close (current.json answers 304); it now holds 4 Dec', log.map((x) => `${x.status} ${x.url.slice(-40)}`));

    // (b) An hour on (past market-watch's 3300 s): one request, answered 304.
    setClock('2026-12-07T22:01:00Z'); log.length = 0;
    const rb = await usT({ maxAgeSec: 3300, grace: 0 });
    ok(log.length === 1 && log[0].url === `https://home.treasury.gov${DEFAULT.api}/daily_treasury_yield_curve/current.json` && log[0].inm === ETAG && log[0].status === 304 && log[0].ua === USER_AGENT && !rb.stale && JSON.stringify(rb.data) === JSON.stringify(ra2.data),
      '(b) an hour on, exactly one request: current.json with If-None-Match "265ea5ec…" and the terminal’s User-Agent, answered 304; no archive asked, the same curve', log);

    // (g) current.json says its close is not complete: the read fails, the curve held stays in use, and the reason is named.
    setClock('2026-12-07T22:10:00Z'); log.length = 0;
    tsy.current = { status: 200, body: curFor('2026-12-07', '5.03', { complete: false }), etag: '"g-incomplete"' };
    const rg = await usT({ maxAgeSec: 300, grace: 0 });
    const ug = await usY({ maxAgeSec: 300, grace: 0 });
    ok(rg.stale && rg.data.latest.date === '2026-12-04' && /current\.json says its close for 2026-12-07 is not complete: the curve read 2026-12-07 22:01 UTC is in use/.test(rg.data.problem || '') && ug.stale && ug.problem === rg.data.problem && ug.latest.date === '2026-12-04',
      '(g) current.json with complete: false is not used: the curve held stays in use, labelled stale, and the reason is named (also through yieldCurve)', { stale: rg.stale, problem: rg.data.problem, ugProblem: ug.problem });

    // (f) (F6) Last year's archive, due again (its copy is over a week old), answers 500: the round is not fresh and names 2025.
    tsy.current = { status: 200, body: curFx, etag: ETAG };
    await ageCopy('treasury:curve:2025', 8 * 86400_000).catch(() => { /* no copy: the checks below say so */ });
    tsy.archives['2025'] = { ...tsy.archives['2025']!, status: 500 };
    setClock('2026-12-07T23:00:00Z'); log.length = 0;
    const rf = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(rf.stale && /The Treasury’s file for 2025 could not be read \(500 from home\.treasury\.gov\): its copy read 2026-11-29 \d\d:\d\d UTC is in use/.test(rf.problem || '') && rf.latest.date === '2026-12-04' && asks(/rates-2025\.csv/) === 1,
      '(f) last year’s archive answers 500 while a copy is held: the curve is not current, and the problem names the file for 2025', { stale: rf.stale, problem: rf.problem, log: log.map((x) => `${x.status} ${x.url.slice(-30)}`) });
    // Ten minutes on (the next market-watch round): the copy with a problem is not kept for the hour; 2025's file is asked again and answers.
    tsy.archives['2025'] = { ...tsy.archives['2025']!, status: 200 };
    setClock('2026-12-07T23:10:00Z'); log.length = 0;
    const rf2 = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(!rf2.stale && !rf2.problem && asks(/rates-2025\.csv/) === 1,
      '(f) ten minutes on, the next round asks 2025’s file again (a copy with a problem is kept four minutes at most), and once it answers the curve is current', { stale: rf2.stale, problem: rf2.problem, log: log.map((x) => `${x.status} ${x.url.slice(-30)}`) });

    // (h) current.json answers 404 at the place held: the TextView page names new bases, and the file is asked there.
    setClock('2026-12-08T21:00:00Z'); log.length = 0;
    const MOVED = { api: '/api/v2/rates', chart: '/resource-center/data-chart-center/interest-rates/v2' };
    tsy.bases = { ...MOVED };
    tsy.textView = tvFx.replace(`=${DEFAULT.api} `, `=${MOVED.api} `).replace(`=${DEFAULT.chart}>`, `=${MOVED.chart}>`);
    tsy.current = { status: 200, body: curFor('2026-12-07', '5.03'), etag: '"h-1207"' };
    const rh = await usT({ maxAgeSec: 3300, grace: 0 });
    const paths = CH.kvGet('treasury:paths', null) as any;
    ok(!rh.stale && rh.data.latest.date === '2026-12-07' && rh.data.previous?.date === '2026-12-04' && asks(/\/TextView\?type=daily_treasury_yield_curve&field_tdr_date_value=2026$/) === 1
      && log.some((x) => x.status === 404 && x.url.endsWith(`${DEFAULT.api}/daily_treasury_yield_curve/current.json`)) && log.some((x) => x.status === 200 && x.url.endsWith(`${MOVED.api}/daily_treasury_yield_curve/current.json`))
      && asks(new RegExp(`${MOVED.chart.replace(/\//g, '\\/')}\\/daily-treasury-rate-archives\\/par-yield-curve-rates-2026\\.csv`)) === 1 && paths?.apiBase === MOVED.api && paths?.chartBase === MOVED.chart,
      '(h) current.json answers 404 at the place held: the TextView page names new bases, they are kept, and current.json and the archive are read there (7 Dec’s close)', { latest: rh.data.latest?.date, problem: rh.data.problem, paths, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });
    // A second 404 the same day: the TextView page is not read again, and the round names the 404.
    setClock('2026-12-08T21:30:00Z'); log.length = 0;
    tsy.bases = { ...MOVED, api: '/api/v3/rates' };
    const rh2 = await usT({ maxAgeSec: 60, grace: 0 });
    ok(rh2.stale && asks(/TextView/) === 0 && /current\.json answered 404 \(not found\), and the Treasury’s TextView page, read 2026-12-08 21:00 UTC, is read again after a day/.test(rh2.data.problem || ''),
      '(h) a second 404 the same day: the TextView page is not read again (once a day); the 404 is named and the curve held stays in use', { problem: rh2.data.problem, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });
    tsy.bases = { ...MOVED };

    // (d) The turn of the year. 2 Jan 2027, current.json still at 31 Dec 2026: Y is 2026, nothing is asked for 2027.
    setClock('2027-01-02T20:00:00Z'); log.length = 0;
    const dec31 = '12/31/2026,4.31,4.31,4.33,4.35,4.41,4.49,4.62,4.70,4.72,4.75,4.83,4.94,5.36,5.31'; // made up
    tsy.current = { status: 200, body: curFor('2026-12-31', '4.94'), etag: '"d-1231"' };
    tsy.archives['2026'] = { status: 200, body: file(head26, dec31, ...rows26), etag: 'W/"355b3fd0-d"' };
    const rd1 = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(!rd1.stale && rd1.latest.date === '2026-12-31' && ten(rd1.latest) === 4.94 && asks(/2027/) === 0 && asks(/rates-2026\.csv/) === 1,
      '(d) 2 Jan 2027 with effective_date 31 Dec 2026: the year is 2026’s, and nothing is asked for 2027', { latest: rd1.latest?.date, problem: rd1.problem, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });
    // 4 Jan 2027, effective_date 4 Jan: the 2027 archive answers 404 (not posted yet), and the current-month file is still December's.
    setClock('2027-01-04T20:30:00Z'); log.length = 0;
    tsy.current = { status: 200, body: curFor('2027-01-04', '4.97'), etag: '"d-0104"' };
    tsy.month = { status: 200, body: fx('budget', 'treasury-current-month-2026-12.csv'), etag: '"8407b670022b8c894a9248888a52eb94"' };
    const rd2 = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(rd2.stale && /current-month file ends at 2026-12-04, not at its latest close \(2027-01-04\)/.test(rd2.problem || '') && asks(/rates-2027\.csv/) === 1 && log.find((x) => /rates-2027\.csv/.test(x.url))?.status === 404 && asks(/current-month\.csv/) === 1,
      '(d) 4 Jan 2027: the 2027 archive answers 404, and a current-month file that does not end at effective_date (still December’s) is not used: not current, said so', { stale: rd2.stale, problem: rd2.problem, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });
    // Five minutes on, the current-month file holds 4 Jan only (made up): January's closes come from it.
    setClock('2027-01-04T20:35:00Z'); log.length = 0;
    tsy.month = { status: 200, body: file(head26, '01/04/2027,4.30,4.30,4.32,4.34,4.40,4.47,4.60,4.69,4.71,4.74,4.82,4.97,5.38,5.33'), etag: '"m-0104"' };
    const rd3 = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(!rd3.stale && !rd3.problem && rd3.latest.date === '2027-01-04' && ten(rd3.latest) === 4.97 && rd3.previous?.date === '2026-12-31' && rd3.note === 'The Treasury’s file for 2027 is not published yet: January’s closes come from its current-month file.' && asks(/rates-2027\.csv/) === 0 && asks(/current-month\.csv/) === 1,
      '(d) with the current-month file at 4 Jan: latest 4 Jan 2027 against 31 Dec 2026, current, with the January note; the 2027 archive’s 404 is remembered for a day, not asked again', { stale: rd3.stale, problem: rd3.problem, latest: rd3.latest?.date, previous: rd3.previous?.date, note: rd3.note, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });

    // (e) 2 Feb 2027: the 2027 archive still answers 404. Without January's closes the curve is not current, and 2027 is named.
    setClock('2027-02-02T20:30:00Z'); log.length = 0;
    tsy.current = { status: 200, body: curFor('2027-02-02', '5.02'), etag: '"e-0202"' };
    const re = await usY({ maxAgeSec: 3300, grace: 0 });
    ok(re.stale && /The Treasury’s file for 2027 answered 404 \(not found\), and the Treasury’s TextView page names the same place/.test(re.problem || '') && re.latest.date === '2027-01-04' && asks(/current-month\.csv/) === 0,
      '(e) 2 Feb 2027, the 2027 archive still 404: not “not published yet” after January; the curve held stays in use, not current, and the problem names 2027', { stale: re.stale, problem: re.problem, log: log.map((x) => `${x.status} ${x.url.slice(25, 110)}`) });
    ok(!all.some((u) => /2028/.test(u)) && all.length > 20 && tsy.legacy === 0, '(c) nothing is asked for a year after the effective date’s, nor at the old daily-treasury-rates.csv address (its stub answers 404)', { legacy: tsy.legacy, asked: all.length });
  } finally {
    (globalThis as any).Date = RealDate; NETe.resetHosts();
    routes.shift(); await forgetAll();
  }
}

console.log('\nWorld Bank series: the range and the editions');
let wbLast = '2026-11-11';
const ISO30 = ['USA', 'CHN', 'DEU', 'JPN', 'IND', 'GBR', 'FRA', 'BRA', 'ITA', 'CAN', 'RUS', 'KOR', 'AUS', 'ESP', 'MEX', 'IDN', 'NLD', 'SAU', 'TUR', 'CHE', 'POL', 'BEL', 'SWE', 'ARG', 'NOR', 'AUT', 'THA', 'ISR', 'IRL', 'SGP'];
/** A World Bank all-country answer: each of 30 economies with a value for 2024 (the edition date as given). */
const wbAnswer = (code: string) => JSON.stringify([{ page: 1, pages: 1, per_page: 1000, total: 30, lastupdated: wbLast }, ISO30.map((iso, i) => ({ indicator: { id: code, value: `Indicator ${code}` }, country: { id: iso.slice(0, 2), value: iso }, countryiso3code: iso, date: '2024', value: 100 + i }))]);
route(/api\.worldbank\.org\/v2\/country\/all\/indicator\//, (url) => ({ body: wbAnswer(decodeURIComponent(url.split('/indicator/')[1].split('?')[0])), headers: { 'content-type': 'application/json' } }));
route(/api\.worldbank\.org\/v2\/country\/[A-Z]{3}\/indicator\//, (url) => ({ body: JSON.stringify([{ page: 1, lastupdated: wbLast }, []]), headers: { 'content-type': 'application/json' } }));
asked.length = 0;
await P.wbCountrySeries('KEN', ['NY.GDP.MKTP.CD']);
const until = new Date().getUTCFullYear() + 1;
ok(asked.some((u) => u.includes(`date=2000:${until}`)) && !asked.some((u) => u.includes('2000:2030')), `a country’s series are asked from 2000 to next year (${until}), not to a fixed 2030`, asked);
// A featured series that answers with almost nothing is a failure, not an empty layer.
route(/api\.worldbank\.org\/v2\/country\/all\/indicator\/SP\.POP\.TOTL/, () => ({ body: JSON.stringify([{ page: 1, lastupdated: wbLast }, []]), headers: { 'content-type': 'application/json' } }));
let empt = ''; try { await P.wbIndicatorAll('SP.POP.TOTL', undefined, 2, { ttlSec: 0, grace: 0 }); } catch (e: any) { empt = e.message; }
ok(/held 0 economies with a value/.test(empt), 'a featured World Bank series that answers empty is a failure (the last good copy stays), not an empty map layer', empt);
routes.shift();

console.log('\nRelease watch: new editions found without anyone looking');
const wbSources = JSON.parse(fx('worldbank', 'sources.json'));
let wdiDate = '2026-11-11';
route(/api\.worldbank\.org\/v2\/sources\?format=json&per_page=100/, () => ({ body: JSON.stringify([wbSources[0], wbSources[1].map((x: any) => (x.id === '2' ? { ...x, lastupdated: wdiDate } : x))]), headers: { 'content-type': 'application/json' } }));
const imfCat = fx('markets', 'imf-indicators-2026-10.json');
let imfCatNow = imfCat;
// The Outlook's growth and inflation for the economies of the test; the April 2027 edition moves some.
const ECON = ['USA', 'CHN', 'DEU', 'JPN', 'IND', 'GBR', 'FRA', 'BRA', 'ITA', 'CAN', 'RUS', 'KOR', 'AUS', 'ESP', 'MEX', 'IDN', 'NLD', 'SAU', 'TUR', 'CHE', 'POL', 'BEL', 'SWE', 'ARG', 'NOR', 'AUT', 'THA', 'ISR', 'IRL', 'SGP', 'ZAF', 'EGY'];
let weo = (code: string, iso: string) => ({ '2026': code === 'NGDP_RPCH' ? 2.0 : 3.0, '2027': code === 'NGDP_RPCH' ? 2.2 : 2.5 });
route(/www\.imf\.org\/external\/datamapper\/api\/v1\/[A-Za-z0-9_]+$/, (url) => { const code = url.split('/').at(-1)!; return { body: JSON.stringify({ values: { [code]: Object.fromEntries(ECON.map((iso) => [iso, weo(code, iso)])) } }), headers: { 'content-type': 'application/json' } }; });
let sepLm = 'Wed, 16 Sep 2026 19:09:29 GMT', sepCsv = 'observation_date,FEDTARMD\n2026-01-01,4.1\n2027-01-01,4.1\n2028-01-01,3.9\n2029-01-01,3.6\n';
route(/fred\.stlouisfed\.org\/graph\/fredgraph\.csv\?id=FEDTARMD/, (_u, init) => ({ body: init.method === 'HEAD' ? '' : sepCsv, headers: { 'last-modified': sepLm, 'content-type': 'text/csv' } }));
let meta = Array.from({ length: 180 }, (_, i) => ({ id: i < ECON.length ? ECON[i] : `Q${String(i).padStart(2, '0')}`, name: `Country ${i}`, region: { value: 'Europe & Central Asia' }, incomeLevel: { value: i === 150 ? 'Not classified' : i % 2 ? 'High income' : 'Upper middle income' }, lendingType: { value: 'IBRD' }, capitalCity: 'x' }));
route(/api\.worldbank\.org\/v2\/country\?format=json&per_page=400/, () => ({ body: JSON.stringify([{ page: 1 }, meta]), headers: { 'content-type': 'application/json' } }));
route(/datamapper\/api\/v1\/indicators/, () => ({ body: imfCatNow, headers: { 'content-type': 'application/json' } }));
We.setSharesForTest({ year: '2026', source: 'test', at: new Date().toISOString(), byIso3: Object.fromEntries(ECON.map((iso, i) => [iso, 30 - i * 0.5])) });
CH.kvSet(RW.STATE_KV, {}); CH.kvSet('wb:income-groups', null);
const rw1 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
ok(rw1.fresh && rw1.recorded === 0 && /World Development Indicators 11 Nov 2026/.test(rw1.detail) && /World Economic Outlook \(October 2026\) \(first reading\)/.test(rw1.detail) && rw1.newest === '2026-09-16',
  'the first round reads every edition date and keeps it as the starting point: nothing announced; the oldest edition is the job’s newest date', { detail: rw1.detail, newest: rw1.newest });
const rw2 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
ok(rw2.recorded === 0 && !rw2.editions.length, 'an unchanged date records nothing');
// The World Bank's country list (income groups) is read daily by design: a copy half a day old is no round that "did not refresh".
await ageCopy('wb:countrymeta', 12 * 3600_000);
const rwAged = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
ok(rwAged.fresh && !!rwAged.fetchedAt && Date.parse(rwAged.fetchedAt) > Date.now() - 10 * 60_000, 'the round’s retrieval time is that of the edition dates it read; the country list, read daily by design (held 12 hours here), does not make it a run that “did not refresh”', { fetchedAt: rwAged.fetchedAt, detail: rwAged.detail });
// The World Bank publishes a new edition of the WDI.
wdiDate = '2027-02-20'; wbLast = '2027-02-20';
for (const k of ['wb:sources:all']) await clearKey(k);
await CAe._test.forget('wb:all:NY.GDP.MKTP.CD:latest'); await CAe._test.forget(P.wbKey('wb:all:CC.EST:latest', 3));
seed('wb:all:NY.GDP.MKTP.CD:latest', { code: 'NY.GDP.MKTP.CD', label: 'GDP', unit: 'USD', short: 'GDP', values: { USA: { value: 1, period: '2024' } }, lastUpdated: '2026-11-11' }, new Date(Date.now() - 3600_000).toISOString());
seed(P.wbKey('wb:all:CC.EST:latest', 3), { code: 'CC.EST', label: 'Control of corruption', unit: '', short: 'CC', values: { USA: { value: 1, period: '2024' } }, lastUpdated: '2026-09-25' }, new Date(Date.now() - 3600_000).toISOString());
asked.length = 0; LIVE.flush();
const rw3 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
const wdiCh = CH.getChange('release:wb:2:2027-02-20');
const featured = Object.keys(P.WB_INDICATORS).length;
ok(rw3.recorded === 1 && wdiCh?.kind === 'data' && wdiCh.sourceId === 'world-bank-wdi' && /new edition of the World Development Indicators, dated 20 Feb 2027/.test(wdiCh.title) && count(/api\.worldbank\.org\/v2\/country\/all\/indicator\//) === featured,
  `a new WDI date: one change, and the ${featured} featured series read again at once`, { recorded: rw3.recorded, title: wdiCh?.title, reread: count(/api\.worldbank\.org\/v2\/country\/all\/indicator\//) });
ok((await P.wbIndicatorAll('NY.GDP.MKTP.CD')).data.lastUpdated === '2027-02-20', 'a copy of the older edition is read again wherever it is asked for (here a page’s read, inside its day-long lifetime)');
asked.length = 0;
const wgi = await P.wbIndicatorAll('CC.EST', undefined, 3, { ttlSec: 7 * 86400 });
ok(wgi.data.lastUpdated === '2026-09-25' && !count(/CC\.EST/), 'the governance indicators (another database, watched by the country-risk job) are not touched');
ok((LIVE.flush()?.sources || []).includes('wb') && P.wbEditions()['2']?.date === '2027-02-20', 'open pages are told; the edition is kept (kv) for every later read');
// The IMF publishes the April 2027 Outlook: growth for 2027 cut for the US (2.2 → 1.4) and raised for Germany (2.2 → 2.8); a small economy's (rank 30) moved too.
imfCatNow = imfCat.replaceAll('World Economic Outlook (October 2026)', 'World Economic Outlook (April 2027)').replace(/"last-modified":"2026-10-08 14:43:3\d"/g, '"last-modified":"2027-04-14 15:00:00"');
weo = (code, iso) => ({ '2027': code === 'NGDP_RPCH' ? (iso === 'USA' ? 1.4 : iso === 'DEU' ? 2.8 : iso === 'SGP' ? 3.5 : 2.3) : 2.5, '2028': code === 'NGDP_RPCH' ? 2.1 : 2.2 });
await clearKey('imf:meta');
const rw4 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
const weoEd = CH.recentChanges({ kinds: ['data'], limit: 500 }).find((c: any) => c.title === 'IMF: World Economic Outlook (April 2027) published');
const econ = CH.recentChanges({ kinds: ['econ'], limit: 500 }).filter((c: any) => c.key.startsWith('release:imf:'));
ok(weoEd?.sourceId === 'imf-weo' && econ.length === 2 && econ.some((c: any) => c.entityIds.includes('country:USA') && /cut its 2027 growth projection for United States to 1\.4% from 2\.2%/.test(c.title) && c.importance === 6) && econ.some((c: any) => c.entityIds.includes('country:DEU') && /raised/.test(c.title)),
  'a new Outlook: one change for the edition, and one per large economy whose projection for the year moved by half a point or more (not the small one: it is counted in the edition’s change)', { edition: weoEd?.title, econ: econ.map((c: any) => c.title), recorded: rw4.recorded });
ok(/3 projections of growth or inflation for 2027 moved by half a point or more/.test(weoEd?.detail || ''), 'the edition’s change counts every economy that moved', weoEd?.detail);
ok((await Mk.imfIndicator('NGDP_RPCH')).data.USA['2027'] === 1.4, 'IMF copies of the older edition count as expired: the new figures are what pages read');
ok(weoEd?.at.startsWith('2027-04-14') && econ.every((c: any) => c.at.startsWith('2027-04-14')), 'the edition and its revisions carry the IMF’s own date (the catalogue’s last-modified day), not the time of the round', [weoEd?.at, ...econ.map((c: any) => c.at)]);
// A new Summary of Economic Projections.
sepLm = 'Wed, 16 Dec 2026 19:05:00 GMT'; sepCsv = 'observation_date,FEDTARMD\n2026-01-01,3.6\n2027-01-01,3.4\n2028-01-01,3.1\n2029-01-01,3.1\n';
const rw5 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
const sep = CH.getChange('release:sep:2026-12-16');
ok(rw5.recorded === 1 && /FOMC projections updated: median federal funds rate 3\.6% for 2026, 3\.4% for 2027, 3\.1% for 2028/.test(sep?.title || '') && /the edition before: 2026 4\.1%/.test(sep?.detail || ''), 'FRED’s Last-Modified on the FOMC’s projections moves: one change with the new medians and the old', sep);
// The World Bank moves a country to another income group (1 July), and classifies one that was not.
meta = meta.map((c) => (c.id === 'IND' ? { ...c, incomeLevel: { value: 'High income' } } : c.id === 'Q150' ? { ...c, incomeLevel: { value: 'Lower middle income' } } : c));
await clearKey('wb:countrymeta');
const rwMoved = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
const moved = CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => c.key.startsWith('wb-income:'));
const fyStart = P.wbFiscalStart(new Date().toISOString());
ok(moved.length === 2 && moved.some((c: any) => c.entityIds.includes('country:IND') && /now classifies it as high income \(was upper middle income\)/.test(c.title)) && moved.some((c: any) => /Country 150: the World Bank now classifies it as lower middle income \(was not classified\)/.test(c.title)),
  'a country moved to another income group, and one leaving “Not classified”: one change each; the others, unchanged, none', moved.map((c: any) => c.title));
ok(moved.every((c: any) => c.at === `${fyStart}T00:00:00Z` && /carries no date: the change is dated 1 July/.test(c.detail)) && rwMoved.recorded === 2 && !moved.some((c: any) => /Found (after|late)/.test(c.detail)),
  'each is dated 1 July of the fiscal year (the list carries no date, and says so), and release-watch counts them', { at: moved.map((c: any) => c.at), fyStart, recorded: rwMoved.recorded });
meta = meta.map((c) => (c.id === 'Q151' ? { ...c, incomeLevel: { value: 'Upper middle income' } } : c));
await clearKey('wb:countrymeta');
const rwLate = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600, lastSuccessAt: Date.now() - 30 * 3600_000 });
const lateMove = CH.recentChanges({ kinds: ['data'], limit: 500 }).find((c: any) => c.key.startsWith('wb-income:Q151:'));
ok(rwLate.recorded === 1 && lateMove?.importance === 4 && /Found after the terminal was not running/.test(lateMove?.detail || ''), 'a move found by a round that is behind (30 hours since the last good one) is marked found late, one point less', lateMove);
// The IMF's projections could not be read at the first reading: the round is not fresh, and the next
// round takes them (the starting point for naming the next edition's revisions).
{
  const saved = CH.kvGet(RW.STATE_KV, {});
  CH.kvSet(RW.STATE_KV, { ...saved, imf: undefined });
  routes.unshift([/www\.imf\.org\/external\/datamapper\/api\/v1\/NGDP_RPCH$/, () => ({ status: 503, body: 'down' })]); await clearKey('imf:NGDP_RPCH'); NETe.resetHosts();
  const first = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
  const noSnap = !CH.kvGet(RW.STATE_KV, {}).imf?.snap;
  routes.shift(); NETe.resetHosts(); await clearKey('imf:NGDP_RPCH');
  const next = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
  const snap = CH.kvGet(RW.STATE_KV, {}).imf?.snap;
  ok(!first.fresh && /IMF projections \(growth, inflation\) not read/.test(first.detail) && noSnap && next.fresh && !!snap?.years?.['2027']?.growth?.USA, 'the IMF’s projections not read at the first reading: the round is not fresh, and the next round keeps them as the starting point', { first: first.detail, fresh: next.fresh, years: Object.keys(snap?.years || {}) });
}
// A new Outlook while the IMF's growth series does not answer (the edition before's copy is held, and the
// cache serves it marked stale): the edition is announced at once, and its revisions at the next round.
{
  imfCatNow = imfCat.replaceAll('World Economic Outlook (October 2026)', 'World Economic Outlook (October 2027)').replace(/"last-modified":"2026-10-08 14:43:3\d"/g, '"last-modified":"2027-10-14 15:00:00"');
  weo = (code, iso) => ({ '2027': code === 'NGDP_RPCH' ? (iso === 'USA' ? 0.6 : iso === 'CHN' ? 3.0 : iso === 'DEU' ? 2.8 : iso === 'SGP' ? 3.5 : 2.3) : 2.5, '2028': code === 'NGDP_RPCH' ? 2.0 : 2.2 });
  await clearKey('imf:meta'); NETe.resetHosts();
  routes.unshift([/www\.imf\.org\/external\/datamapper\/api\/v1\/NGDP_RPCH$/, () => ({ status: 503, body: 'down' })]);
  const edKey = CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => c.title === 'IMF: World Economic Outlook (October 2027) published');
  const a = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
  const oct = CH.recentChanges({ kinds: ['data'], limit: 500 }).find((c: any) => c.title === 'IMF: World Economic Outlook (October 2027) published');
  const octEcon = () => CH.recentChanges({ kinds: ['econ'], limit: 500 }).filter((c: any) => / \(World Economic Outlook \(October 2027\)\)$/.test(c.title));
  ok(!edKey.length && !!oct && /could not be read yet: the revisions for the largest economies follow/.test(oct.detail || '') && oct.at.startsWith('2027-10-14') && !octEcon().length && !a.fresh && /projections of the World Economic Outlook \(October 2027\) could not be read yet/.test(a.detail),
    'a new Outlook whose growth series does not answer (only the edition before’s copy, served stale): the edition is announced at once and says so; no revision is taken from the old copy; the round is not fresh', { detail: a.detail, oct: oct?.detail, econ: octEcon().map((c: any) => c.title) });
  routes.shift(); NETe.resetHosts(); CAe.retryFailedNow('imf');
  const b = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
  const got = octEcon();
  ok(b.fresh && got.length === 2 && got.some((c: any) => c.entityIds.includes('country:USA') && /cut its 2027 growth projection for United States to 0\.6% from 1\.4%/.test(c.title)) && got.some((c: any) => c.entityIds.includes('country:CHN') && /raised its 2027 growth projection for China to 3\.0% from 2\.3%/.test(c.title)) && /projections now read, 2 revisions/.test(b.detail),
    'the next round reads the projections and names the revisions against the edition before (once each)', { detail: b.detail, econ: got.map((c: any) => c.title) });
  const c = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
  ok(c.recorded === 0 && octEcon().length === 2 && CH.kvGet(RW.STATE_KV, {}).imf?.snap?.years?.['2027']?.growth?.USA === 0.6 && !CH.kvGet(RW.STATE_KV, {}).imf?.pending, 'and the round after records nothing more; the new projections are the next starting point', { recorded: c.recorded });
}
// A family that fails: named, the round not fresh.
routes.unshift([/www\.imf\.org\/external\/datamapper\/api\/v1\/indicators$/, () => ({ status: 503, body: 'down' })]); await clearKey('imf:meta'); NETe.resetHosts();
const rw6 = await RW.watchReleases({ now: Date.now(), maxAgeSec: 600 });
ok(!rw6.fresh && /IMF catalogue/.test(rw6.detail), 'the IMF not answering: the round says so and is not fresh (tried again soon)', rw6.detail);
routes.shift(); NETe.resetHosts();

console.log('\nJODI and USDA: asked whether the files changed, downloaded only when they did');
const jodiZip = zbuf('jodi-primary.zip'), usdaZip = zbuf('usda-psd.zip');
let jodiLm = 'Sun, 22 Nov 2026 06:02:39 GMT', usdaLm = 'Tue, 10 Nov 2026 16:41:44 GMT'; const bodies = { jodi: 0, usda: 0 };
const zipRoute = (which: 'jodi' | 'usda') => (_u: string, init: any): Answer => {
  const lm = which === 'jodi' ? jodiLm : usdaLm;
  if (hdr(init, 'if-modified-since') === lm) return { status: 304, body: '', headers: { 'last-modified': lm } };
  bodies[which]++; return { body: which === 'jodi' ? jodiZip : usdaZip, headers: { 'last-modified': lm, etag: `"${which}-${lm.length}"`, 'content-type': 'application/zip' } };
};
route(/jodidata\.org\/_resources\/files\/downloads\/oil-data\/world_primary_csv\.zip/, zipRoute('jodi'));
route(/apps\.fas\.usda\.gov\/psdonline\/downloads\/psd_grains_pulses_csv\.zip/, zipRoute('usda'));
route(/agsi\.gie\.eu\/api\/about\?show=listing/, () => ({ body: fx('reserves', 'agsi-listing.json'), headers: { 'content-type': 'application/json' } }));
await clearKey('reserves:jodi:v1'); await clearKey('reserves:usda-psd:v1'); await clearKey('reserves:agsi-listing:v1'); R._test.resetSig();
R.RESERVES_LIMITS.jodiCountries = 1; // the fixture is a trimmed file: a handful of countries
const SCr = SCe; SCr._test.reset(); R.startReserves(); SCr._test.only(['reserves', 'us-oil-stocks']);
CH.kvSet('reserves:jodi:month', null); CH.kvSet('reserves:usda:world', null);
let rs = await SCr.runJobNow('reserves');
ok(rs.lastOutcome === 'fresh' && bodies.jodi === 1 && bodies.usda === 1 && /21 countries report gas storage|countries report gas storage/.test(rs.detail || ''), 'the first round downloads both files (and reads the AGSI+ listing)', { bodies, detail: rs.detail });
// Every 3 hours: the job's age limit forces a check; an unchanged file answers 304 and nothing is downloaded.
const runReserves = async () => { const st = SCr._test.state('reserves'); return SCr.runJobNow('reserves').then(() => st); };
await ageCopy('reserves:jodi:v1', 4 * 3600_000); await ageCopy('reserves:usda-psd:v1', 4 * 3600_000);
LIVE.flush(); asked.length = 0;
await runReserves();
ok(bodies.jodi === 1 && bodies.usda === 1 && count(/world_primary_csv\.zip/) === 1 && count(/psd_grains_pulses_csv\.zip/) === 1 && !(LIVE.flush()?.sources || []).includes('reserves'), 'unchanged files (same Last-Modified): one small request each, a 304, nothing downloaded and nothing published', { bodies, asked: asked.length });
jodiLm = 'Mon, 21 Dec 2026 06:02:39 GMT';
await ageCopy('reserves:jodi:v1', 4 * 3600_000);
await runReserves();
ok(bodies.jodi === 2 && bodies.usda === 1, 'a new JODI file (a new Last-Modified): downloaded once', bodies);
// A new month found by a round that came later than 3 hours after the last fresh one (the terminal was off).
{
  const month = CH.kvGet('reserves:jodi:month', null) as string;
  CH.kvSet('reserves:jodi:month', `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`); // the month before was the newest
  const st = SCr._test.state('reserves'); st.lastFreshAt = Date.now() - 30 * 3600_000; st.lastOkAt = st.lastFreshAt;
  await ageCopy('reserves:jodi:v1', 4 * 3600_000);
  await SCr.runJobNow('reserves');
  const jc = CH.getChange(`jodi:${month}`);
  ok(!!jc && /Found late: its source could not be read since/.test(jc.detail || '') && jc.importance === 2, 'a JODI month found by a round 30 hours after the last fresh one (no time off recorded): one change, marked as found late, its source not read since then', { key: `jodi:${month}`, detail: jc?.detail, importance: jc?.importance });
  ok(jc?.at === '2026-12-21T06:02:39.000Z' && /Published 2026-12-21 06:02 UTC \(the file’s own date\)/.test(jc?.detail || ''), 'it is dated by the file’s own date (its Last-Modified, 21 Dec 06:02 UTC), not by when it was read', { at: jc?.at, detail: jc?.detail });
}
// A new USDA file (with each WASDE report): its release is dated by the file too.
{
  usdaLm = 'Thu, 10 Dec 2026 17:00:00 GMT'; CH.kvSet('reserves:usda:world', { sig: 'an-earlier-file', world: {} });
  await ageCopy('reserves:usda-psd:v1', 4 * 3600_000);
  await runReserves();
  const uc = CH.recentChanges({ kinds: ['econ'], limit: 500 }).find((c: any) => c.key.startsWith('usda-psd:'));
  ok(bodies.usda === 2 && uc?.at === '2026-12-10T17:00:00.000Z' && /Published 2026-12-10 17:00 UTC \(the file’s own date\)/.test(uc?.detail || ''), 'a new USDA file: its revision is dated by the file’s own date', { usda: bodies.usda, at: uc?.at });
}

console.log('\nUS crude stocks without a key: the EIA’s weekly table');
const wpsr = R.parseWpsrTable4(fx('reserves', 'wpsr-table4.csv'));
ok(wpsr.week === '2026-11-20' && wpsr.spr === 273465 && wpsr.sprPrev === 276361 && wpsr.sprYearAgo === 411424 && wpsr.commercial === 418906 && wpsr.yearAgoWeek === '2025-11-21', 'table 4: SPR 273.465 million barrels in the week to 20 Nov 2026, the week before and a year earlier; commercial crude', wpsr);
let wpsrLm = 'Wed, 25 Nov 2026 14:46:06 GMT'; let wpsrBodies = 0; let wpsrDown = false; let wpsrBody = () => fx('reserves', 'wpsr-table4.csv');
route(/ir\.eia\.gov\/wpsr\/table4\.csv/, (_u, init) => {
  if (wpsrDown) return { status: 503, body: 'down' };
  if (hdr(init, 'if-modified-since') === wpsrLm) return { status: 304, body: '', headers: { 'last-modified': wpsrLm } };
  wpsrBodies++; return { body: wpsrBody(), headers: { 'last-modified': wpsrLm, 'content-type': 'text/plain' } };
});
delete process.env.EIA_API_KEY; await clearKey('reserves:eia-wpsr:v1'); asked.length = 0;
let us = await SCr.runJobNow('us-oil-stocks');
ok(us.lastOutcome === 'fresh' && /SPR 273\.5 million barrels in the week to 2026-11-20/.test(us.detail || '') && !asked.some((u) => /fred\.stlouisfed\.org/.test(u)) && us.newest === '2026-11-20', 'with no EIA key the SPR figure comes from the weekly table, and FRED is not asked (the series the old fallback asked for do not exist)', { detail: us.detail, asked });
const usA = (await R.reservesFor('country:USA')).us;
ok(usA?.spr === 273465 && usA.sprPrev === 276361 && /Weekly Petroleum Status Report/.test(usA.via) && !usA.stale, 'the profile shows it, with the week before and the source');
wpsrDown = true; NETe.resetHosts();
await ageCopy('reserves:eia-wpsr:v1', 4 * 3600_000);
us = await SCr.runJobNow('us-oil-stocks');
ok(us.lastOutcome === 'stale' && /older copy/.test(us.detail || '') && us.retryAt, 'the EIA not answering: the last copy is served, labelled as older, and the job is tried again soon', { outcome: us.lastOutcome, detail: us.detail, retryAt: us.retryAt });
wpsrDown = false; NETe.resetHosts();
// The next week's table, a 6-million-barrel release, found by a round long after the last fresh one.
wpsrBody = () => fx('reserves', 'wpsr-table4.csv').replace('"STUB_1","11/20/26","11/13/26"', '"STUB_1","11/27/26","11/20/26"').replace('"SPR","273.465","276.361"', '"SPR","267.400","273.465"');
wpsrLm = 'Wed, 02 Dec 2026 15:30:00 GMT';
{ const st = SCr._test.state('us-oil-stocks'); st.lastFreshAt = Date.now() - 30 * 3600_000; st.lastOkAt = st.lastFreshAt; }
await ageCopy('reserves:eia-wpsr:v1', 4 * 3600_000);
us = await SCr.runJobNow('us-oil-stocks');
const sprCh = CH.getChange('spr:2026-11-27');
ok(us.lastOutcome === 'fresh' && /down 6\.1 million barrels in the week to 2026-11-27/.test(sprCh?.title || '') && /Found late: its source could not be read since/.test(sprCh?.detail || '') && sprCh?.importance === 3, 'a 6-million-barrel weekly SPR release found after a missed interval (the terminal running): one change, marked as found late, its source not read since then', { title: sprCh?.title, detail: sprCh?.detail });
// The week after, found by a round on time (a minute after its 3-hour interval, as the scheduler runs them): not late.
wpsrBody = () => fx('reserves', 'wpsr-table4.csv').replace('"STUB_1","11/20/26","11/13/26"', '"STUB_1","12/04/26","11/27/26"').replace('"SPR","273.465","276.361"', '"SPR","261.000","267.400"');
wpsrLm = 'Wed, 09 Dec 2026 15:30:00 GMT';
{ const st = SCr._test.state('us-oil-stocks'); st.lastFreshAt = Date.now() - 3 * 3600_000 - 60_000; st.lastOkAt = st.lastFreshAt; }
await ageCopy('reserves:eia-wpsr:v1', 4 * 3600_000);
us = await SCr.runJobNow('us-oil-stocks');
const sprOnTime = CH.getChange('spr:2026-12-04');
ok(us.lastOutcome === 'fresh' && /down 6\.4 million barrels in the week to 2026-12-04/.test(sprOnTime?.title || '') && !/Found after/.test(sprOnTime?.detail || '') && sprOnTime?.importance === 4, 'the next week’s release found by a round a minute after its 3-hour interval: on time, not marked late', { title: sprOnTime?.title, detail: sprOnTime?.detail });

console.log('\nGas storage: the key it needs, said where the figures would be');
const deRes = await R.reservesFor('country:DEU');
ok(/^Needs AGSI_API_KEY \(free: agsi\.gie\.eu\/account\)$/.test(deRes.gasNeedsKey || '') && !deRes.gas, 'a country AGSI+ covers, with no key: the profile says the free key is needed, instead of hiding the block', deRes.gasNeedsKey);
ok(!(await R.reservesFor('country:JPN')).gasNeedsKey, 'a country AGSI+ does not cover: nothing is said');
let refused = ''; try { R.parseAgsi(JSON.parse(fx('reserves', 'agsi-no-key.json'))); } catch (e: any) { refused = e.message; }
ok(/AGSI\+ refused the request: Invalid or missing API key/.test(refused), 'AGSI+’s “Invalid or missing API key” answer (HTTP 200) is an error, not an empty storage level', refused);
// A key that AGSI+ does not accept: every country answers 200 with that body. The map layer and the
// profile say so, with the key to check, instead of an empty map or a blank block.
{
  process.env.AGSI_API_KEY = 'not-a-valid-key'; NETe.resetHosts();
  route(/agsi\.gie\.eu\/api\?country=/, () => ({ body: fx('reserves', 'agsi-no-key.json'), headers: { 'content-type': 'application/json' } }));
  const layer = await R.gasLayer();
  const de = await R.reservesFor('country:DEU');
  ok(!Object.keys(layer.values).length && /AGSI\+ refused the request: Invalid or missing API key\. Check AGSI_API_KEY \(free: agsi\.gie\.eu\/account\)/.test(layer.error || '') && /Check AGSI_API_KEY/.test(de.gasError || '') && !de.gas && !de.gasNeedsKey,
    'a key AGSI+ refuses (HTTP 200, “Invalid or missing API key”): the map layer and the profile say so and name the key to check, instead of an empty map', { layer: layer.error, profile: de.gasError });
  routes.shift(); delete process.env.AGSI_API_KEY; NETe.resetHosts();
}
ok(R.oilProgramme('USA')[0]?.asOf === R.PROGRAMMES_AS_OF && /^\d{4}-\d{2}-\d{2}$/.test(B.fiscalYear('USA').checked), 'hand-written notes carry the date they were written (shown as “as of”)');
SCr._test.reset();


fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll economy checks passed');
process.exitCode = failures ? 1 : 0;
