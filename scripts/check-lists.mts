// Offline checks for the lists the terminal reads: the OFAC, UN, EU and UK sanctions lists (parsers,
// country aggregates, map tiers, profile matches, new designations as changes) and US tariffs (the
// Federal Register and Census duties by country, month-on-month jumps as changes). Fixtures in
// scripts/fixtures/trade; the loaders read a seeded provider cache.
// Run: npm run check:lists
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, two days after the newest list in the fixtures (the UN's, published 29 November 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-lists-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
// Disk copies are written as on a busy machine (fixes2 item 12): each write takes 200 ms, so a check that reads
// or removes a cache file before its write has landed fails every time instead of now and then.
const realWrite = fs.promises.writeFile, realWriteCb = fs.writeFile;
(fs.promises as any).writeFile = async (...a: any[]) => { await new Promise((r) => setTimeout(r, 200)); return (realWrite as any)(...a); };
(fs as any).writeFile = (...a: any[]) => { setTimeout(() => (realWriteCb as any)(...a), 200); };
const fx = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};

const G = await imp('server/graph.ts');
const CH = await imp('server/changes.ts');
const S = await imp('server/sanctions.ts');
const T = await imp('server/tariffs.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;

// ───────────────────────── Sanctions ─────────────────────────
console.log('\nSanctions: parsers');
const ofac = S.parseOfac(fx('trade', 'ofac-sdn.csv'), fx('trade', 'ofac-add.csv'), fx('trade', 'ofac-alt.csv'));
const by = (list: any[], id: string) => list.find((l) => l.id === id);
ok(ofac.length === 8, 'OFAC: eight entries (end-of-file marker ignored)', ofac.length);
ok(by(ofac, '90001')?.type === 'individual' && by(ofac, '90001').countries.join() === 'RUS' && by(ofac, '90001').aliases[0] === 'PUTIN, Vladimir', 'OFAC individual: nationality from remarks + address, aliases from alt.csv', by(ofac, '90001'));
ok(by(ofac, '90002').programs.join() === 'IRAN,SDGT' && by(ofac, '90002').countries.includes('ARE'), 'several programmes per entry; "Nationality of Registration" and address country', by(ofac, '90002'));
ok(by(ofac, '90003').type === 'vessel' && by(ofac, '90003').countries.length === 0, 'a ship’s flag (Panama) is not a connection to that country');
ok(by(ofac, '90005').countries.sort().join() === 'IRQ,SYR' && by(ofac, '90008').countries.join() === 'PRK', 'remarks: "alt. nationality", "Korea, North"');
const un = S.parseUn(fx('trade', 'un-consolidated.xml'));
ok(un.length === 4 && by(un, 'KPi.901').countries.join() === 'PRK' && by(un, 'KPi.901').programs.join() === 'DPRK', 'UN XML: individuals and entities, nationality, list type', un.map((l: any) => [l.id, l.countries]));
ok(by(un, 'QDi.901').countries.sort().join() === 'IRQ,SYR' && by(un, 'QDi.901').aliases.includes('Abu Testi') && by(un, 'QDi.901').listedOn === '2026-10-20', 'several nationalities and addresses; place of birth (Lebanon) left out');
ok(by(un, 'KPe.901').type === 'entity' && by(un, 'KPe.901').countries.join() === 'PRK' && by(un, 'TAe.901').countries.join() === 'PAK', 'UN entities: address country');
const eu = S.parseByHeader(fx('trade', 'eu-fsf.csv'), 'EU');
ok(eu.length === 5 && by(eu, '13001').name === 'Vladimir Vladimirovich PUTIN' && by(eu, '13001').aliases.length === 1, 'EU FSF CSV (semicolons, BOM): rows grouped by entity, other-language names as aliases', eu.map((l: any) => l.name));
ok(by(eu, '13001').countries.join() === 'RUS' && by(eu, '13003').countries.join() === 'SYR', 'EU: citizenship and address countries; birth country (Lebanon) left out', by(eu, '13003'));
ok(by(eu, '13002').type === 'entity' && by(eu, '13002').listedOn === '2026-10-23' && by(eu, '13005').countries.join() === 'BLR', 'EU: enterprises, listing date, country from its description');
const uk = S.parseByHeader(fx('trade', 'uk-sanctions.csv'), 'UK');
ok(uk.length === 4 && by(uk, 'RUS0001').name === 'Vladimir Vladimirovich PUTIN' && by(uk, 'RUS0001').aliases.includes('Vladimir POUTINE'), 'UK Sanctions List (FCDO): the primary name wins over a "primary name variation" listed first', by(uk, 'RUS0001'));
ok(by(uk, 'GHR0003').countries.sort().join() === 'IRN,IRQ' && by(uk, 'RUS0004').type === 'vessel' && by(uk, 'RUS0004').countries.length === 0, 'UK: "(1) Iran (2) Iraq" split; a ship’s flag ignored', by(uk, 'GHR0003'));
ok(by(uk, 'IRN0002').listedOn === '2026-10-15' && by(uk, 'IRN0002').type === 'entity', 'UK: dd/mm/yyyy designation dates');
const ofsi = S.parseByHeader(fx('trade', 'uk-conlist.csv'), 'UK');
ok(ofsi.length === 2 && by(ofsi, '15001').name === 'EXAMPLE SHIPPING TRADING LLC' && by(ofsi, '15001').aliases.join() === 'EXAMPLE SHIPPING', 'older OFSI consolidated list read the same way (alias row before the primary name)', ofsi);
const targets: [string, string, string | undefined][] = [['US', 'RUSSIA-EO14024', 'RUS'], ['US', 'UKRAINE-EO13662', 'RUS'], ['US', 'SDGT', undefined], ['US', 'DPRK3', 'PRK'], ['US', 'LIBYA3', 'LBY'], ['US', 'VENEZUELA-EO13850', 'VEN'], ['US', 'CAATSA - IRAN', 'IRN'],
  ['UN', 'Al-Qaida', undefined], ['UN', 'Guinea-Bissau', 'GNB'], ['UN', 'Taliban', 'AFG'], ['UK', 'Iran (Nuclear)', 'IRN'], ['UK', 'Global Human Rights', undefined], ['UK', "Democratic People's Republic of Korea", 'PRK'], ['EU', 'UKR', 'RUS'], ['EU', 'BLR', 'BLR'], ['EU', 'TAQA', undefined]];
const wrong = targets.filter(([l, p, t]) => S.programTarget(l, p) !== t).map(([l, p, t]) => `${l} ${p}: ${S.programTarget(l, p)} ≠ ${t}`);
ok(!wrong.length, `programme → target country (${targets.length} cases: country regimes, Ukraine-related → Russia, thematic → none)`, wrong);
const names: [string, string][] = [['KOREA, SOUTH', 'KOR'], ['BURMA', 'MMR'], ['RUSSIAN FEDERATION', 'RUS'], ['United Arab Emirates', 'ARE'], ['ST KITTS AND NEVIS', 'KNA'], ['BAHAMAS, THE', 'BHS'], ['CONGO, DEMOCRATIC REPUBLIC OF THE', 'COD'], ['TURKEY', 'TUR'], ['VIETNAM', 'VNM'], ['CZECH REPUBLIC', 'CZE']];
const badNames = names.filter(([n, iso]) => S.countryIso(n) !== iso).map(([n, iso]) => `${n}: ${S.countryIso(n)} ≠ ${iso}`);
ok(!badNames.length && S.countryIso('RU', true) === 'RUS' && S.countryIso('RU') !== 'RUS', 'country names as the lists and the US Census write them; ISO2 only where a column holds codes', badNames);

console.log('\nSanctions: aggregation, map, profiles');
seed('sanctions:US:v2', ofac); seed('sanctions:UN:v2', un); seed('sanctions:EU:v2', eu); seed('sanctions:UK:v2', uk);
G.upsertEntity({ id: 'person:check-putin', type: 'person', name: 'Vladimir Putin', depth: 'live' });
G.upsertEntity({ id: 'person:check-testov', type: 'person', name: 'Vladimir Testov', depth: 'live' });
G.upsertEntity({ id: 'company:check-shipping', type: 'company', name: 'Example Shipping Trading', depth: 'live' });
await S.refreshSanctions();
const rus = S.sanctionsFor('RUS');
ok(rus && rus.listings.US === 2 && rus.listings.EU === 2 && rus.listings.UK === 2 && rus.listings.UN === 0, 'Russia: listings per list (people, companies and ships, by connection or programme)', rus?.listings);
ok(rus.programmes[0].targeted && rus.programmes.filter((p: any) => p.targeted).map((p: any) => `${p.list}:${p.program}`).sort().join() === 'EU:RUS,EU:UKR,UK:Russia,US:RUSSIA-EO14024', 'country programmes first (incl. the EU’s Ukraine regime, which targets Russia)', rus.programmes);
ok(rus.recent.length === 1 && rus.recent[0].name === 'Example Defence Systems JSC', 'recent designations: dated entries from the last 120 days only — never the baseline load', rus.recent);
ok(S.sanctionsFor('IRN').recent.some((r: any) => r.list === 'UK' && r.date === '2026-10-15') && S.sanctionsFor('SYR').recent.some((r: any) => r.list === 'UN'), 'recent UK and UN designations');
const layer = S.sanctionsLayer('ALL');
ok(layer.values.RUS === 'programme' && layer.values.AFG === 'programme' && layer.values.ARE === 'some' && layer.values.PAK === 'some' && !layer.values.PAN, 'map tiers: programme / connected listings; no tier from a ship’s flag', layer.values);
ok(S.sanctionsLayer('UN').values.PRK === 'programme' && !S.sanctionsLayer('UN').values.RUS, 'per-list map variants');
const euReg = S.regimesOf('EU');
ok(euReg.length === 5 && euReg.find((r: any) => r.program === 'UKR')?.target?.id === 'country:RUS' && euReg.find((r: any) => r.program === 'TAQA')?.target === null, 'regimes an organisation runs, with target countries (EU profile)', euReg);
const pm = S.listingsFor('person:check-putin');
ok(pm.map((m: any) => m.list).sort().join() === 'EU,UK,US', 'profile match: "Vladimir Putin" ↔ "PUTIN, Vladimir Vladimirovich" / "Vladimir Vladimirovich PUTIN" on the US, EU and UK lists', pm);
ok(S.listingsFor('person:check-testov').length === 0, 'no match on a shared surname alone ("Vladimir Testov" ≠ "Ivan Petrovich Testov")');
ok(S.listingsFor('company:check-shipping').map((m: any) => m.list).sort().join() === 'US', 'companies match without legal forms (LLC), and only entity listings (not ships)', S.listingsFor('company:check-shipping'));
ok(S.SANCTIONS_SOURCE_IDS.every((id: string) => G.sources.has(id)), 'sanctions and tariff sources are in the source list');
ok(S.LISTS.UK.urls.length === 1 && !S.LISTS.UK.urls.some((u: string) => /ofsistorage/.test(u)), 'the UK list has one source (the old OFSI list answers 409 “Public access is not permitted”)', S.LISTS.UK.urls);

// ───────────────────────── Sanctions: an hourly check, a download only when a list changed ─────────────────────────
console.log('\nSanctions: checked every hour, downloaded only when a list changed; designations, removals and guards');
{
const CA = await imp('server/cache.ts');
const SC = await imp('server/schedule.ts');
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const forget = async (...keys: string[]) => { for (const k of keys) { await CA._test.forget(k); try { fs.rmSync(cacheFile(k)); } catch { /* none */ } } }; // after the write under way, if any
const ukLines = fx('trade', 'uk-sanctions.csv').split('\n'); const ukHead = ukLines[1].split(','); const col = (n: string) => ukHead.indexOf(n);
const ukRow = (id: string, name: string, country = 'Russia', regime = 'Russia') => { const r: string[] = new Array(ukHead.length).fill(''); r[col('Last Updated')] = '30/11/2026'; r[col('Unique ID')] = id; r[col('Name 6')] = name; r[col('Name type')] = 'Primary Name'; r[col('Regime Name')] = regime; r[col('Designation Type')] = 'Individual'; r[col('Address Country')] = country; r[col('Date Designated')] = '01/03/2022'; return r.join(','); };
const ukCsv = (ids: number[], extra: string[] = []) => ['Report Date: 30-Nov-2026', ukLines[1], ...ids.map((n) => ukRow(`TST${String(n).padStart(4, '0')}`, `TEST PERSON ${n}`, n === 20 ? 'Atlantis' : 'Russia')), ...extra].join('\n');
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const OFAC = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/';
const BLOB = 'https://unsolprodfiles.blob.core.windows.net/publiclegacyxmlfiles/EN/consolidatedLegacyByPRN.xml?sv=2024-05-04&sig=check';
const pub = {
  US: { folder: '2026-11-20', lm: 'Mon, 23 Nov 2026 17:32:46 GMT', sdn: fx('trade', 'ofac-sdn.csv'), add: fx('trade', 'ofac-add.csv'), alt: fx('trade', 'ofac-alt.csv') },
  EU: { lm: 'Fri, 27 Nov 2026 11:10:14 GMT', text: fx('trade', 'eu-fsf.csv') },
  UK: { etag: '"uk-1"', lm: 'Thu, 26 Nov 2026 12:36:43 GMT', text: ukCsv(range(1, 20)) },
  UN: { etag: '"0x8DF4DAC04235026"', lm: 'Sun, 29 Nov 2026 00:02:10 GMT', text: fx('trade', 'un-consolidated.xml') },
};
const reqs: { url: string; method: string; manual: boolean }[] = [];
const body = (t: string) => new Response(t, { status: 200 });
const head = (h: Record<string, string>) => new Response(null, { status: 200, headers: h });
const moved = (to: string) => new Response(null, { status: 302, headers: { location: to } });
globalThis.fetch = (async (input: unknown, init: any = {}) => {
  const url = String(input); const method = String(init.method || 'GET').toUpperCase(); const manual = init.redirect === 'manual';
  reqs.push({ url, method, manual });
  const H = method === 'HEAD';
  if (url === `${OFAC}SDN.CSV`) return manual ? moved(`https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com/Published/4bd2/${pub.US.folder}/6b7c/SDN.CSV?X-Amz-Expires=3600`) : H ? head({ 'last-modified': pub.US.lm }) : body(pub.US.sdn);
  if (url === `${OFAC}ADD.CSV`) return body(pub.US.add);
  if (url === `${OFAC}ALT.CSV`) return body(pub.US.alt);
  if (url === S.LISTS.EU.urls[0]) return H ? head({ 'last-modified': pub.EU.lm, 'content-length': String(pub.EU.text.length) }) : body(pub.EU.text);
  if (url === S.LISTS.UK.urls[0]) return H ? head({ etag: pub.UK.etag, 'last-modified': pub.UK.lm }) : body(pub.UK.text);
  if (url === S.LISTS.UN.urls[0]) return manual ? moved(BLOB) : body(pub.UN.text);
  if (url === BLOB) return H ? head({ etag: pub.UN.etag, 'last-modified': pub.UN.lm }) : body(pub.UN.text);
  throw new Error(`offline check: no network (${url})`);
}) as typeof fetch;
const downloads = () => reqs.filter((r) => r.method === 'GET' && !r.manual);
// Each run as the hourly job makes it (ctx.maxAgeSec), an hour apart: the cache's 30-second memory of a failure has passed.
const fresh = () => { reqs.length = 0; CA.retryFailedNow('sanctions'); return { maxAgeSec: 0, now: Date.now() }; };
S._test.setMinEntries(1); S._test.reset();
for (const id of S.LIST_IDS) CH.kvSet(`sanctions:records:${id}`, null);
CH.kvSet('sanctions:counts', {}); CH.kvSet('sanctions:refused', {}); CH.kvSet('sanctions:firstSeen', null);
await forget(...S.LIST_IDS.map((id: string) => `sanctions:${id}:v2`));
const sanc = () => CH.recentChanges({ kinds: ['sanctions'], limit: 500 });
const before = sanc().length;
const r1 = await S.refreshSanctions(fresh());
ok(r1.newPublications === 4 && r1.recorded === 0 && downloads().length === 6 && S.sanctionsStatus().lists.UK.count === 20, 'the first read downloads the four lists (six files) and records them as the baseline', { pubs: r1.newPublications, recorded: r1.recorded, downloads: downloads().map((r) => r.url.slice(0, 70)) });
ok(S.sanctionsStatus().lists.UN.published === '2026-11-29T00:02:10.000Z' && S.sanctionsStatus().lists.US.published === '2026-11-23T17:32:46.000Z', 'each list keeps its own date (Last-Modified)', S.sanctionsStatus().lists);
const r2 = await S.refreshSanctions(fresh());
ok(r2.newPublications === 0 && r2.recorded === 0 && downloads().length === 0 && reqs.length === 6 && reqs.every((r) => r.method === 'HEAD' || r.manual), 'an hour later, nothing changed: six requests of a few hundred bytes (OFAC’s redirect and date, the EU’s date, the UK’s ETag, the UN’s file ETag), no download', reqs.map((r) => `${r.method}${r.manual ? ' (manual)' : ''} ${r.url.slice(8, 60)}`));
ok(Date.parse(S.sanctionsStatus().lists.EU.fetchedAt) >= Date.now() - 5000 && !S.sanctionsStatus().lists.EU.stale, 'an unchanged list counts as read again (its retrieval time moves)');
// The UK publishes (a new ETag): one person added.
pub.UK = { ...pub.UK, etag: '"uk-2"', text: ukCsv(range(1, 21)) };
const r3 = await S.refreshSanctions(fresh());
const added = sanc().slice(0, sanc().length - before);
ok(r3.newPublications === 1 && downloads().length === 1 && downloads()[0].url === S.LISTS.UK.urls[0] && r3.recorded === 1 && added.length === 1 && /^United Kingdom sanctioned 1 person or entity connected to Russia: TEST PERSON 21$/.test(added[0].title) && [...added[0].entityIds].sort().join() === 'country:GBR,country:RUS' && added[0].at === '2026-11-26T12:36:43.000Z', 'a new UK ETag: only the UK list is downloaded, and the new designation is recorded in the same run', { downloads: downloads().map((r) => r.url), added: added.map((c: any) => [c.title, c.entityIds, c.at]) });
// The audit lists the names a list uses that match no country (person 20's address is in “Atlantis”).
const issues = S._test.unmatchedIssues();
ok(issues.some((i: any) => i.category === 'unmatched-names' && i.severity === 'info' && /^UK Sanctions List: 1 country name \(1 mention\) matched no country, so those connections are left out: “Atlantis” \(1\)/.test(i.message)), 'the audit names, per list, the country strings no country matched (“Atlantis”)', issues.map((i: any) => i.message));
// Person 5 leaves the list: absent once (kept, in case it is back), then absent again (a removal).
pub.UK = { ...pub.UK, etag: '"uk-3"', text: ukCsv(range(1, 21).filter((n) => n !== 5)) };
const r4 = await S.refreshSanctions(fresh());
ok(r4.recorded === 0 && S._test.records('UK').entries.TST0005?.g === 1, 'absent from one publication: nothing recorded yet, the entry is remembered', S._test.records('UK').entries.TST0005);
pub.UK = { ...pub.UK, etag: '"uk-4"' };
const r5 = await S.refreshSanctions(fresh());
const removed = sanc().filter((c: any) => c.key.startsWith('sanctions:removed:UK:'));
ok(r5.recorded === 1 && removed.length === 1 && /^United Kingdom removed 1 person or entity connected to Russia from its list: TEST PERSON 5$/.test(removed[0].title) && /absent from the publication read .* and from the next one, published 26 Nov 2026/.test(removed[0].detail) && /As listed: TEST PERSON 5 \(individual, Russia\)/.test(removed[0].detail) && removed[0].importance === 5 && removed[0].entityIds.includes('country:GBR'), 'absent from two publications in a row: one “removed from the list” change, naming the list, its date and the entry as listed', removed.map((c: any) => [c.title, c.detail]));
pub.UK = { ...pub.UK, etag: '"uk-5"' };
ok((await S.refreshSanctions(fresh())).recorded === 0, 'and only once');
// A cut-off publication: 16 of 20 entries (80%).
pub.UK = { ...pub.UK, etag: '"uk-short"', text: ukCsv(range(1, 16)) };
const r6 = await S.refreshSanctions(fresh());
const ukSt = S.sanctionsStatus().lists.UK;
ok(r6.recorded === 0 && ukSt.stale === true && ukSt.count === 20 && /under 90% of the 20 last read/.test(ukSt.error || ''), 'a publication at 80% of the last count is refused: the last good copy stays, labelled, with the reason', ukSt);
await S.refreshSanctions(fresh());
ok(downloads().length === 0 && S.sanctionsStatus().lists.UK.stale, 'the same short publication is not downloaded again (the retry is a check of a few hundred bytes)', downloads().map((r) => r.url));
// The next publication has the same smaller size: the list really shrank.
pub.UK = { ...pub.UK, etag: '"uk-short-2"' };
const r7 = await S.refreshSanctions(fresh());
const shrank = CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => c.key.startsWith('data:sanctions:shrank:UK:'));
ok(r7.newPublications === 1 && S.sanctionsStatus().lists.UK.count === 16 && !S.sanctionsStatus().lists.UK.stale && shrank.length === 1 && /shrank from 20 to 16 entries/.test(shrank[0].title), 'a second publication of the same smaller size confirms it: used, and said once', shrank.map((c: any) => c.title));
// 30% new identifiers at once: a new baseline, one "data" change, no designations.
const sBefore = sanc().length;
pub.UK = { ...pub.UK, etag: '"uk-renumbered"', text: ukCsv(range(1, 11), range(1, 5).map((n) => ukRow(`NEW${n}`, `TEST PERSON ${n + 100}`))) };
const r8 = await S.refreshSanctions(fresh());
const reb = CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => c.key.startsWith('data:sanctions:rebaseline:UK:'));
ok(r8.recorded === 1 && sanc().length === sBefore && reb.length === 1 && /5 of 16 entries had identifiers not seen before/.test(reb[0].title) && /announced none of them/.test(reb[0].detail), '31% of the entries new at once: a silent new baseline and one “data” change, not five designations', reb.map((c: any) => [c.title, c.detail]));
// The upgrade: the version before kept first-seen dates only. Its first run here records nothing.
S._test.reset();
for (const id of S.LIST_IDS) CH.kvSet(`sanctions:records:${id}`, null);
const legacy: Record<string, string> = {};
for (const l of [...S.parseOfac(pub.US.sdn, pub.US.add, pub.US.alt), ...S.parseByHeader(pub.EU.text, 'EU'), ...S.parseByHeader(pub.UK.text, 'UK'), ...S.parseUn(pub.UN.text)]) legacy[`${l.list}:${l.id}`] = 'base';
CH.kvSet('sanctions:firstSeen', legacy); CH.kvSet('sanctions:counts', {});
const r9 = await S.refreshSanctions(fresh());
ok(r9.recorded === 0 && S.LIST_IDS.every((id: string) => S._test.records(id)) && CH.kvGet('sanctions:firstSeen', 'x') === null, 'the first run after the upgrade records nothing (the old first-seen dates stand in), then the old store goes', { recorded: r9.recorded });
// The job, started by the scheduler: hourly, and its newest date is the oldest list's.
S._test.reset(); pub.UK = { ...pub.UK, etag: '"uk-6"' };
SC._test.reset(); const T0 = Date.now(); SC._test.pin(T0); SC._test.only(['sanctions']); S.startSanctions(); SC.startScheduler();
await SC._test.tick(T0 + 15_000); await SC._test.idle();
const js = SC.jobStatus('sanctions');
ok(js.everyMs === 3600_000 && js.state === 'ok' && js.newest === '2026-11-23T17:32:46.000Z' && /the oldest list is US’s/.test(js.detail) && js.expectNewestDays === 60, 'the job runs every hour by itself; its newest date is the oldest list’s, named in the detail', { every: js.everyMs, state: js.state, newest: js.newest, detail: js.detail });
// "Last new information" on the Data page: only a publication that added or removed entries. A first
// read, and a list re-dated with the same entries (a new ETag), are read but bring nothing new.
{
  const ageLists = async () => { await CA.pendingWrites(); /* the disk copies are written in the background */ for (const id of S.LIST_IDS) { const f = cacheFile(`sanctions:${id}:v2`); try { const e = JSON.parse(fs.readFileSync(f, 'utf8')); e.fetchedAt = new Date(Date.now() - 2 * 3600_000).toISOString(); fs.writeFileSync(f, JSON.stringify(e)); } catch { /* none */ } await CA._test.forget(`sanctions:${id}:v2`); } CA.retryFailedNow('sanctions'); };
  S._test.reset(); for (const id of S.LIST_IDS) CH.kvSet(`sanctions:records:${id}`, null);
  await forget(...S.LIST_IDS.map((id: string) => `sanctions:${id}:v2`));
  SC._test.state('sanctions').lastNewAt = undefined;
  const first = await SC.runJobNow('sanctions');
  pub.UK = { ...pub.UK, etag: '"uk-redated"' }; await ageLists();
  const redated = await SC.runJobNow('sanctions');
  pub.UK = { ...pub.UK, etag: '"uk-one-more"', text: `${pub.UK.text}\n${ukRow('TST0900', 'TEST PERSON 900')}` }; await ageLists();
  const designated = await SC.runJobNow('sanctions');
  ok(first.lastOutcome === 'fresh' && !first.lastNewAt && /4 new publications read/.test(first.detail || '') && redated.lastOutcome === 'fresh' && !redated.lastNewAt && /1 new publication read/.test(redated.detail || ''), 'a first read of the four lists, then a UK list re-dated with the same entries: both read, neither is “last new information”', { first: [first.lastNewAt, first.detail], redated: [redated.lastNewAt, redated.detail] });
  ok(!!designated.lastNewAt && /1 new publication read, 1 change recorded/.test(designated.detail || ''), 'one new designation: “last new information” is set', { lastNewAt: designated.lastNewAt, detail: designated.detail });
}
// The hourly check reads headers only: an address that stopped redirecting and answers with the whole
// file (5 MB here) is not downloaded by the check.
{
  let pulled = 0;
  const big = () => new ReadableStream({ pull(ctrl) { if (pulled >= 5_000_000) { ctrl.close(); return; } pulled += 16384; ctrl.enqueue(new Uint8Array(16384)); } });
  const was = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init: any = {}) => (String(input) === `${OFAC}SDN.CSV` && init.redirect === 'manual' ? new Response(big(), { status: 200, headers: { 'content-type': 'text/csv' } }) : was(input as any, init))) as typeof fetch;
  const h = await CA.headInfo(`${OFAC}SDN.CSV`, { method: 'GET', redirect: 'manual' });
  globalThis.fetch = was;
  ok(h.status === 200 && pulled < 64 * 1024, 'OFAC’s address answering 200 with the whole 5 MB list: the check reads its headers, under 64 KB of the body', { status: h.status, pulled });
}
SC._test.reset();
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
}

