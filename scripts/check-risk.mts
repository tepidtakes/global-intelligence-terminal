// Offline checks for country risk inputs (RISK): the Our World in Data grapher readers (CSV and
// metadata) on real-shaped samples and on malformed ones, the fetch path through the network gate
// and the cache (with staleness), the World Bank governance estimates (margins, five-year change,
// whether a change is beyond the margins, rows the World Bank gives without a country code), each
// input of the world table read from its own module, missing values shown as missing (a country the
// WGI does not cover, one no government gives travel advice for, a territory), the flagged-inputs
// rules (each flag cites its input and date; a missing input cannot flag), the table's sort (missing
// values last), the routes, the map layers, the indicator catalog, the sources and the RISK function;
// and that it keeps itself current with nobody looking (a pinned, movable clock and stubbed answers):
// a run with no page request reads a new edition and records it once, nothing is recorded again on
// a reload or a restart, after weeks off the first run catches up once and marks it late, a failing,
// empty or short answer keeps the last good copy labelled stale and is tried again within 5 minutes,
// the rows follow the other modules' state at once, and the scheduler runs the job by itself (tried
// again on its ladder after a failed round, caught up once after sleep, flagged as frozen when no
// edition comes).
// Run: npm run check:risk
//
// Fixtures in scripts/fixtures/risk/, trimmed from real answers retrieved on 29 November 2026:
//   • owid-edi.csv: Our World in Data's grapher CSV of the Electoral Democracy Index (V-Dem v16 data,
//     CC BY-SA 4.0, processed by Our World in Data, CC BY 4.0), 1999 and 2015–2025 for 18 entities:
//     countries, Kosovo under OWID's own code, the parts V-Dem rates separately (West Bank, Gaza,
//     Somaliland, Zanzibar) and three regional averages;
//   • owid-edi.metadata.json: the chart's metadata (two long descriptions shortened);
//   • owid-indicator-1209753.metadata.json: OWID's full metadata for the index, cut to its origins;
//   • wgi.json: the World Bank API's all-country answers for the six WGI estimates and standard
//     errors (source 3), latest year and 2020, cut to a few economies, with the rows the World Bank
//     gives without a country id (in the latest answers it codes "Taiwan, China" as SYR);
//   • wb-source-3.json: the World Bank's record of source 3 (its name and last update date), as the
//     API gave it on 30 November 2026. Later editions are built here from it and from wgi.json.
// The other modules' inputs come from their own fixtures (unrest, travel advice and disaster alerts,
// through those modules' own readers) or are built here, and say so: the IMF figures, the sanctions
// state, an armed conflict, an election and a head of government are synthetic, in the shapes the
// modules hold, and one synthetic US advisory (Niger) is added to the real US list.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';

// The fixtures are from 28-30 November 2026: the clock is pinned there (and keeps running), and the
// job's checks move it on, so the checks give the same answers whatever day they are run.
const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-11-28T06:00:00Z');
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;
const setNow = (iso: string) => { pinned = RealDate.parse(iso) - (RealDate.now() - startedReal); };

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-risk-check-'));
const FX = (dir: string, f: string) => fs.readFileSync(path.resolve('scripts/fixtures', dir, f), 'utf8');
const fx = (f: string) => FX('risk', f);
const WGI_FX: Record<string, [any, any[]]> = JSON.parse(fx('wgi.json'));
// Nothing here may reach the network: answers served from fixtures are in `served`; anything else fails loudly.
const served = new Map<string, () => { body: string; type?: string; status?: number }>();
const asked: string[] = [];
globalThis.fetch = (async (u: any) => {
  const url = String(u?.url || u); asked.push(url);
  const s = served.get(url);
  if (!s) throw new Error(`network call in an offline check: ${url}`);
  const { body, type, status } = s();
  return new Response(body, { status: status || 200, headers: { 'content-type': type || 'application/json' } });
}) as any;
const times = (url: string) => asked.filter((u) => u === url).length;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, at = new Date(Date.now() - 60_000).toISOString()) => {
  fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true });
  fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt: at, payload }));
};
// The cache writes a fresh copy to disk without waiting: wait until that write has landed, so it
// cannot overwrite a copy seeded afterwards.
const settled = async (key: string, at: string) => {
  for (let i = 0; i < 250; i++) {
    try { if (JSON.parse(fs.readFileSync(cacheFile(key), 'utf8')).fetchedAt === at) return; } catch { /* not written yet */ }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`the cache copy of ${key} retrieved ${at} never reached the disk`);
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)?.slice(0, 600)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown, re?: RegExp) => { try { fn(); return false; } catch (e: any) { return !re || re.test(String(e?.message)); } };
const rejects = async (p: Promise<unknown>, re?: RegExp) => { try { await p; return false; } catch (e: any) { return !re || re.test(String(e?.message)); } };

const S = await imp('shared/risk.ts');
const P = await imp('server/riskParse.ts');
const R = await imp('server/risk.ts');
const WB = await imp('server/providers.ts');
const Cache = await imp('server/cache.ts');
const Net = await imp('server/net.ts');
const G = await imp('server/graph.ts');
const A = await imp('server/augment.ts');
const U = await imp('server/unrest.ts');
const UP = await imp('server/unrestParse.ts');
const T = await imp('server/travelAdvice.ts');
const H = await imp('server/hazards.ts');
const SN = await imp('server/sanctions.ts');
const Reg = await imp('server/mapRegistry.ts');
const CAT = await imp('server/web/catalog.ts');
const C = await imp('server/data/curated.ts');
const F = await imp('shared/functions.ts');
const L = await imp('src/map/layers.ts');

// World Bank answers, served by URL as the API is asked (one indicator, every country, latest or one year).
const WB_BASE = 'https://api.worldbank.org/v2/country/all/indicator/';
for (const [k, body] of Object.entries(WGI_FX)) {
  const [code, y] = k.split('|');
  served.set(`${WB_BASE}${code}?format=json&per_page=1000&${y === 'latest' ? 'mrnev=1' : `date=${y}`}&source=3`, () => ({ body: JSON.stringify(body) }));
}
const OWID_CSV = fx('owid-edi.csv'); const OWID_META = fx('owid-edi.metadata.json'); const OWID_FULL = fx('owid-indicator-1209753.metadata.json');
const serveOwid = (csv = OWID_CSV, meta = OWID_META) => { served.set(R.VDEM_CSV_URL, () => ({ body: csv, type: 'text/csv' })); served.set(R.VDEM_META_URL, () => ({ body: meta })); };
serveOwid();

// ───────────────────────── Our World in Data: the grapher CSV ─────────────────────────
console.log('Our World in Data grapher CSV (V-Dem Electoral Democracy Index)');
const series = P.parseOwidCsv(OWID_CSV, { column: R.VDEM_COLUMN, minYear: 2000, range: [0, 1] });
ok(Object.keys(series.byIso).sort().join() === 'HKG,MLI,NER,NOR,SOM,SYR,TWN,TZA,UNK,USA,VEN', 'eleven countries and territories with codes; Kosovo (OWID_KOS) is read as the terminal’s UNK', Object.keys(series.byIso).sort());
ok(series.byIso.VEN['2025'] === 0.181 && series.byIso.VEN['2020'] === 0.206 && series.byIso.NOR['2025'] === 0.89, 'values as published: Venezuela 0.181 in 2025 and 0.206 in 2020, Norway 0.890', [series.byIso.VEN['2025'], series.byIso.VEN['2020'], series.byIso.NOR['2025']]);
ok(!('1999' in series.byIso.VEN) && Object.keys(series.byIso.VEN).length === 11, 'years before 2000 are not kept (the file has 1999)', Object.keys(series.byIso.VEN));
ok(!series.byIso.PSE && series.parts.PSE?.map((p: any) => p.name).sort().join() === 'Palestine/Gaza,Palestine/West Bank', 'Palestine has no figure of its own: V-Dem rates the West Bank and Gaza separately, and they are kept apart', series.parts.PSE);
ok(series.parts.SOM?.[0].name === 'Somaliland' && series.byIso.SOM && series.parts.TZA?.[0].name === 'Zanzibar' && series.byIso.TZA, 'Somalia and Tanzania have their own figure, with Somaliland and Zanzibar rated separately beside them');
ok(series.aggregates === 33 && !Object.keys(series.byIso).some((k: string) => k.startsWith('OWID')), 'regional and world averages (OWID_AFR, OWID_WRL, “Africa (population-weighted)”, 11 years each) are left out', series.aggregates);
ok(series.latest === '2025' && series.skipped.length === 0, 'the newest year is 2025; nothing skipped in a clean file', { latest: series.latest, skipped: series.skipped });
// Malformed variants, built here (they do not occur in the real file).
const head = 'entity,code,year,electdem_vdem__estimate_best,owid_region';
const bad = `﻿${head}\r\n"Korea, North",PRK,2025,0.081,Asia\r\nVenezuela,VEN,20x5,0.2,South America\r\nVenezuela,VEN,2024,,South America\r\nVenezuela,VEN,2023,n/a,South America\r\nVenezuela,VEN,2022,1.7,South America\r\nVenezuela,VEN,2021,0.199,South America\r\n\r\n`;
const b = P.parseOwidCsv(bad, { column: R.VDEM_COLUMN, minYear: 2000, range: [0, 1] });
ok(b.byIso.PRK?.['2025'] === 0.081, 'a quoted name with a comma, a byte-order mark and Windows line ends are read', b.byIso);
ok(Object.keys(b.byIso.VEN).join() === '2021' && b.skipped.length === 4, 'a bad year, an empty value, a word and a value outside 0–1 are skipped, never read as 0', { ven: b.byIso.VEN, skipped: b.skipped });
ok(b.skipped.some((s: any) => /no value/.test(s.reason)) && b.skipped.some((s: any) => /not a number/.test(s.reason)) && b.skipped.some((s: any) => /outside 0 to 1/.test(s.reason)) && b.skipped.some((s: any) => /not a year/.test(s.reason)), 'and each is counted with its reason', b.skipped);
ok(throws(() => P.parseOwidCsv('entity,code,year,libdem_vdem__estimate_best\nX,XXX,2025,0.5', { column: R.VDEM_COLUMN }), /no electdem_vdem__estimate_best column/), 'a renamed value column is an error that names it, not “no data”');
ok(throws(() => P.parseOwidCsv('<html>Just a moment…</html>', { column: R.VDEM_COLUMN }), /no entity, code, year/), 'an HTML page instead of the CSV is an error');

console.log('Our World in Data metadata');
const meta = P.parseOwidMeta(JSON.parse(OWID_META), R.VDEM_COLUMN);
ok(meta.version === 'v16' && meta.citation === 'V-Dem (2026) – processed by Our World in Data' && meta.lastUpdated === '2026-03-17' && meta.nextUpdate === '2027-03-17', 'the V-Dem version as OWID’s citation states it (v16), the citation and the update dates', meta);
ok(meta.fullMetadata === 'https://api.ourworldindata.org/v1/indicators/1209753.metadata.json', 'the full-metadata link is kept: it is OWID’s own API');
const metaJ = JSON.parse(OWID_META);
metaJ.columns[R.VDEM_COLUMN].citationLong = 'V-Dem (2026) – processed by Our World in Data.'; metaJ.columns[R.VDEM_COLUMN].fullMetadata = 'https://example.com/steal.json';
const meta2 = P.parseOwidMeta(metaJ, R.VDEM_COLUMN);
ok(meta2.version === undefined && meta2.fullMetadata === undefined, 'a citation without a version gives none (never guessed), and a link to another site is not followed', meta2);
ok(P.versionOf(JSON.parse(OWID_FULL)) === 'v16' && P.versionOf({}) === undefined, 'OWID’s full metadata names the version (origins[].versionProducer)');
ok(throws(() => P.parseOwidMeta({ columns: {} }, R.VDEM_COLUMN), /says nothing about the column/), 'metadata without the column is an error');

