// Offline checks for the knowledge web: links that corroborate or dispute each other, the Wikidata
// backbone (countries, organizations, central banks, cities, companies), data links (trade,
// sanctions, news), computed weights, the indicator catalog, the connections API, and the trade
// explorer (all partners and one pair from UN Comtrade, with US duties and sanctions between them).
// Loaders run through their connectors against a seeded cache — no network.
// Run: npm run check:web
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the day after the fixtures' newest date (30 November 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
const CLOCK = (await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');
// No network from the first line: a request not answered by the stub below fails (the calendar's build,
// started by the modules imported here, used to reach the central banks' pages and the Federal Register).
const realFetch = globalThis.fetch; let stub: (url: string, init?: any) => Response | undefined = () => undefined;
globalThis.fetch = (async (u: any, init?: any) => { const r = stub(String(u), init); if (r) return r; throw new Error(`network call in an offline check: ${String(u).slice(0, 120)}`); }) as any;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-web-check-'));
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (dir: string, f: string) => JSON.parse(fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8'));
const seed = (key: string, payload: unknown) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), payload }));
};

const G = await imp('server/graph.ts');
const CON = await imp('server/web/connectors.ts');
const W = await imp('server/web/wikidata.ts');
const L = await imp('server/web/links.ts');
const WT = await imp('server/web/weights.ts');
const CAT = await imp('server/web/catalog.ts');
const CN = await imp('server/web/connections.ts');
const EC = await imp('server/econCalendar.ts');
const S = await imp('server/sanctions.ts');
const CH = await imp('server/changes.ts');
const SC = await imp('server/schedule.ts');
const CUR = await imp('server/web/currencies.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const rows = (k: string) => WD[k].results.bindings;
const WD = fx('web', 'wikidata.json');
const rel = (from: string, to: string, type: string) => G.relsOfType(from, type, 'out').filter((r: any) => r.to === to);

// ───────────────────────── Parsers ─────────────────────────
console.log('Wikidata parsers');
const names = W.parseCountryNames(rows('countries'));
ok(names.NLD.qid === 'Q55' && names.NLD.names.includes('Niederlande') && !names.NLD.names.includes('Koninkrijk der Nederlanden'), 'two items share a country code: the better-known one wins', names.NLD);
ok(names.DEU.names.length === 5 && names.DEU.sitelinks === 340, 'names in several languages kept per country');
const det = W.parseCountryDetails(rows('countryDetails'));
ok(W.currenciesOn(det.USA).join() === 'USD' && det.USA.forms.length === 2 && W.currenciesOn(det.DEU).join() === 'EUR', 'current currency and forms of government');
const groups: [string[], string | undefined][] = [[['absolute monarchy'], 'monarchy'], [['one-party state', 'socialist state'], 'one-party'], [['federal republic', 'presidential system'], 'presidential'], [['federal parliamentary republic'], 'parliamentary'], [['constitutional monarchy', 'parliamentary system'], 'parliamentary'], [['republic'], undefined]];
ok(groups.every(([f, g]) => W.govGroupOf(f) === g), 'forms of government → the four map groups (unclear forms stay unclassified)', groups.map(([f]) => W.govGroupOf(f)));
const mem = W.parseMemberships(rows('memberships'));
ok(mem.find((m: any) => m.iso3 === 'FIN' && m.org === 'Q7184')?.start === '2023-04-04' && mem.find((m: any) => m.iso3 === 'USA' && m.org === 'Q7184')?.start === '1949', 'membership dates: exact days kept, 1 January dates shown as years');
const orgIds = W.orgsWithMembers(mem);
ok(orgIds.includes('Q41550') && !orgIds.includes('Q999001'), 'organizations need three member countries to be shown', orgIds);
const orgs = W.parseOrgDetails(rows('orgs'));
ok(orgs.find((o: any) => o.qid === 'Q41550')?.short === 'OECD' && orgs.find((o: any) => o.qid === 'Q7184')?.aliases.includes('North Atlantic Treaty Organization'), 'organization names, short names and aliases');
ok(W.yahooSymbol('5', 'XHKG') === '0005.HK' && W.yahooSymbol('BRK.B', 'XNYS') === 'BRK-B' && W.yahooSymbol('7203', 'XTKS') === '7203.T' && W.yahooSymbol('SIE', 'XETR') === 'SIE.DE' && W.yahooSymbol('X', 'ZZZZ') === undefined,
  'quote symbols from exchange codes (Hong Kong padding, US share classes, unknown exchanges skipped)');
const cos = W.parseCompanies(rows('companies'));
const toyota = cos.find((c: any) => c.qid === 'Q53268'); const hsbc = cos.find((c: any) => c.qid === 'Q190464');
ok(toyota.listings.length === 2 && W.primaryListing(toyota).symbol === '7203.T' && W.primaryListing(hsbc).symbol === 'HSBA.L', 'several listings per company; the home exchange is the primary one', [W.primaryListing(toyota), W.primaryListing(hsbc)]);
const cities = W.parseCities([...rows('capitals'), ...rows('bigCities')]);
ok(cities.length === 6 && cities.find((c: any) => c.qid === 'Q1726').pop === 1512491 && cities.find((c: any) => c.qid === 'Q64').capitalOf.join() === 'DEU', 'cities: capitals and big cities merged, largest population kept', cities.length);
const aggCity = W.parseCities([{ city: { value: 'http://www.wikidata.org/entity/Q1218' }, label: { value: 'Jerusalem' }, iso3: { value: 'ISR' }, pop: { value: '1004000' }, coord: { value: 'Point(35.2 31.78)' }, sl: { value: '250' }, capitalOf: { value: 'ISR|PSE' } }]);
ok(aggCity.length === 1 && aggCity[0].capitalOf.join() === 'ISR,PSE' && [W.CAPITALS_QUERY, W.BIG_CITIES_QUERY].every((q: string) => /GROUP BY \?city$/.test(q) && /MAX\(\?p\) AS \?pop/.test(q)) && /hint:Prior hint:rangeSafe true \. FILTER\(\?p >= 1000000\)/.test(W.BIG_CITIES_QUERY) && /FILTER EXISTS \{ \?city wdt:P31\/wdt:P279\* wd:Q486972 \}/.test(W.BIG_CITIES_QUERY),
  'cities are asked one row per city (largest population, one point), so the answer fits the query service’s time limit; a capital of two countries keeps both', aggCity);
ok(!W.keepCity({ qid: 'Q125810971', label: 'Phoenix–Mesa–Scottsdale urban area', iso3: 'USA', pop: 3976313, sitelinks: 0, capitalOf: [] }) && W.keepCity({ qid: 'Q1', label: 'Lagos', iso3: 'NGA', sitelinks: 150, capitalOf: [] }) && W.keepCity({ qid: 'Q2', label: 'Small capital', iso3: 'TUV', sitelinks: 3, capitalOf: ['TUV'] }),
  'a metropolitan or urban area filed as a settlement (few Wikipedia articles) is not added as a city; capitals always are');

// ───────────────────────── Connectors, against the seeded cache ─────────────────────────
console.log('\nWikidata connectors');
const banks = W.parseBanks(rows('banks'));
const coMap = new Map(cos.map((c: any) => [c.qid, c])); W.parseCompanyDetails(rows('companyDetails'), coMap);
seed('wd:countries:v2', { names, details: det });
seed('wd:cities:v1', cities);
// The dates of the population figures, as a made-up answer: Lagos's figure dated 2022, Munich's undated
// (each kept with the figure it dates).
const popDates = { Q8673: { pop: 15388000, at: '2022-01-01T00:00:00Z' }, Q1726: { pop: 1512491, at: null } };
seed('wd:cities:pop-dates:v2', popDates);
seed('wd:organizations:v2', { memberships: mem.filter((m: any) => orgIds.includes(m.org)), orgs, leaders: W.parseHolders(rows('orgLeaders'), 'org') });
seed('wd:central-banks:v2', { banks, heads: W.parseHolders(rows('bankHeads'), 'bank') });
seed('wd:companies:25:v2', [...coMap.values()]);
// Before the upgrade the memberships and governors were announced under other producers, with keys
// without the start date: what those had seen is there (an existing install), and the first run under
// the new keys must not announce every membership and governor again.
CH.kvSet('seen:wikidata-memberships', { v: 2, keys: mem.filter((m: any) => !m.end).map((m: any) => `joined:${m.iso3}:${m.org}`) });
CH.kvSet('seen:central-bank-heads', { v: 2, keys: W.parseHolders(rows('bankHeads'), 'bank').map((h: any) => `governor:${h.of}:${h.person}`) });
// Connectors that need another job first say "waiting" (not "failed") until it has run: on the
// Sources table, the knowledge-web card and the background loaders alike.
console.log('\nConnectors that wait for another job');
// No job starts by itself in this check: one woken after the job it waited for would read the network.
SC._test.only([]);
S.startSanctions(); // the lists job sanctions-web waits for (registered here, never run)
seed('iso4217:list-one', CUR.parseIsoList(fs.readFileSync('scripts/fixtures/markets/iso4217-list-one.xml', 'utf8')));
const webRow = (id: string) => CON.connectorsStatus().find((c: any) => c.id === id);
for (const [id, on, label] of [['wikidata-events', 'wikidata-organizations', 'Wikidata — organizations & memberships'], ['currencies', 'wikidata-countries', 'Wikidata — countries'], ['sanctions-web', 'sanctions', 'Sanctions lists (OFAC, EU, UK, UN)']]) {
  await CON.runConnector(id);
  const row = webRow(id), job = SC.jobStatus(id);
  ok(row.waiting === true && row.waitingOn?.id === on && row.status?.waiting === true && row.status.ok === false && job.state === 'waiting' && job.waitingOn?.id === on && job.retries <= 1 && !job.lastError,
    `${id} before ${on} has run: its connector row and its job say “waiting”, not “failed”`, { row, state: job.state, lastError: job.lastError });
  ok(job.detail.startsWith(`Waiting for ${label}: `) && job.detail.split('Waiting for').length === 2 && row.status.detail === job.detail,
    `${id}: the detail names what it waits for, once, in the same words on the knowledge-web card`, { job: job.detail, card: row.status?.detail });
}
for (const id of ['wikidata-countries', 'wikidata-cities', 'wikidata-organizations', 'wikidata-central-banks', 'wikidata-companies']) {
  const st = await CON.runConnector(id);
  ok(st?.ok, `${id}: ${st?.detail}`, st);
}
{
  const ev = SC.jobStatus('wikidata-events'), cur = SC.jobStatus('currencies');
  const inSec = (j: any) => (Date.parse(j.nextAt) - Date.now()) / 1000;
  ok(ev.nextKind === 'soon' && inSec(ev) <= 2 && cur.nextKind === 'soon' && inSec(cur) <= 2 && webRow('sanctions-web').waiting,
    'once the job a connector waits for has run, the connector runs again within a second or two (here nothing starts by itself); sanctions-web still waits for the lists', { events: [ev.nextKind, inSec(ev)], currencies: [cur.nextKind, inSec(cur)] });
}
ok(!CH.recentChanges({ kinds: ['igo', 'leader'] }).length, 'the first run after the upgrade (new keys with start dates) records nothing: memberships, governors, organisation heads and chairs are a silent baseline', CH.recentChanges({ kinds: ['igo', 'leader'] }).map((c: any) => c.key));
ok(G.countryIdByName('Allemagne') === 'country:DEU' && G.countryIdByName('Vereinigte Staaten') === 'country:USA', 'names in other languages resolve to the country (used by every source reader)');
ok(G.search('Deutschland', { limit: 1 })[0]?.id === 'country:DEU' && G.getEntity('country:DEU').attrs.wikidata === 'Q183', 'search finds countries by their names in other languages; Wikidata id recorded');
ok(G.getEntity('country:SWZ').attrs.govGroupWd === 'monarchy' && (G.getEntity('country:USA').facts || []).some((f: any) => f.label === 'Form of government'), 'form of government added for the map and the profile');

console.log('\nOrganizations, discovered from memberships');
ok(G.getEntity('igo:nato').attrs.wikidata === 'Q7184' && !G.getEntity('igo:wd-q7184'), 'a hand-checked organization is matched by name, not duplicated');
const oecd = G.getEntity('igo:wd-q41550');
ok(oecd && oecd.name === 'Organisation for Economic Co-operation and Development' && oecd.aliases.includes('OECD') && /5 member countries/.test(oecd.summary), 'new organization added from the data (OECD), with members counted', oecd?.summary);
ok(G.membersOf('igo:wd-q41550').length === 5 && G.membersByName('International Energy Agency', []).includes('JPN'), 'member sets come from the graph (e.g. the IEA, used by the reserves notes)');
const usNato = rel('country:USA', 'igo:nato', 'member_of');
ok(usNato.length === 1 && usNato[0].alsoIn?.includes('wikidata-orgs'), 'a membership both sources report is one link with two sources (✓ 2 sources)', usNato);
const gbEu = rel('country:GBR', 'igo:eu', 'member_of');
ok(gbEu.length === 1 && gbEu[0].validTo && gbEu[0].disputes?.some((d: any) => /lists this as current/.test(d.detail)), 'a source that disagrees (UK still in the EU) is recorded as a dispute, not a second link', gbEu);
ok(rel('country:FIN', 'igo:nato', 'member_of').length === 1 && rel('country:FIN', 'igo:nato', 'member_of')[0].alsoIn?.includes('wikidata-orgs'), 'Finland’s 2023 accession: both sources agree');
await CON.runConnector('wikidata-organizations');
ok(rel('country:USA', 'igo:nato', 'member_of')[0].alsoIn.filter((s: string) => s === 'wikidata-orgs').length === 1 && rel('country:GBR', 'igo:eu', 'member_of')[0].disputes.length === 1, 'a refresh replaces its marks instead of piling them up');
ok(G.relsOfType('igo:nato', 'leads', 'in').some((r: any) => G.getEntity(r.from).name === 'Mark Rutte' && (r.origin === 'wikidata-org-leaders' || r.alsoIn?.includes('wikidata-orgs'))), 'organization leaders linked (NATO Secretary-General, confirming the hand-checked record)');
ok(G.relsOfType('igo:wd-q41550', 'headquartered_in', 'out').some((r: any) => r.to === 'city:paris'), 'seat linked to the city record (Paris matched by Wikidata id after the city loader)');
// Later loads: a new member and a departure become alerts (synthetic changes on top of the sample data).
W.applyOrganizations({ memberships: [...mem.filter((m: any) => orgIds.includes(m.org)), { iso3: 'SWE', org: 'Q41550', start: '1961' }, { iso3: 'MEX', org: 'Q826700', start: '2018', end: '2026-06-30' }], orgs, leaders: W.parseHolders(rows('orgLeaders'), 'org') }, new Date().toISOString());
const igoCh = CH.recentChanges({ kinds: ['igo'] });
ok(igoCh.some((c: any) => /Sweden is a member of Organisation for Economic/.test(c.title)) && igoCh.some((c: any) => /Mexico left International Energy Agency \(2026-06-30/.test(c.title)) && igoCh.length === 2, 'membership changes after the first load become alerts (the first load is a silent baseline)', igoCh.map((c: any) => c.title));

console.log('\nCentral banks, cities, companies');
ok(G.relsOfType('country:USA', 'central_bank_of', 'in')[0]?.from === 'institution:wd-q53536', 'one central bank per country: the Federal Reserve System, not a regional Reserve Bank');
ok(G.relsOfType('igo:eu', 'central_bank_of', 'in')[0]?.from === 'institution:wd-q8901' && G.relsOfType('country:DEU', 'central_bank_of', 'in')[0]?.from === 'institution:wd-q153407', 'the ECB serves the euro area (its jurisdiction), the Bundesbank Germany');
ok(G.relsOfType('institution:wd-q8901', 'leads', 'in').some((r: any) => G.getEntity(r.from).name === 'Christine Lagarde') && G.geoAnchor('institution:wd-q53536') === 'country:USA', 'governors linked; a central bank sits in its country on the map');
ok(G.getEntity('city:berlin').attrs.wikidata === 'Q64' && !G.getEntity('city:wd-q64') && G.getEntity('city:wd-q8673')?.attrs.tier === 1, 'cities: Berlin matched, Lagos added (tier 1: over 10 million)');
ok(rel('city:berlin', 'country:DEU', 'capital_of')[0]?.alsoIn?.includes('wikidata-cities'), 'capital confirmed by a second source');
{
  const pop = (id: string) => G.getEntity(id)?.facts?.find((f: any) => f.label === 'Population');
  const base = 'The largest population figure Wikidata records for the city';
  const q = W.POP_DATES_QUERY([{ qid: 'Q8673', pop: 15388000 }, { qid: 'Q999201', pop: 2000000 }]);
  const ans = W.parsePopDates([{ city: { value: 'http://www.wikidata.org/entity/Q8673' }, at: { value: '2022-01-01T00:00:00Z' } }, { city: { value: 'http://www.wikidata.org/entity/Q999201' } }]);
  ok(/VALUES \(\?city \?want\) \{ \(wd:Q8673 15388000\) \(wd:Q999201 2000000\) \}/.test(q) && /\?st ps:P1082 \?p \. FILTER\(\?p = \?want\) OPTIONAL \{ \?st pq:P585 \?when \}/.test(q) && ans.Q8673 === '2022-01-01T00:00:00Z' && ans.Q999201 === null,
    'the date of each figure chosen is asked for that figure (its statement’s point in time, P585); a statement without one is answered undated', { q, ans });
  const lagos = pop('city:wd-q8673');
  ok(lagos?.value === 15388000 && lagos.asOf === '2022' && lagos.note === `${base}.` && /; 1 of 2 population figures dated$/.test(SC.jobStatus('wikidata-cities')?.detail || ''),
    'a city added from Wikidata shows its population figure as of the figure’s date (Lagos: 2022, in a made-up answer); the connector says how many figures are dated', { lagos, detail: SC.jobStatus('wikidata-cities')?.detail });
  // Made-up cities: one whose figure has no date in Wikidata, one added while the dates could not be read.
  const made = (qid: string, label: string, lon: number, n = 2000000) => ({ qid, label, iso3: 'NGA', pop: n, coord: [lon, 6.6], capitalOf: [], sitelinks: 40 });
  W.applyCities([...cities, made('Q999201', 'Made-up City', 3.5)], new Date().toISOString(), { ...popDates, Q999201: { pop: 2000000, at: null } });
  const undated = pop('city:wd-q999201');
  W.applyCities([...cities, made('Q999201', 'Made-up City', 3.5), made('Q999202', 'Made-up Town', 3.6)], new Date().toISOString(), undefined);
  ok(undated?.note === `${base}; year not stated.` && !undated?.asOf && pop('city:wd-q999202')?.note === `${base}; the year of that figure was not read.` && !pop('city:wd-q999202')?.asOf,
    'a figure Wikidata gives no date for says “year not stated”; one whose date could not be read says so', [undated, pop('city:wd-q999202')]);
  // A later run restates the cities the connector added. The retry reads the dates: the town added without them
  // gets its figure's year. The city's new figure (2,100,000) is not dated by the year kept for its old one (a
  // copy of the dates older than the figures, as one kept after a failed read is).
  W.applyCities([...cities, made('Q999201', 'Made-up City', 3.5, 2100000), made('Q999202', 'Made-up Town', 3.6)], new Date().toISOString(),
    { ...popDates, Q999201: { pop: 2000000, at: '2021-01-01T00:00:00Z' }, Q999202: { pop: 2000000, at: '2024-01-01T00:00:00Z' } });
  const city201 = G.getEntity('city:wd-q999201');
  ok(pop('city:wd-q999202')?.asOf === '2024' && pop('city:wd-q999202')?.note === `${base}.` && pop('city:wd-q999201')?.value === 2100000 && !pop('city:wd-q999201')?.asOf
    && pop('city:wd-q999201')?.note === `${base}; the year of that figure was not read.` && /; population 2,100,000 \(Wikidata\)\.$/.test(city201?.summary || ''),
    'a later run restates a city the connector added: the town added while the dates could not be read gets its figure’s year (2024) from the retry; the city’s new figure shows in its fact and summary, not dated by the year read for its old one', [pop('city:wd-q999201'), pop('city:wd-q999202'), city201?.summary]);
  W.applyCities(cities, new Date().toISOString(), popDates); // the links back to the sample's cities
}
ok(G.getEntity('company:apple').attrs.wikidata === 'Q312' && !G.getEntity('company:wd-q312'), 'Apple matched to the hand-checked company by its ticker');
ok((G.getEntity('company:apple').attrs.leaderNotes || []).some((n: string) => /John Ternus/.test(n) && /Tim Cook/.test(n)) && !G.relsOfType('company:apple', 'leads', 'in').some((r: any) => r.origin), 'a different CEO on Wikidata is flagged for checking, not added beside the hand-checked one');
ok(G.getEntity('company:siemens').attrs.wikidata === 'Q81230' && G.getEntity('company:hsbc').attrs.wikidata === 'Q190464' && G.getEntity('company:siemens').attrs.quoteSymbol === 'SIE.DE', 'hand-checked companies matched by their quote symbols (Siemens, HSBC), their data kept');
const nex = G.getEntity('company:wd-q900100');
ok(nex && nex.attrs.quoteSymbol === 'NEXR.ST' && rel('company:wd-q900100', 'city:berlin', 'headquartered_in').length === 1 && G.relsOfType('company:wd-q900100', 'leads', 'in').some((r: any) => G.getEntity(r.from).name === 'Erika Example'),
  'new company from the data: live quote symbol, head office city (matched by Wikidata id), chief executive', nex?.attrs);
ok(G.relsOfType('company:wd-q900100', 'subsidiary_of', 'out').length === 0, 'a parent company not in the web is left out (never a dangling link)');
const ind = W.applyCompanies(['A', 'B', 'C'].map((x, i) => ({ qid: `Q88800${i}`, label: `Example ${x} Shipping`, sitelinks: 30, listings: [], industries: [{ qid: 'Q888999', label: 'shipping industry' }] })), new Date().toISOString());
ok(ind.industries >= 1 && G.getEntity('industry:wd-q888999')?.name === 'Shipping industry' && G.relsOfType('industry:wd-q888999', 'in_industry', 'in').length === 3, 'an industry used by three or more companies becomes a node');

// ───────────────────────── Weights ─────────────────────────
console.log('\nComputed weights');
WT.setSharesForTest({ year: '2026', source: 'IMF World Economic Outlook', byIso3: { USA: 26, CHN: 17, DEU: 4.3, JPN: 3.7, FRA: 3, GBR: 3.4, ITA: 2.2, CAN: 2.1, LUX: 0.07 }, at: new Date().toISOString() });
const wUS = WT.economyWeight('country:USA'), wDE = WT.economyWeight('country:DEU'), wLU = WT.economyWeight('country:LUX');
ok(wUS[0] === 3 && /26% of world GDP/.test(wUS[1]) && wDE[0] === 1.5 && wLU[0] === 0, 'economy weight grows with the log of the GDP share (US 3, Germany 1.5, Luxembourg 0)', [wUS, wDE, wLU]);
const wNato = WT.economyWeight('igo:nato');
ok(wNato[0] === 2.5 && /members combined/.test(wNato[1]), 'an organization’s weight is its members’ combined share (forums capped at 2.5)', wNato);
ok(EC.grade(6, 'Policy-rate decision', ['country:DEU']).importance === 8 && EC.grade(6, 'x', ['country:DEU']).importanceWhy[1].includes('4.3% of world GDP'), 'the calendar’s importance uses the computed weight and says why');
ok(WT.sharesFrom({ USA: { 2026: 30 }, DEU: { 2026: 10 }, XXX: { 2026: 60 } }, '2026').USA === 75, 'shares are of the countries in the web (aggregates and unknown codes ignored)');

// ───────────────────────── Data links ─────────────────────────
console.log('\nData links: trade, sanctions, news');
// Partner codes as parsePartners returns them (ISO numeric; Comtrade's 842 for the US is already mapped to 840).
const usP = { year: '2024', partners: [{ ccn3: '156', exports: 143.5e9, imports: 438.9e9 }, { ccn3: '484', exports: 334e9, imports: 505.9e9 }, { ccn3: '490', exports: 42e9, imports: 116e9 }], world: { exports: 2.06e12, imports: 3.27e12 } };
const cnP = { year: '2024', partners: [{ ccn3: '840', exports: 524.7e9, imports: 163.6e9 }], world: { exports: 3.58e12, imports: 2.59e12 } };
const tl = [...L.tradeLinks('USA', usP), ...L.tradeLinks('CHN', cnP)];
ok(tl.length === 3 && tl[0].value === 582.4e9 && tl[0].data.share === 10.93 && !tl.some((r: any) => r.to === 'country:TWN'), 'trade links sized by goods trade; unattributed areas (Comtrade 490) not guessed', tl.map((r: any) => [r.from, r.to, r.value]));
G.setLiveRels('trade-web', tl);
const usWeb = CN.connectionsFor('country:USA');
const trade = usWeb.groups.find((g: any) => g.type === 'trades_with');
const chn = trade.items.find((i: any) => i.other.id === 'country:CHN');
ok(trade.label === 'Trade partners' && trade.items[0].other.id === 'country:MEX' && chn.data.own.imports === 438.9e9 && chn.data.mirror.exports === 163.6e9 && chn.data.mirror.imports === 524.7e9,
  'one trade entry per partner, ranked by size, with both countries’ reports side by side', chn);
const stories = [
  { title: 'A', url: 'u1', date: '2026-11-04T10:00:00Z', tags: [{ id: 'country:USA' }, { id: 'country:CHN' }, { id: 'company:apple' }] },
  { title: 'B', url: 'u2', date: '2026-11-05T10:00:00Z', tags: [{ id: 'country:USA' }, { id: 'country:CHN' }] },
  { title: 'C', url: 'u3', date: '2026-11-03T10:00:00Z', tags: [{ id: 'country:USA' }, { id: 'company:apple' }] },
  { title: 'D', url: 'u4', date: '2026-11-03T11:00:00Z', tags: [{ id: 'country:FRA' }, { id: 'country:DEU' }] },
];
const nl = L.newsLinks(stories);
ok(nl.length === 2 && nl.find((r: any) => r.from === 'country:CHN' && r.to === 'country:USA')?.value === 2 && nl.find((r: any) => r.to === 'country:USA' && r.from === 'company:apple')?.data.last.title === 'A', 'news links: entities named together in 2+ stories, with the latest headline; one-off pairs dropped', nl);
const S_FX = (f: string) => fs.readFileSync(path.join('scripts/fixtures/trade', f), 'utf8');
seed('sanctions:US:v2', S.parseOfac(S_FX('ofac-sdn.csv'), S_FX('ofac-add.csv'), S_FX('ofac-alt.csv'))); seed('sanctions:UN:v2', S.parseUn(S_FX('un-consolidated.xml')));
seed('sanctions:EU:v2', S.parseByHeader(S_FX('eu-fsf.csv'), 'EU')); seed('sanctions:UK:v2', S.parseByHeader(S_FX('uk-sanctions.csv'), 'UK'));
await S.refreshSanctions(); await new Promise((r) => setTimeout(r, 50));
const sanc = G.relsOfType('country:USA', 'sanctions', 'out');
ok(sanc.some((r: any) => r.to === 'country:RUS' && r.data.programmes.some((p: any) => p.program === 'RUSSIA-EO14024')) && G.relsOfType('igo:eu', 'sanctions', 'out').some((r: any) => r.to === 'country:RUS'), 'sanctions links from each imposer to the countries its programmes target (rebuilt when the lists load)', sanc.map((r: any) => r.to));

// ───────────────────────── Catalog ─────────────────────────
console.log('\nIndicator catalog');
const CF = fx('web', 'catalogs.json');
const wbList = CAT.parseWbCatalog(CF.wb), imfList = CAT.parseImfCatalog(CF.imf);
ok(wbList.length === 4 && wbList.find((m: any) => m.code === 'SP.DYN.LE00.IN').unit === 'years' && wbList.find((m: any) => m.code === 'EN.ATM.CO2E.PC').topics.includes('Climate Change'), 'World Bank catalog: names, units from the name, topics');
ok(imfList.length === 3 && imfList.every((m: any) => m.label), 'IMF catalog: entries without a name dropped');
seed('catalog:wb:v1', wbList); seed('catalog:imf:v1', imfList);
const catRun = await CON.runConnector('indicator-catalog');
ok(catRun.ok && CAT.searchMetrics('life expectancy')[0]?.id === 'wb:SP.DYN.LE00.IN' && CAT.searchMetrics('primary balance')[0]?.id === 'imf:GGXONLB_G01_GDP_PT' && CAT.searchMetrics('NY.GDP.MKTP.CD')[0]?.id === 'wb:NY.GDP.MKTP.CD',
  'any series searchable by words or code', CAT.searchMetrics('life expectancy').map((m: any) => m.id));
ok(CAT.searchMetrics('gdp').length >= 2 && CAT.metricMeta('wb:SP.POP.TOTL')?.topics.includes('Featured'), 'hand-labelled series stay available (and ranked first) alongside the catalog');
// STAT: an IMF series holds the past and the Fund's projections in one list (here six years back to five ahead).
const MK = await imp('server/markets.ts');
const Y = new Date().getFullYear();
seed('imf:NGDP_RPCH', { DEU: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(Y - 6 + i), 1 + i / 10])), FRA: { [Y - 3]: 0.9, [Y - 2]: 1.1 } });
seed('imf:GG_DEBT_GDP', { DEU: { [Y - 2]: 62.1, [Y - 1]: 63.0 } });
seed('imf:meta', { dataset: 'WEO', source: 'World Economic Outlook (October 2026)' });
const stat = await MK.imfSeries('DEU', 'NGDP_RPCH');
ok(stat.latest?.period === String(Y - 1) && stat.latest.value === 1.5 && stat.latest.estimate === true, 'STAT: the latest IMF value is last year’s, labelled an IMF estimate — not the furthest projection', stat.latest);
const projYears = stat.series.filter((p: any) => p.projection).map((p: any) => p.period);
ok(projYears.join() === Array.from({ length: 6 }, (_, i) => String(Y + i)).join() && stat.series.filter((p: any) => !p.projection).every((p: any) => Number(p.period) < Y), 'the current year and later are marked as projections, earlier years are not', projYears);
ok(stat.projections?.from === String(Y) && stat.projections.to === String(Y + 5) && stat.projections.edition === 'World Economic Outlook (October 2026)', 'projections say which years they cover and which edition they come from', stat.projections);
ok((await MK.imfSeries('DEU', 'NGDP_RPCH', 'Fiscal Monitor (October 2026)')).projections.edition === 'Fiscal Monitor (October 2026)', 'a series from another IMF dataset names that dataset’s edition');
const past = await MK.imfSeries('FRA', 'NGDP_RPCH'), gdd = await MK.imfSeries('DEU', 'GG_DEBT_GDP');
ok(past.latest?.period === String(Y - 2) && !past.latest.estimate && !past.projections && gdd.latest?.period === String(Y - 1) && !gdd.latest.estimate && !gdd.projections, 'a series without projections: its last value is the latest, with no projection or estimate label', [past.latest, gdd.latest, gdd.projections]);

