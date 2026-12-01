// Shipping lanes and chokepoints (function LANE): ships passing the world's sea chokepoints each day,
// against the same days a year earlier and by vessel type, with PortWatch's own disruption register
// and the terminal's shipping alerts. Data: GET /api/shipping (server/shipping.ts).
import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, Quality, SourceRef, Unavailable } from '../components/common';
import { LineChart, Sparkline, type Series } from '../components/Charts';
import { useIsDark } from '../state';
import { ago, fmtDate } from '../format';
import { overlayColor, overlayDef } from '../map/overlays';
import { AlertLevel, ChangeText, Citation, RegisterLine, eventDates, fmtShips, portsText, type RegisterEvent } from './shippingBits';

type Level = 'down50' | 'down15' | 'flat' | 'up15' | 'nocmp';
interface Win { from: string; to: string; span: number; days: number; avg: number | null; byType: Record<string, number | null>; }
interface Choke {
  id: string; name: string; url: string; latestDate: string; week: Win; yearAgo: Win; changePct: number | null; changeByType: Record<string, number | null>;
  baseline: { year: number; avg: number | null; byType: Record<string, number | null>; days: number } | null; vsBaselinePct: number | null;
  level: Level; fewShips: boolean; spark: (number | null)[]; industries: string[]; events: RegisterEvent[];
}
type Sort = 'busy' | 'fall' | 'name';
const SORTS: [Sort, string][] = [['busy', 'Busiest first'], ['fall', 'Largest fall first'], ['name', 'A to Z']];
/** Register events still relevant to a chokepoint today: no end date, or ended within the last year. */
const liveEvents = (c: Choke) => c.events.filter((e) => e.noEnd || (e.to && Date.parse(e.to) >= Date.parse(c.latestDate) - 365 * 86400_000));
const shortDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });

