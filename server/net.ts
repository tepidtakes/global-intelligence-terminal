// One gate for every outbound request, per host, shared by every module that calls that host:
//   • at most N requests in flight and a minimum gap between request starts (polite to rate-limited
//     services such as Wikidata, UN Comtrade and the SEC, however many loaders run at once). A
//     request is in flight until its whole answer has been read, not just the headers;
//   • retries for 429/502/503/504 and dropped connections, honouring Retry-After (at least a quarter
//     of a second), else exponential backoff with jitter. A Retry-After short enough to be waited out
//     inside the request pauses every request to that host until then, not only the one told (on the
//     last try too, when the request told gives up at once). A Retry-After longer than
//     half the request's own time limit, or than `maxRetryAfterMs`, is not waited out inside the
//     request: the caller gets the answer and the host is skipped until then. Timeouts, refused
//     connections and unknown host names are not retried;
//   • a circuit breaker: after `failThreshold` consecutive failures the host is skipped (requests fail
//     at once, including those already waiting for a slot) for a cool-down that doubles up to
//     `maxCoolDownMs`; then a single trial request decides whether it is back. Requests sent before
//     the host was skipped do not change that decision when they finish. Answers such as 400 or 404
//     are not outages and never trip it.
// Failures carry a readable reason ("api.worldbank.org: host name not found") instead of "fetch failed".
// A background job's requests are counted for its run (server/runScope.ts): queued for a slot, in
// flight, or sleeping through a pause the host asked for. A run whose every request waits in a queue is
// waiting, not working, for the scheduler; one whose every request sleeps through such a pause (or waits
// in the queue of a host in one) is backing off. Refusals of a skipped host, and other failures, are
// noted for the run too: the scheduler brings a run refused by a host that asked to wait back after it.
import { noteQueued, noteInFlight, notePausing, noteRefused, noteFailed, pauseStarted, setPauseProbe } from './runScope.js';

export interface HostPolicy { concurrency: number; minGapMs: number; retries: number; failThreshold: number; coolDownMs: number; maxCoolDownMs: number; maxRetryAfterMs: number; }
const DEFAULT: HostPolicy = { concurrency: 6, minGapMs: 0, retries: 2, failThreshold: 5, coolDownMs: 60_000, maxCoolDownMs: 15 * 60_000, maxRetryAfterMs: 60_000 };
const POLICIES: Record<string, Partial<HostPolicy>> = {
  'query.wikidata.org': { concurrency: 1, minGapMs: 400 },
  // UN Comtrade's public preview allows about one request a second; GDELT asks for one every 5 s.
  'comtradeapi.un.org': { concurrency: 1, minGapMs: 1500 }, 'api.gdeltproject.org': { concurrency: 1, minGapMs: 6000 },
  'www.sec.gov': { concurrency: 4, minGapMs: 110 }, 'data.sec.gov': { concurrency: 4, minGapMs: 110 },
  'en.wikipedia.org': { concurrency: 4, minGapMs: 50 },
  'news.google.com': { concurrency: 2, minGapMs: 300 },
  'api.census.gov': { concurrency: 2 }, 'www.federalregister.gov': { concurrency: 2 },
  'api.worldbank.org': { concurrency: 4 }, 'www.imf.org': { concurrency: 3 },
  'query1.finance.yahoo.com': { concurrency: 4 }, 'query2.finance.yahoo.com': { concurrency: 4 },
  'services9.arcgis.com': { concurrency: 2, minGapMs: 100 },
  'www.gdacs.org': { concurrency: 2, minGapMs: 500 }, 'mapping.emergency.copernicus.eu': { concurrency: 2, minGapMs: 250 },
  'www.gov.uk': { concurrency: 2, minGapMs: 250 },
  'api.imf.org': { concurrency: 2 }, 'jonathanmpowell.com': { concurrency: 1, minGapMs: 1000 },
  'ourworldindata.org': { concurrency: 2 }, 'api.ourworldindata.org': { concurrency: 2 },
  'api.elections.kalshi.com': { concurrency: 1, minGapMs: 1000 },
  'www.who.int': { concurrency: 2, minGapMs: 500 },
};

