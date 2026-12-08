// Offline checks for the trusted-news pipeline: feed parsing (RSS 2.0, RDF, Atom, Google
// News search), URL/title normalisation, entity tagging against the real graph, story
// clustering, signal extraction and reconciliation with curated records; and the news keeping
// itself current with nobody involved: frozen, moved and refused feeds recovered, the time the
// terminal was off searched again (once, at most five days), stories recorded again as they grow,
// entities attached when the knowledge web learns them, and governors and party leaders compared
// with the record. Runs are started by the scheduler on a pinned clock; no page is requested.
// Run: npm run check:news   (no network needed; uses scripts/fixtures/news)
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

// A pinned clock the checks move themselves.
const RealDate = Date; const T0 = RealDate.parse('2026-12-01T09:00:00Z'); let clock = T0;
class PinnedDate extends RealDate { constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(clock); } static now() { return clock; } }
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-news-check-'));
// No network: every request is answered by `route` below, which knows the feeds, the searches and the
// fixtures; anything else is an unexpected request and fails loudly.
const requested: string[] = []; const unexpected: string[] = [];
let route: (url: string) => Response | undefined = () => undefined;
// Another job's request (the organisations connector's run rebuilds the calendar, which reads the banks'
// pages, some on hosts that also serve official feeds) gets a silent 503: this file names none of them.
let otherJob: () => boolean = () => false;
globalThis.fetch = (async (u: any) => { const url = String(u); requested.push(url); if (otherJob()) return new Response('offline check: another job', { status: 503 }); const r = route(url); if (!r) { unexpected.push(url); throw new Error(`offline check: unexpected request ${url}`); } return r; }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const P = await imp('server/newsParse.ts');
const G = await imp('server/graph.ts');
const N = await imp('server/newsroom.ts');
const S = await imp('shared/newsSources.ts');
const RS = await imp('server/runScope.ts');
otherJob = () => { const run = RS.currentRun(); return !!run && !['news', 'news-retag', 'news-web'].includes(run.id); };

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => {
  console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`);
  if (!cond) failures++;
};
const fixture = (f: string) => {
  const now = Date.now();
  return fs.readFileSync(path.join('scripts/fixtures/news', f), 'utf8')
    .replaceAll('{{D1}}', new Date(now - 2 * 3600_000).toUTCString()).replaceAll('{{D2}}', new Date(now - 26 * 3600_000).toUTCString());
};

console.log('Publisher tiers');
ok(S.tierForDomain('www.reuters.com') === 'wire', 'reuters.com → wire');
ok(S.tierForDomain('edition.cnn.com') === 'major', 'subdomain resolves (edition.cnn.com → major)');
ok(S.tierForDomain('www.treasury.gov') === 'official', '.gov domain → official');
ok(S.tierForDomain('www.gov.uk') === 'official', 'gov.uk → official');
ok(S.tierForDomain('tass.com') === 'state-media', 'tass.com → state media');
ok(S.tierForDomain('random-blog.example') === 'unrated', 'unknown domain → unrated');

console.log('\nParsing & normalisation');
const rss = P.parseFeed(fixture('bbc-world.xml'));
ok(rss.length === 5, 'RSS 2.0 items parsed', rss.length);
ok(rss[3].summary?.includes('China’s commerce ministry'), 'numeric entities decoded', rss[3].summary);
const rdf = P.parseFeed(fixture('dw-rdf.xml'));
ok(rdf.length === 2 && rdf[0].published, 'RSS 1.0 / RDF items parsed with dc:date', rdf.length);
const atom = P.parseFeed(fixture('official-atom.xml'));
ok(atom.length === 1 && atom[0].url.startsWith('https://www.federalreserve.gov/'), 'Atom entry parsed with alternate link', atom[0]);
const gn = P.parseFeed(fixture('reuters-search.xml'));
ok(gn[0].sourceUrl === 'https://www.reuters.com' && gn[0].sourceName === 'Reuters', 'Google News <source> captured', gn[0]);
ok(P.stripPublisherSuffix(gn[0].title, 'Reuters') === 'Apple names John Ternus CEO, Cook to become executive chairman', 'publisher suffix stripped');
ok(P.stripPublisherSuffix('- International Monetary Fund | IMF', 'International Monetary Fund | IMF') === '' && P.stripPublisherSuffix('IMF For Journalists - International Monetary Fund | IMF', 'International Monetary Fund | IMF') === 'IMF For Journalists', 'a search result that is only its site’s name has no headline (and is not stored)');
ok(P.canonicalUrl('http://www.cnbc.com/a/b.html?utm_source=rss&id=3#top') === 'https://cnbc.com/a/b.html?id=3', 'canonical URL drops tracking + fragment', P.canonicalUrl('http://www.cnbc.com/a/b.html?utm_source=rss&id=3#top'));

console.log('\nTagging against the entity graph');
const tagger = N.buildTagger();
const ids = (title: string, summary = '') => tagger.tag(title, summary).map((t: any) => t.id);
ok(ids('Apple names John Ternus as CEO').includes('company:apple'), 'Apple (company) tagged with business context');
ok(!ids('The best apple pie recipes for autumn baking').includes('company:apple'), 'lower-case "apple" not tagged');
ok(!ids('Shell shock: why the market sell-off caught everyone out').includes('company:shell'), '"Shell shock" without business context not tagged', ids('Shell shock: why the market sell-off caught everyone out'));
ok(ids('Shell profit beats forecasts on strong LNG trading').includes('company:shell'), 'Shell tagged when business context present');
ok(ids('Georgia protesters rally in Tbilisi against new media law').includes('country:GEO'), 'Georgia (country) with Tbilisi context', ids('Georgia protesters rally in Tbilisi against new media law'));
ok(ids('Georgia governor signs election bill in Atlanta as US midterms near').includes('state:US-GA'), 'Georgia (US state) with US context', ids('Georgia governor signs election bill in Atlanta as US midterms near'));
const chips = ids('Beijing warns Washington over new chip export controls');
ok(chips.includes('country:CHN') && chips.includes('country:USA'), 'capital metonyms → countries', chips);
ok(ids('Chinese EV maker BYD expands in Europe').includes('country:CHN'), 'demonym → country');
ok(ids('Oil prices climb as OPEC+ signals deeper output cuts').includes('commodity:crude-oil') || ids('Oil prices climb as OPEC+ signals deeper output cuts').some((x: string) => x.startsWith('commodity:')), 'commodity tagged with market context', ids('Oil prices climb as OPEC+ signals deeper output cuts'));
ok(ids('Oil prices climb as OPEC+ signals deeper output cuts').includes('igo:opec-plus'), 'OPEC+ tagged', ids('Oil prices climb as OPEC+ signals deeper output cuts'));
ok(ids('New Mexico wildfire forces evacuations').includes('state:US-NM') && !ids('New Mexico wildfire forces evacuations').includes('country:MEX'), 'longest match: New Mexico ≠ Mexico');
ok(!ids('Chad Smith leads Red Hot Chili Peppers tour').length, 'first name "Chad" is not the country', ids('Chad Smith leads Red Hot Chili Peppers tour'));
ok(ids('Jordan hosts regional summit on Gaza ceasefire').includes('country:JOR'), '"Jordan hosts…" is the country');
ok(ids('Indian rupee hits record low against dollar').includes('country:IND'), 'demonym shared with a territory resolves to the sovereign state');
ok(!ids('Labour market cools as hiring slows in October').length && ids('Labour leadership race tightens as party conference opens').includes('party:uk-labour'), 'party name needs political context');
ok(!ids('Amazon rainforest fires hit record').length && ids('Amazon to cut 14,000 corporate jobs').includes('company:amazon'), 'Amazon: river vs company');
ok(!ids('Congo rebels seize town').length && ids('Congo rebels seize town near Goma').includes('country:COD'), 'ambiguous "Congo" tagged only with disambiguating context');
const tx = ids('Trump and Xi meet in Busan, agree to trade truce');
ok(tx.some((x: string) => x.startsWith('person:')) || !G.relsOfType('country:USA', 'head_of_state', 'in').length, 'sitting leaders matched by surname', tx);

console.log('\nSignal extraction');
const sig = (t: string) => P.extractSignals(t).map((s: any) => `${s.kind}:${s.person}:${s.role || ''}`);
ok(sig('Apple names John Ternus as CEO, succeeding Tim Cook').includes('appointment:John Ternus:ceo'), 'active appointment');
ok(sig('John Ternus Named Apple CEO As Tim Cook Steps Down').join() === 'appointment:John Ternus:ceo,departure:Tim Cook:ceo', 'Title Case appointment + departure', sig('John Ternus Named Apple CEO As Tim Cook Steps Down'));
ok(sig("Apple's John Ternus named chief executive").includes('appointment:John Ternus:ceo'), 'possessive does not join the name');
ok(sig('UK Prime Minister Keir Starmer resigns after leadership challenge').includes('departure:Keir Starmer:head-of-government'), 'role before name');
ok(sig('Lee Jae-myung wins South Korea presidential election').includes('election-win:Lee Jae-myung:'), 'election win');
ok(!sig('Nvidia taps Jane Doe as chief financial officer').length, 'unrecognised role ignored (CFO)');
ok(!sig('Fed holds rates steady as inflation cools').length, 'no false positive on ordinary headline');

console.log('\nIngest, clustering and reconciliation');
// A test election in Bolivia so an election result has something to attach to.
const elDate = new Date(Date.now() - 4 * 86400_000).toISOString().slice(0, 10);
G.upsertEntity({ id: 'event:test-bolivia-runoff', type: 'event', name: 'Test Bolivian presidential runoff', depth: 'baseline', facts: [], attrs: { category: 'election', date: elDate, status: 'outcome-not-recorded' }, sources: ['wikipedia-elections'] });
G.setLiveRels('test', [{ from: 'event:test-bolivia-runoff', to: 'country:BOL', type: 'affects' }]);
const feed = (id: string, kind: 'publisher' | 'search', publisherId?: string) => N.FEEDS.find((f: any) => f.id === id) || { id, name: id, url: '', topic: 'world', kind, publisherId };
N._test.ingest(feed('bbc-world', 'publisher', 'bbc'), fixture('bbc-world.xml'));
N._test.ingest(feed('reuters-wire', 'search'), fixture('reuters-search.xml'));
N._test.ingest(feed('dw-world', 'publisher', 'dw'), fixture('dw-rdf.xml'));
N._test.ingest(feed('cnbc-world', 'publisher', 'cnbc'), fixture('cnbc.xml'));
N._test.ingest(feed('fed-press', 'publisher', 'fed'), fixture('official-atom.xml'));
const arts = [...N._test.articles.values()];
ok(arts.length === 15, 'all headlines stored once', arts.length);
const apple = arts.filter((a: any) => /Ternus/.test(a.title));
ok(apple.length === 3 && new Set(apple.map((a: any) => a.cluster)).size === 1, 'three outlets’ Ternus headlines form one story', apple.map((a: any) => a.cluster));
ok(apple.find((a: any) => a.publisher === 'Reuters')?.tier === 'wire', 'Google News item attributed to Reuters (wire)');
ok(arts.find((a: any) => /federalreserve/.test(a.url))?.tier === 'official', 'Fed press release is official');
N._test.reconcileSignals();
const sigs = [...N._test.signals.values()];
const ternus = sigs.find((s: any) => s.kind === 'appointment' && s.person === 'John Ternus');
ok(ternus?.entityId === 'company:apple', 'Ternus signal targets Apple', ternus?.entityId);
ok(ternus?.strength === 'corroborated' && ternus.publishers.length === 3, 'corroborated by 3 outlets', ternus && { strength: ternus.strength, publishers: ternus.publishers });
ok(ternus?.status === 'differs-from-record', 'differs from curated CEO record', ternus?.status);
const appleE = G.getEntity('company:apple');
ok(appleE.facts.some((f: any) => f.quality === 'reported' && f.value === 'John Ternus' && f.sourceId === 'trusted-news'), 'Apple gets a "reported" fact');
ok(/Ternus/.test(G.getEntity('person:tim-cook').attrs?.newsNote || ''), 'Tim Cook profile flagged with a news note');
ok(G.getEntity('person:tim-cook').attrs?.newsNote && relsCurrent('person:tim-cook'), 'curated CEO relationship is NOT deleted (flag only)');
const sawan = sigs.find((s: any) => s.kind === 'departure' && s.person === 'Wael Sawan');
ok(sawan?.strength === 'single-source' && !G.getEntity('person:wael-sawan').attrs?.newsNote, 'single-source departure listed but not flagged on the profile', sawan && { strength: sawan.strength });
const paz = sigs.find((s: any) => s.kind === 'election-win' && s.person === 'Rodrigo Paz');
ok(paz?.strength === 'corroborated' && paz.relatedIds?.includes('event:test-bolivia-runoff'), 'Bolivia result corroborated (Reuters + DW) and linked to the election', paz && { strength: paz.strength, related: paz.relatedIds });
ok(G.getEntity('event:test-bolivia-runoff').attrs?.reportedOutcome?.winner === 'Rodrigo Paz', 'election gets a reported winner');
ok(!sigs.some((s: any) => s.person === 'Ana Pereira'), 'untagged (fictional) country produces no signal');
N._test.reconcileSignals();
ok(G.getEntity('company:apple').facts.filter((f: any) => f.sourceId === 'trusted-news').length === 1, 'reconciling twice does not duplicate facts');

const news = N.newsFor('company:apple');
ok(news.length === 1 && news[0].corroboration === 3, 'entity news returns one story with corroboration 3', news.map((n: any) => [n.title, n.corroboration]));
ok(news[0].tier === 'wire', 'lead headline is from the highest-tier outlet', news[0]?.tier);

console.log('\nTop news: the order of the story list');
// One more headline, newer than all the others and carried by a single outlet.
N._test.ingest(feed('bbc-world', 'publisher', 'bbc'), `<?xml version="1.0"?><rss version="2.0"><channel><title>BBC News</title><item><title>Volcano erupts on Iceland's Reykjanes peninsula, flights diverted</title><link>https://www.bbc.com/news/articles/c0volcano01</link><pubDate>${new Date(Date.now() - 30 * 60_000).toUTCString()}</pubDate></item></channel></rss>`);
const top = N.latestStories({ hours: 72 });
const carried = top.map((s: any) => s.corroboration);
ok(/Ternus/.test(top[0]?.title) && top[0].corroboration === 3 && /Paz/.test(top[1]?.title) && top[1].corroboration === 2, 'stories carried by the most trusted outlets come first (Ternus: 3 outlets, Bolivia: 2)', top.slice(0, 3).map((s: any) => [s.title, s.corroboration]));
ok(carried.every((n: number, i: number) => i === 0 || carried[i - 1] >= n), 'no story is ranked above one carried by more outlets', carried);
const singles = top.filter((s: any) => s.corroboration === 1);
ok(/Volcano/.test(singles[0]?.title) && singles.every((s: any, i: number) => i === 0 || singles[i - 1].lastUpdate >= s.lastUpdate), 'among stories carried by as many outlets, the newest comes first', singles.map((s: any) => [s.title, s.lastUpdate]));
ok(/Ternus/.test(N.latestStories({ hours: 72, limit: 1 })[0]?.title), 'a short list still starts with the most widely carried story');
ok(/Volcano/.test(N.latestStories({ hours: 72, sort: 'newest' })[0]?.title), '“Newest first” lists stories by time alone');

console.log('\nThe docs count the feeds the newsroom reads');
const docFiles = ['README.md', 'DATA_SOURCES.md', ...fs.readdirSync('docs').filter((f) => f.endsWith('.md')).map((f) => path.join('docs', f))];
const feedCounts = docFiles.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/\b(\d+) (?:trusted )?(?:news )?feeds\b/g)].map((m) => `${f}: ${m[1]}`));
ok(feedCounts.length > 0 && feedCounts.every((s) => s.endsWith(`: ${N.FEEDS.length}`)), `every number of news feeds the docs give is ${N.FEEDS.length}, the length of FEEDS`, feedCounts);

