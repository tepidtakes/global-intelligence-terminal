// Travel advice on a country's profile (section "travel", function WARN): what each government
// advises its own citizens about travel there, in its own words and levels, with the date it last
// updated that advice. The "highest" line groups their wording into the terminal's own four steps
// and says so: the governments' levels are not comparable, and are never merged into one number.
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { useIsDark } from '../../state';
import { Card, Loading, SourceRef, Unavailable } from '../../components/common';
import { fmtDate, ago } from '../../format';
import { STEP_COLORS } from './travelSteps';
import '../../styles/travel.css';

export type Gov = 'US' | 'CA' | 'UK' | 'DE';
/** Governments do not advise on travel to their own country. */
export const OWN: Record<Gov, string> = { US: 'USA', CA: 'CAN', UK: 'GBR', DE: 'DEU' };
/** "a, b and c" */
export const listOf = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs.join(''));
export const clip = (s: string | undefined, n = 160) => (!s ? '' : s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The colour of a step in the current theme: the same as the "Travel advice" map layer. */
export function useStepColor() {
  const dark = useIsDark();
  return (key: string) => STEP_COLORS[key]?.[dark ? 1 : 0] || 'transparent';
}

/** A step of the terminal's grouping, with its swatch and its words (the colour is never alone). */
export function StepBadge({ step, color }: { step?: { key: string; label: string } | null; color: (k: string) => string }) {
  if (!step) return <span className="tnot">not listed</span>;
  return <span className="tstep" title="The terminal’s grouping of the governments’ wording — not a common scale"><span className="sw" style={{ background: color(step.key) }} aria-hidden />{step.label}</span>;
}

/** Whether a government's copy is current, and if not why: shown next to its advice. */
export function GovFreshness({ g }: { g: any }) {
  if (!g.enabled) return null;
  if (!g.fetchedAt && g.loading) return <span>{g.short}: still loading</span>;
  if (!g.fetchedAt) return <span className="err">{g.short}: not loaded{g.error ? ` — ${g.error}` : ''}</span>;
  return (
    <span className={g.stale ? 'warnText' : undefined}>
      {g.stale ? '⚠ ' : ''}{g.short}: {g.id === 'UK' ? 'index checked' : 'retrieved'} {ago(g.fetchedAt)}
      {g.stale ? ` — last copy, ${g.error ? `not refreshed (${clip(g.error, 90)})` : 'not refreshed since'}` : ''}
    </span>
  );
}

const Arrow = ({ dir }: { dir: string }) => <span aria-hidden>{dir === 'raised' ? '▲' : dir === 'lowered' ? '▼' : '•'}</span>;
/** One change the terminal saw between its checks. */
export function ChangeLine({ c, withCountry }: { c: any; withCountry?: boolean }) {
  return (
    <div className="small tchange">
      <Arrow dir={c.dir} /> <strong>{c.gov === 'US' ? 'US' : c.gov === 'CA' ? 'Canada' : c.gov === 'UK' ? 'UK' : 'Germany'} {c.dir}</strong>
      {withCountry && <> its advice for <Link to={`/entity/${encodeURIComponent(`country:${c.iso3}`)}#travel`}>{c.flag} {c.name}</Link></>}: now “{c.to}” <span className="muted">(was “{c.from}”)</span>
      <div className="tiny muted">Government’s date {fmtDate(c.at)} · seen by the terminal {fmtDate(c.seenAt, true)} · importance {c.importance}/10</div>
    </div>
  );
}

export function TravelSection({ id, name }: { id: string; name: string }) {
  const { data, error, loading } = useApi<any>(`/travel/place/${encodeURIComponent(id)}`, 600_000);
  const color = useStepColor();
  return (
    <Card title="Travel advice" id="travel" actions={<span className="row" style={{ gap: 6 }}><Link className="btn sm" to="/?fill=travel">Show on map</Link><Link className="btn sm" to="/travel">All countries</Link></span>}>
      {loading && !data ? <Loading lines={4} /> : !data ? <Unavailable>{error?.message || 'Travel advice is unavailable.'}</Unavailable> : <Body d={data} name={name} color={color} />}
    </Card>
  );
}

function Body({ d, name, color }: { d: any; name: string; color: (k: string) => string }) {
  const v = d.view; const govs: any[] = d.governments.filter((g: any) => g.enabled); const off: any[] = d.governments.filter((g: any) => !g.enabled);
  const shortOf = (id: string) => d.governments.find((g: any) => g.id === id)?.short || id;
  /** Governments whose list the terminal has not read (still loading, or never answered): "none lists it" would be untrue. */
  const unread = govs.filter((g: any) => !g.fetchedAt);
  return (
    <>
      {v ? (
        <div className="small" style={{ marginBottom: 8 }}>
          Highest of the governments’ advice for the whole country: <StepBadge step={v.highest} color={color} /> <span className="muted">({v.highest.govs.map(shortOf).join(', ')})</span>
          {v.highestAny && v.highestAny.tier > v.highest.tier && <> · for parts of it: <StepBadge step={v.highestAny} color={color} /> <span className="muted">({v.highestAny.govs.map(shortOf).join(', ')})</span></>}
          <div className="tiny muted">The steps are the terminal’s grouping of each government’s wording, not a common scale.</div>
        </div>
      ) : <div className="small" style={{ marginBottom: 8 }}>{unread.length
        ? `No advice for ${name} can be shown yet: the terminal has not read the ${listOf(unread.map((g: any) => g.short))} ${unread.length > 1 ? 'lists' : 'list'} (see below)${unread.length < govs.length ? ', and the others list none' : ''}.`
        : `None of the governments the terminal reads lists travel advice for ${name}.`}</div>}
      <table className="data stackOnPhone travelTable">
        <thead><tr><th>Government</th><th>Advice, in its own words</th><th>Parts of the country</th><th>Last updated</th></tr></thead>
        <tbody>{govs.map((g) => {
          const a = v?.advice?.[g.id];
          return (
            <tr key={g.id}>
              <td data-label="Government"><strong><span aria-hidden>{g.flag}</span> {g.name}</strong><div className="tiny muted">{g.office}</div></td>
              {a ? <>
                <td data-label="Advice, in its own words"><div className="words">{a.words}</div>
                  {a.reasons && a.reasons !== a.words && <div className="tiny muted">“{clip(a.reasons, 220)}”</div>}
                  {a.gov === 'DE' && a.title && <div className="tiny muted" lang="de">{a.title}</div>}</td>
                <td data-label="Parts of the country">{a.parts ? <>
                  <div>{a.parts.words}</div>
                  {(a.parts.areas || []).filter((x: any) => !x.name).slice(0, 2).map((x: any, i: number) => <div key={i} className="tiny muted">“{clip(x.words, 200)}”</div>)}
                  {(a.parts.areas || []).filter((x: any) => x.name && x.url).map((x: any) => <div key={x.name} className="tiny"><a href={x.url} target="_blank" rel="noreferrer">{x.name} ↗</a></div>)}
                </> : <span className="tnot">none stated</span>}</td>
                <td data-label="Last updated"><span className="num">{fmtDate(a.updated)}</span>{a.updateNote && <div className="tiny muted">{clip(a.updateNote, 180)}</div>}
                  <div className="tiny"><a href={a.url} target="_blank" rel="noreferrer">Full advice on the {g.short === 'Germany' ? 'Office’s' : 'government’s'} site ↗</a></div></td>
              </> : <td colSpan={3} data-label="Advice" className="tnot">{OWN[g.id as Gov] === d.iso3 ? `${g.office} does not advise on travel to its own country.` : !g.ok && !g.fetchedAt ? (g.loading ? 'Still loading: the first read of this government’s advice takes about a minute.' :`Not loaded: ${g.error || 'the list could not be read'}.`) : `${g.name} lists no travel advice for ${name}.`}</td>}
            </tr>
          );
        })}</tbody>
      </table>
      {d.changes?.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="lbl small muted">Changes the terminal has seen</div>
          <div className="stack" style={{ gap: 6 }}>{d.changes.slice(0, 6).map((c: any) => <ChangeLine key={c.key} c={c} />)}</div>
        </div>
      )}
      <div className="tiny muted" style={{ marginTop: 8 }}>{d.caveat}</div>
      <div className="tiny muted tfresh" style={{ marginTop: 4 }}>{govs.map((g) => <GovFreshness key={g.id} g={g} />)}</div>
      {off.map((g) => <div key={g.id} className="tiny muted" style={{ marginTop: 4 }}>{g.flag} {g.name} ({g.office}): {g.why}</div>)}
      <div style={{ marginTop: 4 }}>{govs.map((g) => <div key={g.id}><SourceRef id={g.sourceId} /></div>)}</div>
    </>
  );
}
