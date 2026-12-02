// Pieces the shipping page (LANE) and the profile's "Ports and shipping" card share: numbers written
// the same way as on the server, a change that carries an arrow and a sign as well as its colour, the
// citation PortWatch asks for, and one line per event of PortWatch's disruption register.
import { fmtDate } from '../format';
import { fmtPct, portsText } from '../../shared/shipping';
import '../styles/shipping.css';

export { DASH, fmtShips, fmtPct, fmtTonnes, portsText } from '../../shared/shipping';

/** A change on a year earlier: ▲ or ▼, a sign, and the rise/fall colours of the appearance settings.
 *  Screen readers also hear what it is against, unless the words beside it already say so (`sr={false}`). */
export function ChangeText({ pct, against = 'a year earlier', none = 'no comparison', sr = true }: { pct: number | null | undefined; against?: string; none?: string; sr?: boolean }) {
  if (pct == null || !Number.isFinite(pct)) return <span className="muted">{none}</span>;
  const text = fmtPct(pct); const flat = text === '0%';
  return (
    <span className={`num shipChg ${flat ? '' : pct > 0 ? 'chgUp' : 'chgDown'}`} title={`${text} on ${against}`}>
      <span aria-hidden>{flat ? '▬' : pct > 0 ? '▲' : '▼'}</span> {text}{sr && <span className="srOnly"> on {against}</span>}
    </span>
  );
}

/** The words PortWatch asks every use of its data to carry. */
export function Citation({ text }: { text: string }) {
  return <div className="tiny shipCite">{text}</div>;
}

export interface RegisterEvent {
  id: string; type: string; typeLabel: string; name: string; title: string; alert: string; alertLabel: string;
  from: string | null; to: string | null; noEnd: boolean; where: string | null; severity: string | null;
  affected: string[]; nAffected: number | null; chokepoints: string[]; url?: string; edited: string | null;
  ports: { id: string; name: string; iso3: string | null }[];
}

/** The alert level as a word with a small square in GDACS's colour: the word carries the meaning. */
export function AlertLevel({ e }: { e: RegisterEvent }) {
  const cls = e.alert === 'RED' ? 'red' : e.alert === 'ORANGE' ? 'orange' : e.alert === 'GREEN' ? 'green' : '';
  return <span className={`shipAlert ${cls}`}><span className="sq" aria-hidden />{e.alertLabel} alert</span>;
}
export const eventDates = (e: RegisterEvent) => `${e.from ? fmtDate(e.from) : 'date not given'}${e.noEnd ? ' – no end date given' : e.to && e.to !== e.from ? ` – ${fmtDate(e.to)}` : ''}`;
/** One event as the register gives it: name, title, type, alert level and dates, with its page. */
export function RegisterLine({ e, iso3 }: { e: RegisterEvent; iso3?: string }) {
  return (
    <div className="shipEvent small">
      <strong>{e.name}</strong>{e.title !== e.name && <> · {e.title}</>} · {e.typeLabel} · <AlertLevel e={e} /> · {eventDates(e)}{portsText(e, 4, iso3) && <> · at {portsText(e, 4, iso3)}</>}
      {e.url && <> · <a href={e.url} target="_blank" rel="noreferrer">PortWatch page ↗</a></>}
    </div>
  );
}
