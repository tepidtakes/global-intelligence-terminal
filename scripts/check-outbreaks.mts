// Offline checks for WHO's disease outbreak notices (part of HAZ): the title parser on every notice WHO
// dates since 2020, the terminal's grouping of diseases, the request (titles, dates and links only), the
// 90-day map layer and its colours, the 365-day country list, the emergencies of international concern
// (WHO's statements read for their determination), the change feed (one change per new notice, none on
// a reload, importance 9 when an emergency is in force) and the scheduler's rule: a run with no page
// request records the new notice, a catch-up after days off happens once within its cap and is marked
// late, a failing or short answer keeps the last good copy labelled stale and is retried within 5
// minutes, a frozen source is flagged. Run: npm run check:outbreaks
//
// Fixtures in scripts/fixtures/outbreaks/ are WHO's own answers retrieved on 1 and 2 Dec 2026 (the fields
// the request asks for only: titles, dates, numbers and links): the last-edited check, the list of notices
// dated since 27 Oct 2025, every notice dated since 1 Jan 2020, and WHO's news titles since 9 Nov 2026.
// The three statement pages are synthetic, written in the shape of WHO's (not WHO's text).
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
// A fixed clock, the day after the fixtures' newest date (2 December 2026): the check gives the same answer whatever day it runs (scripts/clock.mts).
(await import(pathToFileURL(path.resolve('scripts/clock.mts')).href)).pinClock('2026-12-03T12:00:00Z');

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-outbreaks-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
const offline = (async (u: any) => { throw new Error(`network call in an offline check: ${u}`); }) as any;
globalThis.fetch = offline;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (f: string) => fs.readFileSync(path.resolve('scripts/fixtures/outbreaks', f), 'utf8');
const fxJson = (f: string) => JSON.parse(fx(f));
let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const P = await imp('server/outbreakParse.ts');
const H = await imp('server/hazards.ts');
const O = await imp('server/outbreaks.ts');
const Ch = await imp('server/changes.ts');
const Cache = await imp('server/cache.ts');
const SC = await imp('server/schedule.ts');
const R = await imp('server/mapRegistry.ts');
const C = await imp('server/data/curated.ts');
const L = await imp('src/map/layers.ts');
const F = await imp('shared/functions.ts');
const A = await imp('server/alerts.ts');
const Net = await imp('server/net.ts');
const G = await imp('server/graph.ts');

const DAY = 86400_000, HOUR = 3600_000;
const NOW = Date.parse('2026-12-01T12:00:00Z');
const resolve = H.resolveCountry;

// ───────────────────────── Titles: the disease and the places named ─────────────────────────
console.log('Titles: the disease and the countries WHO names');
type Case = [title: string, countries: string[], scope: string, disease?: string, unresolved?: string[]];
const CASES: Case[] = [
  // Several countries, joined by commas, "and" or "&"; separators with and without spaces
  ['Ebola disease caused by Bundibugyo virus- Democratic Republic of the Congo, Kenya and Nigeria', ['COD', 'KEN', 'NGA'], 'countries', 'Ebola disease caused by Bundibugyo virus'],
  ['Ebola disease caused by Bundibugyo virus, Democratic Republic of the Congo & Uganda', ['COD', 'UGA'], 'countries', 'Ebola disease caused by Bundibugyo virus'],
  ['Ebola disease caused by Bundibugyo virus – Democratic Republic of the Congo', ['COD'], 'countries', 'Ebola disease caused by Bundibugyo virus'],
  ['Influenza A(H5N1) - United States of America', ['USA'], 'countries', 'Influenza A(H5N1)'],
  ['Circulating vaccine-derived poliovirus type 1 – Syrian Arab Republic', ['SYR'], 'countries', 'Circulating vaccine-derived poliovirus type 1'],
  ['Marburg virus disease - Equatorial Guinea and the United Republic of Tanzania', ['GNQ', 'TZA'], 'countries'],
  ['Rift Valley fever- Mauritania and Senegal', ['MRT', 'SEN'], 'countries', 'Rift Valley fever'],
  ['Outbreak of suspected fungal meningitis associated with surgical procedures performed under spinal anaesthesia – the United States of America and Mexico', ['USA', 'MEX'], 'countries'],
  ['Detection of circulating vaccine derived polio virus 2 (cVDPV2) in environmental samples– the United Kingdom of Great Britain and Northern Ireland and the United States of America', ['GBR', 'USA'], 'countries'],
  ['Monkeypox - United Kingdom of Great Britain and Northern Ireland ex Nigeria', ['GBR', 'NGA'], 'countries', 'Monkeypox'],
  ['Novel Coronavirus – Japan (ex-China)', ['JPN', 'CHN'], 'countries', 'Novel Coronavirus'],
  // WHO's long names, articles and parentheses
  ['Human infection caused by avian Influenza A(H5N2)-Mexico', ['MEX'], 'countries', 'Human infection caused by avian Influenza A(H5N2)'],
  ['Human infection with avian influenza A(H5N1) ｰ India', ['IND'], 'countries', 'Human infection with avian influenza A(H5N1)'],
  ['Middle East respiratory syndrome coronavirus –United Arab Emirates', ['ARE'], 'countries'],
  ['Marburg Virus Disease–United Republic of Tanzania', ['TZA'], 'countries', 'Marburg Virus Disease'],
  ['Marburg virus disease– The Republic of Rwanda', ['RWA'], 'countries'],
  ['Chapare haemorrhagic fever- the Plurinational State of Bolivia', ['BOL'], 'countries'],
  ['Yellow Fever - Venezuela (Bolivarian Republic of)', ['VEN'], 'countries'],
  ['Dengue – Iran (Islamic Republic of)', ['IRN'], 'countries'],
  ['Avian Influenza A(H5N1)- Lao People\'s Democratic Republic', ['LAO'], 'countries'],
  ['Middle East respiratory syndrome coronavirus (MERS-CoV) – The Kingdom of Saudi Arabia', ['SAU'], 'countries', 'Middle East respiratory syndrome coronavirus (MERS-CoV)'],
  ['Hepatitis E Virus – Republic of South Sudan', ['SSD'], 'countries'],
  ['Pneumonia of undetermined etiology - the Russian Federation', ['RUS'], 'countries'],
  ['Influenza A(H1N2) variant virus infection - United Kingdom of Great Britain and Northern Ireland', ['GBR'], 'countries'],
  ['Upsurge of respiratory illnesses among children-Northern China', ['CHN'], 'countries', 'Upsurge of respiratory illnesses among children'],
  ['Suspected triple outbreak of typhoid fever, shigellosis and cholera – Congo', ['COG'], 'countries', 'Suspected triple outbreak of typhoid fever, shigellosis and cholera'],
  ['Cluster of community deaths in Basankusu, Equateur- Democratic Republic of the Congo', ['COD'], 'countries', 'Cluster of community deaths in Basankusu, Equateur'],
  ['Dengue in Rohingya refugee/Forcibly Displaced Myanmar Nationals (FDMN) camps in Cox’s Bazar - Bangladesh', ['BGD'], 'countries'],
  // A dash inside the disease or inside a country never splits it wrongly
  ['Rabies - Timor-Leste', ['TLS'], 'countries', 'Rabies'],
  ['Crimean-Congo Hemorrhagic Fever - Iraq', ['IRQ'], 'countries', 'Crimean-Congo Hemorrhagic Fever'],
  ['Guillain-Barré Syndrome – Peru', ['PER'], 'countries', 'Guillain-Barré Syndrome'],
  ['SARS-CoV-2 mink- associated variant strain – Denmark', ['DNK'], 'countries'],
  ['Dengue - São Tomé and Príncipe', ['STP'], 'countries'],
  ['Diphtheria-Guinea', ['GIN'], 'countries', 'Diphtheria'],
  ['Cholera- Haiti', ['HTI'], 'countries', 'Cholera'],
  // Territories
  ['Chikungunya - La Réunion and Mayotte', ['REU', 'MYT'], 'countries', 'Chikungunya'],
  ['Mayaro virus disease - French Guiana, France', ['GUF', 'FRA'], 'countries'],
  ['Cholera - occupied Palestinian territory, including east Jerusalem', ['PSE'], 'countries'],
  ['Measles - Kosovo (in accordance with UN Security Council resolution 1244 (1999))', ['UNK'], 'countries'],
  // A region, the world, several countries not named: listed under no country
  ['Yellow fever - WHO African Region', [], 'region', 'Yellow fever'],
  ['Diphtheria - African Region (AFRO)', [], 'region'],
  ['Measles – Region of the Americas', [], 'region'],
  ['Dengue fever – French Territories of the Americas', [], 'region'],
  ['Yellow fever- East, West and Central Africa region', [], 'region'],
  ['Yellow fever - East, West, and Central Africa', [], 'region'],
  ['Enterovirus-Echovirus 11 Infection -  the European Region', [], 'region', 'Enterovirus-Echovirus 11 Infection'],
  ['Extensively drug-resistant Shigella sonnei infections - Europe', [], 'region', 'Extensively drug-resistant Shigella sonnei infections'],
  ['Trends of acute respiratory infection, including human metapneumovirus, in the Northern Hemisphere', [], 'region'],
  ['Geographical expansion of cases of dengue and chikungunya beyond the historical areas of transmission in the Region of the Americas', [], 'region'],
  ['Dengue - Global situation', [], 'global', 'Dengue'],
  ['Middle East respiratory syndrome coronavirus - Global update', [], 'global'],
  ['Mpox: recombinant virus with genomic elements of clades Ib and IIb – Global situation', [], 'global', 'Mpox: recombinant virus with genomic elements of clades Ib and IIb'],
  ['Hantavirus outbreak linked to cruise ship travel, Multi-locations', [], 'multi-country', 'Hantavirus outbreak linked to cruise ship travel'],
  ['Cholera – Multi-country with a focus on countries experiencing current surges', [], 'multi-country', 'Cholera'],
  ['Multi-Country – Acute, severe hepatitis of unknown origin in children', [], 'multi-country', 'Acute, severe hepatitis of unknown origin in children'],
  ['Multi-country monkeypox outbreak in non-endemic countries: Update', [], 'multi-country'],
  // A country and a region together
  ['Multi-country outbreak of Salmonella Typhimurium linked to chocolate products – Europe and the United States of America', ['USA'], 'countries', 'Multi-country outbreak of Salmonella Typhimurium linked to chocolate products'],
  // No place at all
  ['Rabies', [], 'none', 'Rabies'],
  ['Avian Influenza A(H9N2)', [], 'none', 'Avian Influenza A(H9N2)'],
  ['SARS-CoV-2 mink-associated variant strain', [], 'none'],
  ['Middle East respiratory syndrome coronavirus (MERS-CoV)', [], 'none'],
  // WHO's style before 2020: a trailing "update" is no place
  ['Poliovirus in Cameroon – update', ['CMR'], 'countries', 'Poliovirus'],
  ['Human infection with avian influenza A(H7N9) virus – China: Update', ['CHN'], 'countries', 'Human infection with avian influenza A(H7N9) virus'],
  ['Cholera in Haiti - update 4', ['HTI'], 'countries', 'Cholera'],
  ['Ebola virus disease, West Africa – update', [], 'region', 'Ebola virus disease'],
  // Malformed: a place nothing matches is kept as written, never guessed
  ['Measles – Atlantis', [], 'none', 'Measles', ['Atlantis']],
  ['Dengue - Atlantis and France', ['FRA'], 'countries', 'Dengue', ['Atlantis']],
  ['Cholera -', [], 'none', 'Cholera'],
];
let bad = 0;
for (const [title, countries, scope, disease, unresolved] of CASES) {
  const p = P.parseTitle(title, resolve);
  const good = p.countries.join() === countries.join() && p.scope === scope && (disease === undefined || p.disease === disease) && p.unresolved.join() === (unresolved || []).join();
  if (!good) { bad++; ok(false, `“${title}”`, { countries: p.countries, scope: p.scope, disease: p.disease, unresolved: p.unresolved }); }
}
ok(bad === 0, `${CASES.length} real and malformed titles: the countries, the scope (countries, region, global, multi-country, none) and the disease are read as WHO wrote them`);
ok(!P.parseTitle('Diphtheria - Northern Ireland', resolve).countries.includes('IRL') && P.parseTitle('Diphtheria - Northern Ireland', resolve).countries.join() === 'GBR', '“Northern Ireland” is the United Kingdom, never Ireland with “Northern” dropped');
ok(P.parseTitle('Ebola disease caused by Bundibugyo virus, Democratic Republic of the Congo, Kenya and Nigeria', resolve).places.join('|') === 'Democratic Republic of the Congo|Kenya|Nigeria', 'the places as WHO wrote them, in its order');

