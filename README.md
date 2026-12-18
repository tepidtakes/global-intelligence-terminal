# Global Intelligence Terminal

A map-first research terminal for geography, geopolitics, economies, markets, companies,
commodities and people — with private notes, positions and catalyst forecasts linked to
every entity. Phase I (working MVP).

- **[Where the data comes from and how it updates](DATA_SOURCES.md)** — plain-language guide.
- **[Security and hosting](SECURITY.md)** — read before running it anywhere but your own computer.

> **Disclaimer.** This is a research tool, not investment, legal or political advice. Data
> comes from third parties, can be delayed, incomplete or wrong, and some of it is
> community-maintained (Wikipedia, Wikidata). Market data from Yahoo Finance and headlines
> from Google News are for personal, non-commercial use under those services' terms — you
> are responsible for complying with each provider's terms where you run it.

**Licence:** [MIT](LICENSE), covering the source code and the hand-compiled dataset in
`server/data/curated.ts`. It does not cover data fetched at runtime from third parties
(World Bank, IMF, UN Comtrade, Yahoo Finance, Wikipedia, Wikidata and others), which stays
under each provider's own terms — see [DATA_SOURCES.md](DATA_SOURCES.md). Dependencies keep
their own licences.

## Getting started (no coding needed)

The terminal runs on your own computer and opens in your web browser. Setup takes about
five minutes, once.