console.log('V-Dem through the network gate and the cache');
ok(R.VDEM_LIMITS.minCountries === 150, 'a CSV with fewer than 150 countries is refused by default');
ok(await rejects(R.vdemData(), /11 countries with a country code: too few/), 'the trimmed fixture (11 countries) is refused under the default floor');
Cache.retryFailedNow('owid');
R.VDEM_LIMITS.minCountries = 10; // the fixture is a trimmed copy
Net.setHostPolicy('ourworldindata.org', { minGapMs: 0 });
const v1 = await R.vdemData();
ok(v1.data.byIso.VEN['2025'] === 0.181 && v1.data.meta.version === 'v16' && v1.data.chartUrl === R.OWID_CHART && !v1.stale, 'read through the gate: the CSV and the chart’s metadata', { version: v1.data.meta.version, stale: v1.stale });
ok(asked.filter((u) => u.startsWith('https://ourworldindata.org/')).length === 4 && !asked.some((u) => u.includes('api.ourworldindata.org')), 'two requests (the CSV and the metadata) per attempt; the full metadata is not asked for when the citation names the version', asked.filter((u) => u.includes('ourworldindata')));
const n0 = asked.length; const v2 = await R.vdemData();
ok(asked.length === n0 && v2.fetchedAt === v1.fetchedAt, 'a second read within the week comes from the cache');
ok(Cache.providerName('owid')?.sourceId === 'vdem-owid' && /Our World in Data/.test(Cache.providerName('owid')?.label || ''), 'the cache prefix owid is named for the Data page');
// The version only in the full metadata: it is read from there. (The cache writes its copy to disk
// without waiting: that write must land before the copy is removed, or it would come back.)
await settled(R.VDEM_KEY, v1.fetchedAt);
await Cache._test.forget(R.VDEM_KEY); fs.rmSync(cacheFile(R.VDEM_KEY), { force: true });
const metaNoVer = JSON.parse(OWID_META); metaNoVer.columns[R.VDEM_COLUMN].citationLong = 'V-Dem (2026) – processed by Our World in Data.';
serveOwid(OWID_CSV, JSON.stringify(metaNoVer)); served.set('https://api.ourworldindata.org/v1/indicators/1209753.metadata.json', () => ({ body: OWID_FULL }));
Net.setHostPolicy('api.ourworldindata.org', { minGapMs: 0 });
const v3 = await R.vdemData();
ok(v3.data.meta.version === 'v16' && asked.some((u) => u.includes('api.ourworldindata.org/v1/indicators/1209753')), 'when the citation lacks the version, OWID’s full metadata gives it', v3.data.meta.version);
// Stale: a copy older than the week and its grace, and OWID not answering: the copy is served, marked stale.
const old = new Date(Date.now() - 15 * 86400_000).toISOString();
await settled(R.VDEM_KEY, v3.fetchedAt);
await Cache._test.forget(R.VDEM_KEY); seed(R.VDEM_KEY, v3.data, old);
served.delete(R.VDEM_CSV_URL); served.delete(R.VDEM_META_URL);
const v4 = await R.vdemData();
ok(v4.stale === true && v4.fetchedAt === old && v4.data.byIso.VEN['2025'] === 0.181, 'OWID down: the last copy is served with its own retrieval time, marked stale', { stale: v4.stale, fetchedAt: v4.fetchedAt });
await Cache._test.forget(R.VDEM_KEY); fs.rmSync(cacheFile(R.VDEM_KEY), { force: true }); Cache.retryFailedNow('owid'); serveOwid();
await R.vdemData();

// ───────────────────────── World Bank governance estimates ─────────────────────────
console.log('World Bank Worldwide Governance Indicators');
ok(R.WGI_LIMITS.minCountries === 150 && WB.WB_MIN_VALUES[3] === 150, 'an all-country answer with fewer than 150 economies is refused by default, by the job and by the World Bank reader itself');
ok(await rejects(WB.wbIndicatorAll('GOV_WGI_VA.EST', undefined, 3, { minValues: R.WGI_LIMITS.minCountries }), /held 11 economies with a value: too few to be the whole series/), 'the trimmed fixture (11 economies) is refused under it, in words');
// A reader that sets no floor of its own (the map's year picker, the standard-error layers through the
// map's catalog route) reads the cache keys the job keeps: a cut-short answer is refused for it too.
ok(await rejects(WB.wbIndicatorAll('GOV_WGI_VA.SE', '2020', 3), /GOV_WGI_VA\.SE in 2020 held \d+ economies with a value: too few/), 'a reader without a floor of its own (the map’s year picker, the standard-error layers) is held to the database’s floor: a cut-short answer never lands in the job’s cache keys');
// A year the governance indicators do not cover (they begin in 1996; the map offers 1990) is no figures, not a failure.
served.set(`${WB_BASE}GOV_WGI_PV.EST?format=json&per_page=1000&date=1990&source=3`, () => ({ body: JSON.stringify([WGI_FX['GOV_WGI_PV.EST|2020'][0], WGI_FX['GOV_WGI_PV.EST|2020'][1].map((r: any) => ({ ...r, date: '1990', value: null }))]) }));
const y1990: any = await WB.wbIndicatorAll('GOV_WGI_PV.EST', '1990', 3).catch((e: any) => ({ error: String(e?.message || e) }));
ok(!y1990.error && Object.keys(y1990.data.values).length === 0 && !y1990.stale, 'a year before the indicators began (1990) is an empty answer, not a refused one', y1990.error || y1990.data?.values);
Cache.retryFailedNow('wb');
R.WGI_LIMITS.minCountries = 5; WB.WB_MIN_VALUES[3] = 5; // the fixture is a trimmed copy
// With a copy held, a cut-short answer to a reader without a floor of its own leaves that copy in use, labelled stale.
const seKey = WB.wbKey('wb:all:GOV_WGI_RL.SE:2020', 3); const twoDaysAgo = new Date(Date.now() - 2 * 86400_000).toISOString();
const seRows = WGI_FX['GOV_WGI_RL.SE|2020'][1]; const seValues: Record<string, any> = {};
for (const r of seRows) { const iso = WB.wbRowIso3(r); if (iso && r.value != null) seValues[iso] = { value: r.value, period: r.date }; }
seed(seKey, { code: 'GOV_WGI_RL.SE', label: 'Rule of law: Standard Error', unit: '', short: 'Rule of law: Standard Error', values: seValues, lastUpdated: '2026-09-25' }, twoDaysAgo);
const seUrl = `${WB_BASE}GOV_WGI_RL.SE?format=json&per_page=1000&date=2020&source=3`; const seServe = served.get(seUrl)!;
served.set(seUrl, () => ({ body: JSON.stringify([WGI_FX['GOV_WGI_RL.SE|2020'][0], seRows.slice(0, 3)]) }));
const seRead = await WB.wbIndicatorAll('GOV_WGI_RL.SE', '2020', 3, { grace: 0 });
ok(seRead.stale && seRead.fetchedAt === twoDaysAgo && Object.keys(seRead.data.values).length === Object.keys(seValues).length && Object.keys(seValues).length >= 5, 'with a copy held, that copy stays in use (labelled stale with its retrieval time) when the answer is cut short', { stale: seRead.stale, n: Object.keys(seRead.data.values).length });
served.set(seUrl, seServe); await Cache._test.forget(seKey); fs.rmSync(cacheFile(seKey), { force: true }); Cache.retryFailedNow('wb');
ok(S.WGI.map((w: any) => w.est).join() === 'GOV_WGI_VA.EST,GOV_WGI_PV.EST,GOV_WGI_GE.EST,GOV_WGI_RQ.EST,GOV_WGI_RL.EST,GOV_WGI_CC.EST' && S.WGI.every((w: any) => w.se === w.est.replace('.EST', '.SE')), 'the six estimates and their standard errors, by the codes the API knows');
const pv = await WB.wbIndicatorAll('GOV_WGI_PV.EST', undefined, 3);
ok(pv.data.sourceId === 'world-bank-wgi' && pv.data.lastUpdated === '2026-09-25', 'read under source 3, named as the governance indicators, with the World Bank’s update date', [pv.data.sourceId, pv.data.lastUpdated]);
ok(pv.data.values.SYR.value === -2.3195097 && pv.data.values.TWN.value === 0.9986707, 'Syria keeps its own estimate (−2.32); Taiwan’s row, which the API codes as SYR, is matched by its name to TWN (+1.00)', [pv.data.values.SYR, pv.data.values.TWN]);
ok(pv.data.values.NLD.value === 0.5345177 && pv.data.values.NLD.period === '2025' && !Object.values(pv.data.values).some((v: any) => v.value === 0.707149), 'the Netherlands keeps its own; the Netherlands Antilles (coded NLD, no country id) are left out', pv.data.values.NLD);
ok(['AIA', 'COK', 'GUF', 'JEY', 'MTQ', 'NIU', 'REU'].every((k) => pv.data.values[k]) && pv.data.values.XKX, 'the territories the API gives without a code are matched by name; Kosovo comes as XKX', Object.keys(pv.data.values));
ok(WB.wbRowIso3({ countryiso3code: 'FRA', country: { id: 'FR', value: 'France' } }) === 'FRA' && WB.wbRowIso3({ countryiso3code: 'ZZZ', country: { id: '', value: 'Atlantis' } }) === undefined && WB.wbRowIso3({ countryiso3code: 'KEN' }) === 'KEN', 'a row with a country id keeps its code; one without an id and an unknown name is dropped; rows of the debt statistics (no country object) keep theirs');

console.log('Margins, five-year change and whether it is beyond the margins');
const cell = P.wgiCell({ value: -1.5084, period: '2025' }, { value: 0.2309, period: '2025' }, { value: -1.4603, period: '2020' }, { value: 0.2256, period: '2020' });
ok(Math.abs(cell.m - 1.645 * 0.2309) < 1e-4 && cell.se === 0.2309 && cell.y === '2025', 'the 90% margin is 1.645 standard errors', cell);
ok(Math.abs(cell.d - (-0.0481)) < 1e-9 && cell.prev.y === '2020' && cell.beyond === false, 'the change from five years before (−0.05), within the two years’ margins', cell);
const big = P.wgiCell({ value: 0.5, period: '2025' }, { value: 0.1, period: '2025' }, { value: -0.2, period: '2020' }, { value: 0.1, period: '2020' });
ok(big.beyond === true && Math.abs(big.d - 0.7) < 1e-9, 'a change larger than both margins together (intervals that do not overlap) is beyond the margins', big);
ok(P.wgiCell({ value: 0.5, period: '2025' }, { value: 0.1, period: '2024' }, null, null).m === undefined, 'a standard error of another year is not used as this year’s margin');
const gap = P.wgiCell({ value: 0.5, period: '2024' }, { value: 0.1, period: '2024' }, { value: 0.3, period: '2020' }, { value: 0.1, period: '2020' });
ok(gap.d === undefined && gap.prev === undefined, 'four years apart is not a five-year change: none is shown');
ok(P.wgiCell(undefined, undefined, undefined, undefined) === null && P.wgiCell({ value: NaN, period: '2025' }, null, null, null) === null, 'no estimate: missing (null), not 0');
const noSe = P.wgiCell({ value: 0.5, period: '2025' }, null, { value: 0.1, period: '2020' }, null);
ok(noSe.d === 0.4 && noSe.beyond === undefined, 'without the margins the change is shown, but not judged');
ok(S.shownChange(-1.5084, -1.4603) === -0.05 && S.shownChange(1.047, 1.074) === -0.02 && S.shownChange(0.181, 0.206, 3) === -0.025, 'the change on screen is the difference of the figures as shown, so it adds up');
const vc = P.vdemCell({ '2020': 0.206, '2024': 0.2, '2025': 0.181 });
ok(vc.v === 0.181 && vc.y === '2025' && vc.prev.y === '2020' && vc.d === -0.025 && P.vdemCell(undefined) === null && P.vdemCell({}) === null, 'V-Dem: the latest year and the change from five years before; none without figures');

