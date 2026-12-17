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
// A fixed clock, the day after the newest made-up event in the checks (30 November 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');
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
ok(S.FETCH_DAYS === X.FETCH_DAYS && S.FETCH_DAYS === 7 * (S.ALERT_EPISODE_WEEKS - 1 + S.ALERT_EPISODE_WEEKS + S.ALERT_QUIET_WEEKS) + 367 + 6 && S.RULE_WEEKS === 31, 'the fixtures and the module fetch the same span of days: enough for 31 alert weeks, 27 of them with their same days a year earlier', [S.FETCH_DAYS, X.FETCH_DAYS, S.RULE_WEEKS]);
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
const view = S.buildChokepoints(X.chokepointBundle(), events, { reference: X.referenceCopy() });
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

// ───────────────────────── The fixed reference period ─────────────────────────
console.log('The fixed reference period: the same calendar days of 2022 and 2023');
ok(Sh.REFERENCE_LABEL === '2022–23' && Sh.REFERENCE_NAME === '2022–23, before the Red Sea and Hormuz disruptions' && Sh.REFERENCE.years.join() === '2022,2023' && S.KEYS.reference === 'portwatch:reference:2022-2023', 'one named period, and every label is built from it: “2022–23, before the Red Sea and Hormuz disruptions”');
const RC = X.referenceCopy();
const rw = (from: string, to: string, days: any = RC.byDay.chokepoint6) => S.referenceWindow(days, 2, from, to);
const wk = rw('2026-11-16', '2026-11-22');
ok(wk && wk.avg === 80 && wk.days === 14 && wk.calendarDays === 7 && wk.byType.tanker === 45 && wk.byType.roro === 2, 'a week against 2022–23: its 7 calendar days matched in both years, 14 counts averaged, in total and by vessel type', wk);
const leapWk = rw('2028-02-26', '2028-03-03');
ok(leapWk && leapWk.days === 12 && leapWk.calendarDays === 6 && leapWk.avg === 80, '29 February has no match in 2022 or 2023: it is left out, and the week’s other 6 calendar days (12 counts) are averaged', leapWk);
const yearEnd = rw('2026-12-28', '2027-01-03');
ok(yearEnd && yearEnd.days === 14 && yearEnd.calendarDays === 7 && yearEnd.avg === 80, 'across a year end, each calendar day is still matched in both years (28 to 31 December and 1 to 3 January of 2022 and of 2023)', yearEnd);
// Calendar days, not the ordinal day of the year: in a leap year 1 March is day 61, yet it matches 1 March.
const ordinal: Record<string, number[]> = {};
for (let d = '2023-01-01'; d <= '2023-12-31'; d = S.addDays(d, 1)) { const n = S.daysBetween('2023-01-01', d) + 1; ordinal[d.slice(5)] = [2, 2 * n, 0, 0, 0, 0, 0]; }
ok(rw('2027-03-01', '2027-03-07', ordinal)?.avg === 63 && rw('2028-03-01', '2028-03-07', ordinal)?.avg === 63, 'matched by calendar day: the week of 1 to 7 March reads the same days of 2022–23 (days 60 to 66 of those years) in a leap year as in any other', [rw('2027-03-01', '2027-03-07', ordinal)?.avg, rw('2028-03-01', '2028-03-07', ordinal)?.avg]);
ok(RC.byDay.chokepoint2['11-18'][0] === 1 && S.referenceWindow(RC.byDay.chokepoint2, 2, '2026-11-16', '2026-11-22') === null && S.referenceWindow(RC.byDay.chokepoint2, 2, '2026-11-19', '2026-11-25')?.avg === 30, 'a matched day missing in one of the years (Panama, 18 November 2022): every week with it has no 2022–23 level, never a guess; the other weeks have one');
ok(S.referenceWindow(undefined, 2, '2026-11-16', '2026-11-22') === null && S.referenceWindow(RC.byDay.chokepoint6, 0, '2026-11-16', '2026-11-22') === null, 'no reference counts held: no level');
ok(view.hasReference && hormuz.reference?.avg === 80 && hormuz.vsReferencePct === -96.3 && hormuz.referenceLevel === 'down50' && hormuz.reference.byType.tanker === 45 && hormuz.reference.days === 14, 'Hormuz: 3 ships a day against 80 in the same days of 2022–23 (−96%), down by half or more', hormuz.reference);
ok(suez.reference?.avg === 67 && suez.vsReferencePct === -40.3 && suez.referenceLevel === 'down15' && suez.changePct === 0 && suez.level === 'flat', 'Suez: within 15% of a year earlier, yet 40% below the same days of 2022–23 (67 a day then): a year earlier hides a fall the fixed period shows', { ref: suez.reference?.avg, pct: suez.vsReferencePct });
ok(panama.reference === null && panama.vsReferencePct === null && panama.referenceLevel === 'nocmp' && dover.referenceLevel === 'nocmp' && bos.referenceLevel === 'up15' && bos.vsReferencePct === 20, 'no 2022–23 level (a missing day) or no counts: no comparison; a rise is a rise', [panama.referenceLevel, dover.referenceLevel, bos.referenceLevel]);
ok(bering.referenceFew === true && suez.referenceFew === false, 'a tiny chokepoint is marked as having few ships in 2022–23 too');
ok(view.referenceCounts.down50 === 2 && view.referenceCounts.down15 === 4 && view.referenceCounts.flat === 1 && view.referenceCounts.up15 === 1 && view.referenceCounts.nocmp === 2 && view.chokepoints.every((c: any) => (c.week.avg == null || !c.reference ? c.referenceLevel === 'nocmp' : c.referenceLevel === Sh.levelFor(c.vsReferencePct))), 'chokepoints counted by their level against 2022–23, each judged on the change it publishes', view.referenceCounts);

console.log('“Below its 2022–23 level since”');
ok(hormuz.belowSince?.from === '2026-03-02' && hormuz.belowSince.known === true, 'Hormuz: since 2 March 2026. On 1 March its 7-day average was 69 a day (six days at 80, one at 3), −14% as written, not yet 15% below; on 2 March 58 a day, −28%', hormuz.belowSince);
ok(cp('chokepoint4').belowSince?.from === '2026-11-18' && cp('chokepoint5').belowSince?.from === '2026-11-11', 'Bab el-Mandeb since 18 November and Malacca since 11 November: the third day of each fall is the first whose 7-day average is 15% or more below', [cp('chokepoint4').belowSince, cp('chokepoint5').belowSince]);
ok(bos.belowSince === null && cp('chokepoint10').belowSince === null && dover.belowSince === null, 'nothing when the last 7 days are not 15% or more below (or not counted)');
const suezC = view.computed.find((c: any) => c.id === 'chokepoint1');
ok(suez.belowSince?.known === false && suez.belowSince.from === S.addDays(view.start, 6) && suezC.needsHistory === true && !view.computed.find((c: any) => c.id === 'chokepoint6').needsHistory, 'Suez has been below since before the counts held: said as “since before” their first full week, and the job is told to read its older totals', suez.belowSince);
ok(S.belowText(suez) === `15% or more below its 2022–23 level since before ${S.fmtDay(S.addDays(view.start, 6))}` && S.belowText(hormuz) === '15% or more below its 2022–23 level since 2 Mar 2026' && !S.belowText(bos), 'in words', [S.belowText(suez), S.belowText(hormuz)]);
const hFrom = S.historyFrom(); const hTo = S.addDays(view.start, 35);
const histOf = (from: string, to: string) => { const t: (number | null)[] = new Array(S.daysBetween(from, to) + 1).fill(null); for (const r of X.historyRows(['chokepoint1'], from, to)) t[S.daysBetween(from, r.date)] = r.n_total; return { edited: null, from, to, ids: ['chokepoint1'], totals: { chokepoint1: t } }; };
const withHist = S.buildChokepoints(X.chokepointBundle(), events, { reference: RC, history: histOf(hFrom, hTo) });
const suezH = withHist.chokepoints.find((c: any) => c.id === 'chokepoint1');
ok(hFrom === '2022-12-25' && suezH.belowSince?.from === '2024-01-03' && suezH.belowSince.known === true && withHist.computed.find((c: any) => c.id === 'chokepoint1').needsHistory === true, 'with its older totals (still needed, so the job keeps them current) (from a week before 2023, since a fall still going on cannot cover the same days of both 2022 and 2023): Suez since 3 January 2024. On 2 January its 7-day average was 59 a day against 67 (−11.5%), on 3 January 55 (−17%)', suezH.belowSince);
const gapHist = S.buildChokepoints(X.chokepointBundle(), events, { reference: RC, history: histOf(hFrom, S.addDays(view.start, -10)) });
ok(gapHist.chokepoints.find((c: any) => c.id === 'chokepoint1').belowSince?.known === false, 'older totals that stop short of the counts held are not used (no gap is bridged by a guess)');
// A copy of the counts made for fewer days (485, as before this version) starts later than the span the
// module asks for now: the days before it are not held, which is not a gap in PortWatch's counts.
const shortFrom = S.addDays(X.LATEST, -485);
const shortBundle = { ...X.chokepointBundle(), days: [X.dayPage(X.chokepointDayRows(shortFrom, X.LATEST), false)] };
const shortView = S.buildChokepoints(shortBundle, events, { reference: RC });
const shortSuez = shortView.chokepoints.find((c: any) => c.id === 'chokepoint1');
ok(shortView.heldFrom === shortFrom && view.heldFrom === view.start && shortSuez.belowSince?.known === false && shortSuez.belowSince.from === S.addDays(shortFrom, 6) && shortView.computed.find((c: any) => c.id === 'chokepoint1').needsHistory === true,
  'a copy of the counts that starts later than asked (made for 485 days): Suez is “since before” its first full week, never “since” the day after the days not held, and the job is told to read its older totals', { heldFrom: shortView.heldFrom, since: shortSuez.belowSince });
ok(shortView.chokepoints.find((c: any) => c.id === 'chokepoint6').belowSince?.from === '2026-03-02' && shortView.chokepoints.find((c: any) => c.id === 'chokepoint6').belowSince.known === true, 'a run that began inside the shorter copy keeps its date (Hormuz, 2 March 2026)');
const shortHist = S.buildChokepoints(shortBundle, events, { reference: RC, history: histOf(hFrom, S.addDays(shortFrom, 35)) });
ok(shortHist.chokepoints.find((c: any) => c.id === 'chokepoint1').belowSince?.from === '2024-01-03' && shortHist.chokepoints.find((c: any) => c.id === 'chokepoint1').belowSince.known === true
  && S.buildChokepoints(shortBundle, events, { reference: RC, history: histOf(hFrom, hTo) }).chokepoints.find((c: any) => c.id === 'chokepoint1').belowSince?.known === false,
  'older totals that reach the first day held join it (Suez since 3 January 2024); ones that stop at the span asked for leave a gap before that day, and are not used', shortHist.chokepoints.find((c: any) => c.id === 'chokepoint1').belowSince);
