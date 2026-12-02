// Synthetic IMF PortWatch answers for `npm run check:shipping`.
//
// Every number, name of an event or port, and page id here is made up. The IMF's terms leave the
// redistribution of PortWatch data unclear (questions go to copyright@imf.org), so no real PortWatch
// data is kept in this repository. What is real is the shape: the ArcGIS FeatureServer envelope, the
// field names and types of the five layers (read from their metadata in November 2026), dates as
// "YYYY-MM-DD" in date-only fields and epoch milliseconds in date fields, and the error answers
// ArcGIS sends with HTTP 200. Chokepoint ids and names are the real ones, since the code is keyed
// on them; their traffic is invented to exercise each case the checks need.

export const LATEST = '2026-11-22'; // a Sunday, in ISO week 2026-W47
export const PORTS_LATEST = '2026-11-20';
export const FETCH_DAYS = 562; // must match server/shipping.ts (the check compares)

const DAY = 86400_000;
const t0 = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(t0(d) + n * DAY).toISOString().slice(0, 10);
const between = (d: string, a: string, b: string) => d >= a && d <= b;
const hex = (c: string) => c.repeat(32);

// ───────────── Field lists, as the layers declare them ─────────────
const F = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ name, type: `esriFieldType${type}`, alias: name, ...extra });
const DAY_FIELDS = [F('date', 'DateOnly', { sqlType: 'sqlTypeDate' }), F('portid', 'String', { length: 4000 }), F('portname', 'String', { length: 4000 }),
  ...['n_total', 'n_tanker', 'n_container', 'n_dry_bulk', 'n_general_cargo', 'n_roro'].map((n) => F(n, 'Integer', { sqlType: 'sqlTypeInteger' }))];
const META_FIELDS = [F('portid', 'String'), F('portname', 'String'), F('lat', 'Double'), F('lon', 'Double'), F('pageid', 'String'), F('industry_top1', 'String'), F('industry_top2', 'String'), F('industry_top3', 'String')];
const EVENT_FIELDS = [F('eventid', 'Integer'), F('eventtype', 'String'), F('eventname', 'String'), F('htmlname', 'String'), F('alertlevel', 'String'), F('country', 'String'), F('fromdate', 'Date', { length: 8 }),
  F('todate', 'Date', { length: 8 }), F('severitytext', 'String'), F('editdate', 'Date', { length: 8 }), F('affectedports', 'String'), F('n_affectedports', 'SmallInteger'), F('pageid', 'String')];
const PORT_FIELDS = [F('portid', 'String'), F('portname', 'String'), F('country', 'String'), F('ISO3', 'String'), F('lat', 'Double'), F('lon', 'Double'), F('share_country_maritime_import', 'Double'),
  F('share_country_maritime_export', 'Double'), F('LOCODE', 'String'), F('pageid', 'String'), F('industry_top1', 'String'), F('industry_top2', 'String'), F('industry_top3', 'String')];

/** The envelope every ArcGIS query answer comes in. */
export function envelope(fields: unknown[], rows: Record<string, unknown>[], exceeded = false, geometryType?: string) {
  return {
    objectIdFieldName: 'ObjectId', uniqueIdField: { name: 'ObjectId', isSystemMaintained: true }, globalIdFieldName: '',
    ...(geometryType ? { geometryType, spatialReference: { wkid: 102100, latestWkid: 3857 } } : {}),
    fields, ...(exceeded ? { exceededTransferLimit: true } : {}), features: rows.map((attributes) => ({ attributes })),
  };
}
const statFields = (names: [string, string][]) => names.map(([n, t]) => F(n, t));
export const latestStats = (date: string) => envelope(statFields([['latest', 'DateOnly']]), [{ latest: date }]);
/** The newest row of a daily layer, as a query ordered by date (newest first) with one record answers:
 *  how the newest day is read where the layer refuses the max(date) statistic. */
export const newestRow = (date: string) => envelope([F('date', 'DateOnly', { sqlType: 'sqlTypeDate' })], [{ date }]);

