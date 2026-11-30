// Live additions to the entity graph, loaded after boot and refreshed every 12 hours:
//   • every current member of the US Congress (unitedstates/congress-legislators, public domain)
//   • heads of state and government of every country and US governors (Wikidata, CC0)
//   • ongoing armed conflicts and national elections (Wikipedia lists, CC BY-SA)
// Curated records (verified June 2026) are compared with the live ones: when Wikidata
// records a successor who took office after that date, the curated term is closed and the
// person's profile is flagged; any other disagreement is shown as a note, not resolved silently.
import { cached, fetchJson } from './cache.js';
import { entities, getEntity, upsertEntity, setLiveRels, findPerson, relsOfType, normName } from './graph.js';
import { AS_OF } from './data/curated.js';
import { conflicts, electionCalendar, INTENSITY } from './worldEvents.js';
import type { Entity, Fact, Relationship } from '../shared/types.js';
import { USER_AGENT } from './config.js';
import { loadMayors } from './localPolitics.js';
import { loadLocalElections, refreshElectionDetails } from './elections.js';
import { emitNew, type Change } from './changes.js';
import { registerJob, jobStatus } from './schedule.js';
import { allRels, listByType } from './graph.js';
import { kvGet, kvSet } from './changes.js';
import crypto from 'node:crypto';
import { termsQuery, titlesQuery, descQuery, officesQuery, parseOffices, parseTerms, applyTitles, applyDescriptions, isEnded, termData, historyLinks, recordDepartures, openTerms, pickHolders, titleOf, type Term } from './leaders.js';

type NewRel = Omit<Relationship, 'id' | 'origin'>;
/** Each background loader's last run. `fetchedAt` is when its source data was downloaded; `stale`
 *  means the source failed and the previous copy was used (so "ok" never hides an outage). */
export const liveStatus: Record<string, { ok: boolean; at: string; detail: string; fetchedAt?: string; stale?: boolean; sourceId?: string }> = {};
type LoadResult = { detail: string; fetchedAt: string; stale: boolean };
const listeners: ((r: { ok: number; failed: number }) => void)[] = [];
/** Run after every background refresh (e.g. re-tag news against new leaders), with how many of its
 *  loaders succeeded and failed. */
export const onLiveRefresh = (fn: (r: { ok: number; failed: number }) => void) => { listeners.push(fn); };
let retrieved = ''; // fetch time of the batch being loaded, stamped on its facts
const VERIFIED_THROUGH = `${AS_OF}-30`;
const today = () => new Date().toISOString().slice(0, 10);
const fct = (label: string, value: string | number, sourceId: string, quality: Fact['quality'], o: Partial<Fact> = {}): Fact => ({ label, value, sourceId, quality, ...(retrieved ? { retrievedAt: retrieved } : {}), ...o });
const lcRole = (r: string) => (/^(Head|Governor)/.test(r) ? r.charAt(0).toLowerCase() + r.slice(1) : r.replace(/^prime minister/, 'Prime Minister').replace(/^president/, 'President'));
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fmtDay = (d?: string) => d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';

// ───────────────────────── US Congress ─────────────────────────
const TERRITORIES = new Set(['DC', 'PR', 'GU', 'VI', 'AS', 'MP']);

async function loadCongress(): Promise<LoadResult> {
  const r = await cached('congress:current', 24 * 3600, () => fetchJson('https://unitedstates.github.io/congress-legislators/legislators-current.json', {}, 60000));
  retrieved = r.fetchedAt;
  const rels: NewRel[] = []; let n = 0;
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
    const names = [official, `${p.name.first} ${p.name.last}`, p.name.nickname ? `${p.name.nickname} ${p.name.last}` : ''].filter(Boolean);
    const found = findPerson(names);
    const curated = found && getEntity(found)?.depth === 'curated' ? found : undefined;
    const id = curated || `person:us-${String(p.id.bioguide).toLowerCase()}`;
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
  return { detail: `${n} members of Congress`, fetchedAt: r.fetchedAt, stale: r.stale };
}

