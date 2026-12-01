// Government budgets:
//   • every country — general-government balance and debt (IMF WEO), and where the IMF Fiscal Monitor
//     publishes them, revenue, spending and the primary balance (net interest = primary − overall);
//     central-government revenue, tax, expense and interest (World Bank / IMF GFS); defence (SIPRI),
//     health and education spending;
//   • EU and EFTA members, and the EU as a whole — spending by function (Eurostat COFOG, gov_10a_exp);
//   • United States, live — debt to the penny, interest on the debt and its average rate (Treasury
//     Fiscal Data), and monthly receipts, outlays and deficit (Monthly Treasury Statement, via FRED).
import crypto from 'node:crypto';
import { publishRun } from './live.js';
import { cached, fetchJson } from './cache.js';
import { getEntity, membersByName } from './graph.js';
import { fredSeries } from './markets.js';
import { recordChange, kvGet, kvSet, lateChange, type Change } from './changes.js';
import { wbCountrySeries, BUDGET_INDICATORS } from './providers.js';
import { registerJob } from './schedule.js';

// ───────────────────────── Fiscal years (stable, published by each government) ─────────────────────────
// Start month (1–12) of the fiscal year; omitted = calendar year. Kept by hand from each government's
// budget publications (no machine-readable source lists them), checked on FY_CHECKED; the card says
// "as of" that date.
export const FY_CHECKED = '2026-11-05';
const FY_START: Record<string, { month: number; note?: string }> = {
  USA: { month: 10 }, GBR: { month: 4 }, JPN: { month: 4 }, IND: { month: 4 }, CAN: { month: 4 }, HKG: { month: 4 }, SGP: { month: 4 }, NZL: { month: 7 }, AUS: { month: 7 },
  EGY: { month: 7 }, PAK: { month: 7 }, BGD: { month: 7 }, KEN: { month: 7 }, UGA: { month: 7 }, TZA: { month: 7 }, ZAF: { month: 4 }, IRN: { month: 3, note: 'Iranian calendar year, from about 21 March' },
  THA: { month: 10 }, NPL: { month: 7, note: 'Nepali calendar year, from mid-July' }, ETH: { month: 7, note: 'Ethiopian calendar year, from 8 July' },
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function fiscalYear(iso3: string, today = new Date()) {
  const fy = FY_START[iso3] || { month: 1 };
  const m = today.getUTCMonth() + 1, y = today.getUTCFullYear();
  const startYear = m >= fy.month ? y : y - 1;
  const end = new Date(Date.UTC(startYear + 1, fy.month - 1, 0)); // day before the next fiscal year starts
  const endYear = end.getUTCFullYear();
  // Naming: the US and Thailand use the year it ends in (US FY2027 = Oct 2026–Sep 2027), Japan the
  // year it starts in (FY2026 = Apr 2026–Mar 2027); most others write both years ("2026–27").
  const label = fy.month === 1 ? String(startYear) : iso3 === 'USA' || iso3 === 'THA' ? `FY${endYear}` : iso3 === 'JPN' ? `FY${startYear}` : `${startYear}–${String(endYear).slice(2)}`;
  return { startMonth: fy.month, runs: fy.month === 1 ? 'January–December' : `${MONTHS[fy.month - 1]}–${MONTHS[(fy.month + 10) % 12]}`, current: label, start: `${startYear}-${String(fy.month).padStart(2, '0')}-01`, end: end.toISOString().slice(0, 10), note: fy.note, checked: FY_CHECKED, handKept: !!FY_START[iso3] };
}

// ───────────────────────── IMF (WEO + Fiscal Monitor) ─────────────────────────
const IMF = 'https://www.imf.org/external/datamapper/api/v1';
const IMF_ISO: Record<string, string> = { UVK: 'UNK', WBG: 'PSE' };
async function imfAny(code: string, opts: { grace?: number } = {}) {
  return cached(`imf:${code}`, 24 * 3600, async () => {
    const json = await fetchJson(`${IMF}/${encodeURIComponent(code)}`, {}, 40000);
    const out: Record<string, Record<string, number>> = {};
    for (const [iso, years] of Object.entries<any>(json?.values?.[code] || {})) { const id = IMF_ISO[iso] || iso; out[id] = Object.fromEntries(Object.entries<any>(years).filter(([, v]) => typeof v === 'number')); }
    return out;
  }, opts);
}
/** Fiscal Monitor indicator codes, found by label in the DataMapper catalogue (codes have changed between editions). */
export function pickFiscalCodes(indicators: Record<string, any>) {
  const fm = Object.entries(indicators).filter(([, v]) => /\bFM\b|Fiscal Monitor/i.test(`${v?.dataset || ''} ${v?.source || ''}`) && /GDP/i.test(`${v?.unit || ''} ${v?.label || ''}`));
  const pick = (re: RegExp, not?: RegExp) => fm.find(([, v]) => re.test(v.label || '') && !(not && not.test(v.label || '')))?.[0];
  return {
    revenue: pick(/^(general )?government revenue|^revenue\b/i, /tax|grant|cyclical/i),
    expenditure: pick(/^(general )?government (total )?expenditure|^(total )?expenditure\b/i, /primary|interest|cyclical/i),
    primary: pick(/primary (net lending|balance)/i, /cyclical/i),
  };
}
async function fiscalCodes(opts: { grace?: number } = {}) {
  return cached('imf:fm-codes:v1', 7 * 86400, async () => pickFiscalCodes((await fetchJson(`${IMF}/indicators`, {}, 30000))?.indicators || {}), opts);
}
/** After a new IMF edition (the release watch): the Fiscal Monitor's codes and series read again now. */
export async function warmFiscal() {
  const fm = (await fiscalCodes({ grace: 0 })).data;
  const codes = [fm.revenue, fm.expenditure, fm.primary, 'GGXCNL_NGDP', 'GGXWDG_NGDP'].filter((c): c is string => !!c);
  const got = await Promise.allSettled(codes.map((c) => imfAny(c, { grace: 0 })));
  return got.filter((g) => g.status === 'fulfilled').length;
}
export interface ImfBudget { years: string[]; rows: { key: string; label: string; code: string; values: Record<string, number> }[]; source: string; }
export async function imfBudget(iso3: string): Promise<ImfBudget> {
  const y = new Date().getUTCFullYear(); const years = [y - 3, y - 2, y - 1, y, y + 1].map(String);
  const fm = await fiscalCodes().then((r) => r.data).catch(() => ({} as Record<string, string | undefined>));
  const defs: [string, string, string | undefined][] = [['revenue', 'Revenue', fm.revenue], ['expenditure', 'Spending', fm.expenditure], ['balance', 'Overall balance', 'GGXCNL_NGDP'], ['primary', 'Primary balance (before interest)', fm.primary], ['debt', 'Gross debt', 'GGXWDG_NGDP']];
  const got = await Promise.all(defs.map(async ([key, label, code]) => {
    if (!code) return null;
    try { const r = await imfAny(code); const v = r.data[iso3]; return v ? { key, label, code, values: Object.fromEntries(years.filter((yr) => v[yr] != null).map((yr) => [yr, v[yr]])) } : null; } catch { return null; }
  }));
  const rows = got.filter((r): r is NonNullable<typeof r> => !!r && Object.keys(r.values).length > 0);
  const bal = rows.find((r) => r.key === 'balance'), prim = rows.find((r) => r.key === 'primary');
  if (bal && prim) rows.splice(rows.indexOf(prim) + 1, 0, { key: 'interest', label: 'Net interest paid (primary − overall balance)', code: 'derived', values: Object.fromEntries(years.filter((yr) => bal.values[yr] != null && prim.values[yr] != null).map((yr) => [yr, +(prim.values[yr] - bal.values[yr]).toFixed(2)])) });
  return { years, rows, source: 'IMF World Economic Outlook and Fiscal Monitor (general government, % of GDP)' };
}

// ───────────────────────── Eurostat COFOG ─────────────────────────
export const COFOG: Record<string, string> = {
  GF01: 'General public services', GF0107: 'of which public debt interest', GF02: 'Defence', GF03: 'Public order and safety', GF04: 'Economic affairs', GF05: 'Environmental protection',
  GF06: 'Housing and community amenities', GF07: 'Health', GF08: 'Recreation, culture and religion', GF09: 'Education', GF10: 'Social protection', TOTAL: 'Total spending',
};
const EUROSTAT_GEO: Record<string, string> = { GRC: 'EL', 'igo:eu': 'EU27_2020' };
export const COFOG_COUNTRIES = ['AUT', 'BEL', 'BGR', 'HRV', 'CYP', 'CZE', 'DNK', 'EST', 'FIN', 'FRA', 'DEU', 'GRC', 'HUN', 'IRL', 'ITA', 'LVA', 'LTU', 'LUX', 'MLT', 'NLD', 'POL', 'PRT', 'ROU', 'SVK', 'SVN', 'ESP', 'SWE', 'NOR', 'ISL', 'CHE'];
/** JSON-stat 2.0 → one row per value with every dimension's code (and its status flag: "p" provisional). */
export function jsonStatRows(j: any): { dims: Record<string, string>; value: number; status?: string }[] {
  const ids: string[] = j?.id || []; const sizes: number[] = j?.size || [];
  if (!ids.length || ids.length !== sizes.length) return [];
  const codes = ids.map((id) => { const idx = j.dimension?.[id]?.category?.index || {}; const arr: string[] = []; for (const [c, i] of Object.entries<number>(Array.isArray(idx) ? Object.fromEntries(idx.map((c: string, i: number) => [c, i])) : idx)) arr[i] = c; return arr; });
  const out: { dims: Record<string, string>; value: number; status?: string }[] = [];
  const entries: [number, any][] = Array.isArray(j.value) ? j.value.map((v: any, i: number) => [i, v]) : Object.entries(j.value || {}).map(([k, v]) => [Number(k), v]);
  for (const [flat, v] of entries) {
    if (typeof v !== 'number') continue;
    let rest = flat; const dims: Record<string, string> = {};
    for (let d = ids.length - 1; d >= 0; d--) { dims[ids[d]] = codes[d][rest % sizes[d]]; rest = Math.floor(rest / sizes[d]); }
    const status = j.status && typeof j.status === 'object' ? j.status[String(flat)] : undefined;
    out.push({ dims, value: v, ...(status ? { status: String(status) } : {}) });
  }
  return out;
}
/** The newest year whose total has a value, from an answer covering the last three years: Eurostat
 *  fills a year in stages, and on 21 Oct 2026 it opened 2025 with no values (asking for the last year
 *  alone then gave nothing). `provisional`: Eurostat marks the figures provisional ("p"). */
export function cofogLatest(rows: { dims: Record<string, string>; value: number; status?: string }[]) {
  const years = [...new Set(rows.map((r) => r.dims.time))].filter(Boolean).sort().reverse();
  const year = years.find((y) => rows.some((r) => r.dims.time === y && r.dims.cofog99 === 'TOTAL'));
  if (!year) return undefined;
  const items = Object.keys(COFOG).flatMap((code) => { const r = rows.find((x) => x.dims.time === year && x.dims.cofog99 === code); return r ? [{ code, label: COFOG[code], value: r.value, ...(r.status === 'p' ? { provisional: true } : {}) }] : []; });
  return { year, items, provisional: items.some((i) => i.provisional) };
}
export async function cofogFor(placeId: string, opts: { maxAgeSec?: number; grace?: number } = {}) {
  const iso3 = placeId.startsWith('country:') ? placeId.slice(8) : '';
  const covered = [...membersByName('European Union', COFOG_COUNTRIES.slice(0, 27)), ...membersByName('European Free Trade Association', ['NOR', 'ISL', 'CHE'])];
  if (placeId !== 'igo:eu' && !covered.includes(iso3) && !COFOG_COUNTRIES.includes(iso3)) return null;
  const geo = EUROSTAT_GEO[placeId] || EUROSTAT_GEO[iso3] || getEntity(placeId)?.iso2;
  if (!geo) return null;
  const r = await cached(`eurostat:cofog:${geo}:v2`, 7 * 86400, async () => {
    const j = await fetchJson(`https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/gov_10a_exp?format=JSON&lang=EN&geo=${geo}&unit=PC_GDP&sector=S13&na_item=TE&lastTimePeriod=3`, {}, 40000);
    const latest = cofogLatest(jsonStatRows(j).filter((x) => COFOG[x.dims.cofog99]));
    // No year with total spending in three years is no answer: the last good copy stays, labelled stale.
    if (!latest) throw new Error(`Eurostat’s answer for ${geo} held no year with total spending in its last three years, so it is not used`);
    return { ...latest, updated: typeof j?.updated === 'string' ? j.updated.slice(0, 10) : undefined };
  }, { maxAgeSec: opts.maxAgeSec, grace: opts.grace });
  return { ...r.data, fetchedAt: r.fetchedAt, stale: r.stale, sourceId: 'eurostat-cofog' };
}

/** The EU aggregate's spending by function, kept current by the weekly 'eu-spending' job; a year new to
 *  the terminal (Eurostat publishes each year's figures about ten months after it ends) is one change,
 *  marked as found late (`lateSince`) when the round missed a whole week beyond the regular one. */
export async function refreshEuSpending(ctx: { maxAgeSec?: number; lateSince?: number } = {}) {
  const c = await cofogFor('igo:eu', { maxAgeSec: ctx.maxAgeSec, grace: 0 });
  if (!c) throw new Error('The EU aggregate is not covered');
  const prev = kvGet<string | null>('cofog:eu:year', null);
  let recorded = 0;
  if (!c.stale && prev && c.year > prev) {
    const total = c.items.find((i) => i.code === 'TOTAL');
    const change: Change = { key: `cofog:eu:${c.year}`, kind: 'econ', entityIds: ['igo:eu'], title: `Eurostat: EU government spending by function for ${c.year} published${total ? ` (total ${total.value.toFixed(1)}% of GDP)` : ''}`,
      detail: `General government spending of the 27 members combined, by function (COFOG), for ${c.year}${c.provisional ? ', provisional' : ''}; the terminal had ${prev} before. Updated by Eurostat on ${c.updated || 'a date it does not give'}. Importance 3: annual figures, published once a year.`,
      url: 'https://ec.europa.eu/eurostat/databrowser/view/gov_10a_exp/default/table', sourceId: 'eurostat-cofog', quality: 'official', importance: 3, at: `${c.updated || c.fetchedAt.slice(0, 10)}T00:00:00Z` };
    if (recordChange(ctx.lateSince != null ? lateChange(change, ctx.lateSince) : change)) recorded++;
  }
  if (!c.stale && (!prev || c.year > prev)) kvSet('cofog:eu:year', c.year);
  return { ...c, recorded };
}

// ───────────────────────── United States (live) ─────────────────────────
const FD = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service';
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
export function parseDebtToPenny(json: any) {
  const rows = (json?.data || []).map((r: any) => ({ date: String(r.record_date), total: num(r.tot_pub_debt_out_amt), public: num(r.debt_held_public_amt), intragov: num(r.intragov_hold_amt) }))
    .filter((r: any) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.total).sort((a: any, b: any) => b.date.localeCompare(a.date));
  const latest = rows[0]; if (!latest) return null;
  const target = new Date(Date.parse(latest.date) - 365 * 86400_000).toISOString().slice(0, 10);
  const yearAgo = rows.find((r: any) => r.date <= target);
  return { latest, yearAgo: yearAgo || null };
}
/** Interest expense: rows per category for each month; totals for the latest month (fiscal year to date). */
export function parseInterestExpense(json: any) {
  const rows = (json?.data || []).map((r: any) => ({ date: String(r.record_date), cat: String(r.expense_catg_desc || ''), month: num(r.month_expense_amt) || 0, fytd: num(r.fytd_expense_amt) || 0 }));
  const latest = rows.map((r: any) => r.date).sort().at(-1); if (!latest) return null;
  const at = (d: string, re?: RegExp) => rows.filter((r: any) => r.date === d && (!re || re.test(r.cat)));
  const sum = (list: any[], k: 'month' | 'fytd') => list.reduce((a, r) => a + r[k], 0);
  const pub = /public/i;
  const yaDate = rows.map((r: any) => r.date).filter((d: string) => d.slice(5, 7) === latest.slice(5, 7) && d < latest).sort().at(-1);
  return { date: latest, fytdPublic: sum(at(latest, pub), 'fytd'), fytdTotal: sum(at(latest), 'fytd'), monthPublic: sum(at(latest, pub), 'month'), yearAgoFytdPublic: yaDate ? sum(at(yaDate, pub), 'fytd') : undefined, yearAgoDate: yaDate };
}
export function parseAvgRates(json: any) {
  const rows = (json?.data || []).map((r: any) => ({ date: String(r.record_date), type: String(r.security_type_desc || ''), desc: String(r.security_desc || ''), rate: num(r.avg_interest_rate_amt) }));
  const latest = rows.map((r: any) => r.date).sort().at(-1); if (!latest) return null;
  const pick = (re: RegExp) => rows.find((r: any) => r.date === latest && re.test(r.desc))?.rate;
  return { date: latest, marketable: pick(/^Total Marketable$/i), bills: pick(/^Treasury Bills$/i), notes: pick(/^Treasury Notes$/i), bonds: pick(/^Treasury Bonds$/i), all: pick(/^Total Interest-bearing Debt$/i) };
}
/** Monthly Treasury Statement (FRED, US$ millions): fiscal-year-to-date and last full fiscal year. */
export function fiscalTotals(points: { t: string; v: number }[]) {
  if (!points.length) return null;
  const last = points.at(-1)!; const m = Number(last.t.slice(5, 7)), y = Number(last.t.slice(0, 4));
  const fyStartYear = m >= 10 ? y : y - 1; // FY starts in October
  const inFy = (p: { t: string }, sy: number) => p.t >= `${sy}-10-01` && p.t < `${sy + 1}-10-01`;
  const sum = (sy: number) => points.filter((p) => inFy(p, sy)).reduce((a, p) => a + p.v, 0);
  const months = points.filter((p) => inFy(p, fyStartYear)).length;
  const prevSame = points.filter((p) => inFy(p, fyStartYear - 1)).slice(0, months).reduce((a, p) => a + p.v, 0);
  const lastFull = points.filter((p) => inFy(p, fyStartYear - 1)).length === 12 ? sum(fyStartYear - 1) : undefined;
  return { latestMonth: last.t.slice(0, 7), latest: last.v, fy: `FY${fyStartYear + 1}`, fytd: sum(fyStartYear), months, prevFytd: prevSame, lastFy: `FY${fyStartYear}`, lastFyTotal: lastFull };
}
/** `opts` (the us-fiscal job): its age limit and grace 0, so each round reads a copy at most one round
 *  old (the debt is posted each working day; a copy kept longer than the round made it up to 12 hours late). */
export async function usFiscal(opts: { maxAgeSec?: number; grace?: number } = {}) {
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 27, 1)).toISOString().slice(0, 10); // moves monthly: it is part of the cache key
  const o = { maxAgeSec: opts.maxAgeSec, grace: opts.grace };
  const [debt, interest, rates, deficit, receipts, outlays] = await Promise.allSettled([
    cached('budget:us-debt:v1', 6 * 3600, async () => parseDebtToPenny(await fetchJson(`${FD}/v2/accounting/od/debt_to_penny?sort=-record_date&page[size]=300&fields=record_date,tot_pub_debt_out_amt,debt_held_public_amt,intragov_hold_amt`, {}, 30000)), o),
    cached('budget:us-interest:v1', 24 * 3600, async () => parseInterestExpense(await fetchJson(`${FD}/v2/accounting/od/interest_expense?sort=-record_date&page[size]=1000&filter=record_date:gte:${new Date(Date.now() - 420 * 86400_000).toISOString().slice(0, 10)}`, {}, 30000)), o),
    cached('budget:us-avg-rates:v1', 24 * 3600, async () => parseAvgRates(await fetchJson(`${FD}/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=60`, {}, 30000)), o),
    fredSeries('MTSDS133FMS', since, 24 * 3600, o), fredSeries('MTSR133FMS', since, 24 * 3600, o), fredSeries('MTSO133FMS', since, 24 * 3600, o),
  ]);
  const ok = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
  const err = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? String((r.reason as any)?.message || r.reason) : undefined);
  const d = ok(debt), i = ok(interest), a = ok(rates), def = ok(deficit), rec = ok(receipts), out = ok(outlays);
  const result = {
    debt: d?.data ? { ...d.data, fetchedAt: d.fetchedAt, stale: d.stale } : null, debtError: err(debt),
    interest: i?.data ? { ...i.data, fetchedAt: i.fetchedAt, stale: i.stale } : null, rates: a?.data ? { ...a.data, fetchedAt: a.fetchedAt, stale: a.stale } : null,
    mts: def?.data?.length ? { deficit: fiscalTotals(def.data), receipts: rec ? fiscalTotals(rec.data) : null, outlays: out ? fiscalTotals(out.data) : null, fetchedAt: def.fetchedAt, stale: def.stale || !!rec?.stale || !!out?.stale, series: def.data.slice(-25),
      receiptsByMonth: Object.fromEntries((rec?.data || []).slice(-25).map((p) => [p.t, p.v])), outlaysByMonth: Object.fromEntries((out?.data || []).slice(-25).map((p) => [p.t, p.v])) } : null, mtsError: err(deficit),
  };
  // Alert when gross federal debt crosses another whole trillion dollars.
  if (result.debt?.latest?.total) {
    const tn = Math.floor(result.debt.latest.total / 1e12); const prev = kvGet<number | null>('budget:us-debt-tn', null);
    if (prev !== null && tn > prev) recordChange({ key: `budget:us-debt:${tn}`, kind: 'data', entityIds: ['country:USA'], title: `US federal debt passed $${tn} trillion (Debt to the Penny, ${result.debt.latest.date})`,
      detail: `Debt held by the public $${(result.debt.latest.public! / 1e12).toFixed(2)} trn; intragovernmental $${(result.debt.latest.intragov! / 1e12).toFixed(2)} trn`, url: 'https://fiscaldata.treasury.gov/datasets/debt-to-the-penny/', sourceId: 'us-treasury-fiscal', quality: 'official', importance: 5, at: `${result.debt.latest.date}T20:00:00Z` });
    if (prev === null || tn > prev) kvSet('budget:us-debt-tn', tn);
  }
  return result;
}

