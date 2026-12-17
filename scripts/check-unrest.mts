// Offline checks for unrest and coups: the IMF Reported Social Unrest Index reader (SDMX XML), the
// flagged months and the 24-month window, the map layers' rules, the Powell & Thyne coup list reader
// (CSV), the newest-version link finder and the authors' note on a saved copy of the dataset page,
// the fetch path through the network gate and the cache (with staleness), the change feed (one
// change per new attempt, none on reload, a recode says so, an old attempt added later is not
// announced), a refresh round, the routes, the sources and the COUP function's examples.
// Run: npm run check:unrest
//
// Fixtures in scripts/fixtures/unrest/ are trimmed from real answers retrieved on 28 November 2026:
// the IMF SDMX answer (ten countries; one month removed to test a gap; the file says so), the coup
// CSV pt_20260829.csv (66 of its 497 rows, unchanged: all 25 since 2016, and older rows chosen for
// former states, the oldest attempt and a long history such as Niger's; stored with Unix line ends,
// which the check turns back into the file's Windows ones) and the dataset page (main
// content only; the file says so). Variants that do not exist in the real data (a malformed row, a
// recoded outcome, a newer version offered only as a spreadsheet, a cut-off file) are built in this
// file and say so.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
// A fixed clock, the day after the newest version of the coup list the check offers (1 December 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-02T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-unrest-check-'));
const fx = (f: string) => fs.readFileSync(path.resolve('scripts/fixtures/unrest', f), 'utf8');
// Nothing here may reach the network. Pages served from fixtures are listed in `served`; anything
// else fails loudly.
const served = new Map<string, () => string>();
globalThis.fetch = (async (u: any) => {
  const url = String(u?.url || u);
  const body = served.get(url);
  if (!body) throw new Error(`network call in an offline check: ${url}`);
  return new Response(body(), { status: 200, headers: { 'content-type': url.endsWith('.csv') ? 'text/csv' : 'text/html' } });
}) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, at = new Date(Date.now() - 60_000).toISOString()) => {
  fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true });
  fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt: at, payload }));
};
const unseed = (key: string) => { try { fs.unlinkSync(cacheFile(key)); } catch { /* not there */ } };
// The cache writes a fresh copy to disk without waiting; wait until that write has landed, so it
// cannot overwrite a copy seeded afterwards (a race seen when the suites run side by side).
const settled = async (key: string, at: string) => {
  for (let i = 0; i < 250; i++) {
    try { if (JSON.parse(fs.readFileSync(cacheFile(key), 'utf8')).fetchedAt === at) return; } catch { /* not written yet */ }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`the cache copy of ${key} retrieved ${at} never reached the disk`);
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown, re?: RegExp) => { try { fn(); return false; } catch (e: any) { return !re || re.test(String(e?.message)); } };

const P = await imp('server/unrestParse.ts');
const U = await imp('server/unrest.ts');
const Cow = await imp('server/data/cowCodes.ts');
const R = await imp('server/mapRegistry.ts');
const Ch = await imp('server/changes.ts');
const Cache = await imp('server/cache.ts');
const Net = await imp('server/net.ts');
const G = await imp('server/graph.ts');
const C = await imp('server/data/curated.ts');
const L = await imp('src/map/layers.ts');
const F = await imp('shared/functions.ts');
Net.setHostPolicy('jonathanmpowell.com', { minGapMs: 0 }); // the polite gap is for the real site
// The real file has 497 rows and anything under 100 is refused as not the whole list; the fixture
// is a trimmed copy of 66 rows, so the floor is lowered for these checks (and tested below).
ok(U.COUP_LIMITS.minRows === 100, 'a coup file of fewer than 100 rows is refused by default');
U.COUP_LIMITS.minRows = 50;
// Likewise the IMF index: about 133 countries, and an answer with fewer than 100 is refused. The
// fixture keeps ten, so the floor is lowered here (and tested below).
ok(U.RSUI_LIMITS.minCountries === 100, 'an IMF answer with fewer than 100 countries is refused by default');
U.RSUI_LIMITS.minCountries = 5;

const NOW = Date.parse('2026-11-28T12:00:00Z');
const XML = fx('rsui-last36.xml');
// The real file has Windows line ends. Git stores text fixtures with Unix line ends
// (.gitattributes), so the file's own line ends are put back here; the Unix form is read below too.
const CSV = fx('pt-20260829-trimmed.csv').replace(/\r?\n/g, '\r\n');
const PAGE = fx('coups-page.html');
const CSV_URL = 'https://jonathanmpowell.com/wp-content/uploads/2026/08/pt_20260829.csv';

// ───────────────────────── The IMF index ─────────────────────────
console.log('IMF Reported Social Unrest Index (SDMX)');
const d = P.parseRsuiXml(XML);
ok(Object.keys(d.countries).sort().join() === 'BDI,BGD,CHN,FRA,HKG,MDG,NER,PSE,UNK,ZMB', 'ten countries, the IMF’s KOS and WBG read as the terminal’s UNK (Kosovo) and PSE (Palestine)', Object.keys(d.countries).sort());
ok(d.countries.UNK.code === 'KOS' && d.countries.PSE.code === 'WBG', 'each keeps the IMF’s own code');
ok(d.latest === '2026-08' && d.skipped.series.length === 0 && d.skipped.obs === 0, 'the newest month is August 2026; nothing skipped in a clean answer', { latest: d.latest, skipped: d.skipped });
ok(/International Monetary Fund/.test(d.meta.license || '') && /Barrett/.test(d.meta.citation || '') && /China and Hong Kong/.test(d.meta.description || ''), 'the licence, the suggested citation and the China / Hong Kong note are read from the answer', d.meta);
ok(d.countries.MDG.index['2025-10'] > 12000 && d.countries.MDG.events['2025-10'] === 1, 'Madagascar, October 2025: index above 12,000 and a flagged month', [d.countries.MDG.index['2025-10'], d.countries.MDG.events['2025-10']]);
ok(d.countries.BDI.index['2026-05'] === 0 && !('2026-06' in d.countries.BDI.index), 'a zero is a value (no unrest reported), a month not published is absent', d.countries.BDI.index['2026-05']);
const ner = P.countryUnrest(d, 'NER', 24);
ok(ner.months.length === 24 && ner.months[0].month === '2024-09' && ner.months[23].month === '2026-08', 'the window is the 24 months to the newest month', [ner.months[0].month, ner.months[23].month]);
ok(ner.months.find((p: any) => p.month === '2026-03').value === null && ner.missing.join() === '2026-03', 'a month the IMF did not publish is null and listed as missing, never 0', ner.missing);
ok(ner.months.find((p: any) => p.month === '2026-03').events === 0, 'the flag for that month is still read (the event series has it)');
const bdi = P.countryUnrest(d, 'BDI', 24);
ok(bdi.latest.month === '2026-05' && bdi.behind === 3 && bdi.missing.join() === '2026-06,2026-07,2026-08', 'a country the IMF has not updated: its own latest month, three months behind, the gap listed', { latest: bdi.latest, behind: bdi.behind, missing: bdi.missing });
ok(P.countryUnrest(d, 'USA') === undefined, 'a country outside the fixture has no figures (not zeros)');
ok(P.monthOf('2026-M08') === '2026-08' && P.monthOf('2026M08') === '2026-08' && P.monthOf('2026-08') === '2026-08' && P.monthOf('2026-M13') === undefined && P.monthOf('2026-Q3') === undefined && P.monthOf('') === undefined, 'month formats: 2026-M08, 2026M08 and 2026-08; not month 13 or a quarter');
ok(P.addMonths('2026-01', -1) === '2025-12' && P.addMonths('2025-12', 1) === '2026-01' && P.monthsBetween('2026-08', '2026-11') === 3 && P.monthsEnding('2026-02', 3).join() === '2025-12,2026-01,2026-02', 'month arithmetic across a year end');
// Malformed answers, built here: they do not occur in the real data.
const bad = `<?xml version="1.0"?><m:StructureSpecificData xmlns:m="x"><m:DataSet LICENSE="a &gt; b &amp; c">
  <Series COUNTRY="AAA" INDICATOR="HEADLINE" FREQ="M"><Obs TIME_PERIOD="2026-M01" OBS_VALUE="NaN"/><Obs TIME_PERIOD="2026-M02"/><Obs TIME_PERIOD="2026-M03" OBS_VALUE=""/><Obs TIME_PERIOD="2026-Q3" OBS_VALUE="5"/><Obs TIME_PERIOD="2026-M04" OBS_VALUE="-3"/><Obs TIME_PERIOD="2026-M05" OBS_VALUE="42.5"/></Series>
  <Series COUNTRY="AAA" INDICATOR="B_INDEX" FREQ="M"><Obs TIME_PERIOD="2026-M05" OBS_VALUE="1"/></Series>
  <Series COUNTRY="AAA" INDICATOR="HEADLINE" FREQ="Q"><Obs TIME_PERIOD="2026-Q2" OBS_VALUE="1"/></Series>
  <Series COUNTRY="BBB" INDICATOR="EVENT" FREQ="M"/>
  <Series COUNTRY="toolong" INDICATOR="HEADLINE" FREQ="M"><Obs TIME_PERIOD="2026-M05" OBS_VALUE="1"/></Series>
</m:DataSet></m:StructureSpecificData>`;
const b = P.parseRsuiXml(bad);
ok(Object.keys(b.countries).join() === 'AAA' && Object.keys(b.countries.AAA.index).join() === '2026-05' && b.countries.AAA.index['2026-05'] === 42.5, 'NaN, a missing or empty value, a quarter and a negative value are left out; the good value stays', b.countries);
ok(b.skipped.obs === 5 && b.skipped.series.length === 3, 'they are counted: five observations, and three series (unknown indicator, quarterly, bad country code)', b.skipped);
ok(b.meta.license === 'a > b & c', 'entities in attributes are decoded');
ok(throws(() => P.parseRsuiXml('<mes:Error><mes:ErrorMessage code="100"><com:Text>No results found</com:Text></mes:ErrorMessage></mes:Error>'), /answered with an error: No results found/), 'an SDMX error message is reported in its own words');
ok(throws(() => P.parseRsuiXml('<html>maintenance</html>'), /no unrest series/) && throws(() => P.parseRsuiXml(''), /no unrest series/), 'an answer with no series is an error, not an empty world');

