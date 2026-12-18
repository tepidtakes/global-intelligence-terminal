# Where the data comes from, and how it stays up to date

Short version: **almost nothing is stored in this repository.** When you open a page or a
map layer, the terminal asks the original publisher for the data, keeps a copy on your
disk for a while, and shows you where it came from and when it was fetched. The only data
written into the code is a small hand-checked dataset (`server/data/curated.ts`), and every
fact in it says which source it came from and that it was checked in **June 2026**.

## The three kinds of data

| Kind | Example | How it gets updated | How you can tell |
|---|---|---|---|
| **Fetched when you look** | GDP, prices, yields, trade, forecasts, news | Downloaded the first time someone views it, then reused until it is "too old" (times below), then downloaded again | Every number shows its source and period; most show "retrieved … ago" |
| **Read in the background** | News, disaster alerts, travel advice, sanctions, tariffs, the calendar, leaders, wars, elections, the knowledge web | By background jobs, each at its source's own rhythm, from start-up on, whether or not anyone has a page open; a failed read is tried again within minutes | Labelled **community** (Wikidata/Wikipedia) or **official**; the Data page's **Sources** table shows when each last worked, last brought something new and runs next |
| **Hand-checked (curated)** | Government type, ministers, company HQs, IGO members, commodity producer rankings | Only changes when someone edits `server/data/curated.ts` | Labelled **curated**, with "Verified 2026-06" |

If a source is down, you see **the last copy that worked, marked as cached** — never a
made-up value. If there has never been a copy, the page says the data is unavailable.
Missing values are shown as "—" or "no data", never as 0.

## Source by source

