// External data adapters. Each returns provenance (source id, period, retrieval time)
// alongside the values so the UI can always say where a number came from.
import { cached, fetchJson, fetchText, fetchConditional, heldCopy, requireRows, whatItSaid, whatCameInstead, oneLine, NOT_MODIFIED, type Cached, type CacheOpts, type Conditional, type NotModified } from './cache.js';
import { kvGet, kvSet, recordChange, lateChange } from './changes.js';
import type { Indicator, Quote, SeriesPoint } from '../shared/types.js';
import { USER_AGENT } from './config.js';

// ───────────────────────── World Bank WDI ─────────────────────────
export const WB_INDICATORS: Record<string, { label: string; unit: string; short: string }> = {
  'SP.POP.TOTL': { label: 'Population', unit: 'people', short: 'Population' },
  'NY.GDP.MKTP.CD': { label: 'GDP (nominal, current US$)', unit: 'USD', short: 'GDP' },
  'NY.GDP.MKTP.PP.CD': { label: 'GDP, PPP (current international $)', unit: 'intl $', short: 'GDP (PPP)' },
  'NY.GDP.PCAP.CD': { label: 'GDP per capita (current US$)', unit: 'USD', short: 'GDP / capita' },
  'NY.GDP.PCAP.PP.CD': { label: 'GDP per capita, PPP (current intl $)', unit: 'intl $', short: 'GDP / capita (PPP)' },
  'NY.GDP.MKTP.KD.ZG': { label: 'Real GDP growth (annual %)', unit: '%', short: 'Real growth' },
  'FP.CPI.TOTL.ZG': { label: 'Inflation, consumer prices (annual %)', unit: '%', short: 'Inflation' },
  'SL.UEM.TOTL.ZS': { label: 'Unemployment (% of labor force, ILO modeled)', unit: '%', short: 'Unemployment' },
  'GC.DOD.TOTL.GD.ZS': { label: 'Central government debt (% of GDP)', unit: '% of GDP', short: 'Central govt debt' },
  'GC.NLD.TOTL.GD.ZS': { label: 'Central government net lending (+) / borrowing (–) (% of GDP)', unit: '% of GDP', short: 'Central govt balance' },
  'BN.CAB.XOKA.GD.ZS': { label: 'Current account balance (% of GDP)', unit: '% of GDP', short: 'Current account' },
  'NE.EXP.GNFS.CD': { label: 'Exports of goods & services (current US$)', unit: 'USD', short: 'Exports' },
  'NE.IMP.GNFS.CD': { label: 'Imports of goods & services (current US$)', unit: 'USD', short: 'Imports' },
  'NE.EXP.GNFS.ZS': { label: 'Exports of goods & services (% of GDP)', unit: '% of GDP', short: 'Exports / GDP' },
  'BX.KLT.DINV.WD.GD.ZS': { label: 'Foreign direct investment, net inflows (% of GDP)', unit: '% of GDP', short: 'FDI inflows' },
  'TX.VAL.FUEL.ZS.UN': { label: 'Fuel exports (% of merchandise exports)', unit: '%', short: 'Fuel exports share' },
  'CM.MKT.LCAP.GD.ZS': { label: 'Market cap. of listed domestic companies (% of GDP)', unit: '% of GDP', short: 'Stock mkt cap / GDP' },
  'FR.INR.LEND': { label: 'Lending interest rate (%)', unit: '%', short: 'Lending rate' },
  'PA.NUS.FCRF': { label: 'Official exchange rate (LCU per US$, period avg.)', unit: 'LCU per USD', short: 'FX rate' },
  'ST.INT.ARVL': { label: 'International tourism, number of arrivals', unit: 'arrivals', short: 'Tourist arrivals' },
  'ST.INT.RCPT.CD': { label: 'International tourism receipts (current US$)', unit: 'USD', short: 'Tourism receipts' },
  // Tariffs each country applies (TRAINS via WITS, compiled by the World Bank)
  'TM.TAX.MRCH.WM.AR.ZS': { label: 'Tariff rate, applied, weighted mean, all products (%)', unit: '%', short: 'Applied tariff (trade-weighted)' },
  'TM.TAX.MRCH.SM.AR.ZS': { label: 'Tariff rate, applied, simple mean, all products (%)', unit: '%', short: 'Applied tariff (simple mean)' },
  'TM.TAX.MRCH.WM.FN.ZS': { label: 'Tariff rate, most favoured nation, weighted mean, all products (%)', unit: '%', short: 'MFN tariff (trade-weighted)' },
  // Reserves (IMF International Financial Statistics, via the World Bank)
  'FI.RES.TOTL.CD': { label: 'Total reserves, including gold (current US$)', unit: 'USD', short: 'Reserves incl. gold' },
  'FI.RES.XGLD.CD': { label: 'Total reserves, excluding gold (current US$)', unit: 'USD', short: 'Reserves excl. gold' },
  'FI.RES.TOTL.MO': { label: 'Total reserves in months of imports', unit: 'months', short: 'Reserves (months of imports)' },
  // Central-government budgets (IMF Government Finance Statistics, via the World Bank)
  'GC.REV.XGRT.GD.ZS': { label: 'Central government revenue, excluding grants (% of GDP)', unit: '% of GDP', short: 'Revenue' },
  'GC.TAX.TOTL.GD.ZS': { label: 'Tax revenue (% of GDP)', unit: '% of GDP', short: 'Tax revenue' },
  'GC.XPN.TOTL.GD.ZS': { label: 'Central government expense (% of GDP)', unit: '% of GDP', short: 'Expense' },
  'GC.XPN.INTP.RV.ZS': { label: 'Interest payments (% of revenue)', unit: '% of revenue', short: 'Interest / revenue' },
  'MS.MIL.XPND.GD.ZS': { label: 'Military expenditure (% of GDP, SIPRI)', unit: '% of GDP', short: 'Military spending' },
  'SE.XPD.TOTL.GD.ZS': { label: 'Government expenditure on education (% of GDP)', unit: '% of GDP', short: 'Education spending' },
  'SH.XPD.GHED.GD.ZS': { label: 'Government health expenditure (% of GDP)', unit: '% of GDP', short: 'Health spending' },
};
export const TARIFF_INDICATORS = ['TM.TAX.MRCH.WM.AR.ZS', 'TM.TAX.MRCH.SM.AR.ZS', 'TM.TAX.MRCH.WM.FN.ZS'];
export const RESERVE_INDICATORS = ['FI.RES.TOTL.CD', 'FI.RES.XGLD.CD', 'FI.RES.TOTL.MO'];
export const BUDGET_INDICATORS = ['GC.REV.XGRT.GD.ZS', 'GC.TAX.TOTL.GD.ZS', 'GC.XPN.TOTL.GD.ZS', 'GC.XPN.INTP.RV.ZS', 'MS.MIL.XPND.GD.ZS', 'SE.XPD.TOTL.GD.ZS', 'SH.XPD.GHED.GD.ZS'];

export const PROFILE_INDICATORS = [
  'SP.POP.TOTL', 'NY.GDP.MKTP.CD', 'NY.GDP.MKTP.PP.CD', 'NY.GDP.PCAP.CD', 'NY.GDP.MKTP.KD.ZG', 'FP.CPI.TOTL.ZG',
  'SL.UEM.TOTL.ZS', 'GC.DOD.TOTL.GD.ZS', 'GC.NLD.TOTL.GD.ZS', 'BN.CAB.XOKA.GD.ZS', 'NE.EXP.GNFS.CD', 'NE.IMP.GNFS.CD',
  'BX.KLT.DINV.WD.GD.ZS', 'TX.VAL.FUEL.ZS.UN', 'CM.MKT.LCAP.GD.ZS', 'FR.INR.LEND', 'PA.NUS.FCRF', 'ST.INT.ARVL', 'ST.INT.RCPT.CD',
];

const WB = 'https://api.worldbank.org/v2';

/** The World Bank databases the terminal can read, by the API's source id. A series is read from one
 *  database and carries its source id, so its provenance names the right one. The governance
 *  indicators and the debt statistics answer only when asked under their own source. */