// ───────────────────────── The other modules' inputs ─────────────────────────
console.log('Inputs from the other modules');
const NOW = Date.parse('2026-11-28T06:00:00Z'); const minuteAgo = new Date(Date.now() - 60_000).toISOString();
// Unrest and coups: the unrest module's own fixtures, through its own readers, into its own cache keys.
U.RSUI_LIMITS.minCountries = 5; U.COUP_LIMITS.minRows = 50;
const rsui = UP.parseRsuiXml(FX('unrest', 'rsui-last36.xml'));
const coupRows = UP.parseCoupCsv(FX('unrest', 'pt-20260829-trimmed.csv'), { nameToIso3: (n: string) => G.countryIdByName(n)?.replace(/^country:/, '') });
seed(U.RSUI_KEY, rsui); seed(U.COUP_KEY, { pageUrl: U.COUP_PAGE, file: { url: 'https://jonathanmpowell.com/wp-content/uploads/2026/08/pt_20260829.csv', file: 'pt_20260829.csv', ext: 'csv', date: '2026-08-29', text: 'csv' }, ...coupRows });
// IMF figures (synthetic, in imfIndicator's shape: country → year → value) and the edition.
seed('imf:GGXWDG_NGDP', { NER: { '2025': 45.6, '2026': 44.1 }, MLI: { '2026': 54.3 }, NOR: { '2026': 41.2 }, VEN: { '2025': 160.2 } });
seed('imf:PCPIPCH', { NER: { '2026': 4.2 }, MLI: { '2026': 3.1 }, NOR: { '2026': 2.6 }, VEN: { '2026': 180.3 } });
seed('imf:BCA_NGDPD', { NER: { '2026': -6.9 }, MLI: { '2026': -5.4 }, NOR: { '2026': 13.8 } });
seed('imf:meta', { dataset: 'WEO', source: 'World Economic Outlook (October 2026)' });
// Travel advice: the US and Canadian lists from the travel module's fixtures (plus one synthetic US
// advisory for Niger, built here); the UK list is not served, so it reads as not read.
T._test.setMinEntries(1);
const usRaw = JSON.parse(FX('travel', 'us-advisories.json'));
usRaw.push({ Title: 'Niger - Level 4: Do Not Travel', Link: 'https://travel.state.gov/content/tsg_aem/us/en/home/international-travel/travel-advisories/destination.ner.html', Category: ['NG'], Summary: '<p>Do not travel to Niger due to crime, terrorism and kidnapping (synthetic advisory for the check).</p>', Published: '2026-10-01T20:00:00-04:00', Updated: '2026-10-01T20:00:00-04:00' });
seed(T.CACHE_KEYS.US, T.lightUs(usRaw), minuteAgo); seed(T.CACHE_KEYS.CA, T.lightCa(JSON.parse(FX('travel', 'ca-index.json'))), minuteAgo);
await T.refreshTravelAdvice();
// Disaster alerts: the hazards module's fixtures, with its clock set to the day they were taken.
H._test.setNow(NOW);
seed(H.GDACS_KEYS.orangeRed, JSON.parse(FX('hazards', 'api-orange-red.json'))); seed(H.GDACS_KEYS.greenNow, JSON.parse(FX('hazards', 'api-green-recent.json')));
seed(H.GDACS_KEYS.rssEq, FX('hazards', 'rss-eq-3m.xml')); seed(H.GDACS_KEYS.rssTc, FX('hazards', 'rss-tc-3m.xml')); seed(H.GDACS_KEYS.cems, JSON.parse(FX('hazards', 'cems-activations.json')));
await H._test.refresh();
// Before the web's loaders have run: conflicts, elections, sanctions and leaders are still loading.
Net.setHostPolicy('api.worldbank.org', { minGapMs: 0 });
const w0 = await R.gatherWorld({ now: NOW });
const st0 = R.inputStatus(w0); const rows0 = R.buildRows(w0);
ok(['conflicts', 'sanctions', 'election', 'tenure'].every((k) => st0[k].ok === false && st0[k].loading === true && /still loading/.test(st0[k].error)), 'inputs whose modules have not loaded yet say “still loading”, in words', ['conflicts', 'sanctions', 'election', 'tenure'].map((k) => st0[k]));
const ner0 = rows0.find((r: any) => r.iso3 === 'NER');
ok(ner0.conflicts === null && ner0.sanctions === null && ner0.election === null && ner0.tenure === null && !ner0.why.election, 'and their cells are missing (null), with no country-level reason invented', ner0);
// Now the web's own data, synthetic: an ongoing conflict, an election, a head of government, the sanctions state.
G.upsertEntity({ id: 'event:conflict-risk-check', type: 'event', name: 'Sahel conflict (check)', depth: 'baseline', attrs: { category: 'conflict', status: 'ongoing', intensity: 'major-war', origin: 'wikipedia' }, sources: ['wikipedia-conflicts'] });
G.setLiveRels('wp-conflicts', [{ from: 'event:conflict-risk-check', to: 'country:NER', type: 'affects', sourceId: 'wikipedia-conflicts' }, { from: 'event:conflict-risk-check', to: 'country:MLI', type: 'affects', sourceId: 'wikipedia-conflicts' }]);
A.liveStatus.conflicts = { ok: true, at: minuteAgo, detail: '1 conflicts', fetchedAt: minuteAgo, sourceId: 'wikipedia-conflicts' };
// A war inside that conflict, in the shape the war sides give it: kind 'theatre', the row's band, its
// own link to a country the row also names. RISK counts the list's rows only.
G.upsertEntity({ id: 'event:conflict-risk-check-war', type: 'event', name: 'Sahel war inside the conflict (check)', depth: 'baseline', parentId: 'event:conflict-risk-check', attrs: { category: 'conflict', status: 'ongoing', kind: 'theatre', intensity: 'major-war', parentConflict: 'event:conflict-risk-check', origin: 'wikipedia' }, sources: ['wikipedia-conflicts'] });
G.setLiveRels('wp-war-sides', [{ from: 'event:conflict-risk-check-war', to: 'country:NER', type: 'affects', role: 'Location of fighting', sourceId: 'wikipedia-conflicts' }]);
G.upsertEntity({ id: 'event:el-2027-02-21-ner-check', type: 'event', name: '2027 Nigerien general election (check)', depth: 'baseline', attrs: { category: 'election', date: '2027-02-21', status: 'scheduled', office: 'President and National Assembly', origin: 'wikipedia' }, sources: ['wikipedia-elections'] });
// A vote over several days that began three days ago (Mali), and one whose last day was yesterday (Norway).
G.upsertEntity({ id: 'event:el-2026-11-25-mli-check', type: 'event', name: '2026 Malian general election (check)', depth: 'baseline', attrs: { category: 'election', date: '2026-11-25', endDate: '2026-12-03', status: 'scheduled', office: 'President', origin: 'wikipedia' }, sources: ['wikipedia-elections'] });
G.upsertEntity({ id: 'event:el-2026-11-20-nor-check', type: 'event', name: '2026 Norwegian vote (check)', depth: 'baseline', attrs: { category: 'election', date: '2026-11-20', endDate: '2026-11-27', status: 'scheduled', office: 'Storting', origin: 'wikipedia' }, sources: ['wikipedia-elections'] });
// A constitutional referendum in Venezuela within the 12 months: a national vote, not an election.
G.upsertEntity({ id: 'event:el-2027-01-10-ven-check', type: 'event', name: '2027 Venezuelan constitutional referendum (check)', depth: 'baseline', attrs: { category: 'election', date: '2027-01-10', status: 'scheduled', office: 'Constitutional referendum', origin: 'wikipedia' }, sources: ['wikipedia-elections'] });
G.setLiveRels('wp-elections', [{ from: 'event:el-2027-02-21-ner-check', to: 'country:NER', type: 'affects', sourceId: 'wikipedia-elections' }, { from: 'event:el-2026-11-25-mli-check', to: 'country:MLI', type: 'affects', sourceId: 'wikipedia-elections' }, { from: 'event:el-2026-11-20-nor-check', to: 'country:NOR', type: 'affects', sourceId: 'wikipedia-elections' }, { from: 'event:el-2027-01-10-ven-check', to: 'country:VEN', type: 'affects', sourceId: 'wikipedia-elections' }]);
A.liveStatus.elections = { ok: true, at: minuteAgo, detail: '1 national elections', fetchedAt: minuteAgo, sourceId: 'wikipedia-elections' };
G.upsertEntity({ id: 'person:risk-check-ner-pm', type: 'person', name: 'A. Check Holder', depth: 'baseline' });
G.setLiveRels('wikidata-leaders', [{ from: 'person:risk-check-ner-pm', to: 'country:NER', type: 'head_of_government', role: 'Prime Minister', validFrom: '2023-08-08', sourceId: 'wikidata' }]);
A.liveStatus.leaders = { ok: false, at: minuteAgo, detail: 'Wikidata is not reached in the offline check', sourceId: 'wikidata' };
const prog = (list: string, program: string, targeted = true) => ({ list, program, count: 3, targeted });
SN._test.setState({
  at: minuteAgo, byName: new Map(), programs: { US: new Map(), UN: new Map(), EU: new Map(), UK: new Map() },
  lists: { US: { count: 9000, fetchedAt: minuteAgo }, EU: { count: 5000, fetchedAt: minuteAgo }, UN: { count: 1000, fetchedAt: minuteAgo }, UK: { count: 0, error: 'offline check: the UK list is not served' } },
  byCountry: new Map([
    ['MLI', { programmes: [prog('UN', 'TEST-UN-PROGRAMME'), prog('US', 'TEST-US-PROGRAMME'), prog('US', 'SDGT', false)], listings: { US: 3, UN: 3, EU: 0, UK: 0 }, recent: [], byType: {} }],
    ['VEN', { programmes: [prog('US', 'TEST-VENEZUELA'), prog('EU', 'VEN')], listings: { US: 3, UN: 0, EU: 3, UK: 0 }, recent: [], byType: {} }],
  ]),
});
R._test.reset();
const w = await R.gatherWorld({ now: NOW });
const st = R.inputStatus(w); const rows = R.buildRows(w);
const row = (iso: string) => rows.find((r: any) => r.iso3 === iso);
ok(rows.length === G.listByType('country').filter((c: any) => c.iso3).length && rows.every((r: any, i: number) => i === 0 || rows[i - 1].name.localeCompare(r.name) <= 0), 'one row per country and territory the terminal knows, in name order', rows.length);
ok(Object.keys(st).sort().join() === S.RISK_COLUMNS.map((c: any) => c.id).sort().join(), 'every column has a status');
const bad0 = Object.entries(st).filter(([, s]: any) => !s.ok).map(([k, s]: any) => `${k}: ${s.error}`);
ok(!bad0.length, 'every input is read once its module has loaded', bad0);
ok(st['wgi:PV'].period === '2025' && st.vdem.period === '2025' && /V-Dem v16/.test(st.vdem.note) && st.unrest.period === '2026-08' && st.coups.period === 'V2026.08.29' && st['imf:debt'].period === '2026' && /October 2026/.test(st['imf:debt'].note), 'each column states its period: WGI 2025, V-Dem v16 2025, IMF unrest to August 2026, coup list V2026.08.29, IMF 2026 (October 2026 edition)', st);
ok(st.travel.ok && /US, Canada/.test(st.travel.note) && /not read yet: UK/.test(st.travel.note), 'travel advice: the governments read, and the one not read, are named', st.travel.note);
ok(/Not read: the UK list/.test(st.sanctions.note || ''), 'sanctions: a list that could not be read is named', st.sanctions);
ok(st.tenure.ok && /Wikidata could not be read/.test(st.tenure.note || '') && /only the hand-checked holders are in/.test(st.tenure.note || ''), 'leaders: Wikidata down is said; the hand-checked records are used', st.tenure);
ok(row('NOR').tenure === null && /not among the hand-checked holders, and Wikidata, which lists the others, could not be read yet/.test(row('NOR').why.tenure), 'a country without a hand-checked holder, while Wikidata is down: missing, and not called “no head of government”', row('NOR').why.tenure);
ok(Object.values(st).every((s: any) => s.sourceIds.length && s.sourceIds.every((id: string) => G.sources.has(id))), 'every column cites registered sources', Object.values(st).flatMap((s: any) => s.sourceIds.filter((id: string) => !G.sources.has(id))));