// Every notice WHO dates since 2020
const since2020 = fxJson('don-titles-2020.json').value;
const all2020 = P.parseRows(since2020, resolve).notices;
const byScope: Record<string, number> = {};
for (const n of all2020) byScope[n.scope] = (byScope[n.scope] || 0) + 1;
const unres = all2020.filter((n: any) => n.unresolved.length);
ok(all2020.length === 380 && unres.length === 0, `all ${all2020.length} notices WHO dates since 2020 parse with no place left unmatched`, unres.map((n: any) => n.title));
ok(byScope.countries === 319 && byScope.region === 19 && byScope.global === 13 && byScope['multi-country'] === 18 && byScope.none === 11, 'since 2020: 319 notices name countries, 19 a region, 13 the global situation, 18 several countries unnamed, 11 no place (read from the title WHO’s page shows)', byScope);
{ // WHO's page shows OverrideTitle when UseOverrideTitle is set; for some notices only that title names the place.
  const shown = (id: string) => all2020.find((n: any) => n.donId === id);
  const d506 = shown('2024-DON506'); const brazil = all2020.find((n: any) => n.date.startsWith('2020-07-09'));
  ok(d506?.title === 'Middle East Respiratory Syndrome Coronavirus - Kingdom of Saudi Arabia' && d506.countries.join() === 'SAU' && brazil?.countries.join() === 'BRA' && all2020.find((n: any) => n.date.startsWith('2021-04-14'))?.countries.join() === 'SAU', 'the title WHO’s page shows is read: 2024-DON506 (“… - Kingdom of Saudi Arabia”, while its Title field names no place) is listed under Saudi Arabia; the 2020 H1N2 notice under Brazil', { d506: d506 && [d506.title, d506.countries], brazil: brazil?.countries });
  const row = { Id: 'eeee', DonId: '2026-DON900', UrlName: '2026-DON900', PublicationDateAndTime: '2026-11-30T19:00:00Z' };
  const r = P.parseRows([{ ...row, Title: 'Measles', OverrideTitle: 'Measles - Mongolia', UseOverrideTitle: true }, { ...row, Id: 'ffff', DonId: '2026-DON901', Title: 'Cholera - Chad', OverrideTitle: '', UseOverrideTitle: true }, { ...row, Id: 'gggg', DonId: '2026-DON902', Title: 'Dengue - Peru', OverrideTitle: 'Dengue - Chile', UseOverrideTitle: false }], resolve).notices;
  ok(r.map((n: any) => `${n.title}:${n.countries}`).join('|') === 'Measles - Mongolia:MNG|Cholera - Chad:TCD|Dengue - Peru:PER', 'the override title when WHO uses it; else (no override, or not used) the title', r.map((n: any) => `${n.title}:${n.countries}`));
}
ok(all2020.find((n: any) => /Northern Hemisphere/.test(n.title)).regions.join() === 'the Northern Hemisphere', 'a region after “in” is named without it');
ok(all2020.every((n: any) => n.disease && n.disease.length >= 3 && !/[-–,]\s*$/.test(n.disease)), 'every notice has a disease, with no separator left at its end');
ok(!all2020.some((n: any) => n.countries.includes('MMR')) && !all2020.some((n: any) => n.countries.includes('IRL')), 'a country named inside the disease (“Myanmar Nationals”) or Northern Ireland never becomes a place');

// ───────────────────────── The terminal's grouping of diseases ─────────────────────────
console.log('The terminal’s grouping of diseases');
const fam = (d: string) => P.familyOf(d);
ok(fam('Ebola disease caused by Bundibugyo virus') === 'vhf' && fam('Marburg virus disease') === 'vhf' && fam('Lassa Fever') === 'vhf' && fam('Crimean-Congo Hemorrhagic Fever') === 'vhf' && fam('Sudan virus disease') === 'vhf', 'Ebola, Marburg, Lassa, Crimean-Congo, Sudan virus: haemorrhagic fevers');
ok(fam('Circulating vaccine-derived poliovirus type 2 (cVDPV2)') === 'polio' && fam('Wild poliovirus type 1 (WPV1)') === 'polio' && fam('Detection of circulating vaccine derived polio virus 2 (cVDPV2) in environmental samples') === 'polio', 'wild and vaccine-derived poliovirus: polio');
ok(fam('Mpox') === 'mpox' && fam('Monkeypox') === 'mpox' && fam('Cholera') === 'cholera' && fam('Suspected triple outbreak of typhoid fever, shigellosis and cholera') === 'cholera', 'mpox (and monkeypox), cholera');
ok(fam('Middle East respiratory syndrome coronavirus (MERS-CoV)') === 'corona' && fam('COVID-19') === 'corona' && fam('SARS-CoV-2 Variants') === 'corona' && fam('Novel Coronavirus') === 'corona', 'MERS, COVID-19 and SARS-CoV-2: coronaviruses');
ok(fam('Influenza A(H5N1)') === 'influenza' && fam('Avian Influenza A (H9N2)') === 'influenza' && fam('Seasonal influenza') === 'influenza' && fam('Influenza A(H5N1) in cats') === 'influenza', 'avian, variant and seasonal influenza');
ok(fam('Dengue') === 'insect' && fam('Yellow fever') === 'insect' && fam('Chikungunya virus disease') === 'insect' && fam('Oropouche virus disease') === 'insect' && fam('Rift Valley fever') === 'insect' && fam('Malaria') === 'insect', 'dengue, yellow fever, chikungunya, Oropouche, Rift Valley fever, malaria: insect-borne');
ok(fam('Measles') === 'other' && fam('Nipah virus infection') === 'other' && fam('Hantavirus outbreak linked to cruise ship travel') === 'other' && fam('Anthrax') === 'other', 'measles, Nipah, hantavirus, anthrax: other');
ok(P.FAMILIES.length === 8 && P.FAMILIES.every((f: any) => f.label && f.hint) && P.familyLabel('vhf') === 'Ebola and other haemorrhagic fevers', 'eight groups, each with a label and what it holds');

// ───────────────────────── Rows, keys and links ─────────────────────────
console.log('WHO’s rows: keys, links, dates');
const listRaw = fxJson('don-list.json');
const parsed = P.parseRows(listRaw.value, resolve);
const notices = parsed.notices;
const byKey = (k: string) => notices.find((n: any) => n.key === k);
ok(notices.length === 47 && parsed.skipped === 0 && listRaw['@odata.count'] === 47, 'the list of notices dated since 27 Oct 2025: 47, as WHO counted', notices.length);
ok(notices[0].key === 'who-don:2026-DON629' && notices[0].date === '2026-11-24T19:00:00.000Z' && notices.every((n: any, i: number) => i === 0 || notices[i - 1].date >= n.date), 'newest first by the date WHO shows (notice numbers are not in date order: DON630 is dated before DON629)', notices.slice(0, 3).map((n: any) => n.key));
const d630 = byKey('who-don:2026-DON630');
ok(d630 && d630.countries.join() === 'COD,KEN,NGA' && d630.url === 'https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON630' && d630.published === '2026-11-20T22:38:46.000Z' && d630.family === 'vhf', 'DON630: three countries, the link by its URL name, WHO’s date and its publication time kept apart', d630);
const d618 = byKey('who-don:2026-DON618');
ok(d618 && d618.url.endsWith('/item/middle-east-respiratory-syndrome-coronavirus---kingdom-of-saudi-arabia'), 'a notice whose URL name is a slug links by the slug, not by its number', d618?.url);
const d588 = notices.find((n: any) => n.donId === 'DON588');
ok(d588 && d588.key === `who-don:${d588.id}` && d588.scope === 'region', 'a number without its year (DON588) is no key: its WHO id is', d588?.key);
{ // Two notices WHO gave one number (as it did 2022-DON398): the later gets a key of its own.
  const rows = [
    { Id: 'aaaaaaaa-1111', DonId: '2022-DON398', UrlName: '2022-DON398', Title: 'Ebola virus disease – Democratic Republic of the Congo', PublicationDate: '2022-07-04T10:00:00Z', PublicationDateAndTime: '2022-07-04T10:00:00Z' },
    { Id: 'bbbbbbbb-2222', DonId: '2022-DON398', UrlName: '2022-DON398_1', Title: 'Cholera – Somalia', PublicationDate: '2022-07-20T10:00:00Z', PublicationDateAndTime: '2022-07-20T10:00:00Z' },
    { Id: '', DonId: '2022-DON999', Title: 'No id' }, { Id: 'cccc', Title: '  ', PublicationDateAndTime: '2022-07-21T10:00:00Z' }, { Id: 'dddd', Title: 'No date' }, null,
  ];
  const r = P.parseRows(rows, resolve);
  ok(r.notices.length === 2 && r.skipped === 4 && r.notices.find((n: any) => n.id === 'aaaaaaaa-1111').key === 'who-don:2022-DON398' && r.notices.find((n: any) => n.id === 'bbbbbbbb-2222').key === 'who-don:2022-DON398:bbbbbbbb', 'one number given to two notices: the earlier keeps it, the later gets its own key; rows without an id, a title or a date are skipped and counted', r.notices.map((n: any) => n.key));
  ok(P.parseRows(null, resolve).notices.length === 0 && P.parseRows({ value: 'x' }, resolve).notices.length === 0, 'a malformed answer gives no notices rather than an error');
}

// ───────────────────────── The request: titles, dates and links only ─────────────────────────
console.log('The request asks for titles, dates and links only');
ok(P.DON_FIELDS === 'Id,DonId,UrlName,Title,OverrideTitle,UseOverrideTitle,PublicationDate,PublicationDateAndTime,LastModified' && !/Summary|Assessment|Advice|Overview|Epidemiology|Response|FurtherInformation/.test(P.listUrl('2025-10-27T00:00:00Z') + P.probeUrl() + P.newsUrl('2026-11-10T00:00:00Z')), 'every request selects only the fields kept: never the summary, assessment or advice');
ok(/\$filter=PublicationDateAndTime%20ge%202025-10-27T00:00:00Z/.test(P.listUrl('2025-10-27T00:00:00Z')) && /\$top=100&\$skip=200&\$count=true/.test(P.listUrl('2025-10-27T00:00:00Z', 200)), 'the list is filtered by the date WHO shows, 100 a page (WHO’s limit), counted');

