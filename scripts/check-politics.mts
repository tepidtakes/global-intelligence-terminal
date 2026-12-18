// Offline checks that the politics features keep themselves current with nobody involved (server/
// augment.ts, elections.ts, worldEvents.ts, localPolitics.ts, predictionMarkets.ts): the live-data
// chain reads every source each 12-hour run; the hourly leaders watch reloads the leaders when a
// holder changes; Congress arrivals and departures, mayors leaving, conflicts no longer listed,
// newly listed elections and prediction-market odds become changes once; the calendars survive New
// Year; election night is checked every few minutes and a fresh database starts silent.
// A pinned, movable clock (Date itself), a temporary data folder, a fetch that answers only the stubs
// below (anything else fails the check), seeded caches, and the jobs' own runs. No network, no real
// timer waits. Fixtures: scripts/fixtures/{leaders,elections,markets}. Run: npm run check:politics
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-11-30T12:00:00Z');
const moveClock = (ms: number) => { pinned += ms; };
const setClock = (iso: string) => { pinned = RealDate.parse(iso) - (RealDate.now() - startedReal); };
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;
const HOUR = 3600_000, DAY = 24 * HOUR;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-politics-check-'));
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail).slice(0, 600)}` : ''}`); if (!cond) failures++; };

// ───────────────────────── The network: stubs only ─────────────────────────
type Stub = (url: string, init?: any) => Response | undefined | Promise<Response | undefined>;
let stubs: Stub[] = []; const calls: string[] = [];
(globalThis as any).fetch = async (u: any, init?: any) => {
  const url = String(u); calls.push(url);
  for (const s of stubs) { const r = await s(url, init); if (r) return r; }
  throw new Error(`network call in an offline check: ${url.slice(0, 160)}`);
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const count = (re: RegExp) => calls.filter((u) => re.test(decodeURIComponent(u))).length;
/** The SPARQL text of a Wikidata request (GET ?query= or POST body). */
const sparqlOf = (url: string, init?: any) => { try { return new URL(url).searchParams.get('query') || new URLSearchParams(String(init?.body || '')).get('query') || ''; } catch { return ''; } };
const bindings = (rows: any[]) => json({ results: { bindings: rows } });

const N = await imp('server/net.ts');
for (const h of ['query.wikidata.org', 'en.wikipedia.org', 'unitedstates.github.io', 'gamma-api.polymarket.com', 'api.elections.kalshi.com'])
  N.setHostPolicy(h, { retries: 0, failThreshold: 100000, minGapMs: 0, concurrency: 8 });
const G = await imp('server/graph.ts');
const CH = await imp('server/changes.ts');
const A = await imp('server/augment.ts');
const L = await imp('server/leaders.ts');
const E = await imp('server/elections.ts');
const WE = await imp('server/worldEvents.ts');
const { CONFLICTS_KEY } = WE; // the conflict list's cache key, as its reader uses it
const LP = await imp('server/localPolitics.ts');
const PM = await imp('server/predictionMarkets.ts');
const SC = await imp('server/schedule.ts');
const C = await imp('server/cache.ts');
const DB = await imp('server/db.ts');
const changes = (kind: string) => CH.recentChanges({ kinds: [kind], limit: 500 });
const ctxOf = (everyMs: number, o: any = {}) => ({ reason: 'regular', gapMs: 0, maxAgeSec: SC.maxAgeSecOf(everyMs), now: Date.now(), ...o });

// ───────────────────────── Fixtures as the sources answer ─────────────────────────
const leaders = (f: string) => JSON.parse(fx('leaders', f)).results.bindings;
const P35 = leaders('wikidata-p35.json'), P6 = leaders('wikidata-p6.json'), T35 = leaders('wikidata-titles-p35.json'), T6 = leaders('wikidata-titles-p6.json'), OFF = leaders('wikidata-offices.json');
const HEADS = JSON.parse(fx('leaders', 'wp-heads-list.json')).parse;
const MAYORS = JSON.parse(fx('markets', 'wd-mayors.json')).results.bindings;
const LISTS = JSON.parse(fx('elections', 'wikipedia-lists.json'));
/** A current-members list of the shape congress-legislators publishes: 435 representatives and 100
 *  senators (written here; names and ids made up, parties as counted on 2026-11-30). */
function congress(extra: any[] = [], drop: string[] = []) {
  const states = ['PA', 'OH', 'TX', 'CA', 'NY', 'FL', 'IL', 'MI', 'GA', 'NC'];
  const out: any[] = [];
  for (let i = 0; i < 435; i++) out.push({ id: { bioguide: `R${String(i).padStart(6, '0')}` }, name: { first: `Rep${i}`, last: `Member${i}`, official_full: `Rep${i} Member${i}` }, bio: {}, terms: [{ type: 'rep', state: states[i % 10], district: 1 + Math.floor(i / 10), party: i < 219 ? 'Republican' : i < 434 ? 'Democrat' : 'Independent', start: '2025-01-03' }] });
  for (let i = 0; i < 100; i++) out.push({ id: { bioguide: `S${String(i).padStart(6, '0')}` }, name: { first: `Sen${i}`, last: `Senator${i}`, official_full: `Sen${i} Senator${i}` }, bio: {}, terms: [{ type: 'sen', state: states[i % 10], party: i < 53 ? 'Republican' : i < 98 ? 'Democrat' : 'Independent', start: '2025-01-03' }] });
  return [...out.filter((p) => !drop.includes(p.id.bioguide)), ...extra];
}
let CONGRESS = congress();
/** Wikidata, as the live-data chain asks it (leaders, governors, offices, parties, names, mayors). */
const wikidata: Stub = (url, init) => {
  if (!url.startsWith('https://query.wikidata.org/')) return undefined;
  const q = sparqlOf(url, init);
  if (/p:P35 \?st/.test(q) && /\?startPrec/.test(q)) return bindings(P35);
  if (/p:P6 \?st/.test(q) && /\?startPrec/.test(q)) return bindings(P6);
  if (/p:P1906\/ps:P1906|p:P1313\/ps:P1313/.test(q) && titlesDown) return json({ message: 'Too many requests, please slow down.' }, 429);
  if (/p:P1906\/ps:P1906/.test(q)) return bindings(TITLES.T35);
  if (/p:P1313\/ps:P1313/.test(q)) return bindings(TITLES.T6);
  if (/VALUES \(\?prop \?p \?ps\)/.test(q)) return bindings(OFF);
  if (/wd:Q1093829|wdt:P36 \?city|\?city rdfs:label \?name/.test(q)) return bindings(/wdt:P36 \?city/.test(q) ? MAYORS : []);
  if (/BIND\("hos" AS \?o\)/.test(q)) return bindings(WATCH_ROWS);
  return bindings([]); // descriptions, governors, parties, other names, titles: none in these checks
};
let WATCH_ROWS: any[] = [];
/** The office names per term (P39) the stub answers: the fixtures, or a copy edited in a check below. */
let TITLES = { T35, T6 }; let titlesDown = false;
const congressStub: Stub = (url, init) => {
  if (!url.startsWith('https://unitedstates.github.io/')) return undefined;
  const etag = `"${crypto.createHash('sha1').update(JSON.stringify(CONGRESS)).digest('hex').slice(0, 12)}"`;
  if (init?.headers?.['If-None-Match'] === etag) return new Response(null, { status: 304, headers: { etag } });
  return json(CONGRESS, 200, { etag });
};
/** Set: Wikipedia answers the list of current leaders with this instead (a refusal). */
let headsDown: (() => Response) | null = null;
const wikipedia: Stub = (url) => {
  if (!url.startsWith('https://en.wikipedia.org/')) return undefined;
  const u = new URL(url); const page = u.searchParams.get('page');
  if (page === L.HEADS_PAGE) return headsDown ? headsDown() : json({ parse: { title: page, revid: HEADS.revid, wikitext: HEADS.wikitext } });
  return undefined;
};
stubs = [wikidata, congressStub, wikipedia];

// ───────────────────────── 1. The live-data chain reads every source each 12-hour run ─────────────────────────
console.log('The live-data chain: every 12-hour run reads its sources again');
const fetchesOf = () => ({ congress: count(/unitedstates\.github\.io/), leaders: count(/p:P35 \?st .*\?startPrec/), mayors: count(/wdt:P36 \?city/), heads: count(/List_of_current_heads|List of current heads/) });
A._liveTest.steps([['congress', 'congress-legislators', A.loadCongress], ['leaders', 'wikidata', A.loadLeaders], ['mayors', 'wikidata-local', LP.loadMayors]]);
const live = (o: any = {}) => A.refreshLiveData(ctxOf(12 * HOUR, o));
const r1 = await live();
const f1 = fetchesOf();
ok(r1.failed === 0 && r1.stale === 0 && f1.congress === 1 && f1.leaders === 1 && f1.mayors === 1 && f1.heads === 1, 'the first run reads the Congress list, Wikidata’s leaders and mayors, and Wikipedia’s list of leaders', { r1, f1 });
moveClock(12 * HOUR);
const r2 = await live();
const f2 = fetchesOf();
ok(r2.failed === 0 && f2.leaders === 2 && f2.mayors === 2 && f2.heads === 2 && f2.congress === 2, 'a run 12 hours later reads them all again (each copy is older than the job’s age limit): no run is skipped', f2);
const notMod = calls.filter((u) => u.includes('unitedstates.github.io')).length;
ok(notMod === 2 && /members of Congress/.test(A.liveStatus.congress.detail), 'the Congress list is asked for conditionally: an unchanged file answers “not modified” and is not downloaded again', A.liveStatus.congress);
moveClock(2 * HOUR);
await live();
ok(fetchesOf().leaders === 2 && fetchesOf().congress === 2, 'a run two hours later uses the copies it has (within the age limit): nothing is fetched twice in one interval', fetchesOf());
{ // One reading of the clock: it moves with real time, and two readings can fall in different milliseconds.
  const now = Date.now();
  ok(A.nextLiveRun({ a: new Date(now - 7 * HOUR).toISOString(), b: new Date(now).toISOString() }, now) === 5 * HOUR && A.nextLiveRun({ a: new Date(now).toISOString() }, now) === undefined,
    'a run brought forward keeps the others on their rhythm: the next run is when the oldest copy is 12 hours old', A.nextLiveRun({ a: new Date(now - 7 * HOUR).toISOString() }, now));
}
{ // An upgrade from before the rules of who is in office changed (an announced end now keeps a holder
  // until that day; a holder's own record ending the office sets a statement aside). The old producer's
  // record ('leaders') does not cover a long-standing holder the old rules hid: the new producer's first
  // run is a silent baseline, and never one taken from an older copy in use.
  const leadersNow = () => changes('leader').length; const before = leadersNow();
  CH.kvSet('seen:leaders-in-office', null); CH.kvSet('seen:leaders', { v: 2, keys: ['holder:country:GBR:hog:Q6383803'] });
  stubs = [congressStub, wikipedia]; moveClock(13 * HOUR); // Wikidata does not answer; the copy held is 13 hours old
  const up1 = await A.loadLeaders(ctxOf(12 * HOUR));
  ok(up1.stale && CH.kvGet('seen:leaders-in-office', null) === null && leadersNow() === before, 'after an upgrade, a run on an older copy (Wikidata not answering) announces no holder and takes no baseline', { stale: up1.stale, seen: CH.kvGet('seen:leaders-in-office', null) });
  stubs = [wikidata, congressStub, wikipedia]; moveClock(60_000);
  const up2 = await A.loadLeaders(ctxOf(12 * HOUR));
  ok(!up2.stale && (CH.kvGet('seen:leaders-in-office', null)?.keys?.length ?? 0) >= 20 && leadersNow() === before, 'the first run on a fresh copy is the silent baseline: no long-standing holder is announced as new', { stale: up2.stale, keys: CH.kvGet('seen:leaders-in-office', null)?.keys?.length, recorded: leadersNow() - before });
}

{ // Item 3: a reading that could not tell who is in office as a full one would (Wikipedia's list not read,
  // here) records no holder and no departure; a holder the list confirms back is never announced as new
  // because an earlier reading missed it. Written here, as the first build did: three holders' own
  // Wikidata records end their office in May 2024 (Vladimir Putin, Mikhail Mishustin, Mia Mottley; the
  // new spells missing from their records), so only Wikipedia's list of current leaders, which names
  // them, puts them back.
  const ends = new Map([['Q159-d3ea9c8b-4a26-46f4-2436-eeeb01e1b2d6', '2024-05-07'], ['Q159-a726adbd-48c7-7c89-61e0-13d785f38fd2', '2024-05-07'], ['Q244-f2de638a-4be9-bf69-3b31-d9a599ef7901', '2024-05-20']]);
  const endIn = (rows: any[]) => rows.map((r: any) => { const e = ends.get(r.st.value.split('/').pop()); return e && !r.pe ? { ...r, pe: { type: 'literal', datatype: 'http://www.w3.org/2001/XMLSchema#dateTime', value: `${e}T00:00:00Z` } } : r; });
  const THREE = ['holder:country:RUS:hos:Q7747', 'holder:country:RUS:hog:Q4298520', 'holder:country:BRB:hog:Q6827147'];
  const holderChanges = () => [...changes('leader'), ...changes('leader-exit')];
  const seenKeys = () => (CH.kvGet('seen:leaders-in-office', null)?.keys ?? null) as string[] | null;
  TITLES = { T35: endIn(T35), T6: endIn(T6) };
  const body = 'You are making too many requests to this service from your network address, so further requests are refused for a while, please slow down.\nSee the API etiquette page.';
  const refusal = C.refusedError('https://en.wikipedia.org/w/api.php', 429, body, 'text/plain').message;
  // A new install (nothing stored), as in the first attempt's review: the list answers 429 while Wikidata
  // answers in full with the office names; then a full reading.
  for (const k of ['seen:leaders-in-office', 'leaders:open-holders', 'leaders:full-read-at', 'seen:leader-exits']) CH.kvSet(k, null);
  C.invalidate('wd:leaders:v3'); await C._test.forget('wp:heads-list'); fs.rmSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('wp:heads-list').digest('hex') + '.json'), { force: true });
  headsDown = () => new Response(body, { status: 429, headers: { 'content-type': 'text/plain' } });
  const before = holderChanges().length; moveClock(60_000);
  const g1 = await A.loadLeaders(ctxOf(12 * HOUR));
  ok(g1.stale && seenKeys() === null && CH.kvGet('leaders:open-holders', null) === null && CH.kvGet('leaders:full-read-at', null) === null && holderChanges().length === before && /no change in office recorded on this reading \(the list not read fresh\)/.test(g1.detail),
    'the list answers 429 with Wikidata fresh and titled: the reading is degraded, records no holder or departure, takes no baseline and stores no holders (not fresh, retried)', { stale: g1.stale, seen: seenKeys()?.length, open: !!CH.kvGet('leaders:open-holders', null), detail: g1.detail });
  ok(refusal.length > 120 && g1.detail.includes(`could not be read (${refusal})`), 'the refusal appears whole in the detail, on one line (nit 17(b): no 80-character cut)', { refusal, detail: g1.detail });
  headsDown = null; C.retryFailedNow('wp:heads-list'); moveClock(60_000);
  const g2 = await A.loadLeaders(ctxOf(12 * HOUR));
  ok(!g2.stale && holderChanges().length === before && THREE.every((k) => seenKeys()?.includes(k)) && CH.kvGet('leaders:full-read-at', null) === g2.fetchedAt,
    'then a full reading: the baseline, with the three holders the list confirms back; no leader change is recorded at all', { stale: g2.stale, recorded: holderChanges().slice(0, holderChanges().length - before).map((c: any) => [c.title, c.importance]), three: THREE.map((k) => !!seenKeys()?.includes(k)) });
  // An install whose stored holders lack the three, as the earlier version stored them (its baseline was
  // taken on a reading without the list): no full reading stored yet, the job's last success a day ago.
  CH.kvSet('seen:leaders-in-office', { v: 2, keys: seenKeys()!.filter((k) => !THREE.includes(k)) }); CH.kvSet('leaders:full-read-at', null);
  moveClock(13 * HOUR); const lastOk = Date.now() - DAY; const b3 = holderChanges().length;
  const g3 = await A.loadLeaders(ctxOf(12 * HOUR, { lastSuccessAt: lastOk }));
  const got3 = holderChanges().slice(0, holderChanges().length - b3);
  const mish = got3.find((c: any) => c.key === 'holder:country:RUS:hog:Q4298520');
  ok(!g3.stale && got3.length === 3 && got3.every((c: any) => THREE.includes(c.key) && c.importance === 3) && !got3.some((c: any) => c.importance >= 5),
    'the next full reading records the three as “listed late” at 3, and nothing at 5 or more', got3.map((c: any) => [c.key, c.importance, c.title]));
  ok(mish?.title === 'Russia: Mikhail Mishustin listed as Prime Minister of Russia (in office since 16 January 2020)' && mish.detail === `In office since 16 January 2020, before the terminal’s last full reading on ${new Date(lastOk).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}; listed now because Wikipedia’s list of current leaders confirms the holder whose own Wikidata record ends the office. Per Wikidata (community-maintained) — verify with an official source.`,
    'the listed-late change says when the holder took office, the last full reading (here the job’s last success) and why it is listed now', mish && { title: mish.title, detail: mish.detail });
  moveClock(60_000); const b4 = holderChanges().length;
  await A.loadLeaders(ctxOf(12 * HOUR, { lastSuccessAt: lastOk }));
  ok(holderChanges().length === b4, 'recorded once: the same key, nothing more on the next reading');
  // The rule compares with the last full reading: a holder confirmed back who took office after it is news.
  // (The three changes above are taken out of the feed first, as its 120-day pruning would: a key is
  // recorded once.)
  for (const t of ['change_entities WHERE change_key', 'change_feed WHERE key']) DB.run(`DELETE FROM ${t} IN (${THREE.map(() => '?').join(',')})`, ...THREE);
  CH.kvSet('seen:leaders-in-office', { v: 2, keys: seenKeys()!.filter((k) => !THREE.includes(k)) }); CH.kvSet('leaders:full-read-at', '2019-06-01T00:00:00.000Z');
  moveClock(13 * HOUR); const b5 = holderChanges().length;
  await A.loadLeaders(ctxOf(12 * HOUR, { lastSuccessAt: lastOk }));
  const got5 = holderChanges().slice(0, holderChanges().length - b5);
  ok(got5.length === 3 && got5.find((c: any) => c.key === 'holder:country:RUS:hog:Q4298520')?.importance === 8 && /is now Prime Minister of Russia/.test(got5.find((c: any) => c.key === 'holder:country:RUS:hog:Q4298520')?.title)
    && ['holder:country:RUS:hos:Q7747', 'holder:country:BRB:hog:Q6827147'].every((k) => got5.find((c: any) => c.key === k)?.importance === 3 && /before the terminal’s last full reading on 1 June 2019/.test(got5.find((c: any) => c.key === k)?.detail)),
    'with the last full reading stored (1 June 2019): Mishustin, in office since January 2020, is announced as usual at 8; Putin (2012) and Mottley (2018) are listed late at 3', got5.map((c: any) => [c.key, c.importance]));
  // The office names per term not read (Wikidata answering the rest): degraded too, and the copy without
  // them is read again at the job's next try (5 minutes), not kept for the day.
  titlesDown = true; moveClock(13 * HOUR); const b7 = holderChanges().length; const reads7 = count(/p:P35 \?st .*\?startPrec/);
  const g7 = await A.loadLeaders(ctxOf(12 * HOUR, { lastSuccessAt: lastOk }));
  titlesDown = false; moveClock(5 * 60_000 + 4000);
  const g8 = await A.loadLeaders(ctxOf(12 * HOUR, { reason: 'retry', lastSuccessAt: lastOk }));
  ok(g7.stale && /each term’s office name not read/.test(g7.detail) && count(/p:P35 \?st .*\?startPrec/) === reads7 + 2 && !g8.stale && !/no change in office/.test(g8.detail) && holderChanges().length === b7,
    'office names not read: degraded, nothing recorded; the retry 5 minutes later reads Wikidata again (not the copy without names) and is a full reading', { g7: g7.detail.slice(-90), reads: count(/p:P35 \?st .*\?startPrec/) - reads7, g8: g8.stale });
  // Back to the fixtures as they are, and a full reading so the stored holders match them.
  TITLES = { T35, T6 }; C.invalidate('wd:leaders:v3'); moveClock(60_000);
  const b6 = holderChanges().length;
  await A.loadLeaders(ctxOf(12 * HOUR));
  ok(holderChanges().length === b6, 'the fixtures as they are again: the three are in office by the country records alone, nothing recorded');
}

