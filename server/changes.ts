// The change feed: every notable change the live modules detect, stored once with the entities
// it concerns. Alerts (per user), notes ("what changed since you last edited this") and the map
// all read from it. Producers hand over their current items with emitNew(); only items not seen
// before become changes, and a producer's very first run just records what exists (a baseline),
// so starting the terminal never floods the feed with old news.
import { db, all, get, run, now } from './db.js';
import type { DataQuality } from '../shared/types.js';
import { currentRun, type LateWhy } from './runScope.js';

db.exec(`
CREATE TABLE IF NOT EXISTS change_feed (
  key TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT, url TEXT, source_id TEXT, quality TEXT,
  importance INTEGER NOT NULL, magnitude REAL, grp TEXT, at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS change_feed_created_idx ON change_feed(created_at);
CREATE TABLE IF NOT EXISTS change_entities (change_key TEXT NOT NULL, entity_id TEXT NOT NULL, PRIMARY KEY (change_key, entity_id));
CREATE INDEX IF NOT EXISTS change_entities_entity_idx ON change_entities(entity_id);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL);
`);
// A change owned by one reader (their alert deliveries failing, naming their rules) is shown and
// matched only for them; rows without an owner (every earlier one) are public, as before.
if (!(db.prepare('PRAGMA table_info(change_feed)').all() as any[]).some((c) => c.name === 'owner')) db.exec('ALTER TABLE change_feed ADD COLUMN owner TEXT');

type CoreKind = 'news' | 'signal' | 'election' | 'leader' | 'conflict' | 'market' | 'fx' | 'yield' | 'rate' | 'econ' | 'econ-upcoming' | 'sanctions' | 'tariff' | 'igo' | 'mayor' | 'data' | 'source';
/** The core kinds, plus any a feature module adds with registerChangeKind (disaster alerts, shipping…). */
export type ChangeKind = CoreKind | (string & {});
export const CHANGE_KINDS: Record<string, { label: string; icon: string }> = {
  news: { label: 'Corroborated news', icon: '📰' }, signal: { label: 'Leadership & election signals', icon: '📣' }, election: { label: 'Election results', icon: '🗳' },
  leader: { label: 'New leaders', icon: '🏛' }, conflict: { label: 'Conflict changes', icon: '⚔' }, market: { label: 'Price moves', icon: '📈' },
  fx: { label: 'Currency moves', icon: '💱' }, yield: { label: 'Bond-yield moves', icon: '🏦' }, rate: { label: 'Policy-rate changes', icon: '🏦' },
  econ: { label: 'Economic data released', icon: '📊' }, 'econ-upcoming': { label: 'Economic data due soon', icon: '⏰' }, sanctions: { label: 'Sanctions designations', icon: '⛔' },
  tariff: { label: 'Tariff actions', icon: '🚧' }, igo: { label: 'Summits, assemblies & votes', icon: '🗓' }, mayor: { label: 'New mayors', icon: '🏙' }, data: { label: 'Data discrepancies', icon: '⚠' },
  source: { label: 'Data sources stopped or recovered', icon: '📡' },
};

/** Add a kind of change from a feature module, so alert rules and the inbox can name it. */
export function registerChangeKind(kind: string, label: string, icon: string) {
  if (!/^[a-z][a-z-]{1,30}$/.test(kind)) throw new Error(`Change kind “${kind}” must be a short lowercase word`);
  if (CHANGE_KINDS[kind] && CHANGE_KINDS[kind].label !== label) throw new Error(`Change kind “${kind}” is already registered as “${CHANGE_KINDS[kind].label}”`);
  CHANGE_KINDS[kind] = { label, icon };
}

export interface Change {
  key: string; kind: ChangeKind; entityIds: string[]; title: string; detail?: string; url?: string; sourceId: string; quality: DataQuality;
  /** 1–10: how much the change matters (alerts filter on it). */ importance: number;
  /** Size of a move (percent or basis points) for market kinds; rules compare it with their thresholds. */ magnitude?: number;
  /** Changes in one group are versions of the same event (a price move crossing 2 %, then 5 %): views show the largest. */ grp?: string;
  /** One reader's own change (a user id): only that reader sees it, and only their rules hear it. Unset: public. */ owner?: string;
  at: string;
}
export interface StoredChange extends Change { createdAt: string; }

// ───────────────────────── Small key–value store (producer state) ─────────────────────────
export function kvGet<T>(k: string, fallback: T): T {
  const r = get<any>('SELECT v FROM kv WHERE k = ?', k);
  if (!r) return fallback;
  try { return JSON.parse(r.v) as T; } catch { return fallback; }
}
export function kvSet(k: string, v: unknown) {
  run('INSERT INTO kv (k, v, updated_at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at', k, JSON.stringify(v), now());
}

// ───────────────────────── Recording ─────────────────────────
const listeners: ((c: Change) => void)[] = [];
/** Called for every new change (the alert engine subscribes). */
export function onChange(fn: (c: Change) => void) { listeners.push(fn); }

