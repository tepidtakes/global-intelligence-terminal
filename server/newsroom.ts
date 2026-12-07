// Trusted newsroom: pulls headlines from publishers' own RSS feeds (and wire-service
// headlines via Google News site searches) every 30 minutes, de-duplicates them into
// stories, counts how many independent outlets carry each story, and tags every headline
// with the countries, companies, people, organisations and commodities it mentions.
//
// Two things are derived from the store:
//   • per-entity news, ranked by outlet tier and corroboration (profiles, map, newsroom page)
//   • "signals": leadership changes and election results stated in trusted headlines. They are
//     compared with the graph. A signal reported by two or more independent trusted outlets
//     (or by an official source) is shown on the profile as a "reported" fact and flags the
//     record it contradicts. It never deletes or rewrites a curated record.
import { publish, publishRun } from './live.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { DATA_DIR } from './db.js';
import { fetchText, whatCameInstead } from './cache.js';
import { entities, getEntity, relsOfType, normName, stub } from './graph.js';
import {
  parseFeed, canonicalUrl, stripPublisherSuffix, titleKey, sameStory, Tagger, extractSignals, roleLabel, feedSpacing, frozenAfter, feedLinks, newsStep, decodeEntities,
  type TermSpec, type Tag, type SignalKind, type RoleClass, type FeedItem, type Spacing, type LearntSpacing,
} from './newsParse.js';
import { publisherById, publisherForDomain, publisherForName, tierForDomain, TIER_INFO, isTrusted, cleanDomain, type PublisherTier } from '../shared/newsSources.js';
import type { Entity, Fact } from '../shared/types.js';
import { emitNew, recordChange, lateChange, lateWhy, addEntities, getChange, kvGet, kvSet, type Change } from './changes.js';
import type { LateWhy } from './runScope.js';
import { registerJob, runJobSoon, gaps } from './schedule.js';
import { onConnectorRun } from './web/connectors.js';
import { centralBankOf } from './web/wikidata.js';
import { run as dbRun } from './db.js';

const require = createRequire(import.meta.url);
const worldCountries: any[] = require('world-countries');

// ───────────────────────── Feeds ─────────────────────────
export type FeedTopic = 'world' | 'business' | 'official';
/** `fallbacks`: other official addresses for the same feed (publishers move them); tried in order.
 *  `paywalled`: articles need a subscription — headlines and summaries come from the publisher's own
 *  feed, and links open in your browser, where your own subscription applies. The terminal never
 *  logs in to a publisher and never stores article text. `site`: what a Google News search of the
 *  publisher reads (a domain, or a domain and path such as imf.org/en/News); `wire`: one of the five
 *  wire searches, searched again day by day after time off. */
export interface FeedDef { id: string; name: string; url: string; topic: FeedTopic; publisherId?: string; kind: 'publisher' | 'search'; fallbacks?: string[]; paywalled?: boolean; site?: string; wire?: boolean;
  /** Not RSS: 'nato-json' is NATO's own news list (the JSON its news pages load). */ format?: 'nato-json';
  /** When its own list cannot be read, its site is searched instead (a headline search, labelled so). */ searchWhenDown?: boolean; }
