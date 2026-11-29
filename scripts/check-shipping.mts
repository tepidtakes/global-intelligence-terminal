// Offline checks for shipping lanes and ports (server/shipping.ts, function LANE): the PortWatch
// parsers, the 7-day averages and their year-earlier change, the 2025 baseline, the moving averages,
// the map's points and country layer, the alert rule and its key, a country's ports, provenance and
// citations, stale and missing layers, the routes, and the function's examples.
// The PortWatch answers are synthetic, in the provider's exact schema (scripts/fixtures/shipping).
// Run: npm run check:shipping
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-shipping-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
const offline = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
globalThis.fetch = offline;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, at = new Date(Date.now() - 60_000).toISOString()) => {
  fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true });
  fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt: at, payload }));
  return at;
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown, re?: RegExp) => { try { fn(); return false; } catch (e: any) { return re ? re.test(String(e?.message)) : true; } };
const rejects = async (p: Promise<unknown>, re: RegExp) => { try { await p; return false; } catch (e: any) { return re.test(String(e?.message)); } };
const near = (a: number | null | undefined, b: number, tol = 1e-6) => a != null && Math.abs(a - b) <= tol;

const X = await imp('scripts/fixtures/shipping/portwatch.mts');
const S = await imp('server/shipping.ts');
const Sh = await imp('shared/shipping.ts');
const R = await imp('server/mapRegistry.ts');
const Ch = await imp('server/changes.ts');
const Ca = await imp('server/cache.ts');
const Cu = await imp('server/data/curated.ts');
const O = await imp('src/map/overlays.ts');
const L = await imp('src/map/layers.ts');
const F = await imp('shared/functions.ts');
const G = await imp('server/graph.ts');

// ───────────────────────── Dates, numbers, words ─────────────────────────
console.log('Dates and numbers');
ok(S.FETCH_DAYS === X.FETCH_DAYS && S.FETCH_DAYS === 7 * (S.ALERT_EPISODE_WEEKS + S.ALERT_QUIET_WEEKS) + 367 + 6, 'the fixtures and the module fetch the same span of days', [S.FETCH_DAYS, X.FETCH_DAYS]);
ok(S.weekEnd('2026-11-22') === '2026-11-22' && S.weekEnd('2026-11-23') === '2026-11-22' && S.weekEnd('2026-11-28') === '2026-11-22' && S.weekEnd('2026-11-29') === '2026-11-29' && S.weekEnd('2027-01-01') === '2026-12-27', 'alert weeks end on the last Sunday on or before a day', [S.weekEnd('2026-11-23'), S.weekEnd('2027-01-01')]);
ok(S.shiftYears('2025-03-01', -1) === '2024-03-01' && S.shiftYears('2024-02-29', -1) === '2023-02-28' && S.shiftYears('2026-11-22', -1) === '2025-11-22', 'the same calendar day a year earlier; 29 February becomes the 28th');
ok(S.isoWeek('2026-11-22') === '2026-W47' && S.isoWeek('2026-11-16') === '2026-W47' && S.isoWeek('2021-01-03') === '2020-W53' && S.isoWeek('2024-12-30') === '2025-W01', 'ISO weeks, across year ends', [S.isoWeek('2026-11-22'), S.isoWeek('2021-01-03'), S.isoWeek('2024-12-30')]);
ok(S.dayOf('2026-11-22') === '2026-11-22' && S.dayOf(Date.UTC(2026, 7, 14, 21, 58)) === '2026-08-14' && S.dayOf('2026-02-30') === null && S.dayOf('not-a-date') === null && S.dayOf(NaN) === null && S.dayOf(null) === null, 'provider dates: date-only strings and epoch milliseconds; anything else is no date');
ok(S.fmtDay('2026-03-01') === '1 Mar 2026', 'dates in labels and alerts read the same in every locale', S.fmtDay('2026-03-01'));
ok(S.round(-96.25, 1) === -96.3 && S.round(96.25, 1) === 96.3 && S.round(-0.004) === 0 && S.round(null) === null, 'a fall and a rise of the same size round the same way');
ok(near(S.pctChange(3, 80), -96.25) && S.pctChange(5, 0) === null && S.pctChange(null, 5) === null && S.pctChange(5, null) === null && S.pctChange(NaN, 5) === null, 'percent change; none without both sides or with nothing to compare against');
ok(Sh.fmtShips(2.714) === '2.7' && Sh.fmtShips(0) === '0.0' && Sh.fmtShips(223.4) === '223' && Sh.fmtShips(1234.5) === '1,235' && Sh.fmtShips(null) === '—', 'ships a day: one decimal below ten, whole numbers above; missing stays missing');
ok(Sh.fmtPct(-96.25) === '−96%' && Sh.fmtPct(4.24) === '+4.2%' && Sh.fmtPct(0.01) === '0%' && Sh.fmtPct(-0.04) === '0%', 'changes carry a sign (a real minus), and nothing is shown as a signed zero', [Sh.fmtPct(-96.25), Sh.fmtPct(4.24)]);
ok(Sh.fmtTonnes(2_500_000) === '2.5 million t' && Sh.fmtTonnes(12_400_000) === '12 million t' && Sh.fmtTonnes(940_123) === '940,123 t' && Sh.fmtTonnes(null) === '—', 'tonnes in words');
ok(Sh.levelFor(-50) === 'down50' && Sh.levelFor(-49.4) === 'down15' && Sh.levelFor(-15) === 'down15' && Sh.levelFor(-14.4) === 'flat' && Sh.levelFor(14.4) === 'flat' && Sh.levelFor(15) === 'up15' && Sh.levelFor(null) === 'nocmp' && Sh.levelFor(NaN) === 'nocmp', 'levels: down by half or more, down 15–50%, within 15%, up 15% or more, no comparison');
ok(Sh.levelFor(-14.8) === 'down15' && Sh.fmtPct(-14.8) === '−15%' && Sh.levelFor(-49.5) === 'down50' && Sh.fmtPct(-49.5) === '−50%' && Sh.levelFor(14.5) === 'up15' && Sh.fmtPct(14.5) === '+15%', 'a level is judged on the change as written: −14.8% is written −15% and coloured as a fall of 15% or more', [Sh.levelFor(-14.8), Sh.fmtPct(-14.8)]);
const disagree: [number, string, string][] = [];
for (let i = -2000; i <= 2000; i++) {
  const p = i / 20; const s = Sh.fmtPct(p); const n = s === '0%' ? 0 : Number(s.replace('−', '-').replace('%', ''));
  const want = n <= -50 ? 'down50' : n <= -15 ? 'down15' : n < 15 ? 'flat' : 'up15';
  if (Sh.levelFor(p) !== want) disagree.push([p, s, Sh.levelFor(p)]);
}
ok(!disagree.length, 'from −100% to +100% in steps of 0.05, the colour always agrees with the percentage written beside it', disagree.slice(0, 5));

