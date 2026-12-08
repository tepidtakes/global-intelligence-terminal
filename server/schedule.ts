// The one scheduler for every background job: news feeds, the live-data chain, calendars, lists,
// the knowledge web's connectors, alert deliveries and housekeeping. A feature registers its job
// with registerJob(); nothing else in server/ times its own refreshes.
//
// • Real clock time. Each job's next due time is a wall-clock time, kept in the key-value store, and
//   a ticker compares it with Date.now() every minute. Node's timers count awake time only (they stop
//   while a laptop sleeps), so a timer alone would wait out the rest of its interval after a wake; the
//   ticker runs whatever fell due during sleep or downtime on its next tick.
// • Gaps. A tick that finds the wall clock moved more than 150 s since the last tick records a gap:
//   "asleep" when the wall clock moved at least 90 s more than the process's own monotonic clock
//   (which stands still while the computer is suspended), else "stalled" (the process was paused or
//   its event loop blocked). A start that finds the last tick older than 150 s records "not running".
//   Jobs that fell due meanwhile run as "catch-up", and the gap says when they all had.
// • Every job runs once at start (after its first delay), then every `everyMs` from the start of its
//   last fresh run. A run that throws, or returns fresh: false, is tried again after 5, 15 and 45
//   minutes, then every quarter of its interval (at least 5 minutes, at most 6 hours), never later
//   than its regular time, until a run is fresh.
// • A few at a time: at most 4 jobs run at once (jobs marked `light`, which read no data source, are
//   not counted), starts at least 3 s apart, by priority and then by how far behind each is. A job
//   never runs twice at once.
// • Overdue (no fresh run for `overdueMs` of the terminal's running time, judged only once the job
//   was tried after the last gap) and frozen (the newest date the source carries is older than
//   `expectNewestDays`) show on the Data page and are recorded once each way as changes of kind
//   "source"; more than three of one kind in one clock hour become one summary change.
import { kvGet, kvSet, recordChange, type Change } from './changes.js';
import { run as dbRun } from './db.js';
import { inRun, outsideRun, isWaiting, isBackingOff, waitingFor, setWaitListener, type RunScope, type LateWhy } from './runScope.js';

export type JobGroup = 'news' | 'markets' | 'calendar' | 'politics' | 'world' | 'web' | 'lists' | 'delivery' | 'maintenance';
export type RunReason = 'start' | 'regular' | 'retry' | 'catch-up' | 'manual' | 'soon';
export type GapKind = 'asleep' | 'stalled' | 'not running';

export interface JobContext {
  reason: RunReason;
  /** Start of the last fresh run (else the last run that worked), kept across restarts: measure
   *  "what is new" from here, never from a fixed window before now. Undefined on a first run. */
  lastSuccessAt?: number;
  /** How far behind the job is: time since its last fresh run beyond one interval (0 when on time
   *  or on a first run). */
  gapMs: number;
  /** The job's interval (ms). With gapMs it tells whether this run missed a whole interval: lateSinceOf. */ everyMs?: number;
  /** Read with cached(key, ttl, fetch, { maxAgeSec: ctx.maxAgeSec, grace: 0 }) so every run fetches
   *  what is due: the interval less a margin of 10% (at most 10 minutes). */
  maxAgeSec: number;
  /** The scheduler's clock when the run started (ms). */
  now: number;
  /** When the job is behind (gapMs > 0), why: the terminal was not running or asleep for most of the
   *  time since its last fresh run, or it ran and the source could not be read (see whyLate). */
  behind?: LateWhy;
}
export interface JobResult {
  /** One line for the Data page: what the run found. */
  detail?: string;
  /** False when any part failed or only an older copy was available: the run is tried again soon. */
  fresh?: boolean;
  /** Retrieval time of the oldest copy the run relied on. */
  fetchedAt?: string;
  /** The newest date the source itself carries (latest observation, newest item). */
  newest?: string;
  /** Changes recorded in the feed. */
  recorded?: number;
  /** The run brought something new (shown as "last new information"). */
  changed?: boolean;
  counts?: Record<string, number>;
  /** Run again sooner than the interval (results due within the hour, say). */
  nextInMs?: number;
  /** The run could do nothing until another job has run: that job's id, and its label as the Data page
   *  shows it. Such a run is neither fresh nor failed: the job is "waiting", its detail reads "Waiting for
   *  <label>: <detail>" (the scheduler adds that prefix, so the job's own detail never says it), and it
   *  runs again within seconds of that job's next run ending, or at the retry ladder if that is sooner. */
  waitingOn?: { id: string; label: string };
}
export interface JobSpec {
  id: string;
  label: string;
  group: JobGroup;
  everyMs: number;
  /** Delay before the run at start (default 20 s). */
  firstDelayMs?: number;
  /** 1 runs first when several are due; default 2. */
  priority?: 1 | 2 | 3;
  sourceIds: string[];
  /** How often the source itself publishes, in a few words ("daily on working days"). */
  rhythm?: string;
  /** The newest date the source carries may be at most this many days old; older is "frozen". */
  expectNewestDays?: number;
  /** A calendar: the last date it lists (`newest`) must be at least this many days ahead (0: today or later; −40: passed by at most 40 days, for a calendar published once a year); nearer is "frozen": nobody extended it. */
  expectAheadDays?: number;
  /** No fresh run for this long (running time) is "overdue". Default 2 × everyMs + 1 h. */
  overdueMs?: number;
  /** Local work only (no data source): not counted against the four-at-a-time limit. */
  light?: boolean;
  run: (ctx: JobContext) => Promise<JobResult | void>;
}

