// Market producers for the change feed (and so for alerts), kept current with nobody watching:
//   • moves of the main benchmarks, whatever any rule watches (job 'market-watch', every 10 minutes):
//     the share index of each of the largest economies, the commodity board's front-month futures and
//     the currencies of the largest economies against the dollar (Yahoo Finance, delayed), and the
//     official daily 10-year yields of the US, Canada, Japan and the UK;
//   • daily moves of watched companies, and of the currencies of watched countries beyond the benchmarks;
//   • policy-rate decisions the day they take effect, from the largest banks' own series (job
//     'policy-rates', hourly), which also keeps the BIS's latest reading of each area (rates:last: the
//     central-bank job carries on from it the first time it runs on a database). Each move has the key
//     the central-bank job gives the BIS's later reading of it, so it is announced once.
// A move is recorded once per threshold it crosses (2 %, 3 %, 5 % …); each rule picks the threshold
// it asked for, and views show only the largest version of the same move. After the terminal was off
// or asleep, the daily history in the quotes is walked back to the last check (at most 10 trading
// days; share indices and currencies, not futures, whose history runs through contract rolls): each
// missed day's moves are recorded with that day's date and marked as found late, and anything older is
// summarised in one change.
import crypto from 'node:crypto';
import { getEntity, listByType, geoChain, entities, relsOfType } from './graph.js';
import { getQuote } from './providers.js';
import { fxFor, tenYearRecent, policyRates, tenYearBoard, EURO_AREA, mapLimit, currencyUsers, spark, tradingDay, isStale, OFFICIAL_RATES, officialRates, rateKeyValue, rateMovesTold, type SparkSeries, type OfficialRateSource, type OfficialRates, type RateStep } from './markets.js';
import { recordChange, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { run as dbRun } from './db.js';
import { allWatchedEntities, BUCKETS } from './alerts.js';
import { registerJob, type JobContext } from './schedule.js';
import { nameProvider } from './cache.js';
import { SHARE_INDICES, INDEX_ECONOMIES, MATRIX_CURRENCIES, SYMBOLS_KV, PEGS_KV, SYMBOL_LIMITS, type SymbolSeen, type PegCheck } from './marketBoards.js';
import { gdpRanking } from './web/weights.js';
import { dateWords, fmtRate } from './cbankParse.js';
// Loaded with this module (server/index.ts starts the market watch): the 'currencies' connector keeps
// each country's currency codes current, and the 'release-watch' job finds new editions of the World
// Bank's, the IMF's and the FOMC's figures.
import './web/currencies.js';
import './releaseWatch.js';

const DAILY_YIELD = ['USA', 'CAN', 'JPN', 'GBR'];
const MIN = 60_000, HOUR = 3600_000;
const fmtNum = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 10 ? 4 : 2 });
const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** After time off, at most this many trading days are walked back one by one; older moves go into one
 *  summary. A check more than `lateAfterMs` after the last one marks earlier days' moves as found late.
 *  `range`: the daily history asked for each round, about 63 trading days: the ten walked back, and three
 *  months for the summary. A year of bars (what the boards show) is four times as much to download and
 *  write every ten minutes, nights and weekends included (about 0.6 MB a round for 80 symbols).
 *  `lateMoves`: of the moves found after time off, the largest this many are recorded one by one (as the
 *  central-bank job caps its moves); the others join the summary, so two weeks off in a turbulent market
 *  is a few dozen changes, not hundreds (40 indices, 10 days, up to six thresholds each). */
export const CATCH_UP = { tradingDays: 10, lateAfterMs: HOUR, range: '3mo', lateMoves: 20 };
/** Per symbol (and per 10-year curve, `y10:<ISO3>`): the newest day the last successful check saw and
 *  when. The next check looks at that day and every later one; a symbol with no entry (the first check
 *  after this version, or one new to the set) records only today's moves. */
export const LAST_KV = 'markets:lastCheck';
type LastSeen = Record<string, { day: string; at: string }>;

// ───────────────────────── The benchmark set ─────────────────────────
export interface Benchmark { symbol: string; kind: 'index' | 'commodity' | 'currency'; name: string; entityIds: string[]; code?: string; place?: string; }
/** The main benchmarks, from the data rather than a list of names: the share index of each of the
 *  INDEX_ECONOMIES largest economies (largest first), the commodity board's front-month futures (in the
 *  board's order) and the currencies of the MATRIX_CURRENCIES largest
 *  economies. Without the GDP ranking, every index in the table and the currencies of those economies. */
export async function benchmarkSet() {
  const ranked = await gdpRanking();
  const order = ranked.length ? ranked.slice(0, INDEX_ECONOMIES).map((r) => r.iso3) : Object.keys(SHARE_INDICES);
  const indices: Benchmark[] = order.filter((iso3) => SHARE_INDICES[iso3]).map((iso3) => ({ symbol: SHARE_INDICES[iso3].symbol, kind: 'index', name: SHARE_INDICES[iso3].name, place: getEntity(`country:${iso3}`)?.name || iso3, entityIds: [`country:${iso3}`] }));
  const coms = [...entities.values()].filter((e) => e.type === 'commodity' && e.attrs?.quoteSymbol);
  const futures: Benchmark[] = [...new Set(coms.map((e) => e.attrs!.quoteSymbol as string))].map((symbol) => {
    const same = coms.filter((e) => e.attrs!.quoteSymbol === symbol);
    // A parent whose quote is one of its benchmarks (crude oil = Brent) is named as the benchmark, as on the board.
    const main = same.find((e) => !same.some((c) => c.parentId === e.id)) || same[0];
    return { symbol, kind: 'commodity', name: main.name, entityIds: same.map((e) => e.id) };
  });
  const users = currencyUsers(); const codes: string[] = [];
  for (const iso3 of ranked.length ? ranked.map((r) => r.iso3) : order) {
    if (codes.length >= MATRIX_CURRENCIES - 1) break;
    const code = (getEntity(`country:${iso3}`)?.attrs?.currencies as { code: string }[] | undefined)?.[0]?.code;
    if (code && code !== 'USD' && !codes.includes(code)) codes.push(code);
  }
  // Currencies a profile says are pegged are watched too: a peg that breaks is a move worth recording,
  // and the audit compares each stated peg with the market rate.
  for (const p of statedPegs()) if (!codes.includes(p.code)) codes.push(p.code);
  const currencies: Benchmark[] = codes.map((code) => ({ symbol: `${code}=X`, kind: 'currency', code, name: users.get(code)?.name || code, entityIds: (users.get(code)?.countries || []).filter((c) => c.independent).map((c) => c.id) }));
  return { indices, futures, currencies };
}

