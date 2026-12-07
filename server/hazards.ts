// Natural hazards and disasters.
//
//   • Earthquakes of magnitude 4.5 and above in the past seven days, from the USGS real-time GeoJSON
//     feed (public domain, updated every minute): the map overlay "quakes".
//   • Disaster alerts from GDACS (European Commission JRC and UN OCHA): earthquakes, tropical
//     cyclones, floods, volcanoes, droughts and forest fires, each with a Green, Orange or Red alert
//     level. The map overlay "disasters", the country layer "hazards", the change kind "hazard"
//     (alerts when a new Orange or Red alert concerns a country someone follows), and the routes
//     /api/hazards and /api/hazards/country/:iso3. Parsing and the rules live in hazardParse.ts.
//   • Copernicus EMS rapid-mapping activations (satellite damage maps), linked to countries and to
//     the GDACS events they belong to.
//
// GDACS is read from its event API (complete lists by alert level and date) and from its RSS feeds,
// which carry the exposure estimates the API's list lacks and stand in when the API does not answer.
// The event API can take a minute or more to answer when it is busy (on 28 Nov 2026 it answered
// "Timeout expired… max pool size was reached" after 60 s), while the RSS feeds are static files that
// answer in a second or two. So the feeds are read first, a search that is slow is never waited for
// when a copy is held (the copy is used while a fresh one loads), the long 90-day list of Green alerts
// is searched in ten-day blocks that load one at a time, and the list is rebuilt when a search lands.
import type express from 'express';
import crypto from 'node:crypto';
import { cached, fetchJson, fetchText, nameProvider, refusedError, whatCameInstead } from './cache.js';
import { netFetch } from './net.js';
import { USER_AGENT } from './config.js';
import { registerOverlay, registerLayer, validLonLat, type MapPoint, type OverlayPayload } from './mapRegistry.js';
import { registerChangeKind, emitNew, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob, runJobSoon, removeJob, sleep, type JobResult, type JobContext } from './schedule.js';
import { byIso3, countryIdByName, stub } from './graph.js';
import * as P from './hazardParse.js';
import { startOutbreaks, registerOutbreakRoutes } from './outbreaks.js';

export const QUAKE_FEED = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson';
export const QUAKE_CACHE_KEY = 'usgs:quakes:4.5_week';

export const QUAKE_BANDS = [
  { key: 'm7', label: 'Magnitude 7 or more', min: 7 },
  { key: 'm6', label: 'Magnitude 6 to 6.9', min: 6 },
  { key: 'm5', label: 'Magnitude 5 to 5.9', min: 5 },
  { key: 'm45', label: 'Magnitude 4.5 to 4.9', min: -Infinity },
];

/** Points from a USGS GeoJSON feed, largest first. Features without a position or magnitude are skipped. */
export function parseQuakes(geo: any): MapPoint[] {
  const out: MapPoint[] = [];
  for (const f of Array.isArray(geo?.features) ? geo.features : []) {
    const p = f?.properties || {};
    const [lon, lat, depth] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
    if (!validLonLat(lon, lat) || typeof p.mag !== 'number' || !Number.isFinite(p.mag)) continue;
    const mag: number = p.mag;
    const level = QUAKE_BANDS.find((b) => mag >= b.min)!.key;
    const bits = [
      typeof depth === 'number' && Number.isFinite(depth) ? `${Math.round(depth)} km deep` : null,
      typeof p.alert === 'string' && p.alert ? `USGS PAGER impact alert: ${p.alert}` : null,
      // USGS sets this flag for large events in ocean regions; it does not mean a tsunami occurred.
      p.tsunami === 1 ? 'Ocean event: check official tsunami warnings' : null,
      p.status === 'reviewed' ? 'Reviewed by a seismologist' : 'Automatic solution, may be revised',
    ].filter(Boolean);
    out.push({
      id: String(f.id ?? `${lon},${lat},${p.time}`),
      lon, lat,
      label: `M ${mag.toFixed(1)} · ${typeof p.place === 'string' && p.place ? p.place : 'location not given'}`,
      level, size: mag,
      when: Number.isFinite(p.time) ? new Date(p.time).toISOString() : undefined,
      detail: bits.join(' · '),
      url: typeof p.url === 'string' && /^https:\/\/earthquake\.usgs\.gov\//.test(p.url) ? p.url : undefined,
      sourceId: 'usgs-earthquakes',
    });
  }
  return out.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
}

export async function quakeOverlay(): Promise<OverlayPayload> {
  const r = await cached(QUAKE_CACHE_KEY, 600, () => fetchJson(QUAKE_FEED));
  const points = parseQuakes(r.data);
  const big = points.filter((p) => (p.size ?? 0) >= 6).length;
  return {
    id: 'quakes',
    label: 'Earthquakes, past 7 days',
    categories: QUAKE_BANDS.map(({ key, label }) => ({ key, label })),
    points, sizeLabel: 'magnitude', sizeScale: 'linear',
    sourceIds: ['usgs-earthquakes'], fetchedAt: r.fetchedAt, stale: r.stale,
    note: `${points.length} earthquakes of magnitude 4.5 or more${big ? `, ${big} of 6 or more` : ''}. USGS updates the feed every minute; recent magnitudes and locations are automatic and may be revised.`,
  };
}

registerOverlay('quakes', quakeOverlay);
nameProvider('usgs', 'USGS earthquake feed', 'usgs-earthquakes');

// ═════════════════════════ GDACS disaster alerts ═════════════════════════
const DAY = 86400_000;
const GDACS_SEARCH = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH';
const GDACS_RSS = (file: string) => `https://www.gdacs.org/xml/${file}.xml`;
const CEMS_LIST = (offset: number) => `https://mapping.emergency.copernicus.eu/activations/api/activations/?limit=50&offset=${offset}`;
/** Cache keys (stable, so a copy kept on disk serves when GDACS does not answer). `greenBlock` is the
 *  prefix of the ten slots that hold the ten-day blocks of the 90-day list of Green alerts (the slot
 *  number follows); they have a prefix of their own, so the Data page shows them on their own row. */
export const GDACS_KEYS = {
  orangeRed: 'gdacs:api:orange-red', greenNow: 'gdacs:api:green-now', greenBlock: 'gdacs-green:block:',
  rssEq: 'gdacs:rss:eq-3m', rssTc: 'gdacs:rss:tc-3m', rssCurrent: 'gdacs:rss:current', cems: 'cems:activations',
} as const;
/** Green alerts going on now are searched over this many days: GDACS keeps an earthquake current for
 *  about four days, and updates the end date of floods and cyclones while they last. Droughts are
 *  re-assessed only about every ten days and count as going on for 30 days after an assessment, so
 *  Green droughts are searched over 30 days. */
export const GREEN_NOW_DAYS = 5;
const REFRESH_MS = 15 * 60_000;
/** Cache lifetimes, a minute short of the rounds that read them. A copy taken during one round has
 *  then expired by the next, so the 15-minute lists are fetched every round; with a lifetime equal to
 *  the round, the copy would be a few seconds short of it at the next round, kept, and the lists
 *  fetched only every other round (every 30 minutes). The same for the hourly feeds. */
