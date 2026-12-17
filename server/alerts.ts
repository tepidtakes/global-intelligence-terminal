// Alerts: each user's rules are matched against the change feed as changes arrive.
//
// A rule watches a set of entities — picked directly, from watchlists, from notes (one note, or
// everything you have written about), from open positions, or by place on the map ("anything in
// Ukraine": every entity whose place lies inside it) — or, with "anything of these kinds", every
// change of the kinds it names, whatever it is about (shipping disruptions, stopped data sources).
// It filters by kind and importance (1–10); market rules carry thresholds (price %, currency %,
// 10-year yield bp).
// Matching alerts land in the user's inbox (bell in the top bar, desktop notifications while a tab is
// open) and can be sent on to ntfy (a phone, with the terminal closed), Slack, Discord or any JSON
// endpoint on an allow-listed host. A delivery counts as made only on a 2xx answer; a failed one is
// tried again after 1, 5, 15 and 60 minutes, then hourly, for 24 hours. Every user gets one rule
// without asking: "Data sources and deliveries" tells the inbox when a source stops or a delivery fails.
import express from 'express';
import crypto from 'node:crypto';
import { db, all, get, run, now, uid } from './db.js';
import { onChange, onEntitiesAdded, getChange, changesFor, countChanges, recordChange, kvGet, kvSet, CHANGE_KINDS, type Change, type ChangeKind, type StoredChange } from './changes.js';
import { getEntity, stub, geoChain, countryOf } from './graph.js';
import { positionsFor } from './private.js';
import { loadNote, saveNote, findNoteByTitle } from './notes.js';
import type { AuthedRequest } from './auth.js';
import { registerJob } from './schedule.js';

