// WARN: official travel advice for every country — what the US State Department, Global Affairs
// Canada and the UK FCDO (and Germany's Federal Foreign Office, when switched on) advise their own
// citizens, each in its own words and levels, with its date; the changes the terminal has seen;
// and how the "highest" column groups their wording (the terminal's own grouping, labelled).
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, invalidate, useApi } from '../api';
import { useAuth } from '../state';
import { Card, Loading, SourceRef, Unavailable, useDebounced } from '../components/common';
import { fmtDate } from '../format';
import { StepBadge, GovFreshness, ChangeLine, useStepColor, OWN, clip, listOf, type Gov } from './profile/TravelSection';
import '../styles/travel.css';

const SHOW: [string, string][] = [['any', 'All'], ['all', 'Against all travel'], ['essential', 'Reconsider / essential only'], ['caution', 'Increased caution'], ['parts', 'Advice for parts'], ['normal', 'Normal precautions']];
const SORTS: [string, string][] = [['level', 'Strongest first'], ['date', 'Latest update'], ['name', 'A–Z']];
const PAGE = 80;
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

export function TravelPage() {
  const { data, error, loading, reload } = useApi<any>('/travel', 600_000);
  const color = useStepColor();
  const [q, setQ] = useState(''); const dq = useDebounced(q, 150);
  const [show, setShow] = useState('any'); const [sort, setSort] = useState('level'); const [all, setAll] = useState(false);
  const govs: any[] = (data?.governments || []).filter((g: any) => g.enabled);
  const off: any[] = (data?.governments || []).filter((g: any) => !g.enabled);
  const rows = useMemo(() => {
    const list: any[] = (data?.countries || []).filter((c: any) => (!dq.trim() || norm(c.name).includes(norm(dq.trim())) || c.iso3 === dq.trim().toUpperCase())
      && (show === 'any' || (show === 'parts' ? c.partsBy.length > 0 : c.highest?.key === show)));
    const by: Record<string, (a: any, b: any) => number> = {
      level: (a, b) => (b.highest?.tier || 0) - (a.highest?.tier || 0) || (b.highestAny?.tier || 0) - (a.highestAny?.tier || 0) || a.name.localeCompare(b.name),
      date: (a, b) => String(b.latest || '').localeCompare(String(a.latest || '')) || a.name.localeCompare(b.name),
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return list.sort(by[sort]);
  }, [data, dq, show, sort]);
  const counts = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of data?.countries || []) { if (c.highest) n[c.highest.key] = (n[c.highest.key] || 0) + 1; if (c.partsBy.length) n.parts = (n.parts || 0) + 1; }
    return n;
  }, [data]);

  if (loading && !data) return <div className="page"><Loading lines={10} /></div>;
  if (!data) return <div className="page"><h1>Official travel advice</h1><Unavailable>{error?.message || 'Travel advice is unavailable.'}</Unavailable></div>;
  const shown = all ? rows : rows.slice(0, PAGE);
  return (
    <div className="page wide">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
        <h1>Official travel advice</h1>
        <Link className="btn primary sm" to="/?fill=travel">◎ Show on map</Link>
      </div>
      <p className="small muted" style={{ maxWidth: 920, marginTop: 0 }}>
        What {listOf(govs.map((g) => g.plain))} currently advise their own citizens about travel to each country, in each government’s own words and levels, with the date it last updated that advice. Canada’s and the UK’s advice are checked every hour, the US list every two hours.
      </p>
      <div className="tcaveat" role="note"><strong>Read with care.</strong> {data.caveat}</div>

      <Card title="The governments and their levels">
        <table className="data stackOnPhone travelTable">
          <thead><tr><th>Government</th><th>How it grades its advice</th><th className="r">Countries</th><th>Last read by the terminal</th></tr></thead>
          <tbody>{data.governments.map((g: any) => (
            <tr key={g.id}>
              <td data-label="Government"><strong><span aria-hidden>{g.flag}</span> {g.name}</strong><div className="tiny muted">{g.office}</div><div className="tiny"><a href={g.home} target="_blank" rel="noreferrer">Its travel advice ↗</a></div></td>
              <td data-label="How it grades its advice" className="small">{g.scale}</td>
              <td data-label="Countries" className="r num">{g.enabled ? (g.count ? g.count.toLocaleString() : '—') : 'off'}</td>
              <td data-label="Last read by the terminal" className="small">{g.enabled ? <GovFreshness g={g} /> : <span className="muted">{g.why}</span>}
                {g.id === 'DE' && <GermanySwitch g={g} onChange={() => { invalidate('/travel'); reload(); }} />}
                {g.enabled && g.id === 'UK' && g.wanted != null && <div className="tiny muted">{g.wanted ? `Last check: ${g.read} of ${g.wanted} countries whose advice changed were read again${g.failed?.length ? `; ${g.failed.length} could not be read and keep their last copy` : ''}` : 'Last check: no country’s advice had changed, so none was read again'}</div>}
                {g.enabled && g.unmatched?.length > 0 && <div className="tiny muted">Not matched to a country: {g.unmatched.join(', ')}</div>}
                {g.enabled && g.notRead?.length > 0 && <div className="tiny warnText">Not read ({g.notRead.length}): {g.notRead.slice(0, 4).map((x: any) => `${x.name} (${x.why.replace(/^not read: /, '')})`).join('; ')}</div>}</td>
            </tr>
          ))}</tbody>
        </table>
      </Card>

      <Card title="How the “highest” step groups their wording">
        <div className="small muted" style={{ marginBottom: 6 }}>The terminal’s own grouping, used only for the “highest” column and the map. Each government chooses its words for its own reasons; the same step does not mean the same risk.</div>
        <table className="data stackOnPhone tsteps">
          <thead><tr><th>Step</th>{govs.map((g) => <th key={g.id}>{g.name}</th>)}</tr></thead>
          <tbody>{data.tiers.map((t: any) => (
            <tr key={t.key}><td data-label="Step"><StepBadge step={t} color={color} /></td>{govs.map((g) => <td key={g.id} data-label={g.name} lang={g.id === 'DE' ? 'de' : undefined}>{t.members[g.id] || <span className="tnot">no such level</span>}</td>)}</tr>
          ))}</tbody>
        </table>
      </Card>

      <Card title={`Every country (${rows.length}${rows.length !== (data.countries || []).length ? ` of ${data.countries.length}` : ''})`}>
        <div className="tfilters">
          <input type="search" placeholder="Find a country…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a country" />
          <div className="seg" role="group" aria-label="Show">{SHOW.map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}{k !== 'any' && counts[k] ? ` (${counts[k]})` : ''}</button>)}</div>
          <div className="seg" role="group" aria-label="Sort">{SORTS.map(([k, l]) => <button key={k} className={sort === k ? 'on' : ''} aria-pressed={sort === k} onClick={() => setSort(k)}>{l}</button>)}</div>
        </div>
        {!(data.countries || []).length ? <Unavailable>No government’s advice could be read yet. {govs.filter((g) => !g.fetchedAt).map((g) => `${g.name}: ${g.loading ? 'still loading' : g.error || 'not read'}.`).join(' ')}</Unavailable>
          : !rows.length ? <Unavailable>No country matches.</Unavailable> : (
          <table className="data stackOnPhone travelTable">
            <thead><tr><th>Country</th><th>Highest (terminal’s step)</th>{govs.map((g) => <th key={g.id}>{g.name}</th>)}<th>Latest update</th></tr></thead>
            <tbody>{shown.map((c: any) => (
              <tr key={c.iso3}>
                <td data-label="Country"><Link to={`/entity/${encodeURIComponent(c.id)}#travel`}><span aria-hidden>{c.flag}</span> <strong>{c.name}</strong></Link></td>
                <td data-label="Highest (terminal’s step)"><StepBadge step={c.highest} color={color} />
                  {c.highestAny && c.highest && c.highestAny.tier > c.highest.tier && <div className="tparts">parts: <StepBadge step={c.highestAny} color={color} /></div>}</td>
                {govs.map((g) => <GovCell key={g.id} g={g} c={c} notRead={(data.notRead?.[g.id] || []).find((x: any) => x.iso3 === c.iso3)} />)}
                <td data-label="Latest update" className="small num">{fmtDate(c.latest)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {rows.length > PAGE && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? `Show the first ${PAGE}` : `Show all ${rows.length}`}</button>}
        <div className="tiny muted" style={{ marginTop: 6 }}>Dates are each government’s own: the last time it updated its advice for the country, which is often a small edit rather than a change of level. “Parts” marks advice for parts of a country that goes beyond the advice for all of it.</div>
      </Card>

      <Card title="Changes the terminal has seen (90 days)">
        {data.changes?.length ? <div className="stack" style={{ gap: 8 }}>{data.changes.slice(0, 60).map((c: any) => <ChangeLine key={c.key} c={c} withCountry />)}</div>
          : <div className="small muted">{data.firstSeenAt ? `No government has raised or lowered its advice for a country since the terminal started watching on ${fmtDate(data.firstSeenAt)}. It compares each government’s advice every hour or two; a change becomes an alert for anyone who follows that country.`
            : 'No changes yet: the terminal has not read any government’s advice so far. Once it has, it compares each government’s advice every hour or two, and a change becomes an alert for anyone who follows that country.'}</div>}
      </Card>

      <div className="tiny muted tfresh">{govs.map((g) => <GovFreshness key={g.id} g={g} />)}</div>
      {off.map((g) => <div key={g.id} className="tiny muted">{g.flag} {g.name}: {g.why}</div>)}
      <div>{govs.map((g) => <div key={g.id}><SourceRef id={g.sourceId} /></div>)}</div>
    </div>
  );
}

/** Germany is read only once a user has accepted the Office's terms: the switch, kept by the terminal
 *  (no restart), for a signed-in user. When TRAVEL_ADVICE_GERMANY is set the environment decides. */
function GermanySwitch({ g, onChange }: { g: any; onChange: () => void }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  if (!g.switchable) return g.switchedBy === 'environment' ? <div className="tiny muted">On: TRAVEL_ADVICE_GERMANY is set for this server.</div> : null;
  const flip = async (on: boolean) => {
    setBusy(true); setErr('');
    try { await api('/travel/germany', { method: 'POST', body: { on } }); onChange(); } catch (e: any) { setErr(e?.message || 'Could not switch it'); } finally { setBusy(false); }
  };
  return (
    <div style={{ marginTop: 6, display: 'grid', gap: 4, justifyItems: 'start' }}>
      <div className="tiny"><a href={g.terms} target="_blank" rel="noreferrer">The Office’s open-data terms ↗</a>{g.contact && <> · <a href={g.contact} target="_blank" rel="noreferrer">Write to the Office (its contact page) ↗</a></>}</div>
      {!user ? <div className="tiny muted">Sign in to switch it on once you have accepted them.</div>
        : g.enabled ? <button className="btn sm" disabled={busy} onClick={() => flip(false)}>Stop reading Germany’s warnings</button>
          : <button className="btn sm" disabled={busy} onClick={() => flip(true)}>I have accepted the terms: read Germany’s warnings</button>}
      {g.enabled && g.switchedBy === 'app' && <div className="tiny muted">Switched on in the terminal: read within minutes of switching, then every two hours.</div>}
      {err && <div className="tiny err" role="alert">{err}</div>}
    </div>
  );
}

function GovCell({ g, c, notRead }: { g: any; c: any; notRead?: { why: string; url?: string } }) {
  const a = c.advice[g.id];
  // A government whose list was not read (still loading, or not answering) has not said "nothing": say which.
  if (!a && notRead) return <td data-label={g.name} className="tnot small">{notRead.url ? <a href={notRead.url} target="_blank" rel="noreferrer">{notRead.why}</a> : notRead.why}</td>;
  if (!a) return <td data-label={g.name} className="tnot small">{OWN[g.id as Gov] === c.iso3 ? 'own country' : !g.fetchedAt ? (g.loading ? 'still loading' : 'not read') : 'not listed'}</td>;
  // Germany's flag in German, then its short English gloss: "Reisewarnung (travel warning)".
  const de = g.id === 'DE' ? /^(\S*warnung) \(([^:)]+)/i.exec(a.words) : null;
  return (
    <td data-label={g.name} className="tcell">
      <div className="w"><a href={a.url} target="_blank" rel="noreferrer" title={`${g.office}: full advice`} lang={de ? 'de' : undefined}>{de ? de[1] : a.words}</a>{de && <span className="tiny muted"> ({de[2]})</span>}</div>
      {a.parts && <div className="tparts"><span aria-hidden>◐</span> {clip(a.parts.words, 120)}</div>}
      <div className="tiny muted num">{fmtDate(a.updated)}</div>
    </td>
  );
}