console.log('Each input, present (Niger)');
const ner = row('NER');
ok(ner.wgi.PV && ner.wgi.PV.v < -1 && ner.wgi.PV.m > 0 && ner.wgi.PV.prev?.y === '2020' && typeof ner.wgi.PV.beyond === 'boolean', 'governance: the six estimates with margins and the change since 2020', ner.wgi.PV);
ok(S.WGI.every((d: any) => ner.wgi[d.key]?.y === '2025'), 'all six dimensions, 2025');
ok(ner.vdem?.v === series.byIso.NER['2025'] && ner.vdem.prev?.y === '2020', 'democracy: V-Dem’s index for 2025 and its change since 2020', ner.vdem);
ok(ner.unrest?.month === '2026-08' && ner.unrest.flagged.length === 0 && ner.unrest.newest === '2026-08', 'unrest: the IMF index for its latest month (August 2026), no month flagged in the last 12', ner.unrest);
ok(ner.coups?.successful === 2 && ner.coups.failed === 2 && ner.coups.last?.date === '2026-08-29' && ner.coups.last.outcome === 'failed' && ner.coups.recentSuccessful.join() === '2023-07-26', 'coups since 2000: two successful (2010, 26 July 2023) and two failed attempts (2021, 29 August 2026), counted apart', ner.coups);
ok(ner.conflicts?.n === 1 && ner.conflicts.top.intensity === 'major-war' && ner.conflicts.top.label === 'Major war', 'armed conflicts: the conflict on its territory, with its intensity', ner.conflicts);
ok(ner.conflicts?.n === 1 && ner.conflicts.items.map((x: any) => x.id).join() === 'event:conflict-risk-check' && st.conflicts.note === '1 ongoing conflicts listed', 'a war inside a listed conflict (from the war sides) is not counted again: Niger’s cell lists the conflict once, and the input counts 1 ongoing conflict listed', { cell: ner.conflicts, note: st.conflicts.note });
ok(ner.sanctions?.n === 0 && ner.sanctions.unread.join() === 'UK', 'sanctions: none aimed at it on the lists read (a known none, 0), and the UK list named as not read', ner.sanctions);
ok(ner.travel?.tier === 4 && ner.travel.against.join() === 'US' && ner.travel.advice[0].words === 'Level 4: Do Not Travel', 'travel advice: the US against all travel, in its own words', ner.travel);
ok(ner.hazards?.n === 0, 'disaster alerts: none going on now (GDACS’s Orange and Red list is complete), a known none', ner.hazards);
ok(ner.election?.date === '2027-02-21' && ner.election.days === 85 && ner.election.sourceId === 'wikipedia-elections' && !ner.election.underway, 'the next national election within 12 months, 85 days ahead', ner.election);
ok(row('MLI').election?.underway === true && row('MLI').election.days === 0 && row('MLI').election.endDate === '2026-12-03', 'a vote held over several days still counts while it is under way (as on the map’s election layer)', row('MLI').election);
ok(row('NOR').election === null && row('NOR').why.election === 'none listed in the next 12 months', 'a vote whose last day was yesterday no longer counts', row('NOR').election);
ok(row('VEN').election === null && row('VEN').why.election === 'none listed in the next 12 months', 'a referendum is not an election: not shown as one', row('VEN').election);
ok(ner.tenure?.name === 'A. Check Holder' && ner.tenure.role === 'Prime Minister' && ner.tenure.days > 1000 && ner.tenure.both === false, 'the head of government and time in office', ner.tenure);
ok(ner.imf.debt?.v === 44.1 && ner.imf.debt.y === '2026' && ner.imf.inflation?.v === 4.2 && ner.imf.ca?.v === -6.9, 'the IMF figures for 2026 (the projection year), not the year before', ner.imf);
const mli = row('MLI');
ok(mli.travel?.against.sort().join() === 'CA,US' && mli.travel.advice.length === 2, 'Mali (real fixtures): the US and Canada both advise against all travel', mli.travel);
ok(mli.sanctions?.n === 2 && mli.sanctions.by.UN.join() === 'TEST-UN-PROGRAMME' && mli.sanctions.by.US.join() === 'TEST-US-PROGRAMME', 'sanctions by imposer: only programmes aimed at the country (not global ones like SDGT)', mli.sanctions);
const ven = row('VEN');
ok(ven.hazards?.n === 1 && ven.hazards.orange === 1 && /Drought/.test(ven.hazards.items[0].title), 'Venezuela: the Orange drought alert going on now (GDACS fixture)', ven.hazards);
ok(ven.imf.debt === null && ven.why['imf:debt'] === 'no IMF figure for 2026' && ven.imf.inflation?.v === 180.3, 'an IMF figure for 2025 only is not shown as 2026: missing, with the reason', ven.imf);

console.log('Missing values are shown as missing');
const esh = row('ESH');
ok(S.WGI.every((d: any) => esh.wgi[d.key] === null && esh.why[`wgi:${d.key}`] === 'not covered by the WGI'), 'Western Sahara, which the WGI does not cover: null in every dimension, with the reason', esh.wgi);
ok(ven.travel === null && /no government the terminal reads \(US, Canada\) lists advice/.test(ven.why.travel), 'Venezuela, for which no government read gives advice in the fixtures: missing, and the governments read are named', ven.why.travel);
const bvt = row('BVT');
ok(bvt && !bvt.independent && bvt.vdem === null && bvt.why.vdem === 'not covered by V-Dem' && bvt.unrest === null && bvt.why.unrest === 'not in the IMF’s index', 'a territory (Bouvet Island): no V-Dem or IMF unrest figure, each with its reason', bvt);
ok(bvt.coups === null && bvt.why.coups === 'not a state the coup list covers' && bvt.imf.debt === null && bvt.flags.length === 0, 'not a state in the coup list (missing, not “no coups”), no IMF figure, and no flags', bvt.coups);
ok(bvt.conflicts?.n === 0 && bvt.sanctions?.n === 0, 'lists that cover every country say none for it: a known zero (conflicts, sanctions)');
const pse = row('PSE');
ok(pse.vdem === null && pse.vdemParts.map((p: any) => p.name).sort().join() === 'Palestine/Gaza,Palestine/West Bank' && pse.why.vdem === 'V-Dem rates Gaza and the West Bank separately', 'Palestine: no V-Dem figure of its own, the two parts shown apart, named as a sentence names them', { vdem: pse.vdem, parts: pse.vdemParts, why: pse.why.vdem });
const unk = row('UNK');
ok(unk.wgi.PV?.v === -0.1798 && unk.vdem?.y === '2025' && unk.unrest?.month, 'Kosovo: the World Bank’s XKX, OWID’s OWID_KOS and the IMF’s KOS all reach the terminal’s UNK', { wgi: unk.wgi.PV, vdem: unk.vdem, unrest: unk.unrest });
const twn = row('TWN'); const syr = row('SYR');
ok(twn.wgi.PV?.v === 0.9987 && twn.wgi.PV.prev?.y === '2020' && syr.wgi.PV?.v === -2.3195, 'Taiwan’s estimates are its own; Syria’s are Syria’s', { twn: twn.wgi.PV, syr: syr.wgi.PV });
ok(rows.every((r: any) => Object.values(r.wgi).every((c: any) => c === null || Number.isFinite(c.v))) && !rows.some((r: any) => r.imf.debt?.v === 0 && !['NER', 'MLI', 'NOR'].includes(r.iso3)), 'no missing value became 0 anywhere');

// ───────────────────────── Flagged inputs ─────────────────────────
console.log('Flagged inputs');
const RULES = S.flagRules('2026');
ok(RULES.length === 11 && new Set(RULES.map((r: any) => r.input)).size === 11 && S.FLAGGING_RULES === 7, 'one rule line per input (11), seven of which can flag', RULES.map((r: any) => r.id));
ok(RULES.filter((r: any) => r.never).map((r: any) => r.id).join() === 'vdem,election,tenure,imf' && /scheduled event, not a risk/.test(RULES.find((r: any) => r.id === 'election').rule), 'the democracy index, the election, the tenure and the IMF figures never flag, and say why (an election is a scheduled event, not a risk)');
ok(/since 1 January 2021/.test(RULES.find((r: any) => r.id === 'coup').rule) && /since 1 January 2022/.test(S.flagRules('2027').find((r: any) => r.id === 'coup').rule) && S.coupFlagSince('2026') === '2021-01-01' && S.coupFlagSince(2030) === '2025-01-01', 'the coup rule’s first day moves with the year (2021 in 2026, 2022 in 2027): computed, never fixed in the code');
const nerFlags = ner.flags.map((f: any) => f.rule).sort().join();
ok(nerFlags === 'conflict,coup,pv,travel', 'Niger: political stability below −1, a successful coup since 2021, a conflict on its territory, against all travel', ner.flags);
ok(ner.flags.every((f: any) => f.input && f.text && f.date && G.sources.has(f.sourceId)), 'each flag names its input, what it rests on, its date and a registered source', ner.flags);
const fpv = ner.flags.find((f: any) => f.rule === 'pv'); const fcoup = ner.flags.find((f: any) => f.rule === 'coup'); const ftr = ner.flags.find((f: any) => f.rule === 'travel'); const fcf = ner.flags.find((f: any) => f.rule === 'conflict');
ok(/Political stability estimate −\d\.\d\d ± \d\.\d\d in 2025/.test(fpv.text) && fpv.date === '2025' && fpv.sourceId === 'world-bank-wgi', 'the governance flag cites the estimate, its margin and its year', fpv);
ok(/26 July 2023/.test(fcoup.text) && fcoup.date === '2023-07-26' && fcoup.sourceId === 'powell-thyne-coups', 'the coup flag cites the date', fcoup);
ok(/US \(“Level 4: Do Not Travel”\)/.test(ftr.text) && ftr.date === '2026-10-02' && ftr.sourceId === 'us-travel-advisories', 'the travel flag cites the government, its words and its date (the State Department’s date: its midnight UTC written in US Eastern time)', ftr);
ok(/Sahel conflict \(check\) \(major war\)/.test(fcf.text) && fcf.date === minuteAgo.slice(0, 10), 'the conflict flag names the conflict and its intensity, dated by the list’s retrieval', fcf);
ok(mli.flags.some((f: any) => f.rule === 'sanctions' && /UN Security Council programme: TEST-UN-PROGRAMME/.test(f.text) && f.sourceId === 'un-consolidated'), 'a UN Security Council programme aimed at it flags; a US one alone would not', mli.flags);
ok(!ven.flags.some((f: any) => f.rule === 'sanctions') && row('NOR').flags.length === 0, 'Venezuela’s US and EU programmes raise no sanctions flag; Norway raises none at all', [ven.flags, row('NOR').flags]);
ok(ner0.flags.every((f: any) => !['conflict', 'sanctions'].includes(f.rule)), 'an input that is not loaded raises no flag');
const rowRed = { wgi: {}, unrest: { month: '2026-08', v: 300, flagged: [{ month: '2026-07', provisional: false }, { month: '2026-08', provisional: true }], behind: 0, newest: '2026-08' }, coups: null, conflicts: null, sanctions: null, travel: null,
  hazards: { n: 1, red: 1, orange: 0, items: [{ id: 'TC1', level: 'Red', title: 'Tropical cyclone X', place: 'Here', dates: '1–3 Nov 2026', from: '2026-11-01T00:00:00Z' }] } };
