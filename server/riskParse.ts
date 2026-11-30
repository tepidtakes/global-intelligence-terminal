// Country risk inputs: the readers and rules, as pure functions (no network, no database, no clock
// of their own), so the checks run them on saved answers.
//
//   • Our World in Data's grapher CSV of a chart (entity, code, year, the value column, OWID's
//     region): V-Dem's Electoral Democracy Index. Countries come with ISO codes; OWID's own codes
//     (OWID_KOS for Kosovo) and the parts V-Dem rates on their own (the West Bank and Gaza,
//     Somaliland, Zanzibar) are mapped here; regional averages are left out.
//   • The chart's metadata JSON: the citation, the dates of the last and next update, and the V-Dem
//     version as OWID states it in its long citation.
//   • A Worldwide Governance Indicators estimate with its standard error and the estimate five years
//     earlier: the 90% margin, the change, and whether the two 90% intervals overlap.
//   • The flagged-inputs rules (shared/risk.ts, flagRules), applied to one country’s inputs;
//   • how the background job reads a source’s edition dates (editionStep, needsNewEdition) and the
//     changes it records (a new edition, a revision within one), with the retry pace it asks for.
import { csvRecords } from './unrestParse.js';
import { CHANGE_YEARS, PV_FLAG_BELOW, WGI_SOURCE_ID, margin90, type Flag, type RiskRow, type VdemCell, type WgiCell } from '../shared/risk.js';

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// ───────────────────────── Our World in Data: the chart's CSV ─────────────────────────
/** OWID's own codes for places the terminal knows by another code. */
export const OWID_CODES: Record<string, string> = { OWID_KOS: 'UNK' };
/** Parts of a country V-Dem rates on their own, by OWID's entity name → the terminal's country. */
export const OWID_PARTS: Record<string, string> = { 'Palestine/West Bank': 'PSE', 'Palestine/Gaza': 'PSE', Somaliland: 'SOM', Zanzibar: 'TZA' };
export interface OwidSeries {
  column: string;
  /** ISO3 → year → value. Years before `minYear` are not kept. */
  byIso: Record<string, Record<string, number>>;
  /** ISO3 → the parts rated on their own, each with its values by year. */
  parts: Record<string, { name: string; byYear: Record<string, number> }[]>;
  /** The newest year any country has a value for. */
  latest?: string;
  /** Rows that could not be read (an empty value is missing, never 0). */
  skipped: { line: number; reason: string }[];
  /** Regional and world averages, left out. */
  aggregates: number;
}
/** Read a grapher CSV (`?csvType=full&useColumnShortNames=true`). Throws when the columns the
 *  terminal reads are not there: a renamed column must not read as "no data". */
export function parseOwidCsv(text: string, o: { column: string; minYear?: number; range?: [number, number] }): OwidSeries {
  const recs = csvRecords(String(text || ''));
  const head = (recs[0] || []).map((h) => h.trim());
  const at = (name: string) => head.indexOf(name);
  const [ie, ic, iy, iv] = [at('entity'), at('code'), at('year'), at(o.column)];
  const lacking = [['entity', ie], ['code', ic], ['year', iy], [o.column, iv]].filter(([, i]) => (i as number) < 0).map(([n]) => n);
  if (lacking.length) throw new Error(`The chart’s CSV has no ${lacking.join(', ')} column (it has: ${head.join(', ').slice(0, 160) || 'nothing'})`);
  const out: OwidSeries = { column: o.column, byIso: {}, parts: {}, skipped: [], aggregates: 0 };
  const minYear = o.minYear ?? 0;
  for (let i = 1; i < recs.length; i++) {
    const r = recs[i];
    if (!r.length || (r.length === 1 && !r[0].trim())) continue;
    const entity = (r[ie] || '').trim(); const code = (r[ic] || '').trim(); const yearText = (r[iy] || '').trim(); const raw = (r[iv] ?? '').trim();
    if (!/^-?\d{1,4}$/.test(yearText)) { out.skipped.push({ line: i + 1, reason: `year “${yearText.slice(0, 20)}” is not a year` }); continue; }
    const year = Number(yearText);
    if (year < minYear) continue;
    const part = OWID_PARTS[entity];
    const iso = part ? undefined : /^[A-Z]{3}$/.test(code) ? code : OWID_CODES[code];
    if (!part && !iso) { out.aggregates++; continue; }
    if (raw === '') { out.skipped.push({ line: i + 1, reason: `${entity}, ${year}: no value` }); continue; }
    const v = Number(raw);
    if (!Number.isFinite(v)) { out.skipped.push({ line: i + 1, reason: `${entity}, ${year}: “${raw.slice(0, 20)}” is not a number` }); continue; }
    if (o.range && (v < o.range[0] || v > o.range[1])) { out.skipped.push({ line: i + 1, reason: `${entity}, ${year}: ${v} is outside ${o.range[0]} to ${o.range[1]}` }); continue; }
    if (part) {
      const list = out.parts[part] ||= [];
      const p = list.find((x) => x.name === entity) || (list.push({ name: entity, byYear: {} }), list.at(-1)!);
      p.byYear[String(year)] = v;
      continue;
    }
    (out.byIso[iso!] ||= {})[String(year)] = v;
  }
  out.latest = Object.values(out.byIso).flatMap((y) => Object.keys(y)).sort().at(-1);
  return out;
}

