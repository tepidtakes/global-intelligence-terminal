// Unrest and coups on a country profile (function COUP, section "unrest"): 24 months of the IMF's
// Reported Social Unrest Index with the months it flags as major unrest, and every coup attempt
// since 1950 from the Powell & Thyne list, successful and failed kept apart. Also the pieces the
// /unrest page shares: the outcome badge, the month labels, the small month bars and the notes that
// say what the index and the coup list measure.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '../../api';
import { useApp } from '../../state';
import { Card, Loading, SourceRef, Unavailable } from '../../components/common';
import { fmtWhen } from '../../map/pointText';
import '../../styles/unrest.css';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2026-08' → 'Aug 2026' (or 'August 2026'). */
export const monthLabel = (m?: string | null, full = false) => { if (!m) return '—'; const [y, mo] = m.split('-'); return `${(full ? MONTH_FULL : MON)[Number(mo) - 1] || mo} ${y}`; };
/** '2026-08-29' → '29 Aug 2026'; '2026-08' (day not recorded) → 'Aug 2026'. */
export const dateLabel = (d?: string | null) => { if (!d) return '—'; const [y, m, day] = d.split('-'); return day ? `${Number(day)} ${MON[Number(m) - 1]} ${y}` : `${MON[Number(m) - 1]} ${y}`; };
/** The index as the IMF scales it (100 = the country's usual level): whole numbers, one decimal below 10. */
export const fmtIndex = (v?: number | null) => (v == null ? '—' : v >= 10 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10));
/** How many times the country's usual level, in words: "about 3 times its usual level". */
export function timesUsual(v: number) {
  if (v === 0) return 'no unrest reported';
  const x = v / 100;
  if (x < 0.95) return 'below its usual level';
  if (x < 1.25) return 'about its usual level';
  return `about ${x >= 10 ? Math.round(x) : Math.round(x * 2) / 2} times its usual level`;
}
/** A flagged month, marked provisional when it is the country's newest month (the IMF's peak test
 *  needs the month after it, which is not published yet). */
export const flagLabel = (m: string, newest?: string) => `${monthLabel(m)}${m === newest ? ' (provisional)' : ''}`;
/** Two spellings of one country ("São Tomé and Príncipe", "Sao Tome and Principe") count as the same name. */
export const sameName = (a?: string, b?: string) => {
  const k = (s?: string) => (s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  return k(a) === k(b);
};

/** Whether a text names the country as a whole word ("Niger" is not "Nigeria"). */
export const namesCountry = (text: string, name: string) =>
  new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text);

export type Outcome = 'successful' | 'failed';
/** The outcome as a word with a mark, never a colour alone. */
export function OutcomeBadge({ o }: { o: Outcome }) {
  return o === 'successful'
    ? <span className="badge coupOut ok" title="The plotters held power for at least seven days (Powell & Thyne’s rule)"><span aria-hidden>●</span> Successful coup</span>
    : <span className="badge coupOut fail" title="The plotters did not hold power for seven days"><span aria-hidden>○</span> Failed attempt</span>;
}
/** "3 successful coups and 2 failed attempts": the two are never added together. */
export const coupCountText = (c: { successful: number; failed: number }) =>
  `${c.successful ? `${c.successful} successful coup${c.successful === 1 ? '' : 's'}` : 'no successful coup'} and ${c.failed ? `${c.failed} failed attempt${c.failed === 1 ? '' : 's'}` : 'no failed attempt'}`;

/** Under an attempt in a state that no longer exists (South Vietnam, the Soviet Union): that it was a
 *  former state, and the present-day country the list files it with, which is not where it happened. */
export function FormerNote({ f }: { f: { ended?: number; now?: { id?: string; name: string } } }) {
  return (
    <div className="tiny muted">
      former state{f.ended ? `, until ${f.ended}` : ''}{f.now && <>; the list files it with {f.now.id ? <Link to={`/entity/${encodeURIComponent(f.now.id)}#unrest`}>{f.now.name}</Link> : f.now.name}</>}
    </div>
  );
}

