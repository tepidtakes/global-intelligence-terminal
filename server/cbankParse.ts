// Central-bank monitor (function CBANK): the rules, as pure functions over data already loaded (no
// network, no stored state; the time is always passed in).
//   • bankState: a bank's latest rate, its moves, and the cycle (hiking, holding or cutting) from the
//     BIS daily series (parsed in server/markets.ts);
//   • realRate: the policy rate minus the latest year-on-year inflation (IMF, else BIS), with both
//     dates, and the BIS cross-check;
//   • nextMeeting: the bank's next decision in the terminal's calendar;
//   • kalshiDecisions / nextDecision / marketView: Kalshi's decision markets, in the market's own
//     words, shown only above the product's floor for thin markets and only when the meeting they
//     settle on is the bank's next meeting;
//   • cycleLayer / realRateLayer: the two map layers;
//   • newMoves / revisedMoves / lateChange / nextRoundMs: what the background job counts as new or
//     corrected, how it marks what it found late, and when it tries again.
import { periodEnd, RATE_GAP_DAYS, type DailyRates, type RateObs, type RateGap, type InflationSeries, type InflationPoint } from './markets.js';

export type Cycle = 'hiking' | 'holding' | 'cutting' | 'nodata';
export const CYCLE_MONTHS = 6;
/** A rate last reported longer ago than this is not current (the same rule as the policy-rate layer). */
export const STALE_DAYS = 120;
/** Inflation older than this many months before the current month is not used for a real rate. */
export const INFLATION_MAX_MONTHS = 6;
/** IMF and BIS figures for the same period that differ by more than this (percentage points) are flagged. */
export const CROSS_CHECK_PT = 0.5;
/** Fewer contracts traded than this is a thin market (the floor the election odds use). */
export const THIN_CONTRACTS = 25_000;
/** A market settles on the bank's next meeting when its settlement time is this close to the meeting's. */
export const MEETING_MATCH_HOURS = 36;
/** A next meeting this long after the one before it (or after today) may have a meeting missing before it. */
export const MEETING_GAP_DAYS = 70;

export const CYCLE_WORD: Record<Cycle, string> = { hiking: 'Hiking', holding: 'Holding', cutting: 'Cutting', nodata: 'No current reading' };
export const CYCLE_MARK: Record<Cycle, string> = { hiking: '▲', holding: '=', cutting: '▼', nodata: '–' };
export const CYCLE_RULE = `Hiking, holding or cutting is the net change in the policy rate over the ${CYCLE_MONTHS} months to the bank’s latest reading: higher than ${CYCLE_MONTHS} months earlier is hiking, lower is cutting, the same is holding (moves that cancel out count as holding). A bank the BIS has no reading for in the last ${STALE_DAYS} days has no current cycle.`;

