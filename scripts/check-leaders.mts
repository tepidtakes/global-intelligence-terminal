// Offline checks for leaders and tenure (function LEAD, server/leaders.ts and its loader in
// server/augment.ts): the Wikidata statement parser, each term's own office name, who counts as in
// office now, ended terms as dated links in the knowledge web, departures between two loads (each
// exactly once, and only when they are news), the term-ends-within-12-months rule from both sources,
// the pages' payloads, staleness and the function's examples.
// Fixtures: real answers of the Wikidata Query Service (CC0) cut to a few countries, in
// scripts/fixtures/leaders; the edits between loads and the rare cases are made here, in code, and
// say so. Dates of the transitions replayed between loads are moved to the last few days, so the
// check does not depend on the day it runs. Run: npm run check:leaders
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the day after the fixtures' newest date (30 November 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-leaders-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const KEY = 'wd:leaders:v3';
const seed = (payload: unknown, at = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(KEY).digest('hex') + '.json'), JSON.stringify({ fetchedAt: at, payload }));
};
const fixture = (f: string) => JSON.parse(fs.readFileSync(path.resolve('scripts/fixtures/leaders', f), 'utf8'));
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

const S = await imp('shared/leaders.ts');
const L = await imp('server/leaders.ts');
const G = await imp('server/graph.ts');
const A = await imp('server/augment.ts');
const Ch = await imp('server/changes.ts');
const Cache = await imp('server/cache.ts');
const F = await imp('shared/functions.ts');
const today = S.todayIso();
const day = (n: number) => S.addDays(today, n);

// ───────────────────────── Helpers shared with the pages ─────────────────────────
console.log('Dates and tenure');
ok(S.daysBetween('2017-05-14', '2017-05-15') === 1 && S.daysBetween('2020-02-28', '2020-03-01') === 2 && S.daysBetween(undefined, '2020-01-01') === null && S.daysBetween('2020-13-01', '2020-01-01') === null, 'days between two dates; a missing or impossible date gives null');
ok(S.tenureText(3108) === '8 years 6 months' && S.tenureText(45) === '1 month' && S.tenureText(12) === '12 days' && S.tenureText(1) === '1 day' && S.tenureText(366) === '1 year' && S.tenureText(30 * 365.25 + 40) === '30 years', 'time in office in words', [S.tenureText(3108), S.tenureText(45), S.tenureText(12), S.tenureText(366), S.tenureText(30 * 365.25 + 40)]);
ok(S.tenureText(800, true) === 'about 2 years 2 months' && S.tenureText(null) === '' && S.tenureText(-3) === '', '"about" when a date is known only to the month or year; nothing for a missing or reversed term', [S.tenureText(800, true)]);
ok(S.preciseDate('1982-01-01', 'year') === '1982' && S.preciseDate('2017-05-01', 'month') === 'May 2017' && S.preciseDate('2017-05-14') === '14 May 2017' && S.preciseDate('x') === '', 'a year-only date is never shown as 1 January');
const short = ['Barack Obama', 'Xi Jinping|CHN', 'Lee Jae Myung|KOR', 'Hans-Adam II, Prince of Liechtenstein', 'Carl XVI Gustaf of Sweden', 'King Charles III', 'Mohammed bin Salman', 'Emperor Naruhito', 'Rama X of Thailand'].map((x) => S.shortName(...(x.split('|') as [string, string])));
ok(short.join('|') === 'Obama|Xi|Lee|Hans-Adam II|Carl XVI Gustaf|Charles III|Mohammed bin Salman|Naruhito|Rama X', 'short names on the timeline: family names (first in China and Korea), regnal names with their number, never a country’s name', short);

console.log('Which election decides which office');
const dec = (o: string, n = '') => { const d = S.electionDecides(o, n); return `${d.presidential ? 'P' : '-'}${d.legislative ? 'L' : '-'}`; };
ok(dec('President') === 'P-' && dec('President (first round)') === 'P-' && dec('House of Representatives') === '-L' && dec('Parliament') === '-L' && dec('General') === 'PL' && dec('President and National Assembly') === 'PL', 'presidential, legislative and general votes', [dec('President'), dec('House of Representatives'), dec('General'), dec('President and National Assembly')]);
ok(dec('Parliament', '2026 Dominican general election') === '-L' && dec('Senate and Congress of Deputies', '2026 Spanish general election') === '-L' && dec('President, Senate and House of Representatives', '2027 Nigerian general election') === 'PL', 'a "general election" whose office text names a parliament decides the parliament, not a president chosen separately', [dec('Parliament', '2026 Dominican general election')]);
ok(dec('Senate') === '--' && dec('House of Councillors') === '--' && dec('Referendum') === '--' && dec('Local') === '--' && dec('Regional') === '--' && dec('', '2027 Ruritanian constitutional referendum') === '--', 'upper houses alone, referendums and local votes decide neither office');
ok(dec('Sejm and Senate', '2027 Poland election — Sejm and Senate') === '-L' && dec('Council of States and National Council', '2027 Swiss federal election') === '-L', 'a vote for both houses decides the lower one’s government, though it names the senate too (Poland, 11 November 2027)', [dec('Sejm and Senate', '2027 Poland election — Sejm and Senate')]);
ok(S.electionFor('hos', 'Emperor of Japan', false) === null && S.electionFor('hos', 'King of the Netherlands', false) === null && S.electionFor('hos', 'President of the French Republic', false) === 'presidential', 'a monarch’s office goes to no election; a president’s to a presidential one');
ok(S.electionFor('hog', 'Prime Minister of Japan', false) === 'legislative' && S.electionFor('hog', 'Federal Chancellor of Germany', false) === 'legislative' && S.electionFor('hog', 'President of Colombia', true) === 'presidential' && S.electionFor('hog', 'President of the Government of Spain', false) === 'legislative' && S.electionFor('hog', 'Supreme Leader', false) === null, 'a prime minister’s office goes to the parliament’s election; a president who also heads the government to the presidential one');

