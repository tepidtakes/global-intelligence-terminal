// Connectors: every live source that feeds the knowledge web registers here, saying what it adds
// and how often it refreshes. Each connector is a job of the scheduler (server/schedule.ts), which
// runs it on time by the wall clock, catches up after sleep or downtime and retries a failed or
// stale run after 5, 15 and 45 minutes and then every quarter of its interval. This module isolates
// failures (one source down never stops the others), records each run for the Data page and tells
// caches built on the graph to reset when a run changed the web.
import { liveStatus } from '../augment.js';
import { graphChanged } from '../graph.js';
import { registerJob, runJobNow, jobStatus, takeWait, type JobResult, type JobContext } from '../schedule.js';

export interface ConnectorRun {
  detail: string; fetchedAt?: string; stale?: boolean; counts?: Record<string, number>;
  /** Set to false by a run that found exactly what the web already had: nothing is reset or announced. */
  changed?: boolean;
  /** The newest date the source itself carries (see JobResult.newest). */
  newest?: string;
  /** Run again sooner than the interval (a dated statement takes effect then; see JobResult.nextInMs). */
  nextInMs?: number;
  /** The run waits for another job and read nothing (see JobResult.waitingOn; `waitingFor` builds it).
   *  The detail says what is missing, without "Waiting for …": the scheduler adds that. */
  waitingOn?: { id: string; label: string };
}
/** A run that waits for job `id` (a connector or any other job), with `detail` saying what is missing.
 *  The label is the one the Sources table shows for that job. */
export const waitingFor = (id: string, detail: string): ConnectorRun => ({ detail, waitingOn: { id, label: jobStatus(id)?.label ?? id } });
export interface Connector {
  id: string;
  label: string;
  /** What it adds to the web, in plain words. */
  provides: string;
  sourceIds: string[];
  everyHours: number;
  /** Seconds after start-up before the first run (sources that need others first start later). */
  delaySec?: number;
  /** The newest date the source carries may be at most this many days old (else "frozen"). */
  expectNewestDays?: number;
  /** `ctx` is the scheduler's: read with cached(…, { maxAgeSec: ctx.maxAgeSec, grace: 0 }). */
  run: (ctx: JobContext) => Promise<ConnectorRun>;
}

const registry: Connector[] = [];
/** The last successful run of each connector: a run that read the same copy and counted the same is no news. */
const lastOk = new Map<string, { fetchedAt?: string; counts?: string }>();
const afterRun: ((id: string, ok: boolean, changed: boolean) => void)[] = [];

export function registerConnector(c: Connector) {
  if (registry.some((x) => x.id === c.id)) throw new Error(`Connector ${c.id} registered twice`);
  registry.push(c);
  registerJob({ id: c.id, label: c.label, group: 'web', everyMs: c.everyHours * 3600_000, firstDelayMs: (c.delaySec ?? 20) * 1000, sourceIds: c.sourceIds, expectNewestDays: c.expectNewestDays, run: (ctx) => execute(c, ctx) });
}
/** Called after any connector finishes. `ok` is false when the run failed; `changed` is true when it
 *  succeeded and may have altered the web (a failed run leaves the web as it was). */
export const onConnectorRun = (fn: (id: string, ok: boolean, changed: boolean) => void) => { afterRun.push(fn); };

/** Run a connector now (the Data page, or another module whose data it follows). A run already
 *  under way is waited for instead. Resolves to its status line. */
export async function runConnector(id: string) {
  if (!registry.some((x) => x.id === id)) throw new Error(`Unknown connector ${id}`);
  await runJobNow(id);
  return liveStatus[id];
}

async function execute(c: Connector, ctx: JobContext): Promise<JobResult> {
  let ok = false, changed = false;
  const kept = jobStatus(c.id); // its last run as the scheduler keeps it, across restarts
  try {
    const r = await c.run(ctx);
    if (r.waitingOn) {
      // It waits for another job: nothing was read, so the web, the copy held and the hooks after a run
      // stay as they were. The Data page's rows say what the Sources table says (or the failure, for an
      // id that is no other job).
      const w = takeWait(c.id, r.waitingOn, r.detail);
      liveStatus[c.id] = { ok: false, ...('on' in w ? { waiting: true } : {}), at: new Date().toISOString(), detail: ('on' in w ? w.text : w.error).slice(0, 300), fetchedAt: liveStatus[c.id]?.fetchedAt, sourceId: c.sourceIds[0] };
      return { detail: r.detail, waitingOn: r.waitingOn };
    }
    const last = lastOk.get(c.id); const counts = JSON.stringify(r.counts ?? null);
    // The same copy read again with the same counts brings nothing: announcing it would make every open page fetch again.
    const same = !!r.fetchedAt && last?.fetchedAt === r.fetchedAt && last.counts === counts;
    changed = r.changed !== false && !same;
    liveStatus[c.id] = { ok: true, at: new Date().toISOString(), detail: r.detail, fetchedAt: r.fetchedAt, stale: r.stale, sourceId: c.sourceIds[0] };
    lastOk.set(c.id, { fetchedAt: r.fetchedAt, counts });
    ok = true;
    if (changed) graphChanged();
    // "Last new information" (Data page): judged against the last run kept across restarts, so the
    // first run after a start, which re-reads the same copy and must still rebuild the web, is not new.
    const keptSame = !!r.fetchedAt && !!kept?.fetchedAt && Date.parse(kept.fetchedAt) === Date.parse(r.fetchedAt) && JSON.stringify(kept.counts ?? null) === counts;
    return { detail: r.detail, fresh: !r.stale, fetchedAt: r.fetchedAt, counts: r.counts, changed: changed && !keptSame, newest: r.newest, nextInMs: r.nextInMs };
  } catch (e: any) {
    liveStatus[c.id] = { ok: false, at: new Date().toISOString(), detail: String(e?.message || e).slice(0, 300), sourceId: c.sourceIds[0] };
    throw e;
  } finally {
    for (const fn of afterRun) { try { fn(c.id, ok, changed); } catch { /* ignore */ } }
  }
}

/** Kept for server/index.ts: connectors are scheduled as jobs when they register, and start with the scheduler. */
export function startConnectors() { /* see registerConnector */ }

export function connectorsStatus() {
  return registry.map((c) => {
    const j = jobStatus(c.id);
    return { id: c.id, label: c.label, provides: c.provides, sourceIds: c.sourceIds, everyHours: c.everyHours, status: liveStatus[c.id] || null,
      // Its last run waited for another job (named in the detail): "waiting", never "failed".
      waiting: !!j?.waitingOn, waitingOn: j?.waitingOn,
      running: !!j?.running, runs: j?.runs ?? 0, counts: j?.counts, lastDurationMs: j?.lastDurationMs, retries: j?.retries ?? 0,
      nextAt: j?.nextAt, retryAt: j?.retryAt, lastSuccessAt: j?.lastFreshAt ?? j?.lastOkAt };
  });
}
export const connectorIds = () => registry.map((c) => c.id);
/** For tests: forget the runs held in memory, as a restart does. */
export const _test = { forgetRuns: () => lastOk.clear() };