db.exec(`
CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, config TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_rules_user_idx ON alert_rules(user_id);
CREATE TABLE IF NOT EXISTS alert_events (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, rule_id TEXT, change_key TEXT NOT NULL,
  created_at TEXT NOT NULL, read_at TEXT, UNIQUE(user_id, change_key)
);
CREATE INDEX IF NOT EXISTS alert_events_user_idx ON alert_events(user_id, created_at);
CREATE TABLE IF NOT EXISTS alert_outbox (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rule_id TEXT NOT NULL, change_key TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT, error TEXT
);
-- Every change each rule matched (the inbox keeps one row per user and change): a news story
-- recorded again as more outlets carry it shares its group, and each rule hears it once.
CREATE TABLE IF NOT EXISTS alert_matches (
  rule_id TEXT NOT NULL, change_key TEXT NOT NULL, user_id TEXT NOT NULL, grp TEXT, created_at TEXT NOT NULL, PRIMARY KEY (rule_id, change_key)
);
CREATE INDEX IF NOT EXISTS alert_matches_grp_idx ON alert_matches(rule_id, grp);
`);
// Deliveries are retried until a 2xx answer: columns added to outboxes made by earlier versions.
const outboxCols = new Set((db.prepare('PRAGMA table_info(alert_outbox)').all() as any[]).map((c) => c.name));
for (const [col, def] of [['attempts', 'INTEGER NOT NULL DEFAULT 0'], ['next_attempt_at', 'TEXT'], ['last_attempt_at', 'TEXT'], ['last_error', 'TEXT'], ['given_up_at', 'TEXT'], ['dest', 'TEXT']]) {
  if (!outboxCols.has(col)) db.exec(`ALTER TABLE alert_outbox ADD COLUMN ${col} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS alert_outbox_pending_idx ON alert_outbox(sent_at, given_up_at, next_attempt_at)');
// A message a feature assembled for one reader (TODAY's daily brief), kept with its change: deliveries render it.
db.exec('CREATE TABLE IF NOT EXISTS alert_bodies (change_key TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL)');

export interface RuleConfig {
  entities?: string[]; watchlists?: string[]; noteIds?: string[]; allNotes?: boolean; positions?: boolean;
  /** Countries / states / cities picked on the map; with `inside`, anything located in them counts. */ places?: string[]; inside?: boolean;
  kinds?: ChangeKind[]; minImportance?: number;
  /** Every change of `kinds`, whatever it is about (no entities, watchlists, notes, positions or places). */ anyOfKinds?: boolean;
  pricePct?: number | null; fxPct?: number | null; yieldBp?: number | null;
  browser?: boolean; webhook?: { url: string; format: Format } | null;
}
type Format = 'slack' | 'discord' | 'ntfy' | 'json';
export interface Rule { id: string; userId: string; name: string; config: RuleConfig; enabled: boolean; createdAt: string; updatedAt: string; }

export const DEFAULTS = { minImportance: 5, pricePct: 5, fxPct: 2, yieldBp: 15 };
// Thresholds at which market producers record a move; a rule's threshold maps to the first one at or above it.
export const BUCKETS: Record<'market' | 'fx' | 'yield', number[]> = { market: [2, 3, 5, 8, 12, 20], fx: [1, 2, 3, 5, 10], yield: [10, 15, 25, 50, 100] };
export const bucketFor = (kind: 'market' | 'fx' | 'yield', threshold: number) => BUCKETS[kind].find((b) => b >= threshold) ?? BUCKETS[kind].at(-1)!;

const J = (s: string | null | undefined, d: any) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const rowToRule = (r: any): Rule => ({ id: r.id, userId: r.user_id, name: r.name, config: J(r.config, {}), enabled: !!r.enabled, createdAt: r.created_at, updatedAt: r.updated_at });
const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const hhmm = (ms: number) => `${iso(ms).slice(0, 16).replace('T', ' ')} UTC`;

// ───────────────────────── Watched entities ─────────────────────────
let ruleCache: { at: number; rules: Rule[] } | null = null;
const enabledRules = () => {
  if (!ruleCache || Date.now() - ruleCache.at > 30_000) ruleCache = { at: Date.now(), rules: all<any>('SELECT * FROM alert_rules WHERE enabled = 1').map(rowToRule) };
  return ruleCache.rules;
};
const watchCache = new Map<string, { at: number; set: Set<string> }>();
export function invalidateRules() { ruleCache = null; watchCache.clear(); }

/** Every entity a rule watches directly (not counting places). */
export function watchedEntities(rule: Rule): Set<string> {
  const hit = watchCache.get(rule.id);
  if (hit && Date.now() - hit.at < 60_000) return hit.set;
  const c = rule.config; const set = new Set<string>(c.entities || []);
  for (const w of c.watchlists || []) for (const id of J(get<any>('SELECT entity_ids FROM watchlists WHERE id = ? AND user_id = ?', w, rule.userId)?.entity_ids, [])) set.add(id);
  if (c.allNotes) for (const r of all<any>('SELECT DISTINCT ne.entity_id FROM note_entities ne JOIN notes n ON n.id = ne.note_id WHERE n.user_id = ?', rule.userId)) set.add(r.entity_id);
  else if (c.noteIds?.length) for (const r of all<any>(`SELECT DISTINCT ne.entity_id FROM note_entities ne JOIN notes n ON n.id = ne.note_id WHERE n.user_id = ? AND n.id IN (${c.noteIds.map(() => '?').join(',')})`, rule.userId, ...c.noteIds)) set.add(r.entity_id);
  if (c.positions) for (const p of positionsFor(rule.userId)) if (p.status === 'open') set.add(p.entityId);
  for (const p of c.places || []) set.add(p);
  watchCache.set(rule.id, { at: Date.now(), set });
  return set;
}

/** Everything any enabled rule watches, plus companies and commodities inside watched places
 *  (market moves are only checked for these, not for the whole market). A rule for "anything of these
 *  kinds" adds nothing here: it hears the moves the market watch records on its own. */
export function allWatchedEntities() {
  const out = new Set<string>(); const places = new Set<string>();
  for (const r of enabledRules()) { for (const id of watchedEntities(r)) out.add(id); if (r.config.inside) for (const p of r.config.places || []) places.add(p); }
  return { entities: out, places };
}

/** Does this change concern something the rule watches (directly, or by place)? */
function concerns(rule: Rule, c: Change) {
  const watched = watchedEntities(rule);
  if (c.entityIds.some((id) => watched.has(id))) return true;
  if (rule.config.inside && rule.config.places?.length) {
    const places = new Set(rule.config.places);
    return c.entityIds.some((id) => geoChain(id).some((p) => places.has(p)));
  }
  return false;
}

export function matches(rule: Rule, c: Change) {
  const cfg = rule.config;
  // A reader's own change (their deliveries failing, naming their rules) is heard only by their rules.
  if (c.owner && c.owner !== rule.userId) return false;
  if (cfg.kinds?.length && !cfg.kinds.includes(c.kind)) return false;
  // Market moves: the change's magnitude is the threshold bucket it crossed; one alert per rule per move.
  if (c.kind === 'market' || c.kind === 'fx' || c.kind === 'yield') {
    const t = c.kind === 'market' ? cfg.pricePct ?? DEFAULTS.pricePct : c.kind === 'fx' ? cfg.fxPct ?? DEFAULTS.fxPct : cfg.yieldBp ?? DEFAULTS.yieldBp;
    if (t == null || t <= 0 || c.magnitude == null || c.magnitude !== bucketFor(c.kind as 'market' | 'fx' | 'yield', t)) return false;
  } else if (c.importance < (cfg.minImportance ?? DEFAULTS.minImportance)) return false;
  // "Anything of these kinds" is the rule's own stored choice, never inferred from an empty watch set
  // (a rule whose watchlist was deleted watches nothing, not everything).
  if (cfg.anyOfKinds) return !!cfg.kinds?.length;
  return concerns(rule, c);
}

// ───────────────────────── Engine ─────────────────────────
/** Record a match of one rule: the inbox (one row per user and change), and the rule's destination
 *  (one delivery per destination and change). False when the rule had heard it already. */
function deliverMatch(rule: Rule, c: Change) {
  const ts = now();
  // A news story is recorded again as more outlets carry it (one group, rising importance): each rule
  // hears it once, at the first step that reaches its minimum. Other groups (a hazard's Orange then
  // Red, a deepening fall in shipping) are new information each time and alert again.
  if (c.kind === 'news' && c.grp && get('SELECT 1 AS x FROM alert_matches WHERE rule_id = ? AND grp = ? AND change_key <> ?', rule.id, c.grp, c.key)) return false;
  if (!run('INSERT OR IGNORE INTO alert_matches (rule_id, change_key, user_id, grp, created_at) VALUES (?,?,?,?,?)', rule.id, c.key, rule.userId, c.grp ?? null, ts).changes) return false;
  run('INSERT OR IGNORE INTO alert_events (id, user_id, rule_id, change_key, created_at) VALUES (?,?,?,?,?)', uid(), rule.userId, rule.id, c.key, ts);
  const hook = rule.config.webhook;
  if (hook?.url) {
    const dest = destKey(hook.url);
    if (!get('SELECT 1 AS x FROM alert_outbox WHERE user_id = ? AND dest = ? AND change_key = ?', rule.userId, dest, c.key))
      run('INSERT INTO alert_outbox (id, user_id, rule_id, change_key, created_at, dest, attempts) VALUES (?,?,?,?,?,?,0)', uid(), rule.userId, rule.id, c.key, ts, dest);
  }
  return true;
}
function offer(c: Change) {
  for (const rule of enabledRules()) {
    let ok = false;
    try { ok = matches(rule, c); } catch (e: any) { console.warn('[alerts] rule failed:', e.message); }
    if (ok) deliverMatch(rule, c);
  }
}
onChange(offer);
// Entities attached to a recorded change later (a story re-tagged once the web knows a new
// organisation): a rule hears it when those entities are why it matches now. A rule that existed
// when the change was recorded and did not hear it then for another reason (paused, a rule for any
// change of its kinds) is not told now, nor is a rule made after it: an alert is never about
// something recorded before its rule existed. Rules that already heard it are not told twice.
onEntitiesAdded((c, added) => {
  const before: Change = { ...c, entityIds: c.entityIds.filter((id) => !added.includes(id)) };
  for (const rule of enabledRules()) {
    if (rule.createdAt > c.createdAt) continue;
    let ok = false;
    try { ok = matches(rule, c) && !matches(rule, before); } catch (e: any) { console.warn('[alerts] rule failed:', e.message); }
    if (ok) deliverMatch(rule, c);
  }
});

// ───────────────────────── Destinations ─────────────────────────
// Only well-known chat/notification hosts by default, so a signed-in user cannot make the server
// call arbitrary (e.g. internal) addresses. Add hosts with TERMINAL_WEBHOOK_HOSTS=host1,host2.
const WEBHOOK_HOSTS = new Set(['hooks.slack.com', 'discord.com', 'discordapp.com', 'ntfy.sh', ...(process.env.TERMINAL_WEBHOOK_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
export function checkWebhook(url: string) {
  let u: URL;
  try { u = new URL(url); } catch { return 'Not a valid URL.'; }
  if (u.protocol !== 'https:') return 'Webhooks must use https.';
  if (!WEBHOOK_HOSTS.has(u.hostname.toLowerCase())) return `Host ${u.hostname} is not allowed. Allowed: ${[...WEBHOOK_HOSTS].join(', ')} (add more with TERMINAL_WEBHOOK_HOSTS).`;
  return null;
}
/** One destination per webhook address (an ntfy topic, a Slack or Discord webhook): its daily budget,
 *  its rate limits and its failures are kept under this key. The address itself is not repeated in
 *  the key (Slack and Discord addresses carry a secret). */
const destKey = (url: string) => { let host = ''; try { host = new URL(url).hostname.toLowerCase(); } catch { /* checked elsewhere */ } return `${host}:${crypto.createHash('sha1').update(url).digest('hex').slice(0, 12)}`; };
const destLabel = (key: string) => key.replace(/:[0-9a-f]{12}$/, '');
/** Links in deliveries open this terminal only when it has a public address; otherwise the change's
 *  own source (never "localhost", which on a phone means the phone). */
export const publicUrl = () => (process.env.TERMINAL_PUBLIC_URL || '').trim().replace(/\/+$/, '') || undefined;

interface Message { items: StoredChange[]; more: number; digest?: { total: number; since: string } }
const NTFY_MAX_BYTES = 4000;
/** One line of a message made of sections (TODAY's daily brief): its producer's own words, its source,
 *  the item's own time (`at`, and `when` as the reader reads it), when this terminal recorded it, its
 *  link and its group (a day, an entity, a kind). */
export interface BodyLine { text: string; source: string; sourceId: string; at: string; when: string; recordedAt?: string; url?: string; group?: string }
/** A message a feature assembled for one reader from facts the terminal holds (TODAY's daily brief),
 *  stored with its change: the inbox shows the change, and each destination gets this, fitted to it. */
export interface MessageBody {
  title: string; head: string[];
  /** `more`: the lines the section left out; `empty`: why it has none; `keep`: how many of its first lines
   *  fitting never drops (Data warnings' time-off lines when there are several; one when unset). */
  sections: { title: string; lines: BodyLine[]; more: number; empty?: string; keep?: number }[];
  notes: string[]; sources: { id: string; name: string; publisher?: string; license?: string }[];
  /** The terminal's own page for it, a path: absolute in deliveries when the terminal has a public address, else left out. */ open?: string;
}
/** The message stored with a change (an ordinary change has none). */
export function bodyOf(key: string): MessageBody | undefined { const r = get<{ body: string }>('SELECT body FROM alert_bodies WHERE change_key = ?', key); return r ? J(r.body, undefined) : undefined; }
/** Queue one reader's own message (the daily brief): its body is kept with its change, then the change
 *  is recorded, so that reader's rules put it in the inbox, on the desktop and in the outbox like any
 *  alert (the budget, rate limits and retries unchanged). It opens no transaction: db.ts tx() is not
 *  re-entrant, and TODAY calls this inside its own. */
export function queueDigest(c: Change, body: MessageBody): boolean {
  if (!c.owner) throw new Error('A message with a body belongs to one reader: its change needs an owner.');
  run('INSERT OR IGNORE INTO alert_bodies (change_key, owner, body, created_at) VALUES (?,?,?,?)', c.key, c.owner, JSON.stringify(body), now());
  return recordChange(c);
}
/** An ntfy address read as webhookRequest reads it: the server's root, the topic, and any credentials as a Basic header. */
function ntfyTarget(url: string) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const topic = decodeURIComponent(parts.pop() || '');
  const headers: Record<string, string> = {};
  if (u.username) headers.Authorization = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
  const root = `${u.protocol}//${u.host}/${parts.length ? `${parts.join('/')}/` : ''}${u.search}`;
  return { root, topic, headers };
}
const cutText = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('').trimEnd()}…` : s);
/** Slack's escaping (api.slack.com/reference/surfaces/formatting): only &, < and >. Applied to all text
 *  the terminal did not write (titles, rule names, a brief's lines), so "<!channel>", "<@U…>" or
 *  "<https://…|…>" in a source's headline is shown as written and neither notifies nor links. */
const slackText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** An address inside <…|…>: & as &amp; (Slack decodes it), and |, <, > and spaces percent-encoded. */
const slackAddr = (u: string) => u.replace(/&/g, '&amp;').replace(/\|/g, '%7C').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/ /g, '%20');
/** The terminal's own link: <url|label>; a label with "|" stays outside as text, followed by <url|link>. */
const slackLink = (text: string, url: string) => (text.includes('|') ? `${slackText(text)} <${slackAddr(url)}|link>` : `<${slackAddr(url)}|${slackText(text)}>`);
interface BodyFit {
  title?: string; earlier: number; open?: string; abs: (u?: string) => string | undefined;
  /** Line texts and notes cut to; head lines after the first and group names cut to. */ cut: number; notesCut: number; headCut: number; groupCut: number;
  /** Each line's link; the sources' publishers and licences at the foot; the foot's list; the notes. */ links: boolean; foot: boolean; list: boolean; notes: boolean;
  /** Slack's form: every text escaped (slackText), links as <url|label> (set only by bodyRequest's Slack branch). */ slack?: boolean;
}
/** Everything in full (Slack, and the first try elsewhere). */
const FULL = { cut: Infinity, notesCut: Infinity, headCut: Infinity, groupCut: Infinity, links: true, foot: true, list: true, notes: true };
/** A body as text: the head, each section with its lines (a group's name when the group changes, each
 *  line "• text — source, when link") and "+N more", the notes, then the sources of the lines kept. */
function bodyText(b: MessageBody, sections: MessageBody['sections'], o: BodyFit) {
  const t = o.slack ? slackText : (s: string) => s; // cuts first, then Slack's escaping
  const out: string[] = o.title ? [t(o.title)] : [];
  out.push(...b.head.map((h, i) => t(i ? cutText(h, o.headCut) : h)));
  if (o.earlier) out.push(`+${o.earlier} earlier ${o.earlier === 1 ? 'brief' : 'briefs'} in the inbox`);
  const used = new Set<string>();
  for (const s of sections) {
    out.push('', t(s.title));
    if (!s.lines.length && s.empty) out.push(t(s.empty));
    let group: string | undefined;
    for (const l of s.lines) {
      if (l.group && l.group !== group) out.push(`${t(cutText(l.group, o.groupCut))}:`);
      group = l.group; used.add(l.sourceId);
      const u = o.links ? o.abs(l.url) : undefined; const text = cutText(l.text, o.cut);
      out.push(o.slack ? `• ${u ? slackLink(text, u) : slackText(text)} — ${slackText(l.source)}, ${slackText(l.when)}` : `• ${text} — ${l.source}, ${l.when}${u ? ` ${u}` : ''}`);
    }
    if (s.more > 0) out.push(`+${s.more} more`);
  }
  if (b.notes.length && o.notes) out.push('', ...b.notes.map((n) => t(cutText(n, o.notesCut))));
  const src = b.sources.filter((x) => used.has(x.id));
  if (src.length && o.list) out.push('', t(`Sources: ${src.map((x) => (o.foot && (x.publisher || x.license) ? `${x.name} (${[x.publisher, x.license].filter(Boolean).join('; ')})` : x.name)).join(' · ')}`));
  if (o.open) out.push('', o.slack ? `<${slackAddr(o.open)}|Open this brief in the terminal>` : o.open);
  return out.join('\n');
}
/** Fit a body to a destination's limit (ntfy's 4,000 bytes, Discord's 1,900 characters), one step at a
 *  time until it fits: 1. texts cut to 200 characters; 2. the last line of the section with the most
 *  lines kept dropped (each section keeps its first, or its first `keep`: every time-off line of Data
 *  warnings), counted in its "+N more"; 3. the links dropped; 4.
 *  texts and notes cut to 80 characters; 5. the sources' publishers and licences dropped (each line
 *  keeps its source's name); 6. the foot's list of sources dropped; 7. the notes dropped, the head's
 *  later lines cut to 80 characters and group names to 40; 8. the end cut with "…". Links go late: a
 *  reader on a phone wants each line with its link more than every line. Steps 6 and 7 keep the last
 *  resort from cutting a section's last line, and its source, when the head is long (a late brief, the
 *  dates not sent, an edition) and the sources' names are long, within Discord's 1,900 characters. */
function fitBody(b: MessageBody, base: Pick<BodyFit, 'title' | 'earlier' | 'open' | 'abs'>, fits: (s: string) => boolean, cutToFit: (s: string) => string) {
  const secs = b.sections.map((s) => ({ ...s, lines: [...s.lines] }));
  const o: BodyFit = { ...base, ...FULL };
  let text = bodyText(b, secs, o);
  if (fits(text)) return text;
  o.cut = 200; text = bodyText(b, secs, o);
  while (!fits(text)) {
    let k = -1;
    secs.forEach((s, j) => { if (s.lines.length > Math.max(1, s.keep ?? 1) && (k < 0 || s.lines.length >= secs[k].lines.length)) k = j; });
    if (k < 0) break;
    secs[k].lines.pop(); secs[k].more++; text = bodyText(b, secs, o);
  }
  if (!fits(text)) { o.links = false; text = bodyText(b, secs, o); }
  if (!fits(text)) { o.cut = 80; o.notesCut = 80; text = bodyText(b, secs, o); }
  if (!fits(text)) { o.foot = false; text = bodyText(b, secs, o); }
  if (!fits(text)) { o.list = false; text = bodyText(b, secs, o); }
  if (!fits(text)) { o.notes = false; o.headCut = 80; o.groupCut = 40; text = bodyText(b, secs, o); }
  return fits(text) ? text : cutToFit(text);
}
/** The longest start of `s` that, with "…", is at most `max` bytes. */
function cutBytes(s: string, max: number) {
  const cps = [...s]; let lo = 0, hi = cps.length;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (Buffer.byteLength(`${cps.slice(0, mid).join('')}…`) <= max) lo = mid; else hi = mid - 1; }
  return `${cps.slice(0, lo).join('')}…`;
}
/** Discord's allowed_mentions with no types: an "@everyone", "@here" or user mention in a title from any
 *  source is shown as text and pings no one in the channel (discord.com/developers/docs/resources/message). */
const NO_PINGS = { parse: [] as string[] };
/** The request for a message whose every item has a body (one reader's briefs that waited together):
 *  the newest in full, fitted to the destination, and how many earlier ones the inbox holds. */
function bodyRequest(format: string, url: string, m: Message, bodies: MessageBody[], ruleName: string): { url: string; headers: Record<string, string>; body: string } {
  const app = publicUrl();
  const abs = (u?: string) => (u?.startsWith('/') ? (app ? `${app}${u}` : undefined) : u);
  let k = 0;
  m.items.forEach((c, i) => { const n = m.items[k]; if (c.at > n.at || (c.at === n.at && c.createdAt > n.createdAt)) k = i; });
  const b = bodies[k]; const earlier = m.items.length - 1; const open = abs(b.open);
  const json = { 'Content-Type': 'application/json' };
  if (format === 'ntfy') {
    const t = ntfyTarget(url);
    // The title goes in its own field, and a tap opens the brief on the terminal when it has a public address.
    const message = fitBody(b, { earlier, abs }, (s) => Buffer.byteLength(s) <= NTFY_MAX_BYTES, (s) => cutBytes(s, NTFY_MAX_BYTES));
    return { url: t.root, headers: { ...json, ...t.headers }, body: JSON.stringify({ topic: t.topic, title: b.title, message, ...(open ? { click: open } : {}), priority: 3 }) };
  }
  const title = `${b.title} · Global Intelligence Terminal`;
  if (format === 'slack') return { url, headers: json, body: JSON.stringify({ text: bodyText(b, b.sections, { title, earlier, open, abs, ...FULL, slack: true }) }) };
  if (format === 'discord') return { url, headers: json, body: JSON.stringify({ content: fitBody(b, { title, earlier, open, abs }, (s) => s.length <= 1900, (s) => `${s.slice(0, /[\uD800-\uDBFF]/.test(s[1898]) ? 1898 : 1899)}…`), allowed_mentions: NO_PINGS }) };
  const lines = (ls: BodyLine[]) => ls.map(({ url: u, ...l }) => (abs(u) ? { ...l, url: abs(u) } : l));
  // The sections as before `keep` (fitting's own): title, lines, more, empty.
  const section = (s: MessageBody['sections'][number]) => ({ title: s.title, lines: lines(s.lines), more: s.more, ...(s.empty !== undefined ? { empty: s.empty } : {}) });
  return { url, headers: json, body: JSON.stringify({ rule: ruleName, brief: { ...b, sections: b.sections.map(section), open }, ...(earlier ? { earlier } : {}), ...(app ? { inbox: `${app}/alerts` } : {}) }) };
}
/** The HTTP request for one message to a destination. ntfy gets JSON posted to the server's root
 *  (https://ntfy.sh/, the topic in the body, as docs.ntfy.sh/publish describes), so a title with any
 *  character works: header values must be Latin-1, and fetch refuses anything else before sending. */
export function webhookRequest(format: string, url: string, m: Message, ruleName: string): { url: string; headers: Record<string, string>; body: string } {
  m = { ...m, items: m.items.map((c) => (c.url?.startsWith('/') ? { ...c, url: publicUrl() ? `${publicUrl()}${c.url}` : undefined } : c)) }; // a link to this terminal opens only with its public address
  const bodies = m.digest ? [] : m.items.map((c) => bodyOf(c.key)); // briefs alone, never in an over-limit digest: their own message
  if (bodies.length && bodies.every((x) => x)) return bodyRequest(format, url, m, bodies as MessageBody[], ruleName);
  const head = (c: StoredChange) => `${CHANGE_KINDS[c.kind]?.icon || '•'} [${c.importance}/10]`;
  const line = (c: StoredChange) => `${head(c)} ${c.title}${c.url ? ` — ${c.url}` : ''}`;
  const app = publicUrl();
  const digestLine = m.digest && `${m.digest.total} alerts since ${hhmm(Date.parse(m.digest.since))}: this destination's daily limit was reached, so they come together. The most important:`;
  const build = (fmt: (c: StoredChange) => string) => {
    const ls = m.items.map(fmt);
    if (m.more > 0) ls.push(`+${m.more} more in the inbox${app ? `: ${app}/alerts` : ''}`);
    if (digestLine) ls.unshift(digestLine);
    return ls;
  };
  const lines = build(line);
  const title = m.digest ? `${ruleName}: ${m.digest.total} alerts` : m.items.length > 1 ? `${ruleName} (${m.items.length} alerts)` : ruleName;
  const json = { 'Content-Type': 'application/json' };
  if (format === 'ntfy') {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const topic = decodeURIComponent(parts.pop() || '');
    const headers: Record<string, string> = { ...json };
    if (u.username) headers.Authorization = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
    const root = `${u.protocol}//${u.host}/${parts.length ? `${parts.join('/')}/` : ''}${u.search}`;
    const click = app ? `${app}/alerts` : m.items.length === 1 ? m.items[0].url : undefined;
    // ntfy sends a message over 4,096 bytes as a file attachment instead of text (docs.ntfy.sh/publish):
    // kept under it, each alert's link left out first (a tap still opens the inbox, or a lone alert's
    // source), then each headline shortened.
    const fits = (s: string) => Buffer.byteLength(s) <= NTFY_MAX_BYTES;
    let message = lines.join('\n');
    if (!fits(message)) message = build((c) => `${head(c)} ${c.title}`).join('\n');
    for (let n = 200; !fits(message) && n >= 40; n -= 40) message = build((c) => `${head(c)} ${[...c.title].length > n ? `${[...c.title].slice(0, n).join('').trimEnd()}…` : c.title}`).join('\n');
    return { url: root, headers, body: JSON.stringify({ topic, title, message, ...(click ? { click } : {}), priority: m.items.some((c) => c.importance >= 8) ? 4 : 3 }) };
  }
  if (format === 'slack') {
    // Slack's form: every title escaped (the rule's name is the reader's text), each alert's own link as
    // <url|title>, the inbox as <url|label>. No link_names or parse: a plain "@here" is no mention either.
    const ls = m.items.map((c) => `${head(c)} ${c.url ? slackLink(c.title, c.url) : slackText(c.title)}`);
    if (m.more > 0) ls.push(`+${m.more} more in the inbox${app ? `: <${slackAddr(`${app}/alerts`)}|open the inbox>` : ''}`);
    if (digestLine) ls.unshift(slackText(digestLine));
    return { url, headers: json, body: JSON.stringify({ text: `${slackText(title)} · Global Intelligence Terminal\n${ls.join('\n')}${app && !m.more ? `\n<${slackAddr(`${app}/alerts`)}|Open the inbox>` : ''}` }) };
  }
  const text = `${title} · Global Intelligence Terminal\n${lines.join('\n')}${app && !m.more ? `\n${app}/alerts` : ''}`;
  if (format === 'discord') return { url, headers: json, body: JSON.stringify({ content: text.length > 1900 ? `${text.slice(0, 1890)}…` : text, allowed_mentions: NO_PINGS }) };
  return { url, headers: json, body: JSON.stringify({ rule: ruleName, items: m.items.map((c) => ({ title: c.title, kind: c.kind, importance: c.importance, url: c.url, at: c.at, entities: c.entityIds, sourceId: c.sourceId })), more: m.more, ...(m.digest ? { digest: m.digest } : {}), ...(app ? { inbox: `${app}/alerts` } : {}) }) };
}
/** Kept for callers of the earlier helper: one message of up to ten changes. */
export const webhookBody = (format: string, items: StoredChange[], ruleName: string, url = 'https://ntfy.sh/alerts') => webhookRequest(format, url, { items: items.slice(0, 10), more: Math.max(0, items.length - 10) }, ruleName);

