// Reserves and stocks:
//   • crude-oil stocks by country — JODI-Oil World Database (monthly, as reported by each government):
//     closing stocks, refinery intake and production → stocks in days of refinery runs;
//   • US Strategic Petroleum Reserve and commercial crude stocks — the EIA's Weekly Petroleum Status
//     Report (table 4, keyless), or the EIA API's 60-week history when EIA_API_KEY is set;
//   • grain stocks — USDA PSD: wheat, corn and rice ending stocks and stocks-to-use, by country;
//   • natural-gas storage in Europe — GIE AGSI+ (AGSI_API_KEY, free), % full; which countries report,
//     from AGSI+'s keyless listing of operators;
//   • foreign-exchange and gold reserves — World Bank (IMF IFS), in providers.ts;
//   • how each major country holds strategic oil reserves — hand-entered from official pages, with the
//     date they were written ("as of").
// It keeps itself current: the 'reserves' job asks JODI and USDA every 3 hours whether their files
// changed (a conditional request, with the Last-Modified date the last copy came with) and downloads
// only a new file; the 'us-oil-stocks' job does the same for the EIA's weekly table.
import { publishRun } from './live.js';
import { netFetch } from './net.js';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { cached, fetchJson, fetchConditional, requireRows, NOT_MODIFIED, type Conditional, type NotModified } from './cache.js';
import { kvGet, kvSet, recordChange, lateChange, type Change } from './changes.js';
import { needsKey, keySet } from './keys.js';
import crypto from 'node:crypto';
import { getEntity, membersByName } from './graph.js';
import { countryIso } from './sanctions.js';
import { USER_AGENT } from './config.js';
import { wbCountrySeries, RESERVE_INDICATORS } from './providers.js';
import { registerJob } from './schedule.js';
import { registerKey } from './keys.js';

// ───────────────────────── Zip files, read as a stream of lines ─────────────────────────
/** Lines of the first entry matching `match` in a zip archive (deflate or stored; no zip64). */
export async function zipLines(buf: Buffer, onLine: (line: string) => void, match = /\.csv$/i) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!match.test(name)) continue;
    if (method !== 0 && method !== 8) throw new Error(`unsupported zip compression (${method})`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    const stream = method === 0 ? Readable.from([data]) : Readable.from([data]).pipe(zlib.createInflateRaw());
    const dec = new StringDecoder('utf8'); let rest = '';
    for await (const chunk of stream) {
      const lines = (rest + dec.write(chunk as Buffer)).split('\n'); rest = lines.pop()!;
      for (const l of lines) onLine(l.endsWith('\r') ? l.slice(0, -1) : l);
    }
    rest += dec.end(); if (rest) onLine(rest);
    return name;
  }
  throw new Error('no matching file in the zip archive');
}
/** One CSV line (quoted fields allowed). */
export function csvCells(line: string) {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cell); cell = ''; } else cell += ch;
  }
  out.push(cell); return out;
}
/** A file asked for only if it changed since the copy held: with the copy's Last-Modified date (its
 *  ETag when it has none). A 304 is NOT_MODIFIED: nothing is downloaded. The answer's own validators go
 *  to `v.next` for the cache. JODI and USDA serve from IIS, whose ETags can differ between servers for
 *  the same file, so the date is preferred. */
export async function fetchBufferConditional(url: string, v: Conditional | undefined, timeoutMs = 120000): Promise<Buffer | NotModified> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (v?.lastModified) headers['If-Modified-Since'] = v.lastModified; else if (v?.etag) headers['If-None-Match'] = v.etag;
  const res = await netFetch(url, { headers, timeoutMs });
  if (v) v.next = { etag: res.headers.get('etag') || undefined, lastModified: res.headers.get('last-modified') || undefined };
  if (res.status === 304) return NOT_MODIFIED;
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return Buffer.from(await res.arrayBuffer());
}
/** How a background job reads: its age limit, and grace 0 (wait for the answer). */
export type ReadOpts = { maxAgeSec?: number; grace?: number };

