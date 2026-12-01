// The hand-checked political records, checked every day against live sources (connector
// 'curated-politics'). The curated dataset (server/data/curated.ts) names party leaders, ministers,
// congressional leaders, organisation heads and governing parties as they were in the month it calls
// AS_OF; each of them is compared here with a source that keeps changing:
//   • party leaders with the party's "chairperson" statements on Wikidata (P488, with their dates);
//   • ministers and other officeholders with the person's own "position held" record (P39) and the
//     office's current holder;
//   • US congressional leaders with leadership_roles in the congress-legislators list;
//   • heads of organisations with the organisation-leader links the Wikidata connector loads;
//   • governing parties with the party of the current head of government.
// A successor who took office after the records were checked closes the curated link (its end date,
// a note naming the successor and the source, a 'leader' change); a term the source ends with no
// successor yet is closed the same way; anything else is a "verify" note and an audit warning that
// names the fact and the source that disagrees. Neither side is changed silently. The module also adds
// the audit checks for hand-kept facts that expire: ratings older than 12 months, the list of curated
// events running out, and country codes Wikidata has that the country list lacks.
import { cached, requireRows, type CacheOpts } from '../cache.js';
import { registerConnector, onConnectorRun } from './connectors.js';
import { sparql, qidOf, countryCodeGaps } from './wikidata.js';
import { entities, getEntity, relsOfType, listByType, normName, currentRels } from '../graph.js';
import { AS_OF, AS_OF_TEXT, VERIFIED_THROUGH } from '../data/curated.js';
import { emitNew, type Change } from '../changes.js';
import { registerAuditCheck, CATEGORY_LABEL, type Issue } from '../consistency.js';
import { congressData, onLiveRefresh, seenKeys } from '../augment.js';
import { runJobSoon, type JobContext } from '../schedule.js';
import type { Entity, Relationship } from '../../shared/types.js';

const today = () => new Date().toISOString().slice(0, 10);
const fmtDay = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined);
const val = (b: any, k: string): string | undefined => b?.[k]?.value;
const wdUrl = (q: string) => `https://www.wikidata.org/wiki/${q}`;
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const inForce = (s: { start?: string; end?: string }, d = today()) => (!s.start || s.start <= d) && (!s.end || s.end > d);
const slug = (s: string) => normName(s).replace(/\s+/g, '-').slice(0, 50);

CATEGORY_LABEL['stale-rating'] ||= 'Credit rating not checked for more than 12 months';
CATEGORY_LABEL['country-code-gap'] ||= 'Country code on Wikidata missing from the country list';

// ───────────────────────── What is checked ─────────────────────────
/** A curated link that can be checked: party leaders, officeholders, organisation heads. */
interface Checked { rel: Relationship; person: Entity; place: Entity; kind: 'party' | 'office' | 'congress' | 'igo'; }
const CONGRESS_ROLE = /^(speaker of the house|(senate|house) (majority|minority) (leader|whip)|president pro tempore)/i;
/** The congress-legislators title for a curated role ("Speaker of the House of Representatives" → "speaker of the house"). */
export const leadershipTitle = (role: string) => normName(role).replace(/\bof representatives\b/, '').replace(/\s+/g, ' ').trim();
function curatedLinks(): Checked[] {
  const out: Checked[] = [];
  for (const rel of [...relsOfType_all('leads'), ...relsOfType_all('holds_office')]) {
    // A link this connector closed is checked again each run (its note and the count stay as they were).
    if (rel.origin || (rel.validTo && rel.data?.closedBy !== 'curated-politics')) continue;
    const person = getEntity(rel.from); const place = getEntity(rel.to);
    if (!person || person.type !== 'person' || !place) continue;
    if (/^U\.S\. (Senator|Representative)|Delegate|Resident Commissioner/i.test(rel.role || '')) continue; // the Congress list itself keeps these current
    const kind = rel.type === 'leads' ? (place.type === 'party' ? 'party' : place.type === 'igo' ? 'igo' : null) : CONGRESS_ROLE.test(leadershipTitle(rel.role || '')) ? 'congress' : 'office';
    if (kind) out.push({ rel, person, place, kind });
  }
  return out;
}
const relsOfType_all = (type: 'leads' | 'holds_office') => [...entities.values()].flatMap((e) => (e.type === 'person' ? relsOfType(e.id, type, 'out') : []));

// ───────────────────────── Reading Wikidata ─────────────────────────
export interface PartyLeader { party: string; person: string; name: string; start?: string; end?: string; preferred: boolean; }
export interface Position { person: string; office: string; label: string; start?: string; end?: string; }
export interface PoliticsData {
  /** curated party id → Wikidata item */ parties: Record<string, string>;
  /** curated person id → Wikidata item */ people: Record<string, string>;
  leaders: PartyLeader[]; positions: Position[];
  /** Holders, today, of offices whose curated term the person's record ends. */ holders: Position[];
}
const values = (l: string[]) => l.filter((q) => /^Q\d+$/.test(q)).map((q) => `wd:${q}`).join(' ');
/** Parties' and people's Wikidata items (theirs when the web knows it, else by English name: a party
 *  of the same country, a human with the most Wikipedia articles), the parties' leaders (P488) and the
 *  people's positions (P39), with dates; then the current holders of positions whose curated term ended. */
