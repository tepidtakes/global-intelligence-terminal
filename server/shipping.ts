// Shipping lanes and ports, from IMF PortWatch (public ArcGIS FeatureServer layers, no key, no log-in).
//
//   • Chokepoints: ships passing each of the 28 sea passages PortWatch tracks, per day and by vessel
//     type (Daily_Chokepoints_Data), at their locations (PortWatch_chokepoints_database). The terminal
//     works out the 7-day average, the same days a year earlier, the same calendar days of the fixed
//     reference period 2022–23 (before the Red Sea and Hormuz disruptions; see REFERENCE), the day a
//     fall below that level began, the daily average of the last full calendar year before the latest
//     day (see baselineYearOf) and a one-year 7-day moving average. Those are its own calculations
//     from PortWatch's daily counts.
//   • Disruptions: PortWatch's own register of events that affected ports and chokepoints
//     (portwatch_disruptions_database). It is shown as the register says, never explained by us.
//   • Ports: a country's ports with their shares of its sea trade (PortWatch_ports_database), and port
//     calls and estimated cargo tonnes over the last 28 days against the same days a year earlier
//     (Daily_Ports_Data, summed by the provider's own statistics queries).
// PortWatch counts ships from their AIS transponder signals, updates weekly (Tuesdays, about 11:20 UTC)
// 2–8 days behind, and revises earlier days. The shipping job reads each layer's edit date every hour
// (about 10 KB) and fetches the counts again only when PortWatch has edited the layer since the copy
// held. The layers are pinned by name: one that disappears is a failure (the Data page shows it, and a
// "source" change names any look-alike layers in PortWatch's directory), never a silent switch to
// another service. Nothing from PortWatch is stored in the repository.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import * as topojson from 'topojson-client';
import type { Router, Request, Response } from 'express';
import { cached, heldCopy, fetchJson, nameProvider, requireRows, NOT_MODIFIED, type Cached, type Conditional, type NotModified } from './cache.js';
import { registerOverlay, registerLayer, validLonLat, type MapPoint, type OverlayPayload } from './mapRegistry.js';
import { registerChangeKind, emitNew, recordChange, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob, jobStatus, type JobContext } from './schedule.js';
import { registerAuditCheck, CATEGORY_LABEL, type Issue } from './consistency.js';
import { getEntity, byCcn3, countryIdByName } from './graph.js';
import { LEVELS, REFERENCE_LEVELS, REFERENCE, REFERENCE_LABEL, REFERENCE_NAME, levelFor, fmtShips, fmtPct, type Level } from '../shared/shipping.js';
export { LEVELS, REFERENCE_LEVELS, REFERENCE, REFERENCE_LABEL, REFERENCE_NAME, levelFor, fmtShips, fmtPct, type Level };

export const PW_BASE = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';
export const PW_SITE = 'https://portwatch.imf.org/';
export const PW_LAYERS = {
  chokepointDays: 'Daily_Chokepoints_Data',
  chokepoints: 'PortWatch_chokepoints_database',
  portDays: 'Daily_Ports_Data',
  ports: 'PortWatch_ports_database',
  disruptions: 'portwatch_disruptions_database',
} as const;
/** The citations PortWatch's FAQ asks for, word for word. */
export const CITATION = 'Sources: Kpler; UN Global Platform; IMF PortWatch (portwatch.imf.org)';
export const DISRUPTION_CITATION = 'Sources: GDACS; IMF PortWatch';
export const SOURCE_ID = 'imf-portwatch';
export const DISRUPTION_SOURCE_ID = 'imf-portwatch-disruptions';

/** How long a page may use a copy before asking PortWatch again (the job keeps it younger: each hourly
 *  check that finds the layer unedited moves its retrieval time). */
const TTL = 12 * 3600;
const HOUR_MS = 3600_000;
/** The longer baseline: the last complete calendar year before the latest day PortWatch reports, worked
 *  out from the data at each fetch (so it moves on by itself on 1 January), always named with its year. */
export const baselineYearOf = (latest: string) => +latest.slice(0, 4) - 1;
/** The alert rule: a week's average (Monday to Sunday) 30% or more below the same days a year earlier…
 *  …for the first time after four weeks that were not (weekly counts at mid-size chokepoints swing by
 *  a quarter either way, so a fall is new only after a quiet spell)… */
export const ALERT_FALL_PCT = -30;
/** …and once more if that same fall deepens to half or more (the map's "down by half or more"). */
export const ALERT_DEEP_PCT = -50;
export const ALERT_QUIET_WEEKS = 4;
/** …reported in the latest complete week, or the week before (a refresh that was missed catches up,
 *  under the same key); after the terminal was off for longer, in every week since the last one it
 *  evaluated (kept in kv `shipping:lastWeek`), up to ALERT_EPISODE_WEEKS, marked as found late… */
export const ALERT_LOOKBACK = 2;
const LAST_WEEK_KV = 'shipping:lastWeek';
/** …for a fall that began at most this many weeks ago (an older one is followed no further). */
export const ALERT_EPISODE_WEEKS = 12;
const ALERT_WEEKS = ALERT_EPISODE_WEEKS + ALERT_QUIET_WEEKS;
/** …at a chokepoint that had at least this many ships a day then (below it a handful of ships either
 *  way swings the percentage). */
export const ALERT_MIN_SHIPS = 5;
/** A chokepoint's traffic falling (either rule, either step): a measured effect of a closure, a conflict or a disaster on trade. */
export const FALL_IMPORTANCE = 7;
/** The second rule, for falls a year earlier cannot show (a fresh collapse after a partial recovery when
 *  the same weeks a year earlier had already collapsed, as at Hormuz from March 2027): a sudden drop, a
 *  week's average 30% or more below the average of the four weeks before it, at a chokepoint that was
 *  already 30% or more below its 2022–23 level (see dropEpisodeAt). */
export const DROP_REF_WEEKS = 4;
/** Weeks of 7-day averages the rules read, the latest first (0 to 30). Deciding which rule an event
 *  belongs to looks further back than either rule alone: a drop followed at the first week of a
 *  year-earlier fall (up to week 11) may have begun 11 weeks before that (week 22), and needs its four
 *  weeks before and their own four weeks before (8 more). */
export const RULE_WEEKS = 2 * ALERT_EPISODE_WEEKS - 1 + 2 * DROP_REF_WEEKS;
/** Weeks whose same days a year earlier are needed: the year-earlier rule is asked about every week a
 *  drop can begin (up to week 11), and reads 16 weeks from there (0 to 26). */
const YEAR_WEEKS = ALERT_EPISODE_WEEKS - 1 + ALERT_WEEKS;
/** Days of daily chokepoint counts fetched before the latest date: a year of 7-day averages, the same
 *  days a year earlier, and the alert rules' earlier weeks with their own year-earlier weeks. Alert
 *  weeks end on the last Sunday, up to 6 days before the latest date; the oldest that needs a year
 *  earlier starts 7 × 27 − 1 days before that, and its year-earlier week a year and a day earlier still
 *  across a 29 February. */
export const FETCH_DAYS = 7 * YEAR_WEEKS + 367 + 6;
export const PORT_WINDOW_DAYS = 28;
/** The country layer leaves out countries with fewer port calls than this a year earlier. */
export const LAYER_MIN_CALLS = 30;
/** The latest day is normally 2 to 9 days old (data to Sunday, published on Tuesday); older than this
 *  means PortWatch has missed a weekly update, with a day's slack for a late one. */
export const OVERDUE_DAYS = 10;

export const KEYS = {
  chokepoints: 'portwatch:chokepoints',
  /** The reference period's counts by chokepoint and calendar day (read by the shipping job only). */
  reference: `portwatch:reference:${REFERENCE.years.join('-')}`,
  /** Older daily totals of the chokepoints whose fall below the reference level began before the counts held. */
  history: 'portwatch:history',
  disruptions: 'portwatch:disruptions',
  portsLatest: 'portwatch:ports:latest',
  portNames: 'portwatch:ports:names',
  countries: 'portwatch:ports:countries',
  country: (iso3: string) => `portwatch:ports:${iso3}`,
};

export type VesselKey = 'tanker' | 'container' | 'dry_bulk' | 'general_cargo' | 'roro';
export const VESSEL_TYPES: { key: VesselKey; field: string; label: string; short: string }[] = [
  { key: 'tanker', field: 'n_tanker', label: 'Tankers', short: 'tankers' },
  { key: 'container', field: 'n_container', label: 'Container ships', short: 'containers' },
  { key: 'dry_bulk', field: 'n_dry_bulk', label: 'Dry bulk carriers', short: 'dry bulk' },
  { key: 'general_cargo', field: 'n_general_cargo', label: 'General cargo ships', short: 'general cargo' },
  { key: 'roro', field: 'n_roro', label: 'Ro-ro ships (vehicles)', short: 'ro-ro' },
];
const VKEYS = VESSEL_TYPES.map((t) => t.key);

// ───────────────────────── Dates (UTC calendar days) ─────────────────────────
const DAY_MS = 86400_000;
const t0 = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(t0(s)) && new Date(t0(s)).toISOString().slice(0, 10) === s;
export const addDays = (d: string, n: number) => new Date(t0(d) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((t0(b) - t0(a)) / DAY_MS);
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** The same calendar day n years away; 29 February becomes the 28th in a year without one. */
export function shiftYears(d: string, n: number) {
  const y = +d.slice(0, 4) + n; const md = d.slice(5) === '02-29' && !leap(y) ? '02-28' : d.slice(5);
  return `${String(y).padStart(4, '0')}-${md}`;
}
/** The last Sunday on or before a day. Alert weeks run Monday to Sunday (ISO weeks), so a fall keeps
 *  one key whichever weekday PortWatch's latest day falls on. */
export function weekEnd(d: string) { const dow = (new Date(t0(d)).getUTCDay() + 6) % 7; return addDays(d, -((dow + 1) % 7)); }
/** ISO 8601 week, e.g. "2026-W47". */
export function isoWeek(d: string) {
  const dow = (t: number) => (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
  // A week belongs to the year of its Thursday; week 1 is the one with 4 January in it.
  const thu = t0(d) + (3 - dow(t0(d))) * DAY_MS;
  const y = new Date(thu).getUTCFullYear(); const jan4 = Date.UTC(y, 0, 4);
  const firstThu = jan4 + (3 - dow(jan4)) * DAY_MS;
  return `${y}-W${String(1 + Math.round((thu - firstThu) / (7 * DAY_MS))).padStart(2, '0')}`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "22 Nov 2026": the same in every locale, so labels and alert titles read the same everywhere. */
export const fmtDay = (d: string) => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
/** A provider date: "YYYY-MM-DD" (date-only fields) or epoch milliseconds (date fields), as a UTC day. */
export function dayOf(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) { const s = new Date(v).toISOString().slice(0, 10); return isDay(s) ? s : null; }
  if (typeof v === 'string' && isDay(v.slice(0, 10))) return v.slice(0, 10);
  return null;
}

// ───────────────────────── Numbers and words ─────────────────────────
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
/** Rounds half away from zero, so a fall and a rise of the same size read the same (−96.25 → −96.3). */
export const round = (v: number | null, dp = 2) => (v == null ? null : (Math.sign(v) * Math.round(Math.abs(v) * 10 ** dp)) / 10 ** dp);
/** Percent change; null when either side is missing or the earlier one is zero (no base to compare with). */
export function pctChange(now: number | null | undefined, before: number | null | undefined): number | null {
  if (now == null || before == null || !Number.isFinite(now) || !Number.isFinite(before) || !(before > 0)) return null;
  return ((now - before) / before) * 100;
}

// ───────────────────────── Talking to PortWatch's ArcGIS layers ─────────────────────────
export function queryUrl(layer: string, params: Record<string, string | number>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) q.set(k, String(v));
  q.set('f', 'json');
  return `${PW_BASE}/${layer}/FeatureServer/0/query?${q}`;
}
export const infoUrl = (layer: string) => `${PW_BASE}/${layer}/FeatureServer/0?f=json`;

/** A layer that is gone ("missing"), or that is there but refused a query ("refused"; since late
 *  November 2026 Daily_Chokepoints_Data answers every query with "Invalid URL" while its description
 *  still answers), or sent nothing readable ("empty"). */
export class LayerError extends Error {
  constructor(message: string, readonly layer: string, readonly kind: 'missing' | 'refused' | 'empty') { super(message); this.name = 'LayerError'; }
}
/** ArcGIS answers HTTP 200 with an `error` object when a layer is gone or a query is refused. */
export function checkArcgis(layer: string, j: any) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new LayerError(`PortWatch layer ${layer} sent an empty or unreadable answer`, layer, 'empty');
  if (j.error) {
    const e = j.error || {};
    const why = [e.message, ...(Array.isArray(e.details) ? e.details : [])].filter((x, i, a) => typeof x === 'string' && x && a.indexOf(x) === i).join(' ');
    const gone = e.code === 499 || /does not exist|inaccessible|not found/i.test(why);
    throw new LayerError(`PortWatch layer ${layer} ${gone ? 'is missing or inaccessible' : 'refused the query'} (ArcGIS ${e.code ?? 'error'}: ${why || 'no reason given'})`.slice(0, 300), layer, gone ? 'missing' : 'refused');
  }
  return j;
}
async function query(layer: string, params: Record<string, string | number>) {
  const j = checkArcgis(layer, await fetchJson(queryUrl(layer, params), {}, 30_000));
  if (!Array.isArray(j.features)) throw new Error(`PortWatch layer ${layer} answered without rows`);
  return j;
}
/** All pages of a query. The next page starts after the rows actually returned, so a layer whose
 *  record limit is lowered still gives every row. */
async function queryPaged(layer: string, params: Record<string, string | number>, pageSize: number, maxPages = 8) {
  const pages: any[] = []; let offset = 0;
  for (let i = 0; i < maxPages; i++) {
    const j = await query(layer, { ...params, resultOffset: offset, resultRecordCount: pageSize });
    pages.push(j);
    if (!j.exceededTransferLimit) return pages;
    if (!j.features.length) throw new Error(`PortWatch layer ${layer} said more rows follow but sent none`);
    offset += j.features.length;
  }
  throw new Error(`PortWatch layer ${layer} has more rows than this query expects (${maxPages} pages)`);
}
/** When the layer was last edited: the date PortWatch last updated it. */
export async function layerInfo(layer: string) {
  const j = checkArcgis(layer, await fetchJson(infoUrl(layer), {}, 30_000));
  return { name: j.name, type: j.type, maxRecordCount: j.maxRecordCount, editingInfo: j.editingInfo };
}
const stats = (list: [string, string, string][]) => JSON.stringify(list.map(([statisticType, onStatisticField, outStatisticFieldName]) => ({ statisticType, onStatisticField, outStatisticFieldName })));
const LATEST = stats([['max', 'date', 'latest']]);
const PORT_STATS = stats([['sum', 'portcalls', 'calls'], ['sum', 'import', 'imports'], ['sum', 'export', 'exports'], ['count', 'portcalls', 'days']]);
const DAY_FIELDS = ['date', 'portid', 'portname', 'n_total', ...VESSEL_TYPES.map((t) => t.field)];
const PORT_FIELDS = 'portid,portname,country,ISO3,lat,lon,share_country_maritime_import,share_country_maritime_export,LOCODE,pageid,industry_top1,industry_top2,industry_top3';

const rowsOf = (j: any): any[] => (Array.isArray(j?.features) ? j.features.map((f: any) => f?.attributes).filter((a: any) => a && typeof a === 'object') : []);
const rowsOfPages = (pages: any): any[] => (Array.isArray(pages) ? pages.flatMap(rowsOf) : rowsOf(pages));
/** The `latest` value of a max(date) statistics answer. */
export const latestOf = (j: any): string | null => dayOf(rowsOf(j)[0]?.latest);
export const editedOf = (info: any) => { const t = info?.editingInfo?.dataLastEditDate ?? info?.editingInfo?.lastEditDate; return typeof t === 'number' && Number.isFinite(t) ? new Date(t).toISOString() : null; };
/** The newest day a daily layer holds: its max(date) statistic or, where the layer refuses that query,
 *  its newest row by date (answered in the same form, `latest`, and marked `via`). */
