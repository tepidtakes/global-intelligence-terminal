// Offline checks that Wars & factions keeps itself current with nobody looking (server/wars.ts): its own
// job ('war-sides', every 3 hours) asks Wikipedia which war articles were edited and downloads the opening
// section of those alone; every war keeps its last reading (with its revision, and the check that last
// found it current) across failures, refusals and restarts; what is new becomes a change once Wikipedia
// has shown it for 2 hours (a reverted edit records nothing), told late when the run is behind and at most
// 12 a run; a renamed article, a new reader version, a partial list and the upgrade from an older data
// folder (the development branch's, or GitHub main's) record nothing.
// A pinned, movable clock (both Date and the scheduler's), a temporary data folder, and an in-check
// Wikipedia: invented pages in the API's exact formats, written below (war names end in "(check)"; real
// state names only so that the terminal resolves them; nothing is copied from Wikipedia). Any other
// request fails the check. Run: npm run check:wars
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// One fixed instant: every date in the invented pages and lists is derived from it, so the check gives the
// same answer whatever day it runs (scripts/clock.mts). `at` moves both clocks: Date (the gate's skip
// windows, the changes' creation times) and the scheduler's, whose run time the job uses for all it stores.
const T0 = Date.parse('2026-12-01T09:00:00Z');
const CLOCK = (await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock(new Date(T0).toISOString());

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-wars-check-'));
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true });
  fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt, payload }));
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail).slice(0, 900)}` : ''}`); if (!cond) failures++; };
/** One scenario: an exception fails it (with its message), and the scenarios after it still run. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const step = async (fn: () => Promise<void>) => { try { await fn(); } catch (e: any) { ok(false, 'the scenario ran to its end', String(e?.stack || e).split('\n').slice(0, 2).join(' ')); } };
const iso = (ms: number) => new Date(ms).toISOString();
const fmtAt = (ms: number | string) => `${iso(typeof ms === 'string' ? Date.parse(ms) : ms).slice(0, 16).replace('T', ' ')} UTC`;
const dayMonthYear = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const ymd = (ms: number) => { const d = new Date(ms); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
const permalink = (title: string, revid: number) => `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(title.replace(/ /g, '_'))}&oldid=${revid}`;

// ───────────────────────── The invented pages ─────────────────────────
// The three forms the reader must read: an infobox written in the article, one written through the
// module (#invoke), and one kept in a template of its own.
const [y1, m1, d1] = ymd(T0 - 400 * DAY);
const inline = (o: { side2: string; status?: string; end?: boolean; side1?: string; support?: string }) => `{{Short description|Invented war used by check:wars}}
{{Infobox military conflict
| conflict    = First war (check)
| partof      = [[Check conflict (check)]]
| date        = {{start date|${y1}|${m1}|${d1}|df=y}} – ${o.end ? dayMonthYear(T0 - DAY) : 'present'}
| place       = {{flag|Chad}}, {{flag|Niger}}
| status      = ${o.status ?? 'Ongoing'}
| combatant1  = {{flag|Chad}}${o.side1 ?? ''}<br />{{flagicon image|Flag of None.svg}} [[Check Militia (check)]]
| combatant2  = {{plainlist|
* ${o.side2}
* {{flagcountry|Mali}} {{small|(until 2031)}}
}}
| combatant1a = '''Supported by:'''<br />{{flag|Benin}}${o.support ?? ''}{{efn|Invented note.}}
}}
'''First war (check)''' is invented for check:wars.<ref>Invented.</ref>
== Background ==
{{flag|Togo}} is named after the first heading, so a reader of whole articles would see it.`;
const invoked = (o: { side1?: string; side2?: string; name?: string; box?: boolean } = {}) => `${o.box === false ? '' : `{{#invoke:Infobox military conflict|main
| conflict = ${o.name ?? 'Second war (check)'}
| date = ${dayMonthYear(T0 - 20 * DAY)} – present
| status = Ongoing
| combatant1 = ${o.side1 ?? '{{flagdeco|Togo}} [[Togo]]'}
| combatant2 = ${o.side2 ?? '{{flag|Ghana}}'}
}}
`}'''${o.name ?? 'Second war (check)'}''' is invented for check:wars.`;
const viaTemplate = `{{Third war (check) infobox}}\n'''Third war (check)''' is invented for check:wars.`;
const thirdBox = (o: { side2?: string } = {}) => `{{Infobox military conflict
| conflict = Third war (check)
| date = {{start date|2019|5|1|df=y}} – present
| status = Ongoing
| combatant1 = {{flag|Mauritania}}
| combatant2 = [[Check Front (check)]]${o.side2 ?? ''}
}}<noinclude>Invented for check:wars.</noinclude>`;
/** A war of two invented sides, from its start date (W15). */
const simple = (name: string, start: number, side1: string, side2: string) => { const [y, m, d] = ymd(start); return `{{Infobox military conflict
| conflict = ${name}
| date = {{start date|${y}|${m}|${d}|df=y}} – present
| status = Ongoing
| combatant1 = ${side1}
| combatant2 = ${side2}
}}
'''${name}''' is invented for check:wars.`; };
/** Forty wars from one template, for the download batches and the cap (W17, W21, W23). */
const generated = (i: number, o: { side1?: string; note?: string } = {}) => `{{Infobox military conflict
| conflict = War ${i} (check)
| date = {{start date|2015|3|${(i % 27) + 1}|df=y}} – present
| status = Ongoing
| combatant1 = {{flag|Chad}}${o.side1 ?? ''}
| combatant2 = [[Front ${i} (check)]]
}}
'''War ${i} (check)''' is invented for check:wars.${o.note ?? ''}`;

// ───────────────────────── The in-check Wikipedia ─────────────────────────
interface Page { pageid: number; revid: number; ts: string; text: string }
const PAGES = new Map<string, Page>(); const REDIRECTS = new Map<string, string>();
let lastRevid = 700_000, lastPageid = 9_000;
/** A new revision of a page at `when` (a new page gets the next page id). */
function edit(title: string, text: string, when: number, pageid?: number) {
  const had = PAGES.get(title);
  const p = { pageid: pageid ?? had?.pageid ?? ++lastPageid, revid: ++lastRevid, ts: iso(when), text };
  PAGES.set(title, p);
  return p;
}
const opening = (text: string) => { const i = text.indexOf('\n=='); return i < 0 ? text : text.slice(0, i); };
type Kind = 'revisions' | 'content' | 'other';
interface Hit { kind: Kind; url: string; titles: string[]; status: number; ua: string; cookie: boolean; served: Record<string, string> }
const hits: Hit[] = [];
/** The switch: refuse (429, Wikipedia's wording) every request, or the nth of a kind (each of its attempts). */
/*  `retryAfter` (seconds): the 429 carries Retry-After, as when Wikipedia names how long to wait (W17b). */
let refuse: { kind?: Kind; nth?: number; all?: boolean; retryAfter?: number; seen: number; urls: Set<string> } | null = null;
const setRefuse = (r: { kind?: Kind; nth?: number; all?: boolean; retryAfter?: number } | null) => { refuse = r ? { ...r, seen: 0, urls: new Set() } : null; };
/** The next request of this kind is answered with an empty query ({ "batchcomplete": true }). */
let emptyNext: Kind | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u);
  if (!url.startsWith('https://en.wikipedia.org/w/api.php?')) throw new Error(`network call in an offline check: ${url.slice(0, 160)}`);
  const q = new URL(url).searchParams; const h = new Headers(init?.headers || {});
  const titles = (q.get('titles') || '').split('|').filter(Boolean);
  const revisions = q.get('action') === 'query' && q.get('prop') === 'revisions';
  const kind: Kind = revisions && q.get('rvprop') === 'ids|timestamp' ? 'revisions'
    : revisions && q.get('rvprop') === 'content|ids|timestamp' && q.get('rvslots') === 'main' && q.get('rvsection') === '0' && titles.length <= 20 ? 'content' : 'other';
  const hit: Hit = { kind, url, titles, status: 200, ua: h.get('user-agent') || '', cookie: h.has('cookie'), served: {} };
  hits.push(hit);
  if (refuse) {
    const again = refuse.urls.has(url);
    const n = !again && (refuse.all || refuse.kind === kind) ? ++refuse.seen : 0;
    if (again || refuse.all || (refuse.kind === kind && n === refuse.nth)) {
      refuse.urls.add(url); hit.status = 429;
      return new Response('You are making too many requests to the API.', { status: 429, headers: { 'content-type': 'text/plain', ...(refuse.retryAfter != null ? { 'retry-after': String(refuse.retryAfter) } : {}) } });
    }
  }
  if (kind === 'other') return json({ error: { code: 'check', info: 'this check serves only opening sections' } });
  if (emptyNext === kind) { emptyNext = null; return json({ batchcomplete: true }); }
  const redirects: { from: string; to: string }[] = []; const pages: any[] = []; const done = new Set<string>();
  for (const t of titles) {
    const to = REDIRECTS.get(t); if (to) redirects.push({ from: t, to });
    const title = to ?? t; if (done.has(title)) continue; done.add(title);
    const p = PAGES.get(title);
    if (!p) { pages.push({ ns: 0, title, missing: true }); continue; }
    const rev: any = { revid: p.revid, parentid: p.revid - 1, timestamp: p.ts };
    if (kind === 'content') { const text = opening(p.text); hit.served[title] = text; rev.slots = { main: { contentmodel: 'wikitext', contentformat: 'text/x-wiki', content: text } }; }
    pages.push({ pageid: p.pageid, ns: title.startsWith('Template:') ? 10 : 0, title, revisions: [rev] });
  }
  return json({ batchcomplete: true, query: { ...(redirects.length ? { redirects } : {}), pages } });
}) as typeof fetch;
/** The requests since `from` (a hit's index), each counted once: a refused request's retries are one. */
const requests = (from: number) => hits.slice(from).filter((x, i, a) => !(x.status === 429 && i > 0 && a[i - 1].url === x.url && a[i - 1].status === 429));
const mark = () => hits.length;