// ───────────────────────── JODI-Oil: crude stocks, refinery intake, production ─────────────────────────
export interface OilRow { iso3: string; month: string; stocks?: number; refinery?: number; production?: number; days?: number; assessment?: string; }
/** JODI primary CSV (REF_AREA, TIME_PERIOD, ENERGY_PRODUCT, FLOW_BREAKDOWN, UNIT_MEASURE, OBS_VALUE, ASSESSMENT_CODE). */
export function jodiCollector(sinceMonth: string) {
  let idx: Record<string, number> | null = null;
  const acc = new Map<string, Map<string, OilRow & { product?: string }>>();
  return {
    line(l: string) {
      if (!idx) { const h = csvCells(l).map((c) => c.replace(/^﻿/, '').trim().toUpperCase()); idx = Object.fromEntries(h.map((c, i) => [c, i])); return; }
      if (!/CLOSTLV|REFINOBS|INDPROD/.test(l)) return; // most lines are other flows: skip without splitting
      const c = csvCells(l); const g = (k: string) => (c[idx![k]] ?? '').trim();
      const month = g('TIME_PERIOD'); if (month < sinceMonth) return;
      const product = g('ENERGY_PRODUCT'), flow = g('FLOW_BREAKDOWN'), unit = g('UNIT_MEASURE'), v = Number(g('OBS_VALUE'));
      if (!(product === 'CRUDEOIL' || product === 'TOTCRUDE') || !Number.isFinite(v) || g('OBS_VALUE') === '') return;
      if (!((flow === 'CLOSTLV' && unit === 'KBBL') || ((flow === 'REFINOBS' || flow === 'INDPROD') && unit === 'KBD'))) return;
      const iso3 = countryIso(g('REF_AREA'), true); if (!iso3) return;
      const byMonth = acc.get(iso3) || acc.set(iso3, new Map()).get(iso3)!;
      const row = byMonth.get(month) || byMonth.set(month, { iso3, month }).get(month)!;
      // Total crude (crude + NGL + other) is preferred when a country reports both.
      const better = !row.product || product === 'TOTCRUDE' || row.product === product;
      if (flow === 'CLOSTLV' && (row.stocks == null || better)) { row.stocks = v; row.assessment = g('ASSESSMENT_CODE'); }
      if (flow === 'REFINOBS' && (row.refinery == null || better)) row.refinery = v;
      if (flow === 'INDPROD' && (row.production == null || better)) row.production = v;
      if (product === 'TOTCRUDE') row.product = product; else row.product ||= product;
    },
    /** Latest month with reported stocks per country (and a year earlier, when reported). */
    result() {
      const out: Record<string, { latest: OilRow; yearAgo?: OilRow; history: { month: string; stocks: number }[] }> = {};
      for (const [iso3, byMonth] of acc) {
        const months = [...byMonth.values()].filter((r) => r.stocks != null && r.stocks > 0).sort((a, b) => a.month.localeCompare(b.month));
        const latest = months.at(-1); if (!latest) continue;
        const clean = ({ product: _p, ...r }: OilRow & { product?: string }): OilRow => ({ ...r, days: r.stocks != null && r.refinery ? Math.round(r.stocks / r.refinery) : undefined });
        const ya = `${Number(latest.month.slice(0, 4)) - 1}${latest.month.slice(4)}`;
        out[iso3] = { latest: clean(latest), yearAgo: byMonth.get(ya)?.stocks != null ? clean(byMonth.get(ya)!) : undefined, history: months.slice(-24).map((r) => ({ month: r.month, stocks: r.stocks! })) };
      }
      return out;
    },
  };
}
export const JODI_URL = 'https://www.jodidata.org/_resources/files/downloads/oil-data/world_primary_csv.zip';
/** Each file's own date (its Last-Modified), kept with the copy in use (kv reserves:file-dates): a
 *  release is dated by it, not by when the terminal read it. A 304 confirms the held copy's date. */
const FILE_DATES = 'reserves:file-dates';
function noteFileDate(file: 'jodi' | 'usda', lastModified: string | undefined) {
  const d = kvGet<Record<string, string>>(FILE_DATES, {});
  if (lastModified && Number.isFinite(Date.parse(lastModified))) d[file] = new Date(lastModified).toISOString(); else delete d[file];
  kvSet(FILE_DATES, d);
}
export const fileDate = (file: 'jodi' | 'usda') => kvGet<Record<string, string>>(FILE_DATES, {})[file];
/** A whole JODI file has crude stocks for about 50 countries; fewer than this is not the file (the last
 *  good copy stays). The checks lower it for their trimmed file. */
export const RESERVES_LIMITS = { jodiCountries: 10 };
async function jodiOil(opts: ReadOpts = {}) {
  return cached('reserves:jodi:v1', 7 * 86400, async (v?: Conditional) => {
    const buf = await fetchBufferConditional(JODI_URL, v, 180000);
    if (buf === NOT_MODIFIED) { noteFileDate('jodi', v?.lastModified); return NOT_MODIFIED; }
    const since = new Date(Date.now() - 30 * 31 * 86400_000).toISOString().slice(0, 7);
    const col = jodiCollector(since); await zipLines(buf, (l) => col.line(l));
    const out = col.result(); if (Object.keys(out).length < RESERVES_LIMITS.jodiCountries) throw new Error(`The JODI file had recent crude-oil stocks for ${Object.keys(out).length} countries: not the whole file, so it is not used`);
    noteFileDate('jodi', v?.next?.lastModified);
    return out;
  }, { maxAgeSec: opts.maxAgeSec, grace: opts.grace, conditional: true });
}

