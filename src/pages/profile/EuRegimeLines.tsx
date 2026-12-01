// Lines inserted into the sanctions sections: what each EU regime imposes and until when, from the EU
// Sanctions Map (read daily by the 'due-eu' job). They join the EU list's programme rows by code (the
// EU consolidated list's IRN is three Map regimes, UKR two); regimes with no code of their own on the
// list (the sectoral measures on Russia, those on Crimea…) get lines of their own.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { SourceRef } from '../../components/common';
import { ago } from '../../format';
import '../../styles/deadlines.css';

const longDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "Asset freeze and prohibition to make funds available" → "asset freeze". */
export const shortMeasure = (m: string) => ({ 'Asset freeze and prohibition to make funds available': 'asset freeze', 'Restrictions on admission': 'travel ban', 'Restrictions on equipment used for internal repression': 'internal-repression equipment', 'Prohibition to satisfy claims': 'no claims' } as Record<string, string>)[m] || m.charAt(0).toLowerCase() + m.slice(1);
/** A regime's kinds of measure, the first eight and a button for the rest (the sectoral regime on Russia has about thirty). */
export function MeasureList({ list, max = 8 }: { list: string[]; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, max);
  return <>{shown.map(shortMeasure).join(', ')}{!all && list.length > max ? <> … <button className="linkish" onClick={() => setAll(true)}>and {list.length - max} more</button></> : null}</>;
}
/** The Sanctions Map's regimes (null while not wanted, or not loaded). */
export function useEuRegimes(on = true) { return useApi<any>(on ? '/deadlines/eu' : null, 3_600_000).data; }

function RegimeLine({ r }: { r: any }) {
  return (
    <div className="euLine">
      <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>{' — '}
      {r.appliesUntil
        ? <>applies until <Link to={`/calendar?view=due${r.countryId ? `&place=${encodeURIComponent(r.countryId)}` : ''}`}><strong>{longDay(r.appliesUntil)}</strong></Link>{r.toVerify ? <span className="dueFlag"> (more than 18 months ahead: to verify against the Council decision)</span> : null}{r.passed ? <span className="dueFlag"> (passed: no new date read yet)</span> : null}</>
        : <span className="muted">{r.noExpiry}</span>}
      {r.measures?.length > 0 && <span className="muted"> · <MeasureList list={r.measures} /></span>}
      {r.act?.url && <> · <a href={r.act.url} target="_blank" rel="noreferrer" title={r.act.label}>Council Decision ↗</a></>}
    </div>
  );
}
/** Under an EU programme row: the Sanctions Map's regimes with that code. */
export function EuMeasureRow({ code, eu, cols = 4 }: { code: string; eu: any; cols?: number }) {
  const regs = (eu?.regimes || []).filter((r: any) => r.codes?.includes(code));
  if (!regs.length) return null;
  return <tr className="euMeasures"><td colSpan={cols}>{regs.map((r: any) => <RegimeLine key={r.id} r={r} />)}</td></tr>;
}
/** The Sanctions Map's regimes no programme row shows: for a country, those aimed at it; for the EU, all. */
export function EuRegimesWithoutCode({ codes, countryId, name }: { codes: string[]; countryId?: string; name?: string }) {
  const eu = useEuRegimes();
  const regs = (eu?.regimes || []).filter((r: any) => (!countryId || r.countryId === countryId) && !r.codes?.some((c: string) => codes.includes(c)));
  if (!regs.length) return null;
  return (
    <div className="euCodeless">
      <div className="lbl small muted">{countryId ? `Other EU regimes concerning ${name || 'this country'}, with no programme code of their own on the EU list` : 'EU regimes with no programme code on the consolidated list (measures rather than listings)'}</div>
      {regs.map((r: any) => <RegimeLine key={r.id} r={r} />)}
      <div className="tiny muted"><SourceRef id={eu.sourceId} prefix="" />{eu.readAt ? `, read ${ago(eu.readAt)}` : ''}. {eu.disclaimer}</div>
    </div>
  );
}
