// Country risk inputs (function RISK, page /risk, profile section "risk"): for every country, the
// inputs a risk analyst starts from, side by side, each with its own source, date and scale, and
// never merged into a score:
//   • governance: the six Worldwide Governance Indicators (World Bank, source 3) with their 90%
//     margins and the change over five years (server/providers.ts wbIndicatorAll, shared with the
//     map's indicator layers);
//   • democracy: V-Dem's Electoral Democracy Index, read here from Our World in Data's grapher CSV
//     (the only data this module fetches itself; cache prefix `owid`, weekly);
//   • from the terminal's other modules, never fetched again: reported unrest and coup attempts
//     (server/unrest.ts), ongoing armed conflicts (the knowledge web, server/augment.ts), sanctions
//     programmes aimed at the country (server/sanctions.ts), travel advice (server/travelAdvice.ts),
//     Orange and Red disaster alerts going on now (server/hazards.ts), the next national election
//     within 12 months (the web's election events), the head of government's time in office
//     (server/leaders.ts) and the IMF's figures for this year (server/markets.ts).
// The optional "flagged inputs" count and its rules are in shared/risk.ts and server/riskParse.ts.
// Map: the WGI estimate layers (`wb:GOV_WGI_*.EST`, the catalog's own ids) carry each country's
// margin, and `vdem` colours countries by the democracy index.
//
// Keeping itself current, with nobody looking (RISK_JOB, riskRefresh, startRisk, which registers the
// job with the scheduler in server/schedule.ts): both of this module's own sources publish once a
// year. Every 6 hours the job asks each for the date of its latest edition (the World Bank's record
// of source 3, a few hundred bytes; Our World in Data's chart metadata, about 6 KB), downloads the
// figures only when that date moves (and once a week as a backstop), and records each new edition
// once as a change of kind `governance`. The other inputs are kept current by their own modules and
// read from those modules each time the rows are built (at most 30 seconds old, and rebuilt after
// any live update), never copied into a store here.
import crypto from 'node:crypto';
import type express from 'express';
import { cached, fetchJson, fetchText, nameProvider, providerHealth } from './cache.js';
import { registerJob, jobStatus, schedulerStarted, raceTimeout, maxAgeSecOf } from './schedule.js';
import { registerLayer } from './mapRegistry.js';
import { publish, publishRun, streamStatus } from './live.js';
import { wbIndicatorAll, wbSourceInfo, WB_MIN_VALUES, type WbReadOpts } from './providers.js';
import { imfIndicator, imfEdition } from './markets.js';
import { rsuiData, coupData } from './unrest.js';
import * as UP from './unrestParse.js';
import { COW_ISO3 } from './data/cowCodes.js';
import { allViews, govStatus, travelReady, GOVS, type Gov } from './travelAdvice.js';
import { hazardState, StillLoading } from './hazards.js';
import * as HP from './hazardParse.js';
import { sanctionsFor, sanctionsStatus, LIST_IDS } from './sanctions.js';
import { worldView } from './leaders.js';
import { liveStatus } from './augment.js';
import { kvGet, kvSet, recordChange, registerChangeKind } from './changes.js';
import { byIso3, getEntity, listByType, relsOfType } from './graph.js';
import { INTENSITY } from './worldEvents.js';
import { addDays, daysBetween } from '../shared/leaders.js';
import * as S from '../shared/risk.js';
import * as P from './riskParse.js';

const DAY = 86400;
const plain = (what: string, e: unknown) => `${what} could not be read: ${String((e as any)?.message || e).slice(0, 200)}`;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const oldestOf = (xs: (string | undefined)[]) => xs.filter(Boolean).sort()[0] as string | undefined;

// ───────────────────────── V-Dem through Our World in Data ─────────────────────────
export const OWID_CHART = 'https://ourworldindata.org/grapher/electoral-democracy-index';
export const VDEM_COLUMN = 'electdem_vdem__estimate_best';
const OWID_QUERY = '?v=1&csvType=full&useColumnShortNames=true';
export const VDEM_CSV_URL = `${OWID_CHART}.csv${OWID_QUERY}`;
export const VDEM_META_URL = `${OWID_CHART}.metadata.json${OWID_QUERY}`;
/** v1: values from 2000, parts rated on their own, the chart's metadata. */
export const VDEM_KEY = 'owid:vdem-edi:v1';
/** The chart's metadata on its own: what the job asks each round for the date of OWID's last update. */
export const VDEM_META_KEY = 'owid:vdem-edi:meta:v1';
/** A CSV with fewer countries than this is not V-Dem's list (about 175 have ISO codes): the last good
 *  copy stays. The checks lower it for their trimmed copy. */
export const VDEM_LIMITS = { minCountries: 150 };
export interface VdemPayload extends Omit<P.OwidSeries, 'skipped'> { skipped: P.OwidSeries['skipped']; skippedCount: number; meta: P.OwidMeta; chartUrl: string }
/** How a read treats the copy it finds: `ttlSec` replaces the copy's lifetime (0 reads at once) and
 *  `grace` 0 waits for the answer instead of serving an expired copy while it refreshes. */
export interface ReadOpts { ttlSec?: number; grace?: number }
/** The chart's metadata (and OWID's full metadata for the V-Dem version when the citation does not
 *  state it). */
async function readVdemMeta(): Promise<P.OwidMeta> {
  const meta = P.parseOwidMeta(await fetchJson(VDEM_META_URL, {}, 30_000), VDEM_COLUMN);
  if (!meta.version && meta.fullMetadata) { try { meta.version = P.versionOf(await fetchJson(meta.fullMetadata, {}, 30_000)); } catch { /* the version stays unstated */ } }
  return meta;
}
/** The index, kept a week: the chart's CSV, with the metadata read at the same time. */
export const vdemData = (o: ReadOpts = {}) => cached<VdemPayload>(VDEM_KEY, o.ttlSec ?? 7 * DAY, async () => {
  const [csv, meta] = await Promise.all([fetchText(VDEM_CSV_URL, {}, 90_000), readVdemMeta()]);
  const series = P.parseOwidCsv(csv, { column: VDEM_COLUMN, minYear: 2000, range: [0, 1] });
  const n = Object.keys(series.byIso).length;
  if (n < VDEM_LIMITS.minCountries) throw new Error(`The chart’s CSV held ${n} countr${n === 1 ? 'y' : 'ies'} with a country code: too few to be V-Dem’s list (about 175), so it is not used`);
  return { ...series, skipped: series.skipped.slice(0, 40), skippedCount: series.skipped.length, meta, chartUrl: OWID_CHART };
}, { grace: o.grace });
/** The chart's metadata alone (about 6 KB), kept 6 hours: the date of OWID's last update, the next it
 *  announces and V-Dem's version. An answer without the date of the last update is not used. */
export const vdemMeta = (o: ReadOpts = {}) => cached<P.OwidMeta>(VDEM_META_KEY, o.ttlSec ?? 6 * 3600, async () => {
  const meta = await readVdemMeta();
  if (!meta.lastUpdated) throw new Error('Our World in Data’s metadata for the chart gives no date of its last update');
  return meta;
}, { grace: o.grace });
nameProvider('owid', 'Our World in Data grapher (V-Dem Electoral Democracy Index)', S.VDEM.sourceId);

// ───────────────────────── Gathering the inputs ─────────────────────────
type Val = { value: number; period: string };
/** The World Bank's codes the terminal knows by another: Kosovo. */
const WB_ISO: Record<string, string> = { XKX: 'UNK' };
const keyed = (values: Record<string, Val>) => { const o: Record<string, Val> = {}; for (const [iso, v] of Object.entries(values)) o[WB_ISO[iso] || iso] = v; return o; };
const maxPeriod = (values: Record<string, Val>) => Object.values(values).map((v) => v.period).sort().at(-1);

/** An all-country answer with fewer economies than this is not the whole series (the WGI cover
 *  about 214): it is refused and the last good copy stays. The same floor as the World Bank reader's
 *  own for the database (WB_MIN_VALUES), which holds any other reader of these cache keys to it. The
 *  checks lower both for their trimmed copy. */
export const WGI_LIMITS = { minCountries: WB_MIN_VALUES[S.WGI_SOURCE] };
/** How long a copy of the series is kept. The job checks the World Bank's edition every 6 hours and
 *  reads the series again as soon as it moves, so a copy of the current edition is good for a week
 *  (then read again, as a backstop for corrections made without a new date). */
const WGI_COPY_SEC = 7 * DAY;
type WbRead = (code: string, year?: string) => ReturnType<typeof wbIndicatorAll>;
/** Pages and map layers: the copy held (a week; an older one is served while it refreshes). */
const viewRead: WbRead = (code, year) => wbIndicatorAll(code, year, S.WGI_SOURCE, { ttlSec: WGI_COPY_SEC, minValues: WGI_LIMITS.minCountries });
/** The job: waits for any download it starts (grace 0), and reads a copy again at once when it is of an
 *  older edition than the one the World Bank now gives and was read before that edition's date or at
 *  least `minAgeMs` ago (P.needsNewEdition). */
