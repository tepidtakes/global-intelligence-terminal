// Risk inputs on a country's profile (function RISK, section "risk"): the inputs a risk analyst
// starts from, side by side, each with its source and date and a link to its own section, never
// merged into a score. Also the pieces the /risk world table shares: how each input reads, the
// optional "flagged inputs" list with its rules, and the column headings' source lines.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { Card, Loading, SourceRef, Unavailable } from '../../components/common';
import { fmtDate, ago } from '../../format';
import { tenureText } from '../../../shared/leaders';
import {
  WGI, VDEM, IMF_CODES, FLAGGING_RULES, CHANGE_YEARS, shownChange,
  type RiskRow, type InputStatus, type WgiCell, type WgiKey, type ImfKey, type Flag, type FlagRule,
} from '../../../shared/risk';
import '../../styles/risk.css';

// ───────────────────────── How numbers read ─────────────────────────
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-08' → 'Aug 2026'. */
export const monthLabel = (m?: string) => { if (!m) return '—'; const [y, mo] = m.split('-'); return `${MON[Number(mo) - 1] || mo} ${y}`; };
/** '2026-08-29' → '29 Aug 2026'; '2026-08' → 'Aug 2026'. */
export const dayLabel = (d?: string) => { if (!d) return '—'; const [y, m, day] = d.split('-'); return day ? `${Number(day)} ${MON[Number(m) - 1]} ${y}` : `${MON[Number(m) - 1]} ${y}`; };
const minus = (s: string) => s.replace('-', '−');
/** A governance estimate with its sign: "−1.69", "+0.52". */
export const fmtEst = (v: number) => (v > 0 ? `+${v.toFixed(2)}` : minus(v.toFixed(2)));
/** A change with an arrow and a sign, so it never rests on colour: "▲ +0.32", "▼ −0.10", "• 0.00". */
export function Delta({ d, digits = 2, title }: { d: number; digits?: number; title?: string }) {
  const r = Number(d.toFixed(digits));
  const cls = r > 0 ? 'rkUp' : r < 0 ? 'rkDown' : 'rkFlat';
  return <span className={cls} title={title}><span aria-hidden>{r > 0 ? '▲' : r < 0 ? '▼' : '•'} </span>{r > 0 ? '+' : ''}{minus(r.toFixed(digits))}</span>;
}
/** "334.4% of GDP", "41.3%"; a balance (`signed`, the current account) shows its sign either way. */
export const pctOf = (v: number, unit: string, signed = false) => `${signed && v > 0 ? '+' : ''}${minus(v.toFixed(1))}%${unit === '% of GDP' ? ' of GDP' : ''}`;

/** The estimate, its margin and its five-year change, as one block. */
export function WgiValue({ c, compact }: { c: WgiCell; compact?: boolean }) {
  return (
    <span className="rkWgi">
      <span className="num rkEst">{fmtEst(c.v)}</span>
      {c.m != null ? <span className="tiny muted num" title={`90% margin of error: 1.645 × the World Bank’s standard error (${c.se?.toFixed(2)}), the terminal’s calculation`}> ± {c.m.toFixed(2)}</span> : <span className="tiny muted"> (no margin)</span>}
      {compact && <span className="tiny muted"> {c.y}</span>}
      {c.d != null && c.prev && (
        <span className={`tiny ${compact ? 'rkSub' : ''}`}> <Delta d={shownChange(c.v, c.prev.v)} title={`Change from ${fmtEst(c.prev.v)} in ${c.prev.y}`} /> since {c.prev.y}{c.beyond != null && <span className="muted"> ({c.beyond ? 'beyond the margins' : 'within the margins'})</span>}</span>
      )}
    </span>
  );
}

// ───────────────────────── The flags toggle (off by default) ─────────────────────────
const FLAGS_KEY = 'risk:flags';
/** Whether this viewer counts flagged inputs: off unless they turned it on (kept in this browser). */
export function useFlagsOn(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => { try { return localStorage.getItem(FLAGS_KEY) === '1'; } catch { return false; } });
  useEffect(() => {
    const k = (e: StorageEvent) => { if (e.key === FLAGS_KEY) setOn(e.newValue === '1'); };
    window.addEventListener('storage', k); return () => window.removeEventListener('storage', k);
  }, []);
  return [on, (v: boolean) => { setOn(v); try { localStorage.setItem(FLAGS_KEY, v ? '1' : '0'); } catch { /* the choice lasts for this page only */ } }];
}
export function FlagsToggle({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <label className="rkToggle" title="A count of the inputs that cross a rule the terminal states in full. Not a score.">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> Count flagged inputs
    </label>
  );
}

