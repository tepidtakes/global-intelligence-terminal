// Currencies in use (connector 'currencies', weekly, and soon after each Wikidata countries run): each
// country's currency codes as the ISO 4217 maintenance agency (SIX) lists them, confirmed by Wikidata.
// The country dataset (world-countries 5.1.0, February 2025) still has Bulgaria on the lev, Curaçao and
// Sint Maarten on the Netherlands Antillean guilder and Sierra Leone on the old leone. Where ISO 4217
// and Wikidata agree (every code ISO lists for a country is among the codes Wikidata gives it today)
// and the dataset differs, the country's currencies and its "Currency" fact are replaced, with source
// iso-4217, the list's publication date and the retrieval time; where they disagree, the audit says so
// and nothing changes. The FX board, the currency layer, the cross table and the market watch read the
// codes from the graph, so they follow. The last agreed reading is kept (kv) and applied again when
// the terminal starts, before the sources are read again.
// The euro area is derived the same way: the EU members ISO 4217 lists with the euro. A member that
// adopts the euro is added to the terminal's euro-area list (EURO_AREA) and the audit says so; a
// member the list has that ISO no longer gives the euro is flagged, never removed silently.
import { cached, fetchConditional, NOT_MODIFIED, type Conditional } from '../cache.js';
import { getEntity, upsertEntity, listByType, normName, countryIdByName, findOrg, membersOf } from '../graph.js';
import { kvGet, kvSet, emitNew, type Change } from '../changes.js';
import { registerConnector, onConnectorRun } from './connectors.js';
import { runJobSoon, jobStatus, type JobContext } from '../schedule.js';
import { registerAuditCheck, type Issue } from '../consistency.js';
import { EURO_AREA } from '../markets.js';
import type { Fact } from '../../shared/types.js';

export const ISO_4217_URL = 'https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml';
const ISO_PAGE = 'https://www.six-group.com/en/products-services/financial-information/data-standards.html';

// ───────────────────────── The ISO 4217 list ─────────────────────────
export interface IsoEntry { country: string; name: string; code: string; number?: string; fund: boolean }
export interface IsoList { published?: string; entries: IsoEntry[] }
const unxml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").trim();
/** list-one.xml → its publication date (Pblshd) and one entry per country and currency. Entries with no
 *  code (Antarctica, Palestine: "no universal currency") are left out; funds (IsFund="true": the Swiss
 *  WIR franc, the US dollar next day, units of account) are kept but marked. */
export function parseIsoList(xml: string): IsoList {
  const published = /<ISO_4217[^>]*\bPblshd="(\d{4}-\d{2}-\d{2})"/.exec(xml)?.[1];
  const entries: IsoEntry[] = [];
  for (const m of xml.matchAll(/<CcyNtry>([\s\S]*?)<\/CcyNtry>/g)) {
    const tag = (t: string) => { const x = new RegExp(`<${t}([^>]*)>([^<]*)</${t}>`).exec(m[1]); return x ? { attrs: x[1], text: unxml(x[2]) } : undefined; };
    const code = tag('Ccy')?.text, country = tag('CtryNm')?.text, name = tag('CcyNm');
    if (!code || !/^[A-Z]{3}$/.test(code) || !country || !name) continue;
    entries.push({ country, name: name.text, code, number: tag('CcyNbr')?.text, fund: /IsFund="true"/i.test(name.attrs) });
  }
  return { published, entries };
}
/** ISO's country names are ISO 3166's, in capitals: "BOLIVIA (PLURINATIONAL STATE OF)", "KOREA (THE
 *  REPUBLIC OF)", "TANZANIA, UNITED REPUBLIC OF", "FALKLAND ISLANDS (THE) [MALVINAS]". The ways such a
 *  name is written elsewhere, to match it to a country. */