console.log('Talking to ArcGIS');
const url = new URL(S.queryUrl(S.PW_LAYERS.chokepointDays, { where: "date >= DATE '2026-01-01'", outFields: 'date,portid' }));
ok(url.origin === 'https://services9.arcgis.com' && url.pathname.endsWith('/Daily_Chokepoints_Data/FeatureServer/0/query') && url.searchParams.get('f') === 'json' && url.searchParams.get('where') === "date >= DATE '2026-01-01'", 'queries go to the pinned layer, as JSON, with the filter encoded', url.href);
ok(Object.values(S.PW_LAYERS).join() === 'Daily_Chokepoints_Data,PortWatch_chokepoints_database,Daily_Ports_Data,PortWatch_ports_database,portwatch_disruptions_database', 'the five layers are pinned by name');
ok(throws(() => S.checkArcgis('portwatch_disruptions_database', X.ARCGIS_ERRORS.missing), /portwatch_disruptions_database is missing or inaccessible \(ArcGIS 499/), 'a layer that is gone (HTTP 200 with error 499) is a failure that names the layer');
ok(throws(() => S.checkArcgis('Daily_Ports_Data', X.ARCGIS_ERRORS.badQuery), /refused the query .*Invalid field: nosuchfield/), 'a refused query says why');
ok(throws(() => S.checkArcgis('x', null), /empty or unreadable/) && throws(() => S.checkArcgis('x', []), /empty or unreadable/) && !throws(() => S.checkArcgis('x', { features: [] })), 'an empty answer is a failure; a good one passes');

// ───────────────────────── Disruption register ─────────────────────────
console.log('Disruption register');
const events = S.parseDisruptions(X.disruptionBundle());
ok(events.length === 6, 'events without a name, and a second row for the same event, are skipped', events.map((e: any) => e.id));
ok(events.map((e: any) => e.name).join('|') === 'Earthquake in Testland|TESTSTORM-26|TEST-STRAIT-26|TEST-SEA-23|TEST-CANAL-23|Undated event', 'newest first; an undated event last', events.map((e: any) => e.name));
const strait = events.find((e: any) => e.id === '9000001');
ok(strait.from === '2026-03-01' && strait.to === null && strait.noEnd && strait.alert === 'RED' && strait.alertLabel === 'Red' && strait.typeLabel === 'Other event' && strait.chokepoints.join() === 'chokepoint6', 'dates, alert level, type and chokepoints as the register gives them', strait);
ok(strait.url === `https://portwatch.imf.org/pages/${'1'.repeat(32)}` && events.find((e: any) => e.id === '9000004').url === undefined, 'a link to PortWatch’s own page, only from a well-formed page id');
const storm = events.find((e: any) => e.id === '9000003');
ok(storm.affected.join() === 'port9001,port9003' && storm.chokepoints.length === 0 && storm.where === 'Egypt; Sudan' && storm.to === '2026-07-05' && storm.severity?.startsWith('Tropical storm'), 'affected ports split on commas or semicolons; place and severity kept', storm);
ok(S.parseDisruptions(X.disruptionBundle()).find((e: any) => e.id === '9000007').alertLabel === 'Not given' && events.find((e: any) => e.id === '9000007').typeLabel === 'Type XX', 'a missing alert level or an unknown type is said, not guessed');
const status = S.registerStatus(X.disruptionBundle(), events);
ok(status.count === 6 && status.lastEdited === new Date(X.REG_EDITED).toISOString() && status.newest === '2026-08-14', 'the register says when it was last edited and when its newest event starts', status);
ok(S.eventText(strait) === 'TEST-STRAIT-26 (red alert, from 1 Mar 2026, no end date)', 'an event in the register’s own words and dates', S.eventText(strait));
ok(S.parseDisruptions(null).length === 0 && S.parseDisruptions({ events: [{ features: 'x' }] }).length === 0, 'a malformed register gives no events rather than an error');
const portNames = S.parsePortNames(X.portNamesPages());
ok(portNames.size === 7 && portNames.get('port9001')?.name === 'Alpha Harbour' && portNames.get('port9001')?.iso3 === 'EGY', 'the port list, over two pages: ids to names and countries (a port listed twice keeps its first name)', [...portNames.keys()]);
const named = S.parseDisruptions(X.disruptionBundle(), portNames);
const stormNamed = named.find((e: any) => e.id === '9000003');
ok(stormNamed.ports.map((p: any) => p.name).join() === 'Alpha Harbour,Gamma Port' && Sh.portsText(stormNamed) === 'Alpha Harbour, Gamma Port', 'affected ports are named from the port list', stormNamed.ports);
ok(Sh.portsText(storm) === '2 ports' && Sh.portsText(named.find((e: any) => e.id === '9000007')) === '1 port' && Sh.portsText(named.find((e: any) => e.id === '9000002')) === '', 'without the list, or for a port it lacks, ports are counted; chokepoints are named elsewhere', [Sh.portsText(storm)]);
const six = { affected: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], chokepoints: [], ports: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => ({ name })) };
ok(Sh.portsText(six) === 'A, B, C, D and 3 more ports', 'a long list is cut, and the rest are counted', Sh.portsText(six));
const mixed = { affected: ['a', 'b', 'c'], chokepoints: [], ports: [{ name: 'Naha', iso3: 'JPN' }, { name: 'Keelung', iso3: 'TWN' }, { name: 'Ningbo', iso3: 'CHN' }] };
ok(Sh.portsText(mixed, 1, 'CHN') === 'Ningbo and 2 more ports' && Sh.portsText(mixed, 1) === 'Naha and 2 more ports', 'on a country’s card its own ports come first', Sh.portsText(mixed, 1, 'CHN'));