export const LIST_TTL_SEC = REFRESH_MS / 1000 - 60;
const HOURLY_TTL_SEC = 3600 - 60;
/** A list older than three refreshes is shown as stale. */
const STALE_MS = 45 * 60_000;
/** Per request. The searches run in the background, so they may take their time (a busy search was
 *  seen answering after 70 s, and another still sending its answer after 150 s); the feeds are files. */
const SEARCH_TIMEOUT_MS = 120_000;
const FEED_TIMEOUT_MS = 30_000;
/** A search copy up to TTL × (1 + this) old is used at once while a fresh one loads (about an hour
 *  for the 15-minute lists): a busy event search never holds the list up. */
const SEARCH_GRACE = 3;
/** The first build waits this long for a search that has no copy yet, then goes on without it. */
let firstBudgetMs = 5000;
export const DISCLAIMER = 'GDACS alerts are automated estimates from computer models, made minutes to hours after an event starts. They can be wrong, and they do not replace official warnings from national authorities.';
/** The credit Copernicus asks for, with the current year (worked out for each answer, so it moves on at
 *  New Year without a restart). */
export const mappingCredit = (now = clock()) => `Copernicus Emergency Management Service On-Demand Mapping (© European Union, 2012–${new Date(now).getUTCFullYear()})`;

// Tests set the clock; everything that decides "recent" or "current" reads it.
let fixedNow: number | null = null;
const clock = () => fixedNow ?? Date.now();
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Country names as GDACS and Copernicus write them, resolved by the knowledge web's name index. */
const NAME_FIX: Record<string, string> = { 'republic of congo': 'COG', 'congo, republic of': 'COG', 'democratic republic of congo': 'COD', 'viet nam': 'VNM', 'turkiye': 'TUR' };
/** Codes GDACS may use for a place the knowledge web files under another code. */
const ISO_FIX: Record<string, string> = { XKX: 'UNK', KOS: 'UNK' };
const fixIso = (e: P.HazardEvent): P.HazardEvent => (e.countries.some((c) => ISO_FIX[c] && !byIso3.has(c)) ? { ...e, countries: [...new Set(e.countries.map((c) => (ISO_FIX[c] && !byIso3.has(c) ? ISO_FIX[c] : c)))] } : e);
export function resolveCountry(name: string): string | undefined {
  const n = name.trim();
  const fixed = NAME_FIX[n.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')];
  if (fixed) return fixed;
  const id = countryIdByName(n.replace(/\s*&\s*/g, ' and '));
  return id?.startsWith('country:') ? id.slice(8) : undefined;
}

/** One page of a GDACS search. GDACS answers 204 No Content, with no body at all, for a search that
 *  finds nothing and for a page past the last one (seen on 28 Nov 2026): that is an empty page, not
 *  an error. When busy it answers 400 with its database driver's message after a minute. */
async function searchPage(url: string, page: number): Promise<any[]> {
  const res = await netFetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, timeoutMs: SEARCH_TIMEOUT_MS });
  if (res.status === 204 || (res.status === 404 && page > 1)) return [];
  const text = await res.text();
  if (!res.ok && /Timeout expired|max pool size/i.test(text)) throw new Error('GDACS’s event search is overloaded: it timed out waiting for its own database');
  if (!res.ok) throw refusedError(url, res.status, text, res.headers.get('content-type'));
  let j: any;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`GDACS’s search answered something that is not a list of events: ${whatCameInstead(text, res.headers.get('content-type'), e)}`); }
  if (!Array.isArray(j?.features)) throw new Error('GDACS search answered without a list of events');
  return j.features;
}
/** The days of a search over the last `days` days: GDACS lists an event when its dates overlap them. */
const lastDays = (days: number) => { const now = clock(); return { from: isoDay(now - days * DAY), to: isoDay(now + DAY) }; };
/** All pages of a GDACS search (100 events each, latest end date first), trimmed to what the parser
 *  reads. A failed page fails the whole search, so the previous complete copy stays in use. */
async function searchAll(types: string, levels: string, { from, to }: { from: string; to: string }, maxPages: number) {
  const seen = new Set<string>(); const features: any[] = []; let pages = 0; let complete = false;
  for (let page = 1; page <= maxPages; page++) {
    const feats = await searchPage(`${GDACS_SEARCH}?eventlist=${types}&alertlevel=${levels}&fromDate=${from}&toDate=${to}&pageSize=100&pageNumber=${page}`, page);
    pages++;
    for (const f of feats) { const k = `${f?.properties?.eventtype}${f?.properties?.eventid}`; if (!seen.has(k)) { seen.add(k); features.push(P.trimFeature(f)); } }
    if (feats.length < 100) { complete = true; break; }
  }
  return { from, to, pages, complete, features };
}
/** Green alerts going on now, as one copy: earthquakes, cyclones, floods and volcanoes of the last
 *  GREEN_NOW_DAYS days, and droughts of the last 30 (see GREEN_NOW_DAYS). */
async function searchGreenNow() {
  const quick = await searchAll('EQ;TC;FL;VO', 'Green', lastDays(GREEN_NOW_DAYS), 5);
  const droughts = await searchAll('DR', 'Green', lastDays(P.RECENT_DAYS), 2);
  return { ...lastDays(GREEN_NOW_DAYS), pages: quick.pages + droughts.pages, complete: quick.complete && droughts.complete, features: [...quick.features, ...droughts.features] };
}

// ─── The 90-day list of Green alerts, in ten-day blocks ───
// About 1,600 Green alerts in 90 days, most of them earthquakes of magnitude 4.5 to 5.5: 16 pages of
// the event search, which a busy GDACS rarely answers in a row. So the 90 days are searched in
// ten-day blocks fixed to the calendar, each kept on its own: a block that loaded stays in use, and
// each round asks only for blocks that are missing or due, one at a time, newest first, stopping at
// the first that fails. Blocks of the last week or so are searched again daily, older ones weekly.
const BLOCK_DAYS = 10;
/** The 90-day window spans at most this many blocks (exactly ten for 90 days), one per slot. */
const BLOCK_SLOTS = Math.ceil(P.COUNTRY_DAYS / BLOCK_DAYS) + 1;
export interface GreenBlock { key: string; from: string; to: string; ttlSec: number }
/** The blocks of the 90-day window, newest first. Block b (days 10b to 10b + 9 since 1 Jan 1970) is
 *  cached under slot b mod 10: the block that enters the window takes the slot of the one that
 *  leaves it, so the cache holds ten copies however long the terminal runs. */
export function greenBlocks(now: number): GreenBlock[] {
  const today = Math.floor(now / DAY); const out: GreenBlock[] = [];
  for (let b = Math.floor((today - P.COUNTRY_DAYS) / BLOCK_DAYS); b * BLOCK_DAYS <= today; b++) {
    const first = b * BLOCK_DAYS; const next = first + BLOCK_DAYS;
    // The block's toDate is the next block's first day: one day of overlap, in case GDACS reads it as
    // exclusive. An event in both is read once.
    out.push({ key: `${GDACS_KEYS.greenBlock}${b % BLOCK_SLOTS}`, from: isoDay(first * DAY), to: isoDay(next * DAY), ttlSec: today - next > 7 ? 7 * 86400 : 86400 });
  }
  return out.reverse();
}
/** Which block each slot holds and when it was loaded: a block is read from the cache only once it
 *  has loaded. */