const N = await imp('server/net.ts');
const C = await imp('server/cache.ts');
const CH = await imp('server/changes.ts');
const G = await imp('server/graph.ts');
const WE = await imp('server/worldEvents.ts');
const A = await imp('server/augment.ts');
const SC = await imp('server/schedule.ts');
const W = await imp('server/wars.ts');
const MR = await imp('server/mapRegistry.ts');
const DB = await imp('server/db.ts');
const KEY: string = WE.CONFLICTS_KEY;
const LIST_URL = 'https://en.wikipedia.org/wiki/List_of_ongoing_armed_conflicts';
const REFUSED = 'Wikipedia asked the terminal to slow down; more requests in this run would only add to it';
const WAITING_FOR = 'Waiting for Leaders, Congress, mayors, conflicts and elections: ';

// ───────────────────────── The list and the clocks ─────────────────────────
const row = (slug: string, name: string, intensity: string, links: [string, number][], article: string | undefined = name) => ({
  slug, name, article, intensity, start: '2015', continent: 'Africa', locations: [{ name: 'Chad', id: 'country:TCD', disputed: false }], subConflicts: [],
  theatreLinks: links.map(([a, depth]) => ({ article: a, label: a, depth })), yearly: [{ year: '2026', deaths: 1200 }],
});
const ROW_A_LINKS: [string, number][] = [['First war (check)', 2], ['Second war (check)', 2], ['Third war (check)', 2]];
const rowA = (more: [string, number][] = []) => row('check-conflict-check', 'Check conflict (check)', 'major-war', [...ROW_A_LINKS, ...more]);
const genRow = (from: number) => row(`war-${from}-check`, `War ${from} (check)`, 'minor-war', Array.from({ length: 20 }, (_, k): [string, number] => [`War ${from + k} (check)`, k ? 2 : 1]));
const listOf = (rows: any[]) => ({ rows, revid: 1, url: LIST_URL, sourceId: 'wikipedia-conflicts' });
/** The list the chain's conflicts step finds (written into the cache just before it reads; null: none). */
let LIST: any = null;
const conflictsStep = async (ctx: any) => { if (LIST) { await C._test.forget(KEY); seed(KEY, LIST); } return A.loadConflicts(ctx); };
A._liveTest.steps([['conflicts', 'wikipedia-conflicts', conflictsStep]]);
/** Move both clocks, tick the scheduler once and wait for what it started. */
const at = async (ms: number) => { CLOCK.setClock(ms); const started = await SC._test.tick(ms); await SC._test.idle(); return started as string[]; };
const job = () => SC.jobStatus('war-sides');
/** The war job's next run, ticked a few seconds after its due time (never exactly on it). */
const next = async (late = 5000) => { const t = Date.parse(job().nextAt) + late; await at(t); return t; };
const dueAt = (late = 5000) => Date.parse(job().nextAt) + late;
const warChanges = () => CH.recentChanges({ kinds: ['conflict'], limit: 1000 }).filter((c: any) => /^war(-sides)?:/.test(c.key));
const newSince = () => { const seen = new Set(warChanges().map((c: any) => c.key)); return () => warChanges().filter((c: any) => !seen.has(c.key)); };
const facts = () => CH.kvGet('wars:facts', null);
const records = () => CH.kvGet('wars:articles', {});
const view = (id: string) => W.conflictViewOf(id);
const ids = (v: any, letter: string) => (v?.sides || []).find((s: any) => s.letter === letter)?.participants.filter((p: any) => p.role === 'main' && !p.former).map((p: any) => p.id) || [];
const links = (id: string) => G.relsOfType(id, 'fights_in', 'in').length;
const kvDelete = (k: string) => DB.run('DELETE FROM kv WHERE k = ?', k);
const FIRST = 'event:conflict-first-war-check', SECOND = 'event:conflict-second-war-check', THIRD = 'event:conflict-third-war-check', UMBRELLA_A = 'event:conflict-check-conflict-check';
const WAR30 = 'event:conflict-war-30-check';
/** A restart: the scheduler forgets its jobs and timers (the key-value store keeps their state), the jobs
 *  are registered again, both clocks are set to `t` and the scheduler starts (it records the time it was
 *  not running). Only `only` may start from ticks. */
const restart = (t: number, only: string[]) => {
  SC._test.reset({ keepKv: true }); A.startLiveData(); W.startWarSides(); SC._test.only(only);
  CLOCK.setClock(t); SC._test.pin(t); SC.startScheduler();
};
/** The list is read again by the chain (a run asked for now); the war job, asked within a second when the
 *  links changed, is ticked 2 seconds later. */
const reloadList = async (list: any) => { LIST = list; const t = SC._test.now() + 1000; CLOCK.setClock(t); SC._test.pin(t); await SC.runJobNow('live-data'); return at(t + 2000); };

// ───────────────────────── W1. The job ─────────────────────────
console.log('The war job');
A.startLiveData(); W.startWarSides(); SC._test.only(['war-sides', 'live-data']);
SC._test.pin(T0); SC.startScheduler();
await step(async () => {
  const s = job();
  ok(s && s.group === 'world' && s.everyMs === 3 * HOUR && s.sourceIds.join() === 'wikipedia-war-sides' && /every 3 hours/.test(s.rhythm) && s.expectNewestDays === 7,
    'W1 the job is registered: war-sides, group world, every 3 hours, source wikipedia-war-sides, a rhythm, expectNewestDays 7', s && { group: s.group, everyMs: s.everyMs, sourceIds: s.sourceIds, rhythm: s.rhythm, expectNewestDays: s.expectNewestDays });
});

// ───────────────────────── W29. Upgrade from the development branch (F1) ─────────────────────────
console.log('Upgrade from a data folder of the development branch, with Wikipedia refusing');
await step(async () => {
  // The folder holds the list only under its old key, rows without links to the wars inside them.
  const { theatreLinks: _l, ...oldRow } = rowA();
  seed('wp:conflicts', { rows: [oldRow], revid: 1, url: LIST_URL, sourceId: 'wikipedia-conflicts' }, iso(T0 - 2 * DAY));
  setRefuse({ all: true });
  await at(T0 + 1000); // live-data: the conflicts step cannot read Wikipedia
  await at(T0 + 65_000); // the war job's run at start
  const st = A.liveStatus.conflicts;
  ok(st?.ok && st.oldCopy && st.stale && / \(an older copy of the list, from before this version: the wars inside each conflict are read once the list is read again\)$/.test(st.detail)
    && job().state === 'waiting' && job().detail === `${WAITING_FOR}the list held is from before this version and has no links to the wars inside each conflict`
    && !CH.recentChanges({ kinds: ['conflict'], limit: 50 }).length && G.getEntity('event:conflict-check-conflict-check'),
  'W29 the old copy of the list is used (detail says so), the war job waits with the reason, nothing is recorded, no error', { st, job: job().detail, state: job().state });
  // (Review B) The pages learn that the list held is the old copy from the job's state, and say so.
  const SW29 = await imp('src/pages/profile/sidesWords.ts'); const ss29 = W.conflictsPayload().sidesStatus;
  ok(ss29?.oldList === true && SW29.sidesStatusLine(ss29) === 'Sides: waiting for the conflict list to be read again (the copy held is from before this version and has no links to the wars inside each conflict); they follow within a minute of it.',
    'W29 the Conflicts page says the sides wait for the list to be read again, because the copy held is from before this version', ss29);
  // No war has sides yet: both map layers say why, through the path the API takes (server/index.ts asks the
  // registered layers first; a layer that throws is answered 502 { error } with its text, which the map shows).
  const errOf = async (layer: string) => { try { await MR.registeredLayer(layer, {}); return undefined; } catch (e: any) { return e?.message; } };
  const errs = [await errOf('conflicts:parties'), await errOf('war'), await errOf('war:event:conflict-check-conflict-check')];
  ok(errs.every((e) => e === 'War sides are waiting for the conflict list — try again in a minute.'),
    'D5 while the war job waits and no war has sides, the parties layer and the war layer answer with the reason (sent as 502 { error }, shown on the map)', errs);
  setRefuse(null); N.resetHosts();
});