function jobRead(edition: string | undefined, now: number, minAgeMs: number): WbRead {
  const base: WbReadOpts = { ttlSec: WGI_COPY_SEC, grace: 0, minValues: WGI_LIMITS.minCountries };
  return async (code, year) => {
    const r = await wbIndicatorAll(code, year, S.WGI_SOURCE, base);
    if (!r.stale && P.needsNewEdition(r.data.lastUpdated, edition, r.fetchedAt, now, minAgeMs)) return wbIndicatorAll(code, year, S.WGI_SOURCE, { ...base, ttlSec: 0 });
    return r;
  };
}
interface WgiCopy { code: string; year?: string; fetchedAt: string; stale: boolean; lastUpdated?: string }
interface WgiDimData { year?: string; prevYear?: string; est: Record<string, Val>; se: Record<string, Val>; prev: Record<string, Val>; prevSe: Record<string, Val>; lastUpdated?: string; fetchedAt?: string; stale: boolean; seError?: string; prevError?: string; copies: WgiCopy[]; errors: string[] }
/** One dimension for every country: the latest estimates and standard errors (each country's most
 *  recent year), and both for the year five years before the newest. */
async function wgiDim(w: S.WgiDim, read: WbRead = viewRead): Promise<WgiDimData> {
  const [est, se] = await Promise.allSettled([read(w.est), read(w.se)]);
  if (est.status === 'rejected') throw est.reason;
  const estV = keyed(est.value.data.values);
  const year = maxPeriod(estV);
  const prevYear = year ? String(Number(year) - S.CHANGE_YEARS) : undefined;
  const [prev, prevSe] = prevYear ? await Promise.allSettled([read(w.est, prevYear), read(w.se, prevYear)]) : [];
  const ok = <T>(r: PromiseSettledResult<T> | undefined) => (r?.status === 'fulfilled' ? r.value : undefined);
  const parts: [string, string | undefined, PromiseSettledResult<Awaited<ReturnType<WbRead>>> | undefined][] = [[w.est, undefined, est], [w.se, undefined, se], [w.est, prevYear, prev], [w.se, prevYear, prevSe]];
  const copies: WgiCopy[] = parts.flatMap(([code, y, r]) => (r?.status === 'fulfilled' ? [{ code, ...(y ? { year: y } : {}), fetchedAt: r.value.fetchedAt, stale: r.value.stale, lastUpdated: r.value.data.lastUpdated }] : []));
  return {
    year, prevYear, est: estV, se: ok(se) ? keyed(ok(se)!.data.values) : {}, prev: ok(prev) ? keyed(ok(prev)!.data.values) : {}, prevSe: ok(prevSe) ? keyed(ok(prevSe)!.data.values) : {},
    lastUpdated: est.value.data.lastUpdated, fetchedAt: oldestOf(copies.map((p) => p.fetchedAt)), stale: copies.some((p) => p.stale),
    seError: se.status === 'rejected' ? plain('The standard errors', se.reason) : undefined,
    prevError: prev?.status === 'rejected' ? plain(`The ${prevYear} estimates`, prev.reason) : undefined,
    copies, errors: parts.flatMap(([code, y, r]) => (r?.status === 'rejected' ? [plain(`${code}${y ? ` for ${y}` : ''}`, r.reason)] : [])),
  };
}

/** One input, gathered: its data with when it was retrieved, still loading, or not available. */
type Part<T> = { ok: true; data: T; fetchedAt?: string; stale?: boolean; note?: string } | { ok: false; loading?: boolean; error: string };
const fail = (what: string, e: unknown): Part<never> => (e instanceof StillLoading ? { ok: false, loading: true, error: e.message } : { ok: false, error: plain(what, e) });

interface ConflictsData { by: Map<string, S.ConflictItem[]>; count: number }
function conflictsPart(): Part<ConflictsData> {
  const st = liveStatus.conflicts;
  // The list's own rows only. A war inside a listed conflict (kind 'theatre', from the war sides)
  // carries its row's band (deaths a year), so counting it too would count one war's deaths several
  // times and list them twice for a country.
  const events = listByType('event').filter((x) => x.attrs?.category === 'conflict' && x.attrs?.status === 'ongoing' && x.attrs?.kind !== 'theatre');
  if (!events.length && !st) return { ok: false, loading: true, error: 'The list of ongoing armed conflicts is still loading.' };
  if (!events.length && st && !st.ok) return { ok: false, error: `The list of ongoing armed conflicts could not be read: ${st.detail}` };
  const by = new Map<string, S.ConflictItem[]>();
  for (const e of events) {
    const k = String(e.attrs?.intensity) as keyof typeof INTENSITY; const def = INTENSITY[k];
    for (const r of relsOfType(e.id, 'affects', 'out')) {
      const c = getEntity(r.to); if (c?.type !== 'country' || !c.iso3) continue;
      const list = by.get(c.iso3) || by.set(c.iso3, []).get(c.iso3)!;
      if (!list.some((x) => x.id === e.id)) list.push({ id: e.id, name: e.name, intensity: k, label: def?.label || k, rank: def?.rank || 0 });
    }
  }
  for (const l of by.values()) l.sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name));
  return { ok: true, data: { by, count: events.length }, fetchedAt: st?.fetchedAt || st?.at, stale: !!st?.stale || (!!st && !st.ok) };
}

interface ElectionsData { by: Map<string, S.ElectionCell> }
function electionsPart(now: number): Part<ElectionsData> {
  const st = liveStatus.elections;
  const today = new Date(now).toISOString().slice(0, 10); const until = addDays(today, 365);
  const by = new Map<string, S.ElectionCell>(); let any = false;
  for (const e of listByType('event')) {
    if (e.attrs?.category !== 'election') continue;
    any = true;
    if (e.attrs?.scope && e.attrs.scope !== 'national') continue;
    // A referendum or plebiscite is a national vote, not an election: the column says "election".
    if (/\b(referendum|plebiscite)\b/i.test(`${e.attrs?.office || ''} ${e.name}`)) continue;
    const date = String(e.attrs?.date || '').slice(0, 10);
    // A vote held over several days (India's general elections) counts until its last day, as on the map's election layer.
    const end = /^\d{4}-\d{2}-\d{2}/.test(String(e.attrs?.endDate || '')) && String(e.attrs.endDate).slice(0, 10) > date ? String(e.attrs.endDate).slice(0, 10) : undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (end || date) < today || date > until) continue;
    for (const r of relsOfType(e.id, 'affects', 'out')) {
      const c = getEntity(r.to); if (c?.type !== 'country' || !c.iso3) continue;
      const had = by.get(c.iso3);
      if (!had || date < had.date) by.set(c.iso3, { date, ...(end ? { endDate: end } : {}), ...(date < today ? { underway: true } : {}), name: e.name, id: e.id, office: e.attrs?.office, sourceId: r.sourceId || e.sources?.[0] || 'wikipedia-elections', days: Math.max(0, daysBetween(today, date) ?? 0) });
    }
  }
  // Until Wikipedia's calendar is in, only the hand-checked elections are held: "none listed" would mislead.
  if (!st) return { ok: false, loading: true, error: 'The election calendar is still loading.' };
  return { ok: true, data: { by }, fetchedAt: st.fetchedAt || st.at, stale: !!st.stale || !st.ok,
    note: st.ok ? undefined : `Wikipedia’s electoral calendar could not be read (${String(st.detail).slice(0, 120)}): only elections held before, or hand-checked, are listed.${any ? '' : ' None is held.'}` };
}

function sanctionsPart(): Part<{ unread: S.Imposer[] }> {
  const st = sanctionsStatus();
  if (!st) return { ok: false, loading: true, error: 'The sanctions lists are still loading.' };
  const read = LIST_IDS.filter((l) => st.lists[l]?.fetchedAt);
  if (!read.length) return { ok: false, error: `None of the sanctions lists could be read (${LIST_IDS.map((l) => `${l}: ${st.lists[l]?.error || 'no answer'}`).join('; ').slice(0, 200)})` };
  return { ok: true, data: { unread: LIST_IDS.filter((l) => !st.lists[l]?.fetchedAt) as S.Imposer[] }, fetchedAt: oldestOf(read.map((l) => st.lists[l]?.fetchedAt)), stale: read.some((l) => st.lists[l]?.stale) };
}