// ───────────────────────── The statement parser ─────────────────────────
console.log('Wikidata statements → terms');
const raw35 = fixture('wikidata-p35.json'), raw6 = fixture('wikidata-p6.json');
const offices = L.parseOffices(fixture('wikidata-offices.json').results.bindings);
ok(offices.GBR?.hog === 'Prime Minister of the United Kingdom' && offices.IRN?.hos === 'President of Iran' && offices.TUR?.hog === 'President of Turkey' && !offices.ZZZ, 'today’s office names: the best-ranked one (Iran’s item ranks “President of Iran” first as head of state; Turkey’s head of government is now the president)', [offices.GBR, offices.IRN, offices.TUR]);
const t35 = L.parseTerms(raw35.results.bindings), t6 = L.parseTerms(raw6.results.bindings);
const statements = (raw: any) => new Set(raw.results.bindings.filter((r: any) => /entity\/Q\d+$/.test(r.person.value)).map((r: any) => r.st.value)).size;
ok(t35.length === statements(raw35) && t6.length === statements(raw6), 'one term per statement (rows repeated for several qualifiers are merged)', [t35.length, statements(raw35), t6.length, statements(raw6)]);
ok(t35.filter((t: any) => t.end).length >= 50 && t6.filter((t: any) => t.end).length >= 100, 'ended terms are kept (they used to be filtered out in the query)', [t35.filter((t: any) => t.end).length, t6.filter((t: any) => t.end).length]);
const sheinbaum = t6.find((t: any) => t.key === 'MEX' && t.qid === 'Q5771800');
ok(sheinbaum?.name === 'Claudia Sheinbaum' && !L.isEnded(sheinbaum), 'a holder with only an all-languages ("mul") label keeps her name: Mexico’s president is no longer dropped', sheinbaum);
const lieUnknown = t6.filter((t: any) => t.key === 'LIE' && t.endUnknown);
ok(lieUnknown.length === 5 && lieUnknown.every((t: any) => L.isEnded(t) && !t.end), 'an end given as "unknown value" means the term is over, its date not recorded', lieUnknown.length);
const alliana = t35.find((t: any) => t.key === 'PRY' && t.qid === 'Q51885479');
ok(alliana?.acting === 'acting president' && !L.isEnded(alliana), 'an acting holder is marked as acting (role qualifier)', alliana);
const arnold = t35.find((t: any) => t.key === 'DEU' && t.acting === 'acting');
ok(arnold && arnold.start === '1949-09-07' && arnold.end === '1949-09-11', 'an acting holder of an ended term keeps both dates', arnold);
const undatedLie = t6.filter((t: any) => t.key === 'LIE' && !t.start);
ok(undatedLie.length >= 4, 'holders without a start date are kept (and shown as such)', undatedLie.length);
const delaMadrid = t35.find((t: any) => t.key === 'MEX' && t.qid === 'Q296691');
ok(delaMadrid?.start === '1982-01-01' && delaMadrid.startPrecision === 'year' && delaMadrid.endPrecision === 'year', 'a date known only to the year says so', delaMadrid);
const putin = t35.filter((t: any) => t.key === 'RUS' && t.qid === 'Q7747');
ok(putin.length === 2 && putin.some((t: any) => t.start === '2000-05-07' && t.end === '2008-05-07') && putin.some((t: any) => t.start === '2012-05-07' && !t.end && t.preferred), 'a person with two spells in one office: two terms, the current one of preferred rank', putin);
// Rare shapes, written here: one statement over two rows (two role qualifiers), a person given as
// "unknown value", a person with no label at all, an end time that is not a date, and junk rows.
const lit = (v: string) => ({ type: 'literal', value: v }); const dt = (v: string) => ({ type: 'literal', datatype: 'http://www.w3.org/2001/XMLSchema#dateTime', value: `${v}T00:00:00Z` });
const st = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/statement/${id}` }); const person = (q: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${q}` });
const rare = L.parseTerms([
  { iso: lit('ZZA'), st: st('ZZA-1'), person: person('Q900001'), en: lit('Test Holder'), start: dt('2020-01-01'), startPrec: lit('11'), role: lit('legal agent') },
  { iso: lit('ZZA'), st: st('ZZA-1'), person: person('Q900001'), en: lit('Test Holder'), start: dt('2020-01-01'), startPrec: lit('11'), role: lit('interim'), cause: lit('resignation') },
  { iso: lit('ZZA'), st: st('ZZA-2'), person: { type: 'uri', value: 'http://www.wikidata.org/.well-known/genid/abc' }, en: lit('Unknown') },
  { iso: lit('ZZA'), st: st('ZZA-3'), person: person('Q900003') },
  { iso: lit('ZZA'), st: st('ZZA-4'), person: person('Q900004'), en: lit('Odd End'), start: dt('2001-02-03'), end: lit('sometime') },
  null, 7, {}, { iso: lit('ZZA') },
]);
ok(rare.length === 2 && rare[0].acting === 'interim' && rare[0].endCause === 'resignation' && !rare[0].end, 'two rows of one statement merge (an "interim" role marks it acting; "legal agent" does not); an unknown or unlabelled person and junk rows are skipped', rare);
ok(rare[1]?.endUnknown === true && L.isEnded(rare[1]), 'an end time that is not a date counts as ended, date not recorded', rare[1]);
ok(L.parseTerms(null as any).length === 0 && L.parseTerms({ rows: 1 } as any).length === 0, 'a malformed answer gives no terms rather than an error');
ok(!L.isEnded({ end: day(30) }) && L.isEnded({ end: today }) && L.isEnded({ end: day(-1) }) && !L.isEnded({}), 'a future end date is a term still running; an end date today or earlier is over');
ok(/FILTER\(\?rank != wikibase:DeprecatedRank\)/.test(L.termsQuery('P35')) && /OPTIONAL \{ \?st pq:P582 \?end \}/.test(L.termsQuery('P6')) && !/FILTER NOT EXISTS \{ \?st pq:P582/.test(L.termsQuery('P6')) && /"mul"/.test(L.termsQuery('P6')), 'the query asks for ended terms (no end-date filter), skips deprecated statements and falls back to the "mul" label');
ok(!/schema:description/.test(L.termsQuery('P6')) && /schema:description/.test(L.descQuery(['Q1', 'Q2', 'bad'])) && !/bad/.test(L.descQuery(['Q1', 'bad'])), 'descriptions come from a separate, batched query (with them the head-of-government query took about 25 s of Wikidata’s 60)');
const descTerms = [{ key: 'ZZA', statement: 'd1', qid: 'Q900001', name: 'A', preferred: false }, { key: 'ZZA', statement: 'd2', qid: 'Q900002', name: 'B', preferred: false, desc: 'kept' }];
L.applyDescriptions(descTerms, [{ person: person('Q900001'), desc: lit('Test description') }, { person: person('Q900002'), desc: lit('other') }, null, { person: { value: 'junk' } }]);
ok(descTerms[0].desc === 'Test description' && descTerms[1].desc === 'kept', 'descriptions fill in, without replacing one already there; junk rows are ignored');

console.log('Each term’s own office name (positions held, P39)');
ok(/p:P1906\/ps:P1906/.test(L.titlesQuery('P35')) && /p:P1313\/ps:P1313/.test(L.titlesQuery('P6')) && /p:P39/.test(L.titlesQuery('P6')), 'the office names come from the person’s own positions held, among the country’s offices of that kind');
const n35 = L.applyTitles(t35, fixture('wikidata-titles-p35.json').results.bindings), n6 = L.applyTitles(t6, fixture('wikidata-titles-p6.json').results.bindings);
ok(n35 > 100 && n6 > 150, 'most terms get their office name', [n35, n6]);
const titleOfTerm = (list: any[], iso: string, name: string, start?: string) => list.find((t: any) => t.key === iso && t.name === name && (!start || t.start === start))?.title;
ok(titleOfTerm(t35, 'BRB', 'Elizabeth II') === 'monarch of Barbados' && titleOfTerm(t35, 'GBR', 'Elizabeth II') === 'Monarch of the United Kingdom', 'Elizabeth II was monarch of Barbados, not “President of Barbados” (the office the country item names today)', titleOfTerm(t35, 'BRB', 'Elizabeth II'));
ok(titleOfTerm(t6, 'TUR', 'Ahmet Davutoğlu') === 'Prime Minister of Turkey' && titleOfTerm(t6, 'TUR', 'Recep Tayyip Erdoğan', '2003-03-23') === 'Prime Minister of Turkey' && titleOfTerm(t6, 'TUR', 'Recep Tayyip Erdoğan', '2018-06-24') === 'President of Turkey', 'Turkey: the prime ministers keep their title; Erdoğan heads the government as prime minister until 2014 and as president from 2018 (the dates decide)', [titleOfTerm(t6, 'TUR', 'Ahmet Davutoğlu'), titleOfTerm(t6, 'TUR', 'Recep Tayyip Erdoğan', '2003-03-23'), titleOfTerm(t6, 'TUR', 'Recep Tayyip Erdoğan', '2018-06-24')]);
ok(titleOfTerm(t35, 'IRN', 'Ali Khamenei') === 'Supreme Leader of Iran' && titleOfTerm(t6, 'IRN', 'Ali Khamenei') === 'President of Iran', 'Iran: Ali Khamenei as head of state is the Supreme Leader, and earlier, as head of government, the president', [titleOfTerm(t35, 'IRN', 'Ali Khamenei'), titleOfTerm(t6, 'IRN', 'Ali Khamenei')]);
ok(titleOfTerm(t6, 'KOR', 'Han Seong-sook') === undefined, 'a holder whose own record names none of the country’s offices gets no title, rather than the president’s', titleOfTerm(t6, 'KOR', 'Han Seong-sook'));
const synTitled = [{ key: 'ZZA', statement: 'x1', qid: 'Q1', name: 'X', start: '2010-01-01', end: '2015-01-01', preferred: false }, { key: 'ZZA', statement: 'x2', qid: 'Q1', name: 'X', preferred: false }];
L.applyTitles(synTitled, [{ st: st('x1'), label: lit('Office A'), ps: dt('2009-12-31'), pe: dt('2015-01-01') }, { st: st('x1'), label: lit('Office B'), ps: dt('2014-12-30'), pe: dt('2020-01-01') }, { st: st('x2'), label: lit('Office A') }, { st: st('x2'), label: lit('Office B') }]);
ok(synTitled[0].title === 'Office A' && synTitled[1].title === undefined, 'with two possible titles: the one whose dates overlap the term most; a term without dates that fits both gets neither (written here)', synTitled);
const dTitled = { hos: t35, hog: t6, offices, titled: true }, dOld = { hos: t35, hog: t6, offices };
ok(L.titleOf(dTitled, { title: 'X' }, 'KOR', 'hog') === 'X' && L.titleOf(dTitled, {}, 'KOR', 'hog') === 'Head of government' && L.titleOf(dOld, {}, 'KOR', 'hog') === 'President of South Korea', 'a term without its own title: the generic name, or today’s office name for data loaded before titles were');

console.log('Who is in office now');
const holders = (d: any, o: 'hos' | 'hog', iso: string) => L.pickHolders(L.openTerms(d, o)).get(iso);
ok(holders(dTitled, 'hos', 'MWI')?.best.name === 'Peter Mutharika', 'Malawi: the president Wikidata ranks first (no start date) is the holder, not his predecessor whose statement starts later and was never closed', holders(dTitled, 'hos', 'MWI')?.best.name);
// The ranking rules on their own, without the holders' own records (recordEnd, checked below).
const noRecords = (d: any) => ({ ...d, hos: d.hos.map((t: any) => ({ ...t, recordEnd: undefined })), hog: d.hog.map((t: any) => ({ ...t, recordEnd: undefined })) });
ok(holders(noRecords(dTitled), 'hog', 'PSE')?.best.name === 'Mohammad Mustafa' && holders(noRecords(dTitled), 'hog', 'PSE')?.others.some((t: any) => t.name === 'Mohammad Shtayyeh'), 'Palestine: the prime minister ranked first is the holder; the earlier one left open is listed to verify');
ok(holders(noRecords(dTitled), 'hog', 'THA')?.best.name === 'Phumtham Wechayachai', 'Thailand: a statement ranked first that a later one has overtaken (the rank was not moved) loses to the later start', holders(noRecords(dTitled), 'hog', 'THA')?.best.name);
// The holder's own record of the office (P39) ends it: Palestine's former prime minister, both of
// Thailand's open statements (Paetongtarn Shinawatra, suspended July 2025; Phumtham Wechayachai,
// acting until September 2025) and Barbados's former president are leftovers, for every country.
const shtayyeh = t6.find((t: any) => t.key === 'PSE' && t.name === 'Mohammad Shtayyeh');
ok(shtayyeh?.recordEnd === '2024-03-31' && /own record says the office ended on 31 March 2024/.test(L.staleReason(dTitled, shtayyeh, 'hog') || '') && holders(dTitled, 'hog', 'PSE')?.best.name === 'Mohammad Mustafa' && !holders(dTitled, 'hog', 'PSE')?.others.length,
  'Palestine: the former prime minister whose own record ends the office on 31 March 2024 is a leftover, not a second holder', [shtayyeh?.recordEnd, L.staleReason(dTitled, shtayyeh, 'hog')]);
ok(!holders(dTitled, 'hog', 'THA') && t6.filter((t: any) => t.key === 'THA' && !t.end).every((t: any) => L.staleReason(dTitled, t, 'hog')), 'Thailand: both open head-of-government statements end on their holders’ own records, so nobody is shown rather than a former acting prime minister', holders(dTitled, 'hog', 'THA')?.best.name);
ok(!holders(dTitled, 'hos', 'BRB') && /ended on 30 November 2025/.test(L.staleReason(dTitled, t35.find((t: any) => t.key === 'BRB' && t.name === 'Sandra Mason'), 'hos') || ''), 'Barbados: the former president whose own record ends the office is not shown as head of state', L.staleReason(dTitled, t35.find((t: any) => t.key === 'BRB' && t.name === 'Sandra Mason'), 'hos'));
{
  // A spell that ends the day a new statement starts is the previous term (a re-appointment the
  // person's record does not list yet): the new term stays in office (written here).
  const t = [{ key: 'ZZR', statement: 'r1', qid: 'Q71', name: 'Reappointed', start: '2022-05-10', preferred: true }];
  L.applyTitles(t, [{ st: { value: 'x/r1' }, label: { type: 'literal', value: 'Prime Minister of Z' }, ps: { type: 'literal', value: '2019-01-01T00:00:00Z' }, pe: { type: 'literal', value: '2022-05-10T00:00:00Z' } }]);
  ok(!t[0].recordEnd, 'a record spell ending the day the term starts does not end the term', t[0]);
}
const lungu = t6.find((t: any) => t.key === 'ZMB' && t.name === 'Edgar Lungu');
ok(!holders(dTitled, 'hog', 'ZMB') && /24 August 2021/.test(L.staleReason(dTitled, lungu, 'hog') || ''), 'Zambia: a statement without dates for a president whose term ended in 2021, a successor after him, is a leftover, not the head of government', L.staleReason(dTitled, lungu, 'hog'));
ok(!holders(dOld, 'hog', 'ZMB'), '… also for data loaded before titles were (the two offices share today’s name)');
const chakweraHog = t6.find((t: any) => t.key === 'MWI' && t.name === 'Lazarus Chakwera');
ok(/ranks Peter Mutharika first/.test(L.staleReason(dTitled, chakweraHog, 'hog') || '') && holders(dTitled, 'hog', 'PRY')?.best.name === 'Pedro Alliana', 'Malawi and Paraguay: an undated head-of-government statement for a president who left is a leftover too', [L.staleReason(dTitled, chakweraHog, 'hog'), holders(dTitled, 'hog', 'PRY')?.best.name]);
ok(holders(dTitled, 'hos', 'RUS')?.best.name === 'Vladimir Putin' && !L.staleReason(dTitled, t35.find((t: any) => t.key === 'RUS' && t.start === '2012-05-07'), 'hos'), 'a dated term of a person who held the office before is not a leftover');
{
  // Sudan (Q1049, transcribed from Wikidata's entity data on 2026-11-30): the country's item keeps
  // Abdalla Hamdok as prime minister, preferred and open since 21 August 2019; his own record (P39)
  // ends the office on 25 October 2021 and again on 2 January 2022, when he resigned.
  const sdn = fixture('wikidata-sdn.json');
  const hog = L.parseTerms(sdn.p6); L.applyTitles(hog, sdn.titlesP6);
  const hamdok = hog.find((t: any) => t.name === 'Abdalla Hamdok');
  const dS = { hos: [], hog, offices: {}, titled: true };
  ok(hamdok?.preferred && !hamdok.end && hamdok.recordEnd === '2022-01-02', 'Sudan: Hamdok’s statement is preferred and has no end; his own record of the office ends on 2 January 2022', hamdok && { preferred: hamdok.preferred, end: hamdok.end, recordEnd: hamdok.recordEnd });
  ok(!holders(dS, 'hog', 'SDN') && /ended on 2 January 2022/.test(L.staleReason(dS, hamdok, 'hog') || ''), 'Sudan: Abdalla Hamdok is no longer shown as prime minister; the statement is listed among the gaps with the reason', [holders(dS, 'hog', 'SDN')?.best.name, L.staleReason(dS, hamdok, 'hog')]);
  const strip = { ...dS, hog: hog.map((t: any) => ({ ...t, recordEnd: undefined })) };
  ok(holders(strip, 'hog', 'SDN')?.best.name === 'Abdalla Hamdok', '… which is what the country’s record alone shows (the rule is what changed, not the data)');
}
const future = { hos: [{ key: 'ZZE', statement: 'f1', qid: 'Q1', name: 'Incumbent', start: '2020-01-01', preferred: false }, { key: 'ZZE', statement: 'f2', qid: 'Q2', name: 'Elect', start: day(40), preferred: true }], hog: [], offices: {}, titled: true };
ok(holders(future, 'hos', 'ZZE')?.best.name === 'Incumbent', 'a successor listed ahead of taking office does not count as in office before then (written here)');

// ───────────────────────── Spells ─────────────────────────
console.log('Spells: back-to-back terms of one person count as one');
const sp = (terms: any[], since: string) => L.spellStart(terms, 'Q1', since).start;
const T = (qid: string, start: string, end?: string) => ({ key: 'ZZB', statement: `${qid}-${start}`, qid, name: qid, start, end, preferred: false });
ok(sp([T('Q1', '2012-05-07', '2018-05-07'), T('Q1', '2018-05-07', '2024-05-07')], '2024-05-07') === '2012-05-07', 'terms split at each re-election join into one spell');
ok(sp([T('Q1', '2000-05-07', '2008-05-07'), T('Q2', '2008-05-07', '2012-05-07')], '2012-05-07') === '2012-05-07', 'a gap with someone else in office starts a new spell');
ok(sp([T('Q1', '2010-01-01', '2014-12-20'), T('Q3', '2014-12-22', '2014-12-30')], '2015-01-02') === '2015-01-02', 'an acting holder in between breaks the spell, even within a month');
ok(L.spellStart([], undefined, undefined).start === undefined, 'no start date: no spell');

// ───────────────────────── The loader: ended terms as dated links ─────────────────────────
// Loads A → B → B2 → C → D (partial) → C: Wikidata before three changes, then after them. One
// statement the live data happens not to have today, written here: an earlier holder's term left
// open without dates, as Wikidata has for many countries.
const SYN = { key: 'LIE', statement: 'Q347-synthetic-open', qid: 'Q900010', name: 'Synthetic Earlier Holder (test)', preferred: false };
const terms = { hos: t35, hog: [...t6, SYN] };
const payload = (t: { hos: any[]; hog: any[] }) => ({ hos: t.hos, hog: t.hog, governors: [], offices, titled: true, parties: {}, aliases: {}, enwiki: {} });
const find = (l: any[], iso: string, qid: string) => l.find((t: any) => t.key === iso && t.qid === qid);
// Load A: before the United Kingdom changed prime minister (Andy Burnham's statement not there yet,
// Keir Starmer's still open) and before Colombia's president changed (Gustavo Petro still open).
const loadA = clone(terms);
loadA.hog = loadA.hog.filter((t: any) => !(t.key === 'GBR' && t.qid === 'Q269909'));
const starmer = loadA.hog.find((t: any) => t.key === 'GBR' && t.qid === 'Q6383803' && t.end === '2026-07-20');
if (starmer) { delete starmer.end; delete starmer.endPrecision; }
const petroA = loadA.hos.find((t: any) => t.key === 'COL' && t.qid !== 'Q137204778' && t.end === '2026-08-07');
if (petroA) { delete petroA.end; delete petroA.endPrecision; }
loadA.hos = loadA.hos.filter((t: any) => !(t.key === 'COL' && t.qid === 'Q137204778'));
ok(!!starmer && !!petroA, 'the fixture holds the two real transitions used below (United Kingdom 20 July 2026, Colombia 7 August 2026)', { starmer: !!starmer, petro: petroA?.name });

const routes: Record<string, Function> = {};
L.registerLeadersRoutes({ get: (p: string, h: Function) => { routes[p] = h; } } as any, () => A.liveStatus.leaders);
const call = (p: string, params: Record<string, string> = {}) => { const res: any = { code: 200, status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; return this; } }; routes[p]({ params }, res); return res; };
ok(call('/leaders').code === 503 && /still loading/.test(call('/leaders').body.error) && call('/leaders/:iso3', { iso3: 'FRA' }).code === 503, 'before the first load the pages are told, in a sentence, that leaders are still loading (503)');

