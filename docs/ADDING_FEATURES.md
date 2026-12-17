# Adding a feature

How a new data source, function code, page, map layer, profile section and check fit into this
codebase. The rules behind them (provenance on every number, nothing invented, no publisher
log-ins) are in [ARCHITECTURE.md](ARCHITECTURE.md) and [DATA_SOURCES.md](../DATA_SOURCES.md).

## 1. A data source

1. **Register it** in `SOURCES` in `server/data/curated.ts`: `id`, `name`, `publisher`, `url` and
   `license` (the provider's terms in a few words). Every value the source gives carries its
   `sourceId`, and live values also carry `retrievedAt`.
2. **Fetch through the gate.** Use `fetchJson` / `fetchText` from `server/cache.ts`, which go through
   `netFetch` in `server/net.ts` (per-host limits, retries, circuit breaker, health on the Data page).
   Never call `fetch` directly. If the provider asks for a rate limit, add the host to the table at
   the top of `server/net.ts`.
3. **Cache it.** `cached(key, ttlSec, fetcher)` returns `{ data, fetchedAt, stale }`; keys read
   `provider:what:params`. Pass `fetchedAt` and `stale` through to the screen. Only data a page asks
   for on demand belongs in the `GRACE` table (served expired for a moment while it refreshes).
4. **Say what is missing.** A value that is not there is absent (`null`, a `missing` list, an
   `unavailable` row), never 0. While a background load has not finished, the endpoint answers 503
   with a plain sentence. A computed score lists its inputs, weights and dates and is labelled as the
   terminal's own calculation.
5. **Keep it current.** A source that changes is read by a background job (section 2), never only
   when a page is opened. After a run, `publishRun('<topic>', changed)` (or `publish`) in
   `server/live.ts` tells open pages to refresh; pages pick it up through `useApi`.
6. **Document it** in plain language in `DATA_SOURCES.md` (what, how often, labels, gaps) and in the
   provider table of `docs/ARCHITECTURE.md` (freshness and quality label).

## 2. Keeping it current without the owner

Once the server runs, every feature keeps itself current from its live sources with nobody
involved: no page view, refresh, restart, hand-edited list, typed-in date, opt-in or developer.
New information arrives at the source's rhythm and is recorded as changes and alerts; a failure is
retried soon with the last good copy kept and labelled; after the computer was off or asleep the
server catches up. The scheduler (`server/schedule.ts`, described in
[ARCHITECTURE.md](ARCHITECTURE.md#background-jobs-the-scheduler)) does the timing; a feature follows
this rule:

1. **Register, never time it yourself.** Anything that reads a source that changes runs as a job:
   `registerJob({ id, label, group, everyMs, firstDelayMs, priority, sourceIds, expectNewestDays, run })`
   (a source of the knowledge web: `registerConnector`). Never call `setInterval` or `setTimeout` to
   refresh data (`npm run check:schedule` fails if you do; a race against a slow answer or a pacing
   pause uses `sleep` or `raceTimeout` from `server/schedule.ts`), and never rely on a page request, a
   restart or a person to fetch new information. Fetching only when a page is opened is allowed for
   reference data with no change kind, declared with `registerOnView({ id, label, sourceIds, why })`.
2. **Cadence follows the source.** Set `everyMs` from how often the source publishes and say so in
   `rhythm`. Inside `run`, read with `cached(key, ttl, fetch, { maxAgeSec: ctx.maxAgeSec, grace: 0 })`
   so every run fetches what is due. When checking more often than the data changes, use a
   conditional request (`fetchConditional`, `headInfo`, or the source's own "last edited" field) and
   download only on change. For Wikipedia articles, ask `latestRevisions` (ids and times, 50 titles a
   request) and download only the articles edited since, opening section only when that is enough
   (`server/elections.ts`, `server/wars.ts`).
3. **Recognise and emit what is new.** Every new item, change, correction or removal becomes a change
   through `emitNew` or `recordChange` with a stable key that includes the item's date or version
   (versions of one event share `grp`), a registered kind, `entityIds` (if the source gives none,
   derive them: coordinates to countries, names to entities; the change must still match a
   kind-only rule), importance 1–10 with its reason, quality, `sourceId`, `url` and the source's own
   date in `at`. The first run is a silent baseline; an empty or partial snapshot is never a baseline
   (`minBaseline`; pass `minBaseline: 0` only when "nothing now" is a real state, such as a list of
   changes found this run).
4. **Fail soft and report it honestly.** Throw, or return `fresh: false`, when any part failed or only
   an older copy was available: the scheduler retries after 5, 15 and 45 minutes, then every quarter
   interval until a fresh run. Treat an empty or implausibly short answer as a failure (`requireRows`),
   so the last good copy stays in use, labelled stale with its retrieval date. Return `newest` (the
   newest date the source itself carries) and declare `expectNewestDays`, so a source that answers but
   stopped updating is flagged as frozen.
   A calendar declares `expectAheadDays` instead: how far ahead its last date must reach. A calendar
   published once a year takes a negative value (−40: frozen only when its last date passed more than
   40 days ago and no new calendar is listed), so the weeks before next year's calendar appears are
   not an alarm. A run that `nextInMs` brings forward reads with `maxAgeSecOf(that interval)`, or it
   reuses the copy of the last regular run.

   A job that cannot start before another job has run (the currencies need Wikidata's countries, the
   meetings need the organizations, the war sides need the conflict list) does not throw: it returns `waitingOn: { id, label }` (a connector
   returns `waitingFor(id, detail)`), with a detail that says what is missing and not "Waiting for",
   which the scheduler adds. Such a run is neither failed nor fresh: its state is *waiting*, it runs
   again within a second after the job it waits for ends a run (or at the retry steps, whichever comes
   first), and it is not overdue while that job has had no fresh run since the wait began. An id that
   is no other job is a failure that names the id.
5. **Catch up after downtime.** Measure "what is new" from `ctx.lastSuccessAt`, never from a fixed
   window before now; cap the backfill, mark late items with `lateChange()` and summarise anything
   beyond the cap in one change.
   A run is late only after a catch-up or when it missed a whole interval (`lateSinceOf(ctx,
   ctx.everyMs)`, or `lateFound` in a run); never test `ctx.gapMs > 0`, which a regular run a few
   seconds after its due time also has. `lateChange`'s `floor` keeps a minimum importance, and its
   text says the importance kept.
6. **No typed-in schedules, lists or facts that expire.** Dates, meeting schedules, officeholders,
   codes and lists come from the source's own page, feed or API, read by the job. If no source exists,
   every hand-kept row carries its source and checked date; the live source is the authority and the
   hand list only cross-checks; a disagreement marks that one item "to verify" and records a change;
   and an audit warning with an entity at importance 5 fires before the list runs out. Compute years,
   baselines and windows at run time from the data or the clock, never at module load or in code.
7. **Provenance.** Every figure keeps its `sourceId`, its retrieval time and the source's own date or
   period. Never invent, interpolate or carry a value forward as current. A missing value is shown as
   missing with its reason ("not published yet", "needs CENSUS_API_KEY", "source not read since <date>").
8. **Keys and opt-ins.** A source that needs a key or a terms acceptance calls
   `registerKey({ env, label, required, unlocks, signup })`, and the feature shows `needsKey(env)`
   where the data would be.
9. **Visible without extra work.** The job's state reaches the Data page's Sources table through the
   registry (last success, data age, last new information, next try, newest, error); the feature's
   own page labels stale copies with their date. Do not build a separate status table.
10. **Prove it offline** (a pinned, movable clock with `_test.tick`, a stubbed fetch, a seeded cache):
    with no page request a run fetches and records the new item; after N days off the first run
    catches up exactly once within its cap, marked late; a failing or empty source keeps its last good
    copy labelled stale and is retried within 5 minutes; a frozen source is flagged; nothing floods.

**Worked example: a module's loop as a job.** Before, `server/sanctions.ts` had its own pair of
timers: they count awake time only (a laptop that slept waits out the rest of the interval), never
retry early, and report nothing.

```ts
export function startSanctions() {
  const run = () => { void refreshSanctions().then(() => publishRun('sanctions', true)); };
  setTimeout(run, 15000).unref();
  setInterval(run, 6 * 3600_000).unref();
}
```

After, the same function registers a job (the exported name stays, so `server/index.ts` is
unchanged), and the run says whether it was fresh, how old its copy is and what it found:

```ts
import { registerJob } from './schedule.js';
export function startSanctions() {
  // OFAC and the UK update their lists several times a week, the EU and the UN a few times a month.
  registerJob({
    id: 'sanctions', label: 'Sanctions lists (OFAC, EU, UK, UN)', group: 'lists',
    everyMs: 6 * 3600_000, firstDelayMs: 15_000, sourceIds: ['ofac-sdn', 'eu-fsf', 'uk-sanctions', 'un-consolidated'],
    rhythm: 'OFAC and the UK several times a week; the EU and the UN a few times a month',
    run: async () => {
      const s = await refreshSanctions();      // a throw is a failed run: retried in 5 minutes
      publishRun('sanctions', true);
      const lists = Object.values(s.lists);
      return {
        detail: `${lists.length} lists`,
        fresh: lists.every((l) => !l.error && !l.stale), // a list on an older copy: tried again soon
        fetchedAt: lists.map((l) => l.fetchedAt).filter(Boolean).sort()[0],
      };
    },
  });
}
```

A loop on another schedule converts the same way: a 3-hourly `setInterval` becomes
`everyMs: 3 * 3600_000`, a one-shot warm-up at start becomes a job with its first delay and an
interval within its cache lifetime. Then thread `ctx.maxAgeSec` into the module's `cached()` reads
(rule 2), report `newest` and `expectNewestDays` (rule 4), and test it on a pinned clock:

```ts
const SC = await imp('server/schedule.ts');
SC._test.reset(); SC._test.pin(T0);          // a pinned clock: no real timers
startSanctions(); SC.startScheduler();
await SC._test.tick(T0 + 15_000); await SC._test.idle();      // the run at start
await SC._test.tick(T0 + 30 * 3600_000, SC._test.mono() + 60_000); // 30 h of sleep: one catch-up run
```

`SC._test.only([ids])` keeps other jobs that imported modules registered from starting.

## 3. A function code

Add an entry to `FUNCTIONS` in `shared/functions.ts`:

- `code`: 2 to 5 letters, a plain word or the product's own abbreviation. Never an ISO 3166 alpha-3
  country code (the checks fail), never a code already in the registry, and never one of the
  Bloomberg Terminal's coined codes (see section 3 of [TERMINAL_RESEARCH.md](TERMINAL_RESEARCH.md)).
- `title`, `group`, `about` (one sentence; help and the function bar show it), `examples` (each must
  run offline: `npm run check:terminal` runs every one), `related` (codes worth running next).
- Where it lives: `page` with fixed `query`, or `entity` (a profile section by `hash`, or a page that
  takes the entity as a `param`), `on` (the entity types it acts on) and `need`.
- If a profile section exists only for some entities of a type, list them in `SECTION_ONLY`, so the
  function bar never offers a jump to a section that is not there.

## 4. A page

- A lazy route in `src/main.tsx` and a component in `src/pages`.
- Data with `useApi(path, refreshMs)` from `src/api.ts` (shared in-flight requests, silent refresh on
  live updates).
- Building blocks from `src/components/common.tsx`: `Card` (give it an `id` to make it addressable),
  `Loading`, `Unavailable`, `SourceRef`, `Quality`.
- Tables: `className="data"`; the Export menu finds them. Mark chart columns `data-export="skip"` in
  the heading and in every row.
- Numbers that refresh during the day: `Tick` (flashes on change). Rises and falls: `var(--up)` and
  `var(--down)`, always with a sign or an arrow as well as the colour.
- Every number shows its unit, its period or date, and its source.

## 5. A map layer or points on the map

A layer colours the countries:

- An entry in `LAYERS` in `src/map/layers.ts`: `id`, `label`, `group`, `hint`, `keywords` and the
  colour rule (`better`, `signed`, `target`, `magnitude` or `categories`).
- On the server, `registerLayer('<id>', fn)` from `server/mapRegistry.ts`, in your own module.
  `fn(layer, query)` returns `kind` (`numeric`, `categorical`, `ordinal`), `label`, `unit`,
  `scale`, `values` keyed by ISO3, `detail`, `sourceIds`, `fetchedAt` and a `note` that says what
  the colour measures. (The older layers are branches in `GET /api/map/layer/:layer` in
  `server/index.ts`; new ones register instead.)

Points show things that happen at a place (a disaster alert, a chokepoint, a conflict event):

- On the server, `registerOverlay('<id>', fn)` in your module; `fn()` returns an
  `OverlayPayload`: `categories` (strongest or most severe first), `points` (most important first,
  each with `lon`, `lat`, `label`, `level`, optional `size`, `when`, `detail`, `url` to the
  provider's own page, `entityId`, `iso3` and its `sourceId`), `sizeLabel` and `sizeScale` if
  dots are sized, `sourceIds`, `fetchedAt`, `stale` and a `note` that counts what is shown and
  says what it leaves out. Import the module once in `server/index.ts` so it registers.
- On the client, an entry in `OVERLAYS` in `src/map/overlays.ts`: `id`, `label`, `hint`,
  `keywords` and a colour per category key (light and dark), plus `page` if a page lists the
  points in full. Links can turn points on with `/?points=<id>`.
- Name your cache prefix for the Data page with `nameProvider(prefix, label, sourceId)`.

## 6. A profile section

A component in `src/pages/profile/`, placed in `src/pages/ProfilePage.tsx`, inside a `Card` with an
`id`; a function code reaches it with `entity: { hash: '<id>' }`.

## 7. Checks

- `scripts/check-<area>.mts`, run by `"check:<area>"` in `package.json`, offline: point
  `TERMINAL_DATA_DIR` at a new temporary folder of its own (`fs.mkdtempSync`, so two runs at once never
  share a database), seed the cache with fixture payloads under
  `scripts/fixtures/<area>/` (see `seed()` in `scripts/check-monitors.mts`), then import the modules.
  Replace `globalThis.fetch` with one that throws, so a missing fixture fails loudly instead of
  reaching the network.
- Print `✓` / `✗` lines and exit non-zero on any failure, like the other suites.
- A check gives the same answer whatever day it runs. A suite whose fixtures carry dates pins its
  clock to an instant chosen from them, before importing any server module:
  `(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-01T12:00:00Z')`
  (`scripts/clock.mts`: the clock runs on from that instant; `setClock` moves it). To find a check
  tied to the day, run its suite with the clock moved ahead:
  `DATE_SHIFT_DAYS=400 NODE_OPTIONS="--require ./scripts/shift-date.cjs" npm run check:<area>`. Every
  offline suite passes with 0, 45, 120 and 400 days. The network suites (`check:live`, `check:tickers`,
  `check:sources` with job ids) and `check:obsidian` (file times) keep the real clock.
- A check that deletes or replaces a cached copy first waits for the cache's last background write of it:
  `await CACHE._test.forget(key)` (it returns the write under way), then deletes, writes or seeds the file, never
  the other way round; a helper that does this is `async` and awaited wherever it is called, and a check that
  reads a cache file directly first awaits `CACHE.pendingWrites()`. `npm run check:quality` lists any
  `_test.forget(` that is not awaited or that comes just after a write of the file. A check that waits for work
  going on in the background waits for that work (its promise, `pendingWrites()`), never for a fixed time that a
  busy disk can outlast; and made-up items it compares (two outlets' stories, say) carry times it sets, not
  each its own `new Date()`, which on a busy disk can fall in different seconds. To find a check that races
  the disk, run its suite on a slow disk:
  `NODE_OPTIONS="--require ./scripts/slow-disk.cjs" npm run check:<area>` (each write starts 50 ms late and
  each read 100 ms late; `SLOW_WRITE_MS` and `SLOW_READ_MS` change that). Every offline suite passes with it,
  and with `SLOW_WRITE_MS=200 SLOW_READ_MS=200`.
- A background job: test it on the scheduler's pinned clock (section 2), as `scripts/check-schedule.mts`
  and `scripts/check-quality.mts` do; `npm run check:sources -- <job id>` runs it once against the
  real sources.
- Before committing: `npx tsc --noEmit -p .`, every `npm run check:*` suite, and `npm run build`.

## 8. Docs

One bullet in the README's feature list, the source in `DATA_SOURCES.md`, the module in
`docs/ARCHITECTURE.md`. Help and the keys page are generated from the function and key registries.
Do not write a refresh interval into the docs as a promise: the Data page's Sources table shows the
measured times.
