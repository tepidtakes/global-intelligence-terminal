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
import { entities, getEntity, upsertEntity, relsOfType, listByType, findPerson, stub, countryOf, countryIdByName, normName } from './graph.js';
import { emitNew, kvGet, kvSet, registerChangeKind, type Change } from './changes.js';
import type { Entity, Relationship } from '../shared/types.js';
import { AS_OF_TEXT } from './data/curated.js';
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
  /** The office's name for this term, from the person's own "position held" (P39) record: see
   *  applyTitles. Absent when the record does not say which of the country's offices it was. */ title?: string;
  /** The person's own record of this office (P39) is over: every spell of it has an end, the last on
   *  this day, after the term began. The country's statement may still be open (Sudan's item kept
   *  Abdalla Hamdok as prime minister, preferred and undated, years after his own record ends it). */ recordEnd?: string;
}

/** Every head-of-state (P35) or head-of-government (P6) statement on items with an ISO alpha-3
 *  code, ended ones included, with date precision, acting role and end cause. A person known only
 *  by a "mul" (all-languages) label still has a name: the English-only label used before dropped
 *  some current leaders entirely. Descriptions come separately (descQuery): asked for here, they made
 *  the head-of-government query four times slower (about 25 s of Wikidata's 60 s limit). */
export const termsQuery = (prop: 'P35' | 'P6') => `SELECT ?iso ?st ?person ?en ?mul ?start ?startPrec ?end ?endPrec ?rank ?role ?cause WHERE { ?country wdt:P298 ?iso ; p:${prop} ?st . ?st ps:${prop} ?person ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pqv:P580/wikibase:timePrecision ?startPrec } OPTIONAL { ?st pq:P582 ?end } OPTIONAL { ?st pqv:P582/wikibase:timePrecision ?endPrec } OPTIONAL { ?st pq:P2868|pq:P3831 ?r . ?r rdfs:label ?role FILTER(LANG(?role)="en") } OPTIONAL { ?st pq:P1534 ?c . ?c rdfs:label ?cause FILTER(LANG(?cause)="en") } OPTIONAL { ?person rdfs:label ?en FILTER(LANG(?en)="en") } OPTIONAL { ?person rdfs:label ?mul FILTER(LANG(?mul)="mul") } }`;

/** For each statement, the offices among the country's head-of-state (P1906) or head-of-government
 *  (P1313) offices, current or former, that the person's own record lists as a position held (P39),
 *  with that position's dates. The country item names only today's office: without this, Elizabeth II
 *  was "President of Barbados" from 1966 and Turkey's former prime ministers "President of Turkey". */
export const titlesQuery = (prop: 'P35' | 'P6') => {
  const office = prop === 'P35' ? 'P1906' : 'P1313';
  return `SELECT ?st ?label ?ps ?pe WHERE { ?country wdt:P298 ?iso ; p:${prop} ?st ; p:${office}/ps:${office} ?office . ?st ps:${prop} ?person ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) ?person p:P39 ?pst . ?pst ps:P39 ?office . OPTIONAL { ?pst pq:P580 ?ps } OPTIONAL { ?pst pq:P582 ?pe } ?office rdfs:label ?label FILTER(LANG(?label)="en") }`;
};
/** The offices each country item names for its head of state (P1906) and of government (P1313), with
 *  their rank (about 5 s; the label lookup it replaces took 14 to 25 s). */
export const officesQuery = `SELECT ?iso ?prop ?label ?rank WHERE { VALUES (?prop ?p ?ps) { ("hos" p:P1906 ps:P1906) ("hog" p:P1313 ps:P1313) } ?c wdt:P298 ?iso ; ?p ?st . ?st ?ps ?office ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) ?office rdfs:label ?label FILTER(LANG(?label)="en") }`;
/** Today's office name per country and role: the best-ranked one (what `wdt:` gives), the first if several. */
export function parseOffices(rows: any[]) {
  const best: Record<string, Partial<Record<Office, { label: string; preferred: boolean }>>> = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const iso = lit(r?.iso); const prop = lit(r?.prop); const label = lit(r?.label)?.trim();
    if (!iso || (prop !== 'hos' && prop !== 'hog') || !label) continue;
    const preferred = /PreferredRank$/.test(String(r.rank?.value || '')); const o = (best[iso] ||= {}); const cur = o[prop];
    if (!cur || (preferred && !cur.preferred)) o[prop] = { label, preferred };
  }
  const offices: Record<string, { hos?: string; hog?: string }> = {};
  for (const [iso, o] of Object.entries(best)) offices[iso] = { ...(o.hos ? { hos: o.hos.label } : {}), ...(o.hog ? { hog: o.hog.label } : {}) };
  return offices;
}
/** English descriptions of up to a few hundred people ("President of France from 2012 to 2017"). */
export const descQuery = (qids: string[]) => `SELECT ?person ?desc WHERE { VALUES ?person { ${qids.filter((q) => /^Q\d+$/.test(q)).map((q) => `wd:${q}`).join(' ')} } ?person schema:description ?desc FILTER(LANG(?desc)="en") }`;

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