// The second source: Wikipedia's List of current heads of state and government (its answer of
// 2026-11-30, parsed as the loader does), seeded like the Wikidata copy.
const seedKey = (key: string, payload: unknown) => { const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), payload })); };
const HEADS = fixture('wp-heads-list.json').parse;
const heads = L.parseHeadsList(HEADS.wikitext);
ok(Object.keys(heads).length >= 190 && heads.SDN?.some((h: any) => h.name === 'Kamil Idris' && h.role === 'Prime Minister') && heads.THA?.some((h: any) => h.name === 'Anutin Charnvirakul') && heads.GBR?.some((h: any) => h.name === 'Andy Burnham' && h.role === 'Prime Minister'),
  'Wikipedia’s list of current leaders parsed per country, with the role each person holds (footnotes, which name other people, are left out)', { n: Object.keys(heads).length, SDN: heads.SDN?.slice(0, 2) });
ok(!heads.SDN?.some((h: any) => h.name === 'Abdalla Hamdok') && heads.ESP?.find((h: any) => h.name === 'Pedro Sánchez')?.interim === true, 'a name in a footnote is not a holder (Hamdok appears only in a Sudan footnote); small type marks an acting or caretaker holder', heads.ESP);
seedKey('wp:heads-list', { byIso: heads, revid: HEADS.revid });
seed(payload(loadA));
const rA = await A.loadLeaders();
ok(/earlier terms/.test(rA.detail) && rA.stale === false, 'the load reports how many earlier terms it added', rA.detail);
// Load A still has Keir Starmer open as prime minister; the list names Andy Burnham: flagged, not hidden.
const gbrA = call('/leaders/:iso3', { iso3: 'GBR' }).body;
ok(/checked against Wikipedia’s list of current leaders \(\d+ to verify\)/.test(rA.detail) && (G.getEntity('country:GBR').attrs.leaderNotes || []).some((n: string) => /Wikidata lists Keir Starmer as head of government of United Kingdom; Wikipedia’s List of current heads of state and government \(read .+\) names Andy Burnham \(Prime Minister\) instead/.test(n)),
  'a holder the second source does not name gets a note naming what that source lists, with its read time', G.getEntity('country:GBR').attrs.leaderNotes);
