// Election details from Wikipedia (CC BY-SA), kept current:
//   • results, status and turnout from each election article's infobox. Every run asks Wikipedia for
//     the latest revision of every article in the window (ids and times only, 50 per request) and
//     reads the content of revised articles alone. Runs come every 30 minutes, every 5 to 10 minutes
//     from the day before polling day to three days after it (election night);
//   • candidates (linked to person and party profiles);
//   • local races: US governor, US Senate and big-city mayoral elections, plus mayoral
//     elections in curated world cities;
//   • candidate policies on request: each party's stated ideology and position, and the
//     candidate's "Political positions" article or section.
// Everything is labelled community (Wikipedia) and cross-checked with trusted-news reports.
import { publish } from './live.js';
import crypto from 'node:crypto';
import { cached, fetchJson, nameProvider, type CacheOpts } from './cache.js';
import { entities, getEntity, upsertEntity, setLiveRels, relsOfType, findPerson, stub } from './graph.js';
import { findParty, liveStatus, normalizeEventStatus, lateFound } from './augment.js';
import { parseElectionInfobox, electionOutcome, parsePartyInfobox, sentences, type ElectionInfo, type Contender } from './electionParse.js';
import { plain } from './worldEvents.js';
import { USER_AGENT } from './config.js';
import type { Entity, Fact, Relationship } from '../shared/types.js';
import { emitNew, kvGet, kvSet, type Change } from './changes.js';
import { registerJob, type JobContext } from './schedule.js';

const WP = 'https://en.wikipedia.org/w/api.php';
const WP_UA = { 'User-Agent': USER_AGENT };
const SRC = 'wikipedia-election-results';
nameProvider('wpb', 'Wikipedia election articles', SRC);
const today = () => new Date().toISOString().slice(0, 10);
const dayOffset = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const addDaysIso = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const wikiUrl = (t: string) => `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, '_'))}`;
const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// ───────────────────────── Wikipedia batch API ─────────────────────────
export interface WikiPage {
  requested: string; title: string; content?: string; extract?: string; revTimestamp?: string; revid?: number; missing?: boolean;
  /** Wikipedia's page id: it stays the same through a rename. */ pageid?: number;
  /** The answer does not mention the title at all. Wikipedia lists a page it does not have as missing,
   *  so such an answer was cut short: not a reason to think the page is gone. */ absent?: boolean;
}

/** Resolve requested titles through the API's "normalized" and "redirects" lists. */
export function mapPages(requested: string[], q: any, field: 'content' | 'extract' | 'revision'): WikiPage[] {
  const norm = new Map<string, string>((q?.normalized || []).map((n: any) => [n.from, n.to]));
  const redir = new Map<string, string>((q?.redirects || []).map((n: any) => [n.from, n.to]));
  const pages = new Map<string, any>((q?.pages || []).map((p: any) => [p.title, p]));
  const interwiki = new Set<string>((q?.interwiki || []).map((x: any) => x.title));
  return requested.map((r) => {
    let t = norm.get(r) || r; t = redir.get(t) || t;
    const p = pages.get(t);
    if (!p || p.missing || p.invalid) return { requested: r, title: t, missing: true, ...(!p && !interwiki.has(t) ? { absent: true } : {}) };
    const rev = p.revisions?.[0];
    if (field === 'extract') return { requested: r, title: p.title, extract: p.extract };
    return { requested: r, title: p.title, ...(p.pageid ? { pageid: Number(p.pageid) } : {}), ...(field === 'content' ? { content: rev?.slots?.main?.content ?? rev?.content } : {}), revTimestamp: rev?.timestamp, ...(rev?.revid ? { revid: Number(rev.revid) } : {}) };
  });
}

async function wikiBatch(titles: string[], field: 'content' | 'extract', ttlSec: number, opts: CacheOpts = {}) {
  const out: WikiPage[] = []; let fetchedAt = new Date().toISOString(); let stale = false;
  const size = field === 'content' ? 50 : 20;
  for (let i = 0; i < titles.length; i += size) {
    const chunk = titles.slice(i, i + size);
    const r = await cached(`wpb:${field}:${hash(chunk.join('|'))}`, ttlSec, async () => {
      const params = field === 'content'
        ? 'prop=revisions&rvprop=content|timestamp|ids&rvslots=main'
        : 'prop=extracts&exintro=1&explaintext=1&exlimit=20';
      const j = await fetchJson(`${WP}?action=query&${params}&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(chunk.join('|'))}`, WP_UA, 40000);
      if (j?.error) throw new Error(j.error.info || 'Wikipedia API error');
      return mapPages(chunk, j?.query, field);
    }, opts);
    out.push(...r.data);
    if (r.fetchedAt < fetchedAt) fetchedAt = r.fetchedAt; stale ||= r.stale;
  }
  return { pages: out, fetchedAt, stale };
}

