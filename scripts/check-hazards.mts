// Offline checks for disasters and hazards: the GDACS parsers (event API GeoJSON and RSS), the
// Copernicus EMS activation parser, the rules for what is listed, mapped and announced
// (server/hazardParse.ts), and the module that serves them (server/hazards.ts): the "disasters"
// overlay, the "hazards" country layer, the change feed, the two routes, provenance and staleness,
// plus the client's colours and the HAZ function. Run: npm run check:hazards
//
// Fixtures in scripts/fixtures/hazards/ are trimmed from real answers retrieved on 28 Nov 2026:
// GDACS (© European Union, CC BY 4.0, credit GDACS) event search and RSS feeds, and Copernicus EMS
// On-Demand Mapping activations (© European Union, 2012–2026; free, full and open). A few records
// were broken on purpose (unknown type, no id, no dates) to test that they are skipped.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
// A fixed clock, the day after the fixtures' newest date (29 November 2026; the answers were read on 28 November): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-11-30T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hazards-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, at = new Date(Date.now() - 60_000).toISOString()) => {
  fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true });
  fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt: at, payload }));
};
const unseed = (key: string) => { try { fs.unlinkSync(cacheFile(key)); } catch { /* not there */ } };
const fx = (f: string) => fs.readFileSync(path.resolve('scripts/fixtures/hazards', f), 'utf8');
const fxJson = (f: string) => JSON.parse(fx(f));
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };

const P = await imp('server/hazardParse.ts');
const H = await imp('server/hazards.ts');
const R = await imp('server/mapRegistry.ts');
const Ch = await imp('server/changes.ts');
const Cache = await imp('server/cache.ts');
const C = await imp('server/data/curated.ts');
const O = await imp('src/map/overlays.ts');
const L = await imp('src/map/layers.ts');
const F = await imp('shared/functions.ts');
const Net = await imp('server/net.ts');

const NOW = Date.parse('2026-11-28T06:00:00Z');
const at = (id: string, list: any[]) => list.find((e: any) => e.id === id);
/** The 90-day list of Green alerts is kept in ten-day blocks: the fixture goes into the newest block,
 *  the others are empty, and each is recorded as loaded (as the loader records a block that lands:
 *  which block its slot holds, and when). */
const seedBlocks = async (when = new Date(Date.now() - 60_000).toISOString()) => {
  const meta: Record<string, { from: string; at: string }> = {};
  // One block after another, each seeded only once the cache's last write of it has landed.
  for (const [i, b] of (H.greenBlocks(NOW) as any[]).entries()) {
    await Cache._test.forget(b.key);
    seed(b.key, i === 0 ? { ...fxJson('api-green-90d.json'), from: b.from, to: b.to } : { from: b.from, to: b.to, pages: 1, complete: true, features: [] }, when); meta[b.key] = { from: b.from, at: when };
  }
  Ch.kvSet(H._test.blocksKv, meta);
};
const clearBlocks = async () => { for (const b of H.greenBlocks(NOW)) { await Cache._test.forget(b.key); unseed(b.key); } Ch.kvSet(H._test.blocksKv, {}); };

// ───────────────────────── Parsing: the event API ─────────────────────────
console.log('GDACS event API');
const orRaw = fxJson('api-orange-red.json');
const or = P.parseApiEvents(orRaw.features, '2026-11-28T05:59:00.000Z');
ok(or.events.length === 12 && or.skipped === 5, 'usable events are read; an unknown type, a missing id, an unknown level, missing dates and an empty feature are skipped and counted', { n: or.events.length, skipped: or.skipped });
const murasu = at('TC1001346', or.events);
ok(murasu && murasu.type === 'TC' && murasu.eventId === 1001346 && murasu.episodeId === 10 && murasu.level === 'Red' && murasu.episodeLevel === 'Red' && murasu.eventName === 'MURASU-26', 'id is type and event id; episode, level, latest-episode level and name are kept', murasu);
ok(murasu.from === '2026-11-01T00:00:00.000Z' && murasu.to === '2026-11-03T06:00:00.000Z' && murasu.modified === '2026-11-04T06:01:20.000Z', 'API dates (no zone) are read as UTC', [murasu.from, murasu.to, murasu.modified]);
ok(murasu.countries.join() === 'IND' && murasu.countryNames.join() === 'India' && murasu.current === false, 'countries as ISO3, names as GDACS writes them, the current flag', murasu.countries);
ok(/^https:\/\/www\.gdacs\.org\/report\.aspx\?/.test(murasu.url) && murasu.url.includes('eventid=1001346') && murasu.lon === 80.2 && murasu.lat === 15.8, 'the GDACS report link (https) and the point position', [murasu.url, murasu.lon, murasu.lat]);
ok(/maximum wind speed of 157 km\/h/.test(murasu.severity) && murasu.via === 'api' && murasu.retrievedAt === '2026-11-28T05:59:00.000Z', 'severity text, the channel and the retrieval time', murasu.severity);
const europe = at('DR1018332', or.events);
ok(europe.countries.length === 26 && europe.countries.includes('BIH') && europe.countries.includes('UKR') && europe.countryNames.includes('Bosnia & Herzegovina'), 'a multi-country event keeps all 26 countries from affectedcountries', europe.countries.length);
const champi = at('TC1001338', or.events);
ok(champi.level === 'Red' && champi.episodeLevel === 'Green' && P.evolutionText(champi) === 'Red at its peak, down to Green in the latest update (46 updates)', 'how the alert evolved: highest level, then the latest update’s', P.evolutionText(champi));
ok(P.evolutionText(at('EQ1573141', or.events)) === '', 'an earthquake’s episode id is not a count of updates: nothing to add to its level', P.evolutionText(at('EQ1573141', or.events)));
ok(P.evolutionText(at('DR1018332', or.events)) === 'Orange in the latest update, its highest so far (28 updates)' && P.evolutionText({ ...at('DR1018332', or.events), level: 'Green', episodeLevel: 'Green' }) === 'Green at every update (28 updates)', 'an alert that never went down says so', P.evolutionText(at('DR1018332', or.events)));
const flood = at('FL1104121', or.events);
ok(flood.severity === undefined, 'a flood’s "Magnitude 0" severity says nothing and is dropped', flood.severity);
ok(P.parseApiEvents(null).events.length === 0 && P.parseApiEvents({ features: 'x' }).events.length === 0 && P.parseApiFeature({ properties: { eventtype: 'EQ', eventid: 1.5, alertlevel: 'Red', fromdate: '2026-11-01T00:00:00' } }) === undefined, 'a malformed answer gives no events rather than an error; a fractional id is not an id');
ok(P.gdacsDate('2026-11-28T02:55:35') === '2026-11-28T02:55:35.000Z' && P.gdacsDate('Sat, 28 Nov 2026 02:55:35 GMT') === '2026-11-28T02:55:35.000Z' && P.gdacsDate('soon') === undefined && P.gdacsDate('1066-10-14T09:00:00') === undefined, 'both GDACS date forms; text and implausible years are not dates');
ok(P.gdacsDate('2026-11-26T10:26:03.81') === '2026-11-26T10:26:03.810Z', 'a modification time with two decimals of a second (as GDACS wrote Krakatau’s on 28 Nov 2026)', P.gdacsDate('2026-11-26T10:26:03.81'));
// The API's times have no zone and are UTC. On a machine set to UTC that cannot be told from local
// time, so the parser is tried with the clock set to India (UTC+5:30) as well.
{
  const tz = process.env.TZ; process.env.TZ = 'Asia/Kolkata';
  const inIndia = [P.gdacsDate('2026-11-28T02:55:35'), P.parseApiFeature({ properties: { eventtype: 'EQ', eventid: 1, alertlevel: 'Green', fromdate: '2026-11-28T02:55:35', todate: '2026-11-28T02:55:35' } })?.from];
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  ok(inIndia.every((x) => x === '2026-11-28T02:55:35.000Z'), 'on a machine whose clock is not set to UTC, GDACS’s times are still read as UTC', inIndia);
}
// Two shapes seen in the live answer of 28 Nov 2026: POLO-26 had an empty iso3 and its country only in
// affectedcountries; SIMON-26 had no affectedcountries, its country only in iso3 and "country".
ok(P.parseApiFeature({ properties: { eventtype: 'DR', eventid: 1023877, alertlevel: 'Orange', fromdate: '2026-05-01T00:00:00', todate: '2026-11-20T00:00:00', name: 'Drought in Aruba, , Brazil, Colombia, Costa Rica, , French Guiana' } })?.name === 'Drought in Aruba, Brazil, Colombia, Costa Rica, French Guiana' && P.tidyName('Drought in , Brazil, ') === 'Drought in Brazil' && P.tidyName('Off E. Coast Of N. Island, N.Z.') === 'Off E. Coast Of N. Island, N.Z.', 'empty places in a GDACS name are dropped (seen live on 29 Nov 2026), and nothing else changes');
const polo = P.parseApiFeature({ geometry: { type: 'Point', coordinates: [-104.4, 18.1] }, properties: { eventtype: 'TC', eventid: 1001325, episodeid: 38, eventname: 'POLO-26', name: 'Tropical Cyclone POLO-26', alertlevel: 'Red', alertscore: 3, episodealertlevel: 'Green', iscurrent: 'false', country: 'Mexico', iso3: '', affectedcountries: [{ iso2: 'MX', iso3: 'MEX', countryname: 'Mexico' }], fromdate: '2026-09-21T03:00:00', todate: '2026-09-30T03:00:00', datemodified: '2026-10-01T05:00:43', url: { report: 'https://www.gdacs.org/report.aspx?eventid=1001325&episodeid=38&eventtype=TC' } } });
const simon = P.parseApiFeature({ geometry: { type: 'Point', coordinates: [-106.7, 17.9] }, properties: { eventtype: 'TC', eventid: 1001335, episodeid: 38, eventname: 'SIMON-26', alertlevel: 'Orange', episodealertlevel: 'Green', iscurrent: 'false', country: 'México', iso3: 'MEX', affectedcountries: [], fromdate: '2026-10-07T15:00:00', todate: '2026-10-16T21:00:00', datemodified: '2026-10-17T17:37:52' } });
ok(polo?.countries.join() === 'MEX' && polo.countryNames.join() === 'Mexico' && simon?.countries.join() === 'MEX' && simon.countryNames.join() === 'México', 'a country given only in affectedcountries, or only in iso3, is read either way', [polo?.countries, simon?.countries, simon?.countryNames]);
const trimmed = P.trimFeature(orRaw.features[0]);
ok(P.parseApiFeature(trimmed)?.id === P.parseApiFeature(orRaw.features[0])?.id && !('htmldescription' in trimmed.properties), 'the cached copy keeps every field the parser reads and drops the rest');

