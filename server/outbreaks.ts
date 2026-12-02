// Disease outbreak notices (part of HAZ): every Disease Outbreak News notice the World Health
// Organization publishes, with the disease and the countries its title names, on the HAZ page, in the
// hazards card of country profiles, as the map layer "outbreaks" (countries named in a notice of the
// last 90 days) and as the change kind "outbreak" (an alert when WHO names a country someone follows).
//
//   • Job who-don, every 3 hours. WHO publishes a notice every week or so, on working days. Each run
//     asks WHO's own "last edited" field first (under 1 KB: how many notices there are and when one was
//     last edited) and downloads the list only when that changed; the list is every notice WHO dates
//     within the last 400 days, read in full (WHO's own count must match) or not at all, so the last
//     good copy stays in use, labelled with its date, when WHO does not answer.
//   • Job who-emergencies, every 6 hours. The public health emergencies of international concern in
//     force are a short list kept by hand (EMERGENCIES), each with WHO's statement and the day it was
//     checked. The job reads the titles of WHO's news since its last run: a newer Emergency Committee
//     statement about one of them, or other WHO news naming its disease, is opened, and the
//     Director-General's determination it reports ("continues to constitute" or "no longer
//     constitutes" an emergency) is kept as one word, never the text. A statement it cannot read, or
//     other news that seems to end one, marks the emergency "to verify" for a person; a declaration of
//     a new emergency is announced. A notice about a disease whose emergency is in force has
//     importance 9, else 7.
//
// Only a notice's title, dates, number and link are kept; the summary, assessment and advice are WHO's
// copyright, and the request asks only for the fields kept (server/outbreakParse.ts).
import type express from 'express';
import crypto from 'node:crypto';
import { cached, fetchConditional, fetchJson, fetchText, heldCopy, nameProvider, requireRows, NOT_MODIFIED, type Conditional } from './cache.js';
import { registerLayer } from './mapRegistry.js';
import { registerChangeKind, recordChange, lateChange, lateWhy, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob, removeJob, jobStatus, runJobSoon, type JobContext, type JobResult } from './schedule.js';
import { byIso3, stub, entityByQid } from './graph.js';
import { resolveCountry, StillLoading } from './hazards.js';
import type { Issue } from './consistency.js';
import type { LateWhy } from './runScope.js';
import * as P from './outbreakParse.js';

const HOUR = 3600_000, DAY = 86400_000;
export const EVERY_MS = 3 * HOUR;
export const EMERGENCY_EVERY_MS = 6 * HOUR;
export const LIST_KEY = 'who-don:list';
const TTL_SEC = EVERY_MS / 1000 - 60;
/** The list holds every notice WHO dates within this many days (the country card needs 365). */
export const HOLD_DAYS = 400;
export const LAYER_DAYS = 90, COUNTRY_DAYS = 365, PAGE_DAYS = 365;
/** A notice first seen within a week of the date WHO gives it is news; one dated earlier is an old
 *  notice WHO re-published (1998DON236 went up again in 2024), listed but never announced. */
const NEWS_DAYS = 7;
/** After time off, notices dated since the last good run are announced, at most a year back… */
export const CATCHUP_DAYS = 365;
/** …the newest dozen one by one (marked as found late), any more in one summary. */
export const NEWS_CAP = 12;
/** A run is catching up (what it finds may be marked as found late) only when it is at least this far
 *  behind its schedule: the terminal was off or asleep, or WHO could not be read. Every regular run
 *  starts a moment after its due time, so ctx.gapMs is a few milliseconds above 0 even on time (HAZ,
 *  server/hazards.ts, uses the same hour). */
const LATE_GAP_MS = HOUR;
/** WHO has published at least 38 notices a year since 2020: fewer than this in 400 days is a broken answer. */
const MIN_ROWS = 5;
const MAX_PAGES = 10;
/** A copy older than two intervals is labelled as WHO not having answered. */
const STALE_MS = 2 * EVERY_MS;
export const NOTE = 'WHO publishes a Disease Outbreak News notice after it has verified an event with the country concerned, often days or weeks after the first reports: these lists are never live.';
export const CREDIT = 'World Health Organization, Disease Outbreak News';

// Tests set the clock; what is recent or current is judged by it.
let fixedNow: number | null = null;
const clock = () => fixedNow ?? Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

// ═════════════════════════ Emergencies of international concern ═════════════════════════
export interface Emergency {
  id: string;
  /** What WHO determined to be the emergency. */
  name: string;
  short: string;
  /** Notices about it (their disease, as the title gives it). */
  notices: RegExp;
  /** WHO news titles about it that are Emergency Committee statements (they also have EMERGENCY_TITLE's words). */
  statements: RegExp;
  /** Other WHO news titles about it. WHO reported the determination of 25 Nov 2026 on the Bundibugyo
   *  emergency in a release titled "WHO issues updated Ebola response recommendations…", so these are
   *  opened too; only a determination that it continues is taken from them. */
  related: RegExp;
  /** Countries it concerns (alert rules on them hear when it ends); none for a worldwide one. */
  countries: string[];
  declared: { date: string; title: string; url: string };
  /** WHO's latest determination that it continues, as checked by hand: the day of the determination,
   *  the page that reports it (WHO's title), the day WHO published that page, and after which meeting
   *  (in words, with the meeting's day as WHO's page gives it). */
  confirmed: { date: string; title: string; url: string; published: string; note?: string; meeting?: string };
  /** Its Emergency Committee as WHO's page of IHR Emergency Committees (P.COMMITTEES_PAGE) names and
   *  links it: the job confirms the row while that page lists the committee as ongoing. */
  committee: P.Committee;
  /** The day a person last checked this row against WHO's pages. */
  checked: string;
}
/** Checked on WHO's own pages on 2 Dec 2026 (the page of IHR Emergency Committees listed exactly these
 *  two as ongoing). The mpox emergency is not here: the Director-General determined on 5 Sep 2025 that
 *  it no longer constitutes one (statement of 30 Oct 2025). */