// ───────────────────────── Connections API ─────────────────────────
console.log('\nConnections');
const oecdWeb = CN.connectionsFor('igo:wd-q41550');
const members = oecdWeb.groups.find((g: any) => g.key === 'member_of:in');
ok(members.label === 'Members' && members.total === 6 && members.items.every((i: any) => i.sources.includes('wikidata-orgs')), 'an organization’s members (incl. Sweden, added by the later load above), each with its source', members.total);
const natoMembers = CN.connectionsFor('igo:nato').groups.find((g: any) => g.key === 'member_of:in');
ok(natoMembers.items.find((i: any) => i.other.id === 'country:USA').sources.length === 2, 'two-source memberships show both sources');
const nb = CN.neighborhood('igo:nato', { perGroup: 40 });
ok(nb.nodes.find((n: any) => n.focus).id === 'igo:nato' && nb.nodes.some((n: any) => n.id === 'country:USA') && nb.links.some((l: any) => l.source !== 'igo:nato' && l.target !== 'igo:nato'), 'neighborhood network includes links among the neighbors (a web, not a star)', nb.links.filter((l: any) => l.source !== 'igo:nato' && l.target !== 'igo:nato').slice(0, 3));
ok(nb.nodes.find((n: any) => n.id === 'country:USA').weight > nb.nodes.find((n: any) => n.id === 'country:CAN').weight, 'nodes sized by data (share of world GDP)');
const wl = CN.webLayer('igo:wd-q41550');
ok(wl.values.USA === 'member_of:in' && wl.categories.some((c: any) => c.key === 'member_of:in') && wl.values.FRA === 'self', 'map layer: where an entity is connected (and its home country)', wl);
const st = CN.webStats();
ok(st.links > 2000 && st.corroborated > 0 && st.disputed > 0 && st.byType.trades_with === 3, 'web statistics: links, corroborated and disputed', { links: st.links, corroborated: st.corroborated, disputed: st.disputed });

