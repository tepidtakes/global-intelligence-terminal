// Offline checks for keeping data current: live updates to open pages (server/live.ts and the
// cache's change detection), central-bank decision days read from the banks' own pages and checked
// against the hand-entered dates, and meetings of the web's organizations found in Wikidata.
// Run: npm run check:updates
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';

// The calendar checks are about dates around November 2026: the clock is pinned there (and keeps
// running), so the checks give the same answers whatever day they are run.
const RealDate = Date, startedReal = RealDate.now(); let pinned = RealDate.parse('2026-11-18T09:00:00Z');
const moveClock = (days: number) => { pinned += days * 86400_000; };
class PinnedDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(pinned + (RealDate.now() - startedReal)); }
  static now() { return pinned + (RealDate.now() - startedReal); }
}
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-updates-check-'));
process.env.LIVE_MERGE_MS = '150';
process.env.LIVE_MAX_PER_ADDRESS = '4';
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LIVE = await imp('server/live.ts');
const CACHE = await imp('server/cache.ts');
const { default: express } = await import('express');

// ───────────────────────── Live updates ─────────────────────────
console.log('Live updates: the stream');
const app = express();
app.use((req: any, _res: any, next: any) => { if (req.headers['x-user']) req.userId = String(req.headers['x-user']); next(); }); // stands in for the session cookie
app.get('/live', LIVE.liveStream);
app.get('/live/state', LIVE.liveState);
const srv = http.createServer(app);
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const port = (srv.address() as { port: number }).port;
/** Read a stream's events for `ms` milliseconds. */
function listen(ms: number, headers: Record<string, string> = {}) {
  return new Promise<{ events: { event: string; data: any }[]; headers: http.IncomingHttpHeaders; status?: number }>((resolve) => {
    const events: { event: string; data: any }[] = []; let buf = '';
    const req = http.get({ host: '127.0.0.1', port, path: '/live', headers }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buf += chunk;
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
      setTimeout(() => { req.destroy(); resolve({ events, headers: res.headers, status: res.statusCode }); }, ms);
    });
  });
}
const reading = listen(800);
await sleep(100);
LIVE.publish('wb'); LIVE.publish('news'); LIVE.publish('wb');
await sleep(350);
LIVE.publish('graph');
const got = await reading;
const updates = got.events.filter((e) => e.event === 'update');
ok(String(got.headers['content-type']).startsWith('text/event-stream') && String(got.headers['cache-control']).includes('no-transform'), 'served as an event stream, marked so compression does not buffer it', got.headers);
ok(got.events[0]?.event === 'hello' && typeof got.events[0].data.startedAt === 'string' && got.events[0].data.seq === 0, 'a page is greeted with the server’s start time and event number', got.events[0]);
ok(updates.length === 2 && updates[0].data.sources.join() === 'news,wb' && updates[1].data.sources.join() === 'graph', 'a burst of changes arrives as one event naming each source once', updates.map((u) => u.data.sources));
ok(updates[1]?.data.seq === updates[0]?.data.seq + 1, 'events are numbered, so a page that was away can tell it missed some');
await sleep(50);
const st = LIVE.streamStatus();
ok(st.clients === 0 && st.seq === 2 && st.bySource.wb === 1, 'closed streams are dropped; events are counted by source', st);
const back = await listen(150);
ok(back.events[0]?.data.seq === 2 && back.events[0].data.startedAt === got.events[0].data.startedAt, 'a page that reconnects learns the current event number', back.events[0]);

console.log('Live updates: private data, limits and clients that stop reading');
const getJson = (pathname: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<{ status: number; body: any; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: pathname, headers, method, timeout: 2000 }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => { let body: any = b; try { body = JSON.parse(b); } catch { /* text */ } resolve({ status: res.statusCode || 0, body, headers: res.headers }); }); });
  req.on('timeout', () => { req.destroy(new Error('no answer')); }); req.on('error', reject); req.end();
});
const mine = listen(500, { 'x-user': 'u1' }), theirs = listen(500, { 'x-user': 'u2' }), anyone = listen(500);
await sleep(100);
LIVE.publish('notes', 'u1');
const [m1, m2, m3] = await Promise.all([mine, theirs, anyone]);
const upd = (r: { events: { event: string; data: any }[] }) => r.events.filter((e) => e.event === 'update').map((e) => e.data.sources.join());
ok(upd(m1).join('|') === 'notes' && !upd(m2).length && !upd(m3).length, 'a change to one account’s private data reaches that account’s pages only', [upd(m1), upd(m2), upd(m3)]);
const s1 = await getJson('/live/state', { 'x-user': 'u1' }), s0 = await getJson('/live/state');
ok(s1.body.seq === 3 && s0.body.seq === 2 && s0.body.startedAt === got.events[0].data.startedAt && String(s1.headers['cache-control']).includes('no-store'), 'pages that poll get the same numbers: other accounts’ private events do not count for them', [s1.body, s0.body]);
ok(LIVE.streamStatus().bySource.notes === undefined, 'private events stay out of the public statistics', LIVE.streamStatus().bySource);
const head = await getJson('/live', {}, 'HEAD').catch((e) => ({ status: 0, body: String(e.message), headers: {} as http.IncomingHttpHeaders }));
ok(head.status === 200, 'a HEAD request is answered and closed instead of left hanging', head);
const many = [listen(600), listen(600), listen(600), listen(600)];
await sleep(150);
const extra = await getJson('/live');
ok(extra.status === 503 && !!extra.headers['retry-after'] && LIVE.streamStatus().refused === 1, 'more streams than allowed from one address are refused (503 with Retry-After); the page then polls', [extra.status, extra.headers['retry-after'], LIVE.streamStatus().refused]);
await Promise.all(many);
await sleep(50);
ok(LIVE.streamStatus().clients === 0, 'and the limit frees up when streams close', LIVE.streamStatus().clients);
// A client that never reads: once its queue passes the limit it is dropped instead of buffered for.
let destroyed = false;
const stuck: any = { writableLength: 10 ** 6, write() { return false; }, destroy() { destroyed = true; }, on() {}, writeHead() {}, end() {}, setHeader() {} };
LIVE.liveStream({ method: 'GET', headers: {}, socket: { remoteAddress: '10.9.8.7' } } as any, stuck);
LIVE.publish('wb'); LIVE.flush();
ok(destroyed && LIVE.streamStatus().dropped === 1 && LIVE.streamStatus().clients === 0, 'a client that stopped reading is dropped, not buffered for', LIVE.streamStatus());
const before = LIVE.streamStatus().seq;
const r1 = LIVE.publishRun('loop-test', false); LIVE.flush(); const r2 = LIVE.publishRun('loop-test', false); LIVE.flush(); const r3 = LIVE.publishRun('loop-test', true); LIVE.flush();
ok(r1 && !r2 && r3 && LIVE.streamStatus().seq === before + 2, 'a refresh loop is announced after its first run and when it brought something new, not when it found nothing', [r1, r2, r3]);
srv.close();

console.log('Live updates: the cache announces changed figures only');
const count = () => { LIVE.flush(); return LIVE.streamStatus().bySource.qtest || 0; };
await CACHE.cached('qtest:a', 0, async () => ({ v: 1 }));
const c1 = count();
await CACHE.cached('qtest:a', 0, async () => ({ v: 1 }));
const c2 = count();
await CACHE.cached('qtest:a', 0, async () => ({ v: 2 }));
const c3 = count();
ok(c1 === 0 && c2 === 0 && c3 === 1, 'changed figures are announced; a first fetch (whoever asked has it) and the same figures fetched again are not', [c1, c2, c3]);
let calls = 0;
const failing = async () => { calls++; throw new Error('provider down'); };
const e1 = await CACHE.cached('qfail:a', 600, failing).catch((e: Error) => e.message);
const e2 = await CACHE.cached('qfail:a', 600, failing).catch((e: Error) => e.message);
ok(e1 === 'provider down' && e2 === 'provider down' && calls === 1, 'a fetch that just failed is not repeated for every page that asks again', [e1, e2, calls]);
CACHE.retryFailedNow();
await CACHE.cached('qfail:a', 600, failing).catch(() => undefined);
ok(calls === 2, 'unless a person asks to try again now', calls);
seed('qfail:b', { v: 1 });
const old = path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update('qfail:b').digest('hex') + '.json');
fs.writeFileSync(old, JSON.stringify({ fetchedAt: new Date(Date.now() - 3600_000).toISOString(), payload: { v: 1 } }));
calls = 0;
const st1 = await CACHE.cached('qfail:b', 600, failing), st2 = await CACHE.cached('qfail:b', 600, failing);
ok(st1.stale && st2.stale && st2.data.v === 1 && calls === 1, 'while it is remembered, the last good copy is served, marked stale', [st1.stale, st2.stale, calls]);

