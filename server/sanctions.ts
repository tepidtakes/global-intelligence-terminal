// Sanctions from the four official consolidated lists:
//   US — OFAC Specially Designated Nationals (SDN.CSV + ADD.CSV + ALT.CSV), public domain
//   UN — Security Council consolidated list (XML)
//   EU — consolidated list of financial sanctions (FSF CSV)
//   UK — UK Sanctions List (FCDO CSV). It has one source: the older OFSI consolidated list
//        (ofsistorage ConList.csv) answers 409 "Public access is not permitted".
// The job 'sanctions' asks every hour whether each list changed, with a request of a few hundred bytes
// (OFAC: where its publication redirects, and Last-Modified; EU: Last-Modified, as its server ignores
// conditional requests; UK: the ETag; UN: the ETag of the file its address redirects to), and
// downloads a list (2 to 50 MB) only when it changed. Each new publication is compared with the one
// before: entries that are new are designations, entries absent from two publications in a row are
// removals, both recorded as changes per list and country. A publication under 90% of the last one's
// size is refused (the last good copy stays, labelled) until the next publication confirms it; one in
// which more than 20% of the entries are new (identifiers renumbered) is taken as a new baseline,
// recorded once as a "data" change instead of thousands of designations.
// Every listing is tied to countries by nationality, citizenship and address. A programme named
// after a country (US "IRAN", EU "RUS", UK "Russia", UN "DPRK") counts as a programme targeting
// that country; everything else counts as individual listings connected to it.
// Graph people and companies are flagged only on an exact full-name match, shown as "possible match".
import { publishRun } from './live.js';
import { cached, fetchText, headInfo, NOT_MODIFIED, type Conditional, type NotModified } from './cache.js';
import { countryIdByName, getEntity, listByType, normName, byIso3 } from './graph.js';
import { recordChange, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { USER_AGENT } from './config.js';
import { runConnector } from './web/connectors.js';
import { registerJob, type JobContext } from './schedule.js';
import { registerAuditCheck, CATEGORY_LABEL, type Issue } from './consistency.js';

export type ListId = 'US' | 'UN' | 'EU' | 'UK';
export const LIST_IDS: ListId[] = ['US', 'EU', 'UK', 'UN'];
const OFAC_API = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/';
const UN_XML = 'https://scsanctions.un.org/resources/xml/en/consolidated.xml';
export const LISTS: Record<ListId, { name: string; authority: string; short: string; sourceId: string; urls: string[]; search: string; imposer: string }> = {
  US: { name: 'OFAC Specially Designated Nationals list', authority: 'United States (Treasury, OFAC)', short: 'US (OFAC)', sourceId: 'ofac-sdn', imposer: 'country:USA',
    urls: [OFAC_API, 'https://www.treasury.gov/ofac/downloads/'], search: 'https://sanctionssearch.ofac.treas.gov/' },
  UN: { name: 'UN Security Council Consolidated List', authority: 'United Nations Security Council', short: 'UN Security Council', sourceId: 'un-consolidated', imposer: 'igo:un',
    urls: [UN_XML], search: 'https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list' },
  EU: { name: 'Consolidated list of persons, groups and entities subject to EU financial sanctions', authority: 'European Union', short: 'EU', sourceId: 'eu-fsf', imposer: 'igo:eu',
    urls: ['https://webgate.ec.europa.eu/fsd/fsf/public/files/csvFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw'], search: 'https://www.sanctionsmap.eu/' },
  UK: { name: 'UK Sanctions List', authority: 'United Kingdom (FCDO / HM Treasury)', short: 'UK', sourceId: 'uk-sanctions', imposer: 'country:GBR',
    urls: ['https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv'], search: 'https://www.gov.uk/government/publications/the-uk-sanctions-list' },
};
export const SANCTIONS_SOURCE_IDS = [...LIST_IDS.map((l) => LISTS[l].sourceId), 'federal-register', 'census-trade'];
/** Which list an imposing country or organisation runs. */
export const LIST_OF_IMPOSER: Record<string, ListId> = Object.fromEntries(LIST_IDS.map((l) => [LISTS[l].imposer, l]));

export interface Listing { list: ListId; id: string; name: string; aliases: string[]; type: 'individual' | 'entity' | 'vessel' | 'aircraft' | 'other'; programs: string[]; countries: string[]; listedOn?: string; }

// ───────────────────────── CSV (any delimiter, quoted fields) ─────────────────────────
export function parseDelimited(text: string, delim = ','): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== '' && c !== '\u001a'));
}
const clean = (s?: string) => { const v = (s || '').replace(/^﻿/, '').trim(); return v === '-0-' ? '' : v; };

// ───────────────────────── Country names ─────────────────────────
// Names used by the lists (and by the US Census) that the country matcher would not recognise.
const EXTRA_COUNTRY: Record<string, string> = {
  DPRK: 'PRK', 'NORTH KOREA': 'PRK', "DEMOCRATIC PEOPLE'S REPUBLIC OF KOREA": 'PRK', 'KOREA, NORTH': 'PRK', 'KOREA, SOUTH': 'KOR', 'REPUBLIC OF KOREA': 'KOR', BURMA: 'MMR',
  DRC: 'COD', DRCONGO: 'COD', 'DEMOCRATIC REPUBLIC OF THE CONGO': 'COD', 'CONGO, DEMOCRATIC REPUBLIC OF THE': 'COD', 'CONGO (KINSHASA)': 'COD', 'CONGO, REPUBLIC OF THE': 'COG', 'CONGO (BRAZZAVILLE)': 'COG',
  CAR: 'CAF', 'CENTRAL AFRICAN REPUBLIC': 'CAF', TALIBAN: 'AFG', 'IRAN (NUCLEAR)': 'IRN', 'RUSSIA (SECTORAL)': 'RUS', 'REPUBLIC OF GUINEA': 'GIN', 'GUINEA-BISSAU': 'GNB', 'SOUTH SUDAN': 'SSD',
  'IRAN, ISLAMIC REPUBLIC OF': 'IRN', 'RUSSIAN FEDERATION': 'RUS', 'SYRIAN ARAB REPUBLIC': 'SYR', 'VENEZUELA, BOLIVARIAN REPUBLIC OF': 'VEN', TURKIYE: 'TUR', 'TÜRKIYE': 'TUR', 'HONG KONG': 'HKG', PALESTINIAN: 'PSE',
  'WEST BANK ADMINISTERED BY ISRAEL': 'PSE', 'GAZA STRIP ADMINISTERED BY ISRAEL': 'PSE', 'WEST BANK': 'PSE', GAZA: 'PSE', MACEDONIA: 'MKD', MICRONESIA: 'FSM', SWAZILAND: 'SWZ', 'IVORY COAST': 'CIV', "COTE D'IVOIRE": 'CIV',
  'CZECH REPUBLIC': 'CZE', 'CAPE VERDE': 'CPV', 'EAST TIMOR': 'TLS', 'VATICAN CITY': 'VAT', 'HOLY SEE': 'VAT', 'UNITED STATES OF AMERICA': 'USA', USSR: 'RUS', 'MOLDOVA, REPUBLIC OF': 'MDA', 'LAO PEOPLE\'S DEMOCRATIC REPUBLIC': 'LAO',
  'TANZANIA, UNITED REPUBLIC OF': 'TZA', 'BOLIVIA (PLURINATIONAL STATE OF)': 'BOL', 'VIET NAM': 'VNM', 'BRUNEI DARUSSALAM': 'BRN', 'KYRGYZ REPUBLIC': 'KGZ', 'SLOVAK REPUBLIC': 'SVK', 'TAIWAN, PROVINCE OF CHINA': 'TWN',
  // Seen in the lists' own files on 30 Nov 2026 (the audit names any others it meets).
  'OCCUPIED PALESTINIAN TERRITORIES': 'PSE', 'PALESTINIAN TERRITORY, OCCUPIED': 'PSE', 'BOSNIA AND HERZEGOWINA': 'BIH', 'CONGO, DEMOCRATIC REPUBLIC OF (WAS ZAIRE)': 'COD', 'CHINA, HONG KONG SPECIAL ADMINISTRATIVE REGION': 'HKG',
};
/** Values a list writes where it has no country ("00", "UNKNOWN", "na"): not a name to match. */
const NO_COUNTRY = /^(?:0+|-+|unknown|n\/?a|none|stateless)$/i;
let iso2Map: Map<string, string> | null = null;
const iso3OfIso2 = (iso2: string) => {
  if (!iso2Map) { iso2Map = new Map(); for (const [iso3, id] of byIso3) { const i2 = getEntity(id)?.iso2; if (i2) iso2Map.set(i2.toUpperCase(), iso3); } }
  return iso2Map.get(iso2.toUpperCase());
};
/** ISO3 for a country name as the lists and the US Census write it (also accepts ISO3, and ISO2 when `iso2` is set). */
export function countryIso(name?: string, iso2 = false): string | undefined {
  if (!name) return undefined;
  const n = name.trim().replace(/\s+/g, ' '); if (!n) return undefined;
  const up = n.toUpperCase();
  if (EXTRA_COUNTRY[up]) return EXTRA_COUNTRY[up];
  if (/^[A-Z]{3}$/.test(n) && byIso3.has(n)) return n;
  if (iso2 && /^[A-Z]{2}$/.test(up)) return iso3OfIso2(up);
  const st = n.replace(/^ST\.? /i, 'Saint ');
  const id = countryIdByName(st) || countryIdByName(st.replace(/\s*\(.*\)$/, ''))
    || (/^(.+), (?:the )?(.+)$/i.test(st) ? countryIdByName(st.replace(/^(.+), (?:the )?(.+)$/i, '$2 $1')) : undefined);
  return id?.slice(8);
}
/** Country names a list uses that matched no country, with how often (the audit lists them, so a
 *  name the matcher misses is seen instead of silently dropping the connection). */