// ───────────────────────── Trade explorer ─────────────────────────
// All partners of a country and one pair from UN Comtrade, with US duties (Census) and sanctions
// between the two. The sanctions lists were loaded above (data links); the Census months are seeded here.
{
const T = await imp('server/tariffs.ts');
const TX = await imp('server/tradeExplorer.ts');
const txt = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;
const C = JSON.parse(txt('trade', 'census-imports.json'));
const [m1, m2] = [T._test.monthsBack(1), T._test.monthsBack(2)]; const ya = `${Number(m1.slice(0, 4)) - 1}${m1.slice(4)}`;
seed(`tariffs:census:${m1}:v1`, T.parseCensusImports(C.cur)); seed(`tariffs:census:${m2}:v1`, T.parseCensusImports(C.prev)); seed(`tariffs:census:${ya}:v1`, T.parseCensusImports(C.yearAgo));
seed('tariffs:federal-register:v2', T.parseFederalRegister(JSON.parse(txt('trade', 'federal-register.json'))));
await T.refreshTariffs();
console.log('\nTrade explorer');
const CT = JSON.parse(txt('trade', 'comtrade.json'));
const pp = TX.parsePartners(CT.partners.data);
const chnP = pp.partners.find((p: any) => p.ccn3 === '156');
ok(pp.world.exports === 2.06e12 && pp.world.imports === 3.27e12 && chnP.exports === 143.5e9 && chnP.imports === 438.9e9, 'partners: world totals and per-partner flows; re-exports and third-party rows left out', chnP);
ok(pp.partners.some((p: any) => p.ccn3 === '250') && pp.partners[0].ccn3 === '484', 'Comtrade codes mapped back (France 251 → 250); sorted by total trade', pp.partners.map((p: any) => p.ccn3));
seed('comtrade:partners:842:v1', { year: '2024', ...pp });
const pv = await TX.partnersView('USA');
const pvChn = pv.partners.find((p: any) => p.iso3 === 'CHN');
ok(near(pvChn.share, ((143.5e9 + 438.9e9) / 5.33e12) * 100, 0.01) && pv.partners.find((p: any) => p.ccn3 === '490')?.areaName === 'Other Asia, n.e.s.', 'share of the reporter’s trade; unattributed areas named, not mapped to a country', pvChn);
const tw = await TX.tradeWithLayer('USA', 'balance');
ok(near(tw.values.CHN?.value, 143.5e9 - 438.9e9, 1) && !tw.values.USA && tw.unreported === 158e9 && tw.year === '2024', 'map: balance with every partner; the reporter itself and n.e.s. areas left off', { chn: tw.values.CHN, unreported: tw.unreported });
const yNow = new Date().getFullYear(); const pyears = [yNow - 6, yNow - 5, yNow - 4, yNow - 3, yNow - 2, yNow - 1].map(String);
const series = TX.pairSeries(CT.pairA.data, CT.pairB.data, pyears);
const s2023 = series.find((x: any) => x.year === '2023');
ok(s2023.aExports === 147.8e9 && s2023.bImports === 164.2e9 && s2023.bExports === 500.3e9 && series.find((x: any) => x.year === '2024').bImports === null, 'pair: each side’s report by year (a year one side has not reported stays empty, not zero)', s2023);
const ch = TX.chapters(CT.products.data, 'X');
ok(ch.length === 6 && ch[0].code === '12' && /Oil seeds/i.test(ch[0].name) && TX.chapters(CT.products.data, 'M')[0].code === '85', 'products by HS chapter, largest first; TOTAL row ignored', ch.slice(0, 2));
seed(`comtrade:pair:842:156:v1`, { series, latestA: '2024', latestB: '2023', products: { year: '2024', reporter: 'USA', exports: ch, imports: TX.chapters(CT.products.data, 'M') } });
const pair = await TX.tradePair('USA', 'CHN');
ok(pair.mirror.year === '2023' && near(pair.mirror.gapAtoB, 11.1, 0.05) && near(pair.mirror.gapBtoA, -14.7, 0.05), 'mirror check on the latest year both reported: US exports vs China’s imports, and the reverse', pair.mirror);
ok(pair.usTariff && near(pair.usTariff.rate, 30) && pair.usTariff.on === 'CHN', 'US tariff on the partner’s goods (Census) shown for pairs with the US', pair.usTariff);
ok(pair.shared.some((g: any) => g.id === 'igo:g20') && pair.sanctions.length === 0, 'shared memberships (G20); no sanctions programme between them in the fixture lists', pair.shared.map((g: any) => g.id));
seed(`comtrade:pair:842:643:v1`, { series: TX.pairSeries([], [], pyears).map((x: any) => (x.year === pyears[4] ? { ...x, aExports: 1e9, aImports: 3e9 } : x)), latestA: pyears[4], products: { year: pyears[4], reporter: 'USA', exports: [], imports: [] } });
const usRus = await TX.tradePair('USA', 'RUS');
ok(usRus.sanctions.some((x: any) => x.list === 'US' && x.target === 'RUS' && x.programmes.some((p: any) => p.program === 'RUSSIA-EO14024')) && !usRus.mirror, 'sanctions between a pair: US programmes aimed at Russia; no mirror check without both reports', usRus.sanctions);
}