export const EMERGENCIES: Emergency[] = [
  {
    id: 'polio', short: 'Polio', name: 'International spread of poliovirus (wild poliovirus type 1 and circulating vaccine-derived poliovirus)',
    notices: /polio|\b(?:c?vdpv\d?|wpv\d?)\b/i, statements: /\bpolio/i, related: /\bpolio/i, countries: [],
    declared: { date: '2014-05-05', title: 'WHO statement on the meeting of the International Health Regulations Emergency Committee concerning the international spread of wild poliovirus', url: 'https://www.who.int/news/item/05-05-2014-who-statement-on-the-meeting-of-the-international-health-regulations-emergency-committee-concerning-the-international-spread-of-wild-poliovirus' },
    confirmed: { date: '2026-11-12', title: 'Statement of the Forty-sixth Meeting of the Polio IHR Emergency Committee', url: 'https://www.who.int/news/item/13-11-2026-statement-of-the-forty-sixth-meeting-of-the-polio-ihr-emergency-committee', published: '2026-11-13', note: 'after the 46th meeting of its Emergency Committee', meeting: '2026-09-30' },
    committee: { name: 'Poliovirus IHR Emergency Committee', url: 'https://www.who.int/groups/poliovirus-ihr-emergency-committee' },
    checked: '2026-12-02',
  },
  {
    id: 'bvd-2026', short: 'Ebola (Bundibugyo virus)', name: 'Epidemic of Ebola disease caused by Bundibugyo virus in the Democratic Republic of the Congo',
    notices: /bundibugyo/i, statements: /bundibugyo|\bBVD\b/i, related: /\bebola\b|bundibugyo|\bBVD\b/i, countries: ['COD', 'UGA'],
    declared: { date: '2026-05-17', title: 'Epidemic of Ebola Disease caused by Bundibugyo virus in the Democratic Republic of the Congo and Uganda determined a public health emergency of international concern', url: 'https://www.who.int/news/item/17-05-2026-epidemic-of-ebola-disease-in-the-democratic-republic-of-the-congo-and-uganda-determined-a-public-health-emergency-of-international-concern' },
    confirmed: { date: '2026-11-25', title: 'WHO issues updated Ebola response recommendations, calling for improved security and accelerated research', url: 'https://www.who.int/news/item/27-11-2026-who-issues-updated-ebola-response-recommendations--calling-for-improved-security-and-accelerated-research', published: '2026-11-27', note: 'after the third meeting of its Emergency Committee', meeting: '2026-11-17' },
    committee: { name: 'Ebola Bundibugyo virus disease epidemic in the Democratic Republic of the Congo IHR Emergency Committee', url: 'https://www.who.int/groups/ihr-emergency-committee-regarding-the-epidemic-of-ebola-bundibugyo-virus-disease-in-the-drc' },
    checked: '2026-12-02',
  },
];
/** Statements older than this without a newer one: WHO's committees meet about every three months
 *  (the polio committee's longest gap since 2024 was 174 days), so the row needs a look. */
const STATEMENT_DAYS = 180;
/** WHO's statements unread for this long: the list is no longer checked, so its importance 9 stops. */
const UNCHECKED_DAYS = 30;
/** A row WHO's page of Emergency Committees has not listed as ongoing for this long (the page not
 *  read, or no longer naming the committee as the terminal knows it) is not confirmed: an audit
 *  warning, and its importance 9 stops. */
const CONFIRM_DAYS = 30;
/** Statements this close after the last determination known (one the terminal read, or the one checked
 *  by hand) belong to the same meeting: its recommendations and its report come days or weeks apart. */
const COMPANION_DAYS = 30;
/** A page that failed this many reads is settled as unreadable, so the job does not retry it for ever. */
const MAX_TRIES = 4;
const EC_KV = 'who-don:statements';
/** When this terminal first ran the emergencies' check (a warning that it never succeeded waits a month from here). */
const TRACKED_KV = 'who-don:tracked';
/** A WHO news item about an emergency: a committee statement (kind absent, as stored before), or other
 *  news about it ('related'). Only its title, date, link and the determination read from its page. */
export interface EcItem { id: string; title: string; date: string; url: string; kind?: 'related'; verdict?: P.Verdict; readAt?: string; error?: string; tries?: number }
/** What the job knows: WHO's news items of interest, and WHO's list of ongoing Emergency Committees as
 *  last read (`committees`, with the page's Last-Modified and ETag for the next conditional read) with,
 *  for each row, the last read that listed its committee (`listed`). */
interface EcState { checkedAt?: string; newestNews?: string; items: EcItem[]; committees?: { readAt: string; ongoing: P.Committee[]; lastModified?: string; etag?: string }; listed?: Record<string, string> }
const ecState = (): EcState => { const s = kvGet<EcState | null>(EC_KV, null); return s && Array.isArray(s.items) ? s : { items: [] }; };
/** Committees WHO lists as ongoing that no row of the hand-kept list is about. */
export const unknownCommittees = (ec = ecState()) => (ec.committees?.ongoing ?? []).filter((c) => !EMERGENCIES.some((r) => P.sameCommittee(c, r.committee)));
const LIST_CHECKED = EMERGENCIES.map((e) => e.checked).sort().at(-1) ?? '2026-12-01';

export type EmState = 'in force' | 'ended' | 'to verify';
export interface EmergencyStatus {
  id: string; name: string; short: string; countries: string[]; declared: Emergency['declared']; checked: string;
  state: EmState;
  /** What the state rests on: the hand-checked statement, or a newer one the terminal read. */
  basis: { date: string; title: string; url: string; by: 'hand' | 'statement'; note?: string; meeting?: string };
  /** Newer WHO statements about it whose determination could not be read (or news that seems to end it). */
  unread: EcItem[];
  /** Why it is "to verify": a newer statement it could not read, news that seems to end it, or WHO's
   *  page of Emergency Committees no longer listing its committee as ongoing. */
  verify?: 'statement' | 'news' | 'committees';
  /** Its committee, the last time WHO's page of Emergency Committees listed it as ongoing, and
   *  whether that was within CONFIRM_DAYS. */
  committee: P.Committee; listedAt?: string; committeesReadAt?: string; confirmed: boolean;
  /** In force; WHO's latest determination within STATEMENT_DAYS; WHO's statements read within
   *  UNCHECKED_DAYS; and listed as ongoing by WHO's page of committees within CONFIRM_DAYS: only then
   *  do its notices get importance 9. */
  current: boolean;
  statementsCheckedAt?: string;
}
/** Whether a WHO news item is about this emergency: a statement by its title's words, other news by the disease. */
const aboutEmergency = (r: Emergency, i: Pick<EcItem, 'title' | 'kind'>) => (i.kind === 'related' ? r.related : r.statements).test(i.title);
/** Each emergency's state: the hand-kept row, overruled by a newer WHO determination the terminal read
 *  (the newest decides): a committee statement's either way, other WHO news only when it says the
 *  emergency continues. "To verify" when a newer statement could not be read (unless it came within a
 *  month of the last determination known, read or checked by hand: a meeting's recommendations and its
 *  report come days or weeks apart, while a later meeting's, unread, is a determination nobody has
 *  seen), or when other news seems to end it (an end is announced only from a committee statement).
 *  A statement whose page has not loaded yet is no doubt while the job still tries it (MAX_TRIES).
 *  WHO's page of Emergency Committees is the other authority: a row whose committee it no longer lists
 *  as ongoing is "to verify" too (unless a committee statement the terminal read says it ended). */
