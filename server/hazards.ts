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
// when a copy is held (the copy is used while a fresh one loads), and the list is rebuilt when a
// search lands.
import type express from 'express';
import { cached, fetchJson, fetchText, nameProvider } from './cache.js';
import { registerOverlay, registerLayer, validLonLat, type MapPoint, type OverlayPayload } from './mapRegistry.js';
import { registerChangeKind, emitNew, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { byIso3, countryIdByName, stub } from './graph.js';
import * as P from './hazardParse.js';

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
const CEMS_LIST = 'https://mapping.emergency.copernicus.eu/activations/api/activations/?limit=50&offset=0';
/** Cache keys (stable, so a copy kept on disk serves when GDACS does not answer). */
export const GDACS_KEYS = {
  orangeRed: 'gdacs:api:orange-red', greenRecent: 'gdacs:api:green-recent', green90: 'gdacs:api:green-90d',
  rssEq: 'gdacs:rss:eq-3m', rssTc: 'gdacs:rss:tc-3m', rssCurrent: 'gdacs:rss:current', cems: 'cems:activations',
} as const;
const REFRESH_MS = 15 * 60_000;
/** A list older than three refreshes is shown as stale. */
const STALE_MS = 45 * 60_000;
/** Per request. The searches run in the background, so they may take their time; the feeds are files. */
const SEARCH_TIMEOUT_MS = 75_000;
const FEED_TIMEOUT_MS = 30_000;
/** A search copy up to TTL × (1 + this) old is used at once while a fresh one loads (one hour for
 *  the 15-minute lists): a busy event search never holds the list up. */
const SEARCH_GRACE = 3;
/** The first build waits this long for a search that has no copy yet, then goes on without it. */
let firstBudgetMs = 5000;
export const DISCLAIMER = 'GDACS alerts are automated estimates from computer models, made minutes to hours after an event starts. They can be wrong, and they do not replace official warnings from national authorities.';
export const MAPPING_CREDIT = `Copernicus Emergency Management Service On-Demand Mapping (© European Union, 2012–${new Date().getUTCFullYear()})`;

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

/** All pages of a GDACS search (100 events each, latest end date first), trimmed to what the parser
 *  reads. A failed page fails the whole search, so the previous complete copy stays in use. */
async function searchAll(types: string, levels: string, days: number, maxPages: number) {
  const now = clock(); const from = isoDay(now - days * DAY); const to = isoDay(now + DAY);
  const seen = new Set<string>(); const features: any[] = []; let pages = 0; let complete = false;
  for (let page = 1; page <= maxPages; page++) {
    let r: any;
    try { r = await fetchJson(`${GDACS_SEARCH}?eventlist=${types}&alertlevel=${levels}&fromDate=${from}&toDate=${to}&pageSize=100&pageNumber=${page}`, { Accept: 'application/json' }, SEARCH_TIMEOUT_MS); }
    catch (e: any) {
      const msg = String(e?.message || e);
      if (page > 1 && /^404\b/.test(msg)) { complete = true; break; }
      // When busy, GDACS answers 400 with its database driver's message after a minute.
      if (/Timeout expired|max pool size/i.test(msg)) throw new Error('GDACS’s event search is overloaded: it timed out waiting for its own database');
      throw e;
    }
    const feats: any[] | null = Array.isArray(r?.features) ? r.features : null;
    if (!feats) throw new Error('GDACS search answered without a list of events');
    pages++;
    for (const f of feats) { const k = `${f?.properties?.eventtype}${f?.properties?.eventid}`; if (!seen.has(k)) { seen.add(k); features.push(P.trimFeature(f)); } }
    if (feats.length < 100) { complete = true; break; }
  }
  return { from, to, pages, complete, features };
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
  /** Every alert of every level is held for the whole 90 days (all three searches are in hand, every
   *  page of them), so a country without one can be said to have had none. */
  complete: boolean;
  /** Which searches are in hand in full. */
  parts: { orangeRed: boolean; greenRecent: boolean; green90: boolean };
  /** Retrieval time of the copy the list is built on. */
  fetchedAt?: string;
  stale: boolean;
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
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); });
/** A read that has not answered within `ms` counts as still loading for this build (it goes on). */
const inTime = <T>(p: Promise<Got<T>>, ms: number | null): Promise<Got<T>> =>
  ms == null ? p : Promise.race([p, sleep(ms).then((): Got<T> => ({ ok: false, error: LOADING }))]);
