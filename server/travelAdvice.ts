// Official travel advice: what governments currently advise their own citizens about travel to
// each country, each in that government's own words and levels, with the date it last updated it.
//   US — State Department travel advisories API (JSON). Public domain.
//   CA — Government of Canada travel advice and advisories, open data (JSON). Open Government
//        Licence – Canada.
//   UK — FCDO foreign travel advice through the GOV.UK Content API. The index lists every country
//        with the time it was last updated; a country's own document (which holds its alert
//        status) is read again only when that time changed. Open Government Licence v3.0.
//   DE — Auswärtiges Amt (Federal Foreign Office) open-data travel warnings (JSON). Off until switched
//        on, in the app (WARN page) or with TRAVEL_ADVICE_GERMANY=1: its terms ask each user to write
//        to the Office and accept them. The switch is read at every run, so no restart is needed.
// The job 'travel-advice' runs every hour: Canada's file and the GOV.UK index are asked with their
// ETag and Last-Modified (an unchanged answer is a 304 of a few hundred bytes), the US list (no
// validators, about 490 KB) and Germany's every two hours.
// The governments' levels are never merged into one number. The map colours each country by the
// highest step any of them gives, where the steps are the terminal's own grouping of their wording
// (labelled as such); each government's own words stay next to it. A government raising or
// lowering its advice for a country becomes a change in the feed (kind "travel").
import type { Router } from 'express';
import { cached, fetchJson, fetchConditional, nameProvider, whatCameInstead, NOT_MODIFIED, type Conditional } from './cache.js';
import { registerLayer } from './mapRegistry.js';
import { registerChangeKind, emitNew, lateChange, kvGet, kvSet, type Change } from './changes.js';
import { publishRun } from './live.js';
import { registerJob, runJobSoon, type JobContext } from './schedule.js';
import { registerKey } from './keys.js';
import { byIso3, getEntity, countryIdByName } from './graph.js';

export type Gov = 'US' | 'CA' | 'UK' | 'DE';
export const GOV_IDS: Gov[] = ['US', 'CA', 'UK', 'DE'];
export type Tier = 1 | 2 | 3 | 4;

export const US_URL = 'https://cadataapi.state.gov/api/TravelAdvisories';
export const CA_URL = 'https://data.international.gc.ca/travel-voyage/index-alpha-eng.json';
export const UK_INDEX_URL = 'https://www.gov.uk/api/content/foreign-travel-advice';
export const ukDocUrl = (slug: string) => `${UK_INDEX_URL}/${encodeURIComponent(slug)}`;
export const DE_URL = 'https://www.auswaertiges-amt.de/opendata/travelwarning';
export const CACHE_KEYS: Record<Gov, string> = { US: 'advice-us:list', CA: 'advice-ca:index', UK: 'advice-uk:index', DE: 'advice-de:list' };
/** The job's interval: Canada and the UK are asked this often (conditional requests). */
export const REFRESH_MS = 3600_000;
/** The longest a copy is used: the ceiling for Canada and the UK index (the job asks them every hour). */
export const TTL_SEC = 6 * 3600 - 600;
/** The US list and Germany's, which give nothing to compare: fetched every two hours. */
export const TTL_FULL_SEC = 2 * 3600 - 600;
/** A copy older than this is stale: its provider has not answered for several hours. */
export const STALE_AFTER_MS = 5 * 3600_000;

/** Germany's switch, set in the app (POST /api/travel/germany) once its terms are accepted. */
const DE_KV = 'travel:germany';
/** The Office's open-data page, with its terms of use. */
export const DE_TERMS = 'https://www.auswaertiges-amt.de/de/open-data-schnittstelle/736118';
/** Where the terms ask each user to write to the Office: its contact page (www.diplo.de/kontakt leads there). */
export const DE_CONTACT = 'https://www.auswaertiges-amt.de/kontakt';
const envGermany = () => /^(1|yes|true|on)$/i.test(String(process.env.TRAVEL_ADVICE_GERMANY || '').trim());
/** Whether the German Federal Foreign Office's warnings are read (see the header): read at every run. */
export const germanyEnabled = () => envGermany() || kvGet<{ on?: boolean } | null>(DE_KV, null)?.on === true;

export const GOVS: Record<Gov, { name: string; short: string; office: string; flag: string; sourceId: string; scale: string; home: string }> = {
  US: { name: 'United States', short: 'US', office: 'U.S. Department of State', flag: '🇺🇸', sourceId: 'us-travel-advisories', home: 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html',
    scale: 'Four levels: Level 1 “Exercise Normal Precautions”, 2 “Exercise Increased Caution”, 3 “Reconsider Travel”, 4 “Do Not Travel”. Some advisories give a higher level for some areas.' },
  CA: { name: 'Canada', short: 'Canada', office: 'Global Affairs Canada', flag: '🇨🇦', sourceId: 'ca-travel-advice', home: 'https://travel.gc.ca/travelling/advisories',
    scale: 'Four risk levels: “Exercise normal security precautions”, “Exercise a high degree of caution”, “Avoid non-essential travel”, “Avoid all travel”. “With regional advisories” means some regions have a higher level (the open data does not say which).' },
  UK: { name: 'United Kingdom', short: 'UK', office: 'Foreign, Commonwealth & Development Office', flag: '🇬🇧', sourceId: 'uk-fcdo-travel-advice', home: 'https://www.gov.uk/foreign-travel-advice',
    scale: 'No numbered levels. The FCDO says when it advises against all travel, or against all but essential travel, to the whole country or to parts of it; otherwise it gives advice without advising against travel.' },
  DE: { name: 'Germany', short: 'Germany', office: 'Auswärtiges Amt (Federal Foreign Office)', flag: '🇩🇪', sourceId: 'de-aa-travel-warnings', home: 'https://www.auswaertiges-amt.de/de/reiseundsicherheit/reise-und-sicherheitshinweise',
    scale: 'Flags, shown in German as the Office names them: Reisewarnung (travel warning: against travel to the whole country) and Teilreisewarnung (partial travel warning: against travel to parts of it). Lesser cautions are given only in the text of its advice.' },
};

/** The terminal's own grouping of the governments' wording into four steps, strongest first. It is
 *  used only for "highest of" on the map and the WARN page, always labelled as the terminal's. */
export const TIERS: { key: string; tier: Tier; label: string; members: Partial<Record<Gov, string>> }[] = [
  { key: 'all', tier: 4, label: 'Against all travel', members: { US: 'Level 4: Do Not Travel', CA: 'Avoid all travel', UK: 'Advises against all travel to the whole country', DE: 'Reisewarnung (travel warning)' } },
  { key: 'essential', tier: 3, label: 'Reconsider, or only essential travel', members: { US: 'Level 3: Reconsider Travel', CA: 'Avoid non-essential travel', UK: 'Advises against all but essential travel to the whole country' } },
  { key: 'caution', tier: 2, label: 'Increased caution', members: { US: 'Level 2: Exercise Increased Caution', CA: 'Exercise a high degree of caution' } },
  { key: 'normal', tier: 1, label: 'Normal precautions, or no advice against travel', members: { US: 'Level 1: Exercise Normal Precautions', CA: 'Exercise normal security precautions', UK: 'No advice against travel', DE: 'No travel warning' } },
];
export const tierInfo = (t: Tier) => TIERS.find((x) => x.tier === t)!;
export const CAVEAT = 'Each government’s advice reflects its own interests, its own citizens and how much consular help it can give there: it is not an objective measure of risk. The levels are not comparable across governments. The “highest” step groups their wording; that grouping is the terminal’s own.';

export interface AdviceArea { name?: string; words: string; tier?: Tier; url?: string }
export interface Advice {
  gov: Gov;
  /** The government's own identifier for its advice (US level, Canada's advisory state and regional
   *  flag, the UK's alert statuses, Germany's flags). Compared between runs to find changes. */
  code: string;
  /** Its own words for the whole country. */
  words: string;
  /** The terminal's step for the whole-country advice. */
  tier: Tier;
  /** Advice for parts of the country beyond the whole-country advice ("parts of the country"). */
  parts?: { tier?: Tier; words: string; areas?: AdviceArea[] };
  /** The government's own date for this advice: when it last updated it (ISO). */
  updated?: string;
  /** What that update changed, in the government's words. */
  updateNote?: string;
  /** Why, in the government's words (the US says "due to crime, terrorism…"). */
  reasons?: string;
  /** The title of the government's page (Germany's "Mali: Reise- und Sicherheitshinweise"). */
  title?: string;
  url: string;
  sourceId: string;
}

// ───────────────────────── Small helpers ─────────────────────────
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/ /g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** An ISO date-time in UTC, or undefined for anything that is not a date. */
export const isoUtc = (v: unknown): string | undefined => { const t = typeof v === 'number' ? v : Date.parse(str(v)); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };
const ENTITY: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', eacute: 'é', egrave: 'è', ocirc: 'ô', uuml: 'ü', ouml: 'ö', auml: 'ä' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  return ENTITY[e.toLowerCase()] ?? m;
});
/** Plain text from an advisory's HTML: one line per paragraph or list item, spaces tidied. Inline
 *  tags vanish without a space ("<b>Mal</b>i" is Mali); other tags separate words. */