// ───────────────────────── Stated pegs ─────────────────────────
/** Pegs the profiles state ("Pegged to the US dollar at 3.75 riyal per USD"), with the country's currency
 *  code. Hand-written text, so the market rate is the check (the audit warns beyond 2%). */
export function statedPegs() {
  const out: { iso3: string; code: string; rate: number; text: string }[] = [];
  for (const e of listByType('country')) {
    const f = (e.facts || []).find((x) => x.label === 'Exchange-rate regime'); if (!f || !e.iso3) continue;
    const m = /pegged to the US dollar at ([\d.]+)\b/i.exec(String(f.value)); const code = (e.attrs?.currencies as { code: string }[] | undefined)?.[0]?.code;
    if (m && code && code !== 'USD' && Number(m[1]) > 0) out.push({ iso3: e.iso3, code, rate: Number(m[1]), text: String(f.value) });
  }
  return out;
}

// ───────────────────────── Day-on-day moves from the daily history ─────────────────────────
export interface DayMove { day: string; pct: number; close: number; prevClose?: number; prevDay?: string; final: boolean; yahooChange?: boolean }
/** Yahoo's own change on the latest day for a quote (for a quote per US dollar, the currency's change). */
export const yahooDayChange = (s: SparkSeries, invert = false) => (s.changePct == null || !Number.isFinite(s.changePct) ? undefined : invert ? (1 / (1 + s.changePct / 100) - 1) * 100 : s.changePct);
/** The day-on-day moves of one series on the days from `fromDay` (the exchange's own days), oldest
 *  first, and whether its daily history agrees with Yahoo's own change on the latest day.
 *  • The latest day's move is Yahoo's own change on the day, as its pages show it. The daily closes in
 *    the history do not always agree with it: a future's history runs on through a contract roll (Brent
 *    "fell 6.3%" the day the February contract became the front month, on 1 Dec 2026, when Yahoo gave
 *    +1.9%), and currencies' daily bars close at another time than Yahoo's previous close.
 *  • Earlier days (catching up after time off) come from the daily closes: for `history` true (share
 *    indices, no rolls) only when the history gives the latest day's move as Yahoo does (within a quarter
 *    point, or a tenth of the move); for 'bars' (currencies) from each complete day's bar, close to close,
 *    without that test (their bars close at another time than Yahoo's previous close, so the two differ
 *    by design), and only the days after `fromDay`: that day was watched through Yahoo's own change, and
 *    its bar would measure it a second, different way at every day's rollover; for false (futures, whose
 *    history runs through contract rolls) never.
 *  `invert` for quotes per US dollar: the currency gained when fewer of its units buy a dollar. */
export function dayMoves(s: SparkSeries, fromDay: string, nowMs: number, invert = false, history: boolean | 'bars' = true): { moves: DayMove[]; consistent: boolean } {
  // The trading day of the latest quote and of now (a future's evening session is the next day's).
  const latestDay = tradingDay(Date.parse(s.time), s), today = tradingDay(nowMs, s);
  const bars = s.points.map((p) => ({ t: p.t, c: p.c }));
  if (bars.length && bars.at(-1)!.t === latestDay) bars[bars.length - 1] = { t: latestDay, c: s.price };
  else if (!bars.length || bars.at(-1)!.t < latestDay) bars.push({ t: latestDay, c: s.price });
  const hist: DayMove[] = [];
  for (let i = 1; i < bars.length; i++) {
    const { t, c } = bars[i], p = bars[i - 1];
    if (!(p.c > 0) || !(c > 0)) continue;
    hist.push({ day: t, pct: invert ? (p.c / c - 1) * 100 : (c / p.c - 1) * 100, close: c, prevClose: p.c, prevDay: p.t, final: t < today });
  }
  const yahoo = yahooDayChange(s, invert);
  const newestHist = hist.find((m) => m.day === latestDay);
  const consistent = yahoo == null || !newestHist || Math.abs(newestHist.pct - yahoo) <= Math.max(0.25, Math.abs(yahoo) / 10);
  const moves: DayMove[] = history === 'bars' ? hist.filter((m) => m.day > fromDay && m.day < latestDay && m.final) : history && consistent ? hist.filter((m) => m.day >= fromDay && m.day < latestDay) : [];
  if (latestDay >= fromDay) {
    if (yahoo != null) moves.push({ day: latestDay, pct: yahoo, close: s.price, final: latestDay < today, yahooChange: true });
    else if (newestHist) moves.push(newestHist);
  }
  return { moves, consistent };
}

const bucketsOf = (kind: Benchmark['kind']) => (kind === 'currency' ? BUCKETS.fx : BUCKETS.market);
/** One threshold crossed by one benchmark's move on one day: a change of kind market (indices and
 *  futures) or fx (currencies), keyed as the market watch always keyed them (mkt:SYMBOL:day:…, fx:CODE:day:…). */