// ───────────────────────── USDA PSD: grain stocks ─────────────────────────
export const GRAINS: Record<string, { usda: string; label: string; commodity: string }> = {
  wheat: { usda: 'Wheat', label: 'Wheat', commodity: 'commodity:wheat' },
  corn: { usda: 'Corn', label: 'Corn (maize)', commodity: 'commodity:corn' },
  rice: { usda: 'Rice, Milled', label: 'Rice (milled)', commodity: 'commodity:rice' },
};
export interface GrainRow { place: string; year: string; stocks: number; use?: number; production?: number; ratio?: number; }
/** USDA PSD CSV (Commodity_Description, Country_Name, Market_Year, Attribute_Description, Value…), recent market years. */
export function psdCollector(minYear: number) {
  let idx: Record<string, number> | null = null;
  const acc = new Map<string, GrainRow & { grain: string }>();
  const want = new Map(Object.entries(GRAINS).map(([k, v]) => [v.usda, k]));
  return {
    line(l: string) {
      if (!idx) { idx = Object.fromEntries(csvCells(l).map((c, i) => [c.replace(/^﻿/, '').trim(), i])); return; }
      if (!/Ending Stocks|Domestic Consumption|Production/.test(l)) return;
      const c = csvCells(l); const g = (k: string) => (c[idx![k]] ?? '').trim();
      const grain = want.get(g('Commodity_Description')); if (!grain) return;
      const year = g('Market_Year'); if (Number(year) < minYear) return;
      const attr = g('Attribute_Description'); const v = Number(g('Value')); if (!Number.isFinite(v)) return;
      const name = g('Country_Name');
      const place = /^European Union/i.test(name) ? 'igo:eu' : (() => { const i = countryIso(name); return i ? `country:${i}` : ''; })();
      if (!place) return;
      const k = `${grain}|${place}|${year}`;
      const row = acc.get(k) || acc.set(k, { grain, place, year, stocks: 0 }).get(k)!;
      if (attr === 'Ending Stocks') row.stocks = v; else if (attr === 'Domestic Consumption') row.use = v; else if (attr === 'Production') row.production = v;
    },
    /** Per grain: the latest market year (USDA's current projection) and the one before, by place, plus world totals. */
    result() {
      const out: Record<string, { year: string; prevYear?: string; rows: GrainRow[]; prev: Record<string, number>; world: { stocks: number; use: number } }> = {};
      for (const grain of Object.keys(GRAINS)) {
        const all = [...acc.values()].filter((r) => r.grain === grain);
        const years = [...new Set(all.map((r) => r.year))].sort(); const year = years.at(-1); if (!year) continue;
        const rows = all.filter((r) => r.year === year && (r.stocks > 0 || (r.use || 0) > 0)).map(({ grain: _g, ...r }) => ({ ...r, ratio: r.use ? +(r.stocks / r.use * 100).toFixed(1) : undefined })).sort((a, b) => b.stocks - a.stocks);
        const prevYear = years.at(-2);
        out[grain] = { year, prevYear, rows, prev: Object.fromEntries(all.filter((r) => r.year === prevYear).map((r) => [r.place, r.stocks])),
          world: { stocks: rows.reduce((a, r) => a + r.stocks, 0), use: rows.reduce((a, r) => a + (r.use || 0), 0) } };
      }
      return out;
    },
  };
}
export const USDA_URL = 'https://apps.fas.usda.gov/psdonline/downloads/psd_grains_pulses_csv.zip';
async function usdaGrains(opts: ReadOpts = {}) {
  return cached('reserves:usda-psd:v1', 7 * 86400, async (v?: Conditional) => {
    const buf = await fetchBufferConditional(USDA_URL, v, 180000);
    if (buf === NOT_MODIFIED) { noteFileDate('usda', v?.lastModified); return NOT_MODIFIED; }
    const col = psdCollector(new Date().getUTCFullYear() - 2); await zipLines(buf, (l) => col.line(l));
    const out = col.result(); if (!out.wheat?.rows.length) throw new Error('USDA file had no recent grain stocks');
    noteFileDate('usda', v?.next?.lastModified);
    return out;
  }, { maxAgeSec: opts.maxAgeSec, grace: opts.grace, conditional: true });
}

// ───────────────────────── US: Strategic Petroleum Reserve (EIA weekly) ─────────────────────────
export function parseEiaStocks(json: any) {
  const rows = (json?.response?.data || []).map((r: any) => ({ period: String(r.period), series: String(r.series || ''), value: Number(r.value) })).filter((r: any) => Number.isFinite(r.value));
  const series = (id: string) => rows.filter((r: any) => r.series === id).sort((a: any, b: any) => a.period.localeCompare(b.period)).map((r: any) => ({ t: r.period, v: r.value }));
  return { spr: series('WCSSTUS1'), commercial: series('WCESTUS1') };
}
/** The EIA's Weekly Petroleum Status Report, table 4 (stocks of crude oil and products, million
 *  barrels): this week, last week and a year earlier, the weeks given in the heading ("11/20/26").
 *  Levels are returned in thousand barrels, as the EIA API gives them. */
export function parseWpsrTable4(csv: string) {
  const lines = csv.replace(/^﻿/, '').trim().split(/\r?\n/).map(csvCells);
  const head = lines[0] || [];
  const day = (s?: string) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec((s || '').trim()); if (!m) return undefined; return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; };
  const row = (name: RegExp) => lines.find((r) => name.test((r[0] || '').trim()));
  const num = (s?: string) => { const t = String(s ?? '').replace(/,/g, '').trim(); const v = Number(t); return t !== '' && Number.isFinite(v) ? v : undefined; };
  const kbbl = (s?: string) => { const v = num(s); return v == null ? undefined : Math.round(v * 1000); };
  const week = day(head[1]); const spr = row(/^SPR$/i), com = row(/^Commercial \(Excluding SPR\)$/i);
  if (!week || !spr || kbbl(spr[1]) == null) throw new Error('The EIA’s weekly table 4 has no SPR figure for its latest week');
  return { week, prevWeek: day(head[2]), yearAgoWeek: day(head[4]), spr: kbbl(spr[1])!, sprPrev: kbbl(spr[2]), sprYearAgo: kbbl(spr[4]), commercial: kbbl(com?.[1]), commercialPrev: kbbl(com?.[2]), commercialYearAgo: kbbl(com?.[4]) };
}
export const WPSR_URL = 'https://ir.eia.gov/wpsr/table4.csv';
const SPR_WEEKS_KV = 'reserves:spr:weeks';
/** The SPR level of each week the weekly table has given (week → thousand barrels, at most 60 weeks):
 *  the history the keyless table does not carry, built up as the weeks come. */
function noteSprWeeks(t: ReturnType<typeof parseWpsrTable4>) {
  const h = kvGet<Record<string, number>>(SPR_WEEKS_KV, {});
  h[t.week] = t.spr; if (t.prevWeek && t.sprPrev != null) h[t.prevWeek] = t.sprPrev;
  kvSet(SPR_WEEKS_KV, Object.fromEntries(Object.entries(h).sort((a, b) => a[0].localeCompare(b[0])).slice(-60)));
}
const sprWeeks = () => Object.entries(kvGet<Record<string, number>>(SPR_WEEKS_KV, {})).sort((a, b) => a[0].localeCompare(b[0])).map(([t, v]) => ({ t, v }));
/** The SPR and commercial crude stocks: from the EIA API (60 weeks of history) when EIA_API_KEY is set,
 *  else from the keyless weekly table, asked only for a new version (its Last-Modified date; the
 *  stable URL redirects to a signed copy, and the 304 comes back through the redirect). */