export async function latestDay(layer: string) {
  try { return await query(layer, { where: '1=1', outStatistics: LATEST }); } catch (e) {
    if (!(e instanceof LayerError) || e.kind !== 'refused') throw e;
    const j = await query(layer, { where: '1=1', outFields: 'date', orderByFields: 'date DESC', resultRecordCount: 1, returnGeometry: 'false' });
    const d = dayOf(rowsOf(j)[0]?.date);
    if (!d) throw new LayerError(`PortWatch layer ${layer} refused its newest-date statistic and sent no dated row either`, layer, 'empty');
    return { features: [{ attributes: { latest: d } }], via: 'newest row' };
  }
}
/** The provider's own page for a chokepoint, port or event (ArcGIS Hub page ids). */
const pageUrl = (pageid: unknown) => (typeof pageid === 'string' && /^[0-9a-f]{32}$/.test(pageid) ? `${PW_SITE}pages/${pageid}` : undefined);

export interface ChokepointBundle { info: any; meta: any; latest: any; days: any[]; base: any; baseYear?: number; }
export async function fetchChokepoints(info?: any): Promise<ChokepointBundle> {
  info ??= await layerInfo(PW_LAYERS.chokepointDays);
  const meta = await query(PW_LAYERS.chokepoints, { where: '1=1', outFields: 'portid,portname,lat,lon,pageid,industry_top1,industry_top2,industry_top3', returnGeometry: 'false', orderByFields: 'portid ASC' });
  const latest = await latestDay(PW_LAYERS.chokepointDays);
  const last = latestOf(latest);
  if (!last) throw new Error(`PortWatch layer ${PW_LAYERS.chokepointDays} gave no latest date`);
  const first = addDays(last, -FETCH_DAYS);
  const days = await queryPaged(PW_LAYERS.chokepointDays, { where: `date >= DATE '${first}' AND date <= DATE '${last}'`, outFields: DAY_FIELDS.join(','), orderByFields: 'date ASC,portid ASC', returnGeometry: 'false' }, 10000);
  // An answer far short of what was asked for (an outage can answer with no rows and no error) is a
  // failure, never a new copy: the last good one stays in use, labelled with its date. Short means a
  // tenth or more of the days asked for, or of the chokepoints listed, have no count at all.
  const got = rowsOfPages(days);
  const daysGot = new Set(got.map((a) => dayOf(a.date)).filter((d): d is string => !!d && d >= first && d <= last));
  const idsGot = new Set(got.map((a) => (typeof a.portid === 'string' ? a.portid.trim() : '')).filter((id) => /^chokepoint\d+$/.test(id)));
  requireRows([...daysGot], Math.floor(0.9 * (FETCH_DAYS + 1)), `PortWatch’s daily chokepoint counts from ${fmtDay(first)} to ${fmtDay(last)}: days with a count`);
  requireRows([...idsGot], Math.floor(0.9 * parseMeta(meta).size), `PortWatch’s daily chokepoint counts: chokepoints with a count, of the ${parseMeta(meta).size} it lists`);
  const baseYear = baselineYearOf(last);
  const base = await query(PW_LAYERS.chokepointDays, {
    where: `date >= DATE '${baseYear}-01-01' AND date <= DATE '${baseYear}-12-31'`,
    outStatistics: stats([['avg', 'n_total', 'avg_total'], ...VESSEL_TYPES.map((t): [string, string, string] => ['avg', t.field, `avg_${t.key}`]), ['count', 'n_total', 'days']]),
    groupByFieldsForStatistics: 'portid',
  });
  return { info, meta, latest, days, base, baseYear };
}
/** A conditional fetcher for cached(): reads the layer's description (about 10 KB) and fetches the
 *  counts again only when PortWatch has edited the layer since the copy held (its edit date is kept with
 *  the copy, in its Last-Modified slot), or when the copy was made for another `shape` (what this code
 *  asks for, such as the span of days: after an upgrade that needs more days, the next check fetches
 *  them instead of waiting for PortWatch's next weekly edit). An unedited layer moves the copy's
 *  retrieval time only. */
export function ifEdited<T>(layer: string, fetch: (info: any) => Promise<T>, shape = '') {
  return async (v?: Conditional): Promise<T | NotModified> => {
    const info = await layerInfo(layer);
    const edited = editedOf(info);
    const stamp = edited ? `${edited}${shape}` : null;
    if (v) v.next = { lastModified: stamp || undefined };
    if (stamp && v?.lastModified === stamp) return NOT_MODIFIED;
    return fetch(info);
  };
}
/** The shape of the counts copy: the days fetched before the latest (a copy made for fewer is fetched again). */
export const CHOKEPOINT_SHAPE = ` (${FETCH_DAYS} days)`;
export const fetchChokepointsIfEdited = ifEdited(PW_LAYERS.chokepointDays, fetchChokepoints, CHOKEPOINT_SHAPE);

// ───────────────────────── The reference period (2022–23) ─────────────────────────
/** The reference period's counts as the shipping job keeps them, from PortWatch's own statistics
 *  queries: per chokepoint, [days counted, ships, tankers, container ships, dry bulk, general cargo,
 *  ro-ro] over the reference years (`totals`, also the fingerprint that shows whether PortWatch revised
 *  them), and the same sums for each calendar day ("MM-DD") over those years (`byDay`). */
export interface ReferenceCopy { years: number[]; totals: Record<string, number[]>; byDay: Record<string, Record<string, number[]>>; }
const REF_FIELDS: [string, string][] = [['n_total', 'total'], ...VESSEL_TYPES.map((t): [string, string] => [t.field, t.key])];
const REF_STATS = stats([...REF_FIELDS.map(([f, k]): [string, string, string] => ['sum', f, `s_${k}`]), ['count', 'n_total', 'days']]);
const inReference = () => `year IN (${REFERENCE.years.join(', ')})`;
/** The calendar days are asked for in two halves of the year: all of them in one answer would pass the
 *  layer's record limit (28 chokepoints × 365 days > 10,000). */
const HALVES = [{ where: 'month <= 6', label: 'January to June', days: 181 }, { where: 'month >= 7', label: 'July to December', days: 184 }];
const isChokepointId = (id: unknown): id is string => typeof id === 'string' && /^chokepoint\d{1,3}$/.test(id);
const refRow = (a: any): number[] | null => {
  const days = count(a?.days); if (!days) return null;
  const out = [days];
  for (const [, k] of REF_FIELDS) { const v = count(a[`s_${k}`]); if (v == null) return null; out.push(v); }
  return out;
};
/** The reference years' totals by chokepoint: one request, one row per chokepoint. */
export const fetchReferenceTotals = () => query(PW_LAYERS.chokepointDays, { where: inReference(), outStatistics: REF_STATS, groupByFieldsForStatistics: 'portid', orderByFields: 'portid ASC' });
export function parseReferenceTotals(j: any) {
  const out: Record<string, number[]> = {};
  for (const a of rowsOf(j)) { const id = typeof a.portid === 'string' ? a.portid.trim() : ''; const r = refRow(a); if (isChokepointId(id) && r && !out[id]) out[id] = r; }
  return out;
}
/** A short fingerprint of the reference years' totals: it changes whenever PortWatch revises a day of them. */
export const referenceFingerprint = (totals: Record<string, number[]>) => crypto.createHash('sha1').update(JSON.stringify(Object.keys(totals).sort().map((id) => [id, ...totals[id]]))).digest('hex').slice(0, 16);
/** The reference years' sums for every chokepoint and calendar day: two requests. */
export async function fetchReferenceDays() {
  const out: any[] = [];
  for (const h of HALVES) out.push(await query(PW_LAYERS.chokepointDays, { where: `${inReference()} AND ${h.where}`, outStatistics: REF_STATS, groupByFieldsForStatistics: 'portid,month,day', orderByFields: 'portid ASC,month ASC,day ASC' }));
  return out;
}
/** The two answers by calendar day as one table. An answer that was cut off, that leaves out a
 *  chokepoint the totals name, or that has far fewer days than a year is a failure, so the last good
 *  copy stays in use, labelled with its date. */
export function parseReferenceDays(halves: any[], totals: Record<string, number[]>, minIds = 1) {
  const ids = Object.keys(totals);
  requireRows(ids, minIds, `PortWatch’s ${REFERENCE_LABEL} totals by chokepoint`);
  const byDay: Record<string, Record<string, number[]>> = {};
  HALVES.forEach((h, i) => {
    const j = halves?.[i];
    if (j?.exceededTransferLimit) throw new Error(`PortWatch cut off its ${REFERENCE_LABEL} counts for ${h.label} (more rows than one answer holds)`);
    const rows = rowsOf(j);
    requireRows(rows, Math.floor(ids.length * h.days * 0.9), `PortWatch’s ${REFERENCE_LABEL} counts by calendar day, ${h.label}`);
    const seen = new Set<string>();
    for (const a of rows) {
      const id = typeof a.portid === 'string' ? a.portid.trim() : ''; const m = Number(a.month), d = Number(a.day); const r = refRow(a);
      if (!isChokepointId(id) || !r || !Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1 || d > 31) continue;
      (byDay[id] ||= {})[`${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`] ??= r;
      seen.add(id);
    }
    const left = ids.filter((id) => !seen.has(id));
    if (left.length) throw new Error(`PortWatch’s ${REFERENCE_LABEL} counts for ${h.label} leave out ${left.length} chokepoint${left.length === 1 ? '' : 's'} (${left.slice(0, 3).join(', ')})`);
  });
  return byDay;
}
/** What the last check of the reference counts did, for the job's detail and the page. */
export interface ReferenceCheck { at: string; requests: number; outcome: 'unedited' | 'unchanged' | 'read' | 'revised' | 'failed'; error?: string; }
let referenceCheck: ReferenceCheck | null = null;
/** A conditional fetcher for the reference copy. PortWatch rebuilds the daily layer every week, so its
 *  edit date cannot show whether the reference years changed: when it has not moved since the copy was
 *  last confirmed (kept in the copy's Last-Modified slot) nothing is sent; when it has, the totals by
 *  chokepoint are read (one request) and compared with the copy's fingerprint (kept in the ETag slot);
 *  only when they differ are the counts by calendar day read again (two more requests). */
export function referenceIfRevised(edited: string | null, minIds = 1) {
  return async (v?: Conditional): Promise<ReferenceCopy | NotModified> => {
    const at = new Date().toISOString();
    if (v?.etag && edited && v.lastModified === edited) { v.next = { etag: v.etag, lastModified: edited }; referenceCheck = { at, requests: 0, outcome: 'unedited' }; return NOT_MODIFIED; }
    const totals = parseReferenceTotals(await fetchReferenceTotals());
    requireRows(Object.keys(totals), minIds, `PortWatch’s ${REFERENCE_LABEL} totals by chokepoint`);
    const fp = referenceFingerprint(totals);
    if (v) v.next = { etag: fp, lastModified: edited || undefined };
    if (v?.etag === fp) { referenceCheck = { at, requests: 1, outcome: 'unchanged' }; return NOT_MODIFIED; }
    const byDay = parseReferenceDays(await fetchReferenceDays(), totals, minIds);
    referenceCheck = { at, requests: 3, outcome: v?.etag ? 'revised' : 'read' };
    return { years: [...REFERENCE.years], totals, byDay };
  };
}

/** Older daily totals of the chokepoints whose fall below the reference level began before the counts
 *  held (`totals[id][i]` is the count on day `from` + i; null when PortWatch has none). */
export interface HistoryCopy { edited: string | null; from: string; to: string; ids: string[]; totals: Record<string, (number | null)[]>; }
/** Where the older read starts. A fall below the reference level that is still going on cannot cover the
 *  same calendar day in every reference year (each count would be below their average), so it began on or
 *  after 1 January of the second reference year; the read starts a week earlier, for the first 7-day average. */
export const historyFrom = () => addDays(`${REFERENCE.years[1] ?? REFERENCE.years[0] + 1}-01-01`, -7);
/** The total ships a day of some chokepoints between two days: one request (a few thousand rows, ids and
 *  totals only). An answer with far fewer days than asked for is a failure. */
export async function fetchHistory(ids: string[], from: string, to: string, edited: string | null): Promise<HistoryCopy> {
  const want = [...new Set(ids)].filter(isChokepointId).sort(byNumber);
  if (!want.length || !isDay(from) || !isDay(to) || to < from) throw new Error('No chokepoint or days to read');
  const pages = await queryPaged(PW_LAYERS.chokepointDays, { where: `portid IN (${want.map((id) => `'${id}'`).join(', ')}) AND date >= DATE '${from}' AND date <= DATE '${to}'`, outFields: 'date,portid,n_total', orderByFields: 'date ASC,portid ASC', returnGeometry: 'false' }, 10000, 6);
  const len = daysBetween(from, to) + 1; const totals: Record<string, (number | null)[]> = {};
  for (const id of want) totals[id] = new Array(len).fill(null);
  let got = 0;
  for (const a of rowsOfPages(pages)) {
    const d = dayOf(a.date); const id = typeof a.portid === 'string' ? a.portid.trim() : '';
    if (!d || !totals[id] || d < from || d > to) continue;
    const i = daysBetween(from, d); const v = count(a.n_total);
    if (totals[id][i] == null && v != null) { totals[id][i] = v; got++; }
  }
  const min = Math.floor(want.length * len * 0.9);
  if (got < min) throw new Error(`PortWatch’s daily totals from ${fmtDay(from)} to ${fmtDay(to)}: only ${got} days, fewer than the ${min} expected; the last good copy stays in use`);
  return { edited, from, to, ids: want, totals };
}
/** Every port's id, name and country (about 2,000 rows), to name the ports the register affects. */
export const PORT_NAMES_TTL = 7 * 86400;
export const fetchPortNames = () => queryPaged(PW_LAYERS.ports, { where: '1=1', outFields: 'portid,portname,ISO3', returnGeometry: 'false', orderByFields: 'portid ASC' }, 1000, 6);
export function parsePortNames(pages: any) {
  const out = new Map<string, { name: string; iso3: string | null }>();
  for (const a of rowsOfPages(pages)) {
    const id = typeof a.portid === 'string' ? a.portid.trim() : '';
    if (!id || out.has(id) || typeof a.portname !== 'string' || !a.portname.trim()) continue;
    out.set(id, { name: a.portname.trim(), iso3: typeof a.ISO3 === 'string' && /^[A-Z]{3}$/.test(a.ISO3) ? a.ISO3 : null });
  }
  return out;
}
export async function fetchDisruptions(info?: any) {
  info ??= await layerInfo(PW_LAYERS.disruptions);
  const events = await queryPaged(PW_LAYERS.disruptions, { where: '1=1', outFields: 'eventid,eventtype,eventname,htmlname,alertlevel,country,fromdate,todate,severitytext,editdate,affectedports,n_affectedports,pageid', orderByFields: 'fromdate DESC', returnGeometry: 'false' }, 2000);
  return { info, events };
}
export const fetchDisruptionsIfEdited = ifEdited(PW_LAYERS.disruptions, fetchDisruptions);
// The port windows are counted back from this date, so it is never taken from an expired copy (no grace).
const portsLatest = () => cached(KEYS.portsLatest, TTL, () => latestDay(PW_LAYERS.portDays), { grace: 0 });
/** The last 28 days of port data, and the same calendar days a year earlier. */
export function portWindows(last: string) {
  const from = addDays(last, -(PORT_WINDOW_DAYS - 1));
  return { from, to: last, beforeFrom: shiftYears(from, -1), beforeTo: shiftYears(last, -1) };
}
const portAgg = (where: string, by: string) => queryPaged(PW_LAYERS.portDays, { where, outStatistics: PORT_STATS, groupByFieldsForStatistics: by, orderByFields: `${by} ASC` }, 1000);
const inWindow = (from: string, to: string) => `date >= DATE '${from}' AND date <= DATE '${to}'`;
export async function fetchCountry(iso3: string) {
  if (!/^[A-Z]{3}$/.test(iso3)) throw new Error('A country is three capital letters');
  const latest = (await portsLatest()).data; const last = latestOf(latest);
  if (!last) throw new Error(`PortWatch layer ${PW_LAYERS.portDays} gave no latest date`);
  const w = portWindows(last);
  const db = await queryPaged(PW_LAYERS.ports, { where: `ISO3 = '${iso3}'`, outFields: PORT_FIELDS, returnGeometry: 'false', orderByFields: 'portid ASC' }, 1000);
  const now = await portAgg(`ISO3 = '${iso3}' AND ${inWindow(w.from, w.to)}`, 'portid');
  const before = await portAgg(`ISO3 = '${iso3}' AND ${inWindow(w.beforeFrom, w.beforeTo)}`, 'portid');
  return { latest, db, now, before };
}
export async function fetchCountries() {
  const latest = (await portsLatest()).data; const last = latestOf(latest);
  if (!last) throw new Error(`PortWatch layer ${PW_LAYERS.portDays} gave no latest date`);
  const w = portWindows(last);
  return { latest, now: await portAgg(inWindow(w.from, w.to), 'ISO3'), before: await portAgg(inWindow(w.beforeFrom, w.beforeTo), 'ISO3') };
}