// ───────────────────────── Dated statements, market codes, partial failures, curated politics ─────────────────────────
{
const SCH = await imp('server/schedule.ts');
const NET = await imp('server/net.ts');
const CACHE = await imp('server/cache.ts');
const CP = await imp('server/web/curatedPolitics.ts');
for (const h of ['query.wikidata.org', 'comtradeapi.un.org']) NET.setHostPolicy(h, { retries: 0, failThreshold: 100000, minGapMs: 0 });
const bindings = (rows: any[]) => new Response(JSON.stringify({ results: { bindings: rows } }), { status: 200, headers: { 'content-type': 'application/json' } });
const retryInMin = (id: string) => Math.round((Date.parse(SCH.jobStatus(id).retryAt) - Date.now()) / 60_000);

console.log('\nListed companies: the market code is P7534');
const CO = fx('web', 'wikidata-companies.json');
ok(/wdt:P7534 \?mic/.test(W.LISTINGS_QUERY(25)) && !/P2283/.test(W.LISTINGS_QUERY(25)), 'the listings query reads the market identifier code from P7534 (P2283, read before, is “uses”)');
const real = W.parseCompanies(CO.listings.results.bindings);
const cov = W.listingCoverage(real);
ok(cov.listings >= 18 && cov.withMic === cov.listings, 'every listing in Wikidata’s real answer carries a market code', cov);
const realMap = new Map(real.map((c: any) => [c.qid, c])); W.parseCompanyDetails(CO.details.results.bindings, realMap);
const goog: any = realMap.get('Q20800404');
ok(['GOOG', 'GOOGL'].includes(W.primaryListing(goog)?.symbol) && W.listingCountry({ ticker: 'X', mic: 'XNAS', exIsos: ['SWE', 'USA'] }) === 'USA' && W.primaryListing(realMap.get('Q53268'))?.symbol === '7203.T', 'Nasdaq, which Wikidata places in two countries, is not taken as Swedish; Toyota’s home listing is Tokyo', [W.primaryListing(goog), W.primaryListing(realMap.get('Q53268'))]);
const ap = W.applyCompanies([...realMap.values()], new Date().toISOString());
const gid = G.entityByQid('Q20800404'); const ge = gid && G.getEntity(gid);
ok(ap.quoted === realMap.size && ge?.attrs.public === true && ['GOOG', 'GOOGL'].includes(ge.attrs.quoteSymbol), 'Nasdaq companies get a quote symbol and are marked public (they had none before)', { quoted: ap.quoted, of: realMap.size, attrs: ge && { public: ge.attrs.public, quoteSymbol: ge.attrs.quoteSymbol } });
// The same answer without market codes (what the old query gave): the last copy stays, the run says why.
const noMic = CO.listings.results.bindings.map((r: any) => { const { mic, ...rest } = r; return rest; });
stub = (url, init) => (url.startsWith('https://query.wikidata.org/') ? bindings(/pq:P249/.test(new URLSearchParams(String(init?.body || '')).get('query') || '') ? noMic : []) : undefined);
await CACHE._test.forget('wd:companies:25:v2'); seed('wd:companies:25:v2', [...realMap.values()]);
const old = path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('wd:companies:25:v2').digest('hex') + '.json');
fs.writeFileSync(old, JSON.stringify({ fetchedAt: new Date(Date.now() - 4 * 86400_000).toISOString(), payload: [...realMap.values()] }));
const noMicRun = await CON.runConnector('wikidata-companies');
ok(noMicRun.ok && noMicRun.stale === true && /fewer than half, so the answer was not used/.test(noMicRun.detail) && retryInMin('wikidata-companies') === 5, 'an answer where fewer than half of the listings carry a market code is not used: the older copy stays, labelled, and the run is tried again in 5 minutes', { detail: noMicRun.detail, retry: retryInMin('wikidata-companies') });

