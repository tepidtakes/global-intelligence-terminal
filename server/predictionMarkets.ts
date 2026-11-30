// Prediction markets for elections: Polymarket (Gamma API) and Kalshi (CFTC-regulated exchange),
// both public, no key. A contract's price is what traders pay for "this candidate wins": read
// it as the market-implied probability, not as a poll or a forecast by this terminal.
// Markets are matched to election profiles by place (country / US state / city), office,
// timing and candidate names; anything that does not match clearly is left out.
// Kept current by two jobs: 'market-lists' reads both platforms' open election and politics markets
// every 6 hours, page after page to the end (with a cap, said when reached); 'prediction-markets'
// reads again, every 15 minutes, the prices of the markets matched to elections within 120 days, and
// records an 'odds' change when the favourite changes or a candidate moves by 10 points or more.
import { cached, fetchJson, nameProvider, requireRows, type CacheOpts } from './cache.js';
import { getEntity, relsOfType, normName, listByType } from './graph.js';
import { getTagger } from './newsroom.js';
import type { Entity } from '../shared/types.js';
import { registerJob, type JobContext } from './schedule.js';
import { kvGet, kvSet, recordChange, registerChangeKind, lateChange } from './changes.js';

nameProvider('pm', 'Prediction markets (Polymarket, Kalshi)');
registerChangeKind('odds', 'Election odds shifts (prediction markets)', '🎲');

export interface MarketOutcome { name: string; probability: number; volume?: number; }
export interface PredictionMarket {
  platform: 'polymarket' | 'kalshi'; id: string; title: string; subtitle?: string; url: string;
  closes?: string; volume?: number; liquidity?: number; outcomes: MarketOutcome[]; updatedAt?: string;
  /** What `volume` counts: US dollars traded (Polymarket) or contracts traded (Kalshi, each paying $1). */
  volumeUnit?: 'USD' | 'contracts';
}
export const PLATFORM: Record<PredictionMarket['platform'], { name: string; sourceId: string; note: string }> = {
  polymarket: { name: 'Polymarket', sourceId: 'polymarket', note: 'Crypto-settled prediction market; prices in US$ per $1 payout.' },
  kalshi: { name: 'Kalshi', sourceId: 'kalshi', note: 'CFTC-regulated US exchange; prices in cents per $1 payout.' },
};

const BROWSER = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' };
const f = (v: any) => (v == null || v === '' ? undefined : Number(v));
const jsonArr = (v: any): any[] => { if (Array.isArray(v)) return v; try { return JSON.parse(v); } catch { return []; } };
/** Mid-price when the spread is tight, else the last trade. */
const priceOf = (bid?: number, ask?: number, last?: number) => (bid != null && ask != null && bid > 0 && ask > 0 && ask - bid <= 0.1 ? (bid + ask) / 2 : last);

// ───────────────────────── Normalisation ─────────────────────────
export function normalizePolymarket(events: any[]): PredictionMarket[] {
  const out: PredictionMarket[] = [];
  for (const ev of events || []) {
    if (ev.closed || ev.archived) continue;
    const outcomes: MarketOutcome[] = [];
    for (const m of ev.markets || []) {
      if (m.closed || m.active === false) continue;
      const names = jsonArr(m.outcomes).map(String); const prices = jsonArr(m.outcomePrices).map(Number);
      if (names.length === 2 && /^yes$/i.test(names[0])) {
        const p = priceOf(f(m.bestBid), f(m.bestAsk), prices[0] ?? f(m.lastTradePrice));
        if (p != null && Number.isFinite(p)) outcomes.push({ name: String(m.groupItemTitle || m.question || ev.title).trim(), probability: p, volume: f(m.volumeNum ?? m.volume) });
      } else names.forEach((n, i) => { if (Number.isFinite(prices[i])) outcomes.push({ name: n, probability: prices[i], volume: f(m.volumeNum ?? m.volume) }); });
    }
    if (!outcomes.length) continue;
    out.push({ platform: 'polymarket', id: String(ev.id), title: String(ev.title || ''), url: `https://polymarket.com/event/${ev.slug}`, closes: ev.endDate, volume: f(ev.volume), volumeUnit: 'USD', liquidity: f(ev.liquidity), updatedAt: ev.updatedAt, outcomes: outcomes.sort((a, b) => b.probability - a.probability) });
  }
  return out;
}