const ukRow = call('/leaders').body.holders.find((h: any) => h.country.iso3 === 'GBR' && h.office === 'hog');
ok(ukRow?.verify?.names?.includes('Andy Burnham') && ukRow.verify.sourceId === 'wikipedia-heads' && gbrA.current.some((h: any) => h.verify), 'the holder’s row on the pages is marked “to verify”, with the names the other source gives', ukRow);
ok(!Ch.recentChanges({ kinds: ['data'] }).some((c: any) => c.key.startsWith('xcheck:')), 'the first cross-check is a silent baseline');
const inFra = (type: string) => G.relsOfType('country:FRA', type, 'in');
const fraPast = inFra('head_of_state').filter((r: any) => r.validTo);
ok(fraPast.length >= 6 && fraPast.every((r: any) => r.origin === 'wikidata-leaders' && r.sourceId === 'wikidata' && r.retrievedAt && r.validFrom <= r.validTo), 'France’s former presidents are dated links (validFrom, validTo, source, retrieval time)', fraPast.length);
const hollande = fraPast.find((r: any) => G.getEntity(r.from)?.name === 'François Hollande');
ok(hollande?.validFrom === '2012-05-15' && hollande.validTo === '2017-05-14' && hollande.role === 'President of the French Republic' && G.getEntity(hollande.from).attrs.wikidata, 'a former holder is a person in the web, with dates, the office’s name and Wikidata id', hollande && { from: hollande.validFrom, to: hollande.validTo, role: hollande.role });
ok(!G.getEntity(hollande.from).attrs.nationality, 'no nationality is inferred from an office (François Hollande was also co-prince of Andorra)', G.getEntity(hollande.from).attrs);
const chirac = fraPast.find((r: any) => G.getEntity(r.from)?.name === 'Jacques Chirac');
ok(!!chirac, 'a former holder known only by a "mul" label is there too');
ok(inFra('head_of_state').filter((r: any) => !r.validTo).length === 1 && inFra('head_of_government').filter((r: any) => !r.validTo).length === 1, 'history adds no "current" links: still one current head of state and one of government', [inFra('head_of_state').filter((r: any) => !r.validTo).map((r: any) => r.from)]);
const brbQueen = G.relsOfType('country:BRB', 'head_of_state', 'in').find((r: any) => G.getEntity(r.from)?.name === 'Elizabeth II');
ok(brbQueen?.role === 'monarch of Barbados' && brbQueen.validTo === '2021-11-30', 'the links carry each term’s own office name (Barbados: monarch until 2021)', brbQueen?.role);
// Donald Trump's first term (2017–2021, Wikidata) and the hand-checked current one (2025–) are two spells, not a disagreement.
const usHog = G.relsOfType('country:USA', 'head_of_government', 'in');
const trumpNow = usHog.find((r: any) => !r.origin && r.from === 'person:donald-trump');
const trumpFirst = usHog.find((r: any) => r.origin && r.from === 'person:donald-trump' && r.validFrom === '2017-01-20');
ok(trumpNow && !trumpNow.disputes && trumpFirst?.validTo === '2021-01-20', 'an earlier term of a person in office again is its own link, and no dispute is raised on the hand-checked record', { disputes: trumpNow?.disputes, first: trumpFirst && [trumpFirst.validFrom, trumpFirst.validTo] });
ok(usHog.filter((r: any) => r.origin && r.validTo).every((r: any) => r.data?.both === true) && !G.relsOfType('country:TUR', 'head_of_government', 'in').some((r: any) => r.data?.both && /Prime Minister/.test(r.role)), 'US presidents’ past terms (on Wikidata as heads of government only) are flagged as both offices; Turkey’s prime ministers are not');
const disputedLeaders = G.allRels().filter((r: any) => (r.type === 'head_of_state' || r.type === 'head_of_government') && r.disputes?.length);
ok(!disputedLeaders.length, 'no leadership link anywhere is marked as disputed by its own history', disputedLeaders.map((r: any) => `${r.from}→${r.to}: ${r.disputes[0].detail}`));
const rus = G.relsOfType('country:RUS', 'head_of_state', 'in');
ok(rus.some((r: any) => r.validFrom === '2000-05-07' && r.validTo === '2008-05-07') && rus.some((r: any) => r.validFrom === '2012-05-07' && !r.validTo), 'Russia: Vladimir Putin’s earlier spell is a past link, his current one current');
const lie = G.relsOfType('country:LIE', 'head_of_government', 'in');
ok(!lie.some((r: any) => r.validTo === undefined && r.origin && G.getEntity(r.from)?.name === 'Alexander Frick'), 'a term ended on an unrecorded date is not linked as current');
ok(!G.relsOfType('country:ZMB', 'head_of_government', 'in').some((r: any) => !r.validTo && G.getEntity(r.from)?.name === 'Edgar Lungu'), 'Zambia: the leftover statement gives Edgar Lungu no current link');
const turNotes = (G.getEntity('country:TUR').attrs.leaderNotes || []).join(' ');
ok(/more than one current head of government without an end date: Recep Tayyip Erdoğan/.test(turNotes) && !/current President of Turkey/.test(turNotes), 'the “verify” note names the office, not the shown holder’s title (Turkey’s other open statements are former prime ministers)', turNotes.slice(0, 160));
const hollandeP = G.relationshipsFor(hollande.from).filter((r: any) => r.direction === 'out' && r.rel.type === 'head_of_state');
ok(hollandeP.length === 1 && hollandeP[0].other.id === 'country:FRA' && hollandeP[0].rel.validTo, 'a former president’s profile lists the office with its dates');
ok(!G.connectionPath('country:GBR', 'country:BRB').some((p: any[]) => p.some((s: any) => s.other.name === 'Elizabeth II')) && G.connectionPath('person:wd-q9682', 'country:BRB')[0]?.[0]?.rel.validTo === '2021-11-30', 'the relationship explorer does not connect two countries through a former leader (the United Kingdom and Barbados through Elizabeth II), but still finds the former leader’s own office', G.connectionPath('country:GBR', 'country:BRB').map((p: any[]) => p.map((s: any) => s.other.name).join(' → ')));
ok(!Ch.recentChanges({ kinds: ['leader-exit'] }).length && Ch.CHANGE_KINDS['leader-exit']?.label === 'Leaders leaving office', 'the first load records a silent baseline of who is in office; the change kind is registered for alert rules');

