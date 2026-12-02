// WHO Disease Outbreak News: reading WHO's list, the disease and the places each notice's title
// names, the terminal's grouping of diseases, and the rules for what is listed, mapped and announced.
// Pure functions (the country resolver is handed in), tested by scripts/check-outbreaks.mts; the job,
// the map layer and the routes are in server/outbreaks.ts.
//
// Only the title, WHO's dates, its notice number and the link are kept. The summary, assessment,
// advice and the other texts of a notice are WHO's copyright: the request does not even ask for them.

export type Resolve = (name: string) => string | undefined;

/** One row of WHO's API, with only the fields the request selects. */
export interface DonRow {
  Id?: string | null; DonId?: string | null; UrlName?: string | null; Title?: string | null;
  /** The title WHO's page shows instead of Title when UseOverrideTitle is set (sometimes the only one
   *  naming the place: 2024-DON506's Title is "Middle East Respiratory Syndrome Coronavirus", its page
   *  reads "… - Kingdom of Saudi Arabia"). */
  OverrideTitle?: string | null; UseOverrideTitle?: boolean | null;
  PublicationDate?: string | null; PublicationDateAndTime?: string | null; LastModified?: string | null;
}
/** The title WHO's page shows: its override title when WHO set one, else its title. */
export const shownTitle = (r: Pick<DonRow, 'Title' | 'OverrideTitle' | 'UseOverrideTitle'> | null | undefined) =>
  (r?.UseOverrideTitle === true && typeof r.OverrideTitle === 'string' && r.OverrideTitle.trim() ? r.OverrideTitle : typeof r?.Title === 'string' ? r.Title : '');
export type Scope = 'countries' | 'region' | 'global' | 'multi-country' | 'none';
export interface TitleParse {
  /** What the notice is about: the title before the place (or the whole title when it names none). */
  disease: string;
  /** Places as WHO wrote them. */
  places: string[];
  /** ISO3 codes of the places that are countries or territories, in the order named. */
  countries: string[];
  /** Regions, "Global situation", "Multi-country" and the like, as written. */
  regions: string[];
  /** Places that matched no country and no region: shown as written, never guessed. */
  unresolved: string[];
  /** countries: listed under them; region / global / multi-country: under none, and said so; none: no place named. */
  scope: Scope;
}
export type FamilyKey = 'vhf' | 'polio' | 'mpox' | 'cholera' | 'corona' | 'influenza' | 'insect' | 'other';
export interface Notice extends TitleParse {
  /** WHO's id for the item (a GUID). */
  id: string;
  /** WHO's notice number ("2026-DON629") when it gives one. */
  donId?: string;
  /** The change key: who-don:<notice number>, or who-don:<WHO's id> for a notice without a usable number. */
  key: string;
  title: string;
  /** The date WHO shows on the notice (its PublicationDateAndTime). */
  date: string;
  /** When the item went up in WHO's system (its PublicationDate; later for a re-published old notice). */
  published: string;
  modified?: string;
  url: string;
  family: FamilyKey;
}

