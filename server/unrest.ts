// Unrest and coups (function COUP, page /unrest, profile section "unrest"):
//   • the IMF's Reported Social Unrest Index, monthly for about 133 countries, from the IMF's SDMX
//     API (dataflow IMF.WHD:RSUI; keyless). Read daily; the IMF publishes it about three months
//     after the month it describes;
//   • the Powell & Thyne list of coup attempts since 1950, successful and failed, read weekly from the
//     CSV that the dataset page links to (its file name changes with every version).
// On the map as two country layers (`unrest`, `coups`), on country profiles, on the /unrest page, and
// in the change feed: a coup attempt added to the list is a change of kind "coup".
// The readers and rules are pure functions in server/unrestParse.ts.
import type express from 'express';
import { cached, fetchText, nameProvider } from './cache.js';
import { registerLayer } from './mapRegistry.js';
import { registerChangeKind, emitNew, kvGet, kvSet } from './changes.js';
import { publishRun } from './live.js';
import { registerJob } from './schedule.js';
import { byIso3, getEntity, countryIdByName } from './graph.js';
import { COW_ISO3 } from './data/cowCodes.js';
import * as P from './unrestParse.js';

/** The last 36 months of every series (each country's own last 36, so one the IMF updates late still has its window). */
export const RSUI_URL = 'https://api.imf.org/external/sdmx/2.1/data/IMF.WHD,RSUI,1.0.0/all?lastNObservations=36';
export const RSUI_KEY = 'imf-rsui:last36:v1';
export const RSUI_PAGE = 'https://data.imf.org/en/datasets/IMF.WHD:RSUI';
export const COUP_PAGE = 'https://jonathanmpowell.com/coups/';
/** v2: rows carry the former state they were in (was, ended), dated for codes that changed state. */
export const COUP_KEY = 'coups:list:v2';
/** Fewer rows than this is not the coup list (an error page, a cut-off file): the last good copy
 *  stays. The checks lower it for their trimmed copy of the file. */
export const COUP_LIMITS = { minRows: 100 };
const DAY = 86400;
const MISLABEL = 'The IMF notes that some of its sources mislabel China and Hong Kong SAR, so read the two together.';

export interface CoupPayload extends P.CoupParse {
  pageUrl: string; file: P.DataLink;
  /** A newer version the page offers only in a format the terminal does not read. */ newerNotRead?: P.DataLink;
  /** The authors' dated note on the page about the latest update. */ pageNote?: P.PageNote;
}

/** An IMF answer with fewer countries than this is not the whole index (it covers about 133): the
 *  last good copy stays, so the map does not go blank after a bad answer. The checks lower it for
 *  their ten-country copy. */
export const RSUI_LIMITS = { minCountries: 100 };
/** The IMF index, cached a day. `grace: 0` waits for a fresh copy once the day is up (the refresh loop). */
export const rsuiData = (opts: { grace?: number } = {}) => cached<P.RsuiData>(RSUI_KEY, DAY, async () => {
  const d = P.parseRsuiXml(await fetchText(RSUI_URL, {}, 60_000));
  const n = Object.keys(d.countries).length;
  if (n < RSUI_LIMITS.minCountries) throw new Error(`The IMF answer held ${n} countr${n === 1 ? 'y' : 'ies'}: too few to be the whole index (about 133), so it is not used`);
  return d;
}, opts);

/** The coup list, cached a week: the dataset page first (for the newest CSV), then that CSV. */
export const coupData = (opts: { grace?: number } = {}) => cached<CoupPayload>(COUP_KEY, 7 * DAY, async () => {
  const html = await fetchText(COUP_PAGE, {}, 30_000);
  const files = P.findCoupFiles(html, COUP_PAGE);
  if (!files.csv) throw new Error('The coup dataset page lists no CSV file of the coup list');
  const parsed = P.parseCoupCsv(await fetchText(files.csv.url, {}, 30_000), { nameToIso3: (n) => countryIdByName(n)?.replace(/^country:/, '') });
  if (parsed.rows.length < COUP_LIMITS.minRows) throw new Error(`The coup list (${files.csv.file}) read as ${parsed.rows.length} rows${parsed.skipped.length ? ` (${parsed.skipped.length} more could not be read)` : ''}: too few to be the whole list, so it is not used`);
  const newer = files.newest?.date && files.csv.date && files.newest.date > files.csv.date ? files.newest : undefined;
  const pageNote = P.findCoupNote(html);
  return { pageUrl: COUP_PAGE, file: files.csv, ...(newer ? { newerNotRead: newer } : {}), ...(pageNote ? { pageNote } : {}), ...parsed };
}, opts);

