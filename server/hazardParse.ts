// Pure helpers for disaster alerts: parsing GDACS (its event API's GeoJSON and its RSS feeds) and
// Copernicus EMS rapid-mapping activations, and the rules that decide what is shown where. No
// network and no state here: server/hazards.ts fetches and keeps the data, and
// scripts/check-hazards.mts tests every rule offline on samples in the providers' own formats.
//
// GDACS (Global Disaster Alert and Coordination System, European Commission JRC and UN OCHA) gives
// each sudden-onset event an alert level from computer models run minutes to hours after it starts:
// Green (low expected humanitarian impact), Orange (medium) or Red (high). An event (one earthquake,
// one cyclone, one flood) is updated in "episodes"; `alertlevel` is the event's highest level so far
// and `episodealertlevel` the level of its latest episode, so the two together say how it evolved.
import { decodeEntities, textOf } from './newsParse.js';

export const HAZARD_TYPES = ['EQ', 'TC', 'FL', 'VO', 'DR', 'WF'] as const;
export type HazardType = (typeof HAZARD_TYPES)[number];
export const LEVELS = ['Red', 'Orange', 'Green'] as const;
export type AlertLevel = (typeof LEVELS)[number];
export const LEVEL_RANK: Record<AlertLevel, number> = { Green: 1, Orange: 2, Red: 3 };
export const TYPE_LABEL: Record<HazardType, { one: string; many: string }> = {
  EQ: { one: 'Earthquake', many: 'Earthquakes' }, TC: { one: 'Tropical cyclone', many: 'Tropical cyclones' }, FL: { one: 'Flood', many: 'Floods' },
  VO: { one: 'Volcanic eruption', many: 'Volcanic eruptions' }, DR: { one: 'Drought', many: 'Droughts' }, WF: { one: 'Forest fire', many: 'Forest fires' },
};
/** Days an Orange or Red alert stays on the list after its last update, and the country window. */
export const RECENT_DAYS = 30;
export const COUNTRY_DAYS = 90;
const DAY = 86400_000;

/** People GDACS's models estimate are exposed, where it gives a figure (earthquakes, cyclones). */
export interface Exposure {
  people: number;
  /** What the figure counts, in plain words. */
  measure: string;
  /** A second, wider figure (people in tropical-storm winds) where GDACS gives one. */
  wider?: { people: number; measure: string };
  /** The GDACS update the estimate belongs to (its modification time). */
  asOf?: string;
}

export interface HazardEvent {
  /** Event type and GDACS event id, e.g. "TC1001346": stable across updates. */
  id: string;
  type: HazardType;
  eventId: number;
  /** GDACS's id of the latest episode (update). For cyclones, floods, droughts and fires it counts the updates. */
  episodeId?: number;
  /** GDACS's own name, e.g. "Tropical Cyclone MURASU-26". */
  name: string;
  /** The storm, volcano or drought region's name where GDACS gives one. */
  eventName?: string;
  /** The event's highest alert level so far. */
  level: AlertLevel;
  score?: number;
  /** The alert level of the latest episode. */
  episodeLevel?: AlertLevel;
  /** Countries it concerns, by ISO 3166 alpha-3 code. */
  countries: string[];
  /** Places as GDACS names them (countries, or an offshore region with no country). */
  countryNames: string[];
  /** Start and latest date of the event, ISO in UTC. */
  from: string;
  to: string;
  /** When GDACS last changed the record. */
  modified?: string;
  /** GDACS's own "current" flag. */
  current: boolean;
  /** GDACS's severity line, e.g. "Magnitude 7M, Depth:18km". */
  severity?: string;
  severityValue?: number;
  severityUnit?: string;
  exposure?: Exposure;
  /** The GDACS report page. */
  url: string;
  lon?: number;
  lat?: number;
  glide?: string;
  /** Which GDACS channel the record came from. */
  via: 'api' | 'rss';
  /** When the copy it came from was retrieved. */
  retrievedAt?: string;
}

