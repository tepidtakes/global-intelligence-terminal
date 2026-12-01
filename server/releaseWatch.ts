// New editions of slow sources, found when they are published (job 'release-watch', every 6 hours),
// with one small request per family instead of downloading the figures again:
//   • World Bank: its list of databases (/v2/sources, about 13 KB) gives each one's update date: the
//     World Development Indicators and the International Debt Statistics (the governance indicators
//     are the country-risk job's, server/risk.ts, which watches their editions itself);
//   • IMF: the DataMapper's catalogue (about 48 KB) names the World Economic Outlook edition and each
//     series' last-modified time;
//   • FOMC projections: FRED's Last-Modified on the median federal funds rate projection (FEDTARMD);
//   • World Bank income groups: its country list, read daily (the groups change each 1 July).
// On a new edition, copies of the older one count as expired (World Bank series wherever they are
// asked for, through the edition kept in server/providers.ts; IMF copies through invalidate('imf'); the
// FOMC series by key), the featured series are read again at once, the connectors built on them run
// soon (economy weights, World Bank–IMF checks, indicator catalog), open pages are told, and the edition
// is recorded as one change. A new World Economic Outlook also gives one change per large economy whose
// growth or inflation projection for the year moved by half a point or more. The first reading of each
// family is the starting point and announces nothing.
import crypto from 'node:crypto';
import { wbSourcesAll, noteWbEdition, wbIndicatorAll, wbCountryMeta, noteIncomeGroups, WB_INDICATORS, WB_SOURCES } from './providers.js';
import { imfMeta, imfIndicator, IMF_INDICATORS, mapLimit } from './markets.js';
import { invalidate, headInfo, fetchText } from './cache.js';
import { recordChange, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { registerJob, runJobSoon, type JobContext } from './schedule.js';
import { getEntity, relsOfType } from './graph.js';
import { gdpRanking } from './web/weights.js';
import { warmFiscal } from './budgets.js';
import { publish } from './live.js';
import { dateWords } from './cbankParse.js';

const HOUR = 3600_000;
/** The World Bank databases watched here (source id → its source id in the terminal). */
export const WATCHED_WB = [2, 6];
/** The connectors built on these figures, run soon after a new edition. */
const DEPENDENT = ['economy-weights', 'cross-source-checks', 'indicator-catalog'];
/** Per-country Outlook changes: only the largest economies (by share of world GDP), so a new edition is
 *  a handful of changes, not one per country; the rest are counted in the edition's own change. */
export const WEO_MOVES = { minPoints: 0.5, economies: 20, top: 10 };
/** The FOMC's projections, as FRED keeps them (the median, and the longer run where it is given). */
export const SEP_SERIES = ['FEDTARMD', 'GDPC1MD', 'UNRATEMD', 'PCECTPIMD', 'JCXFEMD', 'FEDTARMDLR', 'GDPC1MDLR', 'UNRATEMDLR', 'PCECTPIMDLR'];
const SEP_URL = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=FEDTARMD';

/** Growth and inflation projections per economy, for one year. */
export interface WeoYear { growth: Record<string, number>; inflation: Record<string, number> }
/** An edition's projections for its own year and the next (the next edition's own year is this one's next). */
export interface WeoSnap { edition?: string; years: Record<string, WeoYear> }
export interface ReleaseState {
  wb?: Record<string, string>;
  /** `pending`: a new edition whose projections could not be read yet, with the edition before's for the
   *  same year: the next round reads them and names the revisions (see watchReleases). */
  imf?: { edition?: string; modified: Record<string, string>; snap?: WeoSnap; pending?: { year: string; before: WeoYear } };
  sep?: { lastModified: string; values?: Record<string, number> };
}
export const STATE_KV = 'release:state';
const loadState = () => kvGet<ReleaseState>(STATE_KV, {});
const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const fmt1 = (v: number) => `${v.toFixed(1)}%`;
const editionYear = (label?: string, fallback = new Date().getUTCFullYear()) => /\b(\d{4})\b/.exec(label || '')?.[1] ?? String(fallback);

/** The growth and inflation projections of every economy for the edition's year and the next, from the
 *  copies held now. */
async function weoSnapshot(edition: string | undefined, opts: { maxAgeSec?: number; grace?: number } = {}): Promise<WeoSnap> {
  const [g, i] = await Promise.all([imfIndicator('NGDP_RPCH', opts), imfIndicator('PCPIPCH', opts)]);
  // Only figures read now: when the IMF does not answer, the cache serves the copy held, marked stale, and
  // after a new edition that copy is the edition before's. Taken as the new projections it would hide every
  // revision and become the next starting point, so it fails the snapshot (the round is tried again).
  if (g.stale || i.stale) throw new Error('The IMF’s growth and inflation series could not be read again: only older copies');
  const y = Number(editionYear(edition));
  const pick = (t: Record<string, Record<string, number>>, year: string) => Object.fromEntries(Object.entries(t).flatMap(([iso3, ys]) => (typeof ys[year] === 'number' ? [[iso3, ys[year]]] : [])));
  return { edition, years: Object.fromEntries([String(y), String(y + 1)].map((year) => [year, { growth: pick(g.data, year), inflation: pick(i.data, year) }])) };
}
export interface WeoMove { iso3: string; what: 'growth' | 'inflation'; from: number; to: number; rank: number }
/** The large economies whose projection for the year moved by `minPoints` or more between two editions. */
export function weoMoves(before: WeoYear, after: WeoYear, ranked: string[], o = WEO_MOVES): { moves: WeoMove[]; all: number } {
  const moves: WeoMove[] = []; let all = 0;
  for (const what of ['growth', 'inflation'] as const) for (const [iso3, to] of Object.entries(after[what])) {
    const from = before[what][iso3]; if (typeof from !== 'number' || Math.abs(to - from) < o.minPoints) continue;
    all++;
    const rank = ranked.indexOf(iso3);
    if (rank >= 0 && rank < o.economies) moves.push({ iso3, what, from, to, rank });
  }
  return { moves: moves.sort((a, b) => a.rank - b.rank || (a.what === 'growth' ? -1 : 1)), all };
}
const weoChange = (m: WeoMove, edition: string, year: string, at: string): Change => {
  const name = getEntity(`country:${m.iso3}`)?.name || m.iso3;
  const up = m.to > m.from;
  const what = m.what === 'growth' ? 'growth' : 'inflation';
  return {
    key: `release:imf:${hash(edition)}:${m.iso3}:${m.what}`, kind: 'econ', entityIds: [`country:${m.iso3}`, 'igo:imf'],
    title: `IMF ${up ? 'raised' : 'cut'} its ${year} ${what} projection for ${name} to ${fmt1(m.to)} from ${fmt1(m.from)} (${edition})`,
    detail: `${m.what === 'growth' ? 'Real GDP growth' : 'Inflation, average consumer prices'} for ${year}: ${fmt1(m.to)} in the ${edition}, ${fmt1(m.from)} in the edition before. A projection, not an outcome. Importance ${m.rank < WEO_MOVES.top ? 6 : 5}: a revision of half a point or more for one of the ${m.rank < WEO_MOVES.top ? WEO_MOVES.top : WEO_MOVES.economies} largest economies.`,
    url: 'https://www.imf.org/en/Publications/WEO', sourceId: 'imf-weo', quality: 'estimate', importance: m.rank < WEO_MOVES.top ? 6 : 5, at,
  };
};

/** The FOMC projection file as FRED serves it (observation_date, FEDTARMD): year → median rate. */
export function parseSep(csv: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of csv.trim().split(/\r?\n/).slice(1)) { const [d, v] = line.split(','); if (/^\d{4}/.test(d || '') && Number.isFinite(Number(v)) && v?.trim() !== '') out[d.slice(0, 4)] = Number(v); }
  return out;
}