// ───────────────────────── Parsing: RSS ─────────────────────────
console.log('GDACS RSS');
const G = await imp('server/graph.ts');
const tc = P.parseRssEvents(fx('rss-tc-3m.xml'), H.resolveCountry, '2026-11-28T05:00:00.000Z');
ok(tc.events.length === 7 && tc.skipped === 1, 'cyclone feed: seven events read, the broken item skipped', { n: tc.events.length, skipped: tc.skipped });
const mu = at('TC1001346', tc.events);
ok(mu.exposure?.people === 1506050 && /winds of 120 km\/h or more/.test(mu.exposure.measure) && mu.exposure.asOf === '2026-11-04T06:01:20.000Z', 'cyclone exposure: people in hurricane-force winds, with the update it belongs to', mu.exposure);
const akvan = at('TC1001351', tc.events);
ok(akvan.exposure?.people === 0 && akvan.exposure.wider?.people === 11_670_000 && /tropical-storm/.test(akvan.exposure.wider.measure), 'the wider figure (people in tropical-storm winds) is read from GDACS’s words', akvan.exposure);
ok(P.exposureText(akvan.exposure) === '0 people in winds of 120 km/h or more (Category 1 or stronger); 11.7 million people in tropical-storm winds', 'exposure in words', P.exposureText(akvan.exposure));
const nameless = at('TC1001352', tc.events);
ok(nameless.countries.length === 0 && P.placeText(nameless) === 'no country named' && nameless.name === 'Tropical Cyclone 03-20262027-27', 'a storm at sea names no country, and says so', [nameless.countries, P.placeText(nameless)]);
const infa = at('TC1001343', tc.events);
ok(infa.countries.sort().join() === 'JPN,MHL' && infa.countryNames.length === 2, 'a two-country list is split into both countries', infa.countries);
const eq = P.parseRssEvents(fx('rss-eq-3m.xml'), H.resolveCountry);
const china = at('EQ1573141', eq.events);
ok(china.exposure?.people === 11314 && china.exposure.measure === 'people in shaking of intensity VII or stronger (Modified Mercalli scale)', 'earthquake exposure: people in strong shaking (MMI VII or more)', china.exposure);
const cur = P.parseRssEvents(fx('rss-current.xml'), H.resolveCountry, '2026-11-28T05:30:00.000Z');
ok(cur.events.length === 10 && cur.skipped === 1 && cur.published === '2026-11-28T05:25:02.000Z', 'current-events feed: events read, the broken item skipped, the channel date kept', { n: cur.events.length, skipped: cur.skipped, published: cur.published });
const eurRss = at('DR1018332', cur.events);
ok(eurRss.countries.length === 26 && eurRss.countries.includes('BIH') && eurRss.countryNames.length === 26, 'the RSS country list ("Bosnia & Herzegovina", a trailing comma) resolves to 26 countries', eurRss.countries.length);
const congo = at('DR1018344', cur.events);
ok(congo.countries.includes('COG') && congo.countries.includes('COD') && congo.countries.includes('AGO'), '“Republic of Congo” and “Democratic Republic of Congo” are told apart', congo.countries);
const sumbawa = at('EQ1579362', cur.events);
ok(sumbawa.countryNames.join() === 'South Of Sumbawa, Indonesia' && sumbawa.countries.join() === 'IDN', 'a place with a comma stays one place; the country in it still counts', [sumbawa.countryNames, sumbawa.countries]);
const revilla = at('EQ1579445', cur.events);
ok(revilla.countries.length === 0 && revilla.exposure === undefined, 'an offshore region has no country; "in MMI -" is not an exposure figure', revilla);
ok(at('FL1104216', cur.events).exposure === undefined, 'flood "population" lines (deaths mixed with displaced) are not shown as exposure');
ok(P.parseRssEvents(42).events.length === 0 && P.parseRssEvents('<rss><channel></channel></rss>').events.length === 0, 'something that is not a feed gives no events');
ok(P.peopleNumber('11.67 million') === 11_670_000 && P.peopleNumber('10 thousand') === 10_000 && P.peopleNumber('847') === 847 && P.peopleNumber('none') === undefined, 'GDACS’s people counts in words');
ok(P.fmtPeople(1506050) === '1.5 million' && P.fmtPeople(11314) === '11 thousand' && P.fmtPeople(2131) === '2.1 thousand' && P.fmtPeople(953) === '953' && P.fmtPeople(13_050_328) === '13.1 million' && P.fmtPeople(250_000_000) === '250 million', 'people counts written plainly');

// ───────────────────────── Merging and the rules ─────────────────────────
console.log('What is listed');
const g90 = P.parseApiEvents(fxJson('api-green-90d.json').features).events;
const gRecent = P.parseApiEvents(fxJson('api-green-recent.json').features).events;
const merged = P.mergeEvents([...g90, ...gRecent, ...or.events], [...tc.events, ...eq.events]);
ok(at('TC1001346', merged).via === 'api' && at('TC1001346', merged).exposure?.people === 1506050, 'the API record is kept and the RSS adds its exposure figure', at('TC1001346', merged));
ok(at('TC1001347', merged)?.via === 'rss', 'an event only the RSS has stands in (the API list did not hold it)');
// An old copy of the event search (kept while the search does not answer) and a later update in the RSS.
const apiOrange = { ...murasu, level: 'Orange', episodeLevel: 'Orange' };
const upd = { ...at('TC1001346', tc.events), level: 'Red', episodeLevel: 'Red', episodeId: 11, modified: '2026-11-05T06:00:00.000Z', to: '2026-11-04T06:00:00.000Z', countries: ['IND', 'BGD'], countryNames: ['India', 'Bangladesh'], exposure: { people: 2_000_000, measure: 'people in winds of 120 km/h or more (Category 1 or stronger)', asOf: '2026-11-05T06:00:00.000Z' } };
const m2 = P.mergeEvents([apiOrange], [upd]);
ok(m2.length === 1 && m2[0].level === 'Red' && m2[0].episodeId === 11 && m2[0].to === upd.to && m2[0].modified === upd.modified && m2[0].via === 'rss' && m2[0].countries.join() === 'IND,BGD' && m2[0].exposure.people === 2_000_000 && m2[0].name === murasu.name, 'a later update in the RSS wins over an older copy of the search: its level, dates and figures, with the search’s name and countries kept and a new country added', m2[0]);
const m3 = P.mergeEvents([apiOrange], [{ ...upd, modified: '2026-11-01T00:00:00.000Z' }]);
ok(m3[0].level === 'Orange' && m3[0].via === 'api' && m3[0].countries.join() === 'IND' && m3[0].exposure?.people === 2_000_000, 'an older RSS copy changes nothing but adds the exposure figure the search lacks', m3[0]);
ok(merged.filter((e: any) => e.id === 'DR1018332').length === 1, 'one record per event');
const wf = at('WF1034114', merged);
ok(wf && P.isNoise(wf) && !P.keepForList(wf, NOW), 'Green forest-fire notices are noise: never listed');
ok(!P.keepForList(at('WF1030252', merged), NOW) && P.within(at('WF1030252', merged), NOW, 120), 'an Orange forest fire last updated 95 days ago is off the 30-day list');
ok(P.keepForList(murasu, NOW) && P.groupOf(murasu, NOW) === 'recent', 'a Red cyclone that ended 25 days ago is listed as recent');
ok(P.isOngoing(europe, NOW) && P.groupOf(europe, NOW) === 'current', 'a drought GDACS assessed in the last 30 days is going on, though GDACS does not mark it current');
ok(!P.isOngoing(at('DR1027465', merged), NOW) && !P.keepForList(at('DR1027465', merged), NOW), 'a drought last assessed two months ago is not going on, nor listed');
ok(P.keepForList(at('EQ1579665', merged), NOW) && P.groupOf(at('EQ1579665', merged), NOW) === 'green', 'a current Green earthquake is listed with the Green alerts');
ok(!P.keepForList(at('EQ1578954', merged), NOW), 'a Green earthquake that is no longer current is not listed (it stays in the country’s 90 days)');
ok(P.keepForList(at('DR1027575', merged), NOW), 'an ongoing Green drought is listed');
const list = P.sortForList(merged.filter((e: any) => P.keepForList(e, NOW)), NOW);
const groups = list.map((e: any) => P.groupOf(e, NOW));
ok(groups.indexOf('recent') > groups.lastIndexOf('current') && groups.indexOf('green') > groups.lastIndexOf('recent'), 'current Red and Orange first, then recent ones, then Green', groups);
ok(list.filter((e: any) => P.groupOf(e, NOW) === 'recent').map((e: any) => e.level).join() === 'Red', 'recent: Red before Orange (only MURASU-26 is recent)', list.filter((e: any) => P.groupOf(e, NOW) === 'recent').map((e: any) => e.id));
ok(P.pointLabel(murasu) === 'Red · Tropical cyclone MURASU-26 · India' && P.pointLabel(europe) === 'Orange · Drought: Europe-2026 · Albania, Austria and 24 more', 'labels read “level · what · where”', [P.pointLabel(murasu), P.pointLabel(europe)]);
ok(P.displayTitle(at('EQ1573141', merged)) === 'Earthquake M 7.0' && P.displayTitle(at('VO1000152', merged)) === 'Eruption of Kanlaon' && P.displayTitle(flood) === 'Flood', 'titles by type');
ok(P.dateText(murasu, NOW) === '1 Nov – 3 Nov 2026' && P.dateText(at('EQ1573141', merged), NOW) === '22 Oct 2026, 14:33 UTC' && P.dateText(europe, NOW) === 'since 21 Dec 2025, last assessed 25 Nov 2026', 'dates in UTC: a span, an instant, an ongoing drought', [P.dateText(murasu, NOW), P.dateText(at('EQ1573141', merged), NOW), P.dateText(europe, NOW)]);
const oneDayFlood = { ...flood, from: '2026-11-25T01:00:00.000Z', to: '2026-11-25T01:00:00.000Z' };
ok(P.dateText(oneDayFlood, NOW) === '25 Nov 2026' && P.latestDate(oneDayFlood) === '2026-11-25' && P.dateText(at('VO1000152', merged), NOW) === '10 Oct 2026, 05:58 UTC', 'a one-day flood is dated by the day, without GDACS’s 01:00 that is no time; an eruption keeps its time', [P.dateText(oneDayFlood, NOW), P.dateText(at('VO1000152', merged), NOW)]);
const champi5 = at('TC1001338', merged);
ok(champi5.countries.length === 5 && P.exposureText(champi5.exposure, champi5.countries.length).endsWith('(all 5 countries together)') && !P.exposureText(murasu.exposure ?? at('TC1001346', merged).exposure, 1).includes('together'), 'a storm over five countries: its people-exposed figure says it is all of them together, not one country’s', P.exposureText(champi5.exposure, champi5.countries.length));