| What you see | Source | Refreshed at most every | Terms |
|---|---|---|---|
| Country statistics (GDP, inflation, unemployment, debt, trade %, FDI, population…) | World Bank — World Development Indicators | 24 h (income groups: 7 days) | CC BY 4.0 |
| Exports/imports by product and partner; "who exports what" | UN Comtrade public API | 7 days | UN Comtrade terms (free tier, rate-limited) |
| IMF growth, inflation, unemployment, debt forecasts | IMF World Economic Outlook (DataMapper) | 24 h | Free reuse with attribution |
| Central-bank policy rates | Bank for International Settlements | 6 h | Free reuse with attribution |
| 10-year government bond yields | Daily: US Treasury, Bank of Canada, Japan MOF, Bank of England (par yields). Monthly: ECB convergence yields (all EU members), OECD via FRED (others) | 6–24 h | Free with attribution / OECD terms |
| Daily yield curves | US Treasury (its own files: `current.json` and one CSV a year, asked with their ETags — [details below](#rates-one-number-per-country)) · European Central Bank · Bank of England · Japan Ministry of Finance · Bank of Canada | 6 h | Public / free with attribution |
| Earthquakes on the map (magnitude 4.5+, past 7 days) | U.S. Geological Survey real-time GeoJSON feed. The feed changes every minute; recent magnitudes and locations are automatic solutions and are revised, and each dot says whether a seismologist has reviewed it. The impact alert is USGS PAGER's estimate of losses; the "ocean event" flag only says the quake was large and at sea, not that a tsunami happened. | 10 min | Public domain |
| Central banks: policy-rate moves day by day; hiking, holding or cutting (`CBANK`, the rate-cycle map layer, central banks' own profiles) | Bank for International Settlements, daily policy rates (WS_CBPOL) from 1 January three years back, and the last ten days of each series: the day each new rate took effect, as the BIS dates it — [details below](#central-banks) | Checked every 3 hours by a background job: the BIS is asked whether it has released anything since (it publishes about weekly), and only a new release is downloaded; *Sources* on the Data page shows when it last refreshed | Free reuse with attribution |
| Year-on-year consumer price inflation for real policy rates (`CBANK`, the real-rate map layer) | IMF CPI dataset through the IMF's SDMX API (dataflow `IMF.STA:CPI`, no key): the national CPI each month, the HICP where that is all the IMF has, quarterly for New Zealand; about 170 economies, the last 13 months. Cross-checked with the BIS long consumer-price series (WS_LONG_CPI, year-on-year change), which also stands in, marked, where the IMF has nothing from the last six months. The real rate is the terminal's own calculation | Checked once a day the same way (monthly figures) | IMF terms for statistical data: free reuse with attribution, figures unaltered · BIS: free reuse with attribution |
| Traders' bets on the next central-bank decision (the Fed, the Bank of England, the Bank of Japan; the ECB above the floor) | Kalshi public API, decision series `KXFEDDECISION`, `KXCBDECISIONENGLAND`, `KXCBDECISIONJAPAN` and `KXCBDECISIONEU` (no key); shown only with 25,000 contracts traded or more and when the market settles on the bank's next meeting in the calendar | Every 3 hours, about 15 minutes after a market settles, and every 15 minutes while a page is open | Public market data; prices are traders' bets, not forecasts |
| Ships through the 28 sea chokepoints, by vessel type; port calls and cargo at each country's ports; the chokepoint points and the port-calls layer on the map | IMF PortWatch (with Kpler and the UN Global Platform), read from its public ArcGIS layers. Ships are counted from their AIS signals; PortWatch updates the counts weekly (Tuesdays), 2–8 days behind, and revises earlier days. 7-day averages, changes on a year earlier and on the same days of 2022–23, the last full year's average and port totals are the terminal's own calculations — [details below](#shipping-lanes-and-ports) | checked hourly (edit date); counts read again when PortWatch updates them, 2022–23 when it revises them | IMF terms of use; cite "Sources: Kpler; UN Global Platform; IMF PortWatch (portwatch.imf.org)"; questions about commercial redistribution go to the IMF |
| Disruptions at ports and chokepoints (the shipping page, profiles, alerts) | IMF PortWatch disruption register (with GDACS): events, alert levels and dates as the register gives them. It is edited when PortWatch sees fit, so it can lag behind GDACS; the page says when it was last edited | checked hourly (edit date) | IMF terms of use; cite "Sources: GDACS; IMF PortWatch" |
| Disaster alerts: earthquakes, tropical cyclones, floods, volcanoes, droughts and forest fires with a Green, Orange or Red level (page `/hazards`, map points and country layer, country profiles, alerts) | GDACS, the Global Disaster Alert and Coordination System (European Commission Joint Research Centre and UN OCHA): its event search and RSS feeds — [details below](#disaster-alerts) | 15 min (the 90-day list of Green alerts: in ten-day blocks, recent ones daily, older ones weekly) | © European Union, CC BY 4.0, credit GDACS; provided as is: automated estimates, not official warnings |
| Disease outbreak notices: the disease, the countries named, WHO's date and link (HAZ page, map layer, country profiles, alerts) | World Health Organization, Disease Outbreak News API (`www.who.int/api/news/diseaseoutbreaknews`, titles, dates, numbers and links only) — [details below](#disease-outbreak-notices-who) | 3 h (WHO's own last-edited field; the list is downloaded only when it changed) | © WHO; only titles, dates, numbers and links are kept, never the notices' texts; cite “World Health Organization, Disease Outbreak News” |
| Public health emergencies of international concern in force (HAZ page; importance of outbreak alerts) | Kept by hand from WHO's statements (checked 2 Dec 2026), confirmed against WHO's page of IHR Emergency Committees (the committees it lists as ongoing) and compared with the titles of WHO's news and, for a newer Emergency Committee statement or other WHO news about the disease, the Director-General's determination it reports | 6 h | © WHO; only titles, dates, links, committee names and whether a statement says the emergency continues or ended are kept |
| Satellite damage mapping activations (linked from disaster alerts and profiles) | Copernicus Emergency Management Service, On-Demand (Rapid) Mapping API (European Commission Joint Research Centre) | 1 h | Free, full and open access (Regulation (EU) 2021/696), cited as its guidelines ask |
| Travel advice — United States (WARN, map layer, profiles) | U.S. Department of State travel advisories API: each advisory's level (1–4) and words, its date, and any higher level it states for some areas. The country is read from each advisory's address: its Category field holds the State Department's own codes, not ISO (DA is Denmark, CH China). | 6 h | Public domain |
| Travel advice — Canada | Government of Canada travel advice and advisories (open data): the risk level, whether regional advisories apply (their levels are not in the feed), the date and what changed. | 6 h | Open Government Licence – Canada |
| Travel advice — United Kingdom | FCDO foreign travel advice through the GOV.UK Content API: the index lists every country with its last update, and a country's document (its alert status) is read again only when that time changed. | 6 h (index); a country only when it changed | Open Government Licence v3.0 |
| Travel advice — Germany (off unless `TRAVEL_ADVICE_GERMANY=1`) | Auswärtiges Amt open-data interface: its travel warning (Reisewarnung) and partial travel warning (Teilreisewarnung) flags, shown in German with an English gloss. | 6 h | The Office's terms: each user writes to it and accepts them first; shown complete, current and marked as the Office's |
| Reported unrest by country and month (`COUP`, map layer, country profiles) | IMF Reported Social Unrest Index through the IMF's SDMX API (dataflow `IMF.WHD:RSUI`, no key): each country's index and the months the IMF codes as major unrest, about 130 countries. It counts press reports, not events, and runs about three months behind ([details below](#unrest-and-coups)). | 24 h | IMF terms for statistical data: free reuse with attribution, figures unaltered; commercial reuse by request to the IMF |
| Coup attempts since 1950, successful and failed (`COUP`, map layer, profiles, alerts) | Powell & Thyne, *Global Instances of Coups*: the newest CSV linked from the authors' dataset page (the file name changes with each version, so the page is read first) | 7 days | Free download, no licence stated; cite Powell & Thyne (2011) |
| Leaders and tenure: who held each country's top offices when, acting holders, how terms ended, leaders leaving office ([details below](#leaders-and-tenure)) | Wikidata: head of state (P35) and head of government (P6) statements on each country's item, current and ended, with start (P580) and end (P582) dates and their precision; each term's office name from the holder's own positions held (P39). Time in office is the terminal's own calculation from those dates. Whose term ends within 12 months also uses the election calendar above (Wikipedia) | Every 12 h, a background job (*Sources* on the Data page shows when it last refreshed) | CC0; community-edited, so verify with an official source |
| Governance estimates: voice and accountability, political stability, government effectiveness, regulatory quality, rule of law, control of corruption, each with its standard error (`RISK`, the Governance map group, country profiles) | World Bank Worldwide Governance Indicators through the World Bank API (source 3): every economy's latest estimate and the one five years before. Perception-based estimates combining many surveys and expert assessments, each with a margin of error ([details below](#country-risk-inputs)) | The edition date is checked every 6 h by a background job, and the figures are downloaded after a new edition (and weekly); *Sources* on the Data page shows when it last refreshed | CC BY 4.0 |
| Electoral democracy index (`RISK`, the Governance map group, country profiles) | V-Dem (Varieties of Democracy) Electoral Democracy Index as Our World in Data's grapher chart publishes it (CSV and metadata, no key), with V-Dem's version as OWID states it. The chart carries the central estimate only, without V-Dem's interval | The update date is checked every 6 h by the same job, and the figures are downloaded after a new update (and weekly) | V-Dem's data: CC BY-SA 4.0, share-alike (what is built from them is shared under the same licence); Our World in Data's processing: CC BY 4.0. Cited as "V-Dem (year) – processed by Our World in Data" |
| Fed projections (FOMC medians) | Federal Reserve, via FRED | 24 h | Public domain |
| Company financials (US filers) | SEC EDGAR | 24 h | Public domain |
| Share prices, FX, commodity futures, fed funds futures | Yahoo Finance (unofficial endpoints) | 5–15 min | **Personal use only** — see below |
| Analyst consensus (targets, ratings, estimates) | Yahoo Finance | 6 h | **Personal use only** |
| Headlines for one profile | Google News RSS (fallback: GDELT) | 1–2 h | **Personal feed-reader use**; links go to the publisher |
| Trusted news feeds (newsroom, profile news, signals, "In the news" map layer) | Publishers' own RSS feeds, official press-release feeds, and wire headlines via Google News site searches — [details below](#trusted-news) | 30 min | Headlines and links only, for personal feed-reader use; each article stays with its publisher |
| Members of Congress | `unitedstates/congress-legislators` | 24 h | Public domain (CC0) |
| Mayors / city heads of government (capitals, US cities over 250k, curated cities) | Wikidata | 24 h | CC0 |
| Election results, candidates, turnout; party ideology; candidates' policy positions | Wikipedia election, party and "Political positions of …" articles | 30 min near polling day, otherwise 12 h; policies 7 days | CC BY-SA 4.0 |
| US governor, Senate and big-city mayoral elections; mayoral elections in curated world cities | Wikipedia election articles | 12 h | CC BY-SA 4.0 |
| Election odds | Polymarket (Gamma API) and Kalshi (public API) | 15 min | Public market data; prices are bets, not polls or forecasts |
| Heads of state/government, US governors, their parties | Wikidata | 24 h | CC0 |
| Ongoing wars and conflicts, deaths by year | Wikipedia "List of ongoing armed conflicts" (which cites ACLED and UCDP) | 12 h | CC BY-SA 4.0 |
| Sides of each war (states, armed groups, supporters, former participants) and the wars inside each listed conflict | The infobox in the opening section of each war's own Wikipedia article (about 200 articles; revision numbers checked 50 to a request, only edited articles read again, 20 to a request) | 3 h | CC BY-SA 4.0 |
| National elections (this year and next) | Wikipedia "national electoral calendar" pages | 12 h | CC BY-SA 4.0 |
| Economic & IGO calendar — US release dates | BLS release calendar (iCalendar); with `FRED_API_KEY`, the FRED release calendar | 6 h | Public domain / FRED terms |
| Central-bank decision dates, summits, assemblies and votes | Fed, ECB, Bank of England, Bank of Japan, Bank of Canada schedules; UN, EU, G20, IMF and World Bank, APEC, ASEAN, OPEC+ announcements — entered by hand, checked against several sources where there are several (a date from a single source is labelled "to verify") | Edited in `server/econCalendar.ts`; meetings are added once their dates are announced | Official publications |
| Release results | FRED (BLS, BEA, Census series) · Eurostat HICP · BIS policy rates | 15 min after an event | Public domain / free with attribution |
| Sanctions | US OFAC SDN list · UN Security Council consolidated list · EU financial sanctions file · UK Sanctions List (FCDO) | Checked every 6 h by a background job; *Sources* on the Data page shows when it last refreshed | Public domain · UN terms of use (personal, non-commercial use; no redistribution, compilation or derivative works without permission: [un.org/en/about-us/terms-of-use](https://www.un.org/en/about-us/terms-of-use)) · EU reuse · OGL v3 |
| US tariff actions | Federal Register API (proclamations, executive orders, USTR, Commerce, CBP) | Checked every 6 h by a background job; *Sources* on the Data page shows when it last refreshed | Public domain |
| Policy deadlines — EU sanctions regimes: full names, measures, legal acts, last amendment and expiry dates (`DUE`, the calendar, the sanctions sections) | EU Sanctions Map API (`www.sanctionsmap.eu/api/v1/regime`, no key). Expiry dates are midnight in Brussels and are read in Brussels time. A regime whose programme code another shares: its own record (`…/regime/<id>`), for its asset-freeze entries | 24 h, by a background job; a regime's record again only when it is amended | Free reuse with acknowledgement (Commission Decision 2011/833/EU); only the Official Journal of the EU is legally binding |
| Policy deadlines — EU dates more than 18 months ahead, confirmed in the Official Journal (`DUE`) | Publications Office of the EU, Cellar (`publications.europa.eu`, no key): one SPARQL query for the acts amending the regime's Council Decision, then their texts in XHTML. EUR-Lex is never read | Once per far date (again only if the Journal did not confirm it and the regime is amended since); one request a second; a text read before costs a 304 | Free reuse with acknowledgement (Commission Decision 2011/833/EU) |
| Policy deadlines — US national emergencies' anniversaries (`DUE`) | Federal Register API (no key): the President's "Continuation of the National Emergency" (or "Emergencies") notices and the executive orders and proclamations declaring a national emergency, since January two years back; near an anniversary with no notice tied, a search of the notices by the act's number | 24 h, by a background job | Public domain |
| Policy deadlines — UN Security Council mandates and sanctions renewals (`DUE`) | UN Digital Library, Security Council voting data (`digitallibrary.un.org`, MARCXML, no key): each resolution's title, symbol, subjects and vote date, this year's and last year's | 24 h, by a background job | UN terms of use: personal, non-commercial use; no redistribution, compilation or derivative works without permission ([un.org/en/about-us/terms-of-use](https://www.un.org/en/about-us/terms-of-use)) |
| US duties by country of origin | US Census Bureau international trade API (calculated duties, imports for consumption) | Checked every 6 h by a background job; *Sources* on the Data page shows when it last refreshed; needs a free `CENSUS_API_KEY` | Public domain |
| Tariffs each country applies | World Bank WDI (UNCTAD TRAINS / WTO) | When a page asks (a copy is kept a day) | CC BY 4.0 |
| US federal debt, interest, average rates | US Treasury Fiscal Data (Debt to the Penny, interest expense, average interest rates) | Checked every 6 h by a background job; *Sources* on the Data page shows when it last refreshed | Public domain |
| US monthly receipts, outlays, deficit | Monthly Treasury Statement, via FRED | Checked every 6 h by a background job; *Sources* on the Data page shows when it last refreshed | Public domain |
| General-government revenue, spending, balances | IMF World Economic Outlook and Fiscal Monitor (DataMapper) | When a page asks (a copy is kept a day) | Free reuse with attribution |
| Spending by function (EU and EFTA) | Eurostat `gov_10a_exp` (COFOG) | When a page asks (a copy is kept a week) | Free reuse with attribution |
| Crude-oil stocks by country | JODI-Oil World Database | Checked every 12 h by a background job; *Sources* on the Data page shows when it last refreshed | Free reuse with attribution |
| US Strategic Petroleum Reserve (weekly) | EIA (with `EIA_API_KEY`), otherwise the same series via FRED | When a page asks (a copy is kept 12–24 h) | Public domain |
| Grain stocks (wheat, corn, rice) | USDA Foreign Agricultural Service, PSD | 7 days | Public domain |
| European gas storage | GIE AGSI+ (needs a free `AGSI_API_KEY`) | 6 h | Free with registration |
| FX and gold reserves | World Bank (IMF International Financial Statistics) | 24 h | CC BY 4.0 |
| How countries hold strategic oil reserves | Official pages (U.S. DOE, JOGMEC, ISPRL, EBV, IEA, EUR-Lex) — entered by hand | Edited in `server/reserves.ts` | Official publications |
| Bilateral trade (all partners; one pair, both sides' reports) | UN Comtrade public API | 7 days | UN Comtrade terms |
| Country names, codes, capitals, currencies, borders | `world-countries` package | Fixed (updates with the package) | ODbL 1.0 |
| Map shapes | Natural Earth (`world-atlas`), US Census (`us-atlas`) | Fixed | Public domain |

The full list with links is in the app (every profile has a **Sources** section) and in
`server/data/curated.ts` (`SOURCES`).

## Trusted news

<a id="trusted-news"></a>Every 30 minutes the terminal reads 67 news feeds and keeps the
headlines for 14 days (`data/news/store.json`). It stores the headline, a short summary
where the feed provides one, the outlet, the time and the link — never the article.

**Which feeds.** Publishers' own RSS: BBC (world, business), The Guardian (world, business),
The New York Times (world, business), NPR, Deutsche Welle (world, business), France 24,
Al Jazeera, CNBC (world, economy), CBC, ABC (Australia), MarketWatch, Politico (US, Europe),
Axios, South China Morning Post (world, China), The Japan Times, The Hindu (international,
business), The Straits Times, CNA, Yonhap, Le Monde (English), Der Spiegel International,
Euronews, The Kyiv Independent, The Times of Israel, Foreign Policy, The Diplomat and Defense
News. Subscription outlets' own feeds (headline and summary): The Wall Street Journal (world,
markets, business, technology), Financial Times (world, markets, companies), The Economist
(finance and economics, international, business), Bloomberg (markets, politics, economics),
Nikkei Asia and The Washington Post. Official sources: Federal Reserve, European Central Bank,
Bank of England, Bank of Japan, Reserve Bank of Australia, IMF, UN News, SEC, WTO, the White
House, the Council of the EU and NATO. Reuters and the Associated Press publish no open feed,
so their headlines come from Google News searches limited to their sites; the same searches
also cover Bloomberg, the Financial Times and The Wall Street Journal. The full list, with each
feed's address, is `FEEDS` in `server/newsroom.ts`. The Data page shows whether each feed
worked on the last run, and why not.

**Outlet tiers.** Every headline anywhere in the terminal is labelled with what kind of
outlet published it (the full list is in `shared/newsSources.ts` and on the Data page):

| Tier | Meaning |
|---|---|
| official | A government, central bank, regulator or international organisation (also any .gov, .gov.uk, .gouv.fr… site) |
| wire | News agencies whose copy others republish: Reuters, AP, AFP, Bloomberg, dpa, Kyodo, Yonhap… |
| public broadcaster | BBC, NPR, PBS, DW, France 24, CBC, ABC Australia, NHK… |
| major outlet | Established papers and broadcasters with public corrections policies |
| specialist | Specialist or regional outlets with an editorial track record in their field |
| state media | Government-controlled outlets (Xinhua, TASS, RT, Press TV…): a government's stated position, not independent reporting |
| unrated | Anything not in the list — shown, but check the original |

Tiers describe the kind of outlet, not its politics. "Trusted" means the first five.

**Stories and corroboration.** Headlines from different outlets about the same event (most
content words shared, within 72 hours) are grouped into one story. "✓ 3 trusted outlets"
means three *different* trusted outlets carried it.

**Linking to profiles.** Headlines are linked to the countries, US states, organisations,
companies, parties, people and commodities they name. To avoid false matches: names that are
also everyday words (Apple, Shell, Labour, gold, oil) only count with supporting context
(business, political or market words); places with the same name (Georgia, Congo) are told
apart by the other names in the headline, or not linked at all; "Beijing", "the Kremlin" or
"Downing Street" count as their country; sitting heads of state and government are also
matched by surname ("Trump and Xi meet").

**Signals: news that updates profiles.** When trusted headlines say someone was appointed
(CEO, chair, prime minister, president, finance minister), is leaving, or won an election,
the terminal compares that with its records:

- **Reported by two or more independent trusted outlets, or by an official source, and not
  what the record shows** → the profile gets a **reported** fact (dashed label) naming the
  outlets and the date, and the person the record still lists gets a warning. For an
  election that has just taken place, the reported winner is added to the election.
- **One outlet only** → listed in the newsroom's signals panel as "single source"; nothing
  on the profile changes.
- **Matches the record** → nothing to do.

Headlines never close a term, delete a relationship or replace a curated fact. They tell
you where to look; the official source settles it.

## Elections

**Results.** Each election links to its Wikipedia article. The terminal reads the article's
results box — candidates, parties, votes, percentages, seats, turnout and who holds the office
afterwards — every 30 minutes from ten days before polling day to two days after, and every 12
hours otherwise. Until the article names a winner the election shows **counting** (with the
current leader, if the article lists one); the terminal never declares a winner itself. When
trusted news outlets also report a winner, the profile shows whether the two agree (✓) or not
(⚠, also listed in the consistency audit). Official results come from each country's
electoral authority.

**Candidates and policies.** Candidates link to their profiles (created if missing). For each
one the profile shows their party's ideology and left–right position as stated on the party's
Wikipedia page, and a summary of their policy positions from the "Political positions of …"
article — or, if there is none, the "Political positions" / "Platform" section of their own
article — with a link to the full text and its sources.

**Prediction markets.** Open election markets on Polymarket and Kalshi are matched to an
election by place (country, US state or city), office (president, legislature, governor,
mayor, Senate), year and timing, then to candidates by surname or party. A market about a
different office, year or place is never attached. The profile lists every matched market
and combines them into one market-implied chance per candidate (weighted by trading volume).
Markets with less than $25,000 traded are marked **thin**. These prices are what traders pay
for "this candidate wins" — useful as a live read of expectations, not a poll, and not a
forecast by the terminal. An odds change is recorded only against odds read from the same
platforms: when Kalshi lists a race later (or a market closes), the combined price shifts with
the weights, so the reference is taken again without an alert. After a start the odds wait for
the first reading of the market lists.
The same holds when the elections are read again and a party's outcome is matched to its leader
(the leader's price then takes in the party's): a price is compared only with one made of the same
market outcomes.

**Local politics.** Mayors (or a city's head of government, e.g. the Governor of Tokyo) come
from Wikidata for every national capital, every US city over 250,000 people and every curated
city; cities the terminal didn't know are added to the map. State profiles list their cities'
mayors, governor, Congress delegation and state and city elections; country profiles list
their capital's and other cities' leaders. Curated mayors are compared with Wikidata the same
way as national leaders.

## The knowledge web

The terminal is one connected graph, built mostly from live sources rather than lists in the
code. Each **connector** (listed on the Data page with what it adds and when it last ran):

| Connector | Source | Adds | Refresh |
|---|---|---|---|
| Countries | Wikidata | Wikidata ids, names in 11 languages (so other sources' spellings match), currency, form of government | 3 days |
| Organizations & memberships | Wikidata | Every organization 3+ countries belong to: members with join/leave dates, seat, leader | 2 days |
| Central banks | Wikidata | Each country's central bank (the ECB for the euro area) and its governor | 3 days |
| Capitals & big cities | Wikidata | Every capital and city of 1M+ people, with population (the largest figure recorded, with its date, or "year not stated") and location | 7 days |
| Listed companies | Wikidata | Companies known in 25+ Wikipedia languages: tickers → live quotes, head office, industry, parent, CEO and chair | 3 days |
| Trade web | UN Comtrade | Goods trade between the 40 largest economies (by IMF GDP) and their top 30 partners, as each reports it | checked weekly (see *Sources*) |
| Sanctions web | OFAC, EU, UK, UN lists | Imposer → country, for programmes aimed at the country | with the lists |
| News web | Trusted outlets | Entities named together in 2+ trusted stories in the last 7 days | 30 min |
| Economy weights | IMF WEO (World Bank fallback) | Share of world GDP — calendar importance and node size | daily |
| Indicator catalog | World Bank, IMF | ~1,700 searchable series for maps and charts | checked every 3 days (see *Sources*) |

**How sources are combined.** Records are matched by Wikidata id, then by exact name, ticker
or country code — never by guesswork. When a live source reports a link the hand-checked data
already has, the link shows **✓ 2 sources**; when it disagrees (another end date, a different
CEO), the link is marked **⚠** and the disagreement is listed in the audit — neither side is
silently overwritten. Wikidata is community-maintained: links from it are labelled with their
source on hover.

**Dates ahead and end dates.** A membership or an organization's leader that Wikidata lists
ahead of its start is linked on its start day, and announced once, dated by the source; the
connector runs again a few minutes after midnight UTC on such a day. A term's end date is read as
its first day out of office, for Wikidata's statements and the hand-checked rows alike: a term
recorded as ending on 31 December shows no holder on that day unless the successor's term starts
then. When the hand-checked link has ended and Wikidata still lists the holder as current, the
audit lists the disagreement until Wikidata catches up.

**Still entered by hand.** Central-bank meeting dates and summit dates (no open
machine-readable source), the trust tier of each news outlet (an editorial judgement), which
end of a featured map layer is "better", Yahoo Finance's symbol suffix for each exchange, and
the June 2026 verified overlay. The audit warns when a schedule runs out or live data
disagrees.

## Paid publishers (WSJ, FT, Bloomberg…)

The terminal reads only what publishers offer openly: their **official RSS feeds**
(headline, summary, link). It never logs in to a publisher, never asks for or stores a
password, and never downloads article text — publishers' terms forbid automated access to
subscriber pages and the articles are copyrighted. If you subscribe, tick the outlet under
**Settings → News subscriptions**: its stories get a direct link that opens on the
publisher's site in your browser, where your own login applies, and the newsroom can show
only your subscriptions.

## Alerts: what changed

Every live loader records **changes** into one feed (`server/changes.ts`): corroborated news
(two or more trusted outlets, or one official source), new heads of state or government and
governors, election results, conflict intensity, price/FX/yield moves past fixed thresholds,
policy-rate decisions, data-release results, upcoming high-importance events, new sanctions
designations, US tariff actions and month-on-month jumps in a big partner's effective US
tariff, and the US federal debt passing another trillion. A loader's **first run is a
silent baseline**, so starting the app never floods the inbox. Each change has an importance
(1–10), a source and the entities it concerns; alert rules match on entities, places (and
everything inside them), kinds and importance.

## Economic & IGO calendar

Dates come with a label saying how sure they are: **official** (fetched from an official
calendar, or a published schedule entered by hand), **official rule** (e.g. China's loan
prime rate on the 20th), or **≈ usual timing** (the agency's habit — e.g. UK CPI on a
Wednesday mid-month — shown until the real date is published). US releases missing from the
live calendars (BLS covers only its own releases) are shown at usual timing unless
`FRED_API_KEY` is set. Importance = base for the kind of event + how much that economy
matters worldwide + context, kept within 1–10, with every reason listed. Results are posted
from FRED, Eurostat and the BIS within about 15 minutes of appearing there; other releases
(UK, Japanese and Canadian inflation, for example) are listed without a result, and the
calendar says the terminal does not read it rather than that it is not published. A
result's previous figure ("prev.") comes from the same download, so it is the figure as
revised, not as first published. Consensus forecasts are licensed data and are not shown.
Summits, assemblies and votes are entered by hand from the organisers' own announcements
(the European Council's planning notes, the European Parliament's calendar, the UN climate
secretariat, the host government…) and only once a date is announced: a meeting whose date
is not out yet is added when it is, and the Data page warns 60 days before the list runs
out. Meanwhile a date found in Wikidata is shown, labelled as such.

Each calendar the terminal reads is one background job, listed in the Data page's Sources table
with its rhythm. A calendar that is no longer extended shows there as **frozen**, and an alert
says so once ("Calendar not extended"): a calendar that normally lists dates months ahead when
its dates reach less far than usual; a calendar published once a year (the BLS's iCalendar,
China's NBS calendar, the European Parliament's sittings) only when its last date passed more
than 40 days ago and no new calendar is listed. Their next year's dates come out between
mid-December and early January, sometimes after the last date of the old calendar, so a quiet
December is not an alarm; until then the job's detail says how many days ago the last date
passed. The NBS calendar is read weekly, and daily in December and January.

## Sanctions and tariffs

The four consolidated lists are read in full. A listing is **connected** to a country by
nationality, citizenship or address (place of birth, passports and a ship's flag are left
out); a **country programme** is one named after the country (US "IRAN", EU "RUS", UK
"Russia", UN "DPRK"; the US and EU Ukraine-related regimes count as aimed at Russia).
Everything else (terrorism, cyber, human rights, narcotics) is shown as individual listings.
New entries since the last load become alerts. Name matches with people and companies in the
app are labelled as name matches only.

US tariffs are shown three ways: **actions** (Federal Register documents naming a country;
anti-dumping and countervailing-duty notices counted separately), the **rate actually
charged** (calculated duties ÷ value of imports for consumption, by country of origin, for
the latest month, year to date, the month before and a year earlier), and every country's
own **average applied tariff** (World Bank, with a lag).

## Budgets and reserves

General-government figures (all levels of government) come from the IMF; the current year
and later are **projections** and are marked as such. Net interest is derived as primary
balance minus overall balance. Central-government figures (World Bank) and EU spending by
function (Eurostat) are labelled with their own coverage. Oil stocks are what each
government reports to JODI (China does not report stocks); days of cover = crude stocks ÷
refinery intake. Grain stocks are USDA's current-year projections.

## Rates: one number per country

The 10-year yield on the map, on the Markets page and on a country's profile is now always
the same figure, from one resolver: a **daily close** where an official daily series exists
(US Treasury par yield, Bank of Canada benchmark, Japan MOF, Bank of England par yield);
otherwise the **monthly average** from the ECB (EU members, including Bulgaria, Croatia,
Cyprus, Malta and Romania) or the OECD. Each value shows its date and whether it is daily or
monthly. Monthly values more than 4 months old, daily values more than 14 days old and policy
rates last reported more than 120 days ago are marked **stale** and left off the map. World
Bank "latest available" map layers leave out countries whose latest figure is more than six
years old. Central-government debt (World Bank) and general-government debt (IMF) are labelled
as such — they measure different things and are no longer both called "Govt debt".

The daily closes are checked within the hour by the market watch. **US Treasury:** the
terminal reads the Treasury's own files, as its TextView page does. `current.json`, the latest
close (under 1 KB), is read every round and used only when it says it is complete and is the
par curve's. The year's archive, `par-yield-curve-rates-<year>.csv`, is asked when
`current.json` has a new close or the copy held ends before it, and at least once a day; last
year's archive weekly (daily in January). Each request carries the copy's ETag and
Last-Modified, so most rounds are one request answered "not modified". The year is the
close's own, never the clock's. In January, until the Treasury posts the new year's archive,
its 404 means "not published yet": January's closes come from the current-month CSV, used only
when it ends at the latest close, and the curve says so. From February a missing archive is a
failure. Any file that fails (an error, or a copy served instead) makes the curve not current,
and the file is named. The Treasury moved these paths twice in one week: after a 404 its
TextView page is read, at most once a day, for where the files are now (its
`data-dfu-textview-api-base` and `-chart-base`), and the file is asked there once.
**Bank of England:** the market watch asks the Bank's database for the 10-year par yield alone
(IUDMNPY) over the last 14 days, about 200 bytes, and merges it with the whole curve (six
series over 380 days, read every 6 hours for the pages). Both requests go out under the
terminal's own name. If the database answers with its "Access denied" page (it did once on
2 Dec 2026; the same request worked 12 minutes later), the refusal is named, the curve is not
current, and the whole curve's closes are used until the next round.

## Shipping lanes and ports

IMF PortWatch counts ships from their AIS transponder signals as they pass the 28 sea
chokepoints it tracks and as they call at about 2,000 ports. The terminal reads five of its
public ArcGIS layers by name (daily chokepoint transits, the chokepoint list, daily port
activity, the port list, the disruption register). Every hour it asks each layer when it was last
edited (about 10 KB) and fetches the counts again only when PortWatch has edited them (weekly, on
Tuesdays); it stores nothing from PortWatch in its code. A layer that disappears or refuses a query
is a failure on the Data page, and so is an answer with no rows or far fewer than asked for: the last good copy stays in use, labelled with its date, the job asks
again within minutes, and it never switches to another layer by itself (as when Daily_Chokepoints_Data
refused every query for some days in late November 2026).

- **Ships a day** is the average of PortWatch's daily counts over the 7 days to the latest date
  it has published. **A year earlier** is the same calendar days one year before; the change is
  in percent. The **daily average of the last full calendar year** before the latest day is the
  longer baseline (worked out from the data, so it moves on in January). A window with a day
  missing has no average, and a missing year-earlier window shows "no comparison", never a change
  from zero.
- **On 2022–23** compares the same 7 days with a fixed period: **2022–23, before the Red Sea and
  Hormuz disruptions**. A year earlier drifts into a long disruption (Hormuz has carried about 3
  ships a day since March 2026, so from March 2027 a year earlier will be collapsed too), and so
  does a recent year's average; 2022 and 2023 are the last two full years before the Red Sea
  attacks (from November 2023) and the closure of Hormuz. Each of the 7 calendar days is matched
  with the same calendar day of 2022 and of 2023, and the 14 counts are averaged, in total and by
  vessel type. 29 February has no match in those years and is left out (the week's other days are
  averaged); a matched day without a count leaves the week without a 2022–23 level, never a guess.
  The counts come from PortWatch's own statistics queries (sums by chokepoint and calendar day, two
  requests), are checked after each weekly update (one request: their totals by chokepoint) and
  read again only when PortWatch has revised them; a revision is reported on the Data page.
- **Below its 2022–23 level since**: the first day of the current unbroken run of days whose 7-day
  average stayed 15% or more below the 2022–23 level of the same 7 calendar days, judged on the
  percentage as written (like the colours). A day without a full count ends the run, and nothing
  is shown when the last 7 days are not that far below. Where the run began before the daily
  counts the terminal holds (Suez and Bab el-Mandeb, since the turn of 2024), it reads those
  chokepoints' older daily totals, from a week before 2023 (a fall still going on cannot cover the
  same days of both 2022 and 2023).
  The one-year chart is the 7-day moving average by vessel type (tankers, container ships, dry
  bulk, general cargo, ro-ro). All of these are the terminal's own calculations from
  PortWatch's counts, and recent days can change when PortWatch revises them. A ship with its
  AIS transponder switched off is not counted.
- **Map colours**: against 2022–23 by default, or against a year earlier on the legend's switch
  (the legend names the comparison): down by half or more, down 15–50%, within 15%, up 15% or
  more, or no comparison, judged on the change as it is written (−14.8% is written −15% and
  coloured as a fall of 15% or more). Falls are warm colours and rises cool ones, and each label says the
  change in words. Where fewer than 5 ships a day passed a year earlier, a few ships either way
  swing the percentage (or under 5 in the same days of 2022–23), and the dot and the table say so.
- **Disruption context** comes only from PortWatch's register, in its own words: event name,
  type, alert level, dates, the countries it gives and the ports it affects (named from
  PortWatch's port list, or counted if that list is unavailable). The terminal does not explain
  a fall itself.
- **Alerts**: a shipping alert is recorded when a chokepoint's average over a week (Monday to
  Sunday) falls 30% or more below the same days a year earlier for the first time after four
  weeks that were not, and once more if that fall deepens to half or more, at chokepoints that
  had at least 5 ships a day a year earlier. A second rule catches what a year earlier cannot
  show, such as a fresh collapse after a partial recovery when the same weeks a year earlier had
  already collapsed (Hormuz from March 2027): at a chokepoint already 30% or more below its
  2022–23 level (in the four weeks before, or in the same days a year earlier), a week's average
  30% or more below the average of the four weeks before it, after four weeks that were not, with
  at least 5 ships a day in those four weeks; once more if a later week has half that level or
  less. One event gives one alert: neither rule reports a fall that begins while the other is
  following one at that chokepoint (for up to 12 weeks), and when both begin in the same week the
  year-earlier rule reports it. Replayed day by day over PortWatch's history from July 2020 to
  November 2026, the year-earlier rule recorded 101 alerts and the second rule 10 (six at Kerch,
  one of them a deepening step; one each at Hormuz, Bab el-Mandeb, Mindoro and Balabac), and no
  event was alerted by both.
  PortWatch names no countries for its chokepoints, so the terminal works out the countries on
  each chokepoint's shores from PortWatch's position and the Natural Earth borders (every
  non-landlocked country within 100 km, or the nearest other shore within 200 km), and files the
  alert under them; the detail says so. After the terminal was off, the weeks it did not evaluate
  are caught up (up to 12 weeks), marked as found late. New events in PortWatch's disruption
  register (closures, strikes, conflicts, and Red alerts at ports) and their end dates are
  recorded too, for the countries of the ports and chokepoints they name.
- **Ports**: a country's ports are ranked by PortWatch's shares of its seaborne imports and
  exports (the average of the two); the layer does not state the period the shares cover.
  Port calls and cargo tonnes (PortWatch's estimates) are summed over the last 28 days and the
  same days a year earlier; a port missing a day in either window is left out of the totals,
  and the card says how many were. Landlocked countries, and countries with no ports in
  PortWatch's list, say so.
- **Port calls on the map** compare the last 28 days with the same days a year earlier for
  each country. Countries with fewer than 30 calls a year earlier, or without every day for the
  same ports in both periods, are left blank with the reason.

## Disaster alerts

GDACS (the Global Disaster Alert and Coordination System, run by the European Commission's Joint
Research Centre and the UN Office for the Coordination of Humanitarian Affairs) gives each
sudden-onset event an alert level from computer models run minutes to hours after it starts:
**Green** (low expected humanitarian impact), **Orange** (medium) or **Red** (high). GDACS updates
an event in "episodes". The level shown is the highest GDACS has given the event, and the table
says when the latest update is lower ("Red at its peak, down to Green in the latest update").

- **What is listed.** Orange and Red alerts going on or ended in the past 30 days, and Green
  alerts while GDACS marks them current. Green forest-fire notices are left out everywhere: they
  are most of GDACS's feed (135 of 164 items on 28 November 2026) and minor. GDACS re-assesses
  droughts about every ten days and never marks them current, so a drought assessed in the last
  30 days counts as going on. A country's profile lists every alert of the last 90 days that
  named it.
- **Where it comes from.** GDACS's event search (`/gdacsapi/api/events/geteventlist/SEARCH`),
  fetched again every 15 minutes: Orange and Red alerts of the past 90 days, and the Green alerts
  going on now (earthquakes, cyclones, floods and volcanoes of the past 5 days, since GDACS keeps an
  earthquake current for about four days; droughts of the past 30 days, since they are re-assessed
  only about every ten days). The 90-day list of Green alerts, about 1,600 alerts or 16 pages, is
  searched in ten-day blocks that load one at a time and stay once loaded (recent blocks are
  searched again daily, older ones weekly), because a busy GDACS rarely answers 16 pages in a row;
  after a failed search the blocks wait a minute. The window always spans ten blocks, kept in ten
  places, so the stored copies do not pile up. A block whose copy was taken before its last days
  (the searches failed for days) does not count as complete. GDACS answers a search that finds
  nothing, and a page past the last, with "204 No Content": an empty list, not an error. GDACS's RSS
  feeds add what the search's list lacks, the people exposed (earthquakes: people in shaking of
  intensity VII or more on the Modified Mercalli scale; tropical cyclones: people in winds of
  120 km/h or more, and in tropical-storm winds), and stand in when the search does not answer.
  They are thinner: the feed of current events lists only the larger Green earthquakes (5 of the 46
  the search listed as current on 29 November 2026), and alerts that have ended are there only for
  Orange and Red earthquakes and for tropical cyclones; the page says so when the list comes from
  them. The search can take
  a minute or more when it is busy (on 28 November 2026 it answered after 60 seconds that its
  database was overloaded), so the feeds are read first, the last copy of the search is used while
  a fresh one loads, and the page says when the list comes from the feeds only or is more than 45
  minutes old.
- **Missing is missing.** The people exposed are shown only where GDACS gives the figure ("not
  given by GDACS" otherwise). Flood "population" lines mix deaths and displaced people and
  disagree with the event's own text, so they are not used. A country is coloured "No GDACS
  alert", and its profile says "GDACS issued no alerts for this country in the last 90 days", only
  when every list is in hand; otherwise it has no colour and the profile says what is missing.
  Neither ever means that nothing happened there.
- **Alerts.** A new Orange or Red alert, or an alert raised to a higher level, is a change of kind
  "Disaster alerts" (importance 8 for Red, 6 for Orange) filed under every country it names, so an
  alert rule on a country you follow picks it up. An alert that GDACS issued or changed more than
  three days before it first shows up here is listed but not announced, and neither are its later
  routine updates at the same level.
- **Satellite damage mapping.** Copernicus Emergency Management Service rapid-mapping activations
  (codes EMSR: maps of the damage made in the days after a disaster) of the past 90 days
  (`mapping.emergency.copernicus.eu/activations/api/activations/`, read in pages of 50 back to 90
  days) are shown for the countries they name. Risk-and-recovery activations (codes EMSN:
  preparedness studies and recovery assessments) are not damage mapping of an emergency and are
  left out. Copernicus does not name GDACS events, so an activation is shown beside a GDACS alert of
  the same kind of hazard in the same country when it came between two days before the event
  started and fourteen days after its last date, worded "at the time", not "of this event".
  Credited as the service's citation guidelines ask: "Copernicus Emergency Management Service
  On-Demand Mapping (© European Union, 2012–2026)" for the service, and for each activation a link
  written "[EMSR934] Earthquake in Los Santos, Panama" with "Copernicus Emergency Management Service
  (© 2026 European Union), EMSR934".
- **Terms.** GDACS's terms are a disclaimer, not a licence: its notifications are automatic, not
  reviewed by experts, may contain errors, come as is, and do not replace official warnings from
  national authorities. Content of the European Union may be reused under CC BY 4.0 with credit.
  The page, the profile section and the map legend say this in plain words.

## Disease outbreak notices (WHO)

The World Health Organization publishes a Disease Outbreak News notice when it has verified an
outbreak with the country concerned: about one a week (40 in 2025), on working days, often days or
weeks after the first reports. The terminal lists them on the HAZ page beside the disaster alerts,
on country profiles, on the map and in alerts, and never calls them live.

- **What is kept.** Each notice's title (and the title its page shows, when WHO set another), the
  date WHO shows on it, the time it went up on WHO's site, its number (2026-DON629) and its link. The
  summary, assessment, advice and other texts are WHO's and are not kept: the request
  (`$select=Id,DonId,UrlName,Title,OverrideTitle,UseOverrideTitle,PublicationDate,
  PublicationDateAndTime,LastModified`) does not even ask for them, and only those fields are stored
  whatever WHO sends. Windows use the date WHO shows: WHO re-publishes old notices now and then
  (1998DON236 went up again in 2024), and those are listed under their own date, never announced.
- **How it stays current.** Every 3 hours the job asks WHO's own "last edited" field first (how many
  notices there are and when one was last edited, under 1 KB; WHO's API sends no ETag or
  Last-Modified) and downloads the list only when that changed: every notice WHO dates within the
  last 400 days, 100 a page, read in full or not at all (WHO's own count must match). An empty,
  short or failed answer keeps the last good copy, labelled with its retrieval date, and is tried
  again within 5 minutes. If WHO's newest notice is more than 45 days old the source is shown as
  frozen (WHO's longest gap since 2025 was 37 days).
- **Countries from the title.** Titles name the places after a dash, a comma or "in": "Ebola disease
  caused by Bundibugyo virus- Democratic Republic of the Congo, Kenya and Nigeria", "… virus, Democratic
  Republic of the Congo & Uganda", "Human infection with avian influenza A(H5N1) ｰ India". Places
  are matched by the knowledge web's name index, with WHO's own spellings added ("La Réunion",
  "occupied Palestinian territory, including east Jerusalem", "Northern China" as China,
  "Northern Ireland" as the United Kingdom). A dash inside a disease ("Crimean-Congo", "SARS-CoV-2")
  or a country ("Timor-Leste") never splits a title. A notice about a region ("WHO African Region",
  "Region of the Americas"), the world ("Global situation") or several unnamed countries
  ("Multi-country") is listed under no country and says so; a place nothing matches is shown as
  written, never guessed. The title read is the one WHO's page shows: when WHO sets an override title
  its page shows that one, and for some notices only it names the place (2024-DON506's title field
  reads "Middle East Respiratory Syndrome Coronavirus", its page "… - Kingdom of Saudi Arabia"). All
  380 notices WHO dates since 2020 parse with no place left unmatched; 11 name no place at all.
  WHO's own country tags are not used: they file regional and global notices under Western Sahara or
  Kosovo, and add countries a notice does not name.
- **The terminal's grouping.** For the map's colours and the page's filter, diseases are grouped by
  the terminal (WHO does not): Ebola and other haemorrhagic fevers; polio; mpox; cholera;
  coronaviruses (MERS, COVID-19); influenza; dengue and other insect-borne (mosquitoes and biting
  midges: dengue, chikungunya, Zika, yellow fever, West Nile, Oropouche, malaria); other. The map
  colours each country named in a notice of the past 90 days by the group of its notices ("several"
  when they differ), always with the group's name beside the colour.
- **Missing is missing.** The list is complete for its 400 days (WHO's count is checked), so a
  country no notice named is coloured "Named in no notice", and its profile says "WHO published no
  outbreak notice naming <country> in the last year" (with the retrieval date when WHO has not
  answered since). It never means there was no outbreak there.
- **Emergencies of international concern.** The ones in force are a short list kept by hand from
  WHO's statements, checked on WHO's pages on 2 December 2026: the international spread of
  poliovirus (since 2014; WHO confirmed it continues on 12 November 2026) and the epidemic of Ebola
  disease caused by Bundibugyo virus in the Democratic Republic of the Congo (since 17 May 2026;
  confirmed on 25 November 2026). The mpox emergency ended on 5 September 2025. Every 6 hours the
  terminal reads WHO's page of IHR Emergency Committees
  (`www.who.int/teams/ihr/ihr-emergency-committees`), which lists a committee under "Ongoing
  emergency committees" for as long as its emergency is in force (on 2 December 2026: polio and
  Bundibugyo, exactly the two above). It is asked with the last reading's Last-Modified
  (If-Modified-Since): while the page is unchanged WHO answers 304 and nothing is downloaded, and
  only the committees' names and links are kept, never the page. A row whose committee the page lists is confirmed; a row it no
  longer lists is marked "to verify" (an end is never announced from that page alone); a committee it
  lists that the hand-kept list lacks is an audit warning; a page that fails, or no longer has that
  list, keeps the last reading and is tried again soon, and a row not confirmed for a month loses its
  importance 9 and gets an audit warning naming the day it was last confirmed. The terminal also
  reads the titles of WHO's news since its last check. A newer Emergency Committee
  statement about one of them is opened and the Director-General's determination it reports
  ("continues to constitute", "no longer constitutes") is kept as one word, never the text. Other
  WHO news naming the disease is opened too, because WHO sometimes reports the determination in a
  release whose title names no committee (the Bundibugyo one of 25 November 2026 came in "WHO issues
  updated Ebola response recommendations…"): from such news only "continues" is taken, while one
  that seems to end the emergency marks it "to verify" for a person, never announced as an end. A
  statement it cannot read as either, more than a month after the last determination it knows (one
  it read, or the one checked by hand), marks that emergency "to verify"; a page that does not load
  is tried again on the job's retries and settled as unreadable after four tries (until then it is
  no doubt: the emergency stays as the last determination known left it). WHO's statements
  unread for a month, or no statement on an emergency for six months (the polio committee's longest
  gap since 2024 was 174 days), are audit warnings (importance 5, so the default "Data sources" rule
  hears them); a new declaration WHO makes is announced at importance 9 with the countries its title
  names. Only an emergency in force, with a WHO determination within six months and confirmed on
  WHO's page of committees within a month, makes its notices importance 9.
- **Alerts.** A new notice is a change of kind "Disease outbreak notices" (importance 9 when its
  disease's emergency is in force, else 7) filed under every country its title names; a regional or
  global notice has no country, so only a rule on the kind hears it. The first run only records what
  WHO lists. After the terminal was off, or WHO could not be read, for an hour or more beyond the
  usual 3 hours, the notices of that time are announced once, marked as found late (one point lower),
  the newest twelve one by one and any more in one summary; a run that is only moments behind its
  schedule is on time, and nothing it finds is marked late. The same holds for an emergency's end or
  a new declaration found by the 6-hourly check.
- **Terms.** WHO's pages are © World Health Organization. WHO lets its publications be reused under
  CC BY-NC-SA 3.0 IGO; other material needs its permission, and no use may suggest that WHO endorses
  it. The terminal keeps only titles, dates, numbers and links, links to WHO for the text, and cites
  "World Health Organization, Disease Outbreak News".

## Travel advice

What the US State Department, Global Affairs Canada and the UK Foreign, Commonwealth & Development
Office advise their own citizens about travel to each country (`WARN`, the map layer **Travel
advice**, and the *Travel advice* card on country profiles), read every six hours. Each government's
advice is shown in its own words and on its own scale, with its own date: the last time it updated
its advice for that country, which is often a small edit rather than a change of level. Where a
government advises more strongly for some regions than for the whole country, the country is marked
**parts of the country** (Canada's regional-advisory flag, without levels; the UK's alert statuses
for parts; the levels the US states for some areas, read from the text of its advisory: only a
sentence that names its reason, "Do Not Travel to … due to …", or heads a list of places counts, and
where the advisory only says "Some areas have increased risk" that sentence is quoted with no level).

The levels are **never merged into one number**. The map and the WARN page show the *highest of the
governments' advice* in four steps that group their wording (US Level 4, Canada's "Avoid all
travel" and the UK's "against all travel" are one step, and so on). That grouping is the
terminal's own and is labelled as such: advice reflects each government's interests, its citizens
and how much consular help it can give, and is not an objective measure of risk.

The UK publishes one document per country; the terminal reads GOV.UK's index (one request, with
every country's last update) and fetches a country's document only when its update time changed —
all of them once on the first run, then a handful a day. A government that does not answer is tried
again after 15 and 45 minutes; until it answers, its last copy is shown marked stale, or, if there is
none, the page, the profiles and the map say it has not been read rather than that it lists nothing. When a government's level for a country
changes between two checks, the change enters the alerts feed (kind *Travel advice changes*;
importance 8 against all travel, 7 reconsider or only essential travel, 6 against all travel to
parts, 5 for anything lower, so an alert rule at the default threshold hears every raise and every
lowering). The first check is a silent baseline, so the terminal only knows of changes from the day
it started watching.

Germany's Federal Foreign Office answers without a key, but its open-data terms ask each user to
write to it (www.diplo.de/kontakt), say where the data is shown and confirm that they accept the
terms; they also require its information to be shown complete and current. The terminal therefore
leaves Germany out unless `TRAVEL_ADVICE_GERMANY=1` is set, and then shows only its flags, in German
with a gloss, linked to its full advice. Gaps: a government does not advise on its own country; the
US "French West Indies" page is not matched to a country (its islands have their own advisories);
Canada's open data does not give its regional levels.

## Unrest and coups

**The IMF's Reported Social Unrest Index** (`COUP`, the map layer **Reported unrest (IMF)** and
the *Unrest and coups* card on country profiles) is read daily from the IMF's SDMX API: the last
36 months of every country's series. It counts articles about protests, riots and unrest in a
country in major English-language newspapers and broadcasters (mostly American, British and
Canadian), divided by how much those outlets published in a month on average over the year
before, and scales each country so that its own long-run average is 100 (the series start in
1986, 1990 for Belarus and Burundi; Barrett, Appendino, Nguyen and de Leon Miranda, 2022). So
300 means three times the country's usual amount of unrest coverage. It measures reporting, not
events: it rises with media attention and favours countries the English-language press covers.
So a high figure means far above that country's own usual coverage, not more unrest than
elsewhere, and the ranking on `/unrest` orders countries by how far each is above its own usual
level. The IMF publishes each month about three months after it ends (in late November 2026 the
newest month was August 2026), and a few countries trail by a few months more: they are shown
with their own latest month and marked as not yet published, never filled in. A month the IMF
has not published is a gap in the bars, not a zero; a zero is a month with no unrest reported.
An answer with fewer than 100 countries is not taken for the index: the last good copy stays,
marked as such. The IMF notes that some of its sources mislabel China and Hong Kong, and that
note is shown beside both.

**Major unrest.** The IMF's own *events* series flags a month when three things hold (Barrett et
al., section 3.3): the index is higher than in the month before and the month after; it is among
the country's highest 2% of months, or at least four standard deviations above the country's
mean (over all months, or over a rolling 20 years); and the month's unrest articles come to more
than a tenth of the country's average monthly coverage over the year before (the paper's "B"
index above 0.1). The newest month has no month after it yet, so its flag can change when the
next month is published (in the August 2026 data only Zambia's newest month is flagged); such a
flag is marked "provisional" wherever it is shown. The terminal shows those flags as they are
(▲), does not recompute them (the API does not publish the B index), and lists the flagged
months of the last 12 on `/unrest`. The map's bands (four or more times the usual level, two to
four, one to two, below) are the terminal's own reading of the index and are labelled as such;
the default view is each country's highest month of the last 12 (the strongest shade when the
IMF flagged a month), the other the latest month alone.

**Coups.** Jonathan Powell and Clayton Thyne list every coup attempt since 1950: "illegal and
overt attempts by the military or other elites within the state apparatus to unseat the
sitting executive", successful when the plotters hold power for at least seven days. The
terminal reads the authors' dataset page weekly and takes the newest CSV it links to (a newer
version offered only as a spreadsheet is reported, not read), with the authors' dated note
about the latest update shown beside the list (in November 2026 it said the Niger attempt of
29 August 2026 was coded tentatively). Successful coups and failed attempts are always counted
apart, never added into one number. Countries are Correlates of War codes. An attempt in a state
that no longer exists is shown under that state's own name and is never counted as today's
country's: the list files South Vietnam with Vietnam, North and South Yemen with Yemen, and the
Soviet Union's August 1991 attempt under Russia's code, so Vietnam's, Yemen's and Russia's
profiles list those attempts apart ("a former state, until 1975"), with their own counts, and on
the map such a country has its own shade ("only in a former state here"). Two codes changed
state without changing number, so the date decides: 365 is the Soviet Union before 26 December
1991, 345 is Yugoslavia (Serbia and Montenegro from 2003) before 5 June 2006. Sudan before 2011
and Ethiopia before 1993 are the same states as today. The list covers independent states only,
so a territory (or Palestine) says it is not covered rather than showing "no coups". A file that
reads as fewer than 100 rows, or no longer has the expected columns, is not used: the last good
copy stays, marked as such, and the reason is on the Data page.

**Alerts.** When the list gains an attempt dated in the last 12 months, it becomes an alert of
kind *Coup attempts* for that country: importance 9 for a successful coup, 7 for a failed
attempt, with the version it came from. An attempt whose outcome is recoded (the authors said
they would update the Niger outcome) is a new alert that says what it was before. An attempt
that a new version only moves by a few days (within a week, or within the month when a day is
missing) is a correction, announced with importance 3 as "now dated …", not as a second coup.
The first load is a silent baseline, and a revision that adds or re-dates old attempts is
listed, not announced.

## Leaders and tenure

**What it is.** Every head-of-state and head-of-government statement Wikidata holds on a
country's item, ended ones included: about 1,000 heads of state and 1,400 heads of
government, about 1,900 of them ended. Each ended term becomes a dated link in the
knowledge web (from, to), so a former president's profile lists the office with its
dates, the government section (`GOV`) lists previous holders with the length of each term,
and `LEAD` lists who has been in office longest and whose term ends soon. Until this
change, statements with an end date were dropped when the leaders were loaded, so the
history was lost and a leader leaving office never became an alert.

**Which office, by name.** A country's item names only today's offices (Barbados: "President
of Barbados"), so each term takes its name from the holder's own record instead: the office,
among the country's head-of-state or head-of-government offices past and present, that the
person's "position held" (P39) lists, with the dates deciding between two (Recep Tayyip
Erdoğan headed Turkey's government as prime minister until 2014 and as president from
2018). Elizabeth II is thus monarch of Barbados from 1966, not its president, and Iran's
Supreme Leader is not called its president. Where the record names none of the offices, or
two at once, the term is shown as "Head of state" or "Head of government", not under a
guessed title. A term counts as both offices only when its office is also the other one's
and nobody else held that meanwhile (US presidents, recorded on Wikidata as heads of
government only), not merely because the two offices share a name.

**Who is in office now.** The statement Wikidata ranks first ("preferred") is the holder,
unless one of normal rank began later (the rank was left on the predecessor); without a
ranking, the latest start. A statement with no dates at all, not ranked first, whose holder
Wikidata also records leaving that office before someone else took it (Edgar Lungu, listed
without dates as Zambia's head of government five years after his presidency ended) is a
leftover: it is listed under "Gaps in the record", not as a person in office. A successor
listed before taking office counts from that day.

**Time in office** is the terminal's own calculation: from the start date to today (or to
the end date), in years and months. Back-to-back terms of the same person in the same office
(Wikidata often starts a new statement at each re-election) count as one spell; a gap of
more than a month, or someone else in office in between, starts a new one. A date Wikidata
knows only to the month or year is shown that way ("May 2017", "1982") and the length is
marked "about".

**Terms ending within 12 months** come from two places, and each row says which: an end
date Wikidata already records for a term still running, or else the next national election
in the terminal's election calendar that decides the office — a presidential vote for a
president (including one who also heads the government), the lower house's or a general
election for a prime minister or chancellor. Monarchs and other offices no vote decides get
no date; referendums, local votes and upper-house-only votes are left out (a vote for both
houses, such as Poland's "Sejm and Senate", counts). Where a holder has no title of their
own, the country's name for the office decides which vote applies. An election is not the
end of a term: the holder may stay on after it.

**Leaving office.** At each load the terminal compares who was in office at the last load
with who is now. A holder whose term gained an end date, or whose statement was removed
while someone else took office, is recorded once as "Leaders leaving office" (an alert kind
of its own), with the end date, how the term ended where Wikidata says (resignation, death
in office, a coup…) and the successor. The arrival of the successor stays a separate "New
leaders" alert. Only news is announced: a term whose end date is more than 120 days old
when it appears (a clean-up, even of the holder shown until then) announces nothing, nor
does a statement replaced by a successor who took office long ago, nor an answer from
Wikidata that lists far fewer holders than the last one.

**A reading with parts missing records no change in office.** When Wikipedia's list of
current leaders could not be read, Wikidata's answer is an older copy than due, or the offices'
names could not be read, who looks in office can differ for those reasons alone. Such a
reading still updates the pages, but records no new leader and no one leaving office, and the
next full reading compares with the last full one; the Data page says why the run was not
complete, and it is tried again soon. A holder who has been in office since before the last
full reading and appears in it only now (for example after a reading without the list) is
recorded once as "listed as … (in office since …)" at a low importance (3), never announced as
a new leader.

**Gaps, shown not filled.** Acting and interim holders are marked as such. A term with no
start date has no length ("not reported"), and the longest-in-office ranking names the
holders it cannot rank for that reason (Brunei's sultan, in office since 1967, among them).
A term Wikidata says ended on an unknown date, an earlier holder's statement left open after
a successor took office, a leftover without dates and a successor not yet in office are
listed under "Gaps in the record" on the country's `LEAD` page instead of being placed on
the timeline.
Coverage differs by country: the history goes back as far as editors have entered it on
the country's own item (to 1862 for Romania's prime ministers, to 2007 for France's), and
holders recorded only on the office's item are not read. A holder known on Wikidata only by
an all-languages label (Mexico's president, for one) is now read too; such holders were
dropped before. The hand-checked records (June 2026) keep priority for current holders, as
described above.

## Central banks

Page `/cbank` (function `CBANK`; `GBR CBANK` opens one country's bank), the **Rate cycle** and
**Real policy rate** map layers, and the card on a central bank's own profile.

**Policy rates and moves.** The BIS publishes one policy-rate series per central bank, day by
day. The terminal reads the last ten days of each (the newest day with a value is the rate: a
weekend or holiday has no value, which used to drop the Philippines from every screen) and the
daily values from 1 January three years back. A move is a day the rate differs from the last day
with a value. It is dated as the BIS dates it, the day the new rate applies: often the day after
the decision (the Fed), sometimes the following week (the ECB). Where the BIS has no values for
more than ten days and the rate changed across that stretch, the move is shown as "between" the
two days. The BIS's own words say what each rate is ("cash rate target"; for the United States,
the middle of the federal funds target range). The euro area is one row (the ECB's deposit
facility rate); the BIS's old series for members from before they joined the euro are not used.

**Hiking, holding or cutting** is the net change in the policy rate over the six months to the
bank's latest reading: higher is hiking, lower is cutting, the same is holding (moves that cancel
out count as holding). A bank with no reading in the last 120 days has no current cycle
(Argentina: the BIS records "no policy rate adopted" since July 2025).

**Real policy rate**: the terminal's own calculation, and backward-looking. It is the policy rate
minus the latest year-on-year consumer price inflation, each with its date. Inflation comes from
the IMF's CPI dataset (the national index each month; the HICP where that is all the IMF has; New
Zealand quarterly), to one decimal as statistical offices publish it. Where the IMF has nothing
from the last six months, the BIS's figure is used and marked (Serbia, at the time of writing).
The BIS figure for the same month is shown as a cross-check and flagged when the two differ by
more than half a point. On the map, euro members show the ECB's rate minus their own inflation.

**Next meeting** comes only from the terminal's calendar: the hand-checked schedules of the Fed,
the ECB, the Bank of England, the Bank of Japan and the Bank of Canada (read against the banks'
own pages), and China's loan prime rate fixing by the PBoC's published rule (the BIS's series for
China is the one-year LPR). No date is typed in for the monitor. Other banks show "next meeting
not in the terminal's calendar". A next date more than ten weeks after the one before is flagged,
since the checked lists hold only confirmed dates.

**Traders' bets** on the next decision of the Fed, the Bank of England and the Bank of Japan, and
of the ECB when its market passes the floor, come from Kalshi's decision markets. Each outcome is
shown in the market's own words ("Hike 25bps", "Maintain current rate") with its price (the middle
of bid and ask when they are within 10 cents, else the last trade), the contracts traded and the
time read. A market with fewer than 25,000 contracts traded (the floor the election odds use) is
hidden and listed as hidden (the ECB's December market had about 20,000 at the time of writing).
So is one that does not settle on the bank's next meeting in the calendar, judged by time, within
36 hours: Kalshi names the Bank of Japan's 18 December decision in Tokyo "Dec 17". These are
traders' bets, not a forecast. Kalshi lists decision markets for other central banks too; those
checked for the review were much thinner, and they are not read.

**Inflation targets** are not shown. The IMF's Monetary Policy Frameworks Toolkit, the one official
compilation readable without a key, scores frameworks for 2007–2018 and does not list the targets
themselves, and the terminal does not type them in.

**Keeping itself current.** Once the server runs, nobody has to open the page or press anything.
Every 3 hours the terminal asks the BIS whether it has released its policy rates since the copy it
holds (the BIS's own `updatedAfter` query, from an hour before the copy's time in case the two
clocks differ: a few hundred bytes, answered "no data" when nothing is new) and downloads only a new
release, and in any case once a week. The BIS released about once a week at the time of writing
(the last release before 30 November 2026 came on Wednesday 25 November, with figures to the
24th), so a new week arrives within 3 hours. The IMF and BIS inflation series are checked the same
way once a day. Kalshi's markets are read every 3 hours and again about 15 minutes after a market
settles, so the next meeting's market takes its place; an open page also re-reads them when its
copy is over 15 minutes old. Kalshi lists the Fed's meetings a year ahead but the other three banks'
one at a time, so between a settlement and the next listing those three show "Kalshi lists no open
market on this bank's next decision". When a source fails, or answers with too little to be whole
(fewer than 30 policy-rate or inflation series from the BIS, 80 economies from the IMF, or no
open Fed market), the last good copy stays in use, labelled with its retrieval time and the reason, and the terminal tries again
after 5, 15 and 45 minutes, then every 45 minutes. A window that moves with the calendar (the daily
series from 1 January three years back; inflation over 13 months) keeps the old window's copy until
the new one downloads. The page says when the terminal last checked, whether every source
answered, and when it checks next.

**Alerts.** Each policy-rate move the BIS publishes becomes one alert ("Policy-rate changes"),
recorded by the central-bank job and dated by the day the new rate took effect (in the key too, so
a same-day official reading of the same move is never repeated). What is new is measured from the
copy held at the last successful check, not from a fixed window: the BIS publishes days after the
decisions, so a move can take effect before the last check and still be news. After time off, the
first check catches up once: up to 20 moves one by one, marked "found late" with the day of the
last check, and any older ones in one alert. The largest banks' own series (read hourly, so a move
is announced the day it applies) catch up the same way, 12 moves one by one. Whichever of the two
reads a move first, it is announced once: on its own, or inside one catch-up alert, never both
(the moves told inside a catch-up alert are kept 400 days for this). A change to days the BIS had already published (a
move re-dated, a gap filled in) is one correction per bank, up to five, the rest in one. The
calendar posts each decision's result separately. (Before this, the market watch recorded these
moves by the day it first saw them; it now only keeps the readings the calendar compares.)

## Country risk inputs

**What it is.** `RISK` (the page `/risk` and the *Risk inputs* card on country profiles) lays
out, for every country, the inputs a country-risk assessment starts from. It reads most of them
from the modules that already load them, never fetching them a second time: reported unrest and
coup attempts, ongoing armed conflicts, sanctions programmes, travel advice, disaster alerts,
national elections, leaders and the IMF's figures. Two sources are its own: the World Bank's
Worldwide Governance Indicators and V-Dem's Electoral Democracy Index. Each input keeps its own
source, date and scale. Nothing is combined into a score or a ranking of countries.

**Governance (WGI).** Six estimates per economy, from about −2.5 (weak) to +2.5 (strong). They
are perceptions, combined from many surveys and expert assessments, so each has a standard
error: the terminal shows a 90% margin of error (1.645 standard errors, its own calculation) and
the change from the estimate five years earlier, and calls a change clear only when the two
years' 90% intervals do not overlap (the World Bank's own test). A few economies' latest
estimate is older than the rest: each figure shows its year, and the map leaves blank an
estimate more than six years old. Each edition revises earlier years, so compare figures from
one edition. The World Bank's all-country answer gives some economies without a country code,
and on 29 November 2026 it coded "Taiwan, China" as Syria (SYR) and the Netherlands Antilles as
the Netherlands (NLD): those rows are matched by their names (Taiwan, Anguilla, the Cook
Islands, French Guiana, Jersey, Martinique, Niue, Réunion) or left out (the Netherlands
Antilles), so Syria and the Netherlands keep their own figures. Kosovo comes as XKX. An answer
with fewer than 150 economies (the WGI cover about 214, and 189 even in 1996) is refused and the
last good copy stays, whoever asked for it: the map's year picker and the standard-error layers
read the same copies as the background job. A year before the indicators began (the map offers
1990) is simply empty.

**Democracy (V-Dem).** V-Dem's Electoral Democracy Index, from 0 to 1 (most democratic), read
from Our World in Data's grapher CSV of the chart *Electoral Democracy Index* (every year, every
country) with the chart's metadata: the citation, the date of OWID's last update, the next update
it expects, and V-Dem's version as OWID's long citation states it (v16 in November 2026; read
from OWID's full metadata when the citation leaves it out). The chart carries only V-Dem's
central estimate, so no margin is shown, and small differences may lie within V-Dem's own
interval. V-Dem rates some parts of countries on their own: the West Bank and Gaza are shown
apart under Palestine, never combined into one figure; Somaliland and Zanzibar are shown beside
Somalia's and Tanzania's own figures. Regional averages are left out. A file with fewer than
150 countries is refused and the last good copy stays. V-Dem's data are CC BY-SA 4.0: what is
built from them must be shared under the same licence, and that is said wherever the figures
appear.

**Read from the other modules.** Reported unrest (the IMF's index for its latest month, and the
months it flags as major unrest in the last 12 it has published); coup attempts since 2000,
successful and failed counted apart; ongoing armed conflicts on the country's territory, with
their intensity (each row of Wikipedia's conflict list counted once, by the row's own locations: a
country named only by a war inside a row is shaded on the map's "Where fighting is" but has no
conflict input here); sanctions programmes aimed at it, by imposer (US, EU, UK, UN; global programmes
such as counter-terrorism lists are not counted against a country); travel advice by government,
with the highest level and whether any government advises against all travel to the whole
country; Orange and Red GDACS alerts going on now; the next national election within 12 months,
labelled scheduled (an event, not a risk; referendums are votes, not elections, and are left out); the head of government and the time in office (the
terminal's own calculation); and the IMF's gross government debt, inflation and current-account
balance for this year (projections from the World Economic Outlook). The rows are rebuilt from
those modules at most every 30 seconds and as soon as any of them reports new data, so they are
never a second copy that falls behind.

**Missing is missing.** A country the WGI do not cover (Western Sahara), one for which no
government read gives advice, a territory that the coup list (independent states only) or the
IMF's unrest index does not cover: each shows its reason, never 0. A list that covers every
country (conflicts, sanctions) says "none" for a country with none, a known zero. An input
whose module has not loaded yet says "still loading".

**Flagged inputs (off by default).** An optional count of the inputs that cross a rule the
terminal states in full, one rule per input: a political stability estimate below −1 (saying
when −1 lies within its margin); a month of major unrest in the IMF's last 12 published months;
a successful coup since 1 January of the year five years before this one (2021 in 2026,
computed from the clock); an ongoing armed conflict on its territory; a UN Security Council
programme aimed at it; a government advising against all travel to the whole country; a Red
disaster alert going on now. The democracy index, the election, the time in office and the IMF
figures never flag. Each flag names its input and the date it rests on. It is a count, not a
score: the inputs are not comparable and are never weighted.

**Keeping current with nobody looking.** Both sources publish once a year (the editions in use
in November 2026 were the World Bank's of 25 September 2026 and Our World in Data's of 17 March
2026, which announces its next for 17 March 2027). Every 6 hours a background job asks the World
Bank for its record of source 3 (a few hundred bytes, with the date of its last update) and Our
World in Data for the chart's metadata (about 6 KB), and downloads the figures only when that
date moves, and once a week in any case. Its first round takes the editions in use as its
starting point and announces nothing. A later date whose figures are read in full is recorded
once, as a change of kind *Governance & democracy index updates*, dated by the source's own date
(importance 5, concerning every country it covers, and the World Bank for the WGI); one found
more than two days after its date, when the terminal had not run since before it, is marked as
found late (importance 4). A new date with the same figures (and the same V-Dem version) is
taken in without an announcement; figures that change under the same date are recorded as a
revision, once per distinct set of figures (importance 3); a date earlier than the one held is
ignored. While a source lists an edition its figures do not carry yet, the job looks again every
hour for three days. A failed, empty or implausibly short answer is a failure: the last good
copy stays in use, labelled with its date and the reason (as an older copy when the source
lists a newer edition, as not confirmed when the source could not be asked), and the job tries
again after 5, 15 and 45 minutes, then every 90 minutes until it reads everything. A round missed while the
computer slept or was off runs soon after it wakes or the terminal starts. The page `/risk`
says when the job last checked, whether everything answered and when it checks next; each
column of its source table gives the edition in use and when it was last confirmed. The
scheduler runs the job, so *Sources* on the Data page lists it with its last and next run, and
flags it as frozen when the older of the two editions in use is more than 400 days old. The IMF
figures are read when a page shows them (the terminal's IMF loader keeps them a day); no change
is recorded from them here.

## Policy deadlines

**What it is.** `DUE` (the calendar's *Policy deadlines* tab, `/calendar?view=due`; with a country
or organisation, `/calendar?view=due&place=…`) lists the dates on which policies lapse unless
renewed, as calendar events of the kind *Policy deadlines*. Three sources, each read once a day by
its own background job with nobody looking. None of them sends an ETag or a Last-Modified date, so
each job downloads its lists (the EU Sanctions Map about 392 KB; the Federal Register's notices about
16 KB compressed and its declarations about 4 KB; the UN library two lists of about 50 KB) and
compares them with the last reading. Other reads come only when needed: an EU regime's own record
when it is amended (up to 2.2 MB), the Official Journal for an EU date more than 18 months ahead (a
3 KB query and 8 to 545 KB per act, a 304 when a text is unchanged), the Federal Register's search
by act near an anniversary (under 1 KB) and a proclamation's link once. The Data page's line for
each job names them. What was read is kept: right after a restart the tab lists the stored
deadlines, before the calendar's first build (within about a minute).

**EU sanctions regimes.** The EU Sanctions Map's API lists each restrictive-measures regime (55 on
1 December 2026, 32 with an expiry date). Its timestamps are midnight in Brussels, so they are read
in Brussels time: Venezuela's regime "applies until 10 January 2027", not 9 January as a reading in
UTC would say. Each regime is named by its full specification (the regime on the internal
situation in Russia, to 28 May 2027, is not the sectoral economic regime, to 31 July 2027) and
links its consolidated Council Decision on EUR-Lex. A date more than 18 months ahead when read is
checked in the Official Journal, since EU regimes are usually renewed for 6 or 12 months (on
1 December 2026 the Map showed 22 September 2029 for the Ukraine territorial-integrity listings and
30 October 2031 for chemical weapons). The Publications Office's Cellar lists the acts amending the
regime's Council Decision, newest first, and their texts are read, at most ten, until one says
until when the regime "shall apply". The same date confirms it: chemical weapons' 30 October 2031
reads "Confirmed in Council Decision (CFSP) 2026/2286 of 12 October 2026 (Official Journal text from
the Publications Office, read …)" and is no longer marked "to verify". Another date leaves it "to
verify", naming both dates; a Map link that gives no CELEX number (an issue of the Official Journal,
or an ELI number with a suffix such as 2014/119(1)) leaves it "to verify" and says why. Each answer
is kept, so the Journal is asked once per date. Cellar answers a CELEX address with a redirect to
plain http: the terminal reads the same path over https instead. EUR-Lex itself is never read by a
job (it answers robots with a challenge); its pages are only linked. Regimes the UN adopted have no
EU expiry: "set by the UN". A regime whose programme code another regime shares (IRN: human rights,
non-proliferation and Iran's drones; UKR: misappropriated state funds and territorial integrity) is
graded by the asset-freeze entries of its own record on the Map, read again only when the regime is
amended, not by the EU list's count for the code (thousands under UKR; the misappropriation regime
lists 3). A record that cannot be read keeps the last count, with its date. The Map is for information; the Official Journal holds the
binding acts, and the pages say so. A regime missing from two readings in a row (two copies read
on different days: the same copy served again after a restart does not count) is "no longer on the
EU Sanctions Map".

