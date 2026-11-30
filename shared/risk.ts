// Country risk inputs (function RISK): the inputs a risk analyst starts from, laid out side by side
// for each country, each with its own source, date and scale. Shared by the server (server/risk.ts)
// and the screens (src/pages/RiskPage.tsx, src/pages/profile/RiskSection.tsx).
//
// Nothing here is a score. The inputs are never added up or weighted; the optional "flagged inputs"
// count only says how many of them cross a rule the terminal states in full (flagRules), and each
// flag names the input and the date it rests on.

// ───────────────────────── Worldwide Governance Indicators ─────────────────────────
export type WgiKey = 'VA' | 'PV' | 'GE' | 'RQ' | 'RL' | 'CC';
export interface WgiDim { key: WgiKey; est: string; se: string; label: string; short: string; about: string }
/** The six dimensions, in the World Bank's order. Each estimate runs from about −2.5 (weak) to +2.5
 *  (strong) and comes with a standard error; the World Bank's API reads them under source 3. */
export const WGI: WgiDim[] = [
  { key: 'VA', est: 'GOV_WGI_VA.EST', se: 'GOV_WGI_VA.SE', label: 'Voice and accountability', short: 'Voice', about: 'How far citizens can take part in choosing their government, with freedom of expression, of association and of the media.' },
  { key: 'PV', est: 'GOV_WGI_PV.EST', se: 'GOV_WGI_PV.SE', label: 'Political stability and absence of violence', short: 'Stability', about: 'How likely people judge political instability or politically motivated violence, terrorism included, to be.' },
  { key: 'GE', est: 'GOV_WGI_GE.EST', se: 'GOV_WGI_GE.SE', label: 'Government effectiveness', short: 'Effectiveness', about: 'The quality of public services and of the civil service, how independent it is from political pressure, and how well policy is made and carried out.' },
  { key: 'RQ', est: 'GOV_WGI_RQ.EST', se: 'GOV_WGI_RQ.SE', label: 'Regulatory quality', short: 'Regulation', about: 'How well the government makes and enforces policies and rules that let private business develop.' },
  { key: 'RL', est: 'GOV_WGI_RL.EST', se: 'GOV_WGI_RL.SE', label: 'Rule of law', short: 'Rule of law', about: 'Confidence in and respect for the rules of society: contracts, property rights, the police and the courts, and the likelihood of crime and violence.' },
  { key: 'CC', est: 'GOV_WGI_CC.EST', se: 'GOV_WGI_CC.SE', label: 'Control of corruption', short: 'Corruption control', about: 'How far public power is judged to be used for private gain, petty and grand corruption alike, and how far elites and private interests have captured the state.' },
];
export const WGI_SOURCE = 3;
export const WGI_SOURCE_ID = 'world-bank-wgi';
export const WGI_SCALE = 'estimate, about −2.5 (weak) to +2.5 (strong)';
/** A 90% interval is the estimate plus or minus 1.645 standard errors (the World Bank's own convention). */
export const Z90 = 1.645;
export const margin90 = (se: number) => Z90 * se;
/** A change as shown on screen: the difference of the two figures as rounded there, so that the
 *  arithmetic a reader does adds up (−1.51 from −1.46 reads −0.05). */
export const shownChange = (v: number, prev: number, digits = 2) => { const f = 10 ** digits; return (Math.round(v * f) - Math.round(prev * f)) / f; };
/** How many years back the change is measured. */
export const CHANGE_YEARS = 5;
/** The six estimates and their standard errors as indicator-catalog entries (server/web/catalog.ts),
 *  so the map's indicator layers, STAT and the profile charts read them from source 3. */
export const WGI_METRICS = WGI.flatMap((w) => [
  { id: `wb:${w.est}`, provider: 'wb' as const, code: w.est, label: `${w.label}: governance estimate (about −2.5 to +2.5)`, unit: '', description: w.about, source: 'World Bank, Worldwide Governance Indicators', topics: ['Governance'], wbSource: WGI_SOURCE },
  { id: `wb:${w.se}`, provider: 'wb' as const, code: w.se, label: `${w.label}: standard error of the governance estimate`, unit: '', description: `The standard error of the ${w.label.toLowerCase()} estimate: its 90% margin of error is 1.645 times this.`, source: 'World Bank, Worldwide Governance Indicators', topics: ['Governance'], wbSource: WGI_SOURCE },
]);

