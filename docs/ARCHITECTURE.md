# Global Intelligence Terminal — Architecture

Status: Phase I (working MVP). Last revised 2026-11-05.

## 0. The knowledge web — the core idea

Everything in the terminal is one connected graph: **entities** (countries, organizations,
institutions, companies, people, parties, cities, commodities, events) joined by **links**
(member of, leads, central bank of, headquartered in, owns, trades with, sanctions, in the news
with…). Pages, map layers, alerts and the calendar are views of that graph, not separate
datasets. Three rules keep it current and trustworthy:

1. **As little as possible is written in code.** Structure comes from live sources through
   *connectors*; hand-entered data is a thin, dated overlay that the live data checks.
2. **Every link says where it came from.** A link carries its source, retrieval time, and —
   where it has one — a size (trade value, stories in common, listings) and a period.
3. **Sources are compared, not overwritten.** When a live source reports a link that already
   exists, the link is marked *confirmed by a second source* (✓); when it disagrees (e.g. says
   a membership is still current), the link is marked *disputed* (⚠) and listed in the audit.

```
 connectors (server/web/connectors.ts) ──► graph (server/graph.ts) ──► views
   Wikidata: countries, organizations,       entities + links            profiles: Connections card
     memberships, central banks, cities,      with value/period/data,     /web: network view
     companies, executives                    sources, ✓ / ⚠             map: "where it is connected"
   UN Comtrade: trade web                    identity by Wikidata id      calendar importance
   OFAC/EU/UK/UN: sanctions web              (attrs.wikidata), names in   alerts (change feed)
   Trusted news: co-mentions (30 min)        11 languages for matching    search (notability-ranked)
   World Bank/IMF: catalogs, GDP weights
```

**Identity.** Records from different sources are joined by Wikidata id first, then by
exact name, ticker or country code. Live leaders, mayors, organizations, central banks,
cities and companies all carry `attrs.wikidata`, so a company's chief executive, the city of
its head office and the organization it belongs to are the same nodes everywhere.

**Discovery instead of lists.** Organizations are not listed in code: every organization
that three or more countries belong to (per Wikidata) becomes a node with its members, join
and leave dates, seat and leader. Companies are every listed company known in 25+ Wikipedia
languages (configurable), with tickers mapped to live quotes. Which economies' trade is
loaded is decided by GDP. Indicators come from the providers' own catalogs (~1,700 series).

**Computed weights.** How much an economy matters (calendar importance, node size) is its
share of world GDP (IMF WEO; World Bank as fallback); an organization's is its members'
combined share — replacing a hand-set table.

| Module | What it does |
|---|---|
| `server/graph.ts` | Entities, links (with data, sources, ✓/⚠), Wikidata-id index, member sets, search |
| `server/schedule.ts` | The scheduler: every background job (connectors included) on the computer's clock, a few at a time; retries, catch-up after sleep or downtime, overdue and frozen sources, the Data page's Sources table |
| `server/keys.ts` | Keys and terms some sources need: set or not (never the value), what they unlock, where to get them |
| `server/web/connectors.ts` | Connector registry: each connector a job of the scheduler, isolation of failures, "nothing changed" on identical re-reads, status for the Data page |
| `server/web/wikidata.ts` | Countries, organizations + memberships, central banks + governors, cities, companies + executives |
| `server/web/links.ts` | Trade web (Comtrade), sanctions web, news co-mentions, World Bank country names |
| `server/web/weights.ts` | GDP shares → economy and organization weights |
| `server/web/catalog.ts` | World Bank and IMF indicator catalogs, search |
| `server/web/connections.ts` | Connections of an entity (grouped, ranked), neighborhood network, map layer, statistics |

**Still entered by hand, and why.** Facts no open source publishes in machine-readable form
(central-bank meeting dates, summit dates, editorial trust tiers for news outlets, which end
of a featured map layer is "better"), vendor conventions (Yahoo Finance symbol suffixes), and
the June 2026 verified overlay in `server/data/curated.ts`. Each is dated, and the audit warns
when live data disagrees with it or a schedule runs out.

## 1. Shape of the system

```
Browser (React + MapLibre)                     Node server (Express, one process)
┌──────────────────────────────┐   /api/*     ┌────────────────────────────────────────────┐
│ TopNav + Global search (⌘K)  │ ───────────► │ Entity graph (public, read-only)           │
│ Map page: layers | map | pane│              │   baseline: all countries, US states,      │
│ Entity profile (one template)│              │   US counties  +  curated dataset          │
│ Research workspace (notes)   │              │ Search index (aliases, prefix, fuzzy)      │
│ Portfolio / Watchlists       │              │ Provider adapters + disk cache             │
│ Calendar + Catalyst tracker  │              │   World Bank · UN Comtrade · SEC EDGAR ·   │
│ Settings / Compare           │              │   US Treasury · Yahoo (delayed) · GDELT    │
└──────────────────────────────┘              │ Private store (SQLite, per user)           │
                                              │   users, sessions, notes(+FTS5), links,    │
                                              │   attachments, positions, transactions,    │
                                              │   catalysts, watchlists, views, prefs,     │
                                              │   data-quality reports                     │
                                              └────────────────────────────────────────────┘
```

* **Public data and private data never share a table.** Public entities/relationships are
  versioned with the codebase (`server/data/`) and enriched at runtime by providers.
  Everything a user writes lives in SQLite rows keyed by `user_id`.
* **One process in dev**: Express mounts Vite in middleware mode, so `npm run dev` serves
  both the API and the hot-reloading UI on one port.
* **Why SQLite instead of PostgreSQL/PostGIS for the MVP**: zero install on a desktop,
  built into Node 22.13+ (`node:sqlite`), FTS5 full-text search included. The storage layer is
  a thin module (`server/db.ts`); `db/postgres-schema.sql` is the production target with
  PostGIS geometry and the same tables. Geometry today ships as static TopoJSON
  (`world-atlas`, `us-atlas`), which MapLibre renders client-side.

### Change feed, calendars and economic-security modules

```
 live loaders ──► recordChange / emitNew (server/changes.ts, SQLite change_feed)
 (news, leaders,        │  first run of each producer = silent baseline
  elections, markets,   ▼
  calendar, sanctions,  onChange ──► alert rules (server/alerts.ts) ──► inbox · browser
  tariffs, budgets)                    entities, watchlists, notes,      notifications ·
                                       positions, places (+inside)       webhooks (outbox)
```

