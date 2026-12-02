// WHO's disease outbreak notices (part of HAZ): the card on the HAZ page, with a filter by the
// terminal's own grouping of diseases and the public health emergencies of international concern in
// force, and the part of a country profile's hazards card. Each notice shows WHO's date, the disease,
// the countries its title names (as entity chips) and a link to the notice on WHO's site: never the
// notice's text, which is WHO's.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { Card, EntityChip, Loading, SourceRef, Unavailable } from '../../components/common';
import { ago } from '../../format';
import '../../styles/hazards.css';

/** "24 Nov 2026": WHO dates its notices by the day. */
const fmtDay = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(+d) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const fmtWhen = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(+d) ? iso : `${fmtDay(iso)}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC`;
};
const NOTE = 'WHO publishes a notice after it has verified an event with the country concerned, often days or weeks after the first reports: these lists are never live.';

/** The terminal's grouping of a notice's disease: a colour (the map's) and always the words. */
export function FamilyTag({ family, label }: { family: string; label: string }) {
  return <span className={`famTag fam-${family}`} title={`${label}: the terminal’s own grouping of diseases, not WHO’s`}><span className="famSwatch" aria-hidden="true" />{label}</span>;
}

/** The countries a notice's title names, as chips; or why it is listed under no country. The names are
 *  also in the cell as text, hidden, for the table export. */
function Places({ n }: { n: any }) {
  if (n.countries?.length) {
    return (
      <div className="chips">
        <span hidden>{n.countries.map((c: any) => c.name || c.iso3).join(', ')}</span>
        <span className="chipRun" data-export="skip">
          {n.countries.map((c: any) => (c.id ? <EntityChip key={c.iso3} e={{ id: c.id, type: 'country', name: c.name || c.iso3, flag: c.flag }} /> : <span key={c.iso3} className="badge">{c.iso3}</span>))}
        </span>
        {n.unresolved?.length > 0 && <div className="tiny muted">Also names {n.unresolved.join(', ')}, not recognised as a country.</div>}
      </div>
    );
  }
  const why = n.scope === 'global' ? 'A global notice' : n.scope === 'multi-country' ? 'Several countries, not named in the title' : n.scope === 'region' ? 'A regional notice' : n.unresolved?.length ? 'A place not recognised as a country' : 'The title names no place';
  return <span className="small">{n.places?.length || n.regions?.length ? <>{n.placeText}<div className="tiny muted">{why}: listed under no country.</div></> : <span className="muted">{why}: listed under no country.</span>}</span>;
}

/** The notices, newest first. `country` drops the countries column (a profile lists one country's).
 *  On phones: two columns, with the countries and the link under the disease. */
