// Two-level cache (memory + JSON on disk). TTL follows each dataset's natural update
// frequency. If a refresh fails we serve the last good copy flagged `stale`, never a guess.
//
// For background jobs (server/schedule.ts): `maxAgeSec` refetches a copy older than that even inside
// its TTL (a job passes ctx.maxAgeSec with grace 0, so every run fetches what is due); a conditional
// fetcher (`conditional: true` with fetchConditional) sends the held copy's ETag and Last-Modified and
// a 304 only moves the retrieval time; invalidate(prefix) makes every copy fetched before now count
// as expired (a new edition was released); requireRows() turns an empty or implausibly short answer
// into a failure, so the last good copy stays in use, labelled stale.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './db.js';
import { USER_AGENT } from './config.js';
import { netFetch } from './net.js';
import { publish } from './live.js';
import { kvGet, kvSet } from './changes.js';
import { registerJob } from './schedule.js';

interface Entry<T> { fetchedAt: string; payload: T; etag?: string; lastModified?: string; }
const mem = new Map<string, Entry<any>>();
const inflight = new Map<string, Promise<any>>();
/** Fingerprint of each key's latest payload: open pages are told only when the figures change. */
const sigs = new Map<string, string>();
/** Fetches that just failed. Asking again right away (every open page refreshing, a profile with
 *  twenty sections) would only hammer a provider that is down, so the failure stands for a moment:
 *  a quarter of the data's lifetime, at most 30 seconds. */
const failed = new Map<string, { until: number; err: unknown }>();
const failMemoryMs = (ttlSec: number) => Math.min(30_000, ttlSec * 250);

