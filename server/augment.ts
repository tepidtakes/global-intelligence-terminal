// Live additions to the entity graph, loaded after boot and kept current by the scheduler:
//   • every current member of the US Congress (unitedstates/congress-legislators, public domain), with
//     arrivals and departures recorded as changes and the seats each party holds as a live fact;
//   • heads of state and government of every country and US governors (Wikidata, CC0), checked hourly
//     by a light query ('leaders-watch') that reloads them as soon as a holder changes, and compared
//     with Wikipedia's List of current heads of state and government;
//   • ongoing armed conflicts (Wikipedia list, CC BY-SA): a conflict no longer listed is recorded as such
//     and kept across restarts;
//   • national elections from last year's, this year's and next year's Wikipedia calendars (a year whose
//     page does not exist yet comes from the List of next general elections); a newly listed or moved
//     election is recorded as a change.
// Curated records (verified in the month curated.ts calls AS_OF) are compared with the live ones: when
// Wikidata records a successor who took office after that month, the curated term is closed and the
// person's profile is flagged; any other disagreement is shown as a note, not resolved silently.
import { cached, fetchJson, fetchConditional, invalidate, requireRows, heldCopy, oneLine, type CacheOpts } from './cache.js';
import { entities, getEntity, upsertEntity, setLiveRels, findPerson, relsOfType, normName, countryIdByName } from './graph.js';
import { AS_OF_TEXT, VERIFIED_THROUGH } from './data/curated.js';
import { conflicts, electionCalendar, nextElections, wikitext, warInfos, INTENSITY, NEXT_URL, calendarUrl, type ElectionRow, type ConflictRow, type Intensity, type Participant, type WarInfo } from './worldEvents.js';
import type { Entity, Fact, Relationship } from '../shared/types.js';
import { USER_AGENT } from './config.js';
import { loadMayors } from './localPolitics.js';
import { loadLocalElections, refreshElectionDetails } from './elections.js';
import { emitNew, recordChange, lateChange, registerChangeKind, type Change } from './changes.js';
import { registerJob, jobStatus, runJobSoon, lateSinceOf, type JobContext } from './schedule.js';
import { currentRun } from './runScope.js';
import { allRels, listByType } from './graph.js';
import { kvGet, kvSet } from './changes.js';
import crypto from 'node:crypto';
import { termsQuery, titlesQuery, descQuery, officesQuery, parseOffices, parseTerms, applyTitles, applyDescriptions, isEnded, termData, historyLinks, recordDepartures, openTerms, pickHolders, titleOf,
  parseHeadsList, crossCheckHolders, crossCheckText, sameName, staleReason, roleFits, HEADS_PAGE, HEADS_URL, type Term, type ListedHead } from './leaders.js';

registerChangeKind('congress', 'Members of Congress arriving or leaving', '🏛');

type NewRel = Omit<Relationship, 'id' | 'origin'>;
/** Each background loader's last run. `fetchedAt` is when its source data was downloaded; `stale`
 *  means the source failed and the previous copy was used (so "ok" never hides an outage); `waiting`
 *  marks a connector whose last run waited for another job (ok is then false: it loaded nothing). */
export const liveStatus: Record<string, { ok: boolean; at: string; detail: string; fetchedAt?: string; stale?: boolean; sourceId?: string; waiting?: boolean }> = {};
type LoadResult = { detail: string; fetchedAt: string; stale: boolean };
/** A step of the chain: `ctx` is the live-data job's (its age limit); absent when called on its own. */
type Step = (ctx?: JobContext) => Promise<LoadResult>;
const listeners: ((r: { ok: number; failed: number }) => void)[] = [];
/** Run after every background refresh (e.g. re-tag news against new leaders), with how many of its
 *  loaders succeeded and failed. */
export const onLiveRefresh = (fn: (r: { ok: number; failed: number }) => void) => { listeners.push(fn); };
let retrieved = ''; // fetch time of the batch being loaded, stamped on its facts
const today = () => new Date().toISOString().slice(0, 10);
const addDaysIso = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const fct = (label: string, value: string | number, sourceId: string, quality: Fact['quality'], o: Partial<Fact> = {}): Fact => ({ label, value, sourceId, quality, ...(retrieved ? { retrievedAt: retrieved } : {}), ...o });
const lcRole = (r: string) => (/^(Head|Governor)/.test(r) ? r.charAt(0).toLowerCase() + r.slice(1) : r.replace(/^prime minister/, 'Prime Minister').replace(/^president/, 'President'));
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fmtDay = (d?: string) => d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
const fmtAt = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
/** How a step reads its source: at most the job's age limit, waiting for a fresh copy (no grace). */
const readOpts = (ctx?: JobContext): CacheOpts => (ctx ? { maxAgeSec: ctx.maxAgeSec, grace: 0 } : {});
/** A change found on a run that is behind says so, and matters one point less: after the terminal was
 *  off or asleep (the scheduler's catch-up run), or after its sources could not all be read for longer
 *  than the job's interval while the terminal was running (`what`: those sources, in words). A run a
 *  few seconds after its due time is on time (lateSinceOf: never "any gap"); with no interval known (a
 *  call outside a run), only a catch-up run is late. */
export function lateFound(ctx: JobContext | undefined, c: Change, what = 'its sources'): Change {
  if (!ctx?.lastSuccessAt) return c;
  if (ctx.reason === 'catch-up') return lateChange(c, ctx.lastSuccessAt);
  const every = ctx.everyMs ?? currentRun()?.everyMs;
  const since = every !== undefined ? lateSinceOf(ctx, every) : undefined;
  if (since === undefined) return c;
  const importance = Math.max(1, c.importance - 1);
  const note = `Found late: the terminal had not read ${what} in full since ${fmtAt(new Date(since).toISOString())}.${importance < c.importance ? ` Importance lowered to ${importance}: found late.` : ''}`;
  return { ...c, detail: c.detail ? `${c.detail.replace(/\.?\s*$/, '.')} ${note}` : note, importance };
}
const late = (ctx: JobContext | undefined, c: Change) => lateFound(ctx, c, 'all of its sources (Congress, Wikidata, Wikipedia)');

// ───────────────────────── US Congress ─────────────────────────
const TERRITORIES = new Set(['DC', 'PR', 'GU', 'VI', 'AS', 'MP']);
const CONGRESS_URL = 'https://unitedstates.github.io/congress-legislators/legislators-current.json';
/** One seat as the current-members list gives it. */
export interface Seat { bioguide: string; name: string; chamber: 'sen' | 'rep'; state: string; district?: number; party: string; since: string; role: string; url?: string; }
const seatKey = (m: Pick<Seat, 'bioguide' | 'chamber' | 'state' | 'district'>) => `member:${m.bioguide}:${m.chamber}:${m.state}:${m.chamber === 'sen' ? '-' : m.district ?? 0}`;
const SEATS_KV = 'congress:seats';
/** The congress-legislators file; read conditionally (ETag / Last-Modified), so an unchanged file is
 *  not downloaded again. An answer with fewer than 400 members is not taken as the list. */