/** When a copy was retrieved; a stale copy says so in words, not only in colour. */
export const Retrieved = ({ at, stale, who }: { at?: string; stale?: boolean; who: string }) => (
  at ? <span className={`tiny ${stale ? 'issue warning' : 'muted'}`}>{stale ? <><span aria-hidden>⚠ </span>Showing the copy retrieved {fmtWhen(at)}: {who} has not answered since.</> : <>Retrieved {fmtWhen(at)}.</>}</span> : null
);

/** What the index is, in the words shown beside it everywhere. */
export function UnrestAbout({ lag, latest }: { lag?: number | null; latest?: string }) {
  return (
    <p className="tiny muted unrestAbout">
      <strong>What this measures:</strong> how many articles major English-language newspapers and broadcasters wrote about protests, riots and unrest in the country, relative to everything they publish (the IMF’s Reported Social Unrest Index, Barrett et al. 2022). Each country is scaled so that its own long-run average is 100 (since 1986 for most countries): 300 means three times its usual amount of unrest coverage. It counts reporting, not events: it rises with media attention and favours countries the English-language press covers, so a high figure means far above that country’s own usual coverage, not more unrest than elsewhere.
      {latest ? ` The newest month is ${monthLabel(latest, true)}${lag != null && lag > 0 ? `, ${lag} month${lag === 1 ? '' : 's'} before this one` : ''}: the IMF publishes each month about three months later.` : ' The IMF publishes each month about three months later.'}
      {' '}The IMF <strong>flags a month as major unrest</strong> (▲) when three things hold: the index is higher than in the month before and the month after; it is among the country’s highest 2% of months, or at least four standard deviations above its average (over all years or the last 20); and the month’s unrest articles come to more than a tenth of the country’s usual monthly coverage. The newest month has no month after it yet, so its flag can change when the next month is published.
    </p>
  );
}

/** What the coup list is, which version is shown and what its authors say about it. */
export function CoupAbout({ co, extra, showNote = true }: { co: any; extra?: React.ReactNode; showNote?: boolean }) {
  return (
    <div className="stack unrestFoot">
      <span className="tiny muted">Powell and Thyne define coups as “illegal and overt attempts by the military or other elites within the state apparatus to unseat the sitting executive”; an attempt counts as successful when the plotters hold power for at least seven days. Version {co.version || 'not stated'}, file <a href={co.fileUrl} target="_blank" rel="noreferrer">{co.file}</a>{co.fileDate ? ` of ${dateLabel(co.fileDate)}` : ''}, read from <a href={co.pageUrl} target="_blank" rel="noreferrer">the dataset page</a>. The authors revise their coding.{extra}</span>
      {showNote && co.pageNote && <span className="tiny muted">The authors’ note of {dateLabel(co.pageNote.date)}: “{co.pageNote.text}”</span>}
      {co.newerNotRead && <span className="tiny issue warning"><span aria-hidden>⚠ </span>A newer version{co.newerNotRead.date ? ` (${dateLabel(co.newerNotRead.date)})` : ''}, {co.newerNotRead.url ? <a href={co.newerNotRead.url} target="_blank" rel="noreferrer">{co.newerNotRead.file}</a> : co.newerNotRead.file}, was not read{co.newerNotRead.reason ? `: ${co.newerNotRead.reason}` : ''}. This list is the {co.fileDate ? dateLabel(co.fileDate) : 'older'} version.</span>}
      {co.skipped > 0 && <span className="tiny issue warning"><span aria-hidden>⚠ </span>{co.skipped} row{co.skipped === 1 ? '' : 's'} of the file could not be read and {co.skipped === 1 ? 'is' : 'are'} left out.</span>}
      <span><SourceRef id="powell-thyne-coups" /></span>
      <Retrieved at={co.fetchedAt} stale={co.stale} who="the dataset page" />
    </div>
  );
}

export interface MonthPoint { month: string; value: number | null; events: number | null }

/** Small month bars for a table row: decorative (the row states the figures), left out of exports.
 *  A month the IMF has not published is a gap, never a zero bar. */