// A stubbed WHO for the rest: the last-edited check, the list (pages of it) and the news titles.
interface Who { probe: any; list: any[]; count?: number; news: any[]; pages: Record<string, string>; fail?: string | null; extra?: Record<string, unknown>; committees?: string | null; committeesModified?: string; committeesAsked?: (string | undefined)[] }
const who: Who = { probe: fxJson('don-probe.json'), list: listRaw.value, news: fxJson('news-items.json').value, pages: {} };
const asked: string[] = [];
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const whoFetch = (async (u: any, init?: any) => {
  const url = String(u); asked.push(url);
  if (!url.startsWith('https://www.who.int/')) throw new Error(`network call in an offline check: ${url}`);
  if (who.fail === 'refused') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  if (who.fail === '500') return new Response('Internal Server Error', { status: 500 });
  if (who.fail === '403') return new Response('Forbidden', { status: 403 });
  if (url === P.probeUrl()) return json(who.probe);
  if (url.startsWith(`${P.DON_API}?$select=${P.DON_FIELDS}&$filter=`)) {
    const skip = Number(new URL(url).searchParams.get('$skip') || 0);
    if (who.fail === 'empty') return json({ '@odata.count': 0, value: [] });
    const rows = who.list.slice(skip, skip + 100).map((r) => ({ ...r, ...(who.extra || {}) }));
    return json({ '@odata.count': who.count ?? who.list.length, value: rows });
  }
  if (url.startsWith(`${P.NEWS_API}?`)) return json({ value: who.news });
  // WHO's page of IHR Emergency Committees (null: it fails, as a page that does not load).
  // With committeesModified, it sends Last-Modified and answers a matching If-Modified-Since with 304, as WHO does.
  if (url === P.COMMITTEES_PAGE) {
    const since = init?.headers?.['If-Modified-Since'];
    who.committeesAsked?.push(since);
    if (who.committees === null) return new Response('Bad Gateway', { status: 502 });
    const lm = who.committeesModified;
    if (lm && since === lm) return new Response(null, { status: 304, headers: { 'last-modified': lm } });
    return new Response(who.committees ?? fx('ihr-committees.html'), { status: 200, headers: { 'content-type': 'text/html', ...(lm ? { 'last-modified': lm } : {}) } });
  }
  if (who.pages[url]) return new Response(who.pages[url], { status: 200, headers: { 'content-type': 'text/html' } });
  throw new Error(`network call in an offline check: ${url}`);
}) as any;
globalThis.fetch = whoFetch;
O._test.setNow(NOW);
{
  who.extra = { Summary: 'WHO’s text', Assessment: 'WHO’s text', Advice: 'WHO’s text' }; // as if WHO ignored $select
  const got = await O._test.fetchList({});
  who.extra = undefined;
  const keys = new Set(got.rows.flatMap((r: any) => Object.keys(r)));
  ok(got.rows.length === 47 && [...keys].sort().join() === 'DonId,Id,LastModified,OverrideTitle,PublicationDate,PublicationDateAndTime,Title,UrlName,UseOverrideTitle' && !JSON.stringify(got).includes('WHO’s text'), 'even if WHO sent its texts, only the title, dates, number and link are kept', [...keys]);
  ok(got.probe === '3209|2026-11-27T18:47:09Z|a7f77226-d760-4fb3-b32d-45c0bbc72c54' && got.since === '2025-10-27T00:00:00Z' && got.count === 47, 'the copy carries WHO’s last-edited answer and the first day it covers (400 days back)', { probe: got.probe, since: got.since });
  asked.length = 0;
  const v: any = { etag: got.probe };
  const again = await O._test.fetchList(v);
  ok(again === Cache.NOT_MODIFIED && asked.length === 1 && asked[0] === P.probeUrl() && v.next?.etag === got.probe, 'unchanged at WHO (same count and last edit): “not modified” after one request of under 1 KB, the list is not downloaded', asked);
}