export async function congressData(opts: CacheOpts = {}) {
  return cached('congress:current', 24 * 3600, async (v) => {
    const got = await fetchConditional(CONGRESS_URL, v, { Accept: 'application/json' }, 60000);
    if (typeof got !== 'string') return got;
    return requireRows(JSON.parse(got) as any[], 400, 'Current members of Congress');
  }, { ...opts, conditional: true });
}
/** Seats per party in each chamber (the terminal's own count from the current-members list). */
export function partyBalance(seats: Seat[]) {
  const by = { sen: {} as Record<string, number>, rep: {} as Record<string, number> };
  let delegates = 0;
  for (const s of seats) { if (s.chamber === 'rep' && TERRITORIES.has(s.state)) { delegates++; continue; } by[s.chamber][s.party] = (by[s.chamber][s.party] || 0) + 1; }
  const text = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${n} ${p === 'Independent' ? 'independent' : p}`).join(', ');
  const house = Object.values(by.rep).reduce((a, b) => a + b, 0);
  return { house: by.rep, senate: by.sen, delegates, text: `House of Representatives: ${text(by.rep)} (${house} of 435 voting seats filled${delegates ? `; ${delegates} non-voting delegates not counted` : ''}); Senate: ${text(by.sen)}` };
}

export async function loadCongress(ctx?: JobContext): Promise<LoadResult> {
  const r = await congressData(readOpts(ctx));
  retrieved = r.fetchedAt;
  const rels: NewRel[] = []; let n = 0; const seats: Seat[] = []; const personOf = new Map<string, string>();
  for (const p of r.data as any[]) {
    const term = p.terms?.at(-1); if (!term) continue;
    const stateId = `state:US-${term.state}`; const st = getEntity(stateId); if (!st) continue;
    let since = term.start;
    for (let i = p.terms.length - 2; i >= 0 && p.terms[i].type === term.type && p.terms[i].state === term.state; i--) since = p.terms[i].start;
    const role = term.type === 'sen' ? `U.S. Senator from ${st.name}`
      : term.state === 'PR' ? 'Resident Commissioner of Puerto Rico'
      : TERRITORIES.has(term.state) ? `Delegate to the U.S. House from ${st.name}`
      : term.district === 0 ? `U.S. Representative for ${st.name} (at-large)` : `U.S. Representative, ${term.state}-${term.district}`;
    const official = p.name.official_full || `${p.name.first} ${p.name.last}`;
    seats.push({ bioguide: String(p.id.bioguide), name: official, chamber: term.type === 'sen' ? 'sen' : 'rep', state: term.state, district: term.type === 'sen' ? undefined : term.district, party: term.party, since, role, url: term.url });
    const names = [official, `${p.name.first} ${p.name.last}`, p.name.nickname ? `${p.name.nickname} ${p.name.last}` : ''].filter(Boolean);
    const found = findPerson(names);
    const curated = found && getEntity(found)?.depth === 'curated' ? found : undefined;
    const id = curated || `person:us-${String(p.id.bioguide).toLowerCase()}`;
    personOf.set(String(p.id.bioguide), id);
    const party = term.party as string;
    if (!curated) {
      upsertEntity({
        id, type: 'person', name: official, depth: 'baseline', aliases: [...new Set(names)].filter((x) => x !== official),
        summary: `${role} (${party}) since ${fmtDay(since).replace(/^\d+ /, '')}.`,
        facts: [fct('Current role', role, 'congress-legislators', 'official'), fct('Party', party, 'congress-legislators', 'official'), fct('In this office since', since, 'congress-legislators', 'official'),
          ...(p.bio?.birthday ? [fct('Born', p.bio.birthday, 'congress-legislators', 'official')] : []), ...(term.url ? [fct('Official website', term.url, 'congress-legislators', 'official')] : [])],
        attrs: { nationality: 'United States', born: p.bio?.birthday, bioguide: p.id.bioguide, website: term.url, chamber: term.type === 'sen' ? 'Senate' : 'House', district: term.district, origin: 'congress-legislators' },
        sources: ['congress-legislators'],
      } as Entity);
      if (party === 'Democrat') rels.push({ from: id, to: 'party:us-democratic', type: 'belongs_to_party', sourceId: 'congress-legislators' });
      if (party === 'Republican') rels.push({ from: id, to: 'party:us-republican', type: 'belongs_to_party', sourceId: 'congress-legislators' });
    } else if (relsOfType(id, 'holds_office', 'out').some((x) => !x.origin && x.to === stateId)) { n++; continue; }
    rels.push({ from: id, to: stateId, type: 'holds_office', role, validFrom: since, sourceId: 'congress-legislators', rank: term.type === 'sen' ? 1 : 2 + (term.district || 0) });
    n++;
  }
  setLiveRels('congress', rels);
  // Who holds the seats: a live fact on the United States, counted from the list.
  const bal = partyBalance(seats);
  const usa = getEntity('country:USA');
  if (usa) usa.facts = [...(usa.facts || []).filter((f) => f.label !== 'Party balance in Congress'),
    fct('Party balance in Congress', bal.text, 'congress-legislators', 'official', { note: `Seats counted by this terminal from the list of current members (retrieved ${fmtAt(r.fetchedAt)}); vacant seats are not in the list.` })];
  const changes = congressChanges(seats, personOf, ctx);
  return { detail: `${n} members of Congress (${bal.text})${changes.recorded ? `; ${changes.recorded} arrival${changes.recorded === 1 ? '' : 's'} or departure${changes.recorded === 1 ? '' : 's'} recorded` : ''}`, fetchedAt: r.fetchedAt, stale: r.stale };
}

/** More arrivals and departures than this in one load (a new Congress on 3 January, or a list
 *  correction) are announced by one summary change: each is still recorded, below the alerts' default
 *  threshold, so a watcher of the United States or of a state gets one alert rather than dozens. */
const CONGRESS_TURNOVER = 20;
/** Arrivals (a seat not seen before) and departures (a member listed at the last load and not now)
 *  as changes. The first load is a silent baseline; a list far shorter than the last records no
 *  departures. More than 20 at once also gets one summary change (see CONGRESS_TURNOVER). */
export function congressChanges(seats: Seat[], personOf: Map<string, string> = new Map(), ctx?: JobContext) {
  const place = (s: Seat) => [`state:US-${s.state}`, 'country:USA', ...(personOf.get(s.bioguide) ? [personOf.get(s.bioguide)!] : [])];
  const recent = addDaysIso(today(), -60);
  const party = (p: string) => (p === 'Independent' ? 'independent' : p);
  const prev = kvGet<Seat[] | null>(SEATS_KV, null);
  const usable = !prev || seats.length >= 0.8 * prev.length;
  const nowKeys = new Set(seats.map(seatKey)), prevKeys = new Set((prev || []).map(seatKey));
  // Since the last load (nothing on the first): how many come and go, before any is recorded.
  const come = prev ? seats.filter((s) => !prevKeys.has(seatKey(s))) : [];
  const gone = usable && prev ? prev.filter((s) => !nowKeys.has(seatKey(s))) : [];
  const mass = come.length + gone.length > CONGRESS_TURNOVER;
  const importance = (s: Seat) => (mass ? 3 : s.chamber === 'sen' ? 5 : 4);
  const inMass = mass ? ` One of ${come.length + gone.length} arrivals and departures in the same reading of the list, announced together in one summary.` : '';
  const arrivals = seats.map((s): Change => late(ctx, {
    key: seatKey(s), kind: 'congress', entityIds: place(s), title: `${s.name} (${party(s.party)}) took office as ${s.role}${s.since ? ` on ${fmtDay(s.since)}` : ''}`,
    detail: `From the congress-legislators list of current members (public domain), compiled from the Biographical Directory of the U.S. Congress.${inMass}`, url: s.url || `https://bioguide.congress.gov/search/bio/${s.bioguide}`,
    sourceId: 'congress-legislators', quality: 'official', importance: importance(s), at: s.since && s.since >= recent ? `${s.since}T00:00:00Z` : new Date().toISOString(),
  }));
  const a = emitNew('congress', arrivals, 5000);
  let d = { recorded: 0 };
  if (usable) {
    // Called on the first load too, with nobody gone: "no departure" is the baseline, so a member who
    // leaves before the second load is announced rather than taken as part of it.
    d = emitNew('congress-exits', gone.map((s): Change => late(ctx, {
      key: `left:${seatKey(s)}:${s.since}`, kind: 'congress', entityIds: place(s), title: `${s.name} (${party(s.party)}) is no longer ${s.role}`,
      detail: `No longer in the congress-legislators list of current members; the list does not say why (end of term, resignation or death).${inMass}`, url: `https://bioguide.congress.gov/search/bio/${s.bioguide}`,
      sourceId: 'congress-legislators', quality: 'official', importance: importance(s), at: new Date().toISOString(),
    })), 5000, { minBaseline: 0 });
    kvSet(SEATS_KV, seats.map(({ bioguide, name, chamber, state, district, party: p, since, role }) => ({ bioguide, name, chamber, state, district, party: p, since, role })));
  }
  const recorded = a.recorded + d.recorded;
  if (recorded > CONGRESS_TURNOVER) {
    const states = [...new Set([...come, ...gone].map((s) => `state:US-${s.state}`))].filter((id) => getEntity(id));
    const sen = [...come, ...gone].filter((s) => s.chamber === 'sen').length;
    recordChange({ key: `congress:turnover:${today()}`, kind: 'congress', entityIds: ['country:USA', ...states], title: `${recorded} members of Congress arrived or left at once`,
      detail: `${a.recorded} took their seats and ${d.recorded} left (${sen} of them in the Senate), per the congress-legislators list of current members: a new Congress, or a list correction. Each is also recorded on its own, under the state concerned.`, url: CONGRESS_URL,
      sourceId: 'congress-legislators', quality: 'official', importance: 6, at: new Date().toISOString() });
  }
  return { recorded, arrivals: a.recorded, departures: d.recorded, baseline: !!a.baseline };
}

// ───────────────────────── Wikidata: leaders and US governors ─────────────────────────
const qid = (uri: string) => uri.split('/').pop()!;
// Urgent: the live-data chain (conflicts, elections) waits for this loader, so its queries go ahead
// of the bulk Wikidata connectors (server/net.ts).
async function sparql(q: string): Promise<any[]> {
  const j = await fetchJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT }, 90000, { urgent: true });
  return j?.results?.bindings || [];
}
/** A statement still in force by the moment of asking: no end, or an end ahead ("unknown value" ends it). */
const NOT_ENDED = (st: string, end: string) => `OPTIONAL { ${st} pq:P582 ${end} } FILTER(!BOUND(${end}) || (isLiteral(${end}) && ${end} > NOW()))`;
interface Holder { key: string; qid: string; name: string; desc?: string; start?: string; end?: string; preferred: boolean; }
const holderRows = (rows: any[], keyVar: string): Holder[] => rows.map((r) => ({ key: r[keyVar].value, qid: qid(r.person.value), name: r.name.value, desc: r.desc?.value, start: r.start?.value?.slice(0, 10), end: r.end?.value?.slice(0, 10), preferred: /PreferredRank/.test(r.rank?.value || '') }));
const LEADERS_KEY = 'wd:leaders:v3';
/** When the terminal last read its leaders in full: Wikidata's copy and Wikipedia's list both fresh, each
 *  term's office name read (see `degraded` in loadLeaders). */
const FULL_READ_KV = 'leaders:full-read-at';

