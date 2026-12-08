// Offline checks for official travel advice (server/travelAdvice.ts, the WARN function, the map
// layer "Travel advice"): the four governments' readers, country codes, the "highest of" layer and
// its labels, change emission and keys, the UK index diff, staleness, Germany's opt-in and the
// WARN examples. Run: npm run check:travel
//
// Fixtures (scripts/fixtures/travel/): the US, Canadian and UK files are trimmed from the real
// answers of 28 Nov 2026 (US: public domain; Canada: Open Government Licence – Canada; UK: Open
// Government Licence v3.0). Each "-run2" file is the same records with synthetic edits that stand
// for a later run (a level raised or lowered, a date moved). Germany's files are synthetic in the
// Office's exact schema: its terms allow reuse only of complete, current information.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
// A fixed clock, the morning after the fixtures' newest date (the UK's update of 2 December 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-03T09:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-travel-check-'));
process.env.TRAVEL_ADVICE_GERMANY = '1';
const FX = (f: string) => JSON.parse(fs.readFileSync(path.resolve('scripts/fixtures/travel', f), 'utf8'));
// Nothing here may reach the network. Addresses with a fixture are answered from it (and counted);
// any other address fails loudly.
const served = new Map<string, unknown>(); const calls: string[] = [];
globalThis.fetch = (async (u: any) => {
  const url = String(u); calls.push(url);
  if (served.has(url)) return new Response(JSON.stringify(served.get(url)), { status: 200, headers: { 'content-type': 'application/json' } });
  throw new Error(`network call in an offline check: ${url}`);
}) as any;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const cacheFile = (key: string) => path.join(process.env.TERMINAL_DATA_DIR!, 'cache', crypto.createHash('sha1').update(key).digest('hex') + '.json');
const seed = (key: string, payload: unknown, at = new Date().toISOString()) => { fs.mkdirSync(path.dirname(cacheFile(key)), { recursive: true }); fs.writeFileSync(cacheFile(key), JSON.stringify({ fetchedAt: at, payload })); };
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
// The cache writes its disk copy in the background: let those writes land before a test replaces the file.
const settle = () => new Promise((r) => setTimeout(r, 300));

const T = await imp('server/travelAdvice.ts');
const R = await imp('server/mapRegistry.ts');
const Ch = await imp('server/changes.ts');
const Cache = await imp('server/cache.ts');
const N = await imp('server/net.ts');
const C = await imp('server/data/curated.ts');
const F = await imp('shared/functions.ts');
const L = await imp('src/map/layers.ts');
const A = await imp('server/alerts.ts');
N.setHostPolicy('www.gov.uk', { minGapMs: 0 }); // the real gap (250 ms) only slows the check
T._test.setMinEntries(1); // fixtures hold a few countries, not two hundred

// ───────────────────────── Readers and country codes ─────────────────────────
console.log('United States: levels, dates and country codes');
const usRaw = FX('us-advisories.json');
const us = T.parseUs(T.lightUs(usRaw));
const usA = (iso: string) => us.advice.get(iso);
// The Category field holds the State Department's own codes, not ISO 3166: read as ISO2, "CH" would be
// Switzerland, "AU" Australia, "AS" American Samoa, "GM" Gambia and "BA" Bosnia.
ok(usRaw.find((e: any) => e.Title.startsWith('China')).Category[0] === 'CH' && usA('CHN')?.words === 'Level 2: Exercise Increased Caution' && !usA('CHE'), 'China (code CH) is China, not Switzerland: the ISO3 code is read from the advisory’s address', [...us.advice.keys()]);
ok(usA('AUT')?.tier === 1 && usA('AUS')?.tier === 1 && usA('DEU') && usA('BHR')?.tier === 3 && usA('GBR') && usA('DNK') && !usA('ASM') && !usA('GMB') && !usA('BIH'), 'AU is Austria, AS Australia, GM Germany, BA Bahrain, UK the United Kingdom, DA Denmark');
ok(usA('UNK')?.words === 'Level 2: Exercise Increased Caution' && usA('UNK')?.url.endsWith('destination.xks.html'), 'Kosovo’s own code (xks) is the terminal’s Kosovo (UNK)');
const pse = usA('PSE');
ok(pse?.tier === 3 && pse.parts?.tier === 4 && /Gaza: Level 4: Do Not Travel/.test(pse.parts.words) && /\(The West Bank\)/.test(pse.words) && pse.code === 'xgz:4|xwb:3', 'Gaza and the West Bank: one country, the lower level for all of it and the higher one for its part; the code is the advisories’ address codes, so a retitled advisory is not a change', pse);
ok(us.advice.get('TON')?.url.endsWith('destination.ton.html') && usRaw.filter((e: any) => e.Title.startsWith('Tonga')).length === 2, 'an old copy of Tonga’s advisory at another address gives way to the current one');
ok(us.unmatched.includes('French West Indies') && us.unread === 0, 'a group page with no country code (French West Indies) is reported as not matched, not guessed', us.unmatched);
const mli = usA('MLI');
ok(mli?.code === '4' && mli.tier === 4 && mli.words === 'Level 4: Do Not Travel' && mli.sourceId === 'us-travel-advisories', 'level and words from the title', mli);
ok(mli?.reasons === 'Do not travel to Mali for any reason.', 'the reason in the State Department’s words, with tags inside a word joined (“<b>Mal</b>i”)', mli?.reasons);
ok(T.usDate('2026-11-23T19:00:00-05:00') === '2026-11-24' && T.usDate('2026-06-07T20:00:00-04:00') === '2026-06-08' && mli.updated === '2026-06-08', 'the date: a midnight-UTC date written in US Eastern time is read as that UTC day', mli.updated);
const col = usA('COL');
ok(col?.tier === 3 && col.parts?.tier === 4 && /^Do Not Travel to: Arauca, Cauca/.test(col.parts.areas?.[0]?.words || ''), 'a level for some areas (“Do Not Travel to:” and the places on the next line) marks parts of the country', col?.parts);
ok(usA('MEX')?.parts && !usA('MEX').parts.tier && /^Some areas have increased risk\./.test(usA('MEX').parts.words), 'only “Some areas have increased risk.”: parts marked in its words, with no level made up', usA('MEX')?.parts);
ok(usA('THA')?.tier === 1 && usA('THA').parts?.tier === 2 && usA('THA').parts.areas.length === 2, 'Level 1 with increased caution near a border: parts at level 2', usA('THA')?.parts);
ok(/^Some areas have specific risks\./.test(usA('CHN')?.parts?.words || ''), 'China’s variant (“Some areas have specific risks.”) is quoted as written', usA('CHN')?.parts);
ok(usA('UNK')?.parts?.tier === 3 && !usA('DNK')?.parts, 'Kosovo: reconsider travel to the north; Denmark: no parts');
// Kuwait (real text): "Do not travel to areas that are “off the beaten path.”" is a bullet about landmines, with no reason
// and no list of places, and the advisory has no "Some areas" sentence: no level for parts may be made up from it.
ok(usA('KWT')?.tier === 3 && !usA('KWT').parts, 'Kuwait: a landmine bullet (“Do not travel to areas that are off the beaten path”) is not a Level 4 for part of the country', usA('KWT')?.parts);
ok(usA('MRT')?.tier === 3 && usA('MRT').parts?.tier === 4 && /^Do Not Travel to areas marked off-limits by the Mauritanian military\./.test(usA('MRT').parts.areas?.[0]?.words || ''), 'Mauritania: “Do Not Travel to areas marked off-limits … due to security risks” is a Level 4 for parts, in its words', usA('MRT')?.parts);
ok(T.lightUs([{ Title: 'X - Level 1: Exercise Normal Precautions', Link: '', Summary: '<p>Do not travel to:</p><p>The border area.</p><p>Reconsider travel to the capital due to crime.</p><p>Do not travel to places that are remote.</p>' }])[0].areaLines.join(' | ') === 'Do not travel to: The border area. | Reconsider travel to the capital due to crime.', 'an area line counts when it heads a list of places or names its reason; a bare “Do not travel to places that are remote” does not', T.lightUs([{ Title: 'X - Level 1: Exercise Normal Precautions', Link: '', Summary: '<p>Do not travel to:</p><p>The border area.</p><p>Reconsider travel to the capital due to crime.</p><p>Do not travel to places that are remote.</p>' }])[0].areaLines);
const bad = T.parseUs(T.lightUs([...usRaw, null, 'x', { Title: 'Nowhere - no level', Link: '' }, { Title: 'Atlantis - Level 5: Unknown', Link: 'https://x/destination.atl.html' }]));
ok(bad.unread === 2 && bad.advice.size === us.advice.size, 'malformed entries are skipped and counted, not guessed (no level, level 5, not an object)', bad.unread);
ok(throws(() => T.lightUs({ not: 'a list' })) && throws(() => T.lightUs(null)), 'an answer that is not a list fails loudly (the last good copy stays in use)');
{ const odd = T.parseUs(T.lightUs([{ ...usRaw.find((e: any) => e.Title.startsWith('Mali')), Link: 'javascript:alert(1)//destination.mli.html' }])).advice.get('MLI');
  const ukOdd = T.ukAdviceOf({ ...T.lightUkDoc(FX('uk-docs/mali.json')), webUrl: 'http://example.com/mali' });
  ok(odd?.url === T.GOVS.US.home && ukOdd.url === 'https://www.gov.uk/foreign-travel-advice/mali' && usA('MLI')?.url.startsWith('https://travel.state.gov/') && ukA0('mali').startsWith('https://www.gov.uk/'), 'a link that does not point at the government’s own site (https) is replaced by its travel advice page', { us: odd?.url, uk: ukOdd.url }); }