console.log('Country layer');
const lay = P.highestByCountry(merged, NOW, 30);
ok(lay.values.IND === 'red', 'India: the Red cyclone of 1–3 Nov beats the Green drought', lay.values.IND);
ok(lay.values.DEU === 'orange' && lay.values.ITA === 'orange', 'Germany and Italy: the Orange drought; Italy’s Green flood does not lower it', [lay.values.DEU, lay.values.ITA]);
ok(lay.values.JPN === 'green', 'Japan: only Green alerts in 30 days (the Red cyclone CHAMPI-26 ended 34 days ago)', lay.values.JPN);
ok(!lay.values.CHN && !lay.values.PHL, 'China’s Orange earthquake (37 days ago) and the Philippines’ Orange eruption (49 days ago) are outside the 30 days', [lay.values.CHN, lay.values.PHL]);
ok(lay.byIso.IND[0].id === 'TC1001346', 'the events behind a country, strongest first', lay.byIso.IND.map((e: any) => e.id));

console.log('Country window (90 days)');
const jpn = P.forCountry(merged, 'JPN', NOW, 90);
ok(jpn.some((e: any) => e.id === 'TC1001338') && jpn.some((e: any) => e.id === 'TC1001347') && jpn.some((e: any) => e.id === 'EQ1579665'), 'Japan in 90 days: the Red cyclone CHAMPI-26, the Green cyclone CEMPAKA-26 and the current Green earthquake', jpn.map((e: any) => e.id));
ok(!jpn.some((e: any) => e.id === 'EQ1554552'), 'Japan’s Orange earthquake of 28 Jul (123 days ago) is outside the window');
ok(jpn[0].level === 'Red', 'strongest first', jpn.map((e: any) => e.level));
ok(P.forCountry(merged, 'ISL', NOW, 90).length === 0, 'a country with no alert in 90 days gets an empty list');
ok(!P.forCountry(merged, 'SRB', NOW, 90).some((e: any) => e.type === 'WF') && P.forCountry(merged, 'SRB', NOW, 90).some((e: any) => e.id === 'DR1018332'), 'Serbia: the drought, not the forest fire of 95 days ago');

// ───────────────────────── Changes ─────────────────────────
console.log('Change feed: new Orange and Red alerts, and upgrades');
ok(Ch.CHANGE_KINDS.hazard?.label === 'Disaster alerts' && !!Ch.CHANGE_KINDS.hazard.icon, 'the kind "hazard" is registered, so alert rules can pick it');
const first = P.alertChanges(merged, {}, NOW);
ok(first.changes.every((c: any) => c.level !== 'Green') && first.changes.some((c: any) => c.key === 'hazard:TC1001346:Red') && first.changes.some((c: any) => c.key === 'hazard:DR1018332:Orange'), 'one change per listed Orange or Red alert, keyed by event and level', first.changes.map((c: any) => c.key));
ok(!first.changes.some((c: any) => c.event.id === 'TC1001338'), 'an alert off the 30-day list is not announced');
const up = { ...europe, level: 'Red', episodeLevel: 'Red', modified: '2026-11-28T05:00:00.000Z' };
const second = P.alertChanges([up], first.peaks, NOW);
ok(second.changes.length === 1 && second.changes[0].key === 'hazard:DR1018332:Red' && second.changes[0].upgrade && second.changes[0].previous === 'Orange', 'Orange → Red is a new change with its own key', second.changes);
const down = P.alertChanges([{ ...europe, level: 'Orange' }], second.peaks, NOW);
ok(down.changes.length === 1 && down.changes[0].key === 'hazard:DR1018332:Red' && !down.changes[0].upgrade, 'a downgrade keeps the highest key, so it is not news');
const g2o = P.alertChanges([{ ...at('EQ1579665', merged), level: 'Orange', modified: '2026-11-28T04:00:00.000Z' }], { EQ1579665: 'Green' }, NOW);
ok(g2o.changes[0]?.key === 'hazard:EQ1579665:Orange' && g2o.changes[0].upgrade && g2o.changes[0].previous === 'Green', 'Green → Orange is an upgrade too', g2o.changes[0]);
const asChange = H.toChange(second.changes[0], NOW);
ok(asChange.kind === 'hazard' && asChange.importance === 8 && asChange.sourceId === 'gdacs' && asChange.quality === 'estimate' && asChange.grp === 'hazard:DR1018332', 'a Red alert matters 8, is an estimate from GDACS, grouped with its earlier versions', asChange);
ok(asChange.entityIds.includes('country:DEU') && asChange.entityIds.includes('country:UKR') && asChange.entityIds.length === 26, 'it concerns every affected country (alerts for countries a reader follows)', asChange.entityIds.length);
ok(/^Disaster alert raised to Red \(was Orange\): Drought: Europe-2026 — Albania, Austria, Bosnia & Herzegovina and 23 more$/.test(asChange.title) && /official warnings/.test(asChange.detail), 'the title says it was raised; the detail says to follow official warnings', asChange.title);
ok(H.toChange(first.changes.find((c: any) => c.key === 'hazard:DR1018332:Orange'), NOW).importance === 6, 'an Orange alert matters 6');
// Through the module: the first run records a silent baseline, later runs only what is new.
H._test.setNow(NOW);
seed(H.GDACS_KEYS.orangeRed, orRaw); seed(H.GDACS_KEYS.greenNow, fxJson('api-green-recent.json')); await seedBlocks();
seed(H.GDACS_KEYS.rssEq, fx('rss-eq-3m.xml')); seed(H.GDACS_KEYS.rssTc, fx('rss-tc-3m.xml')); seed(H.GDACS_KEYS.cems, fxJson('cems-activations.json'));
const s1 = await H._test.refresh();
const feedNote = (st: any, id: string) => st.feeds.find((f: any) => f.id === id)?.note;
ok(/^5 record\(s\) could not be read/.test(feedNote(s1, 'api-orange-red')) && /^1 record\(s\)/.test(feedNote(s1, 'rss-tc')) && feedNote(s1, 'api-green') === undefined, 'records that could not be read are counted on their own feed’s row', s1.feeds.map((f: any) => [f.id, f.note]));
const r1 = H.afterRefresh(s1);
ok(r1.baseline === true && r1.recorded === 0, 'first run: a silent baseline, so starting the terminal floods no one', r1);
const raw2 = JSON.parse(JSON.stringify(orRaw));
const fEur = raw2.features.find((f: any) => f.properties?.eventid === 1018332);
Object.assign(fEur.properties, { alertlevel: 'Red', episodealertlevel: 'Red', datemodified: '2026-11-28T05:30:00' });
const fNew = JSON.parse(JSON.stringify(raw2.features.find((f: any) => f.properties?.eventid === 1573141)));
Object.assign(fNew.properties, { eventid: 1580001, episodeid: 1750001, fromdate: '2026-11-28T04:10:00', todate: '2026-11-28T04:10:00', datemodified: '2026-11-28T04:50:00', iscurrent: 'true', country: 'Japan', iso3: 'JPN', affectedcountries: [{ iso2: 'JP', iso3: 'JPN', countryname: 'Japan' }] });
const fLate = JSON.parse(JSON.stringify(fNew));
Object.assign(fLate.properties, { eventid: 1580002, fromdate: '2026-11-10T04:10:00', todate: '2026-11-10T04:10:00', datemodified: '2026-11-11T00:00:00', iscurrent: 'false' });
raw2.features.push(fNew, fLate);
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw2);
const r2 = H.afterRefresh(await H._test.refresh());
const recorded = Ch.recentChanges({ kinds: ['hazard'] });
ok(r2.recorded === 2 && recorded.some((c: any) => c.key === 'hazard:DR1018332:Red') && recorded.some((c: any) => c.key === 'hazard:EQ1580001:Orange'), 'second run: the upgrade and the new Orange earthquake are recorded', { r2, keys: recorded.map((c: any) => c.key) });
ok(!recorded.some((c: any) => c.key.startsWith('hazard:EQ1580002')), 'an Orange alert that shows up late (last changed 17 days ago) is listed but not announced');
ok(Ch.changesFor(['country:JPN']).some((c: any) => c.key === 'hazard:EQ1580001:Orange'), 'the new alert is filed under Japan, where a rule watching Japan finds it');
const r3 = H.afterRefresh(await H._test.refresh());
ok(r3.recorded === 0, 'the same list again records nothing', r3);
// GDACS updates the late alert (a new assessment, same level): it was listed before, so still not news.
const raw3 = JSON.parse(JSON.stringify(raw2));
const fLate3 = raw3.features.find((f: any) => f.properties?.eventid === 1580002);
Object.assign(fLate3.properties, { datemodified: '2026-11-28T03:00:00' });
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw3);
const r4 = H.afterRefresh(await H._test.refresh());
ok(r4.recorded === 0 && !Ch.recentChanges({ kinds: ['hazard'] }).some((c: any) => c.key.startsWith('hazard:EQ1580002')), 'an update of an alert that was listed but not news, at the same level, is not news either', r4);
Object.assign(fLate3.properties, { alertlevel: 'Red', episodealertlevel: 'Red', datemodified: '2026-11-28T04:00:00' });
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw3);
const r5 = H.afterRefresh(await H._test.refresh());
const up5 = Ch.recentChanges({ kinds: ['hazard'] }).find((c: any) => c.key === 'hazard:EQ1580002:Red');
ok(r5.recorded === 1 && up5 && /raised to Red \(was Orange\)/.test(up5.title) && up5.importance === 8, 'raising that alert to Red is news', { r5, up5 });

