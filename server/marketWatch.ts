// Market producers for the change feed (and so for alerts):
//   • daily price moves of watched companies and commodities (Yahoo, delayed);
//   • currency moves against the dollar for watched countries;
//   • daily 10-year yield moves where an official daily close exists (US, Canada, Japan, UK);
//   • the BIS's latest policy rates, kept for the calendar's decision results (each move itself is a
//     change recorded by the central-bank job in server/centralBanks.ts, dated by the day it took effect).
// A move is recorded once per threshold it crosses (e.g. 2 %, 3 %, 5 % …); each rule picks the
// threshold it asked for, and views show only the largest version of the same move.
import { getEntity, listByType, geoChain, stub } from './graph.js';
import { getQuote } from './providers.js';
import { fxFor, yieldCurve, policyRates, EURO_AREA, mapLimit, currencyUsers } from './markets.js';
import { recordChange, kvGet, kvSet } from './changes.js';
import { allWatchedEntities, BUCKETS } from './alerts.js';
import { registerJob } from './schedule.js';

const DAILY_YIELD = ['USA', 'CAN', 'JPN', 'GBR'];
const fmtPct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;

/** What the last check could and could not read (for the scheduler's fresh flag and the Data page). */
let tally = { asked: 0, failed: 0, ratesFailed: false };
export async function checkMarkets() {
  tally = { asked: 0, failed: 0, ratesFailed: false };
  const { entities: watched, places } = allWatchedEntities();
  // Companies and commodities located in watched places count as watched for price moves.
  if (places.size) for (const c of listByType('company')) if (geoChain(c.id).some((p) => places.has(p))) watched.add(c.id);
  const priceIds = [...watched].filter((id) => getEntity(id)?.attrs?.quoteSymbol).slice(0, 80);
  let recorded = 0;
  await mapLimit(priceIds, 4, async (id) => {
    const e = getEntity(id)!; const sym = e.attrs!.quoteSymbol as string;
    tally.asked++;
    try {
      const q = await getQuote(sym, '1mo');
      if (q.stale) tally.failed++;
      if (q.changePct == null || q.stale) return;
      const abs = Math.abs(q.changePct); const day = q.marketTime.slice(0, 10); const dir = q.changePct > 0 ? 'up' : 'down';
      for (const b of BUCKETS.market) if (abs >= b && recordChange({
        key: `mkt:${sym}:${day}:${dir}:${b}`, grp: `mkt:${sym}:${day}`, kind: 'market', magnitude: b, entityIds: [id],
        title: `${e.name} ${q.changePct > 0 ? 'rose' : 'fell'} ${fmtPct(q.changePct)} (${day})`, detail: `${sym} closed at ${q.price.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${q.currency}. Delayed quote.`,
        sourceId: 'yahoo-finance', quality: 'delayed', importance: 3 + BUCKETS.market.indexOf(b), at: q.marketTime,
      })) recorded++;
    } catch { tally.failed++; /* quote unavailable: try next time */ }
  });
  // Currencies of watched countries.
  const users = currencyUsers();
  const codes = new Set<string>();
  for (const id of watched) { const e = getEntity(id); const code = e?.type === 'country' ? e.attrs?.currencies?.[0]?.code : undefined; if (code && code !== 'USD') codes.add(code); }
  await mapLimit([...codes].slice(0, 40), 4, async (code) => {
    tally.asked++;
    try {
      const f = await fxFor(code, '1y'); const d1 = (f?.change as any)?.d1;
      if (!f || d1 == null) return;
      const day = f.time.slice(0, 10); const abs = Math.abs(d1); const name = users.get(code)?.name || code;
      const countryIds = (users.get(code)?.countries || []).filter((c) => c.independent).map((c) => c.id);
      for (const b of BUCKETS.fx) if (abs >= b && recordChange({
        key: `fx:${code}:${day}:${d1 > 0 ? 'up' : 'down'}:${b}`, grp: `fx:${code}:${day}`, kind: 'fx', magnitude: b, entityIds: countryIds,
        title: `${name} ${d1 > 0 ? 'strengthened' : 'weakened'} ${Math.abs(d1).toFixed(1)}% against the US dollar (${day})`, detail: `${f.perUsd.toLocaleString('en-US', { maximumSignificantDigits: 5 })} ${code} per US$. Delayed quote.`,
        sourceId: 'yahoo-finance', quality: 'delayed', importance: 3 + BUCKETS.fx.indexOf(b), at: f.time,
      })) recorded++;
    } catch { tally.failed++; /* next time */ }
  });
  // Daily 10-year yields.
  for (const iso of DAILY_YIELD) {
    if (!watched.has(`country:${iso}`)) continue;
    try {
      const c = await yieldCurve(iso);
      const a = c?.latest.points.find((p) => p.years === 10)?.value, b0 = c?.previous?.points.find((p) => p.years === 10)?.value;
      if (!c || a == null || b0 == null) continue;
      const bp = Math.round((a - b0) * 100); const abs = Math.abs(bp);
      for (const b of BUCKETS.yield) if (abs >= b && recordChange({
        key: `y10:${iso}:${c.latest.date}:${bp > 0 ? 'up' : 'down'}:${b}`, grp: `y10:${iso}:${c.latest.date}`, kind: 'yield', magnitude: b, entityIds: [`country:${iso}`],
        title: `${stub(`country:${iso}`)?.name} 10-year yield ${bp > 0 ? 'up' : 'down'} ${abs} bp to ${a.toFixed(2)}% (${c.latest.date})`, detail: c.name,
        sourceId: c.sourceId, quality: 'official', importance: 4 + BUCKETS.yield.indexOf(b), at: `${c.latest.date}T21:00:00Z`,
      })) recorded++;
    } catch { /* next time */ }
  }
  recorded += await checkPolicyRates();
  return recorded;
}

