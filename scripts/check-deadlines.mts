// Offline checks for policy deadlines (server/deadlines.ts, the DUE function and the calendar kind
// 'deadline'): EU expiry dates read in Brussels time (no day-early dates), regime names, the 18-month
// flag and its confirmation in the Official Journal, the legal acts and measures, the grade of a regime
// whose programme code another shares; US national emergencies' anniversaries from their declaring
// orders and declarations, and the 90-day window for a continuation notice; the UN title parser on real
// titles and the dates computed from a period of months; the
// outcomes after a renewal, when no new date is read, when a regime loses its date or leaves the Map;
// change keys and the seven-day warning; alert rules; grading; the calendar's place filter; and the
// jobs on the scheduler with nobody looking: a first reading is silent, a renewal is recorded, a
// failing or empty source keeps its last good copy (labelled) and is tried again within 5 minutes, a
// source that stops updating is flagged frozen, two weeks off are caught up once, marked late, within
// a cap. Then the function's examples and round trip, and the source list.
//
// Fixtures (scripts/fixtures/deadlines/), trimmed from the real answers of 1 December 2026: the EU
// Sanctions Map's 55 regimes (the fields the module reads), the Federal Register's "Continuation of the
// National Emergency" notices since 2024 (public domain) and its answer for four executive orders, and
// the UN Digital Library's Security Council resolutions of 2025 and 2026 (MARCXML). From 7 December 2026
// (public domain, see NOTICE there): the Register's declarations of a national emergency since 2024, the
// joint notice 2026-00731 and the two notices of 3 December that the two-phrase search adds, and a
// search by act; and Cellar's list of the acts amending Decision (CFSP) 2018/1544 with an excerpt of
// Decision (CFSP) 2026/2286 (EU reuse with acknowledgement). A regime record in the Sanctions Map's format,
// and Cellar's answers for Decision 2014/145/CFSP, are made up (invented names and acts). Later readings (a
// renewal, a regime losing its date, a new notice or resolution) are synthetic edits made below, and say so.
// Run: npm run check:deadlines
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

// A pinned clock that keeps running, moved by the checks (the cache, the scheduler and the module all read it).
const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-12-01T12:00:00Z');
const setClock = (t: string | number) => { pinned = (typeof t === 'number' ? t : RealDate.parse(t)) - (RealDate.now() - startedReal); };
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-deadlines-check-'));
const FIX = 'scripts/fixtures/deadlines';
const fx = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');
// Nothing here may reach the network: each address is answered from a fixture (a key ending in * is a
// prefix), anything else fails loudly and is listed.
// A route may carry headers (a Location, an ETag): a request with the route's ETag in If-None-Match gets a 304,
// and a redirect is followed, as fetch does, unless the request says redirect: 'manual'. Each request is logged
// with the redirect mode it asked for.
type Route = { body: string; status?: number; type?: string; headers?: Record<string, string> };
const routes = new Map<string, Route>(); const requests: string[] = []; const unmatched: string[] = [];
const reqLog: { url: string; redirect?: string; inm?: string }[] = [];
const serve = (url: string, body: string, status = 200, type = 'application/json', headers: Record<string, string> = {}) => routes.set(url, { body, status, type, headers });
const stubFetch = async (input: any, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input);
  const hdr = (n: string) => { const h: any = init?.headers || {}; const k = Object.keys(h).find((x) => x.toLowerCase() === n); return k ? String(h[k]) : undefined; };
  requests.push(url); reqLog.push({ url, redirect: init?.redirect, inm: hdr('if-none-match') });
  const key = routes.has(url) ? url : [...routes.keys()].filter((k) => k.endsWith('*') && url.startsWith(k.slice(0, -1))).sort((a, b) => b.length - a.length)[0];
  if (!key) { unmatched.push(url); throw new Error(`offline check: no fixture for ${url}`); }
  const r = routes.get(key)!; const status = r.status ?? 200;
  if (r.headers?.etag && hdr('if-none-match') === r.headers.etag) return new Response(null, { status: 304, headers: { etag: r.headers.etag } });
  if (status >= 300 && status < 400 && r.headers?.location && init?.redirect !== 'manual') return stubFetch(new URL(r.headers.location, url).href, init);
  return new Response(r.body, { status, headers: { 'content-type': r.type ?? 'application/json', ...(r.headers || {}) } });
};
globalThis.fetch = stubFetch as typeof fetch;

const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const D = await imp('server/deadlines.ts');
const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
const CACHE = await imp('server/cache.ts');
const NET = await imp('server/net.ts');
const EC = await imp('server/econCalendar.ts');
const A = await imp('server/alerts.ts');
const F = await imp('shared/functions.ts');
const C = await imp('server/data/curated.ts');
const G = await imp('server/graph.ts');
const { all: dbAll, run: dbRun } = await imp('server/db.ts');
// A 503 or a dropped connection would be retried inside the request after a pause: these checks fail with a 500.
for (const h of ['www.sanctionsmap.eu', 'www.federalregister.gov', 'digitallibrary.un.org']) NET.setHostPolicy(h, { retries: 0 });
// deadlines.ts asks for a second between two requests to the Publications Office; here a failure is immediate and nothing waits.
NET.setHostPolicy('publications.europa.eu', { retries: 0, minGapMs: 0 });

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)?.slice(0, 900)}` : ''}`); if (!cond) failures++; };
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const settle = () => new Promise((r) => setTimeout(r, 300)); // the cache writes its disk copies in the background
const changes = (where = '1=1', ...args: unknown[]) => dbAll(`SELECT * FROM change_feed WHERE kind = 'deadline' AND ${where} ORDER BY created_at, key`, ...args) as any[];
const change = (key: string) => CH.getChange(key);
const TODAY = '2026-12-01';

// ───────────────────────── The fixtures, and the synthetic later readings ─────────────────────────
const EU = JSON.parse(fx('eu-regime.json'));
/** The one-phrase answer ("Continuation of the National Emergency"), as main's code asked it. */
const FR1 = JSON.parse(fx('fr-continuations.json'));
const PLURAL = JSON.parse(fx('fr-notices-plural.json')), DECL = JSON.parse(fx('fr-declarations.json')), PERACT = JSON.parse(fx('fr-per-act.json'));
const JOINT = PLURAL.results.find((r: any) => r.document_number === '2026-00731');
const newestFirst = (rows: any[]) => [...rows].sort((a, b) => b.publication_date.localeCompare(a.publication_date));
/** The two-phrase answer as of 1 December 2026: the 123 notices and the joint one ("…of the National Emergencies…"). */
const FR = { ...FR1, count: FR1.count + 1, results: newestFirst([...FR1.results, JOINT]) };
/** A made-up answer in the Register's format for the proclamations the notices name: the search returns each
 *  proclamation among others that cite it, so the job picks each by its presidential_document_number (a string). */
const procRow = (n: string, signed: string, title: string, doc: string) => ({ document_number: doc, presidential_document_number: n, title, signing_date: signed, html_url: `https://www.federalregister.gov/documents/${signed.slice(0, 4)}/01/01/${doc}/made-up-for-the-offline-check` });
const PROCS = { description: 'Made up for the offline check', count: 4, total_pages: 1, results: [
  procRow('9999', '2018-02-22', 'Modifying and Continuing a National Emergency (made up: it cites Proclamation 6867)', '2018-99999'),
  procRow('10371', '2022-04-21', 'Declaration of National Emergency Relating to Vessels (made up)', '2022-99371'),
  procRow('7463', '2001-09-14', 'Declaration of National Emergency (made up)', '01-99463'),
  procRow('6867', '1996-03-01', 'Declaration of a National Emergency Relating to Vessels (made up)', '96-99867'),
] };
const UN25 = fx('un-2025.xml'), UN26 = fx('un-2026.xml');
/** A regime's own record in the Map's format: eu-regime-record.json is regime 35's, made up (invented names);
 *  the others are made from it, with as many invented asset-freeze entries as asked. */
const REC35 = JSON.parse(fx('eu-regime-record.json'));
const mapRecord = (id: number, entries: number, code: string) => {
  const j = structuredClone(REC35); j.data.id = id; j.data.programme = [code];
  const af = j.data.measures.data[0], first = af.lists.data[0];
  af.lists.data = [{ ...first, members: { data: Array.from({ length: entries }, (_x, i) => ({ data: { ...first.members.data[0].data, FSD_ID: 800000 + id * 10000 + i, name: `MADE-UP ENTRY ${id}-${i + 1}`, programme: code } })) } }];
  return j;
};
/** The four regimes with an expiry date whose code another shares: Iran's 17 and 56, Ukraine's 35 and 36. */
const serveRecords = () => { serve(D.euRecordUrl(17), JSON.stringify(mapRecord(17, 12, 'IRN'))); serve(D.euRecordUrl(35), JSON.stringify(REC35)); serve(D.euRecordUrl(36), JSON.stringify(mapRecord(36, 1234, 'UKR'))); serve(D.euRecordUrl(56), JSON.stringify(mapRecord(56, 9, 'IRN'))); };
/** Cellar: the acts amending Decision 2018/1544 and 2026/2286's text as read on 7 December (an excerpt), and made-up
 *  answers in the same formats for Decision 2014/145 (the acts 2026/9901 to 2026/9903 and their texts are invented). */
const CELLAR_1544 = fx('cellar-amends-32018D1544.json'), TEXT_2286 = fx('cellar-32026D2286.excerpt.xhtml');
const XHTML = 'application/xhtml+xml;charset=UTF-8';
const sparqlRows = (rows: [string, string][]) => JSON.stringify({ head: { link: [], vars: ['celex', 'date'] }, results: { distinct: false, ordered: true, bindings: rows.map(([celex, date]) => ({ celex: { type: 'literal', datatype: 'http://www.w3.org/2001/XMLSchema#string', value: celex }, date: { type: 'literal', datatype: 'http://www.w3.org/2001/XMLSchema#date', value: date } })) } });
const ojText = (n: string, day: string, body: string) => TEXT_2286.replace('COUNCIL DECISION (CFSP) 2026/2286', `COUNCIL DECISION (CFSP) ${n}`).replace('of 12 October 2026', `of ${day}`)
  .replace(/<p class="oj-doc-ti">amending[\s\S]*<\/body>/, `<p class="oj-doc-ti">amending Decision 2014/145/CFSP concerning restrictive measures in respect of actions undermining or threatening the territorial integrity, sovereignty and independence of Ukraine (made up for the offline check)</p>\n${body}\n</body>`);
const MADE_UP_145: [string, string, string][] = [
  ['32026D9903', '2026-10-15', ojText('2026/9903', '15 October 2026', '<p class="oj-ti-art">Article 1</p>\n<p class="oj-normal">The Annex to Decision 2014/145/CFSP is amended as set out in the Annex to this Decision.</p>')],
  ['32026D9902', '2026-09-10', ojText('2026/9902', '10 September 2026', '<p class="oj-ti-art">Article 1</p>\n<p class="oj-normal">In Article 6 of Decision 2014/145/CFSP, the second paragraph is replaced by the following:</p>\n<p class="oj-normal">‘This Decision shall apply until 15\u00a0March 2027.</p>')],
  ['32026D9901', '2026-03-12', ojText('2026/9901', '12 March 2026', '<p class="oj-ti-art">Article 1</p>\n<p class="oj-normal">‘This Decision shall apply until 15\u00a0September 2026.</p>')],
];
const DOC_2286 = 'http://publications.europa.eu/resource/cellar/d729a933-c69e-11f1-bfcb-01aa75ed71a1.0006.03/DOC_1';
const docOf = (celex: string) => (celex === '32026D2286' ? DOC_2286 : `http://publications.europa.eu/resource/cellar/made-up-${celex.toLowerCase()}.0006.03/DOC_1`);
const serveCellar = () => {
  serve(D.cellarSparqlUrl('32018D1544'), CELLAR_1544, 200, 'application/sparql-results+json');
  serve(D.cellarSparqlUrl('32014D0145'), sparqlRows(MADE_UP_145.map(([c, d]) => [c, d])), 200, 'application/sparql-results+json');
  for (const [c, text, etag] of [['32026D2286', TEXT_2286, '"Con-20261013031053000"'], ...MADE_UP_145.map(([c, , t]) => [c, t, `"made-up-${c}"`])]) {
    serve(D.celexUrl(c), '', 303, XHTML, { location: docOf(c) }); // as Cellar answers: a 303 to the document over plain http
    serve(docOf(c).replace(/^http:/, 'https:'), text, 200, XHTML, { etag });
  }
};
const BXL = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', hour: '2-digit', hourCycle: 'h23' });
/** The Sanctions Map's way of writing a day: seconds at midnight in Brussels. */
const brusselsMidnight = (d: string) => { for (const h of [22, 23]) { const s = RealDate.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) - 1, h) / 1000; if (D.brusselsDay(s) === d && BXL.format(new RealDate(s * 1000)) === '00') return s; } throw new Error(d); };
/** The fixture with some regimes edited or left out (a later reading). */
const euWith = (edits: Record<number, Record<string, unknown>> = {}, drop: number[] = []) => { const j = structuredClone(EU); j.data = j.data.filter((r: any) => !drop.includes(r.id)).map((r: any) => (edits[r.id] ? { ...r, ...edits[r.id] } : r)); return j; };
/** The notices fixture with later notices added on top (newest first, as the API orders them). */
const frWith = (...extra: any[]) => ({ ...FR, count: FR.count + extra.length, results: [...extra, ...FR.results] });
/** A 2026 resolution list with a record added (a synthetic one, in the library's own MARCXML shape). */
const unWith = (xml: string, rec: { id: string; symbol: string; title: string; voted: string; subject: string }) => xml
  .replace(/Search-Engine-Total-Number-Of-Results: (\d+)/, (_m, n) => `Search-Engine-Total-Number-Of-Results: ${Number(n) + 1}`)
  .replace('<collection xmlns="http://www.loc.gov/MARC21/slim">', `<collection xmlns="http://www.loc.gov/MARC21/slim">\n<record>\n  <controlfield tag="001">${rec.id}</controlfield>\n  <controlfield tag="005">${rec.voted.replace(/-/g, '')}000000.0</controlfield>\n  <datafield tag="245" ind1=" " ind2=" ">\n    <subfield code="a">${rec.title}</subfield>\n  </datafield>\n  <datafield tag="791" ind1=" " ind2=" ">\n    <subfield code="a">${rec.symbol.replace(' ', '')}</subfield>\n  </datafield>\n  <datafield tag="991" ind1=" " ind2=" ">\n    <subfield code="d">${rec.subject}</subfield>\n  </datafield>\n  <datafield tag="992" ind1=" " ind2=" ">\n    <subfield code="a">${rec.voted}</subfield>\n  </datafield>\n</record>`);

// ───────────────────────── EU: dates in Brussels time, names, the 18-month flag, acts, measures ─────────────────────────
console.log('EU Sanctions Map: dates in Brussels time, names, acts and measures');
ok(D.brusselsDay(1799535600) === '2027-01-10' && new RealDate(1799535600 * 1000).toISOString().slice(0, 10) === '2027-01-09', 'Venezuela’s 1799535600 is midnight in Brussels on 10 January 2027 (in UTC it is still 9 January: the day-early bug)');
const regimes = D.parseEuRegimes(EU);
const reg = (id: number) => regimes.find((r: any) => r.id === id);
ok(regimes.length === 55 && regimes.filter((r: any) => r.until).length === 32, '55 regimes, 32 with an expiry date', [regimes.length, regimes.filter((r: any) => r.until).length]);
const raw = EU.data.filter((r: any) => r.expiration);
const midnight = raw.every((r: any) => BXL.format(new RealDate(r.expiration * 1000)) === '00');
const dayEarly = raw.filter((r: any) => reg(r.id).until === new RealDate(r.expiration * 1000).toISOString().slice(0, 10) || reg(r.id).until !== new RealDate((r.expiration + 3 * 3600) * 1000).toISOString().slice(0, 10)).map((r: any) => r.id);
ok(midnight && !dayEarly.length, 'every one of the 32 timestamps is midnight in Brussels, and every date read is the Brussels day, never the UTC day before', { midnight, dayEarly });
const dates: Record<number, string> = { 44: '2027-01-10', 2: '2027-02-28', 17: '2027-04-13', 32: '2027-06-01', 61: '2027-05-28', 26: '2027-07-31', 36: '2029-09-22', 46: '2031-10-30' };
ok(Object.entries(dates).every(([id, d]) => reg(Number(id))?.until === d), 'Venezuela 10 January 2027, Belarus 28 February, Iran human rights 13 April, Syria 1 June, Russia internal 28 May, Russia sectoral 31 July 2027 (the corrected dates)', Object.keys(dates).map((id) => [id, reg(Number(id))?.until]));
ok(reg(61).name === 'Restrictive measures in view of the situation in Russia' && reg(26).name === 'Restrictive measures in view of Russia\'s actions destabilising the situation in Ukraine (sectoral restrictive measures)' && reg(61).name !== reg(26).name,
  'each regime by its full name: the Russia “internal situation” regime (to 28 May 2027) is not the sectoral economic regime (to 31 July 2027)', [reg(61).name, reg(26).name]);
ok(reg(44).act?.label === 'Council Decision (CFSP) 2017/2074, consolidated text of 17 December 2025' && reg(44).act.url === 'http://data.europa.eu/eli/dec/2017/2074/2025-12-17'
  && reg(2).act?.label === 'Council Decision 2012/642/CFSP, consolidated text of 24 July 2026' && /eur-lex\.europa\.eu.*02014D0512-20260724/.test(reg(26).act?.url || ''),
  'the act is the consolidated Council Decision on EUR-Lex (or its ELI address), in words — not an amendment “not yet included”, nor the Regulation', [reg(44).act, reg(2).act?.label, reg(26).act]);