const BLOCKS_KV = 'hazards:green-blocks';
type BlockMeta = Record<string, { from: string; at: string }>;
const blockMeta = (): BlockMeta => kvGet<BlockMeta>(BLOCKS_KV, {});
/** When this block was loaded, if its slot holds it (not a block that has left the window, nor an
 *  entry written in an older form). */
const loadedAt = (meta: BlockMeta, b: GreenBlock) => { const m = meta[b.key]; return m && typeof m === 'object' && m.from === b.from && typeof m.at === 'string' ? m.at : undefined; };
/** A copy of a block covers it when it was taken after the block's last day, or late enough that the
 *  15-minute list of Green alerts going on now holds the rest (with a day to spare). A copy taken
 *  earlier misses the block's last days: after the searches have failed for days, the 90-day record
 *  is not called complete. */
const covers = (b: GreenBlock, fetchedAt: string, now: number) => Date.parse(fetchedAt) >= Math.min(Date.parse(b.to), now - (GREEN_NOW_DAYS - 1) * DAY);
const searchBlock = (b: GreenBlock) => searchAll('EQ;TC;FL;VO;DR', 'Green', b, 6);
let blocksRunning: Promise<void> | null = null;
let blockError: string | undefined;
/** When a run last stopped on a failure. The next run waits a minute: a round that follows at once
 *  (another search landing) must not ask a busy GDACS again. */
let blockFailedAt = 0;
const BLOCK_RETRY_MS = 60_000;
/** Search the blocks that are missing or due, newest first, one at a time. The first that fails ends
 *  the run (GDACS is busy; the next round tries again). The list is rebuilt once when any loaded.
 *  The run is marked over in a `.finally` on its promise: a run with nothing due never waits, so a
 *  `finally` inside its body would clear the mark before it was set, and leave it set for good. */
function loadGreenBlocks(): Promise<void> {
  if (blocksRunning) return blocksRunning;
  if (Date.now() - blockFailedAt < BLOCK_RETRY_MS) return Promise.resolve();
  let loaded = 0;
  blocksRunning = (async () => {
    const blocks = greenBlocks(clock());
    for (const b of blocks) {
      const at = loadedAt(blockMeta(), b);
      if (at && Date.now() - Date.parse(at) < b.ttlSec * 1000) continue;
      // No grace: a due block waits for its search. When the slot's copy is young enough to be
      // served but is of another block (one that has left the window), the block is searched at once
      // (a lifetime of 0).
      let why = '';
      const search = () => searchBlock(b).catch((e) => { why = String(e?.message || e).slice(0, 200); throw e; });
      let g = await get(b.key, b.ttlSec, search, 0);
      if (g.ok && !g.stale && (g.data as any)?.from !== b.from) g = await get(b.key, 0, search, 0);
      if (!g.ok || g.stale || (g.data as any)?.from !== b.from) {
        blockError = !g.ok ? g.error : why ? `${why} (the copy held stays in use)` : 'GDACS did not answer';
        blockFailedAt = Date.now();
        break;
      }
      const keep = new Set(blocks.map((x) => x.key));
      kvSet(BLOCKS_KV, Object.fromEntries(Object.entries({ ...blockMeta(), [b.key]: { from: b.from, at: g.fetchedAt } }).filter(([k]) => keep.has(k))));
      blockError = undefined;
      if (g.fetchedAt !== at) loaded++;
    }
  })().finally(() => {
    blocksRunning = null;
    if (loaded) landed();
  });
  return blocksRunning;
}
/** The activations of the past 90 days, newest first: pages of 50 until one reaches back past the
 *  window (in a busy fire season 50 activations span less than 90 days), four at most. */
async function fetchActivations() {
  const results: any[] = []; const since = clock() - P.COUNTRY_DAYS * DAY;
  for (let page = 0; page < 4; page++) {
    const j = await fetchJson(CEMS_LIST(page * 50), { Accept: 'application/json' }, FEED_TIMEOUT_MS);
    if (!Array.isArray(j?.results)) throw new Error('mapping.emergency.copernicus.eu answered without a list of activations');
    results.push(...j.results);
    const times = j.results.map((r: any) => Date.parse(P.gdacsDate(r?.activationTime) || '')).filter(Number.isFinite);
    if (j.results.length < 50 || !j.next || !times.length || Math.min(...times) < since) break;
  }
  return { results };
}

interface Feed { id: string; label: string; ok: boolean; fetchedAt?: string; stale?: boolean; error?: string; count?: number; note?: string }
export interface HazardState {
  builtAt: string;
  /** Every event held: the last 90 days (and ongoing ones), Green forest fires left out. */
  events: P.HazardEvent[];
  mapping: P.MappingActivation[];
  feeds: Feed[];
  /** Where the list comes from: GDACS's event API, or only its RSS feeds (the API did not answer). */
  mode: 'api' | 'rss';
  /** Every alert of every level is held for the whole 90 days (every search is in hand, every page
   *  and every ten-day block of them), so a country without one can be said to have had none. */
  complete: boolean;
  /** Which searches are in hand in full: Orange and Red alerts of 90 days, Green alerts going on now,
   *  and every block of the 90-day list of Green alerts. */
  parts: { orangeRed: boolean; greenNow: boolean; green90: boolean };
  /** Ten-day blocks of the 90-day list of Green alerts: how many there are, and how many are held
   *  in a copy that covers the block (see `covers`). */
  blocks: { held: number; total: number };
  /** Retrieval time of the copy the list is built on. */
  fetchedAt?: string;
  stale: boolean;
  /** Places the terminal could not tie to a country: GDACS alerts whose places matched none (their
   *  names), country codes GDACS used that the terminal does not know, and Copernicus country names. */
  unresolved: { gdacs: string[]; codes: string[]; cems: string[] };
}

let state: HazardState | null = null;
let building: Promise<HazardState> | null = null;

type Got<T> = { ok: true; data: T; fetchedAt: string; stale: boolean } | { ok: false; error: string };
async function get<T>(key: string, ttl: number, fetcher: () => Promise<T>, grace?: number): Promise<Got<T>> {
  try { const r = await cached(key, ttl, fetcher, grace != null ? { grace } : {}); return { ok: true, data: r.data, fetchedAt: r.fetchedAt, stale: r.stale }; }
  catch (e: any) { return { ok: false, error: String(e?.message || e).slice(0, 200) }; }
}
/** A copy that failed to refresh, or is older than three refreshes (real time: retrieval is real). */
const old = (g: Got<unknown>) => !g.ok || g.stale || Date.now() - Date.parse(g.fetchedAt) > STALE_MS;
const LOADING = 'still loading';
/** A read that has not answered within `ms` counts as still loading for this build (it goes on). */
const inTime = <T>(p: Promise<Got<T>>, ms: number | null): Promise<Got<T>> =>
  ms == null ? p : Promise.race([p, sleep(ms).then((): Got<T> => ({ ok: false, error: LOADING }))]);
