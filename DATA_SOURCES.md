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
| **Loaded in the background** | Members of Congress, world leaders, wars, elections | Checked when the server starts and every 12 hours after | Labelled **community** (Wikidata/Wikipedia) or **official**; <http://localhost:5180/api/live/status> shows when each last ran and whether it worked |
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
| Daily yield curves | US Treasury · European Central Bank · Bank of England · Japan Ministry of Finance · Bank of Canada | 6 h | Public / free with attribution |
| Earthquakes on the map (magnitude 4.5+, past 7 days) | U.S. Geological Survey real-time GeoJSON feed. The feed changes every minute; recent magnitudes and locations are automatic solutions and are revised, and each dot says whether a seismologist has reviewed it. The impact alert is USGS PAGER's estimate of losses; the "ocean event" flag only says the quake was large and at sea, not that a tsunami happened. | 10 min | Public domain |
| Leaders and tenure: who held each country's top offices when, acting holders, how terms ended, leaders leaving office ([details below](#leaders-and-tenure)) | Wikidata: head of state (P35) and head of government (P6) statements on each country's item, current and ended, with start (P580) and end (P582) dates and their precision; each term's office name from the holder's own positions held (P39). Time in office is the terminal's own calculation from those dates. Whose term ends within 12 months also uses the election calendar above (Wikipedia) | 24 h (loaded every 12 h) | CC0; community-edited, so verify with an official source |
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
| National elections (this year and next) | Wikipedia "national electoral calendar" pages | 12 h | CC BY-SA 4.0 |
| Economic & IGO calendar — US release dates | BLS release calendar (iCalendar); with `FRED_API_KEY`, the FRED release calendar | 6 h | Public domain / FRED terms |
| Central-bank decision dates, summits, assemblies and votes | Fed, ECB, Bank of England, Bank of Japan, Bank of Canada schedules; UN, EU, G20, IMF and World Bank, APEC, ASEAN, OPEC+ announcements — entered by hand, checked against several sources where there are several (a date from a single source is labelled "to verify") | Edited in `server/econCalendar.ts`; meetings are added once their dates are announced | Official publications |
| Release results | FRED (BLS, BEA, Census series) · Eurostat HICP · BIS policy rates | 15 min after an event | Public domain / free with attribution |
| Sanctions | US OFAC SDN list · UN Security Council consolidated list · EU financial sanctions file · UK Sanctions List (FCDO) | 12 h (checked every 6 h) | Public domain · UN terms · EU reuse · OGL v3 |
| US tariff actions | Federal Register API (proclamations, executive orders, USTR, Commerce, CBP) | 6 h | Public domain |
| US duties by country of origin | US Census Bureau international trade API (calculated duties, imports for consumption) | 12 h | Public domain |
| Tariffs each country applies | World Bank WDI (UNCTAD TRAINS / WTO) | 24 h | CC BY 4.0 |
| US federal debt, interest, average rates | US Treasury Fiscal Data (Debt to the Penny, interest expense, average interest rates) | 6–24 h | Public domain |
| US monthly receipts, outlays, deficit | Monthly Treasury Statement, via FRED | 24 h | Public domain |
| General-government revenue, spending, balances | IMF World Economic Outlook and Fiscal Monitor (DataMapper) | 24 h | Free reuse with attribution |
| Spending by function (EU and EFTA) | Eurostat `gov_10a_exp` (COFOG) | 7 days | Free reuse with attribution |
| Crude-oil stocks by country | JODI-Oil World Database | 7 days | Free reuse with attribution |
| US Strategic Petroleum Reserve (weekly) | EIA (with `EIA_API_KEY`), otherwise the same series via FRED | 12–24 h | Public domain |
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
forecast by the terminal.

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
| Capitals & big cities | Wikidata | Every capital and city of 1M+ people, with population and location | 7 days |
| Listed companies | Wikidata | Companies known in 25+ Wikipedia languages: tickers → live quotes, head office, industry, parent, CEO and chair | 3 days |
| Trade web | UN Comtrade | Goods trade between the 40 largest economies (by IMF GDP) and their top 30 partners, as each reports it | 7 days |
| Sanctions web | OFAC, EU, UK, UN lists | Imposer → country, for programmes aimed at the country | with the lists |
| News web | Trusted outlets | Entities named together in 2+ trusted stories in the last 7 days | 30 min |
| Economy weights | IMF WEO (World Bank fallback) | Share of world GDP — calendar importance and node size | daily |
| Indicator catalog | World Bank, IMF | ~1,700 searchable series for maps and charts | 3 days |

**How sources are combined.** Records are matched by Wikidata id, then by exact name, ticker
or country code — never by guesswork. When a live source reports a link the hand-checked data
already has, the link shows **✓ 2 sources**; when it disagrees (another end date, a different
CEO), the link is marked **⚠** and the disagreement is listed in the audit — neither side is
silently overwritten. Wikidata is community-maintained: links from it are labelled with their
source on hover.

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

  Separately, every 12 hours (and at start-up):
     Congress list · Wikidata leaders · Wikipedia conflicts · Wikipedia elections
            │
            ▼
     Added to the app's knowledge graph, replacing the previous batch

  Separately, every 30 minutes:
     67 trusted news feeds ─► de-duplicate into stories ─► link to profiles
            │
            ▼
     Signals (new CEO, new prime minister, election winner) checked against the records
        ├─ 2+ trusted outlets or official, differs ─► "reported" fact + warning
        └─ otherwise ─► listed only
```

**Checking freshness yourself.** The **Data** page (top bar, or <http://localhost:5180/data>)
shows each provider's state — *ok*, *stale* (the source failed and the last good copy is
being served) or *failing* (no copy to fall back on) — when each background loader last
downloaded its data, each news feed's status, and a consistency audit of the whole
dataset. Facts loaded in the background show "Retrieved … ago"; scheduled events whose date
has passed switch to "outcome not recorded" automatically instead of staying "scheduled".

**Leaders: live data vs. the hand-checked list.** When Wikidata says a different person took
office *after* the June 2026 check, the app trusts the newer record: it closes the old term,
shows the new person, and puts a warning on the old person's profile and on other ministers
of that country (they may have changed too). Example found this way: Andy Burnham replacing
Keir Starmer as UK Prime Minister (July 2026). Any other disagreement is shown as a **verify**
note — the app never silently picks one.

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

Every request to the sources on this page goes through one network gate per host: rate-limited services (Wikidata, UN Comtrade, the SEC) get one or a few requests at a time with pauses between them, `Retry-After` is honoured, and a source that keeps failing is skipped for a while instead of slowing every page down. The Data page's *Network* card shows each host's state.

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
  specifications and tested on sample files (`npm run check:econ`); if a publisher changes a
  format, that source shows as failing on the Data page instead of showing wrong numbers.
- Bilateral tariffs are shown only where the US is one side; sanctions name matches are not
  identity checks; hand-entered central-bank and summit dates need adding each year (the
  audit warns 90 days ahead).