// ───────────────────────── 2. Congress: arrivals, departures, party balance ─────────────────────────
console.log('Congress: who arrives and who leaves, recorded once');
const usa = G.getEntity('country:USA');
const bal = (usa.facts || []).find((f: any) => f.label === 'Party balance in Congress');
ok(bal?.sourceId === 'congress-legislators' && bal.retrievedAt && /^House of Representatives: 219 Republican, 215 Democrat, 1 independent \(435 of 435 voting seats filled\); Senate: 53 Republican, 45 Democrat, 2 independent/.test(bal.value) && /counted by this terminal/i.test(bal.note || ''),
  'a live “Party balance in Congress” fact, cited to congress-legislators with its retrieval time and labelled as the terminal’s count', bal);
ok(!changes('congress').length, 'the first reading of the list is a silent baseline');
// A new member sworn in and one gone (as on 3 January, written here).
CONGRESS = congress([{ id: { bioguide: 'N000001' }, name: { first: 'Newly', last: 'Elected', official_full: 'Newly Elected' }, bio: {}, terms: [{ type: 'sen', state: 'PA', party: 'Democrat', start: new Date().toISOString().slice(0, 10) }] }], ['S000003']);
moveClock(12 * HOUR); await live();
const cg = changes('congress');
ok(cg.length === 2 && cg.some((c: any) => c.key === 'member:N000001:sen:PA:-' && /Newly Elected \(Democrat\) took office as U\.S\. Senator from Pennsylvania/.test(c.title) && c.entityIds.includes('state:US-PA') && c.importance === 5)
  && cg.some((c: any) => c.key.startsWith('left:member:S000003:sen:') && /is no longer U\.S\. Senator/.test(c.title)), 'one arrival and one departure, each a change about the state and the country', cg.map((c: any) => [c.key, c.title]));