nameProvider('imf-rsui', 'IMF Reported Social Unrest Index (SDMX)', 'imf-rsui');
nameProvider('coups', 'Powell & Thyne coup list (dataset page and CSV)', 'powell-thyne-coups');
registerChangeKind('coup', 'Coup attempts', '🪖');

// ───────────────────────── Views ─────────────────────────
const r1 = (v: number | null | undefined) => (v == null ? null : Math.round(v * 10) / 10);
const plain = (what: string, e: unknown) => `${what} could not be loaded: ${String((e as any)?.message || e).slice(0, 200)}`;
/** '2026-11-29T17:00:19Z' → '29 Nov 2026, 17:00 UTC' (map notes carry the retrieval time in words). */
const whenUtc = (iso: string) => `${P.dateLabel(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC`;
const retrieved = (r: { fetchedAt: string; stale: boolean }, who: string) =>
  r.stale ? `Showing the copy retrieved ${whenUtc(r.fetchedAt)}: ${who} has not answered since.` : `Retrieved ${whenUtc(r.fetchedAt)}.`;
/** A country as the screens show it; `id` only when the terminal has it. */
function place(iso3: string) {
  const id = byIso3.get(iso3); const e = id ? getEntity(id) : undefined;
  return { iso3, id: e?.id, name: e?.name || iso3, flag: e?.flag };
}
/** An attempt as the screens show it. One in a state that no longer exists keeps that state's name
 *  (no link: the terminal has no profile for it) and says which country the list files it with
 *  (`former.now`), so it is never presented as the present-day country's own. */
const coupView = (r: P.CoupRow) => {
  const at = { country: r.country, date: r.date, precision: r.precision, outcome: r.outcome, version: r.version };
  if (r.was) {
    const now = r.iso3 ? place(r.iso3) : undefined;
    return { iso3: r.iso3, id: undefined, name: r.was, flag: undefined, former: { ended: r.ended, now: now && { id: now.id, name: now.name } }, ...at };
  }
  return { ...(r.iso3 ? place(r.iso3) : { iso3: undefined, id: undefined, name: r.country, flag: undefined }), ...at };
};
const rsuiMeta = (r: { data: P.RsuiData; fetchedAt: string; stale: boolean }, now: number) => ({
  latestMonth: r.data.latest, lagMonths: r.data.latest ? P.monthsBetween(r.data.latest, P.monthAt(now)) : null,
  countryCount: Object.keys(r.data.countries).length, citation: r.data.meta.citation, license: r.data.meta.license,
  sourceId: 'imf-rsui', url: RSUI_PAGE, fetchedAt: r.fetchedAt, stale: r.stale,
});
const coupMeta = (r: { data: CoupPayload; fetchedAt: string; stale: boolean }) => ({
  version: r.data.version, file: r.data.file.file, fileUrl: r.data.file.url, fileDate: r.data.file.date, pageUrl: r.data.pageUrl,
  newerNotRead: r.data.newerNotRead ? { file: r.data.newerNotRead.file, date: r.data.newerNotRead.date, url: r.data.newerNotRead.url } : undefined,
  pageNote: r.data.pageNote, skipped: r.data.skipped.length, sourceId: 'powell-thyne-coups', fetchedAt: r.fetchedAt, stale: r.stale,
});

/** The /unrest page: every country ranked by its latest month, the months flagged as major unrest in
 *  the last 12, and the coup attempts of the last `years` years. Each half answers on its own. */
export async function unrestPage(now = Date.now(), years = 10) {
  const [rsui, coups] = await Promise.all([
    rsuiData().then((r) => {
      const d = r.data; const last = d.latest;
      if (!last) throw new Error('the IMF answer has no month with an index value');
      return {
        ok: true as const, ...rsuiMeta(r, now),
        window: { from: P.addMonths(last, -11), to: last }, months: P.monthsEnding(last, 24),
        countries: P.rankUnrest(d, 24).map((c) => ({
          ...place(c.iso3), latest: c.latest && { month: c.latest.month, value: r1(c.latest.value), events: c.latest.events }, behind: c.behind,
          peak: c.peak && { month: c.peak.month, value: r1(c.peak.value) }, flagged: c.flagged.map((f) => f.month),
          spark: c.months.map((p) => r1(p.value)), note: c.iso3 === 'CHN' || c.iso3 === 'HKG' ? MISLABEL : undefined,
        })),
        flagged: P.flaggedMonths(d).map((f) => ({ ...place(f.iso3), month: f.month, value: r1(f.value), events: f.events, provisional: f.provisional })),
      };
    }).catch((e) => ({ ok: false as const, reason: plain('The IMF’s unrest index', e) })),
    coupData().then((r) => {
      const d = new Date(now); const since = `${d.getUTCFullYear() - years}-${d.toISOString().slice(5, 10)}`;
      const rows = r.data.rows.filter((x) => x.date >= since.slice(0, x.date.length)).sort(P.byDateDesc);
      const years1950 = r.data.rows.map((x) => Number(x.date.slice(0, 4)));
      return {
        ok: true as const, ...coupMeta(r), since, years,
        rows: rows.map(coupView), counts: P.coupCounts(rows),
        totals: { ...P.coupCounts(r.data.rows), from: Math.min(...years1950), to: Math.max(...years1950) },
        unmatched: [...new Set(r.data.rows.filter((x) => !x.iso3).map((x) => x.country))],
      };
    }).catch((e) => ({ ok: false as const, reason: plain('The coup list', e) })),
  ]);
  return { rsui, coups, status: unrestStatus() };
}