// ───────────────────────── W30, W2, W4, W7. Upgrade from GitHub main (F2): the first reading ─────────────────────────
console.log('Upgrade from a data folder of GitHub main: the first reading of the wars');
// Main's folder: the list's version-2 copy (with its links), one batch of main's war reader, and the list's
// changes seen as main's plain array; no scheduler state and no `conflicts:listed`.
SC._test.reset();
for (const k of ['conflicts:listed', 'conflicts:delisted', 'seen:conflicts', 'seen:conflicts-delisted', 'conflicts:links']) kvDelete(k);
await C._test.forget('wp:conflicts'); fs.rmSync(cacheFile('wp:conflicts'), { force: true });
delete A.liveStatus.conflicts;
CH.kvSet('seen:conflicts', ['conflict:check-conflict-check:major-war']);
const TM = T0 + HOUR; // the main scenario's start
const OLD = TM - 3 * DAY; // when the three wars' articles were last edited
edit('First war (check)', inline({ side2: '{{flag|Niger}}' }), OLD, 101);
edit('Second war (check)', invoked(), OLD, 102);
edit('Third war (check)', viaTemplate, OLD, 103);
edit('Template:Third war (check) infobox', thirdBox(), OLD, 104);
await step(async () => {
  // Main's batch of the same three wars, read a day earlier, with sides that differ from today's.
  const titles = ROW_A_LINKS.map(([t]) => t).sort();
  const infos = Object.fromEntries(titles.map((t) => [t, { ...WE.parseWarInfo(t, WE.findInfobox(t === 'Third war (check)' ? thirdBox() : PAGES.get(t)!.text)!), sides: [] }]));
  seed(`wp:wars:v11:${crypto.createHash('sha1').update(titles.join('|')).digest('hex')}`, { infos, notFound: [], errors: [] }, iso(TM - DAY));
});
LIST = listOf([rowA()]);
CLOCK.setClock(TM); SC._test.pin(TM);
A.startLiveData(); W.startWarSides(); SC._test.only(['war-sides', 'live-data']); SC.startScheduler();
await at(TM + 1000); // live-data: the list from its version-2 copy
let h0 = mark();
await at(TM + 65_000); // the war job's run at start
await step(async () => {
  const r = requests(h0);
  const byKind = (k: Kind) => r.filter((x) => x.kind === k);
  const first = view(FIRST);
  ok(byKind('revisions').length === 1 && byKind('content').length === 2 && byKind('content')[0].titles.length === 3 && byKind('content')[1].titles.join() === 'Template:Third war (check) infobox' && r.length === 3
    && ids(first, 'A').includes('country:TCD') && ids(first, 'B').includes('country:NER') && first.sides[1].participants.find((p: any) => p.id === 'country:MLI')?.former === true,
  'W2 with no page request, the run at start reads three wars: one revision request, one opening-section request for the three articles and one for the third war’s infobox template; Chad and Niger fight on two sides of “First war (check)”',
  { requests: r.map((x) => [x.kind, x.titles.length]), A: ids(first, 'A'), B: ids(first, 'B') });
  const content = hits.slice(h0).filter((x) => x.kind !== 'revisions');
  ok(content.length >= 1 && content.every((x) => x.kind === 'content' && new URL(x.url).searchParams.get('rvsection') === '0' && x.titles.length <= 20)
    && typeof content[0].served['First war (check)'] === 'string' && !content[0].served['First war (check)'].includes('== Background ==') && PAGES.get('First war (check)')!.text.includes('== Background =='),
  'W4 only the opening section is downloaded: every content request carried rvsection=0 and at most 20 titles, and the text served for “First war (check)” ends before “== Background ==”', content.map((x) => ({ kind: x.kind, n: x.titles.length })));
  ok(job().state === 'ok' && /; first reading: nothing recorded$/.test(job().detail) && !warChanges().length && facts() && Object.keys(facts()).sort().join() === 'p101,p102,p103',
    'W7 the first reading records nothing (detail ends “first reading: nothing recorded”) and becomes the baseline of each war', { detail: job().detail, changes: warChanges().map((c: any) => c.title), facts: facts() && Object.keys(facts()) });
  ok(!/older copy/.test(A.liveStatus.conflicts.detail) && A.liveStatus.conflicts.ok && !A.liveStatus.conflicts.oldCopy && !CH.recentChanges({ kinds: ['conflict'], limit: 50 }).length && job().state === 'ok' && SC.jobStatus('live-data').lastOutcome === 'fresh',
    'W30 upgrade from main: no error; the list is read from its version-2 copy; the first war reading records nothing; no conflict change at all (main’s batch is never read)', { list: A.liveStatus.conflicts, changes: CH.recentChanges({ kinds: ['conflict'], limit: 50 }).map((c: any) => c.title) });
  ok(job().detail === '3 wars with sides (3 inside 1 listed conflicts); 2 armed groups; 3 articles checked, 3 edited since the last check and read again; first reading: nothing recorded',
    'the run’s detail counts the wars, the armed groups, the articles checked and read', job().detail);
});
SC._test.only(['war-sides']); // from here the list changes only when a check reloads it

// ───────────────────────── W5. Only edited articles are read ─────────────────────────
console.log('Only the articles edited since are read again');
h0 = mark();
let tRun = await next();
await step(async () => {
  const r = requests(h0);
  ok(r.length === 1 && r[0].kind === 'revisions' && r[0].titles.length === 4 && job().state === 'ok' && /3 articles checked, 0 edited since the last check and read again; 0 changes recorded$/.test(job().detail),
    'W5 an unchanged article is not downloaded again: the run 3 hours later makes one revision request (its three articles and the infobox template) and no download', { requests: r.map((x) => [x.kind, x.titles]), detail: job().detail });
  const sf = view(SECOND)?.sidesFrom;
  const rec = PAGES.get('Second war (check)')!;
  ok(sf && sf.url === permalink('Second war (check)', rec.revid) && /oldid=\d+$/.test(sf.url) && sf.revisedAt === rec.ts && sf.checkedAt === iso(tRun) && sf.readAt === iso(TM + 65_000) && !sf.stale,
    'W28 a war’s sides say where they come from: the revision’s permanent link (oldid), its time, when it was read and when last found current', sf);
  // D4: what a profile reads. The wars touching an entity, when the list they come from was read, and the war job's state.
  const chad = W.conflictsFor('country:TCD'), none = W.conflictsFor('country:CHE');
  const inFirst = chad.items?.find((c: any) => c.id === FIRST);
  ok(Array.isArray(chad.items) && inFirst?.involvement?.side === 'A' && inFirst.involvement.role === 'main' && inFirst.sidesFrom?.url === permalink('First war (check)', PAGES.get('First war (check)')!.revid)
    && chad.listAt === A.liveStatus.conflicts.fetchedAt && chad.sidesStatus?.state === 'ok' && Array.isArray(none.items) && !none.items.length && none.listAt === chad.listAt,
  'D4 a profile’s wars come with where their sides come from, when the list was read and the war job’s state (Chad fights on side A of “First war (check)”; Switzerland in none)', { chad: { ...chad, items: chad.items?.map((c: any) => [c.id, c.involvement]) }, none });
  ok(view(SECOND)?.sidesStatus?.state === 'ok' && view(SECOND)?.sidesStatus?.lastOkAt, 'D1 a war’s view carries the war job’s state, so a page can say why a war has no sides yet', view(SECOND)?.sidesStatus);
});

// ───────────────────────── W3. After a restart: waiting for the list ─────────────────────────
console.log('After a restart the war job waits for the list, then follows it within seconds');
await step(async () => {
  // The process forgets the list it loaded; the key-value store keeps the job's state.
  const t3 = SC._test.now() + 30_000;
  delete A.liveStatus.conflicts;
  restart(t3, ['war-sides']);
  await at(t3 + 65_000); // the war job's run at start, before the chain has read the list
  const waited = { state: job().state, detail: job().detail };
  SC._test.only(['war-sides', 'live-data']);
  await at(t3 + 68_500); // live-data's run (due since the start), 3 s after the war job's: the list is read
  const listEnd = Date.parse(SC.jobStatus('live-data').lastRunAt);
  await at(t3 + 72_000);
  ok(waited.state === 'waiting' && waited.detail === `${WAITING_FOR}the list of ongoing armed conflicts has not been loaded since the terminal started`
    && listEnd === t3 + 68_500 && job().lastRunAt === iso(t3 + 72_000) && job().lastReason === 'soon' && job().state === 'ok',
  'W3 before the list was loaded the job waits (state waiting, the reason in plain words); it runs within seconds after live-data ends', { waited, job: [job().lastRunAt, job().lastReason, job().state] });

  // The chain goes on after the conflicts step (a step that waits here until the check releases it):
  // the war job runs as soon as the list is read, before the chain ends.
  const t3b = t3 + 120_000;
  delete A.liveStatus.conflicts;
  restart(t3b, ['war-sides']);
  await at(t3b + 65_000);
  let release!: () => void; const held = new Promise<void>((r) => { release = r; });
  A._liveTest.steps([['conflicts', 'wikipedia-conflicts', conflictsStep], ['held', 'wikipedia-elections', async () => { await held; return { detail: 'a step held by the check', fetchedAt: new Date().toISOString(), stale: false }; }]]);
  SC._test.only(['war-sides', 'live-data']);
  CLOCK.setClock(t3b + 68_500);
  const s1: string[] = await SC._test.tick(t3b + 68_500);
  for (let i = 0; i < 400 && !A.liveStatus.conflicts; i++) await new Promise((r) => setTimeout(r, 5)); // the conflicts step is done
  CLOCK.setClock(t3b + 72_000);
  await SC._test.tick(t3b + 72_000); // the war job, asked by the conflicts step (it may end before the tick returns)
  for (let i = 0; i < 400 && job().running; i++) await new Promise((r) => setTimeout(r, 5));
  ok(s1.includes('live-data') && SC.jobStatus('live-data').running && job().lastReason === 'soon' && job().state === 'ok' && job().lastRunAt === iso(t3b + 72_000),
    'W3 the war job runs within seconds of the chain’s conflicts step, while the rest of the chain is still running', { s1, liveRunning: SC.jobStatus('live-data').running, job: [job().lastRunAt, job().lastReason, job().state] });
  release(); await SC._test.idle();
  A._liveTest.steps([['conflicts', 'wikipedia-conflicts', conflictsStep]]);
  SC._test.only(['war-sides']);
});

