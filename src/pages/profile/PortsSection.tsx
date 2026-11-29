// "Ports and shipping" on country profiles (function LANE with a country): the country's main ports
// with their shares of its sea trade, and their port calls and cargo tonnes over the last 28 days
// against the same days a year earlier, from IMF PortWatch. Data: GET /api/shipping/country/:iso3.
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { Card, Loading, Quality, SourceRef, Unavailable } from '../../components/common';
import { ago, fmtDate } from '../../format';
import { ChangeText, Citation, DASH, RegisterLine, fmtTonnes, type RegisterEvent } from '../shippingBits';

interface Measure { now: number | null; before: number | null; pct: number | null; }
interface Port {
  id: string; name: string; locode: string | null; url?: string; shareImport: number | null; shareExport: number | null; score: number | null; industries: string[];
  activity: { calls: Measure; imports: Measure; exports: Measure; days: { now: number; before: number } } | null;
}
const shareText = (v: number | null) => (v == null ? 'not reported' : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
const share = (v: number | null) => (v == null ? <span className="muted">not reported</span> : shareText(v));
const calls = (v: number | null) => (v == null ? DASH : Math.round(v).toLocaleString());

/** A 28-day figure with its change on the same days a year earlier underneath. */
function Activity({ m, fmt }: { m: Measure | undefined; fmt: (v: number | null) => string }) {
  if (!m || m.now == null) return <span className="muted">not reported</span>;
  return <><span className="num">{fmt(m.now)}</span><div className="tiny"><ChangeText pct={m.pct} none={m.before === 0 ? 'none a year earlier' : 'no comparison'} /></div></>;
}

export function PortsSection({ iso3, name, landlocked }: { iso3: string; name: string; landlocked: boolean }) {
  const { data, loading, error } = useApi<any>(`/shipping/country/${iso3}`, 3600_000);
  const actions = <Link className="btn ghost sm" to="/shipping">Chokepoints →</Link>;
  if (loading && !data) return <Card title="Ports and shipping" id="ports" actions={actions}><Loading lines={4} /></Card>;
  if (error && !data) return <Card title="Ports and shipping" id="ports" actions={actions}><Unavailable>Port data unavailable: {error.message}</Unavailable></Card>;
  const ports: Port[] = data.ports || [];
  if (!ports.length) {
    return (
      <Card title="Ports and shipping" id="ports" actions={actions}>
        <div className="small">{landlocked || data.landlocked
          ? <>{name} is landlocked, and IMF PortWatch lists no ports for it.</>
          : <>IMF PortWatch’s port database lists no ports for {name}.</>}</div>
        <div className="tiny muted" style={{ marginTop: 6 }}>Checked {ago(data.fetchedAt)}. <Link to="/shipping">See the sea chokepoints</Link> for traffic on the main shipping lanes.</div>
        <SourceRef id="imf-portwatch" />
      </Card>
    );
  }
  const top = ports.slice(0, data.top || 5);
  const rest = ports.slice(top.length);
  const w = data.window; const t = data.totals;
  const yr = Number(w.to.slice(0, 4)) - 1;
  return (
    <Card title="Ports and shipping" id="ports" actions={actions}>
      {data.stale && <div className="banner" role="note" style={{ marginBottom: 8 }}>PortWatch did not answer the last request: showing the copy retrieved {ago(data.fetchedAt)}.</div>}
      {t.ports > 0 && (
        <div className="kpis" style={{ margin: '0 0 10px' }}>
          <div className="kpi"><div className="k">Port calls, 28 days to {fmtDate(w.to)}</div><div className="v">{calls(t.calls.now)}</div><div className="m"><ChangeText pct={t.calls.pct} /> on the same days of {yr}</div></div>
          <div className="kpi"><div className="k">Cargo unloaded (imports)</div><div className="v">{fmtTonnes(t.imports.now)}</div><div className="m"><ChangeText pct={t.imports.pct} /> · estimated</div></div>
          <div className="kpi"><div className="k">Cargo loaded (exports)</div><div className="v">{fmtTonnes(t.exports.now)}</div><div className="m"><ChangeText pct={t.exports.pct} /> · estimated</div></div>
        </div>
      )}
      <div className="tiny muted" style={{ marginBottom: 6 }}>
        {t.ports > 0
          ? <>Totals: {t.ports === ports.length ? `all ${t.ports}` : `${t.ports} of the ${ports.length}`} ports PortWatch lists, added up by the terminal{t.ports < ports.length ? '; the others do not have figures for every day of both periods' : ''}.</>
          : <>No port has figures for every day of both periods, so there are no totals.</>}
        {' '}Shares: of the country’s seaborne imports and exports, as PortWatch gives them; PortWatch does not say which period they cover. <Quality q="estimate" />
      </div>
      <div className="shipScroll">
        {/* On a phone each port becomes a block with labelled lines (data-label), instead of six narrow columns. */}
        <table className="data shipPortTable">
          <thead><tr>
            <th>Port</th><th className="r">Share of sea imports</th><th className="r">Share of sea exports</th>
            <th className="r">Port calls<div className="tiny muted">28 days</div></th><th className="r">Imports<div className="tiny muted">tonnes, 28 days</div></th><th className="r">Exports<div className="tiny muted">tonnes, 28 days</div></th>
          </tr></thead>
          <tbody>{top.map((p) => (
            <tr key={p.id}>
              <td>{p.url ? <a href={p.url} target="_blank" rel="noreferrer"><strong>{p.name}</strong></a> : <strong>{p.name}</strong>}{p.locode && <div className="tiny muted nowrap">UN/LOCODE {p.locode}</div>}</td>
              <td className="r num" data-label="Share of sea imports">{share(p.shareImport)}</td>
              <td className="r num" data-label="Share of sea exports">{share(p.shareExport)}</td>
              <td className="r" data-label="Port calls, 28 days"><Activity m={p.activity?.calls} fmt={calls} /></td>
              <td className="r" data-label="Imports, 28 days"><Activity m={p.activity?.imports} fmt={fmtTonnes} /></td>
              <td className="r" data-label="Exports, 28 days"><Activity m={p.activity?.exports} fmt={fmtTonnes} /></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>
        {fmtDate(w.from)} to {fmtDate(w.to)}, against {fmtDate(w.beforeFrom)} to {fmtDate(w.beforeTo)}. {data.method}
      </div>
      {rest.length > 0 && (
        <details className="shipMore">
          <summary className="small">The other {rest.length} ports PortWatch lists</summary>
          <ul className="small">{rest.map((p) => <li key={p.id}>{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a> : p.name} <span className="muted">· share of sea imports {shareText(p.shareImport)}, of exports {shareText(p.shareExport)}{p.activity?.calls.now != null ? ` · ${calls(p.activity.calls.now)} calls in 28 days` : ''}</span></li>)}</ul>
        </details>
      )}
      {(data.events || []).length > 0 && (
        <div className="shipRegister">
          <div className="tiny muted">PortWatch’s disruption register lists these events at the country’s ports, still open or since {fmtDate(data.eventsSince)} (latest first):</div>
          {(data.events as RegisterEvent[]).map((e) => <RegisterLine key={e.id} e={e} iso3={iso3} />)}
          <Citation text={data.disruptionCitation} />
        </div>
      )}
      <Citation text={data.citation} />
      <div className="tiny muted">Retrieved {ago(data.fetchedAt)} · latest day {fmtDate(data.latestDate)} · <SourceRef id="imf-portwatch" prefix="" /></div>
    </Card>
  );
}
