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
let refuse: { kind?: Kind; nth?: number; all?: boolean; seen: number; urls: Set<string> } | null = null;
const setRefuse = (r: { kind?: Kind; nth?: number; all?: boolean } | null) => { refuse = r ? { ...r, seen: 0, urls: new Set() } : null; };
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
      return new Response('You are making too many requests to the API.', { status: 429, headers: { 'content-type': 'text/plain' } });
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
A._liveTest.steps([['conflicts', 'wikipedia-conflicts', async (ctx: any) => { if (LIST) { await C._test.forget(KEY); seed(KEY, LIST); } return A.loadConflicts(ctx); }]]);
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
const FIRST = 'event:conflict-first-war-check', SECOND = 'event:conflict-second-war-check', THIRD = 'event:conflict-third-war-check';

// ───────────────────────── W1. The job ─────────────────────────
console.log('The war job');
A.startLiveData(); W.startWarSides(); SC._test.only(['war-sides', 'live-data']);
SC._test.pin(T0); SC.startScheduler();
{
  const s = job();
  ok(s && s.group === 'world' && s.everyMs === 3 * HOUR && s.sourceIds.join() === 'wikipedia-war-sides' && /every 3 hours/.test(s.rhythm) && s.expectNewestDays === 7,
    'W1 the job is registered: war-sides, group world, every 3 hours, source wikipedia-war-sides, a rhythm, expectNewestDays 7', s && { group: s.group, everyMs: s.everyMs, sourceIds: s.sourceIds, rhythm: s.rhythm, expectNewestDays: s.expectNewestDays });
}

// ───────────────────────── W29. Upgrade from the development branch (F1) ─────────────────────────
console.log('Upgrade from a data folder of the development branch, with Wikipedia refusing');
{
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
  setRefuse(null); N.resetHosts();
}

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
{
  // Main's batch of the same three wars, read a day earlier, with sides that differ from today's.
  const titles = ROW_A_LINKS.map(([t]) => t).sort();
  const infos = Object.fromEntries(titles.map((t) => [t, { ...WE.parseWarInfo(t, WE.findInfobox(t === 'Third war (check)' ? thirdBox() : PAGES.get(t)!.text)!), sides: [] }]));
  seed(`wp:wars:v11:${crypto.createHash('sha1').update(titles.join('|')).digest('hex')}`, { infos, notFound: [], errors: [] }, iso(TM - DAY));
}
LIST = listOf([rowA()]);
CLOCK.setClock(TM); SC._test.pin(TM);
A.startLiveData(); W.startWarSides(); SC._test.only(['war-sides', 'live-data']); SC.startScheduler();
await at(TM + 1000); // live-data: the list from its version-2 copy
let h0 = mark();
await at(TM + 65_000); // the war job's run at start
{
  const r = requests(h0);
  const byKind = (k: Kind) => r.filter((x) => x.kind === k);
  const first = view(FIRST);
  ok(byKind('revisions').length === 1 && byKind('content').length === 2 && byKind('content')[0].titles.length === 3 && byKind('content')[1].titles.join() === 'Template:Third war (check) infobox' && r.length === 3
    && ids(first, 'A').includes('country:TCD') && ids(first, 'B').includes('country:NER') && !ids(first, 'B').includes('country:MLI'),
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
}
SC._test.only(['war-sides']); // from here the list changes only when a check reloads it

// ───────────────────────── W5. Only edited articles are read ─────────────────────────
console.log('Only the articles edited since are read again');
h0 = mark();
let tRun = await next();
{
  const r = requests(h0);
  ok(r.length === 1 && r[0].kind === 'revisions' && r[0].titles.length === 4 && job().state === 'ok' && /3 articles checked, 0 edited since the last check and read again; 0 changes recorded$/.test(job().detail),
    'W5 an unchanged article is not downloaded again: the run 3 hours later makes one revision request (its three articles and the infobox template) and no download', { requests: r.map((x) => [x.kind, x.titles]), detail: job().detail });
  const sf = view(SECOND)?.sidesFrom;
  const rec = PAGES.get('Second war (check)')!;
  ok(sf && sf.url === permalink('Second war (check)', rec.revid) && /oldid=\d+$/.test(sf.url) && sf.revisedAt === rec.ts && sf.checkedAt === iso(tRun) && sf.readAt === iso(TM + 65_000) && !sf.stale,
    'W28 a war’s sides say where they come from: the revision’s permanent link (oldid), its time, when it was read and when last found current', sf);
}

console.log('Finished part one');
A._liveTest.steps(null);
await C.pendingWrites();
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll war checks passed');
process.exit(failures ? 1 : 0);