/** One line per input: flagged (with what it rests on), not flagged, not available, or never flags. */
export function FlagList({ row, inputs, rules }: { row: RiskRow; inputs: Record<string, InputStatus>; rules: FlagRule[] }) {
  const byRule = new Map(row.flags.map((f) => [f.rule, f]));
  return (
    <div className="rkFlags" role="region" aria-label="Flagged inputs">
      <div className="small"><strong>{row.flags.length} of the {FLAGGING_RULES} inputs that can flag {row.flags.length === 1 ? 'is' : 'are'} flagged</strong> for {row.name}. The rules are the terminal’s own, one per input; this is a count, not a score, and an input that is not available cannot flag.</div>
      <ul className="rkRules">
        {rules.map((r) => <RuleLine key={r.id} r={r} f={byRule.get(r.id)} state={ruleState(r, row, inputs)} />)}
      </ul>
    </div>
  );
}
function RuleLine({ r, f, state }: { r: FlagRule; f?: Flag; state: string }) {
  const mark = f ? '⚑' : r.never ? '–' : state === 'missing' ? '?' : '○';
  return (
    <li className={f ? 'on' : r.never ? 'never' : state}>
      <span className="rkMark" aria-hidden>{mark}</span>
      <span><strong>{r.input}:</strong> {f ? <>flagged — {f.text}{f.date ? <span className="muted"> ({/^\d{4}$/.test(f.date) ? f.date : f.date.length === 7 ? monthLabel(f.date) : dayLabel(f.date)})</span> : null}</> : r.never ? 'never flags' : state === 'missing' ? 'not available, so it cannot flag' : 'not flagged'}
        <div className="tiny muted">Rule: {r.rule}{f && <> · <SourceRef id={f.sourceId} prefix="" /></>}</div></span>
    </li>
  );
}
const RULE_INPUT: Record<string, (row: RiskRow) => unknown> = {
  pv: (r) => r.wgi.PV, unrest: (r) => r.unrest, coup: (r) => r.coups, conflict: (r) => r.conflicts, sanctions: (r) => r.sanctions, travel: (r) => r.travel, hazard: (r) => r.hazards,
};
const RULE_COLUMN: Record<string, string> = { pv: 'wgi:PV', unrest: 'unrest', coup: 'coups', conflict: 'conflicts', sanctions: 'sanctions', travel: 'travel', hazard: 'hazards' };
function ruleState(r: FlagRule, row: RiskRow, inputs: Record<string, InputStatus>) {
  if (r.never) return 'never';
  const col = RULE_COLUMN[r.id];
  if (col && inputs[col] && !inputs[col].ok) return 'missing';
  return RULE_INPUT[r.id]?.(row) == null ? 'missing' : 'off';
}

// ───────────────────────── Where an input stands ─────────────────────────
/** Under an input: its source, and when it was read (or why it is not here). */
export function InputMeta({ st, extra }: { st?: InputStatus; extra?: React.ReactNode }) {
  if (!st) return null;
  return (
    <div className="tiny muted rkMeta">
      {st.ok ? <>{st.stale ? <span className="rkWarn">{st.fetchedAt ? (st.unconfirmed ? <>⚠ read {fmtDate(st.fetchedAt, true)} ({ago(st.fetchedAt)}), not confirmed as the latest edition (why below) · </> : <>⚠ older copy, read {fmtDate(st.fetchedAt, true)} ({ago(st.fetchedAt)}): a newer one could not be read yet · </>) : <>⚠ not read afresh (why below) · </>}</span> : st.fetchedAt ? <>read {ago(st.fetchedAt)} · </> : null}{st.checkedAt ? <>edition confirmed the latest {ago(st.checkedAt)} · </> : null}</>
        : <span className={st.loading ? '' : 'rkWarn'}>{st.loading ? '' : '⚠ '}{st.error} · </span>}
      {extra}{extra ? ' · ' : ''}{st.sourceIds.map((id, i) => <span key={id}>{i ? ' · ' : ''}<SourceRef id={id} prefix="" /></span>)}
      {st.note && <div>{st.note}</div>}
    </div>
  );
}
/** A value that is missing, in words: never a 0. */
export const Missing = ({ why, st }: { why?: string; st?: InputStatus }) => (
  <span className="rkMissing">{st && !st.ok ? (st.loading ? 'still loading' : 'not available') : why ? `— ${why}` : '—'}</span>
);