const file = (key: string) => path.join(DATA_DIR, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
/** Each key's disk copies are written one after another: the write under way, and the newest copy
 *  waiting for it (a newer copy replaces one still waiting). So a copy that lands late never overwrites a
 *  later one, and the offline checks can wait for the writes (pendingWrites, _test.forget). */
const writes = new Map<string, { busy: Promise<void>; next?: string }>();
function writeCopy(key: string, text: string) {
  const w = writes.get(key);
  if (w) { w.next = text; return; }
  const q: { busy: Promise<void>; next?: string } = { busy: Promise.resolve() };
  writes.set(key, q);
  q.busy = (async () => {
    let t: string | undefined = text;
    while (t !== undefined) {
      try { await fs.promises.writeFile(file(key), t); } catch { /* the copy in memory stays in use; the next fetch writes again */ }
      t = q.next; q.next = undefined;
    }
    writes.delete(key);
  })();
}
/** Resolves once every disk copy written so far has landed (offline checks, before they remove files or exit). */
export async function pendingWrites() { while (writes.size) await Promise.all([...writes.values()].map((w) => w.busy)); }

export interface Cached<T> { data: T; fetchedAt: string; stale: boolean; }

/** A conditional fetcher's answer when the source says the held copy is still current (HTTP 304). */
export const NOT_MODIFIED: unique symbol = Symbol('not modified');
export type NotModified = typeof NOT_MODIFIED;
export interface Validators { etag?: string; lastModified?: string; }
/** Handed to a conditional fetcher: the held copy's validators, and `next` for the new answer's. */
export interface Conditional extends Validators { next?: Validators; }

/** Per-provider health, keyed by the cache-key prefix ("wb", "yahoo", "wp"…). Shown on the Data page
 *  and kept across restarts (saved at most once a minute). */
export interface ProviderHealth { provider: string; ttlSec: number; fetches: number; failures: number; staleServes: number; lastOk?: string; lastError?: string; lastErrorAt?: string; lastStaleAt?: string; oldestStaleCopy?: string; }
const HEALTH_KV = 'cache:health';
const health = new Map<string, ProviderHealth>(kvGet<ProviderHealth[]>(HEALTH_KV, []).map((h) => [h.provider, h]));
let healthSavedAt = 0, healthDirty = false;
/** Write provider health to the key-value store now (also at exit and with the hourly upkeep). */
export function saveHealth() { if (!healthDirty) return; healthDirty = false; healthSavedAt = Date.now(); try { kvSet(HEALTH_KV, [...health.values()]); } catch { /* next time */ } }
const touched = () => { healthDirty = true; if (Date.now() - healthSavedAt >= 60_000) saveHealth(); };
process.once('exit', saveHealth);
const hp = (key: string, ttlSec: number) => {
  const provider = key.split(':')[0];
  const h = health.get(provider) || health.set(provider, { provider, ttlSec, fetches: 0, failures: 0, staleServes: 0 }).get(provider)!;
  h.ttlSec = Math.max(h.ttlSec, ttlSec);
  return h;
};
export function providerHealth() { return [...health.values()]; }

/** Names for cache-key prefixes on the Data page ("usgs" → "USGS earthquakes"). Feature modules
 *  register their own, next to the code that fetches. */
const providerNames = new Map<string, { label: string; sourceId?: string }>();
export function nameProvider(prefix: string, label: string, sourceId?: string) { providerNames.set(prefix, { label, sourceId }); }
export const providerName = (prefix: string) => providerNames.get(prefix);

// ───────────────────────── New editions: copies before them count as expired ─────────────────────────
const EPOCHS_KV = 'cache:epochs';
let epochs: Record<string, string> | null = null;
const epochMap = () => (epochs ??= kvGet<Record<string, string>>(EPOCHS_KV, {}));
const underPrefix = (key: string, prefix: string) => key === prefix || key.startsWith(prefix.endsWith(':') ? prefix : `${prefix}:`);
function beforeEpoch(key: string, fetchedAt: string) {
  for (const [p, at] of Object.entries(epochMap())) if (fetchedAt < at && underPrefix(key, p)) return true;
  return false;
}
/** Every copy under `prefix` ("wb", "imf:NGDPD") fetched before now counts as expired: the next read
 *  fetches it again (a release watcher saw a new edition). Kept across restarts. */
export function invalidate(prefix: string, at = new Date().toISOString()) {
  const m = epochMap(); m[prefix] = at; kvSet(EPOCHS_KV, m);
  for (const k of [...failed.keys()]) if (underPrefix(k, prefix)) failed.delete(k);
}

/** An empty or implausibly short answer is a failure, not data: throw (inside a cached() fetcher the
 *  last good copy then stays in use, labelled stale). Counts array items or object keys. */
export function requireRows<R>(rows: R, min: number, what: string): R {
  const n = Array.isArray(rows) ? rows.length : rows && typeof rows === 'object' ? Object.keys(rows as object).length : 0;
  if (n < min) throw new Error(`${what}: ${n === 0 ? 'an empty answer' : `only ${n} row${n === 1 ? '' : 's'}`}, fewer than the ${min} expected; the last good copy stays in use`);
  return rows;
}

// Serve-then-refresh: for data fetched when someone opens a page, an expired copy younger than
// TTL × (1 + grace) is returned at once (with its real retrieval time) while a fresh copy is
// fetched in the background — so a page never waits on a slow provider for data it already has.
// Prefixes not listed (background loaders: Congress, Wikidata, Wikipedia elections, news) always
// wait for a fresh copy, so election-night results are never a cycle behind.
const GRACE: Record<string, number> = {
  wb: 2, comtrade: 1, treasury: 1, yahoo: 2, spark: 2, sec: 2, gnews: 1, gdelt: 1, bis: 1, fred: 1, oecd: 1, ecb: 1,
  curve: 1, imf: 1, consensus: 1, pm: 1, 'wp:positions': 1, usgs: 1,
  portwatch: 1,
  'imf-rsui': 1, coups: 1,
  owid: 1,
  'imf-cpi': 1, 'bis-cpi': 1, 'kalshi-cb': 1,
};
const graceFor = (key: string) => GRACE[key.split(':').slice(0, 2).join(':')] ?? GRACE[key.split(':')[0]] ?? 0;

export interface CacheOpts {
  /** 0: once expired, wait for the fresh copy (no serve-then-refresh). */ grace?: number;
  /** Refetch a copy older than this (seconds) even inside its TTL: background jobs pass ctx.maxAgeSec. */ maxAgeSec?: number;
  /** Hand the fetcher the held copy's ETag and Last-Modified (see fetchConditional). */ conditional?: boolean;
}
export async function cached<T>(key: string, ttlSec: number, fetcher: (v?: Conditional) => Promise<T | NotModified>, opts: CacheOpts = {}): Promise<Cached<T>> {
  let entry = mem.get(key) as Entry<T> | undefined;
  if (!entry) {
    // Async read: a large cached file must not block other requests.
    try { entry = JSON.parse(await fs.promises.readFile(file(key), 'utf8')); if (entry) mem.set(key, entry); } catch { /* no disk copy */ }
  }
  const age = entry ? Date.now() - Date.parse(entry.fetchedAt) : Infinity;
  const limitMs = Math.min(ttlSec, opts.maxAgeSec ?? Infinity) * 1000;
  const superseded = !!entry && beforeEpoch(key, entry.fetchedAt);
  if (entry) markRead(key);
  if (entry && age < limitMs && !superseded) return { data: entry.payload, fetchedAt: entry.fetchedAt, stale: false };

  const start = () => {
    if (!inflight.has(key)) {
      inflight.set(key, (async () => {
        const h = hp(key, ttlSec);
        h.fetches++; touched();
        try {
          const held = mem.get(key) as Entry<T> | undefined ?? entry;
          const v: Conditional | undefined = opts.conditional ? { etag: held?.etag, lastModified: held?.lastModified } : undefined;
          const got = await fetcher(v);
          const fetchedAt = new Date().toISOString();
          let e: Entry<T>;
          if (got === NOT_MODIFIED) {
            // The source says the copy held is current: a new retrieval time, the same figures, nothing to announce.
            if (!held) throw new Error(`${key}: the source answered “not modified” but no copy is held`);
            e = { fetchedAt, payload: held.payload, etag: v?.next?.etag ?? held.etag, lastModified: v?.next?.lastModified ?? held.lastModified };
          } else e = { fetchedAt, payload: got as T, etag: v?.next?.etag, lastModified: v?.next?.lastModified };
          const prev = mem.get(key);
          mem.set(key, e);
          const body = JSON.stringify(e.payload) ?? 'null';
          const validators = `${e.etag ? `,"etag":${JSON.stringify(e.etag)}` : ''}${e.lastModified ? `,"lastModified":${JSON.stringify(e.lastModified)}` : ''}`;
          writeCopy(key, `{"fetchedAt":${JSON.stringify(e.fetchedAt)}${validators},"payload":${body}}`);
          h.lastOk = e.fetchedAt; touched();
          failed.delete(key);
          if (got === NOT_MODIFIED) return e;
          // Tell open pages (server/live.ts) when figures they may be showing changed: a copy held
          // before now reads differently. A first fetch is not news to anyone (whoever asked gets it
          // in the answer), and neither is the same data with a newer retrieval time.
          const sig = crypto.createHash('sha1').update(body).digest('hex');
          const before = sigs.get(key) ?? (prev ? crypto.createHash('sha1').update(JSON.stringify(prev.payload) ?? 'null').digest('hex') : undefined);
          sigs.set(key, sig);
          if (before !== undefined && sig !== before) publish(key.split(':')[0]);
          return e;
        } catch (err: any) {
          h.failures++; h.lastError = String(err?.message || err).slice(0, 200); h.lastErrorAt = new Date().toISOString(); touched();
          const ms = failMemoryMs(ttlSec);
          if (ms > 0) { failed.set(key, { until: Date.now() + ms, err }); if (failed.size > 5000) { const now = Date.now(); for (const [k, f] of failed) if (f.until < now) failed.delete(k); } }
          throw err;
        }
      })().finally(() => inflight.delete(key)));
    }
    return inflight.get(key)! as Promise<Entry<T>>;
  };

  const serveStale = (e: Entry<T>): Cached<T> => {
    const h = hp(key, ttlSec);
    h.staleServes++; h.lastStaleAt = new Date().toISOString();
    if (!h.oldestStaleCopy || e.fetchedAt < h.oldestStaleCopy) h.oldestStaleCopy = e.fetchedAt;
    touched();
    return { data: e.payload, fetchedAt: e.fetchedAt, stale: true };
  };
  const inGrace = !!entry && !superseded && age < limitMs * (1 + (opts.grace ?? graceFor(key)));
  // The last fetch failed moments ago: answer the same way without asking the provider again.
  const f = failed.get(key);
  if (f && !inflight.has(key)) {
    if (f.until > Date.now()) {
      if (entry) return inGrace ? { data: entry.payload, fetchedAt: entry.fetchedAt, stale: false } : serveStale(entry);
      throw f.err;
    }
    failed.delete(key);
  }
  if (entry && inGrace) {
    start().catch(() => { /* recorded in provider health; the copy below stays in use */ });
    return { data: entry.payload, fetchedAt: entry.fetchedAt, stale: false };
  }
  try {
    const e = await start();
    return { data: e.payload, fetchedAt: e.fetchedAt, stale: false };
  } catch (err) {
    if (entry) return serveStale(entry);
    throw err;
  }
}
/** cached(), and why a read failed: a copy served stale comes back with `why` (the fetcher's own error,
 *  or the one remembered from moments ago, when the cache does not ask again); with no copy at all, `got`
 *  is absent and `error` is the failure. For a round that names the part that failed (rule F6) instead of
 *  calling the copy "older". */
const whyFailed = new Map<string, string>();
export async function cachedWhy<T>(key: string, ttlSec: number, fetcher: (v?: Conditional) => Promise<T | NotModified>, opts: CacheOpts = {}): Promise<{ got?: Cached<T>; why?: string; error?: unknown }> {
  const words = (e: unknown) => String((e as any)?.message || e);
  try {
    const got = await cached<T>(key, ttlSec, async (v) => { try { return await fetcher(v); } catch (e) { whyFailed.set(key, words(e)); throw e; } }, opts);
    return got.stale ? { got, why: whyFailed.get(key) ?? 'it could not be read again' } : { got };
  } catch (e) { return { error: e, why: words(e) }; }
}
/** The copy held for `key` (memory, else disk) without fetching anything; undefined when none is held.
 *  For a list a job builds (writing it with cached() and maxAgeSec 0) that pages only read. */
export async function heldCopy<T>(key: string): Promise<{ data: T; fetchedAt: string } | undefined> {
  let e = mem.get(key) as Entry<T> | undefined;
  if (!e) { try { e = JSON.parse(await fs.promises.readFile(file(key), 'utf8')); if (e) mem.set(key, e); } catch { return undefined; } }
  return e ? { data: e.payload, fetchedAt: e.fetchedAt } : undefined;
}
/** For tests: drop the in-memory copy of a key at once (so the next call reads the disk copy again) and
 *  its disk write still waiting; the promise ends once a write already under way has landed, so a check
 *  that then removes the file is not undone by it. */
export const _test = {
  forget: (key: string): Promise<void> => { mem.delete(key); sigs.delete(key); failed.delete(key); const w = writes.get(key); if (!w) return Promise.resolve(); w.next = undefined; return w.busy; },
  resetEpochs: () => { epochs = null; },
};
/** Forget remembered failures (tests, and "run now" on the Data page: a person asked to try again). */
export function retryFailedNow(prefix = '') { for (const k of [...failed.keys()]) if (k.startsWith(prefix)) failed.delete(k); }

// ───────────────────────── Upkeep (hourly job) ─────────────────────────
const FILE_DAYS = 90;
// A copy still read is kept however long ago it was written (a block of past alerts kept for years, or
// the last good copy of a source that has been failing): a read marks its file's access time, once a
// day per key, and the upkeep removes only files neither written nor read for 90 days.
const readDay = new Map<string, number>();
function markRead(key: string) {
  const day = Math.floor(Date.now() / 86400_000);
  if (readDay.get(key) === day) return;
  if (readDay.size > 50_000) readDay.clear();
  readDay.set(key, day);
  const f = file(key);
  void fs.promises.stat(f).then((st) => fs.promises.utimes(f, new Date(), st.mtime)).catch(() => { /* no disk copy */ });
}
/** Keep the in-memory cache bounded (entries not needed for 2 days go; disk copies remain), remove
 *  cache files neither written nor read for 90 days, and save provider health. */
export async function cacheUpkeep() {
  const cutoff = Date.now() - 2 * 86400_000; let dropped = 0;
  for (const [k, e] of mem) if (Date.parse(e.fetchedAt) < cutoff) { mem.delete(k); dropped++; }
  const dir = path.join(DATA_DIR, 'cache'); const old = Date.now() - FILE_DAYS * 86400_000; let removed = 0, files = 0;
  for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue;
    files++;
    try { const s = await fs.promises.stat(path.join(dir, name)); if (Math.max(s.mtimeMs, s.atimeMs) < old) { await fs.promises.unlink(path.join(dir, name)); removed++; } } catch { /* gone meanwhile */ }
  }
  healthDirty = true; saveHealth();
  return { detail: `${mem.size.toLocaleString('en-US')} copies in memory (${dropped} older than 2 days dropped); ${files.toLocaleString('en-US')} cache files, ${removed} neither written nor read for ${FILE_DAYS} days removed`, counts: { memory: mem.size, files, removed } };
}
registerJob({ id: 'cache-maintenance', label: 'Cache upkeep', group: 'maintenance', everyMs: 3600_000, firstDelayMs: 60_000, light: true, sourceIds: [], rhythm: 'local housekeeping', run: cacheUpkeep });