// ───────────────────────── V-Dem, through Our World in Data ─────────────────────────
export const VDEM = {
  label: 'Electoral democracy index', short: 'Democracy', sourceId: 'vdem-owid', scale: '0 to 1 (most democratic)',
  about: 'V-Dem’s expert-coded measure, from 0 to 1, of how far leaders are chosen in free and fair elections with broad voting rights, and freedom of association and of expression are protected.',
  /** What the chart leaves out, said wherever the index is shown. */
  noMargin: 'V-Dem gives each estimate an interval; Our World in Data’s chart carries only the central estimate, so no margin is shown, and small differences may lie within it.',
  /** Said only when Our World in Data's metadata gives no citation of its own (which names the year). */
  citation: 'V-Dem – processed by Our World in Data',
};

// ───────────────────────── The IMF figures for this year ─────────────────────────
export const IMF_CODES = [
  { key: 'debt', code: 'GGXWDG_NGDP', label: 'Gross government debt', short: 'Govt debt', unit: '% of GDP' },
  { key: 'inflation', code: 'PCPIPCH', label: 'Inflation, average consumer prices', short: 'Inflation', unit: '%' },
  { key: 'ca', code: 'BCA_NGDPD', label: 'Current-account balance', short: 'Current account', unit: '% of GDP' },
] as const;
export type ImfKey = (typeof IMF_CODES)[number]['key'];

// ───────────────────────── Columns of the world table ─────────────────────────
export type ColGroup = 'governance' | 'security' | 'politics';
export const COL_GROUPS: { id: ColGroup; label: string }[] = [
  { id: 'governance', label: 'Governance' }, { id: 'security', label: 'Security' }, { id: 'politics', label: 'Politics & economy' },
];
export interface RiskColumn {
  id: string; label: string; short: string; group: ColGroup;
  /** The map layer that shows the same input for every country (`/?fill=`). */
  layer?: string;
  /** The profile section with the full input. */
  section?: string;
  sourceIds: string[];
  /** Larger is "stronger" for the governance columns (said in the heading's title, never as a colour alone). */
  note?: string;
}
/** The table's columns. The IMF's are for "this year", which the server states with its answer
 *  (`year`, from its clock when it built the rows): riskColumns(year) puts it in their labels and
 *  map links. Nothing here fixes a year when the code loads. */
export const RISK_COLUMNS: RiskColumn[] = [
  ...WGI.map((w): RiskColumn => ({ id: `wgi:${w.key}`, label: w.label, short: w.short, group: 'governance', layer: `wb:${w.est}`, section: 'risk', sourceIds: [WGI_SOURCE_ID], note: `${w.about} ${WGI_SCALE}; ± is the 90% margin of error.` })),
  { id: 'vdem', label: VDEM.label, short: VDEM.short, group: 'governance', layer: 'vdem', section: 'risk', sourceIds: [VDEM.sourceId], note: `${VDEM.about} ${VDEM.noMargin}` },
  { id: 'unrest', label: 'Reported unrest (IMF index)', short: 'Unrest', group: 'security', layer: 'unrest', section: 'unrest', sourceIds: ['imf-rsui'], note: 'The IMF’s Reported Social Unrest Index for the country’s latest published month: 100 is its own long-run average. ▲ marks months the IMF codes as major unrest.' },
  { id: 'coups', label: 'Coup attempts since 2000', short: 'Coups', group: 'security', layer: 'coups', section: 'unrest', sourceIds: ['powell-thyne-coups'], note: 'Successful coups and failed attempts since 2000, counted apart (Powell & Thyne).' },
  { id: 'conflicts', label: 'Ongoing armed conflicts', short: 'Conflicts', group: 'security', layer: 'conflicts', section: 'conflicts', sourceIds: ['wikipedia-conflicts'], note: 'Conflicts with fighting on the country’s territory, by intensity, from Wikipedia’s list (citing ACLED, UCDP and others).' },
  { id: 'sanctions', label: 'Sanctions programmes aimed at it', short: 'Sanctions', group: 'security', layer: 'sanctions:ALL', section: 'sanctions', sourceIds: ['ofac-sdn', 'eu-fsf', 'uk-sanctions', 'un-consolidated'], note: 'Programmes on the US, EU, UK and UN lists that are named after the country, by imposer.' },
  { id: 'travel', label: 'Travel advice', short: 'Travel', group: 'security', layer: 'travel', section: 'travel', sourceIds: ['us-travel-advisories', 'ca-travel-advice', 'uk-fcdo-travel-advice'], note: 'The strongest advice any government gives for the whole country, in the terminal’s four steps (not a common scale), and who gives it.' },
  { id: 'hazards', label: 'Orange and Red disaster alerts now', short: 'Disasters', group: 'security', layer: 'hazards', section: 'hazards', sourceIds: ['gdacs'], note: 'GDACS alerts going on now that concern the country. Automated estimates of impact, not damage reports.' },
  { id: 'election', label: 'National election in the next 12 months', short: 'Election', group: 'politics', layer: 'elections', section: 'events', sourceIds: ['wikipedia-elections'], note: 'The next national election the calendar lists within 12 months: a scheduled event, not a risk. Referendums are votes, not elections, and are left out.' },
  { id: 'tenure', label: 'Head of government: time in office', short: 'Tenure', group: 'politics', section: 'government', sourceIds: ['wikidata'], note: 'Who heads the government and since when (the president where one person heads state and government). Time in office is the terminal’s own calculation.' },
  ...IMF_CODES.map((c): RiskColumn => ({ id: `imf:${c.key}`, label: `${c.label}, this year`, short: c.short, group: 'politics', layer: `imf:${c.code}`, section: 'outlook', sourceIds: ['imf-weo'], note: `${c.label} (${c.unit}) this year: an IMF projection from the World Economic Outlook, not an outcome.` })),
];
/** The columns for the year the server's rows are for: the IMF's labels, notes and map links name it. */
export function riskColumns(year: string): RiskColumn[] {
  return RISK_COLUMNS.map((col) => {
    const c = IMF_CODES.find((x) => `imf:${x.key}` === col.id);
    return c ? { ...col, label: `${c.label}, ${year}`, layer: `imf:${c.code}:${year}`, note: `${c.label} (${c.unit}) in ${year}: an IMF projection from the World Economic Outlook, not an outcome.` } : col;
  });
}
export const columnById = (id: string) => RISK_COLUMNS.find((c) => c.id === id);