async function wikidataLeaders(opts: CacheOpts = {}) {
  // A copy read without each term's office name (that query failed) is asked for again at the job's next
  // try, not kept for the day: until it has them, no change in office is recorded (loadLeaders).
  const held = await heldCopy<{ titled?: boolean }>(LEADERS_KEY);
  const r = await readLeaders(held?.data && held.data.titled === false && opts.maxAgeSec !== undefined ? { ...opts, maxAgeSec: Math.min(opts.maxAgeSec, 240) } : opts);
  // A copy saved by an earlier version of the terminal lacks the holders' Wikipedia titles (and the
  // holders' own records of their offices, read with them): it is read again at once, so the current
  // rules apply from the first run after an upgrade. If that fails it stays in use, labelled stale.
  if (r.data && !('enwiki' in r.data)) { invalidate(LEADERS_KEY); return readLeaders(opts); }
  return r;
}
async function readLeaders(opts: CacheOpts) {
  return cached(LEADERS_KEY, 24 * 3600, async () => {
    // Every term, ended ones included (server/leaders.ts). Statements with an end date used to be
    // filtered out here, so the history was lost and a leader's departure never became a change.
    const hos: Term[] = parseTerms(await sparql(termsQuery('P35')));
    const hog: Term[] = parseTerms(await sparql(termsQuery('P6')));
    // Each term's own office name, and people's descriptions: small extra queries, and the terms
    // still load without them (then today's office names and generated summaries are used).
    let titled = false;
    try { applyTitles(hos, await sparql(titlesQuery('P35'))); applyTitles(hog, await sparql(titlesQuery('P6'))); titled = true; } catch (e: any) { console.warn(`[leaders] office names per term not loaded: ${e.message}`); }
    // Descriptions only word the summaries of people the web does not otherwise describe: they get
    // at most 90 seconds, so a slow Wikidata does not hold up conflicts and elections behind them.
    try {
      const people = [...new Set([...hos, ...hog].map((t) => t.qid))]; const until = Date.now() + 90_000; let i = 0;
      for (; i < people.length && Date.now() < until; i += 150) applyDescriptions([...hos, ...hog], await sparql(descQuery(people.slice(i, i + 150))));
      if (i < people.length) console.warn(`[leaders] descriptions loaded for ${i} of ${people.length} people within the time allowed`);
    } catch (e: any) { console.warn(`[leaders] descriptions not loaded: ${e.message}`); }
    // Governors in office today and those due to start: a term with an announced end stays until then.
    const governors = holderRows(await sparql(`SELECT ?code ?person ?name ?desc ?start ?end ?rank WHERE { ?state wdt:P31 wd:Q35657; wdt:P300 ?code; p:P6 ?st . ?st ps:P6 ?person ; wikibase:rank ?rank . ${NOT_ENDED('?st', '?end')} FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } ?person rdfs:label ?name . FILTER(LANG(?name)="en") OPTIONAL { ?person schema:description ?desc . FILTER(LANG(?desc) = "en") } }`), 'code');
    const offices = parseOffices(await sparql(officesQuery));
    // Parties, other names and English Wikipedia titles: for people in office now (a former holder's
    // current party says nothing about the term). The titles match them to Wikipedia's list of leaders.
    const ids = [...new Set([...hos.filter((t) => !isEnded(t)), ...hog.filter((t) => !isEnded(t)), ...governors].map((h) => h.qid))];
    const parties: Record<string, { qid: string; name: string }[]> = {}; const aliases: Record<string, string[]> = {}; const enwiki: Record<string, string> = {}; let enwikiPartial = false;
    for (let i = 0; i < ids.length; i += 150) {
      const values = ids.slice(i, i + 150).map((q) => `wd:${q}`).join(' ');
      for (const r of await sparql(`SELECT ?person ?party ?pname WHERE { VALUES ?person { ${values} } ?person p:P102 ?pst . ?pst ps:P102 ?party . ${NOT_ENDED('?pst', '?pend')} ?party rdfs:label ?pname . FILTER(LANG(?pname)="en") }`))
        (parties[qid(r.person.value)] ||= []).push({ qid: qid(r.party.value), name: r.pname.value });
      for (const r of await sparql(`SELECT ?person ?alt WHERE { VALUES ?person { ${values} } ?person skos:altLabel ?alt . FILTER(LANG(?alt)="en") }`))
        (aliases[qid(r.person.value)] ||= []).push(r.alt.value);
      try {
        for (const r of await sparql(`SELECT ?person ?title WHERE { VALUES ?person { ${values} } ?a schema:about ?person ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title }`)) enwiki[qid(r.person.value)] = r.title.value;
      } catch (e: any) { enwikiPartial = true; console.warn(`[leaders] Wikipedia titles not loaded: ${e.message}`); }
    }
    return { hos, hog, governors, offices, titled, parties, aliases, enwiki, enwikiPartial };
  }, opts);
}

/** Wikipedia's list of current heads of state and government, parsed (199 countries when checked).
 *  A list that parses to fewer than 150 countries is not taken (the last good copy stays in use). */
async function headsList(opts: CacheOpts = {}) {
  return cached('wp:heads-list', 12 * 3600, async () => {
    const page = await wikitext(HEADS_PAGE);
    return { byIso: requireRows(parseHeadsList(page.text), 150, HEADS_PAGE), revid: page.revid };
  }, opts);
}