const fr = P.flagsOf(rowRed, {});
ok(fr.map((f: any) => f.rule).join() === 'unrest,hazard' && /July 2026, August 2026 \(provisional\)/.test(fr[0].text) && fr[0].date === '2026-08' && /Red alert: Tropical cyclone X \(1–3 Nov 2026\)/.test(fr[1].text) && fr[1].date === '2026-11-01', 'built here: unrest flagged by the IMF (provisional month said) and a Red alert flag, each with its date', fr);
const nearLine = P.flagsOf({ wgi: { PV: { v: -1.1, y: '2025', m: 0.3 } } }, {});
ok(/−1 lies within its 90% margin/.test(nearLine[0].text), 'an estimate below −1 but within its margin of the line says so', nearLine);
ok(P.flagsOf({ wgi: { PV: { v: -0.99, y: '2025' } } }, {}).length === 0 && P.flagsOf({ wgi: {} }, {}).length === 0, 'just above the line, or no estimate: no flag');
const coupOld = P.flagsOf({ wgi: {}, coups: { since: 2000, successful: 1, failed: 0, recentSuccessful: [] } }, {});
ok(coupOld.length === 0, 'a successful coup before 2021 does not flag');

// ───────────────────────── The world table's sort ─────────────────────────
console.log('Sorting the world table');
const sv = (r: any, k: string) => S.sortValue(r, k);
const byRl = S.sortRows(rows, (r: any) => sv(r, 'wgi:RL'), false);
const firstMissing = byRl.findIndex((r: any) => r.wgi.RL == null);
ok(firstMissing > 0 && byRl.slice(firstMissing).every((r: any) => r.wgi.RL == null) && byRl.slice(0, firstMissing).every((r: any, i: number, a: any[]) => i === 0 || a[i - 1].wgi.RL.v <= r.wgi.RL.v), 'by rule of law, weakest first: figures in order, countries without one last', byRl.slice(0, 4).map((r: any) => `${r.iso3}:${r.wgi.RL?.v}`));
const byRlDesc = S.sortRows(rows, (r: any) => sv(r, 'wgi:RL'), true);
ok(byRlDesc[0].wgi.RL.v >= byRlDesc[1].wgi.RL.v && byRlDesc.at(-1).wgi.RL == null, 'strongest first: still missing last', [byRlDesc[0].iso3, byRlDesc.at(-1).iso3]);
const tie = S.sortRows([{ name: 'B', x: 1 }, { name: 'A', x: 1 }, { name: 'C', x: null }, { name: 'D', x: 2 }], (r: any) => r.x, true);
ok(tie.map((r: any) => r.name).join() === 'D,A,B,C', 'ties in name order; missing last', tie.map((r: any) => r.name));
const byTravel = S.sortRows(rows, (r: any) => sv(r, 'travel'), true);
ok(byTravel[0].travel.tier === 4 && byTravel.filter((r: any) => r.travel).every((r: any, i: number, a: any[]) => i === 0 || a[i - 1].travel.tier >= r.travel.tier), 'by travel advice, strongest first');
ok(sv(ner, 'election') === 85 && sv(row('NOR'), 'election') === null && sv(ner, 'coups') === 2002 && sv(bvt, 'coups') === null && sv(ner, 'hazards') === 0 && sv(ner, 'flags') === 4, 'sort values: days to the election, successful coups before failed ones, a known zero is 0 and a missing value null', [sv(ner, 'election'), sv(ner, 'coups'), sv(bvt, 'coups')]);

// ───────────────────────── Routes ─────────────────────────
console.log('Routes');
const express = (await import('express')).default;
const app = express(); const api = express.Router(); app.use('/api', api);
R.registerRiskRoutes(api, { start: false });
const srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const port = (srv.address() as any).port;
const get = (p: string) => new Promise<{ status: number; body: any }>((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => { let s = ''; res.on('data', (x) => (s += x)); res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(s) })); }).on('error', reject));
R._test.reset();
const g1 = await get('/api/risk'); const g2 = await get('/api/risk/country/ner'); const g3 = await get('/api/risk/country/country:MLI'); const g4 = await get('/api/risk/country/XX1'); const g5 = await get('/api/risk/country/QQQ');
srv.close();
ok(g1.status === 200 && g1.body.rows.length === rows.length && g1.body.inputs['wgi:PV'].ok && g1.body.flagRules.length === 11 && /since 1 January 2021/.test(g1.body.flagRules.find((r: any) => r.id === 'coup').rule) && g1.body.vdem?.version === 'v16' && g1.body.imfEdition === 'World Economic Outlook (October 2026)', 'GET /api/risk: every country, the inputs’ status, the rules worded for this year, the V-Dem version and the IMF edition', { status: g1.status, keys: Object.keys(g1.body || {}) });
ok(g1.body.refresh?.everyHours === 6 && /checks both by itself every 6 hours/.test(g1.body.refresh.rhythm) && g1.body.refresh.nextAt === undefined && g2.body.refresh?.rhythm === g1.body.refresh.rhythm, 'each answer says how the inputs keep current (every 6 hours, by the sources’ edition dates); no next check while the job is not started', g1.body.refresh);
ok(g2.status === 200 && g2.body.row.iso3 === 'NER' && g2.body.row.name === 'Niger' && g3.status === 200 && g3.body.row.iso3 === 'MLI', 'GET /api/risk/country/:iso3, in any case, or as an entity id', [g2.status, g3.status]);
ok(g4.status === 400 && /three-letter/.test(g4.body.error) && g5.status === 404 && /No country has the code QQQ/.test(g5.body.error), 'a malformed or unknown code is answered in words (400, 404)', [g4, g5]);
ok(g1.body.wgi.years.PV.year === '2025' && g1.body.wgi.years.PV.prevYear === '2020' && g1.body.wgi.years.PV.lastUpdated === '2026-09-25', 'the WGI year, the year compared and the World Bank’s update date are in the answer');

// ───────────────────────── Map layers ─────────────────────────
console.log('Map layers');
const lay = await Reg.registeredLayer('wb:GOV_WGI_PV.EST', {});
ok(lay.kind === 'numeric' && lay.values.NER.period === '2025' && lay.values.UNK && lay.values.TWN?.value === 0.9986707 && lay.sourceIds.join() === 'world-bank-wgi', 'the political stability layer: the catalog’s own id, Kosovo and Taiwan included', Object.keys(lay.values));
ok(/^−\d\.\d\d ± \d\.\d\d \(90% margin of error, 2025; World Bank standard error \d\.\d\d\)$/.test(lay.detail.NER) && /90% margin/.test(lay.note) && /terminal’s calculation/.test(lay.note), 'each country’s 90% margin is in its detail line; the note says what the margin is', [lay.detail.NER, lay.note]);
const lay20 = await Reg.registeredLayer('wb:GOV_WGI_PV.EST', { year: '2020' });
ok(lay20.values.NER.period === '2020' && /, 2020$/.test(lay20.label), 'a year can be asked for', lay20.label);
ok((await Reg.registeredLayer('wb:NY.GDP.MKTP.CD', {})) === undefined, 'other World Bank layers are left to the map’s own route');
const vl = await Reg.registeredLayer('vdem', {});
ok(vl.values.VEN.value === 0.181 && vl.values.VEN.period === '2025' && !vl.values.PSE && /rated separately by V-Dem: Gaza 0\.\d{3} \(2025\); West Bank 0\.\d{3} \(2025\)/.test(vl.detail.PSE) && /CC BY-SA 4\.0/.test(vl.note) && /central estimate/.test(vl.note), 'the V-Dem layer: values with their year, Palestine’s parts named apart, the licence and the missing margin said', [vl.values.VEN, vl.detail.PSE]);
ok(/\(V-Dem v16\), 2025/.test(vl.label) && vl.sourceIds.join() === 'vdem-owid', 'its label names the version and the year', vl.label);

// ───────────────────────── Catalog, layers in the list, sources ─────────────────────────
console.log('Indicator catalog, the Governance group, sources');
const metas = S.WGI.flatMap((d: any) => [CAT.metricMeta(`wb:${d.est}`), CAT.metricMeta(`wb:${d.se}`)]);
ok(metas.every((m: any) => m && m.wbSource === 3 && m.topics.includes('Governance')), 'the six estimates and six standard errors are in the indicator catalog, read from source 3', metas.map((m: any) => m?.id));
ok(CAT.searchMetrics('rule of law', { provider: 'wb' })[0]?.code === 'GOV_WGI_RL.EST', 'searching the catalog for “rule of law” finds the estimate first', CAT.searchMetrics('rule of law', { provider: 'wb' }).slice(0, 2).map((m: any) => m.code));
const gov = L.LAYERS.filter((l: any) => l.group === 'governance');
ok(L.GROUPS.some((g: any) => g.id === 'governance' && g.label === 'Governance') && gov.map((l: any) => l.id).join() === [...S.WGI.map((d: any) => `wb:${d.est}`), 'vdem'].join(), 'a Governance group in the layer list: the six WGI estimates and V-Dem', gov.map((l: any) => l.id));
ok(gov.every((l: any) => /margin/.test(l.hint)) && S.WGI.every((d: any) => L.layerDefFor(`wb:${d.est}`)?.group === 'governance') && L.LAYERS.filter((l: any) => l.id.startsWith('wb:GOV_WGI')).length === 6, 'each says what its margin is; the catalog layers are grouped there, not duplicated', gov.map((l: any) => l.hint.slice(0, 40)));
const src = C.SOURCES.find((s: any) => s.id === 'vdem-owid');
ok(src && /CC BY-SA 4\.0/.test(src.license) && /share-alike/.test(src.license) && /CC BY 4\.0/.test(src.license) && /Our World in Data/.test(src.publisher) && /V-Dem/.test(src.publisher), 'V-Dem through OWID is a registered source: V-Dem’s CC BY-SA 4.0 with its share-alike condition, and OWID’s CC BY 4.0', src);
ok(C.SOURCES.find((s: any) => s.id === 'world-bank-wgi')?.license === 'CC BY 4.0', 'the WGI source: CC BY 4.0');
const COLS = S.riskColumns('2026');
ok(COLS.every((c: any) => c.sourceIds.every((id: string) => G.sources.has(id))) && COLS.filter((c: any) => c.layer).every((c: any) => L.layerDefFor(c.layer)), 'every column cites registered sources, and every column with a map link has a layer the map knows', COLS.filter((c: any) => c.layer && !L.layerDefFor(c.layer)).map((c: any) => c.layer));
const debtCol = (y: string) => S.riskColumns(y).find((c: any) => c.id === 'imf:debt');
ok(debtCol('2026').label === 'Gross government debt, 2026' && debtCol('2026').layer === 'imf:GGXWDG_NGDP:2026' && debtCol('2027').layer === 'imf:GGXWDG_NGDP:2027' && /in 2027/.test(debtCol('2027').note) && !/20\d\d/.test(S.RISK_COLUMNS.find((c: any) => c.id === 'imf:debt').label), 'the IMF columns name the year the rows are for (the server’s), never one fixed when the code loaded', [debtCol('2026'), debtCol('2027').layer]);