export interface OwidMeta { title?: string; citation?: string; citationLong?: string; lastUpdated?: string; nextUpdate?: string; timespan?: string; version?: string; description?: string; fullMetadata?: string }
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}/.test(str(v)) ? str(v).slice(0, 10) : undefined);
/** The chart's metadata (`<chart>.metadata.json`): the column's citation and dates, and the version
 *  of the producer's data as OWID's long citation states it (“Democracy report v16”). */
export function parseOwidMeta(json: any, column: string): OwidMeta {
  const col = json?.columns?.[column];
  if (!col || typeof col !== 'object') throw new Error(`The chart’s metadata says nothing about the column ${column}`);
  const long = str(col.citationLong);
  const version = /“[^”]*\b(v\d{1,3})\b[^”]*”/i.exec(long)?.[1] || /\b(v\d{1,3})\b/.exec(long)?.[1];
  const full = str(col.fullMetadata);
  return {
    title: str(col.titleShort) || str(json?.chart?.title) || undefined, citation: str(col.citationShort) || str(json?.chart?.citation) || undefined, citationLong: long || undefined,
    lastUpdated: day(col.lastUpdated), nextUpdate: day(col.nextUpdate), timespan: str(col.timespan) || undefined, version,
    description: str(col.descriptionShort) || undefined,
    // Only OWID's own API is followed for the full metadata, whatever the answer says.
    fullMetadata: /^https:\/\/api\.ourworldindata\.org\/v1\/indicators\/\d+\.metadata\.json$/.test(full) ? full : undefined,
  };
}
/** The producer's version in OWID's full metadata (origins[].versionProducer), when the citation lacks it. */
export const versionOf = (full: any) => (Array.isArray(full?.origins) ? full.origins.map((o: any) => str(o?.versionProducer)).find(Boolean) : undefined) as string | undefined;

/** A country's index: its latest year, and the change from five years before that. */
export function vdemCell(byYear: Record<string, number> | undefined, years = CHANGE_YEARS): VdemCell | null {
  if (!byYear) return null;
  const y = Object.keys(byYear).sort().at(-1);
  if (!y) return null;
  const p = String(Number(y) - years);
  const prev = byYear[p];
  return { v: byYear[y], y, ...(prev != null ? { prev: { v: prev, y: p }, d: round(byYear[y] - prev, 3) } : {}) };
}

// ───────────────────────── Worldwide Governance Indicators ─────────────────────────
type Val = { value: number; period: string } | null | undefined;
/** One estimate with its 90% margin (1.645 standard errors of the same year) and its change from the
 *  estimate exactly `years` earlier. `beyond`: the two years' 90% intervals do not overlap, the
 *  World Bank's own test for a change that is not just noise; unknown when a margin is missing. */
