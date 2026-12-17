// Offline checks for the scheduler (server/schedule.ts) and what it relies on: jobs run on wall-clock
// time with no page request, catch up once after sleep or downtime and record the gap, keep their
// last success across a restart, start a few at a time, retry on one ladder, report overdue and
// frozen sources once each way (and summarise a flood), never run twice at once; the cache's
// maxAgeSec, conditional requests, invalidation and requireRows; emitNew's baseline and trimming;
// the audit in the change feed; no timers outside the scheduler; the background service files.
// A pinned, movable clock, a temporary data folder and a fetch that fails: nothing reaches the network.
// Run: npm run check:schedule
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the morning the scheduler's own fixtures start from (1 December 2026); its blocks pin the scheduler to their own days: the check gives the same answer whatever day it runs (scripts/clock.mts).
// Its handle moves Date.now() (the network's clock) in 12e, apart from the scheduler's pinned one.
const CLOCK = (await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z');
import { execFileSync } from 'node:child_process';

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-schedule-check-'));
const offline = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
globalThis.fetch = offline;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, fetchedAt: string) => { fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true }); fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt, payload })); };

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };

// Count the timers the scheduler sets: with the clock pinned it must set none.
let schedTimers = 0;
const realSetTimeout = globalThis.setTimeout, realSetInterval = globalThis.setInterval;
const fromScheduler = () => { const st = new Error().stack || ''; return /server[\\/]schedule\.ts/.test(st) && !/\bat (sleep|raceTimeout)\b/.test(st); }; // its pause helpers are for modules
globalThis.setTimeout = ((...a: Parameters<typeof setTimeout>) => { if (fromScheduler()) schedTimers++; return realSetTimeout(...a); }) as typeof setTimeout;
globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => { if (fromScheduler()) schedTimers++; return realSetInterval(...a); }) as typeof setInterval;

const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
const CA = await imp('server/cache.ts');
const M = 60_000, H = 3600_000, D = 86400_000;
const at = (iso: string) => Date.parse(iso);
type Ctx = { reason: string; lastSuccessAt?: number; gapMs: number; maxAgeSec: number; now: number };
/** A job whose runs are recorded; `behave` decides each run's outcome. */
function job(id: string, o: { everyMs?: number; firstDelayMs?: number; priority?: 1 | 2 | 3; expectNewestDays?: number; light?: boolean; label?: string; behave?: (ctx: Ctx, n: number) => any } = {}) {
  const runs: Ctx[] = [];
  SC.registerJob({ id, label: o.label || `Check job ${id}`, group: 'maintenance', everyMs: o.everyMs ?? 6 * H, firstDelayMs: o.firstDelayMs ?? 10_000, priority: o.priority, expectNewestDays: o.expectNewestDays, light: o.light, sourceIds: [],
    run: async (ctx: Ctx) => { runs.push(ctx); return o.behave ? o.behave(ctx, runs.length) : { fresh: true }; } });
  return runs;
}
const tick = async (t: number, mono?: number) => { const s = await SC._test.tick(t, mono); await SC._test.idle(); return s; };
const status = (id: string) => SC.jobStatus(id);
const sourceChanges = (id?: string) => CH.recentChanges({ kinds: ['source'], limit: 500 }).filter((c: any) => !id || c.key.includes(`:${id}:`));

// ───────────────────────── 1. On time, by the wall clock ─────────────────────────
console.log('A job runs on time with no page request and no timer of its own');
SC._test.reset();
const T0 = at('2026-11-30T00:00:00Z');
SC._test.pin(T0);
const six = job('six', { everyMs: 6 * H, firstDelayMs: 10_000 });
SC.startScheduler();
await tick(T0 + 9_000);
ok(six.length === 0, 'nothing runs before the first delay', six.length);
await tick(T0 + 10_000);
ok(six.length === 1 && six[0].reason === 'start' && six[0].lastSuccessAt === undefined, 'the run at start comes after its first delay (10 s), as a "start" run', six.map((r) => r.reason));
await tick(T0 + 10_000 + 6 * H - M);
ok(six.length === 1, 'not at 5 h 59 min', six.length);
await tick(T0 + 10_000 + 6 * H);
ok(six.length === 2 && six[1].reason === 'regular' && six[1].lastSuccessAt === T0 + 10_000, 'at 6 h: a regular run that knows the last success', six.map((r) => [r.reason, r.lastSuccessAt]));
ok(six[1].maxAgeSec === 6 * 3600 - 600 && SC.maxAgeSecOf(15 * M) === 810, 'ctx.maxAgeSec is the interval less 10% (at most 10 minutes)', [six[1].maxAgeSec, SC.maxAgeSecOf(15 * M)]);
ok(schedTimers === 0, 'with the clock pinned the scheduler set no timer at all', schedTimers);
ok(status('six').fetchedAt === undefined, 'a run that does not say how old its data is shows no retrieval time (not its own run time)', status('six').fetchedAt);

// ───────────────────────── 2. Sleep: one catch-up run, and a gap ─────────────────────────
console.log('After sleep: one catch-up run and a recorded gap');
const tLast = T0 + 10_000 + 6 * H;
await tick(tLast + 30 * H, SC._test.mono() + 60_000); // the wall clock jumped 30 h, the process's own clock 1 minute
ok(six.length === 3 && six[2].reason === 'catch-up', 'one tick 30 h later runs it, as catch-up', six.map((r) => r.reason));
ok(Math.abs(six[2].gapMs - 24 * H) < M, 'gapMs says how far behind: about 24 h beyond its interval', six[2].gapMs / H);
const g1 = SC.gaps()[0];
ok(g1?.kind === 'asleep' && g1.minutes === 30 * 60 && g1.due.join() === 'six' && !!g1.caughtUpAt, 'the gap is recorded as "asleep", with what was due and when it had caught up', g1);
await tick(tLast + 30 * H + M); await tick(tLast + 30 * H + 2 * M);
ok(six.length === 3, 'exactly once: the following ticks run nothing', six.length);
await tick(tLast + 30 * H + 7 * M, SC._test.mono() + 5 * M); // 5 minutes later on both clocks: the process was paused, not asleep
ok(SC.gaps()[0].kind === 'stalled' && SC.gaps()[0].minutes === 5, 'a 5-minute gap on both clocks is "stalled", not "asleep"', SC.gaps()[0]);
const lastFresh = status('six').lastFreshAt;

// ───────────────────────── 3. Restart ─────────────────────────
console.log('A restart keeps the last success');
SC._test.reset({ keepKv: true });
const tBoot = tLast + 30 * H + 20 * M; // the last tick was 13 minutes earlier
SC._test.pin(tBoot);
const sixAgain = job('six', { everyMs: 6 * H, firstDelayMs: 10_000 });
ok(status('six').lastFreshAt === lastFresh && status('six').runs === 3, 'before its first run, the status shows the earlier last success', status('six'));
SC.startScheduler();
ok(SC.gaps()[0].kind === 'not running' && SC.gaps()[0].minutes === 13, 'the time it was not running is recorded as a gap', SC.gaps()[0]);
await tick(tBoot + 10_000);
ok(sixAgain.length === 1 && sixAgain[0].reason === 'start' && sixAgain[0].lastSuccessAt === Date.parse(lastFresh!), 'the start run gets the earlier last success', sixAgain[0]);
// A restart in the middle of a catch-up: the gap is still followed until each job that fell due has run.
const tSleep = tBoot + 10 * H;
await tick(tSleep, SC._test.mono() + 60_000); // asleep: the job falls due during the gap and runs at once
const g2 = SC.gaps()[0];
ok(g2.kind === 'asleep' && !!g2.caughtUpAt, 'a catch-up that finished is dated', g2);
SC.registerJob({ id: 'late', label: 'Late starter', group: 'world', everyMs: H, firstDelayMs: 0, sourceIds: [], run: async () => ({}) });
await tick(tSleep + M); // 'late' runs; then a gap it falls due in, and a restart before it catches up
SC._test.only(['six']); // the restart comes before 'late' gets its turn
await tick(tSleep + 3 * H, SC._test.mono() + 60_000);
const open = SC.gaps()[0];
ok(open.kind === 'asleep' && open.due.includes('late'), 'a new gap with jobs due', open);
SC._test.reset({ keepKv: true }); SC._test.pin(tSleep + 3 * H + 30_000);
job('six', { everyMs: 6 * H, firstDelayMs: 10_000 }); SC.registerJob({ id: 'late', label: 'Late starter', group: 'world', everyMs: H, firstDelayMs: 5_000, sourceIds: [], run: async () => ({}) });
SC.startScheduler();
ok(SC.catchingUp() === false && !SC.gaps()[0].caughtUpAt, 'after a restart the open gap is still open (its jobs have not run yet)', SC.gaps()[0]);
await tick(tSleep + 3 * H + 45_000);
ok(!!SC.gaps()[0].caughtUpAt && SC.gaps()[0].kind === 'asleep', 'and it is dated caught up once they have run after the restart', SC.gaps()[0]);

// ───────────────────────── 4. Many due at once ─────────────────────────
console.log('Thirty jobs due at once');
SC._test.reset();
const T1 = at('2026-12-01T00:00:00Z');
SC._test.pin(T1);
const release: (() => void)[] = []; let active = 0, peak = 0; const starts: { id: string; t: number; p: number }[] = [];
for (let i = 0; i < 30; i++) {
  const p = (i % 3 === 0 ? 1 : 2) as 1 | 2;
  SC.registerJob({ id: `bulk-${i}`, label: `Bulk ${i}`, group: 'world', everyMs: 6 * H, firstDelayMs: 0, priority: p, sourceIds: [], run: async () => {
    active++; peak = Math.max(peak, active); starts.push({ id: `bulk-${i}`, t: SC._test.now(), p });
    await new Promise<void>((r) => release.push(r)); active--; return { fresh: true };
  } });
}
let lightRan = 0;
SC.registerJob({ id: 'bulk-light', label: 'Bulk light', group: 'maintenance', everyMs: 6 * H, firstDelayMs: 0, light: true, sourceIds: [], run: async () => { lightRan++; return {}; } });
SC.startScheduler();
for (let t = T1, n = 0; t <= T1 + 10 * M; t += 1000, n++) {
  await SC._test.tick(t);
  if (n % 5 === 4) release.shift()?.(); // one run ends every 5 s
  await new Promise((r) => setImmediate(r));
}
while (release.length) { release.shift()!(); await new Promise((r) => setImmediate(r)); }
await SC._test.idle();
const gapsBetween = starts.slice(1).map((s, i) => s.t - starts[i].t);
ok(peak <= 4 && peak === 4, 'at most 4 run at once (and 4 do)', peak);
ok(gapsBetween.every((g) => g >= 3000), 'starts are at least 3 s apart', Math.min(...gapsBetween));
ok(starts.slice(0, 10).every((s) => s.p === 1), 'priority 1 first', starts.slice(0, 12).map((s) => s.p));
ok(starts.length === 30 && new Set(starts.map((s) => s.id)).size === 30, 'each exactly once', starts.length);
ok(lightRan === 1, 'a light job (no data source) does not wait for the four', lightRan);

// ───────────────────────── 5. The retry ladder ─────────────────────────
console.log('One retry ladder');
SC._test.reset();
const T2 = at('2026-12-02T00:00:00Z');
SC._test.pin(T2);
let mode: 'throw' | 'stale' | 'fresh' = 'throw';
const ladder = job('ladder', { everyMs: 6 * H, firstDelayMs: 0, behave: () => { if (mode === 'throw') throw new Error('source down'); return mode === 'stale' ? { fresh: false, detail: 'older copy' } : { fresh: true }; } });
SC.startScheduler();
await tick(T2);
const waits: number[] = [];
for (let i = 0; i < 7; i++) {
  const s = status('ladder'); const next = Date.parse(s.nextAt!);
  waits.push(Math.round((next - Date.parse(s.lastRunAt!)) / M));
  await tick(next);
}
ok(ladder.length === 8, 'every retry ran', ladder.length);
ok(waits.join() === '5,15,45,90,90,90,25', 'a failing job is due again after 5, 15, 45 min, then every quarter interval (90 min), and the last wait stops at its regular time (6 h)', waits);
ok(ladder[7].reason === 'regular' && ladder.slice(1, 7).every((r) => r.reason === 'retry'), 'retries are "retry" runs; the capped one is the regular run', ladder.map((r) => r.reason));
ok(status('ladder').state === 'failed' && !status('ladder').lastOkAt, 'never worked: "failed", with no last success', status('ladder').state);
mode = 'stale';
await tick(Date.parse(status('ladder').nextAt!));
const st1 = status('ladder');
ok(st1.state === 'stale copy' && st1.lastOkAt && !st1.lastFreshAt && Date.parse(st1.nextAt!) - Date.parse(st1.lastRunAt!) === 90 * M, 'fresh: false keeps lastOkAt and stays on the ladder', st1);
mode = 'fresh';
await tick(Date.parse(st1.nextAt!));
const st2 = status('ladder');
ok(st2.state === 'ok' && st2.retries === 0 && Date.parse(st2.nextAt!) - Date.parse(st2.lastRunAt!) === 6 * H && st2.nextKind === 'regular', 'a fresh run resets the ladder: next run one interval later', st2);
mode = 'throw';
await tick(Date.parse(st2.nextAt!));
ok(Date.parse(status('ladder').nextAt!) - Date.parse(status('ladder').lastRunAt!) === 5 * M && status('ladder').state === 'retrying' && !!status('ladder').retryAt, 'after a reset the ladder starts again at 5 minutes; with a good copy held it reads "retrying"', status('ladder'));
SC._test.reset();
SC._test.pin(T2);
const boot = job('boot', { everyMs: 12 * H, firstDelayMs: 300, behave: () => { throw new Error('network not up yet'); } });
SC.startScheduler(); await tick(T2 + 300);
ok(boot.length === 1 && Date.parse(status('boot').retryAt!) === T2 + 300 + 5 * M, 'a job failing at start is due again 5 minutes later', status('boot').retryAt);
// nextInMs can only bring the next run forward: never later than the interval.
SC._test.reset();
SC._test.pin(T2);
const early = job('early', { everyMs: 6 * H, firstDelayMs: 0, behave: (_c, n) => ({ fresh: true, nextInMs: n === 1 ? 30 * M : 48 * H }) });
SC.startScheduler(); await tick(T2);
ok(early.length === 1, 'a job that names its own next time runs at start', early.length);
await tick(T2 + 30 * M);
ok(early.length === 2 && early[1].reason === 'regular', 'a fresh run asking for 30 min is run again 30 min later', early.map((r) => r.reason));
await tick(T2 + 30 * M + 6 * H - M);
ok(early.length === 2, 'asking for 48 h does not run it sooner than its interval', early.length);
await tick(T2 + 30 * M + 6 * H);
ok(early.length === 3 && status('early').nextKind === 'regular', 'asking for 48 h is capped at the 6 h interval', [early.length, status('early').nextAt]);