/** The BIS's latest reading of each area, kept as rates:last and in a short history (rates:hist, which
 *  the calendar's decision results compare before and after a meeting). Each move becomes a change in
 *  the central-bank job (recordRateMoves in server/centralBanks.ts), from the BIS daily series, keyed
 *  rate:<ISO3 or XM>:<the day the new rate applies>:<rate>: so every move is announced once, with its
 *  own day, including two made while the terminal was off. */
export async function checkPolicyRates() {
  let r; try { r = await policyRates(); } catch { tally.ratesFailed = true; return 0; }
  const prev = kvGet<Record<string, { value: number; date: string }> | null>('rates:last', null);
  const snap: Record<string, { value: number; date: string }> = {};
  let recorded = 0; const seenArea = new Set<string>();
  for (const [iso, v] of Object.entries(r.data)) {
    const area = v.area === 'XM' ? 'XM' : iso;
    if (seenArea.has(area)) continue; seenArea.add(area);
    snap[area] = { value: v.value, date: v.date };
    // Keep a short history of rates per area (calendar results compare before and after a meeting).
    const hk = `rates:hist:${area}`; const hist = kvGet<{ date: string; value: number }[]>(hk, []);
    if (!hist.length || hist[hist.length - 1].value !== v.value) kvSet(hk, [...hist, { date: v.date, value: v.value }].slice(-40));
  }
  kvSet('rates:last', { ...(prev || {}), ...snap });
  return recorded;
}

export function startMarketWatch() {
  // Nothing is published here: a move that crosses a threshold enters the change feed, and changed
  // quotes are announced by the cache, each when it happens. Delayed quotes move all trading day.
  registerJob({
    id: 'market-watch', label: 'Price, currency and yield moves; latest policy rates for the calendar', group: 'markets', everyMs: 10 * 60_000, firstDelayMs: 60_000, sourceIds: ['yahoo-finance', 'bis-policy'],
    // Each policy-rate move itself is recorded by the central-bank job (server/centralBanks.ts).
    rhythm: 'delayed quotes through each trading day; the BIS’s latest policy rates, for the calendar’s decision results',
    run: async () => {
      const recorded = await checkMarkets();
      const t = tally;
      return { detail: `${t.asked} prices and currencies checked${t.failed ? ` (${t.failed} not read)` : ''}${t.ratesFailed ? '; policy rates not read' : ''}; ${recorded} move${recorded === 1 ? '' : 's'} recorded`,
        fresh: !t.ratesFailed && t.failed <= t.asked / 10, recorded, changed: recorded > 0, counts: { checked: t.asked, failed: t.failed } };
    },
  });
}
