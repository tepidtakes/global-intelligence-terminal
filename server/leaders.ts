// Leaders and tenure (function LEAD). Wikidata's head-of-state (P35) and head-of-government (P6)
// statements on country items, current and ended, with their start (P580) and end (P582) dates:
//   • ended terms become dated links (validFrom/validTo) in the knowledge web, so the graph keeps
//     the history: the government section lists previous holders, a person's profile the offices
//     they held, and the network shows who held power when;
//   • a holder who leaves office becomes a change of its own ("leader-exit"), not only the arrival
//     of a successor;
//   • GET /api/leaders: who holds each office now and for how long, and whose term ends, or goes to
//     an election, within 12 months; GET /api/leaders/:iso3: one country's holders over time.
// The loader is loadLeaders in server/augment.ts (it also reconciles the hand-checked records);
// this module parses the statements, adds the history and departures, and reads them back.
// Wikidata is community-edited (CC0): every row says so, and gaps (acting holders, missing dates,
// terms still open after a successor took office) are shown, not filled in.
import type express from 'express';
import { entities, getEntity, upsertEntity, relsOfType, listByType, findPerson, stub, countryOf } from './graph.js';
import { emitNew, kvGet, kvSet, registerChangeKind, type Change } from './changes.js';
import type { Entity, Relationship } from '../shared/types.js';
import { ACTING, OFFICE_LABEL, OFFICE_REL, addDays, daysBetween, electionDecides, electionFor, preciseDate, todayIso, type DatePrecision, type Office } from '../shared/leaders.js';

registerChangeKind('leader-exit', 'Leaders leaving office', '🚪');

type NewRel = Omit<Relationship, 'id' | 'origin'>;
const OFFICES: Office[] = ['hos', 'hog'];

// ───────────────────────── Statements ─────────────────────────
/** One P35 or P6 statement on a country item: a term in office. */
export interface Term {
  /** ISO 3166-1 alpha-3 code of the country item. */ key: string;
  /** Wikidata's statement id: the same term keeps it across loads. */ statement: string;
  qid: string; name: string; desc?: string;
  start?: string; startPrecision?: DatePrecision;
  end?: string; endPrecision?: DatePrecision;
  /** Wikidata says the term is over but not when ("unknown value" as the end time). */ endUnknown?: boolean;
  preferred: boolean;
  /** "acting", "interim"…, from the statement's role qualifiers (P2868, P3831). */ acting?: string;
  /** How the term ended, where Wikidata records it (P1534: resignation, death in office, a coup…). */ endCause?: string;
}

/** Every head-of-state (P35) or head-of-government (P6) statement on items with an ISO alpha-3
 *  code, ended ones included, with date precision, acting role and end cause. A person known only
 *  by a "mul" (all-languages) label still has a name: the English-only label used before dropped
 *  some current leaders entirely. */
export const termsQuery = (prop: 'P35' | 'P6') => `SELECT ?iso ?st ?person ?en ?mul ?desc ?start ?startPrec ?end ?endPrec ?rank ?role ?cause WHERE { ?country wdt:P298 ?iso ; p:${prop} ?st . ?st ps:${prop} ?person ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pqv:P580/wikibase:timePrecision ?startPrec } OPTIONAL { ?st pq:P582 ?end } OPTIONAL { ?st pqv:P582/wikibase:timePrecision ?endPrec } OPTIONAL { ?st pq:P2868|pq:P3831 ?r . ?r rdfs:label ?role FILTER(LANG(?role)="en") } OPTIONAL { ?st pq:P1534 ?c . ?c rdfs:label ?cause FILTER(LANG(?cause)="en") } OPTIONAL { ?person rdfs:label ?en FILTER(LANG(?en)="en") } OPTIONAL { ?person rdfs:label ?mul FILTER(LANG(?mul)="mul") } OPTIONAL { ?person schema:description ?desc FILTER(LANG(?desc)="en") } }`;

