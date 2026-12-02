// Shipping lanes and chokepoints (function LANE): ships passing the world's sea chokepoints each day,
// against the same days of 2022–23 (before the Red Sea and Hormuz disruptions) and the same days a year
// earlier, by vessel type, with PortWatch's own disruption register and the terminal's shipping alerts.
// Data: GET /api/shipping (server/shipping.ts).
import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, Quality, SourceRef, Unavailable } from '../components/common';
import { LineChart, Sparkline, type Series } from '../components/Charts';
import { useIsDark } from '../state';
import { ago, fmtDate } from '../format';
import { overlayColor, overlayDef } from '../map/overlays';
import { AlertLevel, ChangeText, Citation, RegisterLine, eventDates, fmtShips, portsText, type RegisterEvent } from './shippingBits';
import { alertDateWords } from '../../shared/shipping';

type Level = 'down50' | 'down15' | 'flat' | 'up15' | 'nocmp';
interface Win { from: string; to: string; span: number; days: number; avg: number | null; byType: Record<string, number | null>; }
interface Choke {
  id: string; name: string; url: string; latestDate: string; week: Win; yearAgo: Win; changePct: number | null; changeByType: Record<string, number | null>;
  baseline: { year: number; avg: number | null; byType: Record<string, number | null>; days: number } | null; vsBaselinePct: number | null;
  level: Level; fewShips: boolean; spark: (number | null)[]; industries: string[]; events: RegisterEvent[];
  reference: { avg: number | null; byType: Record<string, number | null>; days: number; calendarDays: number } | null; vsReferencePct: number | null;
  referenceLevel: Level; referenceFew: boolean; belowSince: { from: string; known: boolean } | null;
}
/** The reference period as the server names it ("2022–23", "2022–23, before the Red Sea and Hormuz disruptions"). */
interface RefMeta { label: string; name: string; years: number[]; fetchedAt: string | null; belowPct: number; held?: boolean; error?: string; errorSince?: string; checkedAt?: string; }
/** What the colours compare the last 7 days with: the reference period (the default) or a year earlier. */
type Cmp = 'reference' | 'year';
type Sort = 'busy' | 'ref' | 'fall' | 'name';
/** Register events still relevant to a chokepoint today: no end date, or ended within the last year. */
const liveEvents = (c: Choke) => c.events.filter((e) => e.noEnd || (e.to && Date.parse(e.to) >= Date.parse(c.latestDate) - 365 * 86400_000));
const shortDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
/** "since 1 Mar 2026", or "since before 16 May 2025" when the fall goes back past the counts held. */
const sinceText = (c: Choke) => c.belowSince && `since ${c.belowSince.known ? '' : 'before '}${fmtDate(c.belowSince.from)}`;
/** A missing change goes last, whichever way the list is sorted (two missing values would give NaN). */
const byChange = (k: 'changePct' | 'vsReferencePct') => (a: Choke, b: Choke) => (a[k] == null ? (b[k] == null ? 0 : 1) : b[k] == null ? -1 : a[k]! - b[k]!);