const sizeOf = (text: string) => { const n = Buffer.byteLength(text); return n < 1024 ? `${n} byte${n === 1 ? '' : 's'}` : `${Math.round(n / 1024).toLocaleString('en-US')} KB`; };
const inWords = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&(amp|quot|#39|apos|nbsp);/g, (_m, e: string) => ({ amp: '&', quot: '"', '#39': '\'', apos: '\'', nbsp: ' ' } as Record<string, string>)[e]).replace(/&[a-z#0-9]+;|[{}[\]<>;]/gi, ' ').replace(/\s+/g, ' ').trim();
/** One line of at most `max` characters, cut at a word (and marked …), with no brace, bracket, angle
 *  bracket or semicolon (run details are split on semicolons: one becomes a comma). */
export function oneLine(s: string, max = 120) {
  const t = s.replace(/;/g, ',').replace(/[{}[\]<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), sp = cut.lastIndexOf(' ');
  return `${(sp >= max / 2 ? cut.slice(0, sp) : cut.slice(0, max - 1)).replace(/[\s,:–-]+$/, '')}…`;
}
const firstSentence = (s: string) => s.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0];
const isWebPage = (t: string, ct: string) => (/html/.test(ct) && /<[a-z!]/i.test(t)) || /^<!doctype html|^<html[\s>]|<\/(head|body)>/i.test(t);
/** A JSON answer's own words: `message`, `error_message` (FRED), `error.message` or `error`, a validation
 *  error's title then its detail, or the first entry of an `errors` list or object (the Federal Register
 *  answers {"errors":{"proclamation_number":"is not a valid field"}}: the field, then what is wrong). */
function jsonSaid(j: any, depth = 0): string | undefined {
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  if (j == null || depth > 4) return undefined;
  if (typeof j !== 'object') return s(j);
  if (Array.isArray(j)) { for (const x of j) { const m = jsonSaid(x, depth + 1); if (m) return m; } return undefined; }
  const title = s(j.title) ?? (depth ? s(j.key) : undefined), detail = s(j.detail) ?? (depth ? s(j.value) : undefined); // key and value: the World Bank's messages
  const direct = s(j.message) ?? s(j.error_message) ?? s(j.error_description) ?? (title && detail && detail !== title ? `${title}: ${detail}` : detail ?? title);
  if (direct) return direct;
  for (const k of ['message', 'error', 'errors']) {
    const v = j[k];
    if (k === 'errors' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [field, e] of Object.entries(v)) { const m = jsonSaid(e, depth + 1); if (m) return m.toLowerCase().startsWith(field.toLowerCase()) ? m : `${field} ${m}`; }
    } else { const m = jsonSaid(v, depth + 1); if (m) return m; }
  }
  return undefined;
}
/** What an answer said, in words, on one line of at most 120 characters (oneLine): a JSON answer's own
 *  words (jsonSaid), an XML answer's message, a web page's title, or plain text's first sentence. For
 *  refusals (refusedError); never the body itself. */