const PREC: Record<string, DatePrecision> = { '11': 'day', '10': 'month', '9': 'year' };
const lit = (b: any): string | undefined => (b && (b.type === 'literal' || b.type === 'typed-literal') && typeof b.value === 'string' ? b.value : undefined);
const dayOf = (b: any) => { const v = lit(b); return v && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : undefined; };
const precOf = (b: any): DatePrecision => PREC[lit(b) || ''] || 'day';

/** SPARQL rows → one term per statement. A statement repeats across rows when it has several role
 *  or end-cause qualifiers; rows without a Wikidata person ("unknown value") or any label are skipped. */
export function parseTerms(rows: any[], keyVar = 'iso'): Term[] {
  const by = new Map<string, Term>();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const key = lit(r[keyVar]); const st = typeof r.st?.value === 'string' ? r.st.value as string : '';
    const person = r.person?.type === 'uri' && typeof r.person.value === 'string' ? r.person.value as string : '';
    const qid = person.startsWith('http://www.wikidata.org/entity/') ? person.slice(person.lastIndexOf('/') + 1) : '';
    const name = (lit(r.en) || lit(r.mul) || lit(r.name) || '').trim();
    if (!key || !st || !/^Q\d+$/.test(qid) || !name) continue;
    const statement = st.slice(st.lastIndexOf('/') + 1);
    let t = by.get(statement);
    if (!t) { t = { key, statement, qid, name, preferred: /PreferredRank$/.test(String(r.rank?.value || '')) }; const desc = lit(r.desc); if (desc) t.desc = desc; by.set(statement, t); }
    const start = dayOf(r.start); const end = dayOf(r.end);
    if (start && (!t.start || start < t.start)) { t.start = start; t.startPrecision = precOf(r.startPrec); }
    if (end && (!t.end || end > t.end)) { t.end = end; t.endPrecision = precOf(r.endPrec); }
    // An end that is not a readable date ("unknown value"): the term is over, its date not recorded.
    if (r.end && !end) t.endUnknown = true;
    const role = lit(r.role); if (role && ACTING.test(role)) t.acting = role;
    const cause = lit(r.cause); if (cause && !t.endCause) t.endCause = cause;
  }
  for (const t of by.values()) if (t.end) delete t.endUnknown;
  return [...by.values()];
}

/** Over by today (an end date today or earlier, or an end Wikidata does not date). A future end
 *  date is a term still running, due to end then. */
export const isEnded = (t: Pick<Term, 'end' | 'endUnknown'>, today = todayIso()) => !!t.endUnknown || (!!t.end && t.end <= today);

/** What a link for this term carries besides its dates: the statement, how precise the dates are,
 *  an acting role, how it ended, and a scheduled end date for a term still running. */
export function termData(t: Partial<Term>, today = todayIso()): { data?: Record<string, any> } {
  const data: Record<string, any> = {};
  if (t.statement) data.statement = t.statement;
  if (t.startPrecision && t.startPrecision !== 'day') data.startPrecision = t.startPrecision;
  if (t.end && t.end <= today && t.endPrecision && t.endPrecision !== 'day') data.endPrecision = t.endPrecision;
  if (t.end && t.end > today) { data.termEnds = t.end; if (t.endPrecision && t.endPrecision !== 'day') data.termEndsPrecision = t.endPrecision; }
  if (t.acting) data.acting = t.acting;
  if (t.endCause) data.endCause = t.endCause;
  return Object.keys(data).length ? { data } : {};
}

// ───────────────────────── History: ended terms as dated links ─────────────────────────
export interface LeaderData { hos: Term[]; hog: Term[]; offices: Record<string, { hos?: string; hog?: string }>; }
const roleOf = (d: Pick<LeaderData, 'offices'>, iso: string, office: Office) => d.offices[iso]?.[office] || OFFICE_LABEL[office];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Head of government" reads as a common noun in a sentence; "Prime Minister of France" keeps its capitals. */
const lcRole = (role: string) => (/^(Head|Governor)/.test(role) ? role.charAt(0).toLowerCase() + role.slice(1) : role);