export async function usOilStocks(opts: ReadOpts = {}) {
  if (keySet('EIA_API_KEY')) {
    const key = String(process.env.EIA_API_KEY).trim();
    const r = await cached('reserves:eia-spr:v1', 12 * 3600, async () => parseEiaStocks(await fetchJson(`https://api.eia.gov/v2/petroleum/stoc/wstk/data/?api_key=${encodeURIComponent(key)}&frequency=weekly&data[0]=value&facets[series][]=WCSSTUS1&facets[series][]=WCESTUS1&sort[0][column]=period&sort[0][direction]=desc&length=200`, {}, 30000)), { maxAgeSec: opts.maxAgeSec, grace: opts.grace });
    const spr = r.data.spr; const last = spr.at(-1); if (!last) throw new Error('The EIA API gave no SPR figures');
    const ya = spr.filter((p: { t: string }) => p.t <= new Date(Date.parse(last.t) - 364 * 86400_000).toISOString().slice(0, 10)).at(-1);
    return { week: last.t, spr: last.v, sprPrev: spr.at(-2)?.v, sprYearAgo: ya?.v, commercial: r.data.commercial.at(-1)?.v, history: spr.slice(-60), via: 'EIA API', fetchedAt: r.fetchedAt, stale: r.stale };
  }
  const r = await cached('reserves:eia-wpsr:v1', 7 * 86400, async (v?: Conditional) => {
    const got = await fetchConditional(WPSR_URL, v, {}, 30000);
    if (got === NOT_MODIFIED) return NOT_MODIFIED;
    const t = parseWpsrTable4(got); noteSprWeeks(t); return t;
  }, { maxAgeSec: opts.maxAgeSec, grace: opts.grace, conditional: true });
  const t = r.data;
  return { week: t.week, spr: t.spr, sprPrev: t.sprPrev, sprYearAgo: t.sprYearAgo, commercial: t.commercial, history: sprWeeks(), via: 'EIA Weekly Petroleum Status Report (table 4)', fetchedAt: r.fetchedAt, stale: r.stale };
}
/** A week's SPR move this large (thousand barrels) is a change: a release or a refill, not drift. */
export const SPR_MOVE_KBBL = 5000;

// ───────────────────────── Europe: gas storage (GIE AGSI+) ─────────────────────────
/** AGSI+'s listing of storage operators (keyless, about 54 KB) → the countries that report storage
 *  (ISO2), each once. Read weekly: a country that starts or stops reporting follows. */
export function parseAgsiListing(json: any): string[] {
  const list = Array.isArray(json) ? json : [];
  return [...new Set(list.map((x: any) => String(x?.country || '').toUpperCase()).filter((c: string) => /^[A-Z]{2}$/.test(c)))].sort();
}
export async function agsiCountries(opts: ReadOpts = {}) {
  return cached('reserves:agsi-listing:v1', 7 * 86400, async () => requireRows(parseAgsiListing(await fetchJson('https://agsi.gie.eu/api/about?show=listing', {}, 30000)), 10, 'AGSI+ listing of storage operators'), { maxAgeSec: opts.maxAgeSec, grace: opts.grace });
}
/** The countries in the copy of the listing held (none before it was first read). */
async function agsiList() { try { return (await agsiCountries()).data; } catch { return [] as string[]; } }
export function parseAgsi(json: any) {
  // Without a valid key AGSI+ answers 200 with an error body ({"error":"access denied","message":"Invalid or missing API key"}).
  if (json?.error) throw new Error(`AGSI+ refused the request: ${json.message || json.error}. Check AGSI_API_KEY (free: agsi.gie.eu/account)`);
  const d = (json?.data || [])[0]; if (!d) return null;
  const n = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : undefined; };
  return { day: String(d.gasDayStart), full: n(d.full), twh: n(d.gasInStorage), capacity: n(d.workingGasVolume), trend: n(d.trend) };
}
async function gasStorage(iso2: string) {
  const key = (process.env.AGSI_API_KEY || '').trim(); if (!key || !(await agsiList()).includes(iso2)) return null;
  const r = await cached(`reserves:agsi:${iso2}:v1`, 6 * 3600, async () => parseAgsi(await fetchJson(`https://agsi.gie.eu/api?country=${iso2.toLowerCase()}&size=1`, { 'x-key': key }, 20000)));
  return r.data ? { ...r.data, fetchedAt: r.fetchedAt } : null;
}