// ───────────────────────── Tariffs ─────────────────────────
console.log('\nTariffs');
const fr = T.parseFederalRegister(JSON.parse(fx('trade', 'federal-register.json')));
ok(fr.length === 5 && !fr.some((a: any) => /Information Collection/.test(a.title)), 'Federal Register: tariff documents kept, unrelated CBP notices dropped', fr.map((a: any) => a.title));
const fa = (n: string) => fr.find((a: any) => a.id === n);
ok(fa('2026-20001').kind === 'tariff' && fa('2026-20001').places.length === 0 && fa('2026-20001').subtype === 'Proclamation', 'a proclamation covering all countries has no country (and never tags the US itself)', fa('2026-20001'));
ok(fa('2026-20002').places.includes('country:CHN') && fa('2026-20004').countries.join() === 'BRA' && fa('2026-20005').countries.join() === 'IND', 'countries named in title or summary', fr.map((a: any) => a.places));
ok(fa('2026-20003').kind === 'trade-remedy' && fa('2026-20003').countries.join() === 'VNM', 'anti-dumping reviews counted separately as trade remedies');
const C = JSON.parse(fx('trade', 'census-imports.json'));
const rows = T.parseCensusImports(C.cur);
const row = (code: string) => rows.find((r: any) => r.code === code);
ok(row('-').placeId === 'world' && row('0003').placeId === 'igo:eu' && !row('1XXX').placeId && !row('0014').placeId, 'Census: total, EU, and country groups (no place) told apart');
ok(row('5700').placeId === 'country:CHN' && near(row('5700').rate, 30) && row('5800').placeId === 'country:KOR' && row('5460').placeId === 'country:MMR', 'effective rate = calculated duty ÷ imports for consumption; Census country names', [row('5800'), row('5460')]);
ok(T.parseCensusImports({ error: 'x' }).length === 0 && T.parseCensusImports([['A', 'B']]).length === 0, 'unexpected responses give no rows, never zeros');
const [m1, m2] = [T._test.monthsBack(1), T._test.monthsBack(2)]; const ya = `${Number(m1.slice(0, 4)) - 1}${m1.slice(4)}`;
seed(`tariffs:census:${m1}:v1`, T.parseCensusImports(C.cur)); seed(`tariffs:census:${m2}:v1`, T.parseCensusImports(C.prev)); seed(`tariffs:census:${ya}:v1`, T.parseCensusImports(C.yearAgo));
seed('tariffs:federal-register:v2', fr);
await T.refreshTariffs();
ok(CH.recentChanges({ kinds: ['tariff'] }).length === 0, 'first load is the baseline: no tariff alerts');
const chn = T.tariffsFor('country:CHN');
ok(chn.us && near(chn.us.row.rate, 30) && near(chn.us.yearAgo.row.rate, 13.16) && chn.us.rank === 3 && chn.actions.length === 1, 'China: effective US tariff, a year earlier, rank among partners, actions naming it', { rate: chn.us?.row.rate, ya: chn.us?.yearAgo?.row.rate, rank: chn.us?.rank, actions: chn.actions.length });
const usa = T.tariffsFor('country:USA');
ok(near(usa.us.row.rate, 10) && usa.us.top[0].placeId === 'country:MEX' && usa.actions.length === 4 && usa.remedies.count === 1, 'United States: rate on all imports, largest partners, every action', { rate: usa.us?.row.rate, top: usa.us?.top?.[0]?.placeId, actions: usa.actions.length });
ok(near(T.tariffsFor('igo:eu').us?.row.rate, 12) && T.tariffsFor('country:VNM').remedies.count === 1 && T.tariffsFor('country:IND').global.length === 1, 'EU row; trade remedies; actions covering all countries listed for every partner');
const eff = T.tariffLayer('us-effective'); const chg = T.tariffLayer('us-change'); const act = T.tariffLayer('us-actions');
ok(near(eff.values.CHN?.value, 30) && !eff.values.EUU && !('world' in eff.values) && near(chg.values.CHN?.value, 30 - 13.16), 'map: effective rate and change from a year earlier, by country (no groups)', { chn: eff.values.CHN, chg: chg.values.CHN });
ok(act.values.CHN?.value === 1 && act.values.BRA?.value === 1 && !act.values.VNM, 'map: tariff actions naming each country (trade remedies left out)', act.values);
// Next month: India and Brazil jump by 15–20 points → alerts; and a new Federal Register action → alert.
CH.kvSet('tariffs:census:alerted', '2000-01'); CH.kvSet('tariffs:seen', fr.filter((a: any) => a.id !== '2026-20005').map((a: any) => a.id));
// As on 1 Nov 2026, when the fixture's documents were recent (only actions of the last 30 days are announced one by one).
await Promise.all([T._test.refreshActions({ now: Date.parse('2026-11-01T12:00:00Z') }), T._test.refreshDuties()]);
const tc = CH.recentChanges({ kinds: ['tariff'] });
ok(tc.some((c: any) => /India rose to 30.0% .* \(from 15.0%/.test(c.title) && c.importance === 7) && tc.some((c: any) => /Brazil rose to 30.0%/.test(c.title)) && !tc.some((c: any) => /China/.test(c.title) && /effective/.test(c.title)), 'month-on-month jumps of 5+ points for large partners become changes', tc.map((c: any) => c.title));
ok(tc.some((c: any) => c.key === 'tariff:2026-20005' && c.entityIds.includes('country:IND')), 'a new tariff action becomes a change for the countries it names');


// ───────────────────────── Tariffs: kept current by the hour ─────────────────────────
console.log('\nTariffs: the Federal Register every hour, the next issue on public inspection, the agencies, the Census key');
const CA = await imp('server/cache.ts');
const SC = await imp('server/schedule.ts');
const KEYS = await imp('server/keys.ts');
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const forget = async (...keys: string[]) => { for (const k of keys) { await CA._test.forget(k); try { fs.rmSync(cacheFile(k)); } catch { /* none */ } } }; // after the write under way, if any
const FR_KEYS = ['tariffs:federal-register:v2', 'tariffs:fr:recent:v1', 'tariffs:fr:inspection:v1', 'tariffs:fr:agencies:v1'];
const NOW = Date.now(); const dayAt = (d: number) => new Date(NOW + d * 86400_000).toISOString().slice(0, 10);
const USTR = { name: 'Trade Representative, Office of United States', slug: 'trade-representative-office-of-united-states' };
const EOP = { name: 'Executive Office of the President', slug: 'executive-office-of-the-president' };
const frDoc = (id: string, date: string, title: string, extra: Record<string, unknown> = {}) => ({ title, type: 'Notice', subtype: null, abstract: null, document_number: id, html_url: `https://www.federalregister.gov/documents/${date.replace(/-/g, '/')}/${id}/doc`, publication_date: date, agencies: [USTR], effective_on: null, ...extra });
let frDocs: any[] = [frDoc('2026-30001', dayAt(-3), 'Notice of Modification of Section 301 Tariff Action on Imports From China'), frDoc('2026-30002', dayAt(-20), 'Additional Duties on Imports From India')];
let piDocs: any[] = []; let agencySlugs = [...T.FR_AGENCIES, ...Array.from({ length: 120 }, (_, i) => `agency-${i}`)];
let census: ((u: URL) => Response) | null = null;
const sent: URL[] = [];
const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (input: unknown) => {
  const u = new URL(String(input)); sent.push(u);
  if (u.host === 'www.federalregister.gov' && u.pathname === '/api/v1/documents.json') {
    const since = u.searchParams.get('conditions[publication_date][gte]') || '';
    const hits = Number(u.searchParams.get('page')) === 1 ? frDocs.filter((d) => d.publication_date >= since) : [];
    return json(hits.length ? { count: hits.length, results: hits } : { description: 'none', count: 0 }); // a search with no match has no results list
  }
  if (u.host === 'www.federalregister.gov' && u.pathname === '/api/v1/public-inspection-documents/current.json') return json({ count: piDocs.length, results: piDocs });
  if (u.host === 'www.federalregister.gov' && u.pathname === '/api/v1/agencies') return json(agencySlugs.map((slug, i) => ({ id: i, slug, name: slug })));
  if (u.host === 'api.census.gov' && census) return census(u);
  throw new Error(`offline check: no network (${u})`);
}) as typeof fetch;
await forget(...FR_KEYS); CH.kvSet('tariffs:seen', null); T._test.reset();
const fr1 = await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
ok(fr1 === undefined && CH.kvGet('tariffs:seen', []).length === 2 && sent.some((u) => /documents\.json/.test(u.pathname)), 'the first complete read of the year is a silent baseline', { recorded: fr1, seen: CH.kvGet('tariffs:seen', null) });
const st1 = T.tariffsStatus().actions;
ok(st1.count === 2 && st1.newest === dayAt(-3) && !st1.error && !st1.partial.length && st1.missingAgencies.length === 0, 'the year, the week and the public inspection list read; the newest document’s own date', st1);
// An hour later a new Section 232 proclamation is published: the hourly read of the week finds it.
frDocs = [frDoc('2026-30003', dayAt(0), 'Adjusting Imports of Copper Into the United States', { type: 'Presidential Document', subtype: 'Proclamation', agencies: [EOP] }), ...frDocs];
sent.length = 0;
const fr2 = await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
const copper = CH.getChange('tariff:2026-30003');
ok(fr2 === 1 && copper && copper.importance === 8 && copper.sourceId === 'federal-register' && copper.at === `${dayAt(0)}T12:00:00Z` && copper.entityIds.includes('country:USA'), 'a document published since the last hourly run is recorded once, with its own date', { fr2, copper });
const weekSearches = sent.filter((u) => /documents\.json/.test(u.pathname));
ok(weekSearches.length === 4 && weekSearches.every((u) => u.searchParams.get('conditions[publication_date][gte]') === dayAt(-T.FR_RECENT_DAYS)) && sent.length === 5, 'the hourly run reads the last week (4 small searches) and the public inspection list; the year waits for its six hours', sent.map((u) => u.pathname + ' ' + (u.searchParams.get('conditions[publication_date][gte]') || '')));
ok((await T._test.refreshActions({ maxAgeSec: 0, now: NOW })) === 0, 'the next hour: nothing new, nothing recorded');
// Public inspection: a proclamation filed today for tomorrow's issue.
piDocs = [{ document_number: '2026-30004', type: 'Presidential Document', title: 'Adjusting Imports of Semiconductors Into the United States', publication_date: dayAt(1), filed_at: `${dayAt(0)}T15:15:00.000-05:00`, filing_type: 'special', agencies: [EOP], html_url: 'https://www.federalregister.gov/public-inspection/2026-30004/adjusting-imports', pdf_url: 'https://public-inspection.federalregister.gov/2026-30004.pdf', subject_1: 'Semiconductors', subject_2: null, subject_3: null },
  { document_number: '2026-30005', type: 'Notice', title: 'Inventory Completion: A Museum', publication_date: dayAt(1), filed_at: `${dayAt(0)}T08:45:00.000-05:00`, agencies: [{ name: 'National Park Service', slug: 'national-park-service' }], html_url: 'https://www.federalregister.gov/public-inspection/2026-30005/x' }];