// ───────────────────────── 6. Overdue ─────────────────────────
console.log('Overdue: one change in, one change out; downtime is no alarm');
SC._test.reset();
const T3 = at('2026-12-03T00:00:00Z');
SC._test.pin(T3);
let up = false;
job('od', { everyMs: H, firstDelayMs: 0, label: 'Check source od', behave: () => { if (!up) throw new Error('down'); return { fresh: true }; } });
SC.startScheduler();
for (let t = T3; t <= T3 + 5 * H; t += 5 * M) await tick(t);
const od = status('od');
ok(od.state === 'overdue' && Date.parse(od.overdueSince!) - T3 > 3 * H && Date.parse(od.overdueSince!) - T3 <= 3 * H + 5 * M, 'failing for 2 × 1 h + 1 h of running time: overdue', od.overdueSince);
ok(sourceChanges('od').length === 1 && sourceChanges('od')[0].importance === 5 && sourceChanges('od')[0].entityIds.length === 0 && /Data source stopped: Check source od/.test(sourceChanges('od')[0].title), 'exactly one "source" change, importance 5, no entity needed', sourceChanges('od').map((c: any) => [c.key, c.importance]));
up = true;
for (let t = T3 + 5 * H + 5 * M; t <= T3 + 7 * H; t += 5 * M) await tick(t);
const back = sourceChanges('od');
ok(status('od').state === 'ok' && back.length === 2 && back.some((c: any) => c.key.startsWith('source:overdue-ended:od:') && c.importance === 3), 'recovery: one change at importance 3', back.map((c: any) => [c.key, c.importance]));
ok(CH.CHANGE_KINDS.source?.label === 'Data sources stopped or recovered' && CH.CHANGE_KINDS.source.icon === '📡', 'the "source" kind is registered for alert rules');
// Three days off, then a good first run: no change at all.
SC._test.reset();
SC._test.pin(T3);
job('dt', { everyMs: H, firstDelayMs: 0, label: 'Check source dt' });
SC.startScheduler(); await tick(T3);
SC._test.reset({ keepKv: true });
SC._test.pin(T3 + 3 * D);
job('dt', { everyMs: H, firstDelayMs: 10 * M, label: 'Check source dt' });
SC.startScheduler();
for (let t = T3 + 3 * D; t <= T3 + 3 * D + 3 * H; t += 5 * M) await tick(t);
ok(SC.gaps()[0].kind === 'not running' && status('dt').state === 'ok' && sourceChanges('dt').length === 0, '3 days of downtime followed by a good first run record nothing', { gap: SC.gaps()[0]?.kind, state: status('dt').state, n: sourceChanges('dt').length });
// Three days off, then failing: overdue only after 3 h of running time.
SC._test.reset({ keepKv: true });
const T3b = T3 + 7 * D;
SC._test.pin(T3b);
let dtUp = false;
job('dt', { everyMs: H, firstDelayMs: 0, label: 'Check source dt', behave: () => { if (!dtUp) throw new Error('down'); return {}; } });
SC.startScheduler();
for (let t = T3b; t <= T3b + 2 * H; t += 5 * M) await tick(t);
ok(status('dt').state === 'retrying' && !status('dt').overdueSince, 'failing right after a long downtime is not overdue at once (it is measured in running time)', status('dt').state);
for (let t = T3b + 2 * H + 5 * M; t <= T3b + 4 * H; t += 5 * M) await tick(t);
ok(status('dt').state === 'overdue', '…but it is once it has failed for 3 h of running time', status('dt').state);
dtUp = true;

// ───────────────────────── 7. Frozen, and the flood guard ─────────────────────────
console.log('Frozen sources, and many at once');
SC._test.reset();
const T4 = at('2026-12-10T00:00:00Z');
SC._test.pin(T4);
let newest = '2026-11-20';
job('frz', { everyMs: H, firstDelayMs: 0, expectNewestDays: 7, label: 'Check source frz', behave: () => ({ fresh: true, newest }) });
SC.startScheduler();
for (let t = T4; t <= T4 + 2 * H; t += 10 * M) await tick(t);
ok(status('frz').state === 'frozen' && sourceChanges('frz').length === 1 && /newest data is from 2026-11-20/.test(sourceChanges('frz')[0].title), 'newest older than expectNewestDays: "frozen", and one change', sourceChanges('frz').map((c: any) => c.title));
newest = '2026-12-09';
for (let t = T4 + 2 * H + 10 * M; t <= T4 + 4 * H; t += 10 * M) await tick(t);
ok(status('frz').state === 'ok' && sourceChanges('frz').length === 2 && sourceChanges('frz').some((c: any) => c.key.startsWith('source:frozen-ended:frz:')), 'updating again: one recovery change', sourceChanges('frz').map((c: any) => c.key));
SC._test.reset();
const T5 = at('2026-12-11T00:00:00Z');
SC._test.pin(T5);
for (let i = 0; i < 5; i++) job(`fl${i}`, { everyMs: H, firstDelayMs: i * 1000, expectNewestDays: 2, light: true, label: `Flood ${i}`, behave: () => ({ newest: '2026-01-01' }) });
SC.startScheduler();
for (let t = T5; t <= T5 + 70 * M; t += 5 * M) await tick(t);
const flood = sourceChanges().filter((c: any) => /Flood/.test(c.title));
ok(flood.length === 1 && /^5 data sources froze within the same hour: Flood 0/.test(flood[0].title) && flood[0].key.startsWith('source:frozen:summary:'), 'five sources freezing within one hour: one summary change, not five', flood.map((c: any) => c.title));
// Only an older copy, with old dates: the source did not answer, so that says nothing about it updating.
SC._test.reset(); SC._test.pin(T5 + 2 * H);
job('frz-old', { everyMs: H, firstDelayMs: 0, expectNewestDays: 7, label: 'Check source frz-old', behave: () => ({ fresh: false, newest: '2026-11-20', detail: 'older copy' }) });
SC.startScheduler(); await tick(T5 + 2 * H);
ok(status('frz-old').state === 'stale copy' && !status('frz-old').frozenSince, 'a run on an older copy with old dates is a stale copy, not "frozen" (frozen means the source answered)', status('frz-old'));
// A run that worked on a copy older than its interval: "ok", marked as not refreshed, and not retried early.
job('old-copy', { everyMs: H, firstDelayMs: 0, label: 'Check source old-copy', behave: (ctx) => ({ fresh: true, fetchedAt: new Date(ctx.now - 3 * H).toISOString() }) });
await tick(T5 + 2 * H + 5000);
const oc = status('old-copy');
ok(oc.state === 'ok' && oc.notRefreshed && oc.nextKind === 'regular' && Date.parse(oc.nextAt!) - Date.parse(oc.lastRunAt!) === H, 'an ok run on a copy older than its interval stays "ok", is marked "did not refresh", and is not retried early', oc);
// The rule a job was judged frozen by is kept beside frozenSince (fixes2 item 8a, F7, correction 6): a
// job marked frozen under another rule is judged under its current one, silently.
{
  const TF = at('2026-12-20T06:00:00Z');
  const cal = (id: string, o: { ahead?: number; newestDays?: number; newest: () => string }) => SC.registerJob({ id, label: `Check calendar ${id}`, group: 'calendar', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [], expectAheadDays: o.ahead, expectNewestDays: o.newestDays, run: async () => ({ fresh: true, newest: o.newest() }) });
  const queued = (id: string) => CH.kvGet('sched:pending-source', []).filter((p: any) => p.id === id);
  /** As if the terminal restarted at `t` with the job registered by `register`; `edit` changes its saved state first. */
  const restart = async (t: number, id: string, register: () => void, edit?: (st: any) => void) => {
    SC._test.reset({ keepKv: true });
    if (edit) { const st = CH.kvGet(`sched:${id}`, null); edit(st); CH.kvSet(`sched:${id}`, st); }
    SC._test.pin(t); register(); SC.startScheduler(); await tick(t);
  };
  // Frozen under 45 days ahead, its alarm still queued, then the rule becomes −40 within the hour.
  SC._test.reset(); SC._test.pin(TF);
  cal('rule-q', { ahead: 45, newest: () => '2026-12-31' });
  SC.startScheduler(); await tick(TF);
  ok(status('rule-q').state === 'frozen' && queued('rule-q').length === 1 && SC._test.state('rule-q').frozenRule === 'ahead:45', 'a calendar listing 11 days ahead, under a 45-day rule: frozen, its alarm queued for the end of the hour, the rule kept', { state: status('rule-q').state, queued: queued('rule-q').length, rule: SC._test.state('rule-q')?.frozenRule });
  await restart(TF + 10 * M, 'rule-q', () => cal('rule-q', { ahead: -40, newest: () => '2026-12-31' }));
  for (let t = TF + 15 * M; t <= TF + 2 * H; t += 15 * M) await tick(t);
  ok(status('rule-q').state === 'ok' && !queued('rule-q').length && sourceChanges('rule-q').length === 0 && SC._test.state('rule-q').frozenRule === 'ahead:-40', 'its rule changed to −40 (a yearly calendar): cleared on the next fresh run, and nothing is recorded: no "Calendar extended", and the queued "Calendar not extended" is dropped (F7)', { state: status('rule-q').state, queued: queued('rule-q'), changes: sourceChanges('rule-q').map((c: any) => c.title) });
  // The same alarm queued, the terminal stopped within that hour, and the new version started after the
  // hour ended (from a state with the old rule kept, or with none kept, as the main branch saves it): the
  // first tick does not record it; the job's first run drops it.
  for (const edit of [undefined, (st: any) => { delete st.frozenRule; }]) {
    SC._test.reset(); SC._test.pin(TF);
    cal('rule-h', { ahead: 45, newest: () => '2026-12-31' });
    SC.startScheduler(); await tick(TF);
    const was = queued('rule-h').length;
    await restart(TF + 70 * M, 'rule-h', () => SC.registerJob({ id: 'rule-h', label: 'Check calendar rule-h', group: 'calendar', everyMs: 6 * H, firstDelayMs: 30_000, sourceIds: [], expectAheadDays: -40, run: async () => ({ fresh: true, newest: '2026-12-31' }) }), edit);
    const atStart = { recorded: sourceChanges('rule-h').length, queued: queued('rule-h').length };
    for (let t = TF + 70 * M + 35_000; t <= TF + 3 * H; t += 15 * M) await tick(t);
    ok(was === 1 && atStart.recorded === 0 && atStart.queued === 1 && sourceChanges('rule-h').length === 0 && !queued('rule-h').length && status('rule-h').state === 'ok',
      `an alarm queued under the old rule by a version stopped within the hour (${edit ? 'no rule kept' : 'its rule kept'}), the new version started after the hour: not recorded at the first tick, dropped by the job’s first run`, { was, atStart, after: sourceChanges('rule-h').map((c: any) => c.title), queued: queued('rule-h').length, state: status('rule-h').state });
  }
  // Frozen long ago (its alarm recorded), then the rule changes: cleared silently.
  SC._test.reset(); SC._test.pin(TF);
  cal('rule-r', { ahead: 45, newest: () => '2026-12-17' });
  SC.startScheduler(); for (let t = TF; t <= TF + 2 * H; t += 30 * M) await tick(t);
  const alarm = sourceChanges('rule-r');
  await restart(TF + 3 * H, 'rule-r', () => cal('rule-r', { ahead: -40, newest: () => '2026-12-17' }));
  for (let t = TF + 3 * H + 30 * M; t <= TF + 5 * H; t += 30 * M) await tick(t);
  ok(alarm.length === 1 && /^Calendar not extended: Check calendar rule-r lists nothing after 2026-12-17$/.test(alarm[0].title) && status('rule-r').state === 'ok' && sourceChanges('rule-r').length === 1, 'frozen under 45 with its alarm recorded, then judged under −40: "ok", with no "Calendar extended"', sourceChanges('rule-r').map((c: any) => c.title));
  // State saved before the rule was kept (as the main branch saves it), the same rule, still frozen.
  SC._test.reset(); SC._test.pin(TF);
  let oldNewest = '2026-12-01';
  cal('rule-old', { newestDays: 7, newest: () => oldNewest });
  SC.startScheduler(); for (let t = TF; t <= TF + 2 * H; t += 30 * M) await tick(t);
  const since = status('rule-old').frozenSince;
  await restart(TF + 3 * H, 'rule-old', () => cal('rule-old', { newestDays: 7, newest: () => oldNewest }), (st) => { delete st.frozenRule; });
  for (let t = TF + 3 * H + 30 * M; t <= TF + 5 * H; t += 30 * M) await tick(t);
  ok(status('rule-old').state === 'frozen' && status('rule-old').frozenSince === since && sourceChanges('rule-old').length === 1 && SC._test.state('rule-old').frozenRule === 'newest:7', 'state saved without the rule, still frozen under the same rule: frozen since the same time, no second alarm, and the rule now kept (correction 6)', { state: status('rule-old').state, since, now: status('rule-old').frozenSince, changes: sourceChanges('rule-old').map((c: any) => c.key) });
  // State saved without the rule, and no longer frozen: cleared, with no "updating again".
  oldNewest = '2026-12-20';
  await restart(TF + 6 * H, 'rule-old', () => cal('rule-old', { newestDays: 7, newest: () => oldNewest }), (st) => { delete st.frozenRule; });
  for (let t = TF + 6 * H + 30 * M; t <= TF + 8 * H; t += 30 * M) await tick(t);
  ok(status('rule-old').state === 'ok' && sourceChanges('rule-old').length === 1, 'state saved without the rule, no longer frozen: cleared, with no "updating again" (a recovery in that one run goes unsaid)', sourceChanges('rule-old').map((c: any) => c.title));
  // A yearly calendar (−40): frozen only once its last date passed more than 40 days ago, and the alarm says so.
  SC._test.reset(); SC._test.pin(TF);
  cal('rule-late', { ahead: -40, newest: () => '2026-11-09' }); // 41 days before 20 Dec
  cal('rule-quiet', { ahead: -40, newest: () => '2026-11-11' }); // 39 days before
  SC.startScheduler(); for (let t = TF; t <= TF + 2 * H; t += 30 * M) await tick(t);
  const late = sourceChanges('rule-late');
  ok(status('rule-late').state === 'frozen' && status('rule-quiet').state === 'ok' && late.length === 1 && /^This calendar’s last date passed more than 40 days ago and no new calendar is listed\. Until it is extended/.test(late[0].detail), 'under −40, a calendar whose last date passed 41 days ago is frozen and says its last date passed more than 40 days ago; one at 39 days is ok', { late: status('rule-late').state, quiet: status('rule-quiet').state, detail: late[0]?.detail });
}