export function benchmarkChange(b: Benchmark, s: SparkSeries, m: DayMove, bucket: number): Change {
  const fx = b.kind === 'currency'; const dir = m.pct > 0 ? 'up' : 'down'; const id = fx ? b.code! : b.symbol;
  const idx = bucketsOf(b.kind).indexOf(bucket);
  const what = b.kind === 'index' ? `${b.name} (${b.place})` : b.name;
  const verb = fx ? (m.pct > 0 ? 'strengthened' : 'weakened') : m.pct > 0 ? 'rose' : 'fell';
  const quote = fx ? `${fmtNum(m.close)} ${b.code} per US dollar` : `${fmtNum(m.close)}${s.currency ? ` ${s.currency}` : ''}`;
  const prev = m.prevClose != null && m.prevDay ? `, against ${fmtNum(m.prevClose)} on ${dateWords(m.prevDay)} (the previous close)` : '';
  const how = m.yahooChange ? ' The change is Yahoo Finance’s own for the day, against its previous close.' : ' The change is between the two daily closes.';
  const why = `Importance ${3 + idx}: ${b.kind === 'index' ? 'a main share index' : b.kind === 'commodity' ? 'a benchmark commodity future' : 'the currency of one of the largest economies'} moved ${bucket}% or more in a day; this is recorded whatever any alert rule watches.`;
  return {
    key: `${fx ? 'fx' : 'mkt'}:${id}:${m.day}:${dir}:${bucket}`, grp: `${fx ? 'fx' : 'mkt'}:${id}:${m.day}`, kind: fx ? 'fx' : 'market', magnitude: bucket, entityIds: b.entityIds,
    title: `${what} ${verb} ${Math.abs(m.pct).toFixed(1)}%${fx ? ' against the US dollar' : ''} on ${dateWords(m.day)}`,
    detail: `${b.symbol} ${m.final ? `closed at ${quote}` : `was at ${quote} at ${utc(s.time)}, the day still trading`}${prev}. Delayed quote from Yahoo Finance.${how} ${why}`,
    url: `https://finance.yahoo.com/quote/${encodeURIComponent(b.symbol)}`, sourceId: 'yahoo-finance', quality: 'delayed', importance: 3 + idx,
    at: m.final ? `${m.day}T23:59:00Z` : s.time,
  };
}

const hash = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
/** Moves older than the catch-up window, found together after a long time off: one change naming them. */
function olderMovesChange(list: { b: Benchmark; m: DayMove }[], since: string): Change {
  const sorted = [...list].sort((a, z) => Math.abs(z.m.pct) - Math.abs(a.m.pct));
  const days = list.map((x) => x.m.day).sort();
  const items = sorted.map(({ b, m }) => `${b.kind === 'index' ? b.name : b.kind === 'currency' ? b.code : b.name} ${m.pct > 0 ? '+' : '−'}${Math.abs(m.pct).toFixed(1)}% (${dateWords(m.day)})`);
  const shown: string[] = []; let len = 0;
  for (const it of items) { if (len + it.length > 650) break; shown.push(it); len += it.length + 2; }
  const top = sorted[0];
  return {
    key: `mkt:older:${hash(list.map((x) => `${x.b.symbol}:${x.m.day}`).sort().join('|'))}`, kind: 'market', magnitude: [...BUCKETS.market].reverse().find((b) => Math.abs(top.m.pct) >= b), entityIds: [...new Set(list.flatMap((x) => x.b.entityIds))],
    title: `${list.length} more move${list.length === 1 ? '' : 's'} of the main markets, ${dateWords(days[0])} to ${dateWords(days.at(-1))}, found after the terminal was off`,
    detail: `The terminal had not checked the markets since ${utc(since)}; the ${CATCH_UP.lateMoves} largest moves of the last ${CATCH_UP.tradingDays} trading days are listed one by one, the others here (largest first): ${shown.join('; ')}${shown.length < items.length ? `; and ${items.length - shown.length} more` : ''}. Delayed quotes from Yahoo Finance. Importance 4: older moves, summarised.`,
    url: 'https://finance.yahoo.com/markets/', sourceId: 'yahoo-finance', quality: 'delayed', importance: 4, at: `${days.at(-1)}T23:59:00Z`,
  };
}

/** The moves of one benchmark since the last check, recorded once per threshold. Returns what was
 *  recorded, and the moves older than the window (for the summary). */
function recordBenchmark(b: Benchmark, s: SparkSeries, last: LastSeen, now: number, next: LastSeen) {
  const today = tradingDay(now, s);
  const latestDay = tradingDay(Date.parse(s.time), s);
  const seen = last[b.symbol];
  // First check of this symbol: today only (nothing older is news, and a first run must not backfill).
  const from = seen?.day ?? today;
  // Earlier days from share indices' closes and currencies' daily bars (close to close); never futures',
  // which roll from one contract to the next.
  const { moves, consistent } = dayMoves(s, from, now, b.kind === 'currency', b.kind === 'index' ? true : b.kind === 'currency' ? 'bars' : false);
  const keep = moves.slice(-CATCH_UP.tradingDays), older = moves.slice(0, -CATCH_UP.tradingDays);
  const late = !!seen && now - Date.parse(seen.at) > CATCH_UP.lateAfterMs;
  let recorded = 0; const lateMoves: DayMove[] = [];
  for (const m of keep) {
    if (Math.abs(m.pct) < bucketsOf(b.kind)[0]) continue;
    // A day before today found after time off: kept for the round's cap (the largest recorded one by one).
    if (late && m.day < today) lateMoves.push(m); else recorded += recordMove(b, s, m);
  }
  // The next check starts from the later of this check's first day and the series' latest day: a first
  // check that skipped yesterday's close (older than today) must not take it up on its second round.
  next[b.symbol] = { day: latestDay > from ? latestDay : from, at: new Date(now).toISOString() };
  return { recorded, older: older.filter((m) => Math.abs(m.pct) >= bucketsOf(b.kind)[0]), lateMoves, since: seen?.at, consistent };
}
/** One move recorded once per threshold it crosses; `since` (the last check before time off) marks it as found late. */
function recordMove(b: Benchmark, s: SparkSeries, m: DayMove, since?: string) {
  let n = 0;
  for (const bucket of bucketsOf(b.kind)) {
    if (Math.abs(m.pct) < bucket) continue;
    const c = benchmarkChange(b, s, m, bucket);
    if (recordChange(since ? lateChange(c, since) : c)) n++;
  }
  return n;
}

// ───────────────────────── Daily 10-year yields (official closes) ─────────────────────────
/** The 10-year yield's day-on-day moves in basis points on the days from `fromDay` (oldest first), from
 *  a curve's recent values (newest first). */
export function yieldMoves(recent: { date: string; value: number }[], fromDay: string) {
  const asc = [...recent].sort((a, b) => a.date.localeCompare(b.date));
  const out: { day: string; bp: number; value: number; prev: number; prevDay: string }[] = [];
  for (let i = 1; i < asc.length; i++) if (asc[i].date >= fromDay) out.push({ day: asc[i].date, bp: Math.round((asc[i].value - asc[i - 1].value) * 100), value: asc[i].value, prev: asc[i - 1].value, prevDay: asc[i - 1].date });
  return out;
}