export function wgiCell(est: Val, se: Val, prev: Val, prevSe: Val, years = CHANGE_YEARS): WgiCell | null {
  if (!est || !Number.isFinite(est.value)) return null;
  const cell: WgiCell = { v: round(est.value), y: String(est.period) };
  if (se && String(se.period) === cell.y && Number.isFinite(se.value) && se.value >= 0) { cell.se = round(se.value); cell.m = round(margin90(se.value)); }
  const m = cell.m != null ? margin90(se!.value) : undefined;
  if (prev && Number.isFinite(prev.value) && Number(cell.y) - Number(prev.period) === years) {
    const pm = prevSe && String(prevSe.period) === String(prev.period) && Number.isFinite(prevSe.value) && prevSe.value >= 0 ? margin90(prevSe.value) : undefined;
    cell.prev = { v: round(prev.value), y: String(prev.period), ...(pm != null ? { m: round(pm) } : {}) };
    cell.d = round(est.value - prev.value);
    if (m != null && pm != null) cell.beyond = Math.abs(est.value - prev.value) > m + pm;
  }
  return cell;
}
/** "−1.69": two decimals with a real minus sign. */
export const fmtEst = (v: number) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${Math.abs(v).toFixed(2)}`;

// ───────────────────────── Flagged inputs ─────────────────────────
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthWords = (m: string) => { const [y, mo] = m.split('-'); return `${MON[Number(mo) - 1] || mo} ${y}`; };
const dayWords = (d: string) => { const [y, m, dd] = d.split('-'); return dd ? `${Number(dd)} ${MON[Number(m) - 1]} ${y}` : monthWords(d); };
export interface FlagContext { conflictsAt?: string; sanctionsAt?: string }
/** The flags a country's inputs raise under flagRules (shared/risk.ts). Each names its input, the value or event it
 *  rests on, its date and its source. A missing input raises nothing (and the screens say so). */
export function flagsOf(r: Pick<RiskRow, 'wgi' | 'unrest' | 'coups' | 'conflicts' | 'sanctions' | 'travel' | 'hazards'>, ctx: FlagContext = {}): Flag[] {
  const out: Flag[] = [];
  const pv = r.wgi.PV;
  if (pv && pv.v < PV_FLAG_BELOW) {
    const near = pv.m != null && pv.v + pv.m >= PV_FLAG_BELOW;
    out.push({ rule: 'pv', input: 'Governance (WGI)', text: `Political stability estimate ${fmtEst(pv.v)}${pv.m != null ? ` ± ${pv.m.toFixed(2)}` : ''} in ${pv.y}${near ? '; −1 lies within its 90% margin' : ''}`, date: pv.y, sourceId: WGI_SOURCE_ID });
  }
  if (r.unrest?.flagged.length) {
    const f = r.unrest.flagged;
    out.push({ rule: 'unrest', input: 'Reported unrest (IMF)', text: `Major unrest coded by the IMF in ${f.map((x) => `${monthWords(x.month)}${x.provisional ? ' (provisional)' : ''}`).join(', ')}`, date: f.at(-1)!.month, sourceId: 'imf-rsui' });
  }
  if (r.coups?.recentSuccessful.length) {
    const d = r.coups.recentSuccessful;
    out.push({ rule: 'coup', input: 'Coup attempts', text: `Successful coup${d.length > 1 ? 's' : ''} on ${d.map(dayWords).join(' and ')}`, date: d[0], sourceId: 'powell-thyne-coups' });
  }
  if (r.conflicts?.n) {
    out.push({ rule: 'conflict', input: 'Armed conflicts', text: `Ongoing: ${r.conflicts.items.slice(0, 3).map((c) => `${c.name} (${c.label.toLowerCase()})`).join('; ')}${r.conflicts.n > 3 ? ` and ${r.conflicts.n - 3} more` : ''}`, date: ctx.conflictsAt?.slice(0, 10), sourceId: 'wikipedia-conflicts' });
  }
  if (r.sanctions?.by.UN?.length) {
    out.push({ rule: 'sanctions', input: 'Sanctions', text: `UN Security Council programme${r.sanctions.by.UN.length > 1 ? 's' : ''}: ${r.sanctions.by.UN.join(', ')}`, date: ctx.sanctionsAt?.slice(0, 10), sourceId: 'un-consolidated' });
  }
  if (r.travel?.against.length) {
    const a = r.travel.advice.filter((x) => r.travel!.against.includes(x.gov));
    const latest = a.map((x) => x.updated).filter(Boolean).sort().at(-1);
    out.push({ rule: 'travel', input: 'Travel advice', text: `Against all travel to the whole country: ${a.map((x) => `${x.short} (“${x.words}”)`).join('; ')}`, date: latest?.slice(0, 10), sourceId: a[0]?.sourceId || 'us-travel-advisories' });
  }
  if (r.hazards?.red) {
    const reds = r.hazards.items.filter((x) => x.level === 'Red');
    out.push({ rule: 'hazard', input: 'Disaster alerts', text: `Red alert${reds.length > 1 ? 's' : ''}: ${reds.slice(0, 2).map((x) => `${x.title} (${x.dates})`).join('; ')}`, date: reds[0]?.from.slice(0, 10), sourceId: 'gdacs' });
  }
  return out;
}

// ───────────────────────── Keeping itself current ─────────────────────────
/** "25 September 2026" from a day (or the first day of a month). */
export const dateWords = (d?: string) => (d && /^\d{4}-\d{2}/.test(d) ? dayWords(d.slice(0, 10)) : 'an unknown date');
/** "28 November 2026, 06:00 UTC": a retrieval time, the same in every time zone. */
export const whenUtc = (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? `${dateWords(new Date(Date.parse(iso)).toISOString().slice(0, 10))}, ${new Date(Date.parse(iso)).toISOString().slice(11, 16)} UTC` : 'at an unknown time');
/** JSON with every object's keys in order: the same figures give the same text whatever order the
 *  source listed them in (a fingerprint must not change because rows came back reordered). */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
/** What the job keeps of the edition it last saw of an annual source: the source's own update date
 *  (`edition`), when the job took it as the starting point or recorded it (`at`), the newest year its
 *  figures reach, how many countries they cover, for V-Dem the version and the next update OWID
 *  announces, and a fingerprint of the figures (`sig`). `checkedAt`: the last time the source's
 *  record was read and gave the same date. */
export interface EditionSeen { edition: string; at: string; checkedAt?: string; year?: string; countries?: number; version?: string; next?: string; sig?: string }
/** One round's reading of a source: the figures were read in full, every copy fresh and of the
 *  edition the source now gives (`carries`), their fingerprint and, for V-Dem, the version. */
export interface EditionReading { carries: boolean; sig?: string; version?: string }
export type EditionStep = 'pending' | 'baseline' | 'same' | 'revised' | 'new' | 'republished' | 'wait' | 'older';
/** What a fresh reading of a source's update date means against the edition held. Dates are
 *  YYYY-MM-DD and compare as text.
 *  • No edition held: `baseline` (kept silently as the starting point) once the figures are read in
 *    full and carry the date, else `pending` (a partial reading is never the starting point).
 *  • The same date: `same`, or `revised` when the figures read in full differ from those held (a
 *    correction made without a new date).
 *  • A later date: `new` (one change) once the figures carry it; `republished` when they are the
 *    same figures as before under a new date (and, for V-Dem, the same version): nothing to
 *    announce; `wait` while the figures read still carry the edition before.
 *  • An earlier date: `older`, ignored, so a server answering from two versions in turn never
 *    announces the same edition twice. */
export function editionStep(held: EditionSeen | undefined, edition: string, r: EditionReading): EditionStep {
  if (!held) return r.carries ? 'baseline' : 'pending';
  if (edition === held.edition) return r.carries && r.sig && held.sig && r.sig !== held.sig ? 'revised' : 'same';
  if (edition < held.edition) return 'older';
  if (!r.carries) return 'wait';
  return r.sig && held.sig && r.sig === held.sig && (r.version || '') === (held.version || '') ? 'republished' : 'new';
}
/** Whether a copy of a source's figures must be read again now: it carries an edition older than the
 *  one the source now gives, and either it was read before that edition's date or it is at least
 *  `minAgeMs` old (so a source that keeps serving the edition before is asked again at that pace,
 *  never in a loop). A copy whose edition is unknown is left to its weekly re-read. */
export function needsNewEdition(copyEdition: string | undefined, sourceEdition: string | undefined, copyFetchedAt: string, now: number, minAgeMs: number) {
  if (!copyEdition || !sourceEdition || copyEdition >= sourceEdition) return false;
  const at = Date.parse(copyFetchedAt);
  return !Number.isFinite(at) || at < Date.parse(`${sourceEdition}T00:00:00Z`) || now - at >= minAgeMs;
}
/** While a source lists an edition its figures do not carry yet, the job looks again after this long
 *  rather than at its next regular round, for at most WAIT_DAYS after the edition's date (then at
 *  the regular rounds: a source whose series never follow is not asked every hour for ever). */
export const WAIT_RETRY_MS = 3600_000;
export const WAIT_DAYS = 3;
export const waitingOn = (edition: string, now: number) => now - Date.parse(`${edition}T00:00:00Z`) < WAIT_DAYS * 86400_000;
/** A change found late (the terminal was not running, or could not read its sources, when the edition
 *  appeared): the detail says since when, and it matters one point less. The rule of lateChange in
 *  server/changes.ts when the platform package lands; the importance the detail states is restated
 *  here too, so the text never names another importance than the change has. */
export function lateChange<T extends { detail?: string; importance: number }>(c: T, since: string | number, what: string): T {
  const day = dateWords(new Date(typeof since === 'number' ? since : Date.parse(since)).toISOString().slice(0, 10));
  const importance = Math.max(1, c.importance - 1);
  const detail = (c.detail || '').replace(/\bImportance \d+: /, `Importance ${importance} (one lower, as it was found late): `);
  return { ...c, detail: `${detail ? `${detail} ` : ''}Found late: the terminal had not read ${what} since ${day}.`, importance };
}
/** An edition is found late when the job's last fresh round was before the edition's date and it is
 *  found more than this long after that date (the dates are days, in the publisher's time zone). */
export const LATE_AFTER_MS = 2 * 86400_000;
export const isLate = (edition: string, lastSuccessAt: number | undefined, now: number) => {
  const at = Date.parse(`${edition}T00:00:00Z`);
  return lastSuccessAt != null && lastSuccessAt < at && now - at > LATE_AFTER_MS;
};
/** The wait before the next round: the regular interval after a fresh round (or `askedMs`, when
 *  sooner, at least a minute); after `failures` failed or stale rounds in a row, 5, 15 and 45
 *  minutes, then a quarter of the interval (at most 6 hours), never longer than the interval. The
 *  scheduler's ladder, which replaces this when server/schedule.ts lands. */
export function nextRoundMs(fresh: boolean, failures: number, everyMs: number, askedMs?: number) {
  if (fresh) return Math.max(60_000, Math.min(everyMs, askedMs ?? everyMs));
  const ladder = [5, 15, 45].map((m) => m * 60_000);
  return Math.min(everyMs, ladder[Math.max(0, failures - 1)] ?? Math.min(everyMs / 4, 6 * 3600_000));
}

/** The kind of change a new edition is recorded as (registered in server/risk.ts). */
export const EDITION_KIND = 'governance';
export interface EditionChange { key: string; kind: string; entityIds: string[]; title: string; detail: string; url: string; sourceId: string; quality: 'estimate'; importance: number; at: string }
/** Importance 5: a new edition revises every country's figures, earlier years included, which anyone
 *  comparing countries needs to know; it is a publication, not an event in any country. */
export const EDITION_IMPORTANCE = 5;
/** Importance 3: figures corrected within an edition, without a new date: worth knowing when reading
 *  them, not news. */
export const REVISION_IMPORTANCE = 3;
const WGI_URL = 'https://www.worldbank.org/en/publication/worldwide-governance-indicators';
/** The World Bank's new Worldwide Governance Indicators edition: one change, keyed by the database's
 *  own update date, naming the edition and the years its estimates reach. `entityIds`: the World Bank
 *  and the countries the edition gives figures for (every one of them is revised). */
export function wgiEditionChange(o: { edition: string; held?: EditionSeen; year?: string; countries?: number; entityIds: string[] }): EditionChange {
  const before = o.held ? ` The edition held before, of ${dateWords(o.held.edition)}, ran to ${o.held.year || 'an unrecorded year'}${o.held.year && o.year && o.held.year === o.year ? ': this one revises the same years' : ''}.` : '';
  return {
    key: `governance:wgi:${o.edition}`, kind: EDITION_KIND, entityIds: o.entityIds,
    title: `World Bank: Worldwide Governance Indicators updated (${dateWords(o.edition)})`,
    detail: `The six governance estimates now run to ${o.year || 'an unstated year'}${o.countries ? ` for ${o.countries} economies` : ''}, each with its margin of error.${before} Each edition revises earlier years, so compare figures from one edition. The risk inputs, profiles and Governance map layers read this edition from now on. Importance ${EDITION_IMPORTANCE}: a new edition of figures every country is compared on.`,
    url: WGI_URL, sourceId: WGI_SOURCE_ID, quality: 'estimate', importance: EDITION_IMPORTANCE, at: `${o.edition}T00:00:00Z`,
  };
}
/** Our World in Data's new update of V-Dem's Electoral Democracy Index: one change, keyed by OWID's
 *  own update date, naming V-Dem's version and the next update OWID announces. `entityIds`: the
 *  countries the update gives figures for. */
export function vdemEditionChange(o: { edition: string; held?: EditionSeen; version?: string; year?: string; countries?: number; next?: string; chartUrl: string; entityIds: string[] }): EditionChange {
  const before = o.held ? ` The update held before, of ${dateWords(o.held.edition)}${o.held.version ? ` (V-Dem ${o.held.version})` : ''}, ran to ${o.held.year || 'an unrecorded year'}.` : '';
  return {
    key: `governance:vdem:${o.edition}`, kind: EDITION_KIND, entityIds: o.entityIds,
    title: `V-Dem’s Electoral Democracy Index updated by Our World in Data (${dateWords(o.edition)}${o.version ? `, V-Dem ${o.version}` : ''})`,
    detail: `The index now runs to ${o.year || 'an unstated year'}${o.countries ? ` for ${o.countries} countries` : ''}.${before}${o.next ? ` Our World in Data expects the next update on ${dateWords(o.next)}.` : ''} V-Dem’s data are CC BY-SA 4.0: anything built from them is shared under the same licence. Importance ${EDITION_IMPORTANCE}: a new edition of figures every country is compared on.`,
    url: o.chartUrl, sourceId: 'vdem-owid', quality: 'estimate', importance: EDITION_IMPORTANCE, at: `${o.edition}T00:00:00Z`,
  };
}
/** Figures that changed while the source's update date stayed the same: one change per distinct set
 *  of figures (keyed by the edition and their fingerprint, so the same figures are never announced
 *  twice), dated by the retrieval that found them. */
export function revisionChange(o: { source: 'wgi' | 'vdem'; edition: string; sig: string; fetchedAt: string; year?: string; countries?: number; heldCountries?: number; url: string; entityIds: string[] }): EditionChange {
  const who = o.source === 'wgi' ? 'World Bank: Worldwide Governance Indicators' : 'V-Dem’s Electoral Democracy Index (Our World in Data)';
  const n = o.countries != null && o.heldCountries != null && o.countries !== o.heldCountries ? ` They now cover ${o.countries} ${o.source === 'wgi' ? 'economies' : 'countries'} (${o.heldCountries} before).` : '';
  return {
    key: `governance:${o.source}:${o.edition}:revised:${o.sig.slice(0, 12)}`, kind: EDITION_KIND, entityIds: o.entityIds,
    title: `${who}: figures revised without a new edition date`,
    detail: `The figures read ${whenUtc(o.fetchedAt)} differ from those held, although the source still dates its edition ${dateWords(o.edition)}${o.year ? ` (figures to ${o.year})` : ''}.${n} The risk inputs, profiles and map show the figures as now published. Importance ${REVISION_IMPORTANCE}: a correction within an edition.`,
    url: o.url, sourceId: o.source === 'wgi' ? WGI_SOURCE_ID : 'vdem-owid', quality: 'estimate', importance: REVISION_IMPORTANCE, at: o.fetchedAt,
  };
}
