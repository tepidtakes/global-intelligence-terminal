// Pieces the central-bank page (CBANK) and a central bank's own profile share: the cycle badge, one
// bank's figures as tiles, its rate over time, and a decision market in Kalshi's own words. Data:
// GET /api/cbank and /api/cbank/for/:id (server/centralBanks.ts). Every figure carries its date and
// source; the real rate is labelled as the terminal's calculation.
import { Link } from 'react-router-dom';
import { SourceRef } from '../components/common';
import { LineChart } from '../components/Charts';
import { ProbBar } from './profile/ElectionSection';
import { ago, compact, fmtDate } from '../format';
import '../styles/cbank.css';

export type Cycle = 'hiking' | 'holding' | 'cutting' | 'nodata';
export const CYCLE_WORD: Record<Cycle, string> = { hiking: 'Hiking', holding: 'Holding', cutting: 'Cutting', nodata: 'No current reading' };
export const CYCLE_MARK: Record<Cycle, string> = { hiking: '▲', holding: '=', cutting: '▼', nodata: '–' };
export interface Move { date: string; bp: number; from: number; to: number; after?: string }
export interface BankState {
  asOf: string; value: number; stale: boolean; cycle: Cycle; why: string;
  window?: { from: string; to: string; startRate: number; netBp: number; moves: number };
  lastMove?: Move & { monthsAgo: number; daysAgo: number }; moves: Move[]; gaps: { from: string; to: string; days: number }[]; since: string;
}
export interface Inflation { value: number; period: string; frequency: 'monthly' | 'quarterly'; index: 'CPI' | 'HICP'; sourceId: string; fallback?: string }
export type CrossCheck = { bis: number; imf: number; period: string; diff: number; differs: boolean } | { missing: string };
export type RealRate = { ok: true; value: number; policy: { value: number; date: string }; inflation: Inflation; check?: CrossCheck } | { ok: false; why: string; short?: string };
export interface Outcome { name: string; probability?: number; bid?: number; ask?: number; last?: number; volume?: number }
export interface DecisionMarket { series: string; event: string; title: string; meeting?: string; settles?: string; outcomes: Outcome[]; volume: number; url: string }
export type MarketView = { shown: true; market: DecisionMarket; meetingMatch: { hours: number; meeting: string } | null }
  | { shown: false; reason: 'thin' | 'meeting' | 'none'; why: string; market?: Omit<DecisionMarket, 'outcomes' | 'series'> };
export interface Meeting { id: string; title: string; start: string; basis: string; basisNote?: string; url?: string; sourceId: string; timeLabel?: string; note?: string; gapWarning?: string }
export interface BankRow {
  area: string; bank: string; basis?: string; place?: { id: string; name: string; flag?: string; iso3?: string }; institution?: { id: string; name: string };
  iso3s: string[]; rate: { value: number; date: string; stale: boolean }; state?: BankState; stateWhy?: string; real: RealRate;
  next?: Meeting; nextWhy?: string; scheduleUrl?: string; market?: MarketView; share?: number;
}