// ───────────────────────── The module: overlay, layer, routes ─────────────────────────
console.log('Overlay "disasters"');
const SEEDED_AT = new Date(Date.now() - 60_000).toISOString();
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, orRaw, SEEDED_AT);
H._test.setNow(NOW);
ok(R.overlayIds().includes('disasters') && R.overlayIds().includes('quakes'), 'the overlay registers itself next to the earthquakes');
const via = await R.overlaysData(['disasters']);
const ov = via.overlays.disasters;
ok(ov && !Object.keys(via.errors).length && ov.categories.map((c: any) => c.key).join() === 'red,orange,green', 'served through the registry, categories strongest first', via.errors);
const pt = ov.points.find((p: any) => p.id === 'TC1001346');
ok(pt && pt.label === 'Red · Tropical cyclone MURASU-26 · India' && pt.level === 'red' && pt.size === 3 && pt.entityId === 'country:IND' && pt.sourceId === 'gdacs' && /^https:\/\/www\.gdacs\.org\//.test(pt.url), 'a point: label, level, size, the country it opens, its source and the GDACS report', pt);
ok(/1 Nov – 3 Nov 2026/.test(pt.detail) && /1\.5 million people in winds of 120 km\/h or more/.test(pt.detail) && /GDACS estimate/.test(pt.detail), 'the detail has the dates, the severity and the exposure, marked as GDACS’s estimate', pt.detail);
ok(ov.points[0].level !== 'green' && ov.points.at(-1).level === 'green', 'most important first: Orange and Red before Green', ov.points.map((p: any) => p.level));
const ptEu = ov.points.find((p: any) => p.id === 'DR1018332');
ok(ptEu?.when === '2026-11-25' && pt.when === '2026-11-03T06:00:00.000Z' && /1,121,702 km²/.test(ptEu.detail) && !/km2/.test(ptEu.detail), 'a drought is dated by the day (no made-up time), a cyclone by its advisory time; areas are grouped, in km²', [ptEu?.when, pt.when, ptEu?.detail]);
ok(!ov.points.some((p: any) => p.id === 'WF1034114' || p.id === 'TC1001338'), 'no Green forest fire, nothing off the 30-day list');
ok(ov.sizeLabel === 'GDACS alert level (Green 1, Orange 2, Red 3)' && /Green forest-fire notices are left out/.test(ov.note) && /not a replacement for official warnings/.test(ov.note), 'says what size measures, what is left out, and that alerts are estimates', ov.note);
ok(ov.fetchedAt === SEEDED_AT && ov.stale === false && ov.sourceIds.join() === 'gdacs', 'retrieval time of the list, not stale, its source', [ov.fetchedAt, ov.stale]);

console.log('Layer "hazards"');
const layer: any = await R.registeredLayer('hazards', {});
ok(layer && layer.kind === 'ordinal' && layer.categories.map((c: any) => c.key).join() === 'red,orange,green,none', 'an ordinal layer: red, orange, green, none', layer?.categories);
ok(layer.values.IND === 'red' && layer.values.DEU === 'orange' && layer.values.JPN === 'green', 'highest level per country in 30 days', [layer.values.IND, layer.values.DEU, layer.values.JPN]);
ok(layer.values.ISL === 'none' && layer.values.FRA === 'orange', 'with the full record a country without an alert is “none”, not “no data”', [layer.values.ISL, layer.values.FRA]);
ok(/^Red: Tropical cyclone MURASU-26 \(1 Nov – 3 Nov 2026\)/.test(layer.detail.IND) && /Green/.test(layer.detail.IND), 'the detail names the events behind the colour', layer.detail.IND);
ok(/Green forest-fire notices/.test(layer.note) && /not damage reports/.test(layer.note) && /highest GDACS has given it/.test(layer.note) && layer.sourceIds.join() === 'gdacs' && layer.fetchedAt === SEEDED_AT, 'the note says what the colour measures and leaves out; source and retrieval time', layer.note);
const lDef = L.LAYERS.find((l: any) => l.id === 'hazards');
ok(lDef?.group === 'security' && lDef.color.kind === 'categories' && ['red', 'orange', 'green', 'none'].every((k) => Array.isArray(lDef.color.colors[k])), 'the client layer has a light and a dark colour for each category');

console.log('Routes');
const express = (await import('express')).default;
const app = express(); const router = express.Router();
H.registerHazardRoutes(router, { start: false });
app.use('/api', router);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
const getJson = (p: string) => new Promise<{ status: number; body: any }>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { try { resolve({ status: res.statusCode || 0, body: JSON.parse(d) }); } catch (e) { reject(e); } }); }).on('error', reject);
});
seed('usgs:quakes:4.5_week', JSON.parse(fs.readFileSync(path.resolve('scripts/fixtures/map/usgs-4.5_week.json'), 'utf8')));
const all = await getJson('/api/hazards');
ok(all.status === 200 && all.body.events.length === list.length && all.body.events[0].group === 'current', 'GET /api/hazards: the listed alerts, current first', { status: all.status, n: all.body.events?.length });
ok(all.body.counts.Red === 1 && all.body.counts.Orange === 2 && all.body.counts.Green === list.length - 3 && all.body.total === all.body.events.length, 'counts by level', all.body.counts);
const ev = all.body.events.find((e: any) => e.id === 'TC1001346');
ok(ev && ev.title === 'Tropical cyclone MURASU-26' && ev.place === 'India' && ev.dates === '1 Nov – 3 Nov 2026' && ev.sourceId === 'gdacs' && ev.retrievedAt === SEEDED_AT, 'each event: title, place, dates, source and retrieval time', ev);
ok(ev.countriesView[0]?.id === 'country:IND' && ev.countriesView[0].name === 'India' && /^1\.5 million/.test(ev.exposureText), 'countries as entities; exposure in words', [ev.countriesView, ev.exposureText]);
ok(all.body.disclaimer === H.DISCLAIMER && /do not replace official warnings/.test(all.body.disclaimer), 'the GDACS disclaimer travels with the list');
ok(all.body.quakes.list.length === 4 && all.body.quakes.list[0].magnitude === 7.2 && all.body.quakes.sourceId === 'usgs-earthquakes', 'the strongest earthquakes of the week from the USGS overlay', all.body.quakes);
const onlyTc = await getJson('/api/hazards?type=tc&level=red');
ok(onlyTc.status === 200 && onlyTc.body.events.length >= 1 && onlyTc.body.events.every((e: any) => e.type === 'TC' && e.level === 'Red') && onlyTc.body.total === all.body.total, 'filters by type and level; the totals stay those of the whole list', onlyTc.body.events.map((e: any) => e.id));
ok((await getJson('/api/hazards?type=meteor')).status === 400 && (await getJson('/api/hazards?level=purple')).status === 400 && (await getJson('/api/hazards?type=constructor')).status === 400, 'an unknown type or level is refused with a plain message (and an object’s built-in names are not types)');
const jp = await getJson('/api/hazards/country/JPN');
ok(jp.status === 200 && jp.body.days === 90 && jp.body.events.some((e: any) => e.id === 'TC1001338') && !jp.body.events.some((e: any) => e.id === 'EQ1554552'), 'GET /api/hazards/country/JPN: the 90-day window', jp.body.events?.map((e: any) => e.id));
ok(jp.body.counts.Red === 1 && jp.body.complete === true && /except Green forest-fire notices/.test(jp.body.coverage), 'counts and what the window covers', [jp.body.counts, jp.body.coverage]);
const pan = await getJson('/api/hazards/country/pan');
ok(pan.status === 200 && pan.body.events.find((e: any) => e.id === 'EQ1570339')?.mapping?.[0]?.code === 'EMSR934' && pan.body.mapping.some((a: any) => a.code === 'EMSR934'), 'Panama: the earthquake links to the satellite mapping activated for it', pan.body.events?.map((e: any) => [e.id, e.mapping]));
ok(pan.body.events.find((e: any) => e.id === 'EQ1570339')?.mapping?.[0]?.citation === 'Copernicus Emergency Management Service (© 2026 European Union), EMSR934' && pan.body.mapping.find((a: any) => a.code === 'EMSR934')?.citation === pan.body.events.find((e: any) => e.id === 'EQ1570339')?.mapping?.[0]?.citation, '…with the credit for that activation, on the event and in the country’s list');
const isl = await getJson('/api/hazards/country/ISL');
ok(isl.status === 200 && isl.body.events.length === 0 && isl.body.complete === true, 'Iceland: no alerts in 90 days, and the record is complete (so the page can say exactly that)');
ok((await getJson('/api/hazards/country/JAPAN')).status === 400, 'a code that is not three letters is refused');
const zzz = await getJson('/api/hazards/country/ZZZ');
ok(zzz.status === 404 && /No country or territory has the code ZZZ/.test(zzz.body.error), 'a three-letter code that is no country is refused, not answered with “no alerts”', zzz);
ok(isl.body.parts?.orangeRed === true && isl.body.parts.greenNow === true && isl.body.parts.green90 === true && all.body.parts?.orangeRed === true, 'both routes say which lists are complete (the profile words its “none” from them)', isl.body.parts);
const exCh = all.body.events.find((e: any) => e.id === 'DR1018332');
ok(ev.exposureText && !/together/.test(ev.exposureText) && exCh && exCh.countries.length === 26, 'a one-country event’s exposure reads plainly', ev.exposureText);

console.log('Copernicus EMS');
const acts = P.parseActivations(fxJson('cems-activations.json'), H.resolveCountry);
ok(acts.length === 6 && acts[0].code === 'EMSR937' && acts.every((a: any) => /^EMSR\d+$/.test(a.code)), 'rapid-mapping activations read, newest first; a bad code and a bad date are skipped', acts.map((a: any) => a.code));
ok(!acts.some((a: any) => a.code === 'EMSN241'), 'a risk-and-recovery activation (EMSN241, a recovery study of a Norwegian wildfire) is not damage mapping of an emergency: left out');
const e934 = at('EMSR934', acts.map((a: any) => ({ ...a, id: a.code })));
ok(e934.countries.join() === 'PAN' && e934.category === 'earthquake' && e934.activated === '2026-10-09T23:19:00.000Z' && e934.url === 'https://mapping.emergency.copernicus.eu/activations/EMSR934/' && Math.abs(e934.lon + 80.67) < 0.01, 'country, kind, time, link and position', e934);
ok(e934.citation === 'Copernicus Emergency Management Service (© 2026 European Union), EMSR934', 'each activation carries the credit the citation guidelines ask for one activation', e934.citation);
ok(P.mappingFor(at('EQ1570339', merged), acts).map((a: any) => a.code).join() === 'EMSR934' && P.mappingFor(murasu, acts).length === 0, 'matched to the GDACS event of the same kind, country and dates only');
// The API writes the volcano category "volcan" (seen on 29 Nov 2026). An eruption of Fuego in GDACS's
// shape (synthetic: the fixture has no Guatemalan eruption) is matched to the real EMSR912.
const fuego = { ...at('VO1000152', merged), id: 'VO1000999', eventId: 1000999, eventName: 'Fuego', countries: ['GTM'], countryNames: ['Guatemala'], from: '2026-08-03T07:00:00.000Z', to: '2026-08-03T07:00:00.000Z' };
ok(acts.find((a: any) => a.code === 'EMSR912')?.category === 'volcan' && P.mappingFor(fuego, acts).map((a: any) => a.code).join() === 'EMSR912', 'a volcano activation (category “volcan”, as the API writes it) is matched to an eruption in the same country at the time', P.mappingFor(fuego, acts).map((a: any) => a.code));
ok(H.mappingCredit(NOW) === 'Copernicus Emergency Management Service On-Demand Mapping (© European Union, 2012–2026)', 'credited as the provider’s citation guidelines ask', H.mappingCredit(NOW));
ok(H.mappingCredit(Date.parse('2027-01-01T00:30:00Z')).endsWith('2012–2027)') && H.mappingCredit(Date.parse('2026-12-31T23:30:00Z')).endsWith('2012–2026)'), 'the year in the credit is worked out for each answer: 2027 once the clock passes New Year, without a restart');

