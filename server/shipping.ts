// Shipping lanes and ports, from IMF PortWatch (public ArcGIS FeatureServer layers, no key, no log-in).
//
//   • Chokepoints: ships passing each of the 28 sea passages PortWatch tracks, per day and by vessel
//     type (Daily_Chokepoints_Data), at their locations (PortWatch_chokepoints_database). The terminal
//     works out the 7-day average, the same days a year earlier, the 2025 daily average and a one-year
//     7-day moving average. Those are its own calculations from PortWatch's daily counts.
//   • Disruptions: PortWatch's own register of events that affected ports and chokepoints
//     (portwatch_disruptions_database). It is shown as the register says, never explained by us.
//   • Ports: a country's ports with their shares of its sea trade (PortWatch_ports_database), and port
//     calls and estimated cargo tonnes over the last 28 days against the same days a year earlier
//     (Daily_Ports_Data, summed by the provider's own statistics queries).
// PortWatch counts ships from their AIS transponder signals, updates weekly (Tuesdays) 2–8 days behind,
// and revises earlier days, so copies are kept 12 hours. The layers are pinned by name: one that
// disappears is a failure (the Data page shows it), never a silent switch to another service.
// Nothing from PortWatch is stored in the repository; it is fetched when a page asks.
import type { Router, Request, Response } from 'express';
import { cached, fetchJson, nameProvider, type Cached } from './cache.js';
import { registerOverlay, registerLayer, validLonLat, type MapPoint, type OverlayPayload } from './mapRegistry.js';
import { registerChangeKind, emitNew, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob } from './schedule.js';
import { getEntity } from './graph.js';
import { LEVELS, levelFor, fmtShips, fmtPct, type Level } from '../shared/shipping.js';
export { LEVELS, levelFor, fmtShips, fmtPct, type Level };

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

const TTL = 12 * 3600;
/** The longer baseline: a fixed calendar year, always named with its year. */
export const BASELINE_YEAR = 2025;
/** The alert rule: a week's average (Monday to Sunday) 30% or more below the same days a year earlier…
 *  …for the first time after four weeks that were not (weekly counts at mid-size chokepoints swing by
 *  a quarter either way, so a fall is new only after a quiet spell)… */
export const ALERT_FALL_PCT = -30;
/** …and once more if that same fall deepens to half or more (the map's "down by half or more"). */
export const ALERT_DEEP_PCT = -50;
export const ALERT_QUIET_WEEKS = 4;
/** …reported in the latest complete week, or the week before (a refresh that was missed catches up,
 *  under the same key)… */
const ALERT_LOOKBACK = 2;
/** …for a fall that began at most this many weeks ago (an older one is followed no further). */
export const ALERT_EPISODE_WEEKS = 12;
const ALERT_WEEKS = ALERT_EPISODE_WEEKS + ALERT_QUIET_WEEKS;
/** …at a chokepoint that had at least this many ships a day then (below it a handful of ships either
 *  way swings the percentage). */
export const ALERT_MIN_SHIPS = 5;
/** Days of daily chokepoint counts fetched before the latest date: a year of 7-day averages, the same
 *  days a year earlier, and the alert rule's earlier weeks with their own year-earlier weeks. Alert
 *  weeks end on the last Sunday, up to 6 days before the latest date; the oldest starts 7 × 16 − 1
 *  days before that, and its year-earlier week a year and a day earlier still across a 29 February. */
export const FETCH_DAYS = 7 * ALERT_WEEKS + 367 + 6;
export const PORT_WINDOW_DAYS = 28;
/** The country layer leaves out countries with fewer port calls than this a year earlier. */
export const LAYER_MIN_CALLS = 30;
/** The latest day is normally 2 to 9 days old (data to Sunday, published on Tuesday); older than this
 *  means PortWatch has missed a weekly update, with a day's slack for a late one. */
export const OVERDUE_DAYS = 10;