// ───────────────────────── Emergencies of international concern ─────────────────────────
console.log('Emergencies of international concern');
ok(O.EMERGENCIES.length === 2 && O.EMERGENCIES.map((e: any) => e.id).join() === 'polio,bvd-2026' && O.EMERGENCIES.every((e: any) => /^https:\/\/www\.who\.int\/news\/item\//.test(e.declared.url) && /^https:\/\/www\.who\.int\/news\/item\//.test(e.confirmed.url) && /^\d{4}-\d{2}-\d{2}$/.test(e.checked) && /^\d{4}-\d{2}-\d{2}$/.test(e.confirmed.date) && (!e.confirmed.meeting || (/^\d{4}-\d{2}-\d{2}$/.test(e.confirmed.meeting) && e.confirmed.meeting <= e.confirmed.date)) && !/\d{4}/.test(e.confirmed.note || '')), 'the hand-kept list (polio; Ebola caused by Bundibugyo virus; not mpox, which WHO ended in 2025): each row with WHO’s statement, its date and the day it was checked');
ok(P.statementVerdict(fx('statement-continues.html')) === 'continues' && P.statementVerdict(fx('statement-ended.html')) === 'ended' && P.statementVerdict(fx('statement-unclear.html')) === 'unclear', 'a statement page’s determination: continues, ended, or neither (scripts, styles and “whether it continues” are not read as one)');
ok(P.statementVerdict('<p>The Committee was asked whether the event continues to constitute a PHEIC.</p><p>The Committee concluded that the upsurge no longer constitutes a public health emergency of international concern.</p>') === 'ended', 'without a determination sentence, the words decide, but not “whether it continues” (the meeting’s question)');
ok(P.statementVerdict('') === 'unclear' && P.statementVerdict('<p>The DG determined that the event continues to constitute a PHEIC. Later he determined that it no longer constitutes a PHEIC.</p>') === 'unclear', 'an empty page, or one that says both, is unclear');
ok(P.DECLARATION_TITLE.test('Epidemic of Ebola Disease caused by Bundibugyo virus in the Democratic Republic of the Congo and Uganda determined a public health emergency of international concern') && P.DECLARATION_TITLE.test('WHO Director-General declares mpox outbreak a public health emergency of international concern') && !P.DECLARATION_TITLE.test('Statement of the Forty-sixth Meeting of the Polio IHR Emergency Committee'), 'a declaration’s title is told from a committee’s regular statement');
ok(P.declarationCountries('Epidemic of Ebola Disease caused by Bundibugyo virus in the Democratic Republic of the Congo and Uganda determined a public health emergency of international concern', resolve).join() === 'COD,UGA' && P.declarationCountries('WHO Director-General declares mpox outbreak a public health emergency of international concern', resolve).length === 0, 'the countries a declaration names, or none');
Ch.kvSet(O._test.keys.statements, null);
{
  const before = O.emergencyStatus(NOW);
  ok(before.every((s: any) => s.state === 'in force' && s.basis.by === 'hand' && !s.current), 'before WHO’s statements are read: in force by the hand-kept row, but not current (no importance 9 yet)', before.map((s: any) => [s.id, s.state, s.current]));
  Ch.kvSet(O._test.keys.tracked, NOW - 2 * HOUR);
  ok(!O.emergencyIssues(NOW).some((i: any) => /not been checked/.test(i.message)), 'a first check that has not succeeded yet is no warning (WHO may answer on the retry)');
  Ch.kvSet(O._test.keys.tracked, NOW - 31 * DAY);
  ok(O.emergencyIssues(NOW).some((i: any) => i.category === 'schedule-ending' && /not been checked against WHO’s statements since the terminal started checking them on 31 Oct 2026/.test(i.message)), 'a month without one: an audit warning says the list has not been checked against WHO’s statements');
  Ch.kvSet(O._test.keys.tracked, null);
}
SC._test.reset(); SC._test.pin(NOW);
const first = await O._test.checkStatements({ now: NOW });
{
  const st = O.emergencyStatus(NOW);
  ok(first.fresh !== false && /Polio: in force \(WHO, 12 Nov 2026\); Ebola \(Bundibugyo virus\): in force \(WHO, 25 Nov 2026\)/.test(first.detail) && /first run: nothing announced/.test(first.detail) && first.recorded === 0 && first.changed === false && first.fetchedAt === new Date(NOW).toISOString(), 'the first check: both in force, as WHO’s statements say; nothing announced and no “new information”; read now', first.detail);
  ok(st.every((s: any) => s.current) && first.newest === '2026-12-01T18:00:00.000Z' && asked.some((u) => u.startsWith(P.NEWS_API) && /ge%202026-11-10T00:00:00Z/.test(u)), 'then current; the newest news item WHO dated is the job’s newest date; the first read starts three days before the oldest hand-checked statement', { newest: first.newest });
  ok(O.emergencyIssues(NOW).filter((i: any) => i.severity === 'warning').length === 0, 'no warning while the list agrees with WHO’s statements');
}

// ───────────────────────── The change feed ─────────────────────────
console.log('The change feed: one change per new notice, none on a reload');
O._test.reset(); await Cache._test.forget(O.LIST_KEY); Cache.retryFailedNow('who-don');
const T0 = NOW;
const ctx0 = { now: T0, maxAgeSec: 0, lastSuccessAt: undefined, gapMs: 0 };
const r1 = await O._test.cycle(ctx0);
const outbreakChanges = () => Ch.recentChanges({ kinds: ['outbreak'], limit: 500 });
ok(r1.recorded === 0 && /first run: what WHO lists is the baseline/.test(r1.detail) && Ch.kvGet(O._test.keys.seen, []).length === 47 && outbreakChanges().length === 0, 'the first run is a silent baseline of the 47 notices held', r1.detail);
ok(r1.fresh === true && r1.newest === '2026-11-24T19:00:00.000Z' && /47 notices dated since 2025-10-27; newest 24 Nov 2026: Influenza A\(H5N1\) — United States of America; 14 in the last 90 days/.test(r1.detail), 'the run says what it holds, its newest notice and how many are in the map’s 90 days', r1.detail);
O._test.reset(); await Cache._test.forget(O.LIST_KEY);
const r2 = await O._test.cycle({ ...ctx0, lastSuccessAt: T0 });
ok(r2.recorded === 0 && r2.changed === false && outbreakChanges().length === 0, 'a reload (restart, same list) records nothing and is not new information', r2);
// A new notice at WHO: the count and the last edit change.
const newRow = (id: string, donId: string, title: string, dateMs: number, publishedMs = dateMs) => ({ Id: `${id}-0000-4000-8000-000000000000`, DonId: donId, UrlName: donId, Title: title, PublicationDate: new Date(publishedMs).toISOString(), PublicationDateAndTime: new Date(dateMs).toISOString(), LastModified: new Date(publishedMs).toISOString() });
const publish = (...rows: any[]) => {
  who.list = [...rows, ...who.list];
  const last = rows.map((r) => r.LastModified).sort().at(-1);
  who.probe = { ...who.probe, '@odata.count': who.probe['@odata.count'] + rows.length, value: [{ Id: rows[0].Id, LastModified: last }] };
};
const T1 = T0 + 3 * HOUR;
publish(newRow('11111111', '2026-DON631', 'Cholera - Sudan', T1 - HOUR));
O._test.setNow(T1);
const r3 = await O._test.cycle({ now: T1, maxAgeSec: 0, lastSuccessAt: T0, gapMs: 0 });
const sudan = Ch.getChange('who-don:2026-DON631');
ok(r3.recorded === 1 && sudan && sudan.kind === 'outbreak' && sudan.entityIds.join() === 'country:SDN' && sudan.importance === 7 && sudan.sourceId === 'who-don' && sudan.quality === 'official' && sudan.at === new Date(T1 - HOUR).toISOString() && sudan.url === 'https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON631', 'a new notice: one change, kind outbreak, its country as entity, importance 7, WHO’s date and link', sudan);
ok(/^WHO outbreak notice: Cholera — Sudan$/.test(sudan.title) && /Cholera in the terminal’s grouping/.test(sudan.detail) && /often days or weeks after the first reports/.test(sudan.detail) && r3.changed === true, 'its title and detail say what, where, the grouping and that WHO verifies first', [sudan.title, sudan.detail]);
const r4 = await O._test.cycle({ now: T1 + 60_000, maxAgeSec: 0, lastSuccessAt: T1, gapMs: 0 });
ok(r4.recorded === 0 && outbreakChanges().filter((c: any) => c.key === 'who-don:2026-DON631').length === 1, 'the next run announces it no more: once', r4);
// WHO edits the notice (a new last-edited time): the list is downloaded again, the change is not repeated.
who.list = who.list.map((r) => (r.DonId === '2026-DON631' ? { ...r, Title: 'Cholera – Sudan', LastModified: new Date(T1 + HOUR).toISOString() } : r));
who.probe = { ...who.probe, value: [{ Id: who.list[0].Id, LastModified: new Date(T1 + HOUR).toISOString() }] };
asked.length = 0;
const r5 = await O._test.cycle({ now: T1 + 2 * HOUR, maxAgeSec: 0, lastSuccessAt: T1, gapMs: 0 });
ok(r5.recorded === 0 && asked.some((u) => u.includes('$filter=PublicationDateAndTime')) && outbreakChanges().filter((c: any) => c.key.startsWith('who-don:2026-DON631')).length === 1, 'an edit at WHO: the list is read again, and the notice is not announced twice', r5);
// Emergencies: a polio notice has importance 9 while its emergency is in force; a regional notice has no entity.
publish(newRow('22222222', '2026-DON632', 'Circulating vaccine-derived poliovirus type 2 – Chad', T1 + 3 * HOUR), newRow('33333333', '2026-DON633', 'Yellow fever - WHO African Region', T1 + 3 * HOUR));
const r6 = await O._test.cycle({ now: T1 + 4 * HOUR, maxAgeSec: 0, lastSuccessAt: T1 + 2 * HOUR, gapMs: 0 });
const chad = Ch.getChange('who-don:2026-DON632'); const afro = Ch.getChange('who-don:2026-DON633');
ok(r6.recorded === 2 && chad?.importance === 9 && /Importance 9: WHO’s public health emergency of international concern over Polio is in force \(WHO, 12 Nov 2026\)/.test(chad.detail) && chad.entityIds.join() === 'country:TCD', 'a polio notice while the polio emergency is in force: importance 9, and the detail says why', chad);
ok(afro && afro.entityIds.length === 0 && afro.importance === 7 && /A notice about a region \(WHO African Region\): listed under no country/.test(afro.detail), 'a regional notice: no country as entity, and its detail says so', afro);
// Alert rules: a reader following Sudan hears the Sudan notice; a rule on the kind hears the regional one.
{
  const rule = { id: 'r-ob', userId: 'u1', name: 'Sudan', enabled: true, createdAt: '', updatedAt: '', config: { entities: ['country:SDN'] } };
  const kindRule = { ...rule, id: 'r-kind', name: 'Outbreaks', config: { kinds: ['outbreak'], anyOfKinds: true } };
  const kenya = { ...rule, id: 'r-ken', config: { entities: ['country:KEN'] } };
  ok(A.matches(rule, sudan) && !A.matches(kenya, sudan) && A.matches(kindRule, afro) && !A.matches(rule, afro) && A.matches(kindRule, chad), 'a reader who follows Sudan (default rule, importance 5 and up) is alerted; one who follows Kenya is not; a rule on the kind hears the regional notice too');
  ok(A.matches(rule, Ch.lateChange(sudan, T0, { why: 'not running', offMs: DAY })) && Ch.lateChange(sudan, T0, { why: 'not running', offMs: DAY }).importance === 6, 'found late it is 6, still above the default threshold of 5');
}
// A punctual run starts a moment after its due time, so the scheduler hands it a gapMs a few seconds
// above 0 (and a reason, "unread"): that is no catch-up. A notice that went up just after the last run,
// found by a run 5 seconds late, is news, not "found late".
{
  const P0 = T1 + 4 * HOUR, PR = P0 + 3 * HOUR + 5_000;
  publish(newRow('2bbbbbbb', '2026-DON637', 'Cholera - Chad', P0 + 2_000));
  const rp = await O._test.cycle({ now: PR, maxAgeSec: 0, lastSuccessAt: P0, gapMs: 5_000, behind: { why: 'unread', offMs: 0 } });
  const chadCholera = Ch.getChange('who-don:2026-DON637');
  ok(rp.recorded === 1 && chadCholera?.importance === 7 && !/Found/.test(chadCholera.detail) && !/found late/.test(rp.detail), 'a run 5 seconds after its due time is on time: the notice that went up just after the last run is news at 7, not “found late”', { detail: chadCholera?.detail, run: rp.detail });
}

// ───────────────────────── Catch-up after time off ─────────────────────────
console.log('Catch-up after the terminal was off');
const T2 = T1 + 10 * DAY;
publish(newRow('44444444', '2026-DON634', 'Mpox - Kenya', T1 + 2 * DAY), newRow('55555555', '2026-DON635', 'Measles - Mongolia', T1 + 5 * DAY), newRow('66666666', '2026-DON636', 'Ebola disease caused by Bundibugyo virus - Uganda', T1 + 8 * DAY));
// An old notice WHO re-publishes now (dated two years back): listed, never announced.
publish(newRow('77777777', '2024-DON499', 'Avian Influenza A(H5N1) - Cambodia', T2 - 730 * DAY, T2 - HOUR));
O._test.setNow(T2); SC._test.pin(T2);
// The emergencies' check ran before the terminal went off: still current within its 30 days.
const r7 = await O._test.cycle({ now: T2, maxAgeSec: 0, lastSuccessAt: T1 + 4 * HOUR, gapMs: 10 * DAY - 7 * HOUR, behind: { why: 'not running', offMs: 10 * DAY } });
const lateOnes = ['2026-DON634', '2026-DON635', '2026-DON636'].map((d) => Ch.getChange(`who-don:${d}`));
ok(r7.recorded === 3 && lateOnes.every((c: any) => c && /Found after the terminal was not running, since/.test(c.detail)) && lateOnes[0].importance === 6 && lateOnes[2].importance === 8, 'after ten days off: the three notices of those days, each marked as found late, one point lower (the Bundibugyo one 9 → 8)', lateOnes.map((c: any) => c && [c.key, c.importance]));
ok(!Ch.getChange('who-don:2024-DON499') && Ch.kvGet(O._test.keys.seen, []).includes('who-don:2024-DON499'), 'an old notice WHO re-published is listed but not announced');
const r8 = await O._test.cycle({ now: T2 + 3 * HOUR, maxAgeSec: 0, lastSuccessAt: T2, gapMs: 0 });
ok(r8.recorded === 0, 'the catch-up happens once', r8);
// A long time off with more notices than the cap: the newest twelve one by one, the rest in one summary.
const T3 = T2 + 120 * DAY;
const many = Array.from({ length: 15 }, (_, i) => newRow(`8${String(i).padStart(7, '0')}`, `2027-DON${700 + i}`, `Measles - ${['Chad', 'Niger', 'Mali', 'Ghana', 'Togo', 'Benin', 'Peru', 'Chile', 'Nepal', 'Laos', 'Iraq', 'Oman', 'Fiji', 'Cuba', 'Iran'][i]}`, T2 + (5 + i * 7) * DAY));
publish(...many);
O._test.setNow(T3); SC._test.pin(T3);
const before9 = outbreakChanges().length;
const r9 = await O._test.cycle({ now: T3, maxAgeSec: 0, lastSuccessAt: T2 + 3 * HOUR, gapMs: 120 * DAY, behind: { why: 'not running', offMs: 120 * DAY } });
const summary = Ch.getChange(`who-don:summary:${new Date(T2 + 3 * HOUR).toISOString()}`);
ok(r9.recorded === 13 && outbreakChanges().length - before9 === 13 && summary && /^3 more WHO outbreak notices from while the terminal was not running are on the HAZ page$/.test(summary.title) && summary.entityIds.length === 3 && summary.importance === 6, 'fifteen notices after 120 days off: twelve one by one, the three oldest in one summary', { recorded: r9.recorded, summary: summary?.title });
ok(Ch.getChange('who-don:2027-DON714') && !Ch.getChange('who-don:2027-DON700') && /Measles — Chad \(/.test(summary.detail), 'the newest are the ones recorded; the summary names the others', summary?.detail);
const r10 = await O._test.cycle({ now: T3 + 3 * HOUR, maxAgeSec: 0, lastSuccessAt: T3, gapMs: 0 });
ok(r10.recorded === 0, 'and nothing more on the next run', r10);

// ───────────────────────── Windows, the map and the country list ─────────────────────────
console.log('The map (90 days) and the country list (365 days)');
O._test.setNow(NOW); SC._test.pin(NOW);
{
  const lay = P.layerValues(notices, NOW, 90);
  ok(lay.values.COD === 'vhf' && lay.values.KEN === 'vhf' && lay.values.USA === 'influenza' && lay.values.SYR === 'polio' && lay.values.CHE === 'insect' && lay.values.QAT === 'corona' && lay.values.FRA === 'insect' && lay.values.RUS === 'other' && lay.values.SAU === 'corona', 'each country named in the last 90 days, by the family of its notices', lay.values);
  ok(/^Ebola disease caused by Bundibugyo virus \(20 Nov 2026\) · Ebola disease caused by Bundibugyo virus \(6 Nov 2026\) · Ebola disease caused by Bundibugyo virus \(23 Oct 2026\) · and 3 more notices$/.test(lay.detail.COD), 'the detail line names the notices with WHO’s dates', lay.detail.COD);
  ok(lay.unplaced.length === 1 && lay.unplaced[0].title === 'Yellow fever - WHO African Region' && lay.recent.length === 14, 'a regional notice is in the 90 days but on no country', lay.unplaced.map((n: any) => n.title));
  const edge = [{ ...notices[0], key: 'a', countries: ['ISL'], family: 'other', date: new Date(NOW - 89.9 * DAY).toISOString() }, { ...notices[0], key: 'b', countries: ['NOR'], family: 'other', date: new Date(NOW - 90.1 * DAY).toISOString() }, { ...notices[0], key: 'c', countries: ['ISL'], family: 'cholera', date: new Date(NOW - DAY).toISOString() }];
  const le = P.layerValues(edge, NOW, 90);
  ok(le.values.ISL === 'several' && !le.values.NOR && /families: Other diseases, Cholera/.test(le.detail.ISL), 'just inside 90 days counts, just outside does not; two families in one country read “several”', le);
  const kenya = P.forCountry(notices, 'KEN', NOW, 365).map((n: any) => n.key);
  ok(kenya.join() === 'who-don:2026-DON630,who-don:2026-DON625,who-don:2026-DON622', 'Kenya’s notices of the last year: the three on Ebola caused by Bundibugyo virus', kenya);
  const yr = [{ ...notices[0], key: 'in', countries: ['ISL'], date: new Date(NOW - 364 * DAY).toISOString() }, { ...notices[0], key: 'out', countries: ['ISL'], date: new Date(NOW - 366 * DAY).toISOString() }];
  ok(P.forCountry(yr, 'ISL', NOW, 365).map((n: any) => n.key).join() === 'in', '364 days back is in the year, 366 is not');
}
// The layer as the map asks for it, from the job's copy.
globalThis.fetch = whoFetch;
who.list = listRaw.value; who.probe = fxJson('don-probe.json');
O._test.reset(); await Cache._test.forget(O.LIST_KEY); Ch.kvSet(O._test.keys.seen, null);
await O._test.cycle({ now: NOW, maxAgeSec: 0, lastSuccessAt: undefined, gapMs: 0 });
const layer: any = await R.registeredLayer('outbreaks', {});
const def = L.LAYERS.find((l: any) => l.id === 'outbreaks');
ok(layer.kind === 'categorical' && layer.values.COD === 'vhf' && layer.values.ISL === 'none' && layer.label === 'Countries named in WHO outbreak notices, past 90 days' && layer.sourceIds.join() === 'who-don' && typeof layer.fetchedAt === 'string', 'the layer: each country by family, “none” for a country no notice named (the list is complete), with its source and retrieval time', { kind: layer.kind, COD: layer.values.COD });
ok(/14 WHO Disease Outbreak News notices dated 2 Sept 2026 to 1 Dec 2026 name 10 countries; 1 more is about a region or the whole world/.test(layer.note) && /never live/.test(layer.note) && /terminal’s own grouping/.test(layer.note), 'its note counts what is shown, what is left out, and says it is never live', layer.note);
ok(def && def.group === 'security' && def.live === true && [...P.FAMILIES.map((f: any) => f.key), 'several', 'none'].every((k: string) => Array.isArray(def.color.colors[k]) && def.color.colors[k].length === 2), 'the client: beside the hazards layer, with a light and a dark colour for every family, “several” and “none”', def && Object.keys(def.color.colors));
{
  const pal = L.palette(false);
  const col = L.colorize(layer, pal, 'quantile', def, 'outbreaks');
  ok(col.colors.COD === '#9f1d1d' && col.colors.USA === '#b86e00' && col.legend.rows.some((r: any) => r.label === 'Ebola and other haemorrhagic fevers') && col.legend.rows.some((r: any) => r.label === 'Named in no notice'), 'coloured with the family’s colour, and every colour has its words in the legend', col.legend.rows.map((r: any) => r.label));
}

// ───────────────────────── Routes ─────────────────────────
console.log('The routes');
const express = (await import('express')).default;
const app = express(); const router = express.Router();
H.registerHazardRoutes(router, { start: false });
app.use('/api', router);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
const getJson = (p: string) => new Promise<{ status: number; body: any; headers: http.IncomingHttpHeaders }>((resolveP, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => resolveP({ status: res.statusCode || 0, body: t ? JSON.parse(t) : null, headers: res.headers })); }).on('error', reject);
});
{
  const all = await getJson('/api/outbreaks');
  const b = all.body;
  ok(all.status === 200 && b.notices.length === 44 && b.total === 44 && b.notices[0].key === 'who-don:2026-DON629' && b.notices.at(-1).key === 'who-don:2025-DON589' && b.days === 365 && b.layerDays === 90, 'the HAZ page’s list: every notice of the past year (44 of the 47 held, from 1 Dec 2025), newest first', { status: all.status, n: b?.notices?.length, last: b?.notices?.at(-1)?.key });
  const n630 = b.notices.find((n: any) => n.donId === '2026-DON630');
  ok(n630 && n630.countries.map((c: any) => c.iso3).join() === 'COD,KEN,NGA' && n630.countries[0].id === 'country:COD' && n630.familyLabel === 'Ebola and other haemorrhagic fevers' && n630.emergency?.id === 'bvd-2026' && n630.url.startsWith('https://www.who.int/'), 'a notice: its countries as entities, its grouping, the emergency it belongs to, WHO’s link', n630);
  ok(b.emergencies.length === 2 && b.emergencies.every((e: any) => e.state === 'in force' && e.current && e.confirmed === true && typeof e.listedAt === 'string' && /^https:\/\/www\.who\.int\/groups\//.test(e.committee?.url)) && b.committees?.page === P.COMMITTEES_PAGE && typeof b.committees.readAt === 'string' && b.committees.unknown.length === 0 && b.note === O.NOTE && b.credit === 'World Health Organization, Disease Outbreak News' && b.sourceIds.join() === 'who-don,who-ihr-statements' && typeof b.fetchedAt === 'string' && b.stale === false, 'the emergencies in force (each confirmed on WHO’s page of committees, with its committee), that page and when it was read, the note, WHO’s credit, the sources and the retrieval time');
  ok(!/"(Summary|Assessment|Advice|Overview|Epidemiology|Response|FurtherInformation)"/.test(JSON.stringify(b)), 'no WHO text in the answer: titles, dates and links only');
  const vhf = await getJson('/api/outbreaks?family=vhf');
  ok(vhf.status === 200 && vhf.body.notices.length === vhf.body.byFamily.vhf && vhf.body.notices.every((n: any) => n.family === 'vhf') && vhf.body.total === 44 && vhf.body.filters.family === 'vhf', 'filtered by family: only those, with the counts of all', vhf.body.byFamily);
  const badFam = await getJson('/api/outbreaks?family=zombies');
  ok(badFam.status === 400 && /Unknown disease family “zombies”/.test(badFam.body.error), 'an unknown family is refused, with the ones to use', badFam.body);
  const ken = await getJson('/api/outbreaks/country/KEN');
  ok(ken.status === 200 && ken.body.notices.length === 3 && ken.body.country.name && ken.body.days === 365 && ken.body.emergencies.map((e: any) => e.id).join() === 'bvd-2026', 'Kenya: its three notices of the last year and the emergency they belong to', { n: ken.body.notices.length });
  const isl = await getJson('/api/outbreaks/country/ISL');
  ok(isl.status === 200 && isl.body.notices.length === 0 && isl.body.country.name === 'Iceland', 'Iceland: no notice in the last year (the page then says WHO published none naming it)');
  ok((await getJson('/api/outbreaks/country/XYZ')).status === 404 && (await getJson('/api/outbreaks/country/12')).status === 400, 'an unknown code is 404, a malformed one 400');
  // Before anything is held: 503 with a retry time, in words.
  O._test.reset(); await Cache._test.forget(O.LIST_KEY);
  try { fs.unlinkSync(path.join(process.env.TERMINAL_DATA_DIR!, 'cache', (await import('node:crypto')).createHash('sha1').update(O.LIST_KEY).digest('hex') + '.json')); } catch { /* none */ }
  const cold = await getJson('/api/outbreaks');
  ok(cold.status === 503 && cold.headers['retry-after'] === '20' && /still loading/.test(cold.body.error), 'with no copy held yet: 503, “still loading”, try again in 20 s', cold.body);
  // The first read failed with nothing held: 502, the reason said once (the page puts “WHO’s outbreak notices unavailable:” before it).
  who.fail = '500';
  await O._test.cycle({ now: NOW, maxAgeSec: 0, lastSuccessAt: undefined, gapMs: 0 }).catch(() => undefined);
  const failedCold = await getJson('/api/outbreaks');
  ok(failedCold.status === 502 && /^the first read of WHO’s list failed \(500 from www\.who\.int: Internal Server Error\); it is tried again within minutes\.$/.test(failedCold.body.error), 'nothing held and the first read failed: 502, with WHO’s answer in words and that it is tried again', failedCold.body);
  who.fail = null; O._test.reset(); Cache.retryFailedNow('who-don');
}

// ───────────────────────── The scheduler: no page request, failures, frozen ─────────────────────────
console.log('The scheduler: new information with no page request, failures and recovery');
Net.resetHosts(); Cache.retryFailedNow('');
who.list = listRaw.value; who.probe = fxJson('don-probe.json'); who.fail = null;
for (const k of Object.values(O._test.keys) as string[]) Ch.kvSet(k, null);
O._test.reset(); await Cache._test.forget(O.LIST_KEY);
SC._test.reset(); SC._test.pin(NOW); O._test.setNow(NOW);
SC._test.setSpacing(0);
O._test.setStarted(true); SC._test.only(['who-don', 'who-emergencies']); SC.startScheduler();
const age = () => Cache.invalidate('who-don'); // the pinned clock cannot age a copy: this stands in for the hours between runs
await SC._test.tick(NOW + 60_000); await SC._test.idle();
let job = SC.jobStatus('who-don'); let ej = SC.jobStatus('who-emergencies');
ok(job.state === 'ok' && job.lastReason === 'start' && /baseline/.test(job.detail) && ej.state === 'ok' && job.everyMs === 3 * HOUR && ej.everyMs === 6 * HOUR && job.expectNewestDays === 45 && job.group === 'world', 'at start both jobs run (who-don every 3 hours, expecting a notice within 45 days; the emergencies every 6): the baseline', { job: job.state, detail: job.detail, ej: ej.state });
ok(ej.expectNewestDays === 21, 'the emergencies’ check calls WHO’s news list frozen only after 21 days: WHO’s news pauses for up to 13 days over the year end (12.9 days in 2025)', ej.expectNewestDays);
publish(newRow('99999999', '2026-DON640', 'Nipah virus disease - India', NOW + 2 * HOUR));
O._test.setNow(NOW + 3 * HOUR + 2 * 60_000); age();
const started = await SC._test.tick(NOW + 3 * HOUR + 2 * 60_000); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(started.includes('who-don') && job.lastReason === 'regular' && job.lastNewAt && Ch.getChange('who-don:2026-DON640')?.entityIds.join() === 'country:IND', 'three hours later, with no page request, the regular run finds the new notice and records it (“last new information”)', { started, lastNewAt: job.lastNewAt });
// WHO fails: the last good copy stays in use, labelled stale, and the run is retried within 5 minutes.
who.fail = '500'; age();
const tFail = NOW + 6 * HOUR + 3 * 60_000; O._test.setNow(tFail);
await SC._test.tick(tFail); await SC._test.idle();
job = SC.jobStatus('who-don');
const stale1 = await getJson('/api/outbreaks');
ok(job.lastOutcome === 'stale' && job.nextKind === 'retry' && Date.parse(job.nextAt) - Date.parse(job.lastRunAt) <= 5 * 60_000 + 1000 && stale1.status === 200 && stale1.body.stale === true && stale1.body.notices.some((n: any) => n.donId === '2026-DON640'), 'WHO answers 500: the copy held stays in use, labelled stale on the page, and the run is tried again within 5 minutes', { outcome: job.lastOutcome, next: job.nextKind, at: [job.lastRunAt, job.nextAt], stale: stale1.body.stale });
// An empty answer and a short one are failures too, never a new state.
who.fail = 'empty'; Cache.retryFailedNow('who-don'); who.probe = { ...who.probe, value: [{ Id: who.probe.value[0].Id, LastModified: new Date(tFail).toISOString() }] };
let tE = tFail + 5 * 60_000 + 1000; O._test.setNow(tE); await SC._test.tick(tE); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(job.lastOutcome === 'stale' && O._test.state().notices.length === 48 && O._test.state().stale === true, 'an empty list is a failure: the 48 notices held stay, labelled stale', { outcome: job.lastOutcome, n: O._test.state()?.notices.length });
who.fail = null; who.count = who.list.length + 20; Cache.retryFailedNow('who-don');
tE += 15 * 60_000 + 1000; O._test.setNow(tE); await SC._test.tick(tE); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(job.lastOutcome === 'stale' && /stays in use/.test(SC._test.state('who-don').lastDetail || '') === false && O._test.state().stale === true, 'a list shorter than WHO’s own count is a failure too (the last good copy stays)', { outcome: job.lastOutcome });
who.count = undefined; Cache.retryFailedNow('who-don');
tE += 45 * 60_000 + 1000; O._test.setNow(tE); await SC._test.tick(tE); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(job.lastOutcome === 'fresh' && O._test.state().stale === false && job.retries === 0, 'WHO answers again: fresh, and back to the regular rhythm', { outcome: job.lastOutcome });
// WHO refuses the connection, or turns the request away (403, as a site may do to some networks): the
// same, the copy held stays in use, labelled stale, and the run is tried again soon (5, then 15 minutes).
for (const [mode, words, within] of [['refused', 'refuses the connection', 5], ['403', 'answers 403 Forbidden', 15]] as const) {
  who.fail = mode; Cache.retryFailedNow('who-don'); age();
  tE += mode === 'refused' ? 3 * HOUR + 1000 : 5 * 60_000 + 1000;
  O._test.setNow(tE); await SC._test.tick(tE); await SC._test.idle();
  job = SC.jobStatus('who-don');
  const page = await getJson('/api/outbreaks');
  ok(job.lastOutcome === 'stale' && job.nextKind === 'retry' && Date.parse(job.nextAt) - Date.parse(job.lastRunAt) <= within * 60_000 + 1000 && /older copy: WHO did not answer/.test(job.detail || '') && page.status === 200 && page.body.stale === true && page.body.notices.some((n: any) => n.donId === '2026-DON640'), `WHO ${words}: the copy held stays in use, labelled stale on the page, and the run is tried again within ${within} minutes`, { outcome: job.lastOutcome, next: job.nextKind, at: [job.lastRunAt, job.nextAt], detail: job.detail });
}
who.fail = null; Cache.retryFailedNow('who-don'); age();
tE += 15 * 60_000 + 1000; O._test.setNow(tE); await SC._test.tick(tE); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(job.lastOutcome === 'fresh' && O._test.state().stale === false && job.retries === 0, 'and fresh again once WHO answers', { outcome: job.lastOutcome });
// After two days off, the first run catches up once, marked late; then nothing more.
publish(newRow('aaaaaaaa', '2026-DON641', 'Cholera - Yemen', tE + DAY));
SC._test.reset({ keepKv: true }); O._test.reset(); await Cache._test.forget(O.LIST_KEY); age();
const tBack = tE + 2 * DAY; O._test.setNow(tBack); SC._test.pin(tBack, SC._test.mono());
O._test.setStarted(false); O._test.setStarted(true); SC._test.only(['who-don', 'who-emergencies']); SC.startScheduler();
await SC._test.tick(tBack + 31_000); await SC._test.idle();
job = SC.jobStatus('who-don');
const yemen = Ch.getChange('who-don:2026-DON641');
ok(job.lastReason === 'catch-up' && yemen && /Found after the terminal was not running/.test(yemen.detail) && yemen.importance === 6, 'after two days off: the run at start is a catch-up; the notice published meanwhile is recorded once, marked as found late', { reason: job.lastReason, detail: yemen?.detail });
age(); await SC._test.tick(tBack + 3 * HOUR + 60_000); await SC._test.idle();
ok(outbreakChanges().filter((c: any) => c.key === 'who-don:2026-DON641').length === 1 && SC.gaps()[0]?.kind === 'not running', 'and once only; the gap is on the Data page');
// Frozen: WHO answers, but its newest notice is older than 45 days.
const tFrozen = tBack + 60 * DAY; O._test.setNow(tFrozen); age();
await SC._test.tick(tFrozen); await SC._test.idle();
job = SC.jobStatus('who-don');
ok(job.state === 'frozen' && job.frozenSince && job.newest === new Date(tE + DAY).toISOString(), 'WHO still answering, but with nothing for 60 days: the source is flagged as frozen', { state: job.state, newest: job.newest });
SC._test.reset(); O._test.setStarted(false); SC._test.unpin();

// ───────────────────────── Emergencies: WHO's statements read by the job ─────────────────────────
console.log('Emergencies: WHO’s newer statements');
O._test.setNow(NOW);
Ch.kvSet(O._test.keys.statements, null);
who.news = fxJson('news-items.json').value;
await O._test.checkStatements({ now: NOW });
const statement = (id: string, title: string, dateMs: number) => ({ Id: id, Title: title, PublicationDateAndTime: new Date(dateMs).toISOString(), ItemDefaultUrl: `/${id}`, NewsType: 'Statement' });
// A newer polio statement whose determination says it continues: confirmed by the terminal.
const TA = NOW + 90 * DAY;
who.news = [statement('polio-47', 'Statement of the Forty-seventh Meeting of the Polio IHR Emergency Committee', TA - DAY)];
who.pages[P.newsPage('/polio-47')] = fx('statement-continues.html');
const ca = await O._test.checkStatements({ now: TA, lastSuccessAt: NOW, gapMs: 0 });
let st = O.emergencyStatus(TA);
ok(st[0].state === 'in force' && st[0].basis.by === 'statement' && st[0].basis.url === P.newsPage('/polio-47') && st[0].current && ca.recorded === 0, 'a newer polio statement that says it continues: in force, as read by the terminal from WHO’s statement', st[0]);
// A newer Bundibugyo statement that says it ended: ended, announced once, its notices back to 7.
const TB = TA + 6 * HOUR;
who.news = [statement('bvd-4', 'Fourth meeting of the IHR Emergency Committee on the epidemic of Ebola Bundibugyo virus disease in the Democratic Republic of the Congo', TB - HOUR)];
who.pages[P.newsPage('/bvd-4')] = fx('statement-ended.html');
const cb = await O._test.checkStatements({ now: TB, lastSuccessAt: TA, gapMs: 0 });
st = O.emergencyStatus(TB);
const ended = Ch.getChange(`who-don:pheic-ended:bvd-2026:${new Date(TB - HOUR).toISOString().slice(0, 10)}`);
ok(st[1].state === 'ended' && cb.recorded === 1 && ended && ended.importance === 8 && ended.entityIds.join() === 'country:COD,country:UGA' && /has ended/.test(ended.title), 'a statement that says the Bundibugyo emergency ended: shown as ended, announced once (importance 8, its countries)', ended);
ok(O.noticeChange(notices.find((n: any) => n.donId === '2026-DON630'), TB).importance === 7 && O.noticeChange(notices.find((n: any) => n.donId === '2026-DON628'), TB).importance === 9, 'its notices are back to 7; polio’s stay at 9');
ok((await O._test.checkStatements({ now: TB + 6 * HOUR, lastSuccessAt: TB, gapMs: 0 })).recorded === 0, 'the end is announced once');
// A statement it cannot read, days after one it read: part of the same meeting, nothing changes.
const TB2 = TB + 6 * HOUR;
who.news = [statement('polio-47b', 'Statement of the Forty-seventh Meeting of the Polio IHR Emergency Committee – Temporary recommendations', TA + 2 * DAY)];
who.pages[P.newsPage('/polio-47b')] = fx('statement-unclear.html');
await O._test.checkStatements({ now: TB2, lastSuccessAt: TB, gapMs: 0 });
ok(O.emergencyStatus(TB2)[0].state === 'in force' && O.emergencyStatus(TB2)[0].current && O.emergencyStatus(TB2)[0].basis.url === P.newsPage('/polio-47'), 'an unreadable statement two days after a readable one (the same meeting’s recommendations): still in force', O.emergencyStatus(TB2)[0].state);
// A later meeting's statement the terminal cannot read as either: to verify, an audit warning, and no importance 9.
const TC = TB + 40 * DAY;
who.news = [statement('polio-48', 'Statement of the Forty-eighth Meeting of the Polio IHR Emergency Committee – Temporary recommendations', TC - HOUR)];
who.pages[P.newsPage('/polio-48')] = fx('statement-unclear.html');
await O._test.checkStatements({ now: TC, lastSuccessAt: TB + 6 * HOUR, gapMs: 0 });
st = O.emergencyStatus(TC);
const issues = O.emergencyIssues(TC);
ok(st[0].state === 'to verify' && !st[0].current && O.noticeChange(notices.find((n: any) => n.donId === '2026-DON628'), TC).importance === 7 && issues.some((i: any) => i.category === 'schedule-ending' && i.severity === 'warning' && /“Polio” needs checking against WHO’s statement “Statement of the Forty-eighth Meeting/.test(i.message)), 'a newer statement it cannot read: polio “to verify”, an audit warning, and its notices at 7 until checked', issues.map((i: any) => i.message));
ok(issues.every((i: any) => !/\b\d+ days?\b/.test(i.message)), 'the warnings name dates, never counts of days (so each is recorded once)');
// A page that cannot be read is tried again next run.
const TD = TC + 6 * HOUR;
who.news = [statement('polio-49', 'Statement of the Forty-ninth Meeting of the Polio IHR Emergency Committee', TD - HOUR)];
const cd = await O._test.checkStatements({ now: TD, lastSuccessAt: TC, gapMs: 0 });

ok(cd.fresh === false && /could not be/.test(cd.detail) && O.emergencyStatus(TD)[0].state === 'to verify', 'a statement page that does not load: the run is not fresh (tried again soon), the row stays to verify', cd.detail);
who.pages[P.newsPage('/polio-49')] = fx('statement-continues.html');
const cd2 = await O._test.checkStatements({ now: TD + 5 * 60_000, lastSuccessAt: TC, gapMs: 0 });
ok(cd2.fresh !== false && O.emergencyStatus(TD)[0].state === 'in force' && O.emergencyStatus(TD)[0].current, 'read on the retry: polio in force again, confirmed by the newest statement', O.emergencyStatus(TD)[0].basis);
// A declaration the list does not have: announced (importance 9), with its countries, and an audit warning.
const TE = TD + DAY;
who.news = [statement('decl-1', 'Outbreak of Marburg virus disease in Ghana and Togo determined a public health emergency of international concern', TE - HOUR)];
const ce = await O._test.checkStatements({ now: TE, lastSuccessAt: TD, gapMs: 0 });
const decl = Ch.getChange('who-don:pheic:decl-1');
ok(ce.recorded === 1 && decl && decl.importance === 9 && decl.entityIds.join() === 'country:GHA,country:TGO' && O.emergencyIssues(TE).some((i: any) => /declared a public health emergency of international concern on .* that the terminal’s emergency list does not have/.test(i.message)), 'WHO declares a new emergency: announced at 9 with the countries named, and an audit warning until the list has it', decl);
// WHO's statements unread for a month: a warning, and importance 9 stops.
const TF = TE + 31 * DAY;
ok(O.emergencyStatus(TF).every((s: any) => !s.current) && O.emergencyIssues(TF).some((i: any) => /have not been checked against WHO’s statements since/.test(i.message)), 'WHO’s statements unread for a month: no emergency is current, and the audit says so');
// Found on time or after time off. A punctual run (the scheduler's gapMs a few seconds above 0) is no
// catch-up: a declaration WHO dates at a round hour long before it goes up (its 2024 mpox declaration is
// dated 04:00 UTC and came out that evening), or an emergency's end, is news, not "found late". After
// two days off, a declaration made meanwhile is marked as found late.
{
  who.news = [];
  await O._test.checkStatements({ now: TF, lastSuccessAt: TE, gapMs: 31 * DAY - 6 * HOUR, behind: { why: 'not running', offMs: 31 * DAY } });
  const TP = TF + 6 * HOUR + 4_000, TQ = TP + 6 * HOUR + 3_000, TR = TQ + 2 * DAY;
  who.news = [statement('decl-2', 'WHO Director-General declares Nipah virus outbreak a public health emergency of international concern', TP - 12 * HOUR)];
  const cp = await O._test.checkStatements({ now: TP, lastSuccessAt: TF, gapMs: 4_000, behind: { why: 'unread', offMs: 0 } });
  const d2 = Ch.getChange('who-don:pheic:decl-2');
  ok(cp.recorded === 1 && d2?.importance === 9 && !/Found/.test(d2.detail), 'a declaration found by a run 4 seconds after its due time is news at 9, not “found late”, although WHO dates it 12 hours earlier', d2);
  who.news = [statement('polio-end', 'Statement of the Fifty-first Meeting of the Polio IHR Emergency Committee', TQ - 2 * HOUR)];
  who.pages[P.newsPage('/polio-end')] = fx('statement-ended.html');
  const cq = await O._test.checkStatements({ now: TQ, lastSuccessAt: TP, gapMs: 3_000, behind: { why: 'unread', offMs: 0 } });
  const pe = Ch.getChange(`who-don:pheic-ended:polio:${new Date(TQ - 2 * HOUR).toISOString().slice(0, 10)}`);
  ok(cq.recorded === 1 && pe?.importance === 8 && !/Found/.test(pe.detail) && pe.at === new Date(TQ - 2 * HOUR).toISOString(), 'an emergency’s end found by a punctual run is announced at 8 with the statement’s own time, not “found late”', pe);
  who.news = [statement('decl-3', 'Outbreak of Marburg virus disease in Rwanda determined a public health emergency of international concern', TR - DAY)];
  const cr = await O._test.checkStatements({ now: TR, lastSuccessAt: TQ, gapMs: 2 * DAY - 6 * HOUR, behind: { why: 'not running', offMs: 2 * DAY } });
  const d3 = Ch.getChange('who-don:pheic:decl-3');
  ok(cr.recorded === 1 && d3?.importance === 8 && /Found after the terminal was not running/.test(d3.detail) && d3.entityIds.includes('country:RWA'), 'after two days off, a declaration made meanwhile is announced once, marked as found late (9 → 8)', d3);
}
// No statement for six months: the row needs a look.
Ch.kvSet(O._test.keys.statements, null);
await O._test.checkStatements({ now: Date.parse('2027-06-01T00:00:00Z') });
ok(O.emergencyIssues(Date.parse('2027-06-01T00:00:00Z')).some((i: any) => /no WHO statement on “Polio” since 12 Nov 2026/.test(i.message)) && !O.emergencyStatus(Date.parse('2027-06-01T00:00:00Z'))[0].current, 'no WHO statement on an emergency for six months: a warning, and its notices are not marked 9', O.emergencyIssues(Date.parse('2027-06-01T00:00:00Z')).map((i: any) => i.message));
// Other WHO news about an emergency. WHO reported the determination of 25 Nov 2026 on the Bundibugyo
// emergency in a release whose title names no committee ("WHO issues updated Ebola response
// recommendations…"), so such news is opened too: a determination that it continues confirms the row,
// one that seems to end it is left to a person (never announced as an end), none changes nothing.
const release = (id: string, title: string, dateMs: number) => ({ Id: id, Title: title, PublicationDateAndTime: new Date(dateMs).toISOString(), ItemDefaultUrl: `/${id}`, NewsType: 'News release' });
Ch.kvSet(O._test.keys.statements, null); who.news = fxJson('news-items.json').value;
await O._test.checkStatements({ now: NOW });
const TG = NOW + 60 * DAY;
who.news = [release('ebola-rel-1', 'WHO issues updated Ebola response recommendations, calling for improved security and accelerated research', TG - DAY), release('polio-vax', 'WHO prequalifies an additional novel oral polio vaccine', TG - 2 * DAY), release('measles-x', 'Historic low in measles deaths, but immunization gaps threaten progress', TG - DAY)];
who.pages[P.newsPage('/ebola-rel-1')] = fx('statement-continues.html');
who.pages[P.newsPage('/polio-vax')] = fx('statement-unclear.html');
asked.length = 0;
const cg = await O._test.checkStatements({ now: TG, lastSuccessAt: NOW, gapMs: 0 });
st = O.emergencyStatus(TG);
ok(st[1].state === 'in force' && st[1].basis.by === 'statement' && st[1].basis.url === P.newsPage('/ebola-rel-1') && st[1].current && st[0].state === 'in force' && st[0].basis.by === 'hand' && st[0].current && cg.recorded === 0 && cg.changed === true, 'a WHO release on Ebola whose title names no committee but whose page reports the determination that it continues: the Bundibugyo emergency is confirmed from it; polio news with no determination changes nothing', { bvd: st[1].basis, polio: st[0].basis, detail: cg.detail });
ok(asked.includes(P.newsPage('/ebola-rel-1')) && asked.includes(P.newsPage('/polio-vax')) && !asked.includes(P.newsPage('/measles-x')) && /0 committee statements or declarations and 2 other news items about the emergencies/.test(cg.detail) && /2 WHO pages read for the determination/.test(cg.detail), 'news about a listed emergency’s disease is opened, other news is not; the run says what it read', cg.detail);
const TH = TG + 6 * HOUR;
who.news = [release('ebola-rel-2', 'Ebola in the Democratic Republic of the Congo: WHO marks a milestone', TH - HOUR)];
who.pages[P.newsPage('/ebola-rel-2')] = fx('statement-ended.html');
const chh = await O._test.checkStatements({ now: TH, lastSuccessAt: TG, gapMs: 0 });
st = O.emergencyStatus(TH);
const relIssues = O.emergencyIssues(TH);
ok(st[1].state === 'to verify' && !st[1].current && chh.recorded === 0 && O.noticeChange(notices.find((n: any) => n.donId === '2026-DON630'), TH).importance === 7 && relIssues.some((i: any) => i.category === 'schedule-ending' && /“Ebola \(Bundibugyo virus\)” needs checking against WHO’s news “Ebola in the Democratic Republic of the Congo: WHO marks a milestone” of .*, which seems to say it has ended\./.test(i.message)), 'news (not a committee statement) that seems to say the emergency ended: “to verify” with an audit warning for a person, never announced as an end; its notices drop to 7 until it is checked', { state: st[1].state, recorded: chh.recorded, issues: relIssues.map((i: any) => i.message) });
// A committee's papers published after the meeting the row was checked against, and unreadable: the same meeting.
Ch.kvSet(O._test.keys.statements, null); who.news = fxJson('news-items.json').value;
await O._test.checkStatements({ now: NOW });
const TI = Date.parse('2026-12-04T10:00:00Z');
who.news = [statement('bvd-3', 'Third meeting of the IHR Emergency Committee on the epidemic of Ebola Bundibugyo virus disease in the Democratic Republic of the Congo – Temporary recommendations', TI)];
who.pages[P.newsPage('/bvd-3')] = fx('statement-unclear.html');
await O._test.checkStatements({ now: TI + 6 * HOUR, lastSuccessAt: NOW, gapMs: 0 });
st = O.emergencyStatus(TI + 6 * HOUR);
ok(st[1].state === 'in force' && st[1].current && st[1].basis.by === 'hand' && !O.emergencyIssues(TI + 6 * HOUR).some((i: any) => i.severity === 'warning'), 'the third meeting’s recommendations, published a week after the determination checked by hand and unreadable: papers of the same meeting, still in force, no warning', st[1]);
// A statement page that never loads: tried again on the retries, then settled as unreadable (the job stops retrying).
const TJ = TI + 40 * DAY;
who.news = [statement('polio-50', 'Statement of the Fiftieth Meeting of the Polio IHR Emergency Committee', TJ - HOUR)];
const tries: boolean[] = [];
for (let k = 0; k < 4; k++) tries.push((await O._test.checkStatements({ now: TJ + k * 15 * 60_000, lastSuccessAt: TI + 6 * HOUR, gapMs: 0 })).fresh !== false);
ok(tries.join() === 'false,false,false,true' && O.emergencyStatus(TJ + HOUR)[0].state === 'to verify' && O.emergencyIssues(TJ + HOUR).some((i: any) => /“Polio” needs checking against WHO’s statement “Statement of the Fiftieth Meeting/.test(i.message)), 'a statement page that never loads: not fresh on three runs (retried soon), then settled as unreadable: polio “to verify” for a person, and the job runs normally again', tries);
// More pages than one run reads: the rest are read by another run a few minutes later.
O._test.setStarted(true);
who.news = Array.from({ length: 5 }, (_, k) => release(`ebola-more-${k}`, `Ebola response update ${k + 1}`, TJ + (k + 1) * HOUR));
const ck = await O._test.checkStatements({ now: TJ + 6 * HOUR, lastSuccessAt: TJ + 45 * 60_000, gapMs: 0 });
ok(/3 WHO pages read for the determination, 3 could not be \(tried again soon\); 2 more to read in a few minutes/.test(ck.detail) && SC.jobStatus('who-emergencies')?.nextKind === 'soon', 'five pages to read: three in this run (the cap), and another run is asked for in a few minutes for the rest', { detail: ck.detail, next: SC.jobStatus('who-emergencies')?.nextKind });
O._test.setStarted(false);
// The audit module registers these checks with the consistency audit.
ok(/registerAuditCheck\(\(\) => emergencyIssues\(\)\)/.test(fs.readFileSync(path.resolve('server/outbreakAudit.ts'), 'utf8')) && /import '\.\/outbreakAudit\.js';/.test(fs.readFileSync(path.resolve('server/index.ts'), 'utf8')), 'server/index.ts loads the audit module, which registers the emergencies’ warnings');

// ───────────────────────── Emergencies: WHO's page of IHR Emergency Committees ─────────────────────────
// The live authority for each row: WHO lists a committee as ongoing for as long as its emergency is in
// force. The job reads the page on every run; a row it lists is confirmed, one it no longer lists is "to
// verify", and a row not confirmed for a month loses its importance 9 and raises a warning.
console.log('Emergencies: WHO’s page of IHR Emergency Committees');
{
  const ongoing = P.ongoingCommittees(fx('ihr-committees.html'));
  ok(ongoing?.map((c: any) => c.name).join('|') === 'Poliovirus IHR Emergency Committee|Ebola Bundibugyo virus disease epidemic in the Democratic Republic of the Congo IHR Emergency Committee' && ongoing.every((c: any) => c.url.startsWith('https://www.who.int/groups/')), 'WHO’s page (2 Dec 2026) lists two ongoing committees, polio and Ebola caused by Bundibugyo virus: the links under “Ongoing”, not the menu above nor the previous committees below', ongoing);
  ok(O.EMERGENCIES.every((r: any) => ongoing.filter((c: any) => P.sameCommittee(c, r.committee)).length === 1), 'each row of the hand-kept list names its committee as WHO’s page does');
  ok(P.ongoingCommittees('<html><h1>Disease Outbreak News</h1><a href="/groups/x">X</a></html>') === undefined && P.ongoingCommittees('<h2>Ongoing emergency committees</h2><p>None at present.</p><h2>Previous emergency committees</h2><a href="/groups/x">X</a>')?.length === 0, 'a page without the list is no reading (never “none ongoing”); a list with no committee is none');
  ok(JSON.stringify(P.ongoingCommittees('<h2>Ongoing emergency committees</h2><a href="javascript:alert(1)">Bad</a><a href="mailto:x@who.int">Mail</a><a href="/groups/real-ihr-emergency-committee">Real IHR Emergency Committee</a><h2>Previous emergency committees</h2>')) === JSON.stringify([{ name: 'Real IHR Emergency Committee', url: 'https://www.who.int/groups/real-ihr-emergency-committee' }]), 'only web links are taken from WHO’s page (a javascript: or mailto: address is never shown as a link)');
}
Ch.kvSet(O._test.keys.statements, null); Ch.kvSet(O._test.keys.tracked, null);
who.news = fxJson('news-items.json').value; who.committees = undefined; who.fail = null;
const K0 = NOW;
const k0 = await O._test.checkStatements({ now: K0 });
ok(O.emergencyStatus(K0).every((s: any) => s.state === 'in force' && s.current && s.listedAt === new Date(K0).toISOString()) && /WHO’s page of IHR Emergency Committees lists 2 ongoing committees/.test(k0.detail) && k0.fresh !== false, 'each run reads WHO’s page of committees: both rows are listed as ongoing, so confirmed now', k0.detail);
// A newer statement whose page has not loaded yet is no doubt while the job still tries it.
const KP = K0 + 40 * DAY;
who.news = [statement('polio-47-pending', 'Statement of the Forty-seventh Meeting of the Polio IHR Emergency Committee', KP - HOUR)];
const kp = await O._test.checkStatements({ now: KP, lastSuccessAt: K0, gapMs: 0 });
const pending = O.emergencyStatus(KP)[0];
ok(kp.fresh === false && pending.state === 'in force' && pending.current && !O.emergencyIssues(KP).some((i: any) => /“Polio” needs checking/.test(i.message)), 'a newer statement whose page has not loaded yet (tried again soon): no doubt yet, polio stays in force and current, and no warning goes to every reader', { fresh: kp.fresh, state: pending.state, current: pending.current });
who.pages[P.newsPage('/polio-47-pending')] = fx('statement-continues.html');
await O._test.checkStatements({ now: KP + 5 * 60_000, lastSuccessAt: K0, gapMs: 0 });
ok(O.emergencyStatus(KP + 5 * 60_000)[0].basis.url === P.newsPage('/polio-47-pending'), 'read on the retry: confirmed by that statement');
// WHO's page no longer lists the Bundibugyo committee: that row is "to verify" (never announced as an end).
who.committees = fx('ihr-committees.html').replace(/<div class="arrowed-link"><a href="\/groups\/ihr-emergency-committee-regarding[^<]*<\/a><\/div>/, '');
const K1 = KP + 6 * HOUR;
const k1 = await O._test.checkStatements({ now: K1, lastSuccessAt: KP + 5 * 60_000, gapMs: 0 });
let ks = O.emergencyStatus(K1);
const kIssues = O.emergencyIssues(K1);
ok(ks[1].state === 'to verify' && ks[1].verify === 'committees' && !ks[1].current && ks[0].state === 'in force' && ks[0].current && k1.recorded === 0 && k1.changed === true && O.noticeChange(notices.find((n: any) => n.donId === '2026-DON630'), K1).importance === 7 && kIssues.some((i: any) => i.category === 'schedule-ending' && i.severity === 'warning' && /“Ebola \(Bundibugyo virus\)” needs checking: WHO’s page of IHR Emergency Committees no longer lists “Ebola Bundibugyo virus disease epidemic in the Democratic Republic of the Congo IHR Emergency Committee” among the ongoing ones/.test(i.message)), 'WHO’s page no longer lists the Bundibugyo committee: that row is “to verify” with an audit warning and its notices drop to 7; no end is announced; polio is untouched', { states: ks.map((s: any) => [s.id, s.state, s.current]), issues: kIssues.map((i: any) => i.message) });
who.committees = undefined;
await O._test.checkStatements({ now: K1 + 6 * HOUR, lastSuccessAt: K1, gapMs: 0 });
ok(O.emergencyStatus(K1 + 6 * HOUR).every((s: any) => s.state === 'in force' && s.current), 'listed again: in force and current again');
// An ongoing committee the list does not have: the run says so, and an audit warning asks a person.
who.committees = fx('ihr-committees.html').replace('</a></div></div>', '</a></div><div class="arrowed-link"><a href="/groups/marburg-virus-disease-ihr-emergency-committee">Marburg virus disease IHR Emergency Committee</a></div></div>');
const K2 = K1 + 12 * HOUR;
const k2 = await O._test.checkStatements({ now: K2, lastSuccessAt: K1 + 6 * HOUR, gapMs: 0 });
ok(/lists 3 ongoing committees, 1 not on the terminal’s list \(Marburg virus disease IHR Emergency Committee\)/.test(k2.detail) && k2.changed === true && O.emergencyIssues(K2).some((i: any) => /WHO lists an ongoing IHR Emergency Committee that the terminal’s emergency list does not have, “Marburg virus disease IHR Emergency Committee”/.test(i.message)) && O.emergencyStatus(K2).every((s: any) => s.state === 'in force' && s.current), 'WHO lists a committee the hand-kept list lacks: the run says so, an audit warning asks a person to check, the rows stay as they were', k2.detail);
// The page does not load: the last reading stays and the run is tried again soon.
who.committees = null;
const K3 = K2 + 6 * HOUR;
const k3 = await O._test.checkStatements({ now: K3, lastSuccessAt: K2, gapMs: 0 });
ok(k3.fresh === false && /WHO’s page of IHR Emergency Committees could not be read/.test(k3.detail) && O.emergencyStatus(K3).every((s: any) => s.state === 'in force' && s.current && s.listedAt === new Date(K2).toISOString()), 'the page fails: the run is not fresh (tried again soon), the last reading and confirmation stay', k3.detail);
// The page no longer has its list: never read as "none ongoing"; after a month unconfirmed, no importance 9 and a warning per row.
who.committees = '<html><h1>IHR emergency committees</h1><p>This page has moved.</p></html>';
const K4 = K2 + 31 * DAY;
const k4 = await O._test.checkStatements({ now: K4, lastSuccessAt: K3, gapMs: 0 });
const k4i = O.emergencyIssues(K4);
ok(k4.fresh === false && O.emergencyStatus(K4).every((s: any) => s.state === 'in force' && !s.current) && O.noticeChange(notices.find((n: any) => n.donId === '2026-DON628'), K4).importance === 7 && k4i.some((i: any) => i.severity === 'warning' && /“Polio” has not been confirmed on WHO’s page of IHR Emergency Committees since/.test(i.message)) && !k4i.some((i: any) => /not been checked against WHO’s statements/.test(i.message)), 'a page without its list for a month: the rows stay in force but unconfirmed, so their notices are 7, and a warning per row says since when', k4i.map((i: any) => i.message));
ok(k4i.filter((i: any) => /has not been confirmed/.test(i.message)).length === 2 && k4i.filter((i: any) => /has not been confirmed/.test(i.message)).every((i: any) => !/\b\d+ days?\b/.test(i.message)), 'one such warning per row, naming a date, never a count of days (each is recorded once)');
// WHO answers If-Modified-Since with 304 (checked live on 2 Dec 2026): the page is asked with the
// reading's Last-Modified, downloaded only when it changed, and a 304 confirms the reading as of now.
{
  const LM1 = 'Tue, 01 Dec 2026 17:41:29 GMT', LM2 = 'Fri, 08 Jan 2027 09:00:00 GMT';
  who.committees = undefined; who.committeesModified = LM1; who.committeesAsked = [];
  const C1 = K4 + 6 * HOUR, C2 = C1 + 6 * HOUR, C3 = C2 + 6 * HOUR, C4 = C3 + 6 * HOUR;
  const c1 = await O._test.checkStatements({ now: C1, lastSuccessAt: K4, gapMs: 0 });
  const c2 = await O._test.checkStatements({ now: C2, lastSuccessAt: C1, gapMs: 0 });
  const s2 = O.emergencyStatus(C2);
  ok(c1.fresh !== false && who.committeesAsked.join('|') === `|${LM1}` && c2.fresh !== false && c2.fetchedAt === new Date(C2).toISOString() && /lists 2 ongoing committees \(unchanged: WHO answered “not modified”, nothing downloaded\)/.test(c2.detail) && s2.every((s: any) => s.state === 'in force' && s.current && s.listedAt === new Date(C2).toISOString()), 'the page is asked with its Last-Modified: unchanged, WHO answers 304, nothing is downloaded, and both rows are confirmed as of this run', { asked: who.committeesAsked, detail: c2.detail });
  // WHO changes the page (a new Last-Modified, the Bundibugyo committee gone): downloaded and read again.
  who.committees = fx('ihr-committees.html').replace(/<div class="arrowed-link"><a href="\/groups\/ihr-emergency-committee-regarding[^<]*<\/a><\/div>/, ''); who.committeesModified = LM2;
  const c3 = await O._test.checkStatements({ now: C3, lastSuccessAt: C2, gapMs: 0 });
  const s3 = O.emergencyStatus(C3);
  ok(who.committeesAsked.at(-1) === LM1 && !/unchanged/.test(c3.detail) && s3[1].state === 'to verify' && s3[1].verify === 'committees' && s3[0].current && c3.changed === true, 'a changed page (new Last-Modified) is downloaded and read: the row it no longer lists is “to verify”', { asked: who.committeesAsked, states: s3.map((s: any) => s.state) });
  // The page fails: the run rests on the last reading, so its retrieval time is that reading's.
  who.committees = null;
  const c4 = await O._test.checkStatements({ now: C4, lastSuccessAt: C3, gapMs: 0 });
  ok(who.committeesAsked.at(-1) === LM2 && c4.fresh === false && c4.fetchedAt === new Date(C3).toISOString(), 'the page fails: not fresh, and the run’s retrieval time is the last reading’s (the copy it relied on), not now', { fetchedAt: c4.fetchedAt });
  ok(!/<a\b|<div\b|arrowed-link/.test(JSON.stringify(Ch.kvGet(O._test.keys.statements, null))), 'only the committees’ names and links are kept, never the page');
}
who.committees = undefined; who.committeesModified = undefined; who.committeesAsked = undefined;

// ───────────────────────── Registry, sources, net ─────────────────────────
console.log('Registry, sources and the network gate');
const src = (id: string) => C.SOURCES.find((s: any) => s.id === id);
ok(src('who-don') && /World Health Organization/.test(src('who-don').publisher) && /title, dates, number and link are kept, never its text/.test(src('who-don').license) && /World Health Organization, Disease Outbreak News/.test(src('who-don').license) && src('who-ihr-statements'), 'both sources are registered, with WHO’s terms and the credit it asks for');
const curated = fs.readFileSync(path.resolve('server/data/curated.ts'), 'utf8').split('\n');
const gi = curated.findIndex((l) => l.includes("{ id: 'gdacs',"));
ok(curated[gi + 1].includes("{ id: 'who-don',") && curated[gi + 2].includes("{ id: 'who-ihr-statements',"), 'the rows sit right after GDACS’s');
const haz = F.FUNCTIONS.find((f: any) => f.code === 'HAZ');
ok(/disease outbreak notices WHO publishes/.test(haz.about) && /WHO notices naming it in the last year/.test(haz.about), 'HAZ’s description mentions WHO’s outbreak notices', haz.about);
ok(/'www\.who\.int': \{ concurrency: 2, minGapMs: 500 \}/.test(fs.readFileSync(path.resolve('server/net.ts'), 'utf8')), 'www.who.int is asked politely: two requests at a time, half a second apart');
ok(Ch.CHANGE_KINDS.outbreak?.label === 'Disease outbreak notices', 'the change kind “outbreak” is registered, so alert rules can name it');
const srcOutbreaks = fs.readFileSync(path.resolve('server/outbreaks.ts'), 'utf8') + fs.readFileSync(path.resolve('server/outbreakParse.ts'), 'utf8');
ok(!/\bset(Interval|Timeout)\s*\(/.test(srcOutbreaks) && /registerJob\(\{\s*id: 'who-don'/.test(srcOutbreaks) && /registerJob\(\{\s*id: 'who-emergencies'/.test(srcOutbreaks), 'no timer of its own: both are jobs of the scheduler');
ok(G.byIso3.has('REU') && G.byIso3.has('MYT') && G.byIso3.has('GUF'), 'the territories WHO names are places the knowledge web knows');

server.close();
globalThis.fetch = offline;
console.log(failures ? `\n${failures} check(s) failed` : '\nAll outbreak checks passed');
process.exit(failures ? 1 : 0);