// ───────────────────────── 8. Never twice at once ─────────────────────────
console.log('A run longer than its interval');
SC._test.reset();
const T6 = at('2026-12-12T00:00:00Z');
SC._test.pin(T6);
let running = 0, maxRunning = 0; let finishLong: () => void = () => {};
const long = job('long', { everyMs: 10 * M, firstDelayMs: 0, behave: async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise<void>((r) => { finishLong = r; }); running--; return { fresh: true }; } });
SC.startScheduler();
for (let t = T6; t <= T6 + 30 * M; t += M) await SC._test.tick(t);
ok(long.length === 1 && maxRunning === 1 && status('long').state === 'running', 'a 10-minute job still running after 30 minutes is not started again', { runs: long.length, maxRunning });
finishLong(); await new Promise((r) => setImmediate(r));
await SC._test.tick(T6 + 31 * M); await new Promise((r) => setImmediate(r));
ok(long.length === 2 && maxRunning === 1, 'once it ends, the next run starts (it is overdue), still one at a time', { runs: long.length, maxRunning });
finishLong(); await SC._test.idle();
// runJobSoon: several asks make one run; an ask during a run means one more run after it.
let soonRuns = 0; const hold: { fn: null | (() => void) } = { fn: null };
SC.registerJob({ id: 'soon', label: 'Soon', group: 'world', everyMs: 6 * H, firstDelayMs: 6 * H, sourceIds: [], run: async (ctx: Ctx) => { soonRuns++; if (soonRuns === 2) await new Promise<void>((r) => { hold.fn = r; }); return { detail: ctx.reason }; } });
const tS = T6 + 40 * M;
SC._test.pin(tS);
SC.runJobSoon('soon', 1000); SC.runJobSoon('soon', 1000); SC.runJobSoon('soon', 5000);
await tick(tS + 500); ok(soonRuns === 0, 'runJobSoon waits for its delay', soonRuns);
await tick(tS + 1000);
ok(soonRuns === 1 && status('soon').detail === 'soon', 'three asks within the delay make one run, with reason "soon"', soonRuns);
SC._test.pin(tS + 10_000); SC.runJobSoon('soon', 0); await SC._test.tick(tS + 10_000);
SC.runJobSoon('soon', 0); // asked again while that run is under way
await SC._test.tick(tS + 11_000);
ok(soonRuns === 2 && status('soon').running, 'the second ask started a run that is still going', soonRuns);
hold.fn?.(); await SC._test.idle(); await tick(tS + 15_000);
ok(soonRuns === 3, 'an ask during a run means one more run once it ends', soonRuns);
// A run that starts after the ask answers it (fixes2 item 7). Live on 1 Dec, live-data asked market-lists
// at 22:30:33 to run within 60 s; its first-delay run started at 22:31:06, took 163 s, and ran again at
// once as "soon", reading every list a second time. Ticks every 4 s, so the run starts at +93 s, a few
// seconds after it is due, as it does live.
{
  SC._test.reset();
  const TR = at('2026-12-13T06:00:00Z');
  SC._test.pin(TR);
  const sec = () => (SC._test.now() - TR) / 1000;
  const holds: { until: number; r: () => void }[] = [];
  const holdFor = (ms: number) => new Promise<void>((r) => holds.push({ until: SC._test.now() + ms, r }));
  const runs: Record<string, { t: number; reason: string }[]> = { repro: [], during: [], self: [] }; const asked: Record<string, number> = {};
  const soonJob = (id: string, firstDelayMs: number, behave: (n: number) => Promise<void>) => SC.registerJob({ id: `soon-${id}`, label: `Check soon ${id}`, group: 'politics', everyMs: 6 * H, firstDelayMs, sourceIds: [],
    run: async (ctx: Ctx) => { runs[id].push({ t: (ctx.now - TR) / 1000, reason: ctx.reason }); await behave(runs[id].length); return { fresh: true }; } });
  const ask = (id: string, ms: number) => { asked[id] = sec(); SC.runJobSoon(`soon-${id}`, ms); };
  soonJob('repro', 90_000, () => holdFor(163_000));
  soonJob('during', 300_000, async (n) => { if (n === 1) { await holdFor(4_000); ask('during', 120_000); await holdFor(16_000); } }); // asks, mid-run, for a run 2 minutes later
  soonJob('self', 600_000, async (n) => { if (n === 1) ask('self', 120_000); }); // as outbreaks.ts asks for itself while pages are left
  SC.startScheduler();
  const tickTo = async (endS: number, from = 1) => {
    for (let s = from; s <= endS; s += 4) {
      await SC._test.tick(TR + s * 1000);
      if (s === 57) ask('repro', 60_000); // asked 33 s before its first-delay run, to run within a minute
      for (const h of holds.filter((x) => x.until <= TR + s * 1000)) { holds.splice(holds.indexOf(h), 1); h.r(); }
      for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
    }
  };
  await tickTo(300);
  ok(runs.repro.length === 1 && runs.repro[0].t === 93 && runs.repro[0].reason === 'start', 'asked at +57 s to run within a minute, a job whose first-delay run starts at +93 s and takes 163 s runs once by +300 s: that run answered the ask', runs.repro);
  await tickTo(1100, 301);
  const after = (id: string) => (runs[id][1] ? runs[id][1].t - asked[id] : undefined);
  ok(runs.during.length === 2 && runs.during[1].reason === 'soon' && after('during')! >= 120 && after('during')! < 124, 'an ask made during a run gives exactly one more run, at the time asked (2 minutes after the ask)', { runs: runs.during, asked: asked.during });
  ok(runs.self.length === 2 && runs.self[1].reason === 'soon' && after('self')! >= 120 && after('self')! < 124, 'a job that asks for itself during its run (as outbreaks.ts does) gets exactly one more run, 2 minutes later', { runs: runs.self, asked: asked.self });
  for (const h of holds.splice(0)) h.r();
  await SC._test.idle();
}

// ───────────────────────── 8b. Waiting for another job ─────────────────────────
// fixes2 item 8b: a job that can do nothing until another job has run returns waitingOn. It is
// 'waiting' (never 'failed' or 'overdue') while that job has had no fresh run, runs again within seconds
// of that job's run ending, and follows the normal overdue rule once that job has run fresh.
console.log('Waiting for another job');
{
  SC._test.reset();
  const TW = at('2026-12-14T00:00:00Z');
  SC._test.pin(TW);
  let orgsData = true, eventsStuck = false;
  const orgs = job('wt-orgs', { everyMs: H, firstDelayMs: 60_000, label: 'Check organizations', behave: () => { if (!orgsData) throw new Error('down'); return { fresh: true }; } });
  const waitOn = { id: 'wt-orgs', label: 'Check organizations' };
  const events = job('wt-events', { everyMs: 30 * M, firstDelayMs: 10_000, label: 'Check events', behave: () => (orgs.length && orgsData && !eventsStuck ? { fresh: true, detail: 'events read' } : { waitingOn: waitOn, detail: 'the organizations are not read yet' }) });
  SC.startScheduler();
  const states = new Set<string>(); let statesFrom = 0; // the states seen once the events job has run that many times
  const tickTo = async (from: number, to: number) => { for (let t = from; t <= to; t += 5000) { await tick(t); if (events.length > statesFrom) states.add(status('wt-events').state); } };
  await tickTo(TW, TW + 30_000);
  const w1 = status('wt-events');
  ok(w1.state === 'waiting' && w1.lastOutcome === 'waiting' && w1.failures === 0 && w1.waitingOn?.id === 'wt-orgs' && w1.waitingOn?.label === 'Check organizations', 'run before the job it needs: "waiting", with what it waits for, and no failure counted', w1);
  ok(w1.detail === 'Waiting for Check organizations: the organizations are not read yet' && (w1.detail.match(/Waiting for/g) || []).length === 1, 'the detail reads "Waiting for <label>: <detail>", the prefix exactly once', w1.detail);
  await tickTo(TW + 35_000, TW + 2 * H);
  const firstOrgs = orgs[0].now, afterOrgs = events.find((r) => r.now >= firstOrgs);
  ok(!!afterOrgs && afterOrgs.now - firstOrgs <= 10_000 && status('wt-events').state === 'ok' && !status('wt-events').waitingOn, 'it runs within seconds of that job’s run ending, and is "ok" once it has what it needs', { orgs: (firstOrgs - TW) / 1000, events: events.map((r) => (r.now - TW) / 1000).slice(0, 4) });
  // The organizations are lost and the source fails for 5 hours: the events wait all that time.
  const freshBefore = status('wt-events').lastFreshAt!, okBefore = status('wt-events').lastOkAt!;
  orgsData = false; states.clear();
  const nBefore = events.length, orgsBefore = orgs.length; statesFrom = nBefore;
  await tickTo(TW + 2 * H + 5000, TW + 7 * H);
  const w2 = status('wt-events'), waitRuns = events.slice(nBefore);
  ok([...states].every((x) => x === 'waiting' || x === 'running') && !w2.overdueSince && w2.failures === 0 && sourceChanges('wt-events').length === 0, 'its prerequisite failing for 5 hours (beyond its own 2-hour overdue time): "waiting" from its first run after that, never "failed" or "overdue", nothing recorded', { states: [...states], overdueSince: w2.overdueSince, failures: w2.failures });
  ok(status('wt-orgs').state === 'overdue' && sourceChanges('wt-orgs').length === 1, 'the wait that does not end is reported on the prerequisite itself: it is the one overdue', status('wt-orgs').state);
  ok(w2.lastFreshAt === freshBefore && w2.lastOkAt === okBefore && waitRuns.length > 0 && waitRuns.every((r) => r.lastSuccessAt === Date.parse(freshBefore)), 'waiting runs do not move lastFreshAt or lastOkAt: the next run still measures what is new from the last run that read', { freshBefore, fresh: w2.lastFreshAt, ok: w2.lastOkAt, since: waitRuns.map((r) => r.lastSuccessAt).slice(0, 3) });
  const orgsEnds = orgs.slice(orgsBefore).map((r) => r.now);
  ok(orgsEnds.length >= 5 && orgsEnds.every((e) => events.some((r) => r.now > e && r.now - e <= 10_000)), 'each failed run of the prerequisite is followed within seconds by a run of the waiting job (fresh or not)', orgsEnds.map((e) => (e - TW) / 60_000));
  // The organizations come back, but the events still wait (a fault of their own): the normal rule applies.
  orgsData = true; eventsStuck = true;
  await tickTo(TW + 7 * H + 5000, TW + 7 * H + 30 * M);
  const w3 = status('wt-events');
  ok(w3.state === 'overdue' && !!w3.overdueSince && Date.parse(w3.overdueSince) - Date.parse(status('wt-orgs').lastFreshAt!) <= 20_000, 'still waiting after the prerequisite’s fresh run, and past its overdue time: "overdue" at once', { state: w3.state, overdueSince: w3.overdueSince, orgsFresh: status('wt-orgs').lastFreshAt });
  eventsStuck = false;
  await tickTo(TW + 7 * H + 30 * M + 5000, TW + 8 * H + 10 * M);
  ok(status('wt-events').state === 'ok' && sourceChanges('wt-events').length === 2, 'reading again: "ok", with one change in and one out', sourceChanges('wt-events').map((c: any) => c.key));
  // An id that is no job: not waiting (it would hold the overdue clock for ever), and the detail names it.
  job('wt-unknown', { everyMs: H, firstDelayMs: 0, label: 'Check unknown', behave: () => ({ waitingOn: { id: 'no-such-job', label: 'No such job' }, detail: 'nothing to read' }) });
  await tick(TW + 8 * H + 15 * M);
  const u = status('wt-unknown');
  ok(u.state === 'failed' && !u.waitingOn && u.lastOutcome === 'failed' && /unknown job, “no-such-job”: nothing to read/.test(u.detail || ''), 'waiting for an id that is no job is not waiting: the run failed, and the detail names the id', u);
  await SC._test.idle();
}
// A wait kept for a job that is no longer registered (a later version dropped it) holds nothing either
// (nit 17c): if the waiting job's next run never ends, it is reported at its own overdue time.
console.log('Waiting for a job that is no longer registered');
{
  SC._test.reset();
  const TG = at('2026-12-15T00:00:00Z');
  SC._test.pin(TG);
  let orphanRuns = 0, release = () => { /* set by the run that never ends */ };
  job('wt-gone', { everyMs: H, firstDelayMs: D, label: 'Check gone' });
  job('wt-orphan', { everyMs: 30 * M, firstDelayMs: 10_000, label: 'Check orphan', behave: () => (++orphanRuns === 1 ? { waitingOn: { id: 'wt-gone', label: 'Check gone' }, detail: 'not read yet' } : new Promise((r) => { release = () => r({ fresh: true }); })) });
  SC.startScheduler();
  await tick(TG + 15_000);
  const w = status('wt-orphan');
  SC.removeJob('wt-gone');
  // Its run from +10 minutes on never ends (the tick helper would wait for it): tick without waiting.
  for (let t = TG + 5 * M; t <= TG + 2 * H + 10 * M; t += 5 * M) { await SC._test.tick(t); for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r)); }
  const o = status('wt-orphan');
  ok(w.state === 'waiting' && w.waitingOn?.id === 'wt-gone' && orphanRuns === 2 && o.running && !!o.overdueSince && Date.parse(o.overdueSince) - TG <= 2 * H + 5 * M,
    'a wait kept for a job no longer registered holds nothing: the next run, never ending, is reported overdue at the job’s own time (2 hours)', { first: w.state, runs: orphanRuns, overdueSince: o.overdueSince });
  release();
  await SC._test.idle();
}

