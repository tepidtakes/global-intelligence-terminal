// Disasters and hazards (function HAZ): the sudden-onset disasters the world is dealing with now,
// from GDACS (earthquakes, tropical cyclones, floods, volcanoes, droughts, forest fires) with their
// Green / Orange / Red alert levels, who is affected and how many people are exposed where GDACS
// estimates it; the strongest earthquakes of the week (USGS); and Copernicus satellite damage
// mapping. Current Red and Orange alerts first, then recent ones, then Green; then WHO's disease
// outbreak notices (src/pages/profile/Outbreaks.tsx), which load on their own.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, SourceRef, Unavailable } from '../components/common';
import { ago } from '../format';
import { Disclaimer, HazardStatus, HazardTable, fmtUtc, TYPE_NAME, type Level } from './profile/HazardsSection';
import { OutbreaksCard } from './profile/Outbreaks';

const TYPES: [string, string][] = [['', 'All'], ['eq', 'Earthquakes'], ['tc', 'Cyclones'], ['fl', 'Floods'], ['vo', 'Volcanoes'], ['dr', 'Droughts'], ['wf', 'Forest fires']];
const LEVELS: [string, string][] = [['', 'All levels'], ['red', 'Red'], ['orange', 'Orange'], ['green', 'Green']];
const GREEN_SHOWN = 12;

