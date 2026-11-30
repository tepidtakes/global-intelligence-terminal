// Offline checks for budgets and reserves: fiscal years, US Treasury Fiscal Data and the Monthly
// Treasury Statement, the IMF general-government table, Eurostat COFOG, JODI oil and USDA grain
// files (zip streaming), EIA, AGSI+ and the strategic-reserve notes. Fixtures in
// scripts/fixtures/{budget,reserves}; the loaders read a seeded provider cache.
// Run: npm run check:economy
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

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
seed('eurostat:cofog:DE:v1', { year: '2024', items: Object.keys(B.COFOG).map((c) => ({ code: c, label: B.COFOG[c], value: cof.find((r: any) => r.dims.cofog99 === c)?.value })).filter((x: any) => x.value != null) });
// The US fiscal job: an older copy of any part (here the interest figures) is not fresh, and the detail says which.
const CAe = await imp('server/cache.ts'); const SCe = await imp('server/schedule.ts');
seed('budget:us-interest:v1', intr, new Date(Date.now() - 3 * 86400_000).toISOString()); CAe._test.forget('budget:us-interest:v1');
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
const since500 = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 17, 1)).toISOString().slice(0, 10); // as reserves.ts asks FRED
seed(`fred:WCSSTUS1:${since500}`, eia.spr); seed(`fred:WCESTUS1:${since500}`, eia.commercial);
const us1 = await R.reservesFor('country:USA');
ok(us1.us?.spr === 410500 && us1.us.sprYearAgo === 405000 && us1.us.via === 'FRED', 'United States: weekly SPR without a key (FRED), with the level a year earlier', us1.us);
seed('reserves:eia-spr:v1', eia); process.env.EIA_API_KEY = 'test-key';
ok((await R.reservesFor('country:USA')).us?.via === 'EIA API', 'with EIA_API_KEY the EIA API is used'); delete process.env.EIA_API_KEY;
ok((await R.reservesLayer('grain-sorghum')).error === 'Unknown layer' && (await R.gasLayer()).error?.includes('AGSI_API_KEY'), 'gas storage explains the free key it needs');


fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll economy checks passed');
process.exitCode = failures ? 1 : 0;