/** A shared slot counts against the host's limit; the reserved slot is one extra, for urgent
 *  requests only. */
type Slot = 'shared' | 'reserved';
interface Gate {
  host: string; policy: HostPolicy; active: number; queue: ((slot: Slot) => void)[]; lastStart: number;
  /** Urgent requests waiting (served before `queue`), and whether the reserved slot is in use. */
  urgent: ((slot: Slot) => void)[]; reserved: number;
  failures: number; openUntil: number; openReason?: string; coolDown: number; trial: boolean;
  /** Why the host is skipped: it asked us to wait (a long Retry-After), or it is not responding. */
  openKind?: 'asked' | 'down';
  /** A pause the host asked for (a Retry-After waited out in a request): no request to it starts before
   *  `pausedUntil` (performance.now() ms; 0: none). `pausedTill` is the same moment on the wall clock, for words. */
  pausedUntil: number; pausedTill: number;
  /** Raised each time the host starts being skipped. A request remembers the number it was sent
   *  under; if it has changed when the answer arrives, the answer is about an earlier state. */
  gen: number;
  stats: { requests: number; ok: number; failed: number; retries: number; fastFails: number; totalMs: number; lastError?: string; lastErrorAt?: string; lastOkAt?: string };
}
const gates = new Map<string, Gate>();
const policyFor = (host: string): HostPolicy => ({ ...DEFAULT, ...(POLICIES[host] || {}) });
function gate(host: string) {
  let g = gates.get(host);
  if (!g) { const policy = policyFor(host); g = { host, policy, active: 0, queue: [], urgent: [], reserved: 0, lastStart: 0, failures: 0, openUntil: 0, coolDown: policy.coolDownMs, trial: false, gen: 0, pausedUntil: 0, pausedTill: 0, stats: { requests: 0, ok: 0, failed: 0, retries: 0, fastFails: 0, totalMs: 0 } }; gates.set(host, g); }
  return g;
}
/** Change a host's policy (configuration and tests). */
export function setHostPolicy(host: string, p: Partial<HostPolicy>) { POLICIES[host] = { ...(POLICIES[host] || {}), ...p }; const g = gates.get(host); if (g) { g.policy = policyFor(host); g.coolDown = g.policy.coolDownMs; } }
export function resetHosts() { gates.clear(); }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A sleep through a pause the host asked for: counted for the run, which backs off meanwhile. */
async function sleepPaused(host: string, ms: number) {
  notePausing(1, host);
  try { await sleep(ms); } finally { notePausing(-1, host); }
}
/** Sleeps until `until` (performance.now() ms): while the host's pause lasts as a pause (the run backs off
 *  meanwhile), then the rest of the minimum gap. */
async function sleepUntil(g: Gate, until: number) {
  const pause = Math.min(g.pausedUntil, until) - performance.now();
  if (pause > 0) await sleepPaused(g.host, pause);
  const rest = until - performance.now();
  if (rest > 0) await sleep(rest);
}
/** The host asked us to wait `ms` (a Retry-After waited out in a request): every request to it waits
 *  until then, not only the one told. The later of the current and the new ends holds. */
function pauseHost(g: Gate, ms: number) {
  const until = performance.now() + ms;
  if (until > g.pausedUntil) { g.pausedUntil = until; g.pausedTill = Date.now() + ms; }
  pauseStarted(); // the runs with requests queued for this host now back off
}
// The runs a pause holds are backing off: runScope asks whether a host is paused, and until when (for words).
setPauseProbe((h) => { const g = gates.get(h); return g && g.pausedUntil > performance.now() ? g.pausedTill : undefined; });
/** Waits for a slot and for the host's minimum gap. `check` throws when the host is being skipped:
 *  it runs as soon as the slot is obtained, before a start time is reserved, so when the breaker
 *  opens everything in the queue fails at once instead of one request per gap. */