/** A search that lands after the list was built without it (or with an older copy of it): the list is
 *  rebuilt a moment later, and open pages are told if it changed. */
const tracked = <T>(fetch: () => Promise<T>) => async () => { try { return await fetch(); } finally { setTimeout(landed, 50).unref?.(); } };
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
  const readRss = () => get(GDACS_KEYS.rssCurrent, 900, () => fetchText(GDACS_RSS('rss'), {}, FEED_TIMEOUT_MS));
  const early = !state || state.mode === 'rss' || state.stale || !state.parts.greenRecent ? readRss() : null;
  // Feeds first: they share www.gdacs.org's queue with the searches, and a busy search must not keep
  // them waiting. The searches start once the feeds are in, or after four seconds.
  const rssEqP = get(GDACS_KEYS.rssEq, 3600, () => fetchText(GDACS_RSS('rss_eq_3M'), {}, FEED_TIMEOUT_MS));
  const rssTcP = get(GDACS_KEYS.rssTc, 3600, () => fetchText(GDACS_RSS('rss_tc_3m'), {}, FEED_TIMEOUT_MS));
  const cemsP = get(GDACS_KEYS.cems, 3600, () => fetchJson(CEMS_LIST, { Accept: 'application/json' }, FEED_TIMEOUT_MS));
  await Promise.race([Promise.all([early, rssEqP, rssTcP]), sleep(opts.wait ? 0 : 4000)]);
  // The 90-day list of Green alerts is searched once a day (a day-old copy serves while the next
  // loads); the first one, many pages long, is not waited for.
  const first = !state && !opts.wait;
  const [orangeRed, greenRecent, green90] = await Promise.all([
    inTime(get(GDACS_KEYS.orangeRed, 900, tracked(() => searchAll('EQ;TC;FL;VO;DR;WF', 'Orange;Red', P.COUNTRY_DAYS, 5)), SEARCH_GRACE), first ? firstBudgetMs : null),
    inTime(get(GDACS_KEYS.greenRecent, 900, tracked(() => searchAll('EQ;TC;FL;VO;DR', 'Green', 3, 5)), SEARCH_GRACE), first ? firstBudgetMs : null),
    inTime(get(GDACS_KEYS.green90, 86400, tracked(() => searchAll('EQ;TC;FL;VO;DR', 'Green', P.COUNTRY_DAYS, 25)), 1), opts.wait ? null : 1500),
  ]);
  const [rssEq, rssTc, cems] = await Promise.all([rssEqP, rssTcP, cemsP]);
  // Without a recent copy of either search, the RSS list of current events fills in.
  const fallback = old(orangeRed) || old(greenRecent);
  const rssCurrent = fallback ? await (early || readRss()) : null;

  // Records that could not be read are counted per feed, and said on that feed's row.
  const skipped: Record<string, number> = {};
  const api: P.HazardEvent[] = [];
  for (const [id, g] of [['api-green-90d', green90], ['api-green', greenRecent], ['api-orange-red', orangeRed]] as const) if (g.ok) { const r = P.parseApiEvents((g.data as any)?.features, g.fetchedAt); api.push(...r.events); skipped[id] = r.skipped; }
  const rss: P.HazardEvent[] = [];
  for (const [id, g] of [['rss-eq', rssEq], ['rss-tc', rssTc], ['rss-current', rssCurrent]] as const) if (g?.ok) { const r = P.parseRssEvents(g.data, resolveCountry, g.fetchedAt); rss.push(...r.events); skipped[id] = r.skipped; }
  const now = clock();
  const events = P.mergeEvents(api, rss).map(fixIso).filter((e) => !P.isNoise(e) && (P.within(e, now, P.COUNTRY_DAYS) || P.isOngoing(e, now)));
  const mapping = cems.ok ? P.parseActivations(cems.data, resolveCountry).filter((a) => Date.parse(a.activated) >= now - P.COUNTRY_DAYS * DAY) : [];

  const core = orangeRed.ok ? orangeRed : rssCurrent?.ok ? rssCurrent : null;
  const count = (g: Got<any>) => (g.ok ? (g.data as any)?.features?.length : undefined);
  const s: HazardState = {
    builtAt: new Date().toISOString(), events, mapping,
    feeds: [
      feedOf('api-orange-red', 'GDACS event search: Orange and Red alerts, past 90 days', orangeRed, count(orangeRed)),
      feedOf('api-green', 'GDACS event search: Green alerts, past 3 days', greenRecent, count(greenRecent)),
      feedOf('api-green-90d', 'GDACS event search: Green alerts, past 90 days (daily)', green90, count(green90)),
      feedOf('rss-eq', 'GDACS RSS: Orange and Red earthquakes, past 3 months (exposure figures)', rssEq),
      feedOf('rss-tc', 'GDACS RSS: tropical cyclones, past 3 months (exposure figures)', rssTc),
      ...(rssCurrent ? [feedOf('rss-current', 'GDACS RSS: current events (read while the event search is unavailable or old)', rssCurrent)] : []),
      feedOf('cems', 'Copernicus EMS rapid-mapping activations', cems, mapping.length),
    ],
    mode: orangeRed.ok ? 'api' : 'rss',
    // Every level for the whole window: only then can a country be said to have had no alert.
    complete: whole(orangeRed) && whole(greenRecent) && whole(green90),
    parts: { orangeRed: whole(orangeRed), greenRecent: whole(greenRecent), green90: whole(green90) },
    fetchedAt: core?.ok ? core.fetchedAt : undefined,
    stale: !core || old(core),
  };
  if (!events.length && !orangeRed.ok && !rssCurrent?.ok) {
    if (state) return state; // keep showing what was there
    throw new Error(`GDACS did not answer: ${orangeRed.ok ? '' : orangeRed.error}${rssCurrent && !rssCurrent.ok ? `; RSS: ${rssCurrent.error}` : ''}`);
  }
  for (const f of s.feeds) if (skipped[f.id]) f.note = `${skipped[f.id]} record(s) could not be read and were left out`;
  state = s;
  return s;
}
/** One rebuild at a time. */
function refresh(opts?: { wait?: boolean }) {
  if (!building) building = build(opts).finally(() => { building = null; });
  return building;
}