/** A failure in a few plain words for the Data and Elections pages, not the provider's whole answer. */
export const plainProblem = (e: any) => {
  const m = String(e?.message || e);
  if (/^429\b|rate limit|too many requests/i.test(m)) return 'Wikipedia asked the terminal to wait (too many requests)';
  return m.split(/(?<=[.!?])\s/)[0].slice(0, 120);
};
/** The latest revision of each title (ids and times only, 50 titles a request): the cheap question
 *  asked every run, so that only articles edited since they were last read are downloaded again. */
export async function latestRevisions(titles: string[], urgent = false) {
  const out = new Map<string, WikiPage>();
  for (let i = 0; i < titles.length; i += 50) {
    const chunk = titles.slice(i, i + 50);
    const j = await fetchJson(`${WP}?action=query&prop=revisions&rvprop=ids|timestamp&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(chunk.join('|'))}`, WP_UA, 30000, { urgent });
    if (j?.error) throw new Error(j.error.info || 'Wikipedia API error');
    for (const p of mapPages(chunk, j?.query, 'revision')) out.set(p.requested, p);
  }
  return out;
}
/** Content of exact revisions by id (a revision never changes), at most 10 to a request: a large article
 *  is several hundred kilobytes, and Wikipedia cuts an answer off at 8 MB. Revisions missing from an
 *  answer (cut off) are absent from the map; the caller asks for them one by one. */
async function fetchRevisions(revids: number[], urgent: boolean) {
  const j = await fetchJson(`${WP}?action=query&prop=revisions&rvprop=content|timestamp|ids&rvslots=main&format=json&formatversion=2&revids=${revids.join('|')}`, WP_UA, 40000, { urgent });
  if (j?.error) throw new Error(j.error.info || 'Wikipedia API error');
  const m = new Map<number, WikiPage>();
  for (const p of j?.query?.pages || []) for (const rev of p.revisions || []) {
    const content = rev.slots?.main?.content ?? rev.content;
    if (typeof content === 'string' && content) m.set(Number(rev.revid), { requested: p.title, title: p.title, content, revTimestamp: rev.timestamp, revid: Number(rev.revid) });
  }
  return m;
}
/** The revision of each article held on disk, as far as this process knows (after a restart: the one
 *  last applied, kept in the key-value store). Only revisions not held go into the grouped requests. */
const heldRev = new Map<string, number>();
const REVS_PER_REQUEST = 10;
/** Content of exact revisions. One copy is kept per article, the revision last read, under the
 *  article's title: after a restart, or while Wikipedia does not answer, it is there without asking
 *  again, and an article edited every few minutes on election night does not leave a copy of each
 *  revision behind in memory and on disk (the US House article is about 450 KB). Revisions not held are
 *  fetched by id, 10 to a request. Returns the pages (with when each was downloaded), how many were
 *  downloaded now, and the articles not read. */
async function revisionContents(list: { title: string; revid: number }[], urgent = false) {
  const pages = new Map<string, WikiPage & { fetchedAt: string }>(); const failed: string[] = []; let problem: string | undefined; let downloaded = 0;
  for (let i = 0; i < list.length; i += REVS_PER_REQUEST) {
    const chunk = list.slice(i, i + REVS_PER_REQUEST);
    // The first revision not held fetches, in one request, the chunk's revisions this process does not
    // hold; one missing from that answer (cut off, or held after all) is asked for on its own.
    const likely = chunk.filter((x) => heldRev.get(x.title) !== x.revid).map((x) => x.revid);
    let batch: Promise<Map<number, WikiPage>> | undefined;
    const revision = async (revid: number) => {
      if (likely.includes(revid)) { const got = (await (batch ||= fetchRevisions(likely, urgent))).get(revid); if (got) return got; }
      return (await fetchRevisions([revid], urgent)).get(revid);
    };
    for (const x of chunk) {
      try {
        const key = `wpb:article:${hash(x.title)}`;
        const fetcher = async () => {
          const p = await revision(x.revid);
          if (!p?.content) throw new Error(`Wikipedia returned no text for revision ${x.revid} of “${x.title}”`);
          downloaded++;
          return { ...p, requested: x.title };
        };
        // The copy held is used when it is this revision; another revision is replaced by this one.
        let r = await cached(key, 60 * 86400, fetcher, { grace: 0 });
        if (r.data?.revid !== x.revid) r = await cached(key, 60 * 86400, fetcher, { grace: 0, maxAgeSec: 0 });
        // Still another revision: the download failed and the older copy came back.
        if (r.data?.revid !== x.revid) throw new Error(`revision ${x.revid} of “${x.title}” could not be read`);
        heldRev.set(x.title, x.revid);
        pages.set(x.title, { ...r.data, fetchedAt: r.fetchedAt });
      } catch (e: any) { failed.push(x.title); problem ||= plainProblem(e); }
    }
  }
  return { pages, downloaded, failed, problem };
}