moveClock(12 * HOUR); await live();
ok(changes('congress').length === 2, 'the next run records nothing again (keys per seat and term)');
{ // A fresh database: a member who leaves before the second load is announced (the first load made "nobody gone" the baseline).
  for (const k of ['congress:seats', 'seen:congress', 'seen:congress-exits']) CH.kvSet(k, null);
  const seat = (id: string, state: string) => ({ bioguide: id, name: `Member ${id}`, chamber: 'sen', state, party: 'Democrat', since: '2025-01-03', role: `U.S. Senator from ${state}` });
  const all = Array.from({ length: 10 }, (_, i) => seat(`F00000${i}`, ['PA', 'OH', 'TX', 'CA', 'NY', 'FL', 'IL', 'MI', 'GA', 'NC'][i]));
  const first = A.congressChanges(all), second = A.congressChanges(all.slice(1));
  ok(first.recorded === 0 && second.departures === 1 && changes('congress').some((c: any) => c.key.startsWith('left:member:F000000:sen:PA')), 'on a fresh database, a departure between the first and the second load is recorded, not taken as the baseline', { first, second });
}
{ // A new Congress (3 January): 15 members leave and 15 arrive in one reading (written here). Each is
  // recorded under its state, below the alerts' default threshold (5); one summary for the country and
  // the states concerned carries the news, so a watcher gets one alert, not thirty.
  for (const k of ['congress:seats', 'seen:congress', 'seen:congress-exits']) CH.kvSet(k, null);
  const st = ['PA', 'OH', 'TX', 'CA', 'NY', 'FL', 'IL', 'MI', 'GA', 'NC'];
  const seat = (id: string, i: number) => ({ bioguide: id, name: `Member ${id}`, chamber: i % 3 ? 'rep' : 'sen', state: st[i % 10], district: i % 3 ? 1 + i : undefined, party: 'Democrat', since: '2025-01-03', role: i % 3 ? `U.S. Representative, ${st[i % 10]}-${1 + i}` : `U.S. Senator from ${st[i % 10]}` });
  const old = Array.from({ length: 30 }, (_, i) => seat(`O0000${String(i).padStart(2, '0')}`, i));
  const next = [...old.slice(15), ...Array.from({ length: 15 }, (_, i) => seat(`N0000${String(i).padStart(2, '0')}`, i))];
  const before = new Set(changes('congress').map((c: any) => c.key));
  A.congressChanges(old); const t = A.congressChanges(next);
  const added = changes('congress').filter((c: any) => !before.has(c.key));
  const summary = added.find((c: any) => c.key.startsWith('congress:turnover:'));
  ok(t.recorded === 30 && added.length === 31 && added.filter((c: any) => c !== summary).every((c: any) => c.importance === 3 && /One of 30 arrivals and departures/.test(c.detail))
    && summary?.importance === 6 && summary.entityIds.includes('country:USA') && summary.entityIds.includes('state:US-PA') && added.filter((c: any) => c.importance >= 5).length === 1,
    'thirty arrivals and departures at once: each recorded under its state at importance 3, one summary at 6 for the country and the states (the only one an alert at the default threshold sees)', { recorded: t.recorded, added: added.length, imp: [...new Set(added.map((c: any) => c.importance))], summary: summary && { imp: summary.importance, ents: summary.entityIds.length } });
}

{ // Found late: after the terminal was off (a catch-up run), or while it ran but could not read its
  // sources for longer than an interval (never "any gap": a run a few seconds after its due time is on
  // time); each says which, and matters one point less, and says so.
  const c0 = { key: 'k', kind: 'congress', entityIds: ['country:USA'], title: 't', detail: 'From the list.', sourceId: 'congress-legislators', quality: 'official', importance: 5, at: '2026-11-30T12:00:00Z' };
  const since = RealDate.parse('2026-11-30T10:00:00Z');
  const onTime = A.lateFound({ reason: 'regular', gapMs: 3000, everyMs: 30 * 60_000, lastSuccessAt: since, maxAgeSec: 1, now: 0 }, c0, 'the Congress list');
  const behind = A.lateFound({ reason: 'retry', gapMs: 3 * HOUR, everyMs: 2 * HOUR, lastSuccessAt: since, maxAgeSec: 1, now: 0 }, c0, 'the Congress list');
  const noEvery = A.lateFound({ reason: 'retry', gapMs: 3 * HOUR, lastSuccessAt: since, maxAgeSec: 1, now: 0 }, c0, 'the Congress list');
  const off = A.lateFound({ reason: 'catch-up', gapMs: 3 * HOUR, lastSuccessAt: since, maxAgeSec: 1, now: 0 }, c0, 'the Congress list');
  ok(onTime === c0, 'a regular run 3 seconds after its due time (every 30 minutes) is on time: the change is as found', onTime.detail);
  ok(behind.importance === 4 && behind.detail === 'From the list. Found late: the terminal had not read the Congress list in full since 2026-11-30 10:00 UTC. Importance lowered to 4: found late.',
    'a retry 3 hours after its last success on a 2-hour interval is late: the source unread while the terminal ran, one point less, and the text says the importance kept', behind.detail);
  ok(noEvery === c0, 'the same retry with no interval known (outside a run) is not judged late: then only a catch-up run is', noEvery.detail);
  ok(/Found after the terminal was not running, since 2026-11-30 10:00 UTC\. Importance lowered to 4: found late\.$/.test(off.detail) && off.importance === 4, 'a catch-up run is late: “not running”, one point less', off.detail);
}

// ───────────────────────── 3. Mayors leaving office ─────────────────────────
console.log('Mayors: a mayor who leaves becomes a change');
const rows0 = LP.mayorRows(MAYORS, true);
const paris = rows0.find((r: any) => /Paris/.test(r.cityLabel));
ok(paris && LP.bestPerCity(rows0).some((b: any) => b.best.city === paris.city), 'the fixture’s mayors are in force today');
const futureStart = { ...paris, person: 'Q999777', personLabel: 'Successor Example', start: new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10) };
ok(LP.bestPerCity([...rows0, futureStart]).find((b: any) => b.best.city === paris.city)?.best.person === paris.person, 'a successor named ahead is not the mayor before the start date (written here)');
const ended = { ...paris, end: new Date(Date.now() - DAY).toISOString().slice(0, 10) };
ok(!LP.bestPerCity([ended]).length, 'a term that has ended is not in force');
const d1 = LP.mayorDepartures(LP.bestPerCity(rows0).map((b: any) => b.best), new Date().toISOString());
const succ = { ...paris, person: 'Q999777', personLabel: 'Successor Example', start: new Date().toISOString().slice(0, 10) };
const d2 = LP.mayorDepartures(LP.bestPerCity([...rows0.filter((r: any) => r.city !== paris.city), succ]).map((b: any) => b.best), new Date().toISOString());
const d3 = LP.mayorDepartures(LP.bestPerCity([...rows0.filter((r: any) => r.city !== paris.city), succ]).map((b: any) => b.best), new Date().toISOString());
const exits = changes('leader-exit').filter((c: any) => c.key.startsWith('exit:mayor:'));
ok(d1.recorded === 0 && d2.recorded === 1 && d3.recorded === 0 && exits.length === 1 && /Successor Example/.test(exits[0].title), 'the first load is the baseline; a new mayor records the old one leaving, once', { d1, d2, d3, exits: exits.map((c: any) => c.title) });
{ // Found on the first run after the terminal was off: the departure says so and matters one point less.
  const back = ctxOf(12 * HOUR, { reason: 'catch-up', lastSuccessAt: Date.now() - 3 * DAY, gapMs: 2.5 * DAY });
  const succ2 = { ...succ, person: 'Q999778', personLabel: 'Second Successor', start: new Date().toISOString().slice(0, 10) };
  const d4 = LP.mayorDepartures(LP.bestPerCity([...rows0.filter((r: any) => r.city !== paris.city), succ2]).map((b: any) => b.best), new Date().toISOString(), (c: any) => A.lateFound(back, c, 'the mayors on Wikidata'));
  const late = changes('leader-exit').find((c: any) => /Second Successor/.test(c.title));
  ok(d4.recorded === 1 && late && /Found after the terminal was not running/.test(late.detail) && late.importance === (paris.capital ? 4 : 3), 'a departure found on the first run after the terminal was off is marked late, one point less important', late && { detail: late.detail, importance: late.importance });
}

// ───────────────────────── 4. The leaders watch ─────────────────────────
console.log('Leaders watch: an hourly light query; a holder change reloads the leaders at once');
SC._test.reset(); SC._test.pin(Date.now()); SC._test.only(['live-data', 'leaders-watch']);
A._liveTest.steps([['leaders', 'wikidata', A.loadLeaders]]);
A.startLiveData();
const row = (iso: string, o: string, q: string, start?: string, end?: string) => ({ iso: { value: iso }, o: { value: o }, person: { value: `http://www.wikidata.org/entity/${q}` }, ...(start ? { start: { value: `${start}T00:00:00Z` } } : {}), ...(end ? { end: { value: `${end}T00:00:00Z` } } : {}) });
WATCH_ROWS = Array.from({ length: 320 }, (_, i) => row(`C${String(i).padStart(2, '0')}`, i % 2 ? 'hos' : 'hog', `Q${1000 + i}`, '2020-01-01'));
const watch = () => A.leadersWatch(ctxOf(HOUR));
const lw1 = await watch();
const leaderFetches = count(/p:P35 \?st .*\?startPrec/);
moveClock(HOUR);
const lw2 = await watch();
ok(!lw1.changed && !lw2.changed && count(/BIND\("hos" AS \?o\)/) === 2 && count(/p:P35 \?st .*\?startPrec/) === leaderFetches && !SC.jobStatus('live-data').nextKind?.includes('soon'), 'with the same holders, each hourly run asks only the light query', { lw1: lw1.detail, lw2: lw2.detail });
// A successor entered ahead: a new statement is a change too (the leaders reload, she is not in office yet).
const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
WATCH_ROWS = [...WATCH_ROWS.slice(0, 319), row('C00', 'hog', 'Q5000', tomorrow)];
moveClock(HOUR);
const lw3 = await watch();
ok(lw3.changed, 'a statement added ahead of its start is a change of the statements', lw3.detail);
await SC._test.tick(Date.now() + 5000); await SC._test.idle();
// Her start date arrives: the same statements, another holder in force today. The leaders' copy was
// read moments before, well within its 12 hours.
moveClock(DAY + HOUR);
await live();
const beforeWatch = count(/p:P35 \?st .*\?startPrec/);
const lw4 = await watch();
ok(lw4.changed && /changed/.test(lw4.detail) && SC.jobStatus('live-data').nextKind === 'soon', 'a successor whose start date arrives is a change: the live-data chain is asked to run within seconds', { detail: lw4.detail, next: SC.jobStatus('live-data').nextKind });
await SC._test.tick(Date.now() + 5000); await SC._test.idle();
ok(count(/p:P35 \?st .*\?startPrec/) === beforeWatch + 1, 'and its leaders step reads Wikidata again, though its copy was minutes old (the watch marked it expired)', [beforeWatch, count(/p:P35 \?st .*\?startPrec/)]);
SC._test.reset(); SC._test.unpin();