/** A search that lands after the list was built without it (or with an older copy of it): the list is
 *  rebuilt a moment later, and open pages are told if it changed. */
const tracked = <T>(fetch: () => Promise<T>) => async () => { try { return await fetch(); } finally { void sleep(50).then(landed); } };
const feedOf = (id: string, label: string, g: Got<unknown>, count?: number, note?: string): Feed =>
  g.ok ? { id, label, ok: true, fetchedAt: g.fetchedAt, stale: g.stale, count, note } : g.error === LOADING ? { id, label, ok: false, note: LOADING } : { id, label, ok: false, error: g.error, note };
/** A search answer that holds every page (a copy saved before this flag existed counts as whole). */
const whole = (g: Got<any>) => g.ok && (g.data as any)?.complete !== false;

/** Read every source (from the cache when fresh) and rebuild the list. `wait`: wait for every source
 *  however long it takes (the offline checks). Otherwise a search with no copy yet is waited for only
 *  briefly, and the list is rebuilt when it lands. */
async function build(opts: { wait?: boolean } = {}): Promise<HazardState> {
  // The RSS list of current events stands in while the event search's copy is missing or old. When
  // that was so last time (or nothing is held yet), it is read at once rather than after a timeout.
  const readRss = () => get(GDACS_KEYS.rssCurrent, LIST_TTL_SEC, () => fetchText(GDACS_RSS('rss'), {}, FEED_TIMEOUT_MS));
  const early = !state || state.mode === 'rss' || state.stale || !state.parts.greenNow ? readRss() : null;
  // Feeds first: they share www.gdacs.org's queue with the searches, and a busy search must not keep
  // them waiting. The searches start once the feeds are in, or after four seconds.
  const rssEqP = get(GDACS_KEYS.rssEq, HOURLY_TTL_SEC, () => fetchText(GDACS_RSS('rss_eq_3M'), {}, FEED_TIMEOUT_MS));
  const rssTcP = get(GDACS_KEYS.rssTc, HOURLY_TTL_SEC, () => fetchText(GDACS_RSS('rss_tc_3m'), {}, FEED_TIMEOUT_MS));
  const cemsP = get(GDACS_KEYS.cems, HOURLY_TTL_SEC, fetchActivations);
  await Promise.race([Promise.all([early, rssEqP, rssTcP]), sleep(opts.wait ? 0 : 4000)]);
  // The first build does not wait long for a search that has no copy yet.
  const first = !state && !opts.wait;
  const [orangeRed, greenNow] = await Promise.all([
    inTime(get(GDACS_KEYS.orangeRed, LIST_TTL_SEC, tracked(() => searchAll('EQ;TC;FL;VO;DR;WF', 'Orange;Red', lastDays(P.COUNTRY_DAYS), 5)), SEARCH_GRACE), first ? firstBudgetMs : null),
    inTime(get(GDACS_KEYS.greenNow, LIST_TTL_SEC, tracked(searchGreenNow), SEARCH_GRACE), first ? firstBudgetMs : null),
  ]);
  // The blocks of the 90-day list of Green alerts that have loaded (loadGreenBlocks searches the others).
  const now = clock();
  const blocks = greenBlocks(now); const meta = blockMeta();
  // A loaded block is read whatever its age (a block that is due is searched by the loader, which
  // keeps this copy when the search fails); only a copy lost from the cache would be searched here.
  // A copy of another block (its slot not yet taken over) is not this block's.
  const green90 = await Promise.all(blocks.map(async (b): Promise<Got<any>> => {
    if (!loadedAt(meta, b)) return { ok: false, error: LOADING };
    const g = await inTime(get(b.key, 10 * 365 * 86400, () => searchBlock(b)), opts.wait ? null : 1500);
    return g.ok && (g.data as any)?.from !== b.from ? { ok: false, error: LOADING } : g;
  }));
  const [rssEq, rssTc, cems] = await Promise.all([rssEqP, rssTcP, cemsP]);
  // Without a recent copy of either search, the RSS list of current events fills in.
  const fallback = old(orangeRed) || old(greenNow);
  const rssCurrent = fallback ? await (early || readRss()) : null;

  // Records that could not be read are counted per feed, and said on that feed's row.
  const skipped: Record<string, number> = {}; const read: Record<string, number> = {};
  const api: P.HazardEvent[] = [];
  for (const [id, g] of [...green90.map((g) => ['api-green-90d', g] as const), ['api-green', greenNow] as const, ['api-orange-red', orangeRed] as const]) if (g.ok) { const r = P.parseApiEvents((g.data as any)?.features, g.fetchedAt); api.push(...r.events); skipped[id] = (skipped[id] || 0) + r.skipped; }
  const rss: P.HazardEvent[] = [];
  for (const [id, g] of [['rss-eq', rssEq], ['rss-tc', rssTc], ['rss-current', rssCurrent]] as const) if (g?.ok) { const r = P.parseRssEvents(g.data, resolveCountry, g.fetchedAt); rss.push(...r.events); skipped[id] = r.skipped; read[id] = r.events.length; }
  const events = P.mergeEvents(api, rss).map(fixIso).filter((e) => !P.isNoise(e) && (P.within(e, now, P.COUNTRY_DAYS) || P.isOngoing(e, now)));
  const mapping = cems.ok ? P.parseActivations(cems.data, resolveCountry).filter((a) => Date.parse(a.activated) >= now - P.COUNTRY_DAYS * DAY) : [];
  // What could not be tied to a country is counted (the Data page shows it), never guessed.
  const unresolved = {
    gdacs: [...new Set(events.filter((e) => !e.countries.length && e.countryNames?.length).flatMap((e) => e.countryNames))].slice(0, 20),
    codes: [...new Set(events.flatMap((e) => e.countries).filter((c) => !byIso3.has(c)))].slice(0, 20),
    cems: [...new Set(mapping.flatMap((a) => a.countryNames.filter((n) => !resolveCountry(n))))].slice(0, 20),
  };

  const core = orangeRed.ok ? orangeRed : rssCurrent?.ok ? rssCurrent : null;
  const count = (g: Got<any>) => (g.ok ? (g.data as any)?.features?.length : undefined);
  // The blocks held, and those whose copy covers them (see `covers`).
  const held = green90.flatMap((g, i) => (g.ok ? [{ g, b: blocks[i] }] : []));
  const current = held.filter(({ g, b }) => covers(b, g.fetchedAt, now));
  const oldestBlock = held.map(({ g }) => g.fetchedAt).sort()[0];
  // Distinct alerts: blocks overlap by a day, and a drought or a long flood is in every block it spans.
  const blockAlerts = new Set(held.flatMap(({ g }) => ((g.data as any)?.features || []).map((f: any) => `${f?.properties?.eventtype}${f?.properties?.eventid}`))).size;
  const outdated = held.length - current.length;
  const s: HazardState = {
    builtAt: new Date().toISOString(), events, mapping,
    feeds: [
      feedOf('api-orange-red', 'GDACS event search: Orange and Red alerts, past 90 days', orangeRed, count(orangeRed)),
      feedOf('api-green', `GDACS event search: Green alerts going on now (earthquakes, cyclones, floods and volcanoes of the past ${GREEN_NOW_DAYS} days; droughts of the past ${P.RECENT_DAYS})`, greenNow, count(greenNow)),
      current.length === blocks.length
        ? { id: 'api-green-90d', label: GREEN90_LABEL, ok: true, fetchedAt: oldestBlock, stale: false, count: blockAlerts }
        : blockFeed(`${held.length} of ${blocks.length} blocks loaded${outdated ? ` (${outdated} of them taken before their last days)` : ''}`, held.length ? blockAlerts : undefined),
      feedOf('rss-eq', 'GDACS RSS: Orange and Red earthquakes, past 3 months (exposure figures)', rssEq, read['rss-eq']),
      feedOf('rss-tc', 'GDACS RSS: tropical cyclones, past 3 months (exposure figures)', rssTc, read['rss-tc']),
      ...(rssCurrent ? [feedOf('rss-current', 'GDACS RSS: current events (read while the event search is unavailable or old)', rssCurrent, read['rss-current'])] : []),
      feedOf('cems', 'Copernicus EMS rapid-mapping activations', cems, mapping.length),
    ],
    mode: orangeRed.ok ? 'api' : 'rss',
    // Every level for the whole window: only then can a country be said to have had no alert.
    complete: whole(orangeRed) && whole(greenNow) && current.length === blocks.length && green90.every(whole),
    parts: { orangeRed: whole(orangeRed), greenNow: whole(greenNow), green90: current.length === blocks.length && green90.every(whole) },
    blocks: { held: current.length, total: blocks.length },
    fetchedAt: core?.ok ? core.fetchedAt : undefined,
    stale: !core || old(core),
    unresolved,
  };
  if (!events.length && !orangeRed.ok && !rssCurrent?.ok) {
    if (state) return state; // keep showing what was there
    throw new Error(`GDACS did not answer: ${orangeRed.ok ? '' : orangeRed.error}${rssCurrent && !rssCurrent.ok ? `; RSS: ${rssCurrent.error}` : ''}`);
  }
  for (const f of s.feeds) if (skipped[f.id]) f.note = [f.note, `${skipped[f.id]} record(s) could not be read and were left out`].filter(Boolean).join('; ');
  state = s;
  return s;
}
const GREEN90_LABEL = 'GDACS event search: Green alerts, past 90 days, in ten-day blocks (recent blocks searched daily, older ones weekly)';
/** The row of the 90-day list of Green alerts while some blocks are missing: why, and the alerts held. */
const blockFeed = (held: string, count?: number): Feed => blockError
  ? { id: 'api-green-90d', label: GREEN90_LABEL, ok: false, count, error: `${held}; the last search failed: ${blockError}` }
  : { id: 'api-green-90d', label: GREEN90_LABEL, ok: false, count, note: `${held}; the rest load one at a time` };
