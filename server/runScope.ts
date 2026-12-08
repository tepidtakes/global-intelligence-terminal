// Which job a piece of work belongs to. The scheduler (server/schedule.ts) runs each job's run inside
// a scope that follows it through every await:
//   • lateChange() (server/changes.ts) asks the scope why the job is late, so a change found late
//     says whether the terminal was not running, the computer was asleep, or the source could not
//     be read;
//   • net.ts counts the run's requests: queued for a host's slot, in flight, or sleeping through a pause
//     a host asked for (Retry-After). While every request a run has out waits in a host's queue, the
//     run is waiting, not working, and frequent jobs may start beside it; while every one sleeps through
//     such a pause or waits in the queue of a host in one, the run is backing off and holds no slot (see
//     heavyRunning in schedule.ts);
//   • net.ts notes the requests a host refused without sending them (it was being skipped), and other
//     failures, so the scheduler can bring a run refused by a host that asked to wait back a second after
//     the time the host named.
// Work outside any run (a page request, a check calling a function directly) has no scope: nothing
// is counted, and lateChange keeps its plain sentence.
import { AsyncLocalStorage } from 'node:async_hooks';

export type LateKind = 'not running' | 'asleep' | 'unread';
/** Why a source was not read for a while: the terminal was not running (or stalled), the computer
 *  was asleep, or the terminal ran and the source could not be read. `offMs`: the time the terminal
 *  was not running or asleep within it. */
export interface LateWhy { why: LateKind; offMs: number; }

export interface RunScope {
  id: string; everyMs: number; startedAt: number;
  /** Why the job's source was not read from `since` to the start of this run. */
  why: (since: number) => LateWhy;
  /** Requests waiting for a host's slot (by host), and requests in flight. */
  queued: Map<string, number>; inFlight: number;
  /** Requests sleeping through a pause a host asked for (by host). Optional, as the fields below: a scope
   *  built without them counts none. */
  pausing?: Map<string, number>;
  /** A request of the run refused without being sent, its host being skipped: `until` the latest time a
   *  host named for trying again (when known), `asked` true while every such refusal was a host that asked
   *  to wait (not one that is not responding). */
  refused?: { until?: number; asked: boolean };
  /** A request of the run failed otherwise: an answer or error counted against its host (a 5xx, a
   *  timeout, a dropped connection, a rate limit not waited out). */
  failedOther?: boolean;
}

const store = new AsyncLocalStorage<RunScope>();
/** The run the current work belongs to, if any. */
export const currentRun = () => store.getStore();
/** Run `fn` as part of `scope` (the scheduler, for each run). */
export const inRun = <T>(scope: RunScope, fn: () => T): T => store.run(scope, fn);
/** Run `fn` outside any run: work it starts is not counted against the run that asked for it. */
export const outsideRun = <T>(fn: () => T): T => store.exit(fn);

const count = (m?: Map<string, number>) => { let n = 0; if (m) for (const v of m.values()) n += v; return n; };
const queuedCount = (s: RunScope) => count(s.queued);
/** net.ts's answer: until when (wall-clock ms) a host asked to be left alone, while it is; else undefined. */
let pauseOf: (host: string) => number | undefined = () => undefined;
export const setPauseProbe = (fn: (host: string) => number | undefined) => { pauseOf = fn; };
/** Waiting, not working: every request the run has out sits in a host's queue. */
export const isWaiting = (s?: RunScope) => !!s && s.inFlight === 0 && queuedCount(s) > 0;
/** Backing off: nothing in flight, and every request out sleeps through a pause a host asked for or waits in the queue of a host in such a pause. */
export const isBackingOff = (s?: RunScope) => !!s && s.inFlight === 0 && (count(s.pausing) + queuedCount(s)) > 0
  && [...s.queued].every(([h, n]) => n <= 0 || pauseOf(h) !== undefined);
const utc = (ms: number) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;
/** The hosts a waiting run waits for ("query.wikidata.org"); while it backs off, each with the time it
 *  asked for ("query.wikidata.org (asked to wait until 07:57:31 UTC)"). */
export function waitingFor(s?: RunScope) {
  if (!s) return undefined;
  if (isBackingOff(s)) {
    const hosts = new Set([...(s.pausing || [])].filter(([, n]) => n > 0).map(([h]) => h));
    for (const [h, n] of s.queued) if (n > 0) hosts.add(h);
    return [...hosts].map((h) => { const t = pauseOf(h); return t !== undefined ? `${h} (asked to wait until ${utc(t)})` : h; }).join(', ');
  }
  return isWaiting(s) ? [...s.queued].filter(([, n]) => n > 0).map(([h]) => h).join(', ') : undefined;
}

let onWait: (() => void) | null = null;
/** The scheduler's hook, called when a run starts waiting or backing off, and when a host asks for a
 *  pause (so another job can start at once). */
export const setWaitListener = (fn: () => void) => { onWait = fn; };
const idle = (s: RunScope) => isWaiting(s) || isBackingOff(s);
const changed = (s: RunScope, was: boolean) => { if (!was && idle(s)) onWait?.(); };
/** net.ts: a host asked for a pause. The runs with requests queued for it now back off: the scheduler
 *  looks again at once. */
export const pauseStarted = () => { onWait?.(); };

/** net.ts: a request of the current run joins (+1) or leaves (−1) a host's queue. */
export function noteQueued(delta: 1 | -1, host: string) {
  const s = store.getStore(); if (!s) return;
  const was = idle(s);
  const n = (s.queued.get(host) || 0) + delta;
  if (n > 0) s.queued.set(host, n); else s.queued.delete(host);
  changed(s, was);
}
/** net.ts: a request of the current run starts (+1) or ends (−1). */
export function noteInFlight(delta: 1 | -1) {
  const s = store.getStore(); if (!s) return;
  const was = idle(s);
  s.inFlight = Math.max(0, s.inFlight + delta);
  changed(s, was);
}
/** net.ts: a request of the current run starts (+1) or ends (−1) a sleep through a pause `host` asked for. */
export function notePausing(delta: 1 | -1, host: string) {
  const s = store.getStore(); if (!s) return;
  const was = idle(s);
  const m = (s.pausing ??= new Map());
  const n = (m.get(host) || 0) + delta;
  if (n > 0) m.set(host, n); else m.delete(host);
  changed(s, was);
}
/** net.ts: a request of the current run was refused without being sent (its host is being skipped):
 *  `until` when the host is tried again, if known; `asked` whether the host asked to wait. */
export function noteRefused(until: number | undefined, asked: boolean) {
  const s = store.getStore(); if (!s) return;
  const r = (s.refused ??= { asked: true });
  if (until !== undefined) r.until = Math.max(r.until ?? until, until);
  if (!asked) r.asked = false;
}
/** net.ts: a request of the current run failed otherwise (see RunScope.failedOther). */
export function noteFailed() { const s = store.getStore(); if (s) s.failedOther = true; }