/** Links for every dated ended term, and the people they need, added to the leaders' live batch
 *  (one batch with the current holders, so a person's earlier and current terms never dispute each
 *  other). Runs after the current holders are reconciled with the hand-checked records. */
export function historyLinks(d: LeaderData, retrievedAt: string, today = todayIso()) {
  // Identities in one pass: looking people up one by one while adding others would rebuild the
  // name and Wikidata-id indexes each time (quadratic in the number of people).
  const byQid = new Map<string, string>();
  for (const e of entities.values()) if (e.attrs?.wikidata) byQid.set(String(e.attrs.wikidata), e.id);
  const ended = OFFICES.flatMap((office) => d[office].filter((t) => !!t.end && t.end <= today && getEntity(`country:${t.key}`)).map((t) => ({ t, office })));
  const idFor = new Map<string, string>(); const toCreate = new Map<string, { t: Term; office: Office }>();
  for (const { t, office } of ended) {
    if (idFor.has(t.qid) || toCreate.has(t.qid)) continue;
    const known = byQid.get(t.qid);
    if (known) { idFor.set(t.qid, known); continue; }
    // The same name is the same person only if nothing says otherwise: another Wikidata id, or a
    // home in another country (a namesake in Congress is not a former prime minister).
    const named = findPerson([t.name]); const other = named ? getEntity(named) : undefined;
    const home = named ? countryOf(named) : undefined;
    if (other && (!other.attrs?.wikidata || other.attrs.wikidata === t.qid) && (!home || home === `country:${t.key}`)) {
      other.attrs = { ...(other.attrs || {}), wikidata: t.qid }; idFor.set(t.qid, other.id); continue;
    }
    toCreate.set(t.qid, { t, office });
  }
  for (const [qid, { t, office }] of toCreate) {
    const id = `person:wd-${qid.toLowerCase()}`;
    const place = getEntity(`country:${t.key}`);
    if (!getEntity(id)) upsertEntity({
      id, type: 'person', name: t.name, depth: 'baseline',
      summary: t.desc ? `${cap(t.desc)}.` : `Former ${lcRole(roleOf(d, t.key, office))} (${place?.name}), from Wikidata.`,
      facts: [{ label: 'Wikidata', value: `https://www.wikidata.org/wiki/${qid}`, sourceId: 'wikidata', quality: 'community', retrievedAt }],
      attrs: { wikidata: qid, nationality: place?.name, origin: 'wikidata' }, sources: ['wikidata'],
    } as Entity);
    idFor.set(qid, id);
  }
  const rels: NewRel[] = []; let covered = 0;
  for (const { t, office } of ended) {
    const placeId = `country:${t.key}`; const pid = idFor.get(t.qid); if (!pid) continue;
    const type = OFFICE_REL[office];
    // A hand-checked record that has this person in office now covers Wikidata's earlier terms of
    // the same spell (Wikidata often starts a new statement at each re-election): not repeated.
    if (relsOfType(placeId, type, 'in').some((x) => !x.origin && x.from === pid && !x.validTo && (!x.validFrom || !t.start || x.validFrom.slice(0, 10) <= t.start))) { covered++; continue; }
    rels.push({ from: pid, to: placeId, type, role: roleOf(d, t.key, office), validFrom: t.start, validTo: t.end, sourceId: 'wikidata', retrievedAt, ...termData(t, today) });
  }
  return { rels, people: toCreate.size, ended: ended.length, covered };
}

// ───────────────────────── Departures ─────────────────────────
/** Who held each office at the last load: every open statement, the one shown first. */
export interface OpenHolder { qid: string; name: string; start?: string; best: boolean; acting?: string }
export type HolderState = Record<string, OpenHolder[]>;
type HolderLike = { qid: string; name: string; start?: string; acting?: string };
export type CurrentMap = Map<string, { best: HolderLike; others: HolderLike[] }>;

export function holderState(cur: Record<Office, CurrentMap>): HolderState {
  const s: HolderState = {};
  for (const office of OFFICES) for (const [key, h] of cur[office]) {
    s[`${key}|${office}`] = [h.best, ...h.others].map((x, i) => ({ qid: x.qid, name: x.name, ...(x.start ? { start: x.start } : {}), best: i === 0, ...(x.acting ? { acting: x.acting } : {}) }));
  }
  return s;
}