// ───────────────────────── The RISK function ─────────────────────────
console.log('The RISK function');
const fn = F.fnByCode('RISK');
ok(fn && fn.title === 'Risk inputs' && fn.group === 'World' && fn.page === '/risk' && fn.entity.hash === 'risk' && fn.need === 'optional' && fn.on.join() === 'country' && fn.examples.join() === 'RISK,VEN RISK' && fn.related.join() === 'WARN,COUP,WAR,SANC', 'RISK is registered as the brief says', fn);
ok(F.fnByCode('WARN').related.includes('RISK'), 'WARN offers RISK next');
ok(!G.byIso3.has('RISK') && F.FUNCTIONS.filter((f: any) => f.code === 'RISK' || f.aliases?.includes('RISK')).length === 1 && F.FUNCTIONS.filter((f: any) => f.entity?.hash === 'risk').length === 1, 'the code is not a country code, used once, and the section belongs to it alone');
const loc = (u: string) => { const x = new URL(u, 'http://x'); return { pathname: x.pathname, search: x.search, hash: x.hash }; };
const alone = F.commandUrl(fn, []);
ok(alone.url === '/risk' && F.fnAt(loc(alone.url))?.fn.code === 'RISK', 'RISK alone → /risk, which reads back as RISK', alone);
const Cmd = await imp('server/command.ts');
const venE = Cmd.resolveCommandEntities('VEN', 2).entities[0];
const p = F.parseCommand('VEN RISK'); const withVen = F.commandUrl(fn, [venE]);
ok(venE?.id === 'country:VEN' && p.fn?.code === 'RISK' && p.head === 'VEN' && withVen.url === '/entity/country%3AVEN#risk' && F.fnAt(loc(withVen.url))?.fn.code === 'RISK' && F.fnAt(loc(withVen.url))?.entityId === 'country:VEN', 'VEN RISK → Venezuela’s profile at the risk section, and back', { venE, url: withVen.url });
ok(/does not apply/.test(F.commandUrl(fn, [{ id: 'company:apple', type: 'company', name: 'Apple Inc.' }]).error || ''), 'RISK on a company says it works on countries');

// ───────────────────────── Keeping itself current, with nobody looking ─────────────────────────
// The job's own round (riskRefresh, then the scheduler), never a page request: the clock is moved on
// by hand, the World Bank and Our World in Data answer from the stubs, and the cache and the kv table
// carry over from round to round as they would in a running terminal.
console.log('Keeping itself current: the job, with no page request (pinned, movable clock; stubbed answers)');
const Ch = await imp('server/changes.ts'); const Live = await imp('server/live.ts');
for (const h of ['api.worldbank.org', 'ourworldindata.org', 'api.ourworldindata.org']) Net.setHostPolicy(h, { minGapMs: 0, retries: 0, failThreshold: 1000 });
const WB_SRC_URL = 'https://api.worldbank.org/v2/sources/3?format=json';
const SRC3 = JSON.parse(fx('wb-source-3.json'));
const serveSource3 = (lastupdated: string, body?: string) => served.set(WB_SRC_URL, () => ({ body: body ?? JSON.stringify([SRC3[0], SRC3[1].map((r: any) => ({ ...r, lastupdated }))]) }));
const wbUrl = (code: string, q: string) => `${WB_BASE}${code}?format=json&per_page=1000&${q}&source=3`;
/** The twelve series as the API answers them for an edition: the fixture as taken (figures to 2025,
 *  compared with 2020), or a later edition built from it here (figures to 2026, each estimate moved by
 *  `shift`, compared with 2021); `rows` cuts every answer short; `body` replaces every answer. */
const serveWgi = (lastupdated: string, o: { to2026?: boolean; shift?: number; rows?: number; body?: string } = {}) => {
  for (const w of S.WGI) for (const code of [w.est, w.se]) {
    const [hl, rl] = WGI_FX[`${code}|latest`]; const [hp, rp] = WGI_FX[`${code}|2020`];
    const shift = code.endsWith('.EST') ? o.shift ?? 0 : 0;
    const latest = rl.map((r: any) => ({ ...r, date: o.to2026 && r.date === '2025' ? '2026' : r.date, value: r.value == null ? null : Math.round((r.value + shift) * 1e7) / 1e7 })).slice(0, o.rows);
    const prev = rp.map((r: any) => ({ ...r, date: o.to2026 ? '2021' : r.date })).slice(0, o.rows);
    served.set(wbUrl(code, 'mrnev=1'), () => ({ body: o.body ?? JSON.stringify([{ ...hl, lastupdated }, latest]) }));
    served.set(wbUrl(code, o.to2026 ? 'date=2021' : 'date=2020'), () => ({ body: o.body ?? JSON.stringify([{ ...hp, lastupdated }, prev]) }));
  }
};
/** OWID's chart metadata for an update (its date, the next it announces, the V-Dem version named in
 *  the long citation), built from the fixture. */
const owidMeta = (lastUpdated: string, o: { next?: string; version?: string } = {}) => {
  const m = JSON.parse(OWID_META); const c = m.columns[R.VDEM_COLUMN];
  c.lastUpdated = lastUpdated; if (o.next) c.nextUpdate = o.next; if (o.version) c.citationLong = c.citationLong.replace('v16', o.version);
  return JSON.stringify(m);
};
/** A later V-Dem release, built here: the fixture with 2026 figures for three countries. */
const CSV_2026 = `${OWID_CSV.trimEnd()}\nNiger,NER,2026,0.141,Africa\nNorway,NOR,2026,0.893,Europe\nVenezuela,VEN,2026,0.172,South America\n`;
const feed = () => Ch.recentChanges({ kinds: [P.EDITION_KIND], limit: 300 });
const feedKeys = () => feed().map((c: any) => c.key).sort();
const HOURS6 = 6 * 3600_000;
ok(P.stableJson({ b: 1, a: [2, { d: 3, c: null }] }) === P.stableJson({ a: [2, { c: null, d: 3 }], b: 1 }) && P.stableJson({ a: 1 }) !== P.stableJson({ a: 2 }), 'the fingerprint of the figures does not depend on the order the source lists them in');

// 1. The first round: a silent starting point.
setNow('2026-11-28T07:00:00Z');
serveSource3('2026-09-25'); serveWgi('2026-09-25'); serveOwid();
const src0 = times(WB_SRC_URL), meta0 = times(R.VDEM_META_URL), pvLatest = wbUrl('GOV_WGI_PV.EST', 'mrnev=1'), pv0 = times(pvLatest);
const j1 = await R.riskRefresh();
const held1 = R.editionsHeld();
ok(j1.fresh === true && j1.recorded === 0 && j1.changed === false && feed().length === 0, 'the first round, with no page open, reads both sources and takes them as its starting point: nothing is announced', j1);
ok(times(WB_SRC_URL) === src0 + 1 && times(R.VDEM_META_URL) === meta0 + 1 && times(pvLatest) === pv0, 'it asks each source for the date of its latest edition (the World Bank’s record of source 3, OWID’s chart metadata); the figures held are of that edition, so they are not downloaded again', { src: times(WB_SRC_URL) - src0, meta: times(R.VDEM_META_URL) - meta0, pv: times(pvLatest) - pv0 });
ok(held1.wgi?.edition === '2026-09-25' && held1.wgi.year === '2025' && /^[0-9a-f]{40}$/.test(held1.wgi.sig) && held1.vdem?.edition === '2026-03-17' && held1.vdem.version === 'v16' && held1.vdem.next === '2027-03-17' && held1.vdem.year === '2025', 'the editions held: the World Bank’s of 25 September 2026 (estimates to 2025), OWID’s of 17 March 2026 (V-Dem v16, next update 17 March 2027), each with a fingerprint of its figures', held1);
ok(j1.newest === '2026-03-17' && R.RISK_JOB.expectNewestDays === 400 && j1.fetchedAt && /first reading/.test(j1.detail) && /nothing is announced/.test(j1.detail) && /checked every 6 hours/.test(R.riskStatus().detail), 'newest is the older edition’s date (the scheduler flags a source more than 400 days without one as frozen); the detail says what the round did, and the job’s record how often it checks', j1);
ok(j1.detail.length <= R.DETAIL_MAX && /\.$/.test(j1.detail) && R.riskStatus().detail.length > R.DETAIL_MAX && R.riskStatus().detail.startsWith(j1.detail), 'the Data page gets the whole sentences that fit in the 600 characters it keeps of a run, none cut mid-word; the job’s own record keeps all of it', { shown: j1.detail.length, kept: R.riskStatus().detail.length, end: j1.detail.slice(-60) });
ok(R.fitDetail(['a b.', 'c d.'], 10) === 'a b. c d.' && R.fitDetail(['aaaa.', 'bbbbbbbbbb.', 'c.'], 10) === 'aaaa.' && R.fitDetail(['one two three four'], 10) === 'one two…' && R.fitDetail([], 10) === '', 'fitting: whole parts in order, stopping at the first that does not fit (no gaps); a first part too long alone is cut after a word, with an ellipsis');
const s1 = R.riskStatus();
ok(s1.fresh === true && s1.lastSuccessAt && s1.failures === 0 && s1.sources.wgi.edition === '2026-09-25' && s1.sources.vdem.next === '2027-03-17', 'the job’s state is kept in the kv table, so a restart knows it', s1);

// 2. Again, and after a restart: nothing recorded, nothing asked.
setNow('2026-11-28T07:30:00Z');
const n2 = asked.length; const j2 = await R.riskRefresh();
ok(j2.fresh && j2.recorded === 0 && !j2.changed && asked.length === n2, 'half an hour later: nothing recorded and nothing asked (the round’s copies are kept)', { j2, asked: asked.slice(n2) });
await settled('wb:sources:3', s1.sources.wgi.checkedAt); await settled(R.VDEM_META_KEY, s1.sources.vdem.checkedAt);
await Cache._test.forget('wb:sources:3'); await Cache._test.forget(R.VDEM_META_KEY);
const j3 = await R.riskRefresh();
ok(j3.fresh && j3.recorded === 0 && feed().length === 0 && asked.length === n2, 'after a restart (the copies read again from disk): still nothing recorded, nothing asked', asked.slice(n2));