type Outcome = 'fresh' | 'stale' | 'failed' | 'waiting';
/** What is kept per job in the key-value store (`sched:<id>`), times in ms. */
interface JobState {
  trackedSince: number;
  lastRunAt?: number; lastEndAt?: number; lastReason?: RunReason; lastOutcome?: Outcome; lastDurationMs?: number;
  lastOkAt?: number; lastFreshAt?: number; lastNewAt?: number;
  lastError?: string; lastErrorAt?: number; lastDetail?: string;
  nextDueAt?: number; nextKind?: RunReason;
  /** Start of the run the regular schedule counts from. */
  cycleAt?: number;
  retries: number;
  newest?: string; fetchedAt?: string; notRefreshed?: boolean; counts?: Record<string, number>;
  overdueSince?: number; frozenSince?: number;
  /** Set while the latest run waited for another job (JobResult.waitingOn), from the first of those runs. */
  waitingOn?: { id: string; label: string }; waitingSince?: number;
  /** The rule frozenSince was judged by ('newest:14', 'ahead:-40'): frozenRuleOf. Missing in state saved before it was kept. */
  frozenRule?: string;
  /** The downtime counter when the overdue clock started (last fresh run, or tracking start). */
  downAt: number;
  runs: number; failures: number;
}
interface Job {
  spec: JobSpec; st: JobState;
  dueAt?: number; dueReason?: RunReason; soonAt?: number;
  /** When the latest runJobSoon request was made: any run that starts at or after it answers it. */ soonAskedAt?: number;
  running?: Promise<JobStatus>; runStartedAt?: number;
  /** The run under way: its requests waiting in a host's queue or in flight (server/runScope.ts). */
  scope?: RunScope;
}
export interface Gap { from: string; to: string; kind: GapKind; minutes: number; due: string[]; caughtUpAt?: string; }
interface StoredGap { from: number; to: number; kind: GapKind; due: string[]; caughtUpAt?: number; }

export interface JobStatus {
  id: string; label: string; group: JobGroup; everyMs: number; rhythm?: string; sourceIds: string[]; priority: number; light: boolean;
  expectNewestDays?: number; overdueMs: number;
  expectAheadDays?: number;
  /** When this terminal began tracking the job (its first registration in this data folder). */ trackedSince?: string;
  state: 'waiting' | 'running' | 'ok' | 'stale copy' | 'retrying' | 'failed' | 'overdue' | 'frozen';
  running: boolean; runningSince?: string;
  lastRunAt?: string; lastReason?: RunReason; lastOutcome?: Outcome; lastDurationMs?: number;
  lastOkAt?: string; lastFreshAt?: string; lastNewAt?: string;
  lastError?: string; lastErrorAt?: string; detail?: string;
  nextAt?: string; nextKind?: RunReason; retryAt?: string; retries: number;
  newest?: string; fetchedAt?: string; notRefreshed: boolean; counts?: Record<string, number>;
  overdueSince?: string; frozenSince?: string; runs: number; failures: number;
  /** A run under way whose every request waits in a host's queue, or sleeps through a pause a host asked
   *  for: the host(s), a paused one with the time it named ("query.wikidata.org (asked to wait until 07:57:31 UTC)"). */
  waitingFor?: string;
  /** The latest run waited for this job to run first (JobResult.waitingOn): the state is 'waiting'. */
  waitingOn?: { id: string; label: string };
}

const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const LADDER = [5 * MIN, 15 * MIN, 45 * MIN];
const quarter = (everyMs: number) => Math.min(6 * HOUR, Math.max(5 * MIN, everyMs / 4));
const TICK_MS = 60_000;
const GAP_MS = 150_000, ASLEEP_MS = 90_000;
const KEEP_GAPS = 20;
let parallel = 4, spacingMs = 3000;

// ───────────────────────── Clocks ─────────────────────────
// Pinned by the offline checks (`_test`): then nothing here sets a real timer.
let pinnedWall: number | null = null, pinnedMono: number | null = null;
const wall = () => pinnedWall ?? Date.now();
const mono = () => pinnedMono ?? performance.now();
const iso = (ms?: number) => (ms === undefined || !Number.isFinite(ms) ? undefined : new Date(ms).toISOString());

// ───────────────────────── Registry and state ─────────────────────────
const jobs = new Map<string, Job>();
const stateKey = (id: string) => `sched:${id}`;
const save = (j: Job) => kvSet(stateKey(j.spec.id), j.st);
let downtime = 0; // total ms of recorded gaps, ever (persisted)
let gapList: StoredGap[] = [];
let loaded = false;
function load() {
  if (loaded) return; loaded = true;
  downtime = kvGet<number>('sched:downtime', 0);
  gapList = kvGet<StoredGap[]>('sched:gaps', []);
}

export const overdueMsOf = (s: JobSpec) => s.overdueMs ?? 2 * s.everyMs + HOUR;
export const maxAgeSecOf = (everyMs: number) => Math.max(1, Math.round(everyMs / 1000 - Math.min(600, everyMs / 10_000)));
/** The late rule. The time of the last fresh run when this run missed at least one whole interval
 *  (`everyMs`) beyond the regular one (the terminal was off, or the source failed for that long), else
 *  undefined. A run that starts seconds or minutes after it was due (timer slack, the four-at-a-time
 *  queue) is on time: ctx.gapMs is almost never exactly 0, so "any gap" would mark everything found on
 *  a regular run as found late. (server/reserves.ts re-exports it under the same name.) */
export const lateSinceOf = (ctx: { gapMs?: number; lastSuccessAt?: number }, everyMs: number) => (ctx.lastSuccessAt != null && (ctx.gapMs ?? 0) >= everyMs ? ctx.lastSuccessAt : undefined);

/** Register a background job. Registering the same id again (same label) keeps the first. */
export function registerJob(spec: JobSpec) {
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(spec.id)) throw new Error(`Job id “${spec.id}” must be a short lowercase word`);
  if (!(spec.everyMs >= 1000)) throw new Error(`Job ${spec.id}: everyMs must be at least a second`);
  load();
  const had = jobs.get(spec.id);
  if (had) { if (had.spec.label !== spec.label) throw new Error(`Job ${spec.id} is already registered as “${had.spec.label}”`); return; }
  const now = wall();
  const stored = kvGet<JobState | null>(stateKey(spec.id), null);
  const st: JobState = stored ? { ...stored, retries: stored.retries || 0, runs: stored.runs || 0, failures: stored.failures || 0, downAt: stored.downAt ?? downtime } : { trackedSince: now, retries: 0, runs: 0, failures: 0, downAt: downtime };
  const j: Job = { spec, st };
  jobs.set(spec.id, j);
  if (!stored) save(j);
  if (started) { scheduleAtStart(j, now); pump(); }
}
/** Drop a job (tests, and a module that switches itself off). */
export function removeJob(id: string) { const j = jobs.get(id); if (j) { j.dueAt = j.soonAt = undefined; jobs.delete(id); } }
export const jobIds = () => [...jobs.keys()];