export function MiniBars({ values, flagged, width = 96, height = 22 }: { values: (number | null)[]; flagged?: Set<number>; width?: number; height?: number }) {
  const max = Math.max(100, ...values.map((v) => v ?? 0));
  const w = width / Math.max(1, values.length);
  const h = (v: number) => Math.max(1, ((height - 2) * v) / max);
  return (
    <svg className="miniBars" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ width: '100%', maxWidth: width, height }} aria-hidden>
      <line x1={0} x2={width} y1={height - 1 - ((height - 2) * 100) / max} y2={height - 1 - ((height - 2) * 100) / max} className="urUsual" />
      {values.map((v, i) => (v == null ? null : (
        <rect key={i} x={i * w + 0.5} width={Math.max(1, w - 1)} y={height - 1 - h(v)} height={h(v)} className={flagged?.has(i) ? 'urFlag' : 'urBar'} />
      )))}
    </svg>
  );
}

/** The width an element is given, in pixels, so a chart can draw in pixels at any width. */
function useWidth<T extends Element>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((es) => { const cw = Math.round(es[0]?.contentRect.width || 0); if (cw > 0) setW(cw); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** 24 months as bars, the usual level (100) as a dashed line, flagged months marked ▲, months the IMF
 *  has not published marked × and said so. Hover for a month's figure; the same months are in the
 *  table under the chart. */
export function MonthBars({ months, name }: { months: MonthPoint[]; name: string }) {
  const [box, W] = useWidth<HTMLDivElement>(560);
  const [hover, setHover] = useState<number | null>(null);
  const H = 150, L = 42, R = 6, T = 16, B = 22;
  // The top of the scale: the next of 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 or 10 × a power of ten.
  const max = useMemo(() => { const m = Math.max(120, ...months.map((p) => p.value ?? 0)); const p10 = 10 ** Math.floor(Math.log10(m)); return p10 * [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * p10 >= m)!; }, [months]);
  const n = months.length; const slot = (W - L - R) / Math.max(1, n); const bw = Math.max(2, slot - (slot > 8 ? 3 : 1));
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const x = (i: number) => L + i * slot + (slot - bw) / 2;
  const step = W < 420 ? 8 : 6;
  const ticks = useMemo(() => {
    const t: number[] = []; for (let i = 0; i < n; i += step) t.push(i);
    if (n && t.at(-1) !== n - 1) { if (n - 1 - t.at(-1)! < step / 2) t.pop(); t.push(n - 1); }
    return t;
  }, [n, step]);
  const vals = months.filter((p) => p.value != null);
  const peak = vals.reduce<MonthPoint | null>((b, p) => (!b || p.value! >= b.value! ? p : b), null);
  const flagged = months.filter((p) => (p.events ?? 0) > 0);
  const missing = months.filter((p) => p.value == null);
  const last = [...months].reverse().find((p) => p.value != null);
  const aria = `Reported unrest in ${name}, ${monthLabel(months[0]?.month)} to ${monthLabel(months.at(-1)?.month)}: ${peak ? `highest ${fmtIndex(peak.value)} in ${monthLabel(peak.month)}` : 'no figures'}${last ? `, latest ${fmtIndex(last.value)} in ${monthLabel(last.month)}` : ''}; ${flagged.length ? `major unrest flagged in ${flagged.map((p) => monthLabel(p.month)).join(', ')}` : 'no month flagged as major unrest'}${missing.length ? `; ${missing.length} month${missing.length === 1 ? '' : 's'} not published` : ''}. 100 is the country’s usual level.`;
  const onMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(n - 1, Math.floor((ev.clientX - r.left - L) / slot))));
  };
  const h = hover != null ? months[hover] : null;
  return (
    <div className="unrestChart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={aria} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="urAxis" />
        <text x={L - 6} y={y(0) + 4} textAnchor="end" className="urTick">0</text>
        <text x={L - 6} y={y(max) + 4} textAnchor="end" className="urTick">{fmtIndex(max)}</text>
        <line x1={L} x2={W - R} y1={y(100)} y2={y(100)} className="urUsual" />
        {y(0) - y(100) >= 12 && y(100) - y(max) >= 12 && <text x={L - 6} y={y(100) + 4} textAnchor="end" className="urTick">100</text>}
        {months.map((p, i) => (p.value == null
          ? <text key={p.month} x={x(i) + bw / 2} y={y(0) - 3} textAnchor="middle" className="urGap">×</text>
          : <g key={p.month}>
              <rect x={x(i)} y={Math.min(y(p.value), y(0) - 1)} width={bw} height={Math.max(1, y(0) - y(p.value))} className={(p.events ?? 0) > 0 ? 'urFlag' : 'urBar'} opacity={hover != null && hover !== i ? 0.55 : 1} />
              {(p.events ?? 0) > 0 && <text x={x(i) + bw / 2} y={Math.max(T - 3, y(p.value) - 4)} textAnchor="middle" className="urFlagMark">▲</text>}
            </g>))}
        {ticks.map((i) => <text key={i} x={Math.min(W - R - 18, Math.max(L + 18, x(i) + bw / 2))} y={H - 6} textAnchor="middle" className="urTick">{monthLabel(months[i].month)}</text>)}
      </svg>
      {h && (
        <div className="tooltip" style={{ left: x(hover!) + bw / 2, top: 0, transform: hover! > n * 0.6 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)' }}>
          <div className="t">{monthLabel(h.month, true)}</div>
          <div className="small">{h.value == null ? 'Not published by the IMF' : <>Index <strong>{fmtIndex(h.value)}</strong> · {timesUsual(h.value)}</>}</div>
          {(h.events ?? 0) > 0 && <div className="small"><span aria-hidden>▲</span> Major unrest flagged{h.month === last?.month ? ' (provisional)' : ''}</div>}
        </div>
      )}
      <div className="row wrap tiny muted unrestKey">
        <span><span className="sw urBar" aria-hidden /> Index by month</span>
        <span><span className="sw urFlag" aria-hidden /> ▲ Flagged as major unrest</span>
        <span><span className="swLine" aria-hidden /> 100 = {name}’s long-run average</span>
        {missing.length > 0 && <span>× not published</span>}
      </div>
    </div>
  );
}