const fr4 = await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
const semi = CH.getChange('tariff:2026-30004');
ok(fr4 === 1 && semi && semi.importance === 8 && semi.at === new Date(`${dayAt(0)}T20:15:00Z`).toISOString() && /filed for public inspection on .*; to be published/.test(semi.detail) && /public inspection before it is published/.test(semi.detail), 'a proclamation on public inspection is recorded the day before publication, dated when it was filed (another agency’s notice is not)', semi);
ok(T.tariffsStatus().actions.pending === 1 && T.tariffsFor('country:USA').actions.some((a: any) => a.id === '2026-30004' && a.pending), 'it is listed as filed for public inspection until it is published');
frDocs = [frDoc('2026-30004', dayAt(1), 'Adjusting Imports of Semiconductors Into the United States', { type: 'Presidential Document', subtype: 'Proclamation', agencies: [EOP] }), ...frDocs]; piDocs = [];
ok((await T._test.refreshActions({ maxAgeSec: 0, now: NOW + 86400_000 })) === 0 && T.tariffsFor('country:USA').actions.some((a: any) => a.id === '2026-30004' && !a.pending), 'published the next day under the same number: not recorded again, and no longer marked as filed');
// The weekly check of the agencies: one searched agency is no longer in the Federal Register's list.
agencySlugs = agencySlugs.filter((x) => x !== 'commerce-department'); await forget('tariffs:fr:agencies:v1');
await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
await forget('tariffs:fr:agencies:v1'); await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
const gone = CH.recentChanges({ kinds: ['data'] }).filter((c: any) => c.key === 'data:federal-register:agency-missing:commerce-department');
ok(gone.length === 1 && gone[0].importance === 5 && T.tariffsStatus().actions.missingAgencies.join() === 'commerce-department', 'an agency the terminal searches that the Federal Register no longer lists: one “data” change, and the job says so', gone.map((c: any) => c.title));
// After five days off: the documents of those days are recorded once, marked as found late; older ones in one summary.
frDocs = [frDoc('2026-30006', dayAt(-2), 'Notice of Action: Section 301 Tariffs on Vessels From China'), frDoc('2026-30007', dayAt(-45), 'Tariff-Rate Quota for Raw Cane Sugar'), ...frDocs];
await forget('tariffs:federal-register:v2');
const fr6 = await T._test.refreshActions({ maxAgeSec: 0, now: NOW, lastSuccessAt: NOW - 5 * 86400_000, gapMs: 4 * 86400_000 });
const vessels = CH.getChange('tariff:2026-30006'); const backlog = CH.recentChanges({ kinds: ['tariff'] }).filter((c: any) => c.key.startsWith('tariff:backlog:'));
ok(fr6 === 2 && vessels && /Found after the terminal was not running/.test(vessels.detail) && vessels.importance === 6 && backlog.length === 1 && /1 more US tariff action in the Federal Register not seen before/.test(backlog[0].title), 'after five days off: the week’s new document once with the late note (one point less); a 45-day-old one only in a summary', { fr6, vessels: vessels?.detail, backlog: backlog.map((c: any) => c.title) });
// Later the same day another old document appears: its own summary, not lost under the first one's key.
frDocs = [frDoc('2026-30008', dayAt(-60), 'Tariff-Rate Quota for Refined Sugar'), ...frDocs]; await forget('tariffs:federal-register:v2');
await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
const backlog2 = CH.recentChanges({ kinds: ['tariff'] }).filter((c: any) => c.key.startsWith('tariff:backlog:'));
ok(backlog2.length === 2 && backlog2.some((c: any) => /Refined Sugar/.test(c.detail)), 'a second summary of the same size on the same day is recorded too (each is keyed by its documents)', backlog2.map((c: any) => c.key));
// The upgrade: the version before read only the newest 300 documents of each search. On the first read of the
// whole year, an older tariff action it could not see is history, taken in silently; after that, as before.
{ CH.kvSet('tariffs:wholeYear', null); frDocs = [frDoc('2026-30009', dayAt(-80), 'Notice of Tariff Modification on Imports of Lumber'), ...frDocs]; await forget('tariffs:federal-register:v2');
  const n0 = CH.recentChanges({ kinds: ['tariff'], limit: 500 }).length;
  await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
  ok(CH.recentChanges({ kinds: ['tariff'], limit: 500 }).length === n0 && CH.kvGet('tariffs:seen', []).includes('2026-30009') && CH.kvGet('tariffs:wholeYear', null) === true, 'the first read of the whole year after the upgrade records nothing: older documents the version before could not see are history');
  frDocs = [frDoc('2026-30010', dayAt(-70), 'Notice of Tariff Modification on Imports of Copper Wire'), ...frDocs]; await forget('tariffs:federal-register:v2');
  await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
  ok(CH.recentChanges({ kinds: ['tariff'], limit: 500 }).filter((c: any) => c.key.startsWith('tariff:backlog:') && /Copper Wire/.test(c.detail)).length === 1, 'after it, an older document listed late is summarised as before'); }
