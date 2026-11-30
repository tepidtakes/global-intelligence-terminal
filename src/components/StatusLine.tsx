// The status line, at the bottom of the window: what the last command did (or why it could not run),
// whether the data sources are answering, and the time. Each part has a fixed place, so a new
// message never moves anything.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { useCommandStatus } from '../command';
import { KEYS } from '../keys';

interface ProviderRow { label: string; state: 'ok' | 'stale' | 'failing'; }
/** A background job as /api/provenance/status lists it (server/schedule.ts). */
interface JobRow { label: string; state: string; notRefreshed?: boolean; }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Data health in a few words: the background sources first (stopped, frozen, failing, catching up
 *  after a pause), then the providers pages asked for (/api/provenance/status). */
export function healthWords(providers: ProviderRow[] | undefined, jobs?: JobRow[], o: { catchingUp?: boolean } = {}): { text: string; level: 'ok' | 'warn' | 'bad' | 'none'; detail: string } {
  if (!providers && !jobs) return { text: 'checking sources…', level: 'none', detail: 'Asking the server which data sources answered last.' };
  const names = (list: { label: string }[]) => list.slice(0, 6).map((p) => p.label).join(', ') + (list.length > 6 ? '…' : '');
  const of = (...states: string[]) => (jobs || []).filter((j) => states.includes(j.state));
  const stopped = of('overdue'), never = of('failed'), frozen = of('frozen'), retrying = of('retrying', 'stale copy');
  if (stopped.length) return { text: `${plural(stopped.length, 'source', 'sources')} stopped${frozen.length ? `, ${frozen.length} frozen` : ''}`, level: 'bad', detail: `Not refreshed for longer than they should be: ${names(stopped)}.${frozen.length ? ` Newest data too old: ${names(frozen)}.` : ''} Their last good copies stay in use, labelled with their dates.` };
  if (never.length) return { text: `${plural(never.length, 'source', 'sources')} not answering yet`, level: 'bad', detail: `No run has worked yet, so these show nothing: ${names(never)}. They are tried again within minutes.` };
  if (o.catchingUp) return { text: 'catching up after a pause', level: 'warn', detail: 'The terminal was not running or the computer was asleep: the sources that fell due meanwhile are being read now.' };
  if (frozen.length) return { text: `${plural(frozen.length, 'source', 'sources')} frozen`, level: 'warn', detail: `These answer, but their newest data is older than usual: ${names(frozen)}.` };
  if (retrying.length) return { text: `${plural(retrying.length, 'source', 'sources')} retrying`, level: 'warn', detail: `The last run failed or had only an older copy, so it is tried again soon: ${names(retrying)}. The last good copy is shown meanwhile, with its date.` };
  const failing = (providers || []).filter((p) => p.state === 'failing'); const stale = (providers || []).filter((p) => p.state === 'stale');
  if (failing.length) return { text: `${plural(failing.length, 'source', 'sources')} not answering${stale.length ? `, ${stale.length} on saved data` : ''}`, level: 'bad', detail: `Not answering: ${names(failing)}.${stale.length ? ` Showing saved data: ${names(stale)}.` : ''}` };
  if (stale.length) return { text: `${plural(stale.length, 'source', 'sources')} on saved data`, level: 'warn', detail: `Not answering now, so the last saved copy is shown: ${names(stale)}.` };
  const kept = (jobs || []).filter((j) => j.notRefreshed);
  if (jobs?.length) return { text: `all ${jobs.length} sources current`, level: 'ok', detail: `Every background source ran on time${kept.length ? `; ${names(kept)} used a copy kept from an earlier read, shown with its date` : ' and read its source afresh'}, and every data source asked answered the last time.` };
  if (!providers?.length) return { text: 'no source asked yet', level: 'none', detail: 'No data source has been asked for anything since the server started.' };
  return { text: `all ${providers.length} sources answering`, level: 'ok', detail: 'Every data source that was asked answered the last time.' };
}
const MARK = { ok: '✓', warn: '!', bad: '✕', none: '·' } as const;

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Tick on the minute: the clock shows no seconds.
    let t: number;
    const tick = () => { setNow(new Date()); t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50); };
    t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    return () => clearTimeout(t);
  }, []);
  const parts = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).formatToParts(now);
  const zone = parts.find((p) => p.type === 'timeZoneName')?.value || '';
  const time = parts.filter((p) => p.type === 'hour' || p.type === 'minute').map((p) => p.value).join(':');
  return <time className="clock" dateTime={now.toISOString()} title={`${now.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} · ${Intl.DateTimeFormat().resolvedOptions().timeZone} · ${now.toISOString().slice(11, 16)} UTC`}>{time} {zone}</time>;
}

export function StatusLine() {
  const status = useCommandStatus();
  const health = useApi<{ providers: ProviderRow[]; jobs?: JobRow[]; scheduler?: { catchingUp?: boolean } }>('/provenance/status', 60_000, { live: true });
  const h = healthWords(health.data?.providers, health.data?.jobs, { catchingUp: health.data?.scheduler?.catchingUp });
  const offline = !!health.error && !health.data;
  return (
    <footer className="statusline" aria-label="Status">
      <div className={`msg${status && !status.ok ? ' bad' : ''}`} role="status" aria-live="polite" title={status?.message || undefined}>
        {status?.message ? <>{!status.ok && <span aria-hidden>✕ </span>}{status.message}</> : <span className="muted">Type a function code or a name. {KEYS.focus.keys[0]} or / goes to the command line.</span>}
      </div>
      <Link to="/data" className={`slHealth ${offline ? 'bad' : h.level}`} title={offline ? `The server did not answer: ${health.error!.message}` : `${h.detail} Open the data page for every source.`}>
        <span aria-hidden>{offline ? MARK.bad : MARK[h.level]}</span> {offline ? 'server not answering' : h.text}
      </Link>
      <div className="right"><Clock /><Link to="/help" className="f1"><span className="kbd" aria-hidden>{KEYS.help.keys[0]}</span> help</Link></div>
    </footer>
  );
}