// ───────────────────────── W8-W16. What becomes a change ─────────────────────────
console.log('A state newly listed as fighting: recorded once Wikipedia has shown it for 2 hours');
let since = newSince();
await step(async () => {
  const t = dueAt(), fromAt = facts().p102.rev.at;
  const bfa = edit('Second war (check)', invoked({ side2: '{{flag|Ghana}}<br />{{flag|Burkina Faso}}' }), t - 20 * MIN);
  await at(t);
  const pending = facts().p102.pending['joined:country:BFA'];
  ok(!since().length && pending && pending.firstSeenAt === iso(t) && pending.to.revid === bfa.revid, 'W8 a state added in a revision 20 minutes old: nothing at that check (the difference waits)', { changes: since().map((c: any) => c.title), pending });
  const t2 = dueAt(); await at(t2);
  const c = CH.getChange(`war:p102:joined:country:BFA:${bfa.revid}`);
  ok(since().length === 1 && c && c.title === 'Second war (check): Burkina Faso now listed as fighting alongside Ghana'
    && c.detail === `Wikipedia’s article “Second war (check)” lists Burkina Faso among the belligerents against Togo: not in its revision of ${fmtAt(fromAt)}, listed in the revision of ${fmtAt(t - 20 * MIN)}, still listed at the check of ${fmtAt(t2)}.`
    && c.url === permalink('Second war (check)', bfa.revid) && c.importance === 7 && c.at === iso(t - 20 * MIN) && c.sourceId === 'wikipedia-war-sides' && c.quality === 'community'
    && ['country:BFA', SECOND, UMBRELLA_A].every((id) => c.entityIds.includes(id)) && !Object.keys(facts().p102.pending).length,
  'W8 at the next check (3 hours later) one change: its title, detail, the revision’s permanent link, importance 7 (major war), key war:p<id>:joined:<state>:<revid>, dated by the revision', c);
});
console.log('A reverted edit records nothing');
since = newSince();
await step(async () => {
  const t = dueAt();
  edit('First war (check)', inline({ side2: '{{flag|Niger}}', side1: '<br />{{flag|Senegal}}' }), t - 20 * MIN);
  await at(t);
  const seen = !!facts().p101.pending['joined:country:SEN'];
  edit('First war (check)', inline({ side2: '{{flag|Niger}}' }), t + 40 * MIN); // reverted an hour after it was made
  await at(dueAt());
  ok(seen && !since().length && !Object.keys(facts().p101.pending).length, 'W9 an addition reverted within 2 hours records nothing and leaves nothing pending', { seen, changes: since().map((c: any) => c.title), pending: facts().p101.pending });
});
console.log('A quiet revision confirms at once; a supporter matters less');
since = newSince();
await step(async () => {
  const t = dueAt(), fromAt = facts().p101.rev.at;
  const cmr = edit('First war (check)', inline({ side2: '{{flag|Niger}}', support: '<br />{{flag|Cameroon}}' }), t - 150 * MIN);
  await at(t);
  const c = CH.getChange(`war:p101:supports:country:CMR:${cmr.revid}`);
  ok(c && since().length === 1, 'W10 a revision already 2 hours old when read confirms in one check', since().map((c: any) => c.key));
  ok(c && c.title === 'First war (check): Cameroon now listed as supporting Chad, Check Militia (check)' && c.importance === 4
    && c.detail === `Wikipedia’s article “First war (check)” lists Cameroon under “Supported by” on the side of Chad, Check Militia (check): not in its revision of ${fmtAt(fromAt)}, listed in the revision of ${fmtAt(t - 150 * MIN)}, still listed at the check of ${fmtAt(t)}.`,
  'W12 a supporter added gives importance rank (4 for a major war), below the default alert level', c);
});
console.log('A fighting state marked former');
since = newSince();
await step(async () => {
  const t = dueAt(), fromAt = facts().p102.rev.at;
  const fmr = edit('Second war (check)', invoked({ side2: '{{flag|Ghana}}<br />{{flag|Burkina Faso}} {{small|(until 2032)}}' }), t - 150 * MIN);
  await at(t);
  const c = CH.getChange(`war:p102:left:country:BFA:${fmr.revid}`);
  ok(c && since().length === 1 && c.title === 'Second war (check): Burkina Faso now marked as a former belligerent' && c.importance === 6
    && c.detail === `Wikipedia’s article “Second war (check)” now marks it as a former participant: changed between its revisions of ${fmtAt(fromAt)} and ${fmtAt(t - 150 * MIN)}, still so at the check of ${fmtAt(t)}. An editor’s correction looks the same; the revision is linked.`,
  'W11 “(until 2032)” added to a fighting state gives “now marked as a former belligerent”, importance rank + 2', { c, all: since().map((x: any) => x.title) });
});
console.log('An infobox kept in its own template; a war that becomes one between states');
since = newSince();
await step(async () => {
  const t = dueAt(); const h = mark();
  const tpl = edit('Template:Third war (check) infobox', thirdBox({ side2: '<br />{{flag|Senegal}}' }), t - 20 * MIN);
  await at(t);
  const r = requests(h); const v = view(THIRD);
  ok(r.length === 2 && r[0].kind === 'revisions' && r[1].kind === 'content' && r[1].titles.join() === 'Template:Third war (check) infobox'
    && ids(v, 'B').includes('country:SEN') && v.sidesFrom.template?.url === permalink('Template:Third war (check) infobox', tpl.revid) && !since().length && job().lastNewAt === iso(t),
  'W6 an edit to the infobox template alone re-reads that template (one revision request, one download), and its new state appears (new information for the job)', { r: r.map((x) => [x.kind, x.titles]), B: ids(v, 'B'), from: v.sidesFrom });
  const t2 = dueAt(); await at(t2);
  const c = CH.getChange(`war:p103:interstate:${tpl.revid}`);
  ok(since().length === 1 && c && c.title === 'Third war (check): now a war between states' && c.importance === 7
    && c.detail === `Wikipedia’s article “Third war (check)” now lists states fighting on at least two sides: Mauritania against Senegal (newly listed: Senegal). Revision of ${fmtAt(t - 20 * MIN)}, still so at the check of ${fmtAt(t2)}.`
    && c.url === permalink('Template:Third war (check) infobox', tpl.revid) && !CH.getChange(`war:p103:joined:country:SEN:${tpl.revid}`) && ['country:MRT', 'country:SEN', THIRD].every((id) => c.entityIds.includes(id)),
  'W13 a war whose second side gains a state becomes “now a war between states”; the per-state change for that revision is not also recorded', { c, all: since().map((x: any) => x.key) });
});
console.log('A box rewritten at once');
since = newSince();
const SIX = ['Algeria', 'Morocco', 'Tunisia', 'Libya', 'Egypt', 'Sudan'].map((n) => `<br />{{flag|${n}}}`).join('');
await step(async () => {
  const t = dueAt(), fromAt = facts().p101.rev.at;
  const rw = edit('First war (check)', inline({ side2: '{{flag|Niger}}', support: `<br />{{flag|Cameroon}}${SIX}` }), t - 150 * MIN);
  await at(t);
  const all = since();
  ok(all.length === 1 && all[0].key === `war:p101:rewritten:${rw.revid}` && all[0].title === 'First war (check): its list of sides was rewritten on Wikipedia' && all[0].importance === 5
    && all[0].detail === `6 states added and 0 removed or marked former in the infobox of “First war (check)” between its revisions of ${fmtAt(fromAt)} and ${fmtAt(t - 150 * MIN)}: too many at once to list one by one (usually a reorganisation of the box). Still so at the check of ${fmtAt(t)}.`,
  'W16 six states changed in one edit give one “list of sides was rewritten” change', all.map((c: any) => [c.key, c.title, c.importance, c.detail]));
});
console.log('A war between states that its article no longer calls ongoing');
since = newSince();
await step(async () => {
  const ceasefire = inline({ side2: '{{flag|Niger}}', status: 'Ceasefire', end: true, support: `<br />{{flag|Cameroon}}${SIX}` });
  ok(WE.parseWarInfo('First war (check)', WE.findInfobox(ceasefire)).ongoing === false, 'the invented ceasefire: neither its status nor its date says “ongoing” or “present”');
  const t = dueAt();
  const cf = edit('First war (check)', ceasefire, t - 150 * MIN);
  await at(t);
  const c = CH.getChange(`war:p101:ended:${cf.revid}`);
  ok(c && since().length === 1 && c.title === 'First war (check): its Wikipedia article no longer calls it ongoing' && c.importance === 7
    && c.detail === `The infobox of “First war (check)” now gives its status as “Ceasefire” (revision of ${fmtAt(t - 150 * MIN)}, still so at the check of ${fmtAt(t)}). It was a war between states: Chad against Niger. The List of ongoing armed conflicts may list it until its editors catch up.`
    && G.getEntity(FIRST).attrs.status === 'ended' && G.getEntity(FIRST).attrs.statusText === 'Ceasefire',
  'W14 a war between states whose status becomes “Ceasefire” gives “its Wikipedia article no longer calls it ongoing”; the war’s status is ended, not “no longer listed”', { c, status: G.getEntity(FIRST)?.attrs.status, all: since().map((x: any) => x.key) });
});
console.log('New wars linked from the list');
since = newSince();
const FIVE_SIX: [string, number][] = [['Fifth war (check)', 2], ['Sixth war (check)', 2]];
await step(async () => {
  const now = SC._test.now();
  const fifth = edit('Fifth war (check)', simple('Fifth war (check)', now - 10 * DAY, '{{flag|Benin}}', '{{flag|Nigeria}}'), now - 9 * DAY);
  const sixth = edit('Sixth war (check)', simple('Sixth war (check)', now - 400 * DAY, '{{flag|Cameroon}}', '{{flag|Gabon}}'), now - 9 * DAY);
  await reloadList(listOf([rowA(FIVE_SIX)]));
  const c = CH.getChange(`war:p${fifth.pageid}:new-interstate`);
  ok(job().lastReason === 'soon' && since().length === 1 && c && c.title === 'Fifth war (check): a new war between states, inside Check conflict (check)' && c.importance === 7
    && c.detail === `Linked from “Check conflict (check)” in Wikipedia’s List of ongoing armed conflicts. Its article “Fifth war (check)” gives its start as ${dayMonthYear(now - 10 * DAY)} and lists states on two sides: Benin against Nigeria (revision of ${fmtAt(now - 9 * DAY)}).`
    && facts()[`p${sixth.pageid}`] && view('event:conflict-sixth-war-check')?.interstate,
  'W15 a new war between states linked after the first reading, started 10 days before, is recorded; one started 400 days before is only baselined', { c, all: since().map((x: any) => x.key), reason: job().lastReason });
});