// ───────────────────────── The inputs, as text ─────────────────────────
export const timesUsual = (v: number) => (v === 0 ? 'no unrest reported' : v < 95 ? 'below its usual level' : v < 125 ? 'about its usual level' : `about ${v >= 1000 ? Math.round(v / 100) : Math.round(v / 50) / 2} times its usual level`);
export function UnrestText({ row }: { row: RiskRow }) {
  const u = row.unrest!;
  return <>Index <span className="num">{Math.round(u.v).toLocaleString('en-US')}</span> in {monthLabel(u.month)} ({timesUsual(u.v)}){u.behind > 0 && <span className="muted"> · the IMF has published {monthLabel(u.newest)} for other countries</span>}
    {u.flagged.length > 0 && <div><span aria-hidden>▲ </span>Major unrest coded by the IMF: {u.flagged.map((f) => `${monthLabel(f.month)}${f.provisional ? ' (provisional)' : ''}`).join(', ')}</div>}</>;
}
export const coupText = (c: NonNullable<RiskRow['coups']>) => `${c.successful ? `${c.successful} successful coup${c.successful === 1 ? '' : 's'}` : 'no successful coup'} and ${c.failed ? `${c.failed} failed attempt${c.failed === 1 ? '' : 's'}` : 'no failed attempt'} since ${c.since}`;
export function TravelText({ row, short }: { row: RiskRow; short?: boolean }) {
  const t = row.travel!;
  return (
    <>
      <span className={`rkStep s${t.tier}`}><span className="sw" aria-hidden />{t.label}</span>
      <span className="tiny muted"> ({t.govs.join(', ')}{t.anyLabel ? `; for parts: ${t.anyLabel.toLowerCase()}` : ''})</span>
      {!short && <ul className="rkList">{t.advice.map((a) => (
        <li key={a.gov}><strong>{a.short}:</strong> {a.url ? <a href={a.url} target="_blank" rel="noreferrer">{a.words}</a> : a.words}{a.parts && <span className="muted">; parts: {a.parts}</span>}{a.updated && <span className="tiny muted"> · updated {fmtDate(a.updated)}</span>}</li>
      ))}</ul>}
    </>
  );
}
const hazardSummary = (h: NonNullable<RiskRow['hazards']>) => (h.n ? [h.red ? `${h.red} Red` : '', h.orange ? `${h.orange} Orange` : ''].filter(Boolean).join(' and ') + ` alert${h.n === 1 ? '' : 's'} going on now` : 'none going on now');
const sanctionsSummary = (s: NonNullable<RiskRow['sanctions']>) => (s.n ? (['US', 'EU', 'UK', 'UN'] as const).filter((k) => s.by[k]?.length).map((k) => `${k} ${s.by[k]!.length}`).join(' · ') : 'none aimed at it');

// ───────────────────────── How the inputs keep current ─────────────────────────
/** "in 5 h", "in 12 min": a time still to come (ago() is for times past). */
const inTime = (s?: string) => { if (!s) return ''; const sec = (Date.parse(s) - Date.now()) / 1000; return sec < 60 ? 'within a minute' : sec < 3600 ? `in ${Math.round(sec / 60)} min` : sec < 86400 ? `in ${Math.round(sec / 3600)} h` : `on ${fmtDate(s)}`; };
/** One line on when the terminal last checked the annual sources by itself and checks next, with the
 *  rhythm in full behind it. Shown on the world table. */
export function KeptCurrent({ r }: { r?: any }) {
  if (!r) return null;
  const ed = r.editions || {};
  const parts = [
    ed.wgi ? `World Bank WGI edition of ${fmtDate(ed.wgi.edition)}` : '',
    ed.vdem ? `V-Dem (Our World in Data) update of ${fmtDate(ed.vdem.edition)}${ed.vdem.next ? `, next expected ${fmtDate(ed.vdem.next)}` : ''}` : '',
  ].filter(Boolean);
  return (
    <details className="rkKept small">
      <summary>
        <strong>Kept current by itself.</strong>{' '}
        {r.lastRunAt ? <>Governance and democracy figures checked {ago(r.lastRunAt)}{r.fresh === false ? <span className="rkWarn"> — not everything answered, so older copies are in use{r.nextAt ? `; trying again ${inTime(r.nextAt)}` : ''}</span> : r.nextAt ? <span className="muted"> · next check {inTime(r.nextAt)}</span> : null}</> : <>The first check of the governance and democracy figures {r.nextAt ? `is due ${inTime(r.nextAt)}` : 'has not run yet'}</>}
        {parts.length ? <span className="muted"> · {parts.join(' · ')}</span> : null}
      </summary>
      <div className="tiny muted rkKeptBody">
        <p>{r.rhythm}</p>
        {r.lastSuccessAt && <p>Last check that read everything: {fmtDate(r.lastSuccessAt, true)}.{r.lastNewAt ? ` Last new figures: ${fmtDate(r.lastNewAt, true)}.` : ''}</p>}
        {r.fresh === false && r.error && <p className="rkWarn">{r.error}</p>}
      </div>
    </details>
  );
}

