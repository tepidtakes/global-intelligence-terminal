// RISK: the inputs a country-risk assessment starts from, for every country, side by side: one row
// per country, one column per input with its source and year in the heading, sortable (missing
// values last), filtered by region, and "show on the map" for any column a map layer shows. There
// is no score; the optional flagged-inputs count is off by default and states its rules.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, SourceRef, Unavailable, useDebounced } from '../components/common';
import { ago, fmtDate } from '../format';
import { tenureText } from '../../shared/leaders';
import { COL_GROUPS, FLAGGING_RULES, IMF_CODES, WGI, riskColumns, shownChange, sortRows, sortValue, type ColGroup, type FlagRule, type ImfKey, type InputStatus, type RiskColumn, type RiskRow, type WgiKey } from '../../shared/risk';
import { Delta, FlagsToggle, KeptCurrent, Missing, coupText, dayLabel, fmtEst, hazardSummary, monthLabel, pctOf, sanctionsSummary, useFlagsOn } from './profile/RiskSection';
import '../styles/risk.css';

const PAGE = 80;
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
type Sort = { key: string; desc: boolean };

/** The source and year a column's figures are from, for its heading. */
function sourceLine(c: RiskColumn, st: InputStatus | undefined, d: any): string {
  if (st && !st.ok) return st.loading ? 'still loading' : 'not available';
  if (c.id.startsWith('wgi:')) return `World Bank WGI, ${st?.period || ''}`.replace(/, $/, '');
  if (c.id === 'vdem') return `V-Dem${d.vdem?.version ? ` ${d.vdem.version}` : ''}, ${st?.period || ''}`.replace(/, $/, '');
  if (c.id === 'unrest') return `IMF, to ${monthLabel(st?.period)}`;
  if (c.id === 'coups') return `Powell & Thyne ${st?.period || ''}`.trim();
  if (c.id === 'conflicts') return `Wikipedia list${st?.fetchedAt ? `, read ${ago(st.fetchedAt)}` : ''}`;
  if (c.id === 'sanctions') return `US, EU, UK, UN lists${st?.fetchedAt ? `, read ${ago(st.fetchedAt)}` : ''}`;
  const read = st?.fetchedAt ? `, read ${ago(st.fetchedAt)}` : '';
  if (c.id === 'travel') return `${st?.note ? `${st.note.split(';')[0]} advice` : 'Governments’ advice'}${read}`;
  if (c.id === 'hazards') return `GDACS, now${st?.fetchedAt ? ` (read ${ago(st.fetchedAt)})` : ''}`;
  if (c.id === 'election') return `Election calendar (scheduled)${read}`;
  if (c.id === 'tenure') return `Wikidata and hand-checked records${read}`;
  if (c.id.startsWith('imf:')) return `IMF ${d.imfEdition ? d.imfEdition.replace('World Economic Outlook', 'WEO') : 'WEO'}, projection`;
  return '';
}

