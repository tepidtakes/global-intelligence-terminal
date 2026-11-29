// Unrest and coups (function COUP, page /unrest): every country the IMF's Reported Social Unrest
// Index covers, ranked by its latest month, with 24 months of bars; the months the IMF flags as major
// unrest in the last 12; and the coup attempts of the last ten years from the Powell & Thyne list,
// successful and failed kept apart. A country's own history is on its profile (NER COUP).
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { useApp } from '../state';
import { Card, Loading, SourceRef, Unavailable } from '../components/common';
import { CoupAbout, FormerNote, MiniBars, OutcomeBadge, Retrieved, UnrestAbout, coupCountText, dateLabel, flagLabel, fmtIndex, monthLabel, sameName, timesUsual } from './profile/UnrestSection';
import '../styles/unrest.css';

const TOP = 30;
const profileLink = (id: string) => `/entity/${encodeURIComponent(id)}#unrest`;
function Place({ c }: { c: { id?: string; name: string; flag?: string } }) {
  const inner = <>{c.flag && <span aria-hidden>{c.flag} </span>}{c.name}</>;
  return c.id ? <Link to={profileLink(c.id)}><strong>{inner}</strong></Link> : <strong>{inner}</strong>;
}
const flaggedText = (months: string[], newest?: string) => (months.length ? <><span aria-hidden>▲ </span>{months.map((m) => flagLabel(m, newest)).join(', ')}</> : <span className="muted">none</span>);