export const WB_SOURCES: Record<number, { sourceId: string; name: string }> = {
  2: { sourceId: 'world-bank-wdi', name: 'World Development Indicators' },
  3: { sourceId: 'world-bank-wgi', name: 'Worldwide Governance Indicators' },
  6: { sourceId: 'world-bank-ids', name: 'International Debt Statistics' },
};
function wbSource(source: number) {
  const s = WB_SOURCES[source];
  if (!s) throw new Error(`Unknown World Bank source ${source}`);
  return s;
}
/** Cache key in one database: World Development Indicators keep the keys they always had. */
export const wbKey = (key: string, source = 2) => (source === 2 ? key : `${key}:source${source}`);

/** Rows of the World Bank's multi-dimension API (/sources/{id}/…), in the shape the indicator API gives. */
export function parseWbSourceRows(json: any) {
  return ((json?.source?.data || []) as any[]).map((d) => {
    const v: Record<string, { id?: string; value?: string }> = Object.fromEntries((d.variable || []).map((x: any) => [x.concept, x]));
    return { indicator: { id: v.Series?.id, value: v.Series?.value }, countryiso3code: v.Country?.id, date: String(v.Time?.value ?? ''), value: d.value as number | null };
  });
}
/** International Debt Statistics are kept per creditor, so the indicator API cannot read them: they are
 *  read on the multi-dimension path, owed to all creditors together (counterpart area WLD). The
 *  database covers low- and middle-income countries; for any other it answers "Data not found",
 *  which is no rows, not an error. */
async function idsRows(country: string, codes: string[], time: string) {
  const text = await fetchText(`${WB}/sources/6/country/${country}/series/${codes.join(';')}/counterpart-area/WLD/time/${time}?format=json&per_page=5000`);
  if (/^\s*</.test(text)) {
    if (/Data not found/i.test(text)) return { rows: [], lastUpdated: undefined };
    throw new Error(`World Bank debt statistics: ${whatItSaid(text)}`);
  }
  const json = JSON.parse(text);
  if (Array.isArray(json)) throw new Error(`World Bank debt statistics: ${json[0]?.message?.[0]?.value || 'unexpected answer'}`);
  return { rows: parseWbSourceRows(json), lastUpdated: json?.lastupdated as string | undefined };
}

/** One indicator for every country (map layers). year undefined = most recent non-empty value per country. */
/** Unit of a World Bank indicator from its name: "GDP (current US$)" → USD, "(% of GDP)" → % of GDP. */
export function unitFromName(name: string) {
  const u = /\(([^()]*)\)\s*$/.exec(name)?.[1] || '';
  if (/US\$/.test(u)) return 'USD';
  if (/^% of /.test(u)) return u;
  if (/%/.test(u)) return '%';
  if (/^(per |years?$|days?$|months?$|kg|metric tons|hectares|km|tonnes)/i.test(u)) return u;
  return u || '';
}
const WB_CODE = /^[A-Za-z0-9._]{3,48}$/;
/** Label and unit for any World Bank indicator: the hand-labelled ones, else from the data's own name. */
export function wbMeta(code: string, name?: string) {
  if (WB_INDICATORS[code]) return WB_INDICATORS[code];
  const label = name || code;
  return { label, unit: unitFromName(label), short: label.replace(/\s*\([^)]*\)\s*$/, '') };
}

/** Economies the World Bank's all-country answer gives without a country id (the governance
 *  indicators do): matched by the name on the row, since its ISO field cannot be trusted for them.
 *  On 29 Nov 2026 it coded "Taiwan, China" as SYR and the Netherlands Antilles as NLD. */
export const WB_NAMED: Record<string, string> = { 'Taiwan, China': 'TWN', Anguilla: 'AIA', 'Cook Islands': 'COK', 'French Guiana': 'GUF', Jersey: 'JEY', Martinique: 'MTQ', Niue: 'NIU', Reunion: 'REU' };
export const wbRowIso3 = (r: { countryiso3code?: string; country?: { id?: string; value?: string } }): string | undefined =>
  (r.country && !r.country.id ? WB_NAMED[String(r.country.value || '')] : r.countryiso3code) || undefined;
/** How a background job reads a series: `ttlSec` replaces the day a copy is kept (longer while the
 *  database's edition is unchanged, 0 to read a new edition at once), `grace` 0 waits for the answer
 *  instead of serving the expired copy, and an answer with fewer than `minValues` economies is
 *  refused, so the last good copy stays (marked stale). */
export interface WbReadOpts { ttlSec?: number; grace?: number; minValues?: number }
/** The fewest economies an all-country answer of a database must hold, whoever asks for it: a page or
 *  map layer reads the same cache key as a background job, so an answer cut short (a first page of
 *  rows, say) must not replace the last good copy there either. The governance indicators cover
 *  about 214 economies, 189 even in 1996. A year the database has no figures for is an empty answer,
 *  not a cut-short one, unless the reader sets `minValues` itself. */
export const WB_MIN_VALUES: Record<number, number> = { 3: 150 };
/** `source`: the World Bank database (WB_SOURCES; 2, World Development Indicators, by default). */
export async function wbIndicatorAll(code: string, year?: string, source = 2, opts: WbReadOpts = {}): Promise<Cached<WbAll>> {
  const r = await wbIndicatorRead(code, year, source, opts);
  // A copy of an older edition than the one the World Bank now gives (the release watch noticed it) is
  // read again once, whoever asks: every series of the database, not only the ones the watch re-warms.
  if (opts.ttlSec !== 0 && !r.stale && superseded(source, r.data.lastUpdated, r.fetchedAt)) return wbIndicatorRead(code, year, source, { ...opts, ttlSec: 0, grace: 0 });
  return r;
}
type WbAll = { code: string; label: string; unit: string; short: string; values: Record<string, { value: number; period: string }>; lastUpdated?: string; sourceId: string };
async function wbIndicatorRead(code: string, year: string | undefined, source: number, opts: WbReadOpts): Promise<Cached<WbAll>> {
  if (!WB_CODE.test(code)) throw new Error('Unknown indicator');
  const { sourceId, name } = wbSource(source);
  const q = year ? `date=${encodeURIComponent(year)}` : 'mrnev=1';
  const r = await cached(wbKey(`wb:all:${code}:${year || 'latest'}`, source), opts.ttlSec ?? 86400, async () => {
    let rows: any[]; let lastUpdated: string | undefined;
    if (source === 6) {
      if (year && !/^\d{4}$/.test(year)) throw new Error('Unknown year');
      // Without a year: each country's latest value before this year (later years are projected debt service).
      const y = new Date().getFullYear();
      ({ rows, lastUpdated } = await idsRows('all', [code], year ? `YR${year}` : Array.from({ length: 10 }, (_, i) => `YR${y - 10 + i}`).join(';')));
    } else {
      const json = await fetchJson(`${WB}/country/all/indicator/${code}?format=json&per_page=1000&${q}&source=${source}`);
      rows = json?.[1] || []; lastUpdated = json?.[0]?.lastupdated;
    }
    const values: Record<string, { value: number; period: string }> = {};
    for (const r of rows) {
      const iso = wbRowIso3(r);
      if (r.value == null || !iso) continue;
      if (!values[iso] || r.date > values[iso].period) values[iso] = { value: r.value, period: r.date };
    }
    if (!rows.length && !WB_INDICATORS[code]) throw new Error(`The World Bank has no data for indicator ${code} in ${name}`);
    const n = Object.keys(values).length;
    // A featured series always has values (each country's latest): an empty or nearly empty answer is a
    // failure, not an empty layer, so the last good copy stays in use, labelled with its date.
    if (!year && WB_INDICATORS[code] && n < WB_FEATURED_MIN) throw new Error(`The World Bank’s answer for ${code} held ${n} economies with a value: a featured series has far more, so the answer is not used`);
    const floor = opts.minValues ?? WB_MIN_VALUES[source] ?? 0;
    if (floor && n < floor && (n > 0 || !year || opts.minValues != null)) throw new Error(`The World Bank’s answer for ${code}${year ? ` in ${year}` : ''} held ${n} economies with a value: too few to be the whole series (${floor} or more expected), so it is not used`);
    return { code, ...wbMeta(code, rows[0]?.indicator?.value), values, lastUpdated };
  }, { grace: opts.grace });
  return { ...r, data: { ...r.data, sourceId } };
}
/** The fewest economies with a value a featured series' latest answer may hold. */
export const WB_FEATURED_MIN = 20;

