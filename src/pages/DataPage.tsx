import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi, REFERENCE_TTL_MS } from '../api';
import { useAuth } from '../state';
import { Card, Loading, Quality, Unavailable } from '../components/common';
import { TierBadge } from '../components/newsBits';
import { ago, fmtDate } from '../format';
import { ENTITY_TYPE_LABEL, type DataQuality, type EntityType } from '../../shared/types';

const fmtTtl = (s: number) => s >= 86400 ? `${Math.round(s / 86400)} d` : s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 60)} min`;
const STATE_HELP: Record<string, string> = { ok: 'Last fetch worked', stale: 'Source failing — serving the last good copy (marked “cached” where shown)', failing: 'Source failing and no earlier copy to fall back on' };

export function DataPage() {
  const { data, loading, error, reload } = useApi<any>('/provenance/status', 60_000);
  const q = useApi<any>('/quality/report?limit=300', 60_000);
  if (loading && !data) return <div className="page"><Loading lines={10} /></div>;
  if (error) return <div className="page"><Unavailable>{error.message}</Unavailable></div>;
  const c = data.coverage; const news = data.news;
  const live = Object.entries<any>(data.live || {});
  const providers: any[] = data.providers || [];
  const feedsOk = news.feeds.filter((f: any) => f.ok).length;
  const sev = q.data?.summary?.bySeverity || { error: 0, warning: 0, info: 0 };
  return (
    <div className="page wide">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12 }}>
        <h1>Data sources & health</h1>
        <button className="btn sm" onClick={() => { reload(); q.reload(); }}>↻ Refresh</button>
        <span className="tiny muted">Checked {ago(data.generatedAt)}</span>
      </div>
      <p className="small muted" style={{ maxWidth: 880 }}>Where every number comes from, whether each source is working right now, and what the consistency audit found. When a source fails the terminal shows its last good copy, marked as cached — never a guess. See also <a href="https://github.com/tepidtakes/global-intelligence-terminal/blob/main/DATA_SOURCES.md" target="_blank" rel="noreferrer">DATA_SOURCES.md</a>.</p>

      <div className="kpis">
        <div className="kpi"><div className="k">Entities</div><div className="v">{c.entities.toLocaleString()}</div><div className="m">{c.relationships.toLocaleString()} relationships</div></div>
        <div className="kpi"><div className="k">Sourced facts</div><div className="v">{c.facts.toLocaleString()}</div><div className="m">from {c.sources} cited sources</div></div>
        <div className="kpi"><div className="k">Live facts with retrieval time</div><div className="v">{c.withRetrieved.toLocaleString()}</div><div className="m">Congress, Wikidata, Wikipedia</div></div>
        <div className="kpi"><div className="k">Curated facts</div><div className="v">{c.curatedFacts.toLocaleString()}</div><div className="m">verified {c.oldestCurated || '—'}</div></div>
        <div className="kpi"><div className="k">News feeds working</div><div className="v">{feedsOk}/{news.feeds.length}</div><div className="m">{news.stories.toLocaleString()} stories · {news.articles.toLocaleString()} headlines</div></div>
        <div className="kpi"><div className="k">Consistency audit</div><div className="v"><span className={sev.error ? 'bad' : 'good'}>{sev.error}</span> / <span style={{ color: sev.warning ? 'var(--warn)' : undefined }}>{sev.warning}</span></div><div className="m">errors / warnings · {sev.info} notes</div></div>
      </div>

      <SourcesCard data={data} reload={reload} />

      <div className="twoCol">
        <div>
          <Card title="Live data providers" id="providers">
            {!providers.length ? <div className="small muted">No provider has been called yet in this session — open a profile or map layer.</div> : (
              <div style={{ overflowX: 'auto' }}><table className="data">
                <thead><tr><th>Provider</th><th>Status</th><th>Last success</th><th className="r">Refresh</th><th className="r">Fetches</th><th>Last error</th></tr></thead>
                <tbody>{providers.map((p) => (
                  <tr key={p.provider}>
                    <td><strong>{p.label}</strong></td>
                    <td title={STATE_HELP[p.state]}><span className={`health ${p.state}`} />{p.state}{p.staleServes ? <span className="tiny muted"> · {p.staleServes} cached serve{p.staleServes > 1 ? 's' : ''}</span> : null}</td>
                    <td className="small">{p.lastOk ? ago(p.lastOk) : '—'}</td>
                    <td className="r small">{fmtTtl(p.ttlSec)}</td>
                    <td className="r small num">{p.fetches}{p.failures ? <span className="bad"> ({p.failures} failed)</span> : null}</td>
                    <td className="tiny muted" style={{ maxWidth: 260 }}>{p.lastError && p.state !== 'ok' ? `${p.lastError} (${ago(p.lastErrorAt)})` : ''}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
            <div className="tiny muted" style={{ marginTop: 6 }}>Providers appear once used. “Refresh” is how long a copy is kept before it is fetched again.</div>
          </Card>

          <Card title="Background loaders" id="live">
            {!live.length ? <div className="small muted">Starting…</div> : (
              <table className="data"><thead><tr><th>Loader</th><th>Status</th><th>Data downloaded</th><th>Result</th></tr></thead>
                <tbody>{live.map(([k, v]) => (
                  <tr key={k}>
                    <td><strong>{k}</strong></td>
                    <td><span className={`health ${v.waiting ? '' : !v.ok ? 'failing' : v.stale ? 'stale' : 'ok'}`} />{v.waiting ? 'waiting' : !v.ok ? 'failed' : v.stale ? 'stale copy' : 'ok'}</td>
                    <td className="small">{v.fetchedAt ? ago(v.fetchedAt) : '—'}</td>
                    <td className="small">{v.detail}</td>
                  </tr>
                ))}</tbody></table>
            )}
            <div className="tiny muted" style={{ marginTop: 6 }}>The steps of the live-data job (<a href="#sources">Sources</a> shows when it last ran and runs next). “Stale copy” means the source failed and the previous download is in use.</div>
          </Card>

          <WebCard web={data.web} />
          <NetworkCard hosts={data.net} stream={data.stream} />
          <AgreementCard />
          <WatchLoaders data={data} />

          <Card title={`Trusted news feeds (${feedsOk}/${news.feeds.length} working)`} id="feeds">
            <div style={{ overflowX: 'auto' }}><table className="data">
              <thead><tr><th>Feed</th><th>Topic</th><th>Status</th><th className="r">Items</th><th>Last success</th></tr></thead>
              <tbody>{news.feeds.map((f: any) => (
                <tr key={f.id}>
                  <td><a href={f.url} target="_blank" rel="noreferrer">{f.name}</a>{f.kind === 'search' && <span className="tiny muted"> · headline search</span>}</td>
                  <td className="small">{f.topic}</td>
                  <td className="small" title={f.lastError}><span className={`health ${f.ok ? 'ok' : f.ok === false ? 'failing' : ''}`} />{f.ok ? 'ok' : f.ok === false ? <span className="tiny">{f.lastError}</span> : 'not yet run'}</td>
                  <td className="r num small">{f.items ?? '—'}{f.added ? <span className="tiny muted"> (+{f.added})</span> : null}</td>
                  <td className="small">{f.lastOk ? ago(f.lastOk) : '—'}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <div className="tiny muted" style={{ marginTop: 6 }}>Refreshed every {news.refreshMinutes} minutes; headlines are kept {news.keepDays} days. {news.tagged.toLocaleString()} headlines are linked to at least one profile. {news.signals.corroborated} corroborated signals, {news.signals.differsFromRecord} not yet in the record. <Link to="/news">Open the newsroom ›</Link></div>
          </Card>

          <AuditCard q={q} />
        </div>
        <div>
          <KeysCard keys={data.keys} />
          <GapsCard gaps={data.gaps} catchingUp={data.scheduler?.catchingUp} />
          <OnViewCard list={data.onView} providers={providers} />
          <Card title="Facts by quality">
            <div className="stack" style={{ gap: 4 }}>
              {Object.entries<number>(c.byQuality).sort((a, b) => b[1] - a[1]).map(([k, v]) => <div key={k} className="row small" style={{ gap: 6 }}><Quality q={k as DataQuality} /><span className="spacer" /><span className="num">{v.toLocaleString()}</span></div>)}
            </div>
            <div className="tiny muted" style={{ marginTop: 6 }}>Hover a label for its meaning. Live numbers (prices, statistics) are fetched per view and not counted here.</div>
          </Card>
          <Card title="Coverage by entity type">
            <table className="data"><thead><tr><th>Type</th><th className="r">Entities</th><th className="r">Curated</th><th className="r">Facts</th></tr></thead>
              <tbody>{Object.entries<any>(c.byType).sort((a, b) => b[1].entities - a[1].entities).map(([t, v]) => (
                <tr key={t}><td>{ENTITY_TYPE_LABEL[t as EntityType] || t}</td><td className="r num">{v.entities.toLocaleString()}</td><td className="r num">{v.curated || '—'}</td><td className="r num">{v.facts.toLocaleString()}</td></tr>
              ))}</tbody></table>
          </Card>
          <PublishersCard />
        </div>
      </div>
    </div>
  );
}

function AuditCard({ q }: { q: ReturnType<typeof useApi<any>> }) {
  const [cat, setCat] = useState('');
  const d = q.data;
  if (!d) return <Card title="Consistency audit"><Loading /></Card>;
  const cats = Object.entries<any>(d.summary.byCategory);
  const list = (d.issues as any[]).filter((i) => !cat || i.category === cat);
  return (
    <Card title="Consistency audit" id="audit" actions={<span className="tiny muted">{d.total} finding{d.total === 1 ? '' : 's'}</span>}>
      <div className="tiny muted" style={{ marginBottom: 6 }}>Checks every profile for values without a known source, unknown quality labels, broken links, terms that end before they start, conflicting values, duplicate people, events past their date, competing officeholders and trusted news that contradicts a record. It reports; it never changes data.</div>
      {!cats.length ? <div className="small good">✓ No issues found.</div> : (
        <>
          <div className="chips auditChips" style={{ marginBottom: 8 }}>
            <button className={`btn sm${!cat ? ' primary' : ''}`} onClick={() => setCat('')}>All</button>
            {cats.map(([k, v]) => <button key={k} className={`btn sm${cat === k ? ' primary' : ''}`} onClick={() => setCat(k)} title={v.label}><span className={`issue ${v.severity}`}>●</span> {v.label} ({v.count})</button>)}
          </div>
          <div className="stack" style={{ gap: 4 }}>
            {list.slice(0, 150).map((i: any, n: number) => (
              <div key={n} className={`small issue ${i.severity}`}>
                {i.entityId && <Link to={`/entity/${encodeURIComponent(i.entityId)}`}>{i.entityName || i.entityId}</Link>}{i.entityId ? ': ' : ''}<span style={{ color: 'var(--text)' }}>{i.message}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="tiny muted" style={{ marginTop: 6 }}>Run the same audit offline with <code>npm run check:data</code>.</div>
    </Card>
  );
}

function PublishersCard() {
  const { data } = useApi<any>('/news-sources', REFERENCE_TTL_MS);
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const pubs: any[] = data.publishers;
  return (
    <Card title="Publisher list" id="publishers" actions={<button className="btn sm ghost" onClick={() => setOpen(!open)}>{open ? 'Hide' : `Show all ${pubs.length}`}</button>}>
      <div className="tiny muted">How each outlet is labelled. Unknown outlets show as “unrated”; government domains (.gov, .gov.uk, .gouv.fr…) count as official.</div>
      {open && <div className="stack" style={{ gap: 3, marginTop: 6 }}>{pubs.map((p) => <div key={p.id} className="tiny"><TierBadge tier={p.tier} /> {p.name} <span className="muted">· {p.domains.join(', ')}{p.note ? ` · ${p.note}` : ''}</span></div>)}</div>}
    </Card>
  );
}

/** Status of the calendar, sanctions, tariff and reserves loaders. */
function WatchLoaders({ data }: { data: any }) {
  const row = (name: string, ok: boolean | null, when: string | undefined, detail: React.ReactNode, href?: string) => (
    <tr key={name}><td><strong>{href ? <Link to={href}>{name}</Link> : name}</strong></td><td><span className={`health ${ok === null ? '' : ok ? 'ok' : 'failing'}`} />{ok === null ? 'not yet run' : ok ? 'ok' : 'failed'}</td><td className="small">{when ? ago(when) : '—'}</td><td className="small">{detail}</td></tr>
  );
  const cal = data.calendar, san = data.sanctions, tar = data.tariffs, res = data.reserves;
  const lists = san ? Object.entries<any>(san.lists) : [];
  return (
    <Card title="Calendars, sanctions, tariffs & reserves" id="watch">
      <div style={{ overflowX: 'auto' }}><table className="data"><thead><tr><th>Loader</th><th>Status</th><th>Updated</th><th>Result</th></tr></thead>
        <tbody>
          {row('Economic & IGO calendar', cal ? !cal.errors.some((e: string) => /could not be loaded|failed/i.test(e)) : null, cal?.at, cal ? <>{Object.entries<number>(cal.counts).map(([k, v]) => `${v} ${k}`).join(' · ')}{cal.errors.length ? <div className="tiny" style={{ color: 'var(--warn)' }}>{cal.errors.join('; ')}</div> : null}</> : '—', '/calendar')}
          {lists.map(([id, l]) => row(`Sanctions — ${id}`, !l.error, l.fetchedAt, l.error ? <span className="tiny">{l.error}</span> : `${l.count.toLocaleString()} listings${l.stale ? ' (stale copy)' : ''}`, '/?fill=sanctions:' + id))}
          {!san && row('Sanctions lists', null, undefined, 'loads about 15 seconds after start-up')}
          {row('US tariff actions (Federal Register)', tar?.actions ? !tar.actions.error : null, tar?.actions?.fetchedAt, tar?.actions ? (tar.actions.error ? <span className="tiny">{tar.actions.error}</span> : `${tar.actions.tariff} tariff action${tar.actions.tariff === 1 ? '' : 's'}, ${tar.actions.count - tar.actions.tariff} trade-remedy notice${tar.actions.count - tar.actions.tariff === 1 ? '' : 's'} (12 months)`) : '—', '/?fill=tariffs:us-actions')}
          {row('US duties by country (Census)', tar ? !!tar.duties : null, tar?.duties?.fetchedAt, tar?.duties ? `${tar.duties.month}: ${tar.duties.partners} countries` : tar?.dutiesError ? <span className="tiny">{tar.dutiesError}</span> : '—', '/?fill=tariffs:us-effective')}
          {row('Crude-oil stocks (JODI)', res ? !!res.oil : null, res?.oil?.fetchedAt, res?.oil ? `${res.oil.countries} countries reporting stocks` : res?.oilError ? <span className="tiny">{res.oilError}</span> : '—', '/?fill=reserves:oil-days')}
          {row('Grain stocks (USDA PSD)', res ? !!res.grains : null, res?.grains?.fetchedAt, res?.grains ? Object.entries<string>(res.grains.years).map(([k, y]) => `${k} ${y}`).join(' · ') : res?.grainError ? <span className="tiny">{res.grainError}</span> : '—', '/?fill=reserves:grain-wheat')}
        </tbody></table></div>
      <div className="tiny muted" style={{ marginTop: 6 }}>When each of these runs, and when it runs next, is in <a href="#sources">Sources</a>; the keys some of them need are under <a href="#keys">Keys and terms</a>.</div>
    </Card>
  );
}

const TYPE_NAMES: Record<string, string> = { country: 'Countries', igo: 'Organizations', institution: 'Institutions', company: 'Companies', person: 'People', party: 'Parties', city: 'Cities', state: 'States', county: 'Counties', region: 'Regions', commodity: 'Commodities', industry: 'Industries', event: 'Events' };
/** The knowledge web: every connector, what it adds, and how big and well-sourced the web is. */
function WebCard({ web }: { web: any }) {
  if (!web) return null;
  const st = web.stats;
  const topTypes = Object.entries<number>(st.byType).sort((a, b) => b[1] - a[1]).slice(0, 10);
  return (
    <Card title="The knowledge web" id="web">
      <div className="kpis" style={{ margin: '0 0 10px' }}>
        <div className="kpi"><div className="tiny muted">Entities</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{st.entities.toLocaleString()}</div><div className="tiny muted">{Object.entries<number>(st.byEntityType).filter(([t]) => t !== 'county').sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${n.toLocaleString()} ${(TYPE_NAMES[t] || t).toLowerCase()}`).join(' · ')}</div></div>
        <div className="kpi"><div className="tiny muted">Links</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{st.links.toLocaleString()}</div><div className="tiny muted">{Object.keys(st.bySource).length} sources</div></div>
        <div className="kpi" title="Links that two independent sources report"><div className="tiny muted">Confirmed by a 2nd source</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{st.corroborated.toLocaleString()}</div><div className="tiny muted">✓ shown on profiles</div></div>
        <div className="kpi" title="Links where sources disagree — listed in the audit below"><div className="tiny muted">Sources disagree</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{st.disputed.toLocaleString()}</div><div className="tiny muted">⚠ see the audit</div></div>
        {web.catalog && <div className="kpi"><div className="tiny muted">Indicators searchable</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{web.catalog.metrics.toLocaleString()}</div><div className="tiny muted">{web.catalog.wb.toLocaleString()} World Bank · {web.catalog.imf} IMF</div></div>}
      </div>
      <div style={{ overflowX: 'auto' }}><table className="data"><thead><tr><th>Connector</th><th>Status</th><th>Updated</th><th>Adds to the web</th></tr></thead>
        <tbody>{web.connectors.map((c: any) => (
          <tr key={c.id}><td><strong>{c.label}</strong><div className="tiny muted">every {c.everyHours >= 24 ? `${Math.round(c.everyHours / 24)} day${c.everyHours >= 48 ? 's' : ''}` : c.everyHours >= 1 ? `${c.everyHours} h` : `${Math.round(c.everyHours * 60)} min`}</div></td>
            <td className="small"><span className={`health ${!c.status || c.waiting ? '' : c.status.ok ? (c.status.stale ? 'stale' : 'ok') : 'failing'}`} />{c.running ? 'running…' : c.waiting ? 'waiting' : !c.status ? 'not yet run' : c.status.ok ? (c.status.stale ? 'stale copy' : 'ok') : 'failed'}</td>
            <td className="small">{c.status?.fetchedAt ? ago(c.status.fetchedAt) : c.status?.at ? ago(c.status.at) : '—'}</td>
            <td className="small">{c.provides}<div className="tiny" style={{ color: c.status && !c.status.ok && !c.waiting ? 'var(--warn)' : 'var(--muted)' }}>{c.status?.detail}</div></td></tr>
        ))}</tbody></table></div>
      <div className="tiny muted" style={{ marginTop: 6 }}>Largest kinds of link: {topTypes.map(([t, n]) => `${t.replace(/_/g, ' ')} ${n.toLocaleString()}`).join(' · ')}.{web.weights ? ` Economy weights: ${web.weights.source}, ${web.weights.year}.` : ''}</div>
    </Card>
  );
}

