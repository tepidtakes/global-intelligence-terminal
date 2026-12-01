// Unrest and coups (function COUP, page /unrest, profile section "unrest"):
//   • the IMF's Reported Social Unrest Index, monthly for about 133 countries, from the IMF's SDMX
//     API (dataflow IMF.WHD:RSUI, latest version; keyless). The job 'unrest' reads it daily; the IMF
//     publishes it about three months after the month it describes;
//   • the Powell & Thyne list of coup attempts since 1950, successful and failed. The job 'coups'
//     reads the dataset page every six hours (the authors add an attempt within days, as for Niger on
//     29 Aug 2026) and downloads the list only when the page offers a newer file, or the file's ETag
//     changed. A version offered only as a spreadsheet (.xlsx) is read too; one that cannot be read is
//     said once, as a "data" change, and the newest CSV stands in.
// On the map as two country layers (`unrest`, `coups`), on country profiles, on the /unrest page, and
// in the change feed: a coup attempt added to the list is a change of kind "coup".
// The readers and rules are pure functions in server/unrestParse.ts.
import type express from 'express';
import crypto from 'node:crypto';
import { cached, fetchText, fetchConditional, headInfo, nameProvider, NOT_MODIFIED, type Conditional, type NotModified } from './cache.js';
import { netFetch } from './net.js';
import { USER_AGENT } from './config.js';
import { zipLines } from './reserves.js';
import { registerLayer } from './mapRegistry.js';
import { registerChangeKind, emitNew, recordChange, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob, type JobContext } from './schedule.js';
import { byIso3, getEntity, countryIdByName } from './graph.js';
import { COW_ISO3 } from './data/cowCodes.js';
import * as P from './unrestParse.js';

/** The last 36 months of every series (each country's own last 36, so one the IMF updates late still has its
 *  window), from the latest version of the dataflow (the answer names the version it is). */
export const RSUI_URL = 'https://api.imf.org/external/sdmx/2.1/data/IMF.WHD,RSUI,latest/all?lastNObservations=36';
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
  /** A newer version the page offers that was not read (a format the terminal does not read, a file that
   *  could not be read, or one that could not be downloaded this time), and why. */ newerNotRead?: P.DataLink & { reason?: string };
  /** The authors' dated note on the page about the latest update. */ pageNote?: P.PageNote;
}

/** An IMF answer with fewer countries than this is not the whole index (it covers about 133): the
 *  last good copy stays, so the map does not go blank after a bad answer. The checks lower it for
 *  their ten-country copy. */
export const RSUI_LIMITS = { minCountries: 100 };
/** The IMF index, cached a day. `grace: 0` waits for a fresh copy once the day is up (the job). */
export const rsuiData = (opts: { grace?: number; maxAgeSec?: number } = {}) => cached<P.RsuiData>(RSUI_KEY, DAY, async () => {
  const d = P.parseRsuiXml(await fetchText(RSUI_URL, {}, 60_000));
  const n = Object.keys(d.countries).length;
  if (n < RSUI_LIMITS.minCountries) throw new Error(`The IMF answer held ${n} countr${n === 1 ? 'y' : 'ies'}: too few to be the whole index (about 133), so it is not used`);
  return d;
}, opts);

/** A version that could not be read: its words are kept, and the same file is not tried again. */
class Unreadable extends Error {}
const UNREADABLE_KV = 'coups:unreadable';
/** What the cache keeps beside a copy of the list: which file it is and the file's own validators. */
interface HeldCoup { file: string; etag?: string; lastModified?: string; notRead?: string }
const heldCoup = (v?: Conditional): HeldCoup | undefined => { try { const h = v?.etag ? JSON.parse(v.etag) : undefined; return h && typeof h.file === 'string' ? h : undefined; } catch { return undefined; } };
const nameToIso3 = (n: string) => countryIdByName(n)?.replace(/^country:/, '');
/** Read one file of the list. With `held` (the same file as the copy held), only a changed file is
 *  downloaded: the CSV with If-None-Match, a spreadsheet after a HEAD that compares its ETag. */