**US national emergencies.** Under the National Emergencies Act (50 U.S.C. 1622(d)) a national
emergency ends on its anniversary unless the President publishes a notice continuing it in the 90
days before; most US sanctions programmes rest on one. The job reads the "Continuation of the
National Emergency" notices published since January two years back and ties each to its declaring
order from the notice's own summary ("On November 14, 1979, by Executive Order 12170…"). Two Iran
emergencies share a title, so the order, not the title, identifies an emergency. Each emergency is
shown at its next anniversary, with the order (on archives.gov before 1990, else on the Federal
Register) and the last notice linked. Notices read came 1 to 25 days before their anniversary; the
calendar says when the Act's 90-day window for a notice opens, or opened. The job also reads the
executive orders and proclamations that declare a national emergency, so a new emergency is listed
from its order's publication (4 to 9 days after it is signed) at its first anniversary, and is
recorded as a new deadline once. A joint notice ("Continuation of the National Emergencies …")
continues every act it names; near an anniversary with no notice tied to it, the job searches the
notices by the act's number (from 90 days before), which ties a joint notice to the acts its summary
does not name first. Declarations are kept beyond the years searched while their emergency is open.
An anniversary that passed with no notice read says so, and that under the Act the emergency ended
then unless continued or ended sooner: the terminal does not write "lapsed" on its own.

