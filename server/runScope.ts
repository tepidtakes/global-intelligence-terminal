// Which job a piece of work belongs to. The scheduler (server/schedule.ts) runs each job's run inside
// a scope that follows it through every await:
//   • lateChange() (server/changes.ts) asks the scope why the job is late, so a change found late
//     says whether the terminal was not running, the computer was asleep, or the source could not
//     be read;
//   • net.ts counts the run's requests: queued for a host's slot, or in flight. While every request
//     a run has out waits in a host's queue, the run is waiting, not working, and frequent jobs may
//     start beside it (see heavyRunning in schedule.ts).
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
}

const store = new AsyncLocalStorage<RunScope>();
/** The run the current work belongs to, if any. */
export const currentRun = () => store.getStore();
/** Run `fn` as part of `scope` (the scheduler, for each run). */
export const inRun = <T>(scope: RunScope, fn: () => T): T => store.run(scope, fn);
/** Run `fn` outside any run: work it starts is not counted against the run that asked for it. */
export const outsideRun = <T>(fn: () => T): T => store.exit(fn);

const queuedCount = (s: RunScope) => { let n = 0; for (const v of s.queued.values()) n += v; return n; };
/** Waiting, not working: every request the run has out sits in a host's queue. */
export const isWaiting = (s?: RunScope) => !!s && s.inFlight === 0 && queuedCount(s) > 0;
/** The hosts a waiting run waits for ("query.wikidata.org"). */
export const waitingFor = (s?: RunScope) => (isWaiting(s) ? [...s!.queued].filter(([, n]) => n > 0).map(([h]) => h).join(', ') : undefined);

let onWait: (() => void) | null = null;
/** The scheduler's hook, called when a run starts waiting (so a frequent job can start at once). */
export const setWaitListener = (fn: () => void) => { onWait = fn; };
const changed = (s: RunScope, was: boolean) => { if (!was && isWaiting(s)) onWait?.(); };

/** net.ts: a request of the current run joins (+1) or leaves (−1) a host's queue. */
export function noteQueued(delta: 1 | -1, host: string) {
  const s = store.getStore(); if (!s) return;
  const was = isWaiting(s);
  const n = (s.queued.get(host) || 0) + delta;
  if (n > 0) s.queued.set(host, n); else s.queued.delete(host);
  changed(s, was);
}
/** net.ts: a request of the current run starts (+1) or ends (−1). */
export function noteInFlight(delta: 1 | -1) {
  const s = store.getStore(); if (!s) return;
  const was = isWaiting(s);
  s.inFlight = Math.max(0, s.inFlight + delta);
  changed(s, was);
}
