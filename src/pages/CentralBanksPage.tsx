// Central banks (function CBANK, page /cbank): every central bank the BIS tracks, with its policy
// rate, last move, whether it is hiking, holding or cutting, the real policy rate (the terminal's
// calculation), the next meeting from the calendar, and traders' bets on the next decision where
// the market is deep enough (the Fed, the Bank of England, the Bank of Japan; the ECB when it passes
// the floor). With ?bank=<entity id> (a country, the EU or a central bank): that bank first, in full.
// Data: GET /api/cbank and /api/cbank/for/:id (server/centralBanks.ts). On a phone the table keeps
// the bank and its rate and folds the rest under the bank's name (left out of exports).
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { useApp } from '../state';
import { Card, Loading, SourceRef, Unavailable } from '../components/common';
import { ago, fmtDate } from '../format';
import {
  BankLinks, BankTiles, CycleBadge, MarketBox, MoveText, RateChart, RefreshLine, bankLink, basisText, cycleSentence, fmtRate, fmtReal, monthsText, moveWhen, pctFmt, periodWords, readAt, signedBp,
  CYCLE_MARK, CYCLE_WORD, type BankRow, type Cycle,
} from './cbankBits';

type SortKey = 'size' | 'real-high' | 'real-low' | 'recent' | 'rate-high';
const SORTS: [SortKey, string][] = [['size', 'Largest economies first'], ['recent', 'Most recent move first'], ['real-high', 'Highest real rate first'], ['real-low', 'Lowest real rate first'], ['rate-high', 'Highest policy rate first']];
const CYCLES: Cycle[] = ['hiking', 'holding', 'cutting', 'nodata'];
const realOf = (b: BankRow) => (b.real.ok ? b.real.value : undefined);
const byNum = (get: (b: BankRow) => number | undefined, dir: 1 | -1) => (a: BankRow, b: BankRow) => {
  const x = get(a), y = get(b);
  if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
  return (y - x) * dir;
};
const SORT_FN: Record<SortKey, (a: BankRow, b: BankRow) => number> = {
  size: () => 0,
  'real-high': byNum(realOf, 1), 'real-low': byNum(realOf, -1), 'rate-high': byNum((b) => b.rate.value, 1),
  recent: (a, b) => (b.state?.lastMove?.date || '').localeCompare(a.state?.lastMove?.date || ''),
};
const matches = (b: BankRow, q: string) => {
  const t = q.trim().toLowerCase(); if (!t) return true;
  return [b.bank, b.place?.name || '', b.place?.iso3 || '', b.institution?.name || ''].some((s) => s.toLowerCase().includes(t));
};
const placeKey = (b: BankRow) => b.place?.id || b.area;