// ───────────────────────── Wikidata: leaders and US governors ─────────────────────────
const qid = (uri: string) => uri.split('/').pop()!;
// Urgent: the live-data chain (conflicts, elections) waits for this loader, so its queries go ahead
// of the bulk Wikidata connectors (server/net.ts).
async function sparql(q: string): Promise<any[]> {
  const j = await fetchJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT }, 90000, { urgent: true });
  return j?.results?.bindings || [];
}
interface Holder { key: string; qid: string; name: string; desc?: string; start?: string; preferred: boolean; }
const holderRows = (rows: any[], keyVar: string): Holder[] => rows.map((r) => ({ key: r[keyVar].value, qid: qid(r.person.value), name: r.name.value, desc: r.desc?.value, start: r.start?.value?.slice(0, 10), preferred: /PreferredRank/.test(r.rank?.value || '') }));

async function wikidataLeaders() {
  return cached('wd:leaders:v3', 24 * 3600, async () => {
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
    const governors = holderRows(await sparql(`SELECT ?code ?person ?name ?desc ?start ?rank WHERE { ?state wdt:P31 wd:Q35657; wdt:P300 ?code; p:P6 ?st . ?st ps:P6 ?person ; wikibase:rank ?rank . FILTER NOT EXISTS { ?st pq:P582 [] } FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } ?person rdfs:label ?name . FILTER(LANG(?name)="en") OPTIONAL { ?person schema:description ?desc . FILTER(LANG(?desc) = "en") } }`), 'code');
    const offices = parseOffices(await sparql(officesQuery));
    // Parties and other names: for people in office now (a former holder's current party says
    // nothing about the term).
    const ids = [...new Set([...hos.filter((t) => !isEnded(t)), ...hog.filter((t) => !isEnded(t)), ...governors].map((h) => h.qid))];
    const parties: Record<string, { qid: string; name: string }[]> = {}; const aliases: Record<string, string[]> = {};
    for (let i = 0; i < ids.length; i += 150) {
      const values = ids.slice(i, i + 150).map((q) => `wd:${q}`).join(' ');
      for (const r of await sparql(`SELECT ?person ?party ?pname WHERE { VALUES ?person { ${values} } ?person p:P102 ?pst . ?pst ps:P102 ?party . FILTER NOT EXISTS { ?pst pq:P582 [] } ?party rdfs:label ?pname . FILTER(LANG(?pname)="en") }`))
        (parties[qid(r.person.value)] ||= []).push({ qid: qid(r.party.value), name: r.pname.value });
      for (const r of await sparql(`SELECT ?person ?alt WHERE { VALUES ?person { ${values} } ?person skos:altLabel ?alt . FILTER(LANG(?alt)="en") }`))
        (aliases[qid(r.person.value)] ||= []).push(r.alt.value);
    }
    return { hos, hog, governors, offices, titled, parties, aliases };
  });
}