export async function loadLeaders(ctx?: JobContext): Promise<LoadResult> {
  const r = await wikidataLeaders(readOpts(ctx));
  retrieved = r.fetchedAt;
  const d = r.data;
  const rels: NewRel[] = []; const partyRels: NewRel[] = [];
  const notes: Record<string, string[]> = {};
  let added = 0, superseded = 0, matched = 0;

  const personFor = (h: Holder, countryId: string, role: string) => {
    const existing = findPerson([h.name, ...(d.aliases[h.qid] || [])]);
    if (existing) { const e = getEntity(existing)!; e.attrs = { ...(e.attrs || {}), wikidata: h.qid }; return existing; }
    const id = `person:wd-${h.qid.toLowerCase()}`;
    const country = getEntity(countryId);
    upsertEntity({
      id, type: 'person', name: h.name, depth: 'baseline', aliases: (d.aliases[h.qid] || []).filter((a) => a.length > 3).slice(0, 6),
      summary: h.desc ? `${h.desc.charAt(0).toUpperCase()}${h.desc.slice(1)}.` : `${role}.`,
      facts: [fct('Current role', role, 'wikidata', 'community'), ...(h.start ? [fct('In office since', h.start, 'wikidata', 'community')] : [])],
      attrs: { wikidata: h.qid, nationality: country?.type === 'country' ? country.name : 'United States', origin: 'wikidata' }, sources: ['wikidata'],
    } as Entity);
    // Party: reuse a party already in the graph for that country, else add it.
    const p = d.parties[h.qid]?.[0];
    const homeCountry = country?.type === 'country' ? countryId : 'country:USA';
    if (p) {
      const pid = findParty(p.name, homeCountry) || `party:wd-${p.qid.toLowerCase()}`;
      if (!getEntity(pid)) {
        upsertEntity({ id: pid, type: 'party', name: p.name, depth: 'baseline', parentId: homeCountry, summary: `Political party (${getEntity(homeCountry)?.name}), added from Wikidata as the party of ${h.name}.`, facts: [], attrs: { wikidata: p.qid, origin: 'wikidata' }, sources: ['wikidata'] } as Entity);
        partyRels.push({ from: pid, to: homeCountry, type: 'party_in', sourceId: 'wikidata' });
      }
      partyRels.push({ from: id, to: pid, type: 'belongs_to_party', sourceId: 'wikidata' });
    }
    return id;
  };

  // The second source: holders Wikipedia's list does not name are marked "to verify" on their link.
  const hos = pickHolders(openTerms(d, 'hos')), hog = pickHolders(openTerms(d, 'hog')), gov = pickHolders(d.governors.filter((h) => !h.start || h.start <= today()));
  let listNote = ''; let listStale = false; let listAt: string | undefined;
  const verify = new Map<string, { names: string[]; checkedAt: string }>(); const xItems: Change[] = [];
  /** Holders shown only because the list confirms them back ("<office>|<ISO>"): see listed late below. */
  const confirmed = new Set<string>();
  try {
    const list = await headsList(readOpts(ctx)); listAt = list.fetchedAt; listStale = list.stale;
    const names = (q: string, name: string) => [name, ...(d.aliases[q] || []), ...(d.enwiki?.[q] ? [d.enwiki[q]] : [])];
    const covered = { hos: new Set(d.hos.map((t) => t.key)), hog: new Set(d.hog.map((t) => t.key)) };
    // A statement set aside only because the holder's own record ends the office, while the list still
    // names that holder in a role of the same office (re-appointed, with the new spell missing from the
    // record): the second source confirms them, so they are shown, with a note on the disagreement inside
    // Wikidata. Named in another office's role it confirms nothing (Saudi Arabia's item keeps King Salman
    // as prime minister, an office he left in 2022; the list names him as King).
    const byIso = list.data.byIso as Record<string, ListedHead[]>;
    for (const [office, cur] of [['hos', hos], ['hog', hog]] as const) {
      for (const t of d[office]) {
        if (cur.has(t.key) || !t.recordEnd || isEnded(t) || (t.start && t.start > today()) || staleReason(d, { ...t, recordEnd: undefined }, office)) continue;
        const listed = byIso[t.key] || [];
        if (!listed.some((x) => roleFits(office, x.role) && names(t.qid, t.name).some((n) => sameName(n, x.link) || sameName(n, x.name)))) continue;
        cur.set(t.key, { best: t, others: [] }); confirmed.add(`${office}|${t.key}`);
        (notes[`country:${t.key}`] ||= []).push(`${t.name}’s own Wikidata record ends the office on ${fmtDay(t.recordEnd)}, but Wikipedia’s List of current heads of state and government (read ${fmtAt(list.fetchedAt)}) still names ${t.name}: shown as in office — verify.`);
      }
    }
    // A holder whose English Wikipedia title could not be read is not judged by name (no false flags).
    const checks = crossCheckHolders({ hos, hog }, list.data.byIso as Record<string, ListedHead[]>, names, covered, { titled: d.titled, canJudge: (q) => !(d as any).enwikiPartial || !!d.enwiki?.[q] });
    for (const c of checks) {
      const placeId = `country:${c.iso}`; const place = getEntity(placeId); if (!place) continue;
      const text = crossCheckText(c, d, place.name, list.fetchedAt);
      (notes[placeId] ||= []).push(text);
      if (c.holder) verify.set(`${c.iso}|${c.office}`, { names: c.listed.map((x) => x.name), checkedAt: list.fetchedAt });
      const pid = c.holder ? findPerson([c.holder.name, ...(d.aliases[c.holder.qid] || [])]) : undefined;
      xItems.push({ key: `xcheck:${c.iso}:${c.office}:${c.holder?.qid || 'none'}:${slugify(c.listed.map((x) => x.name).join(' ')).slice(0, 60)}`, kind: 'data', entityIds: [placeId, ...(pid ? [pid] : [])],
        title: `${place.name}: ${c.holder ? `Wikidata lists ${c.holder.name} as ${c.office === 'hog' ? 'head of government' : 'head of state'}, Wikipedia’s list of current leaders names ${c.listed.slice(0, 2).map((x) => x.name).join(' and ')}` : `Wikidata lists no current ${c.office === 'hog' ? 'head of government' : 'head of state'}, Wikipedia’s list names ${c.listed.slice(0, 2).map((x) => x.name).join(' and ')}`}`,
        detail: `${text} Importance 5: a leader may be shown wrongly.`, url: HEADS_URL, sourceId: 'wikipedia-heads', quality: 'community', importance: 5, at: list.fetchedAt });
    }
    // No disagreement is a real state: later ones are announced. Without each term's office name the
    // holders picked can be leftovers the names would set aside: the notes say so, nothing is recorded.
    if (d.titled) emitNew('leaders-crosscheck', xItems, undefined, { minBaseline: 0 });
    listNote = `; checked against Wikipedia’s list of current leaders (${checks.length} to verify)`;
    if (list.stale) listNote += ` on its copy of ${list.fetchedAt.slice(0, 10)}`;
  } catch (e: any) {
    listStale = true; listNote = `; Wikipedia’s list of current leaders could not be read (${oneLine(String(e?.message || e), 200)}), so holders were not cross-checked`;
  }

  const reconcile = (placeId: string, type: 'head_of_state' | 'head_of_government' | 'leads', h: { best: Holder; others: Holder[] }, role: string, isCurated: (rel: Relationship) => boolean, office?: 'hos' | 'hog') => {
    const place = getEntity(placeId); if (!place) return;
    const curated = relsOfType(placeId, type, 'in').filter((x) => !x.origin && !x.validTo && isCurated(x));
    const w = h.best;
    const sameAs = (pid: string) => { const p = getEntity(pid); if (!p) return false; const names = new Set([p.name, ...(p.aliases || [])].map(normName)); return [w.name, ...(d.aliases[w.qid] || [])].some((n) => names.has(normName(n))); };
    if (h.others.length) (notes[placeId] ||= []).push(`Wikidata lists more than one current ${type === 'leads' ? lcRole(role) : type === 'head_of_state' ? 'head of state' : 'head of government'} without an end date: ${[w, ...h.others].map((x) => `${x.name}${x.start ? ` (since ${x.start})` : ''}`).join('; ')}. Showing the one Wikidata ranks first, or else the most recent — verify.`);
    const v = office ? verify.get(`${placeId.slice(8)}|${office}`) : undefined;
    if (curated.some((c) => sameAs(c.from))) {
      matched++;
      for (const c of curated) if (sameAs(c.from)) { const p = getEntity(c.from)!; p.attrs = { ...(p.attrs || {}), wikidata: w.qid }; if (v) c.data = { ...(c.data || {}), verify: { ...v, sourceId: 'wikipedia-heads' } }; }
      return;
    }
    if (curated.length && (!w.start || w.start <= VERIFIED_THROUGH)) {
      (notes[placeId] ||= []).push(`Wikidata lists ${w.name}${w.start ? ` (since ${w.start})` : ''} as ${role}; the curated record (${AS_OF_TEXT}) lists ${curated.map((c) => getEntity(c.from)?.name).join(', ')}. Verify with an official source.`);
      return;
    }
    for (const c of curated) {
      c.validTo = w.start; c.note = `Term end inferred from Wikidata, which records ${w.name} taking office on ${w.start} — after this entry was verified (${AS_OF_TEXT}).`;
      const p = getEntity(c.from);
      if (p) p.attrs = { ...(p.attrs || {}), staleNote: `Wikidata records ${w.name} as ${role} since ${fmtDay(w.start)}. This profile was last verified in ${AS_OF_TEXT}, so roles and facts below may be out of date.` };
      superseded++;
    }
    // A new head of government usually means a new cabinet: flag curated ministers too.
    const closedEarlier = relsOfType(placeId, type, 'in').some((x) => !x.origin && /^Term end inferred from Wikidata/.test(x.note || ''));
    if ((curated.length || closedEarlier) && type === 'head_of_government') {
      const ministers = relsOfType(placeId, 'holds_office', 'in').filter((x) => !x.origin && !x.validTo);
      for (const m of ministers) {
        const p = getEntity(m.from);
        if (p) p.attrs = { ...(p.attrs || {}), staleNote: `${place.name} has had a new ${lcRole(role)} (${w.name}) since ${fmtDay(w.start)}. This person’s role (“${m.role}”) was last verified in ${AS_OF_TEXT} and may have changed.` };
      }
      if (ministers.length) (notes[placeId] ||= []).push(`The ${lcRole(role)} changed on ${fmtDay(w.start)} (per Wikidata). Other officeholders below were verified in ${AS_OF_TEXT} and may since have been replaced: ${ministers.map((m) => `${getEntity(m.from)?.name} (${m.role})`).join(', ')}.`);
    }
    const pid = personFor(w, placeId, role);
    const td = termData(w as Partial<Term>);
    rels.push({ from: pid, to: placeId, type, role, validFrom: w.start, sourceId: 'wikidata', ...(retrieved ? { retrievedAt: retrieved } : {}), ...(td.data || v ? { data: { ...(td.data || {}), ...(v ? { verify: { ...v, sourceId: 'wikipedia-heads' } } : {}) } } : {}) });
    added++;
  };

  // Who is in office now (server/leaders.ts): terms not ended and already begun, leftovers without
  // dates set aside, the statement Wikidata ranks first unless a later one began after it. The
  // hand-checked links lose last load's "to verify" marks first (the sources may agree now).
  for (const type of ['head_of_state', 'head_of_government'] as const) for (const x of allRels(type)) if (!x.origin && x.data?.verify) { const { verify: _v, ...rest } = x.data; x.data = Object.keys(rest).length ? rest : undefined; }
  for (const [iso, h] of hos) reconcile(`country:${iso}`, 'head_of_state', h, titleOf(d, h.best, iso, 'hos'), () => true, 'hos');
  for (const [iso, h] of hog) reconcile(`country:${iso}`, 'head_of_government', h, titleOf(d, h.best, iso, 'hog'), () => true, 'hog');
  for (const [code, h] of gov) {
    const st = getEntity(`state:${code}`); if (!st) continue;
    reconcile(st.id, 'leads', h, `Governor of ${st.name}`, (x) => /governor/i.test(x.role || ''));
  }
  // A hand-checked holder whose own term Wikidata ends, with nobody in office after it yet: the curated
  // term is closed on that day too (the reconciliation above only runs where Wikidata has a holder).
  for (const [office, cur, type] of [['hos', hos, 'head_of_state'], ['hog', hog, 'head_of_government']] as const) {
    for (const t of d[office]) {
      if (cur.has(t.key) || !t.end || t.end > today() || t.end <= VERIFIED_THROUGH) continue;
      const placeId = `country:${t.key}`;
      for (const c of relsOfType(placeId, type, 'in').filter((x) => !x.origin && !x.validTo)) {
        const p = getEntity(c.from); if (!p) continue;
        const names = new Set([p.name, ...(p.aliases || [])].map(normName));
        if (p.attrs?.wikidata !== t.qid && ![t.name, ...(d.aliases[t.qid] || [])].some((n) => names.has(normName(n)))) continue;
        c.validTo = t.end; c.note = `Term end inferred from Wikidata, which records this term ending on ${fmtDay(t.end)}; no successor is recorded yet — after this entry was verified (${AS_OF_TEXT}).`;
        p.attrs = { ...(p.attrs || {}), staleNote: `Wikidata records this person’s term as ${lcRole(c.role || (office === 'hos' ? 'Head of state' : 'Head of government'))} ending on ${fmtDay(t.end)}. This profile was last verified in ${AS_OF_TEXT}.` };
        (notes[placeId] ||= []).push(`${p.name}’s term ended on ${fmtDay(t.end)} per Wikidata, which lists no successor yet. Verify with an official source.`);
        superseded++;
      }
    }
  }
  for (const e of entities.values()) if ((e.type === 'country' || e.type === 'state') && (e.attrs?.leaderNotes || notes[e.id])) e.attrs = { ...(e.attrs || {}), leaderNotes: notes[e.id] || [] };
  // Earlier terms as dated links, in the same batch as the current ones.
  const history = historyLinks(d, r.fetchedAt);
  rels.push(...history.rels);
  setLiveRels('wikidata-leaders', rels);
  // A reading is degraded when Wikipedia's list was not read fresh (holders whose own Wikidata record ends
  // the office are then not confirmed back), when Wikidata's copy is older than due, or when each term's
  // office name could not be read (the record-end rule then cannot set leftovers aside, and today's office
  // names stand in): who looks in office can differ for those reasons alone. Such a run records no holder
  // and no departure, leaves the stored holders as they are (the next full reading compares with the last
  // full one) and is not fresh, so the job tries again soon. The pages still get its terms.
  const why = [...(listStale ? ['the list not read fresh'] : []), ...(r.stale ? ['Wikidata’s copy older than due'] : []), ...(d.titled ? [] : ['each term’s office name not read'])];
  const degraded = why.length > 0;
  const readAt = listAt && listAt < r.fetchedAt ? listAt : r.fetchedAt;
  // The terminal's last full reading (both sources fresh, office names read), else the job's last
  // success, else this reading: a holder the list confirms back who took office before it was missed by
  // an earlier reading (a list not read then, or a version that set such holders aside), not new now.
  const lastFull = kvGet<string | null>(FULL_READ_KV, null) ?? (ctx?.lastSuccessAt !== undefined ? new Date(ctx.lastSuccessAt).toISOString() : undefined) ?? readAt;
  // Change feed: a new current officeholder anywhere (first run records the baseline).
  const holderItems: Change[] = [];
  const addHolders = (placeId: string, type: string, office: 'hos' | 'hog' | 'gov', h: { best: Holder }, role: string, importance: number) => {
    const place = getEntity(placeId); if (!place) return;
    const pid = findPerson([h.best.name, ...(d.aliases[h.best.qid] || [])]);
    const base = { key: `holder:${placeId}:${type}:${h.best.qid}`, kind: 'leader', entityIds: [placeId, ...(pid ? [pid] : [])], url: `https://www.wikidata.org/wiki/${h.best.qid}`, sourceId: 'wikidata', quality: 'community' as const, at: h.best.start ? `${h.best.start}T00:00:00Z` : new Date().toISOString() };
    // Listed late: recorded once (the same key) at 3, not announced as new at 7 or 8.
    if (office !== 'gov' && confirmed.has(`${office}|${placeId.slice(8)}`) && (!h.best.start || h.best.start < lastFull.slice(0, 10))) {
      holderItems.push({ ...base, title: `${place.name}: ${h.best.name} listed as ${lcRole(role)}${h.best.start ? ` (in office since ${fmtDay(h.best.start)})` : ''}`, importance: 3,
        detail: `${h.best.start ? `In office since ${fmtDay(h.best.start)}, before the terminal’s last full reading on ${fmtDay(lastFull)}` : `Wikidata records no start date for this term`}; listed now because Wikipedia’s list of current leaders confirms the holder whose own Wikidata record ends the office. Per Wikidata (community-maintained) — verify with an official source.` });
      return;
    }
    holderItems.push(late(ctx, { ...base, title: `${place.name}: ${h.best.name} is now ${lcRole(role)}${h.best.start ? ` (since ${fmtDay(h.best.start)})` : ''}`,
      detail: 'Per Wikidata (community-maintained) — verify with an official source.', importance }));
  };
  for (const [iso, h] of hos) addHolders(`country:${iso}`, 'hos', 'hos', h, titleOf(d, h.best, iso, 'hos'), 7);
  for (const [iso, h] of hog) addHolders(`country:${iso}`, 'hog', 'hog', h, titleOf(d, h.best, iso, 'hog'), 8);
  for (const [code, h] of gov) addHolders(`state:${code}`, 'gov', 'gov', h, 'Governor', 5);
  // Producer 'leaders-in-office' replaced 'leaders' when the rules of who is in office changed (a term
  // with an announced end stays until that day; a holder whose own record ends the office is set aside):
  // a long-standing holder the old rules hid (Alaska's governor, whose term is recorded to end in
  // December) or ranked second (a member of Bosnia and Herzegovina's presidency) is not news. So the
  // first run after the upgrade is a silent baseline, and only from a full reading under these rules
  // (never a degraded one, which records nothing at all).
  if (!degraded) emitNew('leaders-in-office', holderItems, undefined, { minBaseline: 1 });
  // …and a holder who left office (compared with the last full load; first run records the baseline).
  const exits = recordDepartures({ hos, hog }, d, { fetchedAt: r.fetchedAt, stale: r.stale, degraded, mark: (c) => late(ctx, c) });
  if (!degraded) kvSet(FULL_READ_KV, readAt);
  setLiveRels('wikidata-parties', partyRels);
  return { detail: `${added} leaders added from Wikidata, ${matched} matched curated records, ${superseded} curated terms closed, ${history.rels.length} earlier terms${exits.departures ? `, ${exits.departures} departure${exits.departures === 1 ? '' : 's'}` : ''}${listNote}${degraded ? `; no change in office recorded on this reading (${why.join('; ')})` : ''}`,
    fetchedAt: readAt, stale: degraded };
}

