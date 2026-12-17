// Offline checks for data quality and concurrency: the per-host network gate (limits, gaps,
// Retry-After, circuit breaker, readable errors) against local HTTP servers, the World Bank vs
// IMF agreement checks — the comparison rules, and runs against a seeded cache — and the early
// retries of the live-data chain and of a connector whose run failed (the scheduler's ladder).
// Run: npm run check:quality
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
// A fixed clock, 1 December 2026, after the seeded World Bank and IMF figures: the check gives the same answer whatever day it runs (scripts/clock.mts).
const CLOCK = (await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-quality-check-'));
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const seed = (key: string, payload: unknown) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), payload }));
};

const N = await imp('server/net.ts');
const CACHE = await imp('server/cache.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const attempt = async (p: Promise<any>): Promise<{ res?: any; err?: any }> => { try { return { res: await p }; } catch (err) { return { err }; } };
const health = (host: string) => N.hostHealth().find((h: any) => h.host === host);
/** A local server on its own port, so with its own gate. */
async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void) {
  let n = 0;
  const srv = http.createServer((req, res) => handler(req, res, ++n));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/`, host: `127.0.0.1:${port}`, hits: () => n, close: () => { srv.closeAllConnections(); srv.close(); } };
}

// ───────────────────────── Network gate ─────────────────────────
console.log('Network gate: limits');
{
  let active = 0, peak = 0;
  const s = await serve((_q, res) => { active++; peak = Math.max(peak, active); setTimeout(() => { active--; res.end('ok'); }, 100); });
  N.setHostPolicy(s.host, { concurrency: 2 });
  const t0 = Date.now();
  const out = await Promise.all(Array.from({ length: 6 }, () => N.netFetch(s.url).then((r: Response) => r.text())));
  ok(peak === 2 && out.every((x) => x === 'ok'), 'at most 2 requests in flight to a host limited to 2', { peak });
  ok(Date.now() - t0 >= 280, 'six 100 ms requests, two at a time, take three rounds', Date.now() - t0);
  s.close();
}
console.log('Live data: a failed run is tried again');
{
  // The live-data chain is a job of the scheduler (server/schedule.ts): its retries come from the one
  // ladder, on a pinned clock here, so nothing waits for real minutes and no other job runs.
  const A = await imp('server/augment.ts');
  const SC = await imp('server/schedule.ts');
  SC._test.only(['live-data']);
  const T0 = Date.now(); SC._test.pin(T0);
  const retryIn = () => Date.parse(A.liveRetryAt()) - SC._test.now();
  const step = async () => { await SC._test.tick(Date.parse(A.liveRetryAt())); await SC._test.idle(); };
  let calls = 0; const runs: string[] = [];
  const flaky = async () => { calls++; if (calls <= 2) throw new Error('429 from en.wikipedia.org'); return { detail: 'loaded', fetchedAt: new Date().toISOString(), stale: false }; };
  A._liveTest.steps([['test-step', 'wikipedia-conflicts', flaky]]);
  A.onLiveRefresh((r: { ok: number; failed: number }) => runs.push(r.failed ? 'failed' : 'ok'));
  A.startLiveData();
  await SC.runJobNow('live-data');
  ok(runs.join() === 'failed' && retryIn() === 5 * 60_000, 'a run with a failed step is tried again 5 minutes later', { runs, inMin: retryIn() / 60_000 });
  await step();
  ok(runs.join() === 'failed,failed' && retryIn() === 15 * 60_000, 'failing again: the next try is 15 minutes later', { runs, inMin: retryIn() / 60_000 });
  await step();
  ok(runs.join() === 'failed,failed,ok' && !A.liveRetryAt(), 'it is tried again until it works, and then no more', { runs, at: A.liveRetryAt() });
  const st = A.liveStatus['test-step'];
  ok(st?.ok === true && st.detail === 'loaded', 'the step reads as loaded once a retry works', st);
  // Always failing: 5, 15 and 45 minutes, then every 3 hours (a quarter of its 12 hours) until it works.
  let n = 0; A._liveTest.steps([['test-step', 'wikipedia-conflicts', async () => { n++; throw new Error('offline'); }]]);
  await SC.runJobNow('live-data');
  const waits: number[] = [];
  for (let i = 0; i < 4; i++) { waits.push(retryIn() / 60_000); await step(); }
  ok(n === 5 && waits.join() === '5,15,45,180', 'a step that keeps failing is tried after 5, 15 and 45 minutes, then every 3 hours', { n, waits });
  // A run on an older copy counts as not fresh: tried again too.
  A._liveTest.steps([['test-step', 'wikipedia-conflicts', async () => ({ detail: 'old copy', fetchedAt: '2026-01-01T00:00:00Z', stale: true })]]);
  await SC.runJobNow('live-data');
  ok(retryIn() === 5 * 60_000, 'a run that only had an older copy is tried again as well', A.liveRetryAt());
  A._liveTest.steps([['test-step', 'wikipedia-conflicts', async () => ({ detail: 'fresh', fetchedAt: new Date().toISOString(), stale: false })]]);
  await SC.runJobNow('live-data');
  ok(!A.liveRetryAt() && Date.parse(SC.jobStatus('live-data').nextAt) - SC._test.now() === 12 * 3600_000, 'a fresh run cancels the pending retry: next run 12 hours later', SC.jobStatus('live-data').nextAt);
  // "Last new information": a run that leaves the web as it was brings nothing new; a changed link does.
  const newAt = SC.jobStatus('live-data').lastNewAt;
  SC._test.pin(SC._test.now() + 60_000); await SC.runJobNow('live-data');
  ok(newAt && SC.jobStatus('live-data').lastNewAt === newAt, 'a run that leaves every live link and election as it was is not new information', [newAt, SC.jobStatus('live-data').lastNewAt]);
  const Gq = await imp('server/graph.ts');
  Gq.setLiveRels('wp-conflicts', [{ from: 'country:USA', to: 'country:CAN', type: 'borders', sourceId: 'wikipedia-conflicts' }]);
  SC._test.pin(SC._test.now() + 60_000); await SC.runJobNow('live-data');
  ok(SC.jobStatus('live-data').lastNewAt === new Date(SC._test.now()).toISOString(), 'a run after which a live link differs is', SC.jobStatus('live-data').lastNewAt);
  Gq.setLiveRels('wp-conflicts', []);
  A._liveTest.steps(null);
  SC._test.only(null); SC._test.unpin();
}
console.log('Network gate: urgent requests');
{
  // One at a time: a slow ordinary request is running and two more wait. An urgent request starts
  // at once on the reserved slot; a second urgent one waits for an urgent slot and still goes before
  // the ordinary ones; the reserved slot is never used by an ordinary request.
  const log: string[] = []; let active = 0, peak = 0;
  const s = await serve((q, res) => { active++; peak = Math.max(peak, active); log.push(`start ${q.url}`); setTimeout(() => { active--; log.push(`end ${q.url}`); res.end('ok'); }, q.url === '/slow' ? 400 : 60); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0 });
  const slow = N.netFetch(s.url + 'slow').then((r: Response) => r.text());
  await sleep(30);
  const plain = [N.netFetch(s.url + 'a').then((r: Response) => r.text()), N.netFetch(s.url + 'b').then((r: Response) => r.text())];
  await sleep(10);
  const u1 = N.netFetch(s.url + 'u1', { urgent: true }).then((r: Response) => r.text());
  const u2 = N.netFetch(s.url + 'u2', { urgent: true }).then((r: Response) => r.text());
  await sleep(10);
  const busy = health(s.host);
  await Promise.all([slow, ...plain, u1, u2]);
  const at = (x: string) => log.indexOf(x);
  ok(at('start /u1') > -1 && at('start /u1') < at('end /slow'), 'an urgent request starts while a slow ordinary one runs (the reserved slot)', log);
  ok(at('start /u2') > at('end /u1') && at('start /u2') < at('start /a') && at('start /u2') < at('start /b'), 'a second urgent request waits for an urgent slot, then goes before the ordinary ones waiting', log);
  ok(peak === 2, 'never more than the limit plus the one reserved slot', { peak });
  ok(at('start /a') > at('end /slow') && at('start /b') > at('end /a'), 'ordinary requests still go one at a time, in order, and never on the reserved slot', log);
  ok(busy?.active === 2 && busy?.queued === 3, 'the health report counts the reserved slot and the urgent queue', busy);
  const idle = health(s.host);
  ok(idle?.active === 0 && idle?.queued === 0, 'every slot is given back afterwards', idle);
  s.close();
}
{
  // The reserved slot keeps the host's minimum gap.
  const starts: number[] = [];
  const s = await serve((_q, res) => { starts.push(Date.now()); setTimeout(() => res.end('ok'), 200); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 150 });
  await Promise.all([N.netFetch(s.url).then((r: Response) => r.text()), N.netFetch(s.url, { urgent: true }).then((r: Response) => r.text())]);
  ok(starts.length === 2 && starts[1] - starts[0] >= 135, 'an urgent request still keeps the minimum gap between starts', starts.slice(1).map((t, i) => t - starts[i]));
  s.close();
}
{
  const starts: number[] = [];
  const s = await serve((_q, res) => { starts.push(Date.now()); res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 4, minGapMs: 150 });
  await Promise.all(Array.from({ length: 4 }, () => N.netFetch(s.url).then((r: Response) => r.text())));
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  ok(gaps.length === 3 && gaps.every((g) => g >= 135), 'requests start at least 150 ms apart, even when four may run at once', gaps);
  s.close();
}
{
  // The gap is measured on the monotonic clock. Found when check:web, moving its pinned clock from 2 January
  // back to 31 December, left a request waiting two days and the check running after its last line.
  const s = await serve((_q, res) => res.end('ok'));
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 150 });
  await N.netFetch(s.url).then((r: Response) => r.text());
  const was = Date.now(); CLOCK.setClock(was - 2 * 86400_000);
  const t0 = performance.now();
  const got = await Promise.race([N.netFetch(s.url).then((r: Response) => r.text()).then(() => 'answered'), sleep(3000).then(() => 'held')]);
  const took = Math.round(performance.now() - t0);
  CLOCK.setClock(was + took);
  ok(got === 'answered' && took < 1000, 'the wall clock set back two days after a request does not hold the next request to that host', { got, took });
  s.close();
  if (got === 'held') process.exit(1); // the held request's timer would keep this check running for two days
}
{
  // UN Comtrade and GDELT are spaced by the gate as well (their pacers of their own measured the wall clock).
  const P = await imp('server/providers.ts');
  const realFetch = globalThis.fetch; const asked: string[] = [];
  const answer = (body: string, type: string) => new Response(body, { status: 200, headers: { 'content-type': type } });
  globalThis.fetch = (async (u: any) => {
    const url = String(u); asked.push(new URL(url).host);
    if (url.startsWith('https://comtradeapi.un.org/')) return answer('{"data":[]}', 'application/json');
    // No headline from Google News: getNews falls through to GDELT.
    if (url.startsWith('https://news.google.com/')) return answer('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Made up: no headlines</title></channel></rss>', 'application/rss+xml');
    if (url.startsWith('https://api.gdeltproject.org/')) return answer('{"articles":[]}', 'application/json');
    throw new Error(`no network in this check: ${url}`);
  }) as typeof fetch;
  // The first request is sent at once; then the gap is made short, the clock is set back two days, and the
  // next request must still be answered within a second.
  const afterClockBack = async (host: string, first: () => Promise<unknown>, next: () => Promise<unknown>) => {
    await first();
    const policy = health(host)?.policy;
    N.setHostPolicy(host, { minGapMs: 150 });
    const was = Date.now(); CLOCK.setClock(was - 2 * 86400_000);
    const t0 = performance.now();
    const got = await Promise.race([next().then(() => 'answered', (e: any) => `failed: ${e.message}`), sleep(3000).then(() => 'held')]);
    const took = Math.round(performance.now() - t0);
    CLOCK.setClock(was + took);
    if (policy) N.setHostPolicy(host, { minGapMs: policy.minGapMs });
    return { got, took, policy };
  };
  const ctUrl = (reporter: number) => `https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=${reporter}&period=2025&cmdCode=TOTAL&flowCode=X`;
  const ct = await afterClockBack('comtradeapi.un.org', () => P.ctFetch(ctUrl(1)), () => P.ctFetch(ctUrl(2)));
  const gd = await afterClockBack('api.gdeltproject.org', () => P.getNews('Made up query one'), () => P.getNews('Made up query two'));
  globalThis.fetch = realFetch;
  ok(ct.policy?.concurrency === 1 && ct.policy.minGapMs === 1500 && gd.policy?.concurrency === 1 && gd.policy.minGapMs === 6000,
    'the gate sends UN Comtrade one request at a time, 1.5 s apart, and GDELT one at a time, 6 s apart (it asks for one every 5 s)', { comtrade: ct.policy, gdelt: gd.policy });
  ok(ct.got === 'answered' && ct.took < 1000, 'UN Comtrade: the wall clock set back two days after a request does not hold the next one', ct);
  ok(gd.got === 'answered' && gd.took < 1000 && asked.filter((h) => h === 'api.gdeltproject.org').length === 2, 'GDELT (headlines when Google News has none): the wall clock set back two days does not hold the next request either', { ...gd, asked });
  if (ct.got === 'held' || gd.got === 'held') process.exit(1); // a held timer would keep this check running for two days
}
{
  // Headers at once, the rest of the answer 150 ms later: the slot is held until the answer is complete.
  let active = 0, peak = 0;
  const s = await serve((_q, res) => { active++; peak = Math.max(peak, active); res.writeHead(200, { 'Content-Type': 'text/plain' }); res.write('first,'); setTimeout(() => { active--; res.end('rest'); }, 150); });
  N.setHostPolicy(s.host, { concurrency: 1 });
  const t0 = Date.now();
  const out = await Promise.all(Array.from({ length: 4 }, () => N.netFetch(s.url).then((r: Response) => r.text())));
  ok(peak === 1 && out.every((x) => x === 'first,rest'), 'a host limited to one at a time never has two answers in progress, bodies included', { peak, out });
  ok(Date.now() - t0 >= 560, 'four answers that take 150 ms to arrive are read one after another', Date.now() - t0);
  s.close();
}
{
  const s = await serve((q, res) => {
    if (q.url === '/json') { res.writeHead(201, { 'Content-Type': 'application/json', 'X-Rows': '2' }); res.end('{"rows":[1,2]}'); }
    else if (q.url === '/gzip') { res.writeHead(200, { 'Content-Encoding': 'gzip' }); res.end(zlib.gzipSync('squeezed')); }
    else if (q.url === '/empty') { res.writeHead(204); res.end(); }
    else { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('no such thing'); }
  });
  const j: Response = await N.netFetch(`${s.url}json`);
  ok(j.ok && j.status === 201 && j.headers.get('x-rows') === '2' && j.url === `${s.url}json` && (await j.json()).rows.length === 2, 'the response handed back has the status, headers, address and JSON of the original', { status: j.status, url: j.url });
  const b: Response = await N.netFetch(`${s.url}json`);
  ok(Buffer.from(await b.arrayBuffer()).toString() === '{"rows":[1,2]}', 'its bytes can be read as a buffer');
  const z: Response = await N.netFetch(`${s.url}gzip`);
  ok((await z.text()) === 'squeezed', 'a compressed answer is unpacked once');
  const e: Response = await N.netFetch(`${s.url}empty`);
  const m: Response = await N.netFetch(`${s.url}missing`);
  ok(e.status === 204 && (await e.text()) === '' && !m.ok && m.status === 404 && (await m.text()) === 'no such thing', 'an empty answer and a 404 come back as they are', { empty: e.status, missing: m.status });
  s.close();
}

console.log('Network gate: retries');
{
  const s = await serve((_q, res, n) => { if (n === 1) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('{"ok":true}'); });
  const t0 = Date.now();
  const j = await CACHE.fetchJson(s.url);
  ok(j.ok === true && s.hits() === 2 && Date.now() - t0 >= 950, 'a 429 with Retry-After: 1 is retried after about a second', { hits: s.hits(), ms: Date.now() - t0 });
  ok(health(s.host)?.retries === 1 && health(s.host)?.state === 'ok', 'the retry is counted and the host stays healthy', health(s.host));
  s.close();
}
{
  // The pause holds the whole host: one request at a time, two sent together; the first is told
  // "429, Retry-After: 1". The other is not sent until the pause is over either.
  const hitAt: number[] = [];
  const s = await serve((_q, res, n) => { hitAt.push(performance.now()); if (n === 1) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0 });
  const both = Promise.all([N.netFetch(s.url), N.netFetch(s.url)].map((p) => p.then((r: Response) => r.status)));
  let during: any;
  for (let i = 0; i < 100 && !(during = health(s.host))?.pausedUntil; i++) await sleep(10);
  const left = during?.pausedUntil ? Date.parse(during.pausedUntil) - Date.now() : NaN; // while it lasts
  const statuses = await both;
  const gap = hitAt.length > 1 ? Math.round(hitAt[1] - hitAt[0]) : null;
  ok(statuses.every((x: number) => x === 200) && s.hits() === 3 && gap !== null && gap >= 950, 'a Retry-After waited out in one request pauses the whole host: the other request, sent with it, goes a second later too (both 200, three hits)', { statuses, hits: s.hits(), gap });
  ok(Number.isFinite(left) && left > 0 && left <= 1000 && !health(s.host)?.pausedUntil, 'the health report shows the pause while it lasts (pausedUntil), and not once it is over', { during: during?.pausedUntil, after: health(s.host)?.pausedUntil });
  s.close();
}
{
  // Two at a time, 300 ms apart: the second request is already sleeping its gap when the first is told
  // "429, Retry-After: 1". It is not sent inside the pause either, and its run backs off once its gap is over.
  const RS = await imp('server/runScope.ts');
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res, n) => { hits.push({ path: q.url || '', at: performance.now() }); if (n === 1) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 2, minGapMs: 300 });
  const second = { id: 'second', everyMs: 3600_000, startedAt: Date.now(), why: () => ({ why: 'unread', offMs: 0 }), queued: new Map<string, number>(), inFlight: 0 };
  const sent = Promise.all([N.netFetch(`${s.url}a`), RS.inRun(second, () => N.netFetch(`${s.url}b`))].map((p: Promise<Response>) => p.then((r: Response) => r.status)));
  let backedOff = false;
  for (let i = 0; i < 300 && !hits.some((h) => h.path === '/b'); i++) { backedOff ||= RS.isBackingOff(second); await sleep(10); }
  const statuses = await sent;
  const b = hits.find((h) => h.path === '/b');
  const gap = b ? Math.round(b.at - hits[0].at) : null;
  ok(statuses.every((x: number) => x === 200) && gap !== null && gap >= 950, 'a request sleeping its gap when the pause is asked for waits for the pause too (a host that takes two at a time)', { statuses, gap, hits: hits.map((h) => h.path) });
  ok(backedOff && !RS.isBackingOff(second), 'its run backs off while that request waits out the rest of the pause after its gap (it holds no slot), and not once it is sent', { backedOff });
  s.close();
}
{
  // Two at a time: one request is told "429, Retry-After: 2", the other, a tenth of a second later,
  // "429, Retry-After: 1". The shorter wait does not cut the longer pause short.
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res) => {
    const p = q.url || ''; const again = hits.some((h) => h.path === p);
    hits.push({ path: p, at: performance.now() });
    if (again) res.end('ok');
    else if (p === '/long') { res.writeHead(429, { 'Retry-After': '2' }); res.end('slow down'); }
    else setTimeout(() => { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); }, 100);
  });
  N.setHostPolicy(s.host, { concurrency: 2, minGapMs: 0 });
  const statuses = await Promise.all([N.netFetch(`${s.url}long`), N.netFetch(`${s.url}short`)].map((p: Promise<Response>) => p.then((r: Response) => r.status)));
  const first = hits.find((h) => h.path === '/long'), retried = hits.filter((h) => h.path === '/short')[1];
  const gap = first && retried ? Math.round(retried.at - first.at) : null;
  ok(statuses.every((x: number) => x === 200) && gap !== null && gap >= 1950, 'a shorter Retry-After told to another request does not cut a longer pause short: the other request is tried again only when the longer one is over', { statuses, gap });
  s.close();
}
{
  // A run with one request in flight and another sleeping through a pause is working, not backing off.
  const RS = await imp('server/runScope.ts');
  let answer: (() => void) | undefined;
  const slow = await serve((_q, res) => { answer = () => res.end('ok'); });
  const told = await serve((_q, res, n) => { if (n === 1) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(told.host, { concurrency: 1, minGapMs: 0 });
  const run = { id: 'two-hosts', everyMs: 3600_000, startedAt: Date.now(), why: () => ({ why: 'unread', offMs: 0 }), queued: new Map<string, number>(), inFlight: 0 };
  const both = RS.inRun(run, () => Promise.all([N.netFetch(slow.url), N.netFetch(told.url)]));
  for (let i = 0; i < 200 && !(answer && health(told.host)?.pausedUntil); i++) await sleep(10);
  const working = { inFlight: run.inFlight, backingOff: RS.isBackingOff(run) };
  answer?.();
  for (let i = 0; i < 200 && run.inFlight > 0; i++) await sleep(5);
  const after = { inFlight: run.inFlight, backingOff: RS.isBackingOff(run) };
  await both;
  ok(working.inFlight === 1 && !working.backingOff && after.inFlight === 0 && after.backingOff, 'a run with a request in flight is working even while another of its requests sleeps through a pause; once that answer is in, it backs off', { working, after });
  slow.close(); told.close();
}
{
  // Two background runs, one request each, one at a time: the first is told "429, Retry-After: 1"; the
  // second's request then gets the host's slot and waits for the pause's end. Both runs back off meanwhile
  // (the scheduler starts other jobs in their slots), each naming the host and the time it asked for.
  const RS = await imp('server/runScope.ts');
  const s = await serve((_q, res, n) => { if (n === 1) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0 });
  const scope = (id: string) => ({ id, everyMs: 3600_000, startedAt: Date.now(), why: () => ({ why: 'unread', offMs: 0 }), queued: new Map<string, number>(), inFlight: 0 });
  const told = scope('told'), next = scope('next');
  const both = Promise.all([RS.inRun(told, () => N.netFetch(`${s.url}told`)), RS.inRun(next, () => N.netFetch(`${s.url}next`))]);
  for (let i = 0; i < 100 && !health(s.host)?.pausedUntil; i++) await sleep(10);
  await sleep(20);
  const seen = [told, next].map((x) => ({ backingOff: RS.isBackingOff(x), waitingFor: RS.waitingFor(x) }));
  await both;
  ok(seen.every((x) => x.backingOff && new RegExp(`^127\\.0\\.0\\.1:\\d+ \\(asked to wait until \\d\\d:\\d\\d:\\d\\d UTC\\)$`).test(x.waitingFor || '')) && !RS.isBackingOff(told) && !RS.isBackingOff(next),
    'during the pause both runs back off, the one told and the one whose request got the slot after it, each naming the host and the time it asked for; neither once it is over', seen);
  s.close();
}
{
  // The last try is told "429, Retry-After: 1" as well: that request gives up and its caller sees the 429
  // at once, but the host still asked for a second, and the next request to it waits for it.
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res) => { hits.push({ path: q.url || '', at: performance.now() }); if (q.url === '/a') { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0, retries: 1 });
  const a: Response = await N.netFetch(`${s.url}a`);
  const paused = health(s.host)?.pausedUntil; // still paused: the caller did not sleep the pause out
  const b: Response = await N.netFetch(`${s.url}b`);
  const aHits = hits.filter((h) => h.path === '/a'), bHit = hits.find((h) => h.path === '/b');
  const gap = aHits.length && bHit ? Math.round(bHit.at - aHits.at(-1)!.at) : null;
  ok(a.status === 429 && aHits.length === 2 && !!paused && b.status === 200 && gap !== null && gap >= 950,
    'a Retry-After on the last try is honoured too: its caller gets the 429 at once, and the next request to the host waits the second it asked for', { a: a.status, aHits: aHits.length, paused, b: b.status, gap });
  s.close();
}
{
  // Wikidata's rule, one at a time and 400 ms apart, with the extra slot for an urgent request: the first
  // request is told "429, Retry-After: 1"; an urgent one and another ordinary one arrive during the pause.
  // When it ends they go one by one, 400 ms apart, not all at the same moment.
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res) => { const again = hits.some((h) => h.path === q.url); hits.push({ path: q.url || '', at: performance.now() }); if (!again) { res.writeHead(429, { 'Retry-After': '1' }); res.end('slow down'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 400, retries: 1 });
  const sent: Promise<number>[] = [N.netFetch(`${s.url}first`).then((r: Response) => r.status)];
  await sleep(150); sent.push(N.netFetch(`${s.url}urgent`, { urgent: true }).then((r: Response) => r.status));
  await sleep(150); sent.push(N.netFetch(`${s.url}other`).then((r: Response) => r.status));
  const statuses = await Promise.all(sent);
  const gaps = hits.slice(1).map((h, i) => Math.round(h.at - hits[i].at));
  ok(statuses.every((x) => x === 200) && hits.length === 6 && Math.min(...gaps) >= 250, 'the requests a pause held go one by one when it ends, the gap apart (400 ms here; 250 ms or more as the server sees them), never at the same moment', { statuses, gaps, order: hits.map((h) => h.path) });
  s.close();
}
{
  // "Retry-After: 0" on the last try still pauses the host a quarter of a second: it has just said it is busy.
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res) => { hits.push({ path: q.url || '', at: performance.now() }); if (q.url === '/a') { res.writeHead(503, { 'Retry-After': '0' }); res.end('busy'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0, retries: 0 });
  const a: Response = await N.netFetch(`${s.url}a`);
  const b: Response = await N.netFetch(`${s.url}b`);
  const aHit = hits.find((h) => h.path === '/a'), bHit = hits.find((h) => h.path === '/b');
  const gap = aHit && bHit ? Math.round(bHit.at - aHit.at) : null;
  ok(a.status === 503 && b.status === 200 && gap !== null && gap >= 240, '“Retry-After: 0” on the last try: the next request to the host still waits a quarter of a second', { a: a.status, b: b.status, gap });
  s.close();
}
{
  // A 503 without Retry-After: the request told backs off by itself (under 2 s) and its run counts as
  // working; the host is not paused, so another request to it is sent at once.
  const RS = await imp('server/runScope.ts');
  const hits: { path: string; at: number }[] = [];
  const s = await serve((q, res) => { const again = hits.some((h) => h.path === q.url); hits.push({ path: q.url || '', at: performance.now() }); if (q.url === '/told' && !again) { res.writeHead(503); res.end('busy'); } else res.end('ok'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 0 });
  const run = { id: 'told-503', everyMs: 3600_000, startedAt: Date.now(), why: () => ({ why: 'unread', offMs: 0 }), queued: new Map<string, number>(), inFlight: 0 };
  const told = RS.inRun(run, () => N.netFetch(`${s.url}told`));
  for (let i = 0; i < 200 && !hits.length; i++) await sleep(5);
  await sleep(30);
  const during = { backingOff: RS.isBackingOff(run), paused: health(s.host)?.pausedUntil };
  const other: Response = await N.netFetch(`${s.url}other`);
  const otherHit = hits.find((h) => h.path === '/other');
  await told;
  const retried = hits.filter((h) => h.path === '/told')[1];
  ok(other.status === 200 && !!otherHit && Math.round(otherHit.at - hits[0].at) < 350 && !during.backingOff && !during.paused && !!retried && retried.at > otherHit.at,
    'a 503 without Retry-After: only the request told backs off (its run counts as working) and another request to the host is sent at once', { during, otherAfter: otherHit && Math.round(otherHit.at - hits[0].at), retriedAfter: retried && Math.round(retried.at - hits[0].at) });
  s.close();
}
{
  const at: number[] = [];
  const s = await serve((_q, res) => { at.push(Date.now()); res.writeHead(503, { 'Retry-After': '0' }); res.end('busy'); });
  N.setHostPolicy(s.host, { retries: 2 });
  const r = await N.netFetch(s.url);
  ok(r.status === 503 && s.hits() === 3, 'a 503 is tried three times, then the caller sees the status', { status: r.status, hits: s.hits() });
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  ok(gaps.every((g) => g >= 235), 'Retry-After: 0 still pauses a quarter of a second before each new try', gaps);
  const e = await attempt(CACHE.fetchJson(s.url));
  ok(/^503 from 127\.0\.0\.1:\d+: busy/.test(e.err?.message || ''), 'fetchJson still reports the status and host', e.err?.message);
  s.close();
}
{
  const s = await serve((_q, res) => { res.writeHead(429, { 'Retry-After': '120' }); res.end('quota'); });
  const r = await N.netFetch(s.url);
  const e = await attempt(N.netFetch(s.url));
  const until = health(s.host)?.openUntil; const left = until ? Date.parse(until) - Date.now() : 0;
  ok(r.status === 429 && s.hits() === 1, 'a Retry-After of two minutes is not waited out inside the request', { status: r.status, hits: s.hits() });
  ok(e.err?.kind === 'circuit' && /rate limit/.test(e.err.message) && left > 110_000 && s.hits() === 1, 'the host is skipped until it said to come back', { msg: e.err?.message, left });
  s.close();
}
{
  // The caller allows half a second in all; the host asks for three. Sleeping would overrun the caller's limit.
  const s = await serve((_q, res) => { res.writeHead(429, { 'Retry-After': '3' }); res.end('slow down'); });
  const t0 = Date.now();
  const r = await N.netFetch(s.url, { timeoutMs: 500 });
  const ms = Date.now() - t0;
  const e = await attempt(N.netFetch(s.url, { timeoutMs: 500 }));
  const until = health(s.host)?.openUntil; const left = until ? Date.parse(until) - Date.now() : 0;
  ok(r.status === 429 && s.hits() === 1 && ms < 400, 'a Retry-After longer than half the request’s time limit is not slept inside the request', { status: r.status, hits: s.hits(), ms });
  ok(e.err?.kind === 'circuit' && /rate limit/.test(e.err.message) && left > 2300 && left <= 3000 && s.hits() === 1, 'the host is skipped for the three seconds it asked for instead', { msg: e.err?.message, left });
  s.close();
}

console.log('Network gate: circuit breaker');
{
  let mode: 'fail' | 'ok' = 'fail';
  const s = await serve((_q, res) => { if (mode === 'fail') { res.writeHead(500); res.end('down'); } else setTimeout(() => res.end('up'), 80); });
  N.setHostPolicy(s.host, { failThreshold: 3, coolDownMs: 300, maxCoolDownMs: 5000, retries: 0 });
  for (let i = 0; i < 3; i++) await N.netFetch(s.url);
  const fast = await attempt(N.netFetch(s.url));
  ok(fast.err?.kind === 'circuit' && s.hits() === 3 && health(s.host)?.state === 'open', 'after 3 failures in a row the host is skipped without a request', { kind: fast.err?.kind, hits: s.hits(), state: health(s.host)?.state });
  ok(/not responding \(3 failures in a row; last: 500/.test(fast.err?.message || '') && /skipped until \d\d:\d\d:\d\d UTC/.test(fast.err?.message || ''), 'the skip says why and until when', fast.err?.message);
  await sleep(330);
  const trial = await N.netFetch(s.url);
  const h1 = health(s.host); const left = h1?.openUntil ? Date.parse(h1.openUntil) - Date.now() : 0;
  ok(trial.status === 500 && s.hits() === 4 && h1?.state === 'open' && left > 450 && left <= 600, 'a failed trial request skips the host again, for twice as long', { status: trial.status, hits: s.hits(), state: h1?.state, left });
  await sleep(left + 30);
  mode = 'ok';
  const [a, b] = await Promise.all([attempt(N.netFetch(s.url)), attempt(N.netFetch(s.url))]);
  const passed = [a, b].filter((x) => x.res?.status === 200).length, skipped = [a, b].filter((x) => x.err?.kind === 'circuit').length;
  ok(passed === 1 && skipped === 1, 'while the trial request is out, other requests are still skipped', { passed, skipped });
  ok(health(s.host)?.state === 'ok' && health(s.host)?.consecutiveFailures === 0, 'a successful trial closes the breaker', health(s.host));
  ok((await N.netFetch(s.url)).status === 200, 'and requests flow again');
  s.close();
}
{
  const s = await serve((_q, res) => setTimeout(() => { res.writeHead(500); res.end('down'); }, 50));
  N.setHostPolicy(s.host, { concurrency: 1, failThreshold: 2, retries: 0 });
  const rs = await Promise.all(Array.from({ length: 5 }, () => attempt(N.netFetch(s.url))));
  const skipped = rs.filter((r) => r.err?.kind === 'circuit').length;
  ok(s.hits() === 2 && skipped === 3, 'requests already waiting for a slot are not sent once the breaker opens', { hits: s.hits(), skipped });
  s.close();
}
{
  // One at a time, 300 ms apart: once the second failure opens the breaker, the six still waiting
  // must all hear at once, not one per gap (which would take two more seconds).
  const s = await serve((_q, res) => { res.writeHead(500); res.end('down'); });
  N.setHostPolicy(s.host, { concurrency: 1, minGapMs: 300, failThreshold: 2, retries: 0 });
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 8 }, () => attempt(N.netFetch(s.url)).then((r) => ({ ...r, ms: Date.now() - t0 }))));
  const skipped = rs.filter((r) => r.err?.kind === 'circuit'); const last = Math.max(...rs.map((r) => r.ms));
  ok(s.hits() === 2 && skipped.length === 6 && last < 600, 'when the breaker opens, every queued request is rejected at once, not one per gap', { hits: s.hits(), skipped: skipped.length, ms: rs.map((r) => r.ms) });
  s.close();
}
{
  // An answer still on its way when the host began to be skipped says nothing about the host now.
  const handler = (q: http.IncomingMessage, res: http.ServerResponse) => {
    if (q.url === '/slow') setTimeout(() => res.end('late'), 250);
    else if (q.url === '/quota') { res.writeHead(429, { 'Retry-After': '120' }); res.end('quota'); }
    else { res.writeHead(500); res.end('down'); }
  };
  const s = await serve(handler);
  N.setHostPolicy(s.host, { concurrency: 4, failThreshold: 2, retries: 0, coolDownMs: 5000 });
  const slow = attempt(N.netFetch(`${s.url}slow`));
  await sleep(30);
  for (let i = 0; i < 2; i++) await N.netFetch(`${s.url}bad`);
  const late = await slow;
  const after = await attempt(N.netFetch(`${s.url}slow`));
  ok(late.res?.status === 200 && health(s.host)?.state === 'open' && after.err?.kind === 'circuit' && s.hits() === 3, 'a success that was sent before the breaker opened does not close it', { late: late.res?.status, state: health(s.host)?.state, after: after.err?.kind, hits: s.hits() });
  ok(health(s.host)?.ok === 1 && health(s.host)?.failed === 2, 'the late answer is still counted', health(s.host));
  s.close();
  const q = await serve(handler);
  N.setHostPolicy(q.host, { concurrency: 4 });
  const slow2 = attempt(N.netFetch(`${q.url}slow`));
  await sleep(30);
  await N.netFetch(`${q.url}quota`);
  const late2 = await slow2;
  const after2 = await attempt(N.netFetch(`${q.url}slow`));
  const until = health(q.host)?.openUntil; const left = until ? Date.parse(until) - Date.now() : 0;
  ok(late2.res?.status === 200 && after2.err?.kind === 'circuit' && left > 110_000 && q.hits() === 2, 'nor does it cut short a wait the host asked for', { late: late2.res?.status, after: after2.err?.kind, left, hits: q.hits() });
  q.close();
}
{
  // A failure from before the breaker opened arrives while the trial request is out: the trial
  // still decides, the cool-down is not doubled and no second trial is let out.
  const s = await serve((q, res) => {
    if (q.url === '/slowbad') setTimeout(() => { res.writeHead(500); res.end('down'); }, 600);
    else if (q.url === '/slowok') setTimeout(() => res.end('up'), 600);
    else { res.writeHead(500); res.end('down'); }
  });
  N.setHostPolicy(s.host, { concurrency: 4, failThreshold: 2, retries: 0, coolDownMs: 200, maxCoolDownMs: 5000 });
  const old = attempt(N.netFetch(`${s.url}slowbad`));
  await sleep(20);
  for (let i = 0; i < 2; i++) await N.netFetch(`${s.url}bad`);
  await sleep(250); // the cool-down has passed
  const trial = attempt(N.netFetch(`${s.url}slowok`));
  await old;
  const other = await attempt(N.netFetch(`${s.url}bad`));
  ok(health(s.host)?.state === 'trial' && other.err?.kind === 'circuit' && /being tested again/.test(other.err.message) && s.hits() === 4, 'a failure that was sent before the breaker opened is not taken for the trial’s', { state: health(s.host)?.state, msg: other.err?.message, hits: s.hits() });
  ok((await trial).res?.status === 200 && health(s.host)?.state === 'ok' && (await N.netFetch(`${s.url}slowok`)).status === 200, 'the trial request itself then closes the breaker', health(s.host));
  s.close();
}
{
  const s = await serve((_q, res) => { res.writeHead(404); res.end('no such thing'); });
  N.setHostPolicy(s.host, { failThreshold: 2 });
  for (let i = 0; i < 4; i++) await N.netFetch(s.url);
  ok(health(s.host)?.state === 'ok' && s.hits() === 4, 'answers such as 404 are not outages: the breaker stays closed', health(s.host));
  s.close();
}

console.log('Network gate: readable errors');
{
  const dead = await serve(() => undefined); dead.close(); await sleep(50); // a port nothing listens on any more
  const e = await attempt(N.netFetch(`http://${dead.host}/x`));
  ok(e.err?.kind === 'network' && e.err.message === `${dead.host}: connection refused` && health(dead.host)?.retries === 0, 'a refused connection fails at once, with a readable reason', { msg: e.err?.message, retries: health(dead.host)?.retries });
  const s = await serve(() => { /* never answers */ });
  const t = await attempt(N.netFetch(s.url, { timeoutMs: 300 }));
  ok(t.err?.kind === 'timeout' && /: timed out after 300 ms$/.test(t.err.message) && s.hits() === 1, 'a timeout is reported as one and not retried', { msg: t.err?.message, hits: s.hits() });
  s.close();
  // Headers and a first piece arrive, the rest never does.
  const stall = await serve((_q, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{"rows":['); });
  N.setHostPolicy(stall.host, { failThreshold: 2, retries: 0 });
  const b1 = await attempt(N.netFetch(stall.url, { timeoutMs: 300 }));
  const b2 = await attempt(CACHE.fetchJson(stall.url, {}, 300));
  const msg = `${stall.host}: timed out after 300 ms`;
  ok(b1.err?.kind === 'timeout' && b1.err.message === msg && b2.err instanceof N.NetError && b2.err.message === msg, 'an answer that stalls part-way is a timeout of that host, with a readable reason', { b1: b1.err?.message, b2: b2.err?.message });
  ok(health(stall.host)?.state === 'open' && health(stall.host)?.failed === 2 && health(stall.host)?.ok === 0, 'stalled answers count as failures and trip the breaker', health(stall.host));
  stall.close();
  const u = await attempt(N.netFetch('http://nowhere.invalid/'));
  if (u.res) console.log('  – skipped: this machine resolves every host name');
  else ok(u.err instanceof N.NetError && /^nowhere\.invalid: (host name not found|DNS lookup failed)$/.test(u.err.message), 'an unknown host name gets a readable reason, not “fetch failed”', u.err?.message);
}
ok(N.hostHealth().length >= 14 && N.hostHealth().every((h: any) => typeof h.requests === 'number' && h.policy), 'host health lists every host contacted', N.hostHealth().length);

// ───────────────────────── Cross-source agreement ─────────────────────────
console.log('Cross-source agreement: rules');
const A = await imp('server/agreement.ts');
const C = await imp('server/consistency.ts');
const CON = await imp('server/web/connectors.ts');
const P = Object.fromEntries(A.PAIRS.map((p: any) => [p.key, p]));
const cmp = (k: string, wb: number, imf: number) => A.compareFigures(P[k], wb, imf).verdict;
ok(cmp('gdp', 29.18e12, 29184.9) === 'agree', 'GDP: World Bank US$ and IMF US$ billions are compared in the same unit');
ok(cmp('gdp', 3.91e12, 3730) === 'differ', 'GDP 4.7% apart: differ (tolerance 3%)');
ok(cmp('gdp', 18.74e12, 15000) === 'conflict', 'GDP 22% apart: conflict');
ok(cmp('gdp', 18.74e9, 18740) === 'conflict', 'a thousandfold unit slip is a conflict');
ok(cmp('growth', 2.0, 2.4) === 'agree' && cmp('growth', 2.0, 3.2) === 'differ' && cmp('growth', 2.0, 4.0) === 'conflict', 'growth: within 0.5 points agree, up to 1.5 differ, beyond that conflict');
ok(cmp('inflation', 219.9, 210) === 'agree', 'very high inflation gets room in proportion (5% of the figure)');
ok(cmp('population', 335.9e6, 336.1) === 'agree' && cmp('population', 220e6, 230) === 'differ', 'population: people against millions');
ok(A.fmtFigure(P.gdp, 18740) === 'US$18.74 tn' && A.fmtFigure(P.population, 0.0397) === '0.04 million' && A.fmtFigure(P['current-account'], -3.25) === '-3.3% of GDP', 'figures are written in readable units', [A.fmtFigure(P.gdp, 18740), A.fmtFigure(P.population, 0.0397), A.fmtFigure(P['current-account'], -3.25)]);

console.log('Cross-source agreement: a run against the seeded cache');
const Y = String(new Date().getUTCFullYear() - 2), NOW = String(new Date().getUTCFullYear());
const wbSeed = (code: string, values: Record<string, [number, string]>) => seed(`wb:all:${code}:latest`, { code, label: code, unit: '', short: code, values: Object.fromEntries(Object.entries(values).map(([k, [value, period]]) => [k, { value, period }])) });
const CH = await imp('server/changes.ts');
const announced = () => CH.recentChanges({ limit: 500 }).filter((c: any) => c.key.startsWith('agreement:')).map((c: any) => c.key);
wbSeed('NY.GDP.MKTP.CD', { USA: [29.18e12, Y], CHN: [18.74e12, Y], IND: [3.91e12, Y], FRA: [3.2e12, NOW], DEU: [4.66e12, '2015'], JPN: [4.03e12, Y], WLD: [110e12, Y] });
seed('imf:NGDPD', { USA: { [Y]: 29184.9 }, CHN: { [Y]: 15000 }, IND: { [Y]: 3730 }, FRA: { [NOW]: 3200 }, DEU: { 2015: 3400 }, JPN: { [String(Number(Y) - 1)]: 4200 } });
{
  // First run on a bad day: only GDP is there, the other five figures cannot be fetched (the network
  // is switched off for this run, so the check never contacts the real sources).
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch;
  const t0 = Date.now();
  let st: any;
  try { st = await CON.runConnector('cross-source-checks'); } finally { globalThis.fetch = realFetch; }
  const p1 = A.agreementSummary().pairs;
  ok(p1.filter((p: any) => p.error).length === 5 && /connection refused/.test(p1[1].error) && A.agreementFor('CHN').checks[0]?.verdict === 'conflict', 'a first run in which only GDP loads still compares GDP and says why the rest is missing', p1.map((p: any) => [p.key, p.error]));
  const next = Date.parse(CON.connectorsStatus().find((c: any) => c.id === 'cross-source-checks').nextAt) - t0;
  ok(st.ok && st.stale === true && /not loaded: Real GDP growth/.test(st.detail) && next > 4.5 * 60_000 && next < 5.5 * 60_000, 'an incomplete run is marked as such and tried again in five minutes, not tomorrow', { st, nextMin: next / 60_000 });
  ok(announced().length === 0, 'the first run announces nothing: what exists is the baseline', announced());
}
wbSeed('NY.GDP.MKTP.KD.ZG', { USA: [2.8, Y], TUR: [3.2, Y] }); seed('imf:NGDP_RPCH', { USA: { [Y]: 2.8 }, TUR: { [Y]: 3.3 } });
wbSeed('FP.CPI.TOTL.ZG', { TUR: [58.5, Y], ARG: [219.9, Y] }); seed('imf:PCPIPCH', { TUR: { [Y]: 40 }, ARG: { [Y]: 210 } });
wbSeed('SL.UEM.TOTL.ZS', { ZAF: [33.2, Y] }); seed('imf:LUR', { ZAF: { [Y]: 25 } });
wbSeed('BN.CAB.XOKA.GD.ZS', {}); seed('imf:BCA_NGDPD', {});
wbSeed('SP.POP.TOTL', { USA: [335.9e6, Y] }); seed('imf:LP', { USA: { [Y]: 336.1 } });
await A.refreshAgreement();
ok(announced().length === 0, 'figures that load for the first time on a later run are a baseline too: their old conflicts are not announced as new', announced());
const chn = A.agreementFor('CHN'), usa = A.agreementFor('USA'), fra = A.agreementFor('FRA'), deu = A.agreementFor('DEU'), jpn = A.agreementFor('JPN');
ok(chn.checks.find((c: any) => c.key === 'gdp')?.verdict === 'conflict', 'China: GDP 22% apart is a conflict', chn.checks);
ok(usa.checks.map((c: any) => c.key).join() === 'gdp,growth,population' && usa.checks.every((c: any) => c.verdict === 'agree'), 'United States: GDP, growth and population agree, listed in a fixed order', usa.checks.map((c: any) => [c.key, c.verdict]));
ok(!fra.checks.length && /still projects/.test(fra.skipped[0]?.reason || ''), 'a figure for the current year is not compared: the IMF still projects it', fra);
ok(!deu.checks.length && /too old/.test(deu.skipped[0]?.reason || ''), 'a figure older than six years is not compared', deu);
ok(!jpn.checks.length && /no figure for/.test(jpn.skipped[0]?.reason || ''), 'a year the IMF has no figure for is not compared', jpn);
ok(!A.agreementFor('WLD').checks.length, 'aggregates such as the world are left out');
const sum = A.agreementSummary();
ok(sum.totals.compared === 9 && sum.totals.conflict === 3 && sum.totals.differ === 1 && sum.totals.countries === 6, 'totals across all figures', sum.totals);
ok(sum.conflicts.map((c: any) => `${c.iso3}:${c.key}`).join() === 'CHN:gdp,TUR:inflation,ZAF:unemployment', 'conflicts are listed worst first, definition gaps (unemployment) last', sum.conflicts.map((c: any) => `${c.iso3}:${c.key}`));
ok(sum.pairs.find((p: any) => p.key === 'current-account')?.compared === 0 && !sum.pairs.some((p: any) => p.error), 'every figure loaded, even one with nothing to compare', sum.pairs.map((p: any) => [p.key, p.compared, p.error]));
const issues = C.audit(true).filter((i: any) => i.category === 'source-figures-conflict');
ok(issues.length === 3 && issues.some((i: any) => i.entityId === 'country:CHN' && i.severity === 'warning' && /World Bank US\$18\.74 tn, IMF US\$15\.00 tn — 22\.2% apart \(tolerance 3%\)/.test(i.message)), 'conflicts appear in the consistency audit with both figures', issues.map((i: any) => i.message));
ok(issues.find((i: any) => i.entityId === 'country:ZAF')?.severity === 'info', 'unemployment conflicts are information only: the definitions differ');
ok(C.CATEGORY_LABEL['source-figures-conflict'] && CON.connectorsStatus().some((c: any) => c.id === 'cross-source-checks'), 'the audit category and the daily connector are registered');
{
  // A conflict that appears later in a figure already seen is news, once.
  await CACHE._test.forget('wb:all:NY.GDP.MKTP.KD.ZG:latest'); await CACHE._test.forget('imf:NGDP_RPCH');
  wbSeed('NY.GDP.MKTP.KD.ZG', { USA: [2.8, Y], TUR: [3.2, Y], BRA: [3.4, Y] }); seed('imf:NGDP_RPCH', { USA: { [Y]: 2.8 }, TUR: { [Y]: 3.3 }, BRA: { [Y]: 0.9 } });
  await A.refreshAgreement(); await A.refreshAgreement();
  ok(announced().join() === `agreement:BRA:growth:${Y}`, 'a conflict that appears later is announced, once', announced());
}

// ───────────────────────── World Bank databases ─────────────────────────
console.log('World Bank databases: each series from its own source');
{
  const WBP = await imp('server/providers.ts');
  const G = await imp('server/graph.ts');
  const CAT = await imp('server/web/catalog.ts');
  // The network is replaced by the fixtures for this part: anything else asked of it fails, loudly.
  const FX = (f: string) => fs.readFileSync(path.join('scripts/fixtures/worldbank', f), 'utf8');
  const thisYear = new Date().getFullYear();
  // The debt fixture was saved in 2026: move its years so that it always runs from two years ago to next year.
  const ids = FX('ids-ken.json').replace(/"(YR)?(19\d\d|20\d\d)"/g, (_m, yr, y) => `"${yr || ''}${y === '1999' ? y : Number(y) + thisYear - 2026}"`);
  const asked: string[] = [];
  N.resetHosts(); // the "bad day" above left the World Bank's circuit open
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => {
    const url = String(u); asked.push(url);
    const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/country/DEU/indicator/GOV_WGI_PV.EST?')) return json(FX(url.includes('source=3') ? 'wgi-deu.json' : 'wgi-deu-source2.json'));
    if (url.includes('/sources/6/country/KEN/')) return json(ids);
    if (url.includes('/sources/6/country/DEU/')) return new Response(FX('ids-not-found.xml'), { status: 200, headers: { 'content-type': 'text/xml' } });
    throw new Error(`no fixture for ${url}`);
  }) as typeof fetch;
  try {
    // The cache is keyed by the database: a governance indicator kept under source 3 is not the copy
    // the development-indicators path holds (which, asked for that code, got the API's refusal: nothing).
    const wgi = [{ code: 'GOV_WGI_PV.EST', label: 'Political Stability - Governance estimate (approx. -2.5 to +2.5)', unit: 'approx. -2.5 to +2.5', series: [{ period: '2024', value: 0.62 }, { period: '2025', value: 0.58 }], latest: { period: '2025', value: 0.58 }, sourceId: 'world-bank-wgi' }];
    seed('wb:country:FRA:GOV_WGI_PV.EST:source3', wgi);
    seed('wb:country:FRA:GOV_WGI_PV.EST', [{ code: 'GOV_WGI_PV.EST', label: 'GOV_WGI_PV.EST', unit: '', series: [], sourceId: 'world-bank-wdi' }]);
    const s3 = (await attempt(WBP.wbCountrySeries('FRA', ['GOV_WGI_PV.EST'], 3))).res, s2 = (await attempt(WBP.wbCountrySeries('FRA', ['GOV_WGI_PV.EST']))).res;
    ok(s3?.data[0]?.latest?.value === 0.58 && s3.data[0].sourceId === 'world-bank-wgi' && s2?.data[0]?.series.length === 0 && s2.data[0].sourceId === 'world-bank-wdi', 'a series read under source 3 comes from its own cached copy and names the governance indicators', [s3?.data[0], s2?.data[0]]);
    seed('wb:all:GOV_WGI_PV.EST:latest:source3', { code: 'GOV_WGI_PV.EST', label: 'Political Stability', unit: '', short: 'Political Stability', values: { FRA: { value: 0.58, period: '2025' } } });
    const all3 = await attempt(WBP.wbIndicatorAll('GOV_WGI_PV.EST', undefined, 3)), all2 = await attempt(WBP.wbIndicatorAll('NY.GDP.MKTP.CD'));
    ok(all3.res?.data.values.FRA?.value === 0.58 && all3.res.data.sourceId === 'world-bank-wgi' && all2.res?.data.sourceId === 'world-bank-wdi', 'every country’s value of one indicator: the same, with the database named', [all3.res?.data.sourceId ?? all3.err?.message, all2.res?.data.sourceId ?? all2.err?.message]);
    ok(WBP.wbKey?.('wb:country:FRA:X', 2) === 'wb:country:FRA:X' && WBP.wbKey?.('wb:country:FRA:X', 6) === 'wb:country:FRA:X:source6', 'development indicators keep the cache keys they had; other databases add their source', [WBP.wbKey?.('wb:country:FRA:X', 2), WBP.wbKey?.('wb:country:FRA:X', 6)]);
    const unknown = await attempt(WBP.wbCountrySeries('FRA', ['X.Y.Z'], 4));
    ok(/Unknown World Bank source 4/.test(unknown.err?.message || ''), 'a database the terminal does not know is refused, not read as development indicators', unknown.err?.message);
    const reg = (id: string) => G.sources.get(id);
    ok(reg('world-bank-wgi')?.license === 'CC BY 4.0' && reg('world-bank-ids')?.license === 'CC BY 4.0' && reg('world-bank-ids')?.publisher === 'World Bank' && Object.values(WBP.WB_SOURCES || {}).every((s: any) => G.sources.has(s.sourceId)), 'the governance indicators and the debt statistics are registered sources (CC BY 4.0)', [reg('world-bank-wgi'), reg('world-bank-ids')]);
    const cat = CAT.parseWbCatalog([{}, [{ id: 'GOV_WGI_PV.EST', name: 'Political Stability - Governance estimate (approx. -2.5 to +2.5)', source: { id: '3', value: 'Worldwide Governance Indicators' } }, { id: 'NY.GDP.MKTP.CD', name: 'GDP (current US$)', source: { id: '2', value: 'World Development Indicators' } }]]);
    ok(cat[0].wbSource === 3 && cat[1].wbSource === 2, 'catalog entries keep the database they belong to', cat.map((m: any) => [m.code, m.wbSource]));

    // What is asked of the World Bank: the source goes with the request; the debt statistics are read
    // per creditor on their own path, all creditors together.
    const w = (await attempt(WBP.wbCountrySeries('DEU', ['GOV_WGI_PV.EST'], 3))).res;
    ok(asked.some((u) => /\/country\/DEU\/indicator\/GOV_WGI_PV\.EST\?source=3&/.test(u)) && w?.data[0].series.map((p: any) => p.period).join() === '2023,2024,2025' && w.data[0].latest.value === 0.2082813 && w.data[0].sourceId === 'world-bank-wgi', 'a governance indicator is asked for under source 3 and comes back with its values', { asked, ind: w?.data[0] });
    const d = (await attempt(WBP.wbCountrySeries('KEN', ['DT.DOD.DECT.CD', 'DT.TDS.DPPG.CD'], 6))).res;
    const stock = d?.data.find((i: any) => i.code === 'DT.DOD.DECT.CD'), service = d?.data.find((i: any) => i.code === 'DT.TDS.DPPG.CD');
    ok(asked.some((u) => u.includes('/sources/6/country/KEN/series/DT.DOD.DECT.CD;DT.TDS.DPPG.CD/counterpart-area/WLD/time/all?')) && stock?.sourceId === 'world-bank-ids' && stock.label === 'External debt stocks, total (DOD, current US$)', 'debt statistics are read on their own path, owed to all creditors, and name their database', { asked: asked.slice(-1), stock });
    ok(stock?.series.every((p: any) => p.period >= '2000' && p.value != null) && stock.latest?.period === String(thisYear - 1) && stock.latest.value === 46313111751.7, 'years before 2000 and empty years are left out; the latest debt stock is last year’s', stock?.series);
    const ahead = service?.series.filter((p: any) => p.projection).map((p: any) => p.period);
    ok(ahead?.join() === `${thisYear},${thisYear + 1}` && service.latest?.period === String(thisYear - 1) && !service.latest.projection, 'projected debt service (this year and later) is marked as a projection and is never the latest value', { ahead, latest: service?.latest });
    const none = (await attempt(WBP.wbCountrySeries('DEU', ['DT.DOD.DECT.CD'], 6))).res;
    ok(none?.data[0]?.series.length === 0 && !none.data[0].latest && none.data[0].sourceId === 'world-bank-ids', 'a country the debt statistics do not cover has no values (shown as missing), not an error', none?.data[0]);
  } finally { globalThis.fetch = realFetch; N.resetHosts(); }
}

// ───────────────────────── Connector retries ─────────────────────────
console.log('Connectors: a failed run is tried again soon');
{
  // Connectors are jobs of the scheduler: one ladder for every job (5, 15, 45 minutes, then a quarter
  // of the interval, at most 6 hours, never past the regular run), on a pinned clock here.
  const SC = await imp('server/schedule.ts');
  const T1 = Date.now(); SC._test.pin(T1); SC._test.only(['check-flaky']); // each phase lets only its own connector start
  const seen: string[] = [];
  CON.onConnectorRun((id: string, good: boolean, changed: boolean) => { if (id.startsWith('check-')) seen.push(`${id.slice(6)}:${good ? 'ok' : 'failed'}${changed ? ':changed' : ''}`); });
  const row = (id: string) => CON.connectorsStatus().find((c: any) => c.id === id);
  const inMs = (id: string) => Date.parse(row(id).nextAt) - SC._test.now();
  const next = async (id: string) => { await SC._test.tick(Date.parse(row(id).nextAt)); await SC._test.idle(); };
  const calls = { flaky: 0, down: 0, old: 0 };
  const reg = (id: string, run: () => Promise<any>) => CON.registerConnector({ id, label: id, provides: 'check', sourceIds: ['terminal-audit'], everyHours: 24, run });
  reg('check-flaky', async () => { if (++calls.flaky <= 3) throw new Error('source is having a bad few minutes'); return { detail: 'loaded', changed: false }; });
  reg('check-down', async () => { calls.down++; throw new Error('source is gone'); });
  reg('check-old', async () => (++calls.old === 1 ? { detail: 'older copy', stale: true, changed: false } : { detail: 'fresh copy', changed: false }));

  const first = await CON.runConnector('check-flaky');
  ok(!first.ok && inMs('check-flaky') === 5 * 60_000 && row('check-flaky').retries === 1 && row('check-flaky').retryAt, 'a failed run is due again five minutes later, not a day later', { ok: first.ok, nextMin: inMs('check-flaky') / 60_000 });
  ok(!('timer' in row('check-flaky')) && JSON.stringify(CON.connectorsStatus()).length > 0, 'the status stays plain data');
  SC._test.pin(T1 + 60_000);
  await CON.runConnector('check-flaky'); // asked for again by hand: a new series of retries
  ok(calls.flaky === 2 && inMs('check-flaky') === 5 * 60_000 && row('check-flaky').retries === 1, 'a run asked for meanwhile replaces the pending retry and starts the steps again', { calls: calls.flaky, nextMin: inMs('check-flaky') / 60_000 });
  await next('check-flaky');
  ok(calls.flaky === 3 && !row('check-flaky').status.ok && inMs('check-flaky') === 15 * 60_000, 'the first retry ran, failed, and the second is due after the longer step (15 minutes)', { calls: calls.flaky, nextMin: inMs('check-flaky') / 60_000 });
  await next('check-flaky');
  ok(calls.flaky === 4 && row('check-flaky').status.ok && row('check-flaky').retries === 0 && inMs('check-flaky') === 24 * 3600_000, 'the retry that succeeds ends the series: next run on the usual schedule', { calls: calls.flaky, status: row('check-flaky').status, nextH: inMs('check-flaky') / 3600_000 });
  await SC._test.tick(SC._test.now() + 2 * 3600_000); await SC._test.idle();
  ok(calls.flaky === 4, 'and nothing more runs after a success', calls.flaky);

  SC._test.only(['check-down']);
  await CON.runConnector('check-down');
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) { waits.push(Math.round(inMs('check-down') / 60_000)); await next('check-down'); }
  ok(calls.down === 8 && waits.join() === '5,15,45,360,360,360,295' && !row('check-down').status.ok, 'a source that stays down: after 5, 15 and 45 minutes, then every 6 hours, and never past its usual turn (24 h after the first run)', { calls: calls.down, waits });

  SC._test.only(['check-old']);
  const old = await CON.runConnector('check-old');
  ok(old.ok && old.stale === true && inMs('check-old') === 5 * 60_000, 'a run that could only serve an older copy is tried again too', { old, nextMin: inMs('check-old') / 60_000 });
  await next('check-old');
  ok(calls.old === 2 && row('check-old').status.detail === 'fresh copy' && !row('check-old').status.stale && inMs('check-old') === 24 * 3600_000, 'and the fresh copy ends the series', row('check-old'));
  ok(seen.join() === ['flaky:failed', 'flaky:failed', 'flaky:failed', 'flaky:ok', ...Array(8).fill('down:failed'), 'old:ok', 'old:ok'].join(), 'listeners hear of every run, retries included, with ok and changed as before', seen);
  SC._test.only(null); SC._test.unpin();
}

// ───────────────────────── The checks themselves ─────────────────────────
console.log('Checks: a cached copy is deleted or reseeded only after the cache’s last write of it');
{
  // The cache writes each copy to disk in the background; its _test forget returns the write under way. A check
  // that deletes or reseeds a copy without awaiting it can have the old copy written back afterwards, or read back
  // by the next reading: on a busy disk only (scripts/slow-disk.cjs finds such races). So every call in every suite
  // is awaited, and none sits inside a forEach, whose callback nobody waits for. Comments are not counted.
  const call = /_test\.forget\(/g, awaited = /await\s+[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\._test\.forget\(/g;
  const offenders: string[] = []; let total = 0;
  for (const f of fs.readdirSync('scripts').filter((n) => /^check-.+\.mts$/.test(n)).sort()) {
    const src = fs.readFileSync(path.join('scripts', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    src.split('\n').forEach((line, i) => {
      const code = line.replace(/(^|[^:\\'"`])\/\/.*$/, '$1'); // a line comment, not the "//" of an address
      const n = (code.match(call) || []).length, a = (code.match(awaited) || []).length;
      total += n;
      if (n > a || (n > 0 && /\.forEach\(/.test(code.slice(0, code.search(call))))) offenders.push(`scripts/${f}:${i + 1}`);
    });
  }
  ok(total >= 100 && offenders.length === 0, 'every check awaits the cache’s last write of a copy before deleting or reseeding it (each forget awaited, none inside a forEach)', { total, offenders });
  // The order matters too: forget first, then write, seed or delete the file. A file written just before the forget
  // can be overwritten by the write the forget waits for (check:shipping's upgrade step did this on a 200 ms disk).
  // Allowed only after an awaited pendingWrites() on that line or the one before (no write is under way then).
  // What runs just before a line's first forget: the start of its line, and the line before unless that one
  // forgets a copy itself (its writes then come after its own forget).
  const writes = /(?:writeFileSync|rmSync|unlinkSync)\(|(?<!await\s+)\b(?:re|un)?seed\w*\(/, forgets = /_test\.forget\(/;
  const early: string[] = [];
  for (const f of fs.readdirSync('scripts').filter((n) => /^check-.+\.mts$/.test(n)).sort()) {
    const src = fs.readFileSync(path.join('scripts', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    const lines = src.split('\n').map((l) => l.replace(/(^|[^:\\'"`])\/\/.*$/, '$1'));
    lines.forEach((code, i) => {
      const at = code.search(forgets); if (at < 0) return;
      let j = i - 1; while (j >= 0 && !lines[j].trim()) j--;
      const before = `${j >= 0 && !forgets.test(lines[j]) ? lines[j] : ''}\n${code.slice(0, at)}`;
      const waited = before.search(/await\s+[\w$.]+\.pendingWrites\(\)(?![\s\S]*pendingWrites\(\))/); // the last one
      if (writes.test(waited < 0 ? before : before.slice(0, waited))) early.push(`scripts/${f}:${i + 1}`);
    });
  }
  ok(early.length === 0, 'no check writes, seeds or deletes a cached file just before the forget of it (the forget comes first)', early);
  // Each suite opens its own database: two runs at once (another checkout's, another clock shift's) must not share one.
  const shared = fs.readdirSync('scripts').filter((n) => /^check-.+\.mts$/.test(n)).sort()
    .filter((f) => { const m = /process\.env\.TERMINAL_DATA_DIR\s*\|{0,2}=\s*([^;\n]+)/.exec(fs.readFileSync(path.join('scripts', f), 'utf8')); return !!m && !/fs\.mkdtempSync\(/.test(m[1]); });
  ok(shared.length === 0, 'every suite that sets its data folder makes a new one (fs.mkdtempSync), so no two runs share a database', shared);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll quality checks passed');
process.exit(failures ? 1 : 0);