// ───────────────────────── Dates ─────────────────────────
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** '2026-11-24' → '24 Nov 2026'; '2026-10' → 'Oct 2026'; '2026-Q3' → 'Q3 2026'. */
export function dateWords(d?: string) {
  if (!d) return '';
  const q = /^(\d{4})-Q([1-4])$/.exec(d); if (q) return `Q${q[2]} ${q[1]}`;
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(d); if (!m) return d;
  return `${m[3] ? `${Number(m[3])} ` : ''}${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
/** A day `n` months from `date` (YYYY-MM-DD), the month's last day when it is shorter. */
export function addMonths(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d || 1, last))).toISOString().slice(0, 10);
}
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86400_000);
/** Whole months from day `a` to day `b`. */
export function monthsBetween(a: string, b: string) {
  const [ay, am, ad] = a.split('-').map(Number), [by, bm, bd] = b.split('-').map(Number);
  return Math.max(0, (by - ay) * 12 + (bm - am) - (bd < ad ? 1 : 0));
}
/** A rate as the screens print it: two decimals, three when the BIS gives three (3.875). */
export const fmtRate = (v: number) => { const s = v.toFixed(3); return s.endsWith('0') ? v.toFixed(2) : s; };
const bpOf = (from: number, to: number) => Math.round((to - from) * 100);
const signed = (n: number, unit = ' bp') => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)}${unit}`;

// ───────────────────────── Moves and the cycle ─────────────────────────
/** The rate in force on a day: the last change on or before it, else the first value if the series had begun. */
export function rateOn(s: DailyRates, day: string): RateObs | undefined {
  if (day < s.first.t) return undefined;
  let cur: RateObs = s.first;
  for (const st of s.steps) { if (st.t > day) break; cur = st; }
  return { t: cur.t, v: cur.v };
}
export interface Move {
  /** The day the new rate took effect, as the BIS dates it. */ date: string;
  bp: number; from: number; to: number;
  /** Set when the BIS has no values for the days before: the change happened after this day, on or before `date`. */ after?: string;
}
export interface BankState {
  asOf: string; value: number; stale: boolean;
  cycle: Cycle;
  /** The cycle in words, with its numbers and dates. */ why: string;
  /** The six months the cycle is judged on, when there are six months to judge. */ window?: { from: string; to: string; startRate: number; netBp: number; moves: number };
  lastMove?: Move & { monthsAgo: number; daysAgo: number };
  /** Newest first. */ moves: Move[];
  /** Stretches without values inside the six months. */ gaps: RateGap[];
  /** The first day of the series the terminal holds (a bank with no move has not moved since). */ since: string;
}
export function bankState(s: DailyRates, now: number): BankState {
  const today = isoDay(now);
  const { t: asOf, v: value } = s.last;
  const stale = daysBetween(asOf, today) > STALE_DAYS;
  const moves: Move[] = s.steps.map((st) => ({ date: st.t, bp: bpOf(st.from, st.v), from: st.from, to: st.v, ...(daysBetween(st.prevT, st.t) > RATE_GAP_DAYS ? { after: st.prevT } : {}) })).reverse();
  const lastMove = moves[0] && { ...moves[0], monthsAgo: monthsBetween(moves[0].date, today), daysAgo: daysBetween(moves[0].date, today) };
  const base = { asOf, value, stale, moves, since: s.first.t, ...(lastMove ? { lastMove } : {}) };
  if (stale) return { ...base, cycle: 'nodata', why: `No reading from the BIS since ${dateWords(asOf)}: no current cycle.`, gaps: [] };
  const from = addMonths(asOf, -CYCLE_MONTHS);
  const start = rateOn(s, from);
  if (!start) return { ...base, cycle: 'nodata', why: `The series the terminal holds starts on ${dateWords(s.first.t)}: less than ${CYCLE_MONTHS} months to compare.`, gaps: [] };
  const netBp = bpOf(start.v, value);
  const inWindow = moves.filter((m) => m.date > from);
  const gaps = s.gaps.filter((g) => g.to > from && g.from < asOf);
  const cycle: Cycle = netBp > 0 ? 'hiking' : netBp < 0 ? 'cutting' : 'holding';
  const gapTxt = gaps.length ? ` The BIS has no values from ${gaps.map((g) => `${dateWords(g.from)} to ${dateWords(g.to)}`).join(' and ')}.` : '';
  const why = cycle === 'holding'
    ? `${fmtRate(value)}% on ${dateWords(asOf)}, the same as on ${dateWords(from)}${inWindow.length ? `; it moved ${inWindow.length} time${inWindow.length === 1 ? '' : 's'} in between and ended where it started` : ''}.${gapTxt}`
    : `${fmtRate(value)}% on ${dateWords(asOf)}, ${signed(netBp)} from ${fmtRate(start.v)}% on ${dateWords(from)} (${inWindow.length} move${inWindow.length === 1 ? '' : 's'}).${gapTxt}`;
  return { ...base, cycle, why, window: { from, to: asOf, startRate: start.v, netBp, moves: inWindow.length }, gaps };
}

// ───────────────────────── Real policy rate ─────────────────────────
export interface Inflation {
  /** Year on year, percent, rounded to one decimal as statistical offices publish it. */ value: number;
  period: string; frequency: 'monthly' | 'quarterly'; index: 'CPI' | 'HICP'; sourceId: 'imf-cpi' | 'bis-cpi';
  /** Why the BIS figure stands in for the IMF's. */ fallback?: string;
}
export type CrossCheck = { bis: number; imf: number; period: string; diff: number; differs: boolean } | { missing: string };
export type RealRate =
  | { ok: true; value: number; policy: { value: number; date: string }; inflation: Inflation; check?: CrossCheck }
  | { ok: false; why: string; /** The reason in a few words, for a table cell. */ short: string };
const round1 = (v: number) => Math.round(v * 10) / 10;
/** The policy rate minus the latest year-on-year inflation: the terminal's own calculation, backward
 *  looking (last month's or quarter's inflation, not what is expected). The IMF figure is used when it
 *  is at most six months old, else the BIS's; the BIS figure for the same period is the cross-check. */
export function realRate(policy: { value: number; date: string; stale?: boolean }, imf: InflationSeries | undefined, bis: InflationPoint[] | undefined, now: number): RealRate {
  if (policy.stale) return { ok: false, why: `No current policy rate: the BIS last reported one on ${dateWords(policy.date)}.`, short: 'no current policy rate' };
  const oldest = addMonths(`${isoDay(now).slice(0, 7)}-01`, -INFLATION_MAX_MONTHS).slice(0, 7);
  const imfOk = !!imf && periodEnd(imf.latest.period) >= oldest;
  const bisLast = bis?.at(-1);
  let inflation: Inflation; let check: CrossCheck | undefined;
  if (imfOk) {
    inflation = { value: round1(imf!.latest.value), period: imf!.latest.period, frequency: imf!.frequency, index: imf!.index, sourceId: 'imf-cpi' };
    if (bis?.length) {
      const month = periodEnd(imf!.latest.period); const b = bis.find((p) => p.period === month);
      if (b) { const diff = Math.round((imf!.latest.value - b.value) * 100) / 100; check = { bis: round1(b.value), imf: round1(imf!.latest.value), period: month, diff, differs: Math.abs(diff) > CROSS_CHECK_PT }; }
      else check = { missing: `The BIS has no figure for ${dateWords(month)} to compare with.` };
    }
  } else if (bisLast && bisLast.period >= oldest) {
    inflation = { value: round1(bisLast.value), period: bisLast.period, frequency: 'monthly', index: 'CPI', sourceId: 'bis-cpi',
      fallback: imf ? `The IMF’s latest figure is for ${dateWords(imf.latest.period)}, more than ${INFLATION_MAX_MONTHS} months old, so the BIS’s is used.` : 'The IMF’s CPI dataset has no recent figure for this economy, so the BIS’s is used.' };
  } else {
    const latest = [imf && `the IMF’s is for ${dateWords(imf.latest.period)}`, bisLast && `the BIS’s for ${dateWords(bisLast.period)}`].filter(Boolean).join(', ');
    return latest ? { ok: false, why: `No inflation figure from the last ${INFLATION_MAX_MONTHS} months: ${latest}.`, short: `no inflation figure in ${INFLATION_MAX_MONTHS} months` }
      : { ok: false, why: 'Neither the IMF nor the BIS publishes year-on-year inflation for this economy.', short: 'no inflation figure published' };
  }
  // Exact against the figures as shown: the rate as the BIS gives it, inflation to one decimal.
  const value = Math.round((policy.value - inflation.value) * 1000) / 1000;
  return { ok: true, value, policy: { value: policy.value, date: policy.date }, inflation, ...(check ? { check } : {}) };
}

// ───────────────────────── Next meeting ─────────────────────────
export interface MeetingEvent { id: string; title: string; start: string; basis: string; basisNote?: string; url?: string; sourceId: string; timeLabel?: string; note?: string; }
/** The bank's next decision among the calendar's events (ids starting with one of `prefixes`), the one
 *  before it, and a warning when the next is so far after the one before (or after today) that the
 *  calendar's list may be missing a meeting in between. */
export function nextMeeting(events: MeetingEvent[], prefixes: string[], now: number) {
  const mine = events.filter((e) => prefixes.some((p) => e.id.startsWith(p))).sort((a, b) => a.start.localeCompare(b.start));
  const next = mine.find((e) => Date.parse(e.start) > now);
  const previous = [...mine].reverse().find((e) => Date.parse(e.start) <= now);
  if (!next) return { previous };
  const fromMs = previous ? Date.parse(previous.start) : now;
  const days = Math.round((Date.parse(next.start) - fromMs) / 86400_000);
  const gapWarning = days > MEETING_GAP_DAYS
    ? `${previous ? `${days} days after the meeting before it` : `${days} days away`}: the calendar lists only dates it could check, so the bank may meet before this — check its page.`
    : undefined;
  return { next: { ...next, ...(gapWarning ? { gapWarning } : {}) }, previous };
}

// ───────────────────────── Traders' bets (Kalshi) ─────────────────────────
export interface DecisionOutcome { name: string; probability?: number; bid?: number; ask?: number; last?: number; volume?: number; }
export interface DecisionMarket {
  series: string; event: string;
  /** The market's own words: its title and how it names the meeting ("Dec 17, 2026 meeting"). */ title: string; meeting?: string;
  /** When it settles: the event's strike date, else its markets' expected expiration (or close). */ settles?: string;
  outcomes: DecisionOutcome[];
  /** Contracts traded across the event's outcomes (each pays $1). */ volume: number;
  url: string;
}
const num = (v: any) => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
/** Mid-price when the spread is tight, else the last trade (the rule the election odds use). */
const priceOf = (bid?: number, ask?: number, last?: number) => (bid != null && ask != null && bid > 0 && ask > 0 && ask - bid <= 0.1 ? (bid + ask) / 2 : last);
/** Kalshi /events answer (with nested markets) → one market per open event, outcomes in Kalshi's own
 *  order and words. Prices are dollars per $1 payout (yes_bid_dollars…), volume in contracts (volume_fp). */
export function kalshiDecisions(json: any): DecisionMarket[] {
  const out: DecisionMarket[] = [];
  for (const ev of Array.isArray(json?.events) ? json.events : []) {
    if (!ev?.event_ticker || !Array.isArray(ev.markets)) continue;
    const outcomes: DecisionOutcome[] = []; let volume = 0; let settles: string | undefined = ev.strike_date || undefined;
    let latestEnd: string | undefined;
    for (const m of ev.markets) {
      if (m?.status && !/^(active|open|initialized)$/i.test(m.status)) continue;
      const name = String(m.yes_sub_title || m.subtitle || m.custom_strike?.Action || '').trim(); if (!name) continue;
      const bid = num(m.yes_bid_dollars), ask = num(m.yes_ask_dollars), last = num(m.last_price_dollars);
      const traded = num(m.volume_fp) ?? num(m.volume);
      const p = priceOf(bid, ask, last);
      outcomes.push({ name, ...(p != null ? { probability: p } : {}), ...(bid != null ? { bid } : {}), ...(ask != null ? { ask } : {}), ...(last != null ? { last } : {}), ...(traded != null ? { volume: traded } : {}) });
      volume += traded || 0;
      const end = m.expected_expiration_time || m.close_time;
      if (end && (!latestEnd || end > latestEnd)) latestEnd = end;
    }
    if (!outcomes.length) continue;
    settles ||= latestEnd;
    out.push({ series: String(ev.series_ticker || ''), event: String(ev.event_ticker), title: String(ev.title || '').trim(), ...(ev.sub_title ? { meeting: String(ev.sub_title).trim() } : {}),
      ...(settles ? { settles } : {}), outcomes, volume: Math.round(volume), url: `https://kalshi.com/markets/${String(ev.series_ticker || ev.event_ticker).toLowerCase()}` });
  }
  return out.sort((a, b) => (a.settles || '9').localeCompare(b.settles || '9'));
}
/** The market on the bank's next decision: the first that settles after `now`. */
export const nextDecision = (markets: DecisionMarket[], now: number) => markets.find((m) => m.settles && Date.parse(m.settles) > now);
export type MarketView =
  | { shown: true; market: DecisionMarket; meetingMatch: { hours: number; meeting: string } | null }
  | { shown: false; reason: 'thin' | 'meeting' | 'none'; why: string; market?: Pick<DecisionMarket, 'event' | 'title' | 'meeting' | 'settles' | 'volume' | 'url'> };
const brief = (m: DecisionMarket) => ({ event: m.event, title: m.title, meeting: m.meeting, settles: m.settles, volume: m.volume, url: m.url });
/** Whether to show a bank's market: only with at least THIN_CONTRACTS traded, and only when it
 *  settles on the bank's next meeting in the calendar (within MEETING_MATCH_HOURS of its time). */
export function marketView(market: DecisionMarket | undefined, meeting: { start: string } | undefined): MarketView {
  if (!market) return { shown: false, reason: 'none', why: 'Kalshi lists no open market on this bank’s next decision.' };
  if (market.volume < THIN_CONTRACTS) return { shown: false, reason: 'thin', why: `${market.volume.toLocaleString('en-US')} contracts traded: under the ${THIN_CONTRACTS.toLocaleString('en-US')}-contract floor for a market deep enough to show.`, market: brief(market) };
  if (!meeting) return { shown: true, market, meetingMatch: null };
  const hours = market.settles ? Math.abs(Date.parse(market.settles) - Date.parse(meeting.start)) / 3600_000 : Infinity;
  if (!(hours <= MEETING_MATCH_HOURS)) return { shown: false, reason: 'meeting', why: `It settles ${market.settles ? `on ${dateWords(market.settles.slice(0, 10))}` : 'on a date it does not give'}, not on the bank’s next meeting in the calendar (${dateWords(meeting.start.slice(0, 10))}).`, market: brief(market) };
  return { shown: true, market, meetingMatch: { hours: Math.round(hours * 10) / 10, meeting: meeting.start } };
}

// ───────────────────────── Map layers ─────────────────────────
export const CYCLE_CATEGORIES = [
  { key: 'hiking', label: `${CYCLE_MARK.hiking} Hiking: higher than ${CYCLE_MONTHS} months before` },
  { key: 'holding', label: `${CYCLE_MARK.holding} Holding: the same as ${CYCLE_MONTHS} months before` },
  { key: 'cutting', label: `${CYCLE_MARK.cutting} Cutting: lower than ${CYCLE_MONTHS} months before` },
  { key: 'nodata', label: `${CYCLE_MARK.nodata} No current reading from the BIS` },
];
export interface LayerBank { area: string; bank: string; iso3s: string[]; state?: BankState; rate: { value: number; date: string; stale: boolean }; }
/** Countries coloured by their central bank's cycle (euro members by the ECB's), with the words in each tooltip. */
export function cycleLayer(banks: LayerBank[]) {
  const values: Record<string, Cycle> = {}; const detail: Record<string, string> = {};
  for (const b of banks) {
    const cycle: Cycle = b.state?.cycle || 'nodata';
    const last = b.state?.lastMove ? ` Last move: ${signed(b.state.lastMove.bp)} on ${dateWords(b.state.lastMove.date)}.` : '';
    const text = `${b.bank}: ${CYCLE_MARK[cycle]} ${CYCLE_WORD[cycle].toLowerCase()}. ${b.state?.why || `Policy rate ${fmtRate(b.rate.value)}% on ${dateWords(b.rate.date)}; its history could not be loaded.`}${last}`;
    for (const iso of b.iso3s) { values[iso] = cycle; detail[iso] = b.iso3s.length > 1 ? `${text} (euro area)` : text; }
  }
  const n = (c: Cycle) => banks.filter((b) => (b.state?.cycle || 'nodata') === c).length;
  return {
    kind: 'categorical' as const, label: `Rate cycle: the net change over ${CYCLE_MONTHS} months to each bank’s latest reading`, categories: CYCLE_CATEGORIES, values, detail,
    note: `${CYCLE_RULE} Euro-area members share the ECB’s cycle. ${banks.length} central banks: ${n('hiking')} hiking, ${n('holding')} holding, ${n('cutting')} cutting, ${n('nodata')} with no current reading. Countries without a BIS series are left blank.`,
  };
}
export interface LayerReal { iso3: string; bank: string; real: RealRate; member?: boolean; }
/** Countries by real policy rate: numeric, centred on zero. Euro members: the ECB's rate minus the member's own inflation. */
export function realRateLayer(rows: LayerReal[]) {
  const values: Record<string, { value: number; period: string }> = {}; const detail: Record<string, string> = {};
  let none = 0;
  for (const r of rows) {
    if (!r.real.ok) { detail[r.iso3] = `${r.bank}: no real rate. ${r.real.why}`; none++; continue; }
    const { policy, inflation } = r.real;
    // The month the inflation period ends, so monthly and quarterly figures sort together in the legend.
    values[r.iso3] = { value: r.real.value, period: periodEnd(inflation.period) };
    detail[r.iso3] = `${signed(r.real.value, ' pt')}: ${r.bank} rate ${fmtRate(policy.value)}% (${dateWords(policy.date)}) minus inflation ${inflation.value.toFixed(1)}% (${dateWords(inflation.period)}, ${inflation.sourceId === 'imf-cpi' ? 'IMF' : 'BIS'}${r.member ? ', this member’s own' : ''})${r.real.check && 'differs' in r.real.check && r.real.check.differs ? `; the BIS gives ${r.real.check.bis.toFixed(1)}% for the same month` : ''}. The terminal’s calculation.`;
  }
  return {
    kind: 'numeric' as const, label: 'Real policy rate: policy rate minus inflation (terminal’s calculation)', unit: '%', scale: 'diverging' as const, values, detail,
    note: `The terminal’s calculation: each central bank’s latest policy rate (BIS) minus the latest year-on-year consumer price inflation (IMF CPI dataset; the BIS’s where the IMF has nothing from the last ${INFLATION_MAX_MONTHS} months). Backward-looking: it uses past inflation, not what is expected. Euro-area members: the ECB’s rate minus each member’s own inflation. Above zero, the policy rate is above inflation.${none ? ` ${none} countr${none === 1 ? 'y has' : 'ies have'} a policy rate but no current inflation figure and ${none === 1 ? 'is' : 'are'} left blank.` : ''}`,
  };
}

// ───────────────────────── Keeping itself current ─────────────────────────
export interface FoundMove extends Move { area: string; }
const moveOf = (area: string, st: { t: string; v: number; from: number; prevT: string }): FoundMove =>
  ({ area, date: st.t, bp: bpOf(st.from, st.v), from: st.from, to: st.v, ...(daysBetween(st.prevT, st.t) > RATE_GAP_DAYS ? { after: st.prevT } : {}) });
/** The moves in `series` that the copy held at the last success did not have: each area's changes
 *  dated after the newest day that copy held for it (`seen`, area → day). The BIS publishes days after
 *  the decisions, so a move can take effect before the last success and still be new. An area the
 *  earlier copy did not have is new to the terminal, and its past moves are not news. Newest first. */
export function newMoves(series: Record<string, DailyRates>, seen: Record<string, string>): FoundMove[] {
  const out: FoundMove[] = [];
  for (const [area, s] of Object.entries(series)) {
    const since = seen[area]; if (!since) continue;
    for (const st of s.steps) if (st.t > since) out.push(moveOf(area, st));
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.area.localeCompare(b.area));
}
/** What the job keeps of the copy read at its last success, per area (BIS codes, XM for the euro area):
 *  the newest day, the first day, and each change as "day:rate". */
export interface HeldRates { days: Record<string, string>; first?: Record<string, string>; steps?: Record<string, string[]> }
export const stepKeys = (s: DailyRates) => s.steps.map((st) => `${st.t}:${st.v}`);
export interface Revision { area: string; /** Now listed on days the earlier copy already covered. */ added: FoundMove[]; /** Listed before, no longer (or with another day or rate). */ removed: { date: string; to: number }[]; /** The latest day concerned. */ newest: string; /** The area's changes as now listed, from `from`. */ now: string[]; from: string }
/** Corrections of what the BIS had already published: on the days both copies cover (after the later
 *  of their first days, up to the newest day the earlier copy held), a change now listed that the
 *  earlier copy did not have (a stretch without values filled in later), or one it had that is gone or
 *  now has another day or rate. Changes after the earlier copy's newest day are newMoves'. Areas the
 *  earlier copy did not keep, or the new one lacks, are skipped. */
export function revisedMoves(series: Record<string, DailyRates>, held: HeldRates): Revision[] {
  const out: Revision[] = [];
  for (const [area, s] of Object.entries(series)) {
    const before = held.steps?.[area], upto = held.days[area]; if (!before || !upto) continue;
    const from = [held.first?.[area] || '', s.first.t].sort()[1];
    const was = new Set(before.filter((k) => k.slice(0, 10) > from && k.slice(0, 10) <= upto));
    const nowSteps = s.steps.filter((st) => st.t > from && st.t <= upto);
    const now = new Set(nowSteps.map((st) => `${st.t}:${st.v}`));
    const added = nowSteps.filter((st) => !was.has(`${st.t}:${st.v}`)).map((st) => moveOf(area, st));
    const removed = [...was].filter((k) => !now.has(k)).map((k) => ({ date: k.slice(0, 10), to: Number(k.slice(11)) }));
    if (!added.length && !removed.length) continue;
    const newest = [...added.map((m) => m.date), ...removed.map((m) => m.date)].sort().at(-1)!;
    out.push({ area, added, removed, newest, now: [...now].sort(), from });
  }
  return out.sort((a, b) => b.newest.localeCompare(a.newest) || a.area.localeCompare(b.area));
}
/** At most `moves` moves become changes of their own in one run; any older ones found with them (after
 *  a long time without a reading) are listed in one change, so a return from weeks away never floods.
 *  At most `revisions` banks' corrections likewise. The checks lower them. */
export const CAPS = { moves: 20, revisions: 5 };
/** Moves found more than this long after the last successful check are marked as found late. */
export const LATE_AFTER_MS = 24 * 3600_000;
/** A change found late (the terminal was not running, or could not read its source): the detail says
 *  since when, and it matters one point less. The rule of lateChange in server/changes.ts when the
 *  platform package lands. */
export function lateChange<T extends { detail?: string; importance: number }>(c: T, since: string | number, what = 'its source'): T {
  const day = dateWords(isoDay(typeof since === 'number' ? since : Date.parse(since)));
  return { ...c, detail: `${c.detail ? `${c.detail} ` : ''}Found late: the terminal had not read ${what} since ${day}.`, importance: Math.max(1, c.importance - 1) };
}
/** The wait before the next round: the regular interval after a fresh run; after `failures` failed or
 *  stale runs in a row, 5, 15 and 45 minutes, then a quarter of the interval (at most 6 hours), never
 *  longer than the interval. The scheduler's ladder, which replaces this when server/schedule.ts lands. */
export function nextRoundMs(fresh: boolean, failures: number, everyMs: number, askedMs?: number) {
  if (fresh) return Math.max(60_000, Math.min(everyMs, askedMs ?? everyMs));
  const ladder = [5, 15, 45].map((m) => m * 60_000);
  return Math.min(everyMs, ladder[Math.max(0, failures - 1)] ?? Math.min(everyMs / 4, 6 * 3600_000));
}