// ───────────── Chokepoints ─────────────
type Split = [tanker: number, container: number, dry_bulk: number, general_cargo: number, roro: number];
const row = (date: string, portid: string, portname: string, s: Split) => ({ date, portid, portname, n_total: s.reduce((a, b) => a + b, 0), n_tanker: s[0], n_container: s[1], n_dry_bulk: s[2], n_general_cargo: s[3], n_roro: s[4] });
/** Split a day's total by fixed shares; ro-ro takes what rounding leaves, so the parts add up. */
const split = (total: number, shares: [number, number, number, number]): Split => {
  const p = shares.map((s) => Math.round(total * s)) as [number, number, number, number];
  return [...p, Math.max(0, total - p.reduce((a, b) => a + b, 0))] as Split;
};

export interface CpDef { portid: string; portname: string; lat: number | null; lon: number | null; day?: (d: string) => Split | null; }
/** What each synthetic chokepoint is there to show. */
export const CHOKEPOINTS: CpDef[] = [
  // Steady on a year earlier (0%), and named by an open register event; but 67 ships a day in 2022–23
  // against 40 since 2024, so 40% below its 2022–23 level since 3 January 2024, before the counts held.
  { portid: 'chokepoint1', portname: 'Suez Canal', lat: 30.6, lon: 32.4, day: (d) => (d < '2024-01-01' ? [25, 17, 15, 7, 3] : [15, 10, 9, 4, 2]) },
  // The same days a year earlier are missing: no comparison; and 18 November 2022 is missing, so the
  // latest week has no 2022–23 level either.
  { portid: 'chokepoint2', portname: 'Panama Canal', lat: 9.1, lon: -79.8, day: (d) => (between(d, '2025-11-16', '2025-11-22') || d === '2022-11-18' ? null : [12, 8, 6, 3, 1]) },
  // Up 20% since July 2026; one day carries a negative count (treated as missing).
  { portid: 'chokepoint3', portname: 'Bosporus Strait', lat: 41.2, lon: 29.1, day: (d) => (d >= '2026-07-01' ? [36, 24, 30, 24, 6] : [30, 20, 25, 20, 5]) },
  // A fresh fall in the latest week only, after quiet weeks: −40%, an alert keyed to 2026-W47.
  { portid: 'chokepoint4', portname: 'Bab el-Mandeb Strait', lat: 12.8, lon: 43.3, day: (d) => (between(d, '2026-11-16', '2026-11-22') ? [8, 5, 6, 4, 1] : [14, 8, 10, 6, 2]) },
  // Fell a week earlier (from 9 November) and is still down: the alert catches up, keyed to 2026-W46.
  { portid: 'chokepoint5', portname: 'Malacca Strait', lat: 1.5, lon: 102.7, day: (d) => (d >= '2026-11-09' ? [42, 33, 30, 12, 3] : [70, 55, 50, 20, 5]) },
  // A long collapse from 1 March 2026: down by half or more, but not a new fall.
  { portid: 'chokepoint6', portname: 'Strait of Hormuz', lat: 26.3, lon: 56.9, day: (d) => (d >= '2026-03-01' ? [1, 0, 1, 1, 0] : [45, 15, 12, 6, 2]) },
  // Noisy: −35% now, but also −33% two weeks ago, so not four quiet weeks: no alert.
  { portid: 'chokepoint7', portname: 'Cape of Good Hope', lat: -34.9, lon: 20.9, day: (d) => {
    const t = between(d, '2026-11-16', '2026-11-22') ? 65 : between(d, '2026-11-09', '2026-11-15') ? 80 : between(d, '2026-11-02', '2026-11-08') ? 67
      : between(d, '2026-10-26', '2026-11-01') ? 90 : between(d, '2026-10-19', '2026-10-25') ? 95 : 100;
    return split(t, [0.2, 0.2, 0.5, 0.08]);
  } },
  // No daily counts at all: shown as missing, never as zero.
  { portid: 'chokepoint9', portname: 'Dover Strait', lat: 51.0, lon: 1.5 },
  // A position off the globe: in the table, left off the map.
  { portid: 'chokepoint10', portname: 'Oresund Strait', lat: 55.5, lon: 500, day: () => [10, 5, 5, 20, 5] },
  // Tiny: a fresh −79% fall, but 2 ships a day a year earlier is below the alert minimum.
  { portid: 'chokepoint26', portname: 'Bering Strait', lat: 66.0, lon: -165.5, day: (d) => (between(d, '2026-11-16', '2026-11-22') ? ([1, 0, 0, 0, 0].map((v, i) => (['2026-11-16', '2026-11-18', '2026-11-20'].includes(d) && i === 0 ? 1 : 0)) as Split) : [1, 0, 0, 1, 0]) },
];
const PAGE = (c: string) => hex(c);
export const META_ROWS = CHOKEPOINTS.map((c, i) => ({ portid: c.portid, portname: c.portname, lat: c.lat, lon: c.lon, pageid: PAGE('abcdef0123456789'[i % 16]),
  industry_top1: i % 2 ? null : 'Mineral Products', industry_top2: i % 2 ? null : 'Vegetable Products', industry_top3: null }));