// ───────────────────────── The round ─────────────────────────
/** What the last round could and could not read (the scheduler's fresh flag and the Data page's detail). */
interface Tally { asked: number; failed: number; cut: string[]; problems: string[]; newest: { what: string; day: string }[]; fetched: string[]; benchmarks: number; quotes: number; recorded: number; caughtUp: number; noHistory: string[] }
let tally: Tally = { asked: 0, failed: 0, cut: [], problems: [], newest: [], fetched: [], benchmarks: 0, quotes: 0, recorded: 0, caughtUp: 0, noHistory: [] };

export async function checkMarkets(ctx: Partial<JobContext> = {}) {
  const now = ctx.now ?? Date.now();
  const t: Tally = { asked: 0, failed: 0, cut: [], problems: [], newest: [], fetched: [], benchmarks: 0, quotes: 0, recorded: 0, caughtUp: 0, noHistory: [] };
  tally = t;
  const last = kvGet<LastSeen>(LAST_KV, {}); const next: LastSeen = {};
  const read = { maxAgeSec: ctx.maxAgeSec ?? 540, grace: 0 };
  const set = await benchmarkSet();
  const older: { b: Benchmark; m: DayMove }[] = [];
  const lateFound: { b: Benchmark; s: SparkSeries; m: DayMove; since: string }[] = [];
  let oldestSince: string | undefined;
  // Benchmarks: three groups, 20 symbols to a request, three months of daily closes (see CATCH_UP.range).
  for (const [label, list] of [['share indices', set.indices], ['commodity futures', set.futures], ['currencies', set.currencies]] as const) {
    if (!list.length) continue;
    t.benchmarks += list.length;
    let r: Awaited<ReturnType<typeof spark>>;
    try { r = await spark(list.map((b) => b.symbol), CATCH_UP.range, '1d', read); }
    catch (e: any) { t.problems.push(`${label}: ${String(e?.message || e).slice(0, 120)}`); continue; }
    t.fetched.push(r.fetchedAt);
    if (r.stale) t.problems.push(`${label}: an older copy (read ${utc(r.fetchedAt)}) is in use`);
    if (r.failedChunks) t.problems.push(`${label}: ${r.failedChunks} of ${r.chunks} requests failed`);
    let newest = '';
    for (const b of list) {
      const s = r.data[b.symbol];
      // No answer (in a request that worked): listed by the vendor-table audit (server/marketBoards.ts).
      if (!s) { if (!r.failedChunks) symbolMissing(b.symbol, now); continue; }
      symbolSeen(b.symbol, s.time, now);
      if (b.kind === 'currency') notePeg(b.code!, s, now);
      // No trade for 10+ days: no move to measure, but checked (a market that reopens is not "found late").
      if (isStale(s)) { if (!r.stale) next[b.symbol] = { day: last[b.symbol]?.day ?? tradingDay(now, s), at: new Date(now).toISOString() }; continue; }
      t.quotes++;
      if (s.time > newest) newest = s.time;
      if (r.stale) continue; // moves only from a copy read this round (an older one was read when it was new)
      if (last[b.symbol] && (!oldestSince || last[b.symbol].at < oldestSince)) oldestSince = last[b.symbol].at;
      const got = recordBenchmark(b, s, last, now, next);
      t.recorded += got.recorded;
      if (b.kind === 'index' && !got.consistent) t.noHistory.push(b.symbol);
      for (const m of got.older) older.push({ b, m });
      for (const m of got.lateMoves) lateFound.push({ b, s, m, since: got.since! });
    }
    if (newest) t.newest.push({ what: `Yahoo ${label}`, day: newest.slice(0, 10) });
  }
  // After time off: the largest missed moves one by one, marked late; the others join the older ones in one summary.
  lateFound.sort((x, y) => Math.abs(y.m.pct) - Math.abs(x.m.pct));
  for (const x of lateFound.slice(0, CATCH_UP.lateMoves)) t.recorded += recordMove(x.b, x.s, x.m, x.since);
  for (const x of lateFound.slice(CATCH_UP.lateMoves)) older.push({ b: x.b, m: x.m });
  if (older.length && recordChange(olderMovesChange(older, oldestSince || new Date(now).toISOString()))) { t.recorded++; t.caughtUp = older.length; }

  // Daily 10-year yields: the four official closes, read within the hour.
  for (const iso of DAILY_YIELD) {
    try {
      // The newest closes only (Canada's and Japan's without the year of history), merged with the curve held.
      const c = await tenYearRecent(iso, { maxAgeSec: 3300, grace: 0 });
      if (!c) continue;
      // Read hourly by design (one official close a day): left out of the round's retrieval time, which is
      // that of the quotes read each round, so the Data page does not call a copy under an hour old "did
      // not refresh". A curve that could not be read again is still named below, and the round not fresh.
      t.newest.push({ what: `${iso} 10-year`, day: c.latest.date });
      // A curve that names its problem (a part that failed this round) is described by it, never as "an older copy".
      if (c.stale) { t.problems.push(`${iso} 10-year yield: ${c.problem || `an older copy (read ${utc(c.fetchedAt)}) is in use`}`); continue; }
      const id = `y10:${iso}`; const seen = last[id]; const today = new Date(now).toISOString().slice(0, 10);
      const recent = c.tenRecent?.length ? c.tenRecent : [c.latest, c.previous].filter(Boolean).flatMap((x) => { const p = x!.points.find((q) => q.years === 10); return p ? [{ date: x!.date, value: p.value }] : []; });
      // First check: only a close dated today. Official closes come a few hours after the market shuts.
      const moves = yieldMoves(recent, seen?.day ?? today).slice(-CATCH_UP.tradingDays);
      const late = !!seen && now - Date.parse(seen.at) > CATCH_UP.lateAfterMs;
      const name = getEntity(`country:${iso}`)?.name || iso;
      for (const m of moves) for (const b of BUCKETS.yield) {
        if (Math.abs(m.bp) < b) continue;
        const ch: Change = {
          key: `y10:${iso}:${m.day}:${m.bp > 0 ? 'up' : 'down'}:${b}`, grp: `y10:${iso}:${m.day}`, kind: 'yield', magnitude: b, entityIds: [`country:${iso}`],
          title: `${name} 10-year yield ${m.bp > 0 ? 'up' : 'down'} ${Math.abs(m.bp)} bp to ${m.value.toFixed(2)}% (${m.day})`,
          detail: `${c.name}: ${m.value.toFixed(2)}% at the close on ${dateWords(m.day)}, against ${m.prev.toFixed(2)}% on ${dateWords(m.prevDay)}. Official daily close. Importance ${4 + BUCKETS.yield.indexOf(b)}: a 10-year government yield moved ${b} bp or more in a day; recorded whatever any alert rule watches.`,
          sourceId: c.sourceId, quality: 'official', importance: 4 + BUCKETS.yield.indexOf(b), at: `${m.day}T21:00:00Z`,
        };
        if (recordChange(late && m.day < today ? lateChange(ch, seen!.at) : ch)) t.recorded++;
      }
      const fromDay = seen?.day ?? today;
      next[id] = { day: c.latest.date > fromDay ? c.latest.date : fromDay, at: new Date(now).toISOString() };
    } catch (e: any) { t.problems.push(`${iso} 10-year yield: ${String(e?.message || e).slice(0, 100)}`); }
  }

  // Watched companies (moves of the benchmarks above are recorded whatever the rules watch).
  const { entities: watched, places } = allWatchedEntities();
  // Companies located in watched places count as watched for price moves.
  if (places.size) for (const c of listByType('company')) if (geoChain(c.id).some((p) => places.has(p))) watched.add(c.id);
  const allPriced = [...watched].filter((id) => { const e = getEntity(id); return e?.type === 'company' && e.attrs?.quoteSymbol; });
  const MAX_QUOTES = 80, MAX_FX = 40;
  if (allPriced.length > MAX_QUOTES) t.cut.push(`${allPriced.length} watched companies, the first ${MAX_QUOTES} checked`);
  await mapLimit(allPriced.slice(0, MAX_QUOTES), 4, async (id) => {
    const e = getEntity(id)!; const sym = e.attrs!.quoteSymbol as string;
    t.asked++;
    try {
      const q = await getQuote(sym, '1mo');
      if (q.stale) t.failed++;
      if (q.changePct == null || q.stale) return;
      const abs = Math.abs(q.changePct); const day = q.marketTime.slice(0, 10); const dir = q.changePct > 0 ? 'up' : 'down';
      for (const b of BUCKETS.market) if (abs >= b && recordChange({
        key: `mkt:${sym}:${day}:${dir}:${b}`, grp: `mkt:${sym}:${day}`, kind: 'market', magnitude: b, entityIds: [id],
        title: `${e.name} ${q.changePct > 0 ? 'rose' : 'fell'} ${abs.toFixed(1)}% (${day})`, detail: `${sym} at ${q.price.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${q.currency} (${utc(q.marketTime)}). Delayed quote from Yahoo Finance.`,
        sourceId: 'yahoo-finance', quality: 'delayed', importance: 3 + BUCKETS.market.indexOf(b), at: q.marketTime,
      })) t.recorded++;
    } catch { t.failed++; /* quote unavailable: try next time */ }
  });
  // Currencies of watched countries that are not among the benchmarks.
  const users = currencyUsers(); const bench = new Set(set.currencies.map((b) => b.code));
  const codes = new Set<string>();
  for (const id of watched) { const e = getEntity(id); const code = e?.type === 'country' ? e.attrs?.currencies?.[0]?.code : undefined; if (code && code !== 'USD' && !bench.has(code)) codes.add(code); }
  if (codes.size > MAX_FX) t.cut.push(`${codes.size} currencies of watched countries, the first ${MAX_FX} checked`);
  await mapLimit([...codes].slice(0, MAX_FX), 4, async (code) => {
    t.asked++;
    try {
      const f = await fxFor(code, '1y');
      if (!f || 'unavailable' in f) return;
      const d1 = (f.change as any)?.d1; if (d1 == null) return;
      const day = f.time.slice(0, 10); const abs = Math.abs(d1); const name = users.get(code)?.name || code;
      const countryIds = (users.get(code)?.countries || []).filter((c) => c.independent).map((c) => c.id);
      for (const b of BUCKETS.fx) if (abs >= b && recordChange({
        key: `fx:${code}:${day}:${d1 > 0 ? 'up' : 'down'}:${b}`, grp: `fx:${code}:${day}`, kind: 'fx', magnitude: b, entityIds: countryIds,
        title: `${name} ${d1 > 0 ? 'strengthened' : 'weakened'} ${abs.toFixed(1)}% against the US dollar (${day})`, detail: `${f.perUsd.toLocaleString('en-US', { maximumSignificantDigits: 5 })} ${code} per US dollar (${utc(f.time)}). Delayed quote from Yahoo Finance.`,
        sourceId: 'yahoo-finance', quality: 'delayed', importance: 3 + BUCKETS.fx.indexOf(b), at: f.time,
      })) t.recorded++;
    } catch { t.failed++; /* next time */ }
  });
  kvSet(LAST_KV, { ...last, ...next });
  saveSymbols(); savePegs();
  return t.recorded;
}