// ───────────────────────── Editions of the World Bank's databases ─────────────────────────
// The release watch (server/releaseWatch.ts) reads each database's update date every few hours. When
// it moves, the new date and the time it was seen are kept here (kv wb:edition): a series read before
// that time whose own date is older is read again once, wherever it is asked for. The governance
// indicators (source 3) are the country-risk job's (server/risk.ts), which reads its own editions.
export interface WbEdition { date: string; seenAt: string }
export const wbEditions = () => kvGet<Record<string, WbEdition>>('wb:edition', {});
export function noteWbEdition(source: number, date: string, seenAt = new Date().toISOString()) { kvSet('wb:edition', { ...wbEditions(), [source]: { date, seenAt } }); }
/** A copy (its database date `lastUpdated`, read at `fetchedAt`) older than the edition the watch saw. */
export function superseded(source: number, lastUpdated: string | undefined, fetchedAt: string) {
  if (source === 3) return false;
  const e = wbEditions()[source];
  return !!e && !!lastUpdated && lastUpdated.slice(0, 10) < e.date && fetchedAt < e.seenAt;
}

/** Every World Bank database's record (`/v2/sources`, about 70): its name, code and the date it was last
 *  updated. About 13 KB: the release watch reads it every round. */
export async function wbSourcesAll(opts: { maxAgeSec?: number; grace?: number } = {}) {
  return cached('wb:sources:all', Math.max(60, Math.min(6 * 3600, opts.maxAgeSec ?? 6 * 3600)), async () => {
    const json = await fetchJson(`${WB}/sources?format=json&per_page=100`);
    const list = (Array.isArray(json?.[1]) ? json[1] : []).map((x: any) => ({ id: Number(x?.id), code: String(x?.code || ''), name: String(x?.name || ''), lastUpdated: /^\d{4}-\d{2}-\d{2}/.test(String(x?.lastupdated || '')) ? String(x.lastupdated).slice(0, 10) : undefined }))
      .filter((x: { id: number }) => Number.isFinite(x.id));
    requireRows(list, 30, 'The World Bank’s list of databases');
    return Object.fromEntries(list.map((x: { id: number }) => [x.id, x])) as Record<string, { id: number; code: string; name: string; lastUpdated?: string }>;
  }, { grace: opts.grace, maxAgeSec: opts.maxAgeSec });
}

/** A World Bank database's own record (`/v2/sources/{id}`): its name and the date it was last
 *  updated, which changes with each new edition. A few hundred bytes: background jobs ask it each
 *  round and download a database's series only when the date moves. */
export async function wbSourceInfo(source: number, opts: { ttlSec?: number; grace?: number } = {}) {
  const { sourceId } = wbSource(source);
  return cached(`wb:sources:${source}`, opts.ttlSec ?? 6 * 3600, async () => {
    const json = await fetchJson(`${WB}/sources/${source}?format=json`);
    const rec = (Array.isArray(json?.[1]) ? json[1] : []).find((x: any) => String(x?.id) === String(source));
    const lastUpdated = typeof rec?.lastupdated === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rec.lastupdated) ? rec.lastupdated.slice(0, 10) : undefined;
    if (!lastUpdated) throw new Error(`The World Bank’s record of source ${source} gives no update date (${rec ? 'its record has none' : whatItSaid(JSON.stringify(json ?? null), 'application/json')})`);
    return { source, sourceId, name: String(rec.name || WB_SOURCES[source].name), code: rec.code ? String(rec.code) : undefined, lastUpdated };
  }, { grace: opts.grace });
}

/** Time series for one country across many indicators (profile Macro section), from one World Bank
 *  database (`source`, see WB_SOURCES; 2, World Development Indicators, by default). */
export async function wbCountrySeries(iso3: string, codes = PROFILE_INDICATORS, source = 2) {
  const r = await wbCountryRead(iso3, codes, source, 86400);
  // A copy of an older edition than the one the release watch saw is read again once (see superseded).
  const edition = r.data.find((i) => i.lastUpdated)?.lastUpdated;
  if (!r.stale && superseded(source, edition, r.fetchedAt)) return wbCountryRead(iso3, codes, source, 0);
  return r;
}
async function wbCountryRead(iso3: string, codes: string[], source: number, ttlSec: number) {
  const { sourceId } = wbSource(source);
  return cached(wbKey(`wb:country:${iso3}:${codes.join(',')}`, source), ttlSec, async () => {
    const out: (Indicator & { lastUpdated?: string })[] = [];
    // Values from 2000 to next year (the debt statistics project ahead; a range that ends in a fixed year
    // would stop showing new years once it was reached).
    const until = new Date().getUTCFullYear() + 1;
    let lastUpdated: string | undefined;
    // The multi-indicator endpoint is limited to 60 characters of codes per call in practice; batch,
    // and fetch the batches in parallel (they were sequential: four round trips per profile).
    const batches: string[][] = [];
    for (let i = 0; i < codes.length; i += 6) batches.push(codes.slice(i, i + 6));
    const rowsOf: any[][] = await Promise.all(batches.map(async (batch) => {
      if (source === 6) { const r = await idsRows(iso3, batch, 'all'); lastUpdated ||= r.lastUpdated; return r.rows.filter((x) => x.date >= '2000' && x.date <= String(until)); }
      const json = await fetchJson(`${WB}/country/${iso3}/indicator/${batch.join(';')}?source=${source}&format=json&per_page=2000&date=2000:${until}`);
      lastUpdated ||= json?.[0]?.lastupdated;
      return json?.[1] || [];
    }));
    // The debt statistics run on into projected debt service: as for the IMF, the current year and later
    // are marked as projections and are never the latest value.
    const ahead = String(new Date().getFullYear());
    for (const [bi, batch] of batches.entries()) {
      const rows = rowsOf[bi];
      for (const code of batch) {
        const series: (SeriesPoint & { projection?: true })[] = rows
          .filter((r) => r.indicator?.id === code && r.value != null)
          .map((r) => ({ period: r.date, value: r.value, ...(source === 6 && r.date >= ahead ? { projection: true as const } : {}) }))
          .sort((a, b) => a.period.localeCompare(b.period));
        const meta = wbMeta(code, rows.find((r) => r.indicator?.id === code)?.indicator?.value);
        out.push({ code, label: meta.label, unit: meta.unit, series, latest: series.filter((p) => !p.projection).at(-1), sourceId, ...(lastUpdated ? { lastUpdated: String(lastUpdated).slice(0, 10) } : {}) });
      }
    }
    return out;
  });
}

export type WbCountryMeta = Record<string, { incomeLevel: string; region: string; lendingType: string; capital: string; name?: string }>;
/** Country metadata: income group, region, lending type. A background reader passes its age limit
 *  (`maxAgeSec`) and grace 0, so its copy is never older than its round. */
export async function wbCountryMeta(opts: { maxAgeSec?: number; grace?: number } = {}) {
  return cached('wb:countrymeta', 7 * 86400, async () => {
    const json = await fetchJson(`${WB}/country?format=json&per_page=400`);
    const meta: WbCountryMeta = {};
    for (const c of json?.[1] || []) {
      if (c.region?.value === 'Aggregates') continue;
      meta[c.id] = { incomeLevel: c.incomeLevel?.value, region: c.region?.value?.trim(), lendingType: c.lendingType?.value, capital: c.capitalCity, name: c.name };
    }
    requireRows(meta, 150, 'The World Bank’s country list');
    return meta;
  }, { grace: opts.grace, maxAgeSec: opts.maxAgeSec });
}
/** 1 July of the World Bank's fiscal year that `at` falls in: the day its yearly income groups take effect. */
export const wbFiscalStart = (at: string) => { const y = Number(at.slice(0, 4)); return `${at.slice(5, 10) >= '07-01' ? y : y - 1}-07-01`; };
/** Income groups as last read (kv wb:income-groups): every group, "Not classified" included, so a
 *  country leaving it is announced too. Each country a copy puts in another group becomes one change,
 *  dated 1 July of the fiscal year (the World Bank's yearly update; its list carries no date); the
 *  first copy ever read is the starting point. A country missing from the copy has not moved. The
 *  release-watch job calls it after each read, with `lateSince` when it is behind. */