/** POST a message; the destination's own answer (status and the start of its body) is what is shown. */
async function post(req: { url: string; headers: Record<string, string>; body: string }) {
  const res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: AbortSignal.timeout(10_000) });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, statusText: res.statusText, headers: res.headers, text };
}
/** The destination's answer in its own words: the text of a JSON answer's `error` or `message`
 *  (ntfy, Discord), else its body with any markup removed. */
const answerText = (r: { status: number; statusText: string; text: string }) => {
  let said = '';
  try { const j = JSON.parse(r.text); said = [j?.error, j?.message].find((x) => typeof x === 'string' && x.trim()) || ''; } catch { /* not JSON */ }
  const body = (said || r.text.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 160);
  return `HTTP ${r.status}${r.statusText ? ` ${r.statusText}` : ''}${body ? `: ${body}` : ''}`;
};

/** The IETF draft RateLimit fields ntfy sends with every publish answer and every 429:
 *  RateLimit-Policy: "messages";q=250;w=86400 and RateLimit: "messages";r=249;t=3600. */
export function rateLimits(h: Headers) {
  const items = (v: string | null) => (v || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [name, ...params] = s.split(';'); const o: Record<string, number> = {};
    for (const p of params) { const [k, v] = p.split('='); const n = Number(v); if (k && Number.isFinite(n)) o[k.trim()] = n; }
    return { name: name.trim().replace(/^"|"$/g, ''), ...o } as { name: string; q?: number; w?: number; r?: number; t?: number };
  });
  const pol = items(h.get('ratelimit-policy')).find((x) => x.name === 'messages');
  const cur = items(h.get('ratelimit')).find((x) => x.name === 'messages');
  return { quota: pol?.w === undefined || pol.w >= 86400 ? pol?.q : undefined, remaining: cur?.r, resetSec: cur?.t };
}
/** How long a 429 or 503 asks us to wait: Retry-After (seconds or a date), or Discord's retry_after. */
function askedWaitMs(r: { status: number; headers: Headers; text: string }) {
  if (r.status !== 429 && r.status !== 503) return undefined;
  const h = r.headers.get('retry-after');
  if (h) { if (/^\d+(\.\d+)?$/.test(h.trim())) return Number(h) * 1000; const t = Date.parse(h); if (Number.isFinite(t)) return Math.max(0, t - Date.now()); }
  try { const j = JSON.parse(r.text); if (Number.isFinite(Number(j?.retry_after))) return Number(j.retry_after) * 1000; } catch { /* not JSON */ }
  return undefined;
}