/** Each term's office name from titlesQuery rows. Of the offices the person's record lists, the one
 *  whose dates overlap the term most (Recep Tayyip Erdoğan as head of government: "Prime Minister of
 *  Turkey" for 2003–2014, "President of Turkey" from 2018); undated positions count only when no dated
 *  one fits. A term the record does not match, or matches two ways at once, gets no name: it is shown
 *  as "Head of state" or "Head of government" rather than under a guessed title. Returns how many. */
export function applyTitles(terms: Term[], rows: any[], today = todayIso()) {
  const by = new Map<string, { label: string; ps?: string; pe?: string; peRaw?: boolean }[]>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const st = typeof r?.st?.value === 'string' ? r.st.value.slice(r.st.value.lastIndexOf('/') + 1) : ''; const label = lit(r?.label)?.trim();
    if (!st || !label) continue;
    (by.get(st) || by.set(st, []).get(st)!).push({ label, ps: dayOf(r.ps), pe: dayOf(r.pe), peRaw: !!r.pe });
  }
  let titled = 0;
  for (const t of terms) {
    const c = by.get(t.statement); if (!c?.length) continue;
    const labels = [...new Set(c.map((x) => x.label))];
    let title = labels.length === 1 ? labels[0] : undefined;
    if (!title && t.start) {
      const s = t.start, e = t.end || today;
      const ranked = c.filter((x) => x.ps || x.pe).map((x) => ({ label: x.label, overlap: daysBetween(x.ps && x.ps > s ? x.ps : s, x.pe && x.pe < e ? x.pe : e) ?? -1, near: Math.abs(daysBetween(x.ps || s, s) ?? 1e9) }))
        .filter((x) => x.overlap > 0).sort((a, b) => b.overlap - a.overlap || a.near - b.near);
      const [a, b] = ranked;
      if (a && (!b || a.label === b.label || a.overlap !== b.overlap || a.near !== b.near)) title = a.label;
    }
    if (!title) { const undated = [...new Set(c.filter((x) => !x.ps && !x.pe).map((x) => x.label))]; if (undated.length === 1) title = undated[0]; }
    if (title) { t.title = title; titled++; }
    // The person's own record of the office: when every spell of it has a dated end, the last one after
    // this term began, the record says the office is over then, whatever the country's statement says.
    // A spell that ends the day the term starts is the previous one (a re-appointment the record does
    // not list yet), so the last end must come after the start.
    const spells = c.filter((x) => !title || x.label === title);
    if (!t.end && spells.length && spells.every((x) => x.pe)) {
      const last = spells.map((x) => x.pe!).sort().at(-1)!;
      if (!t.start || last > t.start) t.recordEnd = last;
    }
  }
  return titled;
}

/** Descriptions from descQuery rows, for terms that have none. */
export function applyDescriptions(terms: Term[], rows: any[]) {
  const by = new Map<string, string>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const q = typeof r?.person?.value === 'string' ? r.person.value.slice(r.person.value.lastIndexOf('/') + 1) : ''; const desc = lit(r?.desc);
    if (/^Q\d+$/.test(q) && desc && !by.has(q)) by.set(q, desc);
  }
  for (const t of terms) if (!t.desc && by.has(t.qid)) t.desc = by.get(t.qid);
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

// ───────────────────────── Who is in office ─────────────────────────
/** `offices`: the office each country item names today (P1906, P1313). `titled`: each term's own
 *  office name was looked up (applyTitles); data loaded without it falls back to today's names. */
