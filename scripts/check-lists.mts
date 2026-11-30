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

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-lists-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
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
// A listing that was not there last time becomes a change (and an alert) for its country.
const seen = CH.kvGet('sanctions:firstSeen', {}); delete seen['UN:KPe.901']; CH.kvSet('sanctions:firstSeen', seen);
await S.refreshSanctions();
const sc = CH.recentChanges({ kinds: ['sanctions'] });
ok(sc.length === 1 && sc[0].entityIds.includes('country:PRK') && sc[0].entityIds.includes('igo:un') && /United Nations Security Council sanctioned 1 person or entity connected to North Korea/.test(sc[0].title), 'new designation → change for the country and the imposing body', sc[0]?.title);
ok(S.SANCTIONS_SOURCE_IDS.every((id: string) => G.sources.has(id)), 'sanctions and tariff sources are in the source list');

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
await T.refreshTariffs();
const tc = CH.recentChanges({ kinds: ['tariff'] });
ok(tc.some((c: any) => /India rose to 30.0% .* \(from 15.0%/.test(c.title) && c.importance === 7) && tc.some((c: any) => /Brazil rose to 30.0%/.test(c.title)) && !tc.some((c: any) => /China/.test(c.title) && /effective/.test(c.title)), 'month-on-month jumps of 5+ points for large partners become changes', tc.map((c: any) => c.title));
ok(tc.some((c: any) => c.key === 'tariff:2026-20005' && c.entityIds.includes('country:IND')), 'a new tariff action becomes a change for the countries it names');


fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll list checks passed');
process.exitCode = failures ? 1 : 0;