export function noteIncomeGroups(meta: WbCountryMeta, at = new Date().toISOString(), o: { lateSince?: number } = {}) {
  const before = kvGet<Record<string, string> | null>('wb:income-groups', null);
  const now: Record<string, string> = {};
  for (const [iso3, m] of Object.entries(meta)) if (m.incomeLevel?.trim()) now[iso3] = m.incomeLevel.trim();
  let recorded = 0; const fy = wbFiscalStart(at);
  if (before) for (const [iso3, level] of Object.entries(now)) {
    const was = before[iso3]; if (!was || was === level) continue;
    const name = meta[iso3]?.name || iso3;
    const c = { key: `wb-income:${iso3}:${was}>${level}:${fy}`, kind: 'data', entityIds: [`country:${iso3}`, 'igo:world-bank'],
      title: `${name}: the World Bank now classifies it as ${level.toLowerCase()} (was ${was.toLowerCase()})`,
      detail: `The World Bank’s income groups follow gross national income per person (Atlas method) and change each 1 July. Its country list carries no date: the change is dated 1 July ${fy.slice(0, 4)}, when its yearly update for the fiscal year takes effect; read from the list on ${at.slice(0, 10)}. Importance 5: a change of group changes which loans and terms a country can get.`,
      url: 'https://datahelpdesk.worldbank.org/knowledgebase/articles/906519', sourceId: 'world-bank-class', quality: 'official' as const, importance: 5, at: `${fy}T00:00:00Z` };
    if (recordChange(o.lateSince != null ? lateChange(c, o.lateSince) : c)) recorded++;
  }
  kvSet('wb:income-groups', { ...(before || {}), ...now });
  return { baseline: !before, recorded };
}

// ───────────────────────── UN Comtrade (public preview) ─────────────────────────
export const HS_CHAPTERS: Record<string, string> = {
  '01': 'Live animals', '02': 'Meat', '03': 'Fish & seafood', '04': 'Dairy, eggs, honey', '05': 'Other animal products',
  '06': 'Live plants & flowers', '07': 'Vegetables', '08': 'Fruit & nuts', '09': 'Coffee, tea & spices', '10': 'Cereals',
  '11': 'Milling products', '12': 'Oil seeds & oleaginous fruits', '13': 'Lac, gums & resins', '14': 'Vegetable plaiting materials',
  '15': 'Animal & vegetable fats & oils', '16': 'Meat & fish preparations', '17': 'Sugars & confectionery', '18': 'Cocoa',
  '19': 'Cereal & flour preparations', '20': 'Vegetable & fruit preparations', '21': 'Misc. edible preparations', '22': 'Beverages & spirits',
  '23': 'Food residues & animal feed', '24': 'Tobacco', '25': 'Salt, sulphur, stone & cement', '26': 'Ores, slag & ash',
  '27': 'Mineral fuels, oils & gas', '28': 'Inorganic chemicals', '29': 'Organic chemicals', '30': 'Pharmaceutical products',
  '31': 'Fertilizers', '32': 'Tanning/dyeing extracts & paints', '33': 'Essential oils & cosmetics', '34': 'Soaps & waxes',
  '35': 'Albuminoids & glues', '36': 'Explosives', '37': 'Photographic goods', '38': 'Misc. chemical products', '39': 'Plastics',
  '40': 'Rubber', '41': 'Raw hides & leather', '42': 'Leather goods', '43': 'Furskins', '44': 'Wood', '45': 'Cork', '46': 'Straw manufactures',
  '47': 'Wood pulp', '48': 'Paper & paperboard', '49': 'Printed matter', '50': 'Silk', '51': 'Wool', '52': 'Cotton',
  '53': 'Other vegetable textile fibres', '54': 'Man-made filaments', '55': 'Man-made staple fibres', '56': 'Wadding & felt', '57': 'Carpets',
  '58': 'Special woven fabrics', '59': 'Coated textile fabrics', '60': 'Knitted fabrics', '61': 'Apparel (knitted)', '62': 'Apparel (not knitted)',
  '63': 'Other made-up textiles', '64': 'Footwear', '65': 'Headgear', '66': 'Umbrellas', '67': 'Feathers & artificial flowers',
  '68': 'Stone & plaster articles', '69': 'Ceramics', '70': 'Glass', '71': 'Precious stones & metals (incl. gold)', '72': 'Iron & steel',
  '73': 'Iron & steel articles', '74': 'Copper', '75': 'Nickel', '76': 'Aluminium', '78': 'Lead', '79': 'Zinc', '80': 'Tin',
  '81': 'Other base metals', '82': 'Tools & cutlery', '83': 'Misc. base-metal articles', '84': 'Machinery & mechanical appliances',
  '85': 'Electrical machinery & electronics', '86': 'Railway equipment', '87': 'Vehicles (not railway)', '88': 'Aircraft & spacecraft',
  '89': 'Ships & boats', '90': 'Optical, medical & precision instruments', '91': 'Clocks & watches', '92': 'Musical instruments',
  '93': 'Arms & ammunition', '94': 'Furniture & lighting', '95': 'Toys & sports goods', '96': 'Misc. manufactured articles',
  '97': 'Art & antiques', '99': 'Commodities not specified',
};

// Comtrade uses a few reporter codes that differ from ISO 3166 numeric.
const ISO_TO_COMTRADE: Record<string, string> = { '840': '842', '250': '251', '356': '699', '756': '757', '578': '579' };
const COMTRADE_TO_ISO: Record<string, string> = Object.fromEntries(Object.entries(ISO_TO_COMTRADE).map(([a, b]) => [b, a]));
/** UN Comtrade uses its own codes for a few countries (US 842, France 251, India 699, Switzerland 757, Norway 579). */
export const toComtrade = (ccn3: string) => ISO_TO_COMTRADE[ccn3] || String(Number(ccn3));
export const fromComtrade = (code: string | number) => (COMTRADE_TO_ISO[String(code)] || String(code)).padStart(3, '0');

export const COMTRADE_AREAS: Record<string, string> = {
  '490': 'Other Asia, n.e.s.', '568': 'Other Europe, n.e.s.', '577': 'Other Africa, n.e.s.', '637': 'North & Central America, n.e.s.',
  '473': 'Latin America (LAIA), n.e.s.', '899': 'Areas, n.e.s.', '838': 'Free zones', '839': 'Special categories', '527': 'Oceania, n.e.s.', '097': 'EU, n.e.s.',
};

// The public preview API allows roughly one request per second; back off on 429.
let ctNext = 0;
export async function ctFetch(url: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = ctNext - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    ctNext = Date.now() + 1500;
    try { return await fetchJson(url, {}, 30000); }
    catch (e: any) { if (!/^429/.test(e.message) || attempt === 3) throw e; await new Promise((r) => setTimeout(r, 2500)); }
  }
}

async function comtradeTry(path: (year: number) => string) {
  const thisYear = new Date().getFullYear();
  for (const year of [thisYear - 1, thisYear - 2, thisYear - 3]) {
    const json = await ctFetch(`https://comtradeapi.un.org/public/v1/preview/C/A/HS?${path(year)}`);
    const rows: any[] = json?.data || [];
    if (rows.length) return { year: String(year), rows };
  }
  return { year: undefined, rows: [] as any[] };
}