export interface LeaderData { hos: Term[]; hog: Term[]; offices: Record<string, { hos?: string; hog?: string }>; titled?: boolean; }
/** A term's office name: its own, else (titles looked up, none fits) the generic one, else today's. */
export const titleOf = (d: Pick<LeaderData, 'offices' | 'titled'>, t: { title?: string } | undefined, iso: string, office: Office) =>
  t?.title || (d.titled ? OFFICE_LABEL[office] : d.offices[iso]?.[office] || OFFICE_LABEL[office]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Head of government" reads as a common noun in a sentence; "Prime Minister of France" keeps its capitals. */
const lcRole = (role: string) => (/^(Head|Governor)/.test(role) ? role.charAt(0).toLowerCase() + role.slice(1) : role);
const otherOffice = (o: Office): Office => (o === 'hos' ? 'hog' : 'hos');
/** The two properties name the same office in this country at this term (a president who also heads
 *  the government): the same title, or, without titles, the same office name on the country today. */
const sameTitle = (d: Pick<LeaderData, 'offices' | 'titled'>, a: Term, b: Term) =>
  a.title && b.title ? a.title === b.title : !d.titled && !!d.offices[a.key]?.hos && d.offices[a.key]?.hos === d.offices[a.key]?.hog;

/** Why an open statement is a leftover rather than a current holder, if it is one. A statement with no
 *  dates at all and not of preferred rank is one when its holder left the same office (a dated end) and
 *  someone else took it after (Edgar Lungu, listed without dates as Zambia's head of government though
 *  his presidency ended in 2021), or when the other property names the same office and ranks someone
 *  else first (Malawi). For every country and whatever its rank or dates, so is a statement whose
 *  holder's own record ends the office (recordEnd): Sudan's item kept Abdalla Hamdok as prime minister,
 *  preferred, years after his resignation in January 2022, which his own record dates. Such statements
 *  are listed among the gaps instead. */
export function staleReason(d: Pick<LeaderData, 'hos' | 'hog' | 'offices' | 'titled'>, t: Term, office: Office, today = todayIso()): string | undefined {
  if (!(t.start || t.end || t.endUnknown || t.preferred)) {
    const same = (o: Office, x: Term) => x.key === t.key && (o === office || sameTitle(d, x, t));
    for (const o of OFFICES) for (const x of d[o]) {
      if (x === t || x.qid !== t.qid || !same(o, x) || !x.end || !isEnded(x, today)) continue;
      if (d[o].some((y) => y.key === t.key && y.qid !== t.qid && !!y.start && y.start >= addDays(x.end!, -31)))
        return `Listed without dates as still in office, though Wikidata also records this term ending on ${preciseDate(x.end, x.endPrecision)} and a successor after it`;
    }
    const first = d[otherOffice(office)].find((x) => x.key === t.key && x.preferred && x.qid !== t.qid && !isEnded(x, today) && sameTitle(d, x, t));
    if (first) return `Listed without dates as still in office, though Wikidata ranks ${first.name} first for the same office`;
  }
  if (t.recordEnd && t.recordEnd <= today && !isEnded(t, today))
    return `Listed as still in office on the country’s record${t.start ? ` (since ${preciseDate(t.start, t.startPrecision)})` : ''}, though the holder’s own record says the office ended on ${preciseDate(t.recordEnd)}`;
  return undefined;
}

/** Terms in office today: not ended, begun (a successor listed ahead of the inauguration waits until
 *  then) and not a leftover (staleReason). */
export function openTerms(d: Pick<LeaderData, 'hos' | 'hog' | 'offices' | 'titled'>, office: Office, today = todayIso()) {
  return d[office].filter((t) => !isEnded(t, today) && !(t.start && t.start > today) && !staleReason(d, t, office, today));
}

/** The holder of each country's office, and any other open statements ("verify"). Wikidata marks
 *  the current holder with preferred rank: that statement wins unless a normal one began later (the
 *  rank was left on the predecessor). Without one, the latest start wins. */
export function pickHolders<T extends Pick<Term, 'key' | 'qid' | 'start' | 'preferred'>>(terms: T[]) {
  const by = new Map<string, T[]>();
  for (const t of terms) (by.get(t.key) || by.set(t.key, []).get(t.key)!).push(t);
  const out = new Map<string, { best: T; others: T[] }>();
  for (const [k, all] of by) {
    const sorted = [...all].sort((a, b) => (b.start || '').localeCompare(a.start || '') || Number(b.preferred) - Number(a.preferred));
    const pref = sorted.find((t) => t.preferred);
    const best = pref && !(sorted[0].start && pref.start && sorted[0].start > pref.start) ? pref : sorted[0];
    const seen = new Set([best.qid]);
    out.set(k, { best, others: sorted.filter((t) => !seen.has(t.qid) && !!seen.add(t.qid)) });
  }
  return out;
}

/** Spans that are of both offices at once: the other office went by the same name at the time, and
 *  nobody else held it meanwhile (US presidents, recorded on Wikidata as heads of government only;
 *  not Turkey's presidents before 2018, when its heads of government were prime ministers, nor
 *  Iran's presidents beside the Supreme Leader). The other office's name at the time is that of its
 *  nearest term with a title of its own, else (none recorded) the name the country uses today. */
export interface Span { office: Office | 'both'; who: string; from?: string; to?: string; role: string }
const GENERIC = new Set(['head of state', 'head of government']);
export function heldBoth(r: Span, all: Span[], todayName: string | undefined, today = todayIso()) {
  if (r.office === 'both') return true;
  const o = otherOffice(r.office);
  const end = (x: Span) => x.to || today;
  const gap = (x: Span) => (x.from! > end(r) ? daysBetween(end(r), x.from) ?? Infinity : r.from! > end(x) ? daysBetween(end(x), r.from) ?? Infinity : 0);
  const named = r.from ? all.filter((x) => x !== r && (x.office === o || x.office === 'both') && !!x.from && !GENERIC.has(x.role.toLowerCase())) : [];
  const nearest = named.sort((a, b) => gap(a) - gap(b))[0];
  if ((nearest ? nearest.role : todayName)?.toLowerCase() !== r.role.toLowerCase()) return false;
  const meet = (x: Span) => !r.from || !x.from || (x.from < end(r) && r.from < end(x));
  return !all.some((x) => x !== r && (x.office === o || x.office === 'both') && x.who !== r.who && meet(x));
}

// ───────────────────────── History: ended terms as dated links ─────────────────────────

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
    // No nationality is inferred: holding an office is not citizenship (Andorra's French co-prince).
    if (!getEntity(id)) upsertEntity({
      id, type: 'person', name: t.name, depth: 'baseline',
      summary: t.desc ? `${cap(t.desc)}.` : `Former ${lcRole(titleOf(d, t, t.key, office))} (${place?.name}), from Wikidata.`,
      facts: [{ label: 'Wikidata', value: `https://www.wikidata.org/wiki/${qid}`, sourceId: 'wikidata', quality: 'community', retrievedAt }],
      attrs: { wikidata: qid, origin: 'wikidata' }, sources: ['wikidata'],
    } as Entity);
    idFor.set(qid, id);
  }
  // Terms of both offices at once (heldBoth): flagged on the link, so the government section says so too.
  const spans = new Map<Term, Span>();
  for (const office of OFFICES) for (const t of d[office]) if (t.start && (t.end || !isEnded(t, today))) spans.set(t, { office, who: t.qid, from: t.start, to: t.end, role: titleOf(d, t, t.key, office) });
  const byCountry = new Map<string, Span[]>(); for (const [t, s] of spans) (byCountry.get(t.key) || byCountry.set(t.key, []).get(t.key)!).push(s);
  const rels: NewRel[] = []; let covered = 0;
  for (const { t, office } of ended) {
    const placeId = `country:${t.key}`; const pid = idFor.get(t.qid); if (!pid) continue;
    const type = OFFICE_REL[office];
    // A hand-checked record that has this person in office now covers Wikidata's earlier terms of
    // the same spell (Wikidata often starts a new statement at each re-election): not repeated.
    if (relsOfType(placeId, type, 'in').some((x) => !x.origin && x.from === pid && !x.validTo && (!x.validFrom || !t.start || x.validFrom.slice(0, 10) <= t.start))) { covered++; continue; }
    const s = spans.get(t); const both = !!s && heldBoth(s, byCountry.get(t.key) || [], d.offices[t.key]?.[otherOffice(office)], today);
    const td = termData(t, today);
    rels.push({ from: pid, to: placeId, type, role: titleOf(d, t, t.key, office), validFrom: t.start, validTo: t.end, sourceId: 'wikidata', retrievedAt, ...(both ? { data: { ...(td.data || {}), both: true } } : td) });
  }
  return { rels, people: toCreate.size, ended: ended.length, covered };
}