export interface Departure {
  /** Stable for one term: the same departure never becomes two changes. */ key: string;
  iso: string; office: Office; holder: OpenHolder; how: 'ended' | 'replaced';
  end?: string; endPrecision?: DatePrecision; endUnknown?: boolean; endCause?: string; successor?: OpenHolder;
}
/** Holders who were in office at the last load and are not now. A term that gained an end date is a
 *  departure when its holder was the one shown, or when it ended within `recentDays` (so a clean-up
 *  that dates a century-old term announces nothing). A statement that disappeared is a departure only
 *  when the holder was the one shown and someone else is in office now. */
export function findDepartures(prev: HolderState, next: HolderState, terms: Pick<LeaderData, 'hos' | 'hog'>, today = todayIso(), recentDays = 120): Departure[] {
  const out: Departure[] = [];
  for (const [k, list] of Object.entries(prev)) {
    const [iso, office] = k.split('|') as [string, Office];
    if (!OFFICES.includes(office) || !Array.isArray(list)) continue;
    const now = next[k] || [];
    const successor = now.find((h) => h.best);
    for (const p of list) {
      if (!p?.qid || now.some((h) => h.qid === p.qid)) continue; // still in office (a new term counts)
      const key = `exit:country:${iso}:${office}:${p.qid}:${p.start || 'undated'}`;
      const ended = terms[office].filter((t) => t.key === iso && t.qid === p.qid && isEnded(t, today));
      const term = ended.find((t) => (t.start || '') === (p.start || '')) || [...ended].sort((a, b) => (b.end || '').localeCompare(a.end || ''))[0];
      const succ = successor && successor.qid !== p.qid ? successor : undefined;
      if (term) {
        const recent = !!term.end && (daysBetween(term.end, today) ?? Infinity) <= recentDays;
        if (!p.best && !recent) continue;
        out.push({ key, iso, office, holder: p, how: 'ended', ...(term.end ? { end: term.end, endPrecision: term.endPrecision } : { endUnknown: true }), ...(term.endCause ? { endCause: term.endCause } : {}), ...(succ ? { successor: succ } : {}) });
      } else if (p.best && succ) out.push({ key, iso, office, holder: p, how: 'replaced', successor: succ });
    }
  }
  return out;
}

const STATE_KEY = 'leaders:open-holders';
const personId = (qid: string) => { for (const e of entities.values()) if (e.attrs?.wikidata === qid && e.type === 'person') return e.id; return undefined; };
const fmtDay = (d?: string, p?: DatePrecision) => preciseDate(d, p);

export function departureChange(dep: Departure, d: Pick<LeaderData, 'offices'>): Change {
  const placeId = `country:${dep.iso}`; const place = getEntity(placeId);
  const role = lcRole(roleOf(d, dep.iso, dep.office));
  const pid = personId(dep.holder.qid); const sid = dep.successor ? personId(dep.successor.qid) : undefined;
  const who = `${dep.holder.name}${dep.holder.acting ? ` (${dep.holder.acting})` : ''}`;
  const after = dep.successor ? `; ${dep.successor.name}${dep.successor.acting ? ` (${dep.successor.acting})` : ''} ${dep.successor.start ? `has held the office since ${fmtDay(dep.successor.start)}` : 'now holds the office'}` : '';
  const title = dep.how === 'replaced'
    ? `${place?.name || dep.iso}: Wikidata no longer lists ${who} as ${role}${after}`
    : `${place?.name || dep.iso}: ${who} is no longer ${role}${dep.end ? ` (term ended ${fmtDay(dep.end, dep.endPrecision)}${dep.endCause ? `, ${dep.endCause}` : ''})` : ' (end date not recorded)'}${after}`;
  const cq = place?.attrs?.wikidata;
  return {
    key: dep.key, kind: 'leader-exit', entityIds: [placeId, ...(pid ? [pid] : []), ...(sid ? [sid] : [])], title,
    detail: `Per Wikidata (community-maintained): ${dep.how === 'replaced' ? 'the statement naming this holder was removed and another holder is listed' : 'the term now has an end date'}. Verify with an official source.`,
    url: `https://www.wikidata.org/wiki/${cq || dep.holder.qid}`, sourceId: 'wikidata', quality: 'community',
    importance: dep.holder.acting ? 6 : dep.office === 'hog' ? 8 : 7, at: dep.end ? `${dep.end}T00:00:00Z` : new Date().toISOString(),
  };
}

