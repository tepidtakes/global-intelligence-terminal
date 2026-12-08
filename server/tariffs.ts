// US tariffs from official, open sources:
//   • Tariff actions — Federal Register API: presidential proclamations and executive orders, USTR
//     (Section 301), Commerce (Section 232) and CBP notices. Anti-dumping and countervailing-duty
//     notices are counted separately as trade remedies (there are hundreds a year). The job 'tariffs'
//     reads the last week every hour, the whole last year every six hours, and the documents filed
//     for public inspection (the next issues, a day or more before publication) every hour; once a
//     week it checks that the agencies it searches still exist under the same names.
//   • Duties actually charged on imports from each country — US Census Bureau international trade
//     API: calculated duty ÷ imports for consumption, for the latest month, year to date, the month
//     before and the same month a year earlier. The job 'census-duties' (every six hours; the Census
//     publishes monthly). The API needs a free key: without one no request is sent.
// Every country's own applied tariff rates come from the World Bank (providers.ts, TM.TAX.*).
import { publishRun } from './live.js';
import { cached, fetchJson, notJsonError, refusedError } from './cache.js';
import { netFetch } from './net.js';
import { getEntity } from './graph.js';
import { recordChange, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { getTagger } from './newsroom.js';
import { countryIso } from './sanctions.js';
import { USER_AGENT } from './config.js';
import { registerJob, type JobContext } from './schedule.js';
import { registerKey, needsKey, keySet } from './keys.js';

const DAY_MS = 86400_000, HOUR_MS = 3600_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const fmtDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// ───────────────────────── Federal Register ─────────────────────────
export interface TariffAction {
  id: string; title: string; date: string; url: string; type: string; subtype?: string; agencies: string[]; kind: 'tariff' | 'trade-remedy'; countries: string[]; places: string[]; abstract?: string; effective?: string;
  /** Filed for public inspection, not yet published: when it was filed. `date` is the issue it is scheduled for. */
  pending?: { filedAt?: string; pdf?: string };
}
const FR_API = 'https://www.federalregister.gov/api/v1';
/** The agencies whose documents are searched. The weekly check reads the Federal Register's own list of
 *  agencies and records a change if one of these is no longer in it (its documents would be missed). */
export const FR_AGENCIES = ['trade-representative-office-of-united-states', 'international-trade-administration', 'u-s-customs-and-border-protection', 'executive-office-of-the-president', 'commerce-department'];
const FR_TERMS = ['tariff', 'duties', '"Section 232"', '"Section 301"'];
const FR_FIELDS = ['title', 'abstract', 'publication_date', 'html_url', 'document_number', 'type', 'subtype', 'agencies', 'effective_on'];
const REMEDY = /anti-?dumping|countervailing|less than fair value|sunset review|scope ruling|circumvention inquiry|administrative review/i;
const TARIFF_WORDS = /tariff|dut(y|ies)|section 232|section 301|section 201|reciprocal|harmonized tariff|import(s|ation)? of|trade agreement|retaliat|quota/i;
/** Days searched every hour; the whole year is searched every six hours. */
export const FR_RECENT_DAYS = 7;
/** A document the terminal had not seen is announced only if it is this recent (or not yet published):
 *  an older one appearing (a search that changed, a list that was cut short before) is history. */
export const FR_ANNOUNCE_DAYS = 30;
/** At most this many announced one by one in a run (after a long time off); the rest in one summary. */
export const FR_ANNOUNCE_MAX = 25;

const placesOf = (title: string, text: string) => [...new Set(getTagger().tag(title, text).map((t) => t.id).filter((id) => id.startsWith('country:') || id.startsWith('igo:')))].filter((id) => id !== 'country:USA');
export function parseFederalRegister(json: any): TariffAction[] {
  return (json?.results || []).map((d: any): TariffAction => {
    const title = String(d.title || ''); const abstract = d.abstract ? String(d.abstract) : '';
    const places = placesOf(title, abstract);
    return {
      id: String(d.document_number), title, date: String(d.publication_date || ''), url: String(d.html_url || ''), type: String(d.type || ''), subtype: d.subtype ? String(d.subtype) : undefined,
      agencies: (d.agencies || []).map((a: any) => a.name || a.raw_name).filter(Boolean), kind: REMEDY.test(`${title}. ${abstract}`) ? 'trade-remedy' : 'tariff',
      countries: places.filter((p) => p.startsWith('country:')).map((p) => p.slice(8)), places, abstract: abstract ? abstract.slice(0, 400) : undefined, effective: d.effective_on || undefined,
    };
  }).filter((a: TariffAction) => a.title && /^\d{4}-\d{2}-\d{2}$/.test(a.date) && (a.kind === 'trade-remedy' || TARIFF_WORDS.test(`${a.title} ${a.abstract || ''}`)));
}
/** Documents filed for public inspection (public-inspection-documents/current.json): the Federal
 *  Register's next issues, readable from the day before publication (special filings earlier). The same
 *  agencies and words as the documents search; the document number stays the same once published. */
export function parseInspection(json: any): TariffAction[] {
  const isoUtc = (v: unknown) => { const t = Date.parse(String(v || '')); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };
  return (Array.isArray(json?.results) ? json.results : []).flatMap((d: any): TariffAction[] => {
    const slugs: string[] = (d?.agencies || []).map((a: any) => String(a?.slug || '')).filter(Boolean);
    if (!slugs.some((s) => FR_AGENCIES.includes(s))) return [];
    const title = String(d.title || '').trim(); const subjects = [d.subject_1, d.subject_2, d.subject_3].filter((x) => typeof x === 'string' && x.trim()).join(' ');
    const date = String(d.publication_date || ''); const id = String(d.document_number || '');
    if (!title || !id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const kind = REMEDY.test(`${title}. ${subjects}`) ? 'trade-remedy' : 'tariff';
    if (kind === 'tariff' && !TARIFF_WORDS.test(`${title} ${subjects}`)) return [];
    const places = placesOf(title, subjects);
    const filedAt = isoUtc(d.filed_at);
    return [{
      id, title, date, url: String(d.html_url || `https://www.federalregister.gov/public-inspection/${id}`), type: String(d.type || ''),
      subtype: `${/Presidential/i.test(String(d.type || '')) ? 'Presidential document' : String(d.type || 'Document')} filed for public inspection${filedAt ? ` on ${fmtDay(filedAt)}` : ''}; to be published ${fmtDay(date)}`,
      agencies: (d.agencies || []).map((a: any) => a.name || a.raw_name).filter(Boolean), kind, countries: places.filter((p) => p.startsWith('country:')).map((p) => p.slice(8)), places,
      pending: { filedAt, pdf: typeof d.pdf_url === 'string' ? d.pdf_url : undefined },
    }];
  });
}
/** Documents per page of a search: the API's largest page (about 1.4 MB), so the whole year of the busiest
 *  search ("duties": about 1,600 documents a year, most of them trade remedies) takes two requests. */
export const FR_PER_PAGE = 1000;
/** Pages read per search for the year: 5,000 documents, three times the busiest search's year. A search with more
 *  is cut, and the Data page says so. */
let FR_YEAR_PAGES = 5;
export const frSearchUrl = (since: string, term: string, page: number) =>
  `${FR_API}/documents.json?per_page=${FR_PER_PAGE}&order=newest&conditions[publication_date][gte]=${since}&${FR_AGENCIES.map((a) => `conditions[agencies][]=${a}`).join('&')}&${FR_FIELDS.map((f) => `fields[]=${f}`).join('&')}&conditions[term]=${encodeURIComponent(term)}&page=${page}`;
export const FR_INSPECTION_URL = `${FR_API}/public-inspection-documents/current.json`;
export const FR_AGENCIES_URL = `${FR_API}/agencies`;
const uniqueNewest = (list: TariffAction[]) => { const seen = new Set<string>(); return list.filter((a) => !seen.has(a.id) && seen.add(a.id)).sort((a, b) => b.date.localeCompare(a.date)); };
/** Searches whose year had more documents than the terminal reads (kv; set at each read of the year). */
const YEAR_CUT_KV = 'tariffs:yearCut';
/** Set once the year has been read whole (FR_PER_PAGE documents a page): see refreshActions. */
const YEAR_READ_KV = 'tariffs:yearRead';
const WHOLE_YEAR_KV = 'tariffs:wholeYear';
/** Every document of the four searches published since `since`, up to `maxPages` pages each. An answer
 *  without a count is not the Federal Register's (a search with no match answers count 0). With `year`, a
 *  search cut at `maxPages` is noted (YEAR_CUT_KV), never silently. */
async function searchFr(since: string, maxPages: number, o: { year?: boolean } = {}) {
  const out: TariffAction[] = []; const cut: string[] = [];
  for (const term of FR_TERMS) {
    for (let page = 1; page <= maxPages; page++) {
      const j = await fetchJson(frSearchUrl(since, term, page), { 'User-Agent': USER_AGENT }, 60000);
      if (!j || typeof j !== 'object' || typeof j.count !== 'number') throw new Error('the Federal Register answered without a document count');
      out.push(...parseFederalRegister(j));
      if (!j?.next_page_url) break;
      if (page === maxPages) cut.push(`${term} (${j.count.toLocaleString('en-US')} documents)`);
    }
  }
  if (o.year) { kvSet(YEAR_CUT_KV, cut.length ? cut : null); kvSet(YEAR_READ_KV, true); }
  return uniqueNewest(out);
}
type ReadOpts = { maxAgeSec?: number };
/** How long the whole year's copy is used: it is read every six hours (about 6 requests); the week every hour. */
const FULL_TTL_SEC = 6 * 3600;
/** The whole last year: every six hours at most (about 6 requests of up to 1.4 MB). */
const fullList = () => cached('tariffs:federal-register:v2', FULL_TTL_SEC, () => searchFr(day(Date.now() - 365 * DAY_MS), FR_YEAR_PAGES, { year: true }), { grace: 0 });
/** The last week: every hour (4 small requests). */
const recentList = (o: ReadOpts) => cached('tariffs:fr:recent:v1', 3600, () => searchFr(day(Date.now() - FR_RECENT_DAYS * DAY_MS), 2), { grace: 0, maxAgeSec: o.maxAgeSec });
/** Documents filed for public inspection: every hour (one request, about 80–150 KB). */
const inspection = (o: ReadOpts) => cached('tariffs:fr:inspection:v1', 3600, async () => {
  const j = await fetchJson(FR_INSPECTION_URL, { 'User-Agent': USER_AGENT }, 30000);
  if (!j || typeof j !== 'object' || !Array.isArray(j.results)) throw new Error('the Federal Register’s public inspection list answered without a list of documents');
  return parseInspection(j);
}, { grace: 0, maxAgeSec: o.maxAgeSec });
/** The agencies the Federal Register knows (about 470, 700 KB): read once a week. */
const agencyList = () => cached('tariffs:fr:agencies:v1', 7 * 86400, async () => {
  const j = await fetchJson(FR_AGENCIES_URL, { 'User-Agent': USER_AGENT }, 60000);
  if (!Array.isArray(j)) throw new Error('the Federal Register’s list of agencies is not a list');
  const slugs = j.map((a: any) => String(a?.slug || '')).filter(Boolean);
  if (slugs.length < 100) throw new Error(`the Federal Register’s list of agencies has only ${slugs.length} entries`);
  return slugs;
}, { grace: 0 });
const actionImportance = (a: TariffAction) => (/Presidential/i.test(a.type) || /Proclamation|Executive Order/i.test(`${a.subtype || ''} ${a.title}`) ? 8 : /Section 301|Section 232|reciprocal/i.test(a.title) ? 7 : 6);

// ───────────────────────── Census: duties charged by country of origin ─────────────────────────
export interface DutyRow { code: string; name: string; placeId?: string; imports: number; duties: number; rate: number | null; importsYtd?: number; dutiesYtd?: number; rateYtd?: number | null; }
/** Census JSON: a header row, then one row per country or country group (values are strings). */
export function parseCensusImports(json: any): DutyRow[] {
  if (!Array.isArray(json) || json.length < 2 || !Array.isArray(json[0])) return [];
  const h = json[0].map((x: any) => String(x)); const ix = (k: string) => h.indexOf(k);
  const ci = ix('CTY_CODE'), ni = ix('CTY_NAME'), vm = ix('CON_VAL_MO'), dm = ix('CAL_DUT_MO'), vy = ix('CON_VAL_YR'), dy = ix('CAL_DUT_YR');
  if (ci < 0 || ni < 0 || vm < 0 || dm < 0) return [];
  const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const pct = (d?: number, v?: number) => (v && v > 0 && d != null ? (d / v) * 100 : null);
  const out: DutyRow[] = [];
  for (const r of json.slice(1)) {
    const code = String(r[ci] ?? '').trim(); const name = String(r[ni] ?? '').trim(); if (!code || !name) continue;
    let placeId: string | undefined;
    if (code === '-' || /^TOTAL FOR ALL COUNTRIES/i.test(name)) placeId = 'world';
    else if (code === '0003' || /^EUROPEAN UNION$/i.test(name)) placeId = 'igo:eu';
    else if (/^[1-9]\d{3}$/.test(code)) { const iso = countryIso(name); if (iso) placeId = `country:${iso}`; } // groups start with 0 or end in XXX
    const imports = num(r[vm]), duties = num(r[dm]);
    const importsYtd = vy >= 0 ? num(r[vy]) : undefined, dutiesYtd = dy >= 0 ? num(r[dy]) : undefined;
    out.push({ code, name, placeId, imports, duties, rate: pct(duties, imports), importsYtd, dutiesYtd, rateYtd: pct(dutiesYtd, importsYtd) });
  }
  return out;
}
const ym = (d: Date) => d.toISOString().slice(0, 7);
const monthsBack = (n: number, from = new Date()) => ym(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - n, 15)));
const CENSUS_UNLOCKS = 'US duties by country of origin: the effective US tariff on each country’s goods, month by month.';
registerKey({ env: 'CENSUS_API_KEY', label: 'US Census Bureau API key', required: true, unlocks: CENSUS_UNLOCKS, signup: 'https://api.census.gov/data/key_signup.html' });
/** What the profile, the map layer and the Data page say where the duties would be without a key: the key,
 *  where to get it, what it unlocks, and that nothing is asked of the Census without it. */