const DAY = 86400_000;
export const DON_API = 'https://www.who.int/api/news/diseaseoutbreaknews';
export const DON_PAGE = 'https://www.who.int/emergencies/disease-outbreak-news';
export const NEWS_API = 'https://www.who.int/api/news/newsitems';
/** The fields asked for: never Summary, Assessment, Advice, Overview, Epidemiology or Response. */
export const DON_FIELDS = 'Id,DonId,UrlName,Title,OverrideTitle,UseOverrideTitle,PublicationDate,PublicationDateAndTime,LastModified';
export const PAGE_SIZE = 100; // WHO refuses $top above 100
/** WHO's list of notices dated on or after `since`, newest first, one page. */
export const listUrl = (since: string, skip = 0) => `${DON_API}?$select=${DON_FIELDS}&$filter=PublicationDateAndTime%20ge%20${since}&$orderby=PublicationDateAndTime%20desc&$top=${PAGE_SIZE}&$skip=${skip}&$count=true`;
/** WHO's own "last edited" check: how many notices there are, and the one edited last (under 1 KB). */
export const probeUrl = () => `${DON_API}?$select=Id,LastModified&$orderby=LastModified%20desc&$top=1&$count=true`;
/** WHO's news items (titles, dates and links only) dated on or after `since`, newest first. */
export const newsUrl = (since: string, skip = 0) => `${NEWS_API}?$select=Id,Title,PublicationDateAndTime,ItemDefaultUrl,NewsType&$filter=PublicationDateAndTime%20ge%20${since}&$orderby=PublicationDateAndTime%20desc&$top=${PAGE_SIZE}&$skip=${skip}`;
export const noticeUrl = (urlName?: string | null) => (urlName ? `${DON_PAGE}/item/${encodeURIComponent(urlName).replace(/%28/g, '(').replace(/%29/g, ')')}` : DON_PAGE);
/** A news item's page on WHO's site, from its ItemDefaultUrl ("/27-11-2026-who-issues-…"). */
export const newsPage = (path: string) => `https://www.who.int/news/item${path.startsWith('/') ? '' : '/'}${path}`;

