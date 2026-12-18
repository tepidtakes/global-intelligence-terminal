// Offline checks for TODAY (npm run check:today): the instant a brief is due in any zone, what each
// section holds and what it leaves to another, the caps and their "more" counts, the editions and
// places, the last visit, each reader's privacy, no request on a page view, the wiring, and the
// notes on when sources began to be tracked; then the daily brief: its job, once a day at each
// reader's own time, never late when on time, one brief after time off, the waits after a start, the
// rule that delivers it and the outbox's limits. The three reader stories of the brief are checks 0a
// to 0c. Every fixture here is made up: titles start "Made up:", links go to example.org.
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
process.env.TERMINAL_WEBHOOK_HOSTS = 'example.org'; // a made-up JSON destination (check 14)
// Nothing here may reach the network. A post to a made-up destination of the daily-brief checks
// (ntfy.sh, Slack, Discord, example.org/made-up-hook) is kept in `posts` and answered by `answer`, as
// the outbox would be; any other request is recorded in `calls` and fails. Requests made while a job
// runs (the checks' ticks) are also kept in `requestsInRuns`: the brief's job must make none.
const calls: string[] = [];
type Post = { url: string; at: number; headers: Record<string, string>; body: any; text: string };
const posts: Post[] = []; const requestsInRuns: string[] = []; let inTick = false;
const ok200 = () => new Response('{}', { status: 200 });
let answer: (p: Post) => Response = ok200;
globalThis.fetch = (async (u: any, init: any = {}) => {
  const url = String(u);
  if (inTick) requestsInRuns.push(url);
  if (/^https:\/\/(ntfy\.sh\/|hooks\.slack\.com\/|discord\.com\/|example\.org\/made-up-hook)/.test(url) && init.method === 'POST') {
    const headers: Record<string, string> = {}; new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    const text = String(init.body ?? ''); let body: any = text; try { body = JSON.parse(text); } catch { /* not JSON */ }
    const p: Post = { url, at: clock, headers, body, text }; posts.push(p); return answer(p);
  }
  calls.push(url); throw new Error(`offline check: no network (${u})`);
}) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const iso = (ms: number) => new RealDate(ms).toISOString();

const DB = await imp('server/db.ts');
const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
const AL = await imp('server/alerts.ts'); // registers 'alert-delivery' at import, as the server does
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
const at = async (ms: number, mono?: number) => { clock = ms; inTick = true; try { await SC._test.tick(ms, mono); await SC._test.idle(); } finally { inTick = false; } };
let calendar: any[] = [];
T._test.setCalendarReader(() => calendar);