export function CentralBanksPage() {
  const [sp, setSp] = useSearchParams();
  const sel = (sp.get('bank') || '').trim();
  const { data, loading, error } = useApi<any>('/cbank', 600_000);
  const one = useApi<any>(sel ? `/cbank/for/${encodeURIComponent(sel)}` : null, 600_000);
  const { setMap, select } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [cycle, setCycle] = useState<Cycle | 'all'>('all');
  const [sort, setSort] = useState<SortKey>('size');
  const showOn = (fill: string) => { setMap({ fill }); select(null); nav('/'); };
  const banks: BankRow[] = data?.banks || [];
  const rows = useMemo(() => {
    const list = banks.filter((b) => (cycle === 'all' || (b.state?.cycle || 'nodata') === cycle) && matches(b, q));
    return sort === 'size' ? list : [...list].sort((a, b) => SORT_FN[sort](a, b) || a.bank.localeCompare(b.bank));
  }, [banks, cycle, q, sort]);
  const shownMarkets = banks.filter((b) => b.market?.shown);
  const kalshiRead = (area: string) => data?.markets?.series?.find((s: any) => s.area === area);
  const kalshiAt = (area: string) => kalshiRead(area)?.fetchedAt;
  const pick = (b: BankRow) => { setSp({ bank: placeKey(b) }); setTimeout(() => document.getElementById('bank')?.scrollIntoView({ behavior: 'smooth' }), 50); };

  if (loading && !data) return <div className="page"><Loading lines={10} /></div>;
  if (error && !data) return <div className="page"><Unavailable>Central-bank policy rates could not be loaded ({error.message}).</Unavailable></div>;
  const counts = data.counts as Record<Cycle, number>;
  return (
    <div className="page wide cbankPage">
      <div className="row wrap head">
        <h1>Central banks</h1>
        <button className="btn primary sm" onClick={() => showOn('rate-cycle')}><span aria-hidden>◎ </span>Rate cycle on the map</button>
        <button className="btn sm" onClick={() => showOn('real-rate')}><span aria-hidden>◎ </span>Real policy rate on the map</button>
      </div>
      <p className="small muted intro">
        The policy rate of every central bank the Bank for International Settlements (BIS) tracks, the last time each one moved it, and whether it is hiking, holding or cutting.
        The real rate is the policy rate minus the latest inflation: the terminal’s own calculation. Next meetings come from the terminal’s calendar; traders’ bets on the next decision are shown only where the market is deep enough.
        Type a country code and <strong>CBANK</strong> (for example <strong>GBR CBANK</strong>) to open its central bank.
      </p>

      {sel && <Selected sel={sel} one={one} clear={() => setSp({})} kalshiRead={kalshiRead} />}

      <Card title={`${banks.length} central banks: who is hiking, holding or cutting`} id="cbank-table">
        <div className="cbCounts" role="group" aria-label="Show banks by cycle">
          <button type="button" className={`btn sm ${cycle === 'all' ? 'primary' : ''}`} aria-pressed={cycle === 'all'} onClick={() => setCycle('all')}>All <span className="n">{banks.length}</span></button>
          {CYCLES.map((c) => (
            <button key={c} type="button" className={`btn sm ${cycle === c ? 'primary' : ''}`} aria-pressed={cycle === c} onClick={() => setCycle(cycle === c ? 'all' : c)}>
              <span aria-hidden>{CYCLE_MARK[c]}</span> {CYCLE_WORD[c]} <span className="n">{counts[c] || 0}</span>
            </button>
          ))}
        </div>
        <div className="cbFilters">
          <input type="search" className="input" placeholder="Find a bank or country…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a bank or country" />
          <label className="small">Order: <select className="input" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Order of the banks">{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr>
              <th>Central bank</th><th className="r">Policy rate</th><th className="wideOnly">Last move</th><th className="wideOnly">Six months</th><th className="r">Real rate</th><th className="wideOnly">Next meeting</th>
            </tr></thead>
            <tbody>{rows.map((b) => <BankLine key={b.area} b={b} onPick={() => pick(b)} />)}</tbody>
          </table>
        </div>
        {!rows.length && <Unavailable>No bank matches{q.trim() ? ` “${q.trim()}”` : ''}{cycle !== 'all' ? ` among those ${CYCLE_WORD[cycle].toLowerCase()}` : ''}.</Unavailable>}
        <p className="tiny muted cbNote"><strong>The rule.</strong> {data.rule}</p>
        <p className="tiny muted cbNote"><strong>Dates of moves.</strong> {data.moveDates}</p>
        <p className="tiny muted cbNote"><strong>Real rate.</strong> {data.realRule}</p>
        <RefreshLine r={data.refresh} full />
        <div className="cbFoot tiny muted">
          <span>Euro-area members share the ECB’s rate: the euro area is one row. The BIS also keeps old series for members from before they joined the euro; those are not listed.</span>
          <span><SourceRef id="bis-policy" /> · daily series {readAt(data.sources?.daily, 'the BIS')}{data.sources?.daily?.newest ? `, newest day ${fmtDate(data.sources.daily.newest)}` : ''}; latest readings {readAt(data.sources?.latest, 'the BIS')}</span>
          <span><SourceRef id="imf-cpi" /> · {readAt(data.sources?.imf, 'the IMF')}{data.sources?.imf?.newest ? `, newest month ${periodWords(data.sources.imf.newest)}` : ''}</span>
          <span><SourceRef id="bis-cpi" /> · {readAt(data.sources?.bis, 'the BIS')}{data.sources?.bis?.newest ? `, newest month ${periodWords(data.sources.bis.newest)}` : ''}</span>
        </div>
      </Card>

      <Card title="Traders’ bets on the next decision" id="cbank-markets">
        <p className="small" style={{ marginTop: 0 }}><strong>Traders’ bets, not a forecast.</strong> <span className="muted">{data.markets?.note} Shown only for markets with at least {Number(data.markets?.floor || 25000).toLocaleString()} contracts traded that settle on the bank’s next meeting in the calendar. Read for four banks: the Fed, the Bank of England, the Bank of Japan and the ECB. Kalshi lists markets on other central banks too; they are thinner and not read.</span></p>
        {data.markets?.loading ? <Loading lines={3} /> : !shownMarkets.length ? <Unavailable>No decision market passes the floor right now.</Unavailable> : (
          <div className="cbMarkets">{shownMarkets.map((b) => <MarketBox key={b.area} b={b} m={b.market as any} fetchedAt={kalshiAt(b.area)} stale={kalshiRead(b.area)?.stale} />)}</div>
        )}
        {data.markets?.hidden?.length > 0 && (
          <div className="cbHidden small">
            <strong>{data.markets.hidden.length} market{data.markets.hidden.length === 1 ? '' : 's'} hidden:</strong>
            <ul>{data.markets.hidden.map((h: any) => <li key={h.area}>{h.bank}: {h.why}{h.market?.url ? <> <a href={h.market.url} target="_blank" rel="noreferrer noopener">Kalshi ↗</a></> : null}</li>)}</ul>
          </div>
        )}
        {data.markets?.series?.some((s: any) => s.error) && <p className="tiny cbWarn"><span aria-hidden>⚠ </span>Not read: {data.markets.series.filter((s: any) => s.error).map((s: any) => `${s.bank} (${s.error})`).join('; ')}.</p>}
        <div className="cbFoot tiny muted"><span><SourceRef id="kalshi-cb" /></span></div>
      </Card>

      <Card title="Inflation targets" id="cbank-targets">
        <p className="small muted" style={{ margin: 0 }}>{data.targets}</p>
      </Card>
    </div>
  );
}