export function ShippingPage() {
  const { data, loading, error } = useApi<any>('/shipping', 3600_000);
  const [sp, setSp] = useSearchParams();
  const [sort, setSort] = useState<Sort>('busy');
  const dark = useIsDark();
  const detail = useRef<HTMLDivElement>(null);
  const list: Choke[] = data?.chokepoints || [];
  // The chokepoint in the chart: the one in the address (?cp=), else the one that lost the most ships a
  // day against a year earlier.
  const fallback = useMemo(() => [...list].filter((c) => c.week.avg != null && c.yearAgo.avg != null)
    .sort((a, b) => (b.yearAgo.avg! - b.week.avg!) - (a.yearAgo.avg! - a.week.avg!))[0]?.id ?? list[0]?.id, [list]);
  const picked = sp.get('cp');
  const sel = list.find((c) => c.id === picked) || list.find((c) => c.id === fallback);
  const choose = (id: string) => {
    const next = new URLSearchParams(sp); next.set('cp', id); setSp(next, { replace: true });
    setTimeout(() => detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  // Largest fall first puts chokepoints without a comparison last (a plain subtraction of two missing
  // values would give NaN and an unstable order).
  const byFall = (a: Choke, b: Choke) => (a.changePct == null ? (b.changePct == null ? 0 : 1) : b.changePct == null ? -1 : a.changePct - b.changePct);
  const rows = useMemo(() => [...list].sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name)
    : sort === 'fall' ? byFall(a, b) || a.name.localeCompare(b.name) : (b.week.avg ?? -1) - (a.week.avg ?? -1)), [list, sort]);

  if (loading && !data) return <div className="page wide"><h1>Shipping lanes and chokepoints</h1><Loading lines={10} /></div>;
  if (error && !data) return <div className="page wide"><h1>Shipping lanes and chokepoints</h1><Unavailable>Shipping data unavailable: {error.message}</Unavailable></div>;
  const def = overlayDef('chokepoints');
  const yr = data.latestDate ? Number(data.latestDate.slice(0, 4)) - 1 : null;
  const names = new Map(list.map((c) => [c.id, c.name]));
  return (
    <div className="page wide shipPage">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
        <h1>Shipping lanes and chokepoints</h1>
        <Link className="btn primary sm" to="/?points=chokepoints">◎ Show on the map</Link>
      </div>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>
        How many ships passed each of the {list.length} sea chokepoints IMF PortWatch tracks, on average each day in the week to <strong>{fmtDate(data.latestDate)}</strong>, against the same days of {yr}.
        Ships are counted from their AIS transponder signals; PortWatch updates the counts weekly and revises earlier days. Context for a fall comes from PortWatch’s own disruption register.
      </p>
      {data.stale && <div className="banner" role="note">PortWatch did not answer the last request{data.trouble?.length ? ` (${data.trouble[0]})` : ''}: these are the counts retrieved {ago(data.fetchedAt)}, on {fmtDate(data.fetchedAt, true)}. The terminal asks again within minutes.</div>}
      {data.overdue && <div className="banner" role="note">The latest day is {data.dataAgeDays} days old: PortWatch has not published its usual weekly update.</div>}

      <Summary list={list} counts={data.counts} levels={data.levels} dark={dark} onPick={choose} />

      <div ref={detail} className="shipAnchor">
        {sel && <ChokepointCard key={sel.id} c={sel} baselineYear={data.baselineYear} citation={data.citation} few={data.fewShipsBelow} />}
      </div>

      <Card title={`Ships a day at each chokepoint, 7 days to ${fmtDate(data.latestDate)}`} id="chokepoints"
        actions={<div className="seg" role="group" aria-label="Order">{SORTS.map(([k, l]) => <button key={k} className={sort === k ? 'on' : ''} aria-pressed={sort === k} onClick={() => setSort(k)}>{l}</button>)}</div>}>
        <div className="shipScroll">
          <table className="data shipTable">
            <thead><tr>
              <th>Chokepoint</th><th className="r">Ships a day<div className="tiny muted">7-day average</div></th><th className="r">Change on a year earlier</th>
              <th className="r">Tankers</th><th className="r">Containers</th><th className="r">Dry bulk</th>
              <th data-export="skip">Last 12 months</th><th className="r wideHead">{data.baselineYear} daily average<div className="tiny muted">and the last 7 days against it</div></th><th>Week to</th>
            </tr></thead>
            <tbody>{rows.map((c) => (
              // The whole row picks the chokepoint for the chart; the name is the link keyboards reach.
              <tr key={c.id} className={`pick${c.id === sel?.id ? ' on' : ''}`} aria-current={c.id === sel?.id ? 'true' : undefined} onClick={() => choose(c.id)}>
                <td>
                  <span className="dotSw" style={{ background: overlayColor(def, c.level, dark) }} aria-hidden />
                  <a href={`/shipping?cp=${c.id}`} onClick={(e) => e.preventDefault()} title="Show its year by vessel type"><strong>{c.name}</strong></a>
                  {liveEvents(c).map((e) => <div key={e.id} className="tiny"><span className="badge" title={`${e.title} · ${eventDates(e)}`}>Register: {e.name}</span></div>)}
                </td>
                <td className="r num">{fmtShips(c.week.avg)}</td>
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
          <Quality q="estimate" /> <span>Ships a day of each type, 7-day averages. A year earlier: {fmtDate(data.window.yearEarlierFrom)} to {fmtDate(data.window.yearEarlierTo)}. The line shows the 7-day average through the year. “Few ships”: under {data.fewShipsBelow} a day a year earlier, so a few ships either way swing the percentage. Click a chokepoint for its chart by vessel type.</span>
        </div>
      </Card>

      <RegisterCard d={data.disruptions} names={names} citation={data.disruptionCitation} />
      <AlertsCard />

      <div className="shipFoot">
        <Citation text={data.citation} />
        <div className="tiny muted">Counts retrieved {ago(data.fetchedAt)} ({fmtDate(data.fetchedAt, true)}) · latest day {fmtDate(data.latestDate)}{data.dataUpdated ? ` · PortWatch last updated this data on ${fmtDate(data.dataUpdated)}` : ''}; it updates weekly, on Tuesdays, and the terminal checks every hour whether it has.</div>
        <ul className="tiny muted shipMethod">{(data.method || []).map((m: string) => <li key={m}>{m}</li>)}</ul>
        <div><SourceRef id="imf-portwatch" /></div>
        <div><SourceRef id="imf-portwatch-disruptions" /></div>
      </div>
    </div>
  );
}

/** Which chokepoints fell or rose, in words, with the map's colours beside them. */
function Summary({ list, counts, levels, dark, onPick }: { list: Choke[]; counts: Record<Level, number>; levels: { key: Level; label: string }[]; dark: boolean; onPick: (id: string) => void }) {
  const def = overlayDef('chokepoints');
  const open = new Map<string, { e: RegisterEvent; at: string[] }>();
  for (const c of list) for (const e of c.events) if (e.noEnd) { const x = open.get(e.id) || { e, at: [] }; x.at.push(c.name); open.set(e.id, x); }
  return (
    <Card title="At a glance" id="summary">
      <div className="shipLevels">
        {levels.filter((l) => counts[l.key]).map((l) => {
          const these = list.filter((c) => c.level === l.key).sort((a, b) => (a.changePct ?? 0) - (b.changePct ?? 0));
          return (
            <div key={l.key} className="shipLevel">
              <div className="small"><span className="dotSw" style={{ background: overlayColor(def, l.key, dark) }} aria-hidden /><strong>{l.label}</strong> <span className="muted">({counts[l.key]})</span></div>
              {l.key !== 'flat' && <div className="small shipNames">{these.map((c, i) => (
                <span key={c.id}>{i ? ', ' : ''}<span className="shipPair"><button className="linkish" onClick={() => onPick(c.id)}>{c.name}</button>{c.changePct != null && <> <ChangeText pct={c.changePct} /></>}</span></span>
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
/** One chokepoint: the week against a year earlier and the baseline year, by vessel type, and its year. */
function ChokepointCard({ c, baselineYear, citation, few }: { c: Choke; baselineYear: number; citation: string; few: number }) {
  const { data, loading, error } = useApi<any>(`/shipping/chokepoint/${c.id}`, 3600_000);
  // A taller chart on a phone, where the same drawing is squeezed into a third of the width.
  const [narrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 760px)').matches);
  const series: Series[] = useMemo(() => {
    if (!data?.dates) return [];
    const dates: string[] = data.dates;
    return TYPE_SERIES.map((s) => {
      const points: Series['points'] = [];
      dates.forEach((d, i) => {
        const parts: (number | null | undefined)[] = s.of.map((k) => data.ma[k]?.[i]);
        // A day without every part is left out of that line, never drawn as zero.
        if (parts.every((v) => v != null)) points.push({ x: Date.parse(d), y: (parts as number[]).reduce((a, b) => a + b, 0), xLabel: shortDay(d) });
      });
      return { label: s.label, color: s.color, points };
    });
  }, [data]);
  const types: { key: string; label: string }[] = data?.vesselTypes || [];
  const ev = c.events;
  return (
    <Card title={`${c.name}: ships a day`} id="chokepoint" actions={<a className="btn ghost sm" href={c.url} target="_blank" rel="noreferrer">PortWatch page ↗</a>}>
      <div className="kpis" style={{ margin: '0 0 10px' }}>
        <div className="kpi"><div className="k">7 days to {fmtDate(c.latestDate)}</div><div className="v">{fmtShips(c.week.avg)}</div><div className="m">ships a day · <ChangeText pct={c.changePct} none="no year-earlier count" /> on a year earlier</div></div>
        <div className="kpi"><div className="k">Same days a year earlier</div><div className="v">{fmtShips(c.yearAgo.avg)}</div><div className="m">ships a day, {fmtDate(c.yearAgo.from)} to {fmtDate(c.yearAgo.to)}</div></div>
        <div className="kpi"><div className="k">{baselineYear} daily average</div><div className="v">{fmtShips(c.baseline?.avg)}</div><div className="m">{c.baseline ? <>last 7 days <ChangeText pct={c.vsBaselinePct} against={`the ${baselineYear} average`} /> against it{c.baseline.days < 365 ? ` (${c.baseline.days} days counted)` : ''}</> : 'not reported'}</div></div>
      </div>
      {c.fewShips && <div className="small muted" style={{ margin: '-2px 0 8px' }}>Few ships pass here: under {few} a day in the same days a year earlier, so a few ships either way swing the percentage.</div>}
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
            ? <LineChart ariaLabel={`${c.name}: ships a day by vessel type, 7-day average, last 12 months`} height={narrow ? 300 : 220} series={series} yFormat={(v) => (Number.isInteger(v) || v >= 10 ? Math.round(v).toLocaleString() : v.toFixed(1))} baseline={0} />
            : <Unavailable>Not enough daily counts to draw the year.</Unavailable>}
        </div>
        <div>
          <h3 style={{ marginBottom: 6 }}>By vessel type, ships a day</h3>
          <div className="shipScroll">
          <table className="data shipTypes">
            <thead><tr><th>Type</th><th className="r">Last 7 days</th><th className="r">A year earlier</th><th className="r">Change</th><th className="r">{baselineYear} average</th></tr></thead>
            <tbody>
              {(types.length ? types : Object.keys(c.week.byType).map((key) => ({ key, label: key }))).map((t) => (
                <tr key={t.key}><td>{t.label}</td><td className="r num">{fmtShips(c.week.byType[t.key])}</td><td className="r num">{fmtShips(c.yearAgo.byType[t.key])}</td>
                  <td className="r"><ChangeText pct={c.changeByType[t.key]} none="—" /></td><td className="r num">{fmtShips(c.baseline?.byType[t.key])}</td></tr>
              ))}
              <tr><td><strong>All ships</strong></td><td className="r num"><strong>{fmtShips(c.week.avg)}</strong></td><td className="r num">{fmtShips(c.yearAgo.avg)}</td><td className="r"><ChangeText pct={c.changePct} none="—" /></td><td className="r num">{fmtShips(c.baseline?.avg)}</td></tr>
            </tbody>
          </table>
          </div>
          {c.industries.length > 0 && <div className="tiny muted" style={{ marginTop: 6 }}>Main industries of the goods carried, as PortWatch lists them: {c.industries.join(', ')}.</div>}
        </div>
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>7-day averages of PortWatch’s daily counts, worked out by the terminal{data?.fetchedAt ? ` · retrieved ${ago(data.fetchedAt)}` : ''}. Counts come from ships’ AIS signals and are revised later.</div>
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
function AlertsCard() {
  const { data, loading } = useApi<any>('/changes?kind=shipping&limit=10', 600_000);
  const list: any[] = data?.changes || [];
  return (
    <Card title="Shipping alerts" id="alerts" actions={<Link className="btn ghost sm" to="/alerts">Alerts →</Link>}>
      {/* Alert rules follow countries, places and other entities; PortWatch ties its chokepoints to none. */}
      <div className="tiny muted" style={{ marginBottom: 6 }}>These alerts are not tied to a country, because PortWatch names none for its chokepoints. Alert rules follow countries and places, so they do not pick these up: they are listed here.</div>
      {loading && !data ? <Loading lines={2} /> : !list.length ? (
        <div className="small muted">None recorded yet. The terminal records one when a chokepoint’s average over a week (Monday to Sunday) falls 30% or more below the same days a year earlier, for the first time after four weeks that were not, and one more if that fall deepens to half or more.</div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {list.map((c) => (
            <div key={c.key} className="small">
              <div><span aria-hidden>{c.icon}</span> {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> : c.title} <span className="tiny muted">· week to {fmtDate(String(c.at).slice(0, 10))} · importance {c.importance}/10</span></div>
              {c.detail && <div className="tiny muted">{c.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