// ───────────────────────── Fetched only when a page asks ─────────────────────────
export interface OnView { id: string; label: string; sourceIds: string[]; why: string; }
const onView = new Map<string, OnView>();
/** Declare data fetched only when a page is opened (reference data with no change kind), and why. */
export function registerOnView(spec: OnView | string, why?: string) {
  const o = typeof spec === 'string' ? { id: spec, label: spec, sourceIds: [], why: why || '' } : spec;
  onView.set(o.id, o);
}
export const onViewList = () => [...onView.values()];

// ───────────────────────── Gaps ─────────────────────────
let catchUp: { gap: StoredGap; left: Set<string> } | null = null;
function recordGap(from: number, to: number, kind: GapKind, due: string[]) {
  load();
  const g: StoredGap = { from, to, kind, due };
  downtime += Math.max(0, to - from);
  gapList = [...gapList, g].slice(-KEEP_GAPS);
  if (!due.length) g.caughtUpAt = to;
  else catchUp = { gap: g, left: new Set(due) };
  kvSet('sched:downtime', downtime); kvSet('sched:gaps', gapList);
  console.log(`[schedule] ${kind === 'not running' ? 'not running' : kind} from ${iso(from)} to ${iso(to)}: ${due.length} job${due.length === 1 ? '' : 's'} to catch up`);
}
function caughtUp(id: string, at: number) {
  if (!catchUp || !catchUp.left.delete(id) || catchUp.left.size) return;
  catchUp.gap.caughtUpAt = at; catchUp = null;
  kvSet('sched:gaps', gapList);
}
/** The jobs of the latest gap whose catch-up run has not ended yet (`caughtUp` removes a job after a
 *  run with any outcome); none once every one has. */
export const catchUpLeft = (): string[] => (catchUp ? [...catchUp.left] : []);
/** The recent gaps: periods the terminal was not running, was asleep or stalled (newest first). */
export function gaps(): Gap[] {
  load();
  return [...gapList].reverse().map((g) => ({ from: iso(g.from)!, to: iso(g.to)!, kind: g.kind, minutes: Math.round((g.to - g.from) / MIN), due: g.due, caughtUpAt: iso(g.caughtUpAt) }));
}
/** Why a source was not read from `since` to `now`, for a job due every `everyMs`: the recorded gaps
 *  overlapping that time are time off ("stalled" counts as not running). With none, or with more
 *  running time than one interval and 10 minutes, the terminal ran and the source could not be read
 *  ("unread"); otherwise "asleep" or "not running", whichever covers more of it. */
export function whyLate(since: number, now: number, everyMs: number): LateWhy {
  load();
  let asleep = 0, off = 0;
  for (const g of gapList) {
    const o = Math.max(0, Math.min(g.to, now) - Math.max(g.from, since));
    if (g.kind === 'asleep') asleep += o; else off += o;
  }
  const offMs = asleep + off;
  if (!offMs || now - since - offMs > everyMs + 10 * MIN) return { why: 'unread', offMs };
  return { why: asleep > off ? 'asleep' : 'not running', offMs };
}
/** True while jobs that fell due during the last gap are due or running and have not run since (a job
 *  whose first run comes later by design, such as one with a long first delay, does not count). */
export const catchingUp = () => !!catchUp && [...catchUp.left].some((id) => { const j = jobs.get(id); return !!j && (!!j.running || dueTime(j) <= wall()); });