ok(T.firstSentence('Exercise increased caution in the U.S. Virgin Islands due to crime. Read more.') === 'Exercise increased caution in the U.S. Virgin Islands due to crime.', 'a first sentence is not cut inside “U.S.”');

function ukA0(slug: string) { return T.ukAdviceOf(T.lightUkDoc(FX(`uk-docs/${slug}.json`))).url as string; }
console.log('Canada: risk levels, regional advisories, ISO2 codes');
const caRaw = FX('ca-index.json');
const ca = T.parseCa(T.lightCa(caRaw));
const caA = (iso: string) => ca.advice.get(iso);
ok(caA('MLI')?.words === 'Avoid all travel' && caA('MLI').tier === 4 && caA('MLI').code === '3' && caA('MLI').url === 'https://travel.gc.ca/destinations/mali', 'advisory state 3 is “Avoid all travel”, linked to its page', caA('MLI'));
ok(caA('MLI')?.updated === new Date('2026-10-09T10:15:05.2440000-04:00').toISOString() || caA('MLI')?.updated === T.isoUtc(caRaw.data.ML['date-published'].asp), 'the date published, with its time zone', caA('MLI')?.updated);
ok(caA('COL')?.code === '1+regional' && /with regional advisories/.test(caA('COL').words) && /parts of the country/.test(caA('COL').parts?.words || '') && !caA('COL').parts.tier, 'the regional flag marks “parts of the country”, without a level the feed does not give', caA('COL'));
ok(T.iso3OfIso2('XK') === 'UNK' && caA('UNK') && caA('GBR') && caA('USA') && T.iso3OfIso2('ZZ') === undefined, 'ISO2 to ISO3: XK is Kosovo (UNK), GB the United Kingdom, US the United States; an unknown code is nothing');
ok(caA('ISR') && caA('PSE')?.words.startsWith('Avoid non-essential travel') && /given for Israel and Palestine/.test(caA('PSE').words), 'Canada’s “Israel and Palestine” covers both, and says so for Palestine', caA('PSE')?.words);
ok(caA('PRT')?.code === '0' && caA('ESP') && !ca.unmatched.length && ![...ca.advice.values()].some((a: any) => /Azores|Canary/.test(a.words)), 'the Azores (PT-20) and the Canary Islands (IC) are regions of Portugal and Spain, not countries');
ok(ca.unread === 1, 'a record with an advisory state outside 0–3 is skipped and counted', ca.unread);
ok(throws(() => T.lightCa({ metadata: {} })), 'an answer without its data object fails loudly');
ok(T.lightCa(caRaw).generated === '2026-11-27T21:00:18.000Z' && T.lightCa({ data: {} }).generated === undefined, 'when Canada generated its file: read from its timestamp (its date text has no time zone)', T.lightCa(caRaw).generated);

console.log('United Kingdom: alert statuses, the index and its diff');
const ukIdx = T.lightUkIndex(FX('uk-index.json'));
const docs = Object.fromEntries(ukIdx.map((c: any) => [c.slug, { ...T.lightUkDoc(FX(`uk-docs/${c.slug}.json`)), name: c.name, indexAt: c.updatedAt, fetchedAt: new Date().toISOString() }]));
const uk = T.parseUk(ukIdx, docs);
const ukA = (iso: string) => uk.advice.get(iso);
ok(ukIdx.length === 10 && ukIdx.every((c: any) => /^\d{4}-\d\d-\d\dT.*Z$/.test(c.updatedAt)), 'the index lists each country with its update time (in UTC)');
ok(ukA('MLI')?.code === 'avoid_all_travel_to_whole_country' && ukA('MLI').words === 'Advises against all travel to the whole country' && ukA('MLI').tier === 4, 'against all travel to the whole country', ukA('MLI'));
ok(ukA('COL')?.tier === 1 && ukA('COL').parts?.tier === 3 && ukA('COL').words === 'No whole-country status' && ukA('COL').parts.words === 'Advises against all but essential travel to parts of the country', 'against all but essential travel to parts only, with its text not read: what the status says (no whole-country status), never “no advice against travel to the whole country”', ukA('COL'));
// The FCDO's own words decide the whole country when its status is for parts only (live documents of 30 Nov 2026, trimmed).
const sdn = T.lightUkDoc(FX('uk-docs/sudan.json')); const sdnA = T.ukAdviceOf(sdn);
ok(sdn.textRead && sdn.wholeTier === 4 && sdnA.tier === 4 && sdnA.words === 'Advises against all travel to the whole country, except areas its advice names' && !sdnA.parts && /^FCDO advises against all travel to Sudan because of the ongoing military conflict/.test(sdnA.reasons || '') && sdnA.code === 'avoid_all_travel_to_parts', 'Sudan (status “all travel to parts”): the FCDO advises against all travel to Sudan except the Hala’ib Triangle and Bir Tawil, so all travel to the whole country, in its words', sdnA);
const tha = T.ukAdviceOf(T.lightUkDoc(FX('uk-docs/thailand.json')));
ok(tha.tier === 1 && tha.words === 'No advice against travel to the rest of the country' && tha.parts?.tier === 3, 'Thailand (parts of the south only, text read): no advice against travel to the rest of the country', tha);
const dji = T.ukAdviceOf(T.lightUkDoc(FX('uk-docs/djibouti.json')));
ok(dji.tier === 1 && dji.parts?.tier === 4 && !T.lightUkDoc(FX('uk-docs/djibouti.json')).wholeTier, '“all travel to the Djibouti-Eritrea border” is a part, not the whole of Djibouti', dji);
ok(T.wholeCountryAdvice('FCDO advises against all but essential travel to the rest of Eritrea.', 'Eritrea')?.tier === 3 && T.wholeCountryAdvice('FCDO advises against all travel to all other regions of Ukraine (with the exception of some Western regions).', 'Ukraine')?.tier === 4
  && T.wholeCountryAdvice('FCDO advises against all travel to the whole of the Central African Republic, except to the capital, Bangui.', 'Central African Republic')?.tier === 4
  && !T.wholeCountryAdvice('FCDO advises against all travel to within 25km of Eritrea’s land borders.', 'Eritrea') && !T.wholeCountryAdvice('FCDO advises against all but essential travel to parts of Tanzania.', 'Tanzania')
  && !T.wholeCountryAdvice('FCDO also advises against all but essential travel to the remainder of Mindanao.', 'Philippines'), 'the whole-country reading: “the rest of”, “all other regions of”, “the whole of”; never “within 25km of”, “parts of” or another place’s remainder');