console.log('Pages after the first load');
const w = call('/leaders');
ok(w.code === 200 && w.body.ready && w.body.holders.length >= 15 && w.body.sourceIds.includes('wikidata') && w.body.fetchedAt && w.body.stale === false, 'the world list answers with its sources and retrieval time', { code: w.code, n: w.body.holders?.length });
const days = w.body.holders.map((h: any) => h.days);
ok(days.every((d: any, i: number) => i === 0 || d == null || (days[i - 1] != null && days[i - 1] >= d)), 'sorted by time in office, longest first, missing start dates last');
const row = (iso: string) => w.body.holders.filter((h: any) => h.country.iso3 === iso);
ok(row('USA').length === 1 && row('USA')[0].office === 'both' && row('USA')[0].person.id === 'person:donald-trump' && row('USA')[0].sourceId !== 'wikidata', 'one row for a president who heads state and government, from the hand-checked record', row('USA'));
ok(row('ZMB').length === 1 && row('ZMB')[0].office === 'both' && row('ZMB')[0].person.name === 'Hakainde Hichilema', 'Zambia: one row, the president as head of state and government; Edgar Lungu is not listed as in office', row('ZMB').map((h: any) => [h.office, h.person.name]));
ok(row('MWI').length === 1 && row('MWI')[0].person.name === 'Peter Mutharika' && row('MWI')[0].days === null, 'Malawi: the current president, without a start date (shown as such)', row('MWI').map((h: any) => [h.office, h.person.name, h.days]));
ok(row('IRN').some((h: any) => h.office === 'hos' && h.role === 'Supreme Leader of Iran') && row('IRN').some((h: any) => h.office === 'hog' && h.role === 'President of Iran'), 'Iran: the Supreme Leader is head of state under his own title, the president head of government', row('IRN').map((h: any) => [h.office, h.role, h.person.name]));
ok(row('KOR').some((h: any) => h.office === 'hog' && h.role === 'Head of government' && h.person.name === 'Han Seong-sook'), 'South Korea: the head of government is not called “President of South Korea”', row('KOR').map((h: any) => [h.office, h.role, h.person.name]));
const putinRow = w.body.holders.find((h: any) => h.country.iso3 === 'RUS' && h.office === 'hos');
ok(putinRow?.spellStart === '2012-05-07' && putinRow.days === S.daysBetween('2012-05-07', today) && putinRow.sourceId === 'wikidata', 'time in office counts from the start of the current spell, to today', putinRow);
const pry = w.body.holders.find((h: any) => h.country.iso3 === 'PRY' && h.person.id.includes('q51885479'));
ok(pry?.acting === 'acting president', 'acting holders are marked in the list', pry);
const fraView = call('/leaders/:iso3', { iso3: 'fra' });
ok(fraView.code === 200 && fraView.body.govUrl === '/entity/country%3AFRA#government' && fraView.body.rows.length >= 15 && fraView.body.rows[0].current, 'a country’s history: current holders first, a link to its government section (GOV)', { code: fraView.code, n: fraView.body.rows?.length });
ok(fraView.body.rows.filter((r: any) => !r.current).every((r: any, i: number, a: any[]) => i === 0 || (a[i - 1].from || '') >= (r.from || '')), 'then the earlier terms, newest first');
const mex = call('/leaders/:iso3', { iso3: 'MEX' }).body;
ok(mex.rows.some((r: any) => r.current && r.office === 'both' && r.person.name === 'Claudia Sheinbaum') && mex.rows.some((r: any) => r.fromPrecision === 'year' && r.approx), 'Mexico: the president (state and government) is one row; year-only dates make the length approximate', mex.rows.slice(0, 3));
const usView = call('/leaders/:iso3', { iso3: 'USA' }).body;
ok(usView.rows.length >= 45 && usView.rows.every((r: any) => r.office === 'both') && usView.rows.some((r: any) => r.person.name === 'Barack Obama' && r.from === '2009-01-20' && r.to === '2017-01-20') && usView.rows.filter((r: any) => r.person.id === 'person:donald-trump').length === 2, 'US presidents (on Wikidata as heads of government only) are shown as heads of state and government', usView.rows.slice(0, 3));
const tur = call('/leaders/:iso3', { iso3: 'TUR' }).body.rows;
const turRow = (name: string, from: string) => tur.find((r: any) => r.person.name === name && r.from === from);
ok(turRow('Ahmet Davutoğlu', '2014-08-28')?.office === 'hog' && turRow('Ahmet Davutoğlu', '2014-08-28')?.role === 'Prime Minister of Turkey' && turRow('Recep Tayyip Erdoğan', '2018-06-24')?.office === 'both' && turRow('Recep Tayyip Erdoğan', '2014-08-28')?.office === 'hos', 'Turkey: prime ministers are heads of government under their own title; Erdoğan is head of state from 2014 and of both from 2018 (no longer every row “President of Turkey”, both offices)', ['Ahmet Davutoğlu', 'Recep Tayyip Erdoğan'].flatMap((n) => tur.filter((r: any) => r.person.name === n).map((r: any) => [n, r.from, r.office, r.role])));
const sunay = tur.find((r: any) => r.person.name === 'Cevdet Sunay');
ok(sunay?.office === 'hos' && tur.filter((r: any) => r.office === 'both').every((r: any) => r.person.name === 'Recep Tayyip Erdoğan'), 'Turkey: its presidents before 2018 headed the state only, though Wikidata has no prime minister dated for those years (the office went by “Prime Minister” whenever it was recorded)', tur.filter((r: any) => r.office === 'both').map((r: any) => [r.person.name, r.from]));
const irn = call('/leaders/:iso3', { iso3: 'IRN' }).body.rows;
ok(irn.find((r: any) => r.person.name === 'Ali Khamenei' && r.from === '1989-06-04')?.office === 'hos' && irn.find((r: any) => r.person.name === 'Ali Khamenei' && r.from === '1989-06-04')?.role === 'Supreme Leader of Iran' && irn.filter((r: any) => r.office === 'both').length === 0, 'Iran: the Supreme Leader and the presidents are two offices, none of them both', irn.slice(0, 4).map((r: any) => [r.person.name, r.office, r.role]));
const lieView = call('/leaders/:iso3', { iso3: 'LIE' }).body;
ok(lieView.gaps.filter((g: any) => /end date is not recorded/.test(g.problem)).length === 5 && lieView.gaps.some((g: any) => /without start or end dates|still in office/.test(g.problem)), 'gaps are listed, not guessed: terms ended on unknown dates, and open statements of earlier holders', lieView.gaps.length);
ok(lieView.missingStart >= 0 && typeof lieView.earliest === 'string', 'how far back the record goes is said');
const zmbView = call('/leaders/:iso3', { iso3: 'ZMB' }).body;
ok(zmbView.gaps.some((g: any) => g.name === 'Edgar Lungu' && /ending on 24 August 2021/.test(g.problem)) && !zmbView.rows.some((r: any) => r.current && r.person.name === 'Edgar Lungu') && zmbView.rows.every((r: any) => r.office === 'both'), 'Zambia: the leftover is listed among the gaps, every term is a president’s (both offices)', zmbView.gaps);
const pse = call('/leaders/:iso3', { iso3: 'PSE' }).body;
ok(pse.gaps.some((g: any) => g.name === 'Mohammad Shtayyeh' && /own record says the office ended on 31 March 2024/.test(g.problem)) && pse.current.some((h: any) => h.person.name === 'Mohammad Mustafa'), 'Palestine: the prime minister ranked first is in office; the earlier one still open is a gap, with the reason', pse.gaps);
const tha = call('/leaders/:iso3', { iso3: 'THA' }).body;
ok(!tha.current.some((h: any) => h.office === 'hog') && tha.gaps.filter((g: any) => /own record says the office ended/.test(g.problem)).length === 2 && tha.notes.some((n: string) => /Wikidata lists no current head of government for Thailand; .+ names Anutin Charnvirakul \(Prime Minister\)/.test(n)),
  'Thailand: no head of government is shown; both leftovers are gaps, and a note names the prime minister the other source lists', { current: tha.current.map((h: any) => h.person.name), notes: tha.notes });