**UN Security Council.** The UN Digital Library's voting data gives each resolution's title, and
the title carries the date: S/RES/2838 (2026) extends UNISFA "until 15 Nov. 2027". The job reads
this year's and last year's resolutions, keeps a date read earlier once its resolution leaves those
two years (CTED's mandate runs to 5 January 2029 under S/RES/2810 (2025)) and, when a later
resolution renews such a mandate, says "renewed until …" for it; each is linked to its record. The
library's search answers 100 records a page and counts only the records on the page, so each year
is read page by page until a page comes back short; an answer cut short, or a page that is not a
record list, is a failure and the last good copy stays in use. A title that gives a period instead
of a date ("for a period of 12 months") gets a computed date, marked "to verify" and saying how it
was counted: the months from the vote (S/RES/2816 (2026), adopted 12 February 2026, gives
12 February 2027), or from the end of the mandate it extends when it was voted within 30 days before
that end (EUFOR ALTHEA). A record with no vote date stays undated; a term of office
("appointment of the Prosecutor … until …") is not a deadline; a resolution the library has not
catalogued yet is named. A mandate set for longer by an older resolution whose title gives no date
(the 1267 Monitoring Team's) is not read.

**Importance, warnings and outcomes.** Importance (1–10) = what lapses (an EU regime, a US
emergency, a UN mission or sanctions: 4; a UN authorization 3; a panel of experts or a reporting
request 2) + how much the target's economy matters (never the weight of the EU, the UN or the
United States, which set the deadline) + the largest of: the breadth of an EU regime's trade,
finance and energy measures (+1 from three kinds, +2 from ten), the listings under it (+1 from 100,
+2 from 1,000; for an EU regime whose programme code another shares, its own record's asset-freeze
entries; for the UN, only for sanctions and their panels) and +1 for one that applies
worldwide; the calendar is graded again once the sanctions lists are read after a start. A warning
is recorded seven days before each deadline, and the outcome once a later reading shows it:
"renewed until …" (EU, UN), "continued until …" (US), "ended" (a UN extension called final), "no
longer on the EU Sanctions Map"; a date that passed with nothing new reads "no new date read yet".
The first reading of each source is a
silent baseline; what a reading finds when the terminal being off or asleep delayed it by more
than an hour is marked late (a restart or a night's sleep between two readings made on time
delays nothing); more than 20 outcomes in one reading are summarised in one change.

## How the live updating works

```
  You open a page or map layer
            │
            ▼
  Server checks its disk cache (data/cache)
     ├─ copy is fresh enough ──────────────► send it
     └─ copy is old or missing
            │
            ▼
     Ask the publisher (World Bank, IMF, Yahoo…)
        ├─ success ─► save copy with timestamp ─► send it
        └─ failure ─► send the last copy, flagged "cached", or say "unavailable"

  Separately, background jobs (server/schedule.ts), each at its source's rhythm and on the
  computer's clock, with no page open:
     disaster alerts 15 min · market moves 10 min · news feeds 30 min · calendar results 15 min ·
     each war's Wikipedia article (sides, status, start date; only edited ones read again) 3 h ·
     travel advice, sanctions, tariffs, calendar, US debt 6 h · leaders, Congress, conflicts,
     elections 12 h · knowledge-web connectors daily to weekly · … (the Data page lists all)
            │
            ├─ read afresh ─► new items become changes (alerts) ─► open pages are told
            ├─ failed, or only an older copy ─► the last good copy stays, labelled with its date;
            │      tried again after 5, 15 and 45 minutes, then every quarter of its interval
            └─ computer asleep or terminal off ─► whatever fell due runs once on its return

  Among them, every 30 minutes:
     67 trusted news feeds ─► de-duplicate into stories ─► link to profiles
            │
            ▼
     Signals (new CEO, new prime minister, election winner) checked against the records
        ├─ 2+ trusted outlets or official, differs ─► "reported" fact + warning
        └─ otherwise ─► listed only
```

**Wars and their sides.** Wikipedia's conflict list groups wars into rows (the 2026 Iran war sits
inside the "Arab–Israeli/Iran–Israel proxy wars" row). For every war linked in a row, the app
reads that war's own article and its "Belligerents" box: who fights on each side, who only
supports, and who has left ("until 2024", "2006–2009"). Any linked war that its own article calls
ongoing becomes a separate entry with its sides, inherits the row's death-toll band, and is listed
under it. Countries become links to their profiles; non-state forces (Hezbollah, the RSF, the
Houthis…) become **armed group** profiles. Conflicts older than 15 years whose article covers
their whole history are marked *long-running*, because their sides can include states and groups
that no longer fight; they are kept out of "wars between states" and the "who is fighting" map.
Every 3 hours the terminal asks Wikipedia which of these articles (and of the separate infobox
templates some of them use) were edited since it last read them: their revision numbers and times,
50 titles to a request. It then downloads only the opening section of the edited ones, 20 to a
request, one request after another through its network gate for en.wikipedia.org; the first
request Wikipedia refuses ends the run's downloads, and the run is tried again after 5, 15 and 45
minutes, then every 45 minutes (when Wikipedia names how long to wait, a second after that time
instead, and the 5, 15 and 45 minutes do not move on). What it keeps is what it parsed (the sides, status and start of
each war, with the revision read, its date and when it was last found current), never the
article's text. These become changes, each linked to the revision that showed it: a state newly
listed as fighting (importance 7 in a major war, 6 in a minor war, 5 in a conflict); a state newly
listed as supporting, or under another label (below the default alert level); a fighting state
marked as a former belligerent or no longer listed; a supporting state no longer listed; a war
that becomes a war between states; a war between states that its article no longer calls ongoing
(neither its status nor its date says "ongoing" or "present"); a new war between states, newly
linked from the list and started within the last 60 days (a war linked all along whose first
reading Wikipedia cut short is not new); and an infobox in which more than 4 states
changed at once ("its list of sides was rewritten"). A run reports at most 12 one by one; the rest
come as one change naming the wars. Armed groups joining or leaving a side are shown on every view
but not recorded. Against vandalism and edit wars, a difference is recorded only once Wikipedia
has shown it for 2 hours (the revision read is at least 2 hours old, or a check 2 hours later
still shows it), and the first reading of each war records nothing: it becomes the baseline. Every
view of sides names the article and the revision they come from, with that revision's date and the
last check; a war whose article could not be checked or read keeps its last reading, labelled
*older copy* with the reason, and one whose latest revision has no conflict infobox keeps the
sides of the last revision that had one, labelled *partial*.