// ───────────────────────── Small parsers ─────────────────────────
export function normLevel(v: unknown): AlertLevel | undefined {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'red' ? 'Red' : s === 'orange' ? 'Orange' : s === 'green' ? 'Green' : undefined;
}
const isType = (v: unknown): v is HazardType => typeof v === 'string' && (HAZARD_TYPES as readonly string[]).includes(v);
/** GDACS dates: "2026-11-28T02:55:35" (UTC, no zone) in the API, "Sat, 28 Nov 2026 02:55:35 GMT" in RSS. */
export function gdacsDate(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const s = v.trim();
  const t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? Date.parse(`${s}Z`) : Date.parse(s);
  if (!Number.isFinite(t)) return undefined;
  const y = new Date(t).getUTCFullYear();
  return y >= 1990 && y <= 2100 ? new Date(t).toISOString() : undefined;
}
const num = (v: unknown) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : undefined; };
const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
/** GDACS sometimes leaves empty places in a name's list ("Drought in Aruba, , Brazil, Costa Rica, ,
 *  French Guiana"): the empty items are dropped; nothing else in the name changes. */
export const tidyName = (s: string) => s.replace(/,(\s*,)+/g, ',').replace(/\bin\s*,\s*/g, 'in ').replace(/[\s,]+$/, '');
const validPos = (lon: unknown, lat: unknown): lon is number => typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
const ISO3 = /^[A-Z]{3}$/;
/** A GDACS report link, made https; anything that is not a GDACS page is dropped. */
export function gdacsUrl(u: unknown, type: HazardType, eventId: number, episodeId?: number): string {
  const s = clean(u);
  if (/^https?:\/\/(www\.)?gdacs\.org\//i.test(s)) return s.replace(/^http:/i, 'https:').replace(/^https:\/\/gdacs\.org/i, 'https://www.gdacs.org');
  return `https://www.gdacs.org/report.aspx?eventid=${eventId}${episodeId ? `&episodeid=${episodeId}` : ''}&eventtype=${type}`;
}
/** "11.67 million", "0.715 million", "847", "10 thousand" → people. */
export function peopleNumber(s: string): number | undefined {
  const m = /([\d.,]+)\s*(million|thousand)?/i.exec(s);
  if (!m) return undefined;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return undefined;
  return Math.round(n * (m[2]?.toLowerCase() === 'million' ? 1e6 : m[2]?.toLowerCase() === 'thousand' ? 1e3 : 1));
}

/** Exposure from a GDACS population element. Only the two measures GDACS defines clearly are used:
 *  people in shaking of a given intensity (earthquakes) and people in hurricane-force winds
 *  (cyclones). Flood "population" lines mix deaths and displacement and disagree with the event's
 *  own description, so they are not shown as exposure. */
export function parseExposure(type: HazardType, unit: string, value: unknown, text: string, asOf?: string): Exposure | undefined {
  const people = num(value);
  if (people == null || people < 0) return undefined;
  if (type === 'EQ') {
    const m = /MMI\s*(>=|≥)?\s*([IVX]+)\b/i.exec(unit);
    if (!m) return undefined; // "in MMI -": no intensity given
    return { people: Math.round(people), measure: `people in shaking of intensity ${m[2].toUpperCase()}${m[1] ? ' or stronger' : ''} (Modified Mercalli scale)`, asOf };
  }
  if (type === 'TC' && /^pop74$/i.test(unit.trim())) {
    const w = /\(([\d.,]+\s*(?:million|thousand)?)\s+in\s+tropical\s+storm/i.exec(text);
    const wider = w ? peopleNumber(w[1]) : undefined;
    return { people: Math.round(people), measure: 'people in winds of 120 km/h or more (Category 1 or stronger)', ...(wider != null ? { wider: { people: wider, measure: 'people in tropical-storm winds' } } : {}), asOf };
  }
  return undefined;
}

// ───────────────────────── GDACS event API (GeoJSON) ─────────────────────────
/** Countries named by GDACS, resolved to ISO3 by the caller (the knowledge web's name index). */
export type NameResolver = (name: string) => string | undefined;

/** One GeoJSON feature of /gdacsapi/api/events/geteventlist/SEARCH. Undefined when it cannot be an
 *  event (unknown type, no id, no alert level or no date). */
export function parseApiFeature(f: any, retrievedAt?: string): HazardEvent | undefined {
  const p = f?.properties;
  if (!p || typeof p !== 'object') return undefined;
  const type = p.eventtype; const eventId = num(p.eventid); const level = normLevel(p.alertlevel);
  if (!isType(type) || eventId == null || eventId <= 0 || !Number.isInteger(eventId) || !level) return undefined;
  const from = gdacsDate(p.fromdate); const to = gdacsDate(p.todate) || from;
  if (!from || !to) return undefined;
  const episodeId = num(p.episodeid);
  const affected: any[] = Array.isArray(p.affectedcountries) ? p.affectedcountries : [];
  const countries = [...new Set([...affected.map((a) => clean(a?.iso3).toUpperCase()), clean(p.iso3).toUpperCase()].filter((c) => ISO3.test(c)))];
  const affNames = affected.map((a) => clean(a?.countryname)).filter(Boolean);
  // A single place is not split at its commas ("Off E. Coast Of N. Island, N.Z.").
  const countryNames = affNames.length ? [...new Set(affNames)] : clean(p.country) ? [clean(p.country).replace(/,\s*$/, '')] : [];
  const [lon, lat] = Array.isArray(f?.geometry?.coordinates) && f.geometry.type === 'Point' ? f.geometry.coordinates : [undefined, undefined];
  const sev = p.severitydata && typeof p.severitydata === 'object' ? p.severitydata : {};
  const severity = severityText(type, clean(sev.severitytext));
  return {
    id: `${type}${eventId}`, type, eventId, episodeId: episodeId != null && episodeId > 0 ? episodeId : undefined,
    name: tidyName(clean(p.name)) || `${TYPE_LABEL[type].one}${countryNames[0] ? ` in ${countryNames[0]}` : ''}`,
    eventName: clean(p.eventname) || undefined,
    level, score: num(p.alertscore), episodeLevel: normLevel(p.episodealertlevel),
    countries, countryNames,
    from, to, modified: gdacsDate(p.datemodified),
    current: p.iscurrent === true || String(p.iscurrent).toLowerCase() === 'true',
    severity, severityValue: num(sev.severity), severityUnit: clean(sev.severityunit) || undefined,
    url: gdacsUrl(p.url?.report, type, eventId, episodeId),
    ...(validPos(lon, lat) ? { lon, lat } : {}),
    glide: clean(p.glide) || undefined,
    via: 'api', retrievedAt,
  };
}
/** Floods carry "Magnitude 0" as their severity: that says nothing, so it is left out. */
function severityText(type: HazardType, s: string) {
  if (!s || /^magnitude 0\b/i.test(s) && type !== 'EQ') return undefined;
  return s;
}

/** Every usable event of an API answer (a FeatureCollection, or a list of features), and how many
 *  features were not usable. */
export function parseApiEvents(geo: any, retrievedAt?: string): { events: HazardEvent[]; skipped: number } {
  const feats: any[] = Array.isArray(geo) ? geo : Array.isArray(geo?.features) ? geo.features : [];
  const events: HazardEvent[] = []; let skipped = 0;
  for (const f of feats) { const e = parseApiFeature(f, retrievedAt); if (e) events.push(e); else skipped++; }
  return { events, skipped };
}

/** The fields kept when an API answer is cached: everything the parser reads, nothing else. */
export function trimFeature(f: any) {
  const p = f?.properties || {};
  return {
    type: 'Feature', geometry: f?.geometry?.type === 'Point' ? { type: 'Point', coordinates: f.geometry.coordinates } : null,
    properties: {
      eventtype: p.eventtype, eventid: p.eventid, episodeid: p.episodeid, name: p.name, eventname: p.eventname, alertlevel: p.alertlevel, alertscore: p.alertscore,
      episodealertlevel: p.episodealertlevel, episodealertscore: p.episodealertscore, iscurrent: p.iscurrent, country: p.country, iso3: p.iso3,
      affectedcountries: Array.isArray(p.affectedcountries) ? p.affectedcountries.map((a: any) => ({ iso3: a?.iso3, countryname: a?.countryname })) : [],
      fromdate: p.fromdate, todate: p.todate, datemodified: p.datemodified, severitydata: p.severitydata, glide: p.glide, url: { report: p.url?.report },
    },
  };
}

// ───────────────────────── GDACS RSS ─────────────────────────
function tag(block: string, name: string) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? textOf(m[1]) : undefined;
}
function attr(block: string, name: string, a: string) {
  const m = new RegExp(`<${name}\\b[^>]*\\b${a}="([^"]*)"`, 'i').exec(block);
  return m ? decodeEntities(m[1]) : undefined;
}
/** GDACS lists places as one comma-separated string ("Japan, China, Northern Mariana Islands,").
 *  It is split into countries when the parts are countries the resolver knows (both of two, or at
 *  least two thirds of a longer list, which may hold a territory it does not); otherwise it is one
 *  place ("South Of Sumbawa, Indonesia"), and any part that is a country still counts. */
export function splitPlaces(s: string, resolve?: NameResolver): { names: string[]; countries: string[] } {
  const whole = clean(s).replace(/,\s*$/, '');
  if (!whole) return { names: [], countries: [] };
  const parts = whole.split(',').map((x) => x.trim()).filter(Boolean);
  const isos = parts.map((x) => resolve?.(x));
  const countries = [...new Set(isos.filter((x): x is string => !!x && ISO3.test(x)))];
  const known = isos.filter(Boolean).length;
  if ((parts.length === 2 && known === 2) || (parts.length > 2 && known >= Math.ceil(parts.length * 2 / 3))) return { names: [...new Set(parts)], countries };
  return { names: [whole], countries };
}

/** Events in a GDACS RSS feed (rss.xml, rss_eq_3M.xml, rss_tc_3m.xml…). Items that are not events
 *  are skipped and counted. */
export function parseRssEvents(xml: unknown, resolve?: NameResolver, retrievedAt?: string): { events: HazardEvent[]; skipped: number; published?: string } {
  if (typeof xml !== 'string') return { events: [], skipped: 0 };
  const events: HazardEvent[] = []; let skipped = 0;
  for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)) {
    const b = m[0];
    const type = tag(b, 'gdacs:eventtype'); const eventId = num(tag(b, 'gdacs:eventid')); const level = normLevel(tag(b, 'gdacs:alertlevel'));
    const from = gdacsDate(tag(b, 'gdacs:fromdate')); const to = gdacsDate(tag(b, 'gdacs:todate')) || from;
    if (!isType(type) || eventId == null || eventId <= 0 || !Number.isInteger(eventId) || !level || !from || !to) { skipped++; continue; }
    const episodeId = num(tag(b, 'gdacs:episodeid'));
    const iso = clean(tag(b, 'gdacs:iso3')).toUpperCase();
    const places = splitPlaces(tag(b, 'gdacs:country') || '', resolve);
    const countries = [...new Set([...(ISO3.test(iso) ? [iso] : []), ...places.countries])];
    const lat = num(tag(b, 'geo:lat')); const lon = num(tag(b, 'geo:long'));
    const modified = gdacsDate(tag(b, 'gdacs:datemodified'));
    const sevText = severityText(type, clean(tag(b, 'gdacs:severity')));
    const eventName = clean(tag(b, 'gdacs:eventname')) || undefined;
    const exposure = parseExposure(type, attr(b, 'gdacs:population', 'unit') || '', attr(b, 'gdacs:population', 'value'), tag(b, 'gdacs:population') || '', modified);
    events.push({
      id: `${type}${eventId}`, type, eventId, episodeId: episodeId != null && episodeId > 0 ? episodeId : undefined,
      name: rssName(type, eventName, places.names), eventName,
      level, score: num(tag(b, 'gdacs:alertscore')), episodeLevel: normLevel(tag(b, 'gdacs:episodealertlevel')),
      countries, countryNames: places.names,
      from, to, modified,
      current: clean(tag(b, 'gdacs:iscurrent')).toLowerCase() === 'true',
      severity: sevText, severityValue: num(attr(b, 'gdacs:severity', 'value')), severityUnit: attr(b, 'gdacs:severity', 'unit') || undefined,
      ...(exposure ? { exposure } : {}),
      url: gdacsUrl(tag(b, 'link'), type, eventId, episodeId),
      ...(validPos(lon, lat) ? { lon, lat } : {}),
      glide: clean(tag(b, 'gdacs:glide')) || undefined,
      via: 'rss', retrievedAt,
    });
  }
  return { events, skipped, published: gdacsDate(/<channel>[\s\S]*?<pubDate>([^<]+)<\/pubDate>/i.exec(xml)?.[1]) };
}
/** The name GDACS's API would give (the RSS has none of its own). */
function rssName(type: HazardType, eventName: string | undefined, places: string[]) {
  if (type === 'TC') return `Tropical Cyclone ${eventName || ''}`.trim();
  if (type === 'VO') return `Eruption ${eventName || ''}`.trim();
  const where = places.length ? ` in ${places.join(', ')}` : '';
  return `${type === 'WF' ? 'Forest fires' : TYPE_LABEL[type].one}${where}`;
}