export function emergencyStatus(now = clock()): EmergencyStatus[] {
  const ec = ecState();
  const checkedOk = !!ec.checkedAt && now - Date.parse(ec.checkedAt) <= UNCHECKED_DAYS * DAY;
  return EMERGENCIES.map((r) => {
    const newer = ec.items.filter((i) => aboutEmergency(r, i) && i.date.slice(0, 10) > r.confirmed.published).sort((a, b) => b.date.localeCompare(a.date));
    const clear = newer.find((i) => i.verdict === 'continues' || (i.verdict === 'ended' && i.kind !== 'related'));
    const basis = clear ? { date: clear.date.slice(0, 10), title: clear.title, url: clear.url, by: 'statement' as const } : { date: r.confirmed.date, title: r.confirmed.title, url: r.confirmed.url, by: 'hand' as const, note: r.confirmed.note, meeting: r.confirmed.meeting };
    const known = Date.parse(clear ? clear.date : r.confirmed.published);
    const after = newer.filter((i) => i !== clear && (!clear || i.date > clear.date));
    // Read (or settled as unreadable) and saying neither: a doubt; still waiting for its page: not yet.
    const doubts = after.filter((i) => (i.kind === 'related' ? i.verdict === 'ended' : !!i.verdict && Date.parse(i.date) - known > COMPANION_DAYS * DAY));
    const listedAt = ec.listed?.[r.id];
    const delisted = !!ec.committees && !ec.committees.ongoing.some((c) => P.sameCommittee(c, r.committee));
    const ended = clear?.verdict === 'ended' && !doubts.length;
    const state: EmState = ended ? 'ended' : doubts.length || delisted ? 'to verify' : 'in force';
    const verify = state !== 'to verify' ? undefined : doubts.length ? (doubts[0].kind === 'related' ? 'news' as const : 'statement' as const) : 'committees' as const;
    const fresh = now - Date.parse(basis.date) <= STATEMENT_DAYS * DAY;
    const confirmed = !!listedAt && now - Date.parse(listedAt) <= CONFIRM_DAYS * DAY;
    return { id: r.id, name: r.name, short: r.short, countries: r.countries, declared: r.declared, checked: r.checked, state, basis,
      unread: doubts.length ? doubts : after.filter((i) => i.kind !== 'related'), verify, committee: r.committee, listedAt, committeesReadAt: ec.committees?.readAt, confirmed,
      current: state === 'in force' && fresh && checkedOk && confirmed, statementsCheckedAt: ec.checkedAt };
  });
}
/** The emergency a notice belongs to, when it is in force and current. */
export function emergencyFor(n: Pick<P.Notice, 'disease' | 'title'>, status = emergencyStatus()) {
  const row = EMERGENCIES.find((r) => r.notices.test(n.disease || n.title));
  const st = row && status.find((s) => s.id === row.id);
  return st?.current ? st : undefined;
}
/** Declarations of a new emergency, in the last year, that the hand-kept list does not have. */
export function newDeclarations(ec = ecState(), now = clock()) {
  return ec.items.filter((i) => P.DECLARATION_TITLE.test(i.title) && !EMERGENCIES.some((r) => r.statements.test(i.title)) && i.date.slice(0, 10) > LIST_CHECKED && Date.parse(i.date) >= now - 365 * DAY);
}
const whoEntity = () => entityByQid('Q7817');

/** Audit warnings (server/outbreakAudit.ts registers them; importance 5 in the feed, "schedule-ending"):
 *  a row to verify, a row WHO's page of Emergency Committees has not confirmed for a month, a row whose
 *  last statement is old, WHO's statements unread, an ongoing committee or a new declaration the list
 *  does not have. The words name dates, never counts of days, so each warning is recorded once. */
export function emergencyIssues(now = clock()): Issue[] {
  const ec = ecState(); const entityId = whoEntity(); const out: Issue[] = [];
  const push = (message: string) => out.push({ severity: 'warning', category: 'schedule-ending', message, ...(entityId ? { entityId } : {}) });
  const tracked = kvGet<number | null>(TRACKED_KV, null) ?? now;
  const checkedOk = ec.checkedAt ? now - Date.parse(ec.checkedAt) <= UNCHECKED_DAYS * DAY : now - tracked <= UNCHECKED_DAYS * DAY;
  if (!checkedOk) push(`WHO’s emergencies of international concern have not been checked against WHO’s statements since ${ec.checkedAt ? P.fmtDay(ec.checkedAt) : `the terminal started checking them on ${P.fmtDay(iso(tracked))}`}: outbreak notices are not marked as part of an emergency until they are.`);
  for (const s of emergencyStatus(now)) {
    if (s.state === 'to verify' && s.verify === 'committees') push(`WHO’s emergency list: “${s.short}” needs checking: WHO’s page of IHR Emergency Committees no longer lists “${s.committee.name}” among the ongoing ones.`);
    else if (s.state === 'to verify') push(`WHO’s emergency list: “${s.short}” needs checking against WHO’s ${s.unread[0]?.kind === 'related' ? 'news' : 'statement'} “${s.unread[0]?.title}” of ${P.fmtDay(s.unread[0]?.date || s.basis.date)}, ${s.unread[0]?.verdict === 'ended' ? 'which seems to say it has ended' : 'which the terminal could not read as continuing or ending it'}.`);
    // The job runs (else the warning above says so) but WHO's page has not confirmed the row for a month.
    else if (s.state === 'in force' && ec.checkedAt && checkedOk && !s.confirmed && now - tracked > CONFIRM_DAYS * DAY) push(`WHO’s emergency list: “${s.short}” has not been confirmed on WHO’s page of IHR Emergency Committees since ${s.listedAt ? P.fmtDay(s.listedAt) : `the terminal started checking it on ${P.fmtDay(iso(tracked))}`}: its outbreak notices are not marked as part of an emergency until it is.`);
    else if (s.state === 'in force' && now - Date.parse(s.basis.date) > STATEMENT_DAYS * DAY) push(`WHO’s emergency list: no WHO statement on “${s.short}” since ${P.fmtDay(s.basis.date)}: check on WHO’s pages whether it is still in force.`);
    else if (s.state === 'ended') out.push({ severity: 'info', category: 'schedule-ending', message: `WHO’s emergency list: “${s.short}” ended according to WHO’s statement of ${P.fmtDay(s.basis.date)}; the terminal treats it as ended, and the row can be removed.`, ...(entityId ? { entityId } : {}) });
  }
  for (const c of unknownCommittees(ec)) push(`WHO lists an ongoing IHR Emergency Committee that the terminal’s emergency list does not have, “${c.name}”: check whether WHO has determined a public health emergency of international concern (its outbreak notices are not marked as part of an emergency until the list has it).`);
  for (const d of newDeclarations(ec, now)) push(`WHO declared a public health emergency of international concern on ${P.fmtDay(d.date)} (“${d.title}”) that the terminal’s emergency list does not have: its outbreak notices are not marked as part of an emergency until it is added.`);
  return out;
}