export class StillLoading extends Error {}
/** The list for a request: what is held (refreshed in the background when old), or the first build
 *  if it finishes within a few seconds. */
export async function hazardState(waitMs = 10_000): Promise<HazardState> {
  if (state) { if (Date.now() - Date.parse(state.builtAt) > REFRESH_MS + 5 * 60_000) void (started ? cycle() : refresh().catch(() => {})); return state; }
  const p = refresh();
  const r = await Promise.race([p, sleep(waitMs).then(() => undefined)]);
  if (!r) throw new StillLoading('Disaster alerts are still loading from GDACS. Try again in a moment.');
  return r;
}

// ───────────────────────── Observed history and change feed ─────────────────────────
interface Seen { at: string; level: P.AlertLevel; episodeLevel?: P.AlertLevel; episode?: number }
/** How each listed alert's level changed while this terminal watched it (GDACS keeps no public
 *  history in its list, only the highest level and the latest update's). */
function recordHistory(list: P.HazardEvent[], at: string) {
  const h = kvGet<Record<string, Seen[]>>('hazards:history', {});
  const keep: Record<string, Seen[]> = {};
  for (const e of list) {
    const prev = h[e.id] || [];
    const last = prev.at(-1);
    keep[e.id] = !last || last.level !== e.level || last.episodeLevel !== e.episodeLevel ? [...prev, { at: e.modified || at, level: e.level, episodeLevel: e.episodeLevel, episode: e.episodeId }].slice(-12) : prev;
  }
  kvSet('hazards:history', keep);
  return keep;
}
const historyOf = () => kvGet<Record<string, Seen[]>>('hazards:history', {});

export function toChange(c: P.HazardChange, now: number): Change {
  const e = c.event;
  const what = `${P.displayTitle(e)} — ${P.placeText(e, 3)}`;
  const ex = P.exposureText(e.exposure);
  return {
    key: c.key, kind: 'hazard',
    entityIds: e.countries.map((iso) => byIso3.get(iso)).filter((x): x is string => !!x),
    title: c.upgrade ? `Disaster alert raised to ${c.level}${c.previous ? ` (was ${c.previous})` : ''}: ${what}` : `${c.level} disaster alert: ${what}`,
    detail: [P.dateText(e, now), e.severity ? P.tidySeverity(e.severity) : null, ex ? `${ex} (GDACS estimate)` : null, 'Automated estimate: follow official warnings.'].filter(Boolean).join(' · '),
    url: e.url, sourceId: 'gdacs', quality: 'estimate', importance: c.level === 'Red' ? 8 : 6,
    magnitude: P.LEVEL_RANK[c.level], grp: `hazard:${e.id}`, at: e.modified || e.to,
  };
}