// ───────────────────────── Merging ─────────────────────────
const t = (s?: string) => (s ? Date.parse(s) : NaN);
/** The newer of two copies of one event: later modification, then later end, then the API's. */
function newer(a: HazardEvent, b: HazardEvent) {
  const am = t(a.modified), bm = t(b.modified);
  if (Number.isFinite(am) && Number.isFinite(bm) && am !== bm) return am > bm ? a : b;
  if (t(a.to) !== t(b.to)) return t(a.to) > t(b.to) ? a : b;
  if (a.via !== b.via) return a.via === 'api' ? a : b;
  return (t(a.retrievedAt) || 0) >= (t(b.retrievedAt) || 0) ? a : b;
}
/** One record per event. The API's records come first; RSS records add the exposure figures the API
 *  list lacks, and stand in for events the API did not return (when it is down). When the RSS holds
 *  a later update of an event than the API copy (an old copy of the event search, kept while the
 *  search does not answer), the update's level, dates and figures are taken from the RSS, and the
 *  API's country codes are kept, with any country the update adds. */
export function mergeEvents(api: HazardEvent[], rss: HazardEvent[]): HazardEvent[] {
  const by = new Map<string, HazardEvent>();
  for (const e of api) { const h = by.get(e.id); by.set(e.id, h ? newer(h, e) : e); }
  const rssBy = new Map<string, HazardEvent>();
  for (const e of rss) { const h = rssBy.get(e.id); rssBy.set(e.id, h ? newer(h, e) : e); }
  for (const r of rssBy.values()) {
    const h = by.get(r.id);
    if (!h) { by.set(r.id, r); continue; }
    if (t(r.modified) > t(h.modified) || (!Number.isFinite(t(h.modified)) && t(r.to) > t(h.to))) {
      const countries = [...new Set([...h.countries, ...r.countries])];
      by.set(r.id, {
        ...h, episodeId: r.episodeId ?? h.episodeId, level: r.level, score: r.score ?? h.score, episodeLevel: r.episodeLevel ?? h.episodeLevel,
        countries, countryNames: r.countries.some((c) => !h.countries.includes(c)) && r.countryNames.length ? r.countryNames : h.countryNames,
        to: r.to, modified: r.modified, current: r.current,
        severity: r.severity ?? h.severity, severityValue: r.severityValue ?? h.severityValue, severityUnit: r.severityUnit ?? h.severityUnit,
        exposure: r.exposure ?? h.exposure, ...(r.lon != null && r.lat != null ? { lon: r.lon, lat: r.lat } : {}),
        via: 'rss', retrievedAt: r.retrievedAt,
      });
    } else if (!h.exposure && r.exposure) by.set(r.id, { ...h, exposure: r.exposure });
  }
  return [...by.values()];
}