/*  An urgent request (one that other data waits on, such as the leaders load that conflicts and
 *  elections follow) goes ahead of the queue and may use one extra slot kept for urgent requests,
 *  so a slow bulk query already running never holds it up. The minimum gap still applies to it. */
async function acquire(g: Gate, check: () => void, urgent = false): Promise<Slot> {
  // A released slot is handed straight to the next waiter, so the limit is never exceeded.
  let slot: Slot;
  if (g.active < g.policy.concurrency) { g.active++; slot = 'shared'; }
  else if (urgent && g.reserved < 1) { g.reserved++; slot = 'reserved'; }
  else { noteQueued(1, g.host); try { slot = await new Promise<Slot>((r) => (urgent ? g.urgent : g.queue).push(r)); } finally { noteQueued(-1, g.host); } }
  try {
    check();
    // Measured on the monotonic clock: a wall clock set back (by hand, by a correction, or by an offline
    // check moving its pinned clock) never holds a request for the time it went back by.
    // A pause the host asked for holds it as well: the run sleeping through one backs off meanwhile.
    let startAt = Math.max(performance.now(), g.lastStart + g.policy.minGapMs, g.pausedUntil);
    g.lastStart = startAt;
    while (startAt > performance.now()) {
      await sleepUntil(g, startAt); check(); // it may have opened during the gap or the pause
      // A pause another request was told of meanwhile holds this one too. It then takes the next start
      // after the pause and a gap after the latest start taken, so the requests a pause held are not all
      // sent at once when it ends.
      if (g.pausedUntil > performance.now()) { startAt = Math.max(g.lastStart + g.policy.minGapMs, g.pausedUntil); g.lastStart = startAt; }
    }
  } catch (e) { release(g, slot); throw e; }
  return slot;
}
/** Hands the slot to the next waiter: urgent ones first; the reserved slot only to an urgent one. */
function release(g: Gate, slot: Slot = 'shared') {
  if (slot === 'reserved') { const next = g.urgent.shift(); if (next) next('reserved'); else g.reserved--; return; }
  const next = g.urgent.shift() || g.queue.shift(); if (next) next('shared'); else g.active--;
}

export class NetError extends Error {
  constructor(message: string, readonly kind: 'circuit' | 'timeout' | 'network' | 'http', readonly status?: number) { super(message); this.name = 'NetError'; }
}
/** Lets a request through, or fails it at once while the host is skipped. True when this request is
 *  the single trial after a cool-down. */