export function ShippingPage() {
  const { data, loading, error } = useApi<any>('/shipping', 3600_000);
  const [sp, setSp] = useSearchParams();
  const [sort, setSort] = useState<Sort>('busy');
  const dark = useIsDark();
  const detail = useRef<HTMLDivElement>(null);
  const list: Choke[] = data?.chokepoints || [];
  const ref: RefMeta | undefined = data?.reference;
  const R = ref?.label || '2022–23';
  // The colours compare with the reference period unless the address says a year earlier (?cmp=year), or
  // the reference counts are not held yet.
  const cmp: Cmp = sp.get('cmp') === 'year' || (sp.get('cmp') !== 'reference' && ref && !ref.held) ? 'year' : 'reference';
  const setCmp = (c: Cmp) => { const next = new URLSearchParams(sp); next.set('cmp', c); setSp(next, { replace: true }); };
  const levelOf = (c: Choke) => (cmp === 'reference' ? c.referenceLevel : c.level);
  const pctOf = (c: Choke) => (cmp === 'reference' ? c.vsReferencePct : c.changePct);
  const against = cmp === 'reference' ? R : 'a year earlier';
  // The chokepoint in the chart: the one in the address (?cp=), else the one that lost the most ships a
  // day against the comparison the colours use.
  const fallback = useMemo(() => {
    const before = (c: Choke) => (cmp === 'reference' ? c.reference?.avg ?? null : c.yearAgo.avg);
    return [...list].filter((c) => c.week.avg != null && before(c) != null).sort((a, b) => (before(b)! - b.week.avg!) - (before(a)! - a.week.avg!))[0]?.id ?? list[0]?.id;
  }, [list, cmp]);
  const picked = sp.get('cp');
  const sel = list.find((c) => c.id === picked) || list.find((c) => c.id === fallback);
  const choose = (id: string) => {
    const next = new URLSearchParams(sp); next.set('cp', id); setSp(next, { replace: true });
    setTimeout(() => detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  const rows = useMemo(() => [...list].sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name)
    : sort === 'fall' ? byChange('changePct')(a, b) || a.name.localeCompare(b.name)
    : sort === 'ref' ? byChange('vsReferencePct')(a, b) || a.name.localeCompare(b.name)
    : (b.week.avg ?? -1) - (a.week.avg ?? -1)), [list, sort]);

  if (loading && !data) return <div className="page wide"><h1>Shipping lanes and chokepoints</h1><Loading lines={10} /></div>;
  if (error && !data) return <div className="page wide"><h1>Shipping lanes and chokepoints</h1><Unavailable>Shipping data unavailable: {error.message}</Unavailable></div>;
  const def = overlayDef('chokepoints');
  const names = new Map(list.map((c) => [c.id, c.name]));
  const sorts: [Sort, string][] = [['busy', 'Busiest first'], ['ref', `Largest fall on ${R}`], ['fall', 'Largest fall on a year earlier'], ['name', 'A to Z']];
  const head = (k: Sort) => ({ k, sort, onSort: setSort, title: sorts.find(([x]) => x === k)?.[1] });
  return (
    <div className="page wide shipPage">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
        <h1>Shipping lanes and chokepoints</h1>
        <Link className="btn primary sm" to={`/?points=${cmp === 'year' ? data.overlayIds?.year || 'chokepoints-yoy' : data.overlayIds?.reference || 'chokepoints'}`}>◎ Show on the map</Link>
      </div>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>
        How many ships passed each of the {list.length} sea chokepoints IMF PortWatch tracks, on average each day in the week to <strong>{fmtDate(data.latestDate)}</strong>,
        against the same days of {ref?.name || R} and against the same days a year earlier.
        Ships are counted from their AIS transponder signals; PortWatch updates the counts weekly and revises earlier days. Context for a fall comes from PortWatch’s own disruption register.
      </p>
      {data.stale && <div className="banner" role="note">PortWatch did not answer the last request{data.trouble?.length ? ` (${data.trouble[0]})` : ''}: these are the counts retrieved {ago(data.fetchedAt)}, on {fmtDate(data.fetchedAt, true)}. The terminal asks again within minutes.</div>}
      {data.overdue && <div className="banner" role="note">The latest day is {data.dataAgeDays} days old: PortWatch has not published its usual weekly update.</div>}
      {ref && !ref.held && <div className="banner" role="note">PortWatch’s {R} counts are not held yet{ref.error ? ` (${ref.error})` : ''}, so no chokepoint is compared with {R}. The terminal’s shipping job reads them by itself and asks again within minutes; the Data page shows each attempt.</div>}
      {ref?.held && ref.error && <div className="banner" role="note">PortWatch’s {R} counts could not be checked again since {fmtDate(ref.errorSince || null, true)} ({ref.error}). The comparison uses the copy checked {ago(ref.fetchedAt || undefined)}, on {fmtDate(ref.fetchedAt, true)}; the terminal keeps asking by itself.</div>}

      <Summary list={list} levelOf={levelOf} pctOf={pctOf} against={against} counts={cmp === 'reference' ? data.referenceCounts : data.counts} levels={cmp === 'reference' ? data.referenceLevels : data.levels} dark={dark} onPick={choose}
        actions={<div className="seg" role="group" aria-label="Colours compare with">
          {([['reference', R], ['year', 'A year earlier']] as [Cmp, string][]).map(([k, l]) => <button key={k} className={cmp === k ? 'on' : ''} aria-pressed={cmp === k} onClick={() => setCmp(k)}>{l}</button>)}
        </div>} />

      <div ref={detail} className="shipAnchor">
        {sel && <ChokepointCard key={sel.id} c={sel} baselineYear={data.baselineYear} citation={data.citation} few={data.fewShipsBelow} refMeta={ref} />}
      </div>

      <Card title={`Ships a day at each chokepoint, 7 days to ${fmtDate(data.latestDate)}`} id="chokepoints"
        actions={<div className="seg" role="group" aria-label="Order">{sorts.map(([k, l]) => <button key={k} className={sort === k ? 'on' : ''} aria-pressed={sort === k} onClick={() => setSort(k)}>{l}</button>)}</div>}>
        <div className="shipScroll">
          <table className="data shipTable">
            <thead><tr>
              <SortHead {...head('name')}>Chokepoint</SortHead><SortHead {...head('busy')} className="r">Ships a day<div className="tiny muted">7-day average</div></SortHead>
              <SortHead {...head('ref')} className="r">Change on {R}<div className="tiny muted">the same days</div></SortHead><SortHead {...head('fall')} className="r">Change on a year earlier</SortHead>
              <th className="r">Tankers</th><th className="r">Containers</th><th className="r">Dry bulk</th>
              <th data-export="skip">Last 12 months</th><th className="r wideHead">{data.baselineYear} daily average<div className="tiny muted">and the last 7 days against it</div></th><th>Week to</th>
            </tr></thead>
            <tbody>{rows.map((c) => (
              // The whole row picks the chokepoint for the chart; the name is the link keyboards reach.
              <tr key={c.id} className={`pick${c.id === sel?.id ? ' on' : ''}`} aria-current={c.id === sel?.id ? 'true' : undefined} onClick={() => choose(c.id)}>
                <td>
                  <span className="dotSw" style={{ background: overlayColor(def, levelOf(c), dark) }} aria-hidden />
                  <a href={`/shipping?cp=${c.id}`} onClick={(e) => e.preventDefault()} title="Show its year by vessel type"><strong>{c.name}</strong></a>
                  {liveEvents(c).map((e) => <div key={e.id} className="tiny"><span className="badge" title={`${e.title} · ${eventDates(e)}`}>Register: {e.name}</span></div>)}
                </td>
                <td className="r num">{fmtShips(c.week.avg)}</td>
                <td className="r">
                  {ref?.held ? <ChangeText pct={c.vsReferencePct} against={`the same days of ${R}`} none="no comparison" /> : <span className="muted">not read yet</span>}
                  {ref?.held && <div className="tiny muted nowrap">{R}: {fmtShips(c.reference?.avg)}</div>}
                  {c.belowSince && <div className="tiny nowrap">below {sinceText(c)}</div>}
                  {c.referenceFew && <div className="tiny muted">few ships</div>}
                </td>
                <td className="r"><ChangeText pct={c.changePct} none="no comparison" /><div className="tiny muted nowrap">a year earlier: {fmtShips(c.yearAgo.avg)}</div>{c.fewShips && <div className="tiny muted">few ships</div>}</td>
                <td className="r num">{fmtShips(c.week.byType.tanker)}</td>
                <td className="r num">{fmtShips(c.week.byType.container)}</td>
                <td className="r num">{fmtShips(c.week.byType.dry_bulk)}</td>
                <td data-export="skip"><Sparkline values={c.spark.filter((v): v is number => v != null)} width={96} height={24} /></td>
                <td className="r num">{fmtShips(c.baseline?.avg)}<div className="tiny"><ChangeText pct={c.vsBaselinePct} against={`the ${data.baselineYear} average`} none="" /></div></td>
                <td className="small tab">{fmtDate(c.latestDate)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="row wrap tiny muted" style={{ gap: 6, marginTop: 8 }}>
          <Quality q="estimate" /> <span>Ships a day of each type, 7-day averages. On {R}: against the same calendar days of {(ref?.years || [2022, 2023]).join(' and ')}, averaged (the terminal’s own calculation). “Below since”: the first day of the current run in which the 7-day average stayed {-(ref?.belowPct ?? -15)}% or more below that level. A year earlier: {fmtDate(data.window.yearEarlierFrom)} to {fmtDate(data.window.yearEarlierTo)}. The line shows the 7-day average through the year. “Few ships”: under {data.fewShipsBelow} a day in what the week is compared with, so a few ships either way swing the percentage. The dots’ colours compare with {against}. Click a chokepoint for its chart by vessel type.</span>
        </div>
      </Card>

      <RegisterCard d={data.disruptions} names={names} citation={data.disruptionCitation} />
      <AlertsCard refLabel={R} />

      <div className="shipFoot">
        <Citation text={data.citation} />
        <div className="tiny muted">Counts retrieved {ago(data.fetchedAt)} ({fmtDate(data.fetchedAt, true)}) · latest day {fmtDate(data.latestDate)}{data.dataUpdated ? ` · PortWatch last updated this data on ${fmtDate(data.dataUpdated)}` : ''}; it updates weekly, on Tuesdays, and the terminal checks every hour whether it has.{ref?.fetchedAt ? ` PortWatch’s ${R} counts checked ${ago(ref.fetchedAt)} (${fmtDate(ref.fetchedAt, true)}); they are read again only when PortWatch revises them.` : ''}</div>
        <ul className="tiny muted shipMethod">{(data.method || []).map((m: string) => <li key={m}>{m}</li>)}</ul>
        <div><SourceRef id="imf-portwatch" /></div>
        <div><SourceRef id="imf-portwatch-disruptions" /></div>
      </div>
    </div>
  );
}

/** A column heading that sorts the table (and says so to screen readers). It lives outside the page's
 *  render, so a re-render keeps the same button, and with it the keyboard focus after Enter. */
function SortHead({ k, sort, onSort, title, children, className }: { k: Sort; sort: Sort; onSort: (k: Sort) => void; title?: string; children: React.ReactNode; className?: string }) {
  return (
    <th className={className} aria-sort={sort === k ? (k === 'busy' ? 'descending' : 'ascending') : undefined}>
      <button className="thSort" onClick={() => onSort(k)} title={title}>{children}{sort === k && <span aria-hidden> ▾</span>}</button>
    </th>
  );
}

/** Which chokepoints fell or rose, in words, with the map's colours beside them. */
function Summary({ list, levelOf, pctOf, against, counts, levels, dark, onPick, actions }: { list: Choke[]; levelOf: (c: Choke) => Level; pctOf: (c: Choke) => number | null; against: string; counts: Record<Level, number>; levels: { key: Level; label: string }[]; dark: boolean; onPick: (id: string) => void; actions: React.ReactNode }) {
  const def = overlayDef('chokepoints');
  const open = new Map<string, { e: RegisterEvent; at: string[] }>();
  for (const c of list) for (const e of c.events) if (e.noEnd) { const x = open.get(e.id) || { e, at: [] }; x.at.push(c.name); open.set(e.id, x); }
  return (
    <Card title="At a glance" id="summary" actions={<div className="row wrap" style={{ gap: 6, alignItems: 'center' }}><span className="tiny muted">Colours compare with</span>{actions}</div>}>
      <div className="shipLevels">
        {levels.filter((l) => counts?.[l.key]).map((l) => {
          const these = list.filter((c) => levelOf(c) === l.key).sort((a, b) => (pctOf(a) ?? 0) - (pctOf(b) ?? 0));
          return (
            <div key={l.key} className="shipLevel">
              <div className="small"><span className="dotSw" style={{ background: overlayColor(def, l.key, dark) }} aria-hidden /><strong>{l.label}</strong> <span className="muted">({counts[l.key]})</span></div>
              {l.key !== 'flat' && <div className="small shipNames">{these.map((c, i) => (
                <span key={c.id}>{i ? ', ' : ''}<span className="shipPair"><button className="linkish" onClick={() => onPick(c.id)}>{c.name}</button>{pctOf(c) != null && <> <ChangeText pct={pctOf(c)} against={against} /></>}</span></span>
              ))}</div>}
            </div>
          );
        })}
      </div>
      {open.size > 0 && (
        <div className="small" style={{ marginTop: 10 }}>
          <div className="muted" style={{ marginBottom: 2 }}>In PortWatch’s disruption register with no end date:</div>
          {[...open.values()].map(({ e, at }) => <div key={e.id}><strong>{e.name}</strong> · {e.title} · <AlertLevel e={e} /> · from {e.from ? fmtDate(e.from) : 'an unknown date'} · {at.join(', ')}</div>)}
        </div>
      )}
    </Card>
  );
}

const TYPE_SERIES: { key: string; label: string; color: string; of: string[] }[] = [
  { key: 'total', label: 'All ships', color: 'var(--s1)', of: ['total'] },
  { key: 'tanker', label: 'Tankers', color: 'var(--s2)', of: ['tanker'] },
  { key: 'container', label: 'Container ships', color: 'var(--s3)', of: ['container'] },
  { key: 'dry_bulk', label: 'Dry bulk', color: 'var(--s4)', of: ['dry_bulk'] },
  { key: 'other', label: 'General cargo and ro-ro', color: 'var(--s5)', of: ['general_cargo', 'roro'] },
];
/** One chokepoint: the week against the reference period, a year earlier and the baseline year, by vessel type, and its year. */
function ChokepointCard({ c, baselineYear, citation, few, refMeta }: { c: Choke; baselineYear: number; citation: string; few: number; refMeta?: RefMeta }) {
  const { data, loading, error } = useApi<any>(`/shipping/chokepoint/${c.id}`, 3600_000);
  const R = refMeta?.label || '2022–23';
  // A taller chart on a phone, where the same drawing is squeezed into a third of the width.
  const [narrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 760px)').matches);
  const series: Series[] = useMemo(() => {
    if (!data?.dates) return [];
    const dates: string[] = data.dates;
    const out: Series[] = TYPE_SERIES.map((s) => {
      const points: Series['points'] = [];
      dates.forEach((d, i) => {
        const parts: (number | null | undefined)[] = s.of.map((k) => data.ma[k]?.[i]);
        // A day without every part is left out of that line, never drawn as zero.
        if (parts.every((v) => v != null)) points.push({ x: Date.parse(d), y: (parts as number[]).reduce((a, b) => a + b, 0), xLabel: shortDay(d) });
      });
      return { label: s.label, color: s.color, points };
    });
    // The reference level of the same 7 calendar days, dashed, in the colour of all ships.
    const refPts: Series['points'] = [];
    dates.forEach((d, i) => { const y = data.referenceLine?.[i]; if (y != null) refPts.push({ x: Date.parse(d), y, xLabel: shortDay(d) }); });
    if (refPts.length > 1) out.splice(1, 0, { label: `All ships, same days of ${R}`, color: 'var(--s1)', points: refPts, dashed: true });
    return out;
  }, [data, R]);
  const types: { key: string; label: string }[] = data?.vesselTypes || [];
  const ev = c.events;
  const hasRef = !!c.reference;
  return (
    <Card title={`${c.name}: ships a day`} id="chokepoint" actions={<a className="btn ghost sm" href={c.url} target="_blank" rel="noreferrer">PortWatch page ↗</a>}>
      <div className="kpis" style={{ margin: '0 0 10px' }}>
        <div className="kpi"><div className="k">7 days to {fmtDate(c.latestDate)}</div><div className="v">{fmtShips(c.week.avg)}</div><div className="m">ships a day · {c.vsReferencePct != null ? <><ChangeText pct={c.vsReferencePct} against={R} sr={false} /> on {R}</> : `no ${R} level`} · {c.changePct != null ? <><ChangeText pct={c.changePct} sr={false} /> on a year earlier</> : 'no year-earlier count'}</div></div>
        <div className="kpi"><div className="k">Same days of {R}</div><div className="v">{fmtShips(c.reference?.avg)}</div><div className="m">{hasRef ? <>ships a day, {refMeta?.name || R}{c.reference!.calendarDays < 7 ? ` (${c.reference!.calendarDays} calendar days: 29 February has no match)` : ''}</> : refMeta && !refMeta.held ? `not read yet: the shipping job reads PortWatch’s ${R} counts by itself` : `no complete count for these days of ${R}`}</div></div>
        <div className="kpi"><div className="k">Same days a year earlier</div><div className="v">{fmtShips(c.yearAgo.avg)}</div><div className="m">ships a day, {fmtDate(c.yearAgo.from)} to {fmtDate(c.yearAgo.to)}</div></div>
        <div className="kpi"><div className="k">{baselineYear} daily average</div><div className="v">{fmtShips(c.baseline?.avg)}</div><div className="m">{c.baseline ? <>last 7 days <ChangeText pct={c.vsBaselinePct} against={`the ${baselineYear} average`} /> against it{c.baseline.days < 365 ? ` (${c.baseline.days} days counted)` : ''}</> : 'not reported'}</div></div>
      </div>
      {c.belowSince && <div className="small" style={{ margin: '-2px 0 8px' }}><strong>15% or more below its {R} level {sinceText(c)}</strong><span className="muted">: the first day of the current run in which the 7-day average stayed that far below the same days of {R}.</span></div>}
      {(c.fewShips || c.referenceFew) && <div className="small muted" style={{ margin: '-2px 0 8px' }}>Few ships pass here: under {few} a day in the same days {c.referenceFew ? `of ${R}` : 'a year earlier'}, so a few ships either way swing the percentage.</div>}
      {ev.length > 0 && (
        <div className="shipRegister">
          <div className="tiny muted">PortWatch’s disruption register lists:</div>
          {ev.map((e) => <RegisterLine key={e.id} e={e} />)}
        </div>
      )}
      <div className="grid2 shipDetail">
        <div>
          <h3 style={{ marginBottom: 6 }}>Last 12 months, 7-day average</h3>
          {loading && !data ? <Loading lines={5} /> : error ? <Unavailable>Daily counts unavailable: {error.message}</Unavailable> : series.some((s) => s.points.length > 1)
            ? <LineChart ariaLabel={`${c.name}: ships a day by vessel type, 7-day average, last 12 months, with the same days of ${R} as a dashed line`} height={narrow ? 300 : 220} series={series} yFormat={(v) => (Number.isInteger(v) || v >= 10 ? Math.round(v).toLocaleString() : v.toFixed(1))} baseline={0} />
            : <Unavailable>Not enough daily counts to draw the year.</Unavailable>}
          {data && !data.referenceLine?.some((v: number | null) => v != null) && <div className="tiny muted" style={{ marginTop: 4 }}>No dashed {R} line: PortWatch’s {R} counts are {refMeta && !refMeta.held ? 'not read yet' : 'missing for these days'}.</div>}
        </div>
        <div>
          <h3 style={{ marginBottom: 6 }}>By vessel type, ships a day</h3>
          <div className="shipScroll">
          <table className="data shipTypes">
            <thead><tr><th>Type</th><th className="r">Last 7 days</th><th className="r">{R}, same days</th><th className="r">A year earlier</th><th className="r">Change on a year earlier</th><th className="r">{baselineYear} average</th></tr></thead>
            <tbody>
              {(types.length ? types : Object.keys(c.week.byType).map((key) => ({ key, label: key }))).map((t) => (
                <tr key={t.key}><td>{t.label}</td><td className="r num">{fmtShips(c.week.byType[t.key])}</td><td className="r num">{fmtShips(c.reference?.byType[t.key])}</td><td className="r num">{fmtShips(c.yearAgo.byType[t.key])}</td>
                  <td className="r"><ChangeText pct={c.changeByType[t.key]} none="—" /></td><td className="r num">{fmtShips(c.baseline?.byType[t.key])}</td></tr>
              ))}
              <tr><td><strong>All ships</strong></td><td className="r num"><strong>{fmtShips(c.week.avg)}</strong></td><td className="r num">{fmtShips(c.reference?.avg)}</td><td className="r num">{fmtShips(c.yearAgo.avg)}</td><td className="r"><ChangeText pct={c.changePct} none="—" /></td><td className="r num">{fmtShips(c.baseline?.avg)}</td></tr>
            </tbody>
          </table>
          </div>
          {c.industries.length > 0 && <div className="tiny muted" style={{ marginTop: 6 }}>Main industries of the goods carried, as PortWatch lists them: {c.industries.join(', ')}.</div>}
        </div>
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>7-day averages of PortWatch’s daily counts, and the {R} level (the same calendar days of {(refMeta?.years || [2022, 2023]).join(' and ')}, averaged), worked out by the terminal{data?.fetchedAt ? ` · counts retrieved ${ago(data.fetchedAt)}` : ''}{refMeta?.fetchedAt ? ` · ${R} counts checked ${ago(refMeta.fetchedAt)}` : ''}. Counts come from ships’ AIS signals and are revised later.</div>
      <Citation text={citation} />
    </Card>
  );
}

type RegFilter = 'chokepoints' | 'year' | 'all';
/** PortWatch's disruption register as it stands, newest first. */
function RegisterCard({ d, names, citation }: { d: any; names: Map<string, string>; citation: string }) {
  const [filter, setFilter] = useState<RegFilter>('chokepoints');
  const [more, setMore] = useState(false);
  const events: RegisterEvent[] = d?.events || [];
  const yearAgo = Date.now() - 365 * 86400_000;
  const shown = events.filter((e) => filter === 'all' || (filter === 'chokepoints' ? e.chokepoints.length > 0 : (e.from && Date.parse(e.from) >= yearAgo) || e.noEnd));
  const cut = more ? shown : shown.slice(0, 15);
  return (
    <Card title="Disruption register" id="disruptions"
      actions={<div className="seg" role="group" aria-label="Which events">{([['chokepoints', 'At chokepoints'], ['year', 'Last 12 months'], ['all', 'All']] as [RegFilter, string][]).map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => { setFilter(k); setMore(false); }}>{l}</button>)}</div>}>
      {d?.error ? <Unavailable>PortWatch’s disruption register is unavailable: {d.error}</Unavailable> : (
        <>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {d.count} events in PortWatch’s register{d.lastEdited ? `, last edited ${fmtDate(d.lastEdited)}` : ''}{d.newest ? `; the newest starts ${fmtDate(d.newest)}` : ''}. Events are listed as the register gives them.
            {d.stale && <span style={{ color: 'var(--warn)' }}> PortWatch did not answer the last request: this copy was retrieved {ago(d.fetchedAt)}.</span>}
          </div>
          {!shown.length ? <Unavailable>No events match.</Unavailable> : (
            <div className="shipScroll">
              {/* On a phone each event becomes a block, each cell labelled (data-label), instead of six squeezed columns. */}
              <table className="data shipRegTable">
                <thead><tr><th>Event</th><th>Type</th><th>Alert</th><th>Dates</th><th>Where</th><th>Affected</th></tr></thead>
                <tbody>{cut.map((e) => (
                  <tr key={e.id}>
                    <td><strong>{e.name}</strong>{e.title !== e.name && <div className="tiny muted">{e.title}</div>}{e.url && <div className="tiny"><a href={e.url} target="_blank" rel="noreferrer">PortWatch page ↗</a></div>}</td>
                    <td className="small" data-label="Type">{e.typeLabel}{e.severity && <div className="tiny muted">{e.severity}</div>}</td>
                    <td className="small" data-label="Alert"><AlertLevel e={e} /></td>
                    <td className="small tab" data-label="Dates">{eventDates(e)}</td>
                    <td className="small" data-label="Where">{e.where || <span className="muted">not given</span>}</td>
                    <td className="small" data-label="Affected">{e.chokepoints.length ? e.chokepoints.map((id) => names.get(id) || id).join(', ') : null}
                      {e.affected.length > e.chokepoints.length && (e.chokepoints.length ? <div className="tiny muted">{portsText(e)}</div> : portsText(e))}
                      {!e.affected.length && <span className="muted">none listed</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {shown.length > cut.length && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setMore(true)}>Show all {shown.length}</button>}
          <Citation text={citation} />
          <SourceRef id="imf-portwatch-disruptions" />
        </>
      )}
    </Card>
  );
}

/** The terminal's own shipping alerts from the change feed. */
function AlertsCard({ refLabel }: { refLabel: string }) {
  const { data, loading } = useApi<any>('/changes?kind=shipping&limit=10', 600_000);
  const list: any[] = data?.changes || [];
  return (
    <Card title="Shipping alerts" id="alerts" actions={<Link className="btn ghost sm" to="/alerts">Alerts →</Link>}>
      {/* PortWatch names no country for its chokepoints: the terminal files each alert under the countries on the chokepoint's shores. */}
      <div className="tiny muted" style={{ marginBottom: 6 }}>Each alert is filed under the countries on the chokepoint’s shores (the terminal’s own reckoning from PortWatch’s position, as PortWatch names none), so alert rules that follow one of those countries hear it, and so do rules for shipping disruptions.</div>
      {loading && !data ? <Loading lines={2} /> : !list.length ? (
        <div className="small muted">None recorded yet. The terminal records one when a chokepoint’s average over a week (Monday to Sunday) falls 30% or more below the same days a year earlier, for the first time after four weeks that were not; or, at a chokepoint already 30% or more below its {refLabel} level, when a week falls 30% or more below the four weeks before it. One more follows if the fall deepens to half or more, and one event gives one alert.</div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {list.map((c) => (
            <div key={c.key} className="small">
              <div><span aria-hidden>{c.icon}</span> {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> : c.title} <span className="tiny muted">· {alertDateWords(String(c.key))} {fmtDate(String(c.at).slice(0, 10))} · importance {c.importance}/10</span></div>
              {c.detail && <div className="tiny muted">{c.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