// ───────────────────────── Which article describes an election ─────────────────────────
const CURATED_ARTICLES: Record<string, string> = {
  'event:us-midterms-2026': '2026 United States House of Representatives elections',
  'event:pa-governor-2026': '2026 Pennsylvania gubernatorial election',
  'event:brazil-election-2026': '2026 Brazilian general election',
};
export function articleOf(e: Entity): string | undefined {
  if (e.attrs?.article) return e.attrs.article;
  if (CURATED_ARTICLES[e.id]) return CURATED_ARTICLES[e.id];
  const u: string | undefined = e.attrs?.url;
  if (u && /en\.wikipedia\.org\/wiki\//.test(u)) {
    const t = decodeURIComponent(u.split('/wiki/')[1]).replace(/_/g, ' ');
    if (!/electoral calendar|List of /i.test(t)) return t;
  }
  return undefined;
}
const isElection = (e: Entity) => e.type === 'event' && e.attrs?.category === 'election';
const placeOf = (e: Entity) => relsOfType(e.id, 'affects', 'out').map((r) => getEntity(r.to)).find((x) => x && ['country', 'state', 'city'].includes(x.type));
const countryOf = (id?: string): string | undefined => {
  let cur = id ? getEntity(id) : undefined;
  while (cur && cur.type !== 'country') cur = cur.parentId ? getEntity(cur.parentId) : undefined;
  return cur?.id;
};

// ───────────────────────── Applying an infobox to an election ─────────────────────────
type NewRel = Omit<Relationship, 'id' | 'origin'>;
const candidateRels = new Map<string, NewRel[]>(); // per election id, combined into one live batch

function personFor(c: Contender, e: Entity, countryId?: string): string | undefined {
  if (!c.name) return undefined;
  const linkName = c.link?.replace(/\s*\(.*\)$/, '');
  const found = findPerson([c.name, ...(linkName ? [linkName] : [])]);
  if (found) return found;
  if (!c.link) return undefined; // no article: listed on the election only
  const id = `person:wp-${slugify(c.link).slice(0, 60)}`;
  if (!getEntity(id)) {
    upsertEntity({
      id, type: 'person', name: linkName || c.name, depth: 'baseline', aliases: c.name !== linkName ? [c.name] : [],
      summary: `Candidate in the ${e.name}${c.party ? ` (${c.party})` : ''}. Added from the election’s Wikipedia article.`,
      facts: [{ label: 'Candidate in', value: e.name, sourceId: SRC, quality: 'community' }, ...(c.party ? [{ label: 'Party', value: c.party, sourceId: SRC, quality: 'community' } as Fact] : [])],
      attrs: { origin: 'wikipedia', wikipedia: c.link, nationality: countryOf(countryId) ? getEntity(countryOf(countryId)!)?.name : undefined }, sources: [SRC],
    } as Entity);
  }
  return id;
}