/** Everything the profile's budget section shows. */
export async function budgetFor(placeId: string) {
  const e = getEntity(placeId); if (!e) return null;
  const iso3 = e.type === 'country' ? e.iso3 : undefined;
  const [imf, wb, cofog, us] = await Promise.allSettled([
    iso3 ? imfBudget(iso3) : Promise.resolve(null),
    iso3 || placeId === 'igo:eu' ? wbCountrySeries(iso3 || 'EUU', BUDGET_INDICATORS) : Promise.resolve(null),
    cofogFor(placeId),
    iso3 === 'USA' ? usFiscal() : Promise.resolve(null),
  ]);
  const val = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
  const wbv = val(wb) as any;
  return {
    fiscalYear: iso3 ? fiscalYear(iso3) : null,
    imf: val(imf), imfError: imf.status === 'rejected' ? String((imf.reason as any)?.message) : undefined,
    wb: wbv ? { indicators: wbv.data.filter((i: any) => i.latest), fetchedAt: wbv.fetchedAt, stale: wbv.stale } : null, wbError: wb.status === 'rejected' ? String((wb.reason as any)?.message) : undefined,
    cofog: val(cofog), cofogError: cofog.status === 'rejected' ? String((cofog.reason as any)?.message) : undefined,
    us: val(us),
  };
}