console.log('\nStatements with dates ahead: in force from their start until their end');
const row = (org: string, person: string, name: string, role: string, start?: string, end?: string) => ({ org: { value: `http://www.wikidata.org/entity/${org}` }, person: { value: `http://www.wikidata.org/entity/${person}` }, name: { value: name }, role: { value: role }, ...(start ? { start: { value: `${start}T00:00:00Z` } } : {}), ...(end ? { end: { value: `${end}T00:00:00Z` } } : {}) });
// The UN's Secretary-General with his term's end as Wikidata records it, and a successor entered ahead (written here).
const un = W.parseHolders([row('Q1065', 'Q1146', 'António Guterres', 'Secretary-General', '2017-01-01', '2026-12-31'), row('Q1065', 'Q999001', 'Successor Example', 'Secretary-General', '2027-01-01')], 'org');
ok(W.holdersOn(un, '2026-12-30').map((h: any) => h.name).join() === 'António Guterres' && W.holdersOn(un, '2027-01-01').map((h: any) => h.name).join() === 'Successor Example', 'a head with an announced end is current until that day; a successor entered ahead is not current before the start', [W.holdersOn(un, '2026-12-30').map((h: any) => h.name), W.holdersOn(un, '2027-01-01').map((h: any) => h.name)]);
ok(/OPTIONAL \{ \?st pq:P582 \?end \} FILTER\(!BOUND\(\?end\) \|\| \(isLiteral\(\?end\) && \?end > NOW\(\)\)\)/.test(W.DETAILS_QUERY('wd:Q312').replace(/\?ceoEnd/g, '?end').replace(/\?ceos/g, '?st')) || /\?ceoEnd/.test(W.DETAILS_QUERY('wd:Q312')), 'the queries ask for statements not yet ended (an end still ahead included), never “no end at all”');
const orgsUN = [...orgs, { qid: 'Q1065', label: 'United Nations', sitelinks: 300, aliases: ['UN'] }];
const memUN = mem.filter((m: any) => orgIds.includes(m.org));
const ahead = { iso3: 'UKR', org: 'Q7184', start: '2027-01-01', from: '2027-01-01' };
const leadersUN = [...W.parseHolders(rows('orgLeaders'), 'org'), ...un];
const a1 = W.applyOrganizations({ memberships: [...memUN, ahead], orgs: orgsUN, leaders: leadersUN }, new Date().toISOString(), '2026-12-30');
const before = CH.recentChanges({ kinds: ['leader', 'igo'] }).length;
const unLead = G.relsOfType('igo:un', 'leads', 'in').filter((r: any) => (r.origin === 'wikidata-org-leaders' || r.alsoIn?.includes('wikidata-orgs')) && !(r.validTo && r.validTo < '2026-12-30'));
ok(unLead.length === 1 && G.getEntity(unLead[0].from)?.name === 'António Guterres' && !G.relsOfType('country:UKR', 'member_of', 'out').some((r: any) => r.to === 'igo:nato') && a1.ahead === 1,
  '30 December 2026: Guterres leads the UN (Wikidata confirms the hand-checked link); a membership entered ahead of its start is not linked yet', { ahead: a1.ahead, unLead: unLead.map((r: any) => [r.from, r.origin, r.alsoIn]) });
W.applyOrganizations({ memberships: [...memUN, ahead], orgs: orgsUN, leaders: leadersUN }, new Date().toISOString(), '2027-01-01');
const fresh = CH.recentChanges({ kinds: ['leader', 'igo'] }).slice(0, Math.max(0, CH.recentChanges({ kinds: ['leader', 'igo'] }).length - before));
ok(fresh.length === 2 && fresh.some((c: any) => c.key === 'orgleader:Q1065:Q999001:2027-01-01' && /United Nations: Successor Example is secretary-general/.test(c.title)) && fresh.some((c: any) => c.key === 'joined:UKR:Q7184:2027-01-01')
  && G.relsOfType('igo:un', 'leads', 'in').filter((r: any) => r.origin === 'wikidata-org-leaders').map((r: any) => G.getEntity(r.from)?.name).join() === 'Successor Example', '1 January 2027: the successor takes office and the member joins, each announced once on the day', fresh.map((c: any) => c.key));