**Checking freshness yourself.** The **Data** page (top bar, or <http://localhost:5180/data>)
starts with **Sources**: every background job with its state (*ok*, *running*, *retrying*, *stale
copy*, *overdue*, *frozen*, *failed*, or *waiting*: not run yet, or waiting for another source named
in the detail), its last success and the age of the data in use, when it last brought something
new, when it runs next (or is retried), the newest date the source's own data carries, and what
the last run found or why it failed; signed in, *Run now*
reads a source at once. These times are measured, not promised. A source is *overdue* after twice
its interval and an hour without fresh data (counting only time the terminal was running) and
*frozen* when it answers but its newest data is older than usual; both, and their recovery, also
reach the change feed (alert kind *Data sources stopped or recovered*, importance 5; several at
once become one summary). Beside it: the times the terminal was not running or the computer was
asleep, and when it had caught up; the keys some sources need; and the reference data fetched only
when a page asks, with the reason. Below: each provider's state — *ok*, *stale* (the source failed
and the last good copy is being served) or *failing* (no copy to fall back on) — each news feed's
status, and a consistency audit of the whole dataset. Facts loaded in the background show "Retrieved … ago"; scheduled events whose date
has passed switch to "outcome not recorded" automatically instead of staying "scheduled".

**The daily brief (TODAY).** The TODAY page (`/today`) and the daily brief add no source and
read none: every line is a change, a calendar item or a job state the terminal already holds,
shown in its source's own words or as this terminal recorded it, with that item's source, its
own date or time, when the terminal recorded it, and its link; nothing is summarised or written
by the terminal. Each source's publisher and licence go with the lines (the page's list of
sources, the foot of a brief), as each asks to be credited. Changes are recorded from the time
each source was first read here, so a period that starts before a source was tracked says so
("Tracked here only since after …"), names the sources not read yet, and says when it starts
beyond the change feed's 120 days. Due reads the calendar in memory: until its first build
after a start the page and a brief say so first in Due ("The calendar has not been built since
the terminal started at …") instead of "nothing is due" (the stored policy deadlines are listed
all the same), and a due brief waits for that build 10 minutes at most. A brief's message is kept
with its change for 120 days and goes only to its reader's own inbox and the destinations of their
rules.