// ───────────────────────── W17, W21, W28. Forty wars; Wikipedia refusing the second download ─────────────────────────
console.log('Forty wars, and Wikipedia refusing the second download');
since = newSince();
const ALL_ROWS = () => [rowA(FIVE_SIX), genRow(1), genRow(21)];
await step(async () => {
  const now = SC._test.now();
  for (let i = 1; i <= 40; i++) edit(`War ${i} (check)`, generated(i), now - 30 * DAY);
  await reloadList(listOf(ALL_ROWS()));
  const firstRead = SC._test.now();
  ok(job().state === 'ok' && view(WAR30)?.sides.length === 2 && view('event:conflict-war-1-check')?.sides.length === 2 && !since().length && job().counts.read === 40,
    'forty wars newly linked are read within seconds of the list, and baselined', { state: job().state, detail: job().detail });
  const t = dueAt();
  for (let i = 1; i <= 40; i++) edit(`War ${i} (check)`, generated(i, { note: ' Its prose was edited.' }), t - 20 * MIN);
  const h = mark();
  setRefuse({ kind: 'content', nth: 2 });
  await at(t);
  const r = requests(h); const v30 = view(WAR30);
  ok(r.filter((x) => x.kind === 'content').length === 2 && r.filter((x) => x.status === 429).length === 1 && hits.slice(h).filter((x) => x.status === 429).length === 3
    && job().state === 'stale copy' && job().counts.read === 20 && job().counts.notRead === 20 && v30.sides.length === 2 && v30.sidesFrom.stale?.includes(REFUSED)
    && v30.sidesFrom.checkedAt === iso(firstRead) && !since().length && job().nextKind === 'retry' && Date.parse(job().nextAt) - t === 5 * MIN
    && job().detail.endsWith(`; 20 articles not checked or not read (${REFUSED}): their last reading is kept, the oldest from ${fmtAt(firstRead)}`),
  'W17 a 429 on the second download batch: the 20 wars not read keep their sides, flagged as an older reading with the reason; nothing is recorded; not fresh; tried again 5 minutes later',
  { requests: r.map((x) => [x.kind, x.titles.length, x.status]), state: job().state, counts: job().counts, stale: v30.sidesFrom, next: [job().nextKind, job().nextAt], detail: job().detail });
  ok(links(WAR30) >= 2 && links('event:conflict-war-5-check') >= 2 && links(SECOND) >= 2, 'W21 the links of every war are kept, read in the run or not', { war30: links(WAR30), war5: links('event:conflict-war-5-check') });
  const wl = await W.warLayer(`war:${WAR30}`); const pl = await W.partiesLayer();
  ok(wl.stale === true && wl.fetchedAt === iso(firstRead) && pl.stale === true && pl.fetchedAt === iso(firstRead) && /; 20 wars from an older reading\./.test(pl.note),
    'W28 the war’s sides say so (stale, with the reason); the map’s two war layers give the oldest check as their date, and stale', { wl: [wl.fetchedAt, wl.stale, wl.note], pl: [pl.fetchedAt, pl.stale, pl.note] });
  // D5 (Review B): "Sides in one war" carries the war's own provenance for its legend: the revision link (oldid),
  // the revision's time, the check, and the older-copy label with its reason, as on the war's card.
  ok(!!wl.sidesFrom && JSON.stringify(wl.sidesFrom) === JSON.stringify(v30.sidesFrom) && /[?&]oldid=\d+/.test(wl.sidesFrom.url) && !!wl.sidesFrom.stale,
    'D5 the war layer gives the legend the war’s own provenance: its article linked to the revision read (oldid), the revision’s time, the check and the older-copy label', wl.sidesFrom);
  // (Review B) A war asked for by its id is that war or an error saying so: never the default war in its place,
  // and never "still being read" for something that is not a war.
  const layerErr = async (l: string) => { try { await W.warLayer(l); return 'no error'; } catch (e: any) { return e.message; } };
  const wrongIds = [await layerErr('war:event:conflict-no-such-war-check'), await layerErr('war:country:TCD')];
  ok(same(wrongIds, ['No war is known by the id “event:conflict-no-such-war-check”.', 'No war is known by the id “country:TCD”.']),
    'D5 the war layer asked for an id that is no war says so (502), instead of showing the default war or “still being read”', wrongIds);
  // D5: each layer's note names the revisions its sides come from (and the war layer the reason its copy is older).
  const dayOf = (x: string) => new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const revs = W.conflictsPayload().conflicts.flatMap((c: any) => [c, ...c.theatres]).filter((c: any) => c.sidesFrom && !c.longRunning).map((c: any) => c.sidesFrom.revisedAt).sort();
  ok(pl.note.startsWith(`Belligerents as listed in each war’s Wikipedia infobox, from revisions of ${dayOf(revs[0])} to ${dayOf(revs.at(-1))}, checked ${fmtAt(firstRead)}; 20 wars from an older reading.`)
    && wl.note.endsWith(`Sides as given in the infobox of Wikipedia’s “War 30 (check)”, revision of ${fmtAt(v30.sidesFrom.revisedAt)} (${v30.sidesFrom.stale}).`),
  'D5 the layers’ notes give the revisions read: the parties layer their first and last dates and the oldest check, the war layer its revision’s time and why its copy is older', { pl: pl.note, wl: wl.note });
  setRefuse(null); N.resetHosts();
  const t2 = await next();
  ok(job().state === 'ok' && job().counts.read === 20 && !view(WAR30).sidesFrom.stale && view(WAR30).sidesFrom.checkedAt === iso(t2) && !since().length, 'the retry 5 minutes later reads the twenty; still nothing to record', { detail: job().detail });
});

// ───────────────────────── W18-W20. Readings without sides, refusals, a restart ─────────────────────────
console.log('A revision without a conflict infobox');
since = newSince();
await step(async () => {
  const t = dueAt(), kept = records()['Second war (check)'];
  edit('Second war (check)', invoked({ box: false }), t - 150 * MIN);
  await at(t);
  const v = view(SECOND);
  ok(v.sides.length === 2 && ids(v, 'A').includes('country:TGO') && links(SECOND) >= 2
    && v.sidesFrom.partial === `No Infobox military conflict in the opening section of its revision of ${fmtAt(t - 150 * MIN)}; sides from the revision of ${fmtAt(kept.revisedAt)}`
    && v.sidesFrom.url === permalink('Second war (check)', kept.revid) && !since().length && job().state === 'ok',
  'W18 a revision without a conflict infobox keeps the last sides, flagged partial with the revision’s date, and records nothing', { from: v.sidesFrom, changes: since().map((c: any) => c.title) });
  // The box comes back as it was: nothing to record either.
  const t2 = dueAt();
  edit('Second war (check)', invoked({ side2: '{{flag|Ghana}}<br />{{flag|Burkina Faso}} {{small|(until 2032)}}' }), t2 - 150 * MIN);
  await at(t2);
  ok(!view(SECOND).sidesFrom.partial && !since().length, 'the box back as it was: the partial flag goes, nothing is recorded', { from: view(SECOND).sidesFrom, changes: since().map((c: any) => c.title) });
});
console.log('Wikipedia refusing the revision check');
since = newSince();
await step(async () => {
  const t = dueAt();
  setRefuse({ kind: 'revisions', nth: 1 });
  await at(t);
  ok(job().state === 'stale copy' && job().detail.startsWith(`Could not check the war articles for edits (${REFUSED}). Each war keeps its last reading, the oldest from `)
    && view(SECOND).sides.length === 2 && links(SECOND) >= 2 && view(WAR30).sides.length === 2 && links(WAR30) >= 2 && view(SECOND).sidesFrom.stale?.includes(REFUSED) && !since().length,
  'W19 the revision check refused: every war keeps its sides from its last reading, state “stale copy”, detail “Could not check the war articles for edits (…)”', { state: job().state, detail: job().detail });
  N.resetHosts();
});
console.log('After a restart that emptied the graph, with Wikipedia refusing');
await step(async () => {
  // The graph forgets the wars inside the rows, the rows' sides and every war link; the store keeps the readings.
  // (A war is taken out of the graph's index by type before it is deleted: a new process has no trace of it.)
  for (const e of G.listByType('event')) {
    if (e.attrs?.kind === 'theatre') { G.upsertEntity({ id: e.id, type: 'forgotten (check)' } as any); G.entities.delete(e.id); }
    else if (e.attrs?.sides) e.attrs = { ...e.attrs, sides: undefined, sidesFrom: undefined };
  }
  G.setLiveRels('wp-war-sides', []);
  ok(!view(SECOND) && !links(WAR30), 'the graph is empty of wars');
  setRefuse({ all: true });
  const newBefore = job().lastNewAt;
  const t = dueAt(); await at(t);
  ok(job().lastNewAt === newBefore && job().lastRunAt === iso(t), 'sides given back from the store are not new information: the job’s “last new information” time stays', { before: newBefore, after: job().lastNewAt });
  ok(view(SECOND)?.sides.length === 2 && links(SECOND) >= 2 && view(WAR30)?.sides.length === 2 && view('event:conflict-war-1-check')?.sides.length === 2 && links('event:conflict-war-1-check') >= 2 && job().state === 'stale copy',
    'W20 after the graph is emptied (a restart) and with Wikipedia refusing, the next run shows every war’s sides again from the store', { state: job().state, detail: job().detail });
  setRefuse(null); N.resetHosts();
  await next();
  ok(job().state === 'ok' && !view(SECOND).sidesFrom.stale, 'once Wikipedia answers, the next try is fresh again', job().detail);
});

// ───────────────────────── W22. Late: after two days off; on time: 5 s after the due time ─────────────────────────
console.log('After two days off');
since = newSince();
await step(async () => {
  const lastFresh = job().lastFreshAt;
  const r = SC._test.now() + 2 * DAY;
  const SIDE2 = '{{flag|Ghana}}<br />{{flag|Burkina Faso}} {{small|(until 2032)}}';
  const ner = edit('Second war (check)', invoked({ side1: '{{flagdeco|Togo}} [[Togo]]<br />{{flag|Niger}}', side2: SIDE2 }), r - DAY);
  // A full restart: the list is not loaded in the new process, so the war job's first run waits.
  delete A.liveStatus.conflicts;
  restart(r, ['war-sides']);
  await at(r + 65_000);
  const waited = [job().state, job().lastReason, job().detail];
  SC._test.only(['war-sides', 'live-data']);
  await at(r + 68_500); // live-data's catch-up run reads the list
  await at(r + 72_000); // the war job, asked within a second of it
  const c = CH.getChange(`war:p102:joined:country:NER:${ner.revid}`);
  ok(waited[0] === 'waiting' && waited[1] === 'catch-up' && job().lastReason === 'soon' && since().length === 1 && c && c.importance === 6
    && c.detail.endsWith(`still listed at the check of ${fmtAt(r + 72_000)}. Found after the terminal was not running, since ${fmtAt(lastFresh)}. Importance lowered to 6: found late.`),
  'W22 after 2 days off, the change the first reading finds says “Found after the terminal was not running, since …” and is one lower', { waited, reason: job().lastReason, c });
  SC._test.only(['war-sides']);
  const t = dueAt();
  const ben = edit('Second war (check)', invoked({ side1: '{{flagdeco|Togo}} [[Togo]]<br />{{flag|Niger}}<br />{{flag|Benin}}', side2: SIDE2 }), t - 150 * MIN);
  await at(t);
  const c2 = CH.getChange(`war:p102:joined:country:BEN:${ben.revid}`);
  ok(job().lastReason === 'regular' && c2 && c2.importance === 7 && !/Found|late/.test(c2.detail), 'W22 a regular run 5 s after its due time is not late', c2);
});

