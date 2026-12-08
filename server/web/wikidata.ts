// Wikidata is the backbone of the knowledge web: who belongs to what, who runs what, where things
// are. Each loader below asks Wikidata for one slice of the world, parses it (pure functions, tested
// on sample files), and merges it into the graph — matching existing records by Wikidata id first,
// then by name — so hand-checked records gain links and are cross-checked, never duplicated.
//   • countries: Wikidata ids, names in eleven languages, currency, form of government
//   • organizations: every organization countries are members of, with join and leave dates, seat,
//     and current leader — discovered from the data, not listed by hand
//   • central banks and their governors
//   • capitals and cities of a million people or more
//   • listed companies: tickers (→ live quotes), executives, parent companies, industries, head office
import { cached, requireRows, oneLine } from '../cache.js';
import { USER_AGENT } from '../config.js';
import { netFetch } from '../net.js';
import { getEntity, upsertEntity, setLiveRels, entityByQid, byIso3, normName, listByType, relsOfType, addCountryNames, countryOf } from '../graph.js';
import type { Entity, Fact, Relationship } from '../../shared/types.js';
import { emitNew, type Change } from '../changes.js';
import { registerConnector } from './connectors.js';
import type { JobContext } from '../schedule.js';

type NewRel = Omit<Relationship, 'id' | 'origin'>;
const WDQS = 'https://query.wikidata.org/sparql';

// The shared network gate (server/net.ts) runs one query at a time, 400 ms apart — the public
// endpoint limits parallel and heavy use — retries rate-limited answers and skips the endpoint
// while it is down.
export async function sparql(query: string, timeoutMs = 120000): Promise<any[]> {
  const res = await netFetch(WDQS, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT }, body: new URLSearchParams({ query }).toString(), timeoutMs });
  if (!res.ok) throw new Error(`${res.status} from Wikidata${res.status === 429 ? ' (rate limited)' : ''}`);
  // The query service streams its answer and stops it at its time limit: the JSON then ends part-way.
  let j: any;
  try { j = await res.json(); } catch { throw new Error('Wikidata’s answer was cut off part-way (incomplete JSON: the query ran into the service’s time limit)'); }
  return (j?.results?.bindings || []) as any[];
}
async function batched<T>(ids: string[], size: number, q: (values: string) => string) {
  const rows: any[] = [];
  for (let i = 0; i < ids.length; i += size) rows.push(...(await sparql(q(ids.slice(i, i + size).map((x) => `wd:${x}`).join(' ')))));
  return rows as T[];
}

const val = (b: any, k: string): string | undefined => b?.[k]?.value;
export const qidOf = (uri?: string) => (uri ? uri.slice(uri.lastIndexOf('/') + 1) : undefined);
const num = (s?: string) => (s != null && s !== '' && Number.isFinite(Number(s)) ? Number(s) : undefined);
/** Wikidata dates are full timestamps; a 1 January date is usually year precision, so it is shown as a year. */
export const wdDate = (s?: string) => { if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return undefined; const d = s.slice(0, 10); return d.endsWith('-01-01') ? d.slice(0, 4) : d; };
const point = (s?: string): [number, number] | undefined => { const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(s || ''); return m ? [Number(m[1]), Number(m[2])] : undefined; };
const cap = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const wdUrl = (qid: string) => `https://www.wikidata.org/wiki/${qid}`;
const fact = (label: string, value: string | number, sourceId: string, retrievedAt: string, o: Partial<Fact> = {}): Fact => ({ label, value, sourceId, quality: 'community', retrievedAt, ...o });
/** Merge fields into an existing record without replacing what hand-checked data says. */
function enrich(id: string, attrs: Record<string, any>, extra: Partial<Entity> = {}) {
  const e = getEntity(id); if (!e) return;
  upsertEntity({ id, type: e.type, name: e.name, depth: e.depth, ...extra, attrs } as Entity);
}

// ───────────────────────── Dated statements ─────────────────────────
// Statements about who holds an office, which currency a country uses or which organization it belongs
// to carry a start (P580) and an end (P582). Wikidata records announced ones ahead: a term that ends on
// 31 December, a successor who takes office on 1 January, a member that joins next month. The queries
// ask for every statement not yet ended (an end absent or after the moment of asking), and each run
// decides with the day's date which ones are in force: a holder with an announced end stays until that
// day, a successor named ahead waits for theirs. The next such date sets when the connector runs again.
/** The day part of a Wikidata time (full precision kept for comparisons; wdDate is for display). */
export const wdDay = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined);
export const todayUtc = () => new Date().toISOString().slice(0, 10);
/** In force on `today`: begun (no start, or a start not after today) and not over (no end, or an end after today). */
export const inForce = (d: { from?: string; to?: string }, today = todayUtc()) => (!d.from || d.from <= today) && (!d.to || d.to > today);
/** Milliseconds until the first of these days begins (a few minutes after midnight UTC), if any is ahead. */
export function untilNextDay(days: (string | undefined)[], now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const next = days.filter((d): d is string => !!d && d > today).sort()[0];
  return next ? Math.max(60_000, Date.parse(`${next}T00:05:00Z`) - now) : undefined;
}
/** The dates on which statements start or end, from today on: when the next run should be. */
const boundaries = (list: { from?: string; to?: string }[]) => list.flatMap((d) => [d.from, d.to]);
/** SPARQL: the statement `?st` has not ended (no end, or an end still ahead). An end given as "unknown value" counts as ended. */
const NOT_ENDED = (st: string, end: string) => `OPTIONAL { ${st} pq:P582 ${end} } FILTER(!BOUND(${end}) || (isLiteral(${end}) && ${end} > NOW()))`;

// ───────────────────────── Countries ─────────────────────────
const LANGS = ['en', 'fr', 'es', 'de', 'it', 'pt', 'nl', 'ru', 'zh', 'ar', 'ja'];
export function parseCountryNames(rows: any[]) {
  const by = new Map<string, { qid: string; sitelinks: number; names: Set<string> }>();
  for (const r of rows) {
    const iso3 = val(r, 'iso3'); const qid = qidOf(val(r, 'c')); const sl = num(val(r, 'sl')) || 0; if (!iso3 || !qid) continue;
    const cur = by.get(iso3);
    if (cur && cur.qid !== qid && cur.sitelinks >= sl) continue; // several items share a code: keep the best known
    if (!cur || cur.qid !== qid) by.set(iso3, { qid, sitelinks: sl, names: new Set() });
    const name = val(r, 'name'); if (name) by.get(iso3)!.names.add(name);
  }
  return Object.fromEntries([...by].map(([k, v]) => [k, { qid: v.qid, sitelinks: v.sitelinks, names: [...v.names] }]));
}
/** Form of government (labels) → the four groups the map shows. */
export function govGroupOf(forms: string[]) {
  const t = forms.join(' | ').toLowerCase();
  if (/absolute monarchy/.test(t)) return 'monarchy';
  if (/one-party|single-party|communist state|socialist state|marxist/.test(t)) return 'one-party';
  if (/presidential/.test(t) && !/parliamentary republic/.test(t)) return 'presidential';
  if (/parliament|constitutional monarchy|westminster/.test(t)) return 'parliamentary';
  return undefined;
}
/** Per country: its currencies with the dates they are in force (a changeover announced ahead keeps
 *  the old one until the day), forms of government, and whether the item is a state that no longer
 *  exists (a dissolution date: the Soviet Union, Yugoslavia). */