/** One rebuild at a time. */
function refresh(opts?: { wait?: boolean }) {
  if (!building) building = build(opts).finally(() => { building = null; });
  return building;
}

export class StillLoading extends Error {}
/** The list for a request: what is held (refreshed in the background when old), or the first build
 *  if it finishes within a few seconds. */
export async function hazardState(waitMs = 10_000): Promise<HazardState> {
  if (state) { if (Date.now() - Date.parse(state.builtAt) > REFRESH_MS + 5 * 60_000) { if (started) runJobSoon('hazards', 0); else void refresh().catch(() => {}); } return state; }
  const p = refresh();
  const r = await Promise.race([p, sleep(waitMs).then(() => undefined)]);
  if (!r) throw new StillLoading('Disaster alerts are still loading from GDACS. Try again in a moment.');
  return r;
}

// ───────────────────────── Observed history and change feed ─────────────────────────
interface Seen { at: string; level: P.AlertLevel; episodeLevel?: P.AlertLevel; episode?: number }
/** How each listed alert's level changed while this terminal watched it (GDACS keeps no public
 *  history in its list, only the highest level and the latest update's). Entries are dropped only
 *  when the list is known complete (`prune`), so an outage of the event search, when the list comes
 *  from the RSS feeds, erases nothing; then an alert no longer listed keeps its entry only while it
 *  is held (90 days) and its level changed while watched. At most 12 records an alert, and 3,000 alerts. */
function recordHistory(list: P.HazardEvent[], held: Set<string>, at: string, prune: boolean) {
  const h = kvGet<Record<string, Seen[]>>('hazards:history', {});
  const listed = new Set(list.map((e) => e.id));
  const keep: Record<string, Seen[]> = prune ? Object.fromEntries(Object.entries(h).filter(([id, seen]) => listed.has(id) || (held.has(id) && Array.isArray(seen) && seen.length > 1))) : { ...h };
  for (const e of list) {
    const prev = Array.isArray(h[e.id]) ? h[e.id] : [];
    const last = prev.at(-1);
    keep[e.id] = !last || last.level !== e.level || last.episodeLevel !== e.episodeLevel ? [...prev, { at: e.modified || at, level: e.level, episodeLevel: e.episodeLevel, episode: e.episodeId }].slice(-12) : prev;
  }
  const out = Object.fromEntries(Object.entries(keep).slice(-3000));
  kvSet('hazards:history', out);
  return out;
}
const historyOf = () => kvGet<Record<string, Seen[]>>('hazards:history', {});

export function toChange(c: P.HazardChange, now: number): Change {
  const e = c.event;
  const what = `${P.displayTitle(e)} — ${P.placeText(e, 3)}`;
  const ex = P.exposureText(e.exposure, e.countries.length);
  return {
    key: c.key, kind: 'hazard',
    entityIds: e.countries.map((iso) => byIso3.get(iso)).filter((x): x is string => !!x),
    title: c.upgrade ? `Disaster alert raised to ${c.level}${c.previous ? ` (was ${c.previous})` : ''}: ${what}` : `${c.level} disaster alert: ${what}`,
    detail: [P.dateText(e, now), e.severity ? P.tidySeverity(e.severity) : null, ex ? `${ex} (GDACS estimate)` : null, 'Automated estimate: follow official warnings.'].filter(Boolean).join(' · '),
    url: e.url, sourceId: 'gdacs', quality: 'estimate', importance: c.level === 'Red' ? 8 : 6,
    magnitude: P.LEVEL_RANK[c.level], grp: `hazard:${e.id}`, at: e.modified || e.to,
  };
}

/** When the last round with GDACS's Orange and Red list in hand (from the event search, current) ran. */
const LAST_ROUND = 'hazards:lastRound';
/** The shortest window for news: an alert GDACS lists late (its search was busy) is still news within it. */
const NEWS_DAYS = 3;
/** After a refresh: new Orange and Red alerts and upgrades into the change feed (the first run only
 *  records what exists), the observed history, and the highest level seen per event. An alert counts as
 *  news when GDACS issued or changed it since the last round (an hour's margin for GDACS's own
 *  timestamps) or in the last three days, whichever reaches further back, and within the 30-day list:
 *  so after the terminal was off for a week, the alerts of that week are announced, marked as found
 *  late, and on a first run ever only those of the last three days. An older alert that appears late
 *  (the event search coming back after an outage, say) is listed but not announced, and remembered
 *  (hazards:quiet), so a routine update of it later (a drought re-assessed every ten days) is not news
 *  either. An upgrade has its own key, so it still is. */