const clampImp = (n: number) => Math.max(1, Math.min(10, Math.round(n)));
/** Store a change once (by key) and notify listeners. Returns false if it was already recorded. */
export function recordChange(c: Change): boolean {
  const ts = now();
  const r = run('INSERT OR IGNORE INTO change_feed (key, kind, title, detail, url, source_id, quality, importance, magnitude, grp, at, created_at, owner) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    c.key, c.kind, c.title.slice(0, 400), c.detail?.slice(0, 1000) ?? null, c.url ?? null, c.sourceId, c.quality, clampImp(c.importance), c.magnitude ?? null, c.grp ?? null, c.at, ts, c.owner ?? null);
  if (!r.changes) return false;
  for (const id of new Set(c.entityIds)) run('INSERT OR IGNORE INTO change_entities (change_key, entity_id) VALUES (?,?)', c.key, id);
  for (const fn of listeners) { try { fn({ ...c, importance: clampImp(c.importance) }); } catch (e: any) { console.warn('[changes] listener failed:', e.message); } }
  return true;
}

const entityListeners: ((c: StoredChange, added: string[]) => void)[] = [];
/** Called when entities are attached to a change already recorded (the alert engine offers it again
 *  to the rules that now match it). */
export function onEntitiesAdded(fn: (c: StoredChange, added: string[]) => void) { entityListeners.push(fn); }
/** Attach entities found later to a recorded change (a story re-tagged once the knowledge web knows a
 *  new organisation). The change itself is not altered; returns the ids that were new to it. */
export function addEntities(key: string, ids: string[]): string[] {
  if (!get('SELECT 1 AS x FROM change_feed WHERE key = ?', key)) return [];
  const added: string[] = [];
  for (const id of new Set(ids)) if (id && run('INSERT OR IGNORE INTO change_entities (change_key, entity_id) VALUES (?,?)', key, id).changes) added.push(id);
  if (!added.length) return added;
  const c = getChange(key)!;
  for (const fn of entityListeners) { try { fn(c, added); } catch (e: any) { console.warn('[changes] listener failed:', e.message); } }
  return added;
}

/** Record only items this producer has not seen before. The first run stores a silent baseline, but
 *  never from an empty snapshot (a source that answered with nothing has not been read), nor from one
 *  smaller than `minBaseline`: the producer is asked again next run. When trimming to `keep`, the
 *  current snapshot's keys come first and older ones after them, so an item still listed is never
 *  forgotten and announced again however long the list grows. */
export function emitNew(producer: string, items: Change[], keep = 20000, opts: { minBaseline?: number } = {}) {
  const k = `seen:${producer}`;
  const stored = kvGet<string[] | { v: 2; keys: string[] } | null>(k, null);
  // Lists stored before this version are oldest first; the current format is newest first.
  const seen = stored === null ? null : Array.isArray(stored) ? [...stored].reverse() : stored.keys;
  const current = [...new Set(items.map((i) => i.key))];
  const store = (rest: string[]) => { const cur = new Set(current); kvSet(k, { v: 2, keys: [...current, ...rest.filter((x) => !cur.has(x))].slice(0, Math.max(keep, current.length)) }); };
  if (seen === null) {
    if (current.length < (opts.minBaseline ?? 1)) return { baseline: false, recorded: 0, waiting: true };
    store([]); return { baseline: true, recorded: 0 };
  }
  const set = new Set(seen); let recorded = 0;
  for (const c of items) {
    if (set.has(c.key)) continue;
    set.add(c.key);
    if (recordChange(c)) recorded++;
  }
  store(seen);
  return { baseline: false, recorded };
}

const fmtSince = (since: number | string) => { const d = new Date(since); return Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : String(since); };
const fmtHours = (ms: number) => { const h = Math.round(ms / 3600_000); return h >= 48 ? `${Math.round(ms / 86400_000)} days` : `${h} hour${h === 1 ? '' : 's'}`; };
/** Why a change found now was not found since `since`: given (`why`, a job's ctx.behind), else judged
 *  by the job's run from the scheduler's recorded gaps (server/schedule.ts whyLate); outside any run
 *  (a direct call), "not running". */
export function lateWhy(since: number | string, why?: LateWhy): LateWhy {
  const t = typeof since === 'number' ? since : Date.parse(since);
  return why ?? (Number.isFinite(t) ? currentRun()?.why(t) : undefined) ?? { why: 'not running', offMs: 0 };
}
/** A change found late: the detail says why (the terminal was not running, the computer was asleep,
 *  or its source could not be read since `since`) and the importance is one lower, since it is no
 *  longer news as it happens, but never below `floor` (travel advice keeps 5; a deadline summary its
 *  own). The text states the importance kept: when it changes, the detail ends "Importance lowered to
 *  N: found late." (never clamp the importance afterwards: the text would say another number). */
export function lateChange(c: Change, since: number | string, why?: LateWhy, floor = 1): Change {
  const w = lateWhy(since, why);
  const note = w.why === 'asleep' ? `Found after the computer was asleep, since ${fmtSince(since)}.`
    : w.why === 'unread' ? `Found late: its source could not be read since ${fmtSince(since)}${w.offMs >= 3600_000 ? ` (the terminal was also not running for ${fmtHours(w.offMs)} of that time)` : ''}.`
    : `Found after the terminal was not running, since ${fmtSince(since)}.`;
  const importance = Math.max(1, Math.min(c.importance, Math.max(floor, c.importance - 1)));
  const said = importance < c.importance ? `${note} Importance lowered to ${importance}: found late.` : note;
  return { ...c, detail: c.detail ? `${c.detail.replace(/\.?\s*$/, '.')} ${said}` : said, importance };
}

// ───────────────────────── Reading ─────────────────────────
const rowToChange = (r: any): StoredChange => ({
  key: r.key, kind: r.kind, title: r.title, detail: r.detail ?? undefined, url: r.url ?? undefined, sourceId: r.source_id, quality: r.quality,
  importance: r.importance, magnitude: r.magnitude ?? undefined, grp: r.grp ?? undefined, at: r.at, createdAt: r.created_at,
  ...(r.owner ? { owner: r.owner } : {}),
  entityIds: all<any>('SELECT entity_id FROM change_entities WHERE change_key = ?', r.key).map((x) => x.entity_id),
});
/** Keep only the largest version of grouped changes (e.g. one price move crossing several thresholds). */
function collapseGroups(list: StoredChange[]) {
  const best = new Map<string, StoredChange>();
  const out: StoredChange[] = [];
  for (const c of list) {
    if (!c.grp) { out.push(c); continue; }
    const b = best.get(c.grp);
    if (!b) { best.set(c.grp, c); out.push(c); }
    else if ((c.magnitude ?? 0) > (b.magnitude ?? 0)) { out[out.indexOf(b)] = c; best.set(c.grp, c); }
  }
  return out;
}

export function getChange(key: string) { const r = get<any>('SELECT * FROM change_feed WHERE key = ?', key); return r ? rowToChange(r) : undefined; }

/** Rows a reader may see: public ones, and their own (`viewer`, the signed-in user's id; none: public only). */
const visible = (viewer?: string | null) => (viewer ? { sql: '(f.owner IS NULL OR f.owner = ?)', args: [viewer] } : { sql: 'f.owner IS NULL', args: [] as string[] });

/** Changes concerning any of these entities, newest first (only those `viewer` may see). */
export function changesFor(entityIds: string[], o: { since?: string; limit?: number; minImportance?: number; viewer?: string | null } = {}) {
  if (!entityIds.length) return [];
  const ids = [...new Set(entityIds)].slice(0, 900); const v = visible(o.viewer);
  const rows = all<any>(`SELECT DISTINCT f.* FROM change_feed f JOIN change_entities e ON e.change_key = f.key
    WHERE e.entity_id IN (${ids.map(() => '?').join(',')}) AND f.created_at > ? AND f.importance >= ? AND ${v.sql} ORDER BY f.created_at DESC LIMIT ?`,
  ...ids, o.since || '', o.minImportance || 1, ...v.args, (o.limit || 50) * 3);
  return collapseGroups(rows.map(rowToChange)).slice(0, o.limit || 50);
}

/** The newest changes (only those `viewer` may see). */
export function recentChanges(o: { since?: string; kinds?: string[]; minImportance?: number; limit?: number; viewer?: string | null } = {}) {
  const kinds = o.kinds?.length ? o.kinds : null; const v = visible(o.viewer);
  const rows = all<any>(`SELECT * FROM change_feed f WHERE created_at > ? AND importance >= ? ${kinds ? `AND kind IN (${kinds.map(() => '?').join(',')})` : ''} AND ${v.sql} ORDER BY created_at DESC LIMIT ?`,
    o.since || '', o.minImportance || 1, ...(kinds || []), ...v.args, (o.limit || 100) * 3);
  return collapseGroups(rows.map(rowToChange)).slice(0, o.limit || 100);
}

/** How many changes concern each entity set since a time (for "N updates" badges on notes; only those `viewer` may see). */
export function countChanges(entityIds: string[], since: string, minImportance = 4, viewer?: string | null) {
  if (!entityIds.length) return 0;
  const ids = [...new Set(entityIds)].slice(0, 900); const v = visible(viewer);
  return get<any>(`SELECT COUNT(DISTINCT COALESCE(f.grp, f.key)) AS n FROM change_feed f JOIN change_entities e ON e.change_key = f.key
    WHERE e.entity_id IN (${ids.map(() => '?').join(',')}) AND f.created_at > ? AND f.importance >= ? AND ${v.sql}`, ...ids, since, minImportance, ...v.args)?.n || 0;
}

/** Drop changes older than 120 days (alerts that point at them are dropped too). Run daily and at
 *  start by the 'prune' job (server/index.ts). */
export function pruneChanges(days = 120) {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  run('DELETE FROM change_entities WHERE change_key IN (SELECT key FROM change_feed WHERE created_at < ?)', cutoff);
  return run('DELETE FROM change_feed WHERE created_at < ?', cutoff).changes;
}