W.applyOrganizations({ memberships: [...memUN, ahead], orgs: orgsUN, leaders: leadersUN }, new Date().toISOString(), '2027-01-01');
ok(CH.recentChanges({ kinds: ['leader', 'igo'] }).length === before + 2, 'the same day again: nothing new');
// The UN's Secretary-General on the days themselves (Guterres's second term ends on 31 December 2026):
// the connector runs on a clock moved to each day, against Wikidata's answer as it reads that day (its
// query keeps a statement only while its end is ahead). Who leads the UN then comes from Wikidata; the
// hand-checked link ends on the day its row gives (an end date is the first day out of office, for
// Wikidata's statements too); the successor is announced once, dated by the source. Successors made up.
{
  const CONS = await imp('server/consistency.ts');
  const sample = W.parseHolders(rows('orgLeaders'), 'org');
  const guterres = (end?: string) => row('Q1065', 'Q1146', 'António Guterres', 'Secretary-General', '2017-01-01', end);
  const readOn = async (iso: string, extra: any[]) => {
    CLOCK.setClock(iso); await CACHE._test.forget('wd:organizations:v2');
    seed('wd:organizations:v2', { memberships: memUN, orgs: orgsUN, leaders: [...sample, ...W.parseHolders(extra, 'org')] });
    return CON.runConnector('wikidata-organizations');
  };
  const leadsNow = () => G.currentRels('igo:un', 'leads', 'in').map((r: any) => `${G.getEntity(r.from)?.name} (${r.origin || 'hand-checked'}${r.alsoIn?.length ? `, also ${r.alsoIn.join()}` : ''})`);
  const handChecked = () => G.relsOfType('igo:un', 'leads', 'in').find((r: any) => !r.origin && G.getEntity(r.from)?.name === 'António Guterres');
  const told = (qid: string) => CH.recentChanges({ kinds: ['leader'], limit: 500 }).filter((c: any) => c.key.startsWith(`orgleader:Q1065:${qid}:`)).map((c: any) => ({ key: c.key, title: c.title, at: c.at, importance: c.importance }));
  const warnings = () => CONS.audit(true).filter((i: any) => i.severity !== 'info' && /igo:un|Guterres|Successor|United Nations/.test(JSON.stringify(i))).map((i: any) => i.message);
  const successor = (qid: string, name: string) => row('Q1065', qid, name, 'Secretary-General', '2027-01-01');
  const resumeAt = Date.now(), resumeReal = CLOCK.RealDate.now(); // where the clock goes back to afterwards
  console.log('\nThe UN’s Secretary-General from 1 January 2027, on the days themselves');
  // Wikidata on time: Guterres's term recorded to end on 31 December, his successor entered ahead.
  await readOn('2026-12-30T12:00:05Z', [guterres('2026-12-31'), successor('Q999101', 'Successor One')]);
  ok(leadsNow().join() === 'António Guterres (hand-checked, also wikidata-orgs)' && !told('Q999101').length && !warnings().length, '30 December 2026: Guterres leads the UN, his hand-checked link confirmed by Wikidata; the successor entered ahead is neither linked nor announced; no warning', { leads: leadsNow(), told: told('Q999101'), warnings: warnings() });
  await readOn('2026-12-31T12:00:05Z', [successor('Q999101', 'Successor One')]);
  const nextAt = SC.jobStatus('wikidata-organizations')?.nextAt;
  ok(!leadsNow().length && handChecked()?.validTo === '2026-12-31' && !handChecked()?.disputes && !told('Q999101').length && !warnings().length && Math.abs(Date.parse(nextAt ?? '') - Date.parse('2027-01-01T00:05:00Z')) < 5000,
    '31 December 2026: the hand-checked link ends that day, as its row gives, and Wikidata’s answer read that day no longer lists Guterres: no head is linked for that day, nothing is recorded or warned, and the connector runs again at 00:05 on 1 January', { leads: leadsNow(), validTo: handChecked()?.validTo, disputes: handChecked()?.disputes, told: told('Q999101'), warnings: warnings(), nextAt });
  await readOn('2027-01-01T00:05:05Z', [successor('Q999101', 'Successor One')]);
  const one = told('Q999101');
  ok(leadsNow().join() === 'Successor One (wikidata-org-leaders)' && one.length === 1 && one[0].key === 'orgleader:Q1065:Q999101:2027-01-01' && one[0].at === '2027-01-01T00:00:00Z' && one[0].importance === 7 && /^United Nations: Successor One is secretary-general \(since 2027\), per Wikidata$/.test(one[0].title) && !warnings().length,
    '1 January 2027, 00:05: the successor leads the UN, from Wikidata, announced once at importance 7 and dated 1 January (the source’s date); no warning', { leads: leadsNow(), told: one, warnings: warnings() });
  await readOn('2027-01-02T12:00:05Z', [successor('Q999101', 'Successor One')]);
  ok(leadsNow().join() === 'Successor One (wikidata-org-leaders)' && told('Q999101').length === 1 && handChecked()?.validTo === '2026-12-31' && !warnings().length, '2 January 2027: the same; the successor is not announced again, Guterres’s link stays ended on 31 December, no warning', { leads: leadsNow(), told: told('Q999101'), warnings: warnings() });
  // Wikidata late: no end recorded for Guterres's term until 2 January, when his successor is entered.
  await readOn('2026-12-30T12:00:10Z', [guterres()]);
  ok(leadsNow().join() === 'António Guterres (hand-checked, also wikidata-orgs)' && !warnings().length, 'Wikidata late, 30 December: Guterres’s term has no end in Wikidata yet; both sources list him, no warning', { leads: leadsNow(), warnings: warnings() });
  await readOn('2026-12-31T12:00:10Z', [guterres()]);
  const disagree = warnings();
  ok(!leadsNow().length && disagree.length === 1 && /wikidata-orgs lists this as current \(since 2017\)/.test(disagree[0]), 'Wikidata late, 31 December: the hand-checked link has ended while Wikidata still lists Guterres: the audit says once that the two sources disagree, naming Wikidata', { leads: leadsNow(), warnings: disagree });
  await readOn('2027-01-02T12:00:10Z', [guterres('2026-12-31'), successor('Q999102', 'Successor Two')]);
  const two = told('Q999102');
  ok(leadsNow().join() === 'Successor Two (wikidata-org-leaders)' && two.length === 1 && two[0].at === '2027-01-01T00:00:00Z' && !warnings().length && !handChecked()?.disputes, 'Wikidata late, 2 January: once Wikidata ends the term and lists the successor, the successor leads the UN, announced once and dated 1 January (the source’s date, the day before it was read), and the disagreement is gone from the audit', { leads: leadsNow(), told: two, warnings: warnings() });
  await readOn('2027-01-03T12:00:10Z', [successor('Q999102', 'Successor Two')]);
  ok(told('Q999102').length === 1 && !warnings().length, 'Wikidata late, 3 January: nothing new, no warning', { told: told('Q999102'), warnings: warnings() });
  // Back to December, where the clock would be had it not moved; the made-up successors' announcements
  // (recorded in January) go, so the checks below see December's feed.
  CLOCK.setClock(resumeAt + (CLOCK.RealDate.now() - resumeReal)); await CACHE._test.forget('wd:organizations:v2');
  seed('wd:organizations:v2', { memberships: mem.filter((m: any) => orgIds.includes(m.org)), orgs, leaders: sample });
  const DBM = await imp('server/db.ts');
  DBM.run("DELETE FROM change_entities WHERE change_key LIKE 'orgleader:Q1065:Q99910_:%'"); DBM.run("DELETE FROM change_feed WHERE key LIKE 'orgleader:Q1065:Q99910_:%'");
}
W.applyOrganizations({ memberships: memUN, orgs, leaders: W.parseHolders(rows('orgLeaders'), 'org') }, new Date().toISOString()); // back to the sample data
const banksBefore = CH.recentChanges({ kinds: ['leader'] }).length;
const nagel = { of: 'Q153407', person: 'Q900077', name: 'Governor Example', role: 'Governor', start: '2022-01-01', from: '2022-01-01', to: '2027-12-31' };
W.applyBanks({ banks, heads: [...W.parseHolders(rows('bankHeads'), 'bank'), nagel] }, new Date().toISOString());
ok(G.relsOfType('institution:wd-q153407', 'leads', 'in').some((r: any) => G.getEntity(r.from)?.name === 'Governor Example' && r.data?.termEnds === '2027-12-31'), 'a governor whose term ends next year is shown now, with the end date (Banxico’s showed nobody while its governor had an announced end)');
ok(CH.recentChanges({ kinds: ['leader'] }).length === banksBefore + 1 && CH.recentChanges({ kinds: ['leader'] })[0].key === 'governor:Q153407:Q900077:2022-01-01', 'a governor not seen before is announced once, keyed by the term’s start', CH.recentChanges({ kinds: ['leader'] })[0]?.key);
ok(W.officerOn([{ qid: 'Q1', name: 'Now', from: '2020-01-01' }, { qid: 'Q2', name: 'Next', from: '2027-03-01' }], '2026-12-31')?.name === 'Now' && W.officerOn([{ qid: 'Q1', name: 'Now', from: '2020-01-01', to: '2027-03-01' }, { qid: 'Q2', name: 'Next', from: '2027-03-01' }], '2027-03-01')?.name === 'Next', 'a chief executive or chair named ahead takes office on the day; the one leaving stays until then');
ok(W.currenciesOn({ currencies: [{ code: 'BGN', to: '2026-01-01' }, { code: 'EUR', from: '2026-01-01' }], forms: [] }, '2025-12-31').join() === 'BGN' && W.currenciesOn({ currencies: [{ code: 'BGN', to: '2026-01-01' }, { code: 'EUR', from: '2026-01-01' }], forms: [] }, '2026-01-01').join() === 'EUR', 'a currency changeover announced ahead: the old one until the day, the new one from it (Bulgaria and the euro)');
G.setLiveRels('test-ahead', [{ from: 'country:UKR', to: 'igo:nato', type: 'member_of', validFrom: '2099-01-01', sourceId: 'wikidata-orgs' }]);
ok(CN.connectionsFor('country:UKR').groups.flatMap((g: any) => g.items).find((i: any) => i.other.id === 'igo:nato')?.current === false, 'a link that starts in the future is not shown as current in the connections');
G.setLiveRels('test-ahead', []);
ok(W.untilNextDay(['2026-12-31', '2027-01-01'], Date.parse('2026-12-31T12:00:00Z')) === Date.parse('2027-01-01T00:05:00Z') - Date.parse('2026-12-31T12:00:00Z'), 'a connector asks to run again just after the next day a dated statement takes effect');

