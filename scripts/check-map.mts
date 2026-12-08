// Offline checks for the map's point overlays and registered layers (server/mapRegistry.ts),
// the first overlay (USGS earthquakes, server/hazards.ts) and the client helpers that colour,
// size and describe the dots (src/map/overlays.ts, src/map/pointText.ts). Run: npm run check:map
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the day after the fixtures' newest date (28 November 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-11-29T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-map-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const seed = (key: string, payload: unknown, at = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: at, payload }));
};
const fixture = (f: string) => JSON.parse(fs.readFileSync(path.resolve('scripts/fixtures/map', f), 'utf8'));
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

const R = await imp('server/mapRegistry.ts');
const H = await imp('server/hazards.ts');
const O = await imp('src/map/overlays.ts');
const T = await imp('src/map/pointText.ts');
const C = await imp('server/data/curated.ts');

console.log('Registry');
ok(throws(() => R.registerOverlay('Bad Id', async () => ({}))), 'an overlay id must be a short lowercase word');
ok(throws(() => R.registerOverlay('quakes', async () => ({}))), 'the same overlay id cannot be registered twice');
R.registerOverlay('test-broken', async () => { throw new Error('provider said no'); });
R.registerOverlay('test-empty', async () => ({ id: 'test-empty', label: 'Empty', categories: [], points: [], sourceIds: ['usgs-earthquakes'] }));
const both = await R.overlaysData(['test-broken', 'test-empty', 'nope', 'test-empty']);
ok(both.overlays['test-empty']?.label === 'Empty' && !both.overlays['test-broken'], 'one failing overlay does not stop the others', Object.keys(both.overlays));
ok(both.errors['test-broken'] === 'provider said no' && /No map overlay is called “nope”/.test(both.errors.nope), 'failures and unknown ids are reported per overlay', both.errors);
ok(R.overlayIds().includes('quakes'), 'the earthquake overlay registers itself when its module loads');
R.registerLayer('testlayer', async (layer: string, q: any) => ({ kind: 'numeric', layer, year: q.year }));
ok((await R.registeredLayer('testlayer', { year: '2024' }))?.year === '2024' && (await R.registeredLayer('testlayer:abc', {}))?.layer === 'testlayer:abc', 'a registered layer answers its id and its id:variant');
ok((await R.registeredLayer('testlayerx', {})) === undefined && (await R.registeredLayer('wb:SP.POP.TOTL', {})) === undefined, 'other ids fall through to the built-in layers');
ok(R.validLonLat(-180, 90) && !R.validLonLat(181, 0) && !R.validLonLat(0, -91) && !R.validLonLat(NaN, 0) && !R.validLonLat('1', 2), 'coordinates must be numbers on the globe');

console.log('Change kinds that features add');
const Ch = await imp('server/changes.ts');
Ch.registerChangeKind('test-hazard', 'Test hazard alerts', '🌋');
ok(Ch.CHANGE_KINDS['test-hazard']?.label === 'Test hazard alerts' && 'test-hazard' in Ch.CHANGE_KINDS, 'a module can add a kind, and alert rules accept it (k in CHANGE_KINDS)');
ok(!throws(() => Ch.registerChangeKind('test-hazard', 'Test hazard alerts', '🌋')), 'registering the same kind again with the same label is harmless');
ok(throws(() => Ch.registerChangeKind('test-hazard', 'Something else', '?')) && throws(() => Ch.registerChangeKind('Bad Kind', 'x', '?')), 'a clash or a malformed kind is refused');
ok(Ch.CHANGE_KINDS.news?.label && Ch.CHANGE_KINDS.data?.label, 'the core kinds are still there');