export function findParty(name: string, countryId: string) {
  const want = normName(name.replace(/\s*\(.*\)$/, ''));
  for (const r of relsOfType(countryId, 'party_in', 'in')) {
    const p = getEntity(r.from); if (!p) continue;
    if ([p.name, p.name.replace(/\s*\(.*\)$/, ''), ...(p.aliases || [])].some((n) => normName(n) === want)) return p.id;
  }
  return undefined;
}

// ───────────────────────── Leaders watch (hourly) ─────────────────────────
// One light query for the statements in force (P35/P6 not ended; about 500 rows, 220 KB): when the
// holders it gives today differ from the last time, the leaders are reloaded at once rather than at
// the live-data chain's next 12-hourly run. A successor whose start date arrives counts as a change.
const WATCH_KV = 'leaders:watch';
export const WATCH_QUERY = `SELECT ?iso ?o ?person ?start ?end WHERE { { ?c wdt:P298 ?iso ; p:P35 ?st . ?st ps:P35 ?person . BIND("hos" AS ?o) } UNION { ?c wdt:P298 ?iso ; p:P6 ?st . ?st ps:P6 ?person . BIND("hog" AS ?o) } ?st wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } ${NOT_ENDED('?st', '?end')} }`;
/** The statements in force on `day` as sorted "ISO|office|person" lines, and every not-ended statement with its dates. */
export function watchSets(rows: any[], day = today()) {
  const raw = new Set<string>(); const inForce = new Set<string>();
  for (const r of rows) {
    const iso = r.iso?.value; const o = r.o?.value; const p = r.person?.value ? qid(r.person.value) : ''; if (!iso || !o || !/^Q\d+$/.test(p)) continue;
    const start = r.start?.value?.slice(0, 10); const end = r.end?.value?.slice(0, 10);
    raw.add(`${iso}|${o}|${p}|${start || ''}|${end || ''}`);
    if ((!start || start <= day) && (!end || end > day)) inForce.add(`${iso}|${o}|${p}`);
  }
  return { raw: [...raw].sort(), inForce: [...inForce].sort() };
}
const digest = (l: string[]) => crypto.createHash('sha1').update(l.join('\n')).digest('hex');
export async function leadersWatch(ctx?: JobContext) {
  const r = await cached('wd:leaders-watch', 55 * 60, async () => requireRows(await sparql(WATCH_QUERY), 300, 'Current heads of state and government (Wikidata)'), readOpts(ctx));
  const s = watchSets(r.data);
  const prev = kvGet<{ raw: string; inForce: string[]; at: string } | null>(WATCH_KV, null);
  const rawSig = digest(s.raw);
  const changedHolders = prev ? [...s.inForce.filter((x) => !prev.inForce.includes(x)), ...prev.inForce.filter((x) => !s.inForce.includes(x))] : [];
  const changed = !!prev && (prev.raw !== rawSig || changedHolders.length > 0);
  kvSet(WATCH_KV, { raw: rawSig, inForce: s.inForce, at: r.fetchedAt });
  if (changed) {
    // The leaders' copy counts as expired: the live-data chain reloads it within seconds.
    invalidate(LEADERS_KEY);
    runJobSoon('live-data', 2000);
  }
  const who = changedHolders.slice(0, 4).map((x) => x.split('|').slice(0, 2).join(' ')).join(', ');
  return { detail: `${s.inForce.length} holders in force today from ${s.raw.length} open statements${!prev ? ' (first reading kept for comparison)' : changed ? `; changed${who ? ` (${who}${changedHolders.length > 4 ? '…' : ''})` : ''}: leaders reloading now` : '; no change'}${r.stale ? `; older copy from ${r.fetchedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}`,
    fresh: !r.stale, fetchedAt: r.fetchedAt, changed, counts: { holders: s.inForce.length, statements: s.raw.length } };
}

// ───────────────────────── Conflicts ─────────────────────────
// The slugs listed at the last read are kept, so a conflict that leaves the list is recorded once as
// "no longer listed" (also across restarts), and its profile stays, marked so, for 180 days.
const LISTED_KV = 'conflicts:listed';
const DELISTED_KV = 'conflicts:delisted';
interface ListedConflict { name: string; article?: string; intensity: Intensity; start?: string; continent?: string; locations: { name: string; id?: string }[]; url: string; }
interface DelistedConflict extends ListedConflict { delistedAt: string; lastListed: string; }
const conflictUrl = (c: { article?: string }, list: string) => (c.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(c.article.replace(/ /g, '_'))}` : list);
function conflictEntity(id: string, c: ListedConflict | ConflictRow, url: string, status: string, extra: Record<string, any> = {}, delisted?: DelistedConflict) {
  const def = INTENSITY[c.intensity];
  const yearly = (c as ConflictRow).yearly || [];
  const latest = yearly.at(-1);
  upsertEntity({
    id, type: 'event', name: c.name, depth: 'baseline', aliases: c.article && c.article !== c.name ? [c.article] : [],
    summary: delisted
      ? `${def.label} — no longer listed in Wikipedia’s List of ongoing armed conflicts since ${fmtDay(delisted.delistedAt)} (last listed ${fmtDay(delisted.lastListed)}). Removal can mean the fighting ended, fell below the list’s threshold or was merged into another entry. Fighting was located in ${c.locations.map((l) => l.name).join(', ')}.`
      : `${def.label} — ${def.deaths} — according to Wikipedia’s List of ongoing armed conflicts${c.start ? `; began ${c.start}` : ''}. Fighting located in ${c.locations.map((l) => l.name).join(', ')}.${(c as ConflictRow).subConflicts?.length ? ` Includes: ${(c as ConflictRow).subConflicts.slice(0, 6).join('; ')}.` : ''}`,
    facts: [
      fct('Intensity', `${def.label} (${def.deaths})`, 'wikipedia-conflicts', 'community'),
      ...(c.start ? [fct('Began', c.start, 'wikipedia-conflicts', 'community')] : []),
      ...yearly.map((y) => fct(`Combat-related deaths, ${y.year}`, y.deaths, 'wikipedia-conflicts', 'estimate', { period: y.year, note: 'As tabulated on Wikipedia from ACLED/UCDP and other cited sources; the current year is year-to-date.' })),
      ...((c as ConflictRow).cumulative ? [fct('Cumulative deaths', (c as ConflictRow).cumulative!, 'wikipedia-conflicts', 'estimate')] : []),
      fct('Locations', c.locations.map((l) => l.name).join(', '), 'wikipedia-conflicts', 'community'),
      ...(delisted ? [fct('Status', `No longer listed as ongoing (since ${delisted.delistedAt})`, 'wikipedia-conflicts', 'community')] : []),
    ],
    attrs: { category: 'conflict', status, intensity: c.intensity, date: c.start, startYear: c.start, url, latestDeaths: latest, yearly, subConflicts: (c as ConflictRow).subConflicts || [], continent: c.continent, origin: 'wikipedia', ...extra },
    sources: ['wikipedia-conflicts'],
  } as Entity);
}
export async function loadConflicts(ctx?: JobContext): Promise<LoadResult> {
  const r = await conflicts(readOpts(ctx));
  retrieved = r.fetchedAt;
  const rels: NewRel[] = []; const seen = new Set<string>();
  const listed: Record<string, ListedConflict> = {};
  for (const c of r.data.rows) {
    const id = `event:conflict-${c.slug}`;
    if (seen.has(id)) continue; seen.add(id);
    const url = conflictUrl(c, r.data.url);
    conflictEntity(id, c, url, 'ongoing');
    listed[c.slug] = { name: c.name, article: c.article, intensity: c.intensity, start: c.start, continent: c.continent, locations: c.locations.map((l) => ({ name: l.name, id: l.id })), url };
    for (const l of c.locations) if (l.id) rels.push({ from: id, to: l.id, type: 'affects', role: 'Location of fighting', sourceId: 'wikipedia-conflicts' });
  }
  // Conflicts listed at the last read and not now: recorded once, kept for 180 days. A read listing far
  // fewer conflicts than the last (a page being rewritten) delists nothing and keeps the last list.
  const prevRead = kvGet<{ at: string; list: Record<string, ListedConflict> } | null>(LISTED_KV, null); const prev = prevRead?.list;
  const delisted = kvGet<Record<string, DelistedConflict>>(DELISTED_KV, {});
  const partial = !!prev && Object.keys(listed).length < 0.7 * Object.keys(prev).length;
  const day = today();
  if (prev && !partial) for (const [slug, c] of Object.entries(prev)) if (!listed[slug] && !delisted[slug]) delisted[slug] = { ...c, delistedAt: day, lastListed: prevRead!.at };
  for (const slug of Object.keys(delisted)) if (listed[slug] || delisted[slug].delistedAt < addDaysIso(day, -180)) delete delisted[slug];
  if (!partial) { kvSet(LISTED_KV, { at: r.fetchedAt.slice(0, 10), list: listed }); kvSet(DELISTED_KV, delisted); }
  for (const [slug, c] of Object.entries(delisted)) {
    const id = `event:conflict-${slug}`; if (seen.has(id)) continue;
    conflictEntity(id, c, c.url, 'no longer listed', { delistedAt: c.delistedAt }, c);
    for (const l of c.locations) if (l.id) rels.push({ from: id, to: l.id, type: 'affects', role: 'Location of fighting (no longer listed)', sourceId: 'wikipedia-conflicts' });
  }
  // Conflicts of this process no longer listed and not recorded above (a partial read keeps them as they were).
  // The wars inside a row (theatres, from the war sides) are not rows of the list, so never delisted here.
  for (const e of entities.values()) if (e.id.startsWith('event:conflict-') && e.attrs?.kind !== 'theatre' && e.attrs?.status === 'ongoing' && !seen.has(e.id) && !partial) e.attrs = { ...e.attrs, status: 'no longer listed' };
  setLiveRels('wp-conflicts', rels);
  emitNew('conflicts', r.data.rows.map((c): Change => late(ctx, {
    key: `conflict:${c.slug}:${c.intensity}`, kind: 'conflict', entityIds: [`event:conflict-${c.slug}`, ...c.locations.map((l) => l.id).filter(Boolean) as string[]],
    title: `${c.name}: now listed as ${INTENSITY[c.intensity].label.toLowerCase()} (${INTENSITY[c.intensity].deaths})`, detail: 'Wikipedia’s List of ongoing armed conflicts (citing ACLED, UCDP and others).',
    url: conflictUrl(c, r.data.url), sourceId: 'wikipedia-conflicts', quality: 'community',
    importance: INTENSITY[c.intensity].rank + 3, at: r.fetchedAt,
  })));
  // No conflict delisted is a real first state.
  const gone = emitNew('conflicts-delisted', Object.entries(delisted).map(([slug, c]): Change => late(ctx, {
    key: `conflict:${slug}:delisted:${c.delistedAt}`, kind: 'conflict', entityIds: [`event:conflict-${slug}`, ...c.locations.map((l) => l.id).filter(Boolean) as string[]],
    title: `${c.name}: no longer listed as an ongoing armed conflict`, detail: `Wikipedia’s List of ongoing armed conflicts no longer lists it (last listed as ${INTENSITY[c.intensity].label.toLowerCase()}). Removal can mean the fighting ended, fell below the list’s threshold of deaths, or was merged into another entry.`,
    url: c.url, sourceId: 'wikipedia-conflicts', quality: 'community', importance: INTENSITY[c.intensity].rank + 2, at: `${c.delistedAt}T00:00:00Z`,
  })), 5000, { minBaseline: 0 });
  const nDel = Object.keys(delisted).length;
  return { detail: `${seen.size} conflicts${nDel ? `; ${nDel} no longer listed (kept 180 days)` : ''}${gone.recorded ? `, ${gone.recorded} newly` : ''}${partial ? `; the list read had far fewer conflicts than the last (${Object.keys(listed).length} against ${Object.keys(prev!).length}), so none was marked as no longer listed` : ''}`, fetchedAt: r.fetchedAt, stale: r.stale || partial };
}

// ───────────────────────── War sides & theatres ─────────────────────────
// Each row of the conflict list links to the wars inside it (the "2026 Iran war" sits under
// the "Arab–Israeli/Iran–Israel proxy wars" row). Every linked article's infobox is read:
// the row's own article gives the umbrella's sides; any other linked war that its own
// infobox calls ongoing becomes a theatre with its own sides.
export interface SideView { index: number; letter: string; participants: (Omit<Participant, 'link' | 'flag' | 'iso3'> & { id: string })[] }
const LETTERS = ['A', 'B', 'C', 'D', 'E'];

function participantId(p: Participant, newGroups: Map<string, Entity>, war: WarInfo) {
  const countryId = (p.iso3 && getEntity(`country:${p.iso3}`) ? `country:${p.iso3}` : undefined) || countryIdByName(p.link || p.name) || (p.flag ? countryIdByName(p.flag) : undefined);
  if (countryId && getEntity(countryId)) return countryId;
  const key = (p.link || p.name).replace(/\s*\(.*?\)\s*$/, '');
  const id = `group:${slugify(key).slice(0, 70)}`;
  if (!getEntity(id) && !newGroups.has(id)) {
    const name = p.link && p.link.length <= 70 ? p.link : p.name;
    newGroups.set(id, {
      id, type: 'group', name, depth: 'baseline', aliases: p.name !== name ? [p.name] : [],
      summary: `Armed group, force or organisation listed as a belligerent in ${war.name} on Wikipedia.`,
      facts: [fct('Listed as a belligerent in', war.name, 'wikipedia-conflicts', 'community')],
      attrs: { url: `https://en.wikipedia.org/wiki/${encodeURIComponent(key.replace(/ /g, '_'))}`, origin: 'wikipedia' }, sources: ['wikipedia-conflicts'],
    } as Entity);
  }
  return id;
}

/** Conflicts older than 15 years whose article covers their whole history (not a "(2023–present)"
 *  phase): their infobox sides can include long-gone states and groups. */
const isLongRunning = (start: string | undefined, title: string) =>
  !!start && Number(start.slice(0, 4)) < new Date().getFullYear() - 15 && !/\b(19|20)\d\d\s*[–-]\s*(present|(19|20)\d\d)\b/.test(title);

/** "United States, Israel & 5 more vs Iran & Axis of Resistance" */
export function sidesSummary(sides: SideView[]) {
  const name = (s: SideView) => {
    const main = s.participants.filter((p) => p.role === 'main' && !p.former && p.depth === 1).map((p) => getEntity(p.id)?.name || p.name);
    const shown = main.slice(0, 2).join(', ');
    return main.length > 2 ? `${shown} & ${main.length - 2} more` : shown || s.participants[0]?.name || `Side ${s.letter}`;
  };
  return sides.slice(0, 3).map(name).join(' vs ');
}

async function loadWarSides(ctx?: JobContext): Promise<LoadResult> {
  const rows = (await conflicts()).data.rows;
  const umbrellaId = (r: ConflictRow) => `event:conflict-${r.slug}`;
  // Which articles to read; a war linked from several rows belongs to the deadliest one.
  const want = new Map<string, ConflictRow>();
  for (const row of [...rows].sort((a, b) => INTENSITY[b.intensity].rank - INTENSITY[a.intensity].rank)) {
    // Shallow entries first: "** 2026 Iran war" outranks "***** a raid within it".
    const links = row.theatreLinks.filter((l) => l.depth <= 4).sort((a, b) => a.depth - b.depth).slice(0, 30);
    for (const l of links) if (!want.has(l.article)) want.set(l.article, row);
  }
  const { infos, failed, errors, fetchedAt, stale } = await warInfos([...want.keys()], readOpts(ctx));
  retrieved = fetchedAt;
  if (failed) console.warn(`[live] war sides: ${failed} articles failed, e.g. ${errors[0]}`);
  const rels: NewRel[] = []; const newGroups = new Map<string, Entity>(); const done = new Set<string>(); const linked = new Set<string>();
  let theatres = 0, umbrellas = 0;
  const umbrellaIds = new Set(rows.map(umbrellaId));
  for (const [article, w] of infos) {
    const row = want.get(article)!;
    if (w.sides.length < 2 || !w.ongoing) continue;
    const isUmbrella = article === row.article;
    const id = isUmbrella ? umbrellaId(row) : `event:conflict-${slugify(w.title).slice(0, 80)}`;
    if (done.has(id) || (!isUmbrella && umbrellaIds.has(id))) continue;
    done.add(id);
    const sides: SideView[] = w.sides.map((s) => ({
      index: s.index, letter: LETTERS[s.index - 1] || String(s.index),
      participants: s.participants.map(({ link, flag, iso3, ...p }) => ({ ...p, id: participantId({ ...p, link, flag, iso3 }, newGroups, w) })),
    }));
    for (const g of newGroups.values()) upsertEntity(g);
    newGroups.clear();
    for (const s of sides) for (const p of s.participants) {
      if (linked.has(`${p.id}>${id}`)) continue;
      linked.add(`${p.id}>${id}`);
      rels.push({ from: p.id, to: id, type: 'fights_in', role: `Side ${s.letter}`, rank: s.index,
        note: [p.role === 'support' ? 'Supporting' : p.role === 'other' ? p.roleLabel : undefined, p.former ? 'Former participant' : undefined, p.note].filter(Boolean).join(' · ') || undefined, sourceId: 'wikipedia-conflicts' });
    }
    const summary = sidesSummary(sides);
    if (isUmbrella) {
      const e = getEntity(id); if (!e) continue;
      e.attrs = { ...(e.attrs || {}), sides, sidesTitle: w.title, sidesUrl: w.url, longRunning: isLongRunning(row.start || w.start, w.title) };
      umbrellas++;
      continue;
    }
    const parent = getEntity(umbrellaId(row));
    for (const place of w.places) { const c = countryIdByName(place); if (c && getEntity(c)) rels.push({ from: id, to: c, type: 'affects', role: 'Location of fighting', sourceId: 'wikipedia-conflicts' }); }
    upsertEntity({
      id, type: 'event', name: w.name || w.title, depth: 'baseline', parentId: parent ? parent.id : undefined,
      aliases: w.title !== w.name ? [w.title] : [],
      summary: `${summary}. Part of ${parent?.name || row.name}, which Wikipedia lists as a ${INTENSITY[row.intensity].label.toLowerCase()} (${INTENSITY[row.intensity].deaths})${w.start ? `. Began ${w.start.length === 10 ? fmtDay(w.start) : w.start}` : ''}.`,
      facts: [
        fct('Sides', summary, 'wikipedia-conflicts', 'community'),
        fct('Status', w.status || 'Ongoing', 'wikipedia-conflicts', 'community'),
        ...(w.start ? [fct('Began', w.start, 'wikipedia-conflicts', 'community')] : []),
        fct('Part of', parent?.name || row.name, 'wikipedia-conflicts', 'community'),
      ],
      attrs: { category: 'conflict', status: 'ongoing', kind: 'theatre', intensity: row.intensity, date: w.start?.slice(0, 4), startYear: w.start?.slice(0, 4), startDate: w.start, statusText: w.status,
        url: w.url, sides, parentConflict: parent?.id, longRunning: isLongRunning(w.start, w.title), origin: 'wikipedia' },
      sources: ['wikipedia-conflicts'],
    } as Entity);
    theatres++;
  }
  for (const e of entities.values()) if (e.attrs?.kind === 'theatre' && e.attrs?.status === 'ongoing' && !done.has(e.id)) e.attrs = { ...e.attrs, status: 'no longer listed' };
  setLiveRels('wp-war-sides', rels);
  return { detail: `${theatres} wars inside ${umbrellas} listed conflicts given sides; ${[...entities.values()].filter((e) => e.type === 'group').length} armed groups; ${infos.size} infoboxes read${failed ? `, ${failed} failed` : ''}`, fetchedAt, stale };
}

// ───────────────────────── Elections ─────────────────────────
/** How many days after an election's last day its calendar row is still read (results, late counts). */
const KEEP_DAYS = 150;
/** The calendars to read today: last year's while its elections may still be counting, this year's and
 *  next year's. Computed from the day, never fixed in code. */
export function calendarYears(day = today()) {
  const y = Number(day.slice(0, 4));
  return [...(day <= addDaysIso(`${y}-01-01`, KEEP_DAYS) ? [y - 1] : []), y, y + 1];
}
/** The List of next general elections standing in for one year's missing calendar ('next-2028'). */
const isNextPage = (id: string) => id.startsWith('next');
const calKey = (r: Pick<ElectionRow, 'countryId' | 'date' | 'office'>) => `cal:${r.countryId!.slice(8)}:${r.date}:${slugify(r.office).slice(0, 40)}`;
interface Snap { k: string; c: string; o: string; d: string }

export async function loadElections(ctx?: JobContext): Promise<LoadResult> {
  const day = today();
  const years = calendarYears(day);
  const opts = readOpts(ctx);
  const cals = await Promise.allSettled(years.map((y) => electionCalendar(y, opts)));
  const failed: number[] = []; const stale: number[] = []; const missing: number[] = [];
  const pages: { id: string; label: string; rows: ElectionRow[]; fetchedAt: string; url: string }[] = [];
  cals.forEach((c, i) => {
    const y = years[i];
    if (c.status === 'rejected') { failed.push(y); return; }
    if (c.value.stale) stale.push(y);
    if (c.value.data.missing) { missing.push(y); return; }
    const rows = y < Number(day.slice(0, 4)) ? c.value.data.rows.filter((r) => (r.endDate || r.date) >= addDaysIso(day, -KEEP_DAYS)) : c.value.data.rows;
    pages.push({ id: String(y), label: `${y} national electoral calendar`, rows, fetchedAt: c.value.fetchedAt, url: calendarUrl(y) });
  });
  // A year whose calendar page does not exist yet: its elections come from the List of next general
  // elections (only those with a full date), until the page is written. One page per year: a year read
  // from the list for the first time is a baseline of its own, so the year after, the next year's
  // elections, long listed, are not announced as newly listed.
  let fallbackNote = '';
  if (missing.length) {
    try {
      const n = await nextElections(opts);
      let count = 0;
      for (const y of missing) {
        const rows = n.data.rows.filter((r) => Number(r.date.slice(0, 4)) === y); count += rows.length;
        pages.push({ id: `next-${y}`, label: 'List of next general elections', rows, fetchedAt: n.fetchedAt, url: NEXT_URL });
      }
      if (n.stale) stale.push(0);
      fallbackNote = `; ${missing.join(', ')}: no calendar page yet, ${count} elections from the List of next general elections`;
    } catch (e: any) { failed.push(0); fallbackNote = `; ${missing.join(', ')}: no calendar page yet, and the List of next general elections could not be read (${String(e?.message || e).slice(0, 60)})`; }
  }
  if (!pages.length) throw new Error(cals.map((c) => (c.status === 'rejected' ? String(c.reason?.message || c.reason) : '')).find(Boolean) || 'No election calendar');
  const fetchedAt = pages.map((p) => p.fetchedAt).sort()[0];
  retrieved = fetchedAt;
  const curatedElections = [...entities.values()].filter((e) => e.type === 'event' && e.attrs?.category === 'election' && e.attrs?.origin !== 'wikipedia');
  const rels: NewRel[] = []; let n = 0; const done = new Set<string>();
  for (const p of pages) for (const row of p.rows) {
    if (!row.countryId) continue;
    const near = (d: string) => Math.abs(Date.parse(d) - Date.parse(row.date)) <= 5 * 86400_000;
    if (curatedElections.some((e) => near(String(e.attrs?.date)) && relsOfType(e.id, 'affects', 'out').some((x) => x.to === row.countryId))) continue;
    const iso = row.countryId.split(':')[1];
    const id = `event:el-${row.date}-${iso.toLowerCase()}-${slugify(row.office).slice(0, 40)}`;
    // The same election from a calendar and from the next-elections list: the calendar's row is kept.
    if (done.has(id) || (isNextPage(p.id) && [...done].some((x) => x.startsWith(`event:el-${row.date}-${iso.toLowerCase()}-`)))) continue;
    done.add(id);
    const country = getEntity(row.countryId)!;
    const name = row.article && /^\d{4} /.test(row.article) ? row.article : `${row.year} ${country.name} election — ${row.office}`;
    const end = row.endDate || row.date;
    const status = end < day ? 'outcome-not-recorded' : 'scheduled';
    const url = row.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(row.article.replace(/ /g, '_'))}` : p.url;
    const sourceId = isNextPage(p.id) ? 'wikipedia-next-elections' : 'wikipedia-elections';
    upsertEntity({
      id, type: 'event', name, depth: 'baseline',
      summary: `${row.office} — ${country.name}, ${fmtDay(row.date)}${row.endDate ? ` to ${fmtDay(row.endDate)}` : ''}. From Wikipedia’s ${p.label}; dates can move. Candidates and results are read from the election’s own Wikipedia article and cross-checked with trusted news.`,
      facts: [fct('Date', row.endDate ? `${row.date} – ${row.endDate}` : row.date, sourceId, 'community'), fct('Category', 'election', sourceId, 'community'), fct('Office / body', row.office, sourceId, 'community'), fct('Status', status.replace(/-/g, ' '), sourceId, 'community'), fct('Location', country.name, sourceId, 'community')],
      attrs: { date: row.date, endDate: row.endDate, category: 'election', status, office: row.office, url, origin: 'wikipedia' }, sources: [sourceId],
    } as Entity);
    rels.push({ from: id, to: row.countryId, type: 'affects', sourceId });
    n++;
  }
  setLiveRels('wp-elections', rels);
  // Imported when needed: web/weights.ts registers a connector, and connectors.ts imports this module.
  const weight = (await import('./web/weights.js').catch(() => null))?.economyWeight;
  const announced = electionCalendarChanges(pages, ctx, weight);
  const problems = [...failed.map((y) => (y ? `${y} calendar unavailable` : '')), ...stale.map((y) => (y ? `${y} calendar on an older copy` : 'next-elections list on an older copy'))].filter(Boolean);
  return { detail: `${n} national elections (${years[0]}–${years.at(-1)})${problems.length ? ` — ${problems.join('; ')}` : ''}${fallbackNote}${announced ? `; ${announced} newly listed or moved` : ''}`, fetchedAt, stale: failed.length > 0 || stale.length > 0 };
}

/** More newly listed or moved elections than this in one reading of a page (its table rewritten, say)
 *  are announced by one summary change: each is still recorded, below the alerts' default threshold. */
const CALENDAR_BURST = 15;
/** The keys a producer has recorded or taken as its baseline (null before its first reading): emitNew's
 *  own store (server/changes.ts), kept across restarts and never pruned by age. Read to size a burst
 *  before anything is recorded, or to tell whether another producer already covered an event. */
export function seenKeys(producer: string): Set<string> | null {
  const s = kvGet<string[] | { keys?: string[] } | null>(`seen:${producer}`, null);
  return s === null ? null : new Set(Array.isArray(s) ? s : s.keys || []);
}
/** A newly listed or moved election becomes a change, keyed by the election (country, date, office)
 *  whatever page lists it. Each page has its own silent baseline, so a page read for the first time (a
 *  new year's calendar, or the next-elections list when a year has none) announces nothing. */
export function electionCalendarChanges(pages: { id: string; label: string; rows: ElectionRow[]; url: string }[], ctx?: JobContext, economyWeight: (id: string) => [number, string] | undefined = () => undefined) {
  let recorded = 0; const day = today();
  for (const p of pages) {
    const rows = p.rows.filter((r) => r.countryId && (r.endDate || r.date) >= day);
    const prev = kvGet<Snap[]>(`elections:cal:${p.id}`, []);
    // Elections this page lists that it has not announced before (none on a first reading, the baseline).
    const seen = seenKeys(`election-calendar:${p.id}`);
    const fresh = seen ? [...new Map(rows.filter((r) => !seen.has(calKey(r))).map((r) => [calKey(r), r] as const)).values()] : [];
    const burst = fresh.length > CALENDAR_BURST;
    const items = rows.map((r): Change => {
      const k = calKey(r); const c = r.countryId!;
      const moved = prev.find((x) => x.c === c && x.o === r.office && x.d !== r.date && !rows.some((y) => y.countryId === c && y.date === x.d));
      const w = economyWeight(c);
      return late(ctx, { key: k, kind: 'election', entityIds: [c], title: `${getEntity(c)?.name || r.country}: ${r.office} election ${moved ? `moved from ${fmtDay(moved.d)} to ${fmtDay(r.date)}` : `listed for ${fmtDay(r.date)}${r.endDate ? ` to ${fmtDay(r.endDate)}` : ''}`}`,
        detail: `From Wikipedia’s ${p.label}; dates can move.${w ? ` Importance from the country’s weight: ${w[1]}.` : ''}${burst ? ` One of more than ${CALENDAR_BURST} elections newly listed or moved in the same reading of the page; one summary change announces them together.` : ''}`, url: r.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(r.article.replace(/ /g, '_'))}` : p.url,
        sourceId: isNextPage(p.id) ? 'wikipedia-next-elections' : 'wikipedia-elections', quality: 'community', importance: burst ? 3 : 4 + Math.round(w?.[0] ?? 0), at: new Date().toISOString() });
    });
    const got = emitNew(`election-calendar:${p.id}`, items, 5000).recorded;
    recorded += got;
    // Whenever any of a burst was recorded (the items above say a summary announces them).
    if (burst && got > 0) recordChange(late(ctx, { key: `election-calendar:${p.id}:burst:${day}`, kind: 'election', entityIds: [...new Set(fresh.map((r) => r.countryId!))],
      title: `${got} election${got === 1 ? '' : 's'} newly listed or moved on Wikipedia’s ${p.label}`, detail: `In one reading of the page (its table edited or rewritten). Each is also recorded on its own, under its country, below the alerts’ usual threshold. Dates can move.`,
      url: p.url, sourceId: isNextPage(p.id) ? 'wikipedia-next-elections' : 'wikipedia-elections', quality: 'community', importance: 5, at: new Date().toISOString() }));
    kvSet(`elections:cal:${p.id}`, rows.map((r): Snap => ({ k: calKey(r), c: r.countryId!, o: r.office, d: r.date })));
  }
  return recorded;
}