**Leaders: live data vs. the hand-checked list.** When Wikidata says a different person took
office *after* the June 2026 check, the app trusts the newer record: it closes the old term,
shows the new person, and puts a warning on the old person's profile and on other ministers
of that country (they may have changed too). Example found this way: Andy Burnham replacing
Keir Starmer as UK Prime Minister (July 2026). Any other disagreement is shown as a **verify**
note — the app never silently picks one.

**What only you can do.** Keep the computer on (a sleeping or switched-off computer reads nothing;
on its return the terminal catches up and the Data page lists the gap) and install the background
service once (`bash start.sh --service`, or `start.cmd --service` on Windows), so the terminal runs
without a window open and starts again if it stops. Get the free keys that two sources require
(`CENSUS_API_KEY` for US duties by country, `AGSI_API_KEY` for European gas storage): their terms ask
each user to register. Germany's travel warnings stay off until you accept its open-data terms
(`TRAVEL_ADVICE_GERMANY=1`). Everything else updates by itself.

**Your own data never leaves your computer.** Notes, positions, watchlists and the Obsidian
vault sync are stored in `data/` (SQLite) and are not sent to any of the sources above.
Requests to publishers contain only what is needed to look something up (for example a
country code or ticker).

## Labels you will see next to numbers

| Label | Meaning |
|---|---|
| official | Published by a government, central bank or international organisation |
| delayed | Market price, typically 15+ minutes old; the time is shown |
| curated | From the hand-checked dataset, verified in June 2026 |
| community | From Wikidata or Wikipedia — usually current, but check before relying on it |
| forecast | An institution's projection (IMF, Fed) — not an outcome and not a survey consensus |
| estimate | An estimate (e.g. conflict deaths, analyst EPS forecasts) |
| reported | Stated by trusted news outlets (named next to it) but not yet in an official or structured record — verify |
| manual | Something you typed in |