export function HazardsPage() {
  const [type, setType] = useState('');
  const [level, setLevel] = useState('');
  const [allGreen, setAllGreen] = useState(false);
  const qs = [type && `type=${type}`, level && `level=${level}`].filter(Boolean).join('&');
  const { data, loading, error } = useApi<any>(`/hazards${qs ? `?${qs}` : ''}`, 300_000);
  const events: any[] = data?.events || [];
  const current = events.filter((e) => e.group === 'current');
  const recent = events.filter((e) => e.group === 'recent');
  const green = events.filter((e) => e.group === 'green');
  const filtered = !!(type || level);
  const days = data?.recentDays ?? 30;
  // Arriving at /hazards#outbreaks (from a profile): to WHO's notices once the alerts above them have
  // loaded (or failed), so the card is where it will stay.
  const loc = useLocation(); const scrolled = useRef(false);
  useEffect(() => { if (loc.hash === '#outbreaks' && (data || error) && !scrolled.current) { scrolled.current = true; document.getElementById('outbreaks')?.scrollIntoView({ block: 'start' }); } }, [loc.hash, data, error]);
  return (
    <div className="page wide">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
        <h1>Disasters and hazards</h1>
        <Link className="btn primary sm" to="/?points=disasters,quakes">◎ Show on the map</Link>
        <Link className="btn sm" to="/?fill=hazards">Countries by highest alert</Link>
        <a className="btn sm" href="#outbreaks">Disease outbreak notices (WHO)</a>
      </div>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>
        Earthquakes, tropical cyclones, floods, volcanic eruptions, droughts and forest fires with an alert from GDACS, the Global Disaster Alert and Coordination System run by the European Commission’s Joint Research Centre and the UN. Each alert has a level: <strong>Red</strong> means high expected humanitarian impact, <strong>Orange</strong> medium, <strong>Green</strong> low. Red and Orange alerts are listed while they go on and for {days} days after they end; Green alerts while they go on. Green forest-fire notices, which are many and minor, are left out. Dates and times are in UTC. Below the alerts: the disease outbreak notices the World Health Organization publishes.
      </p>
      <Disclaimer text={data?.disclaimer} />

      <div className="hazToolbar" role="group" aria-label="Filter the alerts">
        <span className="lbl" id="hz-type">Hazard</span>
        <div className="seg" role="group" aria-labelledby="hz-type">{TYPES.map(([k, l]) => <button key={k || 'all'} className={type === k ? 'on' : ''} aria-pressed={type === k} onClick={() => setType(k)}>{l}{data?.byType && k ? ` (${data.byType[k.toUpperCase()] || 0})` : ''}</button>)}</div>
        <span className="lbl" id="hz-level">Level</span>
        <div className="seg" role="group" aria-labelledby="hz-level">{LEVELS.map(([k, l]) => <button key={k || 'all'} className={level === k ? 'on' : ''} aria-pressed={level === k} onClick={() => setLevel(k)}>{l}{data?.counts && k ? ` (${data.counts[(k[0].toUpperCase() + k.slice(1)) as Level]})` : ''}</button>)}</div>
      </div>

      {loading && !data ? <Loading lines={8} /> : error && !data ? <Unavailable>{error.status === 503 ? error.message : `Disaster alerts unavailable: ${error.message}`}</Unavailable> : (
        <>
          <HazardStatus data={data} />
          {/* What the list may lack, before the list (from the RSS feeds alone, most Green earthquakes). */}
          {!data.complete && <div className="tiny muted" role="note" style={{ margin: '-4px 0 10px', maxWidth: 900 }}>{data.coverage}</div>}
          {filtered && <div className="small muted" style={{ marginBottom: 8 }}>Showing {events.length} of {data.total} alerts. <button className="linkish small" onClick={() => { setType(''); setLevel(''); }}>Show all</button></div>}

          <Card title={`Current Red and Orange alerts (${current.length})`} id="current">
            {current.length ? <HazardTable rows={current} /> : <div className="small muted">{filtered ? 'None that match the filter.' : 'GDACS has no current Red or Orange alert.'}</div>}
          </Card>
          <Card title={`Red and Orange alerts of the past ${days} days (${recent.length})`} id="recent">
            {recent.length ? <HazardTable rows={recent} /> : <div className="small muted">{filtered ? 'None that match the filter.' : `No Red or Orange alert ended in the past ${days} days.`}</div>}
          </Card>
          <Card title={`Current Green alerts (${green.length})`} id="green">
            {green.length ? <>
              <HazardTable rows={allGreen ? green : green.slice(0, GREEN_SHOWN)} />
              {green.length > GREEN_SHOWN && <button className="btn ghost sm hazShowMore" onClick={() => setAllGreen(!allGreen)} aria-expanded={allGreen}>{allGreen ? 'Show fewer' : `Show all ${green.length} Green alerts`}</button>}
            </> : <div className="small muted">{filtered ? 'None that match the filter.' : 'GDACS has no current Green alert.'}</div>}
          </Card>
        </>
      )}
      {/* WHO's notices have their own fetch: they show whatever GDACS answers. */}
      <OutbreaksCard />
      {data && (
        <>
          <div className="grid2" style={{ gap: 14, alignItems: 'start', marginBottom: 14 }}>
            <Quakes q={data.quakes} />
            <Mapping list={data.mapping || []} credit={data.mappingCredit} feed={(data.feeds || []).find((f: any) => f.id === 'cems')} />
          </div>
          <Feeds feeds={data.feeds || []} />
        </>
      )}
      <div style={{ marginTop: 8 }}><SourceRef id="gdacs" /> <SourceRef id="usgs-earthquakes" prefix="· " /> <SourceRef id="cems-rapid-mapping" prefix="· " /></div>
    </div>
  );
}