export function afterRefresh(s: HazardState, ctx: Partial<Pick<JobContext, 'lastSuccessAt' | 'gapMs'>> = {}) {
  const now = clock();
  const list = s.events.filter((e) => P.keepForList(e, now));
  const { changes, peaks } = P.alertChanges(s.events, kvGet<Record<string, P.AlertLevel>>('hazards:peaks', {}), now);
  const held = new Set(s.events.map((e) => e.id));
  // The highest level seen per alert, for alerts held. Pruned only when the list is complete: an
  // alert missing from the RSS feeds during an outage keeps its level, so a rise meanwhile still
  // reads "raised to Red (was Orange)" when the search is back. 20,000 alerts at most.
  const prune = listComplete(s);
  kvSet('hazards:peaks', Object.fromEntries(Object.entries(peaks).filter(([id]) => !prune || held.has(id)).slice(-20_000)));
  recordHistory(list, held, s.builtAt, prune);
  const quiet = new Set(kvGet<string[]>('hazards:quiet', []));
  const lastRound = kvGet<number | null>(LAST_ROUND, null) ?? ctx.lastSuccessAt ?? null;
  const since = Math.max(now - P.RECENT_DAYS * DAY, Math.min(now - NEWS_DAYS * DAY, lastRound != null ? lastRound - 3600_000 : Infinity));
  // A round after the job fell an hour or more behind (the terminal was off or asleep): alerts changed
  // before the last interval would have been announced then, so they say they were found late.
  const late = lastRound != null && (ctx.gapMs ?? 0) >= 3600_000 && now - lastRound > 2 * REFRESH_MS;
  const news: Change[] = [];
  for (const c of changes) {
    if (quiet.has(c.key)) continue;
    const when = Math.max(Date.parse(c.event.modified || '') || 0, Date.parse(c.event.to));
    if (when < since) { quiet.add(c.key); continue; }
    news.push(late && when < now - REFRESH_MS ? lateChange(toChange(c, now), lastRound!) : toChange(c, now));
  }
  kvSet('hazards:quiet', [...quiet].slice(-5000));
  if (s.mode === 'api' && s.parts.orangeRed && !s.stale) kvSet(LAST_ROUND, now);
  // No alert changed in the window is a real first state once the alert list was read (often so);
  // with no alert read at all it is not one.
  return emitNew('gdacs-alerts', news, undefined, { minBaseline: s.events.length ? 0 : 1 });
}

registerChangeKind('hazard', 'Disaster alerts', '🌋');
nameProvider('gdacs', 'GDACS disaster alerts (event search and RSS)', 'gdacs');
nameProvider('gdacs-green', 'GDACS Green alerts of 90 days (ten-day blocks)', 'gdacs');
nameProvider('cems', 'Copernicus EMS rapid mapping', 'cems-rapid-mapping');

// ───────────────────────── Views ─────────────────────────
const countryView = (iso: string) => { const id = byIso3.get(iso); const st = id ? stub(id) : undefined; return st ? { iso3: iso, id: st.id, name: st.name, flag: st.flag } : { iso3: iso }; };
/** What a page shows for an event: GDACS's fields plus the terminal's wording, its countries as
 *  entities, the satellite mapping that belongs to it and the levels seen here. */
export function eventView(e: P.HazardEvent, s: HazardState, now: number, history = historyOf()) {
  return {
    ...e, title: P.displayTitle(e), place: P.placeText(e, 3), dates: P.dateText(e, now), group: P.groupOf(e, now),
    ongoing: P.isOngoing(e, now), exposureText: P.exposureText(e.exposure, e.countries.length) ?? null, evolution: P.evolutionText(e),
    seen: history[e.id] || [], countriesView: e.countries.map(countryView),
    mapping: P.mappingFor(e, s.mapping).map((a) => ({ code: a.code, name: a.name, url: a.url, activated: a.activated, categoryName: a.categoryName, citation: a.citation })),
    sourceId: 'gdacs',
  };
}
/** The list on the page (Red and Orange alerts of 30 days, Green ones going on now) is complete
 *  without the 90-day list of Green alerts, which only the country route and the layer need. */
const listComplete = (s: HazardState) => s.mode === 'api' && s.parts.orangeRed && s.parts.greenNow;
function listCoverage(s: HazardState) {
  if (listComplete(s)) return `Every Red and Orange alert going on or ended in the past ${P.RECENT_DAYS} days and every Green alert going on now, except Green forest-fire notices, which are many and minor.`;
  if (s.mode === 'rss' || !s.parts.orangeRed) return coverageNote(s, P.RECENT_DAYS);
  return `Orange and Red alerts of the past ${P.RECENT_DAYS} days are complete. Green alerts going on now may be missing: the latest list of Green alerts did not load.`;
}
/** What GDACS's RSS feeds hold, for the times the list comes from them: rss.xml lists only the larger
 *  Green earthquakes (on 29 Nov 2026, 5 of the 46 the event search listed as current, all of
 *  magnitude 5.5 or more). */
const RSS_HOLDS = 'its RSS feeds, which list the events going on now except most Green earthquakes (only the larger ones), and the Orange and Red earthquakes and the tropical cyclones of the past three months';
function coverageNote(s: HazardState, days: number) {
  if (s.mode === 'rss') return `GDACS’s event search did not answer, so this comes from ${RSS_HOLDS}. Flood, volcano, drought and forest-fire alerts that ended in the past ${days} days may be missing.`;
  if (!s.complete) {
    const { orangeRed, greenNow, green90 } = s.parts;
    const strong = orangeRed ? `Orange and Red alerts of the past ${days} days are complete. ` : `Orange and Red alerts of the past ${days} days may be incomplete (the search stopped at 500). `;
    const blocks = `${s.blocks.held} of ${s.blocks.total} ten-day blocks of GDACS’s 90-day list of Green alerts are in hand`;
    if (greenNow && !green90) return `${strong}Green alerts going on now are complete; Green alerts that ended earlier may be missing (${blocks}; the rest load one at a time).`;
    if (!greenNow && green90) return `${strong}Green alerts of the last day or two may be missing: the latest list of Green alerts did not load.`;
    if (!greenNow && !green90) return `${strong}Green alerts have not loaded: those going on now come from ${RSS_HOLDS}.`;
    return strong.trim();
  }
  return `Every Red, Orange and Green alert of the past ${days} days, except Green forest-fire notices, which are many and minor.`;
}

function toPoint(e: P.HazardEvent, now: number): MapPoint {
  const ex = P.exposureText(e.exposure, e.countries.length);
  const bits = [P.dateText(e, now), e.severity ? P.tidySeverity(e.severity) : null, ex ? `${ex} (GDACS estimate)` : null, P.evolutionText(e)];
  return {
    id: e.id, lon: e.lon!, lat: e.lat!, label: P.pointLabel(e), level: e.level.toLowerCase(), size: P.LEVEL_RANK[e.level],
    when: P.latestDate(e), detail: bits.filter(Boolean).join(' · '), url: e.url,
    entityId: e.countries.map((iso) => byIso3.get(iso)).find(Boolean), iso3: e.countries, sourceId: 'gdacs',
  };
}

