# Gap analysis: this product and the Bloomberg Terminal

28 November 2026. What a professional market terminal does that this product does not, which of
those gaps matter for a product whose founding premise is global intelligence, and the order in
which to close them. [TERMINAL_RESEARCH.md](TERMINAL_RESEARCH.md) describes how terminals are
operated and what this product already took from them; this document is the next step. The
professional terminal's function names appear here only as evidence of what exists there.

## How it was made

- **Research** on six areas of the terminal: economics and central banks; rates, currencies and
  credit; commodities, shipping and the physical world; companies and people; news and research;
  government, geopolitics and the platform. Sources were public descriptions: university library
  guides, Bloomberg's own product pages and press releases, and training material. Each claim
  carries a link or is marked as low confidence. 191 capabilities in all.
- **Maps of this product**, read from its code: economy and markets; world politics and the
  knowledge web; the workspace and platform.
- **A synthesis** that merged both into a gap matrix of 121 capabilities and ranked 30 candidates.
  **A review** then checked the candidates against the code and the live sources. It corrected 20
  of them, added 8, re-ordered the list, and found problems in the product itself (fixed first,
  below).
- **A live check of 80 public data sources**: whether each answers, what it needs, how often it
  changes, and what its terms allow. Small samples were kept for building and testing.

## The short version

- On the context side of the terminal (news, calendars, country guides, government, maps), this
  product already matches or passes it wherever public data exists. It has elections with
  candidates, results and odds; sanctions on the map and on every profile; a knowledge web whose
  links carry numbers, dates and sources; and notes, alerts and positions on every entity. The
  market side stays a lens by design: delayed quotes, annual macro figures outside the US, and a
  handful of daily yield curves.
- Of the 121 capabilities, the product had 2, partly had 56 and lacked 63. 43 are core to the
  premise, 70 adjacent, and 8 off it (licensed data, trading, or scale).
- The gaps that matter are four layers of public data the premise needs, not the licensed screens:
  1. **the physical world on the map**: chokepoints, disasters, outbreaks;
  2. **monthly and event-level time**: most figures here are annual, conflicts are counted per
     country and year, and the calendar has no policy deadlines;
  3. **the expected side of every event**: public expectations, traders' odds, and official
     forecasts with their editions;
  4. **policy itself**: renewals, rules, export controls, and sanctions lists beyond four
     imposers.

  The review added the human and political world the first pass underweighted: displacement,
  outbreaks, unrest and coups, treaties, leaders' terms, and food.
- The lead fact from the live checks: ships through the Strait of Hormuz fell from 90 to 96 a day
  (2022 to 2025) to about 3 a day in every month since March 2026. The source, IMF PortWatch,
  records the disruption itself as HORMUZ-26. A global-intelligence product should show this on
  its map, so it was the first feature built: LANE shows it on the map and in alerts, against
  the same days of 2022–23.