console.log('Flagged months and the ranking');
const mdg = P.countryUnrest(d, 'MDG', 24);
ok(mdg.flagged.map((f: any) => f.month).join() === '2025-10' && mdg.peak.month === '2025-10' && Math.round(mdg.peak.value) === 12170, 'Madagascar: October 2025 flagged, and the peak of the 12 months', { flagged: mdg.flagged, peak: mdg.peak });
const zmb = P.countryUnrest(d, 'ZMB', 24);
ok(zmb.flagged.map((f: any) => f.month).join() === '2026-08' && zmb.latest.events === 1, 'Zambia: flagged in the newest month');
ok(zmb.flagged[0].provisional === true && mdg.flagged[0].provisional === false, 'a flag in the country’s own newest month is provisional (the IMF’s peak test needs the month after); an older one is not', [zmb.flagged[0], mdg.flagged[0]]);
const bgd = P.countryUnrest(d, 'BGD', 24);
ok(bgd.flagged.map((f: any) => f.month).join() === '2025-12' && d.countries.BGD.events['2025-01'] === 1 && d.countries.BGD.events['2024-08'] === 1, 'Bangladesh: only December 2025 counts; its flags of August 2024 and January 2025 are older than 12 months', bgd.flagged);
ok(ner.flagged.length === 0 && d.countries.NER.events['2024-04'] === 1, 'Niger: its flag of April 2024 is outside the 12 months');
const fl = P.flaggedMonths(d);
ok(fl.map((f: any) => `${f.iso3}:${f.month}`).join() === 'ZMB:2026-08,BGD:2025-12,MDG:2025-10', 'flagged months across countries, newest first', fl.map((f: any) => `${f.iso3}:${f.month}`));
const rank = P.rankUnrest(d, 24);
ok(rank[0].iso3 === 'ZMB' && rank.at(-1).iso3 === 'BDI' && rank.every((c: any, i: number) => i === 0 || c.behind > 0 || rank[i - 1].latest.value >= c.latest.value), 'ranked by the latest month; a country behind goes last', rank.map((c: any) => `${c.iso3}:${Math.round(c.latest.value)}${c.behind ? '(behind)' : ''}`));
ok(P.fmtIndex(12170.0037) === '12,170' && P.fmtIndex(9.94) === '9.9' && P.fmtIndex(0) === '0', 'index shown as whole numbers, one decimal below 10');
// Built here: a country the IMF has not updated goes last even with a high figure, and the 12-month
// window ends exactly 12 months back (a flag or a peak 12 months before the newest is outside it).
const hot = structuredClone(d); hot.countries.BDI.index['2026-05'] = 5000;
ok(P.rankUnrest(hot, 24).at(-1).iso3 === 'BDI', 'a country behind goes last even when its own latest month is the highest', P.rankUnrest(hot, 24).map((c: any) => c.iso3));
const edge = structuredClone(d); edge.countries.FRA.events['2025-08'] = 1; edge.countries.FRA.index['2025-08'] = 99999; edge.countries.FRA.events['2025-09'] = 1;
const fraEdge = P.countryUnrest(edge, 'FRA', 24);
ok(fraEdge.flagged.map((f: any) => f.month).join() === '2025-09' && fraEdge.peak.month !== '2025-08', 'the 12 months are Sep 2025 to Aug 2026: August 2025 (flag and peak) is outside, September 2025 inside', { flagged: fraEdge.flagged, peak: fraEdge.peak });

console.log('Map layer: reported unrest');
ok(P.unrestBand(450, false) === 'x4' && P.unrestBand(400, false) === 'x4' && P.unrestBand(399.9, false) === 'x2' && P.unrestBand(200, false) === 'x2' && P.unrestBand(199, false) === 'x1' && P.unrestBand(100, false) === 'x1' && P.unrestBand(99.9, false) === 'low' && P.unrestBand(0, false) === 'low' && P.unrestBand(5, true) === 'flagged', 'bands: 4×, 2–4×, 1–2× the usual level, below; a flagged month above all');
const peakL = P.unrestLayer(d, 'peak');
ok(peakL.kind === 'ordinal' && peakL.values.MDG === 'flagged' && peakL.values.ZMB === 'flagged' && peakL.values.BGD === 'flagged' && peakL.values.NER !== 'flagged', 'peak view: countries with a flagged month in the 12 are in the top band', peakL.values);
ok(/^Reported unrest \(IMF\), highest month from Sep 2025 to Aug 2026$/.test(peakL.label) && /highest month of the 12 to Aug 2026/.test(peakL.note) && /bands are the terminal’s/.test(peakL.note) && /newest month’s flag can change/.test(peakL.note), 'the label and the note say it is the highest month of the 12, whose bands they are, and that the newest flag is provisional', [peakL.label, peakL.note]);
ok(/Highest month: Oct 2025, index 12,170/.test(peakL.detail.MDG) && /major unrest flagged: Oct 2025$/.test(peakL.detail.MDG), 'the detail gives the month and the index', peakL.detail.MDG);
ok(/major unrest flagged: Aug 2026 \(provisional\)/.test(peakL.detail.ZMB), 'Zambia’s August flag is marked provisional on the map', peakL.detail.ZMB);
ok(/not published for Jun 2026 to Aug 2026/.test(peakL.detail.BDI) && peakL.values.BDI === 'low', 'a country with a gap: the peak of the months published, and the gap said', peakL.detail.BDI);
const lastL = P.unrestLayer(d, 'latest');
ok(lastL.label === 'Reported unrest (IMF), Aug 2026' && lastL.values.ZMB === 'flagged' && lastL.values.BDI === undefined && /Latest month published: May 2026/.test(lastL.detail.BDI) && /1 country has no figure yet for Aug 2026/.test(lastL.note), 'latest-month view: a country not updated is left blank and says why', { label: lastL.label, bdi: lastL.detail.BDI, note: lastL.note });
const zeroDetails = Object.entries(lastL.detail).filter(([, t]: any) => /^Index 0 in/.test(t));
ok(zeroDetails.map(([iso]) => iso).sort().join() === 'NER,UNK' && zeroDetails.every(([, t]: any) => /\(no unrest reported\)/.test(t)) && lastL.values.NER === 'low', 'a zero is a value, shown as “no unrest reported” (Niger and Kosovo in August 2026), in the lowest band', zeroDetails);