ok(reg(5).act?.label.startsWith('Council Decision (CFSP) 2016/1693') && regimes.filter((r: any) => r.until).every((r: any) => /^https?:\/\/(eur-lex\.europa\.eu|data\.europa\.eu\/eli)\//.test(r.act?.url || '')),
  'ISIL and Al-Qaida (22 acts, most of them UN resolutions): its EU Council Decision; every regime with a date links its act on EUR-Lex', reg(5).act);
ok(D.actLabel('EU Council Implementing Regulation', '28.09.2026 amendments not yet included in the consolidated legal act (CFSP) 2024/1484') === 'Council Implementing Regulation: 28.09.2026 amendments not yet included in the consolidated legal act (CFSP) 2024/1484'
  && D.actLabel('EC Council Decision', '12.10.2026 amendments not yet included in the consolidated legal act - (CFSP) 2026/2291') === 'Council Decision (CFSP) 2026/2291 of 12 October 2026 (not yet in the consolidated text)' && D.actLabel('UN Security Council Resolution', 'S/RES/1267 (1999)') === 'UN Security Council Resolution: S/RES/1267 (1999)',
  'act labels: an amendment says it is not in the consolidated text yet; a form not recognised is shown as the Map gives it');
ok(reg(44).measures.join() === 'Arms export,Asset freeze and prohibition to make funds available,Restrictions on admission,Restrictions on equipment used for internal repression,Telecommunications equipment' && reg(26).measures.filter((m: string) => m === 'Financial measures').length === 1,
  'measures are the Map’s types, each once (the sectoral regime lists “Financial measures” six times)', [reg(44).measures, reg(26).measures.length]);
ok(reg(44).countryId === 'country:VEN' && reg(36).countryId === 'country:UKR' && reg(46).thematic && !reg(46).countryId && reg(63).countryId === 'country:RUS', 'the country is the Map’s own (Russia’s “destabilising activities”, code RUSDA, is Russia’s; chemical weapons is thematic)');
const s1 = D.mergeEu(null, regimes, TODAY);
const open1 = s1.deadlines.filter((d: any) => !d.outcome);
ok(s1.deadlines.length === 32 && new Set(s1.deadlines.map((d: any) => d.item)).size === 32 && s1.deadlines.filter((d: any) => d.item === 'eu:5').length === 1, 'one deadline per regime, however many legal acts it has (ISIL and Al-Qaida: 22)', s1.deadlines.length);
ok(JSON.stringify(open1.filter((d: any) => d.flags.includes('far')).map((d: any) => [d.item, d.date])) === JSON.stringify([['eu:36', '2029-09-22'], ['eu:46', '2031-10-30']]),
  'more than 18 months ahead, to verify against the Council decision: Ukraine’s territorial integrity listings (22 September 2029) and chemical weapons (30 October 2031)', open1.filter((d: any) => d.flags.length).map((d: any) => d.item));
const passed = open1.filter((d: any) => d.date < TODAY).map((d: any) => d.item).sort();
ok(JSON.stringify(passed) === JSON.stringify(['eu:14', 'eu:25', 'eu:49', 'eu:51', 'eu:57', 'eu:58', 'eu:7']), 'seven expiry dates have passed with no new date on the Map (Lebanon, Sudan’s transition, Niger, Guinea, Burundi, Transnistria, Türkiye): open, not “lapsed”', passed);
ok(s1.noDeadline.length === 23 && s1.noDeadline.filter((x: any) => x.why === 'No EU expiry date: set by the UN').length === 17 && s1.noDeadline.find((x: any) => x.item === 'eu:1')?.why === 'No EU expiry date: set by the UN' && s1.noDeadline.find((x: any) => x.item === 'eu:10')?.why === 'No expiry date on the Sanctions Map',
  'the 23 regimes without an expiry say why: 17 adopted by the UN (or the UN and the EU) “set by the UN”, the others “no expiry date on the Sanctions Map”', s1.noDeadline.length);

// ───────────────────────── EU: a regime's own list; far dates in the Official Journal ─────────────────────────
console.log('EU: regimes sharing a programme code; far dates and the Official Journal');
ok(D.assetFreezeCount(REC35) === 3 && D.assetFreezeCount(mapRecord(36, 1234, 'UKR')) === 1234 && JSON.stringify(D.sharedCodeRegimes(regimes).map((r: any) => r.id)) === '[17,35,36,56]'
  && /^EU Sanctions Map record: .*, not a regime record; the last count stays in use$/.test((() => { try { D.assetFreezeCount({ message: 'Not found' }); return ''; } catch (e: any) { return e.message; } })()),
  'a regime record counts the entries of the lists under its asset-freeze measure, each once (3 in the made-up record of regime 35: not its travel ban’s two, not the entry its second list repeats); the regimes with an expiry date whose code another shares: 17, 35, 36 and 56 (IRN’s 18 has no EU expiry); an answer that is no record is a failure',
  [D.assetFreezeCount(REC35), D.sharedCodeRegimes(regimes).map((r: any) => r.id)]);
const celexOf = (u: string) => JSON.stringify(D.baseCelex(u));
ok(celexOf(reg(46).act.url) === '{"celex":"32018D1544"}' && celexOf(reg(36).act.url) === '{"celex":"32014D0145"}' && celexOf('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32018D1544') === '{"celex":"32018D1544"}'
  && celexOf('http://data.europa.eu/eli/dec/2014/145/oj') === '{"celex":"32014D0145"}' && /ELI number with a suffix \(2014\/119\(1\)/.test(celexOf('http://data.europa.eu/eli/dec/2014/119(1)/2026-03-03'))
  && /an issue of the Official Journal \(OJ:L_202601541\)/.test(celexOf('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ:L_202601541')),
  'the base decision’s CELEX: from the Map’s percent-encoded consolidated link (CELEX%3A02018D1544-20260703 → 32018D1544), a plain CELEX link, an ELI link (2014/145 → 32014D0145); none from an ELI number with a suffix (119(1)) or an Official Journal issue, saying why',
  [celexOf(reg(46).act.url), celexOf(reg(36).act.url), celexOf('http://data.europa.eu/eli/dec/2014/119(1)/2026-03-03')]);
const acts1544 = D.parseAmendingActs(JSON.parse(CELLAR_1544));
ok(acts1544.length === 14 && acts1544[0].celex === '32026D2286' && acts1544[0].date === '2026-10-12' && D.appliesUntil(TEXT_2286) === '2031-10-30' && /30\u00a0October/.test(TEXT_2286) && D.actTitle(TEXT_2286) === 'Council Decision (CFSP) 2026/2286'
  && D.appliesUntil(MADE_UP_145[0][2]) === undefined && D.appliesUntil(MADE_UP_145[1][2]) === '2027-03-15',
  'Cellar’s answer: 14 acts amending 2018/1544, newest 2026/2286 of 12 October 2026; its text: “shall apply until 30 October 2031” across the no-break space, and its title; a listing amendment sets no date',
  [acts1544.slice(0, 2), D.appliesUntil(TEXT_2286), D.actTitle(TEXT_2286)]);

// ───────────────────────── EU: later readings ─────────────────────────
console.log('EU: renewals, dates passing, a date removed, a regime leaving the Map');
const s2 = D.mergeEu(s1, D.parseEuRegimes(euWith({ 44: { expiration: brusselsMidnight('2028-01-10'), amendment: brusselsMidnight('2026-12-09') } })), '2026-12-10');
const ven = s2.deadlines.filter((d: any) => d.item === 'eu:44');
ok(ven.length === 2 && ven[0].date === '2027-01-10' && ven[0].outcome?.kind === 'renewed' && ven[0].outcome.text === 'Renewed until 10 January 2028' && ven[0].outcome.at === '2026-12-09' && ven[0].outcome.newDate === '2028-01-10'
  && ven[1].date === '2028-01-10' && !ven[1].outcome && ven[1].firstSeen === '2026-12-10',
  'a later reading with a new date: the old date reads “Renewed until 10 January 2028”, dated by the regime’s amendment (9 December), and the new date is open', ven);
const vCh = D.outcomeChanges('eu', s2.deadlines).find((c: any) => c.key === 'deadline:renewed:eu:44:2027-01-10:2028-01-10');
ok(vCh && vCh.kind === 'deadline' && JSON.stringify(vCh.entityIds) === '["country:VEN","igo:eu"]' && vCh.at === '2026-12-09' && vCh.grp === 'deadline-outcome:eu:44:2027-01-10' && vCh.sourceId === 'eu-sanctions-map' && vCh.quality === 'official'
  && /^Renewed until 10 January 2028: EU sanctions — Restrictive measures in view of the situation in Venezuela$/.test(vCh.title) && /one lower: the usual outcome/.test(vCh.detail) && vCh.url === 'http://data.europa.eu/eli/dec/2017/2074/2025-12-17',
  'its change: kind “deadline”, key with the regime and both dates, about Venezuela and the EU, dated by the source, linking the Council Decision', vCh);
ok(s2.deadlines.find((d: any) => d.item === 'eu:51' && d.date === '2026-07-31' && !d.outcome) && D.pendingText({ src: 'eu' }) === 'No new date read yet' && D.pendingText({ src: 'us' }) === 'No continuation notice read yet'
  && !JSON.stringify(s2).includes('apsed'), 'a passed date the Map still shows stays open: “No new date read yet” (the terminal never writes “lapsed” on its own)');
const s3 = D.mergeEu(s2, D.parseEuRegimes(euWith({ 7: { expiration: null } }, [49])), '2026-12-11');
const bdi = s3.deadlines.find((d: any) => d.item === 'eu:7');
ok(bdi?.outcome?.kind === 'changed' && /shows no expiry date any more/.test(bdi.outcome.text) && s3.noDeadline.some((x: any) => x.item === 'eu:7'), 'a regime that loses its date: “the Sanctions Map shows no expiry date any more”, listed with those without a date', bdi?.outcome);
ok(!s3.deadlines.find((d: any) => d.item === 'eu:49').outcome && s3.missing['eu:49'] === 1, 'Türkiye’s regime absent from one reading: still open (one reading proves nothing)');
const s4 = D.mergeEu(s3, D.parseEuRegimes(euWith({ 7: { expiration: null } }, [49])), '2026-12-12');
const tur = s4.deadlines.find((d: any) => d.item === 'eu:49');
ok(tur?.outcome?.kind === 'removed' && tur.outcome.text === 'No longer on the EU Sanctions Map (absent from two readings in a row, the last on 12 December 2026)' && D.outcomeChanges('eu', s4.deadlines).some((c: any) => c.key === 'deadline:removed:eu:49:2026-11-30'),
  'absent from two readings in a row: “No longer on the EU Sanctions Map”, recorded once', tur?.outcome);
const s5 = D.mergeEu(s4, D.parseEuRegimes(euWith({ 7: { expiration: null } })), '2026-12-13');
ok(s5.missing['eu:49'] === undefined && s5.deadlines.filter((d: any) => d.item === 'eu:49').length === 1, 'back on the Map: counted afresh, no second deadline for the same date');
const ven3 = s3.deadlines.filter((d: any) => d.item === 'eu:44');
ok(ven3.length === 2 && ven3[0].date === '2027-01-10' && !ven3[0].outcome && ven3[1].date === '2028-01-10' && ven3[1].outcome?.kind === 'changed' && ven3[1].outcome.text === 'Date brought forward to 10 January 2027'
  && [s1, s2, s3, s4, s5].every((x: any) => new Set(x.deadlines.map((d: any) => `${d.item}:${d.date}`)).size === x.deadlines.length),
  'a date the Map moves (Venezuela to 10 January 2028, s2) and moves back (a correction, s3): 10 January 2027 is open again, once, and the later date reads “Date brought forward”; never two deadlines for one regime and day (one calendar id each)', ven3.map((d: any) => [d.date, d.outcome?.text]));

// ───────────────────────── US: anniversaries and the 90-day window ─────────────────────────
console.log('US national emergencies: anniversaries from the declaring orders, the 90-day window');
const notices = D.parseNotices(FR);
ok(notices.length === 124 && notices.every((n: any) => n.order), 'all 124 notices since 2024 (the joint one included) name their declaring order in their own summary', notices.filter((n: any) => !n.order).map((n: any) => n.doc));
ok(JSON.stringify(D.declaringOrder('On November 14, 1979, by Executive Order 12170, the President declared a national emergency with respect to Iran')) === '{"type":"Executive Order","number":"12170","declared":"1979-11-14"}'
  && D.declaringOrder('On March 8, 2015, the President issued Executive Order 13692, declaring a national emergency with respect to the situation in Venezuela')?.number === '13692'
  && D.declaringOrder('I am continuing for 1 year the national emergency previously declared on September 14, 2001, in Proclamation 7463, with respect to the terrorist attacks')?.type === 'Proclamation'
  && D.declaringOrder('Nothing to read here') === undefined, 'the declaring order from each summary’s wording: “On <date>, by Executive Order”, Venezuela’s “issued Executive Order”, and the 9/11 proclamation');
// The Federal Register's own page for each order it has (the job asks once per new order, and keeps the answer).
const orderLinks = Object.fromEntries(JSON.parse(fx('fr-orders.json')).results.map((r: any) => [r.executive_order_number, { url: r.html_url, signed: r.signing_date, title: r.title }]));
const us = D.usDeadlines(notices, TODAY, orderLinks);
const usOpen = (item: string) => us.deadlines.find((d: any) => d.item === item && !d.outcome);
const five: [string, string, string, string][] = [['us:EO-12170', '1979-11-14', '2027-11-14', 'country:IRN'], ['us:EO-12957', '1995-03-15', '2027-03-15', 'country:IRN'], ['us:EO-13692', '2015-03-08', '2027-03-08', 'country:VEN'], ['us:EO-13660', '2014-03-06', '2027-03-06', 'country:UKR'], ['us:EO-14024', '2021-04-15', '2027-04-15', 'country:RUS']];
ok(five.every(([item, declared, next, target]) => usOpen(item)?.declared === declared && usOpen(item)?.date === next && usOpen(item)?.targets.join() === target),
  'Iran (Executive Order 12170 of 14 November 1979, and 12957 of 15 March 1995: two emergencies, one title), Venezuela (13692, 8 March 2015), Ukraine (13660, 6 March 2014), Russia (14024, 15 April 2021): each one’s next anniversary', five.map(([i]) => usOpen(i) && [usOpen(i).item, usOpen(i).declared, usOpen(i).date]));
const iran = usOpen('us:EO-12170');
ok(iran.last?.date === '2026-11-05' && /2026-2268[5-8]/.test(iran.last.url) && iran.act?.label === 'Declared by Executive Order 12170 of 14 November 1979' && iran.act.url === 'https://www.archives.gov/federal-register/codification/executive-order/12170.html'
  && usOpen('us:EO-14024').act.url.startsWith('https://www.federalregister.gov/documents/2021/04/19/2021-08098/'),
  'the declaring order and the last continuation notice are linked (orders before 1990 on archives.gov, later ones on the Federal Register)', [iran.last, iran.act, usOpen('us:EO-14024').act]);
const resolved = us.deadlines.filter((d: any) => d.outcome?.kind === 'renewed');
const window90 = resolved.every((d: any) => { const days = (RealDate.parse(d.date) - RealDate.parse(d.outcome.at)) / 86400_000; return days > 0 && days <= 90; });
ok(window90 && JSON.stringify(us.spread) === '[1,25]', 'the rule holds in the data: every notice read was published in the 90 days before the anniversary it continued (1 to 25 days before)', us.spread);
ok(D.continuedBeyond('1979-11-14', '2026-11-05') === '2026-11-14' && D.continuedBeyond('1979-11-14', '2026-08-17') === '2026-11-14' && D.continuedBeyond('1979-11-14', '2026-11-20') === '2026-11-14' && D.continuedBeyond('1995-03-15', '2026-12-30') === '2027-03-15',
  'a notice continues the anniversary ahead of it (up to 89 days ahead), or one that has just passed when it is published late (within 30 days)');
const iranEv = D.deadlineEvents(RealDate.parse('2026-12-01T12:00:00Z')).find((e: any) => e.id === 'due:us:EO-12170:2027-11-14');
ok(!iranEv, 'events need a reading: none before the jobs have run');
const iranRenewed = us.deadlines.find((d: any) => d.item === 'us:EO-12170' && d.date === '2026-11-14');
ok(iranRenewed?.outcome?.text === 'Continued until 14 November 2027 (notice published 5 November 2026)' && iranRenewed.outcome.at === '2026-11-05', 'this year’s anniversary: “Continued until 14 November 2027”, dated by the notice', iranRenewed?.outcome);
const gone = us.noDeadline.map((x: any) => x.item).sort();
ok(JSON.stringify(gone) === JSON.stringify(['us:EO-13338', 'us:EO-13936', 'us:EO-14046', 'us:EO-14115']) && us.noDeadline.every((x: any) => /^No continuation notice read for the anniversary of .* under the Act it ended then unless continued, or it was ended sooner$/.test(x.why)),
  'an anniversary that passed with no notice (Syria 13338, Hong Kong, Ethiopia, the West Bank): said so, with the Act’s consequence as a condition, not as a fact read', us.noDeadline.map((x: any) => x.why));
ok(usOpen('us:Proc-10371')?.targets.join() === 'country:RUS' && usOpen('us:EO-13848')?.targets.length === 0 && usOpen('us:EO-14257')?.targets.length === 0 && us.deadlines.every((d: any) => !d.targets.includes('country:USA')),
  'targets from the title: Russian-affiliated vessels are Russia’s; the United States sets these deadlines and is never their target (its elections, its trade deficits)');
ok(D.DUE_SOURCES.us.rule.includes('50 U.S.C. 1622(d)') && /90 days before it/.test(D.DUE_SOURCES.us.rule) && D.usSince(RealDate.parse('2026-12-01T00:00:00Z')) === '2024-01-01', 'the rule is stated (the Act, the anniversary, the 90 days); notices are read from two years before the current one, computed when the job runs');

// ───────────────────────── US: declarations, joint notices, the search by act ─────────────────────────
console.log('US: new emergencies from their declarations, joint notices, the search by act');
ok(D.frNoticesUrl('2024-01-01').includes('&conditions%5Bterm%5D=%22Continuation+of+the+National+Emergency%22+%7C+%22Continuation+of+the+National+Emergencies%22&')
  && JSON.stringify(D.parseNotices(PLURAL).map((n: any) => n.doc)) === '["2026-24615","2026-24614","2026-00731"]' && D.parseNotices(FR1).length === 123 && JSON.stringify(D.parseNotices(PERACT).map((n: any) => n.doc)) === '["2026-00731"]',
  'the notices are searched by both phrases; the joint notice (“…of the National Emergencies…”, 2026-00731) is kept with all 123 singular titles; “Notice on Declaring a National Emergency…” (2025-14789) is no continuation');
const decls = D.parseDeclarations(DECL);
const declNo = (d: any) => `${d.type === 'Proclamation' ? 'P' : 'EO'}${d.number}`;
ok(JSON.stringify(decls.map(declNo)) === '["EO14421","EO14380","EO14373","EO14323","EO14257","EO14203","EO14157","EO14156","P10886","EO14115"]' && ['10946', '10913', '14195', '14194', '14193'].every((n) => !decls.some((d: any) => d.number === n)) && DECL.results.length === 15,
  'of 15 orders and proclamations found, the ten that declare an emergency are kept (eight by “hereby declare a national emergency”, EO 14421 and Proclamation 10886 by their title); the five that only mention one are dropped', decls.map(declNo));
ok(D.frDeclarationsUrl('2024-01-01').includes('%22declare+that+a+national+emergency+exists%22+%7C+%22Declaration+of+National+Emergency%22+%7C+%22Declaration+of+a+National+Emergency%22')
  && D.parseDeclarations({ results: [{ ...DECL.results[0], document_number: 'x', subtype: 'Proclamation', executive_order_number: null, presidential_document_number: '6867', title: 'Declaration of a National Emergency and Invocation of Emergency Authority Relating to the Regulation of the Anchorage and Movement of Vessels', excerpts: '' },
    { ...DECL.results[1], subtype: 'Proclamation', executive_order_number: null, presidential_document_number: '9844', title: 'A Made-Up Proclamation Whose Title Says Nothing of It', excerpts: 'I hereby <span class="match">declare that a national emergency exists</span> at the southern border' },
    { ...DECL.results[1], title: 'Termination of Emergency With Respect to Something (made up)', excerpts: 'the national emergency declared in Executive Order 13466 (the <span class="match">Declaration of National Emergency</span>) is terminated' }] }).map(declNo).join() === 'P6867,P9844',
  'proclamations titled “Declaration of (a) National Emergency …” and the form “hereby declare that a national emergency exists” are declarations too; a termination citing one is not (made-up rows)');
const usD = D.usDeadlines(notices, TODAY, orderLinks, decls);
const eo14373 = usD.deadlines.find((d: any) => d.item === 'us:EO-14373' && !d.outcome);
const eo14373Url = DECL.results.find((r: any) => r.executive_order_number === '14373').html_url;
ok(eo14373?.date === '2027-01-09' && eo14373.act?.label === 'Declared by Executive Order 14373 of 9 January 2026' && eo14373.act.url === eo14373Url && eo14373.name === 'Safeguarding Venezuelan Oil Revenue for the Good of the American and Venezuelan People'
  && eo14373.targets.join() === 'country:VEN' && eo14373.declaredIn?.date === '2026-01-15' && eo14373.expected === 'renewal' && eo14373.last?.label === 'Published in the Federal Register' && usD.deadlines.filter((d: any) => d.item === 'us:EO-14373').length === 1,
  'EO 14373, declared on 9 January 2026 and published on 15 January, with no notice yet: listed at its first anniversary, 9 January 2027, by its own title, linking its page', eo14373);
ok(['us:EO-14380', 'us:EO-14421'].every((i) => usD.deadlines.some((d: any) => d.item === i && !d.outcome && d.date > TODAY)) && usD.deadlines.find((d: any) => d.item === 'us:EO-14156' && !d.outcome)?.name === 'National emergency with respect to Energy'
  && usD.deadlines.find((d: any) => d.item === 'us:Proc-10886' && d.date === '2026-01-20')?.outcome?.url === JOINT.html_url && usD.deadlines.find((d: any) => d.item === 'us:Proc-10886' && !d.outcome)?.name === 'Declaring a National Emergency at the Southern Border of the United States',
  'EO 14380 and 14421 are listed too; an emergency with notices keeps their name (EO 14156: “with respect to Energy”); Proclamation 10886, continued by the joint notice its summary names first, keeps its declaration’s title (the joint title names several)');
const asked0 = D.perActAsks(usD.deadlines, TODAY, []);
const actsAsked = asked0.map((a: any) => a.act);
ok(asked0.find((a: any) => a.act === 'Executive Order 14157')?.date === '2026-01-20' && asked0.find((a: any) => a.act === 'Executive Order 14157').once && !actsAsked.includes('Proclamation 10886')
  && asked0.some((a: any) => a.act === 'Executive Order 13818' && !a.once) && asked0.some((a: any) => a.act === 'Executive Order 14059' && !a.once) && !actsAsked.includes('Executive Order 14373'),
  'the search by act asks once for EO 14157 (its 20 January 2026 passed with no notice tied), not for Proclamation 10886 (the joint notice resolves it); daily for EO 13818 and 14059, within 30 days of their anniversaries', asked0);
const ties: any = {};
const tied = D.tieNotices(asked0, D.parsePerAct(PERACT), ties);
const usT = D.usDeadlines(notices, TODAY, orderLinks, decls, ties);
const e14157 = usT.deadlines.filter((d: any) => d.item === 'us:EO-14157');
ok(tied === 1 && e14157.length === 2 && e14157[0].date === '2026-01-20' && e14157[0].outcome?.kind === 'renewed' && e14157[0].outcome.url === JOINT.html_url && e14157[0].outcome.newDate === '2027-01-20' && e14157[1].date === '2027-01-20' && !e14157[1].outcome
  && e14157.every((d: any) => d.name === 'Designating Cartels and Other Organizations as Foreign Terrorist Organizations and Specially Designated Global Terrorists') && !usT.noDeadline.some((x: any) => x.item === 'us:EO-14157') && usD.noDeadline.some((x: any) => x.item === 'us:EO-14157'),
  'EO 14157’s 2026 anniversary is resolved by 2026-00731 (it highlights the act); its name stays its declaration’s title; the other notice found (“Notice on Declaring…”, 4 August 2025) is no continuation', e14157.map((d: any) => [d.date, d.outcome?.text, d.name]));
{ // Made-up rows (invented document numbers): a notice found by act is tied only to the anniversary it continues,
  // published in the 90 days before it or within 30 days after; one from months before, or a later year's, is not.
  const actRow = (doc: string, published: string) => ({ doc, title: 'Continuation of the National Emergency With Respect to Somewhere (made up)', published, url: `https://www.federalregister.gov/d/${doc}`, acts: ['EO-14157'] });
  const tiesW: any = {};
  const nW = D.tieNotices([{ item: 'us:EO-14157', act: 'Executive Order 14157', date: '2026-01-20', declared: '2025-01-20', once: true }],
    [actRow('2025-99905', '2025-09-01'), actRow('2026-99906', '2026-02-25'), actRow('2026-99907', '2026-01-10'), actRow('2026-99908', '2026-02-05')], tiesW);
  ok(nW === 2 && tiesW['EO-14157']?.notices.map((x: any) => x.doc).join() === '2026-99907,2026-99908',
    'a notice found by act is tied to the anniversary it continues (10 January, or 5 February: late, within 30 days), not one from 1 September before (more than 90 days ahead) nor 25 February (it continues 2027)', { nW, notices: tiesW['EO-14157']?.notices.map((x: any) => [x.doc, x.published]) });
}
ok(D.usDeadlines(notices, TODAY, { 'Proc-6867': { url: 'https://example.org/p6867' }, 6867: { url: 'https://example.org/wrong' } }).deadlines.find((d: any) => d.item === 'us:Proc-6867' && !d.outcome)?.act.url === 'https://example.org/p6867',
  'a proclamation’s link is looked up under its key (Proc-6867), never under the bare number an executive order uses');

// ───────────────────────── UN: the title parser on real titles ─────────────────────────
console.log('UN Security Council: dates from the resolutions’ titles');
const u25 = D.parseUnXml(UN25), u26 = D.parseUnXml(UN26);
ok(u25.records.length === 44 && u25.total === 44 && u26.records.length === 26 && u26.total === 26 && JSON.stringify(D.missingNumbers(u26.records, 2026)) === '[2830]', '2025: 44 resolutions; 2026: 26, S/RES/2812 to 2838 with 2830 not in the library yet', [u25.records.length, u26.records.length, D.missingNumbers(u26.records, 2026)]);
const rec = (sym: string) => [...u25.records, ...u26.records].find((r: any) => r.symbol === sym);
const items = (sym: string) => D.unItems(rec(sym).title, rec(sym).subjects);
const i2838 = items('S/RES/2838 (2026)').items;
ok(i2838.length === 1 && i2838[0].until === '2027-11-15' && i2838[0].key === 'acr:UNISFA' && i2838[0].kind === 'mission' && i2838[0].targets.join() === 'country:SDN,country:SSD' && rec('S/RES/2838 (2026)').voted === '2026-11-13',
  'S/RES/2838 (2026), voted 13 November: UNISFA until 15 November 2027 (Abyei: Sudan and South Sudan)', i2838);
ok(items('S/RES/2835 (2026)').items[0]?.until === '2027-10-31' && items('S/RES/2835 (2026)').items[0].key === 'acr:UNSMIL', 'S/RES/2835 (2026): UNSMIL until 31 October 2027 (“31 Oct. 2027”)');
const i2827 = items('S/RES/2827 (2026)').items;
ok(i2827.length === 2 && i2827[0].key === 'sanctions:CAF' && i2827[0].until === '2027-07-31' && i2827[1].key === 'panel:CAF' && i2827[1].until === '2027-08-31',
  'S/RES/2827 (2026): two dates in one title — sanctions on armed groups in the Central African Republic until 31 July 2027, its Panel of Experts until 31 August 2027', i2827);
ok(items('S/RES/2790 (2025)').items[0]?.final === true && items('S/RES/2813 (2026)').items[0]?.final === true && items('S/RES/2806 (2025)').items[0]?.key === 'panel:SOM' && items('S/RES/2806 (2025)').items[0].until === '2026-12-31',
  'a “final extension” (UNIFIL, UNMHA) is expected to end; “degrading the threat posed by Al-Shabaab and extension of the mandate of the Panel…”: the date is the Panel’s');
ok(/“for a period of 12 months”: the title gives no end date/.test(items('S/RES/2834 (2026)').noDate || '') && !items('S/RES/2832 (2026)').items.length && !items('S/RES/2832 (2026)').noDate && /12 months/.test(items('S/RES/2816 (2026)').noDate || ''),
  'a resolution with no date to read says so (EUFOR ALTHEA “for a period of 12 months”); a thematic one (children in armed conflict) sets no deadline');
const appoint = D.unItems('Security Council resolution 2740 (2024) [on appointment of the Prosecutor of the International Residual Mechanism for Criminal Tribunals with effect from 1 July 2024 until 30 June 2026]');
ok(!appoint.items.length && D.unItems('Security Council resolution 2732 (2024) [on extension of the mandate of the UN Assistance Mission for Iraq (UNAMI) until 31 Dec. 2025]').items[0]?.until === '2025-12-31',
  'a term of office (“appointment of the Prosecutor … until 30 June 2026”, S/RES/2740 (2024)) is not a deadline; a mandate is (titles verbatim from the library)', appoint);
const withDates = [...u25.records, ...u26.records].filter((r: any) => r.year === 2026).filter((r: any) => D.unItems(r.title, r.subjects).items.length).length;
ok(withDates === 20, 'of the 26 titles of 2026, 20 carry a date to read; the other six give a period, or are thematic', withDates);
const un = D.unDeadlines([...u25.records, ...u26.records], TODAY);
const unama = un.deadlines.filter((d: any) => d.item === 'un:acr:UNAMA');
ok(unama.length === 3 && unama[0].outcome?.text === 'Renewed until 17 June 2026 by S/RES/2818 (2026)' && unama[1].outcome?.text === 'Renewed until 17 June 2027 by S/RES/2822 (2026)' && unama[1].outcome.at === '2026-06-15' && !unama[2].outcome && unama[2].date === '2027-06-17',
  'UNAMA: 17 March 2026, renewed to 17 June 2026 (S/RES/2818), then to 17 June 2027 (S/RES/2822): each renewal dated by its vote', unama.map((d: any) => [d.date, d.outcome?.text]));
const unisfa = un.deadlines.filter((d: any) => d.item === 'un:acr:UNISFA');
ok(unisfa[0]?.date === '2026-11-15' && unisfa[0].outcome?.text === 'Renewed until 15 November 2027 by S/RES/2838 (2026)' && unisfa[0].outcome.at === '2026-11-13' && unisfa[1]?.date === '2027-11-15' && !unisfa[1].outcome, 'UNISFA: renewed on 13 November, two days before its date');
const unmha = un.deadlines.find((d: any) => d.item === 'un:acr:UNMHA' && d.date === '2026-03-31');
ok(unmha?.expected === 'end' && unmha.outcome?.kind === 'ended' && /S\/RES\/2813 \(2026\) called the extension to 31 March 2026 final/.test(unmha.outcome.text), 'UNMHA, extended a final time to 31 March 2026: “Ended”, as the resolution said it would', unmha?.outcome);
const unmhaCh = D.outcomeChanges('un', un.deadlines).find((c: any) => c.key === 'deadline:ended:un:acr:UNMHA:2026-03-31');
ok(unmhaCh && unmhaCh.importance === D.gradeDeadline(unmha).importance && /\(the end the Council announced\)$/.test(unmhaCh.detail) && !/one higher/.test(unmhaCh.detail),
  'its change is graded as the deadline itself: an end the Council announced is the expected outcome, not a lapse one point higher', unmhaCh && [unmhaCh.importance, unmhaCh.detail]);
ok(un.deadlines.find((d: any) => d.item === 'un:acr:MINURSO' && d.date === '2026-10-31' && !d.outcome) && un.deadlines.find((d: any) => d.item === 'un:acr:UNIFIL' && d.date === '2026-12-31')?.expected === 'end',
  'MINURSO’s 31 October 2026 has no later resolution in the library yet: open (“No new date read yet”); UNIFIL’s 31 December 2026 is expected to end');
ok(un.noDeadline.length === 0, 'none left undated: the eight titles that give “for a period of N months” all have a vote date to count from', un.noDeadline.map((x: any) => x.item));
// "For a period of N months": a computed date, flagged to verify, keyed as an "until" item from that title would be.
const unChain = (item: string) => un.deadlines.filter((d: any) => d.item === item).map((d: any) => [d.date, d.flags.join(), d.computed, d.outcome?.text]);
ok(JSON.stringify(unChain('un:acr:GSF')) === JSON.stringify([['2026-09-30', 'computed', '12 months from the adoption on 30 September 2025', 'Renewed until 31 March 2027 by S/RES/2829 (2026)'], ['2027-03-31', '', undefined, undefined]]),
  'S/RES/2793 (2025), the Gang Suppression Force “for an initial period of 12 months”: computed 30 September 2026, then renewed to 31 March 2027 by S/RES/2829 (2026), its “until” date', unChain('un:acr:GSF'));
const afg = un.deadlines.find((d: any) => d.item === 'un:sanctions:AFG' && !d.outcome);
ok(afg?.date === '2027-02-12' && afg.flags.join() === 'computed' && D.computedNote(afg) === 'To verify: the date is computed (12 months from the adoption on 12 February 2026); the title gives no end date' && afg.act.label === 'S/RES/2816 (2026)',
  'S/RES/2816 (2026), adopted 12 February 2026 “for a period of 12 months”: 12 February 2027, “To verify: the date is computed (12 months from the adoption on 12 February 2026); the title gives no end date”', afg);
ok(JSON.stringify(unChain('un:acr:EUFOR ALTHEA')) === JSON.stringify([['2026-10-31', 'computed', '12 months from the adoption on 31 October 2025', 'Renewed until 31 October 2027 by S/RES/2834 (2026)'], ['2027-10-31', 'computed', '12 months from the end of the previous mandate on 31 October 2026', undefined]]),
  'EUFOR ALTHEA, renewed the day before its computed date: the next 12 months count from the end of the previous mandate', unChain('un:acr:EUFOR ALTHEA'));
const madeUpRes = (id: string, symbol: string, voted: string, inner: string) => ({ id, symbol, number: Number(symbol.slice(6, 10)), year: Number(voted.slice(0, 4)), voted, subjects: [], title: `Security Council resolution ${symbol.slice(6, 10)} (${voted.slice(0, 4)}) [${inner}]` });
const twelve = D.unDeadlines([madeUpRes('9900001', 'S/RES/2901 (2026)', '2026-02-12', 'on extension of the mandate of the Panel of Experts on Mali for a period of twelve months (made up)')], TODAY).deadlines[0];
const freedonia = D.unDeadlines([madeUpRes('9900002', 'S/RES/2902 (2025)', '2025-03-12', 'on extension of the mandate of the UN Mission in Freedonia (UNMIF) until 15 Mar. 2026'), madeUpRes('9900003', 'S/RES/2903 (2026)', '2026-03-10', 'on extension of the mandate of the UN Mission in Freedonia (UNMIF) for a period of 12 months')], TODAY).deadlines;
ok(twelve?.date === '2027-02-12' && twelve.flags.join() === 'computed' && twelve.item === 'un:panel:MLI' && freedonia.length === 2 && freedonia[0].outcome?.text === 'Renewed until 15 March 2027 by S/RES/2903 (2026)' && freedonia[1].date === '2027-03-15' && freedonia[1].computed === '12 months from the end of the previous mandate on 15 March 2026'
  && D.addMonths('2026-01-31', 1) === '2026-02-28' && D.addMonths('2027-08-31', 6) === '2028-02-29' && D.unDeadlines([{ ...madeUpRes('9900004', 'S/RES/2904 (2026)', '2026-02-12', 'on extension of the mandate of the Panel of Experts on Mali for a period of 12 months'), voted: undefined }], TODAY).noDeadline.length === 1,
  'made-up records: “twelve months” from a vote on 12 February 2026 gives 12 February 2027; a renewal voted 10 March 2026 of a mandate ending 15 March 2026 gives 15 March 2027; months count in UTC to the month’s last day; a record with no vote date stays undated', [twelve, freedonia.map((d: any) => [d.date, d.outcome?.text, d.computed])]);

// ───────────────────────── Grading ─────────────────────────
console.log('Grading');
const g = (d: any) => D.gradeDeadline(d);
const euD = (id: number) => s1.deadlines.find((d: any) => d.item === `eu:${id}`);
const before = g(euD(44));
ok(before.importance === 4 && before.importanceWhy.some((w: string) => /Listings not counted/.test(w)), 'before the sanctions lists are read: graded without them, and saying so', before);
D._test.setListings((d: any) => (d.src === 'us' && d.targets[0] === 'country:IRN' ? { n: 9400, what: 'OFAC listings connected to Iran' } : d.src === 'eu' && d.codes?.includes('VEN') ? { n: 69, what: 'entries on the EU consolidated list under VEN' } : d.src === 'eu' && d.codes?.includes('RUS') ? { n: 210, what: 'entries on the EU consolidated list under RUS' } : undefined));
const sect = g(euD(26)), venG = g(euD(44)), irnUs = g(usOpen('us:EO-12170')), rusInt = g(euD(61)), drc = g(euD(11)), hr = g(euD(50));
ok(sect.importance === 6 && /Broad trade, finance and energy measures \(\d+ kinds\): \+2/.test(sect.importanceWhy.join(' | ')) && irnUs.importance === 6 && /9,400 OFAC listings connected to Iran: \+2/.test(irnUs.importanceWhy.join(' | '))
  && venG.importance === 4 && drc.importance === 4 && rusInt.importance === 5 && hr.importance === 5,
  'the stated rule: the Russia sectoral regime (broad measures) and the Iran emergency (thousands of listings) at 6, above small regimes (Venezuela, the DR Congo: 4); thematic regimes +1 for applying worldwide', { sect, venG, irnUs, rusInt, drc, hr });
ok(!venG.importanceWhy.some((w: string) => /Euro area|United States/.test(w)) && !irnUs.importanceWhy.some((w: string) => /United States: largest economy/.test(w)), 'graded by the target, never by the EU or the United States that set the deadline', [venG.importanceWhy, irnUs.importanceWhy]);
D._test.setListings(null);
D._test.setListings(() => ({ n: 5000, what: 'listings (offline stand-in)' }));
const unamaG = g(un.deadlines.find((d: any) => d.item === 'un:acr:UNAMA' && !d.outcome)), carG = g(un.deadlines.find((d: any) => d.item === 'un:sanctions:CAF' && !d.outcome)), panelG = g(un.deadlines.find((d: any) => d.item === 'un:panel:CAF' && !d.outcome));
ok(!unamaG.importanceWhy.some((w: string) => /listings/.test(w)) && carG.importanceWhy.some((w: string) => /^5,000 listings \(offline stand-in\): \+2$/.test(w)) && panelG.importanceWhy.some((w: string) => /listings/.test(w)),
  'a UN mission is graded without listings (nothing is listed under a mission, whatever its country’s entries on the UN list); UN sanctions and their panels with them', [unamaG.importanceWhy, carG.importanceWhy]);
D._test.setListings(null);

// ───────────────────────── The jobs, with nobody looking ─────────────────────────
console.log('\nThe jobs on the scheduler’s clock: no page request involved');
const FR_ORDERS = 'https://www.federalregister.gov/api/v1/documents.json?per_page=100&*';
/** The search by act, whichever acts it names (the request log shows which). */
const FR_PER_ACT = 'https://www.federalregister.gov/api/v1/documents.json?conditions%5Btype%5D%5B%5D=PRESDOCU&conditions%5Bpresidential_document_type%5D%5B%5D=notice&conditions%5Bpublication_date%5D*';
const FR_PROCS = D.frProclamationsUrl(['6867', '7463', '10371']);
serve(D.EU_MAP_URL, JSON.stringify(EU));
serveRecords(); serveCellar();
serve(D.frNoticesUrl('2024-01-01'), JSON.stringify(FR));
serve(D.frDeclarationsUrl('2024-01-01'), JSON.stringify(DECL));
serve(FR_PER_ACT, JSON.stringify(PERACT));
serve(FR_PROCS, JSON.stringify(PROCS));
serve(FR_ORDERS, fx('fr-orders.json'));
serve(D.unUrl(2025), 'Internal Server Error', 500, 'text/plain'); // the library fails at first: retried within 5 minutes
serve(D.unUrl(2026), UN26, 200, 'application/xml');
const T0 = RealDate.parse('2026-12-01T12:00:00Z');
const at = async (ms: number, monoMs?: number) => { setClock(ms); const started = await SC._test.tick(ms, monoMs); await SC._test.idle(); await settle(); return started as string[]; };
const JOBS = ['due-eu', 'due-us', 'due-un', 'deadline-warnings'];
setClock(T0); SC._test.reset(); SC._test.pin(T0); SC._test.setSpacing(0); SC._test.setParallel(20);
D.startDeadlines(); SC._test.only(JOBS); SC.startScheduler();
const firstRun = await at(T0 + 5 * 60_000);
const js = (id: string) => SC.jobStatus(id);
ok(['due-eu', 'due-us', 'due-un'].every((id) => js(id).runs === 1 && js(id).lastReason === 'start') && js('deadline-warnings').runs === 0 && requests.includes(D.EU_MAP_URL) && requests.includes(D.frNoticesUrl('2024-01-01')) && requests.some((u) => u.startsWith(FR_ORDERS.slice(0, -1))), 'within minutes of the start, with nobody looking, the three sources are read', [firstRun, ['due-eu', 'due-us', 'due-un'].map((id) => [id, js(id).runs, js(id).lastReason])]);
ok(changes().length === 0 && D.dueState('eu')?.deadlines.length === 32 && D.dueState('us')?.deadlines.length > 40, 'the first reading of each source is a silent baseline: nothing recorded', changes().map((c: any) => c.key));
ok(js('due-eu').state === 'ok' && js('due-eu').newest === '2026-10-26' && js('due-eu').expectNewestDays === 90 && js('due-eu').everyMs === 86400_000
  && /^55 regimes, 32 with an expiry date; 7 past with no new date read yet; 1 date confirmed in the Official Journal; 1 more than 18 months ahead, to verify; last amendment 2026-10-26; records read at \d\d:\d\d UTC for the own asset-freeze lists of regimes sharing a programme code: 17 \(12 entries\), 35 \(3\), 36 \(1,234\), 56 \(9\); first reading on this database: recorded silently$/.test(js('due-eu').detail),
  'due-eu: daily, its newest date the latest amendment (26 October 2026), and the Data page’s line: the far dates confirmed or to verify, the records read for the regimes sharing a code', js('due-eu'));
ok(/the declarations search \(about 4\.2 KB\)/.test(js('due-us').rhythm) && /the search by act/.test(js('due-us').rhythm) && /proclamation's link once per new proclamation/.test(js('due-us').rhythm)
  && /a regime's own record when it is amended and its programme code is shared \(up to 2\.2 MB\)/.test(js('due-eu').rhythm) && /Cellar once per date more than 18 months ahead/.test(js('due-eu').rhythm)
  && js('due-un').rhythm === 'about 45 Security Council resolutions a year, catalogued within days to weeks; read daily',
  'the Data page’s rhythm names what each job reads: due-us the declarations search, the search by act and the proclamation links; due-eu the regime records and Cellar; due-un as before', [js('due-us').rhythm, js('due-eu').rhythm]);
const usWin = (id: string) => D.deadlineEvents(Date.now()).find((e: any) => e.id === id)?.note || '';
ok(usWin('due:us:EO-13692:2027-03-08').includes('The 90-day window for a continuation notice opens on 8 December 2026') && usWin('due:us:EO-14059:2026-12-15').includes('The 90-day window for a continuation notice opened on 16 September 2026')
  && D.windowText('2026-12-15', '2026-09-16') === 'The 90-day window for a continuation notice opens on 16 September 2026' && !D.deadlineEvents(Date.now()).some((e: any) => /can be published/.test(e.note || '')),
  'a notice can be published at any time; what the Act opens is a window: Venezuela’s (8 March 2027) opens on 8 December 2026, the drug-trade emergency’s (15 December) opened on 16 September (on the day itself it still “opens”)', [usWin('due:us:EO-13692:2027-03-08'), usWin('due:us:EO-14059:2026-12-15')]);
const euAsked = reqLog.filter((x) => /sanctionsmap\.eu\/api\/v1\/regime\/|publications\.europa\.eu/.test(x.url));
const celexAsked = euAsked.filter((x) => x.url.includes('/resource/celex/'));
ok(JSON.stringify(euAsked.filter((x) => x.url.includes('sanctionsmap')).map((x) => x.url.split('/').pop())) === '["17","35","36","56"]' && celexAsked.length === 3 && celexAsked.every((x) => x.redirect === 'manual')
  && !euAsked.some((x) => x.url.startsWith('http://')) && euAsked.findIndex((x) => x.url === DOC_2286.replace('http:', 'https:')) === euAsked.findIndex((x) => x.url === D.celexUrl('32026D2286')) + 1,
  'the first reading also asks the records of the four regimes sharing a code (not 18’s), and Cellar: each act at its celex address without following the redirect, then the same path over https, never http', euAsked.map((x) => [x.url.slice(0, 90), x.redirect]));
ok(js('due-us').state === 'ok' && js('due-us').newest === '2026-11-05' && js('due-us').expectNewestDays === 75 && /^124 continuation notices and 10 declarations since 2024-01-01; 47 emergencies with a coming anniversary \(3 the first anniversary of a declaration\); notices came 1 to 25 days before their anniversary; 7 acts searched for by number \(1 notice tied\); newest notice or declaration 2026-11-05; first reading on this database: recorded silently$/.test(js('due-us').detail),
  'due-us: the notices and the declarations counted, the acts searched for by number, its newest date the latest notice (5 November 2026)', js('due-us').detail);
// What the first reading asked the Federal Register, and what it kept.
const frAsked = requests.filter((u) => u.startsWith('https://www.federalregister.gov/'));
const perActAsked = frAsked.filter((u) => u.startsWith(FR_PER_ACT.slice(0, -1)));
const linksKept = CH.kvGet('due:us:order-links', {} as any);
const usOpenJob = (item: string) => D.dueState('us')?.deadlines.find((d: any) => d.item === item && !d.outcome);
ok(frAsked.includes(D.frDeclarationsUrl('2024-01-01')) && frAsked.includes(FR_PROCS) && perActAsked.length === 1 && perActAsked[0].includes('%22Executive+Order+14157%22') && !perActAsked[0].includes('Proclamation+10886')
  && perActAsked[0].includes('%22Executive+Order+13818%22') && perActAsked[0].includes('%22Executive+Order+14059%22') && perActAsked[0].includes('conditions%5Bpublication_date%5D%5Bgte%5D=2025-10-22&'),
  'the first reading asks the Register for the declarations, once for the proclamations the notices name, and once by act: EO 14157 (not Proclamation 10886) and the acts near their anniversary, from 90 days before the earliest anniversary asked', { perActAsked, procs: frAsked.includes(FR_PROCS) });
ok(usOpenJob('us:EO-14373')?.date === '2027-01-09' && usOpenJob('us:EO-14373').act.url === eo14373Url && linksKept['14373']?.url === eo14373Url && !linksKept['EO-14373'] && linksKept['Proc-10886']?.url === DECL.results.find((r: any) => r.presidential_document_number === '10886').html_url
  && linksKept['Proc-6867']?.url === PROCS.results[3].html_url && !linksKept['6867'] && !linksKept['Proc-9999'] && usOpenJob('us:Proc-6867')?.act.url === PROCS.results[3].html_url && usOpenJob('us:Proc-7463')?.act.url === PROCS.results[2].html_url && !usOpenJob('us:Proc-6867').flags.includes('date-differs')
  && usOpenJob('us:EO-14157')?.date === '2027-01-20',
  'links kept: an executive order under its number (14373, from its declaration), a proclamation under its key (Proc-10886 from its declaration; Proc-6867 from the search, picked by number among those citing it); the job lists EO 14373 and EO 14157 as the functions do', { l14373: linksKept['14373'], p6867: linksKept['Proc-6867'], act: usOpenJob('us:Proc-6867')?.act });
const unFail = js('due-un');
ok(unFail.state === 'failed' && /500 from digitallibrary\.un\.org/.test(unFail.lastError) && unFail.nextKind === 'retry' && RealDate.parse(unFail.nextAt) - RealDate.parse(unFail.lastRunAt) <= 5 * 60_000 + 2000 && D.dueState('un')?.error && !D.dueState('un')?.readAt,
  'the UN library answering 500 with no copy held: the run fails, says why, and is tried again within 5 minutes', unFail);
const w1 = await at(T0 + 7 * 60_000);
ok(js('deadline-warnings').runs === 1 && changes().length === 0 && /^1 deadline within seven days; 2 sources seeded silently; waiting for the first reading of UN Digital Library$/.test(js('deadline-warnings').detail),
  'the warnings: the EU human-rights regime (8 December) is already within seven days at the first run: seeded silently, not announced; the UN not read yet, so not seeded', js('deadline-warnings').detail);
serve(D.unUrl(2025), UN25, 200, 'application/xml');
const retried = await at(RealDate.parse(unFail.nextAt) + 1000);
ok(js('due-un').runs === 2 && js('due-un').state === 'ok' && js('due-un').lastReason === 'retry' && js('due-un').newest === '2026-11-13' && /not in the library yet: S\/RES\/2830 \(2026\)/.test(js('due-un').detail) && changes().length === 0,
  'the retry reads it: newest vote 13 November 2026; S/RES/2830 named as not in the library yet; silent (a first reading)', js('due-un').detail);
const afgEv = D.deadlineEvents(Date.now()).find((e: any) => e.id === 'due:un:sanctions:AFG:2027-02-12');
ok(/; 0 left undated;/.test(js('due-un').detail) && /mandates and measures with a coming date, 3 of them computed from a period of months, to verify;/.test(js('due-un').detail)
  && afgEv?.basis === 'to-verify' && /^To verify: the date is computed \(12 months from the adoption on 12 February 2026\); the title gives no end date/.test(afgEv.note) && afgEv.deadline?.computed === '12 months from the adoption on 12 February 2026',
  'due-un says how many dates are computed and that none is left undated; the calendar gives a computed date “to verify”, with the note', [js('due-un').detail, afgEv?.basis, afgEv?.note]);
await at(T0 + 67 * 60_000);
ok(/3 sources seeded silently|1 source seeded silently/.test(js('deadline-warnings').detail) && changes().length === 0, 'an hour later the warnings seed the UN too, silently', js('deadline-warnings').detail);
const reqBefore = requests.length;

// Four days later: a deadline enters its last seven days.
await at(RealDate.parse('2026-12-05T00:30:00Z'));
const warn = change('deadline:warn:eu:11:2026-12-12');
ok(warn && warn.title === 'Seven days to go: EU sanctions: Restrictive measures in view of the situation in the Democratic Republic of the Congo — applies until 12 December 2026 unless renewed' && warn.importance === 4 && JSON.stringify(warn.entityIds.sort()) === '["country:COD","igo:eu"]'
  && warn.grp === 'deadline-warn:eu:11:2026-12-12' && warn.at === '2026-12-12' && warn.sourceId === 'eu-sanctions-map' && warn.url?.startsWith('http://data.europa.eu/eli/dec/') && !/Found after/.test(warn.detail || '') && /Expected: renewal/.test(warn.detail),
  'seven days before the DR Congo regime’s 12 December: one warning, with the regime and date in its key, about the DR Congo and the EU, graded, linking the Council Decision', warn);
ok(changes().length === 1 && requests.length > reqBefore, 'nothing else is announced (the human-rights regime was in the baseline); the daily readings ran meanwhile', changes().map((c: any) => c.key));
await at(RealDate.parse('2026-12-05T01:31:00Z'));
ok(changes().length === 1, 'the next hour: the same warning is not recorded again');

// 10 December: the Council renewed the DR Congo regime the day before (synthetic: a new expiry and amendment date).
serve(D.EU_MAP_URL, JSON.stringify(euWith({ 11: { expiration: brusselsMidnight('2027-12-12'), amendment: brusselsMidnight('2026-12-09') } })));
await at(RealDate.parse('2026-12-10T13:00:00Z'));
const ren = change('deadline:renewed:eu:11:2026-12-12:2027-12-12');
ok(ren && ren.title === 'Renewed until 12 December 2027: EU sanctions — Restrictive measures in view of the situation in the Democratic Republic of the Congo' && ren.at === '2026-12-09' && ren.importance === 3 && ren.grp === 'deadline-outcome:eu:11:2026-12-12' && !/Found after/.test(ren.detail || ''),
  'the renewal read the next day: “Renewed until 12 December 2027”, dated 9 December by the source, one point lower (the usual outcome)', ren);
ok(js('due-eu').lastNewAt && /1 change recorded/.test(js('due-eu').detail), 'the Data page shows it as the source’s last new information', js('due-eu').detail);
ok(change('deadline:warn:us:EO-14059:2026-12-15') && !changes().some((c: any) => /^deadline:new:/.test(c.key)), 'the global drug-trade emergency (15 December) enters its seven days: warned; nothing announced as new');
const evs = D.deadlineEvents(Date.now());
const drcOld = evs.find((e: any) => e.id === 'due:eu:11:2026-12-12'), drcNew = evs.find((e: any) => e.id === 'due:eu:11:2027-12-12'), hrEv = evs.find((e: any) => e.id === 'due:eu:50:2026-12-08');
ok(drcOld?.kind === 'deadline' && drcOld.status === 'released' && drcOld.result?.headline === 'Renewed until 12 December 2027' && /Dated 9 December 2026 by the EU Sanctions Map/.test(drcOld.result.readNote) && drcOld.result.sourceId === 'eu-sanctions-map'
  && drcNew?.status === 'scheduled' && !drcNew.result && drcNew.deadline?.expected === 'renewal' && !/Expected/.test(drcNew.note || '') && drcNew.allDay && drcNew.start === '2027-12-12',
  'in the calendar: the old date shows its outcome; the new one is expected to be renewed (the result column says so, not the note again)', [drcOld?.result, drcNew?.note]);
ok(hrEv?.status === 'result-pending' && !hrEv.result && hrEv.basis === 'official-live' && /^EU Sanctions Map \(read 2026-12-10\)\. An EU sanctions regime applies until/.test(hrEv.basisNote),
  'the human-rights regime’s 8 December passed with the same date on the Map: “result pending”, no outcome invented', hrEv);
const far36 = evs.find((e: any) => e.id === 'due:eu:36:2029-09-22');
ok(far36?.basis === 'to-verify' && /More than 18 months ahead when read: check the date against the Council decision/.test(far36.note) && JSON.stringify(far36.placeIds) === '["country:UKR","igo:eu"]', 'the 2029 date: “to verify”, with the reason');

// 11 December: the Map fails (500), then answers with nothing: the last good copy stays, labelled, tried again within 5 minutes.
serve(D.EU_MAP_URL, 'Server error', 500, 'text/html');
await at(RealDate.parse('2026-12-11T13:01:00Z'));
const st = js('due-eu'); const euState = D.dueState('eu');
ok(st.state === 'stale copy' && st.nextKind === 'retry' && RealDate.parse(st.nextAt) - RealDate.parse(st.lastRunAt) <= 5 * 60_000 + 2000 && euState.stale && euState.fetchedAt.startsWith('2026-12-10') && euState.deadlines.length === 33 && /older copy of 2026-12-10 \(500 from www\.sanctionsmap\.eu/.test(st.detail) && /^500 from www\.sanctionsmap\.eu/.test(euState.error || ''),
  'the Map failing: the run is not fresh, the deadlines stay as last read (33, the renewal included), the Data page and the DUE view say why, and it is tried again within 5 minutes', { state: st.state, nextAt: st.nextAt, fetchedAt: euState.fetchedAt, detail: st.detail, error: euState.error });
ok(/^EU Sanctions Map \(as read on 2026-12-10: the source could not be read since\)/.test(D.deadlineEvents(Date.now()).find((e: any) => e.id === 'due:eu:44:2027-01-10')?.basisNote || '') && D.euRegimesView(Date.now()).stale === true,
  'the calendar and the sanctions sections label the copy with its date', D.deadlineEvents(Date.now()).find((e: any) => e.id === 'due:eu:44:2027-01-10')?.basisNote);
serve(D.EU_MAP_URL, JSON.stringify({ data: [], meta: { version: '1' } }));
await at(RealDate.parse(st.nextAt) + 1000);
const st2 = js('due-eu');
ok(st2.state === 'stale copy' && st2.lastReason === 'retry' && D.dueState('eu').deadlines.length === 33 && st2.nextKind === 'retry' && RealDate.parse(st2.nextAt) - RealDate.parse(st2.lastRunAt) <= 15 * 60_000 + 2000,
  'an empty answer is a failure too, not a reading: the copy stays, and the next try comes 15 minutes later', st2);
// A short answer (12 regimes, all with a date): partial, so not a reading either; nothing is taken as removed.
serve(D.EU_MAP_URL, JSON.stringify({ ...EU, data: EU.data.filter((r: any) => r.expiration).slice(0, 12) }));
await at(RealDate.parse(st2.nextAt) + 1000);
const st3 = js('due-eu');
ok(st3.state === 'stale copy' && /older copy of 2026-12-10 \(EU Sanctions Map regimes: only 12 rows, fewer than the 30 expected; the last good copy stays in use\)$/.test(st3.detail) && D.dueState('eu').deadlines.length === 33 && !D.dueState('eu').missing?.['eu:1'] && st3.nextKind === 'retry' && RealDate.parse(st3.nextAt) - RealDate.parse(st3.lastRunAt) <= 45 * 60_000 + 2000,
  'a short answer (12 regimes of 55) is refused like an empty one: the last good copy stays, no regime is counted as missing, and the next try comes 45 minutes later', st3);
serve(D.EU_MAP_URL, JSON.stringify(euWith({ 11: { expiration: brusselsMidnight('2027-12-12'), amendment: brusselsMidnight('2026-12-09') } })));
await at(RealDate.parse(st3.nextAt) + 1000);
ok(js('due-eu').state === 'ok' && !D.dueState('eu').stale && !D.dueState('eu').error && changes('key LIKE ?', 'deadline:renewed:%').length === 1, 'the Map answering again: fresh, the error cleared, and nothing recorded twice');

// Two weeks off (11 to 26 December): what happened meanwhile is recorded once, marked late, within the cap.
const offFrom = Date.now();
SC._test.reset({ keepKv: true }); D._test.reset();
// Meanwhile (synthetic): the Council renews Venezuela's regime on 15 December; the President continues the
// global drug-trade emergency (notice of 10 December, published 12 December) and, for the first time, an
// emergency declared a year before (a made-up Executive Order 14400 on Haiti); the Security Council renews
// MONUSCO on 18 December.
const venEdit = { 44: { expiration: brusselsMidnight('2027-07-10'), amendment: brusselsMidnight('2026-12-15') }, 11: { expiration: brusselsMidnight('2027-12-12'), amendment: brusselsMidnight('2026-12-09') } };
serve(D.EU_MAP_URL, JSON.stringify(euWith(venEdit)));
const drugs = FR.results.find((r: any) => r.document_number && /Global Illicit Drug Trade/.test(r.title));
const firstNotice = { document_number: '2026-99902', title: 'Continuation of the National Emergency With Respect to the Situation in Haiti', publication_date: '2026-12-16', signing_date: '2026-12-14', html_url: 'https://www.federalregister.gov/documents/2026/12/16/2026-99902/continuation-of-the-national-emergency-with-respect-to-the-situation-in-haiti',
  excerpts: 'Notice of December 14, 2026 <span class="match">Continuation of the National Emergency</span> With Respect to the Situation in Haiti On December 20, 2025, by Executive Order 14400, the President declared a national emergency with respect to the situation in Haiti.' };
serve(D.frNoticesUrl('2024-01-01'), JSON.stringify(frWith(firstNotice, { ...drugs, document_number: '2026-99901', publication_date: '2026-12-12', signing_date: '2026-12-10', html_url: 'https://www.federalregister.gov/documents/2026/12/12/2026-99901/continuation-of-the-national-emergency-with-respect-to-the-global-illicit-drug-trade', excerpts: String(drugs.excerpts).replace(/December \d+, 2025/, 'December 10, 2026') })));
serve(D.unUrl(2026), unWith(UN26, { id: '4199901', symbol: 'S/RES/2839 (2026)', voted: '2026-12-18', subject: 'DEMOCRATIC REPUBLIC OF THE CONGO SITUATION', title: 'Security Council resolution 2839 (2026) [on extension of the mandate of the UN Organization Stabilization Mission in the Democratic Republic of the Congo (MONUSCO) until 20 Dec. 2027]' }), 200, 'application/xml');
const BACK = RealDate.parse('2026-12-26T09:00:00Z');
setClock(BACK); SC._test.pin(BACK); SC._test.setSpacing(0); SC._test.setParallel(20);
D.startDeadlines(); SC._test.only(JOBS); SC.startScheduler();
const gap = SC.gaps()[0];
ok(gap?.kind === 'not running' && gap.minutes > 14 * 24 * 60 && gap.due.length === 4, 'the start finds the gap: not running for two weeks, four jobs to catch up', gap);
const caught = await at(BACK + 7 * 60_000);
const late = ['deadline:renewed:eu:44:2027-01-10:2027-07-10', 'deadline:renewed:us:EO-14059:2026-12-15:2027-12-15', 'deadline:renewed:un:acr:MONUSCO:2026-12-20:2027-12-20'].map(change);
ok(['due-eu', 'due-us', 'due-un', 'deadline-warnings'].every((id) => js(id).lastReason === 'catch-up') && late.every((c: any) => c && /Found after the terminal was not running, since 2026-12-11/.test(c.detail)) && late[0].importance === 2 && late[0].at === '2026-12-15' && late[1].at === '2026-12-12' && late[2].at === '2026-12-18'
  && late[0].sourceId === 'eu-sanctions-map' && late[1].sourceId === 'federal-register-emergencies' && late[2].sourceId === 'un-digital-library' && late[1].url === 'https://www.federalregister.gov/documents/2026/12/12/2026-99901/continuation-of-the-national-emergency-with-respect-to-the-global-illicit-drug-trade'
  && late[0].title === 'Renewed until 10 July 2027: EU sanctions — Restrictive measures in view of the situation in Venezuela' && late[1].title === 'Continued until 15 December 2027: US — National emergency with respect to the Global Illicit Drug Trade (Executive Order 14059 of 15 December 2021)' && late[2].title === 'Renewed until 20 December 2027: UN Security Council — The mandate of the UN Organization Stabilization Mission in the Democratic Republic of the Congo (MONUSCO)',
  'the three renewals made while the terminal was off, read by the catch-up runs: each recorded once, dated by its source, marked late and one point lower', [caught, late.map((c: any) => c && [c.key, c.importance, c.at, c.title, c.detail])]);
const haiti = changes('key LIKE ?', '%us:EO-14400%').map((c: any) => c.key);
ok(JSON.stringify(haiti) === '["deadline:renewed:us:EO-14400:2026-12-20:2027-12-20"]' && /Found after/.test(change(haiti[0])?.detail || '') && JSON.stringify(change(haiti[0])?.entityIds.sort()) === '["country:HTI","country:USA"]',
  'an emergency read for the first time (its first continuation notice): one change, “continued until 20 December 2027”, not a second one announcing it as new', haiti);
const lateWarn = changes('key LIKE ?', 'deadline:warn:%').filter((c: any) => c.created_at >= new RealDate(offFrom).toISOString()).map((c: any) => c.key).sort();
ok(JSON.stringify(lateWarn) === JSON.stringify(['deadline:warn:un:acr:AUSSOM:2026-12-31', 'deadline:warn:un:acr:UNDOF:2026-12-31', 'deadline:warn:un:acr:UNIFIL:2026-12-31', 'deadline:warn:un:panel:SOM:2026-12-31']) && lateWarn.every((k: string) => /Found after the terminal was not running/.test(change(k)?.detail || '')),
  'deadlines that entered their seven days while it was off and are still ahead (four UN dates on 31 December): warned, marked late; none for dates that have passed', lateWarn);
const nAfter = changes().length;
await at(BACK + 25 * 3600_000);
ok(changes().length === nAfter, 'the next day’s readings record nothing more: caught up exactly once', changes().length - nAfter);
// A night's sleep between two readings made on time delays nothing: what the next reading finds is not late.
// Synthetic: the Council renews Guatemala's regime (59) to 13 January 2028 (amendment of 14 December), read on 28 December.
const mapNow = { ...venEdit, 59: { expiration: brusselsMidnight('2028-01-13'), amendment: brusselsMidnight('2026-12-14') } };
await at(RealDate.parse('2026-12-27T22:00:00Z'));
serve(D.EU_MAP_URL, JSON.stringify(euWith(mapNow)));
await at(RealDate.parse('2026-12-28T07:00:00Z'), SC._test.mono() + 60_000); // asleep from 22:00 to 07:00: the wall clock jumps, the monotonic one does not
const slept = SC.gaps()[0];
await at(RealDate.parse('2026-12-28T10:30:00Z')); // the daily reading, due at 10:00
const gua = change('deadline:renewed:eu:59:2027-01-13:2028-01-13');
const guaDue = D.dueState('eu').deadlines.find((d: any) => d.item === 'eu:59' && d.date === '2027-01-13');
ok(slept?.kind === 'asleep' && slept.minutes === 540 && js('due-eu').lastReason === 'regular' && gua && !/Found after/.test(gua.detail || '') && gua.importance === D.gradeDeadline(guaDue).importance - 1 && gua.at === '2026-12-14',
  'asleep overnight (22:00 to 07:00) before the daily reading at 10:00, made on time: the renewal it finds is not marked late, nor graded down for it', [slept, gua && [gua.importance, gua.detail]]);
// Tunisia's regime (33) missing from one reading, then a restart within the day: the copy served again is not a second reading.
serve(D.EU_MAP_URL, JSON.stringify(euWith(mapNow, [33])));
await at(RealDate.parse('2026-12-29T10:40:00Z'));
const miss1 = D.dueState('eu').missing?.['eu:33'];
SC._test.reset({ keepKv: true }); D._test.reset();
const RESTART = RealDate.parse('2026-12-29T11:30:00Z');
setClock(RESTART); SC._test.pin(RESTART); SC._test.setSpacing(0); SC._test.setParallel(20);
D.startDeadlines(); SC._test.only(JOBS); SC.startScheduler();
await at(RESTART + 7 * 60_000);
ok(miss1 === 1 && js('due-eu').lastReason === 'start' && js('due-eu').state === 'ok' && D.dueState('eu').missing?.['eu:33'] === 1 && !D.dueState('eu').deadlines.some((d: any) => d.item === 'eu:33' && d.outcome) && !changes('key LIKE ?', 'deadline:removed:eu:33:%').length,
  'a regime missing from one reading, then a restart within the day: the copy read again is the same reading, so it is still absent once, not “no longer on the Map”', { miss1, after: D.dueState('eu').missing });
serve(D.EU_MAP_URL, JSON.stringify(euWith(mapNow)));
await at(RealDate.parse('2026-12-30T11:45:00Z'));
ok(D.dueState('eu').missing?.['eu:33'] === undefined && !changes('key LIKE ?', 'deadline:removed:%33%').length, 'back in the next day’s reading: counted afresh, nothing recorded');
// A reading with more than 20 new outcomes: 20 one by one, the rest in one summary.
const many = Array.from({ length: 25 }, (_, i) => ({ key: `deadline:test:${i}`, kind: 'deadline', entityIds: ['igo:un'], title: `Test outcome ${i}`, sourceId: 'un-digital-library', quality: 'official', importance: 4, at: '2026-12-20' }));
const base = D.postNew('test-cap', many.slice(0, 2), { summary: () => { throw new Error('no summary on a baseline'); } });
const capped = D.postNew('test-cap', many, { lateSince: offFrom, summary: (rest: any[]) => ({ key: `deadline:test:summary:${rest.length}`, kind: 'deadline', entityIds: ['igo:un'], title: `${rest.length} more`, sourceId: 'un-digital-library', quality: 'official', importance: 4, at: '2026-12-20' }) });
ok(base.baseline && capped.recorded === 21 && change('deadline:test:summary:3') && !change('deadline:test:22') && /Found after the terminal was not running/.test(change('deadline:test:5')?.detail || '') && D.postNew('test-cap', many, { summary: () => ({}) as any }).recorded === 0,
  'more than 20 new in one reading: 20 recorded one by one (marked late after a gap), the other 3 in one summary; nothing twice', capped);
ok(/^Found after the terminal was not running, since /.test(change('deadline:test:summary:3')?.detail || '') && change('deadline:test:summary:3')?.importance === 4, 'the summary of a late reading is marked late too, and keeps its importance', change('deadline:test:summary:3'));
// Inside a job's run, lateChange asks the scheduler why the reading is late (server/runScope.ts): each change and
// the summary say it in the same words. Here the run judges “asleep”, then “unread” with the longest sentence.
const RS = await imp('server/runScope.ts');
const runWhy = (why: any) => ({ id: 'due-us', everyMs: 86400_000, startedAt: Date.now(), why: () => why, queued: new Map(), inFlight: 0 });
const many2 = many.map((c: any) => ({ ...c, key: c.key.replace('deadline:test:', 'deadline:test2:') }));
D.postNew('test-cap2', many2.slice(0, 1), { summary: () => { throw new Error('no summary on a baseline'); } });
RS.inRun(runWhy({ why: 'asleep', offMs: 9 * 3600_000 }), () => D.postNew('test-cap2', many2, { lateSince: offFrom, summary: (rest: any[]) => ({ key: `deadline:test2:summary:${rest.length}`, kind: 'deadline', entityIds: ['igo:un'], title: `${rest.length} more`, detail: 'The DUE view lists each.', sourceId: 'un-digital-library', quality: 'official', importance: 4, at: '2026-12-20' }) }));
const slept2 = change('deadline:test2:summary:4');
ok(/^Found after the computer was asleep, since /.test(change('deadline:test2:5')?.detail || '') && /^The DUE view lists each\. Found after the computer was asleep, since /.test(slept2?.detail || '') && slept2?.importance === 4 && change('deadline:test2:5')?.importance === 3,
  'in a run after the computer slept: each change and the summary say “Found after the computer was asleep”, never “not running”', [change('deadline:test2:5')?.detail, slept2?.detail]);
const longTitle = 'Continued until 15 December 2027: US — National emergency with respect to the Global Illicit Drug Trade (Executive Order 14059 of 15 December 2021)';
const many3 = Array.from({ length: 30 }, (_, i) => ({ ...many[0], key: `deadline:test3:${i}`, title: `${longTitle} (${i})` }));
D.postNew('test-cap3', many3.slice(0, 1), { summary: () => { throw new Error('no summary on a baseline'); } });
RS.inRun(runWhy({ why: 'unread', offMs: 4 * 3600_000 }), () => D.postNew('test-cap3', many3, { lateSince: offFrom, summary: D._test.summaryOf('us', 'deadline changes') }));
const unread3 = change('deadline:summary:us:deadline changes:deadline:test3:21:9');
ok(unread3?.title === '9 more deadline changes from the Federal Register in one reading' && /…\. The DUE view lists each\. Found late: its source could not be read since [^.]+ \(the terminal was also not running for 4 hours of that time\)\.$/.test(unread3?.detail || '') && (unread3?.detail.match(/Found/g) || []).length === 1 && unread3.importance === 4,
  'the module’s own summary after hours of failed reads: its eight long titles are cut so the whole late sentence fits (said once, not also by the summary)', unread3 && [unread3.title, unread3.detail.length, unread3.detail.slice(-220)]);
// The UN window moves each January: a date read earlier stays, though its resolution is no longer among the two years read.
serve(D.unUrl(2027), '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Search-Engine-Total-Number-Of-Results: 0 -->\n<collection xmlns="http://www.loc.gov/MARC21/slim">\n</collection>', 200, 'application/xml');
await CACHE._test.forget('due:un-res:2026'); fs.rmSync(cacheFile('due:un-res:2026'), { force: true });
const jan = RealDate.parse('2027-01-04T10:00:00Z'); setClock(jan);
await D.runUn({ reason: 'manual', now: jan, gapMs: 0, maxAgeSec: 60, lastSuccessAt: jan - 86400_000 });
const unS = D.dueState('un');
ok(unS.deadlines.find((d: any) => d.item === 'un:acr:CTED' && d.date === '2029-01-05' && !d.outcome) && requests.includes(D.unUrl(2027)) && !unS.deadlines.some((d: any) => !d.outcome && d.date < '2026-01-04'),
  'January 2027: 2026 and 2027 are read; CTED’s 5 January 2029, set in December 2025, stays as read; open dates more than a year past are no longer listed', unS.deadlines.filter((d: any) => d.item === 'un:acr:CTED'));
// Later that month the Council renews CTED (synthetic: S/RES/2899 (2027), to 31 December 2030): its resolution of 2025 is no
// longer among the years read, so the renewal is told by the date it replaces, carried from the earlier reading.
serve(D.unUrl(2027), unWith('<?xml version="1.0" encoding="UTF-8"?>\n<!-- Search-Engine-Total-Number-Of-Results: 0 -->\n<collection xmlns="http://www.loc.gov/MARC21/slim">\n</collection>', { id: '4199902', symbol: 'S/RES/2899 (2027)', voted: '2027-01-20', subject: 'TERRORISM',
  title: 'Security Council resolution 2899 (2027) [on extension of the mandate of the Counter-Terrorism Committee Executive Directorate (CTED) as special political mission under the policy guidance of the Counter-Terrorism Committee (CTC) until 31 Dec. 2030]' }), 200, 'application/xml');
await CACHE._test.forget('due:un-res:2027'); fs.rmSync(cacheFile('due:un-res:2027'), { force: true });
const jan2 = RealDate.parse('2027-01-22T10:00:00Z'); setClock(jan2);
await D.runUn({ reason: 'manual', now: jan2, gapMs: 0, maxAgeSec: 60, lastSuccessAt: jan });
const cted = D.dueState('un').deadlines.filter((d: any) => d.item === 'un:acr:CTED');
const ctedCh = change('deadline:renewed:un:acr:CTED:2029-01-05:2030-12-31');
ok(cted.length === 2 && cted[0].date === '2029-01-05' && cted[0].outcome?.text === 'Renewed until 31 December 2030 by S/RES/2899 (2027)' && cted[0].outcome.at === '2027-01-20' && !cted[1].outcome && cted[1].date === '2030-12-31'
  && ctedCh && ctedCh.at === '2027-01-20' && ctedCh.sourceId === 'un-digital-library' && /^Renewed until 31 December 2030: UN Security Council — /.test(ctedCh.title),
  'a mandate set for longer, renewed after its resolution left the years read: “Renewed until 31 December 2030 by S/RES/2899 (2027)”, recorded once, dated by the vote, not dropped unannounced', cted.map((d: any) => [d.date, d.outcome?.text]));
await D.runUn({ reason: 'manual', now: jan2 + 86400_000, gapMs: 0, maxAgeSec: 60, lastSuccessAt: jan2 });
ok(D.dueState('un').deadlines.filter((d: any) => d.item === 'un:acr:CTED').length === 2 && changes('key LIKE ?', 'deadline:%CTED%').length === 1, 'the next day: kept with its outcome, nothing recorded twice');
// The library then corrects that title to 1 January 2031: the same resolution read with another date is a correction of the catalogue, not a renewal.
serve(D.unUrl(2027), unWith('<?xml version="1.0" encoding="UTF-8"?>\n<!-- Search-Engine-Total-Number-Of-Results: 0 -->\n<collection xmlns="http://www.loc.gov/MARC21/slim">\n</collection>', { id: '4199902', symbol: 'S/RES/2899 (2027)', voted: '2027-01-20', subject: 'TERRORISM',
  title: 'Security Council resolution 2899 (2027) [on extension of the mandate of the Counter-Terrorism Committee Executive Directorate (CTED) as special political mission under the policy guidance of the Counter-Terrorism Committee (CTC) until 1 Jan. 2031]' }), 200, 'application/xml');
await CACHE._test.forget('due:un-res:2027'); fs.rmSync(cacheFile('due:un-res:2027'), { force: true });
await D.runUn({ reason: 'manual', now: jan2 + 2 * 86400_000, gapMs: 0, maxAgeSec: 60, lastSuccessAt: jan2 + 86400_000 });
const cted2 = D.dueState('un').deadlines.filter((d: any) => d.item === 'un:acr:CTED');
ok(cted2.some((d: any) => d.date === '2031-01-01' && !d.outcome) && !cted2.some((d: any) => d.date === '2030-12-31') && changes('key LIKE ?', 'deadline:%CTED%').length === 1,
  'a date the library corrects in the same resolution’s title is taken as corrected: no “renewed” for it', cted2.map((d: any) => [d.date, d.outcome?.text]));

// A source that answers but has stopped updating: frozen.
SC._test.reset({ keepKv: true }); D._test.reset();
const frozenAt = RealDate.parse('2027-03-15T10:00:00Z'); setClock(frozenAt); SC._test.pin(frozenAt);
D.startDeadlines(); SC._test.only(['due-eu']); SC.startScheduler();
await at(frozenAt + 3 * 60_000);
ok(js('due-eu').state === 'frozen' && js('due-eu').newest === '2026-12-15', 'mid-March 2027 with no amendment since 15 December: the Map still answers but is flagged frozen (90 days)', js('due-eu'));
await at(frozenAt + 2 * 3600_000);
ok(CH.recentChanges({ kinds: ['source'], limit: 50 }).some((c: any) => /^Data source frozen: Policy deadlines: EU sanctions regimes/.test(c.title)), 'and the feed says so once (kind “source”, which the default inbox rule hears)');
SC._test.reset({ keepKv: true });

// ───────────────────────── Alerts ─────────────────────────
console.log('\nAlert rules');
ok(CH.CHANGE_KINDS.deadline?.label === 'Policy deadlines', 'the kind is registered: alert rules, the inbox and the feed name it');
let ruleN = 0; // each rule its own id (the engine keeps what a rule watches for a minute, by id)
const rule = (config: any) => ({ id: `r-deadline-${++ruleN}`, userId: 'u1', name: 'test', enabled: true, createdAt: '', updatedAt: '', config });
D._test.setListings(null);
const july = RealDate.parse('2027-07-25T01:00:00Z'); setClock(july);
const r7 = D.runWarnings({ now: july, lastSuccessAt: july - 3600_000 });
const sectW = change('deadline:warn:eu:26:2027-07-31');
ok(r7.recorded >= 1 && sectW && sectW.importance === 6 && JSON.stringify(sectW.entityIds.sort()) === '["country:RUS","igo:eu"]', 'the Russia sectoral regime’s 31 July 2027: a warning at 6', sectW && [sectW.importance, sectW.entityIds]);
const kindsOnly = rule({ kinds: ['deadline'], anyOfKinds: true });
ok(A.matches(kindsOnly, sectW) && !A.matches(kindsOnly, warn) && A.matches(rule({ kinds: ['deadline'], anyOfKinds: true, minImportance: 1 }), warn),
  'a rule for every policy deadline (default minimum 5) hears the Russia warning, not the DR Congo one (4); with minimum 1 it hears both');
ok(A.matches(rule({ entities: ['country:RUS'] }), sectW) && A.matches(rule({ entities: ['igo:eu'] }), sectW) && !A.matches(rule({ entities: ['country:FRA'] }), sectW) && !A.matches(rule({ entities: ['country:RUS'], kinds: ['news'] }), sectW),
  'a reader following Russia, or the EU, hears it; one following France does not, nor a rule for news only');
ok(A.matches(rule({ places: ['country:BEL'], inside: true }), sectW) && A.matches(rule({ places: ['country:USA'], inside: true, minImportance: 1 }), change('deadline:warn:un:acr:UNDOF:2026-12-31')) && !A.matches(rule({ places: ['country:FRA'], inside: true, minImportance: 1 }), sectW),
  'decided: “anything in Belgium” hears EU deadlines and “anything in the USA” UN ones, through the organisation’s seat, as such rules already hear the EU’s summits');
const lateSect = CH.lateChange(sectW, july - 3 * 86400_000);
ok(lateSect.importance === 5 && A.matches(kindsOnly, lateSect) && !A.matches(kindsOnly, CH.lateChange({ ...sectW, importance: 5 }, july - 86400_000)), 'found late, one point lower: a 6 still reaches a default rule, a 5 does not');
const outcome = change('deadline:renewed:eu:11:2026-12-12:2027-12-12');
ok(warn.key !== outcome.key && warn.grp !== outcome.grp, 'the warning and the outcome of one deadline have their own keys and groups (feed views keep one row per group)');

// ───────────────────────── The calendar ─────────────────────────
console.log('\nThe calendar: its own window, its own places');
setClock('2026-12-11T06:00:00Z');
// Right after a start, before the calendar's first build (about a minute): the stored deadlines are listed all the same.
const unbuilt = EC.calendarFor({ kinds: ['deadline'] }).map((e: any) => e.id).sort();
ok(EC.calendarStatus() === null && EC._test.calendar().length === 0 && unbuilt.length >= 30 && JSON.stringify(unbuilt) === JSON.stringify(D.deadlineEvents(Date.now()).map((e: any) => e.id).sort()) && unbuilt.includes('due:eu:44:2027-01-10'),
  'before the first build since the start, the DUE view lists the stored deadlines', unbuilt.length);
EC._test.setCalendar(D.deadlineEvents(Date.now()));
const cal = (o: any) => EC.calendarFor({ kinds: ['deadline'], ...o }).map((e: any) => e.id);
ok(cal({}).includes('due:eu:46:2031-10-30') && cal({}).includes('due:eu:36:2029-09-22'), 'deadlines run to the furthest date read (2031), not the calendar’s 120 days');
ok(JSON.stringify(cal({ place: 'country:VEN' }).sort()) === JSON.stringify(['due:eu:44:2027-01-10', 'due:eu:44:2027-07-10', 'due:us:EO-13692:2027-03-08', 'due:us:EO-14373:2027-01-09'].sort()), 'Venezuela’s: the EU regime (the renewed date and the new one) and the two US emergencies (EO 14373 read from its declaration)', cal({ place: 'country:VEN' }));
ok(cal({ place: 'country:DEU' }).length === 0 && cal({ place: 'igo:eu' }).length >= 30 && cal({ place: 'igo:eu' }).every((id: string) => id.startsWith('due:eu:')), 'Germany’s calendar (a euro member, which sees the EU’s events) has none of the EU’s deadlines; the EU’s has them all');
ok(cal({ place: 'country:IRN' }).filter((id: string) => /2027/.test(id)).length >= 4, 'Iran’s: two US emergencies and the EU’s regimes on it', cal({ place: 'country:IRN' }));
ok(EC.calendarSourceIds().includes('eu-sanctions-map') && EC.calendarSourceIds().includes('un-digital-library') && EC.calendarSourceIds().includes('federal-register-emergencies'), 'the calendar names the three sources for the data audit');
// The build adds them, and the 24-hour reminders leave them to the seven-day warning.
const unmatchedByJobs = [...unmatched];
D._test.setListings((d: any) => (d.item === 'eu:11' ? { n: 2400, what: 'entries' } : d.src === 'eu' && d.codes?.includes('COD') ? { n: 2400, what: 'entries on the EU consolidated list under COD' } : undefined));
setClock('2027-12-01T06:00:00Z'); await EC.buildCalendar();
setClock('2027-12-11T06:00:00Z'); await EC.buildCalendar();
const built = EC._test.calendar().find((e: any) => e.id === 'due:eu:11:2027-12-12');
ok(built?.kind === 'deadline' && built.importance >= 6 && !CH.getChange('upcoming:due:eu:11:2027-12-12'), 'the build lists the deadlines; one graded 6 within 24 hours gets no “within 24 h” reminder (the seven-day warning is its alert)', built && [built.importance, built.start]);
D._test.setListings(null);

// ───────────────────────── For the pages ─────────────────────────
console.log('\nWhat the pages get');
setClock('2026-12-11T06:00:00Z');
const view = D.euRegimesView(Date.now());
const vv = (id: number) => view.regimes.find((r: any) => r.id === id);
ok(view.sourceId === 'eu-sanctions-map' && /only the Official Journal of the European Union contains the legally binding acts/.test(view.disclaimer) && vv(44).appliesUntil === '2027-07-10' && vv(1).noExpiry === 'No EU expiry date: set by the UN' && vv(36).toVerify && vv(46).toVerify === false && vv(51).passed && vv(51).pending === 'No new date read yet',
  'the sanctions sections get each regime: until when, or why there is no date, the flag, the measures and the Map’s own disclaimer', [vv(44), vv(1)?.noExpiry]);
const status = D.deadlinesStatus(undefined, Date.now());
ok(status.sources.length === 3 && status.sources.every((s: any) => s.readAt && s.sourceId && s.rule) && status.places.some((p: any) => p.id === 'igo:eu') && status.places.some((p: any) => p.id === 'country:RUS'),
  'the DUE view gets each source’s state and rule, and the places with deadlines');
ok(D.deadlinesStatus('country:IRN', Date.now()).noDeadline.some((x: any) => x.item === 'eu:18' && x.why === 'No EU expiry date: set by the UN'), 'Iran’s: the non-proliferation regime the UN set has no EU date, said so');
const fra = D.deadlinesStatus('country:FRA', Date.now());
ok(fra.place?.name === 'France' && !fra.places.some((p: any) => p.id === 'country:FRA') && D.deadlinesStatus(undefined, Date.now()).place === undefined, 'a place with no deadline is named (France) for the page, which never shows a bare id', fra.place);

// ───────────────────────── The function, the sources ─────────────────────────
console.log('\nFunction and sources');
const DUE = F.fnByCode('DUE'), CAL = F.fnByCode('CAL');
ok(DUE && DUE.title === 'Policy deadlines' && DUE.group === 'Economy' && DUE.page === '/calendar' && JSON.stringify(DUE.query) === '{"view":"due"}' && JSON.stringify(DUE.entity) === '{"page":"/calendar","param":"place","query":{"view":"due"}}' && DUE.need === 'optional' && JSON.stringify(DUE.on) === '["country","igo"]'
  && (DUE.about.match(/[.!?](\s|$)/g) || []).length === 1, 'DUE: Policy deadlines, on the calendar page with view=due; its description is one sentence', DUE);
ok(DUE.examples.join() === 'DUE,IRN DUE' && DUE.related.join() === 'CAL,SANC,ALRT,GOV' && DUE.related.every((c: string) => F.fnByCode(c)) && !G.getEntity('country:DUE') && F.FUNCTIONS.filter((f: any) => f.code === 'DUE').length === 1, 'its examples and related codes; the code is its own (no other function, no country’s ISO code)');
const loc = (u: string) => { const x = new URL(u, 'http://x'); return { pathname: x.pathname, search: x.search, hash: x.hash }; };
const alone = F.commandUrl(DUE, []), onIran = F.commandUrl(DUE, [{ id: 'country:IRN', type: 'country', name: 'Iran', iso3: 'IRN' }]), calIran = F.commandUrl(CAL, [{ id: 'country:IRN', type: 'country', name: 'Iran', iso3: 'IRN' }]);
ok(alone.url === '/calendar?view=due' && F.fnAt(loc(alone.url))?.fn === DUE && onIran.url === '/calendar?view=due&place=country%3AIRN' && F.fnAt(loc(onIran.url))?.fn === DUE && F.fnAt(loc(onIran.url))?.entityId === 'country:IRN',
  'DUE opens /calendar?view=due and IRN DUE /calendar?view=due&place=country:IRN; both read back as DUE (on Iran)', [alone, onIran]);
ok(F.fnAt(loc(calIran.url))?.fn === CAL && F.fnAt(loc('/calendar'))?.fn === CAL && F.parseCommand('IRN DUE').fn === DUE && F.parseCommand('DUE').fn === DUE, 'and the calendar without view=due is still CAL: the function bar tells them apart', calIran);
const ids = new Set(C.SOURCES.map((s: any) => s.id));
ok(D.DEADLINE_SOURCE_IDS.every((id: string) => ids.has(id)) && Object.values(D.DUE_SOURCES).every((x: any) => ids.has(x.sourceId)) && C.SOURCES.find((s: any) => s.id === 'eu-sanctions-map')?.url === 'https://www.sanctionsmap.eu/' && /UN Digital Library/.test(C.SOURCES.find((s: any) => s.id === 'un-digital-library')?.name || '')
  && /notices continuing national emergencies/.test(C.SOURCES.find((s: any) => s.id === 'federal-register-emergencies')?.name || '') && C.SOURCES.find((s: any) => s.id === 'federal-register-emergencies')?.license === 'Public domain',
  'the EU Sanctions Map, the continuation notices (a row of their own, not the tariff notices’) and the UN Digital Library are in the source list');
const docs = fs.readFileSync('DATA_SOURCES.md', 'utf8'), readme = fs.readFileSync('README.md', 'utf8'), arch = fs.readFileSync('docs/ARCHITECTURE.md', 'utf8');
ok(/sanctionsmap\.eu/.test(docs) && /digitallibrary\.un\.org/.test(docs) && /\bDUE\b/.test(readme) && /deadlines\.ts/.test(arch), 'DATA_SOURCES.md, the README and ARCHITECTURE.md describe them');
ok(!unmatchedByJobs.length && !unmatched.some((u) => /sanctionsmap|federalregister|digitallibrary|publications\.europa/.test(u)), 'the jobs asked only the three sources (and Cellar), each from a fixture (only the calendar build’s own pages were refused offline)', { unmatchedByJobs, unmatched: unmatched.slice(0, 5) });

// ───────────────────────── UN: reading a year page by page ─────────────────────────
console.log('\nUN Digital Library: pages, cut answers, other pages');
// The library's "Search-Engine-Total-Number-Of-Results" comment counts the records in the answer (one page of
// rg=100), not every hit, and an empty year has no comment at all (both seen on the live library, 1 December 2026).
const unRec = (n: number, year: number, title?: string) => `<record>\n  <controlfield tag="001">${9000000 + n}</controlfield>\n${title === undefined ? '' : `  <datafield tag="245" ind1=" " ind2=" ">\n    <subfield code="a">${title}</subfield>\n  </datafield>\n`}  <datafield tag="791" ind1=" " ind2=" ">\n    <subfield code="a">S/RES/${n}(${year})</subfield>\n  </datafield>\n  <datafield tag="992" ind1=" " ind2=" ">\n    <subfield code="a">${year}-06-01</subfield>\n  </datafield>\n</record>`;
const unPage = (recs: string[], announced: number | null = recs.length) => `<?xml version="1.0" encoding="UTF-8"?>\n${announced === null ? '' : `<!-- Search-Engine-Total-Number-Of-Results: ${announced} -->\n`}<collection xmlns="http://www.loc.gov/MARC21/slim">\n${recs.join('\n')}\n</collection>`;
const titled = (n: number, year: number) => unRec(n, year, `Security Council resolution ${n} (${year}) [on the maintenance of international peace and security]`);
serve(D.unUrl(2030), unPage(Array.from({ length: 100 }, (_, i) => titled(3000 + i, 2030))), 200, 'application/xml');
serve(D.unUrl(2030, 101), unPage([titled(3100, 2030), unRec(3101, 2030), titled(3102, 2030)]), 200, 'application/xml');
serve(D.unUrl(2031), unPage([], null), 200, 'application/xml');
const y2031 = RealDate.parse('2031-01-10T10:00:00Z'); setClock(y2031);
const unRun = (now: number) => D.runUn({ reason: 'manual', now, gapMs: 0, maxAgeSec: 85800 }).then(() => 'ok', (e: any) => String(e?.message || e));
const paged = await unRun(y2031);
ok(paged === 'ok' && requests.includes(D.unUrl(2030, 101)) && !requests.includes(D.unUrl(2030, 201)) && D.dueState('un').counts.resolutions === 102 && !D.dueState('un').error,
  'a full page of 100 is followed by the next page; the year ends at a page that is not full; a record without a title is passed over without failing the source; an empty year (no count at all) is read as empty', [paged, D.dueState('un').counts]);
const freshYear = async (xml: string, type = 'application/xml') => { await CACHE._test.forget('due:un-res:2031'); fs.rmSync(cacheFile('due:un-res:2031'), { force: true }); serve(D.unUrl(2031), xml, 200, type); };
await freshYear(unPage([titled(3200, 2031), titled(3201, 2031).replace('</record>', '')], 2));
const cut = await unRun(y2031 + 3600_000);
ok(/^UN Digital Library 2031: the answer was cut short \(1 of the 2 records it announced\); the last good copy stays in use$/.test(cut) && /cut short/.test(D.dueState('un').error || ''), 'an answer cut short (fewer complete records than it announced) is a failure, not a reading', cut);
await freshYear('<!DOCTYPE html><html><head><title>Service unavailable</title></head><body>Please try again later</body></html>', 'text/html');
const html = await unRun(y2031 + 2 * 3600_000);
ok(/^UN Digital Library 2031: a web page instead of data \(Service unavailable\), not a MARCXML record list; the last good copy stays in use$/.test(html) && !/[<>{}]/.test(html), 'a page of another kind (an error page answered with 200) is a failure, never an empty year; the error says in words what came, never the page itself', html);

// ───────────────────────── After a start: grades once the sanctions lists are in ─────────────────────────
console.log('\nAfter a start: the calendar is built again once the sanctions lists are read');
// The calendar is built 8 s after a start, the lists are read from 15 s: without a second build, every
// deadline would say "Listings not counted" (and grade lower) until the calendar's next round, 6 hours on.
const S = await imp('server/sanctions.ts');
SC._test.reset({ keepKv: true }); D._test.reset();
const T9 = RealDate.parse('2031-02-01T09:00:00Z'); setClock(T9); SC._test.pin(T9); SC._test.setSpacing(0); SC._test.setParallel(20);
let calendarBuilds = 0;
SC.registerJob({ id: 'calendar', label: 'Calendar (offline stand-in)', group: 'calendar', everyMs: 6 * 3600_000, firstDelayMs: 8000, sourceIds: [], run: async () => { calendarBuilds++; return {}; } });
SC.registerJob({ id: 'sanctions', label: 'Sanctions lists (offline stand-in)', group: 'lists', everyMs: 3600_000, firstDelayMs: 15000, sourceIds: [],
  run: async () => { S._test.setState({ at: new Date().toISOString(), lists: {}, byCountry: new Map(), byName: new Map(), programs: { US: new Map(), EU: new Map(), UK: new Map(), UN: new Map() } }); return {}; } });
D.startDeadlines(); SC._test.only(['calendar', 'sanctions']); SC.startScheduler();
await at(T9 + 10_000); const firstBuild = calendarBuilds;
await at(T9 + 16_000); await at(T9 + 50_000); const secondBuild = calendarBuilds;
await at(T9 + 3600_000 + 20_000);
ok(firstBuild === 1 && secondBuild === 2 && calendarBuilds === 2, 'built at the start without the lists, built again within a minute of their first reading, and not again on the next hourly reading', { firstBuild, secondBuild, calendarBuilds });
S._test.reset(); SC._test.reset({ keepKv: true });

// ───────────────────────── US: the upgrade, a new declaration, an emergency kept beyond the years searched ─────────────────────────
console.log('\nUS: the upgrade is silent once; a new declaration is told; EO 14157 stays listed from 2028');
D._test.reset();
// The database as main's code left it: its US state and the changes it had posted, read from the one-phrase
// answer, and its copy of that answer under main's cache key (F8: the two-phrase query has a key of its own).
for (const k of ['due:posted:due-us', 'due:state:us', 'due:us:declarations', 'due:us:per-act', 'due:us:order-links', 'due:us:declarations-v1']) dbRun('DELETE FROM kv WHERE k = ?', k);
for (const k of ['due:fr-continuations:v2:2024-01-01', 'due:fr-declarations:2024-01-01']) { await CACHE._test.forget(k); fs.rmSync(cacheFile(k), { force: true }); }
const UP = RealDate.parse('2026-12-02T10:00:00Z'); setClock(UP);
NET.resetHosts(); // the clock went back four years: the hosts' last start times are in its future
const mainUs = D.usDeadlines(D.parseNotices(FR1), '2026-12-01', orderLinks);
CH.kvSet('due:posted:due-us', D.outcomeChanges('us', mainUs.deadlines).map((c: any) => c.key));
CH.kvSet('due:state:us', { deadlines: mainUs.deadlines, noDeadline: mainUs.noDeadline, notes: [], counts: {}, readAt: '2026-12-01T10:00:00.000Z', fetchedAt: '2026-12-01T10:00:00.000Z' });
await CACHE.cached('due:fr-continuations:2024-01-01', 86400, async () => D.parseNotices(FR1)); await settle();
serve(D.frNoticesUrl('2024-01-01'), JSON.stringify(FR)); serve(D.frDeclarationsUrl('2024-01-01'), JSON.stringify(DECL)); serve(FR_PER_ACT, JSON.stringify(PERACT));
/** A due-us run at that time (the clock moved there first: the cache and the module read it). */
const usAt = (now: number) => { setClock(now); return D.runUs({ reason: 'manual', now, gapMs: 0, maxAgeSec: 60 }); };
const nUp = changes().length, reqUp = requests.length;
const up1 = await usAt(UP);
const postedUp = CH.kvGet('due:posted:due-us', [] as string[]);
ok(up1.fresh && up1.recorded === 0 && changes().length === nUp && CH.kvGet('due:us:declarations-v1', false) === true && postedUp.filter((k: string) => k.startsWith('deadline:new:us:')).length === 10
  && ['deadline:new:us:EO-14373', 'deadline:new:us:Proc-10886', 'deadline:renewed:us:EO-14157:2026-01-20:2027-01-20', 'deadline:renewed:us:Proc-10886:2026-01-20:2027-01-20'].every((k) => postedUp.includes(k)),
  'the first run after the upgrade records nothing: the ten emergencies read from their declarations, and the joint notice’s renewals of Proclamation 10886 and EO 14157, are added silently', { recorded: up1.recorded, detail: up1.detail });
ok(requests.slice(reqUp).includes(D.frNoticesUrl('2024-01-01')), '(F8) with main’s copy of the one-phrase answer held, the first run asks the Register again with both phrases');
// The next day the declarations answer comes back empty: a failure, not "no declaration".
serve(D.frDeclarationsUrl('2024-01-01'), JSON.stringify({ description: 'Documents matching nothing (made up)', count: 0, total_pages: 0 }));
const up2 = await usAt(UP + 86400_000);
ok(up2.fresh === false && /declarations: older copy of 2026-12-02 \(Federal Register declarations of a national emergency: an empty answer, fewer than the 1 expected, the last good copy stays in use\)/.test(up2.detail) && D.dueState('us').deadlines.some((d: any) => d.item === 'us:EO-14373' && !d.outcome) && up2.recorded === 0,
  'an empty declarations answer leaves the run not fresh (tried again soon), saying why; the emergencies read before stay listed', up2.detail);
// Then the President declares a new emergency (made up: EO 14460, signed 28 November, published 4 December).
const madeUpDecl = { document_number: '2026-99903', title: 'Declaring a National Emergency With Respect to Undersea Cables', publication_date: '2026-12-04', signing_date: '2026-11-28', executive_order_number: '14460', presidential_document_number: '14460', subtype: 'Executive Order',
  html_url: 'https://www.federalregister.gov/documents/2026/12/04/2026-99903/made-up-for-the-offline-check', excerpts: 'Executive Order 14460 of November 28, 2026 <span class="match">Declaring a National Emergency</span> With Respect to Undersea Cables (made up)' };
serve(D.frDeclarationsUrl('2024-01-01'), JSON.stringify({ ...DECL, count: DECL.count + 1, results: [madeUpDecl, ...DECL.results] }));
const up3 = await usAt(UP + 3 * 86400_000);
const newUs = changes('key LIKE ?', 'deadline:new:us:%');
ok(up3.fresh && up3.recorded === 1 && newUs.length === 1 && newUs[0].key === 'deadline:new:us:EO-14460' && newUs[0].title === 'New deadline: US: Declaring a National Emergency With Respect to Undersea Cables (Executive Order 14460 of 28 November 2026) — ends on 28 November 2027 unless the President continues it'
  && newUs[0].created_at && change('deadline:new:us:EO-14460')?.at === '2026-12-04' && change('deadline:new:us:EO-14460')?.url === madeUpDecl.html_url,
  'a declaration published after the upgrade (made up): exactly one change, “New deadline”, dated by its publication and linking it', newUs.map((c: any) => [c.key, c.title]));
// EO 14157 from 2028: its declaration has left the years searched; its notices are joint ones, tied by act.
// 12 January 2027 (made up): the joint notice for 2027 names Proclamation 10886 first, then EO 14157.
const joint27 = { ...JOINT, document_number: '2027-99904', publication_date: '2027-01-12', signing_date: '2027-01-08', html_url: 'https://www.federalregister.gov/documents/2027/01/12/2027-99904/made-up-for-the-offline-check', excerpts: String(JOINT.excerpts).replace('Notice of January 12, 2026', 'Notice of January 8, 2027') };
const from = (rows: any[], day: string) => rows.filter((r: any) => r.publication_date >= day);
serve(D.frNoticesUrl('2025-01-01'), JSON.stringify({ ...FR, results: newestFirst([joint27, ...from(FR.results, '2025-01-01')]) }));
serve(D.frDeclarationsUrl('2025-01-01'), JSON.stringify({ ...DECL, results: from(DECL.results, '2025-01-01') }));
serve(FR_PER_ACT, JSON.stringify({ count: 1, results: [{ ...PERACT.results[0], document_number: joint27.document_number, publication_date: '2027-01-12', signing_date: '2027-01-08', html_url: joint27.html_url }] }));
const J27 = RealDate.parse('2027-01-14T10:00:00Z');
const j27 = await usAt(J27);
ok(D.dueState('us').deadlines.find((d: any) => d.item === 'us:EO-14157' && d.date === '2027-01-20')?.outcome?.url === joint27.html_url && D.dueState('us').deadlines.find((d: any) => d.item === 'us:Proc-10886' && d.date === '2027-01-20')?.outcome?.url === joint27.html_url,
  'January 2027: the joint notice continues Proclamation 10886 (its summary names it) and, through the search by act, EO 14157', j27.detail);
serve(D.frNoticesUrl('2026-01-01'), JSON.stringify({ ...FR, results: newestFirst([joint27, ...from(FR.results, '2026-01-01')]) }));
serve(D.frDeclarationsUrl('2026-01-01'), JSON.stringify({ ...DECL, results: from(DECL.results, '2026-01-01') }));
serve(FR_PER_ACT, JSON.stringify({ count: 0, description: 'nothing found (made up)' }));
const J28 = RealDate.parse('2028-01-05T10:00:00Z'); const req28 = requests.length;
await usAt(J28);
const e14157in28 = D.dueState('us').deadlines.find((d: any) => d.item === 'us:EO-14157' && !d.outcome);
const asked28 = requests.slice(req28).filter((u) => u.startsWith(FR_PER_ACT.slice(0, -1)));
ok(!from(DECL.results, '2026-01-01').some((r: any) => r.executive_order_number === '14157') && e14157in28?.date === '2028-01-20' && e14157in28.name === 'Designating Cartels and Other Organizations as Foreign Terrorist Organizations and Specially Designated Global Terrorists' && e14157in28.declaredIn?.date === '2025-01-29'
  && asked28.length === 1 && asked28[0].includes('%22Executive+Order+14157%22') && CH.kvGet('due:us:declarations', {} as any)['EO-14157'],
  '5 January 2028: the declarations searched (from 2026) lack EO 14157, yet it is listed for 20 January 2028 by its own title, from the declaration kept, and asked by act in its window', { e14157in28, asked28 });

// ───────────────────────── UN: the upgrade to computed dates ─────────────────────────
console.log('\nUN: the upgrade to computed dates is silent once; a period resolution voted afterwards is told');
// The database as main's code left it: the UN reading without computed dates, and the changes it had posted.
D._test.reset();
for (const k of ['due:posted:due-un', 'due:state:un', 'due:un:periods-v1']) dbRun('DELETE FROM kv WHERE k = ?', k);
for (const k of ['due:un-res:2025', 'due:un-res:2026']) { await CACHE._test.forget(k); fs.rmSync(cacheFile(k), { force: true }); }
const UNUP = RealDate.parse('2026-12-02T11:00:00Z'); setClock(UNUP);
NET.resetHosts();
const unRecs = [...u25.records, ...u26.records];
const mainUn = D.unDeadlines(unRecs, '2026-12-01', { periods: false });
CH.kvSet('due:posted:due-un', D.outcomeChanges('un', mainUn.deadlines).map((c: any) => c.key));
CH.kvSet('due:state:un', { deadlines: mainUn.deadlines, noDeadline: mainUn.noDeadline, notes: [], counts: {}, readAt: '2026-12-01T11:00:00.000Z', fetchedAt: '2026-12-01T11:00:00.000Z' });
serve(D.unUrl(2025), UN25, 200, 'application/xml'); serve(D.unUrl(2026), UN26, 200, 'application/xml');
const unAt = (now: number) => { setClock(now); return D.runUn({ reason: 'manual', now, gapMs: 0, maxAgeSec: 60 }); };
const nUn = changes().length;
const unUp = await unAt(UNUP);
const postedUn = CH.kvGet('due:posted:due-un', [] as string[]);
ok(unUp.fresh && unUp.recorded === 0 && changes().length === nUn && CH.kvGet('due:un:periods-v1', false) === true && ['deadline:new:un:acr:EUFOR ALTHEA', 'deadline:new:un:sanctions:AFG', 'deadline:renewed:un:acr:GSF:2026-09-30:2027-03-31', 'deadline:renewed:un:authorization:LBY:2025-11-29:2026-05-29'].every((k) => postedUn.includes(k)),
  'the first run after the upgrade records nothing: the computed dates’ new items and renewals (S/RES/2780’s 29 November 2025 among them) are added silently', { recorded: unUp.recorded, detail: unUp.detail });
// A resolution voted afterwards gives a period (made up: S/RES/2840 (2026), 3 December 2026).
serve(D.unUrl(2026), unWith(UN26, { id: '4199903', symbol: 'S/RES/2840 (2026)', voted: '2026-12-03', subject: 'MALI SITUATION', title: 'Security Council resolution 2840 (2026) [on extension of the mandate of the Panel of Experts on Mali for a period of twelve months]' }), 200, 'application/xml');
const unUp2 = await unAt(UNUP + 2 * 86400_000);
const newUn = changes('key LIKE ?', 'deadline:new:un:%').filter((c: any) => c.created_at >= new RealDate(UNUP).toISOString());
ok(unUp2.recorded === 1 && newUn.length === 1 && newUn[0].key === 'deadline:new:un:panel:MLI' && /To verify: the date is computed \(12 months from the adoption on 3 December 2026\); the title gives no end date\./.test(newUn[0].detail) && /until 3 December 2027 unless renewed$/.test(newUn[0].title),
  'a period resolution voted afterwards (made up): exactly one “New deadline”, its computed date said to be computed', [unUp2.recorded, unUp2.detail, newUn.map((c: any) => [c.key, c.title, c.detail])]);

// ───────────────────────── EU: own lists and the Official Journal, run by run ─────────────────────────
console.log('\nEU: graded by their own lists; far dates confirmed in the Official Journal, kept, asked again only when needed');
D._test.reset();
const EU_KV = ['due:state:eu', 'due:posted:due-eu', 'due:eu:regimes', 'due:eu:listings', 'due:eu:confirmed', 'due:eu:oj-acts'];
const euClean = async () => { for (const k of EU_KV) dbRun('DELETE FROM kv WHERE k = ?', k); await CACHE._test.forget('due:eu-regimes'); fs.rmSync(cacheFile('due:eu-regimes'), { force: true }); };
await euClean();
const EUP = RealDate.parse('2026-12-02T09:00:00Z'); setClock(EUP); NET.resetHosts();
serve(D.EU_MAP_URL, JSON.stringify(EU)); serveRecords(); serveCellar();
/** A due-eu run at that time (the clock moved there first); maxAgeSec 60 reads a new copy of the Map, a day serves the copy held. */
const euAt = (now: number, maxAgeSec = 60) => { setClock(now); return D.runEu({ reason: 'manual', now, gapMs: 0, maxAgeSec }); };
const euItem = (id: number) => D.dueState('eu').deadlines.find((d: any) => d.item === `eu:${id}` && !d.outcome);
const toCellar = (from: number) => reqLog.slice(from).filter((x) => x.url.includes('publications.europa.eu'));
const toRecords = (from: number) => reqLog.slice(from).filter((x) => /sanctionsmap\.eu\/api\/v1\/regime\/\d/.test(x.url));
const CONFIRMED_46 = 'Confirmed in Council Decision (CFSP) 2026/2286 of 12 October 2026 (Official Journal text from the Publications Office, read 2 December 2026)';
const DIFFERS_36 = 'The Official Journal gives another date: Council Decision (CFSP) 2026/9902 of 10 September 2026 says it applies until 15 March 2027, not 22 September 2029 as the Map shows (Official Journal text from the Publications Office, read 2 December 2026)';
const e1 = await euAt(EUP);
const ev = (id: string) => D.deadlineEvents(Date.now()).find((e: any) => e.id === id);
const ev46 = ev('due:eu:46:2031-10-30'), ev36 = ev('due:eu:36:2029-09-22'), view1 = D.euRegimesView(Date.now());
ok(e1.fresh && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(46).confirmed?.text === CONFIRMED_46 && euItem(46).confirmed?.url === 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32026D2286'
  && view1.regimes.find((r: any) => r.id === 46).toVerify === false && ev46?.basis === 'official-live' && !/check the date/.test(ev46.note) && ev46.note.includes(CONFIRMED_46)
  && /^55 regimes, 32 with an expiry date; 7 past with no new date read yet; 1 date confirmed in the Official Journal; 1 more than 18 months ahead, to verify;/.test(e1.detail) && e1.counts.confirmed === 1 && e1.counts.toVerify === 1,
  'chemical weapons (30 October 2031, act 2018/1544): confirmed in Council Decision (CFSP) 2026/2286, not “to verify” anywhere: the flag, the regimes view, the calendar’s basis and note, the detail and its counts', [euItem(46), ev46?.basis, ev46?.note, e1.detail]);
ok(JSON.stringify(euItem(36).flags) === '["far"]' && euItem(36).verify === DIFFERS_36 && view1.regimes.find((r: any) => r.id === 36).toVerify === true && ev36?.basis === 'to-verify' && ev36.note.includes(DIFFERS_36)
  && D.dueState('eu').notes.some((n: string) => n.includes(`(22 September 2029: ${DIFFERS_36})`)),
  'Ukraine’s territorial integrity (22 September 2029, made-up acts of 2014/145): the newest act that sets a date says 15 March 2027, so it stays to verify, naming both dates (the listing amendment read before it sets none)', [euItem(36)?.verify, ev36?.note]);
D._test.setListings((d: any) => (d.src === 'eu' && d.codes?.includes('UKR') ? { n: 2400, what: 'entries on the EU consolidated list under UKR' } : undefined));
const g35 = D.gradeDeadline(euItem(35)), g36 = D.gradeDeadline(euItem(36));
ok(JSON.stringify(D._test.listingsOf(euItem(35))) === JSON.stringify({ n: 3, what: 'asset-freeze entries in the Sanctions Map\'s record of Misappropriation of state funds of Ukraine, read 2 December 2026' })
  && !g35.importanceWhy.some((w: string) => /2,400|UKR/.test(w)) && g36.importanceWhy.includes('1,234 asset-freeze entries in the Sanctions Map\'s record of Restrictive measures in respect of actions undermining or threatening the territorial integrity, sovereignty and independence of Ukraine, read 2 December 2026: +2')
  && g35.importance < g36.importance,
  'regime 35 is graded on the 3 entries of its own record, not on the 2,400 the EU list counts under UKR; regime 36 on its own 1,234', [g35.importanceWhy, g36.importanceWhy]);
D._test.setListings(null);
// The next day: a new copy of the Map, nothing amended. Nothing goes to Cellar or to the records.
const n2 = reqLog.length;
const e2 = await euAt(EUP + 86400_000);
ok(e2.fresh && D.dueState('eu').fetchedAt.startsWith('2026-12-03') && !toCellar(n2).length && !toRecords(n2).length && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(36).verify === DIFFERS_36
  && /; 4 regimes sharing a programme code graded by their own asset-freeze lists, none amended since read/.test(e2.detail),
  'a second run (a new copy of the Map, no regime amended) sends nothing to Cellar and asks no record; the answers kept still apply', { cellar: toCellar(n2).map((x) => x.url), records: toRecords(n2).map((x) => x.url), detail: e2.detail });

// (C2) A database main's code left: 46's date stored with 'far', the answers kept. A run on the same copy, and one on a
// new copy the next day, each show it confirmed without asking Cellar.
const mainEu = () => { const st = D.mergeEu(null, D.parseEuRegimes(EU), '2026-12-03'); return { ...st, readAt: '2026-12-03T09:00:00.000Z', fetchedAt: D.dueState('eu').fetchedAt }; };
const kept = CH.kvGet('due:eu:confirmed', {} as any);
ok(kept['eu:46:2031-10-30']?.kind === 'confirmed' && kept['eu:36:2029-09-22']?.kind === 'differs', 'the answers are kept by deadline and date', Object.keys(kept));
CH.kvSet('due:state:eu', mainEu());
ok(JSON.stringify(euItem(46).flags) === '["far"]', '(as main stores it: flagged far)');
const n3 = reqLog.length;
const same = await euAt(EUP + 86400_000 + 3600_000, 86400);
ok(same.fresh && D.dueState('eu').fetchedAt.startsWith('2026-12-03') && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(46).confirmed?.text === CONFIRMED_46 && !toCellar(n3).length,
  '(i) a run on the same copy (a restart or a retry the same day) applies the kept answer: confirmed, nothing sent to Cellar', { flags: euItem(46).flags, cellar: toCellar(n3).map((x) => x.url) });
CH.kvSet('due:state:eu', mainEu());
const n4 = reqLog.length;
const next = await euAt(EUP + 2 * 86400_000);
ok(next.fresh && D.dueState('eu').fetchedAt.startsWith('2026-12-04') && JSON.stringify(euItem(46).flags) === '["confirmed"]' && !toCellar(n4).length,
  '(ii) a run on a new copy the next day (the same date read again) shows it confirmed too, nothing sent to Cellar', { flags: euItem(46).flags, cellar: toCellar(n4).map((x) => x.url) });

// 5 December: regimes 35 and 36 amended (the same dates). Regime 35's record and Cellar's query for 2014/145 fail.
const amended5 = brusselsMidnight('2026-12-04');
serve(D.EU_MAP_URL, JSON.stringify(euWith({ 35: { amendment: amended5 }, 36: { amendment: amended5 } })));
serve(D.euRecordUrl(35), 'Server error', 500, 'text/html'); serve(D.cellarSparqlUrl('32014D0145'), 'Server error', 500, 'text/html');
const e5 = await euAt(RealDate.parse('2026-12-05T09:00:00Z'));
ok(!e5.fresh && /the Map's record of regime 35 not read \(500 from www\.sanctionsmap\.eu[^)]*\): its count of 3, read 2 December 2026, stays in use/.test(e5.detail)
  && /; regime 36's 22 September 2029 not checked in the Official Journal \(500 from publications\.europa\.eu[^)]*\)$/.test(e5.detail)
  && /read 2 December 2026$/.test((D._test.listingsOf(euItem(35)) as any)?.what || '') && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(36).verify === DIFFERS_36
  && D.dueState('eu').notes.some((n: string) => /^The Sanctions Map's record of Misappropriation of state funds of Ukraine could not be read \(500 from www\.sanctionsmap\.eu/.test(n))
  && D.dueState('eu').notes.some((n: string) => /^Restrictive measures in respect of actions undermining or threatening the territorial integrity, sovereignty and independence of Ukraine \(22 September 2029\) not checked in the Official Journal: 500 from publications\.europa\.eu/.test(n)),
  'a failed record read keeps the last count with its date, a failed Cellar read keeps the last answer: the run is not fresh, and the detail and the DUE view say what failed', e5.detail);
serve(D.euRecordUrl(35), JSON.stringify(REC35)); serveCellar();
const n6 = reqLog.length;
const e6 = await euAt(RealDate.parse('2026-12-05T09:05:00Z'));
const cellar6 = toCellar(n6);
ok(e6.fresh && toRecords(n6).map((x) => x.url.split('/').pop()).join() === '35' && /read 5 December 2026$/.test((D._test.listingsOf(euItem(35)) as any)?.what || '')
  && cellar6.some((x) => x.url === D.cellarSparqlUrl('32014D0145')) && !cellar6.some((x) => x.url === D.cellarSparqlUrl('32018D1544'))
  && cellar6.filter((x) => /made-up-32026d990[23]/.test(x.url)).every((x) => x.inm === `"made-up-${x.url.match(/32026d990\d/)![0].toUpperCase()}"`) && cellar6.filter((x) => /made-up-32026d990[23]/.test(x.url)).length === 2 && euItem(36).verify === DIFFERS_36.replace('read 2 December', 'read 5 December'),
  'the retry reads regime 35’s record again and asks Cellar only for the date it did not confirm (regime 36, amended since), its act texts read again with their ETags (304), never 46’s', { records: toRecords(n6).map((x) => x.url), cellar: cellar6.map((x) => [x.url.slice(0, 100), x.inm]) });

// (C2) The first run after the upgrade is a same-copy run (readDaily serves the day's copy): main's code left the
// dates flagged 'far' and no answer, no act and no own list kept. That run asks Cellar and reads the records.
for (const k of ['due:eu:confirmed', 'due:eu:oj-acts', 'due:eu:listings']) dbRun('DELETE FROM kv WHERE k = ?', k);
CH.kvSet('due:state:eu', mainEu());
const n7 = reqLog.length;
const up7 = await euAt(RealDate.parse('2026-12-05T10:00:00Z'), 86400);
const cellar7 = toCellar(n7).map((x) => x.url);
ok(up7.fresh && D.dueState('eu').fetchedAt.startsWith('2026-12-05T09:05') && cellar7.includes(D.cellarSparqlUrl('32018D1544')) && cellar7.includes(D.cellarSparqlUrl('32014D0145')) && up7.counts.journalAsked === 2
  && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(36).verify === DIFFERS_36.replace('read 2 December', 'read 5 December') && toRecords(n7).map((x) => x.url.split('/').pop()).sort().join() === '17,35,36,56',
  'the first run after the upgrade, on the same copy of the Map, asks Cellar for both far dates (46 confirmed, 36 differs) and reads the four regimes’ own records, without waiting for the next day’s copy', { fetchedAt: D.dueState('eu').fetchedAt, cellar: cellar7, records: toRecords(n7).map((x) => x.url), flags46: euItem(46)?.flags, detail: up7.detail });
// A confirmed date is settled: regime 46 amended again with the same end date is not asked about again.
serve(D.EU_MAP_URL, JSON.stringify(euWith({ 35: { amendment: amended5 }, 36: { amendment: amended5 }, 46: { amendment: brusselsMidnight('2026-12-05') } })));
const n8 = reqLog.length;
const e8 = await euAt(RealDate.parse('2026-12-06T09:00:00Z'));
ok(e8.fresh && euItem(46).last?.date === '2026-12-05' && JSON.stringify(euItem(46).flags) === '["confirmed"]' && euItem(46).confirmed?.text === CONFIRMED_46.replace('read 2 December', 'read 5 December') && !toCellar(n8).some((x) => x.url === D.cellarSparqlUrl('32018D1544')),
  'regime 46 amended again (5 December, the same 30 October 2031): its confirmed date stays confirmed and Cellar is not asked about it again', { last: euItem(46)?.last, flags: euItem(46)?.flags, cellar: toCellar(n8).map((x) => x.url) });
// Cellar's 303 pointing to another host (here EUR-Lex, which no job reads) is a failed read: nothing is asked there.
const answers9 = CH.kvGet('due:eu:confirmed', {} as any); delete answers9['eu:36:2029-09-22']; CH.kvSet('due:eu:confirmed', answers9);
serve(D.celexUrl('32026D9903'), '', 303, XHTML, { location: 'https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32026D9903' });
const n9 = reqLog.length;
const e9 = await euAt(RealDate.parse('2026-12-06T10:00:00Z'), 86400);
ok(!e9.fresh && /; regime 36's 22 September 2029 not checked in the Official Journal \(Publications Office: 32026D9903 points to another host \(eur-lex\.europa\.eu\)\)$/.test(e9.detail)
  && !reqLog.slice(n9).some((x) => new URL(x.url).host !== 'publications.europa.eu' && !/sanctionsmap\.eu$/.test(new URL(x.url).host)) && JSON.stringify(euItem(46).flags) === '["confirmed"]',
  'a 303 from Cellar to another host (EUR-Lex) is not followed: the date is not checked, the run is not fresh, and nothing is asked of that host', { detail: e9.detail, hosts: [...new Set(reqLog.slice(n9).map((x) => new URL(x.url).host))] });
serveCellar();

fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
if (failures) { console.log(`\n${failures} deadline check${failures === 1 ? '' : 's'} failed`); process.exit(1); }
console.log('\nAll deadline checks passed');
process.exit(0);