export const censusNoKey = () => `${needsKey('CENSUS_API_KEY')}. It unlocks ${CENSUS_UNLOCKS} Without it the terminal sends no request to the Census.`;
export const CENSUS_URL = (month: string, key: string) => `https://api.census.gov/data/timeseries/intltrade/imports/hs?get=CTY_CODE,CTY_NAME,CON_VAL_MO,CAL_DUT_MO,CON_VAL_YR,CAL_DUT_YR&time=${month}&key=${encodeURIComponent(key)}`;
/** What the Census API's answer to a missing or refused key reads as: since 2026 it sends such a request
 *  on to a page (missing_key.html, invalid_key.html) instead of an error. */
export const CENSUS_BAD_KEY = 'Census API key missing or invalid: the Census sent the request to its “key” page. Check CENSUS_API_KEY (free: api.census.gov/data/key_signup.html)';
const keyPage = (u: string) => /\/(missing|invalid)_key\.html\b/i.test(u);
/** One month of imports by country. Without a key nothing is sent; a refused key is said as such.
 *  `refused`: the key was refused for a newer month in this run, so this one is not asked for either. */
async function fetchCensusMonth(month: string, refused?: string) {
  const key = (process.env.CENSUS_API_KEY || '').trim();
  if (!key) throw new Error(censusNoKey());
  if (refused) throw new Error(refused);
  const res = await netFetch(CENSUS_URL(month, key), { headers: { 'User-Agent': USER_AGENT }, timeoutMs: 60000, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) {
    const to = res.headers.get('location') || '';
    throw new Error(keyPage(to) ? CENSUS_BAD_KEY : `the Census API sent the request elsewhere (${res.status} to ${to.slice(0, 120) || 'nowhere'})`);
  }
  if (keyPage(res.url || '')) throw new Error(CENSUS_BAD_KEY);
  const text = await res.text();
  if (res.status === 204 || (res.ok && !text.trim())) throw new Error(`no Census data for ${month} yet`);
  if (!res.ok) throw new Error(/key/i.test(text) && /invalid|missing/i.test(text) ? CENSUS_BAD_KEY : refusedError('https://api.census.gov/', res.status, text, res.headers.get('content-type')).message);
  let j: unknown;
  try { j = JSON.parse(text); } catch (e) { throw /<html/i.test(text) && /key/i.test(text) ? new Error(CENSUS_BAD_KEY) : notJsonError('https://api.census.gov/', text, res.headers.get('content-type'), e); }
  const rows = parseCensusImports(j);
  if (!rows.some((r) => r.placeId === 'world' || r.placeId?.startsWith('country:'))) throw new Error(`no Census data for ${month} yet`);
  return rows;
}
/** A month's copy: the two newest months are read again each run of the job (`maxAgeSec`), older ones
 *  are kept a month (the Census revises a month with the next release). */
const censusMonth = (month: string, recent: boolean, o: ReadOpts = {}, refused?: string) =>
  cached(`tariffs:census:${month}:v1`, recent ? 12 * 3600 : 30 * 86400, () => fetchCensusMonth(month, refused), { grace: 0, ...(recent && o.maxAgeSec ? { maxAgeSec: o.maxAgeSec } : {}) });
const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

interface DutyState { month: string; rows: DutyRow[]; previous?: { month: string; rows: DutyRow[] }; yearAgo?: { month: string; rows: DutyRow[] }; fetchedAt: string; stale: boolean; }
let duties: DutyState | null = null;
interface ActionsState { at: string; list: TariffAction[]; fetchedAt?: string;
  /** Searches whose year had more documents than the terminal reads: named on the Data page. */ yearCut?: string[];
  /** Retrieval time of the hourly reads (the week, the documents on public inspection), and of the year's copy
   *  only once it is older than its six hours: what the job reports, so a year read by design every six hours
   *  is not taken for a read that did not refresh. */ checkedAt?: string;
  error?: string; partial?: string[]; pending?: number; newest?: string; missingAgencies?: string[] }
let actions: ActionsState | null = null;
let dutyError: string | undefined;

async function refreshDuties(o: ReadOpts = {}) {
  // Monthly figures come out about five weeks after the month ends: try the newest months first. A key
  // that is missing or refused is the same for every month: after the first refusal only copies held
  // are read (no more requests).
  let latest: { month: string; rows: DutyRow[]; fetchedAt: string; stale: boolean } | undefined; let lastErr = '';
  let refused: string | undefined = keySet('CENSUS_API_KEY') ? undefined : censusNoKey();
  for (let k = 1; k <= 4 && !latest; k++) {
    const m = monthsBack(k);
    try { const r = await censusMonth(m, k <= 2, o, refused); latest = { month: m, rows: r.data, fetchedAt: r.fetchedAt, stale: r.stale }; } catch (e: any) { lastErr = e.message; if (lastErr === CENSUS_BAD_KEY) refused = lastErr; }
  }
  if (!latest) { dutyError = refused || lastErr || 'Census trade API unavailable'; return; }
  const prevM = monthsBack(1, new Date(`${latest.month}-15T12:00:00Z`)); const yaM = `${Number(latest.month.slice(0, 4)) - 1}${latest.month.slice(4)}`;
  const [prev, ya] = await Promise.allSettled([censusMonth(prevM, false, {}, refused), censusMonth(yaM, false, {}, refused)]);
  duties = { month: latest.month, rows: latest.rows, fetchedAt: latest.fetchedAt, stale: latest.stale,
    previous: prev.status === 'fulfilled' ? { month: prevM, rows: prev.value.data } : undefined, yearAgo: ya.status === 'fulfilled' ? { month: yaM, rows: ya.value.data } : undefined };
  // A held copy in use because the key is missing or refused, or the Census did not answer: why it is not newer.
  dutyError = refused || (latest.stale ? `the Census API did not answer: the copy retrieved ${latest.fetchedAt.slice(0, 10)} stays in use` : undefined);
  // A big partner's effective rate moving by 5+ points from one month to the next is an alert.
  // The first month the terminal sees is the baseline (no alerts), like every other change producer.
  const seen = kvGet<string | null>('tariffs:census:alerted', null);
  if (seen !== duties.month && !duties.stale) {
    if (seen !== null && duties.previous) for (const r of duties.rows) {
      if (!r.placeId || r.placeId === 'world' || r.rate == null || r.imports < 5e8) continue;
      const p = duties.previous.rows.find((x) => x.code === r.code); if (p?.rate == null) continue;
      const d = r.rate - p.rate; if (Math.abs(d) < 5) continue;
      const name = r.placeId.startsWith('igo:') ? 'the European Union' : getEntity(r.placeId)?.name || r.name;
      recordChange({ key: `tariff:census:${r.code}:${duties.month}`, kind: 'tariff', entityIds: [r.placeId, 'country:USA'],
        title: `US effective tariff on imports from ${name} ${d > 0 ? 'rose' : 'fell'} to ${r.rate.toFixed(1)}% in ${monthLabel(duties.month)} (from ${p.rate.toFixed(1)}% in ${monthLabel(duties.previous.month)})`,
        detail: `Duties charged ÷ imports for consumption: US$${(r.duties / 1e9).toFixed(2)} bn on US$${(r.imports / 1e9).toFixed(1)} bn`, url: 'https://www.census.gov/foreign-trade/data/index.html',
        sourceId: 'census-trade', quality: 'official', importance: Math.abs(d) >= 10 ? 7 : 6, at: new Date().toISOString() });
    }
    kvSet('tariffs:census:alerted', duties.month);
  }
}

const SEEN_KV = 'tariffs:seen';
/** Read the Federal Register (the week every hour, the year every six hours, the documents filed for
 *  public inspection every hour, the agency list weekly) and record the tariff actions not seen before.
 *  The first complete read of the year is the baseline. After the terminal was off for six hours or
 *  more, documents dated before today are marked as found late. */
async function refreshActions(ctx?: Partial<Pick<JobContext, 'maxAgeSec' | 'lastSuccessAt' | 'gapMs' | 'now'>>) {
  const o: ReadOpts = { maxAgeSec: ctx?.maxAgeSec };
  const [full, recent, pi, ag] = await Promise.allSettled([fullList(), recentList(o), inspection(o), agencyList()]);
  const why = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? String((r.reason as any)?.message || r.reason).slice(0, 160) : '');
  const partial: string[] = [];
  if (recent.status === 'rejected') partial.push(`the last week: ${why(recent)}`); else if (recent.value.stale) partial.push('the last week: an older copy');
  if (pi.status === 'rejected') partial.push(`public inspection: ${why(pi)}`); else if (pi.value.stale) partial.push('public inspection: an older copy');
  if (full.status === 'fulfilled' && full.value.stale) partial.push('the year: an older copy');
  if (full.status === 'rejected' && recent.status === 'rejected') {
    actions = { at: new Date().toISOString(), list: actions?.list || [], fetchedAt: actions?.fetchedAt, error: why(full), partial };
    return;
  }
  const published = uniqueNewest([...(recent.status === 'fulfilled' ? recent.value.data : []), ...(full.status === 'fulfilled' ? full.value.data : actions?.list.filter((a) => !a.pending) || [])]);
  const have = new Set(published.map((a) => a.id));
  const pending = pi.status === 'fulfilled' ? pi.value.data.filter((a) => !have.has(a.id)) : [];
  const list = uniqueNewest([...pending, ...published]);
  const fetched = [full, recent, pi].flatMap((r) => (r.status === 'fulfilled' ? [r.value.fetchedAt] : [])).sort();
  const hourly = [recent, pi].flatMap((r) => (r.status === 'fulfilled' ? [r.value.fetchedAt] : []));
  if (full.status === 'fulfilled' && Date.now() - Date.parse(full.value.fetchedAt) > (FULL_TTL_SEC + 600) * 1000) hourly.push(full.value.fetchedAt);
  // The agencies searched, against the Federal Register's own list (weekly): one that is gone is recorded once.
  let missingAgencies: string[] | undefined;
  if (ag.status === 'fulfilled') {
    const slugs = new Set(ag.value.data);
    missingAgencies = FR_AGENCIES.filter((s) => !slugs.has(s));
    for (const s of missingAgencies) recordChange({ key: `data:federal-register:agency-missing:${s}`, kind: 'data', entityIds: ['country:USA'], sourceId: 'federal-register', quality: 'official', importance: 5, url: 'https://www.federalregister.gov/agencies', at: ag.value.fetchedAt,
      title: `Federal Register: the agency “${s}” is no longer in its list of agencies`,
      detail: 'The terminal searches the documents of this agency for tariff actions; while it is missing, documents it now files under another name are not found. Importance 5: a source the terminal depends on changed.' });
  }
  actions = { at: new Date().toISOString(), list, fetchedAt: fetched[0], checkedAt: hourly.sort()[0] ?? fetched[0], error: full.status === 'rejected' ? `the year’s list: ${why(full)}` : undefined, partial, pending: pending.length,
    newest: published.map((a) => a.date).sort().at(-1), missingAgencies, yearCut: kvGet<string[] | null>(YEAR_CUT_KV, null) || undefined };
  // Changes. The baseline is the first read of the whole year (a week alone is not one).
  const seen = kvGet<string[] | null>(SEEN_KV, null);
  const yearRead = full.status === 'fulfilled' && !full.value.stale && kvGet<boolean>(YEAR_READ_KV, false);
  if (seen === null) { if (full.status === 'fulfilled' && !full.value.stale) { kvSet(SEEN_KV, list.map((a) => a.id).slice(0, 5000)); if (yearRead) kvSet(WHOLE_YEAR_KV, true); } return; }
  const seenSet = new Set(seen); const now = ctx?.now ?? Date.now(); const today = day(now);
  const since = day(now - FR_ANNOUNCE_DAYS * DAY_MS);
  // The version before this one read only the newest 300 documents of each search (a few months of the busiest):
  // on the first read of the whole year, the older documents it could not see are history, taken in silently.
  if (yearRead && !kvGet<boolean>(WHOLE_YEAR_KV, false)) { for (const a of list) if (!a.pending && a.date < since) seenSet.add(a.id); kvSet(WHOLE_YEAR_KV, true); }
  const late = !!ctx?.lastSuccessAt && (ctx.gapMs ?? 0) >= 6 * HOUR_MS;
  const fresh = list.filter((a) => !seenSet.has(a.id) && a.kind === 'tariff');
  // Each new action on its own, newest first, up to FR_ANNOUNCE_MAX a run; older ones (or more) in one summary.
  const one = fresh.filter((a) => a.pending || a.date >= since);
  const rest = [...fresh.filter((a) => !a.pending && a.date < since), ...one.slice(FR_ANNOUNCE_MAX)];
  let recorded = 0;
  for (const a of one.slice(0, FR_ANNOUNCE_MAX)) {
    const c: Change = { key: `tariff:${a.id}`, kind: 'tariff', entityIds: ['country:USA', ...a.places], title: a.title.slice(0, 280),
      detail: a.pending ? `${a.subtype} · ${a.agencies.slice(0, 2).join(', ')}. The text is on public inspection before it is published.` : `${a.subtype || a.type} · ${a.agencies.slice(0, 2).join(', ')}`,
      url: a.url, sourceId: 'federal-register', quality: 'official', importance: actionImportance(a), at: a.pending?.filedAt || `${a.date}T12:00:00Z` };
    if (recordChange(late && a.date < today ? lateChange(c, ctx!.lastSuccessAt!) : c)) recorded++;
  }
  if (rest.length) {
    const dates = rest.map((a) => a.date).sort();
    // Keyed by its documents too: a second summary of the same size on the same day is not lost under the first's key.
    const ids = rest.map((a) => a.id).sort();
    const c: Change = { key: `tariff:backlog:${today}:${rest.length}:${ids[0]}${ids.length > 1 ? `..${ids.at(-1)}` : ''}`, kind: 'tariff', entityIds: ['country:USA', ...new Set(rest.flatMap((a) => a.places))].slice(0, 30), sourceId: 'federal-register', quality: 'official', importance: 5,
      url: 'https://www.federalregister.gov/', at: `${dates.at(-1)}T12:00:00Z`,
      title: `${rest.length} more US tariff action${rest.length === 1 ? '' : 's'} in the Federal Register not seen before, published ${fmtDay(dates[0])}${dates.length > 1 && dates[0] !== dates.at(-1) ? ` to ${fmtDay(dates.at(-1)!)}` : ''}`,
      detail: `Listed on the United States profile and on each country they name, not announced one by one: ${rest.slice(0, 4).map((a) => a.title.slice(0, 90)).join('; ')}${rest.length > 4 ? '…' : ''}.` };
    if (recordChange(late ? lateChange(c, ctx!.lastSuccessAt!) : c)) recorded++;
  }
  kvSet(SEEN_KV, [...new Set([...list.map((a) => a.id), ...seen])].slice(0, 5000));
  return recorded;
}
/** Both readers once (the checks and the trade explorer's tests; the jobs call each on its own). */
export async function refreshTariffs() { await Promise.allSettled([refreshActions(), refreshDuties()]); return tariffsStatus(); }