// ───────────────────────── Symbols that stopped trading (read by the vendor-table audit) ─────────────────────────
// When each benchmark symbol last answered and its last trade, or since when it gives no answer (kv
// markets:symbols, saved each round; `missingSince`: the request was answered, without this symbol).
let symbols: SymbolSeen | null = null;
const symbolMap = () => (symbols ??= kvGet<SymbolSeen>(SYMBOLS_KV, {}));
function symbolSeen(symbol: string, lastTrade: string, now: number) { const at = new Date(now).toISOString(); symbolMap()[symbol] = { lastTrade, answeredAt: at, checkedAt: at }; }
function symbolMissing(symbol: string, now: number) { const at = new Date(now).toISOString(); const was = symbolMap()[symbol]; symbolMap()[symbol] = { ...was, missingSince: was?.missingSince ?? at, checkedAt: at }; }
function saveSymbols() { if (symbols) kvSet(SYMBOLS_KV, symbols); }
export const symbolsSeen = (): SymbolSeen => symbols ?? kvGet<SymbolSeen>(SYMBOLS_KV, {});
let pegs: PegCheck | null = null;
function notePeg(code: string, s: SparkSeries, now: number) {
  const map = (pegs ??= kvGet<PegCheck>(PEGS_KV, {}));
  for (const p of statedPegs().filter((x) => x.code === code)) {
    const gapPct = (s.price / p.rate - 1) * 100; const was = map[p.iso3];
    // Since when the rate has been off the stated peg: the audit's words stay the same while it lasts.
    const driftSince = Math.abs(gapPct) > SYMBOL_LIMITS.pegPct ? (was?.driftSince && was.text === p.text ? was.driftSince : new Date(now).toISOString()) : undefined;
    map[p.iso3] = { code, stated: p.rate, live: s.price, at: s.time, gapPct, text: p.text, ...(driftSince ? { driftSince } : {}) };
  }
}
function savePegs() { if (pegs) kvSet(PEGS_KV, pegs); }
export const pegChecks = (): PegCheck => pegs ?? kvGet<PegCheck>(PEGS_KV, {});