// ───────────────────────── 5. Conflicts no longer listed ─────────────────────────
console.log('Conflicts: one no longer listed is recorded once, and kept across a restart');
const CONF = LISTS.conflicts;
seed(CONFLICTS_KEY, CONF);
const c1 = await A.loadConflicts(ctxOf(12 * HOUR));
ok(/49 conflicts/.test(c1.detail) && !changes('conflict').length, 'the first reading is a silent baseline', c1.detail);
const gone = CONF.rows[5];
moveClock(13 * HOUR);
await C._test.forget(CONFLICTS_KEY); seed(CONFLICTS_KEY, { ...CONF, rows: CONF.rows.filter((r: any) => r.slug !== gone.slug) });
const c2 = await A.loadConflicts(ctxOf(12 * HOUR));
const del = changes('conflict').filter((c: any) => c.key.startsWith(`conflict:${gone.slug}:delisted:`));
ok(del.length === 1 && /no longer listed as an ongoing armed conflict/.test(del[0].title) && del[0].entityIds.includes(`event:conflict-${gone.slug}`) && G.getEntity(`event:conflict-${gone.slug}`)?.attrs.status === 'no longer listed', 'a conflict missing from the next list: one “no longer listed” change, its profile marked so', { c2: c2.detail, del });
// A restart: the process forgets the profile; the key-value store keeps the lists.
G.entities.delete(`event:conflict-${gone.slug}`); await C._test.forget(CONFLICTS_KEY); moveClock(13 * HOUR);
seed(CONFLICTS_KEY, { ...CONF, rows: CONF.rows.filter((r: any) => r.slug !== gone.slug) });
await A.loadConflicts(ctxOf(12 * HOUR));
ok(changes('conflict').filter((c: any) => c.key.includes(':delisted:')).length === 1 && G.getEntity(`event:conflict-${gone.slug}`)?.attrs.status === 'no longer listed', 'after a restart it is not announced again, and its profile is rebuilt from what was kept');
await C._test.forget(CONFLICTS_KEY); moveClock(13 * HOUR); seed(CONFLICTS_KEY, { ...CONF, rows: CONF.rows.slice(0, 10) });
const c4 = await A.loadConflicts(ctxOf(12 * HOUR));
ok(c4.stale && changes('conflict').filter((c: any) => c.key.includes(':delisted:')).length === 1, 'a list far shorter than the last (a page being rewritten) marks nothing as ended and is reported as not fresh', c4.detail);

// The war job (server/wars.ts) gives a row its sides between two reads of the list: a reload in the same
// process keeps them, because upsertEntity merges a profile's attributes (server/graph.ts).
{
  const id = `event:conflict-${CONF.rows[0].slug}`, now = new Date().toISOString();
  const side = (index: number, letter: string, cid: string, name: string) => ({ index, letter, participants: [{ id: cid, name, role: 'main', depth: 1, former: false }] });
  const e0 = G.getEntity(id);
  e0.attrs = { ...e0.attrs, sides: [side(1, 'A', 'country:TCD', 'Chad'), side(2, 'B', 'country:NER', 'Niger')], sidesFrom: { title: 'Invented war (check)', url: 'https://en.wikipedia.org/w/index.php?title=Invented_war_(check)&oldid=1', revid: 1, revisedAt: now, readAt: now, checkedAt: now } };
  await C._test.forget(CONFLICTS_KEY); moveClock(13 * HOUR); seed(CONFLICTS_KEY, { ...CONF, rows: CONF.rows.slice(0, 10) });
  await A.loadConflicts(ctxOf(12 * HOUR));
  const e = G.getEntity(id);
  ok(e?.attrs.sides?.length === 2 && e.attrs.sidesFrom?.revid === 1 && e.attrs.status === 'ongoing', 'a reload of the list keeps the sides the war job gave a row (its attributes are merged, not replaced)', e?.attrs && { sides: e.attrs.sides?.length, from: e.attrs.sidesFrom, status: e.attrs.status });
}

// ───────────────────────── 6. Elections across New Year ─────────────────────────
console.log('Elections: the calendars survive New Year');
ok(A.calendarYears('2027-01-02').join() === '2026,2027,2028' && A.calendarYears('2027-07-01').join() === '2027,2028', 'last year’s calendar is read until its elections are 150 days past; this year’s and next year’s always', [A.calendarYears('2027-01-02'), A.calendarYears('2027-07-01')]);
const NEXT = fx('elections', 'next-general-elections.wiki');
const nextRows = WE.parseNextElections(NEXT, 2028);
ok(nextRows.length >= 10 && nextRows.every((r: any) => r.date.startsWith('2028') && r.countryId) && nextRows.some((r: any) => r.countryId === 'country:USA' && r.date === '2028-11-07'), 'the List of next general elections gives a year’s elections with full dates (the United States on 7 November 2028)', nextRows.slice(0, 3));
ok(WE.fullDate('{{dts|Jul 2031}}') === undefined && WE.fullDate('{{dts|7 Jan 2030}}') === '2030-01-07' && WE.fullDate('{{dts|2030|1|7}}') === '2030-01-07', 'a date known only to the month gives no row (none is made up)');
setClock('2027-01-02T09:00:00Z');
seed('wp:elections:2026', LISTS.calendar2026); seed('wp:elections:2027', LISTS.calendar2027);
stubs = [wikidata, congressStub, wikipedia, (url) => {
  if (!url.startsWith('https://en.wikipedia.org/')) return undefined;
  const page = new URL(url).searchParams.get('page');
  if (page === '2028 national electoral calendar') return json({ error: { code: 'missingtitle', info: 'The page you specified doesn’t exist.' } });
  if (page === 'List of next general elections') return json({ parse: { title: page, revid: 1, wikitext: NEXT } });
  return undefined;
}];
const e1 = await A.loadElections(ctxOf(12 * HOUR));
const srb = G.getEntity('event:el-2026-12-27-srb-president');
ok(srb && G.relsOfType(srb.id, 'affects', 'out').some((r: any) => r.to === 'country:SRB') && srb.attrs.status === 'outcome-not-recorded', 'on 2 January 2027 the Serbian election of 27 December 2026 keeps its country (last year’s calendar is still read)', srb && { status: srb.attrs.status, affects: G.relsOfType(srb.id, 'affects', 'out').map((r: any) => r.to) });
ok(!e1.stale && /2028: no calendar page yet, \d+ elections from the List of next general elections/.test(e1.detail), 'a 2028 calendar page that does not exist yet is “not published”, not an outage: the run is fresh and the next-elections list stands in', e1.detail);
ok(G.getEntity('event:el-2028-11-07-usa-president-and-parliament')?.sources?.includes('wikipedia-next-elections'), '2028 elections from the list are profiles of their own, citing the list');
ok(!changes('election').length, 'every page read for the first time is a silent baseline (no flood at New Year)');
// The 2027 calendar gains an election (a snap vote called, written here) and moves another.
const cal27 = JSON.parse(JSON.stringify(LISTS.calendar2027));
cal27.rows.push({ date: '2027-03-21', country: 'Netherlands', countryId: 'country:NLD', office: 'House of Representatives', article: '2027 Dutch general election', nonSovereign: false, year: '2027' });
const est = cal27.rows.find((r: any) => r.countryId === 'country:EST'); est.date = '2027-03-14';
moveClock(13 * HOUR); for (const k of ['wp:elections:2026', 'wp:elections:2027']) await C._test.forget(k); seed('wp:elections:2026', LISTS.calendar2026); seed('wp:elections:2027', cal27);
await A.loadElections(ctxOf(12 * HOUR));
const ec = changes('election');
ok(ec.length === 2 && ec.some((c: any) => c.key === 'cal:NLD:2027-03-21:house-of-representatives' && /listed for 21 March 2027/.test(c.title)) && ec.some((c: any) => /Estonia: Parliament election moved from 7 March 2027 to 14 March 2027/.test(c.title)),
  'a newly listed election and a moved one: one change each', ec.map((c: any) => c.title));
moveClock(13 * HOUR); for (const k of ['wp:elections:2026', 'wp:elections:2027']) await C._test.forget(k); seed('wp:elections:2026', LISTS.calendar2026); seed('wp:elections:2027', cal27);
await A.loadElections(ctxOf(12 * HOUR));
ok(changes('election').length === 2, 'the same calendar again records nothing');
{ // The 2027 table rewritten (every office worded anew, so every row is new to the page): each election
  // is recorded below the alerts' threshold, and one summary change announces them together.
  const cal27b = JSON.parse(JSON.stringify(cal27)); for (const r of cal27b.rows) r.office = `National ${r.office}`;
  moveClock(13 * HOUR); for (const k of ['wp:elections:2026', 'wp:elections:2027']) await C._test.forget(k); seed('wp:elections:2026', LISTS.calendar2026); seed('wp:elections:2027', cal27b);
  await A.loadElections(ctxOf(12 * HOUR));
  const added = changes('election').filter((c: any) => !ec.some((x: any) => x.key === c.key));
  const summary = added.filter((c: any) => c.key.startsWith('election-calendar:2027:burst:'));
  const each = added.filter((c: any) => !summary.includes(c));
  ok(summary.length === 1 && summary[0].importance === 5 && /^26 elections newly listed or moved on Wikipedia’s 2027 national electoral calendar$/.test(summary[0].title) && each.length === cal27b.rows.length && each.every((c: any) => c.importance === 3 && /one summary change announces them together/.test(c.detail)),
    'a rewritten calendar table: each election is recorded below the alerts’ threshold, and one summary change (importance 5) announces them', { n: each.length, summary: summary.map((c: any) => [c.title, c.importance]), imp: [...new Set(each.map((c: any) => c.importance))] });
  moveClock(13 * HOUR); for (const k of ['wp:elections:2026', 'wp:elections:2027']) await C._test.forget(k); seed('wp:elections:2026', LISTS.calendar2026); seed('wp:elections:2027', cal27b);
  await A.loadElections(ctxOf(12 * HOUR));
  ok(changes('election').length === ec.length + added.length, 'the rewritten table read again records nothing more');
}