// ═════════════════════════ The list of notices ═════════════════════════
interface ListPayload { rows: P.DonRow[]; count: number; since: string; probe: string }
/** Only the fields asked for, whatever WHO sends. */
const trimRow = (r: any): P.DonRow => ({ Id: r?.Id ?? null, DonId: r?.DonId ?? null, UrlName: r?.UrlName ?? null, Title: r?.Title ?? null, OverrideTitle: r?.OverrideTitle ?? null, UseOverrideTitle: r?.UseOverrideTitle ?? null, PublicationDate: r?.PublicationDate ?? null, PublicationDateAndTime: r?.PublicationDateAndTime ?? null, LastModified: r?.LastModified ?? null });
const JSON_HDR = { Accept: 'application/json' };
/** WHO's "last edited" check, then (only when it changed) the list. `v.etag` carries the check's answer
 *  of the copy held (cache.ts keeps it with the copy): the same answer is "not modified". */
async function fetchList(v?: Conditional): Promise<ListPayload | typeof NOT_MODIFIED> {
  const pr = await fetchJson(P.probeUrl(), JSON_HDR);
  const count = Number(pr?.['@odata.count']); const top = Array.isArray(pr?.value) ? pr.value[0] : undefined;
  if (!Number.isFinite(count) || count < 1 || typeof top?.LastModified !== 'string') throw new Error('WHO’s outbreak notices answered without a count or a last-edited date');
  const sig = `${count}|${top.LastModified}|${top.Id}`;
  if (v) v.next = { etag: sig };
  if (v?.etag === sig) return NOT_MODIFIED;
  const since = `${iso(clock() - HOLD_DAYS * DAY).slice(0, 10)}T00:00:00Z`;
  const rows: P.DonRow[] = []; let total = NaN;
  for (let page = 0; page < MAX_PAGES; page++) {
    const j = await fetchJson(P.listUrl(since, page * P.PAGE_SIZE), JSON_HDR);
    if (!Array.isArray(j?.value)) throw new Error('WHO’s outbreak notices answered without a list');
    total = Number(j['@odata.count']);
    rows.push(...j.value.map(trimRow));
    if (j.value.length < P.PAGE_SIZE || rows.length >= total) break;
  }
  requireRows(rows, MIN_ROWS, `WHO’s outbreak notices since ${since.slice(0, 10)}`);
  if (!(rows.length >= total)) throw new Error(`WHO counted ${Number.isFinite(total) ? total : 'an unknown number of'} notices since ${since.slice(0, 10)} but sent ${rows.length}; the last good copy stays in use`);
  return { rows, count: total, since, probe: sig };
}

export interface OutbreakState { notices: P.Notice[]; skipped: number; fetchedAt: string; stale: boolean; count: number; since: string; builtAt: string }
let state: OutbreakState | null = null;
let lastError: string | undefined;
const build = (data: ListPayload, fetchedAt: string, stale: boolean): OutbreakState => {
  const { notices, skipped } = P.parseRows(data?.rows, resolveCountry);
  return { notices, skipped, fetchedAt, stale, count: Number(data?.count) || notices.length, since: String(data?.since || ''), builtAt: new Date().toISOString() };
};
/** What the pages read: the job's last build, else one from the copy held (WHO is read by the job alone). */
export async function outbreakState(): Promise<OutbreakState> {
  if (state) return state.stale || Date.now() - Date.parse(state.fetchedAt) <= STALE_MS ? state : (state = { ...state, stale: true });
  const held = await heldCopy<ListPayload>(LIST_KEY);
  if (!held) {
    // The page says "WHO’s outbreak notices unavailable: " before this.
    if (lastError) throw new Error(`the first read of WHO’s list failed (${lastError}); it is tried again within minutes.`);
    throw new StillLoading('WHO’s outbreak notices are still loading: the first read runs half a minute after the terminal starts. Try again in a moment.');
  }
  state = build(held.data, held.fetchedAt, Date.now() - Date.parse(held.fetchedAt) > STALE_MS);
  return state;
}

// ═════════════════════════ What is new ═════════════════════════
registerChangeKind('outbreak', 'Disease outbreak notices', '🦠');
nameProvider('who-don', 'WHO Disease Outbreak News', 'who-don');

const SEEN_KV = 'who-don:seen';
const SIG_KV = 'who-don:sig';
const entityIdsOf = (isos: string[]) => [...new Set(isos.map((i) => byIso3.get(i)).filter((x): x is string => !!x))];
/** A notice as a change: kind outbreak, the countries named as entities (none for a regional or global
 *  notice, which only rules on the kind hear), importance 9 when its disease's emergency is in force,
 *  else 7, and WHO's own date. */
export function noticeChange(n: P.Notice, now: number, status = emergencyStatus(now)): Change {
  const em = emergencyFor(n, status);
  return {
    key: n.key, kind: 'outbreak', entityIds: entityIdsOf(n.countries),
    title: `WHO outbreak notice: ${n.disease || n.title} — ${P.placeText(n)}`.slice(0, 300),
    detail: [
      `WHO Disease Outbreak News of ${P.fmtDay(n.date)}${n.donId ? ` (${n.donId})` : ''}; ${P.familyLabel(n.family)} in the terminal’s grouping.`,
      P.scopeText(n),
      em ? `Importance 9: WHO’s public health emergency of international concern over ${em.short} is in force (WHO, ${P.fmtDay(em.basis.date)}).` : 'Importance 7: an outbreak WHO has verified.',
      'WHO publishes after verifying an event, often days or weeks after the first reports.',
    ].filter(Boolean).join(' '),
    url: n.url, sourceId: 'who-don', quality: 'official', importance: em ? 9 : 7,
    at: iso(Math.min(Date.parse(n.date), now)),
  };
}
export interface AnnounceCtx { now: number; lastSuccessAt?: number; gapMs?: number; behind?: LateWhy; fresh: boolean }
/** New notices into the change feed, once each (kept in kv who-don:seen). The first run only records what
 *  WHO lists (a silent baseline), and never from an older copy. A notice is news when WHO dates it since
 *  the last good run (an hour's margin) or within the last week, whichever reaches further back, at most
 *  a year: so after time off the notices of that time are announced, marked as found late, the newest
 *  dozen one by one and any more in one summary; an old notice WHO re-publishes is not news. */
