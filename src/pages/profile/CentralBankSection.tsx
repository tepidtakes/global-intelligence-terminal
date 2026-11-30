// A central bank's own profile (an institution linked to a country or the euro area by
// `central_bank_of`): its policy rate, cycle, last move, real rate and next meeting, with traders'
// bets when its decision market is deep enough. A profile of an institution that is not a central
// bank shows nothing. Data: GET /api/cbank/for/:id (server/centralBanks.ts); the page is CBANK.
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { Card, Loading, Unavailable } from '../../components/common';
import { BankLinks, BankTiles, MarketBox, RefreshLine, bankLink, readAt, type BankRow } from '../cbankBits';

export function CentralBankSection({ id }: { id: string }) {
  const { data, loading, error } = useApi<any>(`/cbank/for/${encodeURIComponent(id)}`, 600_000);
  if (data?.notCentralBank || error?.status === 404) return null;
  const title = 'Policy rate and next meeting';
  const more = <Link className="tiny" to={bankLink(id)}>All central banks (CBANK) →</Link>;
  if (loading && !data) return <Card title={title} id="central-bank"><Loading lines={4} /></Card>;
  if (error && !data) return <Card title={title} id="central-bank"><Unavailable>Policy rates could not be loaded ({error.message}).</Unavailable></Card>;
  const b: BankRow | undefined = data.bank;
  const kalshi = b && data.markets?.series?.find((s: any) => s.area === b.area);
  if (!b) return <Card title={title} id="central-bank" actions={more}><Unavailable>{data.note || 'The BIS publishes no policy-rate series for this bank.'}</Unavailable></Card>;
  return (
    <Card title={`${title}: ${b.bank}`} id="central-bank" actions={more}>
      {data.note && <p className="small" style={{ marginTop: 0 }} role="note">{data.note}</p>}
      <BankTiles b={b} />
      {b.market?.shown && <MarketBox b={b} m={b.market} fetchedAt={kalshi?.fetchedAt} stale={kalshi?.stale} />}
      {b.market && !b.market.shown && <p className="tiny muted">Traders’ bets: not shown. {b.market.why}</p>}
      <BankLinks b={b} />
      <p className="tiny muted" style={{ marginBottom: 0 }}>Rates and moves from the BIS (daily series {readAt(data.sources?.daily, 'the BIS')}), inflation from the IMF (the BIS as a cross-check), the next meeting from the terminal’s calendar.</p>
      <RefreshLine r={data.refresh} />
    </Card>
  );
}