console.log('\nThe trade web: a reporter that fails makes the run stale');
WT.setSharesForTest({ year: '2026', source: 'IMF World Economic Outlook', byIso3: { USA: 26, CHN: 17, DEU: 4.3 }, at: new Date().toISOString() });
seed('comtrade:partners:156:v1', { year: '2024', partners: [{ ccn3: '840', exports: 524.7e9, imports: 163.6e9 }], world: { exports: 3.58e12, imports: 2.59e12 } });
stub = () => undefined; // Comtrade does not answer for Germany
const tw = await CON.runConnector('trade-web');
ok(tw.ok && tw.stale === true && /1 not loaded: DEU/.test(tw.detail) && retryInMin('trade-web') === 5, 'one reporter failing: the links of the others are kept, the run is stale and tried again in 5 minutes', { detail: tw.detail, retry: retryInMin('trade-web') });
// Comtrade answers for Germany, with nothing reported for the last three years (as for Russia since 2022).
stub = (url) => (url.startsWith('https://comtradeapi.un.org/') ? new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) : undefined);
CACHE.invalidate('comtrade:partners:276:v1'); // forget the failure just above (remembered for 30 seconds)
const twNr = await CON.runConnector('trade-web');
ok(twNr.ok && !twNr.stale && /1 report no recent trade to UN Comtrade: DEU/.test(twNr.detail) && !/not loaded/.test(twNr.detail), 'a reporter that publishes nothing to UN Comtrade is said in the detail, not an outage: the run is fresh, not retried every few minutes', twNr.detail);

console.log('\nHand-checked politics against live sources (curated-politics)');
const CPF = fx('web', 'curated-politics.json');
const cpPayload = (o: any = {}) => ({ parties: CPF.parties, people: CPF.people, leaders: CPF.leaders, positions: CPF.positions, holders: CPF.holders, ...o });
const seedCP = async (payload: any) => { await CACHE._test.forget('wd:curated-politics:v1'); await CACHE._test.forget('congress:current'); seed('wd:curated-politics:v1', payload); seed('congress:current', CPF.congress); };
// Before: Labour still led by Starmer and Reeves still Chancellor (the statements as they were before July 2026).
await seedCP(cpPayload({ leaders: CPF.leaders.filter((l: any) => l.person !== 'Q269909').map((l: any) => (l.person === 'Q6383803' ? { ...l, end: undefined } : l)), positions: CPF.positions.map((p: any) => (p.office === 'Q531471' ? { ...p, end: undefined } : p)) }));
const cp1 = await CON.runConnector('curated-politics');
const st1 = CP.curatedPoliticsStatus().findings;
ok(cp1.ok && !cp1.stale && st1.some((f: any) => f.id === 'person:keir-starmer' && f.to === 'party:uk-labour' && f.status === 'confirmed') && st1.some((f: any) => f.id === 'person:rachel-reeves' && f.status === 'confirmed'), 'the party leader and the Chancellor confirmed by Wikidata while their statements were open', st1.filter((f: any) => /starmer|reeves/.test(f.id)));
ok(['person:mike-johnson', 'person:us-t000250', 'person:chuck-schumer', 'person:hakeem-jeffries'].every((id) => st1.some((f: any) => f.id === id && f.status === 'confirmed')), 'the four congressional leaders (the Speaker, the Senate Majority Leader John Thune under the id the Congress list gives him, and the two minority leaders) confirmed by leadership_roles in the congress-legislators list', st1.filter((f: any) => /johnson|t000250|schumer|jeffries/.test(f.id)));
ok(!CH.recentChanges({ kinds: ['leader'] }).some((c: any) => c.key.startsWith('officeholder:')), 'the first run is a silent baseline');
// After: Burnham leads Labour from 17 July 2026; Reeves's term as Chancellor ends on 20 July 2026.
const openLink = (to: string, from: string, type = 'leads') => G.relsOfType(to, type, 'in').find((r: any) => r.from === from && !r.origin);
const notesBefore = { starmer: openLink('party:uk-labour', 'person:keir-starmer')?.note, reeves: openLink('country:GBR', 'person:rachel-reeves', 'holds_office')?.note, staleStarmer: G.getEntity('person:keir-starmer').attrs?.staleNote };
await seedCP(cpPayload());
const cp2 = await CON.runConnector('curated-politics');
const starmerParty = G.relsOfType('party:uk-labour', 'leads', 'in').find((r: any) => r.from === 'person:keir-starmer' && !r.origin);
const reeves = G.relsOfType('country:GBR', 'holds_office', 'in').find((r: any) => r.from === 'person:rachel-reeves' && !r.origin);
const closed = CH.recentChanges({ kinds: ['leader'] }).filter((c: any) => c.key.startsWith('officeholder:'));
ok(starmerParty?.validTo === '2026-07-17' && /Andy Burnham leading Labour Party from 17 July 2026/.test(starmerParty.note) && /Wikidata/.test(starmerParty.note) && /June 2026/.test(starmerParty.note), 'Burnham closes Starmer’s hand-checked party leadership on 17 July 2026, with a note naming Burnham, the source and the check month', starmerParty);
ok(reeves?.validTo === '2026-07-20' && /Chancellor of the Exchequer ending on 20 July 2026; no successor is recorded yet/.test(reeves.note), 'Reeves’s term as Chancellor is closed on 20 July 2026 from her own record (position held)', reeves);
ok(closed.length === 2 && closed.some((c: any) => /Labour Party: Andy Burnham leads the party \(since 17 July 2026\); Keir Starmer’s hand-checked term is closed/.test(c.title) && c.importance === 6) && closed.every((c: any) => c.sourceId === 'wikidata' && c.url && c.at),
  'each closure is one “leader” change with its source, link and the source’s own date', closed.map((c: any) => c.title));
const cp3 = await CON.runConnector('curated-politics');
ok(CH.recentChanges({ kinds: ['leader'] }).filter((c: any) => c.key.startsWith('officeholder:')).length === 2 && /2 closed by newer live records/.test(cp3.detail) && !/new change/.test(cp3.detail) && G.getEntity('party:uk-labour').attrs?.leaderNotes?.some((n: string) => /Andy Burnham/.test(n)),
  'a second run records nothing new, and still counts and notes the terms it closed', cp3.detail);
// Wikidata takes the closures back (the edits reverted): both hand-checked terms are open again, their
// own notes back and the person's flag gone, said once; a further run records nothing.
await seedCP(cpPayload({ leaders: CPF.leaders.filter((l: any) => l.person !== 'Q269909').map((l: any) => (l.person === 'Q6383803' ? { ...l, end: undefined } : l)), positions: CPF.positions.map((p: any) => (p.office === 'Q531471' ? { ...p, end: undefined } : p)) }));
const cpBack = await CON.runConnector('curated-politics');
const starmerBack = openLink('party:uk-labour', 'person:keir-starmer'), reevesBack = openLink('country:GBR', 'person:rachel-reeves', 'holds_office');
const reopenedCh = () => CH.recentChanges({ kinds: ['leader'], limit: 500 }).filter((c: any) => c.key.startsWith('officeholder:reopened:'));
ok(starmerBack && !starmerBack.validTo && starmerBack.note === notesBefore.starmer && reevesBack && !reevesBack.validTo && reevesBack.note === notesBefore.reeves && G.getEntity('person:keir-starmer').attrs?.staleNote === notesBefore.staleStarmer && /0 closed by newer live records/.test(cpBack.detail),
  'the source takes the closures back: both terms are open again, with their own notes, and the person is no longer flagged', { starmer: starmerBack, reeves: reevesBack?.validTo, detail: cpBack.detail });