// ───────────────────────── W23. At most 12 changes a run ─────────────────────────
console.log('Fifteen changes found in one catch-up');
since = newSince();
await step(async () => {
  const r = SC._test.now() + DAY;
  for (let i = 1; i <= 15; i++) edit(`War ${i} (check)`, generated(i, { side1: '<br />{{flag|Niger}}', note: ' Its prose was edited.' }), r - 12 * HOUR);
  restart(r, ['war-sides']); // the list stays loaded in this process: the catch-up run reads at once
  await at(r + 65_000);
  const all = since(); const more = all.find((c: any) => c.key === `war-sides:more:${iso(r + 65_000)}`);
  const each = all.filter((c: any) => /^war:p\d+:joined:country:NER:\d+$/.test(c.key));
  ok(job().lastReason === 'catch-up' && all.length === 13 && each.length === 12 && each.every((c: any) => /^War (\d|1[0-2]) \(check\): Niger now listed as fighting alongside Chad$/.test(c.title))
    && more && more.title === 'Sides of 3 more wars changed on Wikipedia' && more.url === LIST_URL && more.at === iso(r + 65_000)
    && more.detail.startsWith('War 13 (check); War 14 (check); War 15 (check): more than the 12 changes one run reports one by one. The Conflicts page shows their current sides.')
    && ['event:conflict-war-13-check', 'event:conflict-war-15-check'].every((id) => more.entityIds.includes(id)) && /^\d+ wars with sides .*; 13 changes recorded$/.test(job().detail),
  'W23 15 differences in one catch-up give 12 changes and one “Sides of 3 more wars changed on Wikipedia”', { reason: job().lastReason, n: all.length, titles: all.map((c: any) => c.title), more, detail: job().detail });
});

// ───────────────────────── W24, W25. A new reader version; a renamed article ─────────────────────────
console.log('A new reader version');
since = newSince();
await step(async () => {
  // As if the stored readings came from the reader before this one. Compared with what is read now, one of
  // them would be a change (Togo missing from the Second war's facts): taken afresh instead.
  const recs = records(); for (const r of Object.values<any>(recs)) r.reader = W.WAR_READER - 1; CH.kvSet('wars:articles', recs);
  const fx = facts(); for (const f of Object.values<any>(fx)) f.reader = W.WAR_READER - 1; delete fx.p102.states['country:TGO']; CH.kvSet('wars:facts', fx);
  const t = dueAt(); await at(t);
  ok(job().counts.read === job().counts.checked && job().counts.read >= 45 && /; read again with an updated reader: nothing recorded for this reading$/.test(job().detail) && !since().length
    && Object.values<any>(facts()).every((f) => f.reader === W.WAR_READER) && facts().p102.states['country:TGO'],
  'W24 a new reader version re-reads every article once and records nothing; the detail says so', { counts: job().counts, detail: job().detail, changes: since().map((c: any) => c.title) });
});
console.log('A renamed article');
since = newSince();
await step(async () => {
  const t = dueAt(); const old = PAGES.get('Second war (check)')!;
  PAGES.delete('Second war (check)'); REDIRECTS.set('Second war (check)', 'Second war of the check (check)');
  edit('Second war of the check (check)', old.text, t - 150 * MIN, old.pageid);
  await at(t);
  ok(view(SECOND)?.sidesFrom.title === 'Second war of the check (check)' && view(SECOND).sides.length === 2 && !G.getEntity('event:conflict-second-war-of-the-check-check') && !since().length && facts().p102.title === 'Second war of the check (check)',
    'W25 an article renamed (same page id, a redirect from its old title) keeps its entity id and records nothing', { from: view(SECOND)?.sidesFrom, changes: since().map((c: any) => c.title) });
  // The list's editors then link the new title: the war is still the same entity, and still nothing is recorded.
  const list = LIST;
  const renamed = { ...list, rows: list.rows.map((r: any) => ({ ...r, theatreLinks: r.theatreLinks.map((l: any) => (l.article === 'Second war (check)' ? { ...l, article: 'Second war of the check (check)', label: 'Second war of the check (check)' } : l)) })) };
  await reloadList(renamed);
  ok(job().state === 'ok' && view(SECOND)?.sides.length === 2 && view(SECOND).status === 'ongoing' && links(SECOND) >= 2 && !G.getEntity('event:conflict-second-war-of-the-check-check') && !since().length,
    'W25 once the list links the new title, the war keeps its entity id (by page id), its sides and links, and nothing is recorded', { state: job().state, second: view(SECOND) && [view(SECOND).status, view(SECOND).sides.length], dup: !!G.getEntity('event:conflict-second-war-of-the-check-check'), changes: since().map((c: any) => c.title) });
  await reloadList(list);
});

// ───────────────────────── W26. A partial list ─────────────────────────
console.log('A partial list');
since = newSince();
await step(async () => {
  await reloadList(listOf([genRow(1)])); // one row of three: a page being rewritten
  ok(A.liveStatus.conflicts.partial === true && G.getEntity(SECOND).attrs.status === 'ongoing' && G.getEntity(THIRD).attrs.status === 'ongoing' && G.getEntity(WAR30).attrs.status === 'ongoing'
    && links(SECOND) >= 2 && links(WAR30) >= 2 && !since().length,
  'W26 wars missing from a partial list stay ongoing, with their links', { partial: A.liveStatus.conflicts.partial, second: G.getEntity(SECOND)?.attrs.status, war30: G.getEntity(WAR30)?.attrs.status });
  await reloadList(listOf(ALL_ROWS()));
});

// ───────────────────────── W31. Empty answers and titles without an article ─────────────────────────
console.log('An empty answer, and a title without an article');
since = newSince();
await step(async () => {
  const t = dueAt();
  emptyNext = 'revisions';
  await at(t);
  ok(job().state === 'stale copy' && /^Could not check the war articles for edits \(Wikipedia’s answer left out some of the titles asked for\)/.test(job().detail)
    && view(SECOND).sides.length === 2 && view(WAR30).sides.length === 2 && links(SECOND) >= 2 && !since().length,
  'W31 an answer with no pages ({ "batchcomplete": true }) to the revision check: stale copy, every war keeps its sides, nothing recorded', { state: job().state, detail: job().detail });
  await next();
  ok(job().state === 'ok', 'the next try is fresh');
  await reloadList(listOf([rowA([...FIVE_SIX, ['Seventh war (check)', 2]]), genRow(1), genRow(21)])); // a red link: no article under this title
  ok(job().state === 'ok' && job().lastOutcome === 'fresh' && records()['Seventh war (check)']?.why === 'Wikipedia has no article under this title' && job().counts.checked === 46 && / 46 articles checked, /.test(job().detail) && !since().length,
    'W31 a title with no article counts as checked: the run is fresh and its detail counts it', { detail: job().detail, rec: records()['Seventh war (check)'] });
});

// ───────────────────────── W32. Frozen ─────────────────────────
console.log('No war article edited for 8 days');
await step(async () => {
  const newest = Math.max(...[...PAGES.values()].map((p) => Date.parse(p.ts)));
  let guard = 0;
  while (SC._test.now() - newest <= 8 * DAY && guard++ < 200) await next();
  ok(job().state === 'frozen' && job().lastOutcome === 'fresh' && job().newest === iso(newest), 'W32 a fresh run whose newest revision is 8 days old puts the job in state frozen', { state: job().state, newest: job().newest });
  const t = dueAt();
  edit('Sixth war (check)', PAGES.get('Sixth war (check)')!.text, t - DAY);
  await at(t);
  ok(job().state === 'ok', 'W32 a later revision 1 day old clears it', job().state);
});

// ───────────────────────── A refusal in the revision check stops the downloads too ─────────────────────────
console.log('Wikipedia refusing the second revision request');
since = newSince();
await step(async () => {
  // Twenty more wars make the revision check two requests (50 titles a request); the first finds four new
  // wars to download, the second is refused.
  const now = SC._test.now(), before = { ...A.liveStatus.conflicts }, list = LIST;
  for (let i = 41; i <= 60; i++) edit(`War ${i} (check)`, generated(i), now - 30 * DAY);
  setRefuse({ kind: 'revisions', nth: 2 });
  const h = mark();
  await reloadList(listOf([...list.rows, genRow(41)]));
  const r = requests(h), revs = r.filter((x) => x.kind === 'revisions');
  ok(revs.length === 2 && revs[1].status === 429 && !r.some((x) => x.kind === 'content') && job().state === 'stale copy' && job().counts.checked === 50 && job().counts.read === 0
    && !view('event:conflict-war-41-check')?.sides.length && !view('event:conflict-war-42-check') && view(WAR30)?.sides.length === 2 && !since().length,
  'after Wikipedia refused the second revision request, the run makes no other request: the four new wars the first one found are not downloaded in that run', { requests: r.map((x) => [x.kind, x.titles.length, x.status]), counts: job().counts, state: job().state, before: before.detail });
  setRefuse(null); N.resetHosts();
  await next();
  ok(job().state === 'ok' && view('event:conflict-war-41-check')?.sides.length === 2 && view('event:conflict-war-42-check')?.sides.length === 2 && view('event:conflict-war-60-check')?.sides.length === 2 && !since().length,
    'the retry 5 minutes later reads them (their first reading: nothing recorded)', { state: job().state, detail: job().detail });
  await reloadList(list);
});