export function htmlText(html: unknown): string {
  return decode(str(html).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\s*(br|\/p|\/li|li|\/h[1-6]|h[1-6]|\/div|\/ul|\/ol|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<\/?\s*(b|strong|i|em|u|span|a|font|sup|sub|abbr|small)\b[^>]*>/gi, '').replace(/<[^>]*>/g, ' '))
    .split('\n').map((l) => l.replace(/[\s  ]+/g, ' ').replace(/ ([,.;:!?)])/g, '$1').replace(/\( /g, '(').trim()).filter(Boolean).join('\n');
}
/** The first sentence of a text (not cut inside "U.S."), at most `n` characters. */
export function firstSentence(text: string, n = 260) {
  const line = text.split('\n')[0] || '';
  const m = /^(.*?[a-z)\]”"][.!?])\s+(?=[A-Z“"])/.exec(line);
  return clip(m ? m[1] : line, n);
}
/** ISO3 codes of the terminal's countries, by ISO2 (built once from the knowledge web). */
let iso2Index: Map<string, string> | null = null;
export function iso3OfIso2(code: string): string | undefined {
  if (!iso2Index) { iso2Index = new Map(); for (const [iso3, id] of byIso3) { const i2 = getEntity(id)?.iso2; if (i2) iso2Index.set(String(i2).toUpperCase(), iso3); } }
  return iso2Index.get(code.trim().toUpperCase());
}
const nameIso3 = (name: string) => {
  const tries = [name, name.replace(/\s*\(.*?\)\s*/g, ' '), name.replace(/\bSt\.? /g, 'Saint '), name.replace(/&/g, 'and')].map((s) => s.trim()).filter(Boolean);
  for (const t of tries) { const id = countryIdByName(t); if (id?.startsWith('country:')) return id.slice(8); }
  return undefined;
};
const countryName = (iso3: string) => getEntity(`country:${iso3}`)?.name || iso3;
/** A link taken from a provider's answer is kept only when it points at that government's own site
 *  (https); anything else falls back to the government's travel advice home page. */
const ownLink = (u: string, site: RegExp, fallback: string) => (site.test(u) ? u : fallback);
const US_SITE = /^https:\/\/travel\.state\.gov\//; const UK_SITE = /^https:\/\/www\.gov\.uk\//;
const enough = <T>(list: T[], min: number, what: string) => { if (list.length < min) throw new Error(`${what}: only ${list.length} entries — the format may have changed`); return list; };
/** Minimum entries a download must have to count as complete (a truncated answer keeps the last good copy). Tests lower it. */
let MIN_ENTRIES = 100;

// ───────────────────────── United States ─────────────────────────
// Each advisory's Category holds the State Department's own two-letter code, which is not ISO 3166
// (DA is Denmark, UK the United Kingdom, CH China, GM Germany, AS Australia, AU Austria): reading it
// as ISO2 would put China's advice on Switzerland. The advisory's own address carries the ISO3 code
// (destination.dnk.html), which is what the terminal reads; a few places use codes of their own.
const US_SLUG: Record<string, string> = { XGZ: 'PSE', XWB: 'PSE', XKS: 'UNK', XQX: 'BES' };
export interface UsLight { title: string; link: string; category: string; updated: string; lead: string; /** The advisory's own "Some areas have increased risk." sentence, if it has one. */ someAreas: string; areaLines: string[] }
const AREA_RE = /^(?:level\s*[1-4]\s*:?\s*)?(do not travel to|reconsider travel to|exercise increased caution\s+(?:in|near|to|when|at|on|around|along|within))\b/i;
const areaLevel = (line: string): Tier | undefined => { const m = AREA_RE.exec(line); if (!m) return undefined; const p = m[1].toLowerCase(); return p.startsWith('do not') ? 4 : p.startsWith('reconsider') ? 3 : 2; };
/** The State Department's sentence for advisories with a higher level in some areas. */
const SOME_AREAS = /\bsome areas have (?:an )?(?:increased|higher|specific)(?: crime)? risks?\b\.?/i;
/** The State Department gives an area its level with a reason ("… due to crime", "for any reason") or as a
 *  heading over the places ("Do Not Travel to:"). A sentence with neither is advice inside a section, not a
 *  level for an area: Kuwait's landmine bullet "Do not travel to areas that are “off the beaten path.”" is not
 *  a Level 4 for part of Kuwait. */
const DESIGNATES = /\b(?:due to|because of|for any reason)\b/i;
/** Lines that give a level for some areas. A heading ("Do Not Travel to:") takes the line after it. */
function areaLinesOf(text: string) {
  const lines = text.split('\n'); const out: string[] = [];
  lines.forEach((l, i) => {
    if (!areaLevel(l)) return;
    const heading = /:$/.test(l) && !!lines[i + 1] && !areaLevel(lines[i + 1]);
    const line = heading ? `${l} ${lines[i + 1]}` : l;
    if (heading || DESIGNATES.test(line)) out.push(clip(line, 220));
  });
  return out.slice(0, 12);
}
/** What the cache keeps of the US answer: the fields the terminal reads, and of each advisory's
 *  text only its first sentence and the sentences that give a level for some areas. */
export function lightUs(raw: unknown): UsLight[] {
  if (!Array.isArray(raw)) throw new Error('US travel advisories: the answer is not a list');
  return raw.filter((e) => e && typeof e === 'object').map((e: any) => {
    const text = htmlText(e.Summary);
    return {
      title: str(e.Title), link: str(e.Link), category: Array.isArray(e.Category) ? str(e.Category[0]) : str(e.Category), updated: str(e.Updated || e.Published),
      lead: firstSentence(text), someAreas: SOME_AREAS.exec(text)?.[0] || '', areaLines: areaLinesOf(text),
    };
  });
}
const US_TITLE = /^(.*?)\s*[-–]\s*Level\s*([1-4])\s*:\s*(.+)$/i;
/** The advisory's date. The API writes a date at midnight UTC in US Eastern time ("2026-11-23T19:00:00-05:00"
 *  is the advisory of 24 November, as the State Department's own feed dates it): the UTC calendar date. */
