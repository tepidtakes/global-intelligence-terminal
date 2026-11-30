// Leaders and tenure (function LEAD). Without a country: who holds each country's top offices now,
// sortable by time in office, and whose terms end, or go to an election, in the next 12 months. With
// ?country=XXX: that country's holders over time, with the gaps in the record. Data: GET /api/leaders
// and /api/leaders/:iso3 (server/leaders.ts), from Wikidata and the hand-checked records.
// On a phone the tables keep their key columns and fold the rest into the holder's cell
// (`wideOnly` / `narrowOnly`, src/styles/leaders.css); the folded copy is left out of exports.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, Quality, SourceRef, Unavailable, useDebounced, useSources } from '../components/common';
import { BarList } from '../components/Charts';
import { ago } from '../format';
import { OFFICE_LABEL, shortName, tenureText, type DatePrecision } from '../../shared/leaders';
import { fmtPrecise } from './profile/PreviousHolders';
import '../styles/leaders.css';

type OfficeKey = 'hos' | 'hog' | 'both';
interface Person { id: string; name: string }
interface Holder {
  country: { id: string; name: string; flag?: string; iso3: string; independent: boolean }; office: OfficeKey; role: string; person: Person;
  since?: string; sincePrecision: DatePrecision; spellStart?: string; spellPrecision: DatePrecision; days: number | null; approx: boolean;
  acting?: string; sourceId: string; live: boolean; termEnds?: string; termEndsPrecision?: DatePrecision; several?: number;
  /** A second source (Wikipedia's list of current leaders) does not name this holder: what it names instead. */
  verify?: { names: string[]; checkedAt: string; sourceId: string };
}
interface Ending extends Holder { basis: 'wikidata-end' | 'election'; date: string; datePrecision: DatePrecision; election?: { id: string; name: string; office?: string; decides: 'presidential' | 'legislative' } }
interface TermRow {
  office: OfficeKey; role: string; person: Person; from?: string; fromPrecision: DatePrecision; to?: string; toPrecision: DatePrecision; current: boolean;
  days: number | null; approx: boolean; reversed?: boolean; acting?: string; endCause?: string; termEnds?: string; sourceId: string; live: boolean; note?: string;
}

const officeLabel = (o: OfficeKey) => (o === 'both' ? 'Head of state and government' : OFFICE_LABEL[o]);
/** Wikidata writes some office names in lower case ("monarch of Barbados"). */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const profile = (id: string) => `/entity/${encodeURIComponent(id)}`;
const YEAR_DAYS = 365.25;
type OfficeFilter = 'all' | 'hos' | 'hog';

export function LeadersPage() {
  const [sp] = useSearchParams();
  const iso = (sp.get('country') || '').trim().toUpperCase();
  return iso ? <CountryLeaders iso3={iso} /> : <WorldLeaders />;
}

/** Where a row comes from: Wikidata (community-edited) or the hand-checked record's own source. */
function useSourceName() {
  const sources = useSources();
  return (id: string) => (id === 'wikidata' ? 'Wikidata' : sources[id] ? (sources[id].publisher || sources[id].name).split(' — ')[0] : id);
}
function Src({ id }: { id: string }) {
  const name = useSourceName();
  return <span className="small">{name(id)} <Quality q={id === 'wikidata' ? 'community' : 'curated'} /></span>;
}
/** Time in office, or why it is missing. */
function Tenure({ days, approx, reversed }: { days: number | null; approx: boolean; reversed?: boolean }) {
  if (reversed) return <span className="muted" title="Wikidata gives an end date before the start date">dates conflict</span>;
  if (days == null) return <span className="muted" title="Wikidata has no start date for this term">not reported</span>;
  return <span className="num">{tenureText(days, approx)}</span>;
}
const sinceText = (h: Holder) => (h.spellStart ? fmtPrecise(h.spellStart, h.spellPrecision) : '');
/** "To verify": the second source names someone else for this office (text, not colour alone). */
function Verify({ v }: { v?: Holder['verify'] }) {
  if (!v) return null;
  return <div className="leadNote warn tiny" style={{ margin: "4px 0 0" }} role="note">⚠ To verify: Wikipedia’s list of current leaders names {v.names.slice(0, 2).join(' and ') || 'someone else'} (read {ago(v.checkedAt)}).</div>;
}
function Since({ h }: { h: Holder }) {
  if (!h.spellStart) return <span className="muted" title="Wikidata has no start date for this term">no start date</span>;
  return (
    <span className="tab">{sinceText(h)}
      {h.since && h.spellStart !== h.since && <span className="tiny muted" style={{ display: 'block' }}>this term since {fmtPrecise(h.since, h.sincePrecision)}</span>}
    </span>
  );
}
function Acting({ what }: { what?: string }) { return what ? <span className="badge" style={{ marginLeft: 6 }} title="Wikidata records this holder as temporary">{what}</span> : null; }
/** On a phone, the columns that are folded away, as lines under the holder's name (not exported). */
function Folded({ lines }: { lines: React.ReactNode[] }) {
  return <div className="narrowOnly tiny muted" data-export="skip">{lines.filter(Boolean).map((l, i) => <div key={i}>{l}</div>)}</div>;
}
function OfficeSeg({ value, set, all = 'Both offices' }: { value: OfficeFilter; set: (v: OfficeFilter) => void; all?: string }) {
  return <div className="seg" role="group" aria-label="Office">{([['all', all], ['hos', 'Head of state'], ['hog', 'Head of government']] as const).map(([k, l]) => <button key={k} type="button" className={value === k ? 'on' : ''} aria-pressed={value === k} onClick={() => set(k)}>{l}</button>)}</div>;
}