/** Exports or imports by HS chapter + by partner, for one reporter. */
export async function comtradeProfile(ccn3: string, flow: 'X' | 'M') {
  const code = ISO_TO_COMTRADE[ccn3] || String(Number(ccn3));
  return cached(`comtrade:${code}:${flow}`, 7 * 86400, async () => {
    const byChapter = await comtradeTry((y) => `reporterCode=${code}&period=${y}&partnerCode=0&cmdCode=AG2&flowCode=${flow}`);
    const chapters = byChapter.rows
      .filter((r) => r.cmdCode && r.cmdCode !== 'TOTAL' && (r.primaryValue ?? 0) > 0)
      .map((r) => ({ code: String(r.cmdCode).padStart(2, '0'), name: HS_CHAPTERS[String(r.cmdCode).padStart(2, '0')] || `HS ${r.cmdCode}`, value: r.primaryValue as number }))
      .sort((a, b) => b.value - a.value);
    const total = chapters.reduce((s, c) => s + c.value, 0);
    let partners: { ccn3: string; value: number }[] = [];
    if (byChapter.year) {
      const json = await ctFetch(`https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=${code}&period=${byChapter.year}&cmdCode=TOTAL&flowCode=${flow}`);
      partners = (json?.data || [])
        .filter((r: any) => r.partnerCode && r.partnerCode !== 0 && (r.primaryValue ?? 0) > 0)
        .map((r: any) => { const p = String(r.partnerCode); return { ccn3: (COMTRADE_TO_ISO[p] || p).padStart(3, '0'), value: r.primaryValue }; })
        .sort((a: any, b: any) => b.value - a.value)
        .slice(0, 12);
    }
    return { flow, year: byChapter.year, total, chapters: chapters.slice(0, 15), partners, sourceId: 'un-comtrade' };
  });
}

/** Every reporter's exports or imports of one product (HS code) to/from the world. Picks the
 *  most recent year that most countries have reported (recent years fill in slowly). */
export async function comtradeProduct(hs: string, flow: 'X' | 'M') {
  if (!/^\d{2}(\d{2}){0,2}$/.test(hs)) throw new Error('Bad HS code');
  return cached(`comtrade:product:${hs}:${flow}`, 7 * 86400, async () => {
    const thisYear = new Date().getFullYear();
    const tries: { year: number; rows: any[] }[] = [];
    for (const year of [thisYear - 1, thisYear - 2, thisYear - 3]) {
      const json = await ctFetch(`https://comtradeapi.un.org/public/v1/preview/C/A/HS?period=${year}&cmdCode=${hs}&flowCode=${flow}&partnerCode=0`);
      const rows = ((json?.data || []) as any[]).filter((r) => r.partnerCode === 0 && (r.primaryValue ?? 0) > 0 && r.reporterCode !== 97 && r.reporterCode !== 0);
      tries.push({ year, rows });
      // Accept the newest year once coverage is broad; otherwise keep looking back.
      if (rows.length >= 90) break;
    }
    const best = tries.reduce((a, b) => (b.rows.length > a.rows.length * 1.25 ? b : a), tries[0]);
    const byIso: Record<string, number> = {};
    for (const r of best.rows) {
      const ccn3 = (COMTRADE_TO_ISO[String(r.reporterCode)] || String(r.reporterCode)).padStart(3, '0');
      byIso[ccn3] = (byIso[ccn3] || 0) + r.primaryValue;
    }
    return { hs, flow, year: best.rows.length ? String(best.year) : undefined, reporters: best.rows.length, byCcn3: byIso, sourceId: 'un-comtrade' };
  });
}

// ───────────────────────── US Treasury par yield curve ─────────────────────────
const TENORS: [string, number][] = [['1 Mo', 1 / 12], ['2 Mo', 2 / 12], ['3 Mo', 0.25], ['4 Mo', 1 / 3], ['6 Mo', 0.5], ['1 Yr', 1], ['2 Yr', 2], ['3 Yr', 3], ['5 Yr', 5], ['7 Yr', 7], ['10 Yr', 10], ['20 Yr', 20], ['30 Yr', 30]];

/** The Treasury's daily par-yield CSV → one curve per day, newest first. An empty file (the new year's,
 *  until its first close is posted) gives no rows. */
export function parseTreasuryCsv(csv: string) {
  const lines = csv.trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.replace(/"/g, '').trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(',');
    const [m, d, y] = cells[0].replace(/"/g, '').split('/');
    const date = `${y}-${m?.padStart(2, '0')}-${d?.padStart(2, '0')}`;
    const points = TENORS.map(([label, years]) => {
      const idx = header.indexOf(label);
      const v = idx >= 0 ? parseFloat(cells[idx]) : NaN;
      return { label, years, value: Number.isFinite(v) ? v : null };
    }).filter((p) => p.value != null) as { label: string; years: number; value: number }[];
    return { date, points };
  }).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.points.length).sort((a, b) => b.date.localeCompare(a.date));
}
/** The whole curve set from this year's and last year's files. Each January the new year's file is empty
 *  until the first close is posted (2027's answered 200 with no bytes on 1 Dec 2026): last year's rows
 *  are then the latest, and the next round tries this year's file again. In any other month this year's
 *  file has closes, so an empty answer is a failure: the last good copy stays in use, labelled with its
 *  date, rather than last December's curve passing for a fresh one. `month`: 0 for January (UTC). */
export function treasuryCurveFrom(cur: ReturnType<typeof parseTreasuryCsv>, prevYear: ReturnType<typeof parseTreasuryCsv>, year: number, month = new Date().getUTCMonth()) {
  if (!cur.length && month !== 0) throw new Error(`The Treasury’s file for ${year} held no yields: an empty answer outside January is not the whole file, so it is not used`);
  const all = [...cur, ...prevYear].sort((a, b) => b.date.localeCompare(a.date));
  const latest = all[0];
  if (!latest) throw new Error(`The Treasury’s files for ${year} and ${year - 1} hold no yields`);
  const target = new Date(Date.parse(latest.date) - 365 * 86400_000).toISOString().slice(0, 10);
  const monthTarget = new Date(Date.parse(latest.date) - 30 * 86400_000).toISOString().slice(0, 10);
  const recent = all.slice(0, 15).flatMap((r) => { const p = r.points.find((x) => x.years === 10); return p ? [{ date: r.date, value: p.value }] : []; });
  return { latest, previous: all[1], monthAgo: all.find((r) => r.date <= monthTarget), yearAgo: all.find((r) => r.date <= target), sourceId: 'us-treasury', tenRecent: recent,
    ...(cur.length ? {} : { note: `Par yields, daily close. The Treasury has posted no close for ${year} yet: the latest is from ${latest.date}.` }) };
}

// Read as the Treasury's own TextView page reads them (7 Dec 2026): current.json, the latest close (under
// 1 KB); one archive a year, par-yield-curve-rates-<year>.csv (about 19 KB by December); and, in January
// only, the current month's CSV. Each is asked with the copy's validators (ETag, Last-Modified), so most
// rounds send one request, current.json, answered 304. The Treasury moved these paths twice in one week:
// the two bases are kept in kv and found again on its TextView page after a 404, at most once a day.
const TREASURY = 'https://home.treasury.gov';
const TREASURY_PATHS_KV = 'treasury:paths', TREASURY_MISSING_KV = 'treasury:missing';
const DAY_MS = 86400_000;
/** The two bases the TextView page named on 7 Dec 2026 (its data-dfu-textview-api-base and -chart-base). */
export const TREASURY_PATHS = { apiBase: '/api/rates', chartBase: '/resource-center/data-chart-center/interest-rates' };
export interface TreasuryPaths { apiBase: string; chartBase: string; readAt?: string }
const treasuryPaths = (): TreasuryPaths => ({ ...TREASURY_PATHS, ...(kvGet<Partial<TreasuryPaths> | null>(TREASURY_PATHS_KV, null) || {}) });
export const treasuryUrl = {
  current: (p: TreasuryPaths) => `${TREASURY}${p.apiBase}/daily_treasury_yield_curve/current.json`,
  archive: (p: TreasuryPaths, year: number) => `${TREASURY}${p.chartBase}/daily-treasury-rate-archives/par-yield-curve-rates-${year}.csv`,
  month: (p: TreasuryPaths) => `${TREASURY}${p.chartBase}/current-month/par-yield-curve/csv/current-month.csv`,
  textView: (chartBase: string, year: number) => `${TREASURY}${chartBase}/TextView?type=daily_treasury_yield_curve&field_tdr_date_value=${year}`,
};
const utcAt = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const errText = (e: unknown) => String((e as any)?.message || e);
const statusOf = (e: unknown) => Number(errText(e).match(/^(\d{3}) from /)?.[1] || 0);
/** The new year's archive in January, before the Treasury posts it: not a failure. */
class NotPublished extends Error {}