// ───────────────────────── The coup list ─────────────────────────
console.log('Powell & Thyne coup list (CSV)');
const c = P.parseCoupCsv(CSV, { thisYear: 2026 });
ok(c.rows.length === 66 && c.skipped.length === 0 && c.version === 'V2026.08.29', '66 rows read, none skipped, version V2026.08.29 (Windows line ends handled)', { rows: c.rows.length, skipped: c.skipped, version: c.version });
ok(JSON.stringify(P.parseCoupCsv(CSV.replace(/\r\n/g, '\n'), { thisYear: 2026 }).rows) === JSON.stringify(c.rows), 'the same file with Unix line ends reads the same');
const gab = c.rows.find((r: any) => r.ccode === 481 && r.date === '2023-08-30');
ok(gab?.outcome === 'successful' && gab.iso3 === 'GAB' && gab.precision === 'day', 'a successful coup: Gabon, 30 August 2023', gab);
const nerAttempt = c.rows.find((r: any) => r.ccode === 436 && r.date === '2026-08-29');
ok(nerAttempt?.outcome === 'failed' && nerAttempt.iso3 === 'NER' && nerAttempt.country === 'Niger', 'a failed attempt: Niger, 29 August 2026 (the newest row)', nerAttempt);
const haiti = c.rows.find((r: any) => r.ccode === 41);
ok(haiti?.date === '1950-05-10' && haiti.outcome === 'successful' && haiti.iso3 === 'HTI', 'an old one: Haiti, 10 May 1950', haiti);
const rvn = c.rows.find((r: any) => r.ccode === 817); const yar = c.rows.find((r: any) => r.ccode === 678); const ypr = c.rows.find((r: any) => r.ccode === 680);
ok(rvn?.iso3 === 'VNM' && /South Vietnam/.test(rvn.was) && rvn.ended === 1975 && rvn.country === 'Republic of Vietnam' && yar?.iso3 === 'YEM' && /North Yemen/.test(yar.was) && yar.ended === 1990 && ypr?.iso3 === 'YEM' && /South Yemen/.test(ypr.was), 'states that no longer exist say which state they were and when it ended (filed with today’s country only so they can be found)', [rvn, yar, ypr].map((r: any) => r && `${r.country} → ${r.iso3} (${r.was}, ${r.ended})`));
const ussr = c.rows.find((r: any) => r.ccode === 365);
ok(ussr?.date === '1991-08-21' && ussr.iso3 === 'RUS' && ussr.was === 'Soviet Union (USSR)' && ussr.ended === 1991 && ussr.country === 'Russia', 'COW 365 in August 1991 is the Soviet Union, not Russia, although the list names it Russia', ussr);
ok(Cow.cowAt(365, '1993-10-03')?.was === undefined && Cow.cowAt(365, '1991-12')?.was === 'Soviet Union (USSR)' && Cow.cowAt(365, '1991-12-26')?.was === undefined, 'the same code from 26 December 1991 is Russia (a month-only date in December 1991 is still the Soviet Union)');
ok(/Yugoslavia/.test(Cow.cowAt(345, '1999-03-24')?.was || '') && /Yugoslavia/.test(Cow.cowAt(345, '2006-06')?.was || '') && Cow.cowAt(345, '2006-06-05')?.iso3 === 'SRB' && Cow.cowAt(345, '2006-06-05')?.was === undefined, 'COW 345 is Yugoslavia (Serbia and Montenegro from 2003) until 5 June 2006, Serbia after');
ok(Cow.cowAt(625, '1989-06-30')?.was === undefined && Cow.cowAt(530, '1974-09-12')?.was === undefined && Cow.cowAt(625, '1989-06-30')?.iso3 === 'SDN', 'Sudan before 2011 and Ethiopia before 1993 are the same states as today (not former ones)');
const cnt = P.coupCounts(c.rows);
ok(cnt.successful + cnt.failed === 66 && cnt.successful === c.rows.filter((r: any) => r.outcome === 'successful').length, 'successful and failed are counted apart', cnt);
// A malformed file, built from the real one: rows that cannot be read are skipped and reported.
const broken = '﻿' + CSV
  + 'Nowhere,abc,,,2026,5,1,1,V2026.08.29\r\n'          // country code not a number
  + 'Mali,432,,,2026,13,1,1,V2026.08.29\r\n'            // month 13
  + 'Mali,432,,,2026,2,30,1,V2026.08.29\r\n'            // 30 February
  + 'Mali,432,,,2026,5,1,3,V2026.08.29\r\n'             // outcome 3
  + 'Mali,432,,,1899,5,1,1,V2026.08.29\r\n'             // before the list starts
  + 'Niger,436,,,2026,8,29,1,V2026.08.29\r\n'           // the same attempt twice
  + 'Chad,483\r\n'                                       // cut short
  + '\r\n'                                               // blank line
  + '"Congo, Republic of the",999,,,2026,3,4,1,V2026.08.29\r\n' // quoted comma, unknown code: placed by name
  + 'Mali,432,,,2026,6,0,1,V2026.08.29\r\n';            // day not recorded
const cb = P.parseCoupCsv(broken, { thisYear: 2026, nameToIso3: (n: string) => (/^congo/i.test(n) ? 'COG' : undefined) });
ok(cb.rows.length === 68 && cb.skipped.length === 7, 'seven unreadable rows skipped, the good ones kept, a byte-order mark ignored', { rows: cb.rows.length, skipped: cb.skipped.map((s: any) => s.reason) });
ok(cb.skipped.some((s: any) => /not a number/.test(s.reason)) && cb.skipped.some((s: any) => /not 1–12/.test(s.reason)) && cb.skipped.some((s: any) => /is not a date/.test(s.reason)) && cb.skipped.some((s: any) => /neither 1/.test(s.reason)) && cb.skipped.some((s: any) => /twice/.test(s.reason)) && cb.skipped.every((s: any) => s.line > 1 && s.text), 'each skipped row says why and where', cb.skipped);
const congo = cb.rows.find((r: any) => r.ccode === 999);
ok(congo?.country === 'Congo, Republic of the' && congo.iso3 === 'COG', 'a quoted name with a comma; a code the table lacks is placed by the country’s name', congo);
const noDay = cb.rows.find((r: any) => r.ccode === 432 && r.date === '2026-06');
ok(noDay?.precision === 'month', 'a day of 0 is “day not recorded”: the date keeps its month only', noDay);
ok(throws(() => P.parseCoupCsv('country,ccode,year,month,day,outcome\r\nMali,432,2020,8,18,2'), /no coup column/), 'a file whose columns changed is refused with the missing column named');
const reordered = 'version,coup,day,month,year,ccode,country\nV1,2,18,8,2020,432,Mali\n';
ok(P.parseCoupCsv(reordered).rows[0]?.date === '2020-08-18', 'columns are found by name, in any order');

console.log('The dataset page: the newest version');
const files = P.findCoupFiles(PAGE, U.COUP_PAGE);
ok(files.csv?.url === CSV_URL && files.csv.date === '2026-08-29' && files.csv.file === 'pt_20260829.csv', 'the newest CSV on the saved page: pt_20260829.csv, 29 August 2026', files.csv);
ok(files.newest?.url === CSV_URL && files.links.length === 2 && files.links.some((l: any) => l.file === 'pt_20260708-1.xlsx' && l.date === '2026-07-08'), 'the archived spreadsheet of 8 July 2026 is seen but is older', files.links.map((l: any) => l.file));
ok(!files.links.some((l: any) => /leaderlist|electionlist|Codebook/i.test(l.url)), 'the author’s other datasets and the codebook on another site do not count');
const newerPage = PAGE.replace('</main>', '<a href="/wp-content/uploads/2026/11/pt_20261120.xlsx">November 20, 2026 (current)</a><a href="https://elsewhere.example/pt_20270101.csv">a copy elsewhere</a></main>');
const nf = P.findCoupFiles(newerPage, U.COUP_PAGE);
ok(nf.newest?.file === 'pt_20261120.xlsx' && nf.newest.url === 'https://jonathanmpowell.com/wp-content/uploads/2026/11/pt_20261120.xlsx' && nf.csv?.file === 'pt_20260829.csv', 'a relative link resolves to the page’s site; a newer version offered only as a spreadsheet is newest, the CSV stays the August one; a CSV on another site is ignored', { newest: nf.newest, csv: nf.csv?.file });
ok(P.findCoupFiles('<p>No links</p>', U.COUP_PAGE).csv === undefined, 'a page with no coup file gives none');
// Built here: the same date twice, as when a file is uploaded again (the site adds "-1").
const twice = P.findCoupFiles('<a href="/wp-content/uploads/2026/08/pt_20260829.csv">August 29, 2026</a><a href="/wp-content/uploads/2026/09/pt_20260829-1.csv">List of coups</a>', U.COUP_PAGE);
ok(twice.csv?.file === 'pt_20260829-1.csv', 'on the same date, the later upload of the same name wins', twice.csv);
const cur = P.findCoupFiles('<a href="/a/pt_20260829-1.csv">August 29, 2026 (archived)</a><a href="/b/pt_20260829.csv">August 29, 2026 (current)</a>', U.COUP_PAGE);
ok(cur.csv?.file === 'pt_20260829.csv', 'and the link the page calls “current” comes first', cur.csv);
const note = P.findCoupNote(PAGE);
ok(note?.date === '2026-08-29' && /^Data have been tentatively updated to reflect a coup attempt in Niger on August 29, 2026\./.test(note.text) && /archived below\.$/.test(note.text), 'the authors’ dated note on the page (8.29.2026, month first) is read: the Niger row is tentative', note);
// Variants built here: a note with a date that cannot be, a page without a note, a long note.
ok(P.findCoupNote('<p>Note (13.40.2026): Data updated.</p>') === undefined && P.findCoupNote('<p>The data are updated regularly.</p>') === undefined && P.findCoupNote('') === undefined, 'an impossible date or no note gives no note');
const longNote = P.findCoupNote(`<p><strong>Note (1.5.2027):</strong> ${'The data were revised. '.repeat(30)}</p>`);
ok(longNote?.date === '2027-01-05' && longNote.text.length <= 400 && longNote.text.endsWith('revised.'), 'a long note is cut after its last whole sentence within 400 characters; markup inside is ignored', longNote);