export const usDate = (v: string) => isoUtc(v)?.slice(0, 10);
/** A country whose advice a government gives but the terminal could not read (an unknown status). */
export interface NotRead { iso3: string; name: string; why: string; url?: string; /** The government's own date for the advice it could not read. */ updated?: string }
export interface ParsedGov { advice: Map<string, Advice>; unmatched: string[]; unread: number; notRead?: NotRead[] }
export function parseUs(list: UsLight[]): ParsedGov {
  const unmatched: string[] = []; let unread = 0;
  type One = { iso3: string; bySlug: boolean; slug?: string; name: string; level: Tier; words: string; e: UsLight };
  const ones: One[] = [];
  for (const e of list) {
    const m = US_TITLE.exec(e.title);
    if (!m) { unread++; continue; }
    const name = m[1].replace(/\s+Travel Advisory$/i, '').trim();
    const level = Number(m[2]) as Tier;
    const slug = /destination\.([a-z]{3})\.html/i.exec(e.link)?.[1]?.toUpperCase();
    const viaSlug = slug ? (US_SLUG[slug] || (byIso3.has(slug) ? slug : undefined)) : undefined;
    const iso3 = viaSlug || nameIso3(name);
    if (!iso3) { unmatched.push(name || e.title); continue; }
    ones.push({ iso3, bySlug: !!viaSlug, slug: slug?.toLowerCase(), name, level, words: `Level ${level}: ${m[3].trim()}`, e });
  }
  const groups = new Map<string, One[]>();
  for (const o of ones) (groups.get(o.iso3) || groups.set(o.iso3, []).get(o.iso3)!).push(o);
  const advice = new Map<string, Advice>();
  for (const [iso3, g0] of groups) {
    // An advisory found only by its name (an old copy at another address) gives way to one found by its code.
    const g = g0.some((o) => o.bySlug) ? g0.filter((o) => o.bySlug) : g0;
    g.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
    const base = g[0];
    // Several advisories: each one's address code and level (xgz:4|xwb:3), so a retitled advisory is not a change.
    const a: Advice = { gov: 'US', code: g.length > 1 ? g.map((o) => `${o.slug || o.name}:${o.level}`).sort().join('|') : String(base.level), words: base.words, tier: base.level,
      updated: g.map((o) => usDate(o.e.updated)).filter(Boolean).sort().at(-1), reasons: base.e.lead || undefined, title: base.e.title, url: ownLink(base.e.link, US_SITE, GOVS.US.home), sourceId: GOVS.US.sourceId };
    if (g.length > 1) {
      // Several advisories for one country (Gaza and the West Bank): the lowest holds for all of it, the higher ones for their part.
      a.words = `${base.words} (${g.filter((o) => o.level === base.level).map((o) => o.name).join('; ')})`;
      const higher = g.filter((o) => o.level > base.level);
      if (higher.length) a.parts = { tier: higher.at(-1)!.level, words: higher.map((o) => `${o.name}: ${o.words}`).join(' · '), areas: higher.map((o) => ({ name: o.name, words: o.words, tier: o.level, url: ownLink(o.e.link, US_SITE, GOVS.US.home) })) };
    } else {
      // A line about the whole country ("Exercise increased caution in Denmark…") is not about some areas.
      const self = new RegExp(`^(?:level\\s*[1-4]\\s*:?\\s*)?(?:do not travel to|reconsider travel to|exercise increased caution\\s+\\w+)\\s+(?:the\\s+)?(?:mainland\\s+)?${base.name.replace(/^the\s+/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      const lines = base.e.areaLines.filter((l) => !self.test(l)).map((l) => ({ l, t: areaLevel(l)! })).filter((x) => x.t > base.level);
      const areaTop = lines.length ? Math.max(...lines.map((x) => x.t)) as Tier : undefined;
      if (areaTop) a.parts = { tier: areaTop, words: `Some areas: ${tierWordsUs(areaTop)}`, areas: lines.filter((x) => x.t === areaTop).slice(0, 3).map((x) => ({ words: x.l, tier: x.t })) };
      else if (base.e.someAreas && base.level < 4) a.parts = { words: `${base.e.someAreas.replace(/^s/, 'S').replace(/\.?$/, '.')} The advisory says which.` };
    }
    advice.set(iso3, a);
  }
  return { advice, unmatched, unread };
}
const tierWordsUs = (t: Tier) => TIERS.find((x) => x.tier === t)!.members.US!;

// ───────────────────────── Canada ─────────────────────────
export interface CaLight { code: string; name: string; state: number; regional: boolean; published: string; words: string; slug: string; update: string; updateType: string }
const CA_WORDS = ['Exercise normal security precautions', 'Exercise a high degree of caution', 'Avoid non-essential travel', 'Avoid all travel'];
export function lightCa(raw: any): { generated?: string; entries: CaLight[] } {
  const data = raw?.data;
  if (!data || typeof data !== 'object') throw new Error('Canada travel advice: no data object in the answer');
  const entries: CaLight[] = [];
  for (const [k, v] of Object.entries<any>(data)) {
    if (!v || typeof v !== 'object') continue;
    entries.push({ code: str(v['country-iso'] || k), name: str(v.eng?.name || v['country-eng']), state: Number(v['advisory-state']), regional: Number(v['has-regional-advisory']) === 1,
      published: isoUtc(v['date-published']?.asp) || isoUtc(v['date-published']?.date) || '', words: str(v.eng?.['advisory-text']), slug: str(v.eng?.['url-slug']),
      update: str(v.eng?.['recent-updates']), updateType: str(v['recent-updates-type']) });
  }
  // When Canada generated the file: its timestamp (seconds), not its date text, which has no time zone.
  const gen = Number(raw?.metadata?.generated?.timestamp);
  return { generated: Number.isFinite(gen) && gen > 0 ? isoUtc(gen * 1000) : undefined, entries };
}
/** Regional entries Canada lists on their own (the Azores, the Canary Islands): parts of a country. */
const CA_AREA: Record<string, string> = { IC: 'ESP' };
/** Places an entry covers besides its own code: Canada's "Israel and Palestine" (IL) covers both. */
const caAlso = (e: CaLight) => (/\b(palestin|west bank|gaza)/i.test(e.name) ? ['PSE'] : []);
export function parseCa(light: { entries: CaLight[] }): ParsedGov {
  const unmatched: string[] = []; let unread = 0;
  const advice = new Map<string, Advice>(); const areas: { iso3: string; e: CaLight }[] = []; const also: [string, Advice][] = [];
  const caTier = (s: number) => (s + 1) as Tier;
  for (const e of light.entries) {
    if (!Number.isInteger(e.state) || e.state < 0 || e.state > 3 || !e.code) { unread++; continue; }
    const sub = /^([A-Z]{2})-[A-Z0-9]{1,3}$/.exec(e.code);
    if (sub || CA_AREA[e.code]) { const iso3 = CA_AREA[e.code] || iso3OfIso2(sub![1]); if (iso3) areas.push({ iso3, e }); else unmatched.push(e.name || e.code); continue; }
    const iso3 = iso3OfIso2(e.code) || nameIso3(e.name);
    if (!iso3) { unmatched.push(e.name || e.code); continue; }
    const a: Advice = { gov: 'CA', code: `${e.state}${e.regional ? '+regional' : ''}`, words: e.words || `${CA_WORDS[e.state]}${e.regional ? ' (with regional advisories)' : ''}`, tier: caTier(e.state),
      updated: e.published || undefined, updateNote: [e.updateType, e.update].filter((x, i, arr) => x && arr.indexOf(x) === i).join(': ') || undefined,
      url: e.slug ? `https://travel.gc.ca/destinations/${encodeURIComponent(e.slug)}` : GOVS.CA.home, sourceId: GOVS.CA.sourceId };
    if (e.regional) a.parts = { words: 'Regional advisories for parts of the country (their levels are not in the open data)' };
    advice.set(iso3, a);
    for (const x of caAlso(e)) if (x !== iso3) also.push([x, { ...a, words: `${a.words} — given for ${e.name}` }]);
  }
  for (const [x, a] of also) if (!advice.has(x)) advice.set(x, a); // a country's own entry, if it has one, comes first
  for (const { iso3, e } of areas) {
    const a = advice.get(iso3); if (!a) continue;
    if (caTier(e.state) > a.tier) {
      const area = { name: e.name, words: e.words || CA_WORDS[e.state], tier: caTier(e.state), url: e.slug ? `https://travel.gc.ca/destinations/${encodeURIComponent(e.slug)}` : undefined };
      const list = [...(a.parts?.areas || []), area];
      a.parts = { tier: Math.max(...list.map((x) => x.tier || 1)) as Tier, words: [a.parts?.words, ...list.map((x) => `${x.name}: ${x.words}`)].filter(Boolean).join(' · '), areas: list };
      a.code += `+${e.code}:${e.state}`;
    }
  }
  return { advice, unmatched, unread };
}

// ───────────────────────── United Kingdom ─────────────────────────
export interface UkIndexEntry { slug: string; name: string; updatedAt: string; change: string; webUrl: string }
export interface UkDoc {
  slug: string; title: string; updatedAt: string; reviewedAt?: string; statuses: string[]; change: string; webUrl: string;
  /** The reader that read it (2: reads the FCDO's own words about where it advises against travel). */
  reader?: number;
  /** The FCDO's text about where it advises against travel was found and read. */
  textRead?: boolean;
  /** That text advises against travel to the whole country except some areas (Sudan, Libya, Somalia…),
   *  which a status for parts cannot say: the step, and the FCDO's own sentence. */
  wholeTier?: 3 | 4; wholeWords?: string;
}
/** Documents read before this reader are read once more when their status is for parts of a country. */
export const UK_READER = 2;
/** A stored UK document: what was read, when, and the index time it was read for. */
export interface UkStored extends UkDoc { name: string; indexAt: string; fetchedAt: string }
export function lightUkIndex(raw: any): UkIndexEntry[] {
  const kids = raw?.links?.children;
  if (!Array.isArray(kids)) throw new Error('GOV.UK travel advice index: no list of countries');
  // A page GOV.UK marks withdrawn is no longer the FCDO's current advice.
  return kids.filter((c: any) => c && c.withdrawn !== true).map((c: any) => ({ slug: str(c?.details?.country?.slug), name: str(c?.details?.country?.name || c?.title), updatedAt: isoUtc(c?.public_updated_at) || '', change: str(c?.details?.change_description), webUrl: str(c?.web_url) }))
    .filter((c) => c.slug && /^[a-z0-9-]+$/.test(c.slug));
}
export function lightUkDoc(raw: any): UkDoc {
  const d = raw?.details;
  if (!d || !Array.isArray(d.alert_status) || !d.country?.slug) throw new Error('GOV.UK travel advice: no alert status in the document');
  const text = ukAgainstText(d);
  const whole = text ? wholeCountryAdvice(text, str(d.country.name) || str(raw.title)) : undefined;
  return { slug: str(d.country.slug), title: str(raw.title), updatedAt: isoUtc(raw.public_updated_at) || '', reviewedAt: isoUtc(d.reviewed_at), statuses: d.alert_status.map(str).filter(Boolean), change: str(d.change_description), webUrl: str(raw.web_url) || `https://www.gov.uk${str(raw.base_path)}`,
    reader: UK_READER, ...(text ? { textRead: true } : {}), ...(whole ? { wholeTier: whole.tier, wholeWords: whole.words } : {}) };
}
/** The FCDO's own words about where it advises against travel: the part of the advice that says so
 *  ("warnings-and-insurance" first), as plain text. Undefined when no part says it. */
export function ukAgainstText(details: any): string | undefined {
  const parts: any[] = Array.isArray(details?.parts) ? details.parts : [];
  const bodyOf = (p: any) => (Array.isArray(p?.body) ? p.body.map((x: any) => str(x?.content)).join(' ') : str(p?.body));
  const ordered = [...parts.filter((p) => p?.slug === 'warnings-and-insurance'), ...parts.filter((p) => p?.slug !== 'warnings-and-insurance')];
  for (const p of ordered) { const t = htmlText(bodyOf(p)).replace(/\n/g, ' '); if (/advises against/i.test(t)) return t; }
  return undefined;
}
/** Whether the FCDO's text advises against travel to the whole country (but for some areas): "against
 *  all travel to Sudan", "to the whole of the Central African Republic", "to all other regions of
 *  Ukraine", "all but essential travel to the rest of Eritrea". Not "to parts of", "within 10km of",
 *  "to Sudan's border", "to the Djibouti-Eritrea border" or the remainder of a region. The strongest
 *  such sentence wins. */
export function wholeCountryAdvice(text: string, country: string): { tier: 3 | 4; words: string } | undefined {
  const names = [...new Set([country, country.replace(/\s*\(.*?\)\s*/g, ' ').trim()].filter(Boolean))].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\b(all but essential|all) travel to (?:the whole of |all of |all other (?:areas|regions|parts) of |the rest of |the remainder of )?(?:the )?(?:${names.join('|')})\\b(?![-‐–]|\\s*(?:’|')s\\b|\\s+(?:borders?|border areas?|regions?|provinces?|states?|side|coast|frontier)\\b)`, 'gi');
  let best: { tier: 3 | 4; words: string } | undefined;
  for (const m of text.matchAll(re)) {
    const tier = m[1].toLowerCase() === 'all' ? 4 : 3;
    if (best && best.tier >= tier) continue;
    // The FCDO's sentence, as written (the advice it is in is linked).
    const start = Math.max(text.lastIndexOf('. ', m.index!) + 2, text.toLowerCase().lastIndexOf('fcdo', m.index!), 0);
    const end = text.indexOf('.', m.index! + m[0].length);
    best = { tier, words: clip(text.slice(start, end > 0 ? end + 1 : undefined).trim(), 260) };
  }
  return best;
}
/** The countries whose document must be read: new in the index, or updated since it was last read. */
export function ukToRead(index: UkIndexEntry[], stored: Record<string, UkStored>): string[] {
  const reread = (d: UkStored) => (d.reader ?? 1) < UK_READER && d.statuses.some((x) => /_to_parts$/.test(x));
  return index.filter((c) => !stored[c.slug] || stored[c.slug].indexAt !== c.updatedAt || reread(stored[c.slug])).map((c) => c.slug);
}
// Pages that cover several places, and names the country matcher does not know.
const UK_SLUGS: Record<string, string[]> = {
  'st-martin-and-st-barthelemy': ['MAF', 'BLM'], 'cook-islands-tokelau-and-niue': ['COK', 'TKL', 'NIU'], 'bonaire-st-eustatius-saba': ['BES'], 'pitcairn-island': ['PCN'], 'myanmar': ['MMR'],
  'st-maarten': ['SXM'], 'st-kitts-and-nevis': ['KNA'], 'st-lucia': ['LCA'], 'st-pierre-and-miquelon': ['SPM'], 'st-vincent-and-the-grenadines': ['VCT'],
  'antarctica-british-antarctic-territory': ['ATA'], 'st-helena-ascension-and-tristan-da-cunha': ['SHN'],
};
const UK_PHRASE: Record<string, { tier: Tier; parts: boolean; words: string }> = {
  avoid_all_travel_to_whole_country: { tier: 4, parts: false, words: 'Advises against all travel to the whole country' },
  avoid_all_but_essential_travel_to_whole_country: { tier: 3, parts: false, words: 'Advises against all but essential travel to the whole country' },
  avoid_all_travel_to_parts: { tier: 4, parts: true, words: 'Advises against all travel to parts of the country' },
  avoid_all_but_essential_travel_to_parts: { tier: 3, parts: true, words: 'Advises against all but essential travel to parts of the country' },
};
/** Statuses the terminal does not know: that advice is "not read" (missing), never guessed. */
export const ukUnknown = (doc: UkDoc) => doc.statuses.filter((s) => !UK_PHRASE[s]);
export function ukAdviceOf(doc: UkDoc): Advice {
  const known = doc.statuses.filter((s) => UK_PHRASE[s]);
  const statusWhole = known.map((s) => UK_PHRASE[s]).filter((p) => !p.parts).sort((a, b) => b.tier - a.tier)[0];
  const forParts = known.map((s) => UK_PHRASE[s]).filter((p) => p.parts).sort((a, b) => b.tier - a.tier);
  // A status for parts only, while the FCDO's own text advises against travel to the whole country
  // except some areas (Sudan): the text decides the step for the whole country.
  const textWhole = !statusWhole && forParts.length && doc.wholeTier
    ? { tier: doc.wholeTier as Tier, words: `Advises against ${doc.wholeTier === 4 ? 'all' : 'all but essential'} travel to the whole country, except areas its advice names` } : undefined;
  const whole = statusWhole || textWhole;
  const parts = forParts.filter((p) => p.tier > (whole?.tier || 1));
  // Never "no advice against travel to the whole country" from a status for parts: with the FCDO's
  // text read, the rest of the country; without it, only what the status says.
  const words = whole?.words || (forParts.length ? (doc.textRead ? 'No advice against travel to the rest of the country' : 'No whole-country status') : 'No advice against travel');
  const a: Advice = { gov: 'UK', code: known.length ? [...known].sort().join('+') : 'none', words, tier: whole?.tier || 1,
    updated: doc.updatedAt || undefined, updateNote: doc.change || undefined, title: doc.title || undefined, url: ownLink(doc.webUrl, UK_SITE, `${GOVS.UK.home}/${encodeURIComponent(doc.slug)}`), sourceId: GOVS.UK.sourceId,
    ...(textWhole && doc.wholeWords ? { reasons: doc.wholeWords } : {}) };
  if (parts.length) a.parts = { tier: parts[0].tier, words: parts.length > 1 ? 'Advises against all travel to parts of the country, and against all but essential travel to other parts' : parts[0].words };
  return a;
}
export function parseUk(index: UkIndexEntry[], stored: Record<string, UkStored>): ParsedGov & { missing: string[] } {
  const unmatched: string[] = []; const missing: string[] = []; const notRead: NotRead[] = [];
  const advice = new Map<string, Advice>();
  for (const c of index) {
    const doc = stored[c.slug];
    if (!doc) { missing.push(c.name || c.slug); continue; }
    const isos = UK_SLUGS[c.slug] || [nameIso3(c.name)].filter(Boolean) as string[];
    if (!isos.length) { unmatched.push(c.name || c.slug); continue; }
    // A status the terminal does not know: shown as not read (missing), with the status, never as "no advice".
    const unknown = ukUnknown(doc);
    if (unknown.length) { for (const iso3 of isos) notRead.push({ iso3, name: c.name || c.slug, why: `not read: unknown status ${unknown.join(', ')}`, url: ownLink(doc.webUrl, UK_SITE, GOVS.UK.home), updated: doc.updatedAt || undefined }); continue; }
    for (const iso3 of isos) advice.set(iso3, ukAdviceOf(doc));
  }
  return { advice, unmatched, unread: notRead.length, missing, notRead };
}

// ───────────────────────── Germany ─────────────────────────
export interface DeLight { id: string; iso3: string; iso2: string; name: string; title: string; warning: boolean; partial: boolean; situation: boolean; situationPart: boolean; lastModified?: string; effective?: string }
const deTime = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? isoUtc(v < 1e11 ? v * 1000 : v) : undefined); // seconds (the documentation's example is in milliseconds)
export function lightDe(raw: any): DeLight[] {
  const r = raw?.response;
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('Auswärtiges Amt: no response object in the answer');
  const out: DeLight[] = [];
  for (const [id, v] of Object.entries<any>(r)) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !/^\d+$/.test(id)) continue;
    out.push({ id, iso3: str(v.iso3CountryCode).toUpperCase(), iso2: str(v.countryCode).toUpperCase(), name: str(v.countryName), title: str(v.title), warning: v.warning === true, partial: v.partialWarning === true,
      situation: v.situationWarning === true, situationPart: v.situationPartWarning === true, lastModified: deTime(v.lastModified), effective: deTime(v.effective) });
  }
  return out;
}
/** The Office's flags, verbatim, with a plain English gloss. The two "situation" flags are described
 *  by the Office's interface as COVID-19-related warnings, a meaning it says may change. */
export const DE_FLAGS = {
  warning: { de: 'Reisewarnung', en: 'travel warning: against travel to the whole country' },
  partial: { de: 'Teilreisewarnung', en: 'partial travel warning: against travel to parts of the country' },
  situation: { de: 'COVID-19-bedingte Reisewarnung', en: 'situation-related travel warning (the interface describes it as COVID-19-related)' },
  situationPart: { de: 'COVID-19-bedingte Teilreisewarnung', en: 'situation-related partial travel warning (described as COVID-19-related)' },
};
export function parseDe(list: DeLight[]): ParsedGov {
  const unmatched: string[] = []; const advice = new Map<string, Advice>();
  for (const e of list) {
    const iso3 = (byIso3.has(e.iso3) ? e.iso3 : undefined) || (e.iso2 ? iso3OfIso2(e.iso2) : undefined) || nameIso3(e.name);
    if (!iso3) { unmatched.push(e.name || e.iso3 || e.id); continue; }
    const flags = (['warning', 'situation', 'partial', 'situationPart'] as const).filter((f) => e[f]);
    const whole = flags.filter((f) => f === 'warning' || f === 'situation');
    const parts = flags.filter((f) => f === 'partial' || f === 'situationPart');
    const a: Advice = { gov: 'DE', code: flags.length ? flags.join('+') : 'none', words: whole.length ? whole.map((f) => `${DE_FLAGS[f].de} (${DE_FLAGS[f].en})`).join('; ') : 'No travel warning (no warning flag set)', tier: whole.length ? 4 : 1,
      updated: e.lastModified, title: e.title || undefined, url: `https://www.auswaertiges-amt.de/de/-/${e.id}`, sourceId: GOVS.DE.sourceId,
      updateNote: e.effective ? `In force since ${e.effective.slice(0, 10)}` : undefined };
    if (parts.length && !whole.length) a.parts = { tier: 4, words: parts.map((f) => `${DE_FLAGS[f].de} (${DE_FLAGS[f].en})`).join('; ') };
    advice.set(iso3, a);
  }
  return { advice, unmatched, unread: 0 };
}

// ───────────────────────── Loading ─────────────────────────
interface Load { ok: boolean; parsed?: ParsedGov & { missing?: string[] }; fetchedAt?: string; stale?: boolean; error?: string; extra?: { read: number; failed: string[]; wanted: number; generated?: string } }
const errText = (e: any) => String(e?.message || e).slice(0, 200);

type ReadOpts = { maxAgeSec?: number };
/** JSON from a conditional answer (NOT_MODIFIED passes through: the copy held stays, with a new retrieval time). */
const jsonOf = (t: string, what: string) => { try { return JSON.parse(t); } catch (e) { throw new Error(`${what}: the answer is not JSON: ${whatCameInstead(t, null, e)}`); } };
async function loadUs(): Promise<Load> {
  // No ETag or Last-Modified, and HEAD is refused: the whole list (about 490 KB) every two hours.
  try {
    const r = await cached(CACHE_KEYS.US, TTL_FULL_SEC, async () => enough(lightUs(await fetchJson(US_URL, {}, 30000)), MIN_ENTRIES, 'US travel advisories'), { grace: 0 });
    return { ok: true, parsed: parseUs(r.data), fetchedAt: r.fetchedAt, stale: r.stale };
  } catch (e) { return { ok: false, error: errText(e) }; }
}
async function loadCa(o: ReadOpts = {}): Promise<Load> {
  // Canada's file has an ETag and a Last-Modified: asked every hour, it answers 304 when unchanged.
  try {
    const r = await cached(CACHE_KEYS.CA, TTL_SEC, async (v?: Conditional) => {
      const t = await fetchConditional(CA_URL, v, {}, 30000);
      if (t === NOT_MODIFIED) return t;
      const l = lightCa(jsonOf(t, 'Canada travel advice')); enough(l.entries, MIN_ENTRIES, 'Canada travel advice'); return l;
    }, { grace: 0, maxAgeSec: o.maxAgeSec, conditional: true });
    return { ok: true, parsed: parseCa(r.data), fetchedAt: r.fetchedAt, stale: r.stale, extra: { read: 0, failed: [], wanted: 0, generated: r.data.generated } };
  } catch (e) { return { ok: false, error: errText(e) }; }
}
async function loadDe(): Promise<Load> {
  if (!germanyEnabled()) return { ok: false };
  try {
    const r = await cached(CACHE_KEYS.DE, TTL_FULL_SEC, async () => enough(lightDe(await fetchJson(DE_URL, {}, 30000)), MIN_ENTRIES, 'Auswärtiges Amt travel warnings'), { grace: 0 });
    return { ok: true, parsed: parseDe(r.data), fetchedAt: r.fetchedAt, stale: r.stale };
  } catch (e) { return { ok: false, error: errText(e) }; }
}
const UK_STORE = 'travel:uk:docs';
/** Run `fn` over `items`, `n` at a time (the network gate spaces the requests to the host). */
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}
async function loadUk(o: ReadOpts = {}): Promise<Load> {
  const stored = kvGet<Record<string, UkStored>>(UK_STORE, {});
  let idx: { data: UkIndexEntry[]; fetchedAt: string; stale: boolean };
  // The index has a (weak) ETag: asked every hour, it answers 304 when no country's advice changed.
  try {
    idx = await cached(CACHE_KEYS.UK, TTL_SEC, async (v?: Conditional) => {
      const t = await fetchConditional(UK_INDEX_URL, v, {}, 30000);
      if (t === NOT_MODIFIED) return t;
      return enough(lightUkIndex(jsonOf(t, 'GOV.UK travel advice index')), MIN_ENTRIES, 'GOV.UK travel advice index');
    }, { grace: 0, maxAgeSec: o.maxAgeSec, conditional: true });
  }
  catch (e) {
    // No index and no copy of it: the documents read before still say what the FCDO last advised.
    const docs = Object.values(stored);
    if (!docs.length) return { ok: false, error: errText(e) };
    return { ok: true, stale: true, error: errText(e), fetchedAt: docs.map((d) => d.fetchedAt).sort().at(-1),
      parsed: parseUk(docs.map((d) => ({ slug: d.slug, name: d.name, updatedAt: d.indexAt, change: d.change, webUrl: d.webUrl })), stored) };
  }
  const want = ukToRead(idx.data, stored);
  const failed: string[] = []; let read = 0;
  const entry = new Map(idx.data.map((c) => [c.slug, c]));
  await pool(want, 2, async (slug) => {
    try {
      const doc = lightUkDoc(await fetchJson(ukDocUrl(slug), {}, 30000));
      const c = entry.get(slug)!;
      stored[slug] = { ...doc, slug, name: c.name, indexAt: c.updatedAt, fetchedAt: new Date().toISOString() }; read++;
    } catch { failed.push(slug); }
  });
  let removed = 0;
  for (const slug of Object.keys(stored)) if (!entry.has(slug)) { delete stored[slug]; removed++; } // no longer in the index
  if (read || removed) kvSet(UK_STORE, stored);
  return { ok: true, parsed: parseUk(idx.data, stored), fetchedAt: idx.fetchedAt, stale: idx.stale, extra: { read, failed, wanted: want.length } };
}