// ───────────────────────── 9. A connector re-reading its cache ─────────────────────────
console.log('Connectors: a re-read is no news');
const CON = await imp('server/web/connectors.ts');
const G = await imp('server/graph.ts');
const LV = await imp('server/live.ts');
SC._test.unpin();
seed('chkconn:list', [1, 2, 3], new Date(Date.now() - M).toISOString());
let graphChanges = 0; G.onGraphChange(() => { graphChanges++; });
const heard: boolean[] = []; CON.onConnectorRun((id: string, good: boolean, changed: boolean) => { if (id === 'check-reread') heard.push(changed); });
CON.registerConnector({ id: 'check-reread', label: 'Check re-read', provides: 'nothing', sourceIds: ['terminal-audit'], everyHours: 24, run: async () => {
  const r = await CA.cached('chkconn:list', 86400, async () => { throw new Error('should not be fetched'); });
  return { detail: `${r.data.length} items`, fetchedAt: r.fetchedAt, counts: { items: r.data.length } };
} });
LV.flush();
await CON.runConnector('check-reread'); await CON.runConnector('check-reread');
const ev = LV.flush();
ok(heard.join() === 'true,false' && graphChanges === 1, 'the first run since start counts as a change; the same copy and counts again is not one', { heard, graphChanges });
ok(!ev || !ev.sources.some((s: string) => /chkconn|graph|connector/.test(s)), 'and nothing is published to open pages for it', ev?.sources);
ok(CON.connectorsStatus().find((c: any) => c.id === 'check-reread')?.nextAt && SC.jobIds().includes('check-reread'), 'a connector is a job of the scheduler, with its next run shown');
const newBefore = SC.jobStatus('check-reread').lastNewAt;
CON._test.forgetRuns(); // as after a restart: the web is rebuilt from the same copy
await new Promise((r) => realSetTimeout(r, 5));
await CON.runConnector('check-reread');
ok(heard.at(-1) === true && SC.jobStatus('check-reread').lastNewAt === newBefore, 'after a restart, re-reading the same copy rebuilds the web but is not "new information" on the Data page', { heard, newBefore, after: SC.jobStatus('check-reread').lastNewAt });

// ───────────────────────── 10. The cache ─────────────────────────
console.log('Cache: max age, 304, invalidation, empty answers');
let fetches = 0;
seed('tst:max', { v: 1 }, new Date(Date.now() - 12 * H).toISOString());
const read24 = (maxAgeSec?: number) => CA.cached('tst:max', 86400, async () => { fetches++; return { v: 2 }; }, maxAgeSec ? { maxAgeSec, grace: 0 } : {});
const plain = await read24();
ok(plain.data.v === 1 && fetches === 0, 'a 12-hour-old copy with a 24-hour lifetime is served as it is', plain.data);
const due = await read24(SC.maxAgeSecOf(12 * H));
ok(due.data.v === 2 && fetches === 1 && !due.stale, 'read with ctx.maxAgeSec by a 12-hour job, the same key is fetched again', { data: due.data, fetches });
// Conditional requests: a 304 keeps the payload, moves the retrieval time, publishes nothing.
const asked: Record<string, string>[] = [];
globalThis.fetch = (async (_u: any, init: any) => {
  const h = Object.fromEntries(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  asked.push(h);
  if (h['if-none-match'] === '"v1"') return new Response(null, { status: 304, headers: { etag: '"v1"' } });
  return new Response(JSON.stringify({ rows: [1, 2] }), { status: 200, headers: { etag: '"v1"', 'last-modified': 'Mon, 30 Nov 2026 08:00:00 GMT' } });
}) as typeof fetch;
const condRead = () => CA.cached('tst:cond', 3600, async (v: any) => { const t = await CA.fetchConditional('https://example.org/data.json', v); return t === CA.NOT_MODIFIED ? t : JSON.parse(t); }, { conditional: true, maxAgeSec: 0.001, grace: 0 });
const c1 = await condRead();
await new Promise((r) => realSetTimeout(r, 15));
LV.flush();
const c2 = await condRead();
const evCond = LV.flush();
await CA.pendingWrites(); // the disk copy is written in the background
const disk = (() => { try { return JSON.parse(fs.readFileSync(cacheFile('tst:cond'), 'utf8')); } catch (e: any) { return { error: e.message }; } })();
ok(c1.data.rows.length === 2 && !asked[0]['if-none-match'] && asked[1]['if-none-match'] === '"v1"' && asked[1]['if-modified-since'] === 'Mon, 30 Nov 2026 08:00:00 GMT', 'the held copy’s ETag and Last-Modified are sent', asked);
ok(JSON.stringify(c2.data) === JSON.stringify(c1.data) && c2.fetchedAt > c1.fetchedAt && !c2.stale, 'a 304 keeps the payload and advances fetchedAt', [c1.fetchedAt, c2.fetchedAt]);
ok(!evCond && disk.etag === '"v1"' && disk.fetchedAt === c2.fetchedAt && disk.payload.rows.length === 2, 'and publishes nothing; the disk copy has the new time and keeps its validators', { evCond, disk });
const hi = await CA.headInfo('https://example.org/data.json');
ok(hi.status === 200 && hi.etag === '"v1"' && asked.at(-1) !== undefined, 'headInfo reads the status and validators', hi);
globalThis.fetch = offline;
// invalidate(prefix)
seed('wb:check:x', { v: 'old' }, new Date(Date.now() - M).toISOString()); seed('wbx:check:y', { v: 'old' }, new Date(Date.now() - M).toISOString());
let wbFetches = 0;
const readWb = (key: string) => CA.cached(key, 86400, async () => { wbFetches++; return { v: 'new' }; }, { grace: 0 });
await readWb('wb:check:x');
ok(wbFetches === 0, 'a copy inside its lifetime is not fetched', wbFetches);
CA.invalidate('wb');
const inv = await readWb('wb:check:x'); const other = await readWb('wbx:check:y');
ok(inv.data.v === 'new' && wbFetches === 1 && other.data.v === 'old', 'invalidate("wb") makes an older copy under that prefix (and only that one) fetch again', { inv: inv.data, wbFetches, other: other.data });
await CA._test.forget('wb:check:x'); CA._test.resetEpochs();
const again = await readWb('wb:check:x');
ok(again.data.v === 'new' && wbFetches === 1, 'the epoch is kept in the key-value store (a fetch after it counts as current)', wbFetches);
// requireRows: an empty answer is a failure, and the last good copy is served, labelled stale.
const goodAt = new Date(Date.now() - 2 * D).toISOString();
seed('tst:rows', [{ id: 1 }, { id: 2 }], goodAt);
const rowsRead = await CA.cached('tst:rows', 86400, async () => CA.requireRows([], 1, 'Check list'), { grace: 0 });
ok(rowsRead.stale && rowsRead.fetchedAt === goodAt && rowsRead.data.length === 2, 'requireRows([]) fails: the last good copy is served, marked stale with its date', rowsRead);
let thrown = ''; try { CA.requireRows({ a: 1 }, 5, 'Check map'); } catch (e: any) { thrown = e.message; }
ok(/Check map: only 1 row, fewer than the 5 expected/.test(thrown) && CA.requireRows([1, 2], 2, 'x').length === 2, 'requireRows counts rows (or keys) and says what it expected', thrown);
// Errors in words: an answer that is not JSON is described, never quoted (the Data page once showed
// `{ "head" …` when Wikidata cut an answer off). Readers split run details on semicolons: none in it.
const notJson: [string, string, string, RegExp][] = [
  ['cut off', '{"head": {"vars": ["item"]}, "results": {"bindings": [' + '{"item": {"type": "uri", "value": "http://www.wikidata.org/entity/Q1"}}, '.repeat(600), 'application/sparql-results+json', /^Non-JSON response from query\.wikidata\.org: the answer was cut off before the end \(4\d KB received\)$/],
  ['a web page', '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking your browser; please wait {x}</body></html>', 'text/html; charset=UTF-8', /^Non-JSON response from query\.wikidata\.org: a web page instead of data \(Just a moment\.\.\.\)$/],
  ['empty', '', 'application/json', /^Non-JSON response from query\.wikidata\.org: an empty answer$/],
  ['plain text', 'Service temporarily unavailable; try again later', 'text/plain; charset=utf-8', /^Non-JSON response from query\.wikidata\.org: an answer of type text\/plain instead of data \(48 bytes\), saying “Service temporarily unavailable, try again later”$/],
  ['broken data', '{"a": 1}x', 'application/json', /^Non-JSON response from query\.wikidata\.org: the answer is not valid data \(9 bytes received\)$/],
];
for (const [what, body, type, re] of notJson) {
  globalThis.fetch = (async () => new Response(body, { status: 200, headers: { 'content-type': type } })) as typeof fetch;
  let msg = ''; try { await CA.fetchJson('https://query.wikidata.org/sparql?query=x'); } catch (e: any) { msg = e.message; }
  ok(re.test(msg) && !/[{}<>;]/.test(msg), `an answer that is not JSON (${what}) is described in words: no braces, angle brackets or semicolons`, msg);
}
// A refusal says what the answer said, in words, on one line (fixes2 item 11): the status and host first, as
// several modules read them back (newsroom.ts, predictionMarkets.ts, markets.ts, providers.ts).
// GDELT's gate starts one request every 6 s and retries a 429 twice: here its answers are made up, so no gap
// and no retry (put back after the GDELT lines).
const NETg = await imp('server/net.ts');
NETg.setHostPolicy('api.gdeltproject.org', { minGapMs: 0, retries: 0 });
const refusals: [string, string, number, string, string, RegExp][] = [
  ['an HTML 503 with a title', 'https://www.example.org/data.json', 503, '<!DOCTYPE html><html><head><title>Down for maintenance</title></head><body><h1>Back soon</h1><p>We are upgrading; {sorry}.</p></body></html>', 'text/html', /^503 from www\.example\.org: Down for maintenance$/],
  ['FRED’s error_message (made up)', 'https://api.stlouisfed.org/fred/series/observations?series_id=XYZ', 400, '{"error_code":400,"error_message":"Bad Request.  The series does not exist."}', 'application/json', /^400 from api\.stlouisfed\.org: Bad Request\. The series does not exist\.$/],
  ['a validation error with its title (made up)', 'https://www.federalregister.gov/api/v1/documents.json', 400, '{"errors":[{"status":"400","title":"Invalid parameter","detail":"conditions[signing_date] must be a date"}]}', 'application/json', /^400 from www\.federalregister\.gov: Invalid parameter: conditions signing_date must be a date$/],
  ['the Federal Register’s errors object (its shape on 7 Dec 2026)', 'https://www.federalregister.gov/api/v1/documents.json', 400, '{"errors":{"proclamation_number":"is not a valid field"}}', 'application/json', /^400 from www\.federalregister\.gov: proclamation_number is not a valid field$/],
  ['a multi-line 429 (as Wikipedia’s)', 'https://en.wikipedia.org/w/api.php', 429, 'You are making too many requests to the API.\nPlease slow down, and see the etiquette page.\nIf you are unsure how, ask.', 'text/plain', /^429 from en\.wikipedia\.org: You are making too many requests to the API\.$/],
  ['a 429 in words (as GDELT’s)', 'https://api.gdeltproject.org/api/v2/doc/doc', 429, 'Please limit requests to one every 5 seconds or contact the GDELT team for larger queries.', 'text/plain', /^429 from api\.gdeltproject\.org: Please limit requests to one every 5 seconds or contact the GDELT team for larger queries\.$/],
  ['a long sentence', 'https://www.example.org/data.json', 503, `The service is unavailable while ${'the nightly maintenance of every regional database '.repeat(4)}finishes.`, 'text/plain', /^503 from www\.example\.org: The service is unavailable while the nightly maintenance of every regional database the nightly maintenance of every…$/],
];
for (const [what, url, status, body, type, re] of refusals) {
  globalThis.fetch = (async () => new Response(body, { status, headers: { 'content-type': type } })) as typeof fetch;
  let msg = ''; try { await CA.fetchJson(url); } catch (e: any) { msg = e.message; }
  const said = msg.replace(/^\d{3} from [^\s:]+: /, '');
  ok(re.test(msg) && !/[{}<>;\n]/.test(msg) && said.length <= 120 && said !== msg, `a refusal (${what}) is one line: its status and host, then what it said in at most 120 characters`, msg);
}
// The readers of those words: index.ts:928 tells GDELT's rate limit by /limit requests/, as a 429 and as a 200 in
// plain text; elections.ts:75 tells Wikipedia's by /too many requests/.
const gdelt = 'Please limit requests to one every 5 seconds or contact the GDELT team for larger queries.';
const refusedWith = async (status: number, body: string, url: string) => { globalThis.fetch = (async () => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })) as typeof fetch; try { await CA.fetchJson(url); return ''; } catch (e: any) { return e.message as string; } };
const g429 = await refusedWith(429, gdelt, 'https://api.gdeltproject.org/api/v2/doc/doc?query=x'), g200 = await refusedWith(200, gdelt, 'https://api.gdeltproject.org/api/v2/doc/doc?query=x');
const w429 = await refusedWith(429, refusals[4][3], 'https://en.wikipedia.org/w/api.php');
ok(/limit requests/i.test(g429) && /limit requests/i.test(g200) && /^Non-JSON response from api\.gdeltproject\.org: an answer of type text\/plain instead of data \(\d+ bytes\), saying “Please limit requests/.test(g200), 'GDELT’s sentence, as a 429 and as a 200 in plain text, still reads as its rate limit (index.ts:928)', [g429, g200]);
ok(/^429\b|rate limit|too many requests/i.test(w429) && /too many requests/i.test(w429), 'Wikipedia’s 429 still reads as “too many requests” (elections.ts:75)', w429);
globalThis.fetch = offline;
NETg.setHostPolicy('api.gdeltproject.org', { minGapMs: 6000, retries: 2 }); // its policy in net.ts
const quoting = ['server/cache.ts', 'server/releaseCalendars.ts', 'server/tariffs.ts', 'server/travelAdvice.ts', 'server/hazards.ts', 'server/providers.ts']
  .flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const)).filter(([, , l]) => /(new Error|throw)[^\n]*\$\{(text|t|body)\.(slice|replace)\(|JSON\.stringify\(json\)\?\.slice/.test(l)).map(([f, n]) => `${f}:${n}`);
ok(!quoting.length, 'no error quotes the answer itself: the lines item 11 names use whatItSaid, refusedError or whatCameInstead', quoting);
// The hourly upkeep removes cache files neither written nor read for 90 days; a copy still read stays.
const longAgo = new Date(Date.now() - 200 * D).toISOString(), written = new Date(Date.now() - 120 * D);
seed('tst:kept-read', { v: 1 }, longAgo); seed('tst:never-read', { v: 1 }, longAgo);
for (const k of ['tst:kept-read', 'tst:never-read']) fs.utimesSync(cacheFile(k), written, written);
const keptRead = await CA.cached('tst:kept-read', 10 * 365 * 86400, async () => { throw new Error('should not be fetched'); });
await new Promise((r) => realSetTimeout(r, 100)); // the read mark is written in the background
const upkeep = await CA.cacheUpkeep();
ok(keptRead.data.v === 1 && fs.existsSync(cacheFile('tst:kept-read')) && !fs.existsSync(cacheFile('tst:never-read')) && upkeep.counts.removed === 1, 'cache upkeep: a file written 120 days ago but still read stays; one neither written nor read for 90 days goes', { removed: upkeep.counts.removed, kept: fs.existsSync(cacheFile('tst:kept-read')) });
ok(CA.providerHealth().some((h: any) => h.provider === 'tst'), 'provider health counts these reads');
CA.saveHealth();
ok((CH.kvGet('cache:health', []) as any[]).some((h) => h.provider === 'tst'), 'provider health is kept in the key-value store (it survives a restart)');
// Disk copies on a busy machine (fixes2 item 12): writes are delayed here as a slow disk delays them. A key's
// writes land in order, and forget waits for the write under way, so a check that then removes the file is
// not undone by it (check:lists failed at random that way).
{
  const realWrite = fs.promises.writeFile, realWriteCb = fs.writeFile;
  const delays: number[] = []; const later = (ms: number) => new Promise((r) => realSetTimeout(r, ms));
  (fs.promises as any).writeFile = async (...a: any[]) => { await later(delays.shift() ?? 0); return (realWrite as any)(...a); };
  (fs as any).writeFile = (...a: any[]) => { realSetTimeout(() => (realWriteCb as any)(...a), delays.shift() ?? 0); };
  try {
    let n = 0;
    const readOne = () => CA.cached('tst:slow-one', 3600, async () => `copy ${++n}`, { maxAgeSec: 3600 });
    delays.push(200); await readOne();
    await CA._test.forget('tst:slow-one'); fs.rmSync(cacheFile('tst:slow-one'), { force: true });
    await later(300); // other work meanwhile: a write still on its way would land now
    const again = await readOne();
    ok(again.data === 'copy 2' && n === 2, 'writes taking 200 ms: a key forgotten, its file removed, is fetched again (forget waited for the write under way)', { data: again.data, fetches: n });
    delays.push(200, 0);
    await CA.cached('tst:slow-two', 3600, async () => 'first', { maxAgeSec: 0 });
    await CA.cached('tst:slow-two', 3600, async () => 'second', { maxAgeSec: 0 });
    await CA.pendingWrites(); await later(300);
    const held = JSON.parse(fs.readFileSync(cacheFile('tst:slow-two'), 'utf8')).payload;
    ok(held === 'second', 'two copies of one key, the first written slowly: they land in order, and the disk holds the second', held);
  } finally { (fs.promises as any).writeFile = realWrite; (fs as any).writeFile = realWriteCb; }
}

// ───────────────────────── 11. emitNew ─────────────────────────
console.log('emitNew: baselines and trimming');
const item = (k: string) => ({ key: k, kind: 'data', entityIds: [], title: k, sourceId: 'terminal-audit', quality: 'estimate', importance: 3, at: '2026-11-30T00:00:00Z' });
const e1 = CH.emitNew('chk-keep', ['a', 'b', 'c'].map(item), 3);
const e2 = CH.emitNew('chk-keep', ['a', 'b', 'c', 'd'].map(item), 3);
const e3 = CH.emitNew('chk-keep', ['a', 'b', 'c', 'd'].map(item), 3);
const e4 = CH.emitNew('chk-keep', ['c', 'd', 'e'].map(item), 3);
ok(e1.baseline && e2.recorded === 1 && e3.recorded === 0 && e4.recorded === 1, 'with keep 3, a current item is never announced again (only d, then e)', [e1, e2, e3, e4]);
const z1 = CH.emitNew('chk-empty', []); const z2 = CH.emitNew('chk-empty', ['a', 'b'].map(item)); const z3 = CH.emitNew('chk-empty', ['a', 'b', 'c'].map(item));
ok(z1.waiting && !z1.baseline && z2.baseline && z2.recorded === 0 && z3.recorded === 1, 'an empty first snapshot is not a baseline: the first real one is', [z1, z2, z3]);
const m1 = CH.emitNew('chk-min', ['a'].map(item), 20000, { minBaseline: 3 }); const m2 = CH.emitNew('chk-min', ['a', 'b', 'c'].map(item), 20000, { minBaseline: 3 });
ok(m1.waiting && m2.baseline, 'minBaseline refuses a too-small first snapshot', [m1, m2]);
const n1 = CH.emitNew('chk-zero', [], 20000, { minBaseline: 0 }); const n2 = CH.emitNew('chk-zero', ['a'].map(item), 20000, { minBaseline: 0 });
ok(n1.baseline && n2.recorded === 1, 'minBaseline 0: "nothing now" is a real first state (a list of changes, reminders within 24 h)', [n1, n2]);
CH.kvSet('seen:chk-legacy', ['x', 'y']);
ok(CH.emitNew('chk-legacy', ['x', 'y', 'z'].map(item)).recorded === 1, 'a list stored by the earlier version is read too');
const late = CH.lateChange({ ...item('late'), importance: 6, detail: 'Released' }, '2026-11-29T01:10:00Z');
ok(late.importance === 5 && /^Released\. Found after the terminal was not running, since 2026-11-29 01:10 UTC\. Importance lowered to 5: found late\.$/.test(late.detail!), 'lateChange: says so and is one less important, and says the importance it keeps', late);
// The importance a late change keeps is the one its text states (fixes2 item 15, F3): no note when it cannot drop.
const lowest = CH.lateChange({ ...item('lowest'), importance: 1 }, '2026-12-05T00:00:00Z');
const floored = CH.lateChange({ ...item('floored'), importance: 5, detail: 'Lowered to normal precautions' }, '2026-12-05T00:00:00Z', undefined, 5);
const under = CH.lateChange({ ...item('under'), importance: 7 }, '2026-12-05T00:00:00Z', undefined, 5);
const above = CH.lateChange({ ...item('above'), importance: 4 }, '2026-12-05T00:00:00Z', undefined, 5);
ok(lowest.importance === 1 && lowest.detail === 'Found after the terminal was not running, since 2026-12-05 00:00 UTC.' && floored.importance === 5 && floored.detail === 'Lowered to normal precautions. Found after the terminal was not running, since 2026-12-05 00:00 UTC.',
  'a late change whose importance cannot drop (importance 1, or held by its floor) keeps it, and its text says nothing about lowering', [lowest, floored]);
ok(under.importance === 6 && /Importance lowered to 6: found late\.$/.test(under.detail!) && above.importance === 4 && !/lowered/.test(above.detail!), 'a floor below the importance lowers it by one as usual; a floor above it never raises it', [under, above]);

// ───────────────────────── 12. The audit in the feed ─────────────────────────
console.log('The audit in the change feed');
const CO = await imp('server/consistency.ts');
CO.auditToFeed();
let extra = false;
CO.registerAuditCheck(() => (extra ? [{ severity: 'warning', category: 'schedule-ending', message: 'Check: the hand-checked list of check meetings ends 2027-01-15' }] : []));
extra = true;
const af = CO.auditToFeed();
const audits = CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => /check meetings/.test(c.title));
ok(af.recorded >= 1 && audits.length === 1 && audits[0].importance === 5 && audits[0].entityIds.length === 0, 'an entity-less schedule-ending warning becomes one "data" change at importance 5', audits.map((c: any) => [c.importance, c.entityIds]));
CO.auditToFeed();
ok(CH.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => /check meetings/.test(c.title)).length === 1, 'and only once');
ok(SC.jobIds().includes('audit-to-feed') && !CO.audit(true).some((i: any) => i.category.startsWith('source-') && i.category !== 'source-disagreement' && i.category !== 'source-figures-conflict'), 'the audit-to-feed job is registered; no job here has been tried long enough to be overdue', SC.jobIds());