/** The TextView page's two data-dfu-textview-*-base attributes (quoted or not): where its script finds the
 *  files. Only a path on the same site is taken: one that starts with a single "/". */
export function parseTreasuryTextView(html: string): { apiBase?: string; chartBase?: string } {
  const attr = (name: string) => {
    const m = html.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i'));
    const v = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim().replace(/\/+$/, '');
    return /^\/(?!\/)[\w\-./~%]*$/.test(v) && !/(^|\/)\.\.?(\/|$)/.test(v) ? v : undefined;
  };
  return { apiBase: attr('data-dfu-textview-api-base'), chartBase: attr('data-dfu-textview-chart-base') };
}

/** The Treasury's current.json for the par yield curve → its close. Used only when the file says it is
 *  whole, as the TextView page's own script requires: complete is true, legacy_type is
 *  daily_treasury_yield_curve, effective_date is a date and the 10-year value is a number. The strings are
 *  read through TENORS ("1.5 Month" is left out, as in the archives). */
export function parseTreasuryCurrent(text: string): TreasuryRow & { publishedAt?: string } {
  let j: any;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`The Treasury’s current.json is not data: ${whatCameInstead(text, null, e)}`); }
  const day = typeof j?.effective_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.effective_date) && Number.isFinite(Date.parse(j.effective_date)) ? j.effective_date as string : undefined;
  if (j?.legacy_type !== 'daily_treasury_yield_curve') throw new Error(`The Treasury’s current.json is not the par yield curve’s (legacy_type ${oneLine(String(j?.legacy_type ?? 'missing'), 40)})`);
  if (j.complete !== true) throw new Error(`The Treasury’s current.json says its close${day ? ` for ${day}` : ''} is not complete`);
  if (!day) throw new Error('The Treasury’s current.json has no effective date');
  const num = (s: unknown) => (typeof s === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(s) ? Number(s) : typeof s === 'number' && Number.isFinite(s) ? s : null);
  const c = j.current && typeof j.current === 'object' ? j.current : {};
  if (num(c['10 Yr']) == null) throw new Error(`The Treasury’s current.json for ${day} has no 10-year yield`);
  const points = TENORS.flatMap(([label, years]) => { const v = num(c[label]); return v == null ? [] : [{ label, years, value: v }]; });
  return { date: day, points, ...(typeof j.published_at === 'string' ? { publishedAt: j.published_at } : {}) };
}

/** After a 404 at the place held: the bases the TextView page names now, kept in kv. Read at most once a
 *  day (readAt is set on every attempt); throws the reason when the page cannot help. The page is asked
 *  under the chart base held, then at its address of 7 Dec 2026 if that differs and fails. */
async function treasuryFindAgain(what: string, held: TreasuryPaths, year: number): Promise<TreasuryPaths> {
  const now = Date.now(), notFound = `${what} answered 404 (not found)`;
  if (held.readAt && now - Date.parse(held.readAt) < DAY_MS) throw new Error(`${notFound}, and the Treasury’s TextView page, read ${utcAt(held.readAt)}, is read again after a day`);
  const readAt = new Date(now).toISOString();
  kvSet(TREASURY_PATHS_KV, { apiBase: held.apiBase, chartBase: held.chartBase, readAt });
  let page: string | undefined, why = '';
  for (const base of new Set([held.chartBase, TREASURY_PATHS.chartBase])) {
    try { page = await fetchText(treasuryUrl.textView(base, year)); break; } catch (e) { why = errText(e); }
  }
  if (page === undefined) throw new Error(`${notFound}, and the Treasury’s TextView page could not be read (${why})`);
  const found = parseTreasuryTextView(page);
  if (!found.apiBase || !found.chartBase) throw new Error(`${notFound}, and the Treasury’s TextView page does not name where its files are`);
  const next = { apiBase: found.apiBase, chartBase: found.chartBase, readAt };
  kvSet(TREASURY_PATHS_KV, next);
  return next;
}

/** One Treasury file, asked with the copy's validators at the place held. A 404 there: with `missingOk`
 *  (the new year's archive in January, no copy held) the file is not published yet; otherwise the
 *  TextView page is read (treasuryFindAgain) and, if it names another place, the file is asked once more
 *  there. `year`: the TextView page's year. */
async function treasuryGet(what: string, file: (p: TreasuryPaths) => string, v: Conditional | undefined, year: number, missingOk = false): Promise<string | NotModified> {
  const held = treasuryPaths(), url = file(held);
  try { return await fetchConditional(url, v); } catch (e) {
    if (statusOf(e) !== 404) throw new Error(`${what} could not be read (${errText(e)})`);
    if (missingOk) throw new NotPublished(`${what} is not published yet (404)`);
    const moved = await treasuryFindAgain(what, held, year);
    if (file(moved) === url) throw new Error(`${what} answered 404 (not found), and the Treasury’s TextView page names the same place`);
    try { return await fetchConditional(file(moved), v); } catch (e2) { throw new Error(`${what} answered 404 (not found), and ${errText(e2)} at the place the Treasury’s TextView page names now`); }
  }
}

/** cached() that also says why a read failed: a copy served stale comes with `why`; with no copy at all
 *  `got` is absent. A failure remembered from moments ago (the cache does not ask again) keeps its words. */
const whyFailed = new Map<string, string>();
async function readOrWhy<T>(key: string, ttlSec: number, fetcher: (v?: Conditional) => Promise<T | NotModified>, opts: CacheOpts): Promise<{ got?: Cached<T>; why?: string; error?: unknown }> {
  try {
    const got = await cached<T>(key, ttlSec, async (v) => { try { return await fetcher(v); } catch (e) { whyFailed.set(key, errText(e)); throw e; } }, opts);
    return got.stale ? { got, why: whyFailed.get(key) ?? 'it could not be read again' } : { got };
  } catch (e) { return { error: e, why: errText(e) }; }
}

type TreasuryRow = ReturnType<typeof parseTreasuryCsv>[number];
/** The curve with what kept it from being current: a part that failed (`problem`), or how January's closes were found (`note`). */
export type TreasuryCurve = ReturnType<typeof treasuryCurveFrom> & { problem?: string };

/** One round: current.json every time; the archive of its year Y when it can hold something new; last
 *  year's archive weekly (daily in January); the current-month file only in January before Y's archive is
 *  posted. Y is effective_date's year, never the clock's: nothing is asked for a year after it. */