/** After a refresh: new Orange and Red alerts and upgrades into the change feed (the first run only
 *  records what exists), the observed history, and the highest level seen per event. Only alerts
 *  GDACS issued or changed in the last three days count as news: an older alert that appears late
 *  (the event search coming back after an outage, say) is listed but not announced, and is
 *  remembered, so a routine update of it later (a drought re-assessed every ten days) is not news
 *  either. An upgrade has its own key, so it still is. */
export function afterRefresh(s: HazardState) {
  const now = clock();
  const list = s.events.filter((e) => P.keepForList(e, now));
  const { changes, peaks } = P.alertChanges(s.events, kvGet<Record<string, P.AlertLevel>>('hazards:peaks', {}), now);
  const held = new Set(s.events.map((e) => e.id));
  kvSet('hazards:peaks', Object.fromEntries(Object.entries(peaks).filter(([id]) => held.has(id))));
  recordHistory(list, s.builtAt);
  const quiet = new Set(kvGet<string[]>('hazards:quiet', []));
  const news: Change[] = [];
  for (const c of changes) {
    if (quiet.has(c.key)) continue;
    const fresh = Math.max(Date.parse(c.event.modified || '') || 0, Date.parse(c.event.to)) >= now - 3 * DAY;
    if (fresh) news.push(toChange(c, now)); else quiet.add(c.key);
  }
  kvSet('hazards:quiet', [...quiet].slice(-5000));
  return emitNew('gdacs-alerts', news);
}

registerChangeKind('hazard', 'Disaster alerts', '🌋');
nameProvider('gdacs', 'GDACS disaster alerts (event search and RSS)', 'gdacs');
nameProvider('cems', 'Copernicus EMS rapid mapping', 'cems-rapid-mapping');

// ───────────────────────── Views ─────────────────────────
const countryView = (iso: string) => { const id = byIso3.get(iso); const st = id ? stub(id) : undefined; return st ? { iso3: iso, id: st.id, name: st.name, flag: st.flag } : { iso3: iso }; };
/** What a page shows for an event: GDACS's fields plus the terminal's wording, its countries as
 *  entities, the satellite mapping that belongs to it and the levels seen here. */
export function eventView(e: P.HazardEvent, s: HazardState, now: number, history = historyOf()) {
  return {
    ...e, title: P.displayTitle(e), place: P.placeText(e, 3), dates: P.dateText(e, now), group: P.groupOf(e, now),
    ongoing: P.isOngoing(e, now), exposureText: P.exposureText(e.exposure) ?? null, evolution: P.evolutionText(e),
    seen: history[e.id] || [], countriesView: e.countries.map(countryView),
    mapping: P.mappingFor(e, s.mapping).map((a) => ({ code: a.code, name: a.name, url: a.url, activated: a.activated })),
    sourceId: 'gdacs',
  };
}
function coverageNote(s: HazardState, days: number) {
  if (s.mode === 'rss') return 'GDACS’s event search did not answer, so this comes from its RSS feeds: events going on now, and earthquakes and cyclones of the past three months. Recent forest-fire, volcano and flood alerts that have ended may be missing.';
  if (!s.complete) {
    const { orangeRed, greenRecent, green90 } = s.parts;
    const strong = orangeRed ? `Orange and Red alerts of the past ${days} days are complete. ` : `Orange and Red alerts of the past ${days} days may be incomplete (the search stopped at 500). `;
    if (greenRecent && !green90) return `${strong}Green alerts are complete for the past 3 days only: the 90-day list of Green alerts has not loaded yet.`;
    if (!greenRecent && green90) return `${strong}Green alerts of the last day or two may be missing: the latest list of Green alerts did not load.`;
    if (!greenRecent && !green90) return `${strong}Green alerts have not loaded: only those going on now are shown, from GDACS’s RSS feeds.`;
    return strong.trim();
  }
  return `Every Red, Orange and Green alert of the past ${days} days, except Green forest-fire notices, which are many and minor.`;
}