// The routes, mounted as server/index.ts mounts them.
const express = (await import('express')).default;
const app = express(); const api = express.Router();
app.use(express.json()); app.use(AUTH.sessionMiddleware);
api.post('/auth/register', AUTH.register);
T.registerTodayRoutes(api, priv);
AL.registerAlertRoutes(priv);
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
  // Signed out there is no zone picker on the page: the note does not promise one. Signed in, the
  // brief's settings below the sections hold the picker.
  const SIGNED_OUT_NOTE = 'Times in UTC: the time zone of this browser is not known. Sign in to choose one.';
  const noZone = await page(null, 'period=24h'); const N1 = await reader('n1'); const inNoZone = await page(N1, 'period=24h');
  ok(none.body.zone === 'UTC' && !none.body.zoneKnown && none.body.notes[0] === SIGNED_OUT_NOTE && noZone.body.zone === 'UTC' && !noZone.body.zoneKnown && noZone.body.notes[0] === SIGNED_OUT_NOTE,
    'signed out, an unknown zone or none falls back to UTC, and the page says so without promising a picker: "Times in UTC: the time zone of this browser is not known. Sign in to choose one."', [none.body.notes, noZone.body.notes]);
  ok(inNoZone.body.signedIn === true && inNoZone.body.zone === 'UTC' && !inNoZone.body.zoneKnown && inNoZone.body.notes[0] === 'Times in UTC: your time zone is not known yet. It is taken from this browser when you sign in, or choose one below.'
    && !inNoZone.body.notes.includes(SIGNED_OUT_NOTE), 'signed in with no zone known yet, the note points to the picker below', inNoZone.body.notes);
  // Intl answers some zones by an older name (Europe/Kyiv as Europe/Kiev): the name a browser or
  // reader gives is kept, and another name for the same zone is no change.
  ok(T.validZone('Europe/Kyiv') === 'Europe/Kyiv' && T.validZone('Asia/Kolkata') === 'Asia/Kolkata' && T.validZone('europe/london') === 'Europe/London' && T.validZone('Mars/Olympus_Mons') === undefined,
    'a zone keeps the name it was given (Europe/Kyiv, Asia/Kolkata), in Intl’s letter case when only the case differs', ['Europe/Kyiv', 'Asia/Kolkata', 'europe/london'].map(T.validZone));
  const Z = await reader('z'); const t0 = clock;
  const kyiv = await call('POST', '/api/today/zone', { cookie: Z.cookie, body: { zone: 'Europe/Kyiv' } });
  const shown = (await page(Z, 'period=24h')).body.zone;
  clock = t0 + HOUR;
  const kiev = await call('POST', '/api/today/zone', { cookie: Z.cookie, body: { zone: 'Europe/Kiev' } });
  const rowZ = DB.get('SELECT zone, zone_from, schedule_from FROM today_readers WHERE user_id = ?', Z.id);
  ok(kyiv.body.changed && kyiv.body.zone === 'Europe/Kyiv' && shown === 'Europe/Kyiv' && !kiev.body.changed && rowZ.zone === 'Europe/Kyiv' && rowZ.schedule_from === iso(t0),
    'a browser’s Europe/Kyiv is kept and the page says Europe/Kyiv; the same zone reported later as Europe/Kiev changes nothing', { kyiv: kyiv.body, shown, kiev: kiev.body, rowZ });
  const pick = await call('PUT', '/api/today/settings', { cookie: Z.cookie, body: { zone: 'Europe/Kiev' } });
  const rowZ2 = DB.get('SELECT zone, zone_from, schedule_from FROM today_readers WHERE user_id = ?', Z.id);
  ok(pick.body.zone === 'Europe/Kiev' && rowZ2.zone_from === 'chosen' && rowZ2.schedule_from === iso(t0),
    'choosing another name for the same zone keeps that name as chosen and does not start the schedule afresh', rowZ2);
  clock = t0;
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
  // Empty, The world says what it would have shown: every conflict change, sanctions and tariff actions
  // from 5, anything else from 6 (not "No change graded 6 or more", which a conflict change graded 4 belies).
  const quiet = sec((await page(null, 'zone=UTC&period=24h')).body, 'world');
  ok(quiet.total === 0 && quiet.empty === 'Nothing since Sun 28 Mar 12:00: no conflict change, no sanctions or tariff action graded 5 or more, and nothing else graded 6 or more.',
    'The world, empty, names its three thresholds', quiet.empty);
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
  // The war job's changes (server/wars.ts: a state joining a side, a new war between states, …) are kind
  // 'conflict' too: The world takes them at any grade, a supporter's at 4 as a main belligerent's at 7.
  const war4 = made({ kind: 'conflict', key: 'war:p9001:supporting:country:NER:700123', ids: ['country:SDN', 'country:NER'], imp: 4, source: 'wikipedia-war-sides', title: 'a war: Niger now listed as supporting', url: 'https://en.wikipedia.org/w/index.php?title=Made_up_war&oldid=700123', when: t });
  const war7 = made({ kind: 'conflict', key: 'war:p9001:joined:country:TCD:700124', ids: ['country:SDN', 'country:TCD'], imp: 7, source: 'wikipedia-war-sides', title: 'a war: Chad now listed as fighting', url: 'https://en.wikipedia.org/w/index.php?title=Made_up_war&oldid=700124', when: t });
  const pw = (await page(B, 'period=24h')).body, ww = linesOf(sec(pw, 'world')), sidesName = C.SOURCES.find((x: any) => x.id === 'wikipedia-war-sides')?.name;
  const l4 = ww.find((l: any) => l.key === war4), l7 = ww.find((l: any) => l.key === war7);
  ok(l4 && l7 && sidesName && l4.source === 'War articles — sides, status and start of each war' && l7.source === l4.source && sidesName.startsWith(`${l4.source} (`) && l7.url.endsWith('&oldid=700124') && l4.kindLabel === 'Conflict changes',
    'changes from the war job (kind conflict) are in The world at 4 and at 7, with the war articles as their source and the revision as their link', { world: ww.map((l: any) => [l.key, l.source]) });
  ok(keysOf(pa, 'lists').includes(watched) && !keysOf(pa, 'world').includes(watched) && keysOf(pb, 'world').includes(watched), 'a change on a watched entity is under On your lists and not repeated in The world (another reader sees it in The world)', { a: keysOf(pa, 'lists'), b: keysOf(pb, 'world') });
  ok(keysOf(pa, 'markets')[0] === mine && keysOf(pb, 'markets')[0] === move, 'Markets: moves on the reader’s own entities first, then importance', [keysOf(pa, 'markets'), keysOf(pb, 'markets')]);
  const lw = linesOf(sec(pa, 'world')).find((l: any) => l.key === war);
  ok(lw?.source === 'List of ongoing armed conflicts' && lw.urlIs === 'item' && lw.url.startsWith('https://example.org/made-up/') && lw.when === '12:00' && lw.recordedAt === iso(t) && lw.kindLabel === 'Conflict changes',
    'a line keeps its source, link, time (BST) and the time it was recorded', lw);
  const ls = linesOf(sec(pa, 'data')).find((l: any) => l.key === src);
  ok(!C.SOURCES.find((s: any) => s.id === 'terminal-audit')?.url && ls?.urlIs === 'item' && ls.url === '/data', 'a notice of the terminal’s own, with no link of its own, leads to the Data page that lists it', ls);
  const lc = linesOf(sec(pa, 'world')).concat(linesOf(sec(pa, 'lists'))).find((l: any) => !l.url);
  ok(!lc, 'no other line here is without a link', lc);
  // The thresholds, place by place: a sanctions action graded 5 is listed, an election result graded 5
  // is not (the place's World then names the thresholds), one graded 6 is.
  const isl = made({ kind: 'sanctions', ids: ['country:ISL'], imp: 5, title: 'a sanctions action graded 5', when: t });
  const mlt = made({ kind: 'election', ids: ['country:MLT'], imp: 5, title: 'an election result graded 5', when: t });
  const cyp = made({ kind: 'election', ids: ['country:CYP'], imp: 6, title: 'an election result graded 6', when: t });
  const at3 = async (place: string) => sec((await page(null, `zone=UTC&period=24h&place=${place}`)).body, 'world');
  const [wi, wm, wc] = [await at3('country:ISL'), await at3('country:MLT'), await at3('country:CYP')];
  ok(keysOf({ sections: [wi] }).includes(isl) && !wi.empty, 'Iceland: the sanctions action graded 5 is in The world', keysOf({ sections: [wi] }));
  ok(!keysOf({ sections: [wm] }).includes(mlt) && wm.total === 0
    && wm.empty === 'Nothing about Malta since Sun 28 Mar 12:00: no conflict change, no sanctions or tariff action graded 5 or more, and nothing else graded 6 or more.',
    'Malta: an election result graded 5 is not, and the place’s World names the thresholds', wm.empty ?? keysOf({ sections: [wm] }));
  ok(keysOf({ sections: [wc] }).includes(cyp), 'Cyprus: an election result graded 6 is', keysOf({ sections: [wc] }));
  // Reader A about France: the one change The world would show is about a country A watches, so it is
  // under On your lists, and The world says so instead of "no conflict change … nothing else graded 6
  // or more", which that line (graded 7) belies. B, who does not watch France, has it in The world.
  const af = (await page(A, 'period=24h&place=country:FRA')).body; const awf = sec(af, 'world');
  ok(keysOf(af, 'lists').includes(watched) && awf.total === 0
    && awf.empty === 'Nothing about France since Sun 28 Mar 13:00 that is not already under On your lists: no other conflict change, no other sanctions or tariff action graded 5 or more, and nothing else graded 6 or more.',
    'A’s World about France, whose one change is under On your lists, says so', awf.empty ?? keysOf(af, 'world'));
  const bwf = sec((await page(B, 'period=24h&place=country:FRA')).body, 'world');
  ok(keysOf({ sections: [bwf] }).includes(watched) && !bwf.empty, 'B’s World about France lists it', keysOf({ sections: [bwf] }));
  const awm = sec((await page(A, 'period=24h&place=country:MLT')).body, 'world');
  ok(awm.empty === 'Nothing about Malta since Sun 28 Mar 13:00: no conflict change, no sanctions or tariff action graded 5 or more, and nothing else graded 6 or more.',
    'A’s World about Malta, with nothing under On your lists either, keeps the plain sentence', awm.empty);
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
  // "+2 more about DR Congo" opens this page with only the lines about the place and the section in
  // full: every line the group left out is there (not the alerts inbox, which holds only what a rule matched).
  const there = sec((await page(null, 'zone=UTC&place=country:COD&all=world')).body, 'world'); const gp = groupOf(there, 'outbreak|country:COD');
  const pageText = fs.readFileSync('src/pages/TodayPage.tsx', 'utf8');
  ok(gp?.lines.length === 7 && there.more === 0 && pageText.includes("const q = new URLSearchParams(sp); q.set('place', e.id); q.set('all', s.id);") && pageText.includes('<Link to={`/today?${q}`}') && !pageText.includes('/alerts?place='),
    'a place group’s "+N more" opens this page about that place with the section in full, which holds every line left out', gp?.lines.length);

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
  // Not "catching up": the only job left to catch up has never worked, and TODAY counts only jobs that
  // have (othersCatchingUp; check 18 has a line that says "catching up").
  const gapText = `The computer was asleep from ${utcDay(g.from)} ${g.from.slice(11, 16)} to ${g.to.slice(11, 16)} UTC`;
  ok(linesOf(sec(pa, 'data')).some((l: any) => l.key === `gap:${g.from}` && l.text === gapText && l.url === '/data' && l.sourceId === 'terminal-audit'), 'the gap overlapping the period, with its times (not "catching up": the job left to catch up has never worked)', linesOf(sec(pa, 'data')).map((l: any) => l.text));
  ok(same(keysOf(pa, 'data'), [`gap:${g.from}`, 'job:test-feed', own, other]), 'exactly: the gap first (time off is never left out, check 5a), the failed job, the reader’s own delivery notice, then another public notice; nothing about jobs in a good state (alert delivery, not run yet)', keysOf(pa, 'data'));
  ok(same(keysOf(pb, 'data'), [`gap:${g.from}`, 'job:test-feed', other]) && same(keysOf(po, 'data'), [`gap:${g.from}`, 'job:test-feed', other]), 'another reader and a signed-out page do not see A’s notice', [keysOf(pb, 'data'), keysOf(po, 'data')]);
  ok(!keysOf(pa).includes(twice), 'the public "test feed is overdue" notice is not listed twice beside its job', keysOf(pa));
  const ownLine = linesOf(sec(pa, 'data')).find((l: any) => l.key === own), otherLine = linesOf(sec(pa, 'data')).find((l: any) => l.key === other);
  ok(ownLine?.url === '/alerts?tab=rules' && ownLine.urlIs === 'item' && otherLine?.url === '/data' && otherLine.urlIs === 'item',
    'the reader’s delivery notice leads to the rules on the Alerts page, a public source notice to the Data page', [ownLine?.url, otherLine?.url]);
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
  ok(mineA.status === 200 && mineA.body.lines === 2 && theirs.status === 404 && listA.body.length === 1 && listB.body.length === 0 && odd.status === 400, 'B gets 404 for A’s brief of 6 Apr, and lists none; A gets it ("latest" is not a date: 400, check 16b)', [mineA.status, theirs.status, listA.body.length, listB.body.length, odd.status]);
  ok(po.signedIn === false && !('brief' in po) && linesOf(sec(po, 'lists')).length === 0 && sec(po, 'lists').empty === 'Sign in to see what changed on your watchlists, notes and positions.'
    && ![ownA, ownB, briefA].some((k) => keysOf(po).includes(k)), 'signed out: no lists, no brief settings and neither reader’s own rows', { brief: po.brief, keys: keysOf(po) });
  ok(keysOf(pa, 'data').includes(ownA) && !keysOf(pa).includes(ownB) && keysOf(pb, 'data').includes(ownB) && !keysOf(pb).includes(ownA), 'each reader sees their own delivery notice and not the other’s', [keysOf(pa, 'data'), keysOf(pb, 'data')]);
  // The owner rule is in each section's query, not only in Data warnings: a change of any kind that one
  // reader owns (none but notices and briefs are owned today) never reaches another reader's page.
  const ownWar = made({ kind: 'conflict', ids: ['country:SDN'], imp: 7, owner: A.id, title: 'a conflict change only A owns', when: clock - HOUR });
  const [qa, qb, qo] = [await page(A, 'period=24h'), await page(B, 'period=24h'), await page(null, 'period=24h')].map((r) => keysOf(r.body));
  ok(qa.includes(ownWar) && !qb.includes(ownWar) && !qo.includes(ownWar), 'a change A owns, of a kind The world shows, is on A’s page only: not on B’s, not signed out', [qa.includes(ownWar), qb.includes(ownWar), qo.includes(ownWar)]);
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
  const pageSrc = fs.readFileSync('src/pages/TodayPage.tsx', 'utf8');
  ok(![src, pageSrc].some((s) => /\blost\b/i.test(code(s))), 'no word "lost" in server/today.ts or src/pages/TodayPage.tsx', null);
  const main = fs.readFileSync('src/main.tsx', 'utf8');
  ok(main.includes("const TodayPage = page(() => import('./pages/TodayPage'), 'TodayPage');") && main.includes('<Route path="/today" element={<TodayPage />} />'), 'src/main.tsx loads the page and has the /today route', null);
  const state = fs.readFileSync('src/state.tsx', 'utf8').split('\n');
  const pi = state.findIndex((x) => x.startsWith("    api('/prefs').then((p) =>"));
  ok(pi > 0 && state[pi + 1].includes("api<{ changed?: boolean }>('/today/zone', { method: 'POST', body: { zone } })") && state[pi + 1].includes('git.today.zone.${user.id}'),
    'src/state.tsx reports the browser’s zone after sign-in, once per browser, account and zone, on the line after the prefs pull', state[pi + 1]);
  // The brief panel sorts the rules that hear briefs by whether they deliver one (importance 5), names
  // the paused ones as they are (never a hard-coded “Daily brief”), and says which get none and why.
  ok(pageSrc.includes('const on = b.rules.filter((r) => r.enabled && r.delivers);') && pageSrc.includes('const paused = b.rules.filter((r) => !r.enabled && r.delivers);')
    && pageSrc.includes('const low = b.rules.filter((r) => !r.delivers);') && pageSrc.includes('gets no brief: a daily brief is importance 5.') && pageSrc.includes('get no brief: a daily brief is importance 5.')
    && pageSrc.includes('Lower its minimum importance to 5 or less on the Alerts page') && pageSrc.includes('Lower their minimum importance to 5 or less on the Alerts page')
    && pageSrc.includes('Change them on the Alerts page') && !pageSrc.includes('“Daily brief” is paused'),
    'src/pages/TodayPage.tsx: the brief panel sorts the rules by whether they deliver the brief, and says which get none and what to do', null);
  ok(src.includes('export const BRIEF_IMPORTANCE = 5;') && src.includes('lateChange(base, late.since, late.why, BRIEF_IMPORTANCE)') && !src.includes('base.importance - 1')
    && src.includes('if (deliversBrief(J<RuleConfig>(x.config, {}))'), 'server/today.ts: a late brief keeps importance 5, and the job counts only the rules that deliver it', null);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n16b. A brief asked for by a date that does not exist');
{
  const DAYS = await imp('shared/days.ts');
  const real = ['2028-02-29', '2026-02-28', '2026-12-31', '2027-03-27'];
  const notReal = ['2026-13-45', '2026-02-30', '2027-02-29', '2026-04-31', '2026-00-10', '2026-12-00', '2026-1-01', '', 'abc'];
  ok(real.every((d) => DAYS.isRealDay(d)) && !notReal.some((d) => DAYS.isRealDay(d)),
    'shared/days.ts: 29 Feb 2028 and 31 Dec are days; 2026-13-45, 30 Feb, 29 Feb 2027, 31 Apr, month 0, day 0, a one-digit month, "" and "abc" are not', { real: real.map((d) => DAYS.isRealDay(d)), notReal: notReal.map((d) => DAYS.isRealDay(d)) });
  const notADate = (d: string) => `Not a date: “${d}”. A brief is asked for by its date, as in /api/today/briefs/2027-03-27.`;
  for (const d of ['2026-13-45', '2026-02-30', '2027-02-29', 'abc']) {
    const r = await call('GET', `/api/today/briefs/${d}`, { cookie: A.cookie });
    ok(r.status === 400 && r.body.error === notADate(d), `GET /api/today/briefs/${d}: 400 "${notADate(d)}"`, [r.status, r.body]);
  }
  const leap = await call('GET', '/api/today/briefs/2028-02-29', { cookie: A.cookie }), feb = await call('GET', '/api/today/briefs/2026-02-28', { cookie: A.cookie });
  const mine = await call('GET', '/api/today/briefs/2027-04-06', { cookie: A.cookie }), out = await call('GET', '/api/today/briefs/2026-13-45');
  ok(leap.status === 404 && leap.body.error === 'No brief for that date' && feb.status === 404 && mine.status === 200 && mine.body.date === '2027-04-06' && out.status === 401,
    'a real day with no brief is not found (29 Feb 2028, 28 Feb 2026), A’s brief of 6 Apr is found, and signed out the address asks to sign in', [leap.status, feb.status, mine.status, out.status]);
  // The page: a date that does not exist is said to be one, signed in or out, before anything is asked
  // of the server; the server and the page test it with the same function.
  const pageSrc = fs.readFileSync('src/pages/TodayPage.tsx', 'utf8'); const vi = pageSrc.indexOf('function StoredBriefView(');
  const view = pageSrc.slice(vi, pageSrc.indexOf('\n}\n', vi));
  ok(pageSrc.includes("import { isRealDay } from '../../shared/days';") && view.includes('const valid = isRealDay(date);') && view.includes('signedIn && valid ? `/today/briefs/${date}` : null')
    && view.indexOf('if (!valid) return') > 0 && view.indexOf('if (!valid) return') < view.indexOf('if (!authKnown) return') && view.indexOf('if (!authKnown) return') < view.indexOf('if (!signedIn) return'),
    'src/pages/TodayPage.tsx: the stored brief’s view tests the date with shared/days.ts and says it is not a date before waiting for the sign-in or asking for it', null);
  const srv = fs.readFileSync('server/today.ts', 'utf8');
  ok(srv.includes("import { isRealDay } from '../shared/days.js';") && srv.includes('if (!isRealDay(date)) return res.status(400)'), 'server/today.ts tests the date with the same function', null);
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
  const feed = (n: number) => SC.registerJob({ id: `late-feed-${n}`, label: `Made up: late feed ${n}`, group: 'world', everyMs: HOUR, sourceIds: ['who-don'], run: async () => ({ detail: 'made up' }) });
  for (const n of [1, 2, 3, 4]) feed(n);
  const many: string[] = (await page(A, 'period=24h')).body.notes;
  ok(many.includes('Tracked here only since after Fri 16 Apr 16:00: 5 sources, between Sat 17 Apr 15:00 and Sat 17 Apr 16:00; each source records changes from its first good reading.'),
    'five or more such sources are counted, with the first and the last time', many);
  SC.removeJob('late-feed'); feed(5);
  const same: string[] = (await page(A, 'period=24h')).body.notes;
  ok(same.includes('Tracked here only since after Fri 16 Apr 16:00: 5 sources, all from Sat 17 Apr 16:00; each source records changes from its first good reading.'),
    'five such sources first tracked in the same minute give that minute once', same);
  for (const n of [1, 2, 3, 4, 5]) SC.removeJob(`late-feed-${n}`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n17b. A date with no time is shown as that day in every zone');
{
  // Many loaders keep a date their source gave with no time as midnight UTC (a leader in office since
  // 7 February 2022 is at 2022-02-07T00:00:00Z): west of UTC that instant falls on the evening before.
  clock = RealDate.parse('2027-04-21T12:00:00Z'); // Wed 21 Apr
  const rec = (key: string, title: string, when: string) => CH.recordChange({ key, kind: 'conflict', entityIds: ['country:SDN'], title: `Made up: ${title}`, url: `https://example.org/${key}`,
    sourceId: 'eu-fsf', quality: 'official', importance: 7, at: when });
  rec('made-up/dated', 'a report dated Mon 19 Apr', '2027-04-19T00:00:00Z');
  rec('made-up/dated-ms', 'a report dated Thu 1 Apr', '2027-04-01T00:00:00.000Z');
  rec('made-up/timed', 'a report at 03:00 UTC on Mon 19 Apr', '2027-04-19T03:00:00Z');
  const whenIn = async (zone: string) => {
    const b = (await page(null, `period=24h&all=world&zone=${encodeURIComponent(zone)}`)).body; const w: Record<string, string> = {};
    for (const l of linesOf(sec(b, 'world'))) if (l.key.startsWith('made-up/')) w[l.key] = l.when;
    return w;
  };
  const ny = await whenIn('America/New_York'), tokyo = await whenIn('Asia/Tokyo');
  ok(ny['made-up/dated'] === 'Mon' && ny['made-up/dated-ms'] === '1 Apr' && tokyo['made-up/dated'] === 'Mon' && tokyo['made-up/dated-ms'] === '1 Apr',
    'a date its source gave with no time is that day in New York and in Tokyo, not the evening before', { ny, tokyo });
  ok(ny['made-up/timed'] === 'Sun 23:00' && tokyo['made-up/timed'] === 'Mon 12:00', 'a time is still shown in the reader’s zone', { ny: ny['made-up/timed'], tokyo: tokyo['made-up/timed'] });
}

// ─────────────────────────────────────────────────────────────────────────────
// The daily brief. Each check below starts a world of its own (world()): no reader, no change, no
// stored state of the scheduler, the clock at Fri 26 Mar 2027 12:00 UTC (London keeps GMT until 28 Mar
// 01:00 UTC), the brief's job, a stand-in for 'alert-delivery' (light, every minute, first after 30 s
// as the real one; these checks flush the outbox themselves) and, where named, a made-up job
// 'test-feed'. The calendar is built unless a check says it is not.
const BRIEF_T0 = RealDate.parse('2027-03-26T12:00:00Z');
const Z = (s: string) => RealDate.parse(s.endsWith('Z') ? s : `${s}Z`);
let calReady = true; let briefEvents: any[] = [];
// The made-up jobs' runs, as a check steers them: one step per run, in order ('fail' throws, 'hold' waits
// for the gate and then ends well, 'hold-fail' waits and then throws); with no step left, the job's own.
type Step = 'ok' | 'fail' | 'hold' | 'hold-fail';
const plans: Record<string, Step[]> = {};
const newGate = () => { let open!: () => void; const promise = new Promise<void>((r) => { open = r; }); return { promise, open }; };
let gate = newGate();
async function play(id: string, own: Step) {
  const step = plans[id]?.shift() ?? own;
  if (step.startsWith('hold')) await gate.promise;
  if (step.endsWith('fail')) throw new Error(`Made up: ${id} did not answer`);
  return { detail: 'Made up: read' };
}
/** While a run is held, at() would wait for it for ever (it awaits idle()): this ticks and lets every run
 *  that can end, end, without waiting for the held ones. One call per simulated second; the gate is
 *  opened (in a finally) before the next at(), runTo or nextRun. */
const tickHeld = async (ms: number) => { clock = ms; inTick = true; try { await SC._test.tick(ms); for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); } finally { inTick = false; } };
function registerJobs(o: { feed?: number; calendar?: number; never?: number }) {
  T.startToday();
  SC.registerJob({ id: 'alert-delivery', label: 'Alert deliveries (webhooks)', group: 'delivery', everyMs: MIN, firstDelayMs: 30_000, light: true, priority: 1, sourceIds: [],
    rhythm: 'as alerts arrive', run: async () => ({ detail: 'Made up: a stand-in; these checks flush the outbox themselves' }) });
  if (o.feed !== undefined) SC.registerJob({ id: 'test-feed', label: 'Made up: test feed', group: 'world', everyMs: HOUR, firstDelayMs: o.feed, sourceIds: ['gdacs'], run: () => play('test-feed', 'ok') });
  // A made-up source that has never answered: every run fails unless a check holds it.
  if (o.never !== undefined) SC.registerJob({ id: 'never', label: 'Made up: never answers', group: 'world', everyMs: 15 * MIN, firstDelayMs: o.never, sourceIds: [], run: () => play('never', 'fail') });
  // A stand-in for the calendar's job (the server's is registered by startCalendar), which a brief waits
  // for by its id. It runs only where a check gives its first delay (`calendar`): its run is the first build.
  SC.registerJob({ id: 'calendar', label: 'Made up: calendar', group: 'calendar', everyMs: 6 * HOUR, firstDelayMs: o.calendar ?? 8000, sourceIds: [],
    run: async () => { calReady = true; return { detail: 'Made up: a stand-in; built' }; } });
  SC._test.only(['today-digest', 'alert-delivery', ...(o.feed !== undefined ? ['test-feed'] : []), ...(o.never !== undefined ? ['never'] : []), ...(o.calendar !== undefined ? ['calendar'] : [])]);
  SC._test.setParallel(4);
}
async function world(o: { feed?: number; calendar?: number; never?: number } = {}) {
  SC._test.reset();
  for (const k of Object.keys(plans)) delete plans[k];
  gate.open(); gate = newGate();
  for (const t of ['today_digests', 'today_readers', 'alert_bodies', 'alert_outbox', 'alert_matches', 'alert_events', 'alert_rules', 'change_entities', 'change_feed', 'sessions', 'watchlists', 'users']) DB.run(`DELETE FROM ${t}`);
  DB.run("DELETE FROM kv WHERE k LIKE 'today:%' OR k LIKE 'alerts:%'");
  AL.invalidateRules();
  clock = BRIEF_T0; SC._test.pin(BRIEF_T0);
  registerJobs(o);
  SC.startScheduler();
  calReady = true; briefEvents = [];
  T._test.setCalendarReader(() => briefEvents, () => calReady); T._test.resetWait(); T._test.failQueueUntil(undefined);
  answer = ok200; delete process.env.TERMINAL_PUBLIC_URL;
}
/** As if the terminal stopped after its last tick and starts again at `t` on the same data folder. */
async function restart(t: number, o: { feed?: number; calendar?: number; never?: number } = {}) {
  SC._test.reset({ keepKv: true });
  clock = t; SC._test.pin(t);
  registerJobs(o);
  T._test.resetWait();
  SC.startScheduler();
}
const digestJob = () => SC.jobStatus('today-digest');
/** Tick the brief's job at each of its due times, 3 s after (a run starts a moment after its time), up to `end`; then move the clock to `end`. */
async function runTo(end: number) {
  for (let i = 0; i < 5000; i++) {
    const next = Date.parse(digestJob().nextAt) + 3000;
    if (!(next <= end)) break;
    await at(Math.max(next, clock));
  }
  if (clock < end) await at(end);
}
/** Tick at the brief job's next due time (+3 s). */
const nextRun = async () => { await at(Math.max(Date.parse(digestJob().nextAt) + 3000, clock)); return digestJob(); };
/** A reader with a time and zone, the rule "Daily brief" made by their first view of the settings, and, with `hook`, its destination. */
async function briefReader(name: string, zone: string, time: string, hook?: { url: string; format: string }) {
  const u = await reader(name);
  await call('PUT', '/api/today/settings', { cookie: u.cookie, body: { zone, time } });
  await call('GET', '/api/today/settings', { cookie: u.cookie });
  const rule = DB.get("SELECT id FROM alert_rules WHERE user_id = ? AND name = 'Daily brief'", u.id);
  if (hook) await call('PUT', `/api/alerts/rules/${rule.id}`, { cookie: u.cookie, body: { config: { kinds: ['brief'], anyOfKinds: true, minImportance: 1, browser: true, webhook: hook } } });
  return { ...u, ruleId: rule.id as string };
}
const briefKey = (u: Reader, date: string) => `today:${u.id}:${date}`;
const briefOf = (u: Reader, date: string) => {
  const key = briefKey(u, date);
  return { key, row: DB.get('SELECT * FROM today_digests WHERE user_id = ? AND local_date = ?', u.id, date), change: CH.getChange(key), body: AL.bodyOf(key),
    events: DB.get('SELECT COUNT(*) AS n FROM alert_events WHERE user_id = ? AND change_key = ?', u.id, key).n,
    outbox: DB.get('SELECT COUNT(*) AS n FROM alert_outbox WHERE user_id = ? AND change_key = ?', u.id, key).n };
};
const sentRows = (u: Reader) => DB.all('SELECT local_date, queued_at, late_since FROM today_digests WHERE user_id = ? ORDER BY local_date', u.id);
const ON_TIME = 'Importance 5: the daily brief this reader set up.';
/** How often a detail says the importance was lowered: never in a brief, which keeps importance 5 when late. */
const loweredCount = (detail?: string) => (detail ?? '').split('Importance lowered').length - 1;
const onTime = (b: ReturnType<typeof briefOf>) => !!b.row && b.row.late_since === null && b.change?.importance === 5 && !!b.change?.detail?.endsWith(ON_TIME) && !b.body?.head.some((h: string) => h.startsWith('Sent late'));
const LONG = (i: number) => `long story ${i} ${'x'.repeat(170)}`.slice(0, 181); // with "Made up: ", 190 characters
const linesIn = (body: any, title: string) => body?.sections?.find((s: any) => s.title === title)?.lines ?? [];
const ntfyTo = (topic: string) => posts.filter((p) => p.url === 'https://ntfy.sh/' && p.body?.topic === topic);
// Slack's form, written here apart from alerts.ts (api.slack.com/reference/surfaces/formatting): &, < and >
// escaped in text; a link <address|label> with & as &amp; and |, <, > and spaces percent-encoded in the
// address; a label with "|" stays text, followed by <address|link>.
const sEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sAddr = (u: string) => u.replace(/&/g, '&amp;').replace(/\|/g, '%7C').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/ /g, '%20');
/** A brief's line as Slack gets it: `• <url|text> — source, when`, or `• text — source, when` without a link. */
const slackLine = (l: { text: string; source: string; when: string }, url?: string) =>
  `• ${!url ? sEsc(l.text) : l.text.includes('|') ? `${sEsc(l.text)} <${sAddr(url)}|link>` : `<${sAddr(url)}|${sEsc(l.text)}>`} — ${sEsc(l.source)}, ${sEsc(l.when)}`;