// ───────────────────────── Disruption register ─────────────────────────
const TYPE_LABEL: Record<string, string> = { EQ: 'Earthquake', TC: 'Tropical cyclone', FL: 'Flood', DR: 'Drought', VO: 'Volcano', WF: 'Wildfire', OT: 'Other event' };
const ALERT_LABEL: Record<string, string> = { RED: 'Red', ORANGE: 'Orange', GREEN: 'Green' };
export interface Disruption {
  id: string; type: string; typeLabel: string; name: string; title: string; alert: string; alertLabel: string;
  from: string | null; to: string | null; noEnd: boolean; where: string | null; severity: string | null;
  affected: string[]; nAffected: number | null; chokepoints: string[]; url?: string; edited: string | null;
  /** The affected ports PortWatch's port list names (others are only counted). */
  ports: { id: string; name: string; iso3: string | null }[];
}
/** The register's events, newest first. Rows without an id or a name are skipped. With the port list,
 *  affected ports are named. */
export function parseDisruptions(bundle: any, portNames?: Map<string, { name: string; iso3: string | null }> | null): Disruption[] {
  const out = new Map<string, Disruption>();
  for (const a of rowsOfPages(bundle?.events)) {
    const id = a.eventid != null ? String(a.eventid) : ''; const name = typeof a.eventname === 'string' ? a.eventname.trim() : '';
    if (!id || !name || out.has(id)) continue;
    const affected = typeof a.affectedports === 'string' ? a.affectedports.split(/[;,]\s*/).map((s: string) => s.trim()).filter((s: string) => /^[a-z]+\d+$/i.test(s)) : [];
    const type = typeof a.eventtype === 'string' ? a.eventtype.toUpperCase() : '';
    const alert = typeof a.alertlevel === 'string' ? a.alertlevel.toUpperCase() : '';
    const from = dayOf(a.fromdate); const to = dayOf(a.todate);
    out.set(id, {
      id, type, typeLabel: TYPE_LABEL[type] || (type ? `Type ${type}` : 'Not given'), name,
      title: typeof a.htmlname === 'string' && a.htmlname.trim() ? a.htmlname.trim() : name,
      alert, alertLabel: ALERT_LABEL[alert] || alert || 'Not given', from, to, noEnd: !to,
      where: typeof a.country === 'string' && a.country.trim() ? a.country.trim() : null,
      severity: typeof a.severitytext === 'string' && a.severitytext.trim() ? a.severitytext.trim() : null,
      affected, nAffected: count(a.n_affectedports) ?? (affected.length || null), chokepoints: affected.filter((p: string) => /^chokepoint\d+$/.test(p)),
      url: pageUrl(a.pageid), edited: typeof a.editdate === 'number' && Number.isFinite(a.editdate) ? new Date(a.editdate).toISOString() : null,
      ports: affected.flatMap((p: string) => { const n = portNames?.get(p); return n ? [{ id: p, ...n }] : []; }),
    });
  }
  return [...out.values()].sort((x, y) => (y.from || '').localeCompare(x.from || ''));
}
export function registerStatus(bundle: any, events: Disruption[]) {
  const edits = events.map((e) => e.edited).filter(Boolean).sort() as string[];
  return { count: events.length, lastEdited: editedOf(bundle?.info) || edits.at(-1) || null, newest: events.find((e) => e.from)?.from || null };
}
/** The register events announced as changes: every "other event" (OT: a closure, a conflict, a strike,
 *  a collapse; HORMUZ-26 is one) and every Red alert that names ports or chokepoints. */
export const announcedEvent = (e: Disruption) => !!e.from && (e.type === 'OT' || (e.alert === 'RED' && e.affected.length > 0));
/** "HORMUZ-26 (red alert, from 1 Mar 2026, no end date)": the register's own words and dates. */
export const eventText = (e: Disruption) => `${e.name} (${e.alertLabel.toLowerCase()} alert, from ${e.from ? fmtDay(e.from) : 'an unknown date'}${e.noEnd ? ', no end date' : ` to ${fmtDay(e.to!)}`})`;

// ───────────────────────── Chokepoints ─────────────────────────
type Counts = { total: number | null } & Record<VesselKey, number | null>;
export interface WindowStat { from: string; to: string; span: number; days: number; avg: number | null; byType: Record<VesselKey, number | null>; }
export interface ChokepointSummary {
  id: string; name: string; lat?: number; lon?: number; url: string;
  latestDate: string; week: WindowStat; yearAgo: WindowStat;
  changePct: number | null; changeByType: Record<VesselKey, number | null>;
  baseline: { year: number; avg: number | null; byType: Record<VesselKey, number | null>; days: number } | null;
  vsBaselinePct: number | null; level: Level;
  /** Fewer than ALERT_MIN_SHIPS ships a day a year earlier: a few ships either way swing the percentage. */
  fewShips: boolean;
  /** The same 7 calendar days in the reference years (REFERENCE), averaged: the level before the
   *  disruptions. Null when the reference counts are not held, or a day of them is missing. */
  reference: ReferenceStat | null;
  vsReferencePct: number | null;
  /** The level of the change on the reference period: what the map's default colours show. */
  referenceLevel: Level;
  /** Fewer than ALERT_MIN_SHIPS ships a day in the reference days. */
  referenceFew: boolean;
  /** When the current fall below the reference level began (see BELOW_RULE); null when the latest 7 days
   *  are not 15% or more below it. `known` is false when the fall goes back past the counts the terminal
   *  holds (the date is then the earliest held, and the fall began before it). */
  belowSince: { from: string; known: boolean } | null;
  /** The 7-day average every 7 days for the last year, ending on the latest date (dates: `sparkDates`). */
  spark: (number | null)[];
  industries: string[];
  /** Register events that name this chokepoint, newest first. */
  events: Disruption[];
}
/** The reference level of a week: its calendar days matched with the same days of every reference year. */
export interface ReferenceStat {
  avg: number | null; byType: Record<VesselKey, number | null>;
  /** Day counts averaged (14 for a week of 2022–23) and the calendar days they cover (6 when the week has a 29 February). */
  days: number; calendarDays: number;
}
/** One alert week (Monday to Sunday), latest first: its average, the same days a year earlier and the
 *  change, and the 2022–23 level of the same calendar days (null when the reference counts are not held). */
export interface RuleWeek { to: string; avg: number | null; before: number | null; pct: number | null; ref: number | null; }
interface Computed extends ChokepointSummary {
  weeks: RuleWeek[];
  /** The fall below the reference level reaches back past the first full week of the daily counts held:
   *  the job reads this chokepoint's older totals, and reads them again after each weekly edit (see
   *  fetchHistory and refreshHistory). */
  needsHistory: boolean;
}
export interface ChokepointView {
  latestDate: string; start: string; dataUpdated: string | null; sparkDates: string[];
  /** The first day the counts copy holds (normally `start`; later for a copy fetched for fewer days, whose
   *  earlier days are not held, which is not the same as PortWatch having no count for them). */
  heldFrom: string;
  /** The calendar year of the longer baseline: the year before the latest day's (see baselineYearOf). */
  baseYear: number;
  chokepoints: ChokepointSummary[]; counts: Record<Level, number>; rows: { read: number; skipped: number; duplicates: number };
  /** Chokepoints by level of the change on the reference period. */
  referenceCounts: Record<Level, number>;
  /** Whether the reference counts were held when this view was built. */
  hasReference: boolean;
  /** Internal: aligned daily counts per chokepoint, for the one-chokepoint series, and the reference
   *  counts by calendar day. */
  series: Map<string, (Counts | undefined)[]>; computed: Computed[];
  referenceDays: Map<string, Record<string, number[]>>; referenceYears: number;
}

/** Daily rows by chokepoint, aligned to days from `start`. Rows with no valid date or id, or outside
 *  the range, are skipped; a second row for the same day is ignored. Negative counts are missing. */
export function alignDays(pages: any[], start: string, end: string) {
  const len = daysBetween(start, end) + 1;
  const byPort = new Map<string, (Counts | undefined)[]>(); const names = new Map<string, string>();
  let read = 0, skipped = 0, duplicates = 0;
  for (const a of rowsOfPages(pages)) {
    read++;
    const d = dayOf(a.date); const id = typeof a.portid === 'string' ? a.portid.trim() : '';
    if (!d || !id || d < start || d > end) { skipped++; continue; }
    let arr = byPort.get(id); if (!arr) byPort.set(id, arr = new Array(len));
    const i = daysBetween(start, d);
    if (arr[i]) { duplicates++; continue; }
    const c = { total: count(a.n_total) } as Counts;
    for (const t of VESSEL_TYPES) c[t.key] = count(a[t.field]);
    arr[i] = c;
    if (typeof a.portname === 'string' && a.portname.trim() && !names.has(id)) names.set(id, a.portname.trim());
  }
  return { byPort, names, read, skipped, duplicates };
}
/** The average day over [from, to], only when every day in it has a count (else null). */
export function windowStat(arr: (Counts | undefined)[] | undefined, start: string, from: string, to: string): WindowStat {
  const span = daysBetween(from, to) + 1;
  const avgOf = (k: 'total' | VesselKey) => {
    let s = 0; let n = 0;
    for (let i = 0; i < span; i++) { const v = arr?.[daysBetween(start, addDays(from, i))]?.[k]; if (v != null) { s += v; n++; } }
    return { avg: n === span && span > 0 ? s / span : null, n };
  };
  const total = avgOf('total');
  const byType = {} as Record<VesselKey, number | null>;
  for (const k of VKEYS) byType[k] = avgOf(k).avg;
  return { from, to, span, days: total.n, avg: total.avg, byType };
}
/** Trailing n-day moving average at each index from `first` to the end (null until n days are there). */
export function movingAverage(arr: (Counts | undefined)[] | undefined, key: 'total' | VesselKey, first: number, n = 7): (number | null)[] {
  const out: (number | null)[] = [];
  const len = arr?.length ?? 0;
  for (let i = first; i < len; i++) {
    let s = 0; let ok = i - n + 1 >= 0;
    for (let j = i - n + 1; ok && j <= i; j++) { const v = arr![j]?.[key]; if (v == null) ok = false; else s += v; }
    out.push(ok ? s / n : null);
  }
  return out;
}
function parseBaseline(j: any) {
  const out = new Map<string, { avg: number | null; byType: Record<VesselKey, number | null>; days: number }>();
  for (const a of rowsOf(j)) {
    const id = typeof a.portid === 'string' ? a.portid : ''; const days = count(a.days) ?? 0;
    if (!id || !days) continue;
    const byType = {} as Record<VesselKey, number | null>;
    for (const k of VKEYS) byType[k] = count(a[`avg_${k}`]);
    out.set(id, { avg: count(a.avg_total), byType, days });
  }
  return out;
}
function parseMeta(j: any) {
  const out = new Map<string, { name: string; lat?: number; lon?: number; url: string; industries: string[] }>();
  for (const a of rowsOf(j)) {
    const id = typeof a.portid === 'string' ? a.portid.trim() : '';
    if (!/^chokepoint\d+$/.test(id)) continue;
    const ok = validLonLat(a.lon, a.lat);
    out.set(id, { name: typeof a.portname === 'string' && a.portname.trim() ? a.portname.trim() : id, lat: ok ? a.lat : undefined, lon: ok ? a.lon : undefined,
      url: pageUrl(a.pageid) || PW_SITE, industries: [a.industry_top1, a.industry_top2, a.industry_top3].filter((x) => typeof x === 'string' && x.trim()) });
  }
  return out;
}
const byNumber = (a: string, b: string) => (Number(a.replace(/\D/g, '')) || 0) - (Number(b.replace(/\D/g, '')) || 0);

/** The reference copy's counts by chokepoint and calendar day, checked (a malformed copy counts as none). */
function parseReference(r: ReferenceCopy | null | undefined) {
  const out = new Map<string, Record<string, number[]>>();
  if (!r || !Array.isArray(r.years) || !r.years.length || !r.byDay || typeof r.byDay !== 'object') return { days: out, years: 0 };
  for (const [id, days] of Object.entries(r.byDay)) if (isChokepointId(id) && days && typeof days === 'object') out.set(id, days);
  return { days: out, years: r.years.length };
}
/** The reference level of the days from `from` to `to`: each calendar day is matched with the same day
 *  of every reference year, and all those counts are averaged (14 counts for a week, with 2022 and 2023).
 *  29 February has no match in a reference year and is left out (the window's other days are averaged).
 *  Null unless every matched day has a count in every reference year: a missing day is never guessed. */
export function referenceWindow(byDay: Record<string, number[]> | undefined, years: number, from: string, to: string): ReferenceStat | null {
  if (!byDay || !years) return null;
  const sums = new Array(1 + VKEYS.length).fill(0); let n = 0, calendarDays = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const md = d.slice(5); if (md === '02-29') continue;
    const g = byDay[md]; if (!g || g[0] !== years) return null;
    calendarDays++; n += g[0];
    for (let i = 0; i < sums.length; i++) sums[i] += g[i + 1];
  }
  if (!n) return null;
  return { avg: sums[0] / n, byType: Object.fromEntries(VKEYS.map((k, i) => [k, sums[i + 1] / n])) as Record<VesselKey, number | null>, days: n, calendarDays };
}
/** "Below the reference level": the 7-day average 15% or more below it, judged on the change as written,
 *  like the colours (−14.8% is written −15% and counts). */
export const BELOW_PCT = -15;
export const isBelow = (avg: number | null | undefined, ref: number | null | undefined) => { const l = levelFor(round(pctChange(avg, ref), 1)); return l === 'down50' || l === 'down15'; };
/** The rule for "below its 2022–23 level since": the first day of the current unbroken run of days, up
 *  to the latest, whose 7-day average was below the reference level of the same 7 calendar days (see
 *  isBelow). A day without a full 7-day count or without a reference level ends the run. `totals[i]` is
 *  the count on `dates[i]`; days before `first` are not held, so a run that reaches them is `known: false`. */
export function belowSince(totals: (number | null | undefined)[], dates: string[], refAt: (i: number) => number | null, first = 0): { from: string; known: boolean; index: number } | null {
  let from = -1; let i = totals.length - 1; let known = true;
  for (; ; i--) {
    if (i - 6 < first) { known = false; break; }
    let s = 0; let ok = true;
    for (let j = i - 6; j <= i && ok; j++) { const v = totals[j]; if (v == null) ok = false; else s += v; }
    const ref = ok ? refAt(i) : null;
    if (!ok || ref == null || !isBelow(s / 7, ref)) break;
    from = i;
  }
  return from < 0 ? null : { from: dates[from], known, index: from };
}
export interface BuildExtras { reference?: ReferenceCopy | null; history?: HistoryCopy | null; }