function toPoint(e: P.HazardEvent, now: number): MapPoint {
  const bits = [P.dateText(e, now), e.severity ? P.tidySeverity(e.severity) : null, P.exposureText(e.exposure) ? `${P.exposureText(e.exposure)} (GDACS estimate)` : null, P.evolutionText(e)];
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
    note: `${n('Red')} Red and ${n('Orange')} Orange alerts going on or updated in the past ${P.RECENT_DAYS} days, and ${n('Green')} Green alerts going on now. Green forest-fire notices are left out${unplaced ? `; ${unplaced} alert(s) without a position are listed on the page only` : ''}. ${s.mode === 'rss' ? 'GDACS’s event search did not answer: from its RSS feeds. ' : ''}Automated estimates that can be wrong; not a replacement for official warnings.`,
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
    detail[iso] = [...shown, more > 0 ? `${more} more ${strong.length ? 'Orange or Red' : 'Green'}` : null, strong.length && greens ? `${greens} Green` : null].filter(Boolean).join(' · ');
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
        mode: s.mode, complete: s.complete, coverage: coverageNote(s, P.RECENT_DAYS), feeds: s.feeds,
        fetchedAt: s.fetchedAt, stale: s.stale, builtAt: s.builtAt, recentDays: P.RECENT_DAYS,
        sourceIds: ['gdacs', 'usgs-earthquakes', 'cems-rapid-mapping'], disclaimer: DISCLAIMER, mappingCredit: MAPPING_CREDIT,
      });
    } catch (e) { answerError(res, e); }
  });
  api.get('/hazards/country/:iso3', async (req, res) => {
    const iso = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso)) return res.status(400).json({ error: 'Use a three-letter country code' });
    try {
      const s = await hazardState();
      const now = clock(); const history = historyOf();
      const list = P.forCountry(s.events, iso, now, P.COUNTRY_DAYS);
      const counts = { Red: 0, Orange: 0, Green: 0 } as Record<P.AlertLevel, number>;
      for (const e of list) counts[e.level]++;
      res.json({
        iso3: iso, country: countryView(iso), days: P.COUNTRY_DAYS, from: new Date(now - P.COUNTRY_DAYS * DAY).toISOString(), to: new Date(now).toISOString(),
        events: list.map((e) => eventView(e, s, now, history)), counts,
        mapping: s.mapping.filter((a) => a.countries.includes(iso)),
        mode: s.mode, complete: s.complete, coverage: coverageNote(s, P.COUNTRY_DAYS),
        fetchedAt: s.fetchedAt, stale: s.stale, sourceIds: ['gdacs', 'cems-rapid-mapping'], disclaimer: DISCLAIMER, mappingCredit: MAPPING_CREDIT,
      });
    } catch (e) { answerError(res, e); }
  });
  if (opts.start !== false) startHazards();
}

let started = false;
let lastSig = '';
/** One round: rebuild, record changes, and tell open pages when the list changed. */
async function cycle() {
  try {
    const s = await refresh();
    const r = afterRefresh(s);
    const sig = JSON.stringify(s.events.map((e) => [e.id, e.level, e.episodeLevel, e.episodeId, e.modified, e.current, !!e.exposure]).sort()) + s.mapping.length + s.mode + s.complete;
    publishRun('hazards', sig !== lastSig || r.recorded > 0);
    lastSig = sig;
  } catch (e: any) { console.warn('[hazards]', e?.message || e); publishRun('hazards', false); }
}
let landTimer: ReturnType<typeof setTimeout> | null = null;
/** A search finished in the background: one more round shortly (several landing together make one). */
function landed() {
  if (!started || landTimer) return;
  landTimer = setTimeout(() => { landTimer = null; void cycle(); }, 1000);
  landTimer.unref?.();
}
/** Refresh every 15 minutes; announce the list to open pages when it changed. */
export function startHazards() {
  if (started) return; started = true;
  setTimeout(cycle, 8000).unref();
  setInterval(cycle, REFRESH_MS).unref();
}

export const _test = {
  setNow: (ms: number | null) => { fixedNow = ms; },
  reset: () => { state = null; building = null; },
  refresh: (opts: { wait?: boolean } = { wait: true }) => refresh(opts),
  setFirstBudget: (ms: number) => { firstBudgetMs = ms; },
};