const gn = (q: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
/** NATO's news list, newest first (what its news pages load; 39 KB). */
export const NATO_NEWS_LIST = 'https://www.nato.int/content/nato/en/news-and-events/articles/news/jcr:content/root/container/general_search.search.json?searchText=&searchType=wcm&sortBy=dateDesc&pageSize=10&page=1&urlTags=&selectedTagsFilter=&languages=&startDate=&endDate=';
const search = (site: string, o: Omit<FeedDef, 'url' | 'kind' | 'site'>): FeedDef => ({ ...o, url: gn(`site:${site} when:1d`), kind: 'search', site });
export const FEEDS: FeedDef[] = [
  // Wire services and paywalled papers publish no open feed: their headlines come via a Google News site search.
  search('reuters.com', { id: 'reuters-wire', name: 'Reuters (via Google News)', topic: 'world', wire: true }),
  search('apnews.com', { id: 'ap-wire', name: 'Associated Press (via Google News)', topic: 'world', wire: true }),
  search('bloomberg.com', { id: 'bloomberg-wire', name: 'Bloomberg (via Google News)', topic: 'business', wire: true }),
  search('ft.com', { id: 'ft-wire', name: 'Financial Times (via Google News)', topic: 'business', wire: true }),
  search('wsj.com', { id: 'wsj-wire', name: 'Wall Street Journal (via Google News)', topic: 'business', wire: true }),
  // Publishers' own feeds
  { id: 'bbc-world', name: 'BBC News — World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', topic: 'world', publisherId: 'bbc', kind: 'publisher' },
  { id: 'bbc-business', name: 'BBC News — Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml', topic: 'business', publisherId: 'bbc', kind: 'publisher' },
  { id: 'guardian-world', name: 'The Guardian — World', url: 'https://www.theguardian.com/world/rss', topic: 'world', publisherId: 'guardian', kind: 'publisher' },
  { id: 'guardian-business', name: 'The Guardian — Business', url: 'https://www.theguardian.com/business/rss', topic: 'business', publisherId: 'guardian', kind: 'publisher' },
  { id: 'nyt-world', name: 'The New York Times — World', url: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', topic: 'world', publisherId: 'nyt', kind: 'publisher' },
  { id: 'nyt-business', name: 'The New York Times — Business', url: 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml', topic: 'business', publisherId: 'nyt', kind: 'publisher' },
  { id: 'npr-world', name: 'NPR — World', url: 'https://feeds.npr.org/1004/rss.xml', topic: 'world', publisherId: 'npr', kind: 'publisher' },
  { id: 'dw-world', name: 'Deutsche Welle — World', url: 'https://rss.dw.com/rdf/rss-en-world', topic: 'world', publisherId: 'dw', kind: 'publisher' },
  { id: 'dw-business', name: 'Deutsche Welle — Business', url: 'https://rss.dw.com/rdf/rss-en-bus', topic: 'business', publisherId: 'dw', kind: 'publisher' },
  { id: 'france24', name: 'France 24', url: 'https://www.france24.com/en/rss', topic: 'world', publisherId: 'france24', kind: 'publisher' },
  { id: 'aljazeera', name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', topic: 'world', publisherId: 'aljazeera', kind: 'publisher' },
  { id: 'cnbc-world', name: 'CNBC — World', url: 'https://www.cnbc.com/id/100727362/device/rss/rss.html', topic: 'business', publisherId: 'cnbc', kind: 'publisher' },
  { id: 'cnbc-economy', name: 'CNBC — Economy', url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html', topic: 'business', publisherId: 'cnbc', kind: 'publisher' },
  { id: 'cbc-world', name: 'CBC News — World', url: 'https://www.cbc.ca/webfeed/rss/rss-world', topic: 'world', publisherId: 'cbc', kind: 'publisher' },
  { id: 'abc-au-world', name: 'ABC News (Australia) — Just In', url: 'https://www.abc.net.au/news/feed/51120/rss.xml', topic: 'world', publisherId: 'abc-au', kind: 'publisher' },
  // Official / primary sources
  { id: 'fed-press', name: 'Federal Reserve — press releases', url: 'https://www.federalreserve.gov/feeds/press_all.xml', topic: 'official', publisherId: 'fed', kind: 'publisher' },
  { id: 'ecb-press', name: 'European Central Bank — press', url: 'https://www.ecb.europa.eu/rss/press.html', topic: 'official', publisherId: 'ecb', kind: 'publisher' },
  { id: 'boe-news', name: 'Bank of England — news', url: 'https://www.bankofengland.co.uk/rss/news', topic: 'official', publisherId: 'boe', kind: 'publisher' },
  // Its feed refuses automated readers (403): read through a search of its news section only (the
  // whole site would bring pages such as its business hours).
  { id: 'imf-news', name: 'IMF — news', url: 'https://www.imf.org/en/News/RSS?Language=ENG', topic: 'official', publisherId: 'imf', kind: 'publisher', site: 'imf.org/en/News' },
  { id: 'un-news', name: 'UN News', url: 'https://news.un.org/feed/subscribe/en/news/all/rss.xml', topic: 'official', publisherId: 'un-news', kind: 'publisher' },
  { id: 'sec-press', name: 'SEC — press releases', url: 'https://www.sec.gov/news/pressreleases.rss', topic: 'official', kind: 'publisher' },
  { id: 'wto-news', name: 'WTO — latest news', url: 'https://www.wto.org/library/rss/latest_news_e.xml', topic: 'official', publisherId: 'wto', kind: 'publisher' },
  // Publishers' own feeds for subscription outlets (headline + summary; the article opens on the publisher's site).
  // The Journal's feeds moved to feeds.content.dowjones.io; the feeds.a.dj.com copies stopped on 27 January 2025 (checked 1 December 2026).
  { id: 'wsj-world', name: 'The Wall Street Journal — World', url: 'https://feeds.content.dowjones.io/public/rss/RSSWorldNews', fallbacks: ['https://feeds.a.dj.com/rss/RSSWorldNews.xml'], topic: 'world', publisherId: 'wsj', kind: 'publisher', paywalled: true },
  { id: 'wsj-markets', name: 'The Wall Street Journal — Markets', url: 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain', fallbacks: ['https://feeds.a.dj.com/rss/RSSMarketsMain.xml'], topic: 'business', publisherId: 'wsj', kind: 'publisher', paywalled: true },
  { id: 'wsj-business', name: 'The Wall Street Journal — Business', url: 'https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness', fallbacks: ['https://feeds.a.dj.com/rss/WSJcomUSBusiness.xml'], topic: 'business', publisherId: 'wsj', kind: 'publisher', paywalled: true },
  { id: 'wsj-tech', name: 'The Wall Street Journal — Technology', url: 'https://feeds.content.dowjones.io/public/rss/RSSWSJD', fallbacks: ['https://feeds.a.dj.com/rss/RSSWSJD.xml'], topic: 'business', publisherId: 'wsj', kind: 'publisher', paywalled: true },
  { id: 'marketwatch', name: 'MarketWatch — Top stories', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories', fallbacks: ['https://feeds.marketwatch.com/marketwatch/topstories/'], topic: 'business', publisherId: 'marketwatch', kind: 'publisher' },
  { id: 'ft-world', name: 'Financial Times — World', url: 'https://www.ft.com/world?format=rss', topic: 'world', publisherId: 'ft', kind: 'publisher', paywalled: true },
  { id: 'ft-markets', name: 'Financial Times — Markets', url: 'https://www.ft.com/markets?format=rss', topic: 'business', publisherId: 'ft', kind: 'publisher', paywalled: true },
  { id: 'ft-companies', name: 'Financial Times — Companies', url: 'https://www.ft.com/companies?format=rss', topic: 'business', publisherId: 'ft', kind: 'publisher', paywalled: true },
  { id: 'economist-finance', name: 'The Economist — Finance & economics', url: 'https://www.economist.com/finance-and-economics/rss.xml', topic: 'business', publisherId: 'economist', kind: 'publisher', paywalled: true },
  { id: 'economist-international', name: 'The Economist — International', url: 'https://www.economist.com/international/rss.xml', topic: 'world', publisherId: 'economist', kind: 'publisher', paywalled: true },
  { id: 'economist-business', name: 'The Economist — Business', url: 'https://www.economist.com/business/rss.xml', topic: 'business', publisherId: 'economist', kind: 'publisher', paywalled: true },
  { id: 'bloomberg-markets', name: 'Bloomberg — Markets', url: 'https://feeds.bloomberg.com/markets/news.rss', topic: 'business', publisherId: 'bloomberg', kind: 'publisher', paywalled: true },
  { id: 'bloomberg-politics', name: 'Bloomberg — Politics', url: 'https://feeds.bloomberg.com/politics/news.rss', topic: 'world', publisherId: 'bloomberg', kind: 'publisher', paywalled: true },
  { id: 'bloomberg-economics', name: 'Bloomberg — Economics', url: 'https://feeds.bloomberg.com/economics/news.rss', topic: 'business', publisherId: 'bloomberg', kind: 'publisher', paywalled: true },
  { id: 'nikkei-asia', name: 'Nikkei Asia', url: 'https://asia.nikkei.com/rss/feed/nar', topic: 'world', publisherId: 'nikkei', kind: 'publisher', paywalled: true },
  { id: 'wapo-world', name: 'The Washington Post — World', url: 'https://feeds.washingtonpost.com/rss/world', topic: 'world', publisherId: 'wapo', kind: 'publisher', paywalled: true },
  { id: 'politico', name: 'Politico — Politics', url: 'https://rss.politico.com/politics-news.xml', topic: 'world', publisherId: 'politico', kind: 'publisher' },
  { id: 'politico-eu', name: 'Politico Europe', url: 'https://www.politico.eu/feed/', topic: 'world', publisherId: 'politico', kind: 'publisher' },
  { id: 'axios', name: 'Axios', url: 'https://api.axios.com/feed/', topic: 'world', publisherId: 'axios', kind: 'publisher' },
  { id: 'scmp-world', name: 'South China Morning Post — World', url: 'https://www.scmp.com/rss/91/feed', topic: 'world', publisherId: 'scmp', kind: 'publisher' },
  { id: 'scmp-china', name: 'South China Morning Post — China', url: 'https://www.scmp.com/rss/4/feed', topic: 'world', publisherId: 'scmp', kind: 'publisher' },
  { id: 'japantimes', name: 'The Japan Times', url: 'https://www.japantimes.co.jp/feed/', topic: 'world', publisherId: 'japantimes', kind: 'publisher' },
  { id: 'hindu-intl', name: 'The Hindu — International', url: 'https://www.thehindu.com/news/international/feeder/default.rss', topic: 'world', publisherId: 'hindu', kind: 'publisher' },
  { id: 'hindu-business', name: 'The Hindu — Business', url: 'https://www.thehindu.com/business/feeder/default.rss', topic: 'business', publisherId: 'hindu', kind: 'publisher' },
  { id: 'straitstimes-asia', name: 'The Straits Times — Asia', url: 'https://www.straitstimes.com/news/asia/rss.xml', topic: 'world', publisherId: 'straitstimes', kind: 'publisher' },
  { id: 'cna', name: 'CNA', url: 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml', topic: 'world', publisherId: 'cna', kind: 'publisher' },
  { id: 'yonhap', name: 'Yonhap News Agency', url: 'https://en.yna.co.kr/RSS/news.xml', topic: 'world', publisherId: 'yonhap', kind: 'publisher' },
  { id: 'lemonde-en', name: 'Le Monde (English)', url: 'https://www.lemonde.fr/en/rss/une.xml', topic: 'world', publisherId: 'lemonde', kind: 'publisher' },
  { id: 'spiegel-intl', name: 'Der Spiegel International', url: 'https://www.spiegel.de/international/index.rss', topic: 'world', publisherId: 'spiegel', kind: 'publisher' },
  { id: 'euronews', name: 'Euronews', url: 'https://www.euronews.com/rss?format=mrss&level=theme&name=news', topic: 'world', publisherId: 'euronews', kind: 'publisher' },
  // The address its homepage advertises (the old /feed/ answers 404).
  { id: 'kyivindependent', name: 'The Kyiv Independent', url: 'https://kyivindependent.com/news-archive/rss/', topic: 'world', publisherId: 'kyivindependent', kind: 'publisher' },
  { id: 'timesofisrael', name: 'The Times of Israel', url: 'https://www.timesofisrael.com/feed/', topic: 'world', publisherId: 'timesofisrael', kind: 'publisher' },
  { id: 'foreignpolicy', name: 'Foreign Policy', url: 'https://foreignpolicy.com/feed/', topic: 'world', publisherId: 'foreignpolicy', kind: 'publisher' },
  { id: 'diplomat', name: 'The Diplomat', url: 'https://thediplomat.com/feed/', topic: 'world', publisherId: 'diplomat', kind: 'publisher' },
  { id: 'defensenews', name: 'Defense News', url: 'https://www.defensenews.com/arc/outboundfeeds/rss/', topic: 'world', publisherId: 'defensenews', kind: 'publisher' },
  // More official sources
  { id: 'whitehouse', name: 'The White House — news', url: 'https://www.whitehouse.gov/news/feed/', topic: 'official', kind: 'publisher' },
  { id: 'eu-council', name: 'Council of the EU — press releases', url: 'https://www.consilium.europa.eu/en/rss/pressreleases.ashx', topic: 'official', publisherId: 'eu', kind: 'publisher' },
  // NATO's RSS feed answers 404, and neither its homepage nor its news page advertises a feed (checked 1
  // December 2026): its news is read from the list its own news pages load (JSON, its 10 newest, each
  // dated by NATO; keyless, sent no cookie). Only when that list cannot be read is its main site searched
  // on Google News (site:nato.int also brings its commands' and agencies' subdomains: course catalogues,
  // archive pages, procurement notices; 94 results in a week against 15), labelled "headline search".
  { id: 'nato-news', name: 'NATO — news', url: NATO_NEWS_LIST, topic: 'official', kind: 'publisher', format: 'nato-json', site: 'www.nato.int', searchWhenDown: true },
  { id: 'boj-news', name: 'Bank of Japan — what’s new', url: 'https://www.boj.or.jp/en/rss/whatsnew.xml', topic: 'official', publisherId: 'boj', kind: 'publisher' },
  { id: 'rba-media', name: 'Reserve Bank of Australia — media releases', url: 'https://www.rba.gov.au/rss/rss-cb-media-releases.xml', topic: 'official', kind: 'publisher' },
];

const REFRESH_MS = 30 * 60_000;
// Headlines naming an entity (about three in four) are kept 14 days: profiles list 21 days of news and
// meeting signals read 14. The rest are kept 72 hours (the story window). At most 20,000 (about 16 MB
// of store.json); over that, the oldest go first.
const KEEP_DAYS = 14, UNTAGGED_HOURS = 72;
let MAX_ARTICLES = 20000;
const SIGNAL_KEEP_DAYS = 120;
const HOUR = 3600_000, DAY = 86400_000;

// ───────────────────────── Store ─────────────────────────
export interface StoredArticle {
  id: string; url: string; title: string; summary?: string;
  publisher: string; publisherId?: string; domain: string; tier: PublisherTier;
  published: string; firstSeen: string; feeds: string[]; topics: FeedTopic[];
  tags: Tag[]; key: string[]; cluster: string;
  /** First seen on the first run after the terminal was not running (or asleep) since this time. */ late?: string;
  /** Known only from a search (Google's date, not the publisher's own): an official one alone makes no story. */ viaSearch?: boolean;
}
/** How a feed was read this time: its listed address, an official fallback, an address its publisher's
 *  homepage advertises (found automatically), or a Google News search for its site (headline search). */
export type FeedVia = 'listed' | 'fallback' | 'found automatically' | 'headline search';
export interface FeedHealth {
  id: string; name: string; url: string; topic: FeedTopic; kind: FeedDef['kind']; ok?: boolean; lastAttempt?: string; lastOk?: string; lastError?: string; items?: number; added?: number;
  via?: FeedVia; newestItemAt?: string; frozen?: boolean; staleSince?: string; staleRuns?: number; discoveryAt?: string;
  /** No current headline from it since then (failing or frozen); `stoppedRecorded`: the change saying so is in the feed. */
  stoppedSince?: string; stoppedRecorded?: boolean;
}
export interface Evidence { articleId: string; title: string; url: string; publisher: string; tier: PublisherTier; date: string; }
export type SignalStatus = 'consistent' | 'differs-from-record' | 'not-in-record' | 'outcome-reported';
export interface NewsSignal {
  key: string; kind: SignalKind; entityId: string; entityName: string; person: string; role?: RoleClass; roleText?: string;
  evidence: Evidence[]; publishers: string[]; strength: 'single-source' | 'corroborated' | 'official';
  firstSeen: string; lastSeen: string; status?: SignalStatus; recordHolders?: string[]; relatedIds?: string[]; summary?: string;
}
/** What the first run after time off searched again, for the newsroom's status and the job's line. */
export interface Backfill {
  at: string; gapFrom: string; days: string[]; notSearched?: { from: string; to: string; days: number };
  windows: { day: string; feed: string; items: number; added: number; truncated: boolean; error?: string }[];
  sites: { site: string; from: string; to: string; items: number; added: number; truncated: boolean; error?: string; feed?: string }[];
  added: number; complete: boolean;
  /** A later try of an unfinished catch-up (only its failed searches), and what is still not done after it. */
  retry?: boolean; failedDays?: string[]; failedSites?: PendingSite[];
}
/** A site search of a catch-up, kept to be tried again. */
export interface PendingSite { site: string; from: string; to: string; feed: string; }

const articles = new Map<string, StoredArticle>();
const signals = new Map<string, NewsSignal>();
const baseHealth = (f: FeedDef): FeedHealth => ({ id: f.id, name: f.name, url: f.url, topic: f.topic, kind: f.kind });
const health = new Map<string, FeedHealth>(FEEDS.map((f) => [f.id, baseHealth(f)]));
let lastRun: { at: string; ok: number; failed: number; added: number } | null = null;
let lastBackfill: Backfill | null = null;
const STORE = path.join(DATA_DIR, 'news', 'store.json');
// Word → article ids, so clustering only compares headlines that share words.
const wordIndex = new Map<string, Set<string>>();
const indexArticle = (a: StoredArticle) => { for (const w of a.key) (wordIndex.get(w) || wordIndex.set(w, new Set()).get(w)!).add(a.id); };
const rebuildIndex = () => { wordIndex.clear(); for (const a of articles.values()) indexArticle(a); };

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    for (const a of j.articles || []) articles.set(a.id, a);
    for (const s of j.signals || []) signals.set(s.key, s);
    // A feed read another way last time (an address found automatically, a headline search) shows that
    // address until it is read again; its name and topic always come from the list.
    for (const h of j.feeds || []) {
      const base = health.get(h.id); if (!base) continue;
      const other = h.via && h.via !== 'listed' && h.via !== 'fallback';
      health.set(h.id, { ...base, ...h, name: h.via === 'found automatically' ? h.name : base.name, topic: base.topic, url: other ? h.url : base.url, kind: h.via === 'headline search' ? 'search' : base.kind });
    }
    lastRun = j.lastRun || null;
    lastBackfill = j.backfill || null;
  } catch { /* first run */ }
  rebuildIndex(); setFloor();
}
/** The saves asked for so far, one after another (a later one never lands before an earlier one). */
let saving: Promise<void> = Promise.resolve();
function save() {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const body = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), lastRun, backfill: lastBackfill, feeds: [...health.values()], articles: [...articles.values()], signals: [...signals.values()] });
  saving = saving.then(async () => {
    try { await fs.promises.writeFile(STORE + '.tmp', body); await fs.promises.rename(STORE + '.tmp', STORE); } catch { /* the next run saves again */ }
  });
  return saving;
}
/** Resolves once every save of the store asked for so far is on disk (a check before it removes its
 *  data folder or exits). */
export const newsSaved = () => saving;

// ───────────────────────── Tagger (built from the live graph) ─────────────────────────
const SHORT_OK = new Set(['US', 'USA', 'U.S', 'UK', 'U.K', 'UAE', 'DRC', 'PRC', 'ROK', 'DPRK', 'EU', 'UN', 'U.N', 'G7', 'G20', 'BP', 'GM', 'VW', 'J&J', 'P&G']);
const TICKERISH = /^[A-Z0-9.\-=]{1,6}$|\d|=F$/;
const KEEP_ACRONYM = new Set(['AMD', 'ASML', 'TSMC', 'SAP', 'BMW', 'LVMH', 'HSBC', 'BHP', 'BYD', 'CATL', 'ICBC', 'MUFG', 'ADNOC', 'TCS', 'RTX', 'ADM', 'PNC', 'PPG', 'BNP', 'AWS', 'BAE', 'GOP', 'DNC', 'CDU', 'CSU', 'SPD', 'AfD', 'LDP', 'CCP', 'CPC', 'BJP', 'LPC', 'NATO', 'OTAN', 'OPEC', 'BRICS', 'ASEAN', 'IMF', 'WTO', 'IBRD', 'LNG', 'WTI', 'TTF', 'ULSD', 'RBOB', 'HDFC', 'RBC', 'BofA', 'UAE', 'DPRK', 'DRC', 'PRC', ...SHORT_OK]);
// Company and party names that are also ordinary words need supporting context.
const COMMON_WORDS = new Set(['apple', 'amazon', 'meta', 'shell', 'visa', 'oracle', 'alphabet', 'vale', 'reliance', 'intel', 'ford', 'chase', 'coke', 'novo', 'lilly', 'mercedes', 'leonardo', 'freeport', 'claro', 'zara', 'micron', 'caterpillar', 'deere', 'hershey', 'goldman', 'berkshire', 'roche', 'chevron', 'target', 'conoco', 'reform', 'labour', 'greens', 'conservatives', 'liberals', 'democrats', 'republicans', 'renaissance', 'tories', 'congress']);
const DROP_ALIAS = new Set(['Total', 'Iron', 'Travel', 'Tourism', 'Cars', 'Vehicles', 'Autos', 'Gas', 'Soy', 'Ni', 'Co', 'Li', 'Rio', 'LA', 'DC', 'Washington', 'X', 'INC', 'PT', 'DoC', 'Chips', 'Dairy']);
// Capitals used as shorthand for governments ("Beijing says…").
const METONYMS: Record<string, string> = {
  Washington: 'USA', Beijing: 'CHN', Moscow: 'RUS', Kremlin: 'RUS', Kyiv: 'UKR', Kiev: 'UKR', Tehran: 'IRN', Pyongyang: 'PRK', Seoul: 'KOR', Tokyo: 'JPN', Taipei: 'TWN',
  'New Delhi': 'IND', Islamabad: 'PAK', Kabul: 'AFG', Ankara: 'TUR', Riyadh: 'SAU', Cairo: 'EGY', Caracas: 'VEN', Havana: 'CUB', Brasília: 'BRA', Brasilia: 'BRA', Ottawa: 'CAN',
  Canberra: 'AUS', Damascus: 'SYR', Baghdad: 'IRQ', Beirut: 'LBN', Minsk: 'BLR', Warsaw: 'POL', Budapest: 'HUN', Hanoi: 'VNM', Manila: 'PHL', Jakarta: 'IDN', Bangkok: 'THA',
  Khartoum: 'SDN', 'Addis Ababa': 'ETH', Nairobi: 'KEN', Pretoria: 'ZAF', Abuja: 'NGA', Doha: 'QAT', 'Abu Dhabi': 'ARE', Tbilisi: 'GEO', Yerevan: 'ARM', Baku: 'AZE',
  Kinshasa: 'COD', Goma: 'COD', Brazzaville: 'COG', Berlin: 'DEU', Paris: 'FRA', 'Downing Street': 'GBR', Westminster: 'GBR', Whitehall: 'GBR', 'White House': 'USA', Élysée: 'FRA', Elysee: 'FRA', Zhongnanhai: 'CHN',
};
const EXTRA_TERMS: [string, string][] = [['Northern Ireland', 'country:GBR'], ['Scotland', 'country:GBR'], ['Wales', 'country:GBR'], ['England', 'country:GBR'], ['Gaza', 'country:PSE'], ['West Bank', 'country:PSE'], ['Latin America', 'region:americas'], ['South America', 'region:americas'], ['North America', 'region:americas'], ['Central America', 'region:americas'], ['Washington state', 'state:US-WA'], ['Washington State', 'state:US-WA']];

const stripCompany = (n: string) => {
  let s = n.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/^The\s+/, '').trim();
  for (let i = 0; i < 3; i++) s = s.replace(/,?\s+(Inc\.?|Incorporated|Corporation|Corp\.?|plc|PLC|p\.l\.c\.|SE|AG|GmbH|Co\.,?\s*Ltd\.?|Co\.|Ltd\.?|Limited|Group|Holdings?|N\.V\.|S\.A\.B\. de C\.V\.|S\.A\.|S\.p\.A\.|ASA|A\/S|AB|Company|& Co\.)$/, '').trim();
  return s;
};

let tagger: Tagger | null = null;
const homeCache = new Map<string, string | undefined>();
function homeOf(id: string): string | undefined {
  if (homeCache.has(id)) return homeCache.get(id);
  const e = getEntity(id); let h: string | undefined;
  if (!e || e.type === 'country' || e.type === 'region') h = undefined;
  else if (e.type === 'state' || e.type === 'county') h = 'country:USA';
  else if (e.type === 'party' || e.type === 'city') h = e.parentId?.startsWith('country:') ? e.parentId : homeOf(e.parentId || '');
  else if (e.type === 'company') h = e.attrs?.hqCountry;
  else if (e.type === 'person') {
    for (const t of ['head_of_state', 'head_of_government', 'holds_office', 'leads', 'belongs_to_party'] as const) {
      const r = relsOfType(id, t, 'out')[0]; if (!r) continue;
      const to = getEntity(r.to); h = to?.type === 'country' ? to.id : homeOf(r.to); if (h) break;
    }
  }
  homeCache.set(id, h); return h;
}
const TYPE_RANK: Record<string, number> = { country: 5, igo: 4, company: 3, party: 2, state: 1 };
const typeRank = (id: string) => (TYPE_RANK[id.split(':')[0]] || 0) + (id.startsWith('country:') && getEntity(id)?.attrs?.independent ? 1 : 0);
const FIRST_NAMES = new Set(['Chad', 'Jordan', 'Georgia', 'Israel', 'Victoria', 'Austin', 'Charlotte', 'Florence']);
// Family name first (Xi Jinping → "Xi"); elsewhere the last word is the surname.
const FAMILY_FIRST = new Set(['country:CHN', 'country:TWN', 'country:KOR', 'country:PRK', 'country:VNM', 'country:KHM', 'country:SGP']);
const COMMON_SURNAME = new Set(['lee', 'kim', 'park', 'wang', 'li', 'zhang', 'chen', 'liu', 'smith', 'johnson', 'brown', 'jones', 'khan', 'singh', 'ali', 'ahmed', 'hassan', 'nguyen', 'garcia', 'rodriguez', 'martinez', 'lopez', 'gonzalez', 'perez', 'sanchez', 'sánchez', 'silva', 'santos', 'king', 'young', 'white', 'green', 'rice', 'may', 'bush', 'love', 'hope', 'grant', 'banks', 'price', 'little', 'long', 'rich', 'case', 'hill', 'moon', 'rubio']);

export function buildTagger(): Tagger {
  homeCache.clear();
  const specs: TermSpec[] = [];
  const add = (text: string, id: string, via: TermSpec['via'], o: Partial<TermSpec> = {}) => {
    if (!text || text.length < 2) return;
    specs.push({ text, ids: [id], caseSensitive: true, via, firstName: FIRST_NAMES.has(text) || undefined, ...o });
  };
  const aliasOk = (a: string) => !DROP_ALIAS.has(a) && (KEEP_ACRONYM.has(a) || (!TICKERISH.test(a) && a.length >= 3));
  for (const e of entities.values()) {
    switch (e.type) {
      case 'country':
        add(e.name, e.id, 'name');
        for (const a of e.aliases || []) if (aliasOk(a) && (a.length >= 4 || SHORT_OK.has(a))) add(a, e.id, 'alias');
        break;
      case 'region': if (e.name !== 'Americas' && e.name !== 'Antarctica') add(e.name, e.id, 'name'); break;
      case 'state': if (e.name !== 'Washington') add(e.name, e.id, 'name'); break;
      case 'igo': add(e.name, e.id, 'name'); for (const a of e.aliases || []) if (aliasOk(a) || SHORT_OK.has(a)) add(a, e.id, 'alias'); break;
      case 'company': {
        for (const [n, via] of [[stripCompany(e.name), 'name'], ...(e.aliases || []).filter(aliasOk).map((a) => [a, 'alias'])] as [string, TermSpec['via']][]) {
          const single = !/\s/.test(n);
          add(n, e.id, via, { context: single && COMMON_WORDS.has(n.toLowerCase()) ? 'business' : undefined });
        }
        break;
      }
      case 'person':
        for (const n of [e.name, ...(e.aliases || [])]) if (n.trim().split(/\s+/).length >= 2 && !/^\p{Ll}/u.test(n)) add(n, e.id, n === e.name ? 'name' : 'alias');
        break;
      case 'party': {
        for (const [n, via] of [[e.name.replace(/\s*\([^)]*\)/, ''), 'name'], ...(e.aliases || []).filter((a) => aliasOk(a)).map((a) => [a, 'alias'])] as [string, TermSpec['via']][]) {
          const single = !/\s/.test(n);
          add(n, e.id, via, { context: single && (COMMON_WORDS.has(n.toLowerCase()) || !KEEP_ACRONYM.has(n)) ? 'politics' : undefined });
        }
        break;
      }
      case 'commodity': {
        const names = [e.name.replace(/\s*\([^)]*\)/, ''), ...(e.aliases || []).filter((a) => (aliasOk(a) && !/^[A-Z]{2,4}$/.test(a)) || ['LNG', 'WTI', 'TTF'].includes(a))];
        for (const n of names) add(n, e.id, n === names[0] ? 'name' : 'alias', { caseSensitive: /^[A-Z]{2,}$/.test(n), context: 'commodity' });
        break;
      }
    }
  }
  // Sitting heads of state and government are usually named by surname alone ("Trump and Xi meet").
  const surnames = new Map<string, Set<string>>();
  for (const e of entities.values()) {
    if (e.type !== 'country') continue;
    for (const t of ['head_of_state', 'head_of_government'] as const) for (const r of relsOfType(e.id, t, 'in')) {
      if (r.validTo) continue;
      const p = getEntity(r.from); if (!p) continue;
      const words = p.name.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '').trim().split(/\s+/).filter((w) => !/^(Jr\.?|Sr\.?|II|III|bin|al|de|von|van)$/i.test(w));
      if (words.length < 2) continue;
      const sn = FAMILY_FIRST.has(e.id) ? words[0] : words[words.length - 1];
      if ((sn.length < 4 && sn !== 'Xi') || COMMON_SURNAME.has(sn.toLowerCase()) || !/^\p{Lu}/u.test(sn)) continue;
      (surnames.get(sn) || surnames.set(sn, new Set()).get(sn)!).add(p.id);
    }
  }
  for (const [sn, ids] of surnames) if (ids.size === 1) add(sn, [...ids][0], 'surname');
  for (const c of worldCountries) {
    const id = `country:${c.cca3}`; if (!getEntity(id) || !c.independent) continue;
    for (const d of [c.demonyms?.eng?.m, c.demonyms?.eng?.f]) if (d && d.length > 3) add(d, id, 'demonym');
  }
  for (const [n, iso] of Object.entries(METONYMS)) if (getEntity(`country:${iso}`)) add(n, `country:${iso}`, 'capital');
  for (const [n, id] of EXTRA_TERMS) if (getEntity(id)) add(n, id, 'name');
  // "Congo" alone could be either Congo: tagged only when other words settle it.
  add('Congo', 'country:COD', 'alias'); add('Congo', 'country:COG', 'alias');
  return new Tagger(specs, homeOf, typeRank);
}

