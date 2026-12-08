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
import { kvGet, kvSet } from './changes.js';
import { registerJob, jobStatus, type JobContext, type JobResult } from './schedule.js';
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
export const WAR_READER = 1; // raise it when parseWarInfo or selection() changes what a reading yields
const RECORDS_KV = 'wars:articles';
/** A record whose article is no longer linked from the list is kept this long: a link that comes back is not a first reading again. */
const KEEP_UNLINKED_MS = 30 * DAY;
const NO_ARTICLE = 'Wikipedia has no article under this title';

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
const isLongRunning = (start: string | undefined, title: string, year = new Date().getUTCFullYear()) =>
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
  const sets = sides.map((s) => new Set(s.participants.filter((p) => p.id.startsWith('country:') && p.role === 'main' && !p.former).map((p) => p.id)));
  return sets.filter((set, i) => [...set].some((id) => !sets.some((other, j) => j !== i && other.has(id)))).length >= 2;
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
  return { revs, failed };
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
export function applyRecords(records: Record<string, ArticleRecord>, rows: ConflictRow[], listComplete: boolean, now = Date.now()): WarInUse[] {
  const sel = selection(rows);
  const umbrellaIds = new Set(rows.map(umbrellaOf));
  const year = new Date(now).getUTCFullYear();
  const rels: NewRel[] = []; const done = new Set<string>(); const pages = new Set<number>(); const out: WarInUse[] = [];
  for (const [title, row] of sel) {
    const rec = records[title];
    const umbrella = title === row.article;
    const w = rec?.info;
    if (!rec || !w || w.sides.length < 2) {
      // A row whose own article has no conflict infobox (or no longer exists) shows no sides.
      if (rec && umbrella && !w) { const e = getEntity(umbrellaOf(row)); if (e?.attrs?.sides) e.attrs = { ...e.attrs, sides: undefined, sidesTitle: undefined, sidesUrl: undefined, sidesFrom: undefined }; }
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
      e.attrs = { ...(e.attrs || {}), sides, sidesTitle: w.title, sidesUrl: w.url, sidesFrom, longRunning: isLongRunning(row.start || w.start, w.title, year) };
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
  const before = sidesSignature();
  // What is held first, before any request: after a restart every war has its sides again at once,
  // also while Wikipedia refuses.
  applyRecords(records, rows, listComplete, now);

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

  // 2. The opening section of the edited ones alone; the first refusal stops the downloads.
  let read = 0;
  const leads = toRead.length ? await readLeads(toRead) : undefined;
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
  const stop = leads?.stop;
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

  // 4. What the run reports.
  const inUse = titles.map((t) => records[t]).filter((r): r is ArticleRecord => !!r);
  const checks = inUse.map((r) => r.checkedAt).filter(Boolean).sort();
  const revisions = inUse.flatMap((r) => [r.infoFrom?.revisedAt ?? r.revisedAt, r.template?.revisedAt]).filter((x): x is string => !!x).sort();
  const theatres = wars.filter((w) => !w.umbrella && w.rec.info!.ongoing);
  const nWars = wars.filter((w) => w.umbrella).length + theatres.length;
  const groups = new Set(wars.flatMap((w) => w.sides.flatMap((s) => s.participants.map((p) => p.id))).filter((id) => id.startsWith('group:'))).size;
  const notRead = problems.size;
  const reason = reasons.find((r) => r === REFUSED) ?? reasons[0];
  if (!checked && titles.length && !inUse.length) throw new Error(`Could not check the war articles for edits (${reason})`);
  const recorded: number = 0; // changes come with the facts (wars:facts)
  const changed = sidesSignature() !== before || recorded > 0;
  publishRun('war-sides', changed);
  const result = { fetchedAt: checks[0], newest: revisions.at(-1), changed, counts: { wars: nWars, theatres: theatres.length, groups, checked, read, notRead, recorded } };
  if (!checked && titles.length) return { ...result, fresh: false, detail: `Could not check the war articles for edits (${reason}). Each war keeps its last reading, the oldest from ${fmtAt(checks[0])}.` };
  const detail = `${nWars} wars with sides (${theatres.length} inside ${new Set(theatres.map((w) => w.row.slug)).size} listed conflicts); ${groups} armed groups; ${checked} articles checked, ${read} edited since the last check and read again`
    + `; ${recorded} change${recorded === 1 ? '' : 's'} recorded`
    + (notRead ? `; ${notRead} articles not checked or not read (${reason})${checks.length ? `: their last reading is kept, the oldest from ${fmtAt(checks[0])}` : ''}` : '');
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
/** The war job as the Conflicts page and the map read it: its state, last success, copy and words. */
export function warSidesStatus() {
  const s = jobStatus('war-sides');
  return s ? { state: s.state, lastOkAt: s.lastOkAt, fetchedAt: s.fetchedAt, detail: s.detail, waitingOn: s.waitingOn } : null;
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

/** GET /api/conflicts/view/:id: one conflict or war; undefined when the id is not a conflict. */
export function conflictViewOf(id: string) {
  const e = getEntity(id);
  return e && e.attrs?.category === 'conflict' ? conflictView(e) : undefined;
}

/** GET /api/conflicts/for/:id: every ongoing war touching an entity: fought on its territory, or fought by it (and on which side). */
export function conflictsFor(id: string) {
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
/** Why there is nothing to show yet, from the war job's state. */
function noSides() {
  const s = jobStatus('war-sides');
  if (s?.state === 'failed') return `War sides unavailable: ${s.detail}`;
  if (!s || s.state === 'waiting') return 'War sides are waiting for the conflict list — try again in a minute.';
  return 'War sides are still being read from each war’s Wikipedia article — try again in a minute.';
}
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
  let e = layer.startsWith('war:') ? getEntity(layer.slice(4)) : undefined;
  if (!e) {
    // Default: the deadliest war with the most states taking part (e.g. the 2026 Iran war).
    const countries = (x: Entity) => sidesView(x).flatMap((s) => s.participants).filter((p) => p.type === 'country' && p.role === 'main' && !p.former).length;
    e = listByType('event').filter((x) => isOngoingConflict(x) && (x.attrs?.sides || []).length >= 2).sort((a, b) => rankOf(b) - rankOf(a) || countries(b) - countries(a))[0];
  }
  if (!e || (e.attrs?.sides || []).length < 2) throw new Error(noSides());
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
    ...(from ? { fetchedAt: from.checkedAt, stale: !!from.stale } : {}) };
}
registerLayer('conflicts:parties', partiesLayer);
registerLayer('war', warLayer);