// ───────────────────────── Event status by date ─────────────────────────
/** Scheduled events whose date has passed become "outcome not recorded" (curated and live alike),
 *  so nothing in the past still reads "scheduled". Runs daily just after midnight UTC (the
 *  'event-status' job), after every live-data and election-results run, and at start-up. */
export function normalizeEventStatus() {
  let n = 0;
  for (const e of entities.values()) {
    if (e.type !== 'event' || e.attrs?.status !== 'scheduled' || e.attrs?.category === 'conflict') continue;
    const end = String(e.attrs.endDate || e.attrs.date || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(end) || end.slice(0, 10) >= today()) continue;
    e.attrs = { ...e.attrs, status: 'outcome-not-recorded' };
    e.facts = (e.facts || []).map((f) => f.label === 'Status' ? { ...f, value: 'outcome not recorded', note: `Updated automatically: the scheduled date (${end.slice(0, 10)}) has passed and no outcome is recorded yet${e.depth === 'curated' ? ' in the curated dataset' : ''}.` } : f);
    n++;
  }
  return n;
}
/** Milliseconds from `now` to the next 00:05 UTC. */
export const untilNextDayStart = (now = Date.now()) => { const d = new Date(now); const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5); return next - now; };

// ───────────────────────── Orchestration ─────────────────────────
let running: Promise<LiveRun> | null = null;
let stepsOverride: [string, string, Step][] | null = null;
/** What one pass of the chain found: steps that worked, failed or only had an older copy, and the
 *  retrieval time of the oldest copy used. `copies`: each step's retrieval time. */