export function normalizeKalshi(events: any[]): PredictionMarket[] {
  const out: PredictionMarket[] = [];
  for (const ev of events || []) {
    if (ev.category && !/election|politic/i.test(ev.category)) continue;
    const outcomes: MarketOutcome[] = []; let volume = 0; let closes: string | undefined;
    for (const m of ev.markets || []) {
      if (m.status && !/active|open|initialized/i.test(m.status)) continue;
      const cents = (k: string) => (m[`${k}_dollars`] != null ? Number(m[`${k}_dollars`]) : f(m[k]) != null ? f(m[k])! / 100 : undefined);
      const p = priceOf(cents('yes_bid'), cents('yes_ask'), cents('last_price'));
      if (p == null || !Number.isFinite(p)) continue;
      // Kalshi now reports volume as a fixed-point string of contracts (volume_fp); older responses had volume.
      const traded = f(m.volume_fp) ?? f(m.volume);
      outcomes.push({ name: String(m.yes_sub_title || m.subtitle || m.title || '').trim(), probability: p, volume: traded });
      volume += traded || 0;
      if (m.close_time && (!closes || m.close_time > closes)) closes = m.close_time;
    }
    if (!outcomes.length) continue;
    out.push({ platform: 'kalshi', id: String(ev.event_ticker), title: String(ev.title || ''), subtitle: ev.sub_title || undefined, url: `https://kalshi.com/markets/${String(ev.series_ticker || ev.event_ticker).toLowerCase()}`, closes, volume, volumeUnit: 'contracts', outcomes: outcomes.sort((a, b) => b.probability - a.probability) });
  }
  return out;
}

// ───────────────────────── Fetching ─────────────────────────
// Polymarket's Gamma API serves at most 100 events a page (a page asked for 200 has 100), so a page
// of 100 means more may follow; Kalshi pages by cursor. Each list is read to the end, up to a cap.
export const PM_LIMIT = 100, PM_MAX_PAGES = 20, KALSHI_MAX_PAGES = 40;
const PM_TAGS = ['elections', 'world-elections', 'politics'];
const LIST_TTL = 6 * 3600;
export interface MarketList { markets: PredictionMarket[]; truncated: boolean; pages: number; events: number; }
type Get = (url: string) => Promise<any>;
const get: Get = (url) => fetchJson(url, BROWSER, 30000);
/** Every open Polymarket event under the election and politics tags, page after page until a page has
 *  fewer than 100, at most 20 pages a tag (`truncated` when a tag reached it). */
export async function readPolymarket(fetchPage: Get = get): Promise<MarketList> {
  // Each page is reduced to its markets as it arrives: a page of 100 events is about 13 MB of JSON.
  const markets: PredictionMarket[] = []; const seen = new Set<string>(); let truncated = false, pages = 0;
  for (const tag of PM_TAGS) {
    for (let i = 0; ; i++) {
      if (i >= PM_MAX_PAGES) { truncated = true; break; }
      const page = await fetchPage(`https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=${tag}&limit=${PM_LIMIT}&offset=${i * PM_LIMIT}&order=volume&ascending=false`);
      pages++;
      if (!Array.isArray(page) || !page.length) break;
      const fresh = page.filter((e: any) => !seen.has(String(e.id)) && seen.add(String(e.id)));
      markets.push(...normalizePolymarket(fresh));
      if (page.length < PM_LIMIT) break;
    }
  }
  return { markets: requireRows(markets, 1, 'Polymarket election markets'), truncated, pages, events: seen.size };
}
/** Every open Kalshi event with its markets, cursor after cursor until none is left, at most 40 pages
 *  (`truncated` when reached). Election and politics events only are kept. */