// ───────────────────────── 12b. Why a change is late ─────────────────────────
console.log('A late change says why it is late');
// Real runs of a job that records a change through lateChange(change, ctx.lastSuccessAt) whenever it
// is behind: after the terminal was not running, after the computer slept, after hours of failed reads
// with the terminal running, and after both. The scheduler's run judges which.
SC._test.reset();
const TW = at('2026-12-05T00:00:00Z');
let whyMode: 'ok' | 'throw' = 'ok'; const said: { behind?: any; detail: string }[] = [];
const whyJob = () => SC.registerJob({ id: 'why', label: 'Check why', group: 'maintenance', everyMs: H, firstDelayMs: 0, sourceIds: [], run: async (ctx: any) => {
  if (whyMode === 'throw') throw new Error('source down');
  if (SC.lateSinceOf(ctx, ctx.everyMs) !== undefined) said.push({ behind: ctx.behind, detail: CH.lateChange({ ...item('why'), importance: 5 }, ctx.lastSuccessAt).detail });
  return { fresh: true };
} });
const restartAt = async (t: number) => { SC._test.reset({ keepKv: true }); SC._test.pin(t); whyJob(); SC.startScheduler(); await tick(t); };
SC._test.pin(TW); whyJob(); SC.startScheduler(); await tick(TW);
await restartAt(TW + 5 * H); // the terminal was stopped for 5 hours
ok(said.length === 1 && said[0].behind?.why === 'not running' && said[0].detail === 'Found after the terminal was not running, since 2026-12-05 00:00 UTC. Importance lowered to 4: found late.', 'after 5 hours not running: “Found after the terminal was not running, since …”, and ctx.behind says so', said[0]);
await tick(TW + 10 * H, SC._test.mono() + M); // asleep: the wall clock moved 5 hours, the process’s own clock a minute
ok(said.length === 2 && said[1].behind?.why === 'asleep' && said[1].detail === 'Found after the computer was asleep, since 2026-12-05 05:00 UTC. Importance lowered to 4: found late.', 'after 5 hours asleep: “Found after the computer was asleep, since …”', said[1]);
whyMode = 'throw';
for (let t = TW + 10 * H + 5 * M; t <= TW + 15 * H; t += 5 * M) await tick(t); // five hours of failed runs, the terminal running
whyMode = 'ok';
for (let i = 0; i < 6 && said.length === 2; i++) await tick(Math.max(SC._test.now() + 5 * M, Date.parse(status('why').nextAt!)));
ok(said.length === 3 && said[2].behind?.why === 'unread' && said[2].behind.offMs === 0 && said[2].detail === 'Found late: its source could not be read since 2026-12-05 10:00 UTC. Importance lowered to 4: found late.', 'after 5 hours of failed reads with the terminal running: “Found late: its source could not be read since …”', said[2]);
const fresh3 = Date.parse(status('why').lastFreshAt!);
whyMode = 'throw';
for (let t = fresh3 + 5 * M; t <= fresh3 + 3 * H; t += 5 * M) await tick(t); // three hours failing…
whyMode = 'ok';
await restartAt(fresh3 + 7 * H); // …then four hours not running
ok(said.length === 4 && said[3].behind?.why === 'unread' && said[3].detail === `Found late: its source could not be read since ${new Date(fresh3).toISOString().slice(0, 16).replace('T', ' ')} UTC (the terminal was also not running for 4 hours of that time). Importance lowered to 4: found late.`, 'three hours failing, then four hours not running: “could not be read since … (the terminal was also not running for 4 hours of that time)”', said[3]);
ok(SC.whyLate(fresh3, fresh3 + 7 * H, 6 * H).why === 'not running', 'for a job due every 6 hours, the same time reads as “not running” (its running time is within one interval and 10 minutes)', SC.whyLate(fresh3, fresh3 + 7 * H, 6 * H));
const direct = CH.lateChange({ ...item('direct'), importance: 5 }, '2026-12-05T00:00:00Z');
const given = CH.lateChange({ ...item('given'), importance: 5 }, '2026-12-05T00:00:00Z', { why: 'asleep', offMs: 3 * H });
ok(direct.detail === 'Found after the terminal was not running, since 2026-12-05 00:00 UTC. Importance lowered to 4: found late.' && direct.importance === 4 && /^Found after the computer was asleep/.test(given.detail!), 'a direct call outside any run keeps today’s sentence; a reason passed in is used', [direct.detail, given.detail]);

// lateFound in a real job every 30 minutes: ticked a few seconds after its due time it marks nothing;
// its source failing for longer than an interval, then answering, marks the change late (and says the
// importance kept).
const AU = await imp('server/augment.ts');
SC._test.reset();
const TL = at('2026-12-06T00:00:00Z');
let lateMode: 'ok' | 'throw' = 'ok'; const lateSaid: any[] = [];
SC._test.pin(TL);
SC.registerJob({ id: 'late-found', label: 'Check late found', group: 'maintenance', everyMs: 30 * M, firstDelayMs: 0, sourceIds: [], run: async (ctx: any) => {
  if (lateMode === 'throw') throw new Error('source down');
  lateSaid.push(AU.lateFound(ctx, { ...item('late-found'), importance: 5, detail: 'Read.' }, 'the check source'));
  return { fresh: true };
} });
SC.startScheduler(); await tick(TL);
for (let i = 1; i <= 4; i++) await tick(TL + i * 30 * M + 3000 * i); // each run a few seconds after its due time
ok(lateSaid.length === 5 && lateSaid.every((c) => c.importance === 5 && c.detail === 'Read.'), 'a job every 30 minutes whose runs start a few seconds after their due time: lateFound marks nothing late', lateSaid.map((c) => [c.importance, c.detail]));
const freshL = Date.parse(status('late-found').lastFreshAt!);
lateMode = 'throw';
for (let t = freshL + 30 * M + 2000; t <= freshL + 80 * M; t += 5 * M) await tick(t); // its source down for 50 minutes, the terminal running
lateMode = 'ok';
for (let i = 0; i < 6 && lateSaid.length === 5; i++) await tick(Math.max(SC._test.now() + 5 * M, Date.parse(status('late-found').nextAt!)));
ok(lateSaid.length === 6 && lateSaid[5].importance === 4 && lateSaid[5].detail === `Read. Found late: the terminal had not read the check source in full since ${new Date(freshL).toISOString().slice(0, 16).replace('T', ' ')} UTC. Importance lowered to 4: found late.`,
  'the same job after its source failed for longer than an interval: the change found when it answers again is late, one point less, and says so', lateSaid.slice(5).map((c) => [c.importance, c.detail]));
SC._test.reset();