// ───────────────────────── Chokepoints ─────────────────────────
console.log('Chokepoints: averages, a year earlier, the 2025 baseline');
const view = S.buildChokepoints(X.chokepointBundle(), events);
const cp = (id: string) => view.chokepoints.find((c: any) => c.id === id);
ok(view.latestDate === X.LATEST && view.start === S.addDays(X.LATEST, -S.FETCH_DAYS) && view.dataUpdated === new Date(X.CP_EDITED).toISOString(), 'the latest date and when PortWatch last updated the layer', { latest: view.latestDate, updated: view.dataUpdated });
ok(view.rows.skipped === X.MALFORMED.skipped && view.rows.duplicates === X.MALFORMED.duplicates, 'rows with no date, no id or outside the range are skipped; a second row for a day is ignored', view.rows);
ok(view.chokepoints.length === 10 && view.chokepoints.map((c: any) => c.id).join() === 'chokepoint1,chokepoint2,chokepoint3,chokepoint4,chokepoint5,chokepoint6,chokepoint7,chokepoint9,chokepoint10,chokepoint26', 'every chokepoint in the metadata, in PortWatch’s order, including one without counts', view.chokepoints.map((c: any) => c.id));
const suez = cp('chokepoint1');
ok(suez.week.avg === 40 && suez.week.from === '2026-11-16' && suez.week.to === '2026-11-22' && suez.week.days === 7 && suez.yearAgo.avg === 40 && suez.yearAgo.from === '2025-11-16' && suez.changePct === 0 && suez.level === 'flat', '7-day average against the same days a year earlier (the duplicate 999 is not counted)', { week: suez.week, yearAgo: suez.yearAgo.avg, pct: suez.changePct });
ok(suez.week.byType.tanker === 15 && suez.week.byType.container === 10 && suez.week.byType.dry_bulk === 9 && suez.week.byType.general_cargo === 4 && suez.week.byType.roro === 2, 'and by vessel type', suez.week.byType);
ok(suez.baseline?.year === 2025 && suez.baseline.avg === 40 && suez.baseline.days === 365 && suez.baseline.byType.tanker === 15 && suez.vsBaselinePct === 0, 'the 2025 daily average, by type, from the provider’s statistics', suez.baseline);
const panama = cp('chokepoint2');
ok(panama.week.avg === 30 && panama.yearAgo.avg === null && panama.yearAgo.days === 0 && panama.changePct === null && Object.values(panama.changeByType).every((v) => v === null) && panama.level === 'nocmp', 'no counts a year earlier: no comparison (null), never a change from zero', { yearAgo: panama.yearAgo, pct: panama.changePct, level: panama.level });
ok(panama.baseline?.days === 358 && panama.baseline.avg === 30, 'the baseline counts only the days that have a count', panama.baseline);
const bos = cp('chokepoint3');
ok(bos.week.avg === 120 && bos.yearAgo.avg === 100 && bos.changePct === 20 && bos.level === 'up15' && bos.changeByType.tanker === 20, 'a rise: +20%, up 15% or more', { week: bos.week.avg, pct: bos.changePct });
const hormuz = cp('chokepoint6');
ok(hormuz.week.avg === 3 && hormuz.yearAgo.avg === 80 && hormuz.changePct === -96.3 && hormuz.level === 'down50' && hormuz.vsBaselinePct === -96.3 && hormuz.baseline.avg === 80, 'a collapse: −96%, down by half or more, and against the 2025 average', { week: hormuz.week.avg, pct: hormuz.changePct, base: hormuz.vsBaselinePct });
ok(hormuz.events.map((e: any) => e.name).join() === 'TEST-STRAIT-26' && cp('chokepoint4').events.map((e: any) => e.name).join() === 'TEST-SEA-23', 'each chokepoint carries the register events that name it');
const dover = cp('chokepoint9');
ok(dover.week.avg === null && dover.week.days === 0 && Object.values(dover.week.byType).every((v) => v === null) && dover.yearAgo.avg === null && dover.baseline === null && dover.level === 'nocmp' && dover.spark.every((v: any) => v === null), 'a chokepoint with no counts is missing everywhere, never zero', dover);
ok(cp('chokepoint10').lon === undefined && cp('chokepoint10').week.avg === 45, 'a position off the globe is dropped; the counts stay');
const bering = cp('chokepoint26');
ok(near(bering.week.avg, 0.43, 0.005) && bering.yearAgo.avg === 2 && bering.level === 'down50' && bering.fewShips === true && suez.fewShips === false, 'a tiny chokepoint is marked as having few ships, so its percentage swings', { week: bering.week.avg, few: bering.fewShips });
ok(view.counts.down50 === 2 && view.counts.down15 === 3 && view.counts.flat === 2 && view.counts.up15 === 1 && view.counts.nocmp === 2, 'chokepoints counted by level', view.counts);
ok(view.chokepoints.every((c: any) => (c.week.avg == null ? c.level === 'nocmp' : c.level === Sh.levelFor(c.changePct))), 'every chokepoint’s level is judged on the change it publishes (one decimal), so the dot, the table and the label agree');
const partial = S.windowStat([{ total: 5 }, undefined, { total: 7 }] as any, '2026-01-01', '2026-01-01', '2026-01-03');
ok(partial.avg === null && partial.days === 2 && partial.span === 3, 'a window with a missing day has no average (and says how many days it had)', partial);
ok(throws(() => S.buildChokepoints({ info: null, meta: null, latest: null, days: [], base: null }), /no daily chokepoint counts/), 'no counts at all is an error, not an empty table');

console.log('Chokepoints: the year, as 7-day moving averages');
const ma = S.movingAverage([1, 2, 3, 4, 5, 6, 7, 8].map((total) => ({ total })) as any, 'total', 0);
ok(ma.slice(0, 6).every((v: any) => v === null) && ma[6] === 4 && ma[7] === 5, 'a trailing 7-day average, missing until seven days are there', ma);
const hy = S.chokepointSeries(view, 'chokepoint6');
ok(hy.dates.length === 365 && hy.dates[0] === '2025-11-23' && hy.dates[364] === X.LATEST && hy.ma.total[0] === 80 && hy.ma.total[364] === 3 && hy.daily[364] === 3, 'one year of days, the 7-day average from 80 to 3 ships a day', { first: hy.dates[0], a: hy.ma.total[0], b: hy.ma.total[364] });
ok(near(hy.ma.total[hy.dates.indexOf('2026-03-03')], (4 * 80 + 3 * 3) / 7, 0.01), 'the average falls over the first week of the collapse (four days at 80, three at 3)', hy.ma.total[hy.dates.indexOf('2026-03-03')]);
ok(['total', 'tanker', 'container', 'dry_bulk', 'general_cargo', 'roro'].every((k) => hy.ma[k]?.length === 365) && hy.ma.tanker[0] === 45, 'a line for each vessel type', Object.keys(hy.ma));
const by = S.chokepointSeries(view, 'chokepoint3');
const gap = by.ma.total.filter((v: any) => v === null).length;
ok(gap === 7 && by.ma.tanker.every((v: any) => v !== null) && by.daily[by.dates.indexOf('2026-06-01')] === null, 'a negative count is missing: the total’s average has a seven-day gap, other types do not', { gap });
ok(hormuz.spark.length === 53 && view.sparkDates[52] === X.LATEST && hormuz.spark[52] === 3 && hormuz.spark[0] === 80, 'the table’s sparkline: the 7-day average every week for a year', hormuz.spark.slice(0, 3));
ok(S.chokepointSeries(view, 'chokepoint99') === null, 'an unknown chokepoint has no series');