// ───────────────────────── Departures ─────────────────────────
/** Who held each office at the last load: every open statement, the one shown first. */
export interface OpenHolder { qid: string; name: string; start?: string; best: boolean; acting?: string; title?: string }
export type HolderState = Record<string, OpenHolder[]>;
type HolderLike = { qid: string; name: string; start?: string; acting?: string; title?: string };
export type CurrentMap = Map<string, { best: HolderLike; others: HolderLike[] }>;

export function holderState(cur: Record<Office, CurrentMap>): HolderState {
  const s: HolderState = {};
  for (const office of OFFICES) for (const [key, h] of cur[office]) {
    s[`${key}|${office}`] = [h.best, ...h.others].map((x, i) => ({ qid: x.qid, name: x.name, ...(x.start ? { start: x.start } : {}), best: i === 0, ...(x.acting ? { acting: x.acting } : {}), ...(x.title ? { title: x.title } : {}) }));
  }
  return s;
}

export interface Departure {
  /** Stable for one term: the same departure never becomes two changes. */ key: string;
  iso: string; office: Office; holder: OpenHolder; how: 'ended' | 'replaced';
  end?: string; endPrecision?: DatePrecision; endUnknown?: boolean; endCause?: string; successor?: OpenHolder; title?: string;
}
/** Holders who were in office at the last load and are not now. Only news counts: a term that gained
 *  an end date within the last `recentDays` (a clean-up that dates an old term announces nothing, even
 *  for the holder shown until then: Zambia's head of government was listed without dates five years
 *  after the term ended), or one Wikidata says ended without a date, for the holder shown. A statement
 *  that disappeared is a departure when the holder was the one shown and someone else took office
 *  within `recentDays` (or on a date Wikidata does not give). */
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
      const recent = (d?: string) => (daysBetween(d, today) ?? Infinity) <= recentDays;
      const title = term?.title || p.title;
      if (term) {
        if (term.end ? !recent(term.end) : !p.best) continue;
        out.push({ key, iso, office, holder: p, how: 'ended', ...(term.end ? { end: term.end, endPrecision: term.endPrecision } : { endUnknown: true }), ...(term.endCause ? { endCause: term.endCause } : {}), ...(succ ? { successor: succ } : {}), ...(title ? { title } : {}) });
      } else if (p.best && succ && (!succ.start || recent(succ.start))) out.push({ key, iso, office, holder: p, how: 'replaced', successor: succ, ...(title ? { title } : {}) });
    }
  }
  // A president recorded as head of state and of government who leaves both at once is one
  // departure, not two alerts with the same words.
  return out.filter((x) => !(x.office === 'hog' && out.some((y) => y.office === 'hos' && y.iso === x.iso && y.holder.qid === x.holder.qid)));
}