// ───────────────────────── Policy rates the day they change ─────────────────────────
/** Per bank (BIS area code), the newest day of its own series at the last fresh reading: changes dated
 *  after it are new. */
export const OFFICIAL_SEEN_KV = 'rates:official:seen';
const BIG = new Set(['USA', 'XM', 'GBR']);
/** The entities a bank's move concerns, as the central-bank job names them: the place (the euro area
 *  and its members for the ECB) and the bank's own profile. */
function bankEntities(src: OfficialRateSource) {
  const place = src.area === 'XM' ? 'igo:eu' : `country:${src.code}`;
  const inst = relsOfType(place, 'central_bank_of', 'in')[0]?.from;
  return [...(src.area === 'XM' ? ['igo:eu', ...EURO_AREA.map((x) => `country:${x}`)] : [place]), ...(inst ? [inst] : [])];
}
const SOURCE_NAME: Record<string, string> = { fred: 'FRED, the St. Louis Fed’s database (series DFEDTARU and DFEDTARL)', 'ecb-key-rates': 'the ECB’s Data API (series FM.D.U2.EUR.4F.KR.DFR.LEV)', 'boe-bank-rate': 'the Bank of England’s database (series IUDBEDR)', 'boc-policy-rate': 'the Bank of Canada’s Valet API (series V39079)', 'rba-cash-rate': 'the RBA’s statistical table F1' };
/** The key the central-bank job gives the BIS's reading of the same move: rate:<ISO3 or XM>:<the day
 *  the new rate applies>:<rate>. */
const officialMoveKey = (src: OfficialRateSource, st: RateStep) => `rate:${src.code}:${st.t}:${rateKeyValue(st.v)}`;
/** One move read from a bank's own series: the key and group the central-bank job gives the BIS's
 *  later reading of the same move, so it is announced once, whichever source reads it first. */
export function officialMoveChange(src: OfficialRateSource, st: RateStep, read: OfficialRates, fetchedAt: string, now = Date.now()): Change {
  const bp = Math.round((st.v - st.from) * 100);
  const verb = bp > 0 ? 'raised' : bp < 0 ? 'cut' : 'changed';
  const big = BIG.has(src.code);
  const latest = read.series.steps.at(-1)?.t === st.t;
  const range = src.area === 'US' && latest && read.upper != null && read.lower != null ? `${fmtRate(read.lower)}–${fmtRate(read.upper)}%` : undefined;
  const ahead = st.t > new Date(now).toISOString().slice(0, 10);
  return {
    key: officialMoveKey(src, st), grp: `rate:${src.code}:${st.t}`, kind: 'rate', entityIds: bankEntities(src),
    title: src.area === 'US' ? `The Federal Reserve ${verb} its target range by ${Math.abs(bp)} bp${range ? ` to ${range}` : ''} (mid-point ${fmtRate(st.v)}%)` : `${src.area === 'XM' ? 'The ECB' : src.bank.startsWith('Bank') || src.bank.startsWith('Reserve') ? `The ${src.bank}` : src.bank} ${verb} its ${src.basis} by ${Math.abs(bp)} bp to ${fmtRate(st.v)}%`,
    detail: `From ${fmtRate(st.from)}% to ${fmtRate(st.v)}%, ${ahead ? 'taking effect' : 'in effect'} from ${dateWords(st.t)}${ahead ? ' (announced ahead)' : ''}. Read from ${SOURCE_NAME[src.sourceId] || src.sourceId}, ${src.lag}, on ${dateWords(fetchedAt.slice(0, 10))}; the BIS’s policy rates, which the terminal also reads, give the same move days later, and it is not announced again. Importance ${big ? 9 : 7}: ${big ? 'the Fed, the ECB and the Bank of England rank highest' : 'a central bank’s policy-rate move'}.`,
    url: src.url, sourceId: src.sourceId, quality: 'official', importance: big ? 9 : 7, magnitude: Math.abs(bp), at: `${st.t}T12:00:00Z`,
  };
}

/** Moves beyond the 12 newest, found together after a long absence: one change naming them (as the
 *  central-bank job's moreChange does for the BIS's). `told`: how many more found with them had
 *  already been announced, so are not in it. */
