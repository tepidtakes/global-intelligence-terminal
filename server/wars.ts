// Wars & factions: the sides of every war inside Wikipedia's List of ongoing armed conflicts (CC BY-SA),
// read from the infobox of each war's own article; the wars between states; armed groups as profiles;
// and the map's two views of who is fighting ("Who is fighting" and "Sides in one war").
// Each row of the conflict list links to the wars inside it (the "2026 Iran war" sits under
// the "Arab–Israeli/Iran–Israel proxy wars" row). Every linked article's infobox is read:
// the row's own article gives the umbrella's sides; any other linked war that its own
// infobox calls ongoing becomes a theatre with its own sides.
import { entities, getEntity, upsertEntity, setLiveRels, countryIdByName, stub, listByType, relsOfType } from './graph.js';
import { conflicts, warInfos, INTENSITY, type ConflictRow, type Participant, type WarInfo } from './worldEvents.js';
import { liveStatus } from './augment.js';
import { registerLayer } from './mapRegistry.js';
import type { CacheOpts } from './cache.js';
import type { JobContext } from './schedule.js';
import type { Entity, Fact, Relationship } from '../shared/types.js';

type NewRel = Omit<Relationship, 'id' | 'origin'>;
type LoadResult = { detail: string; fetchedAt: string; stale: boolean };
let retrieved = ''; // fetch time of the batch being loaded, stamped on its facts
const fct = (label: string, value: string | number, sourceId: string, quality: Fact['quality'], o: Partial<Fact> = {}): Fact => ({ label, value, sourceId, quality, ...(retrieved ? { retrievedAt: retrieved } : {}), ...o });
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fmtDay = (d?: string) => d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
/** How a step reads its source: at most the job's age limit, waiting for a fresh copy (no grace). */
const readOpts = (ctx?: JobContext): CacheOpts => (ctx ? { maxAgeSec: ctx.maxAgeSec, grace: 0 } : {});

// ───────────────────────── War sides & theatres ─────────────────────────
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

export async function loadWarSides(ctx?: JobContext): Promise<LoadResult> {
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
/** A war between states: at least two sides each have a current, main state belligerent that is not
 *  also listed on another side (rival authorities of one country, e.g. Somalia/Somaliland, don't count). */
const isInterstate = (sides: ReturnType<typeof sidesView>) => {
  const sets = sides.map((s) => new Set(s.participants.filter((p) => p.type === 'country' && p.role === 'main' && !p.former).map((p) => p.id)));
  return sets.filter((set, i) => [...set].some((id) => !sets.some((other, j) => j !== i && other.has(id)))).length >= 2;
};
const conflictView = (e: Entity) => {
  const sides = sidesView(e);
  return {
    ...stub(e.id)!, kind: e.attrs?.kind || 'listed', parentId: e.parentId, intensity: e.attrs?.intensity, intensityLabel: INTENSITY[e.attrs?.intensity as keyof typeof INTENSITY]?.label,
    startYear: e.attrs?.startYear, startDate: e.attrs?.startDate, statusText: e.attrs?.statusText, url: e.attrs?.url, sidesUrl: e.attrs?.sidesUrl, yearly: e.attrs?.yearly || [], status: e.attrs?.status,
    sides, summaryLine: sides.length >= 2 ? sidesSummary(e.attrs!.sides) : null, interstate: isInterstate(sides), longRunning: !!e.attrs?.longRunning,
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
  return { conflicts, interstate, status: liveStatus.conflicts || null, sidesStatus: liveStatus['war-sides'] || null, sourceId: 'wikipedia-conflicts' };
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
// which the map shows (as it showed the 503 these layers gave in server/index.ts).
const countryIso = (id: string) => getEntity(id)?.iso3;
/** "Who is fighting": states fighting in ongoing wars (wherever the fighting is), by the deadliest war they fight in. */
export async function partiesLayer() {
  const values: Record<string, string> = {}; const detail: Record<string, string[]> = {}; const rank: Record<string, number> = {};
  // Long-running conflicts are left out: their infobox sides span decades of history.
  for (const e of listByType('event').filter((x) => isOngoingConflict(x) && !x.attrs?.longRunning && (x.attrs?.sides || []).length >= 2)) {
    for (const s of sidesView(e)) for (const p of s.participants) {
      if (p.type !== 'country' || p.former) continue;
      const iso = countryIso(p.id); if (!iso) continue;
      const r = p.role === 'main' ? rankOf(e) : 0;
      (detail[iso] ||= []).push(`${e.name} (side ${s.letter}${p.role === 'main' ? '' : `, ${(p.roleLabel || 'supporting').toLowerCase()}`})`);
      if (p.role === 'main' && (rank[iso] == null || r > rank[iso])) { rank[iso] = r; values[iso] = e.attrs!.intensity; }
      else if (p.role !== 'main' && rank[iso] == null) values[iso] = 'supporter';
    }
  }
  if (!Object.keys(values).length) throw new Error(liveStatus['war-sides']?.ok === false ? `War sides unavailable: ${liveStatus['war-sides'].detail}` : 'War sides are still loading (they are read from each war’s Wikipedia article) — try again in a minute.');
  return { kind: 'ordinal', label: 'Countries fighting in wars — deadliest war each fights in, wherever it is fought',
    categories: [...(Object.keys(INTENSITY) as (keyof typeof INTENSITY)[]).map((k) => ({ key: k, label: `Fighting in a ${INTENSITY[k].label.toLowerCase()}` })), { key: 'supporter', label: 'Supporting a side, or otherwise involved (not fighting)' }],
    values, detail: Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, [...new Set(v)].slice(0, 4).join(' · ')])), sourceIds: ['wikipedia-conflicts'],
    note: 'Belligerents as listed in each war’s Wikipedia infobox. Non-state armed groups are not on the map — open a war to see them.', fetchedAt: liveStatus['war-sides']?.at };
}
/** "Sides in one war": `war:<id>`, or `war` for the deadliest war with the most states taking part. */
export async function warLayer(layer: string) {
  let e = layer.startsWith('war:') ? getEntity(layer.slice(4)) : undefined;
  if (!e) {
    // Default: the deadliest war with the most states taking part (e.g. the 2026 Iran war).
    const countries = (x: Entity) => sidesView(x).flatMap((s) => s.participants).filter((p) => p.type === 'country' && p.role === 'main' && !p.former).length;
    e = listByType('event').filter((x) => isOngoingConflict(x) && (x.attrs?.sides || []).length >= 2).sort((a, b) => rankOf(b) - rankOf(a) || countries(b) - countries(a))[0];
  }
  if (!e || (e.attrs?.sides || []).length < 2) throw new Error('War sides are still loading — try again in a minute.');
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
  return { kind: 'categorical', label: `${e.name} — sides`, categories, values, detail, warId: e.id, sourceIds: ['wikipedia-conflicts'],
    note: `States only; armed groups on each side are listed on the war’s page. Sides as given in the Wikipedia infobox of “${e.attrs?.sidesTitle || e.name}”.` };
}
registerLayer('conflicts:parties', partiesLayer);
registerLayer('war', warLayer);