- What we will not build: licensed data (consensus surveys, credit default swaps, evaluated
  prices, PMIs, freight indices, broker forecasts), trading, crowd measures, and anything that
  needs scraping. Each has a public stand-in where one exists; see
  [What we will not build](#what-we-will-not-build-and-why).

## Fixed first

The analysis and its review found twelve places where the product misled (the first twelve rows).
Building the features found twenty-eight more (the rows after them, fixed in December 2026). Each was
reproduced, fixed at the cause, and guarded by a check that fails without the fix.

| What was wrong | What it does now |
|---|---|
| The currency board linked the euro to Andorra (the franc to Liechtenstein, the rupee to Bhutan) and left out the Hong Kong and New Taiwan dollars. | Each currency links to the economy that issues it or uses it most. Every currency is listed, and one without a quote says so. |
| STAT showed the furthest IMF projection as the latest value. | The latest value is the last actual figure or estimate, labelled. Projections are drawn dashed, with their edition. |
| Every World Bank series was read from the development-indicators database, so governance (WGI) and debt (IDS) figures could not load. | Each series is read from its own database and names it. |
| FUND's description promised items the financials section does not show. | The words say what the section shows. |
| TOP said it ranks stories by how many outlets carry them, but sorted them by time. | It ranks by the number of trusted outlets, newest first among equals, with a switch for newest first. |
| The calendar said "not published" for results it does not read, and its "prev." figure was an unlabelled revision. | It says when the terminal does not read a result, and labels revised figures. |
| The docs gave the wrong number of news feeds (27; there are 67) and of futures (about 45; there are 33). | The counts are corrected and checked against the code. |
| Unknown API addresses answered "sign in" (401). | They answer "not found" (404). |
| The hand-checked list of summits and meetings ended on 16 December 2026, and had December's European Council a day early. | The 2027 meetings the organisers have announced are in, each with its source, and the list warns before it runs out. |
| Kalshi changed how it reports trading volume, so every Kalshi market looked empty and thin, and combined election odds were in effect Polymarket's alone. | Volume is read in Kalshi's new form, counted in contracts. |
| A phrase that starts with a word that is also a code ("GOV shutdown"; later "food security") searched only the rest of the phrase. | The whole phrase is searched, and the function is offered too. |
| Nothing stopped a new function from taking an entity without saying where it goes, or two functions from opening the same profile section. | Both are checked for every function. |
| A source that waits for another one (Wikidata's meetings and summits wait for its list of organisations; the daily brief waits for the calendar's first build) read "failed" and could turn "overdue". | It reads "waiting for" the source it needs, is not overdue meanwhile, and runs again within seconds of that source's run. |
| A change found by a regular run a few seconds after its due time was marked "found late" and made one point less important. | Only a run that missed a whole interval, or a catch-up after time off, counts as late. A late change says why it is late and, if its importance was lowered, to what. |
| Election odds announced false moves when Kalshi markets appeared or closed. | Odds are compared only within the same set of platforms, and the first comparison after a start waits for the market lists. |
| A job asked to run soon could run twice. | It runs once. |
| Error messages quoted the raw bytes of a source's answer. | Each error is one line saying what the source said, such as "429 from Wikidata (rate limited)". |
| The deadlines view (DUE) was empty for about a minute after a restart. | It lists the stored deadlines at once. |
| When Wikipedia's list of leaders or Wikidata's office names could not be read, the partial reading could record false changes in office, and a leader in office for years but first seen now was announced as new ("is now") at full importance. | A reading with parts missing records no change in office, and a leader seen late is recorded as "listed" at importance 3. |
| Every December, the yearly calendars (BLS, China's NBS, the European Parliament) raised a false "Calendar not extended" warning, and the daily December NBS reads used the copy held instead of fetching. | These calendars are flagged only when their last date passed more than 40 days ago with no new calendar listed, and the daily December NBS reads fetch. |
| The UN's data (the Digital Library and the consolidated sanctions list) was described as free to reuse. | Its terms are given in the UN's words: personal, non-commercial use; no redistribution, compilation or derivative works without permission. |
| Some offline checks failed on certain days (check:travel in early December 2026, check:web 45 days later, check:lists 120 days later, check:monitors 400 days later), and check:web reached a live site. | Every offline check gives the same answer on any day (each runs on a fixed clock chosen from its fixtures, proved with the clock moved 45, 120 and 400 days ahead), and none reaches a live site. |
| A city's population figure gave no year. | It says the year it is for, or that the year is not stated or was not read. |
| Election odds could announce a false move when a party's market outcome was matched to its leader, and lost every election's reference when the elections could not be read after a start. | Odds compare only prices made of the same market outcomes, and an election that was not read keeps its reference until it is. |
| After an upgrade, a "Calendar not extended" alarm the old version had queued under a rule the new version changed could still be recorded. | Such an alarm waits for its job's first run under the new rule, which keeps it or drops it. |
| A computer clock set back (say by an hour) held every request to a recently used site for that long. | Requests are spaced on a clock that never goes back. |
| Asking for a brief by an impossible date (`/today?brief=2026-13-45`) showed "You have no brief for undefined 45 undefined 2026". | The page and the API refuse it in words: "“2026-13-45” is not a date", with an example of a brief's address. |
| Turning the daily brief back on, with the reader's brief rule paused, made a second "Daily brief" rule. | It resumes the paused rule; asking again changes nothing. |
| TODAY's The world, when empty, said "No change graded 6 or more", though it also lists conflict changes at any grade and sanctions and tariff actions from 5. | It states its thresholds: no conflict change, no sanctions or tariff action graded 5 or more, and nothing else graded 6 or more. |
| Signed out, with no time zone from the browser, TODAY's note promised a time-zone picker it could not show. | It says the times are in UTC because the browser's time zone is not known, and that signing in lets the reader choose one. |
| A brief sent late did not say what it had waited for. | It names each source it waited for, each with the time its wait began. |
| The lines saying when the terminal was not running could be left out of Data warnings when the section was long. | They come first and are never left out, on the page, in the stored brief and in every delivery. |
| A late brief was made one point less important, so a brief rule at the Alerts editor's default minimum (5) never received it. | A late brief keeps importance 5 (it already says "Sent late"), and TODAY says when no rule of the reader's delivers the brief, naming any rule set above 5. |
| After time off, a due brief could wait for sources that had never worked, and kept waiting after their catch-up run had ended. | It waits only for sources that have had a good run, and only until each one's catch-up run ends (10 minutes at most). |
| Slack messages passed headlines through as written, so a title holding "<!channel>" or "<!here>" could ping a whole channel, and "&", "<" and ">" could break the message. | Every text the terminal did not write is escaped once, so such words show as text; the terminal's own links stay links. Discord messages are sent as written, with mentions turned off. |
| Some offline checks deleted a cached copy before the cache had finished writing it, so they could fail on a slow or busy disk. | Every check waits for the cache's writes first; a slow-disk run (`scripts/slow-disk.cjs`) finds any check that does not, and `check:quality` refuses one. |
| UN Comtrade and GDELT were spaced by timers of their own, on the computer's clock. | They are spaced by the terminal's network gate, like every other site, on a clock that never goes back. |
| A run sleeping through a site's request to wait (Retry-After) held one of the four heavy slots while the site's other requests went out, and a run refused because a site had asked to wait went on the 5, 15 and 45-minute retry ladder whatever time the site named. | A short wait pauses every request to that site without holding a slot, and a refused run comes back one second after the time the site named, with its retries unchanged. |
| A calendar reader's detail wrote one date as a range: "1 date, 2026-12-14 to 2026-12-14". | It writes each date once, as in "1 date, 2026-12-14". |

## Build order

The review's order, after its corrections. All sources are free; the few that need a free key
are optional and marked. Status: **built**, **building**, **planned** or **dropped** (as of 18 December 2026).

| # | Code | What the reader gets | Main sources | Status |
|---|---|---|---|---|
| 1 | LANE | Ships through 28 maritime chokepoints each day, against a fixed pre-disruption baseline and the last year, by vessel type; each country's main ports. On the map and in alerts. | IMF PortWatch | built |
| 2 | HAZ | Disasters with international alert levels (cyclones, floods, earthquakes, volcanoes, droughts, wildfires) and disease outbreaks, on the map, on profiles and in alerts. | GDACS, USGS (earthquakes: built), WHO outbreak news | built |
| 3 | WARN | Official travel advice for every country from the US, Canada and the UK, each in its own words and with its date. | State Department, Global Affairs Canada, GOV.UK | built |
| 4 | LEAD | Who leads and since when: terms of office, time in power, term ends; a leader's departure becomes an alert. | Wikidata, Wikipedia | built |
| 5 | RISK | A country's risk inputs side by side, with no made-up score: governance, democracy, unrest and coups, conflict, sanctions, travel advice, finances. | World Bank WGI, V-Dem via Our World in Data, IMF | built |
| 6 | TODAY | A brief of what changed and what is due, every line with its source. | the change feed and calendar | built |
| 7 | CBANK | Central banks: who is hiking, holding or cutting, real policy rates, next meetings, and traders' odds where those markets are liquid (Fed, Bank of England, Bank of Japan). Each policy-rate move is announced once, whichever source reads it first. | BIS, IMF monthly inflation, Kalshi | built |
| 8 | BLOC | A dated grid for any group of countries: G7, G20, BRICS, the EU, ASEAN, OPEC+, or a watchlist. | figures already loaded | planned |
| 9 | DUE | Deadlines in the calendar: EU sanctions expiries, UN mandate renewals, treaty withdrawals, US emergency continuations. | EU Sanctions Map, UN Digital Library, Federal Register | built; treaty withdrawals come with TRTY (row 15) |
| 10 | MIGR | Refugees, internal displacement and migration, by origin and host. | UNHCR, IDMC, World Bank | planned |
| 11 | COUP | Unrest and coups: a monthly unrest index and every coup attempt since 1950. | IMF, Powell & Thyne | built |
| 12 | CHAIN | Where a commodity comes from, what threatens supply, and who restricts its export. | UN Comtrade, OECD, IMF prices | planned |
| 13 | FOOD | Food security: import dependence, stocks, prices and hunger phases. | USDA, FAO, FEWS NET; IPC with an optional free key | planned |
| 14 | SIDES | Who fights whom in each listed conflict, with the article's revision date. | Wikipedia | dropped (8 December 2026): covered by Wars & factions |
| 15 | TRTY | Treaties: who has joined, who has left, and when withdrawals take effect. | UN Treaty Collection | planned |
| 16 | NAMES | Search every sanctions list by name, with delistings; Canada, Switzerland and Australia added. | official lists | planned |
| 17 | CURBS | Export-control and military-company lists on company profiles, with the matching rule shown. | US Consolidated Screening List | planned |
| 18 | REPAY | A sovereign's repayment schedule and stress inputs, and who lends to whom (China, the IMF, the World Bank). | World Bank IDS, IMF, ECB | planned |
| 19 | REACT | How markets moved around any dated event: an election, a decision, a sanctions batch. | figures already loaded | planned |
| 20 | ODDS | Traders' odds on world events, with their history and volume. | Polymarket, Kalshi | planned |
| 21 | POLLS | Election polls and the result's surprise against them. | Wikipedia | planned |
| 22 | LAWS | Rules that reach across borders (trade, sanctions, investment) by stage: proposed, comments due, final, effective. | Federal Register | planned |
| 23 | OUT | Official projections side by side, every edition kept (extends the existing OUT). | IMF, OECD, European Commission | planned |
| 24 | PRINT | Each US release with a named public expectation, the actual, the first print and the revision. | Kalshi, GDPNow, Cleveland Fed, FRED | planned |
| 25 | CRED | Sovereign ratings as reported, with changes. | Wikipedia, trusted news | planned |
| 26 | SCAN | News search with a grammar; saved searches as codes and alerts. | the product's own headlines | planned |
| 27 | ARMS | Arms-sale notifications as links; defence spending against pledges; who sends peacekeepers. | Federal Register and GovInfo, NATO, SIPRI, UN | planned |
| 28 | TIES | Diplomatic relations and voting alignment at the UN. | Wikidata, UN Digital Library, Voeten data | planned |
| 29 | STAKE | Who owns strategic companies: states, sovereign funds, parents. | GLEIF, Wikidata, Norges Bank | planned |
| 30 | PRESS | A country's own press, in its own language. | publishers' feeds | planned |
| 31 | CLASH | Conflict events on the map, by month. | UCDP (the bulk files need no key; its API does) | planned |
| 32 | SIFT | Screen countries by conditions and show the result on the map. | figures already loaded | planned |
| 33 | LOCAL | Who governs provinces and states. | Wikidata | planned |
| 34 | NET | Internet blocking. Opt-in only, because the data is licensed for non-commercial use. | OONI | planned |

Codes are plain words or abbreviations of two to five letters, checked against country codes, the
function registry and the professional terminal's own codes. After the review, some candidates were
renamed or merged:

- renamed: TENURE became LEAD, LISTS became NAMES, RULES became LAWS, UNREST became COUP, and
  TREATY became TRTY;
- merged: OUTBREAK is part of HAZ, PULSE is BLOC run on a watchlist, PROJ extends OUT, and
  DEFENCE and LENDERS join ARMS and REPAY.

The candidate texts below keep the codes the synthesis first proposed. Each heading gives the final
code.

## The gap matrix

Every capability the research found, merged into 121 rows. **Terminal** names the professional terminal's functions only as evidence of what exists there; this product does not use those names. **Here** is what this product did before this round of work (have, partly, missing). **Fit** is how close the capability is to the founding premise: core, adjacent, or off (licensed, trading or scale).

### Economy and statistics

16 capabilities: 0 have, 9 partly, 7 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Economic release calendar with importance grading, saved calendars and per-release alerts | ECO, WECO, BQL custom calendars | partly | CAL grades every event 1-10 with reasons and posts results. Official dates are live only for US releases (BLS iCalendar; FRED with a key) and 5 central banks, plus the PBoC loan prime rate by rule; 8 non-US releases are placed by usual timing; the hand-checked IGO list ends 16 Dec 2026. Filters by place, but no saved calendar per bloc or list. | core | The calendar is where economics meets politics. Extend it with deadlines (DUE), more central banks (CBANK) and exact non-US dates (Eurostat iCalendar, IMF DSBB), keeping the product's own explainable grade instead of crowd alert counts. |
| Release detail: expected, actual, prior, revised, surprise history and market reaction | ECO drill-down, ECOS, SURVEY_MEDIAN / ACTUAL / PRIOR / REVISION fields | partly | Actual and prior for 13 US releases (FRED), the euro-area flash HICP (Eurostat) and central-bank decisions (BIS). The prior is FRED's revised vintage and is not labelled as such (server/econCalendar.ts:489). UK, Japan, Canada, China, India and German releases show 'Result not published in the open data yet' although their agencies publish openly. No expected value, surprise, release history or market reaction. | core | Expected, actual, prior and revised is the grammar of every scheduled event. The economist survey is licensed, but named public expectations (Kalshi markets for US and a dozen other economies' CPI, jobs and GDP; GDPNow) exist: PRINT and REACT. |
| Point-in-time vintages and revisions | ECO prior and revised, Economic Releases and Surveys Point-in-Time dataset | missing | Results are frozen at first capture (kv econ:results); IMF WEO editions are not stored; no 'as of' view. | adjacent | Revisions carry political weight. PRINT keeps first prints from the first fetch onward and PROJ keeps forecast editions; full as-of redraws stay roadmap item 2. |
| Country statistics browser by category, monthly and quarterly series, one transformation for the table | ECST, ECOF, Export to Workbench | partly | STAT searches about 1,700 annual WDI (from 2000) and IMF series, one country and one series at a time, chart only. ECON shows 19 annual series. Monthly data appear only as US calendar results. IMF projections are drawn into the same line and the furthest projection year is shown as 'latest' (src/components/WebBits.tsx:82). | core | Monthly official series show a shock as it happens. BIS monthly CPI (63 economies, verified), Eurostat (connected) and OECD SDMX cover the main economies; the category tree stays planned; PROJ fixes the projection mixing. |
| Cross-country economic matrix | ECMX, GEW | partly | CMP compares up to 6 countries on 12 fixed annual WDI rows, the set kept in one browser; no blocs, monthly data, rates, currencies, median or rank rows. | core | A dated grid per bloc (G7, G20, BRICS, EU, ASEAN, OPEC+) with median and rank is the natural world view; BLOC builds it from data held plus BIS CPI. |
| Official and consensus forecasts with vintages and forecaster track records | ECFC, ECOS, OUTL, forecaster rankings | partly | OUT shows IMF WEO for 8 indicators (two years back to two ahead) with the edition named; FOMC SEP medians on RATES. No OECD, European Commission or World Bank projections, no stored editions, no track records. | core | Official forecasters are free and global, and OECD keeps Economic Outlooks 114 to 119 as separate dataflows (verified), so vintages come free: PROJ. Private consensus stays excluded. |
| Nowcasts of growth and inflation | ECAN, BECO | missing | None. | adjacent | Public nowcasts (GDPNow through the keyless FRED CSV the product already reads, Cleveland Fed, Dallas Fed WEI, Bundesbank WAI) give a named 'expected' between quarters; US and Europe only, so they serve PRINT rather than a screen of their own. |
| Alternative-data and high-frequency trackers | ALTD, ECAN US CONSUMER SPEND, BECO | missing | None. | adjacent | The public high-frequency signals that matter for geopolitics are chokepoint transits (LANES, PortWatch), supply-chain pressure and trade volumes. Card panels are licensed; the NY Fed GSCPI ships only as legacy .xls, which the product cannot read yet. |
| Economic surprise indices | ECSU, Bloomberg US Economic Surprise Index | missing | None. | adjacent | Possible only against named public expectations and labelled as the product's calculation; follows PRINT once a year of surprises is stored. |
| Inflation monitor: inflation against target, core, food prices, expectations | IFMO, ECAN, ILBE | partly | Annual WDI inflation layer (distance from about 2%), IMF inflation forecasts, US CPI and the euro-area flash HICP as calendar results; no monthly CPI elsewhere, no targets, food inflation or expectations. | core | Inflation is the most political number. BIS monthly CPI plus hand-entered targets (CBANK, BLOC) and FAO food prices (FOOD) cover it. |
| Recession probabilities and leading indicators | Bloomberg Economics recession model | missing | None. | adjacent | OECD composite leading indicators (dataflow DF_CLI, verified) and the NY Fed yield-curve probability are free; lower priority than the world-layer features. |
| Business surveys and purchasing managers' indices | PMI | missing | None. | adjacent | S&P Global PMIs are licensed; official surveys (OECD business tendency DF_BTS, EC sentiment, NBS China) can stand in later. |
| Scenario and shock models, decomposition of market moves | SHOK, BECO MODELS (FISCAL, DRIVERS) | missing | None. | off | The product never invents forecasts; official scenario boxes can be linked from conflict and tariff pages instead. |
| Economic chart workbench with event overlays | ECWB, G, GP, HP, GC | partly | Single-series line charts (indicator explorer, quotes, curves, sparklines) with no overlays, transforms, event markers or chart export. | adjacent | The edge is overlays of the product's own events. TERMS and SIDES supply terms-of-office and conflict spans; the workbench itself stays roadmap item 8. |
| World economic indicator maps, monthly, with a time slider | WM, BMAP, Bloomberg Economics dashboards | partly | MAP colours countries by 50 featured layers and any of about 1,700 annual catalog series (year selector for WDI), policy rate and 10-year yield; no monthly economics, rate-cycle or real-rate layer. | core | The map is the home screen; CBANK and BLOC add rate-cycle, real-rate and monthly inflation layers. |
| Country dashboard with assessments and a what-comes-next strip | COUN, BIE, BTMM, SOVM, EMKT, OTC | partly | DES country profiles carry GOV, conflicts, CAL, ECON, OUT, RATES, FX, BUDG, RES, TRADE and SANC sections; no markets-at-a-glance strip, no next release/decision/election strip, no links to IMF Article IV or World Bank country notes. | core | Closest to the premise. PULSE's profile strip and the RISK card add the missing summary blocks. |

### Central banks and rates

9 capabilities: 0 have, 4 partly, 5 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Central-bank monitor: rates, decisions, stance, targets, governors and independence | FOMC, CENB, CBRT, FED / ECB / BOE / BOJ portals, BTMM, COUN | partly | RATES and the policy-rate layer show BIS rates (49 series; the ECB rate applied to 21 euro members) with 10 years of monthly history and an alert on every change; meeting dates for 5 banks; no stance or cycle view, real rate or targets; central-bank institution profiles do not show their own rate. Now built (CBANK): each bank's rate and last move, whether it is hiking, holding or cutting, its rate after inflation, its next meeting and, where the market is deep enough, traders' bets on its next decision. Every policy-rate move is announced once, whichever source reads it first: the BIS daily series, or the Fed's, ECB's, Bank of England's, Bank of Canada's and RBA's own series; after a long absence too, each job sends one catch-up alert and never repeats the other's. | core | Where geopolitics hits money (energy shocks, frozen reserves, pressure on governors). CBANK builds the stance map, real rates, targets and next decisions. |
| Market-implied policy path per meeting | WIRP, FFIP, MIPR, WIR | partly | US only: 12 monthly fed funds futures (Yahoo, personal use) next to FOMC SEP medians. Kalshi's per-meeting Fed markets and its decision series for about 25 other central banks are not read (predictionMarkets.ts keeps only election and politics categories). | adjacent | OIS pricing is licensed outside the US, but public traders' odds (Kalshi, verified) and surveys can stand in, labelled as thin or non-market (CBANK). |
| Central-bank communication tracker and hawk-dove scoring | CBSPEAK, Fedspeak and ECBspeak indexes, FOMS, ECST C | missing | Fed, ECB and BIS official feeds are partly ingested as news; no speeches per bank or official, no statement comparison. | adjacent | The BIS speeches RSS (verified) and public-domain FOMC statements allow a speeches timeline and statement differences; tone scores only with a stated method and licence (Trillion Dollar Words is CC BY-NC). |
| Policy-rule benchmarks and neutral-rate estimates | TAYL, 'taylor' | missing | None. | adjacent | Published rules and r-star estimates are US-centric; elsewhere a rule would be the product's labelled calculation. After CBANK. |
| World government bond board with spreads to a chosen benchmark, deviations and movers | WB, GGR, WBX, WBMV, MSM, IM | partly | One 10-year yield per country (about 45: daily for the US, Canada, Japan and the UK; monthly ECB and OECD elsewhere) on RATES and a map layer; no spreads, z-scores or movers. | adjacent | Borrowing costs are where politics meets markets. BLOC adds spread and z-score columns from tenYearHistory with no new source. |
| Yield curves over time, spreads between curves and implied forwards | GC, CRVF, GCT, GY, IYC, GC3D, FWCV, FWCM, HS | partly | Daily curves for the US, euro AAA, UK (5/10/20 years only), Japan and Canada with four snapshots (latest, day, month and year ago) and the 10y-2y spread; no chosen dates, tenor history, second-country spread or forwards. Now (December 2026): the US curve comes from the Treasury's own files, current.json every round (the newest close; on most rounds one request, answered 'not modified') and par-yield-curve-rates-<year>.csv; the market watch reads the UK 10-year from the last 14 days of IUDMNPY each hour; the pages' whole curves still download about 380 daily rows. | adjacent | Curve overlays by date with event markers stay on the roadmap ('World bonds table and curve overlays'); forwards would be a labelled calculation. |
| Inflation-linked yields, breakevens and real rates | ILBE, WBI, ILBI, ILBA, SWIL, SOVM | missing | None. | adjacent | The Treasury files the product reads are par-yield-curve-rates-<year>.csv in its daily rate archives (/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/) and current.json under /api/rates; before counting the US real yield curve as one parameter away, check that its own files (daily_treasury_real_yield_curve) follow the same layout. For most countries the real policy rate (CBANK) is the comparable lens; euro inflation swaps are licensed. |
| Money-market, overnight and swap rates across countries | MMR, MMCV, EMMR, BBAM, FEDL, IRSB, USSW, WS | missing | Policy rates only. | adjacent | SOFR, EFFR, euro short-term rate, SONIA and Selic are free and show whether policy transmits; swap curves and dealer quotes are licensed and excluded. |
| Financial conditions and market stress gauges | BFCIUS Index, FCON | missing | None. | adjacent | The OFR Financial Stress Index (daily, with US, other-advanced and emerging contributions; CSV verified) and ECB CISS (verified) are free; they feed REPAY and RISK first. |

### Sovereign credit and debt

8 capabilities: 0 have, 3 partly, 5 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Sovereign credit ratings, outlooks, rating actions and scheduled rating dates | CSDR, RATC, CRPR, RATD, RATT, ALRT | partly | Ratings curated for about 10 countries (June 2026 or earlier) on profiles; no table, history, outlooks, actions or EU rating calendar. | core | Rating actions are political events, and EU calendars make them scheduled; CRED shows them as reported (agency feeds are licensed). |
| Sovereign CDS monitor and movers | SOVR, WCDS, CMOV, GCDS, WBMV | missing | None. | off | CDS quotes are licensed; REPAY uses the ECB's sovereign stress indicator and bond spreads instead, labelled. |
| Sovereign default-probability and country-risk models | SRSK, MIPD, DRSK, CRP | missing | Inputs exist separately (IMF debt and deficit, WDI reserves, conflicts, sanctions) but nothing lays them out together. Now built (RISK): every country's inputs side by side, each with its own source, date and scale and never added into a score: the six World Bank governance indicators with their margins of error, V-Dem's electoral democracy index, reported unrest and coup attempts, ongoing armed conflicts, sanctions programmes, travel advice, Orange and Red disaster alerts, an election within 12 months, the head of government's time in office, and the IMF's debt, inflation and current account. No debt service, default probability or market stress yet (REPAY). | core | Ability and willingness to pay combine economy, politics and geopolitics; REPAY and RISK follow SRSK's published structure with visible public inputs and copy no model output. |
| Debt outstanding by year of maturity (the debt wall) | DDIS, WCDM | partly | US only: Debt to the Penny, Monthly Treasury Statement deficit, interest expense and average rates in BUDG; no maturity profile for any country. | adjacent | World Bank IDS projected debt service by year covers developing countries (REPAY); debt offices' security lists (US MSPD, UK DMO) stay on the roadmap. |
| Who holds a government's debt | DEBT, HDS, AGGD | missing | None. | adjacent | TIC and SOMA are US-only, and the TIC 'major foreign holders' file at the address the research cited stops at January 2023 (checked 2026-11-28): relocate the current table before building. |
| Government borrowing calendar: auctions and syndications | NIM, ECO, AUCR (unconfirmed) | missing | None. | adjacent | US Fiscal Data auctions (bid-to-cover, indirect bidders) and debt offices' calendars are free; a calendar kind after DUE. |
| Capital flows and foreign portfolio investment | WFII, ECTR | missing | Goods trade flows only. | adjacent | Japan MOF weekly flows, TIC transactions and IMF balance of payments are free but slow; lower priority. |
| Foreign-exchange reserves, reserve adequacy, gold and swap lines | WIRA, ECST | partly | Annual WDI reserves with and without gold and in months of imports, in RES and on the map; no monthly data, reserves against debt due, gold in tonnes or swap lines. | core | Reserves are national-security assets; REPAY sets them against IDS debt service due. |

### Currencies

6 capabilities: 0 have, 1 partly, 5 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| World currency board, cross matrix, baskets and converter at past dates | WCR, FXC, FXIP, FXGN, XDSH, FXCA, BDXY, GMM | partly | FX shows 145 currencies against the dollar (Yahoo, delayed) with 1D/1M/YTD/1Y; FXM a 12x12 one-day cross table. fxBoard drops TWD and HKD and links each currency to its alphabetically first user (EUR to Andorra, INR to Bhutan; server/markets.ts:121-126). No baskets, past-date converter or official-versus-market rates. | adjacent | Exchange rates are the fastest public verdict on a country; BLOC fixes the board's two faults; baskets later. |
| Currency ranker against a chosen base | WCRS | missing | None (planned in section 2.3). | adjacent | Returns, real rates, carry, PPP and real effective rates are all free inputs; after BLOC and CBANK. |
| FX forwards, carry and interest-rate parity | FRD, FXFR, FXFA, XNDF, XCCY, FXSW | missing | None. | adjacent | Dealer forwards, NDFs and basis are licensed; carry and theoretical forwards from public short rates could be labelled calculations later. |
| Purchasing-power parity and real effective exchange rates | WCRS PPP column, BDXY | missing | None. | adjacent | World Bank PPP factors, BIS effective rates and the IMF External Sector Report are free; part of a future ranker. |
| Official fixings, managed currencies and exchange-rate regimes | BFIX, FIXI | missing | None. | adjacent | For a managed currency the official rate is a policy statement; Bank of Russia and PTAX rates and the Ilzetzki-Reinhart-Rogoff classification are free; CFETS fixings would need scraping. |
| Currency and rate forecasts from contributors, scorecards and option-implied odds | FXFC, FXFM, BYFC | missing | None. | off | Bank forecasts and option volatilities are licensed; official paths belong in PROJ. |

### Commodities and energy

16 capabilities: 0 have, 8 partly, 8 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Commodity board by sector with baskets and exchange hubs | GLCO, CMCX, BCOM, LME, SHFP, ICE, CRUD, METL, AGS | partly | CMD lists 33 front-month futures in 6 groups (Yahoo, delayed) with 1D-1Y changes (README and ARCHITECTURE say about 45); no basket, Asian exchange prices or sector movers; nickel, cobalt, lithium and rare earths have no price. | adjacent | Prices are the first market trace of geopolitical events; monthly official prices (World Bank Pink Sheet, IMF) can price the unpriced metals later. |
| Futures curves and spreads across time and place | CTM, CT, CCRV, ARB | missing | Front month only, so 1M and 1Y changes span contract rolls. | adjacent | Backwardation shows how lasting a shock is; EIA's first four contracts are free; planned in section 2.3. |
| Supply-and-demand balances by country | FDM, LINE | partly | JODI-Oil production, refinery intake and stocks for about 60 reporters; USDA PSD grains; curated producer rankings; no per-country balance. | core | Who is structurally short or long; FOOD uses PSD imports and consumption for grains; oil and gas balances later. |
| Inventories and storage against their seasonal range | FDM, LME, SHFP | partly | JODI crude stocks, US SPR and commercial crude (60 weeks), USDA stocks-to-use, EU gas storage percent full (latest day only); no five-year band, LNG tanks or metal stocks. | adjacent | Buffers between shock and shortage; AGSI history gives the band cheaply; LME stocks are licensed. |
| Producers monitor: OPEC+ output, quotas, spare capacity, reserves and rigs | OPEC, CRUD, WOR, FDM | partly | OPEC+ meetings in CAL, OPEC membership on the map, JODI production; no quota-against-output table or fiscal breakeven oil prices. | core | OPEC+ decisions are diplomacy; a quota table with EIA STEO capacity (the EIA key the product supports) and IMF fiscal breakevens is a next-wave candidate. |
| Price forecasts from many forecasters | CPFC | missing | None. | adjacent | The World Bank Commodity Markets Outlook and EIA STEO are free official forecasts; bank forecasts are licensed. |
| Trader positioning in futures markets | COT | missing | None. | adjacent | CFTC data are public (Socrata API verified) but context only; low priority. |
| Oil products, refining margins and fuel prices | CRUD, BMAP RACK, ARB | partly | RBOB gasoline and heating-oil futures on CMD; no crack spreads, refinery status or retail fuel prices. | adjacent | Fuel prices are political; EIA spot prices and the EU Weekly Oil Bulletin are free; later. |
| Natural gas and LNG: hubs, storage, flows, cargoes and terminals | NATG, NGHB, NRGS, LNGU, GASO, POTN, LNGJ | partly | TTF and Henry Hub futures; EU gas storage percent full by country (AGSI+, key); no LNG send-out, pipeline entry flows or import routes. | core | After oil, gas is the most geopolitical commodity; ENTSOG flows (verified, no key) and GIE ALSI make a next-wave European energy-security view; cargo tracking is paid. |
| Electricity grids and power markets | VOLT, UOUT, WFOR | missing | None. | adjacent | ENTSO-E (token), EIA-930 and Ember are free; grids are targets, but this is a later layer. |
| Agriculture: crop supply, conditions and food security | AGS, VSLU | partly | USDA PSD wheat, corn and rice stocks-to-use; grain futures; Comtrade product data for wheat, corn, rice and soybeans; no food prices, IPC phases, import dependence or WASDE dates. | core | Food is security (export bans, corridors, unrest): FOOD builds the country view from PSD, FAO and FEWS NET. |
| Metals, mining and critical minerals | METL, MTL, LME, SHFP, MINE, BMAP | partly | Curated USGS producer rankings for lithium, cobalt, nickel, copper and rare earths; copper futures; no prices for nickel, cobalt, lithium or rare earths, no concentration measure or export-restriction register. | core | Critical minerals are a front line; CHAIN adds concentration and OECD's export-restriction inventory; LME data are licensed. |
| Commodity and energy release calendar with expected and actual | ECO commodity and industry events | missing | OPEC+ meetings only. | adjacent | A cheap CAL addition: WASDE dates with FOOD; EIA weekly and CFTC times later. |
| Energy transition: clean-energy build-out, investment and company exposure | ESG, BNEF | missing | WDI energy series through STAT only. | adjacent | IRENA, Ember and Our World in Data are free; industrial-policy context, later. |
| Carbon pricing, emissions and border carbon exposure | emissions allowances, BNEF EU ETS model | missing | None. | adjacent | The World Bank Carbon Pricing Dashboard and Comtrade exposure to CBAM products are free; later. |
| Weather and seasonal outlooks for energy and crops | WEAT, WFOR, WETR | missing | None. | adjacent | Matters through food and energy; NOAA, ECMWF open data and Open-Meteo exist; after hazards. |

### Shipping, supply chains and the physical world

8 capabilities: 0 have, 3 partly, 5 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Map of physical assets with owners and status | BMAP, BMAP NEW, BMAP RACK, MAP FISH | missing | Country fills, city markers and, newly, an earthquake point overlay through registerOverlay (server/mapRegistry.ts); no plants, mines, pipelines or ports. Now (LANE): the 28 sea chokepoints are points on the map and each country's main ports are on its profile; still no plants, mines or pipelines. | core | Map-first and linkable to owners, countries, sanctions and conflicts. The overlay base exists; WRI power plants (CC BY 4.0 CSV verified, frozen 2021), USGS mineral operations and the NGA World Port Index (503 at the check) are a next-wave candidate; GEM downloads sit behind a request form. |
| Vessel tracking, voyages and dark activity | BMAP V, AHOY, LNGU, VSLU | missing | Sanctions lists' vessel listings are parsed and counted, never listed. | off | Live positions need paid satellite AIS. The free parts are covered elsewhere: sanctioned vessels by IMO number in LISTS, aggregate transits in LANES. |
| Chokepoints, canals and ports: transits, queues and disruption | Bloomberg News trackers (no Terminal function confirmed) | missing | None. Now built (LANE): ships a day through each of the 28 chokepoints PortWatch tracks over the last 7 days, against the same days of 2022–23 (before the Red Sea and Hormuz disruptions), a year earlier and the last full year, by vessel type, beside PortWatch's own disruption register; since when each has been 15% or more below 2022–23; points on the map; each country's main ports, with port calls and cargo against a year earlier, on its profile; an alert when a chokepoint's traffic first falls 30% or more. Checked every hour; the counts are read again when PortWatch updates them (weekly). No queues or waiting times. | core | Where conflict meets trade; PortWatch serves 28 chokepoints daily since 1 Jan 2019, free (LANES). |
| Freight rates and the cost of shipping | SHIP, TNKS, BFX, SRTE, BDIY, BMIY | missing | None. | off | Baltic and container indices are licensed or forbid republishing; the NY Fed supply-chain pressure index is the free proxy (legacy .xls, needs a reader). |
| Commodity trade flows and import dependence | AHOY, LINE, ECTR | partly | TRADE gives annual Comtrade partners, a 6-year pair view with HS-2 chapters and product layers for about 50 HS codes; no dependence ratios, supplier concentration or monthly flows. | core | Who depends on whom is leverage; CHAIN and FOOD compute concentration and dependence from data already cached. |
| Supply-chain links, facility footprint and company exposure by country | SPLC, RMAP, FA GEO, FA PROD | partly | REL and WEB hold Wikidata ownership and subsidiary links; the exposure map uses headquarters, and operating countries for about 24 curated companies; no supplier or customer links; the three-zone view is planned. | core | Wars, sanctions and tariffs reach companies through suppliers, plants and revenue; STAKE and CURBS start from ownership; revenue by country is next wave; estimated percentages stay excluded. |
| Supply outages, force majeure and plant status | UOUT, GASO, BMAP | missing | None. | adjacent | Many outages are political; a register from ENTSO-E and ENTSOG notices and corroborated headlines is later. |
| Natural hazards over assets, and physical climate risk | BMAP STORM, BMAP earthquake layer, ESG CLMR | partly | USGS earthquakes of magnitude 4.5+ (past 7 days) as the first point overlay (server/hazards.ts); no cyclones, floods, volcanoes or droughts, and no list of what is exposed. Now built (HAZ): GDACS alerts for earthquakes, tropical cyclones, floods, volcanic eruptions, droughts and forest fires with their Red, Orange or Green level and the people its models estimate are exposed (earthquakes and cyclones), as points and a country layer on the map, on every profile and in alerts, with Copernicus damage mapping linked where it was activated; beside them, WHO's disease outbreak notices and the emergencies of international concern in force. No list of the cities, ports or assets nearby. | core | Live events over countries and assets fit the map-first premise; HAZ adds GDACS alerts with exposure; licensed physical-risk scores stay out. |

### Companies and people

20 capabilities: 1 have, 10 partly, 9 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| World equity index board | WEI, WEIF, WEIB, WM, GMM | have | EQ shows 37 indices for the 45 largest economies by region (Yahoo, delayed) with 1D-1Y changes; indices are not entities, have no map layer or profile strip, and the computed 1-week change is hidden. | adjacent | Markets as a daily barometer; REACT and PULSE reuse the same series to tie moves to events. |
| Index members, sector drill-down and industry browser | MEMB, MOV, IMOV, GRR, IRR, ICS, CCB, BI | missing | None. | adjacent | Index weights and BICS are licensed; a country's largest listed companies from Wikidata and SEC SIC codes are a free proxy, later. |
| Movers, most active stocks and market heat maps | MOST, IMAP, MMAP, MOV | missing | Price-move alerts for watched entities only. | adjacent | Event-response views (REACT) carry the premise; tick heat maps need licensed real-time data. |
| Company screener | EQS, EQBT, FTST, WATC | missing | None. | adjacent | Screens by exposure to the world come after CURBS and revenue data; SIFT starts with countries. |
| Peer comparison and relative value | RV, EQRV, COMP, RVR, KPIC, GX, HS, RRG | missing | CMP compares countries only. | adjacent | Cross-border peer sets with a state-ownership column could follow STAKE; valuation estimates are licensed. |
| Company profile and financial statements | DES, CP, BICO, FA, GF, MODL | partly | DES for 123 curated and Wikidata-listed companies; FUND reads 9 annual SEC XBRL concepts (no total assets although its registry text promises them, shared/functions.ts:78); nothing for non-SEC filers, no quarters or segments. | adjacent | A company matters here as a node linked to states; ESEF, EDINET and DART could widen coverage later. |
| Earnings, estimates and company guidance | EE, EEO, EEG, ANR, ERN, EA, GUID, SURP | partly | CONS shows Yahoo consensus for personal use, labelled; no earnings calendar. | off | Estimates are licensed; CONS stays as it is; results filings (8-K item 2.02) could become a free event later. |
| Dividends, buybacks and total return | DVD, BDVD, TRA, DDM | partly | Dividends are fetched for total return on positions (Yahoo). | adjacent | State companies' dividends fund budgets; low priority. |
| Corporate actions and corporate events calendar | CACS, CACT, EVTS, EVT, CM | missing | Private catalysts only. | adjacent | SEC submissions' 8-K item codes are a free event feed (bankruptcy, acquisitions, officer changes, cyber incidents); later. |
| Filings, call transcripts and document search | CF, CFS, DS, DSCO, PIB, BRC | partly | SEC companyfacts feeds FUND only; no filing list, filing alerts or term-mention counts. | adjacent | Counts of geopolitical terms in filings through EDGAR full-text search (counts and links only) are possible later; transcripts are licensed. |
| Ownership: holders, insiders, states and sovereign funds | HDS, OWN, PHDC, INSD, FLNG, AGGD, SI, SPOS | partly | Wikidata 'owned by' and parent links appear in REL and WEB; no state or sovereign-fund stakes table, 13F or insider data. | core | Who owns the world's strategic companies is geopolitics; STAKE adds GLEIF parents, Wikidata shares and Norway's fund. |
| Corporate family tree, legal entities and capital structure | CAST, RELS, DDIS, CRPR, RATD | partly | Wikidata parent and subsidiary links; no GLEIF, Exhibit 21 or debt structure. | core | Ownership chains decide sanctions and export-control exposure; STAKE and CURBS use GLEIF Level 2 (CC0). |
| Management, boards and executive pay | MGMT, NI MGMTCHG, NI CFOCHG, NI PAY | partly | Wikidata chief executive and chair on company profiles; no boards or revolving-door links. | adjacent | Former officials on boards map power links; Wikidata and SEC insider data later. |
| People search, biographies and private fortunes | PEOP, BIO, MVP, RICH | partly | Person entities (57 curated, heads of state and government, governors, Congress, mayors) with profiles and tagged news; no search by role, country or date; no fortunes. | core | People join states and companies; TERMS and LOCAL add offices with dates; billionaire valuations are proprietary. |
| ESG, emissions and controversies | ESG, FA ESG, NI ESG, NI HUMANRIGHT | missing | None. | adjacent | Asset-level emissions (Climate TRACE, EPA GHGRP) are free; ESG scores are licensed; later. |
| Mergers, national-security reviews and private capital | MA, MARB, BUYP, MRGC, PE, LEAG | missing | None. | adjacent | Deals blocked on security grounds are geopolitics; UK CMA cases (GOV.UK API) and CFIUS aggregates are free; deal values are licensed. |
| IPOs and where companies list | IPO, LEAG | missing | None. | adjacent | Listings follow policy (HFCAA, approval of overseas listings); low priority. |
| Revenue by country and geographic exposure | FA GEO, CCB, DES Revenue & EPS, Company Segment Fundamentals | partly | The exposure map uses headquarters, and operating countries for about 24 curated companies; no revenue by country. | core | Which companies depend on China, Russia or Taiwan is central; XBRL geographic axes (SEC inline XBRL, ESEF) are a next-wave candidate. |
| Export-control, military-company and forced-labour flags on companies | Bloomberg regulatory data and compliance screening (no Terminal function confirmed) | partly | SANC shows a 'name match only' notice for people and companies on the four sanctions lists; no Entity List, Military End-User, 1260H or UFLPA lists, and nothing propagates through ownership. | core | National-security policy turned into company exposure: CURBS (Consolidated Screening List, Federal Register notices, GLEIF parents). |
| Litigation, investigations and enforcement | CL, LI, NI REGPROBE, NI LAUNDER | missing | None. | adjacent | State power exercised on companies; CourtListener and enforcement releases later. |

### News, attention and research

18 capabilities: 0 have, 8 partly, 10 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Front page of the day with versions by region, topic, company and person | TOP, TOP <region/topic/company/person>, NZPD | partly | TOP draws on 67 feeds and 93 rated outlets and clusters stories, but sorts by last update (server/newsroom.ts:600) although its registry text says it ranks by how many outlets carry the story; topics are world, business and official only; no region, bloc or person pages; filters are not in the address. | core | Fix the sort first; region and bloc pages follow SCAN's chips and PRESS's regional outlets. |
| Breaking-news flash tier | FIRS, NI HOT, SALT Worldwide Hot | partly | 12 official feeds polled every 30 minutes; corroborated news becomes a change; no fast primary-source tier. | adjacent | In world affairs the flash is an official act; a short list of primary sources polled every few minutes with a stated rule could follow. |
| Morning briefing and daily report from the user's lists | DAYB, Morning Report, BRIE, MRUL | missing | The alert inbox and webhooks only. Now built (TODAY): the TODAY page and a daily brief at the reader's chosen local time, every line with its source, time and link, and no generated prose. | adjacent | TODAY builds a sourced brief from the change feed and calendar, with no generated prose. |
| Live pages for big events | TLIV, MLIV, SQUA, MEDI, LIVE | missing | None. | adjacent | Official streams and statements plus corroborated headlines around a scheduled event; later. |
| Explainers for running stories | QUIC, BIP, BICO, OPIN | missing | None. | adjacent | Cards built from held facts with links to CRS or European Parliament briefings; no written prose presented as fact. |
| News query grammar, topic codes, noise filters and saved searches as personal codes | N, NSE, Advanced Editor, NI, TNI, STNI, saved NI codes, MYN, NLRT | partly | Substring match on headlines with topic, entity-type and corroboration filters; no grammar, topic codes or saved searches. | adjacent | How a reader follows a topic over time; SCAN implements roadmap item 5. |
| News by source and official issuer | NH, NRC, CN + source | partly | Publisher registry with tiers and feed status on DATA; no source browser, exclusion or 'first reported by'. | adjacent | Source chips come with SCAN; official issuers grow with RULES and PRESS. |
| News that follows lists, places and a country's own press | CN, MCN, NL, COUN, BIO | partly | NEWS for any entity via the tagger plus a Google News search; no stream for a whole list; world outlets and the country's own press are not told apart. | core | PRESS adds outlet country and regional outlets; PULSE and TODAY follow whole lists. |
| Most-read and attention rankings | READ, NRR, MCN, MNI, MVP, NI READ | partly | The 'In the news (48 h)' layer counts distinct trusted stories per country. | adjacent | Readership needs a crowd; public attention (stored story counts, Wikipedia page views) is next wave; crowd rankings are excluded. |
| News volume, tone and novelty analytics | TREN, NT, GN, GT, News Analytics feed | missing | None. | adjacent | Story counts against a price and volume spikes later; tone only by a named open method. |
| News heat maps | TREN attention scan, readership heat | partly | Raw 48-hour counts per country, so large countries dominate; no baseline, topic split or time slider. | core | The natural form for a map-first product; baseline adjustment comes with the attention candidate in the next wave. |
| Social-media monitoring with curated lists of official accounts | TWTR, TWTL, TWEE, NI VELOCITY | missing | None. | adjacent | Officials often post first, but X is paid; Bluesky and Mastodon are open; later and clearly scoped. |
| Translation and news in many languages | Translate, IN <language>, NRC, LANG | missing | English only; no outlet based in Africa or Latin America among the 93 rated outlets. | core | Local press breaks provincial elections and protests first; PRESS adds regional outlets and optional offline translation. |
| Alerts on news, data, events, filings and rules in one inbox, with ready-made sets and a volume preview | ALRT, BLRT, SALT, NLRT, MRUL, ANR alerts | partly | ALRT rules on entities, watchlists, notes, positions and map places with an importance floor; inbox, browser notifications and webhooks (Slack, Discord, ntfy, JSON); 16 core change kinds plus registerChangeKind. No keyword, indicator or odds rules, no preview, no ready-made world set; delistings, ended conflicts and leader departures never become changes. | core | Alerts linked to every entity are part of the premise; every candidate here registers its own change kind, and SCAN adds query rules with a preview. |
| In-house research teams and official analysis about an entity | BI, BI ECON, BIP, BICO, Bloomberg Economics, BNEF | missing | None (no analysts, by design). | adjacent | An index of free official research per entity (World Bank documents API, BIS speeches, CRS, European Parliament Think Tank) is a next-wave candidate. |
| Portal for third-party and broker research | RES, BRC, RES FX | missing | None. | off | Licensed and permissioned; the product's RES code already means reserves. |
| Transcripts, official records and document search | EVTS transcripts, DS, BGOV hearing transcripts | missing | None. | adjacent | Parliamentary and UN records (UK Hansard, European Parliament open data, GovInfo) are free; earnings-call transcripts are licensed. |
| AI summaries with cited sources and a conversational assistant | ASKB, AI Summary for Company News, Automated Intelligence on Demand | missing | None. | off | Generated sentences presented as fact break the never-invent rule; held facts as lists (TODAY, RISK) are the safe form. |

### Government, law and politics

8 capabilities: 1 have, 2 partly, 5 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Bill and law tracker | BGOV, BILL | missing | None. | core | Sanctions, export-control and tariff statutes and EU acts shape the world; the UK Bills API (verified, no key), Congress.gov (free key) and European Parliament open data make a next-wave candidate after RULES. |
| Rulemaking and regulation tracker | BGOV, BLAW, REGS | partly | The Federal Register adapter (server/tariffs.ts) feeds US tariff and trade-remedy actions to SANC and TRADE; no rules tracker. | core | Entity List rules, OFAC licences and outbound-investment rules move cross-border flows; RULES reuses the adapter. |
| Policy and regulatory deadlines calendar | ECO government events, EVTS, FOMC, BGOV schedules | missing | CAL has releases, banks, IGO meetings, budget days and elections, but no sanctions renewals, comment closings, effective dates, funding deadlines or UN mandate dates. Now built (DUE): the dates on which EU sanctions regimes, UN Security Council mandates and measures, and US national emergencies lapse unless renewed. EU dates more than 18 months ahead are checked in the Official Journal through Cellar (confirmed, or 'to verify' with both dates or the reason); EU regimes that share a programme code are graded by their own asset-freeze lists; UN titles 'for a period of N months' get computed dates marked 'to verify'; a new US emergency is listed from its declaring order or proclamation (published 4 to 9 days after signing) at its first anniversary, joint 'National Emergencies' notices count, and the renewal window reads 'opens on' or 'opened on'. Still open: one EU regime's own record is not read (no expiry shown), and a far date the Journal gives differently keeps the Sanctions Map's date, marked 'to verify'. Comment closings, effective dates and funding deadlines are still missing. | core | Dated deadlines move the world; DUE starts with EU regime expiry dates (API verified) and US emergency anniversaries. |
| Who governs: cabinets, legislators, tenures and sub-national leaders | PEOP, BIO, COUN profile, BGOV directories | partly | GOV shows current heads of state and government for every country (ended Wikidata terms are filtered out, server/augment.ts:87), 50 US governors, 539 members of Congress, ministers for 10 curated countries and mayors; no tenure history, cabinets elsewhere, legislature seats or provincial leaders outside the US. Now built (LEAD): who holds each country's top offices and since when, from Wikidata's head-of-state and head-of-government statements checked against the hand-checked records; the longest in office; terms that end or go to an election in the next 12 months; each country's holders over time, with acting holders, how terms ended where recorded and the gaps in the record; a leader leaving office is an alert of its own. Cabinets outside the curated countries, legislature seats and provincial leaders outside the US are still missing. | core | Who decides is the premise; TERMS adds history and seats, LOCAL adds about 1,000 sub-national heads (Wikidata, verified). |
| Government contracts, public spending and arms sales | BGOV, BGS | missing | None. | core | Who arms whom is geopolitics; ARMS parses arms-sale notifications from the Federal Register; contracts (USAspending) are later and adjacent. |
| Lobbying, political money and foreign influence | BGOV, NI LOBBY, NI CORPPOL, NI CAMPFIN | missing | None. | core | Foreign governments' registered agents are influence links; the FARA registrants API answers without a key (verified): next wave. Domestic lobbying is adjacent. |
| Elections: calendar, results, polls, odds and market reaction | ELEC (unconfirmed on the Terminal), N, TOP | have | ELEC covers about 100 national elections this year and next plus US state and city races, with candidates, results from infoboxes and Polymarket/Kalshi odds; polls only as a link, no history beyond 150 days, no odds history or market reaction; ELEC takes no entity. | core | Ahead of the terminal here; REACT and ODDS add reaction and odds history. |
| Diplomacy: relations, recognition and UN voting alignment | no Terminal function found (closest: COUN) | missing | Shared IGO memberships only. | core | Who recognises and votes with whom is basic world structure; Wikidata P530 (6,574 relations, counted) and the CC0 UN voting dataset make TIES cheap. Beyond the terminal. |

### Sanctions, security and risk

5 capabilities: 0 have, 3 partly, 2 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Sanctions and export-control screening | Bloomberg sanctions and regulatory data (no Terminal screening function found) | partly | SANC reads the OFAC, EU, UK and UN lists onto the map and profiles, with programmes by country and new designations as changes; no Canada, Switzerland, Australia or Japan; no delistings, name search, vessel lists, measure types or expiry dates. | core | LISTS, DUE and CURBS close these gaps with official free data. |
| Geopolitical threat scores for countries and companies | Seerist country-of-risk scores, CNTRY_OF_RISK | missing | None. Now built: official travel advice for every country from the US, Canada and the UK, in each government's own words and levels with its date, on the map, on profiles and in alerts (WARN); and every country's risk inputs side by side, never added into a score (RISK). Nothing yet for companies. | core | The scores are licensed; WARN and RISK give official, dated public inputs; company exposure follows revenue-by-country data. |
| Conflict and security event monitoring | BMAP layers, TOP, N, NI | partly | WAR lists about 50 conflicts in 4 intensity bands and about 140 wars inside them with their sides (Wikipedia, revision-checked every 3 hours), wars between states, armed groups as profiles, country-level locations and about 2 years of deaths; a state joining or leaving a side, a new or ended war between states and a conflict leaving the list are changes; WAR takes a country, state or armed group. No events, ceasefire status or displacement. | core | CLASH (UCDP events with a free token) adds where and when. |
| Cyber risk monitoring | cyber news topics, third-party cyber ratings (APPS) | missing | None. | adjacent | SEC 8-K item 1.05 incidents and CISA advisories are free; internet-outage data (IODA timed out at the check) need verifying; later. |
| Country ESG and climate-policy data | sovereign ESG, BNEF Climatescope | partly | WDI environment and energy series through STAT. | adjacent | World Bank Sovereign ESG data and Climate Watch are free; later. |

### Platform and workspace

7 capabilities: 0 have, 5 partly, 2 missing.

| Capability | Terminal (evidence) | Here | This product today | Fit | Why |
|---|---|---|---|---|---|
| Monitors and dashboards with linked groups | BLP, LLP, W, MNRS | partly | BOARD has up to 4 panes, link groups A-C and 40 saved workspaces; watchlists show prices only for companies and commodities; panes lack the function bar, number keys and export; starters cover macro and markets only. | adjacent | PULSE makes a watchlist a monitor of places; a geopolitics starter (WAR SANC ELEC TOP) costs nothing. |
| Query language over whole universes | BQL, BQLX | missing | None. | adjacent | SIFT gives countries a condition grammar shown as chips; a general query endpoint later. |
| Notebooks and small analysis apps | BQNT | missing | None. | adjacent | JupyterLite over a documented local API becomes possible once the API has a reference; low priority. |
| Spreadsheet pulls | BDP, BDH, BDS, XLTP, W | partly | Every visible table copies as TSV or saves as CSV with address and time; numbers leave as formatted text; no stable CSV addresses. | adjacent | ?format=csv on series routes would let Excel or LibreOffice refresh from localhost; later. |
| Data API for programs | BLPAPI, FLDS, WAPI | partly | About 125 JSON routes and an SSE stream; no reference, tokens, CSV or function-to-route map; unknown public paths answer 401 instead of 404 (server/private.ts:14). | adjacent | A route table and /api/functions would serve scripts; fix the 401 first. |
| Mobile and remote access | mobile app, phone alerts | partly | Layout works to phone width; ntfy and webhook deliveries; no installable app, Web Push or offline notes. | adjacent | A web app manifest and Web Push later; remote use only through the user's own tunnel. |
| Help, training, methodology and a field dictionary | HELP, FLDS, EASY | partly | HELP and KEYS are generated from the registries; no per-source methodology or field dictionary. | adjacent | Method pages and definitions behind every number (roadmap item 4) make the numbers trustworthy; engineering rather than a new view. |

## Candidates in detail

Each candidate as the synthesis described it, with what the review changed. Data sources were checked live on 2026-11-28 unless marked otherwise; "access" says whether a source needs a key.

### LANE — Sea lanes and chokepoints: daily transits against normal, on the map and in alerts

A new module (server/shipping.ts) registers a point overlay 'chokepoints' and a change kind 'shipping', and a LANES page lists the 28 maritime chokepoints IMF PortWatch tracks (Hormuz, Bab el-Mandeb, Suez, Panama, Malacca, Bosporus, Taiwan, Luzon, Kerch, Gibraltar, Dover…). Each row: date of the latest data (about six days behind), daily transit calls by vessel type (tanker, container, dry bulk, general cargo, ro-ro) and capacity, the 7-day average against the same chokepoint's trailing one-year median and percentile band, and a 90-day sparkline (data-export skip). On the map, dots coloured by deviation band and sized by capacity; a click opens a card with the industries PortWatch lists for it, the countries on its shores, their conflicts and sanctions programmes, and recent news naming it. Registry: { code: 'LANES', group: 'World', page: '/lanes', on: ['country'], need: 'optional' } (a country: the chokepoints on its coasts). The 'shipping' change fires when a chokepoint's 7-day average falls below 60% of its one-year median (rule shown), so ALRT rules and TODAY can use it. Also covers the chokepoint half of the roadmap row 'Energy and infrastructure layers on the map'.

**Why it fits the premise.** Chokepoints are where conflict meets trade: a fall in Bab el-Mandeb or Hormuz transits is a measured effect of a war, a blockade or sanctions. The product already holds the conflicts, sanctions, commodities and countries to connect to it, and the data are free aggregates instead of paid vessel feeds.

**What it answers in the terminal.** Chokepoint and port-congestion trackers (Bloomberg News products; no Terminal function confirmed), the aggregate side of vessel tracking (BMAP V, AHOY) and the shipping layer of the asset map (BMAP).

**Effort** M · **value** 9/10 · **fit** core

**Data**

- IMF PortWatch daily chokepoint transits (ArcGIS feature service) (free-no-key): <https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query>. Verified 2026-11-28: 28 chokepoints, daily since 1 Jan 2019, latest day 22 Nov 2026; 1,000 records per call, so page by chokepoint and date. Reuse terms not reviewed: cite 'IMF PortWatch (UN Global Platform AIS)'.
- IMF PortWatch chokepoint database (names, coordinates, top industries) (free-no-key): <https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_chokepoints_database/FeatureServer/0/query>. Same terms; verified.
- IMF PortWatch FAQ (method and lag) (free-no-key): <https://portwatch.imf.org/pages/faqs>. Documentation to cite on the page.
- Conflicts, sanctions, countries and trusted news (already-in-product): <https://en.wikipedia.org/wiki/List_of_ongoing_armed_conflicts>. Existing WAR, SANC and newsroom data.

**Builds on** `server/mapRegistry.ts registerOverlay`; `src/map/overlays.ts OVERLAYS (colours by deviation band)`; `server/changes.ts registerChangeKind and emitNew`; `server/cache.ts cached / fetchJson`; `server/net.ts host table (services9.arcgis.com)`; `server/newsroom.ts getTagger (news naming a chokepoint)`; `server/sanctions.ts sanctionsFor`; `server/augment.ts conflicts`; `shared/functions.ts FUNCTIONS`

**Risks**

- PortWatch's reuse terms were not reviewed, and the service path could change: keep the parser tolerant and the Data page honest.
- Transits come from AIS, which ships switch off in conflict zones (Hormuz): say so beside every number.
- About six days of lag: never present it as live.
- The 'normal range' rule must be stated, and seasonal effects (Panama drought limits) explained.

**What a reader can do**

- Following the Red Sea, I see tanker transits through Bab el-Mandeb 55% below their one-year median as of a date six days ago, with the conflict and the sanctions on Iran one click away.
- I set an alert on Hormuz and get an inbox and ntfy message when its seven-day average drops below the stated threshold.
- From Taiwan's profile, LANES lists the Taiwan and Luzon straits with their traffic trend.

**From the review.** The rule '7-day average against the trailing one-year median' treats a long disruption as the new normal. PortWatch, checked 2026-11-28:
- Hormuz averaged 90 to 96 transits a day (January to October) in each year from 2022 to 2025, and 78 a day in February 2026. Every month since March 2026 it has averaged 3 to 13 a day, with 3 in November.
- Bab el-Mandeb ran at 66 to 75 a day in 2022 and 2023, and at about 33 since 2024 (26 in November 2026).
Against its trailing year, Bab el-Mandeb reads roughly normal, so the user story's '55% below' cannot appear. Hormuz will read normal by spring 2027. — *Change:* Show two baselines, each with its period named: a fixed pre-disruption baseline (by default the same weeks of 2022 to 2023, changeable by the reader) and the trailing year. Show the date the deviation began, and fire the 60% rule against the fixed baseline. Beside Hormuz, say whether the fall reflects a closure or ships going dark on AIS, and cross-check against Gulf exporters' JODI and EIA figures. The evidence also argues for value 10 and first place.

### WARN — Official travel advice levels for every country

Three governments' official advice for each country, each in its own words and with its date: the US State Department level 1-4 (open JSON; ISO2 codes in the Category field), Canada's advisory state (open JSON: 'Avoid all travel', 'Avoid non-essential travel'…) and the UK FCDO alert status (GOV.UK Content API, one document per country). A module (server/advisories.ts) registers a map layer 'Travel advice' in the Conflict & security group (the highest level across the three, each shown in the detail), a WARN page table sortable by level and date of change, a line on every country profile, and a change kind 'advisory' when a level rises (importance by level: level 4 or 'avoid all travel' = 8). Registry: { code: 'WARN', group: 'World', page: '/warn', on: ['country'], need: 'optional', entity: { hash: 'risk' } }. RISK and CHAIN consume it, so build it first.

**Why it fits the premise.** Governments' own advice levels are dated, sourced official signals of security risk (conflict, terrorism, unrest, kidnapping, health), and a raised level is itself a geopolitical event. The Conflict & security map group has one layer today.

**What it answers in the terminal.** Geopolitical threat scores for countries (Seerist country-of-risk scores, 29 threat types) and the Country Guide's Risk tab (COUN): official public threat levels instead of licensed scores.

**Effort** S · **value** 8/10 · **fit** core

**Data**

- US State Department travel advisories API (free-no-key): <https://cadataapi.state.gov/api/TravelAdvisories>. US Government work, public domain; verified 2026-11-28 (218 entries with level in the title and an Updated date).
- Government of Canada travel advisories (open data) (free-no-key): <https://data.international.gc.ca/travel-voyage/index-alpha-eng.json>. Open Government Licence - Canada (confirm for this feed); verified (230 entries, advisory-state 0-3, date published).
- UK FCDO foreign travel advice via the GOV.UK Content API (free-no-key): <https://www.gov.uk/api/content/foreign-travel-advice/ukraine>. Open Government Licence v3.0; verified (details.alert_status, change_description, reviewed_at). One request per country: cache 24 h and throttle; the index is /api/content/foreign-travel-advice.

**Builds on** `server/mapRegistry.ts registerLayer`; `src/map/layers.ts (security group)`; `server/changes.ts registerChangeKind and emitNew`; `server/cache.ts and server/net.ts`; `src/pages/ProfilePage.tsx (a risk card line)`; `shared/functions.ts`

**Risks**

- Levels are not comparable across governments: show each in its own words and combine only as 'highest of', labelled.
- Advice reflects each government's interests and consular burden, not an objective measure: say so on the page.
- Regional advisories inside a country are not captured by one level.
- About 225 UK requests a day: throttle and cache.

**What a reader can do**

- Before a trip or a deal, I see that the US, Canada and the UK all advise against travel to a country, each with its date.
- I get an alert when the US raises a country on my watchlist to level 4.
- On the map I see where official advice worsened in the last 30 days.

**From the review.** Two problems. First, the risk of 'about 225 UK requests a day' is avoidable: /api/content/foreign-travel-advice lists all 226 countries with public_updated_at and change_description, so only changed countries need fetching. Second, three Anglosphere governments share a viewpoint. Germany's Auswärtiges Amt runs a keyless open-data API with about 200 entries carrying ISO3 codes and four warning flags. At the check it had 19 full travel warnings (including Russia, Iran, Ukraine, Saudi Arabia and Iraq) and 28 partial ones, but its terms ask each user to email and accept them. Canada's feed carries a has-regional-advisory flag that the candidate does not use. — *Change:* Diff the UK index daily. Add Germany as an opt-in fourth government, showing its flags verbatim. Use Canada's regional flag to mark 'parts of the country'. Give WARN its own profile section (see registry-sketches). Consider TRAVEL as the code, because 'warnings' already means data warnings on DATA and in the calendar audit.

### RISK — Country risk card with every input visible, and governance on the map

Three parts. (1) Fix the World Bank source handling so each series carries its own source: wbCountrySeries hard-codes source=2 (server/providers.ts:101), the catalog reads only source 2 (server/web/catalog.ts:28), and the API rejects WGI codes with source 2. Add the six Worldwide Governance Indicators estimates (source 3; 209 economies, 1996-2025, updated 25 Sep 2026) to the catalog and profile series as source 'world-bank-wgi' (the same fix later serves International Debt Statistics, source 6). (2) A Governance group on the map: voice and accountability, political stability, government effectiveness, regulatory quality, rule of law, control of corruption, each with its margin of error. (3) A RISK section on country profiles and a RISK world table listing inputs side by side, each with source and date: the six WGI estimates and their five-year change; ongoing conflicts on the territory (WAR); sanctions programmes aimed at it, by imposer (SANC); a national election within 12 months (ELEC, labelled 'scheduled'); IMF debt and inflation this year (OUT); travel advice (WARN); active orange or red disaster alerts (HAZ, once built). No composite score; an optional count of flagged inputs shows its rule. Registry: { code: 'RISK', group: 'World', page: '/risk', on: ['country'], need: 'optional', entity: { hash: 'risk' } }; the table has 'show on map'. Supersedes the country half of the roadmap row 'Country risk card and company exposure'.

**Why it fits the premise.** A country's risk is its politics, conflicts, sanctions, finances and institutions read together, which is the founding premise. The product already holds most inputs and lacks only governance data and one place that lays the inputs out with their dates.

**What it answers in the terminal.** Country risk assessments and risk premiums (the terminal's country risk assessment and CRP), the Country Guide Risk tab (COUN) and geopolitical country-of-risk scores (Seerist), rebuilt from public inputs without a licensed score.

**Effort** M · **value** 9/10 · **fit** core

**Data**

- World Bank Worldwide Governance Indicators (API, source 3) (free-no-key): <https://api.worldbank.org/v2/country/IRN/indicator/GOV_WGI_PV.EST?source=3&format=json>. CC BY 4.0; perception-based estimates with standard errors; verified 2026-11-28 (lastupdated 2026-09-25).
- Conflicts, sanctions, elections and IMF WEO (already-in-product): <https://www.imf.org/external/datamapper/api/v1/indicators>. Existing WAR, SANC, ELEC and OUT data, each with its own source.
- Travel advice and disaster alerts (derived): <https://cadataapi.state.gov/api/TravelAdvisories>. From the WARN and HAZ candidates.
- OECD country risk classification (optional, later) (free-no-key): <https://www.oecd.org/content/dam/oecd/en/topics/policy-sub-issues/country-risk-classification/cre-crc-current-english.pdf>. PDF only (the OECD page refused automated requests); enter by hand after each meeting or parse; OECD terms with attribution.

**Builds on** `server/providers.ts wbCountrySeries and wbIndicatorAll (per-code source)`; `server/web/catalog.ts wbCatalog`; `src/map/layers.ts (new Governance group)`; `server/sanctions.ts sanctionsFor`; `server/augment.ts conflicts`; `server/elections.ts`; `server/markets.ts imfIndicator`; `src/pages/ProfilePage.tsx`; `shared/functions.ts`

**Risks**

- WGI are perception estimates with margins of error, annual and a year behind: show the margin and the year.
- A composite score would invent precision: keep inputs separate unless the reader turns on the flag count.
- An election is a scheduled event, not a risk in itself: label it as such.
- Changing the World Bank source handling touches every WDI caller: cover it in check:data.

**What a reader can do**

- Opening Niger's profile I see its WGI political-stability estimate and five-year change, the conflicts on its territory, the EU and UN programmes aimed at it and the travel advice, each with its date.
- I sort the RISK table by rule of law and show the bottom quintile on the map.
- I compare two countries' risk inputs side by side without any made-up score.

**From the review.** Governance comes from the WGI alone, although the roadmap's risk card listed V-Dem. Unrest and coups are not inputs. The per-code World Bank source fix names only sources 3 and 6. — *Change:* Add V-Dem's Electoral Democracy Index from Our World in Data's grapher CSV (keyless, through 2025, V-Dem v16; cite V-Dem, whose data are CC BY-SA). Add the IMF Reported Social Unrest Index and coup attempts since 2000 (from UNREST) as dated inputs. Register source 40 (population projections, keyless) in the same fix so that STAT and MAP get demography. The WGI 2025 values are already live (Iran political stability −1.69).

### CBANK — Central-bank monitor: who is hiking, holding or cutting, and what traders expect next

A CBANK page and two map layers for the 49 BIS policy-rate series. Columns: current rate; last move (date and size from the BIS monthly history); months since; cycle over six months (hiking, holding, cutting); real policy rate (rate minus the latest year-on-year CPI from BIS, 63 economies, labelled as the terminal's calculation with both dates; WDI annual inflation where BIS has none, marked); the bank's inflation target where hand-entered from its own page with the source; next meeting; and traders' odds for the next decision from Kalshi's central-bank series (about 25 banks have one: ECB, Bank of England, Bank of Japan, Bank of Canada, RBA, RBNZ, Riksbank, Norges Bank, SNB, RBI, Bank of Korea, Banxico, CBRT, Bank Indonesia, SARB, Bank of Israel, Czech, Polish and Hungarian banks…, plus the Fed per meeting), each with volume, a 'thin' flag and the label 'traders' bets, not a forecast'. Add hand-checked BankSchedule entries for those banks (bankResult already posts their decisions from BIS), show the rate on central-bank institution profiles through the central_bank_of link, and register map layers 'rate cycle' and 'real policy rate'. Put the BIS CPI loader in server/markets.ts so BLOC reuses it. Registry: { code: 'CBANK', group: 'Economy', page: '/cbank', on: ['country', 'institution'], need: 'optional' }. Supersedes the roadmap row 'Central-bank monitor with an implied path per meeting' and the planned hike/hold/cut map.

**Why it fits the premise.** Central banks are where geopolitics hits money: war-driven energy shocks, frozen reserves, pressure on governors. A world stance map with dated decisions, targets and expectations, linked to each country and governor, answers who is tightening and who is under pressure.

**What it answers in the terminal.** Central-bank monitors and meeting calendars (FOMC, CENB, CBRT, the FED, ECB, BOE and BOJ portals, BTMM), the market-implied path per meeting (WIRP, FFIP) through public odds, inflation against target (IFMO) and real rates in place of breakevens (ILBE).

**Effort** M · **value** 9/10 · **fit** core

**Data**

- BIS central bank policy rates (WS_CBPOL) (already-in-product): <https://stats.bis.org/api/v1/data/WS_CBPOL/M../all?lastNObservations=1&format=csv>. BIS terms: free with attribution; 49 series at the check.
- BIS consumer prices, year-on-year (WS_LONG_CPI, unit 771) (free-no-key): <https://stats.bis.org/api/v1/data/WS_LONG_CPI/M..771/all?lastNObservations=1&format=csv>. Verified 2026-11-28: 63 economies monthly, latest October 2026; BIS terms with attribution.
- Kalshi Economics series (central-bank decisions) (already-in-product): <https://api.elections.kalshi.com/trade-api/v2/series?category=Economics>. Public market data from the endpoints the product already reads for elections; verified series list (956 series); flag thin markets.
- Central banks' own meeting schedules (example: Norges Bank) (free-no-key): <https://www.norges-bank.no/en/topics/Monetary-policy/Policy-rate/Key-policy-rate-Monetary-policy-meetings-and-changes-in-the-policy-rate>. Official pages, entered by hand and checked yearly; the existing audit warns when a list runs out.

**Builds on** `server/markets.ts policyRates and policyRateHistory`; `server/econCalendar.ts BANK_SCHEDULES and bankResult`; `server/predictionMarkets.ts kalshi()`; `src/pages/profile/LiveSections.tsx RatesSection`; `server/mapRegistry.ts registerLayer`; `server/graph.ts central_bank_of links`; `shared/functions.ts`

**Risks**

- Kalshi markets outside the Fed are thin: hide them below a volume floor and never call them forecasts.
- The real rate uses past inflation: label it backward-looking.
- Hand-entered schedules and targets need a yearly check.
- BIS CPI covers 63 economies; the rest fall back to annual WDI, marked per cell.

**What a reader can do**

- On the stance map I see which central banks cut in the last six months and which have negative real rates.
- Before Türkiye's next meeting I see the current rate, the last move, inflation against target and what traders bet, with volume.
- Opening the Bank of Japan's own profile I see its rate, last move and next meeting.

**From the review.** Kalshi has decision series for about 25 central banks, but the open December 2026 events are thin. Contracts traded so far:
- BoE about 56,000; BoJ about 71,000; ECB about 20,000.
- Brazil 15,000; Riksbank 11,000; Türkiye 8,000; Poland 3,000; South Africa 2,800 (January 2027 event).
- India: no open market.
- The Fed: 31 million.
Under the product's 25,000 floor, only the Fed, BoE and BoJ would show. The real rate rests on BIS CPI for 63 economies, with annual WDI as the fallback. — *Change:* Show odds for the Fed, BoE and BoJ, plus the ECB when it passes the floor, and hide the rest. Do not describe it as 'traders' odds for 25 banks'. Compute real rates from the IMF CPI dataflow on api.imf.org: 135 economies with September or October 2026 year-on-year figures, no key. Keep BIS as a cross-check, and put the IMF CPI loader in server/markets.ts for BLOC to reuse. Before hand-entering inflation targets, read the IMF Monetary Policy Frameworks Toolkit (MPFT, 50 economies, with independence and policy-strategy pillars). Value 8.

### BLOC — Bloc board: a dated country grid for G7, G20, BRICS, the EU, ASEAN, OPEC+ or any list

A BLOC page that renders one row per member of any group the knowledge web holds (membersOf: G7, G20, BRICS, EU, ASEAN, OPEC+, NATO, African Union), a watchlist, or 'countries under a sanctions programme'. Columns, each cell with source, period and an M/A frequency mark: inflation year on year (BIS monthly where available, WDI annual otherwise), policy rate and real rate, 10-year yield and its spread to US Treasuries (to the Bund for euro members) with a two-year z-score from tenYearHistory, currency change over 1M and 1Y, main share index YTD, IMF growth and general-government debt this year, next national election, sanctions programmes aimed at it, travel advice level. Median and rank rows, sort by any column, 'show on map' for the selected column, export. Registry: { code: 'BLOC', group: 'Economy', page: '/bloc', on: ['igo'], need: 'optional', entity: { page: '/bloc', param: 'group' } } ('BRICS BLOC'; plain BLOC opens the G20). The currency column reuses fxBoard rows, so fix its two faults here: keep TWD and HKD (server/markets.ts:121) and link each currency to its largest user by GDP with gdpRanking, as fxMatrix already does (today EUR links to Andorra and INR to Bhutan). Supersedes roadmap item 7 'Peer tables with statistics rows' for countries and the spread and z-score half of 'World bonds table and curve overlays'.

**Why it fits the premise.** Blocs are how the world is read: the BRICS against the G7, the EU's members, OPEC+. A grid of dated monthly figures with median and rank, one click from the map, turns country pages into comparisons using data the product mostly holds already.

**What it answers in the terminal.** The cross-country economic matrix (ECMX, GEW), the world bond board with spreads and deviations (WB, WBX, MSM), the inflation monitor table (IFMO) and monthly world indicator maps.

**Effort** M · **value** 9/10 · **fit** core

**Data**

- BIS consumer prices, year-on-year (WS_LONG_CPI) (free-no-key): <https://stats.bis.org/api/v1/data/WS_LONG_CPI/M..771/all?lastNObservations=1&format=csv>. 63 economies monthly (verified); BIS terms with attribution.
- BIS policy rates, ECB/OECD/US Treasury yields, IMF WEO, WDI (already-in-product): <https://stats.bis.org/api/v1/data/WS_CBPOL/M../all>. Existing loaders with their own sources and freshness.
- Yahoo Finance spark (currencies and share indices) (already-in-product): <https://query1.finance.yahoo.com/v8/finance/chart/>. Delayed, personal use only, as today.

**Builds on** `server/graph.ts membersOf and membersByName`; `server/markets.ts policyRates, tenYearFor, tenYearHistory, fxBoard, imfIndicator`; `server/marketBoards.ts indexBoard and SHARE_INDICES`; `server/web/weights.ts gdpRanking`; `src/components/TableTools.tsx (export)`; `server/mapRegistry.ts registerLayer`; `src/pages/ComparePage.tsx patterns`

**Risks**

- Monthly and annual values in one column can mislead: mark the frequency and period in every cell.
- Members without free data (Iran, Russia in places) must show 'no free source', never a blank or zero.
- z-scores over short monthly histories need the window stated.
- Yahoo data remain personal-use only.

**What a reader can do**

- BLOC BRICS shows each member's inflation, real policy rate, 10-year spread to Treasuries and next election, with median and rank rows.
- I sort the G20 by real policy rate and show it on the map.
- I run BLOC on my 'Gulf' watchlist and export the table with sources.

### HAZ — Disaster alerts on the map, with what lies nearby

Extend the new hazard module (server/hazards.ts, which registers the USGS earthquake overlay) with GDACS alerts: tropical cyclones, floods, volcanoes, droughts, wildfires and earthquakes, each with alert level (green, orange, red), severity text, exposed population, country and coordinates (162 events in the RSS at the check). Register an overlay 'disasters' (orange and red by default, green on request; earthquakes deduplicated against USGS) and a HAZ page listing active orange and red events with what lies nearby from the graph: capitals and cities within a stated distance, chokepoints (once LANES exists) and the country's top-ranked commodities from the curated producer rankings, labelled 'near, not necessarily affected'. A line on country profiles for active alerts, and a change kind 'hazard' for orange (importance 6) and red (8) alerts. Registry: { code: 'HAZ', group: 'World', page: '/', query: { points: 'quakes,disasters' }, on: ['country'], need: 'optional' } (the map already turns overlays on with ?points=).

**Why it fits the premise.** Disasters move food, energy and politics: a cyclone over Bangladesh, floods in a grain belt, an earthquake near chip plants. Live events over countries and what they hold fit the map-first premise, and the overlay base was just built for this.

**What it answers in the terminal.** Natural hazards over assets (BMAP STORM, the asset map's earthquake layer) and physical climate risk (ESG CLMR) shown as live, sourced events rather than licensed scores.

**Effort** S · **value** 8/10 · **fit** core

**Data**

- GDACS alerts RSS (Global Disaster Alert and Coordination System, UN and European Commission) (free-no-key): <https://www.gdacs.org/xml/rss.xml>. Verified 2026-11-28: 162 items with gdacs:alertlevel, gdacs:eventtype, gdacs:iso3, gdacs:country, geo:Point, severity and population. Reuse terms not reviewed: cite GDACS.
- USGS earthquake feed (already-in-product): <https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson>. Public domain; already registered as the 'quakes' overlay.
- Cities, capitals and producer rankings from the knowledge web (already-in-product): <https://www.wikidata.org/>. Wikidata CC0 and the curated overlay.

**Builds on** `server/hazards.ts (quakes overlay)`; `server/mapRegistry.ts registerOverlay`; `src/map/overlays.ts OVERLAYS`; `server/changes.ts registerChangeKind`; `server/newsParse.ts RSS parsing`; `server/graph.ts city entities with coordinates`; `server/data/curated.ts producer rankings`

**Risks**

- Green alerts are numerous (134 wildfires at the check): default to orange and red.
- Distance is not damage: label the nearby list as proximity only.
- GDACS terms not reviewed; duplicates with USGS earthquakes must be merged.

**What a reader can do**

- A red cyclone alert near Myanmar appears on the map and in my inbox, with the cities and ports nearby and the alert's own page.
- On Chile's profile I see the active orange alerts and the copper rank of the country.
- TODAY lists the new orange and red alerts since my last visit. (It does: TODAY's 'The world' lists hazard changes graded 6 or more, and orange alerts are graded 6, red ones 8; 'On your lists' shows those about the reader's lists from 4.)

**From the review.** Disease outbreaks, the hazard most likely to close borders, are absent. ReliefWeb cannot be a fallback source: its API refused an unapproved appname with 403 at the check. — *Change:* Ship OUTBREAK (WHO Disease Outbreak News, keyless) in the same release, with its country-level events in the hazard list and in TODAY, or fold it into HAZ. Leave ReliefWeb out until an appname is approved.

### DUE — Deadlines: sanctions renewals, emergency anniversaries and rule dates in the calendar

A new calendar kind 'deadline' and a DUE view of CAL. (1) The EU Sanctions Map API lists 55 restrictive-measure regimes, 32 with an expiry date (at the check: Venezuela 9 Jan 2027, Belarus 27 Feb 2027, Iran human rights 12 Apr 2027, Russia 27 May 2027, Syria 31 May 2027) and the measures each imposes (asset freeze, arms export, restrictions on goods, ports and vessels, LNG, investments…). Expiry dates become graded deadlines with 'expected: renewal' and an outcome posted when the next reading shows a new date or none; measure types and legal acts appear on SANC sections and the EU's regime list. (2) US national emergencies behind sanctions programmes: the Federal Register's 'Continuation of the National Emergency' notices (799 documents) give each emergency's anniversary, shown as a dated deadline with the last continuation linked. (3) Comment-closing and effective dates of Federal Register rules naming a watched entity (comments_close_on, effective_on). A change kind 'deadline' fires seven days before. Registry: { code: 'DUE', group: 'Economy', page: '/calendar', query: { view: 'due' }, on: ['country', 'igo'], need: 'optional', entity: { page: '/calendar', param: 'place', query: { view: 'due' } } }. Also refresh the hand-checked IGO meetings past 16 Dec 2026, which the audit is about to flag.

**Why it fits the premise.** Sanctions renewals are scheduled geopolitical tests (every EU Russia renewal needs unanimity), and rule deadlines decide when trade restrictions bite. The product grades and alerts on dated events already but sees none of the legal calendar behind sanctions.

**What it answers in the terminal.** The policy and regulatory calendar (ECO government events, BGOV schedules), the measure types of sanctions data, and rulemaking deadlines (BGOV, BLAW).

**Effort** M · **value** 8/10 · **fit** core

**Data**

- EU Sanctions Map API (restrictive-measure regimes) (free-no-key): <https://www.sanctionsmap.eu/api/v1/regime>. Verified 2026-11-28: 55 regimes, 32 with an expiration timestamp, measures and legal acts. An EU-run site; reuse terms to confirm; link each regime to its EUR-Lex act.
- Federal Register API (continuation notices, rule dates) (already-in-product): <https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=%22Continuation+of+the+National+Emergency%22>. Public domain; no key; verified (799 matching documents).

**Builds on** `server/econCalendar.ts (CalKind, buildCalendar, importance grading, listWarnings)`; `server/sanctions.ts programTarget and sanctionsFor`; `server/tariffs.ts federalRegister()`; `src/pages/profile/SanctionsSection.tsx`; `src/pages/CalendarPage.tsx`; `server/changes.ts registerChangeKind`

**Risks**

- The Sanctions Map API is undocumented and may change; check expiry dates against the Council decision (timestamps are local midnight).
- UN-adopted regimes have no EU expiry: show 'set by the UN'.
- The US anniversary rule must be stated: a continuation notice is due before each anniversary.

**What a reader can do**

- DUE shows that the EU's sanctions on Venezuela expire on 9 January 2027, graded, with the measures they impose.
- Seven days before the Russia regime's expiry I get an alert, and afterwards the calendar shows whether it was renewed.
- On Iran's profile I see every EU and US measure aimed at it with its next renewal date.

**From the review.** Four problems:
- Every EU date quoted is a day early. The API's timestamps are midnight Brussels time: Venezuela is 10 Jan 2027 (not 9 Jan), Belarus 28 Feb 2027, Iran human rights 13 Apr 2027 and Syria 1 Jun 2027.
- 'Russia 27 May 2027' is the regime on the internal situation in Russia (until 28 May 2027). The sectoral economic regime runs until 31 Jul 2027. The individual-listings regime for Ukraine's territorial integrity shows 22 Sep 2029, which looks wrong and needs checking against the Council decision.
- Part 3 (Federal Register comment and effective dates) duplicates RULES.
- The matrix row names UN mandate dates, but the candidate omits them. — *Change:* Convert timestamps in Europe/Brussels and show 'applies until <date>'. Name regimes by their full specification, and flag any expiry more than 18 months away for checking. Keep DUE as the calendar kind and let RULES feed the Federal Register dates. Add Security Council mandate and sanctions-renewal deadlines from the UN Digital Library voting data (keyless; the resolution title carries the date: S/RES/2838 (2026) extends UNISFA until 15 Nov 2027, S/RES/2835 UNSMIL until 31 Oct 2027). Add treaty-withdrawal effective dates from TREATY (Niger's ICC withdrawal takes effect 18 Jun 2027). Correct the user story to 10 January 2027 for Venezuela.

### SIDES — Who fights whom: sides and status for every listed conflict

**Dropped from round 4 (8 December 2026).** Wars & factions (GitHub main 312e243, merged into the development branch) covers it: the sides of every war inside the List of ongoing armed conflicts with the revision they come from, checked every 3 hours; wars between states; armed groups as profiles; the map's "Who is fighting" and "Sides in one war"; 'UKR WAR' opens Ukraine's conflicts; a state joining or leaving a side, a new war between states, one that ends and a conflict leaving the list are changes. Not taken from this candidate: WAR's intensity and continent filters in the address, and a separate 'party to' link (the merge uses 'fights_in').

For each conflict on WAR, read its Wikipedia article's Infobox military conflict (combatant1/2/3, status, date, place, territorial changes) with the existing template parser and wikiBatch (50 titles per request). Store 'party to' links (countries and IGOs as entities, armed groups as named text) separate from 'location of fighting', with 'supported by' entries kept apart or excluded; show sides on WAR rows and conflict profiles, with the article revision date. Emit a 'conflict' change when a conflict leaves the list (augment.ts treats this silently today). Give WAR an entity form (a country or state: its conflicts, opening the profile's #conflicts section, so 'UKR WAR' works) and move WAR's intensity and continent filters into the address. Map variant: 'party to a conflict' beside 'fighting on its territory'. Registry: { code: 'SIDES', group: 'World', page: '/conflicts', query: { view: 'sides' }, on: ['country'], need: 'optional' }.

**Why it fits the premise.** Today the map says where fighting happens, not who fights; parties link conflicts to governments, alliances, sanctions and arms, which is exactly the knowledge web's job.

**What it answers in the terminal.** Conflict and security event monitoring (BMAP layers, TOP, N and NI conflict news) and the actor side of geopolitical threat data (Seerist).

**Effort** M · **value** 8/10 · **fit** core

**Data**

- Wikipedia conflict articles (Infobox military conflict) (already-in-product): <https://en.wikipedia.org/wiki/List_of_ongoing_armed_conflicts>. CC BY-SA; read through the existing Wikipedia batch reader with the product's User-Agent.

**Builds on** `server/worldEvents.ts parseConflicts`; `server/augment.ts loadConflicts`; `server/electionParse.ts extractTemplate and templateParams`; `server/elections.ts wikiBatch`; `src/pages/ConflictsPage.tsx`; `server/graph.ts setLiveRels (new 'party_to' link type in shared/types.ts)`; `shared/functions.ts WAR entity form`

**Risks**

- Combatant lists are contested and often edited: show the revision date and never infer support relations.
- Non-state groups have no entities: keep them as text.
- Infobox formats vary across articles: the parser must skip what it cannot read and say so.

**What a reader can do**

- WAR shows the sides of the Sudan war next to its deaths and locations, linked to each country's profile.
- 'UKR WAR' opens Ukraine's conflicts directly.
- I get a change when a conflict drops off the list, so I can check whether it ended.

### PRINT — Each release with expected, actual, prior as first printed, revised and surprise

Roadmap item 1 with public expectations. For each calendar release: expected, named per row (the median implied by Kalshi's threshold markets for US CPI, core CPI, payrolls, unemployment and GDP and for UK, Canada, Japan, euro-area, German, French, Italian, Australian and Mexican inflation where a market exists, with volume; GDPNow for US GDP via the keyless FRED CSV the product already uses; otherwise 'no public expectation'); actual; prior as first printed (from the stored first capture) and prior as revised (FRED's current vintage), both labelled; surprise = actual minus expected, and its z-score against the release's own stored history once 12 are kept, labelled as the terminal's calculation. A PRINT pane per release: the last 12 prints (usResult already fetches 27 months), first prints where stored, and the currency, index and 10-year move on past release days (from REACT). Fixes included: 'Result not published in the open data yet' becomes 'No result source connected for this release' (src/pages/EconCalendar.tsx:91); a German flash HICP result copying eaHicpResult with geo=DE; series specs for US productivity, import prices and real earnings (FRED ids to verify). Registry: { code: 'PRINT', group: 'Economy', page: '/calendar', query: { view: 'print' }, on: ['country'], need: 'optional' }. Also covers the 'prior and revised' part of roadmap item 2.

**Why it fits the premise.** The research's first principle is that every scheduled event has an expected and an actual. Kalshi's economics series reach well beyond the US (verified), so 'expected' can be filled from a named public source without licensed surveys.

**What it answers in the terminal.** Release detail with expected, actual, revised and market reaction (ECO drill-down, ECOS), economic surprise indices (ECSU) computed against named public expectations, and point-in-time first prints.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- FRED series CSV (keyless) including GDPNOW (already-in-product): <https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPNOW>. The product reads fredgraph.csv without a key (server/markets.ts:206); FRED terms; not reachable from this sandbox, works from the product.
- Kalshi Economics series (CPI, payrolls, unemployment, GDP by country) (already-in-product): <https://api.elections.kalshi.com/trade-api/v2/series?category=Economics>. Public market data; verified series such as KXCPIYOY, KXPAYROLLS, KXUKCPIYOY, KXJPCPIYOY, KXEZCPIYOYF, KXDECPIPREL; thin markets flagged.
- Eurostat HICP flash (JSON-stat) (already-in-product): <https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_manr>. Eurostat reuse with attribution.

**Builds on** `server/econCalendar.ts US_RELEASES, usResult, eaHicpResult, updateResults, resultsStore`; `src/pages/EconCalendar.tsx`; `server/predictionMarkets.ts kalshi() fetch pattern`; `server/changes.ts kvGet and kvSet`; `server/markets.ts fredSeries`

**Risks**

- Implied medians from threshold ladders need interpolation: state the method and the volume.
- Most non-US rows will have no expectation: say so instead of leaving blanks.
- First-print history exists only from the first fetch onward.
- Kalshi's market list changes: match series by ticker with a tested table.

**What a reader can do**

- UK CPI shows 'expected 3.1% (Kalshi, $40k traded)', actual 3.4% and the surprise, with the pound's move that day.
- For US payrolls I see the prior as first printed and as revised, side by side.
- Opening PRINT for US CPI I see the last 12 prints and their surprises.

**From the review.** Kalshi's non-US inflation series are dormant (checked 2026-11-28):
- KXUKCPIYOY, KXJPCPIYOY and KXCACPIYOY have events but no markets.
- KXEZCPIYOYF, KXDECPIPREL and KXFRCPIPREL each had one April 2026 event, with 15 markets and zero volume.
- Only the US series trade: CPI (KXCPIYOY, 1.6 million contracts on the September print) and payrolls (350,000 to 440,000 contracts a month).
So the user story 'UK CPI shows expected 3.1% (Kalshi, $40k traded)' cannot happen, and the themes' 'inflation or GDP markets for a dozen economies' overstates the coverage. The code PRINT also reads as 'print this page', and the roadmap plans printing and image export. — *Change:* Use market expectations for the US only: Kalshi, GDPNow and the Cleveland Fed nowcast. Elsewhere, name an official quarterly path, labelled as a projection and not a consensus: the Bank of England, ECB staff, the BoJ outlook, Norges Bank's published dataset or the ECB SPF. Where none exists, show 'no public expectation'. Keep the first-print store, the revised prior and the 'no result source connected' fix, which hold everywhere. Lower the value to 6, rank it after CBANK, BLOC and the OUT/PROJ work, and rename the code (for example RELEASE).

### REACT — Market reaction around any dated event

For any dated event the product holds (national election, central-bank decision, release result, sanctions designation batch, US tariff action, conflict intensity change, leader change, red disaster alert), the move in the country's main share index, its currency against the dollar and its 10-year yield from the last close before the event to 1 and 5 trading days after, beside the same window's move in the S&P 500 and the euro as a benchmark, computed from series already downloaded (spark 1y or 5y, tenYearHistory, daily curves), with the closes and dates shown and the label 'moves around the event, not caused by it'. Shown on election and event profiles, on CAL rows after a result, on change-feed items in ALRT, and on a REACT page of the largest reactions in the last 90 days. Registry: { code: 'REACT', group: 'Markets', page: '/react', on: ['country', 'event'], need: 'optional' }. Supersedes the roadmap row 'Election surprise and market reaction' (generalises it to every event).

**Why it fits the premise.** Markets are the premise's lens on the world: how a currency took a coup, how a yield took a budget vote, how an index took sanctions. Every input is already in the product; only the event window is missing.

**What it answers in the terminal.** Analysing market reactions to data releases (ECO, Bloomberg's economics page), election-night reaction (no Terminal function confirmed) and event-driven movers (GMM, MOV) keyed to events.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- Yahoo Finance spark (indices and currencies) (already-in-product): <https://query1.finance.yahoo.com/v8/finance/chart/>. Delayed, personal use only; computed locally, not redistributed.
- Official daily yields (US Treasury, Bank of Canada, Japan MOF, Bank of England, ECB) (already-in-product): <https://home.treasury.gov/resource-center/data-chart-center/interest-rates>. Official sources already read; monthly-only countries show no 1-day window.
- Event dates from ELEC, CAL, SANC, WAR and the change feed (derived): <https://www.federalregister.gov/developers/documentation/api/v1>. The product's own records.

**Builds on** `server/markets.ts spark, windowChanges, tenYearHistory`; `server/marketBoards.ts SHARE_INDICES`; `server/econCalendar.ts results`; `server/elections.ts`; `server/changes.ts change feed`; `src/pages/profile/ElectionSection.tsx`

**Risks**

- Correlation is not causation: the label must say 'around the event'.
- Markets closed on event days and time zones shift windows: define 'last close before' precisely.
- Monthly yields make short windows impossible for most countries: show n/a.
- Yahoo coverage gaps and personal-use terms.

**What a reader can do**

- On an election profile I see the index, currency and 10-year yield from the close before the vote to five days after, against the S&P 500.
- REACT lists the ten largest currency moves around events in the last 90 days.
- After a central-bank surprise the CAL row shows the currency's move.

**From the review.** REACT supersedes 'Election surprise and market reaction' but covers only the market half. The surprise of the result against the final polls and odds is lost. — *Change:* Keep that roadmap row partly open, covered by POLLS (poll median against the result) and ODDS (final odds against the result), and have REACT show both surprises beside the market moves.

### CHAIN — Where a commodity comes from, what threatens it and who restricts it

A CHAIN section on commodity profiles and a world table: concentration of world exports (HHI and top-3 share from comtradeProduct, already cached); the share of exports from countries with a sanctions programme, an ongoing conflict, a national election within 90 days or the highest travel advice level (each input listed with source and date); export restrictions on the commodity's HS products from OECD's 'Export restrictions on critical raw materials' (policy type: export tax, licensing requirement, export quota, VAT rebate withdrawal; year; link to the official notice), with a change when a new restriction by a top-five exporter appears; and, once LANES exists, the chokepoints its seaborne trade passes. Registry: { code: 'CHAIN', group: 'World', page: '/chain', on: ['commodity', 'country'], need: 'optional', entity: { hash: 'chain' } } (a country: its restrictions and the commodities it dominates).

**Why it fits the premise.** Critical minerals and food are where trade becomes leverage: China's export licensing, Indonesia's ore ban, Congo's cobalt quotas. The card joins trade, sanctions, conflicts and elections the product already holds with an official inventory of restrictions.

**What it answers in the terminal.** Metals, mining and critical minerals (METL, MINE, BNEF), commodity trade flows and import dependence (AHOY, ECTR), and supply-chain georisk (Bloomberg's supply-chain georisks work).

**Effort** M · **value** 8/10 · **fit** core

**Data**

- OECD Export restrictions on critical raw materials (SDMX dataflow DSD_QDD_TAD_EXP_RESTRIC@DF_QDD_TAD_EXP_RESTRIC) (free-no-key): <https://sdmx.oecd.org/public/rest/data/OECD.TAD.ADM,DSD_QDD_TAD_EXP_RESTRIC@DF_QDD_TAD_EXP_RESTRIC,/CHN.......?format=csvfilewithlabels>. Verified 2026-11-28: annual 2009-2024, policy type, HS 2007 product, links to official notices; about 55,000 rows for China alone (21 MB), so fetch per exporter weekly; OECD API allows about 20-60 downloads an hour; OECD terms with attribution.
- UN Comtrade (exports by reporter for a product) (already-in-product): <https://comtradeapi.un.org/public/v1/preview/C/A/HS>. Public preview API, already cached 7 days.
- Sanctions, conflicts, elections and travel advice (derived): <https://cadataapi.state.gov/api/TravelAdvisories>. From SANC, WAR, ELEC and WARN.

**Builds on** `server/providers.ts comtradeProduct`; `shared/products.ts (HS codes linked to commodities)`; `server/data/curated.ts COMMODITIES`; `src/pages/profile/Sections.tsx ProducersSection`; `server/sanctions.ts sanctionsFor`; `server/augment.ts conflicts`; `server/changes.ts registerChangeKind`

**Risks**

- The OECD inventory is annual and stops at 2024: newer controls (China's 2025 rare-earth rules) need hand entry with source or the RULES tracker.
- HS 2007 codes must be mapped to the product's HS codes.
- 'Share from risky countries' describes exposure; it is not a probability.
- Comtrade's latest year is one to three years old.

**What a reader can do**

- On cobalt's profile I see that most exports come from one country with an ongoing conflict, and its export-quota history with official links.
- CHAIN lists every export tax and licensing rule China applies to graphite, with years.
- I get a change when a top-five exporter adds a restriction on a mineral I watch.

**From the review.** It treats nickel, cobalt and lithium as having no price, and it does not describe how the OECD inventory's rows are laid out. — *Change:* Price these minerals monthly now from the IMF PCPS dataflow (keyless, to Oct 2026): cobalt PCOBA, lithium PLITH, nickel PNICK and uranium PURAN, with tin, zinc, platinum and palladium; rare earths still have no price. In the OECD file each measure spreads over several POLICY_DESCRIPTION rows (for example 'TEMP: is the measure temporary?'), so group by reporter, HS 2007 product, policy type and year before counting measures. With Hormuz nearly closed since March 2026, add a 'share of seaborne exports through a disrupted chokepoint' input once LANES ships (Gulf urea, LNG and crude).

### TODAY — Today: a sourced brief of what changed and what is due

A TODAY page and a scheduled digest built only from facts the product holds, each line with source and time and no generated prose: what changed since the last visit for every entity in the user's watchlists, notes and positions (change feed); calendar items graded 7 or more today and tomorrow (decisions, releases, summits, votes, deadlines); new sanctions designations and tariff actions; conflict changes; orange and red hazard alerts; the largest currency, index and yield moves among watched places; data warnings. Regional editions (Africa, Gulf and Middle East, Asia-Pacific, Europe, Americas) by entity region. Delivery at a chosen local time through the existing outbox (inbox, ntfy, Slack, Discord, JSON) with lines capped and grouped. Registry: { code: 'TODAY', group: 'Research', page: '/today', on: ['region', 'country', 'igo'], need: 'optional' }. Implements the digests planned in docs/TERMINAL_RESEARCH.md section 2.2.

**Built** (8 December 2026). The TODAY page (`TODAY`, `/today`; `EU TODAY`, `DEU TODAY` for one region or place) and the daily brief at the reader's chosen local time, through the alert rule 'Daily brief' (inbox, desktop, ntfy, Slack, Discord, JSON). `server/today.ts` builds five sections (Due today and tomorrow, On your lists, The world, Markets, Data warnings) from the change feed, the calendar, the knowledge web and the scheduler, with source, time and link on every line, and makes no request of its own. The three stories below are checks 0a to 0c of check:today. Live, briefs went out at each reader's time and never twice, one was sent marked late after the terminal was off, a brief due during the calendar's first build waited for it, and ntfy delivered a brief of 2,980 bytes. Since the December fixes (round 3): Slack text is escaped, so a headline holding "<!channel>" pings no one, and the terminal's own links stay links; a late brief keeps importance 5 and so reaches rules at the Alerts editor's default, and TODAY says when no rule delivers the brief; a brief waits only for sources that have worked, and names each wait with its time; the lines saying when the terminal was not running are never dropped from Data warnings. Conflict changes, the changes to wars' sides among them, enter The world at any grade. Live (9 December), a brief sent 6 minutes late named its wait ("It then waited for Leaders, Congress, mayors, conflicts and elections … from 02:04 UTC"), and one sent 3 minutes 47 seconds after its time was on time.

**Why it fits the premise.** The reader's day starts with what changed in the world they follow; the change feed, calendar and markets already hold every line, so the brief is assembly, not new data, and it never writes text the product cannot source.

**What it answers in the terminal.** Morning briefings and daily reports built from the user's lists (DAYB, Morning Report, BRIE) and ready-made alert sets (SALT).

**Effort** S · **value** 8/10 · **fit** adjacent

**Data**

- The change feed, the calendar, the knowledge web and the scheduler (already-in-product): no new source; each line keeps its own source.

**Builds on** `server/today.ts` (built), which reads `server/changes.ts` (the change feed and the last visit), `server/econCalendar.ts calendarFor`, the market, currency, yield and rate changes the market jobs record (not `server/markets.ts` boards: a page view reads no board) and the scheduler's job states, keeps reader settings in the table `today_readers` (not `server/private.ts` prefs), and delivers through `server/alerts.ts` (outbox and webhooks); `src/pages/AlertsPage.tsx` patterns

**Risks**

- A long brief is unread: cap lines per section and group by entity. Done: each section is capped and grouped, with '+N more'.
- Time zones for delivery and 'today'. Done: the browser's zone after sign-in, or the reader's choice; due times hold across daylight-saving changes.
- After a restart the baseline rule means older changes do not appear: say so. Done: the page says 'Tracked here only since after …' and 'Not read yet', and when the calendar is not built yet.

**What a reader can do**

- At 07:00 my ntfy brief lists the Fed decision due today, two new EU designations on Russia and a red flood alert in Pakistan, each with a link.
- The Africa edition shows only changes for African entities.
- Opening TODAY after a week away shows everything since my last visit, grouped by entity.

### NAMES — Every sanctions list, searchable, with delistings and vessels

(1) Add Canada's consolidated autonomous sanctions list (XML, 2.9 MB) and Switzerland's SECO consolidated list (XML, 22 MB, streamed) to the OFAC, EU, UK and UN lists, with programmes mapped to target countries; Australia's DFAT list later (its download failed from the sandbox). (2) LISTS <name>: a free-text search across every list's names and aliases over the byName index that already exists, showing the matching rule and the existing 'a name match is not an identity check' notice. (3) Delistings: compare the stored firstSeen keys with the current lists and record 'removed from <list>' sanctions changes (reusing the rule that a list which failed to load keeps its history, so a failure never looks like mass delisting). (4) Vessels: list vessel listings per list with IMO number, flag and programme (parsed today, never shown) on SANC and LISTS. (5) Divergence: for each target country and programme, which imposers list it and which do not. Registry: { code: 'LISTS', group: 'World', page: '/lists', params: [{ name: 'words', about: 'A name to look for in every list', query: 'q' }] }.

**Why it fits the premise.** Who sanctions whom, and who does not, is core geopolitics; delistings are as newsworthy as designations, and the shadow fleet is visible through vessels the lists already name.

**What it answers in the terminal.** Sanctions and export-control screening (Bloomberg's sanctions data) and the identity side of vessel tracking (sanctioned vessels from BMAP V and AHOY).

**Effort** M · **value** 8/10 · **fit** core

**Data**

- Canada consolidated autonomous sanctions list (XML) (free-no-key): <https://www.international.gc.ca/world-monde/assets/office_docs/international_relations-relations_internationales/sanctions/sema-lmes.xml>. Verified 2026-11-28 (2.9 MB); Government of Canada terms (Open Government Licence - Canada to confirm).
- Switzerland SECO consolidated sanctions list (XML) (free-no-key): <https://www.sesam.search.admin.ch/sesam-search-web/pages/downloadXmlGesamtliste.xhtml?lang=en&action=downloadXmlGesamtlisteAction>. Verified (21.9 MB, list date 2026-11-20); Swiss federal terms not reviewed.
- OFAC, EU, UK and UN lists (already-in-product): <https://ofac.treasury.gov/specially-designated-nationals-and-blocked-persons-list-sdn-human-readable-lists>. Existing loaders in server/sanctions.ts.

**Builds on** `server/sanctions.ts loadList, parseByHeader, nameKeys, refreshSanctions (firstSeen), byName`; `server/web/links.ts sanctionLinks`; `src/pages/profile/SanctionsSection.tsx`; `src/map/layers.ts sanctions variants`; `server/changes.ts`

**Risks**

- Name matches create false positives: keep the identity notice on every result.
- A list that fails to load must not create delistings.
- Large XML files: stream-parse and refresh daily.
- List formats change without notice: fixtures in check:parsers.

**What a reader can do**

- LISTS sovcomflot finds the company on several lists with its programmes and listing dates.
- I get a change when the EU removes a person from its list.
- On Russia's profile I see the vessels designated by each imposer with IMO numbers and flags.

**From the review.** Australia is deferred because 'its download failed from the sandbox', yet DFAT's consolidated list downloaded at the check (xlsx, 1.38 MB, last modified 27 Nov 2026). The code LISTS reads as the user's own lists: WL watchlists, PULSE <list>. — *Change:* Add Australia now, beside Canada (XML, 2.9 MB, last modified 23 Nov 2026) and SECO. It needs a small .xlsx reader built on the existing zipLines (server/reserves.ts:23), which also unlocks the GSCPI workbook, the UN migrant-stock tables and the EU Weekly Oil Bulletin. Rename the code, for example LISTED.

### REPAY — Sovereign stress card and debt wall, from public inputs

On country profiles and a world table, the public inputs of a sovereign's ability to pay, following the published structure of the terminal's sovereign model without copying its numbers: public and publicly guaranteed external debt service due this year and next (World Bank IDS, source 6, updated 5 Nov 2026), WDI reserves against that debt service, interest as a share of revenue and general-government debt and deficit (IMF), the ECB's sovereign stress indicator (daily for 11 euro-area countries, monthly for 17 European countries), the 10-year spread to Bunds or Treasuries (held), and default history (Bank of Canada-Bank of England Sovereign Default Database, annual). A debt-service-by-year chart (the debt wall) with a table for low- and middle-income countries. Each input carries source and date; no default probability and no composite unless labelled as the terminal's calculation. Registry: { code: 'REPAY', group: 'Economy', page: '/repay', on: ['country'], need: 'optional', entity: { hash: 'repay' } }. Uses RISK's per-code World Bank source fix. Supersedes the roadmap row 'Debt wall' for developing countries; debt offices' security lists stay on the roadmap.

**Why it fits the premise.** A refinancing wall in an election year or during a war is a political risk, and the creditor mix is geopolitics; ability to pay combines the economy, politics and geopolitics the product already tracks.

**What it answers in the terminal.** Sovereign default-probability and country-risk models (SRSK's structure), debt outstanding by maturity (DDIS) for developing countries, and sovereign CDS (SOVR) replaced by public stress indicators and spreads.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- World Bank International Debt Statistics (source 6), projected debt service by year (free-no-key): <https://api.worldbank.org/v2/sources/6/country/KEN/series/DT.TDS.DPPG.CD/counterpart-area/WLD/time/YR2027?format=json>. CC BY 4.0; verified 2026-11-28 (lastupdated 2026-11-05); low- and middle-income countries only.
- ECB CISS and sovereign CISS (free-no-key): <https://data-api.ecb.europa.eu/service/data/CISS/D.IT.Z0Z.4F.EC.SOV_CIN.IDX>. ECB data reuse with attribution; verified.
- Bank of Canada-Bank of England Sovereign Default Database (2026 edition) (free-no-key): <https://www.bankofcanada.ca/2026/10/staff-analytical-paper-2026-48/>. Annual CSV, JSON and XML per the research; page verified; terms to confirm.
- IMF WEO and Fiscal Monitor, WDI reserves, ECB and US yields (already-in-product): <https://www.imf.org/external/datamapper/api/v1/indicators>. Existing loaders.

**Builds on** `server/providers.ts (per-code World Bank source from RISK)`; `server/budgets.ts imfBudget`; `server/markets.ts tenYearFor and ecbTenYear`; `src/pages/profile/BudgetSection.tsx`; `server/cache.ts`; `server/mapRegistry.ts registerLayer`

**Risks**

- IDS covers only low- and middle-income countries and assumes no new borrowing: say so.
- The sovereign stress indicator covers Europe only.
- The default database is annual and backward-looking.
- Readers may read a debt wall as a default forecast: label it as scheduled payments.

**What a reader can do**

- On Kenya's profile I see external debt service due in 2027 against its reserves, with sources and dates.
- REPAY ranks countries by debt service due next year as a share of reserves and shows it on the map.
- For Italy I see the ECB's daily sovereign stress reading next to its spread to Bunds.

**From the review.** The candidate argues that 'the creditor mix is geopolitics' but never shows creditors, and it uses annual WDI reserves. — *Change:* Add three keyless inputs, from the World Bank API or api.imf.org:
- debt by creditor from IDS counterpart areas: China 730, IDA 905, IBRD 901 and others (Kenya owed China US$5.37 bn of bilateral PPG debt in 2024);
- IMF credit outstanding from the Fund Accounts dataflow, monthly to Oct 2026;
- monthly reserves and gold from IMF International Liquidity, to Oct 2026.
Build it together with LENDERS on one IDS loader.

### FOOD — Food security by country: dependence, stocks, prices and hunger phases

A FOOD section on country profiles and a world page: import dependence for wheat, rice and maize (imports divided by domestic consumption, from the USDA PSD file the product already loads, current and previous marketing year); stocks-to-use (PSD, held); the main origins of its wheat and rice imports (one Comtrade call per reporter and product, cached 7 days); the FAO Food Price Index (monthly world index; its CSV link carries a version token, so read it from FAO's index page); FEWS NET's IPC phase and population in phase 3 or worse for the about 30 countries it covers (API filtered by country and date); and WASDE release dates in CAL. Map layer 'wheat import dependence'; a change kind 'food' when a country's IPC phase worsens. Registry: { code: 'FOOD', group: 'World', page: '/food', on: ['country', 'commodity'], need: 'optional', entity: { hash: 'food' } }.

**Why it fits the premise.** Food is security: export bans, the Black Sea corridor, fertilizer under sanctions and bread-price unrest all start in import dependence and stocks the product partly holds already.

**What it answers in the terminal.** Agriculture, crop supply and food security (AGS), the food-price part of the inflation monitor (IFMO) and the commodity release calendar (WASDE).

**Effort** M · **value** 8/10 · **fit** core

**Data**

- FAO Food Price Index (monthly CSV, link read from the index page) (free-no-key): <https://www.fao.org/worldfoodsituation/foodpricesindex/en/>. Verified 2026-11-28: the CSV is at /media/docs/worldfoodsituationlibraries/wfs-library/food_price_indices_data.csv with a changing sfvrsn token; FAO terms (CC BY 4.0 to confirm).
- FEWS NET Data Warehouse API (IPC phases and populations) (free-no-key): <https://fdw.fews.net/api/ipcpopulationsize/?format=json&country_code=SO&reporting_date__gte=2026-06-01>. Verified with country and date filters (350 KB for Somalia); unfiltered calls return about 88 MB; terms to confirm; continuity risk after 2025 funding interruptions.
- USDA PSD and UN Comtrade (already-in-product): <https://apps.fas.usda.gov/psdonline>. Public domain (PSD); Comtrade public preview.
- USDA WASDE schedule (free-no-key): <https://esmis.nal.usda.gov/publication/world-agricultural-supply-and-demand-estimates>. Public domain; dates entered or read per year.

**Builds on** `server/reserves.ts USDA PSD reader (zipLines)`; `server/providers.ts comtradeProduct`; `shared/products.ts (HS 1001, 1005, 1006, 1201)`; `server/econCalendar.ts`; `src/pages/profile/ReservesSection.tsx`; `server/mapRegistry.ts registerLayer`; `server/changes.ts registerChangeKind`

**Risks**

- FAOSTAT's country food-inflation API was down at the check (HTTP 521): leave country food CPI for later.
- FEWS NET covers only about 30 countries and its funding has been interrupted before.
- PSD marketing years differ by crop and country: label them.
- The FAO link token changes monthly.

**What a reader can do**

- On Egypt's profile I see that most of its wheat is imported, mainly from two origins, with stocks-to-use and the world food price index.
- The FOOD map shows wheat import dependence; I add an alert when a country's IPC phase worsens.
- WASDE days appear in CAL with their importance.

**From the review.** IPC phases reach the product only through FEWS NET's roughly 30 countries; the candidate notes FEWS NET's continuity risk but not IPC's own API. — *Change:* Add IPC's own API with an optional free key. It answered 401 'API key required' at the check, and it covers IPC and Cadre Harmonisé countries beyond FEWS NET. With Hormuz nearly closed, rank FOOD higher, around 13th: the Gulf states import most of their food, and Gulf urea exports pass through Hormuz.

### BLOC (watchlist view) — A watchlist of places as a monitor

A PULSE page that shows a watchlist as a monitor with one row per country or organisation: head of government; next national election (date and days to); policy rate and last move; 10-year yield with its stale flag; currency 1D and 1M; main index 1D; latest inflation; sanctions programmes aimed at it; ongoing conflicts; travel advice level; unread alerts; notes count. Every cell carries source and date. A new endpoint GET /api/watchlists/:id/board builds the rows from cached loaders and batches quotes through spark (20 symbols per call) instead of one request per row; the same endpoint feeds a compact 'at a glance' strip on country profiles. PULSE <list name>, sortable, exportable, linked to a BOARD pane. Signed out, it shows a default list (the G20). Registry: { code: 'PULSE', group: 'Research', page: '/pulse', params: [{ name: 'list', about: 'A watchlist to show', query: 'list' }] }. Also adds a 'Geopolitics desk' starter (WAR SANC ELEC TOP) to src/board.ts.

**Why it fits the premise.** The premise is following places, not just securities; today a watchlist of countries shows nothing, although the server holds every column above.

**What it answers in the terminal.** Monitors (Launchpad monitors with up to 30 columns), one-country dashboards (BTMM, COUN) as rows, and alerts in one view.

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Existing loaders (leaders, elections, rates, yields, FX, indices, sanctions, conflicts, alerts, notes) (already-in-product): <https://query1.finance.yahoo.com/v8/finance/spark>. Yahoo quotes stay delayed and personal use; other cells keep their official sources.
- Travel advice (derived): <https://cadataapi.state.gov/api/TravelAdvisories>. From WARN once built.

**Builds on** `src/pages/WatchlistsPage.tsx`; `server/private.ts watchlists`; `server/markets.ts spark, policyRates, tenYearFor, fxBoard`; `server/marketBoards.ts SHARE_INDICES`; `server/econCalendar.ts calendarFor`; `server/sanctions.ts sanctionsFor`; `server/alerts.ts`; `src/board.ts STARTERS`

**Risks**

- Many sources per row slow the first paint: one server endpoint with cached loaders.
- Watchlists need an account: provide the signed-out default list.
- Columns must degrade to 'no free source' for countries without data.

**What a reader can do**

- My 'Sahel' list shows each country's leader, next election, conflicts, sanctions and travel advice in one table.
- I sort my G20 list by currency move today and open the biggest mover.
- On Brazil's profile the strip shows the real, the Ibovespa, the Selic and the next election at a glance.

**From the review.** PULSE duplicates BLOC. BLOC already takes a watchlist ('I run BLOC on my Gulf watchlist'), and the two share most columns: policy rate and last move, 10-year yield, currency, index, inflation, next election, sanctions and travel advice. SIFT's results and RISK's world table are a third and fourth country grid. Separate endpoints (GET /api/watchlists/:id/board versus BLOC's builder) will drift apart. — *Change:* Build one server builder that makes rows for any set of countries: a group from membersOf, a watchlist, a screen result or a sanctions programme. Give it column sets: markets, politics, risk, and 'monitor' (leader, unread alerts, notes). BLOC, PULSE (BLOC on a watchlist, or a view of WL), SIFT, RISK's table and the profile 'at a glance' strip all render it. Say that CMP stays for pairs and for finding connections. This saves one M of effort, and the 'Geopolitics desk' starter still ships.

### LAWS — Cross-border rules tracker

A tracker of rules that reach across borders from the Federal Register API the product already calls: documents from Commerce (BIS), Treasury (OFAC), USTR, State, Defense and the CFIUS agencies of type proposed rule, rule and notice, plus public-inspection documents a day early; each tagged to the countries, companies and commodities it names with getTagger; stage (proposed, comments open until, final, effective on). A RULES page with agency, stage and entity filters and a profile section 'Rules naming X'; comment-closing and effective dates feed CAL through DUE's deadline kind; a change kind 'rule' for new final rules naming a watched entity. EU (Cellar SPARQL) and UK (legislation.gov.uk) come later and are labelled as not covered. Registry: { code: 'RULES', group: 'World', page: '/rules', on: ['country', 'company', 'commodity'], need: 'optional', entity: { page: '/rules', param: 'entity' } }.

**Why it fits the premise.** Entity List additions, OFAC general licences, outbound-investment rules and Section 301 changes move cross-border flows; the adapter already exists for tariffs, so this generalises it.

**What it answers in the terminal.** Rulemaking and regulation trackers (BGOV, BLAW, REGS) and the policy and regulatory calendar.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- Federal Register API (documents) (already-in-product): <https://www.federalregister.gov/api/v1/documents.json>. Public domain; no key.
- Federal Register public inspection (free-no-key): <https://www.federalregister.gov/api/v1/public-inspection-documents/current.json>. Public domain; no key.

**Builds on** `server/tariffs.ts federalRegister and parseFederalRegister`; `server/newsroom.ts getTagger`; `server/changes.ts registerChangeKind`; `server/econCalendar.ts (deadline kind from DUE)`; `shared/functions.ts`

**Risks**

- US-only at first: say so on the page.
- Name tagging catches false positives (the tagger's context words must apply).
- Volume: filter agencies and document types, and grade significance.

**What a reader can do**

- RULES shows the new Entity List rule naming Chinese companies, with its effective date in CAL.
- On Russia's profile I see every rule naming it this year by stage.
- I get a change when a final rule names a company I hold.

**From the review.** The code RULES collides with alert rules: ALRT's own text speaks of 'the rules behind it', and the alert manager calls them rules. — *Change:* Rename it, for example LAWS, which can later take bills from the UK Bills API and Congress.gov. Move DUE's Federal Register comment-closing and effective dates here.

### LEAD — Who held power when: terms of office, tenure and legislature seats

Add a second Wikidata query beside wikidataLeaders for ended head-of-state and head-of-government statements (P35/P6 with start P580 and end P582; the product map counted about 1,098 ended head-of-government statements on country items) and load them as dated links. GOV then lists past holders with dates and tenure; every profile shows 'in office since'; a TERMS page lists current leaders by tenure length and those whose term ends within 12 months (from P582 or the next election). Legislature composition (seats by party after the last legislative election, from the election parser's seats field) appears on GOV. Per-term averages of growth and inflation (WDI) are labelled 'what happened during the term, not what the leader caused'. Term spans become available as shading for a future chart workbench. Registry: { code: 'TERMS', group: 'Economy', page: '/terms', on: ['country'], need: 'optional', entity: { hash: 'government' } }. Supersedes the roadmap row 'Leaders' tenure performance'.

**Why it fits the premise.** Leaders and their terms are the spine of the premise; history is already in Wikidata and only filtered out.

**What it answers in the terminal.** Who governs, with records (COUN profile, PEOP, BIO), and the country analogue of management history by chief executive (MGMT).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Wikidata SPARQL (positions with start and end dates) (already-in-product): <https://query.wikidata.org/sparql>. CC0; community data, labelled.
- Wikipedia election infoboxes (seats) (already-in-product): <https://en.wikipedia.org/w/api.php>. CC BY-SA.
- World Bank WDI (already-in-product): <https://api.worldbank.org/v2/>. CC BY 4.0.

**Builds on** `server/augment.ts wikidataLeaders and reconcile`; `server/graph.ts links with validFrom and validTo`; `src/pages/profile/Sections.tsx GovernmentSection`; `server/electionParse.ts seats`; `server/providers.ts wbCountrySeries`

**Risks**

- Wikidata end dates are incomplete (acting and caretaker holders): show gaps and label as community data.
- Per-term averages invite causal readings: the label must say otherwise.
- Seats from infoboxes may lag coalitions and defections.

**What a reader can do**

- On Japan's profile I see every prime minister since 1990 with dates.
- TERMS lists the leaders whose terms end within a year.
- GOV shows the seats each party won at the last legislative election.

**From the review.** TERMS is ranked 18th although it fixes a silent defect: ended terms are filtered out (server/augment.ts:87), so a leader's departure never becomes a change. The code is ambiguous ('terms of trade' is a WDI series; there are also terms of use), and its hash duplicates GOV's. — *Change:* Move it into the top five and rename it, for example TENURE. Keep the per-country history inside GOV's section and give TENURE its own world page for tenure lengths and term ends. Mark irregular exits from the coup data (UNREST) and from Powell's leader list (leaderlist.xlsx, April 2026).

### CRED — Sovereign ratings as reported, with changes and scheduled rating dates

Roadmap item 9: one row per country with S&P's, Moody's and Fitch's long-term foreign-currency rating and outlook as reported on Wikipedia's 'List of countries by credit rating' (one page, read with the product's compliant User-Agent), the date the product first saw each value and changes since (recorded as 'rating' changes); a 'rating action' news signal from corroborated headlines ('S&P cuts X to BB+') with its source, flagged against the table; the EU sovereign rating calendar dates that each agency publishes every December under Article 8a of the CRA Regulation, entered by hand with source and shown in CAL with 'expected: current rating and outlook'; a map layer by rating bucket and a scale legend. Replaces the 10 curated ratings with sourced, dated rows. Registry: { code: 'CRED', group: 'Economy', page: '/cred', on: ['country'], need: 'optional', entity: { hash: 'ratings' } }.

**Why it fits the premise.** Rating actions are political events with consequences, and in the EU they are scheduled; shown as reported with dates, they join the calendar, alerts and the risk card.

**What it answers in the terminal.** Sovereign credit ratings, outlooks and rating actions (CSDR, RATC, CRPR, RATD).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Wikipedia: List of countries by credit rating (free-no-key): <https://en.wikipedia.org/wiki/List_of_countries_by_credit_rating>. CC BY-SA; as reported, with the page revision date; Wikimedia rate limits need a compliant User-Agent (a generic request got HTTP 429 at the check).
- Trusted news headlines (rating actions) (already-in-product): <https://www.reuters.com/>. Headlines and links only, through the existing newsroom.
- ESMA: CRA Regulation Article 8a sovereign rating calendars (free-no-key): <https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/crar/article-8a-sovereign-ratings>. Agencies' own calendar pages, entered by hand with source; agency sites needing log-ins are excluded.

**Builds on** `server/newsParse.ts extractSignals`; `server/newsroom.ts reconcileSignals`; `server/econCalendar.ts`; `server/changes.ts`; `src/map/layers.ts`; `server/data/curated.ts (curated ratings to retire)`

**Risks**

- Wikipedia tables can be stale or vandalised: show the revision date and 'as reported'.
- Signal extraction false positives: keep the corroboration rule.
- Agency calendars need yearly hand entry.

**What a reader can do**

- CRED lists every country's ratings with the date each was first seen and highlights changes in the last 90 days.
- Before Italy's scheduled Moody's review, CAL shows the date and the current rating and outlook.
- I get an alert when a corroborated headline reports a downgrade of a watched country.

### SCAN — News search grammar, and saved scans that become codes and alerts

Roadmap item 5. An SQLite FTS5 index over stored headlines and summaries (the product already uses FTS5 for notes); a grammar such as 'sanctions Iran since 1 Oct official', '"rare earths" near/5 China' or 'Sahel in headlines from wires', parsed into removable chips (entities from the tagger by default, quoted words, AND/OR/NOT, near/N, tier, topic, since/between, source). A stories-per-day preview over the 14-day store (GDELT volume as optional backfill) before saving. Saved scans get short names that run from the command line (SCAN SAHEL) and become alert rules through a new rule field 'query'. Included fix: TOP gets the corroboration sort its registry text describes (outlets, then recency; server/newsroom.ts:600 sorts by last update) and its filters move into the address. Registry: { code: 'SCAN', group: 'News', page: '/news', query: { view: 'scan' }, params: [{ name: 'query', about: 'A search, or the name of a saved scan', query: 'q' }] }.

**Why it fits the premise.** Following a topic across countries over time (the Sahel and gold, chips and export controls) is how a world reader works; the feeds and tagger exist, only the grammar and saving are missing.

**What it answers in the terminal.** Natural-language news search with a query grammar (N, NSE, the Advanced Editor), topic codes and noise filters (NI, TNI), saved searches as personal codes (saved NI codes, MYN) and news alerts with a volume preview (BLRT, NLRT).

**Effort** L · **value** 7/10 · **fit** adjacent

**Data**

- The product's own headline store (already-in-product): <https://www.sqlite.org/fts5.html>. Headlines and short summaries only, never article text.
- GDELT DOC 2.0 API (optional backfill) (free-no-key): <https://api.gdeltproject.org/api/v2/doc/doc>. Free with citation; one request per 5 seconds (HTTP 429 above that).

**Builds on** `server/newsroom.ts latestStories and newsFor`; `server/db.ts (FTS5, as notes_fts)`; `server/alerts.ts rule config`; `src/pages/NewsPage.tsx`; `src/command.ts`; `shared/functions.ts params`

**Risks**

- Saved names could clash with function codes or ISO3 codes: keep them under SCAN <name>.
- The 14-day store limits previews.
- GDELT rate limits and noise.

**What a reader can do**

- I save 'Sahel gold' as SAHEL; typing SCAN SAHEL opens it, and an alert rule tells me when trusted outlets carry a new story.
- Before saving, the preview shows about four stories a day, so the alert will not swamp me.
- TOP now ranks the story carried by eight outlets above the one carried by two.

### ARMS — Who arms whom: arms-sale notifications as links

Parse the US Defense Security Cooperation Agency's major arms sales notifications published in the Federal Register (2,048 documents match 'arms sales notification') into structured records: recipient government, estimated total value, major defence equipment, transmittal number and date, keeping only parsed fields and the link. Add 'arms_sale' links (United States to recipient, US$ and date) to the knowledge web through a connector, an ARMS page and a country section, a map layer of notified value by recipient over 1 and 5 years, and a change kind 'arms' when a notification names a watched country. SIPRI's arms transfers database (annual, other exporters) is an optional context source because its commercial use needs a licence. Registry: { code: 'ARMS', group: 'World', page: '/arms', on: ['country'], need: 'optional', entity: { hash: 'arms' } }.

**Why it fits the premise.** Arms sales are alliances in numbers; dated, sourced 'arms_sale' links slot straight into the knowledge web, the map and alerts.

**What it answers in the terminal.** Government contracts, spending and arms sales (BGOV) and the defence-industrial side of companies' government business.

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Federal Register API: DSCA arms sales notifications (already-in-product): <https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=%22arms+sales+notification%22>. Public domain; verified 2026-11-28 (2,048 matching documents); parse each notice's text for purchaser and value.
- SIPRI Arms Transfers Database (optional) (free-no-key): <https://www.sipri.org/databases/armstransfers>. Free download; commercial use must be licensed, so opt-in only.

**Builds on** `server/tariffs.ts federalRegister`; `server/web/connectors.ts registerConnector`; `server/graph.ts setLiveRels (new 'arms_sale' type in shared/types.ts)`; `server/mapRegistry.ts registerLayer`; `server/changes.ts registerChangeKind`

**Risks**

- Notifications are proposals to Congress, not deliveries: label them 'notified'.
- Values are ceilings and estimates.
- Notice text layouts vary by year: test the parser on fixtures from several years.

**What a reader can do**

- On Poland's profile I see every US arms sale notified in five years with values and equipment.
- The ARMS map shows notified value by recipient.
- WEB for Taiwan shows the arms-sale links beside trade and diplomacy.

**From the review.** The plan to parse each notice's text is blocked: Federal Register full-text URLs answered 302 to an automated client at the check. Publication also lags the notification to Congress. Transmittal 26-103 (Australia, US$300 million) was delivered to Congress on 8 Oct 2026 but published only on 20 Nov 2026. — *Change:* Take the notice text from GovInfo (govinfo.gov/content/pkg/FR-<date>/html/<document>.htm; keyless, 200 at the check). Use 'Date Report Delivered to Congress' as the event date and show the lag. Pair ARMS with DEFENCE as one arms-and-defence area.

### ODDS — Traders' odds on world events, with their history

Extend the prediction-market readers beyond elections: Polymarket's 'geopolitics' tag (verified open events: China-India military clash, NATO or EU troops fighting in Ukraine, a Ukraine election being called, a country leaving NATO) and Kalshi's world and politics markets; each market tagged to countries with getTagger and labelled 'traders' bets, not forecasts', with volume and the existing thin flag (under $25,000). Store snapshots in SQLite from the first fetch onward (every 15 minutes for 30 days, then daily) to draw odds history for election and world markets, and register a change kind 'odds' when a market moves 10 points or more in 24 hours above a volume floor. An ODDS page and an odds block on country profiles. Registry: { code: 'ODDS', group: 'World', page: '/odds', on: ['country'], need: 'optional' }.

**Why it fits the premise.** What traders price about wars, ceasefires and alliances is a public, dated expectation the product can set beside its own events, and the readers already exist.

**What it answers in the terminal.** Market-implied probabilities as the expected side of world events (the WIRP pattern applied to events) and elections with an expectation and a result (ELEC).

**Effort** M · **value** 7/10 · **fit** adjacent

**Data**

- Polymarket Gamma API (geopolitics tag) (already-in-product): <https://gamma-api.polymarket.com/events?tag_slug=geopolitics&closed=false>. Public; verified 2026-11-28; platform terms as already accepted for elections.
- Kalshi trade API (events and series) (already-in-product): <https://api.elections.kalshi.com/trade-api/v2/events?status=open>. Public market data.

**Builds on** `server/predictionMarkets.ts polymarket(), kalshi(), scoreMarket`; `server/newsroom.ts getTagger`; `server/db.ts`; `server/changes.ts registerChangeKind`; `src/pages/ElectionsPage.tsx MarketsCard and ProbBar`

**Risks**

- Questions are framed by traders and markets are thin: show volume and wording verbatim.
- War markets are sensitive: present them neutrally, never as forecasts.
- Snapshot storage grows: thin to daily after 30 days.

**What a reader can do**

- On India's profile I see the odds of a China-India clash and how they moved this month.
- I get a change when the odds on a Ukraine election being called jump 15 points.
- An election profile now shows the favourite's odds over the last 60 days.

### OUT (extended) — Official projections side by side, with every edition kept

For each country: growth, inflation, unemployment and fiscal-balance projections from the IMF WEO (held), the OECD Economic Outlook 119 and the earlier editions 114 to 118 (separate OECD dataflows, so vintages come free) and the European Commission's AMECO forecast for EU members, side by side with each edition's date, the range across forecasters, and how each revised its call between editions. Snapshot each IMF edition into the kv store when imfEdition() changes; register a change kind 'forecast' when a new edition moves a watched country's growth by 0.5 points or more. Included fix: STAT and the indicator explorer split IMF projections from outcomes (dashed line, 'latest outcome' label) instead of showing the furthest projection as 'latest'. Registry: { code: 'PROJ', group: 'Economy', page: '/proj', on: ['country'], need: 'optional', entity: { hash: 'outlook' } }. Implements the roadmap row 'Official forecasters side by side' and the forecast part of item 2.

**Why it fits the premise.** What official forecasters expect for economies at war, under sanctions or before elections, and how they revise it, is intelligence in its own right, and the sources are free.

**What it answers in the terminal.** Official forecasts with forecaster vintages (the official half of ECFC) and point-in-time vintages of forecasts.

**Effort** M · **value** 7/10 · **fit** core

**Data**

- OECD Economic Outlook 119 (DSD_EO@DF_EO) and editions 114-118 (free-no-key): <https://sdmx.oecd.org/public/rest/data/OECD.ECO.MAD,DSD_EO@DF_EO,/USA+DEU.GDPV_ANNPCT.A?startPeriod=2025&format=csvfilewithlabels>. Verified 2026-11-28 (EO 119 returns 2026 and 2027 projections; dataflows DSD_EO_114 to DSD_EO_118 listed); OECD terms with attribution; about 20-60 downloads an hour, so cache per edition.
- IMF WEO via DataMapper (already-in-product): <https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH>. IMF terms; editions twice a year.
- European Commission AMECO (forecasts and archive) (free-no-key): <https://economy-finance.ec.europa.eu/economic-research-and-databases/economic-databases/ameco-database_en>. Free download; the exact file or API endpoint to verify; Commission reuse with attribution.

**Builds on** `server/markets.ts imfIndicator and imfEdition`; `src/pages/profile/LiveSections.tsx OutlookSection`; `src/components/WebBits.tsx IndicatorExplorer`; `server/changes.ts kvGet, kvSet and registerChangeKind`; `server/net.ts (OECD host limits)`

**Risks**

- OECD rate limits: fetch only when an edition changes.
- Definitions differ (calendar versus fiscal years): show them per row.
- AMECO's endpoint is unverified.

**What a reader can do**

- On Germany's profile I see the IMF's and the OECD's growth forecasts for 2027 with their edition dates and how each changed.
- I get a change when a new OECD edition cuts a watched country's growth forecast by 0.5 points.
- STAT no longer shows a 2031 projection as Brazil's 'latest' debt figure.

**From the review.** PROJ duplicates OUT: the registry already has OUT on the same 'outlook' section, so a new code confuses and fails the round-trip check. The candidate plans to snapshot IMF editions, but api.imf.org serves them as separate dataflows (WEO_2025_OCT_VINTAGE and WEO_2026_APR_VINTAGE besides the current WEO). DataMapper, which OUT, BUDG and the catalog use (server/markets.ts:448, server/budgets.ts:37, server/web/catalog.ts:36), returned 403 to this sandbox, while api.imf.org answered without a key. — *Change:* Extend OUT instead of adding a code. Read IMF editions from the vintage dataflows, OECD Economic Outlooks 114 to 119, and AMECO once its endpoint is verified. EO 120 is due in early December 2026 and is the first new edition to capture. Make api.imf.org a fallback for DataMapper, or its replacement, and record in check:data which route served each figure.

### TIES — Diplomatic ties and UN voting alignment

Two connectors. (1) Diplomatic relations from Wikidata P530 (6,574 statements between countries with ISO codes, counted at the check) as 'diplomatic_relations' links, with the absences that matter shown as 'no relations recorded' (Taiwan, Kosovo, Israel, Palestine), labelled community data. (2) UN General Assembly voting alignment from the Voeten UNGA voting dataset (Harvard Dataverse, CC0, version 39, July 2026): agreement scores and ideal-point distance for every country pair by session, as weighted 'votes_with' links, a map layer 'votes like <country>' and a row in CMP. A TIES page per country: closest and furthest UN voting partners and the change over 10 years, plus whom it has no recorded relations with. Registry: { code: 'TIES', group: 'World', page: '/ties', on: ['country'], need: 'optional', entity: { page: '/ties', param: 'a', as: 'iso3' } }.

**Why it fits the premise.** Who recognises and votes with whom is the structure of the world; it adds a layer of links the knowledge web lacks, from two free sources.

**What it answers in the terminal.** Goes beyond the terminal: no diplomacy view was found; nearest are the Country Guide (COUN) and relationship maps (RMAP).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Wikidata P530 (diplomatic relation) (already-in-product): <https://query.wikidata.org/sparql>. CC0; community data; 6,574 country-to-country statements at the check.
- Voeten, United Nations General Assembly Voting Data (Harvard Dataverse doi:10.7910/DVN/LEJUQZ) (free-no-key): <https://dataverse.harvard.edu/dataset.xhtml?persistentId=doi:10.7910/DVN/LEJUQZ>. CC0 1.0; version 39 released 2026-07-30; files AgreementScores.csv and IdealPointDyads1946-2025.tab.

**Builds on** `server/web/connectors.ts registerConnector`; `server/web/wikidata.ts SPARQL pattern`; `server/graph.ts setLiveRels`; `server/web/connections.ts webLayer`; `src/pages/ComparePage.tsx`; `server/mapRegistry.ts registerLayer`

**Risks**

- The dyad files are large: fetch only recent sessions.
- General Assembly votes are not Security Council vetoes: say so.
- Ideal points are a model: label them.
- Wikidata relations are incomplete.

**What a reader can do**

- TIES for India shows its ten closest UN voting partners in the last session and how its alignment with the US changed in 10 years.
- The map colours countries by how often they vote like China.
- Taiwan's profile lists which countries have relations with it.

**From the review.** UN voting comes only from Voeten's file (version 39, CC0, through 2025), so the current General Assembly session and the Security Council are both missing. — *Change:* Add the UN Digital Library's voting data (keyless MARCXML/JSON): General Assembly recorded votes and Security Council votes, with each member's yes, no or abstain and its ISO3 code (S/RES/2838 (2026): 13-0-2, China abstaining). Keep Voeten for ideal points and history. Confirm whether vetoed drafts are in the collection before showing a list of vetoes.

### STAKE — Who owns strategic companies: states, sovereign funds and parents

Ownership links with shares and dates: GLEIF Level 2 direct and ultimate parents for companies with an LEI (CC0, no key); Wikidata 'owned by' (P127) with stated shares (qualifier P1107); and governments and sovereign funds as owners (Norway's NBIM holdings file for the fund's stakes, matched only to companies already in the graph; Wikidata for state holding companies). A 'state-owned' or 'state stake' flag on company profiles naming the owning government; on country profiles 'companies this state owns or holds stakes in'; parents and children feed CURBS propagation and PORT exposure. Each link shows its basis (consolidation, stated share, disclosed holding). Registry: { code: 'STAKE', group: 'World', page: '/stake', on: ['country', 'company'], need: 'optional', entity: { hash: 'ownership' } }.

**Why it fits the premise.** State capitalism and influence: which governments own which national champions abroad and at home, and who sits behind a counterparty, are links the knowledge web is built to hold.

**What it answers in the terminal.** Ownership, holders and insiders (HDS, OWN) for states and sovereign funds, and the corporate family tree (CAST, RELS).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- GLEIF API (Level 2 relationships) (free-no-key): <https://api.gleif.org/api/v1/lei-records>. CC0; no registration.
- Wikidata owned-by (P127) with share qualifiers (already-in-product): <https://query.wikidata.org/sparql>. CC0.
- Norges Bank Investment Management holdings (free-no-key): <https://www.nbim.no/en/investments/all-investments/>. Free download per year; terms to confirm.

**Builds on** `server/web/wikidata.ts companies connector`; `server/graph.ts setLiveRels (owned_by with share)`; `server/web/connectors.ts registerConnector`; `src/pages/ProfilePage.tsx company sections`; `server/index.ts exposure layer`

**Risks**

- GLEIF parents mean accounting consolidation, not control: label the basis.
- Wikidata shares are sparse; name matching for NBIM holdings is noisy, so match only known companies.
- Ownership changes are slow to appear in open data.

**What a reader can do**

- On Saudi Aramco's profile I see the state's stake and the fund that holds it, with sources.
- STAKE for Norway lists the fund's largest stakes in companies in the graph.
- A subsidiary's profile shows its ultimate parent from GLEIF.

### CURBS — Export controls and military-company lists on companies, through ownership

Flags on company profiles and a CURBS page from official US lists: the Consolidated Screening List (Entity List, Military End-User list, Unverified List, Denied Persons List, nonproliferation and arms-export debarments, OFAC non-SDN lists including Chinese military-industrial companies), plus the Pentagon's 1260H list and the UFLPA entity list from their Federal Register notices; names matched to companies in the graph by name, alias and country (and LEI where present), with the match rule shown. Propagation up and down ownership trees uses GLEIF parents and Wikidata links (from STAKE), labelled 'consolidation basis, not the BIS or OFAC 50% test'. A change kind 'curbs' fires when a watched or held company, or a subsidiary, is added or removed; a country view lists listed companies by country of address. Registry: { code: 'CURBS', group: 'World', page: '/curbs', on: ['company', 'country'], need: 'optional', entity: { hash: 'curbs' } }. With STAKE, supersedes the roadmap row 'Sanctions screening with ownership propagation (the 50% rule)'.

**Why it fits the premise.** National-security policy becomes company exposure through these lists; a change is a dated market and political event, tied to SANC, TRADE and positions.

**What it answers in the terminal.** Export-control, military-company and forced-labour flags on companies (Bloomberg's regulatory data and July 2026 note) and ownership chains (RELS, CAST).

**Effort** L · **value** 8/10 · **fit** core

**Data**

- US Consolidated Screening List (bulk JSON) (free-no-key): <https://data.trade.gov/downloadable_consolidated_screening_list/v1/consolidated.json>. US Government work; verified 2026-11-28 (113 MB): fetch weekly and stream-parse; the CSL search API needs a key and is not needed.
- Federal Register API (1260H designations, UFLPA list notices) (already-in-product): <https://www.federalregister.gov/api/v1/documents.json>. Public domain; the DHS UFLPA page refused automated access, so use the notices.
- GLEIF API (parents) (free-no-key): <https://api.gleif.org/api/v1/lei-records>. CC0.

**Builds on** `server/sanctions.ts nameKeys and the name-match notice`; `server/graph.ts setLiveRels (subsidiary_of)`; `server/web/wikidata.ts companies`; `server/tariffs.ts federalRegister`; `server/changes.ts registerChangeKind`; `src/pages/PortfolioPage.tsx and the exposure layer`

**Risks**

- A 113 MB file: cache weekly and parse as a stream.
- Chinese subsidiaries' names are ambiguous: show the rule and never claim identity.
- GLEIF consolidation is not the legal ownership test: label it.
- 1260H annex names may need extraction from notice text.

**What a reader can do**

- A company I hold shows an Entity List flag with the Federal Register notice and date.
- CURBS lists companies in the graph that are owned by listed parties, with the basis of each link.
- I get a change when a watched company's subsidiary is added to the Entity List.

**From the review.** CURBS is ranked 26th, behind STAKE, although its name-matched flags (Entity List, Military End-User list, 1260H, UFLPA and the rest of the CSL) need no ownership data; only the propagation through ownership does. Also, the bulk CSL JSON answers 404 to a HEAD request but 200 to GET. — *Change:* Split it. Ship the flags, with the match rule shown, around 17th, and the propagation after STAKE. Check freshness with a ranged GET or an ETag, not HEAD.

### PRESS — A country's own press, in its own language

Close the regional gaps in the publisher registry: add rated public broadcasters, major papers and official feeds for Africa (Nigeria, Kenya, South Africa, Ethiopia, Egypt…), Latin America (Brazil, Mexico, Argentina, Colombia, Chile), the Gulf and South and Southeast Asia, each with tier and country, each feed checked by check:news. Record each outlet's country so a country profile shows 'its own press' apart from world outlets. Local-language feeds' headlines are translated on arrival through an optional, separately run translation service the user points the product to (a LibreTranslate-compatible API over Argos Translate models, MIT and CC0; LibreTranslate itself is AGPL-3.0, so it stays a separate process), shown beside the original and labelled machine translation; English queries match the translations. Only headline, summary and translation are stored. Registry: { code: 'PRESS', group: 'News', page: '/news', query: { view: 'press' }, on: ['country'], need: 'optional', entity: { page: '/news', param: 'country', query: { view: 'press' } } }.

**Why it fits the premise.** Local press breaks provincial elections, protests, budgets and ministry statements first, and none of the 93 rated outlets is based in Africa or Latin America today.

**What it answers in the terminal.** Translation and news in many languages (Translate, IN <language>), news by source (NH, NRC) and news following a country (CN, COUN).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- Publishers' own RSS feeds (regional broadcasters, papers, ministries) (free-no-key): <https://www.premiumtimesng.com/feed>. Headlines and links only under each publisher's terms; each feed to verify; state media keep their state-media tier.
- Argos Translate (offline models) (free-no-key): <https://github.com/argosopentech/argos-translate>. MIT code, CC0 models; optional and self-hosted, so headlines never leave the machine.
- Google News RSS local editions (already-in-product): <https://news.google.com/rss/search?q=Niger&hl=fr&gl=FR&ceid=FR:fr>. Personal feed-reader use, as today.

**Builds on** `shared/newsSources.ts`; `server/newsroom.ts FEEDS, ingest and buildTagger`; `server/newsParse.ts`; `src/pages/NewsPage.tsx`; `src/pages/SettingsPage.tsx (translation endpoint)`; scripts/check-news.mts

**Risks**

- Feeds break often: rely on the existing feed health checks.
- Translation quality and CPU cost: optional and labelled.
- Tiering regional outlets fairly needs a stated rule.

**What a reader can do**

- On Nigeria's profile I read what Nigerian outlets lead with today, apart from world coverage.
- A French-language headline from a Sahel outlet appears with its English translation, labelled.
- My search for 'protests' finds stories first published in Spanish.

### CLASH — Conflict events on the map, from UCDP with the user's free token

With the user's free UCDP access token (an optional key like FRED_API_KEY; the API answers 401 'API token required' without it), load UCDP candidate events for the last 12 months: date, location (coordinates and first-level division), type of violence, actors (side A and B) and best fatality estimate. Register a point overlay 'conflict-events' (sized by deaths, coloured by type of violence, clustered at low zoom), aggregate by country and month into a trend on WAR and country profiles, and match actors to the sides Wars & factions reads where names agree. A change fires when a country's monthly deaths double against its six-month average. Without a token, the overlay explains what is needed. ACLED with a user key could follow with aggregates only, per its terms. Registry: { code: 'CLASH', group: 'World', page: '/', query: { points: 'conflict-events' }, on: ['country'], need: 'optional' }.

**Why it fits the premise.** Conflicts are central to the premise and WAR is country-level with two years of deaths; dated, located events turn it into where and when, on the map.

**What it answers in the terminal.** Conflict and security event monitoring (the asset map's layers with partner threat data, TOP, N and NI conflict news).

**Effort** M · **value** 7/10 · **fit** core

**Data**

- UCDP API (Georeferenced Event Dataset and candidate events) (free-key): <https://ucdpapi.pcr.uu.se/api/gedevents/25.1>. CC BY 4.0; free access token sent in the x-ucdp-access-token header (401 without it, verified); the candidate-events version id changes monthly, read it from https://ucdp.uu.se/apidocs/.

**Builds on** `server/mapRegistry.ts registerOverlay`; `src/map/overlays.ts`; `server/augment.ts conflicts`; `server/worldEvents.ts`; `src/pages/ConflictsPage.tsx`; `server/config.ts (optional keys)`; `server/changes.ts`

**Risks**

- Setup friction from the token.
- Candidate events are preliminary and revised.
- Location precision varies; thousands of events a year need clustering.

**What a reader can do**

- The map shows last month's events in Sudan by type, with deaths.
- Myanmar's profile shows monthly conflict deaths for a year.
- I get a change when deaths in a watched country double.

### SIFT — Screen countries by conditions, shown as chips and on the map

Roadmap item 6 over data the product holds: conditions on indicator values (WDI, IMF, BIS monthly CPI and policy rates, WGI), events (an election within N months, an ongoing conflict, a sanctions programme by imposer, travel advice level, an active hazard alert), memberships (member of X) and ratings (after CRED), with a live match count on each condition. Results as a table with each condition's value and period, on the map, and saved as groups usable by BLOC, CAL filters and alert rules. A text form ('inflation > 10 and policy-rate < inflation and election < 12m') is parsed into chips. Registry: { code: 'SIFT', group: 'World', page: '/sift', params: [{ name: 'conditions', about: 'Conditions such as inflation > 10', query: 'q' }] }.

**Why it fits the premise.** Questions like 'which countries have double-digit inflation, a policy rate below it and an election within a year' join economics and politics in one query, which no single screen answers today.

**What it answers in the terminal.** The company screener (EQS) and the query language over universes (BQL), applied to countries.

**Effort** L · **value** 7/10 · **fit** adjacent

**Data**

- Indicators, elections, sanctions, conflicts, memberships (already-in-product): <https://api.worldbank.org/v2/>. Existing loaders; one cached call per indicator for all countries (wbIndicatorAll).
- WGI, BIS CPI, travel advice and ratings (derived): <https://stats.bis.org/api/v1/data/WS_LONG_CPI/M..771/all>. From RISK, CBANK, WARN and CRED.

**Builds on** `server/providers.ts wbIndicatorAll`; `server/markets.ts policyRates`; `server/graph.ts membersOf`; `server/sanctions.ts`; `server/elections.ts`; `server/private.ts saved views`; `server/mapRegistry.ts registerLayer`

**Risks**

- Periods differ across countries: show the period beside every value.
- Conditions on stale data: show the age.
- Performance with many conditions: cache per indicator.

**What a reader can do**

- SIFT finds countries with inflation above 10%, a policy rate below inflation and an election within 12 months, and shows them on the map.
- I save the result as a group and open it in BLOC.
- I add an alert rule for any country that newly meets the conditions.

### LOCAL — Who governs provinces and states

Generalise the US-governor query: Wikidata lists 4,207 first-level divisions in 222 countries through each country's P150, 1,029 of them with a sitting head of government (P6, counted at the check). Load them as baseline 'state' entities under each country (name, Wikidata id, head, party, start date), list them under 'Places within' and on GOV ('Governors and premiers'), record leader changes as 'leader' changes, and tag them in news only with country context words (to avoid name clashes). No boundaries yet (Natural Earth admin-1 later). Registry: { code: 'LOCAL', group: 'Economy', page: '/local', on: ['country'], need: 'optional', entity: { hash: 'places' } }.

**Why it fits the premise.** In federations power sits in the states (India's chief ministers, Nigeria's governors, Germany's minister-presidents, Brazil's governors); the loader pattern exists for US governors.

**What it answers in the terminal.** Who governs, below national level: officials and legislators (PEOP, BIO, COUN profile).

**Effort** M · **value** 6/10 · **fit** core

**Data**

- Wikidata SPARQL (P150 first-level divisions, P6 heads) (already-in-product): <https://query.wikidata.org/sparql>. CC0; community data; P150 sometimes mixes levels.

**Builds on** `server/augment.ts governors query`; `server/localPolitics.ts patterns`; `server/graph.ts state entities and geoAnchor`; `src/pages/profile/Sections.tsx GovernmentSection`; `server/newsroom.ts buildTagger`

**Risks**

- P150 mixes administrative levels in some countries.
- About 4,000 new entities affect search and tagging: keep them out of tagging without context.
- Heads' party data are sparse.

**What a reader can do**

- On India's profile I see every state's chief minister and party.
- I get a change when a German state gets a new minister-president.
- Searching a province opens its profile with its head of government.

### HAZ (outbreaks) — Disease outbreaks and health emergencies by country

*Added by the review.*

A new module (server/outbreaks.ts) reads the WHO Disease Outbreak News API every few hours. The API is OData JSON and needs no key. For each notice it keeps the title, publication date, DON id and link. The title names the countries ('Ebola disease caused by Bundibugyo virus – Democratic Republic of the Congo, Kenya and Nigeria'), so the existing tagger maps them to country entities. Only title, date, countries and link are stored, never the Summary, Assessment or Advice text. It adds:
- a map layer 'Outbreak notices (90 days)' that shades the countries named, by pathogen family;
- an OUTBREAK page listing notices newest first, with countries and days since;
- a line on country profiles;
- a change kind 'outbreak' with importance 7, or 9 while WHO has a public health emergency of international concern in force.
The emergency list is short and entered by hand with the Emergency Committee statement. Each notice links to the WARN levels of the countries named and to RULES items naming the pathogen, such as import bans. ECDC's weekly threats report and Africa CDC's weekly brief can follow later, as links only. Registry: { code: 'OUTBREAK', group: 'World', page: '/outbreaks', on: ['country'], need: 'optional', entity: { hash: 'outbreaks' } }. It can ship in the same release as HAZ.

**Why it fits the premise.** Outbreaks close borders, trigger trade bans (poultry for H5N1), change travel advice and test governments. WHO publishes them as a structured official feed, and the product shows none today.

**What it answers in the terminal.** Pandemic and outbreak dashboards: the terminal ran a COVID-19 tracker in 2020, though no current function was confirmed, and health appears among its news topics. Health is absent from the gap matrix.

**Effort** S · **value** 7/10 · **fit** core

**Data**

- WHO Disease Outbreak News API (free-no-key): <https://www.who.int/api/news/diseaseoutbreaknews>. Verified 2026-11-28. Latest notices: 24 Nov 2026 Influenza A(H5N1), United States; 23 Nov circulating vaccine-derived poliovirus, Syria; 20 Nov Ebola caused by Bundibugyo virus, DR Congo, Kenya and Nigeria. Content is WHO copyright: store titles, dates and links only; reuse terms to confirm.
- ECDC weekly Communicable Disease Threats Report (free-no-key): <https://www.ecdc.europa.eu/en/threats-and-outbreaks/reports-and-data/weekly-threats>. Optional later, links only. The address is from memory; page and format not checked.
- Existing tagger and travel advice (derived): <https://cadataapi.state.gov/api/TravelAdvisories>. Country tagging from the newsroom tagger; cross-links to WARN once built.

**Builds on** `server/newsroom.ts getTagger`; `server/changes.ts registerChangeKind and emitNew`; `server/mapRegistry.ts registerLayer`; `src/map/layers.ts`; `server/cache.ts cached and server/net.ts host table (www.who.int)`; `src/pages/ProfilePage.tsx`; `shared/functions.ts FUNCTIONS`

**Risks**

- Titles name places inconsistently, for example several countries at once or 'Region of the Americas'. Test the tagger on fixtures.
- WHO publishes after verification, often days or weeks after the first reports. Show the publication date and never call it live.
- The list of declared emergencies needs hand entry and a yearly check.
- Never store notice text; WHO's reuse terms still need confirming.
- www.who.int may refuse some networks. Check from the product and keep the last good copy.

**What a reader can do**

- On Kenya's profile I see WHO's notice of 20 November 2026 on Ebola caused by Bundibugyo virus, with the date and a link.
- I get an alert when WHO publishes an outbreak notice naming a country on my watchlist.
- The map shades every country named in an outbreak notice in the last 90 days.

### MIGR — Refugees, internal displacement and migration flows

*Added by the review.*

A new module (server/displacement.ts) loads four sources:
- UNHCR's Refugee Data Finder API: refugees, asylum-seekers, IDPs of concern and stateless people by country of origin and of asylum, annual from 1951 to 2024, with mid-year updates. Rows carry ISO3 codes in coo_iso and coa_iso beside UNHCR's own codes.
- IDMC internal displacement: annual stocks and new displacements, split into conflict and disaster.
- IDMC's Internal Displacement Updates: event-level files per country on HDX, updated daily.
- WDI net migration and personal remittances, already in the catalog.
The map gets four layers: refugees hosted per 1,000 inhabitants, refugees by origin, IDPs, and remittances as a share of GDP. The knowledge web gets 'hosts refugees from' links (asylum to origin, with people, year and source), so WEB shows Sudan's refugees in Chad and Egypt. Country profiles get a Displacement section with the top five origins and hosts, IDPs, and recent IDMC events. A change kind 'displacement' fires for an IDMC event above a stated threshold (for example 50,000 people) and when UNHCR publishes new figures. Registry: { code: 'MIGR', group: 'World', page: '/migration', on: ['country'], need: 'optional', entity: { hash: 'displacement' } }. Later, monthly border data for the two most political frontiers: US CBP encounters (public domain) and Frontex detections.

**Why it fits the premise.** Displacement is the human result of wars and disasters and a driver of politics in Europe, the US, Türkiye, Pakistan and Colombia. Refugee-hosting links (Sudan to Chad, Ukraine to Poland, Venezuela to Colombia) belong in the knowledge web beside trade and sanctions.

**What it answers in the terminal.** No terminal function was confirmed. The research mentions UNHCR and HDX only as conflict context, and the gap matrix has no row for this.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- UNHCR Refugee Data Finder API (free-no-key): <https://api.unhcr.org/population/v1/population/?year=2024&coo_all=true>. Verified 2026-11-28: Afghanistan 2024 had 5.77 m refugees and 3.20 m IDPs. Rows use UNHCR codes such as SUD, with ISO3 in coo_iso. Licence CC BY 4.0 per UNHCR, to confirm.
- IDMC internal displacement on HDX (free-no-key): <https://data.humdata.org/dataset/idmc-internal-displacements-new-displacements-idps>. CC BY-IGO. The annual dataset was updated 24 May 2026. About 120 per-country event files (for example ukr-idmc-idu-events) were updated 27 Nov 2026. Read the HDX package list daily.
- World Bank WDI net migration and remittances (already-in-product): <https://api.worldbank.org/v2/country/all/indicator/BX.TRF.PWKR.DT.GD.ZS?format=json>. CC BY 4.0; already in the STAT catalog.
- US CBP nationwide encounters (free-no-key): <https://www.cbp.gov/newsroom/stats/nationwide-encounters>. Public domain monthly data. Optional later; address from memory, endpoint not verified.

**Builds on** `server/web/connectors.ts registerConnector`; `server/graph.ts setLiveRels (new 'hosts_refugees_from' link type in shared/types.ts)`; `server/mapRegistry.ts registerLayer`; `server/changes.ts registerChangeKind`; `server/providers.ts wbIndicatorAll`; `server/cache.ts`; `src/pages/ProfilePage.tsx`

**Risks**

- UNHCR annual figures lag a year, and mid-year figures six months: show the period.
- UNHCR's own codes differ from ISO: use coo_iso and coa_iso.
- IDMC figures are estimates, made by different methods for conflict and disaster: show the definition beside each number.
- The numbers are politically contested: always show the source, never a merged figure.
- The event files are per country (about 120 HDX datasets): cache them and fetch only those that changed.

**What a reader can do**

- On Chad's profile I see how many Sudanese refugees it hosts, from UNHCR, with the year.
- WEB for Sudan shows the countries hosting its refugees, sized by people.
- I get an alert when IDMC records a displacement event of more than 50,000 people in a country I follow.

### TRTY — Treaties: who has joined, who has left, and when withdrawals take effect

*Added by the review.*

A curated list of about 25 multilateral treaties that define the world order. Among them: the Rome Statute, the NPT, CTBT, TPNW, the Chemical and Biological Weapons Conventions, the Ottawa landmines convention, the Cluster Munitions Convention, the Arms Trade Treaty, the UNFCCC and Paris Agreement, UNCLOS, the 1951 Refugee Convention, the Genocide Convention, the ICCPR, the Vienna Convention on Diplomatic Relations and the WHO Constitution.
Each treaty's depositary status page is read weekly: the UN Treaty Collection for most, UNODA's database for the NPT and BWC. Each page is parsed into participant, signature date, ratification, accession or succession, and any withdrawal notice with its effective date and depositary-notification number. A withdrawal later marked 'Withdrawn' (South Africa 2016, Gambia 2016, Hungary 2025 on the Rome Statute) is handled as a reversal.
The results are stored as dated 'party to treaty' links. They feed:
- a TREATY page per treaty;
- a profile section per country: joined, signed only, left;
- a map layer 'party to <treaty>';
- a change kind 'treaty', importance 8 for a withdrawal or for an accession by a G20 country.
Withdrawal effective dates also become DUE deadlines. Registry: { code: 'TREATY', group: 'World', page: '/treaties', on: ['country', 'igo'], need: 'optional', entity: { hash: 'treaties' } }.

**Why it fits the premise.** Treaty exits are among the clearest signals of realignment. In 2026 the Sahel juntas, Venezuela, Chad and Nauru notified withdrawal from the ICC, and in 2025 the Baltic states, Finland and Poland left the landmines convention. Nothing in the product records any of it.

**What it answers in the terminal.** No terminal function was confirmed; the nearest are COUN and BGOV's coverage of US treaties. In the product, MEM covers IGO memberships with join dates only.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- UN Treaty Collection status pages (example: Rome Statute) (scrape): <https://treaties.un.org/Pages/ViewDetails.aspx?src=TREATY&mtdsg_no=XVIII-10&chapter=18&clang=_en>. Verified 2026-11-28: the page answers 200 and is HTML only, with no API. It lists participants with dates and withdrawal notices: Niger notified 18 Jun 2026, effective 18 Jun 2027; Burkina Faso and Mali 24 Jun 2026; Venezuela 24 Jul 2026; Chad 27 Jul 2026; Nauru 23 Sep 2026. These are official public records, not licensed data, but the UN site terms allow personal, non-commercial use: parse gently once a week and store dates and links only.
- UNODA Treaties Database (NPT, BWC) (scrape): <https://treaties.unoda.org/>. HTML depositary records; address and format not checked.
- Wikidata treaty items (already-in-product): <https://query.wikidata.org/sparql>. CC0, but not enough on its own: the Paris Agreement item carries only 15 'signatory' statements (counted 2026-11-28). Use it for item ids and labels only.

**Builds on** `server/web/connectors.ts registerConnector`; `server/graph.ts setLiveRels (new 'party_to_treaty' link type with validFrom and validTo)`; `server/econCalendar.ts (the deadline kind from DUE)`; `server/changes.ts registerChangeKind`; `server/mapRegistry.ts registerLayer`; `src/pages/profile/Sections.tsx`; scripts/check-parsers.mts fixtures

**Risks**

- Page layouts differ by depositary and can change: keep a fixture per treaty and a parser that reports what it could not read.
- Footnotes, reservations, territorial application and succession make status nuanced: show the depositary's own words.
- The UN site terms limit reuse to personal, non-commercial use: store dates and links, not text.
- Withdrawals can be revoked: handle reversals and keep the history.

**What a reader can do**

- On Mali's profile I see that it notified withdrawal from the Rome Statute on 24 June 2026, effective 24 June 2027.
- The map shows the parties to the Ottawa landmines convention, with the 2025 withdrawals marked.
- I get an alert when a G20 country signs, ratifies or leaves a treaty on the list.

### COUP — Unrest and coups: protest intensity by month, and every coup attempt

*Added by the review.*

Three inputs:
1. The IMF Reported Social Unrest Index for 133 countries, monthly, from the IMF SDMX API (keyless at the check; latest month Aug 2026). Its 'events' series flags months of major unrest. It feeds a map layer 'Reported unrest (IMF)' and a 24-month sparkline on country profiles.
2. The Powell & Thyne coup dataset: every attempt since 1950 with day, month and outcome. Version 2026-08-29 includes the Niger attempt of 29 Aug 2026. The file name changes with each update, so the newest link is read from the dataset page. It feeds a 'coups and attempts' line on profiles, a map layer 'coup attempts since 2020', and a change kind 'coup' when a new row appears.
3. Corroborated headlines that the existing signal extractor already flags as leadership changes. They become 'unrest' items in TODAY between the monthly IMF releases.
RISK lists the first two as dated inputs, and TENURE (TERMS) uses the coup rows to mark irregular exits. Registry: { code: 'UNREST', group: 'World', page: '/unrest', on: ['country'], need: 'optional', entity: { hash: 'unrest' } }.

**Why it fits the premise.** Coups and mass unrest topple governments and rewrite sanctions and aid: Niger and Gabon in 2023, Madagascar and Guinea-Bissau in 2025, failed attempts in Benin (2025) and Niger (2026). An official IMF index and a maintained academic dataset give dated, sourced signals without licensed scores.

**What it answers in the terminal.** The unrest and civil-disorder threat types in licensed threat scores (Seerist) and the terminal's political-risk news topics. The matrix's security rows cover armed conflict only.

**Effort** M · **value** 8/10 · **fit** core

**Data**

- IMF Reported Social Unrest Index (SDMX dataflow IMF.WHD:RSUI) (free-no-key): <https://api.imf.org/external/sdmx/2.1/data/IMF.WHD,RSUI,1.0.0/all?startPeriod=2026-01>. Verified 2026-11-28: 133 countries, monthly to 2026-M08, no key. IMF data terms require attribution, and the IMF asks to be contacted about commercial reuse. The index is built from media reports (Barrett et al., 2022), so label it as press-based.
- Powell & Thyne, Global Instances of Coups (free-no-key): <https://jonathanmpowell.com/coups>. Verified: pt_20260829.csv has 497 events, version V2026.08.29. Academic dataset with no licence stated; cite Powell & Thyne (2011). Correlates of War country codes need mapping to ISO. The author warns of larger revisions soon.
- Trusted headlines and leadership signals (already-in-product): <https://www.reuters.com/>. Headlines and links only, through the existing newsroom.

**Builds on** `server/net.ts (api.imf.org host)`; `server/cache.ts`; `server/mapRegistry.ts registerLayer`; `server/newsParse.ts extractSignals`; `server/changes.ts registerChangeKind`; `src/pages/profile/Sections.tsx`; `server/web/weights.ts (a Correlates of War to ISO table)`

**Risks**

- The index counts press coverage, so it rises with media attention and English-language reporting: say so beside it.
- It lags by about three months.
- The IMF notes that some sources mislabel China and Hong Kong.
- Coup coding gets revised, and the CSV link changes with each version: fail softly and show the version used.
- An attempt is not a takeover: keep successful and failed attempts apart.

**What a reader can do**

- On Niger's profile I see the attempt of 29 August 2026 in its list of coups and attempts since 1950.
- The map shows where the IMF's reported-unrest index spiked in the latest month.
- I get an alert when a coup or attempt is added for any country.

### REPAY (lenders) — Who lends to whom: IMF credit, bilateral creditors such as China, World Bank projects

*Added by the review.*

Three parts:
1. Creditor links from World Bank International Debt Statistics (source 6), by counterpart area. For each low- and middle-income country, the public and publicly guaranteed debt it owes each creditor: China (730), IDA (905), IBRD (901), the IMF, Paris Club members and bondholders. These become dated 'owes' links in WEB with US$ and year, plus a map layer 'debt owed to China, % of GNI'.
2. IMF credit outstanding by member, monthly, from the IMF Fund Accounts dataflow, split into GRA and PRGT. A change kind 'imf' fires when credit outstanding rises (a disbursement). Corroborated 'IMF Executive Board approves' or 'completes review' headlines come from the IMF news feed the newsroom already reads.
3. World Bank projects per country from the Projects API: approvals, commitments and status.
A LENDERS page ranks creditors by exposure. Profiles get 'Who it owes' and, for creditor countries, 'Who owes it'. Registry: { code: 'LENDERS', group: 'Economy', page: '/lenders', on: ['country', 'igo'], need: 'optional', entity: { hash: 'lenders' } }. It shares the IDS loader and RISK's per-code World Bank source fix with REPAY, and can ship as REPAY's second half.

**Why it fits the premise.** Creditor relationships are geopolitics in numbers. China's lending, IMF programmes in Egypt, Pakistan, Argentina and Ukraine, and debt restructurings shape policy. IDS and IMF data turn them into dated, sourced links like trade and sanctions.

**What it answers in the terminal.** Who holds a government's debt (DEBT, HDS, AGGD) for official creditors, and the creditor side of sovereign risk (SRSK inputs). The matrix's holders row is US-only.

**Effort** M · **value** 7/10 · **fit** core

**Data**

- World Bank International Debt Statistics by creditor (counterpart area) (free-no-key): <https://api.worldbank.org/v2/sources/6/country/KEN/series/DT.DOD.BLAT.CD/counterpart-area/730/time/YR2024?format=json>. Verified 2026-11-28: Kenya owed China US$5.37 bn of bilateral PPG debt in 2024. Last updated 2026-11-05; 304 counterpart areas. CC BY 4.0. Covers low- and middle-income borrowers only.
- IMF Fund Accounts (SDMX dataflow IMF.STA:FA) (free-no-key): <https://api.imf.org/external/sdmx/2.1/data/IMF.STA,FA/EGY+ARG+PAK+UKR.*.*?startPeriod=2026-06>. Verified: monthly to 2026-M10, giving credit outstanding (GRA, PRGT) in SDR and US$. IMF data terms with attribution.
- World Bank Projects API (free-no-key): <https://search.worldbank.org/api/v2/projects?format=json&countrycode_exact=KE&rows=3>. Verified: 282 projects for Kenya. World Bank terms of use for datasets.
- IMF Monitoring of Fund Arrangements (MONA) (free-no-key): <https://www.imf.org/external/np/pdr/mona/index.aspx>. Programme approvals and reviews since 2002, downloadable as tab-delimited files. Refused this sandbox with 403: check from the product, and cite MONA.
- IMF news RSS (already-in-product): <https://www.imf.org/en/News/RSS?Language=ENG>. Headlines and links only. It returned 403 to this sandbox, so its status in production needs checking.

**Builds on** `server/providers.ts (the per-code World Bank source from RISK)`; `server/web/connectors.ts registerConnector`; `server/graph.ts setLiveRels (new 'owes' link type in shared/types.ts)`; `server/newsroom.ts reconcileSignals`; `server/changes.ts registerChangeKind`; `server/mapRegistry.ts registerLayer`; `src/pages/profile/BudgetSection.tsx`

**Risks**

- IDS covers only low- and middle-income borrowers and lags a year.
- Chinese lending is under-reported in IDS. AidData estimates more, but check its terms before using it.
- IMF figures are in SDR: show both units.
- Programme status between reviews needs MONA or headlines, and imf.org refuses some networks.
- A creditor link is a stock of debt, not a judgement: label it as reported.

**What a reader can do**

- WEB for Kenya shows what it owes China, the World Bank and bondholders, with the year.
- LENDERS ranks the countries most exposed to China as a creditor and shows them on the map.
- I get an alert when IMF credit outstanding to Egypt rises, with the IMF's own figure.

### POLLS — Election polls and the surprise against them

*Added by the review.*

For every election ELEC holds, read the Wikipedia article 'Opinion polling for …' (CC BY-SA) with the existing Wikipedia batch reader. Parse the national vote-share tables into pollster, fieldwork end date, sample size and shares by party or candidate. Show the latest polls and the median of polls whose fieldwork ended in the last 30 days. State the method, label it as the terminal's calculation, and do not weight by pollster. After the result, show two surprises: result minus the final poll median, and the result against the final market odds from ODDS. REACT shows the market move beside them. The parsed numbers are stored with the article's revision date. Registry: { code: 'POLLS', group: 'World', page: '/elections', query: { view: 'polls' }, on: ['event', 'country'], need: 'optional', entity: { page: '/elections', param: 'polls' } }.

**Why it fits the premise.** Polls are as much the expected side of an election as odds. Most national elections have openly licensed polling tables on Wikipedia, and the product already reads those articles' result infoboxes.

**What it answers in the terminal.** Elections with an expectation and a result, which is the research's 'expected, actual, prior, revised' principle applied to votes. Also the surprise half of the roadmap row 'Election surprise and market reaction', which REACT leaves out.

**Effort** L · **value** 7/10 · **fit** core

**Data**

- Wikipedia opinion-polling articles via the MediaWiki API (already-in-product): <https://en.wikipedia.org/w/api.php>. CC BY-SA. Read through the existing batch reader with the product's User-Agent. Numbers are shown as tabulated, with the revision date.
- Polymarket and Kalshi odds (already-in-product): <https://gamma-api.polymarket.com/events?tag_slug=elections&closed=false>. Used for the odds-against-polls comparison. Kalshi volume must be read from volume_fp (see corrections).

**Builds on** `server/elections.ts wikiBatch`; `server/electionParse.ts extractTemplate and templateParams (plus a wikitable reader)`; `server/predictionMarkets.ts`; `src/pages/ElectionsPage.tsx`; `src/pages/profile/ElectionSection.tsx`

**Risks**

- Polling tables vary by election (party columns, regional polls, seat projections). Parse national vote-share tables only, and say what was skipped.
- The tables are edited constantly: show the revision date.
- A poll median is not a forecast: label it.
- Some countries ban publishing polls before a vote: show the blackout instead of stale polls.

**What a reader can do**

- For the next German federal election I see the latest ten polls and their median, each with its pollster and fieldwork date.
- After an election I see how far the result was from the final polls and from the final odds.
- ELEC lists the biggest polling misses of the year.

### ARMS (defence) — Defence spending against pledges, and who sends peacekeepers

*Added by the review.*

A DEFENCE section and world table. It shows military expenditure as a share of GDP and in US$ from SIPRI via the World Bank (already loaded for BUDG and the map's Defence variant). Beside it go NATO's own current-year estimates for its 32 members, from the annual 'Defence Expenditure of NATO Countries' (the 2026 edition is published, with PDF tables parsed or entered once a year with their source). Both are set against the 2% guideline and the 2025 Hague pledge of 3.5% core plus 1.5% related spending by 2035, labelled. EU members get European Defence Agency figures where those are newer. The table also shows UN peacekeeping uniformed personnel contributed per country (annual, HDX). It adds a map layer 'distance from the NATO pledge' and a change kind 'defence' when NATO publishes new estimates. It pairs with ARMS as one arms-and-defence area. Registry: { code: 'DEFENCE', group: 'World', page: '/defence', on: ['country', 'igo'], need: 'optional', entity: { hash: 'defence' } }.

**Why it fits the premise.** Rearmament has been NATO's main fiscal story since 2025. Spending against a pledge is a dated, sourced political commitment, and the product shows it only as one annual SIPRI ratio a year behind.

**What it answers in the terminal.** Government defence budgets and spending (BGOV's defence coverage), the defence-industrial side of government business, and a missing input to country risk.

**Effort** S · **value** 6/10 · **fit** core

**Data**

- NATO, Defence Expenditure of NATO Countries (2026 edition) (free-no-key): <https://www.nato.int/content/dam/nato/webready/documents/finance/def-exp-2026-en.pdf>. Linked from https://www.nato.int/cps/en/natohq/topics_49198.htm (checked 2026-11-28). PDF tables of NATO estimates for the current year. NATO reuse terms to confirm.
- SIPRI military expenditure via World Bank WDI (MS.MIL.XPND.GD.ZS) (already-in-product): <https://api.worldbank.org/v2/country/all/indicator/MS.MIL.XPND.GD.ZS?format=json>. Already in BUDG and on the map. SIPRI's own terms for commercial use apply.
- UN peacekeeping uniformed personnel contributions (HDX) (free-no-key): <https://data.humdata.org/dataset/datacommons-uchistorical>. CC BY-IGO; annual by contributing country and category; updated 27 Nov 2026.

**Builds on** `server/budgets.ts`; `server/providers.ts BUDGET_INDICATORS`; `src/map/layers.ts (the Defence variant)`; `src/pages/profile/BudgetSection.tsx`; `server/graph.ts membersOf (NATO)`; `server/changes.ts registerChangeKind`

**Risks**

- NATO's definition differs from SIPRI's (pensions, coast guards): show both side by side, never mixed.
- NATO's current-year figures are estimates, revised the following year.
- The PDF layout changes yearly: parse with a fixture, or enter by hand with the source.
- Peacekeeping figures are annual.

**What a reader can do**

- BLOC NATO shows each member's defence spending against the 2% guideline and the 2035 pledge, with NATO and SIPRI side by side.
- On Poland's profile I see NATO's estimate of its 2026 defence spending.
- I see which countries contribute the most uniformed peacekeepers.

### NET — Internet shutdowns and censorship (opt-in, non-commercial data)

*Added by the review.*

An opt-in module. OONI's aggregation API (keyless) gives counts per country and day of anomalous and confirmed-blocked measurements by test. A 'blocking' signal fires when confirmed blocks of messaging or social apps jump against the country's own 30-day norm. With the user's free token, Cloudflare Radar adds outage annotations, and IODA can be added once its API is reachable. The module adds a map layer 'internet blocking (OONI, last 7 days)' and a change kind 'netcut'. Both appear only after the user accepts the non-commercial licences in Settings. Registry: { code: 'CENSOR', group: 'World', page: '/censor', on: ['country'], need: 'optional', entity: { hash: 'internet' } }.

**Why it fits the premise.** Shutdowns accompany elections, protests and wars (Iran, Ethiopia, Pakistan, Myanmar). They are a government acting on its own people, and they are measured publicly, but only under non-commercial terms, so the product can offer them as an opt-in.

**What it answers in the terminal.** No terminal function was confirmed. The research mentions IODA and Cloudflare Radar under conflict and cyber monitoring.

**Effort** M · **value** 5/10 · **fit** core

**Data**

- OONI aggregation API (free-no-key): <https://api.ooni.io/api/v1/aggregation?probe_cc=IR&since=2026-11-01&until=2026-11-27&test_name=web_connectivity>. Verified 2026-11-28: Iran, 1 to 27 Nov 2026, 446,545 measurements, of which 101,867 confirmed blocked. Data licensed CC BY-NC-SA 4.0 (github.com/ooni/license), so opt-in for non-commercial users only.
- Cloudflare Radar API (free-key): <https://developers.cloudflare.com/radar/>. Free token; CC BY-NC 4.0; opt-in.
- IODA (Georgia Tech) (free-no-key): <https://ioda.inetintel.cc.gatech.edu/>. Its API timed out from the sandbox at the check; terms to verify.

**Builds on** `server/config.ts (optional keys)`; `src/pages/SettingsPage.tsx (licence opt-in)`; `server/mapRegistry.ts registerLayer`; `server/changes.ts registerChangeKind`; `server/cache.ts`

**Risks**

- Non-commercial licences: off by default, stated in Settings and beside every number.
- OONI depends on volunteers running probes, so counts move with probe activity. Compare against the country's own norm and show the measurement count.
- Blocking one site is not a shutdown: keep the two apart.
- IODA's terms and reachability are unverified.

**What a reader can do**

- During an election I see that confirmed blocking of messaging apps in the country jumped this week, according to OONI.
- I turn on the non-commercial internet data in Settings, and the map gains a blocking layer.
- With my Cloudflare token, I get an alert when a watched country shows a national connectivity outage.

## Other corrections from the review

- **fix-first**: Kalshi's API now reports volume and open interest only as fixed-point strings (volume_fp, open_interest_fp, volume_24h_fp). Checked 2026-11-28: none of the nested event markets has a 'volume' field any more. normalizeKalshi reads f(m.volume) (server/predictionMarkets.ts:57-58), so every live Kalshi market gets volume 0. Each is then flagged thin (under 25,000, line 197) and weighs 1 in the volume-weighted candidate odds (line 193). The fixture scripts/fixtures/markets/kalshi.json still has the old integer fields, so check:parsers passes anyway. ELEC is affected today, and CBANK, PRINT and ODDS would inherit the bug. — *Change:* Read volume_fp and open_interest_fp, falling back to volume, and say the unit is contracts, not dollars. Refresh the fixture from a live response. Add this to the fix-first list ahead of CBANK, PRINT and ODDS.
- **fix-first**: When the words after a code resolve to nothing, runCommand searches only those words: go(findUrl(words)) in src/command.ts. So 'food security' opens a search for 'security', and 'terms of trade', a WDI series, opens one for 'of trade'. The synthesis adds about twenty common-word codes that take an entity (FOOD, TERMS, LOCAL, PRESS, ARMS, TIES, RULES, CHAIN, RISK, WARN, STAKE, ODDS, LANES, REPAY…), which will make this frequent. — *Change:* When the tail resolves to nothing, or only inexactly to an entity the function cannot act on, search the whole typed phrase and offer the code as one suggestion. Add check:terminal cases for 'food security' and 'terms of trade'.
- **registry-sketches**: The registry sketches break the registry's own invariants:
- LANES, CBANK, HAZ, SIDES, PRINT, REACT, TODAY, ODDS and CLASH declare 'on' but no 'entity'. commandUrl dereferences fn.entity! (shared/functions.ts:198), so 'IRN HAZ' would throw.
- WARN and RISK both use hash 'risk'; TERMS reuses GOV's 'government'; PROJ reuses OUT's 'outlook'. fnAt returns the first match, so check:terminal's round trip (scripts/check-terminal.mts:117-128) fails.
- DUE's entity form is /calendar?place=, the same as CAL's, and fnAt's entity branch ignores entity.query, so 'IRN DUE' reads back as CAL. An entity form for HAZ or CLASH on '/?show=' would read back as MAP in the same way.
None of the 30 codes copies a Bloomberg mnemonic: checked against the cheat sheets downloaded in the earlier round, where TODAY appears only as a parameter of a news monitor ('NM1 TODAY'). They do collide with the product's own words, though: PRINT (printing the page), RULES (alert rules), LISTS (watchlists), TERMS (terms of trade) and WARN (data warnings). — *Change:* Give every entity-taking function its own profile section or query parameter. Teach fnAt to score entity.query the way it already scores page queries (one change in shared/functions.ts). Fold PROJ into OUT rather than adding a code for the same section. Give TERMS's world list its own page and keep the per-country history inside GOV. Give WARN a 'travel' section, with RISK linking to it. Rename the colliding codes, for example PRINT to RELEASE, RULES to LAWS, LISTS to LISTED and TERMS to TENURE, with WARN to TRAVEL as an option.
- **gap-matrix**: The matrix and the themes say the NY Fed GSCPI 'ships only as legacy .xls'. In fact its interactive page loads a CSV (/medialibrary/research/interactives/data/gscpi/gscpi_interactive_data.csv) with one column per vintage, latest value 1.26 for Oct 2026, and also offers an .xlsx. Several monthly gaps are also described as needing new sources when the IMF SDMX API already covers them: monthly CPI, reserves, money-market rates, official exchange rates, monthly trade by partner and metal prices. — *Change:* Mark the GSCPI as keyless and vintage-aware, effort S; it can show as a world indicator in LANES, TODAY or BLOC. Amend the rows for the statistics browser, the inflation monitor, money-market rates, reserves, official fixings, the commodity board and trade flows to name the api.imf.org dataflows: CPI, MFS_IR, IL, ER, IMTS and PCPS.
- **themes**: Several statements in the themes need correcting:
- 'Kalshi lists rate-decision markets for about 25 central banks and inflation or GDP markets for a dozen economies': the series exist, but outside the US most are thin or dormant.
- 'The geopolitical-risk index and the NY Fed supply-chain index ship only as legacy .xls' is half wrong: the GSCPI has a CSV. The GPR index really is .xls or .dta only.
- The EU expiry dates quoted are a day early.
- The IMF is treated as hard to reach, but api.imf.org works without a key. — *Change:* Restate these points with the verified figures above. Add the Hormuz finding (about 3 transits a day since March 2026, against 90 to 96 a day in 2022 to 2025) as the lead fact under 'Where the product stands'.

## Areas the first pass missed

The review listed these; the build order above takes them in.

- Health emergencies and outbreaks: there is no matrix row and no candidate. The terminal ran a COVID-19 tracker, and WHO's Disease Outbreak News API is keyless and current. At the 2026-11-28 check it listed H5N1 in the United States (24 Nov) and Ebola caused by Bundibugyo virus in DR Congo, Kenya and Nigeria (20 Nov). Proposed as OUTBREAK.
- Refugees, internal displacement and migration: there is no row and no candidate. Free sources: UNHCR's Refugee Data Finder API (keyless; origin and asylum country, annual to 2024 plus mid-year figures), IDMC stocks and per-country daily displacement-event files on HDX (CC BY-IGO, updated 27 Nov 2026), and the WDI net-migration and remittance series already in the STAT catalog. Proposed as MIGR.
- Treaties, ratifications and withdrawals: MEM shows IGO memberships with join dates only. The UN Treaty Collection status pages are readable (HTML, no API). The Rome Statute page lists 2026 withdrawal notices by Niger, Burkina Faso, Mali, Venezuela, Chad and Nauru, each with its effective date. Wikidata cannot stand in: the Paris Agreement item has 15 signatory statements. Proposed as TREATY.
- Protests, unrest and coups: the security rows cover armed conflict only, and leader departures never become changes. Two free sources cover this. The IMF Reported Social Unrest Index has 133 countries monthly to Aug 2026, keyless on api.imf.org. The Powell & Thyne coup data (CSV version 2026-08-29) ends with the Niger attempt of 29 Aug 2026 and includes Madagascar 2025, Guinea-Bissau 2025 and Benin 2025. Proposed as UNREST.
- UN Security Council votes, mandate renewals and sanctions-regime renewals. The UN Digital Library's voting data are keyless (MARCXML/JSON) and carry each member's vote with its ISO3 code. Mandate end dates are in the titles: S/RES/2838 (2026) extends UNISFA until 15 Nov 2027 and was adopted 13-0-2 with China abstaining. The deadlines row names 'UN mandate dates' but DUE omits them, and TIES uses only Voeten's annual file to 2025. Whether vetoed drafts are in the collection was not confirmed.
- Official creditors and IMF programmes, or who lends to whom. World Bank IDS breaks public debt down by creditor across 304 counterpart areas; Kenya owed China US$5.37 bn of bilateral PPG debt in 2024. The IMF Fund Accounts dataflow gives credit outstanding monthly to Oct 2026, and the World Bank Projects API is keyless. Only REPAY's 'creditor mix' remark touches this. Proposed as LENDERS.
- The IMF's SDMX API (api.imf.org/external/sdmx) is the biggest missed source. It answered without a key while DataMapper and imf.org pages returned 403 to this sandbox. It serves: monthly CPI for 135 economies (BIS has 63); WEO editions as separate vintage dataflows; monthly International Liquidity (reserves and gold); money-market and T-bill rates (MFS_IR); official exchange rates (ER); monthly trade by partner (IMTS, 231 partners for China to Jul 2026); primary commodity prices including cobalt, lithium, nickel and uranium (PCPS, to Oct 2026); Fund Accounts; and the Reported Social Unrest Index. No candidate uses it.
- Democracy and regime type: RISK uses only the WGI, although the roadmap's risk card names V-Dem. Our World in Data's grapher CSV serves the V-Dem Electoral Democracy Index through 2025 without a key (V-Dem v16, updated 17 Mar 2026; V-Dem's data are CC BY-SA).
- Election polls as the expected side of elections: ELEC shows polls only as a link. When REACT took over the roadmap row 'Election surprise and market reaction', it dropped the surprise against polls and odds. Proposed as POLLS.
- Defence spending against pledges, and military footprint: ARMS covers US sale notifications only. NATO publishes current-year estimates; the 2026 edition is linked from its defence-expenditure page. SIPRI ratios are already in BUDG and on the map, and UN peacekeeping uniformed contributions by country are on HDX (CC BY-IGO, updated 27 Nov 2026). Proposed as DEFENCE.
- Internet shutdowns and censorship: OONI's aggregation API answers without a key. Iran, 1 to 27 Nov 2026: 101,867 confirmed-blocked measurements out of 446,545. But OONI data are CC BY-NC-SA 4.0, Cloudflare Radar's are CC BY-NC, and IODA timed out, so this can only be opt-in. Proposed as CENSOR.
- Tariffs that others impose: retaliation lists, other countries' trade remedies and WTO disputes. The matrix has no tariff row although the premise names tariffs. What exists is US-only: Federal Register actions and Census effective rates. Sources: the WTO API (free key), the EU Official Journal via Cellar, national gazettes.
- Demography and population projections: the World Bank's source 40 answers without a key (Nigeria 359 million in 2050, last updated 2026-07-01). The per-code World Bank source fix in RISK would unlock it for STAT and MAP. UN WPP's data endpoint returned 401 without a token.
- Airspace closures and aviation risk have no row. FAA flight prohibitions arrive through the Federal Register API the product already reads; EASA conflict-zone bulletins are HTML only.
- Undersea cables and digital chokepoints are missing from the physical-assets row, including the cable cuts in the Baltic and the Red Sea. TeleGeography's map data are CC BY-NC-SA, so this would be opt-in.
- Crypto as a lens on sanctions evasion and capital flight is missing. OFAC SDN entries carry digital-currency addresses, but the parsed lists never show them. State crypto reserves and stablecoin laws are also missing. Adjacent, low priority.
- Policy responses to the war in the Middle East: the IMF Global Policy Tracker (api.imf.org dataflow GPT, Feb to Sep 2026) counts fiscal, price, monetary, FX and trade measures. The API serves them by region and income group, not by country, so it is context for LANES, CHAIN and FOOD rather than a profile feed.
- Nuclear and water security: nuclear plants, IAEA reports and enrichment; transboundary rivers (the Indus Waters Treaty has been held in abeyance since April 2025; WRI Aqueduct is CC BY 4.0). Adjacent, later.

## What we will not build, and why

Licensed data, trading, and anything that would need a crowd or scraping. Each has a public stand-in where one exists.

| Capability | Why not |
|---|---|
| Economist consensus surveys, individual estimates and forecaster rankings (ECOS, ECFC consensus, Bloomberg's survey, Consensus Economics, FocusEconomics) | Licensed data; scraping Investing.com or Trading Economics for it is not allowed. PRINT names public expectations (Kalshi markets, GDPNow) instead. |
| Crowd relevance and readership rankings (the calendar's relevance bars, READ, NRR, MVP, readership heat) | Needs thousands of users' behaviour; a self-hosted tool has no crowd and must not imply one. Public attention measures (story counts, page views) replace it later. |
| Sovereign CDS quotes and movers (SOVR, WCDS, CMOV, GCDS) | Licensed dealer and composite quotes. REPAY uses the ECB's stress indicators and bond spreads, labelled. |
| Model default probabilities and evaluated prices (SRSK outputs, MIPD, DRSK, BVAL) | Licensed model outputs; REPAY and RISK show public inputs and copy no numbers. |
| OIS, swap and non-US futures curves for implied policy paths (WIRP outside the US, IRSB, USSW, WS) | Licensed pricing; CBANK uses public traders' odds and surveys, labelled as thin or non-market. |
| Dealer forward points, NDF curves, cross-currency basis and FX option volatility (FRD, XNDF, XCCY, FXFM) | Licensed dealer data; theoretical forwards from public rates may come later as labelled calculations. |
| Bank and broker currency, yield and commodity forecasts and their scorecards (FXFC, BYFC, CPFC) | Licensed contributor data; official projections go to PROJ. |
| S&P Global PMIs (PMI) | Licensed; official business surveys are the free substitute. |
| Card-spending, foot-traffic and web-traffic panels (ALTD, Bloomberg Second Measure index) | Licensed panels with no free equivalent. |
| Bloomberg's financial conditions index and the Bloomberg and Citi surprise indices | Licensed; OFR and ECB stress indices and the product's own labelled surprises replace them. |
| Proprietary hawk-dove scores (Bloomberg Economics, MNI) and the Trillion Dollar Words model as a default | Licensed, or CC BY-NC (incompatible with the MIT licence except as an opt-in add-on). |
| Scenario models and market-move decompositions presented as the product's own forecasts (SHOK, NiGEM, BECO DRIVERS) | The product never invents forecasts; official scenario boxes may be linked. |
| Live vessel positions, voyages and bills of lading (BMAP V, AHOY, LNGU) | Paid satellite AIS and customs data; LANES uses PortWatch aggregates and LISTS shows sanctioned vessels' identities. |
| Baltic Exchange freight indices and container-rate indices (BDIY, SHIP, Drewry, Freightos, SCFI) | Licensed, or terms forbid republishing. |
| LME prices and warehouse stocks, Platts and Argus assessments, JKM and Poten LNG data | Licensed price-reporting and exchange data. |
| Index constituents and weights, Bloomberg's industry classification, constituent heat maps (MEMB, IMAP, MMAP, BICS) | Licensed weights and taxonomy; Wikidata and SEC SIC codes are partial free proxies. |
| Analyst estimates, recommendations, earnings-call transcripts and broker research (EE, ANR, RES, BRC) | Licensed and permissioned; CONS stays as it is and is not expanded. |
| ESG scores, physical-climate-risk scores and Seerist threat scores | Licensed scores; the product shows public inputs (emissions, hazards, advisories, governance) instead. |
| Deal values, league tables and merger-arbitrage spreads (MA, MARB, LEAG) | Licensed deal databases. |
| Billionaire valuations (RICH) | Proprietary rankings; only sourced, dated net-worth figures may appear. |
| Order entry, execution and strategy backtests (EQBT, FXSW backtests) | Trading and execution are outside the premise. |
| Tick-by-tick quotes and intraday constituent heat maps (MOST, IMAP intraday) | Exchange licences and real-time scale; delayed quotes stay labelled as delayed. |
| Chat, messaging, a live help desk, training certificates and shared desk pages | Need staff and a user network; export, import and a corrections log replace them. |
| AI-written news summaries and a conversational assistant presenting generated text as fact (ASKB) | Would produce unsourced prose; lists of held facts with sources (TODAY, RISK) are the safe form. |
| X (Twitter) monitoring and scraping Telegram channels | X is paid and Telegram needs a user account or scraping; open networks (Bluesky, Mastodon) may come later. |
| Scraping restricted sites (Investing.com, Trading Economics, worldgovernmentbonds.com, MNI, CME FedWatch, Google Trends) | Their terms forbid it, and some republish licensed data. |
| Parallel-market exchange rates from unofficial sites | Would need scraping and cannot be verified. |
| OpenSanctions bulk data as a default source | CC BY-NC; at most an opt-in for non-commercial users. The official lists are used directly. |
| Redistributing ACLED event data | Its terms forbid redistribution; at most aggregates with the user's own key. |
| Google Sheets pulls from the self-hosted server | Would require exposing localhost to the internet, which SECURITY.md argues against. |

## Public sources checked live

Eighty candidate sources, each requested from this sandbox on 2026-11-28: whether it answered, what it needs, how often it changes, and what its terms say. "Use with care" means usable with a condition noted in DATA_SOURCES.md when the source is built in (attribution, a disclaimer, a lag, or unclear redistribution terms). "Avoid" means a sign-up with personal details, a paid tier, or a terms problem.

### Physical world, shipping and hazards

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| IMF PortWatch (chokepoint transits, port activity, disruptions) | use with care | no | Weekly, Tuesdays 9 AM ET (stated on the Data & Methodology page and in the FAQ; layers last edited 2026-11-24, a Tuesday) | Every layer's ArcGIS licenseInfo points to the IMF copyright and usage terms |
| GDACS (Global Disaster Alert and Coordination System) | use | no | Feeds updated every 6 minutes (feed reference page); alerts are issued in near real time | The GDACS terms are a disclaimer, not a licence |
| USGS earthquake GeoJSON feeds (and FDSN event service) | use | no | Every minute (stated for every feed) | USGS-authored data is in the U.S. Public Domain |
| NASA EONET v3 (Earth Observatory Natural Event Tracker) | use with care | no | Continuous as upstream sources report, with a lag of several days observed (newest geometry 4 days old at test time). v2.1 is deprecated but still up | The disclaimer says all EONET metadata and services are 'for visualization and general information purposes only' and should not be taken as official for spatial or temporal extent, which 'are approximations at best'. There is no explicit licence… |
| Copernicus Emergency Management Service: On-Demand (Rapid) Mapping activations | use | no | Event-driven: a new activation every few days to weeks, each with its own lastUpdate | Free, full and open access under Regulation (EU) 2021/696 |
| NGA World Port Index (Pub. 150) | use with care | no | Irregular | U.S. Government (NGA) publication |
| WRI Global Power Plant Database | use with care | no | None: frozen | Creative Commons Attribution 4.0 International (CC BY 4.0) |
| Global Energy Monitor (GEM) trackers | use with care | no | Each tracker has its own release, typically once or twice a year (coal: 'July 2026 release'; integrated power: 'September 2026 release') | GEM publishes the full Creative Commons Attribution 4.0 International Public License text |

### Humanitarian, food and health

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| UNHCR Refugee Data Finder API (Refugee Population Statistics Database) | use | no | End-year figures each June (Global Trends), mid-year figures in the autumn (Mid-Year Trends), nowcast monthly | Per UNHCR's 'Terms of use for datasets' (read through a web-search summary, because www.unhcr.org returns a Cloudflare challenge, 403 cf-mitigated, to this machine): CC BY 4.0 |
| ReliefWeb API v2 (reports, disasters) | use with care | yes: Pre-approved appname required on every request, including reads. It is requested through a short form on apidoc.reliefweb.int and ReliefWeb reviews it and repli | Continuous (new reports every few minutes) | API use is governed by the ReliefWeb Terms & Conditions |
| ReliefWeb RSS feeds (updates, disasters, headlines, maps) - alternative to the API | use with care | no | Updates feed continuous (minutes); disasters feed whenever a disaster is added | Same ReliefWeb terms (personal, non-commercial use, no redistribution, compilation or derivative works) |
| HDX HAPI - Humanitarian API (OCHA Centre for Humanitarian Data) | use with care | yes: An app_identifier (not a secret): base64('application_name:email'), sent as the app_identifier query parameter or the X-HDX-HAPI-APP-IDENTIFIER header. Without | HAPI datasets refreshed daily; the underlying sources vary (IPC as analyses are published, INFORM twice a year, WFP prices monthly) | HAPI ToS: the app identifier is required so OCHA can track usage, OCHA may log and analyse calls, and there are row and rate limits |
| FAO Food Price Index (FFPI) | use | no | Monthly. 2026 release dates: 9 Jan, 6 Feb, 6 Mar, 3 Apr, 8 May, 5 Jun, 3 Jul, 7 Aug, 4 Sep, 2 Oct, 6 Nov, 4 Dec | The 'FAO Food Price Index' is named in Annex 1 of FAO's Database Terms of Use, so it is CC BY 4.0 |
| IPC acute food insecurity - IPC-CH Public API (api.ipcinfo.org) | use with care | yes: Yes. Without one: 401 {"error":"API key required","code":"API_KEY_MISSING"}. Per IPC's API terms and brochures (found by web search; www.ipcinfo.org and its PDF | As analyses are released | Use requires accepting IPC's API Terms of Use and getting an approved key: one key per implementation, confidential, non-transferable, and IPC may reject requests |
| IPC public data on HDX - 'Global: Acute Food Insecurity Country Data' (published by IPC) | use | no | As new IPC analyses are published (HDX update frequency 'as needed'; resources modified 24-26 Nov 2026) | HDX licence on the dataset: 'Public Domain / No restrictions (CC0)' (license_id other-pd-nr), organisation 'ipc', source 'National IPC Technical Working Group'. HDX Terms of Service apply; crediting IPC is good practice |
| FEWS NET Data Warehouse API (fdw.fews.net) | use with care | no | Monthly outlooks and updates; market prices monthly | Public data may be used, including through FEWS NET's APIs from a separate website or app |
| WFP HungerMap LIVE API | avoid | yes: Legacy food-security endpoints now return 401 Unauthorized with no documented way to get access. The website's internal endpoints currently answer without auth | Unknown for the API. The platform was relaunched in April 2026 (WFP announcement) | WFP site terms: materials may be used for 'personal and non-commercial use, without any right to resell or redistribute them or to compile or create derivative works therefrom', with the source fully acknowledged, unless special terms say otherwise |
| WHO Disease Outbreak News (DON) API | use with care | no | Irregular, several per month (9 items 2 Nov to 24 Nov 2026) | WHO website terms: extracts may be reviewed, reproduced or translated 'for research or private study but not for sale or for use in conjunction with commercial purposes'. Acknowledge WHO with the article URL. Reproducing substantial portions, or any… |
| INFORM Risk Index (European Commission JRC / IASC) - XLSX download and Web API | use | no | Risk: twice a year (annual release in March, mid-year update in Aug/Sep) | Workbook 'About' sheet: CC BY 4.0, 'Reuse is authorised, provided the source is acknowledged'. Citation: 'INFORM. 2026 |

### Conflict, security and governance

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| UCDP API (Uppsala Conflict Data Program): GED events and yearly datasets | use with care | yes: Yes. A free access token, requested by e-mail to the API maintainer with your name, affiliation, role and intended use. Requests are reviewed within 3-5 working | GED and yearly datasets once a year (June) | The data are CC BY 4.0: cite the publications listed for each dataset |
| UCDP Dataset Download Center (bulk CSV; token-free alternative to the API) | use | no | Candidate events monthly (the 26.0.10 file was last modified 21 Nov 2026), plus a quarterly release | All datasets are free and licensed CC BY 4.0 |
| ACLED API (Armed Conflict Location & Event Data) | avoid | yes: A myACLED account plus OAuth: POST https://acleddata.com/oauth/token with the account e-mail and password (grant_type=password, client_id=acled); access tokens | Weekly (per ACLED's attribution policy) | EULA (last updated 1 Nov 2026): - Non-commercial licence only |
| Caldara and Iacoviello Geopolitical Risk (GPR) Index: monthly (with 44 country indexes) and daily | use | no | Monthly file at the start of each month (last update 2 Nov 2026) | All material is 'completely open access under the Creative Commons BY license': it may be used, distributed and reproduced in any medium provided the source and authors are credited |
| World Bank Worldwide Governance Indicators via the World Bank API (source 3) | use | no | Once a year | CC BY 4.0: the Data Catalog lists the WGI dataset (0038026) as 'Creative Commons Attribution 4.0'. Under the World Bank Dataset Terms, attribute it as 'The World Bank: Worldwide Governance Indicators: <source>', pass the same attribution requirement on to… |
| V-Dem dataset v16 (direct download from v-dem.net) | avoid | no | Once a year (March) | CC BY-SA 4.0 |
| V-Dem indices via Our World in Data grapher CSV | use | no | Once a year, after each V-Dem release (lastUpdated 2026-03-17, nextUpdate 2027-03-17) | OWID's own work is CC BY 4.0, but data from third parties stay under the provider's licence |
| Freedom House: Freedom in the World data files | avoid | no | Once a year (the FIW 2026 report files are under /2026-03/) | Data are 'free for personal, academic, governmental, nonprofit, and other limited uses'. Commercial use, or any use by a commercial entity, needs prior written permission and an agreement |
| Freedom House FIW scores via Our World in Data CSV and the public scores table | use with care | no | Once a year (OWID lastUpdated 2026-03-23, nextUpdate 2027-03-23) | Freedom House's terms still apply when the data come through OWID: non-commercial use with a citation is allowed, and commercial use needs Freedom House's permission |
| SIPRI Military Expenditure Database | use with care | no | Once a year (April) | SIPRI fair use requires both non-commercial use and reproducing less than 10% of a dataset, with SIPRI credited |
| SIPRI Arms Transfers Database (export through the public web app's backend) | use with care | no | Once a year (last updated 9 March 2026, with data for 1950-2025) | Same SIPRI terms as the military expenditure database: non-commercial fair use with less than 10% of the dataset reproduced and SIPRI credited |
| SIPRI arms-transfer TIV via World Bank WDI (MS.MIL.MPRT.KD imports, MS.MIL.XPRT.KD exports) | use with care | no | Once a year after SIPRI's March release (WDI lastupdated 2026-11-11) | Served under the World Bank Dataset Terms (CC BY 4.0) |
| IODA Internet Outage Detection and Analysis API (Georgia Tech) | use with care | no | Not verified (no data returned during the probe) | Not verified, because the website and the API documentation page (/v2/) could not be reached |
| Cloudflare Radar API | use with care | yes: Yes: a free Cloudflare account and an API token, sent as 'Authorization: Bearer <token>'. The getting-started page says to create a Custom Token with Account > | Not verified without a token | Data from Radar API endpoints are licensed CC BY-NC 4.0: attribution required, non-commercial use only |

### Macro, rates, debt and forecasts

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| BIS long consumer prices (WS_LONG_CPI) | use | no | Monthly | BIS 'Terms of permitted use of BIS statistics': use is unrestricted provided the BIS is cited as the source |
| BIS credit-to-GDP gaps (WS_CREDIT_GAP) | use | no | Quarterly | BIS terms of permitted use: free, cite the BIS, no implied endorsement, no extra charge if included in a commercial product |
| BIS effective exchange rates (WS_EER) | use | no | Daily data released weekly on Thursdays (BIS_REL_CAL type EERD); monthly data around mid-month (next 2026-12-17) | BIS terms of permitted use: free, cite the BIS, no implied endorsement, no extra charge in commercial products |
| BIS international debt securities (WS_DEBT_SEC2_PUB) | use | no | Quarterly | BIS terms of permitted use: free with citation, no implied endorsement, no extra charge in commercial products |
| BIS debt securities statistics, total domestic plus international (WS_NA_SEC_DSS) | use | no | Quarterly | BIS terms of permitted use: free with citation, no implied endorsement, no extra charge in commercial products |
| BIS residential property prices (WS_SPP selected, WS_DPP detailed) | use | no | SPP quarterly in three waves (2026-Q4 data on 2027-03-25, 2027-04-29 and 2027-05-27 per BIS_REL_CAL); DPP monthly releases | BIS terms of permitted use: free with citation, no implied endorsement, no extra charge in commercial products |
| BIS commercial property prices (WS_CPP) | use with care | no | Monthly releases (next 2026-12-23 per BIS_REL_CAL) | BIS terms of permitted use: free with citation, no implied endorsement, no extra charge in commercial products |
| BIS release calendar (BIS_REL_CAL) | use | no | Updated as the BIS schedules releases | BIS terms of permitted use: free with citation, no implied endorsement, no extra charge in commercial products |
| FRED graph CSV without a key (GDPNOW and other nowcast series) | avoid | yes: None for fredgraph.csv (not an official API). The official API at api.stlouisfed.org needs a free key with account registration. |  | Not verified today: the FRED legal and terms pages failed with the same reset |
| Atlanta Fed GDPNow (RSS feed and spreadsheet) | use with care | no | About 6–8 times a month, after major US data releases | Atlanta Fed terms: Bank-owned content may be reproduced without limit provided it is not for commercial gain or monetary profit and is attributed to the Federal Reserve Bank of Atlanta; the Bank asks for a copy of reproductions |
| Cleveland Fed inflation nowcasting (chart JSON) | use with care | no | Each business day | Cleveland Fed site terms (on its privacy and terms page): publications and information may be reproduced without limit only for noncommercial, personal or educational purposes ('not for private gain'), credited to the Federal Reserve Bank of Cleveland |
| New York Fed Staff Nowcast (download spreadsheet) | use with care | no | Weekly, on Fridays | NY Fed terms of use: a non-exclusive licence to use, copy, distribute and modify content for personal or business purposes, with automated access allowed if it does not disrupt the site |
| ECB Data Portal: Survey of Professional Forecasters (SPF) | use | no | Quarterly (January, April, July and October rounds) | ESCB statistics reuse policy: free reuse for commercial and non-commercial use, provided the source is quoted (e.g. 'Source: ECB statistics.') and the statistics and metadata are not modified |
| ECB Data Portal: euro-area yields and rates (all-issuer and par yield curves, €STR, 10-year benchmark, key rates) | use | no | Curves and €STR each TARGET business day; benchmark yield monthly | ESCB reuse policy: free reuse including commercial, quote the source, do not modify; third-party data excluded |
| OECD SDMX API: composite leading indicators (DSD_STES@DF_CLI) | use | no | Monthly | The API documentation says data and the API are offered under the OECD Terms and Conditions, but that page (www.oecd.org) sits behind a Cloudflare JavaScript challenge (HTTP 403 'Just a moment...') from this machine |
| OECD SDMX API: long-term interest rates (DSD_STES@DF_FINMARK, IRLT) | use | no | Monthly | OECD Terms and Conditions (page blocked by Cloudflare from here) |
| OECD SDMX API: Economic Outlook projections (OECD.ECO.MAD DSD_EO@DF_EO, EO 119) | use | no | Twice a year (June and around late November/December) | OECD Terms and Conditions (page blocked by Cloudflare from here) |
| IMF SDMX API (api.imf.org): COFER currency composition of reserves | use with care | no | Quarterly, about 3 months after the quarter ends | Each row's LICENSE attribute reads '© International Monetary Fund Copyright |
| IMF SDMX API (api.imf.org): IMTS, bilateral goods trade (successor to DOTS) | use with care | no | Monthly | Same as COFER: the LICENSE attribute says '© IMF, All Rights Reserved' and points to imf.org/external/terms.htm (403 from here); cite the IMF dataset |
| IMF SDMX API (api.imf.org): datasets that replaced IFS (CPI, international liquidity, exchange rates, interest rates…) | use with care | no | Monthly (continuous publication) | Same as COFER: the LICENSE attribute says '© IMF, All Rights Reserved' and points to imf.org/external/terms.htm (403 from here); cite each dataset |
| IMF SDMX API (api.imf.org): World Economic Outlook (possible fallback for the DataMapper API) | use with care | no | April and October editions | Same as COFER: the LICENSE attribute says '© IMF, All Rights Reserved' and points to imf.org/external/terms.htm (403 from here); cite the WEO |
| IMF legacy SDMX JSON service (dataservices.imf.org) | avoid | no |  | IMF terms (not applicable: the service does not respond) |
| World Bank International Debt Statistics (API source 6) | use | no | Annual edition (last updated 2026-11-05) | World Bank Terms of Use for Datasets: CC BY 4.0 unless labelled otherwise, plus a binding mediation clause |
| US Treasury Fiscal Data: Debt to the Penny | use | no | Daily on business days (one-day lag) | Fiscal Data: 'The data is offered free, without restriction, and available to copy, adapt, redistribute, or otherwise use for non-commercial or commercial purposes.' No key |
| US Treasury Fiscal Data: Monthly Statement of the Public Debt (MSPD tables 1 and 3, maturities) | use | no | Monthly (4th business day) | Fiscal Data: free, without restriction, commercial or non-commercial, no key |
| US Treasury Fiscal Data: Treasury securities auctions and upcoming auctions | use with care | no | 'As Needed' per the Fiscal Data dataset metadata; observed about six weeks behind | Fiscal Data: free, without restriction, commercial or non-commercial, no key |
| TreasuryDirect auction query web service (TA_WS) | use | no | Same day as each auction (updatedTimestamp minutes after the close) | Fiscal Service 'Terms and Conditions for Web APIs': the API may be used to search, display, analyse and retrieve data |

### Companies, ownership and supply chains

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| GLEIF API (LEI records and Level 2 parent/child relationships) | use | no | Golden copy published 3 times a day (00:00, 08:00 and 16:00 UTC, confirmed from the publishes list) | LEI Data Terms of Use: the data is free and released under CC0 1.0, so no attribution is required |
| Wikidata SPARQL: company ownership (P127 owned by, P355 subsidiary, P749 parent organization) and headquarters country (P159) | use with care | no | Live: edits reach the query service within minutes | Structured Wikidata data is CC0 1.0, so no attribution is required (stated in the Wikidata page footer) |
| SEC EDGAR full-text search (efts.sec.gov/LATEST/search-index) | use with care | no | Near real time: 8-K documents filed 2026-11-27 were searchable on 2026-11-28 | SEC data is a US government work in the public domain |
| SEC XBRL frames API (which concepts carry geographic data) | use with care | no | Continuous as filings are processed; CY2024 frames already contain 2026 accession numbers | Public domain (US government work) |
| SEC Form 13F data sets (bulk download) | use with care | no | Not verified: data sets are quarterly, and 13F-HR filings are due 45 days after quarter end | Public domain (US government work), subject to SEC fair access: a declared User-Agent and at most 10 requests per second |
| Open Ownership Register / BODS bulk data | avoid | no | One-off snapshot | Both republished datasets are CC0 1.0, as stated on the bods-data page and in every statement's publicationdetails_license |
| OpenCorporates API | avoid | yes: Yes, every call needs a key. Free 'share-alike' keys go only to Permitted Users: journalists, NGOs and academics doing public-benefit research, who must show th | Not verified | The database is licensed under ODbL. Every use needs a hyperlink reading 'from OpenCorporates', no smaller than 70% of the largest font or 7px |
| OEC (Observatory of Economic Complexity) API | avoid | no | Annual BACI releases | Datawheel LLC terms: the content is proprietary and comes with a limited, revocable licence |
| UN Comtrade public preview (product-level partner flows for one HS code, no key) | use | no | As countries report | Already in use and terms not re-read in this probe |

### Attention, politics and legislation

| Source | Verdict | Key | Updated | Terms in brief |
|---|---|---|---|---|
| Wikipedia: List of countries by credit rating (MediaWiki API, wikitext) | use with care | no | Community edits: 60 edits between 2026-03-27 and 2026-11-27 (8-12 a month) | Article text is CC BY-SA 4.0 (attribution and share-alike) |
| Wikimedia Pageviews REST API (per-article daily views) | use | no | Daily; each day's figures are available the following day | The data is CC0: 'All Analytics datasets are available under the Creative Commons CC0 dedication'. API use falls under the Wikimedia Terms of Use, and a User-Agent with contact details (URL or e-mail) is expected |
| GDELT DOC 2.0 API: timeline modes (timelinevolraw, timelinevol, timelinetone) | use with care | no | Every 15 minutes | Unlimited and unrestricted use, commercial included, without fee |
| GDELT GEO 2.0 API | avoid | no | n/a (documented as every 15 minutes) | GDELT terms: unrestricted use, commercial included; redistribution must cite the GDELT Project with a link |
| Congress.gov API v3 (Library of Congress): bills, actions, laws | use with care | yes: Free key: an api.data.gov key from https://api.congress.gov/sign-up/ (registration asks for an e-mail address). DEMO_KEY works for a few test calls. | Continuous, as the House and Senate deliver data; Congress.gov publishes estimated update times on its coverage-dates page | A key is required, and key registration follows the data.gov privacy policy |
| European Parliament Open Data API v2 (data.europarl.europa.eu) | use | no | After each plenary sitting (the 26 November results were online by 28 November); calendar entries are published ahead | CC BY 4.0 (the OpenAPI info.license of the API). data.europa.eu lists the EP datasets under the European Commission reuse notice (Decision 2011/833/EU) |
| Wikidata Query Service (SPARQL): treaty signatories and parties | avoid | no | Continuous community edits | Wikidata's structured data is CC0 (no attribution required), as DATA_SOURCES.md already records; a User-Agent is required |
| UN Treaty Collection (treaties.un.org): MTDSG treaty status pages | use with care | no | Daily (each page is stamped with the current status date) | UN website terms permit downloading and copying only for personal, non-commercial use, with no right to resell, redistribute, compile or create derivative works without written permission |
| Polymarket Gamma API: central-bank decision markets (Fed, ECB, BoE) | use with care | no | Real time (live trading) | Terms of Use effective 11 August 2026 |
| Kalshi Trade API v2: central-bank decision markets (Fed, ECB, BoE) | use with care | no | Real time (live trading) | The docs state the market-data endpoints are public and need no authentication |
| Wikipedia: List of next general elections (MediaWiki API, wikitext) | use | no | Community edits: 100 edits between 2026-09-25 and 2026-11-27 (67 of them in October) | CC BY-SA 4.0 (attribution and share-alike), under the Wikimedia Terms of Use |