ok(call('/leaders/:iso3', { iso3: 'ZZZ' }).code === 404 && call('/leaders/:iso3', { iso3: 'FRANCE' }).code === 404, 'an unknown or malformed country code is a 404 with a sentence');

// ───────────────────────── Departures between loads ─────────────────────────
console.log('A leader leaving office becomes a change, once, when it is news');
// Load B: the United Kingdom's change of prime minister, moved here to three days ago (Wikidata has
// 20 July 2026: replayed now, that would be four months late, which is not news); Colombia still as
// in load A.
const loadB = clone(terms);
loadB.hos = [...loadB.hos.filter((t: any) => t.key !== 'COL'), ...clone(loadA.hos.filter((t: any) => t.key === 'COL'))];
find(loadB.hog, 'GBR', 'Q6383803').end = day(-3); find(loadB.hog, 'GBR', 'Q269909').start = day(-3);
await Cache._test.forget(KEY); seed(payload(loadB));
const rB = await A.loadLeaders();
const exitsB = Ch.recentChanges({ kinds: ['leader-exit'] });
const gb = exitsB.find((c: any) => c.key === `exit:country:GBR:hog:Q6383803:${starmer.start}`);
ok(exitsB.length === 1 && !!gb, 'one office changed between two loads: exactly one departure', exitsB.map((c: any) => c.key));
ok(gb && gb.title === `United Kingdom: Keir Starmer is no longer Prime Minister of the United Kingdom (term ended ${S.preciseDate(day(-3))}); Andy Burnham has held the office since ${S.preciseDate(day(-3))}` && gb.sourceId === 'wikidata' && gb.quality === 'community' && gb.at.startsWith(day(-3)) && gb.importance === 8, 'the departure says who left, when the term ended and who took over, with source and quality', gb?.title);
ok(gb?.entityIds.includes('country:GBR') && gb.entityIds.includes('person:keir-starmer') && /wikidata\.org\/wiki\/Q/.test(gb.url), 'it concerns the country and the person (so alerts on either fire), and links to Wikidata', gb?.entityIds);
ok(Ch.recentChanges({ kinds: ['leader'] }).some((c: any) => /Andy Burnham is now Prime Minister/.test(c.title)), 'the successor’s arrival is still its own change');
ok(/, 1 departure;/.test(rB.detail), 'the load reports its departures', rB.detail);
ok(!call('/leaders').body.holders.find((h: any) => h.country.iso3 === 'GBR' && h.office === 'hog')?.verify, 'once Wikidata has the new prime minister, both sources agree and the flag goes', call('/leaders').body.holders.find((h: any) => h.country.iso3 === 'GBR' && h.office === 'hog'));
const starmerLink = G.relsOfType('country:GBR', 'head_of_government', 'in').find((r: any) => r.from === 'person:keir-starmer' && !r.origin);
ok(starmerLink?.validTo === day(-3), 'the hand-checked term is closed at the successor’s start (reconciliation, unchanged)', starmerLink?.validTo);
// Reloading the same data announces nothing again.
await Cache._test.forget(KEY); seed(payload(loadB));
await A.loadLeaders();
ok(Ch.recentChanges({ kinds: ['leader-exit'] }).length === 1, 'reloading the same data: no repeated departure (keys are per term)');
// Load B2: Colombia's former president's statement deleted while his successor's is added (moved
// to two days ago, as above).
const loadB2 = clone(loadB);
loadB2.hos = clone(terms.hos).filter((t: any) => !(t.key === 'COL' && t.qid === petroA.qid));
find(loadB2.hos, 'COL', 'Q137204778').start = day(-2);
await Cache._test.forget(KEY); seed(payload(loadB2));
await A.loadLeaders();
const exitsB2 = Ch.recentChanges({ kinds: ['leader-exit'] });
const co = exitsB2.find((c: any) => c.key.startsWith('exit:country:COL:hos:'));
ok(exitsB2.length === 2 && co?.title === `Colombia: Wikidata no longer lists Gustavo Petro as President of Colombia; Abelardo de la Espriella has held the office since ${S.preciseDate(day(-2))}`, 'a statement that disappeared while another holder started is one departure too, worded as such', co?.title);

// Load C: clean-ups and other edits that are not news. A long-gone holder's open statement is dated
// (1945); a head of state disappears with nobody in their place (Japan); a running term gains a
// future end date (Paraguay); Thailand's prime minister shown until now gets the end date he had in
// September 2025, more than a year late; Malawi's former president's open statement gets its real
// end date (October 2025).
const loadC = clone(loadB2);
loadC.hog.find((t: any) => t.statement === SYN.statement).end = '1945-09-03';
loadC.hos = loadC.hos.filter((t: any) => !(t.key === 'JPN'));
const alC = find(loadC.hos, 'PRY', 'Q51885479'); alC.end = day(90); alC.endPrecision = 'day';
const phumtham = loadC.hog.find((t: any) => t.key === 'THA' && t.name === 'Phumtham Wechayachai'); phumtham.end = '2025-09-07';
const chakwera = loadC.hos.find((t: any) => t.key === 'MWI' && t.name === 'Lazarus Chakwera'); chakwera.end = '2025-10-04';
await Cache._test.forget(KEY); seed(payload(loadC));
await A.loadLeaders();
ok(Ch.recentChanges({ kinds: ['leader-exit'] }).length === 2, 'dating an old term (even of the holder shown until now), or a holder vanishing with no successor, announces no departure', Ch.recentChanges({ kinds: ['leader-exit'] }).slice(0, 4).map((c: any) => c.key));
ok(!call('/leaders').body.holders.some((h: any) => h.country.iso3 === 'THA' && h.office === 'hog' && h.person.name === 'Phumtham Wechayachai'), 'the page still follows the edit (Thailand’s list does not show him)');

// Load D: a partial answer (half the holders missing) records nothing and keeps the last state.
const loadD = { hos: loadC.hos.filter((_: any, i: number) => i % 3 === 0), hog: loadC.hog.filter((_: any, i: number) => i % 3 === 0) };
await Cache._test.forget(KEY); seed(payload(loadD));
await A.loadLeaders();
await Cache._test.forget(KEY); seed(payload(loadC));
await A.loadLeaders();
ok(Ch.recentChanges({ kinds: ['leader-exit'] }).length === 2, 'a partial answer, and the full one after it, record no false departures');

// Keys never repeat: findDepartures on its own, for the same pair of states, gives the same keys.
const state = (qid: string, name: string, start?: string) => L.holderState({ hos: new Map([['ZZC', { best: { qid, name, start }, others: [] }]]), hog: new Map() });
const stA = state('Q1', 'One', '2020-01-01'), stB = state('Q2', 'Two', day(-5));
const ended = (end?: string, extra = {}) => ({ hos: [{ key: 'ZZC', statement: 's1', qid: 'Q1', name: 'One', start: '2020-01-01', end, preferred: false, ...extra }], hog: [] });
const d1 = L.findDepartures(stA, stB, ended(day(-5)), today), d2 = L.findDepartures(stA, stB, ended(day(-5)), today);
ok(d1.length === 1 && d1[0].key === 'exit:country:ZZC:hos:Q1:2020-01-01' && d1[0].key === d2[0].key && d1[0].how === 'ended' && d1[0].successor?.qid === 'Q2', 'one key per term (country, office, person, start)', d1);
ok(L.findDepartures(stA, stA, ended(day(-5)), today).length === 0 && L.findDepartures({}, stB, ended(day(-5)), today).length === 0, 'nobody left: no departure');
ok(L.findDepartures(stA, state('Q1', 'One', day(-5)), ended(day(-5)), today).length === 0, 'a holder whose old term ended and a new one began has not left');
ok(L.findDepartures(stA, stB, ended('2023-06-30'), today).length === 0 && L.findDepartures(stA, state('Q2', 'Two', '2023-06-30'), { hos: [], hog: [] }, today).length === 0, 'the holder shown, dated or replaced years ago in a clean-up: not news, no departure');
ok(L.findDepartures(stA, stB, ended(undefined, { endUnknown: true }), today)[0]?.endUnknown === true, 'the holder shown, now ended on a date Wikidata does not give: a departure, said so');
const both = (qid: string, name: string, start: string) => L.holderState({ hos: new Map([['ZZC', { best: { qid, name, start }, others: [] }]]), hog: new Map([['ZZC', { best: { qid, name, start }, others: [] }]]) });
const bothEnded = { hos: ended(day(-2)).hos, hog: [{ ...ended(day(-2)).hos[0], statement: 's2' }] };
const pres = L.findDepartures(both('Q1', 'One', '2020-01-01'), both('Q2', 'Two', day(-2)), bothEnded, today);
ok(pres.length === 1 && pres[0].office === 'hos', 'a president who leaves both offices at once is one departure, not two alerts with the same words (written here)', pres.map((x: any) => x.key));