export const chokepointMeta = () => envelope(META_FIELDS, META_ROWS, false, 'esriGeometryPoint');

/** Daily rows from the first fetched day to the latest, ordered by date then id (as the query asks),
 *  with the malformed rows the parser must survive. */
export function chokepointDayRows(from = addDays(LATEST, -FETCH_DAYS), to = LATEST) {
  const out: Record<string, unknown>[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const c of [...CHOKEPOINTS].sort((a, b) => a.portid.localeCompare(b.portid))) {
      const s = c.day?.(d); if (!s) continue;
      const r: Record<string, unknown> = row(d, c.portid, c.portname, s);
      if (c.portid === 'chokepoint3' && d === '2026-06-01') r.n_total = -5; // a negative count: missing
      out.push(r);
      if (c.portid === 'chokepoint1' && d === '2026-11-21') out.push({ ...r, n_total: 999 }); // a second row for the same day: ignored
    }
  }
  out.push({ date: 'not-a-date', portid: 'chokepoint1', portname: 'Suez Canal', n_total: 1, n_tanker: 1, n_container: 0, n_dry_bulk: 0, n_general_cargo: 0, n_roro: 0 });
  out.push({ date: '2026-11-20', portid: null, portname: null, n_total: 3, n_tanker: 1, n_container: 1, n_dry_bulk: 1, n_general_cargo: 0, n_roro: 0 });
  out.push({ date: '2024-01-01', portid: 'chokepoint1', portname: 'Suez Canal', n_total: 40, n_tanker: 15, n_container: 10, n_dry_bulk: 9, n_general_cargo: 4, n_roro: 2 });
  return out;
}
export const MALFORMED = { skipped: 3, duplicates: 1 };
export const dayPage = (rows: Record<string, unknown>[], exceeded: boolean) => envelope(DAY_FIELDS, rows, exceeded);

/** What the provider's statistics query gives for the baseline year: averages over the days that have a count. */
export function baselineStats(year = 2025) {
  const rows: Record<string, unknown>[] = [];
  for (const c of CHOKEPOINTS) {
    if (!c.day) continue;
    const sums = [0, 0, 0, 0, 0, 0]; let n = 0;
    for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = addDays(d, 1)) {
      const s = c.day(d); if (!s) continue;
      n++; sums[0] += s.reduce((a, b) => a + b, 0); s.forEach((v, i) => { sums[i + 1] += v; });
    }
    rows.push({ avg_total: sums[0] / n, avg_tanker: sums[1] / n, avg_container: sums[2] / n, avg_dry_bulk: sums[3] / n, avg_general_cargo: sums[4] / n, avg_roro: sums[5] / n, days: n, portid: c.portid });
  }
  return envelope(statFields([['avg_total', 'Double'], ['avg_tanker', 'Double'], ['avg_container', 'Double'], ['avg_dry_bulk', 'Double'], ['avg_general_cargo', 'Double'], ['avg_roro', 'Double'], ['days', 'Integer'], ['portid', 'String']]), rows);
}
/** The reference years (2022 and 2023) as PortWatch's statistics queries sum them: by chokepoint (the
 *  fingerprint, `half` undefined) or by chokepoint and calendar day in one half of the year ('h1':
 *  January to June, 'h2': July to December). `change` can alter one day's row, as a revision would. */