// ───────────────────────── State, changes and history ─────────────────────────
export interface GovRun { ok: boolean; /** Not read yet, and a run is under way. */ loading?: boolean; at?: string; fetchedAt?: string; stale?: boolean; error?: string; count: number; unmatched: string[]; unread: number; missing?: string[]; read?: number; failed?: string[]; wanted?: number; generated?: string;
  /** Countries it gives advice for that the terminal could not read (an unknown status): missing, never "no advice". */ notRead?: NotRead[];
  /** The newest of its own dates (when it last updated any country's advice). */ newest?: string }
export interface ObservedChange { key: string; gov: Gov; iso3: string; dir: 'raised' | 'lowered' | 'changed'; from: string; to: string; fromTier: Tier; toTier: Tier; at?: string; seenAt: string; importance: number }
interface Snap { code: string; words: string; tier: Tier; partsTier?: Tier; partsWords?: string; parts?: boolean; updated?: string; updateNote?: string; url: string }
const LAST = 'travel:last'; const HISTORY = 'travel:history'; const FIRST = 'travel:firstRun';
const current: Record<Gov, Map<string, Advice>> = { US: new Map(), CA: new Map(), UK: new Map(), DE: new Map() };
const runs: Partial<Record<Gov, GovRun>> = {};
let builtAt: string | null = null;