async function readPolitics(checked: Checked[]): Promise<PoliticsData> {
  const parties: Record<string, string> = {}; const people: Record<string, string> = {};
  const partyList = [...new Map(checked.filter((c) => c.kind === 'party').map((c) => [c.place.id, c.place])).values()];
  const countryOf = (p: Entity) => { let c = p.parentId ? getEntity(p.parentId) : undefined; while (c && c.type !== 'country') c = c.parentId ? getEntity(c.parentId) : undefined; return c?.iso3; };
  for (const p of partyList) if (p.attrs?.wikidata) parties[p.id] = p.attrs.wikidata;
  const byName = partyList.filter((p) => !parties[p.id] && countryOf(p)).flatMap((p) => [p.name, p.name.replace(/\s*\(.*\)$/, ''), ...(p.aliases || [])].filter((n) => n.length > 2).map((n) => `("${p.id}" "${esc(n)}"@en "${countryOf(p)}")`));
  if (byName.length) {
    const best = new Map<string, { q: string; sl: number }>();
    for (const r of await sparql(`SELECT ?id ?party ?sl WHERE { VALUES (?id ?name ?iso) { ${[...new Set(byName)].join(' ')} } ?party rdfs:label|skos:altLabel ?name ; wdt:P17/wdt:P298 ?iso ; wdt:P31/wdt:P279* wd:Q7278 ; wikibase:sitelinks ?sl . }`)) {
      const id = val(r, 'id')!; const q = qidOf(val(r, 'party'))!; const sl = Number(val(r, 'sl')) || 0;
      if (!best.get(id) || sl > best.get(id)!.sl) best.set(id, { q, sl });
    }
    for (const [id, b] of best) parties[id] = b.q;
  }
  const personList = [...new Map(checked.filter((c) => c.kind === 'office' || c.kind === 'party').map((c) => [c.person.id, c.person])).values()];
  for (const p of personList) if (p.attrs?.wikidata) people[p.id] = p.attrs.wikidata;
  const namesOf = personList.filter((p) => !people[p.id]).map((p) => `("${p.id}" "${esc(p.name)}"@en)`);
  if (namesOf.length) {
    const best = new Map<string, { q: string; sl: number }>();
    for (const r of await sparql(`SELECT ?id ?person ?sl WHERE { VALUES (?id ?name) { ${namesOf.join(' ')} } ?person rdfs:label ?name ; wdt:P31 wd:Q5 ; wikibase:sitelinks ?sl . }`)) {
      const id = val(r, 'id')!; const q = qidOf(val(r, 'person'))!; const sl = Number(val(r, 'sl')) || 0;
      if (!best.get(id) || sl > best.get(id)!.sl) best.set(id, { q, sl });
    }
    for (const [id, b] of best) people[id] = b.q;
  }
  const leaders: PartyLeader[] = Object.values(parties).length ? (await sparql(`SELECT ?party ?person ?name ?start ?end ?rank WHERE { VALUES ?party { ${values(Object.values(parties))} } ?party p:P488 ?st . ?st ps:P488 ?person ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } OPTIONAL { ?person rdfs:label ?name FILTER(LANG(?name)="en") } }`))
    .map((r) => ({ party: qidOf(val(r, 'party'))!, person: qidOf(val(r, 'person'))!, name: val(r, 'name') || qidOf(val(r, 'person'))!, start: day(val(r, 'start')), end: day(val(r, 'end')), preferred: /PreferredRank$/.test(val(r, 'rank') || '') })) : [];
  const positions: Position[] = Object.values(people).length ? (await sparql(`SELECT ?person ?office ?label ?start ?end WHERE { VALUES ?person { ${values(Object.values(people))} } ?person p:P39 ?st . ?st ps:P39 ?office ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } ?office rdfs:label ?label FILTER(LANG(?label)="en") }`))
    .map((r) => ({ person: qidOf(val(r, 'person'))!, office: qidOf(val(r, 'office'))!, label: val(r, 'label')!, start: day(val(r, 'start')), end: day(val(r, 'end')) })) : [];
  // Offices of curated terms the person's own record ends: who holds them now.
  const ended = new Set<string>();
  for (const c of checked.filter((x) => x.kind === 'office')) {
    const q = people[c.person.id]; if (!q) continue;
    const mine = positions.filter((p) => p.person === q && roleMatches(c.rel.role || '', p.label));
    if (mine.length && !mine.some((p) => inForce(p)) && mine.every((p) => p.end)) for (const p of mine) ended.add(p.office);
  }
  const holders: Position[] = ended.size ? (await sparql(`SELECT ?office ?holder ?name ?start ?end WHERE { VALUES ?office { ${values([...ended])} } ?holder p:P39 ?st . ?st ps:P39 ?office ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } FILTER(!BOUND(?end) || (isLiteral(?end) && ?end > NOW())) ?holder rdfs:label ?name FILTER(LANG(?name)="en") }`))
    .map((r) => ({ person: qidOf(val(r, 'holder'))!, office: qidOf(val(r, 'office'))!, label: val(r, 'name')!, start: day(val(r, 'start')), end: day(val(r, 'end')) })) : [];
  return { parties, people, leaders, positions, holders };
}
async function politicsData(checked: Checked[], opts: CacheOpts) {
  return cached('wd:curated-politics:v1', 24 * 3600, async () => {
    const d = await readPolitics(checked);
    requireRows(d.leaders, 3, 'Party leaders on Wikidata'); // the parties were found and have leaders
    return d;
  }, opts);
}