// ───────────────────────── The map ─────────────────────────
console.log('The map: points and the country layer');
const ov = S.overlayFrom(view, '2026-11-24T10:00:00.000Z', false);
ok(ov.id === 'chokepoints' && ov.points.length === 9, 'one point per chokepoint with a position (nine of ten)', ov.points.length);
ok(ov.categories.map((c: any) => c.key).join() === 'down50,down15,flat,up15,nocmp' && /Down by half or more/.test(ov.categories[0].label) && /No comparison/.test(ov.categories[4].label), 'levels from the largest fall to no comparison, in words', ov.categories);
ok(ov.points.map((p: any) => p.id).join() === 'chokepoint6,chokepoint26,chokepoint5,chokepoint7,chokepoint4,chokepoint1,chokepoint3,chokepoint2,chokepoint9', 'largest falls first, then by traffic', ov.points.map((p: any) => p.id));
const hp = ov.points[0];
ok(hp.label === 'Strait of Hormuz · 3.0 ships a day (7-day average), −96% on a year earlier', 'the label: name, ships a day and the change', hp.label);
ok(hp.level === 'down50' && hp.size === 3 && ov.sizeScale === 'sqrt' && /ships a day/.test(ov.sizeLabel) && hp.when === X.LATEST, 'size = ships a day (square-root scale); the latest date', hp);
ok(/^Week to 22 Nov 2026 · tankers 1\.0, containers 0\.0, dry bulk 1\.0, general cargo 1\.0, ro-ro 0\.0 a day · a year earlier 80 a day · PortWatch disruption register: TEST-STRAIT-26 \(red alert, from 1 Mar 2026, no end date\)$/.test(hp.detail), 'the detail: vessel types, a year earlier and the register’s own event', hp.detail);
ok(!/TEST-CANAL-23/.test(ov.points.find((p: any) => p.id === 'chokepoint2').detail), 'an event that ended more than a year before is not quoted');
ok(/few ships either way swing the percentage/.test(ov.points.find((p: any) => p.id === 'chokepoint26').detail), 'a tiny chokepoint says that its percentage swings');
ok(ov.points.find((p: any) => p.id === 'chokepoint9').label === 'Dover Strait · no counts for the 7 days to 22 Nov 2026' && ov.points.find((p: any) => p.id === 'chokepoint9').size === undefined, 'no counts: said in words, smallest dot');
ok(ov.points.find((p: any) => p.id === 'chokepoint2').label === 'Panama Canal · 30 ships a day (7-day average), no year-earlier comparison', 'no year-earlier counts: said in words');
ok(ov.points.every((p: any) => p.sourceId === 'imf-portwatch' && /^https:\/\/portwatch\.imf\.org\//.test(p.url)) && ov.sourceIds.join() === 'imf-portwatch', 'every point names its source and links to PortWatch’s own page');
ok(/^9 chokepoints tracked by IMF PortWatch \(1 more without a position on the map\): ships a day in the week to 22 Nov 2026 against the same days of 2025; 2 down by half or more; 3 down 15–50%\./.test(ov.note) && ov.note.includes(S.CITATION) && ov.note.includes(S.DISRUPTION_CITATION), 'the note counts what is shown and what is left off, and carries both citations', ov.note);
ok(ov.fetchedAt === '2026-11-24T10:00:00.000Z' && ov.stale === false, 'retrieval time and staleness pass through');

const layer = S.portCallsLayer(X.countriesBundle(), '2026-11-24T10:00:00.000Z', false);
ok(Object.keys(layer.values).sort().join() === 'EGY,SGP' && layer.values.EGY.value === -1.8 && layer.values.SGP.value === -8.7 && layer.values.EGY.period === '28 days to 20 Nov 2026', 'port calls by country: the last 28 days against the same days a year earlier', layer.values);
ok(layer.detail.EGY === '920 port calls in the 28 days to 20 Nov 2026, against 937 in the same days of 2025 (−1.8%), at 13 ports.', 'the detail gives both counts and the number of ports', layer.detail.EGY);
ok(/^Too few port calls to compare: 12 in the same 28 days of 2025, 20 now \(2 ports\)\.$/.test(layer.detail.MLT) && /^Not compared/.test(layer.detail.NLD) && /^Not compared/.test(layer.detail.BEL) && !('X1' in layer.detail), 'too few calls, different ports or no year-earlier days: blank, with the reason', { MLT: layer.detail.MLT, NLD: layer.detail.NLD });
ok(layer.kind === 'numeric' && layer.unit === '%' && layer.scale === 'diverging' && layer.sourceIds.join() === 'imf-portwatch' && /terminal's own calculation/.test(layer.note) && /1 country with fewer than 30 calls a year earlier, and 2 without every day/.test(layer.note) && layer.note.includes(S.CITATION), 'a diverging layer labelled as the terminal’s own calculation, with the citation', layer.note);

// ───────────────────────── Alerts ─────────────────────────
console.log('Alerts: a chokepoint’s traffic collapses');
const changes = S.fallChanges(view);
ok(changes.map((c: any) => c.key).join() === 'shipping:fall30:chokepoint4:2026-W47,shipping:fall30:chokepoint5:2026-W46', 'a fall of 30% or more after four quiet weeks, keyed by chokepoint and week; a fall that started a week earlier keeps its own week', changes.map((c: any) => c.key));
const bab = changes[0];
ok(bab.title === 'Bab el-Mandeb Strait: ships a day down 40% on a year earlier' && bab.kind === 'shipping' && bab.importance === 7 && bab.entityIds.length === 0 && bab.at === '2026-11-22T12:00:00Z' && bab.magnitude === 40, 'importance 7, the chokepoint named in the title, no countries (PortWatch names none)', bab);
ok(/^24 ships a day in the week to 22 Nov 2026 \(7-day average\), against 40 in the same days of 2025\./.test(bab.detail) && bab.detail.includes('TEST-SEA-23 (red alert, from 16 Dec 2023, no end date)') && bab.detail.includes(S.CITATION) && bab.sourceId === 'imf-portwatch' && bab.quality === 'estimate' && /^https:\/\/portwatch\.imf\.org\//.test(bab.url), 'the detail: both averages, the register’s own event, the citation; sourced and marked as an estimate', bab.detail);
ok(changes[1].at === '2026-11-15T12:00:00Z' && changes[1].title === 'Malacca Strait: ships a day down 40% on a year earlier', 'the catch-up is dated to the week of the fall', changes[1]);
ok(!changes.some((c: any) => /chokepoint6|chokepoint7|chokepoint26/.test(c.key)), 'no alert for a long collapse (Hormuz), a noisy fall (Cape of Good Hope) or a tiny chokepoint (Bering)');
ok(Ch.CHANGE_KINDS.shipping?.label === 'Shipping disruptions' && Ch.CHANGE_KINDS.shipping.icon, 'the change kind is registered for alert rules and the inbox');
// PortWatch publishes weekly, normally up to a Sunday; whatever weekday its latest day is, the same
// fall must keep the same key, or it would be recorded again.
const bundleAt = (latest: string) => ({ ...X.chokepointBundle(), latest: X.latestStats(latest), days: [X.dayPage(X.chokepointDayRows(S.addDays(latest, -S.FETCH_DAYS), latest), false)] });
const keysSeen = new Map<string, string[]>();
for (const d of ['2026-11-22', '2026-11-23', '2026-11-25', '2026-11-28', '2026-11-29', '2026-12-02']) {
  for (const c of S.fallChanges(S.buildChokepoints(bundleAt(d)))) keysSeen.set(c.key, [...(keysSeen.get(c.key) || []), d]);
}
ok([...keysSeen.keys()].sort().join() === 'shipping:fall30:chokepoint4:2026-W47,shipping:fall30:chokepoint5:2026-W46', 'a fall keeps one key whether the latest day is a Sunday, a Monday, a Wednesday or a Saturday, and later weeks add none', Object.fromEntries(keysSeen));
const monday = S.fallChanges(S.buildChokepoints(bundleAt('2026-11-23')));
ok(monday[0]?.at === '2026-11-22T12:00:00Z' && /in the week to 22 Nov 2026/.test(monday[0]?.detail), 'with a Monday as the latest day, the alert still describes the week to Sunday', monday[0]);
// A fall that deepens, then eases: Suez (40 a day a year earlier) made to fall to 26 a day in the week
// to 15 Nov (−35%), 16 a day the next week (−60%), then 24 a day (−40%).
const reshape = (fn: (d: string) => number | null) => (latest: string) => {
  const rows = X.chokepointDayRows(S.addDays(latest, -S.FETCH_DAYS), latest).map((r: any) => (r.portid === 'chokepoint1' && typeof r.date === 'string' && fn(r.date) != null ? { ...r, n_total: fn(r.date) } : r));
  return { ...X.chokepointBundle(), latest: X.latestStats(latest), days: [X.dayPage(rows, false)] };
};
const deepening = reshape((d) => (d < '2026-11-09' ? null : d <= '2026-11-15' ? 26 : d <= '2026-11-22' ? 16 : 24));
const suezFalls = (b: any) => S.fallChanges(S.buildChokepoints(b)).filter((c: any) => c.key.includes(':chokepoint1:'));
const s15 = suezFalls(deepening('2026-11-15')), s22 = suezFalls(deepening('2026-11-22')), s29 = suezFalls(deepening('2026-11-29')), s06 = suezFalls(deepening('2026-12-06'));
ok(s15.map((c: any) => c.key).join() === 'shipping:fall30:chokepoint1:2026-W46' && s15[0].magnitude === 35 && s15[0].grp === 'shipping:fall:chokepoint1:2026-W46', 'a fall begins (−35%): reported, keyed to the week it began', s15);
ok(s22.map((c: any) => c.key).join() === 'shipping:fall50:chokepoint1:2026-W46' && s22[0].grp === s15[0].grp && s22[0].magnitude === 60 && s22[0].at === '2026-11-22T12:00:00Z' && /The fall began in the week to 15 Nov 2026 \(−35%\)\./.test(s22[0].detail), 'it deepens to −60%: one more change, for the week it reached half, in the same group', s22);
ok(s29.map((c: any) => c.key).join() === 'shipping:fall50:chokepoint1:2026-W46' && !s06.length, 'it eases to −40%: the deeper step is offered again (already recorded), never the first one; two weeks on, nothing', [s29.map((c: any) => c.key), s06]);
const sharp = reshape((d) => (d >= '2026-11-16' ? 1 : null));
const sharpKeys = new Set<string>();
for (const d of ['2026-11-22', '2026-11-25', '2026-11-29']) for (const c of suezFalls(sharp(d))) sharpKeys.add(c.key);
ok([...sharpKeys].join() === 'shipping:fall50:chokepoint1:2026-W47', 'a fall that is down by half in its first week is reported once, never also as a 30% fall', [...sharpKeys]);

// ───────────────────────── Ports of a country ─────────────────────────
console.log('Ports of a country');
const egy = S.buildCountryPorts(X.countryBundle('EGY'), 'EGY', events);
ok(egy.latestDate === X.PORTS_LATEST && egy.window.from === '2026-10-24' && egy.window.to === '2026-11-20' && egy.window.beforeFrom === '2025-10-24' && egy.window.beforeTo === '2025-11-20' && egy.window.days === 28, 'the last 28 days of port data and the same days a year earlier', egy.window);
ok(egy.ports.map((p: any) => p.id).join() === 'port9001,port9002,port9003,port9004,port9005,port9006,port9007' && egy.top === 5, 'ranked by PortWatch’s shares of the country’s sea imports and exports; a port listed twice counts once', egy.ports.map((p: any) => `${p.id}:${p.score}`));
const alpha = egy.ports[0];
ok(alpha.name === 'Alpha Harbour' && alpha.shareImport === 30 && alpha.shareExport === 20 && alpha.score === 25 && alpha.locode === 'EG ALP' && alpha.url === `https://portwatch.imf.org/pages/${'a'.repeat(32)}`, 'a port: its shares, its UN/LOCODE and its PortWatch page', alpha);
ok(alpha.activity.calls.now === 280 && alpha.activity.calls.before === 320 && alpha.activity.calls.pct === -12.5 && alpha.activity.imports.pct === 25 && alpha.activity.exports.pct === 0, 'port calls and tonnes against the same days a year earlier', alpha.activity);
const beta = egy.ports[1];
ok(beta.activity.imports.now === 0 && beta.activity.imports.before === 0 && beta.activity.imports.pct === null && beta.activity.exports.pct === 200, 'nothing unloaded in either period: no percentage, the zeros as reported', beta.activity.imports);
ok(egy.ports[4].activity.calls.now === null && egy.ports[4].activity.days.now === 20, 'eight days missing: no 28-day figure', egy.ports[4].activity);
ok(egy.ports[5].shareImport === null && egy.ports[5].activity.calls.before === null && egy.ports[5].activity.calls.pct === null, 'a share PortWatch does not give, and nothing a year earlier, stay missing');
ok(egy.ports[6].shareImport === null && egy.ports[6].score === null && egy.ports[6].activity === null, 'a share above 100% is not a share; a port without daily data has no activity');
ok(egy.totals.ports === 4 && egy.totals.leftOut === 2 && egy.totals.calls.now === 686 && egy.totals.calls.before === 748 && egy.totals.calls.pct === -8.3 && egy.totals.exports.pct === 81.7, 'totals add up the ports with complete figures and say how many were left out', egy.totals);
ok(egy.events.map((e: any) => e.name).join() === 'TESTSTORM-26' && egy.eventsSince === '2025-11-20', 'register events at the country’s ports, within the year or still open', egy.events.map((e: any) => e.name));
const usa = S.buildCountryPorts(X.countryBundle('USA'), 'USA', events);
ok(usa.ports.length === 0 && usa.totals.ports === 0 && usa.totals.calls.now === null && usa.events.length === 0, 'no ports in the database: an empty list and missing totals, not zeros', usa.totals);
const pm = S.measure({ calls: 290, imports: 1, exports: 1, days: 29 }, { calls: 280, imports: 1, exports: 1, days: 28 }, 'calls', 29, 28);
ok(pm.pct === 0, 'a year-earlier window of a different length compares daily averages', pm);

// ───────────────────────── Sources and the function ─────────────────────────
console.log('Provenance and the function');
ok(S.CITATION === 'Sources: Kpler; UN Global Platform; IMF PortWatch (portwatch.imf.org)' && S.DISRUPTION_CITATION === 'Sources: GDACS; IMF PortWatch', 'the citations PortWatch asks for, word for word');
const src = Cu.SOURCES.find((s: any) => s.id === 'imf-portwatch'); const dsrc = Cu.SOURCES.find((s: any) => s.id === 'imf-portwatch-disruptions');
ok(src && dsrc && /copyright@imf\.org/.test(src.license) && /commercial redistribution/.test(src.license) && src.license.includes(S.CITATION) && dsrc.license.includes(S.DISRUPTION_CITATION) && src.url === 'https://portwatch.imf.org/', 'both sources are registered; the licence says where commercial redistribution questions go and what to cite', src?.license);
ok(Ca.providerName('portwatch')?.sourceId === 'imf-portwatch' && /PortWatch/.test(Ca.providerName('portwatch')?.label), 'the cache prefix is named for the Data page');
const lane = F.fnByCode('LANE');
ok(lane && lane.group === 'World' && lane.page === '/shipping' && lane.entity?.hash === 'ports' && lane.on.join() === 'country' && lane.need === 'optional', 'LANE: a page without a country, the profile’s ports with one');
ok(!G.byIso3.has('LANE') && F.FUNCTIONS.filter((f: any) => f.code === 'LANE' || f.aliases?.includes('LANE')).length === 1 && lane.related.every((c: string) => F.fnByCode(c) && c !== 'LANE'), 'the code is unique, not a country code, and its related codes exist');
const alone = F.commandUrl(lane, []); const egyUrl = F.commandUrl(lane, [{ id: 'country:EGY', type: 'country', name: 'Egypt', iso3: 'EGY' }]);
ok(lane.examples.join() === 'LANE,EGY LANE' && F.parseCommand('LANE').fn === lane && F.parseCommand('EGY LANE').fn === lane && F.parseCommand('EGY LANE').head === 'EGY', 'both examples parse to LANE');
ok(alone.url === '/shipping' && egyUrl.url === '/entity/country%3AEGY#ports', 'LANE opens the page; EGY LANE opens Egypt’s ports', [alone, egyUrl]);
const at = (u: string) => { const x = new URL(u, 'http://x'); return F.fnAt({ pathname: x.pathname, search: x.search, hash: x.hash }); };
ok(at('/shipping')?.fn === lane && at('/shipping?cp=chokepoint6')?.fn === lane && at('/entity/country%3AEGY#ports')?.fn === lane && at('/entity/country%3AEGY#ports')?.entityId === 'country:EGY', 'the function bar finds LANE on its page and on the ports section');
const def = O.overlayDef('chokepoints');
ok(def && Sh.LEVELS.every((l: any) => Array.isArray(def.colors[l.key]) && def.colors[l.key].length === 2) && def.page?.path === '/shipping', 'the client has a light and a dark colour for every level, and the page that lists them all');
ok(O.overlayByWords('shipping')?.id === 'chokepoints' && O.overlayByWords('hormuz')?.id === 'chokepoints' && O.overlayByWords('suez canal')?.id === 'chokepoints', 'MAP shipping (or a strait’s name) finds the points');
ok(L.LAYERS.some((l: any) => l.id === 'portcalls' && l.group === 'trade' && l.color?.kind === 'signed'), 'the port-calls layer is listed with the trade layers');

// ───────────────────────── Served from the cache ─────────────────────────
console.log('Served from the cache, as the routes do');
const atCp = seed(S.KEYS.chokepoints, X.chokepointBundle());
const atReg = seed(S.KEYS.disruptions, X.disruptionBundle());
const atEgy = seed(S.KEYS.country('EGY'), X.countryBundle('EGY'));
seed(S.KEYS.country('AUT'), X.countryBundle('AUT'));
seed(S.KEYS.countries, X.countriesBundle());
seed(S.KEYS.portNames, X.portNamesPages());
const o1 = await S.shippingOverview();
ok(o1.latestDate === X.LATEST && o1.fetchedAt === atCp && o1.stale === false && o1.chokepoints.length === 10 && o1.counts.down50 === 2, 'the overview: latest date, retrieval time, not stale', { latest: o1.latestDate, fetchedAt: o1.fetchedAt, stale: o1.stale });
ok(o1.citation === S.CITATION && o1.disruptionCitation === S.DISRUPTION_CITATION && o1.sourceIds.join() === 'imf-portwatch,imf-portwatch-disruptions' && o1.baselineYear === 2025 && o1.fewShipsBelow === S.ALERT_MIN_SHIPS, 'citations, sources and the baseline year travel with the figures');
ok(o1.method.some((m: string) => /terminal’s own calculations/.test(m)) && o1.method.some((m: string) => /AIS/.test(m) && /revises/.test(m)), 'the method says which figures are the terminal’s own and that counts are revised');
ok(o1.disruptions.count === 6 && o1.disruptions.fetchedAt === atReg && o1.disruptions.lastEdited === new Date(X.REG_EDITED).toISOString() && o1.disruptions.events[0].name === 'Earthquake in Testland', 'the register with its own retrieval time and last edit', { count: o1.disruptions.count, at: o1.disruptions.fetchedAt });
ok(o1.disruptions.portsNamed === true && o1.disruptions.events.find((e: any) => e.id === '9000003').ports.length === 2, 'the register’s ports are named from the cached port list');
const age = Math.max(0, Math.floor((Date.now() - Date.parse(`${X.LATEST}T00:00:00Z`)) / 86400_000));
ok(o1.dataAgeDays === age && o1.overdue === (age > S.OVERDUE_DAYS) && o1.window.yearEarlierFrom === '2025-11-16', 'how old the latest day is, and whether PortWatch has missed its weekly update', { age: o1.dataAgeDays, overdue: o1.overdue });
const d6 = await S.chokepointDetail('chokepoint6');
ok(d6.dates.length === 365 && d6.ma.total.at(-1) === 3 && d6.fetchedAt === atCp && d6.citation === S.CITATION && d6.vesselTypes.length === 5, 'one chokepoint’s year by vessel type, with its retrieval time');
const ce = await S.countryPorts('EGY');
ok(ce.name === 'Egypt' && ce.landlocked === false && ce.ports.length === 7 && ce.fetchedAt === atEgy && ce.citation === S.CITATION && ce.sourceIds.join() === 'imf-portwatch,imf-portwatch-disruptions' && /terminal’s own sums/.test(ce.method), 'a country’s ports with citation, sources and method');
const ca = await S.countryPorts('AUT');
ok(ca.ports.length === 0 && ca.landlocked === true && ca.name === 'Austria' && ca.sourceIds.join() === 'imf-portwatch', 'a landlocked country: no ports, said so');
const via = await R.overlaysData(['chokepoints']);
ok(via.overlays.chokepoints?.points.length === 9 && via.overlays.chokepoints.fetchedAt === atCp && !Object.keys(via.errors).length, 'the points are served through the map registry');
const vl = await R.registeredLayer('portcalls', {});
ok(vl?.values?.EGY?.value === -1.8, 'the country layer is served through the map registry');

console.log('Routes');
const api = express.Router();
S.registerShippingRoutes(api, { refresh: false });
const app = express(); app.use('/api', api);
const server = app.listen(0); await new Promise((r) => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
const get = (p: string) => new Promise<{ status: number; body: any }>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { try { resolve({ status: res.statusCode!, body: JSON.parse(t) }); } catch (e) { reject(e); } }); }).on('error', reject);
});
const r1 = await get('/api/shipping'); const r2 = await get('/api/shipping/chokepoint/chokepoint6'); const r3 = await get('/api/shipping/country/egy');
ok(r1.status === 200 && r1.body.latestDate === X.LATEST && r2.status === 200 && r2.body.dates.length === 365 && r3.status === 200 && r3.body.iso3 === 'EGY', 'GET /api/shipping, /chokepoint/:id and /country/:iso3 (any case) answer');
const bad = await Promise.all(['/api/shipping/chokepoint/nope', '/api/shipping/chokepoint/chokepoint99', '/api/shipping/country/EG', '/api/shipping/country/XXZ'].map(get));
ok(bad.map((r) => r.status).join() === '400,404,400,404' && bad.every((r) => typeof r.body.error === 'string' && r.body.error.length > 10), 'malformed ids are refused and unknown ones are not found, in a plain sentence', bad.map((r) => `${r.status} ${r.body.error}`));
server.close();