async function readCoupFile(f: P.DataLink, held?: HeldCoup): Promise<NotModified | { parsed: P.CoupParse; etag?: string; lastModified?: string }> {
  if (f.ext === 'csv') {
    const v: Conditional = held ? { etag: held.etag, lastModified: held.lastModified } : {};
    const t = await fetchConditional(f.url, v, {}, 30_000);
    if (t === NOT_MODIFIED) return t;
    let parsed: P.CoupParse;
    try { parsed = P.parseCoupCsv(t, { nameToIso3 }); } catch (e: any) { throw new Unreadable(String(e?.message || e)); }
    return { parsed, etag: v.next?.etag, lastModified: v.next?.lastModified };
  }
  if (f.ext === 'xls') throw new Unreadable('the old Excel format (.xls) is not read');
  if (held?.etag) { const h = await headInfo(f.url, { timeoutMs: 30_000 }); if (h.ok && h.etag === held.etag) return NOT_MODIFIED; }
  const res = await netFetch(f.url, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: 60_000 });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(f.url).host}`);
  const buf = Buffer.from(await res.arrayBuffer());
  let shared = '', sheet = '';
  try {
    await zipLines(buf, (l) => { shared += `${l}\n`; }, /^xl\/sharedStrings\.xml$/i).catch((e) => { if (!/no matching file/.test(String(e?.message))) throw e; });
    await zipLines(buf, (l) => { sheet += `${l}\n`; }, /^xl\/worksheets\/sheet\d*\.xml$/i);
  } catch (e: any) { throw new Unreadable(`the spreadsheet could not be opened (${String(e?.message || e)})`); }
  let parsed: P.CoupParse;
  try { parsed = P.parseCoupCsv(P.rowsToCsv(P.xlsxSheetRows(shared, sheet)), { nameToIso3 }); } catch (e: any) { throw new Unreadable(String(e?.message || e)); }
  return { parsed, etag: res.headers.get('etag') || undefined, lastModified: res.headers.get('last-modified') || undefined };
}
/** A newer version that cannot be read: one "data" change per file, and the file is not tried again. */
function noteUnreadable(f: P.DataLink, reason: string, using?: P.DataLink) {
  kvSet(UNREADABLE_KV, { file: f.file, reason, at: new Date().toISOString() });
  recordChange({ key: `data:coups:unreadable:${f.file}`, kind: 'data', entityIds: [], sourceId: 'powell-thyne-coups', quality: 'curated', importance: 5, url: COUP_PAGE, at: f.date ? `${f.date}T12:00:00Z` : new Date().toISOString(),
    title: `Coup list: the newest version (${f.file}${f.date ? `, ${P.dateLabel(f.date)}` : ''}) could not be read`,
    detail: `${reason}. ${using ? `The terminal keeps using ${using.file} until a version it can read appears` : 'The terminal keeps its last good copy'}; attempts added in the new version are not announced meanwhile. Importance 5: a source the terminal depends on changed.` });
}
/** The coup list, cached a week for pages; the job reads it every six hours (`maxAgeSec`): the dataset
 *  page first (the newest file it offers), then that file only when it is new or changed. */
export const coupData = (opts: { grace?: number; maxAgeSec?: number } = {}) => cached<CoupPayload>(COUP_KEY, 7 * DAY, async (v?: Conditional) => {
  const html = await fetchText(COUP_PAGE, {}, 30_000);
  const files = P.findCoupFiles(html, COUP_PAGE);
  if (!files.newest) throw new Error('The coup dataset page lists no CSV file of the coup list (nor a spreadsheet)');
  const held = heldCoup(v); const pageNote = P.findCoupNote(html);
  const bad = kvGet<{ file: string; reason: string } | null>(UNREADABLE_KV, null);
  // The newest file first. When it cannot be read, the newest other file stands in: the version held (if
  // the page still offers it) or the newest CSV, whichever is newer, so a copy never goes back in time.
  const heldLink = held ? files.links.find((l) => l.file === held.file) : undefined;
  const others = [heldLink, files.csv].filter((x): x is P.DataLink => !!x && x.url !== files.newest!.url)
    .filter((x, i, a) => a.findIndex((y) => y.url === x.url) === i).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const order = [files.newest, ...others.slice(0, 1)];
  let notRead: (P.DataLink & { reason?: string }) | undefined;
  for (const f of order) {
    const fallback = f !== files.newest;
    if (!fallback && bad?.file === f.file && order.length > 1) { notRead = { ...f, reason: bad.reason }; continue; }
    const same = held?.file === f.file && (held.notRead || '') === (notRead?.file || '');
    let got: Awaited<ReturnType<typeof readCoupFile>>;
    try { got = await readCoupFile(f, same ? held : undefined); } catch (e: any) {
      const reason = String(e?.message || e).slice(0, 200);
      if (e instanceof Unreadable && f.ext !== 'csv' && !fallback) { noteUnreadable(f, reason, order[1]); notRead = { ...f, reason }; continue; }
      if (e instanceof Unreadable && f.file !== held?.file) noteUnreadable(f, reason);
      // The newest file did not download this time: the CSV stands in, and the run is tried again soon.
      if (!fallback && order.length > 1 && !(e instanceof Unreadable)) { notRead = { ...f, reason: `could not be downloaded this time (${reason})` }; continue; }
      throw e;
    }
    if (got === NOT_MODIFIED) return NOT_MODIFIED;
    const parsed = got.parsed;
    if (parsed.rows.length < COUP_LIMITS.minRows) {
      const why = `The coup list (${f.file}) read as ${parsed.rows.length} rows${parsed.skipped.length ? ` (${parsed.skipped.length} more could not be read)` : ''}: too few to be the whole list, so it is not used`;
      if (f.ext !== 'csv' && !fallback) { noteUnreadable(f, why, order[1]); notRead = { ...f, reason: why }; continue; }
      throw new Error(why);
    }
    if (!fallback && bad?.file === f.file) kvSet(UNREADABLE_KV, null);
    if (v) v.next = { etag: JSON.stringify({ file: f.file, etag: got.etag, lastModified: got.lastModified, notRead: notRead?.file } satisfies HeldCoup) };
    return { pageUrl: COUP_PAGE, file: f, ...(notRead ? { newerNotRead: notRead } : {}), ...(pageNote ? { pageNote } : {}), ...parsed };
  }
  throw new Error(`No file of the coup list could be read: ${notRead?.reason || 'none offered'}`);
}, { ...opts, conditional: true });

nameProvider('imf-rsui', 'IMF Reported Social Unrest Index (SDMX)', 'imf-rsui');
nameProvider('coups', 'Powell & Thyne coup list (dataset page and CSV)', 'powell-thyne-coups');
registerChangeKind('coup', 'Coup attempts', '🪖');
registerChangeKind('unrest', 'Major unrest flagged (IMF)', '✊');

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
  newerNotRead: r.data.newerNotRead ? { file: r.data.newerNotRead.file, date: r.data.newerNotRead.date, url: r.data.newerNotRead.url, reason: r.data.newerNotRead.reason } : undefined,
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
export function emitCoupChanges(payload: Pick<CoupPayload, 'rows' | 'version'>, now = Date.now(), late?: number) {
  const previous = kvGet<Record<string, P.CoupOutcome> | null>(OUTCOMES_KV, null);
  // After the terminal was off, attempts added meanwhile are marked as found late.
  const items = P.coupChanges(payload.rows, { now, previous: previous || undefined, pageUrl: COUP_PAGE, sourceId: 'powell-thyne-coups', version: payload.version }).map((c) => (late !== undefined ? lateChange(c, late) : c));
  const r = emitNew('powell-thyne-coups', items);
  kvSet(OUTCOMES_KV, Object.fromEntries(payload.rows.map((x) => [P.attemptKey(x), x.outcome])));
  return r;
}

/** Months the IMF flags as major unrest, as they are published (provisional months wait until they are
 *  not): one change per country and month, the first read a silent baseline. */
export function rsuiFlagChanges(d: P.RsuiData, late?: number): Change[] {
  return P.flaggedMonths(d).filter((f) => !f.provisional && byIso3.has(f.iso3)).map((f) => {
    const c: Change = { key: `unrest:flag:${f.iso3}:${f.month}`, kind: 'unrest', entityIds: [`country:${f.iso3}`], sourceId: 'imf-rsui', quality: 'estimate', importance: 6, url: RSUI_PAGE, at: `${f.month}-01T00:00:00Z`,
      title: `${place(f.iso3).name}: the IMF flags ${P.monthLabel(f.month)} as a month of major unrest`,
      detail: `IMF Reported Social Unrest Index ${f.value == null ? '' : `${P.fmtIndex(f.value)} `}for ${P.monthLabel(f.month)}${f.events != null ? `, ${f.events} event${f.events === 1 ? '' : 's'} reported` : ''}. The index counts press reports of unrest; the IMF publishes it about three months after the month.` };
    return late !== undefined ? lateChange(c, late) : c;
  });
}

// ───────────────────────── The two jobs ─────────────────────────
let started = false;
const loop: { at?: string; detail?: string } = {};
/** When a round last ran and what it found (for the page and the Data page). */
export const unrestStatus = () => ({ at: loop.at, detail: loop.detail });
type Ctx = Partial<Pick<JobContext, 'maxAgeSec' | 'lastSuccessAt' | 'gapMs'>>;
const lateSince = (ctx: Ctx) => (ctx.lastSuccessAt && (ctx.gapMs ?? 0) >= 6 * 3600_000 ? ctx.lastSuccessAt : undefined);
/** What was last told to open pages, per source, kept across restarts (a restart is not new information). */
const changedSince = (k: string, sig: string) => { const kk = `unrest:sig:${k}`; const was = kvGet<string | null>(kk, null); if (was !== sig) kvSet(kk, sig); return was !== null && was !== sig; };
/** The IMF index: read (daily), its newly flagged months recorded. */
async function rsuiPart(ctx: Ctx = {}) {
  const r = await rsuiData({ grace: 0, maxAgeSec: ctx.maxAgeSec });
  const flags = r.stale ? { recorded: 0 } : emitNew('imf-rsui-flags', rsuiFlagChanges(r.data, lateSince(ctx)), undefined, { minBaseline: 0 });
  const sig = crypto.createHash('sha1').update(`${r.data.latest}|${JSON.stringify(Object.keys(r.data.countries).map((k) => [k, r.data.countries[k].index]))}`).digest('hex');
  const version = r.data.meta.version ? `IMF.WHD:RSUI(${r.data.meta.version})` : 'version not stated';
  return { r, recorded: flags.recorded, changed: changedSince('rsui', sig) || flags.recorded > 0,
    detail: `IMF index (${version}): ${Object.keys(r.data.countries).length} countries to ${r.data.latest}${r.stale ? ' (older copy: the IMF did not answer)' : ''}${flags.recorded ? `, ${flags.recorded} newly flagged month${flags.recorded === 1 ? '' : 's'}` : ''}` };
}
/** The coup list: the page (every six hours), the file when it is new or changed, new attempts recorded. */
async function coupPart(ctx: Ctx = {}, now = Date.now()) {
  const c = await coupData({ grace: 0, maxAgeSec: ctx.maxAgeSec });
  const recorded = c.stale ? 0 : emitCoupChanges(c.data, now, lateSince(ctx)).recorded;
  const nr = c.data.newerNotRead;
  return { c, recorded, changed: changedSince('coups', `${c.data.file.file}|${c.data.version}|${c.data.rows.length}`) || recorded > 0, retry: !!nr && /this time/.test(nr.reason || ''),
    detail: `coup list ${c.data.version || c.data.file.file}: ${c.data.rows.length} attempts${recorded ? `, ${recorded} new` : ''}${c.stale ? ' (older copy: the dataset page did not answer)' : ''}${nr ? `; newer ${nr.file} not read${nr.reason ? ` (${nr.reason.slice(0, 120)})` : ''}` : ''}` };
}
/** One round of both (the checks; each job runs its own part). */
export async function unrestCycle(now = Date.now()) {
  const parts: string[] = []; let recorded = 0; let failed = 0, stale = 0; const fetched: string[] = []; let changed = false;
  try { const a = await rsuiPart(); parts.push(a.detail); recorded += a.recorded; changed ||= a.changed; fetched.push(a.r.fetchedAt); if (a.r.stale) stale++; } catch (e: any) { failed++; parts.push(`IMF index: ${String(e?.message || e).slice(0, 160)}`); }
  try { const b = await coupPart({}, now); parts.push(b.detail); recorded += b.recorded; changed ||= b.changed; fetched.push(b.c.fetchedAt); if (b.c.stale) stale++; } catch (e: any) { failed++; parts.push(`coup list: ${String(e?.message || e).slice(0, 160)}`); }
  Object.assign(loop, { at: new Date(now).toISOString(), detail: parts.join(' · ') });
  publishRun('unrest', changed);
  return { recorded, detail: loop.detail, failed, stale, changed, fetchedAt: fetched.sort()[0] };
}
export const _test = { coupPart, rsuiPart };
export function startUnrest() {
  if (started) return; started = true;
  // The IMF index is monthly, about three months behind: read daily.
  registerJob({
    id: 'unrest', label: 'Reported social unrest (IMF)', group: 'world', everyMs: 24 * 3600_000, firstDelayMs: 25_000, sourceIds: ['imf-rsui'],
    rhythm: 'monthly, about three months after the month (read daily)', expectNewestDays: 160,
    run: async (ctx) => {
      const a = await rsuiPart(ctx);
      Object.assign(loop, { at: new Date().toISOString(), detail: a.detail });
      publishRun('unrest', a.changed);
      return { detail: a.detail, fresh: !a.r.stale, fetchedAt: a.r.fetchedAt, newest: a.r.data.latest, recorded: a.recorded, changed: a.changed };
    },
  });
  // The coup list changes with each new version, which the authors post within days of an attempt.
  registerJob({
    id: 'coups', label: 'Coup attempts (Powell & Thyne list)', group: 'world', everyMs: 6 * 3600_000, firstDelayMs: 30_000, sourceIds: ['powell-thyne-coups'],
    rhythm: 'with each new version of the list (the dataset page checked every six hours)',
    run: async (ctx) => {
      const b = await coupPart(ctx);
      publishRun('unrest', b.changed);
      // The list's own date: the version (V2026.08.29) or the file's date.
      const v = /^V(\d{4})\.(\d{2})\.(\d{2})$/.exec(b.c.data.version || '');
      return { detail: b.detail, fresh: !b.c.stale && !b.retry, fetchedAt: b.c.fetchedAt, newest: v ? `${v[1]}-${v[2]}-${v[3]}` : b.c.data.file.date, recorded: b.recorded, changed: b.changed };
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