// The newsroom's gate: ctx.gapMs > 0 only lets it look for time off, which must then exceed 2 hours. A
// regular run a few seconds after its due time searches nothing.
{
  const NRg = await imp('server/newsroom.ts');
  (await imp('server/net.ts')).setHostPolicy('news.google.com', { minGapMs: 0, concurrency: 6 });
  const asked: string[] = [];
  const rss = (url: string) => { const h = crypto.createHash('sha1').update(url).digest('hex').slice(0, 10); return `<?xml version="1.0"?><rss version="2.0"><channel><title>Check feed</title><item><title>Check headline ${h} about the harbour works</title><link>https://example.org/news/${h}</link><pubDate>${new Date(Date.now() - 10 * M).toUTCString()}</pubDate></item></channel></rss>`; };
  globalThis.fetch = (async (u: any) => { const url = String(u); asked.push(url); return new Response(rss(url), { status: 200, headers: { 'content-type': 'application/rss+xml' } }); }) as typeof fetch;
  const TN = at('2026-12-06T06:00:00Z');
  SC._test.pin(TN); SC._test.setSpacing(0); SC._test.only(['news']);
  NRg.startNews(); SC.startScheduler();
  await tick(TN + 3000); // the run at start
  const first = status('news');
  const searches = () => asked.filter((u) => /after:/.test(decodeURIComponent(u))).length;
  await tick(Date.parse(first.nextAt!) + 4000); // the regular run, 4 seconds after its due time
  const second = status('news');
  ok(first.lastOutcome === 'fresh' && second.runs === 2 && second.lastReason === 'regular' && second.lastOutcome === 'fresh' && searches() === 0 && !NRg.newsStatus().backfill,
    'news: a regular run 4 seconds after its due time (a gap of seconds) searches no time off', { first: [first.lastOutcome, first.detail], second: [second.runs, second.lastReason, second.lastOutcome], searches: searches() });
  await NRg.newsSaved(); await (await imp('server/cache.ts')).pendingWrites(); // on disk before the folder goes at the end
  SC._test.reset(); SC._test.only(null); SC._test.setSpacing(3000); globalThis.fetch = offline; // the scheduler's own spacing again
}

// ───────────────────────── 12c. Slots: frequent jobs start on time ─────────────────────────
console.log('Frequent jobs start on time while slow jobs wait for Wikidata');
// Four 6-hour priority-1 jobs, three requests each to query.wikidata.org (one request at a time; the
// stand-in answers one a minute), a 15-minute job due 20 s later and a daily job on another host 25 s
// later. A run whose every request waits in the host's queue is waiting, not working.
const NET = await imp('server/net.ts');
const wdWaiting: ((r: Response) => void)[] = [];
globalThis.fetch = (async (u: any) => (new URL(String(u)).host === 'query.wikidata.org' ? new Promise<Response>((r) => wdWaiting.push(r)) : new Response('{}', { status: 200 }))) as typeof fetch;
NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 0 });
SC._test.reset();
const TS = at('2026-12-06T06:00:00Z');
SC._test.pin(TS);
const slowEnds: string[] = []; let peakWorking = 0, sawWaitingFor = '';
for (let i = 1; i <= 4; i++) SC.registerJob({ id: `wd-slow-${i}`, label: `Slow Wikidata job ${i}`, group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [],
  run: async () => { for (let k = 0; k < 3; k++) await NET.netFetch(`https://query.wikidata.org/sparql?job=${i}&q=${k}`); slowEnds.push(`wd-slow-${i}`); return { fresh: true }; } });
let freqStart: number | undefined, dailyStart: number | undefined, firstSlowEnd: number | undefined;
SC.registerJob({ id: 'odds-15', label: 'A 15-minute job', group: 'politics', everyMs: 15 * M, firstDelayMs: 20_000, sourceIds: [], run: async () => { freqStart ??= SC._test.now(); return { fresh: true }; } });
SC.registerJob({ id: 'daily-other', label: 'A daily job on another host', group: 'web', everyMs: D, firstDelayMs: 25_000, sourceIds: [], run: async () => { dailyStart ??= SC._test.now(); await NET.netFetch('https://api.example.org/x'); return { fresh: true }; } });
const slotIds = ['wd-slow-1', 'wd-slow-2', 'wd-slow-3', 'wd-slow-4', 'odds-15', 'daily-other'];
const timersBefore = schedTimers;
SC.startScheduler();
for (let t = TS; t <= TS + 20 * M; t += 1000) {
  await SC._test.tick(t);
  for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
  const working = slotIds.filter((id) => status(id)?.running && !status(id)?.waitingFor).length;
  peakWorking = Math.max(peakWorking, working);
  if (!sawWaitingFor) sawWaitingFor = slotIds.map((id) => status(id)?.waitingFor).find(Boolean) || '';
  if (firstSlowEnd === undefined && slowEnds.length) firstSlowEnd = t;
  if ((t - TS) % M === 0 && t > TS && wdWaiting.length) wdWaiting.shift()!(new Response('{}', { status: 200 })); // Wikidata answers one request a minute
}
SC._test.only(slotIds.filter((id) => status(id)?.running)); // nothing new starts while the runs under way end
for (let i = 0; i < 50 && (wdWaiting.length || slotIds.some((id) => status(id)?.running)); i++) { wdWaiting.shift()?.(new Response('{}', { status: 200 })); await SC._test.tick(SC._test.now() + 1000); await new Promise((r) => setImmediate(r)); }
await SC._test.idle();
ok(freqStart !== undefined && freqStart - (TS + 20_000) <= 30_000, 'the 15-minute job starts within 30 s of due, while the four slow runs wait for Wikidata', freqStart === undefined ? 'never' : (freqStart - (TS + 20_000)) / 1000);
ok(dailyStart !== undefined && firstSlowEnd !== undefined && dailyStart >= firstSlowEnd - 1000, 'a daily job on another host still waits for one of the four to end (the cap stays for slow jobs)', { dailyStart: dailyStart && (dailyStart - TS) / 1000, firstSlowEnd: firstSlowEnd && (firstSlowEnd - TS) / 1000 });
ok(peakWorking <= 4, 'never more than four working at once', peakWorking);
ok(slowEnds.join() === 'wd-slow-1,wd-slow-2,wd-slow-3,wd-slow-4', 'the slow jobs end in the order they asked (the host’s queue is first come, first served)', slowEnds);
ok(sawWaitingFor === 'query.wikidata.org', 'the Data page’s status says what a waiting run waits for', sawWaitingFor);
ok(schedTimers === timersBefore, 'a run that starts waiting lets the scheduler start the next job without a timer', schedTimers - timersBefore);
globalThis.fetch = offline; NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 400 });
// Aging: one slot, two 15-minute priority-1 jobs that keep it busy (each run 7 min 40 s), and a daily
// priority-3 job due 30 s in: once more than 10 minutes past due it goes first, so it starts within
// 10 minutes plus one run instead of waiting for ever behind the frequent ones.
SC._test.reset(); SC._test.setParallel(1);
const TA = at('2026-12-07T06:00:00Z');
SC._test.pin(TA);
const holds: { until: number; r: () => void }[] = [];
const busy = (ms: number) => new Promise<void>((r) => holds.push({ until: SC._test.now() + ms, r }));
for (const id of ['freq-a', 'freq-b']) SC.registerJob({ id, label: `Frequent ${id}`, group: 'politics', everyMs: 15 * M, firstDelayMs: 0, priority: 1, sourceIds: [], run: async () => { await busy(7 * M + 40_000); return { fresh: true }; } });
let agedStart: number | undefined;
SC.registerJob({ id: 'daily-aged', label: 'A daily job', group: 'web', everyMs: D, firstDelayMs: 30_000, priority: 3, sourceIds: [], run: async () => { agedStart ??= SC._test.now(); await busy(M); return { fresh: true }; } });
SC.startScheduler();
for (let t = TA; t <= TA + 60 * M; t += 10_000) {
  for (const h of holds.filter((x) => x.until <= t)) { holds.splice(holds.indexOf(h), 1); h.r(); }
  for (let k = 0; k < 3; k++) await new Promise((r) => setImmediate(r));
  await SC._test.tick(t);
}
SC._test.only([]); // nothing more starts: the runs under way end
for (const h of holds.splice(0)) h.r();
await SC._test.idle(); SC._test.setParallel(4);
ok(agedStart !== undefined && agedStart - (TA + 30_000) <= 10 * M + 7 * M + 40_000, 'a daily job due while 15-minute jobs keep coming starts within 10 minutes plus one run', agedStart === undefined ? 'not within an hour' : (agedStart - (TA + 30_000)) / M);

// ───────────────────────── 12d. A host's pause holds no slot ─────────────────────────
console.log('A run backing off from a host’s pause holds no slot');
// Four slots. wd-pause (first) makes one request to query.wikidata.org, answered 429 with Retry-After: 5
// (waited out in the request: at most min(60 s, 20 s / 2)), then 200; three 6-hour jobs each make one
// request to api.example.org that is held (working, in flight); a daily priority-3 job due 2 s after the
// start makes one request answered at once. No spacing between starts here, and about 20 ms of real time
// per simulated second: net.ts sleeps on real timers.
{
  const held: (() => void)[] = []; const wdHits: number[] = []; const lateRuns: string[] = [];
  globalThis.fetch = (async (u: any) => {
    const url = new URL(String(u));
    if (url.host === 'query.wikidata.org') {
      wdHits.push(performance.now());
      return wdHits.length === 1 ? new Response('Made up: too many requests', { status: 429, headers: { 'Retry-After': '5', 'content-type': 'text/plain' } }) : new Response('{"results":{"bindings":[]}}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname === '/daily') return new Response('{}', { status: 200 });
    return new Promise<Response>((r) => held.push(() => r(new Response('{}', { status: 200 }))));
  }) as typeof fetch;
  NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 0 });
  SC._test.reset(); SC._test.setSpacing(0);
  const TP = at('2026-12-08T06:00:00Z');
  SC._test.pin(TP);
  const late = (id: string, ctx: any) => { if (SC.lateSinceOf(ctx, ctx.everyMs) !== undefined) lateRuns.push(id); };
  let wdEnded: number | undefined, dailyAt: number | undefined, wdAtDaily: string | undefined, heldEndedBeforeDaily = false;
  SC.registerJob({ id: 'wd-pause', label: 'A Wikidata job told to wait', group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [],
    run: async (ctx: any) => { late('wd-pause', ctx); const r: Response = await NET.netFetch('https://query.wikidata.org/sparql?query=made-up'); wdEnded = SC._test.now(); return { fresh: r.ok }; } });
  for (let i = 1; i <= 3; i++) SC.registerJob({ id: `held-${i}`, label: `A held job ${i}`, group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [],
    run: async (ctx: any) => { late(`held-${i}`, ctx); await NET.netFetch(`https://api.example.org/held-${i}`); return { fresh: true }; } });
  SC.registerJob({ id: 'daily-p3', label: 'A daily job due 2 s in', group: 'web', everyMs: D, firstDelayMs: 2000, priority: 3, sourceIds: [],
    run: async (ctx: any) => {
      dailyAt = SC._test.now(); wdAtDaily = SC.jobStatus('wd-pause')?.waitingFor;
      heldEndedBeforeDaily = ['held-1', 'held-2', 'held-3'].some((id) => !SC.jobStatus(id)?.running);
      late('daily-p3', ctx); await NET.netFetch('https://api.example.org/daily'); return { fresh: true };
    } });
  const ids = ['wd-pause', 'held-1', 'held-2', 'held-3', 'daily-p3'];
  let peakWorking = 0;
  SC.startScheduler();
  for (let t = TP; t <= TP + 1000_000 && wdEnded === undefined; t += 1000) {
    await SC._test.tick(t);
    await new Promise((r) => setTimeout(r, 20));
    peakWorking = Math.max(peakWorking, ids.filter((id) => status(id)?.running && !status(id)?.waitingFor).length);
  }
  for (const r of held.splice(0)) r();
  SC._test.only([]); await SC._test.idle(); SC._test.only(null); SC._test.setSpacing(3000);
  ok(dailyAt !== undefined && /^query\.wikidata\.org \(asked to wait until \d\d:\d\d:\d\d UTC\)$/.test(wdAtDaily || ''), 'when the daily job starts, the Wikidata run says it backs off: “query.wikidata.org (asked to wait until …)”', dailyAt === undefined ? 'the daily job never started' : { waitingFor: wdAtDaily ?? null });
  ok(dailyAt !== undefined && wdEnded !== undefined && dailyAt < wdEnded && !heldEndedBeforeDaily, 'the daily job starts while the Wikidata run backs off, before any held run ends: the run sleeping through the pause holds no slot', { dailyAt: dailyAt && (dailyAt - TP) / 1000, wdEnded: wdEnded && (wdEnded - TP) / 1000, heldEndedBeforeDaily });
  ok(status('wd-pause')?.lastOutcome === 'fresh' && wdHits.length === 2 && wdHits[1] - wdHits[0] >= 4900, 'the Wikidata run ends fresh after two requests, the second 5 s after the first (the pause it was told of)', { outcome: status('wd-pause')?.lastOutcome, hits: wdHits.length, gap: wdHits.length > 1 ? Math.round(wdHits[1] - wdHits[0]) : null });
  ok(peakWorking <= 4 && !lateRuns.length, 'never more than four working at once (a run backing off does not count), and no run is late', { peakWorking, lateRuns });
}
globalThis.fetch = offline; NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 400 });