export function applyElectionInfo(e: Entity, article: string, info: ElectionInfo, meta: { fetchedAt: string; revTimestamp?: string; stale?: boolean }, knownPlace?: Entity) {
  const out = electionOutcome(info);
  const place = knownPlace || placeOf(e);
  const countryId = countryOf(place?.id);
  const prevStatus = e.attrs?.status;
  const status = out.status === 'completed' ? 'completed' : out.status === 'counting' ? 'results-pending'
    // An election whose day has passed stays "outcome not recorded" until its article has a result:
    // only one that is still ahead goes back to "scheduled".
    : prevStatus === 'outcome-not-recorded' ? (String(e.attrs?.endDate || e.attrs?.date || '').slice(0, 10) >= today() ? 'scheduled' : 'outcome-not-recorded') : (prevStatus || 'scheduled');
  const contenders = out.ranked.slice(0, 10).map((c) => ({ ...c, personId: personFor(c, e, place?.id), partyId: c.party && countryId ? findParty(c.party, countryId) || (c.partyLink ? findParty(c.partyLink, countryId) : undefined) : undefined }));
  e.attrs = {
    ...(e.attrs || {}), status, article, url: wikiUrl(article),
    election: {
      article, url: wikiUrl(article), title: info.title, legislative: info.legislative, dates: info.dates, turnout: info.turnout, majority: info.majority,
      pollsUrl: info.pollsArticle && !info.pollsArticle.startsWith('#') ? wikiUrl(info.pollsArticle) : info.pollsArticle ? `${wikiUrl(article)}${info.pollsArticle}` : undefined,
      before: info.before, winner: out.winner, status: out.status, contenders, fetchedAt: meta.fetchedAt, revTimestamp: meta.revTimestamp, stale: meta.stale,
    },
  };
  if (!e.attrs.date && info.dates[0]) e.attrs.date = info.dates[0];
  if (!e.attrs.endDate && info.dates.length > 1) e.attrs.endDate = info.dates.at(-1);
  const facts = (e.facts || []).filter((f) => f.sourceId !== SRC);
  const fct = (label: string, value: string | number, o: Partial<Fact> = {}): Fact => ({ label, value, sourceId: SRC, quality: 'community', retrievedAt: meta.fetchedAt, ...o });
  if (out.winner) {
    const lead = out.leader;
    facts.unshift(fct(info.legislative ? 'Result — largest party / head of government' : 'Winner', `${out.winner.name}${out.winner.party ? ` (${out.winner.party})` : ''}`,
      { note: lead && (lead.pct != null || lead.seats != null) ? `Top result: ${lead.name || lead.party}${lead.pct != null ? ` ${lead.pct}%` : ''}${lead.seats != null ? `, ${lead.seats} seats` : ''}. Per the Wikipedia article (revision ${meta.revTimestamp?.slice(0, 16).replace('T', ' ') || 'latest'} UTC); official results come from the electoral authority.` : undefined }));
  } else if (out.status === 'counting') facts.unshift(fct('Result', 'Counting or results not final', { note: out.leader ? `Leading so far per Wikipedia: ${out.leader.name || out.leader.party}${out.leader.pct != null ? ` (${out.leader.pct}%)` : ''}.` : undefined }));
  if (info.turnout != null) facts.push(fct('Turnout', `${info.turnout}%`));
  if (contenders.length && out.status === 'scheduled') facts.push(fct('Main candidates', contenders.slice(0, 6).map((c) => `${c.name || c.party}${c.party && c.name ? ` (${c.party})` : ''}`).join('; ')));
  e.facts = facts.map((f) => (f.label === 'Status' ? { ...f, value: status.replace(/-/g, ' '), note: `From the election article’s infobox, retrieved ${meta.fetchedAt.slice(0, 16).replace('T', ' ')} UTC.` } : f));
  candidateRels.set(e.id, contenders.filter((c) => c.personId).map((c) => ({ from: c.personId!, to: e.id, type: 'candidate_in', role: c.party, sourceId: SRC })));
  return out;
}

/** Candidate links of every election, as one live batch (no change is recorded here: see refreshElectionDetails). */
function flushCandidateRels() { setLiveRels('election-candidates', [...candidateRels.values()].flat()); }

/** Change feed: polls closing (counting) and results declared, national and local. Recorded once per
 *  run, after the articles are read; `partial`: some articles could not be read, so a first run does
 *  not take this as its baseline (results found later would otherwise be announced as news). */
function emitElectionChanges(partial = false, ctx?: JobContext) {
  const items: Change[] = [];
  for (const e of entities.values()) {
    const el = e.attrs?.election;
    if (!isElection(e) || !el || (el.status !== 'counting' && el.status !== 'completed')) continue;
    const local = (e.attrs?.scope || 'national') !== 'national';
    const place = placeOf(e);
    const winnerId = el.winner?.name ? findPerson([el.winner.name, ...(el.winner.link ? [el.winner.link.replace(/\s*\(.*\)$/, '')] : [])]) : undefined;
    const c: Change = {
      key: `election:${e.id}:${el.status}${el.winner?.name ? `:${slugify(el.winner.name)}` : ''}`, kind: 'election', entityIds: [e.id, ...(place ? [place.id] : []), ...(winnerId ? [winnerId] : [])],
      title: el.status === 'completed' && el.winner?.name ? `${e.name}: won by ${el.winner.name}${el.winner.party ? ` (${el.winner.party})` : ''}` : `${e.name}: polls closed, counting under way`,
      detail: `From the election’s Wikipedia article (revision of ${el.revTimestamp ? `${el.revTimestamp.slice(0, 16).replace('T', ' ')} UTC` : 'unknown time'}); official results come from the electoral authority.`, url: el.url, sourceId: SRC, quality: 'community',
      importance: el.status === 'completed' ? (local ? 6 : 9) : (local ? 4 : 6), at: el.revTimestamp || el.fetchedAt || new Date().toISOString(),
    };
    items.push(lateFound(ctx, c, 'the election articles on Wikipedia'));
  }
  return emitNew('elections', items, undefined, { minBaseline: partial ? Infinity : 1 });
}