console.log('Provenance, staleness and the fallback');
ok(C.SOURCES.some((s: any) => s.id === 'gdacs' && /CC BY 4\.0/.test(s.license) && /automated estimates/.test(s.license)) && C.SOURCES.some((s: any) => s.id === 'cems-rapid-mapping' && s.license), 'both sources are registered with their terms');
ok(all.body.events.every((e: any) => e.sourceId === 'gdacs' && e.retrievedAt && e.url.startsWith('https://www.gdacs.org/')), 'every listed alert names its source, its retrieval time and its GDACS page');
// A copy two hours old, and GDACS not answering: the copy is served, marked stale.
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, orRaw, new Date(Date.now() - 2 * 3600_000).toISOString());
await Cache._test.forget(H.GDACS_KEYS.rssCurrent); seed(H.GDACS_KEYS.rssCurrent, fx('rss-current.xml'));
const stale = await H._test.refresh();
ok(stale.stale === true && stale.mode === 'api' && stale.events.some((e: any) => e.id === 'TC1001346'), 'an old copy that could not be refreshed is used and marked stale', { stale: stale.stale, mode: stale.mode });
ok(stale.feeds.some((f: any) => f.id === 'rss-current' && f.ok), 'while the event search is old, the RSS list of current events is read as well');
// No copy of the API's lists at all: the RSS feeds stand in, and say so.
H._test.reset(); for (const k of [H.GDACS_KEYS.orangeRed, H.GDACS_KEYS.greenNow]) { await Cache._test.forget(k); unseed(k); } await clearBlocks();
Cache.retryFailedNow('gdacs');
const fb = await H._test.refresh();
ok(fb.mode === 'rss' && fb.complete === false && fb.events.some((e: any) => e.id === 'DR1018332') && fb.events.some((e: any) => e.id === 'TC1001346'), 'without the event search, the list comes from the RSS feeds', { mode: fb.mode, n: fb.events.length });
const fbLayer: any = await H.hazardLayer();
ok(!Object.values(fbLayer.values).includes('none') && !fbLayer.categories.some((c: any) => c.key === 'none') && /did not answer/.test(fbLayer.note), 'with a partial record no country is called “none” (nor does the legend offer it), and the note says why', fbLayer.note);
const fbJp = await getJson('/api/hazards/country/ISL');
ok(fbJp.body.complete === false && /may be missing/.test(fbJp.body.coverage), 'the country route says its list may be incomplete', fbJp.body.coverage);
// GDACS's rss.xml lists only the larger Green earthquakes (5 of the 46 current ones on 29 Nov 2026).
const fbList = await getJson('/api/hazards');
const fbOverlay = await H.disastersOverlay();
ok(/except most Green earthquakes/.test(fbList.body.coverage) && /ended in the past 30 days may be missing/.test(fbList.body.coverage) && /90 days may be missing/.test(fbJp.body.coverage) && /leave out most Green earthquakes/.test(fbOverlay.note),
  'from the RSS feeds alone, the page, the profile and the map say what the feeds leave out: most Green earthquakes, and alerts that ended', [fbList.body.coverage, fbOverlay.note]);