/** A departed holder's profile no longer says they hold the office. */
function retireFacts(dep: Departure, d: Pick<LeaderData, 'offices'>) {
  const pid = personId(dep.holder.qid); const e = pid ? getEntity(pid) : undefined; if (!e?.facts) return;
  const role = roleOf(d, dep.iso, dep.office);
  if (relsOfType(e.id, OFFICE_REL[dep.office], 'out').some((r) => r.to === `country:${dep.iso}` && !r.validTo)) return;
  e.facts = e.facts.filter((f) => !(f.sourceId === 'wikidata' && f.label === 'In office since'))
    .map((f) => (f.sourceId === 'wikidata' && f.label === 'Current role' && f.value === role ? { ...f, label: 'Last office', note: dep.end ? `Until ${dep.end}` : 'Ended; end date not recorded on Wikidata' } : f));
}

// ───────────────────────── The load's snapshot (for the pages) ─────────────────────────
interface Snapshot extends LeaderData { fetchedAt: string; stale: boolean; loadedAt: string; open: HolderState; }
let snap: Snapshot | null = null;
export const leadersSnapshot = () => snap;

/** After the leaders' links are in the web: departures since the last load become changes, and
 *  the pages get this load's terms. A load that lists far fewer holders than the last (a partial
 *  answer) records no departures and keeps the last state. */
export function recordDepartures(cur: Record<Office, CurrentMap>, d: LeaderData, meta: { fetchedAt: string; stale: boolean }, today = todayIso()) {
  const next = holderState(cur);
  snap = { hos: d.hos, hog: d.hog, offices: d.offices, fetchedAt: meta.fetchedAt, stale: meta.stale, loadedAt: new Date().toISOString(), open: next };
  const prev = kvGet<HolderState | null>(STATE_KEY, null);
  const count = (s: HolderState) => Object.values(s).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  if (prev && count(next) < 0.8 * count(prev)) {
    console.warn(`[leaders] ${count(next)} current holders against ${count(prev)} at the last load: departures not recorded this time`);
    return { departures: 0, recorded: 0, suspect: true };
  }
  const deps = prev ? findDepartures(prev, next, d, today) : [];
  for (const dep of deps) retireFacts(dep, d);
  const r = emitNew('leader-exits', deps.map((dep) => departureChange(dep, d)));
  kvSet(STATE_KEY, next);
  return { departures: deps.length, recorded: r.recorded, baseline: r.baseline };
}

// ───────────────────────── Reading: who holds power, for how long ─────────────────────────
const EXT_DAYS = 365;
const relEnded = (r: Pick<Relationship, 'validTo'>, today: string) => !!r.validTo && r.validTo.slice(0, 10) <= today;
const qidOfPerson = (id: string) => getEntity(id)?.attrs?.wikidata as string | undefined;

/** Where consecutive terms of the same person in the same office follow each other within a month
 *  (Wikidata starts a new statement at each re-election), the spell began with the first of them. */
export function spellStart(terms: Term[], qid: string | undefined, since: string | undefined, sincePrecision: DatePrecision = 'day') {
  let start = since; let prec = sincePrecision;
  if (!qid || !since) return { start, precision: prec };
  const mine = terms.filter((t) => t.qid === qid && t.start && t.end).sort((a, b) => b.start!.localeCompare(a.start!));
  for (const t of mine) {
    if (t.start! >= start!) continue;
    const gap = daysBetween(t.end, start);
    if (gap == null || gap < 0 || gap > 31) break;
    // Someone else in office in between breaks the spell.
    if (terms.some((o) => o.qid !== qid && o.start && o.start > t.end! && o.start < start!)) break;
    start = t.start; prec = t.startPrecision || 'day';
  }
  return { start, precision: prec };
}