// ───────────────────────── Central banks ─────────────────────────
// From here on nothing may reach the network: each request is answered from a fixture saved from the
// live page (scripts/fixtures/calendar) or fails loudly.
const FIX = 'scripts/fixtures/calendar';
const fx = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');
const routes = new Map<string, { file?: string; body?: string; status?: number; type?: string }>();
const requests: string[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input);
  requests.push(`${init?.method || 'GET'} ${url}`);
  const key = [...routes.keys()].filter((k) => url.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (!key) throw new Error(`offline check: no fixture for ${url}`);
  const r = routes.get(key)!;
  return new Response(r.status === 204 ? null : r.body ?? fx(r.file!), { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/html' } });
}) as typeof fetch;
const CH = await imp('server/changes.ts');
const { all: dbAll } = await imp('server/db.ts');
const changesOf = (where: string) => dbAll(`SELECT * FROM change_feed WHERE ${where}`) as any[];

console.log('Central banks: reading the banks’ schedule pages');
const B = await imp('server/bankSchedules.ts');
const EC = await imp('server/econCalendar.ts');
const fedRow = (m: string, d: string, extra = '') => `<div class="row fomc-meeting"><div class="fomc-meeting__month"><strong>${m}</strong></div><div class="fomc-meeting__date">${d}</div>${extra}</div>`;
const FED = `<html><head><script>var x = "January 1-2";</script></head><body>
<div class="panel"><div class="panel-heading"><h4>2026 FOMC Meetings</h4></div>
${fedRow('October', '27-28', '<div>Minutes: <a>PDF</a> (Released November 18, 2026)</div>')}${fedRow('November', '5 (notation vote)')}${fedRow('December', '8-9*')}</div>
<div class="panel"><div class="panel-heading"><h4>2027 FOMC Meetings</h4></div>
${fedRow('January', '26-27')}${fedRow('March', '16-17*')}${fedRow('April', '27-28')}${fedRow('June', '8-9*')}${fedRow('July', '27-28')}${fedRow('September', '14-15*')}${fedRow('October', '26-27')}${fedRow('December', '7-8*')}</div></body></html>`;
const fed = B.parseFomc(FED);
ok(fed.join() === '2026-10-28,2026-12-09,2027-01-27,2027-03-17,2027-04-28,2027-06-09,2027-07-28,2027-09-15,2027-10-27,2027-12-08', 'Fed: the last day of each meeting, by year; minutes release dates, notation votes and scripts ignored', fed);
const span = B.parseFomc('<h4>2025 FOMC Meetings</h4><div>Apr/May</div><div>30-1</div><div>Jul/Aug</div><div>31-1*</div>');
ok(span.join() === '2025-05-01,2025-08-01', 'Fed: a meeting that spans two months ends in the second', span);
const cells = B.parseFomc('<h4>2027 FOMC Meetings</h4><div>Sept.</div><div>14-15*</div><div>Jan</div><div>26-27</div><div>May 4-5</div><p>Open Market 12 desks reported. Decision 3 was unanimous. Maybe 4 members dissent. The statement of January 26-27, 2027 is online. The next meeting was moved from March 9-10. See the Beige Book, December 2.</p>');
ok(cells.join() === '2027-01-27,2027-05-05,2027-09-15', 'Fed: a month and its days count when they are all a cell holds; a sentence that contains a date, or a word that starts like a month (“Market 12”), does not', cells);
const tricky = B.parseFomc(`<h4>2027 FOMC Meetings</h4><div>January</div><div>26-27</div><!-- <div>February</div><div>9-10</div> --><div>March</div><div>16-17*</div><div>April</div><div>13 (conference call)</div><div>May</div><div>4 - unscheduled</div><div>June</div><div>8<sup>1</sup></div><div>July</div><div>20 [unscheduled]</div>`);
ok(tricky.join() === '2027-01-27,2027-03-17', 'Fed: commented-out rows and rows with any remark after the days are not scheduled meetings', tricky);
const fedLive = B.readSchedule('USA', fx('fed-fomc.htm'));
ok(fedLive.dates.filter((d: string) => d >= '2027').join() === '2027-01-27,2027-03-17,2027-04-28,2027-06-09,2027-07-28,2027-09-15,2027-10-27,2027-11-17,2028-01-26' && fedLive.years.includes(2027) && /tentative until confirmed/.test(fedLive.notes[0]),
  'Fed page as fetched on 2026-12-01: the 2027 meetings end with 16–17 November (no December meeting); the note gives 25–26 January 2028; the 2027 panel is complete', fedLive);
const ECB = `<dl>
<dt>16/12/2026</dt><dd>Monetary policy meeting of the Governing Council of the ECB in Frankfurt (Day 1)</dd>
<dt>17/12/2026</dt><dd>Monetary policy meeting of the Governing Council of the ECB in Frankfurt (Day 2), followed by press conference</dd>
<dt>13/01/2027</dt><dd>Non-monetary policy meeting of the Governing Council of the ECB</dd>
<dt>03/02/2027</dt><dd>Monetary policy meeting of the Governing Council of the ECB (Day 1); the press conference follows on Day 2</dd>
<dt>04/02/2027</dt><dd>Monetary policy meeting of the Governing Council of the ECB (Day 2), followed by press conference</dd>
<dt>29/04/2027</dt><dd>Monetary policy meeting of the Governing Council of the ECB (Day 2), followed by press conference</dd>
<dt>28/10/2027</dt><dd>Monetary policy meeting of the Governing Council of the ECB (Day 2), followed by press conference</dd></dl>`;
const ecb = B.parseEcb(ECB);
ok(ecb.join() === '2026-12-17,2027-02-04,2027-04-29,2027-10-28', 'ECB: the day of the press conference; first days (also when they mention it) and non-monetary meetings ignored', ecb);
const ecbWords = B.parseEcb('<ul><li>3 February 2027: Monetary policy meeting of the Governing Council (Day 1)</li><li>4 February 2027: Monetary policy meeting of the Governing Council (Day 2), followed by press conference</li><li>17 March 2027: Non-monetary policy meeting</li></ul>');
ok(ecbWords.join() === '2027-02-04', 'ECB: dates written out (“4 February 2027”) are read the same way', ecbWords);
const BOE = `<h2>Upcoming MPC dates</h2><h3>2026</h3><table><tr><td>Thursday 5 November</td><td>Monetary Policy Summary and minutes and November Monetary Policy Report</td></tr><tr><td>Thursday 3 October</td><td>not a Thursday in 2026 or 2027</td></tr><tr><td>Thursday 17 December</td><td>Monetary Policy Summary and minutes</td></tr></table>
<p>The Bank is closed on Friday 25 December. Financial Stability Report - Tuesday 1 December.</p>
<h3>Provisional dates for 2027</h3><table>${['4 February', '18 March', '29 April', '17 June', '29 July', '16 September', '4 November', '16 December'].map((d) => `<tr><td>Thursday ${d}</td><td>Monetary Policy Summary${d === '16 September' ? ' (rescheduled from Thursday 9 September)' : ''}</td></tr>`).join('')}</table>
<p>This page was last updated Friday 2 October 2026</p>`;
const boe = B.parseBoe(BOE);
ok(boe.join() === '2026-11-05,2026-12-17,2027-02-04,2027-03-18,2027-04-29,2027-06-17,2027-07-29,2027-09-16,2027-11-04,2027-12-16', 'Bank of England: a date that starts its table cell, weekday and date agreeing (which also settles the year); dates inside sentences ignored', boe);
const boj = B.readSchedule('JPN', fx('boj-mpm.htm')), boc = B.readSchedule('CAN', fx('boc-schedule.htm'));
const boj27 = boj.dates.filter((d: string) => d.startsWith('2027')), boc27 = boc.dates.filter((d: string) => d.startsWith('2027'));
ok(boj27.join() === '2027-01-22,2027-03-18,2027-04-28,2027-06-11,2027-07-22,2027-09-22,2027-10-29,2027-12-17' && boj.years.join() === '2026,2027', 'Bank of Japan page (as fetched): 8 meetings in 2027, the second day of each (weekdays checked); release dates of reports and minutes in the same rows are not meetings', boj27);
ok(boc27.join() === '2027-01-27,2027-03-03,2027-04-28,2027-06-02,2027-07-21,2027-09-08,2027-10-27,2027-12-08' && boc.years.join() === '2026,2027', 'Bank of Canada page (as fetched): 8 interest rate announcements in 2027, the year from “Schedule for 2027”', boc27);
ok(B.parseBoj('<table><caption>Table : 2027</caption><tr><td>Jan. 21 (Fri.), 22 (Sat.)</td><td>-</td></tr><tr><td>Mar. 17 (Wed.), 18 (Thurs.)</td></tr></table>').join() === '2027-03-18', 'Bank of Japan: a row whose weekdays do not match its dates is not used');

console.log('Central banks: which readings are used');
const sched = (area: string) => EC.BANK_SCHEDULES.find((b: any) => b.area === area);
const prevDay = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86400_000).toISOString().slice(0, 10);
const FED_CHECKED = ['2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-12-08'];
const fedOk = B.acceptSchedule(fed, FED_CHECKED);
ok(fedOk.ok && fedOk.dates.length === 10 && fedOk.confirmed === 9 && !fedOk.moved.length && !fedOk.missing.length, 'a reading that contains every checked date is accepted, and says how many it confirms', fedOk);
const fedGap = B.acceptSchedule(fed.filter((d: string) => d !== '2027-03-17'), FED_CHECKED);
ok(fedGap.ok && fedGap.missing.join() === '2027-03-17' && fedGap.dates.length === 9, 'a reading that lacks one checked date inside its span is used; that date alone is handed back as missing (“to verify”)', fedGap);
const fed2027 = B.acceptSchedule(fedLive.dates, FED_CHECKED, Date.now(), fedLive.years);
ok(fed2027.ok && fed2027.missing.join() === '2027-12-08' && fed2027.dates.includes('2027-11-17') && fed2027.dates.includes('2028-01-26'), 'the Fed’s page without December 2027, against a checked 2027-12-08: accepted, with 2027-12-08 missing from the complete 2027 panel', fed2027);
const fed2028 = B.acceptSchedule([...fedLive.dates, '2028-03-15', '2028-04-26'], FED_CHECKED, Date.now(), [...fedLive.years, 2028]);
ok(fed2028.ok && fed2028.missing.join() === '2027-12-08', 'and once the page has a 2028 panel it is still accepted (the old rule refused the whole reading then)', fed2028);
ok(!B.acceptSchedule(['2027-01-27', '2027-03-17', '2027-08-01'], []).ok && !B.acceptSchedule(['2027-01-27'], []).ok, 'a weekend date, or too few dates, rejects a reading');
const wrong: [string, string[], string[], RegExp][] = [
  ['a special row and a stray date next to a meeting', [...fed, '2026-11-16', '2026-11-24'], FED_CHECKED, /three weeks apart/],
  ['one stray date between two meetings of a full year', [...fed, '2027-02-19'], FED_CHECKED, /9 dates in 2027/],
  ['both days of every meeting', ['2027-02-04', '2027-03-18', '2027-04-29', '2027-06-10', '2027-07-22', '2027-09-09', '2027-10-28', '2027-12-16'].flatMap((d) => [prevDay(d), d]), sched('XM').dates, /16 dates in 2027|three weeks apart/],
  ['rows from long ago only', ['2015-02-05', '2015-03-19', '2015-04-30'], sched('GBR').dates, /no meeting from/],
  ['most checked dates contradicted (a parser gone wrong)', ['2026-12-10', '2027-02-11', '2027-03-25', '2027-05-06'], boe, /contradicts 4 of the 4 checked dates/],
];
for (const [label, read, checked, why] of wrong) { const v = B.acceptSchedule(read, checked); ok(!v.ok && why.test(v.reason), `a reading with ${label} is rejected`, v); }
const farEcb = B.acceptSchedule([...B.readSchedule('XM', fx('ecb-calendar.htm')).dates, '2029-05-30'], sched('XM').dates);
ok(farEcb.ok && farEcb.dropped.join() === '2029-05-30' && !farEcb.dates.includes('2029-05-30') && farEcb.dates.includes('2028-12-07'), 'an ECB page with one date about 900 days ahead: that date is dropped and the rest used (the old rule refused the reading)', farEcb.ok ? farEcb.dropped : farEcb);
const movedNext = B.acceptSchedule(['2026-12-18', '2027-02-04', '2027-04-29', '2027-10-28'], sched('XM').dates);
ok(movedNext.ok && movedNext.moved[0]?.checked === '2026-12-17' && movedNext.moved[0].page === '2026-12-18' && movedNext.dates.join() === '2027-02-04,2027-04-29,2027-10-28', 'a meeting the page lists a day later than the checked list is handed back as moved, not shown twice; the rest of the reading is used', movedNext);
const movedTwo = B.acceptSchedule(boe.map((d: string) => (d === '2027-12-16' ? '2027-12-09' : d === '2027-02-04' ? '2027-02-11' : d)), boe);
ok(movedTwo.ok && movedTwo.moved.map((m: any) => m.checked).join() === '2027-02-04,2027-12-16', 'two moved meetings: each is handed back on its own, the reading is still used', movedTwo);
const lone = B.acceptSchedule(['2027-01-27', '2027-03-17', '2027-04-28'], []);
ok(lone.ok && lone.confirmed === 0, 'a sound reading with no checked date to compare with is usable, and says nothing vouches for it', lone);