// 3. A new World Bank edition, found within hours: recorded once, the rows follow at once.
setNow('2027-09-24T12:00:00Z');
serveSource3('2027-09-24'); serveWgi('2027-09-24', { to2026: true, shift: 0.01 });
Live.flush();
const pv3 = times(pvLatest);
const j4 = await R.riskRefresh({ lastSuccessAt: Date.parse('2027-09-24T06:00:00Z') });
const c4 = Ch.getChange('governance:wgi:2027-09-24');
ok(j4.fresh && j4.recorded === 1 && j4.changed && c4, 'a new World Bank edition (24 September 2027), with no page open: read and recorded once', j4);
ok(c4 && c4.kind === 'governance' && c4.sourceId === 'world-bank-wgi' && c4.at === '2027-09-24T00:00:00Z' && c4.importance === 5 && c4.quality === 'estimate' && /worldbank\.org/.test(c4.url) && /Importance 5/.test(c4.detail), 'the change: its kind, its source, the edition’s own date, importance 5 with its reason, a link', c4);
ok(c4 && /Worldwide Governance Indicators updated \(24 September 2027\)/.test(c4.title) && /now run to 2026/.test(c4.detail) && /edition held before, of 25 September 2026, ran to 2025/.test(c4.detail) && !/Found late/.test(c4.detail), 'it names the edition, the year its estimates reach and the edition before; found within hours, it is not late', c4);
ok(c4 && c4.entityIds.includes('igo:world-bank') && ['country:NER', 'country:TWN', 'country:UNK', 'country:SYR'].every((id) => c4.entityIds.includes(id)), 'it concerns the World Bank and each country the edition covers (Taiwan and Kosovo included)', c4?.entityIds);
ok(times(pvLatest) === pv3 + 1 && times(wbUrl('GOV_WGI_PV.EST', 'date=2021')) === 1, 'the copies of the edition before were read again, once; the year five years before the new one (2021) was read', [times(pvLatest) - pv3]);
const ner4 = (await R.riskCountry('NER')).row;
ok(ner4.wgi.PV.y === '2026' && ner4.wgi.PV.prev?.y === '2021' && ner4.wgi.PV.v === Math.round((WGI_FX['GOV_WGI_PV.EST|latest'][1].find((r: any) => r.countryiso3code === 'NER').value + 0.01) * 1e4) / 1e4, 'the rows show the new edition at once: Niger’s 2026 estimate, compared with 2021', ner4.wgi.PV);
ok((Live.flush()?.sources || []).includes('risk'), 'open pages are told (a live update named “risk”)');
setNow('2027-09-24T18:00:00Z');
const j5 = await R.riskRefresh();
ok(j5.fresh && j5.recorded === 0 && !j5.changed && feedKeys().join() === 'governance:wgi:2027-09-24', 'the next round: the same edition, nothing recorded again', feedKeys());

// 4. Seven months off, then a V-Dem update found late, once.
setNow('2028-05-01T06:00:00Z');
served.set(R.VDEM_META_URL, () => ({ body: owidMeta('2028-03-20', { next: '2029-03-19', version: 'v17' }) }));
served.set(R.VDEM_CSV_URL, () => ({ body: CSV_2026, type: 'text/csv' }));
const j6 = await R.riskRefresh();
const c6 = Ch.getChange('governance:vdem:2028-03-20');
ok(j6.fresh && j6.recorded === 1 && c6 && /Found late: the terminal had not read Our World in Data since 24 September 2027/.test(c6.detail) && c6.importance === 4 && /Importance 4 \(one lower, as it was found late\): /.test(c6.detail) && !/Importance 5/.test(c6.detail), 'after seven months off, the first round finds OWID’s update of 20 March 2028 and records it once, marked late (importance 4)', c6);
ok(c6 && /V-Dem v17/.test(c6.title) && /now runs to 2026/.test(c6.detail) && /update held before, of 17 March 2026 \(V-Dem v16\), ran to 2025/.test(c6.detail) && /next update on 19 March 2029/.test(c6.detail) && /CC BY-SA 4\.0/.test(c6.detail) && c6.at === '2028-03-20T00:00:00Z' && c6.sourceId === 'vdem-owid' && c6.entityIds.includes('country:VEN') && c6.entityIds.includes('country:PSE'), 'it names V-Dem’s version, the years, the update before, the next update and the share-alike licence, dated by OWID’s own date', c6);
ok(feedKeys().join() === 'governance:vdem:2028-03-20,governance:wgi:2027-09-24', 'the World Bank’s edition, read again after its week, is not recorded again', feedKeys());
const j7 = await R.riskRefresh();
ok(j7.recorded === 0 && feed().length === 2, 'a second round at once records nothing');

// 5. A new date with the same figures (and the same V-Dem version): taken in, not announced.
setNow('2028-05-02T13:00:00Z');
served.set(R.VDEM_META_URL, () => ({ body: owidMeta('2028-05-02', { next: '2029-03-19', version: 'v17' }) }));
const csv5 = times(R.VDEM_CSV_URL);
const j8 = await R.riskRefresh();
ok(j8.recorded === 0 && !j8.changed && times(R.VDEM_CSV_URL) === csv5 + 1 && R.editionsHeld().vdem.edition === '2028-05-02' && /same figures as the edition before; nothing is announced/.test(j8.detail), 'OWID dates a new update with the same figures: read once, taken in, not announced', j8.detail);

// 6. The World Bank's record moves before its series do.
setNow('2028-09-23T08:00:00Z');
serveSource3('2028-09-23');
const pv6 = times(pvLatest);
const j9 = await R.riskRefresh();
ok(j9.fresh && j9.recorded === 0 && j9.nextInMs === 3600_000 && /lists an update of 23 September 2028, but its figures still carry the one of 24 September 2027/.test(j9.detail), 'the record names a new edition its series do not carry yet: nothing recorded, and the job asks to look again within the hour', j9);
ok(times(pvLatest) === pv6 + 1, 'the copies were asked for again once (they were read before that date)', times(pvLatest) - pv6);
R._test.reset();
const st9 = (await R.riskWorld()).inputs['wgi:PV'];
ok(st9.stale === true && /lists an update of 23 September 2028; the copy in use is the edition of 24 September 2027/.test(st9.note) && !st9.checkedAt && !st9.unconfirmed, 'the page labels the copy in use as the edition before (and does not call it confirmed)', st9);
setNow('2028-09-23T08:20:00Z');
const j10 = await R.riskRefresh();
ok(j10.recorded === 0 && times(pvLatest) === pv6 + 1 && j10.nextInMs === 3600_000, 'twenty minutes later: not asked again (no loop)', times(pvLatest) - pv6);
setNow('2028-09-23T09:10:00Z');
serveWgi('2028-09-23', { to2026: true, shift: 0.02 });
const j11 = await R.riskRefresh();
ok(j11.fresh && j11.recorded === 1 && times(pvLatest) === pv6 + 2 && Ch.getChange('governance:wgi:2028-09-23') && j11.nextInMs === undefined, 'an hour later the series carry it: read and recorded once, and the regular rounds resume', j11);