// ───────────────────────── Strategic oil reserves: how each country holds them ─────────────────────────
const IEA_MEMBERS = ['AUS', 'AUT', 'BEL', 'CAN', 'CZE', 'DNK', 'EST', 'FIN', 'FRA', 'DEU', 'GRC', 'HUN', 'IRL', 'ITA', 'JPN', 'KOR', 'LTU', 'LUX', 'MEX', 'NLD', 'NZL', 'NOR', 'POL', 'PRT', 'SVK', 'ESP', 'SWE', 'CHE', 'TUR', 'GBR', 'USA'];
const EU = ['AUT', 'BEL', 'BGR', 'HRV', 'CYP', 'CZE', 'DNK', 'EST', 'FIN', 'FRA', 'DEU', 'GRC', 'HUN', 'IRL', 'ITA', 'LVA', 'LTU', 'LUX', 'MLT', 'NLD', 'POL', 'PRT', 'ROU', 'SVK', 'SVN', 'ESP', 'SWE'];
/** When the texts below were written from the linked official pages (shown as "as of" on the card). */
export const PROGRAMMES_AS_OF = '2026-11-05';
const PROGRAMMES: Record<string, { text: string; url: string }> = {
  USA: { text: 'The Strategic Petroleum Reserve, owned by the federal government, stores crude oil in salt caverns at four sites in Texas and Louisiana (Bryan Mound, Big Hill, West Hackberry, Bayou Choctaw), with a design capacity of about 714 million barrels.', url: 'https://www.energy.gov/ceser/strategic-petroleum-reserve' },
  JPN: { text: 'Government stocks managed by JOGMEC at national stockpiling bases, plus stocks oil companies must hold under the Oil Stockpiling Act; the government publishes the combined days of supply each month.', url: 'https://www.jogmec.go.jp/english/stockpiling/' },
  IND: { text: 'Indian Strategic Petroleum Reserves Ltd holds crude in underground rock caverns at Visakhapatnam, Mangaluru and Padur, with a capacity of 5.33 million tonnes.', url: 'https://www.isprlindia.com/' },
  CHN: { text: 'China holds government strategic reserves and requires commercial stocks, but does not regularly publish the volumes (it also does not report crude stocks to JODI).', url: 'https://www.jodidata.org/oil/' },
  KOR: { text: 'Government stocks are held by the Korea National Oil Corporation (KNOC) at its stockpiling bases, alongside mandatory private stocks.', url: 'https://www.iea.org/countries/korea' },
  DEU: { text: 'Emergency stocks are held by the Erdölbevorratungsverband (EBV), a public-law stockholding agency, to meet Germany’s EU and IEA obligations.', url: 'https://www.ebv-oil.org/' },
  FRA: { text: 'Strategic stocks are held largely by SAGESS on behalf of oil companies, under the supervision of CPSSP, to meet France’s EU and IEA obligations.', url: 'https://www.iea.org/countries/france' },
  GBR: { text: 'The UK holds no government-owned stocks: companies that supply oil products are obliged to hold stocks to meet the IEA obligation.', url: 'https://www.iea.org/countries/united-kingdom' },
};
export function oilProgramme(iso3: string) {
  const notes: { text: string; url: string; asOf?: string }[] = [];
  if (PROGRAMMES[iso3]) notes.push({ ...PROGRAMMES[iso3], asOf: PROGRAMMES_AS_OF });
  if (membersByName('European Union', EU).includes(iso3)) notes.push({ text: 'As an EU member it must keep emergency stocks of at least 90 days of net imports or 61 days of inland consumption, whichever is larger (Directive 2009/119/EC).', url: 'https://eur-lex.europa.eu/eli/dir/2009/119/oj' });
  if (membersByName('International Energy Agency', IEA_MEMBERS).includes(iso3)) notes.push({ text: 'As an IEA member it must hold oil stocks equal to at least 90 days of net imports while it is a net importer, and join collective releases in a supply emergency.', url: 'https://www.iea.org/about/oil-security-and-emergency-response' });
  return notes;
}