// The rule on short series: the first day of the current run, judged on the change as written.
const d20 = Array.from({ length: 20 }, (_, i) => S.addDays('2026-01-01', i));
const t20: (number | null)[] = d20.map((_, i) => (i < 10 ? 10 : 8));
const at10 = () => 10;
ok(S.belowSince(t20, d20, at10)?.from === d20[15] && S.belowSince(t20, d20, at10)?.known === true, 'ten days at 10 a day, then 8: the run starts on day 15 (7-day average 8.3, −17%), not day 14 (8.6, −14.3%, written −14%)', S.belowSince(t20, d20, at10));
const gapAt = (i: number) => { const t = [...t20]; t[i] = null; return S.belowSince(t, d20, at10); };
ok(gapAt(17) === null && gapAt(10)?.from === d20[17], 'a day without a count ends the run: in the last 7 days nothing is shown; earlier, the run starts after it', [gapAt(17), gapAt(10)]);
const flat7 = (v: number) => S.belowSince(new Array(7).fill(v), d20.slice(0, 7), () => 100, 0);
ok(flat7(85.55)?.from === d20[6] && flat7(85.56) === null, 'judged as written, like the colours: −14.45% is published as −14.5% and written −15% (below); −14.44% is written −14% (not)', [flat7(85.55), flat7(85.56)]);
ok(flat7(85.55)?.known === false && S.belowSince(new Array(8).fill(50), d20.slice(0, 8), () => 100, 0)?.known === false, 'a run that reaches the first day held is “since before” that day');