function Retrieved({ d }: { d: { fetchedAt?: string; stale?: boolean; unavailable?: string } }) {
  return (
    <>
      {d.unavailable && <div className="leadNote warn small" role="note">Wikidata could not be read on the last try ({d.unavailable}). Only the hand-checked records are shown.</div>}
      {d.stale && <div className="leadNote warn small" role="note">Wikidata did not answer on the last refresh: this is the copy retrieved {ago(d.fetchedAt)}.</div>}
    </>
  );
}

// ───────────────────────── All countries ─────────────────────────
type SortKey = 'country' | 'office' | 'holder' | 'since' | 'days';
function WorldLeaders() {
  const { data, loading, error } = useApi<any>('/leaders', 600_000);
  const srcName = useSourceName();
  const [office, setOffice] = useState<OfficeFilter>('all');
  const [territories, setTerritories] = useState(false);
  const [q, setQ] = useState(''); const dq = useDebounced(q, 200);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'days', desc: true });
  const holders: Holder[] = data?.holders || [];
  const shown = useMemo(() => {
    const words = dq.trim().toLowerCase();
    const list = holders.filter((h) => (territories || h.country.independent) && (office === 'all' || h.office === office || h.office === 'both')
      && (!words || `${h.country.name} ${h.person.name} ${h.role}`.toLowerCase().includes(words)));
    const val = (h: Holder): string | number | null => sort.key === 'country' ? h.country.name : sort.key === 'office' ? officeLabel(h.office) : sort.key === 'holder' ? h.person.name : sort.key === 'since' ? h.spellStart || null : h.days;
    return [...list].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return a.country.name.localeCompare(b.country.name);
      if (x == null) return 1; if (y == null) return -1; // missing values last, whichever way
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return (sort.desc ? -c : c) || a.country.name.localeCompare(b.country.name);
    });
  }, [holders, office, territories, dq, sort]);
  const longest = useMemo(() => holders.filter((h) => h.country.independent && h.days != null).sort((a, b) => b.days! - a.days!).slice(0, 12), [holders]);
  // Holders Wikidata gives no start date cannot be ranked: named under the chart, not left out silently.
  const unranked = useMemo(() => holders.filter((h) => h.country.independent && h.days == null), [holders]);
  const ending: Ending[] = (data?.ending || []).filter((e: Ending) => territories || e.country.independent);
  // The heading's text stays outside the button (the Export menu leaves buttons out); the button
  // carries the sort for keyboards, and a click anywhere on the heading sorts too.
  const th = (k: SortKey, label: string, cls = '') => (
    <th className={`${cls} sortable`} aria-sort={sort.key === k ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      onClick={() => setSort((s) => (s.key === k ? { key: k, desc: !s.desc } : { key: k, desc: k === 'days' || k === 'since' }))}>
      {label}<button type="button" className="thBtn" aria-label={`Sort by ${label.toLowerCase()}`}>{sort.key === k ? (sort.desc ? '▾' : '▴') : '↕'}</button>
    </th>
  );

  return (
    <div className="page wide">
      <h1>Leaders and tenure</h1>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>
        Who holds each country’s top offices and since when. The holders come from Wikidata’s head-of-state and head-of-government records, which anyone can edit, checked against the terminal’s hand-checked records{data?.verifiedAsOf ? ` (${data.verifiedAsOf})` : ''} and against Wikipedia’s list of current leaders; a holder the two sources disagree on is marked “to verify”.
        Time in office is the terminal’s own calculation from the start date to today; back-to-back terms of the same person count as one spell. Pick a country for its full history.
        {data?.fetchedAt && <> Wikidata read {ago(data.fetchedAt)}.</>}
      </p>
      {loading && !data ? <Loading lines={10} /> : error ? <Unavailable>{error.message}</Unavailable> : (
        <>
          <Retrieved d={data} />
          <Card title={`Terms ending, or up for election, in the next 12 months (${ending.length})`}>
            {!ending.length ? <Unavailable>Nothing found for the next 12 months: Wikidata records no end dates in that time, and the election calendar the terminal holds has no vote that decides one of these offices.</Unavailable> : (
              <table className="data leadT">
                <thead><tr><th>Date</th><th className="wideOnly">Country</th><th className="wideOnly">Office</th><th>Holder</th><th>Why this date</th></tr></thead>
                <tbody>{ending.map((e) => (
                  <tr key={`${e.country.id}|${e.office}|${e.person.id}`}>
                    <td className="tab small">{fmtPrecise(e.date, e.datePrecision)}</td>
                    <td className="wideOnly"><Link to={`/leaders?country=${e.country.iso3}`}>{e.country.flag} {e.country.name}</Link></td>
                    <td className="small wideOnly">{cap(e.role)}</td>
                    <td><Link to={profile(e.person.id)}>{e.person.name}</Link><Acting what={e.acting} />
                      <Folded lines={[<Link key="c" to={`/leaders?country=${e.country.iso3}`}>{e.country.flag} {e.country.name}</Link>, cap(e.role)]} /></td>
                    <td className="leadWhy">{e.basis === 'wikidata-end'
                      ? <>End of term recorded on Wikidata <Quality q="community" /></>
                      : <><Link to={profile(e.election!.id)}>{e.election!.name}</Link> <span className="muted">· {e.election!.decides === 'presidential' ? 'presidential vote' : 'legislative vote'} from the election calendar (ELEC). The holder may stay on after the vote.</span></>}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Card>
          {longest.length > 0 && (
            <Card title="Longest in office now (sovereign states)">
              <BarList rows={longest.map((h) => ({ key: `${h.country.id}|${h.office}|${h.person.id}`, label: <><Link to={profile(h.person.id)}>{h.person.name}</Link> <span className="muted">· {h.country.flag} {h.country.name}, {officeLabel(h.office).toLowerCase()}</span></>, value: h.days! / YEAR_DAYS, sub: `since ${(h.spellStart || '').slice(0, 4)}${h.approx ? ', approximate' : ''}` }))}
                format={(v) => `${v.toFixed(1)} years`} />
              <div className="tiny muted" style={{ marginTop: 6 }}>Years in the office now held, to today, counting back-to-back terms as one. The terminal’s own calculation from Wikidata’s and the hand-checked start dates; “approximate” where the start is known only to the month or year.</div>
              {unranked.length > 0 && <div className="tiny muted" style={{ marginTop: 4 }}>Not ranked, for want of a start date on Wikidata ({unranked.length}): {unranked.slice(0, 8).map((h) => `${h.person.name} (${h.country.name})`).join(', ')}{unranked.length > 8 ? ' and others' : ''}. Some may have held office longer than those above.</div>}
            </Card>
          )}
          <Card title={`Heads of state and government in office (${shown.length})`}>
            <div className="leadTools">
              <OfficeSeg value={office} set={setOffice} />
              <label className="small"><input type="checkbox" checked={territories} onChange={(e) => setTerritories(e.target.checked)} /> Include territories</label>
              <input type="search" placeholder="Country or name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter leaders" />
              <span className="tiny muted">{data.counts.missingStart ? `${data.counts.missingStart} without a start date` : ''}{data.counts.missingStart && data.counts.acting ? ' · ' : ''}{data.counts.acting ? `${data.counts.acting} acting` : ''}</span>
            </div>
            {!shown.length ? <Unavailable>No holder matches.</Unavailable> : (
              <table className="data leadT">
                <thead><tr>{th('country', 'Country')}{th('office', 'Office', 'wideOnly')}{th('holder', 'Holder')}{th('since', 'In office since', 'wideOnly')}{th('days', 'Time in office')}<th className="wideOnly">Source</th></tr></thead>
                <tbody>{shown.map((h) => (
                  <tr key={`${h.country.id}|${h.office}|${h.person.id}`}>
                    <td><Link to={`/leaders?country=${h.country.iso3}`}>{h.country.flag} {h.country.name}</Link>{!h.country.independent && <div className="tiny muted">territory</div>}</td>
                    <td className="small wideOnly">{cap(h.role)}<div className="tiny muted">{officeLabel(h.office)}{h.several ? ` · ${h.several} current records` : ''}</div></td>
                    <td><Link to={profile(h.person.id)}><strong>{h.person.name}</strong></Link><Acting what={h.acting} /><Verify v={h.verify} />
                      <Folded lines={[cap(h.role), h.spellStart ? `since ${sinceText(h)}` : 'no start date', srcName(h.sourceId)]} /></td>
                    <td className="small wideOnly"><Since h={h} /></td>
                    <td className="small"><Tenure days={h.days} approx={h.approx} /></td>
                    <td className="wideOnly"><Src id={h.sourceId} /></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Card>
        </>
      )}
      <div><SourceRef id="wikidata" /> <SourceRef id="wikipedia-heads" prefix="· Cross-check: " /> <SourceRef id="wikipedia-elections" prefix="· Elections: " /></div>
    </div>
  );
}

// ───────────────────────── One country over time ─────────────────────────
function CountryLeaders({ iso3 }: { iso3: string }) {
  const { data, loading, error } = useApi<any>(`/leaders/${encodeURIComponent(iso3)}`, 600_000);
  const srcName = useSourceName();
  const [office, setOffice] = useState<OfficeFilter>('all');
  if (loading && !data) return <div className="page wide"><Loading lines={10} /></div>;
  if (error) return <div className="page wide"><h1>Leaders and tenure</h1><Unavailable>{error.message}</Unavailable><Link to="/leaders">All countries ›</Link></div>;
  const c = data.country;
  const rows: TermRow[] = (data.rows || []).filter((r: TermRow) => office === 'all' || r.office === office || r.office === 'both');
  const current: Holder[] = data.current || [];
  const ending: Ending[] = data.ending || [];
  const span = (r: TermRow) => `${r.from ? fmtPrecise(r.from, r.fromPrecision) : 'start not recorded'} – ${r.current ? 'in office' : r.to ? fmtPrecise(r.to, r.toPrecision) : 'end not recorded'}`;
  return (
    <div className="page wide">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12 }}>
        <h1>{c.flag} {c.name}: leaders over time</h1>
        {(current.length > 0 || (data.rows || []).length > 0) && <Link className="btn sm" to={data.govUrl}>Government section (GOV) ›</Link>}
        <Link className="btn ghost sm" to="/leaders">All countries ›</Link>
      </div>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>
        Heads of state and government of {c.name} as Wikidata records them on the country’s own item, which anyone can edit, with the terminal’s hand-checked records{data.verifiedAsOf ? ` (${data.verifiedAsOf})` : ''} where it has them, checked against Wikipedia’s list of current leaders.
        {data.earliest ? <> {data.rows.length} terms, the earliest from {data.earliest.slice(0, 4)}; holders before that are not on the item.</> : null}
        {data.fetchedAt && <> Wikidata read {ago(data.fetchedAt)}.</>}
      </p>
      <Retrieved d={data} />
      {(data.notes || []).map((n: string) => <div key={n} className="leadNote warn small" role="note">⚠ {n}</div>)}
      <Card title="In office now">
        {!current.length ? <Unavailable>No current head of state or government is recorded for {c.name}, on Wikidata or in the hand-checked records.</Unavailable> : (
          <table className="data leadT">
            <thead><tr><th className="wideOnly">Office</th><th>Holder</th><th className="wideOnly">In office since</th><th>Time in office</th><th className="wideOnly">Source</th></tr></thead>
            <tbody>{current.map((h) => (
              <tr key={`${h.office}|${h.person.id}`}><td className="small wideOnly">{cap(h.role)}<div className="tiny muted">{officeLabel(h.office)}</div></td>
                <td><Link to={profile(h.person.id)}><strong>{h.person.name}</strong></Link><Acting what={h.acting} /><Verify v={h.verify} />
                  <Folded lines={[cap(h.role), h.spellStart ? `since ${sinceText(h)}` : 'no start date', srcName(h.sourceId)]} /></td>
                <td className="small wideOnly"><Since h={h} /></td><td className="small"><Tenure days={h.days} approx={h.approx} /></td><td className="wideOnly"><Src id={h.sourceId} /></td></tr>
            ))}</tbody>
          </table>
        )}
        {ending.map((e) => (
          <div key={`${e.office}|${e.person.id}`} className="small" style={{ marginTop: 8 }}>
            {e.basis === 'wikidata-end'
              ? <>{e.person.name}’s term ends on <strong>{fmtPrecise(e.date, e.datePrecision)}</strong> (end of term recorded on Wikidata).</>
              : <>Next vote for this office: <Link to={profile(e.election!.id)}>{e.election!.name}</Link> on <strong>{fmtPrecise(e.date)}</strong> <span className="muted">({e.election!.decides === 'presidential' ? 'presidential' : 'legislative'}, from the election calendar; {e.person.name} may stay on after it).</span></>}
          </div>
        ))}
        <div className="tiny muted" style={{ marginTop: 6 }}>Time in office is the terminal’s own calculation from the start date to today; back-to-back terms of the same person count as one spell.</div>
      </Card>
      <Timeline rows={data.rows || []} iso3={c.iso3} />
      <Card title={`Holders over time (${rows.length})`}>
        <div className="leadTools"><OfficeSeg value={office} set={setOffice} all="Both" /></div>
        {!rows.length ? <Unavailable>Wikidata records no terms for this office on {c.name}’s item.</Unavailable> : (
          <table className="data leadT">
            <thead><tr><th className="wideOnly">Office</th><th>Holder</th><th className="wideOnly">From</th><th className="wideOnly">To</th><th>Time in office</th><th className="wideOnly">Source</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={`${r.office}|${r.person.id}|${r.from || i}`}>
                <td className="small wideOnly">{cap(r.role)}<div className="tiny muted">{officeLabel(r.office)}</div></td>
                <td><Link to={profile(r.person.id)}>{r.current ? <strong>{r.person.name}</strong> : r.person.name}</Link><Acting what={r.acting} />
                  {r.endCause && <div className="tiny muted">Ended by: {r.endCause}</div>}{r.note && <div className="tiny muted">{r.note}</div>}
                  <Folded lines={[cap(r.role), span(r), srcName(r.sourceId)]} /></td>
                <td className="tab small wideOnly">{r.from ? fmtPrecise(r.from, r.fromPrecision) : <span className="muted">not recorded</span>}</td>
                <td className="tab small wideOnly">{r.current ? <strong>in office</strong> : r.to ? fmtPrecise(r.to, r.toPrecision) : <span className="muted">not recorded</span>}</td>
                <td className="small"><Tenure days={r.days} approx={r.approx} reversed={r.reversed} /></td>
                <td className="wideOnly"><Src id={r.sourceId} /></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {data.missingStart > 0 && <div className="tiny muted" style={{ marginTop: 6 }}>{data.missingStart} term{data.missingStart > 1 ? 's have' : ' has'} no start date on Wikidata, so no length is given.</div>}
      </Card>
      {data.gaps?.length > 0 && (
        <Card title={`Gaps in the record (${data.gaps.length})`}>
          <div className="small muted" style={{ marginBottom: 6 }}>Wikidata lists these without the dates needed to place them in the history above. They are shown here rather than guessed.</div>
          <table className="data leadT"><thead><tr><th>Holder</th><th className="wideOnly">Office</th><th className="wideOnly">From</th><th>What is missing</th></tr></thead><tbody>{data.gaps.map((g: any, i: number) => (
            <tr key={i}><td>{g.name}<Folded lines={[OFFICE_LABEL[g.office as 'hos' | 'hog'], g.from ? `from ${fmtPrecise(g.from, g.fromPrecision)}` : 'no start date']} /></td>
              <td className="small wideOnly">{OFFICE_LABEL[g.office as 'hos' | 'hog']}</td><td className="tab small wideOnly">{g.from ? fmtPrecise(g.from, g.fromPrecision) : <span className="muted">no start date</span>}</td><td className="small muted">{g.problem}</td></tr>
          ))}</tbody></table>
        </Card>
      )}
      <div><SourceRef id="wikidata" /> <SourceRef id="wikipedia-heads" prefix="· Cross-check: " /> <SourceRef id="wikipedia-elections" prefix="· Elections: " /></div>
    </div>
  );
}

/** Width of an element in CSS pixels, kept up to date. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null); const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.round(el.getBoundingClientRect().width)));
    ro.observe(el); setW(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Terms as bars on a time axis, one lane per office: who held power when, at a glance. Drawn at the
 *  card's own width (so text stays at its real size on a phone); the table below holds the same terms
 *  with exact dates, for screen readers too. */
function Timeline({ rows, iso3 }: { rows: TermRow[]; iso3?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const today = new Date().toISOString().slice(0, 10);
  const dated = rows.filter((r) => r.from && !r.reversed && (r.current || r.to));
  if (dated.length < 2) return null;
  const year = (d: string) => Number(d.slice(0, 4)) + (Date.parse(`${d.slice(0, 10)}T00:00:00Z`) - Date.UTC(Number(d.slice(0, 4)), 0, 1)) / (YEAR_DAYS * 86400_000);
  const nowY = year(today);
  const W = Math.max(280, width || 900);
  // The last 60 years at most (30 on a narrow screen); older terms stay in the table.
  const minY = Math.max(Math.floor(Math.min(...dated.map((r) => year(r.from!)))), Math.floor(nowY) - (W < 600 ? 30 : 60));
  const lanes: OfficeKey[] = dated.every((r) => r.office === 'both') ? ['both'] : (['hos', 'hog'] as OfficeKey[]).filter((o) => dated.some((r) => r.office === o || r.office === 'both'));
  const laneH = 26, labelH = 16, gap = 8, H = lanes.length * (labelH + laneH + gap) + 18;
  const x = (y: number) => 1 + ((Math.max(y, minY) - minY) / (nowY - minY || 1)) * (W - 3);
  const span = nowY - minY; const step = span > 80 ? 20 : span > 40 ? 10 : span > 16 ? 5 : span > 6 ? 2 : 1;
  const ticks: number[] = []; for (let t = Math.ceil(minY / step) * step; t <= nowY; t += step) ticks.push(t);
  return (
    <Card title="Who held power when">
      <div className="leadTimeline" ref={ref}>
        {width > 0 && (
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Timeline of ${dated.length} terms since ${Math.round(minY)}; the table below lists them with exact dates.`}>
            {ticks.map((t) => <g key={t}><line className="tick" x1={x(t)} x2={x(t)} y1={0} y2={H - 16} /><text x={Math.min(Math.max(x(t), 14), W - 14)} y={H - 3} textAnchor="middle">{t}</text></g>)}
            {lanes.map((o, li) => {
              const y0 = li * (labelH + laneH + gap) + labelH;
              const terms = dated.filter((r) => (o === 'both' || r.office === o || r.office === 'both') && year(r.current ? today : r.to!) > minY).sort((a, b) => a.from!.localeCompare(b.from!));
              return (
                <g key={o}>
                  <text x={1} y={y0 - 4} className="laneLabel">{officeLabel(o)}</text>
                  <rect className="lane" x={1} y={y0} width={W - 3} height={laneH} rx={3} />
                  {terms.map((r, i) => {
                    const x1 = x(year(r.from!)), x2 = Math.max(x1 + 2, x(year(r.current ? today : r.to!)));
                    const surname = shortName(r.person.name, iso3);
                    return (
                      <g key={`${r.person.id}|${r.from}`}>
                        <rect className={`term ${r.current ? 'now' : r.acting ? 'acting' : `t${i % 2}`}`} x={x1} y={y0} width={x2 - x1} height={laneH} rx={2}>
                          <title>{`${r.person.name}: ${fmtPrecise(r.from, r.fromPrecision)} – ${r.current ? 'in office' : fmtPrecise(r.to, r.toPrecision)}${r.acting ? ` (${r.acting})` : ''}`}</title>
                        </rect>
                        {x2 - x1 > surname.length * 6.2 + 8 && <text className="in" x={x1 + 4} y={y0 + laneH / 2 + 4} pointerEvents="none">{surname}</text>}
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div className="leadKey"><span><i style={{ background: 'var(--s2)' }} />in office now</span><span><i style={{ background: 'var(--s1)' }} /><i style={{ background: 'var(--s3)' }} />earlier terms (alternating)</span><span><i style={{ background: 'var(--s5)' }} />acting</span><span className="muted">Hover a bar for names and dates; the table below has them all.</span></div>
    </Card>
  );
}