// The whole year: 1,000 documents a page, every page (the busiest search has about 1,600 a year). A search with more
// than the terminal reads is cut, and the Data page says so.
{ const many = Array.from({ length: 1500 }, (_, i) => frDoc(`2026-4${String(i).padStart(4, '0')}`, dayAt(-40 - Math.floor(i / 10)), `Certain Steel Nails From China: Antidumping Duty Administrative Review ${i}`));
  const yearSince = dayAt(-365); const pagedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const u = new URL(String(input));
    if (u.host === 'www.federalregister.gov' && u.pathname === '/api/v1/documents.json' && u.searchParams.get('conditions[term]') === 'duties' && u.searchParams.get('conditions[publication_date][gte]') === yearSince) {
      sent.push(u); const per = Number(u.searchParams.get('per_page')); const page = Number(u.searchParams.get('page')); const hits = [...frDocs, ...many];
      return json({ count: hits.length, results: hits.slice((page - 1) * per, page * per), ...(page * per < hits.length ? { next_page_url: 'next' } : {}) });
    }
    return pagedFetch(input as any);
  }) as typeof fetch;
  sent.length = 0; await forget('tariffs:federal-register:v2');
  await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
  const yearDuties = sent.filter((u) => u.searchParams.get('conditions[term]') === 'duties' && u.searchParams.get('conditions[publication_date][gte]') === yearSince);
  ok(yearDuties.length === 2 && yearDuties.every((u) => u.searchParams.get('per_page') === '1000') && T.tariffsStatus().actions.count >= 1500 && !T.tariffsStatus().actions.yearCut, 'the whole year is read: 1,000 documents a page, every page (1,500 for “duties” in two requests)', { requests: yearDuties.map((u) => [u.searchParams.get('per_page'), u.searchParams.get('page')]), count: T.tariffsStatus().actions.count });
  T._test.setYearPages(1); await forget('tariffs:federal-register:v2');
  await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
  ok(/^duties \(1,5\d\d documents\)$/.test(T.tariffsStatus().actions.yearCut?.join() || ''), 'a search with more documents than the pages read is cut, and named (never silently)', T.tariffsStatus().actions.yearCut);
  T._test.setYearPages(5); await forget('tariffs:federal-register:v2');
  await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
  ok(!T.tariffsStatus().actions.yearCut, 'read whole again: the note goes');
  globalThis.fetch = pagedFetch; }