export function officialMoreChange(rest: { src: OfficialRateSource; st: RateStep; read: OfficialRates; fetchedAt: string }[], since: number | undefined, now: number, told = 0): Change {
  const each = rest.map((f) => officialMoveChange(f.src, f.st, f.read, f.fetchedAt, now));
  const days = rest.map((f) => f.st.t).sort(); const oldest = days[0], newest = days.at(-1)!;
  const items = rest.map((f, i) => `${each[i].title.replace(/^The /, '')} (from ${dateWords(f.st.t)})`);
  const shown: string[] = []; let len = 0;
  for (const it of items) { if (shown.length && len + it.length > 560) break; shown.push(it); len += it.length + 2; }
  return {
    key: `rate:official-more:${hash(rest.map((f) => `${f.src.code}:${f.st.t}:${rateKeyValue(f.st.v)}`).sort().join('|'))}`, kind: 'rate', entityIds: [...new Set(each.flatMap((c) => c.entityIds))],
    title: `${rest.length} more policy-rate move${rest.length === 1 ? '' : 's'}, ${oldest === newest ? `on ${dateWords(newest)}` : `from ${dateWords(oldest)} to ${dateWords(newest)}`}, from the banks’ own series`,
    detail: `Found together after the banks’ own series had not been read since ${since ? utc(new Date(since).toISOString()) : 'the last check'}: the 12 newest moves are recorded one by one, these in one change: ${shown.join('; ')}${shown.length < items.length ? `; and ${items.length - shown.length} more` : ''}. Each took effect on the day given, as the bank’s own series dates it.${told ? ` ${told} more found with them had already been announced, so ${told === 1 ? 'it is' : 'they are'} not repeated.` : ''} Importance 5: older moves, summarised.`,
    url: rest[0].src.url, sourceId: rest[0].src.sourceId, quality: 'official', importance: 5, at: `${newest}T12:00:00Z`,
  };
}
export async function checkOfficialRates(ctx: Partial<JobContext> = {}) {
  const now = ctx.now ?? Date.now();
  const seen = kvGet<Record<string, string>>(OFFICIAL_SEEN_KV, {}); const nextSeen: Record<string, string> = {};
  const reads = await Promise.allSettled(OFFICIAL_RATES.map((o) => officialRates(o.area, { maxAgeSec: ctx.maxAgeSec, grace: 0 })));
  const problems: string[] = [], lines: string[] = [], baseline: string[] = [], fetched: string[] = [];
  const newest: { bank: string; day: string }[] = [];
  const found: { src: OfficialRateSource; st: RateStep; read: OfficialRates; fetchedAt: string }[] = [];
  OFFICIAL_RATES.forEach((src, i) => {
    const r = reads[i];
    if (r.status === 'rejected') { problems.push(`${src.bank}: ${String((r.reason as any)?.message || r.reason).slice(0, 140)}`); return; }
    const v = r.value; const s = v.data.series; fetched.push(v.fetchedAt);
    newest.push({ bank: src.bank, day: s.last.t });
    const since = s.steps.at(-1)?.t ?? s.first.t;
    lines.push(`${src.area === 'US' && v.data.upper != null && v.data.lower != null ? `Fed ${fmtRate(v.data.lower)}–${fmtRate(v.data.upper)}%` : `${src.code === 'XM' ? 'ECB' : src.code} ${fmtRate(s.last.v)}%`} since ${dateWords(since)} (to ${dateWords(s.last.t)})`);
    if (v.stale) { problems.push(`${src.bank}: an older copy (read ${utc(v.fetchedAt)}) is in use`); return; }
    const from = seen[src.area];
    if (!from) { nextSeen[src.area] = s.last.t; baseline.push(src.bank); return; }
    for (const st of s.steps) if (st.t > from) found.push({ src, st, read: v.data, fetchedAt: v.fetchedAt });
    nextSeen[src.area] = s.last.t > from ? s.last.t : from;
  });
  // Found more than an hour after the last fresh round (the terminal was off or asleep): marked as late.
  const late = ctx.lastSuccessAt != null && now - ctx.lastSuccessAt > 2 * HOUR;
  let recorded = 0;
  const newestFirst = found.sort((a, b) => b.st.t.localeCompare(a.st.t));
  // What the central-bank job has told already (from the BIS's series), read and acted on with no await
  // in between: a move inside its summary is not recorded again on its own; one it recorded on its own
  // is in the feed, and recordChange keeps it once.
  const told = rateMovesTold(now);
  for (const f of newestFirst.slice(0, 12)) {
    const c = officialMoveChange(f.src, f.st, f.read, f.fetchedAt, now);
    if (told.summarised(c.key)) continue;
    if (recordChange(late ? lateChange(c, ctx.lastSuccessAt!) : c)) recorded++;
  }
  // More than 12 (a long absence): the older ones in one change, none dropped unsaid, leaving out what
  // either job has told already.
  const older = newestFirst.slice(12), untold = older.filter((f) => told.untold(officialMoveKey(f.src, f.st)));
  if (untold.length) {
    if (recordChange(officialMoreChange(untold, ctx.lastSuccessAt, now, older.length - untold.length))) recorded++;
    told.add(untold.map((f) => officialMoveKey(f.src, f.st)));
  }
  kvSet(OFFICIAL_SEEN_KV, { ...seen, ...nextSeen });
  await checkPolicyRates();
  if (bisLatestFailed) problems.push('BIS latest policy rates not read');
  const oldest = newest.sort((a, b) => a.day.localeCompare(b.day))[0];
  return { recorded, problems, lines, baseline, newest: oldest, fetchedAt: fetched.sort()[0], found: found.length };
}

/** The BIS's latest reading of each area, kept as rates:last (read once by the central-bank job, which
 *  carries on from it the first time it runs on a database: server/centralBanks.ts seedFromWatch). Each
 *  move becomes a change in the central-bank job (recordRateMoves in server/centralBanks.ts) from the BIS
 *  daily series, and in the 'policy-rates' job from the largest banks' own series, under the same key:
 *  this records none (it returns 0, the number it recorded, as it always has). */
let bisLatestFailed = false;
export async function checkPolicyRates() {
  let r; try { r = await policyRates(); bisLatestFailed = false; } catch { bisLatestFailed = true; return 0; }
  const prev = kvGet<Record<string, { value: number; date: string }> | null>('rates:last', null);
  const snap: Record<string, { value: number; date: string }> = {};
  const seenArea = new Set<string>();
  for (const [iso, v] of Object.entries(r.data)) {
    const area = v.area === 'XM' ? 'XM' : iso;
    if (seenArea.has(area)) continue; seenArea.add(area);
    snap[area] = { value: v.value, date: v.date };
  }
  kvSet('rates:last', { ...(prev || {}), ...snap });
  return 0;
}