/** Does a curated role name this office? Every significant word of the role (or of one of its parts,
 *  "Vice-Chancellor and Minister of Finance") appears in the office's name, and the name adds no word
 *  that makes it another office: "Shadow Chancellor of the Exchequer" (an undated statement on Rachel
 *  Reeves's record) is not the Chancellor, nor "Deputy Prime Minister" the Prime Minister. */
const STOP = new Set(['of', 'the', 'and', 'for', 'de', 'la']);
const OTHER_OFFICE = new Set(['shadow', 'deputy', 'vice', 'assistant', 'junior', 'under', 'acting', 'former', 'associate', 'parliamentary']);
export function roleMatches(role: string, label: string) {
  const words = (s: string) => normName(s).split(/[\s-]+/).filter((w) => w.length > 1 && !STOP.has(w));
  const have = words(label);
  return role.split(/\s+and\s+/i).some((part) => {
    const w = words(part);
    return w.length > 0 && w.every((x) => have.includes(x)) && !have.some((x) => OTHER_OFFICE.has(x) && !w.includes(x));
  });
}

// ───────────────────────── Reconciling ─────────────────────────
export interface Finding { link: Checked; status: 'confirmed' | 'closed' | 'verify'; text: string; successor?: { name: string; start?: string; id?: string }; end?: string; sourceId: string; url?: string;
  /** A term this connector had closed that the source lists again: the end it had (the link is open again). */ reopenedFrom?: string; readAt?: string; }
const samePerson = (p: Entity, name: string) => [p.name, ...(p.aliases || [])].some((n) => normName(n) === normName(name));
/** Close a curated link: its end, a note naming the source and the successor, the person flagged. The
 *  link's own note and the person's earlier flag are kept, for a source that takes the closure back. */
function close(c: Checked, end: string, note: string, staleNote: string) {
  const first = c.rel.data?.closedBy !== 'curated-politics';
  c.rel.data = { ...(c.rel.data || {}), closedBy: 'curated-politics', staleNote, ...(first ? { noteBefore: c.rel.note, staleNoteBefore: c.person.attrs?.staleNote } : {}) };
  c.rel.validTo = end; c.rel.note = note;
  c.person.attrs = { ...(c.person.attrs || {}), staleNote };
}
/** The source lists again a term this connector closed (an edit reverted, a record corrected): the link
 *  is open again, with its own note back and the person's flag removed. Returns the end it had. */
function reopen(c: Checked): string | undefined {
  const d = c.rel.data; if (d?.closedBy !== 'curated-politics' || !c.rel.validTo) return undefined;
  const end = c.rel.validTo;
  const { closedBy: _c, noteBefore, staleNote, staleNoteBefore, ...rest } = d;
  c.rel.validTo = undefined; c.rel.note = noteBefore; c.rel.data = Object.keys(rest).length ? rest : undefined;
  if (c.person.attrs?.staleNote === staleNote) { const { staleNote: _s, ...a } = c.person.attrs!; c.person.attrs = staleNoteBefore ? { ...a, staleNote: staleNoteBefore } : a; }
  return end;
}
/** One pass over the curated links against the data read (and the graph's live links). Mutates the
 *  links it closes; returns what it found about each. */