// ───────────────────────── State, readers ─────────────────────────
let oil: { data: Awaited<ReturnType<typeof jodiOil>>['data']; fetchedAt: string; stale: boolean } | null = null; let oilError: string | undefined;
let grains: { data: Awaited<ReturnType<typeof usdaGrains>>['data']; fetchedAt: string; stale: boolean } | null = null; let grainError: string | undefined;
/** Both files, each asked only for a new version (a conditional request); `opts` is the job's. */
export async function refreshReserves(opts: ReadOpts = {}) {
  const [o, g] = await Promise.allSettled([jodiOil(opts), usdaGrains(opts)]);
  if (o.status === 'fulfilled') { oil = o.value; oilError = undefined; } else oilError = String((o.reason as any)?.message || o.reason);
  if (g.status === 'fulfilled') { grains = g.value; grainError = undefined; } else grainError = String((g.reason as any)?.message || g.reason);
  return reservesStatus();
}
export function reservesStatus() {
  return { oil: oil ? { countries: Object.keys(oil.data).length, fetchedAt: oil.fetchedAt, stale: oil.stale } : null, oilError, grains: grains ? { years: Object.fromEntries(Object.entries(grains.data).map(([k, v]) => [k, v.year])), fetchedAt: grains.fetchedAt } : null, grainError };
}
/** Everything a country (or the EU) profile shows. */
export async function reservesFor(placeId: string) {
  const e = getEntity(placeId); if (!e) return null;
  const iso3 = e.type === 'country' ? e.iso3 : undefined;
  const iso2 = e.iso2?.toUpperCase();
  const gasCountries = await agsiList();
  const [us, gas, fx] = await Promise.allSettled([iso3 === 'USA' ? usOilStocks() : Promise.resolve(null), iso2 ? gasStorage(iso2) : Promise.resolve(null),
    iso3 || placeId === 'igo:eu' ? wbCountrySeries(iso3 || 'EUU', RESERVE_INDICATORS) : Promise.resolve(null)]);
  const grainRows = Object.fromEntries(Object.entries(grains?.data || {}).map(([k, v]) => {
    const row = v.rows.find((r) => r.place === placeId); if (!row) return [k, null];
    return [k, { ...row, label: GRAINS[k].label, prevYear: v.prevYear, prevStocks: v.prev[placeId], worldShare: v.world.stocks ? +(row.stocks / v.world.stocks * 100).toFixed(1) : undefined, rank: v.rows.indexOf(row) + 1 }];
  }).filter(([, v]) => v));
  const reportsGas = !!iso2 && gasCountries.includes(iso2);
  return {
    oil: iso3 && oil?.data[iso3] ? { ...oil.data[iso3], fetchedAt: oil.fetchedAt, stale: oil.stale } : null, oilError: !oil ? oilError || 'JODI oil data is still loading' : undefined,
    us: us.status === 'fulfilled' ? us.value : null, usError: us.status === 'rejected' ? String((us.reason as any)?.message || us.reason) : undefined,
    gas: gas.status === 'fulfilled' ? gas.value : null, gasKey: keySet('AGSI_API_KEY'),
    // A country AGSI+ covers: what is missing and why, where the figures would be.
    gasNeedsKey: reportsGas && !keySet('AGSI_API_KEY') ? needsKey('AGSI_API_KEY') : undefined,
    gasError: reportsGas && gas.status === 'rejected' ? String((gas.reason as any)?.message || gas.reason) : undefined,
    grains: grainRows, grainsAt: grains?.fetchedAt, grainsStale: grains?.stale, grainError: !grains ? grainError || 'USDA grain data is still loading' : undefined,
    programme: iso3 ? oilProgramme(iso3) : [],
    fx: fx.status === 'fulfilled' && fx.value ? { indicators: fx.value.data.filter((i) => i.latest), fetchedAt: fx.value.fetchedAt } : null, fxError: fx.status === 'rejected' ? String((fx.reason as any)?.message || fx.reason) : undefined,
  };
}
/** Commodity profiles: who holds the largest stocks. */
export function stocksForCommodity(commodityId: string) {
  if (commodityId === 'commodity:crude-oil' && oil) {
    const rows = Object.entries(oil.data).map(([iso3, v]) => ({ id: `country:${iso3}`, name: getEntity(`country:${iso3}`)?.name || iso3, flag: getEntity(`country:${iso3}`)?.flag, value: v.latest.stocks!, days: v.latest.days, period: v.latest.month })).sort((a, b) => b.value - a.value).slice(0, 15);
    return { kind: 'oil', unit: 'thousand barrels', rows, fetchedAt: oil.fetchedAt, sourceId: 'jodi-oil', note: 'Crude-oil stocks as reported to JODI by each government (latest month each). China and some other large holders do not report stocks.' };
  }
  const grain = Object.entries(GRAINS).find(([, g]) => g.commodity === commodityId)?.[0];
  if (grain && grains?.data[grain]) {
    const v = grains.data[grain];
    return { kind: 'grain', unit: 'thousand tonnes', year: v.year, world: v.world, rows: v.rows.slice(0, 15).map((r) => ({ id: r.place, name: getEntity(r.place)?.name || r.place, flag: getEntity(r.place)?.flag, value: r.stocks, ratio: r.ratio, share: v.world.stocks ? +(r.stocks / v.world.stocks * 100).toFixed(1) : undefined })),
      fetchedAt: grains.fetchedAt, sourceId: 'usda-psd', note: `Ending stocks for the ${v.year} marketing year — USDA’s current projection, revised each month with the WASDE report.` };
  }
  return null;
}
/** Map layers. */
export function reservesLayer(which: string) {
  const values: Record<string, { value: number; period: string }> = {}; const detail: Record<string, string> = {};
  if (which === 'oil-days' || which === 'oil-stocks') {
    if (!oil) return { values, detail, error: oilError || 'JODI oil data is still loading' };
    for (const [iso3, v] of Object.entries(oil.data)) {
      const l = v.latest;
      if (which === 'oil-days' && l.days == null) continue;
      values[iso3] = { value: which === 'oil-days' ? l.days! : l.stocks! / 1000, period: l.month };
      detail[iso3] = `${(l.stocks! / 1000).toFixed(1)} million barrels of crude in ${l.month}${l.days != null ? ` — ${l.days} days of refinery intake (${Math.round(l.refinery!)} kb/d)` : ''}${v.yearAgo?.stocks ? `; ${(v.yearAgo.stocks / 1000).toFixed(1)} m a year earlier` : ''}`;
    }
    return { values, detail, fetchedAt: oil.fetchedAt, stale: oil.stale };
  }
  const grain = which.replace(/^grain-/, '');
  if (GRAINS[grain]) {
    const v = grains?.data[grain]; if (!v) return { values, detail, error: grainError || 'USDA grain data is still loading' };
    for (const r of v.rows) {
      if (!r.place.startsWith('country:') || r.ratio == null) continue;
      values[r.place.slice(8)] = { value: r.ratio, period: `${v.year} (proj.)` };
      detail[r.place.slice(8)] = `${Math.round(r.stocks).toLocaleString('en-US')} thousand tonnes ending stocks = ${r.ratio}% of a year’s use${r.production ? `; production ${Math.round(r.production).toLocaleString('en-US')} kt` : ''}`;
    }
    return { values, detail, fetchedAt: grains!.fetchedAt, stale: grains!.stale, year: v.year };
  }
  return { values, detail, error: 'Unknown layer' };
}

/** Map: European gas storage, % full (needs AGSI_API_KEY). */
export async function gasLayer() {
  if (!keySet('AGSI_API_KEY')) return { values: {}, detail: {}, error: 'Gas storage needs a free AGSI+ API key: register at agsi.gie.eu and set AGSI_API_KEY.' };
  const values: Record<string, { value: number; period: string }> = {}; const detail: Record<string, string> = {}; let fetchedAt: string | undefined;
  const list = await agsiList(); const errors: string[] = [];
  if (!list.length) return { values, detail, error: 'Gas storage unavailable: AGSI+’s list of the countries that report could not be read yet.' };
  for (const iso2 of list) {
    try {
      const g = await gasStorage(iso2); const iso3 = countryIso(iso2, true); if (!g?.full || !iso3) continue;
      values[iso3] = { value: g.full, period: g.day }; fetchedAt ||= g.fetchedAt;
      detail[iso3] = `${g.full.toFixed(1)}% full on ${g.day}: ${g.twh?.toFixed(1)} of ${g.capacity?.toFixed(1)} TWh${g.trend != null ? ` (${g.trend > 0 ? '+' : ''}${g.trend.toFixed(2)} pts a day)` : ''}`;
    } catch (e: any) { errors.push(String(e?.message || e)); /* a country that fails is left off the map */ }
  }
  // Nothing read (AGSI+ answers a wrong key with HTTP 200 and "Invalid or missing API key" for every
  // country): the layer says why where the map would show it, instead of an empty map.
  if (!Object.keys(values).length && errors.length) return { values, detail, error: /^AGSI\+ refused/.test(errors[0]) ? errors[0] : `Gas storage unavailable: ${errors[0]}` };
  return { values, detail, fetchedAt };
}