// ───────────────────────── Rules: what is shown where ─────────────────────────
/** Its latest date is no more than `days` before `now`. */
export const within = (e: HazardEvent, now: number, days: number) => t(e.to) >= now - days * DAY;
/** Going on now: GDACS marks it current, or it is a drought GDACS assessed in the last 30 days
 *  (GDACS re-assesses droughts every ten days or so but does not mark them current). */
export const isOngoing = (e: HazardEvent, now: number) => e.current || (e.type === 'DR' && within(e, now, RECENT_DAYS) && t(e.from) <= now);
/** Green forest-fire notices are many and minor (most of GDACS's feed): they are left out everywhere. */
export const isNoise = (e: HazardEvent) => e.type === 'WF' && e.level === 'Green';
/** On the list, the map and the alert check: Orange and Red alerts current or updated in the last 30
 *  days; Green alerts only while they are going on. */
export function keepForList(e: HazardEvent, now: number) {
  if (isNoise(e)) return false;
  if (e.level !== 'Green') return within(e, now, RECENT_DAYS) || isOngoing(e, now);
  return isOngoing(e, now);
}
export type HazardGroup = 'current' | 'recent' | 'green';
export const groupOf = (e: HazardEvent, now: number): HazardGroup => (e.level === 'Green' ? 'green' : isOngoing(e, now) ? 'current' : 'recent');
const GROUP_ORDER: Record<HazardGroup, number> = { current: 0, recent: 1, green: 2 };
/** Current Red and Orange first, then recent ones, then Green; within each, Red before Orange, then
 *  the latest update first. */
