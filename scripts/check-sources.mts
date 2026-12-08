// The background jobs against the real sources, on demand.
//   npm run check:sources                    list every job (offline): group, cadence, sources; and check
//                                            that every source a job names is in the source list
//   npm run check:sources -- hazards news    run those jobs once against the real sources and print what
//                                            each found: state, detail, newest data, retrieval time, counts
//   npm run check:sources -- light           every job except the heavy ones (large downloads, slow or
//                                            rate-limited sources); `all` runs every job
// Uses a fresh temporary data folder unless TERMINAL_DATA_DIR is set, so a run starts from no cache.
// Behind a proxy, set NODE_USE_ENV_PROXY=1 (Node.js uses HTTPS_PROXY for its requests only then).
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const args = process.argv.slice(2).filter((a) => a !== '--');
const temp = !process.env.TERMINAL_DATA_DIR;
if (temp) process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-sources-check-'));
if (!args.length) globalThis.fetch = (async (u: any) => { throw new Error(`offline listing: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);

const SC = await imp('server/schedule.ts');
const C = await imp('server/data/curated.ts');
// Every module that registers a job, as server/index.ts loads them (without starting the server).
const A = await imp('server/augment.ts'); A.startLiveData();
(await imp('server/newsroom.ts')).startNews();
(await imp('server/elections.ts')).startElectionDetails();
(await imp('server/marketWatch.ts')).startMarketWatch();
(await imp('server/econCalendar.ts')).startCalendar();
(await imp('server/sanctions.ts')).startSanctions();
(await imp('server/tariffs.ts')).startTariffs();
(await imp('server/budgets.ts')).startBudgets();
(await imp('server/reserves.ts')).startReserves();
(await imp('server/hazards.ts')).startHazards();
(await imp('server/travelAdvice.ts')).startTravelAdvice();
(await imp('server/unrest.ts')).startUnrest();
(await imp('server/centralBanks.ts')).startCentralBanks();
(await imp('server/predictionMarkets.ts')).startPredictionMarkets();
await imp('server/web/curatedPolitics.ts');
(await imp('server/shipping.ts')).registerShippingRoutes({ get: () => undefined } as any);
await imp('server/alerts.ts'); await imp('server/consistency.ts');
await imp('server/today.ts');
await imp('server/web/wikidata.ts'); await imp('server/web/links.ts'); await imp('server/web/weights.ts'); await imp('server/web/catalog.ts'); await imp('server/web/events.ts'); await imp('server/agreement.ts');

/** Large downloads, slow or rate-limited sources: run only when named. */
const HEAVY = new Set(['live-data', 'sanctions', 'reserves', 'trade-web', 'indicator-catalog', 'cross-source-checks', 'wikidata-countries', 'wikidata-organizations', 'wikidata-central-banks', 'wikidata-cities', 'wikidata-companies', 'wikidata-events', 'news']);
const every = (ms: number) => (ms >= 86400_000 ? `${+(ms / 86400_000).toFixed(1)} d` : ms >= 3600_000 ? `${+(ms / 3600_000).toFixed(1)} h` : `${Math.round(ms / 60_000)} min`);
/** What the jobs are still writing (the news store, cache copies): waited for before the data folder
 *  goes or the process exits, so nothing is left half-written and a run in a kept folder is saved. */
const settle = async () => { await (await imp('server/newsroom.ts')).newsSaved(); await (await imp('server/cache.ts')).pendingWrites(); };
const jobs = SC.jobsStatus();
const known = new Set(C.SOURCES.map((s: any) => s.id));
const unknown = jobs.flatMap((j: any) => j.sourceIds.filter((id: string) => !known.has(id)).map((id: string) => `${j.id}: ${id}`));

if (!args.length) {
  console.log(`${jobs.length} background jobs (name them to run them against the real sources; "light" runs all but the heavy ones):\n`);
  for (const j of jobs) console.log(`  ${j.id.padEnd(24)} ${j.group.padEnd(11)} every ${every(j.everyMs).padEnd(8)} ${HEAVY.has(j.id) ? 'heavy ' : '      '} ${j.sourceIds.join(', ') || '(no data source)'}`);
  console.log(unknown.length ? `\n  ✗ sources named by a job but missing from the source list: ${unknown.join('; ')}` : `\n  ✓ every source a job names is in the source list (${known.size} sources)`);
  await settle();
  if (temp) fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
  process.exit(unknown.length ? 1 : 0);
}

const ids = args.includes('all') ? jobs.map((j: any) => j.id) : args.includes('light') ? jobs.map((j: any) => j.id).filter((id: string) => !HEAVY.has(id)) : args;
const missing = ids.filter((id: string) => !jobs.some((j: any) => j.id === id));
if (missing.length) { console.error(`Unknown job${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Run without arguments for the list.`); process.exit(2); }
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) console.warn('Note: a proxy is set but NODE_USE_ENV_PROXY is not: Node.js will not use the proxy for these requests.\n');
let bad = 0;
for (const id of ids) {
  const t0 = Date.now();
  const s = await SC.runJobNow(id);
  const good = s.state === 'ok';
  if (!good) bad++;
  console.log(`${good ? '  ✓' : '  ✗'} ${id} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${s.state}${s.notRefreshed ? ', did not refresh' : ''}`);
  console.log(`      ${(s.lastOutcome === 'failed' ? s.lastError : s.detail) || '—'}`);
  console.log(`      newest data: ${s.newest || '—'}${s.expectNewestDays ? ` (expected within ${s.expectNewestDays} d)` : ''} · retrieved: ${s.fetchedAt || '—'}${s.counts ? ` · ${Object.entries(s.counts).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`);
}
await settle();
if (temp) fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(bad ? `\n${bad} of ${ids.length} job(s) not ok` : `\nAll ${ids.length} job(s) ok`);
process.exit(bad ? 1 : 0);