/** The figures open pages show, as one fingerprint: pages are told only when it changes (a new day's
 *  debt, a new month's statement), not after every round. Kept in kv, so a restart is no news either. */
export function fiscalSig(r: Awaited<ReturnType<typeof usFiscal>>) {
  return crypto.createHash('sha1').update(JSON.stringify([r.debt?.latest, r.interest && [r.interest.date, r.interest.fytdTotal], r.rates && [r.rates.date, r.rates.marketable], r.mts?.deficit && [r.mts.deficit.latestMonth, r.mts.deficit.latest, r.mts.receipts?.latest, r.mts.outlays?.latest]])).digest('hex').slice(0, 16);
}
const EU_SPENDING_EVERY = 7 * 86400_000;
export function startBudgets() {
  // US debt: posted each working day, checked every 6 hours (also records the "passed $N trillion" change).
  registerJob({
    id: 'us-fiscal', label: 'US federal debt, interest and monthly budget', group: 'markets', everyMs: 6 * 3600_000, firstDelayMs: 30000, sourceIds: ['us-treasury-fiscal', 'fred'],
    rhythm: 'debt every working day; interest and the Monthly Treasury Statement monthly', expectNewestDays: 10,
    run: async (ctx) => {
      const r = await usFiscal({ maxAgeSec: ctx.maxAgeSec, grace: 0 });
      if (!r.debt && !r.mts && !r.interest && !r.rates) throw new Error(`nothing could be read: ${r.debtError || r.mtsError || 'Fiscal Data and FRED did not answer'}`.slice(0, 300));
      const sig = fiscalSig(r); const changed = sig !== kvGet<string | null>('budget:us-fiscal:sig', null);
      if (changed) kvSet('budget:us-fiscal:sig', sig);
      publishRun('budgets', changed);
      const missing = [!r.debt && 'debt', !r.interest && 'interest', !r.rates && 'average rates', !r.mts && 'monthly statement'].filter(Boolean) as string[];
      const older = [r.interest?.stale && 'interest', r.rates?.stale && 'average rates', r.mts?.stale && 'monthly statement'].filter(Boolean) as string[];
      const fetched = [r.debt?.fetchedAt, r.interest?.fetchedAt, r.rates?.fetchedAt, r.mts?.fetchedAt].filter(Boolean).sort() as string[];
      return { detail: `${r.debt?.latest ? `Debt $${(r.debt.latest.total / 1e12).toFixed(2)} trn on ${r.debt.latest.date}${r.debt.stale ? ' (older copy)' : ''}` : `Debt not read${r.debtError ? ` (${r.debtError.slice(0, 80)})` : ''}`}${missing.length ? `; not read: ${missing.join(', ')}` : ''}${older.length ? `; older copy: ${older.join(', ')}` : ''}${changed ? '' : '; no new figures since the last round'}`,
        fresh: !missing.length && ![r.debt, r.interest, r.rates, r.mts].some((x) => x?.stale), fetchedAt: fetched[0], newest: r.debt?.latest?.date, changed };
    },
  });
  // Spending by function, EU aggregate: annual, published by Eurostat about ten months after the year.
  registerJob({
    id: 'eu-spending', label: 'EU government spending by function (Eurostat COFOG)', group: 'markets', everyMs: EU_SPENDING_EVERY, firstDelayMs: 120_000, sourceIds: ['eurostat-cofog'],
    rhythm: 'once a year (each year’s figures about ten months after it ends), with revisions', expectNewestDays: 400,
    run: async (ctx) => {
      // Late only when a whole round was missed: a round minutes after it was due (ctx.gapMs is almost never 0) is on time.
      const c = await refreshEuSpending({ maxAgeSec: ctx.maxAgeSec, lateSince: ctx.lastSuccessAt != null && ctx.gapMs >= EU_SPENDING_EVERY ? ctx.lastSuccessAt : undefined });
      const total = c.items.find((i) => i.code === 'TOTAL');
      return { detail: `EU aggregate ${c.year}${c.provisional ? ' (provisional)' : ''}: total spending ${total ? `${total.value.toFixed(1)}% of GDP` : 'not given'}, ${c.items.length} functions; Eurostat updated ${c.updated || '—'}${c.stale ? '; an older copy is in use' : ''}${c.recorded ? '; a new year recorded' : ''}`,
        fresh: !c.stale, fetchedAt: c.fetchedAt, newest: c.updated, recorded: c.recorded, changed: c.recorded > 0 };
    },
  });
}