// A failed hourly read keeps the list and is not fresh (retried within minutes).
const keepFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => { const u = new URL(String(input)); if (/documents\.json|current\.json/.test(u.pathname)) throw new Error('offline check: the Federal Register did not answer'); return keepFetch(input as any); }) as typeof fetch;
CA.retryFailedNow('tariffs');
await T._test.refreshActions({ maxAgeSec: 0, now: NOW });
const st7 = T.tariffsStatus().actions;
ok(st7.count >= 5 && st7.partial.some((p: string) => /the last week/.test(p)) && st7.partial.some((p: string) => /public inspection/.test(p)), 'the Federal Register not answering: the list held stays, and the run says which reads failed', st7.partial);
globalThis.fetch = keepFetch; CA.retryFailedNow('tariffs');

// Census duties need a free key: without one no request is sent, and the sentence names the key.
const months = [1, 2, 3, 4].map((k) => T._test.monthsBack(k)); const yaM = `${Number(months[0].slice(0, 4)) - 1}${months[0].slice(4)}`;
await forget(...[...months, yaM].map((m) => `tariffs:census:${m}:v1`));
delete process.env.CENSUS_API_KEY; T._test.reset(); sent.length = 0;
await T._test.refreshDuties({ maxAgeSec: 0 });
ok(!sent.some((u) => u.host === 'api.census.gov') && T._test.dutyError() === T.censusNoKey() && T._test.dutyError().startsWith(KEYS.needsKey('CENSUS_API_KEY')) && /api\.census\.gov\/data\/key_signup\.html/.test(T._test.dutyError()) && /It unlocks US duties by country of origin: the effective US tariff on each country’s goods/.test(T._test.dutyError()) && /sends no request/.test(T._test.dutyError()), 'no CENSUS_API_KEY: no request to the Census, and the sentence names the key, where to get it and what it unlocks', T._test.dutyError());
ok(T.tariffsFor('country:CHN').usError === T._test.dutyError() && T.tariffLayer('us-effective').error === T._test.dutyError(), 'the profile and the map layer say the same where the figures would be');
process.env.CENSUS_API_KEY = 'not-a-real-key'; let censusAsked = 0; CA.retryFailedNow('tariffs'); // the cache remembers a failure for 30 s; the job's next run is hours later
census = (u) => { censusAsked++; return new Response(null, { status: 302, headers: { location: 'https://api.census.gov/data/missing_key.html' } }); };
await T._test.refreshDuties({ maxAgeSec: 0 });
ok(/^Census API key missing or invalid/.test(T._test.dutyError() || '') && censusAsked === 1, 'a key the Census sends to its missing_key.html page reads “Census API key missing or invalid”, asked once (not once per month)', { error: T._test.dutyError(), censusAsked });
const C2 = JSON.parse(fx('trade', 'census-imports.json'));
CA.retryFailedNow('tariffs');
census = (u) => { censusAsked++; return json(u.searchParams.get('time') === months[0] ? C2.cur : u.searchParams.get('time') === months[1] ? C2.prev : u.searchParams.get('time') === yaM ? C2.yearAgo : []); };
await T._test.refreshDuties({ maxAgeSec: 0 });
ok(!T._test.dutyError() && T.tariffsStatus().duties?.month === months[0], 'with a good key the latest month is read', T.tariffsStatus().duties);