export async function loadLeaders(): Promise<LoadResult> {
  const r = await wikidataLeaders();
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

  const reconcile = (placeId: string, type: 'head_of_state' | 'head_of_government' | 'leads', h: { best: Holder; others: Holder[] }, role: string, isCurated: (rel: Relationship) => boolean) => {
    const place = getEntity(placeId); if (!place) return;
    const curated = relsOfType(placeId, type, 'in').filter((x) => !x.origin && !x.validTo && isCurated(x));
    const w = h.best;
    const sameAs = (pid: string) => { const p = getEntity(pid); if (!p) return false; const names = new Set([p.name, ...(p.aliases || [])].map(normName)); return [w.name, ...(d.aliases[w.qid] || [])].some((n) => names.has(normName(n))); };
    if (h.others.length) (notes[placeId] ||= []).push(`Wikidata lists more than one current ${type === 'leads' ? lcRole(role) : type === 'head_of_state' ? 'head of state' : 'head of government'} without an end date: ${[w, ...h.others].map((x) => `${x.name}${x.start ? ` (since ${x.start})` : ''}`).join('; ')}. Showing the one Wikidata ranks first, or else the most recent — verify.`);
    if (curated.some((c) => sameAs(c.from))) { matched++; for (const c of curated) if (sameAs(c.from)) { const p = getEntity(c.from)!; p.attrs = { ...(p.attrs || {}), wikidata: w.qid }; } return; }
    if (curated.length && (!w.start || w.start <= VERIFIED_THROUGH)) {
      (notes[placeId] ||= []).push(`Wikidata lists ${w.name}${w.start ? ` (since ${w.start})` : ''} as ${role}; the curated record (June 2026) lists ${curated.map((c) => getEntity(c.from)?.name).join(', ')}. Verify with an official source.`);
      return;
    }
    for (const c of curated) {
      c.validTo = w.start; c.note = `Term end inferred from Wikidata, which records ${w.name} taking office on ${w.start} — after this entry was verified (June 2026).`;
      const p = getEntity(c.from);
      if (p) p.attrs = { ...(p.attrs || {}), staleNote: `Wikidata records ${w.name} as ${role} since ${fmtDay(w.start)}. This profile was last verified in June 2026, so roles and facts below may be out of date.` };
      superseded++;
    }
    // A new head of government usually means a new cabinet: flag curated ministers too.
    const closedEarlier = relsOfType(placeId, type, 'in').some((x) => !x.origin && /^Term end inferred from Wikidata/.test(x.note || ''));
    if ((curated.length || closedEarlier) && type === 'head_of_government') {
      const ministers = relsOfType(placeId, 'holds_office', 'in').filter((x) => !x.origin && !x.validTo);
      for (const m of ministers) {
        const p = getEntity(m.from);
        if (p) p.attrs = { ...(p.attrs || {}), staleNote: `${place.name} has had a new ${lcRole(role)} (${w.name}) since ${fmtDay(w.start)}. This person’s role (“${m.role}”) was last verified in June 2026 and may have changed.` };
      }
      if (ministers.length) (notes[placeId] ||= []).push(`The ${lcRole(role)} changed on ${fmtDay(w.start)} (per Wikidata). Other officeholders below were verified in June 2026 and may since have been replaced: ${ministers.map((m) => `${getEntity(m.from)?.name} (${m.role})`).join(', ')}.`);
    }
    const pid = personFor(w, placeId, role);
    rels.push({ from: pid, to: placeId, type, role, validFrom: w.start, sourceId: 'wikidata', ...(retrieved ? { retrievedAt: retrieved } : {}), ...termData(w) });
    added++;
  };

  // Who is in office now (server/leaders.ts): terms not ended and already begun, leftovers without
  // dates set aside, the statement Wikidata ranks first unless a later one began after it.
  const hos = pickHolders(openTerms(d, 'hos')), hog = pickHolders(openTerms(d, 'hog')), gov = pickHolders(d.governors);
  for (const [iso, h] of hos) reconcile(`country:${iso}`, 'head_of_state', h, titleOf(d, h.best, iso, 'hos'), () => true);
  for (const [iso, h] of hog) reconcile(`country:${iso}`, 'head_of_government', h, titleOf(d, h.best, iso, 'hog'), () => true);
  for (const [code, h] of gov) {
    const st = getEntity(`state:${code}`); if (!st) continue;
    reconcile(st.id, 'leads', h, `Governor of ${st.name}`, (x) => /governor/i.test(x.role || ''));
  }
  for (const e of entities.values()) if ((e.type === 'country' || e.type === 'state') && (e.attrs?.leaderNotes || notes[e.id])) e.attrs = { ...(e.attrs || {}), leaderNotes: notes[e.id] || [] };
  // Earlier terms as dated links, in the same batch as the current ones.
  const history = historyLinks(d, r.fetchedAt);
  rels.push(...history.rels);
  setLiveRels('wikidata-leaders', rels);
  // Change feed: a new current officeholder anywhere (first run records the baseline).
  const holderItems: Change[] = [];
  const addHolders = (placeId: string, type: string, h: { best: Holder }, role: string, importance: number) => {
    const place = getEntity(placeId); if (!place) return;
    const pid = findPerson([h.best.name, ...(d.aliases[h.best.qid] || [])]);
    holderItems.push({ key: `holder:${placeId}:${type}:${h.best.qid}`, kind: 'leader', entityIds: [placeId, ...(pid ? [pid] : [])], title: `${place.name}: ${h.best.name} is now ${lcRole(role)}${h.best.start ? ` (since ${fmtDay(h.best.start)})` : ''}`,
      detail: 'Per Wikidata (community-maintained) — verify with an official source.', url: `https://www.wikidata.org/wiki/${h.best.qid}`, sourceId: 'wikidata', quality: 'community', importance, at: h.best.start ? `${h.best.start}T00:00:00Z` : new Date().toISOString() });
  };
  for (const [iso, h] of hos) addHolders(`country:${iso}`, 'hos', h, titleOf(d, h.best, iso, 'hos'), 7);
  for (const [iso, h] of hog) addHolders(`country:${iso}`, 'hog', h, titleOf(d, h.best, iso, 'hog'), 8);
  for (const [code, h] of gov) addHolders(`state:${code}`, 'gov', h, 'Governor', 5);
  emitNew('leaders', holderItems);
  // …and a holder who left office (compared with the last load; first run records the baseline).
  const exits = recordDepartures({ hos, hog }, d, { fetchedAt: r.fetchedAt, stale: r.stale });
  setLiveRels('wikidata-parties', partyRels);
  return { detail: `${added} leaders added from Wikidata, ${matched} matched curated records, ${superseded} curated terms closed, ${history.rels.length} earlier terms${exits.departures ? `, ${exits.departures} departure${exits.departures === 1 ? '' : 's'}` : ''}`, fetchedAt: r.fetchedAt, stale: r.stale };
}