export const REF_YEARS = [2022, 2023];
type RefRow = Record<string, number | string>;
export function referenceStats(half?: 'h1' | 'h2', change?: (portid: string, date: string, s: Split) => Split | null) {
  const groups = new Map<string, RefRow>();
  for (const c of [...CHOKEPOINTS].sort((a, b) => a.portid.localeCompare(b.portid))) {
    if (!c.day) continue;
    for (let d = `${REF_YEARS[0]}-01-01`; d <= `${REF_YEARS.at(-1)}-12-31`; d = addDays(d, 1)) {
      const m = +d.slice(5, 7);
      if (half && (half === 'h1' ? m > 6 : m < 7)) continue;
      let s = c.day(d); if (s && change) s = change(c.portid, d, s); if (!s) continue;
      const k = half ? `${c.portid}|${m}|${+d.slice(8, 10)}` : c.portid;
      const g = groups.get(k) || { s_total: 0, s_tanker: 0, s_container: 0, s_dry_bulk: 0, s_general_cargo: 0, s_roro: 0, days: 0, portid: c.portid, ...(half ? { month: m, day: +d.slice(8, 10) } : {}) };
      (g.s_total as number) += s.reduce((a, b) => a + b, 0); (g.s_tanker as number) += s[0]; (g.s_container as number) += s[1]; (g.s_dry_bulk as number) += s[2]; (g.s_general_cargo as number) += s[3]; (g.s_roro as number) += s[4]; (g.days as number)++;
      groups.set(k, g);
    }
  }
  const fields = statFields([['s_total', 'Double'], ['s_tanker', 'Double'], ['s_container', 'Double'], ['s_dry_bulk', 'Double'], ['s_general_cargo', 'Double'], ['s_roro', 'Double'], ['days', 'Integer'], ['portid', 'String'], ...(half ? [['month', 'Integer'], ['day', 'Integer']] as [string, string][] : [])]);
  return envelope(fields, [...groups.values()]);
}
/** The reference copy the shipping job keeps, worked out here independently of the module: per chokepoint,
 *  [days, ships, tankers, containers, dry bulk, general cargo, ro-ro] over both years, and the same by
 *  calendar day ("MM-DD"). */
export function referenceCopy() {
  const totals: Record<string, number[]> = {}; const byDay: Record<string, Record<string, number[]>> = {};
  for (const c of CHOKEPOINTS) {
    if (!c.day) continue;
    for (let d = `${REF_YEARS[0]}-01-01`; d <= `${REF_YEARS.at(-1)}-12-31`; d = addDays(d, 1)) {
      const s = c.day(d); if (!s) continue;
      const add = (a: number[]) => { a[0]++; a[1] += s.reduce((x, y) => x + y, 0); s.forEach((v, i) => { a[i + 2] += v; }); };
      add(totals[c.portid] ||= [0, 0, 0, 0, 0, 0, 0]);
      add((byDay[c.portid] ||= {})[d.slice(5)] ||= [0, 0, 0, 0, 0, 0, 0]);
    }
  }
  return { years: [...REF_YEARS], totals, byDay };
}
/** Older daily totals (date, chokepoint, ships), as the query for a fall that began before the counts held asks for them. */
export const historyRows = (ids: string[], from: string, to: string) => chokepointDayRows(from, to).filter((r) => typeof r.portid === 'string' && ids.includes(r.portid) && typeof r.date === 'string' && r.date >= from && r.date <= to).map(({ date, portid, n_total }) => ({ date, portid, n_total }));
export const CP_EDITED = Date.UTC(2026, 10, 24, 11, 18, 11);
export const chokepointInfo = () => ({ currentVersion: 12, id: 0, name: 'Daily_Chokepoints_Data', type: 'Table', maxRecordCount: 10000, editingInfo: { lastEditDate: CP_EDITED, dataLastEditDate: CP_EDITED, schemaLastEditDate: Date.UTC(2024, 0, 1) }, fields: DAY_FIELDS });
/** The copy of the chokepoint answers as the module keeps it in its cache (two pages of days). */
export function chokepointBundle() {
  const rows = chokepointDayRows();
  const info = chokepointInfo();
  return { info: { name: info.name, type: info.type, maxRecordCount: info.maxRecordCount, editingInfo: info.editingInfo }, meta: chokepointMeta(), latest: latestStats(LATEST),
    days: [dayPage(rows.slice(0, 2000), true), dayPage(rows.slice(2000), false)], base: baselineStats() };
}