function relsCurrent(id: string) { return G.relsOfType(id, 'leads', 'out').some((r: any) => r.to === 'company:apple' && !r.validTo); }

// ───────────────────────── Keeping the news current with nobody involved ─────────────────────────
const SC = await imp('server/schedule.ts');
const CH = await imp('server/changes.ts');
const DB = await imp('server/db.ts');
const AL = await imp('server/alerts.ts');
await imp('server/web/links.ts'); // registers the news-web connector
const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const iso = (ms: number) => new RealDate(ms).toISOString();
const fx = (f: string) => fs.readFileSync(path.join('scripts/fixtures/news', f), 'utf8').replace(/\{\{H(\d+)\}\}/g, (_m, h) => new RealDate(clock - Number(h) * HOUR).toUTCString());
const answerWith = (body: string, status = 200, type = 'application/rss+xml') => new Response(body, { status, headers: { 'Content-Type': type } });
const word = (seed: string, n: number) => crypto.createHash('sha1').update(seed).digest('hex').slice(n * 6, n * 6 + 6);
/** A headline nobody else carries: made-up words, so it joins no story and names no entity. */
const unique = (seed: string) => `Qx${word(seed, 0)} Vy${word(seed, 1)} Wz${word(seed, 2)} bulletin`;
const item = (title: string, link: string, at: number, source?: { name: string; url: string }) => `<item><title>${title}</title><link>${link}</link><pubDate>${new RealDate(at).toUTCString()}</pubDate>${source ? `<source url="${source.url}">${source.name}</source>` : ''}</item>`;
const channel = (items: string[]) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>t</title>${items.join('')}</channel></rss>`;
const WIRE_NAMES: Record<string, string> = { 'reuters.com': 'Reuters', 'apnews.com': 'Associated Press', 'bloomberg.com': 'Bloomberg', 'ft.com': 'Financial Times', 'wsj.com': 'The Wall Street Journal' };
// On each day the terminal was off, Reuters and AP both carried one story (a different one each day).
const DAY_STORIES = ['Norway and Chile sign fisheries pact in Oslo', 'Peru elects new parliament speaker after vote', 'Kenya opens rail line to Uganda border'];
let failWindow = ''; let manyPerDay = 0; let offline = false; let failSites = false; let sorryWindow = '';
const feedUrls = new Set<string>(N.FEEDS.flatMap((f: any) => [f.url, ...(f.fallbacks || [])]));
const special = new Map<string, () => Response>();
/** Every feed answers with two current headlines of its own unless a check says otherwise; Google News
 *  answers a site's searches (a day window when asked after:/before:). */
// The hosts the news reads: its feeds', its publishers' (homepages, site searches) and Google News.
// Other modules follow the organisations connector too (Wikidata, the calendar's bank and agency pages,
// BIS, FRED…): any other host is refused with a silent 503, so this file names none of them; an address
// on a news host that nothing here answers is an unexpected request, and fails the check.
const NEWS_HOSTS = new Set<string>(['news.google.com', ...N.FEEDS.flatMap((f: any) => [f.url, ...(f.fallbacks || [])].map((u: string) => new URL(u).hostname)),
  ...N.FEEDS.flatMap((f: any) => [f.site?.split('/')[0], ...(S.publisherById.get(f.publisherId)?.domains || [])]).filter(Boolean).flatMap((h: string) => [h, h.replace(/^www\./, ''), `www.${h.replace(/^www\./, '')}`])]);
/** NATO's news list as its news pages load it (JSON; pageDate is a day). */
const natoJson = (entries: { title: string; link: string; at: number; description?: string }[]) => JSON.stringify({ pages: entries.map((e) => ({ title: e.title, description: e.description || '', link: e.link, image: 'https://s7g10.scene7.com/is/image/ncia/x', pageDate: new RealDate(e.at).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' }), pageType: 'News' })), pageSize: 10, currentPage: 1 });
route = (url: string) => {
  if (offline) return answerWith('Service Unavailable', 503, 'text/plain'); // the network is not up yet
  const sp = special.get(url); if (sp) return sp();
  const u = new URL(url);
  if (!NEWS_HOSTS.has(u.hostname)) return answerWith('offline check', 503);
  // NATO's own list answers with two current entries of its own, unless a check says otherwise.
  if (url === N.NATO_NEWS_LIST) return answerWith(natoJson([{ title: unique(url), link: `/en/news-and-events/articles/news/x/${word(url, 3)}`, at: clock - HOUR }, { title: unique(`${url}2`), link: `/en/news-and-events/articles/news/x/${word(url, 4)}`, at: clock - 3 * HOUR }]), 200, 'application/json');
  if (u.hostname === 'news.google.com') {
    const q = u.searchParams.get('q') || '';
    const site = /site:(\S+)/.exec(q)?.[1] || 'example.org';
    const src = { name: WIRE_NAMES[site] || site, url: `https://www.${site}` };
    const after = /after:(\d{4}-\d{2}-\d{2})/.exec(q)?.[1];
    if (after) {
      if (failWindow === `${site}|${after}`) return answerWith('Service Unavailable', 503);
      if (sorryWindow === `${site}|${after}`) return answerWith('<html><head><title>Sorry...</title></head><body>unusual traffic</body></html>', 200, 'text/html');
      if (failSites && !WIRE_NAMES[site]) return answerWith('Bad Request', 400);
      const at = RealDate.parse(`${after}T12:00:00Z`); const k = Math.round(at / DAY) % DAY_STORIES.length;
      const wire2 = site === 'reuters.com' || site === 'apnews.com';
      const shared = !wire2 ? [] : manyPerDay ? Array.from({ length: manyPerDay }, (_, i) => item(`${['Norway', 'Chile', 'Kenya', 'Peru', 'Japan', 'Ghana', 'Spain'][i % 7]} Qx${word(after + i, 0)} Vy${word(after + i, 1)} accord`, `https://www.${site}/world/${after}-${i}`, at + i * MIN, src))
        : [item(DAY_STORIES[k], `https://www.${site}/world/story-${after}`, at, src)];
      return answerWith(channel([...shared, item(unique(`${site}${after}`), `https://www.${site}/a/${word(site + after, 3)}`, at + HOUR, src)]));
    }
    return answerWith(channel([item(unique(`${site}-1d`), `https://www.${site}/a/${word(site, 4)}`, clock - HOUR, src)]));
  }
  if (feedUrls.has(url)) return answerWith(channel([item(unique(url), `https://${u.hostname}/a/${word(url, 3)}`, clock - HOUR), item(unique(`${url}2`), `https://${u.hostname}/b/${word(url, 4)}`, clock - 3 * HOUR)]));
  return undefined;
};
const tick = async (ms: number, monoMs?: number) => { clock = ms; await SC._test.tick(ms, monoMs); await SC._test.idle(); };
// The real gate paces Google News at 300 ms between requests; offline there is nothing to be polite to.
(await imp('server/net.ts')).setHostPolicy('news.google.com', { minGapMs: 0, concurrency: 6 });
const feedNow = (id: string) => N.newsStatus().feeds.find((f: any) => f.id === id);
const changesLike = (like: string) => DB.all('SELECT * FROM change_feed WHERE key LIKE ? ORDER BY created_at', like);
const since = (n: number) => requested.slice(n);