const isoOf = (s?: string | null) => { if (!s) return undefined; const t = Date.parse(s); return Number.isFinite(t) && t > Date.UTC(1990, 0, 1) ? new Date(t).toISOString() : undefined; };
const tidy = (s: string) => s.replace(/[   ]/g, ' ').replace(/[’‘`´]/g, '\'').replace(/\s+/g, ' ').trim();

// ───────────────────────── Places ─────────────────────────
/** WHO's way of writing places the knowledge web's name index does not know. */
const PLACE_FIX: Record<string, string> = {
  'la reunion': 'REU', 'reunion island': 'REU',
  'occupied palestinian territory': 'PSE', 'occupied palestinian territories': 'PSE',
  'hong kong sar': 'HKG', 'hong kong special administrative region': 'HKG', 'hong kong special administrative region of china': 'HKG',
  'macao sar': 'MAC', 'macau sar': 'MAC', 'macao special administrative region': 'MAC', 'macao special administrative region of china': 'MAC',
  // Never "Ireland" by dropping "Northern": it is part of the United Kingdom.
  'northern ireland': 'GBR',
};
const keyOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const COMPASS = /^(?:north|south|east|west|central|northern|southern|eastern|western|north-?eastern|north-?western|south-?eastern|south-?western)\s+(.+)$/i;
/** A place to a country or territory (ISO3): WHO's own spellings first, then the name index, then a
 *  part of a country ("Northern China"). */
export function resolvePlace(name: string, resolve: Resolve): string | undefined {
  const n = name.replace(/^(?:in\s+)?(?:the\s+)/i, '').replace(/^in\s+/i, '').trim();
  if (!n) return undefined;
  const fixed = PLACE_FIX[keyOf(n)];
  if (fixed) return fixed;
  const iso = resolve(n);
  if (iso) return iso;
  const part = COMPASS.exec(n);
  return part ? resolve(part[1]) : undefined;
}

const GLOBAL = /^(?:global(?:\s+(?:situation|update|overview))?|worldwide|world|multiple regions)$/i;
// "Multi-country", "Multi-locations", "Multi-country with a focus on countries experiencing current
// surges": nothing else may follow (not "Multi-country monkeypox outbreak in non-…").
const MULTI = /^(?:multi[- ]?(?:country|countries|locations?|regional)|multiple countries)(?:\s+with\s.*)?$/i;
/** A region is written in these words only ("WHO African Region", "East, West and Central Africa
 *  region", "French Territories of the Americas", "the Northern Hemisphere"), with at least one that
 *  names a region: so a disease that mentions a region ("Middle East respiratory syndrome") never reads
 *  as a place. */
const REGION_WORDS = new Set(('who region regions of the and africa african americas america european europe asia asian pacific western eastern southern northern central east west '
  + 'south north mediterranean hemisphere caribbean middle territories territory french latin sub saharan afro amro paho emro euro searo wpro').split(' '));
const REGION_NAMING = /\b(?:regions?|africa|african|americas|europe|european|asia|asian|pacific|mediterranean|hemisphere|caribbean|middle east|afro|amro|paho|emro|euro|searo|wpro|territories)\b/i;
/** A region, "Global situation" or "Multi-country" (said of a place part that is no country). */
export function regionKind(s: string): 'global' | 'multi-country' | 'region' | undefined {
  const n = tidy(s).replace(/^(?:in\s+)?(?:the\s+)/i, '').replace(/^in\s+/i, '').trim();
  if (!n) return undefined;
  if (GLOBAL.test(n)) return 'global';
  if (MULTI.test(n)) return 'multi-country';
  const words = n.toLowerCase().replace(/[,]/g, ' ').split(/[\s-]+/).filter(Boolean);
  return REGION_NAMING.test(n) && words.length <= 9 && words.every((w) => REGION_WORDS.has(w)) ? 'region' : undefined;
}

/** The place part of a title, made ready to split: "(ex-China)" names China too, WHO's long name for
 *  Palestine loses its ", including east Jerusalem", and other parentheses go ("Iran (Islamic Republic
 *  of)", "African Region (AFRO)", Kosovo's nested one). */
function cleanPlaces(text: string) {
  let t = tidy(text).replace(/\(\s*ex[- ]\s*([^()]+?)\s*\)/gi, ', $1').replace(/\s+ex[- ](?=[A-Z])/g, ', ').replace(/,?\s*including east jerusalem/gi, '');
  for (let i = 0; i < 4 && /\([^()]*\)/.test(t); i++) t = t.replace(/\s*\([^()]*\)/g, '');
  return t.replace(/[\s.;:]+$/, '').replace(/^[\s,;:]+/, '').trim();
}
interface Places { places: string[]; countries: string[]; regions: string[]; unresolved: string[] }
/** "Democratic Republic of the Congo, Kenya and Nigeria" → three countries. Names that contain "and"
 *  ("Bosnia and Herzegovina", "United Kingdom of Great Britain and Northern Ireland") are kept whole:
 *  at each place the longest run of pieces that names a country wins. */
export function parsePlaces(text: string, resolve: Resolve): Places {
  const t = cleanPlaces(text);
  const out: Places = { places: [], countries: [], regions: [], unresolved: [] };
  if (!t) return out;
  const bits = t.split(/(\s*,\s*and\s+|\s*,\s*|\s+and\s+|\s*&\s*)/);
  const toks = bits.filter((_, i) => i % 2 === 0); const seps = bits.filter((_, i) => i % 2 === 1);
  const join = (i: number, j: number) => { let s = toks[i]; for (let k = i; k < j; k++) s += seps[k] + toks[k + 1]; return s.trim(); };
  for (let i = 0; i < toks.length;) {
    if (!toks[i].trim()) { i++; continue; }
    let took = false;
    for (let j = toks.length - 1; j >= i; j--) {
      const s = join(i, j); const iso = resolvePlace(s, resolve);
      if (iso) { out.places.push(s); if (!out.countries.includes(iso)) out.countries.push(iso); i = j + 1; took = true; break; }
    }
    if (took) continue;
    const s = toks[i].trim().replace(/^in\s+/i, '');
    out.places.push(s);
    if (regionKind(s)) out.regions.push(s); else out.unresolved.push(s);
    i++;
  }
  // "East, West and Central Africa": no country, and the whole names a region: one region.
  if (!out.countries.length && out.unresolved.length && regionKind(t)) return { places: [t], countries: [], regions: [t], unresolved: [] };
  return out;
}

const scopeOf = (p: Places): Scope => (p.countries.length ? 'countries' : p.regions.some((r) => regionKind(r) === 'global') ? 'global' : p.regions.some((r) => regionKind(r) === 'multi-country') ? 'multi-country' : p.regions.length ? 'region' : 'none');
const complete = (p: Places) => !p.unresolved.length && (p.countries.length > 0 || p.regions.length > 0);

/** The disease and the places a title names. WHO separates them with a dash (spaced or not, en dash,
 *  even a katakana bar), a comma, or writes the place first ("Multi-Country – Acute, severe hepatitis…").
 *  The first place where the rest of the title reads as a list of places wins, so a dash inside a
 *  disease ("Crimean-Congo", "SARS-CoV-2") or a country ("Timor-Leste") never splits it wrongly. A
 *  place that matches nothing is kept as written, never guessed. */
export function parseTitle(raw: string, resolve: Resolve): TitleParse {
  // A trailing "– update", ": Update" or "- update 4" (WHO's style before 2020) names no place.
  const title = tidy(raw).replace(/[\s.]+$/, '').replace(/\s*[-–—:,]\s*(?:situation\s+)?update(?:\s+\d+)?$/i, '');
  const seps = [...title.matchAll(/\s*[-–—‐‑−ｰ]\s*|,\s+/g)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, spaced: /\s/.test(m[0]) || /ｰ/.test(m[0]), dash: !m[0].includes(',') }));
  const result = (disease: string, p: Places): TitleParse => ({ disease: tidy(disease).replace(/[\s,:;–—-]+$/, ''), ...p, scope: scopeOf(p) });
  // 1. The first separator after which everything is places.
  for (const s of seps) {
    const left = title.slice(0, s.at).trim(); const right = title.slice(s.end).trim();
    if (!left || !right) continue;
    const p = parsePlaces(right, resolve);
    if (complete(p)) return result(left, p);
  }
  // 2. The place first: "Multi-Country – Acute, severe hepatitis of unknown origin in children".
  for (const s of seps) {
    const left = title.slice(0, s.at).trim(); const right = title.slice(s.end).trim();
    if (left && right && s.dash && s.spaced && regionKind(left)) return result(right, { places: [left], countries: [], regions: [left], unresolved: [] });
  }
  // 3. No dash before the place: "… beyond the historical areas of transmission in the Region of the Americas".
  for (const m of title.matchAll(/\s+in\s+/g)) {
    const left = title.slice(0, m.index!).trim(); const right = title.slice(m.index! + m[0].length).trim();
    const p = parsePlaces(right, resolve);
    if (left && complete(p)) return result(left, p);
  }
  // 4. A spaced dash whose place part only partly matches: the countries found, the rest as written.
  const spaced = seps.filter((s) => s.dash && s.spaced);
  for (const s of spaced) {
    const left = title.slice(0, s.at).trim(); const right = title.slice(s.end).trim();
    if (!left || !right) continue;
    const p = parsePlaces(right, resolve);
    if (p.countries.length) return result(left, p);
  }
  // 5. A place nothing matches: kept as written after the last spaced dash, listed under no country.
  const last = spaced.at(-1);
  if (last) {
    const left = title.slice(0, last.at).trim(); const right = cleanPlaces(title.slice(last.end));
    if (left && right && right.split(/\s+/).length <= 8) return result(left, { places: [right], countries: [], regions: [], unresolved: [right] });
  }
  // 6. No place named ("Rabies", "Avian Influenza A(H9N2)"), or "Multi-country monkeypox outbreak: situation update".
  const lead = /^(multi[- ]?country|multi[- ]?countries)\b/i.exec(title);
  return result(title, lead ? { places: [], countries: [], regions: [lead[1]], unresolved: [] } : { places: [], countries: [], regions: [], unresolved: [] });
}

// ───────────────────────── Diseases: the terminal's grouping ─────────────────────────
/** The terminal's own grouping of diseases, for the map's colours and the page's filter (WHO does not
 *  group its notices). The first that matches wins. */
export const FAMILIES: { key: FamilyKey; label: string; hint: string; test: RegExp }[] = [
  { key: 'polio', label: 'Polio', hint: 'wild and vaccine-derived poliovirus', test: /polio|\b(?:c?vdpv\d?|wpv\d?)\b/i },
  { key: 'mpox', label: 'Mpox', hint: 'mpox (formerly monkeypox)', test: /\b(?:mpox|monkeypox)\b/i },
  { key: 'cholera', label: 'Cholera', hint: 'cholera', test: /\bcholera\b/i },
  { key: 'corona', label: 'Coronaviruses (MERS, COVID-19)', hint: 'MERS, COVID-19 and other coronaviruses', test: /\b(?:mers(?:-cov)?|coronavirus|sars-cov-2|covid-19|covid)\b/i },
  { key: 'influenza', label: 'Influenza', hint: 'avian, variant and seasonal influenza', test: /\binfluenza\b|\bh\d{1,2}n\d{1,2}\b|\bavian flu\b/i },
  { key: 'insect', label: 'Dengue and other insect-borne', hint: 'spread by mosquitoes or biting midges: dengue, chikungunya, Zika, yellow fever, West Nile, Oropouche, malaria and others', test: /\b(?:dengue|chikungunya|zika|yellow fever|west nile|japanese encephalitis|rift valley|mayaro|oropouche|equine encephalitis|malaria|shamonda|usutu)\b/i },
  { key: 'vhf', label: 'Ebola and other haemorrhagic fevers', hint: 'Ebola, Marburg, Sudan virus, Lassa, Crimean-Congo and other viral haemorrhagic fevers', test: /\b(?:ebola|ebolavirus|marburg|sudan virus|bundibugyo|lassa|crimean[- ]congo|chapare|machupo|haemorrhagic fever|hemorrhagic fever)\b/i },
  { key: 'other', label: 'Other diseases', hint: 'measles, diphtheria, meningitis, Nipah, anthrax, hepatitis, plague and everything else', test: /[\s\S]*/ },
];
export const familyOf = (disease: string): FamilyKey => FAMILIES.find((f) => f.test.test(disease))!.key;
export const familyLabel = (k: string) => FAMILIES.find((f) => f.key === k)?.label ?? k;

// ───────────────────────── Notices ─────────────────────────
const NUMBERED = /^\d{4}-DON\d+$/;
/** The notices of WHO's rows, newest first (by the date WHO shows, then the one that went up later),
 *  each with the title WHO's page shows (shownTitle).
 *  Rows without an id, a title or a date are skipped and counted. Keys: who-don:<notice number>;
 *  WHO has given one number to two notices (2022-DON398, 2020-DON281), so the later of two gets
 *  who-don:<number>:<its id>; a notice without a usable number, who-don:<its id>. */
export function parseRows(rows: DonRow[] | unknown, resolve: Resolve): { notices: Notice[]; skipped: number } {
  const list = Array.isArray(rows) ? (rows as DonRow[]) : [];
  const out: Notice[] = []; let skipped = 0; const seenIds = new Set<string>();
  for (const r of list) {
    const id = typeof r?.Id === 'string' ? r.Id.trim() : '';
    const title = tidy(shownTitle(r));
    const date = isoOf(r?.PublicationDateAndTime) ?? isoOf(r?.PublicationDate);
    if (!id || !title || !date || seenIds.has(id)) { skipped++; continue; }
    seenIds.add(id);
    const p = parseTitle(title, resolve);
    const donId = typeof r.DonId === 'string' && r.DonId.trim() && r.DonId.trim() !== '0' ? r.DonId.trim() : undefined;
    out.push({ ...p, id, donId, key: '', title, date, published: isoOf(r.PublicationDate) ?? date, modified: isoOf(r.LastModified), url: noticeUrl(r.UrlName), family: familyOf(p.disease || title) });
  }
  out.sort((a, b) => b.date.localeCompare(a.date) || b.published.localeCompare(a.published) || a.id.localeCompare(b.id));
  // The earliest notice with a number keeps the plain key, whenever a later one reuses the number.
  const first = new Map<string, Notice>();
  for (const n of [...out].reverse()) if (n.donId && NUMBERED.test(n.donId) && !first.has(n.donId)) first.set(n.donId, n);
  for (const n of out) n.key = n.donId && NUMBERED.test(n.donId) ? (first.get(n.donId) === n ? `who-don:${n.donId}` : `who-don:${n.donId}:${n.id.slice(0, 8)}`) : `who-don:${n.id}`;
  return { notices: out, skipped };
}

/** Dated within the last `days` days (a notice WHO dates a few hours ahead counts as today's). */
export const within = (n: Pick<Notice, 'date'>, now: number, days: number) => { const t = Date.parse(n.date); return t >= now - days * DAY && t <= now + DAY; };
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The places in words: "Democratic Republic of the Congo, Kenya and Nigeria", or what a notice about a
 *  region names ("WHO African Region"), or that it names no place. */
export function placeText(n: TitleParse) {
  const list = n.places.length ? n.places : n.regions;
  if (!list.length) return 'no place named';
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}
/** Why a notice is listed under no country, in words. */
export function scopeText(n: TitleParse) {
  if (n.scope === 'countries') return n.unresolved.length ? `Also names ${n.unresolved.join(', ')}, which the terminal does not recognise as a country.` : '';
  if (n.scope === 'global') return 'A notice about the global situation: listed under no country.';
  if (n.scope === 'multi-country') return 'A notice about several countries that its title does not name: listed under no country.';
  if (n.scope === 'region') return `A notice about a region (${n.regions.join(', ')}): listed under no country.`;
  return n.unresolved.length ? `Names ${n.unresolved.join(', ')}, which the terminal does not recognise as a country: listed under no country.` : 'Its title names no place: listed under no country.';
}

/** The notices naming a country within the last `days` days, newest first. */
export const forCountry = (notices: Notice[], iso: string, now: number, days: number) => notices.filter((n) => n.countries.includes(iso) && within(n, now, days));

/** The map: each country named in a notice of the last `days` days, by the family of its notices
 *  ("several" when they differ), with the notices in the detail line. */
export function layerValues(notices: Notice[], now: number, days: number) {
  const recent = notices.filter((n) => within(n, now, days));
  const byIso = new Map<string, Notice[]>();
  for (const n of recent) for (const iso of n.countries) (byIso.get(iso) || byIso.set(iso, []).get(iso)!).push(n);
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  for (const [iso, list] of byIso) {
    const fams = new Set(list.map((n) => n.family));
    values[iso] = fams.size === 1 ? list[0].family : 'several';
    const shown = list.slice(0, 3).map((n) => `${n.disease || n.title} (${fmtDay(n.date)})`);
    detail[iso] = [...shown, list.length > 3 ? `and ${list.length - 3} more notice${list.length - 3 === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') + (fams.size > 1 ? ` · families: ${[...fams].map(familyLabel).join(', ')}` : '');
  }
  return { values, detail, recent, unplaced: recent.filter((n) => !n.countries.length) };
}

// ───────────────────────── Emergencies of international concern ─────────────────────────
export type Verdict = 'continues' | 'ended' | 'unclear';
const PHEIC = '(?:a\\s+)?(?:public health emergency of international concern|PHEIC)';
const GOES_ON = `continues? to (?:constitute|meet the criteria (?:of|for))\\s+${PHEIC}`;
const ENDS = `no longer (?:constitutes?|meets? the criteria (?:of|for))\\s+${PHEIC}`;
/** What a WHO statement says about an emergency, from its page: the Director-General's determination
 *  ("determined that … continues to constitute a PHEIC" or "… no longer constitutes …") when there is
 *  one, else the same words anywhere but in "whether … continues to …". Only this verdict is kept,
 *  never the text. */
export function statementVerdict(html: string): Verdict {
  const text = tidy(String(html || '').replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|&#8217;/g, '\''));
  const decide = (goes: number, ends: number): Verdict | undefined => (goes && !ends ? 'continues' : ends && !goes ? 'ended' : undefined);
  const det = [...text.matchAll(new RegExp(`determined that [^.]{0,240}?(?:(${GOES_ON})|(${ENDS}))`, 'gi'))];
  const byDet = decide(det.filter((m) => m[1]).length, det.filter((m) => m[2]).length);
  if (byDet) return byDet;
  const plain = (re: string) => [...text.matchAll(new RegExp(re, 'gi'))].filter((m) => !/whether\s[^.]{0,80}$/i.test(text.slice(Math.max(0, m.index! - 90), m.index!))).length;
  return decide(plain(GOES_ON), plain(ENDS)) ?? 'unclear';
}
/** A WHO news title about an Emergency Committee or an emergency of international concern. */
export const EMERGENCY_TITLE = /emergency committee|public health emergency of international concern|\bPHEIC\b|temporary recommendations/i;
/** A title that declares a new emergency of international concern. */
export const DECLARATION_TITLE = /(?:determined|declares?|declared)\b[^.]*\b(?:public health emergency of international concern|PHEIC)\b|\b(?:public health emergency of international concern|PHEIC)\b[^.]*\b(?:determined|declared)\b/i;
/** Countries a declaration's title names ("… in the Democratic Republic of the Congo and Uganda determined a …"). */
export function declarationCountries(title: string, resolve: Resolve): string[] {
  const m = /\bin\s+(?:the\s+)?(.+?)\s+(?:determined|declared|is a|constitutes)\b/i.exec(tidy(title));
  if (!m) return [];
  const p = parsePlaces(m[1].replace(/\s+\d{4}$/, ''), resolve);
  return p.unresolved.length ? [] : p.countries;
}

/** WHO's page of IHR Emergency Committees: under "Ongoing emergency committees" it lists one link per
 *  committee still sitting (one sits for as long as its emergency is in force), then "Previous
 *  emergency committees". */
export const COMMITTEES_PAGE = 'https://www.who.int/teams/ihr/ihr-emergency-committees';
export interface Committee { name: string; url: string }
const unescapeHtml = (s: string) => s.replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|&#8217;|&#39;|&apos;/g, '\'').replace(/&quot;/g, '"').replace(/&ndash;/g, '–');
/** The committees WHO lists as ongoing: each link between the "Ongoing emergency committees" heading
 *  and the next heading, as WHO names it, with its address. Undefined when the page has no such
 *  heading (another page, or WHO changed it: never read as "none ongoing"); [] when the section is
 *  there and lists none. Only names and links are kept. */
export function ongoingCommittees(html: string): Committee[] | undefined {
  const t = String(html || '');
  const head = /<h[1-6][^>]*>\s*Ongoing (?:IHR )?emergency committees\s*<\/h[1-6]>/i.exec(t);
  if (!head) return undefined;
  const after = t.slice(head.index + head[0].length);
  const next = after.search(/<h[1-6][\s>]/i);
  const section = next < 0 ? after : after.slice(0, next);
  const out: Committee[] = [];
  for (const m of section.matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const name = tidy(unescapeHtml(m[2].replace(/<[^>]+>/g, ' ')));
    let u: URL;
    try { u = new URL(unescapeHtml(m[1]), 'https://www.who.int'); } catch { continue; }
    // Only web links: the pages show these as links, and a javascript: or mailto: address is never one.
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const url = u.href;
    if (name && !out.some((c) => c.url === url)) out.push({ name, url });
  }
  return out;
}
/** The same committee: the same address on WHO's site (case, a trailing slash and a query aside) or
 *  the same name. */
export function sameCommittee(a: Committee, b: Committee) {
  const path = (u: string) => { try { return new URL(u).pathname.replace(/\/+$/, '').toLowerCase(); } catch { return u.toLowerCase(); } };
  const name = (n: string) => keyOf(n);
  return path(a.url) === path(b.url) || name(a.name) === name(b.name);
}