/** Everything the page, the map and the alert rules need, from one copy of the provider's answers (and,
 *  when held, the reference counts and the older daily totals). */
export function buildChokepoints(b: ChokepointBundle, events: Disruption[] = [], extra: BuildExtras = {}): ChokepointView {
  const meta = parseMeta(b?.meta);
  // The latest date PortWatch reports; if that answer is unreadable, the newest day among the rows.
  let latest = latestOf(b?.latest);
  if (!latest) for (const a of rowsOfPages(b?.days)) { const d = dayOf(a.date); if (d && (!latest || d > latest)) latest = d; }
  if (!latest) throw new Error('PortWatch sent no daily chokepoint counts');
  const start = addDays(latest, -FETCH_DAYS);
  const { byPort, names, read, skipped, duplicates } = alignDays(b.days, start, latest);
  // The first day the copy holds a count for any chokepoint. A copy fetched for fewer days (before an
  // upgrade lengthened FETCH_DAYS) starts later: its earlier days are not held, which must never read as
  // a gap in PortWatch's counts that ends a run (see belowSince).
  let firstHeld = daysBetween(start, latest);
  for (const arr of byPort.values()) { const k = arr.findIndex((x) => x !== undefined); if (k >= 0 && k < firstHeld) firstHeld = k; }
  const heldFrom = addDays(start, firstHeld);
  const base = parseBaseline(b?.base);
  const baseYear = b?.baseYear ?? baselineYearOf(latest);
  const ref = parseReference(extra.reference);
  // Older totals are used only when they reach the counts held (no gap between the two reads).
  const h = extra.history;
  const hist = h && isDay(h.from) && isDay(h.to) && h.from < heldFrom && h.to >= addDays(heldFrom, -1) && h.totals && typeof h.totals === 'object' ? h : null;
  const allStart = hist ? hist.from : start;
  const dates: string[] = []; for (let d = allStart; d <= latest; d = addDays(d, 1)) dates.push(d);
  const off = daysBetween(allStart, start);
  /** The index in `dates` of the first day held: before it, a run is "since before" (not known). */
  const heldIdx = daysBetween(allStart, heldFrom);
  const mds = dates.map((d) => d.slice(5));
  const ids = [...new Set([...meta.keys(), ...byPort.keys()])].filter((id) => /^chokepoint\d+$/.test(id)).sort(byNumber);
  const yearIdx = daysBetween(start, addDays(latest, -364)); // the first day of the one-year charts
  const sparkDates: string[] = []; for (let k = 52; k >= 0; k--) sparkDates.push(addDays(latest, -7 * k));
  // The alert rules' weeks run Monday to Sunday, ending on the last Sunday on or before the latest day.
  const alertEnd = weekEnd(latest);
  const computed: Computed[] = ids.map((id) => {
    const arr = byPort.get(id); const m = meta.get(id);
    const weekAt = (end: string, k: number) => { const to = addDays(end, -7 * k); const from = addDays(to, -6); return { now: windowStat(arr, start, from, to), before: windowStat(arr, start, shiftYears(from, -1), shiftYears(to, -1)) }; };
    const { now: week, before: yearAgo } = weekAt(latest!, 0);
    const changeByType = {} as Record<VesselKey, number | null>;
    for (const k of VKEYS) changeByType[k] = round(pctChange(week.byType[k], yearAgo.byType[k]), 1);
    const bl = base.get(id);
    const ma = movingAverage(arr, 'total', yearIdx);
    // Against the reference period: the same calendar days of the reference years.
    const refDays = ref.days.get(id);
    const weeks: RuleWeek[] = Array.from({ length: RULE_WEEKS }, (_, k) => {
      const w = !k && alertEnd === latest ? { now: week, before: yearAgo } : weekAt(alertEnd, k);
      return { to: w.now.to, avg: w.now.avg, before: w.before.avg, pct: pctChange(w.now.avg, w.before.avg), ref: referenceWindow(refDays, ref.years, w.now.from, w.now.to)?.avg ?? null };
    });
    // The level is judged on the change as published (one decimal) and written, so colour and words agree.
    const changePct = round(pctChange(week.avg, yearAgo.avg), 1);
    const refWeek = referenceWindow(refDays, ref.years, week.from, week.to);
    const vsReferencePct = round(pctChange(week.avg, refWeek?.avg), 1);
    // When the fall below the reference level began: the daily totals held (older ones first, the counts
    // over them), walked back from the latest day.
    const totals: (number | null)[] = new Array(dates.length).fill(null);
    const older = hist?.totals[id];
    if (older) for (let i = 0; i < older.length && i < dates.length; i++) totals[i] = older[i] ?? null;
    if (arr) for (let i = 0; i < arr.length; i++) if (arr[i]) totals[off + i] = arr[i]!.total;
    const first = older ? 0 : heldIdx;
    const refAt = (i: number) => {
      if (!refDays || i < 6) return null;
      let s = 0, n = 0;
      for (let j = i - 6; j <= i; j++) { if (mds[j] === '02-29') continue; const g = refDays[mds[j]]; if (!g || g[0] !== ref.years) return null; s += g[1]; n += g[0]; }
      return n ? s / n : null;
    };
    const since = refWeek ? belowSince(totals, dates, refAt, first) : null;
    return {
      id, name: m?.name || names.get(id) || id, lat: m?.lat, lon: m?.lon, url: m?.url || PW_SITE, latestDate: latest!,
      week: roundWin(week), yearAgo: roundWin(yearAgo), changePct, changeByType,
      baseline: bl ? { year: baseYear, avg: round(bl.avg), byType: Object.fromEntries(VKEYS.map((k) => [k, round(bl.byType[k])])) as Record<VesselKey, number | null>, days: bl.days } : null,
      vsBaselinePct: round(pctChange(week.avg, bl?.avg), 1), level: week.avg == null ? 'nocmp' : levelFor(changePct),
      fewShips: yearAgo.avg != null && yearAgo.avg < ALERT_MIN_SHIPS,
      reference: refWeek && { ...refWeek, avg: round(refWeek.avg), byType: Object.fromEntries(VKEYS.map((k) => [k, round(refWeek.byType[k])])) as Record<VesselKey, number | null> },
      vsReferencePct, referenceLevel: week.avg == null || !refWeek ? 'nocmp' : levelFor(vsReferencePct),
      referenceFew: refWeek?.avg != null && refWeek.avg < ALERT_MIN_SHIPS,
      belowSince: since && { from: since.from, known: since.known },
      spark: sparkDates.map((d) => round(ma[daysBetween(addDays(latest!, -364), d)] ?? null, 1)),
      industries: m?.industries || [], events: events.filter((e) => e.chokepoints.includes(id)), weeks,
      // The fall began before the counts held: the job reads (and keeps current) the older totals of this chokepoint.
      needsHistory: !!since && since.index <= heldIdx + 6,
    };
  });
  const counts = Object.fromEntries(LEVELS.map((l) => [l.key, computed.filter((c) => c.level === l.key).length])) as Record<Level, number>;
  const referenceCounts = Object.fromEntries(REFERENCE_LEVELS.map((l) => [l.key, computed.filter((c) => c.referenceLevel === l.key).length])) as Record<Level, number>;
  return {
    latestDate: latest, start, heldFrom, dataUpdated: editedOf(b?.info), sparkDates, baseYear, chokepoints: computed.map(({ weeks: _w, needsHistory: _n, ...pub }) => pub), counts, referenceCounts,
    hasReference: ref.days.size > 0, rows: { read, skipped, duplicates }, series: byPort, computed, referenceDays: ref.days, referenceYears: ref.years,
  };
}
const roundWin = (w: WindowStat): WindowStat => ({ ...w, avg: round(w.avg), byType: Object.fromEntries(VKEYS.map((k) => [k, round(w.byType[k])])) as Record<VesselKey, number | null> });

/** One chokepoint's last year: 7-day moving averages by vessel type, the daily totals, and for each day
 *  the reference level of the same 7 calendar days (all ships; null where it cannot be had). */
export function chokepointSeries(v: ChokepointView, id: string) {
  const c = v.chokepoints.find((x) => x.id === id);
  if (!c) return null;
  const arr = v.series.get(id); const first = daysBetween(v.start, addDays(v.latestDate, -364));
  const dates: string[] = []; for (let i = 364; i >= 0; i--) dates.push(addDays(v.latestDate, -i));
  const ma: Record<string, (number | null)[]> = { total: movingAverage(arr, 'total', first).map((x) => round(x)) };
  for (const k of VKEYS) ma[k] = movingAverage(arr, k, first).map((x) => round(x));
  const refDays = v.referenceDays.get(id);
  const referenceLine = dates.map((d) => round(referenceWindow(refDays, v.referenceYears, addDays(d, -6), d)?.avg ?? null));
  return { ...c, dates, ma, daily: dates.map((_, i) => arr?.[first + i]?.total ?? null), referenceLine };
}

const sizeOf = (c: ChokepointSummary) => Math.max(c.week.avg ?? 0, c.yearAgo.avg ?? 0);
/** What the map's colours compare the last 7 days with: the reference period (the default) or a year earlier. */
export type Comparison = 'reference' | 'year';
/** One overlay per comparison (the map's legend switches between them; only one is on at a time). */
export const OVERLAY_IDS: Record<Comparison, string> = { reference: 'chokepoints', year: 'chokepoints-yoy' };
/** "Strait of Hormuz · 1.7 ships a day (7-day average), −98% on 2022–23" (or "−96% on a year earlier"). */
export function pointLabel(c: ChokepointSummary, cmp: Comparison = 'year') {
  if (c.week.avg == null) return `${c.name} · no counts for the 7 days to ${fmtDay(c.latestDate)}`;
  const pct = cmp === 'reference' ? c.vsReferencePct : c.changePct;
  const against = cmp === 'reference' ? REFERENCE_LABEL : 'a year earlier';
  return `${c.name} · ${fmtShips(c.week.avg)} ships a day (7-day average), ${pct == null ? `no comparison with ${against}` : `${fmtPct(pct)} on ${against}`}`;
}
/** "15% or more below its 2022–23 level since 1 Mar 2026" ("since before …" when it began before the counts held). */
export const belowText = (c: Pick<ChokepointSummary, 'belowSince'>) => c.belowSince && `15% or more below its ${REFERENCE_LABEL} level since ${c.belowSince.known ? '' : 'before '}${fmtDay(c.belowSince.from)}`;
/** Register events worth naming beside a chokepoint's figures: still open, or ended within the year. */
const currentEvents = (c: ChokepointSummary) => c.events.filter((e) => e.noEnd || (e.to && e.to >= addDays(c.latestDate, -365)));
export function pointDetail(c: ChokepointSummary, cmp: Comparison = 'year') {
  const types = VESSEL_TYPES.map((t) => (c.week.byType[t.key] == null ? null : `${t.short} ${fmtShips(c.week.byType[t.key]!)}`)).filter(Boolean).join(', ');
  const vsRef = [
    c.reference?.avg != null ? `${REFERENCE_LABEL} (the same days) ${fmtShips(c.reference.avg)} a day${belowText(c) ? `; ${belowText(c)}` : ''}` : `no complete count for the same days of ${REFERENCE_LABEL}`,
    c.referenceFew && `fewer than ${ALERT_MIN_SHIPS} ships a day in ${REFERENCE_LABEL}, so a few ships either way swing the percentage`,
  ];
  const vsYear = [
    c.yearAgo.avg != null ? `a year earlier ${fmtShips(c.yearAgo.avg)} a day` : 'no complete count for the same days a year earlier',
    c.fewShips && `fewer than ${ALERT_MIN_SHIPS} ships a day a year earlier, so a few ships either way swing the percentage`,
  ];
  return [
    `Week to ${fmtDay(c.latestDate)}`,
    types && `${types} a day`,
    ...(cmp === 'reference' ? [...vsRef, ...vsYear] : [...vsYear, ...vsRef]),
    ...currentEvents(c).slice(0, 2).map((e) => `PortWatch disruption register: ${eventText(e)}`),
  ].filter(Boolean).join(' · ');
}
export function overlayFrom(v: ChokepointView, fetchedAt?: string, stale?: boolean, cmp: Comparison = 'reference'): OverlayPayload {
  const levels = cmp === 'reference' ? REFERENCE_LEVELS : LEVELS;
  const levelOf = (c: ChokepointSummary) => (cmp === 'reference' ? c.referenceLevel : c.level);
  const order = (l: Level) => levels.findIndex((x) => x.key === l);
  const points: MapPoint[] = v.chokepoints.filter((c) => c.lon != null && c.lat != null)
    .sort((a, b) => order(levelOf(a)) - order(levelOf(b)) || sizeOf(b) - sizeOf(a))
    .map((c) => ({ id: c.id, lon: c.lon!, lat: c.lat!, label: pointLabel(c, cmp), level: levelOf(c), size: c.week.avg ?? undefined, when: c.latestDate, detail: pointDetail(c, cmp), url: c.url, sourceId: SOURCE_ID }));
  const counts = cmp === 'reference' ? v.referenceCounts : v.counts;
  const n = (l: Level) => counts[l];
  // A year earlier is named as such, not by its year: around 1 January the same days span two years.
  const against = cmp === 'reference' ? `of ${REFERENCE_NAME}` : 'a year earlier';
  const left = v.chokepoints.length - points.length;
  // The counts are the overlay's source; events quoted in the details carry the register's own citation
  // in the note (the map's legend names one source per line it lists).
  const quotesRegister = v.chokepoints.some((c) => c.lon != null && c.lat != null && currentEvents(c).length);
  const missingRef = cmp === 'reference' && !v.hasReference ? ` PortWatch’s ${REFERENCE_LABEL} counts are not held yet, so no chokepoint is compared with them: the shipping job reads them at its next run.` : '';
  return {
    id: OVERLAY_IDS[cmp], label: `Shipping chokepoints: ships a day against ${cmp === 'reference' ? REFERENCE_LABEL : 'a year earlier'}`, categories: levels.map(({ key, label }) => ({ key, label })), points,
    sizeLabel: 'ships a day, 7-day average', sizeScale: 'sqrt',
    sourceIds: [SOURCE_ID], fetchedAt, stale,
    note: `Colours compare the last 7 days with the same days ${against}. ${points.length} chokepoints tracked by IMF PortWatch${left ? ` (${left} more without a position on the map)` : ''}, week to ${fmtDay(v.latestDate)}${n('down50') ? `; ${n('down50')} down by half or more` : ''}${n('down15') ? `; ${n('down15')} down 15–50%` : ''}.${missingRef} Ships are counted from their AIS signals and PortWatch revises the counts later. ${CITATION}.${quotesRegister ? ` Events named in the details are from PortWatch’s disruption register (${DISRUPTION_CITATION}).` : ''}`,
  };
}

// ───────────────────────── The countries on a chokepoint's shores ─────────────────────────
// PortWatch gives a chokepoint's position but no country (its country and ISO3 fields are empty), so
// a shipping change would reach no one who follows a country. The terminal works out the countries
// itself, once per chokepoint position, from the Natural Earth borders that world-atlas ships with
// (countries-50m): every country, other than a landlocked one, with land within COAST_KM of the
// position; and where a strait has only one such shore and the position is not inside it, the nearest
// other shore within COAST_FAR_KM (Mexico across the Yucatán Channel, Ukraine across the Kerch Strait).
// A canal or strait inside one country (Suez, Panama, the Bosporus) gets that country alone.
export const COAST_KM = 100;
export const COAST_FAR_KM = 200;
const requireJson = createRequire(import.meta.url);
interface Shape { id: string | null; name: string; landlocked: boolean; polys: number[][][][] }
let shapes: Shape[] | null = null;
function countryShapes() {
  if (shapes) return shapes;
  const atlas = requireJson('world-atlas/countries-50m.json');
  shapes = (topojson.feature(atlas, atlas.objects.countries) as any).features.map((f: any): Shape => {
    // Natural Earth shapes without a numeric code (Somaliland, Kosovo, Northern Cyprus…) have no
    // country the terminal can name: they are kept only to be counted.
    const id = f.id != null ? byCcn3.get(String(f.id).padStart(3, '0')) || null : null;
    const g = f.geometry; const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
    return { id, name: String(f.properties?.name || f.id || '?'), landlocked: !!id && getEntity(id)?.attrs?.landlocked === true, polys };
  });
  return shapes!;
}
const RAD = Math.PI / 180, EARTH_KM = 6371;
/** Kilometres from a point to a ring of [lon, lat] (0 inside it), on a plane around the point: good to a
 *  few kilometres at these distances. Rings far from the point (by their bounding box) are skipped. */