// ───────────────────────── Readers ─────────────────────────
const rowFor = (rows: DutyRow[] | undefined, placeId: string) => rows?.find((r) => r.placeId === placeId);
/** Everything the profile shows for a country or organisation (EU). */
export function tariffsFor(placeId: string) {
  const list = actions?.list || [];
  const isUS = placeId === 'country:USA';
  const named = isUS ? list.filter((a) => a.kind === 'tariff') : list.filter((a) => a.places.includes(placeId));
  const key = isUS ? 'world' : placeId;
  const row = rowFor(duties?.rows, key);
  const ranked = (duties?.rows || []).filter((r) => r.placeId?.startsWith('country:')).sort((a, b) => b.imports - a.imports);
  return {
    us: duties && row ? {
      month: duties.month, label: monthLabel(duties.month), row, previous: duties.previous && rowFor(duties.previous.rows, key) ? { month: duties.previous.month, label: monthLabel(duties.previous.month), row: rowFor(duties.previous.rows, key)! } : null,
      yearAgo: duties.yearAgo && rowFor(duties.yearAgo.rows, key) ? { month: duties.yearAgo.month, label: monthLabel(duties.yearAgo.month), row: rowFor(duties.yearAgo.rows, key)! } : null,
      all: rowFor(duties.rows, 'world') || null, rank: isUS ? null : ranked.findIndex((r) => r.placeId === placeId) + 1 || null, partners: ranked.length, fetchedAt: duties.fetchedAt, stale: duties.stale,
      top: isUS ? ranked.slice(0, 12).map((r) => ({ ...r, name: getEntity(r.placeId!)?.name || r.name, flag: getEntity(r.placeId!)?.flag })) : undefined,
    } : null,
    usError: !duties ? dutyError || (actions ? 'US Census trade figures are still loading' : undefined) : undefined,
    actions: named.filter((a) => a.kind === 'tariff').slice(0, 15),
    global: isUS ? [] : list.filter((a) => a.kind === 'tariff' && !a.places.length).slice(0, 6),
    remedies: { count: named.filter((a) => a.kind === 'trade-remedy').length + (isUS ? list.filter((a) => a.kind === 'trade-remedy').length : 0), latest: (isUS ? list : named).filter((a) => a.kind === 'trade-remedy').slice(0, 4) },
    actionsError: actions?.error, actionsAt: actions?.fetchedAt,
  };
}
/** Map layers: US effective tariff by country of origin (and its change), and US actions naming each country. */
export function tariffLayer(which: 'us-effective' | 'us-change' | 'us-actions') {
  const values: Record<string, { value: number; period: string }> = {}; const detail: Record<string, string> = {};
  if (which === 'us-actions') {
    const counts = new Map<string, TariffAction[]>();
    for (const a of actions?.list || []) if (a.kind === 'tariff' && !a.pending) for (const c of a.countries) (counts.get(c) || counts.set(c, []).get(c)!).push(a);
    for (const [iso, list] of counts) { values[iso] = { value: list.length, period: '12 months' }; detail[iso] = list.slice(0, 3).map((a) => `${a.date}: ${a.title}`).join(' · ').slice(0, 400); }
    return { values, detail, fetchedAt: actions?.fetchedAt, error: actions?.error };
  }
  if (!duties) return { values, detail, error: dutyError || 'US Census trade figures are still loading' };
  for (const r of duties.rows) {
    if (!r.placeId?.startsWith('country:') || r.rate == null || r.imports < 1e6) continue;
    const iso = r.placeId.slice(8);
    const ya = duties.yearAgo?.rows.find((x) => x.code === r.code);
    const bn = (v: number) => (v >= 1e9 ? `US$${(v / 1e9).toFixed(1)} bn` : `US$${(v / 1e6).toFixed(0)} m`);
    if (which === 'us-effective') values[iso] = { value: r.rate, period: monthLabel(duties.month) };
    else if (ya?.rate != null && ya.imports >= 1e6) values[iso] = { value: r.rate - ya.rate, period: `${monthLabel(duties.yearAgo!.month)} → ${monthLabel(duties.month)}` };
    detail[iso] = `${r.rate.toFixed(1)}% in ${monthLabel(duties.month)}: ${bn(r.duties)} duties on ${bn(r.imports)} of imports${ya?.rate != null ? `; ${ya.rate.toFixed(1)}% a year earlier` : ''}${r.rateYtd != null ? `; ${r.rateYtd.toFixed(1)}% year to date` : ''}`;
  }
  return { values, detail, fetchedAt: duties.fetchedAt, stale: duties.stale, month: monthLabel(duties.month) };
}
export function tariffsStatus() {
  return { actions: actions ? { at: actions.at, count: actions.list.length, tariff: actions.list.filter((a) => a.kind === 'tariff').length, pending: actions.pending ?? 0, error: actions.error, partial: actions.partial, fetchedAt: actions.fetchedAt, checkedAt: actions.checkedAt, newest: actions.newest, missingAgencies: actions.missingAgencies, yearCut: actions.yearCut } : null,
    duties: duties ? { month: duties.month, partners: duties.rows.filter((r) => r.placeId?.startsWith('country:')).length, fetchedAt: duties.fetchedAt, stale: duties.stale } : null, dutiesError: dutyError };
}

