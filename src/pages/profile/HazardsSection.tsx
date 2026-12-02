// Disasters and hazards on a country profile: the GDACS alerts (earthquakes, cyclones, floods,
// volcanoes, droughts, forest fires) that concerned the country in the last 90 days, any
// Copernicus satellite damage mapping activated for it, and the WHO disease outbreak notices naming
// it in the last year (Outbreaks.tsx, loaded on its own so it shows whatever GDACS answers). Also the pieces the /hazards page shares:
// the alert badge, the alert table, the disclaimer and the line that says where the data comes from.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { Card, EntityChip, Loading, SourceRef, Unavailable } from '../../components/common';
import { ago } from '../../format';
import { CountryOutbreaks } from './Outbreaks';
import '../../styles/hazards.css';

export type Level = 'Red' | 'Orange' | 'Green';
const IMPACT: Record<Level, string> = { Red: 'high', Orange: 'medium', Green: 'low' };
export const TYPE_NAME: Record<string, string> = { EQ: 'Earthquake', TC: 'Tropical cyclone', FL: 'Flood', VO: 'Volcano', DR: 'Drought', WF: 'Forest fire' };

/** The alert level as a word with its colour: "Red · high". */
export function LevelBadge({ level }: { level: Level }) {
  return <span className={`badge haz ${level.toLowerCase()}`} title={`${level} alert: ${IMPACT[level]} expected humanitarian impact (GDACS)`}>{level}<span className="lvlWord"> · {IMPACT[level]}</span></span>;
}

/** "28 Nov 2026" or "28 Nov 2026, 02:55 UTC": GDACS works in UTC, and so do these tables. */
export function fmtUtc(iso?: string | null, withTime = false) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(+d)) return iso;
  const day = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return withTime ? `${day}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC` : day;
}
/** GDACS writes areas as "1683760 km2": the same figure, grouped and with a proper unit. */
export const tidySeverity = (s: string) => s.replace(/\b(\d{4,})\s*km2\b/g, (_m, n) => `${Number(n).toLocaleString()} km²`).replace(/\b(\d{4,})\s*ha\b/g, (_m, n) => `${Number(n).toLocaleString()} ha`);
const people = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '')} million` : n >= 1e4 ? `${Math.round(n / 1e3)} thousand` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')} thousand` : n.toLocaleString());

type Exp = { people: number; measure: string; wider?: { people: number; measure: string }; asOf?: string };
/** People GDACS estimates are exposed, or plainly that it gives no figure. The estimate belongs to
 *  one GDACS update; when that is not the latest one, its date is given. GDACS gives one figure for
 *  the whole event: when it concerns several countries, that is said, so it is not read as one
 *  country's figure. */
export function Exposure({ x, modified, countries = 1 }: { x?: Exp; modified?: string; countries?: number }) {
  if (!x) return <span className="muted tiny">not given by GDACS</span>;
  const older = x.asOf && modified && Date.parse(x.asOf) < Date.parse(modified) - 60_000;
  return (
    <span className="exp">
      <strong>{people(x.people)}</strong> <span className="small">{x.measure}</span>
      {x.wider && <div className="tiny muted"><strong>{people(x.wider.people)}</strong> {x.wider.measure}</div>}
      <div className="tiny muted">GDACS model estimate{countries > 1 ? ` for the whole event, all ${countries} countries together` : ''}{older ? `, from its update of ${fmtUtc(x.asOf)}` : ''}</div>
    </span>
  );
}

/** The countries as entity chips, the first few until asked for all. The full list is kept in the
 *  cell, hidden, for the table export (which leaves buttons out). */
function Countries({ list, names, first = 3 }: { list: { iso3: string; id?: string; name?: string; flag?: string }[]; names: string[]; first?: number }) {
  const [all, setAll] = useState(false);
  if (!list.length) return <span className="small muted">{names[0] || 'no country named'}</span>;
  const shown = all ? list : list.slice(0, first);
  return (
    <div className="chips">
      <span hidden>{list.map((c) => c.name || c.iso3).join(', ')}</span>
      <span className="chipRun" data-export="skip">
        {shown.map((c) => (c.id ? <EntityChip key={c.iso3} e={{ id: c.id, type: 'country', name: c.name || c.iso3, flag: c.flag }} /> : <span key={c.iso3} className="badge">{c.iso3}</span>))}
        {list.length > first && <button className="moreBtn" onClick={() => setAll(!all)} aria-expanded={all}>{all ? 'fewer' : `and ${list.length - first} more`}</button>}
      </span>
    </div>
  );
}