// 7. The World Bank answers a challenge page: the last good copy stays, labelled; tried again soon.
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking your browser before accessing api.worldbank.org.</body></html>';
setNow('2028-10-02T06:00:00Z'); // over a week since the series were read: the weekly read is due
serveSource3('', CHALLENGE); serveWgi('2028-09-23', { body: CHALLENGE });
const n12 = feed().length;
const j12 = await R.riskRefresh();
ok(!j12.fresh && j12.recorded === 0 && feed().length === n12 && /Not current: /.test(j12.detail) && /edition check: not read afresh \(Non-JSON response from api\.worldbank\.org/.test(j12.detail) && /World Bank governance series: \d+ of 24 not read afresh \(Non-JSON response from api\.worldbank\.org[^;]*; the oldest copy in use was read 23 September 2028, 09:1\d UTC/.test(j12.detail), 'the run is not fresh, records nothing, and says why and which copies are in use (the series that failed, in one line)', j12.detail);
ok(j12.detail.startsWith('Not current: ') && /\d+ of 24 not read afresh/.test(j12.detail.slice(0, 600)) && j12.detail.length < 1500, 'the reason comes first and fits in the 600 characters the Data page shows of a run', { length: j12.detail.length, head: j12.detail.slice(0, 120) });
ok(R.riskStatus().failures === 1 && R.riskStatus().lastSuccessAt.startsWith('2028-09-23') && R.riskStatus().sources.wgi.edition === '2028-09-23' && /Non-JSON/.test(R.riskStatus().sources.wgi.error), 'the failure is counted; the last fresh round and the edition last confirmed are kept', R.riskStatus());
R._test.reset();
const w12 = await R.riskWorld(); const st12 = w12.inputs['wgi:PV']; const ner12 = w12.rows.find((r: any) => r.iso3 === 'NER');
ok(ner12.wgi.PV?.y === '2026' && st12.ok && st12.stale === true && st12.fetchedAt.startsWith('2028-09-23') && /could not reach the World Bank to confirm/.test(st12.note) && st12.checkedAt?.startsWith('2028-09-23') && st12.unconfirmed === true, 'the last good copy stays in use, labelled: its retrieval date, when it was last confirmed, and why it is not confirmed now', st12);

// 8. Empty or short answers are failures: nothing is recorded from them, the copy held stays.
setNow('2028-10-02T12:10:00Z'); // the next round: each source's record is asked again
Cache.retryFailedNow(); serveSource3('2028-10-02'); serveWgi('2028-10-02', { to2026: true, shift: 0.05, rows: 3 });
served.set(R.VDEM_META_URL, () => ({ body: owidMeta('2028-10-01', { next: '2029-03-19', version: 'v17' }) }));
served.set(R.VDEM_CSV_URL, () => ({ body: 'entity,code,year,electdem_vdem__estimate_best,owid_region\n', type: 'text/csv' }));
const n13 = feed().length;
const j13 = await R.riskRefresh(); const d13 = R.riskStatus().detail;
ok(!j13.fresh && j13.recorded === 0 && feed().length === n13 && /held \d economies with a value: too few/.test(d13) && /lists an update of 2 October 2028, but its figures still carry the one of 23 September 2028/.test(d13) && /held 0 countries with a country code: too few/.test(d13), 'a World Bank edition answered with a handful of economies and an empty V-Dem file are refused, in words, and nothing is recorded', d13);
ok(j13.detail.startsWith('Not current: ') && /held \d economies with a value: too few/.test(j13.detail) && /held 0 countries with a country code: too few/.test(j13.detail) && j13.detail.length <= R.DETAIL_MAX && d13.startsWith(j13.detail), 'the Data page’s copy gives both reasons first and fits; the note that follows them is in the job’s record', { shown: j13.detail.length, kept: d13.length });
R._test.reset();
const w13 = await R.riskWorld();
ok(w13.inputs['wgi:PV'].stale && /lists an update of 2 October 2028/.test(w13.inputs['wgi:PV'].note) && w13.rows.find((r: any) => r.iso3 === 'NER').wgi.PV?.y === '2026' && w13.inputs.vdem.stale && /Our World in Data lists an update of 1 October 2028; the copy in use is the edition of 2 May 2028/.test(w13.inputs.vdem.note) && w13.rows.find((r: any) => r.iso3 === 'VEN').vdem?.y === '2026', 'the copies held stay in use, each labelled as the edition before the one the source lists', [w13.inputs['wgi:PV'], w13.inputs.vdem]);
ok(R.editionsHeld().wgi.edition === '2028-09-23' && R.editionsHeld().vdem.edition === '2028-05-02', 'the editions held do not move on a refused answer');

// 9. Nothing floods.
Cache.retryFailedNow(); serveSource3('2028-09-23'); serveWgi('2028-09-23', { to2026: true, shift: 0.02 });
served.set(R.VDEM_META_URL, () => ({ body: owidMeta('2028-05-02', { next: '2029-03-19', version: 'v17' }) })); served.set(R.VDEM_CSV_URL, () => ({ body: CSV_2026, type: 'text/csv' }));
let t9 = Date.parse('2028-10-02T13:00:00Z'); const n14 = feed().length; let rec9 = 0;
const asked9 = () => ({ src: times(WB_SRC_URL), meta: times(R.VDEM_META_URL), pv: times(pvLatest), csv: times(R.VDEM_CSV_URL) }); const a9 = asked9();
for (let i = 0; i < 12; i++) { setNow(new Date(t9 += HOURS6).toISOString()); rec9 += (await R.riskRefresh()).recorded; }
ok(rec9 === 0 && feed().length === n14 && R.riskStatus().fresh === true, 'twelve more rounds (three days) with nothing new: nothing recorded', rec9);
const b9 = asked9();
ok(b9.src - a9.src === 12 && b9.meta - a9.meta === 12 && b9.pv - a9.pv <= 1 && b9.csv - a9.csv <= 1, 'no round skips its reads: each of the 12 asks the World Bank and Our World in Data for the date of their latest edition, and the figures are downloaded only when due (at most once here)', { src: b9.src - a9.src, meta: b9.meta - a9.meta, pv: b9.pv - a9.pv, csv: b9.csv - a9.csv });
serveSource3('2027-09-24');
setNow(new Date(t9 += HOURS6).toISOString());
const j15 = await R.riskRefresh();
serveSource3('2028-09-23'); setNow(new Date(t9 += HOURS6).toISOString());
const j16 = await R.riskRefresh();
ok(j15.recorded === 0 && /earlier update date \(24 September 2027\)/.test(j15.detail) && j16.recorded === 0 && R.editionsHeld().wgi.edition === '2028-09-23' && feed().length === n14, 'a server answering from two versions in turn (an earlier date, then the later again): nothing recorded either way', [j15.detail.slice(0, 200)]);
// Figures corrected without a new date: one change per distinct set of figures, whatever the flips.
const flips: number[] = [];
for (const shift of [0.03, 0.03, 0.02, 0.03, 0.02]) {
  serveWgi('2028-09-23', { to2026: true, shift }); setNow(new Date(t9 += 8 * 86400_000).toISOString()); // the weekly read
  flips.push((await R.riskRefresh()).recorded);
}
const revs = feed().filter((c: any) => /:revised:/.test(c.key));
ok(flips.join() === '1,0,1,0,0' && revs.length === 2 && revs.every((c: any) => c.importance === 3 && c.kind === 'governance' && /revised without a new edition date/.test(c.title) && /still dates its edition 23 September 2028/.test(c.detail) && c.at.startsWith('20')), 'figures corrected under the same date: recorded as a revision (importance 3), once per distinct set of figures, however often they flip', { flips, revs: revs.map((c: any) => c.key) });

// 10. The rows follow the other modules at once.
R._test.reset();
const m1 = (await R.riskCountry('MLI')).row.sanctions;
SN._test.setState({
  at: new Date().toISOString(), byName: new Map(), programs: { US: new Map(), UN: new Map(), EU: new Map(), UK: new Map() },
  lists: { US: { count: 9000, fetchedAt: new Date().toISOString() }, EU: { count: 5000, fetchedAt: new Date().toISOString() }, UN: { count: 1000, fetchedAt: new Date().toISOString() }, UK: { count: 0, error: 'offline check: the UK list is not served' } },
  byCountry: new Map([['MLI', { programmes: [prog('UN', 'TEST-UN-PROGRAMME'), prog('US', 'TEST-US-PROGRAMME'), prog('EU', 'TEST-EU-PROGRAMME')], listings: { US: 3, UN: 3, EU: 3, UK: 0 }, recent: [], byType: {} }]]),
});
Live.publish('sanctions'); Live.flush();
const m2 = (await R.riskCountry('MLI')).row.sanctions;
ok(m1.n === 2 && m2.n === 3 && m2.by.EU?.join() === 'TEST-EU-PROGRAMME', 'a sanctions list that changes reaches the rows at once (read from the sanctions module, never copied)', [m1, m2]);

// 11. On the scheduler (server/schedule.ts, on a pinned clock moved with this file's): the round runs
// by itself when due, is tried again on the scheduler's ladder after a round that could not read
// everything, catches up once after sleep, and is flagged as frozen when no new edition comes.
console.log('The job runs by itself, on the scheduler');
const srcRisk = fs.readFileSync('server/risk.ts', 'utf8');
ok(!/\bset(Interval|Timeout)\s*\(/.test(srcRisk) && /registerJob\(\{\s*\.\.\.RISK_JOB,/.test(srcRisk) && /raceTimeout\(p\.then/.test(srcRisk), 'no timer of its own: the job is registered with the scheduler, and the page’s wait for slow inputs is the scheduler’s raceTimeout');
ok(/^registerOnView\(RISK_ON_VIEW\);/m.test(fs.readFileSync('server/index.ts', 'utf8')), 'the server declares the IMF figures as read when a page shows them, so the Data page lists them with the reason');
const SC = await imp('server/schedule.ts');
SC._test.reset();
setNow(new Date(t9 += HOURS6).toISOString());
const ran11 = R.riskStatus().lastRunAt; const n11 = feed().length;
const tStart = Date.now(); SC._test.pin(tStart); // the scheduler's clock, moved with this file's clock below
R.startRisk(); SC._test.only(['risk']); SC.startScheduler();
// Move both clocks and tick; a round with every answer at hand can end before the tick returns, so
// what ran is read from the job's count of runs.
const step = async (ms: number, monoMs?: number) => { setNow(new Date(Date.now() + ms).toISOString()); await SC._test.tick(Date.now(), monoMs === undefined ? undefined : SC._test.mono() + monoMs); await SC._test.idle(); return SC.jobStatus('risk'); };
const untilDue = (s: any) => Date.parse(s.nextAt) - Date.now();
const s0 = SC.jobStatus('risk');
ok(s0 && s0.label === R.RISK_JOB.label && s0.group === 'world' && s0.everyMs === HOURS6 && s0.priority === 3 && s0.sourceIds.join() === 'world-bank-wgi,vdem-owid' && s0.expectNewestDays === 400 && s0.rhythm === R.RISK_JOB.rhythm, 'started, it is a job of the scheduler: every 6 hours, its two sources and their rhythm, the newest edition expected within 400 days', s0);
ok(s0?.nextAt === new Date(tStart + 60_000).toISOString() && s0.nextKind === 'start' && R._test.refreshView().nextAt === s0.nextAt, 'its first round is planned a minute on, and the page’s next check is the scheduler’s', [s0?.nextAt, R._test.refreshView().nextAt]);
ok((await step(30_000)).runs === 0 && R.riskStatus().lastRunAt === ran11, 'nothing runs before it is due');
const sa = await step(30_000);
ok(sa.runs === 1 && sa.lastReason === 'start' && sa.lastOutcome === 'fresh' && sa.state === 'ok' && R.riskStatus().lastRunAt !== ran11 && Math.abs(Date.parse(R.riskStatus().lastRunAt) - Date.parse(sa.lastRunAt)) < 5000, 'with nobody calling anything, the scheduler runs the round when it is due, and it reads everything', [sa.runs, sa.lastReason, sa.lastOutcome]);
ok(sa.newest === '2028-05-02' && !!sa.fetchedAt && !sa.notRefreshed && /checked every 6 hours/.test(sa.detail || '') && sa.nextKind === 'regular' && Date.parse(sa.nextAt) - Date.parse(sa.lastRunAt) === HOURS6 && R._test.refreshView().nextAt === sa.nextAt, 'the Data page gets the older edition’s date as newest, the oldest copy relied on and what the round found; the next round is 6 hours on, and the page says when', [sa.newest, sa.fetchedAt, sa.nextAt]);
// The World Bank answers a challenge page from now on: the scheduler books the retries.
serveSource3('', CHALLENGE);
let sb = await step(untilDue(sa));
ok(sb.runs === 2 && sb.lastReason === 'regular' && sb.lastOutcome === 'stale' && sb.state === 'stale copy' && (sb.detail || '').startsWith('Not current: ') && /edition check: not read afresh/.test(sb.detail || '') && R.riskStatus().fresh === false && feed().length === n11, 'a round that could not ask the World Bank is not fresh and records nothing: the Data page shows why, first', [sb.lastOutcome, sb.state, (sb.detail || '').slice(0, 160)]);
const ladder: number[] = [];
for (let i = 0; i < 5; i++) { ladder.push((Date.parse(sb.nextAt) - Date.parse(sb.lastRunAt)) / 60_000); if (i < 4) sb = await step(untilDue(sb)); }
ok(ladder.join() === '5,15,45,90,90' && sb.runs === 6 && sb.lastReason === 'retry' && sb.nextKind === 'retry' && R._test.refreshView().nextAt === sb.nextAt, 'while it keeps failing, the scheduler tries it again after 5, 15 and 45 minutes, then every 90 minutes (a quarter of the interval), and the page says when', { ladder, runs: sb.runs });
serveSource3('2028-09-23');
const sc = await step(untilDue(sb));
ok(sc.runs === 7 && sc.lastReason === 'retry' && sc.lastOutcome === 'fresh' && sc.lastFreshAt === sc.lastRunAt && R.riskStatus().fresh === true && R.riskStatus().failures === 0 && sc.nextKind === 'regular' && Date.parse(sc.nextAt) - Date.parse(sc.lastRunAt) === HOURS6, 'once the World Bank answers, the round is fresh, on the Data page and on the page, and the next one is 6 hours on', [sc.runs, sc.lastOutcome, sc.nextKind]);
// The computer sleeps for 30 hours: the round that fell due meanwhile runs once on waking, as a catch-up.
const sd = await step(30 * 3600_000, 60_000); const g11 = SC.gaps()[0];
ok(sd.runs === 8 && sd.lastReason === 'catch-up' && sd.lastOutcome === 'fresh' && g11?.kind === 'asleep' && g11.due.join() === 'risk' && !!g11.caughtUpAt, 'after 30 hours asleep the scheduler records the gap and runs the round that fell due, as a catch-up', [sd.runs, sd.lastReason, g11]);
ok((await step(60_000)).runs === 8 && feed().length === n11, 'once; and none of these rounds recorded anything (no source published)', feed().length - n11);
// Eight months on, both sources still answer with the editions held: OWID's of 2 May 2028 is now
// more than 400 days old, and it had announced its next update for 19 March 2029.
const se = await step(240 * 86400_000, 60_000);
ok(se.runs === 9 && se.lastOutcome === 'fresh' && se.state === 'frozen' && se.frozenSince === se.lastRunAt && se.newest === '2028-05-02' && /expected its next update of V-Dem’s index on 19 March 2029; there is none yet/.test(se.detail || '') && feed().length === n11, 'a source that answers but has published nothing for over 400 days: the Data page flags the job as frozen, and the detail names the update that is overdue', [se.state, se.newest, se.frozenSince, (se.detail || '').slice(0, 240)]);
SC._test.reset();

console.log(failures ? `\n${failures} check(s) failed` : '\nAll risk-input checks passed');
process.exit(failures ? 1 : 0);