// ───────────────────────── 7. Election night and a fresh start ─────────────────────────
console.log('Election night: checked every few minutes, only revised articles read; a fresh database starts silent');
setClock('2027-01-16T20:00:00Z'); // Nigeria votes on 16 January 2027 (the 2027 calendar)
const BOL = fx('elections', 'bolivia-2025.wiki');
// Each article's latest revision id (unique, as on Wikipedia); an edit gives it a new one.
const revs: Record<string, number> = {}; const titleOfRev = new Map<number, string>(); let contentReads = 0;
const revOf = (t: string) => { if (!revs[t]) { revs[t] = 1000 + titleOfRev.size; titleOfRev.set(revs[t], t); } return revs[t]; };
const edit = (t: string) => { revs[t] = 5000 + titleOfRev.size; titleOfRev.set(revs[t], t); };
const article = (t: string) => (t === '2025 Bolivian general election' ? BOL : `{{Infobox election\n| election_name = ${t}\n| election_date = {{Start date|2027|1|16}}\n}}`);
const wikiCalls: string[] = []; let cutOff = false;
const wikiArticles: Stub = (url) => {
  if (!url.startsWith('https://en.wikipedia.org/')) return undefined;
  wikiCalls.push(url);
  const u = new URL(url);
  // Content is asked by revision id; the revision check by title. `cutOff`: a grouped answer stops after
  // its first revision, as Wikipedia's does when it would pass 8 MB.
  const asked = (u.searchParams.get('revids') || '').split('|').filter(Boolean).map(Number);
  const byRev = cutOff ? asked.slice(0, 1) : asked;
  const titles = byRev.length ? byRev.map((r) => titleOfRev.get(r)!) : (u.searchParams.get('titles') || '').split('|').filter(Boolean);
  const content = /content/.test(u.searchParams.get('rvprop') || '');
  if (content) contentReads += titles.length;
  return json({ query: { pages: titles.map((t, i) => ({ pageid: i + 1, title: t, revisions: [{ revid: byRev[i] ?? revOf(t), timestamp: '2027-01-16T19:00:00Z', ...(content ? { slots: { main: { content: article(t) } } } : {}) }] })) } });
};
stubs = [wikiArticles];
// A completed election from before (a national result) that a first start would otherwise announce.
const bol = G.upsertEntity({ id: 'event:test-bol-2025', type: 'event', name: '2025 Bolivian general election', depth: 'baseline', facts: [], attrs: { category: 'election', date: '2026-12-20', endDate: '2026-12-20', status: 'outcome-not-recorded', article: '2025 Bolivian general election' }, sources: ['wikipedia-elections'] });
G.setLiveRels('test-bol', [{ from: bol.id, to: 'country:BOL', type: 'affects' }]);
{ // The live-data chain's calendar step has not loaded in this process (Wikipedia refused it): results
  // read now are no baseline, or every result of the elections loaded later would arrive as news.
  const at = new Date().toISOString();
  A.liveStatus['elections'] = { ok: false, at, detail: 'offline check: the calendars were not read' };
  A.liveStatus['local-elections'] = { ok: true, at, detail: 'offline check' };
  const n0 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
  ok(n0.recorded === 0 && CH.kvGet('seen:elections', null) === null && !changes('election').some((c: any) => c.key.startsWith('election:')),
    'with the national calendars not loaded yet, the first run of a fresh database records nothing and takes no baseline (it is taken once every election is loaded)', { recorded: n0.recorded, seen: CH.kvGet('seen:elections', null) });
  A.liveStatus['elections'] = { ok: true, at, detail: 'offline check' };
}
const n1 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
ok(n1.night >= 1 && n1.nextInMs && n1.nextInMs <= 10 * 60_000, 'with an election on polling day, the run asks to run again within 10 minutes', { night: n1.night, nextInMs: n1.nextInMs });
ok(n1.recorded === 0 && G.getEntity('event:test-bol-2025').attrs.status === 'completed' && !changes('election').some((c: any) => c.key.startsWith('election:')), 'a fresh database: the first run is a silent baseline that includes the national result already declared', { recorded: n1.recorded });
const reads1 = contentReads;
ok(!wikiCalls.some((u) => (new URL(u).searchParams.get('revids') || '').split('|').length > 10), 'article texts are asked for at most 10 revisions to a request (Wikipedia cuts an answer off at 8 MB)', wikiCalls.map((u) => (new URL(u).searchParams.get('revids') || '').split('|').length).sort((a, b) => b - a)[0]);
moveClock(5 * 60_000);
const n2 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
ok(contentReads === reads1 && n2.read === 0 && n2.checked >= 1 && !n2.changed, 'five minutes later, nothing revised: only the revision ids are asked for, no article is downloaded', { contentReads, reads1, n2: n2.detail });
const nga = [...G.entities.values()].find((e: any) => e.attrs?.category === 'election' && e.attrs?.date === '2027-01-16' && G.relsOfType(e.id, 'affects', 'out').some((r: any) => r.to === 'country:NGA'));
edit(nga.attrs.article || E.articleOf(nga));
moveClock(5 * 60_000);
const n3 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
ok(contentReads === reads1 + 1 && n3.read === 1 && n3.changed, 'an article edited since: that one article is read again', { contentReads, n3: n3.detail });
{ // Election night: an article revised again and again keeps one copy, replaced each time (a copy per
  // revision would hold hundreds of megabytes of the big US articles in memory and on disk).
  const cacheDir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); const files = () => fs.readdirSync(cacheDir).length;
  const ngaTitle = nga.attrs.article || E.articleOf(nga); const filesBefore = files(), readsBefore = contentReads;
  for (let k = 0; k < 4; k++) { edit(ngaTitle); moveClock(5 * 60_000); await E.refreshElectionDetails(ctxOf(30 * 60_000)); }
  ok(contentReads === readsBefore + 4 && files() === filesBefore, 'an article revised four more times is read four more times, and its one stored copy is replaced each time', { reads: contentReads - readsBefore, files: [filesBefore, files()] });
  // Three articles revised at once, and Wikipedia's grouped answer cut off after the first: the other
  // two are asked for one by one, and every one is read.
  const three = Object.keys(revs).filter((t) => t !== ngaTitle && t !== '2025 Bolivian general election').slice(0, 3);
  for (const t of three) edit(t);
  cutOff = true; const callsBefore = wikiCalls.length; moveClock(5 * 60_000);
  const nc = await E.refreshElectionDetails(ctxOf(30 * 60_000)); cutOff = false;
  const contentCalls = wikiCalls.slice(callsBefore).filter((u) => /content/.test(new URL(u).searchParams.get('rvprop') || ''));
  ok(three.length === 3 && nc.read === 3 && !nc.stale && contentCalls.length === 3 && (new URL(contentCalls[0]).searchParams.get('revids') || '').split('|').length === 3, 'an answer cut off part-way: the revisions missing from it are asked for one by one, and all three are read', { read: nc.read, stale: nc.stale, detail: nc.detail, calls: contentCalls.length });
}
{ // A restart while Wikipedia does not answer: the results read before stay, labelled as an older read.
  E._electionsTest.restart();
  const b = G.getEntity('event:test-bol-2025'); const { election: _gone, ...rest } = b.attrs; b.attrs = { ...rest, status: 'outcome-not-recorded' };
  stubs = []; // every request fails
  moveClock(5 * 60_000);
  const n4 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
  const el = G.getEntity('event:test-bol-2025').attrs;
  ok(n4.stale && n4.read === 0 && el.status === 'completed' && el.election?.stale === true && el.election?.fetchedAt && n4.fetchedAt && /shown from the revision read before/.test(n4.detail) && n4.recorded === 0,
    'after a restart with Wikipedia not answering, each election keeps the result of the revision read before, from its stored copy, labelled as an older read; the run is stale and retried', { detail: n4.detail, status: el.status, stale: el.election?.stale, fetchedAt: n4.fetchedAt });
  stubs = [wikiArticles]; moveClock(5 * 60_000);
  const n5 = await E.refreshElectionDetails(ctxOf(30 * 60_000));
  ok(!n5.stale && n5.read === 0 && G.getEntity('event:test-bol-2025').attrs.election?.stale === false, 'when Wikipedia answers again, the same revision is confirmed as the latest without being downloaded again', n5.detail);
}
ok(E.electionPhase('2027-01-16', undefined, '2027-01-15') === 'night' && E.electionPhase('2027-01-16', undefined, '2027-01-19') === 'night' && E.electionPhase('2027-01-16', undefined, '2027-01-20') === 'hot' && E.nightCadence(['polling']) === 5 * 60_000 && E.nightCadence(['night']) === 10 * 60_000 && E.nightCadence(['cold']) === undefined,
  'election night runs from the day before polling day to three days after: every 5 minutes while counting, 10 around it');

// ───────────────────────── 8. Prediction markets ─────────────────────────
console.log('Prediction markets: lists read to the end, odds changes recorded once');
const pmPages: Record<string, number> = { elections: 4, 'world-elections': 1, politics: 2 };
const pmEvent = (tag: string, i: number) => ({ id: `${tag}-${i}`, title: `Test ${tag} market ${i}`, slug: `t-${tag}-${i}`, markets: [{ outcomes: '["Yes","No"]', outcomePrices: '["0.4","0.6"]', groupItemTitle: `Candidate ${i}` }] });
let pmReads = 0; const pmUrls: string[] = [];
const pmFetch = async (url: string) => { pmReads++; pmUrls.push(url); const u = new URL(url); const tag = u.searchParams.get('tag_slug')!; const page = Number(u.searchParams.get('offset')) / 100; const full = pmPages[tag] ?? 0; const n = page < full - 1 ? 100 : page === full - 1 ? 37 : 0; return Array.from({ length: n }, (_, i) => pmEvent(tag, page * 100 + i)); };
const pl = await PM.readPolymarket(pmFetch);
ok(pmReads === 7 && pl.events === 337 + 37 + 137 && !pl.truncated && pmUrls.every((u) => /limit=100&/.test(u)) && pmUrls.some((u) => /tag_slug=politics/.test(u)) && !pmUrls.some((u) => /us-elections/.test(u)),
  'Polymarket: pages of 100 (its cap) are read until a shorter one, for the elections, world-elections and politics tags', { pmReads, events: pl.events });