/** The same months as a table, for reading and for the export. */
function MonthTable({ months }: { months: MonthPoint[] }) {
  return (
    <details className="unrestMonths">
      <summary className="small">Show the {months.length} months as a table</summary>
      <table className="data">
        <thead><tr><th>Month</th><th className="r">Index (100 = usual)</th><th>Major unrest</th></tr></thead>
        <tbody>{[...months].reverse().map((p) => (
          <tr key={p.month}><td className="tab">{monthLabel(p.month)}</td><td className="r num">{p.value == null ? <span className="muted">not published</span> : fmtIndex(p.value)}</td>
            <td className="small">{p.events == null ? <span className="muted">not coded</span> : p.events > 0 ? <><span aria-hidden>▲ </span>flagged{p.events > 1 ? ` (${p.events} events)` : ''}</> : 'no'}</td></tr>
        ))}</tbody>
      </table>
    </details>
  );
}

/** A country's (or a former state's) attempts: the date and the outcome, newest first. */
function CoupDates({ rows }: { rows: any[] }) {
  return (
    <table className="data">
      <thead><tr><th>Date</th><th>Outcome</th></tr></thead>
      <tbody>{rows.map((r: any) => (
        <tr key={`${r.date}-${r.outcome}`}>
          <td className="tab">{dateLabel(r.date)}{r.precision === 'month' && <div className="tiny muted">day not recorded</div>}</td>
          <td><OutcomeBadge o={r.outcome} /></td>
        </tr>
      ))}</tbody>
    </table>
  );
}