export function RiskPage() {
  const { data, error, loading } = useApi<any>('/risk', 600_000);
  const [q, setQ] = useState(''); const dq = useDebounced(q, 150);
  const [region, setRegion] = useState(''); const [states, setStates] = useState(false);
  const [group, setGroup] = useState<ColGroup>('governance');
  const [sort, setSort] = useState<Sort>({ key: 'name', desc: false });
  const [flags, setFlags] = useFlagsOn(); const [minFlags, setMinFlags] = useState(0);
  const [all, setAll] = useState(false);
  const rows: RiskRow[] = data?.rows || [];
  const inputs: Record<string, InputStatus> = data?.inputs || {};
  // The columns for the year the server built the rows for (the IMF's labels and map links name it).
  const columns = riskColumns(String(data?.year ?? new Date().getFullYear()));
  const flagRules: FlagRule[] = data?.flagRules || [];
  const cols = columns.filter((c) => c.group === group);
  const regions = useMemo(() => [...new Set(rows.map((r) => r.region).filter(Boolean) as string[])].sort(), [rows]);
  const shownRows = useMemo(() => {
    const t = norm(dq.trim());
    const list = rows.filter((r) => (!t || norm(r.name).includes(t) || r.iso3 === dq.trim().toUpperCase()) && (!region || r.region === region) && (!states || r.independent) && (!flags || r.flags.length >= minFlags));
    return sortRows(list, (r) => sortValue(r, sort.key), sort.desc);
  }, [rows, dq, region, states, flags, minFlags, sort]);

  if (loading && !data) return <div className="page"><Loading lines={10} /></div>;
  if (!data) return <div className="page"><h1>Risk inputs</h1><Unavailable>{error?.message || 'Risk inputs are unavailable.'}</Unavailable></div>;
  // A column sorted on that is no longer shown (another group picked) stays the order until changed.
  const sortable = [{ id: 'name', label: 'Country' }, ...(flags ? [{ id: 'flags', label: 'Flagged inputs' }] : []), ...cols.map((c) => ({ id: c.id, label: c.label }))];
  const setKey = (k: string) => setSort((s) => (s.key === k ? { key: k, desc: !s.desc } : { key: k, desc: k !== 'name' && k !== 'election' }));
  const th = (id: string, label: string, sub?: React.ReactNode, extra?: React.ReactNode, title?: string) => (
    <th key={id} className="sortable" aria-sort={sort.key === id ? (sort.desc ? 'descending' : 'ascending') : 'none'} onClick={() => setKey(id)} title={title}>
      <span className="rkThLabel">{label}</span><button type="button" className="thBtn" aria-label={`Sort by ${label.toLowerCase()}`} onClick={(e) => { e.stopPropagation(); setKey(id); }}>{sort.key === id ? (sort.desc ? '▾' : '▴') : '↕'}</button>
      {sub && <div className="rkThSrc">{sub}</div>}
      {extra}
    </th>
  );
  const page = all ? shownRows : shownRows.slice(0, PAGE);
  const loadingCols = columns.filter((c) => inputs[c.id] && !inputs[c.id].ok);
  return (
    <div className="page wide rkPage">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12 }}>
        <h1>Risk inputs</h1>
        <span className="small muted">{rows.length} countries and territories · gathered {ago(data.generatedAt)}</span>
      </div>
      <p className="small muted rkIntro">
        The inputs a country-risk assessment starts from, for every country: governance and democracy indices with their margins of error, reported unrest and coups, armed conflicts, sanctions programmes, travel advice, disaster alerts, the next national election, the head of government’s time in office and the IMF’s figures for {data.year}. Each column keeps its own source, date and scale. The terminal does not combine them: there is no score and no ranking of countries.
      </p>
      <KeptCurrent r={data.refresh} />
      {loadingCols.length > 0 && <div className="rkBanner" role="status">{loadingCols.map((c) => `${c.short}: ${inputs[c.id].loading ? 'still loading' : 'not available'}`).join(' · ')}. The table fills in as the terminal’s other modules finish loading.</div>}

      <Card title="Every country">
        <div className="rkTools">
          <input type="search" placeholder="Find a country…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a country" />
          <label className="small">Region <select value={region} onChange={(e) => setRegion(e.target.value)}><option value="">All</option>{regions.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
          <label className="rkToggle"><input type="checkbox" checked={states} onChange={(e) => setStates(e.target.checked)} /> Independent states only</label>
          <FlagsToggle on={flags} set={(v) => { setFlags(v); if (!v && sort.key === 'flags') setSort({ key: 'name', desc: false }); }} />
          {flags && <div className="seg" role="group" aria-label="Flagged inputs at least">{[0, 1, 2, 3].map((n) => <button key={n} className={minFlags === n ? 'on' : ''} aria-pressed={minFlags === n} onClick={() => setMinFlags(n)}>{n ? `${n}+ flagged` : 'Any'}</button>)}</div>}
        </div>
        <div className="rkTools">
          <div className="seg" role="group" aria-label="Columns">{COL_GROUPS.map((g) => <button key={g.id} className={group === g.id ? 'on' : ''} aria-pressed={group === g.id} onClick={() => setGroup(g.id)}>{g.label}</button>)}</div>
          <label className="small">Sort by <select value={sort.key} onChange={(e) => setSort({ key: e.target.value, desc: e.target.value !== 'name' && e.target.value !== 'election' })}>{sortable.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}{!sortable.some((s) => s.id === sort.key) && <option value={sort.key}>{columns.find((c) => c.id === sort.key)?.label || sort.key}</option>}</select></label>
          <button type="button" className="btn ghost sm" onClick={() => setSort((s) => ({ ...s, desc: !s.desc }))} aria-label={`Sort ${sort.desc ? 'ascending' : 'descending'}`}>{sort.desc ? '▾ High to low' : '▴ Low to high'}</button>
        </div>
        {flags && (
          <details className="rkRulesBox">
            <summary className="small">The rules behind the count ({FLAGGING_RULES} inputs can flag)</summary>
            <ul className="rkRules small">{flagRules.map((r) => <li key={r.id} className={r.never ? 'never' : 'off'}><span className="rkMark" aria-hidden>{r.never ? '–' : '⚑'}</span><span><strong>{r.input}:</strong> {r.rule}</span></li>)}</ul>
            <div className="tiny muted">A count of the inputs that cross these rules, not a score: the inputs are not comparable and are never weighted. An input that is missing cannot flag.</div>
          </details>
        )}
        {!shownRows.length ? <Unavailable>No country matches.</Unavailable> : (
          <table className="data rkTable">
            <thead><tr>
              {th('name', 'Country')}
              {flags && th('flags', 'Flagged', 'terminal’s rules', undefined, 'How many inputs cross the rules listed above. Not a score.')}
              {cols.map((c) => th(c.id, c.short, sourceLine(c, inputs[c.id], data), c.layer ? <div><Link className="rkThMap" to={`/?fill=${encodeURIComponent(c.layer)}`} onClick={(e) => e.stopPropagation()} title={`Show ${c.label.toLowerCase()} for every country on the map`}>◎ map</Link></div> : undefined, `${c.label}. ${c.note || ''}`))}
            </tr></thead>
            <tbody>{page.map((r) => (
              <tr key={r.iso3}>
                <td data-label="Country" className="rkCountry"><Link to={`/entity/${encodeURIComponent(r.id)}#risk`}><span aria-hidden>{r.flag}</span> <strong>{r.name}</strong></Link>{!r.independent && <div className="tiny muted">territory</div>}</td>
                {flags && <td data-label="Flagged inputs" className="num">{r.flags.length ? <span title={r.flags.map((f) => `${f.input}: ${f.text}`).join('\n')}><strong>⚑ {r.flags.length}</strong> <span className="tiny muted">{r.flags.map((f) => f.input.split(' (')[0].toLowerCase()).join(', ')}</span></span> : <span className="muted">0</span>}</td>}
                {cols.map((c) => <td key={c.id} data-label={c.short}><Cell c={c} r={r} st={inputs[c.id]} /></td>)}
              </tr>
            ))}</tbody>
          </table>
        )}
        {shownRows.length > PAGE && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? `Show the first ${PAGE}` : `Show all ${shownRows.length}`}</button>}
        <div className="tiny muted rkNote">Sorting puts countries without a value last, whichever way. “—” means the source has no figure for the country (the reason is given), never zero. Click a country for its inputs in full, with links to each one’s own section.</div>
      </Card>

      <Card title="Where each column comes from">
        <table className="data rkSources">
          <thead><tr><th>Column</th><th>What it shows</th><th>Source and date</th></tr></thead>
          <tbody>{columns.filter((c) => !c.id.startsWith('wgi:') || c.id === 'wgi:VA').map((c) => {
            const st = inputs[c.id];
            const label = c.id === 'wgi:VA' ? 'Governance (six WGI columns)' : c.label;
            return (
              <tr key={c.id}>
                <td data-label="Column"><strong>{label}</strong>{c.layer && <div className="tiny"><Link to={`/?fill=${encodeURIComponent(c.layer)}`}>◎ show on the map</Link></div>}</td>
                <td data-label="What it shows" className="small">{c.id === 'wgi:VA' ? `${WGI.map((w) => w.label).join(', ')}: estimates from about −2.5 (weak) to +2.5 (strong), each with its 90% margin of error (1.645 standard errors, the terminal’s calculation) and its change over five years, marked “clear” only when the two years’ margins do not overlap.` : c.note}</td>
                <td data-label="Source and date" className="small">
                  {st ? (st.ok ? <>{st.period && <div>Figures for {/^\d{4}-\d{2}$/.test(st.period) ? monthLabel(st.period) : st.period}</div>}{st.edition && <div>Edition of {fmtDate(st.edition)}{st.checkedAt ? <span className="muted">, confirmed the latest {ago(st.checkedAt)}</span> : null}</div>}{st.fetchedAt && <div className={st.stale ? 'rkWarn' : 'muted'}>{st.stale ? (st.unconfirmed ? '⚠ not confirmed as the latest edition, ' : '⚠ older copy, ') : ''}read {fmtDate(st.fetchedAt, true)} ({ago(st.fetchedAt)})</div>}{st.note && <div className="tiny muted">{st.note}</div>}</> : <div className={st.loading ? 'muted' : 'rkWarn'}>{st.error}</div>) : null}
                  {c.sourceIds.map((id) => <div key={id}><SourceRef id={id} prefix="" /></div>)}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
        <div className="tiny muted rkNote">V-Dem’s data are CC BY-SA 4.0: anything built from them must be shared under the same licence. Each government’s travel advice reflects its own interests and consular capacity, and GDACS alerts are automated estimates. Gathered {fmtDate(data.generatedAt, true)}.</div>
      </Card>
    </div>
  );
}

/** One input for one country, compact. Missing values say why, in words. */
function Cell({ c, r, st }: { c: RiskColumn; r: RiskRow; st?: InputStatus }) {
  const miss = (why?: string) => <Missing why={why} st={st} />;
  if (c.id.startsWith('wgi:')) {
    const v = r.wgi[c.id.slice(4) as WgiKey];
    if (!v) return miss(r.why[c.id]);
    return (
      <span className="rkCell">
        <span className="num rkEst">{fmtEst(v.v)}</span>{v.m != null && <span className="tiny muted num"> ±{v.m.toFixed(2)}</span>}
        {v.d != null && v.prev ? <span className="tiny rkSub"><Delta d={shownChange(v.v, v.prev.v)} title={`From ${fmtEst(v.prev.v)} in ${v.prev.y}`} /> since {v.prev.y}{v.beyond ? ' (clear)' : v.beyond === false ? ' (within margins)' : ''}</span> : <span className="tiny muted rkSub">{v.y}</span>}
      </span>
    );
  }
  if (c.id === 'vdem') {
    if (!r.vdem) return miss(r.why.vdem);
    return <span className="rkCell"><span className="num rkEst">{r.vdem.v.toFixed(3)}</span><span className="tiny muted"> {r.vdem.y}</span>{r.vdem.d != null && r.vdem.prev && <span className="tiny rkSub"><Delta d={shownChange(r.vdem.v, r.vdem.prev.v, 3)} digits={3} /> since {r.vdem.prev.y}</span>}</span>;
  }
  if (c.id === 'unrest') {
    if (!r.unrest) return miss(r.why.unrest);
    return <span className="rkCell"><span className="num rkEst">{Math.round(r.unrest.v).toLocaleString('en-US')}</span><span className="tiny muted"> {monthLabel(r.unrest.month)}</span>{r.unrest.flagged.length > 0 && <span className="tiny rkSub"><span aria-hidden>▲ </span>major unrest {r.unrest.flagged.map((f) => monthLabel(f.month)).join(', ')}</span>}</span>;
  }
  if (c.id === 'coups') {
    if (!r.coups) return miss(r.why.coups);
    if (!r.coups.successful && !r.coups.failed) return <span className="muted">none since {r.coups.since}</span>;
    return <span className="rkCell"><span>{r.coups.successful} successful · {r.coups.failed} failed</span>{r.coups.last && <span className="tiny muted rkSub">latest {dayLabel(r.coups.last.date)} ({r.coups.last.outcome})</span>}<span className="srOnly">{coupText(r.coups)}</span></span>;
  }
  if (c.id === 'conflicts') {
    if (!r.conflicts) return miss();
    if (!r.conflicts.n) return <span className="muted">none listed</span>;
    return <span className="rkCell"><span>{r.conflicts.top!.label}</span><span className="tiny muted rkSub">{r.conflicts.items.slice(0, 2).map((x) => x.name).join('; ')}{r.conflicts.n > 2 ? ` +${r.conflicts.n - 2}` : ''}</span></span>;
  }
  if (c.id === 'sanctions') {
    if (!r.sanctions) return miss();
    return r.sanctions.n ? <span className="rkCell"><span>{sanctionsSummary(r.sanctions)}</span><span className="tiny muted rkSub">{(['UN', 'US', 'EU', 'UK'] as const).flatMap((k) => r.sanctions!.by[k] || []).slice(0, 2).join(', ')}</span></span> : <span className="muted">none</span>;
  }
  if (c.id === 'travel') {
    if (!r.travel) return miss(r.why.travel);
    return <span className="rkCell"><span className={`rkStep s${r.travel.tier}`}><span className="sw" aria-hidden />{r.travel.label}</span><span className="tiny muted rkSub">{r.travel.govs.join(', ')}{r.travel.anyLabel ? ` · parts: ${r.travel.anyLabel.toLowerCase()}` : ''}</span></span>;
  }
  if (c.id === 'hazards') {
    if (!r.hazards) return miss(r.why.hazards);
    if (!r.hazards.n) return <span className="muted">none now</span>;
    return <span className="rkCell"><span>{hazardSummary(r.hazards).replace(' going on now', '')}</span><span className="tiny muted rkSub">{r.hazards.items[0].title}</span></span>;
  }
  if (c.id === 'election') {
    if (!r.election) return miss(r.why.election);
    return <span className="rkCell"><span>{r.election.underway ? `under way, to ${dayLabel(r.election.endDate)}` : dayLabel(r.election.date)}</span><span className="tiny muted rkSub">scheduled · {r.election.office || r.election.name}</span></span>;
  }
  if (c.id === 'tenure') {
    if (!r.tenure) return miss(r.why.tenure);
    return <span className="rkCell"><span>{r.tenure.days != null ? tenureText(r.tenure.days, r.tenure.approx) : 'start not recorded'}</span><span className="tiny muted rkSub">{r.tenure.name}{r.tenure.acting ? ` (${r.tenure.acting})` : ''}</span></span>;
  }
  if (c.id.startsWith('imf:')) {
    const k = c.id.slice(4) as ImfKey; const v = r.imf[k]; const def = IMF_CODES.find((x) => x.key === k)!;
    if (!v) return miss(r.why[c.id]);
    return <span className="num">{pctOf(v.v, def.unit, k === 'ca')}</span>;
  }
  return null;
}