export function announce(s: OutbreakState, ctx: AnnounceCtx) {
  const seen = kvGet<string[] | null>(SEEN_KV, null);
  const keys = s.notices.map((n) => n.key);
  if (seen === null) {
    if (!ctx.fresh || !s.notices.length) return { recorded: 0, baseline: false, waiting: true, news: 0, summarised: 0 };
    kvSet(SEEN_KV, keys.slice(0, 5000));
    return { recorded: 0, baseline: true, news: 0, summarised: 0 };
  }
  const known = new Set(seen);
  const unseen = s.notices.filter((n) => !known.has(n.key));
  if (!unseen.length) return { recorded: 0, baseline: false, news: 0, summarised: 0 };
  const now = ctx.now;
  const since = Math.max(now - CATCHUP_DAYS * DAY, Math.min(now - NEWS_DAYS * DAY, ctx.lastSuccessAt != null ? ctx.lastSuccessAt - HOUR : now));
  const news = unseen.filter((n) => Date.parse(n.date) >= since);
  const behind = ctx.lastSuccessAt != null && (ctx.gapMs ?? 0) >= LATE_GAP_MS;
  // Late: it went up at WHO before the last interval, so a run would have found it had one run.
  const isLate = (n: P.Notice) => behind && Date.parse(n.published) < now - EVERY_MS;
  const status = emergencyStatus(now);
  let recorded = 0;
  for (const n of news.slice(0, NEWS_CAP)) {
    const c = noticeChange(n, now, status);
    if (recordChange(isLate(n) ? lateChange(c, ctx.lastSuccessAt!, ctx.behind) : c)) recorded++;
  }
  const rest = news.slice(NEWS_CAP);
  if (rest.length) {
    const w = lateWhy(ctx.lastSuccessAt ?? since, ctx.behind).why;
    const shown = rest.slice(0, 8).map((n) => `${n.disease || n.title} — ${P.placeText(n)} (${P.fmtDay(n.date)})`);
    if (recordChange({
      key: `who-don:summary:${iso(ctx.lastSuccessAt ?? since)}`, kind: 'outbreak', entityIds: entityIdsOf(rest.flatMap((n) => n.countries)).slice(0, 40), sourceId: 'who-don', quality: 'official', importance: 6,
      title: `${rest.length} more WHO outbreak notices ${w === 'asleep' ? 'from while the computer was asleep' : w === 'unread' ? 'found late' : 'from while the terminal was not running'} are on the HAZ page`,
      detail: `Dated ${P.fmtDay(rest.at(-1)!.date)} to ${P.fmtDay(rest[0].date)}: ${shown.join('; ')}${rest.length > shown.length ? `; and ${rest.length - shown.length} more` : ''}. The newest ${NEWS_CAP} were recorded one by one; these were not, so the feed and alerts are not flooded.`,
      url: P.DON_PAGE, at: iso(now),
    })) recorded++;
  }
  // Current keys first, then older ones: a notice still listed is never forgotten and announced again.
  const cur = new Set(keys);
  kvSet(SEEN_KV, [...keys, ...seen.filter((k) => !cur.has(k))].slice(0, Math.max(5000, keys.length)));
  return { recorded, baseline: false, news: news.length, summarised: rest.length, late: news.filter(isLate).length };
}

/** One run of the job: WHO's list (its last-edited field first), the changes, and a line for the Data page. */
async function cycle(ctx: Pick<JobContext, 'now' | 'maxAgeSec'> & Partial<JobContext>): Promise<JobResult> {
  let r;
  try { r = await cached<ListPayload>(LIST_KEY, TTL_SEC, fetchList, { maxAgeSec: ctx.maxAgeSec, grace: 0, conditional: true }); lastError = undefined; }
  catch (e: any) { lastError = String(e?.message || e).slice(0, 200); publishRun('outbreaks', false); throw e; }
  const s = build(r.data, r.fetchedAt, r.stale);
  state = s;
  const a = announce(s, { now: ctx.now, lastSuccessAt: ctx.lastSuccessAt, gapMs: ctx.gapMs, behind: ctx.behind, fresh: !r.stale });
  const sig = crypto.createHash('sha1').update(JSON.stringify(s.notices.map((n) => [n.key, n.title, n.date, n.countries]))).digest('hex');
  const lastSig = kvGet<string | null>(SIG_KV, null);
  const changed = (lastSig !== null && sig !== lastSig) || a.recorded > 0;
  if (sig !== lastSig) kvSet(SIG_KV, sig);
  publishRun('outbreaks', changed);
  const now = ctx.now;
  const newest = s.notices[0];
  const recent = s.notices.filter((n) => P.within(n, now, LAYER_DAYS));
  const unresolved = [...new Set(s.notices.flatMap((n) => n.unresolved))];
  return {
    detail: [
      `${s.notices.length} notices dated since ${s.since.slice(0, 10) || 'the start of the list'}${r.stale ? ' (older copy: WHO did not answer)' : ''}`,
      newest ? `newest ${P.fmtDay(newest.date)}: ${newest.disease || newest.title} — ${P.placeText(newest)}` : '',
      `${recent.length} in the last ${LAYER_DAYS} days`,
      a.baseline ? 'first run: what WHO lists is the baseline, nothing announced' : a.recorded ? `${a.recorded} new notice${a.recorded === 1 ? '' : 's'} recorded${a.late ? ` (${a.late} found late)` : ''}${a.summarised ? `, ${a.summarised} more in one summary` : ''}` : '',
      unresolved.length ? `places not matched to a country: ${unresolved.slice(0, 4).join('; ')}` : '',
      s.skipped ? `${s.skipped} row${s.skipped === 1 ? '' : 's'} without an id, title or date left out` : '',
    ].filter(Boolean).join('; '),
    fresh: !r.stale, fetchedAt: r.fetchedAt, newest: newest?.date, recorded: a.recorded, changed,
    counts: { notices: s.notices.length, recent: recent.length },
  };
}

