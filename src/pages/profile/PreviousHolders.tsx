// The government section's previous holders (GOV): ended head-of-state and head-of-government terms
// from the knowledge web, newest first, with dates as precise as the source gives them and the
// length of each term. The full history, with gaps, is on the LEAD page.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Relationship, RelView } from '../../../shared/types';
import { daysBetween, preciseDate, tenureText, type DatePrecision } from '../../../shared/leaders';
import { fmtDate } from '../../format';
import { Quality } from '../../components/common';
import '../../styles/leaders.css';

/** A date as precise as its source: the app's usual style for a day, "May 2017" or "2017" otherwise. */
export const fmtPrecise = (d?: string, p: DatePrecision = 'day') => (!d ? '' : p === 'day' ? fmtDate(d.slice(0, 10)) : preciseDate(d, p));

const LEADER = new Set(['head_of_state', 'head_of_government']);
const ended = (r: Relationship, today: string) => !!r.validTo && r.validTo.slice(0, 10) <= today;

/** "since …" for a current officeholder, with time in office for heads of state and government. */
export function SinceCell({ rel }: { rel: Relationship }) {
  const today = new Date().toISOString().slice(0, 10);
  const p: DatePrecision = rel.data?.startPrecision || 'day';
  if (!rel.validFrom) return <span className="muted" title="No start date recorded">—</span>;
  const days = LEADER.has(rel.type) ? daysBetween(rel.validFrom, today) : null;
  return <>{fmtPrecise(rel.validFrom, p)}{days != null && days >= 0 && <div className="tiny muted">{tenureText(days, p !== 'day')}</div>}</>;
}

interface Row { type: string; office: string; person: RelView['other']; role?: string; from?: string; fromP: DatePrecision; to: string; toP: DatePrecision; acting?: string; days: number | null; approx: boolean; wikidata: boolean }
/** Same day, or a day apart (the two statements of one term often differ by a day). */
const near = (a?: string, b?: string) => a === b || Math.abs(daysBetween(a, b) ?? 9) <= 1;
/** Wikidata writes some office names in lower case ("monarch of Barbados"). */
const cap = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function PreviousHolders({ rels, iso3 }: { rels: RelView[]; iso3?: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const [all, setAll] = useState(false);
  const rows: Row[] = [];
  for (const r of rels) {
    if (r.direction !== 'in' || !LEADER.has(r.rel.type) || !ended(r.rel, today)) continue;
    // Both offices at once: flagged by the server (a president recorded under one of them only), or
    // the same person's two statements for the same term, which make one row.
    const office = r.rel.data?.both ? 'Head of state and government' : r.rel.type === 'head_of_state' ? 'Head of state' : 'Head of government';
    const fromP: DatePrecision = r.rel.data?.startPrecision || 'day', toP: DatePrecision = r.rel.data?.endPrecision || 'day';
    const twin = rows.find((x) => x.person.id === r.other.id && x.type !== r.rel.type && near(x.from, r.rel.validFrom) && near(x.to, r.rel.validTo));
    if (twin) { twin.office = 'Head of state and government'; continue; }
    const days = daysBetween(r.rel.validFrom, r.rel.validTo);
    rows.push({ type: r.rel.type, office, person: r.other, role: cap(r.rel.role), from: r.rel.validFrom, fromP, to: r.rel.validTo!, toP, acting: r.rel.data?.acting, days: days != null && days >= 0 ? days : null, approx: fromP !== 'day' || toP !== 'day', wikidata: r.rel.sourceId === 'wikidata' });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => b.to.localeCompare(a.to) || (b.from || '').localeCompare(a.from || ''));
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <div className="relGroup">
      <div className="lbl">Previous holders ({rows.length}){iso3 && <> <Link className="tiny" to={`/leaders?country=${iso3}`}>full history and gaps (LEAD) ›</Link></>}</div>
      <table className="data prevHolders leadT">
        <thead><tr><th className="wideOnly">Office</th><th>Person</th><th className="wideOnly">From</th><th className="wideOnly">To</th><th>Length of term</th></tr></thead>
        <tbody>{shown.map((r) => (
          <tr key={`${r.office}|${r.person.id}|${r.from}|${r.to}`}>
            <td className="small wideOnly">{r.role || r.office}{r.role && <div className="tiny muted">{r.office}</div>}</td>
            <td className="who"><Link to={`/entity/${encodeURIComponent(r.person.id)}`}>{r.person.name}</Link>{r.acting && <span className="badge" style={{ marginLeft: 6 }}>{r.acting}</span>}{r.wikidata && <> <Quality q="community" /></>}
              {/* On a phone the office and dates fold in here; left out of exports, which keep their own columns. */}
              <div className="narrowOnly tiny muted" data-export="skip"><div>{r.role || r.office}</div><div>{r.from ? fmtPrecise(r.from, r.fromP) : 'start not recorded'} – {fmtPrecise(r.to, r.toP)}</div></div></td>
            <td className="tab small wideOnly">{r.from ? fmtPrecise(r.from, r.fromP) : <span className="muted">not recorded</span>}</td>
            <td className="tab small wideOnly">{fmtPrecise(r.to, r.toP)}</td>
            <td className="small">{r.days != null ? tenureText(r.days, r.approx) : <span className="muted">not reported</span>}</td>
          </tr>
        ))}</tbody>
      </table>
      {rows.length > 6 && <button className="btn ghost sm" style={{ marginTop: 4 }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
      <div className="tiny muted" style={{ marginTop: 4 }}>Dates from Wikidata (community-edited) or the hand-checked records; the length of each term is the terminal’s own calculation from them.</div>
    </div>
  );
}