// ───────────────────────── Fetching through the gate and the cache ─────────────────────────
console.log('Fetching, cache and staleness');
served.set(U.COUP_PAGE, () => PAGE); served.set(CSV_URL, () => CSV);
const live = await U.coupData(); await settled(U.COUP_KEY, live.fetchedAt);
ok(live.stale === false && live.data.file.file === 'pt_20260829.csv' && live.data.rows.length === 66 && !live.data.newerNotRead && Date.now() - Date.parse(live.fetchedAt) < 60_000, 'the page is read, its newest CSV fetched and parsed; the retrieval time is kept', { file: live.data.file.file, rows: live.data.rows.length, at: live.fetchedAt });
const resetCoups = async () => { await Cache._test.forget(U.COUP_KEY); unseed(U.COUP_KEY); Cache.retryFailedNow('coups'); Net.resetHosts(); Net.setHostPolicy('jonathanmpowell.com', { minGapMs: 0 }); };
await resetCoups();
served.set(U.COUP_PAGE, () => newerPage.replace('https://elsewhere.example/pt_20270101.csv', '#'));
const newer = await U.coupData(); await settled(U.COUP_KEY, newer.fetchedAt);
ok(newer.data.newerNotRead?.file === 'pt_20261120.xlsx' && newer.data.file.file === 'pt_20260829.csv', 'a newer spreadsheet-only version is reported, and the CSV used is named', { used: newer.data.file.file, newer: newer.data.newerNotRead });
await resetCoups();
const oldAt = new Date(Date.now() - 9 * 86400_000).toISOString();
seed(U.COUP_KEY, live.data, oldAt);
served.set(U.COUP_PAGE, () => '<html><body><p>The data are being revised.</p></body></html>');
// A page asking for the list gets a nine-day-old copy at once (a week's life, a week's grace) while a
// fresh one is fetched behind it; the refresh loop (grace 0) waits for that fetch, which fails here.
const quick = await U.coupData();
ok(quick.stale === false && quick.fetchedAt === oldAt, 'a page gets the nine-day-old copy at once, with its own retrieval time, while it is refreshed', { stale: quick.stale, at: quick.fetchedAt });
const soft = await U.coupData({ grace: 0 });
ok(soft.stale === true && soft.fetchedAt === oldAt && soft.data.rows.length === 66, 'the page lists no CSV: the last good copy is served, marked stale, with its own retrieval time', { stale: soft.stale, at: soft.fetchedAt });
ok(/lists no CSV file/.test(Cache.providerHealth().find((h: any) => h.provider === 'coups')?.lastError || ''), 'and the reason is on the Data page’s provider health', Cache.providerHealth().find((h: any) => h.provider === 'coups'));
await resetCoups(); seed(U.COUP_KEY, live.data, oldAt);
served.set(U.COUP_PAGE, () => PAGE); served.set(CSV_URL, () => '<!doctype html><title>Not found</title>');
const cut = await U.coupData({ grace: 0 });
ok(cut.stale === true && cut.data.rows.length === 66 && /changed shape: no country, ccode, year, month, day, coup column/.test(Cache.providerHealth().find((h: any) => h.provider === 'coups')?.lastError || ''), 'a “CSV” that is an error page is not used: the last good copy stays, and the reason is recorded', cut.stale);
await resetCoups(); seed(U.COUP_KEY, live.data, oldAt);
served.set(CSV_URL, () => CSV.split('\r\n').slice(0, 11).join('\r\n'));
const short = await U.coupData({ grace: 0 });
ok(short.stale === true && short.data.rows.length === 66 && /read as 10 rows: too few to be the whole list/.test(Cache.providerHealth().find((h: any) => h.provider === 'coups')?.lastError || ''), 'a cut-off file (10 rows) is not taken for the list: the last good copy stays', Cache.providerHealth().find((h: any) => h.provider === 'coups')?.lastError);
await resetCoups(); served.set(CSV_URL, () => '<!doctype html><title>Not found</title>');
ok(await U.coupData().then(() => false, (e: any) => /The coup list has changed shape/.test(e.message)), 'with no copy at all, the error is plain');
// Back to the real file, retrieved a minute ago, for the rest of the checks.
await resetCoups(); served.set(CSV_URL, () => CSV);
seed(U.COUP_KEY, live.data);
const rsuiAt = new Date(Date.now() - 60_000).toISOString();
seed(U.RSUI_KEY, d, rsuiAt);
const r1 = await U.rsuiData();
ok(r1.stale === false && r1.fetchedAt === rsuiAt && r1.data.latest === '2026-08', 'the IMF copy of a minute ago is current, with its retrieval time', { stale: r1.stale, at: r1.fetchedAt });
await Cache._test.forget(U.RSUI_KEY);
const rsuiOld = new Date(Date.now() - 3 * 86400_000).toISOString();
seed(U.RSUI_KEY, d, rsuiOld);
const r2 = await U.rsuiData();
ok(r2.stale === true && r2.fetchedAt === rsuiOld, 'three days old (a day’s life, a day’s grace) and the IMF not answering: served as stale, with its own time', { stale: r2.stale, at: r2.fetchedAt });
// Fetched through the gate: the saved answer reads as ten countries; an answer with three is refused.
await Cache._test.forget(U.RSUI_KEY); unseed(U.RSUI_KEY); Cache.retryFailedNow('imf-rsui'); Net.resetHosts(); Net.setHostPolicy('jonathanmpowell.com', { minGapMs: 0 });
served.set(U.RSUI_URL, () => XML);
const r3 = await U.rsuiData(); await settled(U.RSUI_KEY, r3.fetchedAt);
ok(r3.stale === false && Object.keys(r3.data.countries).length === 10 && r3.data.latest === '2026-08', 'the IMF answer is fetched and read', Object.keys(r3.data.countries).length);
await Cache._test.forget(U.RSUI_KEY); unseed(U.RSUI_KEY); Cache.retryFailedNow('imf-rsui'); seed(U.RSUI_KEY, d, rsuiOld);
const three = XML.replace(/<Series COUNTRY="(?:BDI|BGD|CHN|FRA|HKG|MDG|NER)"[\s\S]*?<\/Series>/g, '');
served.set(U.RSUI_URL, () => three);
const r4 = await U.rsuiData({ grace: 0 });
ok(Object.keys(P.parseRsuiXml(three).countries).length === 3 && r4.stale === true && r4.fetchedAt === rsuiOld && Object.keys(r4.data.countries).length === 10 && /held 3 countries: too few/.test(Cache.providerHealth().find((h: any) => h.provider === 'imf-rsui')?.lastError || ''), 'an answer with only three countries is not used: the last good copy stays, marked stale, and the reason is recorded', { stale: r4.stale, n: Object.keys(r4.data.countries).length, err: Cache.providerHealth().find((h: any) => h.provider === 'imf-rsui')?.lastError });
served.delete(U.RSUI_URL);
await Cache._test.forget(U.RSUI_KEY); Cache.retryFailedNow('imf-rsui'); seed(U.RSUI_KEY, d, rsuiAt);

