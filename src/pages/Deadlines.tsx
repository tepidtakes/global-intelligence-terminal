// Policy deadlines (DUE): the calendar filtered to the kind 'deadline' — EU sanctions regimes' expiry
// dates, the anniversaries of US national emergencies, UN Security Council mandates and sanctions
// renewals — for everyone or for one country or organisation (/calendar?view=due&place=…), with the
// rule behind each date, the act that sets it, the outcome once known, and what was read without a date.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { Card, Loading, SourceRef, Unavailable, localToday, useSources } from '../components/common';
import { AlertButton } from '../components/alertBits';
import { TYPE_ICON, ago } from '../format';
import { Importance } from './EconCalendar';
import { MeasureList } from './profile/EuRegimeLines';
import '../styles/deadlines.css';

const SRC: Record<string, { label: string; long: string; source: string }> = {
  eu: { label: 'EU', long: 'EU sanctions regimes (EU Sanctions Map)', source: 'EU Sanctions Map' },
  us: { label: 'US', long: 'US national emergencies (Federal Register)', source: 'Federal Register' },
  un: { label: 'UN', long: 'UN Security Council mandates and sanctions (UN Digital Library)', source: 'UN Digital Library' },
};
const RANGES: [string, string, number, number][] = [['quarter', 'Next 90 days', 0, 90], ['year', 'Next 12 months', 0, 365], ['all', 'All upcoming', 0, 3650], ['past', 'Past 45 days', -45, -1]];
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const longDay = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const monthOf = (d: string) => new Date(`${d.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const inDays = (today: string, d: string) => { const n = daysBetween(today, d); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n.toLocaleString()} days` : n === -1 ? 'yesterday' : `${(-n).toLocaleString()} days ago`; };
/** A time ahead: "in 40 min", "in 5 h", "in 2 d". */
const ahead = (s?: string) => { if (!s) return ''; const m = Math.max(0, Math.round((Date.parse(s) - Date.now()) / 60_000)); return m < 60 ? `in ${m} min` : m < 2880 ? `in ${Math.round(m / 60)} h` : `in ${Math.round(m / 1440)} d`; };

