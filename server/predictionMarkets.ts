// Prediction markets for elections: Polymarket (Gamma API) and Kalshi (CFTC-regulated exchange),
// both public, no key. A contract's price is what traders pay for "this candidate wins": read
// it as the market-implied probability, not as a poll or a forecast by this terminal.
// Markets are matched to election profiles by place (country / US state / city), office,
// timing and candidate names; anything that does not match clearly is left out.
// Kept current by two jobs: 'market-lists' reads both platforms' open election and politics markets
// every 6 hours, page after page to the end (with a cap, said when reached; Kalshi's whole catalogue,
// then the markets of the events that match an election the terminal follows); 'prediction-markets'
// reads again, every 15 minutes, the prices of the markets matched to elections within 120 days, and
// records an 'odds' change when the favourite changes or a candidate moves by 10 points or more.
import crypto from 'node:crypto';
import { cached, fetchJson, heldCopy, nameProvider, requireRows, type CacheOpts, type Cached } from './cache.js';
import { getEntity, relsOfType, normName, listByType } from './graph.js';
import { getTagger } from './newsroom.js';
import type { Entity } from '../shared/types.js';
import { registerJob, onJobRun, runJobSoon, type JobContext } from './schedule.js';
import { kvGet, kvSet, recordChange, registerChangeKind } from './changes.js';
import { lateFound } from './augment.js';

nameProvider('pm', 'Prediction markets (Polymarket, Kalshi)');
registerChangeKind('odds', 'Election odds shifts (prediction markets)', '🎲');

export interface MarketOutcome { name: string; probability: number; volume?: number; }
export interface PredictionMarket {
  platform: 'polymarket' | 'kalshi'; id: string; title: string; subtitle?: string; url: string;
  closes?: string; volume?: number; liquidity?: number; outcomes: MarketOutcome[]; updatedAt?: string;
  /** What `volume` counts: US dollars traded (Polymarket) or contracts traded (Kalshi, each paying $1). */
  volumeUnit?: 'USD' | 'contracts';
}
export const PLATFORM: Record<PredictionMarket['platform'], { name: string; sourceId: string; note: string }> = {
  polymarket: { name: 'Polymarket', sourceId: 'polymarket', note: 'Crypto-settled prediction market; prices in US$ per $1 payout.' },
  kalshi: { name: 'Kalshi', sourceId: 'kalshi', note: 'CFTC-regulated US exchange; prices in cents per $1 payout.' },
};

const BROWSER = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' };
const f = (v: any) => (v == null || v === '' ? undefined : Number(v));
const jsonArr = (v: any): any[] => { if (Array.isArray(v)) return v; try { return JSON.parse(v); } catch { return []; } };
/** Mid-price when the spread is tight, else the last trade. */
const priceOf = (bid?: number, ask?: number, last?: number) => (bid != null && ask != null && bid > 0 && ask > 0 && ask - bid <= 0.1 ? (bid + ask) / 2 : last);

// ───────────────────────── Normalisation ─────────────────────────
export function normalizePolymarket(events: any[]): PredictionMarket[] {
  const out: PredictionMarket[] = [];
  for (const ev of events || []) {
    if (ev.closed || ev.archived) continue;
    const outcomes: MarketOutcome[] = [];
    for (const m of ev.markets || []) {
      if (m.closed || m.active === false) continue;
      const names = jsonArr(m.outcomes).map(String); const prices = jsonArr(m.outcomePrices).map(Number);
      if (names.length === 2 && /^yes$/i.test(names[0])) {
        const p = priceOf(f(m.bestBid), f(m.bestAsk), prices[0] ?? f(m.lastTradePrice));
        if (p != null && Number.isFinite(p)) outcomes.push({ name: String(m.groupItemTitle || m.question || ev.title).trim(), probability: p, volume: f(m.volumeNum ?? m.volume) });
      } else names.forEach((n, i) => { if (Number.isFinite(prices[i])) outcomes.push({ name: n, probability: prices[i], volume: f(m.volumeNum ?? m.volume) }); });
    }
    if (!outcomes.length) continue;
    out.push({ platform: 'polymarket', id: String(ev.id), title: String(ev.title || ''), url: `https://polymarket.com/event/${ev.slug}`, closes: ev.endDate, volume: f(ev.volume), volumeUnit: 'USD', liquidity: f(ev.liquidity), updatedAt: ev.updatedAt, outcomes: outcomes.sort((a, b) => b.probability - a.probability) });
  }
  return out;
}

export function normalizeKalshi(events: any[]): PredictionMarket[] {
  const out: PredictionMarket[] = [];
  for (const ev of events || []) {
    if (ev.category && !/election|politic/i.test(ev.category)) continue;
    const outcomes: MarketOutcome[] = []; let volume = 0; let closes: string | undefined;
    for (const m of ev.markets || []) {
      if (m.status && !/active|open|initialized/i.test(m.status)) continue;
      const cents = (k: string) => (m[`${k}_dollars`] != null ? Number(m[`${k}_dollars`]) : f(m[k]) != null ? f(m[k])! / 100 : undefined);
      const p = priceOf(cents('yes_bid'), cents('yes_ask'), cents('last_price'));
      if (p == null || !Number.isFinite(p)) continue;
      // Kalshi now reports volume as a fixed-point string of contracts (volume_fp); older responses had volume.
      const traded = f(m.volume_fp) ?? f(m.volume);
      outcomes.push({ name: String(m.yes_sub_title || m.subtitle || m.title || '').trim(), probability: p, volume: traded });
      volume += traded || 0;
      if (m.close_time && (!closes || m.close_time > closes)) closes = m.close_time;
    }
    if (!outcomes.length) continue;
    out.push({ platform: 'kalshi', id: String(ev.event_ticker), title: String(ev.title || ''), subtitle: ev.sub_title || undefined, url: `https://kalshi.com/markets/${String(ev.series_ticker || ev.event_ticker).toLowerCase()}`, closes, volume, volumeUnit: 'contracts', outcomes: outcomes.sort((a, b) => b.probability - a.probability) });
  }
  return out;
}