export function sortForList(list: HazardEvent[], now: number) {
  return [...list].sort((a, b) => GROUP_ORDER[groupOf(a, now)] - GROUP_ORDER[groupOf(b, now)] || LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || t(b.to) - t(a.to) || (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id));
}
/** Events that concerned a country in the last `days` days (or still going on), Red first, then newest. */
export function forCountry(events: HazardEvent[], iso3: string, now: number, days = COUNTRY_DAYS) {
  return events.filter((e) => !isNoise(e) && e.countries.includes(iso3) && (within(e, now, days) || isOngoing(e, now)) && t(e.from) <= now)
    .sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || t(b.to) - t(a.to) || a.id.localeCompare(b.id));
}

/** The country layer: the highest alert level of any event that concerned each country in the last
 *  `days` days (or is still going on), with the events behind it, strongest first. */
export function highestByCountry(events: HazardEvent[], now: number, days = RECENT_DAYS) {
  const top: Record<string, AlertLevel> = {}; const byIso: Record<string, HazardEvent[]> = {};
  for (const e of events) {
    if (isNoise(e) || !(within(e, now, days) || isOngoing(e, now)) || t(e.from) > now) continue;
    for (const iso of e.countries) {
      (byIso[iso] ||= []).push(e);
      if (!top[iso] || LEVEL_RANK[e.level] > LEVEL_RANK[top[iso]]) top[iso] = e.level;
    }
  }
  for (const iso of Object.keys(byIso)) byIso[iso].sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || t(b.to) - t(a.to));
  const values = Object.fromEntries(Object.entries(top).map(([iso, l]) => [iso, l.toLowerCase()])) as Record<string, 'red' | 'orange' | 'green'>;
  return { values, byIso };
}