export function reconcile(d: PoliticsData, seats: any[] | null, fetchedAt: string | { wikidata?: string; congress?: string }, checked = curatedLinks()): Finding[] {
  const out: Finding[] = []; const t = today();
  // Each note gives the retrieval time of the source it rests on.
  const at = typeof fetchedAt === 'string' ? { wikidata: fetchedAt, congress: fetchedAt } : fetchedAt;
  const readOf = (iso?: string) => (iso ? `read ${iso.slice(0, 16).replace('T', ' ')} UTC` : 'retrieval time not known');
  const read = readOf(at.wikidata), readCongress = readOf(at.congress);
  for (const c of checked) {
    const role = c.rel.role || 'leader';
    if (c.kind === 'party') {
      const q = d.parties[c.place.id]; if (!q) continue;
      const all = d.leaders.filter((l) => l.party === q);
      const now = all.filter((l) => inForce(l, t));
      const mine = all.filter((l) => samePerson(c.person, l.name) || l.person === d.people[c.person.id]);
      const url = wdUrl(q);
      if (now.some((l) => mine.includes(l))) {
        const others = now.filter((l) => !mine.includes(l)); const back = reopen(c);
        out.push({ link: c, ...(back ? { reopenedFrom: back, readAt: at.wikidata } : {}), status: others.length && !/co-?leader/i.test(role) ? 'verify' : 'confirmed', text: others.length && !/co-?leader/i.test(role) ? `${c.place.name}: Wikidata lists ${now.map((l) => `${l.name}${l.start ? ` (since ${fmtDay(l.start)})` : ''}`).join(' and ')} as leading the party (${read}); the hand-checked record names ${c.person.name} alone. Verify with the party.` : `${c.person.name} confirmed as ${role} of ${c.place.name} by Wikidata (${read}).`, sourceId: 'wikidata', url });
        continue;
      }
      const after = now.filter((l) => l.start && l.start > VERIFIED_THROUGH).sort((a, b) => (b.preferred ? 1 : 0) - (a.preferred ? 1 : 0) || (b.start || '').localeCompare(a.start || ''));
      const myEnd = mine.map((l) => l.end).filter((e): e is string => !!e && e <= t).sort().at(-1);
      if (after.length) {
        const s = after[0];
        const note = `Term end inferred from Wikidata, which records ${s.name} leading ${c.place.name} from ${fmtDay(s.start)} — after this entry was verified (${AS_OF_TEXT}); ${read}.`;
        close(c, myEnd && myEnd <= s.start! ? myEnd : s.start!, note, `Wikidata records ${s.name} as ${role.toLowerCase()} of ${c.place.name} since ${fmtDay(s.start)}. This profile was last verified in ${AS_OF_TEXT}.`);
        out.push({ link: c, status: 'closed', text: note, successor: { name: s.name, start: s.start }, end: c.rel.validTo, sourceId: 'wikidata', url });
      } else if (myEnd && myEnd > VERIFIED_THROUGH) {
        const note = `Term end inferred from Wikidata, which records ${c.person.name}’s term as ${role.toLowerCase()} of ${c.place.name} ending on ${fmtDay(myEnd)}; no successor is recorded yet (${read}).`;
        close(c, myEnd, note, `Wikidata records this person’s term as ${role.toLowerCase()} of ${c.place.name} ending on ${fmtDay(myEnd)}. This profile was last verified in ${AS_OF_TEXT}.`);
        out.push({ link: c, status: 'closed', text: note, end: myEnd, sourceId: 'wikidata', url });
      } else if (now.length) {
        out.push({ link: c, status: 'verify', text: `${c.place.name}: Wikidata lists ${now.map((l) => `${l.name}${l.start ? ` (since ${fmtDay(l.start)})` : ''}`).join(' and ')} as leading the party (${read}); the hand-checked record (${AS_OF_TEXT}) names ${c.person.name}. Verify with the party.`, sourceId: 'wikidata', url });
      }
    } else if (c.kind === 'office') {
      const q = d.people[c.person.id]; if (!q) continue;
      const mine = d.positions.filter((p) => p.person === q && roleMatches(role, p.label));
      if (!mine.length) continue; // the record does not list this office: nothing to compare
      const url = wdUrl(q);
      if (mine.some((p) => inForce(p, t))) { const back = reopen(c); out.push({ link: c, ...(back ? { reopenedFrom: back, readAt: at.wikidata } : {}), status: 'confirmed', text: `${c.person.name} confirmed as ${role} by Wikidata (${read}).`, sourceId: 'wikidata', url }); continue; }
      const end = mine.map((p) => p.end).filter((e): e is string => !!e).sort().at(-1);
      if (!end || end > t || !mine.every((p) => p.end)) continue;
      const offices = new Set(mine.map((p) => p.office));
      const succ = d.holders.filter((h) => offices.has(h.office) && h.person !== q && inForce(h, t)).sort((a, b) => (b.start || '').localeCompare(a.start || ''))[0];
      if (end > VERIFIED_THROUGH) {
        const note = `Term end inferred from Wikidata, which records ${c.person.name}’s term as ${role} ending on ${fmtDay(end)}${succ ? `; ${succ.label} holds the office${succ.start ? ` since ${fmtDay(succ.start)}` : ''}` : '; no successor is recorded yet'} — after this entry was verified (${AS_OF_TEXT}); ${read}.`;
        close(c, end, note, `Wikidata records this person’s term as ${role} ending on ${fmtDay(end)}. This profile was last verified in ${AS_OF_TEXT}.`);
        out.push({ link: c, status: 'closed', text: note, end, successor: succ ? { name: succ.label, start: succ.start } : undefined, sourceId: 'wikidata', url });
      } else out.push({ link: c, status: 'verify', text: `${c.person.name}: Wikidata records the term as ${role} ending on ${fmtDay(end)}, before the hand-checked record (${AS_OF_TEXT}) still listing it (${read}). Verify with an official source.`, sourceId: 'wikidata', url });
    } else if (c.kind === 'congress' && seats) {
      const want = leadershipTitle(role);
      const holders = seats.flatMap((p: any) => (p.leadership_roles || []).filter((r: any) => leadershipTitle(r.title || '') === want && inForce({ start: r.start, end: r.end }, t)).map((r: any) => ({ name: p.name?.official_full || `${p.name?.first} ${p.name?.last}`, names: [p.name?.official_full, `${p.name?.first} ${p.name?.last}`, p.name?.nickname ? `${p.name.nickname} ${p.name.last}` : ''].filter(Boolean) as string[], start: r.start as string })));
      if (!holders.length) continue;
      const url = 'https://github.com/unitedstates/congress-legislators';
      if (holders.some((h) => h.names.some((n: string) => samePerson(c.person, n)))) { const back = reopen(c); out.push({ link: c, ...(back ? { reopenedFrom: back, readAt: at.congress } : {}), status: 'confirmed', text: `${c.person.name} confirmed as ${role} by the congress-legislators list (${readCongress}).`, sourceId: 'congress-legislators', url }); continue; }
      const s = holders.sort((a, b) => b.start.localeCompare(a.start))[0];
      if (s.start > VERIFIED_THROUGH) {
        const note = `Term end inferred from the congress-legislators list, which records ${s.name} as ${role} from ${fmtDay(s.start)} — after this entry was verified (${AS_OF_TEXT}); ${readCongress}.`;
        close(c, s.start, note, `The congress-legislators list records ${s.name} as ${role} since ${fmtDay(s.start)}. This profile was last verified in ${AS_OF_TEXT}.`);
        out.push({ link: c, status: 'closed', text: note, successor: { name: s.name, start: s.start }, end: s.start, sourceId: 'congress-legislators', url });
      } else out.push({ link: c, status: 'verify', text: `${role}: the congress-legislators list names ${s.name} (since ${fmtDay(s.start)}); the hand-checked record (${AS_OF_TEXT}) names ${c.person.name} (${readCongress}). Verify with congress.gov.`, sourceId: 'congress-legislators', url });
    } else if (c.kind === 'igo') {
      // The organisation-leader links the Wikidata connector loads (a term announced to end stays until then).
      const live = relsOfType(c.place.id, 'leads', 'in').filter((r) => r.origin === 'wikidata-org-leaders' && !r.validTo);
      if (live.length && live.some((r) => r.from === c.person.id || samePerson(c.person, getEntity(r.from)?.name || ''))) {
        const back = reopen(c);
        if (back) out.push({ link: c, reopenedFrom: back, status: 'confirmed', text: `${c.person.name} is listed again as ${role} of ${c.place.name} by Wikidata.`, sourceId: 'wikidata-orgs', url: c.place.attrs?.wikidata ? wdUrl(c.place.attrs.wikidata) : undefined });
        continue;
      }
      if (!live.length) continue;
      const after = live.filter((r) => r.validFrom && r.validFrom.slice(0, 10) > VERIFIED_THROUGH && roleMatches((r.role || '').split(',')[0], role)).sort((a, b) => (b.validFrom || '').localeCompare(a.validFrom || ''));
      if (!after.length) continue;
      // The connector writes a start on 1 January as its year ("2027"): the day itself is wanted here.
      const s = after[0]; const name = getEntity(s.from)?.name || s.from; const start = /^\d{4}$/.test(s.validFrom!) ? `${s.validFrom}-01-01` : s.validFrom!.slice(0, 10);
      const note = `Term end inferred from Wikidata, which records ${name} as ${role} of ${c.place.name} from ${fmtDay(start)} — after this entry was verified (${AS_OF_TEXT}).`;
      close(c, start, note, `Wikidata records ${name} as ${role} of ${c.place.name} since ${fmtDay(start)}. This profile was last verified in ${AS_OF_TEXT}.`);
      out.push({ link: c, status: 'closed', text: note, successor: { name, start, id: s.from }, end: start, sourceId: 'wikidata-orgs', url: c.place.attrs?.wikidata ? wdUrl(c.place.attrs.wikidata) : undefined });
    }
  }
  return out;
}