export interface WatchResult { detail: string; fresh: boolean; recorded: number; newest?: string; fetchedAt?: string; editions: string[] }
export async function watchReleases(ctx: Partial<JobContext> = {}): Promise<WatchResult> {
  const now = ctx.now ?? Date.now(); const nowIso = new Date(now).toISOString();
  const st = loadState(); const problems: string[] = []; const lines: string[] = []; const editions: string[] = [];
  const dates: { what: string; day: string }[] = []; const fetched: string[] = [];
  const late = ctx.lastSuccessAt != null && now - ctx.lastSuccessAt > 12 * HOUR; // the terminal was off for a round or more
  const rec = (c: Change) => (recordChange(late ? lateChange(c, ctx.lastSuccessAt!) : c) ? 1 : 0);
  let recorded = 0;
  const run = new Set<string>();

  // ── World Bank databases
  try {
    const r = await wbSourcesAll({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
    fetched.push(r.fetchedAt);
    if (r.stale) problems.push(`World Bank list of databases: an older copy (read ${r.fetchedAt.slice(0, 16).replace('T', ' ')} UTC) is in use`);
    const wb = { ...(st.wb || {}) };
    for (const id of WATCHED_WB) {
      const rec0 = r.data[id]; const lu = rec0?.lastUpdated; const meta = WB_SOURCES[id];
      if (!lu) { problems.push(`World Bank: no update date for ${meta?.name || `source ${id}`}`); continue; }
      dates.push({ what: meta?.name || rec0.name, day: lu });
      const prev = wb[id];
      if (!prev || r.stale) { if (!prev && !r.stale) { wb[id] = lu; noteWbEdition(id, lu, nowIso); } lines.push(`${rec0.name} ${dateWords(lu)}`); continue; }
      if (lu <= prev) { lines.push(`${rec0.name} ${dateWords(lu)}`); continue; }
      // A new edition: older copies of its series are read again wherever they are asked for.
      noteWbEdition(id, lu, nowIso); wb[id] = lu; editions.push(`${rec0.name} ${lu}`);
      let rewarmed = 0;
      if (id === 2) {
        const codes = Object.keys(WB_INDICATORS);
        await mapLimit(codes, 3, async (code) => { try { const x = await wbIndicatorAll(code, undefined, 2, { grace: 0 }); if (!x.stale) rewarmed++; } catch { /* read again when asked */ } });
        DEPENDENT.forEach((j) => run.add(j));
      }
      recorded += rec({
        key: `release:wb:${id}:${lu}`, kind: 'data', entityIds: getEntity('igo:world-bank') ? ['igo:world-bank'] : [],
        title: `World Bank: new edition of the ${rec0.name}, dated ${dateWords(lu)}`,
        detail: `The World Bank’s ${rec0.name} database is dated ${dateWords(lu)} (the edition before, ${dateWords(prev)}). The terminal reads its series again${id === 2 ? `: ${rewarmed} of ${Object.keys(WB_INDICATORS).length} featured series re-read now, the economy weights, the World Bank–IMF checks and the indicator catalog soon` : ' wherever they are asked for'}. Importance 4: a new edition of annual statistics, with revisions to past years.`,
        url: id === 2 ? 'https://datacatalog.worldbank.org/search/dataset/0037712' : 'https://www.worldbank.org/en/programs/debt-statistics/ids', sourceId: meta?.sourceId || 'world-bank-wdi', quality: 'official', importance: 4, at: `${lu}T00:00:00Z`,
      });
      lines.push(`${rec0.name} ${dateWords(lu)} (new)`);
      publish('wb');
    }
    st.wb = wb;
  } catch (e: any) { problems.push(`World Bank list of databases: ${String(e?.message || e).slice(0, 140)}`); }

  // ── IMF World Economic Outlook
  try {
    const r = await imfMeta({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
    fetched.push(r.fetchedAt);
    const edition = r.data.source; const modified = r.data.modified || {};
    const featured = Object.keys(IMF_INDICATORS);
    const newestMod = featured.map((c) => modified[c]).filter(Boolean).sort().at(-1);
    if (newestMod) dates.push({ what: edition || 'IMF World Economic Outlook', day: newestMod.slice(0, 10) });
    // The source's own date for an edition and its revisions: the day the catalogue says the series last
    // changed ("2027-04-14 15:00:00", no time zone given, so the day only); the round's time without it.
    const editionAt = newestMod && /^\d{4}-\d{2}-\d{2}/.test(newestMod) ? `${newestMod.slice(0, 10)}T00:00:00Z` : nowIso;
    /** The large economies whose projection for `year` moved between the edition before and `after`, each recorded once. */
    const revisions = async (ed: string, year: string, before: WeoYear, after: WeoSnap) => {
      const ranked = (await gdpRanking()).map((x) => x.iso3);
      const got = after.years[year] ? weoMoves(before, after.years[year], ranked) : { moves: [] as WeoMove[], all: 0 };
      for (const m of got.moves) recorded += rec(weoChange(m, ed, year, editionAt));
      return got;
    };
    if (r.stale) problems.push(`IMF catalogue: an older copy (read ${r.fetchedAt.slice(0, 16).replace('T', ' ')} UTC) is in use`);
    else if (!st.imf) {
      // The starting point: the edition and the projections now held, to compare the next edition with.
      // Without the projections it is no whole starting point: the round is not fresh, and the next one
      // takes them (below), so the next edition's revisions can be named.
      const snap = await weoSnapshot(edition, { grace: 0 }).catch(() => undefined);
      st.imf = { edition, modified, ...(snap ? { snap } : {}) };
      lines.push(`${edition || 'IMF World Economic Outlook'} (first reading)`);
      if (!snap) problems.push('IMF projections (growth, inflation) not read: taken at the next round, as the starting point for the next edition');
    } else {
      const changedCodes = featured.filter((c) => modified[c] && modified[c] !== st.imf!.modified?.[c]);
      const newEdition = !!edition && edition !== st.imf.edition;
      if (newEdition || changedCodes.length) {
        // Every IMF DataMapper copy (the WEO series, the Fiscal Monitor's, the catalogue's own) counts as expired.
        invalidate('imf', nowIso);
        let rewarmed = 0;
        await mapLimit(featured, 3, async (code) => { try { const x = await imfIndicator(code, { grace: 0 }); if (!x.stale) rewarmed++; } catch { /* read again when asked */ } });
        await warmFiscal().catch(() => undefined);
        DEPENDENT.forEach((j) => run.add(j));
        publish('imf');
        if (newEdition) {
          editions.push(edition!);
          const year = editionYear(edition);
          const after = await weoSnapshot(edition, { grace: 0 }).catch(() => undefined);
          // Like with like: the edition before gave projections for this year too (its own year or its next).
          const before = st.imf.snap?.years?.[year];
          const { moves, all } = after && before ? await revisions(edition!, year, before, after) : { moves: [] as WeoMove[], all: 0 };
          const list = moves.slice(0, 8).map((m) => `${getEntity(`country:${m.iso3}`)?.name || m.iso3} ${m.what} ${fmt1(m.from)} → ${fmt1(m.to)}`);
          recorded += rec({
            key: `release:imf:${hash(edition!)}`, kind: 'data', entityIds: getEntity('igo:imf') ? ['igo:imf'] : [],
            title: `IMF: ${edition} published`,
            detail: `The IMF’s DataMapper now gives the ${edition} (the edition before: ${st.imf.edition || 'not recorded'}). ${after && before ? `${all} projection${all === 1 ? '' : 's'} of growth or inflation for ${year} moved by half a point or more${moves.length ? `; among the ${WEO_MOVES.economies} largest economies: ${list.join('; ')}` : ''}. ` : !after && before ? 'Its growth and inflation projections could not be read yet: the revisions for the largest economies follow when they are. ' : ''}The terminal re-read its ${rewarmed} featured series; the economy weights, the World Bank–IMF checks and the indicator catalog run again soon. Importance 5: a new edition of the IMF’s forecasts.`,
            url: 'https://www.imf.org/en/Publications/WEO', sourceId: 'imf-weo', quality: 'official', importance: 5, at: editionAt,
          });
          // Projections not read: the edition is announced now, and the edition before's projections are kept,
          // so the next round (tried again within minutes) reads the new ones and names the revisions.
          st.imf = { edition, modified, ...(after ? { snap: after } : before ? { pending: { year, before } } : {}) };
          if (!after) problems.push(`IMF: the projections of the ${edition} could not be read yet${before ? '; the revisions for the largest economies follow at the next round' : ''}`);
          lines.push(`${edition} (new)`);
        } else {
          // The same edition, revised: the copies are read again; no change is announced for a revision.
          const pending = st.imf.pending;
          const read = await weoSnapshot(edition, { grace: 0 }).catch(() => undefined);
          if (read && pending && edition) await revisions(edition, pending.year, pending.before, read);
          const snap = read ?? st.imf.snap;
          st.imf = { edition, modified, ...(snap ? { snap } : {}), ...(!read && pending ? { pending } : {}) };
          if (!read && pending) problems.push(`IMF projections of the ${edition} still not read: tried again at the next round`);
          lines.push(`${edition || 'IMF World Economic Outlook'}: ${changedCodes.length} series revised and read again`);
        }
      } else {
        // The same edition, but no projections kept yet (they could not be read at the first reading).
        // After a new edition whose projections could not be read: read now, and the revisions named.
        if (!st.imf.snap && (!edition || edition === st.imf.edition)) {
          const snap = await weoSnapshot(edition, { grace: 0 }).catch(() => undefined);
          const pending = st.imf.pending;
          if (snap) {
            if (pending && edition) { const got = await revisions(edition, pending.year, pending.before, snap); lines.push(`${edition}: projections now read, ${got.moves.length} revision${got.moves.length === 1 ? '' : 's'} among the ${WEO_MOVES.economies} largest economies`); }
            else lines.push(edition || 'IMF World Economic Outlook');
            st.imf = { edition: st.imf.edition, modified: st.imf.modified, snap };
          } else { problems.push('IMF projections (growth, inflation) still not read: tried again at the next round'); lines.push(edition || 'IMF World Economic Outlook'); }
        } else lines.push(edition || 'IMF World Economic Outlook');
      }
    }
  } catch (e: any) { problems.push(`IMF catalogue: ${String(e?.message || e).slice(0, 140)}`); }

  // ── FOMC Summary of Economic Projections (via FRED)
  try {
    const h = await headInfo(SEP_URL, { timeoutMs: 20000 });
    if (!h.ok || !h.lastModified) throw new Error(`FRED answered ${h.status}${h.lastModified ? '' : ' without a Last-Modified date'} for the FOMC projections`);
    fetched.push(nowIso);
    const lm = new Date(h.lastModified).toISOString();
    dates.push({ what: 'FOMC projections', day: lm.slice(0, 10) });
    if (!st.sep) {
      // The starting point: the date and the medians as they stand (86 bytes), to compare the next edition with.
      const values = parseSep(await fetchText(`${SEP_URL}&cosd=${new Date(now).getUTCFullYear() - 1}-01-01`, {}, 20000).catch(() => ''));
      st.sep = { lastModified: lm, ...(Object.keys(values).length ? { values } : {}) }; lines.push(`FOMC projections of ${dateWords(lm.slice(0, 10))}`);
    }
    else if (lm > st.sep.lastModified) {
      for (const id of SEP_SERIES) invalidate(`fred:${id}`, nowIso);
      const values = parseSep(await fetchText(`${SEP_URL}&cosd=${new Date(now).getUTCFullYear() - 1}-01-01`, {}, 20000));
      const years = Object.keys(values).sort();
      const fed = relsOfType('country:USA', 'central_bank_of', 'in')[0]?.from;
      editions.push(`FOMC projections ${lm.slice(0, 10)}`);
      recorded += rec({
        key: `release:sep:${lm.slice(0, 10)}`, kind: 'data', entityIds: ['country:USA', ...(fed ? [fed] : [])],
        title: `FOMC projections updated: median federal funds rate ${years.slice(0, 3).map((y) => `${values[y]}% for ${y}`).join(', ') || 'not yet given'}`,
        detail: `The Federal Reserve’s Summary of Economic Projections, as FRED gives it, was updated on ${dateWords(lm.slice(0, 10))}: the median of the committee’s projections of the federal funds rate at the end of ${years.map((y) => `${y} ${values[y]}%`).join(', ')}${st.sep.values ? ` (the edition before: ${Object.keys(st.sep.values).sort().slice(0, 3).map((y) => `${y} ${st.sep!.values![y]}%`).join(', ')})` : ''}. Projections, not decisions. Importance 6: the Fed’s own view of the path of rates.`,
        url: 'https://fred.stlouisfed.org/series/FEDTARMD', sourceId: 'fed-sep', quality: 'official', importance: 6, at: lm,
      });
      st.sep = { lastModified: lm, values };
      publish('fred');
      lines.push(`FOMC projections of ${dateWords(lm.slice(0, 10))} (new)`);
    } else lines.push(`FOMC projections of ${dateWords(st.sep.lastModified.slice(0, 10))}`);
  } catch (e: any) { problems.push(`FOMC projections (FRED): ${String(e?.message || e).slice(0, 140)}`); }

  // ── World Bank income groups (a fresh copy each day; each country that moved group is one change). Read
  // daily by design, so left out of the round's retrieval time (that of the edition dates read each round):
  // a copy under a day old is no run that "did not refresh". A copy that could not be read again is named.
  try {
    const m = await wbCountryMeta({ maxAgeSec: 24 * 3600 - 600, grace: 0 }); if (m.stale) problems.push('World Bank country list: an older copy is in use');
    else recorded += noteIncomeGroups(m.data, m.fetchedAt, { lateSince: late ? ctx.lastSuccessAt : undefined }).recorded;
  }
  catch (e: any) { problems.push(`World Bank country list: ${String(e?.message || e).slice(0, 140)}`); }

  kvSet(STATE_KV, st);
  for (const j of run) runJobSoon(j, 30_000);
  const oldest = [...dates].sort((a, b) => a.day.localeCompare(b.day))[0];
  const detail = [
    `Editions: ${lines.join('; ')}.`,
    editions.length ? `New since the last check: ${editions.join('; ')}; ${recorded} change${recorded === 1 ? '' : 's'} recorded.` : 'No new edition since the last check.',
    oldest ? `Oldest edition watched: ${oldest.what}, ${oldest.day}.` : '',
    problems.length ? `Not current: ${problems.join('; ')}.` : '',
  ].filter(Boolean).join(' ');
  return { detail, fresh: !problems.length, recorded, newest: oldest?.day, fetchedAt: fetched.sort()[0], editions };
}

registerJob({
  id: 'release-watch', label: 'New editions: World Bank databases, IMF World Economic Outlook, FOMC projections', group: 'markets', everyMs: 6 * HOUR, firstDelayMs: 90_000,
  sourceIds: ['world-bank-wdi', 'world-bank-ids', 'imf-weo', 'fed-sep', 'world-bank-class'],
  rhythm: 'World Bank databases a few times a year; the IMF’s Outlook in April and October; FOMC projections four times a year',
  run: async (ctx) => {
    const r = await watchReleases(ctx);
    return { detail: r.detail, fresh: r.fresh, recorded: r.recorded, changed: r.recorded > 0 || r.editions.length > 0, newest: r.newest, fetchedAt: r.fetchedAt };
  },
});