// ═════════════════════════ The emergencies' check ═════════════════════════
const tidyTitle = (s: string) => s.replace(/\s+/g, ' ').trim();
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** At most this many WHO pages are read per run (each is ~100-200 KB of HTML; only a verdict is kept);
 *  more waiting are read by another run a few minutes later. */
const PAGES_PER_RUN = 3;
/** One run: WHO's news titles since the last run (a 3-day overlap), the newer statements and other news
 *  about each emergency read for the Director-General's determination, and a change when an emergency
 *  ends or a new one is declared. The first run only records what it finds. */
async function checkStatements(ctx: Pick<JobContext, 'now'> & Partial<JobContext>): Promise<JobResult> {
  const now = ctx.now; const prev = kvGet<EcState | null>(EC_KV, null); const first = prev === null;
  if (kvGet<number | null>(TRACKED_KV, null) === null) kvSet(TRACKED_KV, now);
  const ec: EcState = prev && Array.isArray(prev.items) ? prev : { items: [] };
  const fromMs = first || !ec.checkedAt ? Math.min(...EMERGENCIES.map((r) => Date.parse(r.confirmed.published)), Date.parse(LIST_CHECKED)) - 3 * DAY : Math.max(Date.parse(ec.checkedAt) - 3 * DAY, now - CATCHUP_DAYS * DAY);
  const since = `${iso(fromMs).slice(0, 10)}T00:00:00Z`;
  const got: EcItem[] = []; let newestNews = ec.newestNews;
  for (let page = 0; page < 8; page++) {
    const j = await fetchJson(P.newsUrl(since, page * P.PAGE_SIZE), JSON_HDR);
    if (!Array.isArray(j?.value)) throw new Error('WHO’s news list answered without a list');
    for (const r of j.value) {
      const date = typeof r?.PublicationDateAndTime === 'string' && Number.isFinite(Date.parse(r.PublicationDateAndTime)) ? iso(Date.parse(r.PublicationDateAndTime)) : undefined;
      if (date && (!newestNews || date > newestNews)) newestNews = date;
      if (!(typeof r?.Id === 'string' && typeof r?.Title === 'string' && date && typeof r?.ItemDefaultUrl === 'string')) continue;
      const title = tidyTitle(r.Title);
      // A committee statement or declaration (any emergency: a new one is told by its title); else other news about a listed emergency.
      if (P.EMERGENCY_TITLE.test(title)) got.push({ id: r.Id, title, date, url: P.newsPage(r.ItemDefaultUrl) });
      else if (EMERGENCIES.some((e) => e.related.test(title))) got.push({ id: r.Id, title, date, url: P.newsPage(r.ItemDefaultUrl), kind: 'related' });
    }
    if (j.value.length < P.PAGE_SIZE) break;
  }
  const byId = new Map(ec.items.map((i) => [i.id, i]));
  const added: EcItem[] = [];
  for (const g of got) { const had = byId.get(g.id); if (had) { had.title = g.title; had.date = g.date; had.url = g.url; had.kind = g.kind; } else { byId.set(g.id, g); added.push(g); } }
  const items = [...byId.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 200);
  // The determination of newer items about each emergency, read once each: statements first, newest first.
  // A failed read is tried again on the retry; after MAX_TRIES it is settled as unreadable.
  const before = new Map(emergencyStatus(now).map((s) => [s.id, `${s.state}|${s.basis.url}`]));
  const toRead = items.filter((x) => !x.verdict && EMERGENCIES.some((r) => aboutEmergency(r, x) && x.date.slice(0, 10) > r.confirmed.published))
    .sort((a, b) => Number(a.kind === 'related') - Number(b.kind === 'related') || b.date.localeCompare(a.date));
  let reads = 0, readErrors = 0;
  for (const i of toRead.slice(0, PAGES_PER_RUN)) {
    reads++;
    try { i.verdict = P.statementVerdict(await fetchText(i.url, {}, 30_000)); i.readAt = iso(now); i.error = undefined; }
    catch (e: any) {
      i.error = String(e?.message || e).slice(0, 160); i.tries = (i.tries ?? 0) + 1;
      if (i.tries >= MAX_TRIES) { i.verdict = 'unclear'; i.readAt = iso(now); } else readErrors++;
    }
  }
  const waiting = toRead.length - reads;
  if (waiting > 0) runJobSoon('who-emergencies', 2 * 60_000);
  // WHO's page of IHR Emergency Committees: the committees still sitting, one per emergency in force.
  // Each row it lists is confirmed now; a row it no longer lists is "to verify". It is asked with the
  // last reading's Last-Modified (If-Modified-Since): WHO answers 304 while the page is unchanged, so
  // most runs download nothing and the reading is confirmed as of now. Only the committees' names and
  // links are kept, never the page. A page that fails, or no longer has its list, keeps the last
  // reading, and the run is tried again soon.
  let committees = ec.committees; const listed = { ...(ec.listed ?? {}) }; let committeesError: string | undefined; let committeesUnchanged = false;
  try {
    const v: Conditional = committees ? { etag: committees.etag, lastModified: committees.lastModified } : {};
    const page = await fetchConditional(P.COMMITTEES_PAGE, v, {}, 30_000);
    if (page === NOT_MODIFIED && !committees) throw new Error('WHO answered “not modified” but no reading is held');
    const ongoing = page === NOT_MODIFIED ? committees!.ongoing : P.ongoingCommittees(page);
    if (!ongoing) throw new Error('the page no longer has its list of ongoing committees');
    committeesUnchanged = page === NOT_MODIFIED;
    const held = committeesUnchanged ? committees : undefined;
    committees = { readAt: iso(now), ongoing, lastModified: v.next?.lastModified ?? held?.lastModified, etag: v.next?.etag ?? held?.etag };
    for (const r of EMERGENCIES) if (ongoing.some((c) => P.sameCommittee(c, r.committee))) listed[r.id] = iso(now);
  } catch (e: any) { committeesError = String(e?.message || e).replace(/;/g, ',').slice(0, 160); }
  const committeesSig = (c?: EcState['committees']) => (c ? c.ongoing.map((x) => x.url).sort().join('|') : '');
  const committeesMoved = !!ec.committees && committeesSig(ec.committees) !== committeesSig(committees);
  kvSet(EC_KV, { checkedAt: iso(now), newestNews, items, committees, listed });
  // Changes: none on the first run (a baseline); then an emergency WHO ended, and a new one WHO declared.
  let recorded = 0;
  if (!first) {
    const since2 = Math.min(now - 7 * DAY, ctx.lastSuccessAt != null ? ctx.lastSuccessAt - HOUR : now);
    const behind = ctx.lastSuccessAt != null && (ctx.gapMs ?? 0) >= LATE_GAP_MS;
    const late = (c: Change, when: string) => (behind && Date.parse(when) < now - EMERGENCY_EVERY_MS ? lateChange(c, ctx.lastSuccessAt!, ctx.behind) : c);
    for (const s of emergencyStatus(now)) {
      if (s.state !== 'ended' || before.get(s.id)?.startsWith('ended|')) continue;
      // The statement's own date and time (the basis keeps only its day, whose midnight would read as hours earlier).
      const when = items.find((i) => i.url === s.basis.url)?.date ?? s.basis.date;
      const c: Change = { key: `who-don:pheic-ended:${s.id}:${s.basis.date}`, kind: 'outbreak', entityIds: [...entityIdsOf(s.countries), ...(whoEntity() ? [whoEntity()!] : [])], sourceId: 'who-ihr-statements', quality: 'official', importance: 8,
        title: `WHO says the public health emergency of international concern over ${s.short} has ended`, detail: `According to WHO’s statement “${s.basis.title}” of ${P.fmtDay(s.basis.date)}. Declared on ${P.fmtDay(s.declared.date)}. Its outbreak notices are no longer marked as part of an emergency.`, url: s.basis.url, at: iso(Math.min(Date.parse(when), now)) };
      if (recordChange(late(c, when))) recorded++;
    }
    for (const d of newDeclarations({ checkedAt: iso(now), items }, now).filter((x) => added.includes(x) && Date.parse(x.date) >= since2)) {
      const c: Change = { key: `who-don:pheic:${d.id}`, kind: 'outbreak', entityIds: [...entityIdsOf(P.declarationCountries(d.title, resolveCountry)), ...(whoEntity() ? [whoEntity()!] : [])], sourceId: 'who-ihr-statements', quality: 'official', importance: 9,
        title: `WHO declared a public health emergency of international concern: ${d.title}`.slice(0, 300), detail: `WHO, ${P.fmtDay(d.date)}. The terminal’s list of emergencies does not have it yet, so its outbreak notices are not marked as part of an emergency until it is added.`, url: d.url, at: iso(Math.min(Date.parse(d.date), now)) };
      if (recordChange(late(c, d.date))) recorded++;
    }
  }
  const st = emergencyStatus(now);
  // The first run's findings are the baseline, not new information; other news is new information only
  // when it changes what the terminal knows (an emergency's state or the determination it rests on).
  const changed = !first && (added.some((i) => i.kind !== 'related') || recorded > 0 || committeesMoved || st.some((s) => before.get(s.id) !== `${s.state}|${s.basis.url}`));
  if (changed) publishRun('outbreaks', true);
  const unknown = unknownCommittees({ items, committees });
  return {
    detail: [
      st.map((s) => `${s.short}: ${s.state}${s.state === 'in force' ? ` (WHO, ${P.fmtDay(s.basis.date)}${s.basis.by === 'statement' ? ', read by the terminal' : ''})` : ''}`).join('; '),
      `${plural(got.filter((i) => i.kind !== 'related').length, 'committee statement or declaration', 'committee statements or declarations')} and ${plural(got.filter((i) => i.kind === 'related').length, 'other news item', 'other news items')} about the emergencies in WHO’s news since ${since.slice(0, 10)}`,
      reads ? `${plural(reads, 'WHO page', 'WHO pages')} read for the determination${readErrors ? `, ${readErrors} could not be (tried again soon)` : ''}${waiting > 0 ? `; ${waiting} more to read in a few minutes` : ''}` : '',
      committeesError ? `WHO’s page of IHR Emergency Committees could not be read (${committeesError}), tried again soon`
        : committees ? `WHO’s page of IHR Emergency Committees lists ${plural(committees.ongoing.length, 'ongoing committee', 'ongoing committees')}${committeesUnchanged ? ' (unchanged: WHO answered “not modified”, nothing downloaded)' : ''}${unknown.length ? `, ${unknown.length} not on the terminal’s list (${unknown.map((c) => c.name).join(', ')})` : ''}` : '',
      first ? 'first run: nothing announced' : recorded ? `${recorded} change${recorded === 1 ? '' : 's'} recorded` : '',
    ].filter(Boolean).join('; '),
    // WHO's news list is read afresh on every run (no copy is kept but the titles of interest); a
    // statement page or the page of committees that failed makes the run be tried again soon, and the
    // run then rests on the committees' last reading, whose time is the run's retrieval time.
    fresh: readErrors === 0 && !committeesError, fetchedAt: committeesError && committees?.readAt ? committees.readAt : iso(now), newest: newestNews, recorded, changed,
  };
}