// ───────────────────────── New releases, as changes ─────────────────────────
const monthWords = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** A release found by a round that ran later than its interval after the last fresh one (the terminal
 *  was off or the source failed): said so, one point less important (rule 5). `lateSince`: that fresh run. */
const recordRelease = (c: Change, lateSince?: number) => (recordChange(lateSince != null ? lateChange(c, lateSince) : c) ? 1 : 0);
/** The time of the last fresh run when this round missed at least one whole interval (`everyMs`) beyond the
 *  regular one (the terminal was off, or the source failed for that long), else undefined. A round that
 *  starts seconds or minutes after it was due (timer slack, the scheduler's queue) is on time: ctx.gapMs
 *  is almost never exactly 0, so "any gap" would mark every release as found late. */
export const lateSinceOf = (ctx: { gapMs?: number; lastSuccessAt?: number }, everyMs: number) => (ctx.lastSuccessAt != null && (ctx.gapMs ?? 0) >= everyMs ? ctx.lastSuccessAt : undefined);
/** Both reserves jobs ask every 3 hours whether their files changed. */
const EVERY_3H = 3 * 3600_000;
/** When a release came out: its file's own date, else (a file that carries none) when it was read, said. */
const publishedAt = (fileAt: string | undefined, fetchedAt: string) => (fileAt
  ? { at: fileAt, words: `Published ${fileAt.slice(0, 16).replace('T', ' ')} UTC (the file’s own date); read ${fetchedAt.slice(0, 10)}.` }
  : { at: fetchedAt, words: `The file carries no date: dated by when it was read, ${fetchedAt.slice(0, 16).replace('T', ' ')} UTC.` });
/** A new month in the JODI file is one change, naming the largest reporters' moves from the month
 *  before; the first file ever read is the starting point. Dated by the file's own date (`fileAt`). */
export function noteJodiRelease(data: NonNullable<typeof oil>['data'], fetchedAt: string, lateSince?: number, fileAt = fileDate('jodi')) {
  const months = Object.values(data).map((v) => v.latest.month).sort();
  const newest = months.at(-1); if (!newest) return 0;
  const prev = kvGet<string | null>('reserves:jodi:month', null);
  kvSet('reserves:jodi:month', prev && prev > newest ? prev : newest);
  if (!prev || newest <= prev) return 0;
  const reporters = Object.entries(data).filter(([, v]) => v.latest.month === newest);
  const big = reporters.sort((a, b) => (b[1].latest.stocks || 0) - (a[1].latest.stocks || 0)).slice(0, 8).map(([iso3, v]) => {
    const before = v.history.at(-2); const pct = before?.stocks ? ((v.latest.stocks! / before.stocks) - 1) * 100 : undefined;
    return `${getEntity(`country:${iso3}`)?.name || iso3} ${(v.latest.stocks! / 1000).toFixed(1)} m barrels${pct != null ? ` (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}% on the month)` : ''}`;
  });
  const when = publishedAt(fileAt, fetchedAt);
  return recordRelease({ key: `jodi:${newest}`, kind: 'econ', entityIds: reporters.map(([iso3]) => `country:${iso3}`).slice(0, 40), title: `JODI: crude-oil stocks for ${monthWords(newest)} published (${reporters.length} countries so far)`,
    detail: `Closing crude stocks as each government reported them to the Joint Organisations Data Initiative: ${big.join('; ')}. ${when.words} Importance 3: monthly statistics.`,
    url: 'https://www.jodidata.org/oil/', sourceId: 'jodi-oil', quality: 'official', importance: 3, at: when.at }, lateSince);
}
/** A new USDA file (a new WASDE month) is one change, with the world ending stocks before and after,
 *  dated by the file's own date (`fileAt`). */
export function noteUsdaRelease(data: NonNullable<typeof grains>['data'], fetchedAt: string, lateSince?: number, fileAt = fileDate('usda')) {
  const world = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { year: v.year, stocks: v.world.stocks }]));
  const sig = crypto.createHash('sha1').update(JSON.stringify(world)).digest('hex').slice(0, 12);
  const prev = kvGet<{ sig: string; world: typeof world } | null>('reserves:usda:world', null);
  kvSet('reserves:usda:world', { sig, world });
  if (!prev || prev.sig === sig) return 0;
  const parts = Object.entries(world).map(([k, w]) => {
    const b = prev.world[k]; const same = b && b.year === w.year;
    return `${GRAINS[k]?.label || k} ${w.year}: ${(w.stocks / 1000).toFixed(1)} m t${same && b.stocks ? ` (${w.stocks >= b.stocks ? '+' : '−'}${Math.abs((w.stocks / b.stocks - 1) * 100).toFixed(1)}%)` : b ? ` (was ${b.year})` : ''}`;
  });
  const when = publishedAt(fileAt, fetchedAt);
  return recordRelease({ key: `usda-psd:${sig}`, kind: 'econ', entityIds: Object.values(GRAINS).map((g) => g.commodity), title: 'USDA revised its world grain stock projections',
    detail: `World ending stocks as now projected by the USDA’s Production, Supply and Distribution database (revised with each WASDE report): ${parts.join('; ')}. ${when.words} Importance 4: the monthly world supply estimate.`,
    url: 'https://apps.fas.usda.gov/psdonline/app/index.html', sourceId: 'usda-psd', quality: 'official', importance: 4, at: when.at }, lateSince);
}
let reservesSig: string | null = null;