// The 90-day list of Green alerts has not loaded: Orange and Red are complete, Green only for three days.
H._test.reset(); for (const k of [H.GDACS_KEYS.orangeRed, H.GDACS_KEYS.greenNow]) await Cache._test.forget(k);
seed(H.GDACS_KEYS.orangeRed, orRaw); seed(H.GDACS_KEYS.greenNow, fxJson('api-green-recent.json'));
Cache.retryFailedNow('gdacs');
const part = await H._test.refresh();
const isl2 = await getJson('/api/hazards/country/ISL');
ok(part.mode === 'api' && part.complete === false && part.parts.green90 === false && part.parts.orangeRed && part.parts.greenNow && isl2.body.complete === false && isl2.body.parts?.orangeRed === true && /Green alerts going on now are complete; Green alerts that ended earlier may be missing \(0 of 10 ten-day blocks/.test(isl2.body.coverage), 'without the 90-day Green list, the country route says only the Green alerts going on now are complete, and how many blocks have loaded', isl2.body.coverage);
const list2 = await getJson('/api/hazards');
ok(list2.body.complete === true && /^Every Red and Orange alert going on or ended in the past 30 days and every Green alert going on now/.test(list2.body.coverage), 'the page’s list (Red and Orange of 30 days, Green going on now) is complete without the 90-day Green list, and says so', list2.body.coverage);
ok(!Object.values(((await H.hazardLayer()) as any).values).includes('none'), '…and the layer calls no country “none”');

console.log('An outage of the event search erases nothing');
// An Orange alert (synthetic: a copy of the real Chinese earthquake, placed in Peru) seen while the
// search answers; then the search stops answering and the RSS feeds, which do not have it, stand in;
// then the search comes back with the alert raised to Red.
const KEYS = H.GDACS_KEYS;
const rawU = JSON.parse(JSON.stringify(orRaw));
const fU = JSON.parse(JSON.stringify(rawU.features.find((f: any) => f.properties?.eventid === 1573141)));
Object.assign(fU.properties, { eventid: 1580003, episodeid: 1750003, fromdate: '2026-11-27T10:00:00', todate: '2026-11-27T10:00:00', datemodified: '2026-11-27T11:00:00', iscurrent: 'true', country: 'Peru', iso3: 'PER', affectedcountries: [{ iso2: 'PE', iso3: 'PER', countryname: 'Peru' }] });
rawU.features.push(fU);
const apiRound = async (raw: any) => { H._test.reset(); for (const [k, v] of [[KEYS.orangeRed, raw], [KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v); } await seedBlocks(); return H._test.refresh(); };
const histOf = (id: string) => (Ch.kvGet('hazards:history', {}) as any)[id] || [];
H.afterRefresh(await apiRound(rawU));
ok(Ch.kvGet('hazards:peaks', {}).EQ1580003 === 'Orange' && histOf('EQ1580003').length === 1, 'an Orange alert is recorded: its highest level and the level seen', [Ch.kvGet('hazards:peaks', {}).EQ1580003, histOf('EQ1580003')]);
// Entries of alerts no longer listed: one held for 90 days whose level changed while watched, one
// held whose level never changed, one no longer held at all.
Ch.kvSet('hazards:history', { ...Ch.kvGet('hazards:history', {}), TC1001338: [{ at: '2026-10-15T00:00:00.000Z', level: 'Orange' }, { at: '2026-10-16T00:00:00.000Z', level: 'Red' }], EQ1573141: [{ at: '2026-10-22T15:00:00.000Z', level: 'Orange' }], EQ1500001: [{ at: '2026-06-01T00:00:00.000Z', level: 'Green' }] });
H._test.reset(); for (const k of [KEYS.orangeRed, KEYS.greenNow]) { await Cache._test.forget(k); unseed(k); } await clearBlocks(); Cache.retryFailedNow('gdacs');
const outage = await H._test.refresh();
H.afterRefresh(outage);
ok(outage.mode === 'rss' && !outage.events.some((e: any) => e.id === 'EQ1580003') && Ch.kvGet('hazards:peaks', {}).EQ1580003 === 'Orange' && histOf('EQ1580003').length === 1 && histOf('EQ1500001').length === 1,
  'while the list comes from the RSS feeds, which lack the alert, its level and history are kept (nothing is pruned from a partial list)', { mode: outage.mode, peak: Ch.kvGet('hazards:peaks', {}).EQ1580003 });
Object.assign(fU.properties, { alertlevel: 'Red', episodealertlevel: 'Red', datemodified: '2026-11-28T05:00:00' });
H.afterRefresh(await apiRound(rawU));
const back3 = Ch.recentChanges({ kinds: ['hazard'] }).find((c: any) => c.key === 'hazard:EQ1580003:Red');
ok(back3 && /^Disaster alert raised to Red \(was Orange\)/.test(back3.title) && histOf('EQ1580003').map((x: any) => x.level).join() === 'Orange,Red', 'back from the outage, the rise reads “raised to Red (was Orange)” and the history seen here runs Orange → Red', [back3?.title, histOf('EQ1580003')]);
ok(histOf('TC1001338').length === 2 && histOf('EQ1573141').length === 0 && histOf('EQ1500001').length === 0, 'with the list complete again, an alert no longer listed keeps its history only while held and if its level changed; the rest is dropped', Object.keys(Ch.kvGet('hazards:history', {})).length);

console.log('Every 15-minute round fetches the lists again');
// A copy taken during the last round, 15 minutes ago less the few seconds its search took, has expired
// by this round. (With a lifetime of exactly 15 minutes it was kept, and the lists were fetched only
// every other round.) The copy is shown while the fresh one loads.
const offlineFetch = globalThis.fetch;
const lastRound = new Date(Date.now() - (15 * 60 - 5) * 1000).toISOString();
H._test.reset(); Net.resetHosts(); await seedBlocks(); Cache.retryFailedNow('gdacs');
for (const [k, v] of [[KEYS.orangeRed, orRaw], [KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v, lastRound); }
const asked4: string[] = [];
globalThis.fetch = (async (u: any) => { const url = String(u); asked4.push(url); if (url.startsWith('https://www.gdacs.org/gdacsapi/')) return new Response(null, { status: 204 }); throw new Error(`network call in an offline check: ${url}`); }) as any;
const round = await H._test.refresh();
// Three requests: Orange and Red; then Green going on now, in two (earthquakes, cyclones, floods and
// volcanoes; droughts). Wait for all three, so none is left on the way into the next check.
const searched = () => ['eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=Orange;Red', 'eventlist=EQ;TC;FL;VO&alertlevel=Green', 'eventlist=DR&alertlevel=Green'].every((q) => asked4.some((u) => u.includes(q)));
for (const until = Date.now() + 8000; !searched() && Date.now() < until;) await new Promise((r) => setTimeout(r, 25));
await new Promise((r) => setTimeout(r, 200));
ok(searched() && round.fetchedAt === lastRound && round.stale === false, 'a copy from the last round is shown, and the searches are asked again', { asked: asked4, fetchedAt: round.fetchedAt });
globalThis.fetch = offlineFetch; Net.resetHosts();

console.log('Copernicus activations of 90 days, page by page');
// Synthetic pages in the API's exact shape (copies of the real EMSR936 with new codes and dates): 50
// activations of the last 50 days, then 50 reaching back past 90 days; no third page is asked for.
const actShape = fxJson('cems-activations.json').results.find((r: any) => r.code === 'EMSR936');
const act = (n: number, daysAgo: number) => ({ ...actShape, code: `EMSR${n}`, activationTime: new Date(NOW - daysAgo * 86400_000).toISOString().slice(0, 19) });
const pageOf = (offset: number) => ({ count: 1071, next: `http://mapping.emergency.copernicus.eu/activations/api/activations/?limit=50&offset=${offset + 50}`, previous: null, results: Array.from({ length: 50 }, (_, i) => (offset === 0 ? act(700 - i, 1 + i) : act(650 - i, 60 + 2 * i))) });
const asked5: string[] = [];
globalThis.fetch = (async (u: any) => { const url = String(u); asked5.push(url); if (url.startsWith('https://mapping.emergency.copernicus.eu/')) return new Response(JSON.stringify(pageOf(Number(new URL(url).searchParams.get('offset')))), { status: 200 }); throw new Error(`network call in an offline check: ${url}`); }) as any;
H._test.reset(); for (const [k, v] of [[KEYS.orangeRed, orRaw], [KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v); }
await Cache._test.forget(KEYS.cems); unseed(KEYS.cems);
const withActs = await H._test.refresh();
ok(asked5.length === 2 && /offset=0$/.test(asked5[0]) && /offset=50$/.test(asked5[1]), 'a second page is asked for when the first does not reach back 90 days, and no third once one does', asked5);
ok(withActs.mapping.length === 66 && withActs.feeds.find((f: any) => f.id === 'cems')?.count === 66, 'the activations of the past 90 days from both pages (50 + 16)', withActs.mapping.length);
globalThis.fetch = offlineFetch; Net.resetHosts();
await Cache._test.forget(KEYS.cems); seed(KEYS.cems, fxJson('cems-activations.json'));

console.log('A search that lands while a build is under way');
// The copy of the searches is from the last round: a build shows it and asks again. The answers land
// at once, while the build still waits on a slow feed (the activation list, held back here). The
// round that follows a landing waits for that build to end and builds again with the fresh answer,
// rather than joining it (which would leave the fresh answer unused until the next round).
H._test.reset(); Net.resetHosts(); Cache.retryFailedNow('');
const prevRound = new Date(Date.now() - (15 * 60 - 5) * 1000).toISOString();
for (const [k, v] of [[KEYS.orangeRed, orRaw], [KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v, prevRound); }
await Cache._test.forget(KEYS.cems); unseed(KEYS.cems);
let releaseCems: () => void = () => {};
const cemsHeld = new Promise<void>((r) => { releaseCems = r; });
globalThis.fetch = (async (u: any) => {
  const url = String(u);
  if (url.startsWith('https://mapping.emergency.copernicus.eu/')) { await cemsHeld; return new Response(fx('cems-activations.json'), { status: 200 }); }
  if (url.startsWith('https://www.gdacs.org/gdacsapi/')) return /Orange/.test(new URL(url).searchParams.get('alertlevel') || '') ? new Response(JSON.stringify(orRaw), { status: 200 }) : new Response(null, { status: 204 });
  throw new Error(`network call in an offline check: ${url}`);
}) as any;
H._test.setStarted(true);
const slowBuild = H._test.refresh();
await new Promise((r) => setTimeout(r, 2500)); // the searches land; the round that follows is due
releaseCems();
const slowState = await slowBuild;
for (const until = Date.now() + 8000; (H._test.state()?.fetchedAt ?? prevRound) === prevRound && Date.now() < until;) await new Promise((r) => setTimeout(r, 50));
await new Promise((r) => setTimeout(r, 300));
H._test.setStarted(false);
ok(slowState.fetchedAt === prevRound && H._test.state()?.fetchedAt !== prevRound && Date.parse(H._test.state()?.fetchedAt || '') > Date.parse(prevRound),
  'the build under way shows the last round’s copy; the round after the landing builds again with the fresh answer', { slow: slowState.fetchedAt, after: H._test.state()?.fetchedAt });
globalThis.fetch = offlineFetch; Net.resetHosts();
await Cache._test.forget(KEYS.cems); seed(KEYS.cems, fxJson('cems-activations.json'));
server.close();

console.log('The routes answer readers who are not signed in');
// On this branch's base, the private routes' sign-in check answers 401 to every address that reaches
// it: the hazard routes must be registered before it, as server/index.ts does.
const indexSrc = fs.readFileSync(path.resolve('server/index.ts'), 'utf8');
ok(indexSrc.indexOf('registerHazardRoutes(api);') > 0 && indexSrc.indexOf('registerHazardRoutes(api);') < indexSrc.indexOf('api.use(priv);'), 'server/index.ts registers the hazard routes before the private ones');
{
  const { priv } = await imp('server/private.ts');
  const appP = express(); const apiP = express.Router();
  H.registerHazardRoutes(apiP, { start: false }); apiP.use(priv); appP.use('/api', apiP);
  const srvP = http.createServer(appP); await new Promise<void>((r) => srvP.listen(0, '127.0.0.1', () => r()));
  const statusOf = (p: string) => new Promise<number>((resolve, reject) => { http.get({ host: '127.0.0.1', port: (srvP.address() as any).port, path: p }, (res) => { res.resume(); resolve(res.statusCode || 0); }).on('error', reject); });
  const codes = [await statusOf('/api/hazards'), await statusOf('/api/hazards/country/JPN'), await statusOf('/api/notes')];
  ok(codes[0] === 200 && codes[1] === 200 && codes[2] === 401, 'mounted that way, signed out: both hazard routes answer, a private route still asks to sign in', codes);
  srvP.close();
}

console.log('A cold start while the event search hangs');
// GDACS's event search can take a minute or more (on 28 Nov 2026 it answered "Timeout expired… max
// pool size was reached" after 60 s). The feeds must not wait behind it, and the first list must not either.
H._test.reset(); Net.resetHosts();
for (const k of Object.values(H.GDACS_KEYS) as string[]) { await Cache._test.forget(k); unseed(k); }
await clearBlocks();
Cache.retryFailedNow('');
const asked: string[] = []; const hanging: { url: string; resolve: (r: Response) => void; reject: (e: unknown) => void }[] = [];
const FEEDS: Record<string, string> = { 'rss.xml': 'rss-current.xml', 'rss_eq_3M.xml': 'rss-eq-3m.xml', 'rss_tc_3m.xml': 'rss-tc-3m.xml' };
const offline = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u); asked.push(url);
  const feed = Object.keys(FEEDS).find((f) => url.endsWith(`/xml/${f}`));
  if (feed) return new Response(fx(FEEDS[feed]), { status: 200 });
  if (url.startsWith('https://mapping.emergency.copernicus.eu/')) return new Response(fx('cems-activations.json'), { status: 200 });
  if (url.startsWith('https://www.gdacs.org/gdacsapi/')) return new Promise<Response>((resolve, reject) => { hanging.push({ url, resolve, reject }); init?.signal?.addEventListener('abort', () => reject(init.signal.reason)); });
  throw new Error(`network call in an offline check: ${url}`);
}) as any;
H._test.setFirstBudget(300);
const keepAlive = setInterval(() => {}, 1000); // the module's timers do not hold the process open (a server's would)
const t0 = Date.now();
const cold = await H._test.refresh({ wait: false });
const took = Date.now() - t0;
// The searches wait for the feeds, then for the host's 500 ms gap: the first list may be out before
// the first search is even sent. Wait for it, to see the order the host was asked in.
for (const until = Date.now() + 5000; !asked.some((u) => u.includes('/gdacsapi/')) && Date.now() < until;) await new Promise((r) => setTimeout(r, 25));
const firstSearch = asked.findIndex((u) => u.includes('/gdacsapi/'));
ok(cold.mode === 'rss' && cold.events.some((e: any) => e.id === 'DR1018332') && took < 6000, 'the first list comes from the RSS feeds within seconds', { mode: cold.mode, took });
ok(firstSearch > 0 && Object.keys(FEEDS).every((f) => { const i = asked.findIndex((u) => u.endsWith(`/xml/${f}`)); return i >= 0 && i < firstSearch; }), 'the feeds are asked before the event search, so a hanging search never holds them up', asked);
ok(cold.feeds.find((f: any) => f.id === 'api-orange-red')?.note === 'still loading' && cold.feeds.find((f: any) => f.id === 'api-orange-red')?.ok === false, 'the search is listed as still loading, not as failed', cold.feeds[0]);
// The searches answer late: the next build uses them. GDACS answers a search that finds nothing with
// 204 No Content and no body (seen on 28 Nov 2026): here, the Green droughts.
const answer = (url: string) => {
  const q = new URL(url).searchParams;
  if (/Orange/.test(q.get('alertlevel') || '')) return new Response(JSON.stringify(orRaw), { status: 200 });
  if (q.get('eventlist') === 'DR') return new Response(null, { status: 204, statusText: 'No Content' });
  return new Response(JSON.stringify(fxJson('api-green-recent.json')), { status: 200 });
};
// Two searches hold the host's two slots; the next starts when one is answered (and 500 ms after the
// last start). Which go first varies, so every request is answered as it comes, until all three are.
const searchOf = (url: string) => { const q = new URL(url).searchParams; return `${q.get('eventlist')} ${q.get('alertlevel')} ${q.get('fromDate')} ${q.get('toDate')}`; };
const answered = new Set<string>();
for (const until = Date.now() + 20_000; answered.size < 3 && Date.now() < until;) {
  for (const h of hanging.splice(0)) { h.resolve(answer(h.url)); answered.add(searchOf(h.url)); }
  await new Promise((r) => setTimeout(r, 50));
}
ok(answered.size === 3, 'all three searches were asked for and answered', [...answered]);
ok(answered.has('EQ;TC;FL;VO;DR;WF Orange;Red 2026-08-30 2026-11-29') && answered.has('EQ;TC;FL;VO Green 2026-11-23 2026-11-29') && answered.has('DR Green 2026-10-29 2026-11-29'),
  'the searches: Orange and Red of 90 days; Green going on now (earthquakes stay current about four days, so five days of them; droughts are assessed every ten days, so 30 days of those)', [...answered]);
const later = await H._test.refresh({ wait: false });
ok(later.mode === 'api' && later.events.some((e: any) => e.id === 'TC1001346' && e.via === 'api') && later.feeds.find((f: any) => f.id === 'api-orange-red')?.ok, 'once the search lands, the list comes from it', { mode: later.mode, feeds: later.feeds.map((f: any) => [f.id, f.ok, f.note]) });
ok(later.parts.greenNow === true && later.feeds.find((f: any) => f.id === 'api-green')?.ok === true, 'a search GDACS answers with 204 No Content is an empty list, not a failure', later.feeds.find((f: any) => f.id === 'api-green'));
ok(later.parts.green90 === false && later.blocks.held === 0 && /0 of 10 blocks loaded/.test(later.feeds.find((f: any) => f.id === 'api-green-90d')?.note || ''), 'the 90-day Green list is not searched by a build: its blocks load on their own', later.feeds.find((f: any) => f.id === 'api-green-90d'));
for (const h of hanging.splice(0)) h.reject(new Error('the check is over'));
globalThis.fetch = offline; H._test.setFirstBudget(5000); Net.resetHosts(); clearInterval(keepAlive);

console.log('The 90-day list of Green alerts, in ten-day blocks');
const blocks = H.greenBlocks(NOW);
ok(blocks.length === 10 && blocks[0].from === '2026-11-23' && blocks[0].to === '2026-12-03' && blocks[0].ttlSec === 86400 && blocks[1].ttlSec === 86400 && blocks[2].ttlSec === 7 * 86400 && blocks.at(-1).from === '2026-08-25' && blocks.at(-1).ttlSec === 7 * 86400 && blocks.every((b: any, i: number) => i === 0 || b.to === blocks[i - 1].from),
  'ten-day blocks fixed to the calendar cover the 90 days, newest first, each overlapping the next by a day; recent ones are searched daily, older ones weekly', blocks.map((b: any) => [b.from, b.to, b.ttlSec]));
const shifted = H.greenBlocks(NOW + 10 * 86400_000);
ok(new Set(blocks.map((b: any) => b.key)).size === 10 && blocks.every((b: any) => /^gdacs-green:block:\d$/.test(b.key)) && shifted[0].key === blocks.at(-1).key && shifted.slice(1).every((b: any, i: number) => b.key === blocks[i].key && b.from === blocks[i].from),
  'ten slots: ten days on, the block that enters the window takes the slot of the one that left, so the cache keeps ten blocks however long it runs', shifted.map((b: any) => [b.key, b.from]));
// Synthetic records in GDACS's exact shape (copies of a real Green earthquake with new ids): a block
// with 100 of them fills a page, and GDACS answers the page after with 204 No Content.
const eqShape = fxJson('api-green-recent.json').features.find((f: any) => f.properties.eventtype === 'EQ');
const synth = (n: number, day: string) => Array.from({ length: n }, (_, i) => { const f = JSON.parse(JSON.stringify(eqShape)); Object.assign(f.properties, { eventid: 1590000 + i, episodeid: 1760000 + i, iscurrent: 'false', fromdate: `${day}T0${i % 10}:00:00`, todate: `${day}T0${i % 10}:00:00`, datemodified: `${day}T0${i % 10}:30:00` }); return f; });
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const asked2: string[] = [];
let script: (q: URLSearchParams) => Response = () => new Response(null, { status: 204 });
globalThis.fetch = (async (u: any) => {
  const url = String(u); asked2.push(url);
  if (!url.startsWith('https://www.gdacs.org/gdacsapi/')) throw new Error(`network call in an offline check: ${url}`);
  return script(new URL(url).searchParams);
}) as any;
const pool = '{"message":"Timeout expired.  The timeout period elapsed prior to obtaining a connection from the pool.  This may have occurred because all pooled connections were in use and max pool size was reached."}';
script = (q) => {
  const from = q.get('fromDate'); const page = q.get('pageNumber');
  if (from === blocks[0].from) return page === '1' ? json({ type: 'FeatureCollection', features: synth(100, '2026-11-24') }) : new Response(null, { status: 204 });
  if (from === blocks[1].from) return new Response(null, { status: 204 });
  return new Response(pool, { status: 400 });
};
H._test.resetBlockFailure();
await H._test.loadGreenBlocks();
const blockOf = (url: string) => { const q = new URL(url).searchParams; return `${q.get('fromDate')} ${q.get('toDate')} p${q.get('pageNumber')}`; };
ok(asked2.map(blockOf).join() === `${blocks[0].from} ${blocks[0].to} p1,${blocks[0].from} ${blocks[0].to} p2,${blocks[1].from} ${blocks[1].to} p1,${blocks[2].from} ${blocks[2].to} p1`,
  'blocks are searched newest first, one at a time; a full page asks for the next; the first block that fails ends the run (one failing request, not ten)', asked2.map(blockOf));
const meta1 = Ch.kvGet(H._test.blocksKv, {});
ok(Object.keys(meta1).length === 2 && meta1[blocks[0].key]?.from === blocks[0].from && meta1[blocks[1].key]?.from === blocks[1].from && /overloaded/.test(H._test.lastBlockError() || ''), 'the two blocks that loaded are recorded with the slot that holds each; the failure is kept to be said', { meta1, err: H._test.lastBlockError() });
// A round that follows at once (another search landing) does not ask a busy GDACS again.
asked2.length = 0; Cache.retryFailedNow('gdacs');
await H._test.loadGreenBlocks();
ok(asked2.length === 0, 'a run right after a failed one asks nothing: GDACS is left alone for a minute', asked2.map(blockOf));
H._test.reset(); Cache.retryFailedNow('gdacs'); H._test.resetBlockFailure();
const b1 = await H._test.refresh();
const f90 = b1.feeds.find((f: any) => f.id === 'api-green-90d');
ok(b1.blocks.held === 2 && b1.blocks.total === 10 && b1.complete === false && /^2 of 10 blocks loaded; the last search failed: GDACS’s event search is overloaded/.test(f90?.error || '') && b1.events.some((e: any) => e.id === 'EQ1590099'),
  'a build uses the blocks that loaded, and the feed row says how many and why the rest did not', f90);
const held0 = (await Cache.cached(blocks[0].key, 3.15e8, async () => { throw new Error('not held'); })).data; const held1 = (await Cache.cached(blocks[1].key, 3.15e8, async () => { throw new Error('not held'); })).data;
ok(held0.complete === true && held0.pages === 2 && held0.features.length === 100 && held1.complete === true && held1.pages === 1 && held1.features.length === 0,
  'a block whose page after a full one is 204 is complete with its 100; a block GDACS answers with 204 is complete and empty', [held0.pages, held0.features.length, held1]);
// GDACS answers 200 with nothing in it: not an empty list (only 204 says that), so the block is not recorded.
asked2.length = 0; Cache.retryFailedNow('gdacs'); H._test.resetBlockFailure();
script = () => new Response('', { status: 200 });
await H._test.loadGreenBlocks();
ok(asked2.length === 1 && Object.keys(Ch.kvGet(H._test.blocksKv, {})).length === 2 && /not a list of events: an empty answer/.test(H._test.lastBlockError() || ''), 'an empty 200 answer is a failure, not “no alerts”', { asked: asked2.map(blockOf), err: H._test.lastBlockError() });
// GDACS refusing with a web page, or sending one instead of data: said in words on one line, never quoted (fixes2
// item 11). The pages are made up.
for (const [status, page, re, what] of [
  [503, '<!DOCTYPE html><html><head><title>Service Unavailable</title></head><body><h1>Busy</h1><p>The server is busy; try again {later}.</p></body></html>', /503 from www\.gdacs\.org: Service Unavailable\b/, 'GDACS refusing with a web page: its status, then the page’s title'],
  [200, '<!DOCTYPE html><html><head><title>GDACS maintenance</title></head><body><p>Back soon; {x}</p></body></html>', /GDACS’s search answered something that is not a list of events: a web page instead of data \(GDACS maintenance\)/, 'a web page instead of a list of events: said in words'],
] as [number, string, RegExp, string][]) {
  asked2.length = 0; Cache.retryFailedNow('gdacs'); H._test.resetBlockFailure();
  script = () => new Response(page, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
  await H._test.loadGreenBlocks();
  const err = H._test.lastBlockError() || '';
  ok(re.test(err) && !/[<>{}\n]|try again/.test(err) && Object.keys(Ch.kvGet(H._test.blocksKv, {})).length === 2, `${what}, never the page itself`, err);
}
// GDACS answers again: the eight missing blocks load, the two held are not asked for again.
asked2.length = 0; Cache.retryFailedNow('gdacs'); H._test.resetBlockFailure();
script = () => new Response(null, { status: 204 });
await H._test.loadGreenBlocks();
ok(asked2.length === 8 && !asked2.some((u) => u.includes(`fromDate=${blocks[0].from}`) || u.includes(`fromDate=${blocks[1].from}`)) && H._test.lastBlockError() === undefined, 'the next run asks only for the blocks still missing', asked2.map(blockOf));
asked2.length = 0;
await H._test.loadGreenBlocks();
ok(asked2.length === 0, 'with every block fresh, a run asks GDACS nothing');
// That run ended without waiting for anything. The next round must still search a block that has
// come due: here the newest, last searched two days ago (its copy and its record say so).
const due0 = (await Cache.cached(blocks[0].key, 3.15e8, async () => { throw new Error('not held'); })).data;
const twoDaysAgo = new Date(Date.now() - 2 * 86400_000).toISOString();
await Cache._test.forget(blocks[0].key); seed(blocks[0].key, due0, twoDaysAgo);
const metaF = Ch.kvGet(H._test.blocksKv, {});
Ch.kvSet(H._test.blocksKv, { ...metaF, [blocks[0].key]: { from: blocks[0].from, at: twoDaysAgo } });
script = (q) => (q.get('fromDate') === blocks[0].from && q.get('pageNumber') === '1' ? json({ type: 'FeatureCollection', features: synth(100, '2026-11-24') }) : new Response(null, { status: 204 }));
asked2.length = 0; Cache.retryFailedNow('gdacs');
await H._test.loadGreenBlocks();
ok(asked2.map(blockOf).join() === `${blocks[0].from} ${blocks[0].to} p1,${blocks[0].from} ${blocks[0].to} p2`, 'after a run with nothing due, the next run still searches a block that has come due', asked2.map(blockOf));
script = () => new Response(null, { status: 204 });
const freshLists = async () => { H._test.reset(); for (const [k, v] of [[H.GDACS_KEYS.orangeRed, orRaw], [H.GDACS_KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v); } };
await freshLists();
const b2 = await H._test.refresh();
ok(b2.blocks.held === 10 && b2.parts.green90 === true && b2.complete === true && b2.feeds.find((f: any) => f.id === 'api-green-90d')?.ok === true, 'with every block in hand the record is complete again', b2.blocks);
ok(Object.values(((await H.hazardLayer()) as any).values).includes('none'), '…and the layer can call a country “none” again');
// Blocks overlap by a day, and a long event is in every block it spans: the row counts alerts once.
// (Block three holds the same 100 synthetic earthquakes as block one.)
await Cache._test.forget(blocks[2].key); seed(blocks[2].key, { from: blocks[2].from, to: blocks[2].to, pages: 1, complete: true, features: synth(100, '2026-11-24') });
await freshLists();
const b3 = await H._test.refresh();
ok(b3.feeds.find((f: any) => f.id === 'api-green-90d')?.count === 100, 'the 90-day row counts each alert once, however many blocks hold it', b3.feeds.find((f: any) => f.id === 'api-green-90d'));
// Copies taken before their block's last days (the searches failed for days): GDACS may have listed
// alerts there since, so the record is not called complete. Here every copy is from 20 Nov: the two
// newest blocks end after it.
await freshLists(); await seedBlocks('2026-11-20T00:00:00.000Z');
const oc = await H._test.refresh();
const oc90 = oc.feeds.find((f: any) => f.id === 'api-green-90d');
ok(oc.blocks.held === 8 && oc.parts.green90 === false && oc.complete === false && /^10 of 10 blocks loaded \(2 of them taken before their last days\)/.test(oc90?.note || oc90?.error || ''),
  'a block held in a copy taken before its last days does not make the record complete, and the row says why', oc90);
// Ten days on, the newest block takes the slot of the block that left the window. That slot's copy,
// taken moments ago, is not the new block's: a build does not read it as such (even with a record
// that claims it), and the loader searches the new block at once.
await seedBlocks();
await new Promise((r) => setTimeout(r, 20));
const slotMeta = Ch.kvGet(H._test.blocksKv, {});
Ch.kvSet(H._test.blocksKv, { ...slotMeta, [shifted[0].key]: { from: shifted[0].from, at: new Date().toISOString() } });
H._test.setNow(NOW + 10 * 86400_000); await freshLists();
const sb = await H._test.refresh();
const sb90 = sb.feeds.find((f: any) => f.id === 'api-green-90d');
ok(/^9 of 10 blocks loaded/.test(sb90?.note || sb90?.error || '') && sb.parts.green90 === false, 'a build does not take the copy of the block that left for the block that entered', sb90);
Ch.kvSet(H._test.blocksKv, slotMeta);
asked2.length = 0; Cache.retryFailedNow('gdacs'); H._test.resetBlockFailure();
await H._test.loadGreenBlocks();
const meta2 = Ch.kvGet(H._test.blocksKv, {});
ok(asked2.map(blockOf).join() === `${shifted[0].from} ${shifted[0].to} p1` && meta2[shifted[0].key]?.from === shifted[0].from && Object.keys(meta2).length === 10, 'the loader searches the new block at once, though its slot holds a copy of moments ago, and records the slot as the new block’s', { asked: asked2.map(blockOf), meta: meta2[shifted[0].key] });
H._test.setNow(NOW);
globalThis.fetch = offline; Net.resetHosts();

// ───────────────────────── Client and the function ─────────────────────────
console.log('Client and the HAZ function');
const def = O.overlayDef('disasters');
ok(def && ['red', 'orange', 'green'].every((k) => Array.isArray(def.colors[k]) && def.colors[k][0] !== def.colors[k][1]) && def.page?.path === '/hazards', 'the overlay has light and dark colours per level, and its page');
ok(O.overlayByWords('disasters')?.id === 'disasters' && O.overlayByWords('cyclones')?.id === 'disasters' && O.overlayByWords('earthquakes')?.id === 'quakes', 'MAP disasters / cyclones finds the alerts; MAP earthquakes still finds the quakes');
const haz = F.fnByCode('HAZ');
ok(haz && haz.group === 'World' && haz.examples.join() === 'HAZ,JPN HAZ' && haz.related.slice(0, 4).join() === 'MAP,WAR,NEWS,ALRT', 'HAZ is registered in World with its examples and related codes (the briefed ones first, so their digits stay)', haz?.related);
const u1 = F.commandUrl(haz, []); const u2 = F.commandUrl(haz, [{ id: 'country:JPN', type: 'country', name: 'Japan', iso3: 'JPN' }]);
ok(u1.url === '/hazards' && u2.url === '/entity/country%3AJPN#hazards', 'HAZ opens the page; JPN HAZ the profile section', [u1, u2]);
const back = F.fnAt({ pathname: '/entity/country%3AJPN', search: '', hash: '#hazards' });
ok(back?.fn.code === 'HAZ' && F.fnAt({ pathname: '/hazards', search: '', hash: '' })?.fn.code === 'HAZ', 'both addresses read back as HAZ');
ok(!G.byIso3.has('HAZ'), 'HAZ is not a country code');

// A first run in which no alert changed within three days is still the baseline: the list was read.
console.log('A first run with nothing new to announce');
Ch.kvSet('seen:gdacs-alerts', null); Ch.kvSet('hazards:quiet', []);
const LATER = NOW + 20 * 86400_000; H._test.setNow(LATER); await freshLists();
const q1 = H.afterRefresh(await H._test.refresh());
const iso19 = (ms: number) => new Date(ms).toISOString().slice(0, 19);
const raw7 = JSON.parse(JSON.stringify(orRaw)); const f7 = JSON.parse(JSON.stringify(raw7.features.find((f: any) => f.properties?.eventid === 1573141)));
Object.assign(f7.properties, { eventid: 1590001, episodeid: 1760001, fromdate: iso19(LATER - 2 * 3600_000), todate: iso19(LATER - 2 * 3600_000), datemodified: iso19(LATER - 3600_000), iscurrent: 'true' }); raw7.features.push(f7);
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw7);
const q2 = H.afterRefresh(await H._test.refresh());
ok(q1.baseline === true && q1.recorded === 0 && q2.recorded === 1 && Ch.recentChanges({ kinds: ['hazard'] }).some((c: any) => c.key === 'hazard:EQ1590001:Orange'), 'no alert changed in three days on the first run is still a baseline, so the next new Orange alert is announced', { q1, q2 });
H._test.setNow(NOW);

// ───────────────────────── Catching up after the terminal was off ─────────────────────────
console.log('After six days off: the alerts of those days are announced once, marked as found late');
{
const iso19b = (ms: number) => new Date(ms).toISOString().slice(0, 19);
const T = NOW + 40 * 86400_000; H._test.setNow(T);
// An Orange earthquake GDACS issued five days ago, and one it issued eight days ago (before the terminal stopped).
const raw8 = JSON.parse(JSON.stringify(orRaw));
const base8 = raw8.features.find((f: any) => f.properties?.eventid === 1573141);
const q5 = JSON.parse(JSON.stringify(base8)); Object.assign(q5.properties, { eventid: 1595001, episodeid: 1765001, fromdate: iso19b(T - 5 * 86400_000), todate: iso19b(T - 5 * 86400_000), datemodified: iso19b(T - 5 * 86400_000 + 3600_000), iscurrent: 'false' });
const q8 = JSON.parse(JSON.stringify(base8)); Object.assign(q8.properties, { eventid: 1595002, episodeid: 1765002, fromdate: iso19b(T - 8 * 86400_000), todate: iso19b(T - 8 * 86400_000), datemodified: iso19b(T - 8 * 86400_000 + 3600_000), iscurrent: 'false' });
raw8.features.push(q5, q8);
H._test.reset(); for (const [k, v] of [[H.GDACS_KEYS.orangeRed, raw8], [H.GDACS_KEYS.greenNow, fxJson('api-green-recent.json')]] as const) { await Cache._test.forget(k); seed(k, v); }
const lastRun = T - 6 * 86400_000; Ch.kvSet('hazards:lastRound', lastRun);
const s8 = await H._test.refresh();
const k5 = 'hazard:EQ1595001:Orange', k8 = 'hazard:EQ1595002:Orange';
const c8 = H.afterRefresh(s8, { lastSuccessAt: lastRun, gapMs: 6 * 86400_000 - 15 * 60_000 });
const got5 = Ch.getChange(k5);
ok(c8.recorded >= 1 && got5 && got5.importance === 5 && new RegExp(`Found after the terminal was not running, since ${new Date(lastRun).toISOString().slice(0, 16).replace('T', ' ')} UTC`).test(got5.detail), 'the Orange alert issued five days ago (the terminal stopped six days ago) is announced, with the late note and importance one lower (6 → 5)', got5);
ok(!Ch.getChange(k8) && Ch.kvGet('hazards:quiet', []).includes(k8), 'one issued eight days ago, before the terminal stopped, is listed but not announced');
ok(Ch.kvGet('hazards:lastRound', 0) === T, 'and the round is kept as the last one (kv hazards:lastRound)');
const again8 = H.afterRefresh(await H._test.refresh(), { lastSuccessAt: T, gapMs: 0 });
ok(again8.recorded === 0 && Ch.recentChanges({ kinds: ['hazard'], limit: 500 }).filter((c: any) => c.key === k5).length === 1, 'the next round announces it no more: once', again8);
// The first run ever keeps the three-day rule: an alert of five days ago is a baseline, not news.
Ch.kvSet('hazards:lastRound', null); Ch.kvSet('hazards:quiet', []); Ch.kvSet('seen:gdacs-alerts', null);
const q3 = JSON.parse(JSON.stringify(base8)); Object.assign(q3.properties, { eventid: 1595003, episodeid: 1765003, fromdate: iso19b(T - 86400_000), todate: iso19b(T - 86400_000), datemodified: iso19b(T - 86400_000), iscurrent: 'true' });
raw8.features.push(q3);
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw8);
const first8 = H.afterRefresh(await H._test.refresh());
ok(first8.baseline === true && Ch.kvGet('hazards:quiet', []).includes(k5) && !Ch.kvGet('hazards:quiet', []).includes('hazard:EQ1595003:Orange'), 'a first run ever: the three-day rule (five days old is history; one day old is in the baseline)', { quiet: Ch.kvGet('hazards:quiet', []).filter((k: string) => k.startsWith('hazard:EQ1595')) });
// The fingerprint of the list is kept across restarts: the first round after one is not "new information".
const SC = await imp('server/schedule.ts');
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw8);
const cy1 = await H._test.cycle({});
H._test.reset();
const cy2 = await H._test.cycle({});
ok(cy2.changed === false && cy2.recorded === 0 && typeof Ch.kvGet('hazards:sig', null) === 'string', 'after a restart, the same list is not new information (its fingerprint is kept in kv)', { cy1: cy1.changed, cy2: cy2.changed });
ok(/^\d+ alerts held \(event search/.test(cy2.detail) && cy2.newest && /newest Copernicus mapping/.test(cy2.detail), 'the round says what it holds, its newest date (GDACS’s) and the newest Copernicus mapping', cy2);
// Places that match no country are counted, never guessed.
const cemsOdd = JSON.parse(JSON.stringify(fxJson('cems-activations.json')));
cemsOdd.results[0].countries = [{ short_name: 'Atlantis' }];
H._test.reset(); await Cache._test.forget(H.GDACS_KEYS.cems); seed(H.GDACS_KEYS.cems, cemsOdd);
const cy3 = await H._test.cycle({});
ok(H._test.state().unresolved.cems.includes('Atlantis') && /not matched to a country: .*Copernicus name.*Atlantis/.test(cy3.detail), 'a Copernicus country name that matches no country is named on the Data page', cy3.detail);
const job = SC.jobStatus('hazards');
ok(!job || job.expectNewestDays === 3, 'the job expects GDACS data no older than three days');
H._test.setNow(NOW);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll hazard checks passed');
process.exit(failures ? 1 : 0);