function admit(g: Gate): boolean {
  if (!g.openUntil) return false;
  const now = Date.now();
  if (now < g.openUntil) {
    g.stats.fastFails++; noteRefused(g.openUntil, g.openKind === 'asked');
    throw new NetError(`${g.host} ${g.openReason || 'is not responding'} — skipped until ${new Date(g.openUntil).toISOString().slice(11, 19)} UTC`, 'circuit');
  }
  if (g.trial) { g.stats.fastFails++; noteRefused(undefined, g.openKind === 'asked'); throw new NetError(`${g.host} ${g.openReason || 'is not responding'} — being tested again, try shortly`, 'circuit'); }
  g.trial = true; // half-open: this request decides
  return true;
}
const fmtWait = (ms: number) => (ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms)} ms`);
function noteError(g: Gate, reason: string) { g.stats.failed++; g.stats.lastError = reason.slice(0, 200); g.stats.lastErrorAt = new Date().toISOString(); }
// `current` is false for a request sent before the host was last skipped (see Gate.gen). Its result
// is counted in the statistics but says nothing about the host now: a late success must not cut a
// skip short, and a late failure must not lengthen one or be mistaken for the trial's.
function succeeded(g: Gate, current: boolean) {
  g.stats.ok++; g.stats.lastOkAt = new Date().toISOString();
  if (current) { g.failures = 0; g.openUntil = 0; g.openReason = undefined; g.trial = false; g.coolDown = g.policy.coolDownMs; }
}
function failed(g: Gate, reason: string, isTrial: boolean, current: boolean) {
  noteError(g, reason); noteFailed(); // a failure of the run's request, whatever it says about the host now
  if (!current) return;
  g.failures++;
  const open = (ms: number) => { g.gen++; g.openUntil = Date.now() + ms; g.openKind = 'down'; g.openReason = `is not responding (${g.failures} failure${g.failures === 1 ? '' : 's'} in a row; last: ${reason})`; };
  if (isTrial) { g.trial = false; g.coolDown = Math.min(g.coolDown * 2, g.policy.maxCoolDownMs); open(g.coolDown); }
  else if (g.failures >= g.policy.failThreshold) open(g.coolDown);
}
/** The host asked us to come back later than a request waits: skip it until then. Not an outage.
 *  This holds whenever the request was sent, and takes the standing of any trial that is out. */
function deferred(g: Gate, status: number, ms: number) {
  noteError(g, `${status} — asked to wait ${fmtWait(ms)}`);
  g.gen++; g.trial = false; g.openUntil = Math.max(g.openUntil, Date.now() + Math.min(ms, g.policy.maxCoolDownMs));
  g.openKind = 'asked'; g.openReason = `asked us to wait (${status === 429 ? 'rate limit' : status})`;
}
/** Retry-After as milliseconds (seconds or an HTTP date). */
export function retryAfterMs(h: string | null | undefined) {
  if (!h) return undefined;
  if (/^\d+(\.\d+)?$/.test(h.trim())) return Number(h) * 1000;
  const t = Date.parse(h); return Number.isFinite(t) ? Math.max(0, t - Date.now()) : undefined;
}
const RETRY_STATUS = new Set([429, 502, 503, 504]);
/** A readable reason, and whether the error is worth retrying (dropped connections) or will not fix
 *  itself in seconds (refused connections, unknown names, timeouts). */
function describe(err: any, timeoutMs: number): { reason: string; retry: boolean; timeout: boolean } {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return { reason: `timed out after ${fmtWait(timeoutMs)}`, retry: false, timeout: true };
  const code = err?.cause?.code || err?.code || '';
  const text: Record<string, string> = { ENOTFOUND: 'host name not found', EAI_AGAIN: 'DNS lookup failed', ECONNREFUSED: 'connection refused', ECONNRESET: 'connection reset', ETIMEDOUT: 'connection timed out', UND_ERR_SOCKET: 'connection dropped', UND_ERR_CONNECT_TIMEOUT: 'connection timed out', CERT_HAS_EXPIRED: 'TLS certificate expired' };
  return { reason: text[code] || code || err?.cause?.message || err?.message || 'network error', retry: ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'EPIPE'].includes(code), timeout: false };
}

const NO_BODY = new Set([101, 103, 204, 205, 304]); // statuses a Response may not carry a body for
/** fetch() through the host's gate. Returns the response for any HTTP status (callers decide what a
 *  404 means). The body has already been read (every caller reads all of it anyway): the host's slot
 *  and `timeoutMs` cover the whole answer, and a body that stalls or breaks off is a failure of the
 *  host like any other. The response handed back reads like the original: text(), json(),
 *  arrayBuffer(), ok, status, headers, url. */
/*  `headersOnly`: only the status and headers are wanted ("did it change?" checks): the body is cancelled
 *  as soon as the headers arrive, so a server that answers a check with the whole file sends no more. */
export async function netFetch(url: string, init: RequestInit & { timeoutMs?: number; urgent?: boolean; headersOnly?: boolean } = {}): Promise<Response> {
  const host = new URL(url).host; const g = gate(host);
  const { timeoutMs = 20000, urgent = false, headersOnly = false, ...rest } = init;
  let trial = false; // the trial request keeps its standing across its own retries…
  let gen = g.gen;
  // Fails at once while the host is skipped; otherwise notes the state this request is sent under.
  const check = () => {
    if (trial && gen !== g.gen) trial = false; // …unless the host has since asked everyone to wait
    if (!trial) trial = admit(g);
    gen = g.gen;
  };
  for (let attempt = 0; ; attempt++) {
    check();
    // The breaker may open while this request waits for a slot or for the gap: acquire checks again.
    const slot = await acquire(g, check, urgent);
    const t0 = Date.now(); let res: Response | undefined; let err: any;
    noteInFlight(1);
    try {
      const r = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
      if (headersOnly) await r.body?.cancel().catch(() => undefined);
      const body = NO_BODY.has(r.status) || headersOnly ? null : await r.arrayBuffer(); // the same signal stops a stalled body
      res = new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
      Object.defineProperty(res, 'url', { value: r.url }); // a copy has no address of its own
    } catch (e) { err = e; res = undefined; } finally { noteInFlight(-1); release(g, slot); }
    g.stats.requests++; g.stats.totalMs += Date.now() - t0;
    const current = gen === g.gen;
    if (res && !RETRY_STATUS.has(res.status)) {
      if (res.status >= 500) failed(g, `${res.status} ${res.statusText}`.trim(), trial, current); else succeeded(g, current);
      return res;
    }
    const d = err ? describe(err, timeoutMs) : { reason: `${res!.status} ${res!.statusText}`.trim(), retry: true, timeout: false };
    const asked = res ? retryAfterMs(res.headers.get('retry-after')) : undefined;
    // A wait the caller's own time limit would not cover is not slept here: the caller gets the
    // answer now (and can fall back on a copy it holds) and the host is left alone until then.
    if (res && asked != null && asked > Math.min(g.policy.maxRetryAfterMs, timeoutMs / 2)) { deferred(g, res.status, asked); noteRefused(g.openUntil, true); return res; }
    if (!d.retry || attempt >= g.policy.retries) {
      failed(g, d.reason, trial, current);
      // A short Retry-After on the last try: this request gives up now, but the host still asked for the
      // pause, so every other request to it waits it out.
      if (res && asked != null) pauseHost(g, Math.max(asked, 250));
      if (res) return res; // a 429/503 after retries: the caller sees the status
      throw new NetError(`${host}: ${d.reason}`, d.timeout ? 'timeout' : 'network');
    }
    g.stats.retries++;
    // "Retry-After: 0" still gets a short pause: the host has just said it is busy. That pause holds every
    // request to the host, and the run sleeping through it backs off. A backoff without Retry-After (under
    // 2 s) pauses only this request, and its run counts as working.
    if (asked != null) { const ms = Math.max(asked, 250); pauseHost(g, ms); await sleepPaused(host, ms); }
    else await sleep(400 * 2 ** attempt + Math.random() * 300);
  }
}

/** Every host contacted so far: state, load and errors (Data page). Skipped hosts first. */
export function hostHealth() {
  const now = Date.now();
  return [...gates.values()].map((g) => {
    const open = !!g.openUntil && now < g.openUntil;
    return {
      host: g.host, state: open ? 'open' : g.openUntil ? 'trial' : g.failures ? 'degraded' : 'ok', reason: g.openUntil ? g.openReason : undefined,
      active: g.active + g.reserved, queued: g.queue.length + g.urgent.length, requests: g.stats.requests, ok: g.stats.ok, failed: g.stats.failed, retries: g.stats.retries, fastFails: g.stats.fastFails,
      consecutiveFailures: g.failures, avgMs: g.stats.requests ? Math.round(g.stats.totalMs / g.stats.requests) : null,
      lastError: g.stats.lastError, lastErrorAt: g.stats.lastErrorAt, lastOkAt: g.stats.lastOkAt,
      openUntil: open ? new Date(g.openUntil).toISOString() : undefined,
      ...(g.pausedUntil > performance.now() ? { pausedUntil: new Date(g.pausedTill).toISOString() } : {}), policy: { concurrency: g.policy.concurrency, minGapMs: g.policy.minGapMs },
    };
  }).sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || b.requests - a.requests);
}