// ───────────────────────── Terms ending within 12 months ─────────────────────────
console.log('Terms ending, or up for election, within 12 months');
const ev = (slug: string, iso: string, date: string, office: string, scope?: string) => {
  const id = `event:test-${slug}`;
  G.upsertEntity({ id, type: 'event', name: `Test ${office} election, ${iso}`, depth: 'baseline', attrs: { category: 'election', date, office, status: 'scheduled', ...(scope ? { scope } : {}), origin: 'wikipedia' }, sources: ['wikipedia-elections'] });
  return { from: id, to: `country:${iso}`, type: 'affects', sourceId: 'wikipedia-elections' };
};
G.setLiveRels('test-elections', [
  ev('nld-house', 'NLD', day(60), 'House of Representatives'), ev('nld-ref', 'NLD', day(20), 'Referendum'),
  ev('col-senate', 'COL', day(30), 'Senate'), ev('col-pres', 'COL', day(120), 'President'),
  ev('jpn-upper', 'JPN', day(100), 'House of Councillors'), ev('jpn-lower', 'JPN', day(200), 'House of Representatives'),
  ev('fra-later', 'FRA', day(400), 'President'), ev('deu-local', 'DEU', day(10), 'Municipal', 'city'),
  ev('pol-sejm', 'POL', day(300), 'Sejm and Senate'),
]);
const ending = call('/leaders').body.ending;
const pick = (iso: string, office?: string) => ending.filter((e: any) => e.country.iso3 === iso && (!office || e.office === office));
ok(pick('PRY').some((e: any) => e.basis === 'wikidata-end' && e.date === day(90) && e.acting), 'an end date Wikidata already has, within 12 months: listed, labelled as Wikidata’s', pick('PRY'));
ok(pick('NLD', 'hog').length === 1 && pick('NLD', 'hog')[0].basis === 'election' && pick('NLD', 'hog')[0].date === day(60) && pick('NLD', 'hog')[0].election.decides === 'legislative' && !pick('NLD', 'hos').length, 'a prime minister faces the next legislative election (not the referendum); the king faces none', pick('NLD'));
ok(pick('COL').length === 1 && pick('COL')[0].office === 'both' && pick('COL')[0].date === day(120) && pick('COL')[0].election.decides === 'presidential', 'a president who heads the government faces the presidential vote, not the Senate’s', pick('COL'));
ok(pick('JPN', 'hog')[0]?.date === day(200) && pick('JPN', 'hog')[0]?.person.id === 'person:sanae-takaichi', 'an upper-house vote does not end a prime minister’s term; the lower house’s does', pick('JPN'));
ok(pick('POL', 'hog')[0]?.date === day(300) && pick('POL', 'hog')[0]?.person.name === 'Donald Tusk' && !pick('POL', 'hos').length, 'Poland: the prime minister faces the Sejm and Senate election; the president does not', pick('POL'));
ok(!pick('FRA').length && !pick('DEU').length, 'elections more than 12 months ahead, and local ones, are left out');
ok(ending.every((e: any, i: number) => i === 0 || ending[i - 1].date <= e.date), 'soonest first');
const council = { country: { id: 'country:HTI', name: 'Haiti', iso3: 'HTI', independent: true }, office: 'hos', role: 'Head of state', officeName: 'President of Haiti', person: { id: 'x', name: 'Transitional Presidential Council' }, sincePrecision: 'day', spellPrecision: 'day', days: null, approx: false, sourceId: 'wikidata', live: true };
const hti = new Map([['country:HTI', [{ id: 'event:test-hti', name: 'Test general election, HTI', attrs: { date: day(50), office: 'President, Senate and Chamber of Deputies' } }]]]);
ok(L.termEndings([council], today, hti)[0]?.election?.decides === 'presidential' && !L.termEndings([{ ...council, officeName: undefined }], today, hti).length, 'a holder without a title of its own (Haiti’s transitional council) is matched to a vote by the country’s name for the office (written here)');
const nldHere = call('/leaders/:iso3', { iso3: 'NLD' }).body;
ok(nldHere.ending.length === 1 && nldHere.ending[0].basis === 'election', 'a country’s page says which vote comes next for which office');

// ───────────────────────── Departed holders' profiles; staleness ─────────────────────────
console.log('Profiles and staleness');
const petro = G.getEntity(`person:wd-${petroA.qid.toLowerCase()}`) || G.getEntity(G.entityByQid(petroA.qid));
ok(petro && !(petro.facts || []).some((f: any) => f.label === 'Current role' && f.sourceId === 'wikidata'), 'a holder who left no longer has a "Current role" fact from Wikidata', petro?.facts);
// A copy older than its lifetime, with Wikidata unreachable: served, and said to be stale.
await Cache._test.forget(KEY); seed(payload(loadC), new Date(Date.now() - 30 * 3600_000).toISOString());
const rS = await A.loadLeaders();
const wS = call('/leaders').body;
ok(rS.stale === true && wS.stale === true && wS.holders.length > 0, 'Wikidata unreachable: the last copy is used and the page says it is stale', { stale: rS.stale, page: wS.stale });

// ───────────────────────── The function ─────────────────────────
console.log('Function LEAD');
const lead = F.fnByCode('LEAD');
ok(lead && lead.group === 'World' && lead.examples.join() === 'LEAD,FRA LEAD' && lead.related.slice(0, 4).join() === 'GOV,ELEC,DES,NEWS', 'registered in the World group with its examples and related codes (the briefed ones first, so their digits stay)', lead?.related);
ok(!G.byIso3.has('LEAD') && /^[A-Z]{2,5}$/.test(lead.code), 'the code is two to five letters and no country’s code');
const FRA = { id: 'country:FRA', type: 'country', name: 'France', iso3: 'FRA' };
ok(F.commandUrl(lead, []).url === '/leaders' && F.commandUrl(lead, [FRA]).url === '/leaders?country=FRA', 'LEAD alone opens the world list; FRA LEAD the country’s history', [F.commandUrl(lead, []), F.commandUrl(lead, [FRA])]);
const loc = (u: string) => { const x = new URL(u, 'http://x'); return { pathname: x.pathname, search: x.search, hash: x.hash }; };
ok(F.fnAt(loc('/leaders'))?.fn.code === 'LEAD' && F.fnAt(loc('/leaders?country=FRA'))?.entityId === 'country:FRA' && F.fnAt(loc('/leaders?country=FRA'))?.fn.code === 'LEAD', 'the pages read back as LEAD, with the country');
ok(lead.examples.every((x: string) => F.parseCommand(x).fn === lead), 'both examples parse to LEAD');