pmPages.politics = 25; pmReads = 0;
const plCap = await PM.readPolymarket(pmFetch);
ok(plCap.truncated && pmReads === 4 + 1 + 20, 'a tag with more pages than the cap stops at 20 pages and says the list was cut', { pmReads, truncated: plCap.truncated });
const fr = G.upsertEntity({ id: 'event:test-fr-odds', type: 'event', name: '2027 French presidential election', depth: 'baseline', facts: [], attrs: { category: 'election', date: '2027-04-11', office: 'President', status: 'scheduled' }, sources: [] });
G.setLiveRels('test-fr-odds', [{ from: fr.id, to: 'country:FRA', type: 'affects' }]);
{ // Kalshi: the whole catalogue (no markets), then markets only for the events matched to a followed election.
  const KAL = JSON.parse(fx('markets', 'kalshi.json'));
  const bare = (e: any) => { const { markets: _m, ...rest } = e; return rest; };
  // Three pages as the catalogue answers (written here): sports, then politics that names no election,
  // then the election events (the fixture's French presidential race, a Georgia Senate race of 2026).
  const PAGES: Record<string, { events: any[]; cursor: string }> = {
    '': { events: Array.from({ length: 200 }, (_, i) => ({ event_ticker: `KXGAME-${i}`, series_ticker: 'KXGAME', title: `Who wins game ${i}?`, category: 'Sports' })), cursor: 'p2' },
    p2: { events: Array.from({ length: 150 }, (_, i) => ({ event_ticker: `KXBILL-${i}`, title: `Will bill ${i} pass the Senate?`, category: 'Politics' })), cursor: 'p3' },
    p3: { events: [...KAL.events.map(bare), { event_ticker: 'KXGASEN-26', title: 'Who will win the 2026 Georgia Senate race?', sub_title: 'Nov 3, 2026', category: 'Elections' }], cursor: '' },
  };
  const kUrls: string[] = []; let refuse: ((u: URL) => string | undefined) | undefined;
  const kalshiFake = async (url: string) => {
    kUrls.push(url); const u = new URL(url);
    const why = refuse?.(u); if (why) throw new Error(why);
    if (u.pathname.endsWith('/events')) { const page = PAGES[u.searchParams.get('cursor') || '']; if (!page) throw new Error('400 from api.elections.kalshi.com: invalid cursor'); return page; }
    const ev = KAL.events.find((e: any) => e.event_ticker === decodeURIComponent(u.pathname.split('/').at(-1)!));
    if (!ev) throw new Error('404 from api.elections.kalshi.com: not found');
    return { event: ev, markets: [] };
  };
  const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
  const kalReset = async () => {
    for (const k of ['pm:kalshi:catalogue:v1', PM.KALSHI_LIST_KEY, PM.KALSHI_OLD_KEY]) { await C._test.forget(k); fs.rmSync(cacheFile(k), { force: true }); }
    for (const k of ['pm:kalshi:catalogue-part', 'pm:kalshi:reads', 'pm:kalshi:followed']) CH.kvSet(k, null);
    kUrls.length = 0; refuse = undefined;
  };
  const catalogueUrls = () => kUrls.filter((u) => /\/events\?/.test(u)), nestedUrls = () => kUrls.filter((u) => /\/events\/[^?]+\?with_nested_markets=true$/.test(u));
  // A read that throws is reported by the checks below (as a failed read), not as a crash of this file.
  const readK = (f: any, o?: any): Promise<any> => PM.readKalshi(f, o).catch((e: any) => ({ markets: [], truncated: false, pages: 0, events: 0, kalshi: { step: 'failed', error: e.message, catalogue: {}, matched: 0, marketsRead: 0, neverRead: 0 } }));
  const detailOf = (k: any) => { try { return PM.kalshiDetail(k.kalshi); } catch (e: any) { return `no detail: ${k.kalshi?.error || e.message}`; } };
  await kalReset();
  const k1 = await readK(kalshiFake);
  ok(k1.kalshi.step === 'complete' && k1.kalshi.catalogue.pages === 3 && k1.kalshi.catalogue.read === 353 && k1.kalshi.catalogue.kept === 152 && !k1.truncated
    && catalogueUrls().length === 3 && catalogueUrls().every((u) => /status=open&limit=200/.test(u) && !/with_nested_markets/.test(u)),
  'Kalshi: the catalogue is read without markets, 200 events a page, cursor after cursor to the last (three pages); the election and politics events are kept', k1.kalshi);
  ok(k1.kalshi.matched === 1 && nestedUrls().length === 1 && /\/events\/PRESFRANCE-27\?/.test(nestedUrls()[0]) && k1.markets.length === 1 && k1.markets[0].id === 'PRESFRANCE-27' && k1.markets[0].outcomes.length === 3 && !!k1.markets[0].updatedAt,
    'markets are read only for the event matched to a followed election (the French race on the last page), by event, with the time they were read', { matched: k1.kalshi.matched, nested: nestedUrls() });
  ok(/^Kalshi: catalogue read to its end \(152 election and politics events of 353 open, 3 pages\); markets read for 1 of 1 matched$/.test(detailOf(k1)), 'the job says what it read', detailOf(k1));
  await kalReset();
  const k2 = await readK(kalshiFake, { cap: 2 });
  ok(k2.truncated && k2.kalshi.catalogue.pages === 2 && k2.kalshi.catalogue.read === 350 && /catalogue cut at its cap of 2 pages after 350 events/.test(detailOf(k2)), 'a catalogue longer than its cap stops there: marked as cut, with the count read', detailOf(k2));
  // A part-read: Kalshi refuses the second page (as it does after 30–40 requests in a row).
  await kalReset();
  await readK(kalshiFake); // a complete catalogue is held
  refuse = (u) => (u.searchParams.get('cursor') === 'p2' ? '429 from api.elections.kalshi.com: too many requests' : undefined); kUrls.length = 0;
  const k3 = await readK(kalshiFake, { maxAgeSec: 0 });
  ok(k3.kalshi.step === 'part' && k3.kalshi.part?.pages === 1 && /^429 /.test(k3.kalshi.part?.error || '') && CH.kvGet('pm:kalshi:catalogue-part', null)?.cursor === 'p2' && k3.kalshi.catalogue.kept === 152,
    'Kalshi refusing part-way: the read stops, its cursor is kept for the retry, and the last complete catalogue stays the one matched against', k3.kalshi);
  ok(k3.kalshi.matched === 1 && k3.markets.some((m: any) => m.id === 'PRESFRANCE-27') && /catalogue read part-way \(1 page, 200 events since .*; stopped: 429 .*\), continued from there on the retry; matched meanwhile against the catalogue of/.test(detailOf(k3)),
    'an event on a page the part-read did not reach is still matched and its markets kept (nothing is dropped because a part-read did not list it)', detailOf(k3));
  refuse = undefined; kUrls.length = 0;
  const k4 = await readK(kalshiFake, { maxAgeSec: 0 });
  ok(k4.kalshi.step === 'complete' && /cursor=p2/.test(catalogueUrls()[0] || '') && catalogueUrls().length === 2 && k4.kalshi.catalogue.pages === 3 && k4.kalshi.catalogue.read === 353 && CH.kvGet('pm:kalshi:catalogue-part', null) === null,
    'the retry continues from the kept cursor (two requests, not three) and completes the catalogue', { urls: catalogueUrls(), k: k4.kalshi.catalogue });
  // A cursor Kalshi no longer takes: the next read starts again from the first page.
  CH.kvSet('pm:kalshi:catalogue-part', { cursor: 'gone', pages: 1, read: 200, events: [], since: new Date().toISOString(), error: 'x' }); kUrls.length = 0;
  const k5 = await readK(kalshiFake, { maxAgeSec: 0 }); kUrls.length = 0;
  const k6 = await readK(kalshiFake, { maxAgeSec: 0 });
  ok(k5.kalshi.step === 'part' && /cursor was refused/.test(k5.kalshi.part?.error || '') && k6.kalshi.step === 'complete' && !/cursor=/.test(catalogueUrls()[0] || 'x') && k6.kalshi.catalogue.pages === 3, 'a refused cursor: the retry reads the catalogue again from its first page', [k5.kalshi.part, catalogueUrls()[0]]);
  // Nothing but empty pages is no catalogue: the last complete one stays in use; with none, the read fails.
  const k7 = await readK(async (url: string) => (/\/events\?/.test(url) ? { cursor: '', events: [] } : kalshiFake(url)), { maxAgeSec: 0 });
  ok(k7.kalshi.step === 'part' && /empty answer/.test(k7.kalshi.part?.error || '') && k7.kalshi.catalogue.kept === 152 && k7.kalshi.matched === 1, 'an empty answer is a failure: the last complete catalogue stays in use', k7.kalshi);
  await kalReset();
  let empty: any; try { await PM.readKalshi(async () => ({ cursor: '', events: [] })); } catch (e) { empty = e; }
  ok(/could not be read \(1 page with no election or politics event \(an empty answer\)\)/.test(String(empty?.message)), 'with no catalogue held, an empty answer fails the read (the list held stays in use)', String(empty?.message));

  // The job, on the scheduler's run: a part-read is not fresh (tried again soon); markets for new matches only.
  await kalReset();
  const kalshiStub = async (url: string) => { if (!url.startsWith('https://api.elections.kalshi.com/')) return undefined; try { return json(await kalshiFake(url)); } catch (e: any) { const st = Number(String(e.message).slice(0, 3)); return json({ error: e.message }, st >= 400 ? st : 500); } };
  stubs = [kalshiStub];
  await C._test.forget('pm:polymarket:lists:v2'); seed('pm:polymarket:lists:v2', { markets: [], truncated: false, pages: 3, events: 0 });
  PM.startPredictionMarkets();
  const j1 = await SC.runJobNow('market-lists');
  ok(j1.lastOutcome === 'fresh' && /Kalshi: catalogue read to its end \(152 election and politics events of 353 open, 3 pages\); markets read for 1 of 1 matched/.test(j1.detail) && j1.counts.kalshi === 1 && j1.counts.kalshiCatalogue === 152,
    'the market-lists job reads the catalogue and the matched markets with nobody asking, and keeps the list pages read', [j1.lastOutcome, j1.detail]);
  CH.kvSet('pm:kalshi:catalogue-part', { cursor: 'p2', pages: 1, read: 200, events: [], since: new Date().toISOString(), error: '429 from api.elections.kalshi.com' });
  refuse = (u) => (u.searchParams.get('cursor') === 'p2' ? '429 from api.elections.kalshi.com: too many requests' : undefined);
  const j2 = await SC.runJobNow('market-lists');
  ok(j2.lastOutcome === 'stale' && j2.nextKind === 'retry' && /catalogue read part-way/.test(j2.detail) && (await PM.allMarkets()).status.kalshi.count === 1, 'a part-read makes the run not fresh (the scheduler tries again within minutes); the list keeps the matched markets', [j2.lastOutcome, j2.nextKind, j2.detail]);
  refuse = undefined;
  // A live-data run that changes the elections followed asks for a run soon; one that changes nothing does not.
  SC.registerJob({ id: 'live-data', label: 'Leaders, Congress, mayors, conflicts and elections', group: 'politics', everyMs: 12 * HOUR, sourceIds: [], run: async () => ({}) });
  await SC.runJobNow('market-lists'); // completes the catalogue: no run is pending
  await SC.runJobNow('live-data');
  const quiet = SC.jobStatus('market-lists').nextKind;
  const de = G.upsertEntity({ id: 'event:test-de-odds', type: 'event', name: '2029 German federal election', depth: 'baseline', facts: [], attrs: { category: 'election', date: '2029-09-23', office: 'Parliament', status: 'scheduled' }, sources: [] });
  G.setLiveRels('test-de-odds', [{ from: de.id, to: 'country:DEU', type: 'affects' }]);
  await SC.runJobNow('live-data');
  ok(quiet !== 'soon' && SC.jobStatus('market-lists').nextKind === 'soon', 'a live-data run that adds an election followed asks the market-lists job to run soon (and one that changes nothing does not)', [quiet, SC.jobStatus('market-lists').nextKind]);
  G.setLiveRels('test-de-odds', []);

  // The upgrade: the previous version's list stands in until the first build, and the odds do not move.
  await kalReset(); stubs = [kalshiStub];
  seed(PM.KALSHI_OLD_KEY, { markets: PM.normalizeKalshi(KAL.events), truncated: false, pages: 40, events: 7400 }, new Date(Date.now() - 2 * HOUR).toISOString());
  CH.kvSet('odds:state', {});
  const oddsBefore = await PM.refreshOdds(undefined, kalshiFake); // the odds as the previous version last saw them (first sight)
  const held0 = await PM.allMarkets();
  const up1 = await PM.refreshOdds(undefined, kalshiFake);
  ok(oddsBefore.recorded === 0 && !!CH.kvGet('odds:state', {})[fr.id] && held0.status.kalshi.ok && held0.status.kalshi.stale === true && held0.status.kalshi.count === 1 && up1.recorded === 0,
    'after the upgrade, until the first build, the list the previous version kept stands in (labelled older): no odds change', [held0.status.kalshi, up1.recorded]);
  await SC.runJobNow('market-lists');
  const held1 = await PM.allMarkets();
  const up2 = await PM.refreshOdds(undefined, kalshiFake);
  ok(held1.status.kalshi.ok && !held1.status.kalshi.stale && held1.status.kalshi.count === 1 && up2.recorded === 0 && CH.recentChanges({ kinds: ['odds'], limit: 50 }).length === 0,
    'the first build after the upgrade replaces it with the same markets: the first runs after the upgrade record no odds change', [held1.status.kalshi, up2.recorded]);
  // The same upgrade, but Kalshi refuses part-way through the first catalogue (as it did live, after 37 pages):
  // with no complete catalogue yet, a market of the list held whose event the part-read did not reach (the
  // French race, on the last page) stays in the list; the odds do not move while the catalogue is finished.
  await kalReset(); stubs = [kalshiStub];
  seed(PM.KALSHI_OLD_KEY, { markets: PM.normalizeKalshi(KAL.events), truncated: false, pages: 40, events: 7400 }, new Date(Date.now() - 2 * HOUR).toISOString());
  CH.kvSet('odds:state', {});
  await PM.refreshOdds(undefined, kalshiFake); // the odds as the previous version last saw them
  refuse = (u) => (u.searchParams.get('cursor') === 'p3' ? '429 from api.elections.kalshi.com: too many requests' : undefined);
  const partUp = await SC.runJobNow('market-lists');
  const heldP = await PM.allMarkets();
  const upP = await PM.refreshOdds(undefined, kalshiFake);
  refuse = undefined;
  ok(partUp.lastOutcome === 'stale' && /catalogue read part-way \(2 pages/.test(partUp.detail) && heldP.status.kalshi.ok && !heldP.status.kalshi.stale && heldP.markets.some((m: any) => m.platform === 'kalshi' && m.id === 'PRESFRANCE-27') && upP.recorded === 0,
    'a first catalogue after the upgrade that Kalshi stops part-way keeps the held list’s markets it has not reached: the French race stays, and no odds change', [partUp.lastOutcome, heldP.status.kalshi, upP.recorded]);

  // The odds job: it waits for the lists job's first run since the start, never compares odds read from
  // another set of platforms, and matching a long catalogue pauses so the server keeps answering.
  console.log('Election odds: the lists first, one set of platforms, a long catalogue matched in parts');
  SC._test.only([]); // nothing starts by itself here: each run is asked for
  // Made-up prices for the French race (written for this check): Polymarket's, and Kalshi's once it lists the race.
  const polyFr = { platform: 'polymarket', id: 'fr27-check', title: 'Who will win the 2027 French presidential election?', url: 'https://polymarket.com/event/fr27-check', volume: 900_000, volumeUnit: 'USD',
    outcomes: [{ name: 'Jordan Bardella', probability: 0.36, volume: 500_000 }, { name: 'Édouard Philippe', probability: 0.30, volume: 400_000 }] };
  let kalshiPrices: Record<string, number> | null = null; // null: Kalshi has no market for the race
  const kalFrEvent = () => ({ event_ticker: 'PRESFRANCE-27', title: 'Who will win the 2027 French presidential election?', category: 'Elections',
    markets: Object.entries(kalshiPrices || {}).map(([name, p]) => ({ yes_sub_title: name, last_price_dollars: String(p), volume_fp: '900000', status: 'active' })) });
  const oddsRead = async (url: string) => {
    if (url.startsWith('https://gamma-api.polymarket.com/events?id=')) return [{ id: polyFr.id, title: polyFr.title, slug: polyFr.id, volume: polyFr.volume, markets: polyFr.outcomes.map((o) => ({ outcomes: '["Yes","No"]', outcomePrices: JSON.stringify([String(o.probability), String(+(1 - o.probability).toFixed(2))]), groupItemTitle: o.name, volumeNum: o.volume })) }];
    if (/^https:\/\/api\.elections\.kalshi\.com\/trade-api\/v2\/events\/PRESFRANCE-27\?/.test(url)) return { event: kalFrEvent() };
    return undefined;
  };
  const oddsStub = async (url: string) => { const r = await oddsRead(url); return r ? json(r) : undefined; };
  const reseed = async (key: string, payload?: unknown) => { await C._test.forget(key); fs.rmSync(cacheFile(key), { force: true }); if (payload) { seed(key, payload); await C._test.forget(key); } };
  const setLists = async (withKalshi: boolean) => {
    await reseed('pm:polymarket:lists:v2', { markets: [polyFr], truncated: false, pages: 1, events: 1 });
    await reseed(PM.KALSHI_OLD_KEY);
    await reseed(PM.KALSHI_LIST_KEY, withKalshi ? { markets: PM.normalizeKalshi([kalFrEvent()]), truncated: false, pages: 1, events: 1 } : undefined);
  };
  const frOdds = () => CH.kvGet('odds:state', {})[fr.id];
  const oddsChanges = () => CH.recentChanges({ kinds: ['odds'], limit: 50 }).filter((c: any) => c.entityIds.includes(fr.id)).length;
  {
    CH.kvSet('odds:state', {}); const before = oddsChanges();
    await setLists(false);
    const d1 = await PM.refreshOdds(undefined, oddsRead); // first sight: Polymarket alone
    const st1 = frOdds();
    setClock('2027-01-17T20:00:00Z'); kalshiPrices = { 'Édouard Philippe': 0.6, 'Jordan Bardella': 0.2 }; await setLists(true);
    const d2 = await PM.refreshOdds(undefined, oddsRead); // a day later Kalshi lists the race: the weighted price shifts
    const st2 = frOdds();
    setClock('2027-01-17T21:00:00Z'); kalshiPrices = null; await setLists(false);
    const d3 = await PM.refreshOdds(undefined, oddsRead); // and its market is gone again
    const st3 = frOdds();
    ok(d1.recorded === 0 && d2.recorded === 0 && d3.recorded === 0 && oddsChanges() === before && st1?.platforms?.join() === 'polymarket' && st2?.platforms?.join() === 'kalshi,polymarket' && st2.names[st2.fav] === 'Édouard Philippe' && st3?.platforms?.join() === 'polymarket' && st3.names[st3.fav] === 'Jordan Bardella',
      'a Kalshi market matched a day after the race was first seen (and gone again later) moves the weighted price but records no odds change: the reference is read again from the new set of platforms', { recorded: [d1.recorded, d2.recorded, d3.recorded], st1, st2, st3 });
    ok(/Kalshi not compared \(/.test(d1.detail) && !/list unavailable/.test(d1.detail + d2.detail + d3.detail), 'without Kalshi’s list the detail says Kalshi was not compared, and why; never “list unavailable”', d1.detail);
  }
  { // After a restart, before the lists job's first run: waiting, nothing seeded; asked again once it has run.
    PM._test.restart(); CH.kvSet('odds:state', {}); kalshiPrices = { 'Jordan Bardella': 0.34, 'Édouard Philippe': 0.27 }; await setLists(true);
    stubs = [oddsStub, kalshiStub];
    const w1 = await SC.runJobNow('prediction-markets');
    const rest = String(w1.detail).replace('Waiting for Prediction-market lists: ', '');
    ok(w1.state === 'waiting' && w1.lastOutcome === 'waiting' && w1.waitingOn?.id === 'market-lists' && String(w1.detail).split('Waiting for Prediction-market lists:').length === 2 && String(w1.detail).startsWith('Waiting for Prediction-market lists: ') && !/waiting for/i.test(rest) && !w1.lastError && !frOdds(),
      'before the lists job’s first run since the start, the odds job is “waiting” (not failed), says so once, and seeds nothing', { state: w1.state, detail: w1.detail, seeded: !!frOdds() });
    await SC.runJobNow('market-lists');
    const asked = SC.jobStatus('prediction-markets');
    const w2 = await SC.runJobNow('prediction-markets');
    ok(asked.nextKind === 'soon' && Date.parse(asked.nextAt) - Date.now() <= 2000 && w2.lastOutcome === 'fresh' && !w2.waitingOn && frOdds()?.platforms?.join() === 'kalshi,polymarket',
      'when the lists job’s run ends, the odds job is asked to run within a second, and its run compares both platforms', { asked: [asked.nextKind, asked.nextAt], w2: [w2.lastOutcome, w2.detail], odds: frOdds() });
  }
  { // A lists run that could not read Kalshi at all: the odds job does not wait for ever, and compares Polymarket alone.
    PM._test.restart(); await kalReset(); CH.kvSet('odds:state', {}); await setLists(false);
    stubs = [oddsStub, kalshiStub]; refuse = () => '503 from api.elections.kalshi.com: service unavailable';
    const lists = await SC.runJobNow('market-lists');
    const f1 = await SC.runJobNow('prediction-markets');
    refuse = undefined;
    ok(/Kalshi unavailable/.test(lists.detail) && f1.lastOutcome === 'fresh' && /Kalshi not compared/.test(f1.detail) && frOdds()?.platforms?.join() === 'polymarket',
      'after a lists run that could not read Kalshi, the odds job compares Polymarket alone (a Kalshi outage never stops the odds)', { lists: lists.detail, f1: [f1.lastOutcome, f1.detail], odds: frOdds() });
  }
  { // After a start the elections can come later than the first odds runs (live, 8 Dec 2026: Wikipedia asked
    // the terminal to wait, 0 elections at 04:11 and every election's reference wiped). An election not
    // loaded keeps its reference; one loaded and over drops it.
    const past = G.upsertEntity({ id: 'event:test-odds-past', type: 'event', name: '2025 election (check)', depth: 'baseline', facts: [], attrs: { category: 'election', date: '2025-01-10', status: 'held' } });
    const kept = { fav: 'a', favName: 'A', probs: { a: 0.6 }, names: { a: 'A' }, at: '2026-12-01T00:00:00Z', platforms: ['polymarket'], basis: { a: ['polymarket|M|A'] } };
    CH.kvSet('odds:state', { ...CH.kvGet('odds:state', {}), 'event:test-odds-unloaded': kept, [past.id]: kept });
    await PM.refreshOdds(undefined, oddsRead);
    const s = CH.kvGet('odds:state', {});
    ok(s['event:test-odds-unloaded']?.probs?.a === 0.6 && !s[past.id] && !!s[fr.id], 'an election not loaded (yet) keeps its odds reference through an odds run; one loaded and over drops it', Object.keys(s));
  }
  { // What the lists job says when nothing is matched.
    const cat0 = { at: '2027-01-16T20:00:00Z', pages: 3, read: 353, kept: 152, truncated: false };
    const said = (followed: number) => PM.kalshiDetail({ catalogue: cat0, step: 'complete', matched: 0, marketsRead: 0, neverRead: 0, followed });
    ok(/; no election followed yet$/.test(said(0)) && /; none of the 12 elections followed has a Kalshi event$/.test(said(12)) && /; the election followed has no Kalshi event$/.test(said(1)) && ![0, 1, 12].some((n) => /0 of 0/.test(said(n))),
      'nothing matched: “no election followed yet”, or “none of the N elections followed has a Kalshi event” (never “0 of 0 matched”)', [said(0), said(12)]);
    await kalReset();
    const noRace = async (url: string) => { const u = new URL(url); if (u.pathname.endsWith('/events')) return { events: [...PAGES[''].events, ...PAGES.p2.events], cursor: '' }; throw new Error('404 from api.elections.kalshi.com: not found'); };
    const k0 = await readK(noRace); const nf = PM.followedElections().length;
    ok(k0.kalshi.matched === 0 && k0.kalshi.followed === nf && nf > 1 && detailOf(k0).endsWith(`; none of the ${nf} elections followed has a Kalshi event`), 'a catalogue with no event for the elections followed says so, with their number', detailOf(k0));
  }
  { // Matching a long catalogue pauses every 250 events (9,040 events live), and still finds the race.
    const many = Array.from({ length: 9000 }, (_, i) => ({ t: `KXGAME-${i}`, title: `Who wins game ${i}?`, cat: 'Sports' }));
    let pauses = 0;
    const m9 = await PM.kalshiMatches([...many, { t: 'PRESFRANCE-27', title: 'Who will win the 2027 French presidential election?', cat: 'Elections' }], PM.followedElections().map((f: any) => f.input), async () => { pauses++; });
    ok(pauses >= 36 && m9.join() === 'PRESFRANCE-27', 'matching 9,000 catalogue events pauses at least 36 times (every 250 events), and still finds the race', { pauses, m9 });
  }
  stubs = []; SC._test.reset({ keepKv: true });
}
const cand = (name: string, p: number) => ({ name, combined: p, prices: [{ platform: 'polymarket', url: 'https://polymarket.com/event/x', market: 'm' }] });
const o1 = PM.oddsChange(fr, [cand('Jordan Bardella', 0.36), cand('Édouard Philippe', 0.30)], undefined, '2027-01-16T20:00:00Z');
const o2 = PM.oddsChange(fr, [cand('Jordan Bardella', 0.37), cand('Édouard Philippe', 0.31)], o1.next, '2027-01-16T20:15:00Z');
const o3 = PM.oddsChange(fr, [cand('Édouard Philippe', 0.41), cand('Jordan Bardella', 0.33)], o2.next, '2027-01-16T20:30:00Z');
const o4 = PM.oddsChange(fr, [cand('Édouard Philippe', 0.42), cand('Jordan Bardella', 0.32)], o3.next, '2027-01-16T20:45:00Z');
ok(!o1.change && !o2.change && o3.change && /Édouard Philippe now the prediction-market favourite \(41%, ahead of Jordan Bardella at 33%\)/.test(o3.change.title) && o3.change.kind === 'odds' && o3.change.importance === 5 && o3.change.entityIds.includes('country:FRA') && /Traders’ prices on Polymarket/.test(o3.change.detail) && !o4.change,
  'the first sight is a baseline; a one-point drift is nothing; a change of favourite is one change (election and place as entities, traders’ prices with platform and time); holding it is nothing more', { o3: o3.change?.title, o4: !!o4.change });
const o5 = PM.oddsChange(fr, [cand('Édouard Philippe', 0.53), cand('Jordan Bardella', 0.32)], o4.next, '2027-01-17T09:00:00Z');
ok(o5.change && /Édouard Philippe moved from 41% to 53% on prediction markets/.test(o5.change.title), 'a candidate 10 points or more from the last announced odds is a change too', o5.change?.title);
{ // Outcomes matched to contenders once the elections are read again (live, 8 Dec 2026): a party's outcome
  // counted under its leader is no trade. Made-up prices in the shape of that day's markets.
  const c = (name: string, p: number, outs: [string, string, string][]) => ({ name, combined: p, prices: outs.map(([platform, market, outcome]) => ({ platform, url: `https://${platform}.example/x`, market, outcome })) });
  const pmPM = 'Prime Minister after the election?', pmWin = 'Parliamentary election winner';
  const e1 = PM.oddsChange(fr, [c('Centre Party', 0.50, [['kalshi', 'Winner?', 'Centre Party'], ['polymarket', pmWin, 'Centre Party']]), c('Urmas Reinsalu', 0.35, [['kalshi', pmPM, 'Urmas Reinsalu']]), c('Isamaa', 0.22, [['polymarket', pmWin, 'Isamaa']])], o5.next, '2027-01-17T09:15:00Z');
  const e2 = PM.oddsChange(fr, [c('Centre Party', 0.50, [['kalshi', 'Winner?', 'Centre Party'], ['polymarket', pmWin, 'Centre Party']]), c('Urmas Reinsalu', 0.22, [['kalshi', pmPM, 'Urmas Reinsalu'], ['polymarket', pmWin, 'Isamaa']])], e1.next, '2027-01-17T09:30:00Z');
  const e3 = PM.oddsChange(fr, [c('Centre Party', 0.48, [['kalshi', 'Winner?', 'Centre Party'], ['polymarket', pmWin, 'Centre Party']]), c('Urmas Reinsalu', 0.36, [['kalshi', pmPM, 'Urmas Reinsalu'], ['polymarket', pmWin, 'Isamaa']])], e2.next, '2027-01-17T09:45:00Z');
  ok(!e1.change && !e2.change && e2.next.probs['urmas reinsalu'] === 0.22 && e3.change && /Urmas Reinsalu moved from 22% to 36%/.test(e3.change.title),
    'a candidate whose price takes in another outcome (the party’s, once matched to its leader) is not a move: the reference takes the new price silently, and a later move of that price is announced', { e1: e1.change?.title, e2: e2.change?.title, ref: e2.next.probs, e3: e3.change?.title });
  const d1 = PM.oddsChange(fr, [c('Dominica Labour Party', 0.97, [['polymarket', pmWin, 'Dominica Labour Party']]), c('DLP', 0.96, [['kalshi', 'Winner?', 'DLP']]), c('UWP', 0.04, [['kalshi', 'Winner?', 'UWP']])], undefined, '2027-01-17T10:00:00Z');
  const d2 = PM.oddsChange(fr, [c('Dominica Labour Party', 0.97, [['polymarket', pmWin, 'Dominica Labour Party']]), c('DLP', 0.96, [['kalshi', 'Winner?', 'DLP']]), c('UWP', 0.04, [['kalshi', 'Winner?', 'UWP']])], d1.next, '2027-01-17T10:15:00Z');
  const d3 = PM.oddsChange(fr, [c('Roosevelt Skerrit', 0.97, [['polymarket', pmWin, 'Dominica Labour Party']]), c('DLP', 0.96, [['kalshi', 'Winner?', 'DLP']]), c('UWP', 0.04, [['kalshi', 'Winner?', 'UWP']])], d2.next, '2027-01-17T10:30:00Z');
  ok(!d2.change && !d3.change && d3.next.fav === 'roosevelt skerrit', 'the favourite’s outcome counted under another name (the party’s outcome matched to its leader) is no new favourite: the reference is read again silently', { d3: d3.change?.title, fav: d3.next.fav });
  const g1 = PM.oddsChange(fr, [c('Roosevelt Skerrit', 0.60, [['polymarket', pmWin, 'Dominica Labour Party']]), c('UWP', 0.35, [['kalshi', 'Winner?', 'UWP']])], undefined, '2027-01-17T11:00:00Z');
  const g2 = PM.oddsChange(fr, [c('UWP', 0.90, [['kalshi', 'Winner?', 'UWP']])], { ...g1.next, platforms: ['kalshi'] }, '2027-01-17T11:15:00Z');
  ok(g2.change && /UWP now the prediction-market favourite \(90%, ahead of Roosevelt Skerrit at 0%\)/.test(g2.change.title), 'a favourite whose outcome is gone from the markets (no longer priced) still makes way for a new favourite', g2.change?.title);
  const cp = (p: number) => c('Centre Party', p, [['kalshi', 'Winner?', 'Centre Party']]);
  const ur = (p: number, outs: [string, string, string][] = [['kalshi', pmPM, 'Urmas Reinsalu'], ['polymarket', pmWin, 'Isamaa']]) => c('Urmas Reinsalu', p, outs);
  const n1 = PM.oddsChange(fr, [cp(0.40), ur(0.30, [['kalshi', pmPM, 'Urmas Reinsalu']]), c('Isamaa', 0.20, [['polymarket', pmWin, 'Isamaa']])], undefined, '2027-01-17T12:00:00Z');
  const n2 = PM.oddsChange(fr, [ur(0.45), cp(0.40)], n1.next, '2027-01-17T12:15:00Z');
  const n3 = PM.oddsChange(fr, [ur(0.45), cp(0.40)], n2.next, '2027-01-17T12:30:00Z');
  const n4 = PM.oddsChange(fr, [cp(0.55), ur(0.33)], n3.next, '2027-01-17T12:45:00Z');
  ok(!n2.change && !n3.change && n3.next.fav === 'urmas reinsalu' && n4.change && /Centre Party now the prediction-market favourite \(55%, ahead of Urmas Reinsalu at 33%\)/.test(n4.change.title),
    'a contender who leads only because his price took in another outcome is no new favourite, neither then nor a round later; a lead won back by trading is', { n2: n2.change?.title, n3: n3.change?.title, fav: n3.next.fav, n4: n4.change?.title });
  const cp2 = (p: number) => c('Centre Party', p, [['kalshi', 'Winner?', 'Centre Party'], ['polymarket', pmWin, 'Centre Party']]);
  const f1 = PM.oddsChange(fr, [ur(0.50), cp2(0.45)], undefined, '2027-01-17T13:15:00Z');
  const f2 = PM.oddsChange(fr, [cp2(0.45), ur(0.35, [['kalshi', pmPM, 'Urmas Reinsalu']])], f1.next, '2027-01-17T13:30:00Z');
  ok(!f2.change && f2.next.fav === 'centre party', 'a favourite whose price no longer takes in an outcome (and so falls behind a contender who did not move) is no change: the reference is read again silently', { f2: f2.change?.title, fav: f2.next.fav });
  const dlp = (n: string, p: number, outs: [string, string, string][]) => c(n, p, outs), uwp = (p: number) => c('UWP', p, [['kalshi', 'Winner?', 'UWP']]);
  const r1 = PM.oddsChange(fr, [dlp('Dominica Labour Party', 0.50, [['polymarket', pmWin, 'Dominica Labour Party']]), uwp(0.48)], undefined, '2027-01-17T13:45:00Z');
  const r2 = PM.oddsChange(fr, [uwp(0.48), dlp('Roosevelt Skerrit', 0.45, [['polymarket', pmWin, 'Dominica Labour Party'], ['kalshi', pmPM, 'Roosevelt Skerrit']])], r1.next, '2027-01-17T14:00:00Z');
  ok(!r2.change && r2.next.fav === 'uwp', 'a favourite whose outcome now counts under another name, whose price takes in another outcome too, is not left behind “at 0%” by a contender who did not move', { r2: r2.change?.title, fav: r2.next.fav });
  const { basis: _kept, ...older } = n1.next; // a reference kept by an earlier version, before the outcomes were recorded
  const nb = PM.oddsChange(fr, [cp(0.55), ur(0.30, [['kalshi', pmPM, 'Urmas Reinsalu']]), c('Isamaa', 0.20, [['polymarket', pmWin, 'Isamaa']])], older, '2027-01-17T13:00:00Z');
  ok(!nb.change && nb.next.basis?.['centre party']?.join() === 'kalshi|Winner?|Centre Party' && nb.next.probs['centre party'] === 0.55, 'a reference kept before the outcomes were recorded (by an earlier version) is read again silently, outcomes and all', { nb: nb.change?.title, basis: nb.next.basis });
}

// ───────────────────────── 9. Event status at midnight ─────────────────────────
console.log('Events past their date');
setClock('2027-01-17T23:58:00Z');
ok(Math.abs(A.untilNextDayStart(Date.parse('2027-01-17T23:58:00Z')) - 7 * 60_000) < 1000, 'the event-status job runs again at 00:05 UTC the next day');

// ───────────────────────── 10. The New Year after ─────────────────────────
console.log('Elections: a year later, the next year read from the List of next general elections is not news');
{ // 2 January 2028: the 2028 and 2029 calendar pages do not exist yet (written here), so both years come
  // from the list. 2028's elections were read from it a year ago; 2029's, long listed there, are read for
  // the first time: a baseline, not seventeen elections "newly listed".
  setClock('2028-01-02T09:00:00Z');
  for (const k of ['wp:elections:2027', 'wp:elections:2028', 'wp:elections:2029', 'wp:next-elections']) await C._test.forget(k);
  seed('wp:elections:2027', LISTS.calendar2027);
  stubs = [(url) => {
    if (!url.startsWith('https://en.wikipedia.org/')) return undefined;
    const page = new URL(url).searchParams.get('page');
    if (page === '2028 national electoral calendar' || page === '2029 national electoral calendar') return json({ error: { code: 'missingtitle', info: 'The page you specified doesn’t exist.' } });
    if (page === 'List of next general elections') return json({ parse: { title: page, revid: 2, wikitext: NEXT } });
    return undefined;
  }];
  const before = changes('election').length;
  const ny = await A.loadElections(ctxOf(12 * HOUR));
  const added = changes('election').slice(0, changes('election').length - before);
  ok(!ny.stale && /2028, 2029: no calendar page yet/.test(ny.detail) && WE.parseNextElections(NEXT, 2029).length >= 10 && G.getEntity(`event:el-${WE.parseNextElections(NEXT, 2029)[0].date}-${WE.parseNextElections(NEXT, 2029)[0].countryId.slice(8).toLowerCase()}-${WE.parseNextElections(NEXT, 2029)[0].office.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`)
    && !added.length, 'a year later, the elections of the next year read from the list for the first time are a silent baseline (each year its own)', { detail: ny.detail, added: added.map((c: any) => c.title).slice(0, 4) });
}

A._liveTest.steps(null);
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll politics checks passed');
process.exit(failures ? 1 : 0);