console.log('The map layers through the registry');
const lay = await R.registeredLayer('unrest', {});
ok(lay?.kind === 'ordinal' && lay.sourceIds.join() === 'imf-rsui' && lay.fetchedAt === rsuiAt && lay.stale === false && lay.lastUpdated === '2026-08', 'unrest: sources, retrieval time, staleness and the month', { sourceIds: lay?.sourceIds, fetchedAt: lay?.fetchedAt, stale: lay?.stale });
ok(/ Retrieved \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC\.$/.test(lay.note), 'the legend note ends with the retrieval time in words (the map legend shows the note)', lay.note);
ok(Object.keys(lay.values).every((iso: string) => G.byIso3.has(iso)) && lay.values.PSE && lay.values.UNK, 'only countries the terminal has, Palestine and Kosovo included', Object.keys(lay.values));
const layLatest = await R.registeredLayer('unrest:latest', {});
ok(layLatest?.label === 'Reported unrest (IMF), Aug 2026' && layLatest.values.BDI === undefined, 'unrest:latest is the latest-month view');
ok(await R.registeredLayer('unrest:nonsense', {}).then(() => false, (e: any) => /No unrest layer is called/.test(e.message)), 'an unknown variant is refused in words');
const coupL = await R.registeredLayer('coups', {});
ok(coupL?.label === 'Coup attempts since 2000, by outcome' && coupL.sourceIds.join() === 'powell-thyne-coups' && /Version V2026\.08\.29 \(pt_20260829\.csv\)/.test(coupL.note), 'coups: since 2000 by default, with the version and file in the note', { label: coupL?.label, note: coupL?.note });
ok(coupL.values.FRA === 'none' && coupL.detail.FRA === 'No coup attempt recorded since 2000' && coupL.values.PSE === undefined && coupL.categories.find((x: any) => x.key === 'none')?.label === 'No attempt since 2000', 'a state the list covers with no attempt is “none” (a known zero), not blank; Palestine, which the list does not cover, stays blank', { FRA: coupL.values.FRA, PSE: coupL.values.PSE });
ok(Object.values(coupL.values).filter((v) => v !== 'none').length === new Set(c.rows.filter((r: any) => r.date >= '2000').map((r: any) => r.iso3)).size, 'every country with an attempt since 2000 is coloured by outcome');
ok(coupL.values.NER === 'both' && coupL.values.TUR === 'failed' && coupL.values.ZWE === 'successful' && coupL.values.BEN === 'failed', 'by outcome: Niger both, Turkey failed only, Zimbabwe successful only, Benin failed only', { NER: coupL.values.NER, TUR: coupL.values.TUR, ZWE: coupL.values.ZWE, BEN: coupL.values.BEN });
ok(/^2 successful \(26 Jul 2023, 18 Feb 2010\) · 2 failed \(29 Aug 2026, 31 Mar 2021\)$/.test(coupL.detail.NER), 'the detail lists successful and failed apart, with dates', coupL.detail.NER);
const c2020 = await R.registeredLayer('coups:2020', {});
ok(c2020.label === 'Coup attempts since 2020, by outcome' && c2020.values.TUR === 'none' && c2020.values.NER === 'both' && /since 2020/.test(c2020.note), 'coups:2020 counts from 2020 (Turkey’s 2016 attempt is before it: no attempt since 2020)', { TUR: c2020.values.TUR, NER: c2020.values.NER });
const c1950 = await R.registeredLayer('coups:1950', {});
ok(c1950.values.VNM === 'former' && /^No attempt in today’s state since 1950; in the former South Vietnam \(Republic of Vietnam\), until 1975: 4 successful \(11 Jun 1965, 27 Jan 1965, 30 Jan 1964, 1 Nov 1963\) · 3 failed \(19 Feb 1965, 13 Sep 1964, 11 Nov 1960\)$/.test(c1950.detail.VNM), 'since 1950: South Vietnam’s coups are not Vietnam’s; Vietnam is “former” and the detail names the state', c1950.detail.VNM);
ok(c1950.values.YEM === 'former' && /North Yemen.*: 3 successful .* · 2 failed .*; in the former South Yemen.*: 2 successful .* · 2 failed/.test(c1950.detail.YEM), 'North and South Yemen, each counted apart, neither as today’s Yemen', c1950.detail.YEM);
ok(c1950.values.RUS === 'former' && /^No attempt in today’s state since 1950; in the former Soviet Union \(USSR\), until 1991: no successful coup · 1 failed \(21 Aug 1991\)$/.test(c1950.detail.RUS), 'Russia: the August 1991 attempt is the Soviet Union’s', c1950.detail.RUS);
ok(c1950.values.NER === 'both' && /in \d+ countries and 4 former states \(Soviet Union, North Yemen, South Yemen, South Vietnam\), never counted as today’s country’s\./.test(c1950.note) && c1950.categories.find((x: any) => x.key === 'former')?.label === 'Only in a former state here', 'the note counts the former states apart and names them; the legend has their own category', c1950.note);
ok(coupL.values.VNM === 'none' && coupL.values.RUS === 'none' && !coupL.categories.some((x: any) => x.key === 'former'), 'since 2000 none of that applies: Vietnam and Russia had no attempt, and the legend has no former-state shade', { VNM: coupL.values.VNM, RUS: coupL.values.RUS, cats: coupL.categories.map((x: any) => x.key) });
// Built here (no such country in the real list): a country with attempts of its own and a former
// state's is coloured by its own, and the detail lists the former state's apart.
const mixed = P.coupLayer([
  { country: 'Yemen', ccode: 679, iso3: 'YEM', date: '2001-01-01', precision: 'day', outcome: 'failed', version: 'V1' },
  { country: 'Yemen Arab Republic; N. Yemen', ccode: 678, iso3: 'YEM', was: 'North Yemen (Yemen Arab Republic)', ended: 1990, date: '1974-06-13', precision: 'day', outcome: 'successful', version: 'V1' },
], 1950, ['YEM']);
ok(mixed.values.YEM === 'failed' && mixed.detail.YEM === 'no successful coup · 1 failed (1 Jan 2001); in the former North Yemen (Yemen Arab Republic), until 1990: 1 successful (13 Jun 1974) · no failed attempt', 'own attempts decide the colour; the former state’s are listed apart', mixed.detail.YEM);
ok(await R.registeredLayer('coups:1800', {}).then(() => false, (e: any) => /No coup layer/.test(e.message)), 'a year before 1950 is refused');
const ldef = L.layerDefFor('unrest'); const cdef = L.layerDefFor('coups:2020');
ok(ldef?.group === 'security' && ldef.label === 'Reported unrest (IMF)' && P.UNREST_BANDS.every((x: any) => Array.isArray(ldef.color.colors[x.key])), 'the client has the unrest layer in Conflict & security, with light and dark colours for every band');
ok(cdef?.id === 'coups' && P.COUP_CATEGORIES.every((x: any) => Array.isArray(cdef.color.colors[x.key])) && cdef.variants.map((v: any) => v.id).join() === 'coups,coups:2020,coups:1950', 'and the coup layer, with since 2000 / 2020 / 1950', cdef?.variants);
ok(L.defaultFill(ldef) === 'unrest' && L.defaultFill(cdef) === 'coups', 'picking a layer opens its default: the 12-month peak, coups since 2000');