/** Messages per destination in a rolling 24 hours: ntfy.sh allows 250 a day per its docs (and says
 *  so in its RateLimit headers, which lower this when they do); a phone or a chat channel needs no
 *  more. Beyond it, one digest when the day's count allows another message. */
export const DAILY_LIMIT = 250;
/** Retries after a failed delivery: 1, 5, 15 and 60 minutes, then hourly, for 24 hours. */
const RETRY = [1 * MIN, 5 * MIN, 15 * MIN, 60 * MIN];
const GIVE_UP_AFTER = DAY;
const PER_MESSAGE = 10;

interface DestState {
  sent: number[]; quota?: number; remaining?: number; resetAt?: number; waitUntil?: number;
  failingSince?: number; failingRecorded?: boolean; lastError?: string; lastErrorAt?: number; lastOkAt?: number; lastAttemptAt?: number;
  /** The status line of the last failed answer ("HTTP 429 Too Many Requests"), for one-line summaries. */ lastStatus?: string;
  heldSince?: number; heldUntil?: number;
  /** Earlier versions: the names of the rules using this destination, whoever's (no longer written). */ rules?: string[];
  /** The names of each reader's rules that use this destination (user id → up to five names). */ rulesBy?: Record<string, string[]>;
  /** The readers told it is failing (each told once, privately); each is told when it works again. */ told?: string[];
  /** After a failed message, the destination's next try (the failed alerts' own retry time): what
   *  waits behind them waits with them, so a failing destination gets one request per retry. */
  retryAt?: number;
}
const destKv = (key: string) => `alerts:dest:${key}`;
const loadDest = (key: string): DestState => kvGet<DestState>(destKv(key), { sent: [] });
const saveDest = (key: string, s: DestState) => kvSet(destKv(key), s);
function availableNow(s: DestState, t: number) {
  s.sent = s.sent.filter((x) => x > t - DAY);
  let avail = Math.min(DAILY_LIMIT, s.quota ?? Infinity) - s.sent.length;
  if (s.remaining != null && s.resetAt != null && s.resetAt > t) avail = Math.min(avail, s.remaining);
  return Math.max(0, avail);
}
/** When the next message may go once the budget is spent: the oldest send leaves the 24-hour window,
 *  or the destination's own count resets. */
const slotFreesAt = (s: DestState, t: number) => {
  const byWindow = s.sent.length ? Math.min(...s.sent) + DAY : t + MIN;
  return Math.max(t + MIN, s.resetAt && s.resetAt > t && (s.remaining ?? 1) <= 0 ? Math.min(byWindow, s.resetAt) : byWindow);
};