/** One row of the table; on a phone the folded columns go under the bank's name. */
function BankLine({ b, onPick }: { b: BankRow; onPick: () => void }) {
  const s = b.state; const c: Cycle = s?.cycle || 'nodata';
  const bet = b.market?.shown ? [...b.market.market.outcomes].sort((x, y) => (y.probability ?? -1) - (x.probability ?? -1))[0] : undefined;
  const next = b.next ? <>{fmtDate(b.next.start)}{b.next.gapWarning && <span className="cbWarn" title={b.next.gapWarning}> <span aria-hidden>⚠</span><span className="srOnly"> {b.next.gapWarning}</span></span>}</> : <span className="muted">not in the calendar</span>;
  return (
    <tr>
      <td>
        <div className="cbBankName">
          <a href={bankLink(placeKey(b))} onClick={(e) => { e.preventDefault(); onPick(); }}><strong>{b.place?.flag && <span aria-hidden>{b.place.flag} </span>}{b.bank}</strong></a>
          {b.place && <span className="tiny place">{b.place.name}</span>}
        </div>
        <div className="narrowOnly tiny cbFold" data-export="skip">
          <div><CycleBadge c={c} /> {s?.window ? <span className="muted">{s.window.netBp ? `${signedBp(s.window.netBp)} in six months` : 'no net change in six months'}</span> : null}</div>
          <div className="muted">Last move: {s?.lastMove ? <><MoveText bp={s.lastMove.bp} /> {moveWhen(s.lastMove)}</> : 'none in the series held'}</div>
          <div className="muted">Next meeting: {next}</div>
          {bet && <div className="cbBet">Traders’ bets: {bet.name} {pctFmt(bet.probability)}</div>}
        </div>
      </td>
      <td className="r num">{fmtRate(b.rate.value)}%<div className="tiny muted">{fmtDate(b.rate.date)}</div>{b.rate.stale && <div className="tiny cbWarn"><span aria-hidden>⚠ </span>not current</div>}</td>
      <td className="wideOnly">{s?.lastMove ? <><MoveText bp={s.lastMove.bp} /><div className="tiny muted">{moveWhen(s.lastMove)} · {monthsText(s.lastMove.monthsAgo)}</div></> : <span className="muted small">none since {s ? fmtDate(s.since) : '—'}</span>}</td>
      <td className="wideOnly"><CycleBadge c={c} title={s ? cycleSentence(s) : b.stateWhy} />{s?.window ? <div className="tiny muted">{s.window.netBp ? signedBp(s.window.netBp) : 'no net change'} since {fmtDate(s.window.from)}</div> : <div className="tiny muted">{s?.stale ? `last reading ${fmtDate(s.asOf)}` : b.stateWhy || ''}</div>}</td>
      <td className="r num">{b.real.ok ? <>{fmtReal(b.real.value)}<div className="tiny muted">inflation {b.real.inflation.value.toFixed(1)}% · {periodWords(b.real.inflation.period)}</div>{(b.real.inflation.fallback || (b.real.check && 'differs' in b.real.check && b.real.check.differs)) && <div className="tiny cbWarn" title={b.real.inflation.fallback || 'The IMF and BIS figures differ by more than half a point'}><span aria-hidden>⚠ </span>{b.real.inflation.fallback ? 'BIS figure' : 'IMF and BIS differ'}</div>}</> : <><span className="muted small" title={b.real.why}>not available</span>{b.real.short && <div className="tiny muted">{b.real.short}</div>}</>}</td>
      <td className="wideOnly">{next}{b.next && <div className="tiny muted">{basisText(b.next.basis)}</div>}{bet && <div className="tiny cbBet"><a href="#cbank-markets">Traders’ bets: {bet.name} {pctFmt(bet.probability)}</a></div>}</td>
    </tr>
  );
}