console.log('\nFrozen feeds: judged by each feed’s own rhythm');
const spF = P.feedSpacing(P.parseFeed(fx('wsj-world-frozen.xml')), clock);
ok(iso(spF.newest).slice(0, 10) === '2025-01-27' && clock - spF.newest > P.frozenAfter(spF), 'the old WSJ address: its newest headline is from 27 Jan 2025, far older than its rhythm allows', iso(spF.newest));
const spC = P.feedSpacing(P.parseFeed(fx('wsj-world-current.xml')), clock);
ok(spC.n === 6 && clock - spC.newest! < P.frozenAfter(spC), 'the current address is not frozen');
const slow = [0, 2, 3, 5, 21, 23, 24].map((d) => ({ published: iso(clock - (d + 10) * DAY) }));
const spS = P.feedSpacing(slow, clock);
ok(P.frozenAfter(spS) >= 24 * DAY && clock - spS.newest! < P.frozenAfter(spS), 'a feed that once went quiet for 16 days is not called frozen after 10 days without news (1.5 × its longest quiet spell)', P.frozenAfter(spS) / DAY);
ok(P.frozenAfter(P.feedSpacing([{ published: iso(clock - 26 * DAY) }], clock)) === 60 * DAY, 'a feed listing a single headline (as the RBA’s does) is judged only after 60 days');
ok(P.feedSpacing([{}, { published: 'not a date' }], clock).n === 0 && P.frozenAfter(P.feedSpacing([{}], clock)) === 60 * DAY, 'undated headlines teach nothing about a feed’s rhythm');
ok(P.feedSpacing([...slow, { published: '2016-07-30T17:51:00Z' }], clock).longest === spS.longest, 'an evergreen headline years old does not stretch the longest quiet spell');
ok(P.feedLinks(fx('kyiv-home.html'), 'https://kyivindependent.com/').join() === 'https://kyivindependent.com/news-archive/rss/', 'autodiscovery reads the feed address the Kyiv Independent’s homepage advertises', P.feedLinks(fx('kyiv-home.html'), 'https://kyivindependent.com/'));
ok(P.feedLinks('<link rel="alternate" type="application/atom+xml" href="/feed.atom"><link rel="stylesheet" href="/x.css"><link type="application/rss+xml" rel="alternate nofollow" href="feed/?a=1&amp;b=2">', 'https://example.org/news/').join() === 'https://example.org/feed.atom,https://example.org/news/feed/?a=1&b=2', 'relative addresses, attributes in any order and entities are read; stylesheets ignored');

console.log('\nThe scheduler reads the feeds: no page, no request');
N._test.clear(); DB.run("DELETE FROM kv WHERE k LIKE 'news:%' OR k = 'seen:news'");
// The BBC and the Guardian carry one story already at the first run: the stories' baseline.
for (const id of ['bbc-world', 'guardian-world']) { const f = N.FEEDS.find((x: any) => x.id === id); const host = new URL(f.url).hostname; special.set(f.url, () => answerWith(channel([item('Japan and India sign defence pact in Tokyo talks', `https://${host}/japan-india-pact`, clock - 2 * HOUR), item(unique(f.url), `https://${host}/a/${word(f.url, 3)}`, clock - HOUR)]))); }
const wsj = N.FEEDS.find((f: any) => f.id === 'wsj-world');
// The listed address freezes; the fallback answers with current headlines.
special.set(wsj.url, () => answerWith(fx('wsj-world-frozen.xml'))); special.set(wsj.fallbacks[0], () => answerWith(fx('wsj-world-current.xml')));
SC._test.pin(clock); SC._test.setSpacing(0); SC._test.only(['news', 'news-retag']);
// A slow disk for the store's save at the end of the run (store.json.tmp written, then renamed).
const fastWrite = fs.promises.writeFile;
(fs.promises as any).writeFile = async (...a: any[]) => { if (String(a[0]).endsWith('store.json.tmp')) await new Promise((r) => setTimeout(r, 200)); return (fastWrite as any).apply(fs.promises, a); };
N.startNews(); SC.startScheduler();
await tick(clock + 3000);
await N.newsSaved();
{
  const storeFile = path.join(process.env.TERMINAL_DATA_DIR!, 'news', 'store.json');
  const onDisk = (() => { try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch (e: any) { return { error: e.message }; } })();
  const ids = [...N._test.articles.keys()];
  ok(onDisk.lastRun?.ok === N.FEEDS.length && ids.length > 0 && ids.every((id) => onDisk.articles?.some((a: any) => a.id === id)) && !fs.existsSync(`${storeFile}.tmp`),
    'with the disk slow, newsSaved() resolves once the run’s headlines are in store.json, and no .tmp file is left', { lastRun: onDisk.lastRun, error: onDisk.error, inMemory: ids.length, onDisk: onDisk.articles?.length, tmp: fs.existsSync(`${storeFile}.tmp`) });
}
fs.promises.writeFile = fastWrite;
const st1 = SC.jobStatus('news');
ok(st1.lastReason === 'start' && st1.lastOutcome === 'fresh' && N.newsStatus().lastRun?.ok === N.FEEDS.length, 'the run at start reads every feed', { st: st1.state, detail: st1.detail });
ok(!unexpected.length, 'no request went anywhere but the feeds', unexpected.slice(0, 5));
ok(feedNow('wsj-world').ok && feedNow('wsj-world').via === 'fallback' && feedNow('wsj-world').url === wsj.fallbacks[0] && [...N._test.articles.values()].some((a: any) => a.feeds.includes('wsj-world') && /Huda Abdi/.test(a.title)), 'a WSJ address answering only January 2025 headlines is judged frozen; the fallback’s current headlines are read', feedNow('wsj-world'));
ok(SC.jobStatus('news-web')?.nextKind === 'soon', 'the news web is worked out again right after the news run', SC.jobStatus('news-web')?.nextKind);
ok(Object.keys(CH.kvGet('news:steps', {})).length === 1 && !changesLike('news:%').length, 'the first run is the stories’ silent baseline: the story is known, nothing recorded');