// The two jobs, started by the scheduler with no page open.
delete process.env.CENSUS_API_KEY; T._test.reset(); await forget(...[...months, yaM].map((m) => `tariffs:census:${m}:v1`)); sent.length = 0;
SC._test.reset(); const T0 = Date.now(); SC._test.pin(T0); SC._test.only(['tariffs', 'census-duties']); T.startTariffs(); SC.startScheduler();
await SC._test.tick(T0 + 30_000); await SC._test.tick(T0 + 34_000); await SC._test.idle();
const jt = SC.jobStatus('tariffs'); const jc = SC.jobStatus('census-duties');
ok(jt.everyMs === 3600_000 && jt.state === 'ok' && jt.newest === dayAt(1) && /Federal Register documents/.test(jt.detail) && jt.expectNewestDays === 7, 'the tariff job runs hourly by itself and reports the newest document’s date', { every: jt.everyMs, state: jt.state, newest: jt.newest, detail: jt.detail });
ok(jc.state === 'ok' && /^Needs CENSUS_API_KEY/.test(jc.detail) && /no request is sent without it/.test(jc.detail) && !sent.some((u) => u.host === 'api.census.gov') && jc.everyMs === 6 * 3600_000, 'the Census job without a key: it says so on the Data page, sends nothing, and is not retried as a failure', jc);
// The year is read every six hours by design: an hourly run while the year's copy is three hours old has read the
// week and the next issue afresh, so it is not a run that "did not refresh"; pages still show the oldest copy's time.
{ await CA.pendingWrites(); const yr = cacheFile('tariffs:federal-register:v2'); const held = JSON.parse(fs.readFileSync(yr, 'utf8')); const old = new Date(Date.now() - 3 * 3600_000).toISOString();
  fs.writeFileSync(yr, JSON.stringify({ ...held, fetchedAt: old })); await CA._test.forget('tariffs:federal-register:v2');
  await SC._test.tick(T0 + 3600_000 + 30_000); await SC._test.idle();
  const j2 = SC.jobStatus('tariffs');
  ok(j2.runs === 2 && j2.state === 'ok' && j2.notRefreshed === false && Date.parse(j2.fetchedAt) > Date.now() - 600_000 && T.tariffsFor('country:USA').actionsAt === old, 'an hourly run on a year’s copy three hours old (read every six hours by design) is not flagged “did not refresh”; the profile still shows the oldest copy’s time', { runs: j2.runs, notRefreshed: j2.notRefreshed, fetchedAt: j2.fetchedAt, actionsAt: T.tariffsFor('country:USA').actionsAt }); }
SC._test.reset(); globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;

await CA.pendingWrites(); (fs.promises as any).writeFile = realWrite; (fs as any).writeFile = realWriteCb;
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll list checks passed');
process.exitCode = failures ? 1 : 0;