// ───────────────────────── 12d.2. The scheduler looks again at once ─────────────────────────
console.log('When a run starts backing off, the scheduler looks again at once, not at the next tick');
// Four slots, no spacing, one tick only: three 6-hour jobs hold requests to api.example.org, a fourth is on
// query.wikidata.org (one request at a time), and a daily priority-3 job is due with no slot left. Requests
// made outside any run (a page asking) share the host's gate with the runs.
// (a) A page request holds Wikidata's slot and another waits behind it; the fourth run's request waits
// behind both (a waiting run counts for a daily job: owner decision 1). The first is answered "429,
// Retry-After: 2": nothing of the run changes, but its request now waits in the queue of a host in a pause.
// (b) A page request has already paused the host; the fourth run works on api.example.org first, then sends
// its Wikidata request into the pause.
// Either way the run backs off and the daily job starts there and then, while the pause lasts.
{
  const held: (() => void)[] = []; const gates = new Map<string, (r: Response) => void>(); let wdN = 0; let wdFirstHeld = true;
  const answered = () => new Response('{"results":{"bindings":[]}}', { status: 200, headers: { 'content-type': 'application/json' } });
  const asked = () => new Response('Made up: too many requests', { status: 429, headers: { 'Retry-After': '2', 'content-type': 'text/plain' } });
  globalThis.fetch = (async (u: any) => {
    const url = new URL(String(u));
    if (url.host === 'query.wikidata.org') { wdN++; return wdN > 1 ? answered() : wdFirstHeld ? new Promise<Response>((r) => gates.set('wd', r)) : asked(); }
    if (url.pathname === '/daily') return new Response('{}', { status: 200 });
    if (url.pathname === '/first') return new Promise<Response>((r) => gates.set('first', r));
    return new Promise<Response>((r) => held.push(() => r(new Response('{}', { status: 200 }))));
  }) as typeof fetch;
  const wdUrl = (q: string) => `https://query.wikidata.org/sparql?query=${q}`;
  const scenario = async (name: string, T: number, setUp: () => Promise<Promise<unknown>[]>, fourth: () => Promise<unknown>, go: () => void) => {
    NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 0 }); wdN = 0; gates.clear();
    SC._test.reset(); SC._test.setSpacing(0); SC._test.pin(T);
    const pages = await setUp();
    let dailyAt: number | undefined, fourthThen: { running: boolean; waitingFor?: string } | undefined;
    for (let i = 1; i <= 3; i++) SC.registerJob({ id: `held-${name}${i}`, label: `A held job ${i}`, group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [], run: async () => { await NET.netFetch(`https://api.example.org/held-${name}${i}`); return { fresh: true }; } });
    SC.registerJob({ id: `wd-${name}`, label: 'A Wikidata job', group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [], run: async () => { await fourth(); return { fresh: true }; } });
    SC.registerJob({ id: `daily-${name}`, label: 'A daily job due now', group: 'web', everyMs: D, firstDelayMs: 0, priority: 3, sourceIds: [],
      run: async () => { dailyAt = SC._test.now(); const s = SC.jobStatus(`wd-${name}`); fourthThen = { running: !!s?.running, waitingFor: s?.waitingFor }; await NET.netFetch('https://api.example.org/daily'); return { fresh: true }; } });
    SC.startScheduler();
    await SC._test.tick(T);
    for (let k = 0; k < 3; k++) await new Promise((r) => setImmediate(r));
    const before = { daily: dailyAt !== undefined, fourth: SC.jobStatus(`wd-${name}`)?.running };
    go(); // no tick from here on
    for (let i = 0; i < 400 && dailyAt === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    for (const r of held.splice(0)) r();
    SC._test.only([]); await SC._test.idle(); SC._test.only(null); await Promise.all(pages);
    return { before, dailyAt, fourthThen };
  };
  const a = await scenario('a', at('2026-12-08T09:00:00Z'), async () => {
    const pages = [NET.netFetch(wdUrl('page-1')), NET.netFetch(wdUrl('page-2'))]; // the first holds the slot, the second waits
    return pages;
  }, () => NET.netFetch(wdUrl('run-a')), () => gates.get('wd')!(asked()));
  ok(!a.before.daily && a.before.fourth && a.dailyAt !== undefined && a.fourthThen?.running === true && /^query\.wikidata\.org \(asked to wait until \d\d:\d\d:\d\d UTC\)$/.test(a.fourthThen?.waitingFor || ''),
    'a page request told to wait pauses the host: the run waiting behind it backs off, and the daily job starts at once, while the pause lasts', a);
  wdFirstHeld = false;
  const b = await scenario('b', at('2026-12-08T10:00:00Z'), async () => {
    const page = NET.netFetch(wdUrl('page')); // answered 429 at once: the host is paused
    for (let i = 0; i < 100 && !NET.hostHealth().find((h: any) => h.host === 'query.wikidata.org')?.pausedUntil; i++) await new Promise((r) => setTimeout(r, 5));
    return [page];
  }, async () => { await NET.netFetch('https://api.example.org/first'); await NET.netFetch(wdUrl('run-b')); }, () => gates.get('first')!(new Response('{}', { status: 200 })));
  ok(!b.before.daily && b.before.fourth && b.dailyAt !== undefined && b.fourthThen?.running === true && /^query\.wikidata\.org \(asked to wait until \d\d:\d\d:\d\d UTC\)$/.test(b.fourthThen?.waitingFor || ''),
    'a run that sends a request into a pause already asked for backs off, and the daily job starts at once, while the pause lasts', b);
  SC._test.setSpacing(3000);
}
globalThis.fetch = offline; NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 400 });
{
  // The Data page says why such a run is held: its Sources table shows a running job's waitingFor under "since …"
  // (its turn at a host, or the pause the host asked for, with its time). The Network card is unchanged (F12).
  const dataTsx = fs.readFileSync('src/pages/DataPage.tsx', 'utf8');
  ok(/\{j\.running && j\.waitingFor \? <div className="tiny muted">waiting for \{j\.waitingFor\}<\/div> : null\}/.test(dataTsx),
    'the Data page says why a run is held: the Sources table shows what a running job waits for (“waiting for query.wikidata.org (asked to wait until …)”)');
}

// ───────────────────────── 12e. A refused run comes back right after the time the host named ─────────────────────────
console.log('A run refused because a host asked to wait comes back a second after the time it named');
// The stand-ins: query.wikidata.org answers 429 with Retry-After: 600 while `wdAsks` (more than a request
// waits out: the host is skipped until then), else 200; elsewhere a path answers its status in `pathStatus`
// (200 by default), and /held-… is held until released.
{
  let wdAsks = false; const wdSeen: string[] = []; const pathStatus = new Map<string, number>(); const held: (() => void)[] = [];
  globalThis.fetch = (async (u: any) => {
    const url = new URL(String(u));
    if (url.host === 'query.wikidata.org') { wdSeen.push(url.search); return wdAsks ? new Response('Made up: too many requests', { status: 429, headers: { 'Retry-After': '600', 'content-type': 'text/plain' } }) : new Response('{"results":{"bindings":[]}}', { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (url.pathname.startsWith('/held')) return new Promise<Response>((r) => held.push(() => r(new Response('{}', { status: 200 }))));
    return new Response('{}', { status: pathStatus.get(url.pathname) ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 0 });
  const wd = (q: string) => CA.fetchJson(`https://query.wikidata.org/sparql?query=${q}`, {}, 20_000); // 20 s: a Retry-After over 10 s is not waited out
  // 1–2. The scheduler pinned a day behind the network's clock (Date.now()): the time the host named is
  // measured on the network's clock. A fresh run, then the regular run refused, then the retry.
  SC._test.reset();
  const TE = at('2026-11-30T06:00:00Z');
  SC._test.pin(TE);
  const runs: { reason: string; late: boolean }[] = [];
  SC.registerJob({ id: 'wd-asked', label: 'A Wikidata job refused', group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [],
    run: async (ctx: any) => {
      await wd('made-up');
      const late = SC.lateSinceOf(ctx, ctx.everyMs) !== undefined, c = { ...item(`wd-asked:${runs.length}`), title: 'Made up: a change found by the Wikidata job', importance: 5 };
      CH.recordChange(late ? CH.lateChange(c, ctx.lastSuccessAt) : c);
      runs.push({ reason: ctx.reason, late });
      return { fresh: true };
    } });
  SC.startScheduler();
  await tick(TE);
  wdAsks = true;
  const end1 = TE + 6 * H;
  await tick(end1);
  const st1 = status('wd-asked');
  ok(st1.lastOutcome === 'failed' && st1.state === 'retrying' && st1.retries === 0 && !!st1.retryAt && Math.abs(Date.parse(st1.retryAt) - (end1 + 601_000)) <= 2000 && /^429 from query\.wikidata\.org/.test(st1.lastError || ''),
    'a run refused because the host asked to wait 600 s: retrying a second after that time (end + 601 s), its retry ladder unmoved (retries 0)', { outcome: st1.lastOutcome, state: st1.state, retries: st1.retries, retryInS: st1.retryAt && (Date.parse(st1.retryAt) - end1) / 1000, error: st1.lastError });
  const seen1 = wdSeen.length;
  // 1b. Another job sent to the host while it is skipped is refused without a request: the same rule.
  SC.registerJob({ id: 'wd-skipped', label: 'A Wikidata job refused without a request', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [], run: async () => { await wd('skipped'); return { fresh: true }; } });
  const endS = end1 + 5000;
  await tick(endS);
  const stS = status('wd-skipped');
  SC.removeJob('wd-skipped');
  ok(stS?.lastOutcome === 'failed' && stS.retries === 0 && !!stS.retryAt && Math.abs(Date.parse(stS.retryAt) - (endS + 601_000)) <= 2000 && /skipped until \d\d:\d\d:\d\d UTC/.test(stS.lastError || '') && wdSeen.length === seen1,
    'a job sent to the host while it is skipped is refused without a request, and comes back a second after the time the host named, its ladder unmoved (retries 0)', { outcome: stS?.lastOutcome, retries: stS?.retries, retryInS: stS?.retryAt && (Date.parse(stS.retryAt) - endS) / 1000, error: stS?.lastError, sent: wdSeen.length - seen1 });
  await tick(end1 + 5 * M); await tick(end1 + 10 * M);
  ok(runs.length === 1 && wdSeen.length === seen1, 'before that time nothing starts it, and the host is sent nothing', { runs: runs.length, asked: wdSeen.length - seen1 });
  wdAsks = false;
  CLOCK.setClock(Date.now() + 602_000); // the network's clock past the time the host named
  await tick(end1 + 10 * M + 2000);
  const st2 = status('wd-asked'), ch2 = CH.recentChanges({ limit: 500 }).find((c: any) => c.key === 'wd-asked:1');
  ok(runs.length === 2 && runs[1].reason === 'retry' && !runs[1].late && st2.lastOutcome === 'fresh' && !!ch2 && !/Found/.test(ch2.detail || '') && ch2.importance === 5,
    'once that time has passed it runs (a retry), the host answers, and the change it finds is not marked late (its last fresh run is within its interval)', { runs, outcome: st2.lastOutcome, change: ch2 && [ch2.detail, ch2.importance] });
  // 3. A host not responding (five failures: skipped for 60 s): the ladder, never before it is tried again.
  NET.resetHosts(); pathStatus.set('/down', 500);
  for (let i = 0; i < 5; i++) await NET.netFetch('https://down.example.org/down');
  const t3 = SC._test.now() + M; SC._test.pin(t3);
  SC.registerJob({ id: 'down-refused', label: 'A job refused by a host that is down', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await NET.netFetch('https://down.example.org/down'); return { fresh: true }; } });
  await tick(t3);
  const st3 = status('down-refused');
  ok(st3.retries === 1 && Date.parse(st3.retryAt || '') === t3 + 5 * M && /skipped until \d\d:\d\d:\d\d UTC/.test(st3.lastError || ''), 'a run refused by a host that is not responding follows the ladder: retries 1, back in 5 minutes (later than the host’s 60 s)', { retries: st3.retries, retryInS: (Date.parse(st3.retryAt || '') - t3) / 1000, error: st3.lastError });
  // 3b. Refused by a host that asked to wait, and failing on another host in the same run: the ladder,
  // never before the host is tried again (here the floor, 601 s, beats the 5-minute step).
  NET.resetHosts(); wdAsks = true; pathStatus.set('/broken', 500);
  const t3b = t3 + M; SC._test.pin(t3b);
  SC.registerJob({ id: 'two-hosts', label: 'A job on two hosts', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => {
      const got = await Promise.allSettled([wd('two'), CA.fetchJson('https://api.example.org/broken')]);
      if (got.some((g) => g.status === 'rejected')) throw new Error(got.map((g) => (g.status === 'rejected' ? String(g.reason?.message || g.reason) : 'read')).join('; '));
      return { fresh: true };
    } });
  await tick(t3b);
  const st3b = status('two-hosts');
  ok(st3b.retries === 1 && !!st3b.retryAt && Math.abs(Date.parse(st3b.retryAt) - (t3b + 601_000)) <= 2000, 'refused by a host that asked to wait while another host answered 500: the ladder (retries 1), and not before the host is tried again (end + 601 s)', { retries: st3b.retries, retryInS: st3b.retryAt && (Date.parse(st3b.retryAt) - t3b) / 1000 });
  // 4. A refusal on a host the job can do without: a fresh run, next at its regular time.
  const t4 = t3b + M; SC._test.pin(t4);
  SC.registerJob({ id: 'optional-host', label: 'A job with an optional host', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await wd('optional').catch(() => undefined); return { fresh: true }; } });
  await tick(t4);
  const st4 = status('optional-host');
  ok(st4.lastOutcome === 'fresh' && st4.nextKind === 'regular' && Date.parse(st4.nextAt || '') === t4 + 6 * H && st4.retries === 0, 'a fresh run that met a refusal on a host it can do without runs next at its regular time', { outcome: st4.lastOutcome, nextKind: st4.nextKind, nextInH: (Date.parse(st4.nextAt || '') - t4) / H });
  // 5. After time off, a catch-up run refused by the host still ends the job's catch-up.
  SC._test.reset();
  const TC = at('2026-11-28T06:00:00Z');
  SC._test.pin(TC);
  SC.registerJob({ id: 'cu-refused', label: 'A catch-up job refused', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [], run: async () => { await wd('catch-up'); return { fresh: true }; } });
  SC.registerJob({ id: 'cu-other', label: 'A catch-up job', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [], run: async () => ({ fresh: true }) });
  SC.startScheduler();
  await tick(TC);
  await tick(TC + 30 * H, SC._test.mono() + M); // asleep: 30 hours on the wall clock, a minute on the process's own
  await tick(TC + 30 * H + 10_000);
  const g5 = SC.gaps()[0];
  ok(g5?.kind === 'asleep' && g5.due.includes('cu-refused') && g5.due.includes('cu-other') && !!g5.caughtUpAt && SC.schedulerStatus().catchingUp === false && status('cu-refused').lastReason === 'catch-up' && status('cu-refused').lastOutcome === 'failed',
    'a catch-up run refused because the host asked to wait still ends the job’s catch-up: the gap is dated caught up once the others have run', { gap: g5, catchingUp: SC.schedulerStatus().catchingUp, last: [status('cu-refused').lastReason, status('cu-refused').lastOutcome] });
  // 6. Three held runs and a refused one: the refused run frees its slot at once.
  SC._test.reset(); NET.resetHosts();
  const T6 = at('2026-12-09T06:00:00Z');
  SC._test.pin(T6);
  for (let i = 1; i <= 3; i++) SC.registerJob({ id: `held-e${i}`, label: `A held job ${i}`, group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [], run: async () => { await NET.netFetch(`https://api.example.org/held-e${i}`); return { fresh: true }; } });
  SC.registerJob({ id: 'wd-asked-6', label: 'A Wikidata job refused at once', group: 'web', everyMs: 6 * H, firstDelayMs: 0, priority: 1, sourceIds: [], run: async () => { await wd('six'); return { fresh: true }; } });
  let refusedAt: number | undefined, daily6At: number | undefined;
  SC.registerJob({ id: 'daily-e6', label: 'A daily job due after the refusal', group: 'web', everyMs: D, firstDelayMs: 19_000, priority: 3, sourceIds: [], run: async () => { daily6At = SC._test.now(); return { fresh: true }; } });
  SC.startScheduler();
  for (let t = T6; t <= T6 + 40_000; t += 1000) {
    await SC._test.tick(t);
    for (let k = 0; k < 3; k++) await new Promise((r) => setImmediate(r));
    if (refusedAt === undefined && status('wd-asked-6')?.lastOutcome === 'failed') refusedAt = t;
  }
  for (const r of held.splice(0)) r();
  SC._test.only([]); await SC._test.idle(); SC._test.only(null);
  ok(refusedAt !== undefined && daily6At !== undefined && daily6At - (refusedAt + 10_000) <= 1000 && status('held-e1').runs === 1 && status('wd-asked-6').retries === 0,
    'three held runs and a refused one: a daily job due 10 s after the refusal starts at the next tick (the refused run freed its slot at once)', { refusedAt: refusedAt && (refusedAt - T6) / 1000, dailyAt: daily6At && (daily6At - T6) / 1000 });
  // 7. Two hosts ask one run to wait, the later time first (query.wikidata.org 600 s, then a made-up host
  // 120 s): it comes back a second after the later time, when neither refuses it, its ladder unmoved.
  // 8. A host asks for 20 s (more than a request with a 20 s limit waits out): the run comes back a minute
  // after it ended, not 21 s (a refused run is never due again within a minute), its ladder unmoved.
  const fetch12e = globalThis.fetch;
  globalThis.fetch = (async (u: any) => {
    const host = new URL(String(u)).host;
    if (host === 'api.later.example.org') return new Response('Made up: busy', { status: 503, headers: { 'Retry-After': '120', 'content-type': 'text/plain' } });
    if (host === 'api.soon.example.org') return new Response('Made up: too many requests', { status: 429, headers: { 'Retry-After': '20', 'content-type': 'text/plain' } });
    return fetch12e(u);
  }) as typeof fetch;
  SC._test.reset(); NET.resetHosts();
  const T7 = at('2026-12-10T06:00:00Z');
  SC._test.pin(T7);
  SC.registerJob({ id: 'two-asks', label: 'A job two hosts ask to wait', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await wd('seven').catch(() => undefined); await CA.fetchJson('https://api.later.example.org/seven', {}, 20_000); return { fresh: true }; } });
  SC.registerJob({ id: 'soon-ask', label: 'A job a host asks to wait 20 s', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await CA.fetchJson('https://api.soon.example.org/eight', {}, 20_000); return { fresh: true }; } });
  SC.startScheduler();
  await tick(T7); await tick(T7 + 3000);
  globalThis.fetch = fetch12e;
  const st7 = status('two-asks'), st8 = status('soon-ask');
  const end7 = Date.parse(st7.lastRunAt || ''), end8 = Date.parse(st8.lastRunAt || '');
  ok(st7.lastOutcome === 'failed' && st7.retries === 0 && !!st7.retryAt && Math.abs(Date.parse(st7.retryAt) - (end7 + 601_000)) <= 2000,
    'refused by two hosts that asked to wait, 600 s and then 120 s: back a second after the later time (end + 601 s), its ladder unmoved (retries 0)', { outcome: st7.lastOutcome, retries: st7.retries, retryInS: st7.retryAt && (Date.parse(st7.retryAt) - end7) / 1000, error: st7.lastError });
  ok(st8.lastOutcome === 'failed' && st8.retries === 0 && Date.parse(st8.retryAt || '') === end8 + M,
    'a host that asked for 20 s: the refused run comes back a minute after it ended (never sooner), its ladder unmoved (retries 0)', { outcome: st8.lastOutcome, retries: st8.retries, retryInS: st8.retryAt && (Date.parse(st8.retryAt) - end8) / 1000, error: st8.lastError });
  // 9. Once the time a host named has passed, one request tries it again; a run refused meanwhile ("being
  // tested again") was still refused by a host that asked to wait: back in a minute and a second (it named
  // no time for that refusal), its ladder unmoved.
  const trialHeld: (() => void)[] = []; let trialAsks = true;
  globalThis.fetch = (async (u: any) => {
    const url = new URL(String(u));
    if (url.host !== 'api.trial.example.org') return fetch12e(u);
    if (trialAsks) { trialAsks = false; return new Response('Made up: too many requests', { status: 429, headers: { 'Retry-After': '120', 'content-type': 'text/plain' } }); }
    return new Promise<Response>((r) => trialHeld.push(() => r(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))));
  }) as typeof fetch;
  SC._test.reset(); NET.resetHosts();
  const T9 = at('2026-12-11T06:00:00Z');
  SC._test.pin(T9);
  const asked9 = await NET.netFetch('https://api.trial.example.org/first', { timeoutMs: 20_000 }); // 120 s: the host is skipped until then
  CLOCK.setClock(Date.now() + 121_000); // the network's clock past that time
  const trial9 = NET.netFetch('https://api.trial.example.org/trial'); // a page request: the one that tries the host again, held
  SC.registerJob({ id: 'trial-refused', label: 'A job refused while the host is tried again', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await CA.fetchJson('https://api.trial.example.org/job', {}, 20_000); return { fresh: true }; } });
  SC.startScheduler();
  await tick(T9);
  for (const r of trialHeld.splice(0)) r();
  await trial9;
  globalThis.fetch = fetch12e;
  const st9 = status('trial-refused'), end9 = Date.parse(st9.lastRunAt || '');
  ok(asked9.status === 429 && st9.lastOutcome === 'failed' && /being tested again/.test(st9.lastError || '') && st9.retries === 0 && Date.parse(st9.retryAt || '') === end9 + M + 1000,
    'a run refused while a host that asked to wait is tried again (“being tested again”): back a minute and a second after it ended (no time named), its ladder unmoved (retries 0)', { first: asked9.status, outcome: st9.lastOutcome, retries: st9.retries, retryInS: st9.retryAt && (Date.parse(st9.retryAt) - end9) / 1000, error: st9.lastError });
  // 10. A run that ends waiting for another job ignores a refusal it met on the way: a waiting run's
  // ladder (retries 1, back in 5 minutes, or as soon as that job ends a run), not the host's time.
  SC._test.reset(); NET.resetHosts(); wdAsks = true;
  const T10 = at('2026-12-12T06:00:00Z');
  SC._test.pin(T10);
  SC.registerJob({ id: 'wait-target', label: 'A job waited for', group: 'web', everyMs: 6 * H, firstDelayMs: 6 * H, sourceIds: [], run: async () => ({ fresh: true }) });
  SC.registerJob({ id: 'waits-refused', label: 'A job that waits after a refusal', group: 'web', everyMs: 6 * H, firstDelayMs: 0, sourceIds: [],
    run: async () => { await wd('ten').catch(() => undefined); return { waitingOn: { id: 'wait-target' }, detail: 'Made up: not built yet' }; } });
  SC.startScheduler();
  await tick(T10);
  const st10 = status('waits-refused'), end10 = Date.parse(st10.lastRunAt || '');
  ok(st10.lastOutcome === 'waiting' && st10.waitingOn?.id === 'wait-target' && st10.retries === 1 && Date.parse(st10.retryAt || '') === end10 + 5 * M,
    'a run that waits for another job ignores the refusal it met: the ladder of a waiting run (retries 1, back in 5 minutes), not the host’s time (end + 601 s)', { outcome: st10.lastOutcome, retries: st10.retries, retryInS: st10.retryAt && (Date.parse(st10.retryAt) - end10) / 1000 });
}
globalThis.fetch = offline; NET.resetHosts(); NET.setHostPolicy('query.wikidata.org', { minGapMs: 400 });