export async function readKalshi(fetchPage: Get = get): Promise<MarketList> {
  const markets: PredictionMarket[] = []; let cursor = '', pages = 0, truncated = false, events = 0;
  do {
    if (pages >= KALSHI_MAX_PAGES) { truncated = true; break; }
    const j = await fetchPage(`https://api.elections.kalshi.com/trade-api/v2/events?status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    pages++;
    events += (j?.events || []).length;
    markets.push(...normalizeKalshi(j?.events || []));
    cursor = j?.cursor || '';
  } while (cursor);
  return { markets: requireRows(markets, 1, 'Kalshi election markets'), truncated, pages, events };
}
async function polymarket(opts: CacheOpts = {}, ttl = LIST_TTL) { return cached('pm:polymarket:lists:v2', ttl, () => readPolymarket(), opts); }
async function kalshi(opts: CacheOpts = {}, ttl = LIST_TTL) { return cached('pm:kalshi:lists:v2', ttl, () => readKalshi(), opts); }

/** Prices read again by id for the markets that matter now (elections within 120 days). */
export async function pricesById(list: { platform: PredictionMarket['platform']; id: string }[], fetchPage: Get = get) {
  const out: PredictionMarket[] = [];
  const poly = list.filter((m) => m.platform === 'polymarket').map((m) => m.id), kal = list.filter((m) => m.platform === 'kalshi').map((m) => m.id);
  for (let i = 0; i < poly.length; i += 20) {
    const page = await fetchPage(`https://gamma-api.polymarket.com/events?${poly.slice(i, i + 20).map((id) => `id=${encodeURIComponent(id)}`).join('&')}`);
    out.push(...normalizePolymarket(Array.isArray(page) ? page : []));
  }
  for (const t of kal) {
    const j = await fetchPage(`https://api.elections.kalshi.com/trade-api/v2/events/${encodeURIComponent(t)}?with_nested_markets=true`);
    if (j?.event) out.push(...normalizeKalshi([{ ...j.event, markets: j.event.markets || j.markets || [] }]));
  }
  return out;
}
/** The latest prices of watched markets (by platform and id), and when they were read. */
const fresh = new Map<string, PredictionMarket>(); let pricesAt: string | undefined;
const mkey = (m: { platform: string; id: string }) => `${m.platform}:${m.id}`;

export type MarketStatus = Record<string, { ok: boolean; count?: number; fetchedAt?: string; stale?: boolean; error?: string; truncated?: boolean; pages?: number; pricesAt?: string; watched?: number }>;
/** Both lists as last read, with the watched markets' newer prices. `opts`/`ttl` from the jobs; a page
 *  takes what is held (served at once while a refresh runs). */
export async function allMarkets(opts: CacheOpts = {}, ttl = LIST_TTL) {
  const [p, k] = await Promise.allSettled([polymarket(opts, ttl), kalshi(opts, ttl)]);
  const markets: PredictionMarket[] = []; const status: MarketStatus = {};
  for (const [name, r] of [['polymarket', p], ['kalshi', k]] as const) {
    if (r.status === 'fulfilled') {
      const list = r.value.data.markets.map((m) => fresh.get(mkey(m)) || m);
      markets.push(...list);
      const watched = list.filter((m) => fresh.has(mkey(m))).length;
      status[name] = { ok: true, count: list.length, fetchedAt: r.value.fetchedAt, stale: r.value.stale, truncated: r.value.data.truncated, pages: r.value.data.pages, ...(watched ? { pricesAt, watched } : {}) };
    } else status[name] = { ok: false, error: String(r.reason?.message || r.reason).slice(0, 160) };
  }
  return { markets, status };
}

// ───────────────────────── Matching markets to elections ─────────────────────────
const OFFICE: [string, RegExp][] = [
  ['president', /\bpresiden(t|cy|tial)\b/i],
  ['legislature', /\b(parliament(ary)?|general election|legislative|lower house|house of (representatives|commons)|\bhouse\b|assembly|bundestag|diet|duma|knesset|congress|midterms?|seats|majority|prime minister|premier|chancellor)\b/i],
  ['senate', /\bsenate\b/i],
  ['governor', /\b(governor|gubernatorial)\b/i],
  ['mayor', /\b(mayor(al)?|municipal)\b/i],
];
export const officeClasses = (text: string) => new Set(OFFICE.filter(([, re]) => re.test(text)).map(([k]) => k));
const ELECTION_WORDS = /\b(elect(ion|ed)?|win(ner|s)?|vote|race|nominee|primary|runoff|seats|majority|control|next (president|prime minister|chancellor|governor|mayor)|become)\b/i;
const surname = (n?: string) => (n ? normName(n.replace(/\s*\(.*\)$/, '')).split(' ').filter((w) => w.length > 2).at(-1) : undefined);

export interface Contender { name?: string; party?: string; personId?: string; }
const tagMemo = new Map<string, { text: string; tags: string[] }>();
function tagsFor(key: string, text: string) {
  const hit = tagMemo.get(key);
  if (hit && hit.text === text) return hit.tags;
  const tags = getTagger().tag(text).map((t) => t.id);
  if (tagMemo.size > 20000) tagMemo.clear();
  tagMemo.set(key, { text, tags });
  return tags;
}
export const clearMarketTags = () => tagMemo.clear();
/** Score one market against one election; undefined = not about this election. */
export function scoreMarket(m: PredictionMarket, e: { place?: Entity; officeText: string; date: string; endDate?: string; contenders: Contender[] }) {
  const text = `${m.title} ${m.subtitle || ''}`;
  if (!ELECTION_WORDS.test(text) && !m.outcomes.some((o) => e.contenders.some((c) => surname(c.name) && normName(o.name).includes(surname(c.name)!)))) return undefined;
  const place = e.place; if (!place) return undefined;
  const tags = tagsFor(m.platform + m.id, text);
  let placeOk = false;
  if (place.type === 'city') placeOk = new RegExp(`\\b${place.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/,.*$/, '')}\\b`, 'i').test(text);
  else placeOk = tags.includes(place.id);
  // US-wide contests ("Which party wins the House?") rarely name the country.
  if (!placeOk && place.id === 'country:USA' && /\b(house|senate|congress|midterms?|electoral college)\b/i.test(text) && !tags.some((t) => t.startsWith('state:') || (t.startsWith('country:') && t !== 'country:USA'))) placeOk = true;
  if (!placeOk) return undefined;
  // A national election should not pick up a state race in the same country, and vice versa.
  if (place.type === 'country' && tags.some((t) => t.startsWith('state:')) && place.id === 'country:USA') return undefined;
  const mo = officeClasses(text), eo = officeClasses(e.officeText);
  if (mo.size && eo.size && ![...mo].some((k) => eo.has(k))) return undefined;
  const end = e.endDate || e.date;
  const year = end.slice(0, 4);
  const closesOk = !m.closes || (m.closes.slice(0, 10) >= new Date(Date.parse(end) - 15 * 86400_000).toISOString().slice(0, 10) && m.closes.slice(0, 10) <= new Date(Date.parse(end) + 200 * 86400_000).toISOString().slice(0, 10));
  const yearInTitle = new RegExp(`\\b${year}\\b`).test(text);
  const otherYear = /\b(20\d\d)\b/.exec(text)?.[1];
  if (otherYear && otherYear !== year) return undefined;
  if (!closesOk && !yearInTitle) return undefined;
  const nameHits = m.outcomes.filter((o) => contenderFor(o.name, e.contenders) >= 0).length;
  return 2 + (mo.size && eo.size ? 2 : 0) + (yearInTitle ? 1 : 0) + Math.min(3, nameHits);
}

/** Which contender an outcome refers to (by surname, or by party for party-level markets). */
export function contenderFor(outcome: string, contenders: Contender[]) {
  const o = normName(outcome);
  // "Democratic" ↔ "Democratic Party", "Republicans" ↔ "Republican Party".
  const core = (p: string) => normName(p).replace(/\b(the|party|of)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const oc = core(outcome).replace(/s$/, '');
  return contenders.findIndex((c) => (surname(c.name) && new RegExp(`\\b${surname(c.name)}\\b`).test(o)) || (!!c.party && oc.length >= 3 && (core(c.party) === oc || core(c.party).startsWith(oc) || oc.startsWith(core(c.party)))));
}

export function electionMatchInput(e: Entity) {
  const place = relsOfType(e.id, 'affects', 'out').map((r) => getEntity(r.to)).filter(Boolean)
    .sort((a, b) => ({ city: 0, state: 1, country: 2 } as any)[a!.type] - ({ city: 0, state: 1, country: 2 } as any)[b!.type])[0];
  return {
    place: place || undefined, officeText: `${e.attrs?.office || ''} ${e.name} ${e.attrs?.election?.title || ''}`, date: String(e.attrs?.date || ''), endDate: e.attrs?.endDate,
    contenders: (e.attrs?.election?.contenders || []) as Contender[],
  };
}

/** Markets for one election, with a per-candidate summary across platforms. */
export function marketsForElection(e: Entity, markets: PredictionMarket[]) {
  const input = electionMatchInput(e);
  if (!input.date) return { markets: [], candidates: [] };
  const matched = markets.map((m) => ({ m, score: scoreMarket(m, input) })).filter((x) => x.score != null).sort((a, b) => b.score! - a.score! || (b.m.volume || 0) - (a.m.volume || 0)).slice(0, 8);
  // Per-candidate: each platform's best-matching market price; combined = volume-weighted mean.
  const per = new Map<string, { name: string; personId?: string; party?: string; prices: { platform: string; probability: number; volume?: number; url: string; market: string }[] }>();
  for (const { m } of matched) {
    const seenPlatform = new Set<string>();
    for (const o of m.outcomes) {
      const i = contenderFor(o.name, input.contenders);
      const key = i >= 0 ? `c${i}` : `o:${normName(o.name)}`;
      const c = i >= 0 ? input.contenders[i] : undefined;
      const row = per.get(key) || per.set(key, { name: c?.name || c?.party || o.name, personId: c?.personId, party: c?.party, prices: [] }).get(key)!;
      if (row.prices.some((p) => p.platform === m.platform) || seenPlatform.has(`${m.platform}|${key}`)) continue;
      seenPlatform.add(`${m.platform}|${key}`);
      row.prices.push({ platform: m.platform, probability: o.probability, volume: o.volume ?? m.volume, url: m.url, market: m.title });
    }
  }
  const candidates = [...per.values()].map((r) => {
    // Weights: dollars traded on Polymarket, contracts traded on Kalshi (each contract pays $1, so a contract
    // counts as $1 of notional). Without volume a price still counts, at the smallest weight.
    const w = r.prices.map((p) => Math.max(1, p.volume || 1));
    const combined = r.prices.reduce((s, p, i) => s + p.probability * w[i], 0) / w.reduce((a, b) => a + b, 0);
    return { ...r, combined, platforms: r.prices.length };
  }).filter((r) => r.combined >= 0.005).sort((a, b) => b.combined - a.combined).slice(0, 12);
  // Thin: under 25,000 traded (dollars on Polymarket; contracts on Kalshi, $1 of notional each).
  return { markets: matched.map(({ m, score }) => ({ ...m, score, thin: (m.volume || 0) < 25_000 })), candidates };
}

// ───────────────────────── Odds changes ─────────────────────────
// Per election, the odds last announced (or first seen) are kept: a new favourite leading by at least
// 2 points, or a candidate 10 points or more away from that state, is recorded once and becomes the
// new reference. The first sight of an election is a silent baseline.
const ODDS_KV = 'odds:state';
const WINDOW_DAYS = 120;
export interface OddsState { fav: string; favName: string; probs: Record<string, number>; names: Record<string, string>; at: string; }
type Cand = { name: string; combined: number; personId?: string; prices: { platform: string; url: string; market: string }[] };
const pct = (p: number) => `${Math.round(p * 100)}%`;
const slug = (s: string) => normName(s).replace(/\s+/g, '-').slice(0, 40);
export function oddsChange(e: Entity, cands: Cand[], prev: OddsState | undefined, at: string): { change?: import('./changes.js').Change; next: OddsState } {
  const now: OddsState = { fav: cands[0] ? normName(cands[0].name) : '', favName: cands[0]?.name || '', probs: Object.fromEntries(cands.map((c) => [normName(c.name), c.combined])), names: Object.fromEntries(cands.map((c) => [normName(c.name), c.name])), at };
  if (!prev || !cands.length) return { next: prev && !cands.length ? prev : now };
  const lead = cands[0]; const k = normName(lead.name);
  const oldNow = now.probs[prev.fav] ?? 0;
  const favChanged = k !== prev.fav && lead.combined - oldNow >= 0.02;
  const moves = cands.map((c) => ({ c, from: prev.probs[normName(c.name)] })).filter((x) => x.from != null && Math.abs(x.c.combined - x.from) >= 0.10).sort((a, b) => Math.abs(b.c.combined - b.from!) - Math.abs(a.c.combined - a.from!));
  if (!favChanged && !moves.length) {
    // Nothing to announce: the reference stays, and candidates seen for the first time join it.
    const add = cands.filter((c) => prev.probs[normName(c.name)] == null);
    return { next: add.length ? { ...prev, probs: { ...prev.probs, ...Object.fromEntries(add.map((c) => [normName(c.name), c.combined])) }, names: { ...prev.names, ...Object.fromEntries(add.map((c) => [normName(c.name), c.name])) } } : prev };
  }
  const place = relsOfType(e.id, 'affects', 'out').map((r) => r.to)[0];
  const main = (favChanged ? lead : moves[0].c).prices[0];
  const platforms = [...new Set(cands.flatMap((c) => c.prices.map((p) => p.platform)))].map((p) => PLATFORM[p as PredictionMarket['platform']]?.name || p).join(' and ');
  const others = moves.filter((m) => !favChanged || m.c !== lead).slice(0, 3).map((m) => `${m.c.name} ${pct(m.from!)} → ${pct(m.c.combined)}`);
  const who = favChanged ? lead : moves[0].c; const day = at.slice(0, 10);
  const title = favChanged
    ? `${e.name}: ${lead.name} now the prediction-market favourite (${pct(lead.combined)}, ahead of ${prev.names[prev.fav] || prev.favName} at ${pct(oldNow)})`
    : `${e.name}: ${who.name} moved from ${pct(moves[0].from!)} to ${pct(who.combined)} on prediction markets`;
  const change = {
    key: `odds:${e.id}:${favChanged ? 'fav' : 'move'}:${slug(who.name)}:${day}`, kind: 'odds', grp: `odds:${e.id}`, magnitude: Math.round(Math.abs(who.combined - (favChanged ? (prev.probs[k] ?? 0) : moves[0].from!)) * 100),
    entityIds: [e.id, ...(place ? [place] : []), ...(who.personId ? [who.personId] : [])], title,
    detail: `Traders’ prices on ${platforms}, volume-weighted across platforms, read ${at.slice(0, 16).replace('T', ' ')} UTC; compared with ${prev.at.slice(0, 16).replace('T', ' ')} UTC.${others.length ? ` Also: ${others.join('; ')}.` : ''} Prices are bets, not polls or forecasts.`,
    url: main?.url, sourceId: (main?.platform as string) || 'polymarket', quality: 'live' as const, importance: 5, at,
  };
  return { change, next: now };
}

/** Elections within 120 days (not over yet). */
export function electionsAhead(day = new Date().toISOString().slice(0, 10)) {
  const until = new Date(Date.parse(`${day}T00:00:00Z`) + WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  return listByType('event').filter((e) => e.attrs?.category === 'election' && String(e.attrs?.endDate || e.attrs?.date || '') >= day && String(e.attrs?.date || '') <= until);
}
/** The 15-minute run: read again the prices of markets matched to elections within 120 days, then
 *  compare each election's odds with its reference. */
export async function refreshOdds(ctx?: JobContext, read: Get = get) {
  const lists = await allMarkets({}, 7 * 86400); // the lists as held: the market-lists job refreshes them
  const ahead = electionsAhead();
  const watched = new Map<string, { platform: PredictionMarket['platform']; id: string }>();
  for (const e of ahead) for (const m of marketsForElection(e, lists.markets).markets) watched.set(mkey(m), { platform: m.platform, id: m.id });
  let problem: string | undefined; const at = new Date().toISOString();
  if (watched.size) {
    try { const got = await pricesById([...watched.values()], read); for (const m of got) fresh.set(mkey(m), { ...m, updatedAt: at }); pricesAt = at; }
    catch (e: any) { problem = `prices not read: ${String(e?.message || e).slice(0, 120)}`; }
  }
  for (const k of [...fresh.keys()]) if (!watched.has(k)) fresh.delete(k);
  const markets = lists.markets.map((m) => fresh.get(mkey(m)) || m);
  const state = kvGet<Record<string, OddsState>>(ODDS_KV, {});
  let recorded = 0; const next: Record<string, OddsState> = {};
  for (const e of ahead) {
    const r = marketsForElection(e, markets);
    if (!r.candidates.length) { if (state[e.id]) next[e.id] = state[e.id]; continue; }
    if (problem && !pricesAt) { if (state[e.id]) next[e.id] = state[e.id]; continue; } // never compare against prices not read
    const o = oddsChange(e, r.candidates as Cand[], state[e.id], pricesAt || at);
    next[e.id] = o.next;
    if (o.change && recordChange(ctx && (ctx.reason === 'catch-up' || ctx.gapMs > 0) && ctx.lastSuccessAt ? lateChange(o.change, ctx.lastSuccessAt) : o.change)) recorded++;
  }
  kvSet(ODDS_KV, next);
  const listNote = Object.entries(lists.status).map(([k, s]) => `${PLATFORM[k as PredictionMarket['platform']].name} ${s.ok ? `${s.count} markets${s.truncated ? ' (list cut at its page cap)' : ''}${s.stale ? ' (older list)' : ''}` : 'list unavailable'}`).join(', ');
  return { detail: `${ahead.length} elections within ${WINDOW_DAYS} days, ${watched.size} matched markets${pricesAt === at ? ' re-read' : ''}; ${listNote}${recorded ? `; ${recorded} odds change${recorded === 1 ? '' : 's'} recorded` : ''}${problem ? `; ${problem}` : ''}`,
    fresh: !problem, fetchedAt: watched.size ? pricesAt : Object.values(lists.status).map((s) => s.fetchedAt).filter((x): x is string => !!x).sort()[0], recorded, changed: recorded > 0, counts: { elections: ahead.length, watched: watched.size } };
}

export function startPredictionMarkets() {
  registerJob({
    id: 'market-lists', label: 'Prediction-market lists (Polymarket, Kalshi)', group: 'politics', everyMs: 6 * 3600_000, firstDelayMs: 90_000, sourceIds: ['polymarket', 'kalshi'],
    rhythm: 'markets open and close any day: every open election and politics market, read every 6 hours',
    run: async (ctx) => {
      const r = await allMarkets({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
      const st = Object.entries(r.status);
      const bad = st.filter(([, s]) => !s.ok || s.stale).map(([k, s]) => `${PLATFORM[k as PredictionMarket['platform']].name} ${s.ok ? `on its copy of ${s.fetchedAt?.slice(0, 16).replace('T', ' ')} UTC` : `unavailable (${s.error})`}`);
      return { detail: `${st.map(([k, s]) => `${PLATFORM[k as PredictionMarket['platform']].name}: ${s.ok ? `${s.count} markets from ${s.pages} page${s.pages === 1 ? '' : 's'}${s.truncated ? `, cut at the cap of ${k === 'kalshi' ? KALSHI_MAX_PAGES : PM_MAX_PAGES} pages${k === 'kalshi' ? '' : ' a tag'}` : ''}` : 'unavailable'}`).join('; ')}${bad.length ? ` — ${bad.join('; ')}` : ''}`,
        fresh: !bad.length, fetchedAt: st.map(([, s]) => s.fetchedAt).filter((x): x is string => !!x).sort()[0], counts: Object.fromEntries(st.map(([k, s]) => [k, s.count || 0])) };
    },
  });
  registerJob({
    id: 'prediction-markets', label: 'Election odds (prediction markets within 120 days)', group: 'politics', everyMs: 15 * 60_000, firstDelayMs: 4 * 60_000, sourceIds: ['polymarket', 'kalshi'],
    rhythm: 'traded continuously: prices of markets matched to elections within 120 days, every 15 minutes',
    run: (ctx) => refreshOdds(ctx),
  });
}