// ───────────── Disruption register ─────────────
export const REG_EDITED = Date.UTC(2026, 7, 15, 10, 18, 26);
export const EVENT_ROWS: Record<string, unknown>[] = [
  { eventid: 9000001, eventtype: 'OT', eventname: 'TEST-STRAIT-26', htmlname: 'Test: traffic disruption in a strait', alertlevel: 'RED', country: null, fromdate: Date.UTC(2026, 2, 1), todate: null, severitytext: '', editdate: Date.UTC(2026, 2, 1), affectedports: 'chokepoint6', n_affectedports: 1, pageid: hex('1') },
  { eventid: 9000002, eventtype: 'OT', eventname: 'TEST-SEA-23', htmlname: 'Test: disruption at sea', alertlevel: 'RED', country: null, fromdate: Date.UTC(2023, 11, 16), todate: null, severitytext: null, editdate: Date.UTC(2024, 1, 22), affectedports: 'chokepoint4; chokepoint1; chokepoint7', n_affectedports: 3, pageid: hex('2') },
  { eventid: 9000003, eventtype: 'TC', eventname: 'TESTSTORM-26', htmlname: 'Tropical Cyclone TESTSTORM-26', alertlevel: 'ORANGE', country: 'Egypt; Sudan', fromdate: Date.UTC(2026, 6, 1, 6), todate: Date.UTC(2026, 6, 5, 18), severitytext: 'Tropical storm (maximum wind speed of 100 km/h)', editdate: REG_EDITED, affectedports: 'port9001, port9003', n_affectedports: 2, pageid: null },
  { eventid: 9000004, eventtype: 'EQ', eventname: 'Earthquake in Testland', htmlname: 'Earthquake in Testland', alertlevel: 'GREEN', country: 'Testland', fromdate: Date.UTC(2026, 7, 14, 8, 30), todate: Date.UTC(2026, 7, 14, 8, 30), severitytext: 'Magnitude 6.1M, Depth:10km', editdate: REG_EDITED, affectedports: null, n_affectedports: 0, pageid: 'not-a-page-id' },
  { eventid: 9000005, eventtype: 'OT', eventname: 'TEST-CANAL-23', htmlname: 'Test: restrictions at a canal', alertlevel: 'RED', country: null, fromdate: Date.UTC(2023, 10, 3), todate: Date.UTC(2024, 7, 5), severitytext: null, editdate: Date.UTC(2024, 1, 26), affectedports: 'chokepoint2', n_affectedports: 1, pageid: hex('5') },
  { eventid: 9000006, eventtype: 'FL', eventname: '', htmlname: '', alertlevel: 'RED', country: 'Nowhere', fromdate: Date.UTC(2026, 0, 1), todate: Date.UTC(2026, 0, 2), severitytext: null, editdate: REG_EDITED, affectedports: null, n_affectedports: 0, pageid: null },
  { eventid: 9000001, eventtype: 'OT', eventname: 'TEST-STRAIT-26 (second row)', htmlname: '', alertlevel: 'RED', country: null, fromdate: Date.UTC(2026, 2, 1), todate: null, severitytext: '', editdate: REG_EDITED, affectedports: 'chokepoint6', n_affectedports: 1, pageid: null },
  { eventid: 9000007, eventtype: 'XX', eventname: 'Undated event', htmlname: null, alertlevel: null, country: null, fromdate: null, todate: null, severitytext: null, editdate: null, affectedports: 'port9999', n_affectedports: null, pageid: null },
];
export const disruptionInfo = () => ({ currentVersion: 12, id: 0, name: 'portwatch_disruptions_database', type: 'Feature Layer', maxRecordCount: 2000, editingInfo: { lastEditDate: REG_EDITED, dataLastEditDate: REG_EDITED }, fields: EVENT_FIELDS });
export const disruptionEvents = () => envelope(EVENT_FIELDS, EVENT_ROWS, false, 'esriGeometryPolygon');
export function disruptionBundle() {
  const info = disruptionInfo();
  return { info: { name: info.name, type: info.type, maxRecordCount: info.maxRecordCount, editingInfo: info.editingInfo }, events: [disruptionEvents()] };
}