function ringKm(lat0: number, lon0: number, ring: number[][], maxKm: number): { km: number; inside: boolean } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of ring) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  const dLat = maxKm / 111, dLon = maxKm / (111 * Math.max(0.05, Math.cos(lat0 * RAD)));
  const lonNear = [lon0, lon0 - 360, lon0 + 360].some((l) => l >= minX - dLon && l <= maxX + dLon);
  if (!lonNear || lat0 < minY - dLat || lat0 > maxY + dLat) return { km: Infinity, inside: false };
  const rel = (x: number) => { let d = x - lon0; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };
  const kx = Math.cos(lat0 * RAD) * EARTH_KM * RAD, ky = EARTH_KM * RAD;
  let best = Infinity, inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = rel(ring[i][0]), yi = ring[i][1], xj = rel(ring[j][0]), yj = ring[j][1];
    if (Math.abs(xi - xj) > 180) continue; // an edge along the 180th meridian, seen from the other side
    if ((yi > lat0) !== (yj > lat0) && 0 < ((xj - xi) * (lat0 - yi)) / (yj - yi) + xi) inside = !inside;
    const ax = xj * kx, ay = (yj - lat0) * ky, dx = (xi - xj) * kx, dy = (yi - yj) * ky, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return { km: best, inside };
}
const shapeKm = (lat: number, lon: number, s: Shape, maxKm: number) => {
  let best = Infinity;
  for (const p of s.polys) {
    const outer = ringKm(lat, lon, p[0] || [], maxKm);
    const inHole = outer.inside && p.slice(1).some((h) => ringKm(lat, lon, h, maxKm).inside);
    best = Math.min(best, outer.inside && !inHole ? 0 : outer.km, ...p.slice(1).map((h) => ringKm(lat, lon, h, maxKm).km));
  }
  return best;
};
const coastMemo = new Map<string, { ids: string[]; unnamed: string[] }>();
/** The countries on a chokepoint's shores (entity ids, nearest first), and any shape near it that has no
 *  country code. Worked out once per position. */
export function coastalCountries(lat?: number, lon?: number): { ids: string[]; unnamed: string[] } {
  if (!validLonLat(lon, lat)) return { ids: [], unnamed: [] };
  const k = `${lat},${lon}`; const memo = coastMemo.get(k); if (memo) return memo;
  const near = countryShapes().map((s) => ({ s, km: shapeKm(lat!, lon!, s, COAST_FAR_KM) })).filter((x) => x.km <= COAST_FAR_KM).sort((a, b) => a.km - b.km);
  const shores = near.filter((x) => x.s.id && !x.s.landlocked);
  const close = shores.filter((x) => x.km <= COAST_KM);
  const picked = close.length === 1 && close[0].km > 1 ? shores.slice(0, 2) : close;
  const out = { ids: [...new Set(picked.map((x) => x.s.id!))], unnamed: near.filter((x) => !x.s.id && x.km <= COAST_KM).map((x) => x.s.name) };
  coastMemo.set(k, out);
  return out;
}
const coastText = (ids: string[], unnamed: string[]) => ids.length
  ? ` Countries on its shores, as the terminal reckons them from PortWatch’s position and Natural Earth borders: ${ids.map((id) => getEntity(id)?.name || id.slice(8)).join(', ')}.${unnamed.length ? ` ${unnamed.join(', ')} ${unnamed.length === 1 ? 'is' : 'are'} also near but ${unnamed.length === 1 ? 'has' : 'have'} no country code in that map.` : ''}`
  : '';

// ───────────────────────── Alerts: a chokepoint's traffic collapses ─────────────────────────
registerChangeKind('shipping', 'Shipping disruptions', '🚢');
export interface FallOptions {
  /** Report a step reached in this many latest weeks (default ALERT_LOOKBACK; at most ALERT_EPISODE_WEEKS). */
  lookback?: number;
  /** After the terminal was off: steps reached before the latest week are marked as found late, since this time. */
  lateSince?: number | string;
}
/** A fall a rule follows at the latest week: a run of weeks, up to the latest complete week, each 30% or
 *  more below its comparison (`pcts[k]`, the latest week first), at most ALERT_EPISODE_WEEKS long, after
 *  ALERT_QUIET_WEEKS weeks that were not, with at least ALERT_MIN_SHIPS a day in the comparison of its
 *  first week (`refs[k]`). `began` is the index of its first week; `deepest` the deepest step reached
 *  (1: 30% or more, 2: half or more), first reached at index `at`. */
export interface Episode { began: number; at: number; deepest: 1 | 2; }
/** The step a change reaches: 1 at 30% or more down, 2 at half or more, 0 otherwise (or with no change). */
const stepOf = (p: number | null | undefined) => (p == null ? 0 : p <= ALERT_DEEP_PCT ? 2 : p <= ALERT_FALL_PCT ? 1 : 0);
export function episodeOf(pcts: (number | null | undefined)[], refs: (number | null | undefined)[]): Episode | null {
  const step = stepOf;
  let run = 0; while (run < pcts.length && step(pcts[run]) > 0) run++;
  if (!run || run > ALERT_EPISODE_WEEKS) return null; // no fall, or one that began too long ago to follow
  const quiet = pcts.slice(run, run + ALERT_QUIET_WEEKS);
  if (quiet.length < ALERT_QUIET_WEEKS || !quiet.every((p) => p != null && step(p) === 0)) return null;
  if ((refs[run - 1] ?? 0) < ALERT_MIN_SHIPS) return null;
  // The deepest step so far, and the week it was first reached.
  let deepest = 0; let at = run - 1;
  for (let k = run - 1; k >= 0; k--) if (step(pcts[k]) > deepest) { deepest = step(pcts[k]); at = k; }
  return { began: run - 1, at, deepest: deepest as 1 | 2 };
}
/** The year-earlier rule's fall followed at week j (weeks counted back from the latest complete week, 0),
 *  with its weeks counted the same way. */
export function yearEpisodeAt(W: RuleWeek[], j: number): Episode | null {
  const ws = W.slice(j, j + ALERT_WEEKS);
  const e = episodeOf(ws.map((w) => w.pct), ws.map((w) => w.before));
  return e && { began: e.began + j, at: e.at + j, deepest: e.deepest };
}
/** The level a drop at week k is measured against: the average of the four weeks before it (null unless
 *  all four have an average). */
export function levelBefore(W: RuleWeek[], k: number): number | null {
  const xs = W.slice(k + 1, k + 1 + DROP_REF_WEEKS).map((w) => w.avg);
  return xs.length === DROP_REF_WEEKS && xs.every((x) => x != null) ? (xs as number[]).reduce((a, b) => a + b, 0) / DROP_REF_WEEKS : null;
}
/** Why a year earlier is no guide at week k: the chokepoint was already 30% or more below its 2022–23
 *  level, in the four weeks before (`recent`) or in the same days a year earlier (`yearAgo`). Null when
 *  neither was, or the reference counts are not held. */
export function noGuide(W: RuleWeek[], k: number): { recent: [number, number] | null; yearAgo: [number, number] | null } | null {
  const level = levelBefore(W, k);
  const refs = W.slice(k + 1, k + 1 + DROP_REF_WEEKS).map((w) => w.ref);
  const ref4 = refs.length === DROP_REF_WEEKS && refs.every((r) => r != null) ? (refs as number[]).reduce((a, b) => a + b, 0) / DROP_REF_WEEKS : null;
  const low = (now: number | null | undefined, ref: number | null | undefined): [number, number] | null => { const p = pctChange(now, ref); return p != null && p <= ALERT_FALL_PCT ? [now!, ref!] : null; };
  const out = { recent: low(level, ref4), yearAgo: low(W[k]?.before, W[k]?.ref) };
  return out.recent || out.yearAgo ? out : null;
}
/** A drop the second rule follows: an episode, and the level it is measured against. */
export interface Drop extends Episode { level: number; }
/** The second rule's drop followed at week j: a week (`began`, at most 11 weeks before j) whose average
 *  is 30% or more below the average of the four weeks before it (its level), after four weeks that were
 *  not each that far below their own four weeks before, with at least ALERT_MIN_SHIPS ships a day in its
 *  level, at a chokepoint a year earlier is no guide for (noGuide), and every week since, up to j, still
 *  30% or more below that level. The oldest such week is taken, so a second drop inside one is a
 *  deepening, not a new event. `deepest` is 2 once a week has half the level or less. */
export function dropEpisodeAt(W: RuleWeek[], j: number): Drop | null {
  const pctOn = (k: number, level: number | null) => pctChange(W[k]?.avg, level);
  for (let b = Math.min(j + ALERT_EPISODE_WEEKS - 1, W.length - 1); b >= j; b--) {
    const level = levelBefore(W, b);
    if (level == null || level < ALERT_MIN_SHIPS || stepOf(pctOn(b, level)) === 0) continue;
    let quiet = true;
    for (let q = b + 1; q <= b + ALERT_QUIET_WEEKS && quiet; q++) { const p = pctOn(q, levelBefore(W, q)); quiet = p != null && stepOf(p) === 0; }
    if (!quiet || !noGuide(W, b)) continue;
    let still = true;
    for (let k = b - 1; k >= j && still; k--) still = stepOf(pctOn(k, level)) > 0;
    if (!still) continue;
    let deepest = 0; let at = b;
    for (let k = b; k >= j; k--) { const s = stepOf(pctOn(k, level)); if (s > deepest) { deepest = s; at = k; } }
    return { began: b, at, deepest: deepest as 1 | 2, level };
  }
  return null;
}
/** Which rule reports a chokepoint's fall at the latest week, so one event gives one alert: neither rule
 *  reports a fall that began while the other was following one there, and when both began in the same
 *  week the year-earlier rule reports it. Each decision rests only on the weeks up to the fall's first
 *  week, so it never changes later. */
export function fallOwner(W: RuleWeek[]): { rule: 'fall'; e: Episode } | { rule: 'drop'; e: Drop } | null {
  const y = yearEpisodeAt(W, 0);
  if (y) { const d0 = dropEpisodeAt(W, y.began); if (!(d0 && d0.began > y.began)) return { rule: 'fall', e: y }; }
  const d = dropEpisodeAt(W, 0);
  if (d && !yearEpisodeAt(W, d.began)) return { rule: 'drop', e: d };
  return null;
}
/** Which rule a change's key belongs to: `shipping:fall30|fall50:…` (a year earlier), `shipping:drop30|drop50:…` (a sudden drop). */
export const isDropKey = (key: string) => /^shipping:drop\d+:/.test(key);
/** A change for each chokepoint whose traffic has just fallen, by one of two rules (see fallOwner, so one
 *  event gives one alert):
 *   1. A fall on a year earlier: a run of weeks (Monday to Sunday), up to the latest complete week, each
 *      30% or more below the same days a year earlier, after four weeks that were not, at a chokepoint
 *      with at least 5 ships a day a year earlier in its first week.
 *   2. A sudden drop, for what a year earlier cannot show: a week 30% or more below the average of the
 *      four weeks before it, after four weeks that were not, at a chokepoint with at least 5 ships a day
 *      in those four weeks that was already 30% or more below its 2022–23 level (in those four weeks or
 *      in the same days a year earlier), and every week since still 30% or more below that level.
 *  Either is followed for up to 12 weeks. It is reported when it begins and once more if it deepens to
 *  half or more: each step in the week it is first reached, if that is within the lookback (the latest
 *  week or the one before; after the terminal was off, every week since the last one it evaluated,
 *  marked as found late). Only the deepest step reached so far is ever offered, so a fall already down by
 *  half in its first week is reported once. Keys carry the rule, the chokepoint and the ISO week the fall
 *  began (`shipping:fall30:…` then `shipping:fall50:…`; `shipping:drop30:…` then `shipping:drop50:…`),
 *  whatever weekday PortWatch's latest day is, so nothing is repeated; both rules use the group
 *  `shipping:fall:<chokepoint>:<week>`, so views show the deeper step. The countries on the chokepoint's
 *  shores are its entities (see coastalCountries); its name is in the title. */
export function fallChanges(v: ChokepointView, o: FallOptions = {}): Change[] {
  const out: Change[] = [];
  const lookback = Math.max(1, Math.min(ALERT_EPISODE_WEEKS, o.lookback ?? ALERT_LOOKBACK));
  for (const c of v.computed) {
    const W = c.weeks; // the latest complete week first
    const owner = fallOwner(W);
    if (!owner || owner.e.at >= lookback) continue; // no fall, or reported when it was reached
    const e = owner.e; const drop = owner.rule === 'drop' ? owner.e as Drop : null;
    const w = W[e.at]; const first = W[e.began];
    const ref = drop ? drop.level : w.before; const pct = pctChange(w.avg, ref);
    if (w.avg == null || ref == null || pct == null) continue;
    const began = isoWeek(first.to);
    const ev = c.events.filter((x) => x.noEnd || (x.to && x.to >= addDays(w.to, -60))).slice(0, 2);
    const coast = coastalCountries(c.lat, c.lon);
    const step = `${owner.rule}${e.deepest === 2 ? 50 : 30}`;
    const refNote = w.ref != null ? ` The same days of ${REFERENCE_LABEL}: ${fmtShips(w.ref)} a day.` : '';
    let lead: string;
    if (drop) {
      const why = noGuide(W, e.began);
      const levelFrom = addDays(W[e.began + DROP_REF_WEEKS].to, -6); const levelTo = W[e.began + 1].to;
      const whyText = [
        why?.recent && `the four weeks before the drop had ${fmtShips(why.recent[0])} a day against ${fmtShips(why.recent[1])} in the same days of ${REFERENCE_LABEL}`,
        why?.yearAgo && `the same days a year earlier had ${fmtShips(why.yearAgo[0])} a day against ${fmtShips(why.yearAgo[1])} in ${REFERENCE_LABEL}`,
      ].filter(Boolean).join(', and ');
      lead = `${fmtShips(w.avg)} ships a day in the week to ${fmtDay(w.to)} (7-day average), against ${fmtShips(ref)} a day in the four weeks before the drop (${fmtDay(levelFrom)} to ${fmtDay(levelTo)}).${e.at < e.began ? ` The drop began in the week to ${fmtDay(first.to)} (${fmtPct(pctChange(first.avg, ref)!)}).` : ''}${whyText ? ` A year earlier is no guide here, as traffic was already well below its ${REFERENCE_LABEL} level: ${whyText}.` : ''} The same days a year earlier: ${w.before == null ? 'no complete count' : `${fmtShips(w.before)} a day${w.pct == null ? '' : ` (${fmtPct(w.pct)})`}`}.`;
    } else {
      // The same days a year earlier, named by their year, or by their dates when they span a New Year.
      const yFrom = shiftYears(addDays(w.to, -6), -1), yTo = shiftYears(w.to, -1);
      const yearAgo = yFrom.slice(0, 4) === yTo.slice(0, 4) ? `the same days of ${yTo.slice(0, 4)}` : `the same days a year earlier (${fmtDay(yFrom)} to ${fmtDay(yTo)})`;
      lead = `${fmtShips(w.avg)} ships a day in the week to ${fmtDay(w.to)} (7-day average), against ${fmtShips(ref)} in ${yearAgo}.${e.at < e.began ? ` The fall began in the week to ${fmtDay(first.to)} (${fmtPct(first.pct!)}).` : ''}${refNote}`;
    }
    // Why importance 7, in words (rule: every change states its importance and the reason).
    const importanceWhy = `Importance ${FALL_IMPORTANCE}: a sea chokepoint ${drop ? `already well below its ${REFERENCE_LABEL} level` : `with at least ${ALERT_MIN_SHIPS} ships a day`} lost ${e.deepest === 2 ? 'half or more' : `${-ALERT_FALL_PCT}% or more`} of its traffic in a week.`;
    const change: Change = {
      key: `shipping:${step}:${c.id}:${began}`, grp: `shipping:fall:${c.id}:${began}`, kind: 'shipping', entityIds: coast.ids,
      title: `${c.name}: ships a day down ${Math.round(-pct)}% on ${drop ? 'the four weeks before the drop' : 'a year earlier'}`,
      detail: `${lead} Ships are counted from their AIS signals; PortWatch revises the counts later.${ev.length ? ` PortWatch's disruption register lists ${ev.map(eventText).join('; ')}.` : ''}${coastText(coast.ids, coast.unnamed)} ${importanceWhy} ${CITATION}.`,
      url: c.url, sourceId: SOURCE_ID, quality: 'estimate', importance: FALL_IMPORTANCE, magnitude: Math.round(-pct), at: `${w.to}T12:00:00Z`,
    };
    out.push(o.lateSince !== undefined && e.at >= 1 ? lateChange(change, o.lateSince) : change);
  }
  return out;
}
/** How many alert weeks to look back over: the default two, or, when the terminal last evaluated an
 *  earlier week (kv shipping:lastWeek), every week since, up to ALERT_EPISODE_WEEKS. With no week kept
 *  (the first run after this rule arrived) the default, so falls never announced before stay quiet. */