ok(ukA('UKR')?.parts?.tier === 4 && /against all travel to parts of the country, and against all but essential travel to other parts/.test(ukA('UKR').parts.words), 'both statuses for parts, in one sentence', ukA('UKR')?.parts);
ok(ukA('FRA')?.code === 'none' && ukA('FRA').words === 'No advice against travel' && ukA('FRA').tier === 1 && !ukA('FRA').parts, 'no alert status: no advice against travel');
ok(ukA('MAF') && ukA('BLM') && ukA('MAF').url === ukA('BLM').url && ukA('MMR') && ukA('USA') && ukA('PSE') && ukA('UNK') && !uk.unmatched.length, 'a page for two places (St Martin and St Barthélemy) gives both; Myanmar (Burma), USA, Palestine and Kosovo are found', uk.unmatched);
const oddDoc = { ...T.lightUkDoc(FX('uk-docs/france.json')), statuses: ['something_new'] };
const oddUk = T.parseUk(ukIdx.filter((c: any) => c.slug === 'france'), { france: { ...oddDoc, name: 'France', indexAt: ukIdx.find((c: any) => c.slug === 'france').updatedAt, fetchedAt: new Date().toISOString() } });
ok(T.ukUnknown(oddDoc).join() === 'something_new' && !oddUk.advice.get('FRA') && oddUk.notRead?.[0]?.iso3 === 'FRA' && oddUk.notRead[0].why === 'not read: unknown status something_new' && oddUk.unread === 1, 'an alert status the terminal does not know: “not read: unknown status …”, shown as missing (no step), never as “no advice”', oddUk.notRead);
// While it cannot be read, the last advice read is kept for comparison, and the status is said once as a "data" change.
{ const before = { FRA: { code: 'none', words: 'No advice against travel', tier: 1, parts: false, url: 'https://www.gov.uk/foreign-travel-advice/france' } };
  const kept = T.nextSnaps(before, oddUk); const said = T.notReadChanges('UK', oddUk.notRead);
  ok(kept.FRA?.code === 'none' && said.length === 1 && said[0].kind === 'data' && said[0].key === 'data:travel:UK:not-read:FRA:unknown-status-something_new' && said[0].entityIds.join() === 'country:FRA' && said[0].importance === 5 && /could not be read \(unknown status something_new\)/.test(said[0].title) && /^https:\/\/www\.gov\.uk\//.test(said[0].url), 'a status the reader does not know: the last advice read is kept to compare with, and one “data” change says so for that country', { kept: kept.FRA, said: said.map((c: any) => [c.key, c.title]) });
  const known = T.parseUk(ukIdx.filter((c: any) => c.slug === 'france'), { france: { ...oddDoc, statuses: ['avoid_all_travel_to_whole_country'], name: 'France', indexAt: '2026-12-02T09:00:00Z', fetchedAt: new Date().toISOString() } });
  const d = T.diffGov('UK', kept, known.advice);
  ok(d.changes.length === 1 && /United Kingdom raised its travel advice for France: now “Advises against all travel to the whole country” \(was “No advice against travel”\)/.test(d.changes[0].title), 'when the advice can be read again, it is compared with the last advice read: a raise is recorded, not taken as a first listing', d.changes.map((c: any) => c.title)); }
ok(throws(() => T.lightUkDoc({ details: { country: { slug: 'x' } } })) && T.lightUkIndex({ links: { children: [{ details: { country: { slug: 'Bad Slug!' } } }] } }).length === 0, 'a document without an alert status fails; an index entry with a malformed address is dropped');
ok(T.ukToRead(ukIdx, {}).length === 10 && T.ukToRead(ukIdx, docs).length === 0, 'nothing stored: every country is read; all stored and unchanged: none');
{ const raw = FX('uk-index.json'); raw.links.children[0] = { ...raw.links.children[0], withdrawn: true };
  ok(T.lightUkIndex(raw).length === 9 && !T.lightUkIndex(raw).some((c: any) => c.slug === raw.links.children[0].details.country.slug), 'a page GOV.UK marks withdrawn is left out of the index'); }
const ukIdx2 = T.lightUkIndex(FX('uk-index-run2.json'));
ok(JSON.stringify(T.ukToRead(ukIdx2, docs)) === '["colombia"]', 'the next index: only the country whose update time changed is read again', T.ukToRead(ukIdx2, docs));

console.log('Germany: flags, verbatim, with a gloss');
const de = T.parseDe(T.lightDe(FX('de-travelwarning.json')));
const deA = (iso: string) => de.advice.get(iso);
ok(/^Reisewarnung \(travel warning/.test(deA('MLI')?.words || '') && deA('MLI').tier === 4 && deA('MLI').url === 'https://www.auswaertiges-amt.de/de/-/900001' && deA('MLI').title === 'Mali: Reise- und Sicherheitshinweise', 'Reisewarnung shown in German with an English gloss, the page title verbatim', deA('MLI'));
ok(deA('COL')?.tier === 1 && /^Teilreisewarnung \(partial travel warning/.test(deA('COL').parts?.words || '') && deA('COL').parts.tier === 4, 'Teilreisewarnung marks parts of the country', deA('COL'));
ok(deA('UNK') && deA('FRA')?.words === 'No travel warning (no warning flag set)' && de.unmatched.length === 1, 'Kosovo (XKX) is found through its ISO2 code; no flags: no travel warning; a record without a country is reported', de.unmatched);
ok(deA('MLI')?.updated === new Date(1795000000 * 1000).toISOString(), 'times in seconds are read as such');
ok(throws(() => T.lightDe({})), 'an answer without its response object fails loudly');

// ───────────────────────── Before the first run ─────────────────────────
console.log('Before the first run');
const express = (await import('express')).default;
const api = express.Router(); T.travelRoutes(api);
const call = async (url: string) => {
  const layer = api.stack.find((l: any) => l.route && l.match(url));
  const req: any = { method: 'GET', url, path: url, params: {}, query: {} };
  layer.match(url); req.params = layer.params;
  let out: any = { status: 200 };
  const res: any = { status(c: number) { out.status = c; return res; }, json(b: any) { out.body = b; return res; }, setHeader() {} };
  await layer.route.stack[0].handle(req, res, () => {});
  return out;
};
const early = await call('/travel');
ok(early.status === 503 && /still loading/.test(early.body.error) && Array.isArray(early.body.governments), 'the list answers 503 with a plain sentence until the first run', early.status);
ok(await R.registeredLayer('travel', {}).then(() => false, (e: any) => /still loading/.test(e.message)), 'the map layer says it is still loading');

// ───────────────────────── Run 1: the baseline ─────────────────────────
console.log('Run 1: the first look is a baseline');
const recent = () => Ch.recentChanges({ kinds: ['travel'], limit: 100 });
const minuteAgo = new Date(Date.now() - 60_000).toISOString();
seed(T.CACHE_KEYS.US, T.lightUs(usRaw), minuteAgo);
seed(T.CACHE_KEYS.CA, T.lightCa(caRaw), minuteAgo);
seed(T.CACHE_KEYS.UK, ukIdx, minuteAgo);
seed(T.CACHE_KEYS.DE, T.lightDe(FX('de-travelwarning.json')), minuteAgo);
for (const c of ukIdx) served.set(T.ukDocUrl(c.slug), FX(`uk-docs/${c.slug}.json`));
calls.length = 0;
const run1 = T.refreshTravelAdvice();
const during = T.govStatus();
await run1;
ok(during.every((g: any) => g.loading === true && !g.ok) && T.govStatus().every((g: any) => !g.loading), 'during the first run, governments not read yet are “loading”, not failed; after it, none is', during.map((g: any) => [g.id, g.loading]));
const docCalls = (list: string[]) => list.filter((u) => u.startsWith(`${T.UK_INDEX_URL}/`));
ok(T.travelReady() && docCalls(calls).length === 10 && calls.length === 10, 'lists from the cache; the UK documents are read once each (10 of 10)', calls.length);
const st1 = Object.fromEntries(T.govStatus().map((g: any) => [g.id, g]));
ok(st1.US.ok && st1.US.count === us.advice.size && st1.CA.ok && st1.UK.ok && st1.UK.read === 10 && st1.DE.ok && st1.DE.enabled && !st1.US.stale, 'every government loaded, with counts and retrieval times', { US: st1.US.count, UK: st1.UK.read });
ok(st1.US.fetchedAt === minuteAgo && st1.UK.fetchedAt === minuteAgo, 'retrieval times are the cache’s, not the time of the run');
ok(recent().length === 0, 'no change is recorded on the first run (a baseline)', recent().length);
const vMli = T.viewOf('MLI');
ok(vMli?.highest?.key === 'all' && vMli.highest.label === 'Against all travel' && vMli.highest.govs.join() === 'US,CA,UK,DE', 'Mali: against all travel, from all four governments', vMli?.highest);
const vCol = T.viewOf('COL');
ok(vCol?.highest?.tier === 3 && vCol.highest.govs.join() === 'US' && vCol.highestAny?.tier === 4 && vCol.partsBy.join() === 'US,CA,UK,DE', 'Colombia: highest for the whole country is the US’s Level 3; for parts of it, against all travel', { h: vCol?.highest, any: vCol?.highestAny, parts: vCol?.partsBy });
const vUsa = T.viewOf('USA');
ok(vUsa && !vUsa.advice.US && vUsa.advice.CA && vUsa.advice.UK && !vUsa.advice.DE, 'a country one government lists and another does not: the US does not advise on itself', vUsa && Object.keys(vUsa.advice));
ok(T.viewOf('PSE')?.highest?.govs.join() === 'DE' && T.viewOf('PSE')?.highest?.tier === 4, 'Palestine: Germany’s travel warning is the highest step', T.viewOf('PSE')?.highest);

console.log('The map layer: highest of the governments’ advice');
const lay = await R.registeredLayer('travel', {});
ok(lay.kind === 'ordinal' && /highest of the governments’ advice/.test(lay.label) && lay.categories.map((c: any) => c.key).join() === 'all,essential,caution,normal', 'ordinal, labelled “highest of the governments’ advice”, strongest step first', lay.label);
ok(lay.values.MLI === 'all' && lay.values.COL === 'essential' && lay.values.FRA === 'normal' && lay.values.THA === 'caution' && !('ATL' in lay.values), 'values by ISO3: the strongest step any government gives', lay.values);
ok(/US: Level 3: Reconsider Travel \(some areas: Level 4\)/.test(lay.detail.COL) && /Canada: Exercise a high degree of caution \(with regional advisories\)/.test(lay.detail.COL) && /UK: No whole-country status; against all but essential travel to parts/.test(lay.detail.COL) && /Germany: Teilreisewarnung \(partial travel warning\)/.test(lay.detail.COL), 'the detail line gives each government’s own words', lay.detail.COL);
ok(/not comparable across governments/.test(lay.note) && /terminal’s own/.test(lay.note) && /not an objective measure of risk/.test(lay.note), 'the note says the grouping is the terminal’s and the levels are not comparable');
const stamp = (iso: string) => `${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${iso.slice(11, 16)} UTC`;
const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
ok(lay.note.includes(`Copies read from the governments on ${stamp(minuteAgo)}.`) && T.viewOf('MLI')?.latest === T.viewOf('MLI')?.advice.DE?.updated && lay.detail.MLI.endsWith(` · last updated ${day(T.viewOf('MLI')!.latest)}`) && !/older copy/.test(lay.note), 'provenance on the map: the note gives when the copies were read, each country’s line the date of its latest update', { note: lay.note.slice(-90), mli: lay.detail.MLI.slice(-40) });
ok(lay.sourceIds.join() === 'us-travel-advisories,ca-travel-advice,uk-fcdo-travel-advice,de-aa-travel-warnings' && lay.stale === false && lay.fetchedAt === minuteAgo, 'sources, retrieval time and staleness', lay.sourceIds);
const layParts = await R.registeredLayer('travel:parts', {});
ok(/any part of the country/.test(layParts.label) && layParts.values.COL === 'all' && layParts.values.THA === 'caution' && layParts.values.UKR === 'all', 'travel:parts counts advice for parts of the country', layParts.values.COL);
const layCh = await R.registeredLayer('travel:changes', {});
ok(layCh.kind === 'categorical' && Object.keys(layCh.values).length === T.allViews().length && Object.values(layCh.values).every((v) => v === 'same') && /No change seen/.test(layCh.note) && /^No change seen in the last 30 days\. Now: US: Level 4/.test(layCh.detail.MLI), 'travel:changes: nothing seen yet, and it says so; every listed country is “no change seen”, not “no data”', layCh.note);
{ const lg = L.colorize(layCh, L.palette(false), 'quantile', L.layerDefFor('travel:changes'), 'travel:changes').legend.rows.map((r: any) => r.label);
  ok(lg.join(' | ') === 'No change seen | No data / not listed', 'its legend: “No change seen”, and “No data” only for countries no government lists', lg); }
ok(await R.registeredLayer('travel:bogus', {}).then(() => false, (e: any) => /No travel advice layer/.test(e.message)), 'an unknown variant is refused with a plain sentence');
const def = L.layerDefFor('travel');
ok(def?.group === 'security' && def.label === 'Travel advice' && L.layerDefFor('travel:parts') === def && L.layerDefFor('travel:changes') === def && L.defaultFill(def) === 'travel', 'the client layer is in Conflict & security, with its variants');
ok(def.color.kind === 'categories' && ['all', 'essential', 'caution', 'normal', 'raised', 'lowered', 'changed', 'same'].every((k) => Array.isArray(def.color.colors[k]) && def.color.colors[k][0] !== def.color.colors[k][1]), 'a light and a dark colour for every key the server sends');
const Steps = await imp('src/pages/profile/travelSteps.ts');
ok(JSON.stringify(def.color.colors) === JSON.stringify(Steps.STEP_COLORS), 'the page and profile swatches use exactly the map layer’s colours');
const pal = L.palette(false); const col1 = L.colorize(lay, pal, 'quantile', def, 'travel');
ok(col1.colors.MLI && col1.colors.MLI !== col1.colors.FRA && col1.legend.rows.length === 5 && col1.legend.rows.at(-1).label === 'No data / not listed', 'the legend lists the four steps with their words, then “no data”', col1.legend.rows.map((r: any) => r.label));

console.log('Routes');
const list = await call('/travel');
const lc = list.body.countries.find((c: any) => c.iso3 === 'COL');
ok(list.status === 200 && list.body.countries.length > 20 && lc.advice.US.words === 'Level 3: Reconsider Travel' && lc.advice.US.reasons === undefined && lc.highest.key === 'essential', 'GET /api/travel: every country, lean (no long text)', list.body.countries.length);
ok(list.body.tiers.length === 4 && /not an objective measure of risk/.test(list.body.caveat) && list.body.governments.length === 4 && list.body.firstSeenAt, 'the steps, the caveat, the governments and when the terminal started watching');
const one = await call('/travel/place/country:MLI');
ok(one.status === 200 && one.body.view.advice.US.reasons === 'Do not travel to Mali for any reason.' && one.body.name === 'Mali', 'GET /api/travel/place/country:MLI: one country, in full');
ok((await call('/travel/place/igo:nato')).status === 404 && (await call('/travel/place/country:XYZ')).status === 404, 'not a country: 404 with a plain sentence');

// ───────────────────────── Run 2: changes ─────────────────────────
console.log('Run 2: levels that changed become alerts');
const sevenHoursAgo = new Date(Date.now() - 7 * 3600_000).toISOString();
await settle();
for (const k of Object.values(T.CACHE_KEYS) as string[]) { await Cache._test.forget(k); }
seed(T.CACHE_KEYS.US, T.lightUs(usRaw), sevenHoursAgo); seed(T.CACHE_KEYS.CA, T.lightCa(caRaw), sevenHoursAgo); seed(T.CACHE_KEYS.UK, ukIdx, sevenHoursAgo); seed(T.CACHE_KEYS.DE, T.lightDe(FX('de-travelwarning.json')), sevenHoursAgo);
served.set(T.US_URL, FX('us-advisories-run2.json')); served.set(T.CA_URL, FX('ca-index-run2.json')); served.set(T.UK_INDEX_URL, FX('uk-index-run2.json')); served.set(T.DE_URL, FX('de-travelwarning-run2.json'));
served.set(T.ukDocUrl('colombia'), FX('uk-docs-run2/colombia.json'));
calls.length = 0;
await T.refreshTravelAdvice();
ok(calls.filter((u) => !u.startsWith(`${T.UK_INDEX_URL}/`)).length === 4 && JSON.stringify(docCalls(calls)) === JSON.stringify([T.ukDocUrl('colombia')]), 'expired copies are fetched again; of the UK documents only Colombia’s is read', calls);
const ch = Object.fromEntries(recent().map((c: any) => [c.key, c]));
const keys = Object.keys(ch).sort();
ok(JSON.stringify(keys) === JSON.stringify(['travel:CA:MLI:2:2026-11-28', 'travel:CA:THA:1:2026-11-28', 'travel:DE:COL:none:2026-11-29', 'travel:UK:COL:avoid_all_but_essential_travel_to_parts+avoid_all_travel_to_parts:2026-11-29', 'travel:US:COL:4:2026-11-30', 'travel:US:DNK:1:2026-11-30']), 'one change per government and country whose level changed, keyed by government, country, new level and date', keys);
const usCol = ch['travel:US:COL:4:2026-11-30'];
ok(usCol?.kind === 'travel' && usCol.importance === 8 && JSON.stringify(usCol.entityIds) === '["country:COL"]' && usCol.sourceId === 'us-travel-advisories' && usCol.quality === 'official' && /destination\.col\.html$/.test(usCol.url), 'US raises Colombia to Level 4: importance 8, about the country, from its source', usCol);
ok(/^United States raised its travel advice for Colombia: now “Level 4: Do Not Travel” \(was “Level 3: Reconsider Travel; Some areas: Level 4: Do Not Travel”\)$/.test(usCol?.title || '') && /levels are not comparable across governments/.test(usCol?.detail || ''), 'the title says who, which way, now and before, in the government’s words', usCol?.title);
ok(ch['travel:US:DNK:1:2026-11-30']?.importance === 5 && /lowered/.test(ch['travel:US:DNK:1:2026-11-30'].title), 'US lowers Denmark to Level 1: importance 5, the lowest a travel change gets');
ok(!keys.some((k) => k.includes(':MEX:')), 'Mexico re-dated at the same level: no change');
ok(ch['travel:CA:MLI:2:2026-11-28']?.importance === 7 && /Canada lowered its travel advice for Mali: now “Avoid non-essential travel” \(was “Avoid all travel”\)/.test(ch['travel:CA:MLI:2:2026-11-28'].title), 'Canada lowers Mali to “Avoid non-essential travel”: importance 7', ch['travel:CA:MLI:2:2026-11-28']?.title);
ok(ch['travel:CA:THA:1:2026-11-28']?.importance === 5 && /lowered/.test(ch['travel:CA:THA:1:2026-11-28'].title), 'Canada drops its regional advisories for Thailand: a lowering, importance 5');
ok(ch['travel:UK:COL:avoid_all_but_essential_travel_to_parts+avoid_all_travel_to_parts:2026-11-29']?.importance === 6 && /raised/.test(ch['travel:UK:COL:avoid_all_but_essential_travel_to_parts+avoid_all_travel_to_parts:2026-11-29'].title), 'the UK adds “against all travel to parts”: raised, importance 6');
ok(ch['travel:DE:COL:none:2026-11-29']?.importance === 5 && /Germany lowered/.test(ch['travel:DE:COL:none:2026-11-29'].title), 'Germany lifts its partial travel warning for Colombia: lowered, importance 5');
ok(recent().every((c: any) => c.importance >= 5), 'no travel change is below importance 5', recent().map((c: any) => c.importance));
// An alert rule on Colombia with the default minimum importance (5) hears every raise and every lowering for it, and nothing about Mali.
const rule = { id: 'r-travel', userId: 'u1', name: 'Colombia', enabled: true, createdAt: '', updatedAt: '', config: { entities: ['country:COL'] } };
ok(A.matches(rule, usCol) && A.matches(rule, ch['travel:UK:COL:avoid_all_but_essential_travel_to_parts+avoid_all_travel_to_parts:2026-11-29']) && A.matches(rule, ch['travel:DE:COL:none:2026-11-29']) && !A.matches(rule, ch['travel:CA:MLI:2:2026-11-28']), 'a reader who follows Colombia (default rule, importance 5 and up) is alerted when a government raises or lowers its advice, and not about Mali');
ok(A.matches({ ...rule, id: 'r2', config: { entities: ['country:COL'], kinds: ['travel'], minImportance: 6 } }, ch['travel:UK:COL:avoid_all_but_essential_travel_to_parts+avoid_all_travel_to_parts:2026-11-29']) && !A.matches({ ...rule, id: 'r2', config: { entities: ['country:COL'], kinds: ['travel'], minImportance: 6 } }, ch['travel:DE:COL:none:2026-11-29']) && !A.matches({ ...rule, id: 'r3', config: { entities: ['country:COL'], kinds: ['news'] } }, usCol), 'a stricter rule (6 and up) hears only the stronger advice; a rule for other kinds hears none of it');
const seen = T.observedChanges();
ok(seen.length === 6 && seen.find((c: any) => c.key === 'travel:US:COL:4:2026-11-30')?.dir === 'raised' && seen.find((c: any) => c.gov === 'CA' && c.iso3 === 'MLI')?.dir === 'lowered', 'the history keeps what was seen, with the direction', seen.length);
const layCh2 = await R.registeredLayer('travel:changes', {});
ok(layCh2.values.COL === 'raised' && layCh2.values.MLI === 'lowered' && layCh2.values.DNK === 'lowered' && /▲ raised/.test(layCh2.detail.COL) && /▼ lowered/.test(layCh2.detail.COL) && layCh2.values.FRA === 'same' && /^No change seen/.test(layCh2.detail.FRA), 'travel:changes: raised wins over lowered, with arrows in the detail; the others “no change seen”', layCh2.values);
ok(T.viewOf('COL')?.highest?.tier === 4 && T.viewOf('MLI')?.advice.CA.words === 'Avoid non-essential travel', 'views follow the new advice');
{ // A change of the same strength (the UK adding a second status for parts, say): "changed", neither raised nor lowered.
  const hist = Ch.kvGet('travel:history', []);
  Ch.kvSet('travel:history', [{ key: 'travel:UK:ESP:x:2026-11-29', gov: 'UK', iso3: 'ESP', dir: 'changed', from: 'a', to: 'b', fromTier: 1, toTier: 1, at: '2026-11-29T09:00:00Z', seenAt: new Date().toISOString(), importance: 5 }, ...hist]);
  const l = await R.registeredLayer('travel:changes', {});
  ok(l.values.ESP === 'changed' && /UK changed to “b”/.test(l.detail.ESP) && l.categories.some((c: any) => c.key === 'changed' && /neither raised nor lowered/.test(c.label)), 'a change that neither raises nor lowers is shown as such', l.values.ESP);
  Ch.kvSet('travel:history', hist); }

console.log('Run 3: the same answers again');
calls.length = 0;
await T.refreshTravelAdvice();
ok(recent().length === 6 && calls.length === 0, 'fresh copies are not fetched again, and nothing is recorded twice', { changes: recent().length, calls: calls.length });
ok(Ch.emitNew('travel', [usCol]).recorded === 0, 'the same key is never recorded twice');

console.log('Run 4: a country listed for the first time, and one no longer listed');
// Synthetic edit of run 2's US list in its exact schema: Denmark's advisory gone, one for Greenland added.
await settle();
const usRun4 = FX('us-advisories-run2.json').filter((e: any) => !e.Link.endsWith('destination.dnk.html'));
usRun4.push({ ...FX('us-advisories-run2.json').find((e: any) => e.Link.endsWith('destination.dnk.html')), Title: 'Greenland - Level 2: Exercise Increased Caution', Category: ['GL'],
  Link: 'https://travel.state.gov/content/tsg_aem/us/en/home/international-travel/travel-advisories/destination.grl.html', id: 'https://travel.state.gov/content/tsg_aem/us/en/home/international-travel/travel-advisories/destination.grl.html' });
await Cache._test.forget(T.CACHE_KEYS.US); seed(T.CACHE_KEYS.US, T.lightUs(FX('us-advisories-run2.json')), sevenHoursAgo); served.set(T.US_URL, usRun4);
const before4 = recent().length;
await T.refreshTravelAdvice();
ok(T.viewOf('GRL')?.advice.US?.words === 'Level 2: Exercise Increased Caution' && !T.viewOf('DNK')?.advice.US && T.viewOf('DNK')?.advice.CA && recent().length === before4 && T.observedChanges().length === 6, 'a country listed for the first time is a baseline, not a change; one no longer listed is dropped quietly (the other governments’ advice stays)', { changes: recent().length - before4 });

// ───────────────────────── Staleness ─────────────────────────
console.log('Staleness');
await settle();
await Cache._test.forget(T.CACHE_KEYS.US); seed(T.CACHE_KEYS.US, T.lightUs(FX('us-advisories-run2.json')), sevenHoursAgo); served.delete(T.US_URL);
await T.refreshTravelAdvice();
const st3 = Object.fromEntries(T.govStatus().map((g: any) => [g.id, g]));
ok(st3.US.stale && st3.US.ok && st3.US.fetchedAt === sevenHoursAgo && T.viewOf('COL')?.advice.US.tier === 4 && recent().length === 6, 'the State Department unreachable: its last copy is served, marked stale, and no change is made up', st3.US);
const layStale = await R.registeredLayer('travel', {});
ok(layStale.stale === true && /at least one is an older copy, as its government did not answer/.test(layStale.note) && layStale.note.includes(stamp(sevenHoursAgo)), 'the map layer is marked stale, and its note says which copy is older', layStale.note.slice(-160));
const later = Object.fromEntries(T.govStatus(Date.now() + 14 * 3600_000).map((g: any) => [g.id, g]));
ok(later.CA.stale && later.UK.stale && !st3.CA.stale, 'a copy several hours old (over 5 h) is stale too');
await settle(); await Cache._test.forget(T.CACHE_KEYS.DE); fs.rmSync(cacheFile(T.CACHE_KEYS.DE)); served.delete(T.DE_URL); Cache.retryFailedNow('advice-');
await T.refreshTravelAdvice();
const st4 = Object.fromEntries(T.govStatus().map((g: any) => [g.id, g]));
ok(!st4.DE.ok && st4.DE.stale && /offline check/.test(st4.DE.error || '') && T.viewOf('MLI')?.advice.DE, 'Germany unreachable with no copy: the advice already held stays, with the reason', st4.DE.error);

// ───────────────────────── Germany is opt-in ─────────────────────────
console.log('Germany is opt-in');
process.env.TRAVEL_ADVICE_GERMANY = '';
calls.length = 0;
await T.refreshTravelAdvice();
const stOff = T.govStatus().find((g: any) => g.id === 'DE');
ok(!T.germanyEnabled() && !calls.includes(T.DE_URL) && !stOff.enabled && /TRAVEL_ADVICE_GERMANY=1/.test(stOff.why) && /accept/.test(stOff.why), 'off unless switched on: not fetched, and the page says why and how', stOff.why);
ok(!T.viewOf('MLI')?.advice.DE && !T.observedChanges().some((c: any) => c.gov === 'DE'), 'off: Germany’s advice and changes are not shown');
const layOff = await R.registeredLayer('travel', {});
ok(!layOff.sourceIds.includes('de-aa-travel-warnings') && !/Germany/.test(layOff.note), 'off: the layer neither uses nor names it');
process.env.TRAVEL_ADVICE_GERMANY = '1';
// Switched on again later: its last advice (run 2: Colombia's partial warning lifted) was forgotten while it was off, so the
// first file read now (run 1's: the partial warning in place) is a new baseline, not a "raised" change made while nobody read it.
served.set(T.DE_URL, FX('de-travelwarning.json')); Cache.retryFailedNow('advice-de');
const before = recent().length;
await T.refreshTravelAdvice();
ok(T.govStatus().find((g: any) => g.id === 'DE')?.ok && T.viewOf('COL')?.advice.DE?.parts && recent().length === before && !T.observedChanges().some((c: any) => c.gov === 'DE' && c.iso3 === 'COL' && c.dir === 'raised'), 'switched on again: read afresh as a baseline, with no change reported for the time it was off', recent().length - before);

// ───────────────────────── Governments not read ─────────────────────────
console.log('Governments not read: missing is shown as missing');
// A fresh start where Canada and Germany do not answer and have no copy: the US (fresh copy) and the UK (documents kept) are read.
await settle();
T._test.reset();
for (const g of ['CA', 'DE'] as const) { await Cache._test.forget(T.CACHE_KEYS[g]); fs.rmSync(cacheFile(T.CACHE_KEYS[g]), { force: true }); }
served.delete(T.CA_URL); served.delete(T.DE_URL); Cache.retryFailedNow('advice-');
await Cache._test.forget(T.CACHE_KEYS.US); seed(T.CACHE_KEYS.US, T.lightUs(FX('us-advisories-run2.json')));
await T.refreshTravelAdvice();
const part = await R.registeredLayer('travel', {});
const stP = Object.fromEntries(T.govStatus().map((g: any) => [g.id, g]));
ok(stP.US.ok && stP.UK.ok && !stP.CA.fetchedAt && /offline check/.test(stP.CA.error) && !stP.DE.fetchedAt, 'Canada and Germany unreachable on a fresh start: not read, each with its reason', { CA: stP.CA.error, DE: stP.DE.error });
ok(part.sourceIds.join() === 'us-travel-advisories,uk-fcdo-travel-advice' && /Not read yet, so not counted: the advice of Global Affairs Canada and Germany’s Federal Foreign Office\./.test(part.note) && part.values.MLI === 'all', 'the map counts and cites only the governments read, and names the others', { sources: part.sourceIds, note: part.note });
ok(T.viewOf('MLI') && !T.viewOf('MLI').advice.CA && T.viewOf('MLI').advice.US, 'a country’s view holds only what was read');
T._test.reset(); T._test.markBuilt();
ok(await R.registeredLayer('travel', {}).then(() => false, (e: any) => /^No government’s travel advice has been read yet \(US: no answer; Canada: no answer; UK: no answer; Germany: no answer\)\.$/.test(e.message)), 'nothing read at all: the layer says so in a plain sentence, instead of an empty map');
ok((await call('/travel')).body.countries.length === 0 && (await call('/travel/place/country:MLI')).body.view === null, 'the list is empty and a country has no view: the page and profile say which governments were not read');
// A run is fresh only when every government switched on was read afresh (the scheduler retries the others within minutes).
{ const fine = { enabled: true, ok: true, stale: false, failed: [] as string[] };
  const down = [fine, { ...fine, ok: false }], old = [fine, { ...fine, stale: true }], doc = [fine, { ...fine, failed: ['mali'] }], off = [fine, { ...fine, enabled: false, ok: false }];
  ok(T._test.allFresh([fine, fine]) && !T._test.allFresh(down) && !T._test.allFresh(old) && !T._test.allFresh(doc) && T._test.allFresh(off),
  'a government not answering, served stale or with a UK document unread makes the run not fresh (tried again in 5, 15, 45 minutes); only a switched-off one down does not'); }

// ───────────────────────── Every hour: conditional requests, and Germany's switch ─────────────────────────
console.log('Every hour: Canada and the UK asked with their validators; Germany switched on in the app');
{
const SC = await imp('server/schedule.ts');
const K = await imp('server/keys.ts');
await settle();
T._test.reset();
for (const k of Object.values(T.CACHE_KEYS) as string[]) { await Cache._test.forget(k); fs.rmSync(cacheFile(k), { force: true }); }
Cache.retryFailedNow('advice-');
process.env.TRAVEL_ADVICE_GERMANY = ''; Ch.kvSet('travel:germany', null);
const ukDocs = Object.fromEntries(ukIdx.map((c: any) => [T.ukDocUrl(c.slug), FX(`uk-docs/${c.slug}.json`)]));
const etags: Record<string, string> = { [T.CA_URL]: '"ca-1"', [T.UK_INDEX_URL]: 'W/"uk-1"' };
const bodies: Record<string, unknown> = { [T.CA_URL]: FX('ca-index.json'), [T.UK_INDEX_URL]: FX('uk-index.json'), [T.US_URL]: FX('us-advisories.json'), [T.DE_URL]: FX('de-travelwarning.json'), ...ukDocs };
const asked: { url: string; inm?: string; status: number }[] = [];
globalThis.fetch = (async (u: any, init: any = {}) => {
  const url = String(u); const inm = new Headers(init.headers || {}).get('if-none-match') || undefined;
  if (!(url in bodies)) { asked.push({ url, inm, status: 0 }); throw new Error(`network call in an offline check: ${url}`); }
  if (etags[url] && inm === etags[url]) { asked.push({ url, inm, status: 304 }); return new Response(null, { status: 304, headers: { etag: etags[url] } }); }
  asked.push({ url, inm, status: 200 });
  return new Response(JSON.stringify(bodies[url]), { status: 200, headers: { 'content-type': 'application/json', ...(etags[url] ? { etag: etags[url] } : {}) } });
}) as any;
const job = { maxAgeSec: 0 };
await T.refreshTravelAdvice(job);
ok(T.govStatus().filter((g: any) => g.enabled).every((g: any) => g.ok) && asked.filter((a) => a.url === T.CA_URL || a.url === T.UK_INDEX_URL).every((a) => a.status === 200 && !a.inm), 'the first run reads Canada and the UK index in full (nothing held to compare)');
const before6 = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).length; const caAt = T.govStatus().find((g: any) => g.id === 'CA').fetchedAt;
asked.length = 0; await settle();
await T.refreshTravelAdvice(job);
const caAsk = asked.filter((a) => a.url === T.CA_URL), ukAsk = asked.filter((a) => a.url === T.UK_INDEX_URL);
ok(caAsk.length === 1 && caAsk[0].status === 304 && caAsk[0].inm === '"ca-1"' && ukAsk.length === 1 && ukAsk[0].status === 304 && ukAsk[0].inm === 'W/"uk-1"' && !asked.some((a) => a.url.startsWith(`${T.UK_INDEX_URL}/`)), 'an hour later: one request each to Canada and the UK index, with the ETag held; both answer 304, and no UK page is read', asked.map((a) => `${a.status} ${a.url.slice(8, 50)}`));
ok(Ch.recentChanges({ kinds: ['travel'], limit: 500 }).length === before6 && T.govStatus().find((g: any) => g.id === 'CA').fetchedAt >= caAt && !asked.some((a) => a.url === T.US_URL), 'a 304 changes nothing (no change recorded), moves the retrieval time, and the US list waits for its two hours', asked.map((a) => a.url.slice(8, 40)));
// Germany: off by default; switched on in the app, the next run reads it, with no restart.
const keyRow = () => K.keysStatus().find((k: any) => k.env === 'TRAVEL_ADVICE_GERMANY');
ok(!T.germanyEnabled() && keyRow()?.set === false && !asked.some((a) => a.url === T.DE_URL), 'Germany off: not read, and the keys card says it is not switched on');
{ const de = T.govStatus().find((g: any) => g.id === 'DE');
  ok(de && !de.enabled && de.switchable === true && /^https:\/\/www\.auswaertiges-amt\.de\//.test(de.terms) && de.contact === 'https://www.auswaertiges-amt.de/kontakt' && /write to it/.test(de.why), 'the WARN page’s Germany row links the Office’s terms and the contact page its terms ask users to write to', de && { terms: de.terms, contact: de.contact }); }
const out: any = {}; const resStub = { status(c: number) { out.status = c; return this; }, json(b: any) { out.body = b; return this; } };
const handler = (() => { const routes: any[] = []; T.travelRoutes({ get: () => undefined, post: (p: string, h: any) => routes.push([p, h]) } as any); return routes.find(([p]) => p === '/travel/germany')[1]; })();
handler({ body: { on: true } }, resStub);
ok(out.status === 401 && !T.germanyEnabled(), 'switching it on needs a signed-in user', out);
handler({ body: { on: true }, userId: 'u-check' }, resStub);
ok(T.germanyEnabled() && keyRow()?.set === true && out.body?.on === true, 'a signed-in user switches it on: kept in the terminal’s store, and the keys card shows it on', out.body);
asked.length = 0;
await T.refreshTravelAdvice(job);
ok(asked.some((a) => a.url === T.DE_URL && a.status === 200) && T.govStatus().find((g: any) => g.id === 'DE')?.ok && T.viewOf('MLI')?.advice.DE, 'the next run reads Germany’s warnings: no restart, no environment variable');
handler({ body: { on: false }, userId: 'u-check' }, resStub);
asked.length = 0; await T.refreshTravelAdvice(job);
ok(!T.germanyEnabled() && !asked.some((a) => a.url === T.DE_URL) && !T.viewOf('MLI')?.advice.DE, 'switched off again: not read, and its advice is no longer shown');
// GOV.UK gives France a status the reader does not know: one "data" change, and France's last advice is kept;
// when its status can be read again, the change is measured against that advice (a raise), not taken as new.
{ const idx = JSON.parse(JSON.stringify(bodies[T.UK_INDEX_URL])); const fr = idx.links.children.find((c: any) => c.details?.country?.slug === 'france');
  const doc = JSON.parse(JSON.stringify(bodies[T.ukDocUrl('france')]));
  fr.public_updated_at = '2026-12-02T09:00:00Z'; doc.public_updated_at = '2026-12-02T09:00:00Z'; doc.details.alert_status = ['something_new'];
  bodies[T.UK_INDEX_URL] = idx; bodies[T.ukDocUrl('france')] = doc; etags[T.UK_INDEX_URL] = 'W/"uk-2"';
  await settle(); await T.refreshTravelAdvice(job);
  const said = Ch.getChange('data:travel:UK:not-read:FRA:unknown-status-something_new');
  ok(said && said.kind === 'data' && said.entityIds.join() === 'country:FRA' && Ch.kvGet('travel:last', {}).UK?.FRA?.code === 'none' && T.travelStatus().governments.find((g: any) => g.id === 'UK').notRead?.some((n: any) => n.iso3 === 'FRA'), 'a run that meets a UK status it does not know records one “data” change for that country and keeps its last advice read', said && [said.title, said.detail]);
  await settle(); await T.refreshTravelAdvice(job);
  ok(Ch.recentChanges({ kinds: ['data'], limit: 500 }).filter((c: any) => c.key === 'data:travel:UK:not-read:FRA:unknown-status-something_new').length === 1, 'and only once');
  fr.public_updated_at = '2026-12-02T10:00:00Z'; doc.public_updated_at = '2026-12-02T10:00:00Z'; doc.details.alert_status = ['avoid_all_travel_to_whole_country']; etags[T.UK_INDEX_URL] = 'W/"uk-3"';
  await settle(); await T.refreshTravelAdvice(job);
  const raised = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).find((c: any) => c.key === 'travel:UK:FRA:avoid_all_travel_to_whole_country:2026-12-02');
  ok(raised && /^United Kingdom raised its travel advice for France: now “Advises against all travel to the whole country” \(was “No advice against travel”\)/.test(raised.title), 'readable again: the raise is recorded against the last advice read', raised?.title); }
// After two days off: a change a government made meanwhile is recorded once, marked as found late.
// (A synthetic earlier snapshot: Mexico at a lower level than the fixture's.)
{ const last = Ch.kvGet('travel:last', {}); const fra = last.US?.MEX; const now = T.viewOf('MEX')?.advice.US;
  last.US.MEX = { ...fra, code: 'x-before', words: 'Level 1: Exercise Normal Precautions', tier: 1, parts: false, partsTier: undefined, partsWords: undefined }; Ch.kvSet('travel:last', last);
  const before = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).length;
  await T.refreshTravelAdvice({ maxAgeSec: 0, lastSuccessAt: Date.now() - 2 * 86400_000, gapMs: 2 * 86400_000 - 3600_000 });
  const lateFra = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).find((c: any) => c.key.startsWith(`travel:US:MEX:${now?.code}:`));
  ok(now && now.tier >= 2 && lateFra && /raised its travel advice for Mexico/.test(lateFra.title) && /Found after the terminal was not running/.test(lateFra.detail) && lateFra.importance === Math.max(5, T.importanceOf(now) - 1) && Ch.recentChanges({ kinds: ['travel'], limit: 500 }).length === before + 1, 'after two days off, the change the State Department made meanwhile is recorded once, marked as found late (one point less)', { now: now && [now.code, now.tier], lateFra }); }
// Found late, a lowering to normal precautions keeps importance 5, so an alert rule at the default threshold still hears it.
const calmOnes = T.allViews().filter((v: any) => v.advice.US?.tier === 1 && !v.advice.US.parts);
{ const last = Ch.kvGet('travel:last', {}); const calm = calmOnes.find((v: any) => last.US?.[v.iso3]);
  last.US[calm.iso3] = { ...last.US[calm.iso3], code: 'x-before-3', words: 'Level 3: Reconsider Travel', tier: 3, parts: false, partsTier: undefined, partsWords: undefined }; Ch.kvSet('travel:last', last);
  await T.refreshTravelAdvice({ maxAgeSec: 0, lastSuccessAt: Date.now() - 2 * 86400_000, gapMs: 2 * 86400_000 - 3600_000 });
  const low = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).find((c: any) => c.key.startsWith(`travel:US:${calm.iso3}:`) && /lowered/.test(c.title));
  ok(T.importanceOf(calm.advice.US) === 5 && low && /Found after the terminal was not running/.test(low.detail) && low.importance === 5 && !/Importance lowered/.test(low.detail), 'a lowering to normal precautions found late keeps importance 5 (never below the default alert threshold), and its text does not say it was lowered', { iso3: calm.iso3, low: low && [low.title, low.importance, low.detail] }); }
// Found late, a change at 7 (a raise to “reconsider travel”) is one point less, and its text says so.
{ const last = Ch.kvGet('travel:last', {}); const v = T.allViews().find((x: any) => x.advice.US?.tier === 3 && last.US?.[x.iso3]);
  last.US[v.iso3] = { ...last.US[v.iso3], code: 'x-before-1', words: 'Level 1: Exercise Normal Precautions', tier: 1, parts: false, partsTier: undefined, partsWords: undefined }; Ch.kvSet('travel:last', last);
  await T.refreshTravelAdvice({ maxAgeSec: 0, lastSuccessAt: Date.now() - 2 * 86400_000, gapMs: 2 * 86400_000 - 3600_000 });
  const raised = Ch.recentChanges({ kinds: ['travel'], limit: 500 }).find((c: any) => c.key.startsWith(`travel:US:${v.iso3}:`) && /raised/.test(c.title));
  ok(T.importanceOf(v.advice.US) === 7 && raised?.importance === 6 && /Found after the terminal was not running, since .*\. Importance lowered to 6: found late\.$/.test(raised.detail), 'a change at 7 found late is recorded at 6, and its text ends “Importance lowered to 6: found late.”', { iso3: v?.iso3, raised: raised && [raised.importance, raised.detail] }); }
// The job: hourly, with the newest of each government's own dates; a change it records is "last new information".
{ const last = Ch.kvGet('travel:last', {}); const calm = calmOnes.filter((v: any) => last.US?.[v.iso3])[1];
  last.US[calm.iso3] = { ...last.US[calm.iso3], code: 'x-before-2', words: 'Level 2: Exercise Increased Caution', tier: 2, parts: false, partsTier: undefined, partsWords: undefined }; Ch.kvSet('travel:last', last); }
SC._test.reset(); const T0 = Date.now(); SC._test.pin(T0); SC._test.only(['travel-advice']); T.startTravelAdvice(); SC.startScheduler();
await SC._test.tick(T0 + 5_000); await SC._test.idle();
const js = SC.jobStatus('travel-advice');
ok(js.everyMs === 3600_000 && js.state === 'ok' && js.newest && /latest updates: /.test(js.detail) && js.expectNewestDays === 14, 'the job runs every hour by itself, and its newest date is the oldest of the governments’ own latest updates', { state: js.state, newest: js.newest, detail: js.detail });
ok(js.lastNewAt && /; 1 change recorded/.test(js.detail), 'a run that records a change says so, and the Data page shows it as the last new information', { lastNewAt: js.lastNewAt, detail: js.detail });
SC._test.reset();
process.env.TRAVEL_ADVICE_GERMANY = '1';
}