export function findParty(name: string, countryId: string) {
  const want = normName(name.replace(/\s*\(.*\)$/, ''));
  for (const r of relsOfType(countryId, 'party_in', 'in')) {
    const p = getEntity(r.from); if (!p) continue;
    if ([p.name, p.name.replace(/\s*\(.*\)$/, ''), ...(p.aliases || [])].some((n) => normName(n) === want)) return p.id;
  }
  return undefined;
}

// ───────────────────────── Conflicts ─────────────────────────
async function loadConflicts(): Promise<LoadResult> {
  const r = await conflicts();
  retrieved = r.fetchedAt;
  const rels: NewRel[] = []; const seen = new Set<string>();
  for (const c of r.data.rows) {
    const id = `event:conflict-${c.slug}`;
    if (seen.has(id)) continue; seen.add(id);
    const def = INTENSITY[c.intensity];
    const latest = c.yearly.at(-1);
    const url = c.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(c.article.replace(/ /g, '_'))}` : r.data.url;
    upsertEntity({
      id, type: 'event', name: c.name, depth: 'baseline', aliases: c.article && c.article !== c.name ? [c.article] : [],
      summary: `${def.label} — ${def.deaths} — according to Wikipedia’s List of ongoing armed conflicts${c.start ? `; began ${c.start}` : ''}. Fighting located in ${c.locations.map((l) => l.name).join(', ')}.${c.subConflicts.length ? ` Includes: ${c.subConflicts.slice(0, 6).join('; ')}.` : ''}`,
      facts: [
        fct('Intensity', `${def.label} (${def.deaths})`, 'wikipedia-conflicts', 'community'),
        ...(c.start ? [fct('Began', c.start, 'wikipedia-conflicts', 'community')] : []),
        ...c.yearly.map((y) => fct(`Combat-related deaths, ${y.year}`, y.deaths, 'wikipedia-conflicts', 'estimate', { period: y.year, note: 'As tabulated on Wikipedia from ACLED/UCDP and other cited sources; the current year is year-to-date.' })),
        ...(c.cumulative ? [fct('Cumulative deaths', c.cumulative, 'wikipedia-conflicts', 'estimate')] : []),
        fct('Locations', c.locations.map((l) => l.name).join(', '), 'wikipedia-conflicts', 'community'),
      ],
      attrs: { category: 'conflict', status: 'ongoing', intensity: c.intensity, date: c.start, startYear: c.start, url, latestDeaths: latest, yearly: c.yearly, subConflicts: c.subConflicts, continent: c.continent, origin: 'wikipedia' },
      sources: ['wikipedia-conflicts'],
    } as Entity);
    for (const l of c.locations) if (l.id) rels.push({ from: id, to: l.id, type: 'affects', role: 'Location of fighting', sourceId: 'wikipedia-conflicts' });
  }
  for (const e of entities.values()) if (e.id.startsWith('event:conflict-') && e.attrs?.status === 'ongoing' && !seen.has(e.id)) e.attrs = { ...e.attrs, status: 'no longer listed' };
  setLiveRels('wp-conflicts', rels);
  emitNew('conflicts', r.data.rows.map((c): Change => ({
    key: `conflict:${c.slug}:${c.intensity}`, kind: 'conflict', entityIds: [`event:conflict-${c.slug}`, ...c.locations.map((l) => l.id).filter(Boolean) as string[]],
    title: `${c.name}: now listed as ${INTENSITY[c.intensity].label.toLowerCase()} (${INTENSITY[c.intensity].deaths})`, detail: 'Wikipedia’s List of ongoing armed conflicts (citing ACLED, UCDP and others).',
    url: c.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(c.article.replace(/ /g, '_'))}` : r.data.url, sourceId: 'wikipedia-conflicts', quality: 'community',
    importance: INTENSITY[c.intensity].rank + 3, at: new Date().toISOString(),
  })));
  return { detail: `${seen.size} conflicts`, fetchedAt: r.fetchedAt, stale: r.stale };
}

