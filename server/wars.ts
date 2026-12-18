// Wars & factions: the sides of every war inside Wikipedia's List of ongoing armed conflicts (CC BY-SA),
// read from the infobox of each war's own article; the wars between states; armed groups as profiles;
// and the map's two views of who is fighting ("Who is fighting" and "Sides in one war").
// Each row of the conflict list links to the wars inside it (the "2026 Iran war" sits under
// the "Arab–Israeli/Iran–Israel proxy wars" row). Every linked article's infobox is read:
// the row's own article gives the umbrella's sides; any other linked war that its own
// infobox calls ongoing becomes a theatre with its own sides.
//
// Kept current by its own job ('war-sides', every 3 hours), not by the live-data chain: it asks first
// which of the ~200 articles were edited since they were read (ids and times only, 50 titles a request)
// and downloads the opening section of the edited ones alone (20 a request). What each reading yields is
// kept in the key-value store (`wars:articles`: parsed facts, never the article's text), so after a
// restart every war has its sides again before any request, and a war Wikipedia did not answer for keeps
// its last reading, flagged with its date.
import { getEntity, upsertEntity, setLiveRels, countryIdByName, stub, listByType, relsOfType } from './graph.js';
import { INTENSITY, CONFLICTS_KEY, selection, findInfobox, infoboxTemplateName, parseWarInfo, type ConflictRow, type ConflictList, type Participant, type WarInfo } from './worldEvents.js';
import { liveStatus } from './augment.js';
import { latestRevisions, type WikiPage } from './elections.js';
import { registerLayer } from './mapRegistry.js';
import { fetchJson, heldCopy } from './cache.js';
import { kvGet, kvSet, recordChange, lateChange, type Change } from './changes.js';
import { registerJob, jobStatus, lateSinceOf, type JobContext, type JobResult } from './schedule.js';
import { publishRun } from './live.js';
import { USER_AGENT } from './config.js';
import crypto from 'node:crypto';
import type { Entity, Fact, Relationship } from '../shared/types.js';

type NewRel = Omit<Relationship, 'id' | 'origin'>;
const HOUR = 3600_000, DAY = 24 * HOUR;
const SRC = 'wikipedia-war-sides';
const API = 'https://en.wikipedia.org/w/api.php';
const WP_UA = { 'User-Agent': USER_AGENT };
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fmtDay = (d?: string) => d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtAt = (iso?: string) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'never');
const isoOf = (ms: number) => new Date(ms).toISOString();
/** The permanent link of one revision: the exact text the terminal read. */
const permalink = (title: string, revid: number) => `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(title.replace(/ /g, '_'))}&oldid=${revid}`;

// ───────────────────────── What is kept ─────────────────────────
/** Where a war's sides come from: the article and revision read, when it was read and last found
 *  current; `stale` when it could not be checked or read since, `partial` when its latest revision gave
 *  no sides and those of an earlier one are shown. */
export interface SidesFrom {
  title: string; url: string; revid: number; revisedAt: string; readAt: string; checkedAt: string;
  stale?: string; partial?: string; template?: { title: string; url: string };
}
/** One war article as last read (kv `wars:articles`, by the title the list links): parsed facts, never its text. */
export interface ArticleRecord {
  pageid: number; title: string;            // the final title after redirects
  entityId?: string;                        // set at the first reading; a renamed article keeps it
  revid: number; revisedAt: string;         // the revision read, and its own time
  readAt: string;                           // when that revision was downloaded
  checkedAt: string;                        // the last revision check that found it current
  reader: number;                           // the WAR_READER that produced `info`
  info: WarInfo | null; why?: string;       // null: no usable conflict infobox, and why
  template?: { title: string; revid: number; revisedAt: string };
  problem?: { at: string; text: string };   // the last check or download that failed for it
  /** The latest revision gave no sides (`why`) and `info` is that of an earlier one: which, and the words shown. */
  infoFrom?: { revid: number; revisedAt: string; partial: string };
  /** Its own article called it ongoing at some reading: a war inside a row that ends stays, as ended. */
  everOngoing?: boolean;
  /** The list's row it was last selected under, and when (a record not selected for 30 days is dropped). */
  rowSlug?: string; selectedAt?: string;
}
export const WAR_READER = 2; // raise it when parseWarInfo or selection() changes what a reading yields
const RECORDS_KV = 'wars:articles';
/** A record whose article is no longer linked from the list is kept this long: a link that comes back is not a first reading again. */
const KEEP_UNLINKED_MS = 30 * DAY;
const NO_ARTICLE = 'Wikipedia has no article under this title';
/** Why a listed conflict shows no sides (`attrs.sidesWhy`), when its own article gives none. */
const NOT_READ_YET = 'its Wikipedia article has not been read yet';
const NO_INFOBOX = 'its Wikipedia article has no conflict infobox the terminal can read';
/** When the list first linked each war article (kv `wars:linked`), and since when the job has kept count:
 *  a war first read after a first reading cut short was linked all along, and is not a new war (row 7). */
const LINKED_KV = 'wars:linked';
interface Linked { since: string; titles: Record<string, { first: string; last: string }> }

// ───────────────────────── Sides ─────────────────────────
export interface SideView { index: number; letter: string; participants: (Omit<Participant, 'link' | 'flag' | 'iso3'> & { id: string })[] }
const LETTERS = ['A', 'B', 'C', 'D', 'E'];

/** A fact read from a war's article: its revision's time and the check that last found it current.
 *  (Not augment.ts's `fct`: its retrieval time belongs to the chain's step under way.) */
const fact = (label: string, value: string | number, rec: ArticleRecord): Fact =>
  ({ label, value, sourceId: SRC, quality: 'community', asOf: rec.infoFrom?.revisedAt ?? rec.revisedAt, retrievedAt: rec.checkedAt });

function participantId(p: Participant, newGroups: Map<string, Entity>, war: WarInfo, rec: ArticleRecord) {
  const countryId = (p.iso3 && getEntity(`country:${p.iso3}`) ? `country:${p.iso3}` : undefined) || countryIdByName(p.link || p.name) || (p.flag ? countryIdByName(p.flag) : undefined);
  if (countryId && getEntity(countryId)) return countryId;
  const key = (p.link || p.name).replace(/\s*\(.*?\)\s*$/, '');
  const id = `group:${slugify(key).slice(0, 70)}`;
  if (!getEntity(id) && !newGroups.has(id)) {
    const name = p.link && p.link.length <= 70 ? p.link : p.name;
    newGroups.set(id, {
      id, type: 'group', name, depth: 'baseline', aliases: p.name !== name ? [p.name] : [],
      summary: `Armed group, force or organisation listed as a belligerent in ${war.name} on Wikipedia.`,
      facts: [fact('Listed as a belligerent in', war.name, rec)],
      attrs: { url: `https://en.wikipedia.org/wiki/${encodeURIComponent(key.replace(/ /g, '_'))}`, origin: 'wikipedia' }, sources: [SRC],
    } as Entity);
  }
  return id;
}
/** A reading's sides with every participant resolved to a country or an armed group (created once). */
function sidesOf(w: WarInfo, rec: ArticleRecord): SideView[] {
  const newGroups = new Map<string, Entity>();
  const sides = w.sides.map((s) => ({
    index: s.index, letter: LETTERS[s.index - 1] || String(s.index),
    participants: s.participants.map(({ link, flag, iso3, ...p }) => ({ ...p, id: participantId({ ...p, link, flag, iso3 }, newGroups, w, rec) })),
  }));
  for (const g of newGroups.values()) upsertEntity(g);
  return sides;
}

/** Conflicts older than 15 years whose article covers their whole history (not a "(2023–present)"
 *  phase): their infobox sides can include long-gone states and groups. */
const isLongRunning = (start: string | undefined, title: string, year: number) =>
  !!start && Number(start.slice(0, 4)) < year - 15 && !/\b(19|20)\d\d\s*[–-]\s*(present|(19|20)\d\d)\b/.test(title);

/** "United States, Israel & 5 more vs Iran & Axis of Resistance" */
export function sidesSummary(sides: SideView[]) {
  const name = (s: SideView) => {
    const main = s.participants.filter((p) => p.role === 'main' && !p.former && p.depth === 1).map((p) => getEntity(p.id)?.name || p.name);
    const shown = main.slice(0, 2).join(', ');
    return main.length > 2 ? `${shown} & ${main.length - 2} more` : shown || s.participants[0]?.name || `Side ${s.letter}`;
  };
  return sides.slice(0, 3).map(name).join(' vs ');
}
/** A war between states: at least two sides each have a current, main state belligerent that is not
 *  also listed on another side (rival authorities of one country, e.g. Somalia/Somaliland, don't count).
 *  It works on the stored sides, so the job's changes and the views share one definition. */