console.log('Earthquakes (USGS)');
const pts = H.parseQuakes(fixture('usgs-4.5_week.json'));
ok(pts.length === 4, 'features without a position, a magnitude or a valid longitude are skipped', pts.map((p: any) => p.id));
ok(pts.map((p: any) => p.id).join() === 'us7000big2,us7000six,us7000mid3,us7000big1', 'largest first', pts.map((p: any) => `${p.id}:${p.size}`));
const big = pts[0];
ok(big.level === 'm7' && big.size === 7.2 && big.label === 'M 7.2 · 45 km SW of Hualien City, Taiwan', 'band, size and label from magnitude and place', big);
ok(big.when === new Date(1795700000000).toISOString(), 'time in ISO form', big.when);
ok(/12 km deep/.test(big.detail) && /PAGER impact alert: orange/.test(big.detail) && /Ocean event: check official tsunami warnings/.test(big.detail) && /Reviewed/.test(big.detail), 'depth, impact alert, ocean flag and review status in the detail', big.detail);
ok(!/tsunami occurred/i.test(big.detail), 'the ocean flag is not presented as a tsunami');
ok(pts.find((p: any) => p.id === 'us7000six')?.level === 'm6' && pts.find((p: any) => p.id === 'us7000big1')?.level === 'm45' && pts.find((p: any) => p.id === 'us7000mid3')?.level === 'm5', 'every band: 6, 4.5 and 5');
const mid = pts.find((p: any) => p.id === 'us7000mid3');
ok(mid.label === 'M 5.4 · location not given' && mid.url === undefined, 'a missing place is said, and a link outside the USGS site is dropped', mid);
ok(/Automatic solution, may be revised/.test(pts.find((p: any) => p.id === 'us7000big1').detail), 'automatic solutions are marked as such');
ok(pts.every((p: any) => p.sourceId === 'usgs-earthquakes') && C.SOURCES.some((s: any) => s.id === 'usgs-earthquakes' && s.license), 'every point names its source, and the source is registered with its licence');
ok(H.parseQuakes(null).length === 0 && H.parseQuakes({ features: 'x' }).length === 0, 'a malformed feed gives no points rather than an error');

// A copy retrieved a minute ago is current: served as it is, with its own retrieval time.
const at = new Date(Date.now() - 60_000).toISOString();
seed(H.QUAKE_CACHE_KEY, fixture('usgs-4.5_week.json'), at);
const pay = await H.quakeOverlay();
ok(pay.id === 'quakes' && pay.points.length === 4 && pay.fetchedAt === at && pay.stale === false, 'the overlay serves the cached feed with its retrieval time', { id: pay.id, n: pay.points.length, fetchedAt: pay.fetchedAt, stale: pay.stale });
ok(pay.categories.map((c: any) => c.key).join() === 'm7,m6,m5,m45' && pay.sizeLabel === 'magnitude' && pay.sizeScale === 'linear', 'bands from strongest to weakest; size measures magnitude on a linear scale', pay.categories);
ok(/^4 earthquakes of magnitude 4\.5 or more, 2 of 6 or more\./.test(pay.note), 'the note counts what is shown', pay.note);
const via = await R.overlaysData(['quakes']);
ok(via.overlays.quakes?.points.length === 4 && !Object.keys(via.errors).length, 'served through the registry as the map route does');

console.log('Client: colour, size, words, time');
const def = O.overlayDef('quakes');
ok(def && Object.keys(def.colors).sort().join() === pay.categories.map((c: any) => c.key).sort().join(), 'the client has a colour for every band the server sends');
ok(O.overlayColor(def, 'm7', false) !== O.overlayColor(def, 'm7', true) && /^#/.test(O.overlayColor(def, 'unknown', false, 1)), 'light and dark colours, and a fallback for an unknown key');
ok(O.radiusFor(undefined, 0, 1) === 4 && O.radiusFor(4.5, 4.5, 7.2, 'linear') === 3.5 && O.radiusFor(7.2, 4.5, 7.2, 'linear') === 12, 'radius: 4 without a size, 3.5 to 12 across the range');
ok(O.radiusFor(5, 0, 100, 'sqrt') > O.radiusFor(5, 0, 100, 'linear') && O.radiusFor(5, 5, 5) === 12 && O.radiusFor(99, 0, 10) === 12, 'square-root scale lifts small counts; a single value or an outlier is capped');
ok(O.overlayByWords('earthquakes')?.id === 'quakes' && O.overlayByWords('Quake')?.id === 'quakes' && O.overlayByWords('seismic hazard')?.id === 'quakes', 'MAP earthquakes finds the overlay by its words');
ok(O.overlayByWords('inflation') === undefined && O.overlayByWords('') === undefined, 'words that name no overlay find none');
const now = Date.parse('2026-11-28T06:00:00Z');
ok(/\(3 h ago\)$/.test(T.fmtWhen('2026-11-28T03:00:00Z', now)) && /\(2 days ago\)$/.test(T.fmtWhen('2026-11-26T06:00:00Z', now)) && /\(5 min ago\)$/.test(T.fmtWhen('2026-11-28T05:55:00Z', now)), 'times say how long ago');
ok(!/ago/.test(T.fmtWhen('2026-11-20', now)) && /2026/.test(T.fmtWhen('2026-11-20', now)) && T.fmtWhen('not a date', now) === 'not a date', 'a bare date has no time of day, and text that is not a date is shown as given');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll map checks passed');
process.exit(failures ? 1 : 0);