export function UnrestPage() {
  const { data, loading, error } = useApi<any>('/unrest', 3600_000);
  const { setMap, select } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const showOn = (fill: string) => { setMap({ fill }); select(null); nav('/'); };
  const rs = data?.rsui; const co = data?.coups;

  // A country matches when its name, a word of its name or its code starts with what was typed
  // ("zam" finds Zambia, not Mozambique; "new" finds New Zealand and Papua New Guinea).
  const rows: any[] = useMemo(() => {
    const list: any[] = rs?.ok ? rs.countries : [];
    const t = q.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t) return list;
    return list.filter((c) => {
      const name = String(c.name).toLowerCase();
      return name.startsWith(t) || c.iso3.toLowerCase().startsWith(t) || name.split(/[\s\-–(),.'’]+/).some((w: string) => w.startsWith(t)) || (t.includes(' ') && name.includes(t));
    });
  }, [rs, q]);
  // The rank is the country's place among those up to date, whatever the filter shows.
  const ranks = useMemo(() => { const m = new Map<string, number>(); let n = 0; for (const c of rs?.ok ? rs.countries : []) if (!c.behind) m.set(c.iso3, ++n); return m; }, [rs]);
  const shown = all || q.trim() ? rows : rows.slice(0, TOP);
  const months: string[] = rs?.ok ? rs.months : [];
  const chinaNote = rs?.ok ? rs.countries.find((c: any) => c.note)?.note : undefined;

  if (loading && !data) return <div className="page"><Loading lines={10} /></div>;
  if (error && !data) return <div className="page"><Unavailable>Unrest and coups could not be loaded ({error.message}).</Unavailable></div>;
  return (
    <div className="page wide unrestPage">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: '6px 12px', marginBottom: 6 }}>
        <h1>Unrest and coups</h1>
        <button className="btn primary sm" onClick={() => showOn('unrest')}><span aria-hidden>◎ </span>Unrest on the map</button>
        <button className="btn sm" onClick={() => showOn('coups')}><span aria-hidden>◎ </span>Coups on the map</button>
      </div>
      <p className="small muted intro">How much the press reported protests, riots and unrest in each country, month by month (the IMF’s Reported Social Unrest Index), the months the IMF flags as major unrest, and every coup attempt of the last ten years from Jonathan Powell and Clayton Thyne’s list, successful coups and failed attempts kept apart. Type a country code and <strong>COUP</strong> (for example <strong>NER COUP</strong>) for one country’s 24 months and every attempt since 1950.</p>

      <Card title={rs?.ok ? `Reported unrest by country, ${monthLabel(rs.latestMonth, true)} (IMF)` : 'Reported unrest by country (IMF)'} id="unrest-index">
        {!rs?.ok ? <Unavailable>{rs?.reason || 'The IMF’s unrest index is not available.'}</Unavailable> : <>
          <div className="filters">
            <input type="search" className="input" placeholder="Find a country…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a country in the unrest table" />
            {!q.trim() && rows.length > TOP && <button className="btn sm" onClick={() => setAll(!all)} aria-expanded={all}>{all ? `Show the first ${TOP}` : `Show all ${rows.length} countries`}</button>}
            <span className="tiny muted">Ranked by the index in {monthLabel(rs.latestMonth)}: how far each country is above its own usual level, not how much unrest it has. Ties by the highest month of the last 12. 100 = the country’s own long-run average. Countries the IMF has not yet published for {monthLabel(rs.latestMonth)} come last.</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="data">
              <thead><tr>
                <th className="r wideOnly">#</th><th>Country</th><th className="r">Latest month</th><th className="r wideOnly">Highest of last 12</th>
                <th className="spark" data-export="skip"><span className="wideOnly">{months.length ? `${monthLabel(months[0])} – ${monthLabel(months.at(-1))}` : '24 months'}</span><span className="narrowOnly">{months.length} months</span></th>
                <th className="wideOnly">Major unrest flagged (▲)</th>
              </tr></thead>
              <tbody>{shown.map((c) => {
                const flaggedIdx = new Set<number>(c.flagged.map((m: string) => months.indexOf(m)).filter((i: number) => i >= 0));
                return (
                  <tr key={c.iso3}>
                    <td className="r num tiny muted wideOnly">{ranks.get(c.iso3) ?? '—'}</td>
                    <td>
                      <Place c={c} />{c.note && <span className="tiny issue warning" title={c.note}> <span aria-hidden>⚠</span><span className="srOnly"> see the note under the table</span></span>}
                      {c.behind > 0 && <div className="tiny issue warning">not yet published for {monthLabel(rs.latestMonth)}</div>}
                      {c.flagged.length > 0 && <div className="tiny narrowOnly" data-export="skip">{flaggedText(c.flagged, c.latest?.month)}</div>}
                    </td>
                    <td className="r num">{fmtIndex(c.latest?.value)}<div className="tiny muted">{monthLabel(c.latest?.month)}{c.latest?.value === 0 ? ' · none reported' : ''}</div></td>
                    <td className="r num wideOnly">{c.peak ? <>{fmtIndex(c.peak.value)}<div className="tiny muted">{monthLabel(c.peak.month)}</div></> : <span className="muted">—</span>}</td>
                    <td className="spark" data-export="skip"><MiniBars values={c.spark} flagged={flaggedIdx} /></td>
                    <td className="small wideOnly">{flaggedText(c.flagged, c.latest?.month)}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          {!shown.length && <Unavailable>No country matches “{q}”.</Unavailable>}
          {chinaNote && <div className="tiny issue warning" style={{ marginTop: 6 }}><span aria-hidden>⚠ </span>China and Hong Kong: {chinaNote}</div>}
          <UnrestAbout lag={rs.lagMonths} latest={rs.latestMonth} />
          <div className="stack unrestFoot">
            <span className="tiny muted">The ranking and the highest month are the terminal’s reading of the IMF’s monthly series; the bars show the 24 months to {monthLabel(rs.latestMonth)}, with gaps where the IMF has not published a month. {rs.countryCount} countries are covered.{rs.citation ? ` Cite: ${rs.citation}` : ''}</span>
            <span><SourceRef id="imf-rsui" /></span>
            <Retrieved at={rs.fetchedAt} stale={rs.stale} who="the IMF" />
          </div>
        </>}
      </Card>

      <Card title={rs?.ok ? `Months flagged as major unrest, ${monthLabel(rs.window.from)} to ${monthLabel(rs.window.to)}` : 'Months flagged as major unrest'} id="unrest-flagged">
        {!rs?.ok ? <Unavailable>{rs?.reason || 'The IMF’s unrest index is not available.'}</Unavailable> : !rs.flagged.length ? <p className="small">The IMF flags no month in these 12 as major unrest.</p> : <>
          <p className="small" style={{ marginTop: 0 }}>{rs.flagged.length} month{rs.flagged.length === 1 ? '' : 's'} in {new Set(rs.flagged.map((f: any) => f.iso3)).size} countr{new Set(rs.flagged.map((f: any) => f.iso3)).size === 1 ? 'y' : 'ies'}, newest first, with the index that month (100 = the country’s usual level).</p>
          <div style={{ overflowX: 'auto' }}>
            <table className="data">
              <thead><tr><th>Month</th><th>Country</th><th className="r">Index that month</th><th className="wideOnly">Compared with usual</th></tr></thead>
              <tbody>{rs.flagged.map((f: any) => (
                <tr key={`${f.iso3}-${f.month}`}>
                  <td className="tab"><span aria-hidden>▲ </span>{monthLabel(f.month)}{f.provisional && <div className="tiny muted">provisional</div>}</td>
                  <td><Place c={f} />{f.events > 1 && <span className="tiny muted"> · {f.events} events</span>}</td>
                  <td className="r num">{f.value == null ? <span className="muted">not published</span> : fmtIndex(f.value)}</td>
                  <td className="small wideOnly">{f.value == null ? <span className="muted">index not published</span> : timesUsual(f.value)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="stack unrestFoot"><span><SourceRef id="imf-rsui" /></span></div>
        </>}
      </Card>

      <Card title={co?.ok ? `Coup attempts since ${dateLabel(co.since)}` : 'Coup attempts in the last ten years'} id="coups">
        {!co?.ok ? <Unavailable>{co?.reason || 'The coup list is not available.'}</Unavailable> : <>
          <div className="counts small">
            <span><OutcomeBadge o="successful" /> <strong>{co.counts.successful}</strong></span>
            <span><OutcomeBadge o="failed" /> <strong>{co.counts.failed}</strong></span>
            <span className="muted">in the last {co.years} years · the whole list: {coupCountText(co.totals)} from {co.totals.from} to {co.totals.to}</span>
          </div>
          {!co.rows.length ? <p className="small">No coup attempt is recorded in the last {co.years} years.</p> : (
            <div style={{ overflowX: 'auto' }}>
              <table className="data">
                <thead><tr><th>Date</th><th>Country</th><th>Outcome</th><th className="wideOnly">Source version</th></tr></thead>
                <tbody>{co.rows.map((r: any) => (
                  <tr key={`${r.iso3 || r.country}-${r.date}-${r.outcome}`}>
                    <td className="tab">{dateLabel(r.date)}{r.precision === 'month' && <div className="tiny muted">day not recorded</div>}</td>
                    <td><Place c={r} />{r.former ? <FormerNote f={r.former} /> : !sameName(r.country, r.name) ? <div className="tiny muted">listed as {r.country}</div> : null}</td>
                    <td><OutcomeBadge o={r.outcome} /></td>
                    <td className="tiny muted wideOnly">{r.version || 'not stated'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <CoupAbout co={co} extra={co.unmatched?.length ? ` Not matched to a country: ${co.unmatched.join(', ')}.` : undefined} />
        </>}
      </Card>
    </div>
  );
}