// ═════════════════════════ Views ═════════════════════════
const countryView = (iso3: string) => { const id = byIso3.get(iso3); const st = id ? stub(id) : undefined; return st ? { iso3, id: st.id, name: st.name, flag: st.flag } : { iso3 }; };
export function noticeView(n: P.Notice, status: EmergencyStatus[]) {
  const em = emergencyFor(n, status);
  return {
    key: n.key, id: n.id, donId: n.donId ?? null, title: n.title, disease: n.disease || n.title, family: n.family, familyLabel: P.familyLabel(n.family),
    date: n.date, published: n.published, url: n.url, scope: n.scope, scopeText: P.scopeText(n), places: n.places, regions: n.regions, unresolved: n.unresolved,
    countries: n.countries.map(countryView), placeText: P.placeText(n), emergency: em ? { id: em.id, short: em.short } : null, sourceId: 'who-don',
  };
}
const emergencyView = (s: EmergencyStatus) => ({ ...s, unread: s.unread.map((i) => ({ title: i.title, date: i.date, url: i.url, kind: i.kind ?? 'statement', verdict: i.verdict ?? null, error: i.error ?? null })) });
const familiesView = () => P.FAMILIES.map(({ key, label, hint }) => ({ key, label, hint }));
function jobInfo(id: string) {
  const j = jobStatus(id);
  return j ? { state: j.state, everyMs: j.everyMs, lastFreshAt: j.lastFreshAt ?? null, lastRunAt: j.lastRunAt ?? null, nextAt: j.nextAt ?? null, lastError: j.lastOutcome === 'failed' ? j.lastError ?? null : null } : null;
}