export function lookbackSince(lastWeek: string | null, alertEnd: string) {
  if (!lastWeek || !isDay(lastWeek)) return { lookback: ALERT_LOOKBACK, missed: 0 };
  const weeks = Math.round(daysBetween(lastWeek, alertEnd) / 7);
  return { lookback: Math.max(ALERT_LOOKBACK, Math.min(ALERT_EPISODE_WEEKS, weeks)), missed: Math.max(0, weeks - 1) };
}

// ───────────────────────── Alerts: PortWatch's disruption register ─────────────────────────
/** A change for each register event worth announcing (see announcedEvent) when it appears, and once more
 *  when PortWatch gives it an end date. Entities: the countries of the ports it names (from PortWatch's
 *  port list), the countries on the shores of the chokepoints it names, and the places it names. */
export function registerChanges(events: Disruption[], coastOf: (chokepointId: string) => string[] = () => []): Change[] {
  const out: Change[] = [];
  for (const e of events) {
    if (!announcedEvent(e)) continue;
    const named = (e.where || '').split(/[;,]\s*/).map((n) => countryIdByName(n.trim())).filter((id): id is string => !!id && id.startsWith('country:'));
    const entityIds = [...new Set([...e.ports.map((p) => (p.iso3 ? `country:${p.iso3}` : '')).filter((id) => id && getEntity(id)), ...e.chokepoints.flatMap((id) => coastOf(id)), ...named])];
    const where = [...new Set([...e.chokepoints.map((id) => chokepointName.get(id) || id), ...(e.ports.length ? [portsWords(e)] : []), ...(e.where ? [e.where] : [])])].filter(Boolean).join('; ');
    const base = { kind: 'shipping', entityIds, sourceId: DISRUPTION_SOURCE_ID, quality: 'curated' as const, url: e.url || PW_SITE, grp: `shipping:register:${e.id}` };
    // Importance with its reason: a closure, conflict or strike (type OT) is 7, a Red alert naming ports or chokepoints 6, an end 5.
    const importance = e.type === 'OT' ? 7 : 6;
    const why = e.type === 'OT' ? 'Importance 7: PortWatch lists a disruption to shipping itself (a closure, a conflict, a strike or the like).' : 'Importance 6: a Red alert that names ports or chokepoints.';
    out.push({ ...base, key: `shipping:register:${e.id}:${e.from}`, importance, at: `${e.from}T12:00:00Z`,
      title: `PortWatch disruption register: ${e.title} (${e.alertLabel.toLowerCase()} alert)${where ? ` — ${where}` : ''}`.slice(0, 400),
      detail: `${e.typeLabel}, from ${fmtDay(e.from!)}${e.noEnd ? ', no end date' : ` to ${fmtDay(e.to!)}`}, as PortWatch’s register lists it${e.severity ? ` (${e.severity})` : ''}. ${why} ${DISRUPTION_CITATION}.` });
    if (e.to && !e.noEnd) out.push({ ...base, key: `shipping:register:${e.id}:end:${e.to}`, importance: 5, at: `${e.to}T12:00:00Z`,
      title: `PortWatch disruption register: ${e.title} ended ${fmtDay(e.to)}${where ? ` — ${where}` : ''}`.slice(0, 400),
      detail: `${e.typeLabel}, ${e.alertLabel.toLowerCase()} alert, from ${fmtDay(e.from!)} to ${fmtDay(e.to)}, as PortWatch’s register lists it. Importance 5: a listed disruption ended. ${DISRUPTION_CITATION}.` });
  }
  return out;
}
/** Chokepoint names from the last copy of the chokepoint list, for the register's wording. */
const chokepointName = new Map<string, string>();
const portsWords = (e: Disruption) => { const n = e.ports.map((p) => p.name); return n.length <= 3 ? n.join(', ') : `${n.slice(0, 3).join(', ')} and ${n.length - 3} more ports`; };

// ───────────────────────── Ports of a country ─────────────────────────
export interface Measure { now: number | null; before: number | null; pct: number | null; }
export interface PortView {
  id: string; name: string; locode: string | null; lat?: number; lon?: number; url?: string;
  shareImport: number | null; shareExport: number | null; score: number | null; industries: string[];
  activity: { calls: Measure; imports: Measure; exports: Measure; days: { now: number; before: number } } | null;
}
const share = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null);
export function parsePorts(pages: any): PortView[] {
  const out = new Map<string, PortView>();
  for (const a of rowsOfPages(pages)) {
    const id = typeof a.portid === 'string' ? a.portid.trim() : '';
    if (!id || out.has(id)) continue;
    const si = share(a.share_country_maritime_import), se = share(a.share_country_maritime_export);
    const ok = validLonLat(a.lon, a.lat);
    out.set(id, { id, name: typeof a.portname === 'string' && a.portname.trim() ? a.portname.trim() : id, locode: typeof a.LOCODE === 'string' && a.LOCODE.trim() ? a.LOCODE.trim() : null,
      lat: ok ? a.lat : undefined, lon: ok ? a.lon : undefined, url: pageUrl(a.pageid), shareImport: si, shareExport: se,
      // Ranked by PortWatch's two shares together: the average of the import and the export share.
      score: si == null && se == null ? null : round(((si ?? 0) + (se ?? 0)) / 2),
      industries: [a.industry_top1, a.industry_top2, a.industry_top3].filter((x) => typeof x === 'string' && x.trim()), activity: null });
  }
  return [...out.values()].sort((x, y) => (y.score ?? -1) - (x.score ?? -1) || x.name.localeCompare(y.name));
}
interface Agg { calls: number | null; imports: number | null; exports: number | null; days: number; }
export function parseAgg(pages: any, by: 'portid' | 'ISO3') {
  const out = new Map<string, Agg>();
  for (const a of rowsOfPages(pages)) {
    const id = typeof a[by] === 'string' ? a[by].trim() : '';
    if (!id || out.has(id)) continue;
    out.set(id, { calls: count(a.calls), imports: count(a.imports), exports: count(a.exports), days: count(a.days) ?? 0 });
  }
  return out;
}
/** A sum over a window against the same window a year earlier. Each side counts only when every day is
 *  there; the change compares daily averages, so a year-earlier window that spans 29 February still
 *  compares like with like. */
export function measure(n: Agg | undefined, b: Agg | undefined, field: 'calls' | 'imports' | 'exports', spanNow: number, spanBefore: number, perPort = 1): Measure {
  const now = n && n.days >= spanNow * perPort ? n[field] : null;
  const before = b && b.days >= spanBefore * perPort ? b[field] : null;
  const pct = now != null && before != null ? pctChange(now / spanNow, before / spanBefore) : null;
  return { now, before, pct: round(pct, 1) };
}
export function buildCountryPorts(bundle: any, iso3: string, events: Disruption[] = []) {
  const last = latestOf(bundle?.latest);
  if (!last) throw new Error('PortWatch gave no latest date for its port data');
  const w = portWindows(last);
  const spanNow = daysBetween(w.from, w.to) + 1, spanBefore = daysBetween(w.beforeFrom, w.beforeTo) + 1;
  const ports = parsePorts(bundle?.db);
  const now = parseAgg(bundle?.now, 'portid'), before = parseAgg(bundle?.before, 'portid');
  const tot = { calls: [0, 0], imports: [0, 0], exports: [0, 0] } as Record<'calls' | 'imports' | 'exports', [number, number]>;
  let counted = 0; let left = 0;
  for (const p of ports) {
    const n = now.get(p.id), b = before.get(p.id);
    if (!n && !b) continue;
    p.activity = { calls: measure(n, b, 'calls', spanNow, spanBefore), imports: measure(n, b, 'imports', spanNow, spanBefore), exports: measure(n, b, 'exports', spanNow, spanBefore), days: { now: n?.days ?? 0, before: b?.days ?? 0 } };
    const a = p.activity;
    if (a.calls.now != null && a.calls.before != null && a.imports.now != null && a.imports.before != null && a.exports.now != null && a.exports.before != null) {
      counted++;
      for (const f of ['calls', 'imports', 'exports'] as const) { tot[f][0] += a[f].now!; tot[f][1] += a[f].before!; }
    } else left++;
  }
  const total = (f: 'calls' | 'imports' | 'exports'): Measure => (counted ? { now: tot[f][0], before: tot[f][1], pct: round(pctChange(tot[f][0] / spanNow, tot[f][1] / spanBefore), 1) } : { now: null, before: null, pct: null });
  const ids = new Set(ports.map((p) => p.id));
  // Register events at the country's ports that are still open, or started or ended within the year to
  // the latest port data: older ones are history, kept on PortWatch's own pages.
  const eventsSince = addDays(last, -365);
  return {
    iso3, latestDate: last, window: { ...w, days: spanNow, beforeDays: spanBefore }, ports, top: Math.min(5, ports.length),
    totals: { calls: total('calls'), imports: total('imports'), exports: total('exports'), ports: counted, leftOut: left },
    events: events.filter((e) => e.affected.some((p) => ids.has(p)) && (e.noEnd || (e.to ?? e.from ?? '') >= eventsSince)).slice(0, 5), eventsSince,
  };
}

/** Change in port calls per country (the map layer): the last 28 days against the same days a year earlier. */
export function portCallsLayer(bundle: any, fetchedAt?: string, stale?: boolean) {
  const last = latestOf(bundle?.latest);
  if (!last) throw new Error('PortWatch gave no latest date for its port data');
  const w = portWindows(last);
  const spanNow = daysBetween(w.from, w.to) + 1, spanBefore = daysBetween(w.beforeFrom, w.beforeTo) + 1;
  const now = parseAgg(bundle?.now, 'ISO3'), before = parseAgg(bundle?.before, 'ISO3');
  const values: Record<string, { value: number; period: string }> = {}; const detail: Record<string, string> = {};
  const period = `28 days to ${fmtDay(last)}`; const yr = +last.slice(0, 4) - 1;
  let few = 0; let unmatched = 0;
  for (const [iso, n] of now) {
    if (!/^[A-Z]{3}$/.test(iso)) continue;
    const b = before.get(iso);
    const portsNow = n.days / spanNow, portsBefore = b ? b.days / spanBefore : 0;
    if (!b || !Number.isInteger(portsNow) || portsNow !== portsBefore) { unmatched++; detail[iso] = 'Not compared: PortWatch does not have every day for the same ports in both periods.'; continue; }
    const m = measure(n, b, 'calls', spanNow, spanBefore, portsNow);
    if (m.now == null || m.before == null) continue;
    if (m.before < LAYER_MIN_CALLS) { few++; detail[iso] = `Too few port calls to compare: ${m.before} in the same 28 days of ${yr}, ${m.now} now (${portsNow} port${portsNow === 1 ? '' : 's'}).`; continue; }
    if (m.pct == null) continue;
    values[iso] = { value: m.pct, period };
    detail[iso] = `${m.now.toLocaleString('en-US')} port calls in the 28 days to ${fmtDay(last)}, against ${m.before.toLocaleString('en-US')} in the same days of ${yr} (${fmtPct(m.pct)}), at ${portsNow} port${portsNow === 1 ? '' : 's'}.`;
  }
  return {
    kind: 'numeric', label: 'Port calls: last 28 days against a year earlier', unit: '%', scale: 'diverging', values, detail, sourceIds: [SOURCE_ID], fetchedAt, stale,
    note: `Ship visits to each country's ports that IMF PortWatch detects from AIS signals, summed over its ports: ${fmtDay(w.from)} to ${fmtDay(w.to)} against ${fmtDay(w.beforeFrom)} to ${fmtDay(w.beforeTo)}. The percentage is the terminal's own calculation. Left blank: ${few} ${few === 1 ? 'country' : 'countries'} with fewer than ${LAYER_MIN_CALLS} calls a year earlier, and ${unmatched} without every day for the same ports in both periods. ${CITATION}.`,
  };
}

// ───────────────────────── Views served to pages ─────────────────────────
let memo: { key: string; view: ChokepointView } | null = null;
/** A layer that failed: what ArcGIS said, and since when (cleared when the layer answers again). */
const trouble = new Map<string, { kind: LayerError['kind']; message: string; since: string }>();
/** Wraps a fetcher so a layer's failures and recoveries are noted for the job (see noteMissingLayers). */
const watched = <T>(layers: string[], f: (v?: Conditional) => Promise<T | NotModified>) => async (v?: Conditional) => {
  try { const r = await f(v); for (const l of layers) trouble.delete(l); return r; } catch (e) {
    if (e instanceof LayerError) trouble.set(e.layer, { kind: e.kind, message: e.message, since: trouble.get(e.layer)?.since || new Date().toISOString() });
    throw e;
  }
};
const chokepointFetcher = watched([PW_LAYERS.chokepointDays, PW_LAYERS.chokepoints], fetchChokepointsIfEdited);
const registerFetcher = watched([PW_LAYERS.disruptions], fetchDisruptionsIfEdited);
type ReadOpts = { grace?: number; maxAgeSec?: number };
async function loadDisruptions(o: ReadOpts = {}) {
  try {
    const d = await cached(KEYS.disruptions, TTL, registerFetcher, { ...o, conditional: true });
    // The port list only names ports: if it cannot be had, the register still shows (with counts).
    const names = await cached(KEYS.portNames, PORT_NAMES_TTL, fetchPortNames).then((r) => parsePortNames(r.data), () => null);
    const events = parseDisruptions(d.data, names);
    return { events, status: { ...registerStatus(d.data, events), fetchedAt: d.fetchedAt, stale: d.stale, portsNamed: names != null } };
  } catch (e: any) { return { events: [] as Disruption[], status: { error: String(e?.message || e).slice(0, 300) } }; }
}
/** The reference counts could not be read: what PortWatch said, and since when (cleared on the next good read). */
let referenceTrouble: { message: string; since: string } | null = null;
/** The chokepoints, built once per copy of the provider's answers. A page reads the copy held (each
 *  check of an unedited layer keeps it young); the job reads with its interval (`maxAgeSec`). The
 *  reference counts and the older daily totals are read by the shipping job only: pages use its copies. */