export interface CountryDetail { currencies: { code: string; from?: string; to?: string }[]; forms: string[]; dissolved?: boolean; }
export function parseCountryDetails(rows: any[]) {
  const out: Record<string, CountryDetail> = {};
  for (const r of rows) {
    const iso3 = val(r, 'iso3'); if (!iso3) continue;
    const o = out[iso3] ||= { currencies: [], forms: [] };
    const code = val(r, 'currencyCode');
    if (code) {
      const from = wdDay(val(r, 'curStart')), to = wdDay(val(r, 'curEnd'));
      if (!o.currencies.some((c) => c.code === code && c.from === from && c.to === to)) o.currencies.push({ code, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    }
    const form = val(r, 'govLabel'); if (form && !o.forms.includes(form)) o.forms.push(form);
    if (val(r, 'dissolved')) o.dissolved = true;
  }
  return out;
}
/** The currencies in force on `today` (codes, each once). */
export const currenciesOn = (d: CountryDetail | undefined, today = todayUtc()) => [...new Set((d?.currencies || []).filter((c) => inForce(c, today)).map((c) => c.code))];
async function countriesData(ctx?: JobContext) {
  return cached('wd:countries:v2', 7 * 86400, async () => {
    const names = parseCountryNames(await sparql(`SELECT ?c ?iso3 ?sl ?name WHERE { ?c wdt:P298 ?iso3 ; wikibase:sitelinks ?sl . { ?c rdfs:label ?name } UNION { ?c skos:altLabel ?name } FILTER(LANG(?name) IN (${LANGS.map((l) => `"${l}"`).join(',')})) }`));
    const details = parseCountryDetails(await sparql(`SELECT ?iso3 ?currencyCode ?curStart ?curEnd ?govLabel ?dissolved WHERE { ?c wdt:P298 ?iso3 . OPTIONAL { ?c p:P38 ?cs . ?cs ps:P38 ?cur ; wikibase:rank ?cr . FILTER(?cr != wikibase:DeprecatedRank) ${NOT_ENDED('?cs', '?curEnd')} OPTIONAL { ?cs pq:P580 ?curStart } ?cur wdt:P498 ?currencyCode } OPTIONAL { ?c wdt:P122 ?gov . ?gov rdfs:label ?govLabel FILTER(LANG(?govLabel)="en") } OPTIONAL { ?c wdt:P576 ?dissolved } }`));
    return { names, details };
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
/** ISO 3166-1 alpha-3 codes Wikidata gives to existing places (no dissolution date, known in 50 or more
 *  Wikipedias) that the country list (world-countries) does not have: a new state or a changed code
 *  would show here, and the Data page lists them (server/web/curatedPolitics.ts adds the audit check). */
let codeGaps: { iso3: string; qid: string; name?: string; sitelinks: number }[] = [];
export const countryCodeGaps = () => codeGaps;
export function applyCountries(d: { names: Record<string, { qid: string; sitelinks: number; names: string[] }>; details: Record<string, CountryDetail> }, retrievedAt: string, today = todayUtc()) {
  let n = 0, names = 0;
  for (const iso3 of new Set([...Object.keys(d.names), ...Object.keys(d.details)])) {
    const id = byIso3.get(iso3); const e = id && getEntity(id); if (!e) continue;
    const v = d.names[iso3] || { qid: e.attrs?.wikidata, sitelinks: e.attrs?.sitelinks, names: [] };
    const known = new Set([e.name, ...(e.aliases || [])].map(normName));
    const alt = v.names.filter((x) => !known.has(normName(x))).slice(0, 80);
    names += addCountryNames(e.id, v.names);
    const det = d.details[iso3];
    const forms = det?.forms || [];
    const currencies = currenciesOn(det, today);
    enrich(e.id, { ...(e.attrs?.wikidata || !v.qid ? {} : { wikidata: v.qid }), ...(v.sitelinks ? { sitelinks: v.sitelinks } : {}), ...(alt.length ? { altNames: alt } : {}), ...(currencies.length ? { currencyCodesWd: currencies } : {}), ...(forms.length ? { govFormsWd: forms, govGroupWd: govGroupOf(forms) } : {}) },
      forms.length && !(e.facts || []).some((f) => f.label === 'Form of government') ? { facts: [fact('Form of government', forms.join(', '), 'wikidata', retrievedAt, { note: 'As recorded on Wikidata (community-maintained).' })] } : {});
    n++;
  }
  codeGaps = Object.entries(d.names).filter(([iso3, v]) => !byIso3.has(iso3) && !d.details[iso3]?.dissolved && v.sitelinks >= 50)
    .map(([iso3, v]) => ({ iso3, qid: v.qid, name: v.names.find((x) => /^[A-Za-z][A-Za-z .'’-]+$/.test(x)) || v.names[0], sitelinks: v.sitelinks })).sort((a, b) => a.iso3.localeCompare(b.iso3));
  // The next changeover of a currency announced ahead (a country joining the euro on 1 January).
  const next = untilNextDay(Object.values(d.details).flatMap((x) => boundaries(x.currencies)));
  return { countries: n, names, codeGaps: codeGaps.length, nextInMs: next };
}
registerConnector({
  id: 'wikidata-countries', label: 'Wikidata — countries', sourceIds: ['wikidata'], everyHours: 72, delaySec: 12,
  provides: 'Wikidata ids for every country, names in eleven languages (for search and for reading other sources), current currency and form of government',
  run: async (ctx) => {
    const r = await countriesData(ctx); const a = applyCountries(r.data, r.fetchedAt);
    return { detail: `${a.countries} countries, ${a.names} extra names${a.codeGaps ? `; ${a.codeGaps} code${a.codeGaps === 1 ? '' : 's'} on Wikidata not in the country list` : ''}`, fetchedAt: r.fetchedAt, stale: r.stale, counts: { countries: a.countries, names: a.names }, nextInMs: a.nextInMs };
  },
});

// ───────────────────────── Organizations and memberships ─────────────────────────
/** `start`/`end` as shown (a 1 January date as its year); `from`/`to` the days, for deciding what is in force. */
export interface Membership { iso3: string; org: string; start?: string; end?: string; from?: string; to?: string; }
export function parseMemberships(rows: any[]): Membership[] {
  return rows.map((r) => {
    const from = wdDay(val(r, 'start')), to = wdDay(val(r, 'end'));
    return { iso3: val(r, 'iso3')!, org: qidOf(val(r, 'org'))!, start: wdDate(val(r, 'start')), end: wdDate(val(r, 'end')), ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }).filter((m) => m.iso3 && m.org && /^Q\d+$/.test(m.org));
}
/** Organizations with at least `min` member countries (current or former) are the ones worth showing. */
export function orgsWithMembers(memberships: Membership[], min = 3) {
  const counts = new Map<string, Set<string>>();
  for (const m of memberships) (counts.get(m.org) || counts.set(m.org, new Set()).get(m.org)!).add(m.iso3);
  return [...counts].filter(([, s]) => s.size >= min).map(([q]) => q);
}
export interface OrgInfo { qid: string; label?: string; desc?: string; short?: string; inception?: string; hq?: string; hqLabel?: string; website?: string; sitelinks: number; aliases: string[]; }
export function parseOrgDetails(rows: any[]): OrgInfo[] {
  return rows.map((r) => ({ qid: qidOf(val(r, 'org'))!, label: val(r, 'label'), desc: val(r, 'desc'), short: val(r, 'short'), inception: wdDate(val(r, 'inception')), hq: qidOf(val(r, 'hq')), hqLabel: val(r, 'hqLabel'),
    website: val(r, 'website'), sitelinks: num(val(r, 'sl')) || 0, aliases: (val(r, 'aliases') || '').split('|').filter(Boolean) })).filter((o) => o.qid && o.label && !/^Q\d+$/.test(o.label));
}
/** Who holds an office of an organization, a central bank or a company: `start` as shown, `from`/`to`
 *  the statement's days (an end still ahead is a term announced to end then). */
export interface Holder { of: string; person: string; name: string; role: string; start?: string; from?: string; to?: string; }
export function parseHolders(rows: any[], keyVar: string): Holder[] {
  const out: Holder[] = [];
  for (const r of rows) {
    const h: Holder = { of: qidOf(val(r, keyVar))!, person: qidOf(val(r, 'person'))!, name: val(r, 'name')!, role: val(r, 'role') || 'Leader', start: wdDate(val(r, 'start')) };
    const from = wdDay(val(r, 'start')), to = wdDay(val(r, 'end'));
    if (from) h.from = from; if (to) h.to = to;
    if (!h.of || !h.person || !h.name) continue;
    // One statement can come back twice (two labels, two qualifiers): keep it once.
    if (!out.some((x) => x.of === h.of && x.person === h.person && x.role === h.role && x.from === h.from && x.to === h.to)) out.push(h);
  }
  return out;
}
/** The holders in force on `today`, one per office and person (an announced successor waits for the day). */
export const holdersOn = (list: Holder[], today = todayUtc()) => list.filter((h) => inForce(h, today));
/** SPARQL for the current and announced holders of an office property, with the statement's dates. */
const holderBranch = (subject: string, prop: string, role: string) => `{ ${subject} p:${prop} ?st . ?st ps:${prop} ?person . BIND("${role}" AS ?role) }`;
const HOLDER_TAIL = `?st wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) ${NOT_ENDED('?st', '?end')} OPTIONAL { ?st pq:P580 ?start } ?person wdt:P31 wd:Q5 ; rdfs:label ?name FILTER(LANG(?name)="en")`;
async function organizationsData(ctx?: JobContext) {
  return cached('wd:organizations:v2', 3 * 86400, async () => {
    const memberships = parseMemberships(await sparql(`SELECT ?iso3 ?org ?start ?end WHERE { ?c wdt:P298 ?iso3 ; p:P463 ?st . ?st ps:P463 ?org ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } }`));
    const orgIds = orgsWithMembers(memberships);
    const orgs = parseOrgDetails(await batched(orgIds, 120, (values) => `SELECT ?org (SAMPLE(?l) AS ?label) (SAMPLE(?d) AS ?desc) (SAMPLE(?sh) AS ?short) (SAMPLE(?inc) AS ?inception) (SAMPLE(?h) AS ?hq) (SAMPLE(?hl) AS ?hqLabel) (SAMPLE(?web) AS ?website) (SAMPLE(?s) AS ?sl) (GROUP_CONCAT(DISTINCT ?a; separator="|") AS ?aliases) WHERE { VALUES ?org { ${values} } OPTIONAL { ?org rdfs:label ?l FILTER(LANG(?l)="en") } OPTIONAL { ?org schema:description ?d FILTER(LANG(?d)="en") } OPTIONAL { ?org wdt:P1813 ?sh FILTER(LANG(?sh)="en") } OPTIONAL { ?org wdt:P571 ?inc } OPTIONAL { ?org wdt:P159 ?h . OPTIONAL { ?h rdfs:label ?hl FILTER(LANG(?hl)="en") } } OPTIONAL { ?org wdt:P856 ?web } OPTIONAL { ?org wikibase:sitelinks ?s } OPTIONAL { ?org skos:altLabel ?a FILTER(LANG(?a)="en") } } GROUP BY ?org`));
    const leaders = parseHolders(await batched(orgs.map((o) => o.qid), 150, (values) => `SELECT ?org ?person ?name ?role ?start ?end WHERE { VALUES ?org { ${values} } ${holderBranch('?org', 'P3975', 'Secretary-General')} UNION ${holderBranch('?org', 'P1037', 'Director')} UNION ${holderBranch('?org', 'P488', 'Chair')} ${HOLDER_TAIL} }`), 'org');
    return { memberships: memberships.filter((m) => orgIds.includes(m.org)), orgs, leaders };
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
/** Existing organization record with the same name (hand-checked IGOs gain the Wikidata id). */
function matchOrg(o: OrgInfo) {
  const byQ = entityByQid(o.qid); if (byQ) return byQ;
  const keys = new Set([o.label, o.short, ...o.aliases].filter(Boolean).map((x) => normName(x!)));
  for (const e of listByType('igo')) if (!e.attrs?.wikidata && [e.name, ...(e.aliases || [])].some((n) => keys.has(normName(n)))) return e.id;
  return undefined;
}
/** A person from Wikidata: an existing record with the same Wikidata id or name, else a new one. */
function personFor(h: { person: string; name: string }, summary: string, retrievedAt: string) {
  const byQ = entityByQid(h.person); if (byQ) return byQ;
  const sameName = listByType('person').find((p) => [p.name, ...(p.aliases || [])].some((n) => normName(n) === normName(h.name)));
  if (sameName) { enrich(sameName.id, { wikidata: h.person }); return sameName.id; }
  const id = `person:wd-${h.person.toLowerCase()}`;
  upsertEntity({ id, type: 'person', name: h.name, depth: 'baseline', summary, facts: [fact('Wikidata', wdUrl(h.person), 'wikidata', retrievedAt)], attrs: { wikidata: h.person, origin: 'wikidata' }, sources: ['wikidata'] } as Entity);
  return id;
}
const dayAt = (d?: string) => (d ? `${d.length === 4 ? `${d}-01-01` : d.slice(0, 10)}T00:00:00Z` : new Date().toISOString());
/** What a leader's link carries besides its dates: the end Wikidata already records for a term still running. */
const termEnds = (h: Holder, today: string) => (h.to && h.to > today ? { data: { termEnds: h.to } } : {});
export function applyOrganizations(d: { memberships: Membership[]; orgs: OrgInfo[]; leaders: Holder[] }, retrievedAt: string, today = todayUtc()) {
  const idOf = new Map<string, string>(); let created = 0;
  // A membership counts from its start (one entered ahead waits for the day) until its end.
  const begun = (m: Membership) => !m.from || m.from <= today;
  const memberCount = new Map<string, number>();
  for (const m of d.memberships) if (inForce(m, today)) memberCount.set(m.org, (memberCount.get(m.org) || 0) + 1);
  const sitelinks = new Map(d.orgs.map((o) => [o.qid, o.sitelinks]));
  for (const o of d.orgs) {
    const existing = matchOrg(o);
    const id = existing || `igo:wd-${o.qid.toLowerCase()}`;
    const members = memberCount.get(o.qid) || 0;
    const facts = [o.inception && fact('Founded', o.inception, 'wikidata-orgs', retrievedAt), fact('Member countries', members, 'wikidata-orgs', retrievedAt, { note: 'Countries Wikidata lists as current members.' }),
      o.hqLabel && fact('Headquarters', o.hqLabel, 'wikidata-orgs', retrievedAt), o.website && fact('Website', o.website, 'wikidata-orgs', retrievedAt)].filter(Boolean) as Fact[];
    const attrs = { wikidata: o.qid, sitelinks: o.sitelinks, wdMembers: members, ...(o.inception ? { founded: o.inception.slice(0, 4) } : {}), ...(o.website ? { website: o.website } : {}), origin: existing ? getEntity(existing)?.attrs?.origin : 'wikidata' };
    if (existing) enrich(existing, attrs, getEntity(existing)?.depth === 'curated' ? {} : { facts });
    else {
      upsertEntity({ id, type: 'igo', name: o.label!, depth: 'baseline', aliases: [...new Set([o.short, ...o.aliases].filter((x): x is string => !!x && x !== o.label))].slice(0, 12),
        summary: `${cap(o.desc) || 'International organization'}${members ? ` with ${members} member countries` : ''}${o.inception ? `, founded ${o.inception.slice(0, 4)}` : ''}.`, facts, attrs, sources: ['wikidata-orgs'] } as Entity);
      created++;
    }
    idOf.set(o.qid, id);
  }
  const rels: NewRel[] = []; let ahead = 0;
  for (const m of d.memberships) {
    const org = idOf.get(m.org); const c = byIso3.get(m.iso3); if (!org || !c) continue;
    if (!begun(m)) { ahead++; continue; } // entered ahead of the accession: linked on the day
    rels.push({ from: c, to: org, type: 'member_of', validFrom: m.start, validTo: m.end, sourceId: 'wikidata-orgs', retrievedAt });
  }
  const added = setLiveRels('wikidata-memberships', rels);
  // Joins and departures become changes in the alert feed, each on its own day: a join entered ahead
  // is announced when it takes effect, a departure when its end date has passed. Keys carry the start
  // (a country that left and rejoined is a second join); the first load is the baseline. The producer
  // replaced 'wikidata-memberships' (keys without the start), so the first run after the upgrade is a
  // silent baseline too rather than a repeat of every membership.
  const items: Change[] = [];
  for (const m of d.memberships) {
    const org = idOf.get(m.org); const c = byIso3.get(m.iso3); if (!org || !c) continue;
    const sl = sitelinks.get(m.org) || 0;
    const base = { entityIds: [c, org], sourceId: 'wikidata-orgs', quality: 'community' as const, importance: sl >= 100 ? 6 : 4, url: wdUrl(m.org) };
    if (m.end && (!m.to || m.to <= today)) items.push({ ...base, key: `left:${m.iso3}:${m.org}:${m.end}`, kind: 'igo', title: `${getEntity(c)?.name} left ${getEntity(org)?.name} (${m.end}, per Wikidata)`, at: dayAt(m.end) });
    else if (begun(m) && !m.end || begun(m) && m.to && m.to > today) items.push({ ...base, key: `joined:${m.iso3}:${m.org}:${m.start || 'undated'}`, kind: 'igo', title: `${getEntity(c)?.name} is a member of ${getEntity(org)?.name}${m.start ? ` (since ${m.start})` : ''} — newly recorded on Wikidata`, at: m.from && m.from <= today && m.from >= addDaysIso(today, -30) ? dayAt(m.from) : new Date().toISOString() });
  }
  emitNew('org-memberships', items, 60000);
  const hqRels: NewRel[] = [];
  for (const o of d.orgs) { const city = entityByQid(o.hq); const org = idOf.get(o.qid); if (city && org) hqRels.push({ from: org, to: city, type: 'headquartered_in', sourceId: 'wikidata-orgs' }); }
  setLiveRels('wikidata-org-seats', hqRels);
  // Heads in office today: one whose term Wikidata says ends on a coming day stays until then (the
  // link carries the date); a successor named ahead is linked, and announced, from the day they start.
  const leadRels: NewRel[] = []; const leadItems: Change[] = [];
  for (const h of holdersOn(d.leaders, today)) {
    const org = idOf.get(h.of); if (!org) continue;
    const name = getEntity(org)?.name;
    const pid = personFor(h, `${h.role} of ${name} (from Wikidata).`, retrievedAt);
    leadRels.push({ from: pid, to: org, type: 'leads', role: `${h.role}, ${name}`, validFrom: h.start, sourceId: 'wikidata-orgs', ...termEnds(h, today) });
    leadItems.push({ key: `orgleader:${h.of}:${h.person}:${h.from || 'undated'}`, kind: 'leader', entityIds: [org, pid], title: `${name}: ${h.name} is ${h.role.toLowerCase()}${h.start ? ` (since ${h.start})` : ''}, per Wikidata`,
      detail: `Per Wikidata (community-maintained)${h.to && h.to > today ? `; the term is recorded to end on ${h.to}` : ''}. Verify with the organization’s own site.`, url: wdUrl(h.of), sourceId: 'wikidata-orgs', quality: 'community',
      importance: (sitelinks.get(h.of) || 0) >= 100 ? 7 : 6, at: h.from && h.from >= addDaysIso(today, -30) ? dayAt(h.from) : new Date().toISOString() });
  }
  setLiveRels('wikidata-org-leaders', leadRels);
  emitNew('org-leaders', leadItems);
  const next = untilNextDay([...boundaries(d.memberships), ...boundaries(d.leaders)]);
  return { organizations: d.orgs.length, created, memberships: rels.length, newLinks: added, leaders: leadRels.length, ahead, nextInMs: next };
}
const addDaysIso = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
registerConnector({
  id: 'wikidata-organizations', label: 'Wikidata — organizations & memberships', sourceIds: ['wikidata-orgs'], everyHours: 48, delaySec: 40,
  provides: 'Every international organization with three or more member countries, who belongs (with join and leave dates), where it sits and who leads it — checked against the hand-entered member lists',
  run: async (ctx) => {
    const r = await organizationsData(ctx); const a = applyOrganizations(r.data, r.fetchedAt);
    return { detail: `${a.organizations} organizations (${a.created} new), ${a.memberships} memberships${a.ahead ? ` (${a.ahead} entered ahead, linked on their start day)` : ''}, ${a.leaders} leaders`, fetchedAt: r.fetchedAt, stale: r.stale,
      counts: { organizations: a.organizations, created: a.created, memberships: a.memberships, newLinks: a.newLinks, leaders: a.leaders }, nextInMs: a.nextInMs };
  },
});

// ───────────────────────── Central banks ─────────────────────────
export interface BankInfo { qid: string; label: string; iso3?: string; jurIso?: string; jurLabel?: string; sitelinks: number; website?: string; inception?: string; desc?: string; }
export function parseBanks(rows: any[]): BankInfo[] {
  const by = new Map<string, BankInfo>();
  for (const r of rows) {
    const qid = qidOf(val(r, 'bank')); const label = val(r, 'label'); if (!qid || !label) continue;
    const b = by.get(qid) || by.set(qid, { qid, label, sitelinks: num(val(r, 'sl')) || 0 }).get(qid)!;
    b.iso3 ||= val(r, 'iso3'); b.jurIso ||= val(r, 'jurIso'); b.jurLabel ||= val(r, 'jurLabel'); b.website ||= val(r, 'website'); b.inception ||= wdDate(val(r, 'inception')); b.desc ||= val(r, 'desc');
  }
  return [...by.values()];
}
/** Where a central bank's policy applies: its jurisdiction if that is a country, the EU for the euro area, else its country. */
export function bankPlace(b: BankInfo) {
  if (b.jurIso && byIso3.has(b.jurIso)) return byIso3.get(b.jurIso)!;
  if (b.jurLabel && /euro ?(zone|area)|european union/i.test(b.jurLabel)) return 'igo:eu';
  return b.iso3 ? byIso3.get(b.iso3) : undefined;
}
async function banksData(ctx?: JobContext) {
  return cached('wd:central-banks:v2', 3 * 86400, async () => {
    const banks = parseBanks(await sparql(`SELECT ?bank ?label ?iso3 ?jurIso ?jurLabel ?sl ?website ?inception ?desc WHERE { ?bank wdt:P31 wd:Q66344 ; wikibase:sitelinks ?sl . FILTER NOT EXISTS { ?bank wdt:P576 [] } ?bank rdfs:label ?label FILTER(LANG(?label)="en") OPTIONAL { ?bank wdt:P17 ?c . ?c wdt:P298 ?iso3 } OPTIONAL { ?bank wdt:P1001 ?jur . OPTIONAL { ?jur wdt:P298 ?jurIso } OPTIONAL { ?jur rdfs:label ?jurLabel FILTER(LANG(?jurLabel)="en") } } OPTIONAL { ?bank wdt:P856 ?website } OPTIONAL { ?bank wdt:P571 ?inception } OPTIONAL { ?bank schema:description ?desc FILTER(LANG(?desc)="en") } }`));
    const heads = parseHolders(await batched(banks.map((b) => b.qid), 150, (values) => `SELECT ?bank ?person ?name ?role ?start ?end WHERE { VALUES ?bank { ${values} } ${holderBranch('?bank', 'P488', 'Governor')} UNION ${holderBranch('?bank', 'P1037', 'Governor')} ${HOLDER_TAIL} }`), 'bank');
    return { banks, heads };
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
export function applyBanks(d: { banks: BankInfo[]; heads: Holder[] }, retrievedAt: string, today = todayUtc()) {
  // One central bank per country or currency area: the best-known (e.g. the Federal Reserve System, not its regional banks).
  const best = new Map<string, BankInfo>();
  for (const b of d.banks) { const place = bankPlace(b); if (!place) continue; const cur = best.get(place); if (!cur || b.sitelinks > cur.sitelinks) best.set(place, b); }
  const rels: NewRel[] = []; const idOf = new Map<string, string>();
  for (const [place, b] of best) {
    const id = entityByQid(b.qid) || `institution:wd-${b.qid.toLowerCase()}`;
    upsertEntity({ id, type: 'institution', name: b.label, depth: getEntity(id)?.depth || 'baseline', summary: `${cap(b.desc) || 'Central bank'} — central bank of ${getEntity(place)?.name}${place === 'igo:eu' ? ' (euro area)' : ''}.`,
      facts: [b.inception && fact('Founded', b.inception, 'wikidata-institutions', retrievedAt), b.website && fact('Website', b.website, 'wikidata-institutions', retrievedAt)].filter(Boolean) as Fact[],
      attrs: { wikidata: b.qid, sitelinks: b.sitelinks, kind: 'central bank', website: b.website, origin: 'wikidata' }, sources: ['wikidata-institutions'] } as Entity);
    rels.push({ from: id, to: place, type: 'central_bank_of', sourceId: 'wikidata-institutions', retrievedAt });
    idOf.set(b.qid, id);
  }
  setLiveRels('wikidata-central-banks', rels);
  // Governors in office today: one whose term ends on a coming day keeps the office until then (the
  // Banxico governor, end 2027-12-31, is shown now); a successor named ahead takes it on the day.
  const heads = holdersOn(d.heads, today).filter((h) => idOf.has(h.of));
  const leadRels: NewRel[] = [];
  for (const h of heads) {
    const bank = idOf.get(h.of)!;
    const pid = personFor(h, `${h.role} of ${getEntity(bank)?.name} (from Wikidata).`, retrievedAt);
    leadRels.push({ from: pid, to: bank, type: 'leads', role: `${h.role}, ${getEntity(bank)?.name}`, validFrom: h.start, sourceId: 'wikidata-institutions', ...termEnds(h, today) });
  }
  setLiveRels('wikidata-central-bank-heads', leadRels);
  // Keyed by the term's start: a governor appointed for a second term is news, and the same term
  // never is twice. The producer replaced 'central-bank-heads' (keys without the start): its first run
  // after the upgrade is a silent baseline, not about 150 repeated announcements.
  emitNew('central-bank-governors', heads.map((h): Change => ({ key: `governor:${h.of}:${h.person}:${h.from || 'undated'}`, kind: 'leader', entityIds: [idOf.get(h.of)!, entityByQid(h.person) || ''].filter(Boolean),
    title: `${getEntity(idOf.get(h.of)!)?.name}: ${h.name} is ${h.role.toLowerCase()}${h.start ? ` (since ${h.start})` : ''}`, detail: `Per Wikidata (community-maintained)${h.to && h.to > today ? `; the term is recorded to end on ${h.to}` : ''}.`,
    sourceId: 'wikidata-institutions', quality: 'community', importance: 6, at: h.from && h.from >= addDaysIso(today, -30) ? dayAt(h.from) : new Date().toISOString(), url: wdUrl(h.person) })));
  return { banks: best.size, heads: leadRels.length, nextInMs: untilNextDay(boundaries(d.heads.filter((h) => idOf.has(h.of)))) };
}
/** The central bank of a country or currency area, if loaded. */
export function centralBankOf(placeId: string) { return relsOfType(placeId, 'central_bank_of', 'in')[0]?.from; }
registerConnector({
  id: 'wikidata-central-banks', label: 'Wikidata — central banks', sourceIds: ['wikidata-institutions'], everyHours: 72, delaySec: 55,
  provides: 'The central bank of every country (the ECB for the euro area) and its current governor',
  run: async (ctx) => { const r = await banksData(ctx); const a = applyBanks(r.data, r.fetchedAt); return { detail: `${a.banks} central banks, ${a.heads} governors`, fetchedAt: r.fetchedAt, stale: r.stale, counts: { banks: a.banks, heads: a.heads }, nextInMs: a.nextInMs }; },
});

// ───────────────────────── Capitals and big cities ─────────────────────────
export interface CityInfo { qid: string; label: string; iso3: string; pop?: number; coord?: [number, number]; capitalOf: string[]; sitelinks: number; }
export function parseCities(rows: any[]): CityInfo[] {
  const by = new Map<string, CityInfo>();
  for (const r of rows) {
    const qid = qidOf(val(r, 'city')); const label = val(r, 'label'); const iso3 = val(r, 'iso3'); if (!qid || !label || !iso3) continue;
    const c = by.get(qid) || by.set(qid, { qid, label, iso3, capitalOf: [], sitelinks: num(val(r, 'sl')) || 0 }).get(qid)!;
    const pop = num(val(r, 'pop')); if (pop && (!c.pop || pop > c.pop)) c.pop = pop;
    c.coord ||= point(val(r, 'coord'));
    // One country per row, or several joined by "|" (a city that is the capital of two).
    for (const capOf of (val(r, 'capitalOf') || '').split('|').filter(Boolean)) if (!c.capitalOf.includes(capOf)) c.capitalOf.push(capOf);
  }
  return [...by.values()].filter((c) => c.coord);
}
// One row per city: the largest population figure Wikidata records (a city has one per census year)
// and one point. Asked row by row, the answers ran to millions of rows that the query service cut off
// at its 60-second limit, so the connector never completed. The range hint lets the population filter
// use an index, and the settlement class is tested city by city (935 cities, about 36 s, checked
// 2026-11-30).
export const CAPITALS_QUERY = `SELECT ?city (SAMPLE(?lbl) AS ?label) (SAMPLE(?cap) AS ?iso3) (MAX(?p) AS ?pop) (SAMPLE(?c) AS ?coord) (MAX(?s) AS ?sl) (GROUP_CONCAT(DISTINCT ?cap; separator="|") AS ?capitalOf) WHERE { ?country wdt:P298 ?cap ; wdt:P36 ?city . ?city wdt:P625 ?c ; wikibase:sitelinks ?s . OPTIONAL { ?city wdt:P1082 ?p } ?city rdfs:label ?lbl FILTER(LANG(?lbl)="en") } GROUP BY ?city`;
export const BIG_CITIES_QUERY = `SELECT ?city (SAMPLE(?lbl) AS ?label) (SAMPLE(?i) AS ?iso3) (MAX(?p) AS ?pop) (SAMPLE(?c) AS ?coord) (MAX(?s) AS ?sl) WHERE { hint:Query hint:optimizer "None" . ?city wdt:P1082 ?p . hint:Prior hint:rangeSafe true . FILTER(?p >= 1000000) ?city wdt:P17 ?country . ?country wdt:P298 ?i . FILTER NOT EXISTS { ?city wdt:P298 [] } ?city wdt:P625 ?c ; wikibase:sitelinks ?s . FILTER EXISTS { ?city wdt:P31/wdt:P279* wd:Q486972 } ?city rdfs:label ?lbl FILTER(LANG(?lbl)="en") } GROUP BY ?city`;
async function citiesData(ctx?: JobContext) {
  return cached('wd:cities:v1', 7 * 86400, async () => parseCities([
    // A short answer is not the list (the last good copy stays in use): about 200 capitals, 900 big cities.
    ...requireRows(await sparql(CAPITALS_QUERY), 150, 'Capitals on Wikidata'),
    ...requireRows(await sparql(BIG_CITIES_QUERY), 300, 'Cities of a million people or more on Wikidata'),
  ]), { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
// The date of each figure chosen: the point in time (P585) of the population statement that holds it,
// asked for 200 cities at a time (on 1 Dec 2026: Tokyo 2022, Paris 2023, Berlin 2025-12-31). A city
// whose statement has no date is answered without one: its year is not stated.
export const POP_DATES_QUERY = (list: { qid: string; pop: number }[]) => `SELECT ?city (MAX(?when) AS ?at) WHERE { VALUES (?city ?want) { ${list.map((c) => `(wd:${c.qid} ${c.pop})`).join(' ')} } ?city p:P1082 ?st . ?st ps:P1082 ?p . FILTER(?p = ?want) OPTIONAL { ?st pq:P585 ?when } } GROUP BY ?city`;
/** City QID → the date of its figure (null: the statement gives none). A city missing from the answer was not matched. */
export function parsePopDates(rows: any[]) {
  const out: Record<string, string | null> = {};
  for (const r of rows) { const q = qidOf(val(r, 'city')); if (q) out[q] = val(r, 'at') || null; }
  return out;
}
/** City QID → the figure asked about and its statement's date (null: the statement gives none). */
export type PopDates = Record<string, { pop: number; at: string | null }>;
async function popDatesData(cities: CityInfo[], ctx?: JobContext) {
  const list = cities.filter(keepCity).filter((c): c is CityInfo & { pop: number } => !!c.pop);
  // v2: each date is kept with the figure it dates. A copy kept after a failed read may be older than the
  // cities' figures: a date is used only for the figure it was read for.
  return cached('wd:cities:pop-dates:v2', 7 * 86400, async () => {
    const out: PopDates = {};
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      const got = parsePopDates(requireRows(await sparql(POP_DATES_QUERY(part)), Math.ceil(part.length / 2), 'Dates of the cities’ population figures on Wikidata'));
      for (const c of part) if (c.qid in got) out[c.qid] = { pop: c.pop, at: got[c.qid] };
    }
    return out;
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
const tierFor = (c: CityInfo) => (c.pop && c.pop >= 10e6 ? 1 : c.capitalOf.length || (c.pop && c.pop >= 3e6) ? 2 : 3);
/** Wikidata also files metropolitan and urban areas ("Phoenix–Mesa–Scottsdale urban area", "Moscow
 *  metropolitan area") under human settlements. Such items have few Wikipedia articles (of 935 places
 *  of a million or more on 2026-11-30, 170 had fewer than 20, nearly all areas), so a city that is not
 *  a capital is kept when known in 20 Wikipedias or more. */
export const CITY_MIN_SITELINKS = 20;
export const keepCity = (c: CityInfo) => c.capitalOf.length > 0 || c.sitelinks >= CITY_MIN_SITELINKS;
/** A city's population fact: the figure with its date, or why it has none (a date read for another figure is not its date). */
function popFact(c: CityInfo, retrievedAt: string, dates?: PopDates) {
  const d = dates?.[c.qid]?.pop === c.pop ? dates?.[c.qid] : undefined; const base = 'The largest population figure Wikidata records for the city';
  return fact('Population', c.pop!, 'wikidata-cities', retrievedAt, d?.at ? { asOf: wdDate(d.at), note: `${base}.` }
    : { note: `${base}; ${d ? 'year not stated' : 'the year of that figure was not read'}.` });
}
const citySummary = (c: CityInfo, country: string) => `${c.capitalOf.length ? `Capital of ${c.capitalOf.map((i) => getEntity(byIso3.get(i) || '')?.name).filter(Boolean).join(' and ')}` : `City in ${getEntity(country)?.name}`}${c.pop ? `; population ${c.pop.toLocaleString('en-US')} (Wikidata)` : ''}.`;
export function applyCities(all: CityInfo[], retrievedAt: string, dates?: PopDates) {
  let created = 0, matched = 0; const rels: NewRel[] = [];
  const cities = all.filter(keepCity);
  // Existing cities by country and name (US cities sit under their state, so the country is looked up).
  const byName = new Map<string, string>();
  for (const e of listByType('city')) { const c = countryOf(e.id); for (const n of [e.name, ...(e.aliases || [])]) byName.set(`${c}|${normName(n)}`, e.id); }
  for (const c of cities) {
    const country = byIso3.get(c.iso3); if (!country) continue;
    const existing = entityByQid(c.qid) || byName.get(`${country}|${normName(c.label)}`);
    const attrs = { wikidata: c.qid, sitelinks: c.sitelinks, ...(c.pop ? { population: c.pop } : {}), ...(c.capitalOf.length ? { capital: true } : {}) };
    if (existing) {
      const e = getEntity(existing)!;
      // A city this connector added is restated on every run (the retry once the dates are read, the weekly
      // read): its figure, the figure's year and its summary stay current. A hand-checked city keeps its own.
      const own = existing === `city:wd-${c.qid.toLowerCase()}` && c.pop ? { summary: citySummary(c, country), facts: [popFact(c, retrievedAt, dates)] } : {};
      enrich(existing, { ...attrs, tier: e.attrs?.tier ?? tierFor(c) }, { ...(e.coords ? {} : { coords: c.coord }), ...own }); matched++;
    } else {
      upsertEntity({ id: `city:wd-${c.qid.toLowerCase()}`, type: 'city', name: c.label, depth: 'baseline', parentId: country, coords: c.coord,
        summary: citySummary(c, country),
        facts: c.pop ? [popFact(c, retrievedAt, dates)] : [], attrs: { ...attrs, tier: tierFor(c), origin: 'wikidata' }, sources: ['wikidata-cities'] } as Entity);
      created++;
    }
    const id = existing || `city:wd-${c.qid.toLowerCase()}`;
    rels.push({ from: id, to: country, type: 'located_in', sourceId: 'wikidata-cities' });
    for (const iso of c.capitalOf) { const cc = byIso3.get(iso); if (cc) rels.push({ from: id, to: cc, type: 'capital_of', sourceId: 'wikidata-cities' }); }
  }
  setLiveRels('wikidata-cities', rels);
  return { cities: cities.length, created, matched, areas: all.length - cities.length };
}
registerConnector({
  id: 'wikidata-cities', label: 'Wikidata — capitals & big cities', sourceIds: ['wikidata-cities'], everyHours: 168, delaySec: 25,
  provides: 'Every national capital and every city of a million people or more, with population and location, added to the map',
  run: async (ctx) => {
    const r = await citiesData(ctx);
    // The dates of the figures come second: without them the cities are still added, their figures
    // "not read" for the year, and the run is not fresh, so it is tried again (and restates them).
    const d = await popDatesData(r.data, ctx).catch((e: any) => ({ error: oneLine(String(e?.message || e), 200) }));
    const dates = 'data' in d ? d.data : undefined;
    const a = applyCities(r.data, r.fetchedAt, dates);
    const figure = new Map(r.data.map((c) => [c.qid, c.pop]));
    const dated = dates ? Object.entries(dates).filter(([q, x]) => x.at && figure.get(q) === x.pop).length : 0;
    return { detail: `${a.cities} cities (${a.created} new, ${a.matched} matched)${a.areas ? `; ${a.areas} places known in fewer than ${CITY_MIN_SITELINKS} Wikipedias left out (mostly metropolitan and urban areas)` : ''}; ${'data' in d ? `${dated} of ${Object.keys(d.data).length} population figures dated${d.stale ? ' (an older copy)' : ''}` : `the dates of the population figures were not read: ${d.error}`}`,
      fetchedAt: 'data' in d && d.fetchedAt < r.fetchedAt ? d.fetchedAt : r.fetchedAt, stale: r.stale || !('data' in d) || !!d.stale, counts: { cities: a.cities, created: a.created, matched: a.matched, dated } };
  },
});

// ───────────────────────── Listed companies ─────────────────────────
// Yahoo Finance symbol suffix for each exchange, by ISO 10383 market identifier code (Yahoo's own convention).
// Wikidata gives Frankfurt's operating code FRAA: its listings are quoted on Xetra, the venue the same
// exchange runs (".DE").
const YAHOO_SUFFIX: Record<string, string> = {
  XNYS: '', XNAS: '', ARCX: '', BATS: '', XASE: '', XLON: '.L', XTKS: '.T', XHKG: '.HK', XPAR: '.PA', XAMS: '.AS', XBRU: '.BR', XLIS: '.LS', XETR: '.DE', FRAA: '.DE', XFRA: '.F', XSWX: '.SW', XVTX: '.SW',
  XTSE: '.TO', XASX: '.AX', XKRX: '.KS', XKOS: '.KQ', XNSE: '.NS', XBOM: '.BO', XSHG: '.SS', XSHE: '.SZ', XTAI: '.TW', XMIL: '.MI', XMAD: '.MC', XSTO: '.ST', XOSL: '.OL', XCSE: '.CO',
  XHEL: '.HE', BVMF: '.SA', XJSE: '.JO', XSAU: '.SR', XSES: '.SI', XKLS: '.KL', XBKK: '.BK', XIDX: '.JK', XMEX: '.MX', XDUB: '.IR', XWBO: '.VI', XIST: '.IS', XTAE: '.TA', XBUE: '.BA',
  XSGO: '.SN', XWAR: '.WA', XPRA: '.PR', XBUD: '.BD', XATH: '.AT', XNZE: '.NZ', MISX: '.ME', XICE: '.IC', XPHS: '.PS', XCAI: '.CA', DSMD: '.QA', XADS: '.AD', XDFM: '.AE',
};
export function yahooSymbol(ticker: string, mic?: string) {
  if (!mic || !(mic in YAHOO_SUFFIX)) return undefined;
  const t = ticker.trim().replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(t)) return undefined;
  if (mic === 'XHKG') return `${t.replace(/^0+/, '').padStart(4, '0')}.HK`;
  return `${YAHOO_SUFFIX[mic] === '' ? t.replace(/\./g, '-') : t}${YAHOO_SUFFIX[mic]}`;
}
/** One listing: the ticker, the exchange's market identifier code (MIC, Wikidata P7534), its name, and the
 *  countries Wikidata gives the exchange (Nasdaq has two, the United States and Sweden). */
export interface Listing { ticker: string; mic?: string; exchange?: string; exIsos?: string[]; }
/** Someone in a company office, with the statement's days (an end still ahead: due to leave then). */
export interface Officer { qid: string; name: string; from?: string; to?: string; }
export interface CompanyInfo { qid: string; label: string; iso3?: string; sitelinks: number; listings: Listing[]; desc?: string; founded?: string; website?: string; employees?: number; hq?: string; hqLabel?: string; hqIso?: string; industries: { qid: string; label: string }[]; parent?: string; ceos: Officer[]; chairs: Officer[]; }
/** The stock-exchange listings query. The market identifier code is P7534 ("MIC market code"); P2283,
 *  read before, is "uses", which no exchange carries, so no Wikidata company ever got a quote. */
export const LISTINGS_QUERY = (minSitelinks: number) => `SELECT ?co ?label ?ticker ?mic ?exLabel ?exIso ?iso3 ?sl WHERE { ?co p:P414 ?st . ?st ps:P414 ?ex ; pq:P249 ?ticker . ${NOT_ENDED('?st', '?lend')} ?co wikibase:sitelinks ?sl . FILTER(?sl >= ${minSitelinks}) FILTER NOT EXISTS { ?co wdt:P576 [] } OPTIONAL { ?ex wdt:P7534 ?mic } OPTIONAL { ?ex rdfs:label ?exLabel FILTER(LANG(?exLabel)="en") } OPTIONAL { ?ex wdt:P17 ?exc . ?exc wdt:P298 ?exIso } OPTIONAL { ?co wdt:P17 ?c . ?c wdt:P298 ?iso3 } ?co rdfs:label ?label FILTER(LANG(?label)="en") }`;
/** Details of a batch of companies, with the chief executive (P169) and chair (P488) statements not yet ended and their dates. */
const officerBlock = (prop: string, v: string) => `OPTIONAL { ?co p:${prop} ?${v}s . ?${v}s ps:${prop} ?${v} . ${NOT_ENDED(`?${v}s`, `?${v}End`)} OPTIONAL { ?${v}s pq:P580 ?${v}Start } ?${v} rdfs:label ?${v}Label FILTER(LANG(?${v}Label)="en") }`;
export const DETAILS_QUERY = (values: string) => `SELECT ?co ?desc ?founded ?website ?employees ?hq ?hqLabel ?hqIso ?industry ?industryLabel ?parent ?ceo ?ceoLabel ?ceoStart ?ceoEnd ?chair ?chairLabel ?chairStart ?chairEnd WHERE { VALUES ?co { ${values} } OPTIONAL { ?co schema:description ?desc FILTER(LANG(?desc)="en") } OPTIONAL { ?co wdt:P571 ?founded } OPTIONAL { ?co wdt:P856 ?website } OPTIONAL { ?co wdt:P1128 ?employees } OPTIONAL { ?co wdt:P159 ?hq . OPTIONAL { ?hq rdfs:label ?hqLabel FILTER(LANG(?hqLabel)="en") } OPTIONAL { ?hq wdt:P17 ?hqc . ?hqc wdt:P298 ?hqIso } } OPTIONAL { ?co wdt:P452 ?industry . ?industry rdfs:label ?industryLabel FILTER(LANG(?industryLabel)="en") } OPTIONAL { ?co wdt:P749 ?parent } ${officerBlock('P169', 'ceo')} ${officerBlock('P488', 'chair')} }`;
export function parseCompanies(rows: any[]): CompanyInfo[] {
  const by = new Map<string, CompanyInfo>();
  for (const r of rows) {
    const qid = qidOf(val(r, 'co')); const label = val(r, 'label'); if (!qid || !label) continue;
    const c = by.get(qid) || by.set(qid, { qid, label, sitelinks: num(val(r, 'sl')) || 0, listings: [], industries: [], ceos: [], chairs: [] }).get(qid)!;
    c.iso3 ||= val(r, 'iso3');
    const ticker = val(r, 'ticker'); const mic = val(r, 'mic'); const exIso = val(r, 'exIso');
    if (!ticker) continue;
    let l = c.listings.find((x) => x.ticker === ticker && x.mic === mic);
    if (!l) { l = { ticker, mic, exchange: val(r, 'exLabel') }; c.listings.push(l); }
    if (exIso && !(l.exIsos ||= []).includes(exIso)) l.exIsos.push(exIso);
  }
  return [...by.values()];
}
export function parseCompanyDetails(rows: any[], into: Map<string, CompanyInfo>) {
  const officer = (list: Officer[], r: any, v: string) => {
    const qid = qidOf(val(r, v)); const name = val(r, `${v}Label`); if (!qid || !name) return;
    const from = wdDay(val(r, `${v}Start`)), to = wdDay(val(r, `${v}End`));
    if (!list.some((o) => o.qid === qid && o.from === from && o.to === to)) list.push({ qid, name, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  };
  for (const r of rows) {
    const c = into.get(qidOf(val(r, 'co')) || ''); if (!c) continue;
    c.desc ||= val(r, 'desc'); c.founded ||= wdDate(val(r, 'founded')); c.website ||= val(r, 'website');
    const emp = num(val(r, 'employees')); if (emp && (!c.employees || emp > c.employees)) c.employees = emp;
    c.hq ||= qidOf(val(r, 'hq')); c.hqLabel ||= val(r, 'hqLabel'); c.hqIso ||= val(r, 'hqIso');
    const ind = qidOf(val(r, 'industry')); const indL = val(r, 'industryLabel'); if (ind && indL && !c.industries.some((i) => i.qid === ind)) c.industries.push({ qid: ind, label: indL });
    c.parent ||= qidOf(val(r, 'parent'));
    officer(c.ceos ||= [], r, 'ceo'); officer(c.chairs ||= [], r, 'chair');
  }
}
/** The officer in office on `today`: begun and not ended; of several, the one who started last. */
export const officerOn = (list: Officer[] | undefined, today = todayUtc()) => (list || []).filter((o) => inForce(o, today)).sort((a, b) => (b.from || '').localeCompare(a.from || ''))[0];
const MIN_SITELINKS = Math.max(5, Number(process.env.WIKIDATA_COMPANY_MIN_SITELINKS) || 25);
/** Why the last answer was not used (shown with the older copy that stays in use). */
let companiesProblem: string | undefined;
async function companiesData(ctx?: JobContext) {
  return cached(`wd:companies:${MIN_SITELINKS}:v2`, 3 * 86400, async () => {
    const companies = parseCompanies(await sparql(LISTINGS_QUERY(MIN_SITELINKS)));
    // Without market codes no listing gets a quote symbol: an answer where fewer than half carry one is
    // not taken as complete (about 98% did when checked), and the last good copy stays in use.
    const cov = listingCoverage(companies);
    if (!cov.listings || cov.withMic < cov.listings / 2) {
      companiesProblem = `Wikidata answered with ${cov.withMic} of ${cov.listings} listings carrying a market code (P7534): fewer than half, so the answer was not used`;
      throw new Error(companiesProblem);
    }
    companiesProblem = undefined;
    const map = new Map(companies.map((c) => [c.qid, c]));
    parseCompanyDetails(await batched([...map.keys()], 80, DETAILS_QUERY), map);
    return [...map.values()];
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0 });
}
const LEGAL = /\b(incorporated|inc|corporation|corp|company|co|limited|ltd|plc|ag|se|sa|nv|spa|s\.?p\.?a|ab|asa|oyj|holdings?|group|n\.?v\.?|s\.?a\.?|k\.?k\.?|co\.?,? ltd)\b\.?/gi;
export const companyKey = (name: string) => normName(name.replace(LEGAL, ' '));
/** The country of a listing's exchange: Wikidata's, when it gives exactly one (Nasdaq has two, the United
 *  States and Sweden, so it is never taken as Swedish); else the market code's country. */
export const listingCountry = (l: Listing) => (l.exIsos?.length === 1 ? l.exIsos[0] : l.mic ? MIC_COUNTRY[l.mic] : undefined);
/** Primary listing: one on an exchange in the company's own country, else the first with a known symbol. */
export function primaryListing(c: CompanyInfo) {
  const withSym = c.listings.map((l) => ({ ...l, symbol: yahooSymbol(l.ticker, l.mic) })).filter((l) => l.symbol);
  const home = (iso3?: string) => withSym.find((l) => iso3 && listingCountry(l) === iso3);
  return home(c.iso3) || withSym.find((l) => YAHOO_SUFFIX[l.mic!] === '') || withSym[0];
}
const MIC_COUNTRY: Record<string, string> = { XNYS: 'USA', XNAS: 'USA', ARCX: 'USA', BATS: 'USA', XASE: 'USA', XLON: 'GBR', XTKS: 'JPN', XHKG: 'HKG', XPAR: 'FRA', XAMS: 'NLD', XBRU: 'BEL', XLIS: 'PRT', XETR: 'DEU', FRAA: 'DEU', XFRA: 'DEU', XSWX: 'CHE', XVTX: 'CHE', XTSE: 'CAN', XASX: 'AUS', XKRX: 'KOR', XKOS: 'KOR', XNSE: 'IND', XBOM: 'IND', XSHG: 'CHN', XSHE: 'CHN', XTAI: 'TWN', XMIL: 'ITA', XMAD: 'ESP', XSTO: 'SWE', XOSL: 'NOR', XCSE: 'DNK', XHEL: 'FIN', BVMF: 'BRA', XJSE: 'ZAF', XSAU: 'SAU', XSES: 'SGP', XKLS: 'MYS', XBKK: 'THA', XIDX: 'IDN', XMEX: 'MEX', XDUB: 'IRL', XWBO: 'AUT', XIST: 'TUR', XTAE: 'ISR', XBUE: 'ARG', XSGO: 'CHL', XWAR: 'POL', XPRA: 'CZE', XBUD: 'HUN', XATH: 'GRC', XNZE: 'NZL', MISX: 'RUS', XICE: 'ISL', XPHS: 'PHL', XCAI: 'EGY', DSMD: 'QAT', XADS: 'ARE', XDFM: 'ARE' };
/** How the listings read: how many carry a market code, and the codes no quote symbol is known for. */
export function listingCoverage(list: CompanyInfo[]) {
  const all = list.flatMap((c) => c.listings);
  const withMic = all.filter((l) => l.mic).length;
  const unknown = new Map<string, number>(); for (const l of all) if (l.mic && !(l.mic in YAHOO_SUFFIX)) unknown.set(l.mic, (unknown.get(l.mic) || 0) + 1);
  return { listings: all.length, withMic, noSuffix: [...unknown.values()].reduce((a, b) => a + b, 0), unknownMics: [...unknown].sort((a, b) => b[1] - a[1]).map(([m]) => m) };
}
export function applyCompanies(list: CompanyInfo[], retrievedAt: string, today = todayUtc()) {
  const curated = listByType('company');
  const bySymbol = new Map<string, string>(); const byKey = new Map<string, string>();
  for (const e of curated) {
    for (const s of [e.attrs?.quoteSymbol, e.attrs?.secTicker].filter(Boolean)) bySymbol.set(String(s).toUpperCase(), e.id);
    for (const n of [e.name, ...(e.aliases || [])]) { const k = companyKey(n); if (k.length > 2) byKey.set(k, e.id); }
  }
  // Industries used by three or more companies become nodes (matched to hand-entered industries by name).
  const indCount = new Map<string, { label: string; n: number }>();
  for (const c of list) for (const i of c.industries) { const x = indCount.get(i.qid) || indCount.set(i.qid, { label: i.label, n: 0 }).get(i.qid)!; x.n++; }
  const industryId = new Map<string, string>();
  for (const [qid, { label, n }] of indCount) {
    if (n < 3) continue;
    const match = entityByQid(qid) || listByType('industry').find((e) => [e.name, ...(e.aliases || [])].some((x) => normName(x) === normName(label)))?.id;
    const id = match || `industry:wd-${qid.toLowerCase()}`;
    if (match) enrich(match, { wikidata: qid });
    else upsertEntity({ id, type: 'industry', name: cap(label)!, depth: 'baseline', summary: `Industry (from Wikidata), with ${n} listed companies loaded.`, attrs: { wikidata: qid, origin: 'wikidata' }, sources: ['wikidata-companies'] } as Entity);
    industryId.set(qid, id);
  }
  const rels: NewRel[] = []; const idOf = new Map<string, string>(); let created = 0, matched = 0, quoted = 0;
  const notes: string[] = [];
  for (const c of list) {
    const pl = primaryListing(c);
    if (pl?.symbol) quoted++;
    const existing = entityByQid(c.qid) || (pl?.symbol && bySymbol.get(pl.symbol.toUpperCase())) || c.listings.map((l) => bySymbol.get(l.ticker.toUpperCase())).find(Boolean) || byKey.get(companyKey(c.label));
    const country = (c.iso3 && byIso3.get(c.iso3)) || (c.hqIso && byIso3.get(c.hqIso)) || undefined;
    const listings = c.listings.map((l) => `${l.ticker}${l.exchange ? ` (${l.exchange})` : ''}`);
    const facts = [c.founded && fact('Founded', c.founded, 'wikidata-companies', retrievedAt), c.employees && fact('Employees', c.employees, 'wikidata-companies', retrievedAt), c.hqLabel && fact('Headquarters', c.hqLabel, 'wikidata-companies', retrievedAt),
      listings.length && fact('Listed as', listings.slice(0, 4).join(', '), 'wikidata-companies', retrievedAt), c.website && fact('Website', c.website, 'wikidata-companies', retrievedAt)].filter(Boolean) as Fact[];
    let id: string;
    if (existing) {
      id = existing; matched++;
      const e = getEntity(existing)!;
      enrich(existing, { wikidata: c.qid, sitelinks: c.sitelinks, ...(!e.attrs?.quoteSymbol && pl?.symbol ? { quoteSymbol: pl.symbol, public: true } : {}) }, e.depth === 'curated' ? {} : { facts });
    } else {
      id = `company:wd-${c.qid.toLowerCase()}`; created++;
      upsertEntity({ id, type: 'company', name: c.label, depth: 'baseline', summary: `${cap(c.desc) || 'Listed company'}${country ? ` (${getEntity(country)?.name})` : ''}.`, facts,
        attrs: { wikidata: c.qid, sitelinks: c.sitelinks, public: !!pl?.symbol, quoteSymbol: pl?.symbol, exchange: pl?.exchange, tickers: listings, hqCountry: country, employees: c.employees, website: c.website, founded: c.founded?.slice(0, 4), origin: 'wikidata',
          ...(pl && pl.mic && YAHOO_SUFFIX[pl.mic] === '' ? { secTicker: pl.ticker.toUpperCase() } : {}) },
        aliases: [...new Set(c.listings.map((l) => l.ticker))].slice(0, 4), sources: ['wikidata-companies'] } as Entity);
    }
    idOf.set(c.qid, id);
    const hqCity = entityByQid(c.hq);
    if (hqCity) rels.push({ from: id, to: hqCity, type: 'headquartered_in', sourceId: 'wikidata-companies' });
    else if (country) rels.push({ from: id, to: country, type: 'headquartered_in', sourceId: 'wikidata-companies' });
    for (const i of c.industries) { const ind = industryId.get(i.qid); if (ind) rels.push({ from: id, to: ind, type: 'in_industry', sourceId: 'wikidata-companies' }); }
  }
  // Parents, and executives in office today (a hand-checked company's leader is compared, not replaced;
  // a successor named ahead takes over on the day, a chief executive due to leave stays until then).
  const execRels: NewRel[] = []; const ceoItems: Change[] = []; const chairItems: Change[] = [];
  for (const c of list) {
    const id = idOf.get(c.qid)!;
    const parent = c.parent && (idOf.get(c.parent) || entityByQid(c.parent));
    if (parent && parent !== id) rels.push({ from: id, to: parent, type: 'subsidiary_of', sourceId: 'wikidata-companies' });
    const e = getEntity(id)!;
    for (const [who, role] of [[officerOn(c.ceos, today), 'Chief executive officer'], [officerOn(c.chairs, today), 'Chair']] as const) {
      if (!who) continue;
      const item = (key: string, title: string): Change => ({ key, kind: 'leader', entityIds: [id, entityByQid(who.qid) || ''].filter(Boolean), title, detail: `Per Wikidata (community-maintained)${who.to ? `; recorded to leave on ${who.to}` : ''}. Verify with the company’s investor relations.`,
        sourceId: 'wikidata-companies', quality: 'community', importance: c.sitelinks >= 60 ? 6 : 4, at: who.from && who.from >= addDaysIso(today, -30) ? dayAt(who.from) : new Date().toISOString(), url: wdUrl(c.qid) });
      if (role === 'Chair') chairItems.push(item(`chair:${c.qid}:${who.qid}`, `${e.name}: ${who.name} is chair (per Wikidata)`));
      else ceoItems.push(item(`ceo:${c.qid}:${who.qid}`, `${e.name}: ${who.name} is chief executive (per Wikidata)`));
      const curatedLead = relsOfType(id, 'leads', 'in').filter((r) => !r.origin && (role === 'Chair' ? /chair/i.test(r.role || '') : /chief executive|ceo/i.test(r.role || '')) && !r.validTo);
      if (curatedLead.length && e.depth === 'curated') {
        if (!curatedLead.some((r) => [getEntity(r.from)?.name, ...(getEntity(r.from)?.aliases || [])].some((n) => n && normName(n) === normName(who.name)))) notes.push(`${e.name}: Wikidata lists ${who.name} as ${role.toLowerCase()}; the hand-checked record lists ${curatedLead.map((r) => getEntity(r.from)?.name).join(', ')}.`);
        continue;
      }
      const pid = personFor({ person: who.qid, name: who.name }, `${role} of ${e.name} (from Wikidata).`, retrievedAt);
      execRels.push({ from: pid, to: id, type: 'leads', role: `${role}, ${e.name}`, validFrom: who.from, sourceId: 'wikidata-companies', ...(who.to && who.to > today ? { data: { termEnds: who.to } } : {}) });
    }
  }
  setLiveRels('wikidata-companies', rels);
  setLiveRels('wikidata-executives', execRels);
  emitNew('company-ceos', ceoItems, 60000);
  emitNew('company-chairs', chairItems, 60000);
  for (const n of notes) { const name = n.split(':')[0]; const e = listByType('company').find((x) => x.name === name); if (e) enrich(e.id, { leaderNotes: [n] }); }
  const next = untilNextDay(list.flatMap((c) => [...boundaries(c.ceos || []), ...boundaries(c.chairs || [])]));
  return { companies: list.length, created, matched, quoted, industries: industryId.size, executives: execRels.length, disagreements: notes.length, nextInMs: next };
}
registerConnector({
  id: 'wikidata-companies', label: 'Wikidata — listed companies', sourceIds: ['wikidata-companies'], everyHours: 72, delaySec: 75,
  provides: `Listed companies known in ${MIN_SITELINKS}+ Wikipedia languages: stock tickers (→ live quotes), head office, industry, parent company, chief executive and chair — hand-checked companies are compared, not overwritten`,
  run: async (ctx) => {
    const r = await companiesData(ctx); const a = applyCompanies(r.data, r.fetchedAt); const cov = listingCoverage(r.data);
    return {
      detail: `${a.companies} companies (${a.created} new, ${a.matched} matched, ${a.quoted} with a quote symbol), ${a.industries} industries, ${a.executives} executives${a.disagreements ? `, ${a.disagreements} leader disagreements` : ''}; ${cov.withMic} of ${cov.listings} listings carry a market code${cov.noSuffix ? `, ${cov.noSuffix} on exchanges without a known quote symbol (${cov.unknownMics.slice(0, 6).join(', ')})` : ''}${r.stale ? `. Older copy from ${r.fetchedAt.slice(0, 10)} in use${companiesProblem ? `: ${companiesProblem}` : ''}` : ''}`,
      fetchedAt: r.fetchedAt, stale: r.stale, counts: { companies: a.companies, quoted: a.quoted, executives: a.executives, listings: cov.listings, withMic: cov.withMic }, nextInMs: a.nextInMs,
    };
  },
});