## Cross-checks between sources

The World Bank and the IMF are compared country by country for GDP, real growth, inflation, unemployment, the current account and population (the World Bank's latest year, against the IMF's figure for the same year). Figures that conflict are listed in the audit on the Data page and marked on the country's profile, with both values side by side. Tolerances and rules: *Cross-source agreement* in `docs/ARCHITECTURE.md`. For countries the IMF reports by fiscal year (Egypt, Pakistan, Iran, Bangladesh, Ethiopia, Nepal and a few others) flows and averages cover different twelve months, so their gaps are shown as information, not as conflicts.

Every request to the sources on this page goes through one network gate per host: rate-limited services (Wikidata, UN Comtrade, GDELT, the SEC) get one or a few requests at a time with pauses between them, `Retry-After` is honoured for every request to that host, and a source that keeps failing is skipped for a while instead of slowing every page down. The Data page's *Network* card shows each host's state.

## Market boards built from data already loaded

- **World share indices** (`EQ`): the main share index of each of the 45 largest economies by GDP (the economy weights from the IMF and the World Bank), quoted from Yahoo Finance (delayed, personal use). Which index stands for which country is the one typed table (`server/marketBoards.ts`): no free machine-readable source maps a country to its benchmark index. A symbol that returns nothing is listed under the board, and large economies without an index are named, so a gap is visible rather than hidden.
- **Currency cross table** (`FXM`): the currencies of the largest economies against each other, computed from the per-dollar rates the currency board already loads; no further requests.