/** One country: its 24 months of the index and every coup attempt since 1950. Attempts in former
 *  states the list files with the country (South Vietnam with Vietnam, the Soviet Union with
 *  Russia) are in `former`, each state with its own counts, never in the country's own `counts`. */
export async function unrestFor(iso3: string, now = Date.now()) {
  const [rsui, coups] = await Promise.all([
    rsuiData().then((r) => {
      const c = P.countryUnrest(r.data, iso3, 24);
      if (!c) return { ok: true as const, covered: false as const, ...rsuiMeta(r, now) };
      return {
        ok: true as const, covered: true as const, ...rsuiMeta(r, now), imfCode: c.code,
        months: c.months.map((p) => ({ month: p.month, value: r1(p.value), events: p.events })),
        latest: c.latest && { month: c.latest.month, value: r1(c.latest.value), events: c.latest.events }, behind: c.behind,
        peak: c.peak && { month: c.peak.month, value: r1(c.peak.value) }, flagged: c.flagged.map((f) => ({ month: f.month, value: r1(f.value), events: f.events, provisional: f.provisional })),
        missing: c.missing, note: iso3 === 'CHN' || iso3 === 'HKG' ? MISLABEL : undefined,
      };
    }).catch((e) => ({ ok: false as const, reason: plain('The IMF’s unrest index', e) })),
    coupData().then((r) => {
      const mine = r.data.rows.filter((x) => x.iso3 === iso3).sort(P.byDateDesc);
      const own = mine.filter((x) => !x.was);
      const states = new Map<string, P.CoupRow[]>();
      for (const x of mine) if (x.was) (states.get(x.was) || states.set(x.was, []).get(x.was)!).push(x);
      return { ok: true as const, covered: COW_ISO3.has(iso3) || mine.length > 0, ...coupMeta(r), rows: own.map(coupView), counts: P.coupCounts(own),
        former: [...states].map(([name, xs]) => ({ name, ended: xs[0].ended, counts: P.coupCounts(xs), rows: xs.map(coupView) })),
        from: Math.min(...r.data.rows.map((x) => Number(x.date.slice(0, 4)))) };
    }).catch((e) => ({ ok: false as const, reason: plain('The coup list', e) })),
  ]);
  return { iso3, rsui, coups };
}

// ───────────────────────── Map layers ─────────────────────────
const known = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([iso]) => byIso3.has(iso)));
registerLayer('unrest', async (layer) => {
  const variant = layer === 'unrest:latest' ? 'latest' : layer === 'unrest' || layer === 'unrest:peak' ? 'peak' : undefined;
  if (!variant) throw new Error(`No unrest layer is called “${layer}”: use unrest or unrest:latest`);
  let r; try { r = await rsuiData(); } catch (e) { throw new Error(plain('The IMF’s unrest index', e)); }
  if (!r.data.latest) throw new Error('The IMF’s unrest index has no month with an index value');
  const L = P.unrestLayer(r.data, variant);
  return { ...L, values: known(L.values), detail: known(L.detail), sourceIds: ['imf-rsui'], lastUpdated: r.data.latest, fetchedAt: r.fetchedAt, stale: r.stale,
    note: `${L.note} ${retrieved(r, 'the IMF')}` };
});
registerLayer('coups', async (layer) => {
  const m = /^coups(?::(\d{4}))?$/.exec(layer); const since = m?.[1] ? Number(m[1]) : 2000;
  if (!m || since < 1950 || since > new Date().getUTCFullYear()) throw new Error(`No coup layer is called “${layer}”: use coups (since 2000) or coups:<year from 1950>`);
  let r; try { r = await coupData(); } catch (e) { throw new Error(plain('The coup list', e)); }
  const L = P.coupLayer(r.data.rows, since, [...COW_ISO3].filter((iso) => byIso3.has(iso)));
  return { ...L, values: known(L.values), detail: known(L.detail), sourceIds: ['powell-thyne-coups'], fetchedAt: r.fetchedAt, stale: r.stale,
    note: `${L.note} Version ${r.data.version || 'not stated'} (${r.data.file.file}). ${retrieved(r, 'the dataset page')}` };
});