// ───────────────────────── Elections ─────────────────────────
async function loadElections(): Promise<LoadResult> {
  const y = new Date().getFullYear();
  const cals = await Promise.allSettled([electionCalendar(y), electionCalendar(y + 1)]);
  const done = cals.flatMap((c) => (c.status === 'fulfilled' ? [c.value] : []));
  const rows = done.flatMap((c) => c.data.rows);
  if (!rows.length) throw new Error((cals[0] as PromiseRejectedResult).reason?.message || 'No election calendar');
  const fetchedAt = done.map((c) => c.fetchedAt).sort()[0];
  retrieved = fetchedAt;
  const curatedElections = [...entities.values()].filter((e) => e.type === 'event' && e.attrs?.category === 'election' && e.attrs?.origin !== 'wikipedia');
  const rels: NewRel[] = []; let n = 0;
  for (const row of rows) {
    if (!row.countryId) continue;
    const near = (d: string) => Math.abs(Date.parse(d) - Date.parse(row.date)) <= 5 * 86400_000;
    if (curatedElections.some((e) => near(String(e.attrs?.date)) && relsOfType(e.id, 'affects', 'out').some((x) => x.to === row.countryId))) continue;
    const iso = row.countryId.split(':')[1];
    const id = `event:el-${row.date}-${iso.toLowerCase()}-${slugify(row.office).slice(0, 40)}`;
    const country = getEntity(row.countryId)!;
    const name = row.article && /^\d{4} /.test(row.article) ? row.article : `${row.year} ${country.name} election — ${row.office}`;
    const end = row.endDate || row.date;
    const status = end < today() ? 'outcome-not-recorded' : 'scheduled';
    const url = row.article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(row.article.replace(/ /g, '_'))}` : `https://en.wikipedia.org/wiki/${row.year}_national_electoral_calendar`;
    upsertEntity({
      id, type: 'event', name, depth: 'baseline',
      summary: `${row.office} — ${country.name}, ${fmtDay(row.date)}${row.endDate ? ` to ${fmtDay(row.endDate)}` : ''}. From Wikipedia’s ${row.year} national electoral calendar; dates can move. Candidates and results are read from the election’s own Wikipedia article and cross-checked with trusted news.`,
      facts: [fct('Date', row.endDate ? `${row.date} – ${row.endDate}` : row.date, 'wikipedia-elections', 'community'), fct('Category', 'election', 'wikipedia-elections', 'community'), fct('Office / body', row.office, 'wikipedia-elections', 'community'), fct('Status', status.replace(/-/g, ' '), 'wikipedia-elections', 'community'), fct('Location', country.name, 'wikipedia-elections', 'community')],
      attrs: { date: row.date, endDate: row.endDate, category: 'election', status, office: row.office, url, origin: 'wikipedia' }, sources: ['wikipedia-elections'],
    } as Entity);
    rels.push({ from: id, to: row.countryId, type: 'affects', sourceId: 'wikipedia-elections' });
    n++;
  }
  setLiveRels('wp-elections', rels);
  // A calendar that failed outright counts as stale too: part of the list is missing.
  return { detail: `${n} national elections (${y}–${y + 1})${done.length < cals.length ? ' — one calendar unavailable' : ''}`, fetchedAt, stale: done.some((c) => c.stale) || done.length < cals.length };
}

// ───────────────────────── Event status by date ─────────────────────────
/** Scheduled events whose date has passed become "outcome not recorded" (curated and live alike),
 *  so nothing in the past still reads "scheduled". Runs at start-up and with every refresh. */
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