const STATE_KEY = 'leaders:open-holders';
const personId = (qid: string) => { for (const e of entities.values()) if (e.attrs?.wikidata === qid && e.type === 'person') return e.id; return undefined; };
const fmtDay = (d?: string, p?: DatePrecision) => preciseDate(d, p);

export function departureChange(dep: Departure, d: Pick<LeaderData, 'offices' | 'titled'>): Change {
  const placeId = `country:${dep.iso}`; const place = getEntity(placeId);
  const role = lcRole(dep.title || titleOf(d, undefined, dep.iso, dep.office));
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

/** A departed holder's profile no longer says they hold the office (only the fact about that office). */
function retireFacts(dep: Departure, d: Pick<LeaderData, 'offices' | 'titled'>) {
  const pid = personId(dep.holder.qid); const e = pid ? getEntity(pid) : undefined; if (!e?.facts) return;
  if (relsOfType(e.id, OFFICE_REL[dep.office], 'out').some((r) => r.to === `country:${dep.iso}` && !r.validTo)) return;
  const names = new Set([dep.title, titleOf(d, undefined, dep.iso, dep.office), d.offices[dep.iso]?.[dep.office]].filter((x): x is string => !!x));
  const role = (f: { sourceId: string; label: string; value: unknown }) => f.sourceId === 'wikidata' && f.label === 'Current role' && names.has(String(f.value));
  if (!e.facts.some(role)) return;
  e.facts = e.facts.filter((f) => !(f.sourceId === 'wikidata' && f.label === 'In office since'))
    .map((f) => (role(f) ? { ...f, label: 'Last office', note: dep.end ? `Until ${dep.end}` : 'Ended; end date not recorded on Wikidata' } : f));
}

// ───────────────────────── A second source: Wikipedia's list of current leaders ─────────────────────────
// Wikidata can keep a holder by mistake (Sudan's item kept Abdalla Hamdok as prime minister for years
// after he resigned). Each load is checked against Wikipedia's "List of current heads of state and
// government" (CC BY-SA), edited separately: a holder the list does not name for the country is shown
// "to verify" with the names the list gives, and a country Wikidata lists nobody for gets a note
// naming the list's holder. Neither source overrides the other; the disagreement is recorded.
export const HEADS_PAGE = 'List of current heads of state and government';
export const HEADS_URL = 'https://en.wikipedia.org/wiki/List_of_current_heads_of_state_and_government';
export interface ListedHead { name: string; link: string; role?: string; interim?: boolean; }
/** Remove footnotes and references: they name other people ({{efn}} and <ref> may nest templates). */
function stripNotes(t: string) {
  let out = t.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  for (let i = out.search(/\{\{\s*(?:efn|refn|NoteTag|sfn)\b/i); i >= 0; i = out.search(/\{\{\s*(?:efn|refn|NoteTag|sfn)\b/i)) {
    let depth = 0, j = i;
    for (; j < out.length; j++) { if (out.startsWith('{{', j)) { depth++; j++; } else if (out.startsWith('}}', j)) { depth--; j++; if (!depth) break; } }
    out = out.slice(0, i) + out.slice(j + 1);
  }
  return out;
}
const linkText = (target: string, label?: string) => (label || target).replace(/\s*\([^)]*\)\s*$/, '').trim();
/** Every person the list names per country (ISO alpha-3): "Prime Minister – [[Name]]" and
 *  "[[Name]] (President)", with the role as written; names in small type (acting, interim) say so. */
export function parseHeadsList(text: string): Record<string, ListedHead[]> {
  const out: Record<string, ListedHead[]> = {};
  const body = stripNotes(text);
  const lines = body.split('\n');
  let iso: string | undefined;
  for (const line of lines) {
    if (/^\|\}/.test(line)) { iso = undefined; continue; }
    const head = /^!.*scope="row".*?\{\{flag(?:country|u)?\|([^}|]+)/i.exec(line);
    if (head) { const id = countryIdByName(head[1].trim()); iso = id?.startsWith('country:') ? id.slice(8) : undefined; if (iso) out[iso] ||= []; continue; }
    if (!iso || !line.startsWith('|') || /^\|-/.test(line)) continue;
    const list = out[iso];
    const small = /\{\{small(?:div)?\|/i.test(line);
    const add = (h: ListedHead) => { if (h.link && !/^(?:File|Image|Category):/i.test(h.link) && !list.some((x) => x.link === h.link)) list.push(h); };
    for (const m of line.matchAll(/(?:\[\[(?:[^\]|]*\|)?([^\]]+)\]\]|([A-Z][\w .'’-]{1,40}?))\s*[–—]\s*'*\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g))
      add({ role: (m[1] || m[2] || '').trim() || undefined, link: m[3].trim(), name: linkText(m[3], m[4]), ...(small ? { interim: true } : {}) });
    for (const m of line.matchAll(/\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]\s*\(([^)]{2,40})\)/g))
      add({ role: m[3].trim(), link: m[1].trim(), name: linkText(m[1], m[2]), ...(small ? { interim: true } : {}) });
  }
  return out;
}
const HOG_ROLE = /prime minister|premier|chancellor|head of government|president of the government|chief executive|taoiseach|first minister|chief minister|council of ministers/i;
const HOS_ROLE = /president|king|queen|monarch|emir|sultan|emperor|grand duke|prince|pope|supreme leader|chair|captain|governor-general|council/i;
/** Does a role as the list writes it ("Prime Minister", "King") belong to this office? */
export const roleFits = (office: Office, role?: string) => !!role && (office === 'hog' ? HOG_ROLE.test(role) : HOS_ROLE.test(role) && !HOG_ROLE.test(role));
export interface CrossCheck { iso: string; office: Office; holder?: { qid: string; name: string }; listed: ListedHead[]; }
/** A name without a disambiguation or an "of <country>" ending, in comparable form. */
const bare = (n: string) => normName(n.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+of\s+(the\s+)?[A-Z][\w .'’-]*$/, ''));
/** The same person by name: equal names, or one name's words all in the other (two words at least:
 *  "Ibrahim Iskandar" and "Ibrahim Iskandar of Johor"). */
export function sameName(a: string, b: string) {
  const x = bare(a), y = bare(b); if (!x || !y) return false;
  if (x === y) return true;
  const wx = x.split(' '), wy = y.split(' '); const [s, l] = wx.length <= wy.length ? [wx, new Set(wy)] : [wy, new Set(wx)];
  return s.length >= 2 && s.every((w) => l.has(w));
}
/** Holders the list does not name for their country, and offices Wikidata lists nobody for while the
 *  list names someone in a role of that office. A holder is flagged when the list names someone else
 *  in a role of that office, or names nobody in such a role while the holder's own record does not
 *  list the office either (a president heading the government in the list, a prime minister on
 *  Wikidata, is a difference of convention, not an error). `names(qid)` gives every name a holder goes
 *  by; `canJudge(qid)` is false when those names could not all be read. Countries the list does not
 *  cover, or Wikidata has no statements for, are not judged. */
export function crossCheckHolders(cur: Record<Office, CurrentMap>, list: Record<string, ListedHead[]>, names: (qid: string, name: string) => string[], covered?: Record<Office, Set<string>>, o: { titled?: boolean; canJudge?: (qid: string) => boolean } = {}): CrossCheck[] {
  const out: CrossCheck[] = [];
  for (const [iso, listed] of Object.entries(list)) {
    if (!listed.length) continue;
    for (const office of OFFICES) {
      const h = cur[office].get(iso)?.best;
      const fit = listed.filter((x) => roleFits(office, x.role));
      if (h) {
        if (o.canJudge && !o.canJudge(h.qid)) continue;
        const mine = names(h.qid, h.name);
        if (listed.some((x) => mine.some((n) => sameName(n, x.link) || sameName(n, x.name)))) continue;
        if (fit.length || (o.titled && !h.title)) out.push({ iso, office, holder: { qid: h.qid, name: h.name }, listed: fit.length ? fit : listed });
      } else if (!covered || covered[office].has(iso)) { // a country Wikidata has statements for (else nothing to compare)
        if (fit.length) out.push({ iso, office, listed: fit });
      }
    }
  }
  return out;
}
const listedText = (l: ListedHead[]) => l.slice(0, 3).map((x) => `${x.name}${x.role ? ` (${x.role}${x.interim ? ', acting or interim' : ''})` : ''}`).join(', ');
/** One sentence for a disagreement, for the country's notes and the change feed. */
export function crossCheckText(c: CrossCheck, d: Pick<LeaderData, 'offices' | 'titled'>, place: string, at: string) {
  const office = c.office === 'hog' ? 'head of government' : 'head of state';
  const when = `read ${at.slice(0, 16).replace('T', ' ')} UTC`;
  return c.holder
    ? `Wikidata lists ${c.holder.name} as ${office} of ${place}; Wikipedia’s List of current heads of state and government (${when}) names ${listedText(c.listed)} instead. Shown as “to verify” until the sources agree.`
    : `Wikidata lists no current ${office} for ${place}; Wikipedia’s List of current heads of state and government (${when}) names ${listedText(c.listed)}. Verify with an official source.`;
}

// ───────────────────────── The load's snapshot (for the pages) ─────────────────────────
interface Snapshot extends LeaderData { fetchedAt: string; stale: boolean; loadedAt: string; open: HolderState; }
let snap: Snapshot | null = null;
export const leadersSnapshot = () => snap;

/** After the leaders' links are in the web: departures since the last load become changes, and
 *  the pages get this load's terms. A load that lists far fewer holders than the last (a partial
 *  answer) records no departures and keeps the last state. */
/** `meta.mark`: how the loader marks a change found late (after the terminal was off, or a source was not
 *  read for longer than an interval: see lateFound in server/augment.ts). `meta.degraded`: a reading that
 *  could not tell who is in office as a full one would (Wikipedia's list or each term's office name not
 *  read, or Wikidata's copy older than due): holders missing for that reason alone are not departures, so
 *  it records none and keeps the last full reading's state for the next one to compare with. */
export function recordDepartures(cur: Record<Office, CurrentMap>, d: LeaderData, meta: { fetchedAt: string; stale: boolean; degraded?: boolean; mark?: (c: Change) => Change }, today = todayIso()) {
  const next = holderState(cur);
  snap = { hos: d.hos, hog: d.hog, offices: d.offices, titled: d.titled, fetchedAt: meta.fetchedAt, stale: meta.stale, loadedAt: new Date().toISOString(), open: next };
  if (meta.degraded) return { departures: 0, recorded: 0, degraded: true };
  const prev = kvGet<HolderState | null>(STATE_KEY, null);
  const count = (s: HolderState) => Object.values(s).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  if (prev && count(next) < 0.8 * count(prev)) {
    console.warn(`[leaders] ${count(next)} current holders against ${count(prev)} at the last load: departures not recorded this time`);
    return { departures: 0, recorded: 0, suspect: true };
  }
  const deps = prev ? findDepartures(prev, next, d, today) : [];
  for (const dep of deps) retireFacts(dep, d);
  const mark = meta.mark ?? ((c: Change) => c);
  const r = emitNew('leader-exits', deps.map((dep) => mark(departureChange(dep, d))), undefined, { minBaseline: 0 }); // no departure is a real first state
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
  /** The country's name for the office where the holder's own title is not known (Haiti's
   *  transitional council): it says which vote decides the office. */ officeName?: string;
  /** Wikipedia's list of current leaders does not name this holder: the names it gives, and when it was read. */
  verify?: { names: string[]; checkedAt: string; sourceId: string };
}

const byCountry = (terms: Term[]) => { const m = new Map<string, Term[]>(); for (const t of terms) (m.get(t.key) || m.set(t.key, []).get(t.key)!).push(t); return m; };
function currentRows(today: string, terms: Pick<LeaderData, 'hos' | 'hog' | 'offices'>, only?: Entity) {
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
        const generic = !r.role || r.role === OFFICE_LABEL[office]; const officeName = generic ? terms.offices[c.iso3]?.[office] : undefined;
        per[office].push({
          country: { id: c.id, name: c.name, flag: c.flag, iso3: c.iso3, independent: !!c.attrs?.independent }, office, role: r.role || OFFICE_LABEL[office],
          person: { id: p.id, name: p.name }, since: r.validFrom?.slice(0, 10), sincePrecision: r.data?.startPrecision || 'day', spellStart: sp.start, spellPrecision: sp.precision,
          days: days != null && days >= 0 ? days : null, approx: sp.precision !== 'day', ...(data.acting ? { acting: data.acting } : {}), sourceId: r.sourceId || 'curated', live: !!r.origin,
          ...(data.termEnds ? { termEnds: data.termEnds, termEndsPrecision: data.termEndsPrecision || 'day' } : {}), ...(links.length > 1 ? { several: links.length } : {}), ...(officeName ? { officeName } : {}),
          ...(r.data?.verify ? { verify: r.data.verify } : {}),
        });
      }
    }
    // The same person as head of state and of government (a presidential system): one row. So is a
    // holder whose office is also the other one's when nobody else holds that (heldBoth: Zambia's
    // president, whose head-of-government statement is a leftover).
    const iso = c.iso3;
    const nameNow = (o: Office) => { const named = terms[o].filter((t) => t.key === iso && t.start && t.title).sort((a, b) => b.start!.localeCompare(a.start!))[0]; return (named?.title || terms.offices[iso]?.[o])?.toLowerCase(); };
    const alone = (r: HolderRow) => { const o = otherOffice(r.office as Office); return !per[o].length && nameNow(o) === r.role.toLowerCase(); };
    for (const h of per.hos) {
      const i = per.hog.findIndex((g) => g.person.id === h.person.id);
      if (i >= 0) { const g = per.hog.splice(i, 1)[0]; rows.push({ ...h, office: 'both', role: h.role.toLowerCase() === g.role.toLowerCase() ? h.role : `${h.role} · ${g.role}`, termEnds: h.termEnds || g.termEnds, ...(h.verify || g.verify ? { verify: h.verify || g.verify } : {}) }); } else rows.push(alone(h) ? { ...h, office: 'both' } : h);
    }
    rows.push(...per.hog.map((g) => (alone(g) ? { ...g, office: 'both' as const } : g)));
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
    const kind = electionFor(r.office === 'both' ? 'hog' : r.office, r.officeName || r.role, r.office === 'both');
    if (!kind) continue;
    const e = (elections.get(r.country.id) || []).find((x) => electionDecides(String(x.attrs?.office || ''), x.name)[kind]);
    if (e) out.push({ ...r, basis: 'election', date: String(e.attrs!.date).slice(0, 10), datePrecision: 'day', election: { id: e.id, name: e.name, office: e.attrs?.office, decides: kind } });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.country.name.localeCompare(b.country.name));
}

type LoaderStatus = { ok: boolean; detail: string; at: string } | undefined;
const SOURCES = ['wikidata', 'wikipedia-heads', 'wikipedia-elections'];
const LOADING = 'Leaders are still loading from Wikidata. The list fills in a minute or two after the terminal starts.';

export function worldView(status: LoaderStatus, today = todayIso()) {
  if (!snap && (!status || status.ok)) return { error: LOADING };
  const holders = currentRows(today, snap || { hos: [], hog: [], offices: {} });
  return {
    ready: true, fetchedAt: snap?.fetchedAt, stale: !!snap?.stale, loadedAt: snap?.loadedAt, unavailable: status && !status.ok ? status.detail : undefined, verifiedAsOf: AS_OF_TEXT,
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
  // One row for a term held as head of state and of government at once: the same person in both
  // offices on the same dates, or a term whose title is also the other office's while nobody else held
  // that office (heldBoth: US presidents, on Wikidata as heads of government only; not Turkey's prime
  // ministers, whose office is now the president's, nor Iran's presidents beside the Supreme Leader).
  const near = (a?: string, b?: string) => a === b || (daysBetween(a, b) ?? 99) ** 2 <= 1;
  const merged: TermRow[] = [];
  for (const r of rows) {
    const twin = merged.find((m) => m.office !== r.office && m.office !== 'both' && m.person.id === r.person.id && m.current === r.current && near(m.from, r.from) && near(m.to, r.to));
    if (twin) { twin.office = 'both'; if (twin.role.toLowerCase() !== r.role.toLowerCase()) twin.role = `${twin.role} · ${r.role}`; } else merged.push(r);
  }
  const d: LeaderData = snap || { hos: [], hog: [], offices: {} };
  const spans: Span[] = merged.map((r) => ({ office: r.office, who: r.person.id, from: r.from, to: r.to, role: r.role }));
  merged.forEach((r, i) => { if (r.office !== 'both' && heldBoth(spans[i], spans, d.offices[iso3]?.[otherOffice(r.office)], today)) r.office = 'both'; });
  merged.sort((a, b) => Number(b.current) - Number(a.current) || (b.from || '').localeCompare(a.from || ''));
  // What Wikidata lists that is not a dated link: terms still open after a later holder took office,
  // leftovers without dates (staleReason), terms that ended on a date it does not record, and
  // successors listed ahead of taking office.
  const gaps: { office: Office; name: string; from?: string; fromPrecision?: DatePrecision; problem: string }[] = [];
  for (const office of OFFICES) {
    for (const h of snap?.open[`${iso3}|${office}`] || []) if (!h.best) gaps.push({ office, name: h.name, from: h.start, problem: h.start ? 'Listed as still in office, though a later holder is shown — the end date is probably missing on Wikidata' : 'Listed without start or end dates' });
    for (const t of d[office].filter((x) => x.key === iso3)) {
      if (t.endUnknown) { gaps.push({ office, name: t.name, from: t.start, fromPrecision: t.startPrecision, problem: 'Ended; the end date is not recorded on Wikidata' }); continue; }
      if (isEnded(t, today)) continue;
      if (t.start && t.start > today) { gaps.push({ office, name: t.name, from: t.start, fromPrecision: t.startPrecision, problem: `Listed as taking office on ${preciseDate(t.start, t.startPrecision)}; not counted as in office before then` }); continue; }
      const why = staleReason(d, t, office, today); if (why) gaps.push({ office, name: t.name, problem: why });
    }
  }
  const dated = merged.filter((r) => r.from).map((r) => r.from!).sort();
  const holders = currentRows(today, d, c);
  return {
    country: { ...stub(c.id)!, iso3, independent: !!c.attrs?.independent }, govUrl: `/entity/${encodeURIComponent(c.id)}#government`,
    fetchedAt: snap?.fetchedAt, stale: !!snap?.stale, unavailable: status && !status.ok ? status.detail : undefined, verifiedAsOf: AS_OF_TEXT,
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