| Module | What it does |
|---|---|
| `server/changes.ts` | One feed of "what changed", with importance 1–10, sources and entities; `emitNew` turns snapshots into changes after a silent first run |
| `server/alerts.ts` | Alert rules, matching, inbox, webhook outbox (allow-listed hosts), map counts, "add to note" |
| `server/marketWatch.ts` | Price, FX and 10-year-yield moves past fixed buckets; BIS policy-rate changes |
| `server/econCalendar.ts` | Release, central-bank, IGO, budget and election events; importance grading; results from FRED, Eurostat, BIS; schedule-expiry audit |
| `server/sanctions.ts` | OFAC, UN, EU and UK lists → country aggregates, regimes, name matching, map tiers, new-designation changes |
| `server/tariffs.ts` | Federal Register tariff actions; Census duties by country (effective rate, change); tariff changes |
| `server/budgets.ts` | Fiscal years; IMF general-government table (Fiscal Monitor codes found by label); Eurostat COFOG; US Treasury live figures |
| `server/reserves.ts` | Zip/CSV streaming for JODI oil and USDA grain files; EIA SPR; AGSI+ gas; strategic-reserve notes |
| `server/tradeExplorer.ts` | All partners of a country and one pair from UN Comtrade (both sides' reports), with tariffs, sanctions and shared memberships |

Each module keeps its parsed data in the provider cache, exposes a status for the Data page,
and is covered on sample files in `scripts/fixtures/` by `npm run check:econ` (the calendar), `check:alerts`, `check:lists` (sanctions, tariffs), `check:economy` (budgets, reserves) and `check:web` (the trade explorer).

## 2. Core entity schema

Everything is an **Entity** joined by typed **Relationships**. Profiles, search, the map,
notes and positions all speak entity IDs, so a new entity type needs data, not new plumbing.

```ts
Entity {
  id: "country:SAU" | "state:US-PA" | "county:42101" | "city:philadelphia" | "igo:nato"
      | "person:josh-shapiro" | "party:us-democratic" | "company:aapl"
      | "commodity:crude-oil" | "industry:semiconductors" | "event:us-midterms-2026"
  type, name, aliases[], summary, parentId          // parentId = administrative hierarchy
  iso3/iso2/ccn3/fips, coords [lon,lat], flag        // geographic keys
  facts: Fact[]                                      // every statistic carries provenance
  attrs: {...}                                       // type-specific (ticker, dates, …)
  timeline: TimelineItem[]
  depth: "curated" | "baseline"                      // how much we know
}
Fact { label, value, unit, period, asOf, sourceId, quality }
  quality ∈ live | delayed | official | estimate | historical | curated | manual
Relationship { from, to, type, role?, rank?, validFrom?, validTo?, sourceId, note? }
Source { id, name, publisher, url, license }
```

Relationship types (each has a forward and an inverse label, so every link is navigable
both ways): `member_of`, `head_of_state`, `head_of_government`, `holds_office`, `leads`,
`belongs_to_party`, `party_in`, `governing_party`, `located_in`, `capital_of`,
`headquartered_in`, `operates_in`, `produces`, `exports`, `imports`, `trade_partner`,
`subsidiary_of`, `competitor_of`, `in_industry`, `affects`, `uses`.
`validFrom/validTo` give historical validity (e.g. NATO accession years drive the
"membership as of year" slider). Nothing assumes one country per company or one territory
per faction.

Private records: `notes` (+ `note_entities` many-to-many, `note_links` for note→note
[[wikilinks]], `notes_fts`), `attachments`, `positions` (+ `transactions`), `catalysts`,
`watchlists`, `saved_views`, `prefs`, `data_reports`, `vault_config` + `vault_files`
(Obsidian sync state). See `db/postgres-schema.sql`.

### Notes and Obsidian

Note bodies are stored as HTML (Tiptap). Links are ordinary `<a href>`s:
`/entity/<id>` (mention; links the note to that profile), `/research/<note id>`
(wikilink), `/research/new?title=X` (wikilink to a note that doesn't exist yet — following
it creates the note, and saving a note with that title re-points the link).

`server/obsidian.ts` mirrors notes into `<vault>/<folder>/Notes/*.md`:

* **Format** — YAML properties (`terminal_id`, `tags`, `category`, `pinned`, `entities`,
  `attachments`, `created`, `updated`, `terminal_url`; unknown keys you add are kept) +
  Markdown body via turndown/GFM; links become `[[Terminal/Entities/Saudi Arabia|Saudi
  Arabia]]` / `[[Terminal/Notes/Title|label]]`. Import uses marked (GFM, single newline =
  line break, as Obsidian does); `[[name]]`, `[[path|alias]]`, `[[note#heading]]` resolve
  to notes or entities; checklists, tables and callouts round-trip; embeds (`![[x]]`) and
  code are left alone. `npm run check:obsidian` exercises all of this.
* **Change detection** — `vault_files` keeps, per note, the file path, the hash of the
  file as last written/read and the note's `updated_at` at that moment. Each sync: follow
  files renamed/moved in Obsidian by `terminal_id`; file changed only → import; note
  changed only → export (renaming the file if the title changed); both → keep both (the
  Obsidian version becomes an "(Obsidian copy …)" note); note deleted here → file moved
  to the vault's `.trash`; file deleted in Obsidian → note kept and no longer mirrored
  ("Send to Obsidian" restores it); new files in the folder → new notes, stamped with an
  id (only their properties are touched).
* **When** — 1.5 s after a change in the app, every 10 s for edits in Obsidian, or on
  demand. An open editor polls for imported changes; a save based on a copy older than an
  Obsidian edit gets HTTP 409 and the user chooses which version to keep.
* **Windows** — file names avoid reserved device names and `<>:"/\|?*` (plus `#^[]`,
  which break Obsidian links); collisions are compared case-insensitively; paths stay
  under 260 characters; writes go temp-file → rename with retries on EPERM/EBUSY (Obsidian,
  OneDrive and antivirus briefly lock files); BOMs and CRLF line endings are accepted;
  pasted paths may carry quotes, `%USERPROFILE%` or forward slashes. Vaults are discovered
  from Obsidian's own `%APPDATA%\obsidian\obsidian.json` (macOS/Linux equivalents) and by
  scanning Documents / OneDrive for `.obsidian` folders.
* **Safety** — vault routes only answer requests from the same machine (loopback) unless
  `TERMINAL_ALLOW_VAULT=1`; every write is checked to stay inside the vault folder;
  nothing outside `<folder>` is read or written except moving a deleted note's own file to
  `.trash`.

## 3. Data requirements and provenance

| Data | Provider | Freshness / cache | Quality label |
|---|---|---|---|
| Country basics (names, ISO codes, capital, languages, currency, borders) | `world-countries` (mledoze, ODbL) | static | official |
| Boundaries | Natural Earth via `world-atlas` / US Census via `us-atlas` | static | official |
| Macro indicators (GDP, PPP, growth, inflation, unemployment, debt, trade, FDI…) | World Bank WDI API (CC BY 4.0). `wbCountrySeries` and `wbIndicatorAll` take the database's source id (`WB_SOURCES`: 2 WDI by default, 3 Worldwide Governance Indicators, 6 International Debt Statistics, read per creditor on its own path); the source is part of the cache key and every series carries its database's `sourceId` | 24 h | official, with observation year |
| Income groups, regions | World Bank country API | 7 d | official |
| Exports/imports by HS chapter | UN Comtrade public preview API | 7 d | official |
| US Treasury yield curve | U.S. Treasury daily par yield curve | 6 h | official |
| Company fundamentals (US filers) | SEC EDGAR XBRL company facts | 24 h | official |
| Equity, futures quotes and price history | Yahoo Finance chart endpoint | 5 min | **delayed** (personal research use; swap for a licensed feed in production) |
| News headlines (per-entity search) | Google News RSS, GDELT DOC 2.0 fallback | 1–2 h, GDELT throttled 1 req / 6 s | each headline labelled with its outlet's tier |
| Trusted news feeds (newsroom, entity news, signals, "In the news" layer) | 67 feeds (`FEEDS` in `server/newsroom.ts`): publisher RSS (BBC, Guardian, NYT, NPR, DW, France 24, Al Jazeera, CNBC, CBC, ABC AU, MarketWatch, Politico, Axios, SCMP, Japan Times, The Hindu, Straits Times, CNA, Yonhap, Le Monde, Spiegel, Euronews, Kyiv Independent, Times of Israel, Foreign Policy, The Diplomat, Defense News), subscription outlets' own feeds (WSJ, FT, The Economist, Bloomberg, Nikkei Asia, Washington Post), official sources (Fed, ECB, BoE, BoJ, RBA, IMF, UN, SEC, WTO, White House, Council of the EU, NATO) and wire headlines via Google News site searches (Reuters, AP, Bloomberg, FT, WSJ) | 30 min; kept 14 days in `data/news/store.json` | outlet tier; signals → **reported** |
| Exports/imports of one product by every country (≈50 HS codes, `shared/products.ts`) | UN Comtrade public preview API (all reporters, partner = world) | 7 d | official |
| FX (≈150 currencies vs USD) and 33 commodity futures | Yahoo spark endpoint (≤20 symbols/call) | 15 min | **delayed**; quotes >10 days old show price + date only |
| Central-bank policy rates | BIS WS_CBPOL (≈40 banks; ECB applied to euro members) | 6 h | official |
| 10-year government yields (monthly) | OECD MEI via FRED `IRLTLT01xxM156N` | 24 h | official |
| Daily yield curves | US Treasury · ECB AAA curve · Bank of England zero-coupon · Japan MOF · Bank of Canada Valet | 6 h | official |
| Macro projections | IMF WEO via DataMapper | 24 h | forecast |
| US policy expectations | FOMC SEP medians via FRED; fed funds futures (ZQ, 100 − price) | 24 h / 15 min | forecast / delayed |
| Analyst consensus (targets, ratings, EPS & revenue estimates, revisions) | Yahoo quoteSummary (cookie + crumb session) | 6 h | estimate |
| Members of Congress | unitedstates/congress-legislators | 24 h | official |
| Heads of state/government, US governors, their parties | Wikidata SPARQL | 24 h | community |
| Ongoing armed conflicts (intensity, locations, deaths by year) | Wikipedia “List of ongoing armed conflicts” (cites ACLED/UCDP) | 12 h | community / estimate |
| National elections, this year and next | Wikipedia “<year> national electoral calendar” | 12 h | community |
| Worldwide Governance Indicators: six estimates and their standard errors (`RISK`, the Governance map group) | World Bank API, source 3 (CC BY 4.0) | edition date every 6 h (`wb:sources:3`); series kept 7 d (`wb:all:GOV_WGI_*:source3`), read again at once after a new edition | estimate |
| Electoral Democracy Index (`RISK`, map layer `vdem`) | V-Dem through Our World in Data's grapher CSV and metadata (V-Dem CC BY-SA 4.0; OWID CC BY 4.0) | update date every 6 h (`owid:vdem-edi:meta:v1`); CSV kept 7 d (`owid:vdem-edi:v1`), read again at once after a new update | estimate |
| Disease outbreak notices (HAZ, map layer `outbreaks`, profiles, alerts) | WHO Disease Outbreak News API (titles, dates, numbers and links only) | 3 h: WHO's last-edited field, the list only when it changed | official |
| Public health emergencies of international concern in force | Hand-kept from WHO's statements, confirmed against WHO's page of IHR Emergency Committees (ongoing committees) and checked against WHO's news titles and Emergency Committee statements | 6 h | official (hand-kept rows carry their checked date) |
| Leaders, parties, memberships, company/commodity relationships, events | Curated in `server/data/curated.ts`, each item cites an official source | as-of date shown | curated |

**Live graph additions** (`server/augment.ts`, at boot and every 12 h): Congress members,
Wikidata leaders and governors, conflicts and elections are inserted as entities and
relationships tagged with an `origin`, so each refresh replaces its previous batch
(`graph.setLiveRels`). Live people are matched to curated ones by name and Wikidata
aliases. Reconciliation with the curated (June 2026) leaders: same person → link only;
Wikidata successor who took office after June 2026 → the curated term gets an inferred end
date, the person a `staleNote`, other curated ministers of that country a warning;
any other disagreement, or several open-ended holders on Wikidata → a "verify" note on the
country (`attrs.leaderNotes`). Nothing is resolved silently.

**Trusted newsroom** (`server/newsroom.ts`, pure helpers in `server/newsParse.ts`, outlet
registry in `shared/newsSources.ts`). Every 30 minutes the feeds above are fetched (6 at a
time), parsed (RSS 2.0, Atom, RSS 1.0/RDF), normalised (canonical URL without tracking
parameters, publisher suffix stripped) and stored once per URL. Headlines from different
outlets that share most content words within 72 h join one *story* (cluster); a story's
corroboration is the number of distinct trusted outlets in it. Each headline is tagged with
the entities it names: countries (names, aliases, independent-state demonyms, capitals used
as shorthand such as "Beijing"), US states, IGOs, companies, parties, people (full names;
sitting heads of state/government also by surname), and commodities. Names that are also
ordinary words (Apple, Shell, Labour, gold) need business, political or market context;
names shared by several entities (Georgia, Congo, CPC) are resolved by the other names in
the headline or skipped; longest match wins (New Mexico ≠ Mexico). Outlet tiers: official ·
wire · public broadcaster · major outlet · specialist · state media · unrated — "trusted" =
the first five.

*Signals.* Trusted headlines are scanned for appointments ("Apple names John Ternus as CEO",
"X sworn in as prime minister"), departures ("Shell CEO X to step down") and election wins.
The target is the single company (CEO/chair) or country (head of state/government, finance
minister, elections) named in the headline; otherwise nothing is extracted. Each signal is
compared with current officeholders (curated and Wikidata). When it is corroborated (≥ 2
trusted outlets) or official and differs from the record, the target gets a `reported` fact
(`sourceId: trusted-news`), the current holder gets `attrs.newsNote`, and recent elections in
that country get `attrs.reportedOutcome`. Relationships are never closed or rewritten from
headlines; single-source signals are listed but flag nothing. Signals are kept 120 days.
`npm run check:news` exercises all of this offline against `scripts/fixtures/news`.

**Provenance and consistency** (`server/cache.ts`, `server/consistency.ts`). The cache records
per-provider health (last success, last error, serves of a stale copy), and each background
loader reports when its data was downloaded and whether it ran on a stale copy. Live facts
carry `retrievedAt`. Events past their date stop saying "scheduled" (`normalizeEventStatus`).
The audit checks unknown/missing sources, unknown quality labels, dangling relationships,
reversed terms, conflicting fact values, duplicate people, past events still scheduled,
competing officeholders and news that contradicts a record. It feeds the Data page
(`/api/provenance/status`, `/api/quality/report`), each profile's Data quality card
(`provenance` on `/api/entity/:id`) and `npm run check:data`, which fails on errors.

**Elections** (`server/elections.ts`, parsers in `server/electionParse.ts`). Election events
get a Wikipedia article (calendar link, curated mapping, or discovered local race). Articles
are fetched 50 at a time through the MediaWiki query API (normalisation and redirects
followed) and their `{{Infobox election}}` parsed: numbered `candidateN/leaderN/nomineeN`,
`partyN`, `popular_voteN`, `percentageN`, `seats(_after)N`, round data `kdataN`, dates,
`ongoing`, `before_/after_election`, `opinion_polls`. `electionOutcome` derives status
(scheduled / counting / completed) — the winner only from `after_election`, placeholders
ignored. Results become community facts with `retrievedAt`; candidates become `candidate_in`
relationships (origin `election-candidates`). Elections within −10…+2 days are re-read every
30 min. Local races: titles `<year> <State> gubernatorial election`, `<year> United States
Senate (special) election in <State>`, `<year> <City> mayoral|municipal election`, for the
previous, current and next year. Candidate policies (on request, cached 7 days): party
`{{Infobox political party}}` ideology/position; "Political positions of X" intro via
TextExtracts, else the candidate article's positions section via `action=parse`.

**Prediction markets** (`server/predictionMarkets.ts`). Polymarket Gamma events (tags
elections / world-elections / us-elections) and Kalshi events (category Elections/Politics),
cached 15 min, normalised to outcomes with a probability (bid/ask mid when the spread is
≤ 10¢, else last trade). `scoreMarket` requires the election's place (tagger; city by name;
US-wide House/Senate contests), compatible office class, no conflicting year, and a close
date from 15 days before to 200 days after the vote; outcomes map to contenders by surname
or party core name. Per-candidate probabilities are volume-weighted across platforms.

**Local politics** (`server/localPolitics.ts`). Wikidata P6 (head of government) of capitals
(P36), US cities (Q1093829, population ≥ 250k) and curated cities (label + country), with
P1313 office label, P625 coordinates, P1082 population and US state via P131. New cities are
baseline `city:wd-…` entities under their state/country; `capital_of` links are added. Curated
mayors reconcile like national leaders (`VERIFIED_THROUGH`).

**Rates resolver** (`tenYearBoard` in `server/markets.ts`): daily curve 10-year points (US,
CAN, JPN, GBR par) > ECB IRS monthly > OECD monthly; `stale` by age. Used by the
`bond10y` layer, `/rates/overview` and `/rates/:iso3` (`tenLatest`). The BoE curve now
requests par (`IUD*NPY`) and zero-coupon (`IUD*NZC`) series and reads columns by code.