/** The strongest earthquakes of the past seven days, from the USGS feed behind the map's quake dots. */
function Quakes({ q }: { q: any }) {
  return (
    <Card title="Strongest earthquakes this week" id="quakes" actions={<Link className="btn sm" to="/?points=quakes">Map</Link>}>
      {q?.error ? <Unavailable>{q.error}</Unavailable> : !q?.list?.length ? <div className="small muted">No earthquake of magnitude 4.5 or more in the past seven days.</div> : (
        <>
          <table className="data hazTable">
            <thead><tr><th className="r">Magnitude</th><th>Where</th><th>When (UTC)</th><th className="hideSm">Detail</th></tr></thead>
            <tbody>{q.list.map((p: any) => (
              <tr key={p.id}>
                <td className="r num"><strong>{p.magnitude?.toFixed(1)}</strong></td>
                <td className="small">{p.label.replace(/^M [\d.]+ · /, '')}{p.url && <div className="tiny"><a href={p.url} target="_blank" rel="noopener noreferrer">USGS event page ↗</a></div>}</td>
                <td className="small tab">{p.when ? <>{fmtUtc(p.when, true)}<div className="tiny muted">{ago(p.when)}</div></> : '—'}</td>
                <td className="tiny muted hideSm">{p.detail}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="tiny muted" style={{ marginTop: 6 }}>Magnitude 4.5 and above, past 7 days ({q.total} in all). Recent magnitudes and locations are automatic and may be revised. Retrieved {ago(q.fetchedAt)}{q.stale ? ' — the feed did not answer the latest refresh' : ''}. <SourceRef id="usgs-earthquakes" /></div>
        </>
      )}
    </Card>
  );
}

/** Copernicus EMS rapid-mapping activations: satellite damage maps made for a disaster. Each is linked
 *  and credited as the service's citation guidelines ask: "[EMSR780] Tropical Cyclone CHIDO in
 *  Mayotte, France", and "Copernicus Emergency Management Service (© 2025 European Union), EMSR780". */
function Mapping({ list, credit, feed }: { list: any[]; credit?: string; feed?: { ok: boolean; error?: string; note?: string } }) {
  return (
    <Card title="Satellite damage mapping" id="mapping">
      <div className="small muted" style={{ marginBottom: 6 }}>Rapid-mapping activations of the Copernicus Emergency Management Service in the past 30 days: maps of the damage made from satellite images in the days after a disaster, at the request of a national authority or a humanitarian agency.</div>
      {feed && !feed.ok ? <Unavailable>The list of activations did not load{feed.error ? `: ${feed.error}` : feed.note ? ` (${feed.note})` : ''}.</Unavailable>
        : !list.length ? <div className="small muted">No rapid-mapping activation in the past 30 days.</div> : (
        <table className="data hazTable">
          <thead><tr><th>Activation</th><th>Activated</th><th className="hideSm">Status</th></tr></thead>
          <tbody>{list.map((a: any) => (
            <tr key={a.code}>
              <td className="small"><a href={a.url} target="_blank" rel="noopener noreferrer">[{a.code}] {a.name} ↗</a><div className="tiny muted">{a.categoryName}{a.countryNames?.length ? ` · ${a.countryNames.join(', ')}` : ''}</div><div className="tiny muted">{a.citation}</div></td>
              <td className="small tab">{fmtUtc(a.activated)}</td>
              <td className="small hideSm">{a.closed ? 'closed' : 'open'}{a.lastUpdate ? <div className="tiny muted">updated {fmtUtc(a.lastUpdate)}</div> : null}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {credit && <div className="tiny muted" style={{ marginTop: 6 }}>{credit}</div>}
    </Card>
  );
}

/** Where each part of the page comes from, and how fresh it is. */
function Feeds({ feeds }: { feeds: any[] }) {
  return (
    <Card title="Where this comes from" id="feeds">
      <table className="data">
        <thead><tr><th>Feed</th><th>Status</th><th className="r">Records</th></tr></thead>
        <tbody>{feeds.map((f) => (
          <tr key={f.id}>
            <td className="small">{f.label}</td>
            <td className="small">{f.ok ? <>{f.stale ? '⚠ last copy (refresh failed)' : '✓ loaded'} {ago(f.fetchedAt)}</> : f.note && !f.error ? <span className="muted">… {f.note}</span> : <span style={{ color: 'var(--warn)' }}>✗ {f.error}</span>}{f.ok && f.note ? <div className="tiny muted">{f.note}</div> : null}</td>
            <td className="r num small">{f.count ?? '—'}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="tiny muted" style={{ marginTop: 6 }}>{Object.keys(TYPE_NAME).length} kinds of hazard. The event search gives the full lists by level and date; the RSS feeds add the exposure estimates and stand in when the search does not answer.</div>
    </Card>
  );
}