export async function disastersOverlay(): Promise<OverlayPayload> {
  const s = await hazardState();
  const now = clock();
  const list = P.sortForList(s.events.filter((e) => P.keepForList(e, now)), now);
  const points = list.filter((e) => validLonLat(e.lon, e.lat)).map((e) => toPoint(e, now));
  const n = (l: P.AlertLevel) => list.filter((e) => e.level === l).length;
  const unplaced = list.length - points.length;
  return {
    id: 'disasters', label: 'Disaster alerts (GDACS)',
    categories: [{ key: 'red', label: 'Red alert: high expected impact' }, { key: 'orange', label: 'Orange alert: medium expected impact' }, { key: 'green', label: 'Green alert: low expected impact' }],
    points, sizeLabel: 'GDACS alert level (Green 1, Orange 2, Red 3)', sizeScale: 'linear',
    sourceIds: ['gdacs'], fetchedAt: s.fetchedAt, stale: s.stale,
    note: `${n('Red')} Red and ${n('Orange')} Orange alerts going on or ended in the past ${P.RECENT_DAYS} days, and ${n('Green')} Green alerts going on now. Green forest-fire notices are left out${unplaced ? `; ${unplaced} alert(s) without a position are listed on the page only` : ''}. ${s.mode === 'rss' ? 'GDACS’s event search did not answer: these come from its RSS feeds, which leave out most Green earthquakes. ' : ''}Automated estimates that can be wrong; not a replacement for official warnings.`,
  };
}
registerOverlay('disasters', disastersOverlay);

const LAYER_CATEGORIES = [
  { key: 'red', label: 'Red alert (high expected impact)' }, { key: 'orange', label: 'Orange alert (medium)' },
  { key: 'green', label: 'Green alert only (low)' }, { key: 'none', label: 'No GDACS alert' },
];
export async function hazardLayer() {
  const s = await hazardState();
  const now = clock();
  const { values, byIso } = P.highestByCountry(s.events, now, P.RECENT_DAYS);
  const detail: Record<string, string> = {};
  for (const [iso, list] of Object.entries(byIso)) {
    const strong = list.filter((e) => e.level !== 'Green');
    const greens = list.length - strong.length;
    const shown = (strong.length ? strong : list).slice(0, 3).map((e) => `${e.level}${e.episodeLevel && e.episodeLevel !== e.level ? ` (latest update ${e.episodeLevel})` : ''}: ${P.displayTitle(e)} (${P.dateText(e, now)})`);
    const more = (strong.length ? strong.length : list.length) - shown.length;
    const alerts = (k: number) => `alert${k === 1 ? '' : 's'}`;
    detail[iso] = [...shown, more > 0 ? `${more} more ${strong.length ? 'Orange or Red' : 'Green'} ${alerts(more)}` : null, strong.length && greens ? `and ${greens} Green ${alerts(greens)}` : null].filter(Boolean).join(' · ');
  }
  // Where the record is complete, a country without an alert is known to have had none.
  const all: Record<string, string> = { ...values };
  if (s.complete) for (const iso of byIso3.keys()) if (!all[iso]) all[iso] = 'none';
  return {
    // "No GDACS alert" only exists when the record is complete; otherwise such countries have no colour.
    kind: 'ordinal', label: `Highest GDACS disaster alert, past ${P.RECENT_DAYS} days`, categories: s.complete ? LAYER_CATEGORIES : LAYER_CATEGORIES.filter((c) => c.key !== 'none'),
    values: all, detail, sourceIds: ['gdacs'], fetchedAt: s.fetchedAt, stale: s.stale,
    note: `The highest GDACS alert level of any event that concerned the country and was active between ${P.fmtDay(new Date(now - P.RECENT_DAYS * DAY).toISOString())} and ${P.fmtDay(new Date(now).toISOString())}, or is still going on. An event’s level is the highest GDACS has given it; the detail says when its latest update is lower. ${coverageNote(s, P.RECENT_DAYS)} Alerts are automated estimates of humanitarian impact, not damage reports.`,
  };
}
registerLayer('hazards', hazardLayer);

// ───────────────────────── Routes ─────────────────────────
const TYPE_WORDS: Record<string, P.HazardType> = { eq: 'EQ', tc: 'TC', fl: 'FL', vo: 'VO', dr: 'DR', wf: 'WF' };
const LEVEL_WORDS: Record<string, P.AlertLevel> = { red: 'Red', orange: 'Orange', green: 'Green' };
const listParam = <T>(v: unknown, words: Record<string, T>) => {
  const raw = String(v ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const known = (x: string) => Object.hasOwn(words, x); // not "constructor" and the like
  return { picked: [...new Set(raw.filter(known).map((x) => words[x]))], bad: raw.filter((x) => !known(x)) };
};

/** The strongest earthquakes of the past seven days from the USGS overlay. */
async function strongestQuakes(n = 8) {
  try {
    const q = await quakeOverlay();
    return { list: q.points.slice(0, n).map((p) => ({ id: p.id, label: p.label, magnitude: p.size, when: p.when, detail: p.detail, url: p.url, lon: p.lon, lat: p.lat })), total: q.points.length, fetchedAt: q.fetchedAt, stale: q.stale, sourceId: 'usgs-earthquakes' };
  } catch (e: any) { return { list: [], error: `USGS earthquake feed unavailable: ${String(e?.message || e).slice(0, 160)}`, sourceId: 'usgs-earthquakes' }; }
}

function answerError(res: express.Response, e: any) {
  if (e instanceof StillLoading) { res.setHeader('Retry-After', '20'); return res.status(503).json({ error: e.message }); }
  res.status(502).json({ error: `Disaster alerts unavailable: ${String(e?.message || e).slice(0, 200)}` });
}

/** Registers /api/hazards and /api/hazards/country/:iso3 and starts the 15-minute refresh. Called
 *  once from server/index.ts (the offline check registers the routes without the refresh). */
export function registerHazardRoutes(api: express.Router, opts: { start?: boolean } = {}) {
  api.get('/hazards', async (req, res) => {
    const types = listParam(req.query.type, TYPE_WORDS); const levels = listParam(req.query.level, LEVEL_WORDS);
    if (types.bad.length || levels.bad.length) return res.status(400).json({ error: `Unknown ${types.bad.length ? `hazard type “${types.bad[0]}” (use eq, tc, fl, vo, dr, wf)` : `alert level “${levels.bad[0]}” (use red, orange, green)`}` });
    try {
      const s = await hazardState();
      const now = clock(); const history = historyOf();
      const all = P.sortForList(s.events.filter((e) => P.keepForList(e, now)), now);
      const list = all.filter((e) => (!types.picked.length || types.picked.includes(e.type)) && (!levels.picked.length || levels.picked.includes(e.level)));
      const counts = { Red: 0, Orange: 0, Green: 0 } as Record<P.AlertLevel, number>; const byType: Record<string, number> = {};
      for (const e of all) { counts[e.level]++; byType[e.type] = (byType[e.type] || 0) + 1; }
      res.json({
        events: list.map((e) => eventView(e, s, now, history)), total: all.length, counts, byType,
        filters: { types: types.picked, levels: levels.picked },
        quakes: await strongestQuakes(),
        mapping: s.mapping.filter((a) => Date.parse(a.activated) >= now - P.RECENT_DAYS * DAY),
        // Complete: the list shown (it does not need the 90-day list of Green alerts).
        mode: s.mode, complete: listComplete(s), parts: s.parts, coverage: listCoverage(s), feeds: s.feeds,
        fetchedAt: s.fetchedAt, stale: s.stale, builtAt: s.builtAt, recentDays: P.RECENT_DAYS,
        sourceIds: ['gdacs', 'usgs-earthquakes', 'cems-rapid-mapping'], disclaimer: DISCLAIMER, mappingCredit: mappingCredit(now),
      });
    } catch (e) { answerError(res, e); }
  });
  api.get('/hazards/country/:iso3', async (req, res) => {
    const iso = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso)) return res.status(400).json({ error: 'Use a three-letter country code' });
    try {
      const s = await hazardState();
      // A code that is neither a country the terminal knows nor one GDACS names is not a country:
      // answering "no alerts" for it would read as a statement about a place.
      if (!byIso3.has(iso) && !s.events.some((e) => e.countries.includes(iso))) return res.status(404).json({ error: `No country or territory has the code ${iso}` });
      const now = clock(); const history = historyOf();
      const list = P.forCountry(s.events, iso, now, P.COUNTRY_DAYS);
      const counts = { Red: 0, Orange: 0, Green: 0 } as Record<P.AlertLevel, number>;
      for (const e of list) counts[e.level]++;
      res.json({
        iso3: iso, country: countryView(iso), days: P.COUNTRY_DAYS, from: new Date(now - P.COUNTRY_DAYS * DAY).toISOString(), to: new Date(now).toISOString(),
        events: list.map((e) => eventView(e, s, now, history)), counts,
        mapping: s.mapping.filter((a) => a.countries.includes(iso)),
        mode: s.mode, complete: s.complete, parts: s.parts, coverage: coverageNote(s, P.COUNTRY_DAYS),
        fetchedAt: s.fetchedAt, stale: s.stale, sourceIds: ['gdacs', 'cems-rapid-mapping'], disclaimer: DISCLAIMER, mappingCredit: mappingCredit(now),
      });
    } catch (e) { answerError(res, e); }
  });
  // WHO's disease outbreak notices (server/outbreaks.ts): /api/outbreaks and /api/outbreaks/country/:iso3.
  registerOutbreakRoutes(api);
  if (opts.start !== false) startHazards();
}