nameProvider('rate-official', 'Central banks’ own policy-rate series (FRED, ECB, Bank of England, Bank of Canada, RBA)', 'fred');
let started = false;
export function startMarketWatch() {
  if (started) return; started = true;
  // A short history earlier versions kept per area (rates:hist:<area>) that nothing reads: removed once.
  dbRun("DELETE FROM kv WHERE k LIKE 'rates:hist:%'");
  // Nothing is published here: a move that crosses a threshold enters the change feed, and changed
  // quotes are announced by the cache, each when it happens. Delayed quotes move all trading day.
  registerJob({
    id: 'market-watch', label: 'Moves of the main share indices, commodities, currencies and 10-year yields; watched companies', group: 'markets', everyMs: 10 * MIN, firstDelayMs: 60_000,
    sourceIds: ['yahoo-finance', 'us-treasury', 'bank-of-canada', 'mof-japan', 'bank-of-england'], expectNewestDays: NEWEST_DAYS.markets,
    rhythm: 'delayed quotes through each trading day; official 10-year closes once a day (read within the hour)',
    run: async (ctx) => {
      const recorded = await checkMarkets(ctx);
      const t = tally;
      // The oldest of the sources' newest days is the job's newest, so one source that stopped is not hidden.
      const oldest = [...t.newest].sort((a, b) => a.day.localeCompare(b.day))[0];
      const detail = [
        `${t.quotes} of ${t.benchmarks} benchmarks quoted${t.asked ? `; ${t.asked} watched companies and currencies checked${t.failed ? ` (${t.failed} not read)` : ''}` : ''}; ${recorded} move${recorded === 1 ? '' : 's'} recorded${t.caughtUp ? ` (${t.caughtUp} more found after time off in one summary)` : ''}.`,
        oldest ? `Oldest newest day: ${oldest.what}, ${oldest.day}.` : '',
        t.noHistory.length ? `Daily closes not used to catch up for ${t.noHistory.join(', ')}: they disagree with Yahoo’s own change on the day.` : '',
        t.cut.length ? `Watch list cut: ${t.cut.join('; ')}.` : '',
        t.problems.length ? `Not current: ${short(t.problems.join('; '), 300)}.` : '',
      ].filter(Boolean).join(' ');
      return { detail, fresh: !t.problems.length && t.failed <= t.asked / 10, recorded, changed: recorded > 0, fetchedAt: t.fetched.sort()[0], newest: oldest?.day, counts: { benchmarks: t.benchmarks, quoted: t.quotes, watched: t.asked, failed: t.failed } };
    },
  });
  registerJob({
    id: 'policy-rates', label: 'Policy-rate decisions the day they apply (Fed, ECB, Bank of England, Bank of Canada, RBA)', group: 'markets', everyMs: HOUR, firstDelayMs: 50_000,
    sourceIds: OFFICIAL_RATES.map((o) => o.sourceId).concat('bis-policy'), expectNewestDays: NEWEST_DAYS.policyRates,
    rhythm: 'each bank’s own series from the day a new rate applies (the Bank of Canada a business day or two later), read hourly; the BIS’s latest readings with them',
    run: async (ctx) => {
      const r = await checkOfficialRates(ctx);
      const detail = [
        `${r.lines.join('; ')}.`,
        r.baseline.length ? `First reading of ${r.baseline.join(', ')}: kept as the starting point, nothing announced.` : `${r.found} new move${r.found === 1 ? '' : 's'}; ${r.recorded} change${r.recorded === 1 ? '' : 's'} recorded (a move the BIS already gave is not recorded twice).`,
        r.newest ? `Oldest newest day: ${r.newest.bank}, ${r.newest.day}.` : '',
        r.problems.length ? `Not current: ${short(r.problems.join('; '), 300)}.` : '',
      ].filter(Boolean).join(' ');
      return { detail, fresh: !r.problems.length, recorded: r.recorded, changed: r.recorded > 0, fetchedAt: r.fetchedAt, newest: r.newest?.day };
    },
  });
  startTenYear();
}
/** How old the newest day of the market and policy-rate sources may be before the Data page calls them
 *  frozen: the Bank of Canada's series and the Bank of England's and Bank of Canada's curves run two
 *  business days behind (on Tuesday 1 Dec 2026 their newest day was Friday 27 Nov), so over Christmas or
 *  Easter their newest day is about seven days old (23 Dec on 30 Dec 2026). Nine days leaves no false alarm. */
export const NEWEST_DAYS = { markets: 9, policyRates: 9 };
/** The monthly 10-year yields (OECD via FRED, ECB) kept current by a daily job, which also says which
 *  countries FRED has no series for (tested monthly; server/markets.ts). */
function startTenYear() {
  registerJob({
    id: 'ten-year-yields', label: '10-year government bond yields, monthly averages (OECD via FRED, ECB)', group: 'markets', everyMs: 24 * HOUR, firstDelayMs: 150_000,
    sourceIds: ['oecd-mei', 'ecb-irs'], expectNewestDays: 100,
    rhythm: 'monthly averages, a few weeks after each month ends; which countries FRED carries is tested once a month',
    run: async (ctx) => {
      const b = await tenYearBoard({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
      const vals = Object.values(b.data);
      const newestOf = (src: string) => vals.filter((v) => v.sourceId === src).map((v) => v.date).sort().at(-1);
      const oecd = newestOf('oecd-mei'), ecb = newestOf('ecb-irs');
      const oldest = [oecd && { what: 'OECD via FRED', day: oecd }, ecb && { what: 'ECB', day: ecb }].filter(Boolean).sort((x: any, y: any) => x.day.localeCompare(y.day))[0] as { what: string; day: string } | undefined;
      const miss = b.noSeries;
      const detail = [
        `${vals.length} countries: ${vals.filter((v) => v.frequency === 'daily').length} daily official closes, ${vals.filter((v) => v.frequency === 'monthly').length} monthly averages (OECD to ${oecd || '—'}, ECB to ${ecb || '—'}).`,
        oldest ? `Oldest newest month: ${oldest.what}, ${oldest.day}.` : '',
        miss?.countries.length ? `FRED has no OECD 10-year yield from the last 14 months for ${miss.countries.join(', ')} (tested ${miss.checkedAt.slice(0, 10)}; tested again each month; EU members are covered by the ECB).` : '',
        b.errors.length ? `Not read: ${short(b.errors.join('; '), 240)}.` : '',
      ].filter(Boolean).join(' ');
      const stale = !!b.sources.oecd?.stale || !!b.sources.ecb?.stale;
      return { detail, fresh: !b.errors.length && !stale, fetchedAt: [b.sources.oecd?.fetchedAt, b.sources.ecb?.fetchedAt].filter(Boolean).sort()[0], newest: oldest?.day };
    },
  });
}
export const _test = { tally: () => tally, resetSymbols: () => { symbols = null; pegs = null; } };