function travelPart(): Part<{ views: Map<string, ReturnType<typeof allViews>[number]>; unread: string[]; govs: string[] }> {
  if (!travelReady()) return { ok: false, loading: true, error: 'Travel advice is still loading.' };
  const gs = govStatus().filter((g) => g.enabled);
  const read = gs.filter((g) => g.fetchedAt);
  if (!read.length) return { ok: false, error: `No government’s travel advice could be read (${gs.map((g) => `${g.short}: ${g.error || 'no answer'}`).join('; ').slice(0, 200)})` };
  return { ok: true, data: { views: new Map(allViews().map((v) => [v.iso3, v])), unread: gs.filter((g) => !g.fetchedAt).map((g) => g.short), govs: read.map((g) => g.short) },
    fetchedAt: oldestOf(read.map((g) => g.fetchedAt)), stale: read.some((g) => g.stale) };
}

async function hazardsPart(now: number, waitMs: number): Promise<Part<{ by: Map<string, S.HazardItem[]>; complete: boolean; mode: string }>> {
  try {
    const s = await hazardState(waitMs);
    const by = new Map<string, S.HazardItem[]>();
    for (const e of s.events) {
      if (e.level === 'Green' || !HP.isOngoing(e, now)) continue;
      const item: S.HazardItem = { id: e.id, level: e.level, title: HP.displayTitle(e), place: HP.placeText(e, 2), dates: HP.dateText(e, now), from: e.from, url: e.url };
      for (const iso of e.countries) (by.get(iso) || by.set(iso, []).get(iso)!).push(item);
    }
    for (const l of by.values()) l.sort((a, b) => (a.level === b.level ? b.from.localeCompare(a.from) : a.level === 'Red' ? -1 : 1));
    // "None now" is said only when GDACS's list of Orange and Red alerts is in hand in full.
    return { ok: true, data: { by, complete: s.mode === 'api' && s.parts.orangeRed, mode: s.mode }, fetchedAt: s.fetchedAt, stale: s.stale };
  } catch (e) { return fail('Disaster alerts', e); }
}

function leadersPart(): Part<{ by: Map<string, S.TenureCell>; partial: boolean }> {
  const v = worldView(liveStatus.leaders);
  if ('error' in v) return { ok: false, loading: true, error: String(v.error) };
  const by = new Map<string, S.TenureCell>();
  // The head of government: the holder of that office, or the person who heads state and government
  // at once (a president in a presidential system). Rows come longest in office first.
  for (const h of v.holders) {
    if (h.office === 'hos') continue;
    if (by.has(h.country.iso3) && by.get(h.country.iso3)!.both) continue;
    if (by.has(h.country.iso3) && h.office !== 'both') continue;
    by.set(h.country.iso3, { name: h.person.name, id: h.person.id, role: h.role, since: h.spellStart || h.since, days: h.days, approx: h.approx, acting: h.acting, sourceId: h.sourceId, both: h.office === 'both' });
  }
  // Wikidata not read and no earlier copy held: only the hand-checked holders are in, so a country
  // without one is not known to have none.
  const partial = !!v.unavailable && !v.fetchedAt;
  return { ok: true, data: { by, partial }, fetchedAt: v.fetchedAt, stale: !!v.stale || !!v.unavailable, note: v.unavailable ? `Wikidata could not be read (${String(v.unavailable).slice(0, 120)}); ${partial ? 'only the hand-checked holders are in' : 'the holders it gave at its last load are in use, with the hand-checked ones'}.` : undefined };
}

async function imfPart(year: string): Promise<Record<S.ImfKey, Part<Record<string, number>>> & { edition?: string }> {
  const settled = await Promise.allSettled(S.IMF_CODES.map((c) => imfIndicator(c.code)));
  const out: any = {};
  S.IMF_CODES.forEach((c, i) => {
    const s = settled[i];
    out[c.key] = s.status === 'fulfilled'
      ? { ok: true, data: Object.fromEntries(Object.entries(s.value.data).filter(([, ys]) => ys[year] != null).map(([iso, ys]) => [iso, ys[year]])), fetchedAt: s.value.fetchedAt, stale: s.value.stale }
      : fail(`The IMF’s ${c.label.toLowerCase()}`, s.reason);
  });
  out.edition = (await imfEdition()).source;
  return out;
}

/** Settle within `ms`, or say it has not: the promise goes on, and lands in the cache for next time.
 *  The race is the scheduler's raceTimeout (a pause, never a refresh). */
const within = <T>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> =>
  raceTimeout(p.then((value) => ({ done: true as const, value })), ms, () => ({ done: false as const }));
/** Inputs that were still loading when a page asked: when they land, open pages are told to ask again. */
const late = new Set<string>();
function tellWhenDone(key: string, p: Promise<unknown>) {
  if (late.has(key)) return;
  late.add(key);
  void p.then(() => publish('risk'), () => publish('risk')).finally(() => late.delete(key));
}

export interface World {
  at: string; now: number; year: string;
  wgi: Record<S.WgiKey, Part<WgiDimData>>;
  vdem: Part<VdemPayload>;
  rsui: Part<UP.RsuiData & { latest?: string }>; coups: Part<Awaited<ReturnType<typeof coupData>>['data']>;
  conflicts: Part<ConflictsData>; sanctions: ReturnType<typeof sanctionsPart>; travel: ReturnType<typeof travelPart>;
  hazards: Awaited<ReturnType<typeof hazardsPart>>; elections: Part<ElectionsData>; leaders: ReturnType<typeof leadersPart>;
  imf: Awaited<ReturnType<typeof imfPart>>;
}
/** Every input for every country, from what the modules hold and the cache. Inputs not in hand
 *  within `budgetMs` are reported as loading and finish in the background. */
export async function gatherWorld(o: { now?: number; budgetMs?: number } = {}): Promise<World> {
  const now = o.now ?? Date.now(); const budget = o.budgetMs ?? 12_000;
  const year = String(new Date(now).getUTCFullYear());
  const timed = async <T>(key: string, what: string, p: Promise<Part<T>>): Promise<Part<T>> => {
    try {
      const r = await within(p, budget);
      if (r.done) return r.value;
      tellWhenDone(key, p);
      return { ok: false, loading: true, error: `${what} ${what.endsWith('s') ? 'are' : 'is'} still loading: the page updates when ${what.endsWith('s') ? 'they arrive' : 'it arrives'}.` };
    } catch (e) { return fail(what, e); }
  };
  const asPart = <T>(p: Promise<{ data: T; fetchedAt: string; stale: boolean }>) => p.then((r): Part<T> => ({ ok: true, data: r.data, fetchedAt: r.fetchedAt, stale: r.stale }));
  const [wgiList, vdem, rsui, coups, hazards, imf] = await Promise.all([
    Promise.all(S.WGI.map((w) => timed(`wgi:${w.key}`, `The World Bank’s ${w.label.toLowerCase()} estimates`, wgiDim(w).then((d): Part<WgiDimData> => ({ ok: true, data: d, fetchedAt: d.fetchedAt, stale: d.stale }))))),
    timed('vdem', 'V-Dem’s index', asPart(vdemData())),
    timed('rsui', 'The IMF’s unrest index', asPart(rsuiData())),
    timed('coups', 'The coup list', asPart(coupData())),
    hazardsPart(now, Math.min(budget, 3000)),
    (async () => { const p = imfPart(year); const r = await within(p, budget); if (r.done) return r.value; tellWhenDone('imf', p); return null; })(),
  ]);
  const imfLoading = (): Part<never> => ({ ok: false, loading: true, error: 'The IMF figures are still loading: the page updates when they arrive.' });
  return {
    at: new Date().toISOString(), now, year,
    wgi: Object.fromEntries(S.WGI.map((w, i) => [w.key, wgiList[i]])) as World['wgi'],
    vdem, rsui, coups, hazards,
    conflicts: conflictsPart(), sanctions: sanctionsPart(), travel: travelPart(), elections: electionsPart(now), leaders: leadersPart(),
    imf: imf || ({ debt: imfLoading(), inflation: imfLoading(), ca: imfLoading() } as World['imf']),
  };
}

// ───────────────────────── One row per country ─────────────────────────
/** A part V-Dem rates on its own, as a sentence names it: "Gaza", "the West Bank", "Somaliland". */
const partWords = (name: string) => ({ 'Palestine/Gaza': 'Gaza', 'Palestine/West Bank': 'the West Bank' } as Record<string, string>)[name] || name;
const coupIndex = (rows: UP.CoupRow[]) => { const m = new Map<string, UP.CoupRow[]>(); for (const r of rows) if (r.iso3 && !r.was) (m.get(r.iso3) || m.set(r.iso3, []).get(r.iso3)!).push(r); return m; };
const TIER_KEY: Record<number, string> = { 4: 'all', 3: 'essential', 2: 'caution', 1: 'normal' };

