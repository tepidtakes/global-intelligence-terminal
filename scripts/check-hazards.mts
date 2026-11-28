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
seed(H.GDACS_KEYS.orangeRed, orRaw); seed(H.GDACS_KEYS.greenRecent, fxJson('api-green-recent.json')); seed(H.GDACS_KEYS.green90, fxJson('api-green-90d.json'));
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
H._test.reset(); Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw2);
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
H._test.reset(); Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw3);
const r4 = H.afterRefresh(await H._test.refresh());
ok(r4.recorded === 0 && !Ch.recentChanges({ kinds: ['hazard'] }).some((c: any) => c.key.startsWith('hazard:EQ1580002')), 'an update of an alert that was listed but not news, at the same level, is not news either', r4);
Object.assign(fLate3.properties, { alertlevel: 'Red', episodealertlevel: 'Red', datemodified: '2026-11-28T04:00:00' });
H._test.reset(); Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, raw3);
const r5 = H.afterRefresh(await H._test.refresh());
const up5 = Ch.recentChanges({ kinds: ['hazard'] }).find((c: any) => c.key === 'hazard:EQ1580002:Red');
ok(r5.recorded === 1 && up5 && /raised to Red \(was Orange\)/.test(up5.title) && up5.importance === 8, 'raising that alert to Red is news', { r5, up5 });

// ───────────────────────── The module: overlay, layer, routes ─────────────────────────
console.log('Overlay "disasters"');
const SEEDED_AT = new Date(Date.now() - 60_000).toISOString();
H._test.reset(); Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, orRaw, SEEDED_AT);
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
const isl = await getJson('/api/hazards/country/ISL');
ok(isl.status === 200 && isl.body.events.length === 0 && isl.body.complete === true, 'Iceland: no alerts in 90 days, and the record is complete (so the page can say exactly that)');
ok((await getJson('/api/hazards/country/JAPAN')).status === 400, 'a code that is not three letters is refused');

console.log('Copernicus EMS');
const acts = P.parseActivations(fxJson('cems-activations.json'), H.resolveCountry);
ok(acts.length === 5 && acts[0].code === 'EMSR937' && acts.every((a: any) => /^EMS[RN]\d+$/.test(a.code)), 'activations read, newest first; a bad code and a bad date are skipped', acts.map((a: any) => a.code));
const e934 = at('EMSR934', acts.map((a: any) => ({ ...a, id: a.code })));
ok(e934.countries.join() === 'PAN' && e934.category === 'earthquake' && e934.activated === '2026-10-09T23:19:00.000Z' && e934.url === 'https://mapping.emergency.copernicus.eu/activations/EMSR934/' && Math.abs(e934.lon + 80.67) < 0.01, 'country, kind, time, link and position', e934);
ok(P.mappingFor(at('EQ1570339', merged), acts).map((a: any) => a.code).join() === 'EMSR934' && P.mappingFor(murasu, acts).length === 0, 'matched to the GDACS event of the same kind, country and dates only');
ok(/^Copernicus Emergency Management Service On-Demand Mapping \(© European Union, 2012–\d{4}\)$/.test(H.MAPPING_CREDIT), 'credited as the provider’s citation guidelines ask', H.MAPPING_CREDIT);

console.log('Provenance, staleness and the fallback');
ok(C.SOURCES.some((s: any) => s.id === 'gdacs' && /CC BY 4\.0/.test(s.license) && /automated estimates/.test(s.license)) && C.SOURCES.some((s: any) => s.id === 'cems-rapid-mapping' && s.license), 'both sources are registered with their terms');
ok(all.body.events.every((e: any) => e.sourceId === 'gdacs' && e.retrievedAt && e.url.startsWith('https://www.gdacs.org/')), 'every listed alert names its source, its retrieval time and its GDACS page');
// A copy two hours old, and GDACS not answering: the copy is served, marked stale.
H._test.reset(); Cache._test.forget(H.GDACS_KEYS.orangeRed); seed(H.GDACS_KEYS.orangeRed, orRaw, new Date(Date.now() - 2 * 3600_000).toISOString());
Cache._test.forget(H.GDACS_KEYS.rssCurrent); seed(H.GDACS_KEYS.rssCurrent, fx('rss-current.xml'));
const stale = await H._test.refresh();
ok(stale.stale === true && stale.mode === 'api' && stale.events.some((e: any) => e.id === 'TC1001346'), 'an old copy that could not be refreshed is used and marked stale', { stale: stale.stale, mode: stale.mode });
ok(stale.feeds.some((f: any) => f.id === 'rss-current' && f.ok), 'while the event search is old, the RSS list of current events is read as well');
// No copy of the API's lists at all: the RSS feeds stand in, and say so.
H._test.reset(); for (const k of [H.GDACS_KEYS.orangeRed, H.GDACS_KEYS.greenRecent, H.GDACS_KEYS.green90]) { Cache._test.forget(k); unseed(k); }
Cache.retryFailedNow('gdacs');
const fb = await H._test.refresh();
ok(fb.mode === 'rss' && fb.complete === false && fb.events.some((e: any) => e.id === 'DR1018332') && fb.events.some((e: any) => e.id === 'TC1001346'), 'without the event search, the list comes from the RSS feeds', { mode: fb.mode, n: fb.events.length });
const fbLayer: any = await H.hazardLayer();
ok(!Object.values(fbLayer.values).includes('none') && !fbLayer.categories.some((c: any) => c.key === 'none') && /did not answer/.test(fbLayer.note), 'with a partial record no country is called “none” (nor does the legend offer it), and the note says why', fbLayer.note);
const fbJp = await getJson('/api/hazards/country/ISL');
ok(fbJp.body.complete === false && /may be missing/.test(fbJp.body.coverage), 'the country route says its list may be incomplete', fbJp.body.coverage);
// The 90-day list of Green alerts has not loaded: Orange and Red are complete, Green only for three days.
H._test.reset(); seed(H.GDACS_KEYS.orangeRed, orRaw); seed(H.GDACS_KEYS.greenRecent, fxJson('api-green-recent.json'));
for (const k of [H.GDACS_KEYS.orangeRed, H.GDACS_KEYS.greenRecent]) Cache._test.forget(k);
Cache.retryFailedNow('gdacs');
const part = await H._test.refresh();
const isl2 = await getJson('/api/hazards/country/ISL');
ok(part.mode === 'api' && part.complete === false && part.parts.green90 === false && part.parts.orangeRed && isl2.body.complete === false && /complete for the past 3 days only/.test(isl2.body.coverage), 'without the 90-day Green list, the country route says Green alerts are complete for three days only', isl2.body.coverage);
ok(!Object.values(((await H.hazardLayer()) as any).values).includes('none'), '…and the layer calls no country “none”');
server.close();