// ───────────────────────── Orchestration ─────────────────────────
let running: Promise<LiveRun> | null = null;
let stepsOverride: [string, string, () => Promise<LoadResult>][] | null = null;
/** What one pass of the chain found: steps that worked, failed or only had an older copy, and the
 *  retrieval time of the oldest copy used. */
export interface LiveRun { ok: number; failed: number; stale: number; fetchedAt?: string; detail: string; }
/** When the live-data chain will be tried again after a failed or stale run (undefined if not): the
 *  scheduler's retry time for the 'live-data' job. */
export const liveRetryAt = () => jobStatus('live-data')?.retryAt;
/** One pass of the chain: Congress, leaders, mayors, conflicts, elections, local elections and
 *  election results, in that order (which loader creates a person first decides the person's id).
 *  Run by the 'live-data' job; a run already under way is joined. */
export function refreshLiveData(): Promise<LiveRun> {
  if (running) return running;
  running = (async () => {
    const details = async (): Promise<LoadResult> => ({ detail: await refreshElectionDetails(), fetchedAt: new Date().toISOString(), stale: false });
    const steps: [string, string, () => Promise<LoadResult>][] = stepsOverride || [['congress', 'congress-legislators', loadCongress], ['leaders', 'wikidata', loadLeaders], ['mayors', 'wikidata-local', loadMayors],
      ['conflicts', 'wikipedia-conflicts', loadConflicts], ['elections', 'wikipedia-elections', loadElections], ['local-elections', 'wikipedia-election-results', loadLocalElections], ['election-results', 'wikipedia-election-results', details]];
    let ok = 0, failed = 0, stale = 0; let oldest: string | undefined;
    for (const [name, sourceId, fn] of steps) {
      retrieved = '';
      try { const r = await fn(); liveStatus[name] = { ok: true, at: new Date().toISOString(), ...r, sourceId }; ok++; if (r.stale) stale++; if (r.fetchedAt && (!oldest || r.fetchedAt < oldest)) oldest = r.fetchedAt; }
      catch (e: any) { liveStatus[name] = { ok: false, at: new Date().toISOString(), detail: e.message, fetchedAt: liveStatus[name]?.fetchedAt, sourceId }; failed++; console.warn(`[live] ${name} failed: ${e.message}`); }
    }
    retrieved = '';
    if (failed || stale) console.warn(`[live] ${failed} step(s) failed and ${stale} used an older copy: the scheduler tries again soon`);
    normalizeEventStatus();
    console.log(`[live] ${Object.entries(liveStatus).filter(([k]) => steps.some(([n]) => n === k)).map(([k, v]) => `${k}: ${v.ok ? v.detail + (v.stale ? ' (STALE copy)' : '') : 'FAILED'}`).join(' · ')}`);
    for (const fn of listeners) { try { fn({ ok, failed }); } catch (e: any) { console.warn('[live] listener failed:', e.message); } }
    const parts = steps.map(([n]) => n);
    return { ok, failed, stale, fetchedAt: oldest, detail: `${ok} of ${parts.length} steps loaded${failed ? `, ${failed} failed` : ''}${stale ? `, ${stale} on an older copy` : ''} (${parts.join(', ')})` };
  })().finally(() => { running = null; });
  return running;
}
/** For tests: steps that stand in for the real loaders. */
export const _liveTest = {
  steps: (s: [string, string, () => Promise<LoadResult>][] | null) => { stepsOverride = s; },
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
export function startLiveData() {
  normalizeEventStatus();
  // Wikidata and Wikipedia change all the time; the lists it reads are re-read every 12 hours. A step
  // that failed or only had an older copy makes the run not fresh, so the scheduler tries again soon.
  registerJob({
    id: 'live-data', label: 'Leaders, Congress, mayors, conflicts and elections', group: 'politics', everyMs: 12 * 3600_000, firstDelayMs: 300, priority: 1,
    sourceIds: ['congress-legislators', 'wikidata', 'wikidata-local', 'wikipedia-conflicts', 'wikipedia-elections', 'wikipedia-election-results'],
    rhythm: 'community-edited lists that change any day',
    run: async () => {
      const r = await refreshLiveData();
      const sig = liveSignature(); const changed = sig !== kvGet<string | null>('live:signature', null); kvSet('live:signature', sig);
      return { detail: r.detail, fresh: r.failed === 0 && r.stale === 0, fetchedAt: r.fetchedAt, changed };
    },
  });
}