/** The bank the address names, in full: figures, its rate over time, its moves and its market. */
function Selected({ sel, one, clear, kalshiRead }: { sel: string; one: { data?: any; loading: boolean; error?: any }; clear: () => void; kalshiRead: (area: string) => { fetchedAt?: string; stale?: boolean } | undefined }) {
  const d = one.data; const b: BankRow | undefined = d?.bank;
  const close = <button className="btn ghost sm" onClick={clear} aria-label="Close this bank and show only the table">✕ Close</button>;
  if (one.loading && !d) return <Card title="Central bank" id="bank" actions={close}><Loading lines={5} /></Card>;
  // The server says why in words ("Apple Inc. is not a country or a central bank…", "Nothing in the terminal has the id…").
  if (one.error && !d) return <Card title="Central bank" id="bank" actions={close}><Unavailable>{one.error.message || `Nothing in the terminal matches “${sel}”.`}</Unavailable></Card>;
  if (!b) return <Card title={d?.place?.name || d?.institution?.name || 'Central bank'} id="bank" actions={close}><Unavailable>{d?.error || d?.note || 'The BIS publishes no policy-rate series for this one.'}</Unavailable></Card>;
  const moves = b.state?.moves || [];
  return (
    <Card title={<>{b.place?.flag && <span aria-hidden>{b.place.flag} </span>}{b.bank}{b.place ? ` · ${b.place.name}` : ''}</>} id="bank" actions={close} className="cbDetail">
      {d.note && <p className="small" style={{ marginTop: 0 }} role="note">{d.note}</p>}
      <BankTiles b={b} />
      {b.state && <>
        <h3>Policy rate since {fmtDate(b.state.since)}</h3>
        <RateChart b={b} />
        <div className="tiny muted">Daily values from the BIS, drawn as steps. {d.moveDates}</div>
      </>}
      {moves.length > 0 && (
        <details className="small" style={{ marginTop: 8 }}>
          <summary>All {moves.length} move{moves.length === 1 ? '' : 's'} since {fmtDate(b.state!.since)}</summary>
          <div style={{ overflowX: 'auto' }}>
            <table className="data">
              <thead><tr><th>Took effect</th><th className="r">Change</th><th className="r">From</th><th className="r">To</th></tr></thead>
              <tbody>{moves.map((m) => <tr key={m.date}><td className="tab">{moveWhen(m)}</td><td className="r"><MoveText bp={m.bp} /></td><td className="r num">{fmtRate(m.from)}%</td><td className="r num">{fmtRate(m.to)}%</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      )}
      {b.market?.shown ? <><h3>Traders’ bets on the next decision</h3><MarketBox b={b} m={b.market} fetchedAt={kalshiRead(b.area)?.fetchedAt} stale={kalshiRead(b.area)?.stale} /></>
        : b.market ? <p className="small muted">Traders’ bets: not shown. {b.market.why}</p> : null}
      <BankLinks b={b} />
      <p className="tiny muted" style={{ marginBottom: 0 }}>Next meeting from the terminal’s calendar{b.next ? ` (${basisText(b.next.basis)})` : ''}. <Link to="/calendar">All central-bank decisions in the calendar (CAL)</Link> · BIS daily series {readAt(d.sources?.daily, 'the BIS')}{d.markets?.loading ? ' · traders’ bets still loading' : ''}</p>
    </Card>
  );
}