/** Governing parties: each curated "governing party" link compared with the party of the head of
 *  government shown now (live, or the hand-checked one). Only a disagreement is returned. */
export function governingChecks(): { country: Entity; text: string }[] {
  const out: { country: Entity; text: string }[] = [];
  for (const c of listByType('country')) {
    const gov = relsOfType(c.id, 'governing_party', 'in').filter((r) => !r.origin && !r.validTo);
    if (!gov.length) continue;
    const hog = currentRels(c.id, 'head_of_government', 'in').map((r) => getEntity(r.from)).filter((x): x is Entity => !!x);
    const parties = new Set(hog.flatMap((p) => relsOfType(p.id, 'belongs_to_party', 'out').map((r) => r.to)));
    if (!hog.length || !parties.size) continue;
    if (gov.some((g) => parties.has(g.from))) continue;
    const names = [...parties].map((id) => getEntity(id)?.name).filter(Boolean).join(', ');
    out.push({ country: c, text: `${c.name}: the head of government shown now (${hog.map((p) => p.name).join(', ')}) belongs to ${names}; the hand-checked record (${AS_OF_TEXT}) lists ${gov.map((g) => getEntity(g.from)?.name).join(', ')} as governing. Verify which party or coalition governs.` });
  }
  return out;
}

// ───────────────────────── The connector ─────────────────────────
let lastFindings: Finding[] = [];
let lastGoverning: { country: Entity; text: string }[] = [];
export const curatedPoliticsStatus = () => ({ findings: lastFindings.map((f) => ({ id: f.link.rel.from, to: f.link.rel.to, role: f.link.rel.role, status: f.status, text: f.text })), governing: lastGoverning.map((g) => ({ id: g.country.id, text: g.text })) });
export async function checkCuratedPolitics(ctx?: JobContext) {
  const checked = curatedLinks();
  const opts: CacheOpts = ctx ? { maxAgeSec: ctx.maxAgeSec, grace: 0 } : {};
  const [wd, cong] = await Promise.allSettled([politicsData(checked, opts), congressData(opts)]);
  if (wd.status === 'rejected' && cong.status === 'rejected') throw new Error(`Wikidata and the Congress list both unavailable: ${String(wd.reason?.message || wd.reason).slice(0, 120)}`);
  const data: PoliticsData = wd.status === 'fulfilled' ? wd.value.data : { parties: {}, people: {}, leaders: [], positions: [], holders: [] };
  const fetchedAt = [wd.status === 'fulfilled' ? wd.value.fetchedAt : undefined, cong.status === 'fulfilled' ? cong.value.fetchedAt : undefined].filter((x): x is string => !!x).sort()[0];
  const stale = wd.status === 'rejected' || cong.status === 'rejected' || (wd.status === 'fulfilled' && wd.value.stale) || (cong.status === 'fulfilled' && cong.value.stale);
  const findings = reconcile(data, cong.status === 'fulfilled' ? cong.value.data : null, { wikidata: wd.status === 'fulfilled' ? wd.value.fetchedAt : undefined, congress: cong.status === 'fulfilled' ? cong.value.fetchedAt : undefined }, checked);
  // Notes on the parties, people and countries concerned (replacing this connector's earlier ones).
  const MARK = '⁣'; // an invisible mark: this connector's notes, replaced on every run
  for (const e of entities.values()) if (e.attrs?.leaderNotes?.some((n: string) => n.endsWith(MARK))) e.attrs = { ...e.attrs, leaderNotes: e.attrs.leaderNotes.filter((n: string) => !n.endsWith(MARK)) };
  const notes = (e: Entity, text: string) => { e.attrs = { ...(e.attrs || {}), leaderNotes: [...(e.attrs?.leaderNotes || []), `${text}${MARK}`] }; };
  for (const f of findings) if (f.status !== 'confirmed') notes(f.link.kind === 'party' ? f.link.place : f.link.person, f.text);
  lastGoverning = governingChecks();
  for (const g of lastGoverning) notes(g.country, g.text);
  lastFindings = findings;
  refreshMemberCounts();
  // Closures are changes ('leader'); the first run is a silent baseline, and "nothing closed" is a real state,
  // but not when a source could not be read (a partial snapshot is never a baseline). A new head of an
  // organisation is announced by the Wikidata connector that loads the link (producer 'org-leaders'):
  // closing the hand-checked term then adds no second announcement of the same event. Judged by what
  // that producer has seen (kept for good), not by its change, which the feed drops after 120 days
  // while this closed link is checked again every day.
  const orgSeen = seenKeys('org-leaders');
  const announcedByOrgs = (f: Finding) => {
    if (f.link.kind !== 'igo' || !f.successor?.id || !f.successor.start) return false;
    const org = f.link.place.attrs?.wikidata; const person = getEntity(f.successor.id)?.attrs?.wikidata;
    return !!org && !!person && !!orgSeen?.has(`orgleader:${org}:${person}:${f.successor.start}`);
  };
  // A closure the source takes back is one change too (importance 5: a correction by the source).
  const reopened: Change[] = findings.filter((f) => f.reopenedFrom).map((f) => ({
    key: `officeholder:reopened:${f.link.kind}:${f.link.place.id}:${slug(f.link.rel.role || '')}:${f.link.person.id}:${f.reopenedFrom}`, kind: 'leader',
    entityIds: [f.link.place.id, f.link.person.id, ...(f.link.place.parentId ? [f.link.place.parentId] : [])],
    title: `${f.link.place.name}: ${f.link.person.name} is listed again as ${f.link.kind === 'party' ? 'its leader' : f.link.rel.role}; the hand-checked term closed on ${fmtDay(f.reopenedFrom)} is open again`,
    detail: `${f.text} The term had been closed on ${fmtDay(f.reopenedFrom)} because the source then recorded another holder or an end; it no longer does. Importance 5: a correction by the source.`,
    url: f.url, sourceId: f.sourceId, quality: f.sourceId === 'congress-legislators' ? 'official' : 'community', importance: 5, at: f.readAt || new Date().toISOString(),
  }));
  const items: Change[] = [...reopened, ...findings.filter((f) => f.status === 'closed' && !announcedByOrgs(f)).map((f) => ({
    key: `officeholder:${f.link.kind}:${f.link.place.id}:${slug(f.link.rel.role || '')}:${f.link.person.id}:${f.end}`, kind: 'leader',
    entityIds: [f.link.place.id, f.link.person.id, ...(f.successor?.id ? [f.successor.id] : []), ...(f.link.place.parentId ? [f.link.place.parentId] : [])],
    title: f.successor ? `${f.link.place.name}: ${f.successor.name} ${f.link.kind === 'party' ? 'leads the party' : `is ${f.link.rel.role}`}${f.successor.start ? ` (since ${fmtDay(f.successor.start)})` : ''}; ${f.link.person.name}’s hand-checked term is closed` : `${f.link.person.name}: term as ${f.link.rel.role} of ${f.link.place.name} ended ${fmtDay(f.end)} (hand-checked term closed)`,
    detail: f.text, url: f.url, sourceId: f.sourceId, quality: f.sourceId === 'congress-legislators' ? 'official' : 'community', importance: f.link.kind === 'party' || f.link.kind === 'congress' ? 6 : 7, at: `${(f.successor?.start || f.end || today())}T00:00:00Z`,
  }) as Change)];
  const r = emitNew('officeholders', items, 5000, { minBaseline: stale ? Infinity : 0 });
  const n = (s: Finding['status']) => findings.filter((f) => f.status === s).length;
  const missing = [wd.status === 'rejected' ? `Wikidata unavailable (${String(wd.reason?.message || wd.reason).slice(0, 80)})` : '', cong.status === 'rejected' ? 'the Congress list unavailable' : ''].filter(Boolean);
  return {
    detail: `${checked.length} hand-checked links compared: ${n('confirmed')} confirmed, ${n('closed')} closed by newer live records, ${n('verify')} to verify${lastGoverning.length ? `, ${lastGoverning.length} governing part${lastGoverning.length === 1 ? 'y' : 'ies'} to verify` : ''}${r.recorded ? `; ${r.recorded} new change${r.recorded === 1 ? '' : 's'}` : ''}${missing.length ? `; ${missing.join('; ')}` : ''}${stale && !missing.length ? '; an older copy was used' : ''}`,
    fetchedAt, stale, counts: { checked: checked.length, confirmed: n('confirmed'), closed: n('closed'), verify: n('verify') },
    // A run brought forward (after a live-data run) keeps the daily rhythm of the source reads.
    nextInMs: fetchedAt ? Math.max(60_000, Date.parse(fetchedAt) + 24 * 3600_000 - Date.now()) : undefined,
  };
}
registerConnector({
  id: 'curated-politics', label: 'Hand-checked politics against live sources', sourceIds: ['wikidata', 'congress-legislators'], everyHours: 24, delaySec: 240,
  provides: 'Party leaders, ministers, congressional leaders, heads of organisations and governing parties from the hand-checked records, compared every day with Wikidata and the Congress list: a newer holder closes the hand-checked term; any other disagreement is marked “verify”',
  run: async (ctx) => { const r = await checkCuratedPolitics(ctx); return { ...r, nextInMs: r.nextInMs && r.nextInMs < 23 * 3600_000 ? r.nextInMs : undefined }; },
});
// After the live-data chain (new heads of government, the Congress list) the comparison runs again,
// from the copies it holds.
onLiveRefresh(() => runJobSoon('curated-politics', 5000));