// ───────────────────────── Words ─────────────────────────
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "3 Nov 2026" in UTC. */
export function fmtDay(iso: string, withYear = true) {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}`;
}
/** Droughts, floods and forest fires are dated by the day: GDACS's times for them (00:00 or 01:00)
 *  are not times anything happened. */
export const byDay = (e: HazardEvent) => e.type === 'DR' || e.type === 'FL' || e.type === 'WF';
/** "28 Nov 2026, 02:55 UTC" for an instant; "1 Nov – 3 Nov 2026" for a span; "25 Nov 2026" for one
 *  day of a hazard dated by the day; droughts say since when. */
export function dateText(e: HazardEvent, now: number) {
  const a = new Date(e.from), b = new Date(e.to);
  if (e.type === 'EQ' || (e.from === e.to && !byDay(e))) return `${fmtDay(e.from)}, ${String(a.getUTCHours()).padStart(2, '0')}:${String(a.getUTCMinutes()).padStart(2, '0')} UTC`;
  if (e.type === 'DR' && isOngoing(e, now)) return `since ${fmtDay(e.from)}, last assessed ${fmtDay(e.to)}`;
  if (e.from.slice(0, 10) === e.to.slice(0, 10)) return fmtDay(e.from);
  return a.getUTCFullYear() === b.getUTCFullYear() ? `${fmtDay(e.from, false)} – ${fmtDay(e.to)}` : `${fmtDay(e.from)} – ${fmtDay(e.to)}`;
}
/** "Tropical cyclone MURASU-26", "Earthquake M 7.0", "Drought: Europe-2026", "Eruption of Kanlaon". */
export function displayTitle(e: HazardEvent) {
  if (e.type === 'EQ') return e.severityValue != null && e.severityValue > 0 ? `Earthquake M ${e.severityValue.toFixed(1)}` : 'Earthquake';
  if (e.type === 'TC') return e.eventName ? `Tropical cyclone ${e.eventName}` : 'Tropical cyclone';
  if (e.type === 'VO') return e.eventName ? `Eruption of ${e.eventName}` : 'Volcanic eruption';
  if (e.type === 'DR') return e.eventName ? `Drought: ${e.eventName}` : 'Drought';
  return TYPE_LABEL[e.type].one;
}
/** "India", "Japan, China and 1 more", or the offshore region GDACS names. */
export function placeText(e: HazardEvent, max = 2) {
  const n = e.countryNames;
  if (!n.length) return e.countries.length ? e.countries.join(', ') : 'no country named';
  return n.length <= max ? n.join(', ') : `${n.slice(0, max).join(', ')} and ${n.length - max} more`;
}
/** 1,506,050 → "1.5 million"; 11,670,000 → "11.7 million"; 11,314 → "11 thousand"; 953 → "953". */
export function fmtPeople(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '')} million`;
  if (n >= 1e4) return `${Math.round(n / 1e3)} thousand`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')} thousand`;
  return String(n);
}
/** GDACS gives one figure for the whole event: with `countries` above one, the words say it is all
 *  of them together, so it is not read as one country's figure. */