ok(reopenedCh().length === 2 && reopenedCh().every((c: any) => c.importance === 5 && c.kind === 'leader' && /is open again/.test(c.title)) && reopenedCh().some((c: any) => c.key === 'officeholder:reopened:party:party:uk-labour:party-leader:person:keir-starmer:2026-07-17'),
  'one “leader” change for each term opened again (importance 5: a correction by the source)', reopenedCh().map((c: any) => [c.key, c.title]));
await CON.runConnector('curated-politics');
ok(reopenedCh().length === 2 && CH.recentChanges({ kinds: ['leader'], limit: 500 }).filter((c: any) => c.key.startsWith('officeholder:')).length === 4, 'a third run records nothing more');
await seedCP(cpPayload()); await CON.runConnector('curated-politics'); // closed again, as the checks below expect
ok(openLink('party:uk-labour', 'person:keir-starmer')?.validTo === '2026-07-17' && CH.recentChanges({ kinds: ['leader'], limit: 500 }).filter((c: any) => c.key.startsWith('officeholder:')).length === 4, 'closed again by the same records: the same closure, not announced a second time');
{ const fr = CP.reconcile(cpPayload(), CPF.congress, { wikidata: '2026-11-30T23:02:59Z', congress: '2026-11-30T22:33:34Z' });
  const lab = fr.find((f: any) => f.link.person.id === 'person:keir-starmer' && f.status === 'closed'); const spk = fr.find((f: any) => f.link.person.id === 'person:mike-johnson');
  ok(/read 2026-11-30 23:02 UTC/.test(lab?.text || '') && /read 2026-11-30 22:33 UTC/.test(spk?.text || ''), 'each note gives the retrieval time of the source it rests on (Wikidata for the party leader, the Congress list for the Speaker)', [lab?.text, spk?.text]); }
{ // A new head of an organisation from 1 January (written here: NATO's Secretary-General leaves on that
  // day, a successor starts it). The Wikidata connector links and announces the successor; closing the
  // hand-checked term reads the start as a day and adds no second announcement of the same event.
  const natoRows = [row('Q7184', 'Q900001', 'Mark Rutte', 'Secretary-General', '2024-10-01', '2027-01-01'), row('Q7184', 'Q999002', 'Successor Nato', 'Secretary-General', '2027-01-01')];
  W.applyOrganizations({ memberships: memUN, orgs, leaders: [...W.parseHolders(rows('orgLeaders'), 'org').filter((h: any) => h.of !== 'Q7184'), ...W.parseHolders(natoRows, 'org')] }, new Date().toISOString(), '2027-01-02');
  const natoNews = () => CH.recentChanges({ kinds: ['leader'], limit: 500 }).filter((c: any) => c.entityIds.includes('igo:nato'));
  ok(natoNews().length === 1 && natoNews()[0].key === 'orgleader:Q7184:Q999002:2027-01-01', 'the connector announces the new Secretary-General once', natoNews().map((c: any) => c.key));
  const cpN = await CON.runConnector('curated-politics');
  const rutte = G.relsOfType('igo:nato', 'leads', 'in').find((r: any) => r.from === 'person:mark-rutte' && !r.origin);
  ok(rutte?.validTo === '2027-01-01' && /from 1 January 2027/.test(rutte.note || '') && !/Invalid/.test(`${rutte.note} ${G.getEntity('person:mark-rutte')?.attrs?.staleNote}`), 'the hand-checked term is closed on the successor’s first day, written as a date (the connector stores a 1 January start as its year)', { validTo: rutte?.validTo, note: rutte?.note, detail: cpN.detail });
  ok(natoNews().length === 1, 'closing the hand-checked term adds no second announcement of the same new Secretary-General', natoNews().map((c: any) => c.title));
  // 120 days on, the feed drops the announcement (pruneChanges); the closed term is checked again every
  // day and must still not be announced as news.
  (await imp('server/db.ts')).run('DELETE FROM change_feed WHERE key = ?', 'orgleader:Q7184:Q999002:2027-01-01');
  await CON.runConnector('curated-politics');
  ok(natoNews().length === 0, 'once the feed has dropped that announcement (after 120 days), the daily check of the closed term does not announce it again', natoNews().map((c: any) => c.title));
  W.applyOrganizations({ memberships: memUN, orgs, leaders: W.parseHolders(rows('orgLeaders'), 'org') }, new Date().toISOString()); // back to the sample data
}
{ // A first run that could not read one of its sources is not the baseline: a run that reads both is.
  const wdKey = 'wd:curated-politics:v1'; const realCP = CH.kvGet('seen:officeholders', null);
  CH.kvSet('seen:officeholders', null); await CACHE._test.forget(wdKey); fs.rmSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(wdKey).digest('hex') + '.json'), { force: true });
  stub = () => undefined; // Wikidata does not answer; the Congress list is held
  const part = await CON.runConnector('curated-politics');
  ok(part.ok && part.stale === true && CH.kvGet('seen:officeholders', null) === null, 'with Wikidata unreadable on a first run, nothing is taken as the baseline (the run is stale and tried again)', { detail: part.detail, seen: CH.kvGet('seen:officeholders', null) });
  await seedCP(cpPayload()); CACHE.retryFailedNow(wdKey);
  const full = await CON.runConnector('curated-politics');
  ok(!full.stale && (CH.kvGet('seen:officeholders', null)?.keys?.length ?? 0) >= 2, 'the next run, reading both sources, is the baseline', CH.kvGet('seen:officeholders', null));
  CH.kvSet('seen:officeholders', realCP);
}
ok(CP.leadershipTitle('Speaker of the House of Representatives') === CP.leadershipTitle('Speaker of the House') && CP.roleMatches('Vice-Chancellor and Minister of Finance', 'Federal Minister of Finance') && !CP.roleMatches('Chancellor of the Exchequer', 'Member of the 59th Parliament of the United Kingdom')
  && !CP.roleMatches('Chancellor of the Exchequer', 'Shadow Chancellor of the Exchequer') && !CP.roleMatches('Prime Minister', 'Deputy Prime Minister of the United Kingdom') && CP.roleMatches('Vice-Chancellor and Minister of Finance', 'Vice-Chancellor of Germany'),
  'role names are matched word by word, part by part; a shadow, deputy or vice office is another office');
const AUD = await imp('server/consistency.ts');
const issues = AUD.audit(true);
ok(issues.some((i: any) => i.category === 'term-closed-by-live-data' && /Andy Burnham/.test(i.message)), 'the audit lists the terms closed by live data', issues.filter((i: any) => i.category === 'term-closed-by-live-data').slice(0, 3));
const usaOnly = [G.getEntity('country:USA')];
const later = CP.staleRatings(usaOnly, new Date('2027-08-01T00:00:00Z'));
ok(!CP.staleRatings(usaOnly, new Date('2026-11-30T00:00:00Z')).length && later.length === 3 && later.some((i: any) => /S&P Global rating AA\+ \(rating action of 2011-08\) was last checked in June 2026, more than 12 months ago/.test(i.message)),
  'hand-kept credit ratings: none flagged while the June 2026 check is under a year old (an action of 2011 confirmed then is not stale); all flagged once it is', later.map((i: any) => i.message));
{
  // No copy of the dates of the cities' population figures, and Wikidata not answering (the fetch stub):
  // the cities are still read, and the run is not fresh, so it is tried again. Last, as its failed
  // request counts against Wikidata's host.
  // First a copy of the dates older than the figures (it dates another figure for Lagos): the run restates
  // Lagos without that figure's year, and counts only the figures it dates.
  await CACHE._test.forget('wd:cities:pop-dates:v2');
  seed('wd:cities:pop-dates:v2', { ...popDates, Q8673: { pop: 15000000, at: '2020-01-01T00:00:00Z' } });
  const older = await CON.runConnector('wikidata-cities');
  const lagosNow = G.getEntity('city:wd-q8673')?.facts?.find((f: any) => f.label === 'Population');
  ok(older?.ok && /^6 cities \(0 new, 6 matched\); 0 of 2 population figures dated$/.test(older.detail) && lagosNow?.value === 15388000 && !lagosNow.asOf && lagosNow.note === 'The largest population figure Wikidata records for the city; the year of that figure was not read.',
    'a copy of the dates read for older figures dates none of today’s: Lagos (15,388,000) is not shown as of the 2020 read for 15,000,000, and the run counts 0 figures dated', { detail: older?.detail, lagosNow });
  await CACHE._test.forget('wd:cities:pop-dates:v2');
  fs.rmSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('wd:cities:pop-dates:v2').digest('hex') + '.json'), { force: true });
  const noDates = await CON.runConnector('wikidata-cities');
  ok(noDates?.ok && noDates.stale === true && /^6 cities \(0 new, 6 matched\); the dates of the population figures were not read: query\.wikidata\.org: network call in an offline check: https:\/\/query\.wikidata\.org\//.test(noDates.detail) && SC.jobStatus('wikidata-cities')?.lastOutcome === 'stale',
    'when the dates of the population figures cannot be read, the cities are still read and the run is not fresh, so it is tried again', noDates);
}
globalThis.fetch = realFetch;
}

// Windows keeps the SQLite file locked until exit, so cleanup may fail there; a leftover temp folder is harmless.
try { fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(failures ? `\n${failures} check(s) failed` : '\nAll web checks passed');
process.exitCode = failures ? 1 : 0;