// ═════════════════════════ The map ═════════════════════════
export async function outbreakLayer() {
  const s = await outbreakState();
  const now = clock();
  const { values, detail, recent, unplaced } = P.layerValues(s.notices, now, LAYER_DAYS);
  const present = new Set(Object.values(values));
  // The list is complete (WHO's count matched), so a country no notice named is known to have none.
  const all: Record<string, string> = { ...values };
  for (const i of byIso3.keys()) if (!all[i]) all[i] = 'none';
  const from = P.fmtDay(iso(now - LAYER_DAYS * DAY)), to = P.fmtDay(iso(now));
  return {
    kind: 'categorical', label: `Countries named in WHO outbreak notices, past ${LAYER_DAYS} days`,
    categories: [...P.FAMILIES.filter((f) => present.has(f.key)).map((f) => ({ key: f.key, label: f.label })), ...(present.has('several') ? [{ key: 'several', label: 'Notices of several kinds of disease' }] : []), { key: 'none', label: 'Named in no notice' }],
    values: all, detail, sourceIds: ['who-don'], fetchedAt: s.fetchedAt, stale: s.stale,
    note: `${recent.length} WHO Disease Outbreak News notice${recent.length === 1 ? '' : 's'} dated ${from} to ${to} name ${Object.keys(values).length} countr${Object.keys(values).length === 1 ? 'y' : 'ies'}${unplaced.length ? `; ${unplaced.length} more ${unplaced.length === 1 ? 'is' : 'are'} about a region or the whole world and name${unplaced.length === 1 ? 's' : ''} no country (listed on the HAZ page)` : ''}. Colours are the terminal’s own grouping of diseases. ${NOTE}`,
  };
}
registerLayer('outbreaks', outbreakLayer);

// ═════════════════════════ Routes ═════════════════════════
const FAMILY_KEYS = new Set<string>(P.FAMILIES.map((f) => f.key));
function answerError(res: express.Response, e: any) {
  if (e instanceof StillLoading) { res.setHeader('Retry-After', '20'); return res.status(503).json({ error: e.message }); }
  res.status(502).json({ error: String(e?.message || e).slice(0, 240) });
}
/** /api/outbreaks (?family=) and /api/outbreaks/country/:iso3, registered with the hazard routes. */
export function registerOutbreakRoutes(api: express.Router) {
  api.get('/outbreaks', async (req, res) => {
    const fam = String(req.query.family ?? '').toLowerCase().trim();
    if (fam && !FAMILY_KEYS.has(fam)) return res.status(400).json({ error: `Unknown disease family “${fam.slice(0, 40)}” (use ${[...FAMILY_KEYS].join(', ')})` });
    try {
      const s = await outbreakState(); const now = clock(); const status = emergencyStatus(now);
      const all = s.notices.filter((n) => P.within(n, now, PAGE_DAYS));
      const byFamily: Record<string, number> = {};
      for (const n of all) byFamily[n.family] = (byFamily[n.family] || 0) + 1;
      res.json({
        notices: all.filter((n) => !fam || n.family === fam).map((n) => noticeView(n, status)), total: all.length, byFamily,
        families: familiesView(), filters: { family: fam || null }, days: PAGE_DAYS, layerDays: LAYER_DAYS,
        emergencies: status.map(emergencyView), declarations: newDeclarations().map(({ title, date, url }) => ({ title, date, url })),
        committees: { page: P.COMMITTEES_PAGE, readAt: ecState().committees?.readAt ?? null, unknown: unknownCommittees() },
        fetchedAt: s.fetchedAt, stale: s.stale, note: NOTE, credit: CREDIT, sourceIds: ['who-don', 'who-ihr-statements'],
        job: jobInfo('who-don'), emergencyJob: jobInfo('who-emergencies'),
      });
    } catch (e) { answerError(res, e); }
  });
  api.get('/outbreaks/country/:iso3', async (req, res) => {
    const code = String(req.params.iso3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return res.status(400).json({ error: 'Use a three-letter country code' });
    try {
      const s = await outbreakState();
      if (!byIso3.has(code) && !s.notices.some((n) => n.countries.includes(code))) return res.status(404).json({ error: `No country or territory has the code ${code}` });
      const now = clock(); const status = emergencyStatus(now);
      const list = P.forCountry(s.notices, code, now, COUNTRY_DAYS);
      res.json({
        iso3: code, country: countryView(code), days: COUNTRY_DAYS, from: iso(now - COUNTRY_DAYS * DAY), to: iso(now),
        notices: list.map((n) => noticeView(n, status)), emergencies: status.filter((e) => list.some((n) => emergencyFor(n, status)?.id === e.id)).map(emergencyView),
        fetchedAt: s.fetchedAt, stale: s.stale, note: NOTE, credit: CREDIT, sourceIds: ['who-don'], job: jobInfo('who-don'),
      });
    } catch (e) { answerError(res, e); }
  });
}

// ═════════════════════════ The jobs ═════════════════════════
let started = false;
/** Register both jobs (from startHazards, so server/index.ts and check:sources start them with HAZ). */
export function startOutbreaks() {
  if (started) return; started = true;
  registerJob({
    id: 'who-don', label: 'Disease outbreak notices (WHO)', group: 'world', everyMs: EVERY_MS, firstDelayMs: 30_000, sourceIds: ['who-don'],
    rhythm: 'WHO publishes a notice every week or so on working days; its last-edited field is checked every 3 hours and the list downloaded only when it changed',
    expectNewestDays: 45, run: (ctx) => cycle(ctx),
  });
  registerJob({
    id: 'who-emergencies', label: 'Emergencies of international concern (WHO statements)', group: 'world', everyMs: EMERGENCY_EVERY_MS, firstDelayMs: 50_000, sourceIds: ['who-ihr-statements'],
    rhythm: 'WHO’s Emergency Committees meet about every three months; WHO’s news list, read for their statements, changes daily but pauses for up to two weeks over the year end',
    // WHO's news list goes quiet every year end: 11.1 days in 2021, 12.7 in 2023, 12.9 in 2025 (its longest
    // gaps since 2019). 21 days leaves room for a longer holiday, so no false "frozen" reaches every reader.
    expectNewestDays: 21, run: (ctx) => checkStatements(ctx),
  });
}

export const _test = {
  setNow: (ms: number | null) => { fixedNow = ms; },
  reset: () => { state = null; lastError = undefined; },
  state: () => state,
  cycle, checkStatements, fetchList,
  setStarted: (on: boolean) => { if (on) startOutbreaks(); else { started = false; removeJob('who-don'); removeJob('who-emergencies'); } },
  keys: { seen: SEEN_KV, sig: SIG_KV, statements: EC_KV, tracked: TRACKED_KV },
};