registerKey({ env: 'AGSI_API_KEY', label: 'GIE AGSI+ API key', required: true, unlocks: 'European gas storage: how full each country’s storage is, day by day (map layer and profiles).', signup: 'https://agsi.gie.eu/account' });
registerKey({ env: 'EIA_API_KEY', label: 'US Energy Information Administration API key', required: false, unlocks: 'A 60-week history of the Strategic Petroleum Reserve from the EIA API (without it the weekly levels come from the EIA’s keyless Weekly Petroleum Status Report, and the history builds up week by week).', signup: 'https://www.eia.gov/opendata/register.php' });
export function startReserves() {
  // JODI and USDA publish monthly (USDA with each WASDE report, JODI around the 20th): asked every 3
  // hours whether the file changed, so a release is found within 3 hours, and only then downloaded.
  registerJob({
    id: 'reserves', label: 'Oil and grain stocks (JODI, USDA)', group: 'markets', everyMs: EVERY_3H, firstDelayMs: 45000, sourceIds: ['jodi-oil', 'usda-psd', 'gie-agsi'],
    rhythm: 'monthly releases (USDA with each WASDE report); asked every 3 hours whether the files changed', expectNewestDays: 120,
    run: async (ctx) => {
      const opts = { maxAgeSec: ctx.maxAgeSec, grace: 0 };
      const [, listing] = await Promise.allSettled([refreshReserves(opts), agsiCountries({ maxAgeSec: 7 * 86400 - 600, grace: 0 })]);
      if (!oil && !grains) throw new Error(`JODI: ${oilError || 'not read'}; USDA: ${grainError || 'not read'}`.slice(0, 300));
      let recorded = 0;
      const lateSince = lateSinceOf(ctx, EVERY_3H);
      if (oil && !oil.stale) recorded += noteJodiRelease(oil.data, oil.fetchedAt, lateSince);
      if (grains && !grains.stale) recorded += noteUsdaRelease(grains.data, grains.fetchedAt, lateSince);
      // Open pages are told only when the figures changed, not after every check.
      const sig = crypto.createHash('sha1').update(JSON.stringify([oil && [Object.keys(oil.data).length, Object.values(oil.data).map((v) => [v.latest.month, v.latest.stocks])], grains && Object.values(grains.data).map((v) => [v.year, v.world])])).digest('hex');
      const changed = reservesSig !== null && sig !== reservesSig; reservesSig = sig;
      publishRun('reserves', changed);
      const fetched = [oil?.fetchedAt, grains?.fetchedAt].filter(Boolean).sort() as string[];
      const months = oil ? Object.values(oil.data).map((v) => v.latest.month).sort() : [];
      const listed = listing.status === 'fulfilled' ? listing.value : undefined;
      return { detail: `${oil ? `JODI oil: ${Object.keys(oil.data).length} countries, newest month ${months.at(-1)}${oil.stale ? ' (older copy)' : ''}` : `JODI oil not read (${(oilError || '').slice(0, 80)})`} · ${grains ? `USDA grains: ${Object.values(grains.data).map((v) => v.year).sort().at(-1)} marketing year${grains.stale ? ' (older copy)' : ''}` : `USDA grains not read (${(grainError || '').slice(0, 80)})`} · AGSI+ listing: ${listed ? `${listed.data.length} countries report gas storage` : 'not read'}${recorded ? ` · ${recorded} release${recorded === 1 ? '' : 's'} recorded` : ''}`,
        fresh: !!oil && !!grains && !oil.stale && !grains.stale && !oilError && !grainError && !!listed && !listed.stale, fetchedAt: fetched[0], newest: months.at(-1), recorded, changed: changed || recorded > 0 };
    },
  });
  // The EIA's weekly table: Wednesdays at 10:30 Eastern (a day later in holiday weeks), asked every 3
  // hours with its Last-Modified date and downloaded only when it changed.
  registerJob({
    id: 'us-oil-stocks', label: 'US Strategic Petroleum Reserve and commercial crude stocks (EIA, weekly)', group: 'markets', everyMs: EVERY_3H, firstDelayMs: 40000, sourceIds: ['eia-spr'],
    rhythm: 'weekly, usually Wednesday (a day later in holiday weeks)', expectNewestDays: 14,
    run: async (ctx) => {
      const u = await usOilStocks({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
      let recorded = 0;
      const lastWeek = kvGet<string | null>('reserves:spr:announced', null);
      if (!u.stale && lastWeek !== u.week) {
        kvSet('reserves:spr:announced', u.week);
        const move = u.sprPrev != null ? u.spr - u.sprPrev : undefined;
        if (lastWeek && move != null && Math.abs(move) >= SPR_MOVE_KBBL && recordRelease({ key: `spr:${u.week}`, kind: 'econ', entityIds: ['country:USA', 'commodity:crude-oil'],
          title: `US Strategic Petroleum Reserve ${move > 0 ? 'up' : 'down'} ${(Math.abs(move) / 1000).toFixed(1)} million barrels in the week to ${u.week}`,
          detail: `${(u.spr / 1000).toFixed(1)} million barrels on ${u.week}, from ${(u.sprPrev! / 1000).toFixed(1)} the week before (${u.via}). Importance 4: a weekly move of ${SPR_MOVE_KBBL / 1000} million barrels or more is a release or a refill, not drift.`,
          url: 'https://www.eia.gov/petroleum/supply/weekly/', sourceId: 'eia-spr', quality: 'official', importance: 4, at: `${u.week}T00:00:00Z` }, lateSinceOf(ctx, EVERY_3H))) recorded++;
      }
      return { detail: `SPR ${(u.spr / 1000).toFixed(1)} million barrels in the week to ${u.week}${u.commercial ? `; commercial crude ${(u.commercial / 1000).toFixed(1)} million` : ''} (${u.via})${u.stale ? '; an older copy is in use' : ''}`, fresh: !u.stale, fetchedAt: u.fetchedAt, newest: u.week, recorded, changed: recorded > 0 };
    },
  });
}
export const _test = { setOil: (d: any) => { oil = d ? { data: d, fetchedAt: new Date().toISOString(), stale: false } : null; }, setGrains: (d: any) => { grains = d ? { data: d, fetchedAt: new Date().toISOString(), stale: false } : null; }, resetSig: () => { reservesSig = null; } };