export function exposureText(x?: Exposure, countries = 1) {
  if (!x) return undefined;
  return `${fmtPeople(x.people)} ${x.measure}${x.wider ? `; ${fmtPeople(x.wider.people)} ${x.wider.measure}` : ''}${countries > 1 ? ` (all ${countries} countries together)` : ''}`;
}
/** How the alert evolved, from GDACS's own fields: the event's level is the highest it has had, and
 *  `episodeLevel` the latest update's. Empty when there is nothing to add to the level itself (one
 *  assessment, or an earthquake, whose episode id is not a count of updates). */
export function evolutionText(e: HazardEvent) {
  const n = e.type !== 'EQ' && e.episodeId && e.episodeId > 1 ? e.episodeId : 0;
  const updates = n ? ` (${n} updates)` : '';
  if (e.episodeLevel && e.episodeLevel !== e.level) {
    const dir = LEVEL_RANK[e.episodeLevel] < LEVEL_RANK[e.level] ? 'down to' : 'up to';
    return `${e.level} at its peak, ${dir} ${e.episodeLevel} in the latest update${updates}`;
  }
  if (!n || !e.episodeLevel) return '';
  return e.level === 'Green' ? `Green at every update${updates}` : `${e.level} in the latest update, its highest so far${updates}`;
}
/** GDACS writes areas as "1683760 km2": grouped, with a proper unit. Its own text is kept on the
 *  event; this is for display. */
export const tidySeverity = (s: string) => s
  .replace(/\b(\d{4,})\s*km2\b/g, (_m, n) => `${Number(n).toLocaleString('en-US')} km²`)
  .replace(/\b(\d{4,})\s*ha\b/g, (_m, n) => `${Number(n).toLocaleString('en-US')} ha`);
/** The latest date; a bare date for hazards dated by the day, so it is not shown with a time it
 *  does not have. */
export const latestDate = (e: HazardEvent) => (byDay(e) ? e.to.slice(0, 10) : e.to);
/** The map dot's label: "Red · Tropical cyclone MURASU-26 · India". */
export const pointLabel = (e: HazardEvent) => `${e.level} · ${displayTitle(e)} · ${placeText(e)}`;

// ───────────────────────── Changes for the alert feed ─────────────────────────
export interface HazardChange { key: string; level: AlertLevel; upgrade: boolean; previous?: AlertLevel; event: HazardEvent; }
/** A change for every Orange or Red alert of the list window. The key holds the event and the highest
 *  level seen so far, so a new Orange or Red alert and an upgrade (Orange → Red, Green → Orange) are
 *  new changes, while a downgrade, or the same alert seen again, is not. `peaks` is the highest level
 *  seen per event before this run; the updated map is returned with the changes. */