// ───────────────────────── Ingest ─────────────────────────
const idFor = (url: string) => crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
const hostOf = (u?: string) => { try { return u ? cleanDomain(new URL(u).hostname) : ''; } catch { return ''; } };
const iso = (ms: number) => new Date(ms).toISOString();
const dayOf = (ms: number) => iso(ms).slice(0, 10);
const nextDay = (d: string) => dayOf(Date.parse(`${d}T00:00:00Z`) + DAY);
const fmtTime = (s: string | number) => `${iso(typeof s === 'number' ? s : Date.parse(s)).slice(0, 16).replace('T', ' ')} UTC`;

/** Store a feed's headlines. `late`: this run follows time off; headlines published before `before`
 *  were missed while the terminal was not running, and are marked so. */
function ingest(feed: FeedDef, body: string | FeedItem[], now: string, late?: { since: string; before: number }) {
  const items = typeof body === 'string' ? parseFeed(body) : body;
  const cutoff = Date.now() - KEEP_DAYS * 86400_000;
  let added = 0;
  const fixed = feed.publisherId ? publisherById.get(feed.publisherId) : undefined;
  for (const it of items) {
    // Search feeds name the original publisher in <source>; publisher feeds are the publisher.
    const domain = feed.kind === 'search' ? hostOf(it.sourceUrl) || hostOf(it.url) : hostOf(it.url) || fixed?.domains[0] || '';
    const pub = fixed || publisherForDomain(domain) || publisherForName(it.sourceName);
    const publisher = pub?.name || it.sourceName || domain;
    const title = stripPublisherSuffix(it.title, it.sourceName || pub?.name);
    if (title.length < 12) continue;
    const published = it.published && Date.parse(it.published) <= Date.now() + 3600_000 ? it.published : now;
    if (Date.parse(published) < cutoff || Date.parse(published) < floor) continue;
    const url = canonicalUrl(it.url);
    const id = idFor(url);
    const prev = articles.get(id);
    if (prev) {
      if (!prev.feeds.includes(feed.id)) prev.feeds.push(feed.id); if (!prev.topics.includes(feed.topic)) prev.topics.push(feed.topic);
      // The publisher's own feed lists one a search found first: its date is the publisher's.
      if (prev.viaSearch && feed.kind !== 'search') { prev.viaSearch = undefined; prev.published = published; }
      continue;
    }
    const tier: PublisherTier = pub?.tier || tierForDomain(domain);
    const summary = feed.kind === 'search' ? undefined : it.summary && it.summary !== title ? it.summary.slice(0, 320) : undefined;
    const key = titleKey(title);
    const tags = tagger ? tagger.tag(title, summary) : [];
    // One naming no entity is kept 72 hours: an older one would be dropped again at the end of the run (and counted as new on every run).
    if (!tags.length && Date.parse(published) < Date.now() - UNTAGGED_HOURS * HOUR) continue;
    const a: StoredArticle = { id, url: it.url, title, summary, publisher, publisherId: pub?.id, domain, tier, published, firstSeen: now, feeds: [feed.id], topics: [feed.topic], tags, key, cluster: id };
    if (feed.kind === 'search') a.viaSearch = true;
    if (late && Date.parse(published) < late.before) a.late = late.since;
    // Same story already stored (another outlet, or a re-worded headline)? Join its cluster.
    const t = Date.parse(published);
    const shared = new Map<string, number>();
    for (const w of key) for (const other of wordIndex.get(w) || []) shared.set(other, (shared.get(other) || 0) + 1);
    let best: StoredArticle | undefined; let bestShared = 2;
    for (const [oid, n] of shared) {
      if (n <= bestShared) continue;
      const b = articles.get(oid);
      if (b && Math.abs(Date.parse(b.published) - t) < 72 * 3600_000 && sameStory(key, b.key)) { best = b; bestShared = n; }
    }
    if (best) a.cluster = best.cluster;
    articles.set(id, a); indexArticle(a); added++;
  }
  return { items: items.length, added };
}