let started = false;
/** A fingerprint of the list last announced to open pages, kept across restarts (so the first round after
 *  a restart is not "new information" when nothing changed). */
const SIG_KV = 'hazards:sig';
/** One round: rebuild, record changes, and tell open pages when the list changed. */
async function cycle(ctx: Partial<Pick<JobContext, 'lastSuccessAt' | 'gapMs'>> = {}): Promise<JobResult> {
  try {
    const s = await refresh();
    const r = afterRefresh(s, ctx);
    const sig = crypto.createHash('sha1').update(JSON.stringify(s.events.map((e) => [e.id, e.level, e.episodeLevel, e.episodeId, e.modified, e.current, !!e.exposure]).sort()) + s.mapping.length + s.mode + s.complete + s.blocks.held).digest('hex');
    const lastSig = kvGet<string | null>(SIG_KV, null);
    const changed = (lastSig !== null && sig !== lastSig) || r.recorded > 0;
    publishRun('hazards', changed);
    if (sig !== lastSig) kvSet(SIG_KV, sig);
    // The newest date is GDACS's (it updates alerts many times a day); Copernicus activations come only
    // with disasters, weeks apart, so theirs is named but not judged.
    const newest = s.events.map((e) => e.modified || e.to).filter(Boolean).sort().at(-1);
    const act = s.mapping.map((a) => a.activated).sort().at(-1);
    const u = s.unresolved;
    const notMatched = [u.gdacs.length ? `${u.gdacs.length} GDACS place${u.gdacs.length === 1 ? '' : 's'} (${u.gdacs.slice(0, 3).join('; ')})` : '', u.codes.length ? `GDACS codes ${u.codes.join(', ')}` : '', u.cems.length ? `${u.cems.length} Copernicus name${u.cems.length === 1 ? '' : 's'} (${u.cems.slice(0, 3).join('; ')})` : ''].filter(Boolean);
    return {
      detail: `${s.events.length} alerts held (${s.mode === 'api' ? 'event search' : 'RSS feeds only'}${s.complete ? ', complete' : ''})${s.stale ? '; older copy' : ''}${r.recorded ? `; ${r.recorded} new alert${r.recorded === 1 ? '' : 's'} recorded` : ''}${act ? `; newest Copernicus mapping ${act.slice(0, 10)}` : ''}${notMatched.length ? `; not matched to a country: ${notMatched.join(', ')}` : ''}`,
      fresh: !s.stale, fetchedAt: s.fetchedAt, newest, recorded: r.recorded, changed,
    };
  } catch (e: any) { console.warn('[hazards]', e?.message || e); publishRun('hazards', false); throw e; }
  finally {
    // The blocks of the 90-day list of Green alerts that are missing or due, in the background.
    void loadGreenBlocks().catch((e) => console.warn('[hazards] Green alert blocks:', e?.message || e));
  }
}
/** A search finished in the background: one more round shortly (several landing together make one).
 *  A build still under way (waiting on a slow feed, say) read the list before the search landed:
 *  the round waits for it to end and then builds again, rather than joining it (see the job). */
function landed() {
  if (!started) return;
  runJobSoon('hazards', 1000);
}
/** Refresh every 15 minutes; announce the list to open pages when it changed. */
export function startHazards() {
  if (started) return; started = true;
  registerJob({
    id: 'hazards', label: 'Disaster alerts (GDACS, Copernicus mapping)', group: 'world', everyMs: REFRESH_MS, firstDelayMs: 8000, priority: 1, sourceIds: ['gdacs', 'cems-rapid-mapping'],
    rhythm: 'GDACS updates alerts as events develop, many times a day; Copernicus maps when a disaster strikes', expectNewestDays: 3,
    run: async (ctx) => {
      if (ctx.reason === 'soon' && building) await building.then(() => undefined, () => undefined);
      return cycle(ctx);
    },
  });
  // WHO's disease outbreak notices and emergencies have jobs of their own (their rhythm is WHO's).
  startOutbreaks();
}

export const _test = {
  setNow: (ms: number | null) => { fixedNow = ms; },
  reset: () => { state = null; building = null; },
  refresh: (opts: { wait?: boolean } = { wait: true }) => refresh(opts),
  loadGreenBlocks, blocksKv: BLOCKS_KV, lastBlockError: () => blockError, resetBlockFailure: () => { blockFailedAt = 0; },
  setFirstBudget: (ms: number) => { firstBudgetMs = ms; },
  /** Turn the job (and the rounds that follow a landed search) on or off; nothing runs on a timer
   *  until the scheduler starts. */
  setStarted: (on: boolean) => { if (on) startHazards(); else { started = false; removeJob('hazards'); } },
  state: () => state,
  cycle,
};