const snap = (a: Advice): Snap => ({ code: a.code, words: a.words, tier: a.tier, partsTier: a.parts?.tier, partsWords: a.parts?.words, parts: !!a.parts, updated: a.updated, updateNote: a.updateNote, url: a.url });
/** How strong advice is, to say whether a change raised or lowered it: the whole country first, then its parts. */
const strength = (s: { tier: Tier; parts?: boolean; partsTier?: Tier }) => s.tier * 10 + (s.parts ? s.partsTier || 1 : 0);
/** Importance in the change feed, by the new advice: 8 against all travel, 7 reconsider or only
 *  essential travel, 6 against all travel to parts, 5 anything lower. Never below 5, so an alert rule
 *  at the default threshold (5) hears every raise and every lowering for the countries it follows,
 *  a lowering to normal precautions included. */
export function importanceOf(s: { tier: Tier; parts?: boolean | object; partsTier?: Tier }) {
  if (s.tier === 4) return 8;
  if (s.tier === 3) return 7;
  if (s.partsTier === 4) return 6;
  return 5;
}
const summary = (s: { words: string; partsWords?: string }) => clip(s.partsWords && !/regional advisories/i.test(s.words) ? `${s.words}; ${s.partsWords}` : s.words, 240);
const keyPart = (s: string) => s.toLowerCase().replace(/[^a-z0-9_+|:]+/g, '-').slice(0, 90);
export const changeKey = (gov: Gov, iso3: string, code: string, date?: string) => `travel:${gov}:${iso3}:${keyPart(code)}:${(date || '').slice(0, 10)}`;
const fmtDay = (iso?: string) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'an undated update');