export interface HolderRow {
  country: { id: string; name: string; flag?: string; iso3: string; independent: boolean };
  office: Office | 'both'; role: string; person: { id: string; name: string };
  since?: string; sincePrecision: DatePrecision; spellStart?: string; spellPrecision: DatePrecision;
  /** Days in office to today: the terminal's own calculation from the start date; null when Wikidata has none. */ days: number | null; approx: boolean;
  acting?: string; sourceId: string; live: boolean; termEnds?: string; termEndsPrecision?: DatePrecision;
  /** Several current records for this office (a joint office, or sources that disagree). */ several?: number;
}

const byCountry = (terms: Term[]) => { const m = new Map<string, Term[]>(); for (const t of terms) (m.get(t.key) || m.set(t.key, []).get(t.key)!).push(t); return m; };
function currentRows(today: string, terms: Pick<LeaderData, 'hos' | 'hog'>, only?: Entity) {
  const rows: HolderRow[] = [];
  const idx: Record<Office, Map<string, Term[]>> = { hos: byCountry(terms.hos), hog: byCountry(terms.hog) };
  for (const c of only ? [only] : listByType('country')) {
    if (!c.iso3) continue;
    const per: Record<Office, HolderRow[]> = { hos: [], hog: [] };
    for (const office of OFFICES) {
      const links = relsOfType(c.id, OFFICE_REL[office], 'in').filter((r) => !relEnded(r, today) && getEntity(r.from));
      for (const r of links) {
        const p = getEntity(r.from)!; const qid = qidOfPerson(p.id);
        const mine = idx[office].get(c.iso3) || [];
        const sp = spellStart(mine, qid, r.validFrom?.slice(0, 10), r.data?.startPrecision || 'day');
        const days = daysBetween(sp.start, today);
        // A hand-checked record keeps its own dates; Wikidata's open term for the same person still
        // says whether the holder is acting and when the term is due to end.
        const wd = r.origin ? undefined : mine.find((t) => t.qid === qid && !isEnded(t, today));
        const data = { ...(wd ? termData(wd, today).data : {}), ...(r.data || {}) };
        per[office].push({
          country: { id: c.id, name: c.name, flag: c.flag, iso3: c.iso3, independent: !!c.attrs?.independent }, office, role: r.role || OFFICE_LABEL[office],
          person: { id: p.id, name: p.name }, since: r.validFrom?.slice(0, 10), sincePrecision: r.data?.startPrecision || 'day', spellStart: sp.start, spellPrecision: sp.precision,
          days: days != null && days >= 0 ? days : null, approx: sp.precision !== 'day', ...(data.acting ? { acting: data.acting } : {}), sourceId: r.sourceId || 'curated', live: !!r.origin,
          ...(data.termEnds ? { termEnds: data.termEnds, termEndsPrecision: data.termEndsPrecision || 'day' } : {}), ...(links.length > 1 ? { several: links.length } : {}),
        });
      }
    }
    // The same person as head of state and of government (a presidential system): one row.
    for (const h of per.hos) {
      const i = per.hog.findIndex((g) => g.person.id === h.person.id);
      if (i >= 0) { const g = per.hog.splice(i, 1)[0]; rows.push({ ...h, office: 'both', role: h.role === g.role ? h.role : `${h.role} · ${g.role}`, termEnds: h.termEnds || g.termEnds }); } else rows.push(h);
    }
    rows.push(...per.hog);
  }
  return rows.sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || a.country.name.localeCompare(b.country.name));
}