export interface LiveRun { ok: number; failed: number; stale: number; fetchedAt?: string; detail: string; copies: Record<string, string>; }
/** When the live-data chain will be tried again after a failed or stale run (undefined if not): the
 *  scheduler's retry time for the 'live-data' job. */
export const liveRetryAt = () => jobStatus('live-data')?.retryAt;
/** One pass of the chain: Congress, leaders, mayors, conflicts, elections, local elections, election
 *  results and the war sides, in that order (which loader creates a person first decides the person's id).
 *  Run by the 'live-data' job; a run already under way is joined. Each step reads its source at most
 *  the job's age limit old (`ctx.maxAgeSec`), so every 12-hourly run fetches what is due. */
export function refreshLiveData(ctx?: JobContext): Promise<LiveRun> {
  if (running) return running;
  running = (async () => {
    const details: Step = async (c) => { const d = await refreshElectionDetails(c); return { detail: d.detail, fetchedAt: d.fetchedAt ?? d.at, stale: d.stale }; };
    // War sides run after the conflict list (they attach to its rows) and last overall: they read
    // ~200 Wikipedia articles and must not delay the quicker sources.
    const steps: [string, string, Step][] = stepsOverride || [['congress', 'congress-legislators', loadCongress], ['leaders', 'wikidata', loadLeaders], ['mayors', 'wikidata-local', loadMayors],
      ['conflicts', 'wikipedia-conflicts', loadConflicts], ['elections', 'wikipedia-elections', loadElections], ['local-elections', 'wikipedia-election-results', loadLocalElections], ['election-results', 'wikipedia-election-results', details],
      ['war-sides', 'wikipedia-conflicts', loadWarSides]];
    let ok = 0, failed = 0, stale = 0; let oldest: string | undefined; const copies: Record<string, string> = {};
    for (const [name, sourceId, fn] of steps) {
      retrieved = '';
      try { const r = await fn(ctx); liveStatus[name] = { ok: true, at: new Date().toISOString(), ...r, sourceId }; ok++; if (r.stale) stale++; if (r.fetchedAt) { copies[name] = r.fetchedAt; if (!oldest || r.fetchedAt < oldest) oldest = r.fetchedAt; } }
      catch (e: any) { liveStatus[name] = { ok: false, at: new Date().toISOString(), detail: e.message, fetchedAt: liveStatus[name]?.fetchedAt, sourceId }; failed++; console.warn(`[live] ${name} failed: ${e.message}`); }
    }
    retrieved = '';
    if (failed || stale) console.warn(`[live] ${failed} step(s) failed and ${stale} used an older copy: the scheduler tries again soon`);
    normalizeEventStatus();
    console.log(`[live] ${Object.entries(liveStatus).filter(([k]) => steps.some(([n]) => n === k)).map(([k, v]) => `${k}: ${v.ok ? v.detail + (v.stale ? ' (STALE copy)' : '') : 'FAILED'}`).join(' · ')}`);
    for (const fn of listeners) { try { fn({ ok, failed }); } catch (e: any) { console.warn('[live] listener failed:', e.message); } }
    const parts = steps.map(([n]) => n);
    return { ok, failed, stale, fetchedAt: oldest, copies, detail: `${ok} of ${parts.length} steps loaded${failed ? `, ${failed} failed` : ''}${stale ? `, ${stale} not complete (a part not read, or an older copy in use)` : ''} (${parts.join(', ')})` };
  })().finally(() => { running = null; });
  return running;
}
/** For tests: steps that stand in for the real loaders. */
export const _liveTest = {
  steps: (s: [string, string, Step][] | null) => { stepsOverride = s; },
};
/** The links the chain writes (officeholders, Congress, mayors, parties, conflicts, elections and
 *  their candidates), the curated links it closes, corroborates or disputes, and each election's
 *  status and winner, as one fingerprint: a run that leaves it as it was brought nothing new, also
 *  after a restart (the last one is kept in the key-value store). Links of the knowledge web's
 *  connectors are theirs, not this job's. */