/** Every Slack text these checks build or post; at the end each passes slackClean. */
const slackTexts: string[] = [];
const slackText = (body: string) => { const t = String(JSON.parse(body).text); slackTexts.push(t); return t; };
/** With each of the terminal's own links (<https://…|…>) taken out, no < or > is left, and every & begins &amp;, &lt; or &gt;. */
const slackClean = (t: string) => !/[<>]/.test(t.replace(/<https?:\/\/[^\s|<>]+\|[^<>]+>/g, '')) && !/&(?!amp;|lt;|gt;)/.test(t);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n0a. Story 1: "My daily brief reaches my phone at 07:00 my time, each line with its source and link."');
await world();
{
  const A0 = await briefReader('a0', 'Europe/London', '07:00', { url: 'https://ntfy.sh/made-up-topic', format: 'ntfy' });
  const watched = ['country:ITA', 'country:ESP', 'country:GRC', 'country:PRT', 'country:IRL'], others = ['country:BRA', 'country:IND', 'country:ZAF', 'country:MEX', 'country:IDN'];
  watch(A0, watched);
  const KINDS = ['news', 'election', 'conflict', 'tariff', 'outbreak', 'leader'];
  for (let j = 0; j < 30; j++) made({ kind: KINDS[j % 6], ids: [j < 15 ? watched[j % 5] : others[j % 5]], imp: 6, title: LONG(j), when: Z('2027-03-26T13:00') + j * MIN });
  const designations = [1, 2].map((i) => made({ kind: 'sanctions', ids: ['country:RUS'], imp: 6, source: 'eu-fsf', title: `the EU designates a person (${i})`, when: Z('2027-03-26T14:00') + i * MIN }));
  const flood = made({ kind: 'hazard', ids: ['country:PAK'], imp: 8, source: 'gdacs', title: 'Red flood alert', when: Z('2027-03-26T14:05') });
  briefEvents = [{ id: 'fed', kind: 'central-bank', title: 'Made up: Fed decision', placeIds: ['country:USA'], start: '2027-03-27T18:00:00Z', allDay: false, basis: 'official-page', sourceId: 'fed-fomc',
    url: 'https://example.org/made-up/cal-fed', importance: 9, importanceWhy: ['Made up'], status: 'scheduled' }];
  await runTo(Z('2027-03-27T07:00:03'));
  const b = briefOf(A0, '2027-03-27'); const delivery = SC.jobStatus('alert-delivery');
  ok(b.row?.queued_at === '2027-03-27T07:00:03.000Z' && b.events === 1 && b.outbox === 1 && sentRows(A0).length === 1, 'at 07:00:03Z on 27 Mar one brief is queued: in A’s inbox and outbox once', { row: b.row, events: b.events, outbox: b.outbox });
  ok(delivery.nextAt === '2027-03-27T07:00:04.000Z' && delivery.nextKind === 'soon', 'and the delivery job is asked to run within a second', [delivery.nextAt, delivery.nextKind]);
  const slack: string = b.change ? slackText(AL.webhookRequest('slack', 'https://hooks.slack.com/services/made-up', { items: [b.change], more: 0 }, 'Daily brief').body) : '';
  ok(Buffer.byteLength(slack) > 4000, 'its full text (the Slack format) is over 4,000 bytes', Buffer.byteLength(slack));
  posts.length = 0;
  await AL.flushOutbox(Z('2027-03-27T07:00:05'));
  const p = posts[0]; const msg: string = p?.body?.message ?? '';
  ok(posts.length === 1 && p.url === 'https://ntfy.sh/' && p.body.topic === 'made-up-topic' && p.body.title.startsWith('Daily brief, Sat 27 Mar 2027: ') && p.body.title === b.change?.title,
    'flushOutbox makes one POST to https://ntfy.sh/ with the topic and the title "Daily brief, Sat 27 Mar 2027: …"', posts.map((x) => ({ url: x.url, topic: x.body?.topic, title: x.body?.title })));
  const lineWith = (text: string, url: string) => msg.split('\n').some((l) => l.startsWith(`• ${text} — `) && l.endsWith(` ${url}`));
  const ch = (k: string) => CH.getChange(k);
  ok(Buffer.byteLength(msg) <= 4000 && lineWith('Made up: Fed decision — date as read from the bank’s page', 'https://example.org/made-up/cal-fed')
    && designations.every((k) => lineWith(ch(k).title, ch(k).url)) && lineWith(ch(flood).title, ch(flood).url),
    'the message is at most 4,000 bytes and holds the decision, both designations and the flood alert, each line followed by its link', { bytes: Buffer.byteLength(msg), msg: msg.split('\n').slice(0, 14) });
  ok(msg.split('\n').filter((l) => l.startsWith('• ')).every((l) => / — [^,]+, [^ ]/.test(l)), 'every line keeps its source and time', null);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n8. Once a day at each reader’s local time, through both changes of the clocks');
await world();
{
  const A8 = await briefReader('a8', 'Europe/London', '07:00'), C8 = await briefReader('c8', 'Europe/London', '01:30'), B8 = await briefReader('b8', 'Asia/Tokyo', '08:00');
  const got = (u: Reader) => sentRows(u).map((r: any) => `${r.local_date} ${r.queued_at.slice(0, 19)}`);
  await runTo(Z('2027-03-29T12:00'));
  ok(same(got(A8), ['2027-03-27 2027-03-27T07:00:03', '2027-03-28 2027-03-28T06:00:03', '2027-03-29 2027-03-29T06:00:03']),
    'London 07:00: at 07:00:03Z on 27 Mar (GMT), then at 06:00:03Z on 28 and 29 Mar (BST); nothing at 07:00Z on 28 Mar', got(A8));
  ok(same(got(C8), ['2027-03-27 2027-03-27T01:30:03', '2027-03-28 2027-03-28T01:00:03', '2027-03-29 2027-03-29T00:30:03']),
    'London 01:30: 01:30:03Z on 27 Mar; on 28 Mar, when 01:30 does not exist, at 01:00:03Z (02:00 BST); then 00:30:03Z', got(C8));
  ok(same(got(B8), ['2027-03-27 2027-03-26T23:00:03', '2027-03-28 2027-03-27T23:00:03', '2027-03-29 2027-03-28T23:00:03']), 'Tokyo 08:00: at 23:00:03Z the day before each date', got(B8));
  // Nothing happened in this world: each brief still goes, and says why each section is empty.
  const quiet = briefOf(A8, '2027-03-28');
  ok(quiet.change?.title === 'Daily brief, Sun 28 Mar 2027: nothing new' && quiet.row?.lines === 0 && quiet.body?.sections.length === 5 && quiet.body.sections.every((s: any) => !s.lines.length && !!s.empty)
    && quiet.change.detail.startsWith('Due today and tomorrow 0 · On your lists 0 · The world 0 · Markets 0 · Data warnings 0. Period 2027-03-27 07:00 to 2027-03-28 06:00 UTC; times in Europe/London.'),
    'a day with nothing new still has its brief, titled "…: nothing new", with its period and each section saying why it is empty', { title: quiet.change?.title, detail: quiet.change?.detail, sections: quiet.body?.sections });
  // October: each reader's sends start at the window's start (a made-up state, set here), so nothing before it is due.
  DB.run('UPDATE today_readers SET schedule_from = ?', '2027-10-29T00:00:00.000Z');
  await at(Z('2027-10-29T00:00'));
  ok(same([A8, C8, B8].map((u) => got(u).filter((x: string) => x < '2027-10')), [['2027-03-29 2027-03-29T06:00:03'], ['2027-03-29 2027-03-29T00:30:03'], ['2027-03-29 2027-03-28T23:00:03']]),
    'briefs older than 120 days are pruned once a day, except each reader’s latest', [A8, C8, B8].map(got));
  await runTo(Z('2027-11-01T12:00'));
  const oct = (u: Reader) => got(u).filter((x: string) => x >= '2027-10');
  ok(same(oct(A8), ['2027-10-29 2027-10-29T06:00:03', '2027-10-30 2027-10-30T06:00:03', '2027-10-31 2027-10-31T07:00:03', '2027-11-01 2027-11-01T07:00:03']),
    'London 07:00 in October: 06:00:03Z (BST) on 29 and 30 Oct, 07:00:03Z (GMT) from 31 Oct', oct(A8));
  ok(same(oct(C8), ['2027-10-29 2027-10-29T00:30:03', '2027-10-30 2027-10-30T00:30:03', '2027-10-31 2027-10-31T00:30:03', '2027-11-01 2027-11-01T01:30:03']),
    'London 01:30 on 31 Oct, a time that occurs twice: once, at its first occurrence (00:30:03Z), not again at 01:30Z', oct(C8));
  ok(same(oct(B8), ['2027-10-30 2027-10-29T23:00:03', '2027-10-31 2027-10-30T23:00:03', '2027-11-01 2027-10-31T23:00:03']), 'Tokyo 08:00 in October: at 23:00:03Z the day before each date', oct(B8));
  const n = (u: Reader) => DB.get("SELECT COUNT(*) AS n FROM change_feed WHERE kind = 'brief' AND owner = ?", u.id).n;
  ok(n(A8) === 7 && n(C8) === 7 && n(B8) === 6 && DB.get('SELECT COUNT(*) AS n FROM today_digests WHERE late_since IS NOT NULL').n === 0,
    'one brief per reader and local date (7, 7 and 6), none of them late', [n(A8), n(C8), n(B8)]);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n9. On time is not late: the run 5 s after the due time');
await world();
{
  const A9 = await briefReader('a9', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:54'));
  clock = Z('2027-03-27T06:55'); SC._test.pin(clock); SC.runJobSoon('today-digest', 0);
  await at(Z('2027-03-27T06:55'));
  const before = digestJob();
  await at(Z('2027-03-27T07:00:05'));
  const b = briefOf(A9, '2027-03-27');
  ok(before.lastFreshAt === '2027-03-27T06:55:00.000Z' && before.nextAt === '2027-03-27T07:00:00.000Z' && digestJob().lastRunAt === '2027-03-27T07:00:05.000Z' && b.row?.queued_at === '2027-03-27T07:00:05.000Z',
    'the job’s last fresh run is 06:55:00Z, the brief is due at 07:00:00Z and goes in the run at 07:00:05Z (gapMs 5 s)', [before.lastFreshAt, before.nextAt, digestJob().lastRunAt]);
  ok(onTime(b), 'the brief has importance 5, no late note in its detail and no "Sent late" in its head', { row: b.row, detail: b.change?.detail, head: b.body?.head });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n9b. Retried within the interval, still not late (gapMs above 0, under one interval)');
await world();
{
  const A9b = await briefReader('a9b', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:56'));
  clock = Z('2027-03-27T06:57'); SC._test.pin(clock); SC.runJobSoon('today-digest', 0);
  await at(Z('2027-03-27T06:57'));
  const fresh = digestJob().lastFreshAt;
  T._test.failQueueUntil(Z('2027-03-27T07:05:30'));
  const runs: string[] = [];
  for (let i = 0; i < 20 && !briefOf(A9b, '2027-03-27').row; i++) runs.push((await nextRun()).lastRunAt);
  T._test.failQueueUntil(undefined);
  const b = briefOf(A9b, '2027-03-27'); const sentAt = Date.parse(b.row?.queued_at); const gapMs = sentAt - Date.parse(fresh) - 5 * MIN;
  ok(fresh === '2027-03-27T06:57:00.000Z' && runs[0] === '2027-03-27T07:00:03.000Z' && runs.length >= 6 && sentAt > Z('2027-03-27T07:05:30') && sentAt < Z('2027-03-27T07:07') && gapMs > 0 && gapMs < 5 * MIN,
    'the runs fail about once a minute from 07:00:03Z; the first after 07:05:30Z queues the brief, gapMs above 0 and under one interval', { fresh, runs, queued: b.row?.queued_at, gapMs });
  ok(onTime(b) && sentRows(A9b).length === 1, 'it is not late: importance 5, no late note, no "Sent late"', { row: b.row, detail: b.change?.detail });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n9c. A short stop across the due time: the catch-up run sends the brief on time');
await world();
{
  // The job's last fresh run is 06:51:00Z; it should look again at 06:56Z, but the terminal stops and
  // starts again at 07:01:30Z. The catch-up run at 07:02:18Z missed a whole interval (gapMs 6 min 18 s),
  // so lateSinceOf gives a time; the brief, due at 07:00Z, is not late: it missed no interval itself.
  const A9c = await briefReader('a9c', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:50'));
  clock = Z('2027-03-27T06:51'); SC._test.pin(clock); SC.runJobSoon('today-digest', 0);
  await at(Z('2027-03-27T06:51'));
  const before = digestJob();
  await restart(Z('2027-03-27T07:01:30'));
  await at(Z('2027-03-27T07:02:03')); await at(Z('2027-03-27T07:02:18')); // the deliveries' and then the brief's catch-up
  const j = digestJob(); const b = briefOf(A9c, '2027-03-27'); const gapMs = Date.parse(j.lastRunAt) - Date.parse(before.lastFreshAt) - 5 * MIN;
  ok(before.lastFreshAt === '2027-03-27T06:51:00.000Z' && before.nextAt === '2027-03-27T06:56:00.000Z' && j.lastReason === 'catch-up' && j.lastRunAt === '2027-03-27T07:02:18.000Z'
    && gapMs >= 5 * MIN && b.row?.queued_at === j.lastRunAt && j.counts?.queued === 1 && j.counts?.late === 0,
    'the catch-up run at 07:02:18Z, a whole interval missed (gapMs 6 min 18 s), queues the brief due at 07:00Z', { before: [before.lastFreshAt, before.nextAt], run: [j.lastReason, j.lastRunAt, j.counts], gapMs, row: b.row });
  ok(onTime(b), 'it is not late: it was due less than one interval before that run (importance 5, no late note, no "Sent late")', { row: b.row, detail: b.change?.detail, head: b.body?.head });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n10. No second brief after a restart');
await world({ feed: 20_000 });
{
  const A10 = await briefReader('a10', 'Europe/London', '07:00', { url: 'https://ntfy.sh/made-up-restart', format: 'ntfy' });
  await runTo(Z('2027-03-27T07:00:03'));
  const first = briefOf(A10, '2027-03-27');
  await restart(Z('2027-03-27T07:10'), { feed: 20_000 });
  const g = SC.gaps()[0];
  await at(Z('2027-03-27T07:10:23')); await at(Z('2027-03-27T07:10:33')); await at(Z('2027-03-27T07:10:48')); // the test feed's, the deliveries' and then the brief's catch-up
  const j = digestJob(); const b = briefOf(A10, '2027-03-27');
  ok(first.row?.queued_at === '2027-03-27T07:00:03.000Z' && g?.kind === 'not running' && g.from === '2027-03-27T07:00:03.000Z' && g.to === '2027-03-27T07:10:00.000Z',
    'A’s brief went at 07:00:03Z; the start at 07:10Z records a "not running" gap since the last tick', { first: first.row?.queued_at, g });
  ok(j.lastReason === 'catch-up' && j.lastRunAt === '2027-03-27T07:10:48.000Z' && j.counts?.queued === 0 && j.counts?.failed === 0 && j.lastOutcome === 'fresh',
    'the catch-up run 45 s after the start queues nothing; it is fresh, nothing failed', { reason: j.lastReason, at: j.lastRunAt, counts: j.counts, outcome: j.lastOutcome });
  ok(T._test.dueNow(DB.get('SELECT * FROM today_readers WHERE user_id = ?', A10.id), clock) === undefined, 'dueNow finds nothing due for A after the restart', null);
  ok(b.events === 1 && b.outbox === 1 && sentRows(A10).length === 1, 'A still has one inbox row, one outbox row and one brief', { events: b.events, outbox: b.outbox, rows: sentRows(A10) });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n11. One late brief after three days off');
await world({ feed: 20_000 });
{
  const A11 = await briefReader('a11', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T20:00'));
  const lastFresh = digestJob().lastFreshAt; const first = briefOf(A11, '2027-03-27');
  await restart(Z('2027-03-30T09:00'), { feed: 20_000 });
  await at(Z('2027-03-30T09:00:23')); await at(Z('2027-03-30T09:00:33')); await at(Z('2027-03-30T09:00:48'));
  const j = digestJob(); const runAt = Date.parse(j.lastRunAt); const b = briefOf(A11, '2027-03-30');
  ok(first.row?.queued_at === '2027-03-27T07:00:03.000Z' && j.lastReason === 'catch-up' && j.lastRunAt === '2027-03-30T09:00:48.000Z' && j.counts?.queued === 1 && j.counts?.late === 1
    && same(sentRows(A11).map((r: any) => r.local_date), ['2027-03-27', '2027-03-30']), 'the catch-up run 45 s after the start queues exactly one brief, for 30 Mar; none for 28 or 29 Mar', { counts: j.counts, rows: sentRows(A11) });
  ok(b.row?.due_at === '2027-03-30T06:00:00.000Z' && b.row.late_since === lastFresh && b.row.late_why === 'not running' && same(JSON.parse(b.row.skipped ?? 'null'), ['2027-03-28', '2027-03-29']),
    'due at 06:00Z (07:00 BST), late since the job’s last fresh run before the stop, naming 28 and 29 Mar', b.row);
  ok(!!b.body?.head.includes('The briefs due on 28 and 29 Mar were not sent; this one covers everything since Sat 27 Mar 07:00.') && b.row.period_from === first.row.period_to,
    'its head names the dates not sent; its period starts where the 27 Mar brief’s ended', { head: b.body?.head, from: b.row?.period_from, prev: first.row?.period_to });
  const lateSince = Date.parse(lastFresh);
  // A late brief keeps importance 5 (lateChange at floor 5): its head and detail say it is late.
  const note = CH.lateChange({ key: 'made-up', kind: 'brief', entityIds: [], title: 'Made up', sourceId: 'terminal-brief', quality: 'live', importance: 5, at: iso(runAt) }, lateSince, SC.whyLate(lateSince, runAt, 5 * MIN), 5).detail;
  ok(!!b.change?.detail.endsWith(`${ON_TIME} ${note}`) && b.change.importance === 5 && note.startsWith('Found after the terminal was not running, since '), 'its detail ends with the note lateChange gives for that time off; its importance stays 5', { detail: b.change?.detail, note });
  ok(loweredCount(b.change?.detail) === 0, 'it never says the importance was lowered', b.change?.detail);
  ok(!!b.body?.head.some((h: string) => h.startsWith('Sent late: due Tue 30 Mar 07:00, sent 10:00. The terminal was not running from 27 Mar ') && h.endsWith(' to 30 Mar 09:00 UTC.')), 'its head says when it was due and sent, and the time off', b.body?.head);
  await runTo(Z('2027-03-31T06:10'));
  const next = briefOf(A11, '2027-03-31');
  ok(next.row?.queued_at === '2027-03-31T06:00:03.000Z' && onTime(next), 'the 31 Mar brief comes at 06:00:03Z, on time', next.row);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n11a. A late brief keeps importance 5: a rule made in the Alerts editor (minimum 5 unless set) gets it');
await world();
{
  const E11 = await briefReader('e11a', 'Europe/London', '07:00');
  // The reader deleted "Daily brief" (which hears from importance 1) and made their own rule in the
  // editor: anything of the kind brief, no minimum set (so the editor's 5), a made-up JSON destination.
  const del = await call('DELETE', `/api/alerts/rules/${E11.ruleId}`, { cookie: E11.cookie });
  const hook = 'https://example.org/made-up-hook/e11a';
  const mine = await call('POST', '/api/alerts/rules', { cookie: E11.cookie, body: { name: 'Made up: my brief', config: { kinds: ['brief'], anyOfKinds: true, browser: true, webhook: { url: hook, format: 'json' } } } });
  const ruleId = mine.body.id as string; const cfg = JSON.parse(DB.get('SELECT config FROM alert_rules WHERE id = ?', ruleId)?.config ?? '{}');
  const heard = (key: string) => ({ events: DB.all('SELECT rule_id FROM alert_events WHERE user_id = ? AND change_key = ?', E11.id, key).map((r: any) => r.rule_id),
    outbox: DB.all('SELECT rule_id FROM alert_outbox WHERE user_id = ? AND change_key = ?', E11.id, key).map((r: any) => r.rule_id) });
  await runTo(Z('2027-03-27T07:10'));
  const first = briefOf(E11, '2027-03-27');
  ok(del.status === 200 && mine.status === 201 && cfg.minImportance === undefined && cfg.anyOfKinds === true && onTime(first) && same(heard(first.key), { events: [ruleId], outbox: [ruleId] }),
    'with "Daily brief" deleted, a rule made in the editor with no minimum (so 5) gets the on-time brief of 27 Mar in the inbox and the outbox', { cfg, heard: heard(first.key) });
  await AL.flushOutbox(clock);
  await runTo(Z('2027-03-27T20:00'));
  const lastFresh = digestJob().lastFreshAt;
  await restart(Z('2027-03-30T09:00'));
  await at(Z('2027-03-30T09:00:23')); await at(Z('2027-03-30T09:00:33')); await at(Z('2027-03-30T09:00:48'));
  const b = briefOf(E11, '2027-03-30');
  ok(b.row?.late_since === lastFresh && b.row.late_why === 'not running' && b.change?.importance === 5 && loweredCount(b.change.detail) === 0 && same(heard(b.key), { events: [ruleId], outbox: [ruleId] }),
    'after three days off, the late brief of 30 Mar keeps importance 5 and reaches the inbox and the outbox through that rule', { row: b.row, importance: b.change?.importance, heard: heard(b.key) });
  await AL.flushOutbox(clock);
  const sent = posts.filter((x) => x.url === hook);
  ok(sent.length === 2 && sent[1].body?.rule === 'Made up: my brief' && !!sent[1].body?.brief?.title?.startsWith('Daily brief, Tue 30 Mar 2027') && !!sent[1].body.brief.head?.some((h: string) => h.startsWith('Sent late: due Tue 30 Mar 07:00, sent 10:00.')),
    'and its destination gets it, saying it is late', sent.map((x) => ({ rule: x.body?.rule, title: x.body?.brief?.title, head: x.body?.brief?.head })));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n11b. The dates named as not sent leave out the days the brief was paused');
await world({ feed: 20_000 });
{
  const A11b = await briefReader('a11b', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T07:10'));
  await call('PUT', `/api/alerts/rules/${A11b.ruleId}`, { cookie: A11b.cookie, body: { enabled: false } }); // paused at 07:10Z on 27 Mar
  await runTo(Z('2027-03-29T09:00'));
  await call('PUT', `/api/alerts/rules/${A11b.ruleId}`, { cookie: A11b.cookie, body: { enabled: true } }); // resumed at 09:00Z on 29 Mar, after that day's time
  await runTo(Z('2027-03-29T20:00'));
  const from = DB.get('SELECT schedule_from FROM today_readers WHERE user_id = ?', A11b.id).schedule_from;
  await restart(Z('2027-04-01T09:00'), { feed: 20_000 }); // off from 29 Mar 20:00Z to 1 Apr 09:00Z
  await at(Z('2027-04-01T09:00:23')); await at(Z('2027-04-01T09:00:33')); await at(Z('2027-04-01T09:00:48'));
  const first = briefOf(A11b, '2027-03-27'), b = briefOf(A11b, '2027-04-01');
  ok(from === '2027-03-29T09:00:00.000Z' && same(sentRows(A11b).map((r: any) => r.local_date), ['2027-03-27', '2027-04-01']) && b.row?.late_why === 'not running',
    'paused from 27 Mar 07:10Z to 29 Mar 09:00Z, then off for two days: the briefs are those of 27 Mar and, late, 1 Apr', { from, rows: sentRows(A11b) });
  ok(same(JSON.parse(b.row?.skipped ?? 'null'), ['2027-03-30', '2027-03-31']) && !!b.body?.head.includes('The briefs due on 30 and 31 Mar were not sent; this one covers everything since Sat 27 Mar 07:00.')
    && b.row.period_from === first.row?.period_to,
    'the 1 Apr brief names 30 and 31 Mar as not sent, not the paused 28 and 29 Mar, and covers everything since the 27 Mar brief', { skipped: b.row?.skipped, head: b.body?.head, from: b.row?.period_from });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n12. A run is not fresh only when a brief could not be queued');
await world();
{
  const A12 = await briefReader('a12', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:59'));
  const idle = digestJob();
  T._test.failQueueUntil(Z('2027-03-27T07:00:30'));
  const failedRun = await nextRun();
  ok(idle.state === 'ok' && idle.lastOutcome === 'fresh' && idle.counts?.queued === 0, 'a run with nothing due is fresh', idle);
  ok(failedRun.lastRunAt === '2027-03-27T07:00:03.000Z' && failedRun.state === 'stale copy' && failedRun.nextKind === 'retry' && Date.parse(failedRun.nextAt) - Date.parse(failedRun.lastRunAt) === MIN
    && !briefOf(A12, '2027-03-27').row && failedRun.detail === '0 briefs queued (0 late) for 1 reader with a brief on; 1 could not be queued: offline check: queueing made to fail',
    'the 07:00:03Z run queues nothing and is not fresh: "stale copy", retried a minute later, the failure in its detail', failedRun);
  const retry = await nextRun(); const b = briefOf(A12, '2027-03-27');
  ok(retry.lastRunAt === '2027-03-27T07:01:06.000Z' && retry.state === 'ok' && retry.counts?.queued === 1 && onTime(b) && b.events === 1, 'the retry queues the brief once, not late; that run is fresh', { retry: [retry.lastRunAt, retry.state, retry.counts], row: b.row });
  T._test.failQueueUntil(undefined);
}
await world();
{
  const A12b = await briefReader('a12b', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:59'));
  T._test.failQueueUntil(Z('2027-03-27T07:12'));
  const runs: number[] = [];
  for (let i = 0; i < 30 && !briefOf(A12b, '2027-03-27').row; i++) runs.push(Date.parse((await nextRun()).lastRunAt));
  T._test.failQueueUntil(undefined);
  const b = briefOf(A12b, '2027-03-27'); const sent = runs.at(-1)!; const failing = runs.slice(0, -1);
  ok(failing.length >= 10 && failing.every((r, i) => r < Z('2027-03-27T07:12') && (i === 0 || r - failing[i - 1] <= 78_000)) && sent > Z('2027-03-27T07:12') && sent - failing.at(-1)! <= 78_000,
    'the runs fail about once a minute until 07:12; the first after it queues the brief', runs.map(iso));
  ok(b.row?.late_why === 'unread' && b.change?.importance === 5 && !!b.change.detail.endsWith(`${ON_TIME} Sent late: the daily-brief job could not queue it since 2027-03-27 07:00 UTC.`) && loweredCount(b.change.detail) === 0
    && !!b.body?.head.includes(`Sent late: due Sat 27 Mar 07:00, sent ${iso(sent).slice(11, 16)}. It could not be queued since 07:00 UTC.`), 'marked late, why "unread", with the brief’s own note (no source was read late)', { row: b.row, detail: b.change?.detail, head: b.body?.head });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n13. The rule "Daily brief": made once, deleted stays deleted, paused and resumed');
await world();
{
  // A new reader whose first request is a PUT of the settings gets the rule there, as a GET gives it.
  const P13 = await reader('p13');
  const put = await call('PUT', '/api/today/settings', { cookie: P13.cookie, body: { zone: 'Europe/London', time: '07:00' } });
  const made = DB.all("SELECT id FROM alert_rules WHERE user_id = ? AND name = 'Daily brief'", P13.id);
  ok(put.status === 200 && put.body.on === true && put.body.nextAt === '2027-03-27T07:00:00.000Z' && made.length === 1,
    'a new reader’s first PUT of the settings gives them the rule and answers with the next brief', { put: put.body, made });
  await call('DELETE', `/api/alerts/rules/${made[0]?.id}`, { cookie: P13.cookie });
  const A13 = await briefReader('a13', 'Europe/London', '07:00');
  const rulesOf = () => DB.all("SELECT id, enabled FROM alert_rules WHERE user_id = ? AND config LIKE '%\"brief\"%'", A13.id);
  await runTo(BRIEF_T0 + 20 * MIN); await page(A13); await call('GET', '/api/today/settings', { cookie: A13.cookie });
  ok(rulesOf().length === 1 && rulesOf()[0].id === A13.ruleId && CH.kvGet(`today:rule:${A13.id}`, null)?.ruleId === A13.ruleId, 'the rule is made once, whatever the runs and views', rulesOf());
  const del = await call('DELETE', `/api/alerts/rules/${A13.ruleId}`, { cookie: A13.cookie });
  await runTo(BRIEF_T0 + 40 * MIN); await call('GET', '/api/today/settings', { cookie: A13.cookie });
  const off = (await page(A13)).body.brief;
  ok(del.status === 200 && rulesOf().length === 0 && off?.on === false && DB.get('SELECT brief_on FROM today_readers WHERE user_id = ?', A13.id).brief_on === 0, 'deleted, it stays deleted, and the brief is off', { del: del.status, rules: rulesOf(), off });
  const back = await call('POST', '/api/today/rule', { cookie: A13.cookie });
  ok(back.status === 201 && back.body.made && rulesOf().length === 1 && CH.kvGet(`today:rule:${A13.id}`, null)?.ruleId === back.body.ruleId, 'POST /api/today/rule brings it back', back.body);
  await runTo(Z('2027-03-27T06:00'));
  const paused = await call('PUT', `/api/alerts/rules/${back.body.ruleId}`, { cookie: A13.cookie, body: { enabled: false } });
  await runTo(Z('2027-03-27T08:00'));
  const resumed = await call('PUT', `/api/alerts/rules/${back.body.ruleId}`, { cookie: A13.cookie, body: { enabled: true } });
  await runTo(Z('2027-03-28T06:10'));
  ok(paused.status === 200 && resumed.status === 200 && !briefOf(A13, '2027-03-27').row, 'paused at 06:00Z and resumed at 08:00Z: that day’s 07:00 brief is not sent', sentRows(A13));
  const next = briefOf(A13, '2027-03-28');
  ok(next.row?.queued_at === '2027-03-28T06:00:03.000Z' && onTime(next) && sentRows(A13).length === 1, 'the next day’s goes on time', sentRows(A13));
  // Paused again, and resumed at 05:58Z on 29 Mar, two minutes before its time (06:00Z, 07:00 BST). The
  // job looked at 05:57Z and looks next at 06:02Z: the brief is on from when the reader resumed it.
  await runTo(Z('2027-03-29T05:00'));
  await call('PUT', `/api/alerts/rules/${back.body.ruleId}`, { cookie: A13.cookie, body: { enabled: false } });
  await runTo(Z('2027-03-29T05:56'));
  clock = Z('2027-03-29T05:57'); SC._test.pin(clock); SC.runJobSoon('today-digest', 0);
  await at(Z('2027-03-29T05:57'));
  const looked = digestJob(); const wasOff = DB.get('SELECT brief_on FROM today_readers WHERE user_id = ?', A13.id).brief_on;
  await at(Z('2027-03-29T05:58'));
  await call('PUT', `/api/alerts/rules/${back.body.ruleId}`, { cookie: A13.cookie, body: { enabled: true } });
  await runTo(Z('2027-03-29T06:10'));
  const early = briefOf(A13, '2027-03-29');
  ok(wasOff === 0 && looked.lastRunAt === '2027-03-29T05:57:00.000Z' && looked.nextAt === '2027-03-29T06:02:00.000Z' && early.row?.queued_at === '2027-03-29T06:02:03.000Z' && onTime(early),
    'paused again and resumed at 05:58Z, before its 06:00Z: the job sees it at 06:02Z and the brief still goes then, not late', { looked: [looked.lastRunAt, looked.nextAt], wasOff, row: early.row });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n13a. "Turn the daily brief back on" resumes the paused rule: never a second one, nothing due before');
await world();
{
  const R = await briefReader('a13a', 'Europe/London', '07:00');
  const rulesOf = () => DB.all("SELECT id, name, enabled, updated_at FROM alert_rules WHERE user_id = ? AND config LIKE '%\"brief\"%' ORDER BY created_at", R.id);
  const rowOf = () => DB.get('SELECT brief_on, schedule_from FROM today_readers WHERE user_id = ?', R.id);
  await runTo(Z('2027-03-27T07:30'));
  const paused = await call('PUT', `/api/alerts/rules/${R.ruleId}`, { cookie: R.cookie, body: { enabled: false } });
  await runTo(Z('2027-03-28T08:00')); // 28 Mar's brief was due at 06:00Z (07:00 BST), while paused
  const off = rowOf();
  const on = await call('POST', '/api/today/rule', { cookie: R.cookie });
  const rules = rulesOf(), row = rowOf();
  ok(paused.status === 200 && off.brief_on === 0 && on.status === 200 && same(on.body, { ruleId: R.ruleId, made: false, resumed: true })
    && rules.length === 1 && rules[0].enabled === 1 && rules[0].updated_at === iso(clock) && row.brief_on === 1 && row.schedule_from === iso(clock),
    'the paused "Daily brief" is resumed: 200, the same rule, on, and the brief on from now; no second rule', { on: on.body, rules, off, row });
  const again = await call('POST', '/api/today/rule', { cookie: R.cookie });
  ok(again.status === 200 && same(again.body, { ruleId: R.ruleId, made: false }) && rulesOf().length === 1 && same(rowOf(), row), 'asked again, it answers with the rule that is on and changes nothing', again.body);
  await runTo(Z('2027-03-29T06:10'));
  const missed = briefOf(R, '2027-03-28'), next = briefOf(R, '2027-03-29');
  ok(!missed.row && next.row?.queued_at === '2027-03-29T06:00:03.000Z' && onTime(next) && sentRows(R).length === 2,
    'the brief of 28 Mar, due while it was paused, is not sent after the resume; 29 Mar’s goes on time', sentRows(R));
  // The rule it was given and another that delivers the brief, both paused, the other one last: the rule
  // it was given (kv today:rule:<user>) is resumed, not the one changed last.
  const other = (await call('POST', '/api/alerts/rules', { cookie: R.cookie, body: { name: 'Made up: another brief rule', config: { kinds: ['brief'], anyOfKinds: true } } })).body.id as string;
  await at(clock + MIN); await call('PUT', `/api/alerts/rules/${R.ruleId}`, { cookie: R.cookie, body: { enabled: false } });
  await at(clock + MIN); await call('PUT', `/api/alerts/rules/${other}`, { cookie: R.cookie, body: { enabled: false } });
  await at(clock + MIN);
  const given = await call('POST', '/api/today/rule', { cookie: R.cookie });
  const en0 = Object.fromEntries(rulesOf().map((r: any) => [r.name, r.enabled]));
  ok(CH.kvGet(`today:rule:${R.id}`, null)?.ruleId === R.ruleId && given.status === 200 && same(given.body, { ruleId: R.ruleId, made: false, resumed: true })
    && same(en0, { 'Daily brief': 1, 'Made up: another brief rule': 0 }),
    'two paused rules deliver the brief, "Daily brief" paused first: the rule it was given is resumed, not the one changed last', { given: given.body, en0 });
  await call('DELETE', `/api/alerts/rules/${other}`, { cookie: R.cookie });
  // The rule it was given deleted, and three others that deliver the brief all paused (the second one
  // last): the one changed last is resumed, neither the first made nor the last.
  await call('DELETE', `/api/alerts/rules/${R.ruleId}`, { cookie: R.cookie });
  const mk = async (name: string) => (await call('POST', '/api/alerts/rules', { cookie: R.cookie, body: { name, config: { kinds: ['brief'], anyOfKinds: true, minImportance: 1 } } })).body.id as string;
  const ids = [await mk('Made up: brief one'), await mk('Made up: brief two'), await mk('Made up: brief three')];
  for (const i of [0, 2, 1]) { await at(clock + MIN); await call('PUT', `/api/alerts/rules/${ids[i]}`, { cookie: R.cookie, body: { enabled: false } }); }
  await at(clock + MIN);
  const last = await call('POST', '/api/today/rule', { cookie: R.cookie });
  const en = Object.fromEntries(rulesOf().map((r: any) => [r.name, r.enabled]));
  ok(last.status === 200 && same(last.body, { ruleId: ids[1], made: false, resumed: true }) && same(en, { 'Made up: brief one': 0, 'Made up: brief two': 1, 'Made up: brief three': 0 }),
    'with the rule it was given gone, of three paused rules that deliver the brief the one changed last is resumed; the others stay paused', { last: last.body, en });
  for (const id of ids) await call('DELETE', `/api/alerts/rules/${id}`, { cookie: R.cookie });
  const remade = await call('POST', '/api/today/rule', { cookie: R.cookie }), after = await call('POST', '/api/today/rule', { cookie: R.cookie });
  ok(remade.status === 201 && remade.body.made === true && after.status === 200 && same(after.body, { ruleId: remade.body.ruleId, made: false }) && rulesOf().length === 1 && rulesOf()[0].name === 'Daily brief',
    'with none left, "Daily brief" is made again (201), once', { remade: remade.body, after: after.body, rules: rulesOf() });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n13b. A reader who never opens TODAY or Alerts: the job alone gives the rule, the settings and the brief');
await world();
{
  const N13 = await reader('n13b'); // signed up, and no other request
  const rulesOf = () => DB.all("SELECT id, name, enabled FROM alert_rules WHERE user_id = ? AND config LIKE '%\"brief\"%'", N13.id);
  const rowOf = () => DB.get('SELECT time, zone, brief_on, schedule_from FROM today_readers WHERE user_id = ?', N13.id);
  const before = { rules: rulesOf().length, row: rowOf() ?? null };
  const first = await nextRun(); const rules = rulesOf(); const row = rowOf();
  ok(before.rules === 0 && before.row === null && first.lastRunAt === '2027-03-26T12:00:48.000Z' && rules.length === 1 && rules[0].name === 'Daily brief' && rules[0].enabled === 1
    && CH.kvGet(`today:rule:${N13.id}`, null)?.ruleId === rules[0].id && same(row, { time: '07:00', zone: null, brief_on: 1, schedule_from: first.lastRunAt }),
    'before the job runs there is no rule and no settings; its first run gives the rule "Daily brief" and the default settings, due nothing before that run', { before, rules, row });
  await runTo(Z('2027-03-27T07:10'));
  const b = briefOf(N13, '2027-03-27');
  ok(b.row?.queued_at === '2027-03-27T07:00:03.000Z' && b.row.zone === 'UTC' && onTime(b) && b.events === 1 && sentRows(N13).length === 1 && !!b.body?.head[0]?.startsWith('Times in UTC. '),
    'the brief goes at 07:00 UTC on 27 Mar, the first after the reader signed up, into the inbox, with no request from the reader', { row: b.row, events: b.events, head: b.body?.head });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n13c. A rule set above importance 5 delivers no brief, and TODAY says which rules get none');
await world();
{
  const stateOf = async (u: Reader) => (await page(u)).body.brief;
  const pick = (r: any) => ({ id: r.id, enabled: r.enabled, minImportance: r.minImportance, delivers: r.delivers });
  // L: the only rule that hears briefs asks for 6 or more.
  const L = await briefReader('l13c', 'Europe/London', '07:00');
  const raised = await call('PUT', `/api/alerts/rules/${L.ruleId}`, { cookie: L.cookie, body: { config: { kinds: ['brief'], anyOfKinds: true, minImportance: 6, browser: true } } });
  // P: "Daily brief" paused and a rule at 6.
  const P = await briefReader('p13c', 'Europe/London', '07:00');
  await call('PUT', `/api/alerts/rules/${P.ruleId}`, { cookie: P.cookie, body: { enabled: false } });
  const p6 = (await call('POST', '/api/alerts/rules', { cookie: P.cookie, body: { name: 'Made up: only the big ones', config: { kinds: ['brief'], anyOfKinds: true, minImportance: 6 } } })).body.id;
  // O: "Daily brief" on and a rule at 8.
  const O = await briefReader('o13c', 'Europe/London', '07:00');
  const o8 = (await call('POST', '/api/alerts/rules', { cookie: O.cookie, body: { name: 'Made up: urgent only', config: { kinds: ['brief'], anyOfKinds: true, minImportance: 8 } } })).body.id;
  await runTo(Z('2027-03-27T07:10'));
  const [l, p, o] = [await stateOf(L), await stateOf(P), await stateOf(O)];
  const lSettings = (await call('GET', '/api/today/settings', { cookie: L.cookie })).body;
  ok(raised.status === 200 && l.on === false && same(l.rules.map(pick), [{ id: L.ruleId, enabled: true, minImportance: 6, delivers: false }]) && !l.nextAt && lSettings.on === false,
    'a reader whose only brief rule asks for 6 or more: the brief is off, the rule listed with minImportance 6 and delivers false', { l, lSettings });
  ok(!briefOf(L, '2027-03-27').row && DB.get('SELECT brief_on FROM today_readers WHERE user_id = ?', L.id).brief_on === 0 && !!briefOf(O, '2027-03-27').row,
    'at its due time no brief is queued or kept for that reader (brief_on 0), while another reader’s goes', sentRows(L));
  ok(p.on === false && same(p.rules.map(pick), [{ id: P.ruleId, enabled: false, minImportance: 1, delivers: true }, { id: p6, enabled: true, minImportance: 6, delivers: false }]) && !briefOf(P, '2027-03-27').row,
    '"Daily brief" paused and a rule at 6: off; the paused rule would deliver it, the other would not', p.rules.map(pick));
  ok(o.on === true && same(o.rules.map(pick), [{ id: O.ruleId, enabled: true, minImportance: 1, delivers: true }, { id: o8, enabled: true, minImportance: 8, delivers: false }]) && onTime(briefOf(O, '2027-03-27')),
    '"Daily brief" on and a rule at 8: on, the brief goes on time, and the rule at 8 is listed as getting none', o.rules.map(pick));
  // Lowered to the editor's default (no minimum set, so 5): it delivers again, from then on.
  const lowered = await call('PUT', `/api/alerts/rules/${L.ruleId}`, { cookie: L.cookie, body: { config: { kinds: ['brief'], anyOfKinds: true, browser: true } } });
  await runTo(Z('2027-03-28T06:10'));
  const back = await stateOf(L);
  ok(lowered.status === 200 && back.on === true && same(back.rules.map(pick), [{ id: L.ruleId, enabled: true, minImportance: 5, delivers: true }]) && onTime(briefOf(L, '2027-03-28')) && !briefOf(L, '2027-03-27').row,
    'lowered to 5, the brief is on again from then: 28 Mar’s goes on time, 27 Mar’s is never sent', { back: back.rules.map(pick), rows: sentRows(L) });
  // Asked by hand (TODAY shows no button then): with only a rule above 5, POST /api/today/rule makes a
  // "Daily brief" that delivers it, rather than answering with the rule that gets none.
  const H = await briefReader('h13c', 'Europe/London', '07:00');
  await call('PUT', `/api/alerts/rules/${H.ruleId}`, { cookie: H.cookie, body: { config: { kinds: ['brief'], anyOfKinds: true, minImportance: 6 } } });
  const asked = await call('POST', '/api/today/rule', { cookie: H.cookie }); const h = await stateOf(H);
  const again = await call('POST', '/api/today/rule', { cookie: H.cookie });
  ok(asked.status === 201 && asked.body.made === true && h.on === true
    && same(h.rules.map(pick), [{ id: H.ruleId, enabled: true, minImportance: 6, delivers: false }, { id: asked.body.ruleId, enabled: true, minImportance: 1, delivers: true }])
    && again.status === 200 && same(again.body, { ruleId: asked.body.ruleId, made: false }),
    'with only a rule above 5, POST /api/today/rule makes a rule that delivers the brief (201) and the brief is on; asked again, it answers with that rule', { asked: asked.body, again: again.body, rules: h.rules.map(pick) });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n14. Through the outbox, within its limits');
await world();
{
  const ntfy = (topic: string) => ({ url: `https://ntfy.sh/${topic}`, format: 'ntfy' });
  const destKv = (url: string) => `alerts:dest:${AL._test.destKey(url)}`;
  const rule = (u: Reader, name: string, kinds: string[], hook: { url: string; format: string }) => call('POST', '/api/alerts/rules', { cookie: u.cookie, body: { name, config: { kinds, anyOfKinds: true, minImportance: 1, webhook: hook } } });
  const R1 = await briefReader('r1', 'Europe/London', '07:00', ntfy('made-up-budget'));
  const R2a = await briefReader('r2a', 'Europe/London', '07:00', ntfy('made-up-ratelimit')), R2b = await briefReader('r2b', 'Europe/London', '07:01', ntfy('made-up-ratelimit'));
  const R3 = await briefReader('r3', 'Europe/London', '07:00', ntfy('made-up-500'));
  const R4 = await briefReader('r4', 'Europe/London', '07:00', ntfy('made-up-two'));
  const R5 = await briefReader('r5', 'Europe/London', '07:00', { url: 'https://hooks.slack.com/services/made-up/r5', format: 'slack' });
  await rule(R5, 'Brief to Discord', ['brief'], { url: 'https://discord.com/api/webhooks/0/made-up-r5', format: 'discord' });
  await rule(R5, 'Brief as JSON', ['brief'], { url: 'https://example.org/made-up-hook/r5', format: 'json' });
  await rule(R5, 'Brief to the phone', ['brief'], ntfy('made-up-formats'));
  const R6 = await briefReader('r6', 'Europe/London', '07:00'); await rule(R6, 'Briefs and floods', ['brief', 'hazard'], ntfy('made-up-shared'));
  const R7 = await briefReader('r7', 'Europe/London', '07:00'); await rule(R7, 'Briefs and outbreaks', ['brief', 'outbreak'], ntfy('made-up-digest'));
  const R8 = await briefReader('r8', 'Europe/London', '07:00', ntfy('made-up-lone'));
  // A long brief for R5: ten long lines on its lists; ten in The world (everyone's).
  const mine = ['country:ITA', 'country:ESP', 'country:GRC', 'country:PRT', 'country:IRL'], others = ['country:BRA', 'country:IND', 'country:ZAF', 'country:MEX', 'country:IDN'];
  watch(R5, mine);
  for (let j = 0; j < 30; j++) made({ kind: ['news', 'election', 'conflict', 'tariff', 'igo', 'leader'][j % 6], ids: [j < 15 ? mine[j % 5] : others[j % 5]], imp: 6, title: LONG(j), when: Z('2027-03-26T13:00') + j * MIN });
  const flood = made({ kind: 'hazard', ids: ['country:PAK'], imp: 8, source: 'gdacs', title: 'Red flood alert', when: Z('2027-03-27T06:50') });
  for (let i = 0; i < 11; i++) made({ kind: 'outbreak', ids: ['country:COD'], imp: 4, source: 'who-don', title: `outbreak notice ${i}`, when: Z('2027-03-27T06:40') + i * MIN });
  // Budgets: R1's destination sent 250 messages at 07:30 the day before; R4's at 06:30 on the day; R7's 249.
  CH.kvSet(destKv('https://ntfy.sh/made-up-budget'), { sent: Array(250).fill(Z('2027-03-26T07:30')) });
  CH.kvSet(destKv('https://ntfy.sh/made-up-two'), { sent: Array(250).fill(Z('2027-03-27T06:30')) });
  CH.kvSet(destKv('https://ntfy.sh/made-up-digest'), { sent: Array(249).fill(Z('2027-03-27T06:00')) });
  let failedOnce = false;
  answer = (p) => {
    if (p.body?.topic === 'made-up-500' && !failedOnce) { failedOnce = true; return new Response('{"error":"Made up: internal error"}', { status: 500, statusText: 'Internal Server Error' }); }
    if (p.body?.topic === 'made-up-ratelimit') return new Response('{}', { status: 200, headers: { RateLimit: '"messages";r=0;t=3600' } });
    return ok200();
  };
  await runTo(Z('2027-03-27T07:00:30'));
  DB.run('DELETE FROM alert_bodies WHERE change_key = ?', briefKey(R8, '2027-03-27')); // R8's brief has no body: an ordinary line, alone in its message
  const queued = [R1, R2a, R3, R4, R5, R6, R7, R8].every((u) => briefOf(u, '2027-03-27').row?.queued_at === '2027-03-27T07:00:03.000Z');
  const flushAt = async (t: number) => { await runTo(t); await AL.flushOutbox(clock); };
  await flushAt(Z('2027-03-27T07:00:35'));
  const outRow = (u: Reader, date: string, url: string) => DB.get('SELECT * FROM alert_outbox WHERE user_id = ? AND change_key = ? AND dest = ?', u.id, briefKey(u, date), AL._test.destKey(url));
  ok(queued && ntfyTo('made-up-budget').length === 0 && outRow(R1, '2027-03-27', 'https://ntfy.sh/made-up-budget')?.next_attempt_at === '2027-03-27T07:30:00.000Z',
    '250 messages sent in the last 24 hours: the brief waits until the time the budget frees (07:30Z), and no request is made', outRow(R1, '2027-03-27', 'https://ntfy.sh/made-up-budget'));
  // Formats.
  const slack = posts.find((p) => p.url === 'https://hooks.slack.com/services/made-up/r5'), discord = posts.find((p) => p.url === 'https://discord.com/api/webhooks/0/made-up-r5');
  const json = posts.find((p) => p.url === 'https://example.org/made-up-hook/r5'), phone = ntfyTo('made-up-formats')[0];
  const body5 = briefOf(R5, '2027-03-27').body; const all5 = body5?.sections.flatMap((s: any) => s.lines) ?? [];
  const dText: string = typeof discord?.body?.content === 'string' ? discord.body.content : '', sText: string = typeof slack?.body?.text === 'string' ? slack.body.text : '';
  ok(!!body5 && !!dText && dText.length <= 1900 && dText.split('\n').filter((l: string) => l.startsWith('• ')).every((l: string) => / — [^,]+, [^ ]/.test(l)) && dText.startsWith(`${body5.title} · Global Intelligence Terminal`),
    'Discord: at most 1,900 characters, every line keeping its source and time', discord && { length: dText.length, body: dText ? undefined : discord.body });
  const sLines = sText.split('\n');
  ok(!!sText && all5.length >= 20 && all5.every((l: any) => sLines.includes(slackLine(l, l.url && !l.url.startsWith('/') ? l.url : undefined))),
    'Slack: every line, with its source, time and link, in Slack’s form: escaped, the link as <url|text>', slack && { lines: all5.length, missing: all5.filter((l: any) => !sLines.includes(slackLine(l, l.url && !l.url.startsWith('/') ? l.url : undefined))).slice(0, 2).map((l: any) => slackLine(l, l.url)), body: sText ? undefined : slack.body });
  process.env.TERMINAL_PUBLIC_URL = 'https://terminal.example.org';
  const sOpen = briefOf(R5, '2027-03-27').change ? slackText(AL.webhookRequest('slack', 'https://hooks.slack.com/services/made-up/r5', { items: [briefOf(R5, '2027-03-27').change], more: 0 }, 'Daily brief').body) : '';
  delete process.env.TERMINAL_PUBLIC_URL;
  ok(sOpen.split('\n').at(-1) === '<https://terminal.example.org/today?brief=2027-03-27|Open this brief in the terminal>', 'Slack, with a public address: the brief’s own address as <…|Open this brief in the terminal>', sOpen.split('\n').slice(-2));
  const jl = json?.body?.brief?.sections?.flatMap((s: any) => s.lines) ?? [];
  ok(!!json && json.body?.rule === 'Brief as JSON' && jl.length && jl.length === all5.length && jl.every((l: any) => l.source && l.sourceId && l.at && /^https:\/\//.test(l.url) && l.recordedAt) && json.body.brief.open === undefined,
    'JSON: brief.sections[].lines[] with source, sourceId, at, recordedAt and link (no terminal link without a public address)', jl.slice(0, 2));
  ok(typeof phone?.body?.message === 'string' && Buffer.byteLength(phone.body.message) <= 4000, 'ntfy: at most 4,000 bytes', phone && (typeof phone.body?.message === 'string' ? Buffer.byteLength(phone.body.message) : phone.body));
  // A brief sharing a message with another alert, a brief in an over-limit digest, and a brief with no body: ordinary lines, no relative link.
  const shared = ntfyTo('made-up-shared'), dig = ntfyTo('made-up-digest'), lone = ntfyTo('made-up-lone');
  const t6 = briefOf(R6, '2027-03-27').change?.title, t7 = briefOf(R7, '2027-03-27').change?.title;
  ok(shared.length === 1 && shared[0].body.title === 'Briefs and floods (2 alerts)' && shared[0].body.message.split('\n').includes(`🗞 [5/10] ${t6}`) && shared[0].body.message.includes(CH.getChange(flood).title),
    'a brief sharing a message with another alert is one ordinary line: its title', shared.map((p) => p.body));
  ok(dig.length === 1 && dig[0].body.message.startsWith('12 alerts since') && dig[0].body.message.split('\n').includes(`🗞 [5/10] ${t7}`), 'a brief in an over-limit digest is an ordinary line too', dig.map((p) => p.body?.message));
  ok(lone.length === 1 && lone[0].body.title === 'Daily brief' && lone[0].body.message === `🗞 [5/10] ${briefOf(R8, '2027-03-27').change?.title}`, 'a brief with no stored body goes as an ordinary alert', lone.map((p) => p.body));
  ok([...shared, ...dig, ...lone].every((p) => !p.text.includes('/today?brief=') && p.body.click === undefined), 'without TERMINAL_PUBLIC_URL none of them prints "/today?brief=" or gives ntfy a relative click', [...shared, ...dig, ...lone].map((p) => p.body?.click));
  // RateLimit: the answer to R2a's brief says nothing is left for an hour; R2b's (07:01) waits for it.
  const rl = () => ntfyTo('made-up-ratelimit'), five = () => ntfyTo('made-up-500');
  await flushAt(Z('2027-03-27T07:01:05'));
  ok(rl().length === 1 && rl()[0].body.title === briefOf(R2a, '2027-03-27').change?.title && outRow(R2b, '2027-03-27', 'https://ntfy.sh/made-up-ratelimit')?.next_attempt_at === '2027-03-27T08:00:35.000Z',
    'RateLimit: "messages";r=0;t=3600 defers the next brief to that destination by the hour it gives', { posts: rl().length, row: outRow(R2b, '2027-03-27', 'https://ntfy.sh/made-up-ratelimit') });
  ok(five().length === 1 && five()[0].at === Z('2027-03-27T07:00:35'), 'HTTP 500: nothing more half a minute later', five().map((p) => iso(p.at)));
  await flushAt(Z('2027-03-27T07:01:35'));
  const r3 = outRow(R3, '2027-03-27', 'https://ntfy.sh/made-up-500');
  ok(five().length === 2 && five()[1].at === Z('2027-03-27T07:01:35') && r3.sent_at === '2027-03-27T07:01:35.000Z' && r3.attempts === 2, 'HTTP 500: the brief is tried again a minute later, and sent', five().map((p) => iso(p.at)));
  await flushAt(Z('2027-03-27T07:30'));
  const budget = ntfyTo('made-up-budget');
  ok(budget.length === 1 && budget[0].at === Z('2027-03-27T07:30') && budget[0].body.title === briefOf(R1, '2027-03-27').change?.title && !budget[0].body.message.includes('earlier brief'), 'after the budget frees, one request carries the brief alone', budget.map((p) => p.body?.title));
  await flushAt(Z('2027-03-27T08:00:40'));
  ok(rl().length === 2 && rl()[1].body.title === briefOf(R2b, '2027-03-27').change?.title, 'the deferred brief goes after that hour', rl().map((p) => iso(p.at)));
  // Two briefs waiting together (R4's budget frees at 06:30 on 28 Mar), with a public address this time.
  await runTo(Z('2027-03-28T06:29'));
  DB.run('DELETE FROM alert_bodies WHERE change_key = ?', briefKey(R8, '2027-03-28'));
  process.env.TERMINAL_PUBLIC_URL = 'https://terminal.example.org';
  await flushAt(Z('2027-03-28T06:30'));
  delete process.env.TERMINAL_PUBLIC_URL;
  const two = ntfyTo('made-up-two'), lone2 = ntfyTo('made-up-lone')[1];
  ok(two.length === 1 && two[0].at === Z('2027-03-28T06:30') && two[0].body.title === briefOf(R4, '2027-03-28').change?.title && two[0].body.message.split('\n').includes('+1 earlier brief in the inbox')
    && two[0].body.click === 'https://terminal.example.org/today?brief=2027-03-28' && !!outRow(R4, '2027-03-27', 'https://ntfy.sh/made-up-two')?.sent_at,
    'two briefs waiting together: one message, the newest with "+1 earlier brief in the inbox"; a tap opens it on the terminal', two.map((p) => ({ title: p.body?.title, click: p.body?.click })));
  ok(lone2?.body.click === 'https://terminal.example.org/alerts' && lone2.body.message === `🗞 [5/10] ${briefOf(R8, '2027-03-28').change?.title} — https://terminal.example.org/today?brief=2027-03-28`,
    'with a public address, an ordinary brief line links to the terminal', lone2?.body);
  // The fitting, on a made-up brief at its longest: every head line (late, dates not sent, an edition),
  // five sections of twelve 320-character lines with long links under long group names, long notes, and
  // the five sources with the longest names in the source list. Each format keeps a line per section,
  // each with its source and time, and never needs the last resort (an end cut with "…").
  {
    const long = (s: string, n: number) => `${s} ${'y'.repeat(n)}`.slice(0, n);
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shortName = (s: any) => String(s.name).split(/ \(|: /)[0];
    const five = [...C.SOURCES].sort((a: any, b: any) => shortName(b).length - shortName(a).length || (a.id < b.id ? -1 : 1)).slice(0, 5);
    const TITLES = ['Due today and tomorrow', 'On your lists', 'The world', 'Markets', 'Data warnings'];
    const big = {
      title: 'Daily brief, Sat 27 Mar 2027: 60 lines',
      head: ['Times in America/Argentina/ComodRivadavia. Changes since Fri 26 Mar 07:00.',
        'Sent late: due Sat 27 Mar 07:00, sent Sun 28 Mar 00:10. The terminal was not running from 26 Mar 20:00 to 27 Mar 23:59 UTC. It then waited for Made up: a job with a long label to catch up after the time off from 00:00 UTC.',
        'The briefs due on 1, 2, 3, 4, 5, 6 and 7 Mar 2026, and on 300 more days, were not sent; this one covers everything since Fri 28 Feb 2026 07:00.',
        `Gulf and Middle East edition: ${long('Made up: about the edition', 150)}`],
      sections: TITLES.map((title, i) => ({ title, more: 3, lines: Array.from({ length: 12 }, (_, j) => ({
        text: long(`Made up: line ${i}.${j}`, 320), source: shortName(five[i]), sourceId: five[i].id, at: '2027-03-27T06:00:00Z', when: 'Sat 06:00', recordedAt: '2027-03-27T06:01:00Z',
        url: `https://example.org/made-up/${i}/${j}/${'z'.repeat(150)}`, group: long(`Made up: a long group name ${i}.${j % 3}`, 70) })) })),
      notes: [long('Made up: tracked here only since after the period began', 220), long('Made up: not read yet', 200), long('Made up: a section’s note', 90), long('Made up: the change feed keeps 120 days', 100)],
      sources: five.map((s: any) => ({ id: s.id, name: s.name, ...(s.publisher ? { publisher: s.publisher } : {}), ...(s.license ? { license: s.license } : {}) })),
      open: '/today?brief=2027-03-27',
    };
    DB.run('INSERT INTO alert_bodies (change_key, owner, body, created_at) VALUES (?,?,?,?)', 'made-up:longest', R5.id, JSON.stringify(big), iso(clock));
    const item = { key: 'made-up:longest', kind: 'brief', entityIds: [], title: big.title, sourceId: 'terminal-brief', quality: 'live', importance: 5, at: iso(clock), createdAt: iso(clock) };
    const msgOf = (fmt: string, url: string) => { const b = JSON.parse(AL.webhookRequest(fmt, url, { items: [item], more: 0 }, 'Daily brief').body); return String(b.message ?? b.content); };
    const nt = msgOf('ntfy', 'https://ntfy.sh/made-up-longest'), dc = msgOf('discord', 'https://discord.com/api/webhooks/0/made-up-longest');
    // Under each section's title, a whole line of that section ending with its source and time (and maybe its link).
    const whole = (msg: string) => { const ls = msg.split('\n'); return TITLES.every((t, i) => { const k = ls.indexOf(t); return k >= 0 && ls.slice(k + 1).some((l) => l.startsWith(`• Made up: line ${i}.`) && new RegExp(` — ${esc(shortName(five[i]))}, Sat 06:00( https://\\S+)?$`).test(l)); }); };
    const foot0 = five[0].publisher || five[0].license ? `Sources: ${five[0].name} (` : `Sources: ${five[0].name}`;
    ok(Buffer.byteLength(nt) <= 4000 && whole(nt) && nt.split('\n').at(-1)!.startsWith(foot0), 'the longest brief: ntfy keeps a line per section with its source and time, and the foot with publishers and licences', { bytes: Buffer.byteLength(nt), tail: nt.split('\n').slice(-2) });
    ok(dc.length <= 1900 && whole(dc) && dc.split('\n').at(-1) === '+14 more' && !dc.includes('Sources: ') && !dc.includes('Made up: not read yet'),
      'Discord keeps a line per section with its source and time too: the foot and the notes go before any end cut', { length: dc.length, tail: dc.split('\n').slice(-3) });
  }
  ok(requestsInRuns.length === 0, 'no request is made by a run of the brief’s job: every post came from the outbox', requestsInRuns);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n14b. A line that links to one of the terminal’s own pages: absolute with a public address, else sent without a link; a title’s @everyone pings no one');
await world();
{
  const R14 = await briefReader('r14b', 'Europe/London', '07:00');
  // A notice of the terminal's own (no link of its own: it leads to the Data page) and a story with its link.
  made({ kind: 'source', ids: [], imp: 6, source: 'terminal-audit', url: null, title: 'a source stopped', key: 'source:overdue:made-up-job:2027-03-27T06:30:00.000Z', when: Z('2027-03-27T06:30') });
  const story = made({ kind: 'conflict', ids: ['country:SDN'], imp: 7, title: 'a story', when: Z('2027-03-27T06:40') });
  // A source's own words that Discord would read as mentions of the whole channel.
  const ping = made({ kind: 'conflict', ids: ['country:SDN'], imp: 7, title: 'a call to @everyone and @here', when: Z('2027-03-27T06:45') });
  // And the words Slack would read as a call to the whole channel, with an "&".
  made({ kind: 'conflict', ids: ['country:SDN'], imp: 7, title: 'a call to <!channel> & <!here>', when: Z('2027-03-27T06:50') });
  await runTo(Z('2027-03-27T07:00:30'));
  const b = briefOf(R14, '2027-03-27');
  const notice = linesIn(b.body, 'Data warnings').find((l: any) => l.text === 'Made up: a source stopped');
  ok(notice?.url === '/data' && b.body?.open === '/today?brief=2027-03-27', 'the stored brief keeps the notice’s link to the Data page, relative', { notice, open: b.body?.open });
  const send = (fmt: string, url: string) => (b.change ? JSON.parse(AL.webhookRequest(fmt, url, { items: [b.change], more: 0 }, 'Daily brief').body) : {});
  const texts = () => ({ ntfy: String(send('ntfy', 'https://ntfy.sh/made-up-links').message), slack: String(send('slack', 'https://hooks.slack.com/services/made-up/links').text),
    discord: String(send('discord', 'https://discord.com/api/webhooks/0/made-up-links').content) });
  const jsonLines = () => (send('json', 'https://example.org/made-up-hook/links').brief?.sections ?? []).flatMap((s: any) => s.lines);
  // ntfy and Discord: "• text — source, when link"; Slack: its own form (slackLine), the link as <url|text>.
  const lineOf = (fmt: string, text: string) => text.split('\n').find((l) => l.startsWith(fmt === 'slack' ? '• ' : '• Made up: a source stopped — ') && l.includes('Made up: a source stopped'));
  const plain = (fmt: string, url?: string) => (!notice ? '-' : fmt === 'slack' ? slackLine(notice, url) : `• ${notice.text} — ${notice.source}, ${notice.when}${url ? ` ${url}` : ''}`);
  const storyOf = linesIn(b.body, 'The world').find((l: any) => l.text === 'Made up: a story');
  const storyLine = (fmt: string, text: string) => !!storyOf && text.split('\n').includes(fmt === 'slack' ? slackLine(storyOf, CH.getChange(story).url) : `• ${storyOf.text} — ${storyOf.source}, ${storyOf.when} ${CH.getChange(story).url}`);
  const without = texts(), jsonWithout = jsonLines(); slackTexts.push(without.slack);
  ok(Object.entries(without).every(([fmt, x]) => lineOf(fmt, x) === plain(fmt) && storyLine(fmt, x) && x.split('\n').every((l) => !/ \/\S*$/.test(l))),
    'without TERMINAL_PUBLIC_URL, ntfy, Slack and Discord print the notice with its source and time and no link, the story with its own; no line ends with a relative path', { plain: plain('ntfy'), lines: Object.entries(without).map(([fmt, x]) => lineOf(fmt, x)) });
  ok(jsonWithout.length >= 2 && jsonWithout.every((l: any) => !String(l.url ?? '').startsWith('/')) && jsonWithout.some((l: any) => l.text === 'Made up: a source stopped' && l.url === undefined && l.recordedAt),
    'JSON: the notice has no link, and no line has a relative one', jsonWithout.map((l: any) => [l.text, l.url]));
  process.env.TERMINAL_PUBLIC_URL = 'https://terminal.example.org';
  const withUrl = texts(), jsonWith = jsonLines(); slackTexts.push(withUrl.slack);
  delete process.env.TERMINAL_PUBLIC_URL;
  ok(Object.entries(withUrl).every(([fmt, x]) => lineOf(fmt, x) === plain(fmt, 'https://terminal.example.org/data') && storyLine(fmt, x)) && jsonWith.some((l: any) => l.text === 'Made up: a source stopped' && l.url === 'https://terminal.example.org/data'),
    'with a public address, every format links the notice to the terminal’s Data page (Slack: • <https://terminal.example.org/data|Made up: a source stopped> — …)', { lines: Object.entries(withUrl).map(([fmt, x]) => lineOf(fmt, x)), json: jsonWith.map((l: any) => [l.text, l.url]) });
  // Slack reads "<!channel>" and "<!here>" as calls to the whole channel: in Slack the line is escaped; in
  // Discord (where they are no mentions, and allowed_mentions pings no one) it is as written.
  const callOf = linesIn(b.body, 'The world').find((l: any) => l.text === 'Made up: a call to <!channel> & <!here>');
  const sCall = callOf && `• <${callOf.url}|Made up: a call to &lt;!channel&gt; &amp; &lt;!here&gt;> — ${sEsc(callOf.source)}, ${callOf.when}`;
  const dCall = callOf && `• Made up: a call to <!channel> & <!here> — ${callOf.source}, ${callOf.when} ${callOf.url}`;
  ok(!!callOf && without.slack.split('\n').includes(sCall) && without.discord.split('\n').includes(dCall) && !without.slack.includes('<!'),
    'a brief line "Made up: a call to <!channel> & <!here>": escaped in Slack (it calls no one), as written in Discord', { slack: without.slack.split('\n').find((l) => l.includes('a call to')), discord: without.discord.split('\n').find((l) => l.includes('a call to <')) });
  // Discord pings the whole channel for "@everyone" or "@here" in a message unless allowed_mentions says otherwise.
  const dBrief = send('discord', 'https://discord.com/api/webhooks/0/made-up-pings');
  ok(JSON.stringify(dBrief.allowed_mentions) === '{"parse":[]}' && String(dBrief.content).split('\n').some((l) => l.startsWith('• Made up: a call to @everyone and @here — ')),
    'Discord: a brief line with @everyone or @here is shown as written and pings no one (allowed_mentions with no types)', { allowed_mentions: dBrief.allowed_mentions });
  const pinged = CH.getChange(ping);
  const dAlert = pinged ? JSON.parse(AL.webhookRequest('discord', 'https://discord.com/api/webhooks/0/made-up-pings', { items: [pinged], more: 0 }, 'Made-up rule').body) : {};
  ok(JSON.stringify(dAlert.allowed_mentions) === '{"parse":[]}' && String(dAlert.content).includes('Made up: a call to @everyone and @here'),
    'Discord: an ordinary alert with @everyone or @here in its title pings no one either', { allowed_mentions: dAlert.allowed_mentions });
  // "Send test" on the Alerts page, to Slack, for a rule whose name has Slack's controls in it.
  const test = await call('POST', '/api/alerts/rules/test-webhook', { cookie: R14.cookie, body: { url: 'https://hooks.slack.com/services/made-up/send-test', format: 'slack', name: 'Made up <!here> & co' } });
  const tests = posts.filter((x) => x.url === 'https://hooks.slack.com/services/made-up/send-test');
  ok(test.status === 200 && test.body.ok === true && tests.length === 1
    && tests[0].text === '{"text":"Made up &lt;!here&gt; &amp; co · Global Intelligence Terminal\\n📡 [5/10] Test message from the Global Intelligence Terminal"}',
  '"Send test" to Slack for the rule "Made up <!here> & co" posts exactly {"text":"Made up &lt;!here&gt; &amp; co · Global Intelligence Terminal\\n📡 [5/10] Test message …"}', { status: test.status, body: test.body, posted: tests.map((x) => x.text) });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n5a. Time off in a brief: first in Data warnings, outside the cap, and kept through Discord’s fitting');
await world();
{
  const R = await briefReader('r5a', 'Europe/London', '07:00', { url: 'https://discord.com/api/webhooks/0/made-up-time-off', format: 'discord' });
  // Five made-up daily sources that fail once with long errors (the scheduler keeps 300 characters of
  // each) and then do not run again (so none is running when the brief is built, and none is overdue),
  // and three long stories in The world, so the brief is well over Discord's 1,900 characters.
  const failing = [1, 2, 3, 4, 5].map((k) => ({ id: `made-up-failing-${k}`, label: `Made up: failing feed ${k}` }));
  for (const f of failing) SC.registerJob({ id: f.id, label: f.label, group: 'world', everyMs: DAY, firstDelayMs: 1000, sourceIds: [],
    run: async () => { throw new Error(`Made up: the source answered 503 ${'x'.repeat(300)}`); } });
  SC._test.only(['today-digest', 'alert-delivery', ...failing.map((f) => f.id)]);
  for (let i = 0; i < 30 && !failing.every((f) => SC.jobStatus(f.id).lastRunAt); i++) await at(clock + 1000); // heavy starts are 3 s apart
  SC._test.only(['today-digest', 'alert-delivery']);
  for (let j = 0; j < 3; j++) made({ kind: 'news', ids: [['country:BRA', 'country:IND', 'country:ZAF'][j]], imp: 7, title: LONG(j), when: Z('2027-03-26T13:00') + j * MIN });
  await runTo(Z('2027-03-26T20:00'));
  await at(Z('2027-03-26T21:00'), SC._test.mono() + MIN); // the computer slept for an hour
  await runTo(Z('2027-03-27T07:00:30'));
  await AL.flushOutbox(clock);
  const g = SC.gaps()[0]; const gapKey = `gap:${g?.from}`;
  const gapStart = 'The computer was asleep from 26 Mar 20:00 to 21:00 UTC';
  const p = (await page(R, 'period=24h')).body;
  const gapLine = linesOf(sec(p, 'data')).find((l: any) => l.key === gapKey);
  ok(g?.kind === 'asleep' && g.from === '2027-03-26T20:00:00.000Z' && g.to === '2027-03-26T21:00:00.000Z' && failing.every((f) => SC.jobStatus(f.id).state === 'failed' && SC.jobStatus(f.id).lastError?.length === 300) && gapLine?.text.startsWith(gapStart),
    'the setting: one time off in the period (26 Mar 20:00 to 21:00 UTC) and five made-up sources failing', { gap: g, states: failing.map((f) => SC.jobStatus(f.id).state), gapLine: gapLine?.text });
  ok(same(keysOf(p, 'data'), [gapKey, ...failing.map((f) => `job:${f.id}`)]) && sec(p, 'data').more === 0 && sec(p, 'data').total === 6 && sec(p, 'data').shown === 6,
    'the page (8 lines): the time off first, then all five failing sources', { keys: keysOf(p, 'data'), more: sec(p, 'data').more, total: sec(p, 'data').total, shown: sec(p, 'data').shown });
  const b = briefOf(R, '2027-03-27'); const dw = b.body?.sections.find((s: any) => s.title === 'Data warnings');
  const texts: string[] = (dw?.lines ?? []).map((l: any) => l.text);
  ok(texts.length === 5 && texts[0] === gapLine?.text && texts.slice(1).every((t, i) => t.startsWith(`${failing[i].label}: failed — Made up: the source answered 503 `)) && dw.more === 1,
    'the brief (4 lines under the cap): the time off, then four failing sources, and "+1 more"', { texts: texts.map((t) => t.slice(0, 60)), more: dw?.more });
  const dPost = posts.find((x) => x.url === 'https://discord.com/api/webhooks/0/made-up-time-off');
  const dc: string = typeof dPost?.body?.content === 'string' ? dPost.body.content : '';
  const dl = dc.split('\n'); const from = dl.indexOf('Data warnings'); const end = dl.indexOf('', from);
  const part = from < 0 ? [] : dl.slice(from + 1, end < 0 ? undefined : end);
  const kept = part.filter((l) => l.startsWith('• Made up: failing feed ')).length;
  ok(!!dc && dc.length <= 1900 && kept < 4 && part.includes(`+${1 + 4 - kept} more`),
    'the setting: Discord’s 1,900 characters force the fitting to drop failing sources from Data warnings (counted in its "+N more")', { length: dc.length, part: part.map((l) => l.slice(0, 50)) });
  ok(part[0]?.startsWith(`• ${gapLine?.text} — `), 'Discord: the time-off line is kept, first under Data warnings', { first: part[0]?.slice(0, 80) });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n5b. Two times off in one period: both first in Data warnings, the newest first');
await world();
{
  const R = await briefReader('r5b', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  await at(Z('2027-03-26T21:00'), SC._test.mono() + MIN); // the computer slept for an hour
  await runTo(Z('2027-03-26T23:00'));
  await at(Z('2027-03-26T23:30'), SC._test.mono() + MIN); // and again for half an hour
  await runTo(Z('2027-03-27T07:00:30'));
  const gs = SC.gaps().slice(0, 2).map((g: any) => g.from);
  const p = (await page(R, 'period=24h')).body;
  const pageGaps = linesOf(sec(p, 'data')).filter((l: any) => l.key.startsWith('gap:'));
  const dw = briefOf(R, '2027-03-27').body?.sections.find((s: any) => s.title === 'Data warnings');
  const briefTexts = (dw?.lines ?? []).map((l: any) => l.text);
  ok(same(gs, ['2027-03-26T23:00:00.000Z', '2027-03-26T20:00:00.000Z']) && same(keysOf(p, 'data').slice(0, 2), gs.map((f: string) => `gap:${f}`))
    && pageGaps[0]?.text.startsWith('The computer was asleep from 26 Mar 23:00 to 23:30 UTC') && pageGaps[1]?.text.startsWith('The computer was asleep from 26 Mar 20:00 to 21:00 UTC')
    && same(briefTexts.slice(0, 2), pageGaps.map((l: any) => l.text)),
    'two times off in the period: on the page and in the brief both come first under Data warnings, the newest first', { gaps: gs, page: pageGaps.map((l: any) => l.text), brief: briefTexts });
  // Fitting to ntfy or Discord keeps a section's first line only, unless told more (check-alerts: "A brief's
  // time-off lines survive the fitting").
  ok(dw?.keep === 2 && briefOf(R, '2027-03-27').body?.sections.filter((s: any) => s.keep !== undefined).length === 1,
    'the stored brief tells the fitting to keep both time-off lines (Data warnings: keep 2; no other section has keep)', dw && { keep: dw.keep });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n18. After a start, a due brief waits for the calendar’s first build and the other jobs’ catch-up, 10 minutes at most');
// A run that waits returns waitingOn (fixes2's item 8b): the job is "waiting", the scheduler words the
// detail "Waiting for <label>: <what the job says>" once, and the job's last fresh run stays.
const WAIT_ON_CAL = { id: 'calendar', label: 'Economic and IGO calendar' };
const WAIT_CAL = 'Waiting for Economic and IGO calendar: its first build since the start';
const saidOnce = (detail: string | undefined, words: string) => (detail ?? '').split(words).length === 2;
const dueText = (b: ReturnType<typeof briefOf>) => linesIn(b.body, 'Due today and tomorrow').map((l: any) => l.text);
await world();
{
  const A18 = await briefReader('a18', 'Europe/London', '07:00');
  briefEvents = [{ id: 'ecb', kind: 'central-bank', title: 'Made up: ECB decision', placeIds: ['igo:eu'], start: '2027-03-27T12:15:00Z', allDay: false, basis: 'official-page', sourceId: 'fed-fomc',
    url: 'https://example.org/made-up/cal-ecb', importance: 9, importanceWhy: ['Made up'], status: 'scheduled' }];
  await runTo(Z('2027-03-27T06:55:30'));
  calReady = false; // the terminal starts again at 06:58: its calendar is not built yet
  await restart(Z('2027-03-27T06:58'));
  await at(Z('2027-03-27T06:58:33')); await at(Z('2027-03-27T06:58:48'));
  const startRun = digestJob();
  const waiting = await nextRun();
  ok(startRun.lastRunAt === '2027-03-27T06:58:48.000Z' && startRun.lastOutcome === 'fresh' && waiting.lastRunAt === '2027-03-27T07:00:03.000Z' && !briefOf(A18, '2027-03-27').row
    && waiting.state === 'waiting' && waiting.lastOutcome === 'waiting' && same(waiting.waitingOn, WAIT_ON_CAL)
    && waiting.detail === `${WAIT_CAL}; 1 brief due, sent by 27 Mar 07:08 UTC at the latest` && saidOnce(waiting.detail, 'Waiting for') && waiting.lastFreshAt === startRun.lastFreshAt,
    'with the calendar not built, the brief due at 07:00 is not queued: the job is "waiting" for the calendar, says so once, and its last fresh run stays', { detail: waiting.detail, state: waiting.state, on: waiting.waitingOn, fresh: [startRun.lastFreshAt, waiting.lastFreshAt], start: [startRun.lastRunAt, startRun.lastOutcome], at: waiting.lastRunAt });
  ok(!waiting.overdueSince && !waiting.lastError && waiting.nextKind === 'retry' && waiting.nextAt === '2027-03-27T07:01:03.000Z',
    'a waiting run is neither failed nor overdue, and looks again a minute later at the latest', { overdue: waiting.overdueSince, error: waiting.lastError, next: [waiting.nextKind, waiting.nextAt] });
  await nextRun();
  calReady = true; // the calendar's first build ends
  const sent = await nextRun(); const b = briefOf(A18, '2027-03-27');
  ok(sent.lastRunAt === '2027-03-27T07:02:09.000Z' && b.row?.queued_at === sent.lastRunAt && onTime(b) && sentRows(A18).length === 1 && dueText(b).some((x: string) => x.startsWith('Made up: ECB decision')) && !dueText(b).some((x: string) => x.startsWith('The calendar has not been built')),
    'once it is built, the next run queues the brief once, with the calendar’s items, on time after a short wait', { at: sent.lastRunAt, row: b.row, due: dueText(b) });
  // The next day queueing fails from its time (06:00Z, 07:00 BST) to 06:12Z: that brief is late for its
  // own reason, and says so, not the wait of the day before.
  await runTo(Z('2027-03-28T05:59'));
  T._test.failQueueUntil(Z('2027-03-28T06:12'));
  for (let i = 0; i < 30 && !briefOf(A18, '2027-03-28').row; i++) await nextRun();
  T._test.failQueueUntil(undefined);
  const next = briefOf(A18, '2027-03-28');
  ok(next.row?.late_why === 'unread' && next.change?.importance === 5 && !!next.change?.detail.endsWith(`${ON_TIME} Sent late: the daily-brief job could not queue it since 2027-03-28 06:00 UTC.`) && loweredCount(next.change.detail) === 0
    && !!next.body?.head.some((h: string) => h.startsWith('Sent late: due Sun 28 Mar 07:00, sent 07:1') && h.endsWith(' It could not be queued since 06:00 UTC.')) && !next.body?.head.some((h: string) => h.includes('waited')),
    'the next day, late because queueing failed, it says so, not that it waited', { row: next.row, detail: next.change?.detail, head: next.body?.head });
}
await world();
{
  const B18 = await briefReader('b18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  const lastFresh = digestJob().lastFreshAt;
  calReady = false;
  await restart(Z('2027-03-27T09:00'));
  await at(Z('2027-03-27T09:00:33')); await at(Z('2027-03-27T09:00:48'));
  const w = digestJob(); const none = briefOf(B18, '2027-03-27').row;
  calReady = true;
  const sent = await nextRun(); const b = briefOf(B18, '2027-03-27'); const runAt = Date.parse(sent.lastRunAt);
  const note = CH.lateChange({ key: 'made-up', kind: 'brief', entityIds: [], title: 'Made up', sourceId: 'terminal-brief', quality: 'live', importance: 5, at: iso(runAt) }, Date.parse(lastFresh), SC.whyLate(Date.parse(lastFresh), runAt, 5 * MIN), 5).detail;
  ok(w.lastReason === 'catch-up' && w.state === 'waiting' && same(w.waitingOn, WAIT_ON_CAL) && !!w.detail?.startsWith(WAIT_CAL) && !none && b.row?.queued_at === '2027-03-27T09:01:51.000Z' && b.row.late_since === lastFresh && b.row.late_why === 'not running'
    && b.change?.importance === 5 && !!b.change.detail.endsWith(`${ON_TIME} ${note}`) && loweredCount(b.change.detail) === 0 && !!b.body?.head.some((h: string) => h.startsWith('Sent late: due Sat 27 Mar 07:00, sent 09:01. The terminal was not running from 26 Mar ') && h.endsWith(` UTC. It then waited for the calendar's first build since the start from 09:00 UTC.`)),
    'after a long time off the catch-up waits too; once the calendar is built the brief goes, late by the rule (the time off), and says it waited', { detail: w.detail, row: b.row, head: b.body?.head });
  ok(b.row?.skipped === null && !b.body?.head.some((h: string) => h.includes(' not sent')), 'it names no date as not sent: the reader signed up after 26 Mar’s time (07:00)', { skipped: b.row?.skipped, head: b.body?.head });
}
await world();
{
  const C18 = await briefReader('c18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:55:30'));
  calReady = false; // and it never builds
  await restart(Z('2027-03-27T06:58'));
  await at(Z('2027-03-27T06:58:33')); await at(Z('2027-03-27T06:58:48'));
  const waits: string[] = [];
  for (let i = 0; i < 20 && !briefOf(C18, '2027-03-27').row; i++) { const j = await nextRun(); if (j.detail?.startsWith(WAIT_CAL)) waits.push(j.lastRunAt); }
  const b = briefOf(C18, '2027-03-27'); const at0 = Date.parse(b.row?.queued_at);
  ok(waits[0] === '2027-03-27T07:00:03.000Z' && Date.parse(waits.at(-1)!) < Z('2027-03-27T07:08:48') && at0 >= Z('2027-03-27T07:08:48') && at0 < Z('2027-03-27T07:10:30'),
    'if it is never built, the brief goes at the first run 10 minutes after the first wait (06:58:48)', { waits, queued: b.row?.queued_at });
  ok(dueText(b)[0]?.startsWith('The calendar has not been built since the terminal started at ') && linesIn(b.body, 'Due today and tomorrow')[0]?.url === '/data' && b.body?.sections[0]?.empty === undefined,
    'with the line that says so first in Due, instead of "nothing is due"', dueText(b));
  ok(b.row?.late_why === 'unread' && b.change?.importance === 5 && !!b.change?.detail.endsWith(`${ON_TIME} Sent late: the daily-brief job waited for the calendar's first build since the start from 2027-03-27 07:00 UTC.`) && loweredCount(b.change.detail) === 0
    && !!b.body?.head.some((h: string) => h.endsWith(" It waited for the calendar's first build since the start from 07:00 UTC.")), 'having waited more than an interval, it is late by the rule, and its detail and head say what it waited for', { row: b.row, detail: b.change?.detail, head: b.body?.head });
  const due0 = linesIn(b.body, 'Due today and tomorrow')[0];
  ok(!!due0?.recordedAt && due0.recordedAt === b.row?.queued_at, 'the line that says the calendar is not built has the time it was found, as every line has its recorded time', due0);
}
await world();
{
  // The calendar's first build (the stand-in's run) ends at 07:00:30 while the brief due at 07:00 waits
  // for it: the scheduler runs the brief's job again within a second, not at its retry a minute on.
  const F18 = await briefReader('f18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:55:30'));
  calReady = false;
  await restart(Z('2027-03-27T06:58'), { calendar: 150_000 }); // the calendar's first run at 07:00:30
  await at(Z('2027-03-27T06:58:33')); await at(Z('2027-03-27T06:58:48'));
  const waiting = await nextRun();
  await at(Z('2027-03-27T07:00:30'));
  const cal = SC.jobStatus('calendar'); const woken = digestJob();
  await at(Z('2027-03-27T07:00:31'));
  const sent = digestJob(); const b = briefOf(F18, '2027-03-27');
  ok(waiting.lastRunAt === '2027-03-27T07:00:03.000Z' && waiting.state === 'waiting' && same(waiting.waitingOn, WAIT_ON_CAL) && waiting.nextAt === '2027-03-27T07:01:03.000Z'
    && cal.lastRunAt === '2027-03-27T07:00:30.000Z' && cal.lastOutcome === 'fresh' && woken.nextKind === 'soon' && woken.nextAt === '2027-03-27T07:00:31.000Z',
    'while it waits, the calendar’s first build ends at 07:00:30 and the brief’s job is due again a second later, not at 07:01:03', { waiting: [waiting.lastRunAt, waiting.state, waiting.nextAt], cal: [cal.lastRunAt, cal.lastOutcome], woken: [woken.nextKind, woken.nextAt] });
  ok(sent.lastRunAt === '2027-03-27T07:00:31.000Z' && sent.lastReason === 'soon' && sent.state === 'ok' && !sent.waitingOn && b.row?.queued_at === sent.lastRunAt && onTime(b)
    && sentRows(F18).length === 1 && !dueText(b).some((x: string) => x.startsWith('The calendar has not been built')),
    'that run sends the brief once, on time, with the calendar built; the job is no longer waiting', { run: [sent.lastRunAt, sent.lastReason, sent.state, sent.waitingOn], row: b.row, due: dueText(b) });
}
await world({ feed: 20_000 });
{
  const D18 = await briefReader('d18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  await restart(Z('2027-03-27T09:00'), { feed: 20_000 });
  SC._test.setParallel(0); // the heavy jobs of the time off wait their turn
  await at(Z('2027-03-27T09:00:33')); await at(Z('2027-03-27T09:00:48'));
  const w = digestJob(); const none = briefOf(D18, '2027-03-27').row;
  SC._test.setParallel(4);
  await at(Z('2027-03-27T09:01:00')); // the test feed's catch-up
  const woken = digestJob();
  const sent = await nextRun(); const b = briefOf(D18, '2027-03-27');
  const gapLine = linesIn(b.body, 'Data warnings').find((l: any) => l.text.startsWith('The terminal was not running'));
  ok(w.detail?.startsWith('Waiting for Made up: test feed: its catch-up after the time off; 1 brief due') && w.state === 'waiting' && same(w.waitingOn, { id: 'test-feed', label: 'Made up: test feed' })
    && !none && SC.jobStatus('test-feed').lastRunAt === '2027-03-27T09:01:00.000Z' && woken.nextKind === 'soon' && woken.nextAt === '2027-03-27T09:01:01.000Z'
    && b.row?.queued_at === sent.lastRunAt && sent.lastRunAt === '2027-03-27T09:01:04.000Z' && sent.lastReason === 'soon' && b.row.late_why === 'not running',
    'after time off, a due brief also waits while another job of the time off has not run since; then it goes, due a second after that job’s catch-up (ticked 3 s after), not at its retry', { detail: w.detail, woken: [woken.nextKind, woken.nextAt], run: [sent.lastRunAt, sent.lastReason], queued: b.row?.queued_at });
  ok(!!gapLine && gapLine.text.endsWith('; caught up at 09:01 UTC') && !gapLine.text.includes('catching up'), 'and its Data warnings say the terminal caught up, not that it is catching up', gapLine?.text);
  ok(gapLine?.recordedAt === '2027-03-27T09:00:00.000Z' && (b.body?.sections ?? []).every((x: any) => x.lines.every((l: any) => l.recordedAt)),
    'the time-off line has the time the terminal recorded it (the start), and every line of the brief has its recorded time', { gapLine, missing: (b.body?.sections ?? []).flatMap((x: any) => x.lines.filter((l: any) => !l.recordedAt).map((l: any) => l.text)) });
}

await world();
{
  // Off from 06:55:59 to 07:30, across the 07:00 brief, with the job's last fresh run at 06:51, then 10
  // minutes of waiting for the calendar after the start: more than an interval and 10 minutes of running
  // time, so whyLate answers 'unread'. The brief was due while the terminal was off, and says so.
  const E18 = await briefReader('e18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-27T06:50'));
  clock = Z('2027-03-27T06:51'); SC._test.pin(clock); SC.runJobSoon('today-digest', 0);
  await at(Z('2027-03-27T06:51'));
  await at(Z('2027-03-27T06:55:59')); // the last tick before the stop
  calReady = false;
  await restart(Z('2027-03-27T07:30'));
  await at(Z('2027-03-27T07:30:33')); await at(Z('2027-03-27T07:30:48'));
  for (let i = 0; i < 20 && !briefOf(E18, '2027-03-27').row; i++) await nextRun();
  const b = briefOf(E18, '2027-03-27'); const runAt = Date.parse(b.row?.queued_at); const since = Z('2027-03-27T06:51');
  const note = Number.isFinite(runAt) ? CH.lateChange({ key: 'made-up', kind: 'brief', entityIds: [], title: 'Made up', sourceId: 'terminal-brief', quality: 'live', importance: 5, at: iso(runAt) }, since, { why: 'not running', offMs: 0 }, 5).detail : 'not sent';
  ok(SC.whyLate(since, runAt, 5 * MIN).why === 'unread' && runAt >= Z('2027-03-27T07:40:48') && b.row?.late_since === iso(since) && b.row.late_why === 'not running' && b.change?.importance === 5
    && !!b.change.detail.endsWith(`${ON_TIME} ${note}`) && loweredCount(b.change.detail) === 0
    && !!b.body?.head.some((h: string) => h.startsWith('Sent late: due Sat 27 Mar 07:00, sent 07:4') && h.endsWith(" The terminal was not running from 27 Mar 06:55 to 07:30 UTC. It then waited for the calendar's first build since the start from 07:30 UTC.")),
    'off across its time, then 10 minutes of waiting: though whyLate answers "unread", the brief says the terminal was not running at its time, and that it then waited', { why: SC.whyLate(since, runAt, 5 * MIN), row: b.row, detail: b.change?.detail, head: b.body?.head });
}

// A brief that waited for more than one thing names each wait with its own time.
{
  const W = (what: string, hhmm: string) => ({ id: what, what, from: Z(`2027-03-27T${hhmm}`) });
  const head = (ws: any[]) => T._test.waitWords(ws, (ms: number) => `${iso(ms).slice(11, 16)} UTC`);
  const detail = (ws: any[]) => T._test.waitWords(ws, (ms: number) => `${iso(ms).slice(0, 16).replace('T', ' ')} UTC`);
  const ws = [W('A', '07:30'), W('B', '07:33'), W('C', '07:35'), W('D', '07:36'), W('E', '07:38')];
  ok(head(ws.slice(0, 1)) === 'for A from 07:30 UTC' && head(ws.slice(0, 2)) === 'for A from 07:30 UTC and for B from 07:33 UTC'
    && head(ws.slice(0, 3)) === 'for A from 07:30 UTC, for B from 07:33 UTC and for C from 07:35 UTC'
    && head(ws.slice(0, 4)) === 'for A from 07:30 UTC, for B from 07:33 UTC, for C from 07:35 UTC and for 1 other job from 07:36 UTC'
    && head(ws) === 'for A from 07:30 UTC, for B from 07:33 UTC, for C from 07:35 UTC and for 2 other jobs from 07:36 UTC'
    && detail(ws.slice(0, 2)) === 'for A from 2027-03-27 07:30 UTC and for B from 2027-03-27 07:33 UTC',
    'the waits, in the order they began, three named at most, the rest counted from the fourth one’s time', [1, 2, 3, 4, 5].map((k) => head(ws.slice(0, k))));
}
await world({ feed: 20_000 });
{
  // Off from the evening before to 07:30, across the 07:00 brief: it waits for the calendar's first
  // build (at 07:33) from 07:30, then for the test feed, whose catch-up is held from 07:30:20 to 07:36,
  // from 07:33. The head names both waits, each with its own time.
  const H18 = await briefReader('h18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  calReady = false;
  plans['test-feed'] = ['hold'];
  await restart(Z('2027-03-27T07:30'), { feed: 20_000, calendar: 3 * MIN });
  const ons: string[] = []; let gapLine = '';
  try {
    for (let t = Z('2027-03-27T07:30:01'); t < Z('2027-03-27T07:36'); t += 1000) {
      await tickHeld(t);
      const on = digestJob().waitingOn?.id; if (on && ons.at(-1) !== on) ons.push(on);
      if (t === Z('2027-03-27T07:35')) gapLine = linesOf(sec((await page(H18, 'period=24h')).body, 'data')).find((l: any) => l.key.startsWith('gap:'))?.text ?? '';
    }
  } finally { gate.open(); }
  await at(Z('2027-03-27T07:36')); await at(Z('2027-03-27T07:36:01'));
  const b = briefOf(H18, '2027-03-27'); const head = b.body?.head.find((h: string) => h.startsWith('Sent late')) ?? '';
  ok(same(ons, ['calendar', 'test-feed']) && b.row?.queued_at === '2027-03-27T07:36:01.000Z' && b.row.late_why === 'not running' && head.startsWith('Sent late: due Sat 27 Mar 07:00, sent 07:36. The terminal was not running from 26 Mar ')
    && head.endsWith(" It then waited for the calendar's first build since the start from 07:30 UTC and for Made up: test feed to catch up after the time off from 07:33 UTC."),
    'a brief that waited for the calendar from 07:30, then for the test feed from 07:33, names both waits, each with its own time', { ons, queued: b.row?.queued_at, head });
  ok(gapLine.startsWith('The terminal was not running from 26 Mar ') && gapLine.endsWith('; catching up'), 'meanwhile TODAY’s Data warnings say the terminal is catching up: the test feed has worked before', gapLine);
}
await world({ feed: 20_000 });
{
  // Back at 06:58, before the 07:00 brief: the calendar is built at 07:03 and the test feed's catch-up is
  // held past the 10-minute cap. The brief goes at the cap, late by the rule (no time off at its time),
  // and its detail and head name both waits, each with its own time.
  const I18 = await briefReader('i18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  calReady = false;
  plans['test-feed'] = ['hold'];
  await restart(Z('2027-03-27T06:58'), { feed: 20_000, calendar: 5 * MIN });
  try { for (let t = Z('2027-03-27T06:58:01'); t <= Z('2027-03-27T07:10'); t += 1000) await tickHeld(t); } finally { gate.open(); }
  await at(Z('2027-03-27T07:10:01'));
  const b = briefOf(I18, '2027-03-27');
  ok(b.row?.queued_at === '2027-03-27T07:09:01.000Z' && b.row.late_why === 'unread' && b.change?.importance === 5 && loweredCount(b.change.detail) === 0
    && !!b.change.detail.endsWith(`${ON_TIME} Sent late: the daily-brief job waited for the calendar's first build since the start from 2027-03-27 07:00 UTC and for Made up: test feed to catch up after the time off from 2027-03-27 07:03 UTC.`)
    && !!b.body?.head.includes("Sent late: due Sat 27 Mar 07:00, sent 07:09. It waited for the calendar's first build since the start from 07:00 UTC and for Made up: test feed to catch up after the time off from 07:03 UTC."),
    'late by the rule after two waits from the start: the detail and the head name each wait with its own time', { row: b.row, detail: b.change?.detail, head: b.body?.head });
}
await world({ feed: 20_000, never: 7 * HOUR + 30 * MIN });
{
  // A brief waits only for jobs that have worked, and only until their catch-up run ends. Off from the
  // evening before to 09:00, across the 07:00 brief: the test feed worked before, "never" has never
  // answered (it first ran at 19:30 and failed each time). After the start never's catch-up is held to
  // 09:20; the feed's fails at 09:00:20 and its retry (09:05:20) is held to 09:20. The calendar is built
  // at 09:06.
  const G18 = await briefReader('g18', 'Europe/London', '07:00');
  await runTo(Z('2027-03-26T20:00'));
  calReady = false;
  plans['test-feed'] = ['fail', 'hold']; plans['never'] = ['hold-fail'];
  await restart(Z('2027-03-27T09:00'), { feed: 20_000, never: 10_000, calendar: 6 * MIN });
  const g = SC.gaps()[0]; const feed0 = SC.jobStatus('test-feed'), never0 = SC.jobStatus('never');
  ok(g.due.includes('test-feed') && g.due.includes('never') && !!feed0.lastOkAt && !never0.lastOkAt && !!never0.lastRunAt && SC.catchUpLeft().includes('test-feed') && SC.catchUpLeft().includes('never'),
    'before: both jobs fell due in the time off and have a catch-up run to make; the feed has worked, "never" never has', { due: g.due, feedOk: feed0.lastOkAt, neverOk: never0.lastOkAt ?? null, left: SC.catchUpLeft() });
  const ons = new Set<string>(); let afterFeed: string[] = []; let held: any = {};
  try {
    for (let t = Z('2027-03-27T09:00:01'); t < Z('2027-03-27T09:20'); t += 1000) {
      await tickHeld(t);
      const on = digestJob().waitingOn?.id; if (on) ons.add(on);
      if (t === Z('2027-03-27T09:01')) afterFeed = SC.catchUpLeft();
      if (t === Z('2027-03-27T09:10')) held = { feed: [SC.jobStatus('test-feed').state, SC.jobStatus('test-feed').lastRunAt], never: SC.jobStatus('never').state };
    }
  } finally { gate.open(); }
  await at(Z('2027-03-27T09:20:01'));
  const b = briefOf(G18, '2027-03-27'); const head = b.body?.head.find((h: string) => h.startsWith('Sent late')) ?? '';
  ok(same(afterFeed, ['never']) && held.never === 'running' && held.feed?.[0] === 'running' && held.feed?.[1] === '2027-03-27T09:05:20.000Z',
    'the feed’s catch-up failed at 09:00:20 and ended its catch-up; its retry from 09:05:20 and never’s catch-up are still running at 09:10', { afterFeed, held });
  ok(!!b.row && b.row.queued_at >= '2027-03-27T09:06:00' && b.row.queued_at <= '2027-03-27T09:07:30' && same([...ons], ['calendar']),
    'the brief waits for the calendar only, and goes at the first look after its build at 09:06; it never waits for the feed’s retry nor for "never"', { queued: b.row?.queued_at, ons: [...ons] });
  ok(b.row?.late_why === 'not running' && head.endsWith(" It then waited for the calendar's first build since the start from 09:00 UTC.") && !/test feed|never/i.test(head),
    'it is late for the time off (its due time was in it), and its head names the calendar’s wait only', head);
  const foundLate = CH.recentChanges({ limit: 500 }).filter((c: any) => c.createdAt >= '2027-03-27T09:00' && /Found (after|late)/.test(c.detail ?? ''));
  ok(foundLate.length === 0, 'nothing else is marked as found late', foundLate.map((c: any) => c.key));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n15. No request on a page view or a run (the daily brief)');
ok(requestsInRuns.length === 0 && calls.length === 0, 'no run of the brief’s job made a request, and nothing here asked for any address but the made-up destinations', { requestsInRuns, calls });
const allSlack = [...slackTexts, ...posts.filter((x) => x.url.startsWith('https://hooks.slack.com/')).map((x) => String(x.body?.text ?? x.text))];
ok(allSlack.length >= 7 && allSlack.every(slackClean), `Slack: every text these checks built or posted (${allSlack.length}) escapes what the terminal did not write (no < or > outside its own links, every & an entity)`, allSlack.filter((t) => !slackClean(t)).map((t) => t.slice(0, 300)));

server.close();
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll TODAY checks passed');
process.exitCode = failures ? 1 : 0;