/** National elections ahead within 12 months, by country. */
function electionsAhead(today: string) {
  const until = addDays(today, EXT_DAYS); const by = new Map<string, Entity[]>();
  for (const e of listByType('event')) {
    if (e.attrs?.category !== 'election' || (e.attrs?.scope && e.attrs.scope !== 'national')) continue;
    const date = String(e.attrs?.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > until) continue;
    for (const r of relsOfType(e.id, 'affects', 'out')) if (r.to.startsWith('country:')) (by.get(r.to) || by.set(r.to, []).get(r.to)!).push(e);
  }
  for (const l of by.values()) l.sort((a, b) => String(a.attrs?.date).localeCompare(String(b.attrs?.date)));
  return by;
}

export interface EndingRow extends HolderRow {
  basis: 'wikidata-end' | 'election'; date: string; datePrecision: DatePrecision;
  election?: { id: string; name: string; office?: string; decides: 'presidential' | 'legislative' };
}
/** Terms that end within 12 months: from an end date Wikidata already has, else from the next
 *  national election the terminal holds that decides the office (the holder may win it again). */
export function termEndings(rows: HolderRow[], today: string, elections = electionsAhead(today)): EndingRow[] {
  const until = addDays(today, EXT_DAYS); const out: EndingRow[] = [];
  for (const r of rows) {
    if (r.termEnds && r.termEnds > today && r.termEnds <= until) { out.push({ ...r, basis: 'wikidata-end', date: r.termEnds, datePrecision: r.termEndsPrecision || 'day' }); continue; }
    const kind = electionFor(r.office === 'both' ? 'hog' : r.office, r.role, r.office === 'both');
    if (!kind) continue;
    const e = (elections.get(r.country.id) || []).find((x) => electionDecides(String(x.attrs?.office || ''), x.name)[kind]);
    if (e) out.push({ ...r, basis: 'election', date: String(e.attrs!.date).slice(0, 10), datePrecision: 'day', election: { id: e.id, name: e.name, office: e.attrs?.office, decides: kind } });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.country.name.localeCompare(b.country.name));
}

type LoaderStatus = { ok: boolean; detail: string; at: string } | undefined;
const SOURCES = ['wikidata', 'wikipedia-elections'];
const LOADING = 'Leaders are still loading from Wikidata. The list fills in a minute or two after the terminal starts.';

export function worldView(status: LoaderStatus, today = todayIso()) {
  if (!snap && (!status || status.ok)) return { error: LOADING };
  const terms = snap || { hos: [], hog: [] };
  const holders = currentRows(today, terms);
  return {
    ready: true, fetchedAt: snap?.fetchedAt, stale: !!snap?.stale, loadedAt: snap?.loadedAt, unavailable: status && !status.ok ? status.detail : undefined,
    holders, ending: termEndings(holders, today), sourceIds: SOURCES,
    counts: { countries: new Set(holders.map((h) => h.country.id)).size, holders: holders.length, missingStart: holders.filter((h) => h.days == null).length, acting: holders.filter((h) => h.acting).length },
  };
}