// ───────────── Ports of a country ─────────────
export const PORT_ROWS: Record<string, unknown>[] = [
  { portid: 'port9004', portname: 'Delta Port', country: 'Egypt', ISO3: 'EGY', lat: 31.2, lon: 29.9, share_country_maritime_import: 10, share_country_maritime_export: 15, LOCODE: 'EG DLT', pageid: hex('4'), industry_top1: 'Metals', industry_top2: null, industry_top3: null },
  { portid: 'port9001', portname: 'Alpha Harbour', country: 'Egypt', ISO3: 'EGY', lat: 31.1, lon: 29.8, share_country_maritime_import: 30, share_country_maritime_export: 20, LOCODE: 'EG ALP', pageid: hex('a'), industry_top1: 'Mineral Products', industry_top2: 'Vegetable Products', industry_top3: 'Metals' },
  { portid: 'port9002', portname: 'Beta Oil Terminal', country: 'Egypt', ISO3: 'EGY', lat: 31.0, lon: 29.6, share_country_maritime_import: 0, share_country_maritime_export: 40, LOCODE: null, pageid: hex('b'), industry_top1: null, industry_top2: null, industry_top3: null },
  { portid: 'port9003', portname: 'Gamma Port', country: 'Egypt', ISO3: 'EGY', lat: 29.6, lon: 32.4, share_country_maritime_import: 25, share_country_maritime_export: 10, LOCODE: 'EG GMA', pageid: hex('c'), industry_top1: null, industry_top2: null, industry_top3: null },
  { portid: 'port9005', portname: 'Epsilon Port', country: 'Egypt', ISO3: 'EGY', lat: 31.3, lon: 32.3, share_country_maritime_import: 12, share_country_maritime_export: 5, LOCODE: 'EG EPS', pageid: hex('e'), industry_top1: null, industry_top2: null, industry_top3: null },
  { portid: 'port9006', portname: 'Zeta Quay', country: 'Egypt', ISO3: 'EGY', lat: 26.7, lon: 33.9, share_country_maritime_import: null, share_country_maritime_export: 2, LOCODE: 'EG ZTA', pageid: null, industry_top1: null, industry_top2: null, industry_top3: null },
  { portid: 'port9007', portname: 'Eta Anchorage', country: 'Egypt', ISO3: 'EGY', lat: 28.3, lon: 33.1, share_country_maritime_import: 150, share_country_maritime_export: null, LOCODE: 'EG ETA', pageid: null, industry_top1: null, industry_top2: null, industry_top3: null },
  { portid: 'port9001', portname: 'Alpha Harbour (second row)', country: 'Egypt', ISO3: 'EGY', lat: 31.1, lon: 29.8, share_country_maritime_import: 1, share_country_maritime_export: 1, LOCODE: null, pageid: null, industry_top1: null, industry_top2: null, industry_top3: null },
];
export const portsDb = (iso3: string) => envelope(PORT_FIELDS, PORT_ROWS.filter((r) => r.ISO3 === iso3), false, 'esriGeometryPoint');
/** Every port's id, name and country, as the register's port names are asked for (two pages). */
export const portNamesPages = () => {
  const rows = PORT_ROWS.map(({ portid, portname, ISO3 }) => ({ portid, portname, ISO3 }));
  const fields = PORT_FIELDS.filter((f) => ['portid', 'portname', 'ISO3'].includes(f.name));
  return [envelope(fields, rows.slice(0, 4), true, 'esriGeometryPoint'), envelope(fields, rows.slice(4), false, 'esriGeometryPoint')];
};
const AGG_FIELDS = statFields([['calls', 'Integer'], ['imports', 'Integer'], ['exports', 'Integer'], ['days', 'Integer']]);
/** Sums over the 28 days to the latest port date (`now`) and the same days a year earlier (`before`). */
export const PORT_AGG: Record<'now' | 'before', Record<string, unknown>[]> = {
  now: [
    { calls: 280, imports: 2_500_000, exports: 1_500_000, days: 28, portid: 'port9001' },
    { calls: 56, imports: 0, exports: 6_000_000, days: 28, portid: 'port9002' },
    { calls: 150, imports: 1_700_000, exports: 600_000, days: 28, portid: 'port9003' },
    { calls: 200, imports: 1_200_000, exports: 950_000, days: 28, portid: 'port9004' },
    { calls: 100, imports: 400_000, exports: 50_000, days: 20, portid: 'port9005' }, // eight days missing: no figure
    { calls: 10, imports: 1_000, exports: 2_000, days: 28, portid: 'port9006' }, // nothing a year earlier
  ],
  before: [
    { calls: 320, imports: 2_000_000, exports: 1_500_000, days: 28, portid: 'port9001' },
    { calls: 28, imports: 0, exports: 2_000_000, days: 28, portid: 'port9002' },
    { calls: 150, imports: 2_125_000, exports: 480_000, days: 28, portid: 'port9003' },
    { calls: 250, imports: 1_500_000, exports: 1_000_000, days: 28, portid: 'port9004' },
    { calls: 100, imports: 400_000, exports: 50_000, days: 28, portid: 'port9005' },
  ],
};
export const portAgg = (iso3: string, which: 'now' | 'before') => envelope([...AGG_FIELDS, F('portid', 'String')], iso3 === 'EGY' ? PORT_AGG[which] : []);
export const countryBundle = (iso3: string) => ({ latest: latestStats(PORTS_LATEST), db: [portsDb(iso3)], now: [portAgg(iso3, 'now')], before: [portAgg(iso3, 'before')] });