export async function chokepointView(opts: ReadOpts = {}) {
  const r: Cached<ChokepointBundle> = await cached(KEYS.chokepoints, TTL, chokepointFetcher, { ...opts, conditional: true });
  const d = await loadDisruptions(opts);
  return viewFrom(r, d);
}
/** The view from copies already read, with the reference counts and older totals held now: what the job
 *  builds again, without a request, once it has read those (the counts' own staleness is kept). */
async function viewFrom(r: Cached<ChokepointBundle>, d: Awaited<ReturnType<typeof loadDisruptions>>) {
  const ref = await heldCopy<ReferenceCopy>(KEYS.reference);
  const hist = await heldCopy<HistoryCopy>(KEYS.history);
  const key = `${r.fetchedAt}|${ref?.fetchedAt ?? '-'}|${hist?.fetchedAt ?? '-'}|${'fetchedAt' in d.status ? `${d.status.fetchedAt}|${d.status.portsNamed}` : 'none'}`;
  if (!memo || memo.key !== key) memo = { key, view: buildChokepoints(r.data, d.events, { reference: ref?.data, history: hist?.data }) };
  for (const c of memo.view.chokepoints) chokepointName.set(c.id, c.name);
  return { view: memo.view, fetchedAt: r.fetchedAt, stale: r.stale, disruptions: d, read: { r, d }, reference: { fetchedAt: ref?.fetchedAt ?? null, history: hist ? { fetchedAt: hist.fetchedAt, from: hist.data.from, ids: hist.data.ids } : null } };
}
const dataAgeDays = (latest: string) => Math.max(0, Math.floor((Date.now() - t0(latest)) / DAY_MS));
/** How the figures are made, naming the baseline year the copy was built with. */
export const methodText = (baseYear: number) => [
  `Ships a day: the average of PortWatch’s daily counts over the 7 days to the latest date. A year earlier: the same calendar days one year before. Change: the difference between the two, in percent. These, the ${baseYear} daily average (the last full calendar year before the latest date) and the one-year 7-day moving averages are the terminal’s own calculations from PortWatch’s counts.`,
  `On ${REFERENCE_LABEL}: the change against the same calendar days of ${REFERENCE.years.join(' and ')} (${REFERENCE_NAME}), the terminal’s own calculation from PortWatch’s counts: each of the 7 days is matched with the same day of each of those years, and those ${7 * REFERENCE.years.length} counts are averaged. 29 February has no match in those years and is left out (the other days are averaged); a matched day without a count leaves the week without a ${REFERENCE_LABEL} level, never a guess. The map colours the chokepoints by this change unless its switch is set to a year earlier.`,
  `“Below its ${REFERENCE_LABEL} level since”: the first day of the current unbroken run of days whose 7-day average stayed ${-BELOW_PCT}% or more below the ${REFERENCE_LABEL} level of the same 7 calendar days, judged on the percentage as written, like the colours. A day without a full 7-day count ends the run. Nothing is shown when the last 7 days are not that far below.`,
  'Counts are ships detected from their AIS transponder signals as they pass each chokepoint; a ship with its transponder switched off is not counted. PortWatch updates the counts weekly, 2 to 8 days behind, and revises earlier days, so recent figures can change. The terminal checks every hour whether PortWatch has updated them, and after each update whether PortWatch revised its counts for the reference years.',
  `A shipping alert is recorded when a chokepoint’s average over a week (Monday to Sunday) falls ${-ALERT_FALL_PCT}% or more below the same days a year earlier for the first time after ${ALERT_QUIET_WEEKS} weeks that were not, at chokepoints that had at least ${ALERT_MIN_SHIPS} ships a day a year earlier, and once more if that fall deepens to ${-ALERT_DEEP_PCT}% or more.`,
  `A second rule catches what a year earlier cannot show, such as a fresh collapse after a partial recovery when the same weeks a year earlier had already collapsed: at a chokepoint already ${-ALERT_FALL_PCT}% or more below its ${REFERENCE_LABEL} level (in the ${DROP_REF_WEEKS} weeks before, or in the same days a year earlier), a week’s average ${-ALERT_FALL_PCT}% or more below the average of the ${DROP_REF_WEEKS} weeks before it, after ${ALERT_QUIET_WEEKS} weeks that were not, with at least ${ALERT_MIN_SHIPS} ships a day in those ${DROP_REF_WEEKS} weeks; once more if a later week has half that level or less. One event gives one alert: neither rule reports a fall that begins while the other is following one at that chokepoint (for up to ${ALERT_EPISODE_WEEKS} weeks), and when both begin in the same week the year-earlier rule reports it.`,
  'Alerts go to anyone who follows a country on the chokepoint’s shores (the terminal’s own reckoning from PortWatch’s position and Natural Earth borders) and to rules for shipping disruptions. New events in PortWatch’s disruption register (closures, strikes, conflicts, and Red alerts at ports) are recorded too.',
];
/** The reference period as the pages name it, with the retrieval time of the copy the figures use. */
const referenceMeta = (fetchedAt: string | null) => ({
  label: REFERENCE_LABEL, name: REFERENCE_NAME, years: [...REFERENCE.years], fetchedAt, belowPct: BELOW_PCT,
  ...(referenceTrouble ? { error: referenceTrouble.message, errorSince: referenceTrouble.since } : {}),
  ...(referenceCheck ? { checkedAt: referenceCheck.at } : {}),
});
export async function shippingOverview() {
  const { view: v, fetchedAt, stale, disruptions, reference } = await chokepointView();
  const age = dataAgeDays(v.latestDate);
  return {
    latestDate: v.latestDate, dataUpdated: v.dataUpdated, dataAgeDays: age, overdue: age > OVERDUE_DAYS,
    window: { from: addDays(v.latestDate, -6), to: v.latestDate, yearEarlierFrom: shiftYears(addDays(v.latestDate, -6), -1), yearEarlierTo: shiftYears(v.latestDate, -1) },
    baselineYear: v.baseYear, sparkDates: v.sparkDates, chokepoints: v.chokepoints, counts: v.counts, levels: LEVELS, vesselTypes: VESSEL_TYPES.map(({ key, label, short }) => ({ key, label, short })),
    reference: { ...referenceMeta(reference.fetchedAt), held: v.hasReference }, referenceCounts: v.referenceCounts, referenceLevels: REFERENCE_LEVELS, overlayIds: OVERLAY_IDS,
    fewShipsBelow: ALERT_MIN_SHIPS,
    disruptions: { events: disruptions.events, ...disruptions.status },
    citation: CITATION, disruptionCitation: DISRUPTION_CITATION, sourceIds: [SOURCE_ID, DISRUPTION_SOURCE_ID], fetchedAt, stale, method: methodText(v.baseYear),
    ...(trouble.size ? { trouble: [...trouble.values()].map((t) => t.message) } : {}),
  };
}
export async function chokepointDetail(id: string) {
  const { view, fetchedAt, stale, reference } = await chokepointView();
  const s = chokepointSeries(view, id);
  return s && { ...s, baselineYear: view.baseYear, referenceMeta: referenceMeta(reference.fetchedAt), vesselTypes: VESSEL_TYPES.map(({ key, label, short }) => ({ key, label, short })), citation: CITATION, sourceIds: [SOURCE_ID], fetchedAt, stale };
}
export async function countryPorts(iso3: string) {
  const e = getEntity(`country:${iso3}`);
  const r = await cached(KEYS.country(iso3), TTL, () => fetchCountry(iso3));
  const d = await loadDisruptions();
  const built = buildCountryPorts(r.data, iso3, d.events);
  return {
    ...built, name: e?.name || iso3, landlocked: e?.attrs?.landlocked === true,
    citation: CITATION, disruptionCitation: DISRUPTION_CITATION, sourceIds: [SOURCE_ID, ...(built.events.length ? [DISRUPTION_SOURCE_ID] : [])], fetchedAt: r.fetchedAt, stale: r.stale,
    method: 'Ports are ranked by PortWatch’s shares of the country’s seaborne imports and exports (the average of the two). Port calls are ship visits; tonnes are PortWatch’s estimates of cargo loaded and unloaded, from AIS ship signals. Totals and changes are the terminal’s own sums of PortWatch’s figures for each port; changes compare daily averages over the same calendar days a year earlier.',
  };
}

// ───────────────────────── The map, the change feed, routes ─────────────────────────
// Two overlays, one per comparison: the reference period by default, a year earlier on the legend's switch.
for (const cmp of ['reference', 'year'] as Comparison[]) registerOverlay(OVERLAY_IDS[cmp], async () => { const { view, fetchedAt, stale } = await chokepointView(); return overlayFrom(view, fetchedAt, stale, cmp); });
registerLayer('portcalls', async () => { const r = await cached(KEYS.countries, TTL, fetchCountries); return portCallsLayer(r.data, r.fetchedAt, r.stale); });
/** The port-calls layer reads every country's port calls when the map shows it (reference figures, no
 *  change kind): declared with registerOnView in server/index.ts, so the Data page lists it with its reason. */
export const PORTCALLS_ON_VIEW = { id: KEYS.countries, label: 'Port calls by country, for the map layer (IMF PortWatch)', sourceIds: [SOURCE_ID], why: 'Ship calls at each country’s ports compared with a year earlier: read when the map’s port-calls layer is shown, kept 12 hours. The chokepoints are read by the shipping job, and one country’s ports when its profile opens.' };
nameProvider('portwatch', 'IMF PortWatch (chokepoints, ports, disruptions)', SOURCE_ID);

/** A pinned layer PortWatch no longer has: once per episode, a "source" change that says so and names
 *  the layers with a similar name in PortWatch's services directory. None of them is used: a renamed
 *  layer is not replaced by a guess (the last good copy stays, labelled with its date). */
async function noteMissingLayers(now: number) {
  const pinned = new Set<string>(Object.values(PW_LAYERS));
  for (const layer of pinned) {
    const t = trouble.get(layer); const k = `shipping:missing:${layer}`;
    if (!t || t.kind !== 'missing') { if (!t && kvGet<unknown>(k, null)) kvSet(k, null); continue; }
    if (kvGet<unknown>(k, null)) continue;
    let candidates: string[] = []; let dir = '';
    try {
      const j = await fetchJson(`${PW_BASE}?f=json`, {}, 30_000);
      const names: string[] = (Array.isArray(j?.services) ? j.services : []).map((x: any) => String(x?.name || '').split('/').pop()!).filter(Boolean);
      const stem = layer.toLowerCase().replace(/^(daily_|portwatch_)/, '').replace(/(_database|_data)$/, '').replace(/_/g, '');
      candidates = names.filter((n) => !pinned.has(n) && n.toLowerCase().replace(/_/g, '').includes(stem)).slice(0, 8);
      dir = names.length ? '' : 'PortWatch’s services directory listed no services.';
    } catch (e: any) { dir = `PortWatch’s services directory could not be read (${String(e?.message || e).slice(0, 120)}).`; }
    kvSet(k, { since: t.since, candidates });
    recordChange({ key: `source:portwatch-layer:${layer}:${t.since.slice(0, 10)}`, kind: 'source', entityIds: [], sourceId: layer === PW_LAYERS.disruptions ? DISRUPTION_SOURCE_ID : SOURCE_ID, quality: 'live', importance: 5, url: PW_SITE, at: new Date(now).toISOString(),
      title: `PortWatch layer ${layer} is missing: shipping figures stay on the last good copy`,
      detail: `${t.message}. ${candidates.length ? `Layers with a similar name in PortWatch’s services directory: ${candidates.join(', ')}. None is used until someone checks it: a renamed layer is not replaced by a guess.` : dir || 'No layer with a similar name is in PortWatch’s services directory.'} Importance 5: a source the terminal depends on stopped.` });
  }
}

// ───────────────────────── The reference counts in the audit ─────────────────────────
CATEGORY_LABEL['reference-revised'] ??= 'A fixed reference period was revised, has gaps or could not be read';
/** The calendar days of a year without 29 February ("01-01" … "12-31"). */
const CALENDAR = (() => { const out: string[] = []; for (let d = '2023-01-01'; d <= '2023-12-31'; d = addDays(d, 1)) out.push(d.slice(5)); return out; })();
/** Warnings for the Data page's audit (no entity, so they stay out of the change feed): PortWatch revised
 *  its counts for the reference years materially (within the last 30 days), stopped giving them for more
 *  than a day, or lacks days of them (weeks that include those days have no reference level). */
export function referenceIssues(now = Date.now()): Issue[] {
  const out: Issue[] = [];
  const rev = kvGet<Revision | null>(REF_REVISED_KV, null);
  if (rev && now - Date.parse(rev.at) < 30 * DAY_MS) out.push({ severity: 'warning', category: 'reference-revised', message: `IMF PortWatch revised its ${REFERENCE_LABEL} counts (found ${fmtDay(rev.at.slice(0, 10))}): ${rev.changes.slice(0, 4).map((c) => `${c.name}, ${c.before[1].toLocaleString('en-US')} ships over ${c.before[0]} days before and ${c.after[1].toLocaleString('en-US')} over ${c.after[0]} days now`).join('; ')}${rev.changes.length > 4 ? `; and ${rev.changes.length - 4} more` : ''}. The ${REFERENCE_LABEL} levels and the map’s colours use the revised counts.` });
  if (referenceTrouble && now - Date.parse(referenceTrouble.since) > DAY_MS) out.push({ severity: 'warning', category: 'reference-revised', message: `IMF PortWatch has not given its ${REFERENCE_LABEL} counts since ${fmtDay(referenceTrouble.since.slice(0, 10))} (${referenceTrouble.message}). The ${REFERENCE_LABEL} levels use the last copy read.` });
  const v = memo?.view;
  if (v?.hasReference) for (const [id, days] of v.referenceDays) {
    const short = CALENDAR.filter((md) => !days[md] || days[md][0] !== v.referenceYears);
    if (short.length) out.push({ severity: 'warning', category: 'reference-revised', message: `IMF PortWatch’s ${REFERENCE_LABEL} counts for ${chokepointName.get(id) || id} lack ${short.length} calendar day${short.length === 1 ? '' : 's'} in at least one of those years (${short.slice(0, 3).join(', ')}${short.length > 3 ? '…' : ''}): the weeks that include them have no ${REFERENCE_LABEL} level.` });
  }
  return out;
}
registerAuditCheck(() => referenceIssues());

const LATEST_KV = 'shipping:lastLatest';
/** One check: whether PortWatch edited its layers (the counts and the register are fetched again only
 *  then), the alert rule over the weeks not yet evaluated, the register's new events, and a word to open
 *  pages. Without a job context (the checks), it reads with the page's lifetime. */
type ShipCtx = Partial<Pick<JobContext, 'maxAgeSec' | 'lastSuccessAt' | 'gapMs' | 'now'>>;
/** When the register was last read afresh (ms, kv): it is read every run, the counts' failures included. */
const REGISTER_READ_KV = 'shipping:registerReadAt';
/** The register's events as changes (the first read is a silent baseline). After the register went unread
 *  for over two hours (the terminal was not running or was asleep, or the register did not answer), events
 *  PortWatch added or ended more than an hour ago (when a running terminal would already have seen them)
 *  are marked as found late. The counts failing does not make them late: the register is read on its own. */
function registerRound(disruptions: Awaited<ReturnType<typeof loadDisruptions>>, coastOf: (id: string) => string[], ctx?: ShipCtx) {
  const rs = disruptions.status;
  if (!('fetchedAt' in rs) || rs.stale) return { baseline: false, recorded: 0 };
  const now = ctx?.now ?? Date.now();
  const lastRead = kvGet<number | null>(REGISTER_READ_KV, null);
  const lateSince = lastRead !== null && now - lastRead > 2 * HOUR_MS ? lastRead : undefined;
  const edited = new Map(disruptions.events.map((e) => [e.id, e.edited ? Date.parse(e.edited) : NaN]));
  const items = registerChanges(disruptions.events, coastOf).map((c) => {
    const t = edited.get(c.grp!.split(':').pop()!);
    return lateSince !== undefined && t !== undefined && Number.isFinite(t) && t < now - HOUR_MS ? lateChange(c, lateSince) : c;
  });
  const r = emitNew('portwatch-register', items, undefined, { minBaseline: disruptions.events.length ? 0 : 1 });
  kvSet(REGISTER_READ_KV, now);
  return r;
}
/** Chokepoint positions from PortWatch's chokepoint list alone (a week's copy): what the register needs
 *  to name a chokepoint's shores while the daily counts cannot be read. */