// ───────────────────────── Refresh: revision checks, then revised articles ─────────────────────────
/** Election night: from the day before polling day to three days after its last day. */
export function electionPhase(date: string, endDate: string | undefined, day = today()): 'night' | 'polling' | 'hot' | 'cold' {
  const end = (endDate || date).slice(0, 10), start = date.slice(0, 10);
  if (day >= start && day <= addDaysIso(end, 1)) return 'polling';
  if (day >= addDaysIso(start, -1) && day <= addDaysIso(end, 3)) return 'night';
  if (end >= addDaysIso(day, -10) && end <= addDaysIso(day, 2)) return 'hot';
  return 'cold';
}
/** How soon to look again: 5 minutes while polls are open or results come in, 10 around them. */
export const nightCadence = (phases: string[]) => (phases.includes('polling') ? 5 * 60_000 : phases.includes('night') ? 10 * 60_000 : undefined);

export interface DetailsRun { at: string; window: number; night: number; checked: number; read: number; updated: number; changed: boolean; stale: boolean; fetchedAt?: string; nextInMs?: number; recorded: number; detail: string; problem?: string;
  /** The latest edit of any article checked (Wikipedia's own revision time). */ newest?: string; }
let lastDetails: DetailsRun | null = null;
/** Which revision of each article is applied to its election in this process (a restart re-applies). */
const applied = new Map<string, number>();
const REVS_KV = 'elections:revs';
/** Per election in the window: the revision last applied and when a check last found it the latest
 *  (kept across restarts). When the revisions cannot be checked, that revision is applied again from
 *  its stored copy, labelled with that time, rather than showing no result at all. */
const APPLIED_KV = 'elections:applied';
type Kept = Record<string, { title: string; revid: number; checkedAt?: string }>;
const LAST_CHECK_KV = 'elections:last-check';
export async function refreshElectionDetails(ctx?: JobContext): Promise<DetailsRun> {
  const day = today();
  const from = dayOffset(-150), to = dayOffset(430);
  const items = [...entities.values()].filter(isElection).map((e) => ({ e, article: articleOf(e), date: String(e.attrs?.date || ''), end: String(e.attrs?.endDate || e.attrs?.date || '') }))
    .filter((x) => x.article && x.end >= from && x.date <= to).map((x) => ({ ...x, phase: electionPhase(x.date, x.end, day) }));
  const nightTitles = new Set(items.filter((x) => x.phase === 'night' || x.phase === 'polling').map((x) => x.article!));
  const titles = [...new Set(items.map((x) => x.article!))];
  // Night articles first, as urgent requests (they go ahead of bulk loads to Wikipedia).
  const ordered = [...titles.filter((t) => nightTitles.has(t)), ...titles.filter((t) => !nightTitles.has(t))];
  const checkedAt = new Date().toISOString();
  const kept = kvGet<Kept>(APPLIED_KV, {});
  let revs = new Map<string, WikiPage>(); let problem: string | undefined;
  try {
    const night = ordered.filter((t) => nightTitles.has(t)), rest = ordered.filter((t) => !nightTitles.has(t));
    revs = new Map([...(night.length ? await latestRevisions(night, true) : []), ...(await latestRevisions(rest))]);
  } catch (e: any) { problem = `revisions not checked: ${plainProblem(e)}`; }
  // The revision to apply: the latest when the check worked; else the one applied last (kept).
  const target = (x: (typeof items)[number]) => {
    const r = revs.get(x.article!); if (r) return r.revid && !r.missing ? r.revid : undefined;
    const k = kept[x.e.id]; return problem && k?.title === x.article ? k.revid : undefined;
  };
  // Content only of articles revised since they were applied here.
  const want = items.filter((x) => { const rv = target(x); return rv && applied.get(x.e.id) !== rv; });
  let pages = new Map<string, WikiPage & { fetchedAt: string }>(); let read = 0;
  if (want.length) {
    for (const k of Object.values(kept)) if (!heldRev.has(k.title)) heldRev.set(k.title, k.revid); // after a restart: what was applied is held
    const uniq = [...new Map(want.map((x) => [x.article!, { title: x.article!, revid: target(x)! }])).values()];
    const got = await revisionContents(uniq, want.some((x) => nightTitles.has(x.article!)));
    pages = got.pages; read = got.downloaded;
    if (got.failed.length) problem = `${problem ? `${problem}; ` : ''}${got.failed.length} article${got.failed.length === 1 ? '' : 's'} not read: ${got.problem}`;
  }
  let updated = 0, fromKept = 0;
  for (const x of want) {
    const p = pages.get(x.article!); if (!p?.content) continue;
    const info = parseElectionInfobox(p.content); if (!info) continue;
    // From an answer of this run: current as of the check. From a stored copy while the check failed:
    // labelled as an older read, with the last time a check found that revision the latest.
    const checked = revs.has(x.article!);
    applyElectionInfo(x.e, p.title, info, { fetchedAt: checked ? checkedAt : kept[x.e.id]?.checkedAt || p.fetchedAt, revTimestamp: p.revTimestamp, stale: !checked });
    applied.set(x.e.id, p.revid || target(x)!); updated++; if (!checked) fromKept++;
  }
  // Every article checked is current as of the check, revised or not.
  for (const x of items) if (revs.get(x.article!)?.revid === applied.get(x.e.id) && x.e.attrs?.election) { x.e.attrs.election.checkedAt = checkedAt; x.e.attrs.election.stale = false; }
  const next: Kept = {};
  for (const x of items) {
    const a = applied.get(x.e.id); if (!a) continue;
    const at = revs.get(x.article!)?.revid === a ? checkedAt : kept[x.e.id]?.revid === a ? kept[x.e.id].checkedAt : undefined;
    next[x.e.id] = { title: x.article!, revid: a, ...(at ? { checkedAt: at } : {}) };
  }
  kvSet(APPLIED_KV, next);
  flushCandidateRels();
  const stale = !!problem;
  if (!stale) kvSet(LAST_CHECK_KV, checkedAt);
  // A first baseline needs every election followed: national ones come from the live-data chain's
  // calendar step, state and city ones from its local step. Until both have loaded in this process, no
  // baseline is taken, or the results of elections loaded later would be announced as news.
  const listsLoaded = !!liveStatus['elections']?.ok && !!liveStatus['local-elections']?.ok;
  const rec = emitElectionChanges(stale || !listsLoaded, ctx);
  normalizeEventStatus();
  // Changed = an article was revised (or an election entered or left the window) since the last run,
  // judged against the last run kept across restarts.
  const sig = hash([...applied.entries()].filter(([id]) => items.some((x) => x.e.id === id)).map(([id, r]) => `${id}@${r}`).sort().join('|'));
  const changed = !stale && sig !== kvGet<string | null>(REVS_KV, null);
  if (!stale) kvSet(REVS_KV, sig);
  const phases = items.map((x) => x.phase);
  const night = phases.filter((p) => p === 'night' || p === 'polling').length;
  const nextInMs = nightCadence(phases);
  const detail = `${items.length} election articles ${revs.size ? 'checked for revisions' : 'in the window'}${read ? `, ${read} revised read` : ''}${night ? `; ${night} near polling day, checked every ${Math.round((nextInMs || 0) / 60_000)} minutes` : ''}${rec.recorded ? `; ${rec.recorded} result${rec.recorded === 1 ? '' : 's'} recorded` : ''}${problem ? `; ${problem}` : ''}${fromKept ? `; ${fromKept} shown from the revision read before` : ''}`;
  const newest = [...revs.values()].map((p) => p.revTimestamp).filter((x): x is string => !!x).sort().at(-1);
  lastDetails = { at: checkedAt, window: items.length, night, checked: revs.size, read, updated, changed, stale, fetchedAt: stale ? lastDetails?.fetchedAt || kvGet<string | undefined>(LAST_CHECK_KV, undefined) : checkedAt, nextInMs, recorded: rec.recorded, detail, problem, newest };
  return lastDetails;
}