// ───────────────────────── Flagged inputs (optional, off by default) ─────────────────────────
export interface FlagRule { id: string; input: string; rule: string; never?: true }
/** One line per input. Each rule is the terminal's own and is shown in full wherever the count is. */
export const PV_FLAG_BELOW = -1;
/** A successful coup counts from 1 January of the year five years before `year` (this year, from the
 *  server's clock): 2021 in 2026, 2022 in 2027. Computed when the rows are built, never fixed. */
export const COUP_FLAG_YEARS = 5;
export const coupFlagSince = (year: string | number) => `${Number(year) - COUP_FLAG_YEARS}-01-01`;
const longDay = (d: string) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(m) - 1]} ${y}`; };
/** The rules, worded for `year` (the coup rule names its first day). */
export function flagRules(year: string | number): FlagRule[] {
  return [
    { id: 'pv', input: 'Governance (WGI)', rule: `Flags a political stability estimate below ${PV_FLAG_BELOW.toFixed(1).replace('-', '−')} in the latest year.` },
    { id: 'vdem', input: 'Democracy (V-Dem)', rule: 'Never flags: a level of democracy is context, not an event.', never: true },
    { id: 'unrest', input: 'Reported unrest (IMF)', rule: 'Flags a month the IMF codes as major unrest within the last 12 months it has published.' },
    { id: 'coup', input: 'Coup attempts', rule: `Flags a successful coup since ${longDay(coupFlagSince(year))} (the start of the year ${COUP_FLAG_YEARS} years before this one).` },
    { id: 'conflict', input: 'Armed conflicts', rule: 'Flags an ongoing armed conflict with fighting on its territory.' },
    { id: 'sanctions', input: 'Sanctions', rule: 'Flags a UN Security Council sanctions programme aimed at it.' },
    { id: 'travel', input: 'Travel advice', rule: 'Flags when a government advises against all travel to the whole country.' },
    { id: 'hazard', input: 'Disaster alerts', rule: 'Flags a Red GDACS alert going on now.' },
    { id: 'election', input: 'Election within 12 months', rule: 'Never flags: an election is a scheduled event, not a risk.', never: true },
    { id: 'tenure', input: 'Head of government', rule: 'Never flags: time in office is shown for context.', never: true },
    { id: 'imf', input: 'IMF figures this year', rule: 'Never flags: projections are shown for context.', never: true },
  ];
}
export const FLAGGING_RULES = flagRules(2000).filter((r) => !r.never).length;
export interface Flag { rule: string; input: string; text: string; date?: string; sourceId: string }

// ───────────────────────── Sorting (the world table) ─────────────────────────
/** Sort rows by a key; rows without a value go last whichever way the column is sorted, and ties
 *  (and rows without a value) are in name order. */
export function sortRows<T extends { name: string }>(rows: T[], value: (r: T) => number | string | null | undefined, desc: boolean): T[] {
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    const nx = x == null || (typeof x === 'number' && !Number.isFinite(x)), ny = y == null || (typeof y === 'number' && !Number.isFinite(y));
    if (nx && ny) return a.name.localeCompare(b.name);
    if (nx) return 1; if (ny) return -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return (desc ? -c : c) || a.name.localeCompare(b.name);
  });
}

// ───────────────────────── What the server sends ─────────────────────────
/** A WGI estimate: value and year, its standard error and 90% margin, and the change from the
 *  estimate five years earlier, with whether the two years' 90% intervals overlap. */
export interface WgiCell { v: number; y: string; se?: number; m?: number; prev?: { v: number; y: string; m?: number }; d?: number; beyond?: boolean }
export interface VdemCell { v: number; y: string; prev?: { v: number; y: string }; d?: number }
/** Parts of a country V-Dem rates on their own (the West Bank and Gaza; Somaliland; Zanzibar). */
export interface VdemPart { name: string; v: number; y: string }
export interface UnrestCell { month: string; v: number; flagged: { month: string; provisional: boolean }[]; behind: number; newest: string }
export interface CoupCell { since: number; successful: number; failed: number; last?: { date: string; outcome: 'successful' | 'failed' }; recentSuccessful: string[] }
export interface ConflictItem { id: string; name: string; intensity: string; label: string; rank: number }
export interface ConflictCell { n: number; top?: ConflictItem; items: ConflictItem[] }
export type Imposer = 'US' | 'EU' | 'UK' | 'UN';
export interface SanctionsCell { n: number; by: Partial<Record<Imposer, string[]>>; unread: Imposer[] }
export interface TravelAdviceItem { gov: string; short: string; words: string; tier: number; parts?: string; partsTier?: number; updated?: string; url?: string; sourceId: string }
export interface TravelCell { tier: number; key: string; label: string; govs: string[]; anyTier?: number; anyLabel?: string; advice: TravelAdviceItem[]; against: string[] }
export interface HazardItem { id: string; level: 'Red' | 'Orange'; title: string; place: string; dates: string; from: string; url?: string }
export interface HazardCell { n: number; red: number; orange: number; items: HazardItem[] }
/** `days` to the first day of voting (0 when voting has begun); `endDate` only for a vote held over
 *  several days, and `underway` once its first day has passed. */
export interface ElectionCell { date: string; endDate?: string; underway?: boolean; name: string; id: string; office?: string; sourceId: string; days: number }
export interface TenureCell { name: string; id: string; role: string; since?: string; days: number | null; approx: boolean; acting?: string; sourceId: string; both: boolean }
export interface ImfCell { v: number; y: string }

export interface RiskRow {
  iso3: string; id: string; name: string; flag?: string; region?: string; subregion?: string; independent: boolean;
  wgi: Partial<Record<WgiKey, WgiCell | null>>;
  vdem: VdemCell | null; vdemParts?: VdemPart[];
  unrest: UnrestCell | null; coups: CoupCell | null; conflicts: ConflictCell | null; sanctions: SanctionsCell | null;
  travel: TravelCell | null; hazards: HazardCell | null; election: ElectionCell | null; tenure: TenureCell | null;
  imf: Partial<Record<ImfKey, ImfCell | null>>;
  /** Why a value is missing for this country, by column id, when the reason is the country's own
   *  (not covered, not listed); a column that could not be read says so in `inputs`. */
  why: Record<string, string>;
  flags: Flag[];
}
/** How one input stands: read (when, how fresh), still loading, or not available (why). For the two
 *  annual sources the job checks, `edition` is the source's own update date of the figures in use and
 *  `checkedAt` when the job last confirmed it is the latest. */
export interface InputStatus { id: string; ok: boolean; loading?: boolean; error?: string; fetchedAt?: string; stale?: boolean; period?: string; note?: string; edition?: string; checkedAt?: string; sourceIds: string[];
  /** The copy in use is the one read before, but the job's last check could not reach the source to
   *  confirm it is still the latest edition: labelled as not confirmed, not as an older copy. */
  unconfirmed?: boolean }

/** The sort value of a column for a row: a number, or null when the value is missing (sorted last). */
export function sortValue(r: RiskRow, col: string): number | string | null {
  if (col === 'name') return r.name;
  if (col === 'flags') return r.flags.length;
  if (col.startsWith('wgi:')) return r.wgi[col.slice(4) as WgiKey]?.v ?? null;
  if (col.startsWith('imf:')) return r.imf[col.slice(4) as ImfKey]?.v ?? null;
  switch (col) {
    case 'vdem': return r.vdem?.v ?? null;
    case 'unrest': return r.unrest?.v ?? null;
    case 'coups': return r.coups ? r.coups.successful * 1000 + r.coups.failed : null;
    case 'conflicts': return r.conflicts ? (r.conflicts.top?.rank ?? 0) * 100 + r.conflicts.n : null;
    case 'sanctions': return r.sanctions ? r.sanctions.n : null;
    case 'travel': return r.travel ? r.travel.tier * 10 + (r.travel.anyTier ?? r.travel.tier) : null;
    case 'hazards': return r.hazards ? r.hazards.red * 100 + r.hazards.orange : null;
    case 'election': return r.election ? r.election.days : null;
    case 'tenure': return r.tenure?.days ?? null;
    default: return null;
  }
}