**Performance.** The front end is split per page (`React.lazy`) with long-lived vendor chunks
(react, maplibre, geo, editor); a profile needs ~100 KB of compressed JS, the map ~580 KB, and
the map and profile chunks are prefetched in idle time after load (not on data-saver/2G). The
server gzips responses (`compression`) and serves hashed assets as immutable for a year
(`index.html` is `no-cache`). `cached()` reads disk copies asynchronously and, for page-driven
provider data (prefix table `GRACE` in `server/cache.ts`), returns an expired copy within a short
grace window at once while refreshing in the background — with its real retrieval time; the
background loaders (Congress, Wikidata, Wikipedia, news) always wait for fresh data. Start-up
warms the default map layer, preview indicators, rates and market boards. The graph keeps a
by-type index and a cached person-name index (the old per-call rebuild made the live loaders
quadratic). `/rates/:iso3` uses `tenYearFor` (that country's sources only). Client `useApi`
shares in-flight requests and keeps a bounded cache; open notes poll a tiny change-stamp
endpoint, and only when an Obsidian vault is connected.

**Screen sizes.** Layout tracks use `minmax(0, 1fr)` so wide content scrolls inside its card
instead of stretching the page. Breakpoints: ≤ 900 px nav in a ☰ menu; ≤ 760 px phone layout
(map full-width, layers as a drawer, selected place as a bottom sheet, single-column facts,
scrollable tabs and tables); ≥ 1700 px and ≥ 2200 px wider pages, side panels and slightly larger
text; coarse pointers get 36 px tap targets.

**Map color rules** (`src/map/layers.ts`): each layer declares `better` (ranked, green =
better end), `signed` (centred on zero), `target` (bands around ~2% for inflation),
`magnitude` (one themed hue) or `categories`. The green/red scale has unequal lightness on
its two arms so it passes the CVD check (`dataviz` validator: deutan/protan ΔE ≥ 8);
“no data” is a separate gray, distinct from the cream “little change” midpoint.

Rules enforced in code: missing values render as "—  no data" never 0; every number shows
its unit, period and source; quotes show their timestamp; nothing is fabricated — when a
provider is down the UI says so. Users can file a correction from any fact
(`data_reports` table).

### Network gate

Every outbound request (`fetchJson`/`fetchText` in `server/cache.ts`, Wikidata SPARQL, the JODI and USDA downloads, the Yahoo session) goes through `netFetch` in `server/net.ts`, which keeps one gate per host:

- **Limits.** At most N requests in flight and a minimum gap between starts, however many loaders run at once: Wikidata 1 at a time, 400 ms apart; UN Comtrade 1, 1.2 s apart; the SEC 4, 110 ms apart; Google News 2, 300 ms apart; otherwise 6 and no gap. A slot is held until the whole answer has been read, not just its headers, so a one-at-a-time host really gets one query at a time and a body that stalls counts as a failure. A freed slot goes straight to the next waiting request.
- **Retries.** 429, 502, 503, 504 and dropped connections are retried twice, honouring `Retry-After` (at least 250 ms), else with exponential backoff and jitter. A `Retry-After` longer than half the request's time limit, or than a minute, is not waited out inside the request: the caller gets the answer and the host is skipped until then. Timeouts, refused connections and unknown host names are not retried.
- **Circuit breaker.** After five failures in a row (5xx, timeouts, network errors; never 4xx) the host is skipped for a minute and requests fail at once, with the reason; requests already queued are all rejected right away. Then one trial request decides: success closes the breaker; failure skips the host for twice as long (up to 15 minutes). Answers to requests sent before the host was skipped do not change the breaker.
- **Jobs try again.** A background run that fails, or that only had an older copy to work with, is repeated by the scheduler after 5, 15 and 45 minutes and then every quarter of its interval (see *Background jobs* below), instead of waiting for its next regular run hours or a week later. That covers the connectors and the live-data chain (`refreshLiveData` in `server/augment.ts`: Congress, leaders, mayors, conflicts, elections, local elections, election results, in that order, because which loader creates a person first decides the person's id): on 29 November 2026 a fresh start met Wikipedia's rate limit on its first request, which would otherwise have left conflicts and elections empty for half a day. Single requests are retried only here, in the gate; jobs never retry requests themselves.
- **Urgent requests.** A request marked urgent (the leaders and mayors loads, which conflicts and elections wait for in the live-data chain) goes ahead of the queue and may use one extra slot kept for urgent requests, so a slow bulk query already running (Wikidata's cities or companies) never holds it up; the minimum gap still applies, so Wikidata gets at most two queries at a time. Ordinary requests never use the extra slot.
- **Health.** `hostHealth()` (state, load, requests, average latency, retries, skips, last error) is in `/api/provenance/status`, `/api/net/hosts` and the Data page's *Network* card.

### Background jobs: the scheduler

Everything the terminal reads without being asked runs as a job of one scheduler (`server/schedule.ts`): the news feeds (a run is fresh when nine in ten of the feeds that answered within the last week were read, so a feed down for good does not keep the job retrying), the live-data chain, election results, market moves, central banks (policy rates, inflation and decision markets), the calendar and its results, sanctions, tariffs, US fiscal data, reserves, shipping, disaster alerts, travel advice, unrest, every connector of the knowledge web, the first-screen warm-up, alert deliveries, and housekeeping (the change feed's 120 days, cache files, the audit in the change feed). Nothing else in `server/` sets a timer to refresh data (`npm run check:schedule` scans for one); the exceptions are sub-minute plumbing that is not a refresh: live.ts merges events and pings streams, obsidian.ts syncs vaults, net.ts and providers.ts pace requests. A module that races a slow answer or paces itself uses `sleep(ms)` or `raceTimeout(promise, ms, fallback)` from `server/schedule.ts` (hazards.ts limits how long a build waits for a slow feed this way), so it needs no exemption.

- **Real clock time.** A job's next due time is a wall-clock time kept in the key-value store (`sched:<id>`), and a ticker compares it with `Date.now()` every minute (a wake timer covers due times within the next minute and the spacing between starts). Node's timers count awake time only (Linux's monotonic clock and macOS's stop while the computer sleeps), so a timer alone would wait out the rest of its interval after a wake; the ticker runs whatever fell due on its next tick.
- **Gaps.** A tick that finds the wall clock moved more than 150 s since the last records a gap: *asleep* when the wall clock moved at least 90 s more than the process's monotonic clock, else *stalled* (the process was paused, or its event loop blocked). A start that finds the last tick older than 150 s records *not running*. Jobs that fell due run with reason `catch-up`, and the gap records when they all had (`gaps()`, the last 20). Tested live: a server paused with `kill -STOP` for 3.5 minutes recorded a stalled gap and caught up its 20 due jobs on resume.
- **When jobs run.** Every job runs once at start after its `firstDelayMs`, then `everyMs` after the start of its last fresh run (`nextInMs` asks for sooner). At most 4 run at once (a `light` job, which reads no data source, is not counted), starts at least 3 s apart, by `priority` (1 first) and then by how far behind each is as a share of its interval; a job never runs twice at once. `runJobNow(id)` runs one at once (the Data page's *Run now*, `POST /api/jobs/:id/run`, signed in, as the connector route), and `runJobSoon(id, ms)` within `ms` (several asks make one run; one during a run means one more after it).
- **One retry ladder.** A run that throws, or returns `fresh: false` (a part failed, or only an older copy was available), is due again after 5, 15 and 45 minutes, then every quarter of its interval (at least 5 minutes, at most 6 hours), never later than its regular time; a fresh run resets the ladder, and a start, catch-up or manual run starts it afresh. `fresh: false` keeps the last success (`lastOkAt`) but not the last fresh run.
- **Overdue and frozen.** A job is *overdue* when it has had no fresh run for `overdueMs` (default twice its interval and an hour) of running time: downtime is subtracted, and nothing is judged until the job was tried after the last gap, so a computer that was off is not an alarm. It is *frozen* when a fresh run reports `newest` (the newest date the source itself carries) older than `expectNewestDays` (a run on an older copy says nothing about whether the source still updates). Entering either state records a change of kind `source` (*Data sources stopped or recovered*, 📡, importance 5, no entity, key `source:<state>:<id>:<since>`), leaving it one at importance 3. Changes are queued and recorded when their clock hour ends: more than three of one state in one hour become one summary (`source:<state>:summary:<hour>`), since the network being down stops every source at once. An ok run whose copy is older than its interval plus 10 minutes is marked *did not refresh*: a cache lifetime longer than the interval, or a read without `ctx.maxAgeSec`. It is a note beside the job's state, not a state of its own: such a run is not retried early.
- **What a run gets and returns.** `run(ctx)` gets `reason` (`start`, `regular`, `retry`, `catch-up`, `manual`, `soon`), `lastSuccessAt` (the last fresh run, kept across restarts: measure "what is new" from it), `gapMs` (how far behind, beyond one interval) and `maxAgeSec` (the interval less 10%, at most 10 minutes: read with `cached(key, ttl, fetch, { maxAgeSec: ctx.maxAgeSec, grace: 0 })` so every run fetches what is due). It returns `detail`, `fresh`, `fetchedAt` (the oldest copy relied on), `newest`, `recorded`, `changed`, `counts` and `nextInMs`.
- **The cache's part** (`server/cache.ts`): `maxAgeSec`; conditional requests (`cached(…, { conditional: true })` hands the held copy's ETag and Last-Modified to the fetcher, `fetchConditional` returns `NOT_MODIFIED` on a 304, and the copy's retrieval time moves without a payload change or a publish); `headInfo(url, { redirect })` for HEAD and redirect checks; `invalidate(prefix)` (a per-prefix epoch in the key-value store: copies fetched before it count as expired); `requireRows(rows, min, what)` (an empty or implausibly short answer is a failure, so the last good copy stays, labelled stale); provider health kept across restarts; the hourly `cache-maintenance` job removes cache files neither written nor read for 90 days (a read marks its file's access time, once a day per key, so a copy kept for years and read every few minutes stays).
- **The change feed's part** (`server/changes.ts`): `emitNew` keeps the current snapshot's keys first when trimming (an item still listed is never announced again), never takes an empty first snapshot as its baseline (`minBaseline` refuses a small one; producers whose "nothing now" is a real state, such as a list of changes or reminders within 24 hours, pass `minBaseline: 0`), and `lateChange(change, since)` marks what was found after downtime (one importance lower, the detail says since when).
- **Status.** `jobsStatus()` (in `/api/provenance/status` with `gaps`, `keys`, `onView` and `scheduler`) gives each job's state (*ok*, *running*, *retrying*, *stale copy*, *overdue*, *frozen*, *failed*, *not run yet*), last run, last success, last fresh run, last new information, next run and whether it is a retry, newest data, data age and detail or error. The Data page's **Sources** table shows it; the status line counts stopped, failing, frozen and retrying sources and says when the terminal is catching up. The audit adds `source-overdue` and `source-frozen` issues; the hourly `audit-to-feed` job (also asked for after the live data or the web changed) records schedule warnings, with or without an entity, at importance 5.
- **On view and keys.** Reference data fetched only when a page asks is declared with `registerOnView({ id, label, sourceIds, why })` and listed on the Data page with its reason. A source that needs a key or a terms acceptance calls `registerKey({ env, label, required, unlocks, signup })`; the keys card lists each, set or not (never its value), and the feature says `needsKey(env)` where its data would be.
- **Running without the owner.** `bash start.sh --service` installs a background service with the keys set in its environment: a systemd user unit with `Restart=always` (and an offer to enable linger, so it runs while logged out), a macOS LaunchAgent with `RunAtLoad` and `KeepAlive`, or on Windows (Git Bash) a Startup-folder script that starts the terminal again when it stops; `start.cmd --service` does the Windows part from Command Prompt, and `--print-service` shows the file without installing it. The server logs a stray promise rejection and carries on, and exits on an uncaught exception so the service manager starts it again; the scheduler then catches up.

A worked example (a module's loop as a job) is in `docs/ADDING_FEATURES.md`.

### Cross-source agreement

The World Bank and the IMF publish the same headline figures. The `cross-source-checks` connector (`server/agreement.ts`, daily) compares, for every country, the World Bank's latest figure with the IMF's for the same year:

| Figure | World Bank | IMF | Tolerance |
|---|---|---|---|
| GDP, current US$ | NY.GDP.MKTP.CD | NGDPD | 3% |
| Real GDP growth | NY.GDP.MKTP.KD.ZG | NGDP_RPCH | 0.5 points |
| Inflation, consumer prices | FP.CPI.TOTL.ZG | PCPIPCH | 0.5 points |
| Unemployment | SL.UEM.TOTL.ZS | LUR | 1 point |
| Current account, % of GDP | BN.CAB.XOKA.GD.ZS | BCA_NGDPD | 1 point |
| Population | SP.POP.TOTL | LP | 2% |

Levels are compared by their difference as a share of the mean of the two figures; rates by percentage points, or 5% of the figure when that is more (very high inflation). Within the tolerance the figures agree, up to three times it they differ, beyond that they conflict. The current year (IMF projections), figures older than six years and aggregates such as the world are skipped. Conflicts go to the consistency audit (category `source-figures-conflict`; unemployment as information only, since the World Bank uses ILO modelled estimates and the IMF national definitions), to the change feed once per country, figure and year, to the Data page's *Cross-source checks* card and to the *Cross-checked figures* card on country profiles. API: `/api/quality/agreement`, `/api/quality/agreement/:iso3`.

### Live updates

`server/live.ts` turns data changes into events for open pages. Producers call `publish(source)`, and only when something a page may be showing changed:

- **The cache.** `cached()` fingerprints each payload and publishes its provider prefix when a copy it held before now reads differently. A first fetch is not announced (whoever asked has it in the answer), nor is the same data with a newer retrieval time.
- **The knowledge web.** A connector run that succeeded and changed something publishes `graph` and `connector:<id>`. A failed run, or one that found exactly what the web already had (`ConnectorRun.changed === false`, used by the half-hourly news links), publishes nothing.
- **Background jobs.** News publishes when a refresh added headlines; the calendar when it reads differently from the last announcement (one fingerprint covers rebuilds and the 15-minute results check); election details when a Wikipedia article was revised; sanctions, tariffs, budgets and reserves after each successful run. Each loop is also announced after its first run since start (`publishRun`), because pages opened before it were told "still loading". Market checks publish nothing themselves: a move enters the change feed and changed quotes come through the cache.
- **The change feed** (`changes`) and the start-up and 12-hourly live-data refresh (`live-data`, when at least one loader succeeded).
- **Private data.** `publish(source, userId)` reaches that account's pages only: every successful write through a private route (`account`), and notes changed from the Obsidian side (`notes`). So a second window or device shows the change within seconds, and nobody else is told.

Bursts are merged into one event, at most one every 2 s (`LIVE_MERGE_MS`), and sent over Server-Sent Events at `GET /api/live` (`Cache-Control: no-transform` keeps compression from buffering it; a comment line every 25 s keeps it open). The greeting carries the server's start time and the number of the last event that concerned this page, so a page that was away, or a restarted server, triggers a catch-up. `GET /api/live/state` returns the same two values for pages that poll.

The stream needs no sign-in and holds a socket open, so it is limited: `LIVE_MAX_STREAMS` (200) in total and `LIVE_MAX_PER_ADDRESS` (20) per address (behind a proxy on the same machine, the address the proxy reports), answered with 503 and `Retry-After` beyond that. A client that stops reading is dropped once 64 KB are queued for it. `/api/provenance/status` reports open streams, refusals and drops.

In the browser, `src/api.ts` registers every mounted `useApi` view.

- **One stream per browser.** A browser allows a site six connections, so the window that holds the Web Lock `git-live-stream` opens the stream and repeats what it hears on a `BroadcastChannel`; the other windows listen. When the holder is hidden or closed, another visible window takes over. Without Web Locks (an old browser, or plain http from another machine), or when the server refuses a stream, the page asks `/api/live/state` every 5 s instead. Hidden windows do neither and catch up when shown.
- **Rounds.** An event marks the moment data changed (`changedAt`); views whose answer was requested before it are fetched again, at most one round every 5 s however fast events arrive. A view opened later from the cache is compared with the same moment, so it shows the cached copy at once and refreshes it. Every 15 s, views older than their TTL (at least 30 s) refresh while the tab is visible. Views with a TTL of 6 h or more (`REFERENCE_TTL_MS`: the source list and the feed registry) hold reference data and refresh by TTL only; `useApi(path, ttl, { live: false })` opts a view out entirely.
- **Refreshes are silent.** No loading state; an identical response keeps the same object, so nothing re-renders; a refresh that fails for a passing reason keeps the last good data and is tried again after a minute, then less often. A 401, 403, 404 or 410 is an answer, not a hiccup: the view's data is taken down and its error shown, and a 401 on something that was showing makes the page check who is signed in.
- **Sessions.** Signing in or out reopens the stream as the new account and tells the browser's other windows, which check the session and drop what they hold if it changed.

The top bar's **Live** indicator (`LiveBadge`) shows the connection: "Connecting…" turns to "Offline" after ten seconds without one. Screen readers are told only when the connection is lost and when it is back.

### Calendar dates read live instead of typed in

- **Central banks.** `server/bankSchedules.ts` reads the Federal Reserve, ECB and Bank of England schedule pages daily. The readers take dates only from the cells or list entries that hold them (`parseFomc`: a month cell and a days cell; `parseEcb`: a date that starts its entry, Day 2 of a monetary policy meeting; `parseBoe`: a weekday and date that start a table cell), never from sentences. A reading is used only if it looks like a schedule and agrees with the hand-checked list (`acceptSchedule`): at least three dates, weekdays only, at most eight a year, meetings from 45 days ago on at least three weeks apart and none more than about two years away, no checked date missing inside the span the page covers, and no page date within ten days of a checked date the page lacks. That last case is a moved meeting: the reading is not used and the checked date is shown as "to verify" with the page's date. Otherwise the calendar keeps the checked list and says why in its status.
  - Labels: a checked date the page confirms is "official" (read live); a date only the page has is "bank's page"; if nothing vouches for the reading it is "unconfirmed", gets no reminder and no result. A reading is vouched for by a checked date it contains or by a date an earlier vouched-for reading already had, so the checked list starts the chain and the daily readings carry it on (kept in the key-value store, with page-only meetings already held, which stay listed for the 45-day look-back after a page drops them).
  - A page that cannot be read: the last reading is used for a week, with a line in the status; after that the checked list.
  - The audit's "schedule ends" check looks at the hand-checked list: a note when the page extends it, a warning when nothing does. The Bank of Japan and the Bank of Canada keep their checked lists.
- **Meetings of organizations.** `server/web/events.ts` (connector `wikidata-events`: after each successful organizations run, and daily) asks Wikidata for events organized by an organization in the web, in a series one of them organizes, or part of one, from 45 days ago to 400 days ahead, with the precision of each date; only dates known to the day are used. Nothing names a summit or an organization: the list follows the web. The calendar merges these with its hand-checked IGO dates (`sameMeeting`: an organization in common, starts within three days, titles sharing two telling words): the checked entry stays and says whether Wikidata has the same dates or others; two Wikidata items for one meeting are listed once, and a curated summit event that is also a checked entry is listed once. Wikidata-only events are labelled "Wikidata" (community-edited, confirm with the organizer) and graded by their title alone (summit 5, ministerial meeting, assembly or conference 4, other 3), which keeps them under the reminders' threshold.

### Function codes, command line and workspace

How professional terminals are operated, and what this product takes from them, is in [TERMINAL_RESEARCH.md](TERMINAL_RESEARCH.md). In the code:

- **One registry of functions**: `shared/functions.ts`. Each function has a code, a title, what it shows, examples, related codes, the entity types it acts on, and where it lives (a page with fixed query parameters, a page that takes the entity as a parameter, or a section of the profile). `parseCommand` splits typed words into entity words, a code and parameters; `commandUrl` turns a function and resolved entities into an address (or a plain error saying what does apply); `fnAt` reads back which function an address shows. Some profile sections exist for only some entities of a type (sanctions lists for the EU and UN, a budget for the EU, stocks for four commodities): `SECTION_ONLY` lists them, the profile page reads the same list, and `fnAppliesTo` checks it, so the function bar never offers a jump to a section the profile does not show. The command line, the function bar, help, search, the workspace and the checks all use it; nothing else lists functions. `npm run check:terminal` runs every example in the registry and checks that codes never collide with country codes.
- **Entity resolution**: `server/command.ts`, `GET /api/resolve?q=&max=`: three- and two-letter country codes, exact names, aliases and tickers, then strong partial matches; for two entities every split of the words is tried ("south korea japan"). Ambiguous names come back with alternatives, and the client takes the alternative the function can act on (Georgia the country for `GOV`, not the state when the function wants a country). An entity's own names and aliases beat other languages' labels from Wikidata (`EU` stays the European Union although the United States carries the French label "ÉU"); a name several entities share is used for the better known one but not marked exact, so the status line says what it was taken for; an entity id (`state:US-GA`) names exactly that entity, which is how a list row runs a function on the very entity it shows. A code first whose whole phrase names an entity exactly opens the entity ("News Corp" is not `NEWS` on "corp").
- **Running a command**: `src/command.ts` parses, resolves, falls back to the loaded entity for a bare code, navigates, keeps the history (localStorage, 50) and sets the message the status line shows. Input never dead-ends: an entity opens its profile, anything else goes to `/find`.
- **The loaded entity**: `AppCtx.loaded` in `src/state.tsx`, per window (and per workspace pane), set by the profile and by any address that names an entity. In a pane, `PaneShell` does this itself and after a reload keeps the entity the pane had; the first report of a pane that has just appeared (a reload, a layout that grew again, a tab first shown on a narrow screen) is marked `initial` and brings the pane to its link group instead of moving the group.
- **Keys**: `src/keys.ts` holds every shortcut with a test for the key event; the code that handles a key asks the registry, and the key page (`KEYS`, `/help?view=keys`) lists the same entries. Single keys never fire while typing in a field or a note.
- **Workspace** (`BOARD`, `src/pages/BoardPage.tsx`, `src/board.ts`): each pane is an iframe of the app named `git-pane-N`, where `src/main.tsx` renders `PaneShell` instead of the full shell, so router, scroll, state and the map are isolated per pane. The page and its panes talk with `postMessage` (same origin, parent ↔ frame only, so two workspace tabs never cross-talk): a pane reports its address, its loaded entity and focus; the page tells a pane its link group, whether it is active, and the entity its group moved to, which the pane follows by re-running its own function for that entity (`fnAt` + `commandUrl`; a function that does not apply to the new entity stays). The live-update stream stays one per browser however many panes are open. Workspaces are kept in this browser, and saved ones with the account (`/api/prefs` key `boards`); a stored workspace can only point a pane at this app's own pages (`safePaneUrl`).
- **Monitors**: `src/components/Tick.tsx` flashes a number that changed while on screen (never on first paint, an arrow as well as a tint, no animation under reduced motion). `server/marketBoards.ts` builds the share-index board (the largest economies by GDP from the economy weights, a small typed table from country to index symbol, and a `missing` list for symbols that returned nothing) and the currency cross table (from the per-dollar rates the currency board already loads; yesterday's rates are derived from the day's change, so no further requests).
- **Export**: `src/components/TableTools.tsx` finds the data tables on the page when its menu opens; `src/tableExport.ts` turns rows into tab-separated text or CSV with the page address and time (tested offline in `npm run check:monitors`). A cell's lines stay apart ("Argentina · #24 by GDP"); a column marked `data-export="skip"` in its heading and rows (the charts) is left out; a cell starting with `=`, `+`, `-` or `@` that is not a plain number gets a leading apostrophe, so text from outside sources never runs as a formula.
- **Appearance**: `src/appearance.ts` sets `data-density` and `data-moves` on `<html>`; `--up` and `--down` colour every price move (status colours `--good`/`--bad` stay for ok and failed), and `[data-density="compact"]` tightens tables, cards and gutters (`src/styles/monitors.css`).

### Map layers and points registered by features

`server/mapRegistry.ts` lets a feature module add to the map without editing the map routes. `registerLayer(id, fn)` adds a country-colouring layer: `GET /api/map/layer/:layer` asks the registered layers first (an id matches itself and `id:variant`), then the built-in ones. `registerOverlay(id, fn)` adds points drawn over any layer; `GET /api/map/overlays?ids=a,b` returns each overlay's points (most important first), its categories, what dot size measures, its sources, retrieval time and staleness, and reports a failing or unknown overlay in `errors` without failing the others. Every point carries its `sourceId`; a link to the provider's page is kept only when it points at the provider. On the client, `src/map/overlays.ts` gives each overlay its label, words (`MAP earthquakes` turns it on when no layer has that name) and colours per category; `MapConfig.points` holds the ones that are on, `/?points=` turns them on from a link, and `WorldMap` draws them as one circle layer above the countries (small dots over big ones). A click on a dot opens its card instead of selecting the country under it; the legend lists the first few points as buttons, since dots on a canvas cannot take keyboard focus. `nameProvider(prefix, label, sourceId)` in `server/cache.ts` names a module's cache prefix on the Data page. The first overlay is `quakes` (`server/hazards.ts`, USGS); `npm run check:map` tests the registry, the parser and the client helpers offline.

### Shipping lanes and ports (IMF PortWatch)

`server/shipping.ts` reads five public ArcGIS FeatureServer layers of IMF PortWatch, pinned by name (`PW_LAYERS`): `Daily_Chokepoints_Data`, `PortWatch_chokepoints_database`, `Daily_Ports_Data`, `PortWatch_ports_database` and `portwatch_disruptions_database`. ArcGIS answers HTTP 200 with an `error` object when a layer is gone or a query is refused; `checkArcgis` turns that into a failure that names the layer, which the cache records for the Data page (prefix `portwatch`). Queries respect each layer's record limit (date filters, `orderByFields` and `resultOffset` paging, with the next page starting after the rows actually returned); aggregates use the provider's own statistics (`outStatistics` with `groupByFieldsForStatistics`): the 2025 averages per chokepoint in one request, port calls and tonnes per port or per country in two.

| Data | Provider | Freshness / cache | Quality label |
|---|---|---|---|
| Daily ships through 28 chokepoints, by vessel type; daily port calls and cargo tonnes; ports' shares of national sea trade | IMF PortWatch (Kpler, UN Global Platform), AIS-based, weekly on Tuesdays, 2–8 days behind, revised | 12 h (`portwatch:*`, served expired for up to 12 h more while it refreshes) | estimate; the averages, changes and totals are labelled as the terminal's own calculations |
| Disruption register (events, alert levels, dates, affected ports and chokepoints) | IMF PortWatch with GDACS | 12 h | as the register gives it; never explained by the terminal |

- **Chokepoints**: `buildChokepoints` aligns the daily rows on calendar days (rows without a date or id, outside the range or repeated are counted and skipped; a negative count is missing) and works out, per chokepoint, the 7-day average total and by vessel type, the same calendar days a year earlier (`shiftYears`; 29 February becomes the 28th), the change (null when either window lacks a day), the 2025 daily average, a 53-point weekly sparkline and, per request, a 365-day 7-day moving average by type (`chokepointSeries`). Rounding is half away from zero, so falls and rises of the same size read the same.
- **Points**: overlay `chokepoints`, one point per chokepoint with a position, level by change (`down50`, `down15`, `flat`, `up15`, `nocmp`, in `shared/shipping.ts`, shared with the client; judged on the change as written, so the colour and the percentage beside it agree), size = ships a day on a square-root scale, label such as "Strait of Hormuz · 2.7 ships a day (7-day average), −96% on a year earlier", detail with the vessel-type split, the year-earlier figure, a few-ships caveat below 5 a day, and up to two current events from the register in its own words.
- **Country layer**: `portcalls` compares each country's port calls over the last 28 days with the same days a year earlier, from two grouped statistics queries. A country is compared only when both windows have every day for the same number of ports, and only from 30 calls a year earlier.
- **Alerts**: change kind `shipping` ("Shipping disruptions"). Weeks run Monday to Sunday and end on the last Sunday on or before the latest day (`weekEnd`). A fall is a run of weeks, up to the latest, each 30% or more below the same days a year earlier, after four weeks that were not, at a chokepoint with at least 5 ships a day a year earlier; `fallChanges` follows it for up to 12 weeks. It is reported when it begins (`shipping:fall30:<chokepoint>:<ISO week it began>`) and once more if it deepens to half or more (`shipping:fall50:…`, same week, same `grp`, so views show the deeper), each step in the week it is first reached if that is the latest week or the one before (a missed refresh catches up). Only the deepest step reached is offered, so a fall that is down by half in its first week is reported once; the keys do not depend on the weekday of PortWatch's latest day, so nothing is recorded twice. Importance 7; no entity ids, because PortWatch's chokepoint list names no countries, so alert rules (which match changes by entity) do not deliver them; the shipping page lists them. The `shipping` job runs 90 s after start and every 6 hours (retried by the scheduler when PortWatch did not answer), needs a fresh copy (never a stale one) to emit, and calls `publishRun('shipping', …)`.
- **Register**: `parseDisruptions` keeps the register's events newest first (rows without an id or a name, and repeated ids, are skipped) with their type, alert level, dates, countries and affected chokepoints and ports. Affected ports are named from the port list (`portwatch:ports:names`: id, name and country of every port, three pages, kept 7 days); if that list cannot be had the register still loads and counts the ports. The layer's last edit is shown, since the register is edited only when PortWatch sees fit.
- **Ports**: `buildCountryPorts` ranks a country's ports by the average of PortWatch's import and export shares and compares port calls and tonnes over 28 days with the same days a year earlier, for every port from one grouped query; totals add up only ports with complete windows and say how many were left out. Register events at the country's ports are listed when still open or within the year.
- **Routes** (registered from the module by `registerShippingRoutes(api)`): `GET /api/shipping` (chokepoints, levels, the register and its last edit, latest date, data age, citations, method), `GET /api/shipping/chokepoint/:id` (one chokepoint's year by vessel type) and `GET /api/shipping/country/:iso3` (ports). The call sits before `api.use(priv)` in `server/index.ts`: routes added after it are answered by the private router's sign-in check.
- **Client**: `src/pages/ShippingPage.tsx` (function `LANE`), `src/pages/profile/PortsSection.tsx` (card `ports`, `EGY LANE`), shared pieces in `src/pages/shippingBits.tsx`, styles in `src/styles/shipping.css`. Every view carries the citations PortWatch asks for: "Sources: Kpler; UN Global Platform; IMF PortWatch (portwatch.imf.org)" and, for the register, "Sources: GDACS; IMF PortWatch".
- **Checks**: `npm run check:shipping` runs offline on synthetic answers in PortWatch's exact schema (`scripts/fixtures/shipping/portwatch.mts`; no real PortWatch data is kept in the repository while the IMF's terms on redistribution are unclear).

### Disasters and hazards

`server/hazards.ts` serves GDACS disaster alerts beside the USGS earthquake overlay; the parsers and rules are pure functions in `server/hazardParse.ts` (no network, no state). Every 15 minutes it reads GDACS's RSS feeds first (`rss.xml` while the search copy is missing or old; `rss_eq_3M.xml` and `rss_tc_3m.xml` hourly, for the exposure figures) and the Copernicus EMS rapid-mapping activations (hourly, pages of 50 back to 90 days; EMSR codes only), then the event search: Orange and Red alerts of 90 days, and the Green alerts going on now (earthquakes, cyclones, floods and volcanoes of 5 days, droughts of 30). Cache lifetimes are a minute short of the round (14 minutes for the 15-minute lists, 59 for the hourly ones), so every round fetches again: with a lifetime equal to the round, a copy a few seconds short of it would be kept and the lists fetched only every other round. GDACS answers a search that finds nothing, and a page past the last, with 204 No Content, read as an empty page. The 90-day list of Green alerts (about 16 pages) is searched in ten-day blocks fixed to the calendar (`greenBlocks`). The window always spans ten blocks, cached in ten slots under `gdacs-green:block:<n>` (block b in slot b mod 10, so the block that enters takes the slot of the one that leaves and the cache never grows); the key-value record `hazards:green-blocks` says which block each slot holds and when it loaded, and a copy of another block is never read as this one. `loadGreenBlocks` asks after each round for the blocks that are missing or due (recent ones daily, older ones weekly), one at a time, newest first, stops at the first that fails and then waits a minute, so a busy GDACS gets one failing request per round, not sixteen; the run is marked over in a `.finally` on its promise, since a run with nothing due never waits. A block whose copy was taken before its last days (and before the 5-day list covers them) does not count, so the record is not called complete after days of failed searches. Each list is cached under `gdacs:`, `gdacs-green:` or `cems:`; the searches serve the last copy while a fresh one loads (a busy search never holds the list up), the first build waits only seconds for a search with no copy, and a search that lands later triggers one more round (after any build under way, which read the list before it landed). Records are merged per event (`eventtype` + `eventid`): the search's record first, the RSS adding exposure, and a later update in the RSS winning over an old copy of the search. The module registers the overlay `disasters` (label "level · what · where", size the alert level, detail with dates, severity, exposure and how the alert evolved, a link to the GDACS report, the first named country as the entity), the layer `hazards` (the highest level per country over 30 days, ordinal red / orange / green / none, "none" only when every list is complete), the change kind `hazard` (key `hazard:<event>:<level>`, so an upgrade is a new change; alerts first seen when they were not news are remembered, so a routine update stays quiet), and the routes `GET /api/hazards?type=&level=` (the listed alerts in the groups current, recent and green, counts, the week's strongest USGS earthquakes, satellite mapping, feed status, coverage and the disclaimer) and `GET /api/hazards/country/:iso3` (90 days; USGS earthquakes are not matched to countries; a code that is neither a known country nor named by GDACS answers 404). Stored state is bounded: `hazards:peaks` (the highest level seen per alert, at most 20,000) and `hazards:history` (levels seen here, at most 12 per alert and 3,000 alerts) are pruned only when the list is complete, so an outage that leaves the list to the RSS feeds erases nothing; `hazards:quiet` keeps at most 5,000 keys and `seen:gdacs-alerts` 20,000. Copernicus activations carry the per-activation credit of the service's citation guidelines and are shown beside a GDACS alert of the same kind, country and dates as mapping "at the time" (Copernicus does not name GDACS events). `server/index.ts` calls `registerHazardRoutes(api)` with the public routes, before the private router is mounted. `publishRun('hazards', changed)` tells open pages. Freshness: 15 minutes (the 90-day Green list: recent blocks daily, older ones weekly); quality label: estimate. The page is `src/pages/HazardsPage.tsx` (function `HAZ`); the profile section and the alert table it shares are in `src/pages/profile/HazardsSection.tsx`. `npm run check:hazards` tests, offline, the parsers on trimmed real samples (and broken records, and GDACS times read in another time zone), the rules, merging, the overlay, layer, change feed and routes (and that they answer readers who are not signed in), staleness and the fallback to the feeds (and what they leave out), an outage of the search, a fetch every round, a search landing during a build, a cold start while the search hangs, the 204 No Content answers, the Copernicus pages, filter and credit, and the block loader (newest first, one failing request per round, only missing or due blocks asked for, slots taken over, copies that do not cover their block).

`server/outbreaks.ts` adds WHO's disease outbreak notices to HAZ; the parsers and rules are pure functions in `server/outbreakParse.ts`. Two jobs, registered from `startHazards()` (so `server/index.ts` and `npm run check:sources` start them with HAZ): `who-don` (group world, every 3 hours, `expectNewestDays` 45) asks WHO's last-edited field (`$select=Id,LastModified&$orderby=LastModified desc&$top=1&$count=true`) and downloads the list (every notice dated within 400 days by `PublicationDateAndTime`, pages of 100, `$select` of the nine fields kept) only when that answer changed: the answer is kept with the cached copy as its validator (`cached(…, { conditional: true })`, the fetcher returning `NOT_MODIFIED`), so an unchanged WHO moves only the retrieval time. `requireRows` and WHO's `@odata.count` make an empty or short list a failure, so the last good copy (`who-don:list`) stays in use labelled stale. `parseRows` keys each notice `who-don:<DonId>` (WHO gave one number to two notices in 2022 and 2020: the later gets `:<its id>`; a number without its year, or none, gives `who-don:<WHO's id>`), links it by its `UrlName`, and reads the disease and places from the title WHO's page shows (`shownTitle`: `OverrideTitle` when `UseOverrideTitle` is set, else `Title`; `parseTitle`: the first separator after which everything is places, then a place-first title, then "in <place>", then a partial match; `resolvePlace` uses `resolveCountry` from `server/hazards.ts` with WHO's own spellings; regions only from region words). `announce` keeps its own seen set (`who-don:seen`, current keys first): the first fresh run is a silent baseline; a notice is news when WHO dates it since the last good run (an hour's margin) or within 7 days, whichever reaches further back, at most a year; after time off the newest 12 are recorded through `lateChange` and any more in one `who-don:summary:<since>` change (both jobs count as behind only when `ctx.gapMs` is at least an hour, as HAZ does: every regular run starts a moment after its due time, so `gapMs` is a few milliseconds above 0 even on time; an end is judged late by its statement's own date and time, not its day). `who-emergencies` (every 6 hours, `expectNewestDays` 21 on WHO's news list, which goes quiet for up to 13 days over the year end) keeps `EMERGENCIES` honest: it reads WHO's news titles since its last check (`who-don:statements`, incremental with three days' overlap), opens each newer Emergency Committee statement about a listed emergency, and other news naming its disease (`related`; kind `'related'` in the stored item), at most three pages a run (statements first; a backlog asks `runJobSoon('who-emergencies')` for another run in two minutes; a page that fails four reads is settled as unreadable), and keeps `statementVerdict`'s word (the Director-General's determination); each run also reads WHO's page of IHR Emergency Committees (`ongoingCommittees`: the links under "Ongoing emergency committees"; undefined, never "none", when the page lacks that list), conditionally (`fetchConditional` with the reading's Last-Modified kept in `who-don:statements`: WHO's 304 confirms the reading as of the run and downloads nothing; a failed read keeps the reading, and the run's `fetchedAt` is then that reading's time) and stores, per row, the last read that listed its `committee` (`listed`); `emergencyStatus` derives in force, ended or to verify (other news confirms only "continues"; one that seems to end it makes it to verify; an unreadable statement within 30 days of the last determination known, read or checked by hand, is that meeting's companion; a statement still being retried is no doubt; a row whose committee the page no longer lists is to verify), and `current` (in force, a determination within 180 days, statements read within 30 days, listed on the page within 30 days) decides importance 9. An end or a new declaration is a change (`who-don:pheic-ended:<id>:<date>`, `who-don:pheic:<news id>`); `emergencyIssues` gives the audit warnings, registered by `server/outbreakAudit.ts` (imported by `server/index.ts`, so the hazards checks need not load the audit). It registers the change kind `outbreak`, the layer `outbreaks` (categorical by family, "several" when a country's notices differ, "none" for every country no notice named, since the list is complete), the cache prefix `who-don`, and the routes `GET /api/outbreaks?family=` and `GET /api/outbreaks/country/:iso3` (365 days), from `registerHazardRoutes`. Pages read the job's copy only (`heldCopy` until the first run): WHO is read by the jobs alone. Client: `src/pages/profile/Outbreaks.tsx` (the HAZ page's card `#outbreaks` with its own fetch and family filter, and the part of the profile's `#hazards` card), styles in `src/styles/hazards.css`, the layer in `src/map/layers.ts` (group Conflict & security). `npm run check:outbreaks` tests, offline on WHO's own answers: the parser on 68 real and malformed titles and on all 380 notices since 2020, the grouping, keys and links, the request's fields, the last-edited check, the 90-day layer and its colours, the 365-day list, the routes, the emergencies (continuing, ended, unreadable, declared, unread for a month, silent for six months; a release that confirms one, news that seems to end one, a companion of the hand-checked meeting, a page that never loads or is still being retried, a backlog of pages; WHO's page of committees listing a row, no longer listing it, listing one the list lacks, failing, or losing its list for a month), one change per new notice and none on a reload, the alert rules, and on the scheduler's pinned clock: a run with no page request, a failure and an empty or short answer keeping the last copy and retried within 5 minutes, a catch-up after days off once and marked late, the cap and its summary, and a frozen source.

### Official travel advice

`server/travelAdvice.ts` reads what governments advise their citizens about travel to each country: the US State Department travel advisories API, Canada's open-data travel advice, the UK FCDO's advice through the GOV.UK Content API and, only with `TRAVEL_ADVICE_GERMANY=1`, the Auswärtiges Amt open-data warnings. One reader per government turns its answer into `Advice` records keyed by ISO3: the government's own code for its level (`code`, compared between runs), its words, the terminal's step (`tier`, 1–4, used only for "highest of"), advice for parts of the country (`parts`), its own date, what it says changed, and its page. Country codes: the US advisory's address (`destination.dnk.html`), never its Category field (State Department codes: CH is China); Canada's ISO2 (`XK` is the terminal's `UNK`; "Israel and Palestine" covers both; the Azores and Canary Islands are regions); the UK page's country name, with a small table for pages that cover several places; Germany's ISO3, then ISO2.

The `travel-advice` job (5 s after start, then every 6 h; a run in which a government could not be read afresh is not fresh, so the scheduler tries again after 5, 15 and 45 minutes) reads the US, Canadian and German lists through `cached()` (prefixes `advice-us`, `advice-ca`, `advice-de`, TTL just under the interval) and the UK index (`advice-uk`); `ukToRead` picks the countries whose update time differs from the one stored with their document (key-value store `travel:uk:docs`), so only those are fetched (`www.gov.uk`: 2 at a time, 250 ms apart). Each government's new codes are compared with the last ones it gave (`travel:last`); a different code becomes a change (`registerChangeKind('travel', …)`, `emitNew`, key government + country + new code + the government's date, importance by the new advice, entity the country) and is kept in `travel:history` for the WARN page and the `travel:changes` map variant. A first look, a country listed for the first time, a stale copy or a failed download changes nothing; switching Germany off forgets its last advice, so switching it on again is a new baseline. Importance is 8, 7 or 6 for the strongest advice and 5 for anything lower, so the default alert rule (5 and up) hears every raise and lowering. US levels for parts are read only from sentences that name their reason ("due to …", "for any reason") or head a list of places. A copy older than 13 h, or served after a failed refresh, is marked stale. Routes: `GET /api/travel` (every country, lean) and `GET /api/travel/place/:id` (one country, in full, with its changes), registered by `registerTravelRoutes`; both answer 503 with a plain sentence until the first run. A government not read yet is reported as such (`loading` while a run is under way, else its error), never as "lists no advice", and the map counts and cites only the governments it has read. Map: `registerLayer('travel')` with `travel:parts` (counting advice for parts) and `travel:changes` (raised or lowered in 30 days). Client: `src/pages/TravelPage.tsx` (`WARN`, `/travel`), `src/pages/profile/TravelSection.tsx` (profile card `travel`), the layer in `src/map/layers.ts`. `npm run check:travel` tests all of it offline on fixtures trimmed from the real answers (Germany's are synthetic in its schema).

### Unrest and coups

`server/unrest.ts` (function `COUP`) reads two sources through the network gate and the cache: the IMF's Reported Social Unrest Index from the SDMX API (`IMF.WHD,RSUI,1.0.0`, the last 36 months of every series, cache key `imf-rsui:last36:v1`, one day) and the Powell & Thyne coup list (cache key `coups:list:v2`, seven days; v2 since rows carry their former state), whose CSV name changes with each version, so the authors' dataset page is read first and its newest CSV link followed (`findCoupFiles`: newest by the date in the file name, then the link the page calls current, then the later upload of the same name; a newer version offered only as a spreadsheet is reported as `newerNotRead`, and the page's dated note is kept as `pageNote`). A file under 100 rows or without the expected columns is refused, as is an IMF answer with fewer than 100 countries (`RSUI_LIMITS`), and the last good copy stays, marked stale when the refresh loop could not replace it. The readers and rules are pure functions in `server/unrestParse.ts`: `parseRsuiXml` (structure-specific SDMX XML; missing, empty, negative or non-numeric values are left out, never 0; the IMF's KOS and WBG become the terminal's UNK and PSE), `countryUnrest` (24 months ending with the dataset's newest month, so a country the IMF has not updated shows its gap; a flag in the country's own newest month is `provisional`, since the IMF's peak test needs the month after it), `unrestLayer`, `parseCoupCsv` (columns found by name; unreadable rows skipped and counted; Correlates of War codes mapped by `cowAt` in `server/data/cowCodes.ts`: a state that no longer exists keeps its own name in `was` and the year it ended in `ended`, filed with today's country only so it can be found from there, and two codes are read by date, 365 as the Soviet Union before 26 December 1991 and 345 as Yugoslavia before 5 June 2006), `coupLayer` and `coupChanges`. Routes: `GET /api/unrest` (the `/unrest` page: every country ranked by its latest month with 24 months of bars, the flagged months of the last 12, the attempts of the last ten years) and `GET /api/unrest/country/:iso3` (the profile card `unrest`: the country's own attempts and counts, and in `former` each former state the list files with it, with its own counts), each half answering on its own when the other source fails. An attempt in a former state is never counted as today's country's on any screen. Two map layers are registered with `registerLayer`: `unrest` (each country's highest month of the last 12; `unrest:latest` for the newest month) and `coups` (by outcome since 2000; `coups:<year>` from 1950; a country whose only attempts were in a former state is `former`; states the list covers with no attempt are `none`, territories blank); their notes end with the retrieval time, since the country-layer legend shows notes but not retrieval times. A refresh loop (25 s after start, then every 3 hours; the daily and weekly cache lifetimes decide when a source is actually fetched) passes the coup list to `emitNew('powell-thyne-coups', …)` as changes of kind `coup` (`registerChangeKind('coup', 'Coup attempts', '🪖')`): one per attempt dated in the last 12 months, importance 9 for a successful coup and 7 for a failed attempt, the country as `entityIds`, the key carrying the outcome so a recode is a change of its own (grouped with `grp`, so views show the newest coding); a new row that replaces an attempt of the version before in the same country within a week is announced as a re-dating with importance 3, not as a new attempt. It then calls `publishRun('unrest', changed)`. `npm run check:unrest` tests all of it offline on fixtures trimmed from real answers in `scripts/fixtures/unrest/`.

### Leaders and tenure

`server/leaders.ts` (function `LEAD`, page `/leaders`) holds Wikidata's head-of-state (P35) and head-of-government (P6) statements on country items, current and ended; the loader is `loadLeaders` in `server/augment.ts`, which also reconciles current holders with the hand-checked records as before.

- **Statements → terms.** `termsQuery` asks for every non-deprecated statement with its start and end (P580, P582) and their precision, an acting role (P2868, P3831) and an end cause (P1534), and the person's English label or, failing that, the all-languages ("mul") one; descriptions come from `descQuery` in batches of 150 (asked for in the same query, they made the head-of-government query take about 25 of Wikidata's 60 seconds). `parseTerms` makes one term per statement; an end given as "unknown value" means ended on an unrecorded date; rows without a Wikidata person or a label are skipped. `isEnded`: an end date today or earlier, or an unknown one; a future end date is a running term, carried as `data.termEnds`, never as `validTo` (elsewhere a `validTo` means the link has ended). The cache key is `wd:leaders:v3`.
- **Office names.** `officesQuery` / `parseOffices` give today's name of each country's two offices (the best-ranked P1906 / P1313 value; it replaced a label lookup that took 14 to 25 s). `titlesQuery` / `applyTitles` give each term its own: of the country's offices of that kind, past and present, the one the person's own positions held (P39) list, chosen by the overlap of dates when there are two; none when the record matches no office or two equally. `titleOf` falls back to the generic "Head of state" / "Head of government", or, for data loaded without titles, to today's name. Both extra queries may fail without failing the load.
- **Who is in office.** `openTerms`: not ended, already begun, and not a leftover (`staleReason`: a statement with no dates, not ranked first, whose holder Wikidata records leaving that office before a successor took it, or whose other property ranks someone else first under the same office name). `pickHolders`: the preferred-rank statement unless a normal one began later, else the latest start; the rest are "verify" notes and gaps. `heldBoth`: a term is of both offices when its name is also the other office's and nobody else held that meanwhile.
- **History as links.** `historyLinks` turns every dated ended term into a `head_of_state` / `head_of_government` link with `validFrom`, `validTo`, `retrievedAt` and `data` (statement id, date precision, acting role, end cause, and `both` for a term of both offices), in the same `wikidata-leaders` batch as the current holders, so a person's earlier and current terms never dispute each other. People are matched by Wikidata id, then by name unless the namesake has another Wikidata id or a home in another country; identities are looked up in one pass before anyone is added (one lookup per added person would rebuild the name index each time). A hand-checked record that has the person in office now covers Wikidata's earlier, split terms of that spell. No nationality is inferred from an office. In `setLiveRels` (`server/graph.ts`), two spells of the same link (one ended before the other began) neither confirm nor dispute each other.
- **Departures.** `recordDepartures` keeps who held each office at the last load (key–value store, `leaders:open-holders`) and compares: a holder no longer in office whose term gained an end date within the last 120 days (or an end Wikidata does not date, for the holder shown), or whose statement vanished while someone else took office within 120 days, becomes one `leader-exit` change ("Leaders leaving office"), keyed `exit:country:<ISO3>:<hos|hog>:<QID>:<start>` so a reload never repeats it. A load that lists under 80% of the last load's holders records nothing and keeps the last state. A departed holder's "Current role" fact from Wikidata becomes "Last office".
- **Reading.** `GET /api/leaders`: current holders from the web's current links (hand-checked or Wikidata), one row when the same person heads state and government, time in office from the start of the current spell (back-to-back terms within a month join), acting holders, and `ending`: a Wikidata end date within 12 months, else the next national election that decides the office (`electionDecides`, `electionFor` in `shared/leaders.ts`: presidential votes for presidents, lower-house or general ones for prime ministers; none for monarchs). `GET /api/leaders/:iso3`: every term, merged across the two offices where one person held both, plus the gaps (open statements of earlier holders, leftovers, unknown end dates, successors not yet in office). A holder without a title of their own carries the country's name for the office (`officeName`), which chooses the vote. Both answer 503 with a sentence until the first load.
- **Where it shows.** `src/pages/LeadersPage.tsx` (world list, longest in office, terms ending; a country's timeline and table), `src/pages/profile/PreviousHolders.tsx` in the government section (`GOV`), a person's positions, and the Connections card with years. A place's former leaders stay out of present-tense views: the map preview's chips and the network graph (both rings); a person's ended offices read "Formerly head of state of" in the preview. `npm run check:leaders` covers all of this offline, on real Wikidata answers in `scripts/fixtures/leaders`.

### Central banks

`server/centralBanks.ts` (function `CBANK`, page `/cbank`) builds one row per BIS policy-rate series from loaders in `server/markets.ts` and rules in `server/cbankParse.ts` (pure functions; the time is passed in).

| Data | Provider | Freshness / cache | Quality label |
|---|---|---|---|
| Policy rates and the day each changed | BIS WS_CBPOL: the last ten days (`policyRates`, `bis:policy:latest`) and the daily values from 1 January three years back (`policyRateDaily`, `bis:policy:daily`) | checked every 3 h, downloaded after a release (about weekly); pages accept 6 h | official |
| Year-on-year inflation | IMF CPI dataset on api.imf.org (`imfCpi`, `imf-cpi:yoy`); BIS WS_LONG_CPI (`bisCpi`, `bis-cpi:yoy`) | checked daily, downloaded after a release; pages accept 24 h | official; the real rate is the terminal's calculation |
| Decision markets | Kalshi public API, four series (`kalshi-cb:<series>`) | every 3 h and after a settlement; pages accept 15 min | traders' bets, not a forecast |

- **Loaders** (`server/markets.ts`, shared with later features). `policyRates` now asks for the last ten days of each series and keeps the newest with a value (one day alone dropped a bank whose last day was a weekend NaN), skips euro members' pre-euro series, and keeps what each rate is (`rateBasis`, the first clause of the BIS's compilation note). `parseBisDaily` keeps each series as its first and last values, its changes (`steps`, with the last day the old rate was reported) and its stretches of more than ten days without values (`gaps`). `parseImfCpi` keeps one series per economy (national CPI monthly, else the HICP, else quarterly, whichever reaches the latest period; the euro area as `EA`); `parseBisCpi` reads unit 771 only. Each loader refuses an answer too small to be whole (`BIS_LATEST_LIMITS`, `BIS_DAILY_LIMITS`, `IMF_CPI_LIMITS`, `BIS_CPI_LIMITS`), so the last good copy stays, and keeps its last failure until a download works (`lastFailure`, by the keys in `RATE_KEYS`). A window that moves with the calendar is in the copy, not the key (`windowed`): when it moves, the new one is downloaded at once (tried at most once a minute) and the old copy stays, labelled stale, until it is. `LoadOpts.conditional` (background jobs) downloads only after a release: `sdmxReleasedSince` asks the provider's SDMX `updatedAfter` with series keys only (the BIS answers 404 "No data", the IMF an empty body, when nothing was released), and with no release the copy is kept under the time it was checked, the same figures (nothing is published), as a 304 would. The check asks from an hour before the copy's time (`RELEASE_CHECK.marginMs`, for clocks that differ), and a full download is made at least weekly whatever it says (`RELEASE_CHECK.fullEveryMs`, kv `downloaded:<key>`).
- **Rules** (`server/cbankParse.ts`). `bankState`: the cycle from the net change over six months to the latest reading (`CYCLE_RULE`), no cycle after 120 days without a reading or with less than six months of series; the moves newest first, a move after a gap marked `after`. `realRate`: the policy rate minus inflation to one decimal, the IMF's figure if at most six months old, else the BIS's with the reason; the BIS figure for the same month (a quarter's last month) as `check`, `differs` above half a point. `nextMeeting`: the calendar's events for the bank (`cb:<area>:` and the published-rule entries such as China's LPR fixing), with a warning when the next is more than ten weeks after the one before. `kalshiDecisions`, `nextDecision`, `marketView`: outcomes in Kalshi's words and order, price by the election odds' rule, volume from `volume_fp`; shown only at 25,000 contracts or more (`THIN_CONTRACTS`) and within 36 hours of the calendar's meeting (`MEETING_MATCH_HOURS`). `cycleLayer`, `realRateLayer`: the map payloads.
- **The monitor** (`monitor`): the latest reading is the rate shown everywhere; the daily series is brought level with it when that is newer (`upTo`). Markets are awaited for at most `MARKET_WAIT` (8 s); a page asked before then says they are loading and is told when they land (`publish('cbank')`). Kalshi's host is spaced (`server/net.ts`: one request at a time, a second apart). An answer without a list of events is a failure; so is an empty list for the Fed (`listsAhead`: Kalshi lists its meetings a year ahead); for the other three an empty list is a true answer between meetings.
- **Keeping itself current** (`CBANK_JOB`, `cbankRefresh`, `startCentralBanks`). One job, every 3 hours (first 45 s after start): it reads the BIS and the IMF with `conditional` and `maxAgeSec` (the round less 10 minutes; inflation once a day) and grace 0, and Kalshi each round; records the new moves (`recordRateMoves`); tells open pages when what they show changed, labels included (`publishRun('cbank', …)`); and returns `{ detail, fresh, fetchedAt, newest, changed, recorded, nextInMs }`: `changed` only when the figures changed (a source failing is not new information), `fresh` is false when any part failed or only an older copy was served, `newest` is the BIS's newest day (`expectNewestDays` 21), `nextInMs` asks for a run about 15 minutes after the next market settles. `startCentralBanks` registers it with the scheduler (`registerJob({ ...CBANK_JOB, run })`, job `cbank`), which runs it on the computer's clock, tries it again on its ladder (5, 15 and 45 minutes, then every 45 minutes) and catches up after sleep or downtime; the Data page's Sources table shows it. Each round also writes kv `cbank:job` (the last complete check, whether every source answered and why not), which the page shows with the scheduler's next run (`refresh`, from `refreshView`). Kalshi's prices, which an open page also re-reads, are declared with `registerOnView(CBANK_ON_VIEW)` in `server/index.ts`, and the page's wait for a slow exchange is `raceTimeout`, so the module sets no timer of its own.
- **What is new** (`recordRateMoves`, kv `cbank:rates`: per BIS area the newest day, first day and changes of the copy read at the last success, and when). `newMoves`: each area's changes after the newest day held (the BIS publishes days late, so a move can be dated before the last check and still be new); an area new to the file starts silently, and the first copy ever read is a silent baseline (a terminal updated from the market watch carries on from its `rates:last`, `seenFromWatch`). `revisedMoves`: on days both copies cover, a change now listed that was not, or one gone or changed: one correction per bank. Caps (`CAPS`): 20 moves and 5 corrections one by one, the rest in one change each; moves found more than a day after the last success are marked late (`lateChange`). Keys: `rate:<ISO3 or XM>:<effective day>:<rate>` with `grp` `rate:<ISO3 or XM>:<effective day>` (the shape a same-day official reading uses), `rate:more:<hash>`, `rate:<code>:revised:<hash>`, `rate:revised:more:<hash>`; `at` is the effective (or latest corrected) day; entities are the place, the euro area's members and the bank's own profile.
- **Routes** (`registerCentralBankRoutes`): `GET /api/cbank` (every bank, counts, rules, markets shown and hidden, sources with retrieval times) and `GET /api/cbank/for/:id` (`resolveBank`: a country's own bank, the ECB for a euro member or the EU, and for an institution the place its `central_bank_of` link names; an institution without that link is answered `notCentralBank`, and its profile card shows nothing).
- **Map**: `registerLayer('rate-cycle')` (categorical: hiking, holding, cutting, no current reading, each with a mark and words; euro members share the ECB's) and `registerLayer('real-rate')` (numeric, centred on zero; euro members: the ECB's rate minus their own inflation). Client entries in `src/map/layers.ts` (markets and rates).
- **Client**: `src/pages/CentralBanksPage.tsx` (table, the selected bank in full with its rate since the series start, the markets), `src/pages/profile/CentralBankSection.tsx` (card `central-bank` on central banks' profiles), shared pieces in `src/pages/cbankBits.tsx`, styles in `src/styles/cbank.css`; the country profile's rates card links to `CBANK`.
- **Changes**: no new kind. Moves are changes of the existing kind `rate` (Policy-rate changes), now recorded by this job; `checkPolicyRates` in `server/marketWatch.ts` only keeps `rates:last` and `rates:hist` (the calendar's decision results compare them). Decisions get results in the calendar.
- **Checks**: `npm run check:cbank` runs offline on answers trimmed from the real BIS, IMF and Kalshi ones (`scripts/fixtures/cbank/`), with a pinned, movable clock: besides the rules, a run with no page request records a new move by its effective day; nothing is recorded twice; the market watch adds no second change; after 59 days off the first run catches up once, within its cap and marked late; a correction is one change; an implausibly short or failing source keeps its last good copy, labelled stale with the reason; a release check that finds nothing downloads nothing; windows that move keep the old copy until the new one downloads, and a window a year on reports no correction for the days it no longer covers; a market that settles gives way to the next in the run the job asks for; and on the scheduler's pinned clock the job runs with nobody calling anything, is tried again 5 and then 15 minutes on while a source fails, is flagged frozen when the BIS's newest day is more than 21 days old, and runs once to catch up after 30 hours asleep.

### Country risk inputs

`server/risk.ts` (function `RISK`, page `/risk`, profile card `risk`) builds one row per country from the inputs other modules already hold, read through their exported functions and never fetched again: `rsuiData` and `coupData` (`server/unrest.ts`), the web's ongoing conflicts and national elections (`listByType('event')` with `liveStatus` from `server/augment.ts`), `sanctionsFor` and `sanctionsStatus` (`server/sanctions.ts`), `allViews` and `govStatus` (`server/travelAdvice.ts`), `hazardState` (`server/hazards.ts`), `worldView` (`server/leaders.ts`) and `imfIndicator` (`server/markets.ts`). Its own sources are the World Bank's Worldwide Governance Indicators, through `wbIndicatorAll(code, year, 3, opts)` in `server/providers.ts` (the cache keys the indicator catalog's layers use, so the map's `wb:GOV_WGI_*.EST` layers and the table read one copy; `opts` sets the copy's lifetime and grace and refuses an answer with fewer than 150 economies; `WB_MIN_VALUES` holds every other reader of source 3 to the same floor, so the map's year picker and the standard-error layers cannot put a cut-short answer under the keys the job keeps, while a year with no figures at all stays an empty answer), and V-Dem's Electoral Democracy Index from Our World in Data's grapher CSV and metadata (`vdemData`, `vdemMeta`, cache prefix `owid` named with `nameProvider`). `wbRowIso3` matches by name the rows the World Bank's all-country answer gives without a country id (it codes "Taiwan, China" as SYR). The readers and rules are pure functions in `server/riskParse.ts`: `parseOwidCsv` (columns found by name; OWID_KOS as UNK; the West Bank and Gaza, Somaliland and Zanzibar kept as parts; regional averages and years before 2000 dropped; an empty, non-numeric or out-of-range value skipped and counted, never 0), `parseOwidMeta` (citation, update dates, V-Dem's version, the full-metadata link followed only on OWID's own API), `wgiCell` (90% margin, five-year change, `beyond` when the intervals do not overlap), `vdemCell` and `flagsOf` (the flag rules of `flagRules(year)` in `shared/risk.ts`, each flag with its input, date and source). `gatherWorld` reads every input within a 12-second budget (an input still loading is said so, and open pages are told when it lands); `buildRows` gives each missing value its country's own reason in `why`; `inputStatus` gives each column its period, retrieval time, edition and staleness. The gathered rows are shared for 30 seconds and rebuilt as soon as a live update is published (`streamStatus().seq`), so they never lag the modules they come from. Routes: `GET /api/risk` (every row, the inputs' status, the flag rules worded for this year, the V-Dem version, the IMF edition and the job's state) and `GET /api/risk/country/:iso3` (one row), registered by `registerRiskRoutes`. Map: the six estimate layers keep the catalog's ids (`registerLayer` with a predicate) and add each country's margin to its detail line; `vdem` colours countries by the index; `src/map/layers.ts` groups them as **Governance**. Client: `src/pages/RiskPage.tsx` (world table: column groups, sort with missing values last, region and flag filters, "show on the map"), `src/pages/profile/RiskSection.tsx` (profile card), `src/styles/risk.css`.

**Keeping itself current** (`RISK_JOB`, `riskRefresh`, `startRisk`). `riskRefresh(ctx)` is one round: `wbSourceInfo(3)` (the World Bank's record of the database, its `lastupdated`) and `vdemMeta` (the chart's metadata) are read with a lifetime just under the round and grace 0, so every round asks them; the series are read from the copies held (7 days) and read again at once (`needsNewEdition`) when a copy carries an older edition than the source now gives. `editionStep` (pure) compares each source's date with the edition held in the kv table (`risk:editions`: date, year, coverage, V-Dem version, next update and a fingerprint of the figures, `stableJson` so row order does not matter): `pending` (a first reading that is incomplete: no baseline), `baseline` (silent), `same`, `new` (one change `governance:<wgi|vdem>:<date>`, kind `governance`, at the source's date, importance 5, the covered countries and, for the WGI, the World Bank as entities; `lateChange` lowers it to 4 and says since when when it is found more than two days after its date and the last fresh round was before it), `republished` (new date, same figures and version: taken in silently), `revised` (same date, other figures: one change per distinct fingerprint, importance 3), `wait` (a later date the figures do not carry yet: `nextInMs` asks for the next round within the hour, for three days) and `older` (ignored). `fresh` is false when any read failed or fell back on an older copy, and the problems name the provider's last error; `newest` is the older edition's date (`expectNewestDays` 400); `fetchedAt` is the oldest copy relied on. The `detail` handed to the scheduler is the whole sentences that fit in the 600 characters the Data page keeps of a run (`fitDetail`: the reason first, nothing cut mid-word); `risk:job` keeps all of it. The job's state (last run, last success, failures, each source's last check) is in `risk:job`, and `inputStatus` labels a copy stale when the source lists a newer edition, or stale and `unconfirmed` (shown as "not confirmed as the latest edition") when the last check could not reach the source. `lateChange` lowers a late edition's importance by one and restates it in the detail. `startRisk` registers it with the scheduler, `registerJob({ ...RISK_JOB, run })` (id `risk`, group `world`, every 6 hours, the first run a minute after start, priority 3), so the Data page's Sources table shows its last and next run; the scheduler retries a round that is not fresh after 5, 15 and 45 minutes, then every 90 (a quarter of the interval), runs a round missed in sleep once on waking, and flags the job as frozen when `newest` is more than 400 days old. The run saves `risk:job` when a round throws. The page's next check is `jobStatus('risk').nextAt`, and `gatherWorld`'s 12-second wait is the scheduler's `raceTimeout`. `RISK_ON_VIEW`, declared with `registerOnView` in `server/index.ts`, names the IMF figures read when a page shows them. `npm run check:risk` tests all of it offline, the job included: a pinned, movable clock and stubbed answers drive the first silent round, a restart, a new edition recorded once, an update found late after months off, a re-publication, a lagging series, a challenge page and short answers (last good copy kept and labelled), flips of dates and figures that record nothing twice, rows that follow another module at once, and, on the scheduler's pinned clock (`_test.tick`), the first run with nobody asking, the retry ladder after a challenge page, one catch-up after sleep and the frozen flag after 400 days without a new edition.

### Policy deadlines

`server/deadlines.ts` (function `DUE`, the calendar's *Policy deadlines* tab `/calendar?view=due`, `src/pages/Deadlines.tsx`) turns three sources into calendar events of the kind `'deadline'`: the EU Sanctions Map's regimes (`parseEuRegimes`: expiry dates read in Europe/Brussels with `brusselsDay`, the consolidated Council Decision as the act, the measures, the 18-month "far" flag), the Federal Register's continuation notices (`parseNotices`, `declaringOrder`, `usDeadlines`: one item per declaring order, each anniversary a notice resolved plus the next one open) and the UN Digital Library's resolutions (`parseUnXml`, `unItems`: each "until <date>" phrase that names something that lapses, keyed by acronym, by kind and country, or by resolution; `unDeadlines` chains the dates of one key into renewals). Each source is a daily job (`due-eu`, `due-us`, `due-un`, group `calendar`, registered by `startDeadlines` from `startCalendar`) that reads with `cached(…, { maxAgeSec: ctx.maxAgeSec, grace: 0 })` and `requireRows`, keeps its state in kv `due:state:<eu|us|un>` (deadlines with their outcome, items read without a date, notes), returns `newest` (the latest amendment, notice or vote) and `expectNewestDays`, and throws or returns `fresh: false` on a failed, empty or partial reading so the last good state stays, labelled. The EU state is merged reading by reading (`mergeEu`: a moved date resolves the old one with the regime's amendment date, a date moved back reopens its deadline, two absences make "removed"; `runEu` does not merge the copy it merged last time again, so a restart within the day is not a second reading); the US and UN states are recomputed from the window read, the UN one carrying forward open dates whose resolution left the window and resolving them ("renewed until …") when a resolution in the window sets a later date (`readUnYear` reads each year page by page while a page of 100 comes back full: the library's result count is the page's). Outcomes and new items become changes of the kind `deadline` (`outcomeChanges`, keys `deadline:<outcome>:<item>:<date>[:<new date>]`, grp `deadline-outcome:<item>:<date>`) through `postNew` (per producer `due-<src>`: silent first reading, at most 20 a reading plus one summary, late when `lateSince` finds a recorded gap that ended more than an hour after the reading was due); the light hourly job `deadline-warnings` records one `deadline:warn:<item>:<date>` (grp `deadline-warn:…`) when a deadline enters its last seven days, per source, seeded silently at the first run after that source was read. The calendar plugs them in with small edits to `server/econCalendar.ts`: `CalKind` gains `'deadline'`, `buildCalendar` adds `deadlineEvents()` (45 days back to the furthest date read, beyond the calendar's 120 days), `calendarFor` shows a deadline only on its own places (its target and its imposer, not on every euro member's calendar through `igo:eu`), the 24-hour reminders leave deadlines to the seven-day warning, and `calendarSourceIds` names the three sources. Grading (`gradeDeadline`) uses the calendar's `grade` with the target's places only; an `onJobRun` listener builds the calendar again after the first sanctions reading since a start, so grades count the listings within a minute rather than at the calendar's next round. `/api/deadlines/eu` feeds the EU regime lines in the sanctions sections (`src/pages/profile/EuRegimeLines.tsx`) and `/api/deadlines/status` the DUE view's sources, places and items without a date. `npm run check:deadlines` tests it offline on fixtures trimmed from the real answers, the jobs on the scheduler's pinned clock included.

## 4. Major UI components

* `Shell` — top bar (command line, navigation, live indicator, theme, alerts), `FunctionBar`
  under it, the page, and `StatusLine` at the bottom. Inside a workspace pane, `PaneShell`.
* `CommandLine` — function codes and search in one input: ⌘K / Ctrl-K / `/` or any letter,
  grouped results (functions, entities, notes), Tab completion, history, Shift+Enter shows an
  entity on the map. `HelpPage` and `FindPage` are generated from the registries.
* `MarketsPage` (commodities, share indices, currencies, cross table, rates & yield curves) and `ConflictsPage`.
* Profile sections in `profile/LiveSections.tsx`: currency, rates & curve, IMF/Fed outlook,
  armed conflicts, analyst consensus, top exporters/importers of a commodity.
* `MapPage` = `LayerPanel` (tabs Layers / Places / Saved: active-layer card with options,
  layer search, themed collapsible groups with color previews, map-display options;
  geographic navigator and watchlists; saved views) + `WorldMap` (MapLibre; countries → US
  states → US counties → cities by zoom) + `PreviewPane` (selected entity).
* `EntityProfile` — one template, sections chosen by entity type: Overview, Government &
  Politics, Macroeconomics (+ yield curve), Industry & Companies, Trade, Market data,
  Members, Biography, Relationships, Timeline, Events & catalysts, News, Research notes,
  Sources.
* `NoteEditor` (TipTap rich text: headings, lists, checklists, tables, links, `[[`
  autocomplete for notes and entities, autosave, tags, pin, attachments; sidebar with
  backlinks / outgoing links / unlinked mentions, local graph and Obsidian status),
  `NoteGraph` (force-directed graph of notes and entities; pan, zoom, drag, hover),
  `ResearchPage` (list or graph, daily note, sync status), `PortfolioPage`, `PositionCard`,
  `CalendarPage` + `CatalystEditor`, `ComparePage`, `LineChart`, `YieldCurve`, `BarList`.

## 5. Implementation sequence

Phase I (this build)
1. Shared types + relationship vocabulary.
2. Server: SQLite schema, auth (scrypt + httpOnly session cookie), entity graph loader
   (baseline + curated), search index.
3. Provider adapters with disk cache: World Bank, Comtrade, SEC, Treasury, Yahoo, GDELT.
4. Map with drill-down, choropleth + categorical layers, IGO highlighting, hover/click.
5. Universal profile + preview, relationships, sources.
6. Notes (multi-entity), positions, watchlists, catalysts, calendar.
7. Acceptance journeys 1–6 verified in a browser.

Phase II — more countries' curated politics, admin-1 for more countries, more time
series, sovereign curves beyond the US (licensed), richer filings, watchlist dashboards,
advanced search filters. Phase III — comparison analytics, historical boundaries,
network graph view, supply-chain dependency analysis, portfolio political-risk exposure,
scenario analysis, grounded research assistant.
