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
5. **Keep pages live.** After a background run, `publishRun('<topic>', changed)` (or `publish`) in
   `server/live.ts` tells open pages to refresh; pages pick it up through `useApi`.
6. **Document it** in plain language in `DATA_SOURCES.md` (what, how often, labels, gaps) and in the
   provider table of `docs/ARCHITECTURE.md` (freshness and quality label).

## 2. A function code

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

## 3. A page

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

## 4. A map layer or points on the map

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

## 5. A profile section

A component in `src/pages/profile/`, placed in `src/pages/ProfilePage.tsx`, inside a `Card` with an
`id`; a function code reaches it with `entity: { hash: '<id>' }`.

## 6. Checks

- `scripts/check-<area>.mts`, run by `"check:<area>"` in `package.json`, offline: point
  `TERMINAL_DATA_DIR` at a temporary folder, seed the cache with fixture payloads under
  `scripts/fixtures/<area>/` (see `seed()` in `scripts/check-monitors.mts`), then import the modules.
  Replace `globalThis.fetch` with one that throws, so a missing fixture fails loudly instead of
  reaching the network.
- Print `✓` / `✗` lines and exit non-zero on any failure, like the other suites.
- Before committing: `npx tsc --noEmit -p .`, every `npm run check:*` suite, and `npm run build`.

## 7. Docs

One bullet in the README's feature list, the source in `DATA_SOURCES.md`, the module in
`docs/ARCHITECTURE.md`. Help and the keys page are generated from the function and key registries.