/** Compare one government's new advice with what the terminal last saw. Countries it lists for the
 *  first time are a baseline, not a change; countries it stopped listing are dropped quietly. */
export function diffGov(gov: Gov, before: Record<string, Snap> | undefined, now: Map<string, Advice>, seenAt = new Date().toISOString()): { changes: Change[]; observed: ObservedChange[] } {
  const changes: Change[] = []; const observed: ObservedChange[] = [];
  if (!before) return { changes, observed };
  for (const [iso3, a] of now) {
    const old = before[iso3]; const s = snap(a);
    if (!old || old.code === s.code) continue;
    const dir = strength(s) > strength(old) ? 'raised' : strength(s) < strength(old) ? 'lowered' : 'changed';
    const key = changeKey(gov, iso3, s.code, s.updated);
    const name = countryName(iso3); const g = GOVS[gov];
    const importance = importanceOf(s);
    changes.push({
      key, kind: 'travel', entityIds: [`country:${iso3}`], sourceId: a.sourceId, quality: 'official', importance, url: a.url, at: a.updated && a.updated.length > 10 ? a.updated : seenAt,
      title: clip(`${g.name} ${dir} its travel advice for ${name}: now “${summary(s)}” (was “${summary(old)}”)`, 400),
      detail: clip(`${g.office}, advice dated ${fmtDay(a.updated)}.${a.updateNote ? ` What it says changed: ${a.updateNote}.` : ''} Each government’s advice reflects its own interests and consular capacity; levels are not comparable across governments.`, 1000),
    });
    observed.push({ key, gov, iso3, dir, from: summary(old), to: summary(s), fromTier: old.tier, toTier: s.tier, at: a.updated, seenAt, importance });
  }
  return { changes, observed };
}

/** The advice kept for the next comparison: what was read now and, for a country whose advice could not be read
 *  this time (a status the reader does not know), the last advice read, so that the next advice the terminal
 *  can read is compared with it instead of being taken as a first listing. */
export function nextSnaps(before: Record<string, Snap> | undefined, p: ParsedGov): Record<string, Snap> {
  const next: Record<string, Snap> = Object.fromEntries([...p.advice].map(([iso3, a]) => [iso3, snap(a)]));
  for (const n of p.notRead || []) if (!next[n.iso3] && before?.[n.iso3]) next[n.iso3] = before[n.iso3];
  return next;
}
/** A government's advice for a country that the reader could not read (a status it does not know): one "data"
 *  change per country and status, so the owner learns of it, while the page shows it as not read. */
export function notReadChanges(gov: Gov, list: NotRead[] = []): Change[] {
  return list.map((n) => ({
    key: `data:travel:${gov}:not-read:${n.iso3}:${keyPart(n.why.replace(/^not read: /, ''))}`, kind: 'data', entityIds: [`country:${n.iso3}`], sourceId: GOVS[gov].sourceId, quality: 'official', importance: 5,
    url: n.url || GOVS[gov].home, at: n.updated && n.updated.length > 10 ? n.updated : new Date().toISOString(),
    title: clip(`${GOVS[gov].name}: its travel advice for ${countryName(n.iso3)} could not be read (${n.why.replace(/^not read: /, '')})`, 300),
    detail: `${GOVS[gov].office}, advice dated ${fmtDay(n.updated)}. The terminal does not know this status, so the advice is shown as not read rather than guessed; the last advice it read stays the point of comparison. Read the advice on the government’s own page. Importance 5: a source the terminal depends on changed.`,
  }));
}

function applyLoad(gov: Gov, l: Load, last: Partial<Record<Gov, Record<string, Snap>>>, out: { changes: Change[]; observed: ObservedChange[] }) {
  const prevRun = runs[gov];
  if (!l.ok || !l.parsed) {
    // Nothing new: the advice the terminal already holds stays, with the reason it could not be refreshed.
    runs[gov] = { ...(prevRun || { count: 0, unmatched: [], unread: 0 }), ok: false, at: new Date().toISOString(), error: l.error, stale: !!prevRun?.fetchedAt };
    return;
  }
  const p = l.parsed;
  if (!l.stale) {
    const d = diffGov(gov, last[gov], p.advice);
    // A status the reader does not know is said once (not on a government's first read: that is its baseline).
    out.changes.push(...d.changes, ...(last[gov] ? notReadChanges(gov, p.notRead) : [])); out.observed.push(...d.observed);
    last[gov] = nextSnaps(last[gov], p);
  }
  current[gov] = p.advice;
  runs[gov] = { ok: true, at: new Date().toISOString(), fetchedAt: l.fetchedAt, stale: !!l.stale, error: l.error, count: p.advice.size, unmatched: p.unmatched, unread: p.unread, missing: p.missing, notRead: p.notRead, ...(l.extra || {}),
    newest: [...p.advice.values()].map((a) => a.updated).filter(Boolean).sort().at(-1) };
}

/** What a run found: changes recorded in the feed, and changes of advice seen (recorded or not). */
interface TravelRun { recorded: number; observed: number }
let running: Promise<TravelRun> | null = null;
/** One run: read every government (the UK only for countries that changed), record changes, tell open
 *  pages. With the job's context, Canada and the UK index are asked again every run (conditionally). */
export function refreshTravelAdvice(ctx?: Partial<Pick<JobContext, 'maxAgeSec' | 'lastSuccessAt' | 'gapMs'>>): Promise<TravelRun> {
  if (running) return running;
  running = (async () => {
    const last = kvGet<Partial<Record<Gov, Record<string, Snap>>>>(LAST, {});
    const out = { changes: [] as Change[], observed: [] as ObservedChange[] };
    const first = !builtAt;
    const o = { maxAgeSec: ctx?.maxAgeSec };
    const ukP = loadUk(o);
    const [us, ca, de] = await Promise.all([loadUs(), loadCa(o), loadDe()]);
    applyLoad('US', us, last, out); applyLoad('CA', ca, last, out);
    // Germany off: its last advice is forgotten too, so switching it on again later starts from a fresh
    // baseline instead of reporting, as new, every change it made while the terminal was not reading it.
    if (germanyEnabled()) applyLoad('DE', de, last, out); else { current.DE = new Map(); delete runs.DE; delete last.DE; }
    // The UK takes a minute on a first run (one document per country): show the others meanwhile.
    if (first && !builtAt) { builtAt = new Date().toISOString(); publishRun('travel', true); }
    applyLoad('UK', await ukP, last, out);
    kvSet(LAST, last);
    if (!kvGet<string | null>(FIRST, null) && GOV_IDS.some((g) => runs[g]?.ok)) kvSet(FIRST, new Date().toISOString());
    // After the terminal was off for six hours or more, advice a government changed meanwhile says it was found late.
    const lateSince = ctx?.lastSuccessAt && (ctx.gapMs ?? 0) >= 6 * 3600_000 ? ctx.lastSuccessAt : undefined;
    // The government's own date for each change (a date alone for the US and Canada's day).
    const dated = new Map(out.observed.map((o) => [o.key, Date.parse(o.at || o.seenAt)]));
    // Found late, a change is one point less important, but never below 5 (see importanceOf): an alert rule
    // at the default threshold still hears it, a lowering to normal precautions included. The floor is
    // lateChange's, so the text states the importance kept.
    const late = (c: Change) => lateChange(c, lateSince!, undefined, 5);
    const found = lateSince === undefined ? out.changes : out.changes.map((c) => ((dated.get(c.key) ?? Date.now()) < Date.now() - 2 * 3600_000 ? late(c) : c));
    const r = emitNew('travel', found, undefined, { minBaseline: 0 }); // the changes found this run (often none): the module keeps its own baseline
    if (out.observed.length) {
      const hist = kvGet<ObservedChange[]>(HISTORY, []);
      const have = new Set(hist.map((h) => h.key));
      const cutoff = new Date(Date.now() - 400 * 86400_000).toISOString();
      kvSet(HISTORY, [...out.observed.filter((o) => !have.has(o.key)), ...hist].filter((h) => h.seenAt >= cutoff).slice(0, 3000));
    }
    builtAt = new Date().toISOString();
    publishRun('travel', out.observed.length > 0 || first || !!r.recorded);
    return { recorded: r.recorded, observed: out.observed.length };
  })().finally(() => { running = null; });
  return running;
}