// The second source can also confirm a holder the record-end rule set aside: the list naming Thailand's
// acting prime minister (written here) puts him back, with a note on the disagreement inside Wikidata.
console.log('The second source confirms a holder Wikidata’s own records disagree on');
{
  const heads2 = JSON.parse(JSON.stringify(heads)); heads2.THA = heads2.THA.map((h: any) => (h.role === 'Prime Minister' ? { ...h, name: 'Phumtham Wechayachai', link: 'Phumtham Wechayachai' } : h));
  await Cache._test.forget('wp:heads-list'); seedKey('wp:heads-list', { byIso: heads2, revid: HEADS.revid });
  await Cache._test.forget(KEY); seed(payload(terms));
  await A.loadLeaders();
  const thaR = call('/leaders/:iso3', { iso3: 'THA' }).body;
  ok(thaR.current.some((h: any) => h.office === 'hog' && h.person.name === 'Phumtham Wechayachai') && thaR.notes.some((n: string) => /Phumtham Wechayachai’s own Wikidata record ends the office on 7 September 2025, but Wikipedia’s List of current heads of state and government .+ still names Phumtham Wechayachai: shown as in office — verify/.test(n)),
    'a statement set aside only by the holder’s own record, while the list still names him, is shown, with a note', { current: thaR.current.map((h: any) => [h.office, h.person.name]), notes: thaR.notes });
  // The same person named in a role of the other office confirms nothing (Saudi Arabia's item keeps King
  // Salman as prime minister, an office he left in 2022; the list names him as King).
  const heads3 = JSON.parse(JSON.stringify(heads)); heads3.THA = heads3.THA.map((h: any) => (h.role === 'Prime Minister' ? { ...h, name: 'Phumtham Wechayachai', link: 'Phumtham Wechayachai', role: 'King' } : h));
  await Cache._test.forget('wp:heads-list'); seedKey('wp:heads-list', { byIso: heads3, revid: HEADS.revid });
  await Cache._test.forget(KEY); seed(payload(terms));
  await A.loadLeaders();
  const thaK = call('/leaders/:iso3', { iso3: 'THA' }).body;
  ok(!thaK.current.some((h: any) => h.office === 'hog' && h.person.name === 'Phumtham Wechayachai') && !thaK.notes.some((n: string) => /still names Phumtham Wechayachai: shown as in office/.test(n)),
    'named by the list in a role of the other office, a holder set aside is not put back', { current: thaK.current.map((h: any) => [h.office, h.person.name]), notes: thaK.notes });
  ok(L.sameName('Ibrahim Iskandar of Johor', 'Ibrahim Iskandar') && L.sameName('Mohammad Mustafa (politician)', 'Mohammad Mustafa') && !L.sameName('Charles III', 'Charles') && !L.sameName('Willem-Alexander', 'William Alexander'), 'names match with a title or disambiguation left off, never on a single shared word');
}

// An upgrade: the copy of the leaders saved by the earlier version has no Wikipedia titles (nor the
// holders' own records of their offices). The first load reads Wikidata again at once rather than
// applying today's rules to it for up to 12 hours; while Wikidata does not answer, it stays in use,
// labelled as an older copy, and the load is retried.
console.log('After an upgrade: the earlier version’s copy of the leaders');
{
  const { enwiki: _e, ...old } = payload(terms); const asked: string[] = []; const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => { asked.push(String(u)); throw new Error(`network call in an offline check: ${u}`); }) as any;
  await Cache._test.forget(KEY); seed(old);
  const rU = await A.loadLeaders();
  globalThis.fetch = realFetch;
  ok(asked.some((u) => u.startsWith('https://query.wikidata.org/')) && rU.stale === true && call('/leaders').body.holders.length >= 15, 'a copy without the fields this version reads is asked for again at once; when Wikidata does not answer, the old copy stays in use, labelled stale', { asked: asked.length, stale: rU.stale, detail: rU.detail });
  await Cache._test.forget(KEY); seed(payload(terms)); Cache.retryFailedNow(KEY); asked.length = 0;
  globalThis.fetch = (async (u: any) => { asked.push(String(u)); throw new Error(`network call in an offline check: ${u}`); }) as any;
  const rN = await A.loadLeaders();
  globalThis.fetch = realFetch;
  ok(!asked.some((u) => u.startsWith('https://query.wikidata.org/')) && !rN.stale, 'a copy this version saved is used as it is', { asked: asked.length, stale: rN.stale });
}

// A reading that cannot tell who is in office as a full one would (Wikipedia's list not read, or each
// term's office name not read) records no holder and no departure, and keeps the stored holders of the
// last full reading for the next one to compare with (item 3).
console.log('A degraded reading records no departure and keeps the last full state');
{
  const headsFile = path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('wp:heads-list').digest('hex') + '.json');
  const listOk = async () => { await Cache._test.forget('wp:heads-list'); seedKey('wp:heads-list', { byIso: heads, revid: HEADS.revid }); };
  const listDown = async () => { await Cache._test.forget('wp:heads-list'); fs.rmSync(headsFile, { force: true }); };
  const load = async (t: any) => { await Cache._test.forget(KEY); seed(t); return A.loadLeaders(); };
  const kinds = ['leader', 'leader-exit', 'data'];
  const recorded = () => Ch.recentChanges({ kinds, limit: 2000 }).length;
  const open = () => JSON.stringify(Ch.kvGet('leaders:open-holders', null));
  // (iii) Russia's prime minister re-appointed 20 days ago, written here: the old term ended then, the new
  // statement has no start date yet, and his own record ends the office at the old term's end, so only
  // Wikipedia's list, which names him, keeps him in office.
  const loadE = clone(terms);
  const mish = find(loadE.hog, 'RUS', 'Q4298520'); delete mish.start; delete mish.startPrecision; mish.recordEnd = day(-20);
  loadE.hog.push({ key: 'RUS', statement: 'Q159-synthetic-mishustin-first', qid: 'Q4298520', name: 'Mikhail Mishustin', start: '2020-01-16', end: day(-20), preferred: false, title: 'Prime Minister of Russia' });
  await listOk(); const r1 = await load(payload(loadE));
  const rusNow = () => call('/leaders').body.holders.find((h: any) => h.country.iso3 === 'RUS' && h.office === 'hog')?.person.name;
  const e0 = recorded(), s0 = open();
  ok(!r1.stale && rusNow() === 'Mikhail Mishustin' && JSON.parse(s0)['RUS|hog']?.[0]?.qid === 'Q4298520', 'a full reading: the list confirms Russia’s prime minister back (his own record ends the office)', { stale: r1.stale, rus: rusNow() });
  await listDown(); const r2 = await load(payload(loadE));
  ok(r2.stale && recorded() === e0 && open() === s0 && /no change in office recorded on this reading \(the list not read fresh\)/.test(r2.detail),
    'then a reading without the list: no exit recorded, and the stored holders (leaders:open-holders) are byte-identical', { stale: r2.stale, recorded: Ch.recentChanges({ kinds, limit: 5 }).slice(0, recorded() - e0).map((c: any) => c.title), same: open() === s0, detail: r2.detail });
  ok(!rusNow(), '… while the pages follow that reading (the prime minister not confirmed, so not shown)', rusNow());
  await listOk(); await load(payload(loadE));
  ok(recorded() === e0 && open() === s0, 'the next full reading compares with the last full one: still no departure, the same holders', Ch.recentChanges({ kinds, limit: 5 }).slice(0, recorded() - e0).map((c: any) => c.title));
  // Correction 5: a reading whose office names per term could not be read. Sudan (the fixture of 30
  // November 2026) keeps Abdalla Hamdok preferred, his own record ending the office; the current holder's
  // statement, written here, has no start date. With the names, Hamdok is set aside; without them he
  // would be picked over the current holder, and announced, and the next titled reading would report the
  // current holder's predecessor gone.
  const sdn = fixture('wikidata-sdn.json');
  const sdnHog = L.parseTerms(sdn.p6); L.applyTitles(sdnHog, sdn.titlesP6);
  const current = { key: 'SDN', statement: 'Q1049-synthetic-current', qid: 'Q900031', name: 'Current Holder Without Start (test)', preferred: false };
  const loadS = { hos: clone(terms.hos), hog: [...clone(terms.hog), ...sdnHog, current] };
  const strip = (l: any[]) => l.map(({ title: _t, recordEnd: _r, ...rest }: any) => rest);
  const untitled = { ...payload({ hos: strip(loadS.hos), hog: strip(loadS.hog) }), titled: false };
  const sdnNow = () => call('/leaders').body.holders.find((h: any) => h.country.iso3 === 'SDN' && h.office === 'hog')?.person.name;
  await load(payload(loadS));
  const e1 = recorded(), s1 = open();
  ok(sdnNow() === 'Current Holder Without Start (test)' && JSON.parse(s1)['SDN|hog']?.[0]?.qid === 'Q900031', 'a titled reading: Sudan’s current holder is shown, Hamdok set aside by his own record', sdnNow());
  const r5 = await load(untitled);
  ok(r5.stale && recorded() === e1 && open() === s1 && /no change in office recorded on this reading \(each term’s office name not read\)/.test(r5.detail),
    'a reading whose office names failed: no leader change, no exit, no disagreement recorded, and leaders:open-holders byte-identical', { stale: r5.stale, recorded: Ch.recentChanges({ kinds, limit: 10 }).slice(0, recorded() - e1).map((c: any) => [c.kind, c.title]), same: open() === s1 });
  ok(sdnNow() === 'Abdalla Hamdok', '… the pages still get that reading’s terms (here Hamdok, picked without the record that sets him aside)', sdnNow());
  await load(payload(loadS));
  ok(recorded() === e1 && open() === s1, 'the next titled reading records no departure for Hamdok, and nothing else', Ch.recentChanges({ kinds, limit: 10 }).slice(0, recorded() - e1).map((c: any) => [c.kind, c.title]));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll leaders checks passed');
process.exit(failures ? 1 : 0);