// ───────────────────────── The change feed ─────────────────────────
console.log('Alerts: a coup attempt added to the list');
ok(Ch.CHANGE_KINDS.coup?.label === 'Coup attempts', 'the change kind “coup” is registered, so alert rules can name it');
const AUG = Date.parse('2026-09-01T12:00:00Z'); // the week the August version came out
const without = (rows: any[], ...keys: string[]) => rows.filter((r) => !keys.includes(`${r.ccode}:${r.date}`));
// The list before the August version: the same rows less Niger's attempt of 29 August (which the
// authors' note says the August version added) and, for this check, Guinea-Bissau's of November 2025
// and Comoros's of April 1999.
const before = { rows: without(c.rows, '436:2026-08-29', '404:2025-11-26', '581:1999-04-30'), version: 'V2026.07.08' };
const e0 = U.emitCoupChanges(before, AUG);
ok(e0.baseline === true && e0.recorded === 0, 'first run: a silent baseline, so starting the terminal announces nothing old', e0);
const e1 = U.emitCoupChanges({ rows: c.rows, version: c.version }, AUG);
const got = Ch.recentChanges({ kinds: ['coup'] });
ok(e1.recorded === 2 && got.length === 2, 'two attempts new in this version, two changes (the old Comoros row is listed, not announced)', got.map((x: any) => x.key));
const nc = got.find((x: any) => x.key === 'coup:436:2026-08-29:failed');
ok(nc && nc.importance === 7 && nc.title === 'Niger: failed coup attempt on 29 Aug 2026' && nc.entityIds.join() === 'country:NER' && nc.sourceId === 'powell-thyne-coups' && nc.url === U.COUP_PAGE && nc.at === '2026-08-29' && /version V2026\.08\.29/.test(nc.detail), 'a failed attempt: importance 7, the country, the date, the source and version', nc);
const gc = got.find((x: any) => x.key === 'coup:404:2025-11-26:successful');
ok(gc && gc.importance === 9 && gc.title === 'Guinea-Bissau: successful coup on 26 Nov 2025' && gc.entityIds.join() === 'country:GNB', 'a successful coup: importance 9', gc);
ok(!got.some((x: any) => x.key.startsWith('coup:581:')), 'an attempt dated more than a year before it appears is not announced');
const e2 = U.emitCoupChanges({ rows: c.rows, version: c.version }, AUG);
ok(e2.recorded === 0 && Ch.recentChanges({ kinds: ['coup'] }).length === 2, 'loading the same version again announces nothing', e2);
// A new version that only re-issues the same rows (each row carries the new version), built here.
const reissued = c.rows.map((r: any) => ({ ...r, version: 'V2026.09.02' }));
const e2b = U.emitCoupChanges({ rows: reissued, version: 'V2026.09.02' }, AUG + 86400_000);
ok(e2b.recorded === 0 && Ch.recentChanges({ kinds: ['coup'] }).length === 2, 'a new version that re-issues the same attempts announces nothing', e2b);
// A recode, built here: the authors said the outcome of the Niger attempt would be updated.
const recoded = c.rows.map((r: any) => (r.ccode === 436 && r.date === '2026-08-29' ? { ...r, outcome: 'successful' } : r));
const e3 = U.emitCoupChanges({ rows: recoded, version: 'V2026.09.05' }, AUG + 4 * 86400_000);
const rc = Ch.recentChanges({ kinds: ['coup'] }).find((x: any) => x.key === 'coup:436:2026-08-29:successful');
ok(e3.recorded === 1 && rc?.importance === 9 && rc.title === 'Niger: the coup attempt of 29 Aug 2026 is now coded as successful (it was failed)', 'a recoded outcome is a change of its own, and says what it was', rc);
ok(Ch.recentChanges({ kinds: ['coup'] }).filter((x: any) => x.grp === 'coup:436:2026-08-29').length === 1, 'views show one entry per attempt (the newest coding)');
ok(Ch.changesFor(['country:NER']).some((x: any) => x.kind === 'coup'), 'the change reaches whoever follows Niger');
// A re-dating, built here: the authors move the attempt by a day. It is a correction, not a second coup.
const redated = recoded.map((r: any) => (r.ccode === 436 && r.date === '2026-08-29' ? { ...r, date: '2026-08-28' } : r));
const e4 = U.emitCoupChanges({ rows: redated, version: 'V2026.09.12' }, AUG + 11 * 86400_000);
const rd = Ch.recentChanges({ kinds: ['coup'] }).find((x: any) => x.key === 'coup:436:2026-08-28:successful');
ok(e4.recorded === 1 && rd?.title === 'Niger: the coup attempt of 29 Aug 2026 is now dated 28 Aug 2026' && rd.importance === 3 && /^Re-dated in/.test(rd.detail), 'an attempt moved by a day is one low-importance correction, not a new coup', rd);
// A second attempt in the same country three weeks later, built here, is news again.
const second = [...redated, { country: 'Niger', ccode: 436, iso3: 'NER', date: '2026-09-20', precision: 'day', outcome: 'failed', version: 'V2026.09.20' }];
const e5 = U.emitCoupChanges({ rows: second, version: 'V2026.09.20' }, AUG + 20 * 86400_000);
const sc = Ch.recentChanges({ kinds: ['coup'] }).find((x: any) => x.key === 'coup:436:2026-09-20:failed');
ok(e5.recorded === 1 && sc?.title === 'Niger: failed coup attempt on 20 Sep 2026' && sc.importance === 7, 'a different attempt in the same country weeks later is announced as an attempt', sc);
const late = P.coupChanges([{ country: 'Mali', ccode: 432, iso3: 'MLI', date: '2020-08-18', precision: 'day', outcome: 'successful', version: 'V1' }], { now: NOW, pageUrl: U.COUP_PAGE, sourceId: 'powell-thyne-coups' });
ok(late.length === 0, 'coupChanges: an attempt from 2020 found in 2026 is not news');
// Built here: a row of a former state inside the window (none can occur in the real list) is titled
// with that state's name, never today's country's.
const gone = P.coupChanges([{ country: 'Russia', ccode: 365, iso3: 'RUS', was: 'Soviet Union (USSR)', ended: 1991, date: '1991-08-21', precision: 'day', outcome: 'failed', version: 'V1' }], { now: Date.parse('1991-09-01T00:00:00Z'), pageUrl: U.COUP_PAGE, sourceId: 'powell-thyne-coups' });
ok(gone.length === 1 && gone[0].title === 'Soviet Union (USSR): failed coup attempt on 21 Aug 1991', 'an alert about a former state names that state', gone[0]?.title);
// One round of the refresh loop on the copies already held: nothing new, both sources reported.
const cyc = await U.unrestCycle(AUG + 5 * 86400_000);
ok(cyc.recorded === 0 && /IMF index \(IMF\.WHD:RSUI\(1\.0\.0\)\): 10 countries to 2026-08/.test(cyc.detail) && /coup list V2026\.08\.29: 66 attempts/.test(cyc.detail), 'a refresh round on unchanged data records nothing and says what it read', cyc);
ok(Object.keys(U.unrestStatus()).sort().join() === 'at,detail' && U.unrestStatus().detail === cyc.detail, 'the loop’s status: when it ran and what it found');

// ───────────────────────── What the screens get ─────────────────────────
console.log('The page and the profile section');
const page = await U.unrestPage(NOW);
ok(page.rsui.ok && page.rsui.latestMonth === '2026-08' && page.rsui.lagMonths === 3 && page.rsui.countryCount === 10 && page.rsui.sourceId === 'imf-rsui' && page.rsui.fetchedAt === rsuiAt && page.rsui.stale === false, 'index: the newest month, three months behind, the source and retrieval time', { latest: page.rsui.latestMonth, lag: page.rsui.lagMonths, at: page.rsui.fetchedAt });
ok(page.rsui.countries[0].iso3 === 'ZMB' && page.rsui.countries[0].spark.length === 24 && page.rsui.countries[0].flagged.join() === '2026-08' && page.rsui.months.length === 24, 'every country with 24 months for the bars and its flagged months');
ok(page.rsui.countries.find((x: any) => x.iso3 === 'NER').spark[18] === null, 'a month not published is null in the bars too');
ok(/mislabel China and Hong Kong/.test(page.rsui.countries.find((x: any) => x.iso3 === 'CHN').note) && !page.rsui.countries.find((x: any) => x.iso3 === 'FRA').note, 'the IMF’s China / Hong Kong note is on those two rows only');
ok(page.rsui.flagged.length === 3 && page.rsui.window.from === '2025-09' && page.rsui.window.to === '2026-08', 'the flagged months of the 12, Sep 2025 to Aug 2026');
ok(page.rsui.flagged.filter((f: any) => f.provisional).map((f: any) => `${f.iso3}:${f.month}`).join() === 'ZMB:2026-08', 'only Zambia’s August 2026 flag is provisional on the page', page.rsui.flagged);
const tenYears = c.rows.filter((r: any) => r.date >= '2016-11-28');
ok(tenYears.length === 24 && page.coups.ok && page.coups.since === '2016-11-28' && page.coups.rows.length === 24 && page.coups.rows[0].date === '2026-08-29' && page.coups.rows.every((r: any, i: number, a: any[]) => !i || a[i - 1].date >= r.date), 'coups: the 24 attempts since 28 Nov 2016 (Turkey’s of July 2016 is just before), newest first', { since: page.coups.since, n: page.coups.rows.length });
ok(page.coups.counts.successful === 15 && page.coups.counts.failed === 9 && page.coups.rows.every((r: any) => r.version === 'V2026.08.29' && (r.outcome === 'successful' || r.outcome === 'failed')), 'each with its outcome and the version it comes from: 15 successful, 9 failed, never added together', page.coups.counts);
ok(page.coups.version === 'V2026.08.29' && page.coups.file === 'pt_20260829.csv' && page.coups.fileUrl === CSV_URL && page.coups.sourceId === 'powell-thyne-coups' && page.coups.totals.from === 1950, 'the version, the file and where it was read');
ok(page.coups.pageNote?.date === '2026-08-29' && /tentatively/.test(page.coups.pageNote.text) && page.status?.detail, 'the page carries the authors’ note and the refresh loop’s status', { note: page.coups.pageNote, status: page.status });
const prof = await U.unrestFor('NER', NOW);
ok(prof.rsui.covered && prof.rsui.months.length === 24 && prof.rsui.missing.join() === '2026-03' && prof.rsui.flagged.length === 0 && prof.rsui.imfCode === 'NER', 'Niger’s profile: 24 months, the gap named', prof.rsui.missing);
ok(prof.coups.covered && prof.coups.rows.length === 9 && prof.coups.rows[0].date === '2026-08-29' && prof.coups.rows.at(-1).date === '1974-04-15' && prof.coups.counts.successful === 5 && prof.coups.counts.failed === 4, 'and every attempt since 1950, newest first: five successful (1974 to 2023), four failed (1976 to 2026)', prof.coups.counts);
const pse = await U.unrestFor('PSE', NOW);
ok(pse.rsui.covered && pse.rsui.imfCode === 'WBG' && pse.coups.covered === false, 'Palestine: the IMF’s West Bank and Gaza series; not a state the coup list covers');
const pri = await U.unrestFor('PRI', NOW);
ok(pri.rsui.ok && pri.rsui.covered === false && pri.rsui.countryCount === 10 && pri.coups.covered === false, 'a territory: not covered by either, said as such (not as zero)');
const fra = await U.unrestFor('FRA', NOW);
ok(fra.coups.covered === true && fra.coups.rows.length === 0 && fra.coups.former.length === 0, 'a covered state with no attempt in the list: an empty list, which the section words as “none recorded”');
const vnm = await U.unrestFor('VNM', NOW);
ok(vnm.coups.rows.length === 0 && vnm.coups.counts.successful === 0 && vnm.coups.counts.failed === 0 && vnm.coups.former.length === 1, 'Vietnam’s own attempts: none; South Vietnam’s are not counted as Vietnam’s', vnm.coups.counts);
const svn = vnm.coups.former[0];
ok(svn.name === 'South Vietnam (Republic of Vietnam)' && svn.ended === 1975 && svn.counts.successful === 4 && svn.counts.failed === 3 && svn.rows.length === 7 && svn.rows.every((r: any) => r.name === svn.name && !r.id && r.former?.now?.id === 'country:VNM' && r.former.now.name === 'Vietnam'), 'South Vietnam apart, under its own name, with its own counts (4 successful, 3 failed) and a pointer to Vietnam', { name: svn.name, counts: svn.counts, row: svn.rows[0] });
const yem = await U.unrestFor('YEM', NOW);
ok(yem.coups.rows.length === 0 && yem.coups.former.map((x: any) => `${x.name.split(' (')[0]}:${x.counts.successful}/${x.counts.failed}`).sort().join() === 'North Yemen:3/2,South Yemen:2/2', 'Yemen: North Yemen 3 successful / 2 failed and South Yemen 2 / 2, each apart', yem.coups.former.map((x: any) => [x.name, x.counts]));
const rus = await U.unrestFor('RUS', NOW);
ok(rus.coups.rows.length === 0 && rus.coups.counts.failed === 0 && rus.coups.former.length === 1 && rus.coups.former[0].name === 'Soviet Union (USSR)' && rus.coups.former[0].rows[0].date === '1991-08-21', 'Russia: the August 1991 attempt is listed as the Soviet Union’s, not counted as Russia’s', rus.coups.former);
ok(prof.coups.former.length === 0, 'Niger has no former state: all nine attempts are its own');