// ───────────────────────── Views ─────────────────────────
export interface CountryView {
  iso3: string; id: string; name: string; flag?: string;
  advice: Partial<Record<Gov, Advice>>;
  /** Highest step any government gives the whole country (the terminal's grouping). */
  highest?: { tier: Tier; key: string; label: string; govs: Gov[] };
  /** Highest step for any part of the country, counting advice for parts. */
  highestAny?: { tier: Tier; key: string; label: string; govs: Gov[] };
  /** Governments that advise more strongly for parts of the country than for all of it. */
  partsBy: Gov[];
  /** The most recent of the governments' own dates. */
  latest?: string;
}
const activeGovs = () => GOV_IDS.filter((g) => g !== 'DE' || germanyEnabled());
const top = (pairs: [Gov, Tier][]) => {
  if (!pairs.length) return undefined;
  const t = Math.max(...pairs.map((p) => p[1])) as Tier; const info = tierInfo(t);
  return { tier: t, key: info.key, label: info.label, govs: pairs.filter((p) => p[1] === t).map((p) => p[0]) };
};
export function viewOf(iso3: string): CountryView | undefined {
  const advice: Partial<Record<Gov, Advice>> = {};
  for (const g of activeGovs()) { const a = current[g].get(iso3); if (a) advice[g] = a; }
  const govs = Object.keys(advice) as Gov[];
  if (!govs.length) return undefined;
  const e = getEntity(`country:${iso3}`);
  return {
    iso3, id: `country:${iso3}`, name: e?.name || iso3, flag: e?.flag, advice,
    highest: top(govs.map((g) => [g, advice[g]!.tier])),
    highestAny: top(govs.map((g) => [g, Math.max(advice[g]!.tier, advice[g]!.parts?.tier || 1) as Tier])),
    partsBy: govs.filter((g) => advice[g]!.parts),
    latest: govs.map((g) => advice[g]!.updated).filter(Boolean).sort().at(-1),
  };
}
export function allViews(): CountryView[] {
  const isos = new Set<string>(); for (const g of activeGovs()) for (const k of current[g].keys()) isos.add(k);
  return [...isos].map((i) => viewOf(i)!).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}
export const travelReady = () => !!builtAt;
export const travelStatus = () => (builtAt ? { at: builtAt, governments: govStatus() } : null);
export function govStatus(now = Date.now()) {
  return GOV_IDS.map((g) => {
    const r = runs[g]; const enabled = g !== 'DE' || germanyEnabled();
    const old = !!r?.fetchedAt && now - Date.parse(r.fetchedAt) > STALE_AFTER_MS;
    // Not read yet while a run is under way (the UK's first read takes about a minute): loading, not failed.
    return { id: g, ...GOVS[g], plain: PLAIN[g], enabled, ...(r || ({ ok: false, count: 0, unmatched: [], unread: 0, loading: enabled && !!running } as GovRun)), stale: !!r && (!!r.stale || old || (!r.ok && !!r.fetchedAt)),
      ...(g === 'DE' ? { switchable: !envGermany(), switchedBy: envGermany() ? 'environment' : kvGet<{ on?: boolean } | null>(DE_KV, null)?.on ? 'app' : undefined, terms: DE_TERMS, contact: DE_CONTACT } : {}),
      ...(enabled ? {} : { why: 'Off. The Federal Foreign Office’s terms ask each user to write to it (www.diplo.de/kontakt), say where the data is shown, and confirm that they accept its terms. Once you have, switch it on on this page (or set TRAVEL_ADVICE_GERMANY=1): the next run reads it, with no restart.' }) };
  });
}
export const observedChanges = (o: { iso3?: string; days?: number } = {}) => {
  const since = new Date(Date.now() - (o.days ?? 90) * 86400_000).toISOString();
  return kvGet<ObservedChange[]>(HISTORY, []).filter((h) => h.seenAt >= since && (!o.iso3 || h.iso3 === o.iso3) && (h.gov !== 'DE' || germanyEnabled()))
    .map((h) => ({ ...h, name: countryName(h.iso3), flag: getEntity(`country:${h.iso3}`)?.flag }));
};
const lean = (a: Advice) => ({ gov: a.gov, code: a.code, words: a.words, tier: a.tier, parts: a.parts ? { tier: a.parts.tier, words: a.parts.words } : undefined, updated: a.updated, url: a.url, sourceId: a.sourceId });
const LOADING = 'Travel advice is still loading: the terminal reads the governments’ advice a few seconds after it starts (the first time, the UK’s takes about a minute).';
/** Countries a government gives advice for that could not be read, by government (missing, with why). */
const notReadOf = () => Object.fromEntries(activeGovs().map((g) => [g, runs[g]?.notRead || []]));
const meta = () => ({ governments: govStatus(), tiers: TIERS, caveat: CAVEAT, firstSeenAt: kvGet<string | null>(FIRST, null), builtAt, notRead: notReadOf() });

// ───────────────────────── Map layer ─────────────────────────
const PLAIN: Record<Gov, string> = { US: 'the US State Department', CA: 'Global Affairs Canada', UK: 'the UK’s Foreign, Commonwealth & Development Office', DE: 'Germany’s Federal Foreign Office' };
export const govNames = (ids: Gov[]) => (ids.length > 1 ? `${ids.slice(0, -1).map((g) => PLAIN[g]).join(', ')} and ${PLAIN[ids.at(-1)!]}` : ids.map((g) => PLAIN[g]).join(''));
const govWords = (a: Advice) => {
  // Germany's flags in German, with the short gloss: "Reisewarnung (travel warning)".
  const short = (w: string) => w.split('; ')[0].replace(/: [^)]*\)/, ')');
  if (a.gov === 'DE') return a.tier === 4 ? short(a.words) : a.parts ? short(a.parts.words) : 'no travel warning';
  const parts = a.parts ? (a.gov === 'US' ? (a.parts.areas?.some((x) => x.name) ? `; ${a.parts.words}` : a.parts.tier ? ` (some areas: Level ${a.parts.tier})` : ' (some areas higher)') : a.gov === 'UK' ? `; ${a.parts.words.replace(/^Advises /, '').replace(/ of the country/g, '')}` : a.gov === 'CA' && a.parts.tier ? ` (${a.parts.words.split(' · ').slice(1).join(' · ')})` : '') : '';
  return `${a.words}${parts}`;
};
/** Each government's words, then the most recent of their own dates for this country (the hover line on the map). */
export const detailLine = (v: CountryView) => `${clip((Object.keys(v.advice) as Gov[]).map((g) => `${GOVS[g].short}: ${govWords(v.advice[g]!)}`).join(' · '), 380)}${v.latest ? ` · last updated ${fmtDay(v.latest)}` : ''}`;
/** A retrieval time for a note: "29 Nov 2026, 18:00 UTC". */
const fmtStamp = (iso?: string) => (iso ? `${fmtDay(iso)}, ${iso.slice(11, 16)} UTC` : '');
export async function travelLayer(layer: string) {
  if (!builtAt) throw new Error(LOADING);
  const mode = layer === 'travel' ? 'whole' : layer === 'travel:parts' ? 'parts' : layer === 'travel:changes' ? 'changes' : null;
  if (!mode) throw new Error(`No travel advice layer is called “${layer}”: use travel, travel:parts or travel:changes`);
  // Only governments the terminal has read are counted and cited; any it has not read yet (still loading, or not
  // answering) are named in the note, and with none read the layer says so instead of showing an empty map.
  const on = govStatus().filter((g) => g.enabled);
  const st = on.filter((g) => g.fetchedAt); const unread = on.filter((g) => !g.fetchedAt);
  if (!st.length) throw new Error(`No government’s travel advice has been read yet (${unread.map((g) => `${g.short}: ${g.loading ? 'still loading' : clip(g.error || 'no answer', 90)}`).join('; ')}).`);
  const sourceIds = st.map((g) => g.sourceId);
  const fetched = st.map((g) => g.fetchedAt).filter(Boolean).sort() as string[];
  const stale = st.some((g) => g.stale);
  const names = govNames(st.map((g) => g.id));
  const notRead = unread.length ? ` Not read yet, so not counted: the advice of ${govNames(unread.map((g) => g.id))}.` : '';
  const read = ` Copies read from the governments on ${fmtStamp(fetched[0])}${fetched.length > 1 && fetched.at(-1)!.slice(0, 16) !== fetched[0].slice(0, 16) ? ` to ${fmtStamp(fetched.at(-1))}` : ''}${stale ? '; at least one is an older copy, as its government did not answer' : ''}.`;
  const values: Record<string, string> = {}; const detail: Record<string, string> = {};
  if (mode === 'changes') {
    const first = kvGet<string | null>(FIRST, null);
    const recent = observedChanges({ days: 30 });
    for (const c of recent) {
      if (c.dir === 'raised') values[c.iso3] = 'raised'; else if (c.dir === 'lowered' && values[c.iso3] !== 'raised') values[c.iso3] = 'lowered';
      const line = `${GOVS[c.gov].short} ${c.dir === 'raised' ? '▲ raised' : c.dir === 'lowered' ? '▼ lowered' : 'changed'} to “${c.to}” (${fmtDay(c.at || c.seenAt)})`;
      detail[c.iso3] = clip(detail[c.iso3] ? `${detail[c.iso3]} · ${line}` : line, 420);
    }
    for (const c of recent) if (c.dir === 'changed' && !values[c.iso3]) values[c.iso3] = 'changed';
    // Every other country a government lists: no change seen, which is not the same as no data.
    for (const v of allViews()) if (!values[v.iso3]) { values[v.iso3] = 'same'; detail[v.iso3] = clip(`No change seen in the last 30 days. Now: ${detailLine(v)}`, 420); }
    return { kind: 'categorical', label: 'Travel advice raised or lowered in the last 30 days (seen by the terminal)',
      categories: [{ key: 'raised', label: '▲ Raised by at least one government' }, { key: 'lowered', label: '▼ Lowered (none raised)' }, { key: 'changed', label: '• Changed, neither raised nor lowered' }, { key: 'same', label: 'No change seen' }],
      values, detail, sourceIds, fetchedAt: fetched[0], stale,
      note: `Changes the terminal saw between its hourly checks of ${names}${first ? `, watching since ${fmtDay(first)}` : ''}. The date shown is the government’s own. ${recent.length ? '' : 'No change seen in the last 30 days. '}A government lowering its advice is not a statement that a place is safe.${read}${notRead}` };
  }
  for (const v of allViews()) {
    const h = mode === 'parts' ? v.highestAny : v.highest; if (!h) continue;
    values[v.iso3] = h.key;
    detail[v.iso3] = detailLine(v);
  }
  return {
    kind: 'ordinal', label: mode === 'parts' ? 'Travel advice — highest of the governments’ advice for any part of the country' : 'Travel advice — highest of the governments’ advice for the whole country',
    categories: TIERS.map((t) => ({ key: t.key, label: t.label })), values, detail, sourceIds, fetchedAt: fetched[0], stale,
    note: `The strongest step that any of ${names} gives each country${mode === 'parts' ? ', counting advice for parts of it' : ''}. The steps are the terminal’s own grouping of their wording (WARN shows how): levels are not comparable across governments and reflect each one’s interests and consular capacity, not an objective measure of risk. Hover a country for each government’s words and the date of its latest update.${read}${notRead}`,
  };
}