export function isInterstate(sides: SideView[]) {
  return interstateSides(sides).length >= 2;
}
/** The sides that make a war one between states: each has a current, main state not listed on another side. */
function interstateSides(sides: SideView[]) {
  const sets = sides.map((s) => new Set(s.participants.filter((p) => p.id.startsWith('country:') && p.role === 'main' && !p.former).map((p) => p.id)));
  return sides.filter((_, i) => [...sets[i]].some((id) => !sets.some((other, j) => j !== i && other.has(id)))).map((s) => s.index);
}

// ───────────────────────── Reading Wikipedia ─────────────────────────
/** Wikipedia refused a request made too fast: a 429, or the gate holding the host back after one. */
const isRefusal = (e: unknown) => /429|rate limit/i.test(String((e as any)?.message || e));
const REFUSED = 'Wikipedia asked the terminal to slow down; more requests in this run would only add to it';
const reasonOf = (e: unknown) => (isRefusal(e) ? REFUSED : String((e as any)?.message || e).split(/(?<=[.!?])\s/)[0].slice(0, 160));

/** The latest revision of each title (ids and times only), 50 titles a request (elections.ts), each
 *  request on its own so that a failed one leaves those already checked. An answer that leaves out a
 *  title asked for was cut short (Wikipedia lists a page it does not have as missing): that request
 *  failed, it does not mean the pages are gone. After a refusal no more requests are made. */
async function checkRevisions(titles: string[]) {
  const revs = new Map<string, WikiPage>(); const failed = new Map<string, string>(); let stop: string | undefined;
  for (let i = 0; i < titles.length; i += 50) {
    const chunk = titles.slice(i, i + 50);
    if (stop) { for (const t of chunk) failed.set(t, stop); continue; }
    try {
      const got = await latestRevisions(chunk);
      if ([...got.values()].some((p) => p.absent)) throw new Error('Wikipedia’s answer left out some of the titles asked for');
      for (const [t, p] of got) revs.set(t, p);
    } catch (e) { const why = reasonOf(e); if (isRefusal(e)) stop = why; for (const t of chunk) failed.set(t, why); }
  }
  return { revs, failed, stop };
}

/** One opening section as Wikipedia gave it. */
export interface Lead { requested: string; title: string; pageid: number; revid: number; revisedAt: string; text: string }
/** The opening section (the text before the first heading: `rvsection=0`) of each title as it is now,
 *  20 titles a request, one request at a time, following `continue`. In `leads`: null when Wikipedia
 *  has no page under the title. The first refused request stops the rest (`stop`): those not read are
 *  in `failed` with the reason. */
export async function readLeads(titles: string[]) {
  const leads = new Map<string, Lead | null>(); const failed = new Map<string, string>(); let stop: string | undefined;
  for (let i = 0; i < titles.length; i += 20) {
    const chunk = titles.slice(i, i + 20);
    if (stop) { for (const t of chunk) failed.set(t, stop); continue; }
    const alias = new Map<string, string>(); const pages = new Map<string, any>(); let error: string | undefined; let cont = '';
    for (let n = 0; n < 10; n++) {
      let j: any;
      try { j = await fetchJson(`${API}?action=query&prop=revisions&rvprop=content|ids|timestamp&rvslots=main&rvsection=0&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(chunk.join('|'))}${cont}`, WP_UA, 60000); }
      catch (e) { error = reasonOf(e); if (isRefusal(e)) stop = REFUSED; break; }
      if (j?.error) { error = String(j.error.info || 'Wikipedia API error').slice(0, 160); break; }
      for (const a of [...(j?.query?.normalized || []), ...(j?.query?.redirects || [])]) alias.set(a.from, a.to);
      for (const p of j?.query?.pages || []) { const had = pages.get(p.title); if (!had || (!had.revisions && p.revisions)) pages.set(p.title, p); }
      if (!j?.continue) break;
      cont = Object.entries(j.continue).map(([k, v]) => `&${k}=${encodeURIComponent(String(v))}`).join('');
    }
    for (const t of chunk) {
      let f = t; for (let k = 0; k < 4 && alias.has(f); k++) f = alias.get(f)!;
      const p = pages.get(f); const rev = p?.revisions?.[0]; const text = rev?.slots?.main?.content ?? rev?.content;
      if (p && (p.missing || p.invalid)) leads.set(t, null);
      else if (p && typeof text === 'string' && rev?.revid) leads.set(t, { requested: t, title: p.title, pageid: Number(p.pageid), revid: Number(rev.revid), revisedAt: String(rev.timestamp), text });
      else failed.set(t, error || 'left out of Wikipedia’s answer');
    }
  }
  return { leads, failed, stop };
}

/** What one opening section gives: the infobox written in it, or the template that holds it. Sides
 *  are never guessed: without an "Infobox military conflict" there are none. */
function parseLead(title: string, text: string): { info?: WarInfo; template?: string } {
  const box = findInfobox(text);
  if (box) return { info: parseWarInfo(title, box) };
  const tpl = infoboxTemplateName(text);
  return tpl ? { template: `Template:${tpl}` } : {};
}

// ───────────────────────── Applying the records ─────────────────────────
const umbrellaOf = (r: ConflictRow) => `event:conflict-${r.slug}`;
const theatreIdOf = (title: string) => `event:conflict-${slugify(title).slice(0, 80)}`;
/** A war as the views show it, from one record. */
export interface WarInUse { title: string; rec: ArticleRecord; row: ConflictRow; id: string; umbrella: boolean; sides: SideView[] }

export function sidesFromOf(rec: ArticleRecord): SidesFrom {
  const revid = rec.infoFrom?.revid ?? rec.revid, revisedAt = rec.infoFrom?.revisedAt ?? rec.revisedAt;
  return {
    title: rec.title, url: permalink(rec.title, revid), revid, revisedAt, readAt: rec.readAt, checkedAt: rec.checkedAt,
    ...(rec.problem ? { stale: rec.problem.text } : {}),
    ...(rec.infoFrom ? { partial: rec.infoFrom.partial } : {}),
    ...(rec.template ? { template: { title: rec.template.title, url: permalink(rec.template.title, rec.template.revid) } } : {}),
  };
}
function relsOf(id: string, sides: SideView[]): NewRel[] {
  const out: NewRel[] = []; const linked = new Set<string>();
  for (const s of sides) for (const p of s.participants) {
    if (linked.has(p.id)) continue;
    linked.add(p.id);
    out.push({ from: p.id, to: id, type: 'fights_in', role: `Side ${s.letter}`, rank: s.index,
      note: [p.role === 'support' ? 'Supporting' : p.role === 'other' ? p.roleLabel : undefined, p.former ? 'Former participant' : undefined, p.note].filter(Boolean).join(' · ') || undefined, sourceId: SRC });
  }
  return out;
}
const placeRels = (id: string, w: WarInfo): NewRel[] => w.places.map((place) => countryIdByName(place)).filter((c): c is string => !!c && !!getEntity(c))
  .map((c) => ({ from: id, to: c, type: 'affects', role: 'Location of fighting', sourceId: SRC }));

/** Every war from every record, read in this run or held, first thing in each run and again after its
 *  reads: the umbrella row's sides, each war inside a row, the armed groups, and one batch of links for
 *  all of them (`setLiveRels` replaces the whole batch: links built only from the wars read in a run
 *  would drop the others'). A war's status follows its own article (ongoing, or ended with the
 *  infobox's status); "no longer listed" only when the list held is complete and no longer links it.
 *  A war whose article could not be read keeps its last reading and its status. */