// ───────────────────────── Local elections ─────────────────────────
const MAYOR_TITLE: Record<string, string> = { 'Washington, D.C.': 'Washington, D.C.,' };
export function localElectionTitles(years: number[], states: string[], cities: { name: string; us: boolean }[]) {
  const out: { title: string; scope: 'state' | 'city'; office: string; place: string }[] = [];
  for (const y of years) {
    for (const st of states) {
      out.push({ title: `${y} ${st} gubernatorial election`, scope: 'state', office: 'Governor', place: st });
      out.push({ title: `${y} United States Senate election in ${st}`, scope: 'state', office: 'U.S. Senate', place: st });
      out.push({ title: `${y} United States Senate special election in ${st}`, scope: 'state', office: 'U.S. Senate (special)', place: st });
    }
    for (const c of cities) {
      out.push({ title: `${y} ${MAYOR_TITLE[c.name] || c.name} mayoral election`, scope: 'city', office: 'Mayor', place: c.name });
      if (!c.us) out.push({ title: `${y} ${c.name} municipal election`, scope: 'city', office: 'Municipal council & mayor', place: c.name });
    }
  }
  return out;
}

/** US state and big-city races, read with the live-data job's age limit. Candidate links only: the
 *  results are recorded once per run by refreshElectionDetails, after every article is read. */