console.log('Central banks: what the calendar shows');
const CACHE2 = CACHE;
const event = (id: string) => EC._test.bankEvents().find((e: any) => e.id === id);
const reseed = async (area: string, dates: string[], fetchedAt?: string, years: number[] = [], notes: string[] = []) => { await CACHE2._test.forget(`econ:bank-page:v2:${area}`); seed(`econ:bank-page:v2:${area}`, { dates, years, notes }, fetchedAt); };
// The Fed's live page against a checked list that still has 2027-12-08 (as before 2026-12-01).
const fedChecked = sched('USA').dates.slice();
sched('USA').dates = FED_CHECKED.slice();
await reseed('USA', fedLive.dates, undefined, fedLive.years, fedLive.notes);
await reseed('XM', ['2026-11-05', ...ecb, '2027-12-16']); // one meeting just held, and one beyond the checked list
await reseed('GBR', ['2026-11-05', '2026-12-18', '2027-02-04']); // December meeting a day later than the checked list
await reseed('JPN', boj.dates, undefined, boj.years); await reseed('CAN', boc.dates, undefined, boc.years);
await EC.buildCalendar();
const fedDec = event('cb:USA:2027-12-08');
const fedData = changesOf("key LIKE 'data:calendar:USA:2027-12-08:%'");
ok(fedDec?.basis === 'to-verify' && /does not list this meeting/.test(fedDec.basisNote) && fedDec.resultFrom === undefined && EC.resultSourceFor(fedDec) === undefined && event('cb:USA:2027-11-17')?.basis === 'official-page', 'the checked 2027-12-08 the Fed’s page no longer lists is “to verify” (no result); 2027-11-17 comes from the page', [fedDec?.basis, fedDec?.basisNote, event('cb:USA:2027-11-17')?.basis]);
ok(fedData.length === 1 && fedData[0].kind === 'data' && fedData[0].importance === 6 && changesOf("key LIKE 'data:calendar:USA:2027-12-08:%'").length === 1 && dbAll("SELECT entity_id FROM change_entities WHERE change_key = ?", fedData[0].key).some((r: any) => r.entity_id === 'country:USA'),
  'and one “data” change is recorded (importance 6, the United States as entity)', fedData[0]);