export function applyRecords(records: Record<string, ArticleRecord>, rows: ConflictRow[], listComplete: boolean, now: number): WarInUse[] {
  const sel = selection(rows);
  const umbrellaIds = new Set(rows.map(umbrellaOf));
  const year = new Date(now).getUTCFullYear();
  const rels: NewRel[] = []; const done = new Set<string>(); const pages = new Set<number>(); const out: WarInUse[] = [];
  for (const [title, row] of sel) {
    const rec = records[title];
    const umbrella = title === row.article;
    const w = rec?.info;
    if (!rec || !w || w.sides.length < 2) {
      // A row whose own article has no conflict infobox (or no longer exists) shows no sides, and says why;
      // one whose article has not been read yet (a first reading cut short) says that.
      const e = umbrella ? getEntity(umbrellaOf(row)) : undefined;
      if (e) {
        const sidesWhy = !rec ? NOT_READ_YET : rec.why || NO_INFOBOX;
        // Sides come only from a record: none held (or one without a conflict infobox), none shown.
        if ((!w && e.attrs?.sides) || e.attrs?.sidesWhy !== sidesWhy) {
          e.attrs = { ...e.attrs, ...(!w ? { sides: undefined, sidesTitle: undefined, sidesUrl: undefined, sidesFrom: undefined } : {}), sidesWhy };
        }
      }
      continue;
    }
    const id = umbrella ? umbrellaOf(row) : rec.entityId || theatreIdOf(rec.title);
    if (pages.has(rec.pageid) || done.has(id) || (!umbrella && umbrellaIds.has(id))) continue;
    if (umbrella && !getEntity(id)) continue;
    // A war inside a row never seen ongoing is not one of the list's wars.
    if (!umbrella && !w.ongoing && !getEntity(id) && !rec.everOngoing) continue;
    pages.add(rec.pageid); done.add(id);
    const sides = sidesOf(w, rec);
    rels.push(...relsOf(id, sides));
    const sidesFrom = sidesFromOf(rec);
    out.push({ title, rec, row, id, umbrella, sides });
    if (umbrella) {
      const e = getEntity(id)!;
      e.attrs = { ...(e.attrs || {}), sides, sidesTitle: w.title, sidesUrl: w.url, sidesFrom, sidesWhy: undefined, longRunning: isLongRunning(row.start || w.start, w.title, year) };
      continue;
    }
    const parent = getEntity(umbrellaOf(row));
    const summary = sidesSummary(sides);
    rels.push(...placeRels(id, w));
    // No timeline: this runs every 3 hours, and upsertEntity appends timelines.
    upsertEntity({
      id, type: 'event', name: w.name || w.title, depth: 'baseline', parentId: parent ? parent.id : undefined,
      aliases: w.title !== w.name ? [w.title] : [],
      summary: `${summary}. Part of ${parent?.name || row.name}, which Wikipedia lists as a ${INTENSITY[row.intensity].label.toLowerCase()} (${INTENSITY[row.intensity].deaths})${w.start ? `. Began ${w.start.length === 10 ? fmtDay(w.start) : w.start}` : ''}.`,
      facts: [
        fact('Sides', summary, rec),
        fact('Status', w.status || (w.ongoing ? 'Ongoing' : 'Not ongoing'), rec),
        ...(w.start ? [fact('Began', w.start, rec)] : []),
        { label: 'Part of', value: parent?.name || row.name, sourceId: 'wikipedia-conflicts', quality: 'community' },
      ],
      attrs: { category: 'conflict', status: w.ongoing ? 'ongoing' : 'ended', kind: 'theatre', intensity: row.intensity, date: w.start?.slice(0, 4), startYear: w.start?.slice(0, 4), startDate: w.start, statusText: w.status,
        url: w.url, sides, parentConflict: parent?.id, longRunning: isLongRunning(w.start, w.title, year), origin: 'wikipedia', sidesFrom },
      sources: [SRC, 'wikipedia-conflicts'],
    } as Entity);
  }
  // Wars held but not linked from the list in use.
  for (const [title, rec] of Object.entries(records)) {
    if (sel.has(title) || !rec.entityId || done.has(rec.entityId)) continue;
    const e = getEntity(rec.entityId); if (!e || e.attrs?.kind !== 'theatre') continue;
    if (listComplete) { if (e.attrs.status === 'ongoing') e.attrs = { ...e.attrs, status: 'no longer listed' }; continue; }
    // A list read with far fewer conflicts than the last (a page being rewritten) says nothing about
    // the wars it leaves out: they stay as they were, links included.
    done.add(e.id);
    rels.push(...relsOf(e.id, e.attrs.sides || []), ...(rec.info ? placeRels(e.id, rec.info) : []));
  }
  setLiveRels('wp-war-sides', rels);
  return out;
}

/** Every war's sides and status, as one fingerprint: a run that leaves it as it was showed nothing new. */
function sidesSignature() {
  const rows: string[] = [];
  for (const e of listByType('event')) if (e.attrs?.category === 'conflict' && e.attrs?.sides) rows.push(`${e.id}|${e.attrs.status}|${JSON.stringify(e.attrs.sides)}`);
  const h = crypto.createHash('sha1'); for (const r of rows.sort()) h.update(`${r}\n`);
  return h.digest('hex');
}

// ───────────────────────── Changes ─────────────────────────
/** One state in a war's confirmed facts, in its strongest role. */
interface StateFact { side: number; role: Participant['role']; roleLabel?: string; former: boolean }
/** A difference seen but not yet confirmed: when it was first seen, the revision of the facts it differs
 *  from, and the revision that showed it. */
interface Pending { firstSeenAt: string; from: { revid: number; at: string }; to: { revid: number; at: string } }
/** A war's confirmed facts (kv `wars:facts`, by `p<pageid>`: Wikipedia's page id stays the same through a
 *  rename, so a renamed article is not a new war). States only: armed groups are shown on every view but
 *  never recorded. A state listed on several sides counts once, in its strongest role. `rev`: the revision
 *  the facts were last taken whole from, "the revision before" of the changes. */
export interface WarFacts {
  reader: number; title: string; name: string; rowSlug: string; entityId: string; firstSeenAt: string;
  ongoing: boolean; interstate: boolean;
  states: Record<string, StateFact>;
  /** Differences seen but not yet confirmed, by difference id ("joined:country:PRK"). */
  pending: Record<string, Pending>;
  rev: { revid: number; at: string };
}
const FACTS_KV = 'wars:facts';
/** A difference is recorded once Wikipedia has shown it for 2 hours: vandalism and edit wars are mostly
 *  reverted within minutes, and a quiet article confirms in one check. */
const CONFIRM_MS = 2 * HOUR;
/** At most this many changes a run, most important first; the others are told in one change. */
const MAX_CHANGES = 12;
/** A war between states first seen inside a row is news when it began at most this long before. */
const NEW_WAR_MS = 60 * DAY;

const ROLE_ORDER: Record<Participant['role'], number> = { main: 0, support: 1, other: 2 };
/** The states of a reading, each once in its strongest role: current before former; main, support, other. */
function statesOf(sides: SideView[]): Record<string, StateFact> {
  const out: Record<string, StateFact> = {};
  for (const s of sides) for (const p of s.participants) {
    if (!p.id.startsWith('country:')) continue;
    const had = out[p.id];
    if (had && (had.former === p.former ? ROLE_ORDER[had.role] <= ROLE_ORDER[p.role] : !had.former)) continue;
    out[p.id] = { side: s.index, role: p.role, ...(p.role === 'other' && p.roleLabel ? { roleLabel: p.roleLabel } : {}), former: p.former };
  }
  return out;
}
/** A war as read in this run, in the terms of its facts. Its revision is the newest of the article's and
 *  its infobox template's: the one that shows what is read. */
interface Reading { states: Record<string, StateFact>; interstate: boolean; ongoing: boolean; rev: { revid: number; at: string } }
function readingOf(w: WarInUse): Reading {
  const t = w.rec.template;
  const rev = t && t.revisedAt > w.rec.revisedAt ? { revid: t.revid, at: t.revisedAt } : { revid: w.rec.revid, at: w.rec.revisedAt };
  return { states: statesOf(w.sides), interstate: isInterstate(w.sides), ongoing: w.rec.info!.ongoing, rev };
}
const factsOf = (w: WarInUse, r: Reading, firstSeenAt: string): WarFacts => ({
  reader: WAR_READER, title: w.rec.title, name: w.rec.info!.name || w.rec.title, rowSlug: w.row.slug, entityId: w.id, firstSeenAt,
  ongoing: r.ongoing, interstate: r.interstate, states: r.states, pending: {}, rev: r.rev,
});

const fighting = (x?: StateFact) => !!x && !x.former && x.role === 'main';
const supporting = (x?: StateFact) => !!x && !x.former && x.role !== 'main';
type DiffKind = 'joined' | 'supports' | 'left' | 'left-support' | 'interstate' | 'ended' | 'rewritten';
interface Diff { id: string; kind: DiffKind; state?: string }
/** Each state whose place differs: newly fighting (or on another side), newly supporting (or under
 *  another label, or no longer fighting but still listed), a fighting or a supporting state marked
 *  former or removed. A former participant added or removed is not news. */
function stateDiffs(f: WarFacts, r: Reading): Diff[] {
  const out: Diff[] = [];
  for (const id of new Set([...Object.keys(f.states), ...Object.keys(r.states)])) {
    const o = f.states[id], n = r.states[id];
    if (fighting(n) && (!fighting(o) || o!.side !== n!.side)) out.push({ id: `joined:${id}`, kind: 'joined', state: id });
    else if (supporting(n) && (!o || o.former || fighting(o) || o.side !== n!.side)) out.push({ id: `supports:${id}`, kind: 'supports', state: id });
    else if (fighting(o) && !fighting(n) && !supporting(n)) out.push({ id: `left:${id}`, kind: 'left', state: id });
    else if (supporting(o) && !fighting(n) && !supporting(n)) out.push({ id: `left-support:${id}`, kind: 'left-support', state: id });
  }
  return out;
}
/** What differs between a war's facts and its reading, as the changes tell it. A war its article no
 *  longer calls ongoing differs only by having ended (told for a war between states); one whose facts say
 *  it had ended and that is ongoing again is taken afresh. More than 4 states at once, or a side losing
 *  more than half of its states (from at least 3), is one rewrite of the box, never a run of departures. */