// ───────────────────────── Routes and start ─────────────────────────
/** Switch Germany on or off (kept in the key-value store, read at every run: no restart). The environment
 *  variable, when set, wins. */
export function setGermany(on: boolean, by?: string) {
  if (envGermany()) return { on: true, by: 'environment' as const };
  kvSet(DE_KV, { on, at: new Date().toISOString(), ...(by ? { by } : {}) });
  if (started) runJobSoon('travel-advice', 1000);
  return { on, by: 'app' as const };
}
/** GET /api/travel (every country) and /api/travel/place/:id (one); POST /api/travel/germany (signed in). */
export function travelRoutes(api: Router) {
  api.post('/travel/germany', (req, res) => {
    const userId = (req as any).userId as string | undefined;
    if (!userId) return res.status(401).json({ error: 'Sign in to switch Germany’s travel warnings on or off' });
    const on = (req.body as any)?.on;
    if (typeof on !== 'boolean') return res.status(400).json({ error: 'Send { "on": true } or { "on": false }' });
    if (envGermany() && !on) return res.status(409).json({ error: 'TRAVEL_ADVICE_GERMANY is set for this server, so Germany stays on until it is removed' });
    res.json({ ...setGermany(on, userId), governments: govStatus() });
  });
  api.get('/travel', (_req, res) => {
    if (!builtAt) return res.status(503).json({ error: LOADING, ...meta() });
    res.json({ ...meta(), countries: allViews().map((v) => ({ ...v, advice: Object.fromEntries(Object.entries(v.advice).map(([g, a]) => [g, lean(a!)])) })), changes: observedChanges({ days: 90 }).slice(0, 200) });
  });
  api.get('/travel/place/:id', (req, res) => {
    const raw = String(req.params.id); const iso3 = (raw.startsWith('country:') ? raw.slice(8) : raw).toUpperCase();
    if (!/^[A-Z]{3}$/.test(iso3) || !byIso3.has(iso3)) return res.status(404).json({ error: 'Travel advice is given for countries only.' });
    if (!builtAt) return res.status(503).json({ error: LOADING, ...meta() });
    res.json({ ...meta(), iso3, name: countryName(iso3), view: viewOf(iso3) || null, changes: observedChanges({ iso3, days: 400 }) });
  });
}
/** What server/index.ts calls: the routes, and the job (a few seconds after start, then every hour). */
export function registerTravelRoutes(api: Router) { travelRoutes(api); startTravelAdvice(); }
/** Whether every government switched on was read afresh (a UK document that failed counts as not). */
const allFresh = (govs: { enabled: boolean; ok: boolean; stale: boolean; failed?: string[] }[]) => !govs.some((g) => g.enabled && (!g.ok || g.stale || (g.failed?.length ?? 0) > 0));
let started = false;
registerKey({ env: 'TRAVEL_ADVICE_GERMANY', label: 'German Federal Foreign Office travel warnings (terms)', required: false, kind: 'terms', isOn: germanyEnabled,
  unlocks: 'Germany as a fourth government in travel advice. Its open-data terms ask each user to write to the Office and accept them; once you have, switch it on on the travel advice page (or set this to 1).', signup: DE_TERMS });
export function startTravelAdvice() {
  if (started) return; started = true;
  // Governments update their advice any day. Canada and the UK are asked every hour with their own
  // validators (a 304 when nothing changed); the US list every two hours. A run in which a government
  // could not be read afresh is not fresh: the scheduler tries again after 5, 15 and 45 minutes.
  registerJob({
    id: 'travel-advice', label: 'Travel advice (US, Canada, UK, Germany)', group: 'world', everyMs: REFRESH_MS, firstDelayMs: 5000, sourceIds: GOV_IDS.map((g) => GOVS[g].sourceId),
    rhythm: 'each government updates its advice any day (Canada and the UK checked hourly, the US every two hours)', expectNewestDays: 14,
    run: async (ctx) => {
      const r = await refreshTravelAdvice(ctx);
      const govs = govStatus().filter((g) => g.enabled);
      if (govs.every((g) => !g.ok)) throw new Error(`no government could be read: ${govs.map((g) => `${g.short} ${g.error || 'not read'}`).join('; ')}`.slice(0, 300));
      const fetched = govs.map((g) => g.fetchedAt).filter(Boolean).sort() as string[];
      // The newest date is the oldest of the governments' own newest dates, so one that stopped updating shows.
      const dated = govs.filter((g) => g.newest).sort((a, b) => a.newest!.localeCompare(b.newest!));
      return {
        detail: govs.map((g) => `${g.short} ${g.ok ? `${g.count} countries${g.stale ? ' (older copy)' : ''}${g.unmatched?.length ? `, ${g.unmatched.length} not matched (${g.unmatched.slice(0, 3).join(', ')})` : ''}${g.notRead?.length ? `, ${g.notRead.length} not read (${g.notRead.slice(0, 2).map((x) => `${x.name}: ${x.why.replace(/^not read: /, '')}`).join('; ')})` : ''}${g.failed?.length ? `, ${g.failed.length} UK page${g.failed.length === 1 ? '' : 's'} not read` : ''}` : `failed${g.error ? ` (${g.error.slice(0, 60)})` : ''}`}`).join(' · ')
          + (dated.length ? `; latest updates: ${dated.map((g) => `${g.short} ${g.newest!.slice(0, 10)}`).join(', ')}` : '')
          + (r.recorded ? `; ${r.recorded} change${r.recorded === 1 ? '' : 's'} recorded` : ''),
        // A change of advice seen is new information (the Data page's "last new information"), recorded or not.
        fresh: allFresh(govStatus()), fetchedAt: fetched[0], newest: dated[0]?.newest, recorded: r.recorded, changed: r.recorded > 0 || r.observed > 0,
      };
    },
  });
}

registerChangeKind('travel', 'Travel advice changes', '🧳');
registerLayer('travel', (layer) => travelLayer(layer));
nameProvider('advice-us', 'US State Department travel advisories', GOVS.US.sourceId);
nameProvider('advice-ca', 'Government of Canada travel advice', GOVS.CA.sourceId);
nameProvider('advice-uk', 'UK FCDO foreign travel advice (GOV.UK)', GOVS.UK.sourceId);
nameProvider('advice-de', 'German Federal Foreign Office travel warnings', GOVS.DE.sourceId);

export const _test = {
  setMinEntries: (n: number) => { MIN_ENTRIES = n; },
  reset: () => { for (const g of GOV_IDS) current[g] = new Map(); for (const g of GOV_IDS) delete runs[g]; builtAt = null; iso2Index = null; },
  allFresh,
  /** As if a run had finished without reading anything (every government failing on a first start). */
  markBuilt: () => { builtAt = new Date().toISOString(); },
  runs: () => runs,
};