console.log('\nA frozen feed is said so, and recovered');
special.set(wsj.fallbacks[0], () => answerWith(fx('wsj-world-frozen.xml')));
const homeAsked = () => requested.filter((u) => u === 'https://wsj.com/').length;
special.set('https://wsj.com/', () => answerWith('<!DOCTYPE html><html><head><title>WSJ</title><link rel="canonical" href="https://www.wsj.com"></head></html>', 200, 'text/html'));
await tick(clock + 31 * MIN);
ok(!feedNow('wsj-world').ok && feedNow('wsj-world').frozen && /^frozen since 2025-01-27/.test(feedNow('wsj-world').lastError) && feedNow('wsj-world').staleRuns === 1, 'with no current address the feed reads “frozen since 2025-01-27”, not ok', feedNow('wsj-world'));
ok(/1 frozen \(The Wall Street Journal — World since 2025-01-27\)/.test(SC.jobStatus('news').detail), 'the news job’s line names the frozen feed', SC.jobStatus('news').detail);
ok(homeAsked() === 0, 'no homepage is read before three stale runs');
await tick(clock + 31 * MIN); await tick(clock + 31 * MIN);
ok(homeAsked() === 1 && feedNow('wsj-world').staleRuns === 3 && feedNow('wsj-world').discoveryAt, 'after three stale runs the publisher’s homepage is checked for a new address, once', homeAsked());
await tick(clock + 31 * MIN);
ok(homeAsked() === 1, 'not again the same day', homeAsked());
// A day on (the feed's record moved back a day, as 48 more runs would leave it):
const wh = N._test.health.get('wsj-world'); wh.discoveryAt = iso(clock - 25 * HOUR); wh.stoppedSince = iso(clock - 25 * HOUR);
await tick(clock + 31 * MIN);
ok(homeAsked() === 2, 'and again a day later', homeAsked());
const stopped = changesLike('source:news-feed%');
ok(stopped.length === 1 && stopped[0].importance === 5 && /^News feed frozen: The Wall Street Journal — World still answers, but its newest headline is from 2025-01-27/.test(stopped[0].title) && stopped[0].source_id === 'terminal-audit', 'frozen for more than 24 hours: one “source” change, importance 5', stopped.map((c: any) => c.title));
special.set(wsj.fallbacks[0], () => answerWith(fx('wsj-world-current.xml')));
await tick(clock + 31 * MIN);
const back = changesLike('source:news-feed-back%');
ok(feedNow('wsj-world').ok && back.length === 1 && back[0].importance === 3, 'current headlines again: the feed is ok and one recovery change is recorded', back.map((c: any) => c.title));
// The address normally read fails (503) while the old one still answers with January 2025 headlines:
// the feed is failing with that answer, not "frozen".
special.set(wsj.url, () => answerWith('Service Unavailable', 503, 'text/plain')); special.set(wsj.fallbacks[0], () => answerWith(fx('wsj-world-frozen.xml')));
await tick(clock + 31 * MIN);
ok(!feedNow('wsj-world').ok && !feedNow('wsj-world').frozen && /^503 from feeds\.content\.dowjones\.io; its older address answers, but its newest headline is from 2025-01-27/.test(feedNow('wsj-world').lastError || ''),
  'its listed address failing while the old one answers with January 2025 headlines: the failure is shown, with the old copy beside it, not “frozen”', feedNow('wsj-world'));
special.delete(wsj.url); special.delete(wsj.fallbacks[0]);

console.log('\nA feed that moved: its address found automatically');
const kyiv = N.FEEDS.find((f: any) => f.id === 'kyivindependent'); const listed = kyiv.url;
kyiv.url = 'https://kyivindependent.com/feed/';
special.set(kyiv.url, () => answerWith('<html>Not found</html>', 404, 'text/html'));
special.set('https://kyivindependent.com/', () => answerWith(fx('kyiv-home.html'), 200, 'text/html'));
special.set(listed, () => answerWith(fx('kyiv-current.xml')));
await tick(clock + 31 * MIN);
const kf = feedNow('kyivindependent');
ok(kf.ok && kf.via === 'found automatically' && kf.url === listed && /address found automatically/.test(kf.name), 'a 404: the homepage’s advertised feed is read the same run, labelled “address found automatically”', kf);
ok(CH.kvGet('news:feed-url:kyivindependent', null)?.url === listed, 'the address found is kept');
const before = requested.length; await tick(clock + 31 * MIN);
ok(since(before).filter((u) => u.includes('kyivindependent')).join() === listed, 'the next run reads the address found, without trying the dead one first', since(before).filter((u) => u.includes('kyivindependent')));
kyiv.url = listed; for (const k of [listed, 'https://kyivindependent.com/feed/', 'https://kyivindependent.com/']) special.delete(k);

console.log('\nA feed its CDN refuses: a headline search');
const cnbc = N.FEEDS.filter((f: any) => f.publisherId === 'cnbc');
for (const f of cnbc) special.set(f.url, () => answerWith('<html>Access Denied</html>', 403, 'text/html'));
const b403 = requested.length; await tick(clock + 31 * MIN);
const searches = since(b403).filter((u) => u.includes('news.google.com') && decodeURIComponent(u).includes('site:cnbc.com when:1d'));
ok(cnbc.every((f: any) => feedNow(f.id).ok && feedNow(f.id).via === 'headline search' && feedNow(f.id).kind === 'search'), 'both CNBC feeds answer 403: read through a Google News search for cnbc.com, labelled “headline search”', cnbc.map((f: any) => feedNow(f.id)));
ok(searches.length === 1, 'one search serves both feeds', searches.length);
for (const f of cnbc) special.delete(f.url);
const imfFeed = N.FEEDS.find((f: any) => f.id === 'imf-news');
special.set(imfFeed.url, () => answerWith('<html>Access Denied</html>', 403, 'text/html'));
const bImf = requested.length; await tick(clock + 31 * MIN);
ok(feedNow('imf-news').via === 'headline search' && since(bImf).map((u) => decodeURIComponent(u)).some((u) => u.includes('site:imf.org/en/News when:1d')), 'the IMF’s refused feed is searched in its news section only (site:imf.org/en/News)', since(bImf).filter((u) => u.includes('imf')));
// NATO's own list not answering: its main site is searched instead (a headline search), on www.nato.int only.
const natoSearch = `https://news.google.com/rss/search?q=${encodeURIComponent('site:www.nato.int when:1d')}&hl=en-US&gl=US&ceid=US:en`, reutersUrl = N.FEEDS.find((f: any) => f.id === 'reuters-wire').url;
special.set(N.NATO_NEWS_LIST, () => answerWith('Service Unavailable', 503, 'text/plain'));
special.set(natoSearch, () => answerWith(channel([])));
special.set(reutersUrl, () => answerWith('<html><head><title>Sorry...</title></head><body>unusual traffic</body></html>', 200, 'text/html'));
const bNato = requested.length;
await tick(clock + 31 * MIN);
ok(since(bNato).includes(natoSearch) && !since(bNato).some((u) => /site%3Anato\.int/.test(u)), 'NATO’s list not answering: its main site only (www.nato.int) is searched instead, not its commands’ and agencies’ subdomains', since(bNato).filter((u) => /nato/.test(u)));
ok(feedNow('nato-news').ok && feedNow('nato-news').items === 0 && feedNow('nato-news').via === 'headline search', 'that site search with nothing in the last day (an empty channel) is read: no headline today, not a failure', feedNow('nato-news'));
ok(!feedNow('reuters-wire').ok && /No items/.test(feedNow('reuters-wire').lastError || ''), 'a wire search answered by a page that is not a feed is a failure', feedNow('reuters-wire'));
special.delete(N.NATO_NEWS_LIST); special.delete(natoSearch); special.delete(reutersUrl);
special.delete(imfFeed.url);