## Calendar dates read live

Central-bank decision days come from the banks' own schedule pages where the terminal can read them (Federal Reserve, ECB, Bank of England), cross-checked against a hand-checked list that stays in use whenever a page cannot be read or disagrees. Summits, conferences and assemblies of the organizations in the knowledge web come from Wikidata and are labelled as such. Details: *Calendar dates read live instead of typed in* in `docs/ARCHITECTURE.md`.

## Known gaps

- No openly licensed prices for lithium, cobalt, nickel or rare earths; uranium and coal
  futures trade rarely (prices older than 10 days show only the price and its date).
- Daily yield curves only for the US, euro area, UK, Japan and Canada; monthly 10-year
  yields for ~30 countries; policy rates for ~40 central banks.
- Recent trade years are incomplete until countries report to UN Comtrade.
- Sub-national areas (states, counties) are loaded for the United States only.
- Curated facts can go stale. Use **Report an inconsistency** on any profile; corroborated
  news signals flag many changes automatically, but only for roles and events the signal
  rules recognise.
- Some publishers' feeds may block automated readers or change address; the Data page shows
  which feeds failed and why. Headline searches for wire services depend on Google News.
- The live formats of the newer sources (sanctions lists, Federal Register, Census, Treasury
  Fiscal Data, Eurostat COFOG, JODI, USDA PSD, EIA, AGSI+) are read from their published
  specifications and tested on sample files (`npm run check:lists`, `check:economy`, `check:econ`); if a publisher changes a
  format, that source shows as failing on the Data page instead of showing wrong numbers.
- Bilateral tariffs are shown only where the US is one side; sanctions name matches are not
  identity checks; hand-entered central-bank and summit dates need adding each year (the
  audit warns 90 days ahead).