export function whatItSaid(text: string, contentType?: string | null): string {
  const t = text.trim(), ct = (contentType || '').toLowerCase();
  if (!t) return 'an empty answer';
  if (/json/.test(ct) || /^[[{]/.test(t)) {
    try { const m = jsonSaid(JSON.parse(t)); return m ? oneLine(m) : 'an answer with no message'; } catch (e) { if (/^[[{]/.test(t)) return whatCameInstead(text, contentType, e); }
  }
  if (isWebPage(t, ct)) { const title = inWords(t.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''); return title ? oneLine(title) : 'a web page'; }
  if (t.startsWith('<')) return oneLine(firstSentence(inWords(t.match(/<(?:[\w-]+:)?(?:message|error)\b[^>]*>([^<]+)</i)?.[1] || t))) || 'an answer with no message';
  return oneLine(firstSentence(t));
}
/** The error for an answer whose status is not OK: "<status> from <host>: " and what it said (whatItSaid).
 *  Modules read the status back from that prefix (newsroom.ts, predictionMarkets.ts, markets.ts,
 *  providers.ts): keep it. */
export const refusedError = (url: string, status: number, text: string, contentType?: string | null) => new Error(`${status} from ${new URL(url).host}: ${whatItSaid(text, contentType)}`);
/** What came instead of data, in words: "an empty answer", "a web page instead of data (<its title>)",
 *  "the answer was cut off before the end (12 KB received)", or the content type, with a short plain-text
 *  answer's first sentence. Never the answer itself, and no semicolon, brace or angle bracket (run details
 *  are split on semicolons). */
export function whatCameInstead(text: string, contentType?: string | null, parseError?: unknown) {
  const t = text.trim(); const ct = (contentType || '').split(';')[0].trim().toLowerCase().replace(/[^\w.+/-]/g, '');
  if (!t) return 'an empty answer';
  if (isWebPage(t, ct)) {
    const title = inWords(t.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').slice(0, 80).trim();
    return `a web page instead of data${title ? ` (${title})` : ''}`;
  }
  if (/^[[{]/.test(t)) {
    const m = String((parseError as any)?.message || ''); const pos = Number(m.match(/at position (\d+)/)?.[1]);
    const cutOff = !m || /end of JSON input|Unterminated/i.test(m) || (Number.isFinite(pos) && pos >= text.trimEnd().length && !/after JSON/i.test(m));
    return cutOff ? `the answer was cut off before the end (${sizeOf(text)} received)` : `the answer is not valid data (${sizeOf(text)} received)`;
  }
  // A short answer in words (GDELT's "Please limit requests to one every 5 seconds…" comes as a 200): its first sentence.
  const said = t.length <= 400 && !t.startsWith('<') ? oneLine(firstSentence(t)) : '';
  return `an answer of type ${ct || 'unknown'} instead of data (${sizeOf(text)})${said ? `, saying “${said}”` : ''}`;
}
/** The error for an answer that is not JSON: "Non-JSON response from <host>: " and what came instead, in words. */
export const notJsonError = (url: string, text: string, contentType?: string | null, parseError?: unknown) => new Error(`Non-JSON response from ${new URL(url).host}: ${whatCameInstead(text, contentType, parseError)}`);
export async function fetchJson(url: string, headers: Record<string, string> = {}, timeoutMs = 20000, o: { urgent?: boolean } = {}) {
  const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, timeoutMs, urgent: o.urgent });
  const text = await res.text();
  if (!res.ok) throw refusedError(url, res.status, text, res.headers.get('content-type'));
  try { return JSON.parse(text); } catch (e) { throw notJsonError(url, text, res.headers.get('content-type'), e); }
}

export async function fetchText(url: string, headers: Record<string, string> = {}, timeoutMs = 20000) {
  const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, timeoutMs });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.text();
}

/** A GET that sends the held copy's validators (from a `conditional: true` cached() fetcher): NOT_MODIFIED
 *  on a 304, else the body; the answer's own ETag and Last-Modified go to `prev.next` for the cache. */
export async function fetchConditional(url: string, prev: Conditional | undefined, headers: Record<string, string> = {}, timeoutMs = 20000): Promise<string | NotModified> {
  const h: Record<string, string> = { 'User-Agent': USER_AGENT, ...headers };
  if (prev?.etag) h['If-None-Match'] = prev.etag;
  if (prev?.lastModified) h['If-Modified-Since'] = prev.lastModified;
  const res = await netFetch(url, { headers: h, timeoutMs });
  if (prev) prev.next = { etag: res.headers.get('etag') || undefined, lastModified: res.headers.get('last-modified') || undefined };
  if (res.status === 304) return NOT_MODIFIED;
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.text();
}

/** A HEAD request (or a GET with `method`), optionally without following redirects: status, validators,
 *  size, type and where a redirect points. For "did it change?" and "does it need a key?" checks. Only
 *  the headers are read: a GET answered with the whole file stops after them. */
export async function headInfo(url: string, o: { redirect?: 'follow' | 'manual'; method?: 'HEAD' | 'GET'; headers?: Record<string, string>; timeoutMs?: number } = {}) {
  const res = await netFetch(url, { method: o.method ?? 'HEAD', redirect: o.redirect ?? 'follow', headers: { 'User-Agent': USER_AGENT, ...(o.headers || {}) }, timeoutMs: o.timeoutMs ?? 20000, headersOnly: true });
  const hd = (n: string) => res.headers.get(n) || undefined;
  return { status: res.status, ok: res.ok, url: res.url || url, etag: hd('etag'), lastModified: hd('last-modified'), location: hd('location'), length: Number(hd('content-length')) || undefined, contentType: hd('content-type') };
}
