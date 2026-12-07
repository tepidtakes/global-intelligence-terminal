// Offline checks for TODAY (npm run check:today): the instant a brief is due in any zone, what each
// section holds and what it leaves to another, the caps and their "more" counts, the editions and
// places, the last visit, each reader's privacy, no request on a page view, the wiring, and the
// notes on when sources began to be tracked. The three reader stories of the brief are checks 0a to
// 0c. Every fixture here is made up: titles start "Made up:", links go to example.org.
// Run: npm run check:today
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';

// A pinned clock the checks move themselves, never the real date.
const RealDate = Date; const T0 = RealDate.parse('2027-03-26T12:00:00Z'); let clock = T0;
class PinnedDate extends RealDate { constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(clock); } static now() { return clock; } }
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-today-check-'));
delete process.env.TERMINAL_PUBLIC_URL;
// Nothing here may reach the network: every request is recorded and fails.
const calls: string[] = [];
globalThis.fetch = (async (u: any) => { calls.push(String(u)); throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const iso = (ms: number) => new RealDate(ms).toISOString();

const DB = await imp('server/db.ts');
const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
await imp('server/alerts.ts'); // registers 'alert-delivery' at import, as the server does
const DL = await imp('server/deadlines.ts');
const C = await imp('server/data/curated.ts');
const T = await imp('server/today.ts');
const AUTH = await imp('server/auth.ts');
const { priv } = await imp('server/private.ts');
const GR = await imp('server/graph.ts');
for (const [k, l, i] of [['hazard', 'Disaster alerts', '🌋'], ['outbreak', 'Disease outbreak notices', '🦠']]) if (!CH.CHANGE_KINDS[k]) CH.registerChangeKind(k, l, i);

// The scheduler on the pinned clock. Not reset first: the data folder is new, and 'alert-delivery'
// (registered at import, never run here) must stay listed as a job in a good state (check 5). The
// brief's own job 'today-digest' (registered at import too) does not run in checks 1 to 7, 0b, 0c,
// 15 and 17, whose clock jumps by days: it runs in the checks of the daily brief, each in a world of
// its own (0a, 8 to 14 and 18).
SC._test.pin(T0); SC._test.only(['test-feed']); T.startToday(); SC.startScheduler();
/** Move both clocks together and let what is due run. */
const at = async (ms: number, mono?: number) => { clock = ms; await SC._test.tick(ms, mono); await SC._test.idle(); };
let calendar: any[] = [];
T._test.setCalendarReader(() => calendar);

// The routes, mounted as server/index.ts mounts them.
const express = (await import('express')).default;
const app = express(); const api = express.Router();
app.use(express.json()); app.use(AUTH.sessionMiddleware);
api.post('/auth/register', AUTH.register);
T.registerTodayRoutes(api, priv);
api.use(priv);
app.use('/api', api);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
type Res = { status: number; body: any; headers: http.IncomingHttpHeaders };
const call = (method: string, p: string, o: { body?: unknown; cookie?: string } = {}) => new Promise<Res>((resolve, reject) => {
  const data = o.body === undefined ? undefined : JSON.stringify(o.body);
  const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false,
    headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(o.cookie ? { Cookie: o.cookie } : {}) } }, (res) => {
    let d = ''; res.on('data', (c) => (d += c));
    res.on('end', () => { let body: any = d; try { body = JSON.parse(d); } catch { /* not JSON */ } resolve({ status: res.statusCode || 0, body, headers: res.headers }); });
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});
type Reader = { id: string; cookie: string; name: string };
const reader = async (name: string): Promise<Reader> => {
  const r = await call('POST', '/api/auth/register', { body: { email: `made-up-${name}@example.org`, password: 'made-up-password' } });
  return { id: r.body.id, cookie: String((r.headers['set-cookie'] as string[] | undefined)?.[0] || '').split(';')[0], name };
};
const watch = (who: Reader, ids: string[]) => DB.run('UPDATE watchlists SET entity_ids = ? WHERE user_id = ?', JSON.stringify(ids), who.id);
const page = (who: Reader | null, q = '') => call('GET', `/api/today${q ? `?${q}` : ''}`, { cookie: who?.cookie });
const sec = (b: any, id: string) => b.sections.find((s: any) => s.id === id);
const linesOf = (s: any) => (s?.groups || []).flatMap((g: any) => g.lines);
const keysOf = (b: any, id?: string) => (id ? linesOf(sec(b, id)) : b.sections.flatMap(linesOf)).map((l: any) => l.key);
const groupOf = (s: any, key: string) => s.groups.find((g: any) => g.key === key);

let n = 0;
/** Record a made-up change at time `when` (default: now). */
function made(o: { kind: string; ids: string[]; imp: number; title?: string; source?: string; when?: number; key?: string; url?: string | null; grp?: string; magnitude?: number; owner?: string }) {
  n++; const key = o.key ?? `made-up:${n}`; const prev = clock; clock = o.when ?? clock;
  CH.recordChange({ key, kind: o.kind, entityIds: o.ids, title: `Made up: ${o.title ?? key}`, ...(o.url === null ? {} : { url: o.url ?? `https://example.org/made-up/${n}` }),
    sourceId: o.source ?? 'eu-fsf', quality: 'official', importance: o.imp, ...(o.magnitude !== undefined ? { magnitude: o.magnitude } : {}), ...(o.grp ? { grp: o.grp } : {}),
    ...(o.owner ? { owner: o.owner } : {}), at: iso(clock) });
  clock = prev; return key;
}
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const utcDay = (s: string) => `${Number(s.slice(8, 10))} ${MON[Number(s.slice(5, 7)) - 1]}`;

const A = await reader('a'), B = await reader('b');
ok(A.id && A.cookie.startsWith('git_session=') && B.id && A.id !== B.id, 'two made-up readers are registered and signed in');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n1. The instant a brief is due, the local date, and the zone');
const CASES: [string, string, string, string][] = [
  ['2027-03-27', '07:00', 'Europe/London', '2027-03-27T07:00'], ['2027-03-28', '07:00', 'Europe/London', '2027-03-28T06:00'], ['2027-03-28', '01:30', 'Europe/London', '2027-03-28T01:00'],
  ['2027-10-30', '07:00', 'Europe/London', '2027-10-30T06:00'], ['2027-10-31', '07:00', 'Europe/London', '2027-10-31T07:00'], ['2027-10-31', '01:30', 'Europe/London', '2027-10-31T00:30'],
  ['2027-03-14', '02:30', 'America/New_York', '2027-03-14T07:00'], ['2026-11-01', '01:30', 'America/New_York', '2026-11-01T05:30'], ['2026-09-06', '00:00', 'America/Santiago', '2026-09-06T04:00'],
  ['2026-12-07', '07:00', 'Asia/Kolkata', '2026-12-07T01:30'], ['2026-12-07', '07:00', 'Pacific/Chatham', '2026-12-06T17:15'], ['2027-10-03', '02:15', 'Australia/Lord_Howe', '2027-10-02T15:30'],
];
for (const [d, tm, z, want] of CASES) { const got = iso(T.dueInstant(d, tm, z)).slice(0, 16); ok(got === want, `${d} ${tm} in ${z} is due at ${want}Z`, got); }
ok(T.localDate(RealDate.parse('2027-03-26T14:59:00Z'), 'Asia/Tokyo') === '2027-03-26' && T.localDate(RealDate.parse('2027-03-26T15:00:00Z'), 'Asia/Tokyo') === '2027-03-27', 'Tokyo’s date turns at 15:00 UTC');
{
  const bad = await call('PUT', '/api/today/settings', { cookie: A.cookie, body: { zone: 'Mars/Olympus_Mons' } });
  ok(bad.status === 400 && bad.body.error === 'Unknown time zone', 'an unknown zone gets 400 "Unknown time zone" on PUT /api/today/settings', bad);
  const badTime = await call('PUT', '/api/today/settings', { cookie: A.cookie, body: { time: '7:00' } });
  const badEd = await call('PUT', '/api/today/settings', { cookie: A.cookie, body: { edition: 'antarctica' } });
  ok(badTime.status === 400 && badEd.status === 400, 'a time not written HH:MM and an unknown edition are refused too', [badTime.status, badEd.status]);
  const signedOut = await call('PUT', '/api/today/settings', { body: { zone: 'Europe/London' } });
  ok(signedOut.status === 401, 'signed out, the settings ask to sign in', signedOut.status);
  const first = await call('POST', '/api/today/zone', { cookie: A.cookie, body: { zone: 'Europe/Paris' } });
  const rowA = DB.get('SELECT zone, zone_from, schedule_from FROM today_readers WHERE user_id = ?', A.id);
  ok(first.status === 200 && first.body.changed && rowA.zone === 'Europe/Paris' && rowA.zone_from === 'browser' && rowA.schedule_from === iso(clock), 'the browser’s zone is taken when none is known, and sends start from now', rowA);
  const set = await call('PUT', '/api/today/settings', { cookie: A.cookie, body: { zone: 'Europe/London', time: '07:00' } });
  const again = await call('POST', '/api/today/zone', { cookie: A.cookie, body: { zone: 'Asia/Dubai' } });
  ok(set.status === 200 && set.body.zone === 'Europe/London' && set.body.zoneFrom === 'chosen' && !again.body.changed && DB.get('SELECT zone FROM today_readers WHERE user_id = ?', A.id).zone === 'Europe/London',
    'a zone the reader chose is never replaced by a browser’s report', [set.body, again.body]);
  await call('PUT', '/api/today/settings', { cookie: B.cookie, body: { zone: 'Asia/Tokyo', time: '08:00' } });
  const out = await page(null, 'zone=Asia/Tokyo'); const none = await page(null, 'zone=Mars/Olympus_Mons');
  ok(out.body.zone === 'Asia/Tokyo' && out.body.zoneKnown && !out.body.notes.some((x: string) => x.startsWith('Times in UTC')), 'signed out, the page’s zone is used', out.body.zone);
  ok(none.body.zone === 'UTC' && !none.body.zoneKnown && none.body.notes[0] === 'Times in UTC: your time zone is not known yet. It is taken from this browser when you sign in, or choose one below.', 'an unknown zone falls back to UTC, and the page says so', none.body.notes);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n2. Due today and tomorrow, in the reader’s own days');
await at(RealDate.parse('2027-03-27T10:00:00Z')); // a Saturday: local 27 Mar from Honolulu to Auckland
{
  const ev = (o: any) => ({ kind: 'release', placeIds: ['country:USA'], allDay: false, basis: 'official-live', sourceId: 'fed-fomc', url: `https://example.org/made-up/cal-${o.id}`,
    importanceWhy: ['Made up'], status: 'scheduled', ...o, title: o.title.startsWith('EU ') ? o.title : `Made up: ${o.title}` });
  const dl = { src: 'eu', item: 'eu:made-up', date: '2027-03-28', name: 'Made up: restrictive measures on nothing', targets: [], kind: 'listings', flags: [], expected: 'renewal', url: 'https://example.org/made-up/deadline', imposer: 'Made up', rule: 'Made up' };
  const dlTitle = DL.deadlineTitle(dl);
  calendar = [
    ev({ id: 'fed', kind: 'central-bank', title: 'Fed decision', start: '2027-03-27T18:00:00Z', importance: 9, basis: 'official-page' }),
    ev({ id: 'tokyo', title: 'Tokyo release', placeIds: ['country:JPN'], start: '2027-03-27T16:00:00Z', importance: 7 }),
    ev({ id: 'deadline', kind: 'deadline', title: dlTitle, placeIds: ['igo:eu'], start: '2027-03-28', allDay: true, importance: 8, sourceId: 'eu-sanctions-map', deadline: dl }),
    ev({ id: 'six', title: 'Graded six', start: '2027-03-27T12:00:00Z', importance: 6 }),
    ev({ id: 'usual', title: 'Usual timing', start: '2027-03-27T13:00:00Z', importance: 8, basis: 'usual-timing' }),
    ev({ id: 'verify', kind: 'central-bank', title: 'Bank date to verify', start: '2027-03-27T14:00:00Z', importance: 9, basis: 'to-verify' }),
    ev({ id: 'summit2', kind: 'igo', title: 'Two-day summit', placeIds: ['igo:g20'], start: '2027-03-26', end: '2027-03-27', allDay: true, importance: 8 }),
    ev({ id: 'summit3', kind: 'igo', title: 'Three-day summit', placeIds: ['igo:g7'], start: '2027-03-26', end: '2027-03-28', allDay: true, importance: 8 }),
    ev({ id: 'cpi', title: 'Consumer prices', placeIds: ['country:GBR'], start: '2027-03-27T06:00:00Z', importance: 7, sourceId: 'ons', result: { headline: 'Made up: 2.0 %', sourceId: 'ons', retrievedAt: '2027-03-27T06:05:00Z', url: 'https://example.org/made-up/cpi-result' } }),
    ev({ id: 'past', title: 'Two days ago', start: '2027-03-25T12:00:00Z', importance: 9 }),
    ev({ id: 'far', title: 'After tomorrow', start: '2027-03-29T12:00:00Z', importance: 9 }),
  ];
  const b = (await page(B)).body; const due = sec(b, 'due');
  ok(groupOf(due, 'tomorrow')?.lines.some((l: any) => l.key === 'cal:tokyo' && l.when === 'Sun 01:00') && !groupOf(due, 'today')?.lines.some((l: any) => l.key === 'cal:tokyo'),
    'Tokyo, local 27 Mar: the item at 2027-03-27T16:00Z is under Tomorrow (Sun 01:00)', due.groups.map((g: any) => [g.key, g.lines.map((l: any) => `${l.key} ${l.when}`)]));
  const zones: [string, Reader | null, string][] = [['Europe/London', A, ''], ['Asia/Tokyo', B, ''], ['America/Los_Angeles', null, 'zone=America/Los_Angeles'], ['Pacific/Auckland', null, 'zone=Pacific/Auckland'], ['Pacific/Honolulu', null, 'zone=Pacific/Honolulu']];
  for (const [z, who, q] of zones) {
    const d = sec((await page(who, q)).body, 'due'); const line = groupOf(d, 'tomorrow')?.lines.find((l: any) => l.key === 'cal:deadline');
    ok(line && line.text === `${dlTitle} · Expected: renewal` && line.when === 'all day' && !groupOf(d, 'today')?.lines.some((l: any) => l.key === 'cal:deadline'),
      `${z}: the all-day deadline of 28 Mar is under Tomorrow, worded as the deadline page words it plus " · Expected: renewal"`, line);
    const ks = keysOf({ sections: [d] });
    ok(!['cal:six', 'cal:usual', 'cal:verify', 'cal:past', 'cal:far'].some((k) => ks.includes(k)), `${z}: nothing graded 6, no usual-timing item, no bank date to verify, nothing outside today and tomorrow`, ks);
    const s2 = groupOf(d, 'today')?.lines.find((l: any) => l.key === 'cal:summit2'), s3 = groupOf(d, 'today')?.lines.find((l: any) => l.key === 'cal:summit3');
    ok(s2?.text === 'Made up: Two-day summit' && s3?.text === 'Made up: Three-day summit (until 28 Mar)', `${z}: a summit that began yesterday is under Today, with "(until 28 Mar)" when it runs past it`, [s2?.text, s3?.text]);
  }
  const a = sec((await page(A)).body, 'due'); const today = groupOf(a, 'today');
  ok(same(today.lines.map((l: any) => l.key), ['cal:summit2', 'cal:summit3', 'cal:cpi', 'cal:tokyo', 'cal:fed']), 'London: all-day items first, then by time', today.lines.map((l: any) => l.key));
  const fed = today.lines.find((l: any) => l.key === 'cal:fed'); const cpi = today.lines.find((l: any) => l.key === 'cal:cpi');
  ok(fed.text === 'Made up: Fed decision — date as read from the bank’s page' && fed.when === '18:00' && fed.sourceId === 'fed-fomc' && fed.url === 'https://example.org/made-up/cal-fed' && fed.urlIs === 'item' && fed.entities[0]?.id === 'country:USA',
    'a decision says how its date was read, with its time, source, link and place', fed);
  ok(cpi.text === 'Made up: Consumer prices · Made up: 2.0 %' && cpi.sourceId === 'ons' && cpi.url === 'https://example.org/made-up/cpi-result' && cpi.recordedAt === '2027-03-27T06:05:00Z', 'an item with its result: the result’s headline, source, link and retrieval time', cpi);
  T._test.setCalendarReader(() => calendar, () => false);
  const waiting = sec((await page(A)).body, 'due');
  ok(waiting.groups[0].lines[0].key === 'calendar-not-built' && waiting.groups[0].lines[0].text === 'The calendar has not been built since the terminal started at 2027-03-26 12:00 UTC: items due today and tomorrow may be missing.'
    && waiting.groups[0].lines[0].url === '/data' && waiting.groups[0].lines[0].sourceId === 'terminal-audit', 'while the calendar is not built since the start, Due says so first', waiting.groups[0].lines[0]);
  T._test.setCalendarReader(() => [], () => false);
  const stillWaiting = sec((await page(A)).body, 'due');
  ok(!stillWaiting.empty && stillWaiting.shown === 1, 'and does not say that nothing is due', stillWaiting);
  T._test.setCalendarReader(() => calendar);
  calendar = [];
  const empty = sec((await page(A)).body, 'due');
  ok(empty.empty === 'Nothing graded 7 or more is due today or tomorrow (times in Europe/London).', 'a built calendar with nothing due says so, with the zone', empty);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n3. Each change in one section only');
await at(RealDate.parse('2027-03-29T12:00:00Z'));
watch(A, ['country:FRA', 'igo:eu']); watch(B, ['country:JPN', 'country:KOR']);
{
  const t = clock - HOUR;
  const move = made({ kind: 'market', ids: ['country:JPN'], imp: 6, magnitude: 5, grp: 'made-up-move', source: 'yahoo-finance', title: 'index moved 5 %', when: t });
  const mine = made({ kind: 'market', ids: ['country:FRA'], imp: 4, magnitude: 2, grp: 'made-up-move-fra', source: 'yahoo-finance', title: 'index moved 2 %', when: t });
  const src = made({ kind: 'source', key: `source:overdue:made-up-job:${iso(t - HOUR)}`, ids: [], imp: 5, source: 'terminal-audit', title: 'a source stopped', url: null, when: t });
  const data = made({ kind: 'data', ids: ['country:DEU'], imp: 5, source: 'terminal-audit', title: 'two sources disagree', when: t });
  const upc = made({ kind: 'igo', key: 'upcoming:made-up-summit', ids: ['igo:g20'], imp: 7, title: 'Within 24 h: a summit', when: t });
  const econ = made({ kind: 'econ-upcoming', ids: ['country:USA'], imp: 7, title: 'Within 24 h: a release', when: t });
  const brief = made({ kind: 'brief', key: `today:${A.id}:2027-03-29`, owner: A.id, ids: [], imp: 5, source: 'terminal-brief', title: 'Daily brief', when: t });
  const war = made({ kind: 'conflict', ids: ['country:SDN'], imp: 4, source: 'wikipedia-conflicts', title: 'a conflict changed', when: t });
  const news5 = made({ kind: 'news', ids: ['country:KEN'], imp: 5, title: 'a story from two outlets', when: t });
  const watched = made({ kind: 'news', ids: ['country:FRA'], imp: 7, title: 'a story on a watched country', when: t });
  const pa = (await page(A, 'period=24h')).body, pb = (await page(B, 'period=24h')).body;
  const everywhere = keysOf(pa);
  ok(keysOf(pa, 'markets').includes(move) && !keysOf(pa, 'world').includes(move), 'a price move is under Markets, not The world', { markets: keysOf(pa, 'markets'), world: keysOf(pa, 'world') });
  ok(keysOf(pa, 'data').includes(src) && keysOf(pa, 'data').includes(data) && everywhere.filter((k: string) => k === src || k === data).length === 2, 'source and data changes are under Data warnings only', keysOf(pa, 'data'));
  ok(!everywhere.includes(upc) && !everywhere.includes(econ) && !keysOf(pb).includes(upc), 'the calendar’s 24-hour reminders appear nowhere (Due shows the item itself)', everywhere);
  ok(!everywhere.includes(brief) && !pa.sections.some((s: any) => linesOf(s).some((l: any) => l.kind === 'brief')), 'a brief appears nowhere, even for its reader', everywhere);
  ok(keysOf(pa, 'world').includes(war) && !everywhere.includes(news5), 'a conflict change graded 4 is in The world; a news change graded 5 is not', keysOf(pa, 'world'));
  ok(keysOf(pa, 'lists').includes(watched) && !keysOf(pa, 'world').includes(watched) && keysOf(pb, 'world').includes(watched), 'a change on a watched entity is under On your lists and not repeated in The world (another reader sees it in The world)', { a: keysOf(pa, 'lists'), b: keysOf(pb, 'world') });
  ok(keysOf(pa, 'markets')[0] === mine && keysOf(pb, 'markets')[0] === move, 'Markets: moves on the reader’s own entities first, then importance', [keysOf(pa, 'markets'), keysOf(pb, 'markets')]);
  const lw = linesOf(sec(pa, 'world')).find((l: any) => l.key === war);
  ok(lw?.source === 'List of ongoing armed conflicts' && lw.urlIs === 'item' && lw.url.startsWith('https://example.org/made-up/') && lw.when === '12:00' && lw.recordedAt === iso(t) && lw.kindLabel === 'Conflict changes',
    'a line keeps its source, link, time (BST) and the time it was recorded', lw);
  const ls = linesOf(sec(pa, 'data')).find((l: any) => l.key === src);
  ok(!C.SOURCES.find((s: any) => s.id === 'terminal-audit')?.url && ls?.urlIs === 'none' && ls.url === undefined, 'with no link of its own and a source with no page, a line says it has no link', ls);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n4. Caps and "more"');
await at(RealDate.parse('2027-03-31T12:00:00Z'));
{
  for (let i = 0; i < 7; i++) made({ kind: 'outbreak', ids: ['country:COD'], imp: 7, source: 'who-don', title: `outbreak notice ${i}`, when: clock - 2 * HOUR + i * MIN });
  const w = sec((await page(null, 'zone=UTC')).body, 'world'); const g = groupOf(w, 'outbreak|country:COD');
  ok(g && g.label === `Disease outbreak notices · ${GR.getEntity('country:COD').name}` && g.lines.length === 5 && g.more === 2, 'seven changes of one kind: 5 lines and "+2 more" on the page', g && { label: g.label, n: g.lines.length, more: g.more });
  const brief = T._test.buildToday({ userId: null, zone: 'UTC' }, { period: { from: iso(clock - DAY), to: iso(clock) }, caps: T.DIGEST_CAPS, now: clock });
  const bg = groupOf(sec(brief, 'world'), 'outbreak|country:COD');
  ok(bg && bg.lines.length === 3 && bg.more === 4, 'and 3 lines and "+4 more" in the brief', bg && { n: bg.lines.length, more: bg.more });
  const all = sec((await page(null, 'zone=UTC&all=world')).body, 'world');
  ok(groupOf(all, 'outbreak|country:COD')?.lines.length === 7 && all.more === 0, '"show all" lifts the section’s caps', groupOf(all, 'outbreak|country:COD')?.lines.length);

  const F = await reader('f');
  const TWELVE = ['AUT', 'BEL', 'NLD', 'LUX', 'DNK', 'SWE', 'NOR', 'FIN', 'IRL', 'PRT', 'ESP', 'POL'].map((c) => `country:${c}`);
  watch(F, TWELVE);
  const made40: { key: string; ent: string; imp: number; at: number }[] = [];
  for (let j = 0; j < 40; j++) {
    const ent = TWELVE[j % 12], imp = 4 + (j % 4), when = clock - 3 * HOUR + Math.floor(j / 3) * MIN;
    made40.push({ key: made({ kind: 'news', key: `made-up:lists:${String(j).padStart(2, '0')}`, ids: [ent], imp, title: `story ${j}`, when }), ent, imp, at: when });
  }
  const p1 = (await page(F, 'period=24h')).body, p2 = (await page(F, 'period=24h')).body;
  const l = sec(p1, 'lists');
  const sum = l.shown + l.groups.reduce((s: number, x: any) => s + x.more, 0) + l.more;
  ok(l.total === 40 && l.shown <= 30 && l.groups.every((x: any) => x.lines.length <= 3) && sum === 40, '40 changes over 12 watched entities: at most 30 lines, at most 3 each, and the "more" counts add up to the total', { total: l.total, shown: l.shown, sum });
  // The order the brief asks for, worked out here on its own: lines by importance then newest (then
  // key), groups by their best line, then name; 3 per group until 30.
  const byEnt = new Map<string, typeof made40>();
  for (const c of made40) (byEnt.get(c.ent) || byEnt.set(c.ent, []).get(c.ent)!).push(c);
  for (const list of byEnt.values()) list.sort((x, y) => y.imp - x.imp || y.at - x.at || (x.key < y.key ? -1 : 1));
  const name = (id: string) => l.groups.find((x: any) => x.key === id)?.label ?? id;
  const order = [...byEnt.entries()].sort(([ea, a], [eb, b]) => b[0].imp - a[0].imp || b[0].at - a[0].at || name(ea).localeCompare(name(eb)));
  const want: string[] = []; for (const [, list] of order) for (const c of list.slice(0, 3)) if (want.length < 30) want.push(c.key);
  ok(same(keysOf(p1, 'lists'), want) && same(sec(p1, 'lists'), sec(p2, 'lists')), 'the order is the one asked for, and the same on every request', { got: keysOf(p1, 'lists').slice(0, 8), want: want.slice(0, 8) });
  ok(!keysOf(p1, 'world').some((k: string) => k.startsWith('made-up:lists:')), 'none of them is repeated in The world, even those left out by the cap', keysOf(p1, 'world'));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n0b. Story 2: "The Africa edition shows only changes for African entities."');
await at(RealDate.parse('2027-04-02T12:00:00Z'));
{
  const D = await reader('d');
  const set = await call('PUT', '/api/today/settings', { cookie: D.cookie, body: { edition: 'africa' } });
  const nga = made({ kind: 'news', ids: ['country:NGA'], imp: 7, title: 'a story on Nigeria', when: clock - HOUR });
  const deu = made({ kind: 'news', ids: ['country:DEU'], imp: 7, title: 'a story on Germany', when: clock - HOUR });
  const warn = made({ kind: 'data', ids: ['country:DEU'], imp: 5, source: 'terminal-audit', title: 'two German sources disagree', when: clock - HOUR });
  const d = (await page(D, 'period=24h')).body;
  ok(set.status === 200 && d.edition === 'africa' && keysOf(d, 'world').includes(nga) && !keysOf(d, 'world').includes(deu), 'reader D’s Africa edition shows the change on Nigeria and not the one on Germany', keysOf(d, 'world'));
  ok(keysOf(d, 'data').includes(warn), 'Data warnings are still shown, whatever their place', keysOf(d, 'data'));
  const eds = (id: string) => [...T._test.editionsOf(id)].sort().join(',');
  ok(eds('igo:opec') === '' && eds('igo:eu') === 'europe' && eds('region:asia') === 'asia-pacific,middle-east' && eds('country:EGY') === 'africa' && eds('country:IRN') === 'middle-east',
    'OPEC (6 of 12 members African, no majority) is in World only; the EU is Europe; Asia is in both Asian editions; Egypt is Africa; Iran is Gulf and Middle East', ['igo:opec', 'igo:eu', 'region:asia', 'country:EGY', 'country:IRN'].map(eds));
  ok(eds('igo:nato') === 'europe' && eds('igo:g7') === 'europe' && eds('igo:asean') === 'asia-pacific' && eds('igo:brics') === '' && eds('country:TUR') === 'middle-east' && eds('country:CYP') === 'europe',
    'NATO and the G7 are Europe, ASEAN Asia-Pacific, BRICS none; Turkey is Gulf and Middle East, Cyprus Europe', ['igo:nato', 'igo:g7', 'igo:asean', 'igo:brics', 'country:TUR', 'country:CYP'].map(eds));
  const eu = (await page(D, 'period=24h&edition=europe')).body;
  ok(keysOf(eu, 'world').includes(deu) && !keysOf(eu, 'world').includes(nga), 'an edition asked for replaces the saved one', keysOf(eu, 'world'));
  const deuPlace = (await page(null, 'period=24h&place=country:DEU')).body, euPlace = (await page(null, 'period=24h&place=igo:eu')).body, afPlace = (await page(null, 'period=24h&place=region:africa')).body;
  ok(deuPlace.place?.id === 'country:DEU' && keysOf(deuPlace, 'world').includes(deu) && !keysOf(deuPlace, 'world').includes(nga)
    && keysOf(euPlace, 'world').includes(deu) && !keysOf(euPlace, 'world').includes(nga) && keysOf(afPlace, 'world').includes(nga) && !keysOf(afPlace, 'world').includes(deu),
    'a place keeps lines about it: Germany, the EU (Germany is a member), Africa', [keysOf(deuPlace, 'world'), keysOf(euPlace, 'world'), keysOf(afPlace, 'world')]);
  const bad = await page(null, 'place=country:ZZZ'); const badEd = await page(null, 'edition=antarctica');
  ok(bad.status === 400 && badEd.status === 400, 'an unknown place or edition gets 400', [bad.status, badEd.status]);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n5. Data warnings');
await at(RealDate.parse('2027-04-04T12:00:00Z'));
{
  SC.registerJob({ id: 'test-feed', label: 'Made up: test feed', group: 'world', everyMs: HOUR, firstDelayMs: 1000, sourceIds: ['gdacs'],
    run: async () => { throw new Error('Made up: the feed answered 503'); } });
  await at(clock + 2000);
  const asleepFrom = clock;
  await at(clock + 2 * HOUR, SC._test.mono() + MIN); // the computer slept for two hours
  await at(clock + 2000);
  const st = SC.jobStatus('test-feed'); const g = SC.gaps()[0];
  const own = made({ kind: 'source', key: `source:delivery-failing:ntfy.sh:made-up:${iso(clock - HOUR)}:${A.id}`, owner: A.id, ids: [], imp: 6, source: 'terminal-audit', url: null, title: 'deliveries to ntfy.sh have failed for an hour' });
  const twice = made({ kind: 'source', key: `source:overdue:test-feed:${iso(clock - 3 * HOUR)}`, ids: [], imp: 5, source: 'terminal-audit', url: null, title: 'test feed is overdue' });
  const other = made({ kind: 'source', key: `source:frozen:made-up-other:${iso(clock - 3 * HOUR)}`, ids: [], imp: 5, source: 'terminal-audit', url: null, title: 'another source is frozen' });
  const gdacs = C.SOURCES.find((s: any) => s.id === 'gdacs');
  const pa = (await page(A, 'period=24h')).body, pb = (await page(B, 'period=24h')).body, po = (await page(null, 'period=24h')).body;
  const job = linesOf(sec(pa, 'data')).find((l: any) => l.key === 'job:test-feed');
  ok(st.state === 'failed' && job && job.text === 'Made up: test feed: failed — Made up: the feed answered 503' && job.at === st.lastErrorAt && job.when === '15:00' && job.sourceId === 'gdacs' && job.url === gdacs.url && job.urlIs === 'source',
    'a failed job shows its state, error, time and its source’s page (GDACS)', { st: st.state, job });
  ok(g.kind === 'asleep' && g.from === iso(asleepFrom), 'a gap was recorded', g);
  const gapText = `The computer was asleep from ${utcDay(g.from)} ${g.from.slice(11, 16)} to ${g.to.slice(11, 16)} UTC; catching up`;
  ok(linesOf(sec(pa, 'data')).some((l: any) => l.key === `gap:${g.from}` && l.text === gapText && l.url === '/data' && l.sourceId === 'terminal-audit'), 'the gap overlapping the period, with its times and that the terminal is catching up', linesOf(sec(pa, 'data')).map((l: any) => l.text));
  ok(same(keysOf(pa, 'data'), ['job:test-feed', `gap:${g.from}`, own, other]), 'exactly: the failed job, the gap, the reader’s own delivery notice, then another public notice; nothing about jobs in a good state (alert delivery, not run yet)', keysOf(pa, 'data'));
  ok(same(keysOf(pb, 'data'), ['job:test-feed', `gap:${g.from}`, other]) && same(keysOf(po, 'data'), ['job:test-feed', `gap:${g.from}`, other]), 'another reader and a signed-out page do not see A’s notice', [keysOf(pb, 'data'), keysOf(po, 'data')]);
  ok(!keysOf(pa).includes(twice), 'the public "test feed is overdue" notice is not listed twice beside its job', keysOf(pa));
  SC.removeJob('test-feed');
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n6. Each reader’s own');
await at(RealDate.parse('2027-04-06T12:00:00Z'));
{
  // Each reader was given the rule on their first view of TODAY (check 2): asking for it again gives the same one.
  const briefRulesOf = (u: Reader) => DB.all("SELECT id FROM alert_rules WHERE user_id = ? AND name = 'Daily brief'", u.id).map((r: any) => r.id);
  const ruleA = await call('POST', '/api/today/rule', { cookie: A.cookie }), ruleB = await call('POST', '/api/today/rule', { cookie: B.cookie });
  const againA = await call('POST', '/api/today/rule', { cookie: A.cookie });
  ok(briefRulesOf(A).length === 1 && briefRulesOf(B).length === 1 && ruleA.status === 200 && !ruleA.body.made && ruleA.body.ruleId === briefRulesOf(A)[0] && ruleB.status === 200 && ruleB.body.ruleId === briefRulesOf(B)[0]
    && againA.status === 200 && againA.body.ruleId === ruleA.body.ruleId, 'the rule "Daily brief" is made once per reader, on their first view of TODAY', [ruleA.body, ruleB.body, againA.body, briefRulesOf(A), briefRulesOf(B)]);
  const fra = made({ kind: 'news', ids: ['country:FRA'], imp: 6, title: 'a story on France', when: clock - HOUR });
  const jpn = made({ kind: 'news', ids: ['country:JPN'], imp: 6, title: 'a story on Japan', when: clock - HOUR });
  const ownA = made({ kind: 'source', key: `source:delivery-failing:ntfy.sh:made-up-a:${iso(clock - HOUR)}:${A.id}`, owner: A.id, ids: [], imp: 6, source: 'terminal-audit', url: null, title: 'A’s deliveries failed' });
  const ownB = made({ kind: 'source', key: `source:delivery-failing:ntfy.sh:made-up-b:${iso(clock - HOUR)}:${B.id}`, owner: B.id, ids: [], imp: 6, source: 'terminal-audit', url: null, title: 'B’s deliveries failed' });
  const briefA = made({ kind: 'brief', key: `today:${A.id}:2027-04-06`, owner: A.id, ids: [], imp: 5, source: 'terminal-brief', url: null, title: 'Daily brief, Tue 6 Apr 2027: 2 lines', when: clock - 5 * HOUR });
  DB.run('INSERT INTO today_digests (user_id, local_date, due_at, zone, time, edition, period_from, period_to, change_key, queued_at, lines) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    A.id, '2027-04-06', iso(clock - 5 * HOUR), 'Europe/London', '07:00', 'world', iso(clock - 29 * HOUR), iso(clock - 5 * HOUR), briefA, iso(clock - 5 * HOUR), 2);
  const pa = (await page(A, 'period=24h')).body, pb = (await page(B, 'period=24h')).body, po = (await page(null, 'period=24h')).body;
  const bEnts = ['country:JPN', 'country:KOR'], aEnts = ['country:FRA', 'igo:eu'];
  const briefOfA = T._test.buildToday({ userId: A.id, zone: 'Europe/London' }, { period: { from: iso(clock - DAY), to: iso(clock) }, caps: T.DIGEST_CAPS, now: clock });
  ok(sec(pa, 'lists').groups.length > 0 && sec(pa, 'lists').groups.every((g: any) => aEnts.includes(g.key)) && sec(briefOfA, 'lists').groups.every((g: any) => !bEnts.includes(g.key)),
    'A’s page and brief have no group for B’s entities', sec(pa, 'lists').groups.map((g: any) => g.key));
  ok(keysOf(pb, 'lists').includes(jpn) && !keysOf(pb, 'lists').includes(fra), 'B’s lists are B’s', keysOf(pb, 'lists'));
  const mineA = await call('GET', '/api/today/briefs/2027-04-06', { cookie: A.cookie }), theirs = await call('GET', '/api/today/briefs/2027-04-06', { cookie: B.cookie });
  const listA = await call('GET', '/api/today/briefs', { cookie: A.cookie }), listB = await call('GET', '/api/today/briefs', { cookie: B.cookie });
  const odd = await call('GET', '/api/today/briefs/latest', { cookie: A.cookie });
  ok(mineA.status === 200 && mineA.body.lines === 2 && theirs.status === 404 && listA.body.length === 1 && listB.body.length === 0 && odd.status === 404, 'B gets 404 for A’s brief of 6 Apr, and lists none; A gets it', [mineA.status, theirs.status, listA.body.length, listB.body.length, odd.status]);
  ok(po.signedIn === false && !('brief' in po) && linesOf(sec(po, 'lists')).length === 0 && sec(po, 'lists').empty === 'Sign in to see what changed on your watchlists, notes and positions.'
    && ![ownA, ownB, briefA].some((k) => keysOf(po).includes(k)), 'signed out: no lists, no brief settings and neither reader’s own rows', { brief: po.brief, keys: keysOf(po) });
  ok(keysOf(pa, 'data').includes(ownA) && !keysOf(pa).includes(ownB) && keysOf(pb, 'data').includes(ownB) && !keysOf(pb).includes(ownA), 'each reader sees their own delivery notice and not the other’s', [keysOf(pa, 'data'), keysOf(pb, 'data')]);
  ok(!CH.recentChanges({ limit: 500 }).some((c: any) => c.kind === 'brief') && CH.recentChanges({ limit: 500, viewer: A.id }).some((c: any) => c.key === briefA), 'the change feed read with no reader has no brief; A’s own read has A’s', null);
  const ev = (u: Reader) => DB.get('SELECT COUNT(*) AS n FROM alert_events WHERE user_id = ? AND change_key = ?', u.id, briefA).n;
  ok(ev(A) === 1 && ev(B) === 0, 'A’s brief reached A’s inbox through A’s rule, and not B’s inbox', [ev(A), ev(B)]);
  ok(pa.brief?.on === true && pa.brief.rules.length === 1 && pa.brief.rules[0].name === 'Daily brief' && pa.brief.time === '07:00' && pa.brief.zone === 'Europe/London' && pa.brief.nextAt === '2027-04-07T06:00:00.000Z' && pa.brief.last?.date === '2027-04-06',
    'A’s page shows the brief on, its rule, time, zone, the next one at 07:00 BST tomorrow and the last one', pa.brief);
  const before = DB.get('SELECT visit_from, visit_seen_at FROM today_readers WHERE user_id = ?', A.id);
  await call('POST', '/api/today/visit', { cookie: B.cookie });
  ok(same(DB.get('SELECT visit_from, visit_seen_at FROM today_readers WHERE user_id = ?', A.id), before), 'B’s visit leaves A’s last visit alone', before);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n7. The last visit');
await at(RealDate.parse('2027-04-08T12:00:00Z'));
{
  const G = await reader('g'); const t1 = clock;
  const v1 = (await call('POST', '/api/today/visit', { cookie: G.cookie })).body;
  ok(v1.since === iso(t1 - DAY) && v1.basis === 'first-visit', 'a first visit covers the 24 hours before it', v1);
  await at(t1 + 10 * MIN);
  const v2 = (await call('POST', '/api/today/visit', { cookie: G.cookie })).body;
  ok(v2.since === v1.since && v2.basis === 'first-visit', 'a report 10 minutes later is the same visit', v2);
  await at(t1 + 10 * MIN + 3 * HOUR);
  const v3 = (await call('POST', '/api/today/visit', { cookie: G.cookie })).body;
  ok(v3.since === iso(t1 + 10 * MIN) && v3.basis === 'visit', 'one 3 hours later starts a new visit, from the end of the previous one', v3);
  const row = () => DB.get('SELECT * FROM today_readers WHERE user_id = ?', G.id);
  const r0 = row(); await at(clock + 40 * MIN);
  const g1 = (await page(G)).body; const g2 = (await page(G, 'period=visit')).body;
  ok(same(row(), r0), 'two page views leave the reader’s row as it was: a view has no side effects', [r0, row()]);
  ok(g1.period.from === v3.since && g1.period.basis === 'visit' && g2.period.from === v3.since, 'the page covers the period since the last visit by default', g1.period);
  const h = (await page(G, 'period=7d')).body;
  ok(h.period.from === iso(clock - 7 * DAY) && h.period.basis === '7d', 'or the last 7 days when asked', h.period);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n0c. Story 3: "Opening TODAY after a week away shows everything since my last visit, grouped by entity."');
await at(RealDate.parse('2027-04-16T12:00:00Z'));
{
  const E = await reader('e'); const ents = ['country:BRA', 'country:ARG', 'country:CHL'];
  watch(E, ents);
  DB.run('INSERT INTO today_readers (user_id, schedule_from, visit_from, visit_seen_at, visit_basis, updated_at) VALUES (?,?,?,?,?,?)', E.id, iso(clock - 30 * DAY), iso(clock - 8 * DAY), iso(clock - 7 * DAY), 'visit', iso(clock - 7 * DAY));
  const old = made({ kind: 'news', ids: ['country:BRA'], imp: 7, title: 'a story before the last visit', when: clock - 7 * DAY - HOUR });
  const counts: Record<string, number> = { 'country:BRA': 5, 'country:ARG': 4, 'country:CHL': 2 }; const week: string[] = [];
  let k = 0; for (const [ent, c] of Object.entries(counts)) for (let i = 0; i < c; i++) week.push(made({ kind: k % 2 ? 'election' : 'news', ids: [ent], imp: 5 + (k % 3), title: `week story ${k++}`, when: clock - 6 * DAY + k * 7 * HOUR }));
  const v = (await call('POST', '/api/today/visit', { cookie: E.cookie })).body;
  ok(v.since === iso(clock - 7 * DAY) && v.basis === 'visit', 'after a week away, the visit covers the week since the last one', v);
  const l = sec((await page(E)).body, 'lists');
  const by = Object.fromEntries(l.groups.map((g: any) => [g.key, [g.lines.length, g.more]]).sort());
  ok(same(by, { 'country:ARG': [3, 1], 'country:BRA': [3, 2], 'country:CHL': [2, 0] }) && l.total === 11 && keysOf({ sections: [l] }).every((x: string) => week.includes(x)) && !keysOf({ sections: [l] }).includes(old),
    'the week’s 11 changes grouped by entity, 3 each with "more"; nothing from before the last visit', { by, total: l.total });
  ok(l.groups.length === 3 && l.groups.every((g: any) => g.label === g.entity?.name && !!g.entity?.flag), 'each group is named after its entity, with its flag', l.groups.map((g: any) => g.label));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n15. No request on a page view');
{
  const before = calls.length;
  await page(A); await call('POST', '/api/today/visit', { cookie: A.cookie }); await page(null, 'period=7d'); await page(A, 'all=markets');
  T._test.buildToday({ userId: A.id, zone: 'Europe/London' }, { period: { from: iso(clock - 7 * DAY), to: iso(clock) }, caps: T.DIGEST_CAPS, now: clock });
  ok(calls.length === before, 'GET /api/today, POST /api/today/visit and a brief’s build make no request', calls.slice(before));
  ok(calls.length === 0, 'no request at all in this run', calls);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n16. Wiring');
{
  const pkg = fs.readFileSync('package.json', 'utf8').split('\n');
  const ni = pkg.findIndex((x) => x.includes('"check:news": "tsx scripts/check-news.mts",'));
  ok(ni > 0 && pkg[ni + 1] === '    "check:today": "tsx scripts/check-today.mts",', 'package.json: check:today right after check:news', pkg[ni + 1]);
  const idx = fs.readFileSync('server/index.ts', 'utf8'); const il = idx.split('\n');
  const hz = il.indexOf('registerHazardRoutes(api);');
  ok(idx.includes("import { registerTodayRoutes } from './today.js';") && hz > 0 && il[hz + 1] === 'registerTodayRoutes(api, priv);' && hz + 1 < il.indexOf('api.use(priv);'),
    'server/index.ts imports the routes and registers them after the hazard routes, before the private ones', il[hz + 1]);
  ok(idx.includes("onChange((c) => publish('changes', c.owner));") && !idx.includes("onChange(() => publish('changes'));"), 'server/index.ts tells only the owner’s pages about an owned change', null);
  const src = fs.readFileSync('server/today.ts', 'utf8');
  ok(!/\bset(Timeout|Interval)\b/.test(src), 'server/today.ts keeps no timer', null);
  // TODAY's own words, outside comments, never say "lost".
  const code = (s: string) => { let out = '', i = 0, q = ''; while (i < s.length) { const c = s[i], d = s[i + 1];
    if (q) { out += c; if (c === '\\') { out += d ?? ''; i += 2; continue; } if (c === q) q = ''; i++; continue; }
    if (c === '/' && d === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    if (c === '"' || c === "'" || c === '`') q = c; out += c; i++; } return out; };
  const pagePath = 'src/pages/TodayPage.tsx'; const hasPage = fs.existsSync(pagePath);
  ok(![src, ...(hasPage ? [fs.readFileSync(pagePath, 'utf8')] : [])].some((s) => /\blost\b/i.test(code(s))), `no word "lost" in server/today.ts${hasPage ? ' or the page' : ''}`, null);
  const main = fs.readFileSync('src/main.tsx', 'utf8');
  ok(!hasPage || main.includes('<Route path="/today" element={<TodayPage />} />'), hasPage ? 'src/main.tsx has the /today route' : 'src/main.tsx: the /today route comes with the page (not built yet)', null);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n17. Notes on what the period cannot hold');
const base17 = RealDate.parse('2027-04-17T12:00:00Z');
await at(base17); await at(base17 + 2 * HOUR);
SC.registerJob({ id: 'late-feed', label: 'Made up: late feed', group: 'world', everyMs: HOUR, sourceIds: ['who-don'], run: async () => ({ detail: 'made up' }) });
await at(base17 + 3 * HOUR);
{
  const notes: string[] = (await page(A, 'period=24h')).body.notes;
  ok(SC.jobStatus('late-feed').trackedSince === iso(base17 + 2 * HOUR), 'the job is tracked from its first registration here', SC.jobStatus('late-feed').trackedSince);
  ok(notes.includes('Tracked here only since after Fri 16 Apr 16:00: Made up: late feed from Sat 17 Apr 15:00; each source records changes from its first good reading.'),
    'a source tracked here only since after the period began is named, with when (BST)', notes);
  ok(notes.some((x) => x.startsWith('Not read yet: ') && x.includes('Made up: late feed') && x.endsWith('. Their changes are recorded from their first good reading.')), 'a source not read yet is named (with the jobs that never run in this check)', notes);
  const long = T._test.buildToday({ userId: A.id, zone: 'Europe/London' }, { period: { from: iso(clock - 121 * DAY), to: iso(clock) }, caps: T.DIGEST_CAPS, now: clock });
  const cut = new RealDate(clock - 120 * DAY); // in December London keeps UTC
  const cutWords = `${WD[cut.getUTCDay()]} ${cut.getUTCDate()} ${MON[cut.getUTCMonth()]} ${cut.getUTCFullYear()}`;
  ok(long.notes.includes(`The change feed keeps 120 days: changes before ${cutWords} are no longer held.`), 'a period that starts 121 days back says the feed keeps 120 days', long.notes);
  ok(![...notes, ...long.notes].some((x) => /\blost\b/i.test(x)), 'neither note says "lost"', null);
  SC.removeJob('late-feed');
}

server.close();
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll TODAY checks passed');
process.exitCode = failures ? 1 : 0;