export async function loadLocalElections(ctx?: JobContext) {
  const y = new Date().getFullYear();
  const states = [...entities.values()].filter((e) => e.type === 'state' && e.parentId === 'country:USA' && !/Puerto Rico|Guam|Virgin|Samoa|Mariana|District of Columbia/.test(e.name));
  // Curated cities everywhere, plus US cities with a mayor on Wikidata (≥ 250,000 people).
  const cities = [...entities.values()].filter((e) => e.type === 'city' && (e.depth === 'curated' || (e.attrs?.mayorSource && (e.parentId?.startsWith('state:US-') || e.parentId === 'country:USA'))));
  const usCity = (c: Entity) => c.parentId?.startsWith('state:US-') || c.parentId === 'country:USA';
  const wanted = localElectionTitles([y - 1, y, y + 1], states.map((s) => s.name), cities.map((c) => ({ name: c.name, us: usCity(c) })));
  // Elections already described elsewhere (national calendar, curated) are not duplicated as local ones.
  const known = new Set([...entities.values()].filter((e) => isElection(e) && e.attrs?.origin !== 'wikipedia-local').map((e) => articleOf(e)).filter(Boolean));
  const r = await wikiBatch(wanted.map((w) => w.title), 'content', 12 * 3600, ctx ? { maxAgeSec: ctx.maxAgeSec, grace: 0 } : {});
  const from = dayOffset(-150), to = dayOffset(430);
  const rels: NewRel[] = []; let n = 0;
  const seen = new Set<string>();
  for (const [i, p] of r.pages.entries()) {
    const w = wanted[i];
    if (!p.content || seen.has(p.title) || known.has(p.title)) continue;
    const info = parseElectionInfobox(p.content); if (!info?.dates.length) continue;
    const date = info.dates[0], end = info.dates.at(-1)!;
    if (end < from || date > to) continue;
    seen.add(p.title);
    const place = w.scope === 'state' ? states.find((s) => s.name === w.place) : cities.find((c) => c.name === w.place);
    if (!place) continue;
    const id = `event:local-${slugify(p.title).slice(0, 80)}`;
    const held = end < today();
    const e = upsertEntity({
      id, type: 'event', name: p.title, depth: 'baseline',
      summary: `${w.office} election — ${place.name}, ${date}${end !== date ? ` to ${end}` : ''}. Candidates and results from the Wikipedia article; official results come from the election authority.`,
      facts: [{ label: 'Date', value: end !== date ? `${date} – ${end}` : date, sourceId: SRC, quality: 'community' }, { label: 'Office', value: w.office, sourceId: SRC, quality: 'community' }, { label: 'Status', value: held ? 'outcome not recorded' : 'scheduled', sourceId: SRC, quality: 'community' }],
      attrs: { category: 'election', scope: w.scope === 'state' ? 'state' : 'city', office: w.office, date, endDate: end !== date ? end : undefined, status: held ? 'outcome-not-recorded' : 'scheduled', article: p.title, url: wikiUrl(p.title), origin: 'wikipedia-local' },
      sources: [SRC],
    } as Entity);
    rels.push({ from: id, to: place.id, type: 'affects', sourceId: SRC });
    if (w.scope === 'city' && place.parentId?.startsWith('state:')) rels.push({ from: id, to: place.parentId, type: 'affects', sourceId: SRC });
    applyElectionInfo(e, p.title, info, { fetchedAt: r.fetchedAt, revTimestamp: p.revTimestamp, stale: r.stale }, place);
    if (p.revid) applied.set(id, p.revid);
    n++;
  }
  setLiveRels('wp-local-elections', rels);
  flushCandidateRels();
  return { detail: `${n} state and city elections (${y - 1}–${y + 1}) from ${wanted.length} possible article titles`, fetchedAt: r.fetchedAt, stale: r.stale };
}

// ───────────────────────── Candidate policies (on request) ─────────────────────────
const POSITION_SECTION = /^(political positions|political views|positions|platform|policies|policy positions|political stances|campaign positions|views)$/i;

async function positionsSection(title: string) {
  return cached(`wp:positions:${title}`, 7 * 86400, async () => {
    const sec = await fetchJson(`${WP}?action=parse&page=${encodeURIComponent(title)}&prop=sections&format=json&formatversion=2&redirects=1`, WP_UA, 20000);
    const s = (sec?.parse?.sections || []).find((x: any) => POSITION_SECTION.test(plain(x.line || '')));
    if (!s) return null;
    const body = await fetchJson(`${WP}?action=parse&page=${encodeURIComponent(title)}&section=${s.index}&prop=wikitext&format=json&formatversion=2&redirects=1`, WP_UA, 20000);
    const text = plain(String(body?.parse?.wikitext || '').replace(/^=+[^=\n]+=+\s*$/gm, ' ').replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, ''));
    return text ? { text: sentences(text, 700)!, url: `${wikiUrl(title)}#${encodeURIComponent(String(s.anchor || s.line).replace(/ /g, '_'))}`, heading: plain(s.line) } : null;
  });
}