/** "Source" changes about deliveries: no entity, the terminal's own judgement, the destination's answer.
 *  Each belongs to one reader (`owner`), since it names their rules: only they see it and only their
 *  rules hear it; a destination several readers use gets one change per reader, naming only theirs. */
function deliveryChange(state: 'failing' | 'back', key: string, s: DestState, t: number, owner: string) {
  const label = destLabel(key); const since = s.failingSince ?? t; const ruleNames = s.rulesBy?.[owner] || [];
  const rules = ruleNames.length ? ` (${ruleNames.length === 1 ? 'rule' : 'rules'} ${ruleNames.map((n) => `“${n}”`).join(', ')})` : '';
  return recordChange(state === 'failing'
    ? { key: `source:delivery-failing:${key}:${iso(since)}:${owner}`, kind: 'source', owner, entityIds: [], sourceId: 'terminal-audit', quality: 'live', importance: 6, at: iso(t),
      title: `Alert deliveries to ${label} have failed for an hour: ${s.lastError || 'no answer'}`,
      detail: `Failing since ${hhmm(since)}${rules}. Each alert is tried again after 1, 5, 15 and 60 minutes, then hourly, for 24 hours; the inbox has them all. Importance 6: alerts are not reaching your phone or chat.` }
    : { key: `source:delivery-back:${key}:${iso(since)}:${owner}`, kind: 'source', owner, entityIds: [], sourceId: 'terminal-audit', quality: 'live', importance: 3, at: iso(t),
      title: `Alert deliveries to ${label} work again`,
      detail: `They failed from ${hhmm(since)} to ${hhmm(t)}${rules}; the alerts that waited are being sent. Importance 3: a recovery.` });
}

// ───────────────────────── Delivery ─────────────────────────
interface Row { id: string; user_id: string; rule_id: string; change_key: string; created_at: string; attempts: number; dest: string | null }
const markSent = (rows: Row[], t: number) => { for (const r of rows) run('UPDATE alert_outbox SET sent_at = ?, attempts = attempts + 1, last_attempt_at = ?, next_attempt_at = NULL WHERE id = ?', iso(t), iso(t), r.id); };
const giveUp = (rows: Row[], why: string, t: number) => { for (const r of rows) run('UPDATE alert_outbox SET given_up_at = ?, last_error = ?, next_attempt_at = NULL WHERE id = ?', iso(t), why, r.id); };
const deferTo = (rows: Row[], at: number) => { for (const r of rows) run('UPDATE alert_outbox SET next_attempt_at = ? WHERE id = ?', iso(at), r.id); };
function failed(rows: Row[], err: string, t: number, waitMs?: number) {
  let next = Infinity, gaveUp = 0;
  for (const r of rows) {
    const attempts = (r.attempts || 0) + 1;
    const at = t + Math.max(RETRY[Math.min(attempts - 1, RETRY.length - 1)], waitMs ?? 0);
    if (t - Date.parse(r.created_at) >= GIVE_UP_AFTER) { run('UPDATE alert_outbox SET attempts = ?, last_attempt_at = ?, last_error = ?, given_up_at = ?, next_attempt_at = NULL WHERE id = ?', attempts, iso(t), err, iso(t), r.id); gaveUp++; }
    else { run('UPDATE alert_outbox SET attempts = ?, last_attempt_at = ?, last_error = ?, next_attempt_at = ? WHERE id = ?', attempts, iso(t), err, iso(at), r.id); next = Math.min(next, at); }
  }
  return { next, gaveUp };
}