// ───────────────────────── Nothing held yet, and the downloads refused ─────────────────────────
console.log('A first reading refused after its revision check');
since = newSince();
await step(async () => {
  // As in a data folder where the war job has never read an article: no records, no facts.
  await kvDelete('wars:articles'); await kvDelete('wars:facts');
  setRefuse({ kind: 'content', nth: 1 });
  const n = [...WE.selection(LIST.rows).keys()].length;
  await at(dueAt());
  ok(job().state === 'retrying' && job().lastOutcome === 'failed' && job().detail === `Could not read the war articles (${REFUSED}): ${n} of ${n} checked for edits, none read yet` && !since().length,
    'with no reading held, a run whose downloads are refused has failed (it has no older copy to show), and does not call itself a first reading', { state: job().state, outcome: job().lastOutcome, detail: job().detail });
  setRefuse(null); N.resetHosts();
  await next();
  // Every article read but the red link (W31), which has no article to read.
  ok(job().state === 'ok' && /; first reading: nothing recorded$/.test(job().detail) && job().counts.read === n - 1 && !since().length, 'the retry is the first reading: nothing recorded', job().detail);
});

// ───────────────────────── A first reading cut short ─────────────────────────
console.log('A first reading cut short by a refusal, then its edited wars refused too');
since = newSince();
let unreadId: string | undefined;
await step(async () => {
  await kvDelete('wars:articles'); await kvDelete('wars:facts');
  setRefuse({ kind: 'content', nth: 2 });
  await at(dueAt());
  const firstRead = SC._test.now(), never = job().counts.notRead;
  ok(job().state === 'stale copy' && job().counts.read > 0 && never > 0 && job().detail.includes('; first reading: nothing recorded; ')
    && job().detail.endsWith(`; ${never} articles not checked or not read (${REFUSED}): not read yet`) && !since().length,
  'a first reading cut short says its other articles are not read yet: it holds no reading of them to keep', { state: job().state, counts: job().counts, detail: job().detail });
  // A listed conflict whose own article was in the refused download: its card says why it has no sides.
  // (Which rows' own articles were in the first download depends on the selection's order: found, not assumed.)
  const sel = WE.selection(LIST.rows), held = records();
  const own = LIST.rows.filter((r: any) => sel.get(r.article) === r);
  const unreadRow = own.find((r: any) => !held[r.article]), readRow = own.find((r: any) => held[r.article]?.info);
  unreadId = unreadRow && `event:conflict-${unreadRow.slug}`;
  const notYet = unreadId && view(unreadId), readOne = readRow && view(`event:conflict-${readRow.slug}`);
  ok(notYet && !notYet.sides.length && notYet.sidesWhy === 'its Wikipedia article has not been read yet' && readOne?.sides.length === 2 && readOne.sidesWhy === null,
    'a listed conflict whose own article is not read yet says so (sidesWhy), one read shows its sides', { own: own.map((r: any) => [r.slug, !!held[r.article]]), notYet: notYet && [notYet.sides.length, notYet.sidesWhy], readOne: readOne && [readOne.sides.length, readOne.sidesWhy] });
  // (Review B) Its sides on the map ("Sides in one war") give the same reason.
  const mapWhy = unreadId ? await W.warLayer(`war:${unreadId}`).then(() => 'no error', (e: any) => e.message) : undefined;
  ok(mapWhy === `No sides to show for ${notYet?.name}: its Wikipedia article has not been read yet.`, 'D5 the war layer for that conflict gives the same reason', mapWhy);
  setRefuse(null); N.resetHosts();
  // The wars read so far are edited, and every download of the retry is refused.
  // (A record is kept under the title the list links; the page is under the article's own title.)
  const read = Object.values(records()).filter((r: any) => r.info).map((r: any) => r.title as string);
  for (const t of read) edit(t, PAGES.get(t)!.text + '\nEdited.', firstRead + MIN);
  setRefuse({ kind: 'content', nth: 1 });
  await next();
  ok(job().state === 'stale copy' && job().counts.notRead === never + read.length
    && job().detail.endsWith(`; ${never + read.length} articles not checked or not read (${REFUSED}): ${never} not read yet; the others keep their last reading, the oldest from ${fmtAt(firstRead)}`) && !since().length,
  'then the wars read before keep their last reading, with its date, and the others are still not read yet', { counts: job().counts, read: read.length, detail: job().detail });
  setRefuse(null); N.resetHosts();
  await next();
  ok(job().state === 'ok' && !job().counts.notRead && !since().length && unreadId && view(unreadId)?.sides.length === 2 && view(unreadId)?.sidesWhy === null,
    'the next retry reads them all (the listed conflict has its sides, and no reason for none); nothing recorded', { state: job().state, detail: job().detail, unread: unreadId && view(unreadId)?.sidesWhy });
});

// ───────────────────────── Row 7 after a first reading cut short ─────────────────────────
console.log('A war linked all along, first read after a first reading cut short, is not a new war');
since = newSince();
await step(async () => {
  // A data folder whose first reading Wikipedia cut short: a war between states that began 10 days ago was
  // linked from the list all along but not read. Read at the retry, it is no news: only baselined.
  await kvDelete('wars:articles'); await kvDelete('wars:facts'); await kvDelete('wars:linked');
  const list = LIST, now = SC._test.now();
  // A row of the lowest band: its wars are the last of the selection, in the download the refusal cuts off.
  const late = (links: [string, number][]) => row('late-conflict-check', 'Late conflict (check)', 'skirmish', links);
  const lw = edit('Late war (check)', simple('Late war (check)', now - 10 * DAY, '{{flag|Benin}}', '{{flag|Togo}}'), now - 9 * DAY);
  setRefuse({ kind: 'content', nth: 2 });
  await reloadList(listOf([...list.rows, late([['Late war (check)', 2]])]));
  const cut = [job().state, job().detail.includes('; first reading: nothing recorded; '), !!records()['Late war (check)']];
  setRefuse(null); N.resetHosts();
  await next();
  ok(same(cut, ['stale copy', true, false]) && job().state === 'ok' && view('event:conflict-late-war-check')?.interstate && facts()[`p${lw.pageid}`]
    && !CH.getChange(`war:p${lw.pageid}:new-interstate`) && !since().length,
  'a war between states linked all along but first read after a first reading cut short is only baselined, not “a new war between states”', { cut, state: job().state, changes: since().map((c: any) => c.title) });
  // A war linked after that first reading is still news.
  const nw = edit('Later war (check)', simple('Later war (check)', SC._test.now() - 5 * DAY, '{{flag|Ghana}}', '{{flag|Togo}}'), SC._test.now() - 4 * DAY);
  await reloadList(listOf([...list.rows, late([['Late war (check)', 2], ['Later war (check)', 2]])]));
  ok(CH.getChange(`war:p${nw.pageid}:new-interstate`) && since().length === 1, 'a war between states linked after the first reading, started 5 days before, is still recorded', since().map((c: any) => c.title));
  await reloadList(list);
});

// ───────────────────────── W17b. Wikipedia names how long to wait (fixes3's F12) ─────────────────────────
console.log('Wikipedia asking the terminal to wait 10 minutes (Retry-After: 600)');
since = newSince();
await step(async () => {
  // Three wars edited; the first download is answered 429 with Retry-After: 600. The gate does not sleep a
  // wait that long inside a request: it skips the host until then and the request fails at once. The run
  // ends there (an older copy kept), and the scheduler brings it back a second after the time Wikipedia
  // named, without moving the retry ladder: the source did not fail, it asked for a pause.
  const t = dueAt(), retriesBefore = job().retries;
  for (const i of [1, 2, 3]) edit(`War ${i} (check)`, PAGES.get(`War ${i} (check)`)!.text + '\nEdited for W17b.', t - 20 * MIN);
  setRefuse({ kind: 'content', nth: 1, retryAfter: 600 });
  const h = mark();
  await at(t);
  const r = requests(h), refusedHits = hits.slice(h).filter((x) => x.status === 429);
  const wp = N.hostHealth().find((x: any) => x.host === 'en.wikipedia.org');
  const openUntil = wp?.openUntil ? Date.parse(wp.openUntil) : NaN, retryAt = job().retryAt ? Date.parse(job().retryAt) : NaN;
  ok(retriesBefore === 0 && refusedHits.length === 1 && r.filter((x) => x.kind === 'content').length === 1 && r.length === r.filter((x) => x.kind !== 'content').length + 1
    && job().state === 'stale copy' && job().counts.notRead === 3 && view('event:conflict-war-1-check')?.sides.length === 2 && view('event:conflict-war-1-check')?.sidesFrom.stale?.includes(REFUSED)
    && wp?.state === 'open' && /asked us to wait \(rate limit\)/.test(wp.reason || '') && Math.abs(openUntil - (t + 600_000)) <= 2000
    && job().nextKind === 'retry' && Math.abs(retryAt - (openUntil + 1000)) <= 2000 && job().retries === retriesBefore && !since().length,
  'W17b a 429 with Retry-After: 600 ends the run at once (one try, no other request), an older copy kept; back a second after the time Wikipedia named, the retry ladder unchanged',
  { requests: r.map((x) => [x.kind, x.titles.length, x.status]), refused: refusedHits.length, state: job().state, counts: job().counts, gate: wp && [wp.state, wp.reason, wp.openUntil], next: [job().nextKind, job().retryAt, job().retries, retriesBefore] });
  setRefuse(null);
  await at(retryAt + 1000);
  ok(job().state === 'ok' && job().retries === 0 && !job().counts.notRead && !since().length, 'W17b the run a second after Wikipedia’s time reads the three wars; nothing recorded (a note in the prose changes no side)', { state: job().state, detail: job().detail });
  N.resetHosts();
});

// ───────────────────────── The ally a change names ─────────────────────────
console.log('The ally of a state newly fighting is a state listed directly on its side');
since = newSince();
await step(async () => {
  // Mali is listed under an armed group (a member of the entry above it), before Chad; both join in one edit.
  const t = dueAt();
  const nested = edit('War 16 (check)', generated(16).replace('| combatant1 = {{flag|Chad}}', '| combatant1 = * [[Front A16 (check)]]\n** {{flag|Mali}}\n* {{flag|Chad}}\n* {{flag|Niger}}'), t - 150 * MIN);
  await at(t);
  const ner = CH.getChange(`war:p${nested.pageid}:joined:country:NER:${nested.revid}`), mli = CH.getChange(`war:p${nested.pageid}:joined:country:MLI:${nested.revid}`);
  ok(since().length === 2 && ner?.title === 'War 16 (check): Niger now listed as fighting alongside Chad' && mli?.title === 'War 16 (check): Mali now listed as fighting alongside Chad',
    'a change’s ally is the first state listed directly on the side (Chad), not one listed under an armed group above it (Mali)', since().map((c: any) => c.title));
});