function diffsOf(f: WarFacts, r: Reading): Diff[] {
  if (!r.ongoing) return f.ongoing && f.interstate ? [{ id: 'ended', kind: 'ended' }] : [];
  if (!f.ongoing) return [];
  const each = stateDiffs(f, r);
  const halved = [...new Set(Object.values(f.states).map((s) => s.side))].some((side) => {
    const had = Object.entries(f.states).filter(([, s]) => !s.former && s.side === side);
    return had.length >= 3 && had.filter(([id]) => { const n = r.states[id]; return !n || n.former || n.side !== side; }).length * 2 > had.length;
  });
  const whole: Diff[] = each.length > 4 || halved ? [{ id: 'rewritten', kind: 'rewritten' }] : each;
  return !f.interstate && r.interstate ? [...whole, { id: 'interstate', kind: 'interstate' }] : whole;
}

// How the changes name things: a state as the terminal shows it; a side by up to two of its current
// fighters (`lead`), or of its states where the change is about states.
type SideParticipant = SideView['participants'][number];
const pName = (p: SideParticipant) => getEntity(p.id)?.name || p.name;
const stateName = (id: string, sides: SideView[]) => getEntity(id)?.name || sides.flatMap((s) => s.participants).find((p) => p.id === id)?.name || id.replace(/^country:/, '');
const fightersOf = (s: SideView | undefined, statesOnly = false) =>
  (s?.participants || []).filter((p) => p.role === 'main' && !p.former && (statesOnly ? p.id.startsWith('country:') : p.depth === 1));