export function UnrestSection({ iso3, name }: { iso3: string; name: string }) {
  const { data, loading, error } = useApi<any>(`/unrest/country/${encodeURIComponent(iso3)}`, 3600_000);
  const { setMap, select } = useApp();
  const nav = useNavigate();
  const showOn = (fill: string) => { setMap({ fill }); select(`country:${iso3}`, { fly: true }); nav('/'); };
  const rs = data?.rsui; const co = data?.coups;
  return (
    <Card title="Unrest and coups" id="unrest" actions={<div className="row wrap" style={{ gap: 6 }}>
      <button className="btn sm" onClick={() => showOn('unrest')}>Unrest map</button>
      <button className="btn sm" onClick={() => showOn('coups:1950')}>Coup map</button>
    </div>}>
      {loading && !data ? <Loading lines={5} /> : error && !data ? <Unavailable>Unrest and coups could not be loaded ({error.message}).</Unavailable> : (
        <div className="unrestGrid">
          <section aria-labelledby={`unrest-rs-${iso3}`}>
            <h3 id={`unrest-rs-${iso3}`}>Press reports of unrest, last 24 months</h3>
            {!rs?.ok ? <Unavailable>{rs?.reason || 'The IMF’s unrest index is not available.'}</Unavailable>
              : !rs.covered ? <p className="small muted">The IMF’s Reported Social Unrest Index covers {rs.countryCount} countries; {name} is not one of them.</p>
              : <>
                <p className="small" style={{ margin: '4px 0 6px' }}>
                  {rs.latest ? <>Latest: <strong>{fmtIndex(rs.latest.value)}</strong> in {monthLabel(rs.latest.month, true)} ({timesUsual(rs.latest.value)}){rs.behind > 0 && <span className="issue warning"> · not yet published for {monthLabel(rs.latestMonth, true)}</span>}.</> : 'No month published.'}
                  {rs.peak && <> Highest of the last 12 months: <strong>{fmtIndex(rs.peak.value)}</strong> in {monthLabel(rs.peak.month)}.</>}
                  {' '}{rs.flagged.length ? <><span aria-hidden>▲ </span>Major unrest flagged in {rs.flagged.map((f: any) => `${monthLabel(f.month)}${f.provisional ? ' (provisional)' : ''}`).join(', ')}.</> : 'No month flagged as major unrest in the last 12.'}
                </p>
                <MonthBars months={rs.months} name={name} />
                {rs.note && <div className="tiny issue warning" style={{ marginTop: 4 }}><span aria-hidden>⚠ </span>{rs.note}</div>}
                <MonthTable months={rs.months} />
                <UnrestAbout lag={rs.lagMonths} latest={rs.latestMonth} />
              </>}
            {rs?.ok && <div className="stack unrestFoot"><span><SourceRef id="imf-rsui" /></span><Retrieved at={rs.fetchedAt} stale={rs.stale} who="the IMF" /></div>}
          </section>
          <section aria-labelledby={`unrest-co-${iso3}`}>
            <h3 id={`unrest-co-${iso3}`}>Coups and coup attempts since {co?.from || 1950}</h3>
            {!co?.ok ? <Unavailable>{co?.reason || 'The coup list is not available.'}</Unavailable>
              : !co.covered ? <p className="small muted">Powell & Thyne list attempts in independent states; {name} is not one of the states they cover.</p>
              : !co.rows.length && !co.former?.length ? <p className="small">No coup attempt in {name} is recorded since {co.from} (Powell & Thyne, version {co.version || 'not stated'}).</p>
              : <>
                {co.rows.length
                  ? <><p className="small" style={{ margin: '4px 0 6px' }}>{name}: <strong>{coupCountText(co.counts)}</strong> since {co.from}.</p><CoupDates rows={co.rows} /></>
                  : <p className="small" style={{ margin: '4px 0 6px' }}>No coup attempt in {name} itself is recorded since {co.from}.</p>}
                {(co.former || []).map((st: any) => (
                  <div key={st.name} className="unrestFormer">
                    <p className="small" style={{ margin: '10px 0 6px' }}><strong>{st.name}</strong>, a former state{st.ended ? ` (until ${st.ended})` : ''} that the list files with {name}, counted apart from {name}’s own: {coupCountText(st.counts)}.</p>
                    <CoupDates rows={st.rows} />
                  </div>
                ))}
              </>}
            {co?.ok && <CoupAbout co={co} showNote={!!co.pageNote && namesCountry(co.pageNote.text, name)} />}
          </section>
        </div>
      )}
    </Card>
  );
}