export function OutbreakTable({ rows, country }: { rows: any[]; country?: boolean }) {
  return (
    <table className="data hazTable obTable">
      <thead><tr><th>Date (WHO)</th><th>Disease</th>{!country && <th className="hideSm">Countries named</th>}<th className="hideSm">Notice</th></tr></thead>
      <tbody>{rows.map((n) => (
        <tr key={n.key}>
          <td className="small tab">{fmtDay(n.date)}{n.donId && <div className="tiny muted">{n.donId}</div>}</td>
          <td>
            <strong>{n.disease}</strong>
            <div className="tiny obTags">
              <FamilyTag family={n.family} label={n.familyLabel} />
              {n.emergency && <span className="obEm" title={`WHO’s public health emergency of international concern over ${n.emergency.short} is in force now (see the list of emergencies below the notices on the HAZ page)`}>⚑ Emergency of international concern in force now</span>}
            </div>
            <div className="showSm" data-export="skip">
              {!country && <div className="smRow"><Places n={n} /></div>}
              <div className="tiny smRow"><a href={n.url} target="_blank" rel="noopener noreferrer" title={n.title}>WHO’s notice ↗</a></div>
            </div>
          </td>
          {!country && <td className="hideSm"><Places n={n} /></td>}
          <td className="tiny hideSm"><a href={n.url} target="_blank" rel="noopener noreferrer" title={n.title}>Read on WHO’s site ↗</a></td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/** When WHO's list was retrieved, how often it is checked, and whether this is an older copy. */
export function OutbreakStatus({ data }: { data: any }) {
  return (
    <div className="hazStatus tiny muted">
      {data.fetchedAt ? <span>Retrieved from WHO {ago(data.fetchedAt)} ({fmtWhen(data.fetchedAt)}); WHO’s list is checked every 3 hours{data.job?.nextAt ? `, next at ${fmtWhen(data.job.nextAt)}` : ''}.</span> : <span>No retrieval time: WHO’s list has not loaded.</span>}
      {data.stale && <span className="warnText">⚠ WHO has not answered the latest checks: this is the copy retrieved {fmtWhen(data.fetchedAt)}.</span>}
    </div>
  );
}

const STATE_WORDS: Record<string, string> = { 'in force': 'In force', 'to verify': '⚠ To verify', ended: 'Ended' };
/** The public health emergencies of international concern: in force, ended, or to verify, each with
 *  WHO's statement and its date, and whether WHO's page of IHR Emergency Committees still lists its
 *  committee as ongoing. */
function Emergencies({ list, declarations, committees, job }: { list: any[]; declarations: any[]; committees?: any; job?: any }) {
  const checked = list.map((e) => e.checked).sort().at(-1);
  const page = committees?.page || 'https://www.who.int/teams/ihr/ihr-emergency-committees';
  const pageLink = <a href={page} target="_blank" rel="noopener noreferrer">WHO’s page of IHR Emergency Committees ↗</a>;
  return (
    <div className="obEmergencies">
      <h3>Public health emergencies of international concern</h3>
      <ul>
        {list.map((e) => (
          <li key={e.id}>
            <strong>{e.short}</strong>: <span className={e.state === 'to verify' ? 'warnText' : ''}>{STATE_WORDS[e.state] || e.state}</span>
            {e.state === 'in force' && <> since {fmtDay(e.declared.date)} (<a href={e.declared.url} target="_blank" rel="noopener noreferrer">declared ↗</a>). WHO last confirmed it on {fmtDay(e.basis.date)}{e.basis.note ? `, ${e.basis.note}${e.basis.meeting ? ` on ${fmtDay(e.basis.meeting)}` : ''}` : ''}: <a href={e.basis.url} target="_blank" rel="noopener noreferrer">{e.basis.title} ↗</a>{e.basis.by === 'statement' ? ' (read by the terminal)' : ''}.</>}
            {e.state === 'ended' && <> according to WHO’s statement of {fmtDay(e.basis.date)}: <a href={e.basis.url} target="_blank" rel="noopener noreferrer">{e.basis.title} ↗</a>. Its notices are no longer marked as part of an emergency.</>}
            {e.state === 'to verify' && e.verify === 'committees' && <>: {pageLink}{e.committeesReadAt ? `, read ${fmtWhen(e.committeesReadAt)},` : ''} no longer lists its committee among the ongoing ones. Until a person checks whether it has ended, its notices are not marked as part of an emergency.</>}
            {e.state === 'to verify' && e.verify !== 'committees' && e.unread?.[0] && <>: WHO published <a href={e.unread[0].url} target="_blank" rel="noopener noreferrer">{e.unread[0].title} ↗</a> on {fmtDay(e.unread[0].date)}, {e.unread[0].verdict === 'ended' ? 'which seems to say it has ended (the terminal announces an end only from an Emergency Committee statement)' : 'which the terminal could not read as continuing or ending it'}. Until a person checks it, its notices are not marked as part of an emergency.</>}
            {e.state === 'in force' && e.listedAt && <div className="tiny muted">Its committee, <a href={e.committee?.url} target="_blank" rel="noopener noreferrer">{e.committee?.name} ↗</a>, is listed as ongoing on WHO’s page of IHR Emergency Committees, last seen there {fmtWhen(e.listedAt)}.</div>}
            {e.state === 'in force' && !e.current && <div className="tiny warnText">{!e.statementsCheckedAt ? 'WHO’s statements have not been read yet' : !e.confirmed ? `Not confirmed on WHO’s page of IHR Emergency Committees ${e.listedAt ? `since ${fmtDay(e.listedAt)}` : 'yet'}` : `No WHO determination on it since ${fmtDay(e.basis.date)}`}: its notices are not marked as part of an emergency until it is.</div>}
            <div className="tiny muted">{e.name}.</div>
          </li>
        ))}
        {(committees?.unknown || []).map((c: any) => <li key={c.url}><strong className="warnText">⚠ Listed by WHO as an ongoing Emergency Committee, not in this list:</strong> <a href={c.url} target="_blank" rel="noopener noreferrer">{c.name} ↗</a>. A person needs to check whether WHO has determined an emergency; until then no notice is marked as part of it.</li>)}
        {declarations.map((d) => <li key={d.url}><strong className="warnText">⚠ Declared by WHO on {fmtDay(d.date)}, not yet in this list:</strong> <a href={d.url} target="_blank" rel="noopener noreferrer">{d.title} ↗</a></li>)}
      </ul>
      <div className="tiny muted">
        Kept by hand from WHO’s statements (last checked by a person on {fmtDay(checked)}) and checked by the terminal every 6 hours{job?.lastFreshAt ? `, last on ${fmtWhen(job.lastFreshAt)}` : ''}: against {pageLink}, which lists a committee as ongoing for as long as its emergency is in force, and against WHO’s news, where a newer Emergency Committee statement, or other WHO news about the disease, is opened and the Director-General’s determination it reports is read. An emergency WHO confirms stays in force, one WHO ends is shown as ended, and one WHO’s page stops listing is marked “to verify”. A notice about a disease whose emergency is in force and confirmed within the last month has importance 9 in alerts, otherwise 7.
      </div>
    </div>
  );
}

const SHOWN = 15;
/** The HAZ page's card: every notice of the past year, newest first, filtered by the terminal's grouping. */
export function OutbreaksCard() {
  const [family, setFamily] = useState('');
  const [all, setAll] = useState(false);
  const { data, loading, error } = useApi<any>(`/outbreaks${family ? `?family=${family}` : ''}`, 600_000);
  const rows: any[] = data?.notices || [];
  const families: any[] = data?.families || [];
  const counts: Record<string, number> = data?.byFamily || {};
  return (
    <Card title="Disease outbreak notices (WHO)" id="outbreaks" actions={<Link className="btn sm" to="/?fill=outbreaks">Map: countries named, 90 days</Link>}>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 900 }}>
        Every Disease Outbreak News notice the World Health Organization published in the past year, newest first: the date WHO gives it, the disease, and the countries its title names. Notices about a region or the whole world name no country and say so. {NOTE}
      </p>
      {loading && !data ? <Loading lines={5} /> : error && !data ? <Unavailable>{error.status === 503 ? error.message : `WHO’s outbreak notices unavailable: ${error.message}`}</Unavailable> : (
        <>
          <div className="hazToolbar" role="group" aria-label="Filter the notices">
            <span className="lbl" id="ob-family">Disease (the terminal’s grouping)</span>
            <div className="seg" role="group" aria-labelledby="ob-family">
              <button className={family === '' ? 'on' : ''} aria-pressed={family === ''} onClick={() => { setFamily(''); setAll(false); }}>All ({data.total})</button>
              {families.filter((f) => counts[f.key] || family === f.key).map((f) => <button key={f.key} className={family === f.key ? 'on' : ''} aria-pressed={family === f.key} title={f.hint} onClick={() => { setFamily(f.key); setAll(false); }}>{f.label} ({counts[f.key] || 0})</button>)}
            </div>
          </div>
          {rows.length ? <>
            <OutbreakTable rows={all ? rows : rows.slice(0, SHOWN)} />
            {rows.length > SHOWN && <button className="btn ghost sm hazShowMore" onClick={() => setAll(!all)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${rows.length} notices`}</button>}
          </> : <div className="small muted">{family ? 'No notice of that kind in the past year.' : 'WHO published no outbreak notice in the past year.'}</div>}
          <Emergencies list={data.emergencies || []} declarations={data.declarations || []} committees={data.committees} job={data.emergencyJob} />
          <OutbreakStatus data={data} />
          <div className="tiny muted">The grouping of diseases (and the map’s colours) is the terminal’s own, not WHO’s. Source: {data.credit}. <SourceRef id="who-don" prefix="" /> <SourceRef id="who-ihr-statements" prefix="· " /></div>
        </>
      )}
    </Card>
  );
}

/** Part of a country profile's hazards card: the notices naming the country in the past year. */
export function CountryOutbreaks({ iso3, name }: { iso3: string; name: string }) {
  const { data, loading, error } = useApi<any>(`/outbreaks/country/${encodeURIComponent(iso3)}`, 600_000);
  return (
    <div className="obCountry">
      <h3>Disease outbreak notices (WHO)</h3>
      {loading && !data ? <Loading lines={2} /> : error && !data ? <Unavailable>{error.status === 503 ? error.message : `WHO’s outbreak notices unavailable: ${error.message}`}</Unavailable> : (
        <>
          {data.notices.length ? <OutbreakTable rows={data.notices} country />
            : <div className="small" role="status">WHO published no outbreak notice naming {name} in the last year.{data.stale ? ` (WHO’s list as retrieved on ${fmtDay(data.fetchedAt)}: WHO has not answered since.)` : ''}</div>}
          <div className="tiny muted" style={{ marginTop: 6 }}>Notices dated {fmtDay(data.from)} to {fmtDay(data.to)} whose title names {name}. Notices about a region or the whole world name no country and are not listed here: <Link to="/hazards#outbreaks">all notices</Link>. {NOTE}</div>
          <OutbreakStatus data={data} />
          <SourceRef id="who-don" />
        </>
      )}
    </div>
  );
}