// ───────────────────────── Changes ─────────────────────────
const OUTCOMES_KV = 'coups:outcomes';
/** Announce attempts that are new in this version of the list (see coupChanges for which). The
 *  first run only records what is there. Each attempt's outcome is kept, so a recode says so. */
export function emitCoupChanges(payload: Pick<CoupPayload, 'rows' | 'version'>, now = Date.now()) {
  const previous = kvGet<Record<string, P.CoupOutcome> | null>(OUTCOMES_KV, null);
  const items = P.coupChanges(payload.rows, { now, previous: previous || undefined, pageUrl: COUP_PAGE, sourceId: 'powell-thyne-coups', version: payload.version });
  const r = emitNew('powell-thyne-coups', items);
  kvSet(OUTCOMES_KV, Object.fromEntries(payload.rows.map((x) => [P.attemptKey(x), x.outcome])));
  return r;
}

// ───────────────────────── Refresh loop ─────────────────────────
let started = false;
const loop: { at?: string; detail?: string; lastSig?: string } = {};
/** When the refresh loop last ran and what it found (for the page and the Data page). */
export const unrestStatus = () => ({ at: loop.at, detail: loop.detail });
/** One round: the IMF index (daily) and the coup list (weekly); new attempts go to the change feed. */
export async function unrestCycle(now = Date.now()) {
  const parts: string[] = []; let recorded = 0; const sig: string[] = []; let failed = 0, stale = 0;
  try { const r = await rsuiData({ grace: 0 }); sig.push(r.fetchedAt); if (r.stale) stale++; parts.push(`IMF index: ${Object.keys(r.data.countries).length} countries to ${r.data.latest}${r.stale ? ' (older copy: the IMF did not answer)' : ''}`); }
  catch (e: any) { failed++; parts.push(`IMF index: ${String(e?.message || e).slice(0, 160)}`); }
  try {
    const c = await coupData({ grace: 0 }); sig.push(c.fetchedAt); if (c.stale) stale++;
    recorded = emitCoupChanges(c.data, now).recorded;
    parts.push(`coup list ${c.data.version || c.data.file.file}: ${c.data.rows.length} attempts${recorded ? `, ${recorded} new` : ''}${c.stale ? ' (older copy: the dataset page did not answer)' : ''}`);
  } catch (e: any) { failed++; parts.push(`coup list: ${String(e?.message || e).slice(0, 160)}`); }
  const s = sig.join('|'); const changed = recorded > 0 || s !== loop.lastSig;
  Object.assign(loop, { at: new Date(now).toISOString(), detail: parts.join(' · '), lastSig: s });
  publishRun('unrest', changed);
  return { recorded, detail: loop.detail, failed, stale, changed, fetchedAt: [...sig].sort()[0] };
}
export function startUnrest() {
  if (started) return; started = true;
  // The IMF index is monthly (about three months behind) and the coup list changes with each new
  // version; checked every 3 hours, and their cache lifetimes (a day, a week) decide what is fetched.
  registerJob({
    id: 'unrest', label: 'Reported unrest (IMF) and coup attempts', group: 'world', everyMs: 3 * 3600_000, firstDelayMs: 25_000, sourceIds: ['imf-rsui', 'powell-thyne-coups'],
    rhythm: 'IMF index monthly; the coup list with each new version',
    run: async () => {
      const r = await unrestCycle();
      if (r.failed === 2) throw new Error(r.detail);
      return { detail: r.detail, fresh: !r.failed && !r.stale, fetchedAt: r.fetchedAt, recorded: r.recorded, changed: r.changed };
    },
  });
}

// ───────────────────────── Routes ─────────────────────────
/** GET /api/unrest (the page) and GET /api/unrest/country/:iso3 (a profile). Starts the refresh loop
 *  unless `start` is false (checks). */
export function registerUnrestRoutes(api: express.Router, opts: { start?: boolean } = {}) {
  api.get('/unrest', async (_req, res) => {
    try { res.json(await unrestPage()); } catch (e) { res.status(502).json({ error: plain('Unrest and coups', e) }); }
  });
  api.get('/unrest/country/:iso3', async (req, res) => {
    const iso = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso)) return res.status(400).json({ error: 'Use a three-letter country code' });
    if (!byIso3.has(iso)) return res.status(404).json({ error: `No country has the code ${iso}` });
    try { res.json({ ...(await unrestFor(iso)), name: place(iso).name }); } catch (e) { res.status(502).json({ error: plain('Unrest and coups', e) }); }
  });
  if (opts.start !== false) startUnrest();
}