// ───────────────────────── The profile card ─────────────────────────
export function RiskSection({ iso3, name }: { iso3: string; name: string }) {
  const { data, error, loading } = useApi<any>(`/risk/country/${iso3}`, 600_000);
  const [flags, setFlags] = useFlagsOn();
  return (
    <Card title="Risk inputs" id="risk" actions={<span className="row wrap" style={{ gap: 6 }}><FlagsToggle on={flags} set={setFlags} /><Link className="btn sm" to="/risk">All countries</Link></span>}>
      {loading && !data ? <Loading lines={6} /> : !data?.row ? <Unavailable>{error?.message || 'Risk inputs are unavailable.'}</Unavailable> : <Body d={data} name={name} flags={flags} />}
    </Card>
  );
}

function Body({ d, name, flags }: { d: any; name: string; flags: boolean }) {
  const row: RiskRow = d.row; const inputs: Record<string, InputStatus> = d.inputs;
  const wgiYear = WGI.map((w) => d.wgi?.years?.[w.key]?.year).find(Boolean);
  const prevYear = WGI.map((w) => d.wgi?.years?.[w.key]?.prevYear).find(Boolean);
  const vdemMeta = d.vdem;
  const go = (hash: string) => (ev: React.MouseEvent) => { const el = document.getElementById(hash); if (el) { ev.preventDefault(); el.scrollIntoView({ behavior: 'smooth' }); history.replaceState(history.state, '', `#${hash}`); } };
  const Sec = ({ hash, children }: { hash: string; children: React.ReactNode }) => <a className="rkGo" href={`#${hash}`} onClick={go(hash)}>{children} ↓</a>;
  const imfAny = IMF_CODES.some((c) => inputs[`imf:${c.key}`]?.ok);
  return (
    <>
      <p className="small muted rkIntro">What a country-risk assessment starts from, each input with its own source, date and scale. The terminal never adds them up: there is no score here. {flags ? 'Flagged inputs are counted below, by rules stated in full.' : 'Tick “Count flagged inputs” for a count by stated rules.'}</p>
      {flags && <FlagList row={row} inputs={inputs} rules={d.flagRules || []} />}

      <h3 className="rkH">Governance <span className="tiny muted">World Bank Worldwide Governance Indicators{wgiYear ? `, ${wgiYear}` : ''}: estimates from about −2.5 (weak) to +2.5 (strong)</span></h3>
      <table className="data rkGov">
        <thead><tr><th>Dimension</th><th className="r">Estimate{wgiYear ? ` (${wgiYear})` : ''} ± 90% margin</th><th>Change since {prevYear || `${CHANGE_YEARS} years before`}</th><th data-export="skip"><span className="srOnly">Map</span></th></tr></thead>
        <tbody>{WGI.map((w) => {
          const c = row.wgi[w.key as WgiKey]; const st = inputs[`wgi:${w.key}`];
          // The labels stand in for the column headings where the table stacks (phones).
          return (
            <tr key={w.key}>
              <td title={w.about}>{w.label}</td>
              <td className="r" data-label={`Estimate${wgiYear ? ` (${wgiYear})` : ''} ± 90% margin`}>{c ? <><span className="num rkEst">{fmtEst(c.v)}</span>{c.m != null ? <span className="tiny muted num"> ± {c.m.toFixed(2)}</span> : <span className="tiny muted"> (no margin)</span>}{c.y !== wgiYear && <span className="tiny muted"> ({c.y})</span>}</> : <Missing why={row.why[`wgi:${w.key}`]} st={st} />}</td>
              <td data-label={`Change since ${prevYear || `${CHANGE_YEARS} years before`}`}>{c?.d != null && c.prev ? <><Delta d={shownChange(c.v, c.prev.v)} title={`From ${fmtEst(c.prev.v)} in ${c.prev.y}`} /> <span className="tiny muted">from {fmtEst(c.prev.v)}{c.beyond != null ? (c.beyond ? '; beyond both years’ margins' : '; within the margins') : ''}</span></> : c ? <span className="rkMissing">— no {prevYear || 'earlier'} estimate</span> : null}</td>
              <td data-export="skip"><Link className="tiny" to={`/?fill=${encodeURIComponent(`wb:${w.est}`)}`} title={`Show ${w.label.toLowerCase()} on the map`}>◎ map</Link></td>
            </tr>
          );
        })}</tbody>
      </table>
      <div className="tiny muted rkNote">The estimates combine surveys of firms and households and the assessments of experts, so each has a margin of error: ± is the 90% margin, 1.645 times the World Bank’s standard error (the terminal’s calculation). A change is “beyond the margins” only when the two years’ 90% intervals do not overlap; otherwise it may be noise. Each update revises earlier years.</div>
      <InputMeta st={inputs['wgi:PV']} extra={d.wgi?.years?.PV?.lastUpdated ? `World Bank update of ${fmtDate(d.wgi.years.PV.lastUpdated)}` : undefined} />

      <div className="rkInputs">
        <Input label="Electoral democracy (V-Dem)" st={inputs.vdem} map="vdem" extra={vdemMeta?.version ? `V-Dem ${vdemMeta.version}` : undefined}>
          {row.vdem ? <><span className="num rkEst">{row.vdem.v.toFixed(3)}</span> <span className="tiny muted">in {row.vdem.y}, on a scale of 0 to 1 (most democratic)</span>
            {row.vdem.prev && row.vdem.d != null && <> · <Delta d={shownChange(row.vdem.v, row.vdem.prev.v, 3)} digits={3} /> <span className="tiny muted">since {row.vdem.prev.y} ({row.vdem.prev.v.toFixed(3)})</span></>}</> : <Missing why={row.why.vdem} st={inputs.vdem} />}
          {row.vdemParts?.length ? <div className="small">Rated separately by V-Dem: {row.vdemParts.map((p) => `${p.name.replace(/^Palestine\//, '')} ${p.v.toFixed(3)} (${p.y})`).join('; ')}. The terminal does not combine them.</div> : null}
          <div className="tiny muted">{VDEM.noMargin}</div>
        </Input>

        <Input label="Reported unrest (IMF index)" st={inputs.unrest} go={<Sec hash="unrest">Unrest &amp; coups</Sec>} map="unrest">
          {row.unrest ? <UnrestText row={row} /> : <Missing why={row.why.unrest} st={inputs.unrest} />}
        </Input>
        <Input label="Coup attempts" st={inputs.coups} go={<Sec hash="unrest">Unrest &amp; coups</Sec>} map="coups">
          {row.coups ? <>{coupText(row.coups)}{row.coups.last && <span className="muted"> · latest {dayLabel(row.coups.last.date)} ({row.coups.last.outcome === 'successful' ? 'successful' : 'failed'})</span>}</> : <Missing why={row.why.coups} st={inputs.coups} />}
        </Input>
        <Input label="Ongoing armed conflicts" st={inputs.conflicts} go={row.conflicts?.n ? <Sec hash="conflicts">Conflicts</Sec> : undefined} map="conflicts">
          {row.conflicts ? (row.conflicts.n ? <ul className="rkList">{row.conflicts.items.map((c) => <li key={c.id}><Link to={`/entity/${encodeURIComponent(c.id)}`}>{c.name}</Link> <span className="muted">({c.label.toLowerCase()})</span></li>)}</ul> : `None listed with fighting in ${name}`) : <Missing st={inputs.conflicts} />}
        </Input>
        <Input label="Sanctions programmes aimed at it" st={inputs.sanctions} go={<Sec hash="sanctions">Sanctions &amp; tariffs</Sec>} map="sanctions:ALL">
          {row.sanctions ? (row.sanctions.n ? <ul className="rkList">{(['US', 'EU', 'UK', 'UN'] as const).filter((k) => row.sanctions!.by[k]?.length).map((k) => <li key={k}><strong>{k === 'UN' ? 'UN Security Council' : k}:</strong> {row.sanctions!.by[k]!.join(', ')}</li>)}</ul> : 'None of the US, EU, UK or UN programmes is named after it') : <Missing st={inputs.sanctions} />}
          {row.sanctions?.unread.length ? <div className="tiny muted">Not read: the {row.sanctions.unread.join(', ')} list.</div> : null}
        </Input>
        <Input label="Travel advice" st={inputs.travel} go={<Sec hash="travel">Travel advice</Sec>} map="travel">
          {row.travel ? <><TravelText row={row} /><div className="tiny muted">The steps group each government’s own wording; they are not a common scale.</div></> : <Missing why={row.why.travel} st={inputs.travel} />}
        </Input>
        <Input label="Orange and Red disaster alerts" st={inputs.hazards} go={<Sec hash="hazards">Disasters</Sec>} map="hazards">
          {row.hazards ? <>{hazardSummary(row.hazards)}{row.hazards.items.length > 0 && <ul className="rkList">{row.hazards.items.map((h) => <li key={h.id}><strong>{h.level}</strong> · {h.url ? <a href={h.url} target="_blank" rel="noreferrer">{h.title}</a> : h.title} <span className="muted">({h.dates})</span></li>)}</ul>}</> : <Missing why={row.why.hazards} st={inputs.hazards} />}
          <div className="tiny muted">GDACS alerts are automated estimates of impact, not official warnings.</div>
        </Input>
        <Input label="National election in the next 12 months" st={inputs.election} go={<Sec hash="events">Events</Sec>} map="elections">
          {row.election ? <><span className="badge">Scheduled</span> <Link to={`/entity/${encodeURIComponent(row.election.id)}`}>{row.election.name}</Link> <span className="muted">· {row.election.underway ? `voting under way since ${dayLabel(row.election.date)}, to ${dayLabel(row.election.endDate)}` : `${dayLabel(row.election.date)}${row.election.endDate ? ` to ${dayLabel(row.election.endDate)}` : ''}, in ${row.election.days} day${row.election.days === 1 ? '' : 's'}`}</span><div className="tiny muted">A scheduled event, not a risk in itself; dates can move.</div></> : <Missing why={row.why.election} st={inputs.election} />}
        </Input>
        <Input label="Head of government" st={inputs.tenure} go={<Sec hash="government">Government</Sec>}>
          {row.tenure ? <><Link to={`/entity/${encodeURIComponent(row.tenure.id)}`}>{row.tenure.name}</Link> <span className="muted">({row.tenure.role}{row.tenure.both ? ', heading state and government' : ''}{row.tenure.acting ? `, ${row.tenure.acting}` : ''})</span>
            {row.tenure.days != null ? <> · in office {tenureText(row.tenure.days, row.tenure.approx)}{row.tenure.since && <span className="muted">, since {dayLabel(row.tenure.since)}</span>}</> : <span className="muted"> · start date not recorded</span>}
            <div className="tiny muted">Time in office is the terminal’s own calculation from the start date. <Link to={`/leaders?country=${row.iso3}`}>Earlier holders (LEAD)</Link></div></> : <Missing why={row.why.tenure} st={inputs.tenure} />}
        </Input>
        <Input label={`IMF figures for ${d.year}`} st={IMF_CODES.map((c) => inputs[`imf:${c.key}`]).find((s) => s?.ok) || inputs['imf:debt']} go={<Sec hash="outlook">Outlook</Sec>}>
          {imfAny ? <ul className="rkList">{IMF_CODES.map((c) => { const v = row.imf[c.key as ImfKey]; return <li key={c.key}>{c.label}: {v ? <span className="num">{pctOf(v.v, c.unit, c.key === 'ca')}</span> : <Missing why={row.why[`imf:${c.key}`]} st={inputs[`imf:${c.key}`]} />} {v && <Link className="tiny" to={`/?fill=${encodeURIComponent(`imf:${c.code}:${d.year}`)}`}>◎ map</Link>}</li>; })}</ul> : <Missing st={inputs['imf:debt']} />}
          <div className="tiny muted">Projections for {d.year}{d.imfEdition ? ` from the ${d.imfEdition}` : ''}, not outcomes.</div>
        </Input>
      </div>
    </>
  );
}

function Input({ label, st, go, map, extra, children }: { label: string; st?: InputStatus; go?: React.ReactNode; map?: string; extra?: string; children: React.ReactNode }) {
  return (
    <section className="rkInput">
      <div className="rkLabel"><strong>{label}</strong><span className="rkLinks">{go}{map && <Link className="rkGo" to={`/?fill=${encodeURIComponent(map)}`}>◎ map</Link>}</span></div>
      <div className="rkValue">{children}</div>
      <InputMeta st={st} extra={extra} />
    </section>
  );
}

export { hazardSummary, sanctionsSummary };