/** A rate as the BIS gives it: two decimals, three where it has three (3.875%). */
export const fmtRate = (v: number) => { const s = v.toFixed(3); return s.endsWith('0') ? v.toFixed(2) : s; };
export const signedBp = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} bp`;
/** A real rate: points above or below inflation, with its sign. */
export const fmtReal = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtRate(Math.abs(v))} pt`;
export const periodWords = (p: string) => { const q = /^(\d{4})-Q([1-4])$/.exec(p); if (q) return `Q${q[2]} ${q[1]}`; const d = new Date(`${p}-15T12:00:00Z`); return isNaN(+d) ? p : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' }); };
export const pctFmt = (p?: number) => (p == null ? '—' : p >= 0.995 ? '>99%' : p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`);
export const monthsText = (n: number) => (n === 0 ? 'this month' : n === 1 ? '1 month ago' : `${n} months ago`);
export const bankLink = (placeOrId: string) => `/cbank?bank=${encodeURIComponent(placeOrId)}`;
const BASIS: Record<string, string> = {
  'official-live': 'official, read from the bank’s schedule', 'official-curated': 'official schedule, checked by hand', 'official-page': 'from the bank’s schedule page',
  'page-unconfirmed': 'unconfirmed: read from the bank’s page with nothing to check it against', 'official-rule': 'by the bank’s published rule', 'to-verify': 'to verify: the bank’s page lists another date',
};
export const basisText = (b: string) => BASIS[b] || b;
/** The decision's time on the reader's clock (as the calendar shows it), then the bank's own time in
 *  brackets: the two can fall on different days (the Bank of Japan's 18 December midday in Tokyo is
 *  17 December in the Americas), so the bank's label is never put next to the reader's date alone. */
export const meetingTime = (m: Meeting) => new Date(m.start).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export const meetingWhen = (m: Meeting) => `${fmtDate(m.start)}, ${meetingTime(m)} your time${m.timeLabel ? ` (${m.timeLabel})` : ''}`;

export function CycleBadge({ c, title }: { c: Cycle; title?: string }) {
  return <span className={`badge cbCycle ${c}`} title={title}><span aria-hidden>{CYCLE_MARK[c]} </span>{CYCLE_WORD[c]}</span>;
}
/** A move with its sign and an arrow (never colour alone). */
export function MoveText({ bp }: { bp: number }) {
  return <span className={`cbMove num ${bp > 0 ? 'cbUp' : 'cbDown'}`}><span className="mk" aria-hidden>{bp > 0 ? '▲' : '▼'} </span>{signedBp(bp)}</span>;
}
/** The cycle in a sentence, from the numbers. */
export function cycleSentence(s: BankState) {
  if (!s.window) return s.why;
  const w = s.window;
  if (s.cycle === 'holding') return `${fmtRate(s.value)}% on ${fmtDate(s.asOf)}, the same as on ${fmtDate(w.from)}${w.moves ? ` (it moved ${w.moves} time${w.moves === 1 ? '' : 's'} in between)` : ''}.`;
  return `${signedBp(w.netBp)} in six months: ${fmtRate(w.startRate)}% on ${fmtDate(w.from)}, ${fmtRate(s.value)}% on ${fmtDate(s.asOf)}${w.moves ? ` (${w.moves} move${w.moves === 1 ? '' : 's'})` : ''}.`;
}
/** When the change happened, as precisely as the BIS series allows. */
export const moveWhen = (m: Move) => (m.after ? `between ${fmtDate(m.after)} and ${fmtDate(m.date)}` : fmtDate(m.date));

/** The real rate's two inputs and the cross-check, in words. */
export function RealDetail({ r, euro }: { r: RealRate; euro?: boolean }) {
  if (!r.ok) return <span className="muted">{r.why}</span>;
  const i = r.inflation; const c = r.check;
  return (
    <>
      {fmtRate(r.policy.value)}% ({fmtDate(r.policy.date)}) minus inflation {i.value.toFixed(1)}% ({periodWords(i.period)}, {i.sourceId === 'imf-cpi' ? 'IMF' : 'BIS'}{i.index === 'HICP' ? ', HICP' : ''}{i.frequency === 'quarterly' ? ', quarterly' : ''}{euro ? ', euro area' : ''}).
      {i.fallback && <> <span className="cbWarn"><span aria-hidden>⚠ </span>{i.fallback}</span></>}
      {c && 'differs' in c && (c.differs
        ? <> <span className="cbWarn"><span aria-hidden>⚠ </span>The BIS gives {c.bis.toFixed(1)}% for {periodWords(c.period)}, {Math.abs(c.diff).toFixed(1)} points from the IMF’s.</span></>
        : <> The BIS gives {c.bis.toFixed(1)}% for {periodWords(c.period)}: within half a point.</>)}
      {c && 'missing' in c && <> <span className="muted">{c.missing}</span></>}
    </>
  );
}

/** One bank's figures as tiles: rate, cycle, last move, real rate, next meeting. */
export function BankTiles({ b }: { b: BankRow }) {
  const s = b.state; const euro = b.area === 'XM';
  return (
    <div className="cbTiles">
      <div className="cbTile">
        <div className="lbl">Policy rate</div>
        <div className="val">{fmtRate(b.rate.value)}%</div>
        <div className="sub">as of {fmtDate(b.rate.date)}{b.rate.stale && <span className="cbWarn"> · <span aria-hidden>⚠ </span>no newer reading from the BIS</span>}</div>
        {b.basis && <div className="sub">What it is (the BIS’s words): {b.basis}</div>}
      </div>
      <div className="cbTile">
        <div className="lbl">Cycle over six months</div>
        <div className="val"><CycleBadge c={s?.cycle || 'nodata'} /></div>
        <div className="sub">{s ? cycleSentence(s) : b.stateWhy}</div>
        {s?.gaps.length ? <div className="sub cbWarn"><span aria-hidden>⚠ </span>The BIS has no values from {s.gaps.map((g) => `${fmtDate(g.from)} to ${fmtDate(g.to)}`).join(' and ')}.</div> : null}
      </div>
      <div className="cbTile">
        <div className="lbl">Last move</div>
        {s?.lastMove ? <>
          <div className="val"><MoveText bp={s.lastMove.bp} /></div>
          <div className="sub">{fmtRate(s.lastMove.from)}% to {fmtRate(s.lastMove.to)}%, took effect {moveWhen(s.lastMove)} · {monthsText(s.lastMove.monthsAgo)}</div>
        </> : <><div className="val muted">none</div><div className="sub">{s ? `No change since ${fmtDate(s.since)}, the start of the series the terminal holds.` : b.stateWhy}</div></>}
      </div>
      <div className="cbTile">
        <div className="lbl">Real policy rate</div>
        <div className="val">{b.real.ok ? fmtReal(b.real.value) : <span className="muted">not available</span>}</div>
        <div className="sub"><RealDetail r={b.real} euro={euro} /></div>
        <div className="sub">The terminal’s calculation; backward-looking.</div>
      </div>
      <div className="cbTile">
        <div className="lbl">Next meeting</div>
        {b.next ? <>
          <div className="val" style={{ fontSize: 17 }}>{fmtDate(b.next.start)}</div>
          <div className="sub">{meetingTime(b.next)} your time{b.next.timeLabel ? ` (${b.next.timeLabel})` : ''} · {basisText(b.next.basis)}{b.next.url ? <> · <a href={b.next.url} target="_blank" rel="noreferrer">bank’s page ↗</a></> : null}</div>
          {b.next.gapWarning && <div className="sub cbWarn"><span aria-hidden>⚠ </span>{b.next.gapWarning}</div>}
        </> : <><div className="val muted" style={{ fontSize: 15 }}>not in the calendar</div><div className="sub">{b.nextWhy}{b.scheduleUrl ? <> <a href={b.scheduleUrl} target="_blank" rel="noreferrer">Bank’s schedule ↗</a></> : null}</div></>}
      </div>
    </div>
  );
}

/** The rate day by day as steps, from the start of the series the terminal holds to its latest reading. */
export function RateChart({ b }: { b: BankRow }) {
  const s = b.state; if (!s) return null;
  const moves = [...s.moves].reverse();
  const first = moves[0]?.from ?? s.value;
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const rateAt = (d: string) => { let v = first; for (const m of moves) { if (m.date > d) break; v = m.to; } return v; };
  // The first of every month as well as each step, so the axis labels (picked by position among the
  // points) fall at even intervals of time instead of bunching where the rate moved.
  const xs = new Set<string>([s.since, s.asOf]);
  for (let d = `${s.since.slice(0, 7)}-01`; d <= s.asOf; d = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 1)).toISOString().slice(0, 10)) if (d > s.since) xs.add(d);
  for (const m of moves) { xs.add(m.date); xs.add(day(Date.parse(m.date) - 86400_000)); }
  const pts = [...xs].filter((d) => d >= s.since && d <= s.asOf).sort().map((d) => ({ x: Date.parse(d), y: rateAt(d), xLabel: fmtDate(d) }));
  return <div className="cbChart"><LineChart ariaLabel={`${b.bank}: policy rate from ${fmtDate(s.since)} to ${fmtDate(s.asOf)}`} height={170} series={[{ label: 'Policy rate', color: 'var(--s5)', points: pts }]} yFormat={(v) => `${v.toFixed(2)}%`} baseline={0} /></div>;
}

/** The terminal's own check of the sources: how often, the last one (and whether every source
 *  answered), the next. From the background job (server/centralBanks.ts, cbankRefresh). */
export interface Refresh { lastRunAt?: string; lastSuccessAt?: string; lastNewAt?: string; nextAt?: string; fresh?: boolean; error?: string; everyHours?: number; rhythm?: string }
export function RefreshLine({ r, full }: { r?: Refresh; full?: boolean }) {
  if (!r) return null;
  const last = r.lastRunAt
    ? <>Last check {ago(r.lastRunAt)} ({fmtDate(r.lastRunAt, true)}){r.fresh === false
      ? <span className="cbWarn">: <span aria-hidden>⚠ </span>not every source answered{r.lastSuccessAt ? ` (last complete check ${fmtDate(r.lastSuccessAt, true)})` : ''}, so the last copies are in use, each with its date; it tries again within minutes</span>
      : ': every source answered'}.</>
    : <>Not checked yet since the server started.</>;
  return (
    <p className="tiny muted cbNote" title={r.fresh === false ? r.error : undefined}>
      <strong>Kept current by itself.</strong> {full ? r.rhythm : `The terminal checks the sources every ${r.everyHours ?? 3} hours, with nobody looking.`} {last}{r.nextAt ? <> Next check {fmtDate(r.nextAt, true)}.</> : null}
    </p>
  );
}
/** When a copy was read, and that it is an older one when the source did not answer. */
export const readAt = (src?: { fetchedAt?: string; stale?: boolean; error?: string; failure?: string }, who = 'the source') =>
  !src ? '' : src.fetchedAt ? `retrieved ${ago(src.fetchedAt)} (${fmtDate(src.fetchedAt, true)})${src.stale ? `: an older copy, ${src.failure ? `the last check failed (${src.failure})` : `${who} did not answer the last check`}` : ''}` : `not loaded${src.error ? ` (${src.error})` : ''}`;

/** A decision market: the meeting it settles on, each outcome in the market's words, volume and time read. */
export function MarketBox({ b, m, fetchedAt, stale }: { b: BankRow; m: Extract<MarketView, { shown: true }>; fetchedAt?: string; stale?: boolean }) {
  const k = m.market;
  return (
    <div className="cbMarket">
      <div className="hd">
        <strong>{b.bank}</strong>
        <a className="small" href={k.url} target="_blank" rel="noreferrer noopener">{k.title} ↗</a>
      </div>
      <div className="tiny muted" style={{ margin: '2px 0 6px' }}>
        The meeting, in Kalshi’s words: “{k.meeting || k.title}”. {b.next ? <>The bank’s next meeting in the calendar: {meetingWhen(b.next)}{m.meetingMatch ? ', the same meeting.' : '.'}</> : 'The calendar has no next meeting for this bank to compare with.'}
      </div>
      <div role="list" aria-label={`${k.title}: price of each outcome`}>
        {k.outcomes.map((o) => (
          <div key={o.name} className="cbOutcome" role="listitem">
            <span className="nm">{o.name}</span>
            {o.probability != null ? <ProbBar p={o.probability} /> : <span />}
            <span className="num"><strong>{pctFmt(o.probability)}</strong></span>
          </div>
        ))}
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>{compact(k.volume)} contracts traded (each pays $1) · read {fetchedAt ? ago(fetchedAt) : 'just now'}{fetchedAt ? ` (${fmtDate(fetchedAt, true)})` : ''}{stale && <span className="cbWarn"> · <span aria-hidden>⚠ </span>an older copy: the last read of Kalshi failed</span>}</div>
      <div className="tiny" style={{ marginTop: 2 }}><strong>Traders’ bets, not a forecast.</strong></div>
    </div>
  );
}

/** Links from a bank to the rest of the terminal. */
export function BankLinks({ b }: { b: BankRow }) {
  const place = b.place;
  // The euro area's row links to the European Union's profile and calendar: say whose they are.
  const placeName = place?.id === 'igo:eu' ? 'European Union' : place?.name;
  return (
    <div className="row wrap links small">
      {b.institution && <Link to={`/entity/${encodeURIComponent(b.institution.id)}`}>{b.institution.name}: profile</Link>}
      {place && <Link to={`/entity/${encodeURIComponent(place.id)}${place.iso3 ? '#yields' : ''}`}>{placeName}: {place.iso3 ? 'rates and yields (RATES)' : 'profile'}</Link>}
      {place && <Link to={`/calendar?place=${encodeURIComponent(place.id)}`}>{placeName}: calendar (CAL)</Link>}
      <span><SourceRef id="bis-policy" /></span>
    </div>
  );
}