// ───────────────────────── Member counts from the membership links ─────────────────────────
/** An organisation whose members are links in the web (the hand-checked list, kept current by
 *  Wikidata's membership records) shows the number of those links as its member count, so a country
 *  joining or leaving changes it the day the link does. Organisations whose member-by-member list is
 *  not loaded (the UN, the IMF, the WTO) keep their hand-checked figure. */
const handChecked = new Map<string, number>(); // each organisation's hand-checked member count, as first read
export function refreshMemberCounts() {
  let n = 0;
  for (const e of listByType('igo')) {
    if (e.depth !== 'curated' || e.attrs?.membershipNote || !e.facts) continue;
    const i = e.facts.findIndex((f) => /^(members|country members)$/i.test(f.label));
    if (i < 0) continue;
    if (!handChecked.has(e.id)) { const v = Number(e.facts[i].value); if (!Number.isFinite(v)) continue; handChecked.set(e.id, v); }
    const links = currentRels(e.id, 'member_of', 'in').filter((r) => getEntity(r.from)?.type === 'country');
    if (!links.length) continue;
    const base = handChecked.get(e.id)!;
    const sources = [...new Set(links.flatMap((r) => [r.sourceId, ...(r.alsoIn || [])]).filter(Boolean))];
    e.facts[i] = { ...e.facts[i], value: links.length, note: `Counted by this terminal from the ${links.length} current membership links (sources: ${sources.join(', ')}); the hand-checked figure in ${AS_OF_TEXT} was ${base}.` };
    n++;
  }
  return n;
}
onConnectorRun((id, ok) => { if (ok && id === 'wikidata-organizations') refreshMemberCounts(); });