/** Port calls summed by country, for the map layer. */
export const COUNTRY_AGG: Record<'now' | 'before', Record<string, unknown>[]> = {
  now: [
    { calls: 920, imports: 10_120_169, exports: 10_112_626, days: 364, ISO3: 'EGY' }, // 13 ports
    { calls: 3719, imports: 38_402_649, exports: 31_977_538, days: 84, ISO3: 'SGP' }, // 3 ports
    { calls: 20, imports: 100, exports: 100, days: 56, ISO3: 'MLT' }, // too few a year earlier
    { calls: 3000, imports: 1, exports: 1, days: 280, ISO3: 'NLD' }, // ten ports now, nine then
    { calls: 900, imports: 1, exports: 1, days: 140, ISO3: 'BEL' }, // nothing a year earlier
    { calls: 10, imports: 1, exports: 1, days: 28, ISO3: 'X1' }, // not a country code
  ],
  before: [
    { calls: 937, imports: 8_843_487, exports: 5_853_837, days: 364, ISO3: 'EGY' },
    { calls: 4074, imports: 36_951_578, exports: 31_639_065, days: 84, ISO3: 'SGP' },
    { calls: 12, imports: 100, exports: 100, days: 56, ISO3: 'MLT' },
    { calls: 2800, imports: 1, exports: 1, days: 252, ISO3: 'NLD' },
  ],
};
export const countryAgg = (which: 'now' | 'before') => envelope([...AGG_FIELDS, F('ISO3', 'String')], COUNTRY_AGG[which]);
export const countriesBundle = () => ({ latest: latestStats(PORTS_LATEST), now: [countryAgg('now')], before: [countryAgg('before')] });

/** PortWatch's ArcGIS services directory: on 30 Nov 2026 it answered with no services at all; the checks
 *  also use one that lists look-alike layers. */
export const servicesDirectory = (names: string[]) => ({ currentVersion: 12, services: names.map((name) => ({ name, type: 'FeatureServer' })) });

// ───────────── What ArcGIS sends (with HTTP 200) when a layer is gone or a query is refused ─────────────
// `badUrl` is the answer Daily_Chokepoints_Data gave every query on 30 Nov 2026 (its description still answered).
export const ARCGIS_ERRORS = {
  missing: { error: { code: 499, message: 'Item does not exist or is inaccessible.', messageCode: 'CONT_0001', details: ['Item does not exist or is inaccessible.'] } },
  badUrl: { error: { code: 400, message: 'Invalid URL', details: ['Invalid URL'] } },
  badQuery: { error: { code: 400, message: 'Cannot perform query. Invalid query parameters.', details: ["'Invalid field: nosuchfield' parameter is invalid"] } },
};