/** How the alert evolved: GDACS's highest level and its latest update's, and what this terminal saw. */
function Evolution({ e }: { e: any }) {
  const seen: { at: string; level: Level }[] = e.seen || [];
  const path = seen.filter((s, i) => i === 0 || s.level !== seen[i - 1].level);
  if (!e.evolution && path.length < 2) return null;
  return (
    <div className="evol tiny muted">
      {e.evolution}
      {path.length > 1 && <div>Seen here: {path.map((s, i) => <span key={i}>{i ? ' → ' : ''}{s.level} ({fmtUtc(s.at)})</span>)}</div>}
    </div>
  );
}

/** Droughts, floods and forest fires are dated by the day: GDACS's 00:00 or 01:00 is not a time. */
const BY_DAY = new Set(['DR', 'FL', 'WF']);
/** When it started and, for events that last, its latest date ("latest data" while it goes on). */
function Span({ e }: { e: any }) {
  const day = BY_DAY.has(e.type);
  if (e.type === 'EQ' || (e.from === e.to && !day)) return <>{fmtUtc(e.from, true)}</>;
  if (String(e.from).slice(0, 10) === String(e.to).slice(0, 10)) return <>{fmtUtc(e.from)}</>;
  return <>{fmtUtc(e.from)}<div className="tiny muted">{e.ongoing ? 'latest data' : 'to'} {fmtUtc(e.to)}</div></>;
}

/** The kind of hazard (unless the title already says it) and whether it is going on. An earthquake
 *  is over in seconds: GDACS keeps its alert current for a few days. */
function Status({ e }: { e: any }) {
  const type = TYPE_NAME[e.type] || e.type;
  const bits = [String(e.title).toLowerCase().startsWith(type.toLowerCase()) ? null : type, e.ongoing ? (e.type === 'EQ' ? 'current alert' : 'going on') : null].filter(Boolean);
  return bits.length ? <div className="tiny muted">{bits.join(' · ')}</div> : null;
}

/** The alert table, on the page and on profiles. `country` drops the countries column. On phones
 *  it has two columns: the alert, and the event with its countries, dates, exposure and link (a
 *  block the export leaves out: the full columns, hidden on phones, hold the same). */
export function HazardTable({ rows, country }: { rows: any[]; country?: boolean }) {
  return (
    <table className="data hazTable hazAlerts">
      <thead><tr>
        <th>Alert</th><th>Event</th>{!country && <th className="hideSm">Countries</th>}<th className="hideSm">Started</th><th className="hideSm">Last update</th><th className="hideSm">Severity</th><th className="hideSm">People exposed</th><th className="hideSm">Source</th>
      </tr></thead>
      <tbody>{rows.map((e) => (
        <tr key={e.id}>
          <td><LevelBadge level={e.level} /><Evolution e={e} /></td>
          <td>
            <strong>{e.title}</strong>
            <Status e={e} />
            <div className="showSm" data-export="skip">
              {!country && <div className="smRow"><Countries list={e.countriesView || []} names={e.countryNames || []} first={2} /></div>}
              <div className="tiny tab smRow"><Span e={e} /></div>
              {e.severity && <div className="tiny smRow">{tidySeverity(e.severity)}</div>}
              {e.exposure && <div className="smRow"><Exposure x={e.exposure} modified={e.modified} countries={e.countries?.length} /></div>}
              <div className="tiny smRow"><a href={e.url} target="_blank" rel="noopener noreferrer">GDACS report ↗</a> <span className="muted">retrieved {ago(e.retrievedAt)}</span></div>
            </div>
            {/* Copernicus does not name GDACS events: the same kind of hazard in the same country at the time. */}
            {(e.mapping || []).map((m: any) => <div className="tiny" key={m.code}>Satellite damage mapping at the time: <a href={m.url} target="_blank" rel="noopener noreferrer" title={`${m.citation}. Activated ${fmtUtc(m.activated)}.`}>[{m.code}] {m.name} ↗</a></div>)}
          </td>
          {!country && <td className="hideSm"><Countries list={e.countriesView || []} names={e.countryNames || []} /></td>}
          <td className="tab small hideSm"><Span e={e} /></td>
          <td className="tab small hideSm">{fmtUtc(e.modified || e.to, true)}</td>
          <td className="small hideSm">{e.severity ? tidySeverity(e.severity) : <span className="muted tiny">not given</span>}</td>
          <td className="hideSm"><Exposure x={e.exposure} modified={e.modified} countries={e.countries?.length} /></td>
          <td className="tiny hideSm"><a href={e.url} target="_blank" rel="noopener noreferrer">GDACS report ↗</a><div className="muted">retrieved {ago(e.retrievedAt)}</div></td>
        </tr>
      ))}</tbody>
    </table>
  );
}

export function Disclaimer({ text }: { text?: string }) {
  return <div className="hazDisclaimer" role="note"><strong>Automated estimates.</strong> {text || 'GDACS alerts are automated estimates from computer models. They can be wrong, and they do not replace official warnings from national authorities.'}</div>;
}