await EC.buildCalendar();
ok(changesOf("key LIKE 'data:calendar:USA:%'").length === 1, 'the next build records nothing again');
ok(/tentative until confirmed/.test(event('cb:USA:2027-01-27')?.note || '') && /^9 meetings in 2027|^8 meetings in 2027/.test(event('cb:USA:2027-01-27')?.note || ''), 'the Fed’s note is the page’s own sentence and the count read from it, not hand-written text', event('cb:USA:2027-01-27')?.note);
const jpJan = event('cb:JPN:2027-01-22'), caMar = event('cb:CAN:2027-03-03');
ok(jpJan?.basis === 'official-page' && /^8 meetings in 2027 on the bank’s page \(read 20/.test(jpJan.note) && caMar?.basis === 'official-live' && EC._test.bankEvents().filter((e: any) => /^cb:JPN:2027/.test(e.id)).length === 8 && EC._test.bankEvents().filter((e: any) => /^cb:CAN:2027/.test(e.id)).length === 8,
  'Bank of Japan and Bank of Canada: 8 decisions each in 2027 from their pages, with notes derived from the reading', [jpJan?.note, caMar?.basis]);
const CB = await imp('server/cbankParse.ts');
const nextBoj = CB.nextMeeting(EC.calendarFor({ kinds: ['central-bank'] }), ['cb:JPN:'], Date.parse('2026-12-19T00:00:00Z'));
ok(nextBoj.next?.id === 'cb:JPN:2027-01-22', 'the central-bank monitor’s next BoJ meeting after the December one is 22 January 2027 (it reads the calendar’s cb:JPN: entries)', nextBoj.next?.id);
sched('USA').dates = fedChecked;
const ecbFeb = event('cb:XM:2027-02-04'), ecbDec = event('cb:XM:2026-12-17');
ok(ecbDec?.basis === 'official-live' && /matches the checked list/.test(ecbDec.basisNote), 'ECB: a checked date the page confirms is official, read live', [ecbDec?.basis, ecbDec?.basisNote]);
ok(ecbFeb?.basis === 'official-page' && /agrees with that list/.test(ecbFeb.basisNote), 'ECB: a date only the page has is added, labelled as read from the bank’s page', [ecbFeb?.basis, ecbFeb?.basisNote]);
const gbr = EC._test.bankEvents().filter((e: any) => e.id.startsWith('cb:GBR:'));
const gbrDec = gbr.find((e: any) => e.id === 'cb:GBR:2026-12-17');
ok(!gbr.some((e: any) => e.id === 'cb:GBR:2026-12-18') && gbr.find((e: any) => e.id === 'cb:GBR:2027-02-04')?.basis === 'official-live' && gbr.find((e: any) => e.id === 'cb:GBR:2027-03-18')?.basis === 'official-curated', 'Bank of England: the page’s date for a moved meeting is not added; the rest of the reading is used', gbr.map((e: any) => [e.id, e.basis]));
ok(gbrDec?.basis === 'to-verify' && /18 December 2026/.test(gbrDec.basisNote), 'and the meeting the page moved is marked “to verify”, with the page’s date', [gbrDec?.basis, gbrDec?.basisNote]);
ok(EC.calendarStatus().errors.some((m: string) => /Bank of England.*2026-12-18.*2026-12-17/.test(m)) && EC.scheduleWarnings().some((w: any) => w.severity === 'info' && /Bank of England.*2026-12-18/.test(w.message)) && changesOf("key LIKE 'data:calendar:GBR:2026-12-17:moved-2026-12-18'").length === 1,
  'the calendar status names the two dates; the audit lists it as a note (the change feed has it once already)', [EC.calendarStatus().errors, EC.scheduleWarnings().filter((w: any) => /England/.test(w.message))]);
// As if nobody had added the meetings announced for the next year: the list of summits ends next month.
const igoList = EC.IGO_EVENTS.splice(0); EC.IGO_EVENTS.push(...igoList.filter((d: any) => d.start < '2027-01-01'));
ok(EC.listWarnings().some((w: any) => /hand-kept list of summits, assemblies and votes ends 2026-12-18/.test(w.message)), 'the audit warns when the hand-kept list of summits is about to end', EC.listWarnings().map((w: any) => w.message));
EC.IGO_EVENTS.splice(0, EC.IGO_EVENTS.length, ...igoList);
ok(!EC.listWarnings().some((w: any) => /summits, assemblies and votes/.test(w.message)) && EC.igoListEnds() >= '2027-12-01', 'the list as it stands runs well past the next 60 days, so the audit is quiet about it', EC.igoListEnds());
const ids = igoList.map((d: any) => d.id);
ok(new Set(ids).size === ids.length && igoList.every((d: any) => /^https:\/\//.test(d.url) && /^\d{4}-\d{2}-\d{2}$/.test(d.start) && (!d.end || d.end >= d.start) && ['official-curated', 'to-verify'].includes(d.basis) && /^\d{4}-\d{2}-\d{2}$/.test(d.checked)), 'every hand-kept meeting has its own id, a source address, the day it was checked, an end on or after its start and a label for how sure the date is', igoList.filter((d: any) => !/^https:\/\//.test(d.url) || (d.end && d.end < d.start) || !d.checked).map((d: any) => d.id));
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
ok(igoList.filter((d: any) => /^euco-/.test(d.id)).every((d: any) => weekday(d.start) === 4 && weekday(d.end) === 5) && igoList.find((d: any) => d.id === 'euco-2026-12')?.start === '2026-12-17', 'European Council meetings run Thursday to Friday, as the Council plans them (December 2026: the 17th and 18th)', igoList.filter((d: any) => /^euco-/.test(d.id)).map((d: any) => `${d.start}–${d.end}`));
const far = EC.scheduleWarnings(420).filter((w: any) => !/its page lists|does not list/.test(w.message));
const ecbWarn = far.find((w: any) => /European Central Bank/.test(w.message)), jpnWarn = far.find((w: any) => /Bank of Japan/.test(w.message));
ok(EC.scheduleWarnings().filter((w: any) => w.severity === 'warning').length === 0 && far.length === EC.BANK_SCHEDULES.length, 'the audit judges each schedule by its hand-checked list', far.map((w: any) => w.message));
ok(ecbWarn?.severity === 'info' && /hand-checked schedule ends 2027-10-28; later dates, to 2027-12-16/.test(ecbWarn.message) && jpnWarn?.severity === 'info', 'a list the page extends (a chain of vouched readings) is a note, not a warning', [ecbWarn, jpnWarn]);

await reseed('XM', [...ecb, '2027-12-16']); // the day after: the page no longer lists the meeting of 5 November
await EC.buildCalendar();
ok(event('cb:XM:2026-11-05')?.basis === 'official-page', 'a meeting the page dropped once it was held stays on the calendar for the look-back window', event('cb:XM:2026-11-05'));
ok(/^1 meeting still to come in 2026 on the bank’s page \(read 2026-11-18\)/.test(event('cb:XM:2026-12-17')?.note || '') && /^8 meetings in 2026 on the bank’s page/.test(event('cb:JPN:2026-12-18')?.note || ''),
  'a page that lists upcoming meetings only (the ECB’s) says how many are still to come this year, not that the year has one; a page with the whole year gives its count', [event('cb:XM:2026-12-17')?.note, event('cb:JPN:2026-12-18')?.note]);
const keep = { XM: sched('XM').dates, GBR: sched('GBR').dates };
sched('XM').dates = []; sched('GBR').dates = []; // as if nobody had extended the hand-checked lists
CH.kvSet('econ:bank-page-memory:GBR', { vouched: [], held: [] }); // and the Bank of England page had never been read before
await reseed('XM', [...ecb, '2027-12-16']); await reseed('GBR', boe);
await EC.buildCalendar();
ok(event('cb:XM:2027-02-04')?.basis === 'official-page', 'with no checked date left, a reading that continues one vouched for earlier is still trusted', event('cb:XM:2027-02-04')?.basisNote);
ok(event('cb:GBR:2027-02-04')?.basis === 'page-unconfirmed' && /confirm on the bank/.test(event('cb:GBR:2027-02-04').basisNote), 'a reading nothing ever vouched for is shown as unconfirmed', event('cb:GBR:2027-02-04'));
ok(EC.scheduleWarnings(420).some((w: any) => /Bank of England/.test(w.message) && w.severity === 'warning' && /nothing left to compare/.test(w.message)), 'and the audit asks for checked dates to compare it with (the chain broke)');
sched('XM').dates = keep.XM; sched('GBR').dates = keep.GBR;
// The ECB's page unreadable for 10 days: its vouched future dates stay, labelled "as read on".
routes.set('https://www.ecb.europa.eu/', { status: 500, body: 'down' });
await reseed('XM', [...ecb, '2027-12-16'], new Date(Date.now() - 10 * 86400_000).toISOString());
CACHE.retryFailedNow();
await EC.buildCalendar();
const asRead = event('cb:XM:2027-02-04');
ok(asRead?.basis === 'official-page' && /^As read on 20\d\d-\d\d-\d\d: the bank’s page could not be read since/.test(asRead.note || '') && /As read from the bank’s published schedule on/.test(asRead.basisNote) && EC.calendarStatus().errors.some((m: string) => /European Central Bank: its schedule page has not been readable since/.test(m)),
  'an ECB page unreadable for 10 days: its last vouched dates stay on the calendar, labelled “as read on <date>”, and the status says so', [asRead?.basis, asRead?.note, asRead?.basisNote]);
ok(event('cb:XM:2026-12-17')?.basis === 'official-curated', 'a checked date is shown from the checked list meanwhile, not as read live');
routes.delete('https://www.ecb.europa.eu/');
// The terminal was switched off over a meeting only the page had: afterwards the page no longer lists it.
moveClock(74); // to 31 January 2027
await reseed('XM', ['2027-02-04', '2027-04-29', '2027-10-28', '2027-12-16']);
await EC.buildCalendar();
moveClock(5); // to 5 February, the day after the meeting
await reseed('XM', ['2027-04-29', '2027-10-28', '2027-12-16']);
await EC.buildCalendar();
ok(event('cb:XM:2027-02-04')?.basis === 'official-page', 'a meeting held while the terminal was off for a few days is still listed afterwards', EC._test.bankEvents().filter((e: any) => e.id.startsWith('cb:XM:')).map((e: any) => e.id));
moveClock(60); // to 6 April: the March meeting was last seen on a page months before it
ok(!event('cb:XM:2027-03-18'), 'but a date last seen on the page long before its day is not assumed to have been held', EC._test.bankEvents().filter((e: any) => e.id.startsWith('cb:XM:')).map((e: any) => e.id));
moveClock(-139);
await reseed('XM', ['2026-11-05', ...ecb, '2027-12-16']);

// ───────────────────────── Meetings: the Parliament's data, the World Bank's page, the news, Wikidata ─────────────────────────
console.log('Meetings from the European Parliament’s open data and the World Bank’s page');
const RC = await imp('server/releaseCalendars.ts');
routes.set('https://data.europarl.europa.eu/api/v2/meetings?year=2026', { file: 'ep-meetings-2026.json', type: 'application/ld+json' });
routes.set('https://data.europarl.europa.eu/api/v2/meetings?year=2027', { status: 204 });
routes.set('https://www.worldbank.org/en/meetings/splash/about', { file: 'wb-meetings.htm' });
const ctx = () => ({ reason: 'manual', now: Date.now(), gapMs: 0, maxAgeSec: 86000 });
await RC._test.runReader(RC.READERS.find((r: any) => r.id === 'ep'), ctx());
await RC._test.runReader(RC.READERS.find((r: any) => r.id === 'wb-meetings'), ctx());
let igoAll = EC._test.igoEvents();
const plen = igoAll.find((e: any) => e.id === 'igo:ep-plenary-2026-12-14-sxb'), wb29 = igoAll.find((e: any) => e.id === 'igo:imf-wb-annual-2029'), wb27 = igoAll.find((e: any) => e.id === 'igo:imf-wb-spring-2027');
ok(plen?.basis === 'official-live' && /European Parliament open data/.test(plen.basisNote) && /matches the hand-kept list/.test(plen.basisNote) && igoAll.filter((e: any) => e.id === 'igo:ep-plenary-2026-12-14-sxb').length === 1, 'a part-session the Parliament’s data lists is shown from it (official), and the hand-kept row only confirms it', plen?.basisNote);
ok(wb29?.basis === 'official-live' && /Abu Dhabi/.test(wb29.title) && wb27?.basis === 'official-live' && /matches the hand-kept list/.test(wb27.basisNote) && igoAll.some((e: any) => e.id === 'igo:imf-wb-spring-2028'), 'the World Bank’s page gives the 2027, 2028 and 2029 Spring and Annual Meetings; the hand-kept 2027 rows are confirmed, no longer “to verify”', [wb27?.basis, wb29?.title]);
ok(igoAll.find((e: any) => e.id === 'igo:ep-plenary-2027-01-18-sxb')?.basis === 'official-curated', 'a 2027 part-session (the Parliament has not loaded 2027: “no content”) is shown from the hand-kept list meanwhile');
// The hand-kept list disagrees with the Parliament's data: the data wins, the disagreement is recorded once.
const shifted = EC.IGO_EVENTS.find((d: any) => d.id === 'ep-plenary-2026-11-23-sxb'); const was = { ...shifted };
Object.assign(shifted, { id: 'ep-plenary-2026-11-24-sxb', start: '2026-11-24', end: '2026-11-27' });
EC.IGO_EVENTS.push({ id: 'ep-plenary-2026-10-12-sxb', title: 'European Parliament plenary — Strasbourg (votes)', placeIds: ['igo:eu'], start: '2026-10-12', end: '2026-10-15', base: 4, baseWhy: 'Parliament voting session', url: 'https://www.europarl.europa.eu/plenary/en/home.html', basis: 'official-curated', checked: '2026-11-29' });
igoAll = EC._test.igoEvents(); EC._test.igoEvents();
const live1123 = igoAll.find((e: any) => e.id === 'igo:ep-plenary-2026-11-23-sxb'), ghost = igoAll.find((e: any) => e.id === 'igo:ep-plenary-2026-10-12-sxb');
ok(live1123?.basis === 'official-live' && /the hand-kept list has 24–27 November 2026 — out of date/.test(live1123.basisNote) && !igoAll.some((e: any) => e.id === 'igo:ep-plenary-2026-11-24-sxb') && changesOf("key LIKE 'data:calendar:igo:ep-plenary-2026-11-24-sxb:%'").length === 1,
  'a hand-kept part-session on other days than the Parliament’s data: the data’s days are shown, and one “data” change says the row is out of date', live1123?.basisNote);
ok(ghost?.basis === 'to-verify' && /does not list this meeting/.test(ghost.basisNote) && changesOf("key = 'data:calendar:igo:ep-plenary-2026-10-12-sxb:missing'").length === 1, 'a hand-kept part-session in a year the data covers but does not list: “to verify”, recorded once', ghost?.basisNote);
Object.assign(shifted, was); EC.IGO_EVENTS.pop();

console.log('Meeting dates reported in the trusted news');
const NR = await imp('server/newsroom.ts');
const MS = await imp('server/meetingSignals.ts');
// Each pair of outlets shares one publication time: which second a story lands in must not decide which outlet
// is named first (on a slow disk, a run between two stories can carry the second one into the next second).
const rss = (title: string, link: string, pub = new Date().toUTCString()) => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>${title}</title><link>${link}</link><pubDate>${pub}</pubDate><description>${title}.</description></item></channel></rss>`;
NR._test.clear();
const opecPub = new Date().toUTCString();
const none = await MS.runMeetingSignals({ now: Date.now() });
ok(none.recorded === 0 && CH.kvGet('seen:meeting-signals', null) === null, 'a run before the newsroom holds any story (the news not read yet) does not take “nothing reported” as the first state', CH.kvGet('seen:meeting-signals', null));
NR._test.ingest({ id: 'check-reuters', name: 'Reuters', url: 'https://www.reuters.com/x', topic: 'world', publisherId: 'reuters', kind: 'publisher' }, rss('OPEC+ to meet on 4 January to decide on February output', 'https://www.reuters.com/business/energy/opec-meet-4-january-2026-11-18/', opecPub));
const one = await MS.runMeetingSignals({ now: Date.now() });
ok(MS.meetingSignals().length === 0 && one.recorded === 0, 'one trusted story “OPEC+ to meet on 4 January”: not enough, nothing is listed', [MS.meetingSignals(), one]);
NR._test.ingest({ id: 'check-ap', name: 'Associated Press', url: 'https://apnews.com/x', topic: 'world', publisherId: 'ap', kind: 'publisher' }, rss('OPEC+ ministers to meet on Jan. 4 as oil prices slide', 'https://apnews.com/article/opec-oil-meeting-january', opecPub));
const two = await MS.runMeetingSignals({ now: Date.now() });
const sig = MS.meetingSignals();
ok(sig.length === 1 && sig[0].date === '2027-01-04' && sig[0].org === 'opec-plus' && sig[0].outlets.length === 2 && MS.reportedBy(sig[0]) === 'Reuters and Associated Press', 'a second trusted outlet: one OPEC+ meeting on 4 January 2027 (the next 4 January after the stories), reported by Reuters and Associated Press', sig);
const opecEv = EC._test.igoEvents().find((e: any) => e.id === 'igo:rep-opec-plus-2027-01-04');
ok(opecEv?.basis === 'reported' && /Reported by Reuters and Associated Press/.test(opecEv.basisNote) && opecEv.sourceId === 'trusted-news' && opecEv.importance >= 7, 'the calendar lists it once, labelled “reported”, with the outlets named', opecEv);
ok(MS.datesIn('G7 leaders will hold their summit in Evian from June 14-16, 2027', '2026-11-18').some((d: any) => d.org === 'g7' && d.date === '2027-06-14' && d.end === '2027-06-16') && !MS.datesIn('OPEC+ output to stay flat until March 31', '2026-11-18').length && !MS.datesIn('Trade talks on 4 January', '2026-11-18').length,
  'dates are read only from a sentence that names the organiser and a meeting, after “on”, “for” or “from”; a deadline is not a meeting');
const datesOf = (h: string) => MS.datesIn(h, '2026-11-18').map((d: any) => `${d.org} ${d.date}${d.end ? `..${d.end}` : ''}`).join();
ok(datesOf('OPEC+ delays meeting to Nov 30 from Nov 26') === 'opec-plus 2026-11-30' && datesOf('OPEC+ postpones policy meeting to Dec 7 from Dec 3, sources say') === 'opec-plus 2026-12-07' && datesOf('EU leaders summit moved to December 18 from December 11') === 'euco 2026-12-18' && datesOf('Summit of NATO leaders postponed from July 7 to July 14') === 'nato 2027-07-14',
  'a meeting that was moved is listed on its new date (after “to”), never on the old one (after “from”)', [datesOf('OPEC+ delays meeting to Nov 30 from Nov 26'), datesOf('EU leaders summit moved to December 18 from December 11'), datesOf('Summit of NATO leaders postponed from July 7 to July 14')]);
ok(datesOf('OPEC+ meeting ends with output hike from Jan. 1') === '' && datesOf('OPEC+ agrees to extend cuts from April 1 at ministerial meeting') === '' && datesOf('G7 summit to be held in Evian from June 14 to 16') === 'g7 2027-06-14..2027-06-16',
  'a single date after “from” is when a decision applies (an output hike from 1 January), not a meeting; a range after “from” is the meeting', [datesOf('OPEC+ meeting ends with output hike from Jan. 1'), datesOf('G7 summit to be held in Evian from June 14 to 16')]);
const firstNews = changesOf("key = 'reported:rep-opec-plus-2027-01-04'");
await MS.runMeetingSignals({ now: Date.now() });
ok(one.recorded === 0 && two.recorded === 1 && firstNews.length === 1 && firstNews[0].kind === 'igo' && changesOf("key LIKE 'reported:%'").length === 1, 'the first run set the baseline (nothing reported then, a real state); the date reported later is one “igo” change, and the next run adds none', [one.recorded, two.recorded, firstNews[0]?.title]);
const eucoPub = new Date().toUTCString();
NR._test.ingest({ id: 'check-afp', name: 'Agence France-Presse', url: 'https://www.afp.com/x', topic: 'world', publisherId: 'afp', kind: 'publisher' }, rss('European Council summit set for March 18-19 in Brussels', 'https://www.afp.com/en/news/eu-summit-march', eucoPub));
NR._test.ingest({ id: 'check-dpa', name: 'dpa', url: 'https://www.dpa-international.com/x', topic: 'world', publisherId: 'dpa', kind: 'publisher' }, rss('EU leaders to meet for summit on March 18 in Brussels', 'https://www.dpa-international.com/eu-summit', eucoPub));
const three = await MS.runMeetingSignals({ now: Date.now() });
const euco = changesOf("key = 'reported:rep-euco-2027-03-18'");
ok(three.recorded === 1 && euco.length === 1 && euco[0].kind === 'igo' && /Reported: European Council summit/.test(euco[0].title), 'another newly reported meeting becomes one more “igo” change', [three, euco[0]?.title]);
const eucoMar = EC._test.igoEvents().filter((e: any) => /European Council/.test(e.title) && e.start.startsWith('2027-03'));
ok(eucoMar.length === 1 && eucoMar[0].id === 'igo:euco-2027-03' && /also reported by Agence France-Presse and dpa/.test(eucoMar[0].basisNote), 'a reported date for a meeting the list already has is not listed twice: the entry notes that the news agrees', eucoMar.map((e: any) => [e.id, e.basisNote]));
// APEC has no record in the curated web: a reported APEC summit takes the organization the web knows by that name (from Wikidata), and none while it is not loaded.
const GR = await imp('server/graph.ts');
const apecBefore = MS.organiserPlaces('apec');
GR.upsertEntity({ id: 'igo:check-apec', type: 'igo', name: 'Asia-Pacific Economic Cooperation', depth: 'live', aliases: ['APEC'] });
const apecAfter = MS.organiserPlaces('apec'); GR.entities.delete('igo:check-apec');
ok(apecBefore.length === 0 && apecAfter.join() === 'igo:check-apec' && MS.organiserPlaces('opec-plus').join() === 'igo:opec-plus,igo:opec', 'an organiser’s places are its records in the web: APEC’s once the organizations connector has loaded it, never an id nothing answers to', [apecBefore, apecAfter, MS.organiserPlaces('opec-plus')]);
{ // A meeting date only headlines found late give: the first news run after three days off found two
// trusted headlines of two days before (both marked late). One change, one importance lower, saying it was
// found late, dated by the earlier headline; with one current headline as well, it is news as it happens.
const rssAt = (title: string, link: string, at: number) => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>${title}</title><link>${link}</link><pubDate>${new Date(at).toUTCString()}</pubDate><description>${title}.</description></item></channel></rss>`;
const reutersF = { id: 'check-reuters', name: 'Reuters', url: 'https://www.reuters.com/x', topic: 'world', publisherId: 'reuters', kind: 'publisher' }, apF = { id: 'check-ap', name: 'Associated Press', url: 'https://apnews.com/x', topic: 'world', publisherId: 'ap', kind: 'publisher' };
const offSince = new Date(Date.now() - 3 * 86400_000).toISOString(), twoDays = Math.floor((Date.now() - 2 * 86400_000) / 1000) * 1000;
const lateMark = { since: offSince, before: Date.now() - 30 * 60_000 };
NR._test.ingest(reutersF, rssAt('G20 leaders to hold their summit on December 14 in Miami', 'https://www.reuters.com/world/g20-summit-december-14/', twoDays), lateMark);
NR._test.ingest(apF, rssAt('G20 summit set for Dec. 14 as leaders head to Miami', 'https://apnews.com/article/g20-summit-miami-december', twoDays + 3600_000), lateMark);
const lateRun = await MS.runMeetingSignals({ now: Date.now() });
const g20 = changesOf("key LIKE 'reported:rep-g20-%'");
ok(lateRun.recorded === 1 && g20.length === 1 && g20[0].importance === 4 && /Found after the terminal was not running, since /.test(g20[0].detail || '') && Date.parse(g20[0].at) === twoDays,
  'a meeting dated only by headlines found late: one change, importance 4, saying it was found late, dated by its earliest headline', g20.map((c: any) => [c.key, c.importance, c.at, c.detail]));
NR._test.ingest(reutersF, rssAt('BRICS leaders to meet for summit on January 20 in New Delhi', 'https://www.reuters.com/world/brics-summit-january-20/', twoDays), lateMark);
NR._test.ingest(apF, rssAt('BRICS summit on Jan. 20 confirmed by India', 'https://apnews.com/article/brics-summit-january', Date.now() - 3600_000));
const curRun = await MS.runMeetingSignals({ now: Date.now() });
const brics = changesOf("key LIKE 'reported:rep-brics-%'");
ok(curRun.recorded === 1 && brics.length === 1 && brics[0].importance === 5 && !/Found after|Found late/.test(brics[0].detail || '') && Date.parse(brics[0].at) === twoDays,
  'with one current headline as well, it is news as it happens: importance 5, no late note (still dated by its earliest headline)', brics.map((c: any) => [c.key, c.importance, c.at, c.detail]));
}

{ // The calendar on phones: the result column's width is a class's, and at 760 px and below the result goes under the event.
  const calTsx = fs.readFileSync('src/pages/EconCalendar.tsx', 'utf8'), css = fs.readFileSync('src/styles.css', 'utf8');
  ok(!/style=\{\{ (minWidth|width): \d+ \}\}/.test(calTsx.slice(calTsx.indexOf('calTable'))) && /className="small calResult"/.test(calTsx) && /\.calTable td\.calResult \{ min-width: 200px; \}/.test(css)
    && /@media \(max-width: 760px\) \{\n  \.calTable, \.calTable tbody \{ display: block; \}\n  \.calTable tr \{ display: grid;[^\n]*\n[\s\S]*?\.calTable td\.calResult \{ grid-column: 3; min-width: 0;/.test(css),
  'the calendar’s columns take their widths from classes, and on phones the result goes under the event (no sideways scroll)');
}

{ // The Data page on phones: the audit's category buttons carry labels such as 'Hand-entered schedule ends soon, has a gap or disagrees
  // with its source' (wider than a 390 px screen on one line). A button is never wider than its row: the label wraps inside it. The rule
  // comes before the touch-screen rule of the same weight, so touch screens keep their taller buttons.
  const dataTsx = fs.readFileSync('src/pages/DataPage.tsx', 'utf8'), css = fs.readFileSync('src/styles.css', 'utf8');
  const rule = /\n\.auditChips > \.btn \{ ([^}]*)\}/.exec(css), touch = css.indexOf('@media (pointer: coarse)');
  ok(/<div className="chips auditChips"[^>]*>\s*<button className=\{`btn sm\$\{!cat/.test(dataTsx) && !!rule && /max-width: 100%;/.test(rule[1]) && /white-space: normal;/.test(rule[1]) && /height: auto;/.test(rule[1])
    && /min-height: 26px;/.test(rule[1]) && touch > 0 && rule.index < touch,
  'the Data page’s audit category buttons wrap a long label inside the button on phones (no sideways scroll), touch screens keeping their taller buttons', rule?.[0] ?? 'no .auditChips rule');
}
// ───────────────────────── Wikidata meetings ─────────────────────────
console.log('Meetings of the web’s organizations, from Wikidata');
const EV = await imp('server/web/events.ts');
const q = EV.eventsQuery(['Q7184', 'Q458'], '2026-10-04', '2027-12-13');
ok(/VALUES \?org \{ wd:Q7184 wd:Q458 \}/.test(q) && /wdt:P664/.test(q) && /"2026-10-04T00:00:00Z"\^\^xsd:dateTime/.test(q) && /wikibase:timePrecision \?startPrec/.test(q), 'the query is built from the organizations in the web, and asks how precise each date is', q.slice(0, 160));
ok(/\{ \?ev wdt:P31 \?cls \. \?cls wdt:P664\|wdt:P361 \?org \. \}/.test(q), 'it also finds an event whose class the organization organizes (P31): upcoming summits are often linked only that way', q);
const W = 'http://www.wikidata.org/entity/';
const at = (d: string, precision = 11) => ({ start: { value: `${d}T00:00:00Z` }, startPrec: { value: String(precision) } });
const rows = [
  { ev: { value: `${W}Q1001` }, evLabel: { value: '2027 NATO summit' }, ...at('2027-07-07'), end: { value: '2027-07-08T00:00:00Z' }, endPrec: { value: '11' }, org: { value: `${W}Q7184` }, country: { value: `${W}Q43` }, locLabel: { value: 'Ankara' } },
  { ev: { value: `${W}Q1001` }, evLabel: { value: '2027 NATO summit' }, ...at('2027-07-07'), org: { value: `${W}Q7184` }, locLabel: { value: 'Q99999' } },
  { ev: { value: `${W}Q1002` }, evLabel: { value: 'Q1002' }, ...at('2027-03-01'), org: { value: `${W}Q7184` } },
  { ev: { value: `${W}Q1003` }, evLabel: { value: '2027 ministerial conference' }, ...at('2027-01-01', 9), org: { value: `${W}Q7184` } },
  { ev: { value: `${W}Q1004` }, evLabel: { value: 'A meeting of a body outside the web' }, ...at('2027-05-04'), org: { value: `${W}Q999999` }, country: { value: `${W}Q43` } },
  { ev: { value: `${W}Q1007` }, evLabel: { value: 'Spring session, date not set' }, ...at('2027-03-01', 10), org: { value: `${W}Q7184` } },
  { ev: { value: `${W}Q1008` }, evLabel: { value: 'New Year council' }, ...at('2027-01-01'), end: { value: '2027-02-01T00:00:00Z' }, endPrec: { value: '10' }, org: { value: `${W}Q7184` } },
  // The 2026 G20 summit as Wikidata links it on 2026-11-30: only "instance of G20 summit" (Q26805735), which the G20 (Q19771) organizes.
  { ev: { value: `${W}Q136595417` }, evLabel: { value: '2026 G20 Doral summit' }, ...at('2026-12-14'), end: { value: '2026-12-15T00:00:00Z' }, endPrec: { value: '11' }, org: { value: `${W}Q19771` }, country: { value: `${W}Q30` } },
];
const places: Record<string, string> = { Q7184: 'igo:nato', Q43: 'country:TUR', Q19771: 'igo:g20', Q30: 'country:USA' };
const evs = EV.parseOrgEvents(rows, (x: string) => places[x]);
const summit = evs.find((e: any) => e.qid === 'Q1001'), newYear = evs.find((e: any) => e.qid === 'Q1008'), doral = evs.find((e: any) => e.qid === 'Q136595417');
ok(evs.length === 3 && summit?.title === '2027 NATO summit' && summit.placeIds.join() === 'igo:nato,country:TUR' && summit.start === '2027-07-07' && summit.end === '2027-07-08' && summit.location === 'Ankara', 'one event per item, with its organization and host country; unnamed and unrelated items left out', evs);
ok(newYear?.start === '2027-01-01' && newYear.end === undefined && !evs.some((e: any) => e.qid === 'Q1003' || e.qid === 'Q1007'), 'a date known only to the month or year is not put on a day; a real 1 January is kept', evs.map((e: any) => [e.qid, e.start, e.end]));
ok(doral?.placeIds.includes('igo:g20') && doral.start === '2026-12-14', 'a summit linked only through its class (P31) is listed with its organization', doral);
const firstRun = EV.emitFoundMeetings([summit]);
const secondRun = EV.emitFoundMeetings([summit, newYear]);
const thirdRun = EV.emitFoundMeetings([summit, newYear]);
const found = changesOf("key LIKE 'wd-event:Q1008:%'");
ok(firstRun.baseline && secondRun.recorded === 1 && thirdRun.recorded === 0 && found.length === 1 && found[0].kind === 'igo' && found[0].importance === 3 && found[0].quality === 'community', 'a meeting Wikidata lists for the first time after the baseline is one low-importance “igo” change, once', [firstRun, secondRun, thirdRun, found[0]?.title]);

const M = (title: string, start: string, ...placeIds: string[]) => ({ title, start, placeIds });
const pairs: [boolean, any, any][] = [
  [true, M('G20 Leaders’ Summit — Miami', '2026-12-14', 'igo:g20', 'country:USA'), M('2026 G20 Miami summit', '2026-12-14', 'igo:g20')],
  [true, M('European Council summit (EU heads of government)', '2026-12-16', 'igo:eu'), M('European Council, December 2026', '2026-12-17', 'igo:eu')],
  [true, M('2027 G7 summit', '2027-06-14', 'igo:g7'), M('53rd G7 summit', '2027-06-14', 'igo:g7')],
  [true, { ...M('G20 Leaders’ Summit 2026 (US presidency)', '2026-12-14', 'igo:g20'), end: '2026-12-15' }, { ...M('G20 Leaders’ Summit — Miami', '2026-12-14', 'igo:g20', 'country:USA'), end: '2026-12-15' }],
  [false, M('European Parliament plenary — Strasbourg (votes)', '2026-12-14', 'igo:eu'), M('EU–China summit', '2026-12-15', 'igo:eu')],
  [false, M('European Council summit (EU heads of government)', '2026-12-16', 'igo:eu'), M('EU–China summit', '2026-12-15', 'igo:eu')],
  [false, { ...M('European Parliament plenary — Strasbourg (votes)', '2026-12-14', 'igo:eu'), end: '2026-12-17' }, { ...M('European Council summit (EU heads of government)', '2026-12-17', 'igo:eu'), end: '2026-12-18' }],
  [false, M('APEC Economic Leaders’ Meeting — Shenzhen', '2026-11-18', 'country:CHN'), M('SCO ministerial conference', '2026-11-19', 'igo:sco', 'country:CHN')],
  [false, M('G20 Leaders’ Summit — Miami', '2026-12-14', 'igo:g20', 'country:USA'), M('UN Ocean Conference', '2026-12-13', 'igo:un', 'country:USA')],
  [false, M('G20 Leaders’ Summit — Miami', '2026-12-14', 'igo:g20'), M('G20 Leaders’ Summit — Johannesburg', '2027-11-20', 'igo:g20')],
];
ok(pairs.every(([same, a, b]) => EC.sameMeeting(a, b) === same && EC.sameMeeting(b, a) === same), 'two entries are one meeting with an organization in common, close dates and matching titles — or overlapping dates and the organization’s own name in both; a shared host country or week is not enough', pairs.filter(([same, a, b]) => EC.sameMeeting(a, b) !== same).map(([, a, b]) => [a.title, b.title]));

const g20 = EC.IGO_EVENTS.find((d: any) => d.id === 'g20-2026'), euco26 = EC.IGO_EVENTS.find((d: any) => d.id === 'euco-2026-12');
const wd = (qid: string, title: string, start: string, end: string | undefined, ...placeIds: string[]) => ({ qid, title, start, end, placeIds, url: `https://www.wikidata.org/wiki/${qid}` });
EV.setOrgEventsForTest([summit,
  wd('Q1005', '2026 G20 Miami summit', g20.start, g20.end, 'igo:g20'),
  wd('Q1006', 'OSCE Ministerial Council', '2026-12-03', undefined, 'igo:osce'),
  wd('Q1010', 'European Council, December 2026', '2026-12-16', '2026-12-17', 'igo:eu'), // a day off the checked dates
  wd('Q1011', 'EU–China summit', '2026-12-15', undefined, 'igo:eu', 'country:CHN'),
  { ...wd('Q1012', '2027 G7 summit', '2027-06-14', '2027-06-16', 'igo:g7'), location: 'Évian-les-Bains' },
  { ...wd('Q1013', '53rd G7 summit', '2027-06-14', '2027-06-16', 'igo:g7'), location: 'Évian-les-Bains' }]);
const igo = EC._test.igoEvents();
const nato = igo.find((e: any) => e.id === 'igo:wd-Q1001'), osce = igo.find((e: any) => e.id === 'igo:wd-Q1006'), g20c = igo.find((e: any) => e.id === 'igo:g20-2026'), eucoC = igo.find((e: any) => e.id === 'igo:euco-2026-12');
ok(nato?.basis === 'reference-live' && nato.title === '2027 NATO summit — Ankara' && nato.sourceId === 'wikidata', 'a summit only Wikidata has is added and labelled as from Wikidata', nato);
ok(osce?.basis === 'reference-live' && nato.importance === 5 && osce.importance === 4 && igo.filter((e: any) => e.basis === 'reference-live').every((e: any) => e.importance <= 5), 'Wikidata-only meetings are graded by their title alone: a summit above a ministerial meeting, none above 5', [nato?.importance, osce?.importance]);
ok(!igo.some((e: any) => e.id === 'igo:wd-Q1005') && /Wikidata has the same dates/.test(g20c?.basisNote || ''), 'a meeting the checked list already has is not doubled; the checked entry notes that Wikidata agrees', g20c?.basisNote);
ok(!igo.some((e: any) => e.id === 'igo:wd-Q1010') && /Wikidata has 16–17 December 2026/.test(eucoC?.basisNote || '') && euco26.start === '2026-12-17' && eucoC?.start === euco26.start, 'where Wikidata gives other dates for it, the entry says so instead of claiming agreement, and keeps its own dates', eucoC?.basisNote);
ok(igo.some((e: any) => e.id === 'igo:wd-Q1011') && !igo.filter((e: any) => /plenary/i.test(e.title)).some((e: any) => /Wikidata/.test(e.basisNote || '')), 'another meeting of the same organization in the same week is listed in its own right', igo.filter((e: any) => /plenary|China/.test(e.title)).map((e: any) => [e.id, e.basisNote]));
ok(igo.filter((e: any) => /G7 summit/.test(e.title)).length === 1, 'two Wikidata items for one summit are listed once', igo.filter((e: any) => /G7/.test(e.title)).map((e: any) => e.id));
// The web's own curated "G20 Leaders’ Summit 2026 (US presidency)" and the calendar's G20 entry are one meeting.
const G = await imp('server/graph.ts');
G.upsertEntity({ id: 'event:check-g20', type: 'event', name: 'G20 Leaders’ Summit 2026 (US presidency)', depth: 'curated', attrs: { category: 'summit', date: '2026-12-14', endDate: '2026-12-15' } });
G.setLiveRels('check-updates', [{ from: 'event:check-g20', to: 'igo:g20', type: 'affects', sourceId: 'igo-calendars' }]);
await EC.buildCalendar();
const g20s = EC.calendarFor({ from: '2026-12-14', to: '2026-12-15', kinds: ['igo'] }).filter((e: any) => /G20/.test(e.title));
ok(g20s.length === 1, 'the G20 summit is listed once (the web’s curated event and the calendar’s entry overlap and both name the G20)', g20s.map((e: any) => e.id));
ok(EC.calendarSourceIds().includes('wikidata') && EC.calendarSourceIds().includes('ep-open-data') && EC.calendarSourceIds().includes('trusted-news'), 'the calendar’s sources include Wikidata, the Parliament’s data and the news, so the audit can check each is listed');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll update checks passed');
process.exit(failures ? 1 : 0);