export async function flushOutbox(t = Date.now()) {
  const due = all<Row>('SELECT * FROM alert_outbox WHERE sent_at IS NULL AND given_up_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at, id LIMIT 5000', iso(t));
  let sent = 0, messages = 0, failedMessages = 0, gaveUp = 0, held = 0, recorded = 0;
  // By destination, then by rule: the budget and the rate limits belong to the destination.
  const byDest = new Map<string, { rule: Rule; rows: Row[] }[]>();
  const rulesSeen = new Map<string, Rule | null>();
  for (const row of due) {
    if (!rulesSeen.has(row.rule_id)) { const r = get<any>('SELECT * FROM alert_rules WHERE id = ?', row.rule_id); rulesSeen.set(row.rule_id, r ? rowToRule(r) : null); }
    const rule = rulesSeen.get(row.rule_id);
    if (!rule) { giveUp([row], 'not sent: the rule was deleted', t); gaveUp++; continue; }
    const url = rule.config.webhook?.url;
    if (!url) { giveUp([row], 'not sent: the rule no longer has a destination', t); gaveUp++; continue; }
    const bad = checkWebhook(url); if (bad) { giveUp([row], `not sent: ${bad}`, t); gaveUp++; continue; }
    const key = destKey(url);
    const list = byDest.get(key) || byDest.set(key, []).get(key)!;
    let g = list.find((x) => x.rule.id === rule.id); if (!g) { g = { rule, rows: [] }; list.push(g); }
    g.rows.push(row);
  }
  for (const [key, groups] of byDest) {
    const s = loadDest(key);
    const by = (s.rulesBy ??= {});
    for (const g of groups) by[g.rule.userId] = [...new Set([...(by[g.rule.userId] || []), g.rule.name])].slice(-5);
    // The destination asked us to wait (429 or 503 with Retry-After), or failed and is tried again
    // later: nothing goes before then.
    const blocked = Math.max(s.waitUntil ?? 0, s.retryAt ?? 0);
    if (blocked > t) { for (const g of groups) deferTo(g.rows, blocked); held += groups.reduce((n, g) => n + g.rows.length, 0); saveDest(key, s); continue; }
    let avail = availableNow(s, t); let stop = false; let resumeAt = t + MIN;
    for (const g of groups) {
      const pairs = g.rows.map((r) => ({ r, c: getChange(r.change_key) }));
      const gone = pairs.filter((p) => !p.c).map((p) => p.r);
      if (gone.length) { giveUp(gone, 'not sent: the change is no longer stored', t); gaveUp += gone.length; }
      const ok = pairs.filter((p) => p.c) as { r: Row; c: StoredChange }[];
      // Ten to a message while the destination allows more messages; its last allowed message (by its own
      // count, or ntfy's RateLimit answer, which also counts other senders on this network) carries
      // everything still waiting, as a digest. A failed message stops the rest until its retry.
      let rest = ok;
      while (rest.length) {
        if (stop) { deferTo(rest.map((p) => p.r), resumeAt); held += rest.length; break; }
        // Over the daily budget: everything waits for one digest when the count allows a message.
        if (avail <= 0) { const at = slotFreesAt(s, t); s.heldSince ??= t; s.heldUntil = at; deferTo(rest.map((p) => p.r), at); held += rest.length; break; }
        const step = avail === 1 && rest.length > PER_MESSAGE ? { pairs: rest, digest: true } : { pairs: rest.slice(0, PER_MESSAGE), digest: false };
        rest = rest.slice(step.pairs.length);
        const left = rest.length;
        const top = step.digest ? [...step.pairs].sort((a, b) => b.c.importance - a.c.importance || b.c.createdAt.localeCompare(a.c.createdAt)).slice(0, 5) : step.pairs;
        const m: Message = step.digest
          ? { items: top.map((p) => p.c), more: step.pairs.length - top.length, digest: { total: step.pairs.length, since: iso(s.heldSince ?? Date.parse(step.pairs[0].r.created_at)) } }
          : { items: step.pairs.map((p) => p.c), more: left };
        const rows = step.pairs.map((p) => p.r);
        s.lastAttemptAt = t; messages++;
        try {
          const res = await post(webhookRequest(g.rule.config.webhook!.format, g.rule.config.webhook!.url, m, g.rule.name));
          const lim = rateLimits(res.headers);
          if (lim.quota != null) s.quota = lim.quota;
          if (lim.remaining != null) { s.remaining = lim.remaining; s.resetAt = lim.resetSec != null ? t + lim.resetSec * 1000 : undefined; }
          if (res.ok) {
            markSent(rows, t); sent += rows.length; s.sent.push(t); avail = Math.min(avail - 1, lim.remaining ?? Infinity);
            s.heldSince = undefined; s.heldUntil = undefined; // a message went: any hold is over (a new one starts afresh)
            for (const u of s.told || []) if (deliveryChange('back', key, s, t, u)) recorded++;
            s.told = undefined;
            // It works again: what waited behind its failures goes on the next run (within a minute), not
            // at each alert's own retry time, which after a few failures is an hour away.
            if (s.failingSince !== undefined) run('UPDATE alert_outbox SET next_attempt_at = ? WHERE dest = ? AND sent_at IS NULL AND given_up_at IS NULL AND next_attempt_at > ?', iso(t), key, iso(t));
            s.lastOkAt = t; s.failingSince = undefined; s.failingRecorded = false; s.waitUntil = undefined; s.retryAt = undefined;
          } else {
            const wait = askedWaitMs(res);
            const f = failed(rows, answerText(res), t, wait); gaveUp += f.gaveUp; failedMessages++;
            s.lastError = answerText(res); s.lastStatus = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`; s.lastErrorAt = t; s.failingSince ??= t;
            if (wait) s.waitUntil = t + wait;
            // The destination is failing: the rest waits with the failed alerts for their next try.
            stop = true; resumeAt = Number.isFinite(f.next) ? f.next : t + MIN; s.retryAt = resumeAt;
          }
        } catch (e: any) {
          const err = String(e?.cause?.code || e?.message || e).slice(0, 200);
          const f = failed(rows, err, t); gaveUp += f.gaveUp; failedMessages++;
          s.lastError = err; s.lastStatus = err.slice(0, 60); s.lastErrorAt = t; s.failingSince ??= t;
          stop = true; resumeAt = Number.isFinite(f.next) ? f.next : t + MIN; s.retryAt = resumeAt;
        }
      }
    }
    saveDest(key, s);
  }
  // A destination failing for an hour is said once, also while it has asked us to wait (an ntfy
  // daily quota answers 429 with a wait of hours): judged for every destination with alerts waiting.
  // Each reader with alerts waiting there is told once, privately, naming only their own rules.
  for (const { dest } of all<{ dest: string }>('SELECT DISTINCT dest FROM alert_outbox WHERE sent_at IS NULL AND given_up_at IS NULL AND dest IS NOT NULL')) {
    const s = loadDest(dest);
    if (s.failingSince === undefined || t - s.failingSince < HOUR) continue;
    const told = new Set(s.told || []); const before = told.size;
    for (const { user_id: u } of all<{ user_id: string }>('SELECT DISTINCT user_id FROM alert_outbox WHERE dest = ? AND sent_at IS NULL AND given_up_at IS NULL', dest)) {
      if (told.has(u)) continue;
      if (deliveryChange('failing', dest, s, t, u)) recorded++;
      told.add(u);
    }
    if (told.size !== before || !s.failingRecorded) { s.told = [...told]; s.failingRecorded = true; saveDest(dest, s); }
  }
  return { due: due.length, sent, messages, failedMessages, gaveUp, held, recorded };
}

/** What waits, per destination, for the job's line on the Data page and the Alerts page. */
function outboxSummary(t = Date.now()) {
  const rows = all<any>('SELECT dest, COUNT(*) AS n, SUM(CASE WHEN attempts > 0 THEN 1 ELSE 0 END) AS failing FROM alert_outbox WHERE sent_at IS NULL AND given_up_at IS NULL GROUP BY dest');
  const pending = rows.reduce((n, r) => n + r.n, 0), failing = rows.reduce((n, r) => n + (r.failing || 0), 0);
  const notes = rows.filter((r) => r.dest).map((r) => { const s = loadDest(r.dest); return s.failingSince !== undefined && s.lastError ? `${destLabel(r.dest)}: ${s.lastStatus || s.lastError.slice(0, 60)}${s.waitUntil && s.waitUntil > t ? `, asked to wait until ${hhmm(s.waitUntil)}` : ''}` : s.heldUntil && s.heldUntil > t ? `${destLabel(r.dest)}: daily limit reached, one digest at ${hhmm(s.heldUntil)}` : ''; }).filter(Boolean);
  const givenUp = get<any>('SELECT COUNT(*) AS n FROM alert_outbox WHERE given_up_at IS NOT NULL AND given_up_at > ?', iso(t - DAY))?.n || 0;
  return { pending, failing, givenUp, notes };
}

// ───────────────────────── Told by default ─────────────────────────
/** Every user gets this rule once, without asking: stopped or frozen data sources, failing deliveries
 *  and the audit's warnings (a hand-kept schedule about to run out) land in the inbox. It is an
 *  ordinary rule: it can be edited, given a phone destination, paused or deleted (and then stays so). */
export const DEFAULT_RULE = { name: 'Data sources and deliveries', config: { kinds: ['source', 'data'], anyOfKinds: true, minImportance: 5, browser: true, inside: true, webhook: null } as RuleConfig };
const defaultKv = (userId: string) => `alerts:default-rule:${userId}`;
export function ensureDefaultRules(userId?: string) {
  const users = all<any>(`SELECT u.id FROM users u WHERE ${userId ? 'u.id = ? AND ' : ''}NOT EXISTS (SELECT 1 FROM kv WHERE kv.k = 'alerts:default-rule:' || u.id)`, ...(userId ? [userId] : []));
  for (const u of users) {
    const id = uid(); const ts = now();
    run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, u.id, DEFAULT_RULE.name, JSON.stringify(DEFAULT_RULE.config), 1, ts, ts);
    kvSet(defaultKv(u.id), { ruleId: id, at: ts });
  }
  if (users.length) invalidateRules();
  return users.length;
}

// ───────────────────────── Upgrades and housekeeping ─────────────────────────
// Earlier versions marked a failed delivery as sent and kept no record of which rule heard which
// change. Once: failures of the last 24 hours that could succeed now are queued again (ntfy never
// delivered before: its title header was refused), and the rules' matches are taken from the inbox.
if (!kvGet('alerts:outbox-v2', false)) {
  const since = iso(Date.now() - DAY);
  run(`UPDATE alert_outbox SET sent_at = NULL, attempts = 1, last_error = error, next_attempt_at = NULL WHERE sent_at IS NOT NULL AND error IS NOT NULL AND created_at > ?
    AND error <> 'rule removed' AND error NOT LIKE 'Host % is not allowed%' AND error NOT LIKE 'Webhooks must use https%' AND error NOT LIKE 'Not a valid URL%'`, since);
  run(`INSERT OR IGNORE INTO alert_matches (rule_id, change_key, user_id, grp, created_at)
    SELECT e.rule_id, e.change_key, e.user_id, COALESCE(f.grp, CASE WHEN e.change_key LIKE 'news:%' THEN e.change_key END), e.created_at
    FROM alert_events e LEFT JOIN change_feed f ON f.key = e.change_key WHERE e.rule_id IS NOT NULL`);
  kvSet('alerts:outbox-v2', true);
}
// Earlier versions recorded a failing delivery as a public change naming its owner's rules, so every
// reader's default rule heard it. Once: those changes go, with every inbox row, match and delivery
// made for them (they describe a state: if it persists, it is recorded again, for its owner only),
// and each destination learns whose rules use it.
if (!kvGet('alerts:private-deliveries-v1', false)) {
  const leaked = "(change_key LIKE 'source:delivery-failing:%' OR change_key LIKE 'source:delivery-back:%') AND change_key NOT IN (SELECT key FROM change_feed WHERE owner IS NOT NULL)";
  for (const t of ['alert_events', 'alert_matches', 'alert_outbox']) run(`DELETE FROM ${t} WHERE ${leaked}`);
  run(`DELETE FROM change_entities WHERE ${leaked}`);
  run("DELETE FROM change_feed WHERE owner IS NULL AND (key LIKE 'source:delivery-failing:%' OR key LIKE 'source:delivery-back:%')");
  const rulesBy = new Map<string, Record<string, string[]>>();
  for (const r of all<any>('SELECT * FROM alert_rules ORDER BY created_at').map(rowToRule)) {
    if (!r.config.webhook?.url) continue;
    const by = rulesBy.get(destKey(r.config.webhook.url)) || rulesBy.set(destKey(r.config.webhook.url), {}).get(destKey(r.config.webhook.url))!;
    by[r.userId] = [...(by[r.userId] || []), r.name].slice(-5);
  }
  for (const { k } of all<{ k: string }>("SELECT k FROM kv WHERE k LIKE 'alerts:dest:%'")) {
    const st = kvGet<DestState>(k, { sent: [] });
    st.failingRecorded = false; st.told = undefined; st.rules = undefined; st.rulesBy = rulesBy.get(k.slice('alerts:dest:'.length)) || {};
    kvSet(k, st);
  }
  kvSet('alerts:private-deliveries-v1', true);
}
/** Once a day: inbox rows and matches whose change the feed no longer keeps (120 days), and
 *  deliveries made or given up more than a week ago. */
function housekeeping(t = Date.now()) {
  if (t - kvGet<number>('alerts:housekeeping-at', 0) < DAY) return null;
  kvSet('alerts:housekeeping-at', t);
  const events = run('DELETE FROM alert_events WHERE change_key NOT IN (SELECT key FROM change_feed)').changes;
  const matched = run('DELETE FROM alert_matches WHERE change_key NOT IN (SELECT key FROM change_feed)').changes;
  run('DELETE FROM alert_bodies WHERE change_key NOT IN (SELECT key FROM change_feed)');
  const week = iso(t - 7 * DAY);
  const outbox = run('DELETE FROM alert_outbox WHERE (sent_at IS NOT NULL AND sent_at < ?) OR (given_up_at IS NOT NULL AND given_up_at < ?)', week, week).changes;
  return { events: Number(events), matched: Number(matched), outbox: Number(outbox) };
}

// Deliveries leave within a minute of the change; each failed one is tried again on its own clock.
registerJob({
  id: 'alert-delivery', label: 'Alert deliveries (webhooks)', group: 'delivery', everyMs: 60_000, firstDelayMs: 30_000, light: true, priority: 1, sourceIds: [],
  rhythm: 'as alerts arrive',
  run: async () => {
    const made = ensureDefaultRules();
    const kept = housekeeping();
    const r = await flushOutbox();
    const o = outboxSummary();
    const parts = [r.sent ? `${r.sent} sent in ${r.messages - r.failedMessages} message${r.messages - r.failedMessages === 1 ? '' : 's'}` : '', o.pending ? `${o.pending} pending, ${o.failing} failing${o.notes.length ? ` (${o.notes.join('; ')})` : ''}` : 'nothing waiting',
      o.givenUp ? `${o.givenUp} given up in the last 24 h` : '', made ? `default rule added for ${made} user${made === 1 ? '' : 's'}` : '',
      kept && (kept.events || kept.outbox) ? `${kept.events} old inbox rows and ${kept.outbox} old deliveries removed` : ''].filter(Boolean);
    // The job itself always ran: a failing destination keeps its own retry clock (1, 5, 15, 60 min),
    // which the job's retry ladder must not slow down.
    return { detail: parts.join('; '), recorded: r.recorded, changed: r.sent > 0, counts: { sent: r.sent, pending: o.pending, failing: o.failing, givenUp: o.givenUp } };
  },
});

// ───────────────────────── Views ─────────────────────────
function alertView(r: any) {
  const c = getChange(r.change_key); if (!c) return null;
  const places = [...new Set(c.entityIds.map((id) => countryOf(id)).filter(Boolean) as string[])];
  return {
    id: r.id, ruleId: r.rule_id, createdAt: r.created_at, readAt: r.read_at, change: c, kindLabel: CHANGE_KINDS[c.kind]?.label, icon: CHANGE_KINDS[c.kind]?.icon,
    entities: c.entityIds.map((id) => stub(id)).filter(Boolean).slice(0, 8), places: places.map((p) => stub(p)).filter(Boolean),
  };
}
/** Unread alerts per country (and US state) for the map layer. */
export function alertsByPlace(userId: string) {
  const rows = all<any>('SELECT * FROM alert_events WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 500', userId);
  const by = new Map<string, { n: number; max: number; titles: string[] }>();
  for (const r of rows) {
    const c = getChange(r.change_key); if (!c) continue;
    const places = new Set<string>(); for (const id of c.entityIds) for (const p of geoChain(id)) if (p.startsWith('country:') || p.startsWith('state:')) places.add(p);
    for (const p of places) { const v = by.get(p) || by.set(p, { n: 0, max: 0, titles: [] }).get(p)!; v.n++; v.max = Math.max(v.max, c.importance); if (v.titles.length < 3) v.titles.push(c.title); }
  }
  return by;
}

/** Each rule's deliveries: last attempt, last success, what waits, what was given up and the
 *  destination's last answer when it failed. */
export function deliveriesFor(userId: string, t = Date.now()) {
  const rules = all<any>('SELECT * FROM alert_rules WHERE user_id = ? ORDER BY created_at', userId).map(rowToRule);
  return rules.map((rule) => {
    const hook = rule.config.webhook;
    const s = get<any>(`SELECT SUM(CASE WHEN sent_at IS NULL AND given_up_at IS NULL THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN sent_at IS NULL AND given_up_at IS NULL AND attempts > 0 THEN 1 ELSE 0 END) AS failing,
      SUM(CASE WHEN given_up_at IS NOT NULL AND given_up_at > ? THEN 1 ELSE 0 END) AS givenUp,
      SUM(CASE WHEN sent_at IS NOT NULL AND sent_at > ? THEN 1 ELSE 0 END) AS sent24h,
      MAX(last_attempt_at) AS lastAttemptAt, MAX(sent_at) AS lastSentAt,
      MIN(CASE WHEN sent_at IS NULL AND given_up_at IS NULL THEN next_attempt_at END) AS nextAttemptAt FROM alert_outbox WHERE rule_id = ?`, iso(t - 7 * DAY), iso(t - DAY), rule.id) || {};
    const err = get<any>('SELECT last_error, last_attempt_at, given_up_at FROM alert_outbox WHERE rule_id = ? AND last_error IS NOT NULL ORDER BY COALESCE(last_attempt_at, given_up_at) DESC LIMIT 1', rule.id);
    const errAt = err?.last_attempt_at || err?.given_up_at;
    const d = hook?.url ? loadDest(destKey(hook.url)) : undefined;
    // The rule's own last failed answer; else, while its destination fails (its alerts wait behind
    // another rule's failed one), the destination's answer.
    const own = err && (!s.lastSentAt || errAt > s.lastSentAt) ? { text: err.last_error as string, at: errAt as string } : null;
    const shown = own || (d?.failingSince !== undefined && d.lastError ? { text: d.lastError, at: d.lastErrorAt !== undefined ? iso(d.lastErrorAt) : null } : null);
    return {
      ruleId: rule.id, name: rule.name, destination: hook?.url ? destLabel(destKey(hook.url)) : null, format: hook?.format ?? null,
      pending: s.pending || 0, failing: s.failing || 0, givenUp: s.givenUp || 0, sent24h: s.sent24h || 0,
      lastAttemptAt: s.lastAttemptAt || null, lastSentAt: s.lastSentAt || null, nextAttemptAt: s.nextAttemptAt || null,
      lastError: shown?.text ?? null, lastErrorAt: shown?.at ?? null,
      failingSince: d?.failingSince !== undefined ? iso(d.failingSince) : null, waitUntil: d?.waitUntil && d.waitUntil > t ? iso(d.waitUntil) : null,
      digestAt: d?.heldUntil && d.heldUntil > t ? iso(d.heldUntil) : null, usedToday: d ? d.sent.filter((x) => x > t - DAY).length : 0, dailyLimit: Math.min(DAILY_LIMIT, d?.quota ?? Infinity),
    };
  });
}

// ───────────────────────── Notes ─────────────────────────
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Append an alert to a note (or today's daily note) as a dated, sourced line with entity links. */
export function appendToNote(userId: string, changeKey: string, target: { noteId?: string; daily?: string }) {
  const c = getChange(changeKey); if (!c || (c.owner && c.owner !== userId)) throw new Error('This change is no longer stored.');
  let noteId = target.noteId;
  if (!noteId && target.daily) {
    noteId = findNoteByTitle(userId, target.daily);
    if (!noteId) { noteId = uid(); saveNote(userId, noteId, { title: target.daily, category: 'Daily note', tags: ['daily'], bodyHtml: '' }, true); }
  }
  const n = noteId ? loadNote(userId, noteId) : undefined;
  if (!n) throw new Error('Note not found.');
  const links = c.entityIds.map((id) => getEntity(id)).filter(Boolean).slice(0, 6).map((e) => `<a href="/entity/${encodeURIComponent(e!.id)}">${esc(e!.name)}</a>`).join(', ');
  const when = new Date(c.at).toISOString().slice(0, 16).replace('T', ' ');
  const block = `<p>🔔 <strong>${esc(c.title)}</strong> — ${when} UTC · ${CHANGE_KINDS[c.kind]?.label || c.kind} · importance ${c.importance}/10${c.url ? ` · <a href="${esc(c.url)}">source</a>` : ''}${links ? `<br>${links}` : ''}</p>`;
  saveNote(userId, n.id, { ...n, bodyHtml: `${n.bodyHtml || ''}${block}`, bodyText: undefined, entityIds: [...new Set([...(n.entityIds || []), ...c.entityIds.filter((id) => getEntity(id))])] }, false);
  return n.id;
}

// ───────────────────────── API ─────────────────────────
const hasWatch = (c: RuleConfig) => !!(c.entities?.length || c.watchlists?.length || c.noteIds?.length || c.allNotes || c.positions || c.places?.length);
function sanitizeConfig(b: any): RuleConfig | string {
  const arr = (v: any, max = 500) => (Array.isArray(v) ? [...new Set(v.map(String))].slice(0, max) : undefined);
  const numOrNull = (v: any) => (v === null || v === '' ? null : v === undefined ? undefined : Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : undefined);
  const cfg: RuleConfig = {
    entities: arr(b.entities)?.filter((id) => getEntity(id)), watchlists: arr(b.watchlists, 50), noteIds: arr(b.noteIds, 200), allNotes: !!b.allNotes, positions: !!b.positions,
    places: arr(b.places, 200)?.filter((id) => getEntity(id)), inside: b.inside !== false,
    kinds: arr(b.kinds, 20)?.filter((k) => k in CHANGE_KINDS) as ChangeKind[] | undefined,
    minImportance: b.minImportance == null ? undefined : Math.max(1, Math.min(10, Math.round(Number(b.minImportance)) || DEFAULTS.minImportance)),
    pricePct: numOrNull(b.pricePct), fxPct: numOrNull(b.fxPct), yieldBp: numOrNull(b.yieldBp), browser: b.browser !== false,
    webhook: b.webhook?.url ? { url: String(b.webhook.url).trim(), format: (['slack', 'discord', 'ntfy', 'json'] as const).find((f) => f === b.webhook.format) ?? 'json' } : null,
  };
  if (cfg.webhook) { const bad = checkWebhook(cfg.webhook.url); if (bad) return bad; }
  // "Anything of these kinds": asked for, or kinds sent with nothing to watch at all. Things to watch
  // that were sent but are not known (all filtered out) are refused rather than read as "anything".
  const sentWatch = ['entities', 'watchlists', 'noteIds', 'places'].some((k) => Array.isArray(b[k]) && b[k].length) || !!b.allNotes || !!b.positions;
  const anyOfKinds = b.anyOfKinds === true || (b.anyOfKinds === undefined && !sentWatch && !!cfg.kinds?.length);
  if (anyOfKinds) {
    if (!cfg.kinds?.length) return 'Tick at least one kind of change: a rule for “anything of these kinds” needs kinds.';
    return { kinds: cfg.kinds, anyOfKinds: true, minImportance: cfg.minImportance, pricePct: cfg.pricePct, fxPct: cfg.fxPct, yieldBp: cfg.yieldBp, browser: cfg.browser, inside: true, webhook: cfg.webhook };
  }
  if (!hasWatch(cfg)) return sentWatch ? 'None of the things picked to watch is known to the terminal any more: pick them again.' : 'Pick at least one thing to watch (an entity, a watchlist, notes, positions or a place on the map), or choose “anything of these kinds” and tick the kinds.';
  return cfg;
}

export function registerAlertRoutes(r: express.Router) {
  const uidOf = (req: AuthedRequest) => { const u = req.userId!; ensureDefaultRules(u); return u; };
  r.get('/alerts/summary', (req: AuthedRequest, res) => {
    const u = uidOf(req);
    const unread = get<any>('SELECT COUNT(*) AS n FROM alert_events WHERE user_id = ? AND read_at IS NULL', u)?.n || 0;
    const latest = all<any>('SELECT * FROM alert_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 6', u).map(alertView).filter(Boolean);
    const browserRules = all<any>('SELECT id, config FROM alert_rules WHERE user_id = ? AND enabled = 1', u).filter((x) => J(x.config, {}).browser !== false).map((x) => x.id);
    res.json({ unread, latest, browserRules });
  });
  r.get('/alerts', (req: AuthedRequest, res) => {
    const u = uidOf(req); const q = req.query;
    const where = ['user_id = ?']; const params: any[] = [u];
    if (q.unread === '1') where.push('read_at IS NULL');
    if (q.rule) { where.push('rule_id = ?'); params.push(String(q.rule)); }
    if (q.before) { where.push('created_at < ?'); params.push(String(q.before)); }
    let rows = all<any>(`SELECT * FROM alert_events WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, ...params, Math.min(300, Number(q.limit) || 100)).map(alertView).filter(Boolean) as any[];
    if (q.kind) rows = rows.filter((a) => a.change.kind === q.kind);
    if (q.place) rows = rows.filter((a) => a.change.entityIds.some((id: string) => geoChain(id).includes(String(q.place)) || id === q.place));
    res.json({ alerts: rows, kinds: CHANGE_KINDS });
  });
  r.post('/alerts/read', (req: AuthedRequest, res) => {
    const u = uidOf(req); const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (req.body?.all) run('UPDATE alert_events SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), u);
    else for (const id of ids.slice(0, 500)) run('UPDATE alert_events SET read_at = ? WHERE id = ? AND user_id = ?', now(), id, u);
    res.json({ ok: true });
  });
  r.post('/alerts/:id/to-note', (req: AuthedRequest, res) => {
    const u = uidOf(req);
    const ev = get<any>('SELECT * FROM alert_events WHERE id = ? AND user_id = ?', req.params.id, u);
    const changeKey = ev?.change_key || (req.params.id === 'change' ? String(req.body?.changeKey || '') : '');
    if (!changeKey) return res.status(404).json({ error: 'Alert not found' });
    try { res.json({ noteId: appendToNote(u, changeKey, { noteId: req.body?.noteId, daily: req.body?.daily }) }); }
    catch (e: any) { res.status(400).json({ error: e.message }); }
  });
  r.get('/alerts/rules', (req: AuthedRequest, res) => {
    const u = uidOf(req); const auto = kvGet<{ ruleId?: string } | null>(defaultKv(u), null)?.ruleId;
    res.json(all<any>('SELECT * FROM alert_rules WHERE user_id = ? ORDER BY created_at', u).map((x) => ({ ...rowToRule(x), auto: x.id === auto || undefined })));
  });
  r.get('/alerts/deliveries', (req: AuthedRequest, res) => {
    const u = uidOf(req);
    res.json({ rules: deliveriesFor(u), publicUrl: !!publicUrl(), dailyLimit: DAILY_LIMIT, retries: 'after 1, 5, 15 and 60 minutes, then hourly, for 24 hours' });
  });
  r.post('/alerts/rules', (req: AuthedRequest, res) => {
    const cfg = sanitizeConfig(req.body?.config || {});
    if (typeof cfg === 'string') return res.status(400).json({ error: cfg });
    const id = uid(); const ts = now();
    run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, uidOf(req), String(req.body?.name || 'Alert').slice(0, 120), JSON.stringify(cfg), 1, ts, ts);
    invalidateRules();
    res.status(201).json(rowToRule(get<any>('SELECT * FROM alert_rules WHERE id = ?', id)));
  });
  r.put('/alerts/rules/:id', (req: AuthedRequest, res) => {
    const cur = get<any>('SELECT * FROM alert_rules WHERE id = ? AND user_id = ?', req.params.id, uidOf(req));
    if (!cur) return res.status(404).json({ error: 'Rule not found' });
    const cfg = req.body?.config ? sanitizeConfig(req.body.config) : J(cur.config, {});
    if (typeof cfg === 'string') return res.status(400).json({ error: cfg });
    run('UPDATE alert_rules SET name = ?, config = ?, enabled = ?, updated_at = ? WHERE id = ?', String(req.body?.name ?? cur.name).slice(0, 120), JSON.stringify(cfg), req.body?.enabled === undefined ? cur.enabled : req.body.enabled ? 1 : 0, now(), cur.id);
    invalidateRules();
    res.json(rowToRule(get<any>('SELECT * FROM alert_rules WHERE id = ?', cur.id)));
  });
  r.delete('/alerts/rules/:id', (req: AuthedRequest, res) => {
    run('DELETE FROM alert_rules WHERE id = ? AND user_id = ?', req.params.id, uidOf(req)); invalidateRules(); res.json({ ok: true });
  });
  // "Send test" shows the destination's own answer: its status and the start of what it said.
  r.post('/alerts/rules/test-webhook', async (req: AuthedRequest, res) => {
    const url = String(req.body?.url || '').trim(); const bad = checkWebhook(url);
    if (bad) return res.status(400).json({ error: bad });
    const sample: StoredChange = { key: 'test', kind: 'source', entityIds: [], title: 'Test message from the Global Intelligence Terminal', sourceId: 'terminal-audit', quality: 'live', importance: 5, at: now(), createdAt: now() };
    const format = ['slack', 'discord', 'ntfy', 'json'].includes(req.body?.format) ? req.body.format : 'json';
    try {
      const r2 = await post(webhookRequest(format, url, { items: [sample], more: 0 }, String(req.body?.name || 'Test').slice(0, 120)));
      res.json({ ok: r2.ok, status: r2.status, answer: answerText(r2) });
    } catch (e: any) { res.status(502).json({ error: `No answer from ${new URL(url).hostname}: ${String(e?.cause?.code || e?.message || e).slice(0, 200)}` }); }
  });
  // Changes for a note's linked entities since it was last edited (shown on the note page).
  r.get('/notes/:id/changes', (req: AuthedRequest, res) => {
    const n = loadNote(req.userId!, req.params.id);
    if (!n) return res.status(404).json({ error: 'Note not found' });
    const since = String(req.query.since || n.updatedAt);
    res.json({ since, changes: changesFor(n.entityIds || [], { since, limit: 30, minImportance: Number(req.query.min) || 3, viewer: req.userId }).map((c) => ({ ...c, entities: c.entityIds.map((id) => stub(id)).filter(Boolean).slice(0, 6), icon: CHANGE_KINDS[c.kind]?.icon })) });
  });
  // "N updates" badges for the research list: changes on each note's entities since it was last edited.
  r.get('/notes-updates', (req: AuthedRequest, res) => {
    const u = req.userId!; const out: Record<string, number> = {};
    for (const n of all<any>('SELECT id, updated_at FROM notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 300', u)) {
      const ids = all<any>('SELECT entity_id FROM note_entities WHERE note_id = ?', n.id).map((x) => x.entity_id);
      const k = countChanges(ids, n.updated_at, 4, u); if (k) out[n.id] = k;
    }
    res.json(out);
  });
}

/** For tests. */
export const _test = { matches, sanitizeConfig, concerns, flushOutbox, housekeeping, deliveriesFor, destKey, loadDest, resetRuleCache: invalidateRules };