export interface TermRow {
  office: Office | 'both'; role: string; person: { id: string; name: string };
  from?: string; fromPrecision: DatePrecision; to?: string; toPrecision: DatePrecision; current: boolean;
  days: number | null; approx: boolean; reversed?: boolean; acting?: string; endCause?: string; termEnds?: string; sourceId: string; live: boolean; note?: string;
}
export function countryView(iso3: string, status: LoaderStatus, today = todayIso()) {
  const c = getEntity(`country:${iso3}`); if (!c || c.type !== 'country') return undefined;
  if (!snap && (!status || status.ok)) return { error: LOADING };
  const rows: TermRow[] = [];
  for (const office of OFFICES) for (const r of relsOfType(c.id, OFFICE_REL[office], 'in')) {
    const p = getEntity(r.from); if (!p) continue;
    const from = r.validFrom?.slice(0, 10); const to = r.validTo?.slice(0, 10); const current = !relEnded(r, today);
    const fromPrecision: DatePrecision = r.data?.startPrecision || 'day'; const toPrecision: DatePrecision = r.data?.endPrecision || 'day';
    const days = daysBetween(from, current ? today : to);
    rows.push({ office, role: r.role || OFFICE_LABEL[office], person: { id: p.id, name: p.name }, from, fromPrecision, to: current ? undefined : to, toPrecision, current,
      days: days != null && days >= 0 ? days : null, approx: fromPrecision !== 'day' || (!current && toPrecision !== 'day'), ...(days != null && days < 0 ? { reversed: true } : {}),
      ...(r.data?.acting ? { acting: r.data.acting } : {}), ...(r.data?.endCause ? { endCause: r.data.endCause } : {}), ...(current && r.data?.termEnds ? { termEnds: r.data.termEnds } : {}),
      sourceId: r.sourceId || 'curated', live: !!r.origin, ...(r.note ? { note: r.note } : {}) });
  }
  // One row for a term held as head of state and of government at once. Where Wikidata names the
  // same office for both roles (a presidential system: "President of the United States"), a term
  // recorded under either one is a term in both.
  const sameOffice = !!snap?.offices[iso3]?.hos && snap.offices[iso3].hos === snap.offices[iso3].hog;
  const near = (a?: string, b?: string) => a === b || (daysBetween(a, b) ?? 99) ** 2 <= 1;
  const merged: TermRow[] = [];
  for (const r of rows) {
    if (sameOffice) r.office = 'both';
    const twin = merged.find((m) => (sameOffice || (m.office !== r.office && m.office !== 'both')) && m.person.id === r.person.id && m.current === r.current && near(m.from, r.from) && near(m.to, r.to));
    if (twin) { twin.office = 'both'; if (twin.role !== r.role) twin.role = `${twin.role} · ${r.role}`; } else merged.push(r);
  }
  merged.sort((a, b) => Number(b.current) - Number(a.current) || (b.from || '').localeCompare(a.from || ''));
  // What Wikidata lists that is not a dated link: terms still open after a later holder took office,
  // and terms that ended on a date it does not record.
  const gaps: { office: Office; name: string; from?: string; fromPrecision?: DatePrecision; problem: string }[] = [];
  for (const office of OFFICES) {
    for (const h of snap?.open[`${iso3}|${office}`] || []) if (!h.best) gaps.push({ office, name: h.name, from: h.start, problem: h.start ? 'Listed as still in office, though a later holder is shown — the end date is probably missing on Wikidata' : 'Listed without start or end dates' });
    for (const t of (snap?.[office] || []).filter((x) => x.key === iso3 && x.endUnknown)) gaps.push({ office, name: t.name, from: t.start, fromPrecision: t.startPrecision, problem: 'Ended; the end date is not recorded on Wikidata' });
  }
  const dated = merged.filter((r) => r.from).map((r) => r.from!).sort();
  const holders = currentRows(today, snap || { hos: [], hog: [] }, c);
  return {
    country: { ...stub(c.id)!, iso3, independent: !!c.attrs?.independent }, govUrl: `/entity/${encodeURIComponent(c.id)}#government`,
    fetchedAt: snap?.fetchedAt, stale: !!snap?.stale, unavailable: status && !status.ok ? status.detail : undefined,
    current: holders, ending: termEndings(holders, today), rows: merged, gaps,
    earliest: dated[0], missingStart: merged.filter((r) => !r.from).length, notes: (c.attrs?.leaderNotes || []) as string[], sourceIds: SOURCES,
  };
}

/** GET /api/leaders and GET /api/leaders/:iso3. `status` is the leaders loader's last run. */
export function registerLeadersRoutes(api: express.Router, status: () => LoaderStatus) {
  api.get('/leaders', (_req, res) => {
    const v = worldView(status());
    if ('error' in v) return res.status(503).json(v);
    res.json(v);
  });
  api.get('/leaders/:iso3', (req, res) => {
    const iso3 = String(req.params.iso3 || '').toUpperCase();
    const v = /^[A-Z]{3}$/.test(iso3) ? countryView(iso3, status()) : undefined;
    if (!v) return res.status(404).json({ error: `No country has the code “${String(req.params.iso3).slice(0, 12)}”.` });
    if ('error' in v) return res.status(503).json(v);
    res.json(v);
  });
}