console.log('\nNATO’s news from its own list, dated by NATO');
// NATO's ten newest as its list gave them on 1 December 2026 (the fixture), moved to today: the newest
// today, the others as many days before it as then. Its RSS feed answers 404 and no page advertises one.
const NATO10 = JSON.parse(fs.readFileSync('scripts/fixtures/news/nato-list10.json', 'utf8'));
const natoToday = () => { const shift = Math.round((Date.parse(iso(clock).slice(0, 10)) - Date.parse('2026-12-01')) / DAY); return JSON.stringify({ ...NATO10, pages: NATO10.pages.map((p: any) => ({ ...p, pageDate: new RealDate(Date.parse(`${p.pageDate} UTC`) + shift * DAY).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' }) })) }); };
const parsed = N.parseNatoList(fs.readFileSync('scripts/fixtures/news/nato-list10.json', 'utf8'));
ok(parsed.length === 10 && parsed[0].title === 'NATO Secretary General previews meeting of Allied Foreign Ministers' && parsed[0].published === '2026-12-01T12:00:00.000Z' && parsed[0].url.startsWith('https://www.nato.int/en/news-and-events/articles/news/2026/12/01/') && parsed.every((x: any) => !/selectedLocale/.test(x.url) && !('image' in x)) && /^On Tuesday \(1 December 2026\)/.test(parsed[0].summary),
  'NATO’s list (the live answer of 1 December 2026) gives each entry’s title, address and day (its pageDate, at noon UTC, as the terminal dates days), and its summary; no image', parsed[0]);
{ // That day reads as that day wherever the reader is: 1 December, not the evening of 30 November in New York.
  const dayIn = (tz: string) => new RealDate(parsed[0].published).toLocaleDateString('en-GB', { timeZone: tz, day: 'numeric', month: 'short' });
  ok(['America/Los_Angeles', 'America/New_York', 'Europe/Brussels', 'Asia/Tokyo', 'Australia/Sydney'].every((tz) => dayIn(tz) === '1 Dec'), 'NATO’s day is shown as its day from Los Angeles to Sydney', ['America/Los_Angeles', 'America/New_York', 'Asia/Tokyo', 'Australia/Sydney'].map(dayIn));
}
// Google dated an old NATO page today (the review's search: “…exercise Nordic Response 2024” on 30 November 2026).
special.set(N.NATO_NEWS_LIST, () => answerWith(natoToday(), 200, 'application/json;charset=utf-8'));
special.set(natoSearch, () => answerWith(channel([item('Allies wrap up exercise Nordic Response 2024', 'https://www.nato.int/cps/en/natohq/news_223456.htm', clock - HOUR, { name: 'NATO', url: 'https://www.nato.int' })])));
const bList = requested.length;
await tick(clock + 31 * MIN);
const todayDay = iso(clock).slice(0, 10);
const natoStory = changesLike('news:%').find((c: any) => c.title === 'NATO Secretary General previews meeting of Allied Foreign Ministers');
ok(feedNow('nato-news').ok && feedNow('nato-news').via === 'listed' && since(bList).includes(N.NATO_NEWS_LIST) && !since(bList).includes(natoSearch) && ![...N._test.articles.values()].some((a: any) => /Nordic Response 2024/.test(a.title)),
  'with its list answering, NATO is read from it and not searched: an old page Google dates today makes no story', { feed: feedNow('nato-news'), nordic: [...N._test.articles.values()].filter((a: any) => /Nordic/.test(a.title)).length });
ok(natoStory && natoStory.key.endsWith(':official') && natoStory.importance === 6 && natoStory.at.startsWith(todayDay) && /^Reported by NATO/.test(natoStory.detail),
  'an entry of NATO’s list alone makes a story (news:<story>:official, importance 6), dated by NATO on its day', natoStory && [natoStory.key, natoStory.importance, natoStory.at, natoStory.detail]);
// The list down: a lone NATO headline known only from the site search makes no story; a second outlet makes official-2.
const plan = 'NATO Allies agree new air defence plan for the eastern flank';
special.set(N.NATO_NEWS_LIST, () => answerWith('Service Unavailable', 503, 'text/plain'));
special.set(natoSearch, () => answerWith(channel([item(plan, 'https://www.nato.int/en/news-and-events/articles/news/air-defence-plan', clock - HOUR, { name: 'NATO', url: 'https://www.nato.int' })])));
await tick(clock + 31 * MIN);
const planStored = [...N._test.articles.values()].find((a: any) => a.title === plan);
ok(planStored?.tier === 'official' && planStored.viaSearch && !changesLike('news:%').some((c: any) => c.title.startsWith(plan)), 'its list not answering, a lone official headline dated only by the search makes no story', planStored && { tier: planStored.tier, viaSearch: planStored.viaSearch });
N._test.ingest(N.FEEDS.find((f: any) => f.id === 'bbc-world'), channel([item(`${plan} as Russia warns`, 'https://www.bbc.com/news/articles/nato-air-defence-plan', clock - 30 * MIN)]));
N._test.emitNewsChanges(clock);
const plan2 = changesLike('news:%').find((c: any) => c.title.startsWith(plan));
ok(plan2 && plan2.key.endsWith(':official-2') && plan2.importance === 7, 'a second outlet carrying it makes the story: news:<story>:official-2', plan2 && [plan2.key, plan2.importance]);
special.delete(N.NATO_NEWS_LIST); special.delete(natoSearch);
// One outlet under two names: NATO's list says "NATO", Google's search of www.nato.int "North Atlantic Treaty
// Organization | NATO", with an address of its own on news.google.com (as live on 1 December 2026, when the
// terminal switched from the search to the list). The same headline from both is still one outlet: the story
// stays official, never "official-2", and names NATO once.
{
  const twice = 'NATO and Japan agree to deepen cooperation on cyber defence';
  special.set(N.NATO_NEWS_LIST, () => answerWith(natoJson([{ title: twice, link: '/en/news-and-events/articles/news/2026/x/nato-japan-cyber', at: clock - 2 * HOUR, description: 'Allies and Japan agreed on Monday to work more closely on cyber defence.' }]), 200, 'application/json'));
  await tick(clock + 31 * MIN);
  special.delete(N.NATO_NEWS_LIST);
  N._test.ingest({ ...N.FEEDS.find((f: any) => f.id === 'nato-news'), kind: 'search' }, channel([item(twice, 'https://news.google.com/rss/articles/CBMiNATOJAPANCYBER', clock - HOUR, { name: 'North Atlantic Treaty Organization | NATO', url: 'https://www.nato.int' })]));
  N._test.emitNewsChanges(clock);
  const both = [...N._test.articles.values()].filter((a: any) => a.title === twice);
  const twiceCh = changesLike('news:%').filter((c: any) => c.title === twice);
  const shown = N.latestStories({ q: 'cyber defence' }).find((x: any) => x.title === twice);
  ok(both.length === 2 && new Set(both.map((a: any) => a.cluster)).size === 1 && twiceCh.length === 1 && twiceCh[0].key.endsWith(':official') && /^Reported by NATO;/.test(twiceCh[0].detail) && shown?.corroboration === 1 && !shown.alsoReportedBy.length,
    'NATO under two names (its list’s and Google’s) is one outlet: the story stays official (not official-2), names NATO once, and lists no second outlet', { stored: both.map((a: any) => [a.publisher, a.cluster]), changes: twiceCh.map((c: any) => [c.key, c.detail]), shown: shown && [shown.corroboration, shown.alsoReportedBy] });
}

console.log('\nCatch-up after the computer slept three days');
const lastFresh = Date.parse(SC.jobStatus('news').lastFreshAt);
const b3 = requested.length;
await tick(lastFresh + 3 * DAY, SC._test.mono() + MIN); // three days asleep: the monotonic clock barely moved
const windows = since(b3).map((u) => decodeURIComponent(u)).filter((u) => /after:\d/.test(u));
const wDays = [...new Set(windows.map((u) => /after:(\S+)/.exec(u)![1]))].sort();
const expectDays = [0, 1, 2].map((k) => iso(lastFresh + k * DAY).slice(0, 10));
ok(SC.jobStatus('news').lastReason === 'catch-up' && wDays.join() === expectDays.join() && windows.filter((u) => /after:\S+ before:/.test(u) && /site:(reuters|apnews|bloomberg|ft|wsj)\.com after/.test(u)).length === 15, 'the five wire searches are asked for each of the three days (after:/before:), 15 searches', { reason: SC.jobStatus('news').lastReason, wDays, n: windows.length });
ok(windows.filter((u) => /site:(reuters|apnews|bloomberg|ft|wsj)\.com after/.test(u)).every((u) => { const a = /after:(\d{4}-\d{2}-\d{2}) before:(\d{4}-\d{2}-\d{2})/.exec(u); return !!a && Date.parse(`${a[2]}T00:00:00Z`) - Date.parse(`${a[1]}T00:00:00Z`) === DAY; }), 'each wire window is one day');
const siteSearches = since(b3).map((u) => decodeURIComponent(u)).filter((u) => /site:\S+ after:/.test(u) && !/site:(reuters|apnews|bloomberg|ft|wsj)\.com/.test(u));
ok(siteSearches.length > 0 && siteSearches.length <= 20, 'publisher feeds that no longer reach back to the gap’s start are searched by site, at most 20', siteSearches.length);
ok(siteSearches.some((u) => /site:news\.un\.org after:/.test(u)) && siteSearches.some((u) => /site:consilium\.europa\.eu after:/.test(u)) && !siteSearches.some((u) => /site:(un\.org|europa\.eu) after:/.test(u)),
  'an official feed is searched on its own site (news.un.org, consilium.europa.eu), not its whole domain (job vacancies, legal texts, video pages)', siteSearches.filter((u) => /un\.org|europa\.eu/.test(u)));
const lateNews = changesLike('news:%').filter((c: any) => /Found after the computer was asleep/.test(c.detail || ''));
ok(lateNews.length === 3 && lateNews.every((c: any) => c.importance === 4 && /Reported by (Reuters and Associated Press|Associated Press and Reuters)/.test(c.detail)), 'each day’s story carried by Reuters and AP is recorded as found late (after the computer was asleep), importance one lower (4)', lateNews.map((c: any) => [c.title, c.importance, c.detail]));
ok([...N._test.articles.values()].filter((a: any) => a.late).length >= 6 && N.newsStatus().backfill?.days.length === 3, 'the headlines found are marked late, and the newsroom’s status says what was searched', N.newsStatus().backfill?.days);
ok(/after time off since .*: 3 days and \d+ sites searched again/.test(SC.jobStatus('news').detail), 'the job’s line says it', SC.jobStatus('news').detail);
const b4 = requested.length; await tick(clock + 31 * MIN);
ok(!since(b4).some((u) => /after%3A|after:/.test(u)), 'the next run asks nothing extra', since(b4).filter((u) => /after/.test(u)));

console.log('\nA catch-up that partly failed is finished on the retry');
const fresh2 = Date.parse(SC.jobStatus('news').lastFreshAt);
failWindow = `bloomberg.com|${iso(fresh2 + DAY).slice(0, 10)}`;
const b5 = requested.length; await tick(fresh2 + 3 * DAY, SC._test.mono() + MIN);
const st5 = SC.jobStatus('news');
ok(st5.lastOutcome === 'fresh' && /some searches failed/.test(st5.detail) && /catch-up pending: 1 day of wire searches to try again at/.test(st5.detail) && Date.parse(st5.nextAt) - Date.parse(st5.lastRunAt) === 5 * MIN,
  'one window failing (Bloomberg, one day): the run is fresh (every feed was read), with the catch-up pending, tried again 5 minutes on', { outcome: st5.lastOutcome, detail: st5.detail, next: st5.nextAt });
failWindow = '';
const b6 = requested.length; await tick(Date.parse(SC.jobStatus('news').nextAt));
const retried = since(b6).map((u) => decodeURIComponent(u)).filter((u) => /site:(reuters|apnews|bloomberg|ft|wsj)\.com after:/.test(u));
ok(retried.length === 5 && retried.every((u) => u.includes(`after:${iso(fresh2 + DAY).slice(0, 10)}`)) && SC.jobStatus('news').lastOutcome === 'fresh' && CH.kvGet(N._test.PENDING_KV, null) === null && !/catch-up pending/.test(SC.jobStatus('news').detail),
  'the retry searches only the day that was not complete, and the catch-up is done', retried);
void b5;

console.log('\nA catch-up whose site searches keep failing: the news stays fresh, the searches are tried on a ladder, then given up once');
// Every publisher site search of the catch-up answers 400; the feeds and the wire windows answer.
const freshC = Date.parse(SC.jobStatus('news').lastFreshAt);
const siteAsked = (from: number) => since(from).map((u) => decodeURIComponent(u)).some((u) => /site:\S+ after:/.test(u) && !/site:(reuters|apnews|bloomberg|ft|wsj)\.com/.test(u));
// One feed with a new headline every hour, so the news keeps a current newest date over these days (the
// other feeds' answers here list the same addresses every time).
const bbcUrl = N.FEEDS.find((f: any) => f.id === 'bbc-world').url;
special.set(bbcUrl, () => answerWith(channel([item(unique(`rolling-${Math.floor(clock / HOUR)}`), `https://www.bbc.com/news/articles/rolling-${Math.floor(clock / HOUR)}`, clock - 5 * MIN)])));
failSites = true;
let nC = requested.length;
await tick(freshC + 3 * DAY, SC._test.mono() + MIN);
const firstTry = clock; const tries: number[] = siteAsked(nC) ? [clock] : [];
const stC = SC.jobStatus('news');
ok(stC.lastReason === 'catch-up' && stC.lastOutcome === 'fresh' && stC.state === 'ok' && /catch-up pending: \d+ site searches to try again/.test(stC.detail), 'after three days asleep every feed is read: the run is fresh, with the failed site searches pending', stC.detail);
while (clock < firstTry + 26 * HOUR) { nC = requested.length; await tick(Math.max(clock + 1000, Date.parse(SC.jobStatus('news').nextAt))); if (siteAsked(nC)) tries.push(clock); }
const gapsMin = tries.slice(1).map((t, i) => Math.round((t - tries[i]) / MIN));
ok(tries.length === 15 && gapsMin[0] === 5 && gapsMin[1] === 15 && gapsMin.slice(2).every((m) => m === 120) && tries.at(-1)! - firstTry >= 24 * HOUR, 'the failed site searches are tried again 5 and 15 minutes after the first try, then every 2 hours, for 24 hours of the terminal running', gapsMin);
const gave = changesLike('source:news-backfill:failed:%');
ok(gave.length === 1 && gave[0].importance === 4 && gave[0].kind === 'source' && /kept failing/.test(gave[0].title) && /^Not searched: .*news\.un\.org/.test(gave[0].detail) && /400/.test(gave[0].detail), 'then the catch-up is given up: one change (importance 4) names what was not searched, and why', gave.map((c: any) => [c.title, c.detail.slice(0, 200)]));
ok(!changesLike('source:overdue:news%').length && SC.jobStatus('news').state === 'ok' && SC.jobStatus('news').lastOutcome === 'fresh' && CH.kvGet(N._test.PENDING_KV, null) === null, 'the news is never reported as stopped (“Data source stopped”) while its feeds are read; nothing is pending any more', { overdue: changesLike('source:overdue:news%').map((c: any) => c.title), state: SC.jobStatus('news').state });
failSites = false;

console.log('\nGoogle’s “unusual traffic” page is not a search done');
const freshS = Date.parse(SC.jobStatus('news').lastFreshAt); const sorryDay = iso(freshS + DAY).slice(0, 10);
sorryWindow = `bloomberg.com|${sorryDay}`;
await tick(freshS + 3 * DAY, SC._test.mono() + MIN);
const sorryW = N.newsStatus().backfill?.windows.find((w: any) => w.day === sorryDay && w.feed === 'bloomberg-wire');
ok(SC.jobStatus('news').lastOutcome === 'fresh' && /^not a feed: a web page instead of data \(Sorry\.\.\.\)$/.test(sorryW?.error || '') && !CH.kvGet('news:backfill-days', []).includes(sorryDay), 'a day window answered by Google’s “unusual traffic” page (200, a web page) fails: its day is not taken as searched', sorryW);
sorryWindow = '';
const nS = requested.length; await tick(Date.parse(SC.jobStatus('news').nextAt));
ok(since(nS).map((u) => decodeURIComponent(u)).some((u) => u.includes(`site:bloomberg.com after:${sorryDay}`)) && CH.kvGet('news:backfill-days', []).includes(sorryDay) && CH.kvGet(N._test.PENDING_KV, null) === null, 'that day is asked again 5 minutes later, and done', since(nS).filter((u) => /after/.test(u)).length);
special.delete(bbcUrl);

console.log('\nTen days asleep: five days searched, the rest said');
const b10 = requested.length; const fresh10 = Date.parse(SC.jobStatus('news').lastFreshAt);
manyPerDay = 14; const lateBefore = changesLike('news:%').filter((c: any) => /Found after/.test(c.detail || '')).length;
await tick(fresh10 + 10 * DAY, SC._test.mono() + MIN);
manyPerDay = 0;
const lateNow = changesLike('news:%').filter((c: any) => /Found after/.test(c.detail || '')).length - lateBefore;
const lateSummary = changesLike('news:late-summary:%');
ok(lateNow === 60 && lateSummary.length === 1 && /^10 more corroborated stories from while the computer was asleep/.test(lateSummary[0].title) && lateSummary[0].importance === 4, '70 stories found late: the 60 carried most widely one by one, the other 10 in one change', { lateNow, summary: lateSummary.map((c: any) => c.title) });
const w10 = [...new Set(since(b10).map((u) => decodeURIComponent(u)).filter((u) => /site:reuters\.com after:/.test(u)).map((u) => /after:(\S+)/.exec(u)![1]))].sort();
ok(w10.length === 5 && w10.at(-1) === iso(clock - DAY).slice(0, 10), 'only the five most recent days are searched (newest first)', w10);
const notSearched = changesLike('source:news-backfill:not-searched%');
ok(notSearched.length === 1 && notSearched[0].importance === 4 && /was not searched again/.test(notSearched[0].title), 'the earlier days are summarised in one change', notSearched.map((c: any) => c.title));

console.log('\nTwo days off, and the network not up for the first run');
// A feed counts as stopped after 24 hours of the terminal running without a current headline from it:
// days the terminal was off are not counted, so a first run without a network is no alarm.
offline = true;
const feedStops = () => changesLike('source:news-feed%').length;
const stopsBefore = feedStops();
await tick(clock + 2 * DAY, SC._test.mono() + MIN);
ok(SC.jobStatus('news').lastReason === 'catch-up' && N.newsStatus().lastRun?.ok === 0 && feedStops() === stopsBefore, 'every feed fails on the first run after two days off: no feed is recorded as stopped', { reason: SC.jobStatus('news').lastReason, ok: N.newsStatus().lastRun?.ok, stops: changesLike('source:news-feed%').map((c: any) => c.title).slice(stopsBefore) });
offline = false;
for (let i = 0; i < 6 && SC.jobStatus('news').lastOutcome !== 'fresh'; i++) await tick(Math.max(clock + 10 * MIN, Date.parse(SC.jobStatus('news').nextAt || '0')));
ok(SC.jobStatus('news').lastOutcome === 'fresh' && feedStops() === stopsBefore, 'the network up, the next run reads them and finishes the catch-up: still nothing recorded as stopped or back', SC.jobStatus('news').detail);

console.log('\nThe gap’s days are Google’s Pacific days');
// Google News reads after:/before: as US Pacific days: a gap that began at 03:00 UTC began on the
// Pacific day before, which is searched too.
ok(N._test.searchDays(RealDate.parse('2026-12-01T03:00:00Z'), RealDate.parse('2026-12-04T09:00:00Z')).join() === '2026-12-03,2026-12-02,2026-12-01,2026-11-30'
  && N._test.searchDays(RealDate.parse('2026-12-01T09:00:00Z'), RealDate.parse('2026-12-04T09:00:00Z')).join() === '2026-12-03,2026-12-02,2026-12-01',
  'a gap from 03:00 UTC also searches the Pacific day it began on; one from 09:00 UTC starts on its own day',
  N._test.searchDays(RealDate.parse('2026-12-01T03:00:00Z'), RealDate.parse('2026-12-04T09:00:00Z')));

console.log('\nHours of stale runs while the terminal runs are not time off');
// Eight feeds fail for three and a half hours (the run is stale and retried), with no gap: the
// terminal ran all along. Nothing is searched again and nothing is marked found late.
const failing = N.FEEDS.filter((f: any) => f.kind === 'publisher' && !f.fallbacks && !['bbc-world', 'guardian-world'].includes(f.id)).slice(0, 8);
for (const f of failing) special.set(f.url, () => answerWith('Internal Server Error', 500, 'text/plain'));
const bStale = requested.length; const staleFrom = clock; // the catch-up run above started then: what it found is late, rightly
for (let i = 0; i < 21; i++) await tick(clock + 10 * MIN);
ok(SC.jobStatus('news').lastOutcome === 'stale' && clock - Date.parse(SC.jobStatus('news').lastFreshAt) > 3 * HOUR, 'the news job has been stale for over three hours', { outcome: SC.jobStatus('news').lastOutcome, lastFresh: SC.jobStatus('news').lastFreshAt });
const staleStory = 'Ghana and Togo agree border trade corridor';
for (const id of ['bbc-world', 'guardian-world']) { const f = N.FEEDS.find((x: any) => x.id === id); const host = new URL(f.url).hostname; special.set(f.url, () => answerWith(channel([item(`${staleStory}${id === 'guardian-world' ? ' deal' : ''}`, `https://${host}/ghana-togo-corridor`, clock - HOUR)]))); }
await tick(clock + 10 * MIN);
const ghana = changesLike('news:%').find((c: any) => c.title.startsWith(staleStory));
ok(!since(bStale).some((u) => /after%3A|after:/.test(u)) && ![...N._test.articles.values()].some((a: any) => a.late && Date.parse(a.firstSeen) > staleFrom),
  'no day or site is searched again and no headline is marked found late', { after: since(bStale).filter((u) => /after/.test(u)).slice(0, 3), late: [...N._test.articles.values()].filter((a: any) => a.late && Date.parse(a.firstSeen) > staleFrom).slice(0, 3).map((a: any) => [a.title, a.firstSeen, a.late]) });
ok(ghana && ghana.importance === 5 && !/Found after/.test(ghana.detail || ''), 'a story corroborated meanwhile is recorded as it happens (importance 5, no late note)', ghana && [ghana.importance, ghana.detail]);
for (const f of failing) special.delete(f.url);
for (const id of ['bbc-world', 'guardian-world']) special.delete(N.FEEDS.find((x: any) => x.id === id).url);
await tick(clock + 10 * MIN);
ok(SC.jobStatus('news').lastOutcome === 'fresh', 'the feeds answer again: the run is fresh');

console.log('\nStories that grow');
addUser('n1');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'news5', 'n1', 'News 5', JSON.stringify({ kinds: ['news'], anyOfKinds: true, minImportance: 5 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'news7', 'n1', 'News 7', JSON.stringify({ kinds: ['news'], anyOfKinds: true, minImportance: 7 }), iso(clock), iso(clock));
AL.invalidateRules();
const pubFeed = (id: string) => N.FEEDS.find((f: any) => f.id === id);
const one = (title: string, link: string, at = clock - HOUR) => channel([item(title, link, at)]);
const story = 'Brazil and Argentina agree common currency plan for trade';
N._test.ingest(pubFeed('bbc-world'), one(story, 'https://www.bbc.com/news/articles/brazil-argentina-currency'));
N._test.ingest(pubFeed('guardian-world'), one(`${story} deals`, 'https://www.theguardian.com/world/brazil-argentina-currency'));
const r2 = N._test.emitNewsChanges(clock);
const step2 = changesLike('news:%:2').filter((c: any) => /Brazil and Argentina/.test(c.title));
ok(r2.recorded === 1 && step2.length === 1 && step2[0].importance === 5 && step2[0].magnitude === 2 && step2[0].grp === `news:${step2[0].key.split(':')[1]}`, 'two outlets: news:<story>:2, importance 5, in the story’s group', step2.map((c: any) => [c.key, c.importance, c.grp]));
ok(/^Reported by (BBC News and The Guardian|The Guardian and BBC News); first reported /.test(step2[0].detail), 'it names the outlets that carried it and when it was first reported', step2[0].detail);
const cid = step2[0].key.split(':')[1];
clock += 2 * DAY; // two days on, three more outlets carry it
N._test.ingest(pubFeed('nyt-world'), one(`${story} talks`, 'https://www.nytimes.com/2026/12/01/world/brazil-argentina-currency.html', clock - HOUR));
N._test.ingest(pubFeed('dw-world'), one(`${story} today`, 'https://www.dw.com/en/brazil-argentina-currency/a-1', clock - HOUR));
N._test.ingest(pubFeed('npr-world'), one(`${story} news`, 'https://www.npr.org/2026/12/03/brazil-argentina-currency', clock - HOUR));
clock += HOUR;
N._test.emitNewsChanges(clock);
const step4 = CH.getChange(`news:${cid}:4+`);
ok(step4 && step4.importance === 7 && step4.magnitude === 5 && step4.grp === `news:${cid}` && !CH.getChange(`news:${cid}:3`), 'four outlets or more (five here): news:<story>:4+, importance 7, same group', step4 && [step4.key, step4.importance, step4.magnitude]);
const al5 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'news5'").map((r: any) => r.change_key).filter((k: string) => k.startsWith(`news:${cid}`));
const al7 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'news7'").map((r: any) => r.change_key).filter((k: string) => k.startsWith(`news:${cid}`));
ok(al5.join() === `news:${cid}:2` && al7.join() === `news:${cid}:4+`, 'a rule from importance 5 is alerted once (at two outlets), one from 7 once (at four)', { al5, al7 });
clock += DAY + 2 * HOUR; // the first two outlets' headlines leave the 72 hours: three outlets left
const aged = [...N._test.articles.values()].filter((a: any) => a.cluster === cid && a.published >= iso(clock - 72 * HOUR)).length;
ok(aged === 3 && N._test.emitNewsChanges(clock).recorded === 0 && !CH.getChange(`news:${cid}:3`), 'fewer outlets as headlines age out (five to three) is not recorded', aged);

// A story an official source publishes first, then the press carries: it grows too.
const offStory = 'United States and Mexico sign border trade agreement';
N._test.ingest(pubFeed('whitehouse'), one(offStory, 'https://www.whitehouse.gov/briefings-statements/2026/12/us-mexico-border-trade'));
N._test.emitNewsChanges(clock);
const offFirst = changesLike('news:%').find((c: any) => c.title.startsWith(offStory));
const ocid = offFirst?.key.split(':')[1];
ok(offFirst && offFirst.key.endsWith(':official') && offFirst.importance === 6, 'an official source alone: news:<story>:official, importance 6', offFirst && [offFirst.key, offFirst.importance]);
N._test.ingest(pubFeed('bbc-world'), one(`${offStory} talks`, 'https://www.bbc.com/news/articles/us-mexico-border-trade'));
N._test.ingest(pubFeed('guardian-world'), one(`${offStory} deal`, 'https://www.theguardian.com/world/us-mexico-border-trade'));
clock += MIN; N._test.emitNewsChanges(clock);
const offGrown = CH.getChange(`news:${ocid}:official-3+`);
ok(offGrown && offGrown.importance === 8 && offGrown.grp === `news:${ocid}`, 'carried by two outlets as well: news:<story>:official-3+, importance 8, same group', offGrown && [offGrown.key, offGrown.importance]);
const o5 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'news5'").map((r: any) => r.change_key).filter((k: string) => k.startsWith(`news:${ocid}`));
const o7 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'news7'").map((r: any) => r.change_key).filter((k: string) => k.startsWith(`news:${ocid}`));
ok(o5.join() === `news:${ocid}:official` && o7.join() === `news:${ocid}:official-3+`, 'the importance-5 rule heard it once (alone), the importance-7 rule once (when the press carried it)', { o5, o7 });

// A story one outlet carried before the gap, and a second outlet's earlier headline that only the
// catch-up found: it became a story because of the time off, so it is recorded as found late.
const ferry = 'Malta and Cyprus agree new ferry link';
N._test.ingest(pubFeed('bbc-world'), one(ferry, 'https://www.bbc.com/news/articles/malta-cyprus-ferry', clock - 2 * HOUR));
clock += 2 * DAY;
N._test.ingest(N.FEEDS.find((f: any) => f.id === 'reuters-wire'), channel([item(`${ferry} deal`, 'https://www.reuters.com/world/malta-cyprus-ferry-2026', clock - 2 * DAY - 3 * HOUR, { name: 'Reuters', url: 'https://www.reuters.com' })]), { since: iso(clock - 2 * DAY - 4 * HOUR), before: clock - 30 * MIN });
N._test.emitNewsChanges(clock);
const ferryChange = changesLike('news:%').find((c: any) => c.title.startsWith(ferry));
ok(ferryChange && /Found after the terminal was not running/.test(ferryChange.detail || '') && ferryChange.importance === 4, 'a story that only the catch-up’s headline made a story is found late, even when the earlier outlet’s headline is the later one', ferryChange && [ferryChange.importance, ferryChange.detail]);

console.log('\nThe upgrade from stories recorded once');
const stepsNow = CH.kvGet('news:steps', {});
DB.run("DELETE FROM kv WHERE k = 'news:steps'");
CH.kvSet('seen:news', { v: 2, keys: Object.keys(stepsNow).map((c) => `news:${c}`) });
ok(N._test.emitNewsChanges(clock).recorded === 0, 'with the earlier version’s list of stories seen, the first run after the upgrade records nothing');
DB.run("DELETE FROM kv WHERE k = 'news:steps'"); CH.kvSet('seen:news', { v: 2, keys: Object.keys(stepsNow).map((c) => `news:${c}`) });
N._test.ingest(pubFeed('bbc-world'), one('Chile and Peru open joint lithium refinery', 'https://www.bbc.com/news/articles/chile-peru-lithium', clock - HOUR));
N._test.ingest(pubFeed('npr-world'), one('Chile and Peru open joint lithium refinery plant', 'https://www.npr.org/2026/12/chile-peru-lithium', clock - HOUR));
const up = N._test.emitNewsChanges(clock);
ok(up.recorded === 1 && changesLike('news:%:2').some((c: any) => /lithium/.test(c.title)), 'a story corroborated since the last run of the earlier version is still announced', up);

console.log('\nEntities found later: re-tagged after the knowledge web changes');
await tick(clock + MIN); // whatever fell due while the clock was moved runs first (the re-tag's own daily run among them)
const alliance = 'Test Alliance of Nations';
// A rule for the alliance exists before the story (it is not yet an entity the terminal knows).
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'alliance', 'n1', 'The alliance', JSON.stringify({ entities: ['igo:wd-q999999'], minImportance: 5 }), iso(clock), iso(clock));
AL.invalidateRules();
clock += 1000;
N._test.ingest(pubFeed('bbc-world'), one(`${alliance} admits Norway and Iceland`, 'https://www.bbc.com/news/articles/alliance-admits', clock - HOUR));
N._test.ingest(pubFeed('guardian-world'), one(`${alliance} admits Norway and Iceland after summit`, 'https://www.theguardian.com/world/alliance-admits', clock - HOUR));
N._test.emitNewsChanges(clock);
const allianceChange = changesLike('news:%').find((c: any) => c.title.startsWith(alliance));
ok(allianceChange && !CH.getChange(allianceChange.key).entityIds.includes('igo:wd-q999999'), 'recorded before the organisation is known: it names only the countries', allianceChange && CH.getChange(allianceChange.key).entityIds);
// The organisations connector reads its copy (seeded: Wikidata now lists the alliance) and adds it to the web.
const seedCache = (key: string, payload: unknown) => { const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt: iso(clock - MIN), payload })); };
seedCache('wd:organizations:v2', { memberships: [], orgs: [{ qid: 'Q999999', label: alliance, desc: 'an alliance used in the offline checks', aliases: [], sitelinks: 3 }], leaders: [] });
await SC.runJobNow('wikidata-organizations');
ok(G.getEntity('igo:wd-q999999')?.name === alliance && SC.jobStatus('news-retag')?.nextKind === 'soon', 'the connector run adds the organisation, and the re-tag is due 10 seconds later (no timer of its own)', SC.jobStatus('news-retag')?.nextKind);
ok(!CH.getChange(allianceChange.key).entityIds.includes('igo:wd-q999999') && !DB.all("SELECT * FROM alert_matches WHERE rule_id = 'alliance'").length, 'until then the story keeps its entities');
await tick(clock + 11_000);
ok(CH.getChange(allianceChange.key).entityIds.includes('igo:wd-q999999') && /1 recorded story gained entities/.test(SC.jobStatus('news-retag').detail), 'the stored story gains the organisation', SC.jobStatus('news-retag').detail);
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'alliance'").length === 1, 'the rule watching it is alerted once');
await SC.runJobNow('news-retag');
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'alliance'").length === 1, 'tagging again alerts no one twice');

console.log('\nA full store takes in no headline it would drop again');
// After a catch-up fills the store, feeds still list headlines older than all it keeps: taken in, they
// would be dropped at the end of the run and counted as new headlines on every run.
N._test.setMaxArticles(50); N._test.prune();
const floorAt = Math.min(...[...N._test.articles.values()].map((a: any) => Date.parse(a.published)));
const full = N._test.ingest(pubFeed('bbc-world'), channel([
  item('Estonia and Latvia sign an older rail agreement', 'https://www.bbc.com/news/articles/older-rail', floorAt - HOUR),
  item('Estonia and Latvia open a new ferry route today', 'https://www.bbc.com/news/articles/new-ferry', clock - MIN)]));
ok(full.added === 1 && ![...N._test.articles.values()].some((a: any) => /older rail agreement/.test(a.title)), 'a headline older than everything a full store keeps is not taken in; a new one is', full);
N._test.setMaxArticles(6000);

console.log('\nGovernors and party leaders compared with the record');
G.upsertEntity({ id: 'institution:test-bank', type: 'institution', name: 'Test Central Bank', depth: 'baseline', facts: [], attrs: {}, sources: ['wikidata-institutions'] });
G.upsertEntity({ id: 'person:test-governor', type: 'person', name: 'Test Governor', depth: 'baseline', facts: [], attrs: {}, sources: ['wikidata-institutions'] });
G.upsertEntity({ id: 'person:test-leader', type: 'person', name: 'Test Leader', depth: 'baseline', facts: [], attrs: {}, sources: ['curated'] });
G.setLiveRels('test-cb', [{ from: 'institution:test-bank', to: 'country:NOR', type: 'central_bank_of' }, { from: 'person:test-governor', to: 'institution:test-bank', type: 'leads' }]);
G.setLiveRels('test-party', [{ from: 'person:test-leader', to: 'party:uk-labour', type: 'leads' }]);
ok(N._test.holders('country:NOR', 'central-bank-governor').includes('person:test-governor'), 'the governor: whoever leads the country’s central bank now');
ok(N._test.holders('party:uk-labour', 'leader').includes('person:test-leader'), 'a party leader: whoever leads the party now');
N._test.ingest(pubFeed('bbc-world'), one('Jane Roe named Norway central bank governor', 'https://www.bbc.com/news/articles/norway-governor', clock - HOUR));
N._test.ingest(pubFeed('guardian-world'), one('Jane Roe named Norway central bank governor in surprise move', 'https://www.theguardian.com/world/norway-governor', clock - HOUR));
N._test.reconcileSignals();
const gov = [...N._test.signals.values()].find((x: any) => x.person === 'Jane Roe');
ok(gov?.status === 'differs-from-record' && gov.recordHolders?.includes('Test Governor'), 'a corroborated report of a new governor is checked against the record and flagged', gov && { status: gov.status, holders: gov.recordHolders });

console.log('\nHeadlines kept as long as the pages say');
// 16 days of 1,800 headlines a day, two in three naming an entity (as the live store did): those naming
// one are kept 14 days, the rest 72 hours, within 20,000.
N._test.clear(); N._test.setMaxArticles(20000);
for (let d = 0; d < 16; d++) for (let i = 0; i < 1800; i++) {
  const id = `keep-${d}-${i}`, tagged = i % 3 !== 0;
  N._test.articles.set(id, { id, url: `https://www.bbc.com/news/articles/${id}`, title: `Headline ${id}`, publisher: 'BBC News', publisherId: 'bbc', domain: 'bbc.com', tier: 'major', published: iso(clock - d * DAY - i * 40_000), firstSeen: iso(clock), feeds: ['bbc-world'], topics: ['world'],
    tags: tagged ? [{ id: 'country:FRA', in: 'title', via: 'name' }] : [], key: [id], cluster: id });
}
N._test.prune();
const kept = [...N._test.articles.values()];
const oldestTagged = Math.min(...kept.filter((a: any) => a.tags.length).map((a: any) => Date.parse(a.published)));
ok(kept.some((a: any) => a.tags.length && clock - Date.parse(a.published) > 13 * DAY) && !kept.some((a: any) => !a.tags.length && clock - Date.parse(a.published) > 72 * HOUR) && !kept.some((a: any) => clock - Date.parse(a.published) > 14 * DAY) && kept.length <= 20000,
  'headlines naming an entity 13 days old are kept; those naming none go after 72 hours; nothing older than 14 days stays', { kept: kept.length, oldestTaggedDays: (clock - oldestTagged) / DAY });
ok(N.newsStatus().keepDays === 14 && N._test.maxArticles() === 20000, 'the pages’ “kept 14 days” is the span the store holds', N.newsStatus().keepDays);
N._test.setMaxArticles(10000); N._test.prune();
ok(N.newsStatus().keepDays < 14 && N.newsStatus().keepDays >= 1 && N._test.articles.size === 10000, 'a store held to a shorter span by its cap says so: the pages give the days it holds', N.newsStatus().keepDays);
N._test.clear(); N._test.setMaxArticles(20000);

console.log('\nOther jobs’ requests are refused without naming them');
const nU = unexpected.length;
const other = await fetch('https://data.example-agency.org/calendar.json').then((r) => r.status, () => 0);
const strayFeed = await fetch('https://feeds.bbci.co.uk/news/not-a-feed.xml').then(() => 'answered', () => 'failed');
ok(other === 503 && unexpected.length === nU + 1 && unexpected.at(-1) === 'https://feeds.bbci.co.uk/news/not-a-feed.xml' && strayFeed === 'failed', 'a host the news does not read gets a silent 503 (a new job elsewhere stays green); an unknown address on a feed’s host is an unexpected request', { other, strayFeed, unexpected: unexpected.slice(nU) });
unexpected.splice(nU); // that one was asked on purpose

ok(!unexpected.length, 'no request went anywhere but the feeds, searches and fixtures named here', unexpected);

function addUser(id: string) { DB.run('INSERT OR IGNORE INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)', id, `${id}@example.org`, 'x', iso(clock)); }

// Windows keeps the SQLite file locked until exit, so cleanup may fail there; a leftover temp folder is harmless.
try { fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(failures ? `\n${failures} check(s) failed` : '\nAll news checks passed');
process.exitCode = failures ? 1 : 0;