// ───────────────────────── The map ─────────────────────────
console.log('The map: points and the country layer');
const ov = S.overlayFrom(view, '2026-11-24T10:00:00.000Z', false, 'year');
ok(ov.id === 'chokepoints-yoy' && ov.points.length === 9, 'one point per chokepoint with a position (nine of ten); with the switch on a year earlier, the overlay chokepoints-yoy', ov.points.length);
ok(ov.categories.map((c: any) => c.key).join() === 'down50,down15,flat,up15,nocmp' && /Down by half or more/.test(ov.categories[0].label) && /No comparison/.test(ov.categories[4].label), 'levels from the largest fall to no comparison, in words', ov.categories);
ok(ov.points.map((p: any) => p.id).join() === 'chokepoint6,chokepoint26,chokepoint5,chokepoint7,chokepoint4,chokepoint1,chokepoint3,chokepoint2,chokepoint9', 'largest falls first, then by traffic', ov.points.map((p: any) => p.id));
const hp = ov.points[0];
ok(hp.label === 'Strait of Hormuz · 3.0 ships a day (7-day average), −96% on a year earlier', 'the label: name, ships a day and the change', hp.label);
ok(hp.level === 'down50' && hp.size === 3 && ov.sizeScale === 'sqrt' && /ships a day/.test(ov.sizeLabel) && hp.when === X.LATEST, 'size = ships a day (square-root scale); the latest date', hp);
ok(/^Week to 22 Nov 2026 · tankers 1\.0, containers 0\.0, dry bulk 1\.0, general cargo 1\.0, ro-ro 0\.0 a day · a year earlier 80 a day · 2022–23 \(the same days\) 80 a day; 15% or more below its 2022–23 level since 2 Mar 2026 · PortWatch disruption register: TEST-STRAIT-26 \(red alert, from 1 Mar 2026, no end date\)$/.test(hp.detail), 'the detail: vessel types, a year earlier, then 2022–23 and since when it is below it, and the register’s own event', hp.detail);
ok(!/TEST-CANAL-23/.test(ov.points.find((p: any) => p.id === 'chokepoint2').detail), 'an event that ended more than a year before is not quoted');
ok(/few ships either way swing the percentage/.test(ov.points.find((p: any) => p.id === 'chokepoint26').detail), 'a tiny chokepoint says that its percentage swings');
ok(ov.points.find((p: any) => p.id === 'chokepoint9').label === 'Dover Strait · no counts for the 7 days to 22 Nov 2026' && ov.points.find((p: any) => p.id === 'chokepoint9').size === undefined, 'no counts: said in words, smallest dot');
ok(ov.points.find((p: any) => p.id === 'chokepoint2').label === 'Panama Canal · 30 ships a day (7-day average), no comparison with a year earlier', 'no year-earlier counts: said in words');
ok(ov.points.every((p: any) => p.sourceId === 'imf-portwatch' && /^https:\/\/portwatch\.imf\.org\//.test(p.url)) && ov.sourceIds.join() === 'imf-portwatch', 'every point names its source and links to PortWatch’s own page');
ok(/^Colours compare the last 7 days with the same days a year earlier\. 9 chokepoints tracked by IMF PortWatch \(1 more without a position on the map\), week to 22 Nov 2026; 2 down by half or more; 3 down 15–50%\./.test(ov.note) && ov.note.includes(S.CITATION) && ov.note.includes(S.DISRUPTION_CITATION), 'the note says what the colours compare with, counts what is shown and what is left off, and carries both citations', ov.note);
ok(ov.fetchedAt === '2026-11-24T10:00:00.000Z' && ov.stale === false, 'retrieval time and staleness pass through');
console.log('The map: colours against 2022–23 by default, a year earlier on the switch');
const ovr = S.overlayFrom(view, '2026-11-24T10:00:00.000Z', false);
ok(ovr.id === 'chokepoints' && S.OVERLAY_IDS.reference === 'chokepoints' && S.OVERLAY_IDS.year === 'chokepoints-yoy' && R.overlayIds().includes('chokepoints') && R.overlayIds().includes('chokepoints-yoy'), 'two overlays, one per comparison: chokepoints (2022–23, the default) and chokepoints-yoy (a year earlier)');
ok(ovr.label === 'Shipping chokepoints: ships a day against 2022–23' && ov.label === 'Shipping chokepoints: ships a day against a year earlier' && ovr.categories[0].label === 'Down by half or more on 2022–23' && ovr.categories[2].label === 'Within 15% of 2022–23' && ov.categories[0].label === 'Down by half or more on a year earlier'
  && /^Colours compare the last 7 days with the same days of 2022–23, before the Red Sea and Hormuz disruptions\./.test(ovr.note), 'the legend says which comparison the colours use: its title, its levels and its note name 2022–23 and why that period', [ovr.label, ovr.note.slice(0, 110)]);
const lvl = (o: any, id: string) => o.points.find((p: any) => p.id === id)?.level;
ok(lvl(ovr, 'chokepoint1') === 'down15' && lvl(ov, 'chokepoint1') === 'flat' && lvl(ovr, 'chokepoint2') === 'nocmp' && ovr.points.every((p: any) => p.level === view.chokepoints.find((c: any) => c.id === p.id).referenceLevel) && ov.points.every((p: any) => p.level === view.chokepoints.find((c: any) => c.id === p.id).level), 'Suez is orange against 2022–23 (−40%) and grey against a year earlier (0%): every dot takes its level from the comparison its overlay names');
const hr = ovr.points.find((p: any) => p.id === 'chokepoint6');
ok(hr.label === 'Strait of Hormuz · 3.0 ships a day (7-day average), −96% on 2022–23' && /^Week to 22 Nov 2026 · tankers 1\.0, containers 0\.0, dry bulk 1\.0, general cargo 1\.0, ro-ro 0\.0 a day · 2022–23 \(the same days\) 80 a day; 15% or more below its 2022–23 level since 2 Mar 2026 · a year earlier 80 a day · PortWatch disruption register/.test(hr.detail), 'the map point: its change on 2022–23, then the 2022–23 level and since when it has been below it, then a year earlier', [hr.label, hr.detail]);
ok(ovr.points.map((p: any) => p.id).join() === 'chokepoint6,chokepoint26,chokepoint5,chokepoint7,chokepoint1,chokepoint4,chokepoint3,chokepoint2,chokepoint9', 'largest falls against 2022–23 first, then by traffic', ovr.points.map((p: any) => p.id));
const noRefView = S.buildChokepoints(X.chokepointBundle(), events);
const noRef = S.overlayFrom(noRefView, undefined, false);
ok(!noRefView.hasReference && noRef.points.every((p: any) => p.level === 'nocmp') && /PortWatch’s 2022–23 counts are not held yet, so no chokepoint is compared with them: the shipping job reads them at its next run\./.test(noRef.note) && S.overlayFrom(noRefView, undefined, false, 'year').points.some((p: any) => p.level === 'down50'), 'with no 2022–23 counts held, every dot of the default overlay is “no comparison” and its note says why; the year-earlier overlay is unaffected', noRef.note);
const yoyDef = O.overlayDef('chokepoints-yoy'); const refDef = O.overlayDef('chokepoints');
const listed = O.OVERLAYS.filter((o: any) => !o.variantOf).map((o: any) => o.id);
ok(yoyDef?.variantOf === 'chokepoints' && O.overlayVariants('chokepoints').map((o: any) => o.id).join() === 'chokepoints,chokepoints-yoy' && O.overlayVariants('chokepoints-yoy').map((o: any) => o.switchLabel).join() === '2022–23,a year earlier' && listed.includes('chokepoints') && !listed.includes('chokepoints-yoy'), 'the map’s panel lists the chokepoints once, and their legend switches between “2022–23” and “a year earlier”');
ok(Sh.LEVELS.every((l: any) => JSON.stringify(yoyDef.colors[l.key]) === JSON.stringify(refDef.colors[l.key])) && /same days of 2022–23/.test(refDef.hint) && /a year earlier/.test(refDef.hint) && O.overlayByWords('shipping')?.id === 'chokepoints', 'both comparisons use the same colours; the panel’s hint names 2022–23 as the default; MAP shipping still opens the default', refDef.hint);
const mapSrc = fs.readFileSync('src/pages/MapPage.tsx', 'utf8'); const panelSrc = fs.readFileSync('src/map/LayerPanel.tsx', 'utf8');
ok(/overlayVariants\(id\)/.test(mapSrc) && /aria-label="Colours compare with"/.test(mapSrc) && /aria-pressed=\{o\.id === id\}/.test(mapSrc) && /onSwitch=\{\(to\) =>/.test(mapSrc) && /!o\.variantOf && pointMatches\(o\)/.test(panelSrc) && /isOn\(o\.id\)/.test(panelSrc), 'the map page draws the switch (a pressed button, not only a colour) and the panel treats a variant as its main overlay');
// Keyboard: the switch remounts its legend (keyed by overlay), and a sort heading must not remount at all,
// or Enter leaves the focus on the page's body (checked in a browser; these keep the fixes in place).
const shipSrc = fs.readFileSync('src/pages/ShippingPage.tsx', 'utf8');
ok(/switchedTo = \{ id: o\.id, at: Date\.now\(\) \}; onSwitch\(o\.id\)/.test(mapSrc) && /ref=\{\(el\) => \{ if \(el && o\.id === id && switchedTo\?\.id === id[^}]*el\.focus\(\)/.test(mapSrc)
  && /^function SortHead\(/m.test(shipSrc) && !/const SortHead =/.test(shipSrc), 'keyboard focus survives: the legend’s new switch takes it back, and the table’s sort headings are a component of their own, not one made anew at each render');
ok(/const known = ids\.filter\(\(id\) => overlayDef\(id\)\)\.filter\(\(id, i, a\) => !a\.slice\(i \+ 1\)\.some\(\(k\) => sib\(k, id\)\)\)/.test(mapSrc) && /points: \[\.\.\.new Set\(onPoints\.map\(\(x\) => \(x === oid \? to : x\)\)\)\]/.test(mapSrc),
  'one comparison at a time also from an address: /?points=chokepoints,chokepoints-yoy keeps the last one named (checked in a browser), and a switch never leaves the same overlay twice');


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
ok(bab.title === 'Bab el-Mandeb Strait: ships a day down 40% on a year earlier' && bab.kind === 'shipping' && bab.importance === 7 && bab.at === '2026-11-22T12:00:00Z' && bab.magnitude === 40, 'importance 7, the chokepoint named in the title', bab);
ok(bab.entityIds.join() === 'country:YEM,country:ERI,country:DJI' && /Countries on its shores, as the terminal reckons them from PortWatch’s position and Natural Earth borders: Yemen, Eritrea, Djibouti\./.test(bab.detail), 'PortWatch names no country: the countries on its shores (Yemen, Eritrea, Djibouti) are worked out from its position, so the alert reaches those who follow them, and the detail says how', bab.entityIds);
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

// ───────────── The second rule: a sudden drop where a year earlier is no guide ─────────────
console.log('Alerts: a fresh collapse a year earlier cannot show (the second rule), and one alert per event');
const withRef = { reference: X.referenceCopy() };
// Hormuz in 2027, made up: back to 40 ships a day from January, while the same weeks of 2026 were
// collapsed at 3 a day, then a fresh collapse to 4 a day from Monday 12 April 2027.
const reshapeCp = (id: string, fn: (d: string) => number | null) => (latest: string) => {
  const rows = X.chokepointDayRows(S.addDays(latest, -S.FETCH_DAYS), latest).map((r: any) => (r.portid === id && typeof r.date === 'string' && fn(r.date) != null ? { ...r, n_total: fn(r.date) } : r));
  return { ...X.chokepointBundle(), latest: X.latestStats(latest), days: [X.dayPage(rows, false)] };
};
const relapse = reshapeCp('chokepoint6', (d) => (d >= '2027-04-12' ? 4 : d >= '2027-01-01' ? 40 : null));
const hz = (latest: string, o: any = {}, extra: any = withRef) => S.fallChanges(S.buildChokepoints(relapse(latest), [], extra), o).filter((c: any) => c.key.includes(':chokepoint6:'));
const r18 = hz('2027-04-18');
ok(r18.map((c: any) => c.key).join() === 'shipping:drop50:chokepoint6:2027-W15', 'a fresh collapse after a partial recovery, the same weeks a year earlier already collapsed: the year-earlier rule sees +33%, the second rule reports a drop, down by half in its first week, once', r18.map((c: any) => c.key));
ok(r18[0]?.title === 'Strait of Hormuz: ships a day down 90% on the four weeks before the drop' && r18[0].grp === 'shipping:fall:chokepoint6:2027-W15' && r18[0].importance === 7 && r18[0].magnitude === 90 && r18[0].at === '2027-04-18T12:00:00Z' && r18[0].sourceId === 'imf-portwatch' && r18[0].quality === 'estimate'
  && /^4\.0 ships a day in the week to 18 Apr 2027 \(7-day average\), against 40 a day in the four weeks before the drop \(15 Mar 2027 to 11 Apr 2027\)\. A year earlier is no guide here, as traffic was already well below its 2022–23 level: the four weeks before the drop had 40 a day against 80 in the same days of 2022–23, and the same days a year earlier had 3\.0 a day against 80 in 2022–23\. The same days a year earlier: 3\.0 a day \(\+33%\)\./.test(r18[0].detail)
  && [...r18[0].entityIds].sort().join() === 'country:ARE,country:IRN,country:OMN' && r18[0].detail.includes(S.CITATION), 'it names what the drop is measured against, why a year earlier is no guide, and the year-earlier figure; filed under the countries on the strait’s shores, in the same group as the year-earlier rule’s alerts', r18[0]);
ok(!hz('2027-04-18', {}, {}).length, 'without the 2022–23 counts the second rule stays silent');
const keys27 = new Set<string>();
for (const d of ['2027-04-18', '2027-04-19', '2027-04-21', '2027-04-24', '2027-04-25', '2027-05-02', '2027-06-13']) for (const c of hz(d)) keys27.add(c.key);
ok([...keys27].join() === 'shipping:drop50:chokepoint6:2027-W15', 'one key whatever weekday PortWatch’s latest day is (Sunday, Monday, Wednesday, Saturday), and later weeks of the same collapse add none', [...keys27]);
const late27 = hz('2027-05-09', { lookback: 5, lateSince: Date.parse('2027-04-10T00:00:00Z') });
ok(late27.length === 1 && late27[0].key === 'shipping:drop50:chokepoint6:2027-W15' && late27[0].importance === 6 && /Found after the terminal was not running, since 2027-04-10 00:00 UTC\./.test(late27[0].detail), 'after three weeks off, the next run finds the drop under the same key, marked as found late, one point lower', late27[0]);
ok(!hz('2027-05-09').length, 'with the usual two-week lookback (the terminal was running), a drop reached three weeks ago is not offered again');
// A fall in the week across a New Year: its same days a year earlier span two years, so they are named by their dates.
const newYear = S.fallChanges(S.buildChokepoints(reshapeCp('chokepoint4', (d) => (d >= '2026-12-28' ? 20 : null))('2027-01-03'), [], withRef)).filter((c: any) => c.key.includes(':chokepoint4:'));
ok(newYear.length === 1 && newYear[0].key === `shipping:fall50:chokepoint4:${S.isoWeek('2027-01-03')}` && /^20 ships a day in the week to 3 Jan 2027 \(7-day average\), against 40 in the same days a year earlier \(28 Dec 2025 to 3 Jan 2026\)\./.test(newYear[0].detail),
  'a week across a New Year is compared with the same days a year earlier, named by their dates (28 Dec 2025 to 3 Jan 2026), not as “the same days of 2026”', newYear[0]?.detail);
// The second rule only where a year earlier is no guide: the Cape of Good Hope drops 30% in a week (67
// a day against 96), but it was at its 2022–23 level then and a year earlier.
const capeW = view.computed.find((c: any) => c.id === 'chokepoint7').weeks;
ok(S.levelBefore(capeW, 2) === 96.25 && S.pctChange(capeW[2].avg, S.levelBefore(capeW, 2)) <= -30 && S.noGuide(capeW, 2) === null && S.dropEpisodeAt(capeW, 2) === null && S.dropEpisodeAt(capeW.map((w: any) => ({ ...w, ref: 200 })), 2)?.began === 2, 'a drop of 30% at a chokepoint at its normal level is the year-earlier rule’s business: the second rule stays silent there in the week it happens (it would speak if 2022–23 had been twice as busy)', { level: S.levelBefore(capeW, 2), week: capeW[2].avg });
// Both rules see Suez (already 40% below 2022–23) collapse in the same week: the year-earlier rule reports it.
const tie = S.buildChokepoints(sharp('2026-11-22'), [], withRef);
const tw = tie.computed.find((c: any) => c.id === 'chokepoint1').weeks;
ok(S.yearEpisodeAt(tw, 0)?.began === 0 && S.dropEpisodeAt(tw, 0)?.began === 0 && S.fallOwner(tw)?.rule === 'fall' && S.fallChanges(tie).filter((c: any) => c.key.includes(':chokepoint1:')).map((c: any) => c.key).join() === 'shipping:fall50:chokepoint1:2026-W47', 'both rules see a fall begin in the same week: the year-earlier rule reports it, and only it', S.fallChanges(tie).map((c: any) => c.key));
// Ownership both ways, on made-up weeks (latest first): as the weeks go by, the keys each run offers.
// Week i (oldest first) ends on Sunday 3 January 2027 + 7 × i days; each snapshot is the view when week n − 1 was the latest.
const mkW = (rows: [number, number, number][]) => rows.map(([avg, before, ref], i) => ({ to: S.addDays('2027-01-03', 7 * i), avg, before, pct: S.pctChange(avg, before), ref })).reverse();
const wkOf = (i: number) => S.isoWeek(S.addDays('2027-01-03', 7 * i));
const offered = (rows: [number, number, number][]) => {
  const keys = new Set<string>();
  for (let n = 20; n <= rows.length; n++) {
    const W = mkW(rows.slice(0, n));
    for (const c of S.fallChanges({ computed: [{ id: 'chokepoint99', name: 'Test Strait', url: 'https://portwatch.imf.org/', events: [], weeks: W }], referenceDays: new Map(), referenceYears: 2 } as any)) keys.add(c.key);
  }
  return [...keys];
};
const calm = (n: number, avg: number, before: number, ref = 80): [number, number, number][] => Array.from({ length: n }, () => [avg, before, ref]);
// The drop comes first (the same weeks a year earlier were low), then the year earlier recovers and the
// year-earlier rule would see a fall begin three weeks later while the drop is still going on.
const dropFirst: [number, number, number][] = [...calm(24, 40, 10), [20, 10, 80], [20, 10, 80], [20, 12, 80], [20, 40, 80], [20, 40, 80], [20, 40, 80]];
const dfW = mkW(dropFirst);
ok(S.yearEpisodeAt(dfW, 0)?.began === 2 && S.dropEpisodeAt(dfW, 0)?.began === 5 && S.fallOwner(dfW)?.rule === 'drop', 'a drop that began first owns the event: the year-earlier fall that begins while it is followed is not reported', { year: S.yearEpisodeAt(dfW, 0), drop: S.dropEpisodeAt(dfW, 0) });
ok(offered(dropFirst).join() === `shipping:drop50:chokepoint99:${wkOf(24)}`, 'week by week: one alert (the drop, by half in its first week), never a second from the year-earlier rule', offered(dropFirst));
// The year-earlier rule sees a fall first (the year earlier was busier); the traffic then halves in a week:
// the drop belongs to that fall, whose deeper step the year-earlier rule reports.
const yearFirst: [number, number, number][] = [...calm(24, 40, 40), [40, 60, 80], [40, 60, 80], [20, 60, 80], [20, 60, 80]];
const yfW = mkW(yearFirst);
ok(S.yearEpisodeAt(yfW, 0)?.began === 3 && S.dropEpisodeAt(yfW, 0)?.began === 1 && S.fallOwner(yfW)?.rule === 'fall', 'a year-earlier fall that began first owns the event; a drop inside it is not reported', { year: S.yearEpisodeAt(yfW, 0), drop: S.dropEpisodeAt(yfW, 0) });
ok(offered(yearFirst).join() === `shipping:fall30:chokepoint99:${wkOf(24)},shipping:fall50:chokepoint99:${wkOf(24)}`, 'week by week: the fall when it begins, then its deeper step (fall50 kept), and nothing from the second rule', offered(yearFirst));
// A second drop inside a drop that is still followed deepens it; it is not a new event.
const twoStep: [number, number, number][] = [...calm(24, 40, 10), [26, 10, 80], [26, 10, 80], [26, 10, 80], [26, 10, 80], [26, 10, 80], [15, 10, 80]];
ok(offered(twoStep).join() === `shipping:drop30:chokepoint99:${wkOf(24)},shipping:drop50:chokepoint99:${wkOf(24)}` && S.dropEpisodeAt(mkW(twoStep), 0)?.began === 5 && S.dropEpisodeAt(mkW(twoStep), 0)?.level === 40, 'a second fall inside a drop still followed is its deeper step (half of the level before the first), not a new event', offered(twoStep));
// Too few ships before the drop: none.
ok(!offered([...calm(24, 4, 1, 20), [1, 1, 20]]).length, 'under 5 ships a day in the four weeks before: no drop is reported');
// Alert rules: a reader who follows a country on the shores, or shipping disruptions, hears the drop.
const A = await imp('server/alerts.ts');
let ruleN = 0; const ruleOf = (config: any) => ({ id: `r-ship-${++ruleN}`, userId: 'u1', name: 'x', enabled: true, createdAt: '', updatedAt: '', config });
ok(A.matches(ruleOf({ entities: ['country:IRN'] }), r18[0]) && A.matches(ruleOf({ kinds: ['shipping'], anyOfKinds: true }), r18[0]) && A.matches(ruleOf({ entities: ['country:OMN'] }), late27[0]) && !A.matches(ruleOf({ entities: ['country:EGY'] }), r18[0]) && !A.matches(ruleOf({ entities: ['country:IRN'], kinds: ['news'] }), r18[0]),
  'at the default importance (5 and up) a rule that follows Iran or Oman hears the drop, also when found late (6); so does a rule for shipping disruptions; not one for Egypt or for news only');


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
ok(S.PORTCALLS_ON_VIEW?.id === S.KEYS.countries && S.PORTCALLS_ON_VIEW.sourceIds.join() === 'imf-portwatch' && /port-calls layer is shown/.test(S.PORTCALLS_ON_VIEW.why) && /^registerOnView\(PORTCALLS_ON_VIEW\);/m.test(fs.readFileSync('server/index.ts', 'utf8')),
  'the map’s port-calls layer is declared as read on view (every country’s port calls), and the server registers it, so the Data page lists it with its reason', S.PORTCALLS_ON_VIEW);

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
await Ca._test.forget(S.KEYS.chokepoints); seed(S.KEYS.chokepoints, weekBefore, new Date(Date.now() - 50_000).toISOString());
const run1 = await S.refreshShipping();
ok(run1.latestDate === earlier && run1.baseline === true && run1.recorded === 0 && run1.published === true, 'the first run records what is already there without alerting (Malacca’s fall in the week to 15 Nov), and tells open pages', run1);
await Ca._test.forget(S.KEYS.chokepoints); seed(S.KEYS.chokepoints, X.chokepointBundle(), new Date(Date.now() - 40_000).toISOString());
const run2 = await S.refreshShipping();
ok(run2.latestDate === X.LATEST && run2.baseline === false && run2.recorded === 1 && run2.published === true, 'a week later: one new alert (Bab el-Mandeb); Malacca’s, under the same key, is not repeated', run2);
const run3 = await S.refreshShipping();
ok(run3.recorded === 0 && run3.published === false, 'the same data again: nothing recorded, nobody told');
const stored = Ch.recentChanges({ kinds: ['shipping'] });
ok(stored.length === 1 && stored[0].key === 'shipping:fall30:chokepoint4:2026-W47' && stored[0].importance === 7 && [...stored[0].entityIds].sort().join() === 'country:DJI,country:ERI,country:YEM' && stored[0].sourceId === 'imf-portwatch', 'the change feed holds the alert once, filed under the countries on the strait’s shores', stored.map((c: any) => [c.key, c.entityIds]));
Ch.recordChange(s15[0]); Ch.recordChange(s22[0]);
const grouped = Ch.recentChanges({ kinds: ['shipping'] }).filter((c: any) => c.grp === s15[0].grp);
ok(grouped.length === 1 && grouped[0].key === 'shipping:fall50:chokepoint1:2026-W46', 'in the change feed, the two steps of one fall show as the deeper one', grouped.map((c: any) => c.key));

// ───────────────────────── Stale copies and missing layers ─────────────────────────
console.log('Stale copies and missing layers');
// A layer that is gone: ArcGIS answers HTTP 200 with error 499. The page still shows the counts.
await Ca._test.forget(S.KEYS.disruptions); fs.rmSync(cacheFile(S.KEYS.disruptions));
globalThis.fetch = (async () => new Response(JSON.stringify(X.ARCGIS_ERRORS.missing), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
ok(await rejects(S.fetchDisruptions(), /portwatch_disruptions_database is missing or inaccessible/), 'fetching a missing layer fails, naming the layer');
const o2 = await S.shippingOverview();
ok(o2.chokepoints.length === 10 && /portwatch_disruptions_database is missing or inaccessible/.test(o2.disruptions.error), 'the overview still answers, and says the register is unavailable', o2.disruptions);
const h = Ca.providerHealth().find((p: any) => p.provider === 'portwatch');
ok(h && h.failures >= 1 && /portwatch_disruptions_database is missing/.test(h.lastError), 'the failure is recorded for the Data page', h);
globalThis.fetch = offline;
// A copy older than its lifetime and the grace period, with PortWatch not answering: served, marked stale.
await Ca._test.forget(S.KEYS.chokepoints); const old = seed(S.KEYS.chokepoints, X.chokepointBundle(), new Date(Date.now() - 3 * 86400_000).toISOString());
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
// The reference queries (sums over 2022 and 2023, by chokepoint, or by chokepoint and calendar day in each
// half of the year) and the older totals (some chokepoints, from a day to a day), answered from the
// synthetic rows; `refChange` revises a day, `refRefused` refuses them, `refShort` cuts the second half short.
let refChange: ((portid: string, date: string, s: any) => any) | undefined; let refRefused = false; let refShort = false;
const refAnswer = (u: URL): unknown => {
  const w = whereOf(u);
  if (statsOf(u).some((x) => x.statisticType === 'sum')) {
    if (refRefused) return X.ARCGIS_ERRORS.badUrl;
    const half = / AND month <= 6$/.test(w) ? 'h1' : / AND month >= 7$/.test(w) ? 'h2' : undefined;
    const j: any = X.referenceStats(half, refChange);
    if (refShort && half === 'h2') j.features = j.features.slice(0, 200);
    return j;
  }
  const h = /^portid IN \(([^)]*)\) AND date >= DATE '(\d{4}-\d{2}-\d{2})' AND date <= DATE '(\d{4}-\d{2}-\d{2})'$/.exec(w);
  if (h) return paged(u, X.historyRows(h[1].split(',').map((x) => x.trim().replace(/'/g, '')), h[2], h[3]), (rows, more) => X.envelope([], rows, more));
  return null;
};
const isRefQuery = (u: URL) => statsOf(u).some((x) => x.statisticType === 'sum') && layerOf(u) === 'Daily_Chokepoints_Data';
const isHistQuery = (u: URL) => /^portid IN \(/.test(whereOf(u)) && layerOf(u) === 'Daily_Chokepoints_Data';
const fakeArcgis = (async (input: unknown) => {
  const u = new URL(String(input)); sent.push(u);
  const layer = layerOf(u);
  if (!u.pathname.endsWith('/query')) return answer(layer === 'Daily_Chokepoints_Data' ? X.chokepointInfo() : layer === 'portwatch_disruptions_database' ? X.disruptionInfo() : X.ARCGIS_ERRORS.missing);
  const st = statsOf(u);
  if (layer === 'PortWatch_chokepoints_database') return answer(X.chokepointMeta());
  if (layer === 'Daily_Chokepoints_Data') {
    if (st.some((s) => s.statisticType === 'max')) return answer(X.latestStats(X.LATEST));
    if (st.some((s) => s.statisticType === 'avg')) return answer(X.baselineStats());
    const ref = refAnswer(u); if (ref) return answer(ref);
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

// ───────────────────────── The countries on a chokepoint's shores ─────────────────────────
console.log('The countries on a chokepoint’s shores (PortWatch names none)');
const shore = (lat: number, lon: number) => [...S.coastalCountries(lat, lon).ids].sort().join();
ok(shore(30.59334599, 32.43688221) === 'country:EGY', 'the Suez Canal (PortWatch’s own position): Egypt alone, as the canal lies inside it', shore(30.59334599, 32.43688221));
ok(shore(12.78859715, 43.34954476) === 'country:DJI,country:ERI,country:YEM', 'Bab el-Mandeb: Yemen, Eritrea and Djibouti (Ethiopia, landlocked and 111 km away, is not one)', shore(12.78859715, 43.34954476));
ok(shore(26.29685349, 56.85984844) === 'country:ARE,country:IRN,country:OMN', 'the Strait of Hormuz: Iran, Oman and the United Arab Emirates', shore(26.29685349, 56.85984844));
ok(shore(21.8152541926988, -85.6472792223515) === 'country:CUB,country:MEX', 'the Yucatán Channel: Cuba within 100 km, and Mexico as the other shore (127 km)', shore(21.8152541926988, -85.6472792223515));
ok(shore(41.16928167, 29.09150126) === 'country:TUR', 'the Bosporus: Turkey alone (the strait lies inside it)', shore(41.16928167, 29.09150126));
ok(shore(47.6, 9.4) === 'country:DEU', 'landlocked countries are never shores (on Lake Constance: Germany, not Austria or Switzerland)', shore(47.6, 9.4));
ok(S.coastalCountries(10.45, 45.0).unnamed.includes('Somaliland') && !S.coastalCountries(10.45, 45.0).ids.some((id: string) => /SOM/.test(id) === false && id === 'Somaliland'), 'a shape without a country code (Somaliland) is named as such, never filed under a country', S.coastalCountries(10.45, 45.0));
ok(S.coastalCountries(55.5, 500).ids.length === 0 && S.coastalCountries(undefined, undefined).ids.length === 0, 'a position off the globe, or none: no country');
ok(s15[0].entityIds.join() === 'country:EGY', 'the Suez fall change carries Egypt', s15[0].entityIds);

// ───────────────────────── The newest day when PortWatch refuses its statistic ─────────────────────────
console.log('The newest day when PortWatch refuses the statistic (as Daily_Chokepoints_Data did on 30 Nov 2026)');
sent = [];
const isCpQuery = (u: URL) => layerOf(u) === 'Daily_Chokepoints_Data' && u.pathname.endsWith('/query');
globalThis.fetch = (async (input: unknown) => {
  const u = new URL(String(input));
  if (isCpQuery(u) && statsOf(u).some((st) => st.statisticType === 'max')) { sent.push(u); return answer(X.ARCGIS_ERRORS.badUrl); }
  if (isCpQuery(u) && u.searchParams.get('orderByFields') === 'date DESC') { sent.push(u); return answer(X.newestRow(X.LATEST)); }
  return fakeArcgis(input);
}) as any;
const viaRow = await S.fetchChokepoints();
const asked = sent.find((u) => u.searchParams.get('orderByFields') === 'date DESC');
ok(S.latestOf(viaRow.latest) === X.LATEST && viaRow.latest.via === 'newest row' && asked?.searchParams.get('resultRecordCount') === '1' && asked?.searchParams.get('outFields') === 'date', 'a refused max(date) statistic: the newest day is read from the newest row (one record, ordered by date)', { latest: S.latestOf(viaRow.latest), via: viaRow.latest.via });
ok(JSON.stringify(S.buildChokepoints(viaRow, events).chokepoints) === JSON.stringify(S.buildChokepoints(X.chokepointBundle(), events).chokepoints), 'and the figures are the same as with the statistic');
globalThis.fetch = (async (input: unknown) => (isCpQuery(new URL(String(input))) ? answer(X.ARCGIS_ERRORS.badUrl) : fakeArcgis(input))) as any;
ok(await rejects(S.fetchChokepoints(), /Daily_Chokepoints_Data refused the query \(ArcGIS 400: Invalid URL\)/), 'every query refused (the outage itself): a failure that says the layer refused the query, not that it is gone');
ok(throws(() => S.checkArcgis('Daily_Chokepoints_Data', X.ARCGIS_ERRORS.badUrl), /refused the query/) && S.checkArcgis.length === 2, '“Invalid URL” from a layer whose description still answers is a refusal, not a missing layer');
// The daily counts answered without an error but far short of what was asked for: a failure, never a copy.
const isDaysQuery = (u: URL) => isCpQuery(u) && !u.searchParams.get('outStatistics') && /^date >= DATE/.test(whereOf(u));
const daysAnswer = (rows: Record<string, unknown>[]) => (async (input: unknown) => (isDaysQuery(new URL(String(input))) ? answer(X.dayPage(rows, false)) : fakeArcgis(input))) as any;
globalThis.fetch = daysAnswer([]);
ok(await rejects(S.fetchChokepoints(), /daily chokepoint counts from .*: days with a count: an empty answer, fewer than the 506 expected/), 'no daily rows at all (an outage can answer that way, with no error): a failure, so the last good copy stays in use');
globalThis.fetch = daysAnswer(X.chokepointDayRows(S.addDays(X.LATEST, -300), X.LATEST));
ok(await rejects(S.fetchChokepoints(), /days with a count: only 301 rows, fewer than the 506 expected/), 'the last 301 days of 563 asked for (a cut-off answer): a failure');
globalThis.fetch = daysAnswer(X.chokepointDayRows().filter((r: any) => !['chokepoint5', 'chokepoint6'].includes(r.portid)));
ok(await rejects(S.fetchChokepoints(), /chokepoints with a count, of the 10 it lists: only 7 rows, fewer than the 9 expected/), 'two chokepoints left out of the daily counts (Dover never has any): a failure');
globalThis.fetch = offline;

// ───────────────────────── The hourly check of PortWatch's edit dates ─────────────────────────
console.log('Every hour: the edit dates are read; the counts only when PortWatch edited them');
let cpEdited = X.CP_EDITED, regEdited = X.REG_EDITED, cpLatest: string = X.LATEST, cpRows = () => X.chokepointDayRows(), regRows: Record<string, unknown>[] = X.EVENT_ROWS;
let dirNames: string[] = []; let cpGone = false;
const regFields = X.disruptionEvents().fields;
const pw = (async (input: unknown) => {
  const u = new URL(String(input)); sent.push(u);
  const layer = layerOf(u);
  if (u.pathname.endsWith('/arcgis/rest/services')) return answer(X.servicesDirectory(dirNames));
  if (!u.pathname.endsWith('/query')) {
    if (layer === 'Daily_Chokepoints_Data') return answer(cpGone ? X.ARCGIS_ERRORS.missing : { ...X.chokepointInfo(), editingInfo: { lastEditDate: cpEdited, dataLastEditDate: cpEdited, schemaLastEditDate: cpEdited } });
    if (layer === 'portwatch_disruptions_database') return answer({ ...X.disruptionInfo(), editingInfo: { lastEditDate: regEdited, dataLastEditDate: regEdited } });
    return answer(X.ARCGIS_ERRORS.missing);
  }
  if (layer === 'Daily_Chokepoints_Data') {
    const st = statsOf(u);
    if (st.some((x) => x.statisticType === 'max')) return answer(X.latestStats(cpLatest));
    if (st.some((x) => x.statisticType === 'avg')) return answer(X.baselineStats(Number(/DATE '(\d{4})/.exec(whereOf(u))?.[1])));
    const ref = refAnswer(u); if (ref) return answer(ref);
    return answer(paged(u, cpRows(), X.dayPage));
  }
  if (layer === 'portwatch_disruptions_database') return answer(X.envelope(regFields, regRows, false, 'esriGeometryPolygon'));
  sent.pop(); // the other layers: answered (and recorded once) by the first fake
  return fakeArcgis(input);
}) as any;
globalThis.fetch = pw;
const resetShipping = async () => { for (const k of [S.KEYS.chokepoints, S.KEYS.disruptions]) { await Ca._test.forget(k); try { fs.rmSync(cacheFile(k)); } catch { /* none */ } } };
await resetShipping();
// The 2022–23 counts and the older totals: none held yet (and no failure remembered from the offline runs above).
for (const k of [S.KEYS.reference, S.KEYS.history]) { await Ca._test.forget(k); try { fs.rmSync(cacheFile(k)); } catch { /* none */ } }
Ca.retryFailedNow('portwatch');
for (const k of ['seen:shipping', 'seen:shipping-drop', 'seen:portwatch-register', 'shipping:lastWeek', 'shipping:lastLatest']) Ch.kvSet(k, null);
const hourly = { maxAgeSec: 0, now: Date.now() };
sent = [];
const h1 = await S.refreshShipping(hourly);
ok(h1.latestDate === X.LATEST && h1.baseline === true && h1.recorded === 0 && sent.some((u) => isCpQuery(u)), 'the first check fetches everything and records what is there as the baseline', { latest: h1.latestDate, baseline: h1.baseline, recorded: h1.recorded });
ok(Ch.kvGet('shipping:lastWeek', null) === '2026-11-22', 'and keeps the last week it evaluated (kv shipping:lastWeek)', Ch.kvGet('shipping:lastWeek', null));
const refQs = sent.filter(isRefQuery); const histQs = sent.filter(isHistQuery);
const SUMS = ['n_total', 'n_tanker', 'n_container', 'n_dry_bulk', 'n_general_cargo', 'n_roro'];
ok(refQs.length === 3 && whereOf(refQs[0]) === 'year IN (2022, 2023)' && refQs[0].searchParams.get('groupByFieldsForStatistics') === 'portid' && whereOf(refQs[1]) === 'year IN (2022, 2023) AND month <= 6' && whereOf(refQs[2]) === 'year IN (2022, 2023) AND month >= 7'
  && refQs.slice(1).every((u) => u.searchParams.get('groupByFieldsForStatistics') === 'portid,month,day') && refQs.every((u) => SUMS.every((f) => statsOf(u).some((x) => x.statisticType === 'sum' && x.onStatisticField === f)) && statsOf(u).some((x) => x.statisticType === 'count')) && h1.reference.ok && h1.reference.check?.outcome === 'read' && h1.reference.check.requests === 3,
  'the first run reads the 2022–23 counts in three statistics queries: the sums by chokepoint (the fingerprint), then by chokepoint and calendar day for January to June and for July to December (each under the record limit)', refQs.map(whereOf));
const sameRef = (a: any, b: any) => a && b && a.years.join() === b.years.join() && Object.keys(b.totals).sort().join() === Object.keys(a.totals).sort().join() && Object.keys(b.totals).every((id) => a.totals[id].join() === b.totals[id].join() && Object.keys(b.byDay[id]).length === Object.keys(a.byDay[id]).length && Object.entries(b.byDay[id]).every(([md, v]: any) => a.byDay[id][md]?.join() === v.join()));
const heldRef1 = await Ca.heldCopy(S.KEYS.reference);
ok(sameRef(heldRef1?.data, X.referenceCopy()) && !Object.keys(heldRef1!.data.byDay.chokepoint6).includes('02-29'), 'the copy kept holds exactly the sums worked out independently from the same days (no 29 February in 2022 or 2023)');
ok(histQs.length === 1 && whereOf(histQs[0]) === `portid IN ('chokepoint1') AND date >= DATE '2022-12-25' AND date <= DATE '${S.addDays(S.addDays(X.LATEST, -S.FETCH_DAYS), 35)}'` && histQs[0].searchParams.get('outFields') === 'date,portid,n_total' && h1.history.read.join() === 'chokepoint1', 'Suez’s fall reaches back before the counts held: one more request, its daily totals only, from a week before 2023', histQs.map(whereOf));
const sz1 = (await S.shippingOverview()).chokepoints.find((c: any) => c.id === 'chokepoint1');
ok(sz1.belowSince?.from === '2024-01-03' && sz1.belowSince.known === true, 'and the page then says since when: 3 January 2024', sz1.belowSince);
sent = [];
const h2 = await S.refreshShipping(hourly);
ok(sent.length === 2 && sent.every((u) => !u.pathname.endsWith('/query')) && h2.stale === false && h2.recorded === 0, 'an hour later, unedited: two requests, the two layers’ descriptions (about 10 KB each), and no counts', sent.map((u) => `${layerOf(u)}${u.pathname.endsWith('/query') ? '/query' : ''}`));
ok(Date.parse(h2.fetchedAt) >= Date.parse(h1.fetchedAt) && h2.changed === false && h2.published === false, 'the copy counts as read again (its retrieval time moves), and nothing is announced to open pages', { h1: h1.fetchedAt, h2: h2.fetchedAt });
ok(h2.reference.ok && h2.reference.check?.outcome === 'unedited' && h2.reference.check.requests === 0 && !h2.history.read.length && Date.parse((await Ca.heldCopy(S.KEYS.reference))!.fetchedAt) >= Date.parse(heldRef1!.fetchedAt), 'the 2022–23 counts cost nothing while PortWatch has not edited its layer: no request, and their copy counts as checked', h2.reference);
// PortWatch publishes the next week (Tuesday 1 Dec): Suez falls 35% in the week to 29 Nov.
const NEXT = '2026-11-29';
cpEdited = Date.UTC(2026, 11, 1, 11, 18); cpLatest = NEXT;
cpRows = () => X.chokepointDayRows(S.addDays(NEXT, -S.FETCH_DAYS), NEXT).map((r: any) => (r.portid === 'chokepoint1' && typeof r.date === 'string' && r.date >= '2026-11-23' ? { ...r, n_total: 26 } : r));
sent = [];
const h3 = await S.refreshShipping(hourly);
const suez48 = Ch.getChange('shipping:fall30:chokepoint1:2026-W48');
ok(h3.latestDate === NEXT && h3.recorded === 1 && suez48 && suez48.entityIds.join() === 'country:EGY' && !/not running/.test(suez48.detail), 'a new edit date: the counts are fetched again and the new fall is recorded once, for Egypt', { recorded: h3.recorded, keys: Ch.recentChanges({ kinds: ['shipping'] }).slice(0, 3).map((c: any) => c.key) });
ok(sent.some((u) => isCpQuery(u) && /DATE '2025-01-01'/.test(whereOf(u))), 'the baseline year is worked out from the data (2025, the year before the latest day’s)');
ok(h3.reference.ok && h3.reference.check?.outcome === 'unchanged' && sent.filter(isRefQuery).length === 1 && sent.filter(isHistQuery).length === 1 && h3.history.read.join() === 'chokepoint1', 'after PortWatch’s weekly update, one request checks whether it revised 2022–23 (unchanged: nothing more is read), and one reads the older totals again', { ref: h3.reference.check, hist: sent.filter(isHistQuery).length });
const kinds3 = (() => { const k: Record<string, number> = {}; for (const u of sent) { const st = statsOf(u); const name = !u.pathname.endsWith('/query') ? `${layerOf(u)} description` : isRefQuery(u) ? '2022–23 totals' : isHistQuery(u) ? 'older totals' : st.some((x) => x.statisticType === 'max') ? 'latest day' : st.some((x) => x.statisticType === 'avg') ? 'baseline year' : layerOf(u) === 'Daily_Chokepoints_Data' ? 'daily counts page' : `${layerOf(u)} rows`; k[name] = (k[name] || 0) + 1; } return k; })();
ok(kinds3['2022–23 totals'] === 1 && kinds3['older totals'] === 1 && kinds3['latest day'] === 1 && kinds3['baseline year'] === 1 && kinds3['PortWatch_chokepoints_database rows'] === 1 && kinds3['Daily_Chokepoints_Data description'] === 1 && kinds3['portwatch_disruptions_database description'] === 1 && kinds3['daily counts page'] === Math.ceil(cpRows().length / PAGE_LIMIT) && Object.values(kinds3).reduce((x, y) => x + y, 0) === 7 + Math.ceil(cpRows().length / PAGE_LIMIT),
  'one weekly refresh, request by request: the two descriptions, the chokepoint list, the latest day, the daily counts (in pages: two of 10,000 rows from PortWatch itself), the baseline year, one check of 2022–23, one read of the older totals', kinds3);
sent = [];
const h4 = await S.refreshShipping(hourly);
ok(h4.recorded === 0 && sent.length === 2, 'the next hour: the same edit date, nothing fetched but the descriptions, nothing recorded again', { recorded: h4.recorded, sent: sent.length });
// The upgrade: the copy the previous version kept (485 days, its validator the bare edit date) is fetched
// again at the next check, although PortWatch has not edited the layer since; once, not every hour.
{
  // The last hour's run may still be writing its copy in the background: wait for that write before reading the
  // file and replacing it, or it lands afterwards and puts the full copy back.
  await Ca._test.forget(S.KEYS.chokepoints);
  const prev = JSON.parse(fs.readFileSync(cacheFile(S.KEYS.chokepoints), 'utf8'));
  ok(prev.lastModified === `${new Date(cpEdited).toISOString()}${S.CHOKEPOINT_SHAPE}` && S.CHOKEPOINT_SHAPE === ` (${S.FETCH_DAYS} days)`, 'the counts copy is kept with the edit date it was read at and the days it was made for', prev.lastModified);
  const shortRows = cpRows().filter((r: any) => typeof r.date === 'string' && r.date >= S.addDays(NEXT, -485));
  fs.writeFileSync(cacheFile(S.KEYS.chokepoints), JSON.stringify({ fetchedAt: new Date(Date.now() - 60_000).toISOString(), lastModified: new Date(cpEdited).toISOString(), payload: { ...prev.payload, days: [X.dayPage(shortRows, false)] } }));
  sent = [];
  // First PortWatch refuses the daily counts: the short copy stays in use, labelled stale, and the older
  // totals are read up to five weeks past its first day, so Suez's date stays right meanwhile.
  globalThis.fetch = (async (input: unknown) => (isDaysQuery(new URL(String(input))) ? answer(X.ARCGIS_ERRORS.badUrl) : pw(input))) as any;
  const upFail = await S.refreshShipping(hourly);
  const histUp = sent.filter(isHistQuery);
  const suezStale = (await S.shippingOverview()).chokepoints.find((c: any) => c.id === 'chokepoint1');
  ok(upFail.stale && upFail.recorded === 0 && histUp.length === 1 && whereOf(histUp[0]).endsWith(`date <= DATE '${S.addDays(NEXT, -485 + 35)}'`) && suezStale.belowSince?.from === '2024-01-03' && suezStale.belowSince.known === true,
    'while that copy cannot be replaced, it is used as an older copy (nothing recorded from it), and the older totals are read to reach its first day: Suez still says 3 January 2024', { stale: upFail.stale, hist: histUp.map(whereOf), since: suezStale.belowSince });
  globalThis.fetch = pw; Ca.retryFailedNow('portwatch'); sent = [];
  const up = await S.refreshShipping(hourly);
  const held = (await Ca.heldCopy(S.KEYS.chokepoints)) as any;
  const firstDay = S.alignDays(held.data.days, S.addDays(NEXT, -S.FETCH_DAYS), NEXT).byPort.get('chokepoint1')?.findIndex((x: any) => x !== undefined);
  const suezUp = (await S.shippingOverview()).chokepoints.find((c: any) => c.id === 'chokepoint1');
  ok(!up.stale && up.recorded === 0 && sent.filter(isDaysQuery).length > 0 && !sent.some(isRefQuery) && !sent.some(isHistQuery) && firstDay === 0 && suezUp.belowSince?.from === '2024-01-03' && suezUp.belowSince.known === true,
    'after the upgrade, a copy made for fewer days is fetched again at once (the edit date unchanged), nothing is recorded twice, and Suez keeps its date (3 January 2024)', { days: sent.filter(isDaysQuery).length, firstDay, since: suezUp.belowSince });
  sent = [];
  const after = await S.refreshShipping(hourly);
  ok(after.recorded === 0 && sent.length === 2, 'and the hour after, two requests again (the descriptions)', sent.length);
}
// PortWatch revises a day of 2023 at Hormuz (1,000 more tankers on 1 June) with its next update: the
// fingerprint changes, so the days are read again, and the audit says so (on the Data page, not the feed).
refChange = (id, d, sp) => (id === 'chokepoint6' && d === '2023-06-01' ? [sp[0] + 1000, sp[1], sp[2], sp[3], sp[4]] : sp);
cpEdited = Date.UTC(2026, 11, 1, 15, 0); sent = [];
const h5 = await S.refreshShipping(hourly);
const revDay = (await Ca.heldCopy(S.KEYS.reference))!.data.byDay.chokepoint6['06-01'];
const revIssue = S.referenceIssues().find((i: any) => /revised its 2022–23 counts/.test(i.message));
ok(h5.reference.ok && h5.reference.check?.outcome === 'revised' && sent.filter(isRefQuery).length === 3 && revDay[1] === 1160 && revDay[2] === 1090 && revIssue && /Strait of Hormuz, 58,400 ships over 730 days before and 59,400 over 730 days now/.test(revIssue.message) && !revIssue.entityId && h5.published === true,
  'a revision of 2022–23 is read again (three requests), used at once, and reported on the Data page’s audit with the chokepoint and the size of the change', { check: h5.reference.check, day: revDay, issue: revIssue?.message });
// The next update, and PortWatch refuses the 2022–23 query: the last good copy stays in use, with its date.
refChange = undefined; refRefused = true; cpEdited = Date.UTC(2026, 11, 1, 16, 0); Ca.retryFailedNow('portwatch'); sent = [];
const heldRef5 = (await Ca.heldCopy(S.KEYS.reference))!.fetchedAt;
const h6 = await S.refreshShipping(hourly);
const o6 = await S.shippingOverview();
ok(!h6.reference.ok && /refused the query \(ArcGIS 400: Invalid URL\)/.test(h6.reference.error) && h6.reference.heldAt === heldRef5 && (await Ca.heldCopy(S.KEYS.reference))!.fetchedAt === heldRef5 && o6.reference.held === true && o6.reference.fetchedAt === heldRef5 && /refused the query/.test(o6.reference.error) && o6.chokepoints.find((c: any) => c.id === 'chokepoint6').reference.avg === 80,
  'PortWatch refuses the 2022–23 query: the run is not fresh, and the page keeps the last good copy, labelled with its own retrieval time and the reason', { ref: h6.reference, held: heldRef5 });
refRefused = false; Ca.retryFailedNow('portwatch'); sent = [];
const h7 = await S.refreshShipping(hourly);
ok(h7.reference.ok && h7.reference.check?.outcome === 'revised' && !(await S.shippingOverview()).reference.error, 'the next try reads them again (the revision undone: read again) and the reason is cleared', h7.reference.check);
// A short answer (the second half cut to 200 groups) is a failure, never a new copy.
refShort = true; refChange = (id, d, sp) => (id === 'chokepoint5' && d === '2023-02-01' ? [sp[0] + 5, sp[1], sp[2], sp[3], sp[4]] : sp);
cpEdited = Date.UTC(2026, 11, 1, 17, 0); Ca.retryFailedNow('portwatch');
const heldRef7 = (await Ca.heldCopy(S.KEYS.reference))!.fetchedAt;
const h8 = await S.refreshShipping(hourly);
ok(!h8.reference.ok && /counts by calendar day, July to December: only 200 rows, fewer than the \d+ expected; the last good copy stays in use/.test(h8.reference.error) && (await Ca.heldCopy(S.KEYS.reference))!.fetchedAt === heldRef7 && sameRef((await Ca.heldCopy(S.KEYS.reference))!.data, X.referenceCopy()), 'an answer cut short is a failure: the last good copy stays, unchanged', h8.reference);
refShort = false; refChange = undefined; Ca.retryFailedNow('portwatch');

// ───────────────────────── After the terminal was off for five weeks ─────────────────────────
console.log('After five weeks off: the weeks not evaluated are caught up once, marked as found late');
Ch.kvSet('seen:shipping', { v: 2, keys: [] }); Ch.kvSet('shipping:lastWeek', '2026-10-25');
const off5 = { maxAgeSec: 0, now: Date.now(), lastSuccessAt: Date.parse('2026-10-27T12:00:00Z'), gapMs: 34 * 86400_000 };
const late = await S.refreshShipping(off5);
const malacca = Ch.getChange('shipping:fall30:chokepoint5:2026-W46');
ok(late.missed === 4 && late.lookback === 5 && malacca && /Found after the terminal was not running, since 2026-10-27 12:00 UTC\./.test(malacca.detail) && malacca.importance === 6, 'Malacca’s fall, which began in the week to 15 Nov while the terminal was off, is recorded with the late note and one point less', { missed: late.missed, lookback: late.lookback, malacca });
ok(malacca && [...malacca.entityIds].sort().join() === 'country:IDN,country:MYS', 'and it reaches those who follow Indonesia and Malaysia', malacca?.entityIds);
const again5 = await S.refreshShipping({ ...off5, gapMs: 0 });
ok(again5.recorded === 0 && Ch.kvGet('shipping:lastWeek', null) === NEXT, 'the next run records nothing more: the fall is reported once', again5.recorded);
Ch.kvSet('seen:shipping', { v: 2, keys: [] }); Ch.kvSet('shipping:lastWeek', null);
const fresh0 = await S.refreshShipping(hourly);
ok(fresh0.lookback === S.ALERT_LOOKBACK && !Ch.recentChanges({ kinds: ['shipping'] }).filter((c: any) => c.key === 'shipping:fall30:chokepoint5:2026-W46').length === false && fresh0.missed === 0, 'with no week kept (the first run after this rule arrived), the old two-week lookback: falls older than that stay quiet', { lookback: fresh0.lookback, missed: fresh0.missed });
ok(S.lookbackSince('2026-08-02', NEXT).lookback === S.ALERT_EPISODE_WEEKS && S.lookbackSince(NEXT, NEXT).lookback === S.ALERT_LOOKBACK && S.lookbackSince('2026-11-22', NEXT).missed === 0, 'the catch-up is capped at the 12 weeks a fall is followed; a normal week misses nothing', [S.lookbackSince('2026-08-02', NEXT), S.lookbackSince('2026-11-22', NEXT)]);

// ───────────────────────── The upgrade: the second rule starts silent ─────────────────────────
console.log('The upgrade: the second rule’s first run records what is under way without alerting');
{
  const lastWeekBefore = Ch.kvGet('shipping:lastWeek', null);
  Ch.kvSet('seen:shipping-drop', null); Ca.retryFailedNow('portwatch');
  await Ca._test.forget(S.KEYS.chokepoints); seed(S.KEYS.chokepoints, relapse('2027-04-18'), new Date(Date.now() - 30_000).toISOString());
  // The first run after the upgrade cannot read the 2022–23 counts, and none is held: the second rule
  // cannot be judged, so its producer takes no baseline (an empty list there is not a state of the world).
  await Ca._test.forget(S.KEYS.reference); fs.rmSync(cacheFile(S.KEYS.reference)); refRefused = true;
  const up0 = await S.refreshShipping();
  ok(!up0.reference.ok && up0.latestDate === '2027-04-18' && up0.drops === 0 && Ch.kvGet('seen:shipping-drop', null) === null && !(await S.shippingOverview()).reference.held,
    'the 2022–23 counts refused on the first run after the upgrade, none held: the second rule takes no baseline from nothing (its list of drops seen stays unset)', { ok: up0.reference.ok, seen: Ch.kvGet('seen:shipping-drop', null) });
  refRefused = false; Ca.retryFailedNow('portwatch');
  const up1 = await S.refreshShipping();
  const seenDrops = Ch.kvGet('seen:shipping-drop', null);
  ok(up1.reference.ok && up1.latestDate === '2027-04-18' && up1.drops === 0 && seenDrops?.keys?.includes('shipping:drop50:chokepoint6:2027-W15') && !Ch.getChange('shipping:drop50:chokepoint6:2027-W15'), 'the first run that can judge the second rule (no list of drops seen yet) records the drop under way as seen, and alerts no one: the second rule has a producer of its own, shipping-drop', { drops: up1.drops, seen: seenDrops });
  const up2 = await S.refreshShipping();
  ok(up2.drops === 0 && !Ch.getChange('shipping:drop50:chokepoint6:2027-W15'), 'and the next run does not record it either');
  Ch.kvSet('shipping:lastWeek', lastWeekBefore);
}

// ───────────────────────── The disruption register's events ─────────────────────────
console.log('PortWatch’s disruption register: new events and ends are recorded');
const regItems = S.registerChanges(S.parseDisruptions({ events: [X.disruptionEvents()] }, S.parsePortNames(X.portNamesPages())), (id: string) => (id === 'chokepoint6' ? ['country:IRN', 'country:OMN', 'country:ARE'] : []));
ok(regItems.map((c: any) => c.key).sort().join() === 'shipping:register:9000001:2026-03-01,shipping:register:9000002:2023-12-16,shipping:register:9000005:2023-11-03,shipping:register:9000005:end:2024-08-05', 'other events (closures, strikes, conflicts) and their ends; the Orange storm and the Green earthquake are not announced', regItems.map((c: any) => c.key));
const regEnd = regItems.find((c: any) => /:end:/.test(c.key));
ok(Sh.alertDateWords(regItems[0].key) === 'from' && Sh.alertDateWords(regEnd.key) === 'ended' && Sh.alertDateWords(r18[0].key) === 'week to' && Sh.alertDateWords(newYear[0].key) === 'week to' && /\{alertDateWords\(String\(c\.key\)\)\} \{fmtDate\(String\(c\.at\)/.test(fs.readFileSync('src/pages/ShippingPage.tsx', 'utf8')),
  'the page’s list of shipping alerts dates each one as what it is: the week a fall was measured in, the day a register event began, or the day it ended', [regItems[0].key, regEnd.key]);
const redPort = S.registerChanges(S.parseDisruptions({ events: [X.envelope(X.disruptionEvents().fields, [{ ...X.EVENT_ROWS[2], eventid: 9000099, alertlevel: 'RED', todate: null }])] }, S.parsePortNames(X.portNamesPages())))[0];
const shipChanges = [r18[0], newYear[0], ...regItems, redPort];
ok(shipChanges.every((c: any) => new RegExp(`Importance ${c.importance}: [^.]+\\.`).test(c.detail)) && redPort?.importance === 6
  && /Importance 7: a sea chokepoint already well below its 2022–23 level lost half or more of its traffic in a week\. Sources: Kpler/.test(r18[0].detail)
  && /Importance 7: a sea chokepoint with at least 5 ships a day lost half or more of its traffic in a week\./.test(newYear[0].detail)
  && /Importance 7: PortWatch lists a disruption to shipping itself/.test(regItems.find((c: any) => c.key === 'shipping:register:9000001:2026-03-01').detail) && /Importance 5: a listed disruption ended\./.test(regEnd.detail)
  && /Importance 7: .* Found after the terminal was not running/.test(late27[0].detail),
  'every shipping change says its importance and why: a fall or a drop 7, a closure, conflict or strike in the register 7, a Red alert at ports 6, an end 5 (a late copy keeps the reason and adds when it was found)', shipChanges.map((c: any) => [c.importance, /Importance \d+: [^.]+\./.exec(c.detail)?.[0]]));
const strait26 = regItems.find((c: any) => c.key === 'shipping:register:9000001:2026-03-01');
ok(strait26.entityIds.join() === 'country:IRN,country:OMN,country:ARE' && strait26.kind === 'shipping' && strait26.sourceId === 'imf-portwatch-disruptions' && strait26.importance === 7 && strait26.at === '2026-03-01T12:00:00Z' && strait26.grp === 'shipping:register:9000001' && /Strait of Hormuz/.test(strait26.title) && strait26.detail.includes(S.DISRUPTION_CITATION), 'an event at a chokepoint (like HORMUZ-26): the countries on its shores, its own date, the register’s citation', strait26);
regRows = [...X.EVENT_ROWS,
  { eventid: 9000010, eventtype: 'OT', eventname: 'TEST-SUEZ-26', htmlname: 'Test: canal closure', alertlevel: 'RED', country: null, fromdate: Date.UTC(2026, 10, 27), todate: null, severitytext: null, editdate: Date.now() - 600_000, affectedports: 'chokepoint1', n_affectedports: 1, pageid: null },
  { eventid: 9000011, eventtype: 'TC', eventname: 'TESTSTORM-27', htmlname: 'Tropical Cyclone TESTSTORM-27', alertlevel: 'RED', country: 'Egypt', fromdate: Date.UTC(2026, 10, 28), todate: null, severitytext: 'Category 3', editdate: Date.now() - 600_000, affectedports: 'port9001', n_affectedports: 1, pageid: null },
  { eventid: 9000012, eventtype: 'OT', eventname: 'TEST-OLD-26', htmlname: 'Test: strike at a port', alertlevel: 'RED', country: 'Egypt', fromdate: Date.UTC(2026, 10, 2), todate: null, severitytext: null, editdate: Date.now() - 5 * 86400_000, affectedports: 'port9003', n_affectedports: 1, pageid: null }];
// PortWatch gives the strait event an end date minutes ago (its edit date moves with it).
regRows = regRows.map((r: any) => (r.eventid === 9000001 && r.eventname === 'TEST-STRAIT-26' ? { ...r, todate: Date.UTC(2026, 10, 26), editdate: Date.now() - 600_000 } : r));
regEdited = Date.now() - 300_000;
Ch.kvSet('shipping:registerReadAt', Date.now() - 6 * 86400_000); // the register was last read six days ago: the terminal was off
const rg = await S.refreshShipping({ maxAgeSec: 0, now: Date.now(), lastSuccessAt: Date.now() - 6 * 86400_000, gapMs: 6 * 86400_000 - 3600_000 });
const got = (k: string) => Ch.getChange(k);
ok(rg.register.recorded === 4 && got('shipping:register:9000010:2026-11-27')?.entityIds.join() === 'country:EGY' && got('shipping:register:9000011:2026-11-28')?.entityIds.join() === 'country:EGY', 'a new closure at the Suez Canal and a Red storm at an Egyptian port are recorded for Egypt (the canal’s shore; the port’s country)', { recorded: rg.register.recorded, keys: Ch.recentChanges({ kinds: ['shipping'] }).filter((c: any) => c.key.includes('register')).map((c: any) => c.key) });
const ended = got('shipping:register:9000001:end:2026-11-26');
ok(ended && /ended 26 Nov 2026/.test(ended.title) && ended.importance === 5 && ended.grp === 'shipping:register:9000001', 'an event given an end date: one more change, in the same group', ended);
const oldOne = got('shipping:register:9000012:2026-11-02');
ok(oldOne && /Found after the terminal was not running/.test(oldOne.detail) && oldOne.importance === 6 && !/not running/.test(got('shipping:register:9000010:2026-11-27')?.detail || ''), 'after six days off, an event PortWatch added five days ago is marked as found late; one added minutes ago is not', oldOne?.detail);
const rg2 = await S.refreshShipping(hourly);
ok(rg2.register.recorded === 0 && rg2.recorded === 0, 'the same register again records nothing', rg2.register);

// ───────────────────────── The baseline year moves on by itself ─────────────────────────
console.log('The baseline year is worked out from the data');
const ny = S.buildChokepoints({ ...X.chokepointBundle(), baseYear: undefined, latest: X.latestStats('2027-01-03'), days: [X.dayPage(X.chokepointDayRows(S.addDays('2027-01-03', -S.FETCH_DAYS), '2027-01-03'), false)], base: X.baselineStats(2026) });
ok(ny.baseYear === 2026 && ny.chokepoints[0].baseline.year === 2026 && S.methodText(ny.baseYear)[0].includes('the 2026 daily average') && S.baselineYearOf('2026-12-31') === 2025, 'once PortWatch’s latest day is in 2027, the baseline is 2026, and the method says so', { year: ny.baseYear, method: S.methodText(ny.baseYear)[0].slice(0, 120) });
const ov2 = await S.shippingOverview();
ok(ov2.baselineYear === 2025 && ov2.method[0].includes('the 2025 daily average') && !/2025/.test(S.methodText(2031).join(' ')), 'the page names the year of the copy it shows; nothing in the method is typed in', ov2.baselineYear);

// ───────────────────────── A pinned layer that disappears ─────────────────────────
console.log('A pinned layer that disappears: the last good copy stays, look-alikes are named, none is used');
cpGone = true; dirNames = ['Daily_Chokepoints_Data_v2', 'PortWatch_chokepoints_database', 'Daily_Ports_Data', 'Shipping_Lanes'];
sent = [];
const gone = await S.refreshShipping(hourly);
const srcCh = Ch.recentChanges({ kinds: ['source'] }).filter((c: any) => c.key.startsWith('source:portwatch-layer:Daily_Chokepoints_Data:'));
ok(gone.stale === true && gone.latestDate === NEXT && srcCh.length === 1 && /is missing: shipping figures stay on the last good copy/.test(srcCh[0].title) && /Daily_Chokepoints_Data_v2/.test(srcCh[0].detail) && !/PortWatch_chokepoints_database|Shipping_Lanes/.test(srcCh[0].detail) && /not replaced by a guess/.test(srcCh[0].detail), 'one “source” change: the layer is missing, the look-alike in the directory is named, and the copy held stays in use', srcCh.map((c: any) => [c.title, c.detail]));
ok(!sent.some((u) => /Daily_Chokepoints_Data_v2/.test(u.pathname)), 'the look-alike layer is never read: no switch to a guess');
await S.refreshShipping(hourly);
ok(Ch.recentChanges({ kinds: ['source'] }).filter((c: any) => c.key.startsWith('source:portwatch-layer:Daily_Chokepoints_Data:')).length === 1, 'the next check does not record it again');
cpGone = false; Ca.retryFailedNow('portwatch'); // the next try comes minutes later, after the cache's 30-second memory of the failure
const back = await S.refreshShipping(hourly);
ok(back.stale === false && Ch.kvGet('shipping:missing:Daily_Chokepoints_Data', 'x') === null, 'the layer answers again: the copy is current, and a later disappearance would be recorded afresh', { stale: back.stale });

// ───────────────────────── The counts refused, the register read on its own ─────────────────────────
console.log('The daily counts refused (as on 30 Nov 2026): the register is read on its own');
{
const refuseCounts = (async (input: unknown) => {
  const u = new URL(String(input));
  if (layerOf(u) === 'Daily_Chokepoints_Data' && u.pathname.endsWith('/query')) { sent.push(u); return answer(X.ARCGIS_ERRORS.badUrl); }
  return pw(input);
}) as any;
globalThis.fetch = refuseCounts;
await resetShipping(); Ca.retryFailedNow('portwatch');
regRows = [...regRows, { eventid: 9000020, eventtype: 'OT', eventname: 'TEST-SUEZ-27', htmlname: 'Test: canal blocked', alertlevel: 'RED', country: null, fromdate: Date.UTC(2026, 10, 29), todate: null, severitytext: null, editdate: Date.now() - 300_000, affectedports: 'chokepoint1', n_affectedports: 1, pageid: null }];
regEdited = Date.now() - 200_000; cpEdited = Date.now() - 100_000;
let err = '';
try { await S.refreshShipping(hourly); } catch (e: any) { err = String(e?.message || e); }
const blocked = Ch.getChange('shipping:register:9000020:2026-11-29');
ok(/Daily_Chokepoints_Data refused the query/.test(err) && blocked && blocked.entityIds.join() === 'country:EGY' && /Suez/.test(blocked.title), 'no counts and no copy: the run fails (retried within minutes), but a new closure in the register is still recorded for Egypt, the canal’s shore', { err, blocked: blocked && [blocked.title, blocked.entityIds] });
// Two days into such an outage (the job not fresh since): the register was read a quarter of an hour ago, so an
// event PortWatch dated two hours back (its edit date comes before the layer shows it) is news, not found late.
regRows = [...regRows, { eventid: 9000021, eventtype: 'OT', eventname: 'TEST-PORT-27', htmlname: 'Test: port closed', alertlevel: 'RED', country: 'Egypt', fromdate: Date.UTC(2026, 10, 30), todate: null, severitytext: null, editdate: Date.now() - 2 * 3600_000, affectedports: 'port9003', n_affectedports: 1, pageid: null }];
regEdited = Date.now() - 100_000; Ch.kvSet('shipping:registerReadAt', Date.now() - 15 * 60_000); Ca.retryFailedNow('portwatch');
try { await S.refreshShipping({ maxAgeSec: 0, now: Date.now(), lastSuccessAt: Date.now() - 2 * 86400_000, gapMs: 2 * 86400_000 - 3600_000 }); } catch { /* the counts are still refused */ }
const during = Ch.getChange('shipping:register:9000021:2026-11-30');
ok(during && !/not running/.test(during.detail) && during.importance === 7 && Ch.kvGet('shipping:registerReadAt', 0) > Date.now() - 60_000, 'while the counts are refused for days, a register event found within the quarter hour is news (not “found late”), and the register’s read time moves', during && [during.detail, during.importance]);
globalThis.fetch = pw; Ca.retryFailedNow('portwatch');
}

// ───────────────────────── The job, with no page request ─────────────────────────
console.log('The job runs on its own: no page is opened');
const SC = await imp('server/schedule.ts');
SC._test.reset(); const T0 = Date.UTC(2026, 11, 1, 12, 0); SC._test.pin(T0); SC._test.only(['shipping']);
S.registerShippingRoutes(express.Router());
const job = SC.jobStatus('shipping');
ok(job && job.everyMs === 3600_000 && job.expectNewestDays === S.OVERDUE_DAYS && /edit dates checked hourly/.test(job.rhythm), 'the shipping job checks every hour, and says why', job && { every: job.everyMs, rhythm: job.rhythm });
await resetShipping(); Ch.kvSet('seen:shipping', null); cpEdited = Date.UTC(2026, 11, 1, 11, 20);
SC.startScheduler();
await SC._test.tick(T0 + 90_000); await SC._test.idle();
const js = SC.jobStatus('shipping');
ok(js.state === 'ok' && js.newest === NEXT && /^Counts to 2026-11-29 \(PortWatch updated them 2026-12-01 11:20 UTC\); the 2022–23 counts checked after PortWatch’s update, unchanged; older totals read for Suez Canal; the register is current/.test(js.detail) && js.fetchedAt, 'started by the scheduler 90 seconds after start, it reads PortWatch and reports the newest day, when PortWatch updated it, and what it did with the 2022–23 counts', { state: js.state, detail: js.detail });
// The 2022–23 counts refused after PortWatch's next update: the run is not fresh, so the scheduler tries
// again within minutes; meanwhile the Data page shows the held copy's own date.
{
  const heldBefore = (await Ca.heldCopy(S.KEYS.reference))!.fetchedAt;
  // (The cache ages copies by the real clock, the scheduler by its pinned one: drop the counts' copy so the run reads them.)
  refRefused = true; cpEdited = Date.UTC(2026, 11, 1, 12, 30); await resetShipping(); Ca.retryFailedNow('portwatch');
  await SC._test.tick(T0 + 3600_000 + 90_000); await SC._test.idle();
  const jr = SC.jobStatus('shipping');
  const retryIn = jr.retryAt && jr.lastRunAt ? Date.parse(jr.retryAt) - Date.parse(jr.lastRunAt) : Infinity;
  ok(jr.state === 'stale copy' && jr.lastOutcome === 'stale' && retryIn > 0 && retryIn <= 5 * 60_000 + 1000 && jr.fetchedAt === heldBefore && /the 2022–23 counts could not be read \(PortWatch layer Daily_Chokepoints_Data refused the query \(ArcGIS 400: Invalid URL\)\); the copy read \d{4}-\d{2}-\d{2} stays in use/.test(jr.detail),
    'the 2022–23 counts refused after an update: the run is not fresh, it is tried again within 5 minutes, and the Data page shows the held copy’s own date and why', { state: jr.state, retryIn, fetchedAt: jr.fetchedAt, heldBefore, detail: jr.detail });
  refRefused = false; Ca.retryFailedNow('portwatch');
  await SC._test.tick(Date.parse(jr.retryAt!) + 1000); await SC._test.idle();
  const jo = SC.jobStatus('shipping');
  ok(jo.state === 'ok' && jo.lastOutcome === 'fresh' && /the 2022–23 counts checked after PortWatch’s update, unchanged/.test(jo.detail) && jo.fetchedAt !== heldBefore, 'the retry checks them again (one request, unchanged) and the job is current', { state: jo.state, detail: jo.detail });
}
// A page with no copy while PortWatch refuses every query: the answer says when the job asks again by itself.
{
  globalThis.fetch = (async (input: unknown) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/query')) return answer(X.ARCGIS_ERRORS.badUrl);
    return pw(input);
  }) as any;
  await resetShipping(); Ca.retryFailedNow('portwatch'); cpEdited = Date.UTC(2026, 11, 1, 12, 40);
  await SC._test.tick(T0 + 3 * 3600_000); await SC._test.idle();
  const failed = SC.jobStatus('shipping');
  const api3 = express.Router(); S.registerShippingRoutes(api3, { refresh: false });
  const app3 = express(); app3.use('/api', api3);
  const srv3 = app3.listen(0); await new Promise((r) => srv3.once('listening', r));
  const get3 = (p: string) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: (srv3.address() as AddressInfo).port, path: p }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { try { resolve({ status: res.statusCode!, body: JSON.parse(t) }); } catch (e) { reject(e); } }); }).on('error', reject);
  });
  const [ov, one, ports] = await Promise.all(['/api/shipping', '/api/shipping/chokepoint/chokepoint6', '/api/shipping/country/FRA'].map(get3));
  const when = failed?.nextAt ? `asks again by itself at ${failed.nextAt.slice(11, 16)} UTC on ${S.fmtDay(failed.nextAt.slice(0, 10))}` : 'no next try';
  ok(failed?.state === 'retrying' || failed?.lastOutcome === 'failed', 'the job’s run fails while PortWatch refuses the counts', failed && { state: failed.state, outcome: failed.lastOutcome });
  ok(ov.status === 502 && /refused the query \(ArcGIS 400: Invalid URL\)\. The terminal /.test(ov.body.error) && ov.body.error.includes(when) && one.status === 502 && one.body.error.includes(when),
    'a page with no copy while PortWatch refuses: the answer says why and when the terminal asks again by itself (the job’s next try)', [ov.body.error, when]);
  ok(ports.status === 502 && /refused the query/.test(ports.body.error) && !/asks again/.test(ports.body.error), 'a country’s ports (read when its profile opens, not kept by the job) failing: the reason, without the job’s next try', ports.body);
  srv3.close();
}

SC._test.reset();
globalThis.fetch = offline;

console.log(failures ? `\n${failures} check(s) failed` : '\nAll shipping checks passed');
process.exit(failures ? 1 : 0);