const chokepointPositions = async () => {
  const r = await cached('portwatch:chokepoint-list', 7 * 86400, () => query(PW_LAYERS.chokepoints, { where: '1=1', outFields: 'portid,portname,lat,lon,pageid', returnGeometry: 'false', orderByFields: 'portid ASC' }), { grace: 0 });
  const meta = parseMeta(r.data);
  for (const [id, m] of meta) if (!chokepointName.has(id)) chokepointName.set(id, m.name);
  return meta;
};
/** The sudden-drop rule's own producer: its first run after this rule arrived is a silent baseline, so
 *  drops already under way are not announced as new. */
export const DROP_PRODUCER = 'shipping-drop';
const REFERENCE_TTL = 7 * 86400;
/** A material revision of the reference counts (kv), for the audit: when, and the chokepoints whose days or ships changed. */
const REF_REVISED_KV = 'shipping:referenceRevised';
interface Revision { at: string; changes: { id: string; name: string; before: number[]; after: number[] }[]; }
/** The chokepoints whose reference totals PortWatch revised materially: a day added or removed, or the ships counted moved by 1% or more. */
export function materialRevisions(before: Record<string, number[]> | undefined, after: Record<string, number[]>) {
  const out: Revision['changes'] = [];
  for (const id of [...new Set([...Object.keys(before || {}), ...Object.keys(after)])].sort(byNumber)) {
    const b = before?.[id] || [0, 0]; const a = after[id] || [0, 0];
    if (b[0] !== a[0] || Math.abs(a[1] - b[1]) >= 0.01 * Math.max(1, b[1])) out.push({ id, name: chokepointName.get(id) || id, before: [b[0], b[1]], after: [a[0], a[1]] });
  }
  return out;
}
/** The reference counts, checked after each edit of PortWatch's daily layer (no request otherwise; see
 *  referenceIfRevised). A failure keeps the last good copy, labelled with its date, and makes the run
 *  not fresh, so it is tried again within minutes. */
async function refreshReference(edited: string | null, counted: number) {
  const before = await heldCopy<ReferenceCopy>(KEYS.reference);
  let error: string | null = null;
  // An answer that leaves out more than a tenth of the chokepoints counted now is short: a failure.
  const fetcher = referenceIfRevised(edited, Math.max(1, Math.floor(0.9 * counted)));
  try {
    const r = await cached(KEYS.reference, REFERENCE_TTL, async (v?: Conditional) => { try { return await fetcher(v); } catch (e: any) { error = String(e?.message || e).slice(0, 300); throw e; } }, { conditional: true, maxAgeSec: 0, grace: 0 });
    if (r.stale) throw new Error(error || 'PortWatch did not answer');
    referenceTrouble = null;
    if (referenceCheck?.outcome === 'revised' && before) {
      const changes = materialRevisions(before.data?.totals, r.data.totals);
      if (changes.length) { const rev: Revision = { at: new Date().toISOString(), changes }; kvSet(REF_REVISED_KV, rev); }
    }
    return { ok: true as const, fetchedAt: r.fetchedAt, check: referenceCheck };
  } catch (e: any) {
    const message = String(error || e?.message || e).slice(0, 300);
    referenceTrouble = { message, since: referenceTrouble?.since || new Date().toISOString() };
    referenceCheck = { at: new Date().toISOString(), requests: 0, outcome: 'failed', error: message };
    return { ok: false as const, error: message, heldAt: before?.fetchedAt ?? null };
  }
}
/** The older daily totals of the chokepoints whose fall below the reference level began before the
 *  counts held: read again after each edit of the daily layer (one request), and only when some fall
 *  goes back that far. */
async function refreshHistory(view: ChokepointView) {
  const need = view.computed.filter((c) => c.needsHistory).map((c) => c.id);
  if (!need.length) return { ok: true as const, read: [] as string[] };
  // Up to five weeks into the counts held (from their first day held: a copy made for fewer days starts later).
  const from = historyFrom(); const to = [addDays(view.heldFrom, 35), view.latestDate].sort()[0];
  const held = await heldCopy<HistoryCopy>(KEYS.history);
  const h = held?.data;
  if (h && h.edited === view.dataUpdated && need.every((id) => h.ids.includes(id)) && h.from <= from && h.to >= addDays(view.heldFrom, -1)) return { ok: true as const, read: [] as string[] };
  let error: string | null = null;
  try {
    const r = await cached(KEYS.history, REFERENCE_TTL, async () => { try { return await fetchHistory(need, from, to, view.dataUpdated); } catch (e: any) { error = String(e?.message || e).slice(0, 200); throw e; } }, { maxAgeSec: 0, grace: 0 });
    if (r.stale) throw new Error(error || 'PortWatch did not answer');
    return { ok: true as const, read: need };
  } catch (e: any) { return { ok: false as const, read: [] as string[], error: String(error || e?.message || e).slice(0, 200), heldAt: held?.fetchedAt ?? null }; }
}
export async function refreshShipping(ctx?: ShipCtx) {
  let cv: Awaited<ReturnType<typeof chokepointView>>;
  try { cv = await chokepointView({ grace: 0, maxAgeSec: ctx?.maxAgeSec }); } catch (e) {
    // The daily counts cannot be read (and no copy is held): the register is read on its own, so a
    // closure or a conflict it lists still reaches those who follow the countries concerned.
    const d = await loadDisruptions({ grace: 0, maxAgeSec: ctx?.maxAgeSec });
    const pos = await chokepointPositions().catch(() => new Map<string, { lat?: number; lon?: number }>());
    const reg = registerRound(d, (id) => coastalCountries(pos.get(id)?.lat, pos.get(id)?.lon).ids, ctx);
    await noteMissingLayers(ctx?.now ?? Date.now());
    if (reg.recorded) publishRun('shipping', true);
    lastRegisterOnly = { recorded: reg.recorded, error: 'error' in d.status ? d.status.error : undefined, count: d.events.length };
    throw e;
  }
  lastRegisterOnly = null;
  // The reference counts (no request unless PortWatch edited its daily layer), then, for falls below
  // them that began before the counts held, the older totals; the view is built again with both.
  // The view is built again from the copies just read, with no request (an unedited hour stays at two).
  const reference = await refreshReference(cv.view.dataUpdated, cv.view.chokepoints.filter((c) => c.week.avg != null).length);
  if (reference.ok) cv = await viewFrom(cv.read.r, cv.read.d);
  const history = reference.ok ? await refreshHistory(cv.view) : { ok: true as const, read: [] as string[] };
  if (history.read.length) cv = await viewFrom(cv.read.r, cv.read.d);
  const { view, stale, fetchedAt, disruptions } = cv;
  const alertEnd = weekEnd(view.latestDate);
  const lastWeek = kvGet<string | null>(LAST_WEEK_KV, null);
  const { lookback, missed } = lookbackSince(lastWeek, alertEnd);
  // Weeks the terminal did not evaluate in time (it was off when PortWatch published them): their falls are marked as found late.
  const lateSince = missed > 0 ? ctx?.lastSuccessAt ?? `${lastWeek}T23:59:59Z` : undefined;
  // No chokepoint down this week is a real state, so an empty list of falls is a baseline. The two rules
  // have their own producers: the sudden-drop rule's first run after it arrived is a silent baseline.
  // Without the 2022–23 counts the second rule cannot be judged at all (its empty list is not a state of
  // the world), so its producer is left alone until they are held: never a baseline taken from nothing.
  const all = stale ? [] : fallChanges(view, { lookback, lateSince });
  const none = { baseline: false, recorded: 0 };
  const falls = stale ? none : emitNew('shipping', all.filter((c) => !isDropKey(c.key)), undefined, { minBaseline: 0 });
  const drops = stale || !view.hasReference ? none : emitNew(DROP_PRODUCER, all.filter((c) => isDropKey(c.key)), undefined, { minBaseline: 0 });
  if (!stale && (!lastWeek || alertEnd > lastWeek)) kvSet(LAST_WEEK_KV, alertEnd);
  // The register: its events as changes (the first read is a silent baseline).
  const rs = disruptions.status;
  const reg = registerRound(disruptions, (id) => { const c = view.chokepoints.find((x) => x.id === id); return coastalCountries(c?.lat, c?.lon).ids; }, ctx);
  await noteMissingLayers(ctx?.now ?? Date.now());
  const recorded = falls.recorded + drops.recorded + reg.recorded;
  const last = kvGet<string | null>(LATEST_KV, null);
  const changed = last !== null && last !== view.latestDate;
  if (last !== view.latestDate) kvSet(LATEST_KV, view.latestDate);
  const published = publishRun('shipping', changed || recorded > 0 || (reference.ok && (reference.check?.outcome === 'revised')) || history.read.length > 0);
  return { latestDate: view.latestDate, stale, baseline: falls.baseline, recorded, falls: falls.recorded, drops: drops.recorded, register: { ...reg, stale: !('fetchedAt' in rs) || !!rs.stale, error: 'error' in rs ? rs.error : undefined, lastEdited: 'lastEdited' in rs ? rs.lastEdited : undefined },
    reference, history, below: view.chokepoints.filter((c) => c.belowSince).length,
    published, changed: changed || recorded > 0, fetchedAt, dataUpdated: view.dataUpdated, lookback, missed, trouble: [...trouble.values()].map((t) => t.message) };
}
/** The reference check in words, for the job's detail on the Data page. */
function referenceWords(r: Awaited<ReturnType<typeof refreshShipping>>) {
  const ref = r.reference;
  if (!ref.ok) return `the ${REFERENCE_LABEL} counts could not be read (${ref.error.slice(0, 120)})${ref.heldAt ? `; the copy read ${ref.heldAt.slice(0, 10)} stays in use` : '; none is held yet, so no chokepoint is compared with them'}`;
  const c = ref.check;
  const what = !c || c.outcome === 'unedited' ? 'unchanged (no request: the daily layer was not edited)' : c.outcome === 'unchanged' ? 'checked after PortWatch’s update, unchanged' : c.outcome === 'revised' ? 'PortWatch revised them: read again' : 'read';
  const hist = r.history.ok ? (r.history.read.length ? `; older totals read for ${r.history.read.map((id) => chokepointName.get(id) || id).join(', ')}` : '') : `; older totals could not be read (${r.history.error})`;
  return `the ${REFERENCE_LABEL} counts ${what}${hist}`;
}
/** What the last run that could not read the counts did with the register (for the job's error). */
let lastRegisterOnly: { recorded: number; error?: string; count: number } | null = null;
let started = false;
function startRefresh() {
  if (started) return; started = true;
  // PortWatch updates its counts weekly (Tuesdays, about 11:20 UTC). The layer's edit date is checked
  // every hour (about 10 KB) and the counts fetched again only when it changed, so a new week shows
  // within the hour, and a failed check is tried again within minutes.
  registerJob({
    id: 'shipping', label: 'Ships through sea chokepoints (IMF PortWatch)', group: 'world', everyMs: HOUR_MS, firstDelayMs: 90_000, sourceIds: [SOURCE_ID, DISRUPTION_SOURCE_ID],
    rhythm: 'weekly, on Tuesdays, 2 to 8 days behind; the register when events happen (edit dates checked hourly)', expectNewestDays: OVERDUE_DAYS,
    run: async (ctx) => {
      let r: Awaited<ReturnType<typeof refreshShipping>>;
      try { r = await refreshShipping(ctx); } catch (e: any) {
        const reg = lastRegisterOnly;
        throw new Error(`${String(e?.message || e)}${reg ? `; the disruption register was read on its own (${reg.error ? `failed: ${reg.error.slice(0, 100)}` : `${reg.count} events${reg.recorded ? `, ${reg.recorded} new recorded` : ''}`})` : ''}`);
      }
      const reg = r.register.error ? `the register failed (${r.register.error.slice(0, 120)})` : `the register ${r.register.stale ? 'is an older copy' : 'is current'}${r.register.lastEdited ? ` (last edited ${r.register.lastEdited.slice(0, 10)}; it changes when events happen)` : ''}`;
      return {
        detail: `Counts to ${r.latestDate}${r.dataUpdated ? ` (PortWatch updated them ${r.dataUpdated.slice(0, 16).replace('T', ' ')} UTC)` : ''}${r.stale ? `; older copy: ${r.trouble[0] || 'PortWatch did not answer'}` : ''}; ${referenceWords(r)}; ${reg}${r.recorded ? `; ${r.recorded} new change${r.recorded === 1 ? '' : 's'} recorded` : ''}${r.missed ? `; caught up ${r.missed} week${r.missed === 1 ? '' : 's'} not evaluated while the terminal was off` : ''}`,
        // The register is event-driven (months may pass without an edit), so `newest` is the counts' latest
        // day only. The reference copy is confirmed at every run (its retrieval time moves with the counts'),
        // and the older totals only need reading again after PortWatch's weekly edit: fetchedAt is the
        // oldest copy relied on, a held copy's own date when reading it again failed.
        fresh: !r.stale && !r.register.stale && r.reference.ok && r.history.ok,
        fetchedAt: [r.fetchedAt, r.reference.ok ? r.reference.fetchedAt : r.reference.heldAt, r.history.ok ? null : r.history.heldAt].filter((x): x is string => !!x).sort()[0],
        newest: r.latestDate, recorded: r.recorded, changed: r.changed,
      };
    },
  });
}

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }
/** For a page that has no copy to show while PortWatch fails: when the shipping job asks again (its
 *  next try, from the scheduler), so the reader knows the terminal keeps asking by itself. */
export function nextTryText() {
  const at = jobStatus('shipping')?.nextAt;
  return at && isDay(at.slice(0, 10)) ? ` The terminal asks again by itself at ${at.slice(11, 16)} UTC on ${fmtDay(at.slice(0, 10))}; the Data page shows each attempt.` : '';
}
/** Answers a route; `fromJob`: the figures come from the copy the shipping job keeps (its next try is named on failure). */
const send = (fn: (req: Request) => Promise<unknown>, fromJob = false) => (req: Request, res: Response) => {
  fn(req).then((out) => res.json(out)).catch((e: any) => {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    console.warn('[shipping]', req.path, String(e?.message || e).slice(0, 200));
    res.status(502).json({ error: `IMF PortWatch did not answer: ${String(e?.message || e).slice(0, 300).replace(/\.?$/, '.')}${fromJob ? nextTryText() : ''}` });
  });
};
/** GET /api/shipping, /api/shipping/chokepoint/:id and /api/shipping/country/:iso3, and the refresh loop
 *  (off for tests: `{ refresh: false }`). */
export function registerShippingRoutes(api: Router, opts: { refresh?: boolean } = {}) {
  api.get('/shipping', send(() => shippingOverview(), true));
  api.get('/shipping/chokepoint/:id', send(async (req) => {
    const id = String(req.params.id);
    if (!/^chokepoint\d{1,3}$/.test(id)) throw new HttpError(400, 'Use a PortWatch chokepoint id, such as chokepoint6');
    const out = await chokepointDetail(id);
    if (!out) throw new HttpError(404, `PortWatch has no chokepoint called ${id}`);
    return out;
  }, true));
  api.get('/shipping/country/:iso3', send(async (req) => {
    const iso3 = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso3)) throw new HttpError(400, 'Use a three-letter country code, such as EGY');
    if (!getEntity(`country:${iso3}`)) throw new HttpError(404, `No country has the code ${iso3}`);
    return countryPorts(iso3);
  }));
  if (opts.refresh !== false) startRefresh();
}