export const KEYS = {
  chokepoints: 'portwatch:chokepoints',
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

/** ArcGIS answers HTTP 200 with an `error` object when a layer is gone or a query is refused. */
export function checkArcgis(layer: string, j: any) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`PortWatch layer ${layer} sent an empty or unreadable answer`);
  if (j.error) {
    const e = j.error || {};
    const why = [e.message, ...(Array.isArray(e.details) ? e.details : [])].filter((x, i, a) => typeof x === 'string' && x && a.indexOf(x) === i).join(' ');
    const gone = e.code === 499 || /does not exist|inaccessible|Invalid URL|not found/i.test(why);
    throw new Error(`PortWatch layer ${layer} ${gone ? 'is missing or inaccessible' : 'refused the query'} (ArcGIS ${e.code ?? 'error'}: ${why || 'no reason given'})`.slice(0, 300));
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
async function layerInfo(layer: string) {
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
const editedOf = (info: any) => { const t = info?.editingInfo?.dataLastEditDate ?? info?.editingInfo?.lastEditDate; return typeof t === 'number' && Number.isFinite(t) ? new Date(t).toISOString() : null; };
/** The provider's own page for a chokepoint, port or event (ArcGIS Hub page ids). */
const pageUrl = (pageid: unknown) => (typeof pageid === 'string' && /^[0-9a-f]{32}$/.test(pageid) ? `${PW_SITE}pages/${pageid}` : undefined);

export interface ChokepointBundle { info: any; meta: any; latest: any; days: any[]; base: any; }
export async function fetchChokepoints(): Promise<ChokepointBundle> {
  const info = await layerInfo(PW_LAYERS.chokepointDays);
  const meta = await query(PW_LAYERS.chokepoints, { where: '1=1', outFields: 'portid,portname,lat,lon,pageid,industry_top1,industry_top2,industry_top3', returnGeometry: 'false', orderByFields: 'portid ASC' });
  const latest = await query(PW_LAYERS.chokepointDays, { where: '1=1', outStatistics: LATEST });
  const last = latestOf(latest);
  if (!last) throw new Error(`PortWatch layer ${PW_LAYERS.chokepointDays} gave no latest date`);
  const days = await queryPaged(PW_LAYERS.chokepointDays, { where: `date >= DATE '${addDays(last, -FETCH_DAYS)}' AND date <= DATE '${last}'`, outFields: DAY_FIELDS.join(','), orderByFields: 'date ASC,portid ASC', returnGeometry: 'false' }, 10000);
  const base = await query(PW_LAYERS.chokepointDays, {
    where: `date >= DATE '${BASELINE_YEAR}-01-01' AND date <= DATE '${BASELINE_YEAR}-12-31'`,
    outStatistics: stats([['avg', 'n_total', 'avg_total'], ...VESSEL_TYPES.map((t): [string, string, string] => ['avg', t.field, `avg_${t.key}`]), ['count', 'n_total', 'days']]),
    groupByFieldsForStatistics: 'portid',
  });
  return { info, meta, latest, days, base };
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
export async function fetchDisruptions() {
  const info = await layerInfo(PW_LAYERS.disruptions);
  const events = await queryPaged(PW_LAYERS.disruptions, { where: '1=1', outFields: 'eventid,eventtype,eventname,htmlname,alertlevel,country,fromdate,todate,severitytext,editdate,affectedports,n_affectedports,pageid', orderByFields: 'fromdate DESC', returnGeometry: 'false' }, 2000);
  return { info, events };
}
const portsLatest = () => cached(KEYS.portsLatest, TTL, () => query(PW_LAYERS.portDays, { where: '1=1', outStatistics: LATEST }));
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
  /** The 7-day average every 7 days for the last year, ending on the latest date (dates: `sparkDates`). */
  spark: (number | null)[];
  industries: string[];
  /** Register events that name this chokepoint, newest first. */
  events: Disruption[];
}
interface Computed extends ChokepointSummary { weeks: { to: string; avg: number | null; before: number | null; pct: number | null }[]; }
export interface ChokepointView {
  latestDate: string; start: string; dataUpdated: string | null; sparkDates: string[];
  chokepoints: ChokepointSummary[]; counts: Record<Level, number>; rows: { read: number; skipped: number; duplicates: number };
  /** Internal: aligned daily counts per chokepoint, for the one-chokepoint series. */
  series: Map<string, (Counts | undefined)[]>; computed: Computed[];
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

/** Everything the page, the map and the alert rule need, from one copy of the provider's answers. */
export function buildChokepoints(b: ChokepointBundle, events: Disruption[] = []): ChokepointView {
  const meta = parseMeta(b?.meta);
  // The latest date PortWatch reports; if that answer is unreadable, the newest day among the rows.
  let latest = latestOf(b?.latest);
  if (!latest) for (const a of rowsOfPages(b?.days)) { const d = dayOf(a.date); if (d && (!latest || d > latest)) latest = d; }
  if (!latest) throw new Error('PortWatch sent no daily chokepoint counts');
  const start = addDays(latest, -FETCH_DAYS);
  const { byPort, names, read, skipped, duplicates } = alignDays(b.days, start, latest);
  const base = parseBaseline(b?.base);
  const ids = [...new Set([...meta.keys(), ...byPort.keys()])].filter((id) => /^chokepoint\d+$/.test(id)).sort(byNumber);
  const yearIdx = daysBetween(start, addDays(latest, -364)); // the first day of the one-year charts
  const sparkDates: string[] = []; for (let k = 52; k >= 0; k--) sparkDates.push(addDays(latest, -7 * k));
  // The alert rule's weeks run Monday to Sunday, ending on the last Sunday on or before the latest day.
  const alertEnd = weekEnd(latest);
  const computed: Computed[] = ids.map((id) => {
    const arr = byPort.get(id); const m = meta.get(id);
    const weekAt = (end: string, k: number) => { const to = addDays(end, -7 * k); const from = addDays(to, -6); return { now: windowStat(arr, start, from, to), before: windowStat(arr, start, shiftYears(from, -1), shiftYears(to, -1)) }; };
    const { now: week, before: yearAgo } = weekAt(latest!, 0);
    const changeByType = {} as Record<VesselKey, number | null>;
    for (const k of VKEYS) changeByType[k] = round(pctChange(week.byType[k], yearAgo.byType[k]), 1);
    const bl = base.get(id);
    const ma = movingAverage(arr, 'total', yearIdx);
    const weeks = Array.from({ length: ALERT_WEEKS }, (_, k) => { const w = !k && alertEnd === latest ? { now: week, before: yearAgo } : weekAt(alertEnd, k); return { to: w.now.to, avg: w.now.avg, before: w.before.avg, pct: pctChange(w.now.avg, w.before.avg) }; });
    // The level is judged on the change as published (one decimal) and written, so colour and words agree.
    const changePct = round(pctChange(week.avg, yearAgo.avg), 1);
    return {
      id, name: m?.name || names.get(id) || id, lat: m?.lat, lon: m?.lon, url: m?.url || PW_SITE, latestDate: latest!,
      week: roundWin(week), yearAgo: roundWin(yearAgo), changePct, changeByType,
      baseline: bl ? { year: BASELINE_YEAR, avg: round(bl.avg), byType: Object.fromEntries(VKEYS.map((k) => [k, round(bl.byType[k])])) as Record<VesselKey, number | null>, days: bl.days } : null,
      vsBaselinePct: round(pctChange(week.avg, bl?.avg), 1), level: week.avg == null ? 'nocmp' : levelFor(changePct),
      fewShips: yearAgo.avg != null && yearAgo.avg < ALERT_MIN_SHIPS,
      spark: sparkDates.map((d) => round(ma[daysBetween(addDays(latest!, -364), d)] ?? null, 1)),
      industries: m?.industries || [], events: events.filter((e) => e.chokepoints.includes(id)), weeks,
    };
  });
  const counts = Object.fromEntries(LEVELS.map((l) => [l.key, computed.filter((c) => c.level === l.key).length])) as Record<Level, number>;
  return { latestDate: latest, start, dataUpdated: editedOf(b?.info), sparkDates, chokepoints: computed.map(({ weeks: _w, ...pub }) => pub), counts, rows: { read, skipped, duplicates }, series: byPort, computed };
}
const roundWin = (w: WindowStat): WindowStat => ({ ...w, avg: round(w.avg), byType: Object.fromEntries(VKEYS.map((k) => [k, round(w.byType[k])])) as Record<VesselKey, number | null> });

/** One chokepoint's last year: 7-day moving averages by vessel type, and the daily totals. */
export function chokepointSeries(v: ChokepointView, id: string) {
  const c = v.chokepoints.find((x) => x.id === id);
  if (!c) return null;
  const arr = v.series.get(id); const first = daysBetween(v.start, addDays(v.latestDate, -364));
  const dates: string[] = []; for (let i = 364; i >= 0; i--) dates.push(addDays(v.latestDate, -i));
  const ma: Record<string, (number | null)[]> = { total: movingAverage(arr, 'total', first).map((x) => round(x)) };
  for (const k of VKEYS) ma[k] = movingAverage(arr, k, first).map((x) => round(x));
  return { ...c, dates, ma, daily: dates.map((_, i) => arr?.[first + i]?.total ?? null) };
}

const sizeOf = (c: ChokepointSummary) => Math.max(c.week.avg ?? 0, c.yearAgo.avg ?? 0);
/** "Strait of Hormuz · 2.9 ships a day (7-day average), −96% on a year earlier". */
export function pointLabel(c: ChokepointSummary) {
  if (c.week.avg == null) return `${c.name} · no counts for the 7 days to ${fmtDay(c.latestDate)}`;
  return `${c.name} · ${fmtShips(c.week.avg)} ships a day (7-day average), ${c.changePct == null ? 'no year-earlier comparison' : `${fmtPct(c.changePct)} on a year earlier`}`;
}
/** Register events worth naming beside a chokepoint's figures: still open, or ended within the year. */
const currentEvents = (c: ChokepointSummary) => c.events.filter((e) => e.noEnd || (e.to && e.to >= addDays(c.latestDate, -365)));
export function pointDetail(c: ChokepointSummary) {
  const types = VESSEL_TYPES.map((t) => (c.week.byType[t.key] == null ? null : `${t.short} ${fmtShips(c.week.byType[t.key]!)}`)).filter(Boolean).join(', ');
  return [
    `Week to ${fmtDay(c.latestDate)}`,
    types && `${types} a day`,
    c.yearAgo.avg != null ? `a year earlier ${fmtShips(c.yearAgo.avg)} a day` : 'no complete count for the same days a year earlier',
    c.fewShips && `fewer than ${ALERT_MIN_SHIPS} ships a day a year earlier, so a few ships either way swing the percentage`,
    ...currentEvents(c).slice(0, 2).map((e) => `PortWatch disruption register: ${eventText(e)}`),
  ].filter(Boolean).join(' · ');
}
export function overlayFrom(v: ChokepointView, fetchedAt?: string, stale?: boolean): OverlayPayload {
  const order = (l: Level) => LEVELS.findIndex((x) => x.key === l);
  const points: MapPoint[] = v.chokepoints.filter((c) => c.lon != null && c.lat != null)
    .sort((a, b) => order(a.level) - order(b.level) || sizeOf(b) - sizeOf(a))
    .map((c) => ({ id: c.id, lon: c.lon!, lat: c.lat!, label: pointLabel(c), level: c.level, size: c.week.avg ?? undefined, when: c.latestDate, detail: pointDetail(c), url: c.url, sourceId: SOURCE_ID }));
  const n = (l: Level) => v.counts[l];
  const yr = String(+v.latestDate.slice(0, 4) - 1);
  const left = v.chokepoints.length - points.length;
  // The counts are the overlay's source; events quoted in the details carry the register's own citation
  // in the note (the map's legend names one source per line it lists).
  const quotesRegister = v.chokepoints.some((c) => c.lon != null && c.lat != null && currentEvents(c).length);
  return {
    id: 'chokepoints', label: 'Shipping chokepoints: ships a day', categories: LEVELS.map(({ key, label }) => ({ key, label })), points,
    sizeLabel: 'ships a day, 7-day average', sizeScale: 'sqrt',
    sourceIds: [SOURCE_ID], fetchedAt, stale,
    note: `${points.length} chokepoints tracked by IMF PortWatch${left ? ` (${left} more without a position on the map)` : ''}: ships a day in the week to ${fmtDay(v.latestDate)} against the same days of ${yr}${n('down50') ? `; ${n('down50')} down by half or more` : ''}${n('down15') ? `; ${n('down15')} down 15–50%` : ''}. Ships are counted from their AIS signals and PortWatch revises the counts later. ${CITATION}.${quotesRegister ? ` Events named in the details are from PortWatch’s disruption register (${DISRUPTION_CITATION}).` : ''}`,
  };
}

// ───────────────────────── Alerts: a chokepoint's traffic collapses ─────────────────────────
registerChangeKind('shipping', 'Shipping disruptions', '🚢');
/** A change for each chokepoint whose traffic has just fallen. A fall is a run of weeks (Monday to
 *  Sunday), up to the latest complete week, each 30% or more below the same days a year earlier, after
 *  four weeks that were not. It is reported when it begins and once more if it deepens to half or
 *  more: each step in the week it is first reached, if that is the latest week or the one before (a
 *  refresh that was missed catches up). Only the deepest step reached so far is ever offered, so a
 *  fall that is already down by half in its first week is reported once. Keys carry the chokepoint and
 *  the ISO week the fall began (`shipping:fall30:…`, then `shipping:fall50:…`), whatever weekday
 *  PortWatch's latest day is, so nothing is repeated; both share a group, so views show the deeper.
 *  PortWatch names no countries for its chokepoints, so the change carries none and names the
 *  chokepoint in its title. */
export function fallChanges(v: ChokepointView): Change[] {
  const out: Change[] = [];
  const step = (p: number | null) => (p == null ? 0 : p <= ALERT_DEEP_PCT ? 2 : p <= ALERT_FALL_PCT ? 1 : 0);
  for (const c of v.computed) {
    const W = c.weeks; // the latest complete week first
    let run = 0; while (run < W.length && step(W[run].pct) > 0) run++;
    if (!run || run > ALERT_EPISODE_WEEKS) continue; // no fall, or one that began too long ago to follow
    const quiet = W.slice(run, run + ALERT_QUIET_WEEKS);
    if (quiet.length < ALERT_QUIET_WEEKS || !quiet.every((w) => w.pct != null && step(w.pct) === 0)) continue;
    const first = W[run - 1];
    if ((first.before ?? 0) < ALERT_MIN_SHIPS) continue;
    // The deepest step so far, and the week it was first reached.
    let deepest = 0; let at = run - 1;
    for (let k = run - 1; k >= 0; k--) if (step(W[k].pct) > deepest) { deepest = step(W[k].pct); at = k; }
    if (at >= ALERT_LOOKBACK) continue; // reported when it was reached
    const w = W[at];
    if (w.avg == null || w.pct == null || w.before == null) continue;
    const began = isoWeek(first.to);
    const ev = c.events.filter((e) => e.noEnd || (e.to && e.to >= addDays(w.to, -60))).slice(0, 2);
    out.push({
      key: `shipping:${deepest === 2 ? 'fall50' : 'fall30'}:${c.id}:${began}`, grp: `shipping:fall:${c.id}:${began}`, kind: 'shipping', entityIds: [],
      title: `${c.name}: ships a day down ${Math.round(-w.pct)}% on a year earlier`,
      detail: `${fmtShips(w.avg)} ships a day in the week to ${fmtDay(w.to)} (7-day average), against ${fmtShips(w.before)} in the same days of ${+w.to.slice(0, 4) - 1}.${at < run - 1 ? ` The fall began in the week to ${fmtDay(first.to)} (${fmtPct(first.pct!)}).` : ''} Ships are counted from their AIS signals; PortWatch revises the counts later.${ev.length ? ` PortWatch's disruption register lists ${ev.map(eventText).join('; ')}.` : ''} ${CITATION}.`,
      url: c.url, sourceId: SOURCE_ID, quality: 'estimate', importance: 7, magnitude: Math.round(-w.pct), at: `${w.to}T12:00:00Z`,
    });
  }
  return out;
}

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
async function loadDisruptions() {
  try {
    const d = await cached(KEYS.disruptions, TTL, fetchDisruptions);
    // The port list only names ports: if it cannot be had, the register still shows (with counts).
    const names = await cached(KEYS.portNames, PORT_NAMES_TTL, fetchPortNames).then((r) => parsePortNames(r.data), () => null);
    const events = parseDisruptions(d.data, names);
    return { events, status: { ...registerStatus(d.data, events), fetchedAt: d.fetchedAt, stale: d.stale, portsNamed: names != null } };
  } catch (e: any) { return { events: [] as Disruption[], status: { error: String(e?.message || e).slice(0, 300) } }; }
}
/** The chokepoints, built once per copy of the provider's answers. */
export async function chokepointView(opts: { grace?: number } = {}) {
  const r: Cached<ChokepointBundle> = await cached(KEYS.chokepoints, TTL, fetchChokepoints, opts);
  const d = await loadDisruptions();
  const key = `${r.fetchedAt}|${'fetchedAt' in d.status ? `${d.status.fetchedAt}|${d.status.portsNamed}` : 'none'}`;
  if (!memo || memo.key !== key) memo = { key, view: buildChokepoints(r.data, d.events) };
  return { view: memo.view, fetchedAt: r.fetchedAt, stale: r.stale, disruptions: d };
}
const dataAgeDays = (latest: string) => Math.max(0, Math.floor((Date.now() - t0(latest)) / DAY_MS));
const METHOD = [
  'Ships a day: the average of PortWatch’s daily counts over the 7 days to the latest date. A year earlier: the same calendar days one year before. Change: the difference between the two, in percent. These, the 2025 daily average and the one-year 7-day moving averages are the terminal’s own calculations from PortWatch’s counts.',
  'Counts are ships detected from their AIS transponder signals as they pass each chokepoint; a ship with its transponder switched off is not counted. PortWatch updates the counts weekly, 2 to 8 days behind, and revises earlier days, so recent figures can change.',
  `A shipping alert is recorded when a chokepoint’s average over a week (Monday to Sunday) falls ${-ALERT_FALL_PCT}% or more below the same days a year earlier for the first time after ${ALERT_QUIET_WEEKS} weeks that were not, and once more if that fall deepens to ${-ALERT_DEEP_PCT}% or more, at chokepoints that had at least ${ALERT_MIN_SHIPS} ships a day a year earlier.`,
];
export async function shippingOverview() {
  const { view: v, fetchedAt, stale, disruptions } = await chokepointView();
  const age = dataAgeDays(v.latestDate);
  return {
    latestDate: v.latestDate, dataUpdated: v.dataUpdated, dataAgeDays: age, overdue: age > OVERDUE_DAYS,
    window: { from: addDays(v.latestDate, -6), to: v.latestDate, yearEarlierFrom: shiftYears(addDays(v.latestDate, -6), -1), yearEarlierTo: shiftYears(v.latestDate, -1) },
    baselineYear: BASELINE_YEAR, sparkDates: v.sparkDates, chokepoints: v.chokepoints, counts: v.counts, levels: LEVELS, vesselTypes: VESSEL_TYPES.map(({ key, label, short }) => ({ key, label, short })),
    fewShipsBelow: ALERT_MIN_SHIPS,
    disruptions: { events: disruptions.events, ...disruptions.status },
    citation: CITATION, disruptionCitation: DISRUPTION_CITATION, sourceIds: [SOURCE_ID, DISRUPTION_SOURCE_ID], fetchedAt, stale, method: METHOD,
  };
}
export async function chokepointDetail(id: string) {
  const { view, fetchedAt, stale } = await chokepointView();
  const s = chokepointSeries(view, id);
  return s && { ...s, baselineYear: BASELINE_YEAR, vesselTypes: VESSEL_TYPES.map(({ key, label, short }) => ({ key, label, short })), citation: CITATION, sourceIds: [SOURCE_ID], fetchedAt, stale };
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
registerOverlay('chokepoints', async () => { const { view, fetchedAt, stale } = await chokepointView(); return overlayFrom(view, fetchedAt, stale); });
registerLayer('portcalls', async () => { const r = await cached(KEYS.countries, TTL, fetchCountries); return portCallsLayer(r.data, r.fetchedAt, r.stale); });
nameProvider('portwatch', 'IMF PortWatch (chokepoints, ports, disruptions)', SOURCE_ID);

let lastLatest: string | null = null;
/** The weekly refresh: fresh counts (not an expired copy), the alert rule, and a word to open pages. */
export async function refreshShipping() {
  const { view, stale, fetchedAt } = await chokepointView({ grace: 0 });
  // No chokepoint down this week is a real state, so an empty list of falls is a baseline.
  const res = stale ? { baseline: false, recorded: 0 } : emitNew('shipping', fallChanges(view), undefined, { minBaseline: 0 });
  const changed = lastLatest !== null && lastLatest !== view.latestDate;
  lastLatest = view.latestDate;
  const published = publishRun('shipping', changed || res.recorded > 0);
  return { latestDate: view.latestDate, stale, ...res, published, changed: changed || res.recorded > 0, fetchedAt };
}
let started = false;
function startRefresh() {
  if (started) return; started = true;
  // PortWatch updates its counts weekly (Tuesdays); checked every 6 hours so a new week shows the same day.
  registerJob({
    id: 'shipping', label: 'Ships through sea chokepoints (IMF PortWatch)', group: 'world', everyMs: 6 * 3600_000, firstDelayMs: 90_000, sourceIds: [SOURCE_ID, DISRUPTION_SOURCE_ID],
    rhythm: 'weekly, on Tuesdays, 2 to 8 days behind', expectNewestDays: OVERDUE_DAYS,
    run: async () => {
      const r = await refreshShipping();
      return { detail: `Counts to ${r.latestDate}${r.stale ? ' (older copy: PortWatch did not answer)' : ''}${r.recorded ? `; ${r.recorded} new fall${r.recorded === 1 ? '' : 's'} recorded` : ''}`, fresh: !r.stale, fetchedAt: r.fetchedAt, newest: r.latestDate, recorded: r.recorded, changed: r.changed };
    },
  });
}

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }
const send = (fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
  fn(req).then((out) => res.json(out)).catch((e: any) => {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    console.warn('[shipping]', req.path, String(e?.message || e).slice(0, 200));
    res.status(502).json({ error: `IMF PortWatch did not answer: ${String(e?.message || e).slice(0, 300)}` });
  });
};
/** GET /api/shipping, /api/shipping/chokepoint/:id and /api/shipping/country/:iso3, and the refresh loop
 *  (off for tests: `{ refresh: false }`). */
export function registerShippingRoutes(api: Router, opts: { refresh?: boolean } = {}) {
  api.get('/shipping', send(() => shippingOverview()));
  api.get('/shipping/chokepoint/:id', send(async (req) => {
    const id = String(req.params.id);
    if (!/^chokepoint\d{1,3}$/.test(id)) throw new HttpError(400, 'Use a PortWatch chokepoint id, such as chokepoint6');
    const out = await chokepointDetail(id);
    if (!out) throw new HttpError(404, `PortWatch has no chokepoint called ${id}`);
    return out;
  }));
  api.get('/shipping/country/:iso3', send(async (req) => {
    const iso3 = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso3)) throw new HttpError(400, 'Use a three-letter country code, such as EGY');
    if (!getEntity(`country:${iso3}`)) throw new HttpError(404, `No country has the code ${iso3}`);
    return countryPorts(iso3);
  }));
  if (opts.refresh !== false) startRefresh();
}