const LIVE_ORIGINS = new Set(['congress', 'wikidata-leaders', 'wikidata-parties', 'wp-conflicts', 'wp-elections', 'wikidata-mayors', 'wikidata-mayor-parties', 'election-candidates', 'wp-local-elections']);
export function liveSignature() {
  const rows = allRels().filter((r) => !r.origin || LIVE_ORIGINS.has(r.origin))
    .map((r) => `${r.origin || ''}|${r.from}|${r.type}|${r.to}|${r.role || ''}|${r.validFrom || ''}|${r.validTo || ''}|${(r.alsoIn || []).join(',')}|${(r.disputes || []).map((d) => d.detail).join(';')}`);
  for (const type of ['election', 'conflict']) for (const e of listByType(type)) rows.push(`${type}|${e.id}|${e.name}|${e.attrs?.election?.status || ''}|${e.attrs?.election?.winner?.name || ''}`);
  const h = crypto.createHash('sha1'); for (const r of rows.sort()) h.update(`${r}\n`);
  return h.digest('hex');
}
const EVERY = 12 * 3600_000;
/** When the chain should run again: as soon as the oldest of its steps' copies is one interval old. A
 *  run brought forward (the leaders watch saw a change) then keeps every other source on its own
 *  12-hour rhythm instead of pushing it back. Undefined when that is the regular interval anyway. */
export function nextLiveRun(copies: Record<string, string>, now: number, every = EVERY) {
  const t = Object.values(copies).map((x) => Date.parse(x)).filter(Number.isFinite);
  if (!t.length) return undefined;
  const ms = Math.min(...t) + every - now;
  return ms < every - 10 * 60_000 ? Math.max(60_000, ms) : undefined;
}
export function startLiveData() {
  normalizeEventStatus();
  // Wikidata and Wikipedia change all the time; the lists it reads are re-read every 12 hours, and
  // the leaders as soon as the hourly watch sees a holder change. A step that failed or only had an
  // older copy makes the run not fresh, so the scheduler tries again soon.
  registerJob({
    id: 'live-data', label: 'Leaders, Congress, mayors, conflicts and elections', group: 'politics', everyMs: EVERY, firstDelayMs: 300, priority: 1,
    sourceIds: ['congress-legislators', 'wikidata', 'wikidata-local', 'wikipedia-conflicts', 'wikipedia-elections', 'wikipedia-next-elections', 'wikipedia-heads', 'wikipedia-election-results'],
    rhythm: 'community-edited lists that change any day; each read every 12 hours, leaders as soon as the hourly watch sees a change',
    run: async (ctx) => {
      const r = await refreshLiveData(ctx);
      const sig = liveSignature(); const changed = sig !== kvGet<string | null>('live:signature', null); kvSet('live:signature', sig);
      const fresh = r.failed === 0 && r.stale === 0;
      return { detail: r.detail, fresh, fetchedAt: r.fetchedAt, changed, nextInMs: fresh ? nextLiveRun(r.copies, Date.now()) : undefined };
    },
  });
  registerJob({
    id: 'leaders-watch', label: 'Leaders watch (who holds office, hourly)', group: 'politics', everyMs: 3600_000, firstDelayMs: 10 * 60_000, sourceIds: ['wikidata'],
    rhythm: 'Wikidata is edited any hour; a change reloads the leaders at once',
    run: (ctx) => leadersWatch(ctx),
  });
  registerJob({
    id: 'event-status', label: 'Events whose date has passed', group: 'politics', everyMs: 24 * 3600_000, firstDelayMs: 30_000, light: true, sourceIds: [],
    rhythm: 'daily just after midnight UTC, and after every live-data and election-results run',
    run: async (ctx) => { const n = normalizeEventStatus(); return { detail: `${n} event${n === 1 ? '' : 's'} past their date marked “outcome not recorded”`, changed: n > 0, nextInMs: untilNextDayStart(ctx.now) }; },
  });
}