// ───────────────────────── Upserts that do not grow (correction 21) ─────────────────────────
await step(async () => {
  // upsertEntity appends timelines, and the wars are upserted on every run (every 3 hours).
  const theatres = G.listByType('event').filter((e: any) => e.attrs?.kind === 'theatre');
  const groups = G.listByType('group').filter((e: any) => e.sources?.includes('wikipedia-war-sides'));
  ok(theatres.length >= 10 && groups.length >= 10 && [...theatres, ...groups].every((e: any) => !e.timeline?.length),
    'after dozens of runs the wars inside the rows and the armed groups have no timeline', { theatres: theatres.length, groups: groups.length, grown: [...theatres, ...groups].filter((e: any) => e.timeline?.length).slice(0, 3).map((e: any) => [e.id, e.timeline.length]) });
});

// ───────────────────────── D3. The war job's state in words ─────────────────────────
console.log('The war job’s state in words (Conflicts page, profiles, a war’s card)');
await step(async () => {
  const SW = await imp('src/pages/profile/sidesWords.ts');
  const now = SC._test.now(); CLOCK.setClock(now);
  const twoH = iso(now - 2 * HOUR), why = `Could not check the war articles for edits (${REFUSED})`;
  const line = (state: string, o: any = {}) => SW.sidesStatusLine({ state, ...o });
  const want: [string, string, boolean][] = [
    [line('waiting'), 'Sides: waiting for the conflict list; they follow within a minute of it.', true],
    [SW.sidesStatusLine(null), 'Sides: waiting for the conflict list; they follow within a minute of it.', true],
    [line('waiting', { oldList: true }), 'Sides: waiting for the conflict list to be read again (the copy held is from before this version and has no links to the wars inside each conflict); they follow within a minute of it.', true],
    [line('running'), 'Sides: being read from each war’s Wikipedia article…', true],
    [line('running', { lastOkAt: twoH, fetchedAt: twoH }), 'Sides checked against each war’s Wikipedia article 2 h ago (every 3 hours; only edited articles are read again).', false],
    [line('ok', { lastOkAt: twoH, fetchedAt: twoH }), 'Sides checked against each war’s Wikipedia article 2 h ago (every 3 hours; only edited articles are read again).', false],
    [line('stale copy', { lastOkAt: twoH, detail: why }), `Sides could not all be checked (${REFUSED}). Each war shows its last reading, with its date.`, false],
    [line('retrying', { lastOkAt: twoH, detail: why }), `Sides could not all be checked (${REFUSED}). Each war shows its last reading, with its date.`, false],
    [line('overdue', { lastOkAt: twoH, detail: why }), `Sides could not all be checked (${REFUSED}). Each war shows its last reading, with its date.`, false],
    [line('frozen', { lastOkAt: twoH, fetchedAt: twoH, newest: iso(now - 8 * DAY), detail: '130 wars with sides (122 inside 24 listed conflicts); 0 changes recorded' }),
      `Sides checked against each war’s Wikipedia article 2 h ago, but none of the articles shows an edit since ${SW.utcAt(iso(now - 8 * DAY))}, which is unusual: the check may be stuck. Each war shows its last reading, with its date.`, false],
    [line('failed', { detail: why }), `Sides could not be read yet (${REFUSED}); the terminal tries again on its own.`, true],
  ];
  // (Review B) Times are in UTC whatever the zone of the computer the page runs on.
  const tz = process.env.TZ; process.env.TZ = 'Asia/Kolkata';
  const zoned = [SW.utcAt('2026-12-07T23:46:00Z'), SW.utcAt('2026-03-29T00:30:00Z', true)];
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  ok(/\b7\b/.test(zoned[0]) && zoned[0].endsWith(', 23:46 UTC') && /\b29\b/.test(zoned[1]) && zoned[1].endsWith(', 00:30 UTC'),
    'D2 a revision’s time and its check are given in UTC whatever the zone of the computer showing them', zoned);
  const states = ['waiting', null, 'waiting (old list)', 'running', 'running after a success', 'ok', 'stale copy', 'retrying', 'overdue', 'frozen', 'failed'];
  // The job's own details, as the runs write them: the reason alone goes into the sentence.
  const cut = `130 wars with sides (122 inside 24 listed conflicts); 1034 armed groups; 209 articles checked, 173 edited since the last check and read again; first reading: nothing recorded; 36 articles not checked or not read (${REFUSED}): not read yet`;
  const all = `${why}. Each war keeps its last reading, the oldest from 2026-12-09 02:44 UTC.`;
  want.push([line('stale copy', { lastOkAt: twoH, detail: cut }), `Sides could not all be checked (${REFUSED}). Each war shows its last reading, with its date.`, false]);
  want.push([line('stale copy', { lastOkAt: twoH, detail: all }), `Sides could not all be checked (${REFUSED}). Each war shows its last reading, with its date.`, false]);
  want.push([line('failed', { detail: `Could not read the war articles (${REFUSED}): 209 of 209 checked for edits, none read yet` }), `Sides could not be read yet (${REFUSED}); the terminal tries again on its own.`, true]);
  states.push('stale copy (a first reading cut short)', 'stale copy (nothing checked)', 'failed (nothing read)');
  const wrong = want.map(([got, w], i) => [states[i], got, w]).filter(([, got, w]) => got !== w);
  ok(!wrong.length, 'D3 every state of the war job has its sentence: waiting, running with and without an earlier success, ok, stale copy, retrying, overdue, frozen (no edit seen for a week), and failed with nothing read yet; the reason alone is taken from the run’s detail', wrong);
  const nr = [SW.sidesNotReadYet({ state: 'waiting' }), SW.sidesNotReadYet({ state: 'running' }), SW.sidesNotReadYet({ state: 'failed', detail: why }), SW.sidesNotReadYet({ state: 'running', lastOkAt: twoH }), SW.sidesNotReadYet({ state: 'stale copy', lastOkAt: twoH }), SW.sidesNotReadYet({ state: 'ok', lastOkAt: twoH })];
  ok(same(nr, [true, true, true, false, false, false]), 'D3 a war with no sides says why only while nothing has been read (waiting, a first reading, failed); otherwise its last reading is shown', nr);
  // The Conflicts page's list sentence dates the copy shown by when it was read from Wikipedia, not by when
  // the terminal last loaded it (after a restart a 9-day-old copy is loaded at once), and says why it could not be read.
  const ll = [SW.listLine(null), SW.listLine({ ok: true, at: iso(now), fetchedAt: iso(now - 9 * DAY), stale: true }), SW.listLine({ ok: true, at: iso(now), fetchedAt: twoH, stale: false }),
    SW.listLine({ ok: false, at: iso(now), detail: '429 from en.wikipedia.org', fetchedAt: iso(now - 9 * DAY) }), SW.listLine({ ok: false, at: iso(now), detail: '429 from en.wikipedia.org' })];
  ok(same(ll, ['The list has not been loaded since the terminal started.', 'List read 9 d ago (an older copy: the terminal tries again on its own).', 'List read 2 h ago.',
    'The list could not be read (429 from en.wikipedia.org); the copy read 9 d ago is shown.', 'The list could not be read (429 from en.wikipedia.org).']),
  'the Conflicts page dates the list by when it was read from Wikipedia (an older copy says so), and says why it could not be read', ll);
  // D5: when no war has sides, the two map layers answer with the job's state (sent as 502 { error }).
  const ns = [W.noSidesWords(null), W.noSidesWords({ state: 'waiting' }), W.noSidesWords({ state: 'running' }), W.noSidesWords({ state: 'failed', detail: `Could not read the war articles (${REFUSED}): 50 of 213 checked for edits, none read yet` })];
  ok(same(ns, ['War sides are waiting for the conflict list — try again in a minute.', 'War sides are waiting for the conflict list — try again in a minute.', 'War sides are still being read from each war’s Wikipedia article — try again in a minute.',
    `War sides unavailable: Could not read the war articles (${REFUSED}): 50 of 213 checked for edits, none read yet`]),
  'D5 with no war to show, the layers say why: waiting for the list, a first reading under way, or failed with nothing read and its reason', ns);
});

// ───────────────────────── Two forms seen in live answers ─────────────────────────
console.log('The reader: an indented list template, and a "see" note under a side');
await step(async () => {
  // Invented, in the forms seen in live opening sections: {{ubil|…}} (an unbulleted indented list) and a
  // pointer to another article written as a line of a side.
  const box = `{{Infobox military conflict
| conflict = Listed war (check)
| date = {{start date|2019|5|1|df=y}} – present
| status = Ongoing
| combatant1 = {{flag|Chad}}<br />'''Supported by:'''<br />{{flag|Benin}}<br />''For details, see [[Check suppliers (check)]]''
| combatant2 = {{ubil
|[[Front U (check)]]
|{{flag|Ghana}}
}}
}}`;
  const w = WE.parseWarInfo('Listed war (check)', WE.findInfobox(box));
  const names = w.sides.map((x: any) => x.participants.map((p: any) => p.name));
  ok(same(names, [['Chad', 'Benin'], ['Front U (check)', 'Ghana']]), 'the reader takes the items of {{ubil|…}} as participants, and a “For details, see …” line as no participant', names);
});

// ───────────────────────── W27. Identity ─────────────────────────
ok(hits.length > 100 && hits.every((x) => x.ua.startsWith('GlobalIntelligenceTerminal/') && !x.cookie), 'W27 every request carries the terminal’s User-Agent and no cookie', hits.filter((x) => !x.ua.startsWith('GlobalIntelligenceTerminal/') || x.cookie).slice(0, 3).map((x) => [x.ua, x.cookie, x.url.slice(0, 100)]));

SC._test.reset(); SC._test.unpin();
A._liveTest.steps(null);
await C.pendingWrites();
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll war checks passed');
process.exit(failures ? 1 : 0);