const sideWords = (index: number) => `Side ${LETTERS[index - 1] || index}`;
function lead(sides: SideView[], index: number, statesOnly = false) {
  const s = sides.find((x) => x.index === index);
  const names = [...new Set(fightersOf(s, statesOnly).map(pName))];
  return names.slice(0, 2).join(', ') || (s?.participants[0] ? pName(s.participants[0]) : sideWords(index));
}
/** The same from a war's facts: up to two of the states it listed as fighting on that side. */
function factLead(f: WarFacts, index: number) {
  const names = Object.entries(f.states).filter(([, s]) => fighting(s) && s.side === index).map(([id]) => getEntity(id)?.name || id.replace(/^country:/, ''));
  return names.slice(0, 2).join(', ') || sideWords(index);
}
const startWords = (start: string) => (start.length >= 10 ? fmtDay(start) : start.length === 7
  ? new Date(`${start}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : start);

/** A change about to be recorded, with its war (row 9 names the wars of the changes over the cap). */
interface Candidate { c: Change; war: string; warId: string }
function changeOf(w: WarInUse, kind: string, to: { revid: number; at: string }, title: string, detail: string, importance: number, entityIds: string[], keyTail = `:${to.revid}`): Candidate {
  const rec = w.rec, W = rec.info!.name || rec.title;
  // Wikipedia's revision ids are unique across pages: a revision of the infobox template links there.
  const url = rec.template && to.revid === rec.template.revid ? permalink(rec.template.title, to.revid) : permalink(rec.title, to.revid);
  return { war: W, warId: w.id, c: { key: `war:p${rec.pageid}:${kind}${keyTail}`, kind: 'conflict', entityIds: [...new Set(entityIds)], title, detail, url, sourceId: SRC, quality: 'community', importance, at: to.at } };
}
/** The changes of one war's confirmed differences (C2's rows 1-6 and 8). */
function changesFor(w: WarInUse, f: WarFacts, r: Reading, confirmed: Diff[], check: string): Candidate[] {
  const rec = w.rec, T = rec.title, W = rec.info!.name || T, rank = INTENSITY[w.row.intensity].rank;
  const warIds = [w.id, ...(w.umbrella ? [] : [umbrellaOf(w.row)])];
  const withStates = [...warIds, ...Object.entries(r.states).filter(([, s]) => fighting(s)).map(([id]) => id).slice(0, 8)];
  const at = (iso: string) => fmtAt(iso);
  const out: Candidate[] = [];
  const inter = confirmed.find((d) => d.kind === 'interstate');
  const joinedInto: string[] = [];
  for (const d of confirmed) {
    const p = f.pending[d.id];
    if (!d.state) continue;
    const S = stateName(d.state, w.sides), n = r.states[d.state], o = f.states[d.state];
    if (d.kind === 'joined') {
      // A state that makes the war one between states is told in that change, for the same revision.
      if (inter && f.pending[inter.id].to.revid === p.to.revid) { joinedInto.push(S); continue; }
      // The ally: the first current fighting state listed directly (not under another entry) on its side.
      const ally = fightersOf(w.sides.find((s) => s.index === n.side), true).find((x) => x.id !== d.state && x.depth === 1);
      const opp = [...new Set(w.sides.filter((s) => s.index !== n.side).flatMap((s) => fightersOf(s).map(pName)))].slice(0, 2).join(' and ');
      out.push(changeOf(w, `joined:${d.state}`, p.to, `${W}: ${S} now listed as fighting${ally ? ` alongside ${pName(ally)}` : ''}`,
        `Wikipedia’s article “${T}” lists ${S} among the belligerents${opp ? ` against ${opp}` : ''}: not in its revision of ${at(p.from.at)}, listed in the revision of ${at(p.to.at)}, still listed at the check of ${at(check)}.`,
        rank + 3, [d.state, ...warIds]));
    } else if (d.kind === 'supports') {
      const label = n.role === 'other' ? n.roleLabel : undefined, side = lead(w.sides, n.side);
      out.push(changeOf(w, `supports:${d.state}`, p.to, label ? `${W}: ${S} now listed under “${label}” on the side of ${side}` : `${W}: ${S} now listed as supporting ${side}`,
        `Wikipedia’s article “${T}” lists ${S} under “${label || 'Supported by'}” on the side of ${side}: not in its revision of ${at(p.from.at)}, listed in the revision of ${at(p.to.at)}, still listed at the check of ${at(check)}.`,
        rank, [d.state, ...warIds]));
    } else if (d.kind === 'left') {
      const former = !!n?.former;
      out.push(changeOf(w, `left:${d.state}`, p.to, `${W}: ${S} ${former ? 'now marked as a former belligerent' : 'no longer listed among the belligerents'}`,
        `Wikipedia’s article “${T}” ${former ? 'now marks it as a former participant' : 'no longer lists it'}: changed between its revisions of ${at(p.from.at)} and ${at(p.to.at)}, still so at the check of ${at(check)}. An editor’s correction looks the same; the revision is linked.`,
        rank + 2, [d.state, ...warIds]));
    } else if (d.kind === 'left-support') {
      const former = !!n?.former;
      out.push(changeOf(w, `left-support:${d.state}`, p.to, `${W}: ${S} no longer listed as supporting ${lead(w.sides, o.side)}`,
        `Wikipedia’s article “${T}” ${former ? 'now marks it as a former supporter' : 'no longer lists it among the supporters'}: changed between its revisions of ${at(p.from.at)} and ${at(p.to.at)}, still so at the check of ${at(check)}.`,
        Math.max(1, rank - 1), [d.state, ...warIds]));
    }
  }
  const [a, b] = interstateSides(w.sides);
  if (inter) {
    const p = f.pending[inter.id];
    out.push(changeOf(w, 'interstate', p.to, `${W}: now a war between states`,
      `Wikipedia’s article “${T}” now lists states fighting on at least two sides: ${lead(w.sides, a, true)} against ${lead(w.sides, b, true)}${joinedInto.length ? ` (newly listed: ${joinedInto.join(', ')})` : ''}. Revision of ${at(p.to.at)}, still so at the check of ${at(check)}.`,
      rank + 3, withStates));
  }
  const ended = confirmed.find((d) => d.kind === 'ended');
  if (ended) {
    const p = f.pending[ended.id], status = rec.info!.status;
    const [fa, fb] = [...new Set(Object.values(f.states).filter(fighting).map((s) => s.side))].sort((x, y) => x - y);
    out.push(changeOf(w, 'ended', p.to, `${W}: its Wikipedia article no longer calls it ongoing`,
      `The infobox of “${T}” now gives its status as “${status || 'not ongoing'}” (revision of ${at(p.to.at)}, still so at the check of ${at(check)}). It was a war between states: ${factLead(f, fa ?? 1)} against ${factLead(f, fb ?? 2)}. The List of ongoing armed conflicts may list it until its editors catch up.`,
      rank + 3, [...warIds, ...Object.entries(f.states).filter(([, s]) => fighting(s)).map(([id]) => id).slice(0, 8)]));
  }
  const rewritten = confirmed.find((d) => d.kind === 'rewritten');
  if (rewritten) {
    const p = f.pending[rewritten.id], each = stateDiffs(f, r);
    const added = each.filter((d) => d.kind === 'joined' || d.kind === 'supports').length, removed = each.length - added;
    out.push(changeOf(w, 'rewritten', p.to, `${W}: its list of sides was rewritten on Wikipedia`,
      `${added} state${added === 1 ? '' : 's'} added and ${removed} removed or marked former in the infobox of “${T}” between its revisions of ${at(p.from.at)} and ${at(p.to.at)}: too many at once to list one by one (usually a reorganisation of the box). Still so at the check of ${at(check)}.`,
      rank + 1, withStates));
  }
  return out;
}
/** Row 7: a war between states inside a row, first seen after the first reading, that began at most 60 days
 *  before. A start given as a year alone cannot tell; given as a month, its first day counts. */
function newWarChange(w: WarInUse, r: Reading, now: number): Candidate | undefined {
  const start = w.rec.info!.start;
  if (w.umbrella || !r.interstate || !r.ongoing || !start || start.length < 7) return undefined;
  const t = Date.parse(`${start.length >= 10 ? start.slice(0, 10) : `${start.slice(0, 7)}-01`}T00:00:00Z`);
  if (!(now - t <= NEW_WAR_MS)) return undefined;
  const rec = w.rec, T = rec.title, W = rec.info!.name || T, [a, b] = interstateSides(w.sides);
  return changeOf(w, 'new-interstate', r.rev, `${W}: a new war between states, inside ${w.row.name}`,
    `Linked from “${w.row.name}” in Wikipedia’s List of ongoing armed conflicts. Its article “${T}” gives its start as ${startWords(start)} and lists states on two sides: ${lead(w.sides, a, true)} against ${lead(w.sides, b, true)} (revision of ${fmtAt(r.rev.at)}).`,
    INTENSITY[w.row.intensity].rank + 3, [w.id, umbrellaOf(w.row), ...Object.entries(r.states).filter(([, s]) => fighting(s)).map(([id]) => id).slice(0, 8)], '');
}

/** Compare each war read whole in this run (read, or checked and found current) with its confirmed facts;
 *  record what Wikipedia has shown for 2 hours. The first reading of a war is its baseline; a war read by
 *  another reader version is taken afresh; a war not checked, not read, or whose latest revision gave no
 *  sides keeps its facts as they were. Changes found by a run that is behind say so and matter one point
 *  less; at most 12 a run, the rest in one change. */
function recordWarChanges(ctx: JobContext, wars: WarInUse[], records: Record<string, ArticleRecord>, listUrl: string, linked: Linked) {
  const now = ctx.now, nowIso = isoOf(now);
  const stored = kvGet<Record<string, WarFacts> | null>(FACTS_KV, null);
  const firstReading = stored === null;
  const facts = stored ?? {};
  const candidates: Candidate[] = []; let reBaselined = 0;
  for (const w of wars) {
    const rec = w.rec;
    if (rec.checkedAt !== nowIso || rec.problem || rec.infoFrom || !rec.info || !rec.pageid) continue;
    const key = `p${rec.pageid}`, r = readingOf(w), f = facts[key];
    if (!f || f.reader !== WAR_READER) {
      if (f) reBaselined++;
      // Row 7 only for a war the list linked after the job began keeping count: one linked all along whose
      // first reading was cut short (Wikipedia refusing) is read for the first time, not new.
      else if (!firstReading && (linked.titles[w.title]?.first ?? nowIso) > linked.since) { const c = newWarChange(w, r, now); if (c) candidates.push(c); }
      facts[key] = factsOf(w, r, f?.firstSeenAt ?? nowIso);
      continue;
    }
    const diffs = diffsOf(f, r);
    const ids = new Set(diffs.map((d) => d.id));
    // A difference a later reading no longer shows (a reverted edit) is dropped, with no record.
    for (const id of Object.keys(f.pending)) if (!ids.has(id)) delete f.pending[id];
    const quiet = now - Date.parse(r.rev.at) >= CONFIRM_MS;
    const confirmed = diffs.filter((d) => { const p = (f.pending[d.id] ??= { firstSeenAt: nowIso, from: f.rev, to: r.rev }); return quiet || now - Date.parse(p.firstSeenAt) >= CONFIRM_MS; });
    candidates.push(...changesFor(w, f, r, confirmed, nowIso));
    for (const d of confirmed) {
      delete f.pending[d.id];
      if (d.state) { const n = r.states[d.state]; if (n) f.states[d.state] = n; else delete f.states[d.state]; }
      else if (d.kind === 'interstate') f.interstate = true;
      else if (d.kind === 'ended') f.ongoing = false;
      else if (d.kind === 'rewritten') f.states = { ...r.states };
    }
    // Nothing left to confirm: the facts are this reading's (other edits to the box included).
    if (!Object.keys(f.pending).length) facts[key] = factsOf(w, r, f.firstSeenAt);
  }
  // Facts follow their records: kept while the article's record is (30 days after the list stops linking it).
  const pages = new Set(Object.values(records).map((r) => `p${r.pageid}`));
  for (const k of Object.keys(facts)) if (!pages.has(k)) delete facts[k];
  // No baseline from a run that read nothing: the next one is the first reading still.
  if (!firstReading || Object.keys(facts).length) kvSet(FACTS_KV, facts);

  // Late (rule 5): a catch-up run after the terminal was off or asleep, or a run that missed a whole
  // interval. Never "any gap": a run a few seconds after its due time is on time.
  const since = ctx.reason === 'catch-up' ? ctx.lastSuccessAt : lateSinceOf(ctx, ctx.everyMs ?? 3 * HOUR);
  const late = (c: Change) => (since !== undefined ? lateChange(c, since, ctx.behind) : c);
  const ranked = candidates.map((x, i) => ({ x, i })).sort((p, q) => q.x.c.importance - p.x.c.importance || p.i - q.i).map(({ x }) => x);
  let recorded = 0;
  for (const { c } of ranked.slice(0, MAX_CHANGES)) if (recordChange(late(c))) recorded++;
  const rest = ranked.slice(MAX_CHANGES);
  if (rest.length) {
    const names = [...new Set(rest.map((x) => x.war))], n = names.length;
    if (recordChange(late({
      key: `war-sides:more:${nowIso}`, kind: 'conflict', entityIds: [...new Set(rest.map((x) => x.warId))].slice(0, 20),
      title: `Sides of ${n} more war${n === 1 ? '' : 's'} changed on Wikipedia`,
      detail: `${names.slice(0, 10).join('; ')}${n > 10 ? ` and ${n - 10} more` : ''}: more than the 12 changes one run reports one by one. The Conflicts page shows their current sides.`,
      url: listUrl, sourceId: SRC, quality: 'community', importance: 4, at: nowIso,
    }))) recorded++;
  }
  // "First reading" only when this run took a baseline: a run that read nothing leaves the next one the first.
  return { recorded, firstReading: firstReading && Object.keys(facts).length > 0, reBaselined };
}

// ───────────────────────── The job ─────────────────────────
/** One reading of an article (and of its infobox template, when the box is kept there) into its record. */
function setReading(records: Record<string, ArticleRecord>, t: string, a: Omit<Lead, 'text' | 'requested'>, got: { info?: WarInfo | null; why?: string; template?: ArticleRecord['template'] }, nowIso: string) {
  const prev = records[t];
  const usable = got.info && got.info.sides.length >= 2 ? got.info : null;
  const why = usable ? undefined : got.why ?? (got.info ? `the infobox of its revision of ${fmtAt(a.revisedAt)} lists fewer than two sides` : `no Infobox military conflict in the opening section of its revision of ${fmtAt(a.revisedAt)}`);
  // A revision that gives no sides keeps those of the last one that did, marked partial: sides are never
  // guessed, and one edit does not empty a war.
  const keep = !usable && prev?.info && prev.pageid === a.pageid ? prev : undefined;
  const from = keep ? (keep.infoFrom ?? { revid: keep.revid, revisedAt: keep.revisedAt }) : undefined;
  records[t] = {
    pageid: a.pageid, title: a.title, entityId: prev?.entityId ?? entityIdFor(records, a.pageid, a.title),
    revid: a.revid, revisedAt: a.revisedAt, readAt: nowIso, checkedAt: nowIso, reader: WAR_READER,
    info: usable ?? keep?.info ?? null, ...(why ? { why } : {}),
    ...(got.template ? { template: got.template } : {}),
    ...(from ? { infoFrom: { revid: from.revid, revisedAt: from.revisedAt, partial: `${why!.charAt(0).toUpperCase()}${why!.slice(1)}; sides from the revision of ${fmtAt(from.revisedAt)}` } } : {}),
    ...(prev?.everOngoing || usable?.ongoing ? { everOngoing: true } : {}),
    rowSlug: prev?.rowSlug, selectedAt: prev?.selectedAt,
  };
}
/** A renamed article keeps its entity (Wikipedia's page id stays the same through a rename). */
function entityIdFor(records: Record<string, ArticleRecord>, pageid: number, title: string) {
  for (const r of Object.values(records)) if (pageid && r.pageid === pageid && r.entityId) return r.entityId;
  return theatreIdOf(title);
}
const noArticle = (t: string, prev: ArticleRecord | undefined, nowIso: string): ArticleRecord =>
  ({ pageid: 0, title: t, entityId: prev?.entityId, revid: 0, revisedAt: '', readAt: nowIso, checkedAt: nowIso, reader: WAR_READER, info: null, why: NO_ARTICLE, rowSlug: prev?.rowSlug, selectedAt: prev?.selectedAt });

/** One run of the war job: apply what is held, ask which articles were edited, read those alone, apply again. */
export async function refreshWarSides(ctx: JobContext): Promise<JobResult> {
  const now = ctx.now, nowIso = isoOf(now);
  // The wars are those the list links to, and they attach to its rows: wait for it (rule 4).
  const list = liveStatus.conflicts;
  const waitingOn = { id: 'live-data', label: jobStatus('live-data')?.label ?? '' };
  if (!list) return { waitingOn, detail: 'the list of ongoing armed conflicts has not been loaded since the terminal started' };
  if (list.oldCopy) return { waitingOn, detail: 'the list held is from before this version and has no links to the wars inside each conflict' };
  const held = await heldCopy<ConflictList>(CONFLICTS_KEY);
  if (!held?.data?.rows?.length) return { waitingOn, detail: `no copy of the list of ongoing armed conflicts yet (${list.detail})` };
  const rows = held.data.rows;
  const listComplete = list.ok && !list.partial;
  const sel = selection(rows);
  const records = kvGet<Record<string, ArticleRecord>>(RECORDS_KV, {});
  // When each article was first linked (kept 30 days after the list stops linking it).
  const linked = kvGet<Linked | null>(LINKED_KV, null) ?? { since: nowIso, titles: {} };
  for (const t of sel.keys()) { const l = (linked.titles[t] ??= { first: nowIso, last: nowIso }); l.last = nowIso; }
  for (const [t, l] of Object.entries(linked.titles)) if (now - Date.parse(l.last) > KEEP_UNLINKED_MS) delete linked.titles[t];
  kvSet(LINKED_KV, linked);
  // What is held first, before any request: after a restart every war has its sides again within seconds
  // of the chain's conflicts step (which asks for this run), even while Wikipedia refuses.
  applyRecords(records, rows, listComplete, now);
  // What was known before this run: the held readings, given back above, are not new information.
  const before = sidesSignature();

  // 1. Which articles (and infobox templates) were edited since they were read.
  const titles = [...sel.keys()];
  const templates = [...new Set(titles.map((t) => records[t]?.template?.title).filter((x): x is string => !!x))];
  const check = await checkRevisions([...titles, ...templates]);
  const problems = new Map<string, string>(); // title → why its last reading is kept
  const reasons: string[] = [];
  const toRead: string[] = []; const tplFor = new Map<string, string>(); // article → its infobox template, to read
  let checked = 0;
  for (const t of titles) {
    const p = check.revs.get(t); const rec = records[t];
    if (!p) { reasons.push(check.failed.get(t)!); problems.set(t, `Not checked since ${fmtAt(rec?.checkedAt)}: ${check.failed.get(t)}`); continue; }
    checked++;
    if (p.missing) { records[t] = noArticle(p.title, rec, nowIso); continue; }
    if (!rec || rec.revid !== p.revid || rec.pageid !== (p.pageid ?? rec.pageid) || rec.reader !== WAR_READER) { toRead.push(t); continue; }
    if (rec.template) {
      const tp = check.revs.get(rec.template.title);
      if (!tp) { reasons.push(check.failed.get(rec.template.title)!); problems.set(t, `Not checked since ${fmtAt(rec.checkedAt)}: ${check.failed.get(rec.template.title)}`); continue; }
      if (tp.missing || tp.revid !== rec.template.revid) { tplFor.set(t, rec.template.title); continue; }
    }
    rec.checkedAt = nowIso; delete rec.problem;
  }

  // 2. The opening section of the edited ones alone; the first refusal stops the downloads (one in the
  //    revision check too: more requests in this run would only add to it).
  let read = 0;
  const leads = !toRead.length ? undefined
    : check.stop ? { leads: new Map<string, Lead | null>(), failed: new Map(toRead.map((t): [string, string] => [t, check.stop!])), stop: check.stop }
      : await readLeads(toRead);
  const leadOf = new Map<string, Lead>();
  for (const t of toRead) {
    const lead = leads!.leads.get(t);
    if (lead === undefined) { const why = leads!.failed.get(t)!; reasons.push(why); problems.set(t, `Its revision of ${fmtAt(check.revs.get(t)?.revTimestamp)} not read yet: ${why}`); continue; }
    if (lead === null) { records[t] = noArticle(t, records[t], nowIso); read++; continue; }
    const parsed = parseLead(lead.title, lead.text);
    if (parsed.template) { tplFor.set(t, parsed.template); leadOf.set(t, lead); continue; }
    setReading(records, t, lead, { info: parsed.info ?? null }, nowIso); read++;
  }
  // Infobox templates: of the articles just read that keep their box in one, and of those whose template alone was edited.
  const tplTitles = [...new Set(tplFor.values())];
  const stop = leads?.stop ?? check.stop;
  const tpl = tplTitles.length && !stop ? await readLeads(tplTitles) : { leads: new Map<string, Lead | null>(), failed: new Map(tplTitles.map((x): [string, string] => [x, stop!])) };
  for (const [t, tt] of tplFor) {
    const tl = tpl.leads.get(tt); const rec = records[t];
    const art = leadOf.get(t) ?? (rec && { title: rec.title, pageid: rec.pageid, revid: rec.revid, revisedAt: rec.revisedAt });
    if (tl === undefined || !art) { const why = tpl.failed.get(tt) || 'not read'; reasons.push(why); problems.set(t, `Its infobox template “${tt}” not read yet: ${why}`); continue; }
    if (tl === null) { setReading(records, t, art, { info: null, why: `Wikipedia has no page “${tt}”, which its opening section names for its infobox` }, nowIso); read++; continue; }
    const box = findInfobox(tl.text);
    setReading(records, t, art, { info: box ? parseWarInfo(art.title, box) : null, why: box ? undefined : `no Infobox military conflict in “${tl.title}”, revision of ${fmtAt(tl.revisedAt)}`, template: { title: tl.title, revid: tl.revid, revisedAt: tl.revisedAt } }, nowIso);
    read++;
  }

  // 3. The records: problems noted, the selection stamped, those unlinked for 30 days dropped.
  for (const [t, text] of problems) if (records[t]) records[t].problem = { at: nowIso, text };
  for (const [t, row] of sel) if (records[t]) { records[t].rowSlug = row.slug; records[t].selectedAt = nowIso; }
  for (const [t, r] of Object.entries(records)) if (!sel.has(t) && (!r.selectedAt || now - Date.parse(r.selectedAt) > KEEP_UNLINKED_MS)) delete records[t];
  kvSet(RECORDS_KV, records);
  const wars = applyRecords(records, rows, listComplete, now);

  // 4. New information, confirmed against the facts held, recorded as changes.
  const { recorded, firstReading, reBaselined } = recordWarChanges(ctx, wars, records, held.data.url, linked);

  // 5. What the run reports.
  const inUse = titles.map((t) => records[t]).filter((r): r is ArticleRecord => !!r);
  const checks = inUse.map((r) => r.checkedAt).filter(Boolean).sort();
  // The newest revision seen (also one without sides): a newest revision a week old means the check is stuck.
  const revisions = inUse.flatMap((r) => [r.revisedAt, r.template?.revisedAt]).filter((x): x is string => !!x).sort();
  const theatres = wars.filter((w) => !w.umbrella && w.rec.info!.ongoing);
  const nWars = wars.filter((w) => w.umbrella).length + theatres.length;
  const groups = new Set(wars.flatMap((w) => w.sides.flatMap((s) => s.participants.map((p) => p.id))).filter((id) => id.startsWith('group:'))).size;
  const notRead = problems.size;
  // Of those, the ones read before keep their last reading; the others (a first reading cut short) have none yet.
  const kept = [...problems.keys()].map((t) => records[t]?.checkedAt).filter((x): x is string => !!x).sort();
  const reason = reasons.find((r) => r === REFUSED) ?? reasons[0];
  // Nothing to show: no war has a reading held, and this run could not read them all. That is a failure,
  // not an older copy (there is none).
  if (notRead && !inUse.some((r) => r.info)) {
    throw new Error(checked ? `Could not read the war articles (${reason}): ${checked} of ${titles.length} checked for edits, none read yet` : `Could not check the war articles for edits (${reason})`);
  }
  const changed = sidesSignature() !== before || recorded > 0;
  publishRun('war-sides', changed);
  const result = { fetchedAt: checks[0], newest: revisions.at(-1), changed, counts: { wars: nWars, theatres: theatres.length, groups, checked, read, notRead, recorded } };
  if (!checked && titles.length) return { ...result, fresh: false, detail: `Could not check the war articles for edits (${reason}). Each war keeps its last reading, the oldest from ${fmtAt(checks[0])}.` };
  const detail = `${nWars} wars with sides (${theatres.length} inside ${new Set(theatres.map((w) => w.row.slug)).size} listed conflicts); ${groups} armed groups; ${checked} articles checked, ${read} edited since the last check and read again`
    + (firstReading ? '; first reading: nothing recorded' : recorded || !reBaselined ? `; ${recorded} change${recorded === 1 ? '' : 's'} recorded` : '; read again with an updated reader: nothing recorded for this reading')
    + (notRead ? `; ${notRead} articles not checked or not read (${reason}): ${!kept.length ? 'not read yet'
      : kept.length < notRead ? `${notRead - kept.length} not read yet; the others keep their last reading, the oldest from ${fmtAt(kept[0])}`
        : `their last reading is kept, the oldest from ${fmtAt(kept[0])}`}` : '');
  return { ...result, fresh: notRead === 0, detail };
}

export function startWarSides() {
  // War articles are edited at any hour. Asking which of ~200 changed costs five small requests, so
  // every 3 hours, downloading only the opening section of the articles edited since.
  registerJob({
    id: 'war-sides', label: 'War sides (each war’s Wikipedia article)', group: 'world',
    everyMs: 3 * HOUR, firstDelayMs: 60_000, sourceIds: [SRC],
    rhythm: 'edited at any time by Wikipedia’s editors; checked for new revisions every 3 hours',
    // Among ~200 war articles some are edited every day: a newest revision a week old means the
    // check itself is stuck.
    expectNewestDays: 7,
    run: (ctx) => refreshWarSides(ctx),
  });
}
/** The war job as the Conflicts page and the map read it: its state, last success, copy and words;
 *  `oldList` while the list in use is the copy from before this version (F1), which has no links to the
 *  wars, so the job waits until the list is read again. */
export function warSidesStatus() {
  const s = jobStatus('war-sides');
  return s ? { state: s.state, lastOkAt: s.lastOkAt, fetchedAt: s.fetchedAt, newest: s.newest, detail: s.detail, waitingOn: s.waitingOn, ...(liveStatus.conflicts?.oldCopy ? { oldList: true } : {}) } : null;
}

// ───────────────────────── Views ─────────────────────────
const isOngoingConflict = (e?: Entity) => !!e && e.type === 'event' && e.attrs?.category === 'conflict' && e.attrs?.status === 'ongoing';
const rankOf = (e: Entity) => INTENSITY[e.attrs?.intensity as keyof typeof INTENSITY]?.rank || 0;
/** Sides with names and flags resolved; states first within each side. */
function sidesView(e: Entity) {
  return ((e.attrs?.sides || []) as SideView[]).map((s) => ({
    letter: s.letter, index: s.index,
    participants: s.participants.map((p) => { const st = stub(p.id); return { id: p.id, name: st?.name || p.name, type: st?.type || 'group', flag: st?.flag, role: p.role, roleLabel: p.roleLabel, depth: p.depth, former: p.former, note: p.note }; }),
  }));
}
const conflictView = (e: Entity) => {
  const sides = sidesView(e);
  return {
    ...stub(e.id)!, kind: e.attrs?.kind || 'listed', parentId: e.parentId, intensity: e.attrs?.intensity, intensityLabel: INTENSITY[e.attrs?.intensity as keyof typeof INTENSITY]?.label,
    startYear: e.attrs?.startYear, startDate: e.attrs?.startDate, statusText: e.attrs?.statusText, url: e.attrs?.url, sidesUrl: e.attrs?.sidesUrl, yearly: e.attrs?.yearly || [], status: e.attrs?.status,
    sides, summaryLine: sides.length >= 2 ? sidesSummary(e.attrs!.sides) : null, interstate: isInterstate(e.attrs?.sides || []), longRunning: !!e.attrs?.longRunning,
    sidesFrom: (e.attrs?.sidesFrom as SidesFrom | undefined) ?? null,
    // Why a listed conflict has no sides (its article not read yet, no infobox, no article), for its card.
    sidesWhy: sides.length < 2 ? (e.attrs?.sidesWhy as string | undefined) ?? null : null,
    // Two place names can resolve to one country (e.g. Somalia and Somaliland), so list each once.
    locations: [...new Set(relsOfType(e.id, 'affects', 'out').map((r) => r.to))].map((id) => stub(id)).filter(Boolean),
  };
};
const theatresOf = (id: string) => listByType('event').filter((t) => t.parentId === id && t.attrs?.kind === 'theatre' && isOngoingConflict(t));

/** GET /api/conflicts: the listed conflicts with the wars inside them, and the wars between states. */
export function conflictsPayload() {
  const listed = listByType('event').filter((e) => isOngoingConflict(e) && e.attrs?.kind !== 'theatre')
    .sort((a, b) => rankOf(b) - rankOf(a) || ((b.attrs?.yearly?.at(-1)?.deaths || 0) - (a.attrs?.yearly?.at(-1)?.deaths || 0)));
  // Within each listed conflict: recent wars between states first, long-running background conflicts last.
  const order = (a: ReturnType<typeof conflictView>, b: ReturnType<typeof conflictView>) =>
    Number(a.longRunning) - Number(b.longRunning) || Number(b.interstate) - Number(a.interstate) || String(b.startDate || b.startYear || '').localeCompare(String(a.startDate || a.startYear || ''));
  const conflicts = listed.map((e) => ({ ...conflictView(e), theatres: theatresOf(e.id).map(conflictView).sort(order) }));
  // Headline wars first: deadliest, then actual wars (not "crisis"/"conflict" pages), then the most states fighting.
  const states = (c: ReturnType<typeof conflictView>) => new Set(c.sides.flatMap((s) => s.participants.filter((p) => p.type === 'country' && p.role === 'main' && !p.former).map((p) => p.id)));
  const isWar = (c: ReturnType<typeof conflictView>) => /\b(war|invasion|offensive)\b/i.test(c.name);
  const seenSides = new Set<string>();
  const interstate = conflicts.flatMap((c) => [c, ...c.theatres]).filter((c) => c.interstate && !c.longRunning)
    .sort((a, b) => (INTENSITY[b.intensity as keyof typeof INTENSITY]?.rank || 0) - (INTENSITY[a.intensity as keyof typeof INTENSITY]?.rank || 0)
      || Number(isWar(b)) - Number(isWar(a)) || states(b).size - states(a).size || Number(!!b.startDate) - Number(!!a.startDate)
      || String(b.startDate || b.startYear || '').localeCompare(String(a.startDate || a.startYear || '')))
    // The same war listed twice (a conflict row and its current phase) shows once.
    .filter((c) => { const k = c.sides.map((s) => s.participants.filter((p) => p.type === 'country' && p.role === 'main' && !p.former).map((p) => p.id).sort().join('+')).sort().join('|'); if (seenSides.has(k)) return false; seenSides.add(k); return true; });
  return { conflicts, interstate, status: liveStatus.conflicts || null, sidesStatus: warSidesStatus(), sourceId: 'wikipedia-conflicts' };
}

/** GET /api/conflicts/view/:id: one conflict or war, with the war job's state (why a war has no sides
 *  yet); undefined when the id is not a conflict. */
export function conflictViewOf(id: string) {
  const e = getEntity(id);
  return e && e.attrs?.category === 'conflict' ? { ...conflictView(e), sidesStatus: warSidesStatus() } : undefined;
}

/** GET /api/conflicts/for/:id: the wars touching an entity (`items`), when the list they come from was
 *  read (`listAt`, absent while no list has been loaded), and the war job's state. */
export function conflictsFor(id: string) {
  const list = liveStatus.conflicts;
  return { items: warsTouching(id), listAt: list?.fetchedAt ?? (list?.ok ? list.at : undefined), sidesStatus: warSidesStatus() };
}
/** Every ongoing war touching an entity: fought on its territory, or fought by it (and on which side). */
function warsTouching(id: string) {
  const out = new Map<string, any>();
  for (const r of relsOfType(id, 'affects', 'in')) { const e = getEntity(r.from); if (isOngoingConflict(e)) out.set(e!.id, { ...conflictView(e!), onTerritory: true }); }
  for (const r of relsOfType(id, 'fights_in', 'out')) {
    const e = getEntity(r.to); if (!isOngoingConflict(e)) continue;
    const v = out.get(e!.id) || conflictView(e!);
    const side = v.sides.find((s: any) => s.participants.some((p: any) => p.id === id));
    const me = side?.participants.find((p: any) => p.id === id);
    out.set(e!.id, { ...v, involvement: { side: side?.letter, role: me?.role, roleLabel: me?.roleLabel, former: me?.former,
      allies: side?.participants.filter((p: any) => p.id !== id && p.role === 'main' && !p.former && p.depth === 1).map((p: any) => p.name).slice(0, 5),
      opponents: v.sides.filter((s: any) => s !== side).map((s: any) => s.participants.filter((p: any) => p.role === 'main' && !p.former && p.depth === 1).map((p: any) => p.name).slice(0, 4).join(', ')).filter(Boolean) } });
  }
  return [...out.values()].sort((a, b) => Number(!!b.involvement && !b.involvement.former) - Number(!!a.involvement && !a.involvement.former) || (INTENSITY[b.intensity as keyof typeof INTENSITY]?.rank || 0) - (INTENSITY[a.intensity as keyof typeof INTENSITY]?.rank || 0));
}

// ───────────────────────── Map layers ─────────────────────────
// Registered layers answer before the built-in ones (server/mapRegistry.ts). A registered layer's
// payload is sent as it is, so "nothing to show yet" is thrown: the API answers 502 with its text,
// which the map shows.
const countryIso = (id: string) => getEntity(id)?.iso3;
/** Why there is nothing to show yet, from the war job's state (`warSidesStatus`): waiting for the list,
 *  failed with nothing read (its reason), or a first reading under way. */
export function noSidesWords(s?: { state: string; detail?: string } | null) {
  if (s?.state === 'failed') return `War sides unavailable: ${s.detail}`;
  if (!s || s.state === 'waiting') return 'War sides are waiting for the conflict list — try again in a minute.';
  return 'War sides are still being read from each war’s Wikipedia article — try again in a minute.';
}
const noSides = () => noSidesWords(jobStatus('war-sides'));
/** "Who is fighting": states fighting in ongoing wars (wherever the fighting is), by the deadliest war they fight in. */
export async function partiesLayer() {
  const values: Record<string, string> = {}; const detail: Record<string, string[]> = {}; const rank: Record<string, number> = {};
  const used = new Map<string, SidesFrom>();
  // Long-running conflicts are left out: their infobox sides span decades of history.
  for (const e of listByType('event').filter((x) => isOngoingConflict(x) && !x.attrs?.longRunning && (x.attrs?.sides || []).length >= 2)) {
    for (const s of sidesView(e)) for (const p of s.participants) {
      if (p.type !== 'country' || p.former) continue;
      const iso = countryIso(p.id); if (!iso) continue;
      if (e.attrs?.sidesFrom) used.set(e.id, e.attrs.sidesFrom);
      const r = p.role === 'main' ? rankOf(e) : 0;
      (detail[iso] ||= []).push(`${e.name} (side ${s.letter}${p.role === 'main' ? '' : `, ${(p.roleLabel || 'supporting').toLowerCase()}`})`);
      if (p.role === 'main' && (rank[iso] == null || r > rank[iso])) { rank[iso] = r; values[iso] = e.attrs!.intensity; }
      else if (p.role !== 'main' && rank[iso] == null) values[iso] = 'supporter';
    }
  }
  if (!Object.keys(values).length) throw new Error(noSides());
  const froms = [...used.values()];
  const checks = froms.map((f) => f.checkedAt).sort(), revs = froms.map((f) => f.revisedAt).sort();
  const nStale = froms.filter((f) => f.stale).length;
  return { kind: 'ordinal', label: 'Countries fighting in wars — deadliest war each fights in, wherever it is fought',
    categories: [...(Object.keys(INTENSITY) as (keyof typeof INTENSITY)[]).map((k) => ({ key: k, label: `Fighting in a ${INTENSITY[k].label.toLowerCase()}` })), { key: 'supporter', label: 'Supporting a side, or otherwise involved (not fighting)' }],
    values, detail: Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, [...new Set(v)].slice(0, 4).join(' · ')])), sourceIds: [SRC, 'wikipedia-conflicts'],
    note: `Belligerents as listed in each war’s Wikipedia infobox${revs.length ? `, from revisions of ${shortDay(revs[0])} to ${shortDay(revs.at(-1)!)}, checked ${fmtAt(checks[0])}` : ''}${nStale ? `; ${nStale} wars from an older reading` : ''}. Non-state armed groups are not on the map — open a war to see them.`,
    fetchedAt: checks[0], stale: nStale > 0 };
}
/** "Sides in one war": `war:<id>`, or `war` for the deadliest war with the most states taking part. */
export async function warLayer(layer: string) {
  const asked = layer.startsWith('war:') ? layer.slice(4) : undefined;
  let e = asked ? getEntity(asked) : undefined;
  // A war asked for by its id is that war or an error, never another war in its place.
  if (asked && (!e || e.attrs?.category !== 'conflict')) throw new Error(`No war is known by the id “${asked}”.`);
  if (!e) {
    // Default: the deadliest war with the most states taking part (e.g. the 2026 Iran war).
    const countries = (x: Entity) => sidesView(x).flatMap((s) => s.participants).filter((p) => p.type === 'country' && p.role === 'main' && !p.former).length;
    e = listByType('event').filter((x) => isOngoingConflict(x) && (x.attrs?.sides || []).length >= 2).sort((a, b) => rankOf(b) - rankOf(a) || countries(b) - countries(a))[0];
  }
  if (!e || (e.attrs?.sides || []).length < 2) throw new Error(asked && e?.attrs?.sidesWhy ? `No sides to show for ${e.name}: ${e.attrs.sidesWhy}.` : noSides());
  const sides = sidesView(e);
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  for (const s of sides) for (const p of s.participants) {
    if (p.type !== 'country' || p.former) continue;
    const iso = countryIso(p.id); if (!iso) continue;
    const key = p.role === 'main' ? `s${s.index}` : `s${s.index}-support`;
    if (values[iso] && !values[iso].includes('-support')) continue;
    values[iso] = key; detail[iso] = `Side ${s.letter}${p.role === 'main' ? '' : ` — ${p.roleLabel || 'supporting'}`}${p.note ? ` (${p.note})` : ''}`;
  }
  for (const r of relsOfType(e.id, 'affects', 'out')) { const iso = countryIso(r.to); if (iso && !values[iso]) { values[iso] = 'location'; detail[iso] = 'Fighting takes place here'; } }
  const lead = (s: (typeof sides)[number]) => s.participants.filter((p) => p.role === 'main' && !p.former && p.depth === 1).slice(0, 3).map((p) => p.name).join(', ') || s.participants[0]?.name;
  const categories = sides.flatMap((s) => [{ key: `s${s.index}`, label: `Side ${s.letter}: ${lead(s)}` }, { key: `s${s.index}-support`, label: `Side ${s.letter}: supporting / other involvement` }]);
  categories.push({ key: 'location', label: 'Fighting here, not a listed party' });
  const from = e.attrs?.sidesFrom as SidesFrom | undefined;
  return { kind: 'categorical', label: `${e.name} — sides`, categories, values, detail, warId: e.id, sourceIds: [SRC, 'wikipedia-conflicts'],
    note: `States only; armed groups on each side are listed on the war’s page. Sides as given in the infobox of Wikipedia’s “${from?.title || e.attrs?.sidesTitle || e.name}”${from ? `, revision of ${fmtAt(from.revisedAt)}${from.stale ? ` (${from.stale})` : ''}` : ''}.`,
    // The revision read, its check and its labels, for the legend's link (the same words as the war's card).
    sidesFrom: from ?? null,
    ...(from ? { fetchedAt: from.checkedAt, stale: !!from.stale } : {}) };
}
registerLayer('conflicts:parties', partiesLayer);
registerLayer('war', warLayer);