async function treasuryRound(): Promise<TreasuryCurve> {
  const problems: string[] = [];
  const heldCur = await heldCopy<TreasuryRow>('treasury:current');
  let currentNew = false;
  const cur = await readOrWhy<TreasuryRow & { publishedAt?: string }>('treasury:current', 6 * 3600, async (v) => {
    const t = await treasuryGet('The Treasury’s current.json', treasuryUrl.current, v, Number(heldCur?.data?.date?.slice(0, 4)) || new Date().getUTCFullYear());
    if (t === NOT_MODIFIED) return t;
    const row = parseTreasuryCurrent(t); currentNew = true; return row;
  }, { conditional: true, maxAgeSec: 0, grace: 0 });
  // Without a current.json read this round the round fails: the curve held stays in use, and the reason is named.
  if (!cur.got || cur.got.stale) throw new Error(cur.why);
  const row = cur.got.data, eff = row.date, Y = Number(eff.slice(0, 4)), jan = eff.slice(5, 7) === '01', now = Date.now();
  // In January, until the Treasury posts Y's archive, a 404 for it (or an empty file) means "not published yet".
  const heldY = await heldCopy<TreasuryRow[]>(`treasury:curve:${Y}`), missingOk = jan && !heldY;
  const archive = (y: number) => async (v?: Conditional) => {
    const t = await treasuryGet(`The Treasury’s file for ${y}`, (p) => treasuryUrl.archive(p, y), v, y, y === Y && missingOk);
    if (t === NOT_MODIFIED) return t;
    const rows = parseTreasuryCsv(t);
    if (!rows.length && y === Y && missingOk) throw new NotPublished(`The Treasury’s file for ${y} is not published yet (an empty file)`);
    return requireRows(rows, 1, `The Treasury’s file for ${y}`);
  };
  const failed = (r: { got?: Cached<unknown>; why?: string }) => `${r.why}${r.got ? `: its copy read ${utcAt(r.got.fetchedAt)} is in use` : ''}`;

  // Last year's archive changes only in the new year's first days: weekly, daily in January.
  const prev = await readOrWhy<TreasuryRow[]>(`treasury:curve:${Y - 1}`, (jan ? 1 : 7) * 86400, archive(Y - 1), { conditional: true, grace: 0 });
  if (!prev.got || prev.got.stale) problems.push(failed(prev));

  // This year's archive: asked when current.json had a new close or the copy held ends before it, and once
  // a day; otherwise the copy held. In January, before it is posted, its 404 is remembered for a day.
  const missing = kvGet<Record<string, string> | null>(TREASURY_MISSING_KV, null) || {};
  const ask = currentNew || (heldY ? !((heldY.data?.[0]?.date ?? '') >= eff) : !(missingOk && now - Date.parse(missing[Y] || '') < DAY_MS));
  let rows: TreasuryRow[] = [], fromMonth = missingOk && !ask, note: string | undefined;
  if (!fromMonth) {
    const yr = await readOrWhy<TreasuryRow[]>(`treasury:curve:${Y}`, 86400, archive(Y), { conditional: true, grace: 0, ...(ask ? { maxAgeSec: 0 } : {}) });
    if (yr.got) { rows = yr.got.data; if (yr.got.stale) problems.push(failed(yr)); }
    else if (yr.error instanceof NotPublished) {
      fromMonth = true;
      for (const k of Object.keys(missing)) if (Number(k) < Y) delete missing[k];
      kvSet(TREASURY_MISSING_KV, { ...missing, [Y]: new Date(now).toISOString() });
    } else throw new Error(yr.why); // no copy of this year's closes: without them, `previous` would compare with last December
  }
  // January, before Y's archive is posted: the current-month file, used only when it ends at effective_date
  // (which shows it is this month's).
  if (fromMonth) {
    const heldM = await heldCopy<TreasuryRow[]>('treasury:current-month');
    const askM = currentNew || !((heldM?.data?.[0]?.date ?? '') >= eff);
    const m = await readOrWhy<TreasuryRow[]>('treasury:current-month', 86400, async (v) => {
      const t = await treasuryGet('The Treasury’s current-month file', treasuryUrl.month, v, Y);
      return t === NOT_MODIFIED ? t : requireRows(parseTreasuryCsv(t), 1, 'The Treasury’s current-month file');
    }, { conditional: true, grace: 0, ...(askM ? { maxAgeSec: 0 } : {}) });
    if (!m.got || m.got.stale) problems.push(failed(m));
    if (m.got && m.got.data[0]?.date === eff) {
      rows = m.got.data;
      note = `The Treasury’s file for ${Y} is not published yet: January’s closes come from its current-month file.`;
    } else if (m.got) problems.push(`The Treasury’s current-month file ends at ${m.got.data[0]?.date ?? 'no close'}, not at its latest close (${eff}): not this month’s file yet, so it is not used`);
  }
  // current.json's close wins for its day: the archive is posted after it.
  const byDay = new Map(rows.map((r) => [r.date, r]));
  byDay.set(eff, { date: eff, points: row.points });
  const curve = treasuryCurveFrom([...byDay.values()].sort((a, b) => b.date.localeCompare(a.date)), prev.got?.data || [], Y, jan ? 0 : 1);
  return { ...curve, ...(note ? { note } : {}), ...(problems.length ? { problem: problems.join('. ') } : {}) };
}

export async function usTreasuryCurve(opts: { grace?: number; maxAgeSec?: number } = {}): Promise<Cached<TreasuryCurve>> {
  // A copy stored with a problem (a part that failed) is asked again within four minutes, not kept for the
  // round's hour: the failed file is asked again, and the round is fresh once it answers (F6).
  const held = await heldCopy<TreasuryCurve>('treasury:curve');
  const maxAgeSec = held?.data?.problem ? Math.min(opts.maxAgeSec ?? 6 * 3600, 240) : opts.maxAgeSec;
  const r = await readOrWhy<TreasuryCurve>('treasury:curve', Math.max(60, Math.min(6 * 3600, maxAgeSec ?? 6 * 3600)), () => treasuryRound(), { grace: opts.grace, maxAgeSec });
  if (!r.got) throw r.error;
  return r.got.stale ? { ...r.got, data: { ...r.got.data, problem: `${r.why}: the curve read ${utcAt(r.got.fetchedAt)} is in use` } } : r.got;
}

// ───────────────────────── Market quotes (Yahoo chart endpoint, delayed) ─────────────────────────
const RANGES: Record<string, string> = { '1mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk', 'max': '1mo' };

// London, Johannesburg and Tel Aviv quote shares in minor units (pence, cents, agorot).
// Convert to the main unit so prices are never shown 100× too high.
const MINOR_UNITS: Record<string, string> = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ZAC: 'ZAR', ILA: 'ILS' };
export function minorUnitFactor(currency?: string) { return currency && MINOR_UNITS[currency] ? { factor: 0.01, currency: MINOR_UNITS[currency] } : { factor: 1, currency }; }
const minorBySuffix = (symbol: string) => /\.(L|JO|TA)$/.test(symbol) ? 0.01 : 1;