// ───────────────────────── The weekly refresh and the change feed ─────────────────────────
console.log('The refresh: alerts recorded once');
const earlier = '2026-11-15';
const weekBefore = { ...X.chokepointBundle(), latest: X.latestStats(earlier), days: [X.dayPage(X.chokepointDayRows(S.addDays(earlier, -S.FETCH_DAYS), earlier), false)] };
seed(S.KEYS.chokepoints, weekBefore, new Date(Date.now() - 50_000).toISOString()); Ca._test.forget(S.KEYS.chokepoints);
const run1 = await S.refreshShipping();
ok(run1.latestDate === earlier && run1.baseline === true && run1.recorded === 0 && run1.published === true, 'the first run records what is already there without alerting (Malacca’s fall in the week to 15 Nov), and tells open pages', run1);
seed(S.KEYS.chokepoints, X.chokepointBundle(), new Date(Date.now() - 40_000).toISOString()); Ca._test.forget(S.KEYS.chokepoints);
const run2 = await S.refreshShipping();
ok(run2.latestDate === X.LATEST && run2.baseline === false && run2.recorded === 1 && run2.published === true, 'a week later: one new alert (Bab el-Mandeb); Malacca’s, under the same key, is not repeated', run2);
const run3 = await S.refreshShipping();
ok(run3.recorded === 0 && run3.published === false, 'the same data again: nothing recorded, nobody told');
const stored = Ch.recentChanges({ kinds: ['shipping'] });
ok(stored.length === 1 && stored[0].key === 'shipping:fall30:chokepoint4:2026-W47' && stored[0].importance === 7 && stored[0].entityIds.length === 0 && stored[0].sourceId === 'imf-portwatch', 'the change feed holds the alert once', stored.map((c: any) => c.key));
Ch.recordChange(s15[0]); Ch.recordChange(s22[0]);
const grouped = Ch.recentChanges({ kinds: ['shipping'] }).filter((c: any) => c.grp === s15[0].grp);
ok(grouped.length === 1 && grouped[0].key === 'shipping:fall50:chokepoint1:2026-W46', 'in the change feed, the two steps of one fall show as the deeper one', grouped.map((c: any) => c.key));