/** The source by its short name, linked; its full name and terms on hover (the footer gives them in full). */
function SourceShort({ id, label }: { id: string; label: string }) {
  const s = useSources()[id];
  return s?.url ? <a href={s.url} target="_blank" rel="noreferrer" title={`${s.publisher ? `${s.publisher} — ` : ''}${s.name}${s.license ? ` · ${s.license}` : ''}`}>{label}</a> : <>{label}</>;
}
/** What the date means, in the source's own terms. */
function ruleLine(e: any, today: string) {
  const d = e.deadline;
  if (d.src === 'eu') return <>Applies until <strong>{longDay(d.date)}</strong> unless renewed{d.adoptedBy && d.adoptedBy !== 'EU' ? <span className="muted"> · adopted by {d.adoptedBy}</span> : null}</>;
  if (d.src === 'us') return <>Ends on <strong>{longDay(d.date)}</strong>, its anniversary, unless the President continues it · the 90-day window for a continuation notice {d.windowOpens < today ? 'opened' : 'opens'} on {longDay(d.windowOpens)}</>;
  return <>Runs until <strong>{longDay(d.date)}</strong>{d.expected === 'end' ? ': the Council called this extension final' : ' unless the Security Council renews it'}</>;
}
function Outcome({ e, today }: { e: any; today: string }) {
  const d = e.deadline;
  if (e.result) return <div className="dueOutcome done"><span aria-hidden="true">✓</span> <strong>{e.result.headline}</strong>{e.result.readNote ? <span className="tiny muted"> · {e.result.readNote}</span> : null}{e.result.url ? <> · <a href={e.result.url} target="_blank" rel="noreferrer">source ↗</a></> : null}</div>;
  if (d.date < today) return <div className="dueOutcome open"><span aria-hidden="true">?</span> <strong>{d.src === 'us' ? 'No continuation notice read yet' : 'No new date read yet'}</strong><span className="tiny muted"> · the {d.src === 'eu' ? 'Sanctions Map still shows this date' : d.src === 'us' ? 'Federal Register has no notice for this anniversary' : 'library has no later resolution on it'} (read {d.readAt ? longDay(d.readAt) : '—'}). The terminal says “lapsed” only when the source does.</span></div>;
  return <div className="dueOutcome"><span className="muted">{d.expected === 'end' ? 'Expected: end' : 'Expected: renewal'} · {inDays(today, d.date)}</span></div>;
}
function DeadlineItem({ e, today }: { e: any; today: string }) {
  const d = e.deadline;
  return (
    <li className="dueItem">
      <div className="dueDate"><strong>{new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}</strong><span className="tiny muted">{inDays(today, d.date)}</span></div>
      <div className="dueMain">
        <div className="dueHead">
          <span className={`dueSrc ${d.src}`} title={SRC[d.src].long}>{SRC[d.src].label}</span>
          <Importance n={e.importance} why={e.importanceWhy} />
          <strong className="dueName">{d.name}</strong>
        </div>
        <div className="small">{ruleLine(e, today)}</div>
        {d.flags?.includes('far') && <div className="small dueFlag">To verify: more than 18 months ahead when read — EU regimes are usually renewed for 6 or 12 months; check the date against the Council decision.{d.verify ? ` ${d.verify}.` : ''}</div>}
        {d.flags?.includes('confirmed') && d.confirmed && <div className="small">{d.confirmed.text}.{d.confirmed.url ? <> <a href={d.confirmed.url} target="_blank" rel="noreferrer">The act ↗</a></> : null}</div>}
        {d.flags?.includes('date-differs') && <div className="small dueFlag">To verify: the Federal Register dates the declaring order differently from the notice.</div>}
        {d.flags?.includes('computed') && <div className="small dueFlag">To verify: the date is computed ({d.computed}); the title gives no end date.</div>}
        {d.measures?.length > 0 && <div className="tiny dueMeasures">Measures: <MeasureList list={d.measures} /></div>}
        <div className="tiny muted row wrap" style={{ gap: 6 }}>
          {e.places.filter((p: any) => p.id !== d.imposer).slice(0, 3).map((p: any) => <Link key={p.id} to={`/entity/${encodeURIComponent(p.id)}`}>{p.flag || TYPE_ICON[p.type]} {p.name}</Link>)}
          {d.act && (d.act.url ? <a href={d.act.url} target="_blank" rel="noreferrer">{d.act.label} ↗</a> : <span>{d.act.label}</span>)}
          {d.last?.date && (d.last.url ? <a href={d.last.url} target="_blank" rel="noreferrer">{d.last.label} {longDay(d.last.date)} ↗</a> : <span>{d.last.label} {longDay(d.last.date)}</span>)}
          <span>Source: <SourceShort id={e.sourceId} label={SRC[d.src].source} />, {d.stale && d.fetchedAt ? <span className="dueFlag">as read on {longDay(d.fetchedAt)} (could not be read since)</span> : <>read {d.readAt ? ago(d.readAt) : '—'}</>}</span>
        </div>
        <Outcome e={e} today={today} />
      </div>
    </li>
  );
}