export function alertChanges(events: HazardEvent[], peaks: Record<string, AlertLevel>, now: number): { changes: HazardChange[]; peaks: Record<string, AlertLevel> } {
  const next: Record<string, AlertLevel> = { ...peaks };
  const changes: HazardChange[] = [];
  for (const e of events) {
    const prev = peaks[e.id];
    const peak = prev && LEVEL_RANK[prev] > LEVEL_RANK[e.level] ? prev : e.level;
    next[e.id] = peak;
    if (peak === 'Green' || isNoise(e) || !keepForList(e, now)) continue;
    changes.push({ key: `hazard:${e.id}:${peak}`, level: peak, upgrade: !!prev && LEVEL_RANK[prev] < LEVEL_RANK[peak], previous: prev && prev !== peak ? prev : undefined, event: e });
  }
  return { changes, peaks: next };
}

// ───────────────────────── Copernicus EMS rapid mapping ─────────────────────────
export interface MappingActivation {
  code: string; name: string; category: string; categoryName: string;
  countries: string[]; countryNames: string[];
  activated: string; lastUpdate?: string; closed: boolean; phase?: string;
  lon?: number; lat?: number; url: string;
  /** The credit the service's citation guidelines ask for one activation:
   *  "Copernicus Emergency Management Service (© 2026 European Union), EMSR934". */
  citation: string;
}
/** Rapid-mapping activations from mapping.emergency.copernicus.eu/activations/api/activations/:
 *  EMSR codes, maps of the damage made in the days after a disaster. Risk-and-recovery activations
 *  (EMSN codes: preparedness studies and recovery assessments, months later) are not damage mapping
 *  of an emergency, so they are left out. */
export function parseActivations(json: any, resolve?: NameResolver): MappingActivation[] {
  const rows: any[] = Array.isArray(json?.results) ? json.results : Array.isArray(json) ? json : [];
  const out: MappingActivation[] = [];
  for (const r of rows) {
    const code = clean(r?.code).toUpperCase();
    if (!/^EMSR\d{2,5}$/.test(code)) continue;
    const activated = gdacsDate(clean(r.activationTime).replace(/\.\d+$/, '')) || gdacsDate(r.activationTime);
    if (!activated) continue;
    const names: string[] = (Array.isArray(r.countries) ? r.countries : []).map((c: any) => clean(c?.short_name)).filter(Boolean);
    const pt = /POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i.exec(clean(r.centroid));
    const lon = pt ? Number(pt[1]) : undefined, lat = pt ? Number(pt[2]) : undefined;
    out.push({
      code, name: clean(r.name).replace(/\.$/, '') || code, category: clean(r.category?.slug), categoryName: clean(r.category?.name),
      countries: [...new Set(names.map((n) => resolve?.(n)).filter((x): x is string => !!x && ISO3.test(x)))], countryNames: names,
      activated, lastUpdate: gdacsDate(clean(r.lastUpdate).replace(/\.\d+$/, '')), closed: r.closed === true, phase: clean(r.drmPhase) || undefined,
      ...(validPos(lon, lat) ? { lon, lat } : {}),
      url: `https://mapping.emergency.copernicus.eu/activations/${code}/`,
      citation: `Copernicus Emergency Management Service (© ${new Date(activated).getUTCFullYear()} European Union), ${code}`,
    });
  }
  return out.sort((a, b) => t(b.activated) - t(a.activated));
}
/** The service's category slugs as its API writes them (seen on 29 Nov 2026: earthquake, flood, fire,
 *  storm, volcan, mass, other) and the GDACS hazard each matches. Mass movements (landslides) and the
 *  rest have no GDACS counterpart. */
const CATEGORY_TYPE: Record<string, HazardType> = { flood: 'FL', fire: 'WF', wildfire: 'WF', storm: 'TC', earthquake: 'EQ', volcan: 'VO', volcano: 'VO', volcanic: 'VO', drought: 'DR' };
/** Satellite mapping that may belong to a GDACS event: the same kind of hazard, a country in common,
 *  activated from two days before the event started to fourteen days after its last update. A rule
 *  of thumb (Copernicus does not name GDACS events), so pages say "at the time", not "of this event". */
export function mappingFor(e: HazardEvent, acts: MappingActivation[]) {
  return acts.filter((a) => CATEGORY_TYPE[a.category] === e.type && a.countries.some((c) => e.countries.includes(c))
    && t(a.activated) >= t(e.from) - 2 * DAY && t(a.activated) <= t(e.to) + 14 * DAY);
}