export function nameVariants(raw: string) {
  const n = raw.replace(/\s*\[[^\]]*\]/g, '').replace(/\s*\(THE\)\s*$/i, '').trim();
  const out = [n, n.replace(/[()]/g, ' ')];
  const p = /^(.*?) \((.*)\)$/.exec(n);
  if (p) { const [, a, b] = p; const inner = b.replace(/^THE /i, ''); out.push(`${inner} ${a}`, `${a}, ${inner}`); }
  const c = /^(.*), (.*)$/.exec(n);
  if (c) out.push(`${c[2]} ${c[1]}`);
  return [...new Set(out.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}
/** The bare name before a qualifier ("KOREA" of "KOREA (THE DEMOCRATIC PEOPLE’S REPUBLIC OF)",
 *  "TANZANIA" of "TANZANIA, UNITED REPUBLIC OF"): tried only after every full form, and only for a
 *  country no other entry of the list names in full (Korea and Congo each have two). */
const bareName = (raw: string) => /^(.*?) \(/.exec(raw)?.[1] ?? /^(.*?), /.exec(raw)?.[1];
/** Country names as the graph knows them (names, aliases, Wikidata's names in other languages), and the
 *  part of a name before a bracket ("Holy See" of "Holy See (Vatican City State)", which ISO writes
 *  "HOLY SEE (THE)") when no other country's name has that part. */
function nameIndex() {
  const idx = new Map<string, string>(); const before = new Map<string, Set<string>>();
  for (const e of listByType('country')) {
    if (!e.iso3) continue;
    for (const n of [e.name, ...(e.aliases || []), ...((e.attrs?.altNames as string[] | undefined) || [])]) {
      const k = normName(n); if (k.length > 2 && !idx.has(k)) idx.set(k, e.iso3);
      const b = /^(.+?)\s*\(/.exec(n)?.[1]; const kb = b ? normName(b) : ''; if (kb.length > 2) (before.get(kb) || before.set(kb, new Set()).get(kb)!).add(e.iso3);
    }
  }
  for (const [k, isos] of before) if (isos.size === 1 && !idx.has(k)) idx.set(k, [...isos][0]);
  return idx;
}
const lookup = (v: string, idx: Map<string, string>) => idx.get(normName(v)) || countryIdByName(v)?.slice(8);
export function matchCountry(raw: string, idx = nameIndex(), bare = true): string | undefined {
  for (const v of nameVariants(raw)) { const hit = lookup(v, idx); if (hit) return hit; }
  const b = bare ? bareName(raw) : undefined;
  return b ? lookup(b, idx) : undefined;
}

// ───────────────────────── What the country dataset said (before any change) ─────────────────────────
interface Cur { code: string; name: string; symbol?: string }
/** Each country's currencies as the country dataset gives them, taken when this module loads, before
 *  anything is applied: what "differs from the dataset" is measured against. */
const DATASET = new Map<string, Cur[]>();
const SYMBOL = new Map<string, string>();
for (const e of listByType('country')) {
  if (!e.iso3) continue;
  const list = ((e.attrs?.currencies || []) as Cur[]).map((c) => ({ code: c.code, name: c.name, ...(c.symbol ? { symbol: c.symbol } : {}) }));
  DATASET.set(e.iso3, list);
  for (const c of list) if (c.symbol && !SYMBOL.has(c.code)) SYMBOL.set(c.code, c.symbol);
}
const DATASET_FACT = new Map<string, Fact | undefined>();
for (const e of listByType('country')) if (e.iso3) DATASET_FACT.set(e.iso3, (e.facts || []).find((f) => f.label === 'Currency'));
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const listText = (codes: string[]) => (codes.length ? codes.join(', ') : 'none');
/** For the audit: codes in a fixed order (Wikidata's come in no set order), so a finding's words stay the
 *  same while it lasts and the hourly audit-to-feed job does not announce it again. */
const sortedText = (codes: string[]) => listText([...codes].sort());

// ───────────────────────── Reconciling the two sources ─────────────────────────
export interface Decision { iso3: string; iso: string[]; wd: string[]; dataset: string[]; agree: boolean; apply?: Cur[]; }
export interface Reading { published?: string; fetchedAt: string; wdAt?: string; decisions: Decision[]; unmatched: string[] }
/** For each country ISO 4217 lists: its codes (funds left out), Wikidata's current codes and the
 *  dataset's. They agree when every ISO code is among Wikidata's (Wikidata often also keeps codes no
 *  longer in use without an end date: Zimbabwe's eleven). Agreed codes that differ from the dataset are
 *  applied, the dataset's own currency first when it is still among them. */
export function reconcile(list: IsoList, fetchedAt: string, wdOf: (iso3: string) => string[] | undefined, idx = nameIndex(), wdAt?: string): Reading {
  const byIso = new Map<string, IsoEntry[]>(); const unmatched: string[] = [];
  // Full names first; a bare name only for a country no entry has named in full.
  const full = new Map<string, string>();
  for (const e of list.entries) if (!full.has(e.country)) { const iso3 = matchCountry(e.country, idx, false); if (iso3) full.set(e.country, iso3); }
  const named = new Set(full.values());
  for (const e of list.entries) {
    if (e.fund) continue;
    let iso3 = full.get(e.country);
    if (!iso3) { const b = matchCountry(e.country, idx); if (b && !named.has(b)) iso3 = b; }
    if (!iso3) { if (!unmatched.includes(e.country)) unmatched.push(e.country); continue; }
    (byIso.get(iso3) || byIso.set(iso3, []).get(iso3)!).push(e);
  }
  const decisions: Decision[] = [];
  for (const [iso3, entries] of byIso) {
    const iso = [...new Set(entries.map((e) => e.code))];
    const wd = wdOf(iso3) || []; const dataset = (DATASET.get(iso3) || []).map((c) => c.code);
    const agree = wd.length > 0 && iso.every((c) => wd.includes(c));
    const d: Decision = { iso3, iso, wd, dataset, agree };
    if (agree && !sameSet(iso, dataset)) {
      const ordered = [...dataset.filter((c) => iso.includes(c)), ...iso.filter((c) => !dataset.includes(c))];
      d.apply = ordered.map((code) => ({ code, name: entries.find((e) => e.code === code)!.name, ...(SYMBOL.get(code) ? { symbol: SYMBOL.get(code)! } : {}) }));
    }
    decisions.push(d);
  }
  return { published: list.published, fetchedAt, wdAt, decisions: decisions.sort((a, b) => a.iso3.localeCompare(b.iso3)), unmatched };
}

/** What is applied to one country, kept so a restart applies it again at once. */
interface Applied { codes: Cur[]; replaced: string[]; published?: string; fetchedAt: string; wdAt?: string }
const STORE_KV = 'currencies:applied';
const STATE_KV = 'currencies:state';
const fmtDay = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'an unknown date');
const datasetName = (iso3: string, code: string) => { const n = DATASET.get(iso3)?.find((x) => x.code === code)?.name; return n ? `${n} (${code})` : code; };
function applyOne(iso3: string, a: Applied) {
  const e = getEntity(`country:${iso3}`); if (!e) return false;
  const value = a.codes.map((c) => `${c.name} (${c.code})`).join(', ');
  const fact: Fact = { label: 'Currency', value, sourceId: 'iso-4217', quality: 'official', retrievedAt: a.fetchedAt, ...(a.published ? { asOf: a.published } : {}),
    note: `ISO 4217 list published ${fmtDay(a.published)}, read ${fmtDay(a.fetchedAt)}; Wikidata gives the same${a.wdAt ? ` (read ${fmtDay(a.wdAt)})` : ''}. The country dataset (world-countries) still listed ${a.replaced.map((c) => datasetName(iso3, c)).join(', ') || 'no currency'}.` };
  // The facts in their order, the currency one replaced in place (the graph merges facts by label).
  const facts = (e.facts || []).some((f) => f.label === 'Currency') ? (e.facts || []).map((f) => (f.label === 'Currency' ? fact : f)) : [...(e.facts || []), fact];
  upsertEntity({ id: e.id, type: e.type, name: e.name, depth: e.depth, facts, attrs: { currencies: a.codes, currencySource: { sourceId: 'iso-4217', published: a.published, retrievedAt: a.fetchedAt, wikidataAt: a.wdAt, replaced: a.replaced } } } as any);
  return true;
}
/** Put a country back on the dataset's currencies (the two sources no longer agree on a change). */
function restoreOne(iso3: string) {
  const e = getEntity(`country:${iso3}`); const fact = DATASET_FACT.get(iso3); if (!e) return;
  const facts = fact ? (e.facts || []).map((f) => (f.label === 'Currency' ? fact : f)) : e.facts;
  upsertEntity({ id: e.id, type: e.type, name: e.name, depth: e.depth, facts, attrs: { currencies: DATASET.get(iso3) || [], currencySource: undefined } } as any);
}
// The last agreed reading, applied as soon as the module loads (before the sources are read again).
for (const [iso3, a] of Object.entries(kvGet<Record<string, Applied>>(STORE_KV, {}))) applyOne(iso3, a);

// ───────────────────────── The euro area ─────────────────────────
interface EuroCheck { derived: string[]; added: string[]; notListed: { iso3: string; codes: string[] }[]; members: number }
/** The EU members whose ISO 4217 codes are the euro's, against the terminal's euro-area list. */
export function euroArea(decisions: Decision[], euMembers: string[]): EuroCheck {
  const derived = decisions.filter((d) => euMembers.includes(d.iso3) && d.iso.includes('EUR')).map((d) => d.iso3).sort();
  const added = derived.filter((iso3) => !EURO_AREA.includes(iso3) && decisions.find((d) => d.iso3 === iso3)?.agree);
  const notListed = EURO_AREA.filter((iso3) => !derived.includes(iso3)).map((iso3) => ({ iso3, codes: decisions.find((d) => d.iso3 === iso3)?.iso || [] }));
  return { derived, added, notListed, members: euMembers.length };
}

// ───────────────────────── The connector ─────────────────────────
interface State { reading?: Omit<Reading, 'decisions'> & { disagree: Decision[]; applied: string[]; agreeCount: number }; euro?: EuroCheck; euroAdded?: string[] }
let state: State = kvGet<State>(STATE_KV, {});
// Members added to the euro area by an earlier reading are in it again from the start.
for (const iso3 of state.euroAdded || []) if (!EURO_AREA.includes(iso3)) EURO_AREA.push(iso3);
async function isoList(ctx?: Pick<JobContext, 'maxAgeSec'>) {
  return cached('iso4217:list-one', 7 * 86400, async (v?: Conditional) => {
    const got = await fetchConditional(ISO_4217_URL, v, {}, 30000);
    if (got === NOT_MODIFIED) return NOT_MODIFIED;
    const list = parseIsoList(got);
    if (list.entries.length < 200 || !list.published) throw new Error(`The ISO 4217 list held ${list.entries.length} entries${list.published ? '' : ' and no publication date'}: not the whole list, so it is not used`);
    return list;
  }, { maxAgeSec: ctx?.maxAgeSec, grace: 0, conditional: true });
}
export async function refreshCurrencies(ctx?: Pick<JobContext, 'maxAgeSec'>) {
  const r = await isoList(ctx);
  const countries = listByType('country');
  const wdReady = countries.filter((e) => (e.attrs?.currencyCodesWd as string[] | undefined)?.length).length;
  if (wdReady < 100) return { waiting: true as const, waitingOn: { id: 'wikidata-countries', label: jobStatus('wikidata-countries')?.label ?? 'wikidata-countries' }, fetchedAt: r.fetchedAt, stale: true, published: r.data.published, wdReady };
  const wdAt = jobStatus('wikidata-countries')?.fetchedAt;
  const reading = reconcile(r.data, r.fetchedAt, (iso3) => getEntity(`country:${iso3}`)?.attrs?.currencyCodesWd as string[] | undefined, undefined, wdAt);
  const store = kvGet<Record<string, Applied>>(STORE_KV, {}); const nextStore: Record<string, Applied> = {};
  let changed = 0;
  for (const d of reading.decisions) {
    if (d.apply) {
      const a: Applied = { codes: d.apply, replaced: d.dataset.filter((c) => !d.iso.includes(c)), published: reading.published, fetchedAt: r.fetchedAt, wdAt };
      const before = store[d.iso3];
      if (!before || !sameSet(before.codes.map((c) => c.code), a.codes.map((c) => c.code))) changed++;
      applyOne(d.iso3, a); nextStore[d.iso3] = a;
    } else if (!d.wd.length && store[d.iso3] && sameSet(store[d.iso3].codes.map((c) => c.code), d.iso)) {
      // Wikidata gave no codes for this country this time (no answer for it, not a disagreement): the last
      // agreed reading stays while ISO 4217 still lists the same codes, rather than the package's old ones.
      nextStore[d.iso3] = store[d.iso3];
    }
  }
  // Applied before and not now (the two sources no longer agree, or the dataset caught up): back to the
  // dataset's codes; a disagreement shows in the audit.
  for (const iso3 of Object.keys(store)) if (!nextStore[iso3]) { restoreOne(iso3); changed++; }
  kvSet(STORE_KV, nextStore);
  // The euro area: added when both sources agree a member now uses the euro; flagged otherwise.
  const eu = findOrg('European Union'); const euMembers = eu ? membersOf(eu).map((id) => id.slice(8)) : [];
  let euro: EuroCheck | undefined;
  if (euMembers.length >= 20) {
    euro = euroArea(reading.decisions, euMembers);
    for (const iso3 of euro.added) EURO_AREA.push(iso3);
    state.euroAdded = [...new Set([...(state.euroAdded || []), ...euro.added])];
  }
  // One change per country whose agreed currencies are new to the terminal (a new edition, a changeover);
  // the first complete reading is the starting point, and a country back on the dataset's codes is not news.
  const items: Change[] = reading.decisions.filter((d) => d.agree).map((d) => {
    const codes = d.apply ? d.apply.map((c) => c.code) : d.iso;
    const name = getEntity(`country:${d.iso3}`)?.name || d.iso3;
    const names = (d.apply || codes.map((c) => ({ code: c, name: r.data.entries.find((e) => e.code === c)?.name || c }))).map((c: Cur) => `${c.name} (${c.code})`).join(', ');
    return { key: `currency:${d.iso3}:${codes.join('+')}`, kind: 'data', entityIds: [`country:${d.iso3}`], title: `${name}: the currency is now ${names}`,
      detail: `ISO 4217 (list published ${fmtDay(reading.published)}) and Wikidata both give ${listText(codes)}${d.dataset.length && !sameSet(codes, d.dataset) ? `; the country dataset listed ${listText(d.dataset)}` : ''}. Currency boards, the currency map layer and alerts follow. Importance 5: a country changed currency.`,
      url: ISO_PAGE, sourceId: 'iso-4217', quality: 'official', importance: 5, at: `${reading.published || r.fetchedAt.slice(0, 10)}T00:00:00Z` } satisfies Change;
  });
  const fed = emitNew('currencies', items, 1000, { minBaseline: 150 });
  // A country kept on its last agreed reading (Wikidata silent this time) is no disagreement for the audit.
  const disagree = reading.decisions.filter((d) => !d.agree && !sameSet(d.iso, d.dataset) && !(!d.wd.length && nextStore[d.iso3]));
  state = { reading: { published: reading.published, fetchedAt: reading.fetchedAt, wdAt, unmatched: reading.unmatched, disagree, applied: Object.keys(nextStore), agreeCount: reading.decisions.filter((d) => d.agree).length }, euro, euroAdded: state.euroAdded };
  kvSet(STATE_KV, state);
  return { waiting: false as const, fetchedAt: r.fetchedAt, stale: r.stale, published: reading.published, reading, applied: Object.keys(nextStore), changed, disagree, euro, recorded: fed.recorded, baseline: fed.baseline };
}

registerConnector({
  id: 'currencies', label: 'Currencies in use (ISO 4217, confirmed by Wikidata)', sourceIds: ['iso-4217', 'wikidata'], everyHours: 7 * 24, delaySec: 25,
  provides: 'The currency codes each country uses now, from the ISO 4217 list where Wikidata agrees: the currency boards, the currency map layer and the market watch follow a changeover; the euro area from the EU members ISO lists with the euro',
  run: async (ctx) => {
    const r = await refreshCurrencies(ctx);
    if (r.waiting) return { detail: `ISO 4217 list of ${fmtDay(r.published)} read; Wikidata gives the currencies of ${r.wdReady} countries so far (100 needed), so nothing is changed yet`, waitingOn: r.waitingOn };
    const names = (ids: string[]) => ids.map((iso3) => getEntity(`country:${iso3}`)?.name || iso3);
    const some = (ids: string[], n = 6) => `${names(ids.slice(0, n)).join(', ')}${ids.length > n ? ` and ${ids.length - n} more` : ''}`;
    const detail = [
      `ISO 4217 list of ${fmtDay(r.published)}: ${r.reading.decisions.length} countries, ${r.reading.decisions.filter((d) => d.agree).length} confirmed by Wikidata.`,
      r.applied.length ? `Currencies replaced where the country dataset is out of date: ${r.applied.length} (${some(r.applied)}).` : 'The country dataset matches everywhere both sources agree.',
      r.disagree.length ? `${r.disagree.length} where ISO 4217 and Wikidata disagree (left as they are; see the audit).` : '',
      r.euro ? `Euro area: ${r.euro.derived.length} EU members on the euro${r.euro.added.length ? `, ${names(r.euro.added).join(', ')} added` : ''}${r.euro.notListed.length ? `; ${names(r.euro.notListed.map((x) => x.iso3)).join(', ')} not on the euro per ISO 4217 (flagged)` : ''}.` : 'Euro area not checked: the EU’s members are not loaded yet.',
      r.reading.unmatched.filter((n) => !/^ZZ\d|FUND|UNION|BANK|SUCRE/i.test(n)).length ? `Not matched to a country: ${r.reading.unmatched.filter((n) => !/^ZZ\d|FUND|UNION|BANK|SUCRE/i.test(n)).join(', ')}.` : '',
      r.baseline ? 'First complete reading: kept as the starting point, nothing announced.' : r.recorded ? `${r.recorded} change${r.recorded === 1 ? '' : 's'} recorded.` : '',
    ].filter(Boolean).join(' ');
    return { detail, fetchedAt: r.fetchedAt, stale: r.stale, newest: r.published, counts: { countries: r.reading.decisions.length, replaced: r.applied.length, disagree: r.disagree.length }, changed: r.changed > 0 || r.recorded > 0 };
  },
});
// Wikidata's currencies arrive with the countries connector (it runs again on the day of an announced
// changeover): compare as soon as it has run.
onConnectorRun((id, ok) => { if (ok && id === 'wikidata-countries') runJobSoon('currencies', 5_000); });

registerAuditCheck((): Issue[] => {
  const out: Issue[] = [];
  for (const d of state.reading?.disagree || []) {
    const keptMatches = sameSet(d.dataset, d.wd) || sameSet(d.dataset, d.iso);
    out.push({ severity: keptMatches ? 'info' : 'warning', category: 'fact-conflict', entityId: `country:${d.iso3}`,
      message: `Currency: ISO 4217 gives ${sortedText(d.iso)}; Wikidata gives ${sortedText(d.wd)}. The country dataset’s ${sortedText(d.dataset)} is kept until the two agree.` });
  }
  for (const iso3 of state.euroAdded || []) out.push({ severity: 'warning', category: 'fact-conflict', entityId: `country:${iso3}`, message: `Euro area: ISO 4217 and Wikidata give this EU member the euro, and the terminal’s euro-area list did not have it: added, so the ECB’s rate and the euro-area figures now cover it.` });
  for (const x of state.euro?.notListed || []) out.push({ severity: 'warning', category: 'fact-conflict', entityId: `country:${x.iso3}`, message: `Euro area: the terminal’s euro-area list includes this country, but ISO 4217 gives it ${sortedText(x.codes)}, or it is no longer an EU member on Wikidata.` });
  return out;
});
export const _test = { applyOne, restoreOne, state: () => state, reset: () => { state = {}; }, DATASET };