// ───────────────────────── Overdue, frozen, and the changes they record ─────────────────────────
interface PendingSource { state: 'overdue' | 'frozen' | 'overdue-ended' | 'frozen-ended'; id: string; label: string; at: number; since: number; title: string; detail: string; sourceIds: string[]; }
const PENDING = 'sched:pending-source';
function queueSource(p: PendingSource) { kvSet(PENDING, [...kvGet<PendingSource[]>(PENDING, []), p]); }
/** Drop a job's entries of one kind still queued (not yet recorded) from sched:pending-source. */
function dropQueued(id: string, state: PendingSource['state']) {
  const pending = kvGet<PendingSource[]>(PENDING, []), keep = pending.filter((p) => !(p.id === id && p.state === state));
  if (keep.length !== pending.length) kvSet(PENDING, keep);
}
const fmtWhen = (ms?: number) => (ms === undefined ? 'never' : `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
const fmtEvery = (ms: number) => (ms >= DAY ? `${+(ms / DAY).toFixed(1)} days` : ms >= HOUR ? `${+(ms / HOUR).toFixed(1)} hours` : `${Math.round(ms / MIN)} minutes`);

function isOverdue(j: Job, now: number) {
  const st = j.st;
  if (!st.lastRunAt) return false; // never tried: nothing to judge yet
  const lastGapEnd = gapList.at(-1)?.to ?? 0;
  if (st.lastRunAt < lastGapEnd) return false; // not tried since the terminal came back: downtime is no alarm
  if (waitHeld(j)) return false; // waiting for a job with no fresh run since: that job is the one reported
  const base = st.lastFreshAt ?? st.trackedSince;
  const up = now - base - (downtime - st.downAt);
  return up > overdueMsOf(j.spec);
}
/** True while the job's latest run waited for another job that has had no fresh run since the wait
 *  began: its overdue clock is held (a wait that never ends shows as that job being overdue). Once that
 *  job has run fresh, a job still waiting follows the normal rule. A job that is not registered holds nothing. */
function waitHeld(j: Job) {
  const st = j.st; if (st.lastOutcome !== 'waiting' || !st.waitingOn) return false;
  const p = jobs.get(st.waitingOn.id);
  return !!p && !(p.st.lastFreshAt !== undefined && p.st.lastFreshAt >= (st.waitingSince ?? Infinity));
}
function enterOverdue(j: Job, now: number) {
  const st = j.st; st.overdueSince = now;
  const since = st.lastFreshAt ? `since ${fmtWhen(st.lastFreshAt)}` : `since the terminal began tracking it on ${fmtWhen(st.trackedSince)}`;
  const next = j.running ? ` A run has been under way since ${fmtWhen(j.runStartedAt)}.` : j.dueAt !== undefined ? ` It is tried again at ${fmtWhen(j.dueAt)}.` : '';
  queueSource({ state: 'overdue', id: j.spec.id, label: j.spec.label, at: now, since: now, sourceIds: j.spec.sourceIds,
    title: `Data source stopped: ${j.spec.label} has not refreshed ${since}`,
    detail: `It is due every ${fmtEvery(j.spec.everyMs)}.${next}${st.lastOutcome === 'failed' && st.lastError ? ` Last error: ${st.lastError}.` : ''}${st.fetchedAt ? ` The last good copy (retrieved ${fmtWhen(Date.parse(st.fetchedAt))}) stays in use, labelled with its date.` : ' There is no earlier copy to show.'} Importance 5: a source the terminal depends on stopped.` });
}
/** The rule a job is judged frozen by, kept beside frozenSince (JobState.frozenRule). */
const frozenRuleOf = (s: JobSpec) => [s.expectNewestDays !== undefined ? `newest:${s.expectNewestDays}` : '', s.expectAheadDays !== undefined ? `ahead:${s.expectAheadDays}` : ''].filter(Boolean).join(' ');
/** A job marked frozen under another rule than its current one (the rule changed, or the state was saved
 *  before rules were kept) is judged under the current rule, silently: still frozen, frozenSince and its
 *  alarm stay and nothing is queued; not frozen, frozenSince is cleared with no "updating again" or
 *  "Calendar extended", and its alarm still queued is dropped (F7). True when it decided this run. */
function frozenUnderOtherRule(j: Job, frozen: boolean) {
  const st = j.st, rule = frozenRuleOf(j.spec);
  const other = st.frozenSince !== undefined && st.frozenRule !== rule;
  st.frozenRule = rule;
  if (!other) return false;
  if (!frozen) { st.frozenSince = undefined; dropQueued(j.spec.id, 'frozen'); }
  return true;
}
/** A "frozen" alarm still queued for a job last judged by another rule than its current one (by an
 *  earlier version, stopped within that hour) waits for the job's next fresh run, which keeps or drops it
 *  (F7): the first tick after an upgrade does not record it. */
function heldForRule(p: PendingSource) {
  const j = p.state === 'frozen' ? jobs.get(p.id) : undefined;
  return !!j && j.st.frozenRule !== frozenRuleOf(j.spec);
}
function evaluateFrozen(j: Job, t0: number) {
  const st = j.st; const days = j.spec.expectNewestDays;
  if (days === undefined || !st.newest) return;
  const newest = Date.parse(st.newest);
  if (!Number.isFinite(newest)) return;
  const frozen = t0 - newest > days * DAY;
  if (frozenUnderOtherRule(j, frozen)) return;
  if (frozen && st.frozenSince === undefined) {
    st.frozenSince = t0;
    queueSource({ state: 'frozen', id: j.spec.id, label: j.spec.label, at: t0, since: t0, sourceIds: j.spec.sourceIds,
      title: `Data source frozen: ${j.spec.label} still answers, but its newest data is from ${st.newest.slice(0, 10)}`,
      detail: `This source normally has data no older than ${days} day${days === 1 ? '' : 's'}. Figures from it are shown with their own dates. Importance 5: new information has stopped arriving.` });
  } else if (!frozen && st.frozenSince !== undefined) {
    queueSource({ state: 'frozen-ended', id: j.spec.id, label: j.spec.label, at: t0, since: st.frozenSince, sourceIds: j.spec.sourceIds,
      title: `Data source updating again: ${j.spec.label} has data from ${st.newest.slice(0, 10)}`, detail: `Frozen since ${fmtWhen(st.frozenSince)}. Importance 3: a recovery.` });
    st.frozenSince = undefined;
  }
}
/** A calendar (`expectAheadDays`): frozen when the last date it lists is nearer than that, so later
 *  months are not covered: the source was not extended. Judged on fresh runs only, as above. */
function evaluateAhead(j: Job, t0: number) {
  const st = j.st; const days = j.spec.expectAheadDays;
  if (days === undefined || !st.newest) return;
  const last = Date.parse(st.newest.length === 10 ? `${st.newest}T23:59:59Z` : st.newest);
  if (!Number.isFinite(last)) return;
  const frozen = last - t0 < days * DAY;
  if (frozenUnderOtherRule(j, frozen)) return;
  if (frozen && st.frozenSince === undefined) {
    st.frozenSince = t0;
    queueSource({ state: 'frozen', id: j.spec.id, label: j.spec.label, at: t0, since: t0, sourceIds: j.spec.sourceIds,
      title: `Calendar not extended: ${j.spec.label} lists nothing after ${st.newest.slice(0, 10)}`,
      detail: `${days < 0 ? `This calendar’s last date passed more than ${-days} day${days === -1 ? '' : 's'} ago and no new calendar is listed.` : `This calendar normally lists dates at least ${days} day${days === 1 ? '' : 's'} ahead.`} Until it is extended, later dates are placed by the agency’s usual timing and labelled so. Importance 5: new information has stopped arriving.` });
  } else if (!frozen && st.frozenSince !== undefined) {
    queueSource({ state: 'frozen-ended', id: j.spec.id, label: j.spec.label, at: t0, since: st.frozenSince, sourceIds: j.spec.sourceIds,
      title: `Calendar extended: ${j.spec.label} now lists dates to ${st.newest.slice(0, 10)}`, detail: `It listed nothing far enough ahead since ${fmtWhen(st.frozenSince)}. Importance 3: a recovery.` });
    st.frozenSince = undefined;
  }
}
const SUMMARY: Record<PendingSource['state'], (n: number) => string> = {
  overdue: (n) => `${n} data sources stopped within the same hour`, frozen: (n) => `${n} data sources froze within the same hour`,
  'overdue-ended': (n) => `${n} data sources refreshed again within the same hour`, 'frozen-ended': (n) => `${n} data sources began updating again within the same hour`,
};
/** Record the queued "source" changes of every clock hour that has ended: up to three of one kind
 *  each on its own, more as one summary (the network being down stops every source at once). */
function flushSource(now: number) {
  const pending = kvGet<PendingSource[]>(PENDING, []);
  if (!pending.length) return;
  const hourOf = (t: number) => Math.floor(t / HOUR);
  const keep: PendingSource[] = []; const groups = new Map<string, PendingSource[]>();
  for (const p of pending) {
    if (hourOf(p.at) >= hourOf(now) || heldForRule(p)) { keep.push(p); continue; }
    const k = `${p.state}|${hourOf(p.at)}`; (groups.get(k) || groups.set(k, []).get(k)!).push(p);
  }
  if (keep.length === pending.length) return;
  for (const [k, list] of groups) {
    const state = list[0].state; const entering = state === 'overdue' || state === 'frozen';
    const base = { kind: 'source', entityIds: [] as string[], sourceId: 'terminal-audit', quality: 'live' as const, importance: entering ? 5 : 3 };
    if (list.length <= 3) {
      for (const p of list) recordChange({ ...base, key: `source:${p.state}:${p.id}:${iso(p.since)}`, title: p.title, detail: p.detail, at: iso(p.at)!, url: undefined } as Change);
    } else {
      const hour = Number(k.split('|')[1]) * HOUR;
      recordChange({ ...base, key: `source:${state}:summary:${iso(hour)}`, title: `${SUMMARY[state](list.length)}: ${list.map((p) => p.label).slice(0, 8).join(', ')}${list.length > 8 ? '…' : ''}`,
        detail: [`Between ${fmtWhen(hour)} and ${fmtWhen(hour + HOUR)}.`, entering ? 'Several sources at once usually means the network or this computer had a problem, not each source.' : '', 'The Data page lists each source.'].filter(Boolean).join(' '), at: iso(list[0].at)! } as Change);
    }
  }
  kvSet(PENDING, keep);
}

// ───────────────────────── Running ─────────────────────────
type RunListener = (s: JobStatus, r: JobResult | undefined, err: unknown) => void;
const listeners: RunListener[] = [];
/** Called after every run of every job, with its status and what the run returned (or its error). */
export const onJobRun = (fn: RunListener) => { listeners.push(fn); };

let lastStartAt = -Infinity;
/** Offline checks: only these jobs may start from a tick (others registered by imported modules wait). */
let onlyIds: Set<string> | null = null;
/** Runs that count against the four for job `j`: every heavy run, except one backing off (every request
 *  it has out sleeps through a pause a host asked for, or waits in the queue of a host in such a pause),
 *  which counts for no job. A run waiting in a host's queue behind other runs' queries still counts for
 *  jobs due less often than hourly (3f442b5, owner decision 1): only for a job due every hour or more
 *  often do working runs alone count, so slow runs queued on one host (Wikidata answers one request at a
 *  time) do not hold frequent jobs back. When a pause ends, the runs that backed off work again and no
 *  new heavy run starts until fewer than four are working: working runs may then briefly be more than
 *  four, as when a waiting run gets its slot. */
const heavyRunning = (j?: Job) => { const frequent = !!j && j.spec.everyMs <= HOUR; let n = 0; for (const x of jobs.values()) if (x.running && !x.spec.light && !isBackingOff(x.scope) && !(frequent && isWaiting(x.scope))) n++; return n; };
// A run that starts waiting lets a frequent job start now, and one that starts backing off (or a host's
// pause) any job (pumped once the current step is done).
let pumpAsked = false;
setWaitListener(() => { if (!started || pumpAsked) return; pumpAsked = true; queueMicrotask(() => { pumpAsked = false; outsideRun(pump); }); });
const dueTime = (j: Job) => Math.min(j.dueAt ?? Infinity, j.soonAt ?? Infinity);

function launch(j: Job, reason: RunReason): Promise<JobStatus> {
  const t0 = wall(); const st = j.st; const every = j.spec.everyMs;
  if (j.soonAt !== undefined && t0 >= (j.soonAskedAt ?? -Infinity)) j.soonAt = j.soonAskedAt = undefined; // this run answers every request made before it started
  if (reason !== 'soon' && reason !== 'manual') j.dueAt = undefined; // a soon or manual run leaves the plan; the result sets the next
  if (reason === 'start' || reason === 'catch-up' || reason === 'manual') st.retries = 0; // a new series of quick retries
  if (reason === 'start' || reason === 'catch-up' || reason === 'regular' || st.cycleAt === undefined) st.cycleAt = t0;
  st.lastRunAt = t0; st.lastReason = reason; j.runStartedAt = t0;
  save(j);
  const ctx: JobContext = { reason, lastSuccessAt: st.lastFreshAt ?? st.lastOkAt, gapMs: st.lastFreshAt ? Math.max(0, t0 - st.lastFreshAt - every) : 0, maxAgeSec: maxAgeSecOf(every), now: t0 };
  ctx.everyMs = every;
  if (ctx.gapMs > 0 && st.lastFreshAt !== undefined) ctx.behind = whyLate(st.lastFreshAt, t0, every);
  const scope: RunScope = { id: j.spec.id, everyMs: every, startedAt: t0, why: (since) => whyLate(since, t0, every), queued: new Map(), inFlight: 0 };
  let done!: (s: JobStatus) => void;
  j.running = new Promise<JobStatus>((r) => { done = r; });
  const p = j.running;
  // Outside whatever run asked for this one: only the job's own run is in its scope.
  outsideRun(() => void (async () => {
    let r: JobResult | undefined, err: unknown;
    j.scope = scope;
    try { r = (await inRun(scope, () => j.spec.run(ctx))) || {}; } catch (e) { err = e ?? new Error('failed'); }
    j.scope = undefined;
    try { finish(j, t0, r, err, scope); } catch (e: any) { console.warn(`[schedule] ${j.spec.id}: could not record the run:`, e?.message || e); }
    j.running = undefined; j.runStartedAt = undefined;
    const s = statusOf(j);
    done(s);
    for (const fn of listeners) { try { fn(s, r, err); } catch (e: any) { console.warn('[schedule] listener failed:', e?.message || e); } }
    pump();
  })());
  return p;
}

/** A wait a run of `selfId` asked for (JobResult.waitingOn), as the scheduler takes it: the job waited
 *  for, with its label, and the words stored for the run ("Waiting for <label>: <detail>"; the job never
 *  writes this prefix itself). An id that is no other registered job is no wait (it would hold the overdue
 *  clock for ever): `error` says so, and that run failed. Connectors show the same words (web/connectors.ts). */
export function takeWait(selfId: string, on: { id: string; label?: string }, detail?: string): { on: { id: string; label: string }; text: string } | { error: string } {
  const p = on.id !== selfId ? jobs.get(on.id) : undefined;
  if (!p) return { error: `${on.id === selfId ? `Waits for itself (“${on.id}”)` : `Waits for an unknown job, “${on.id}”`}${detail ? `: ${detail}` : ''}` };
  const label = on.label || p.spec.label;
  return { on: { id: on.id, label }, text: `Waiting for ${label}${detail ? `: ${detail}` : '.'}` };
}

function finish(j: Job, t0: number, r: JobResult | undefined, err: unknown, scope?: RunScope) {
  const end = wall(); const st = j.st; const every = j.spec.everyMs;
  st.runs++; st.lastEndAt = end; st.lastDurationMs = end - t0;
  let fresh = false;
  // A run that waits for another job (JobResult.waitingOn) is neither fresh nor failed.
  const wait = err === undefined && r?.waitingOn ? takeWait(j.spec.id, r.waitingOn, r.detail) : undefined;
  if (wait && 'error' in wait) err = new Error(wait.error);
  const waitOn = wait && 'on' in wait ? wait.on : undefined;
  if (err !== undefined) {
    st.failures++; st.lastOutcome = 'failed';
    st.lastError = String((err as any)?.message || err).slice(0, 300); st.lastErrorAt = end; st.lastDetail = st.lastError;
    if (!/^offline check/.test(st.lastError)) console.warn(`[schedule] ${j.spec.id} failed: ${st.lastError}`);
  } else if (wait && 'on' in wait) {
    // Nothing read: the copy, its dates and counts stay those of the last run that worked, and so do
    // lastOkAt and lastFreshAt (the next run measures what is new from there).
    st.lastOutcome = 'waiting';
    st.lastDetail = wait.text.slice(0, 600);
    if (st.waitingOn?.id !== wait.on.id || st.waitingSince === undefined) st.waitingSince = t0;
    st.waitingOn = wait.on;
    if (r?.changed || (r?.recorded ?? 0) > 0) st.lastNewAt = t0;
  } else {
    const res = r || {};
    fresh = res.fresh !== false;
    st.lastOkAt = t0; st.lastOutcome = fresh ? 'fresh' : 'stale';
    st.lastDetail = res.detail?.slice(0, 600); st.counts = res.counts;
    if (res.newest) st.newest = res.newest;
    const fetched = res.fetchedAt ? Date.parse(res.fetchedAt) : NaN;
    // Only what the run reports: a job that does not say how old its copy is shows no retrieval time,
    // rather than its own run time (which would claim a freshness nobody measured).
    st.fetchedAt = Number.isFinite(fetched) ? new Date(fetched).toISOString() : undefined;
    // An ok run that relied on a copy older than its interval did not refresh: a cache lifetime longer
    // than the interval, or a read without ctx.maxAgeSec. Shown, so it can be fixed.
    st.notRefreshed = Number.isFinite(fetched) && t0 - fetched > every + 10 * MIN;
    if (res.changed || (res.recorded ?? 0) > 0) st.lastNewAt = t0;
  }
  if (!waitOn) st.waitingOn = st.waitingSince = undefined;
  if (fresh) {
    st.lastFreshAt = t0; st.retries = 0; st.cycleAt = t0; st.downAt = downtime;
    // nextInMs can only bring the next run forward: never later than the regular interval.
    j.dueAt = Math.max(t0 + Math.min(every, Math.max(1000, r?.nextInMs ?? every)), end + 1000); j.dueReason = 'regular';
  } else {
    const regularAt = (st.cycleAt ?? t0) + every;
    // A request a host refused without sending it (the host was being skipped): the run comes back once
    // the host is tried again. `inMs` is measured on the network's clock (Date.now()), which an offline
    // check may set apart from the scheduler's pinned one. A run that waited for another job ignores it.
    const refused = waitOn ? undefined : scope?.refused;
    const inMs = refused ? (refused.until !== undefined ? Math.max(0, refused.until - Date.now()) : MIN) : 0;
    if (refused?.asked && !scope!.failedOther) {
      // Every refusal was a host asking to wait, and nothing else failed: a second after the time it
      // named, and the retry ladder does not move (the source did not fail).
      j.dueAt = Math.max(end + inMs + 1000, end + MIN); j.dueReason = j.dueAt >= regularAt ? 'regular' : 'retry';
    } else {
      const step = LADDER[st.retries] ?? quarter(every);
      st.retries++;
      let next = end + step;
      if (r?.nextInMs != null) next = Math.min(next, t0 + Math.max(MIN, r.nextInMs));
      if (next >= regularAt) { j.dueAt = Math.max(regularAt, end + MIN); j.dueReason = 'regular'; } else { j.dueAt = Math.max(next, end + MIN); j.dueReason = 'retry'; }
      // Never before a host that refused a request (not responding, or asked to wait while other
      // requests failed) is tried again.
      if (refused?.until !== undefined && end + inMs + 1000 > j.dueAt) { j.dueAt = end + inMs + 1000; if (j.dueAt >= regularAt) j.dueReason = 'regular'; }
    }
  }
  st.nextDueAt = j.dueAt; st.nextKind = j.dueReason;
  // Frozen means the source answered but its newest data is old: judged on fresh runs only (an older
  // copy's dates say nothing about whether the source still updates; a run that keeps failing is overdue).
  if (fresh) evaluateFrozen(j, t0);
  if (fresh) evaluateAhead(j, t0);
  if (fresh && st.overdueSince !== undefined) {
    queueSource({ state: 'overdue-ended', id: j.spec.id, label: j.spec.label, at: end, since: st.overdueSince, sourceIds: j.spec.sourceIds,
      title: `Data source back: ${j.spec.label} refreshed again`, detail: `Marked as stopped at ${fmtWhen(st.overdueSince)}; read afresh at ${fmtWhen(t0)}. Importance 3: a recovery.` });
    st.overdueSince = undefined;
  } else if (!fresh && st.overdueSince === undefined && isOverdue(j, end)) enterOverdue(j, end);
  // Waiting: run again within a second when the job waited for ended a run during this one (it may
  // have what this run lacked).
  const prereq = waitOn && jobs.get(waitOn.id);
  if (prereq && (prereq.st.lastEndAt ?? -Infinity) >= t0 && prereq.st.lastOutcome !== 'waiting') askSoon(j, 1000);
  save(j);
  caughtUp(j.spec.id, end);
  // Jobs whose latest run waited for this one run again within a second, whatever this run found (not
  // after a run that itself only waited: two jobs waiting for each other would wake each other for ever).
  if (!waitOn) for (const w of jobs.values()) if (w !== j && !w.running && w.st.lastOutcome === 'waiting' && w.st.waitingOn?.id === j.spec.id) askSoon(w, 1000);
}

/** Start whatever is due: jobs more than 10 minutes past due first (so none starves behind frequent
 *  ones), then by priority, then by how far behind (as a share of the interval). */
function pump() {
  const now = wall();
  const ready = [...jobs.values()].filter((j) => !j.running && dueTime(j) <= now && (!onlyIds || onlyIds.has(j.spec.id)))
    .sort((a, b) => Number(now - dueTime(b) > 10 * MIN) - Number(now - dueTime(a) > 10 * MIN) || (a.spec.priority ?? 2) - (b.spec.priority ?? 2) || (now - dueTime(b)) / b.spec.everyMs - (now - dueTime(a)) / a.spec.everyMs);
  let blockedUntil = Infinity;
  if (lastStartAt > now) lastStartAt = -Infinity; // the clock went back: spacing counts from now
  for (const j of ready) {
    const reason: RunReason = j.dueAt !== undefined && j.dueAt <= now ? j.dueReason ?? 'regular' : 'soon';
    if (j.spec.light) { launch(j, reason); continue; }
    if (heavyRunning(j) >= parallel) continue; // the next run to end (or to start waiting) starts the next one
    if (now - lastStartAt < spacingMs) { blockedUntil = Math.min(blockedUntil, lastStartAt + spacingMs); continue; }
    lastStartAt = now; launch(j, reason);
  }
  let next = blockedUntil;
  for (const j of jobs.values()) if (!j.running && dueTime(j) > now) next = Math.min(next, dueTime(j));
  if (next < now + TICK_MS + 1000) wake(next);
}

// ───────────────────────── Ticks and timers ─────────────────────────
let started = false;
let lastTick: { wall: number; mono: number } | null = null;
let lastTickSaved = 0;
let ticker: ReturnType<typeof setInterval> | null = null;
let wakeTimer: ReturnType<typeof setTimeout> | null = null, wakeAt = Infinity;
function wake(at: number) {
  if (pinnedWall !== null) return; // the offline checks move the clock themselves
  if (wakeTimer && wakeAt <= at) return;
  if (wakeTimer) clearTimeout(wakeTimer);
  wakeAt = at;
  wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; if (started) tick(); else pump(); }, Math.max(0, at - wall()));
  wakeTimer.unref?.();
}
function tick() {
  const w = wall(), m = mono();
  if (lastTick) {
    const dw = w - lastTick.wall, dm = m - lastTick.mono;
    if (dw > GAP_MS) {
      const due = [...jobs.values()].filter((j) => !j.running && j.dueAt !== undefined && j.dueAt <= w);
      for (const j of due) j.dueReason = 'catch-up';
      recordGap(lastTick.wall, w, dw - dm >= ASLEEP_MS ? 'asleep' : 'stalled', due.map((j) => j.spec.id));
    }
    if (dw < -GAP_MS) for (const j of jobs.values()) if (j.dueAt !== undefined && j.dueAt > w + j.spec.everyMs) j.dueAt = w + j.spec.everyMs; // the clock went back
  }
  lastTick = { wall: w, mono: m };
  if (w - lastTickSaved >= 30_000 || pinnedWall !== null) { kvSet('sched:lastTickAt', w); lastTickSaved = w; }
  flushSource(w);
  // Between runs too (a run that never ends included): the overdue clock is the last fresh run.
  for (const j of jobs.values()) if (j.st.overdueSince === undefined && isOverdue(j, w)) { enterOverdue(j, w); save(j); }
  pump();
}
function scheduleAtStart(j: Job, now: number) {
  const missed = j.st.nextDueAt !== undefined && j.st.nextDueAt <= now && !!j.st.lastRunAt;
  j.dueAt = now + (j.spec.firstDelayMs ?? 20_000);
  j.dueReason = missed ? 'catch-up' : 'start';
}
/** Start the scheduler (server/index.ts, once every module has registered its jobs): a gap since the
 *  last tick of the previous run is recorded, every job is due after its first delay, and the
 *  minute ticker starts. */
export function startScheduler() {
  if (started) return; started = true; load();
  const now = wall();
  // A gap whose catch-up a restart interrupted: resume it from what has run since (by its stored end).
  const open = gapList.at(-1);
  if (open && open.caughtUpAt === undefined) {
    const ran = (id: string) => (jobs.get(id)?.st.lastEndAt ?? 0) >= open.to;
    const left = open.due.filter((id) => jobs.has(id) && !ran(id));
    if (left.length) catchUp = { gap: open, left: new Set(left) };
    else { open.caughtUpAt = Math.max(open.to, ...open.due.map((id) => jobs.get(id)?.st.lastEndAt ?? 0)); kvSet('sched:gaps', gapList); }
  }
  const lastTickAt = kvGet<number | null>('sched:lastTickAt', null);
  if (lastTickAt !== null && now - lastTickAt > GAP_MS) {
    const missed = [...jobs.values()].filter((j) => j.st.nextDueAt !== undefined && j.st.nextDueAt <= now && !!j.st.lastRunAt).map((j) => j.spec.id);
    recordGap(lastTickAt, now, 'not running', missed);
  }
  for (const j of jobs.values()) scheduleAtStart(j, now);
  lastTick = { wall: now, mono: mono() };
  kvSet('sched:lastTickAt', now); lastTickSaved = now;
  if (pinnedWall === null) { ticker = setInterval(tick, TICK_MS); ticker.unref?.(); }
  tick();
}
export const schedulerStarted = () => started;

/** Run a job now (the Data page's "Run now", or a module asking for fresh data). While it runs,
 *  the run already under way is returned. */
export function runJobNow(id: string): Promise<JobStatus> {
  const j = jobs.get(id); if (!j) return Promise.reject(new Error(`Unknown job ${id}`));
  return j.running || launch(j, 'manual');
}
/** Run a job within `ms` (several asks within that time make one run). Any run that starts after the
 *  ask answers it (a regular run included); an ask made while a run is under way means one more run. */
export function runJobSoon(id: string, ms = 1000) {
  const j = jobs.get(id); if (j) askSoon(j, ms);
}
function askSoon(j: Job, ms: number) {
  const now = wall(), at = now + Math.max(0, ms);
  if (j.soonAt === undefined || at < j.soonAt) j.soonAt = at;
  j.soonAskedAt = now;
  wake(j.soonAt);
}

// ───────────────────────── Pauses that are not refreshes ─────────────────────────
/** A pause for pacing requests or for a race against a slow answer, never a refresh (those are
 *  jobs). The no-timer check (scripts/check-schedule.mts) allows timers only in this file and in the
 *  plumbing it lists, so a module that needs a race uses these instead of a timer of its own. */
export const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); });
/** The answer of `p`, or `fallback()` once `ms` have passed without one. */
export const raceTimeout = <T, F>(p: Promise<T>, ms: number, fallback: () => F): Promise<T | F> => Promise.race([p, sleep(ms).then(fallback)]);

// ───────────────────────── Status ─────────────────────────
function statusOf(j: Job): JobStatus {
  const st = j.st, s = j.spec;
  const nextAt = started || j.soonAt !== undefined ? dueTime(j) : st.nextDueAt;
  const nextKind = j.soonAt !== undefined && j.soonAt <= (j.dueAt ?? Infinity) ? 'soon' : started ? j.dueReason : st.nextKind;
  // "Did not refresh" (an ok run on a copy older than the interval) is a note beside the state, not a
  // state: such a run is not tried again soon, so it must not read as "stale copy" or "retrying".
  const state: JobStatus['state'] = j.running ? 'running' : st.overdueSince !== undefined ? 'overdue' : st.frozenSince !== undefined ? 'frozen' : !st.lastRunAt || !st.lastOutcome || st.lastOutcome === 'waiting' ? 'waiting'
    : st.lastOutcome === 'failed' ? (st.lastOkAt ? 'retrying' : 'failed') : st.lastOutcome === 'stale' ? 'stale copy' : 'ok';
  return {
    id: s.id, label: s.label, group: s.group, everyMs: s.everyMs, rhythm: s.rhythm, sourceIds: s.sourceIds, priority: s.priority ?? 2, light: !!s.light,
    expectNewestDays: s.expectNewestDays, overdueMs: overdueMsOf(s), state, running: !!j.running, runningSince: iso(j.runStartedAt),
    expectAheadDays: s.expectAheadDays,
    trackedSince: iso(st.trackedSince),
    lastRunAt: iso(st.lastRunAt), lastReason: st.lastReason, lastOutcome: st.lastOutcome, lastDurationMs: st.lastDurationMs,
    lastOkAt: iso(st.lastOkAt), lastFreshAt: iso(st.lastFreshAt), lastNewAt: iso(st.lastNewAt),
    lastError: st.lastError, lastErrorAt: iso(st.lastErrorAt), detail: st.lastDetail,
    nextAt: nextAt === Infinity ? undefined : iso(nextAt), nextKind: nextAt === Infinity ? undefined : nextKind, retryAt: nextKind === 'retry' && nextAt !== Infinity ? iso(nextAt) : undefined, retries: st.retries,
    newest: st.newest, fetchedAt: st.fetchedAt, notRefreshed: !!st.notRefreshed, counts: st.counts,
    overdueSince: iso(st.overdueSince), frozenSince: iso(st.frozenSince), runs: st.runs, failures: st.failures,
    ...(j.running && waitingFor(j.scope) ? { waitingFor: waitingFor(j.scope) } : {}),
    ...(st.lastOutcome === 'waiting' && st.waitingOn ? { waitingOn: st.waitingOn } : {}),
  };
}
/** Every job, as the Data page's Sources table shows it. */
export function jobsStatus(): JobStatus[] { return [...jobs.values()].map(statusOf); }
export function jobStatus(id: string) { const j = jobs.get(id); return j ? statusOf(j) : undefined; }
export function schedulerStatus() {
  return { started, parallel, spacingMs, catchingUp: catchingUp(), lastTickAt: iso(lastTick?.wall), downtimeMinutes: Math.round(downtime / MIN) };
}

/** For the offline checks: a pinned, movable clock and a way to start over. */
export const _test = {
  /** Pin both clocks (no real timers while pinned). Without `monoMs` the monotonic clock moves with the wall clock. */
  pin(wallMs: number, monoMs?: number) {
    const prevWall = pinnedWall;
    pinnedMono = monoMs ?? (pinnedMono !== null && prevWall !== null ? pinnedMono + (wallMs - prevWall) : wallMs);
    pinnedWall = wallMs;
    if (ticker) { clearInterval(ticker); ticker = null; }
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; wakeAt = Infinity; }
  },
  /** Move the clocks and tick once; returns the ids of the jobs started by it. Without `monoMs` the
   *  process is taken to have run normally meanwhile (no gap); with it, the two clocks decide. */
  async tick(wallMs: number, monoMs?: number) {
    _test.pin(wallMs, monoMs);
    if (monoMs === undefined && lastTick) lastTick = { wall: wallMs - TICK_MS, mono: mono() - TICK_MS };
    const before = new Set([...jobs.values()].filter((j) => j.running).map((j) => j.spec.id));
    if (started) tick(); else pump();
    await new Promise((r) => setImmediate(r));
    return [...jobs.values()].filter((j) => j.running && !before.has(j.spec.id)).map((j) => j.spec.id);
  },
  /** Wait until no job is running. */
  async idle() { for (let i = 0; i < 1000; i++) { const r = [...jobs.values()].map((j) => j.running).filter(Boolean); if (!r.length) return; await Promise.all(r); await new Promise((x) => setImmediate(x)); } },
  /** As if the process ended: jobs, timers and the started flag go; with keepKv the stored state stays. */
  reset(o: { keepKv?: boolean } = {}) {
    if (ticker) { clearInterval(ticker); ticker = null; }
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; wakeAt = Infinity; }
    jobs.clear(); started = false; lastTick = null; lastStartAt = -Infinity; catchUp = null; loaded = false; lastTickSaved = 0; onlyIds = null;
    if (!o.keepKv) { dbRun("DELETE FROM kv WHERE k LIKE 'sched:%'"); downtime = 0; gapList = []; }
  },
  setParallel(n: number) { parallel = n; },
  /** Only these jobs may start from ticks (null: all). */
  only(ids: string[] | null) { onlyIds = ids ? new Set(ids) : null; },
  setSpacing(ms: number) { spacingMs = ms; },
  unpin() { pinnedWall = pinnedMono = null; },
  now: () => wall(),
  mono: () => mono(),
  state: (id: string) => jobs.get(id)?.st,
  /** The run under way of a job (its requests queued and in flight). */
  scope: (id: string) => jobs.get(id)?.scope,
};