// ───────────────────────── Fetching ─────────────────────────
// Polymarket's Gamma API serves at most 100 events a page (a page asked for 200 has 100), so a page
// of 100 means more may follow; each tag's list is read to the end, up to a cap.
// Kalshi lists every open event: 18,755 on 1 December 2026, 94 pages of 200 (a larger page is refused,
// and `category=` is ignored). With their markets nested a page is 3.65 MB; without, about 150 KB. So
// its list is read in two steps (readKalshi): the catalogue, every open event without its markets,
// cursor after cursor to the last (at most 150 pages; `truncated` only when that cap stops it), keeping
// the election and politics events (9,135 that day); then the markets of only the events whose title
// and sub-title pass scoreMarket's text tests (election words, place, office, year) for an election the
// terminal follows, one event at a time as pricesById reads them, those read longest ago first, at most
// 200 a run (the rest on the next run, which comes sooner while some were never read).
// Kalshi refuses requests after 30–40 in a row from one address, so a catalogue read can stop part-way
// (a refusal, a timeout, a bad cursor): it keeps its cursor and continues from it when the job is tried
// again; until it is complete, matching uses the last complete catalogue together with what the part-read
// found, and no event is dropped because a part-read did not list it. Requests are paced by the host's
// limit in server/net.ts, which honours Retry-After.
export const PM_LIMIT = 100, PM_MAX_PAGES = 20, KALSHI_MAX_PAGES = 150, KALSHI_MARKETS_PER_RUN = 200;
const PM_TAGS = ['elections', 'world-elections', 'politics'];
const LIST_TTL = 6 * 3600;
const KALSHI_API = 'https://api.elections.kalshi.com/trade-api/v2';
/** What a Kalshi read found: the catalogue matched against, this run's catalogue step, and the markets. */
export interface KalshiRead {
  /** The catalogue used: when it was read to its end, its pages, the events read and those kept (elections and politics). */
  catalogue: { at?: string; pages: number; read: number; kept: number; truncated: boolean };
  /** This run: read to its end ('complete'), held one young enough ('not due'), or stopped part-way ('part', continued on the retry). */
  step: 'complete' | 'not due' | 'part';
  part?: { pages: number; read: number; kept: number; error: string; since: string };
  /** Events matched to a followed election, markets read this run, matched events never read, and why the market pass stopped. */
  matched: number; marketsRead: number; neverRead: number; marketsError?: string;
  /** The elections followed (not over yet) that the catalogue was matched against. */
  followed: number;
}
export interface MarketList { markets: PredictionMarket[]; truncated: boolean; pages: number; events: number; kalshi?: KalshiRead; }
type Get = (url: string) => Promise<any>;
const get: Get = (url) => fetchJson(url, BROWSER, 30000);
/** Every open Polymarket event under the election and politics tags, page after page until a page has
 *  fewer than 100, at most 20 pages a tag (`truncated` when a tag reached it). */
export async function readPolymarket(fetchPage: Get = get): Promise<MarketList> {
  // Each page is reduced to its markets as it arrives: a page of 100 events is about 13 MB of JSON.
  const markets: PredictionMarket[] = []; const seen = new Set<string>(); let truncated = false, pages = 0;
  for (const tag of PM_TAGS) {
    for (let i = 0; ; i++) {
      if (i >= PM_MAX_PAGES) { truncated = true; break; }
      const page = await fetchPage(`https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=${tag}&limit=${PM_LIMIT}&offset=${i * PM_LIMIT}&order=volume&ascending=false`);
      pages++;
      if (!Array.isArray(page) || !page.length) break;
      const fresh = page.filter((e: any) => !seen.has(String(e.id)) && seen.add(String(e.id)));
      markets.push(...normalizePolymarket(fresh));
      if (page.length < PM_LIMIT) break;
    }
  }
  return { markets: requireRows(markets, 1, 'Polymarket election markets'), truncated, pages, events: seen.size };
}

/** One event of Kalshi's catalogue, as kept (no markets, none of its other fields). */
export interface CatalogueEvent { t: string; s?: string; title: string; sub?: string; cat: string; }
interface Catalogue { at: string; pages: number; read: number; truncated: boolean; events: CatalogueEvent[]; }
interface PartRead { cursor: string; pages: number; read: number; events: CatalogueEvent[]; since: string; error: string; }
/** The last complete catalogue (cache), a part-read to continue (kv), and when each matched event's markets were read (kv). */
const CATALOGUE_KEY = 'pm:kalshi:catalogue:v1', PART_KV = 'pm:kalshi:catalogue-part', READS_KV = 'pm:kalshi:reads', FOLLOWED_KV = 'pm:kalshi:followed';
/** The list pages read: built by the market-lists job. The previous version's list (every election and
 *  politics market of 40 pages) stands in until the first build after the upgrade, labelled older. */
export const KALSHI_LIST_KEY = 'pm:kalshi:lists:v3', KALSHI_OLD_KEY = 'pm:kalshi:lists:v2';
const KEEP_CATEGORY = /election|politic/i;
const brief = (e: any): CatalogueEvent => ({ t: String(e.event_ticker), ...(e.series_ticker ? { s: String(e.series_ticker) } : {}), title: String(e.title || ''), ...(e.sub_title ? { sub: String(e.sub_title) } : {}), cat: String(e.category || '') });
/** An error in words: a status line keeps its status and host, not the body that came with it. */
const errText = (e: unknown) => String((e as any)?.message || e).replace(/^(\d{3}) from ([^\s:]+): .*$/s, (_m, st: string, host: string) => `${st} from ${host}${st === '429' ? ' (too many requests)' : ''}`).slice(0, 160);
const utc = (iso?: string) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'never');

/** The catalogue step: the held complete catalogue when it is younger than `maxAgeMs` and no part-read is
 *  waiting; else read on (from a part-read's cursor, or from the first page) to the last cursor or the cap. */