1. **Install Node.js 24** (22.13 or newer also works) from <https://nodejs.org> (the "LTS" download; accept the
   defaults). Close any terminal windows you already had open so they pick it up.
   On Linux your distribution's package may be older: check with `node -v`, and if it is older
   than 22.13 install it with [nvm](https://github.com/nvm-sh/nvm#installing-and-updating) (`nvm install 24`)
   or from nodejs.org.
2. **Download this project:** on this page click the green **Code** button → **Download ZIP**,
   then unzip it somewhere easy to find (e.g. your Documents folder). Unzipping can create a
   folder inside a folder — the right one is the folder that contains `package.json` and
   `README.md`.
3. **Open a terminal in that folder:**
   - Windows: open that folder in File Explorer, click the address bar, type `cmd` and press
     Enter. (Use `cmd`, not PowerShell — PowerShell blocks `npm` on a fresh Windows setup
     with a "running scripts is disabled" error.) The window should show the folder's path,
     e.g. `C:\Users\you\Documents\global-intelligence-terminal-main>`.
   - macOS: right-click the folder in Finder → **New Terminal at Folder** (or open Terminal and
     type `cd ` then drag the folder into the window and press Enter).
   - Linux: right-click inside the folder in your file manager → **Open in Terminal** (or open a
     terminal and type `cd ` followed by the folder's path).
4. **Install and start it** — type these two lines, pressing Enter after each:

   ```bash
   npm install
   npm run dev
   ```

5. **Open <http://localhost:5180>** in your browser. Keep the terminal window open while you
   use it; close it (or press Ctrl+C) to stop.
6. **Let it keep itself current (recommended).** The terminal reads its sources by itself, each at
   its own rhythm (news every half hour, disaster alerts every 15 minutes, sanctions lists and travel
   advice every 6 hours…), but only while it runs. Set it up once as a background service and it
   starts when you log in, starts again if it stops, and catches up on whatever fell due while the
   computer was off or asleep:
   - Linux and macOS: `bash start.sh --service` (a systemd user service on Linux, a LaunchAgent on
     macOS; on Linux it offers to keep running while you are logged out).
   - Windows: `start.cmd --service` in the same Command Prompt (it starts minimized at each log-on;
     delete the file it names to stop that).

   Two sources need a free key that only you can get, once: `CENSUS_API_KEY` (US duties by country,
   <https://api.census.gov/data/key_signup.html>) and `AGSI_API_KEY` (European gas storage,
   <https://agsi.gie.eu/account>). Put them in front of the command (`CENSUS_API_KEY=… bash start.sh
   --service`), or on Windows run `setx CENSUS_API_KEY …` and open a new Command Prompt before
   `start.cmd --service`. The Data page lists every key, whether it is set and what it unlocks; its
   **Sources** table shows, for every source, when it last worked, when it last brought something new
   and when it runs next, and it lists any time the terminal was not running.

**Shortcut on Linux (and macOS):** instead of steps 4 and 5, run `bash start.sh` in that folder. It
checks Node.js, installs what is needed on the first run, starts the terminal and opens your
browser. `bash start.sh --desktop` also adds the terminal to your applications menu, and
`bash start.sh --service` runs it in the background as in step 6 (`--print-service` shows the
service file without installing anything). The menu entry and the service remember the folder they
were set up from. Behind a proxy (`HTTPS_PROXY` set) the script also tells
Node.js to use it for the terminal's own data requests (Node.js 22.21 or newer); if you start
with `npm run dev` instead, set `NODE_USE_ENV_PROXY=1` yourself.

**If something goes wrong:** "running scripts is disabled" → you are in PowerShell; use `cmd`
as in step 3 (or type `npm.cmd` instead of `npm`). "Could not read package.json" / "ENOENT" →
the terminal is not in the project folder; redo step 3 from the folder that contains
`package.json`. "'npm' is not recognized" → Node.js is not installed yet, or the terminal was
opened before installing it — close it and open a new one.

With the service installed, the terminal is already running: just open <http://localhost:5180>.
Without it, next time only steps 3, the second line of 4 (`npm run dev`) and 5 are needed. To update,
download the ZIP again and copy your old `data` folder into the new one to keep your notes. If
you used `bash start.sh --service` (or `start.cmd --service`) or `--desktop`, run that command again
from the new folder (and stop using the old one): until then the background service and the menu
entry still start the old copy, with the old `data` folder. After updating in place (`git pull`), run
the `--service` command again as well, so the background copy is rebuilt and restarted.

## Run it (developers)

Requires Node 22.13+ (24 recommended; uses the built-in `node:sqlite`); runs on Linux, macOS and Windows. `npm install` then `npm run dev`, and
open http://localhost:5180. Public data works signed out; create an account (Sign in →
Create account) for notes, positions, watchlists, saved views and catalysts. Accounts and
everything you write stay in `data/` on your computer (on Linux and macOS that folder is
readable by your user only). (`seed/test-account.example.json`
is a throwaway login used for local testing — not a real credential.)

Production: `npm run build` then `npm start` (serves `dist/` from the same server).

Optional settings (environment variables): `CONTACT_EMAIL` (sent to SEC/Wikipedia/Wikidata,
which ask API users for one), `ALLOW_SIGNUP=0`, `HOST`, `PORT`, `TERMINAL_VAULT`. The
server listens on this computer only unless you change `HOST` — see [SECURITY.md](SECURITY.md).

Keys (free; the rest works without them, and the Data page's *Keys and terms* card shows which are
set): `CENSUS_API_KEY` is needed for US duties by country (since 2026 the Census API sends requests
without a key to a "missing key" page), `AGSI_API_KEY` for European gas storage; `FRED_API_KEY`
(official dates for every US release, not only BLS ones) and `EIA_API_KEY` (weekly Strategic
Petroleum Reserve levels straight from the EIA) are optional. `TRAVEL_ADVICE_GERMANY=1` adds
Germany's travel warnings once you have accepted its terms. `bash start.sh --service` writes the
keys set in its environment into the service. Size of the web:
`WIKIDATA_COMPANY_MIN_SITELINKS` (default 25 — lower loads more companies) and
`TRADE_WEB_COUNTRIES` (default 40 largest economies). Alert webhooks go to
Slack, Discord and ntfy by default; add hosts with `TERMINAL_WEBHOOK_HOSTS=host1,host2`.

Checks: `npm run check:obsidian` · `npm run check:tickers` · `npm run check:live` ·
`npm run check:news` (news parsing, tagging and signals, offline) · `npm run check:data`
(consistency audit of the built-in dataset, offline; fails on errors) · `npm run check:parsers`
(rates, election, prediction-market and mayor parsers on fixtures, offline) ·
`npm run check:econ` (the economic and IGO calendar on fixtures, offline) · `npm run check:alerts`
(alert rules and webhook hosts) · `npm run check:lists` (sanctions lists and US tariffs on fixtures) ·
`npm run check:economy` (budgets and reserves on fixtures) · `npm run check:web` (the knowledge web:
Wikidata loaders, corroboration and disputes, trade/sanctions/news links, weights, catalog,
connections and the trade explorer; offline) · `npm run check:schedule` (the scheduler on a pinned
clock: jobs on time with no page view, one catch-up after sleep, retries, overdue and frozen sources,
the cache's refresh rules, the service files; offline) · `npm run check:sources` (lists every
background job offline; `npm run check:sources -- hazards news` runs named jobs against the real
sources) · `npm run check:quality` (the network gate against local
HTTP servers: limits, gaps, Retry-After, circuit breaker, readable errors; the World Bank vs IMF cross-checks; and the retries of the live data and connectors; offline) · `npm run check:updates` (live updates to open pages,
central-bank dates read from the banks' pages, meetings from Wikidata; offline) ·
`npm run check:terminal` (function codes, the command line and its entity resolution, keys;
offline) · `npm run check:monitors` (share-index board, currency cross table, table export;
offline) · `npm run check:map` (points on the map: the registry, the earthquake feed parser, dot
colours and sizes; offline).
Every offline suite gives the same answer whatever day it runs (its clock is pinned to its
fixtures' dates); `DATE_SHIFT_DAYS=400 NODE_OPTIONS="--require ./scripts/shift-date.cjs" npm run
check:<name>` runs one with the clock moved 400 days ahead, to find a check tied to the day, and
`NODE_OPTIONS="--require ./scripts/slow-disk.cjs" npm run check:<name>` on a slow disk (each write
starts 50 ms late, each read 100 ms late), to find one that races the cache's writes.

## Working like a terminal

The design follows how professional market terminals are operated (the study behind it is in
[docs/TERMINAL_RESEARCH.md](docs/TERMINAL_RESEARCH.md)); the look and the names are this
project's own. What such a terminal does that this product does not yet, which of those gaps fit
its premise, and the order in which they are being closed, is in
[docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md).

- **Function codes.** Every screen has a short code: `DES` profile, `ECON` economy, `BUDG`
  budget, `GOV` government, `CAL` calendar, `TOP` top news, `NEWS`, `TRADE`, `SANC`, `WEB`
  connections, `MAP`, `EQ` world share indices, `FX`, `FXM` currency cross table, `RATES`,
  `CMD` commodities, `GP` price chart, `FUND` financials, `BOARD` workspace, `HELP`… `HELP`
  lists them all with examples; it is generated from the same registry that runs them.
- **The command line is also the search box.** Type an entity, then a code: `DEU BUDG`,
  `USA CHN TRADE`, `AAPL GP`, `NATO MEM`. The entity you opened last stays loaded (shown left
  of the command line), so a code typed alone acts on it: open Germany, then just type `TRADE`.
  Countries answer to their two- and three-letter codes, companies to their tickers. Anything
  that is not a command opens an entity or lists everything that matches; a mistyped code gets
  suggestions. Up and Down recall earlier commands; `LAST` runs the previous one again.
- **Function bar.** Under the top bar on every page: back and forward, where you are, and the
  functions worth running next as numbered chips (press the digit), plus **Export** and **F1** help.
- **Status line.** At the bottom: what the last command did, whether the data sources are
  answering, and the time.
- **Workspace** (`BOARD`). Up to four panes side by side, each running its own function with its
  own back and forward. Panes with the same link letter follow the same entity: load France in
  one and the others show France in their own function. Save layouts by name (with your
  account when signed in); three starters: Macro desk, Country desk, Markets. Alt+1…4 (Ctrl+1…4
  on a Mac) or F6 move between panes.
- **Live monitors.** A price that changes while on screen lights up for a moment with ▲ or ▼.
  The markets page adds world share indices (the main index of each large economy, by region)
  and a cross table of the largest economies' currencies against each other.
- **Export.** Any table on any page can be copied (pastes into a spreadsheet) or saved as CSV
  with the page address and time of export. Chart columns are left out, and text that a
  spreadsheet would run as a formula is marked as text.
- **Appearance.** Settings › Appearance: a compact density (more rows on screen) and the
  colours of rises and falls: green/red, blue/orange (for red–green colour blindness) or
  red/green (the East Asian convention). Signs and arrows always say it as well.
- **Keyboard.** `/` or Ctrl+K (or just start typing) goes to the command line; F1 is help for the
  screen; digits run the numbered functions; the full list (`KEYS`) is generated from the code
  that handles the keys.

## What's in it

- **Keeps itself current**: once it runs, every feature reads its own sources at their own rhythm,
  on the computer's clock, with nobody opening a page: news every half hour, disaster alerts every
  15 minutes, travel advice, sanctions lists and tariffs every 6 hours, the knowledge web's
  connectors daily to weekly. A source that fails is tried again after 5, 15 and 45 minutes, then
  regularly (one that asks the terminal to wait, a second after the time it named, and other
  sources are read meanwhile), and the last good copy stays in use, labelled with its date; after
  the computer was off or asleep, whatever fell due runs once. A source that stops refreshing, or
  whose data stops moving, is flagged on the Data page and sent to the change feed (alert kind
  *Data sources stopped or recovered*). The Data page's **Sources** table shows each source's last
  success, last new information, next run and newest data, the times the terminal was not running,
  the keys, and the reference data fetched only when a page asks. Tested offline by `npm run
  check:schedule`.
- **The knowledge web**: everything is one connected graph — countries, every international
  organization countries belong to (discovered from Wikidata, with join and leave dates),
  central banks and governors, listed companies with their executives, parents, industries
  and live quotes, capitals and big cities, people, parties, commodities and events — joined
  by links that carry data: trade between the largest economies (UN Comtrade, both countries'
  reports), sanctions programmes from imposer to target, and who is in trusted news together
  this week. Every profile has a **Connections** card (ranked by what each link carries, ✓ when
  two sources agree, ⚠ when they disagree), **Web** (`/web`) draws the network around anything,
  and the map layer **Where something is connected** shades the world by how each country
  relates to it. Little is hard-coded: organizations, companies, cities and indicators come
  from the sources' own data, and importance weights are computed from GDP shares.
- **Any indicator**: search ~1,700 World Bank and IMF series from the map's layer search or a
  country's **Explore any indicator** card — chart it, or map every country.
- **Map** (MapLibre GL): 241 country shapes → 56 US states/territories (zoom ≥ 3) → 3,231
  US counties (zoom ≥ 5) → curated cities. Hover previews, click to select, breadcrumbs,
  fly-to, returns to your last position.
- **Map sidebar**: tabs for Layers / Places / Saved; a card for the active layer with its
  options; layer search ("inflation", "oil", "war"); eleven themed groups (politics,
  conflict, economy, public finances, IMF forecasts, trade, sanctions & tariffs, reserves &
  stocks, markets & rates, portfolio, historical); a color preview on every layer. Any layer
  can be linked to: `/?fill=sanctions:ALL`.
- **Colors mean something**: better/worse layers share one scale — green = better, red =
  worse, cream = little change, gray = no data. Size-only layers (population, GDP, trade
  flows) use one themed hue (energy amber, metals steel, farm goods olive…). Conflicts use
  reds by deadliness; elections amber by how soon. The green/red ends differ in lightness
  as well as hue so they stay readable with red–green color blindness (validated).
- **Overlays**: armed conflicts, elections (next 12 months), government type, IGO
  membership by year; GDP per capita, GDP, growth, inflation (distance from ~2%),
  unemployment, income group, population; debt and budget balance; IMF forecasts of
  growth, inflation, unemployment and debt (this year / next); who exports or imports any
  of ~50 products (oil, LNG, chips, wheat, lithium…), commodity producers, current account;
  currency vs the dollar (1M / YTD / 1Y / 5Y), central-bank policy rates, 10-year bond
  yields, lending rates, market depth, FDI; your exposure; Cold War "Three Worlds".
- **Points on the map**: events at a place, drawn over whichever layer colours the countries
  (Layers › Points on the map, or `MAP earthquakes`). First: earthquakes of magnitude 4.5 and
  above in the past 7 days (USGS, updated every minute), sized and coloured by magnitude.
  Hover a dot for what it is; click it for the time, depth, impact alert and a link to the
  USGS event page. The legend counts each band and lists the strongest, which keyboard users
  can open.
- **Central banks** (`CBANK`, page `/cbank`; `GBR CBANK` opens one country's bank): every central
  bank the BIS tracks (about 40, the euro area as one), with its policy rate and the day it was
  read, its last move (the day it took effect, its size in basis points and the months since), and
  whether it is hiking, holding or cutting: the net change over the six months to its latest
  reading, a rule the page states. Its real policy rate is the rate minus the latest year-on-year
  inflation (IMF, cross-checked with the BIS): the terminal's own calculation, backward-looking,
  with both dates. Its next meeting comes from the calendar, or the page says it is not there.
  For the Fed, the Bank of England and the Bank of Japan (the ECB when its market passes 25,000
  contracts), traders' bets on the next decision from Kalshi, each outcome in the market's own
  words, with volume and the time read: traders' bets, not a forecast. Two map layers, **Rate
  cycle** and **Real policy rate**; a central bank's own profile shows its rate, cycle and next
  meeting. Inflation targets are left out: no current official list can be read openly. It keeps
  itself current: every 3 hours it asks the BIS for a new release and records each new move as an
  alert dated by the day it took effect, catching up after time off; the page says when it last
  checked and when it checks next.
- **Shipping lanes and ports** (`LANE`, `/shipping`): how many ships pass each of the 28 sea
  chokepoints IMF PortWatch tracks (Suez, Panama, Hormuz, Bab el-Mandeb, Malacca, the Bosporus,
  Gibraltar, the Taiwan Strait, the Cape of Good Hope…): ships a day over the last 7 days against
  the same days of **2022–23, before the Red Sea and Hormuz disruptions** (a fixed period that a
  long disruption cannot drift into), against the same days a year earlier, and against the daily
  average of the last full calendar year, by vessel type, with a year's chart for each (the
  2022–23 level dashed) and PortWatch's own disruption register beside the figures. Each
  chokepoint says since when it has been 15% or more below its 2022–23 level (Hormuz: since
  1 March 2026). On the map the chokepoints are points (`MAP shipping`), coloured against 2022–23
  (the legend switches to a year earlier) and sized by ships a day, and **Port calls against a
  year earlier** colours the countries. On a country's profile (`EGY LANE`), **Ports and
  shipping**: its main ports by share of its sea trade, with port calls and cargo over the last
  28 days against a year earlier. An alert is recorded when a chokepoint's traffic first falls 30%
  or more below a year earlier, or, where a year earlier is no guide (the chokepoint already 30%
  or more below 2022–23), when a week falls 30% or more below the four weeks before it; once more
  if the fall deepens to half, and one event gives one alert. Alerts are filed under the
  countries on the chokepoint's shores. The terminal checks PortWatch every hour and reads the
  counts again only when PortWatch has updated them (weekly), and the 2022–23 counts only when
  PortWatch revises them. Counts come from ships' AIS signals; PortWatch revises them.
- **Disasters and hazards** (`HAZ`, page `/hazards`; `JPN HAZ` for one country): the sudden-onset
  disasters the world is dealing with now (earthquakes, tropical cyclones, floods, volcanic
  eruptions, droughts and forest fires) with the alert level GDACS gave each: Red, Orange or
  Green, always as a word as well as a colour. Current Red and Orange alerts first, then those of
  the past 30 days, then current Green ones, with filters by type and level; for each, the
  countries it concerns, when it started and was last updated, its severity, the people GDACS's
  models estimate are exposed (earthquakes and cyclones), and how its level changed. On the map
  as points (`/?points=disasters`) and as a country layer (the highest alert of the past 30 days);
  on every country profile (its alerts of the last 90 days, or plainly that GDACS issued none);
  and in alerts, when a new Orange or Red alert, or an upgrade, concerns a country you follow.
  Copernicus satellite damage mapping is linked where it was activated, and the strongest USGS
  earthquakes of the week are listed beside the alerts. GDACS alerts are automated estimates,
  not official warnings, and every place that shows them says so. Tested offline by
  `npm run check:hazards`. Beside them, every **disease outbreak notice** the World Health
  Organization publishes (Disease Outbreak News): WHO's date, the disease, the countries its title
  names as links to their profiles (a notice about a region or the whole world is listed under no
  country, and says so), and a link to the notice on WHO's site, never its text; a filter by the
  terminal's own grouping of diseases (Ebola and other haemorrhagic fevers, polio, mpox, cholera,
  coronaviruses, influenza, dengue and other insect-borne, other); and the public health
  emergencies of international concern in force, each with WHO's statement and its date, confirmed
  every 6 hours against WHO's list of ongoing Emergency Committees and WHO's news. On the map
  as the layer **Outbreak notices (WHO, 90 days)**, on every country profile (the notices naming it
  in the last year, or plainly that WHO published none), and in alerts when WHO publishes a notice
  naming a country you follow (importance 9 when its disease's emergency is in force, else 7). WHO
  publishes after verifying an event, often days or weeks after the first reports, so these are
  never live. Tested offline by `npm run check:outbreaks`.
- **Travel advice** (`WARN`, the page `/travel`, the map layer **Travel advice** under Conflict &
  security, and a *Travel advice* card on every country profile): what the US State Department,
  Global Affairs Canada and the UK Foreign, Commonwealth & Development Office currently advise
  their own citizens about travel to each country, each in its own words and levels, with the date
  it last updated that advice; advice for regions only is marked "parts of the country". The map
  colours each country by the highest of the governments' advice, in four steps that group their
  wording, labelled as the terminal's own grouping: the levels are not comparable and reflect each
  government's interests and consular capacity, not an objective measure of risk. Read every six
  hours (the UK only for countries whose advice changed); a government raising or lowering its
  advice for a country you follow becomes an alert. Germany's Federal Foreign Office can be added as
  a fourth government with `TRAVEL_ADVICE_GERMANY=1` once you have accepted its open-data terms.
  Tested offline by `npm run check:travel`.
- **Unrest and coups** (`COUP`, page `/unrest`; `NER COUP` opens Niger's profile at it): how
  much major English-language newspapers and broadcasters reported protests, riots and unrest in
  each of about 130 countries, month by month (the IMF's Reported Social Unrest Index; 100 = the
  country's own long-run average; about three months behind), the months the IMF flags as major
  unrest, and every coup attempt since 1950 from Powell & Thyne's list, successful coups and
  failed attempts always counted apart, and attempts in states that no longer exist (South
  Vietnam, the Soviet Union) under their own names, never as today's country's. Map layers
  **Reported unrest (IMF)** (each country's highest month of the last 12, or the latest month)
  and **Coup attempts** (since 2000, 2020 or 1950, by outcome); a profile card with 24 months of
  the index and the country's attempts; an alert (*Coup attempts*) when the list gains an
  attempt.
- **Leaders and tenure** (`LEAD`, `/leaders`): who holds each country's top offices and since
  when, sortable by time in office (back-to-back terms of one person count as one spell), the
  longest in office, and whose terms end, or go to an election, in the next 12 months — each
  row says whether the date is an end date Wikidata records or the next vote in the election
  calendar. `FRA LEAD` shows one country's holders over time (a timeline and a table, with
  acting holders, how terms ended where recorded, and the gaps in the record), and GOV lists
  previous holders with dates and length of term. A leader leaving office is an alert of its
  own ("Leaders leaving office"), not only the arrival of a successor. From Wikidata's head of
  state and head of government statements (community-edited, CC0), checked against the
  hand-checked records.
  A reading with part of its inputs missing records no change in office, and a holder in office
  since before the last full reading who appears only now is listed as such, not announced as
  a new leader.
- **Country risk inputs** (`RISK`, page `/risk`; `VEN RISK` opens Venezuela's profile at its
  *Risk inputs* card): for every country, the inputs a country-risk assessment starts from, side
  by side, each with its own source, date and scale, and never added into a score: the six World
  Bank Worldwide Governance Indicators with their 90% margins of error and their change over five
  years (called clear only when the two years' margins do not overlap), V-Dem's Electoral
  Democracy Index (through Our World in Data; CC BY-SA 4.0, shown wherever it appears), reported
  unrest and coup attempts, ongoing armed conflicts, sanctions programmes aimed at it by imposer,
  travel advice by government, Orange and Red disaster alerts going on now, a national election
  within 12 months (labelled scheduled: an event, not a risk), the head of government's time in
  office and the IMF's debt, inflation and current-account figures for this year. Each input
  links to its own section or page. The world table sorts by any column (missing values last),
  filters by region, puts any numeric column on the map, and offers an optional count of
  "flagged inputs" whose rule is stated in full, one line per input. A **Governance** group on
  the map holds the six estimates (the indicator catalog's own layers, with each country's
  margin) and V-Dem's index. Both annual sources are checked by their edition dates every six
  hours with nobody looking, and each new edition is recorded once as a *Governance & democracy
  index updates* change. Tested offline by `npm run check:risk`.
- **Policy deadlines** (`DUE`, the calendar's *Policy deadlines* tab `/calendar?view=due`; `IRN DUE`
  for one country or organisation): the dates on which policies lapse unless renewed. The EU's
  sanctions regimes, each by its full name, with the date it applies until (read in Brussels time
  from the EU Sanctions Map: Venezuela's to 10 January 2027), the measures it imposes and its
  Council Decision on EUR-Lex; a date more than 18 months ahead is checked in the Official Journal
  (through the Publications Office's Cellar: confirmed, or marked "to verify" with the reason), and a
  regime the UN set says "no EU expiry date: set by the UN". The US national emergencies behind most
  US sanctions programmes, each at its anniversary, with its declaring executive order or
  proclamation and its last continuation notice in the Federal Register (an emergency ends on its
  anniversary unless the President publishes a continuation notice in the 90 days before it); a new
  emergency is listed from its declaration, within about a week or two of being signed. UN Security
  Council mandates and sanctions renewals, at the date each resolution's title sets (a title that
  gives a period of months gets a computed date, marked "to verify"). Each date is a calendar event
  of the kind *Policy deadlines*, graded 1–10 by a
  stated rule, on the calendar of the country it concerns and of the EU, the United States or the
  UN; a warning is recorded seven days before, and the outcome once the source shows it ("renewed
  until …", "continued until …", or "no new date read yet": never "lapsed" unless the source says
  so). The EU regimes' measures and dates also appear as lines under the EU programmes in the
  sanctions sections. The three sources are read daily with nobody looking. Tested offline by
  `npm run check:deadlines`.
- **One profile template** for 12 entity types (country, state, county, city, region,
  IGO, person, party, company, commodity, industry, event) with facts, relationships
  (bidirectional), timeline, events, news, your notes and sources.
- **Live data with provenance** (each shows source, period and retrieval time; missing
  values show "no data", never 0):
  World Bank WDI (macro, every country) · UN Comtrade (exports/imports by product and
  partner) · US Treasury (par yield curve) · SEC EDGAR (US and 20-F filer financials) ·
  Yahoo Finance chart endpoint (delayed quotes, futures, dividends) · Google News RSS /
  GDELT (headlines linking to publishers).
  Plus: BIS central-bank policy rates · 10-year government yields (one figure everywhere:
  daily closes for the US, Canada, Japan and UK; ECB monthly for EU members; OECD monthly via
  FRED elsewhere; out-of-date values flagged, not shown as current) · daily government
  yield curves for the US (Treasury), euro area (ECB AAA curve), UK (Bank of England),
  Japan (MOF) and Canada (Bank of Canada) · IMF World Economic Outlook projections · FOMC
  median projections and fed-funds-futures-implied rates · analyst consensus (price
  targets, ratings, EPS/revenue estimates and revisions) · FX for ~150 currencies ·
  33 commodity futures.
- **Live politics & world events** (refreshed every 12 h, labelled "community" where
  community-maintained): all 539 members of Congress on their state profiles; heads of
  state and government of every country and all US governors (Wikidata); 48 ongoing armed
  conflicts by intensity with yearly deaths (Wikipedia's list, citing ACLED/UCDP); ~100
  national elections this year and next (Wikipedia electoral calendars). When Wikidata
  shows a leader took office after the June 2026 curated check, the old term is closed and
  the profile flagged — e.g. Andy Burnham replacing Keir Starmer as UK Prime Minister
  (July 2026). Other disagreements appear as "verify" notes rather than being resolved silently.
- **Wars & factions**: every war inside Wikipedia's conflict list gets its own entry with its
  **sides** — states, armed groups, supporters and former participants — read from that war's
  own Wikipedia article (~135 wars, ~1,300 armed groups). A "wars between states" headline view
  (e.g. United States, Israel & allies vs Iran & the Axis of Resistance; Russia vs Ukraine),
  each country's involvement on its profile (which side, with whom, against whom), armed-group
  profiles, and two map views: *who is fighting* (by deadliest war) and *sides in one war*.
  Each war's article is checked for edits every 3 hours; the sides you see carry the revision
  they come from and when the terminal last checked it. A state joining or leaving a side, a
  new war between states and one that ends are recorded as changes.
- **Trusted newsroom** (refreshed every 30 min): headlines from wire services (Reuters, AP
  via headline search), the official RSS feeds of the WSJ, FT, Bloomberg, The Economist,
  Nikkei Asia, Washington Post, Politico, Axios, SCMP, The Hindu, Straits Times and others,
  public broadcasters (BBC, NPR, DW, France 24, CBC, ABC), major papers (NYT, Guardian, CNBC,
  Al Jazeera) and official sources (White House, EU Council, NATO, Fed, ECB, Bank of England,
  Bank of Japan, IMF, UN, SEC, WTO). **News subscriptions** (Settings): mark the outlets you
  pay for and their stories open on the publisher's site, where you are signed in; the
  terminal never asks for publisher passwords and never downloads article text. The same story from several outlets is shown once with every
  outlet that carried it ("✓ 3 trusted outlets"); every headline is labelled with its
  outlet's tier (official, wire, public broadcaster, major, specialist, state media, unrated)
  and linked to the countries, companies, people, organisations and commodities it names.
  Profiles show these alongside a live headline search, trusted outlets first. Map layer
  **In the news (48 h)** shades countries by how many separate stories named them.
- **News signals**: appointments, departures and election wins stated in trusted
  headlines are checked against the records. When two or more independent trusted outlets
  (or an official source) report something the record doesn't show — e.g. a new CEO — the
  profile gets a dashed **reported** fact naming the outlets, and the person the record
  still lists gets a warning. Records are flagged, never overwritten; single-source reports
  are listed but flag nothing.
- **Elections page** (`/elections`) and election profiles: upcoming and recent national
  elections plus US governor, Senate and big-city mayoral races and mayoral elections in major
  world cities. Results, turnout and candidates are read from each election's Wikipedia
  article — every 30 minutes around polling day — and shown as "counting" until a winner is
  recorded (never guessed), with a ✓/⚠ check against what trusted news reports. Candidates
  link to their profiles, with their party's stated ideology and position and a summary of
  their policy positions (from their "Political positions" article or section). **Prediction
  markets**: Polymarket and Kalshi prices matched to each election and candidate, combined
  into one market-implied chance, with each market listed separately and thin markets marked.
- **Local politics**: mayors (or city heads of government) of every national capital, every
  US city over 250,000 people and every curated city, from Wikidata — new cities appear on the
  map — shown on city, state and country profiles alongside each state's governor, Congress
  delegation and local elections.
- **Data page** (`/data`): every live provider's status (ok / serving a cached copy /
  failing), when each background loader last downloaded its data, every news feed's
  health, facts by quality label, and a consistency audit (unknown sources, broken links,
  conflicting values, duplicate people, past events still "scheduled", competing
  officeholders, news that contradicts a record). Every profile has a **Data quality** card
  with the same, for that entity. Live facts show when they were retrieved.
- **Today** (`TODAY`, `/today`; `EU TODAY`, `DEU TODAY` for the lines about one region,
  country or organization): what changed since your last visit (or in the last 24 hours or 7
  days) and what is due today and tomorrow, in five sections. **Due today and tomorrow**: the
  calendar's central-bank decisions, data releases, summits and votes and the deadlines graded
  7 or more, by your local days. **On your lists**: changes graded 4 or more about the entities
  of your watchlists, notes and open positions, three per entity with "+N more". **The world**:
  conflict changes, sanctions and tariff actions graded 5 or more and anything else graded 6 or
  more, five per kind. **Markets**: the price, currency, 10-year-yield and policy-rate moves the
  market loaders recorded past their thresholds (a page view reads no board or quote). **Data
  warnings**: the terminal's own time off first (never left out, in the brief too), then
  sources overdue, failing, frozen, retrying or serving a cached copy, its notices graded 5 or
  more (a source that stopped, say) and your delivery notices; a notice of the terminal's own
  links to the Data page, a delivery notice to your rules on the Alerts page. Every line is its
  source's own words or
  this terminal's record, with its source, its time (in your time zone, taken from the browser
  or chosen; a date its source gave with no time stays that date) and a link: nothing is
  summarised or written by the terminal. An edition (World,
  Africa, Americas, Asia-Pacific, Europe, Gulf and Middle East) keeps the lines about places in
  that region; data warnings show in every edition. Signed in, a **daily brief** of the same
  lines (fewer per section) comes every day at a time you choose, in your time zone and
  edition, through the alert rule "Daily brief" that every account gets: to the inbox and as a
  desktop notification, and to ntfy, Slack, Discord or a JSON webhook once you add one to the
  rule on the Alerts page. Deleting the rule turns the brief off; "Turn the daily brief back
  on" on the page (`POST /api/today/rule`) brings it back (a paused rule is resumed, never
  doubled). One brief per day at most: a restart
  never sends one twice, and a brief missed while the terminal was off is sent once when it
  comes back, naming the dates not sent, and marked late when it goes out five minutes or
  more after its time (a late brief keeps importance 5, so a
  rule at the Alerts editor's default minimum, 5, still gets it; TODAY says when a rule set
  above importance 5 gets no brief). After a start, a due brief waits for
  the calendar's first build and the catch-up of the other loaders that have worked before
  (until each one's catch-up run ends), 10 minutes at most; a late brief names each wait and
  since when. Past briefs
  open at `/today?brief=<date>` for 120 days; an address with a date that does not exist says
  so.
- **Alerts** (`/alerts`, the bell in the top bar): a "what changed" inbox. Every live loader
  records changes — corroborated news, new leaders, election results, conflicts, price, FX
  and yield moves, policy-rate decisions, data releases, new sanctions designations, US tariff
  actions and duty jumps. Rules watch entities, watchlists, the entities in your notes, your
  positions, or places picked on the map (and everything inside them), with a minimum
  importance (1–10) and move thresholds; alerts arrive in the inbox, as browser
  notifications or by webhook (Slack, Discord, ntfy; a title's "@everyone", "@here" or
  "<!channel>" never pings anyone: Slack messages show such text as written, and the
  terminal's own links stay links). "Alert me" on every profile and map
  preview; **My alerts** map layer; add any alert to today's note or a chosen note; notes show
  what changed for the entities they mention.
- **Economic & IGO calendar** (`/calendar`, and on every country and organisation profile):
  data releases (US from the BLS/FRED calendars; euro area, Germany, UK, Japan, China, Canada
  and India), central-bank decisions (Fed, ECB, Bank of England, Bank of Japan, Bank of
  Canada, PBoC loan prime rate), summits, assemblies and votes (UN, European Parliament
  plenaries, European Council, G20, IMF and World Bank, APEC, ASEAN, OPEC+, COP), budget days and elections —
  global or for one country/organisation. Each event is graded **1–10** (what it is + how much
  that economy matters + context; hover for the reasons) and gets its **result** after
  release (FRED, Eurostat, BIS). Dates are labelled: official calendar, published schedule,
  official rule, or "≈ usual timing" when the exact date is not out yet.
- **Sanctions & tariffs**: the US (OFAC), EU, UK and UN consolidated lists on the map (all
  or one list) and on profiles — country programmes, listings connected to the country,
  designations in the last 120 days; the regimes the EU, UN, US and UK impose; a "same name
  as a sanctions listing" notice on people and companies (name match only, with links to
  the official search); alerts on new designations. US tariffs: the rate actually charged on
  each country's goods (Census duties ÷ imports, monthly, and its change over a year),
  Federal Register tariff actions naming each country, and the tariffs every country
  applies itself (World Bank).
- **Government budgets** on country profiles: fiscal year, IMF general-government revenue,
  spending, overall and primary balance, net interest and debt (with projections marked);
  spending by function for EU and EFTA members (Eurostat COFOG); central-government revenue,
  tax, interest burden, defence, health and education spending (World Bank). United States,
  live: debt to the penny, monthly receipts, outlays and deficit, interest on the debt and the
  average rate it pays. Map layers for budget balance, revenue, spending and interest burden.
- **Reserves & stocks**: crude-oil stocks and days of refinery cover by country (JODI), the
  US Strategic Petroleum Reserve weekly, how each major country holds strategic oil (and its
  EU/IEA obligations), wheat, corn and rice stocks and stocks-to-use (USDA), European gas
  storage (AGSI+, free key), FX and gold reserves and months of import cover. Commodity
  profiles list who holds the stocks.
- **Trade explorer** (`/trade`): one country's trade with every partner (table and map
  layer: total, exports, imports, share, balance), or one pair A ↔ B — six years of trade as
  **each side** reports it (the mirror check: A's exports vs B's imports), what they trade by
  product, the US tariff between them, sanctions programmes either imposes on the other and
  shared memberships. From the map: click a country → "Trade partners", then click another →
  "Trade with …".
- **Markets page** (commodities, currencies, rates & yield curves) and **Conflicts page**.
- **Curated dataset** (`server/data/curated.ts`): 10 deeply curated countries, 61 with
  government type, 12 IGOs, 18 parties, 57 people, ~115 companies across the US, Europe,
  Asia and emerging markets (`npm run check:tickers` checks every quote symbol), 45
  commodities/products/services, 20 industries, 12 events, ~80 cities — each fact cites a
  source and a "verified as of" date (June 2026).
- **Research workspace** (works like Obsidian): rich-text notes with Markdown shortcuts,
  checklists, tables; type `[[` to link another note or an entity (a link to a note that
  doesn't exist yet creates it when followed); backlinks, outgoing links and unlinked
  mentions on every note; a graph view of notes and entities (whole workspace or per
  note); daily notes; tags, categories, pin, attachments (25 MB), full-text search,
  grouping by date/entity/tag/category, HTML/JSON/Markdown export.
- **Obsidian sync** (Settings → Obsidian): pick a vault (found automatically from
  Obsidian's vault list, or paste a path — Windows paths, OneDrive and "Copy as path"
  quotes all work). Notes are written to `<vault>\Terminal\Notes` as Markdown with
  properties and `[[wikilinks]]`; linked countries, companies, people… get pages in
  `Terminal\Entities` so Obsidian's backlinks and graph work. Two-way: edits, renames and
  new notes made in Obsidian come back within ~10 s. Edits on both sides at once never
  lose text (the Obsidian version is kept as a copy). Deleting here moves the file to
  Obsidian's `.trash`. "Open in Obsidian" on every note.
- **Positions**: long/short, multiple transactions, quantities, portfolios, open/closed,
  thesis; price return and total return (with dividends) on delayed quotes; shown on the
  profile, map preview and search results.
- **Calendar + Catalyst Tracker**: sourced events, and your private forecasts (expected
  outcome, scenarios, implications, thesis, post-event analysis), clearly labelled.
- **Compare & connect**: country comparison table and a relationship explorer that finds
  paths between any two entities.

## Layout

```
server/          Express API (one process; mounts Vite in dev)
  graph.ts       entity graph: baseline geography + curated overlay, search index
  providers.ts   World Bank, Comtrade, Treasury, SEC, quotes, news (disk-cached)
  markets.ts     FX, commodity futures, policy rates, yield curves, IMF, Fed, consensus
  marketBoards.ts world share indices and the currency cross table (functions EQ, FXM)
  command.ts     the command line's entity resolution (codes, names, tickers, two entities)
  worldEvents.ts Wikipedia conflict list + electoral calendar parsers
  augment.ts     live graph additions: Congress, Wikidata leaders, conflicts, elections
  newsroom.ts    trusted news feeds: ingest, de-duplicate, tag entities, signals
  newsParse.ts   feed parsing, entity tagger, headline signal extraction (pure, tested)
  consistency.ts provenance & consistency audit (Data page, npm run check:data)
  schedule.ts    the scheduler: every background job, retries, catch-up, overdue and frozen sources
  keys.ts        the keys and terms some sources need (Data page keys card)
  elections.ts   election articles: results, candidates, local races, candidate policies
  electionParse.ts  Infobox election / party parsers (pure, tested)
  predictionMarkets.ts  Polymarket + Kalshi, matched to elections and candidates
  localPolitics.ts  mayors and city heads of government (Wikidata)
  private.ts     per-user notes, positions, catalysts, watchlists, views, prefs
  notes.ts       note storage, [[wikilinks]], backlinks
  obsidian.ts    two-way Obsidian vault sync (Markdown ⇄ notes, Windows-safe)
  data/curated.ts  curated, sourced sample dataset
scripts/check-obsidian.mts  conversion + file-name checks (npm run check:obsidian)
scripts/check-tickers.mts   every quote symbol resolves to the right security (npm run check:tickers)
scripts/check-live.mts      conflict & election parsers against live Wikipedia (npm run check:live)
scripts/check-news.mts      news parsing, tagging, clustering and signals on fixtures (npm run check:news)
scripts/check-data.mts      consistency audit of the built-in dataset (npm run check:data)
scripts/check-parsers.mts   rates, elections, markets and mayors on fixtures (npm run check:parsers)
shared/newsSources.ts       outlet registry and tiers
shared/types.ts  entity / relationship vocabulary
shared/products.ts  HS codes for "who exports / imports what"
src/             React UI (map, profiles, research, portfolio, calendar…)
db/postgres-schema.sql   production target schema (PostgreSQL + PostGIS)
docs/ARCHITECTURE.md     architecture, schema, data requirements, roadmap
data/            runtime: SQLite DB, provider cache, uploads (git-ignored)
```

## Live updates

The server keeps its data current by itself (see *Keeps itself current* above): one scheduler
(`server/schedule.ts`) runs every background job on the computer's clock, a few at a time, retries
failures and catches up after sleep or downtime.

What you see updates by itself. The server tells open pages when its data changes (a provider
answered with different figures, a connector changed the knowledge web, a calendar result came in,
a change reached the feed) and each page fetches what it shows again, keeping the current numbers
on screen meanwhile. Your own notes, watchlists and alerts follow the same way: change them in one
window, on another device or in Obsidian, and your other windows show it within seconds. Pages also
refresh anything older than its normal lifetime while the tab is visible.

The **Live** dot in the top bar shows the connection (hover it for the last update). However many
windows you open, a browser keeps one connection to the terminal; hidden tabs pause and catch up
when you return. The Data page's *Network* card counts the updates sent.

## Speed and screen sizes

Each page loads only the code it needs (a country profile is about 100 KB compressed; the map,
with its geometry, about 580 KB), responses are gzip-compressed, and built files are cached by
the browser for a year. Pages show data the terminal already has immediately and refresh it in
the background, always with its real retrieval time. The layout works from phones (menu, map
drawer and bottom sheet) through tablets and laptops to 4K monitors.

## Known limits (honest list)

- Curated political facts are verified as of June 2026; anything since may be stale.
  Example caught during testing: October 2026 headlines report John Ternus as Apple's
  new CEO — flagged on Tim Cook's entry rather than guessed. Use "Report an
  inconsistency" on any profile.
- Quotes use Yahoo's unofficial chart endpoint (delayed, personal use). Swap
  `getQuote` in `server/providers.ts` for a licensed feed before any commercial use.
  Headlines via Google News RSS are licensed for personal feed-reader use only.
- Sub-national boundaries are US-only; other countries show capitals and key cities.
- "Consensus" means analyst consensus for companies (Yahoo, personal use). For economies
  the app shows IMF and FOMC projections and futures-implied rates — official forecasts
  and market pricing, not a survey consensus (those are licensed products).
- Wikidata and Wikipedia are community-maintained: usually current, sometimes stale
  (e.g. Thailand's prime minister — the app shows a "verify" note when Wikidata lists two).
  Curated ministers in a country whose government changed are flagged, not replaced.
- No open price feed for lithium, cobalt, nickel or rare earths (profiles show producers
  and live trade instead). Uranium and coal futures trade thinly; quotes older than 10 days
  show the price and date only. Daily yield curves cover US, euro area, UK, Japan, Canada;
  ~30 more countries have monthly 10-year yields; ~40 central banks report policy rates.
- War sides come from Wikipedia infoboxes, which editors change often and format in many ways.
  The parser handles the common forms (and `npm run check:live` flags new junk), but a side can
  occasionally be incomplete or include a heading as a participant. Long-running conflicts list
  their whole history. Non-state groups are profiles, not map shapes. The first start-up reads
  about 200 opening sections in about a dozen requests; afterwards only edited articles are read
  again. When Wikipedia asks the terminal to wait, each war keeps its last reading, labelled with
  its date.
- UN Comtrade's free API is rate-limited: a product's or a pair's first load takes ~10 s,
  then it is cached for a week. Recent years are incomplete until countries report, and two
  countries' reports of the same trade often differ (the trade page shows both).
- Sanctions matches on people and companies are by name only and say so; they are not
  identity checks. Listings are tied to countries by nationality and address, which is a
  connection, not a measure of how much trade is restricted.
- Bilateral tariff rates are only shown where the US is one side (Census duties); for other
  pairs the app shows each country's average applied tariff (World Bank, a year or more
  behind).
- Oil stocks cover the ~60 countries that report them to JODI (not China); strategic and
  commercial stocks are not separated there. Grain stocks are USDA projections, revised
  monthly. Central-bank meeting dates are entered by hand from official schedules and the
  Data page warns 90 days before a schedule runs out.
- Auth is local email/password (scrypt, httpOnly cookie). For cloud deployment move to
  PostgreSQL (`db/postgres-schema.sql`) and an identity provider.
- Windows doesn't render flag emoji, so flags show as two-letter codes there. Linux shows them
  when a colour emoji font is installed (Noto Color Emoji: `fonts-noto-color-emoji` on Debian/Ubuntu).
- Obsidian sync needs the terminal running on the same computer as the vault (it reads
  and writes files there). Things the terminal's editor has no equivalent for — embeds
  (`![[image.png]]`), callout styling, Dataview queries, highlights — are kept as text and
  survive round trips, but are not rendered here. If you rename a note's file in Obsidian
  *and* edit it in the terminal before the next sync, you get a conflict copy. Spaces in
  tags become hyphens in Obsidian (Obsidian tags can't contain spaces).