function prune() {
  const cutoff = Date.now() - KEEP_DAYS * 86400_000, untagged = Date.now() - UNTAGGED_HOURS * HOUR;
  for (const [id, a] of articles) { const p = Date.parse(a.published); if (p < cutoff || (!a.tags.length && p < untagged)) articles.delete(id); }
  if (articles.size > MAX_ARTICLES) {
    const sorted = [...articles.values()].sort((a, b) => b.published.localeCompare(a.published));
    for (const a of sorted.slice(MAX_ARTICLES)) articles.delete(a.id);
  }
  rebuildIndex(); setFloor();
}
/** A full store keeps its newest headlines: one older than all of them would be dropped again at the
 *  end of the run, and counted as new on every run (feeds keep listing it). After a catch-up fills the
 *  store, such headlines are not taken in. */
let floor = 0;
function setFloor() {
  floor = 0;
  if (articles.size < MAX_ARTICLES) return;
  let min = Infinity; for (const a of articles.values()) min = Math.min(min, Date.parse(a.published));
  floor = Number.isFinite(min) ? min : 0;
}

// ───────────────────────── Reading a feed: frozen, moved and refused feeds ─────────────────────────
// A feed is read from the address found automatically (if one was), then its listed address, then its
// official fallbacks. An answer whose newest headline is older than the feed's own rhythm allows
// (frozenAfter) is frozen: the next address is tried. A feed that moved (404 or 410), or stayed frozen
// for three runs, gets RSS autodiscovery on its publisher's homepage, at most once a day; an address
// found is kept and labelled "found automatically". A feed its publisher's CDN refuses (403) is read
// through a Google News search for its site instead, labelled "headline search".
const ACCEPT = { Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5' };
const GAPS_KV = 'news:feed-gaps';
const foundKv = (id: string) => `news:feed-url:${id}`;
const statusOf = (e: any) => Number(/^(\d{3}) from /.exec(String(e?.message || ''))?.[1]) || undefined;
/** The site a feed's publisher is on (for autodiscovery and site: searches). An official source is
 *  searched on its feed's own site (news.un.org, consilium.europa.eu): its institution's whole domain
 *  (un.org, europa.eu) also lists job vacancies, legal texts and video pages, and each of those would
 *  become an "official story" (checked 1 December 2026: 34 of 100 un.org results were UN Careers). */
const siteOf = (f: FeedDef) => f.site || (f.topic === 'official' && f.kind === 'publisher' ? hostOf(f.url) : '') || (f.publisherId && publisherById.get(f.publisherId)?.domains[0]) || hostOf(f.url);
interface RunCtx { t: number; gaps: Record<string, LearntSpacing>; memo: Map<string, Promise<string>>; }
interface Read { url: string; via: FeedVia; items: FeedItem[]; sp: Spacing; kind: FeedDef['kind']; }
type ReadResult = { ok: true; read: Read } | { ok: false; error: string; frozen?: { url: string; newest: number } };
/** One request per address per run, however many feeds share it (CNBC's two feeds, one site search). */
const fetchFeed = (ctx: RunCtx, url: string, headers: Record<string, string> = ACCEPT) => { let p = ctx.memo.get(url); if (!p) { p = fetchText(url, headers, 20000); ctx.memo.set(url, p); } return p; };
/** NATO's news list as feed items: title, address and day (its pageDate), and its summary (cut as a
 *  feed's is when stored). Nothing else of it is kept (no image, no article text). */
export function parseNatoList(text: string): FeedItem[] {
  const j = JSON.parse(text);
  if (!Array.isArray(j?.pages)) throw new Error('no list of pages');
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const out: FeedItem[] = [];
  for (const p of j.pages) {
    const title = decodeEntities(String(p?.title || '')).trim(), link = String(p?.link || '').trim();
    if (!title || !link.startsWith('/')) continue;
    const m = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(String(p?.pageDate || '').trim()); const mi = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
    const url = new URL(link, 'https://www.nato.int'); url.searchParams.delete('selectedLocale');
    // A day without a time: noon UTC, as the terminal dates days elsewhere, so it reads as that day from the
    // Americas to Asia (midnight UTC is the evening before in the Americas).
    out.push({ title, url: url.toString(), ...(m && mi >= 0 ? { published: new Date(Date.UTC(Number(m[3]), mi, Number(m[1]), 12)).toISOString() } : {}), ...(p?.description ? { summary: decodeEntities(String(p.description)).trim() } : {}), sourceName: 'NATO', sourceUrl: 'https://www.nato.int' });
  }
  return out;
}
async function tryAddress(ctx: RunCtx, f: FeedDef, url: string): Promise<{ items: FeedItem[]; sp: Spacing; frozen: boolean } | { error: string; status?: number }> {
  const natoList = f.format === 'nato-json' && url === f.url;
  let xml: string;
  try { xml = await fetchFeed(ctx, url, natoList ? { Accept: 'application/json' } : ACCEPT); } catch (e: any) { return { error: String(e?.message || e).slice(0, 200), status: statusOf(e) }; }
  let items: FeedItem[];
  if (natoList) { try { items = parseNatoList(xml); } catch { return { error: `not NATO’s news list: ${whatCameInstead(xml)}` }; } }
  else items = parseFeed(xml);
  if (!items.length) {
    if (natoList) return { error: 'NATO’s news list is empty' };
    // A site search that matched nothing in the last day is an empty channel: read, no headline today
    // (NATO's or the IMF's news on a quiet weekend). A wire service with none, or any other empty
    // answer (a page that is not a feed), is a failure.
    if (!f.wire && url.startsWith('https://news.google.com/rss/search') && /<rss\b[^>]*>\s*<channel\b/i.test(xml)) return { items: [], sp: { n: 0 }, frozen: false };
    return { error: 'No items in feed' };
  }
  const sp = feedSpacing(items, ctx.t);
  // Undated headlines (a few feeds have none) say nothing about whether a feed still updates.
  return { items, sp, frozen: sp.newest !== undefined && ctx.t - sp.newest > frozenAfter(sp, ctx.gaps[f.id]) };
}
/** Learnt from a current answer: the feed's usual gap and longest quiet spell (feeds listing one or
 *  two headlines: the time between their newest headlines over the runs). */
function learnSpacing(ctx: RunCtx, id: string, sp: Spacing) {
  const prev = ctx.gaps[id] && ctx.t - ctx.gaps[id].at < 180 * DAY ? ctx.gaps[id] : undefined;
  const spell = sp.n < 3 && prev?.newest && sp.newest && sp.newest > prev.newest ? sp.newest - prev.newest : 0;
  ctx.gaps[id] = { median: sp.median ?? prev?.median, longest: Math.max(sp.longest ?? 0, prev?.longest ?? 0, spell) || undefined, newest: sp.newest ?? prev?.newest, at: ctx.t };
}
async function discover(ctx: RunCtx, f: FeedDef, tried: Set<string>): Promise<{ read: Read; homepage: string } | undefined> {
  const homepage = `https://${siteOf(f).split('/')[0]}/`;
  let html: string;
  try { html = await fetchFeed(ctx, homepage, { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' }); } catch { return undefined; }
  for (const url of feedLinks(html, homepage).filter((u) => !tried.has(u)).slice(0, 3)) {
    const r = await tryAddress(ctx, f, url);
    if (!('error' in r) && !r.frozen) return { homepage, read: { url, via: 'found automatically', items: r.items, sp: r.sp, kind: f.kind } };
  }
  return undefined;
}
async function readFeed(ctx: RunCtx, f: FeedDef, h: FeedHealth): Promise<ReadResult> {
  const addrs: { url: string; via: FeedVia }[] = [];
  const add = (url: string | undefined, via: FeedVia) => { if (url && !addrs.some((a) => a.url === url)) addrs.push({ url, via }); };
  add(kvGet<{ url?: string } | null>(foundKv(f.id), null)?.url, 'found automatically');
  add(f.url, 'listed'); for (const u of f.fallbacks || []) add(u, 'fallback');
  let error = '', gone = false, refused = false; let frozen: { url: string; via: FeedVia; newest: number } | undefined;
  let firstError: string | undefined; // the address normally read did not answer (rather than answering with old headlines)
  for (const a of addrs) {
    const r = await tryAddress(ctx, f, a.url);
    if ('error' in r) { error = r.error; if (a === addrs[0]) firstError = r.error; gone ||= r.status === 404 || r.status === 410; refused ||= r.status === 403; continue; }
    if (r.frozen) { if (!frozen || r.sp.newest! > frozen.newest) frozen = { url: a.url, via: a.via, newest: r.sp.newest! }; continue; }
    return { ok: true, read: { url: a.url, via: a.via, items: r.items, sp: r.sp, kind: f.kind } };
  }
  if (f.kind === 'publisher' && (gone || (frozen && (h.staleRuns ?? 0) + 1 >= 3)) && (!h.discoveryAt || ctx.t - Date.parse(h.discoveryAt) >= DAY)) {
    h.discoveryAt = iso(ctx.t);
    const d = await discover(ctx, f, new Set(addrs.map((a) => a.url)));
    if (d) { kvSet(foundKv(f.id), { url: d.read.url, foundAt: iso(ctx.t), homepage: d.homepage }); return { ok: true, read: d.read }; }
  }
  // Refused by its CDN, or (searchWhenDown) its own list not read: its site through a headline search.
  if (f.kind === 'publisher' && (refused || (f.searchWhenDown && !frozen))) {
    const url = gn(`site:${siteOf(f)} when:1d`);
    const r = await tryAddress(ctx, f, url);
    if (!('error' in r) && !r.frozen) return { ok: true, read: { url, via: 'headline search', items: r.items, sp: r.sp, kind: 'search' } };
    error = `${error}; its headline search: ${'error' in r ? r.error : 'no current headline'}`;
  }
  // Frozen: the address normally read answers, with old headlines only. When that address did not
  // answer at all, its error is what is wrong; an older address still answering with old headlines
  // (the Journal's feeds.a.dj.com copies) is said beside it, not instead of it.
  if (frozen && firstError !== undefined) return { ok: false, error: `${firstError}; ${frozen.via === 'fallback' ? 'its older address' : 'another of its addresses'} answers, but its newest headline is from ${fmtTime(frozen.newest)}` };
  if (frozen) return { ok: false, frozen: { url: frozen.url, newest: frozen.newest }, error: `frozen since ${dayOf(frozen.newest)}: its newest headline is from ${fmtTime(frozen.newest)}${addrs.length > 1 ? `; ${addrs.length} addresses tried` : ''}` };
  return { ok: false, error: error || 'Feed unavailable' };
}

// ───────────────────────── Catch-up after time off ─────────────────────────
// The wire searches ask Google News for the last day and publisher feeds list their latest 10–100
// headlines, so after the terminal was off or asleep for more than 2 hours the first run searches the
// gap again: each of the five wire searches for each whole day of it (after:/before:, newest day first,
// at most 5 days; Google reads those dates as US Pacific days), and one site search over the gap for
// each publisher whose feed no longer reaches back to its start (at most 20, the most trusted first).
// Headlines found this way are marked found late; a day or site searched is not searched again.
const BACKFILL_DAYS = 5, BACKFILL_SITES = 20, LATE_CAP = 60;
/** Google News reads after:/before: dates as US Pacific days (a day starts at 08:00 UTC in winter,
 *  07:00 in summer; checked 1 December 2026: after:2026-11-26 before:2026-11-27 listed headlines from
 *  26 Nov 08:05 to 27 Nov 07:08 UTC). The gap's first day is the Pacific day it began on, counted at
 *  UTC−8 so a window never starts after the gap did. */
const PACIFIC = 8 * HOUR;
/** The days to search again after time off since `gapFrom`, newest first: from the day before now (the
 *  regular search covers the last 24 hours) back to the Pacific day the gap began on. */
function searchDays(gapFrom: number, t: number) {
  const days: string[] = [];
  for (let d = dayOf(t - DAY); d >= dayOf(gapFrom - PACIFIC); d = dayOf(Date.parse(`${d}T00:00:00Z`) - DAY)) days.push(d);
  return days;
}
/** How long the terminal was not running, asleep or stalled since `since` (the gaps the scheduler
 *  recorded, kept across restarts), and when the last of them ended. A run that failed or was stale
 *  while the terminal ran is not time off: nothing it finds was missed while the terminal was off. */
function timeOff(since: number) {
  let ms = 0, end = 0;
  for (const g of gaps()) {
    const from = Date.parse(g.from), to = Date.parse(g.to);
    if (!(to > since)) continue;
    ms += to - Math.max(from, since); end = Math.max(end, to);
  }
  return { ms, end };
}
const DAYS_KV = 'news:backfill-days', SITES_KV = 'news:backfill-sites';
/** `retry`: a later try of an unfinished catch-up: only the days and site searches that failed. */
async function backfill(ctx: RunCtx, gapFrom: number, answers: Map<string, { oldest?: number; read: boolean }>, late: { since: string; before: number }, retry?: { days: string[]; sites: PendingSite[] }): Promise<Backfill> {
  const t = ctx.t, now = iso(t);
  const days = retry ? retry.days : searchDays(gapFrom, t);
  const searched = retry ? days : days.slice(0, BACKFILL_DAYS), skipped = retry ? [] : days.slice(BACKFILL_DAYS);
  const doneDays = new Set(kvGet<string[]>(DAYS_KV, [])), doneSites = new Set(kvGet<string[]>(SITES_KV, []));
  const r: Backfill = { at: now, gapFrom: iso(gapFrom), days: searched.filter((d) => !doneDays.has(d)), windows: [], sites: [], added: 0, complete: true, ...(retry ? { retry: true } : {}) };
  const wires = FEEDS.filter((f) => f.wire && f.site);
  const tasks: { url: string; feed: FeedDef; done: (items: number, added: number, error?: string) => void }[] = [];
  for (const d of r.days) for (const f of wires) {
    tasks.push({ url: gn(`site:${f.site} after:${d} before:${nextDay(d)}`), feed: { ...f, kind: 'search' }, done: (items, added, error) => r.windows.push({ day: d, feed: f.id, items, added, truncated: items >= 100, error }) });
  }
  // Publisher feeds whose oldest headline this run is newer than the gap start (or that could not be read).
  const from = searched.length ? searched.at(-1)! : dayOf(gapFrom - PACIFIC);
  const wireSites = new Set(wires.map((f) => f.site));
  const sites = new Map<string, { f: FeedDef; to: string; rank: number }>();
  for (const f of FEEDS) {
    if (f.wire) continue;
    const a = answers.get(f.id); const site = siteOf(f);
    if (!a || !site || wireSites.has(site) || (a.read && a.oldest !== undefined && a.oldest <= gapFrom)) continue;
    const to = a.read && a.oldest !== undefined ? nextDay(dayOf(a.oldest)) : nextDay(dayOf(t));
    const prev = sites.get(site);
    const rank = TIER_INFO[(f.publisherId && publisherById.get(f.publisherId)?.tier) || tierForDomain(site)].rank;
    if (!prev || to > prev.to) sites.set(site, { f, to, rank });
  }
  const siteKey = (site: string) => `${site}|${r.gapFrom}`;
  const siteTask = (site: string, f: FeedDef, sFrom: string, to: string) => tasks.push({ url: gn(`site:${site} after:${sFrom} before:${to}`), feed: { ...f, kind: 'search' },
    done: (items, added, error) => { r.sites.push({ site, from: sFrom, to, items, added, truncated: items >= 100, error, feed: f.id }); if (!error) doneSites.add(siteKey(site)); } });
  if (retry) { for (const x of retry.sites) { const f = FEEDS.find((y) => y.id === x.feed); if (f && !doneSites.has(siteKey(x.site))) siteTask(x.site, f, x.from, x.to); } }
  else for (const [site, x] of [...sites].filter(([site]) => !doneSites.has(siteKey(site))).sort((a, b) => a[1].rank - b[1].rank).slice(0, BACKFILL_SITES)) siteTask(site, x.f, from, x.to);
  // Two at a time (news.google.com's own limit in server/net.ts paces them further).
  const queue = [...tasks];
  await Promise.all([0, 1].map(async () => {
    for (let k = queue.shift(); k; k = queue.shift()) {
      try {
        const body = await fetchFeed(ctx, k.url); const items = parseFeed(body);
        // An answer that is not a feed (Google's "unusual traffic" page answers 200) fails, as in tryAddress,
        // and so does a wire service with nothing in a whole day: the search is tried again, never taken as done.
        if (!items.length && (k.feed.wire || !/<rss\b[^>]*>\s*<channel\b/i.test(body))) throw new Error(/<rss\b/i.test(body) ? 'No items in feed' : `not a feed: ${whatCameInstead(body)}`);
        const g = ingest(k.feed, items, now, late); r.added += g.added; k.done(g.items, g.added);
      } catch (e: any) { r.complete = false; k.done(0, 0, String(e?.message || e).slice(0, 160)); }
    }
  }));
  for (const d of r.days) if (r.windows.filter((w) => w.day === d && !w.error).length === wires.length) doneDays.add(d);
  kvSet(DAYS_KV, [...doneDays].sort().slice(-40)); kvSet(SITES_KV, [...doneSites].slice(-400));
  r.failedDays = r.days.filter((d) => !doneDays.has(d));
  r.failedSites = r.sites.filter((x) => x.error && x.feed).map((x) => ({ site: x.site, from: x.from, to: x.to, feed: x.feed! }));
  if (skipped.length) {
    r.notSearched = { from: skipped.at(-1)!, to: skipped[0], days: skipped.length };
    recordChange({ key: `source:news-backfill:not-searched:${r.gapFrom}`, kind: 'source', entityIds: [], sourceId: 'terminal-audit', quality: 'live', importance: 4, at: now,
      title: `News from ${skipped.at(-1)} to ${skipped[0]} was not searched again: the terminal was not running for ${days.length + 1} days, and only the last ${BACKFILL_DAYS} are searched`,
      detail: `Not running since ${fmtTime(gapFrom)}. The ${BACKFILL_DAYS} most recent days were searched again through the wire searches; headlines from before them may be missing. Importance 4: a gap in the news record.` });
  }
  return r;
}

// ───────────────────────── The run ─────────────────────────
let running: Promise<void> | null = null;
/** Read every feed (and, after time off, search the gap again), then update stories, signals and the
 *  change feed. `gapFrom`: the start of the last run that worked, when the terminal was off since;
 *  `backAt`: when it came back (headlines published after that were not missed while it was off). */
export function refreshNews(o: { gapFrom?: number; backAt?: number; behind?: LateWhy; retry?: { days: string[]; sites: PendingSite[] } } = {}) {
  if (running) return running;
  running = (async () => {
    if (!tagger) tagger = buildTagger();
    const t = Date.now(); const now = iso(t);
    const ctx: RunCtx = { t, gaps: kvGet<Record<string, LearntSpacing>>(GAPS_KV, {}), memo: new Map() };
    const late = o.gapFrom !== undefined ? { since: iso(o.gapFrom), before: Math.min(t - REFRESH_MS, o.backAt ?? t) } : undefined;
    let ok = 0, failed = 0, added = 0;
    const answers = new Map<string, { oldest?: number; read: boolean }>();
    const queue = [...FEEDS];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const h = health.get(f.id)!; h.lastAttempt = iso(Date.now());
        const r = await readFeed(ctx, f, h);
        if (r.ok) {
          const g = ingest({ ...f, kind: r.read.kind }, r.read.items, now, late);
          learnSpacing(ctx, f.id, r.read.sp);
          Object.assign(h, { ok: true, lastOk: h.lastAttempt, lastError: undefined, items: g.items, added: g.added, via: r.read.via, url: r.read.url, kind: r.read.kind,
            name: r.read.via === 'found automatically' ? `${f.name} · address found automatically` : f.name,
            newestItemAt: r.read.sp.newest !== undefined ? iso(r.read.sp.newest) : undefined, frozen: false, staleSince: undefined, staleRuns: 0 });
          answers.set(f.id, { oldest: r.read.sp.oldest, read: true });
          ok++; added += g.added;
        } else {
          Object.assign(h, { ok: false, lastError: r.error, frozen: !!r.frozen, name: f.name, url: f.url, kind: f.kind, via: undefined });
          if (r.frozen) { h.staleSince ??= now; h.staleRuns = (h.staleRuns ?? 0) + 1; h.newestItemAt = iso(r.frozen.newest); h.url = r.frozen.url; }
          answers.set(f.id, { read: false });
          failed++;
        }
      }
    };
    await Promise.all(Array.from({ length: 6 }, () => worker()));
    kvSet(GAPS_KV, ctx.gaps);
    if (late) { lastBackfill = await backfill(ctx, o.gapFrom!, answers, late, o.retry); added += lastBackfill.added; }
    prune();
    lastRun = { at: now, ok, failed, added };
    reconcileSignals();
    emitNewsChanges(t, o.behind);
    feedChanges(t);
    save();
    console.log(`[news] ${ok}/${FEEDS.length} feeds ok, ${added} new headlines${late ? ` (${lastBackfill?.added ?? 0} from searching the time off since ${late.since})` : ''}, ${articles.size} stored, ${signals.size} signals`);
  })().finally(() => { running = null; });
  return running;
}

/** A feed with no current headline for 24 hours of the terminal running (failing, or frozen) is said
 *  once in the change feed, and again when it comes back: time the terminal was off or asleep is not
 *  counted, so a first run after a weekend off with the network not up yet is no alarm. More than
 *  three at once are one change (the network, not each feed). */
function feedChanges(t: number) {
  const now = iso(t); const stopped: FeedHealth[] = [], back: FeedHealth[] = [];
  for (const h of health.values()) {
    if (h.ok) { if (h.stoppedRecorded) back.push({ ...h }); h.stoppedSince = undefined; h.stoppedRecorded = false; continue; }
    h.stoppedSince ??= h.lastOk || now;
    const since = Date.parse(h.stoppedSince);
    if (!h.stoppedRecorded && t - since - timeOff(since).ms > DAY) { stopped.push(h); h.stoppedRecorded = true; }
  }
  const base = { kind: 'source', entityIds: [] as string[], sourceId: 'terminal-audit', quality: 'live' as const, at: now };
  const what = (h: FeedHealth) => (h.frozen ? `frozen: its newest headline is from ${h.newestItemAt?.slice(0, 10)}` : `not read: ${h.lastError}`);
  if (stopped.length && stopped.length <= 3) for (const h of stopped) recordChange({ ...base, importance: 5, key: `source:news-feed-stopped:${h.id}:${h.stoppedSince}`,
    title: h.frozen ? `News feed frozen: ${h.name} still answers, but its newest headline is from ${h.newestItemAt?.slice(0, 10)}` : `News feed not read since ${fmtTime(h.stoppedSince!)}: ${h.name}`,
    detail: `${h.frozen ? 'Its listed address and any fallbacks were tried' : `Its answer: ${h.lastError}`}${h.discoveryAt ? `; its publisher's homepage was checked for a new address on ${fmtTime(h.discoveryAt)}` : ''}. The other news feeds are read as usual. Importance 5: a news source the terminal reads stopped.` });
  else if (stopped.length) recordChange({ ...base, importance: 5, key: `source:news-feeds-stopped:${now}`, title: `${stopped.length} news feeds stopped: ${stopped.map((h) => h.name).slice(0, 6).join(', ')}${stopped.length > 6 ? '…' : ''}`,
    detail: `${stopped.map((h) => `${h.name} (${what(h)})`).join('; ').slice(0, 900)}. Several at once usually means the network or this computer had a problem. The Data page lists each feed.` });
  if (back.length && back.length <= 3) for (const h of back) recordChange({ ...base, importance: 3, key: `source:news-feed-back:${h.id}:${h.stoppedSince}`,
    title: `News feed back: ${h.name} has current headlines again${h.via && h.via !== 'listed' ? ` (${h.via})` : ''}`, detail: `It had none from ${fmtTime(h.stoppedSince!)} to ${fmtTime(t)}. Importance 3: a recovery.` });
  else if (back.length) recordChange({ ...base, importance: 3, key: `source:news-feeds-back:${now}`, title: `${back.length} news feeds have current headlines again: ${back.map((h) => h.name).slice(0, 6).join(', ')}${back.length > 6 ? '…' : ''}`, detail: 'Importance 3: a recovery.' });
}

/** The current entity tagger (built on first use). Also used to match prediction markets to elections. */
export function getTagger() { return tagger ||= buildTagger(); }

/** Rebuild the tagger after the graph changes (live leaders, conflicts, the knowledge web's countries,
 *  organisations, central banks and companies), re-tag stored headlines, re-check news signals, and
 *  attach the entities a recorded story gained to its change (rules watching them then hear it once). */
export function retagAll() {
  tagger = buildTagger();
  for (const a of articles.values()) a.tags = tagger.tag(a.title, a.summary);
  reconcileSignals();
  const attached = attachEntities();
  if (attached) publish('changes');
  return { articles: articles.size, attached };
}

/** Whether a news run is fresh: at least nine in ten of the feeds that answered within the last week
 *  were read this time (a feed down for a week or more no longer counts, until it answers again). */
export function newsFreshness(ok: number, feeds: Pick<FeedHealth, 'ok' | 'lastOk'>[], now = Date.now()) {
  const weekAgo = new Date(now - 7 * 86400_000).toISOString();
  const alive = feeds.filter((h) => h.ok || (!!h.lastOk && h.lastOk >= weekAgo)).length;
  return { fresh: ok > 0 && ok >= 0.9 * alive, alive, dead: feeds.length - alive };
}
// ───────────────────────── An unfinished catch-up ─────────────────────────
// Some searches of a catch-up failed: the catch-up is kept (kv news:backfill-pending) and continued by
// later runs: its failed searches again 5 and 15 minutes after the first try (the run asks the scheduler
// for that time), then every 2 hours, for 24 hours of the terminal running; then it is given up and
// said once (importance 4, like the days not searched). The news itself stays fresh meanwhile: the
// feeds are read. A new gap meanwhile makes one catch-up from the earlier start to the later end.
const PENDING_KV = 'news:backfill-pending';
export interface PendingCatchUp { gapFrom: number; backAt: number; firstTry: number; lastTry: number; tries: number; days: string[]; sites: PendingSite[]; }
const RETRY_AFTER = [5 * 60_000, 15 * 60_000], RETRY_EVERY = 2 * HOUR, GIVE_UP_AFTER = DAY;
export const nextTry = (p: PendingCatchUp) => p.lastTry + (RETRY_AFTER[p.tries - 1] ?? RETRY_EVERY);
const pendingCount = (p: PendingCatchUp) => p.days.length + p.sites.length;
const pendingWords = (p: PendingCatchUp) => [p.days.length ? `${p.days.length} day${p.days.length === 1 ? '' : 's'} of wire searches` : '', p.sites.length ? `${p.sites.length} site search${p.sites.length === 1 ? '' : 'es'}` : ''].filter(Boolean).join(' and ');
function gaveUp(p: PendingCatchUp, b: Backfill, t: number) {
  const wiresOf = (d: string) => b.windows.filter((w) => w.day === d && w.error).map((w) => FEEDS.find((f) => f.id === w.feed)?.name.replace(/ \(via Google News\)$/, '') || w.feed);
  const parts = [...p.days.map((d) => `${d} (${wiresOf(d).join(', ') || 'the wire searches'})`), ...p.sites.map((x) => `${x.site} from ${x.from} to ${x.to}`)];
  const answers = [...new Set([...b.windows, ...b.sites].map((x) => x.error).filter((x): x is string => !!x))].slice(0, 3);
  recordChange({ key: `source:news-backfill:failed:${iso(p.gapFrom)}`, kind: 'source', entityIds: [], sourceId: 'terminal-audit', quality: 'live', importance: 4, at: iso(t),
    title: `News from the time off since ${fmtTime(p.gapFrom)} was not all searched again: ${parts.length} search${parts.length === 1 ? '' : 'es'} kept failing`,
    detail: `Not searched: ${parts.join('; ').slice(0, 500)}. Tried ${p.tries} times over ${Math.round((t - p.firstTry) / HOUR)} hours of the terminal running (5 and 15 minutes after the first try, then every 2 hours)${answers.length ? `; the last answers: ${answers.join('; ')}` : ''}. Headlines from those searches may be missing; the feeds are read as usual. Importance 4: a gap in the news record.` });
}

/** The connectors whose new entities a stored headline can name: re-tagged soon after they change. */
const RETAG_AFTER = new Set(['wikidata-countries', 'wikidata-organizations', 'wikidata-central-banks', 'wikidata-companies']);
let started = false;
export function startNews() {
  if (started) return; started = true;
  load();
  // Open pages are told when a refresh brought new headlines (and after the first one, which ends
  // "still loading"); new signals announce themselves through the change feed. Feeds publish all day.
  // A run counts as fresh when nine in ten of the feeds that answered within the last week were read:
  // some publishers' feeds are down for good (moved, or closed to readers like this one; the Data page
  // lists each), and counting them would leave the job never fresh, retried every few minutes and
  // reported as stopped while the news flows. Its newest date is the newest headline of all; a single
  // feed that froze is named in the line and said once in the change feed after 24 hours.
  registerJob({
    id: 'news', label: 'Trusted news feeds', group: 'news', everyMs: REFRESH_MS, firstDelayMs: 2000, priority: 1, sourceIds: ['trusted-news'],
    rhythm: 'publishers post all day', expectNewestDays: 1,
    run: async (ctx) => {
      // More than 2 hours off (not running, asleep or stalled) since the last run that worked: the time
      // off is searched again (ctx.lastSuccessAt, kept across restarts). Hours of stale runs while the
      // terminal ran are not time off: those runs read the feeds, and the wire searches cover a day.
      const off = ctx.lastSuccessAt !== undefined && ctx.gapMs > 0 ? timeOff(ctx.lastSuccessAt) : { ms: 0, end: 0 };
      const gap = off.ms > 2 * HOUR ? { gapFrom: ctx.lastSuccessAt!, backAt: off.end } : undefined;
      // An unfinished catch-up: continued when its next try is due (a new gap merges with it).
      const pending = kvGet<PendingCatchUp | null>(PENDING_KV, null);
      const merged = gap && pending ? { gapFrom: Math.min(gap.gapFrom, pending.gapFrom), backAt: Math.max(gap.backAt, pending.backAt) } : gap;
      const retry = !merged && pending && ctx.now >= nextTry(pending) ? pending : undefined;
      const search = merged ?? retry;
      await refreshNews({ gapFrom: search?.gapFrom, backAt: search?.backAt, behind: ctx.behind, retry: retry ? { days: retry.days, sites: retry.sites } : undefined });
      const b = search ? lastBackfill : null;
      let left: PendingCatchUp | null = pending;
      if (b) {
        left = b.complete ? null : { gapFrom: search!.gapFrom, backAt: search!.backAt, firstTry: retry?.firstTry ?? ctx.now, lastTry: ctx.now, tries: (retry?.tries ?? 0) + 1, days: b.failedDays || [], sites: b.failedSites || [] };
        if (left && ctx.now - left.firstTry - timeOff(left.firstTry).ms >= GIVE_UP_AFTER) { gaveUp(left, b, ctx.now); left = null; }
        kvSet(PENDING_KV, left);
      }
      const r = lastRun || { at: undefined, ok: 0, failed: 0, added: 0 }; // feeds are read afresh on every run (no cache)
      publishRun('news', r.added > 0);
      // The news web's links come from these headlines: worked out again right after them.
      runJobSoon('news-web', 1000);
      if (!r.ok) throw new Error(`none of the ${FEEDS.length} feeds could be read`);
      const soon = new Date(Date.now() + 3600_000).toISOString(); // a feed dated in the future is not the newest news
      let newest = ''; for (const a of articles.values()) if (a.published > newest && a.published <= soon) newest = a.published;
      const f = newsFreshness(r.ok, [...health.values()]);
      const frozen = [...health.values()].filter((h) => h.frozen);
      const caught = b ? `; after time off since ${fmtTime(b.gapFrom)}: ${b.retry ? 'the searches that had failed tried again, ' : ''}${b.days.length} day${b.days.length === 1 ? '' : 's'} and ${b.sites.length} site${b.sites.length === 1 ? '' : 's'} searched again, ${b.added} headlines found${b.windows.some((w) => w.truncated) || b.sites.some((s) => s.truncated) ? ' (at least: some searches hit the 100-headline limit)' : ''}${b.notSearched ? `, ${b.notSearched.days} earlier day${b.notSearched.days === 1 ? '' : 's'} not searched` : ''}${b.complete ? '' : ', some searches failed and are tried again'}` : '';
      const waiting = left ? `; catch-up pending: ${pendingWords(left)} to try again at ${fmtTime(nextTry(left))}` : '';
      // The run is fresh when the feeds were read: a catch-up that is not finished is continued on its own ladder.
      const soonMs = left ? Math.max(60_000, nextTry(left) - ctx.now) : undefined;
      return {
        detail: `${r.ok} of ${FEEDS.length} feeds read${frozen.length ? `, ${frozen.length} frozen (${frozen.map((h) => `${h.name} since ${h.newestItemAt?.slice(0, 10)}`).slice(0, 3).join('; ')}${frozen.length > 3 ? '…' : ''})` : ''}${f.dead ? ` (${f.dead} not read in the last week)` : ''}, ${r.added} new headlines, ${articles.size.toLocaleString('en-US')} stored${caught}${waiting}`,
        fresh: f.fresh, fetchedAt: r.at, newest: newest || undefined, changed: r.added > 0, ...(soonMs !== undefined && soonMs < REFRESH_MS ? { nextInMs: soonMs } : {}),
        counts: { feeds: r.ok, failed: r.failed, added: r.added, notReadForAWeek: f.dead, frozen: frozen.length, ...(b ? { backfilled: b.added } : {}), ...(left ? { catchUpPending: pendingCount(left) } : {}) },
      };
    },
  });
  // Stored headlines are tagged against the graph: when the web learns new countries, organisations,
  // central banks or companies, they are tagged again 10 seconds later (several connectors finishing
  // together make one run), and recorded stories gain the entities they name.
  registerJob({
    id: 'news-retag', label: 'News tagged again after the knowledge web changed', group: 'news', everyMs: DAY, firstDelayMs: 15 * 60_000, light: true, sourceIds: [],
    rhythm: 'soon after the Wikidata countries, organisations, central banks or companies change',
    run: async () => { const r = retagAll(); return { detail: `${r.articles.toLocaleString('en-US')} headlines tagged again; ${r.attached} recorded stor${r.attached === 1 ? 'y' : 'ies'} gained entities`, changed: r.attached > 0, counts: r }; },
  });
  onConnectorRun((id, ok, changed) => { if (ok && changed && RETAG_AFTER.has(id)) runJobSoon('news-retag', 10_000); });
}

// ───────────────────────── Signals ─────────────────────────
const COMPANY_ROLES = new Set<RoleClass>(['ceo', 'chair']);
const STATE_ROLES = new Set<RoleClass>(['head-of-government', 'head-of-state', 'finance-minister', 'central-bank-governor']);
const fmtDay = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const listNames = (xs: string[]) => xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

function namesOf(id: string) { const e = getEntity(id); return e ? [e.name, ...(e.aliases || [])].map(normName) : []; }
function samePerson(name: string, personId: string) {
  const n = normName(name); const names = namesOf(personId);
  if (names.includes(n)) return true;
  // "Lee Jae-myung" vs "Lee Jae Myung"; "C. C. Wei" vs "C.C. Wei": compare without spaces/punctuation.
  const squash = (s: string) => s.replace(/[^a-z0-9]/g, '');
  return names.some((x) => squash(x) === squash(n));
}

/** Current officeholders for a role, from curated and live (Wikidata) records. */
function holders(entityId: string, role?: RoleClass): string[] {
  const today = new Date().toISOString().slice(0, 10);
  const current = (r: { validTo?: string }) => !r.validTo || r.validTo.slice(0, 10) > today;
  const cur = (t: Parameters<typeof relsOfType>[1], re?: RegExp) => relsOfType(entityId, t, 'in').filter((r) => current(r) && (!re || re.test(r.role || ''))).map((r) => r.from);
  switch (role) {
    case 'ceo': return cur('leads', /CEO|chief executive/i);
    case 'chair': return cur('leads', /chair/i);
    case 'head-of-government': return cur('head_of_government');
    case 'head-of-state': return cur('head_of_state');
    case 'finance-minister': return cur('holds_office', /financ|treasury|exchequer/i);
    // Whoever currently leads the country's central bank (its governor, from Wikidata or the record).
    case 'central-bank-governor': { const bank = centralBankOf(entityId); return bank ? relsOfType(bank, 'leads', 'in').filter(current).map((r) => r.from) : []; }
    // A party's current leader.
    case 'leader': return cur('leads');
    default: return [];
  }
}

function targetFor(a: StoredArticle, kind: SignalKind, role?: RoleClass): string | undefined {
  const inTitle = a.tags.filter((t) => t.in === 'title');
  const ofType = (type: string) => [...new Set(inTitle.filter((t) => t.id.startsWith(`${type}:`)).map((t) => t.id))];
  if (role && COMPANY_ROLES.has(role)) { const c = ofType('company'); return c.length === 1 ? c[0] : undefined; }
  if (kind === 'election-win' || (role && STATE_ROLES.has(role))) {
    const c = ofType('country');
    return c.length === 1 ? c[0] : undefined;
  }
  if (role === 'leader') { const p = ofType('party'); return p.length === 1 ? p[0] : undefined; }
  return undefined;
}

function collectSignals() {
  const fresh = new Map<string, NewsSignal>();
  for (const a of articles.values()) {
    if (!isTrusted(a.tier)) continue;
    for (const s of extractSignals(a.title)) {
      const target = targetFor(a, s.kind, s.role);
      if (!target) continue;
      // The "person" must not be the organisation itself or another tagged entity's name.
      if (namesOf(target).includes(normName(s.person)) || a.tags.some((t) => !t.id.startsWith('person:') && namesOf(t.id).includes(normName(s.person)))) continue;
      const key = `${s.kind}|${target}|${s.role || ''}|${normName(s.person)}`;
      const sig = fresh.get(key) || { key, kind: s.kind, entityId: target, entityName: getEntity(target)?.name || target, person: s.person, role: s.role, roleText: s.roleText, evidence: [], publishers: [], strength: 'single-source', firstSeen: a.published, lastSeen: a.published } as NewsSignal;
      if (!sig.evidence.some((x) => x.articleId === a.id)) sig.evidence.push({ articleId: a.id, title: a.title, url: a.url, publisher: a.publisher, tier: a.tier, date: a.published });
      if (a.published < sig.firstSeen) sig.firstSeen = a.published;
      if (a.published > sig.lastSeen) sig.lastSeen = a.published;
      fresh.set(key, sig);
    }
  }
  // Merge with signals seen in earlier runs (their headlines may have aged out of the store).
  for (const [k, s] of fresh) {
    const old = signals.get(k);
    if (old) { for (const ev of old.evidence) if (!s.evidence.some((x) => x.articleId === ev.articleId)) s.evidence.push(ev); if (old.firstSeen < s.firstSeen) s.firstSeen = old.firstSeen; }
    signals.set(k, s);
  }
  const cutoff = new Date(Date.now() - SIGNAL_KEEP_DAYS * 86400_000).toISOString();
  for (const [k, s] of signals) if (s.lastSeen < cutoff) signals.delete(k);
  for (const s of signals.values()) {
    s.evidence.sort((a, b) => TIER_INFO[a.tier].rank - TIER_INFO[b.tier].rank || a.date.localeCompare(b.date));
    s.publishers = [...new Set(s.evidence.map((e) => e.publisher))];
    s.strength = s.evidence.some((e) => e.tier === 'official') ? 'official' : s.publishers.length >= 2 ? 'corroborated' : 'single-source';
  }
}

// Entities whose attributes/facts we changed last time, so a refresh starts clean.
const touched = new Set<string>();
const NEWS_FACT = (f: Fact) => f.sourceId === 'trusted-news';

export function reconcileSignals() {
  collectSignals();
  for (const id of touched) {
    const e = getEntity(id); if (!e) continue;
    if (e.attrs) { delete e.attrs.newsSignals; delete e.attrs.newsNote; delete e.attrs.reportedOutcome; }
    e.facts = (e.facts || []).filter((f) => !NEWS_FACT(f));
  }
  touched.clear();
  const touch = (e: Entity) => { touched.add(e.id); e.attrs ||= {}; return e; };
  const addFact = (e: Entity, f: Fact) => { touch(e); e.facts = [...(e.facts || []).filter((x) => !(NEWS_FACT(x) && x.label === f.label && x.value === f.value)), f]; };

  for (const s of signals.values()) {
    const target = getEntity(s.entityId); if (!target) continue;
    const who = `${listNames(s.publishers.slice(0, 3))}${s.publishers.length > 3 ? ` and ${s.publishers.length - 3} more` : ''}`;
    const when = fmtDay(s.firstSeen);
    const roleName = s.role ? roleLabel[s.role].toLowerCase() : 'winner';
    const strong = s.strength !== 'single-source';
    s.relatedIds = [];
    if (s.kind === 'appointment' || s.kind === 'departure') {
      const hs = holders(target.id, s.role);
      s.recordHolders = hs.map((h) => getEntity(h)?.name || h);
      const matches = hs.filter((h) => samePerson(s.person, h));
      if (s.kind === 'appointment') s.status = matches.length ? 'consistent' : hs.length ? 'differs-from-record' : 'not-in-record';
      else s.status = matches.length ? 'differs-from-record' : 'not-in-record';
      s.summary = s.kind === 'appointment'
        ? `${who} reported on ${when} that ${s.person} ${s.role === 'head-of-government' || s.role === 'head-of-state' ? 'became' : 'was named'} ${roleName}${s.role && COMPANY_ROLES.has(s.role) ? ` of ${target.name}` : ` of ${target.name}`}.`
        : `${who} reported on ${when} that ${s.person} is leaving as ${roleName} of ${target.name}.`;
      s.summary = s.summary.replace(/\.{2,}/g, '.');
      if (strong && s.status === 'differs-from-record') {
        if (s.kind === 'appointment') {
          addFact(target, { label: `Reported new ${roleName}`, value: s.person, sourceId: 'trusted-news', quality: 'reported', asOf: s.firstSeen.slice(0, 10), note: `Reported by ${who}. Not yet reflected in the curated or Wikidata record (which lists ${listNames(s.recordHolders)}) — verify with an official source.` });
          for (const h of hs) { const p = touch(getEntity(h)!); p.attrs!.newsNote = `${s.summary} The record still lists ${p.name} in this role — verify before relying on it.`; s.relatedIds.push(h); }
        } else {
          for (const h of matches) { const p = touch(getEntity(h)!); p.attrs!.newsNote = `${s.summary} The record still lists ${p.name} in office — verify the current officeholder.`; s.relatedIds.push(h); }
        }
      }
    } else if (s.kind === 'election-win') {
      // Attach to an election in that country held up to 30 days before the first report.
      const t = Date.parse(s.firstSeen);
      const els = relsOfType(target.id, 'affects', 'in').map((r) => getEntity(r.from)!).filter((ev) => ev?.type === 'event' && ev.attrs?.category === 'election' && ev.attrs?.date)
        .filter((ev) => { const d = Date.parse(String(ev.attrs!.endDate || ev.attrs!.date)); return d <= t + 2 * 86400_000 && d >= t - 30 * 86400_000; });
      s.status = 'outcome-reported';
      s.relatedIds = els.map((x) => x.id);
      s.summary = `${who} reported on ${when} that ${s.person} won${els.length ? ` the ${els.map((x) => x.name).join(' / ')}` : ` an election in ${target.name}`}.`;
      if (strong) for (const ev of els) {
        addFact(ev, { label: 'Reported winner', value: s.person, sourceId: 'trusted-news', quality: 'reported', asOf: s.firstSeen.slice(0, 10), note: `Reported by ${who}. Official results are published by the national electoral authority.` });
        touch(ev).attrs!.reportedOutcome = { winner: s.person, publishers: s.publishers, firstSeen: s.firstSeen, strength: s.strength, evidence: s.evidence.slice(0, 4) };
      }
    }
    if (s.summary) s.summary = s.summary.replace(/\.{2,}/g, '.');
    // Every signal (even single-source) is listed on its entity, labelled by strength.
    for (const id of [target.id, ...s.relatedIds]) { const e = touch(getEntity(id)!); (e.attrs!.newsSignals ||= []).push(signalView(s)); }
  }
  // No signal among stored headlines is a real first state; with no headlines yet it is not one.
  emitNew('signals', [...signals.values()].filter((x) => x.strength !== 'single-source' && (x.status === 'differs-from-record' || x.status === 'outcome-reported')).map((x): Change => ({
    key: `signal:${x.key}:${x.status}`, kind: 'signal', entityIds: [x.entityId, ...(x.relatedIds || [])], title: x.summary || `${x.person} — ${x.entityName}`,
    detail: `Corroborated by ${x.publishers.slice(0, 4).join(', ')}`, url: x.evidence[0]?.url, sourceId: 'trusted-news', quality: x.strength === 'official' ? 'official' : 'reported', importance: 8, at: x.firstSeen,
  })), undefined, { minBaseline: articles.size ? 0 : 1 });
}

/** Change feed: a story becomes a change once two independent trusted outlets (or an official source)
 *  carry it within 72 hours, and again each time its importance rises: three outlets, four or more, an
 *  official source (alone, then with one or two more outlets). Each step is its own change
 *  (news:<story>:2, :3, :4+, :official, :official-2, :official-3+) in one group (news:<story>), its
 *  size the number of outlets: the feed shows the latest, and an alert rule hears
 *  the story once, at the first step that reaches its minimum importance. Fewer outlets as headlines
 *  age out of the 72 hours is not news. Stories that reached a step while the terminal was off are
 *  recorded as found late, the 60 most important one by one and the rest in one summary. */
const STEPS_KV = 'news:steps';
type Steps = Record<string, { key: string; imp: number; at: string; rec?: boolean }>;
const titleTags = (list: StoredArticle[]) => [...new Set(list.flatMap((a) => a.tags.filter((t) => t.in === 'title').map((t) => t.id)))];
/** An official headline from the source's own feed or list (its own date). One known only from a search
 *  carries Google's date, which can be a years-old page's: alone it makes no story, it needs a second outlet. */
const officialDated = (a: StoredArticle) => a.tier === 'official' && !a.viaSearch;
/** One outlet, however its headlines name it: its registered publisher, else its own web site (NATO's list
 *  says "NATO" where Google's search of www.nato.int says "North Atlantic Treaty Organization | NATO": one
 *  outlet, never a second one corroborating the first), else the name given. */
const outletOf = (a: Pick<StoredArticle, 'publisherId' | 'publisher' | 'domain'>) => a.publisherId || (a.domain && !/(^|\.)news\.google\.com$/i.test(a.domain) ? `site:${cleanDomain(a.domain)}` : '') || a.publisher;
/** Each outlet once, in the order the list first names it, by the headline of its own feed when it has one
 *  (the name the publisher gives itself) rather than a search's. */
const byOutlet = (list: StoredArticle[]) => { const by = new Map<string, StoredArticle>(); for (const a of list) { const k = outletOf(a), had = by.get(k); if (!had || (had.viaSearch && !a.viaSearch)) by.set(k, a); } return [...by.values()]; };
const outletNames = (list: StoredArticle[]) => byOutlet(list).map((a) => a.publisher);
function emitNewsChanges(t = Date.now(), behind?: LateWhy) {
  const cutoff = iso(t - 72 * HOUR), now = iso(t);
  const clusters = clusterInfo();
  const outlet = outletOf;
  const cands: { cid: string; c: Change; imp: number; late?: string }[] = [];
  for (const [cid, list] of clusters) {
    const recent = list.filter((a) => isTrusted(a.tier) && (a.published >= cutoff || a.late));
    if (!recent.length) continue;
    const pubs = new Set(recent.map(outlet));
    const official = recent.some((a) => a.tier === 'official');
    if (pubs.size < 2 && !recent.some(officialDated)) continue;
    const tags = titleTags(list);
    if (!tags.length) continue;
    const { step, importance } = newsStep(pubs.size, official);
    // When it reached this step: the headline that brought the outlet (or the official source) that made it.
    const byTime = [...recent].sort((a, b) => a.published.localeCompare(b.published));
    let reached = byTime[byTime.length - 1]; const seen = new Set<string>(); let off = false, offDated = false;
    for (const a of byTime) { seen.add(outlet(a)); off ||= a.tier === 'official'; offDated ||= officialDated(a); if ((seen.size >= 2 || offDated) && newsStep(seen.size, off).step === step) { reached = a; break; } }
    // Found late: the story reaches this step only with headlines this run found from the time off (by
    // a catch-up search). Which headline is the earlier one does not matter: one carried before the gap
    // and one only the catch-up found make a story because of the time off.
    const foundLate = recent.filter((a) => a.late && a.firstSeen === now);
    const without = recent.filter((a) => !(a.late && a.firstSeen === now));
    const wPubs = new Set(without.map(outlet)).size, wOff = without.some((a) => a.tier === 'official');
    const late = foundLate.length && (wPubs >= 2 || without.some(officialDated) ? newsStep(wPubs, wOff).importance : 0) < importance ? foundLate[0].late : undefined;
    const lead = [...recent].sort((a, b) => TIER_INFO[a.tier].rank - TIER_INFO[b.tier].rank || a.published.localeCompare(b.published))[0];
    const names = outletNames(recent);
    cands.push({ cid, imp: importance, late, c: {
      key: `news:${cid}:${step}`, kind: 'news', entityIds: tags, title: lead.title,
      detail: `Reported by ${listNames(names.slice(0, 5))}${names.length > 5 ? ` and ${names.length - 5} more` : ''}; first reported ${fmtTime(byTime[0].published)}`,
      url: lead.url, sourceId: 'trusted-news', quality: official ? 'official' : 'reported', importance, magnitude: pubs.size, grp: `news:${cid}`, at: reached.published,
    } });
  }
  // Earlier versions recorded a story once, as news:<story> (producer "news"): a story already
  // announced then is taken as seen at its current step, so an upgrade announces nothing again.
  const legacyRaw = kvGet<string[] | { keys?: string[] } | null>('seen:news', null);
  const legacy = legacyRaw ? new Set(Array.isArray(legacyRaw) ? legacyRaw : legacyRaw.keys || []) : null;
  let steps = kvGet<Steps | null>(STEPS_KV, null);
  if (steps === null && legacy === null) {
    // The first run is a silent baseline, never from nothing (a run that read no feed has seen no news).
    if (!cands.length) return { recorded: 0, baseline: false, waiting: true };
    steps = {}; for (const x of cands) steps[x.cid] = { key: x.c.key, imp: x.imp, at: x.c.at };
    kvSet(STEPS_KV, steps);
    return { recorded: 0, baseline: true };
  }
  steps ??= {};
  let migrated = 0;
  for (const x of cands) if (!steps[x.cid] && legacy?.has(`news:${x.cid}`)) { steps[x.cid] = { key: x.c.key, imp: x.imp, at: x.c.at }; migrated++; }
  const rising = cands.filter((x) => { const s = steps![x.cid]; return !s || (x.imp > s.imp && x.c.key !== s.key); });
  let recorded = 0;
  for (const x of rising.filter((y) => !y.late)) { if (recordChange(x.c)) recorded++; steps[x.cid] = { key: x.c.key, imp: x.imp, at: x.c.at, rec: true }; }
  const lateOnes = rising.filter((y) => y.late).sort((a, b) => b.imp - a.imp || b.c.at.localeCompare(a.c.at));
  lateOnes.forEach((x, i) => {
    if (i < LATE_CAP && recordChange(lateChange(x.c, x.late!))) recorded++;
    steps![x.cid] = { key: x.c.key, imp: x.imp, at: x.c.at, rec: i < LATE_CAP || undefined };
  });
  if (lateOnes.length > LATE_CAP) {
    const n = lateOnes.length - LATE_CAP; const since = lateOnes[0].late!;
    // Said as the run is behind: the terminal was off, the computer asleep, or the feeds unread.
    const w = lateWhy(since, behind).why;
    if (recordChange({ key: `news:late-summary:${since}`, kind: 'news', entityIds: [], sourceId: 'trusted-news', quality: 'reported', importance: 4, at: iso(t),
      title: `${n} more corroborated stories ${w === 'asleep' ? 'from while the computer was asleep' : w === 'unread' ? 'found late' : 'from while the terminal was not running'} are in the newsroom`,
      detail: `${w === 'asleep' ? 'Asleep' : w === 'unread' ? 'The feeds could not be read' : 'Not running'} since ${fmtTime(since)}. The ${LATE_CAP} carried by the most outlets were recorded one by one; these ${n} were not, so the feed and your alerts are not flooded.` })) recorded++;
  }
  // Stories whose headlines have all left the store are forgotten a little after them.
  const forget = iso(t - (KEEP_DAYS + 2) * DAY);
  for (const [cid, s] of Object.entries(steps)) if (!clusters.has(cid) && s.at < forget) delete steps[cid];
  kvSet(STEPS_KV, steps);
  if (legacy && ![...clusters.keys()].some((cid) => legacy.has(`news:${cid}`))) dbRun('DELETE FROM kv WHERE k = ?', 'seen:news');
  return { recorded, baseline: false, migrated, late: lateOnes.length };
}

/** Entities a recorded story's headlines name now but its change does not (the tagger learnt them
 *  since): attached to its latest step, so its entities' pages list it and rules watching them hear it. */
function attachEntities() {
  const steps = kvGet<Steps | null>(STEPS_KV, null); if (!steps) return 0;
  const clusters = clusterInfo(); let n = 0;
  for (const [cid, s] of Object.entries(steps)) {
    if (!s.rec) continue;
    const list = clusters.get(cid); if (!list) continue;
    const c = getChange(s.key); if (!c) continue;
    const gained = titleTags(list).filter((id) => !c.entityIds.includes(id));
    if (gained.length && addEntities(s.key, gained).length) n++;
  }
  return n;
}

const signalView = (s: NewsSignal) => ({ key: s.key, kind: s.kind, entityId: s.entityId, entityName: s.entityName, person: s.person, role: s.role, roleLabel: s.role ? roleLabel[s.role] : undefined, status: s.status, strength: s.strength, publishers: s.publishers, firstSeen: s.firstSeen, lastSeen: s.lastSeen, summary: s.summary, recordHolders: s.recordHolders, relatedIds: s.relatedIds, evidence: s.evidence.slice(0, 6) });

// ───────────────────────── Queries ─────────────────────────
function clusterInfo() {
  const by = new Map<string, StoredArticle[]>();
  for (const a of articles.values()) (by.get(a.cluster) || by.set(a.cluster, []).get(a.cluster)!).push(a);
  return by;
}
const publishersOf = (list: StoredArticle[], except?: StoredArticle) => byOutlet(list).filter((a) => !except || outletOf(a) !== outletOf(except)).map((a) => ({ name: a.publisher, tier: a.tier, url: a.url }))
  .sort((a, b) => TIER_INFO[a.tier].rank - TIER_INFO[b.tier].rank);

export interface NewsItem { id: string; title: string; url: string; summary?: string; publisher: string; domain: string; tier: PublisherTier; date: string; origin: 'feed' | 'search'; corroboration: number; alsoReportedBy: { name: string; tier: PublisherTier; url: string }[]; mention?: 'title' | 'summary'; tags?: { id: string; name: string; type: string; flag?: string }[]; cluster?: string;
  /** Found late (first seen on a run after time off since this time): in a story list, only when every headline of the story was. */ late?: string; }

export function toItem(a: StoredArticle, clusters: Map<string, StoredArticle[]>, entityId?: string): NewsItem {
  const pubs = publishersOf(clusters.get(a.cluster) || [a]);
  return {
    id: a.id, title: a.title, url: a.url, summary: a.summary, publisher: a.publisher, domain: a.domain, tier: a.tier, date: a.published, origin: 'feed', cluster: a.cluster, ...(a.late ? { late: a.late } : {}),
    corroboration: pubs.filter((p) => isTrusted(p.tier)).length, alsoReportedBy: publishersOf(clusters.get(a.cluster) || [a], a).slice(0, 8),
    mention: entityId ? a.tags.find((t) => t.id === entityId)?.in : undefined,
    tags: a.tags.filter((t) => t.in === 'title' || t.via === 'name').slice(0, 8).map((t) => { const s = stub(t.id); return s && { id: s.id, name: s.name, type: s.type, flag: s.flag }; }).filter(Boolean) as NewsItem['tags'],
  };
}

/** Trusted-feed headlines that mention an entity, newest first, one per story. */
export function newsFor(entityId: string, days = 21): NewsItem[] {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  const clusters = clusterInfo();
  const hits = [...articles.values()].filter((a) => a.published >= cutoff && a.tags.some((t) => t.id === entityId));
  const best = new Map<string, StoredArticle>();
  for (const a of hits) {
    const b = best.get(a.cluster);
    if (!b || TIER_INFO[a.tier].rank < TIER_INFO[b.tier].rank || (a.tier === b.tier && a.published < b.published)) best.set(a.cluster, a);
  }
  return [...best.values()].map((a) => toItem(a, clusters, entityId)).sort((a, b) => b.date.localeCompare(a.date));
}

/** Story list for the newsroom page: one row per story, with every outlet that carried it. Stories
 *  carried by the most independent trusted outlets come first, newest first among equals (what TOP
 *  promises); `sort: 'newest'` lists them by time alone. */
export function latestStories(o: { topic?: string; entityId?: string; type?: string; minCorroboration?: number; trustedOnly?: boolean; q?: string; hours?: number; limit?: number; sort?: 'outlets' | 'newest' } = {}) {
  const cutoff = new Date(Date.now() - (o.hours || 72) * 3600_000).toISOString();
  const clusters = clusterInfo();
  const q = o.q?.toLowerCase().trim();
  const rows: (NewsItem & { lastUpdate: string })[] = [];
  for (const list of clusters.values()) {
    const inWindow = list.filter((a) => a.published >= cutoff);
    if (!inWindow.length) continue;
    const pool = o.trustedOnly ? inWindow.filter((a) => isTrusted(a.tier)) : inWindow;
    if (!pool.length) continue;
    if (o.topic && o.topic !== 'all' && !pool.some((a) => a.topics.includes(o.topic as FeedTopic))) continue;
    if (o.entityId && !pool.some((a) => a.tags.some((t) => t.id === o.entityId))) continue;
    if (o.type && !pool.some((a) => a.tags.some((t) => t.id.startsWith(`${o.type}:`)))) continue;
    if (q && !pool.some((a) => a.title.toLowerCase().includes(q))) continue;
    const lead = [...pool].sort((a, b) => TIER_INFO[a.tier].rank - TIER_INFO[b.tier].rank || a.published.localeCompare(b.published))[0];
    const item = toItem(lead, clusters);
    if (item.late && !pool.every((a) => a.late)) delete item.late; // a story found late only if all of it was
    if ((o.minCorroboration || 0) > item.corroboration) continue;
    // Union of tags across the story's headlines.
    const tagIds = new Set<string>(); for (const a of list) for (const t of a.tags) if (t.in === 'title') tagIds.add(t.id);
    item.tags = [...tagIds].slice(0, 10).map((id) => { const s = stub(id); return s && { id: s.id, name: s.name, type: s.type, flag: s.flag }; }).filter(Boolean) as NewsItem['tags'];
    rows.push({ ...item, lastUpdate: list.reduce((m, a) => (a.published > m ? a.published : m), lead.published) });
  }
  const newest = (a: { lastUpdate: string }, b: { lastUpdate: string }) => b.lastUpdate.localeCompare(a.lastUpdate);
  return rows.sort(o.sort === 'newest' ? newest : (a, b) => b.corroboration - a.corroboration || newest(a, b)).slice(0, o.limit || 100);
}

/** Stories per country (title mentions, trusted outlets) — the "In the news" map layer. */
export function countryAttention(hours = 48) {
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
  const by = new Map<string, Set<string>>();
  for (const a of articles.values()) {
    if (a.published < cutoff || !isTrusted(a.tier)) continue;
    for (const t of a.tags) if (t.in === 'title' && t.id.startsWith('country:')) (by.get(t.id) || by.set(t.id, new Set()).get(t.id)!).add(a.cluster);
  }
  return new Map([...by].map(([id, s]) => [id, s.size]));
}

export function allSignals() { return [...signals.values()].map(signalView).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)); }

/** The days of headlines held: the 14 days headlines naming an entity are kept, or fewer while the cap
 *  holds the store to a shorter span (the oldest such headline kept). */
function keepSpan() {
  if (articles.size < MAX_ARTICLES) return KEEP_DAYS;
  let oldest = Infinity; for (const a of articles.values()) if (a.tags.length) oldest = Math.min(oldest, Date.parse(a.published));
  return Number.isFinite(oldest) ? Math.max(1, Math.min(KEEP_DAYS, Math.floor((Date.now() - oldest) / DAY))) : KEEP_DAYS;
}
export function newsStatus() {
  const byTier: Record<string, number> = {};
  for (const a of articles.values()) byTier[a.tier] = (byTier[a.tier] || 0) + 1;
  const tagged = [...articles.values()].filter((a) => a.tags.length).length;
  return {
    lastRun, refreshMinutes: REFRESH_MS / 60_000, keepDays: keepSpan(), articles: articles.size, stories: clusterInfo().size, tagged, byTier,
    signals: { total: signals.size, corroborated: [...signals.values()].filter((s) => s.strength !== 'single-source').length, differsFromRecord: [...signals.values()].filter((s) => s.status === 'differs-from-record' && s.strength !== 'single-source').length },
    feeds: [...health.values()], frozen: [...health.values()].filter((h) => h.frozen).length, lateStories: [...articles.values()].filter((a) => a.late).length, backfill: lastBackfill,
  };
}

/** For tests: ingest a feed body without the network, and the run's parts. */
export const _test = {
  save, ingest: (feed: FeedDef, xml: string, late?: { since: string; before: number }) => { if (!tagger) tagger = buildTagger(); return ingest(feed, xml, new Date().toISOString(), late); },
  articles, signals, health, reconcileSignals, emitNewsChanges, attachEntities, holders, load, searchDays, timeOff, prune, PENDING_KV, maxArticles: () => MAX_ARTICLES,
  setMaxArticles: (n: number) => { MAX_ARTICLES = n; setFloor(); },
  clear: () => { articles.clear(); signals.clear(); wordIndex.clear(); for (const f of FEEDS) health.set(f.id, baseHealth(f)); lastRun = null; lastBackfill = null; setFloor(); },
  reset: () => { started = false; },
};