export async function electionCandidates(id: string) {
  const e = getEntity(id);
  if (!e || !isElection(e)) return null;
  const el = e.attrs?.election;
  const article = articleOf(e);
  if (!el && !article) return { id, unavailable: true, reason: 'No Wikipedia article is linked to this election yet, so candidates and results are not available.' };
  const contenders: any[] = (el?.contenders || []).slice(0, 8);
  const partyTitles = [...new Set(contenders.map((c) => c.partyLink).filter(Boolean))] as string[];
  const posTitles = contenders.filter((c) => c.link).map((c) => `Political positions of ${c.link.replace(/\s*\(.*\)$/, '')}`);
  const [lead, parties, positions] = await Promise.all([
    article ? wikiBatch([article], 'extract', 24 * 3600).catch(() => null) : null,
    partyTitles.length ? wikiBatch(partyTitles, 'content', 7 * 86400).catch(() => null) : null,
    posTitles.length ? wikiBatch(posTitles, 'extract', 7 * 86400).catch(() => null) : null,
  ]);
  const partyInfo = new Map((parties?.pages || []).filter((p) => p.content).map((p) => [p.requested, { ...parsePartyInfobox(p.content!), title: p.title }]));
  const posByReq = new Map((positions?.pages || []).filter((p) => p.extract).map((p) => [p.requested, p]));
  let sectionCalls = 0;
  const rows = [];
  for (const c of contenders) {
    const pi = c.partyLink ? partyInfo.get(c.partyLink) : undefined;
    const pos = c.link ? posByReq.get(`Political positions of ${c.link.replace(/\s*\(.*\)$/, '')}`) : undefined;
    let positionsText: { text: string; url: string; kind: 'article' | 'section'; heading?: string } | undefined;
    if (pos?.extract) positionsText = { text: sentences(pos.extract, 700)!, url: wikiUrl(pos.title), kind: 'article' };
    else if (c.link && sectionCalls < 6) {
      sectionCalls++;
      try { const s = (await positionsSection(c.link)).data; if (s) positionsText = { ...s, kind: 'section' }; } catch { /* optional */ }
    }
    rows.push({
      name: c.name, party: c.party, partyId: c.partyId, partyUrl: pi?.title ? wikiUrl(pi.title) : c.partyLink ? wikiUrl(c.partyLink) : undefined,
      personId: c.personId, person: c.personId ? stub(c.personId) : null, url: c.link ? wikiUrl(c.link) : undefined, runningMate: c.runningMate,
      ideology: pi?.ideology || [], position: pi?.position, international: pi?.international, positions: positionsText,
      votes: c.votes, pct: c.pct, seats: c.seats, seatsBefore: c.seatsBefore, electoralVotes: c.electoralVotes, firstRoundPct: c.firstRoundPct,
    });
  }
  return {
    id, article, url: article ? wikiUrl(article) : undefined, lead: sentences(lead?.pages[0]?.extract, 900), status: el?.status, winner: el?.winner, legislative: el?.legislative,
    before: el?.before, turnout: el?.turnout, majority: el?.majority, pollsUrl: el?.pollsUrl, revTimestamp: el?.revTimestamp, fetchedAt: el?.fetchedAt,
    candidates: rows, sourceId: SRC,
  };
}

export function electionDetailsStatus() { return lastDetails; }
/** For tests: forget what this process applied, as a restart does (the key-value store is kept). */
export const _electionsTest = { restart: () => { applied.clear(); heldRev.clear(); lastDetails = null; } };

export function startElectionDetails() {
  const run = async (ctx?: JobContext) => {
    try { const d = await refreshElectionDetails(ctx); liveStatus['election-results'] = { ok: true, at: d.at, detail: d.detail, fetchedAt: d.fetchedAt, stale: d.stale, sourceId: SRC }; return d; }
    catch (e: any) { liveStatus['election-results'] = { ok: false, at: new Date().toISOString(), detail: e.message, fetchedAt: liveStatus['election-results']?.fetchedAt, sourceId: SRC }; throw e; }
  };
  // The first reading is part of the start-up refresh (announced as "live-data"), so this job's first
  // run is 30 minutes after start; afterwards open pages are told only when an article was revised.
  // Every run asks for the latest revision of each article (cheap) and reads revised ones; around
  // polling day it asks to run again within 5 to 10 minutes.
  registerJob({
    id: 'election-results', label: 'Election results and candidates (Wikipedia articles)', group: 'politics', everyMs: 30 * 60_000, firstDelayMs: 30 * 60_000, sourceIds: [SRC],
    // Some of the sixty-odd articles in the window are edited every week: none in a week means the answers stopped changing.
    expectNewestDays: 7,
    rhythm: 'edited as results come in: checked every 30 minutes, every 5 to 10 minutes around polling day',
    run: async (ctx) => {
      const d = await run(ctx);
      if (d.changed) publish('elections');
      return { detail: d.detail, fresh: !d.stale, fetchedAt: d.fetchedAt, newest: d.newest, changed: d.changed, recorded: d.recorded, nextInMs: d.nextInMs, counts: { checked: d.checked, read: d.read, nearPollingDay: d.night } };
    },
  });
  return () => run().catch(() => undefined);
}