// The routes, mounted on a bare router as the server does.
const express = (await import('express')).default;
const app = express(); const api = express.Router(); app.use('/api', api);
U.registerUnrestRoutes(api, { start: false });
const srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const port = (srv.address() as any).port;
const get = (p: string) => new Promise<{ status: number; body: any }>((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => { let s = ''; res.on('data', (x) => (s += x)); res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(s) })); }).on('error', reject));
const g1 = await get('/api/unrest'); const g2 = await get('/api/unrest/country/ner'); const g3 = await get('/api/unrest/country/XX1'); const g4 = await get('/api/unrest/country/QQQ');
// A newer version that was not read: the page and the profile are told which file and why (the words they
// show), never that spreadsheets are not read, since they are.
const heldCoups = (await U.coupData()).data;
await resetCoups(); seed(U.COUP_KEY, { ...heldCoups, newerNotRead: { file: 'pt_20261120.xlsx', ext: 'xlsx', date: '2026-11-20', url: 'https://jonathanmpowell.com/wp-content/uploads/2026/11/pt_20261120.xlsx', reason: 'could not be downloaded this time (503 from jonathanmpowell.com)' } });
const g5 = await get('/api/unrest/country/ner'); const g6 = await get('/api/unrest');
await resetCoups(); seed(U.COUP_KEY, heldCoups);
srv.close();
ok([g5.body.coups, g6.body.coups].every((c: any) => c.newerNotRead?.file === 'pt_20261120.xlsx' && /^could not be downloaded this time \(503/.test(c.newerNotRead?.reason || '') && /pt_20261120\.xlsx$/.test(c.newerNotRead?.url || '')), 'a newer version not read reaches the profile and the page with its file, its link and why it was not read', [g5.body.coups?.newerNotRead, g6.body.coups?.newerNotRead]);
ok(g1.status === 200 && g1.body.rsui.ok && g1.body.coups.ok, 'GET /api/unrest answers with both halves');
ok(g2.status === 200 && g2.body.iso3 === 'NER' && g2.body.name === 'Niger' && g2.body.coups.rows.length === 9, 'GET /api/unrest/country/ner (any case)', g2.status);
ok(g3.status === 400 && /three-letter/.test(g3.body.error) && g4.status === 404 && /No country has the code QQQ/.test(g4.body.error), 'a malformed or unknown code is answered in words (400, 404)', [g3, g4]);

// ───────────────────────── Kept current: the page every six hours, the list only when it changed ─────────────────────────
console.log('Every six hours: the dataset page, and the list only when it changed (CSV or spreadsheet)');
{
const zlib = await import('node:zlib');
const SC = await imp('server/schedule.ts');
/** A workbook as a spreadsheet program writes it (built here): a zip with the shared strings and the sheet. */
const zip = (files: [string, string][]) => {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8'); const comp = zlib.deflateRawSync(data); const nameB = Buffer.from(name); const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameB, comp); centrals.push(ch, nameB); offset += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(centrals); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
};
const xlsxOf = (lines: string[]) => {
  const strings: string[] = []; const si = (x: string) => { let i = strings.indexOf(x); if (i < 0) { strings.push(x); i = strings.length - 1; } return i; };
  const rows = lines.map((l) => l.split(','));
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((x, ci) => (x === '' ? '' : /^\d+$/.test(x) ? `<c r="${String.fromCharCode(65 + ci)}${ri + 1}"><v>${x}</v></c>` : `<c r="${String.fromCharCode(65 + ci)}${ri + 1}" t="s"><v>${si(x)}</v></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const shared = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}">${strings.map((x) => `<si><t>${x.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`;
  return zip([['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', '<workbook/>'], ['xl/sharedStrings.xml', shared], ['xl/worksheets/sheet1.xml', sheet]]);
};
const lines = CSV.split(/\r?\n/).filter(Boolean);
// Synthetic attempts, not in the real list: a version of 27 Nov 2026 adds one in Guinea-Bissau, one of 1 Dec 2026 one in Benin.
const GNB = 'Guinea-Bissau,404,,,2026,11,26,1,V2026.11.27', BEN = 'Benin,434,,,2026,11,30,1,V2026.12.01';
const up = (y: string, m: string, f: string) => `https://jonathanmpowell.com/wp-content/uploads/${y}/${m}/${f}`;
const site: Record<string, { body: string | Buffer; etag?: string }> = {};
const hits: { url: string; method: string; inm?: string; status: number }[] = [];
globalThis.fetch = (async (u: any, init: any = {}) => {
  const url = String(u?.url || u); const method = String(init.method || 'GET').toUpperCase(); const inm = new Headers(init.headers || {}).get('if-none-match') || undefined;
  const f = site[url];
  if (!f) { hits.push({ url, method, status: 0 }); throw new Error(`network call in an offline check: ${url}`); }
  if (f.etag && inm === f.etag) { hits.push({ url, method, inm, status: 304 }); return new Response(null, { status: 304, headers: { etag: f.etag } }); }
  hits.push({ url, method, inm, status: 200 });
  return new Response(method === 'HEAD' ? null : f.body, { status: 200, headers: f.etag ? { etag: f.etag } : {} });
}) as any;
const pageWith = (links: [string, string][]) => PAGE.replace('</main>', `${links.map(([url, text]) => `<a href="${url}">${text}</a>`).join('')}</main>`);
await resetCoups(); for (const k of ['seen:powell-thyne-coups', 'coups:outcomes', 'coups:unreadable', 'unrest:sig:coups']) Ch.kvSet(k, null);
site[U.COUP_PAGE] = { body: PAGE }; site[CSV_URL] = { body: CSV, etag: '"6a92c200-4e79"' };
const T6 = Date.parse('2026-11-28T12:00:00Z');
const run = async (ctx: any = { maxAgeSec: 0 }) => { hits.length = 0; Cache.retryFailedNow('coups'); return U._test.coupPart(ctx, T6); };
const k1 = await run();
ok(k1.recorded === 0 && hits.map((h) => `${h.status} ${h.url.split('/').pop()}`).join() === '200 ,200 pt_20260829.csv', 'the first read: the page and its newest CSV (a silent baseline)', hits);
const k2 = await run();
const csvHit = hits.find((h) => h.url === CSV_URL);
ok(k2.recorded === 0 && csvHit?.status === 304 && csvHit.inm === '"6a92c200-4e79"' && !k2.changed, 'six hours later: the page lists the same file and its ETag is unchanged, so the list is not downloaded (a 304)', hits);
// A new version is posted as a CSV with a new name.
const NOV = up('2026', '11', 'pt_20261127.csv');
site[U.COUP_PAGE] = { body: pageWith([[NOV, 'November 27, 2026 (current)']]) }; site[NOV] = { body: [...lines, GNB].join('\r\n'), etag: '"nov27"' };
const k3 = await run();
const gnb = Ch.getChange('coup:404:2026-11-26:failed');
ok(k3.recorded === 1 && hits.filter((h) => h.url === NOV && h.status === 200).length === 1 && gnb?.entityIds.join() === 'country:GNB' && gnb.importance === 7 && k3.c.data.file.file === 'pt_20261127.csv', 'a new link: the new file is downloaded once, and the new attempt (Guinea-Bissau, 26 Nov 2026) is recorded once', { recorded: k3.recorded, hits, gnb });
const k4 = await run();
ok(k4.recorded === 0 && hits.find((h) => h.url === NOV)?.status === 304, 'the next check: a 304 for that file, nothing recorded again');
// A version offered only as a spreadsheet.
const DEC = up('2026', '12', 'pt_20261201.xlsx');
site[U.COUP_PAGE] = { body: pageWith([[NOV, 'November 27, 2026'], [DEC, 'December 1, 2026 (current)']]) }; site[DEC] = { body: xlsxOf([...lines, GNB, BEN]), etag: '"dec1"' };
const k5 = await run();
ok(k5.recorded === 1 && k5.c.data.file.file === 'pt_20261201.xlsx' && !k5.c.data.newerNotRead && k5.c.data.rows.length === 68 && Ch.getChange('coup:434:2026-11-30:failed'), 'a version offered only as a spreadsheet (.xlsx) is read, and its new attempt (Benin) recorded', { recorded: k5.recorded, file: k5.c.data.file.file, rows: k5.c.data.rows.length });
const k6 = await run();
ok(k6.recorded === 0 && hits.some((h) => h.url === DEC && h.method === 'HEAD') && !hits.some((h) => h.url === DEC && h.method === 'GET'), 'the next check: the spreadsheet’s ETag (a HEAD) is unchanged, so it is not downloaded', hits.map((h) => `${h.method} ${h.status} ${h.url.split('/').pop()}`));
// A newer version that cannot be read: one "data" change, and the copy held stays (never an older file).
const BAD = up('2026', '12', 'pt_20261205.xlsx');
site[U.COUP_PAGE] = { body: pageWith([[NOV, 'November 27, 2026'], [DEC, 'December 1, 2026'], [BAD, 'December 5, 2026 (current)']]) }; site[BAD] = { body: 'this is not a spreadsheet', etag: '"bad"' };
const k7 = await run();
const unread = Ch.recentChanges({ kinds: ['data'], limit: 200 }).filter((c: any) => c.key === 'data:coups:unreadable:pt_20261205.xlsx');
ok(unread.length === 1 && /could not be read/.test(unread[0].title) && /keeps using pt_20261201\.xlsx/.test(unread[0].detail) && k7.c.data.file.file === 'pt_20261201.xlsx' && k7.c.data.newerNotRead?.file === 'pt_20261205.xlsx' && /spreadsheet could not be opened/.test(k7.c.data.newerNotRead.reason || ''), 'a newer version that cannot be read: one “data” change, and the version held (1 Dec, newer than the CSV) stays in use, saying which file was not read', { unread: unread.map((c: any) => c.detail), file: k7.c.data.file.file, notRead: k7.c.data.newerNotRead });
const k8 = await run();
ok(!hits.some((h) => h.url === BAD) && k8.c.data.newerNotRead?.file === 'pt_20261205.xlsx' && Ch.recentChanges({ kinds: ['data'], limit: 200 }).filter((c: any) => c.key === 'data:coups:unreadable:pt_20261205.xlsx').length === 1, 'the unreadable file is not downloaded again, and is said once', hits.map((h) => h.url.split('/').pop()));
// After a week off, an attempt added meanwhile is marked as found late.
const JAN = up('2027', '01', 'pt_20270104.csv');
const ZZ = 'Gabon,481,,,2026,12,20,1,V2027.01.04';
site[U.COUP_PAGE] = { body: pageWith([[DEC, 'December 1, 2026'], [JAN, 'January 4, 2027 (current)']]) }; site[JAN] = { body: [...lines, GNB, BEN, ZZ].join('\n'), etag: '"jan4"' };
hits.length = 0; Cache.retryFailedNow('coups');
const k9 = await U._test.coupPart({ maxAgeSec: 0, lastSuccessAt: Date.parse('2026-12-28T12:00:00Z'), gapMs: 7 * 86400_000 }, Date.parse('2027-01-05T12:00:00Z'));
const gab = Ch.getChange('coup:481:2026-12-20:failed');
ok(k9.recorded === 1 && gab && /Found after the terminal was not running, since 2026-12-28 12:00 UTC/.test(gab.detail) && gab.importance === 6, 'after a week off, the attempt added meanwhile is recorded once, marked as found late', gab);
// The IMF index: the latest version of the dataflow, named.
ok(/\/data\/IMF\.WHD,RSUI,latest\/all\?/.test(U.RSUI_URL) && d.meta.version === '1.0.0', 'the IMF request asks for the latest version of the dataflow, and the answer says which it is (1.0.0)', { url: U.RSUI_URL, version: d.meta.version });
// The jobs: the index daily, the coup page every six hours.
globalThis.fetch = (async (u: any) => { throw new Error(`network call in an offline check: ${String(u?.url || u)}`); }) as any;
SC._test.reset(); const T0 = Date.now(); SC._test.pin(T0); SC._test.only(['unrest', 'coups']); U.startUnrest(); SC.startScheduler();
const ju = SC.jobStatus('unrest'), jc = SC.jobStatus('coups');
ok(ju.everyMs === 24 * 3600_000 && ju.expectNewestDays === 160 && ju.sourceIds.join() === 'imf-rsui' && jc.everyMs === 6 * 3600_000 && jc.sourceIds.join() === 'powell-thyne-coups', 'two jobs: the IMF index daily (frozen if its newest month is over 160 days old), the coup page every six hours', [ju.everyMs, jc.everyMs]);
SC._test.reset();
}

// ───────────────────────── Sources, codes and the function ─────────────────────────
console.log('Sources, country codes and the COUP function');
const srcI = C.SOURCES.find((s: any) => s.id === 'imf-rsui'); const srcP = C.SOURCES.find((s: any) => s.id === 'powell-thyne-coups');
ok(srcI && /attribution/.test(srcI.license) && /copyright@imf\.org/.test(srcI.license) && /Barrett/.test(srcI.license), 'the IMF source: its terms (attribution, ask before commercial reuse) and the citation', srcI?.license);
ok(srcP && /no licence stated/.test(srcP.license) && /Powell & Thyne \(2011\)/.test(srcP.license) && /journals\.sagepub\.com/.test(srcP.url), 'the coup list: no licence stated, the citation, and the journal page the authors ask links to use', srcP);
const missingIso = [...Cow.COW_STATES.values()].map((s: any) => s.iso3).filter((iso: string) => !G.byIso3.has(iso));
ok(!missingIso.length, 'every Correlates of War state maps to a country the terminal has', missingIso);
ok(Cow.cowToIso3(347)?.iso3 === 'UNK' && Cow.cowToIso3(817)?.was && Cow.cowToIso3(436)?.iso3 === 'NER' && Cow.cowToIso3(1) === undefined, 'Kosovo is UNK; former states are marked; unknown codes give nothing');
const fn = F.fnByCode('COUP');
ok(fn && fn.group === 'World' && fn.page === '/unrest' && fn.entity.hash === 'unrest' && fn.need === 'optional' && fn.on.join() === 'country' && fn.examples.join() === 'COUP,NER COUP' && fn.related.slice(0, 4).join() === 'WAR,GOV,ELEC,NEWS', 'COUP is registered as the brief says (the briefed related codes first, so their digits stay)', fn);
ok(!G.byIso3.has('COUP') && F.FUNCTIONS.filter((f: any) => f.code === 'COUP' || f.aliases?.includes('COUP')).length === 1, 'the code is not a country code and is used once');
const loc = (u: string) => { const x = new URL(u, 'http://x'); return { pathname: x.pathname, search: x.search, hash: x.hash }; };
const alone = F.commandUrl(fn, []);
ok(alone.url === '/unrest' && F.fnAt(loc(alone.url))?.fn.code === 'COUP', 'COUP alone → /unrest, which reads back as COUP', alone);
const p = F.parseCommand('NER COUP');
const nerE = { id: 'country:NER', type: 'country', name: 'Niger', iso3: 'NER' };
const withNer = F.commandUrl(fn, [nerE]);
ok(p.fn?.code === 'COUP' && p.head === 'NER' && withNer.url === '/entity/country%3ANER#unrest' && F.fnAt(loc(withNer.url))?.fn.code === 'COUP' && F.fnAt(loc(withNer.url))?.entityId === 'country:NER', 'NER COUP → Niger’s profile at the unrest section, and back', { p: [p.fn?.code, p.head], url: withNer.url });
const Cmd = await imp('server/command.ts');
ok(Cmd.resolveCommandEntities('NER', 2).entities[0]?.id === 'country:NER', 'NER resolves to Niger in the offline web');
ok(/does not apply/.test(F.commandUrl(fn, [{ id: 'company:apple', type: 'company', name: 'Apple Inc.' }]).error || ''), 'COUP on a company says it works on countries');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll unrest and coup checks passed');
process.exit(failures ? 1 : 0);