export type Misses = Map<string, number>;
const isoNoting = (name: string, miss?: Misses, iso2 = false) => {
  const n = name.trim();
  if (!n || NO_COUNTRY.test(n)) return undefined;
  // OFAC writes some places as "Region: Gaza": the place after the label is the name.
  const c = countryIso(n, iso2) || (/^region:\s*/i.test(n) ? countryIso(n.replace(/^region:\s*/i, '')) : undefined);
  if (!c && miss) miss.set(n, (miss.get(n) || 0) + 1);
  return c;
};
/** One cell can hold several countries: "(1) Iran (2) Iraq", "Russia; Ukraine". */
const splitCountries = (v: string) => v.split(/\(\d+\)|;|\|/).map((x) => x.trim().replace(/,$/, '')).filter(Boolean);

/** Country a programme targets, if it is named after one. Ukraine-related US/EU regimes target Russia. */
const PROGRAM_TARGET_OVERRIDE: Record<string, string | null> = {
  'UKRAINE-EO13660': 'RUS', 'UKRAINE-EO13661': 'RUS', 'UKRAINE-EO13662': 'RUS', 'UKRAINE-EO13685': null, 'CAATSA - RUSSIA': 'RUS', 'CAATSA-RUSSIA': 'RUS', 'RUSSIA-EO14024': 'RUS',
  'EU:UKR': 'RUS', 'EU:TAQA': null, 'EU:ISIL': null, 'EU:TERR': null, 'EU:CHEM': null, 'EU:CYB': null, 'EU:HR': null, 'EU:HYBRID': 'RUS', 'EU:EUHR': null, 'EU:MD': 'MDA', 'EU:TUR': 'TUR',
  IFSR: 'IRN', IRGC: 'IRN', IFCA: 'IRN', ISA: 'IRN', 'NS-PLC': null, 'HK-EO13936': 'CHN', 'CMIC-EO13959': 'CHN', TALIBAN: 'AFG', 'BALKANS': null, 'BALKANS-EO14033': null, 'PAARSSR-EO13894': 'TUR', 'CAATSA - IRAN': 'IRN', 'HRIT-IR': 'IRN', 'HRIT-SY': 'SYR', 'FSE-IR': 'IRN', 'FSE-SY': 'SYR', DARFUR: 'SDN', 'PEESA-EO14039': 'RUS', 'WEST BANK-EO14115': null, 'ICC-EO14203': null,
  SDGT: null, SDNT: null, SDNTK: null, GLOMAG: null, TCO: null, MAGNIT: null, 'ILLICIT-DRUGS-EO14059': null, CYBER: null, CYBER2: null, CYBER3: null, CYBER4: null, NPWMD: null, FTO: null, 'ELECTION-EO13848': null,
  'AL-QAIDA': null, 'ISIL (DA’ESH) AND AL-QAIDA': null, "ISIL (DA'ESH) AND AL-QAIDA": null, 'HOSTAGES-EO14078': null, 'GLOBAL HUMAN RIGHTS': null, 'GLOBAL ANTI-CORRUPTION': null, 'COUNTER-TERRORISM': null,
  'COUNTER-TERRORISM (INTERNATIONAL)': null, 'COUNTER-TERRORISM (DOMESTIC)': null, 'CHEMICAL WEAPONS': null, 'GLOBAL IRREGULAR MIGRATION AND TRAFFICKING IN PERSONS': null, '1518': 'IRQ', '1267': null, '1988': 'AFG',
};
export function programTarget(list: ListId, program: string): string | undefined {
  const p = program.trim(); const P = p.toUpperCase();
  if (list === 'EU' && `EU:${P}` in PROGRAM_TARGET_OVERRIDE) return PROGRAM_TARGET_OVERRIDE[`EU:${P}`] || undefined;
  if (P in PROGRAM_TARGET_OVERRIDE) return PROGRAM_TARGET_OVERRIDE[P] || undefined;
  if (list === 'EU' && /^[A-Z]{3}$/.test(p)) return byIso3.has(p) ? p : undefined;
  // "VENEZUELA-EO13850" → VENEZUELA, "Iran (Nuclear)" → Iran, "DPRK3" → DPRK; the full name is tried first ("Guinea-Bissau").
  const full = countryIso(p); if (full) return full;
  const head = p.split(/[-–(]| - /)[0].trim().replace(/\d+$/, '');
  return head.length > 2 ? countryIso(head) : undefined;
}

// ───────────────────────── Parsers ─────────────────────────
/** OFAC legacy files: sdn.csv (entries), add.csv (addresses), alt.csv (aliases); no header rows. */
export function parseOfac(sdn: string, add = '', alt = '', miss?: Misses): Listing[] {
  const addrs = new Map<string, string[]>(); const alts = new Map<string, string[]>();
  for (const r of parseDelimited(add)) { const c = isoNoting(clean(r[4]), miss); if (c) (addrs.get(r[0]) || addrs.set(r[0], []).get(r[0])!).push(c); }
  for (const r of parseDelimited(alt)) { const n = clean(r[3]); if (n) (alts.get(r[0]) || alts.set(r[0], []).get(r[0])!).push(n); }
  const out: Listing[] = [];
  for (const r of parseDelimited(sdn)) {
    const id = clean(r[0]); const name = clean(r[1]); if (!id || !name || !/^\d+$/.test(id)) continue;
    const t = clean(r[2]).toLowerCase();
    const programs = clean(r[3]).replace(/^\[|\]$/g, '').split(/\]\s*\[/).map((x) => x.trim()).filter(Boolean);
    const remarks = clean(r[11]);
    // Remarks: "...; nationality Iran; citizen Russia; Nationality of Registration Cyprus; ..."
    const nat = [...remarks.matchAll(/(?:nationality(?: of registration)?|citizen(?:ship)?)\s+([A-Za-z][A-Za-z .,'()-]+?)(?:;|\.(?:\s|$)|$)/gi)].map((m) => isoNoting(m[1], miss)).filter(Boolean) as string[];
    out.push({ list: 'US', id, name, aliases: (alts.get(id) || []).slice(0, 20), type: t === 'individual' ? 'individual' : t === 'vessel' ? 'vessel' : t === 'aircraft' ? 'aircraft' : 'entity', programs,
      countries: [...new Set([...(addrs.get(id) || []), ...nat])] });
  }
  return out;
}

const blocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
const tagAll = (block: string, tag: string) => blocks(block, tag).map((x) => x.replace(/<[^>]+>/g, '').trim()).filter(Boolean);
const tag1 = (block: string, tag: string) => tagAll(block, tag)[0];
const xmlText = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'");
/** UN consolidated list XML (<INDIVIDUAL> and <ENTITY> records). Countries: nationality and addresses. */
export function parseUn(xml: string, miss?: Misses): Listing[] {
  const out: Listing[] = [];
  for (const [kind, tag] of [['individual', 'INDIVIDUAL'], ['entity', 'ENTITY']] as const) {
    for (const b of blocks(xml, tag)) {
      const name = xmlText(['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].map((t) => tag1(b, t)).filter(Boolean).join(' '));
      const id = tag1(b, 'REFERENCE_NUMBER') || tag1(b, 'DATAID'); if (!name || !id) continue;
      const nat = blocks(b, 'NATIONALITY').flatMap((x) => tagAll(x, 'VALUE'));
      const addr = [...blocks(b, 'INDIVIDUAL_ADDRESS'), ...blocks(b, 'ENTITY_ADDRESS')].flatMap((x) => tagAll(x, 'COUNTRY'));
      const countries = [...nat, ...addr].map((x) => isoNoting(xmlText(x), miss)).filter(Boolean) as string[];
      out.push({ list: 'UN', id, name, aliases: [...blocks(b, 'INDIVIDUAL_ALIAS'), ...blocks(b, 'ENTITY_ALIAS')].map((a) => tag1(a, 'ALIAS_NAME')).filter(Boolean).map(xmlText).slice(0, 20),
        type: kind, programs: [xmlText(tag1(b, 'UN_LIST_TYPE') || 'UN')], countries: [...new Set(countries)], listedOn: tag1(b, 'LISTED_ON')?.slice(0, 10) });
    }
  }
  return out;
}

/** Header-based reader for the EU (';') and UK (',') files — one row per name or address, grouped by id. */
export function parseByHeader(text: string, list: 'EU' | 'UK', miss?: Misses): Listing[] {
  const first = text.slice(0, 4000);
  const delim = list === 'EU' ? ((first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',') : ',';
  let rows = parseDelimited(text, delim);
  // The UK files start with a "Last Updated" / "Report Date" line before the header.
  const hi = rows.findIndex((r) => r.some((c) => /^(Group ID|Entity_LogicalId|Unique ID|OFSI Group ID)$/i.test(clean(c))));
  if (hi < 0) return [];
  const h = rows[hi].map((c) => clean(c)); rows = rows.slice(hi + 1);
  const col = (...res: RegExp[]) => { for (const re of res) { const i = h.findIndex((x) => re.test(x)); if (i >= 0) return i; } return -1; };
  const idC = col(/^Unique ID$/i, /^Entity_LogicalId$/i, /^Group ID$/i, /^OFSI Group ID$/i);
  const wholeC = col(/^NameAlias_WholeName$/i, /^Full Name$/i, /^Name 6$/i, /^Name$/i);
  const partsC = h.map((x, i) => (/^Name [1-5]$/i.test(x) ? i : -1)).filter((i) => i >= 0);
  const typeC = col(/^Entity_SubjectType$/i, /^Entity_SubjectType_ClassificationCode$/i, /^Designation Type$/i, /^Group Type$/i, /^Entity Type$/i, /^Individual, Entity, Ship$/i);
  const progC = col(/^Entity_Regulation_Programme$/i, /^Regime Name$/i, /^Regime$/i);
  const dateCs = [/^Date Designated$/i, /^UK Sanctions List Date Designated$/i, /^Listed On$/i, /^Entity_DesignationDate$/i, /^Entity_Regulation_PublicationDate$/i].map((re) => h.findIndex((x) => re.test(x))).filter((i) => i >= 0);
  const primaryC = col(/^Name type$/i, /^Alias Type$/i);
  // Nationality, citizenship and address only (not place of birth, passports or a ship's flag).
  const ctryC = h.map((x, i) => (/^(Address|Citizenship)_Country(Iso2Code|Description)$/i.test(x) || /^(Country|Address Country|Nationality|Nationality\(ies\)|Nationality\(\/ies\)|Nationalities)$/i.test(x) ? i : -1)).filter((i) => i >= 0);
  const by = new Map<string, Listing>();
  for (const r of rows) {
    const id = clean(r[idC]); if (!id) continue;
    let name = clean(r[wholeC]);
    if (list === 'UK' && partsC.length) { const parts = partsC.map((i) => clean(r[i])).filter(Boolean); name = [...parts, name].filter(Boolean).join(' '); }
    let cur = by.get(id);
    if (!cur) { cur = { list, id, name, aliases: [], type: 'other', programs: [], countries: [] }; by.set(id, cur); }
    else if (name && name !== cur.name) {
      if (!cur.name) cur.name = name;
      else if (primaryC >= 0 && /^primary name$/i.test(clean(r[primaryC]))) { if (!cur.aliases.includes(cur.name)) cur.aliases.unshift(cur.name); cur.name = name; cur.aliases = cur.aliases.filter((a) => a !== name).slice(0, 20); }
      else if (!cur.aliases.includes(name) && cur.aliases.length < 20) cur.aliases.push(name);
    }
    const t = clean(r[typeC]).toLowerCase();
    if (cur.type === 'other' && t) cur.type = /person|individual|^p$/.test(t) ? 'individual' : /ship|vessel/.test(t) ? 'vessel' : 'entity';
    const p = clean(r[progC]); if (p && !cur.programs.includes(p)) cur.programs.push(p);
    const d = dateCs.map((i) => clean(r[i])).find(Boolean) || '';
    const isoDate = /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : /^(\d{2})\/(\d{2})\/(\d{4})/.test(d) ? `${d.slice(6, 10)}-${d.slice(3, 5)}-${d.slice(0, 2)}` : '';
    if (isoDate && (!cur.listedOn || isoDate < cur.listedOn)) cur.listedOn = isoDate;
    for (const ci of ctryC) {
      const v = clean(r[ci]); if (!v) continue;
      for (const part of /Iso2Code$/i.test(h[ci]) ? [v] : splitCountries(v)) {
        const c3 = isoNoting(part, miss, /Iso2Code$/i.test(h[ci]));
        if (c3 && !cur.countries.includes(c3)) cur.countries.push(c3);
      }
    }
  }
  return [...by.values()].filter((l) => l.name);
}

// ───────────────────────── Name matching ─────────────────────────
const LEGAL_FORM = /\b(public joint[- ]stock company|open joint[- ]stock company|closed joint[- ]stock company|joint[- ]stock company|limited liability company|pjsc|ojsc|cjsc|jsc|llc|ltd|limited|plc|inc|corp|corporation|company|co|gmbh|ag|sa|nv|bv|ao|oao|zao|ooo|fze|fzco|sarl|spa|srl)\b\.?/gi;
/** Keys a name is matched under. People: as written, "LAST, First" turned round, and first + last name
 *  (lists add patronymics and middle names that profiles leave out). Companies: without legal forms. */
export function nameKeys(name: string, individual: boolean): string[] {
  const keys = new Set<string>();
  const add = (x: string, minWords = 2) => { const k = normName(x); if (k && k.split(' ').length >= minWords) keys.add(k); };
  if (individual) {
    const m = /^([^,]+),\s*(.+)$/.exec(name.trim());
    const forward = m ? `${m[2]} ${m[1]}` : name;
    add(name); add(forward);
    const w = normName(forward).split(' ').filter(Boolean);
    if (w.length > 2) add(`${w[0]} ${w[w.length - 1]}`);
  } else {
    add(name);
    const k = normName(name.replace(LEGAL_FORM, ' ')); if (k.split(' ').length >= 2 || k.length >= 6) keys.add(k);
  }
  return [...keys];
}

// ───────────────────────── Loading: a cheap check every hour, a download only on change ─────────────────────────
const HOUR = 3600_000, DAY = 86400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isoOf = (v?: string) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };
const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'an unknown date');
/** A list is downloaded again when its copy is older than this even if the source gave nothing to
 *  compare (no Last-Modified or ETag): the ceiling, not the rhythm. */
export const CEILING_SEC = 12 * 3600;
/** A publication under this share of the last one's size is refused (until a second one confirms it). */
export const GUARD_SHORT = 0.9;
/** More than this share of a publication's entries new at once: a new baseline, not that many designations
 *  (and more than this share gone at once: one summary, not a change per country). */
export const GUARD_NEW = 0.2;
/** An entry that left a list is remembered this long (so one that comes back soon is not new). */
export const KEEP_GONE_DAYS = 30;
/** Fewer entries than this is not the list (an error page, a cut-off file): the last good copy stays. */
const MIN_ENTRIES: Record<ListId, number> = { US: 1000, UN: 100, EU: 100, UK: 100 };

/** What the cache holds for a list: one publication, when it was downloaded, its own date, the value
 *  the hourly check compares, the listings, and the country names it used that matched no country. */
export interface ListCopy { v: 3; loadedAt: string; published?: string; version?: string; listings: Listing[]; unmatched?: [string, number][]; confirmedShrink?: { from: number; to: number } }
/** A copy saved before this version holds only the listings. */
const asCopy = (data: ListCopy | Listing[], fetchedAt: string): ListCopy => (Array.isArray(data) ? { v: 3, loadedAt: fetchedAt, listings: data } : data);
interface Check { val?: string; published?: string; from?: string }
/** The hourly check: a value that changes when the list does, and the list's own date. */
async function checkList(id: ListId): Promise<Check> {
  const fail = (what: string, status: number) => { throw new Error(`${LISTS[id].short}: the ${what} answered ${status}`); };
  if (id === 'US') {
    // The API redirects to the publication's own folder (…/Published/<id>/2026-11-20/<id>/SDN.CSV), which
    // changes with each publication; its Last-Modified is the file's date.
    const [g, h] = await Promise.all([headInfo(`${OFAC_API}SDN.CSV`, { method: 'GET', redirect: 'manual' }), headInfo(`${OFAC_API}SDN.CSV`)]);
    if (g.status >= 400) fail('publication address', g.status);
    if (!h.ok) fail('file', h.status);
    let folder = ''; try { folder = g.location ? new URL(g.location, OFAC_API).pathname.replace(/[^/]*$/, '') : ''; } catch { /* no folder */ }
    return { val: folder || h.lastModified ? `${folder}|${h.lastModified || ''}` : undefined, published: isoOf(h.lastModified) };
  }
  if (id === 'UN') {
    // scsanctions.un.org redirects to a file in Azure storage (with a signature valid for an hour), which has an ETag.
    const g = await headInfo(UN_XML, { method: 'GET', redirect: 'manual' });
    if (g.status >= 400) fail('list address', g.status);
    if (!g.location) return { from: UN_XML };
    const h = await headInfo(g.location);
    if (!h.ok) fail('file', h.status);
    return { val: h.etag || h.lastModified, published: isoOf(h.lastModified), from: g.location };
  }
  // EU: Last-Modified and the size (its server ignores If-Modified-Since); UK: the ETag.
  const h = await headInfo(LISTS[id].urls[0], { timeoutMs: 30_000 });
  if (!h.ok) fail('file', h.status);
  return { val: id === 'UK' ? h.etag || h.lastModified : h.lastModified ? `${h.lastModified}|${h.length ?? ''}` : undefined, published: isoOf(h.lastModified) };
}
async function downloadList(id: ListId, c: Check, miss: Misses): Promise<Listing[]> {
  const ua = { 'User-Agent': USER_AGENT };
  if (id === 'US') {
    let lastErr: unknown;
    for (const base of LISTS.US.urls) {
      try {
        const names = base === OFAC_API ? ['SDN.CSV', 'ADD.CSV', 'ALT.CSV'] : ['sdn.csv', 'add.csv', 'alt.csv'];
        const [sdn, add, alt] = await Promise.all(names.map((f) => fetchText(`${base}${f}`, ua, 90000)));
        return parseOfac(sdn, add, alt, miss);
      } catch (e) { lastErr = e; }
    }
    throw lastErr instanceof Error ? lastErr : new Error('OFAC list unavailable');
  }
  const text = await fetchText(c.from || LISTS[id].urls[0], ua, 120000);
  return id === 'UN' ? parseUn(text, miss) : parseByHeader(text, id, miss);
}

const COUNTS = 'sanctions:counts';
const REFUSED = 'sanctions:refused';
interface Refusal { val?: string; count: number; at: string; reason: string }
const LEGACY = 'sanctions:firstSeen';
/** The first-seen dates the version before this one kept (`<list>:<id>` → date or "base"). */
const legacyFirstSeen = () => kvGet<Record<string, string> | null>(LEGACY, null);
/** The size of the last publication accepted for a list (before this version: its first-seen entries). */
function lastCount(id: ListId): number | undefined {
  const n = kvGet<Record<string, number>>(COUNTS, {})[id];
  if (n) return n;
  const legacy = legacyFirstSeen(); if (!legacy) return undefined;
  let k = 0; for (const key of Object.keys(legacy)) if (key.startsWith(`${id}:`)) k++;
  return k || undefined;
}
/** Why the last read of a list did not give a new copy (shown beside an older copy). */
const lastError = new Map<ListId, string>();
/** The value the copy held was checked against, and when it was downloaded, kept in the copy's ETag slot. */
const heldOf = (v?: Conditional): { val?: string; dl: string } | undefined => { try { const h = v?.etag ? JSON.parse(v.etag) : undefined; return h && typeof h.dl === 'string' ? h : undefined; } catch { return undefined; } };
/** The conditional fetcher of one list (see cached()): the check, then a download only when the list
 *  changed (or, with nothing to compare, when the copy is older than the ceiling), then the guards. */
function listFetcher(id: ListId) {
  return async (v?: Conditional): Promise<ListCopy | NotModified> => {
    try {
      const c = await checkList(id);
      const held = heldOf(v);
      if (held && c.val && held.val === c.val) return NOT_MODIFIED;
      if (held && !c.val && Date.now() - Date.parse(held.dl) < CEILING_SEC * 1000) return NOT_MODIFIED;
      const refusals = kvGet<Record<string, Refusal>>(REFUSED, {});
      const refused = refusals[id];
      // The same short publication again: not downloaded again (an hour between tries without a validator).
      if (refused && (c.val ? refused.val === c.val : Date.now() - Date.parse(refused.at) < HOUR)) throw new Error(refused.reason);
      const miss: Misses = new Map();
      const listings = await downloadList(id, c, miss);
      if (listings.length < MIN_ENTRIES[id]) throw new Error(`${LISTS[id].short}: the download read as ${listings.length} entries, fewer than the ${MIN_ENTRIES[id]} expected; the last good copy stays in use`);
      const last = lastCount(id);
      let confirmedShrink: ListCopy['confirmedShrink'];
      if (last && listings.length < GUARD_SHORT * last) {
        // A second publication of about the same smaller size confirms that the list really shrank.
        if (refused && refused.val !== c.val && Math.abs(listings.length - refused.count) <= 0.02 * refused.count) confirmedShrink = { from: last, to: listings.length };
        else {
          const reason = `${LISTS[id].short}: the list published ${fmtDate(c.published)} read as ${listings.length.toLocaleString('en-US')} entries, under 90% of the ${last.toLocaleString('en-US')} last read, so it is not used until the next publication confirms it; the last good copy stays in use`;
          kvSet(REFUSED, { ...refusals, [id]: { val: c.val, count: listings.length, at: new Date().toISOString(), reason } });
          throw new Error(reason);
        }
      }
      if (refused) { const { [id]: _gone, ...rest } = refusals; kvSet(REFUSED, rest); }
      kvSet(COUNTS, { ...kvGet<Record<string, number>>(COUNTS, {}), [id]: listings.length });
      const loadedAt = new Date().toISOString();
      if (v) v.next = { etag: JSON.stringify({ val: c.val, dl: loadedAt }) };
      lastError.delete(id);
      return { v: 3, loadedAt, published: c.published, version: c.val, listings, unmatched: [...miss].sort((a, b) => b[1] - a[1]).slice(0, 40), ...(confirmedShrink ? { confirmedShrink } : {}) };
    } catch (e: any) { lastError.set(id, String(e?.message || e).slice(0, 300)); throw e; }
  };
}
async function loadList(id: ListId, o: { maxAgeSec?: number } = {}) {
  const r = await cached<ListCopy | Listing[]>(`sanctions:${id}:v2`, CEILING_SEC, listFetcher(id), { grace: 0, maxAgeSec: o.maxAgeSec, conditional: true });
  return { ...asCopy(r.data, r.fetchedAt), fetchedAt: r.fetchedAt, stale: r.stale };
}

// ───────────────────────── What each publication brought: designations and removals ─────────────────────────
/** What the terminal keeps per entry of a list, between publications: its name, type, countries and first
 *  programmes (to name it in a removal), when it was first seen ("base": already listed when the terminal
 *  first read the list), and, once it is absent, from when (`gs`) and in how many publications (`g`);
 *  `r`: the day its removal was recorded. */
interface Rec { n: string; t: Listing['type']; c?: string[]; p?: string[]; f: string; g?: number; gs?: string; r?: string }
interface Records { v: 1; loadedAt: string; published?: string; entries: Record<string, Rec> }
const recordsKey = (id: ListId) => `sanctions:records:${id}`;
const recordsMemo = new Map<ListId, Records | null>();
const recordsOf = (id: ListId) => { if (!recordsMemo.has(id)) recordsMemo.set(id, kvGet<Records | null>(recordsKey(id), null)); return recordsMemo.get(id)!; };
const saveRecords = (id: ListId, r: Records) => { recordsMemo.set(id, r); kvSet(recordsKey(id), r); };
const BASELINE = 'base'; // first-seen marker for entries already listed when the terminal first loaded the list
interface Gone extends Rec { id: string }
interface Processed { newOnes: Listing[]; removed: Gone[]; rebaseline?: { fresh: number; total: number }; massRemoval?: { gone: number; total: number }; baseline: boolean }
/** Compare a newly loaded publication with the entries kept from the ones before. The first publication
 *  is a silent baseline (before this version: the first-seen dates it kept stand in, and nothing they
 *  already knew is new). */
function processPublication(id: ListId, copy: ListCopy, now: number): Processed {
  const today = dayOf(now);
  const prevRec = recordsOf(id);
  const legacyAll = prevRec ? null : legacyFirstSeen();
  const legacy = legacyAll ? Object.fromEntries(Object.entries(legacyAll).filter(([k]) => k.startsWith(`${id}:`)).map(([k, v]) => [k.slice(id.length + 1), v])) : null;
  const prev = prevRec?.entries ?? null;
  const hadBaseline = !!prev || (!!legacy && Object.keys(legacy).length > 0);
  const entries: Record<string, Rec> = {}; const fresh: Listing[] = [];
  for (const l of copy.listings) {
    const old = prev?.[l.id]; const leg = legacy?.[l.id];
    // An entry whose removal was recorded and which is listed again is a new designation.
    const known = old ? !old.r : leg !== undefined;
    if (!known) fresh.push(l);
    entries[l.id] = { n: l.name, t: l.type, ...(l.countries.length ? { c: l.countries } : {}), ...(l.programs.length ? { p: l.programs.slice(0, 3) } : {}), f: old && !old.r ? old.f : leg ?? (hadBaseline ? today : BASELINE) };
  }
  const save = () => saveRecords(id, { v: 1, loadedAt: copy.loadedAt, published: copy.published, entries });
  if (!hadBaseline) { save(); return { newOnes: [], removed: [], baseline: true }; }
  if (fresh.length > GUARD_NEW * copy.listings.length) {
    // Most likely the identifiers were renumbered: everything listed now is the new baseline.
    for (const e of Object.values(entries)) e.f = BASELINE;
    save();
    return { newOnes: [], removed: [], rebaseline: { fresh: fresh.length, total: copy.listings.length }, baseline: false };
  }
  const removed: Gone[] = [];
  if (prev) for (const [lid, e] of Object.entries(prev)) {
    if (entries[lid]) continue;
    if (e.r) { if (now - Date.parse(e.gs || e.r) <= KEEP_GONE_DAYS * DAY) entries[lid] = e; continue; }
    const g = (e.g || 0) + 1; const gs = e.gs || today;
    // Absent from two publications in a row: removed. Absent from one: remembered, in case it is back.
    if (g >= 2) { entries[lid] = { ...e, g, gs, r: today }; removed.push({ ...e, id: lid, gs }); } else entries[lid] = { ...e, g, gs };
  }
  save();
  const prevCount = prev ? Object.values(prev).filter((e) => !e.r && !e.g).length : 0;
  if (prevCount && removed.length > GUARD_NEW * prevCount) return { newOnes: fresh, removed: [], massRemoval: { gone: removed.length, total: prevCount }, baseline: false };
  return { newOnes: fresh, removed, baseline: false };
}

export interface CountrySanctions { programmes: { list: ListId; program: string; count: number; targeted: boolean }[]; listings: Record<ListId, number>; recent: { list: ListId; name: string; type: string; program: string; date: string }[]; byType: Record<string, number>; }
interface ListStatus { count: number; fetchedAt?: string; stale?: boolean; error?: string; published?: string; loadedAt?: string; unmatched?: number }
interface State { at: string; byCountry: Map<string, CountrySanctions>; lists: Record<string, ListStatus>; byName: Map<string, Listing[]>; programs: Record<ListId, Map<string, { count: number; target?: string; latest?: string }>>; built?: string }
let state: State | null = null;
/** Unmatched country names and programmes without a known target, per list (for the audit). */
const unmatched: Partial<Record<ListId, { names: [string, number][]; programmes: string[] }>> = {};

/** Group listings per list and country (their countries, or the countries their programmes target). */
function byListAndCountry(items: { list: ListId; countries: string[]; programs: string[] }[]) {
  const groups = new Map<string, typeof items>();
  for (const l of items) {
    const targets = l.programs.map((p) => programTarget(l.list, p)).filter(Boolean) as string[];
    for (const c of new Set(l.countries.length ? l.countries : targets.length ? targets : ['—'])) { const k = `${l.list}|${c}`; (groups.get(k) || groups.set(k, []).get(k)!).push(l); }
  }
  return groups;
}
const peopleWord = (n: number) => (n === 1 ? 'person or entity' : 'people and entities');
/** The changes one publication brought: designations and removals per list and country, or one "data"
 *  change for a new baseline or a mass removal. */
function changesOf(id: ListId, copy: ListCopy, p: Processed, ctx: { now: number; lastSuccessAt?: number; gapMs?: number }): Change[] {
  const out: Change[] = []; const L = LISTS[id]; const today = dayOf(ctx.now);
  const at = copy.published || copy.loadedAt; const dated = copy.published ? `published ${fmtDate(copy.published)}` : `read ${fmtDate(copy.loadedAt)}`;
  if (p.rebaseline) out.push({ key: `data:sanctions:rebaseline:${id}:${copy.loadedAt}`, kind: 'data', entityIds: [L.imposer], sourceId: L.sourceId, quality: 'official', importance: 5, url: L.search, at,
    title: `${L.name}: ${p.rebaseline.fresh.toLocaleString('en-US')} of ${p.rebaseline.total.toLocaleString('en-US')} entries had identifiers not seen before`,
    detail: `In the list ${dated}. So many at once usually means the list was renumbered, not that this many were designated: the terminal took it as a new starting point and announced none of them. Designations from the next publication on are announced as usual.` });
  if (p.massRemoval) out.push({ key: `data:sanctions:mass-removal:${id}:${copy.loadedAt}`, kind: 'data', entityIds: [L.imposer], sourceId: L.sourceId, quality: 'official', importance: 5, url: L.search, at,
    title: `${L.name}: ${p.massRemoval.gone.toLocaleString('en-US')} of ${p.massRemoval.total.toLocaleString('en-US')} entries are no longer listed`,
    detail: `Absent from two publications in a row, the latest ${dated}. So many at once is checked on the list’s own search before being announced one by one; the terminal lists none of them as removals.` });
  if (copy.confirmedShrink) out.push({ key: `data:sanctions:shrank:${id}:${copy.loadedAt}`, kind: 'data', entityIds: [L.imposer], sourceId: L.sourceId, quality: 'official', importance: 5, url: L.search, at,
    title: `${L.name} shrank from ${copy.confirmedShrink.from.toLocaleString('en-US')} to ${copy.confirmedShrink.to.toLocaleString('en-US')} entries`,
    detail: `Two publications in a row had about the same smaller size (the latest ${dated}), so the smaller list is used.` });
  const late = !!ctx.lastSuccessAt && (ctx.gapMs ?? 0) >= 6 * HOUR && Date.parse(at) < ctx.now - 2 * HOUR;
  const mark = (c: Change) => (late ? lateChange(c, ctx.lastSuccessAt!) : c);
  for (const [k, ls] of byListAndCountry(p.newOnes.map((l) => ({ ...l, list: id })))) {
    const c = k.split('|')[1]; const placeId = c !== '—' ? `country:${c}` : undefined;
    const listed = ls as unknown as Listing[];
    const matched = [...new Set(listed.flatMap((l) => matchEntities(l)))].slice(0, 10);
    out.push(mark({
      key: `sanctions:${id}:${c}:${today}:${listed.map((l) => l.id).sort().join(',').slice(0, 160)}`, kind: 'sanctions', entityIds: [...(placeId ? [placeId] : []), ...matched, L.imposer],
      title: `${L.authority.split(' (')[0]} sanctioned ${listed.length} ${peopleWord(listed.length)}${placeId ? ` connected to ${getEntity(placeId)?.name || c}` : ''}: ${listed.slice(0, 3).map((l) => l.name).join('; ')}${listed.length > 3 ? '…' : ''}`,
      detail: `${L.name}, ${dated}. Programmes: ${[...new Set(listed.flatMap((l) => l.programs))].slice(0, 5).join(', ')}`, url: L.search, sourceId: L.sourceId, quality: 'official', importance: listed.length >= 20 ? 7 : 6, at,
    }));
  }
  for (const [k, gs] of byListAndCountry(p.removed.map((e) => ({ list: id, countries: e.c || [], programs: e.p || [], e })))) {
    const c = k.split('|')[1]; const placeId = c !== '—' ? `country:${c}` : undefined;
    const gone = (gs as unknown as { e: Gone }[]).map((x) => x.e);
    const matched = [...new Set(gone.flatMap((e) => matchEntities({ list: id, id: e.id, name: e.n, aliases: [], type: e.t, programs: e.p || [], countries: e.c || [] })))].slice(0, 10);
    const since = gone.map((e) => e.gs!).sort()[0];
    out.push(mark({
      key: `sanctions:removed:${id}:${c}:${today}:${gone.map((e) => e.id).sort().join(',').slice(0, 160)}`, kind: 'sanctions', entityIds: [...(placeId ? [placeId] : []), ...matched, L.imposer], grp: undefined,
      title: `${L.authority.split(' (')[0]} removed ${gone.length} ${peopleWord(gone.length)}${placeId ? ` connected to ${getEntity(placeId)?.name || c}` : ''} from its list: ${gone.slice(0, 3).map((e) => e.n).join('; ')}${gone.length > 3 ? '…' : ''}`,
      detail: `No longer on the ${L.name}: absent from the publication read ${fmtDate(`${since}T12:00:00Z`)} and from the next one, ${dated}. As listed: ${gone.slice(0, 3).map((e) => `${e.n} (${e.t}${e.p?.length ? `, ${e.p.slice(0, 2).join(', ')}` : ''})`).join('; ')}${gone.length > 3 ? '…' : ''}. Confirm on the list’s own search.`,
      url: L.search, sourceId: L.sourceId, quality: 'official', importance: gone.length >= 20 ? 7 : gone.length >= 5 ? 6 : 5, at,
    }));
  }
  return out;
}

/** Read the four lists (each fetched only when it changed) and, when any publication is new, record what
 *  it brought and rebuild the aggregates. Without a job context (the checks) it reads with the copies'
 *  12-hour ceiling. */
export async function refreshSanctions(ctx?: Partial<Pick<JobContext, 'maxAgeSec' | 'lastSuccessAt' | 'gapMs' | 'now'>>) {
  const now = ctx?.now ?? Date.now();
  const results = await Promise.allSettled(LIST_IDS.map((id) => loadList(id, { maxAgeSec: ctx?.maxAgeSec })));
  const lists: State['lists'] = {}; const changes: Change[] = []; const loaded: Record<string, ListCopy> = {};
  // newInfo: publications that added or removed entries, or that the terminal recorded a change about
  // (a renumbered list, a mass removal, a confirmed shrink): a first read, or a list re-dated with the
  // same entries, is read but brings nothing new.
  let newPublications = 0, newInfo = 0;
  LIST_IDS.forEach((id, i) => {
    const r = results[i];
    if (r.status !== 'fulfilled') { lists[id] = { count: state?.lists[id]?.count ?? 0, error: String((r.reason as any)?.message || r.reason).slice(0, 300), fetchedAt: state?.lists[id]?.fetchedAt, stale: !!state?.lists[id]?.fetchedAt }; return; }
    const copy = r.value; loaded[id] = copy;
    const rec = recordsOf(id);
    if (!rec || rec.loadedAt !== copy.loadedAt) {
      newPublications++;
      const p = processPublication(id, copy, now);
      if (!p.baseline && (p.newOnes.length || p.removed.length || p.rebaseline || p.massRemoval || copy.confirmedShrink)) newInfo++;
      changes.push(...changesOf(id, copy, p, { now, lastSuccessAt: ctx?.lastSuccessAt, gapMs: ctx?.gapMs }));
    }
    lists[id] = { count: copy.listings.length, fetchedAt: copy.fetchedAt, stale: copy.stale, ...(copy.stale && lastError.get(id) ? { error: lastError.get(id) } : {}), published: copy.published, loadedAt: copy.loadedAt, unmatched: copy.unmatched?.reduce((a, [, n]) => a + n, 0) };
    unmatched[id] = { names: copy.unmatched || [], programmes: [...new Set(copy.listings.flatMap((l) => l.programs))].filter((p) => !programTarget(id, p) && !(p.trim().toUpperCase() in PROGRAM_TARGET_OVERRIDE) && !(id === 'EU' && `EU:${p.trim().toUpperCase()}` in PROGRAM_TARGET_OVERRIDE)).slice(0, 40) };
  });
  // Every list read before this version has its own records now: the old first-seen dates can go.
  if (legacyFirstSeen() && LIST_IDS.every((id) => recordsOf(id))) kvSet(LEGACY, null);
  // The aggregates are rebuilt only when a publication is new (or on the first read after a start).
  const built = LIST_IDS.map((id) => loaded[id]?.loadedAt || '-').join('|');
  if (state && state.built === built) {
    state = { ...state, at: new Date().toISOString(), lists };
  } else {
    buildState(loaded, lists, built, now);
    void runConnector('sanctions-web').catch(() => undefined); // sanctions links in the web follow the new lists
  }
  let recorded = 0;
  for (const c of changes) if (recordChange(c)) recorded++;
  return { state: state!, recorded, newPublications, newInfo, rebuilt: state!.built === built };
}

function buildState(loaded: Record<string, ListCopy>, lists: State['lists'], built: string, now: number) {
  const byCountry = new Map<string, CountrySanctions>(); const byName = new Map<string, Listing[]>();
  const programs = { US: new Map(), UN: new Map(), EU: new Map(), UK: new Map() } as State['programs'];
  const since = dayOf(now - 120 * DAY);
  for (const id of LIST_IDS) {
    const copy = loaded[id]; if (!copy) continue;
    const entries = recordsOf(id)?.entries || {};
    for (const l of copy.listings) {
      for (const k of new Set([l.name, ...l.aliases].flatMap((n) => nameKeys(n, l.type === 'individual')))) (byName.get(k) || byName.set(k, []).get(k)!).push(l);
      const f = entries[l.id]?.f;
      const date = l.listedOn || (f && f !== BASELINE ? f : '');
      for (const p of l.programs) {
        const pr = programs[id].get(p) || programs[id].set(p, { count: 0, target: programTarget(id, p) }).get(p)!;
        pr.count++; if (date && (!pr.latest || date > pr.latest)) pr.latest = date;
      }
      const targets = new Set(l.programs.map((p) => programTarget(id, p)).filter(Boolean) as string[]);
      for (const c of new Set([...l.countries, ...targets])) {
        const cs = byCountry.get(c) || byCountry.set(c, { programmes: [], listings: { US: 0, UN: 0, EU: 0, UK: 0 }, recent: [], byType: {} }).get(c)!;
        cs.listings[id]++; cs.byType[l.type] = (cs.byType[l.type] || 0) + 1;
        for (const p of l.programs) {
          const ex = cs.programmes.find((x) => x.list === id && x.program === p);
          if (ex) ex.count++; else cs.programmes.push({ list: id, program: p, count: 1, targeted: programTarget(id, p) === c });
        }
        if (date && date >= since) cs.recent.push({ list: id, name: l.name, type: l.type, program: l.programs[0] || '', date });
      }
    }
  }
  for (const cs of byCountry.values()) { cs.programmes.sort((a, b) => Number(b.targeted) - Number(a.targeted) || b.count - a.count); cs.recent.sort((a, b) => b.date.localeCompare(a.date)); cs.recent = cs.recent.slice(0, 40); }
  state = { at: new Date().toISOString(), byCountry, lists, byName, programs, built };
  nameIndex = null;
}

// People and companies in the graph by normalised full name (built once per refresh).
let nameIndex: Map<string, { id: string; person: boolean }[]> | null = null;
function entityNames() {
  if (nameIndex) return nameIndex;
  nameIndex = new Map();
  for (const e of [...listByType('person'), ...listByType('company')]) for (const k of new Set([e.name, ...(e.aliases || [])].flatMap((n) => nameKeys(n, e.type === 'person')))) {
    const list = nameIndex.get(k) || nameIndex.set(k, []).get(k)!; if (!list.some((x) => x.id === e.id)) list.push({ id: e.id, person: e.type === 'person' });
  }
  return nameIndex;
}
/** Graph people/companies with the same name as a listing (by name or alias). */
function matchEntities(l: Listing) {
  const out = new Set<string>();
  for (const k of new Set([l.name, ...l.aliases].flatMap((n) => nameKeys(n, l.type === 'individual')))) for (const e of entityNames().get(k) || []) if (l.type === 'individual' ? e.person : l.type === 'entity' && !e.person) out.add(e.id);
  return [...out];
}
/** Listings with the same name as an entity (people ↔ individuals, companies ↔ entities, vessels never). */
export function listingsFor(entityId: string) {
  const e = getEntity(entityId); if (!e || !state || (e.type !== 'person' && e.type !== 'company')) return [];
  const out = new Map<string, Listing>();
  for (const k of new Set([e.name, ...(e.aliases || [])].flatMap((n) => nameKeys(n, e.type === 'person')))) for (const l of state.byName.get(k) || []) if (e.type === 'person' ? l.type === 'individual' : l.type === 'entity') out.set(`${l.list}:${l.id}`, l);
  return [...out.values()].map((l) => ({ list: l.list, authority: LISTS[l.list].authority, name: l.name, programs: l.programs, listedOn: l.listedOn, countries: l.countries, search: LISTS[l.list].search, sourceId: LISTS[l.list].sourceId }));
}
export function sanctionsFor(iso3: string) { return state?.byCountry.get(iso3) || null; }
/** Regimes run by one list (the EU's, the UN's, the US's, the UK's) with entry counts and target countries. */
export function regimesOf(list: ListId) {
  if (!state) return [];
  return [...state.programs[list]].map(([program, v]) => ({ program, count: v.count, latest: v.latest, target: v.target ? { id: `country:${v.target}`, name: getEntity(`country:${v.target}`)?.name || v.target, flag: getEntity(`country:${v.target}`)?.flag } : null }))
    .sort((a, b) => b.count - a.count);
}
export function sanctionsStatus() { return state ? { at: state.at, lists: state.lists } : null; }
export function sanctionsMeta() { return LIST_IDS.map((id) => { const { urls: _urls, ...meta } = LISTS[id]; return { id, ...meta, ...(state?.lists[id] || {}) }; }); }

/** Map: per country, the strongest tier for one list (or all). */
export function sanctionsLayer(list: ListId | 'ALL') {
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  if (!state) return { values, detail };
  for (const [iso, cs] of state.byCountry) {
    const progs = cs.programmes.filter((p) => list === 'ALL' || p.list === list);
    const n = list === 'ALL' ? Object.values(cs.listings).reduce((a, b) => a + b, 0) : cs.listings[list];
    if (!n) continue;
    const targeted = progs.filter((p) => p.targeted);
    values[iso] = targeted.length ? 'programme' : n >= 25 ? 'many' : 'some';
    detail[iso] = `${targeted.length ? `Country programmes: ${[...new Set(targeted.map((p) => `${list === 'ALL' ? `${LISTS[p.list].short} ` : ''}${p.program}`))].slice(0, 4).join(', ')}. ` : ''}${n.toLocaleString('en-US')} listed people/entities connected${list === 'ALL' ? ` (US ${cs.listings.US}, EU ${cs.listings.EU}, UK ${cs.listings.UK}, UN ${cs.listings.UN})` : ''}.`;
  }
  return { values, detail };
}

/** The audit's view of the names each list uses: country names that matched no country, and programmes
 *  that are neither named after a country nor known to be thematic (a new regime, perhaps). */
function unmatchedIssues(): Issue[] {
  const out: Issue[] = [];
  for (const id of LIST_IDS) {
    const u = unmatched[id]; if (!u || (!u.names.length && !u.programmes.length)) continue;
    const names = u.names.reduce((a, [, n]) => a + n, 0);
    const bits = [
      u.names.length ? `${u.names.length} country name${u.names.length === 1 ? '' : 's'} (${names.toLocaleString('en-US')} mention${names === 1 ? '' : 's'}) matched no country, so those connections are left out: ${u.names.slice(0, 6).map(([n, k]) => `“${n}” (${k})`).join(', ')}${u.names.length > 6 ? '…' : ''}` : '',
      u.programmes.length ? `${u.programmes.length} programme${u.programmes.length === 1 ? '' : 's'} not named after a country nor known to be thematic, so not counted as aimed at any country: ${u.programmes.slice(0, 6).join(', ')}${u.programmes.length > 6 ? '…' : ''}` : '',
    ].filter(Boolean);
    out.push({ severity: 'info', category: 'unmatched-names', message: `${LISTS[id].name}: ${bits.join('; ')}.` });
  }
  return out;
}
let started = false;
export function startSanctions() {
  if (started) return; started = true;
  registerAuditCheck(unmatchedIssues);
  CATEGORY_LABEL['unmatched-names'] ??= 'Names a source uses that the terminal could not match';
  // OFAC and the UK change their lists several times a week, the EU a few times a month and the UN
  // when the Council acts. Each list is checked every hour with a request of a few hundred bytes and
  // downloaded (2 to 50 MB) only when it changed.
  registerJob({
    id: 'sanctions', label: 'Sanctions lists (OFAC, EU, UK, UN)', group: 'lists', everyMs: HOUR, firstDelayMs: 15000, sourceIds: LIST_IDS.map((l) => LISTS[l].sourceId),
    rhythm: 'OFAC and the UK several times a week, the EU a few times a month, the UN when the Council acts (each checked hourly; downloaded only when it changed)',
    expectNewestDays: 60,
    run: async (ctx) => {
      let r: Awaited<ReturnType<typeof refreshSanctions>>;
      try { r = await refreshSanctions(ctx); } catch (e) { console.warn('[sanctions]', (e as Error).message); publishRun('sanctions', false); throw e; }
      publishRun('sanctions', r.newPublications > 0);
      const lists = LIST_IDS.map((id) => [id, r.state.lists[id]] as const);
      if (lists.every(([, l]) => l?.error && !l.fetchedAt)) throw new Error(`no list could be read: ${lists.map(([id, l]) => `${id} ${l?.error}`).join('; ')}`.slice(0, 300));
      const bad = lists.filter(([, l]) => !l || l.error || l.stale);
      const fetched = lists.map(([, l]) => l?.fetchedAt).filter(Boolean).sort() as string[];
      // The newest date is the oldest list's own date, so one list that stopped changing is not hidden by the others.
      const dated = lists.filter(([, l]) => l?.published).sort((a, b) => a[1]!.published!.localeCompare(b[1]!.published!));
      const oldest = dated[0];
      return {
        detail: `${lists.map(([id, l]) => `${id} ${l?.error && !l.fetchedAt ? `failed (${l.error.slice(0, 80)})` : `${(l?.count || 0).toLocaleString('en-US')}${l?.published ? ` (published ${fmtDate(l.published)})` : ''}${l?.stale ? `, older copy${l.error ? `: ${l.error.slice(0, 120)}` : ''}` : ''}`}`).join(' · ')}${r.newPublications ? `; ${r.newPublications} new publication${r.newPublications === 1 ? '' : 's'} read` : '; no list changed, nothing downloaded'}${r.recorded ? `, ${r.recorded} change${r.recorded === 1 ? '' : 's'} recorded` : ''}${oldest ? `; the oldest list is ${oldest[0]}’s` : ''}`,
        fresh: !bad.length, fetchedAt: fetched[0], newest: oldest?.[1]?.published, recorded: r.recorded, changed: r.newInfo > 0,
        counts: Object.fromEntries(lists.map(([id, l]) => [id, l?.count || 0])),
      };
    },
  });
}

export const _test = {
  setState: (s: any) => { state = s; nameIndex = null; }, splitCountries,
  /** Lower the minimum size of a list (the checks' small fixtures). */
  setMinEntries: (n: number) => { for (const id of LIST_IDS) MIN_ENTRIES[id] = n; },
  /** As after a restart: nothing in memory (the key-value store and the cache stay). */
  reset: () => { state = null; nameIndex = null; recordsMemo.clear(); lastError.clear(); for (const id of LIST_IDS) delete unmatched[id]; },
  records: (id: ListId) => recordsOf(id), unmatchedIssues,
};