export async function getQuote(symbol: string, range = '1y'): Promise<Quote & { fetchedAt: string; stale: boolean }> {
  const interval = RANGES[range] || '1d';
  const r = await cached(`yahoo:${symbol}:${range}`, 300, async () => {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`, { 'User-Agent': 'Mozilla/5.0' });
    const res = json?.chart?.result?.[0];
    if (!res?.meta?.regularMarketPrice) throw new Error(json?.chart?.error?.description || 'No quote');
    const m = res.meta;
    const { factor, currency } = minorUnitFactor(m.currency);
    const k = (v: number | undefined) => (v == null ? v : v * factor);
    const closes: (number | null)[] = res.indicators?.quote?.[0]?.close || [];
    const history = (res.timestamp || []).map((t: number, i: number) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), c: closes[i] == null ? null : closes[i]! * factor }))
      .filter((p: any) => p.c != null);
    const prev = m.chartPreviousClose ?? m.previousClose;
    const q: Quote = {
      symbol, price: m.regularMarketPrice * factor, currency: currency || m.currency, exchange: m.fullExchangeName || m.exchangeName,
      previousClose: k(prev),
      marketTime: new Date(m.regularMarketTime * 1000).toISOString(),
      quality: 'delayed', sourceId: 'yahoo-finance',
      dayHigh: k(m.regularMarketDayHigh), dayLow: k(m.regularMarketDayLow),
      fiftyTwoWeekHigh: k(m.fiftyTwoWeekHigh), fiftyTwoWeekLow: k(m.fiftyTwoWeekLow),
      history,
    };
    // Day change from the last two daily closes when available.
    if (history.length >= 2 && interval === '1d') {
      const p = history[history.length - 2].c;
      q.change = q.price - p; q.changePct = (q.price / p - 1) * 100; q.previousClose = p;
    } else if (m.regularMarketChangePercent != null) {
      q.changePct = m.regularMarketChangePercent;
    }
    return q;
  });
  return { ...r.data, fetchedAt: r.fetchedAt, stale: r.stale };
}

/** Cash dividends per share paid since a date (for total-return calculation). */
export async function getDividends(symbol: string, since: string) {
  const p1 = Math.floor(Date.parse(since) / 1000);
  const r = await cached(`yahoo:div:${symbol}:${since}`, 86400, async () => {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${Math.floor(Date.now() / 1000)}&interval=1mo&events=div`, { 'User-Agent': 'Mozilla/5.0' });
    const divs = json?.chart?.result?.[0]?.events?.dividends || {};
    return Object.values(divs).map((d: any) => ({ date: new Date(d.date * 1000).toISOString().slice(0, 10), amount: (d.amount as number) * minorBySuffix(symbol) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  });
  return r.data;
}

// ───────────────────────── SEC EDGAR fundamentals ─────────────────────────
const SEC_HEADERS = { 'User-Agent': USER_AGENT };

async function secCik(ticker: string) {
  const r = await cached('sec:tickers', 7 * 86400, async () => {
    const json = await fetchJson('https://www.sec.gov/files/company_tickers.json', SEC_HEADERS);
    const map: Record<string, number> = {};
    for (const v of Object.values<any>(json)) map[String(v.ticker).toUpperCase()] = v.cik_str;
    return map;
  });
  return r.data[ticker.toUpperCase()];
}

/** What the financials section (function FUND) reads from a company's filings. */
export const CONCEPTS: { key: string; label: string; names: string[]; kind: 'flow' | 'stock' }[] = [
  { key: 'revenue', label: 'Revenue', kind: 'flow', names: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'Revenue', 'RevenueFromContractsWithCustomers'] },
  { key: 'operatingIncome', label: 'Operating income', kind: 'flow', names: ['OperatingIncomeLoss', 'ProfitLossFromOperatingActivities'] },
  { key: 'netIncome', label: 'Net income (to parent)', kind: 'flow', names: ['NetIncomeLoss', 'ProfitLossAttributableToOwnersOfParent'] },
  { key: 'operatingCashFlow', label: 'Operating cash flow', kind: 'flow', names: ['NetCashProvidedByUsedInOperatingActivities', 'CashFlowsFromUsedInOperatingActivities'] },
  { key: 'capex', label: 'Capital expenditure', kind: 'flow', names: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'] },
  { key: 'dna', label: 'Depreciation & amortization', kind: 'flow', names: ['DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'DepreciationAmortizationAndAccretionNet', 'DepreciationAndAmortisationExpense'] },
  { key: 'cash', label: 'Cash & equivalents', kind: 'stock', names: ['CashAndCashEquivalentsAtCarryingValue', 'CashAndCashEquivalents'] },
  { key: 'debt', label: 'Long-term debt', kind: 'stock', names: ['LongTermDebt', 'LongTermDebtNoncurrent', 'LongtermBorrowings', 'NoncurrentPortionOfNoncurrentBorrowings'] },
  { key: 'equity', label: "Shareholders' equity", kind: 'stock', names: ['StockholdersEquity', 'EquityAttributableToOwnersOfParent'] },
];

export async function secFundamentals(ticker: string) {
  const cik = await secCik(ticker);
  if (!cik) return null;
  const r = await cached(`sec:facts:${cik}`, 86400, async () => {
    const cik10 = String(cik).padStart(10, '0');
    const json = await fetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`, SEC_HEADERS, 40000);
    const facts = json.facts || {};
    const annualForms = new Set(['10-K', '20-F', '40-F', '10-K/A', '20-F/A']);
    const metrics: Record<string, { label: string; unit: string; concept: string; values: { fy: string; end: string; value: number; form: string; filed: string }[] }> = {};
    for (const c of CONCEPTS) {
      let best: any = null;
      for (const tax of ['us-gaap', 'ifrs-full']) {
        for (const name of c.names) {
          const node = facts[tax]?.[name];
          if (!node) continue;
          const unit = Object.keys(node.units)[0];
          const rows = (node.units[unit] as any[]).filter((x) => annualForms.has(x.form) && (c.kind === 'stock' || (x.start && (Date.parse(x.end) - Date.parse(x.start)) / 86400_000 > 330)));
          if (!rows.length) continue;
          const byEnd = new Map<string, any>();
          for (const x of rows) { const prev = byEnd.get(x.end); if (!prev || x.filed > prev.filed) byEnd.set(x.end, x); }
          const values = [...byEnd.values()].sort((a, b) => a.end.localeCompare(b.end)).slice(-6)
            .map((x) => ({ fy: x.end.slice(0, 4), end: x.end, value: x.val, form: x.form, filed: x.filed }));
          if (!best || values[values.length - 1].end > best.values[best.values.length - 1].end) best = { label: c.label, unit, concept: `${tax}:${name}`, values };
        }
      }
      if (best) metrics[c.key] = best;
    }
    const sharesNode = facts.dei?.EntityCommonStockSharesOutstanding?.units?.shares as any[] | undefined;
    const sharesLatest = sharesNode?.sort((a, b) => a.end.localeCompare(b.end)).at(-1);
    return {
      cik: String(cik), entityName: json.entityName as string, metrics,
      sharesOutstanding: sharesLatest ? { value: sharesLatest.val as number, asOf: sharesLatest.end as string, form: sharesLatest.form as string } : null,
      sourceId: 'sec-edgar',
    };
  });
  return { ...r.data, fetchedAt: r.fetchedAt, stale: r.stale };
}

// ───────────────────────── GDELT news (throttled) ─────────────────────────
let gdeltChain: Promise<unknown> = Promise.resolve();
let gdeltNext = 0;
const NEWS_TOPICS: Record<string, string> = {
  all: '',
  economy: '(economy OR inflation OR GDP OR "central bank" OR budget OR tariff)',
  politics: '(election OR parliament OR minister OR president OR government OR party)',
  markets: '(stocks OR shares OR bonds OR earnings OR investors OR prices)',
  geopolitics: '(sanctions OR military OR diplomacy OR summit OR treaty OR conflict)',
};

const decodeXml = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

export interface NewsArticle { title: string; url: string; domain: string; date: string; publisher?: string; }

/** Headlines: Google News RSS (personal feed-reader use) first, GDELT as a fallback. */
export async function getNews(query: string, topic = 'all'): Promise<{ data: NewsArticle[]; fetchedAt: string; stale: boolean; sourceId: string }> {
  const extra = NEWS_TOPICS[topic] ?? '';
  try {
    const q = `"${query.replace(/"/g, '')}" ${extra} when:21d`.trim();
    const r = await cached(`gnews:${q}`, 3600, async () => {
      const xml = await fetchText(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`);
      return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 15).map(([, item]) => {
        const get = (tag: string) => decodeXml(item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] || '');
        const publisher = get('source');
        const srcUrl = item.match(/<source url="([^"]+)"/)?.[1] || '';
        let title = get('title');
        if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3));
        const pub = get('pubDate');
        return { title, url: get('link'), publisher, domain: srcUrl ? new URL(srcUrl).hostname.replace(/^www\./, '') : publisher, date: pub ? new Date(pub).toISOString().slice(0, 10) : '' };
      });
    });
    if (r.data.length) return { ...r, sourceId: 'google-news' };
  } catch { /* fall through to GDELT */ }
  const r = await getGdelt(query, extra);
  return { ...r, sourceId: 'gdelt' };
}

async function getGdelt(query: string, extra: string) {
  const q = `"${query.replace(/"/g, '')}" ${extra} sourcelang:english`.trim();
  return cached(`gdelt:${q}`, 2 * 3600, () => {
    const job = gdeltChain.then(async () => {
      const wait = gdeltNext - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      gdeltNext = Date.now() + 6000;
      const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=15&sort=datedesc&timespan=21d`;
      const json = await fetchJson(url, {}, 25000);
      return ((json?.articles || []) as any[]).map((a): NewsArticle => ({
        title: a.title as string, url: a.url as string, domain: a.domain as string,
        date: `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}`,
      }));
    });
    gdeltChain = job.catch(() => {});
    return job;
  });
}