// ───────────────────────── Audit checks for hand-kept facts that expire ─────────────────────────
const monthsAgo = (d: string, now = new Date()) => { const m = /^(\d{4})-(\d{2})/.exec(d); if (!m) return 0; return (now.getUTCFullYear() - Number(m[1])) * 12 + (now.getUTCMonth() + 1 - Number(m[2])); };
/** Hand-kept credit ratings not checked for more than 12 months. Each carries the month of the agency's
 *  last rating action; the hand-checked records were all checked in the month AS_OF names, so a rating
 *  counts as checked then (an action dated 2011 and confirmed in June 2026 is not stale). The warning
 *  comes once the later of the two is more than a year old. */
export function staleRatings(countries: Entity[], now = new Date()): Issue[] {
  const out: Issue[] = [];
  for (const e of countries) for (const r of e.attrs?.ratings || []) {
    const checked = [String(r.asOf || ''), AS_OF].sort().at(-1)!;
    if (monthsAgo(checked, now) > 12) out.push({ severity: 'warning', category: 'stale-rating', entityId: e.id, message: `${r.agency} rating ${r.rating} (rating action of ${r.asOf}) was last checked in ${AS_OF_TEXT}, more than 12 months ago; confirm the agency’s current rating.` });
  }
  return out;
}
registerAuditCheck((): Issue[] => {
  const issues: Issue[] = [];
  // Credit ratings not checked for more than 12 months.
  issues.push(...staleRatings(listByType('country')));
  // The hand-entered list of one-off events: an audit warning (importance 5 in the feed) 60 days before
  // its last scheduled event, so the profiles never go quiet unnoticed (the calendar adds meetings, decisions and releases).
  const scheduled = listByType('event').filter((e) => e.depth === 'curated' && e.attrs?.status === 'scheduled' && e.attrs?.category !== 'policy' && /^\d{4}-\d{2}-\d{2}/.test(String(e.attrs?.date)));
  const last = scheduled.sort((a, b) => String(b.attrs?.endDate || b.attrs?.date).localeCompare(String(a.attrs?.endDate || a.attrs?.date)))[0];
  const horizon = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
  if (!last) issues.push({ severity: 'warning', category: 'schedule-ending', message: 'The hand-entered list of upcoming one-off events (summits, transitions) has no scheduled event left: add sourced events, or rely on the live calendar and electoral calendars.' });
  else if (String(last.attrs?.endDate || last.attrs?.date) < horizon) issues.push({ severity: 'warning', category: 'schedule-ending', entityId: last.id, message: `The hand-entered list of upcoming one-off events ends with this one on ${last.attrs?.endDate || last.attrs?.date}: add the next sourced events (the live calendar and electoral calendars carry on by themselves).` });
  // Curated links this connector could not confirm, naming the fact and the disagreeing source.
  for (const f of lastFindings.filter((x) => x.status === 'verify')) issues.push({ severity: 'warning', category: 'source-disagreement', entityId: f.link.kind === 'party' ? f.link.place.id : f.link.person.id, relatedIds: [f.link.rel.to, f.link.rel.from], message: f.text });
  for (const g of lastGoverning) issues.push({ severity: 'warning', category: 'source-disagreement', entityId: g.country.id, message: g.text });
  // ISO codes Wikidata gives to existing places that the country list does not have (a new state, a changed code).
  for (const g of countryCodeGaps()) issues.push({ severity: 'warning', category: 'country-code-gap', message: `Wikidata gives ${g.name || g.qid} (${g.qid}, known in ${g.sitelinks} Wikipedias) the ISO 3166-1 code ${g.iso3}, which the country list (world-countries) does not have.` });
  return issues;
});