/** When the list was retrieved, whether it is stale, and whether it comes from the fallback feeds. */
export function HazardStatus({ data }: { data: any }) {
  return (
    <div className="hazStatus tiny muted">
      {data.fetchedAt ? <span>Retrieved from GDACS {ago(data.fetchedAt)} ({fmtUtc(data.fetchedAt, true)}); refreshed every 15 minutes.</span> : <span>No retrieval time: the list could not be loaded.</span>}
      {data.stale && <span className="warnText">⚠ GDACS has not answered the latest refresh: this is the last copy that loaded.</span>}
      {data.mode === 'rss' && <span className="warnText">⚠ GDACS’s event search is not answering, so this comes from its RSS feeds.</span>}
    </div>
  );
}

export function HazardsSection({ iso3, name }: { iso3: string; name: string }) {
  const { data, loading, error } = useApi<any>(`/hazards/country/${encodeURIComponent(iso3)}`, 600_000);
  const [allGreen, setAllGreen] = useState(false);
  const events: any[] = data?.events || [];
  const strong = events.filter((e) => e.level !== 'Green');
  const green = events.filter((e) => e.level === 'Green');
  const shownGreen = allGreen ? green : green.slice(0, 5);
  return (
    <Card title="Disasters and hazards" id="hazards" actions={<span className="row" style={{ gap: 6 }}><Link className="btn sm" to="/?fill=hazards&points=disasters">Show on map</Link><Link className="btn sm" to="/hazards">All alerts</Link></span>}>
      {loading && !data ? <Loading lines={3} /> : error && !data ? <Unavailable>{error.status === 503 ? error.message : `Disaster alerts unavailable: ${error.message}`}</Unavailable> : (
        <>
          <div className="small muted" style={{ marginBottom: 6 }}>
            Alerts from GDACS (the Global Disaster Alert and Coordination System of the European Commission and the UN) for earthquakes, tropical cyclones, floods, volcanoes, droughts and forest fires that concerned {name}, {fmtUtc(data.from)} to {fmtUtc(data.to)}. Red means high expected humanitarian impact, Orange medium, Green low.
          </div>
          {!events.length ? (
            <div className="small" role="status">
              {data.complete ? <><strong>GDACS issued no alerts for {name} in the last 90 days.</strong> That does not mean nothing happened there: GDACS alerts only on sudden-onset events its models flag, and Green forest-fire notices are not counted here.</>
                : data.mode === 'api' && data.parts?.orangeRed ? <><strong>GDACS issued no Orange or Red alerts for {name} in the last 90 days.</strong> {data.coverage}</>
                : <><strong>No GDACS alerts for {name} in the lists that loaded.</strong> {data.mode === 'api' ? data.coverage : 'GDACS’s event search is not answering, so this may be incomplete.'}</>}
            </div>
          ) : (
            <>
              <div className="hazCounts" aria-label="Alerts by level">
                {(['Red', 'Orange', 'Green'] as Level[]).map((l) => {
                  // A count from a list that has not fully loaded says so (the note below says what is missing).
                  const partial = data.mode !== 'api' || (l === 'Green' ? !(data.parts?.greenNow && data.parts?.green90) : !data.parts?.orangeRed);
                  return <div className="kpi" key={l}><div className="k">{l} alerts</div><div className="v">{data.counts[l]}{partial ? <span className="tiny muted"> so far</span> : null}</div><div className="m">{IMPACT[l]} expected impact{partial ? '; list not complete' : ''}</div></div>;
                })}
              </div>
              <HazardTable rows={[...strong, ...shownGreen]} country />
              {green.length > 5 && <button className="btn ghost sm hazShowMore" onClick={() => setAllGreen(!allGreen)} aria-expanded={allGreen}>{allGreen ? 'Show fewer Green alerts' : `Show all ${green.length} Green alerts`}</button>}
            </>
          )}
          {!data.complete && events.length > 0 && <div className="tiny muted" style={{ marginTop: 6 }}>{data.coverage}</div>}
          {data.mapping?.length > 0 && (
            <div className="small" style={{ marginTop: 10 }}>
              <strong>Satellite damage mapping activated</strong> (Copernicus Emergency Management Service rapid mapping, past 90 days):
              <ul className="hazMapping">{data.mapping.map((m: any) => <li key={m.code}><a href={m.url} target="_blank" rel="noopener noreferrer">[{m.code}] {m.name} ↗</a> <span className="tiny muted">activated {fmtUtc(m.activated)} · {m.citation}</span></li>)}</ul>
              <div className="tiny muted">{data.mappingCredit}</div>
            </div>
          )}
          <Disclaimer text={data.disclaimer} />
          <HazardStatus data={data} />
          <SourceRef id="gdacs" />{data.mapping?.length > 0 && <> <SourceRef id="cems-rapid-mapping" prefix="· " /></>}
        </>
      )}
      <CountryOutbreaks iso3={iso3} name={name} />
    </Card>
  );
}