export function DeadlinesView() {
  const [sp, setSp] = useSearchParams();
  const place = sp.get('place') || '';
  // One country's or organisation's deadlines are few: all upcoming ones by default; everyone's, the next 90 days.
  const [range, setRange] = useState(() => (place ? 'all' : 'quarter'));
  const [min, setMin] = useState(1);
  const [srcs, setSrcs] = useState<string[]>([]);
  const today = localToday();
  const r = RANGES.find((x) => x[0] === range)!;
  const from = addDays(today, r[2]), to = addDays(today, r[3]);
  const q = new URLSearchParams({ from, to, min: String(min), kinds: 'deadline', ...(place ? { place } : {}) });
  const { data, loading, error } = useApi<any>(`/calendar/econ?${q}`, 300_000);
  const status = useApi<any>(`/deadlines/status${place ? `?place=${encodeURIComponent(place)}` : ''}`, 300_000);
  const events = useMemo(() => (data?.events || []).filter((e: any) => e.deadline && e.start >= from && e.start <= to && (!srcs.length || srcs.includes(e.deadline.src)))
    .sort((a: any, b: any) => (range === 'past' ? b.start.localeCompare(a.start) : a.start.localeCompare(b.start)) || b.importance - a.importance), [data, from, to, srcs, range]);
  const months = useMemo(() => { const m = new Map<string, any[]>(); for (const e of events) { const k = e.start.slice(0, 7); (m.get(k) || m.set(k, []).get(k)!).push(e); } return [...m]; }, [events]);
  const places: any[] = status.data?.places || [];
  const placeName = places.find((p) => p.id === place)?.name || status.data?.place?.name;
  /** How many upcoming deadlines (any importance) the place chosen has; null for everyone's. */
  const upcoming: number | null = place ? places.find((p) => p.id === place)?.count || 0 : null;
  const sources: any[] = status.data?.sources || [];
  const noDeadline: any[] = (status.data?.noDeadline || []).filter((x: any) => !srcs.length || srcs.includes(x.src));
  const pending: any[] = (status.data?.pending || []).filter((x: any) => !srcs.length || srcs.includes(x.src));
  const neverRead = sources.length > 0 && sources.every((s) => !s.readAt);
  return (
    <div className="dueView">
      <p className="small muted dueLead">The dates on which policies lapse unless they are renewed: EU sanctions regimes, the US national emergencies behind most US sanctions, and UN Security Council mandates and sanctions. Graded 1–10 (hover a score for the reasons), with the outcome posted once the source shows it.</p>
      <div className="tfilters">
        <select className="input" style={{ maxWidth: 280 }} value={place} onChange={(e) => { setSp(e.target.value ? { view: 'due', place: e.target.value } : { view: 'due' }); setRange(e.target.value ? 'all' : 'quarter'); }} aria-label="Country or organisation">
          <option value="">🌐 All countries and organisations</option>
          {place && !places.some((p) => p.id === place) && <option value={place}>{placeName || 'This place'} (0)</option>}
          {places.map((p) => <option key={p.id} value={p.id}>{p.flag || TYPE_ICON[p.type] || ''} {p.name} ({p.count})</option>)}
        </select>
        <div className="seg" role="group" aria-label="Period">{RANGES.map(([k, l]) => <button key={k} className={range === k ? 'on' : ''} aria-pressed={range === k} onClick={() => setRange(k)}>{l}</button>)}</div>
        <select className="input" style={{ width: 210, maxWidth: '100%' }} value={min} onChange={(e) => setMin(Number(e.target.value))} aria-label="Minimum importance">
          {[1, 3, 5, 7].map((n) => <option key={n} value={n}>Importance {n}+{n === 1 ? ' (all)' : ''}</option>)}
        </select>
        <div className="chips" role="group" aria-label="Sources">
          {Object.entries(SRC).map(([k, v]) => <button key={k} className={`btn sm${srcs.includes(k) ? ' primary' : ''}`} aria-pressed={srcs.includes(k)} title={v.long} onClick={() => setSrcs(srcs.includes(k) ? srcs.filter((x) => x !== k) : [...srcs, k])}>{v.label}</button>)}
          {srcs.length > 0 && <button className="linkish small" onClick={() => setSrcs([])}>All sources</button>}
        </div>
        {place && <AlertButton entityId={place} name={placeName || 'this place'} type={place.split(':')[0]} />}
      </div>
      {place && <div className="small" style={{ marginBottom: 8 }}>Deadlines aimed at {placeName || 'this place'}, or set by it. <Link to="/calendar?view=due">All deadlines</Link></div>}
      {loading && !data ? <Loading lines={6} /> : error ? <Unavailable>{error.message}</Unavailable>
        : !events.length ? <Unavailable>{neverRead ? 'The deadline sources have not been read yet: the terminal reads the EU Sanctions Map, the Federal Register and the UN Digital Library a few minutes after it starts, then daily.' : <>No deadline{place ? ` for ${placeName || 'this place'}` : ''} {range === 'past' ? 'in the past 45 days' : `in this period`} at importance {min}+{srcs.length ? ` from ${srcs.map((s) => SRC[s].label).join(', ')}` : ''}.{range !== 'all' && (upcoming === null || upcoming > 0) ? <> <button className="linkish" onClick={() => setRange('all')}>Show all{upcoming ? ` ${upcoming}` : ''} upcoming</button></> : null}</>}</Unavailable>
        : months.map(([m, list]) => (
          <section key={m} className="dueMonth" aria-label={monthOf(m)}>
            <h3>{monthOf(m)} <span className="tiny muted">({list.length})</span></h3>
            <ul className="dueList">{list.map((e: any) => <DeadlineItem key={e.id} e={e} today={today} />)}</ul>
          </section>
        ))}
      {(pending.length > 0 || noDeadline.length > 0) && (
        <Card title="Read without a coming date" className="dueAside">
          {pending.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div className="lbl small muted">Dates that passed more than 45 days ago with no new date read yet</div>
              <ul className="dueSmallList">{pending.map((x) => <li key={`${x.item}:${x.date}`}><span className={`dueSrc ${x.src}`}>{SRC[x.src].label}</span> {x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.name}</a> : x.name} — {longDay(x.date)}: <span className="muted">{x.why.toLowerCase()}</span></li>)}</ul>
            </div>
          )}
          {(['eu', 'un', 'us'] as const).map((src) => { const list = noDeadline.filter((x) => x.src === src); if (!list.length) return null; return (
            <div key={src} style={{ marginBottom: 10 }}>
              <div className="lbl small muted">{src === 'eu' ? 'EU regimes with no EU expiry date' : src === 'un' ? 'UN resolutions with no date to read' : 'US emergencies not continued, as far as the notices read show'}</div>
              <ul className="dueSmallList">{list.map((x) => <li key={x.item}><span className={`dueSrc ${x.src}`}>{SRC[x.src].label}</span> {x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.name}</a> : x.name}{x.places?.length ? <span className="muted"> ({x.places.map((p: any) => p.name).join(', ')})</span> : null}: <span className="muted">{x.why}</span></li>)}</ul>
            </div>
          ); })}
        </Card>
      )}
      <div className="tiny muted dueFoot">
        {sources.map((s) => (
          <p key={s.src}><strong>{SRC[s.src].long}.</strong> {s.rule} <SourceRef id={s.sourceId} prefix="" />: {s.readAt ? <>read {ago(s.readAt)}{s.fetchedAt && s.stale ? <span className="dueFlag"> (older copy of {longDay(s.fetchedAt)})</span> : null}{s.newest ? `, newest item ${longDay(s.newest)}` : ''}</> : 'not read yet'}{s.nextAt ? `, next read ${ahead(s.nextAt)}` : ''}.{s.error ? <span className="dueFlag"> Last attempt failed: {s.error}.</span> : null}{s.src === 'us' ? ' A new emergency is read from the order or proclamation that declares it, within about a week or two of being signed (the Federal Register publishes it 4 to 9 days after).' : ''}{s.src === 'us' && s.noticeDays ? ` Notices read came ${s.noticeDays[0]} to ${s.noticeDays[1]} days before their anniversary.` : ''}{s.notes?.filter((n: string) => !/^The EU Sanctions Map is for information/.test(n)).map((n: string) => ` ${n}.`)}</p>
        ))}
        <p>{status.data?.disclaimer} A warning is recorded in the change feed seven days before each deadline (kind “Policy deadlines”), and the outcome after it; set an alert rule to receive them.</p>
      </div>
    </div>
  );
}