console.log('A cold start while the event search hangs');
// GDACS's event search can take a minute or more (on 28 Nov 2026 it answered "Timeout expired… max
// pool size was reached" after 60 s). The feeds must not wait behind it, and the first list must not either.
H._test.reset(); Net.resetHosts();
for (const k of Object.values(H.GDACS_KEYS) as string[]) { Cache._test.forget(k); unseed(k); }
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
const firstSearch = asked.findIndex((u) => u.includes('/gdacsapi/'));
ok(cold.mode === 'rss' && cold.events.some((e: any) => e.id === 'DR1018332') && took < 6000, 'the first list comes from the RSS feeds within seconds', { mode: cold.mode, took });
ok(firstSearch > 0 && Object.keys(FEEDS).every((f) => { const i = asked.findIndex((u) => u.endsWith(`/xml/${f}`)); return i >= 0 && i < firstSearch; }), 'the feeds are asked before the event search, so a hanging search never holds them up', asked);
ok(cold.feeds.find((f: any) => f.id === 'api-orange-red')?.note === 'still loading' && cold.feeds.find((f: any) => f.id === 'api-orange-red')?.ok === false, 'the search is listed as still loading, not as failed', cold.feeds[0]);
// The searches answer late: the next build uses them.
const answer = (url: string) => {
  const q = new URL(url).searchParams;
  const body = /Orange/.test(q.get('alertlevel') || '') ? orRaw : q.get('fromDate') === '2026-11-25' ? fxJson('api-green-recent.json') : fxJson('api-green-90d.json');
  return new Response(JSON.stringify(body), { status: 200 });
};
// Two searches hold the host's two slots; the third starts when one is answered (and 500 ms after the
// last start). Which two go first varies, so every request is answered as it comes, until all three are.
const searchOf = (url: string) => { const q = new URL(url).searchParams; return `${q.get('alertlevel')} ${q.get('fromDate')}`; };
const answered = new Set<string>();
for (const until = Date.now() + 20_000; answered.size < 3 && Date.now() < until;) {
  for (const h of hanging.splice(0)) { h.resolve(answer(h.url)); answered.add(searchOf(h.url)); }
  await new Promise((r) => setTimeout(r, 50));
}
ok(answered.size === 3, 'all three searches were asked for and answered', [...answered]);
const later = await H._test.refresh({ wait: false });
ok(later.mode === 'api' && later.events.some((e: any) => e.id === 'TC1001346' && e.via === 'api') && later.feeds.find((f: any) => f.id === 'api-orange-red')?.ok, 'once the search lands, the list comes from it', { mode: later.mode, feeds: later.feeds.map((f: any) => [f.id, f.ok, f.note]) });
for (const h of hanging.splice(0)) h.reject(new Error('the check is over'));
globalThis.fetch = offline; H._test.setFirstBudget(5000); Net.resetHosts(); clearInterval(keepAlive);

// ───────────────────────── Client and the function ─────────────────────────
console.log('Client and the HAZ function');
const def = O.overlayDef('disasters');
ok(def && ['red', 'orange', 'green'].every((k) => Array.isArray(def.colors[k]) && def.colors[k][0] !== def.colors[k][1]) && def.page?.path === '/hazards', 'the overlay has light and dark colours per level, and its page');
ok(O.overlayByWords('disasters')?.id === 'disasters' && O.overlayByWords('cyclones')?.id === 'disasters' && O.overlayByWords('earthquakes')?.id === 'quakes', 'MAP disasters / cyclones finds the alerts; MAP earthquakes still finds the quakes');
const haz = F.fnByCode('HAZ');
ok(haz && haz.group === 'World' && haz.examples.join() === 'HAZ,JPN HAZ' && haz.related.join() === 'MAP,WAR,NEWS,ALRT', 'HAZ is registered in World with its examples and related codes');
const u1 = F.commandUrl(haz, []); const u2 = F.commandUrl(haz, [{ id: 'country:JPN', type: 'country', name: 'Japan', iso3: 'JPN' }]);
ok(u1.url === '/hazards' && u2.url === '/entity/country%3AJPN#hazards', 'HAZ opens the page; JPN HAZ the profile section', [u1, u2]);
const back = F.fnAt({ pathname: '/entity/country%3AJPN', search: '', hash: '#hazards' });
ok(back?.fn.code === 'HAZ' && F.fnAt({ pathname: '/hazards', search: '', hash: '' })?.fn.code === 'HAZ', 'both addresses read back as HAZ');
ok(!G.byIso3.has('HAZ'), 'HAZ is not a country code');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll hazard checks passed');
process.exit(failures ? 1 : 0);