// ───────────────────────── Network: one gate per host (server/net.ts) ─────────────────────────
const NET_STATE: Record<string, [string, string]> = { ok: ['ok', 'ok'], degraded: ['stale', 'recent failures'], open: ['failing', 'skipped'], trial: ['stale', 'due a retest'] };
function NetworkCard({ hosts, stream }: { hosts?: any[]; stream?: any }) {
  const [all, setAll] = useState(false);
  if (!hosts?.length) return null;
  const skipped = hosts.filter((h) => h.state === 'open');
  const requests = hosts.reduce((s, h) => s + h.requests, 0), retries = hosts.reduce((s, h) => s + h.retries, 0);
  const shown = all ? hosts : hosts.slice(0, 12);
  return (
    <Card title="Network" id="network">
      <div className="small muted" style={{ marginBottom: 8 }}>Every request to a data source passes one gate per host: a limit on parallel requests and a pause between them for rate-limited services, retries that honour the host’s Retry-After, and a breaker that skips a host that keeps failing, then tests it again.</div>
      <div className="kpis" style={{ margin: '0 0 10px' }}>
        <div className="kpi"><div className="tiny muted">Hosts contacted</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{hosts.length}</div><div className="tiny muted">{requests.toLocaleString()} requests</div></div>
        <div className="kpi"><div className="tiny muted">Retried</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{retries.toLocaleString()}</div><div className="tiny muted">rate limits, dropped connections</div></div>
        {stream && <div className="kpi" title={`Sent when data changes; open pages then refresh what they show. Each browser with a visible window holds one stream (at most ${stream.limit ?? 200} in all); pages that cannot hold one check every few seconds instead.${stream.refused ? ` ${stream.refused} stream${stream.refused === 1 ? '' : 's'} refused over the limit.` : ''}${stream.dropped ? ` ${stream.dropped} dropped for not reading.` : ''}`}><div className="tiny muted">Live updates sent</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{stream.seq.toLocaleString()}</div><div className="tiny muted">{stream.lastAt ? `last ${ago(stream.lastAt)}` : 'none yet'} · {stream.clients} browser{stream.clients === 1 ? '' : 's'} connected</div></div>}
        <div className="kpi"><div className="tiny muted">Skipped now</div><div style={{ fontSize: 18, fontWeight: 600, color: skipped.length ? 'var(--warn)' : undefined }} className="num">{skipped.length}</div><div className="tiny muted">{skipped.length ? skipped.slice(0, 2).map((h) => h.host).join(', ') : 'every host is answering'}</div></div>
      </div>
      <div style={{ overflowX: 'auto' }}><table className="data"><thead><tr><th>Host</th><th>State</th><th className="num">Requests</th><th className="num">Average</th><th className="num">Retries</th><th>Last error</th></tr></thead>
        <tbody>{shown.map((h) => { const [cls, label] = NET_STATE[h.state] || ['', h.state]; return (
          <tr key={h.host}>
            <td><strong>{h.host}</strong><div className="tiny muted">{h.policy.concurrency} at a time{h.policy.minGapMs ? `, ${h.policy.minGapMs} ms apart` : ''}{h.active || h.queued ? ` · ${h.active} running, ${h.queued} waiting` : ''}</div></td>
            <td className="small"><span className={`health ${cls}`} />{label}{h.openUntil ? <div className="tiny muted" title={h.reason}>until {new Date(h.openUntil).toLocaleTimeString()}{h.fastFails ? ` · ${h.fastFails} skipped` : ''}</div> : null}</td>
            <td className="num">{h.requests.toLocaleString()}{h.failed ? <div className="tiny muted">{h.failed} failed</div> : null}</td>
            <td className="num">{h.avgMs != null ? `${h.avgMs.toLocaleString()} ms` : '—'}</td>
            <td className="num">{h.retries || '—'}</td>
            <td className="small">{h.lastError ? <>{h.lastError}<div className="tiny muted">{ago(h.lastErrorAt)}</div></> : <span className="muted">—</span>}</td>
          </tr>); })}</tbody></table></div>
      {hosts.length > 12 && <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${hosts.length} hosts`}</button>}
    </Card>
  );
}

// ───────────────────────── Cross-source checks: World Bank vs IMF (server/agreement.ts) ─────────────────────────
function AgreementCard() {
  const { data, error } = useApi<any>('/quality/agreement', 300_000);
  if (error) return <Card title="Cross-source checks" id="agreement"><Unavailable>Cross-source checks unavailable: {error.message}</Unavailable></Card>;
  if (!data) return null;
  if (!data.ready) return <Card title="Cross-source checks" id="agreement"><div className="small muted">World Bank and IMF figures are compared a few minutes after the terminal starts.</div></Card>;
  const t = data.totals; const share = (n: number) => (t.compared ? `${Math.round((n / t.compared) * 100)}%` : '—');
  const figures = (n: number) => `${n.toLocaleString()} figure${n === 1 ? '' : 's'}`;
  return (
    <Card title="Cross-source checks" id="agreement">
      <div className="small muted" style={{ marginBottom: 8 }}>The World Bank and the IMF publish the same headline figures for nearly every country. Comparing them for the same year catches unit slips, stale or revised numbers and definition gaps. Within the tolerance they agree; up to three times it they differ (usually revisions or methods); beyond that they conflict.</div>
      <div className="kpis" style={{ margin: '0 0 10px' }}>
        <div className="kpi"><div className="tiny muted">Figures compared</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{t.compared.toLocaleString()}</div><div className="tiny muted">{t.countries} countries · {ago(data.at)}</div></div>
        <div className="kpi"><div className="tiny muted">Agree</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{share(t.agree)}</div><div className="tiny muted">{figures(t.agree)}</div></div>
        <div className="kpi"><div className="tiny muted">Differ</div><div style={{ fontSize: 18, fontWeight: 600 }} className="num">{share(t.differ)}</div><div className="tiny muted">{figures(t.differ)}</div></div>
        <div className="kpi"><div className="tiny muted">Conflict</div><div style={{ fontSize: 18, fontWeight: 600, color: t.conflict ? 'var(--warn)' : undefined }} className="num">{t.conflict.toLocaleString()}</div><div className="tiny muted">listed in the audit</div></div>
      </div>
      <div style={{ overflowX: 'auto' }}><table className="data"><thead><tr><th>Figure</th><th>Tolerance</th><th className="num">Compared</th><th className="num">Agree</th><th className="num">Differ</th><th className="num">Conflict</th></tr></thead>
        <tbody>{data.pairs.map((p: any) => (
          <tr key={p.key}><td><strong>{p.label}</strong>{p.note && <div className="tiny muted">{p.note}</div>}{p.error && <div className="tiny" style={{ color: 'var(--warn)' }}>{p.error}</div>}</td>
            <td className="small">{p.tolerance}</td><td className="num">{p.compared}</td><td className="num">{p.agree}</td><td className="num">{p.differ}</td><td className="num">{p.conflict}</td></tr>
        ))}</tbody></table></div>
      {data.conflicts.length > 0 && <>
        <h3 style={{ margin: '12px 0 6px' }}>Largest conflicts{data.conflictCount > 15 ? ` (15 of ${data.conflictCount})` : ''}</h3>
        <div style={{ overflowX: 'auto' }}><table className="data"><thead><tr><th>Country</th><th>Figure</th><th className="num">World Bank</th><th className="num">IMF</th><th>Gap</th></tr></thead>
          <tbody>{data.conflicts.slice(0, 15).map((c: any) => (
            <tr key={`${c.iso3}:${c.key}`}><td><Link to={`/entity/${encodeURIComponent(c.id)}`}>{c.country}</Link></td><td className="small">{c.label}, {c.year}</td><td className="num">{c.wbText}</td><td className="num">{c.imfText}</td>
              <td className="small"><span className={`health ${c.severity === 'warning' ? 'failing' : 'stale'}`} />{c.gapText}<div className="tiny muted">tolerance {c.allowedText}</div></td></tr>
          ))}</tbody></table></div>
      </>}
    </Card>
  );
}

// ───────────────────────── Sources: every background job (server/schedule.ts) ─────────────────────────
interface Job {
  id: string; label: string; group: string; everyMs: number; rhythm?: string; sourceIds: string[]; light: boolean; expectNewestDays?: number; overdueMs: number;
  state: 'waiting' | 'running' | 'ok' | 'stale copy' | 'retrying' | 'failed' | 'overdue' | 'frozen'; running: boolean; runningSince?: string;
  /** A run under way whose every request waits for a host: its turn, or a pause the host asked for (with its time). */
  waitingFor?: string;
  lastRunAt?: string; lastReason?: string; lastOutcome?: string; lastOkAt?: string; lastFreshAt?: string; lastNewAt?: string; lastError?: string; lastErrorAt?: string; detail?: string;
  nextAt?: string; nextKind?: string; retryAt?: string; retries: number; newest?: string; fetchedAt?: string; notRefreshed: boolean; overdueSince?: string; frozenSince?: string;
}
const GROUPS: Record<string, string> = { news: 'News', markets: 'Markets', calendar: 'Calendar', politics: 'Politics', world: 'World', web: 'Knowledge web', lists: 'Lists', delivery: 'Delivery', maintenance: 'Upkeep' };
const JOB_STATE: Record<Job['state'], { cls: string; label: string; help: string; rank: number }> = {
  overdue: { cls: 'failing', label: 'overdue', help: 'No fresh data for longer than this source allows (twice its interval and an hour of running time). The last good copy stays in use, labelled with its date.', rank: 0 },
  failed: { cls: 'failing', label: 'failed', help: 'No run has worked yet, so there is nothing to show from it. It is tried again soon.', rank: 1 },
  frozen: { cls: 'stale', label: 'frozen', help: 'The source answers, but its newest data is older than it normally is.', rank: 2 },
  retrying: { cls: 'stale', label: 'retrying', help: 'The last run failed. The last good copy is in use, labelled with its date, and the source is tried again soon.', rank: 3 },
  'stale copy': { cls: 'stale', label: 'stale copy', help: 'Part of the last run failed or could only use an older copy. What is held is shown with its date, and the source is tried again soon.', rank: 4 },
  running: { cls: 'ok', label: 'running', help: 'A run is under way.', rank: 5 },
  waiting: { cls: '', label: 'waiting', help: 'Not run yet, or waiting for another source named in the detail.', rank: 6 },
  ok: { cls: 'ok', label: 'ok', help: 'The last run read the source afresh.', rank: 7 },
};
const attention = (j: Job) => JOB_STATE[j.state].rank <= 4;
const fmtEvery = (ms: number) => ms >= 7 * 86400_000 && ms % (7 * 86400_000) === 0 ? `every ${ms / (7 * 86400_000) === 1 ? 'week' : `${ms / (7 * 86400_000)} weeks`}` : ms >= 86400_000 ? `every ${ms === 86400_000 ? 'day' : `${+(ms / 86400_000).toFixed(1)} days`}` : ms >= 3600_000 ? `every ${+(ms / 3600_000).toFixed(1)} h` : `every ${Math.round(ms / 60_000)} min`;
const until = (s?: string) => {
  if (!s) return '';
  const sec = (Date.parse(s) - Date.now()) / 1000;
  if (sec <= 30) return 'due now';
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return `in ${min} min`;
  if (min < 1440) return `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  return `in ${Math.round(min / 1440)} d`;
};
const clock = (s?: string) => (s ? new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const SOURCES_CSS = `
.srcTable td { vertical-align: top; }
.srcTable .why { max-width: 360px; }
.srcTable .srOnly { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (max-width: 760px) {
  .srcTable thead { display: none; }
  .srcTable, .srcTable tbody, .srcTable tr, .srcTable td { display: block; width: 100%; }
  .srcTable tr { border-bottom: 1px solid var(--border); padding: 8px 0; }
  .srcTable tr:hover td { background: none; }
  .srcTable td { border: 0; padding: 2px 0; }
  .srcTable td[data-label]::before { content: attr(data-label) ": "; color: var(--muted); font-size: 11.5px; }
  .srcTable .why { max-width: none; }
}`;

function SourcesCard({ data, reload }: { data: any; reload: () => void }) {
  const { user } = useAuth();
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<Record<string, string>>({});
  const jobs: Job[] = data.jobs || [];
  if (!jobs.length) return null;
  const sched = data.scheduler || {};
  const need = jobs.filter(attention);
  const groups = [...new Set(jobs.map((j) => j.group))].sort((a, b) => Object.keys(GROUPS).indexOf(a) - Object.keys(GROUPS).indexOf(b));
  const order = Object.keys(GROUPS);
  const shown = jobs.filter((j) => !filter || (filter === 'attention' ? attention(j) : j.group === filter))
    .sort((a, b) => Number(attention(b)) - Number(attention(a)) || (attention(a) ? JOB_STATE[a.state].rank - JOB_STATE[b.state].rank : 0) || order.indexOf(a.group) - order.indexOf(b.group) || a.label.localeCompare(b.label));
  const runNow = async (id: string) => {
    setBusy((b) => ({ ...b, [id]: 'running…' }));
    try { await api(`/jobs/${encodeURIComponent(id)}/run`, { method: 'POST' }); setBusy((b) => { const n = { ...b }; delete n[id]; return n; }); reload(); }
    catch (e: any) { setBusy((b) => ({ ...b, [id]: e?.message || 'could not run' })); }
  };
  return (
    <Card title="Sources" id="sources" actions={<span className="tiny muted">{jobs.length} background jobs{sched.catchingUp ? ' · catching up after a pause' : ''}</span>}>
      <style>{SOURCES_CSS}</style>
      <div className="small muted" style={{ marginBottom: 8, maxWidth: 880 }}>Each source the terminal reads by itself, on the computer’s clock: when it last worked, when it last brought something new, when it runs next, and the newest date its data carries. A source that fails is tried again after 5, 15 and 45 minutes, then every quarter of its interval, and the last good copy stays in use, labelled with its date. Times are measured, not promised.</div>
      <div className="chips" style={{ marginBottom: 8 }} role="group" aria-label="Show sources">
        <button className={`btn sm${!filter ? ' primary' : ''}`} aria-pressed={!filter} onClick={() => setFilter('')}>All ({jobs.length})</button>
        <button className={`btn sm${filter === 'attention' ? ' primary' : ''}`} aria-pressed={filter === 'attention'} onClick={() => setFilter('attention')}>{need.length ? '! ' : '✓ '}Needs attention ({need.length})</button>
        {groups.map((g) => <button key={g} className={`btn sm${filter === g ? ' primary' : ''}`} aria-pressed={filter === g} onClick={() => setFilter(g)}>{GROUPS[g] || g} ({jobs.filter((j) => j.group === g).length})</button>)}
      </div>
      {!shown.length ? <div className="small good">✓ Every source is current.</div> : (
        <table className="data srcTable">
          <thead><tr><th>Source</th><th>State</th><th>Last success</th><th>Last new information</th><th>Next</th><th>Newest data</th><th>Detail</th><th><span className="srOnly">Run</span></th></tr></thead>
          <tbody>{shown.map((j) => { const st = JOB_STATE[j.state]; return (
            <tr key={j.id}>
              <td><strong>{j.label}</strong><div className="tiny muted">{GROUPS[j.group] || j.group} · {fmtEvery(j.everyMs)}{j.rhythm ? ` · ${j.rhythm}` : ''}</div></td>
              <td data-label="State" className="small" title={st.help}><span className={`health ${st.cls}`} aria-hidden />{st.label}{j.running && j.runningSince ? <div className="tiny muted">since {clock(j.runningSince)}</div> : null}
                {j.running && j.waitingFor ? <div className="tiny muted">waiting for {j.waitingFor}</div> : null}
                {j.overdueSince ? <div className="tiny muted">since {clock(j.overdueSince)}</div> : j.frozenSince ? <div className="tiny muted">since {clock(j.frozenSince)}</div> : null}</td>
              <td data-label="Last success" className="small">{j.lastFreshAt || j.lastOkAt ? <><span title={clock(j.lastFreshAt || j.lastOkAt)}>{ago(j.lastFreshAt || j.lastOkAt)}</span>{!j.lastFreshAt && j.lastOkAt ? <span className="tiny muted"> (older copy)</span> : null}
                {j.fetchedAt ? <div className="tiny muted" title="When the data in use was retrieved from the source">data from {clock(j.fetchedAt)}{j.notRefreshed ? <span title="The run used a copy kept from an earlier read, older than one interval: it is read again when that copy expires"> — did not refresh</span> : null}</div> : null}</> : <span className="muted">{j.lastRunAt ? 'never' : '—'}</span>}</td>
              <td data-label="Last new information" className="small">{j.lastNewAt ? <span title={clock(j.lastNewAt)}>{ago(j.lastNewAt)}</span> : <span className="muted">—</span>}</td>
              <td data-label="Next" className="small">{j.running ? <span className="muted">after this run</span> : j.nextAt ? <><span title={clock(j.nextAt)}>{j.nextKind === 'retry' ? `retrying ${until(j.nextAt)}` : until(j.nextAt)}</span><div className="tiny muted">{clock(j.nextAt)}{j.retries ? ` · try ${j.retries + 1}` : ''}</div></> : <span className="muted">—</span>}</td>
              <td data-label="Newest data" className="small">{j.newest ? <>{fmtDate(j.newest)}{j.expectNewestDays ? <div className="tiny muted">expected within {j.expectNewestDays} d</div> : null}</> : <span className="muted">—</span>}</td>
              <td data-label="Detail" className="tiny why" style={{ color: j.state === 'failed' || j.state === 'retrying' || j.state === 'overdue' ? 'var(--warn)' : undefined }}>
                {(j.lastOutcome === 'failed' || j.state === 'overdue') && j.lastError ? <><span aria-hidden>⚠ </span>{j.lastError}</> : j.detail || <span className="muted">—</span>}</td>
              <td className="r">{user ? <button className="btn sm" disabled={!!busy[j.id] && busy[j.id] === 'running…' || j.running} onClick={() => runNow(j.id)} title={`Run “${j.label}” now`}>{busy[j.id] === 'running…' ? 'Running…' : 'Run now'}</button> : null}
                {busy[j.id] && busy[j.id] !== 'running…' ? <div className="tiny bad">{busy[j.id]}</div> : null}</td>
            </tr>); })}</tbody>
        </table>
      )}
      <div className="tiny muted" style={{ marginTop: 6 }}>{user ? '“Run now” reads the source at once.' : 'Sign in to run a source now.'} A source shows as overdue after twice its interval and an hour without fresh data, counting only time the terminal was running; overdue and frozen sources also reach the change feed (kind “Data sources stopped or recovered”).</div>
    </Card>
  );
}

const GAP_KIND: Record<string, string> = { 'not running': 'Not running', asleep: 'Asleep', stalled: 'Paused' };
const span = (m: number) => (m >= 1440 ? `${Math.floor(m / 1440)} d ${Math.round((m % 1440) / 60)} h` : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
function GapsCard({ gaps, catchingUp }: { gaps: any[]; catchingUp?: boolean }) {
  return (
    <Card title="When the terminal was not running" id="gaps">
      {!gaps?.length ? <div className="small muted">No gap recorded: the terminal has run without a pause since it first started here.</div> : (
        <div className="stack" style={{ gap: 4 }}>
          {gaps.slice(0, 8).map((g, i) => (
            <div key={i} className="small">
              <strong>{GAP_KIND[g.kind] || g.kind}</strong> {clock(g.from)}–{new Date(g.to).toDateString() === new Date(g.from).toDateString() ? new Date(g.to).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : clock(g.to)} <span className="muted">({span(g.minutes)})</span>
              <div className="tiny muted">{g.caughtUpAt ? `caught up ${clock(g.caughtUpAt)}${g.due?.length ? ` (${g.due.length} source${g.due.length === 1 ? '' : 's'} were due)` : ' (nothing was due)'}` : i === 0 ? `${g.due?.length || 0} source${g.due?.length === 1 ? '' : 's'} fell due meanwhile; ${catchingUp ? 'catching up now' : 'the rest run at their own time'}` : 'not caught up before the next pause'}</div>
            </div>
          ))}
        </div>
      )}
      <div className="tiny muted" style={{ marginTop: 6 }}>“Asleep”: the computer was suspended. “Paused”: the process was stopped or busy. Sources that fell due meanwhile run as soon as it is back. Keep the computer on and the background service installed (bash start.sh --service) so nothing waits for you.</div>
    </Card>
  );
}

function KeysCard({ keys }: { keys: any[] }) {
  if (!keys?.length) return null;
  return (
    <Card title="Keys and terms" id="keys">
      <div className="stack" style={{ gap: 8 }}>
        {keys.map((k) => (
          <div key={k.env} className="small">
            <div><code>{k.env}</code> <span className={k.set ? 'good' : k.required ? 'bad' : 'muted'}>{k.kind === 'terms' ? (k.set ? '✓ on' : '✕ off') : k.set ? '✓ set' : '✕ not set'}</span> <span className="tiny muted">· {k.kind === 'terms' ? (k.set ? 'terms accepted' : 'terms to accept') : k.required ? 'needed for this source' : 'optional'}</span></div>
            <div className="tiny">{k.label}: {k.unlocks}</div>
            {!k.set && <div className="tiny"><a href={k.signup} target="_blank" rel="noreferrer">{k.kind === 'terms' ? 'Read the terms' : 'Get a free key'}</a></div>}
          </div>
        ))}
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>The terminal never shows a key’s value. Set a key where the terminal starts: <code>CENSUS_API_KEY=… bash start.sh --service</code> (Linux, macOS), or <code>setx CENSUS_API_KEY …</code> then <code>start.cmd --service</code> (Windows).</div>
    </Card>
  );
}

function OnViewCard({ list, providers }: { list: any[]; providers: any[] }) {
  if (!list?.length) return null;
  const last = (id: string) => providers.find((p) => p.provider === id.split(':')[0]);
  return (
    <Card title="Read only when a page asks" id="on-view">
      <div className="tiny muted" style={{ marginBottom: 6 }}>Reference data with nothing to announce: fetched when you open a page that shows it, kept for a while, and listed here so nothing that depends on someone looking is silent.</div>
      <div className="stack" style={{ gap: 6 }}>
        {list.map((o) => { const p = last(o.id); return (
          <div key={o.id} className="small"><strong>{o.label}</strong>{p?.lastOk ? <span className="tiny muted"> · last read {ago(p.lastOk)}</span> : null}<div className="tiny muted">{o.why}</div></div>
        ); })}
      </div>
    </Card>
  );
}