// ───────────────────────── Stale copies and missing layers ─────────────────────────
console.log('Stale copies and missing layers');
// A layer that is gone: ArcGIS answers HTTP 200 with error 499. The page still shows the counts.
fs.rmSync(cacheFile(S.KEYS.disruptions)); Ca._test.forget(S.KEYS.disruptions);
globalThis.fetch = (async () => new Response(JSON.stringify(X.ARCGIS_ERRORS.missing), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
ok(await rejects(S.fetchDisruptions(), /portwatch_disruptions_database is missing or inaccessible/), 'fetching a missing layer fails, naming the layer');
const o2 = await S.shippingOverview();
ok(o2.chokepoints.length === 10 && /portwatch_disruptions_database is missing or inaccessible/.test(o2.disruptions.error), 'the overview still answers, and says the register is unavailable', o2.disruptions);
const h = Ca.providerHealth().find((p: any) => p.provider === 'portwatch');
ok(h && h.failures >= 1 && /portwatch_disruptions_database is missing/.test(h.lastError), 'the failure is recorded for the Data page', h);
globalThis.fetch = offline;
// A copy older than its lifetime and the grace period, with PortWatch not answering: served, marked stale.
const old = seed(S.KEYS.chokepoints, X.chokepointBundle(), new Date(Date.now() - 3 * 86400_000).toISOString()); Ca._test.forget(S.KEYS.chokepoints);
const o3 = await S.shippingOverview();
ok(o3.stale === true && o3.fetchedAt === old && o3.latestDate === X.LATEST, 'PortWatch not answering: the last copy, marked stale, with its own retrieval time', { stale: o3.stale, fetchedAt: o3.fetchedAt });
const ov3 = (await R.overlaysData(['chokepoints'])).overlays.chokepoints;
ok(ov3?.stale === true && ov3.fetchedAt === old, 'the map’s points are marked stale too');
const run4 = await S.refreshShipping();
ok(run4.stale === true && run4.recorded === 0, 'no alerts are raised from a stale copy', run4);

// ───────────────────────── The queries themselves, against a fake ArcGIS ─────────────────────────
// A stand-in for PortWatch's layers that answers from the synthetic rows and, like a layer whose record
// limit was lowered, sends at most PAGE_LIMIT rows a page whatever is asked. It checks what the module
// asks for: the layers, the date windows, the statistics, the paging.
console.log('The queries sent to PortWatch (a fake ArcGIS layer server)');
const PAGE_LIMIT = 1500;
let sent: URL[] = [];
const answer = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
const statsOf = (u: URL): { statisticType: string; onStatisticField: string; outStatisticFieldName: string }[] => JSON.parse(u.searchParams.get('outStatistics') || '[]');
const paged = (u: URL, rows: Record<string, unknown>[], page: (rows: Record<string, unknown>[], more: boolean) => unknown) => {
  const off = Number(u.searchParams.get('resultOffset') || 0); const n = Math.min(Number(u.searchParams.get('resultRecordCount') || PAGE_LIMIT), PAGE_LIMIT);
  const slice = rows.slice(off, off + n);
  return page(slice, off + slice.length < rows.length);
};
const whereOf = (u: URL) => u.searchParams.get('where') || '';
const layerOf = (u: URL) => u.pathname.split('/services/')[1]?.split('/')[0] || '';
const fakeArcgis = (async (input: unknown) => {
  const u = new URL(String(input)); sent.push(u);
  const layer = layerOf(u);
  if (!u.pathname.endsWith('/query')) return answer(layer === 'Daily_Chokepoints_Data' ? X.chokepointInfo() : layer === 'portwatch_disruptions_database' ? X.disruptionInfo() : X.ARCGIS_ERRORS.missing);
  const st = statsOf(u);
  if (layer === 'PortWatch_chokepoints_database') return answer(X.chokepointMeta());
  if (layer === 'Daily_Chokepoints_Data') {
    if (st.some((s) => s.statisticType === 'max')) return answer(X.latestStats(X.LATEST));
    if (st.some((s) => s.statisticType === 'avg')) return answer(X.baselineStats());
    return answer(paged(u, X.chokepointDayRows(), X.dayPage));
  }
  if (layer === 'portwatch_disruptions_database') return answer(X.disruptionEvents());
  if (layer === 'PortWatch_ports_database') {
    const iso = /ISO3 = '([A-Z]{3})'/.exec(whereOf(u))?.[1];
    if (iso) return answer(X.portsDb(iso));
    return answer(paged(u, X.PORT_ROWS.map(({ portid, portname, ISO3 }: any) => ({ portid, portname, ISO3 })), (rows, more) => X.envelope([], rows, more)));
  }
  if (layer === 'Daily_Ports_Data') {
    if (st.some((s) => s.statisticType === 'max')) return answer(X.latestStats(X.PORTS_LATEST));
    const which = whereOf(u).includes(`DATE '${X.PORTS_LATEST.slice(0, 4)}`) ? 'now' : 'before';
    const iso = /ISO3 = '([A-Z]{3})'/.exec(whereOf(u))?.[1];
    return answer(iso ? X.portAgg(iso, which) : X.countryAgg(which));
  }
  return answer(X.ARCGIS_ERRORS.missing);
}) as any;
globalThis.fetch = fakeArcgis;

const fetched = await S.fetchChokepoints();
const dayQueries = sent.filter((u) => layerOf(u) === 'Daily_Chokepoints_Data' && u.pathname.endsWith('/query') && !u.searchParams.get('outStatistics'));
const rowsTotal = X.chokepointDayRows().length;
ok(sent.length > 0 && sent.every((u) => u.origin === 'https://services9.arcgis.com' && u.pathname.startsWith('/weJ1QsnbMYJlCHdG/arcgis/rest/services/') && u.searchParams.get('f') === 'json'), 'every request goes to PortWatch’s ArcGIS layers, as JSON');
ok(dayQueries.length === Math.ceil(rowsTotal / PAGE_LIMIT) && dayQueries.map((u) => Number(u.searchParams.get('resultOffset'))).join() === Array.from({ length: dayQueries.length }, (_, i) => i * PAGE_LIMIT).join(), 'the daily counts come in pages that start after the rows actually returned (a lowered record limit still gives every row)', dayQueries.map((u) => u.searchParams.get('resultOffset')));
ok(dayQueries.every((u) => whereOf(u) === `date >= DATE '${S.addDays(X.LATEST, -S.FETCH_DAYS)}' AND date <= DATE '${X.LATEST}'` && u.searchParams.get('orderByFields') === 'date ASC,portid ASC' && ['date', 'portid', 'n_total', 'n_tanker', 'n_container', 'n_dry_bulk', 'n_general_cargo', 'n_roro'].every((f) => u.searchParams.get('outFields')!.split(',').includes(f))), 'the days asked for: from the latest date back over the span the figures need, in a stable order, with every vessel type', whereOf(dayQueries[0]));
const baseQ = sent.find((u) => statsOf(u).some((s) => s.statisticType === 'avg'))!;
ok(baseQ && whereOf(baseQ) === "date >= DATE '2025-01-01' AND date <= DATE '2025-12-31'" && baseQ.searchParams.get('groupByFieldsForStatistics') === 'portid' && statsOf(baseQ).some((s) => s.onStatisticField === 'n_total' && s.statisticType === 'avg') && statsOf(baseQ).some((s) => s.statisticType === 'count'), 'the 2025 baseline: the provider’s own averages per chokepoint, in one request', baseQ && whereOf(baseQ));
ok(JSON.stringify(S.buildChokepoints(fetched, events).chokepoints) === JSON.stringify(S.buildChokepoints(X.chokepointBundle(), events).chokepoints), 'the answers put together give the same figures as the stored copy');

sent = [];
const fc = await S.fetchCountry('EGY');
const aggs = sent.filter((u) => layerOf(u) === 'Daily_Ports_Data' && statsOf(u).some((s) => s.statisticType === 'sum'));
ok(aggs.length === 2 && whereOf(aggs[0]) === "ISO3 = 'EGY' AND date >= DATE '2026-10-24' AND date <= DATE '2026-11-20'" && whereOf(aggs[1]) === "ISO3 = 'EGY' AND date >= DATE '2025-10-24' AND date <= DATE '2025-11-20'" && aggs.every((u) => u.searchParams.get('groupByFieldsForStatistics') === 'portid'), 'a country’s ports: 28 days to the latest port date and the same days a year earlier, summed per port by the provider', aggs.map(whereOf));
ok(sent.some((u) => layerOf(u) === 'PortWatch_ports_database' && whereOf(u) === "ISO3 = 'EGY'"), 'and its ports from the port list');
ok(JSON.stringify(S.buildCountryPorts(fc, 'EGY', events)) === JSON.stringify(S.buildCountryPorts(X.countryBundle('EGY'), 'EGY', events)), 'the answers put together give the same ports and totals as the stored copy');
sent = [];
ok(await rejects(S.fetchCountry("EGY' OR '1'='1"), /three capital letters/) && !sent.length, 'a country code that is not three capital letters is refused before anything is sent');
sent = [];
const fcs = await S.fetchCountries();
const caggs = sent.filter((u) => statsOf(u).some((s) => s.statisticType === 'sum'));
ok(caggs.length === 2 && caggs.every((u) => u.searchParams.get('groupByFieldsForStatistics') === 'ISO3' && !/ISO3 =/.test(whereOf(u))) && S.portCallsLayer(fcs).values.EGY?.value === -1.8, 'the country layer: two requests, summed per country by the provider', caggs.map(whereOf));
sent = [];
const names = S.parsePortNames(await S.fetchPortNames());
ok(names.size === 7 && sent.every((u) => u.searchParams.get('outFields') === 'portid,portname,ISO3'), 'the port list for naming the register’s ports: ids, names and countries only');
const reg = await S.fetchDisruptions();
ok(S.parseDisruptions(reg).length === 6 && S.registerStatus(reg, S.parseDisruptions(reg)).lastEdited === new Date(X.REG_EDITED).toISOString(), 'the register and when it was last edited');
// A layer that says more rows follow but sends none, and one that never stops: failures, not loops.
globalThis.fetch = (async () => answer(X.envelope([], [], true))) as any;
ok(await rejects(S.fetchPortNames(), /said more rows follow but sent none/), 'a page that promises more rows and sends none is a failure');
globalThis.fetch = (async () => answer(X.envelope([], [{ portid: 'port1', portname: 'A', ISO3: 'AAA' }], true))) as any;
ok(await rejects(S.fetchPortNames(), /more rows than this query expects/), 'a layer that never stops sending pages is a failure after a few pages');
globalThis.fetch = (async (input: unknown) => (layerOf(new URL(String(input))) === 'PortWatch_chokepoints_database' ? answer(X.ARCGIS_ERRORS.missing) : fakeArcgis(input))) as any;
ok(await rejects(S.fetchChokepoints(), /PortWatch_chokepoints_database is missing or inaccessible/), 'the chokepoint list gone: the chokepoints fail, naming the layer');
globalThis.fetch = offline;

console.log(failures ? `\n${failures} check(s) failed` : '\nAll shipping checks passed');
process.exit(failures ? 1 : 0);