// ───────────────────────── 13. No timers outside the scheduler ─────────────────────────
console.log('No refresh timers outside the scheduler');
// Sub-minute plumbing that is not a refresh: live.ts merges events and pings streams, obsidian.ts syncs
// vaults, net.ts paces requests; providers.ts pauses after a Comtrade 429 (a timer that keeps a
// command-line run alive through the pause, which schedule.ts's sleep() does not). A module that races a
// slow answer or paces itself uses sleep() or raceTimeout() from schedule.ts (hazards.ts does), so it needs
// no entry here.
const EXEMPT: Record<string, RegExp[]> = {
  'server/live.ts': [/timer = setTimeout\(flush, MERGE_MS\)/, /setInterval\(\(\) => \{ for \(const c of clients\) send\(c, 'event: ping/],
  'server/obsidian.ts': [/const sleep = /, /debounce\.set\(userId, setTimeout/, /^setInterval\(\(\) => \{$/],
  'server/net.ts': [/const sleep = /],
  'server/providers.ts': [/await new Promise\(\(r\) => setTimeout\(r, 2500\)\)/],
};
const offenders: string[] = [];
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
for (const f of walk('server')) {
  const rel = f.split(path.sep).join('/');
  if (rel === 'server/schedule.ts') continue;
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (!/\bset(Interval|Timeout)\s*\(/.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    if (!(EXEMPT[rel] || []).some((re) => re.test(line.trim()))) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
  });
}
ok(!offenders.length, 'no setInterval or setTimeout in server/ outside schedule.ts and the exempt plumbing', offenders);
const idx = fs.readFileSync('server/index.ts', 'utf8');
ok(/process\.on\('unhandledRejection'/.test(idx) && /process\.on\('uncaughtException'[^\n]*process\.exit\(1\)/.test(idx) && idx.indexOf('startScheduler();') > idx.indexOf('startConnectors();'), 'the server logs stray rejections, exits on an uncaught exception (the service restarts it), and starts the scheduler after every module registered');
ok(/api\.post\('\/jobs\/:id\/run'[\s\S]{0,200}if \(!req\.userId\) return res\.status\(401\)/.test(idx), '"Run now" asks for a signed-in user, as the connector route does');

// ───────────────────────── Keys ─────────────────────────
console.log('Keys: one entry per variable, never its value');
const K = await imp('server/keys.ts');
process.env.CHECK_SCHED_KEY = 'secret-value-123';
K.registerKey({ env: 'CHECK_SCHED_KEY', label: 'Check key', required: false, unlocks: 'One thing.', signup: 'https://example.org/a' });
K.registerKey({ env: 'CHECK_SCHED_KEY', label: 'Another label', required: true, unlocks: 'Another thing.', signup: 'https://example.org/b' });
K.registerKey({ env: 'CHECK_SCHED_KEY', label: 'Another label', required: false, unlocks: 'One thing.', signup: 'https://example.org/b' });
const ck = K.keysStatus().filter((k: any) => k.env === 'CHECK_SCHED_KEY');
ok(ck.length === 1 && ck[0].required === true && ck[0].unlocks === 'One thing. Another thing.' && ck[0].label === 'Check key' && ck[0].signup === 'https://example.org/a', 'a key registered by two modules is one entry: needed if either needs it, with both things it unlocks', ck);
ok(ck[0].set === true && !JSON.stringify(K.keysStatus()).includes('secret-value-123'), 'the list says the key is set and never shows its value');
delete process.env.CHECK_SCHED_KEY;
// News: feeds that are down for good must not keep the job from ever being fresh.
const NR = await imp('server/newsroom.ts');
const nowN = Date.parse('2026-11-30T12:00:00Z'); const daysAgo = (n: number) => new Date(nowN - n * D).toISOString();
const fill = (n: number, h: { ok?: boolean; lastOk?: string }) => Array.from({ length: n }, () => ({ ...h }));
const nf1 = NR.newsFreshness(60, [...fill(60, { ok: true, lastOk: daysAgo(0) }), ...fill(1, { ok: false, lastOk: daysAgo(2) }), ...fill(6, { ok: false })], nowN);
ok(nf1.fresh && nf1.dead === 6 && nf1.alive === 61, 'news: 60 of 67 feeds read, with 6 that never answered, is fresh (judged on the 61 that answered this week)', nf1);
const nf2 = NR.newsFreshness(54, [...fill(54, { ok: true, lastOk: daysAgo(0) }), ...fill(7, { ok: false, lastOk: daysAgo(1) }), ...fill(6, { ok: false, lastOk: daysAgo(30) })], nowN);
ok(!nf2.fresh && nf2.alive === 61, 'news: 7 of the 61 live feeds failing at once is not fresh, so it is tried again soon', nf2);
// The status line reads the same states.
const SL = await imp('src/components/StatusLine.tsx');
const hw1 = SL.healthWords([], [{ label: 'Check A', state: 'ok' }, { label: 'Check B', state: 'ok', notRefreshed: true }]);
ok(hw1.level === 'ok' && /Check B used a copy kept from an earlier read/.test(hw1.detail), 'status line: a source on a copy kept from an earlier read is not "retrying", and the detail names it', hw1);
const hw2 = SL.healthWords([], [{ label: 'Check A', state: 'overdue' }, { label: 'Check B', state: 'stale copy' }]);
ok(hw2.level === 'bad' && /^1 source stopped/.test(hw2.text), 'status line: an overdue source reads as stopped', hw2);

// ───────────────────────── 14. The background service ─────────────────────────
console.log('The background service');
const printed = (os: string) => execFileSync('bash', ['start.sh', `--print-service=${os}`], { env: { ...process.env, FRED_API_KEY: 'check-key-123', CENSUS_API_KEY: 'census-check-9', PORT: '5199' }, encoding: 'utf8' });
const unit = printed('linux');
ok(/^Restart=always$/m.test(unit) && /^Environment="FRED_API_KEY=check-key-123"$/m.test(unit) && /^Environment="CENSUS_API_KEY=census-check-9"$/m.test(unit) && !/^After=/m.test(unit) && /^ExecStart=.* start$/m.test(unit), 'Linux: a systemd unit with Restart=always and the keys set in the environment', unit);
const plist = printed('macos');
ok(/<key>KeepAlive<\/key>\s*<true\/>/.test(plist) && /<key>RunAtLoad<\/key>\s*<true\/>/.test(plist) && /<key>FRED_API_KEY<\/key>\s*<string>check-key-123<\/string>/.test(plist) && /Library\/Logs/.test(plist), 'macOS: a LaunchAgent that starts at log-in, is kept alive, logs to ~/Library/Logs and has the keys', plist);
const cmd = printed('windows');
ok(/set "FRED_API_KEY=check-key-123"/.test(cmd) && /npm(\.cmd)? start/.test(cmd) && /goto run/i.test(cmd), 'Windows: a start-up script that sets the keys and starts the terminal again when it stops', cmd);

globalThis.setTimeout = realSetTimeout; globalThis.setInterval = realSetInterval;
fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll schedule checks passed');
process.exit(failures ? 1 : 0);