export function startTariffs() {
  // The Federal Register publishes every working day, and lists the next issue's documents for public
  // inspection the day before: checked every hour (the last week, the documents on inspection), the
  // whole year every six hours. Each run fetches only what is due (ctx.maxAgeSec).
  registerJob({
    id: 'tariffs', label: 'US tariff actions (Federal Register)', group: 'lists', everyMs: HOUR_MS, firstDelayMs: 20000, sourceIds: ['federal-register'],
    rhythm: 'every working day; the next day’s documents on public inspection the day before (checked hourly)', expectNewestDays: 7,
    run: async (ctx) => {
      const recorded = await refreshActions(ctx) ?? 0;
      const st = tariffsStatus().actions;
      publishRun('tariffs', recorded > 0);
      if (!st || (st.error && !st.count)) throw new Error(`Federal Register: ${st?.error || 'not read'}`.slice(0, 300));
      const notes = [...(st.error ? [st.error] : []), ...(st.partial || [])];
      return {
        detail: `${st.count} Federal Register documents in 12 months (${st.tariff} tariff actions${st.pending ? `, ${st.pending} filed for public inspection` : ''})${recorded ? `; ${recorded} new recorded` : ''}${notes.length ? `; not current: ${notes.join('; ')}` : ''}${st.missingAgencies?.length ? `; agencies no longer listed: ${st.missingAgencies.join(', ')}` : ''}${st.yearCut?.length ? `; only the newest ${(FR_PER_PAGE * FR_YEAR_PAGES).toLocaleString('en-US')} documents of a search are read, so the year is cut for ${st.yearCut.join(', ')}` : ''}`,
        fresh: !notes.length, fetchedAt: st.checkedAt ?? st.fetchedAt, newest: st.newest, recorded, changed: recorded > 0,
      };
    },
  });
  // The Census publishes US imports by country once a month (the FT-900, about five weeks after the
  // month); checked every six hours. Without a key it sends nothing: that is said, not retried.
  registerJob({
    id: 'census-duties', label: 'US duties charged by country (Census)', group: 'lists', everyMs: 6 * HOUR_MS, firstDelayMs: 25000, sourceIds: ['census-trade'],
    rhythm: 'monthly, about five weeks after the month ends', expectNewestDays: 110,
    run: async (ctx) => {
      const before = duties?.month;
      await refreshDuties({ maxAgeSec: ctx.maxAgeSec });
      const noKey = !keySet('CENSUS_API_KEY');
      publishRun('tariffs', !!duties && duties.month !== before);
      if (noKey && !duties) return { detail: `${needsKey('CENSUS_API_KEY')}: no request is sent without it`, fresh: true };
      if (!duties) throw new Error(dutyError || 'Census duties not read');
      return {
        detail: `Census duties for ${duties.month} (${duties.rows.filter((r) => r.placeId?.startsWith('country:')).length} countries)${duties.stale ? `; older copy${dutyError ? `: ${dutyError}` : ''}` : ''}`,
        // No key: the copy held is what there is, and asking again changes nothing.
        fresh: noKey || !duties.stale, fetchedAt: duties.fetchedAt, newest: duties.month, changed: duties.month !== before && before !== undefined,
      };
    },
  });
}

export const _test = {
  setDuties: (d: DutyState | null) => { duties = d; }, setActions: (list: TariffAction[]) => { actions = { at: new Date().toISOString(), list }; }, monthsBack,
  refreshActions, refreshDuties, reset: () => { duties = null; actions = null; dutyError = undefined; }, dutyError: () => dutyError,
  /** Fewer pages for the year (the checks: a cut search with few documents). */ setYearPages: (n: number) => { FR_YEAR_PAGES = n; },
};