/** The rows of the world table, built from a gathered World. Missing stays missing: null, with the
 *  country's own reason in `why` (not covered, not listed); an input that could not be read at all is
 *  said once, in its column's status. */
export function buildRows(w: World): S.RiskRow[] {
  const coups = w.coups.ok ? coupIndex(w.coups.data.rows) : undefined;
  const coupSince = S.coupFlagSince(w.year);
  const ctx: P.FlagContext = { conflictsAt: w.conflicts.ok ? w.conflicts.fetchedAt : undefined, sanctionsAt: w.sanctions.ok ? w.sanctions.fetchedAt : undefined };
  const rows: S.RiskRow[] = [];
  for (const c of listByType('country')) {
    if (!c.iso3) continue;
    const iso = c.iso3; const why: Record<string, string> = {};
    // Governance
    const wgi: S.RiskRow['wgi'] = {};
    for (const d of S.WGI) {
      const p = w.wgi[d.key];
      if (!p.ok) continue;
      wgi[d.key] = P.wgiCell(p.data.est[iso], p.data.se[iso], p.data.prev[iso], p.data.prevSe[iso]);
      if (!wgi[d.key]) why[`wgi:${d.key}`] = 'not covered by the WGI';
    }
    // Democracy
    let vdem: S.VdemCell | null = null; let vdemParts: S.VdemPart[] | undefined;
    if (w.vdem.ok) {
      vdem = P.vdemCell(w.vdem.data.byIso[iso]);
      const parts = w.vdem.data.parts[iso];
      if (parts?.length) vdemParts = parts.map((x) => { const y = Object.keys(x.byYear).sort().at(-1)!; return { name: x.name, v: x.byYear[y], y }; });
      if (!vdem) why.vdem = vdemParts ? `V-Dem rates ${vdemParts.map((x) => partWords(x.name)).join(' and ')} separately` : 'not covered by V-Dem';
    }
    // Unrest
    let unrest: S.UnrestCell | null = null;
    if (w.rsui.ok) {
      const u = UP.countryUnrest(w.rsui.data, iso, 12);
      if (u?.latest) unrest = { month: u.latest.month, v: r1(u.latest.value), flagged: u.flagged.map((f) => ({ month: f.month, provisional: f.provisional })), behind: u.behind, newest: w.rsui.data.latest! };
      else why.unrest = 'not in the IMF’s index';
    }
    // Coups
    let coupCell: S.CoupCell | null = null;
    if (coups) {
      const own = (coups.get(iso) || []).slice().sort(UP.byDateDesc);
      if (COW_ISO3.has(iso) || own.length) {
        const since = own.filter((x) => x.date >= '2000');
        coupCell = { since: 2000, ...UP.coupCounts(since), ...(own[0] ? { last: { date: own[0].date, outcome: own[0].outcome } } : {}),
          recentSuccessful: own.filter((x) => x.outcome === 'successful' && x.date >= coupSince.slice(0, x.date.length)).map((x) => x.date) };
      } else why.coups = 'not a state the coup list covers';
    }
    // Conflicts
    let conflicts: S.ConflictCell | null = null;
    if (w.conflicts.ok) { const items = w.conflicts.data.by.get(iso) || []; conflicts = { n: items.length, top: items[0], items: items.slice(0, 6) }; }
    // Sanctions
    let sanctions: S.SanctionsCell | null = null;
    if (w.sanctions.ok) {
      const progs = (sanctionsFor(iso)?.programmes || []).filter((p) => p.targeted);
      const by: S.SanctionsCell['by'] = {};
      for (const p of progs) (by[p.list as S.Imposer] ||= []).push(p.program);
      sanctions = { n: progs.length, by, unread: w.sanctions.data.unread };
    }
    // Travel advice
    let travel: S.TravelCell | null = null;
    if (w.travel.ok) {
      const v = w.travel.data.views.get(iso);
      if (v?.highest) {
        const advice: S.TravelAdviceItem[] = (Object.keys(v.advice) as Gov[]).map((g) => {
          const a = v.advice[g]!;
          return { gov: g, short: GOVS[g].short, words: a.words, tier: a.tier, ...(a.parts ? { parts: a.parts.words, partsTier: a.parts.tier } : {}), updated: a.updated, url: a.url, sourceId: a.sourceId };
        });
        const any = v.highestAny && v.highestAny.tier > v.highest.tier ? v.highestAny : undefined;
        travel = { tier: v.highest.tier, key: TIER_KEY[v.highest.tier] || v.highest.key, label: v.highest.label, govs: v.highest.govs, ...(any ? { anyTier: any.tier, anyLabel: any.label } : {}), advice, against: advice.filter((a) => a.tier === 4).map((a) => a.gov) };
      } else why.travel = `no government the terminal reads (${w.travel.data.govs.join(', ')}) lists advice for it`;
    }
    // Disasters
    let hazards: S.HazardCell | null = null;
    if (w.hazards.ok) {
      const items = w.hazards.data.by.get(iso) || [];
      if (items.length || w.hazards.data.complete) hazards = { n: items.length, red: items.filter((x) => x.level === 'Red').length, orange: items.filter((x) => x.level === 'Orange').length, items: items.slice(0, 4) };
      else why.hazards = 'GDACS’s list of Orange and Red alerts is not in hand in full, so “none” cannot be said';
    }
    // Election, head of government
    const election = w.elections.ok ? w.elections.data.by.get(iso) || null : null;
    if (w.elections.ok && !election) why.election = 'none listed in the next 12 months';
    const tenure = w.leaders.ok ? w.leaders.data.by.get(iso) || null : null;
    if (w.leaders.ok && !tenure) why.tenure = w.leaders.data.partial ? 'not among the hand-checked holders, and Wikidata, which lists the others, could not be read yet' : 'no head of government recorded';
    // IMF
    const imf: S.RiskRow['imf'] = {};
    for (const k of S.IMF_CODES) {
      const p = w.imf[k.key];
      if (!p.ok) continue;
      const v = p.data[iso];
      imf[k.key] = v != null ? { v: r2(v), y: w.year } : null;
      if (v == null) why[`imf:${k.key}`] = `no IMF figure for ${w.year}`;
    }
    const row: Omit<S.RiskRow, 'flags'> = {
      iso3: iso, id: c.id, name: c.name, flag: c.flag, region: c.attrs?.region, subregion: c.attrs?.subregion, independent: !!c.attrs?.independent,
      wgi, vdem, ...(vdemParts ? { vdemParts } : {}), unrest, coups: coupCell, conflicts, sanctions, travel, hazards, election, tenure, imf, why,
    };
    rows.push({ ...row, flags: P.flagsOf(row, ctx) });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** How each column's input stands: when it was read, the period it covers, and what it leaves out. */
export function inputStatus(w: World): Record<string, S.InputStatus> {
  const out: Record<string, S.InputStatus> = {};
  const put = (id: string, p: Part<unknown>, extra: Partial<S.InputStatus> = {}) => {
    const col = S.columnById(id)!;
    out[id] = p.ok ? { id, ok: true, fetchedAt: p.fetchedAt, stale: !!p.stale, note: p.note, sourceIds: col.sourceIds, ...extra } : { id, ok: false, loading: !!p.loading, error: p.error, sourceIds: col.sourceIds, ...extra };
  };
  // The job's latest check of each annual source bears on the copy shown: the source lists a newer
  // edition (the copy is the one before), or the check could not reach the source (the copy cannot be
  // confirmed current); otherwise the copy is the latest edition, confirmed at that check.
  const job = riskStatus(); const checks = job.sources || {};
  const verdict = (src: SourceCheck | undefined, copyEdition: string | undefined, who: string): { stale?: true; unconfirmed?: true; checkedAt?: string; note?: string } => {
    const Who = who[0].toUpperCase() + who.slice(1);
    if (src?.edition && copyEdition && copyEdition < src.edition) return { stale: true, note: `${Who} lists an update of ${P.dateWords(src.edition)}; the copy in use is the edition of ${P.dateWords(copyEdition)}, and the terminal is reading the new one.` };
    const confirmed = src?.checkedAt && src.edition && src.edition === copyEdition ? { checkedAt: src.checkedAt } : {};
    if (src?.error) return { ...confirmed, stale: true, unconfirmed: true, note: `At its last check (${P.whenUtc(job.lastRunAt)}) the terminal could not reach ${who} to confirm that this is still the latest edition, and tries again soon: ${src.error.slice(0, 200)}` };
    return confirmed;
  };
  for (const d of S.WGI) {
    const p = w.wgi[d.key];
    if (!p.ok) { put(`wgi:${d.key}`, p); continue; }
    const v = verdict(checks.wgi, p.data.lastUpdated, 'the World Bank');
    put(`wgi:${d.key}`, p, { period: p.data.year, edition: p.data.lastUpdated, ...(v.checkedAt ? { checkedAt: v.checkedAt } : {}), ...(v.stale ? { stale: true } : {}), ...(v.unconfirmed && !p.stale ? { unconfirmed: true } : {}),
      note: [v.note, p.data.seError, p.data.prevError].filter(Boolean).join(' ') || undefined });
  }
  if (w.vdem.ok) {
    const m = w.vdem.data.meta; const v = verdict(checks.vdem, m.lastUpdated, 'Our World in Data'); const next = checks.vdem?.next || m.nextUpdate;
    put('vdem', w.vdem, {
      period: w.vdem.data.latest, edition: m.lastUpdated, ...(v.checkedAt ? { checkedAt: v.checkedAt } : {}), ...(v.stale ? { stale: true } : {}), ...(v.unconfirmed && !w.vdem.stale ? { unconfirmed: true } : {}),
      note: `${m.citation || S.VDEM.citation}${m.version ? `, V-Dem ${m.version}` : ''}${m.lastUpdated ? `; updated by Our World in Data on ${P.dateWords(m.lastUpdated)}${next ? `, next update expected ${P.dateWords(next)}` : ''}` : ''}.${v.note ? ` ${v.note}` : ''}`,
    });
  } else put('vdem', w.vdem);
  put('unrest', w.rsui, w.rsui.ok ? { period: w.rsui.data.latest } : {});
  put('coups', w.coups, w.coups.ok ? { period: w.coups.data.version, note: w.coups.data.file?.file ? `File ${w.coups.data.file.file}` : undefined } : {});
  put('conflicts', w.conflicts, w.conflicts.ok ? { note: `${w.conflicts.data.count} ongoing conflicts listed` } : {});
  put('sanctions', w.sanctions, w.sanctions.ok && w.sanctions.data.unread.length ? { note: `Not read: the ${w.sanctions.data.unread.join(', ')} list${w.sanctions.data.unread.length > 1 ? 's' : ''}` } : {});
  put('travel', w.travel, w.travel.ok ? { note: `${w.travel.data.govs.join(', ')}${w.travel.data.unread.length ? `; not read yet: ${w.travel.data.unread.join(', ')}` : ''}` } : {});
  put('hazards', w.hazards, w.hazards.ok && !w.hazards.data.complete ? { note: w.hazards.data.mode === 'rss' ? 'GDACS’s event search did not answer: alerts come from its RSS feeds, which can miss some.' : 'GDACS’s list of Orange and Red alerts may be incomplete.' } : {});
  put('election', w.elections);
  put('tenure', w.leaders);
  for (const k of S.IMF_CODES) put(`imf:${k.key}`, w.imf[k.key], { period: w.year, note: w.imf.edition ? `${w.imf.edition}; ${w.year} is a projection` : `${w.year} is an IMF projection` });
  return out;
}

// ───────────────────────── Views ─────────────────────────
let memo: { at: number; seq: number; p: Promise<{ world: World; rows: S.RiskRow[]; inputs: Record<string, S.InputStatus> }> } | null = null;
/** The gathered world, shared by requests within 30 seconds (and by one still being gathered), and
 *  gathered again as soon as any module tells open pages that its data changed (a live update), so
 *  the rows are never older than the modules they are read from. */
function current(force = false) {
  const seq = streamStatus().seq;
  if (!force && memo && memo.seq === seq && Date.now() - memo.at < 30_000) return memo.p;
  const p = gatherWorld().then((world) => ({ world, rows: buildRows(world), inputs: inputStatus(world) }));
  memo = { at: Date.now(), seq, p };
  p.catch(() => { if (memo?.p === p) memo = null; });
  return p;
}
const meta = (w: World) => ({
  year: w.year, generatedAt: w.at, flagRules: S.flagRules(w.year),
  wgi: { years: Object.fromEntries(S.WGI.map((d) => { const p = w.wgi[d.key]; return [d.key, p.ok ? { year: p.data.year, prevYear: p.data.prevYear, lastUpdated: p.data.lastUpdated } : null]; })) },
  vdem: w.vdem.ok ? { latest: w.vdem.data.latest, ...w.vdem.data.meta, chartUrl: w.vdem.data.chartUrl } : null,
  imfEdition: w.imf.edition,
});
/** GET /api/risk: one row per country, with when the job last checked its sources and checks next. */
export async function riskWorld() {
  const { world, rows, inputs } = await current();
  return { ...meta(world), inputs, rows, refresh: refreshView() };
}
/** GET /api/risk/country/:iso3: the same inputs for one country. */
export async function riskCountry(iso3: string) {
  const { world, rows, inputs } = await current();
  const row = rows.find((r) => r.iso3 === iso3);
  return row ? { ...meta(world), inputs, row, refresh: refreshView() } : undefined;
}

// ───────────────────────── Map layers ─────────────────────────
const WGI_LAYER = /^wb:GOV_WGI_(VA|PV|GE|RQ|RL|CC)\.EST$/;
/** The six WGI estimate layers: the indicator catalog's own ids (no second layer), with each
 *  country's 90% margin of error in its detail line. */
export async function wgiLayer(layer: string, q: Record<string, string | undefined> = {}) {
  const d = S.WGI.find((x) => `wb:${x.est}` === layer);
  if (!d) throw new Error(`No governance layer is called “${layer}”`);
  const year = q.year && /^\d{4}$/.test(q.year) ? q.year : undefined;
  // The latest year through the copies the job keeps current; a year asked for (back to 1996, when
  // fewer economies were covered) through the World Bank cache as any other series.
  const read: WbRead = year ? (code, y) => wbIndicatorAll(code, y, S.WGI_SOURCE) : viewRead;
  const [est, se] = await Promise.allSettled([read(d.est, year), read(d.se, year)]);
  if (est.status === 'rejected') throw est.reason;
  const seV = se.status === 'fulfilled' ? keyed(se.value.data.values) : {};
  const values: Record<string, Val> = {}; const detail: Record<string, string> = {};
  // "Latest available" mixes years; an estimate more than 6 years old is not shown as current.
  const oldest = String(new Date().getUTCFullYear() - 6); let dropped = 0;
  for (const [iso, v] of Object.entries(keyed(est.value.data.values))) {
    if (!byIso3.has(iso)) continue;
    if (!year && v.period < oldest) { detail[iso] = `Latest estimate is from ${v.period}: too old to compare`; dropped++; continue; }
    values[iso] = v;
    const s = seV[iso];
    detail[iso] = s && s.period === v.period ? `${P.fmtEst(v.value)} ± ${S.margin90(s.value).toFixed(2)} (90% margin of error, ${v.period}; World Bank standard error ${s.value.toFixed(2)})` : `${P.fmtEst(v.value)} in ${v.period}; margin of error not available`;
  }
  const years = Object.values(values).map((v) => v.period).sort();
  return {
    kind: 'numeric', label: `${d.label} (World Bank WGI)${year ? `, ${year}` : ''}`, unit: '', scale: 'diverging', values, detail,
    sourceIds: [S.WGI_SOURCE_ID], lastUpdated: est.value.data.lastUpdated, fetchedAt: est.value.fetchedAt, stale: est.value.stale,
    note: `${d.about} Estimates run from about −2.5 (weak) to +2.5 (strong). They combine many surveys and expert assessments, so each has a margin of error: hover a country for its 90% margin (1.645 times the World Bank’s standard error, the terminal’s calculation). Countries whose margins overlap cannot be told apart. ${year ? `Year ${year}.` : years[0] === years.at(-1) ? `Year ${years[0] || '—'}, the latest the World Bank has published.` : `Most recent year each country has (${years[0] || '—'}–${years.at(-1) || '—'}).`}${dropped ? ` ${dropped} with an estimate older than ${oldest} are left blank.` : ''}${se.status === 'rejected' ? ' The standard errors could not be read, so no margins are shown.' : ''} Each annual update revises earlier years, so compare figures from the same edition.`,
  };
}
registerLayer((l) => WGI_LAYER.test(l), (layer, q) => wgiLayer(layer, q));

/** V-Dem's Electoral Democracy Index by country: the latest year, or `?year=` (2000 on). */
export async function vdemLayer(_layer: string, q: Record<string, string | undefined> = {}) {
  let r; try { r = await vdemData(); } catch (e) { throw new Error(plain('V-Dem’s index', e)); }
  const want = q.year && /^\d{4}$/.test(q.year) ? q.year : undefined;
  const values: Record<string, Val> = {}; const detail: Record<string, string> = {};
  for (const [iso, ys] of Object.entries(r.data.byIso)) {
    if (!byIso3.has(iso)) continue;
    const c = P.vdemCell(want ? Object.fromEntries(Object.entries(ys).filter(([y]) => y <= want)) : ys);
    if (!c || (want && c.y !== want)) continue;
    values[iso] = { value: c.v, period: c.y };
    detail[iso] = `${c.v.toFixed(3)} in ${c.y}${c.prev ? `; ${c.prev.v.toFixed(3)} in ${c.prev.y} (${c.d! > 0 ? '▲ +' : c.d! < 0 ? '▼ −' : '• '}${Math.abs(c.d!).toFixed(3)})` : ''}`;
  }
  for (const [iso, parts] of Object.entries(r.data.parts)) {
    if (!byIso3.has(iso)) continue;
    const words = parts.map((x) => { const y = want && x.byYear[want] != null ? want : Object.keys(x.byYear).sort().at(-1)!; return `${x.name.replace(/^Palestine\//, '')} ${x.byYear[y].toFixed(3)} (${y})`; }).join('; ');
    detail[iso] = `${detail[iso] ? `${detail[iso]} · ` : ''}rated separately by V-Dem: ${words}`;
  }
  const m = r.data.meta;
  return {
    kind: 'numeric', label: `${S.VDEM.label} (V-Dem${m.version ? ` ${m.version}` : ''}), ${want || r.data.latest || ''}`.replace(/, $/, ''), unit: '', scale: 'sequential', values, detail,
    sourceIds: [S.VDEM.sourceId], fetchedAt: r.fetchedAt, stale: r.stale,
    note: `${S.VDEM.about} ${S.VDEM.noMargin} ${m.citation || S.VDEM.citation}${m.lastUpdated ? `, updated ${m.lastUpdated}` : ''}. V-Dem’s data are CC BY-SA 4.0: anything built from them must be shared under the same licence. The West Bank and Gaza are rated separately and are not combined into one figure.`,
  };
}
registerLayer('vdem', (layer, q) => vdemLayer(layer, q));

// ───────────────────────── Keeping itself current ─────────────────────────
const HOUR = 3600_000;
const isoAt = (ms: number) => new Date(ms).toISOString();
const sha1 = (text: string) => crypto.createHash('sha1').update(text).digest('hex');
registerChangeKind(P.EDITION_KIND, 'Governance & democracy index updates', '⚖');
/** The background job, as startRisk registers it with the scheduler (server/schedule.ts). */
export const RISK_JOB = {
  id: 'risk', label: 'Country risk inputs (RISK): new editions of the World Bank’s governance indicators and of V-Dem’s democracy index', group: 'world' as const,
  everyMs: 6 * HOUR, firstDelayMs: 60_000, priority: 3 as const, sourceIds: [S.WGI_SOURCE_ID, S.VDEM.sourceId],
  /** How often the sources publish (the scheduler's Sources table shows it). */ rhythm: 'once a year each: the World Bank’s governance indicators, and V-Dem’s index through Our World in Data',
  /** `newest` is the older of the two sources' edition dates; each publishes once a year, so one more than 400 days old has stopped. */ expectNewestDays: 400,
};
/** How often each source is read, and why (the page and the job's detail say it). */
export const RHYTHM = 'The World Bank publishes the Worldwide Governance Indicators once a year, and Our World in Data publishes V-Dem’s Electoral Democracy Index once a year, after V-Dem’s own release. The terminal checks both by itself every 6 hours: it asks each for the date of its latest edition (a few hundred bytes from the World Bank, about 6 KB from Our World in Data) and downloads the figures only when that date moves, and in any case once a week. While a source lists a new edition its figures do not carry yet, it looks again every hour for three days. A new edition is recorded once, as a change. The other inputs are kept current by their own modules, each at its own source’s pace, and are read from them each time these rows are built, so they are never older than those modules’ data.';
/** Read when a page is open (reference figures with no change kind): declared with registerOnView in
 *  server/index.ts, so the Data page lists it with its reason. */
export const RISK_ON_VIEW = { id: 'risk-imf', label: 'IMF World Economic Outlook figures in the risk inputs', sourceIds: ['imf-weo'], why: 'Projections the IMF publishes twice a year, read through the terminal’s IMF loader (kept a day) when a page shows them, as the Outlook section and the IMF map layers read them; no change is recorded from them here.' };

/** What the job found at its latest check of one source: the edition the source gives (`edition`,
 *  and when that was confirmed, `checkedAt`), the edition of the figures it read (`copyEdition`), the
 *  next update announced (V-Dem) and what went wrong, if anything. */
export interface SourceCheck { edition?: string; checkedAt?: string; copyEdition?: string; next?: string; error?: string }
/** The job's last complete rounds as this module saw them, kept in the kv table so that a restart
 *  knows them: the page's line on the last check (whether every source answered, and why not) and
 *  each source's edition check. The scheduler keeps the timing (the next check) and the Data page's
 *  view of the job. */
export interface JobState { lastRunAt?: string; lastSuccessAt?: string; lastNewAt?: string; failures?: number; fresh?: boolean; detail?: string; error?: string; sources?: { wgi?: SourceCheck; vdem?: SourceCheck } }
const JOB_KV = 'risk:job';
/** The edition of each source the job last recorded (or took as its starting point), with its year,
 *  coverage and fingerprint: a new edition is one with a later date than this. */
const EDITIONS_KV = 'risk:editions';
type SourceKey = 'wgi' | 'vdem';
type Editions = Partial<Record<SourceKey, P.EditionSeen>>;
export const riskStatus = (): JobState => kvGet<JobState>(JOB_KV, {});
const saveStatus = (patch: Partial<JobState>) => kvSet(JOB_KV, { ...riskStatus(), ...patch });
export const editionsHeld = () => kvGet<Editions>(EDITIONS_KV, {});

/** What the scheduler passes: the job's last fresh run (what is late is measured from it), the oldest
 *  copy a read accepts, why it runs and its clock. */
export interface RefreshContext { lastSuccessAt?: number; maxAgeSec?: number; reason?: string; now?: number }
export interface RefreshResult { detail: string; fresh: boolean; fetchedAt?: string; newest?: string; changed: boolean; recorded: number; nextInMs?: number }
/** Why a read fell back on the copy held: the provider's last error, when it is from this round. */
const whyOlder = (prefix: string, since: number) => { const h = providerHealth().find((x) => x.provider === prefix); return h?.lastError && h.lastErrorAt && Date.parse(h.lastErrorAt) >= since - 1000 ? ` (${h.lastError.slice(0, 160)})` : ''; };
const olderCopy = (fetchedAt: string, why = '') => `not read afresh${why}; the copy read ${P.whenUtc(fetchedAt)} is in use`;
const countryIds = (isos: Iterable<string>) => [...new Set([...isos].map((iso) => byIso3.get(iso)).filter(Boolean) as string[])].sort();

/** What one round read of one annual source. */
interface Reading extends P.EditionReading {
  /** The date of the source's latest edition, read fresh this round (none when that failed), and when. */
  edition?: string; checkedAt?: string;
  /** The edition the figures read carry (the oldest, when copies differ). */
  copyEdition?: string;
  year?: string; countries?: number; next?: string;
  /** When the figures read were retrieved (the newest copy): the date of a revision found in them. */
  fetchedAt?: string;
  /** The countries the figures cover: a new edition concerns each of them. */
  entityIds: string[];
  problems: string[];
  /** Retrieval times the round relied on; a copy of the edition just confirmed counts as confirmed then. */
  copies: string[];
}
const reading = (): Reading => ({ carries: false, entityIds: [], problems: [], copies: [] });

/** The World Bank's governance indicators: the database's update date, then the six dimensions
 *  (estimates and standard errors, latest and five years before) from the copies held, read again
 *  when they are of an older edition than the one the World Bank now gives. */
async function readWgi(now: number, check: ReadOpts, roundMs: number): Promise<Reading> {
  const out = reading();
  try {
    const m = await wbSourceInfo(S.WGI_SOURCE, check);
    if (m.stale) out.problems.push(`World Bank governance indicators, edition check: ${olderCopy(m.fetchedAt, whyOlder('wb', now))}`);
    else { out.edition = m.data.lastUpdated; out.checkedAt = m.fetchedAt; }
  } catch (e) { out.problems.push(plain('The World Bank’s record of the governance indicators', e)); }
  const minAge = out.edition && P.waitingOn(out.edition, now) ? 0.9 * P.WAIT_RETRY_MS : roundMs;
  const dims = await Promise.allSettled(S.WGI.map((w) => wgiDim(w, jobRead(out.edition, now, minAge))));
  const got: WgiDimData[] = []; const unread: string[] = []; const older: WgiCopy[] = [];
  dims.forEach((r, i) => {
    if (r.status === 'rejected') { unread.push(plain(`The World Bank’s ${S.WGI[i].label.toLowerCase()} estimates`, r.reason)); return; }
    got.push(r.value); unread.push(...r.value.errors);
    for (const c of r.value.copies) {
      if (c.stale) older.push(c);
      else out.copies.push(out.edition && out.checkedAt && c.lastUpdated === out.edition ? out.checkedAt : c.fetchedAt);
    }
  });
  // One line for each kind of trouble, however many of the 24 series it concerns, so the reason fits
  // where it is shown (the page's status line, and the Data page's detail once the scheduler runs this).
  if (unread.length) out.problems.push(unread.length === 1 ? unread[0] : `${unread.length} World Bank governance series could not be read and no copy is held; the first: ${unread[0].slice(0, 220)}`);
  if (older.length === 1) out.problems.push(`World Bank ${older[0].code}${older[0].year ? ` for ${older[0].year}` : ''}: ${olderCopy(older[0].fetchedAt, whyOlder('wb', now))}`);
  else if (older.length) out.problems.push(`World Bank governance series: ${older.length} of ${got.reduce((n, d) => n + d.copies.length, 0)} not read afresh${whyOlder('wb', now)}; the oldest copy in use was read ${P.whenUtc(older.map((c) => c.fetchedAt).sort()[0])}`);
  const latest = got.flatMap((d) => d.copies.filter((c) => !c.year));
  out.copyEdition = latest.map((c) => c.lastUpdated).filter(Boolean).sort()[0] as string | undefined;
  out.year = got.map((d) => d.year).filter(Boolean).sort().at(-1);
  out.countries = Math.max(0, ...got.map((d) => Object.keys(d.est).length));
  if (got.length === S.WGI.length && got.every((d) => !d.errors.length)) {
    const all = got.flatMap((d) => d.copies);
    out.carries = !!out.edition && latest.length === 2 * S.WGI.length && all.every((c) => !c.stale && c.lastUpdated === out.edition);
    out.sig = sha1(P.stableJson(got.map((d) => [d.year, d.est, d.se])));
    out.fetchedAt = latest.map((c) => c.fetchedAt).sort().at(-1);
  }
  out.entityIds = getEntity('igo:world-bank') ? ['igo:world-bank', ...countryIds(got.flatMap((d) => Object.keys(d.est)))] : countryIds(got.flatMap((d) => Object.keys(d.est)));
  return out;
}

/** V-Dem's index through Our World in Data: the chart's metadata (its update date, the next it
 *  announces and V-Dem's version), then the CSV from the copy held, read again when it is of an
 *  older update than the one OWID now gives. */
async function readVdem(now: number, check: ReadOpts, roundMs: number): Promise<Reading> {
  const out = reading();
  try {
    const m = await vdemMeta(check);
    if (m.stale) out.problems.push(`Our World in Data, edition check: ${olderCopy(m.fetchedAt, whyOlder('owid', now))}`);
    else { out.edition = m.data.lastUpdated; out.checkedAt = m.fetchedAt; out.next = m.data.nextUpdate; out.version = m.data.version; }
  } catch (e) { out.problems.push(plain('Our World in Data’s record of V-Dem’s index', e)); }
  const minAge = out.edition && P.waitingOn(out.edition, now) ? 0.9 * P.WAIT_RETRY_MS : roundMs;
  try {
    let vd = await vdemData({ ttlSec: 7 * DAY, grace: 0 });
    if (!vd.stale && P.needsNewEdition(vd.data.meta.lastUpdated, out.edition, vd.fetchedAt, now, minAge)) vd = await vdemData({ ttlSec: 0, grace: 0 });
    out.copyEdition = vd.data.meta.lastUpdated; out.year = vd.data.latest; out.countries = Object.keys(vd.data.byIso).length;
    out.entityIds = countryIds([...Object.keys(vd.data.byIso), ...Object.keys(vd.data.parts)]);
    if (vd.stale) out.problems.push(`V-Dem’s index (Our World in Data’s CSV): ${olderCopy(vd.fetchedAt, whyOlder('owid', now))}`);
    else {
      out.copies.push(out.edition && out.checkedAt && vd.data.meta.lastUpdated === out.edition ? out.checkedAt : vd.fetchedAt);
      out.carries = !!out.edition && vd.data.meta.lastUpdated === out.edition;
      out.sig = sha1(P.stableJson([vd.data.byIso, vd.data.parts]));
      out.fetchedAt = vd.fetchedAt;
      if (out.carries && vd.data.meta.version) out.version = vd.data.meta.version;
    }
  } catch (e) { out.problems.push(plain('V-Dem’s index (Our World in Data’s CSV)', e)); }
  return out;
}

const NAMES: Record<SourceKey, { long: string; what: string; unit: string }> = {
  wgi: { long: 'World Bank governance indicators', what: 'the World Bank', unit: 'economies' },
  vdem: { long: 'V-Dem through Our World in Data', what: 'Our World in Data', unit: 'countries' },
};
/** One source's round against the edition held: takes the starting point, records a new edition or a
 *  revision once, or says why nothing is recorded. Updates `held` in place. */
function settle(key: SourceKey, r: Reading, held: Editions, now: number, lastSuccessAt: number | undefined) {
  const out = { notes: [] as string[], recorded: 0, step: undefined as P.EditionStep | undefined, waiting: false };
  if (!r.edition) return out;
  const h = held[key]; const n = NAMES[key];
  const step = out.step = P.editionStep(h, r.edition, r);
  const seen: P.EditionSeen = { edition: r.edition, at: isoAt(now), checkedAt: r.checkedAt, year: r.year, countries: r.countries, ...(r.version ? { version: r.version } : {}), ...(r.next ? { next: r.next } : {}), ...(r.sig ? { sig: r.sig } : {}) };
  const ed = `${P.dateWords(r.edition)}${key === 'vdem' && r.version ? ` (V-Dem ${r.version})` : ''}`;
  const record = (c: P.EditionChange) => { if (recordChange(c)) out.recorded++; };
  if (step === 'pending') out.notes.push(`${n.long}: the first reading was not complete, so no starting point is kept yet.`);
  else if (step === 'baseline') { held[key] = seen; out.notes.push(`${n.long}: first reading; the edition of ${ed} is kept as the starting point, and nothing is announced.`); }
  else if (step === 'new') {
    let c = key === 'wgi'
      ? P.wgiEditionChange({ edition: r.edition, held: h, year: r.year, countries: r.countries, entityIds: r.entityIds })
      : P.vdemEditionChange({ edition: r.edition, held: h, version: r.version, year: r.year, countries: r.countries, next: r.next, chartUrl: OWID_CHART, entityIds: r.entityIds });
    const late = P.isLate(r.edition, lastSuccessAt, now);
    if (late) c = P.lateChange(c, lastSuccessAt!, n.what);
    record(c); held[key] = seen;
    out.notes.push(`${n.long}: a new edition, of ${ed}, read and recorded${late ? ' (found late)' : ''}.`);
  } else if (step === 'republished') { held[key] = seen; out.notes.push(`${n.long}: the source dates a new edition ${ed}, with the same figures as the edition before; nothing is announced.`); }
  else if (step === 'revised') {
    record(P.revisionChange({ source: key, edition: r.edition, sig: r.sig!, fetchedAt: r.fetchedAt!, year: r.year, countries: r.countries, heldCountries: h!.countries, url: key === 'wgi' ? 'https://www.worldbank.org/en/publication/worldwide-governance-indicators' : OWID_CHART, entityIds: r.entityIds }));
    held[key] = seen;
    out.notes.push(`${n.long}: the figures changed without a new edition date; recorded as a revision.`);
  } else if (step === 'wait') {
    out.waiting = P.waitingOn(r.edition, now);
    out.notes.push(`${n.what[0].toUpperCase()}${n.what.slice(1)} lists an update of ${P.dateWords(r.edition)}, but its figures still carry the one of ${P.dateWords(r.copyEdition)}: the copy held stays in use and is asked for again ${out.waiting ? 'within the hour' : 'each round'}.`);
  } else if (step === 'older') out.notes.push(`${n.what[0].toUpperCase()}${n.what.slice(1)} now gives an earlier update date (${P.dateWords(r.edition)}) than the edition held (${P.dateWords(h!.edition)}): taken as no new edition.`);
  else {
    held[key] = { ...h!, checkedAt: r.checkedAt, ...(r.next ? { next: r.next } : {}), ...(r.carries ? { year: r.year, countries: r.countries, ...(r.version ? { version: r.version } : {}), ...(r.sig ? { sig: r.sig } : {}) } : {}) };
    // A source that answers but has not published when it said it would: said, not an error (the
    // scheduler flags the job as frozen once its newest edition is older than expectNewestDays).
    const next = held[key]!.next;
    if (key === 'vdem' && next && now - Date.parse(`${next}T00:00:00Z`) > 30 * DAY * 1000) out.notes.push(`Our World in Data expected its next update of V-Dem’s index on ${P.dateWords(next)}; there is none yet.`);
  }
  return out;
}

/** The Data page keeps the first DETAIL_MAX characters of a run's detail (server/schedule.ts). */
export const DETAIL_MAX = 600;
/** The parts that fit in `max` characters, whole and in order, stopping at the first that does not:
 *  the first part always (cut after a word, with an ellipsis, if it alone is longer), so no sentence
 *  on the Data page ends in the middle of a word. */
export function fitDetail(parts: string[], max = DETAIL_MAX) {
  let out = '';
  for (const p of parts) {
    if (!out) { if (p.length <= max) { out = p; continue; } const cut = p.lastIndexOf(' ', max - 1); return `${p.slice(0, cut > 0 ? cut : max - 1)}…`; }
    if (out.length + 1 + p.length > max) break;
    out += ` ${p}`;
  }
  return out;
}

/** One round, with nobody looking: the date of each source's latest edition is read fresh; the
 *  figures come from the copies held and are downloaded again when they are of an older edition (or
 *  a week old); a new edition is recorded once (the first round only takes note of the edition in
 *  use), marked late when the terminal had not read the source since before it appeared; open pages
 *  are told when the figures changed. `fresh` is false when any part failed or only an older copy was
 *  served (that copy stays in use, labelled with its date); `newest` is the older of the two
 *  editions' dates; `fetchedAt` the oldest copy relied on, a copy of the edition just confirmed
 *  counting as confirmed then; `nextInMs` asks for the next round within the hour while a source
 *  lists an edition its figures do not carry yet. `detail` is what fits on the Data page (fitDetail);
 *  the job's own record (risk:job) keeps all of it. */
export async function riskRefresh(ctx: RefreshContext = {}): Promise<RefreshResult> {
  const now = ctx.now ?? Date.now();
  const before = riskStatus();
  const lastSuccessAt = ctx.lastSuccessAt ?? (before.lastSuccessAt ? Date.parse(before.lastSuccessAt) : undefined);
  // A record younger than the round is kept (a restart minutes after a check asks nothing again).
  const roundSec = ctx.maxAgeSec ?? maxAgeSecOf(RISK_JOB.everyMs);
  const check: ReadOpts = { ttlSec: roundSec, grace: 0 };
  const [wgi, vdem] = await Promise.all([readWgi(now, check, roundSec * 1000), readVdem(now, check, roundSec * 1000)]);
  const held = editionsHeld();
  const sw = settle('wgi', wgi, held, now, lastSuccessAt); const sv = settle('vdem', vdem, held, now, lastSuccessAt);
  kvSet(EDITIONS_KV, held);
  const problems = [...wgi.problems, ...vdem.problems];
  const source = (r: Reading, key: SourceKey): SourceCheck => ({
    edition: r.edition ?? before.sources?.[key]?.edition, checkedAt: r.edition ? r.checkedAt : before.sources?.[key]?.checkedAt, copyEdition: r.copyEdition,
    ...(r.next ?? before.sources?.[key]?.next ? { next: r.next ?? before.sources?.[key]?.next } : {}), ...(r.edition ? {} : { error: r.problems[0] }),
  });
  const recorded = sw.recorded + sv.recorded;
  const changed = recorded > 0 || [sw.step, sv.step].some((s) => s === 'new' || s === 'revised');
  if (changed) memo = null;
  publishRun('risk', changed);

  const fresh = !problems.length;
  const newest = [held.wgi?.edition, held.vdem?.edition].filter(Boolean).sort()[0] as string | undefined;
  const w = held.wgi, v = held.vdem;
  // What matters most comes first: why the round is not current, then what it found, then what is
  // held; the Data page gets the whole sentences that fit in its 600 characters.
  const parts = [
    problems.length ? `Not current: ${problems.join('; ')}.` : '',
    ...sw.notes, ...sv.notes,
    recorded ? `${recorded} change${recorded === 1 ? '' : 's'} recorded.` : '',
    w ? `World Bank Worldwide Governance Indicators: the edition of ${P.dateWords(w.edition)}, estimates to ${w.year || '?'} for ${w.countries ?? '?'} economies${wgi.edition ? `, checked ${P.whenUtc(wgi.checkedAt)}` : ''}.` : '',
    v ? `V-Dem’s Electoral Democracy Index through Our World in Data: the update of ${P.dateWords(v.edition)}${v.version ? ` (V-Dem ${v.version})` : ''}, figures to ${v.year || '?'} for ${v.countries ?? '?'} countries${v.next ? `, next update expected ${P.dateWords(v.next)}` : ''}${vdem.edition ? `, checked ${P.whenUtc(vdem.checkedAt)}` : ''}.` : '',
    'Both publish once a year: checked every 6 hours by their edition dates, the figures downloaded only after a new edition (and once a week).',
  ].filter(Boolean);
  const detail = fitDetail(parts);
  saveStatus({ lastRunAt: isoAt(now), fresh, detail: parts.join(' '), error: problems.join('; ').slice(0, 600) || undefined, sources: { wgi: source(wgi, 'wgi'), vdem: source(vdem, 'vdem') },
    ...(fresh ? { lastSuccessAt: isoAt(now), failures: 0 } : { failures: (before.failures || 0) + 1 }), ...(changed ? { lastNewAt: isoAt(now) } : {}) });
  return { detail, fresh, fetchedAt: [...wgi.copies, ...vdem.copies].sort()[0], newest, changed, recorded, ...(sw.waiting || sv.waiting ? { nextInMs: P.WAIT_RETRY_MS } : {}) };
}

let started = false;
/** Registers the job with the scheduler (server/schedule.ts), which runs it with nobody looking: the
 *  first round a minute after start (once the other loaders have begun), then every 6 hours from the
 *  start of the last round that read everything (within the hour while a source lists an edition its
 *  figures do not carry yet: `nextInMs`); after a round that could not read everything, again after
 *  5, 15 and 45 minutes, then every 90 minutes (a quarter of the interval) until one does. It keeps
 *  the computer's clock, so a round that fell due while the computer slept or was off runs once soon
 *  after. */
export function startRisk() {
  if (started) return; started = true;
  registerJob({
    ...RISK_JOB,
    run: async (ctx) => {
      try { return await riskRefresh(ctx); } catch (e: any) {
        // Each source's failure is caught and reported by the round itself; anything else that throws
        // is still the page's last check, one that did not complete. The scheduler tries it again.
        saveStatus({ lastRunAt: isoAt(ctx.now), fresh: false, error: String(e?.message || e).slice(0, 300), failures: (riskStatus().failures || 0) + 1 });
        throw e;
      }
    },
  });
}
/** For the pages: when the job last checked and whether everything answered (kv risk:job, written at
 *  the end of each round), when the scheduler runs it next (nothing while a round is under way or the
 *  scheduler has not started), and the edition of each source in use. */
function refreshView() {
  const s = riskStatus(); const e = editionsHeld(); const j = schedulerStarted() ? jobStatus(RISK_JOB.id) : undefined;
  const ed = (x?: P.EditionSeen) => (x ? { edition: x.edition, at: x.at, checkedAt: x.checkedAt, year: x.year, countries: x.countries, version: x.version, next: x.next } : undefined);
  return {
    lastRunAt: s.lastRunAt, lastSuccessAt: s.lastSuccessAt, lastNewAt: s.lastNewAt, nextAt: j?.nextAt, fresh: s.fresh, error: s.error, detail: s.detail,
    everyHours: RISK_JOB.everyMs / HOUR, rhythm: RHYTHM, sources: s.sources, editions: { wgi: ed(e.wgi), vdem: ed(e.vdem) },
  };
}

// ───────────────────────── Routes ─────────────────────────
/** GET /api/risk (every country) and GET /api/risk/country/:iso3 (one), each with when the job last
 *  checked and checks next. Registers the job unless `start` is false (checks). */
export function registerRiskRoutes(api: express.Router, opts: { start?: boolean } = {}) {
  api.get('/risk', async (_req, res) => {
    try { res.json(await riskWorld()); } catch (e) { res.status(502).json({ error: plain('Risk inputs', e), refresh: refreshView() }); }
  });
  api.get('/risk/country/:iso3', async (req, res) => {
    const raw = String(req.params.iso3); const iso = (raw.startsWith('country:') ? raw.slice(8) : raw).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso)) return res.status(400).json({ error: 'Use a three-letter country code' });
    if (!byIso3.has(iso)) return res.status(404).json({ error: `No country has the code ${iso}` });
    try { res.json(await riskCountry(iso)); } catch (e) { res.status(502).json({ error: plain('Risk inputs', e) }); }
  });
  if (opts.start !== false) startRisk();
}

export const _test = { reset: () => { memo = null; late.clear(); }, current, refreshView };