async function readCatalogue(fetchPage: Get, o: { cap: number; maxAgeMs: number; now: number }): Promise<{ held?: Catalogue; step: KalshiRead['step']; part?: PartRead }> {
  const held = (await heldCopy<Catalogue>(CATALOGUE_KEY))?.data;
  const part = kvGet<PartRead | null>(PART_KV, null);
  if (held && !part && o.now - Date.parse(held.at) < o.maxAgeMs) return { held, step: 'not due' };
  let cursor = part?.cursor || '', pages = part?.pages || 0, read = part?.read || 0, truncated = false;
  const kept = new Map((part?.events || []).map((e) => [e.t, e]));
  const since = part?.since ?? new Date(o.now).toISOString();
  try {
    do {
      if (pages >= o.cap) { truncated = true; break; }
      const j = await fetchPage(`${KALSHI_API}/events?status=open&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!Array.isArray(j?.events)) throw new Error('Kalshi answered without a list of events');
      pages++; read += j.events.length;
      for (const e of j.events) if (e?.event_ticker && KEEP_CATEGORY.test(String(e.category || ''))) kept.set(String(e.event_ticker), brief(e));
      cursor = typeof j.cursor === 'string' ? j.cursor : '';
    } while (cursor);
  } catch (e) {
    const error = errText(e);
    // A cursor Kalshi no longer takes (a refusal other than "too many requests"): the retry starts again from the first page.
    const badCursor = !!cursor && /^4\d\d from/.test(error) && !/^429 /.test(error);
    const p: PartRead = { cursor: badCursor ? '' : cursor, pages: badCursor ? 0 : pages, read: badCursor ? 0 : read, events: [...kept.values()], since, error: badCursor ? `${error} (the cursor was refused: read again from the first page)` : error };
    kvSet(PART_KV, p);
    return { held, step: 'part', part: p };
  }
  if (!kept.size) { // read to its end with no election or politics event: not a catalogue
    const p: PartRead = { cursor: '', pages: 0, read: 0, events: [], since, error: `${pages} page${pages === 1 ? '' : 's'} with no election or politics event (an empty answer)` };
    kvSet(PART_KV, p);
    return { held, step: 'part', part: p };
  }
  const events = [...kept.values()];
  // A read stopped by the cap is not the whole list: it drops none of the events the last complete one had.
  if (truncated && held) for (const e of held.events) if (!kept.has(e.t)) events.push(e);
  const cat: Catalogue = { at: new Date().toISOString(), pages, read, truncated, events };
  await cached(CATALOGUE_KEY, 365 * 86400, async () => cat, { maxAgeSec: 0, grace: 0 });
  kvSet(PART_KV, null);
  return { held: cat, step: 'complete' };
}

/** The elections the terminal follows (not over yet), as scoreMarket reads them. */
export function followedElections(day = new Date().toISOString().slice(0, 10)) {
  return listByType('event').filter((e) => e.attrs?.category === 'election' && String(e.attrs?.endDate || e.attrs?.date || '') >= day)
    .map((e) => ({ id: e.id, input: electionMatchInput(e) })).filter((x) => !!x.input.place && !!x.input.date);
}
const followedSig = (f: ReturnType<typeof followedElections>) => crypto.createHash('sha1').update(JSON.stringify(f.map((x) => [x.id, x.input.place?.id, x.input.officeText, x.input.date, x.input.endDate]))).digest('hex');
/** Let other work run (a page, another job) between parts of a long loop. */
const nextTurn = () => new Promise<void>((r) => { setImmediate(r); });
/** The catalogue events whose title and sub-title pass scoreMarket's text tests for one of these
 *  elections. The catalogue holds thousands of events (9,040 live), 0.3–1.2 s of matching: it pauses
 *  (`pause`) after every 250, so the server keeps answering meanwhile. */
export async function kalshiMatches(events: CatalogueEvent[], inputs: ReturnType<typeof electionMatchInput>[], pause: () => Promise<void> = nextTurn) {
  const out: string[] = []; let n = 0;
  for (const ev of events) {
    if (++n % 250 === 0) await pause();
    if (!ELECTION_WORDS.test(`${ev.title} ${ev.sub || ''}`)) continue; // with no outcomes yet, scoreMarket needs election words
    const m: PredictionMarket = { platform: 'kalshi', id: ev.t, title: ev.title, subtitle: ev.sub, url: '', outcomes: [] };
    if (inputs.some((i) => scoreMarket(m, i) !== undefined)) out.push(ev.t);
  }
  return out;
}
/** The markets of the matched events, read by event, never-read first and then those read longest ago,
 *  at most `max` this run; the others keep the markets read before. An event Kalshi no longer has (404)
 *  is dropped; any other failure stops the pass (the job is tried again soon). */
async function readMatchedMarkets(matched: string[], held: PredictionMarket[], fetchPage: Get, max: number, unknown?: (id: string) => boolean) {
  const reads = kvGet<Record<string, string> | null>(READS_KV, null) || {};
  const want = new Set(matched);
  // `unknown`: no complete catalogue yet (the first reads after the upgrade): a market of the list held whose
  // event the part-read has not reached stays as it was, never dropped because a part-read did not list it.
  const markets = new Map(held.filter((m) => m.platform === 'kalshi' && (want.has(m.id) || !!unknown?.(m.id))).map((m) => [m.id, m]));
  const order = [...matched].sort((a, b) => (reads[a] || '').localeCompare(reads[b] || ''));
  let readCount = 0, error: string | undefined;
  for (const t of order.slice(0, max)) {
    try {
      const j = await fetchPage(`${KALSHI_API}/events/${encodeURIComponent(t)}?with_nested_markets=true`);
      const m = j?.event ? normalizeKalshi([{ ...j.event, markets: j.event.markets || j.markets || [] }])[0] : undefined;
      const at = new Date().toISOString();
      if (m) markets.set(t, { ...m, updatedAt: at }); else markets.delete(t);
      reads[t] = at; readCount++;
    } catch (e) {
      const msg = errText(e);
      if (/^404 from/.test(msg)) { markets.delete(t); reads[t] = new Date().toISOString(); readCount++; continue; } // closed since the catalogue listed it
      error = msg; break;
    }
  }
  const kept: Record<string, string> = {}; for (const t of matched) if (reads[t]) kept[t] = reads[t];
  kvSet(READS_KV, kept);
  return { markets: [...markets.values()], readCount, neverRead: matched.filter((t) => !kept[t]).length, error };
}
/** Kalshi's election markets: the catalogue (read to its end when due, else the one held), the events
 *  matched to the elections the terminal follows, and their markets (see above). Throws only when there
 *  is no catalogue at all to match against. */
export async function readKalshi(fetchPage: Get = get, o: { cap?: number; perRun?: number; maxAgeSec?: number; now?: number } = {}): Promise<MarketList> {
  const now = o.now ?? Date.now();
  const c = await readCatalogue(fetchPage, { cap: o.cap ?? KALSHI_MAX_PAGES, maxAgeMs: (o.maxAgeSec ?? LIST_TTL - 600) * 1000, now });
  // Matching: the last complete catalogue, with what a part-read has found since (never fewer events).
  const events = new Map((c.held?.events || []).map((e) => [e.t, e]));
  for (const e of c.part?.events || []) events.set(e.t, e);
  if (!events.size) throw new Error(`Kalshi’s catalogue could not be read (${c.part?.error || 'no answer'}); it is continued on the retry`);
  const followed = followedElections();
  const matched = await kalshiMatches([...events.values()], followed.map((f) => f.input));
  kvSet(FOLLOWED_KV, followedSig(followed));
  const before = (await heldCopy<MarketList>(KALSHI_LIST_KEY))?.data ?? (await heldCopy<MarketList>(KALSHI_OLD_KEY))?.data;
  const r = await readMatchedMarkets(matched, before?.markets || [], fetchPage, o.perRun ?? KALSHI_MARKETS_PER_RUN, c.held ? undefined : (id) => !events.has(id));
  const cat = c.held;
  return {
    markets: r.markets, truncated: !!cat?.truncated, pages: cat?.pages ?? c.part?.pages ?? 0, events: cat?.read ?? c.part?.read ?? 0,
    kalshi: { catalogue: { at: cat?.at, pages: cat?.pages ?? 0, read: cat?.read ?? 0, kept: cat?.events.length ?? 0, truncated: !!cat?.truncated }, step: c.step,
      ...(c.part ? { part: { pages: c.part.pages, read: c.part.read, kept: c.part.events.length, error: c.part.error, since: c.part.since } } : {}),
      matched: matched.length, marketsRead: r.readCount, neverRead: r.neverRead, ...(r.error ? { marketsError: r.error } : {}), followed: followed.length },
  };
}
/** The market-lists job's Kalshi step: read, then keep the list for pages and the odds job. */
async function refreshKalshi(ctx: JobContext) {
  const list = await readKalshi(get, { maxAgeSec: ctx.maxAgeSec });
  await cached(KALSHI_LIST_KEY, 365 * 86400, async () => list, { maxAgeSec: 0, grace: 0 });
  return list;
}
/** In words, for the job's detail: the catalogue used, and the markets read. */
export function kalshiDetail(k: KalshiRead) {
  const c = k.catalogue, n = (x: number) => x.toLocaleString('en-US');
  const counts = `${n(c.kept)} election and politics events of ${n(c.read)} open, ${c.pages} page${c.pages === 1 ? '' : 's'}`;
  const cat = k.step === 'complete' ? (c.truncated ? `catalogue cut at its cap of ${c.pages} pages after ${n(c.read)} events (${n(c.kept)} election and politics events, with those the last complete read had)` : `catalogue read to its end (${counts})`)
    : k.step === 'not due' ? `catalogue of ${utc(c.at)} (${counts})`
    : `catalogue read part-way (${k.part!.pages} page${k.part!.pages === 1 ? '' : 's'}, ${n(k.part!.read)} events since ${utc(k.part!.since)}; stopped: ${k.part!.error}), continued from there on the retry; matched meanwhile against ${c.at ? `the catalogue of ${utc(c.at)} (${counts})` : 'no complete catalogue yet'} and the ${n(k.part!.kept)} events read so far`;
  const rest = k.matched - k.marketsRead;
  // Nothing matched: say why (no election followed, or none of them on Kalshi), not "0 of 0".
  if (!k.matched) return `Kalshi: ${cat}; ${!k.followed ? 'no election followed yet' : k.followed === 1 ? 'the election followed has no Kalshi event' : `none of the ${n(k.followed)} elections followed has a Kalshi event`}`;
  return `Kalshi: ${cat}; markets read for ${n(k.marketsRead)} of ${n(k.matched)} matched${rest > 0 ? (k.marketsError ? ` (stopped: ${k.marketsError}; the rest on the retry)` : '; the rest next run') : ''}`;
}
/** Kalshi's list as the market-lists job last built it (pages never read Kalshi's catalogue themselves);
 *  before the first build after the upgrade, the list the previous version kept, labelled older. */
async function kalshiHeld(): Promise<Cached<MarketList>> {
  const v3 = await heldCopy<MarketList>(KALSHI_LIST_KEY);
  if (v3) { const at = v3.data.kalshi?.catalogue.at ?? v3.fetchedAt; return { ...v3, stale: Date.now() - Date.parse(at) > (LIST_TTL + 3600) * 1000 }; }
  const v2 = await heldCopy<MarketList>(KALSHI_OLD_KEY);
  if (v2) return { ...v2, stale: true };
  throw new Error('not read yet: the market-lists job reads Kalshi’s list');
}
async function polymarket(opts: CacheOpts = {}, ttl = LIST_TTL) { return cached('pm:polymarket:lists:v2', ttl, () => readPolymarket(), opts); }

/** Prices read again by id for the markets that matter now (elections within 120 days). */
export async function pricesById(list: { platform: PredictionMarket['platform']; id: string }[], fetchPage: Get = get) {
  const out: PredictionMarket[] = [];
  const poly = list.filter((m) => m.platform === 'polymarket').map((m) => m.id), kal = list.filter((m) => m.platform === 'kalshi').map((m) => m.id);
  for (let i = 0; i < poly.length; i += 20) {
    const page = await fetchPage(`https://gamma-api.polymarket.com/events?${poly.slice(i, i + 20).map((id) => `id=${encodeURIComponent(id)}`).join('&')}`);
    out.push(...normalizePolymarket(Array.isArray(page) ? page : []));
  }
  for (const t of kal) {
    const j = await fetchPage(`https://api.elections.kalshi.com/trade-api/v2/events/${encodeURIComponent(t)}?with_nested_markets=true`);
    if (j?.event) out.push(...normalizeKalshi([{ ...j.event, markets: j.event.markets || j.markets || [] }]));
  }
  return out;
}
/** The latest prices of watched markets (by platform and id), and when they were read. */
const fresh = new Map<string, PredictionMarket>(); let pricesAt: string | undefined;
const mkey = (m: { platform: string; id: string }) => `${m.platform}:${m.id}`;

export type MarketStatus = Record<string, { ok: boolean; count?: number; fetchedAt?: string; stale?: boolean; error?: string; truncated?: boolean; pages?: number; pricesAt?: string; watched?: number }>;
/** Both lists as last read, with the watched markets' newer prices. `opts`/`ttl` from the jobs; a page
 *  takes what is held (served at once while a refresh runs). */
export async function allMarkets(opts: CacheOpts = {}, ttl = LIST_TTL) {
  const [p, k] = await Promise.allSettled([polymarket(opts, ttl), kalshiHeld()]);
  const markets: PredictionMarket[] = []; const status: MarketStatus = {};
  for (const [name, r] of [['polymarket', p], ['kalshi', k]] as const) {
    if (r.status === 'fulfilled') {
      const list = r.value.data.markets.map((m) => fresh.get(mkey(m)) || m);
      markets.push(...list);
      const watched = list.filter((m) => fresh.has(mkey(m))).length;
      status[name] = { ok: true, count: list.length, fetchedAt: r.value.fetchedAt, stale: r.value.stale, truncated: r.value.data.truncated, pages: r.value.data.pages, ...(watched ? { pricesAt, watched } : {}) };
    } else status[name] = { ok: false, error: String(r.reason?.message || r.reason).slice(0, 160) };
  }
  return { markets, status };
}

// ───────────────────────── Matching markets to elections ─────────────────────────
const OFFICE: [string, RegExp][] = [
  ['president', /\bpresiden(t|cy|tial)\b/i],
  ['legislature', /\b(parliament(ary)?|general election|legislative|lower house|house of (representatives|commons)|\bhouse\b|assembly|bundestag|diet|duma|knesset|congress|midterms?|seats|majority|prime minister|premier|chancellor)\b/i],
  ['senate', /\bsenate\b/i],
  ['governor', /\b(governor|gubernatorial)\b/i],
  ['mayor', /\b(mayor(al)?|municipal)\b/i],
];
export const officeClasses = (text: string) => new Set(OFFICE.filter(([, re]) => re.test(text)).map(([k]) => k));
const ELECTION_WORDS = /\b(elect(ion|ed)?|win(ner|s)?|vote|race|nominee|primary|runoff|seats|majority|control|next (president|prime minister|chancellor|governor|mayor)|become)\b/i;
const surname = (n?: string) => (n ? normName(n.replace(/\s*\(.*\)$/, '')).split(' ').filter((w) => w.length > 2).at(-1) : undefined);

export interface Contender { name?: string; party?: string; personId?: string; }
const tagMemo = new Map<string, { text: string; tags: string[] }>();
function tagsFor(key: string, text: string) {
  const hit = tagMemo.get(key);
  if (hit && hit.text === text) return hit.tags;
  const tags = getTagger().tag(text).map((t) => t.id);
  if (tagMemo.size > 20000) tagMemo.clear();
  tagMemo.set(key, { text, tags });
  return tags;
}
export const clearMarketTags = () => tagMemo.clear();
/** Score one market against one election; undefined = not about this election. */
export function scoreMarket(m: PredictionMarket, e: { place?: Entity; officeText: string; date: string; endDate?: string; contenders: Contender[] }) {
  const text = `${m.title} ${m.subtitle || ''}`;
  if (!ELECTION_WORDS.test(text) && !m.outcomes.some((o) => e.contenders.some((c) => surname(c.name) && normName(o.name).includes(surname(c.name)!)))) return undefined;
  const place = e.place; if (!place) return undefined;
  const tags = tagsFor(m.platform + m.id, text);
  let placeOk = false;
  if (place.type === 'city') placeOk = new RegExp(`\\b${place.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/,.*$/, '')}\\b`, 'i').test(text);
  else placeOk = tags.includes(place.id);
  // US-wide contests ("Which party wins the House?") rarely name the country.
  if (!placeOk && place.id === 'country:USA' && /\b(house|senate|congress|midterms?|electoral college)\b/i.test(text) && !tags.some((t) => t.startsWith('state:') || (t.startsWith('country:') && t !== 'country:USA'))) placeOk = true;
  if (!placeOk) return undefined;
  // A national election should not pick up a state race in the same country, and vice versa.
  if (place.type === 'country' && tags.some((t) => t.startsWith('state:')) && place.id === 'country:USA') return undefined;
  const mo = officeClasses(text), eo = officeClasses(e.officeText);
  if (mo.size && eo.size && ![...mo].some((k) => eo.has(k))) return undefined;
  const end = e.endDate || e.date;
  const year = end.slice(0, 4);
  const closesOk = !m.closes || (m.closes.slice(0, 10) >= new Date(Date.parse(end) - 15 * 86400_000).toISOString().slice(0, 10) && m.closes.slice(0, 10) <= new Date(Date.parse(end) + 200 * 86400_000).toISOString().slice(0, 10));
  const yearInTitle = new RegExp(`\\b${year}\\b`).test(text);
  const otherYear = /\b(20\d\d)\b/.exec(text)?.[1];
  if (otherYear && otherYear !== year) return undefined;
  if (!closesOk && !yearInTitle) return undefined;
  const nameHits = m.outcomes.filter((o) => contenderFor(o.name, e.contenders) >= 0).length;
  return 2 + (mo.size && eo.size ? 2 : 0) + (yearInTitle ? 1 : 0) + Math.min(3, nameHits);
}

/** Which contender an outcome refers to (by surname, or by party for party-level markets). */
export function contenderFor(outcome: string, contenders: Contender[]) {
  const o = normName(outcome);
  // "Democratic" ↔ "Democratic Party", "Republicans" ↔ "Republican Party".
  const core = (p: string) => normName(p).replace(/\b(the|party|of)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const oc = core(outcome).replace(/s$/, '');
  return contenders.findIndex((c) => (surname(c.name) && new RegExp(`\\b${surname(c.name)}\\b`).test(o)) || (!!c.party && oc.length >= 3 && (core(c.party) === oc || core(c.party).startsWith(oc) || oc.startsWith(core(c.party)))));
}

export function electionMatchInput(e: Entity) {
  const place = relsOfType(e.id, 'affects', 'out').map((r) => getEntity(r.to)).filter(Boolean)
    .sort((a, b) => ({ city: 0, state: 1, country: 2 } as any)[a!.type] - ({ city: 0, state: 1, country: 2 } as any)[b!.type])[0];
  return {
    place: place || undefined, officeText: `${e.attrs?.office || ''} ${e.name} ${e.attrs?.election?.title || ''}`, date: String(e.attrs?.date || ''), endDate: e.attrs?.endDate,
    contenders: (e.attrs?.election?.contenders || []) as Contender[],
  };
}

/** Markets for one election, with a per-candidate summary across platforms. */
export function marketsForElection(e: Entity, markets: PredictionMarket[]) {
  const input = electionMatchInput(e);
  if (!input.date) return { markets: [], candidates: [] };
  const matched = markets.map((m) => ({ m, score: scoreMarket(m, input) })).filter((x) => x.score != null).sort((a, b) => b.score! - a.score! || (b.m.volume || 0) - (a.m.volume || 0)).slice(0, 8);
  // Per-candidate: each platform's best-matching market price; combined = volume-weighted mean.
  const per = new Map<string, { name: string; personId?: string; party?: string; prices: { platform: string; probability: number; volume?: number; url: string; market: string; outcome: string }[] }>();
  for (const { m } of matched) {
    const seenPlatform = new Set<string>();
    for (const o of m.outcomes) {
      const i = contenderFor(o.name, input.contenders);
      const key = i >= 0 ? `c${i}` : `o:${normName(o.name)}`;
      const c = i >= 0 ? input.contenders[i] : undefined;
      const row = per.get(key) || per.set(key, { name: c?.name || c?.party || o.name, personId: c?.personId, party: c?.party, prices: [] }).get(key)!;
      if (row.prices.some((p) => p.platform === m.platform) || seenPlatform.has(`${m.platform}|${key}`)) continue;
      seenPlatform.add(`${m.platform}|${key}`);
      row.prices.push({ platform: m.platform, probability: o.probability, volume: o.volume ?? m.volume, url: m.url, market: m.title, outcome: o.name });
    }
  }
  const candidates = [...per.values()].map((r) => {
    // Weights: dollars traded on Polymarket, contracts traded on Kalshi (each contract pays $1, so a contract
    // counts as $1 of notional). Without volume a price still counts, at the smallest weight.
    const w = r.prices.map((p) => Math.max(1, p.volume || 1));
    const combined = r.prices.reduce((s, p, i) => s + p.probability * w[i], 0) / w.reduce((a, b) => a + b, 0);
    return { ...r, combined, platforms: r.prices.length };
  }).filter((r) => r.combined >= 0.005).sort((a, b) => b.combined - a.combined).slice(0, 12);
  // Thin: under 25,000 traded (dollars on Polymarket; contracts on Kalshi, $1 of notional each).
  return { markets: matched.map(({ m, score }) => ({ ...m, score, thin: (m.volume || 0) < 25_000 })), candidates };
}

// ───────────────────────── Odds changes ─────────────────────────
// Per election, the odds last announced (or first seen) are kept: a new favourite leading by at least
// 2 points, or a candidate 10 points or more away from that state, is recorded once and becomes the
// new reference. The first sight of an election is a silent baseline.
const ODDS_KV = 'odds:state';
const WINDOW_DAYS = 120;
export interface OddsState {
  fav: string; favName: string; probs: Record<string, number>; names: Record<string, string>; at: string;
  /** The platforms the reference was read from. The combined price is weighted across platforms, so odds
   *  read from another set (a Kalshi market matched later, or one gone) are never compared with it. */
  platforms?: string[];
  /** Per candidate, the market outcomes its price is made of ('platform|market|outcome'). A contender's price
   *  made of other outcomes than the reference's (a party's outcome matched to its leader once the elections
   *  were read again) is not compared with it. */
  basis?: Record<string, string[]>;
}
type Cand = { name: string; combined: number; personId?: string; prices: { platform: string; url: string; market: string; outcome?: string }[] };
const outcomesOf = (c: Cand) => c.prices.map((p) => `${p.platform}|${p.market}|${p.outcome ?? c.name}`).sort();
const pct = (p: number) => `${Math.round(p * 100)}%`;
const slug = (s: string) => normName(s).replace(/\s+/g, '-').slice(0, 40);
export function oddsChange(e: Entity, cands: Cand[], prev: OddsState | undefined, at: string): { change?: import('./changes.js').Change; next: OddsState } {
  const readFrom = [...new Set(cands.flatMap((c) => c.prices.map((p) => p.platform)))].sort();
  const now: OddsState = { fav: cands[0] ? normName(cands[0].name) : '', favName: cands[0]?.name || '', probs: Object.fromEntries(cands.map((c) => [normName(c.name), c.combined])), names: Object.fromEntries(cands.map((c) => [normName(c.name), c.name])), at, platforms: readFrom, basis: Object.fromEntries(cands.map((c) => [normName(c.name), outcomesOf(c)])) };
  if (!prev || !cands.length) return { next: prev && !cands.length ? prev : now };
  // Read from another set of platforms than the reference (or one kept before platforms were recorded):
  // a shift of the weighted price is no move. The reference is read again from these, silently.
  if ((prev.platforms ?? []).join() !== readFrom.join()) return { next: now };
  // The same goes for the outcomes a price is made of. Once the elections are read again, a party's
  // outcome can be matched to its leader: the leader's price then takes in the party's, or the party's
  // outcome reappears under the leader's name, with no trade at all (live, 8 Dec 2026: "Urmas Reinsalu
  // moved from 35% to 22%", "Roosevelt Skerrit now the favourite … ahead of Dominica Labour Party at 0%").
  // Only candidates made of the same outcomes as in the reference are compared. When the favourite's
  // outcomes changed or count under another name, or the leader is made of other outcomes than in the
  // reference (or is new to it), the reference is read again silently (so the new leader is not announced a
  // round later either), as it is when it was kept before the outcomes were recorded.
  if (!prev.basis) return { next: now };
  const same = (k: string) => !!prev.basis![k] && !!now.basis![k] && prev.basis![k].join() === now.basis![k].join();
  const renamed = (k: string) => (prev.basis![k] || []).some((o) => Object.entries(now.basis!).some(([n, list]) => n !== k && list.includes(o)));
  if ((now.basis![prev.fav] && !same(prev.fav)) || renamed(prev.fav)) return { next: now };
  const lead = cands[0]; const k = normName(lead.name);
  if (k !== prev.fav && !same(k)) return { next: now };
  const oldNow = now.probs[prev.fav] ?? 0;
  const favChanged = k !== prev.fav && lead.combined - oldNow >= 0.02;
  const moves = cands.map((c) => ({ c, from: prev.probs[normName(c.name)] })).filter((x) => x.from != null && same(normName(x.c.name)) && Math.abs(x.c.combined - x.from) >= 0.10).sort((a, b) => Math.abs(b.c.combined - b.from!) - Math.abs(a.c.combined - a.from!));
  if (!favChanged && !moves.length) {
    // Nothing to announce: the reference stays; candidates seen for the first time, or made of other
    // outcomes now, are taken as they are.
    const add = cands.filter((c) => prev.probs[normName(c.name)] == null || !same(normName(c.name)));
    return { next: add.length ? { ...prev, probs: { ...prev.probs, ...Object.fromEntries(add.map((c) => [normName(c.name), c.combined])) }, names: { ...prev.names, ...Object.fromEntries(add.map((c) => [normName(c.name), c.name])) }, basis: { ...prev.basis, ...Object.fromEntries(add.map((c) => [normName(c.name), outcomesOf(c)])) } } : prev };
  }
  const place = relsOfType(e.id, 'affects', 'out').map((r) => r.to)[0];
  const main = (favChanged ? lead : moves[0].c).prices[0];
  const platforms = [...new Set(cands.flatMap((c) => c.prices.map((p) => p.platform)))].map((p) => PLATFORM[p as PredictionMarket['platform']]?.name || p).join(' and ');
  const others = moves.filter((m) => !favChanged || m.c !== lead).slice(0, 3).map((m) => `${m.c.name} ${pct(m.from!)} → ${pct(m.c.combined)}`);
  const who = favChanged ? lead : moves[0].c; const day = at.slice(0, 10);
  const title = favChanged
    ? `${e.name}: ${lead.name} now the prediction-market favourite (${pct(lead.combined)}, ahead of ${prev.names[prev.fav] || prev.favName} at ${pct(oldNow)})`
    : `${e.name}: ${who.name} moved from ${pct(moves[0].from!)} to ${pct(who.combined)} on prediction markets`;
  const change = {
    key: `odds:${e.id}:${favChanged ? 'fav' : 'move'}:${slug(who.name)}:${day}`, kind: 'odds', grp: `odds:${e.id}`, magnitude: Math.round(Math.abs(who.combined - (favChanged ? (prev.probs[k] ?? 0) : moves[0].from!)) * 100),
    entityIds: [e.id, ...(place ? [place] : []), ...(who.personId ? [who.personId] : [])], title,
    detail: `Traders’ prices on ${platforms}, volume-weighted across platforms, read ${at.slice(0, 16).replace('T', ' ')} UTC; compared with ${prev.at.slice(0, 16).replace('T', ' ')} UTC.${others.length ? ` Also: ${others.join('; ')}.` : ''} Prices are bets, not polls or forecasts.`,
    url: main?.url, sourceId: (main?.platform as string) || 'polymarket', quality: 'live' as const, importance: 5, at,
  };
  return { change, next: now };
}

/** Elections within 120 days (not over yet). */
export function electionsAhead(day = new Date().toISOString().slice(0, 10)) {
  const until = new Date(Date.parse(`${day}T00:00:00Z`) + WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  return listByType('event').filter((e) => e.attrs?.category === 'election' && String(e.attrs?.endDate || e.attrs?.date || '') >= day && String(e.attrs?.date || '') <= until);
}
/** The 15-minute run: read again the prices of markets matched to elections within 120 days, then
 *  compare each election's odds with its reference. */
export async function refreshOdds(ctx?: JobContext, read: Get = get) {
  const lists = await allMarkets({}, 7 * 86400); // the lists as held: the market-lists job refreshes them
  const ahead = electionsAhead();
  const watched = new Map<string, { platform: PredictionMarket['platform']; id: string }>();
  for (const e of ahead) for (const m of marketsForElection(e, lists.markets).markets) watched.set(mkey(m), { platform: m.platform, id: m.id });
  let problem: string | undefined; const at = new Date().toISOString();
  if (watched.size) {
    try { const got = await pricesById([...watched.values()], read); for (const m of got) fresh.set(mkey(m), { ...m, updatedAt: at }); pricesAt = at; }
    catch (e: any) { problem = `prices not read: ${String(e?.message || e).slice(0, 120)}`; }
  }
  for (const k of [...fresh.keys()]) if (!watched.has(k)) fresh.delete(k);
  const markets = lists.markets.map((m) => fresh.get(mkey(m)) || m);
  const state = kvGet<Record<string, OddsState>>(ODDS_KV, {});
  let recorded = 0; const next: Record<string, OddsState> = {};
  for (const e of ahead) {
    const r = marketsForElection(e, markets);
    if (!r.candidates.length) { if (state[e.id]) next[e.id] = state[e.id]; continue; }
    if (problem && !pricesAt) { if (state[e.id]) next[e.id] = state[e.id]; continue; } // never compare against prices not read
    const o = oddsChange(e, r.candidates as Cand[], state[e.id], pricesAt || at);
    next[e.id] = o.next;
    if (o.change && recordChange(lateFound(ctx, o.change, 'the markets’ prices'))) recorded++;
  }
  // An election not loaded (yet) keeps its reference: after a start the elections can come later than the
  // first odds runs (when Wikipedia asks the terminal to wait). One loaded and over is dropped.
  for (const [id, s] of Object.entries(state)) if (!(id in next) && !getEntity(id)) next[id] = s;
  kvSet(ODDS_KV, next);
  const listNote = Object.entries(lists.status).map(([k, s]) => `${PLATFORM[k as PredictionMarket['platform']].name} ${s.ok ? `${s.count} markets${s.truncated ? ' (list cut at its page cap)' : ''}${s.stale ? ' (older list)' : ''}` : `not compared (${s.error})`}`).join(', ');
  return { detail: `${ahead.length} elections within ${WINDOW_DAYS} days, ${watched.size} matched markets${pricesAt === at ? ' re-read' : ''}; ${listNote}${recorded ? `; ${recorded} odds change${recorded === 1 ? '' : 's'} recorded` : ''}${problem ? `; ${problem}` : ''}`,
    fresh: !problem, fetchedAt: watched.size ? pricesAt : Object.values(lists.status).map((s) => s.fetchedAt).filter((x): x is string => !!x).sort()[0], recorded, changed: recorded > 0, counts: { elections: ahead.length, watched: watched.size } };
}

let listening = false;
/** The market-lists job ended a run since this start (whatever it found). Until then the odds job waits
 *  for it: its first comparison has Kalshi's list of this start, or knows that none could be built. */
let listsRan = false;
export function startPredictionMarkets() {
  registerJob({
    id: 'market-lists', label: 'Prediction-market lists (Polymarket, Kalshi)', group: 'politics', everyMs: 6 * 3600_000, firstDelayMs: 90_000, sourceIds: ['polymarket', 'kalshi'],
    rhythm: 'markets open and close any day: every open election and politics market, read every 6 hours; Kalshi’s whole catalogue, then the markets of events matched to followed elections',
    run: async (ctx) => {
      // Kalshi first: its catalogue and the matched events' markets, kept for pages and the odds job.
      let k: MarketList | undefined, kErr: string | undefined;
      try { k = await refreshKalshi(ctx); } catch (e) { kErr = errText(e); }
      const r = await allMarkets({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
      const p = r.status.polymarket, kx = k?.kalshi;
      const poly = p.ok ? `Polymarket: ${p.count} markets from ${p.pages} page${p.pages === 1 ? '' : 's'}${p.truncated ? `, cut at the cap of ${PM_MAX_PAGES} pages a tag` : ''}${p.stale ? ` (on its copy of ${utc(p.fetchedAt)})` : ''}` : `Polymarket unavailable (${p.error})`;
      const kal = kx ? kalshiDetail(kx) : `Kalshi unavailable (${kErr})${r.status.kalshi?.ok ? `; its list of ${utc(r.status.kalshi.fetchedAt)} stays in use` : ''}`;
      const fresh = p.ok && !p.stale && !!kx && kx.step !== 'part' && !kx.marketsError;
      // While matched events were never read, the next run comes sooner (they are read 200 at a time).
      const backlog = !!kx && fresh && kx.neverRead > 0;
      const fetched = [p.ok ? p.fetchedAt : undefined, kx?.catalogue.at].filter((x): x is string => !!x).sort();
      return { detail: `${poly}; ${kal}`, fresh, fetchedAt: fetched[0], ...(backlog ? { nextInMs: 10 * 60_000 } : {}),
        counts: { polymarket: p.count || 0, kalshi: r.status.kalshi?.count || 0, ...(kx ? { kalshiCatalogue: kx.catalogue.kept, kalshiMatched: kx.matched, kalshiMarketsRead: kx.marketsRead } : {}) } };
    },
  });
  // A live-data run that changes the elections followed: match Kalshi's catalogue again soon (the
  // catalogue held is used; only the markets of newly matched events are read).
  if (!listening) {
    listening = true;
    onJobRun((st) => {
      if (st.id === 'market-lists') listsRan = true;
      if (st.id === 'live-data' && st.lastOutcome !== 'failed' && followedSig(followedElections()) !== kvGet<string | null>(FOLLOWED_KV, null)) runJobSoon('market-lists', 60_000);
    });
  }
  registerJob({
    id: 'prediction-markets', label: 'Election odds (prediction markets within 120 days)', group: 'politics', everyMs: 15 * 60_000, firstDelayMs: 4 * 60_000, sourceIds: ['polymarket', 'kalshi'],
    rhythm: 'traded continuously: prices of markets matched to elections within 120 days, every 15 minutes',
    // The scheduler adds "Waiting for Prediction-market lists: " and runs it again as soon as that job ends a run.
    run: async (ctx) => (listsRan ? refreshOdds(ctx) : { detail: 'its first run since the start builds Kalshi’s list, and no odds are compared before it', waitingOn: { id: 'market-lists', label: 'Prediction-market lists' } }),
  });
}
/** For tests: as after a restart, the market-lists job has not run yet. */
export const _test = { restart: () => { listsRan = false; } };