// ───────────────────────── Registry, sources, function ─────────────────────────
console.log('Function, sources and registry');
const W = F.fnByCode('WARN');
ok(W && W.title === 'Travel advice' && W.group === 'World' && W.page === '/travel' && W.entity?.hash === 'travel' && JSON.stringify(W.on) === '["country"]' && W.need === 'optional', 'WARN: Travel advice, a page and a profile section');
ok(W.examples.join() === 'WARN,MLI WARN' && W.examples.every((ex: string) => F.parseCommand(ex).fn === W) && W.related.every((c: string) => F.fnByCode(c)), 'its examples parse to it; its related codes exist', W.related);
const alone = F.commandUrl(W, []); const onMali = F.commandUrl(W, [{ id: 'country:MLI', type: 'country', name: 'Mali', iso3: 'MLI' }]);
const loc = (u: string) => { const x = new URL(u, 'http://x'); return { pathname: x.pathname, search: x.search, hash: x.hash }; };
ok(alone.url === '/travel' && F.fnAt(loc(alone.url))?.fn === W, 'WARN alone opens the WARN page, and the page reads back as WARN');
ok(onMali.url === '/entity/country%3AMLI#travel' && F.fnAt(loc(onMali.url))?.fn === W && F.fnAt(loc(onMali.url))?.entityId === 'country:MLI', 'MLI WARN opens Mali’s travel advice section, and reads back as WARN on Mali', onMali);
ok('error' in F.commandUrl(W, [{ id: 'company:apple', type: 'company', name: 'Apple' }]), 'WARN on a company says it works on countries');
const src = (id: string) => C.SOURCES.find((s: any) => s.id === id);
ok(src('us-travel-advisories')?.license === 'Public domain (U.S. Government work)' && src('ca-travel-advice')?.license === 'Open Government Licence – Canada' && /Open Government Licence v3\.0/.test(src('uk-fcdo-travel-advice')?.license || '') && /confirms the terms/.test(src('de-aa-travel-warnings')?.license || ''), 'each government’s source is registered with its licence or terms');
ok(Ch.CHANGE_KINDS.travel?.label === 'Travel advice changes' && Cache.providerName('advice-us')?.sourceId === 'us-travel-advisories' && Cache.providerName('advice-uk')?.label && Cache.providerName('advice-de')?.label, 'the change kind and the Data page names are registered');

const ds = fs.readFileSync(path.resolve('DATA_SOURCES.md'), 'utf8');
ok(ds.indexOf('\n## Travel advice\n') > 0 && ds.indexOf('\n## Travel advice\n') < ds.indexOf('\n## How the live updating works\n') && /\n## How the live updating works\n\n```/.test(ds), 'DATA_SOURCES.md: the travel advice section comes before “How the live updating works”, which keeps its diagram');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll travel advice checks passed');
process.exit(failures ? 1 : 0);
